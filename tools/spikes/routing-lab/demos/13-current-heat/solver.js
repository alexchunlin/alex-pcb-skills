/* 13 current-heat: raster grid, rasterizers and a matrix-free Jacobi-preconditioned conjugate gradient.
   Classic script, global window.CH. All lengths mm unless named otherwise. */
(function () {
  'use strict';
  const G = LAB.geom;
  const CH = window.CH = {};

  // ---------- physical constants ----------
  CH.RHO = 1.72e-8;            // copper resistivity, ohm m (20 C)
  CH.T_CU = 35e-6;             // 1 oz copper, m
  CH.RS = CH.RHO / CH.T_CU;    // sheet resistance, ohm per square (0.491 mOhm)
  CH.K_FR4 = 0.3;              // W/mK
  CH.K_CU = 385;               // W/mK
  CH.H_TOT = 20;               // W/m2K, 10 per side still air

  // ---------- grid (one-cell empty border so stencils never index outside) ----------
  CH.Grid = function (bb, c) {
    this.c = c; this.x0 = bb[0] - c; this.y0 = bb[1] - c;
    this.nx = Math.ceil((bb[2] - bb[0]) / c) + 2; this.ny = Math.ceil((bb[3] - bb[1]) / c) + 2; this.N = this.nx * this.ny;
  };
  CH.Grid.prototype.cx = function (i) { return this.x0 + ((i % this.nx) + 0.5) * this.c; };
  CH.Grid.prototype.cy = function (i) { return this.y0 + (Math.floor(i / this.nx) + 0.5) * this.c; };
  CH.Grid.prototype.at = function (x, y) {
    const ix = Math.floor((x - this.x0) / this.c), iy = Math.floor((y - this.y0) / this.c);
    if (ix < 1 || iy < 1 || ix >= this.nx - 1 || iy >= this.ny - 1) return -1; return iy * this.nx + ix;
  };
  /** call fn(i, x, y) for every interior cell whose center lies in bb grown by r */
  CH.Grid.prototype.cells = function (bb, r, fn) {
    const c = this.c, nx = this.nx;
    const ix0 = Math.max(1, Math.floor((bb[0] - r - this.x0) / c)), ix1 = Math.min(nx - 2, Math.ceil((bb[2] + r - this.x0) / c));
    const iy0 = Math.max(1, Math.floor((bb[1] - r - this.y0) / c)), iy1 = Math.min(this.ny - 2, Math.ceil((bb[3] + r - this.y0) / c));
    for (let iy = iy0; iy <= iy1; iy++) for (let ix = ix0; ix <= ix1; ix++) fn(iy * nx + ix, this.x0 + (ix + 0.5) * c, this.y0 + (iy + 0.5) * c);
  };

  // ---------- shapes: signed distance (mm, negative inside) ----------
  CH.onLayer = (layers, L) => layers.includes(L) || layers.includes('*.Cu');
  CH.padDist = function (p, x, y) {
    if (p.poly && p.poly.length > 2) return G.signedDistPoly(x, y, p.poly);
    return Math.hypot(x - p.x, y - p.y) - Math.max(p.w, p.h) / 2;
  };
  CH.padBB = p => (p.poly && p.poly.length > 2) ? G.bbox(p.poly) : [p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2];
  /** mark mask[i] = v where dist(shape) <= grow */
  CH.stampPad = function (g, mask, p, grow, v) {
    let any = false;
    g.cells(CH.padBB(p), grow + g.c, (i, x, y) => { if (CH.padDist(p, x, y) <= grow) { mask[i] = v; any = true; } });
    if (!any) { const i = g.at(p.x, p.y); if (i >= 0) mask[i] = v; } // tiny pads keep at least one cell
  };
  CH.stampTrack = function (g, mask, t, grow, v) {
    const r = t.w / 2 + grow;
    g.cells([Math.min(t.x1, t.x2), Math.min(t.y1, t.y2), Math.max(t.x1, t.x2), Math.max(t.y1, t.y2)], r + g.c,
      (i, x, y) => { if (G.distPointSeg(x, y, t.x1, t.y1, t.x2, t.y2) <= r) mask[i] = v; });
  };
  CH.stampDisc = function (g, mask, x0, y0, r, v, ok) {
    g.cells([x0, y0, x0, y0], r + g.c, (i, x, y) => { if (Math.hypot(x - x0, y - y0) <= r && (!ok || ok(i))) mask[i] = v; });
  };

  // ---------- Jacobi-preconditioned CG on a full-grid vector, unknowns listed in `list` ----------
  // apply(src, dst) must write dst[i] for every i in list and read src only where it is zero outside list.
  CH.CG = function (N) {
    this.N = N; this.x = new Float64Array(N); this.r = new Float64Array(N); this.p = new Float64Array(N);
    this.q = new Float64Array(N); this.b = new Float64Array(N); this.d = new Float64Array(N);
    this.list = new Int32Array(0); this.rz = 0; this.bn = 0; this.res = 0; this.its = 0; this.apply = null;
  };
  CH.CG.prototype.restart = function () {
    const { x, r, p, b, d, list } = this; this.apply(x, this.q);
    let rz = 0, bn = 0, rn = 0;
    for (let k = 0; k < list.length; k++) {
      const i = list[k]; r[i] = b[i] - this.q[i]; const z = r[i] / d[i]; p[i] = z; rz += r[i] * z; bn += b[i] * b[i]; rn += r[i] * r[i];
    }
    this.rz = rz; this.bn = Math.sqrt(bn); this.res = this.bn > 0 ? Math.sqrt(rn) / this.bn : 0; this.its = 0;
  };
  CH.CG.prototype.step = function () {
    const { x, r, p, q, d, list } = this; if (!list.length || this.rz <= 0 || !(this.res > 0)) return false;
    this.apply(p, q);
    let pq = 0; for (let k = 0; k < list.length; k++) { const i = list[k]; pq += p[i] * q[i]; }
    if (!(pq > 0)) return false;
    const a = this.rz / pq; let rz = 0, rn = 0;
    for (let k = 0; k < list.length; k++) { const i = list[k]; x[i] += a * p[i]; r[i] -= a * q[i]; rz += r[i] * r[i] / d[i]; rn += r[i] * r[i]; }
    const beta = rz / this.rz; this.rz = rz;
    for (let k = 0; k < list.length; k++) { const i = list[k]; p[i] = r[i] / d[i] + beta * p[i]; }
    this.res = this.bn > 0 ? Math.sqrt(rn) / this.bn : 0; this.its++;
    return true;
  };
  /** iterate until tol or time budget (ms) or max iterations */
  CH.CG.prototype.run = function (tol, ms, maxIt) {
    const t0 = performance.now(); let n = 0;
    while (this.res > tol && n < (maxIt || 1e9)) { if (!this.step()) break; n++; if ((n & 7) === 0 && performance.now() - t0 > ms) break; }
    return n;
  };

  // ---------- electrical system on painted cells ----------
  // Unit current (1 A) and unit sheet conductance; real phi = I * RS * x. Loads are Dirichlet 0 (not in list, x=0).
  CH.Elec = function (g) {
    this.g = g; this.cg = new CH.CG(g.N);
    this.active = new Uint8Array(g.N); // 1 = connected to source, 2 = load cell (Dirichlet) in the connected island
    this.wE = new Float64Array(g.N); this.wS = new Float64Array(g.N); // face conductance factors (x 1/R_s)
    const nx = g.nx, d = this.cg.d, wE = this.wE, wS = this.wS;
    this.cg.apply = (s, o) => { const L = this.cg.list; for (let k = 0; k < L.length; k++) { const i = L[k]; o[i] = d[i] * s[i] - wE[i] * s[i + 1] - wE[i - 1] * s[i - 1] - wS[i] * s[i + nx] - wS[i - nx] * s[i - nx]; } };
  };
  /** paint: Uint8 copper mask; role: Int8 (1 source, 2 load, 0 else); fac: Float32 covered fraction 0..1 (sheet
      conductance factor; omitted = 1). Rebuild unknowns, keep x as warm start. */
  CH.Elec.prototype.build = function (paint, role, fac) {
    const g = this.g, N = g.N, nx = g.nx, act = this.active, cg = this.cg; act.fill(0);
    const stack = []; let nsrc = 0;
    for (let i = 0; i < N; i++) if (role[i] === 1 && paint[i]) { act[i] = 1; stack.push(i); nsrc++; }
    while (stack.length) {
      const i = stack.pop(); const nb = [i - 1, i + 1, i - nx, i + nx];
      for (const j of nb) if (paint[j] && !act[j]) { act[j] = role[j] === 2 ? 2 : 1; stack.push(j); }
    }
    let nload = 0; for (let i = 0; i < N; i++) if (act[i] === 2) nload++;
    this.open = nsrc === 0 || nload === 0; this.nsrc = nsrc;
    const f = i => fac ? fac[i] : 1, hm = (a, b) => (a > 0 && b > 0) ? 2 * a * b / (a + b) : 0;
    this.fac = fac || null;
    for (let i = 0; i < N - nx - 1; i++) {
      this.wE[i] = act[i] && act[i + 1] ? hm(f(i), f(i + 1)) : 0;
      this.wS[i] = act[i] && act[i + nx] ? hm(f(i), f(i + nx)) : 0;
    }
    const list = [];
    for (let i = 0; i < N; i++) {
      if (act[i] === 1 && !this.open) list.push(i);
      else { cg.x[i] = 0; cg.p[i] = 0; cg.r[i] = 0; cg.b[i] = 0; }
    }
    cg.list = Int32Array.from(list);
    const wE = this.wE, wS = this.wS;
    for (const i of list) {
      cg.d[i] = wE[i] + wE[i - 1] + wS[i] + wS[i - nx];
      cg.b[i] = role[i] === 1 ? 1 / nsrc : 0;
      if (cg.x[i] === 0 && cg.d[i] > 0) { // warm start a new cell from its neighbors
        cg.x[i] = (wE[i] * cg.x[i + 1] + wE[i - 1] * cg.x[i - 1] + wS[i] * cg.x[i + nx] + wS[i - nx] * cg.x[i - nx]) / cg.d[i];
      }
      if (!(cg.d[i] > 0)) cg.d[i] = 1e-9;
    }
    cg.restart();
  };
  /** derived fields for current I (A). K (A/mm of copper width) per cell into K; loss per cell (W) into q; returns drop V (V). */
  CH.Elec.prototype.post = function (I, K, q) {
    const g = this.g, nx = g.nx, x = this.cg.x, act = this.active, c = g.c, wE = this.wE, wS = this.wS, fac = this.fac; K.fill(0); q.fill(0);
    if (this.open) return 0;
    let vs = 0, ns = 0;
    for (let i = 0; i < g.N; i++) {
      if (!act[i]) continue;
      const v = x[i];
      // face currents per unit I (dimensionless x 1/R_s): w * dphi
      const fe = wE[i] * (x[i + 1] - v), fw = wE[i - 1] * (v - x[i - 1]);
      const fs = wS[i] * (x[i + nx] - v), fn = wS[i - nx] * (v - x[i - nx]);
      const cov = fac ? Math.max(fac[i], 1 / 3) : 1; // current per mm of copper actually in the cell
      K[i] = I * Math.hypot((fe + fw) / 2, (fs + fn) / 2) / (c * cov);
      // face power R_s I^2 w dphi^2, half to each cell
      const pe = wE[i] ? fe * fe / wE[i] : 0, pw = wE[i - 1] ? fw * fw / wE[i - 1] : 0, ps = wS[i] ? fs * fs / wS[i] : 0, pn = wS[i - nx] ? fn * fn / wS[i - nx] : 0;
      q[i] = 0.5 * CH.RS * I * I * (pe + pw + ps + pn);
    }
    // display/peak K: average each cell with its connected neighbors to damp staircase artifacts on diagonal edges
    const Kr = this.Kr || (this.Kr = new Float32Array(g.N)); Kr.set(K);
    for (let i = 0; i < g.N; i++) {
      if (!act[i]) continue; let s = Kr[i], n = 1;
      if (act[i - 1]) { s += Kr[i - 1]; n++; } if (act[i + 1]) { s += Kr[i + 1]; n++; }
      if (act[i - nx]) { s += Kr[i - nx]; n++; } if (act[i + nx]) { s += Kr[i + nx]; n++; }
      K[i] = s / n;
    }
    const L = this.cg.list, b = this.cg.b; for (let k = 0; k < L.length; k++) { const i = L[k]; if (b[i] > 0) { vs += x[i]; ns++; } }
    return ns ? I * CH.RS * vs / ns : 0;
  };

  /** coverage rasterizer: fac[i] = max(fac[i], fraction of SxS subsamples of cell i inside the shape (dist <= 0)) */
  CH.SUB = 8;
  CH.cover = function (g, fac, bb, r, dist) {
    const S = CH.SUB, h = g.c / S, S2 = S * S;
    g.cells(bb, r + g.c, (i, x, y) => {
      let n = 0;
      for (let a = 0; a < S; a++) for (let b = 0; b < S; b++) if (dist(x - g.c / 2 + (a + 0.5) * h, y - g.c / 2 + (b + 0.5) * h) <= 0) n++;
      if (n / S2 > fac[i]) fac[i] = n / S2;
    });
  };
  CH.coverTrack = function (g, fac, t) {
    const r = t.w / 2;
    CH.cover(g, fac, [Math.min(t.x1, t.x2), Math.min(t.y1, t.y2), Math.max(t.x1, t.x2), Math.max(t.y1, t.y2)], r,
      (x, y) => G.distPointSeg(x, y, t.x1, t.y1, t.x2, t.y2) - r);
  };
  CH.coverDisc = function (g, fac, cx, cy, r) { CH.cover(g, fac, [cx, cy, cx, cy], r, (x, y) => Math.hypot(x - cx, y - cy) - r); };

  // ---------- thermal fin model over the board ----------
  CH.Therm = function (g, inBoard) {
    this.g = g; this.cg = new CH.CG(g.N); this.gE = new Float64Array(g.N); this.gS = new Float64Array(g.N);
    const list = []; for (let i = 0; i < g.N; i++) if (inBoard[i]) list.push(i);
    this.cg.list = Int32Array.from(list); this.inBoard = inBoard;
    const nx = g.nx, gE = this.gE, gS = this.gS, d = this.cg.d;
    this.cg.apply = (s, o) => { const L = this.cg.list; for (let k = 0; k < L.length; k++) { const i = L[k]; o[i] = d[i] * s[i] - gE[i] * s[i + 1] - gE[i - 1] * s[i - 1] - gS[i] * s[i + nx] - gS[i - nx] * s[i - nx]; } };
  };
  /** cu: copper fraction 0..1 on this layer (painted or other nets). extraG: W/K added everywhere (inner planes). thick mm */
  CH.Therm.prototype.build = function (cu, extraG, thick) {
    const g = this.g, nx = g.nx, inB = this.inBoard, gc = new Float64Array(g.N);
    const g0 = CH.K_FR4 * thick * 1e-3 + extraG, gcu = CH.K_CU * CH.T_CU;
    for (let i = 0; i < g.N; i++) gc[i] = inB[i] ? g0 + cu[i] * gcu : 0;
    const hm = (a, b) => (a > 0 && b > 0) ? 2 * a * b / (a + b) : 0; // harmonic mean on faces; square cells so G_face = g
    for (let i = 0; i < g.N - nx - 1; i++) { this.gE[i] = hm(gc[i], gc[i + 1]); this.gS[i] = hm(gc[i], gc[i + nx]); }
    this.hA = CH.H_TOT * (g.c * 1e-3) * (g.c * 1e-3);
    const d = this.cg.d, L = this.cg.list, gE = this.gE, gS = this.gS;
    for (let k = 0; k < L.length; k++) { const i = L[k]; d[i] = gE[i] + gE[i - 1] + gS[i] + gS[i - nx] + this.hA; }
  };
  CH.Therm.prototype.setSource = function (q) { const b = this.cg.b, L = this.cg.list; for (let k = 0; k < L.length; k++) b[L[k]] = q[L[k]]; this.cg.restart(); };

  // ---------- self-check: 1 mm x 20 mm strip, 1 A end to end ----------
  CH.selfCheck = function () {
    const c = 0.2, w = 1, len = 20;
    // 101 columns: injection column at x=0, load column at x=20 mm -> 100 cell pitches = 20 mm between them
    const cols = Math.round(len / c) + 1, rows = Math.round(w / c);
    const gg = new CH.Grid([0, 0, cols * c, rows * c], c);
    const P = new Uint8Array(gg.N), R = new Int8Array(gg.N);
    for (let iy = 1; iy <= rows; iy++) for (let ix = 1; ix <= cols; ix++) { const i = iy * gg.nx + ix; P[i] = 1; R[i] = ix === 1 ? 1 : ix === cols ? 2 : 0; }
    const e = new CH.Elec(gg); e.build(P, R); e.cg.run(1e-10, 2000, 20000);
    const K = new Float32Array(gg.N), q = new Float64Array(gg.N);
    const V = e.post(1, K, q);
    let P2 = 0; for (let i = 0; i < gg.N; i++) P2 += q[i];
    return { expected: CH.RS * len / w, actual: V, its: e.cg.its, loss: P2, squares: len / w };
  };
  /** second self-check: 0.25 mm x 10 mm track rasterized with coverage, off-grid centerline, 1 A end to end */
  CH.selfCheck2 = function () {
    const c = 0.2, w = 0.25, len = 10, y0 = 0.53;
    const g = new CH.Grid([-0.3, -0.5, len + 0.3, 1.5], c);
    const fac = new Float32Array(g.N), P = new Uint8Array(g.N), R = new Int8Array(g.N);
    CH.coverTrack(g, fac, { x1: 0, y1: y0, x2: len, y2: y0, w });
    const i0 = g.at(0, y0) % g.nx, i1 = g.at(len, y0) % g.nx; // columns whose centers sit at x = 0 and x = 10 mm
    for (let i = 0; i < g.N; i++) if (fac[i] > 0) { P[i] = 1; const ix = i % g.nx; R[i] = ix === i0 ? 1 : ix === i1 ? 2 : 0; }
    const e = new CH.Elec(g); e.build(P, R, fac); e.cg.run(1e-10, 2000, 20000);
    const V = e.post(1, new Float32Array(g.N), new Float64Array(g.N));
    return { expected: CH.RS * len / w, actual: V, its: e.cg.its };
  };
  /** IPC-2221 external layer rise for a strip of width wmm, 1 oz, current I */
  CH.ipc = function (I, wmm) { const A = (wmm / 0.0254) * (CH.T_CU * 1e3 / 0.0254); return Math.pow(I / (0.048 * Math.pow(A, 0.725)), 1 / 0.44); };
})();
