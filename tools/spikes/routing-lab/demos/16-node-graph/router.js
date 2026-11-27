/* 16 node-graph: two-layer grid A* router and geometry measurements. Classic script, global NG. All lengths mm. */
(function () {
  'use strict';
  const NG = window.NG = window.NG || {};
  const G = LAB.geom;
  const SQ2 = Math.SQRT2;

  // ---------- binary heap on typed arrays (min f) ----------
  function Heap(cap) { this.f = new Float64Array(cap); this.id = new Int32Array(cap); this.n = 0; }
  Heap.prototype.push = function (f, id) {
    if (this.n >= this.f.length) {
      const f2 = new Float64Array(this.f.length * 2), i2 = new Int32Array(this.f.length * 2);
      f2.set(this.f); i2.set(this.id); this.f = f2; this.id = i2;
    }
    let i = this.n++;
    while (i > 0) { const p = (i - 1) >> 1; if (this.f[p] <= f) break; this.f[i] = this.f[p]; this.id[i] = this.id[p]; i = p; }
    this.f[i] = f; this.id[i] = id;
  };
  Heap.prototype.pop = function () {
    const top = this.id[0], n = --this.n;
    if (n > 0) {
      const f = this.f[n], id = this.id[n]; let i = 0;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && this.f[c + 1] < this.f[c]) c++;
        if (this.f[c] >= f) break;
        this.f[i] = this.f[c]; this.id[i] = this.id[c]; i = c;
      }
      this.f[i] = f; this.id[i] = id;
    }
    return top;
  };
  NG.Heap = Heap;

  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1];

  // signed distance to the board outline per cell (positive inside), cached per board + grid
  const edgeCache = new Map();
  function edgeField(board, x0, y0, nx, ny, g) {
    const key = board.name + '|' + g + '|' + x0 + '|' + y0;
    let e = edgeCache.get(key); if (e) return e;
    if (edgeCache.size > 64) edgeCache.clear();
    e = new Float32Array(nx * ny);
    const polys = [board.outline].concat(board.outline_holes || []);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + i * g, y = y0 + j * g;
      let ins = G.pointInPoly(x, y, board.outline);
      for (const h of board.outline_holes || []) if (G.pointInPoly(x, y, h)) ins = false;
      let d = Infinity; for (const p of polys) d = Math.min(d, G.distPointPolyEdge(x, y, p));
      e[j * nx + i] = ins ? d : -d;
    }
    edgeCache.set(key, e); return e;
  }

  // distance from point to axis-aligned rect (0 inside)
  function ptRect(px, py, cx, cy, hw, hh) {
    const dx = Math.max(Math.abs(px - cx) - hw, 0), dy = Math.max(Math.abs(py - cy) - hh, 0);
    return Math.hypot(dx, dy);
  }
  NG.ptRect = ptRect;
  function segRect(ax, ay, bx, by, cx, cy, hw, hh) {
    const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh;
    if ((ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) || (bx >= x0 && bx <= x1 && by >= y0 && by <= y1)) return 0;
    if (G.segsIntersect(ax, ay, bx, by, x0, y0, x1, y0) || G.segsIntersect(ax, ay, bx, by, x1, y0, x1, y1) ||
      G.segsIntersect(ax, ay, bx, by, x1, y1, x0, y1) || G.segsIntersect(ax, ay, bx, by, x0, y1, x0, y0)) return 0;
    return Math.min(ptRect(ax, ay, cx, cy, hw, hh), ptRect(bx, by, cx, cy, hw, hh),
      G.distPointSeg(x0, y0, ax, ay, bx, by), G.distPointSeg(x1, y0, ax, ay, bx, by),
      G.distPointSeg(x1, y1, ax, ay, bx, by), G.distPointSeg(x0, y1, ax, ay, bx, by));
  }
  NG.segRect = segRect;

  /**
   * Route nets on F.Cu (layer 0) and B.Cu (layer 1).
   * geo: realized pads {padX, padY, padHW, padHH, padR, padMask, padNet} (see nodes.js)
   * opts: {nets:[ids in order], width:{net:w}, grid, clearance, viaCost, bendCost, viaD, viaDrill, defWidth}
   */
  NG.route = function (board, geo, opts) {
    const t0 = performance.now();
    const g = opts.grid, clr = opts.clearance;
    const bb = board.bbox;
    // grid origin aligned so the fine-pitch IC pin centers sit on grid lines (pads at 0.5 mm pitch need it to escape)
    const res = (vals) => {
      let best = 0, bc = -1;
      for (const v of vals) { const r = ((v % g) + g) % g; let c = 0; for (const u of vals) { const q = ((u % g) + g) % g, d = Math.abs(q - r); if (Math.min(d, g - d) < 0.01) c++; } if (c > bc) { bc = c; best = r; } }
      return best;
    };
    const al = opts.align || [];
    const rx = al.length ? res(al.map(p => geo.padX[p])) : 0, ry = al.length ? res(al.map(p => geo.padY[p])) : 0;
    const x0 = +(bb[0] - g + ((((rx - bb[0]) % g) + g) % g)).toFixed(4), y0 = +(bb[1] - g + ((((ry - bb[1]) % g) + g) % g)).toFixed(4);
    const nx = Math.ceil((bb[2] - x0) / g) + 2, ny = Math.ceil((bb[3] - y0) / g) + 2, N = nx * ny;
    const edge = edgeField(board, x0, y0, nx, ny, g);
    const edgeClr = Math.max(clr, 0.3);
    const viaR = opts.viaD / 2;
    let hwMax = 0; for (const n of opts.nets) hwMax = Math.max(hwMax, (opts.width[n] || opts.defWidth) / 2);
    const R = clr + Math.max(hwMax, viaR) + g;
    // per layer: nearest copper distance + its net, and nearest copper distance of a different net
    const d1 = [new Float32Array(N).fill(1e9), new Float32Array(N).fill(1e9)];
    const n1 = [new Int32Array(N), new Int32Array(N)];
    const d2 = [new Float32Array(N).fill(1e9), new Float32Array(N).fill(1e9)];
    const padAt = [new Int32Array(N).fill(-1), new Int32Array(N).fill(-1)];
    function stampCell(L, c, d, net) {
      const a = d1[L], an = n1[L], b = d2[L];
      if (an[c] === net || a[c] >= 1e9) { if (d < a[c]) { a[c] = d; an[c] = net; } }
      else if (d < a[c]) { b[c] = a[c]; a[c] = d; an[c] = net; }
      else if (d < b[c]) b[c] = d;
    }
    const nP = geo.padX.length;
    for (let p = 0; p < nP; p++) {
      const net = geo.padNet[p] > 0 ? geo.padNet[p] : -1 - p; // unnetted copper/holes block everyone
      const cx = geo.padX[p], cy = geo.padY[p], hw = geo.padHW[p], hh = geo.padHH[p], r = geo.padR[p];
      const i0 = Math.max(0, Math.floor((cx - hw - R - x0) / g)), i1 = Math.min(nx - 1, Math.ceil((cx + hw + R - x0) / g));
      const j0 = Math.max(0, Math.floor((cy - hh - R - y0) / g)), j1 = Math.min(ny - 1, Math.ceil((cy + hh + R - y0) / g));
      let inside = 0, best = -1, bd = 1e9;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + i * g, y = y0 + j * g, c = j * nx + i;
        const d = r > 0 ? Math.max(0, Math.hypot(x - cx, y - cy) - r) : ptRect(x, y, cx, cy, hw, hh);
        if (d > R) continue;
        for (let L = 0; L < 2; L++) if (geo.padMask[p] & (1 << L)) {
          stampCell(L, c, d, net);
          if (d === 0 && geo.padNet[p] > 0) padAt[L][c] = p;
        }
        if (d === 0) inside++;
        const dc = Math.hypot(x - cx, y - cy); if (dc < bd) { bd = dc; best = c; }
      }
      if (!inside && best >= 0 && geo.padNet[p] > 0) for (let L = 0; L < 2; L++) if (geo.padMask[p] & (1 << L)) padAt[L][best] = p;
    }
    function stampSeg(L, ax, ay, bx, by, hw, net) {
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - hw - R - x0) / g)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + hw + R - x0) / g));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - hw - R - y0) / g)), j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) + hw + R - y0) / g));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = Math.max(0, G.distPointSeg(x0 + i * g, y0 + j * g, ax, ay, bx, by) - hw);
        if (d <= R) stampCell(L, j * nx + i, d, net);
      }
    }
    const S = 2 * N;
    const gcost = new Float32Array(S), par = new Int32Array(S), dir = new Int8Array(S), seen = new Uint32Array(S), done = new Uint32Array(S);
    const tree = new Uint32Array(S);
    let gen = 0, treeGen = 0, expanded = 0;
    const heap = new Heap(4096);
    const routes = [], vias = [], unrouted = [], failed = new Set();
    let netsDone = 0;

    const skipped = new Set();
    for (const net of opts.nets) {
      if (opts.budgetMs && performance.now() - t0 > opts.budgetMs) { skipped.add(net); continue; }
      const w = opts.width[net] || opts.defWidth, hw = w / 2, need = clr + hw, needVia = clr + viaR;
      const ok = (L, c) => {
        if (edge[c] < edgeClr + hw) return false;
        const p = padAt[L][c]; if (p >= 0 && geo.padNet[p] === net) return true;
        return (n1[L][c] === net ? d2[L][c] : d1[L][c]) >= need;
      };
      const viaOk = c => {
        if (edge[c] < edgeClr + viaR) return false;
        for (let L = 0; L < 2; L++) if ((n1[L][c] === net ? d2[L][c] : d1[L][c]) < needVia) return false;
        return true;
      };
      const pads = []; for (let p = 0; p < nP; p++) if (geo.padNet[p] === net && (geo.padMask[p] & 3)) pads.push(p);
      if (pads.length < 2) { netsDone++; continue; }
      treeGen++;
      const connected = new Set([pads[0]]), dead = new Set();
      const cellsOf = p => { const out = []; for (let L = 0; L < 2; L++) if (geo.padMask[p] & (1 << L)) { const a = padAt[L]; const cx = geo.padX[p], cy = geo.padY[p], ext = Math.max(geo.padHW[p], geo.padHH[p], geo.padR[p]) + g;
        const i0 = Math.max(0, Math.floor((cx - ext - x0) / g)), i1 = Math.min(nx - 1, Math.ceil((cx + ext - x0) / g)), j0 = Math.max(0, Math.floor((cy - ext - y0) / g)), j1 = Math.min(ny - 1, Math.ceil((cy + ext - y0) / g));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (a[j * nx + i] === p) out.push(L * N + j * nx + i); } return out; };
      const treeStates = [];
      for (const s of cellsOf(pads[0])) { tree[s] = treeGen; treeStates.push(s); }
      const segsOut = [], viasOut = [];
      let netFailed = false;
      while (connected.size + dead.size < pads.length) {
        const remaining = pads.filter(p => !connected.has(p) && !dead.has(p));
        gen++; heap.n = 0;
        const hOf = c => { const cx = c % nx, cy = (c - cx) / nx, x = x0 + cx * g, y = y0 + cy * g; let h = 1e9;
          for (const p of remaining) { const dx = Math.abs(x - geo.padX[p]), dy = Math.abs(y - geo.padY[p]); const o = Math.max(dx, dy) + (SQ2 - 1) * Math.min(dx, dy) - Math.max(geo.padHW[p], geo.padHH[p], geo.padR[p]); if (o < h) h = o; }
          return Math.max(0, h); };
        for (const s of treeStates) { gcost[s] = 0; par[s] = -1; dir[s] = -1; seen[s] = gen; heap.push(hOf(s % N), s); }
        let hit = -1, exp = 0; const limit = 6 * S;
        while (heap.n) {
          const s = heap.pop(); if (done[s] === gen) continue; done[s] = gen; expanded++; exp++;
          const L = s >= N ? 1 : 0, c = s - L * N;
          const p = padAt[L][c];
          if (p >= 0 && geo.padNet[p] === net && !connected.has(p) && !dead.has(p) && tree[s] !== treeGen) { hit = s; break; }
          if (exp > limit) break;
          const ci = c % nx, cj = (c - ci) / nx, gs = gcost[s], ds = dir[s];
          for (let k = 0; k < 8; k++) {
            const ii = ci + DX[k], jj = cj + DY[k]; if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
            const c2 = jj * nx + ii; if (!ok(L, c2)) continue;
            if (k & 1) { if (!ok(L, cj * nx + ii) || !ok(L, jj * nx + ci)) continue; }
            const s2 = L * N + c2; if (done[s2] === gen) continue;
            let turn = 0; if (ds >= 0) { const t = Math.abs(k - ds); turn = Math.min(t, 8 - t); }
            const g2 = gs + ((k & 1) ? SQ2 : 1) * g + turn * opts.bendCost;
            if (seen[s2] !== gen || g2 < gcost[s2]) { seen[s2] = gen; gcost[s2] = g2; par[s2] = s; dir[s2] = k; heap.push(g2 + hOf(c2), s2); }
          }
          // via
          const s2 = (1 - L) * N + c;
          if (done[s2] !== gen && ok(1 - L, c) && viaOk(c)) {
            const g2 = gs + opts.viaCost + g;
            if (seen[s2] !== gen || g2 < gcost[s2]) { seen[s2] = gen; gcost[s2] = g2; par[s2] = s; dir[s2] = -1; heap.push(g2 + hOf(c), s2); }
          }
        }
        if (hit < 0) {
          // nearest unreachable pad becomes an unrouted airwire from the nearest connected pad
          // the whole reachable region was searched: every remaining pad is unreachable from this tree.
          // Report them as airwires (Prim from the connected set) and stop, so a failure costs one search, not one per pad.
          const reach = [...connected];
          while (remaining.length) {
            let bp = -1, bq = -1, bd = Infinity, bi = -1;
            remaining.forEach((p, i) => { for (const q of reach) { const d = Math.hypot(geo.padX[p] - geo.padX[q], geo.padY[p] - geo.padY[q]); if (d < bd) { bd = d; bp = p; bq = q; bi = i; } } });
            remaining.splice(bi, 1); reach.push(bp); dead.add(bp);
            unrouted.push({ net, ax: geo.padX[bq], ay: geo.padY[bq], bx: geo.padX[bp], by: geo.padY[bp], len: bd });
          }
          netFailed = true;
          continue;
        }
        const tp = padAt[hit >= N ? 1 : 0][hit % N];
        connected.add(tp);
        // trace back
        const chain = []; for (let s = hit; s >= 0; s = par[s]) chain.push(s);
        chain.reverse();
        for (const s of chain) if (tree[s] !== treeGen) { tree[s] = treeGen; treeStates.push(s); }
        for (const s of cellsOf(tp)) if (tree[s] !== treeGen) { tree[s] = treeGen; treeStates.push(s); }
        // polylines per layer run; pad centers at ends
        let run = null;
        const xy = s => { const c = s % N, ci = c % nx; return [x0 + ci * g, y0 + (c - ci) / nx * g]; };
        const startPad = padAt[chain[0] >= N ? 1 : 0][chain[0] % N];
        for (let k = 0; k < chain.length; k++) {
          const s = chain[k], L = s >= N ? 1 : 0;
          if (!run || run.L !== L) {
            if (run) { const v = xy(s); viasOut.push({ x: v[0], y: v[1], d: opts.viaD, drill: opts.viaDrill, net, layers: ['F.Cu', 'B.Cu'] }); segsOut.push(run); }
            run = { L, pts: [] };
            if (k === 0 && startPad >= 0 && geo.padNet[startPad] === net) run.pts.push([geo.padX[startPad], geo.padY[startPad]]);
          }
          run.pts.push(xy(s));
        }
        run.pts.push([geo.padX[tp], geo.padY[tp]]);
        segsOut.push(run);
      }
      // simplify and stamp this net's copper so later nets avoid it
      for (const r of segsOut) {
        const pts = simplify(r.pts);
        if (pts.length < 2) continue;
        routes.push({ net, layer: r.L ? 'B.Cu' : 'F.Cu', pts, width: w });
        for (let i = 1; i < pts.length; i++) stampSeg(r.L, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], hw, net);
      }
      for (const v of viasOut) { vias.push(v); stampSeg(0, v.x, v.y, v.x, v.y, viaR, net); stampSeg(1, v.x, v.y, v.x, v.y, viaR, net); }
      if (netFailed) failed.add(net);
      netsDone++;
    }
    return { routes, vias, unrouted, failed, skipped, expanded, grid: g, ms: performance.now() - t0, cells: S };
  };

  function simplify(pts) {
    const out = [];
    for (const p of pts) {
      const n = out.length;
      if (n && Math.abs(out[n - 1][0] - p[0]) < 1e-9 && Math.abs(out[n - 1][1] - p[1]) < 1e-9) continue;
      if (n >= 2) {
        const a = out[n - 2], b = out[n - 1];
        const cr = (b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0]);
        const dot = (b[0] - a[0]) * (p[0] - b[0]) + (b[1] - a[1]) * (p[1] - b[1]);
        if (Math.abs(cr) < 1e-9 && dot > 0) { out[n - 1] = p; continue; }
      }
      out.push(p);
    }
    return out;
  }

  const LAYER_BIT = { 'F.Cu': 1, 'B.Cu': 2, 'In1.Cu': 4, 'In2.Cu': 8 };
  NG.LAYER_BIT = LAYER_BIT;

  /**
   * Measure copper geometry. pads: geo arrays; tracks [{layer, net, w, x1, y1, x2, y2}]; vias [{x, y, d, net}];
   * boxes: courtyard AABBs Float64Array(4n) with sides. Returns {len, vias, minClr, overlaps}.
   */
  NG.measure = function (geo, tracks, vias, boxes, sides) {
    let len = 0; for (const t of tracks) len += Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
    const cell = 1.0, grid = new G.Grid(cell), LIM = 3;
    const nP = geo.padX.length;
    // items: pads (0..nP-1), tracks (nP..), vias
    for (let p = 0; p < nP; p++) grid.insert(p, geo.padX[p], geo.padY[p], Math.max(geo.padHW[p], geo.padHH[p], geo.padR[p]));
    tracks.forEach((t, i) => grid.insert(nP + i, (t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, Math.hypot(t.x2 - t.x1, t.y2 - t.y1) / 2 + t.w / 2));
    vias.forEach((v, i) => grid.insert(nP + tracks.length + i, v.x, v.y, v.d / 2));
    let minClr = Infinity;
    const padNet = p => geo.padNet[p] > 0 ? geo.padNet[p] : -1 - p;
    const segPad = (ax, ay, bx, by, p) => geo.padR[p] > 0 ? Math.max(0, G.distPointSeg(geo.padX[p], geo.padY[p], ax, ay, bx, by) - geo.padR[p]) : segRect(ax, ay, bx, by, geo.padX[p], geo.padY[p], geo.padHW[p], geo.padHH[p]);
    tracks.forEach((t, i) => {
      const bit = LAYER_BIT[t.layer] || 0;
      const near = grid.query((t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, Math.hypot(t.x2 - t.x1, t.y2 - t.y1) / 2 + t.w / 2 + LIM);
      for (const id of near) {
        let d;
        if (id < nP) { if (!(geo.padMask[id] & bit) || padNet(id) === t.net) continue; d = segPad(t.x1, t.y1, t.x2, t.y2, id) - t.w / 2; }
        else if (id < nP + tracks.length) { const u = tracks[id - nP]; if (id - nP <= i || u.layer !== t.layer || u.net === t.net) continue; d = G.segSeg(t.x1, t.y1, t.x2, t.y2, u.x1, u.y1, u.x2, u.y2) - t.w / 2 - u.w / 2; }
        else { const v = vias[id - nP - tracks.length]; if (v.net === t.net) continue; d = G.distPointSeg(v.x, v.y, t.x1, t.y1, t.x2, t.y2) - v.d / 2 - t.w / 2; }
        if (d < minClr) minClr = d;
      }
    });
    vias.forEach((v, i) => {
      const near = grid.query(v.x, v.y, v.d / 2 + LIM);
      for (const id of near) {
        let d;
        if (id < nP) { if (padNet(id) === v.net) continue; d = (geo.padR[id] > 0 ? Math.max(0, Math.hypot(v.x - geo.padX[id], v.y - geo.padY[id]) - geo.padR[id]) : ptRect(v.x, v.y, geo.padX[id], geo.padY[id], geo.padHW[id], geo.padHH[id])) - v.d / 2; }
        else if (id >= nP + tracks.length) { const u = vias[id - nP - tracks.length]; if (id - nP - tracks.length <= i || u.net === v.net) continue; d = Math.hypot(u.x - v.x, u.y - v.y) - u.d / 2 - v.d / 2; }
        else continue;
        if (d < minClr) minClr = d;
      }
    });
    let overlaps = 0;
    const nf = sides.length;
    for (let a = 0; a < nf; a++) for (let b = a + 1; b < nf; b++) {
      if (sides[a] !== sides[b]) continue;
      const ox = Math.min(boxes[4 * a + 2], boxes[4 * b + 2]) - Math.max(boxes[4 * a], boxes[4 * b]);
      const oy = Math.min(boxes[4 * a + 3], boxes[4 * b + 3]) - Math.max(boxes[4 * a + 1], boxes[4 * b + 1]);
      if (ox > 0.02 && oy > 0.02) overlaps++;
    }
        let outside = 0; const bb = geo.bbox;
    if (bb) for (let a = 0; a < nf; a++) if (boxes[4 * a] < bb[0] - 0.25 || boxes[4 * a + 1] < bb[1] - 0.25 || boxes[4 * a + 2] > bb[2] + 0.25 || boxes[4 * a + 3] > bb[3] + 0.25) outside++;
    return { len, vias: vias.length, minClr, overlaps, outside };
  };

  /** nets (>=2 pads, not ground/nc) whose pads are not joined by the given copper (union-find on touching copper) */
  NG.unroutedOriginal = function (board) {
    const bad = [];
    for (let ni = 1; ni < board.nets.length; ni++) {
      const n = board.nets[ni]; if (!n.pads || n.pads.length < 2) continue;
      const k = n.intent ? n.intent.kind : 'signal'; if (k === 'ground' || k === 'nc') continue;
      const items = [];
      for (const pi of n.pads) { const p = board.pads[pi]; items.push({ t: 'p', p }); }
      for (const t of board.tracks) if (t.net === ni) items.push({ t: 't', s: t });
      for (const v of board.vias) if (v.net === ni) items.push({ t: 'v', v });
      for (const z of board.zones) if (z.net === ni) items.push({ t: 'z', z });
      const par = items.map((_, i) => i); const f = i => par[i] === i ? i : (par[i] = f(par[i]));
      const touch = (a, b) => {
        const P = (x, y, it, tol) => {
          if (it.t === 'p') return it.p.poly.length ? (G.pointInPoly(x, y, it.p.poly) || G.distPointPolyEdge(x, y, it.p.poly) < tol) : Math.hypot(x - it.p.x, y - it.p.y) < Math.max(it.p.w, it.p.h) / 2 + tol;
          if (it.t === 't') return G.distPointSeg(x, y, it.s.x1, it.s.y1, it.s.x2, it.s.y2) < it.s.w / 2 + tol;
          if (it.t === 'v') return Math.hypot(x - it.v.x, y - it.v.y) < it.v.d / 2 + tol;
          return it.z.fill.some(f => G.pointInPoly(x, y, f.outer));
        };
        if (a.t === 't') return P(a.s.x1, a.s.y1, b, a.s.w / 2) || P(a.s.x2, a.s.y2, b, a.s.w / 2) || (b.t === 't' && (P(b.s.x1, b.s.y1, a, b.s.w / 2) || P(b.s.x2, b.s.y2, a, b.s.w / 2)));
        if (b.t === 't') return touch(b, a);
        if (a.t === 'v') return P(a.v.x, a.v.y, b, a.v.d / 2);
        if (b.t === 'v') return P(b.v.x, b.v.y, a, b.v.d / 2);
        if (a.t === 'p' && b.t === 'z') return P(a.p.x, a.p.y, b, 0);
        if (b.t === 'p' && a.t === 'z') return P(b.p.x, b.p.y, a, 0);
        return false;
      };
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (f(i) !== f(j) && touch(items[i], items[j])) par[f(i)] = f(j);
      const r0 = f(0); for (let i = 1; i < n.pads.length; i++) if (f(i) !== r0) { bad.push(ni); break; }
    }
    return bad;
  };
})();
