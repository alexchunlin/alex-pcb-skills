// Demo 15 transmission-line physics: closed-form microstrip impedance and a lossless 1D wave-scattering lattice.
// Global: window.TL. All lengths mm, times ps, impedances ohm, volts normalized to a 1 V source step.
(function () {
  'use strict';
  const TL = window.TL = {};
  TL.C0 = 0.299792458; // speed of light, mm/ps
  TL.T_CU = 0.035;     // copper thickness, mm

  /** IPC-2141 microstrip Z0 (ohm). Valid for 0.1 < w/h < 2. */
  TL.z0 = function (w, h, er, t) {
    t = t == null ? TL.T_CU : t;
    return 87 / Math.sqrt(er + 1.41) * Math.log(5.98 * h / (0.8 * w + t));
  };
  /** effective permittivity of a microstrip (Hammerstad, no thickness term) */
  TL.eeff = function (w, h, er) { return (er + 1) / 2 + (er - 1) / 2 / Math.sqrt(1 + 12 * h / w); };

  /**
   * Lattice: N sections of equal delay tau (ps), impedances Z[]. Source: 0..1 V ramp of rise tr (ps) behind Rs.
   * Load ZL (Infinity = open). Each step every forward/backward wave moves one section and scatters at each joint
   * with rho = (Z2 - Z1)/(Z2 + Z1). Returns {tau, steps, v0: source-node volts, vl: load volts, vs: source emf}.
   */
  TL.lattice = function (Zin, tau, tr, Rs, ZL, tEnd) {
    let m = Math.max(1, Math.ceil(tau / (tr / 5)));           // sub-divide so the edge is resolved
    const N0 = Zin.length, N = N0 * m, dt = tau / m;
    const Z = new Float64Array(N); for (let i = 0; i < N; i++) Z[i] = Zin[Math.floor(i / m)];
    const steps = Math.min(200000, Math.ceil(tEnd / dt) + 1);
    let f = new Float64Array(N), b = new Float64Array(N), nf = new Float64Array(N), nb = new Float64Array(N);
    const rho = new Float64Array(N);
    for (let i = 0; i < N - 1; i++) rho[i] = (Z[i + 1] - Z[i]) / (Z[i + 1] + Z[i]);
    const Gs = (Rs - Z[0]) / (Rs + Z[0]), Ts = Z[0] / (Rs + Z[0]);
    const GL = ZL === Infinity ? 1 : (ZL - Z[N - 1]) / (ZL + Z[N - 1]);
    const v0 = new Float32Array(steps), vl = new Float32Array(steps), vs = new Float32Array(steps);
    for (let k = 0; k < steps; k++) {
      const t = k * dt, e = t <= 0 ? 0 : t >= tr ? 1 : t / tr;
      vs[k] = e;
      // f[i]: forward wave now at the right end of section i; b[i]: backward wave now at the left end of section i
      nf[0] = e * Ts + Gs * b[0]; v0[k] = nf[0] + b[0];
      for (let i = 0; i < N - 1; i++) {
        const r = rho[i], fa = f[i], ba = b[i + 1];
        nf[i + 1] = (1 + r) * fa - r * ba;
        nb[i] = r * fa + (1 - r) * ba;
      }
      nb[N - 1] = GL * f[N - 1]; vl[k] = (1 + GL) * f[N - 1];
      let s = f; f = nf; nf = s; s = b; b = nb; nb = s;
    }
    return { dt, steps, v0, vl, vs, sub: m, zFirst: Z[0] };
  };

  /** apparent TDR impedance from the source-node voltage. The source launches V_inc = Z1/(Rs + Z1) x V_step into the first
   *  section Z1. A wave b(t) returning to the source node shows there as (1 + Gs) b, Gs = (Rs - Z1)/(Rs + Z1), because the
   *  source re-reflects Gs b. So b(t) = (V0(t) - vs(t) Z1/(Rs + Z1)) / (1 + Gs), rho(t) = b(t)/V_inc, and
   *  Z_app = Z1 (1 + rho)/(1 - rho). Rs then cancels for every first-order reflection; the re-reflected wave Gs b that goes
   *  back down the line is not removed. Time t maps to distance d = v (t - tr/2) / 2. */
  TL.tdr = function (sim, Rs, tr, v) {
    const n = sim.steps, d = new Float32Array(n), z = new Float32Array(n), Z1 = sim.zFirst, a = Z1 / (Rs + Z1);
    const onePlusGs = 2 * Rs / (Rs + Z1);
    for (let k = 0; k < n; k++) {
      const t = k * sim.dt, b = (sim.v0[k] - sim.vs[k] * a) / onePlusGs;
      let rho = b / a; rho = Math.max(-0.98, Math.min(0.98, rho));
      z[k] = Z1 * (1 + rho) / (1 - rho); d[k] = v * (t - tr / 2) / 2;
    }
    return { d, z };
  };

  // ---------- self-checks, computed at load ----------
  TL.selfChecks = (function () {
    const z = TL.z0(0.3, 0.2, 4.3, 0.035);
    const Z = new Float64Array(120).fill(50);
    const sim = TL.lattice(Z, 1.5, 100, 50, 50, 120 * 1.5 * 4 + 200);
    let worst = 0;
    for (let k = 0; k < sim.steps; k++) worst = Math.max(worst, Math.abs(sim.v0[k] - sim.vs[k] / 2) / 0.5);
    // a single 2:1 step should reflect rho = (100-50)/(100+50) = 33.3 %
    const Z2 = new Float64Array(120); for (let i = 0; i < 120; i++) Z2[i] = i < 60 ? 50 : 100;
    const s2 = TL.lattice(Z2, 1.5, 20, 50, 100, 120 * 1.5 * 4);
    const k2 = Math.floor((2 * 60 * 1.5 + 60) / s2.dt);
    const step = (s2.v0[k2] - s2.vs[k2] / 2) / 0.5;
    // uniform 50 ohm line driven through Rs = 25 ohm, matched load: apparent Z must read 50 ohm (no Rs bias)
    const s3 = TL.lattice(Z, 1.5, 100, 25, 50, 120 * 1.5 * 2 + 200), t3 = TL.tdr(s3, 25, 100, 0.15);
    const k3 = Math.floor((60 * 1.5 * 2 + 50) / s3.dt);
    // 50 -> 100 ohm step read through Rs = 25, 50, 100 ohm: apparent Z after the step must read 100 ohm each time
    const k4 = Math.floor((2 * 60 * 1.5 + 60) / TL.lattice(Z2, 1.5, 20, 50, 100, 1).dt);
    const stepZ = [25, 50, 100].map(rs => TL.tdr(TL.lattice(Z2, 1.5, 20, rs, 100, 120 * 1.5 * 2), rs, 20, 0.15).z[k4]);
    return { z0: z, matchedWorst: worst, stepRho: step, rs25: t3.z[k3], stepZ };
  })();
})();
