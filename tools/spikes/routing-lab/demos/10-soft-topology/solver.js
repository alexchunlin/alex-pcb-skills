// 10 soft-topology: continuous annealing router. Pure functions of board data and a seed.
// Classic script (global SOFT); also loadable under node for the batch test.
// No discrete search anywhere in here: gradient flow, Gaussian noise, a hardness schedule,
// chain split/merge resampling and a position-based projection at hardness 1.
(function (root) {
  'use strict';
  const SOFT = {};

  // ---------- parameters (shown on the page) ----------
  SOFT.DEFAULTS = {
    ds: 0.35,        // target particle spacing, mm
    margin: 0.03,    // extra clearance the energy aims for, mm
    padMargin: 0.01, // extra clearance the projection aims for against pads and the edge, mm
    edgeClr: 0.2,    // copper to board edge, mm (proxy: same as copper clearance)
    k_len: 8,        // length, 1/s
    k_bend: 3,       // bend, 1/s
    k_pad: 60,       // pad repulsion, 1/(mm s)
    k_net: 25,       // net against net, 1/(mm s)
    k_edge: 60,      // board edge, 1/(mm s)
    k_via: 3,        // via cost (total variation of z), 1/s
    k_bin: 1.6,      // layer snap
    binPow: 1,       // layer snap weight is h^binPow k_bin
    blur0: 2.0,      // blur at hardness 0, mm
    blurPow: 2,      // blur(h) = blur0 (1 - h)^blurPow
    padBlur: 0,      // share of the blur that pads get too (0 = pads felt only at contact, as in the spec)
    muZ: 1,          // z mobility relative to xy
    zGate: 0,        // if > 0, the z forces from pads and nets stay off until hardness passes this value (0 = always on)
    T0: 0.25,        // start temperature, mm^2/s
    modal: 1.0,      // share of the noise put in smooth chain modes (rest is white)
    zNoise: 1.5,     // z noise relative to xy noise (z in layer units)
    dt: 1 / 300,     // s
    duration: 10,    // s of schedule
    rampEnd: 0.8,    // hardness reaches 1 at this fraction of the run
    coolEnd: 0.7,    // temperature reaches 0 at this fraction of the run
    maxStep: 0.05,   // clamp on per-step displacement, mm
    maxStepZ: 0.08,  // clamp on per-step z change
    projIters: 40,   // final projection iterations
    zEps: 0.05,
  };

  // ---------- rng ----------
  SOFT.rng = function (seed) {
    let a = (seed >>> 0) || 1, spare = null;
    const u = function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const g = function () {
      if (spare !== null) { const s = spare; spare = null; return s; }
      let x, y, r; do { x = u() * 2 - 1; y = u() * 2 - 1; r = x * x + y * y; } while (r >= 1 || r === 0);
      const f = Math.sqrt(-2 * Math.log(r) / r); spare = y * f; return x * f;
    };
    return { u, g };
  };

  // ---------- small geometry (own copies so this file runs under node) ----------
  function pointSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; if (t < 0) t = 0; else if (t > 1) t = 1;
    const cx = ax + dx * t, cy = ay + dy * t; return Math.hypot(px - cx, py - cy);
  }
  function orient(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
  function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
    const o1 = orient(ax, ay, bx, by, cx, cy), o2 = orient(ax, ay, bx, by, dx, dy), o3 = orient(cx, cy, dx, dy, ax, ay), o4 = orient(cx, cy, dx, dy, bx, by);
    return ((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0)) && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
  }
  function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
    if (segsCross(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
    return Math.min(pointSeg(ax, ay, cx, cy, dx, dy), pointSeg(bx, by, cx, cy, dx, dy), pointSeg(cx, cy, ax, ay, bx, by), pointSeg(dx, dy, ax, ay, bx, by));
  }
  function pointInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function pointPolyEdge(x, y, poly) {
    let d = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, pointSeg(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
    return d;
  }
  function segPoly(ax, ay, bx, by, poly) {
    if (pointInPoly(ax, ay, poly) || pointInPoly(bx, by, poly)) return 0;
    let d = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { d = Math.min(d, segSeg(ax, ay, bx, by, poly[j][0], poly[j][1], poly[i][0], poly[i][1])); if (d === 0) return 0; }
    return d;
  }
  SOFT.geom = { pointSeg, segSeg, segsCross, pointInPoly, pointPolyEdge, segPoly };

  // ---------- which nets get ghosts ----------
  SOFT.planeNets = function (board) { const s = new Set(); for (const z of board.zones) s.add(z.net); return s; };
  /** per-net minimum spanning tree edges over pad centres (Prim), plane nets and single-pad nets left out */
  SOFT.connections = function (board) {
    const plane = SOFT.planeNets(board), out = [];
    for (const n of board.nets) {
      if (!n.id || plane.has(n.id) || n.pads.length < 2) continue;
      const ps = n.pads, inT = new Array(ps.length).fill(false), best = new Array(ps.length).fill(Infinity), from = new Array(ps.length).fill(-1);
      best[0] = 0;
      for (let k = 0; k < ps.length; k++) {
        let u = -1; for (let i = 0; i < ps.length; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
        inT[u] = true; if (from[u] >= 0) out.push({ net: n.id, a: ps[from[u]], b: ps[u] });
        const pu = board.pads[ps[u]];
        for (let i = 0; i < ps.length; i++) if (!inT[i]) { const pi = board.pads[ps[i]], d = Math.hypot(pi.x - pu.x, pi.y - pu.y); if (d < best[i]) { best[i] = d; from[i] = u; } }
      }
    }
    return out;
  };
  /** summed track length (mm) and via count on the shipped board for a set of nets */
  SOFT.shipped = function (board, nets) {
    let len = 0, vias = 0;
    for (const t of board.tracks) if (nets.has(t.net)) len += Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
    for (const v of board.vias) if (nets.has(v.net)) vias++;
    return { len, vias };
  };

  // ---------- model ----------
  function padBox(p) {
    // oriented box (ovals and circles as capsules) fitted to the pad polygon
    const o = { x: p.x, y: p.y, net: p.net, F: p.layers.includes('F.Cu'), B: p.layers.includes('B.Cu'), cx: p.x, cy: p.y, ux: 1, uy: 0, hw: Math.max(p.w, p.h) / 2, hh: Math.max(p.w, p.h) / 2, r: 0 };
    if (p.poly && p.poly.length >= 3) {
      let bestA = Infinity;
      for (const sgn of [1, -1]) {
        const th = sgn * (p.rot || 0) * Math.PI / 180, ux = Math.cos(th), uy = Math.sin(th);
        let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
        for (const q of p.poly) { const a = q[0] * ux + q[1] * uy, b = -q[0] * uy + q[1] * ux; if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b; }
        const A = (a1 - a0) * (b1 - b0);
        if (A < bestA - 1e-9) { bestA = A; const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2; o.ux = ux; o.uy = uy; o.cx = ca * ux - cb * uy; o.cy = ca * uy + cb * ux; o.hw = (a1 - a0) / 2; o.hh = (b1 - b0) / 2; }
      }
    }
    if (p.shape === 'circle' || p.shape === 'oval') { o.r = Math.min(o.hw, o.hh); o.hw -= o.r; o.hh -= o.r; }
    o.rad = Math.hypot(o.hw, o.hh) + o.r;
    return o;
  }
  // signed distance to the pad box, gradient in OUT (world frame)
  const OUT = [0, 0];
  function padSdf(b, x, y) {
    const dx = x - b.cx, dy = y - b.cy, lx = dx * b.ux + dy * b.uy, ly = -dx * b.uy + dy * b.ux;
    const qx = Math.abs(lx) - b.hw, qy = Math.abs(ly) - b.hh; let d, gx, gy;
    if (qx > 0 && qy > 0) { d = Math.hypot(qx, qy); gx = (lx < 0 ? -qx : qx) / d; gy = (ly < 0 ? -qy : qy) / d; }
    else if (qx > qy) { d = qx; gx = lx < 0 ? -1 : 1; gy = 0; }
    else { d = qy; gx = 0; gy = ly < 0 ? -1 : 1; }
    OUT[0] = gx * b.ux - gy * b.uy; OUT[1] = gx * b.uy + gy * b.ux;
    return d - b.r;
  }

  function buildPads(m, board) {
    m.pads = board.pads.map(padBox);
    const c = m.padCell = 1.0, reach = 1.0 + m.P.blur0 * m.P.padBlur, bb = m.bb;
    m.pgx0 = bb[0] - 4; m.pgy0 = bb[1] - 4; m.pnx = Math.ceil((bb[2] - bb[0] + 8) / c); m.pny = Math.ceil((bb[3] - bb[1] + 8) / c);
    const cells = m.padCells = new Array(m.pnx * m.pny).fill(null);
    m.pads.forEach((b, i) => {
      const r = b.rad + reach;
      const i0 = Math.max(0, Math.floor((b.cx - r - m.pgx0) / c)), i1 = Math.min(m.pnx - 1, Math.floor((b.cx + r - m.pgx0) / c));
      const j0 = Math.max(0, Math.floor((b.cy - r - m.pgy0) / c)), j1 = Math.min(m.pny - 1, Math.floor((b.cy + r - m.pgy0) / c));
      for (let ii = i0; ii <= i1; ii++) for (let jj = j0; jj <= j1; jj++) { const k = jj * m.pnx + ii; (cells[k] || (cells[k] = [])).push(i); }
    });
  }
  function buildEdgeSdf(m, board) {
    // inside distance to the board outline on a 0.25 mm grid (negative outside), sampled bilinearly
    const c = m.eCell = 0.25, bb = m.bb, pad = 3;
    m.egx0 = bb[0] - pad; m.egy0 = bb[1] - pad; m.enx = Math.ceil((bb[2] - bb[0] + 2 * pad) / c) + 1; m.eny = Math.ceil((bb[3] - bb[1] + 2 * pad) / c) + 1;
    const polys = [board.outline].concat(board.outline_holes || []).filter(p => p && p.length >= 3);
    const sdf = m.eSdf = new Float32Array(m.enx * m.eny);
    for (let j = 0; j < m.eny; j++) for (let i = 0; i < m.enx; i++) {
      const x = m.egx0 + i * c, y = m.egy0 + j * c; let d = Infinity;
      for (const p of polys) d = Math.min(d, pointPolyEdge(x, y, p));
      let inside = polys.length ? pointInPoly(x, y, polys[0]) : true;
      for (let k = 1; k < polys.length && inside; k++) if (pointInPoly(x, y, polys[k])) inside = false;
      sdf[j * m.enx + i] = inside ? d : -d;
    }
  }
  function edgeSdf(m, x, y) {
    const c = m.eCell; let fx = (x - m.egx0) / c, fy = (y - m.egy0) / c;
    if (fx < 0) fx = 0; else if (fx > m.enx - 1.001) fx = m.enx - 1.001; if (fy < 0) fy = 0; else if (fy > m.eny - 1.001) fy = m.eny - 1.001;
    const i = fx | 0, j = fy | 0, tx = fx - i, ty = fy - j, s = m.eSdf, k = j * m.enx + i;
    const a = s[k], b = s[k + 1], cc = s[k + m.enx], d = s[k + m.enx + 1];
    OUT[0] = ((b - a) * (1 - ty) + (d - cc) * ty) / c; OUT[1] = ((cc - a) * (1 - tx) + (d - b) * tx) / c;
    return (a * (1 - tx) + b * tx) * (1 - ty) + (cc * (1 - tx) + d * tx) * ty;
  }

  function newChain(net, a, b, pa, pb, ds) {
    const L = Math.hypot(pb.x - pa.x, pb.y - pa.y), n = Math.max(3, Math.round(L / ds) + 1), cap = n * 4 + 16;
    const ch = { net, a, b, n, x: new Float64Array(cap), y: new Float64Array(cap), z: new Float64Array(cap), za: pa.drill ? -1 : (pa.layers.includes('F.Cu') ? 0 : 1), zb: pb.drill ? -1 : (pb.layers.includes('F.Cu') ? 0 : 1) };
    for (let i = 0; i < n; i++) { const t = i / (n - 1); ch.x[i] = pa.x + (pb.x - pa.x) * t; ch.y[i] = pa.y + (pb.y - pa.y) * t; ch.z[i] = 0; }
    if (ch.za === 1 && ch.zb === 1) for (let i = 0; i < n; i++) ch.z[i] = 1;
    else if (ch.za === 1 || ch.zb === 1) for (let i = 0; i < n; i++) { const t = i / (n - 1); ch.z[i] = ch.za === 1 ? 1 - t : t; }
    if (ch.za >= 0) ch.z[0] = ch.za; if (ch.zb >= 0) ch.z[n - 1] = ch.zb;
    return ch;
  }
  function grow(ch) {
    const cap = ch.x.length * 2, x = new Float64Array(cap), y = new Float64Array(cap), z = new Float64Array(cap);
    x.set(ch.x); y.set(ch.y); z.set(ch.z); ch.x = x; ch.y = y; ch.z = z;
  }

  /** build the model: chains as straight ghosts on the front layer, pad boxes, edge field */
  SOFT.build = function (board, opts) {
    const P = Object.assign({}, SOFT.DEFAULTS, opts || {});
    P.w = board.rules.track; P.clr = board.rules.clearance; P.viaD = board.rules.via_min;
    const m = { P, board, bb: board.bbox.slice(), chains: [], grab: null, steps: 0 };
    buildPads(m, board); buildEdgeSdf(m, board);
    m.conns = SOFT.connections(board);
    m.nets = new Set(m.conns.map(c => c.net));
    for (const c of m.conns) m.chains.push(newChain(c.net, c.a, c.b, board.pads[c.a], board.pads[c.b], P.ds));
    m.shipped = SOFT.shipped(board, m.nets);
    m.cap = 0; ensureFlat(m, 4096);
    return m;
  };
  /** after a footprint moved: refresh pad boxes and pull chain ends to their pads */
  SOFT.repin = function (m) {
    buildPads(m, m.board);
    for (const ch of m.chains) { const pa = m.board.pads[ch.a], pb = m.board.pads[ch.b]; ch.x[0] = pa.x; ch.y[0] = pa.y; ch.x[ch.n - 1] = pb.x; ch.y[ch.n - 1] = pb.y; }
  };
  function ensureFlat(m, n) {
    if (m.cap >= n) return; const c = m.cap = Math.max(n, m.cap * 2);
    for (const k of ['X', 'Y', 'Z', 'FX', 'FY', 'FZ', 'LX', 'LY', 'VZ']) m[k] = new Float64Array(c);
    m.NET = new Int32Array(c); m.CH = new Int32Array(c); m.END = new Uint8Array(c); m.NEXT = new Int32Array(c);
  }
  function flatten(m) {
    let N = 0; for (const ch of m.chains) N += ch.n; ensureFlat(m, N + 8);
    let g = 0;
    for (let c = 0; c < m.chains.length; c++) {
      const ch = m.chains[c]; ch.off = g;
      for (let i = 0; i < ch.n; i++, g++) { m.X[g] = ch.x[i]; m.Y[g] = ch.y[i]; m.Z[g] = ch.z[i]; m.NET[g] = ch.net; m.CH[g] = c; m.END[g] = i === 0 ? 1 : i === ch.n - 1 ? 2 : 0; }
    }
    m.N = N; return N;
  }
  function unflatten(m) {
    for (const ch of m.chains) { const o = ch.off; for (let i = 0; i < ch.n; i++) { ch.x[i] = m.X[o + i]; ch.y[i] = m.Y[o + i]; ch.z[i] = m.Z[o + i]; } }
  }
  // segment grid: segment g joins particle g and g+1 (when END[g] != 2), binned by midpoint
  function buildGrid(m, cell) {
    const N = m.N, bb = m.bb, pad = 4;
    const gx0 = bb[0] - pad, gy0 = bb[1] - pad, nx = Math.max(1, Math.ceil((bb[2] - bb[0] + 2 * pad) / cell)), ny = Math.max(1, Math.ceil((bb[3] - bb[1] + 2 * pad) / cell));
    if (!m.cellHead || m.cellHead.length < nx * ny) m.cellHead = new Int32Array(nx * ny);
    const head = m.cellHead; head.fill(-1, 0, nx * ny); const next = m.NEXT, X = m.X, Y = m.Y, END = m.END;
    for (let g = 0; g < N; g++) {
      if (END[g] === 2) continue;
      let i = Math.floor(((X[g] + X[g + 1]) / 2 - gx0) / cell), j = Math.floor(((Y[g] + Y[g + 1]) / 2 - gy0) / cell);
      if (i < 0) i = 0; else if (i >= nx) i = nx - 1; if (j < 0) j = 0; else if (j >= ny) j = ny - 1;
      const k = j * nx + i; next[g] = head[k]; head[k] = g;
    }
    m.gx0 = gx0; m.gy0 = gy0; m.gnx = nx; m.gny = ny; m.gcell = cell;
  }

  SOFT.blur = function (P, h) { return P.blur0 * Math.pow(1 - h, P.blurPow); };
  SOFT.schedule = function (P, t) {
    const D = P.duration, h = Math.min(1, t / (P.rampEnd * D)), c = Math.max(0, 1 - t / (P.coolEnd * D));
    return { h, T: P.T0 * c * c };
  };

  // ---------- one explicit step of the gradient flow ----------
  SOFT.step = function (m, h, T, rng) {
    const P = m.P, dt = P.dt, N = flatten(m);
    const X = m.X, Y = m.Y, Z = m.Z, FX = m.FX, FY = m.FY, FZ = m.FZ, LX = m.LX, LY = m.LY, NET = m.NET, END = m.END;
    FX.fill(0, 0, N); FY.fill(0, 0, N); FZ.fill(0, 0, N);
    const rv = P.viaD / 2, hw = P.w / 2, eps2 = P.zEps * P.zEps, zRoom = 0.2 / (dt * P.muZ);
    // VZ[g]: how hard the via-footprint terms want to shrink the layer step between particle g and g+1
    const VZ = m.VZ; VZ.fill(0, 0, N);
    const zg = P.zGate > 0 ? Math.max(0, Math.min(1, (h - P.zGate) / 0.2)) : 1;
    // chain terms: length, bend, via cost, layer snap
    const kl2 = 2 * P.k_len, kb2 = 2 * P.k_bend, kv = P.k_via, kbin = Math.pow(h, P.binPow) * P.k_bin;
    for (let g = 0; g < N; g++) { if (END[g]) { LX[g] = 0; LY[g] = 0; } else { LX[g] = X[g - 1] + X[g + 1] - 2 * X[g]; LY[g] = Y[g - 1] + Y[g + 1] - 2 * Y[g]; } }
    for (let g = 0; g < N; g++) {
      if (END[g] !== 2) { const dz = Z[g + 1] - Z[g], gz = kv * dz / Math.sqrt(dz * dz + eps2); FZ[g] += gz; FZ[g + 1] -= gz; }
      FZ[g] -= kbin * (1 - 2 * Z[g]);
      if (END[g]) continue;
      FX[g] += kl2 * LX[g] - kb2 * (LX[g - 1] - 2 * LX[g] + LX[g + 1]);
      FY[g] += kl2 * LY[g] - kb2 * (LY[g - 1] - 2 * LY[g] + LY[g + 1]);
    }
    // after a finished run (zLock) the soft repulsion is off: tension and bend against the hard projection only, which comes to rest
    if (h > 0 && !m.zLock) {
      // pads and board edge
      const kp = h * P.k_pad, ke = h * P.k_edge, padT = P.clr + hw + P.margin + P.padBlur * SOFT.blur(P, h), viaPadT = P.clr + rv + P.margin, pads = m.pads, pc = m.padCell;
      for (let g = 0; g < N; g++) {
        if (END[g]) continue;
        const x = X[g], y = Y[g], z = Z[g];
        const vL = Math.abs(z - Z[g - 1]), vR = Math.abs(Z[g + 1] - z), v = vL > vR ? vL : vR;   // via-ness of this particle
        const ci = Math.floor((x - m.pgx0) / pc), cj = Math.floor((y - m.pgy0) / pc);
        if (ci >= 0 && cj >= 0 && ci < m.pnx && cj < m.pny) {
          const list = m.padCells[cj * m.pnx + ci];
          if (list) for (let q = 0; q < list.length; q++) {
            const b = pads[list[q]]; if (b.net === NET[g]) continue;
            const d = padSdf(b, x, y);
            if (d < padT) {
              // as a track point: only on the pad's layer(s)
              // a pad on both layers (through-hole, mounting hole) blocks every z
              const both = b.F && b.B, sl = both ? 1 : (b.F ? Math.max(0, 1 - 2 * z) : 0) + (b.B ? Math.max(0, 2 * z - 1) : 0), pen = padT - d;
              if (sl > 0) { const f = 2 * kp * pen * sl; FX[g] += f * OUT[0]; FY[g] += f * OUT[1]; }
              // dE/dz = kp pen^2 d(sl)/dz ; d(sF)/dz = -2 (z < .5), d(sB)/dz = +2 (z > .5)
              const dsl = both ? 0 : (b.F && z < 0.5 ? -2 : 0) + (b.B && z > 0.5 ? 2 : 0);
              FZ[g] -= zg * kp * pen * pen * dsl;
            }
            if (v > 0.02 && d < viaPadT) {
              // via disc against a pad on any layer; dE/dv = kp pen^2 pushes the layer change off this particle
              const pen = viaPadT - d, f = 2 * kp * pen * v, fz = kp * pen * pen; FX[g] += f * OUT[0]; FY[g] += f * OUT[1];
              if (vL >= vR) VZ[g - 1] += fz; else VZ[g] += fz;
            }
          }
        }
        const eT = hw + P.edgeClr + P.margin + v * (rv - hw), de = edgeSdf(m, x, y);
        if (de < eT) { const f = 2 * ke * (eT - de); FX[g] += f * OUT[0]; FY[g] += f * OUT[1]; }
      }
      // net against net: every particle against foreign segments near it
      const kn = h * P.k_net, blur = SOFT.blur(P, h), d0 = P.w + P.clr + P.margin, R = d0 + blur, Rv = 2 * rv + P.clr + P.margin;
      const cell = Math.max(R, Rv) + P.ds; buildGrid(m, cell);
      const head = m.cellHead, next = m.NEXT, nx = m.gnx, ny = m.gny, gx0 = m.gx0, gy0 = m.gy0;
      for (let g = 0; g < N; g++) {
        const x = X[g], y = Y[g], z = Z[g], net = NET[g];
        const vpL = END[g] ? 0 : Math.abs(z - Z[g - 1]), vpR = END[g] ? 0 : Math.abs(Z[g + 1] - z), vp = vpL > vpR ? vpL : vpR;
        const ci = Math.floor((x - gx0) / cell), cj = Math.floor((y - gy0) / cell);
        for (let jj = cj - 1; jj <= cj + 1; jj++) {
          if (jj < 0 || jj >= ny) continue;
          for (let ii = ci - 1; ii <= ci + 1; ii++) {
            if (ii < 0 || ii >= nx) continue;
            for (let s = head[jj * nx + ii]; s >= 0; s = next[s]) {
              if (NET[s] === net) continue;
              const ax = X[s], ay = Y[s], ex = X[s + 1] - ax, ey = Y[s + 1] - ay, l2 = ex * ex + ey * ey;
              let t = l2 > 0 ? ((x - ax) * ex + (y - ay) * ey) / l2 : 0; if (t < 0) t = 0; else if (t > 1) t = 1;
              let nxv = x - (ax + ex * t), nyv = y - (ay + ey * t); const d = Math.hypot(nxv, nyv);
              if (d >= R && d >= Rv) continue;
              if (d > 1e-9) { nxv /= d; nyv /= d; } else { const l = Math.sqrt(l2) || 1; nxv = -ey / l; nyv = ex / l; }
              const zs = Z[s] + (Z[s + 1] - Z[s]) * t; let f = 0;
              if (d < R) {
                const dzz = z - zs, sl = 1 - 2 * Math.abs(dzz);
                if (sl > 0) {
                  const pen = R - d; f += 2 * kn * pen * sl;
                  // dE/dz_p = kn pen^2 * (-2 sign(dz)); zero at an exact tie, noise breaks it
                  const fz = zg * (dzz > 0 ? 2 * kn * pen * pen : dzz < 0 ? -2 * kn * pen * pen : 0);
                  FZ[g] += fz; FZ[s] -= fz * (1 - t); FZ[s + 1] -= fz * t;
                }
              }
              // via footprint (added beyond the spec): a particle in a layer transition is a via disc on both layers
              const vs = Math.abs(Z[s + 1] - Z[s]), vmax = vp > vs ? vp : vs;
              if (vmax > 0.02) {
                const Tv = 2 * hw + (vp + vs) * (rv - hw) + P.clr + P.margin;
                if (d < Tv) {
                  const pen = Tv - d, fz = kn * pen * pen; f += 2 * kn * pen * vmax;
                  if (vp >= vs) { if (vpL >= vpR) VZ[g - 1] += fz; else VZ[g] += fz; } else VZ[s] += fz;
                }
              }
              if (f !== 0) { const fx = f * nxv, fy = f * nyv; FX[g] += fx; FY[g] += fy; FX[s] -= fx * (1 - t); FY[s] -= fy * (1 - t); FX[s + 1] -= fx * t; FY[s + 1] -= fy * t; }
            }
          }
        }
      }
    }
    // apply the via-footprint z forces once per edge, capped so a step never overshoots through zero (no chatter)
    for (let g = 0; g < N; g++) {
      if (VZ[g] <= 0 || END[g] === 2) continue;
      const dq = Z[g + 1] - Z[g], a = Math.abs(dq) * zRoom, f = (dq > 0 ? 1 : dq < 0 ? -1 : 0) * (VZ[g] < a ? VZ[g] : a);
      FZ[g + 1] -= f; FZ[g] += f;
    }
    // integrate: overdamped, clamped, plus Langevin noise
    const ms = P.maxStep, mz = P.maxStepZ, sig = T > 0 ? Math.sqrt(2 * T * dt) : 0;
    if (sig > 0 && P.modal > 0) addModalNoise(m, sig * P.modal, rng);
    const sw = sig * (1 - 0.7 * P.modal), szn = sig * P.zNoise; let moved = 0;
    for (let g = 0; g < N; g++) {
      if (!END[g]) {
        let dx = FX[g] * dt, dy = FY[g] * dt;
        if (sw > 0) { dx += sw * rng.g(); dy += sw * rng.g(); }
        let l = Math.hypot(dx, dy); if (l > ms) { dx *= ms / l; dy *= ms / l; l = ms; }
        if (l > moved) moved = l;
        X[g] += dx; Y[g] += dy;
      }
      if (m.zLock) continue;      // after a finished run the layers stay snapped; only xy moves under the hands
      let dz = FZ[g] * dt * P.muZ; if (szn > 0) dz += szn * rng.g();
      if (dz > mz) dz = mz; else if (dz < -mz) dz = -mz;
      let z = Z[g] + dz; if (z < 0) z = 0; else if (z > 1) z = 1; Z[g] = z;
    }
    m.lastMove = moved;       // largest xy move of any particle this step, mm (the page sleeps on it)
    pinAndGrab(m);
    unflatten(m);
    if (h >= 0.999 && !m.noProject) SOFT.project(m, 1);
    if ((++m.steps & 3) === 0 && !m.noResample) resample(m);
  };
  function pinAndGrab(m) {
    for (const ch of m.chains) {
      const o = ch.off, e = o + ch.n - 1;
      if (ch.za >= 0) m.Z[o] = ch.za; if (ch.zb >= 0) m.Z[e] = ch.zb;
    }
    if (m.grab) { const ch = m.chains[m.grab.c], g = ch.off + m.grab.i; if (m.grab.i > 0 && m.grab.i < ch.n - 1) { m.X[g] = m.grab.x; m.Y[g] = m.grab.y; } }
  }
  // smooth noise: a few sine modes per chain, so whole spans move together (still Gaussian, zero mean)
  function addModalNoise(m, sig, rng) {
    const K = 4;
    for (const ch of m.chains) {
      const n = ch.n, o = ch.off; if (n < 4) continue;
      for (let k = 1; k <= K; k++) {
        const ax = rng.g() * sig, ay = rng.g() * sig, az = rng.g() * sig * m.P.zNoise, w = Math.PI * k / (n - 1);
        for (let i = 1; i < n - 1; i++) { const s = Math.sin(w * i); m.FX[o + i] += ax * s / m.P.dt; m.FY[o + i] += ay * s / m.P.dt; m.FZ[o + i] += az * s / m.P.dt; }
      }
    }
  }
  // split long edges, drop particles on short ones (keeps spacing near ds; does nothing at rest)
  function resample(m) {
    const ds = m.P.ds, hi = 1.6 * ds, lo = 0.45 * ds;
    for (let c = 0; c < m.chains.length; c++) {
      const ch = m.chains[c], gi = m.grab && m.grab.c === c ? m.grab : null;
      if (m.zLock && !gi) continue;      // after a finished run only the chain in the hand is resampled
      for (let i = 0; i < ch.n - 1; i++) {
        const L = Math.hypot(ch.x[i + 1] - ch.x[i], ch.y[i + 1] - ch.y[i]);
        if (L > hi) {
          if (ch.n + 1 >= ch.x.length) grow(ch);
          ch.x.copyWithin(i + 2, i + 1, ch.n); ch.y.copyWithin(i + 2, i + 1, ch.n); ch.z.copyWithin(i + 2, i + 1, ch.n);
          ch.x[i + 1] = (ch.x[i] + ch.x[i + 2]) / 2; ch.y[i + 1] = (ch.y[i] + ch.y[i + 2]) / 2; ch.z[i + 1] = (ch.z[i] + ch.z[i + 2]) / 2;
          ch.n++; if (gi && gi.i > i) gi.i++; i++;
        } else if (L < lo && ch.n > 3) {
          let k = i + 1 < ch.n - 1 ? i + 1 : i; if (k === 0) continue;
          if (gi && gi.i === k) { k = k === i + 1 ? i : i + 1; if (k === 0 || k === ch.n - 1) continue; }
          if (Math.hypot(ch.x[k + 1] - ch.x[k - 1], ch.y[k + 1] - ch.y[k - 1]) > 1.2 * ds) continue;
          ch.x.copyWithin(k, k + 1, ch.n); ch.y.copyWithin(k, k + 1, ch.n); ch.z.copyWithin(k, k + 1, ch.n);
          ch.n--; if (gi && gi.i > k) gi.i--; i--;
        }
      }
    }
  }

  // ---------- position-based projection at hardness 1 ----------
  // Pushes same-layer foreign copper apart to the clearance target. It cannot uncross anything.
  SOFT.project = function (m, iters) {
    const P = m.P, rv = P.viaD / 2, hw = P.w / 2, d0 = P.w + P.clr + P.margin, padT = P.clr + hw + P.padMargin, viaPadT = P.clr + rv + P.padMargin, ms = P.maxStep;
    const SAMP = [0, 0.25, 0.5, 0.75];
    for (let it = 0; it < iters; it++) {
      const N = flatten(m), X = m.X, Y = m.Y, Z = m.Z, NET = m.NET, END = m.END, FX = m.FX, FY = m.FY;
      // pass 1: foreign copper against foreign copper, each side takes half
      FX.fill(0, 0, N); FY.fill(0, 0, N);
      const cell = 2 * rv + P.clr + P.margin + P.ds; buildGrid(m, cell);
      const head = m.cellHead, next = m.NEXT, nx = m.gnx, ny = m.gny, gx0 = m.gx0, gy0 = m.gy0, pads = m.pads, pc = m.padCell;
      const VIA = m.NET2 && m.NET2.length >= N ? m.NET2 : (m.NET2 = new Uint8Array(m.cap));
      for (let g = 0; g < N; g++) {
        const L = Z[g] >= 0.5 ? 1 : 0;
        VIA[g] = (END[g] !== 1 && (Z[g - 1] >= 0.5 ? 1 : 0) !== L) || (END[g] !== 2 && (Z[g + 1] >= 0.5 ? 1 : 0) !== L) ? 1 : 0;
      }
      for (let g = 0; g < N; g++) {
        const x = X[g], y = Y[g], L = Z[g] >= 0.5 ? 1 : 0, net = NET[g], via = VIA[g] === 1;
        const ci = Math.floor((x - gx0) / cell), cj = Math.floor((y - gy0) / cell);
        for (let jj = cj - 1; jj <= cj + 1; jj++) {
          if (jj < 0 || jj >= ny) continue;
          for (let ii = ci - 1; ii <= ci + 1; ii++) {
            if (ii < 0 || ii >= nx) continue;
            for (let s = head[jj * nx + ii]; s >= 0; s = next[s]) {
              if (NET[s] === net) continue;
              const La = Z[s] >= 0.5 ? 1 : 0, Lb = Z[s + 1] >= 0.5 ? 1 : 0, sv = La !== Lb;
              if (!via && !sv && La !== L) continue;
              const ax = X[s], ay = Y[s], ex = X[s + 1] - ax, ey = Y[s + 1] - ay, l2 = ex * ex + ey * ey;
              let t = l2 > 0 ? ((x - ax) * ex + (y - ay) * ey) / l2 : 0; if (t < 0) t = 0; else if (t > 1) t = 1;
              // the foreign segment is a via disc only at its via particle(s)
              const svHere = (VIA[s] && t < 0.5) || (VIA[s + 1] && t >= 0.5);
              if (!via && !svHere && (t < 0.5 ? La : Lb) !== L && !(sv && (La === L || Lb === L))) continue;
              const T = d0 + (via ? rv - hw : 0) + (sv ? rv - hw : 0);
              let nxv = x - (ax + ex * t), nyv = y - (ay + ey * t); const d = Math.hypot(nxv, nyv);
              if (d >= T) continue;
              if (d > 1e-9) { nxv /= d; nyv /= d; } else { const l = Math.sqrt(l2) || 1; nxv = -ey / l; nyv = ex / l; }
              const push = 0.25 * (T - d);
              FX[g] += push * nxv; FY[g] += push * nyv; FX[s] -= push * nxv * (1 - t); FY[s] -= push * nyv * (1 - t); FX[s + 1] -= push * nxv * t; FY[s + 1] -= push * nyv * t;
            }
          }
        }
      }
      for (let g = 0; g < N; g++) {
        if (END[g]) continue;
        let dx = FX[g], dy = FY[g]; const l = Math.hypot(dx, dy); if (l > ms) { dx *= ms / l; dy *= ms / l; }
        X[g] += dx; Y[g] += dy;
      }
      // pass 2: pads and the board edge do not move, so they get the last word. Segments are sampled at 4 points.
      for (let rep = 0; rep < (m.padReps || 2); rep++) {
      FX.fill(0, 0, N); FY.fill(0, 0, N); const WS = m.FZ; WS.fill(0, 0, N);
      for (let g = 0; g < N; g++) {
        if (END[g] === 2) continue;
        const net = NET[g], La = Z[g] >= 0.5 ? 1 : 0, Lb = Z[g + 1] >= 0.5 ? 1 : 0;
        for (let q = 0; q < 4; q++) {
          const t = SAMP[q]; if (q === 0 && END[g]) continue;
          const x = X[g] + (X[g + 1] - X[g]) * t, y = Y[g] + (Y[g + 1] - Y[g]) * t, via = q === 0 && VIA[g] === 1;
          const wa = END[g] ? 0 : 1 - t, wb = END[g + 1] ? 0 : t, nrm = wa * wa + wb * wb; if (nrm < 1e-6) continue;
          let hit = false; const sc = 1 / nrm;
          const ci = Math.floor((x - m.pgx0) / pc), cj = Math.floor((y - m.pgy0) / pc);
          if (ci >= 0 && cj >= 0 && ci < m.pnx && cj < m.pny) {
            const list = m.padCells[cj * m.pnx + ci];
            if (list) for (let k = 0; k < list.length; k++) {
              const b = pads[list[k]]; if (b.net === net) continue;
              const on = via || (b.F && (La === 0 || Lb === 0)) || (b.B && (La === 1 || Lb === 1)); if (!on) continue;
              const T = via ? viaPadT : padT, d = padSdf(b, x, y);
              if (d < T) { const px = (T - d) * OUT[0] * sc, py = (T - d) * OUT[1] * sc; FX[g] += px * wa * wa; FY[g] += py * wa * wa; FX[g + 1] += px * wb * wb; FY[g + 1] += py * wb * wb; hit = true; }
            }
          }
          const eT = (via ? rv : hw) + P.edgeClr + P.padMargin, de = edgeSdf(m, x, y);
          if (de < eT) { const px = (eT - de) * OUT[0] * sc, py = (eT - de) * OUT[1] * sc; FX[g] += px * wa * wa; FY[g] += py * wa * wa; FX[g + 1] += px * wb * wb; FY[g + 1] += py * wb * wb; hit = true; }
          if (hit) { WS[g] += wa; WS[g + 1] += wb; }
        }
      }
      // weighted mean of the pushes each particle was asked for (plain sums overshoot between two pads)
      for (let g = 0; g < N; g++) {
        if (END[g] || WS[g] <= 0) continue;
        let dx = FX[g] / WS[g], dy = FY[g] / WS[g]; const l = Math.hypot(dx, dy); if (l > ms) { dx *= ms / l; dy *= ms / l; }
        X[g] += dx; Y[g] += dy;
      }
      }
      pinAndGrab(m); unflatten(m);
    }
  };
  /** end of a run: projection only, then snap every z to its layer */
  SOFT.finish = function (m) {
    for (const ch of m.chains) for (let i = 0; i < ch.n; i++) ch.z[i] = ch.z[i] >= 0.5 ? 1 : 0;
    SOFT.project(m, m.P.projIters);
    m.padReps = 12; SOFT.project(m, 1); m.padReps = 2; m.zLock = true;
  };

  // ---------- read the result out as plain copper ----------
  /** {segs:[{layer,net,w,x1,y1,x2,y2,id}], vias:[{x,y,d,net,id}], length (mm)} with z snapped at 0.5 */
  SOFT.extract = function (m) {
    const segs = [], vias = [], P = m.P, LN = ['F.Cu', 'B.Cu']; let length = 0;
    for (let c = 0; c < m.chains.length; c++) {
      const ch = m.chains[c]; let run = 0;
      for (let i = 0; i < ch.n - 1; i++) {
        const la = ch.z[i] >= 0.5 ? 1 : 0, lb = ch.z[i + 1] >= 0.5 ? 1 : 0, x1 = ch.x[i], y1 = ch.y[i], x2 = ch.x[i + 1], y2 = ch.y[i + 1];
        length += Math.hypot(x2 - x1, y2 - y1);
        // a through-hole pad at the chain end already joins the layers: no via there
        const atTh = la !== lb && ((i === 0 && ch.za < 0) || (i === ch.n - 2 && ch.zb < 0));
        if (la === lb) segs.push({ layer: LN[la], net: ch.net, w: P.w, x1, y1, x2, y2, id: 'c' + c + '.' + run });
        else if (atTh) segs.push({ layer: LN[i === 0 ? lb : la], net: ch.net, w: P.w, x1, y1, x2, y2, id: 'c' + c + '.' + (i === 0 ? ++run : run) });
        else {
          // the via sits on a particle: the far one, unless that is the chain end
          const far = i + 1 < ch.n - 1;
          segs.push({ layer: LN[far ? la : lb], net: ch.net, w: P.w, x1, y1, x2, y2, id: 'c' + c + '.' + (far ? run : run + 1) });
          vias.push({ x: far ? x2 : x1, y: far ? y2 : y1, d: P.viaD, net: ch.net, id: 'v' + vias.length });
          run++;
        }
      }
    }
    return { segs, vias, length };
  };
  /** the shipped board's own copper in the same shape, for calibrating the checker */
  SOFT.shippedGeom = function (board) {
    return {
      segs: board.tracks.filter(t => t.layer === 'F.Cu' || t.layer === 'B.Cu').map((t, i) => ({ layer: t.layer, net: t.net, w: t.w, x1: t.x1, y1: t.y1, x2: t.x2, y2: t.y2, id: 't' + i })),
      vias: board.vias.map((v, i) => ({ x: v.x, y: v.y, d: v.d, net: v.net, id: 'v' + i })),
    };
  };

  // ---------- legality check: final geometry only, knows nothing about the energy ----------
  /**
   * geom = {segs, vias} as above; pads, outline and rules come from the board.
   * A violation is one pair of copper items of different nets on a shared outer layer closer than
   * rules.clearance (minus tol), or one item closer to the board edge than opts.edgeClr.
   * Items: a segment run (same id), a via, a pad. Returns {count, byKind, worst, list}.
   */
  SOFT.check = function (geom, board, opts) {
    opts = opts || {};
    const clr = board.rules.clearance, tol = opts.tol != null ? opts.tol : 0.002, edgeClr = opts.edgeClr != null ? opts.edgeClr : 0.2;
    const cell = 1.0, grid = new Map(), items = [];
    const key = (i, j) => i * 100003 + j;
    function add(it) {
      it.idx = items.length; items.push(it);
      const r = clr + 0.01;
      for (let i = Math.floor((it.x0 - r) / cell); i <= Math.floor((it.x1b + r) / cell); i++) for (let j = Math.floor((it.y0 - r) / cell); j <= Math.floor((it.y1b + r) / cell); j++) {
        const k = key(i, j); let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(it.idx);
      }
    }
    for (const s of geom.segs) { const h = s.w / 2; add({ kind: 'seg', net: s.net, F: s.layer === 'F.Cu', B: s.layer === 'B.Cu', s, id: s.id, x0: Math.min(s.x1, s.x2) - h, x1b: Math.max(s.x1, s.x2) + h, y0: Math.min(s.y1, s.y2) - h, y1b: Math.max(s.y1, s.y2) + h }); }
    for (const v of geom.vias) { const h = v.d / 2; add({ kind: 'via', net: v.net, F: true, B: true, v, id: v.id, x0: v.x - h, x1b: v.x + h, y0: v.y - h, y1b: v.y + h }); }
    board.pads.forEach((p, i) => {
      const F = p.layers.includes('F.Cu'), B = p.layers.includes('B.Cu'); if (!F && !B) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const poly = p.poly && p.poly.length >= 3 ? p.poly : null;
      if (poly) for (const q of poly) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      else { const r = Math.max(p.w, p.h) / 2; x0 = p.x - r; x1 = p.x + r; y0 = p.y - r; y1 = p.y + r; }
      add({ kind: 'pad', net: p.net, F, B, p, poly, id: 'p' + i, x0, x1b: x1, y0, y1b: y1 });
    });
    function gap(a, b) {
      // copper-to-copper distance between two items, mm (0 when they touch or overlap)
      if (a.kind === 'pad') { const t = a; a = b; b = t; }
      if (a.kind === 'seg' && b.kind === 'seg') return segSeg(a.s.x1, a.s.y1, a.s.x2, a.s.y2, b.s.x1, b.s.y1, b.s.x2, b.s.y2) - a.s.w / 2 - b.s.w / 2;
      if (a.kind === 'via' && b.kind === 'via') return Math.hypot(a.v.x - b.v.x, a.v.y - b.v.y) - a.v.d / 2 - b.v.d / 2;
      if (a.kind === 'seg' && b.kind === 'via') { const t = a; a = b; b = t; }
      if (a.kind === 'via' && b.kind === 'seg') return pointSeg(a.v.x, a.v.y, b.s.x1, b.s.y1, b.s.x2, b.s.y2) - a.v.d / 2 - b.s.w / 2;
      if (a.kind === 'seg') return (b.poly ? segPoly(a.s.x1, a.s.y1, a.s.x2, a.s.y2, b.poly) : Math.max(0, pointSeg(b.p.x, b.p.y, a.s.x1, a.s.y1, a.s.x2, a.s.y2) - Math.max(b.p.w, b.p.h) / 2)) - a.s.w / 2;
      if (a.kind === 'via') return (b.poly ? (pointInPoly(a.v.x, a.v.y, b.poly) ? 0 : pointPolyEdge(a.v.x, a.v.y, b.poly)) : Math.max(0, Math.hypot(a.v.x - b.p.x, a.v.y - b.p.y) - Math.max(b.p.w, b.p.h) / 2)) - a.v.d / 2;
      return Infinity;
    }
    const found = new Map();
    function note(kind, ida, idb, g, x, y) {
      const k = ida < idb ? ida + '|' + idb : idb + '|' + ida, f = found.get(k);
      if (!f || g < f.gap) found.set(k, { kind, a: ida, b: idb, gap: g, x, y });
    }
    const seen = new Set();
    for (const cellItems of grid.values()) {
      for (let i = 0; i < cellItems.length; i++) for (let j = i + 1; j < cellItems.length; j++) {
        const a = items[cellItems[i]], b = items[cellItems[j]];
        if (a.kind === 'pad' && b.kind === 'pad') continue;
        if (a.net === b.net && a.net !== 0) continue;
        if (!((a.F && b.F) || (a.B && b.B))) continue;
        if (a.x0 > b.x1b + clr || b.x0 > a.x1b + clr || a.y0 > b.y1b + clr || b.y0 > a.y1b + clr) continue;
        const pk = a.idx < b.idx ? a.idx * 1000003 + b.idx : b.idx * 1000003 + a.idx; if (seen.has(pk)) continue; seen.add(pk);
        const g = gap(a, b);
        if (g < clr - tol) {
          const kinds = [a.kind, b.kind].sort().join('-'), q = a.kind === 'pad' ? b : a;
          const x = q.kind === 'seg' ? (q.s.x1 + q.s.x2) / 2 : q.v.x, y = q.kind === 'seg' ? (q.s.y1 + q.s.y2) / 2 : q.v.y;
          note(kinds, a.id, b.id, g, x, y);
        }
      }
    }
    // board edge
    const polys = [board.outline].concat(board.outline_holes || []).filter(p => p && p.length >= 3);
    if (polys.length && opts.edge !== false) {
      const edgeAt = (x, y, half, id) => {
        let d = Infinity; for (const p of polys) d = Math.min(d, pointPolyEdge(x, y, p));
        let inside = pointInPoly(x, y, polys[0]); for (let k = 1; k < polys.length && inside; k++) if (pointInPoly(x, y, polys[k])) inside = false;
        const g = (inside ? d : -d) - half;
        if (g < edgeClr - tol) note('edge', id, 'edge', g, x, y);
      };
      for (const s of geom.segs) { edgeAt(s.x1, s.y1, s.w / 2, s.id); edgeAt(s.x2, s.y2, s.w / 2, s.id); }
      for (const v of geom.vias) edgeAt(v.x, v.y, v.d / 2, v.id);
    }
    const list = [...found.values()], byKind = {}; let worst = Infinity;
    for (const f of list) { byKind[f.kind] = (byKind[f.kind] || 0) + 1; if (f.gap < worst) worst = f.gap; }
    return { count: list.length, byKind, worst: list.length ? worst : null, list };
  };

  // ---------- measurements on the live model ----------
  /** crossings between ghosts of different nets: {same: on the same snapped layer, all: ignoring layer} */
  SOFT.crossings = function (m) {
    let same = 0, all = 0; const C = m.chains, bb = C.map(ch => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < ch.n; i++) { if (ch.x[i] < x0) x0 = ch.x[i]; if (ch.x[i] > x1) x1 = ch.x[i]; if (ch.y[i] < y0) y0 = ch.y[i]; if (ch.y[i] > y1) y1 = ch.y[i]; } return [x0, y0, x1, y1]; });
    for (let a = 0; a < C.length; a++) for (let b = a + 1; b < C.length; b++) {
      const A = C[a], B = C[b]; if (A.net === B.net) continue;
      const ba = bb[a], b2 = bb[b]; if (ba[0] > b2[2] || b2[0] > ba[2] || ba[1] > b2[3] || b2[1] > ba[3]) continue;
      for (let i = 0; i < A.n - 1; i++) {
        const ax = A.x[i], ay = A.y[i], bx = A.x[i + 1], by = A.y[i + 1];
        if (Math.max(ax, bx) < b2[0] || Math.min(ax, bx) > b2[2] || Math.max(ay, by) < b2[1] || Math.min(ay, by) > b2[3]) continue;
        for (let j = 0; j < B.n - 1; j++) {
          if (segsCross(ax, ay, bx, by, B.x[j], B.y[j], B.x[j + 1], B.y[j + 1])) {
            all++;
            const la = (A.z[i] + A.z[i + 1]) / 2 >= 0.5, lb = (B.z[j] + B.z[j + 1]) / 2 >= 0.5; if (la === lb) same++;
          }
        }
      }
    }
    return { same, all };
  };
  SOFT.measure = function (m, opts) {
    const g = SOFT.extract(m), c = SOFT.crossings(m), k = SOFT.check(g, m.board, { edgeClr: m.P.edgeClr });
    return { length: g.length, vias: g.vias.length, crossings: c.same, crossingsAll: c.all, violations: k.count, byKind: k.byKind, worst: k.worst, list: k.list, geom: g };
  };

  // ---------- one full run of the schedule (batch) ----------
  /** a resumable run: call advance(n) until done; result() gives the final measurements */
  SOFT.Run = function (board, seed, opts) {
    const m = SOFT.build(board, opts), P = m.P, rng = SOFT.rng(seed), total = Math.round(P.duration / P.dt);
    const run = { m, seed, step: 0, total, done: false, trace: [], lastChangeH: 0, lastCross: -1, res: null };
    run.advance = function (n) {
      for (let k = 0; k < n && run.step < total; k++, run.step++) {
        const s = SOFT.schedule(P, run.step * P.dt); SOFT.step(m, s.h, s.T, rng);
        if (run.step % 30 === 0) { const c = SOFT.crossings(m).same; if (c !== run.lastCross) { run.lastCross = c; run.lastChangeH = s.h; } if (opts && opts.trace) run.trace.push({ t: run.step * P.dt, h: s.h, T: s.T, cross: c }); }
      }
      if (run.step >= total && !run.done) {
        SOFT.finish(m); run.done = true; const r = SOFT.measure(m);
        run.res = { seed, legal: r.violations === 0, violations: r.violations, byKind: r.byKind, worst: r.worst, length: r.length, vias: r.vias, crossings: r.crossings, lastChangeH: run.lastChangeH, marks: r.list.map(f => [f.x, f.y]) };
      }
      return run.done;
    };
    return run;
  };
  /** checksum of all particle positions for one seed after each of the given step counts */
  SOFT.fingerprint = function (board, seed, at) {
    const run = SOFT.Run(board, seed, {}), out = [];
    for (const n of at) { run.advance(n - run.step); let s = 0, k = 0; for (const ch of run.m.chains) for (let i = 0; i < ch.n; i++) { s += ch.x[i] + ch.y[i] + ch.z[i]; k++; } out.push(k + ':' + s.toFixed(6)); }
    return out;
  };
  SOFT.median = function (a) { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
  /** scoreboard numbers from a list of run results */
  SOFT.score = function (results) {
    const legal = results.filter(r => r.legal), bad = results.filter(r => !r.legal);
    return { runs: results.length, legal: legal.length, pct: results.length ? 100 * legal.length / results.length : null, medLen: SOFT.median(legal.map(r => r.length)), medVias: SOFT.median(legal.map(r => r.vias)), medViol: SOFT.median(bad.map(r => r.violations)), medLenAll: SOFT.median(results.map(r => r.length)), medViasAll: SOFT.median(results.map(r => r.vias)) };
  };

  root.SOFT = SOFT;
  if (typeof module !== 'undefined' && module.exports) module.exports = SOFT;
})(typeof window !== 'undefined' ? window : globalThis);
