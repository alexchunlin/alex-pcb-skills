// Ghost router for demo 20: 2-layer grid (F.Cu = 0, B.Cu = 1), 8-connected A* with a binary heap on typed arrays.
// Obstacles: pads of other nets (static), plus counted "marks" of copper (committed traces, the trace in hand,
// what-if strokes, other ghosts), each inflated by its half width + clearance + half the ghost width.
(function () {
  'use strict';
  const G = LAB.geom;
  const SQ2 = Math.SQRT2;

  function Router(board, opt) {
    this.board = board; this.cell = opt.cell; this.cl = board.rules.clearance || 0.2; this.wg = board.rules.track || 0.25;
    const bb = board.bbox, c = this.cell;
    this.x0 = bb[0]; this.y0 = bb[1];
    this.W = Math.ceil((bb[2] - bb[0]) / c) + 1; this.H = Math.ceil((bb[3] - bb[1]) / c) + 1;
    this.N = this.W * this.H; const N2 = this.N * 2;
    this.stat = new Int32Array(N2).fill(-1);       // -1 free, -2 blocked for all, k > 0: copper of net k (or its inflation)
    this.cnt = new Uint16Array(N2);                // marks of dynamic copper
    this.g = new Float32Array(N2); this.from = new Int32Array(N2); this.seen = new Uint32Array(N2); this.closed = new Uint32Array(N2);
    this.goal = new Uint32Array(N2); this.gen = 0; this.stampA = new Uint32Array(N2); this.sgen = 0;
    this.penalty = null;                           // optional Float32Array extra cost per node (considerate option)
    this.heapN = new Int32Array(1 << 16); this.heapF = new Float64Array(1 << 16); this.hn = 0;
    this.padCells = []; this.netMarks = new Map(); this.padIn = new Uint8Array(N2);   // cells inside pad copper
    this.viaCost = 3; this.expanded = 0;
    this.buildStatic();
  }
  const R = Router.prototype;
  R.ix = function (x) { return Math.round((x - this.x0) / this.cell); };
  R.iy = function (y) { return Math.round((y - this.y0) / this.cell); };
  R.cx = function (i) { return this.x0 + i * this.cell; };
  R.cy = function (j) { return this.y0 + j * this.cell; };
  R.node = function (l, i, j) { return l * this.N + j * this.W + i; };

  R.buildStatic = function () {
    const B = this.board, W = this.W, H = this.H, N = this.N, c = this.cell, st = this.stat, edge = 0.3;
    // outline: cells outside the board or within 0.3 mm of the edge are blocked
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = this.cx(i), y = this.cy(j);
      let ok = G.pointInPoly(x, y, B.outline) && G.distPointPolyEdge(x, y, B.outline) > edge;
      if (ok && B.outline_holes) for (const h of B.outline_holes) if (G.pointInPoly(x, y, h) || G.distPointPolyEdge(x, y, h) < edge) ok = false;
      if (!ok) { st[j * W + i] = -2; st[N + j * W + i] = -2; }
    }
    const infl = this.cl + this.wg / 2;
    const layersOf = p => { const L = []; if (p.layers.includes('F.Cu') || p.drill > 0) L.push(0); if (p.layers.includes('B.Cu') || p.drill > 0) L.push(1); return L; };
    const inside = (p, x, y) => p.poly && p.poly.length ? G.pointInPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) < Math.max(p.w, p.h) / 2;
    const dist = (p, x, y) => p.poly && p.poly.length ? G.signedDistPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) - Math.max(p.w, p.h) / 2;
    // pass 1: keep-outs. Where two nets' keep-outs overlap (fine-pitch pins) the cell goes to the nearer pad, so pins
    // can escape on a coarse grid; this under-counts clearance there by up to half a cell.
    const near = new Float32Array(N * 2);
    B.pads.forEach((p, pi) => {
      const L = layersOf(p), r = Math.max(p.w, p.h) / 2 + infl + c, own = p.net > 0 && !p.npth ? p.net : -2;
      const i0 = Math.max(0, this.ix(p.x - r)), i1 = Math.min(W - 1, this.ix(p.x + r)), j0 = Math.max(0, this.iy(p.y - r)), j1 = Math.min(H - 1, this.iy(p.y + r));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const d = dist(p, this.cx(i), this.cy(j)); if (d >= infl) continue;
        for (const l of L) { const k = l * N + j * W + i; const v = st[k]; if (v === -2 && !near[k]) continue;
          if (v === -1 || d < near[k]) { st[k] = own; near[k] = d; } }   // overlap of two nets' keep-outs: nearer pad wins
      }
    });
    // pass 2: pad interiors belong to their net; remember them as start/goal cells
    B.pads.forEach((p, pi) => {
      const L = layersOf(p), r = Math.max(p.w, p.h) / 2 + c, cells = [];
      const i0 = Math.max(0, this.ix(p.x - r)), i1 = Math.min(W - 1, this.ix(p.x + r)), j0 = Math.max(0, this.iy(p.y - r)), j1 = Math.min(H - 1, this.iy(p.y + r));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inside(p, this.cx(i), this.cy(j))) for (const l of L) {
        const k = l * N + j * W + i; st[k] = p.net > 0 ? p.net : -2; cells.push(k); this.padIn[k] = 1;
      }
      if (!cells.length) { const i = this.ix(p.x), j = this.iy(p.y); for (const l of L) { const k = l * N + j * W + i; st[k] = p.net > 0 ? p.net : -2; cells.push(k); } }
      this.padCells[pi] = Int32Array.from(cells);
    });
  };

  // ---- marks: counted dynamic obstacles, grouped by net so a net can pass its own copper ----
  /** rasterize a polyline [{x,y,l}] (l = layer of the segment ending at that point; via where l changes) of width w */
  R.rasterPoly = function (pts, w) {
    const c = this.cell, rad = w / 2 + this.cl + this.wg / 2, out = []; this.sgen++; const sg = this.sgen, st = this.stampA;
    const disk = (x, y, l, rr, isVia) => {
      const r = rr / c, ri = Math.ceil(r), ci = this.ix(x), cj = this.iy(y);
      // copper inside a pad adds no keep-out beyond the pad's own static one (else a ghost ending in its pad would
      // claim the neighbour pin's escape that an earlier ghost already uses)
      if (!isVia && ci >= 0 && cj >= 0 && ci < this.W && cj < this.H && this.padIn[l * this.N + cj * this.W + ci]) return;
      for (let dj = -ri; dj <= ri; dj++) for (let di = -ri; di <= ri; di++) {
        const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= this.W || j >= this.H) continue;
        const ex = this.cx(i) - x, ey = this.cy(j) - y; if (ex * ex + ey * ey >= rr * rr) continue;
        const k = l * this.N + j * this.W + i; if (st[k] !== sg) { st[k] = sg; out.push(k); }
      }
    };
    for (let s = 1; s < pts.length; s++) {
      const a = pts[s - 1], b = pts[s], L = Math.hypot(b.x - a.x, b.y - a.y), n = Math.max(1, Math.ceil(L / (c * 0.5)));
      for (let t = 0; t <= n; t++) disk(a.x + (b.x - a.x) * t / n, a.y + (b.y - a.y) * t / n, b.l, rad);
      if (b.l !== a.l) { const vr = 0.3 + this.cl + this.wg / 2; disk(a.x, a.y, 0, vr, true); disk(a.x, a.y, 1, vr, true); }
    }
    return Int32Array.from(out);
  };
  /** keep-out of a ghost path from its cell centres only, so ghost-vs-ghost blocking is symmetric with R.legal */
  R.rasterNodes = function (nodes) {
    const pts = []; const N = this.N, W = this.W;
    for (const k of nodes) { const l = k >= N ? 1 : 0, r = k - l * N; pts.push({ x: this.cx(r % W), y: this.cy((r / W) | 0), l }); }
    const c = this.cell, rad = this.wg + this.cl, out = []; this.sgen++; const sg = this.sgen, st = this.stampA;
    const disk = (x, y, l, rr, isVia) => {
      const ci = this.ix(x), cj = this.iy(y);
      if (!isVia && this.padIn[l * N + cj * W + ci]) return;
      const ri = Math.ceil(rr / c);
      for (let dj = -ri; dj <= ri; dj++) for (let di = -ri; di <= ri; di++) {
        const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= W || j >= this.H) continue;
        const ex = this.cx(i) - x, ey = this.cy(j) - y; if (ex * ex + ey * ey >= rr * rr) continue;
        const k = l * N + j * W + i; if (st[k] !== sg) { st[k] = sg; out.push(k); }
      }
    };
    for (let s = 0; s < pts.length; s++) {
      const p = pts[s]; disk(p.x, p.y, p.l, rad);
      if (s && pts[s - 1].l !== p.l) { disk(p.x, p.y, 0, rad, true); disk(p.x, p.y, 1, rad, true); }   // via keep-out = track keep-out (symmetric with R.legal)
    }
    return Int32Array.from(out);
  };
  R.addMark = function (net, cells) { const m = { net, cells }; for (let i = 0; i < cells.length; i++) this.cnt[cells[i]]++; if (!this.netMarks.has(net)) this.netMarks.set(net, new Set()); this.netMarks.get(net).add(m); return m; };
  R.removeMark = function (m) { if (!m) return; const s = this.netMarks.get(m.net); if (!s || !s.has(m)) return; for (let i = 0; i < m.cells.length; i++) this.cnt[m.cells[i]]--; s.delete(m); };
  R.liftNet = function (net) { const s = this.netMarks.get(net); if (!s) return; for (const m of s) for (let i = 0; i < m.cells.length; i++) this.cnt[m.cells[i]]--; };
  R.dropNet = function (net) { const s = this.netMarks.get(net); if (!s) return; for (const m of s) for (let i = 0; i < m.cells.length; i++) this.cnt[m.cells[i]]++; };
  R.clearMarks = function () { this.cnt.fill(0); this.netMarks.clear(); };
  R.ok = function (k, net) { const s = this.stat[k]; return (s === -1 || s === net) && this.cnt[k] === 0; };

  // ---- binary heap ----
  R.push = function (n, f) {
    if (this.hn >= this.heapN.length) { const a = new Int32Array(this.heapN.length * 2); a.set(this.heapN); this.heapN = a; const b = new Float64Array(this.heapF.length * 2); b.set(this.heapF); this.heapF = b; }
    const N = this.heapN, F = this.heapF; let i = this.hn++;
    while (i > 0) { const p = (i - 1) >> 1; if (F[p] < f || (F[p] === f && N[p] < n)) break; N[i] = N[p]; F[i] = F[p]; i = p; }
    N[i] = n; F[i] = f;
  };
  R.pop = function () {
    const N = this.heapN, F = this.heapF, top = N[0], n = N[--this.hn], f = F[this.hn]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= this.hn) break; if (c + 1 < this.hn && (F[c + 1] < F[c] || (F[c + 1] === F[c] && N[c + 1] < N[c]))) c++; if (F[c] > f || (F[c] === f && N[c] > n)) break; N[i] = N[c]; F[i] = F[c]; i = c; }
    N[i] = n; F[i] = f; return top;
  };

  const DI = [1, -1, 0, 0, 1, 1, -1, -1], DJ = [0, 0, 1, -1, 1, -1, 1, -1], DC = [1, 1, 1, 1, SQ2, SQ2, SQ2, SQ2];
  /** A* from pad pa to pad pb for net. Returns {nodes, len (mm), vias, cost} or null. */
  R.route = function (pa, pb, net) {
    const gen = ++this.gen, W = this.W, H = this.H, N = this.N, c = this.cell, g = this.g, from = this.from, seen = this.seen, closed = this.closed, goal = this.goal;
    const P = this.board.pads, tx = this.ix(P[pb].x), ty = this.iy(P[pb].y), slack = Math.max(P[pb].w, P[pb].h) / 2 / c;
    const vc = this.viaCost / c, pen = this.penalty;
    const h = (i, j) => { const dx = Math.abs(i - tx), dy = Math.abs(j - ty), m = Math.min(dx, dy); return Math.max(0, m * SQ2 + Math.max(dx, dy) - m - slack); };
    for (const k of this.padCells[pb]) goal[k] = gen;
    this.hn = 0;
    for (const k of this.padCells[pa]) { const l = k >= N ? 1 : 0, r = k - l * N, i = r % W, j = (r / W) | 0; g[k] = 0; seen[k] = gen; from[k] = -1; this.push(k, h(i, j)); }
    let end = -1, exp = 0;
    while (this.hn) {
      const k = this.pop(); if (closed[k] === gen) continue; closed[k] = gen; exp++;
      if (goal[k] === gen) { end = k; break; }
      const l = k >= N ? 1 : 0, r = k - l * N, i = r % W, j = (r / W) | 0, gk = g[k];
      for (let d = 0; d < 8; d++) {
        const ni = i + DI[d], nj = j + DJ[d]; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = l * N + nj * W + ni; if (closed[nk] === gen) continue;
        if (!(goal[nk] === gen || this.ok(nk, net))) continue;
        if (d >= 4 && !(this.ok(l * N + j * W + ni, net) || goal[l * N + j * W + ni] === gen) && !(this.ok(l * N + nj * W + i, net) || goal[l * N + nj * W + i] === gen)) continue;
        const ng = gk + DC[d] + (pen ? pen[nk] : 0);
        if (seen[nk] !== gen || ng < g[nk]) { seen[nk] = gen; g[nk] = ng; from[nk] = k; this.push(nk, ng + h(ni, nj)); }
      }
      // via
      const ok2 = l ? r : N + r;
      // vias only away from every pad keep-out (no via-in-pad next to fine-pitch neighbours)
      if (closed[ok2] !== gen && this.stat[k] === -1 && this.stat[ok2] === -1 && this.cnt[ok2] === 0) {
        const ng = gk + vc;
        if (seen[ok2] !== gen || ng < g[ok2]) { seen[ok2] = gen; g[ok2] = ng; from[ok2] = k; this.push(ok2, ng + h(i, j)); }
      }
    }
    this.expanded += exp;
    if (end < 0) return null;
    const nodes = []; for (let k = end; k >= 0; k = from[k]) nodes.push(k); nodes.reverse();
    return this.measure(nodes);
  };
  R.measure = function (nodes) {
    const N = this.N, W = this.W, c = this.cell; let len = 0, vias = 0;
    for (let s = 1; s < nodes.length; s++) {
      const a = nodes[s - 1], b = nodes[s], la = a >= N ? 1 : 0, lb = b >= N ? 1 : 0;
      if (la !== lb) { vias++; continue; }
      const ra = a - la * N, rb = b - lb * N; len += Math.hypot((ra % W) - (rb % W), ((ra / W) | 0) - ((rb / W) | 0)) * c;
    }
    return { nodes, len, vias, cost: len + vias * this.viaCost };
  };
  /** is a stored path still legal for net in the current grid? */
  R.legal = function (nodes, net, pa, pb) {
    const ends = new Set([...this.padCells[pa], ...this.padCells[pb]]);
    for (let s = 0; s < nodes.length; s++) { const k = nodes[s]; if (!ends.has(k) && !this.ok(k, net)) return false; }
    return true;
  };
  /** polyline [{x,y,l}] of a node path, collinear points merged */
  R.poly = function (nodes) {
    const N = this.N, W = this.W, out = [];
    for (const k of nodes) {
      const l = k >= N ? 1 : 0, r = k - l * N, p = { x: this.cx(r % W), y: this.cy((r / W) | 0), l };
      const n = out.length;
      if (n >= 2) { const a = out[n - 2], b = out[n - 1]; if (a.l === b.l && b.l === l && Math.abs((b.x - a.x) * (p.y - b.y) - (b.y - a.y) * (p.x - b.x)) < 1e-9) { out[n - 1] = p; continue; } }
      out.push(p);
    }
    return out;
  };
  window.CPRouter = Router;
})();
