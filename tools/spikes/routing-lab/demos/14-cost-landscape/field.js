// 14 cost-landscape: raster fields, Dijkstra, path pulling, line integrals. Classic script; global CL14.
(function () {
  'use strict';
  const G = LAB.geom;
  const CL = window.CL14 = {};
  const INF = 1e30;

  /** Felzenszwalb 1D squared-distance transform, in place on f (length n), helpers v, z, d */
  function edt1d(f, n, v, z, d) {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
    for (let q = 0; q < n; q++) f[q] = d[q];
  }
  /** exact Euclidean distance (in cells) from every cell centre to the nearest mask cell centre */
  CL.edt = function (mask, nx, ny) {
    const D = new Float64Array(nx * ny); for (let i = 0; i < D.length; i++) D[i] = mask[i] ? 0 : INF;
    const m = Math.max(nx, ny), f = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1), d = new Float64Array(m);
    for (let y = 0; y < ny; y++) { for (let x = 0; x < nx; x++) f[x] = D[y * nx + x]; edt1d(f, nx, v, z, d); for (let x = 0; x < nx; x++) D[y * nx + x] = f[x]; }
    for (let x = 0; x < nx; x++) { for (let y = 0; y < ny; y++) f[y] = D[y * nx + x]; edt1d(f, ny, v, z, d); for (let y = 0; y < ny; y++) D[y * nx + x] = Math.sqrt(f[y]); }
    return D;
  };

  /** per-board geometry that does not depend on the picked net: grid, edge distance, copper owner raster per layer */
  CL.boardGrid = function (board) {
    const bb = board.bbox, area = (bb[2] - bb[0]) * (bb[3] - bb[1]);
    const cell = area > 1700 ? 0.2 : 0.1;
    const nx = Math.ceil((bb[2] - bb[0]) / cell), ny = Math.ceil((bb[3] - bb[1]) / cell), N = nx * ny;
    const B = { board, cell, nx, ny, N, x0: bb[0], y0: bb[1], owners: {} };
    // distance to the board outline (mm); negative outside
    const edge = new Float32Array(N), polys = [board.outline].concat(board.outline_holes || []);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = B.x0 + (i + 0.5) * cell, y = B.y0 + (j + 0.5) * cell;
      let d = Infinity; for (const p of polys) d = Math.min(d, G.distPointPolyEdge(x, y, p));
      const inside = G.pointInPoly(x, y, board.outline) && !(board.outline_holes || []).some(h => G.pointInPoly(x, y, h));
      edge[j * nx + i] = inside ? d : -d;
    }
    B.edge = edge;
    return B;
  };
  function padOnLayer(p, L) { return p.drill > 0 || p.layers.includes(L); }
  /** owner raster of copper on layer L: -1 none, net id, or -2 for cells covered by more than one net */
  CL.owner = function (B, L) {
    if (B.owners[L]) return B.owners[L];
    const { board, cell, nx, ny, x0, y0 } = B, own = new Int32Array(nx * ny).fill(-1), pad = cell * 0.35;
    const mark = (net, bx0, by0, bx1, by1, inside) => {
      const i0 = Math.max(0, Math.floor((bx0 - x0) / cell)), i1 = Math.min(nx - 1, Math.floor((bx1 - x0) / cell));
      const j0 = Math.max(0, Math.floor((by0 - y0) / cell)), j1 = Math.min(ny - 1, Math.floor((by1 - y0) / cell));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
        if (!inside(x, y)) continue; const k = j * nx + i;
        own[k] = own[k] === -1 || own[k] === net ? net : -2;
      }
    };
    for (const p of board.pads) {
      if (!padOnLayer(p, L)) continue; const r = Math.max(p.w, p.h) / 2 + pad;
      if (p.poly.length) mark(p.net, p.x - r, p.y - r, p.x + r, p.y + r, (x, y) => G.pointInPoly(x, y, p.poly) || G.distPointPolyEdge(x, y, p.poly) <= pad);
      else mark(p.net, p.x - r, p.y - r, p.x + r, p.y + r, (x, y) => Math.hypot(x - p.x, y - p.y) <= r);
    }
    for (const t of board.tracks) {
      if (t.layer !== L) continue; const r = t.w / 2 + pad;
      mark(t.net, Math.min(t.x1, t.x2) - r, Math.min(t.y1, t.y2) - r, Math.max(t.x1, t.x2) + r, Math.max(t.y1, t.y2) + r, (x, y) => G.distPointSeg(x, y, t.x1, t.y1, t.x2, t.y2) <= r);
    }
    for (const v of board.vias) { const r = v.d / 2 + pad; mark(v.net, v.x - r, v.y - r, v.x + r, v.y + r, (x, y) => Math.hypot(x - v.x, y - v.y) <= r); }
    B.owners[L] = own; return own;
  };
  /**
   * exact edge distance (mm) from each cell centre to copper on layer L within NEAR_R: nearest object (d1, net1) and the
   * nearest object of any other net (d2), so the gap to "other-net copper" for net N is net1 !== N ? d1 : d2. Cached per layer.
   */
  const NEAR_R = 1.5;
  CL.nearest = function (B, L, kind) {
    B.near = B.near || {}; const key = L + ':' + kind; if (B.near[key]) return B.near[key];
    const { board, cell, nx, ny, N, x0, y0 } = B, grid = new G.Grid(1.0), objs = [];
    if (kind === 'pv') board.pads.forEach(p => { if (padOnLayer(p, L)) { objs.push({ k: 'p', o: p, net: p.net }); grid.insert(objs.length - 1, p.x, p.y, Math.max(p.w, p.h) / 2); } });
    if (kind === 't') board.tracks.forEach(t => { if (t.layer !== L) return; objs.push({ k: 't', o: t, net: t.net }); const id = objs.length - 1, len = Math.hypot(t.x2 - t.x1, t.y2 - t.y1), m = Math.max(1, Math.ceil(len / 0.5));
      for (let s = 0; s <= m; s++) grid.insert(id, t.x1 + (t.x2 - t.x1) * s / m, t.y1 + (t.y2 - t.y1) * s / m, t.w / 2 + 0.3); });
    if (kind === 'pv') board.vias.forEach(v => { objs.push({ k: 'v', o: v, net: v.net }); grid.insert(objs.length - 1, v.x, v.y, v.d / 2); });
    const d1 = new Float32Array(N).fill(1e9), d2 = new Float32Array(N).fill(1e9), n1 = new Int32Array(N).fill(-1), tw1 = new Float32Array(N), tw2 = new Float32Array(N);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell, k = j * nx + i;
      const best = new Map(), bw = new Map();
      for (const id of grid.query(x, y, NEAR_R)) {
        const ob = objs[id], o = ob.o; let d;
        if (ob.k === 't') d = G.distPointSeg(x, y, o.x1, o.y1, o.x2, o.y2) - o.w / 2;
        else if (ob.k === 'v') d = Math.hypot(x - o.x, y - o.y) - o.d / 2;
        else if (o.poly.length) d = G.pointInPoly(x, y, o.poly) ? -0.01 : G.distPointPolyEdge(x, y, o.poly);
        else d = Math.hypot(x - o.x, y - o.y) - Math.max(o.w, o.h) / 2;
        if (d > NEAR_R) continue;
        const b = best.get(ob.net); if (b === undefined || d < b) { best.set(ob.net, d); bw.set(ob.net, ob.k === 't' ? o.w : 0); }
      }
      for (const [net, d] of best) {
        if (d < d1[k]) { if (n1[k] !== net) { d2[k] = d1[k]; tw2[k] = tw1[k]; } d1[k] = d; n1[k] = net; tw1[k] = bw.get(net); }
        else if (net !== n1[k] && d < d2[k]) { d2[k] = d; tw2[k] = bw.get(net); }
      }
    }
    return (B.near[key] = { d1, d2, n1, tw1, tw2 });
  };
  /** dielectric height from layer L to the nearest other copper layer, mm (stackup), fallback 0.2 */
  CL.heightBelow = function (board, L) {
    const s = board.stackup || []; const i = s.findIndex(x => x.name === L); if (i < 0) return 0.2;
    const dir = L === 'B.Cu' ? -1 : 1; let h = 0;
    for (let k = i + dir; k >= 0 && k < s.length; k += dir) { if (s[k].type === 'copper') return h || 0.2; h += +s[k].thickness || 0; }
    return 0.2;
  };
  /** the two farthest-apart pads of a net */
  CL.endPads = function (board, net) {
    const P = board.nets[net].pads; let best = [P[0], P[1]], bd = -1;
    for (const a of P) for (const b of P) { const d = Math.hypot(board.pads[a].x - board.pads[b].x, board.pads[a].y - board.pads[b].y); if (d > bd) { bd = d; best = [a, b]; } }
    return { a: best[0], b: best[1], d: bd };
  };

  /**
   * Net-specific static fields (rebuilt once per net pick): blocked, gap g (mm), Pclr, Pcpl, Pedge.
   * w = trace width, gmin = clearance rule.
   */
  const HALF_DIAG = Math.SQRT1_2, EDGE_CLR = 0.3, ESC = 0.5;
  CL.ESC = ESC;
  CL.EDGE_CLR = EDGE_CLR;
  CL.netFields = function (B, net, opts) {
    const { board, cell, nx, ny, N, x0, y0 } = B;
    const ends = CL.endPads(board, net), pa = board.pads[ends.a], pb = board.pads[ends.b];
    // layer with most of the net's pads (through-hole pads count for every layer)
    const cnt = {}; for (const pi of board.nets[net].pads) for (const l of board.pads[pi].drill > 0 ? ['F.Cu'] : board.pads[pi].layers) cnt[l] = (cnt[l] || 0) + 1;
    const L = Object.keys(cnt).filter(l => /Cu$/.test(l)).sort((a, b) => cnt[b] - cnt[a])[0] || 'F.Cu';
    const own = CL.owner(B, L), w = opts.w, gmin = opts.gmin;
    const mask = new Uint8Array(N), ownMask = new Uint8Array(N);
    for (let k = 0; k < N; k++) mask[k] = own[k] !== -1 && own[k] !== net ? 1 : 0;
    // the net's own pads are open (its own tracks are not: they are being re-routed)
    for (const pi of board.nets[net].pads) {
      const p = board.pads[pi]; if (!padOnLayer(p, L)) continue; const r = Math.max(p.w, p.h) / 2;
      for (let j = Math.max(0, Math.floor((p.y - r - y0) / cell)); j <= Math.min(ny - 1, Math.floor((p.y + r - y0) / cell)); j++)
        for (let i = Math.max(0, Math.floor((p.x - r - x0) / cell)); i <= Math.min(nx - 1, Math.floor((p.x + r - x0) / cell)); i++) {
          const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
          if (p.poly.length ? G.pointInPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) <= r) ownMask[j * nx + i] = 1;
        }
    }
    const nh = CL.nearest(B, L, 'pv'), nt = CL.nearest(B, L, 't');
    const escMask = new Uint8Array(N), escR = [pa, pb].map(p => Math.max(p.w, p.h) / 2 + ESC);
    [pa, pb].forEach((p, pi) => { const r = escR[pi];
      for (let j = Math.max(0, Math.floor((p.y - r - y0) / cell)); j <= Math.min(ny - 1, Math.floor((p.y + r - y0) / cell)); j++)
        for (let i = Math.max(0, Math.floor((p.x - r - x0) / cell)); i <= Math.min(nx - 1, Math.floor((p.x + r - x0) / cell)); i++) {
          const x = x0 + (i + 0.5) * cell, y = y0 + (j + 0.5) * cell;
          const d = p.poly.length ? (G.pointInPoly(x, y, p.poly) ? 0 : G.distPointPolyEdge(x, y, p.poly)) : Math.max(0, Math.hypot(x - p.x, y - p.y) - Math.max(p.w, p.h) / 2);
          if (d <= ESC) escMask[j * nx + i] = 1;
        } });
    const g = new Float32Array(N), gh = new Float32Array(N), Pclr = new Float32Array(N), Pedge = new Float32Array(N), Pcpl = new Float32Array(N);
    const hard = new Uint8Array(N), zone = new Uint8Array(N), Pcross = new Float32Array(N);
    const pc = gap => { const u = 1 - (gap - gmin) / (2 * gmin); return u > 0 ? u * u : 0; };
    for (let k = 0; k < N; k++) {
      // gaps from the trace edge to the nearest other-net pad/via edge (hard) and track edge (soft), mm
      const eh = nh.n1[k] !== net ? nh.d1[k] : nh.d2[k], et = nt.n1[k] !== net ? nt.d1[k] : nt.d2[k];
      const tw = nt.n1[k] !== net ? nt.tw1[k] : nt.tw2[k];
      const gH = (eh < 1e8 ? eh : 9) - w / 2, gT = (et < 1e8 ? et : 9) - w / 2;
      gh[k] = gH; g[k] = Math.min(gH, gT);
      const inZone = gT < gmin && !ownMask[k];
      zone[k] = inZone ? 1 : 0;
      // crossing zone: width across a track = track width + 2 x clearance + our trace width, so a square crossing ~ w_cross
      Pcross[k] = inZone ? 1 / (tw + 2 * gmin + w) : 0;
      // clearance penalty: pads and vias full weight, tracks we run beside at half weight, none inside the crossing zone
      Pclr[k] = pc(gH) + (inZone ? 0 : 0.5 * pc(gT));
      const e = B.edge[k]; Pedge[k] = Math.max(0, 1 - Math.max(0, e) / 1.0);
      // conservative: blocked if ANY part of the cell is within clearance of a pad/via (centre test + half a cell diagonal),
      // or within 0.3 mm edge clearance + half the trace of the outline
      hard[k] = (gH < gmin + HALF_DIAG * cell || e < EDGE_CLR + w / 2 + HALF_DIAG * cell) && !ownMask[k] ? 1 : 0;
      // pad escape: within ESC mm of the two end pads the trace necks down to the pad width (as in KiCad), so only
      // copper overlap blocks there
      if (hard[k] && escMask[k] && gH >= 0.05 && e >= EDGE_CLR) hard[k] = 0;
    }
    // other-net tracks on this layer, for the crossing count
    const others = board.tracks.filter(t => t.layer === L && t.net !== net);
    // other-net pads on this layer and vias, for the exact Min gap
    const hardObjs = [];
    board.pads.forEach(p => { if (p.net === net || !padOnLayer(p, L)) return; const r = Math.max(p.w, p.h) / 2;
      hardObjs.push(p.poly.length ? { poly: p.poly, bb: G.bbox(p.poly) } : { x: p.x, y: p.y, r, bb: [p.x - r, p.y - r, p.x + r, p.y + r] }); });
    board.vias.forEach(v => { if (v.net !== net) hardObjs.push({ x: v.x, y: v.y, r: v.d / 2, bb: [v.x - v.d / 2, v.y - v.d / 2, v.x + v.d / 2, v.y + v.d / 2] }); });
    // coupling proxy: sum over aggressor track samples on L within 3 mm of 1/(1+(D/h)^2) ds/1mm
    const h = CL.heightBelow(board, L), R = 3, rc = Math.ceil(R / cell), aggr = [];
    for (const t of board.tracks) {
      if (t.layer !== L || t.net === net) continue; const n = board.nets[t.net]; if (!n || !n.intent || !n.intent.aggressor) continue;
      aggr.push(n.name);
      const len = Math.hypot(t.x2 - t.x1, t.y2 - t.y1), m = Math.max(1, Math.ceil(len / 0.2)), ds = len / m;
      for (let s = 0; s < m; s++) {
        const sx = t.x1 + (t.x2 - t.x1) * (s + 0.5) / m, sy = t.y1 + (t.y2 - t.y1) * (s + 0.5) / m;
        const ci = Math.floor((sx - x0) / cell), cj = Math.floor((sy - y0) / cell);
        for (let j = Math.max(0, cj - rc); j <= Math.min(ny - 1, cj + rc); j++) for (let i = Math.max(0, ci - rc); i <= Math.min(nx - 1, ci + rc); i++) {
          const dx = x0 + (i + 0.5) * cell - sx, dy = y0 + (j + 0.5) * cell - sy, d2 = dx * dx + dy * dy;
          if (d2 > R * R) continue; Pcpl[j * nx + i] += ds / (1 + d2 / (h * h));
        }
      }
    }
    const idx = (x, y) => Math.min(ny - 1, Math.max(0, Math.floor((y - y0) / cell))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / cell)));
    const s = idx(pa.x, pa.y), t = idx(pb.x, pb.y); hard[s] = 0; hard[t] = 0;
    return { B, net, L, h, w, gmin, cell, nx, ny, N, x0, y0, g, gh, Pclr, Pcpl, Pedge, Pcross, hard, zone, blocked: new Uint8Array(N), others, hardObjs, escR, own, ownMask, padA: ends.a, padB: ends.b, s, t,
      A: [pa.x, pa.y], Bp: [pb.x, pb.y], aggr: [...new Set(aggr)], idx,
      c: new Float32Array(N), ds: new Float64Array(N), dt: new Float64Array(N), pred: new Int32Array(N) };
  };

  // ---------- Dijkstra (8-connected, octile steps, binary heap on typed arrays) ----------
  let HK = new Float64Array(1024), HV = new Int32Array(1024);
  /** dist[k] = min cost from src; step cost = mean of the two cells' cost per mm x step length (mm). pred optional */
  CL.dijkstra = function (nx, ny, cell, c, blocked, src, dist, pred) {
    const N = nx * ny; dist.fill(INF); if (pred) pred.fill(-1);
    if (HK.length < N * 8 + 8) { HK = new Float64Array(N * 8 + 8); HV = new Int32Array(N * 8 + 8); }
    let n = 0;
    const push = (k, v) => { let i = n++; while (i > 0) { const p = (i - 1) >> 1; if (HK[p] <= k) break; HK[i] = HK[p]; HV[i] = HV[p]; i = p; } HK[i] = k; HV[i] = v; };
    const pop = () => { const v = HV[0], lk = HK[--n], lv = HV[n]; let i = 0; for (;;) { let l = 2 * i + 1; if (l >= n) break; if (l + 1 < n && HK[l + 1] < HK[l]) l++; if (HK[l] >= lk) break; HK[i] = HK[l]; HV[i] = HV[l]; i = l; } HK[i] = lk; HV[i] = lv; return v; };
    const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], SQ = Math.SQRT2 * cell;
    dist[src] = 0; push(0, src);
    while (n) {
      const dk = HK[0], u = pop(); if (dk > dist[u]) continue;
      const ux = u % nx, uy = (u - ux) / nx;
      for (let d = 0; d < 8; d++) {
        const vx = ux + DX[d], vy = uy + DY[d]; if (vx < 0 || vy < 0 || vx >= nx || vy >= ny) continue;
        const v = vy * nx + vx; if (blocked[v]) continue;
        if (d >= 4 && (blocked[uy * nx + vx] || blocked[vy * nx + ux])) continue; // no corner cutting
        const nd = dk + 0.5 * (c[u] + c[v]) * (d < 4 ? cell : SQ);
        if (nd < dist[v]) { dist[v] = nd; if (pred) pred[v] = u; push(nd, v); }
      }
    }
  };

  // ---------- sampling and line integrals ----------
  /** bilinear sample of a cell-centred field at (x, y) mm */
  CL.bilin = function (F, A, x, y) {
    let fx = (x - F.x0) / F.cell - 0.5, fy = (y - F.y0) / F.cell - 0.5;
    fx = Math.max(0, Math.min(F.nx - 1.001, fx)); fy = Math.max(0, Math.min(F.ny - 1.001, fy));
    const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, k = j * F.nx + i;
    return (A[k] * (1 - u) + A[k + 1] * u) * (1 - v) + (A[k + F.nx] * (1 - u) + A[k + F.nx + 1] * u) * v;
  };
  CL.blockedAt = (F, x, y) => F.blocked[F.idx(x, y)] === 1;
  /**
   * integral of each cost term along segment a-b, sampled at n midpoints (default every 0.1 mm).
   * Returns [len, clr, cpl, edge] in cost units (weights applied, not yet divided by w_len); out[4] = 1 if any sample blocked.
   */
  CL.segTerms = function (F, W, ax, ay, bx, by, out, n) {
    const len = Math.hypot(bx - ax, by - ay); n = n || Math.max(1, Math.ceil(len / 0.1)); const ds = len / n;
    let c = 0, k = 0, e = 0, x5 = 0, blk = 0, hb = 0;
    for (let s = 0; s < n; s++) {
      const x = ax + (bx - ax) * (s + 0.5) / n, y = ay + (by - ay) * (s + 0.5) / n;
      c += CL.bilin(F, F.Pclr, x, y); k += CL.bilin(F, F.Pcpl, x, y); e += CL.bilin(F, F.Pedge, x, y); x5 += CL.bilin(F, F.Pcross, x, y);
      const q = F.idx(x, y); if (F.blocked[q]) blk = 1; if (F.hard[q]) hb = 1;
    }
    const wc = isFinite(W.cross) ? W.cross : 0;
    out[0] += W.len * len; out[1] += W.clr * c * ds; out[2] += W.cpl * k * ds; out[3] += W.edge * e * ds; out[4] += wc * x5 * ds;
    out[5] = out[5] || blk; out[6] = out[6] || hb;
    return out;
  };
  CL.NT = 5;
  CL.zero = () => [0, 0, 0, 0, 0, 0, 0];
  CL.sum = t => t[0] + t[1] + t[2] + t[3] + t[4];
  CL.polyTerms = function (F, W, pts) {
    const out = CL.zero();
    for (let i = 1; i < pts.length; i++) CL.segTerms(F, W, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], out);
    return out;
  };
  /** number of (route segment, other-net track segment) proper crossings on the layer */
  CL.crossings = function (F, pts) {
    let n = 0;
    for (let i = 1; i < pts.length; i++) { const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      for (const t of F.others) if (G.segsIntersect(ax, ay, bx, by, t.x1, t.y1, t.x2, t.y2)) n++; }
    return n;
  };
  /** minimum gap (mm) along a polyline, from the raster gap field */
  /**
   * minimum gap (mm) from the route's edge to other-net copper on the layer: pads and vias from the exact hard-gap raster
   * (bilinear, samples inside the net's own pads skipped), plus every other-net track segment the route does not cross,
   * measured exactly (segment-to-segment distance − half widths). A track segment counts as crossed if the route
   * centerline comes within the track's half width of its centerline (so clipping a corner counts); segments of the same net sharing an end with a crossed one count too.
   * Returns {gap, crossed}.
   */
  CL.minGap = function (F, pts) {
    let m = Infinity;
    if (F.escR && pts.length >= 2) { // trim the pad-escape zone at both ends (neck-down region)
      pts = pts.map(p => p.slice());
      const trim = (a, b, r) => { const L = G.dist(a[0], a[1], b[0], b[1]); if (L <= r) return null; return [a[0] + (b[0] - a[0]) * r / L, a[1] + (b[1] - a[1]) * r / L]; };
      const n = pts.length;
      if (G.dist(pts[0][0], pts[0][1], F.A[0], F.A[1]) < 1e-6) { const q = trim(pts[0], pts[1], F.escR[0]); if (q) pts[0] = q; else pts.shift(); }
      const k = pts.length - 1;
      if (k >= 1 && G.dist(pts[k][0], pts[k][1], F.Bp[0], F.Bp[1]) < 1e-6) { const q = trim(pts[k], pts[k - 1], F.escR[1]); if (q) pts[k] = q; else pts.pop(); }
      if (pts.length < 2) return { gap: Infinity, crossed: 0 };
    }
    if (F.hardObjs) {
      // exact: segment to pad polygon (0 if they touch) or to via circle, minus half the trace
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i], x0 = Math.min(ax, bx) - 2, x1 = Math.max(ax, bx) + 2, y0 = Math.min(ay, by) - 2, y1 = Math.max(ay, by) + 2;
        for (const o of F.hardObjs) {
          if (o.bb[2] < x0 || o.bb[0] > x1 || o.bb[3] < y0 || o.bb[1] > y1) continue;
          let d;
          if (o.poly) { d = Infinity; const P = o.poly; if (G.pointInPoly(ax, ay, P) || G.pointInPoly(bx, by, P)) d = 0; else for (let a = 0, b = P.length - 1; a < P.length; b = a++) d = Math.min(d, G.segSeg(ax, ay, bx, by, P[b][0], P[b][1], P[a][0], P[a][1])); }
          else d = Math.max(0, G.distPointSeg(o.x, o.y, ax, ay, bx, by) - o.r);
          m = Math.min(m, d - F.w / 2);
        }
      }
    } else for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.1));
      for (let s = 0; s <= n; s++) { const x = ax + (bx - ax) * s / n, y = ay + (by - ay) * s / n; const q = F.idx(x, y); if (F.ownMask && F.ownMask[q]) continue; m = Math.min(m, CL.bilin(F, F.gh, x, y)); }
    }
    const T = F.others, crossed = new Uint8Array(T.length);
    T.forEach((t, j) => { for (let i = 1; i < pts.length; i++) if (G.segSeg(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], t.x1, t.y1, t.x2, t.y2) < t.w / 2) { crossed[j] = 1; break; } });
    const ends = []; T.forEach((t, j) => { if (crossed[j]) ends.push([t.net, t.x1, t.y1], [t.net, t.x2, t.y2]); });
    const near = (net, x, y) => ends.some(e => e[0] === net && Math.abs(e[1] - x) < 0.01 && Math.abs(e[2] - y) < 0.01);
    let nc = 0;
    T.forEach((t, j) => {
      if (crossed[j] || near(t.net, t.x1, t.y1) || near(t.net, t.x2, t.y2)) { nc++; return; }
      for (let i = 1; i < pts.length; i++) m = Math.min(m, G.segSeg(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], t.x1, t.y1, t.x2, t.y2) - t.w / 2 - F.w / 2);
    });
    return { gap: m, crossed: nc };
  };

  /** exact gap (mm) from segment a-b (trace edge) to the nearest other-net pad or via on the layer */
  CL.hardGap = function (F, a, b) {
    if (!F.hardObjs) return Infinity;
    const [ax, ay] = a, [bx, by] = b, x0 = Math.min(ax, bx) - 2, x1 = Math.max(ax, bx) + 2, y0 = Math.min(ay, by) - 2, y1 = Math.max(ay, by) + 2; let m = Infinity;
    for (const o of F.hardObjs) {
      if (o.bb[2] < x0 || o.bb[0] > x1 || o.bb[3] < y0 || o.bb[1] > y1) continue;
      let d;
      if (o.poly) { d = Infinity; const P = o.poly; if (G.pointInPoly(ax, ay, P) || G.pointInPoly(bx, by, P)) d = 0; else for (let p = 0, q = P.length - 1; p < P.length; q = p++) d = Math.min(d, G.segSeg(ax, ay, bx, by, P[q][0], P[q][1], P[p][0], P[p][1])); }
      else d = Math.max(0, G.distPointSeg(o.x, o.y, ax, ay, bx, by) - o.r);
      m = Math.min(m, d - F.w / 2);
    }
    return m;
  };
  /** cost per mm of each cell for weights W */
  CL.costGrid = function (F, W, c, blk) {
    c = c || F.c; blk = blk || F.blocked; const inf = !isFinite(W.cross);
    for (let k = 0; k < F.N; k++) {
      c[k] = W.len + W.clr * F.Pclr[k] + W.cpl * F.Pcpl[k] + W.edge * F.Pedge[k] + (inf ? 0 : W.cross * F.Pcross[k]);
      blk[k] = F.hard[k] || (inf && F.zone[k]) ? 1 : 0;
    }
    blk[F.s] = 0; blk[F.t] = 0;
  };

  /** cell path from the pred tree, s..t, as mm points with exact pad centres at the ends */
  CL.cellPath = function (F) {
    const out = []; let k = F.t; if (F.ds[k] >= INF) return null;
    while (k >= 0) { out.push([F.x0 + (k % F.nx + 0.5) * F.cell, F.y0 + (Math.floor(k / F.nx) + 0.5) * F.cell]); if (k === F.s) break; k = F.pred[k]; }
    out.reverse(); out[0] = F.A.slice(); out[out.length - 1] = F.Bp.slice(); return out;
  };
  /** greedy string pull: replace a run of path points by one segment when the segment is unblocked and costs no more */
  CL.pull = function (F, W, pts) {
    const n = pts.length, pre = new Float64Array(n), tmp = CL.zero();
    for (let i = 1; i < n; i++) { tmp.fill(0); CL.segTerms(F, W, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], tmp); pre[i] = pre[i - 1] + CL.sum(tmp); }
    // a shortcut must keep the true pad/via gap at or above the rule (or no worse than the raster path it replaces)
    const segH = new Float64Array(n); for (let q = 1; q < n; q++) segH[q] = F.hardObjs ? CL.hardGap(F, pts[q - 1], pts[q]) : Infinity;
    const minHard = (a, b) => { let m = Infinity; for (let q = a + 1; q <= b; q++) m = Math.min(m, segH[q]); return m; };
    const out = [pts[0]]; let i = 0;
    while (i < n - 1) {
      let jj = i + 1;
      for (let j = n - 1; j > i + 1; j--) {
        tmp.fill(0); CL.segTerms(F, W, pts[i][0], pts[i][1], pts[j][0], pts[j][1], tmp);
        if (!tmp[5] && CL.sum(tmp) <= pre[j] - pre[i] + 1e-9 && CL.hardGap(F, pts[i], pts[j]) >= Math.min(F.gmin, minHard(i, j))) { jj = j; break; }
      }
      out.push(pts[jj]); i = jj;
    }
    return out;
  };

  /** full solve for weights W: cost grid, two Dijkstra passes, optimum polyline */
  CL.solve = function (F, W) {
    CL.costGrid(F, W);
    CL.dijkstra(F.nx, F.ny, F.cell, F.c, F.blocked, F.s, F.ds, F.pred);
    CL.dijkstra(F.nx, F.ny, F.cell, F.c, F.blocked, F.t, F.dt, null);
    F.Dst = F.ds[F.t]; F.reach = F.Dst < INF;
    F.cellOpt = F.reach ? CL.cellPath(F) : null;
    F.opt = F.cellOpt ? CL.pull(F, W, F.cellOpt) : null;
    F.optTerms = F.opt ? CL.polyTerms(F, W, F.opt) : null;
    return F;
  };
  CL.INF = INF;
  /**
   * runner-up corridor: the optimum for weights W2 (the other crossing regime), string-pulled, then priced under W.
   * Returns null when unreachable or within 1 mm (Hausdorff, sampled) of the main optimum.
   */
  CL.alt = function (F, W, W2) {
    const c2 = F.c2 || (F.c2 = new Float32Array(F.N)), b2 = F.b2 || (F.b2 = new Uint8Array(F.N));
    const d2 = F.dsA || (F.dsA = new Float64Array(F.N)), p2 = F.pA || (F.pA = new Int32Array(F.N));
    CL.costGrid(F, W2, c2, b2); CL.dijkstra(F.nx, F.ny, F.cell, c2, b2, F.s, d2, p2);
    if (d2[F.t] >= INF || !F.opt) return null;
    const keep = { ds: F.ds, pred: F.pred, blocked: F.blocked };
    F.ds = d2; F.pred = p2; F.blocked = b2;
    const cp = CL.cellPath(F), path = cp ? CL.pull(F, W2, cp) : null;
    F.ds = keep.ds; F.pred = keep.pred; F.blocked = keep.blocked;
    if (!path) return null;
    const dense = pts => { const o = []; for (let i = 1; i < pts.length; i++) { const n = Math.max(1, Math.ceil(G.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) / 0.25)); for (let s = 0; s < n; s++) o.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * s / n, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * s / n]); } return o; };
    const a = dense(path), b = dense(F.opt);
    let hd = 0; for (const p of a) { let m = Infinity; for (const q of b) m = Math.min(m, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2); hd = Math.max(hd, m); }
    if (Math.sqrt(hd) < 1) return null;
    const terms = CL.polyTerms(F, W, path);
    return { path, terms, sep: Math.sqrt(hd) };
  };

  /** self-check: length weight only, empty 80x40 grid at 0.2 mm, from cell (5,5) to (65,30) */
  CL.selfCheck = function () {
    const nx = 80, ny = 40, cell = 0.2, N = nx * ny;
    const F = { nx, ny, N, cell, x0: 0, y0: 0, Pclr: new Float32Array(N), Pcpl: new Float32Array(N), Pedge: new Float32Array(N), Pcross: new Float32Array(N), hard: new Uint8Array(N), zone: new Uint8Array(N), gh: new Float32Array(N).fill(9), others: [], g: new Float32Array(N).fill(9),
      blocked: new Uint8Array(N), own: new Int32Array(N).fill(-1), net: 1, c: new Float32Array(N), ds: new Float64Array(N), dt: new Float64Array(N), pred: new Int32Array(N) };
    F.idx = (x, y) => Math.min(ny - 1, Math.max(0, Math.floor(y / cell))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / cell)));
    F.s = 5 * nx + 5; F.t = 30 * nx + 65; F.A = [1.1, 1.1]; F.Bp = [13.1, 6.1];
    CL.solve(F, { len: 1, clr: 0, cpl: 0, edge: 0, cross: 0 });
    return { hand: Math.hypot(12, 5), raster: F.Dst, poly: F.optTerms[0], bound: (35 + 25 * Math.SQRT2) * cell };
  };
})();
