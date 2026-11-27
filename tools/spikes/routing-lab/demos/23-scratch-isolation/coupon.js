// Copper coupon model: a bounded raster of ideal copper over a board crop.
// Pure functions on a plain object so the connectivity logic can be checked without a canvas.
(function () {
  'use strict';
  const G = LAB.geom;

  /** cu: 1 copper, 0 kerf. term: -1 or terminal index. Cell (i, j) center = (x0 + (i + .5) p, y0 + (j + .5) p). */
  function make(rect, pitch, terminals, board) {
    const nx = Math.round((rect[2] - rect[0]) / pitch), ny = Math.round((rect[3] - rect[1]) / pitch);
    const c = { x0: rect[0], y0: rect[1], p: pitch, nx, ny, n: nx * ny,
      cu: new Uint8Array(nx * ny).fill(1), term: new Int8Array(nx * ny).fill(-1), terms: terminals, history: [], strokes: 0 };
    terminals.forEach((t, k) => {
      const pad = board.pads[t.pad]; t.cells = [];
      const poly = pad.poly && pad.poly.length > 2 ? pad.poly : null;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const x = c.x0 + (i + 0.5) * pitch, y = c.y0 + (j + 0.5) * pitch;
        const inside = poly ? G.pointInPoly(x, y, poly) : (Math.abs(x - pad.x) <= pad.w / 2 && Math.abs(y - pad.y) <= pad.h / 2);
        if (inside) { c.term[j * nx + i] = k; t.cells.push(j * nx + i); }
      }
      if (!t.cells.length) throw new Error('terminal ' + t.label + ' has no cells at pitch ' + pitch);
    });
    return c;
  }

  /** paint a capsule from a to b, radius r mm. val 0 cuts, 1 repairs. Terminal cells are protected from cuts. */
  function stroke(c, ax, ay, bx, by, r, val) {
    const p = c.p;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - c.x0) / p)), i1 = Math.min(c.nx - 1, Math.ceil((Math.max(ax, bx) + r - c.x0) / p));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - c.y0) / p)), j1 = Math.min(c.ny - 1, Math.ceil((Math.max(ay, by) + r - c.y0) / p));
    let changed = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * c.nx + i;
      if (c.cu[k] === val || (val === 0 && c.term[k] >= 0)) continue;
      const x = c.x0 + (i + 0.5) * p, y = c.y0 + (j + 0.5) * p;
      if (G.distPointSeg(x, y, ax, ay, bx, by) <= r) { c.cu[k] = val; changed++; }
    }
    return changed;
  }

  /** flood fill, pair counts, witness path, bridge proxy */
  function analyze(c) {
    const { nx, ny, n, cu } = c;
    const lab = new Int32Array(n).fill(-1), q = new Int32Array(n);
    let nl = 0;
    for (let s = 0; s < n; s++) {
      if (!cu[s] || lab[s] >= 0) continue;
      let h = 0, t = 0; q[t++] = s; lab[s] = nl;
      while (h < t) {
        const k = q[h++], i = k % nx;
        if (i > 0 && cu[k - 1] && lab[k - 1] < 0) { lab[k - 1] = nl; q[t++] = k - 1; }
        if (i < nx - 1 && cu[k + 1] && lab[k + 1] < 0) { lab[k + 1] = nl; q[t++] = k + 1; }
        if (k >= nx && cu[k - nx] && lab[k - nx] < 0) { lab[k - nx] = nl; q[t++] = k - nx; }
        if (k < n - nx && cu[k + nx] && lab[k + nx] < 0) { lab[k + nx] = nl; q[t++] = k + nx; }
      }
      nl++;
    }
    // island net mask: bit g set when a terminal of group g sits on the island
    const mask = new Uint8Array(nl);
    const tl = c.terms.map(t => lab[t.cells[0]]);
    c.terms.forEach((t, k) => { mask[tl[k]] |= 1 << t.group; });
    let wanted = 0, shorts = 0;
    const pairs = [];
    for (let a = 0; a < c.terms.length; a++) for (let b = a + 1; b < c.terms.length; b++) {
      const same = tl[a] === tl[b], ga = c.terms[a].group, gb = c.terms[b].group;
      if (ga === gb && same) wanted++;
      if (ga !== gb && same) { shorts++; pairs.push([a, b]); }
    }
    let removed = 0; for (let k = 0; k < n; k++) if (!cu[k]) removed++;

    // witness: multi-source BFS from the terminal cells of the first shorted pair's group (on shorted islands)
    // to any terminal cell of another group, through copper only
    let path = null;
    const multi = m => (m & (m - 1)) !== 0;
    if (shorts) {
      const g0 = c.terms[pairs[0][0]].group;
      const par = new Int32Array(n).fill(-2); let h = 0, t = 0;
      c.terms.forEach(tt => { if (tt.group === g0 && multi(mask[lab[tt.cells[0]]])) tt.cells.forEach(k => { par[k] = -1; q[t++] = k; }); });
      let hit = -1;
      while (h < t && hit < 0) {
        const k = q[h++], i = k % nx;
        const nb = [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k >= nx ? k - nx : -1, k < n - nx ? k + nx : -1];
        for (const m of nb) {
          if (m < 0 || !cu[m] || par[m] !== -2) continue;
          par[m] = k; q[t++] = m;
          if (c.term[m] >= 0 && c.terms[c.term[m]].group !== g0) { hit = m; break; }
        }
      }
      if (hit >= 0) { path = []; for (let k = hit; k !== -1; k = par[k]) path.push(k); path.reverse(); }
    }
    // bridge proxy: at each witness cell, min of its horizontal and vertical copper run lengths (cells)
    let bridge = null;
    if (path) {
      let best = Infinity, bestK = -1, bestRun = null;
      for (const k of path) {
        if (c.term[k] >= 0) continue;
        const i = k % nx, j = (k - i) / nx;
        let a = i, b = i; while (a > 0 && cu[k - (i - a) - 1]) a--; while (b < nx - 1 && cu[k + (b - i) + 1]) b++;
        let u = j, d = j; while (u > 0 && cu[(u - 1) * nx + i]) u--; while (d < ny - 1 && cu[(d + 1) * nx + i]) d++;
        const w = Math.min(b - a + 1, d - u + 1);
        if (w < best) { best = w; bestK = k; bestRun = b - a + 1 <= d - u + 1 ? { dir: 'h', a, b, j } : { dir: 'v', a: u, b: d, i }; }
      }
      if (bestK >= 0) bridge = { k: bestK, cells: best, mm: best * c.p, run: bestRun };
    }
    return { lab, mask, nl, tl, wanted, shorts, pairs, removed, path, bridge };
  }

  /** proxy count of bridges: cut the witness bridge's copper run, re-analyze, repeat until no short (cap). */
  function countBridges(c, cap) {
    let r = analyze(c); if (!r.path) return 0;
    const save = c.cu.slice(); let n = 0;
    while (r.path && n < cap) {
      const br = r.bridge; if (!br) break;
      let cut = 0;
      for (let v = br.run.a; v <= br.run.b; v++) {
        const k = br.run.dir === 'h' ? br.run.j * c.nx + v : v * c.nx + br.run.i;
        if (c.term[k] < 0 && c.cu[k]) { c.cu[k] = 0; cut++; }
      }
      n++; if (!cut) break;
      r = analyze(c);
    }
    c.cu.set(save);
    return r.path ? cap + 1 : n;
  }

  function center(c, k) { const i = k % c.nx, j = (k - i) / c.nx; return [c.x0 + (i + 0.5) * c.p, c.y0 + (j + 0.5) * c.p]; }

  window.COUPON = { make, stroke, analyze, center, countBridges };
})();
