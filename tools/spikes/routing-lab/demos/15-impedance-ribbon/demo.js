// Demo 15 impedance ribbon: drag a real trace over a reference plane; the ribbon colors local Z vs target,
// a lattice TDR and the receiver edge re-simulate on every change.
(function () {
  'use strict';
  const G = LAB.geom, SC = TL.selfChecks;
  const DS = 0.25, CELL = 0.2, EXAG = 3, ANTI = 0.3, KNIFE_R = 0.25, PATCH_R = 0.6;
  const BLUE = '#2f62e8', RED = '#e03a2f', NEUTRAL = '#8a877e';
  const S = { field: true, tool: 'trace', tr: 100, Rs: 50, load: 'open', Zt: 50, blind: null, cursor: null };
  const FIELD_TILES = ['zmin', 'zmax', 'refl', 'os', 'delay', 'elen', 'mat'];

  // ---------- helpers ----------
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const cB = hex(BLUE), cR = hex(RED), cN = hex(NEUTRAL);
  const cP = hex('#ffd0c8');
  function divColor(d) { // d = (Z - Zt)/Zt: blue -30 % .. neutral 0 .. red +30 %, then red to a pale tip at +100 %
    if (d > 0.3) { const u = Math.min(1, (d - 0.3) / 1.2); return `rgb(${cR.map((c, i) => Math.round(c + (cP[i] - c) * u)).join(',')})`; }
    const t = Math.max(-1, Math.min(1, d / 0.3)), a = t < 0 ? cB : cR, u = Math.abs(t);
    return `rgb(${cN.map((c, i) => Math.round(c + (a[i] - c) * u)).join(',')})`;
  }
  const legendD = u => u <= 0.6 ? (u / 0.6 * 2 - 1) * 0.3 : 0.3 + (u - 0.6) / 0.4 * 1.2; // legend bar position 0..1 -> d
  function stackup(board) {
    const st = board.stackup || []; let h = null, er = null, h2 = null, note = '';
    const fi = st.findIndex(l => l.name === 'F.Cu');
    if (fi >= 0 && st[fi + 1] && st[fi + 1].type !== 'copper') { h = st[fi + 1].thickness; er = st[fi + 1].er; }
    if (fi >= 0 && st[fi + 2] && st[fi + 3] && st[fi + 4]) h2 = h + st[fi + 2].thickness + st[fi + 3].thickness;
    if (!h) { h = 0.2; note += 'h fallback 0.2 mm. '; }
    if (!er) { er = 4.3; note += 'er fallback 4.3. '; }
    if (!h2) { h2 = 1.5; note += 'h2 fallback 1.5 mm. '; }
    return { h, er, h2, note };
  }

  // ---------- plane raster (In1.Cu) ----------
  function scanFill(R, rings, val) {
    for (let j = 0; j < R.ny; j++) {
      const y = R.y0 + (j + 0.5) * CELL, xs = [];
      for (const r of rings) for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
        const [ax, ay] = r[k], [bx, by] = r[i];
        if ((ay > y) !== (by > y)) xs.push(ax + (y - ay) / (by - ay) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const i0 = Math.max(0, Math.ceil((xs[p] - R.x0) / CELL - 0.5)), i1 = Math.min(R.nx - 1, Math.floor((xs[p + 1] - R.x0) / CELL - 0.5));
        for (let i = i0; i <= i1; i++) R.a[j * R.nx + i] = val;
      }
    }
  }
  function rasterProto(R) {
    R.at = (x, y) => { const i = Math.floor((x - R.x0) / CELL), j = Math.floor((y - R.y0) / CELL); return i < 0 || j < 0 || i >= R.nx || j >= R.ny ? 0 : R.a[j * R.nx + i]; };
    R.disc = (x, y, r, val) => {
      const i0 = Math.max(0, Math.floor((x - r - R.x0) / CELL)), i1 = Math.min(R.nx - 1, Math.floor((x + r - R.x0) / CELL));
      const j0 = Math.max(0, Math.floor((y - r - R.y0) / CELL)), j1 = Math.min(R.ny - 1, Math.floor((y + r - R.y0) / CELL));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const cx = R.x0 + (i + 0.5) * CELL, cy = R.y0 + (j + 0.5) * CELL, k = j * R.nx + i;
        if ((cx - x) ** 2 + (cy - y) ** 2 <= r * r && (val === 0 || R.mask[k])) { R.a[k] = val; if (R.marking) R.cut[k] = val ? 0 : 1; }
      }
    };
    R.stroke = (ax, ay, bx, by, r, val) => { const n = Math.max(1, Math.ceil(G.dist(ax, ay, bx, by) / (CELL / 2))); for (let s = 0; s <= n; s++) { R.marking = true; R.disc(ax + (bx - ax) * s / n, ay + (by - ay) * s / n, r, val); R.marking = false; } };
    R.dirty = true; return R;
  }
  function planeImage(R) {
    if (!R.img) { R.img = document.createElement('canvas'); R.img.width = R.nx; R.img.height = R.ny; }
    const c = R.img.getContext('2d'), d = c.createImageData(R.nx, R.ny);
    for (let k = 0; k < R.a.length; k++) {
      const o = k * 4;
      if (R.a[k]) { d.data[o] = 44; d.data[o + 1] = 52; d.data[o + 2] = 60; d.data[o + 3] = 255; }
      else if (R.mask[k]) { d.data[o] = 8; d.data[o + 1] = 8; d.data[o + 2] = 9; d.data[o + 3] = 255; }
    }
    c.putImageData(d, 0, 0); R.dirty = false;
    const P = new Path2D(), on = (i, j) => i >= 0 && j >= 0 && i < R.nx && j < R.ny && R.cut[j * R.nx + i] && !R.a[j * R.nx + i];
    for (let j = 0; j < R.ny; j++) for (let i = 0; i < R.nx; i++) { if (!on(i, j)) continue; const x = R.x0 + i * CELL, y = R.y0 + j * CELL;
      if (!on(i - 1, j)) { P.moveTo(x, y); P.lineTo(x, y + CELL); } if (!on(i + 1, j)) { P.moveTo(x + CELL, y); P.lineTo(x + CELL, y + CELL); }
      if (!on(i, j - 1)) { P.moveTo(x, y); P.lineTo(x + CELL, y); } if (!on(i, j + 1)) { P.moveTo(x, y + CELL); P.lineTo(x + CELL, y + CELL); } }
    R.cutPath = P;
  }

  // ---------- chain (the trace under study) ----------
  const key = (x, y) => Math.round(x * 1000) + ',' + Math.round(y * 1000);
  const isSig = (board, n) => { const k = board.nets[n] && board.nets[n].intent ? board.nets[n].intent.kind : ''; return k === 'signal' || k === 'diff_pair' || k === 'clock'; };
  function chainFrom(board, seed) {
    const t0 = board.tracks[seed], ts = board.tracks.map((t, i) => i).filter(i => board.tracks[i].layer === 'F.Cu' && board.tracks[i].net === t0.net);
    const deg = {}; for (const i of ts) { const t = board.tracks[i]; for (const k of [key(t.x1, t.y1), key(t.x2, t.y2)]) deg[k] = (deg[k] || 0) + 1; }
    const used = new Set([seed]);
    const grow = (p) => { const out = []; while (deg[key(p[0], p[1])] === 2) {
      const nx = ts.find(i => !used.has(i) && (key(board.tracks[i].x1, board.tracks[i].y1) === key(p[0], p[1]) || key(board.tracks[i].x2, board.tracks[i].y2) === key(p[0], p[1])));
      if (nx == null) break; used.add(nx); const t = board.tracks[nx];
      p = key(t.x1, t.y1) === key(p[0], p[1]) ? [t.x2, t.y2] : [t.x1, t.y1]; out.push({ p, w: t.w, i: nx }); } return out; };
    const fwd = grow([t0.x2, t0.y2]), back = grow([t0.x1, t0.y1]);
    const pts = [], W = [], idx = [];
    for (let k = back.length - 1; k >= 0; k--) { pts.push(back[k].p); W.push(back[k].w); idx.push(back[k].i); }
    pts.push([t0.x1, t0.y1]); pts.push([t0.x2, t0.y2]); W.push(t0.w); idx.push(seed);
    for (const s of fwd) { pts.push(s.p); W.push(s.w); idx.push(s.i); }
    // back widths belong to the segment ending at the next point: shift so W[k] is segment pts[k]->pts[k+1]
    // driver end = end whose nearest same-net pad belongs to the footprint with most pads (an IC); a guess
    const endScore = p => { let bd = Infinity, sc = 0; for (const pi of (board.nets[t0.net].pads || [])) { const pd = board.pads[pi], d = Math.hypot(pd.x - p[0], pd.y - p[1]);
      if (d < bd) { bd = d; const f = board.footprints[pd.fp]; sc = f ? f.pads.length : 0; } } return sc; };
    if (endScore(pts[pts.length - 1]) > endScore(pts[0])) { pts.reverse(); W.reverse(); }
    return { net: t0.net, pts, W, tracks: new Set(idx) };
  }
  function chainLen(c) { let L = 0; for (let k = 0; k + 1 < c.pts.length; k++) L += G.dist(c.pts[k][0], c.pts[k][1], c.pts[k + 1][0], c.pts[k + 1][1]); return L; }
  /** Seed search: among chains >= 15 mm, a segment >= 5 mm with >= 1.5 mm of copper-free room on one side along >= 70 % of it.
   *  Prefer the longest such chain; fall back to the longest chain and its freest segment. */
  function seedSearch(board, R) {
    const h = stackup(board).h, solidAt = (x, y, nx, ny) => { let m = 0; for (let q = -6; q <= 6; q++) if (!R.at(x + nx * q * h / 2, y + ny * q * h / 2)) m++; return m === 0; };
    const chains = [], seen = new Set();
    board.tracks.forEach((t, i) => { if (t.layer !== 'F.Cu' || !isSig(board, t.net) || seen.has(i)) return; const c = chainFrom(board, i); c.tracks.forEach(j => seen.add(j)); chains.push({ c, L: chainLen(c), kind: board.nets[c.net].intent.kind, cands: [] }); });
    chains.sort((a, b) => b.L - a.L);
    let fallback = null;
    for (const ch of chains) {
      const c = ch.c, L = ch.L, NB = buildNeighbors(board, c.net); let s0 = 0, tot = 0, sol = 0;
      for (let k = 0; k + 1 < c.pts.length; k++) { const [ax, ay] = c.pts[k], [bx, by] = c.pts[k + 1], l = G.dist(ax, ay, bx, by) || 1, n = Math.max(1, Math.floor(l / 0.5));
        for (let q = 0; q < n; q++) { tot++; if (solidAt(ax + (bx - ax) * (q + 0.5) / n, ay + (by - ay) * (q + 0.5) / n, -(by - ay) / l, (bx - ax) / l)) sol++; } }
      ch.solid = sol / Math.max(1, tot); // fraction of the chain over unbroken plane before the seed cut
      for (let k = 0; k + 1 < c.pts.length; k++) {
        const [ax, ay] = c.pts[k], [bx, by] = c.pts[k + 1], l = G.dist(ax, ay, bx, by); s0 += l; if (l < 1) continue;
        const mid = (s0 - l / 2) / L, ux = (bx - ax) / l, uy = (by - ay) / l, nx = -uy, ny = ux, n = Math.max(2, Math.floor(l / 0.5));
        for (const side of [1, -1]) {
          let free = 0;
          for (let q = 0; q < n; q++) {
            const x = ax + ux * l * (q + 0.5) / n, y = ay + uy * l * (q + 0.5) / n; let ok = true;
            for (let o = c.W[k] / 2 + 0.2; o <= c.W[k] / 2 + 1.5 + 1e-9; o += 0.25) {
              const px = x + nx * side * o, py = y + ny * side * o;
              if (!G.pointInPoly(px, py, board.outline) || gapAt(NB, px, py, 0) < 0.15) { ok = false; break; } }
            if (ok) free++;
          }
          let segSol = 0; for (let q = 0; q < n; q++) if (solidAt(ax + ux * l * (q + 0.5) / n, ay + uy * l * (q + 0.5) / n, nx, ny)) segSol++;
          const sc = { k, side, f: free / n, l, mid, solid: segSol / n };
          if (l >= 5 && sc.f >= 0.7 && sc.solid >= 0.9 && ch.solid >= 0.8) ch.cands.push(sc);
          if (ch === chains[0] && (!fallback || sc.f * Math.min(l, 5) > fallback.s.f * Math.min(fallback.s.l, 5))) fallback = { c, s: sc };
        }
      }
    }
    // passes in order of preference: single-ended kinds before diff-pair halves; long chains and mid-trace segments first
    // a >= 15 mm diff-pair half beats a 10-15 mm single-ended net: on esp32s3 the only 10-15 mm candidate (GPIO40, 10.9 mm)
    // has the slot over half its length, its bump merges with the open-load rise and it reads "always" (> 10 % even at 2 ns)
    const passes = [{ diff: false, minL: 15, pos: true }, { diff: true, minL: 15, pos: true }, { diff: false, minL: 10, pos: true }, { diff: false, minL: 10, pos: false },
      { diff: true, minL: 0, pos: true }, { diff: true, minL: 0, pos: false }];
    for (const p of passes) for (const ch of chains) {
      if (!p.diff && ch.kind === 'diff_pair') continue; if (p.diff && ch.kind !== 'diff_pair') continue; if (ch.L < p.minL) continue;
      const ok = ch.cands.filter(s => !p.pos || (s.mid >= 0.1 && s.mid <= 0.7)).sort((a, b) => b.l - a.l);
      if (ok.length) return { c: ch.c, s: ok[0], ok: true };
    }
    return fallback ? { c: fallback.c, s: fallback.s, ok: false } : { c: chains[0].c, s: { k: 0, side: 1, f: 0, l: 0 }, ok: false };
  }
  function defaultChain(board) {
    let best = null, bl = -1; const seen = new Set();
    board.tracks.forEach((t, i) => {
      if (t.layer !== 'F.Cu' || !isSig(board, t.net) || seen.has(i)) return;
      const c = chainFrom(board, i); c.tracks.forEach(j => seen.add(j)); const L = chainLen(c); if (L > bl) { bl = L; best = c; }
    });
    return best;
  }
  const cloneChain = c => ({ net: c.net, pts: c.pts.map(p => p.slice()), W: c.W.slice(), tracks: c.tracks });

  // ---------- neighbors on F.Cu ----------
  function buildNeighbors(board, net) {
    const g = new G.Grid(1.0), items = [];
    board.tracks.forEach(t => { if (t.layer !== 'F.Cu' || t.net === net) return; items.push({ k: 't', t }); g.insert(items.length - 1, (t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, G.dist(t.x1, t.y1, t.x2, t.y2) / 2 + t.w / 2); });
    board.pads.forEach(p => { if (!p.layers.includes('F.Cu') && !p.layers.some(l => l === '*.Cu')) return; if (p.net === net) return; items.push({ k: 'p', p }); g.insert(items.length - 1, p.x, p.y, Math.max(p.w, p.h) / 2); });
    return { g, items };
  }
  function gapAt(NB, x, y, w) {
    let best = Infinity;
    for (const id of NB.g.query(x, y, 2.0)) {
      const it = NB.items[id]; let d;
      if (it.k === 't') d = G.distPointSeg(x, y, it.t.x1, it.t.y1, it.t.x2, it.t.y2) - it.t.w / 2;
      else d = it.p.poly.length ? (G.pointInPoly(x, y, it.p.poly) ? 0 : G.distPointPolyEdge(x, y, it.p.poly)) : Math.hypot(x - it.p.x, y - it.p.y) - Math.max(it.p.w, it.p.h) / 2;
      if (d < best) best = d;
    }
    return Math.max(0.01, best - w / 2);
  }

  // ---------- model ----------
  function sample(page) {
    const st = page.state, c = st.chain, K = st.K, R = st.plane, NB = st.nb;
    const L = chainLen(c), N = Math.max(2, Math.round(L / DS)), ds = L / N;
    const out = { L, N, ds, x: [], y: [], seg: [], Z: new Float64Array(N), Z0: new Float64Array(N), v: new Float64Array(N), g: new Float64Array(N), vel: new Float64Array(N), bad: 0 };
    let seg = 0, s0 = 0, segL = G.dist(...c.pts[0], ...c.pts[1]);
    for (let i = 0; i < N; i++) {
      const s = (i + 0.5) * ds;
      while (s > s0 + segL && seg < c.pts.length - 2) { s0 += segL; seg++; segL = G.dist(...c.pts[seg], ...c.pts[seg + 1]); }
      const [ax, ay] = c.pts[seg], [bx, by] = c.pts[seg + 1], u = segL > 0 ? (s - s0) / segL : 0;
      const x = ax + (bx - ax) * u, y = ay + (by - ay) * u, nx = segL > 0 ? -(by - ay) / segL : 0, ny = segL > 0 ? (bx - ax) / segL : 1;
      const w = c.W[seg];
      let miss = 0; for (let q = -6; q <= 6; q++) { const o = q * K.h / 2; if (!R.at(x + nx * o, y + ny * o)) miss++; }
      const v = miss / 13, z0 = TL.z0(w, K.h, K.er), z2 = TL.z0(w, K.h2, K.er);
      let Z = (1 - v) * z0 + v * z2;
      const g = gapAt(NB, x, y, w);
      if (isFinite(g)) Z *= 1 - 0.3 * Math.exp(-1.5 * g / K.h);
      if (w / K.h < 0.1 || w / K.h > 2) out.bad++;
      const ee = (1 - v) * TL.eeff(w, K.h, K.er) + v * TL.eeff(w, K.h2, K.er);
      out.x.push(x); out.y.push(y); out.seg.push(seg);
      out.Z[i] = Math.max(5, Z); out.Z0[i] = z0; out.v[i] = v; out.g[i] = g; out.vel[i] = TL.C0 / Math.sqrt(ee);
    }
    let delay = 0; for (let i = 0; i < N; i++) delay += ds / out.vel[i];
    out.delay = delay; out.vmean = L / delay; out.tau = ds / out.vmean;
    return out;
  }
  function loadZ(smp) { return S.load === 'open' ? Infinity : S.load === '50' ? 50 : smp.Z[smp.N - 1]; }
  function worstRefl(smp, tr) {
    const tEnd = 2 * smp.delay + 2 * tr;
    const sim = TL.lattice(smp.Z, smp.tau, tr, S.Rs, smp.Z[smp.N - 1], tEnd), td = TL.tdr(sim, S.Rs, tr, smp.vmean);
    let w = 0; for (let k = 0; k < sim.steps; k++) { const d = td.d[k]; if (d < 0 || d > smp.L) continue; w = Math.max(w, Math.abs((td.z[k] - S.Zt) / (td.z[k] + S.Zt))); }
    return w * 100;
  }
  function solve(page) {
    const st = page.state, smp = sample(page); st.smp = smp;
    const tEnd = 8 * smp.delay + 1.5 * S.tr, ZL = loadZ(smp);
    const sim = TL.lattice(smp.Z, smp.tau, S.tr, S.Rs, ZL, tEnd); st.sim = sim; st.tdr = TL.tdr(sim, S.Rs, S.tr, smp.vmean);
    const vf = ZL === Infinity ? 1 : ZL / (S.Rs + ZL); st.vf = vf;
    let mx = 0; for (let k = 0; k < sim.steps; k++) mx = Math.max(mx, sim.vl[k]);
    st.os = Math.max(0, (mx - vf) / vf * 100);
    st.refl = worstRefl(smp, S.tr);
    st.score = Math.abs(S.tr - 100) < 0.5 ? st.refl : worstRefl(smp, 100);
    // rise time where worst reflection crosses 10 %, bisection in log tr over the slider range
    const lo0 = worstRefl(smp, 20), hi0 = worstRefl(smp, 2000);
    if (lo0 < 10) { st.mat = null; st.matTxt = 'never'; st.matSub = '20 ps–2 ns'; }
    else if (hi0 >= 10) st.mat = 2000, st.matTxt = 'always', st.matSub = '20 ps–2 ns';
    else { let a = Math.log(20), b = Math.log(2000); for (let it = 0; it < 10; it++) { const m = (a + b) / 2; if (worstRefl(smp, Math.exp(m)) >= 10) a = m; else b = m; }
      st.mat = Math.exp((a + b) / 2); st.matTxt = st.mat < 1000 ? st.mat.toFixed(0) + ' ps' : (st.mat / 1000).toFixed(2) + ' ns'; st.matSub = 'refl > 10 %'; }
    let zmn = Infinity, zmx = -Infinity; for (const z of smp.Z) { zmn = Math.min(zmn, z); zmx = Math.max(zmx, z); }
    st.zmn = zmn; st.zmx = zmx; st.dirty = false;
    readouts(page);
  }
  function setSub(id, text, bad) {
    const el = document.getElementById('sub-' + id); if (!el) return; el.textContent = text || '\u00a0';
    el.style.color = bad ? (LAB.css('critical') || '#ff5a4a') : '';
  }
  function readouts(page) {
    const st = page.state, smp = st.smp;
    const tk = document.getElementById('c15-trtick');
    if (tk) { if (st.mat && S.blind !== 'routing') { tk.style.display = 'block'; tk.style.left = 'calc(' + (Math.log(st.mat / 20) / Math.log(100) * 100).toFixed(2) + '% - 1px)'; } else tk.style.display = 'none'; }
    page.set('len', smp.L);
    { let g = Infinity; for (let i = 0; i < smp.N; i++) g = Math.min(g, smp.g[i]); const rule = (page.board.rules && page.board.rules.clearance) || 0.2;
      st.rule = rule; const bad = g < rule - 1e-6; page.set('gap', !isFinite(g) ? '> 2 mm' : g.toFixed(2) + ' mm'); setSub('gap', bad ? 'violation < ' + rule : 'rule ' + rule + ' mm', bad);
      const el = document.getElementById('tile-gap'); if (el) el.style.color = bad ? (LAB.css('critical') || '#ff5a4a') : ''; }
    if (S.blind === 'routing') { FIELD_TILES.forEach(t => page.set(t, 'hidden')); setSub('mat', ''); setSub('elen', ''); }
    else {
      page.set('zmin', st.zmn); page.set('zmax', st.zmx); page.set('refl', st.refl); page.set('os', st.os); page.set('delay', smp.delay);
      const r = smp.delay / S.tr; page.set('elen', r.toFixed(2)); setSub('elen', r < 1 / 6 ? 'electrically short' : 'not short');
      page.set('mat', st.matTxt); setSub('mat', st.matSub);
    }
    const sb = document.getElementById('c15-sb'), sf = document.getElementById('c15-sf'), sd = document.getElementById('c15-sd');
    if (sb) {
      if (S.blind === 'routing') { sb.textContent = 'routing'; sf.textContent = 'hidden'; sd.textContent = '–'; }
      else if (S.blind === 'revealed') { sb.textContent = st.blindScore.toFixed(1) + ' %'; sf.textContent = st.score.toFixed(1) + ' %';
        sd.textContent = (st.blindScore > 0 ? ((st.score - st.blindScore) / st.blindScore * 100).toFixed(0) : '0') + ' %'; }
      else { sb.textContent = '–'; sf.textContent = st.score.toFixed(1) + ' %'; sd.textContent = '–'; }
    }
  }

  // ---------- seed slot ----------
  function seedSlot(page, seed) {
    const c = page.state.chain, R = page.state.plane, bk = seed.k, bl = G.dist(...c.pts[bk], ...c.pts[bk + 1]);
    const [ax, ay] = c.pts[bk], [bx, by] = c.pts[bk + 1], len = Math.min(5, Math.max(1, bl - 1)), ux = (bx - ax) / bl, uy = (by - ay) / bl;
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    R.stroke(mx - ux * len / 2, my - uy * len / 2, mx + ux * len / 2, my + uy * len / 2, 0.6, 0);
    page.state.slot = { x: mx, y: my, len };
  }

  // ---------- geometry hits ----------
  function hitVertex(page, pt) { const c = page.state.chain, tol = page.view.px(9); let b = -1, bd = tol; c.pts.forEach((p, i) => { const d = G.dist(pt.x, pt.y, p[0], p[1]); if (d < bd) { bd = d; b = i; } }); return b; }
  function hitSeg(page, pt) { const c = page.state.chain; let b = -1, bd = Infinity; for (let k = 0; k + 1 < c.pts.length; k++) { const d = G.distPointSeg(pt.x, pt.y, ...c.pts[k], ...c.pts[k + 1]); const tol = Math.max(c.W[k] * EXAG / 2, page.view.px(6)); if (d < tol && d < bd) { bd = d; b = k; } } return b; }
  function arcAt(page, pt) { const c = page.state.chain; let s = 0, best = null, bd = Infinity; for (let k = 0; k + 1 < c.pts.length; k++) { const r = G.pointSeg(pt.x, pt.y, ...c.pts[k], ...c.pts[k + 1]); const l = G.dist(...c.pts[k], ...c.pts[k + 1]); if (r.d < bd) { bd = r.d; best = s + r.t * l; } s += l; } return { s: best, d: bd }; }
  function pointAt(page, s) { const c = page.state.chain; for (let k = 0; k + 1 < c.pts.length; k++) { const l = G.dist(...c.pts[k], ...c.pts[k + 1]); if (s <= l || k === c.pts.length - 2) { const u = l > 0 ? Math.max(0, Math.min(1, s / l)) : 0; return [c.pts[k][0] + (c.pts[k + 1][0] - c.pts[k][0]) * u, c.pts[k][1] + (c.pts[k + 1][1] - c.pts[k][1]) * u]; } s -= l; } return c.pts[0]; }
  function deleteVertex(page, vi) { const c = page.state.chain; if (vi <= 0 || vi >= c.pts.length - 1) return false; c.pts.splice(vi, 1); c.W.splice(vi, 1); page.state.dirty = true; return true; }

  function setStep1(page) {
    const li = document.querySelector('.lab-side ol li'); if (!li) return; const sd = page.state.seed, c = page.state.chain;
    if (!sd || !sd.ok) { li.textContent = 'No segment on this board has free room beside it: Patch (P) the slot away, or cut your own with the knife (K), and watch the red stretch and the TDR bump follow.'; return; }
    const [ax, ay] = c.pts[sd.s.k], [bx, by] = c.pts[sd.s.k + 1], l = G.dist(ax, ay, bx, by), nx = -(by - ay) / l * sd.s.side, ny = (bx - ax) / l * sd.s.side;
    const dir = [Math.abs(ny) > 0.38 ? (ny > 0 ? 'down' : 'up') : '', Math.abs(nx) > 0.38 ? (nx > 0 ? 'right' : 'left') : ''].filter(Boolean).join('-');
    li.textContent = 'Drag the segment over the purple-outlined slot toward the open side (' + dir + ', away from the neighboring tracks): the red stretch on the ribbon and the bump on the TDR at that distance shrink, and Worst reflection falls.';
  }
  function fitTrace(page) { const bb = G.bbox(page.state.chain.pts); page.view.resize(); page.view.fit([bb[0] - 3, bb[1] - 3, bb[2] + 3, bb[3] + 3], 0); }
  function setChain(page, c) {
    const st = page.state, K = st.K, cnt = {};
    c.W.forEach((w, k) => { const key = w.toFixed(3); cnt[key] = (cnt[key] || 0) + G.dist(...c.pts[k], ...c.pts[k + 1]); });
    const wNom = +Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    st.nominal = Math.round(TL.z0(wNom, K.h, K.er)); st.wNom = wNom; S.nominal = st.nominal; S.Zt = st.nominal; S.Rs = st.nominal; syncSliders(); st.chain = c; st.start = cloneChain(c); st.nb = buildNeighbors(page.board, c.net); st.dirty = true; st.ghost = null;
    fitTrace(page);
    const n = document.getElementById('c15-net'); if (n) n.innerHTML = page.board.nets[c.net].name + ' (' + page.board.nets[c.net].intent.kind + ')' +
      (page.board.nets[c.net].intent.kind === 'diff_pair' ? '<br>half of a differential pair, treated single-ended here; its partner counts as neighboring copper' : '');
  }

  // ---------- charts ----------
  function chartCtx(cv) {
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); return { c, w, h };
  }
  function niceStep(span, n) { const raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p; return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p; }
  function axes(c, box, xr, yr, xt, yt, title) {
    const ink = LAB.css('ink') || '#e4e1d8', mut = LAB.css('muted') || '#8a877e', grid = LAB.css('grid') || '#26282b', axc = LAB.css('axis') || '#4a4c4e';
    c.font = "10px 'Roboto Mono', monospace"; c.lineWidth = 1;
    const X = v => box.x + (v - xr[0]) / (xr[1] - xr[0]) * box.w, Y = v => box.y + box.h - (v - yr[0]) / (yr[1] - yr[0]) * box.h;
    const sx = niceStep(xr[1] - xr[0], 6), sy = niceStep(yr[1] - yr[0], 4);
    c.setLineDash([2, 4]); c.strokeStyle = grid; c.fillStyle = mut;
    c.textAlign = 'center'; c.textBaseline = 'top';
    for (let v = Math.ceil(xr[0] / sx) * sx; v <= xr[1] + 1e-9; v += sx) { const x = Math.round(X(v)) + 0.5; c.beginPath(); c.moveTo(x, box.y); c.lineTo(x, box.y + box.h); c.stroke(); c.fillText(+v.toFixed(3) + '', x, box.y + box.h + 4); }
    c.textAlign = 'right'; c.textBaseline = 'middle';
    for (let v = Math.ceil(yr[0] / sy) * sy; v <= yr[1] + 1e-9; v += sy) { const y = Math.round(Y(v)) + 0.5; c.beginPath(); c.moveTo(box.x, y); c.lineTo(box.x + box.w, y); c.stroke(); c.fillText(+v.toFixed(3) + '', box.x - 5, y); }
    c.setLineDash([]); c.strokeStyle = axc; c.beginPath(); c.moveTo(box.x + 0.5, box.y); c.lineTo(box.x + 0.5, box.y + box.h + 0.5); c.lineTo(box.x + box.w, box.y + box.h + 0.5); c.stroke();
    c.fillStyle = mut; c.textAlign = 'center'; c.textBaseline = 'bottom'; c.fillText(xt, box.x + box.w / 2, box.y + box.h + 30);
    c.save(); c.translate(box.x - 40, box.y + box.h / 2); c.rotate(-Math.PI / 2); c.textBaseline = 'middle'; c.fillText(yt, 0, 0); c.restore();
    c.fillStyle = ink; c.textAlign = 'left'; c.textBaseline = 'top'; c.font = "500 11px 'Roboto Mono', monospace"; c.fillText(title, box.x, 6);
    return { X, Y };
  }
  function legendLine(c, xr, y, items) {
    c.font = "10px 'Roboto Mono', monospace"; c.textBaseline = 'middle'; c.textAlign = 'left';
    let x = xr - items.reduce((a, it) => a + 26 + c.measureText(it.label).width, 0);
    for (const it of items) { c.strokeStyle = it.color; c.lineWidth = it.lw || 1; c.globalAlpha = it.alpha || 1; c.setLineDash(it.dash || []); c.beginPath(); c.moveTo(x, y); c.lineTo(x + 16, y); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
      c.fillStyle = LAB.css('muted') || '#8a877e'; c.fillText(it.label, x + 20, y); x += 26 + c.measureText(it.label).width; }
  }
  function drawCharts(page) {
    const st = page.state, smp = st.smp; if (!smp || !st.cv1) return;
    // chart 1: Z vs distance
    { const { c, w, h } = chartCtx(st.cv1), box = { x: 52, y: 24, w: w - 66, h: h - 64 }; st.box1 = box;
      const xmax = smp.L * 1.08;
      let lo = Math.min(S.Zt, st.zmn), hi = Math.max(S.Zt, st.zmx);
      const td = st.tdr; for (let k = 0; k < td.z.length; k++) if (td.d[k] >= 0 && td.d[k] <= smp.L) { lo = Math.min(lo, td.z[k]); hi = Math.max(hi, td.z[k]); }
      const yr = [S.Zt * 0.6, S.Zt * 2.0]; // fixed: target -40 % to +100 %, so a drag never rescales
      const A = axes(c, box, [0, xmax], yr, 'distance along trace from driver (mm)', 'Z (Ω)', `TDR · rise ${S.tr.toFixed(0)} ps`);
      c.save(); c.beginPath(); c.rect(box.x, box.y, box.w, box.h); c.clip();
      c.strokeStyle = NEUTRAL; c.setLineDash([6, 4]); c.lineWidth = 1; c.beginPath(); c.moveTo(box.x, A.Y(S.Zt)); c.lineTo(box.x + box.w, A.Y(S.Zt)); c.stroke(); c.setLineDash([]);
      c.strokeStyle = LAB.SERIES[4]; c.globalAlpha = 0.6; c.beginPath();
      for (let i = 0; i < smp.N; i++) { const y = A.Y(smp.Z[i]); if (i === 0) c.moveTo(A.X(0), y); else c.lineTo(A.X(i * smp.ds), y); c.lineTo(A.X((i + 1) * smp.ds), y); }
      c.stroke(); c.globalAlpha = 1;
      c.strokeStyle = LAB.SERIES[0]; c.lineWidth = 2; c.beginPath(); let started = false;
      for (let k = 0; k < td.z.length; k++) { if (td.d[k] < 0 || td.d[k] > xmax) continue; const x = A.X(td.d[k]), y = A.Y(td.z[k]); if (!started) { c.moveTo(x, y); started = true; } else c.lineTo(x, y); }
      c.stroke();
      // stretches over a plane void (v > 0)
      c.fillStyle = 'rgba(164,94,224,0.14)';
      for (let i = 0; i < smp.N; i++) { if (smp.v[i] <= 0) continue; let j = i; while (j + 1 < smp.N && smp.v[j + 1] > 0) j++;
        c.fillRect(A.X(i * smp.ds), box.y, Math.max(1, A.X((j + 1) * smp.ds) - A.X(i * smp.ds)), box.h); i = j; }
      // trace end marker
      c.strokeStyle = LAB.css('axis') || '#4a4c4e'; c.lineWidth = 1; c.beginPath(); c.moveTo(Math.round(A.X(smp.L)) + 0.5, box.y); c.lineTo(Math.round(A.X(smp.L)) + 0.5, box.y + box.h); c.stroke();
      if (st.cursor != null) { const x = Math.round(A.X(st.cursor)) + 0.5; c.strokeStyle = LAB.css('ink'); c.beginPath(); c.moveTo(x, box.y); c.lineTo(x, box.y + box.h); c.stroke(); }
      c.restore();
      c.fillStyle = LAB.css('muted'); c.font = "10px 'Roboto Mono', monospace"; c.textAlign = 'right'; c.textBaseline = 'bottom'; c.fillText('load ' + (S.load === 'open' ? 'open' : S.load === '50' ? '50 Ω' : 'matched'), A.X(smp.L) - 3, box.y + 12);
      if (smp.delay / S.tr < 1 / 6) { c.textAlign = 'left'; c.textBaseline = 'top'; c.fillStyle = LAB.css('warning') || '#e6c229';
        c.fillText('electrically short: the edge sees the load, not the geometry', box.x + 6, box.y + 4); c.textBaseline = 'bottom'; }
      if (st.cursor != null) { const i = Math.max(0, Math.min(smp.N - 1, Math.floor(st.cursor / smp.ds))); c.textAlign = 'left'; c.fillStyle = LAB.css('ink');
        c.fillText(`${st.cursor.toFixed(1)} mm · Z ${smp.Z[i].toFixed(1)} Ω · void ${(smp.v[i] * 100).toFixed(0)} %`, box.x + 6, box.y + box.h - 4); }
      legendLine(c, w - 8, 12, [{ color: LAB.SERIES[0], lw: 2, label: 'apparent (TDR)' }, { color: LAB.SERIES[4], alpha: 0.6, label: 'true local Z' }, { color: NEUTRAL, dash: [6, 4], label: 'target' }, { color: 'rgba(164,94,224,0.5)', lw: 8, label: 'over void' }]);
    }
    // chart 2: receiver volts vs time
    { const { c, w, h } = chartCtx(st.cv2), box = { x: 52, y: 24, w: w - 66, h: h - 64 }; st.box2 = box;
      const sim = st.sim, tmax = (sim.steps - 1) * sim.dt; let mx = st.vf * 1.1; for (let k = 0; k < sim.steps; k++) mx = Math.max(mx, sim.vl[k]);
      const yr = [-0.1, Math.ceil(mx * 10 + 0.5) / 10];
      const A = axes(c, box, [0, tmax], yr, 'time (ps)', 'receiver (V)', `Receiver edge · 1 V step via ${S.Rs.toFixed(0)} Ω`);
      st.A2 = A; st.tmax2 = tmax;
      c.save(); c.beginPath(); c.rect(box.x, box.y, box.w, box.h); c.clip();
      c.strokeStyle = NEUTRAL; c.setLineDash([6, 4]); c.lineWidth = 1; c.beginPath();
      const t0 = smp.delay; c.moveTo(A.X(0), A.Y(0)); c.lineTo(A.X(t0), A.Y(0)); c.lineTo(A.X(t0 + S.tr), A.Y(st.vf)); c.lineTo(A.X(tmax), A.Y(st.vf)); c.stroke(); c.setLineDash([]);
      c.strokeStyle = LAB.SERIES[0]; c.lineWidth = 2; c.beginPath();
      const stride = Math.max(1, Math.floor(sim.steps / (box.w * 2)));
      for (let k = 0; k < sim.steps; k += stride) { const x = A.X(k * sim.dt), y = A.Y(sim.vl[k]); if (k === 0) c.moveTo(x, y); else c.lineTo(x, y); }
      c.stroke();
      if (st.cursor != null) { const t = st.cursor / smp.vmean + S.tr / 2, x = Math.round(A.X(t)) + 0.5; c.strokeStyle = LAB.css('ink'); c.lineWidth = 1; c.beginPath(); c.moveTo(x, box.y); c.lineTo(x, box.y + box.h); c.stroke(); }
      c.restore();
      legendLine(c, w - 8, box.y + 10, [{ color: LAB.SERIES[0], lw: 2, label: 'receiver' }, { color: NEUTRAL, dash: [6, 4], label: 'ideal' }]);
    }
  }

  // ---------- board drawing ----------
  function drawScene(page, ctx, view) {
    const st = page.state, b = page.board, R = st.plane, c = st.chain, smp = st.smp;
    view.board(ctx); LAB.draw.outline(ctx, view, b);
    if (R.dirty) planeImage(R);
    ctx.imageSmoothingEnabled = false; ctx.drawImage(R.img, R.x0, R.y0, R.nx * CELL, R.ny * CELL);
    const strokeCuts = () => { if (R.cutPath) { ctx.strokeStyle = LAB.SERIES[3]; ctx.lineWidth = view.px(1.2); ctx.stroke(R.cutPath); } };
    strokeCuts();
    // rest of the board, muted
    ctx.lineCap = 'round';
    for (let i = 0; i < b.tracks.length; i++) { const t = b.tracks[i]; if (t.layer !== 'F.Cu' || (t.net === c.net && c.tracks.has(i))) continue;
      ctx.globalAlpha = 0.4; ctx.strokeStyle = '#6b7178'; ctx.lineWidth = t.w; ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); }
    ctx.globalAlpha = 1;
    LAB.draw.pads(ctx, view, b, { side: 'F', color: p => p.net === c.net ? '#b9b5aa' : 'rgba(107,113,120,0.55)' });
    LAB.draw.vias(ctx, view, b, { color: () => 'rgba(107,113,120,0.6)' });
    // ghost of the blind route
    if (st.ghost) { ctx.strokeStyle = '#d8d5cc'; ctx.globalAlpha = 0.7; ctx.lineWidth = view.px(1.2); ctx.setLineDash([view.px(5), view.px(4)]);
      ctx.beginPath(); st.ghost.pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1; }
    // trace
    if (S.field && smp) {
      ctx.lineCap = 'butt';
      for (let i = 0; i < smp.N; i++) {
        const w = c.W[smp.seg[i]] * EXAG, a = Math.max(0, i - 0.5), bnd = Math.min(smp.N - 1, i + 0.5);
        let p0 = interp(smp, a), p1 = interp(smp, bnd); const l = G.dist(p0[0], p0[1], p1[0], p1[1]) || 1, ex = 0.04 / l;
        p0 = [p0[0] - (p1[0] - p0[0]) * ex, p0[1] - (p1[1] - p0[1]) * ex]; p1 = [p1[0] + (p1[0] - p0[0]) * ex, p1[1] + (p1[1] - p0[1]) * ex];
        ctx.strokeStyle = divColor((smp.Z[i] - S.Zt) / S.Zt); ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
      }
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      // true copper outline: thin centre line at true width edge
      for (let k = 0; k + 1 < c.pts.length; k++) { ctx.strokeStyle = 'rgba(14,15,16,0.55)'; ctx.lineWidth = view.px(1); const [ax, ay] = c.pts[k], [bx, by] = c.pts[k + 1];
        const l = G.dist(ax, ay, bx, by) || 1, nx = -(by - ay) / l * c.W[k] / 2, ny = (bx - ax) / l * c.W[k] / 2;
        ctx.beginPath(); ctx.moveTo(ax + nx, ay + ny); ctx.lineTo(bx + nx, by + ny); ctx.moveTo(ax - nx, ay - ny); ctx.lineTo(bx - nx, by - ny); ctx.stroke(); }
    } else {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = LAB.netColor(b, c.net);
      for (let k = 0; k + 1 < c.pts.length; k++) { ctx.lineWidth = c.W[k]; ctx.beginPath(); ctx.moveTo(...c.pts[k]); ctx.lineTo(...c.pts[k + 1]); ctx.stroke(); }
    }
    strokeCuts(); // outline again over the ribbon so the void reads under it
    if (smp) { // segments closer than the clearance rule to other-net copper: thin critical outline
      ctx.strokeStyle = LAB.css('critical') || '#ff5a4a'; ctx.lineWidth = view.px(1.2); const bad = new Set();
      for (let i = 0; i < smp.N; i++) if (smp.g[i] < (st.rule || 0.2) - 1e-6) bad.add(smp.seg[i]);
      for (const k of bad) { if (!c.pts[k + 1]) continue; const [ax, ay] = c.pts[k], [bx, by] = c.pts[k + 1], l = G.dist(ax, ay, bx, by) || 1, h = c.W[k] * EXAG / 2 + view.px(2), nx = -(by - ay) / l * h, ny = (bx - ax) / l * h;
        ctx.beginPath(); ctx.moveTo(ax + nx, ay + ny); ctx.lineTo(bx + nx, by + ny); ctx.lineTo(bx - nx, by - ny); ctx.lineTo(ax - nx, ay - ny); ctx.closePath(); ctx.stroke(); }
    }
    // handles
    const hs = view.px(3.5);
    c.pts.forEach((p, i) => { const end = i === 0 || i === c.pts.length - 1; ctx.fillStyle = end ? '#6b7178' : '#e4e1d8';
      if (i === st.hv) ctx.fillStyle = LAB.ACCENT; ctx.fillRect(p[0] - hs, p[1] - hs, hs * 2, hs * 2); });
    if (st.hseg >= 0 && st.hv < 0 && S.tool === 'trace') { const k = st.hseg; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1); ctx.beginPath(); ctx.moveTo(...c.pts[k]); ctx.lineTo(...c.pts[k + 1]); ctx.stroke(); }
    // linked cursor
    if (st.cursor != null && S.field) { const p = pointAt(page, st.cursor); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = view.px(1.5); ctx.beginPath(); ctx.arc(p[0], p[1], view.px(9), 0, Math.PI * 2); ctx.stroke(); }
    // tool brush preview
    if ((S.tool === 'knife' || S.tool === 'patch') && page.mouse) { ctx.strokeStyle = S.tool === 'knife' ? '#ffffff' : '#9aa3ad'; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(3), view.px(3)]);
      ctx.beginPath(); ctx.arc(page.mouse.x, page.mouse.y, S.tool === 'knife' ? KNIFE_R : PATCH_R, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
    view.screen(ctx);
    ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.fillStyle = '#e4e1d8'; ctx.textBaseline = 'bottom'; ctx.textAlign = 'center';
    [[c.pts[0], 'DRIVER'], [c.pts[c.pts.length - 1], 'RECEIVER']].forEach(([p, t]) => { const [sx, sy] = view.toScreen(p[0], p[1]); ctx.fillText(t, sx, sy - 10); });
    drawLegend(page, ctx, view);
  }
  function interp(smp, f) { const i = Math.floor(f), u = f - i; if (i >= smp.N - 1) return [smp.x[smp.N - 1], smp.y[smp.N - 1]]; return [smp.x[i] + (smp.x[i + 1] - smp.x[i]) * u, smp.y[i] + (smp.y[i + 1] - smp.y[i]) * u]; }
  function drawLegend(page, ctx, view) { // compact, bottom-left above the hint line
    const w = 180, x = 12, y = view.h - 66;
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const smp = page.state.smp, warn = smp && smp.bad ? ' · ' + smp.bad + ' samples outside IPC-2141 w/h' : '';
    const t2 = (S.field ? 'ribbon ' + EXAG + '× width · ' : '') + 'In1 ' + CELL + ' mm/cell, dark = void · purple = your cuts' + warn;
    const bw = Math.max(ctx.measureText(t2).width, S.field ? w + 300 : 0) + 12;
    ctx.fillStyle = 'rgba(20,21,22,0.9)'; ctx.fillRect(x - 6, y - 6, bw, 34);
    if (S.field) {
      ctx.fillStyle = '#e4e1d8'; ctx.fillText('Z vs ' + S.Zt.toFixed(0) + ' Ω', x, y + 5);
      const rx = x + 92; for (let i = 0; i < w; i++) { ctx.fillStyle = divColor(legendD(i / (w - 1))); ctx.fillRect(rx + i, y, 1, 10); }
      ctx.fillStyle = '#8a877e'; ctx.textAlign = 'right'; ctx.fillText((S.Zt * 0.7).toFixed(0), rx - 3, y + 5); ctx.textAlign = 'left';
            ctx.fillText((S.Zt * 2.5).toFixed(0) + ' Ω (+30 %: ' + (S.Zt * 1.3).toFixed(0) + ', then pale)', rx + w + 4, y + 5);
      ctx.fillStyle = '#e4e1d8'; ctx.fillRect(rx + w * 0.3, y - 2, 1, 14); ctx.fillRect(rx + w * 0.6, y - 2, 1, 14);
    }
    ctx.fillStyle = smp && smp.bad ? '#e6c229' : '#8a877e'; ctx.fillText(t2, x, y + 19);
    ctx.strokeStyle = LAB.SERIES[3]; ctx.lineWidth = 1;
  }

  // ---------- page ----------
  const fmt = (v, d) => v.toFixed(d);
  const controls = `
    <div class="c15-note">Net: <span id="c15-net">–</span></div>
    <div class="c15-btns"><button class="ax-btn on" id="c15-field">Field: on</button><button class="ax-btn" id="c15-blind">Blind test</button></div>
    <div class="c15-btns" id="c15-tools"><button class="ax-btn on" data-tool="trace">Trace (T)</button><button class="ax-btn" data-tool="knife">Knife (K)</button><button class="ax-btn" data-tool="patch">Patch (P)</button></div>
    <label>Rise time <span id="c15-trv">100 ps</span></label><input type="range" id="c15-tr" min="0" max="1000" step="any" value="${(1000 * Math.log(5) / Math.log(100)).toFixed(3)}">
    <label>Source Rs <span id="c15-rsv">50 Ω</span></label><input type="range" id="c15-rs" min="10" max="100" step="1" value="50">
    <label>Target Z <span id="c15-ztv">50 Ω</span></label><input type="range" id="c15-zt" min="30" max="100" step="1" value="50">
    <div class="c15-btns"><button class="ax-btn" id="c15-znom">nominal</button><button class="ax-btn" id="c15-z50">50 Ω</button><span class="c15-note">sets target and Rs</span></div>
    <label>Load <select id="c15-load"><option value="open">open</option><option value="50">50 Ω</option><option value="matched">matched (Z of last section)</option></select></label>
    <div class="c15-note">Shift+wheel or [ ] over a segment: width 0.10 to 1.00 mm. Double-click a segment: add vertex. Right-click or Alt-click a vertex: delete. Click another F.Cu signal track: study it.</div>`;

  const page = LAB.page({
    num: '15', title: 'Impedance ribbon', stream: 'C fields', board: 'esp32s3', boards: ['esp32s3', 'qwiic', 'motor'],
    idea: 'The trace is a ribbon colored by how far its local impedance sits from target. Under it, a TDR and the receiver edge re-simulate on every drag: pull the trace over a plane cut and a bump rises at that spot; drop the rise time and the edge starts to ring.',
    assumption: 'A live impedance ribbon and TDR make you change where a fast trace crosses plane voids and neck-downs, and tell you at what rise time it starts to matter. Measured: the field route has at most half the worst reflection of the blind route at 100 ps.',
    tryThis: ['Drag the segment over the purple-outlined slot toward the open side.',
      'Knife (K) a cut across the trace, then sweep rise time from 2 ns down to 20 ps: watch where the TDR goes flat ("electrically short") and where the receiver edge starts to ring.',
      'Press Blind test, route around the slot as you would in KiCad, press Reveal, then improve it with the field on: the scorecard compares worst reflection at 100 ps.'],
    faked: [
      'Microstrip Z0 (Ω), IPC-2141: Z0 = 87/√(εr+1.41)·ln(5.98h/(0.8w+t)), t = 35 µm, valid 0.1 < w/h < 2 (samples outside are counted on the canvas). h, εr from the board stackup (F.Cu to In1.Cu prepreg).',
      'Plane void proxy: v = fraction of In1.Cu plane cells missing in 13 points across ±3h; Z = (1−v)·Z0(h) + v·Z0(h2), h2 = F.Cu to In2.Cu. A proxy, not a field solve.',
      'Same-layer neighbor proxy: Z ← Z·(1 − 0.3·e^(−1.5g/h)), g = edge gap to nearest other-net F.Cu track or pad (uniform 1 mm grid). Proxy fit, about ±15 %. F.Cu pour is ignored.',
      'Velocity v = c/√εeff, εeff = (εr+1)/2 + (εr−1)/2·(1+12h/w)^(−1/2), blended by v like Z. Delay (ps) = Σ ds/v. The lattice uses equal 0.25 mm sections with one mean velocity L/delay, sub-divided when ds/v > tr/5.',
      'TDR: lossless 1D wave-scattering lattice, ρ = (Z2−Z1)/(Z2+Z1) at each joint, ideal ramp 0→1 V behind Rs, run for four round trips. Apparent Z from the reflection coefficient: the source launches V_inc = Z1/(Rs+Z1)·1 V into the first section Z1; a returning wave b shows at the source node as (1+Γs)·b, Γs = (Rs−Z1)/(Rs+Z1), so b = (V0 − V_inc)/(1+Γs), ρ = b/V_inc and Z_app = Z1(1+ρ)/(1−ρ), plotted at distance v(t − tr/2)/2. Rs cancels for each first reflection, so the reading does not depend on the source. Not removed: when Rs ≠ Z1 the source re-reflects Γs·b back down the line, which adds a small ghost of each bump at twice its distance.',
      'Ribbon color: d = (Z − Z_target)/Z_target, blue at −30 %, neutral at 0, red at +30 %, then fading to a pale tip at +100 % so a plane void still stands out on a trace that is already high.',
      'Worst reflection (%) = max |Z_app − Z_target|/(Z_app + Z_target) along the trace, from a second run with the load matched so the far end does not count. Scorecard uses the same at 100 ps.',
      'Receiver overshoot (%) = (max V_load − V_final)/V_final, V_final = DC divider of Rs and load. Delay/rise time below 1/6 shows "short".',
      'Stubs that T into the middle of a trace segment (two on GPIO17) are not part of the studied chain and do not follow a drag; their stub capacitance is not modeled.',
      'Seed: among F.Cu signal/diff_pair/clock chains ≥ 15 mm, the longest one with a segment ≥ 5 mm that has ≥ 1.5 mm of copper-free room on one side along ≥ 70 % of it (probes every 0.25 mm out to 1.5 mm, ≥ 0.15 mm from other-net copper, inside the outline). The 1.2 × 5 mm slot is cut under that segment.',
      'Min gap (mm) = smallest edge-to-edge distance from the studied trace to other-net F.Cu tracks or pads, at the 0.25 mm samples (searched within 2 mm). Below the board clearance rule it reads "violation" and the segment gets a red outline: a DRC problem, not an impedance result.',
      'Differential pairs: a diff_pair net (USB_DN on esp32s3) is modeled single-ended. Its partner is ordinary neighboring copper in the gap proxy; odd/even-mode and differential impedance are not computed. The seed search prefers signal and clock nets: chains of 15 mm or more first, then diff-pair halves of 15 mm or more, then single-ended chains of 10 mm or more.',
      'The F.Cu ground pour is not counted as a same-layer neighbor; only other-net tracks and pads are.',
      'Matters below = rise time at which worst reflection crosses 10 %, by 10-step bisection in log(tr) over 20 ps to 2 ns, recomputed on every change. Shown as a tick under the rise-time slider.',
      'Default target Z and Rs = Z0 of the trace\'s most common width over solid plane (IPC-2141), rounded to 1 Ω.',
      'Not modeled: loss, dispersion, pad and stub capacitance, vias (proxy cut), coupling, return-path inductance at a void beyond the Z proxy. A 2D field solver would differ by 10 to 20 %.',
      `Plane raster ${CELL} mm per cell from the In1.Cu zone fill; antipads of radius drill/2 + ${ANTI} mm for other-net vias and through-hole pads. Knife clears ${KNIFE_R * 2} mm wide, patch refills ${PATCH_R * 2} mm inside the zone outline. Ribbon drawn ${EXAG}× true width.`,
      `Self-check 1: w 0.3, h 0.2, εr 4.3 → expected 53.5 Ω; this page: <b>${SC.z0.toFixed(2)} Ω</b>.`,
      `Self-check 2: uniform 50 Ω line, Rs 50 Ω, matched load → expected 0 % reflection; this page: <b>${(SC.matchedWorst * 100).toFixed(4)} %</b>. A 50→100 Ω step → expected 33.3 %; this page: <b>${(SC.stepRho * 100).toFixed(2)} %</b>.`,
      `Self-check 3: uniform 50 Ω line, Rs 25 Ω, matched load → apparent TDR Z expected 50 Ω (V_inc = Z1/(Rs+Z1) = 0.667 V); this page: <b>${SC.rs25.toFixed(2)} Ω</b>.`,
      `Self-check 4: 50→100 Ω step read through Rs 25 / 50 / 100 Ω → expected 100 Ω each; this page: <b>${SC.stepZ.map(v => v.toFixed(2)).join(' / ')} Ω</b>.`,
    ],
    tiles: [
      { id: 'zmin', label: 'Z min', unit: 'Ω', digits: 1 },
      { id: 'zmax', label: 'Z max', unit: 'Ω', digits: 1 },
      { id: 'refl', label: 'Worst reflection', unit: '%', digits: 1 },
      { id: 'os', label: 'Rx overshoot', unit: '%', digits: 1 },
      { id: 'delay', label: 'Delay', unit: 'ps', digits: 0 },
      { id: 'elen', label: 'Delay / rise' },
      { id: 'mat', label: 'Matters below' },
      { id: 'len', label: 'Trace length', unit: 'mm', digits: 2 },
      { id: 'gap', label: 'Min gap (F.Cu)' },
    ],
    controls,
    hint: 'drag vertex or segment · shift+wheel: width · right-drag: pan · wheel: zoom · F: field',
    onBoard(page) {
      const st = page.state; st.K = stackup(page.board); page.tip(null);
      st.plane = rasterProto({}); Object.assign(st.plane, buildPlaneWith(page.board, st.plane));
      const seed = seedSearch(page.board, st.plane); st.seed = seed;
      setChain(page, seed.c); seedSlot(page, seed.s); setStep1(page);
      st.hv = -1; st.hseg = -1; st.cursor = null; S.blind = null; st.blindScore = 0; setBlindBtn();
      solve(page);
    },
    frame(page) { if (page.state.dirty) solve(page);
      if (!page.state.fitted) { page.state.fitted = true; fitTrace(page); } // after layout settles, centre the trace in the canvas
      if (window.C15) { const r = page.canvas.getBoundingClientRect(); const k = [r.left, r.top, r.width, r.height].map(v => v.toFixed(1)).join(','); if (!window.C15.rects.has(k)) { window.C15.rects.add(k); window.C15.rectLog.push([Math.round(performance.now()), page.dragging(), k]); } } },
    draw(page, ctx, view) { drawScene(page, ctx, view); drawCharts(page); },
    drag: {
      down(page, pt, ev) {
        const st = page.state; page.tip(null);
        if (S.tool === 'knife' || S.tool === 'patch') { st.brush = pt; paint(page, pt, pt); return true; }
        const vi = hitVertex(page, pt);
        if (vi >= 0 && (ev.altKey)) { deleteVertex(page, vi); return true; }
        if (vi > 0 && vi < st.chain.pts.length - 1) { st.dv = vi; st.dseg = -1; return true; }
        const si = hitSeg(page, pt);
        if (si >= 0) { // KiCad-style: the segment moves, short jogs join it to the fixed neighbours (zero-length jogs removed on release)
          const c = st.chain, w = c.W[si]; c.pts.splice(si + 1, 0, c.pts[si].slice(), c.pts[si + 1].slice()); c.W.splice(si, 1, w, w, w);
          st.dseg = si + 1; st.dv = -1; st.last = pt; return true; }
        const ti = LAB.hit.track(page.board, pt.x, pt.y, { layer: 'F.Cu', tol: page.view.px(6) });
        if (ti >= 0 && isSig(page.board, page.board.tracks[ti].net) && !st.chain.tracks.has(ti)) {
          if (S.blind) return true; setChain(page, chainFrom(page.board, ti)); return true; }
        return false;
      },
      move(page, pt) {
        const st = page.state, c = st.chain;
        if (S.tool !== 'trace') { paint(page, st.brush, pt); st.brush = pt; return; }
        if (st.dv >= 0) { c.pts[st.dv] = [pt.x, pt.y]; st.dirty = true; }
        else if (st.dseg >= 0) { const dx = pt.x - st.last.x, dy = pt.y - st.last.y; st.last = pt;
          for (const k of [st.dseg, st.dseg + 1]) { c.pts[k][0] += dx; c.pts[k][1] += dy; }
          st.dirty = true; }
      },
      up(page) {
        const c = page.state.chain;
        for (let k = c.pts.length - 1; k >= 1; k--) if (G.dist(...c.pts[k], ...c.pts[k - 1]) < 1e-3 && c.pts.length > 2) {
          if (k === c.pts.length - 1) { c.pts.splice(k - 1, 1); c.W.splice(k - 1, 1); } else { c.pts.splice(k, 1); c.W.splice(k, 1); } }
        page.state.dirty = true; page.state.dv = -1; page.state.dseg = -1; page.state.brush = null; },
    },
    hover(page, pt) {
      const st = page.state; st.hv = hitVertex(page, pt); st.hseg = hitSeg(page, pt);
      const a = arcAt(page, pt);
      if (a.d < Math.max(page.view.px(10), 0.5) && st.smp && S.blind !== 'routing') {
        st.cursor = a.s; const i = Math.max(0, Math.min(st.smp.N - 1, Math.floor(a.s / st.smp.ds))), smp = st.smp;
        page.tip(S.field ? `${a.s.toFixed(1)} mm · Z ${smp.Z[i].toFixed(1)} Ω · w ${st.chain.W[smp.seg[i]].toFixed(2)} mm · void ${(smp.v[i] * 100).toFixed(0)} % · gap ${isFinite(smp.g[i]) && smp.g[i] < 9 ? smp.g[i].toFixed(2) + ' mm' : '>2 mm'}`
          : `w ${st.chain.W[smp.seg[i]].toFixed(2)} mm`, pt.px, pt.py);
        const tp = document.getElementById('lab-tip'); tp.style.top = (pt.py - 40) + 'px';
      } else { if (!st.chartHover) st.cursor = null; page.tip(null); }
    },
  });

  function buildPlaneWith(board, R) { // build raster with helper methods bound to the same object
    const bb = board.bbox; R.x0 = bb[0] - 1; R.y0 = bb[1] - 1; R.nx = Math.ceil((bb[2] - bb[0] + 2) / CELL); R.ny = Math.ceil((bb[3] - bb[1] + 2) / CELL);
    R.a = new Uint8Array(R.nx * R.ny); R.mask = new Uint8Array(R.nx * R.ny); R.cut = new Uint8Array(R.nx * R.ny); R.img = null; R.dirty = true;
    const zone = board.zones.find(z => z.layer === 'In1.Cu' && board.nets[z.net] && board.nets[z.net].intent.kind === 'ground') || board.zones.find(z => z.layer === 'In1.Cu');
    R.net = zone ? zone.net : -1;
    if (zone) {
      const rings = zone.fill && zone.fill.length ? [].concat(...zone.fill.map(f => [f.outer].concat(f.holes || []))) : [zone.outline];
      scanFill(R, rings, 1); const a = R.a; R.a = R.mask; scanFill(R, [zone.outline], 1); R.a = a;
      for (const v of board.vias) if (v.net !== R.net) R.disc(v.x, v.y, v.drill / 2 + ANTI, 0);
      for (const p of board.pads) if (p.drill && p.net !== R.net) R.disc(p.x, p.y, p.drill / 2 + ANTI, 0);
    }
    return R;
  }
  function paint(page, a, b) {
    const R = page.state.plane; R.stroke(a.x, a.y, b.x, b.y, S.tool === 'knife' ? KNIFE_R : PATCH_R, S.tool === 'knife' ? 0 : 1);
    R.dirty = true; page.state.dirty = true;
  }

  // ---------- DOM wiring ----------
  const stage = document.getElementById('lab-stage');
  const strip = document.createElement('div'); strip.className = 'c15-charts';
  strip.innerHTML = '<div><canvas id="c15-cv1"></canvas></div><div><canvas id="c15-cv2"></canvas></div>';
  stage.appendChild(strip);
  page.state.cv1 = document.getElementById('c15-cv1'); page.state.cv2 = document.getElementById('c15-cv2');
  const tilesRow = document.querySelector('.lab-tiles'), score = document.createElement('div');
  score.className = 'ax-tile'; score.id = 'tile-score';
  score.innerHTML = '<div class="ax-label">Worst refl. @ 100 ps</div><div class="c15-score"><span>Blind</span><span>With field</span><span>Change</span><b id="c15-sb">–</b><b id="c15-sf">–</b><b id="c15-sd">–</b></div>';
  tilesRow.appendChild(score);
  ['elen', 'mat', 'gap'].forEach(id => { const v = document.getElementById('tile-' + id); if (!v) return; const d = document.createElement('div'); d.className = 'ax-sub'; d.id = 'sub-' + id; d.textContent = '\u00a0'; v.closest('.ax-tile').appendChild(d); });
  readouts(page);

  function chartHover(cv, which) {
    cv.addEventListener('mousemove', e => {
      const st = page.state, smp = st.smp, box = which === 1 ? st.box1 : st.box2; if (!smp || !box) return;
      const r = cv.getBoundingClientRect(), u = (e.clientX - r.left - box.x) / box.w; if (u < 0 || u > 1) { st.cursor = null; return; }
      if (which === 1) st.cursor = Math.min(smp.L, u * smp.L * 1.08);
      else st.cursor = Math.max(0, Math.min(smp.L, (u * st.tmax2 - S.tr / 2) * smp.vmean));
      st.chartHover = true;
    });
    cv.addEventListener('mouseleave', () => { page.state.cursor = null; page.state.chartHover = false; });
  }
  // keep the cursor alive across frames: page.state is replaced on reload, so re-read canvases there
  chartHover(page.state.cv1, 1); chartHover(page.state.cv2, 2);
  const origReload = page.reload; page.reload = function (n) { origReload(n); page.state.cv1 = document.getElementById('c15-cv1'); page.state.cv2 = document.getElementById('c15-cv2'); readouts(page); };
  const sel = document.getElementById('lab-board');
  if (sel) { const n = sel.cloneNode(true); sel.parentNode.replaceChild(n, sel); n.value = page.boardName; n.addEventListener('change', () => page.reload(n.value)); }
  const rst = document.getElementById('lab-reset'); { const n = rst.cloneNode(true); rst.parentNode.replaceChild(n, rst); n.addEventListener('click', () => { S.field = true; setField(); page.reload(); }); }

  function setField() {
    document.body.classList.toggle('c15-nofield', !S.field);
    const b = document.getElementById('c15-field'); b.textContent = 'Field: ' + (S.field ? 'on' : 'off'); b.classList.toggle('on', S.field);
    page.view.resize();
  }
  function setBlindBtn() { const b = document.getElementById('c15-blind'); if (b) b.textContent = S.blind === 'routing' ? 'Reveal' : 'Blind test'; }
  document.getElementById('c15-field').addEventListener('click', () => { if (S.blind === 'routing') return; S.field = !S.field; setField(); });
  document.getElementById('c15-blind').addEventListener('click', () => {
    const st = page.state;
    if (S.blind !== 'routing') { st.chain = cloneChain(st.start); st.ghost = null; S.blind = 'routing'; S.field = false; st.cursor = null; }
    else { solve(page); st.blindScore = st.score; st.ghost = cloneChain(st.chain); S.blind = 'revealed'; S.field = true; }
    setField(); setBlindBtn(); st.dirty = true; solve(page);
  });
  document.querySelectorAll('#c15-tools [data-tool]').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
  function syncSliders() {
    const z = document.getElementById('c15-zt'), r = document.getElementById('c15-rs'), n = document.getElementById('c15-znom');
    if (z) z.value = S.Zt; if (r) r.value = S.Rs; if (n) n.textContent = 'nominal (' + S.nominal + ' Ω)';
    const zv = document.getElementById('c15-ztv'), rv = document.getElementById('c15-rsv'); if (zv) zv.textContent = S.Zt + ' Ω'; if (rv) rv.textContent = S.Rs + ' Ω';
  }
  function setTool(t) { S.tool = t; document.querySelectorAll('#c15-tools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t)); page.canvas.style.cursor = t === 'trace' ? '' : 'crosshair'; }
  const trEl = document.getElementById('c15-tr'), rsEl = document.getElementById('c15-rs'), ztEl = document.getElementById('c15-zt'), ldEl = document.getElementById('c15-load');
  function params() {
    S.tr = 20 * Math.pow(100, +trEl.value / 1000); S.Rs = +rsEl.value; S.Zt = +ztEl.value; S.load = ldEl.value;
    document.getElementById('c15-trv').textContent = (S.tr < 1000 ? S.tr.toFixed(0) + ' ps' : (S.tr / 1000).toFixed(2) + ' ns');
    document.getElementById('c15-rsv').textContent = S.Rs + ' Ω'; document.getElementById('c15-ztv').textContent = S.Zt + ' Ω';
    page.state.dirty = true;
  }
  [trEl, rsEl, ztEl].forEach(e => e.addEventListener('input', params));
  document.getElementById('c15-znom').addEventListener('click', () => { S.Zt = S.Rs = S.nominal; syncSliders(); params(); });
  document.getElementById('c15-z50').addEventListener('click', () => { S.Zt = S.Rs = 50; syncSliders(); params(); });
  { const t = document.createElement('div'); t.style.cssText = 'position:relative;height:8px;margin-top:-6px';
    t.innerHTML = '<span id="c15-trtick" style="position:absolute;top:0;width:2px;height:8px;background:var(--ax-accent);display:none" title="Matters below"></span>'; trEl.parentNode.insertBefore(t, trEl.nextSibling); }
  syncSliders(); ldEl.addEventListener('change', params);
  params();

  function widen(dir) {
    const st = page.state, k = st.hseg; if (k < 0) return false;
    st.chain.W[k] = Math.max(0.1, Math.min(1.0, Math.round((st.chain.W[k] + dir * 0.05) * 20) / 20)); st.dirty = true; return true;
  }
  stage.addEventListener('wheel', e => { if (!e.shiftKey || e.target !== page.canvas) return; const d = e.deltaY || e.deltaX; if (widen(d < 0 ? 1 : -1)) { e.preventDefault(); e.stopPropagation(); } }, { capture: true, passive: false });
  window.addEventListener('keydown', e => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.key === 'f' || e.key === 'F') { if (S.blind !== 'routing') { S.field = !S.field; setField(); } }
    else if (e.key === '[') widen(-1); else if (e.key === ']') widen(1);
    else if (e.key === 'k' || e.key === 'K') setTool('knife'); else if (e.key === 'p' || e.key === 'P') setTool('patch'); else if (e.key === 't' || e.key === 'T') setTool('trace');
  });
  page.canvas.addEventListener('dblclick', e => {
    if (S.tool !== 'trace') return; const r = page.canvas.getBoundingClientRect(), b = page.view.toBoard(e.clientX - r.left, e.clientY - r.top), pt = { x: b[0], y: b[1] };
    const st = page.state, k = hitSeg(page, pt); if (k < 0 || hitVertex(page, pt) >= 0) return;
    const q = G.pointSeg(pt.x, pt.y, ...st.chain.pts[k], ...st.chain.pts[k + 1]);
    st.chain.pts.splice(k + 1, 0, [q.x, q.y]); st.chain.W.splice(k + 1, 0, st.chain.W[k]); st.dirty = true;
  });
  page.canvas.addEventListener('contextmenu', e => {
    const r = page.canvas.getBoundingClientRect(), b = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    const vi = hitVertex(page, { x: b[0], y: b[1] }); if (vi >= 0) deleteVertex(page, vi);
  });
  window.C15 = { S, page, rects: new Set(), rectLog: [] };
})();
