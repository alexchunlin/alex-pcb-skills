// 12 return-path: sheet-current solver for one plane raster. Classic script; global window.RP.
// div(sigma grad phi) = -s on a cell grid, 5-point stencil, face conductance = harmonic mean of the two cells' sigma
// (0 if either is void). One sink cell is pinned to phi = 0 (removes the constant null space). Cells not 4-connected to
// the pinned cell are inactive (islands). Jacobi-preconditioned conjugate gradient, warm-started, run in small budgets.
(function () {
  'use strict';
  const RP = window.RP = window.RP || {};

  function Solver(nx, ny, c) {
    const N = nx * ny; this.nx = nx; this.ny = ny; this.c = c; this.N = N;
    this.x = new Float64Array(N); this.r = new Float64Array(N); this.z = new Float64Array(N);
    this.p = new Float64Array(N); this.Ap = new Float64Array(N); this.b = new Float64Array(N);
    this.gx = new Float64Array(N); this.gy = new Float64Array(N); this.diag = new Float64Array(N);
    this.active = new Uint8Array(N); this.stack = new Int32Array(N);
    this.Jx = new Float64Array(N); this.Jy = new Float64Array(N); this.Jm = new Float32Array(N);
    this.pinned = -1; this.rel = 1; this.bn = 1; this.rz = 0; this.iters = 0; this.split = false; this.ok = false; this.jDirty = true;
  }
  /** copper: Uint8 (1 = copper), sigma: Float64, loadPt/srcPt: [x, y] grid-local mm, rInj mm */
  Solver.prototype.setup = function (copper, sigma, srcPt, loadPt, rInj) {
    const { nx, ny, c, N } = this, act = this.active;
    const near = (pt, filt) => { // copper cells within rInj of pt, or the single nearest one
      const out = []; let best = -1, bd = Infinity;
      const ci = Math.floor(pt[0] / c), cj = Math.floor(pt[1] / c), R = Math.ceil(rInj / c) + 1;
      for (let j = Math.max(0, cj - R); j <= Math.min(ny - 1, cj + R); j++) for (let i = Math.max(0, ci - R); i <= Math.min(nx - 1, ci + R); i++) {
        const k = j * nx + i; if (!filt(k)) continue;
        const d = Math.hypot((i + 0.5) * c - pt[0], (j + 0.5) * c - pt[1]); if (d <= rInj) out.push(k);
      }
      if (out.length) return out;
      for (let k = 0; k < N; k++) { if (!filt(k)) continue; const d = Math.hypot((k % nx + 0.5) * c - pt[0], ((k / nx | 0) + 0.5) * c - pt[1]); if (d < bd) { bd = d; best = k; } }
      return best >= 0 ? [best] : [];
    };
    const sink = near(srcPt, k => copper[k]);
    this.ok = sink.length > 0; if (!this.ok) return;
    let pin = sink[0], pd = Infinity;
    for (const k of sink) { const d = Math.hypot((k % nx + 0.5) * c - srcPt[0], ((k / nx | 0) + 0.5) * c - srcPt[1]); if (d < pd) { pd = d; pin = k; } }
    this.pinned = pin;
    // flood fill from the pinned cell: islands become inactive
    act.fill(0); let sp = 0; this.stack[sp++] = pin; act[pin] = 1;
    while (sp) {
      const k = this.stack[--sp], i = k % nx;
      if (i > 0 && copper[k - 1] && !act[k - 1]) { act[k - 1] = 1; this.stack[sp++] = k - 1; }
      if (i < nx - 1 && copper[k + 1] && !act[k + 1]) { act[k + 1] = 1; this.stack[sp++] = k + 1; }
      if (k >= nx && copper[k - nx] && !act[k - nx]) { act[k - nx] = 1; this.stack[sp++] = k - nx; }
      if (k < N - nx && copper[k + nx] && !act[k + nx]) { act[k + nx] = 1; this.stack[sp++] = k + nx; }
    }
    const nearestCopperLoad = near(loadPt, k => copper[k]);
    this.split = !nearestCopperLoad.length || !act[nearestCopperLoad[0]];
    const load = near(loadPt, k => act[k]);
    const { gx, gy, diag, b, x } = this;
    const hm = (a, s) => 2 * a * s / (a + s);
    for (let k = 0; k < N; k++) {
      const i = k % nx;
      gx[k] = (i < nx - 1 && act[k] && act[k + 1]) ? hm(sigma[k], sigma[k + 1]) : 0;
      gy[k] = (k < N - nx && act[k] && act[k + nx]) ? hm(sigma[k], sigma[k + nx]) : 0;
    }
    for (let k = 0; k < N; k++) {
      diag[k] = gx[k] + gy[k] + (k % nx > 0 ? gx[k - 1] : 0) + (k >= nx ? gy[k - nx] : 0);
      b[k] = 0; if (!act[k]) x[k] = 0;
    }
    for (const k of load) b[k] += 1 / load.length;          // +I = 1 A under the load end
    for (const k of sink) b[k] -= 1 / sink.length;          // -I under the source end (the pinned cell absorbs its share)
    b[pin] = 0; x[pin] = 0;
    this.loadCells = load; this.sinkCells = sink;
    let bn = 0; for (let k = 0; k < N; k++) bn += b[k] * b[k]; this.bn = Math.sqrt(bn) || 1;
    this.restart();
  };
  Solver.prototype.matvec = function (p, out) {
    const { nx, N, gx, gy, diag } = this;
    for (let k = 0; k < N; k++) {
      let v = diag[k] * p[k];
      if (gx[k]) v -= gx[k] * p[k + 1];
      if (gy[k]) v -= gy[k] * p[k + nx];
      if (k > 0 && gx[k - 1]) v -= gx[k - 1] * p[k - 1];
      if (k >= nx && gy[k - nx]) v -= gy[k - nx] * p[k - nx];
      out[k] = v;
    }
    out[this.pinned] = 0;
  };
  Solver.prototype.precond = function () {
    const { r, z, diag, N } = this; let rz = 0;
    for (let k = 0; k < N; k++) { z[k] = diag[k] > 0 ? r[k] / diag[k] : 0; }
    z[this.pinned] = 0;
    for (let k = 0; k < N; k++) rz += r[k] * z[k];
    return rz;
  };
  Solver.prototype.restart = function () {
    const { x, r, b, p, z, Ap, N } = this;
    this.matvec(x, Ap); let rr = 0;
    for (let k = 0; k < N; k++) { r[k] = this.active[k] ? b[k] - Ap[k] : 0; }
    r[this.pinned] = 0;
    for (let k = 0; k < N; k++) rr += r[k] * r[k];
    this.rz = this.precond(); p.set(z); this.rel = Math.sqrt(rr) / this.bn; this.iters = 0; this.jDirty = true;
  };
  /** n CG iterations; stops early at tol. Returns iterations done. */
  Solver.prototype.step = function (n, tol) {
    if (!this.ok) return 0;
    const { x, r, p, z, Ap, N } = this; let done = 0;
    for (let it = 0; it < n; it++) {
      if (this.rel < tol) break;
      this.matvec(p, Ap);
      let pAp = 0; for (let k = 0; k < N; k++) pAp += p[k] * Ap[k];
      if (!(pAp > 0)) { this.rel = 0; break; }
      const a = this.rz / pAp; let rr = 0;
      for (let k = 0; k < N; k++) { x[k] += a * p[k]; r[k] -= a * Ap[k]; rr += r[k] * r[k]; }
      const rzN = this.precond(), beta = rzN / this.rz; this.rz = rzN;
      for (let k = 0; k < N; k++) p[k] = z[k] + beta * p[k];
      this.rel = Math.sqrt(rr) / this.bn; this.iters++; done++;
    }
    if (done) this.jDirty = true;
    return done;
  };
  /** sheet current J (A/mm per 1 A injected) at cell centers from face currents F = g * dphi (A) / c */
  Solver.prototype.current = function () {
    const { nx, N, gx, gy, x, Jx, Jy, Jm, c } = this;
    for (let k = 0; k < N; k++) {
      const fr = gx[k] ? gx[k] * (x[k] - x[k + 1]) : 0, fl = (k % nx > 0 && gx[k - 1]) ? gx[k - 1] * (x[k - 1] - x[k]) : 0;
      const fd = gy[k] ? gy[k] * (x[k] - x[k + nx]) : 0, fu = (k >= nx && gy[k - nx]) ? gy[k - nx] * (x[k - nx] - x[k]) : 0;
      const jx = (fr + fl) / (2 * c), jy = (fd + fu) / (2 * c);
      Jx[k] = jx; Jy[k] = jy; Jm[k] = Math.hypot(jx, jy);
    }
    this.jDirty = false;
  };
  /** loop-area proxy A = sum |J|/I * d * c^2 (mm^2) and current-weighted mean offset (mm); dist: Float32 per cell */
  Solver.prototype.metrics = function (dist, sel) {
    const { N, Jm, c } = this; let A = 0, W = 0;
    for (let k = 0; k < N; k++) { if (sel && !sel(k)) continue; const j = Jm[k]; if (!j) continue; A += j * dist[k]; W += j; }
    return { area: A * c * c, offset: W ? A / W : 0, carried: W * c * c };
  };
  RP.Solver = Solver;

  /** even-odd scanline fill of rings (arrays of [x,y]) into a Uint8 grid (cell centers), value v */
  RP.fillRings = function (out, nx, ny, c, x0, y0, rings, v) {
    const xs = [];
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j + 0.5) * c; xs.length = 0;
      for (const ring of rings) for (let a = 0, bI = ring.length - 1; a < ring.length; bI = a++) {
        const ya = ring[a][1], yb = ring[bI][1];
        if ((ya > y) !== (yb > y)) xs.push(ring[a][0] + (y - ya) / (yb - ya) * (ring[bI][0] - ring[a][0]));
      }
      xs.sort((p, q) => p - q);
      for (let s = 0; s + 1 < xs.length; s += 2) {
        const i0 = Math.max(0, Math.ceil((xs[s] - x0) / c - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[s + 1] - x0) / c - 0.5));
        for (let i = i0; i <= i1; i++) out[j * nx + i] = v;
      }
    }
  };
  /** distance from each cell center to a polyline (grid-local mm) into Float32 dist */
  RP.distField = function (dist, nx, ny, c, pts) {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const px = (i + 0.5) * c, py = (j + 0.5) * c; let d = Infinity;
      for (let s = 0; s + 1 < pts.length; s++) {
        const ax = pts[s][0], ay = pts[s][1], dx = pts[s + 1][0] - ax, dy = pts[s + 1][1] - ay, l2 = dx * dx + dy * dy;
        let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = ax + t * dx - px, ey = ay + t * dy - py, e = ex * ex + ey * ey; if (e < d) d = e;
      }
      dist[j * nx + i] = Math.sqrt(d);
    }
  };
  /** beta(f) = min(BETA_MAX, f / 10 kHz); sigma = 1 + beta / (1 + (d/h)^2) on copper, 0 on void */
  RP.BETA_MAX = 1000;
  RP.beta = f => Math.min(RP.BETA_MAX, f / 1e4);
  RP.sigma = function (sigma, copper, dist, h, beta) {
    for (let k = 0; k < sigma.length; k++) { const u = dist[k] / h; sigma[k] = copper[k] ? 1 + beta / (1 + u * u) : 0; }
  };

  /**
   * Self-check, run at load. Case A: strip plane W x L fed across both end edges, trace on the centreline. With a
   * uniform field along the strip J is proportional to sigma, so the mean offset over the middle third is
   * sum(sigma |d|) / sum(sigma) across a row (discrete) or, continuous,
   * [W^2/4 + beta h^2 ln(1 + (W/2h)^2)] / [W + 2 beta h atan(W/2h)].
   * Case B (the spec's case): uncut 25.4 mm square plane, straight 20 mm trace, injected under its ends.
   */
  RP.selfCheck = function (h, c) {
    const beta = RP.BETA_MAX, out = {};
    { // A
      const W = 10, L = 30, nx = Math.round(L / c), ny = Math.round(W / c), N = nx * ny, S = new Solver(nx, ny, c);
      const cop = new Uint8Array(N).fill(1), dist = new Float32Array(N), sig = new Float64Array(N);
      RP.distField(dist, nx, ny, c, [[0, W / 2], [L, W / 2]]); RP.sigma(sig, cop, dist, h, beta);
      S.setup(cop, sig, [0.5 * c, W / 2], [L - 0.5 * c, W / 2], 0.1);
      // replace point injection with full-edge injection
      S.b.fill(0); for (let j = 0; j < ny; j++) { S.b[j * nx + nx - 1] = 1 / ny; S.b[j * nx] = -1 / ny; }
      S.b[S.pinned] = 0; let bn = 0; for (let k = 0; k < N; k++) bn += S.b[k] ** 2; S.bn = Math.sqrt(bn); S.restart();
      S.step(6000, 1e-10); S.current();
      const m = S.metrics(dist, k => { const i = k % nx; return i >= nx / 3 && i < 2 * nx / 3; });
      let sn = 0, sd = 0; for (let j = 0; j < ny; j++) { const d = dist[j * nx + (nx >> 1)]; sn += sig[j * nx] * d; sd += sig[j * nx]; }
      out.A = { W, L, solver: m.offset, discrete: sn / sd, continuous: (W * W / 4 + beta * h * h * Math.log(1 + (W / 2 / h) ** 2)) / (W + 2 * beta * h * Math.atan(W / 2 / h)), iters: S.iters, rel: S.rel };
    }
    { // B
      const W = 25.4, n = Math.round(W / c), N = n * n, S = new Solver(n, n, c);
      const cop = new Uint8Array(N).fill(1), dist = new Float32Array(N), sig = new Float64Array(N);
      const a = [W / 2 - 10, W / 2], bpt = [W / 2 + 10, W / 2];
      RP.distField(dist, n, n, c, [a, bpt]); RP.sigma(sig, cop, dist, h, beta);
      S.setup(cop, sig, a, bpt, 0.35); S.step(6000, 1e-8); S.current();
      const m = S.metrics(dist);
      out.B = { offset: m.offset, area: m.area, iters: S.iters, rel: S.rel }; out.h = h;
    }
    return out;
  };
})();
