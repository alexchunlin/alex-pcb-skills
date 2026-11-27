// 12 return-path: the In1.Cu ground plane as a live return-current map under one editable F.Cu trace.
(function () {
  'use strict';
  const G = LAB.geom, RP = window.RP;
  const J_LO = 0.01, J_HI = 2.0;             // legend end stops, A/mm per 1 A
  const TOL = 1e-5;                          // settled when relative residual < TOL
  const R_INJ = 0.35;                        // injection radius under each trace end, mm
  const BRUSH = 0.2;
  const END_SKIP = 1.0;                       // mm round each trace end not tested for off-plane (through-hole pad antipads)
  const OFF_MAX = 0.5;                        // mm of trace with no plane copper within 3h before the loop area is refused                         // knife / patch brush radius, mm (0.4 mm wide)

  // ---------- frequency ----------
  const fOf = v => v <= 0 ? 0 : Math.pow(10, 3 + v / 100);        // slider 0 = DC, 1..600 = 1 kHz..1 GHz
  const fTxt = f => f === 0 ? 'DC' : f >= 1e9 ? (f / 1e9).toFixed(2) + ' GHz' : f >= 1e6 ? (f / 1e6).toPrecision(3) + ' MHz' : f >= 1e3 ? (f / 1e3).toPrecision(3) + ' kHz' : f.toFixed(0) + ' Hz';

  // ---------- seed: longest pad-to-pad F.Cu path of a signal net (tracks split at T-junctions) ----------
  // opts.net + opts.at: picker mode, one net (power allowed), only the F.Cu component under the click; falls back to
  // dead ends (vias) as terminals when the component has fewer than two pads
  function findSeed(board, opts) {
    opts = opts || {};
    const byNet = new Map();
    board.tracks.forEach((t, i) => {
      if (t.layer !== 'F.Cu' || !t.net) return;
      if (opts.net != null && t.net !== opts.net) return;
      const n = board.nets[t.net], k = n.intent && n.intent.kind; if (k === 'ground' || k === 'nc' || (opts.net == null && k === 'power')) return;
      if (!byNet.has(t.net)) byNet.set(t.net, []); byNet.get(t.net).push(i);
    });
    let best = null;
    const key = (x, y) => Math.round(x * 50) + ',' + Math.round(y * 50);
    for (const [net, idx] of byNet) {
      // pieces: split every track where another track of the net ends on its interior
      const ends = []; for (const i of idx) { const t = board.tracks[i]; ends.push([t.x1, t.y1], [t.x2, t.y2]); }
      const pieces = [];
      for (const i of idx) {
        const t = board.tracks[i], L = Math.hypot(t.x2 - t.x1, t.y2 - t.y1); if (L < 1e-6) continue;
        const ts = [0, 1];
        for (const e of ends) { const q = G.pointSeg(e[0], e[1], t.x1, t.y1, t.x2, t.y2); if (q.d < 0.02 && q.t * L > 0.02 && (1 - q.t) * L > 0.02) ts.push(q.t); }
        ts.sort((u, v) => u - v);
        for (let k = 0; k + 1 < ts.length; k++) { if ((ts[k + 1] - ts[k]) * L < 1e-3) continue;
          pieces.push({ i, x1: t.x1 + (t.x2 - t.x1) * ts[k], y1: t.y1 + (t.y2 - t.y1) * ts[k], x2: t.x1 + (t.x2 - t.x1) * ts[k + 1], y2: t.y1 + (t.y2 - t.y1) * ts[k + 1], w: t.w, net: t.net, layer: t.layer }); }
      }
      const adj = new Map(), pos = new Map();
      const add = (a, b, L, pi) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, L, pi]); };
      pieces.forEach((t, pi) => {
        const a = key(t.x1, t.y1), b = key(t.x2, t.y2); if (a === b) return;
        pos.set(a, [t.x1, t.y1]); pos.set(b, [t.x2, t.y2]); const L = Math.hypot(t.x2 - t.x1, t.y2 - t.y1); add(a, b, L, pi); add(b, a, L, pi);
      });
      const pads = board.nets[net].pads.map(i => board.pads[i]).filter(p => p.layers.includes('F.Cu'));
      const onPad = q => pads.some(p => (p.poly.length && G.pointInPoly(q[0], q[1], p.poly)) || Math.hypot(q[0] - p.x, q[1] - p.y) < Math.min(p.w, p.h) / 2);
      let padNodes = [...pos.keys()].filter(k => onPad(pos.get(k)));
      if (opts.at) {
        let bp = -1, bd = Infinity; pieces.forEach((t, pi) => { const d = G.distPointSeg(opts.at[0], opts.at[1], t.x1, t.y1, t.x2, t.y2); if (d < bd) { bd = d; bp = pi; } });
        if (bp >= 0) {
          const r0 = key(pieces[bp].x1, pieces[bp].y1), reach = new Set([r0]), st = [r0];
          while (st.length) { const u = st.pop(); for (const [v] of adj.get(u) || []) if (!reach.has(v)) { reach.add(v); st.push(v); } }
          padNodes = padNodes.filter(k => reach.has(k));
          if (padNodes.length < 2) padNodes = [...new Set(padNodes.concat([...reach].filter(k => adj.get(k).length === 1)))];
        }
      }
      for (const s0 of padNodes) {
        const dist = new Map([[s0, 0]]), prev = new Map(), st = [s0];
        while (st.length) { const u = st.pop(); for (const [v, L, pi] of adj.get(u)) if (!dist.has(v)) { dist.set(v, dist.get(u) + L); prev.set(v, [u, pi]); st.push(v); } }
        for (const t0 of padNodes) {
          if (t0 === s0 || !dist.has(t0) || (best && dist.get(t0) <= best.len)) continue;
          const pts = [], used = []; let u = t0;
          while (u !== s0) { pts.push(pos.get(u)); const [pu, pi] = prev.get(u); used.push(pi); u = pu; }
          pts.push(pos.get(s0));
          best = { net, len: dist.get(t0), pts, usedPieces: new Set(used), pieces, w: pieces[used[0]].w };
        }
      }
    }
    if (!best) return null;
    // merge collinear runs
    const p = best.pts, out = [p[0]];
    for (let i = 1; i < p.length - 1; i++) {
      const a = out[out.length - 1], b = p[i], c = p[i + 1];
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cr) > 1e-4 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) + 1e-9) out.push(b);
    }
    out.push(p[p.length - 1]); best.pts = out.map(q => [q[0], q[1]]);
    return best;
  }

  // ---------- grid and plane ----------
  function buildPlane(page) {
    const b = page.board, s = page.state;
    const [x0, y0, x1, y1] = b.bbox, area = (x1 - x0) * (y1 - y0);
    const c = area > 1000 ? 0.25 : 0.2;
    const nx = Math.ceil((x1 - x0) / c), ny = Math.ceil((y1 - y0) / c), N = nx * ny;
    Object.assign(s, { x0, y0, c, nx, ny, N });
    const diel = b.stackup.find(l => l.type !== 'copper'); s.h = diel ? diel.thickness : 0.2;
    let zone = b.zones.find(z => z.layer === 'In1.Cu' && b.nets[z.net] && b.nets[z.net].intent && b.nets[z.net].intent.kind === 'ground') || b.zones.find(z => z.layer === 'In1.Cu');
    s.planeNet = zone ? zone.net : 0; s.planeName = zone ? 'In1.Cu ' + b.nets[zone.net].name + ' zone' : 'board outline (no In1.Cu zone: fallback)';
    const inBoard = new Uint8Array(N); RP.fillRings(inBoard, nx, ny, c, x0, y0, [b.outline].concat(b.outline_holes || []), 1);
    const base = new Uint8Array(N);
    if (zone) {
      const rings = zone.fill && zone.fill.length ? [].concat(...zone.fill.map(f => [f.outer].concat(f.holes || []))) : [zone.outline];
      RP.fillRings(base, nx, ny, c, x0, y0, rings, 1);
      for (let k = 0; k < N; k++) base[k] &= inBoard[k];
    } else base.set(inBoard);
    // antipads: every via and through-hole pad not on the plane's net
    const holes = [];
    for (const v of b.vias) if (v.net !== s.planeNet) holes.push([v.x, v.y, v.drill / 2 + 0.3]);
    for (const p of b.pads) if (p.drill > 0 && p.net !== s.planeNet) holes.push([p.x, p.y, p.drill / 2 + 0.3]);
    const anti = new Uint8Array(N);
    for (const [hx, hy, r] of holes) disc(s, anti, hx, hy, r, 1);
    for (let k = 0; k < N; k++) if (anti[k]) base[k] = 0;
    s.nAnti = holes.length;
    Object.assign(s, { inBoard, base, anti, cut: new Uint8Array(N), copper: new Uint8Array(N), copperRef: new Uint8Array(N),
      dist: new Float32Array(N), sigma: new Float64Array(N), sigmaRef: new Float64Array(N),
      main: new RP.Solver(nx, ny, c), ref: new RP.Solver(nx, ny, c) });
    s.img = new ImageData(nx, ny); s.off = document.createElement('canvas'); s.off.width = nx; s.off.height = ny;
    s.voidImg = new ImageData(nx, ny); s.voidOff = document.createElement('canvas'); s.voidOff.width = nx; s.voidOff.height = ny;
  }
  function disc(s, arr, x, y, r, v) {
    const { x0, y0, c, nx, ny } = s;
    for (let j = Math.max(0, Math.floor((y - r - y0) / c)); j <= Math.min(ny - 1, Math.ceil((y + r - y0) / c)); j++)
      for (let i = Math.max(0, Math.floor((x - r - x0) / c)); i <= Math.min(nx - 1, Math.ceil((x + r - x0) / c)); i++)
        if (Math.hypot(x0 + (i + 0.5) * c - x, y0 + (j + 0.5) * c - y) <= r) arr[j * nx + i] = v;
  }
  function paintSeg(s, ax, ay, bx, by, v) {
    const { x0, y0, c, nx, ny, cut } = s, r = Math.max(BRUSH, 0.75 * c);
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - x0) / c)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + r - x0) / c));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - r - y0) / c)), j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) + r - y0) / c));
    let n = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * nx + i; if (!s.inBoard[k]) continue;
      if (G.distPointSeg(x0 + (i + 0.5) * c, y0 + (j + 0.5) * c, ax, ay, bx, by) <= r && cut[k] !== v) { cut[k] = v; n++; }
    }
    if (n) s.dirtyCut = true;
  }
  function seedSlot(s) {
    const p = s.trace; let bi = 0, bl = 0;
    for (let i = 0; i + 1 < p.length; i++) { const L = G.dist(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]); if (L > bl) { bl = L; bi = i; } }
    const a = p[bi], b = p[bi + 1], mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, ux = (b[0] - a[0]) / bl, uy = (b[1] - a[1]) / bl;
    s.slot = [[mx + uy * 2, my - ux * 2], [mx - uy * 2, my + ux * 2]];   // 4 mm, perpendicular, centred on the trace
    paintSeg(s, s.slot[0][0], s.slot[0][1], s.slot[1][0], s.slot[1][1], 1);
  }

  // ---------- rebuild solver inputs ----------
  function rebuild(page) {
    const s = page.state, { N, x0, y0 } = s;
    const loc = s.trace.map(q => [q[0] - x0, q[1] - y0]);
    if (s.dirtyTrace || s.dirtyFreq) RP.distField(s.dist, s.nx, s.ny, s.c, loc);
    const beta = RP.beta(s.f);
    for (let k = 0; k < N; k++) { s.copper[k] = s.base[k] && !s.cut[k] ? 1 : 0; s.copperRef[k] = s.base[k]; }
    const src = loc[0], load = loc[loc.length - 1];
    RP.sigma(s.sigma, s.copper, s.dist, s.h, beta);
    s.main.setup(s.copper, s.sigma, src, load, R_INJ);
    if (s.dirtyTrace || s.dirtyFreq || !s.refBuilt) {
      RP.sigma(s.sigmaRef, s.copperRef, s.dist, s.h, beta);
      s.ref.setup(s.copperRef, s.sigmaRef, src, load, R_INJ); s.refBuilt = true;   // keep the last refM until the new one is close (no flicker)
    }
    const o1 = offPlane(s, s.copper), o2 = offPlane(s, s.copperRef);
    s.offLen = o1.len; s.offRuns = o1.runs; s.offLenRef = o2.len;
    s.dirtyTrace = s.dirtyCut = s.dirtyFreq = false;
  }
  /** samples every 0.1 mm along the trace; a sample is off plane when no copper cell centre lies within 3h of it */
  function offPlane(s, copper) {
    const r = 3 * s.h, R = Math.ceil(r / s.c) + 1, tr = s.trace, ds = 0.1, runs = []; let len = 0, run = null;
    for (let i = 0; i + 1 < tr.length; i++) {
      const L = G.dist(tr[i][0], tr[i][1], tr[i + 1][0], tr[i + 1][1]), n = Math.max(1, Math.ceil(L / ds));
      for (let q = 0; q < n; q++) {
        const t = (q + 0.5) / n, x = tr[i][0] + (tr[i + 1][0] - tr[i][0]) * t, y = tr[i][1] + (tr[i + 1][1] - tr[i][1]) * t;
        const ci = Math.floor((x - s.x0) / s.c), cj = Math.floor((y - s.y0) / s.c);
        let has = G.dist(x, y, tr[0][0], tr[0][1]) < END_SKIP || G.dist(x, y, tr[tr.length - 1][0], tr[tr.length - 1][1]) < END_SKIP;   // the end pads' own antipads
        for (let j = cj - R; j <= cj + R && !has; j++) { if (j < 0 || j >= s.ny) continue;
          for (let k = ci - R; k <= ci + R; k++) { if (k < 0 || k >= s.nx || !copper[j * s.nx + k]) continue;
            if (Math.hypot(s.x0 + (k + 0.5) * s.c - x, s.y0 + (j + 0.5) * s.c - y) <= r) { has = true; break; } } }
        if (!has) { len += L / n; if (!run) runs.push(run = []); run.push([x, y]); } else run = null;
      }
    }
    return { len, runs };
  }
  const traceLen = p => { let L = 0; for (let i = 0; i + 1 < p.length; i++) L += G.dist(p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]); return L; };

  // ---------- streamlines: equal-current tubes leaving the load end ----------
  function sampleJ(S, s, x, y) {
    const fx = (x - s.x0) / s.c - 0.5, fy = (y - s.y0) / s.c - 0.5, i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i >= s.nx - 1 || j >= s.ny - 1) return null;
    const tx = fx - i, ty = fy - j, k = j * s.nx + i, nx = s.nx;
    const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
    return [S.Jx[k] * w00 + S.Jx[k + 1] * w10 + S.Jx[k + nx] * w01 + S.Jx[k + nx + 1] * w11,
      S.Jy[k] * w00 + S.Jy[k + 1] * w10 + S.Jy[k + nx] * w01 + S.Jy[k + nx + 1] * w11];
  }
  function streamlines(page) {
    const s = page.state, S = s.main;
    // seed round the injection cells' centroid (the trace end may sit over an antipad and be snapped)
    const cen = cells => { let x = 0, y = 0; for (const k of cells) { x += s.x0 + (k % s.nx + 0.5) * s.c; y += s.y0 + ((k / s.nx | 0) + 0.5) * s.c; } return [x / cells.length, y / cells.length]; };
    const L = cen(S.loadCells), src = cen(S.sinkCells);
    const R = 0.5, M = 240, flux = [];
    let tot = 0;
    for (let a = 0; a < M; a++) {
      const th = a / M * 2 * Math.PI, n = [Math.cos(th), Math.sin(th)], J = sampleJ(S, s, L[0] + R * n[0], L[1] + R * n[1]);
      const f = J ? Math.max(0, J[0] * n[0] + J[1] * n[1]) : 0; tot += f; flux.push(tot);
    }
    const lines = []; if (!(tot > 0)) return lines;
    const NL = 18, step = 0.06, maxLen = traceLen(s.trace) * 3 + 25;
    for (let q = 0; q < NL; q++) {
      const target = (q + 0.5) / NL * tot; let a = 0; while (a < M - 1 && flux[a] < target) a++;
      const th = a / M * 2 * Math.PI; let x = L[0] + R * Math.cos(th), y = L[1] + R * Math.sin(th);
      const pts = [[x, y]];
      for (let t = 0; t < maxLen / step; t++) {
        const J1 = sampleJ(S, s, x, y); if (!J1) break; const m1 = Math.hypot(J1[0], J1[1]); if (m1 < 1e-7) break;
        const mx = x + J1[0] / m1 * step / 2, my = y + J1[1] / m1 * step / 2;
        const J2 = sampleJ(S, s, mx, my); if (!J2) break; const m2 = Math.hypot(J2[0], J2[1]); if (m2 < 1e-7) break;
        x += J2[0] / m2 * step; y += J2[1] / m2 * step;
        if (t % 3 === 0) pts.push([x, y, m2]);
        if (Math.hypot(x - src[0], y - src[1]) < R_INJ + 0.15) break;
      }
      pts.push([x, y, 0]); lines.push(pts);
    }
    return lines;
  }

  // ---------- loop patch: per trace sample, Σ|J|d width and |J|-weighted signed centroid of the cells nearest it ----------
  function loopPatch(s) {
    const S = s.main, tr = s.trace, c = s.c, segs = []; let cum = 0;
    for (let i = 0; i + 1 < tr.length; i++) { const dx = tr[i + 1][0] - tr[i][0], dy = tr[i + 1][1] - tr[i][1], L = Math.hypot(dx, dy) || 1e-9; segs.push({ ax: tr[i][0], ay: tr[i][1], dx, dy, L, cum }); cum += L; }
    const nb = Math.max(2, Math.round(cum / 0.25) + 1), ds = cum / (nb - 1);
    const W = new Float64Array(nb), AX = new Float64Array(nb), AD = new Float64Array(nb), last = segs.length - 1;
    for (let k = 0; k < s.N; k++) {
      const j = S.Jm[k]; if (!(j > 1e-5)) continue;
      const px = s.x0 + (k % s.nx + 0.5) * c, py = s.y0 + ((k / s.nx | 0) + 0.5) * c;
      let bi = 0, bd = Infinity, bt = 0;
      for (let i = 0; i < segs.length; i++) { const g = segs[i]; let t = ((px - g.ax) * g.dx + (py - g.ay) * g.dy) / (g.L * g.L); const tc = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = g.ax + tc * g.dx - px, ey = g.ay + tc * g.dy - py, d2 = ex * ex + ey * ey; if (d2 < bd) { bd = d2; bi = i; bt = t; } }
      if ((bi === 0 && bt < 0) || (bi === last && bt > 1)) continue;          // behind the ends: the injection fans
      const g = segs[bi], tc = bt < 0 ? 0 : bt > 1 ? 1 : bt, b = Math.round((g.cum + tc * g.L) / ds);
      const so = ((px - g.ax) * -g.dy + (py - g.ay) * g.dx) / g.L;            // signed offset along the left normal
      W[b] += j; AX[b] += j * so; AD[b] += j * Math.sqrt(bd);
    }
    const w = new Float64Array(nb), co = new Float64Array(nb);
    for (let b = 0; b < nb; b++) { w[b] = AD[b] * c * c / ds; co[b] = W[b] ? AX[b] / W[b] : 0; }
    const smooth = a => { for (let pass = 0; pass < 2; pass++) { const o = a.slice(); for (let b = 0; b < nb; b++) { let sm = 0, n = 0; for (let q = Math.max(0, b - 3); q <= Math.min(nb - 1, b + 3); q++) { sm += o[q]; n++; } a[b] = sm / n; } } };
    smooth(w); smooth(co);
    const T = [], N = [];
    for (let b = 0; b < nb; b++) { const arc = b * ds; let i = 0; while (i < last && segs[i].cum + segs[i].L < arc) i++; const g = segs[i], t = Math.min(1, Math.max(0, (arc - g.cum) / g.L));
      T.push([g.ax + t * g.dx, g.ay + t * g.dy]); N.push([-g.dy / g.L, g.dx / g.L]); }
    const e1 = [], e2 = [], cp = [];
    for (let b = 0; b < nb; b++) {
      const a = w[b] > 1e-6 ? Math.max(-1, Math.min(1, co[b] / w[b])) : 0, o1 = w[b] * (1 + a) / 2, o2 = -w[b] * (1 - a) / 2;
      e1.push([T[b][0] + N[b][0] * o1, T[b][1] + N[b][1] * o1]); e2.push([T[b][0] + N[b][0] * o2, T[b][1] + N[b][1] * o2]);
      cp.push([T[b][0] + N[b][0] * co[b], T[b][1] + N[b][1] * co[b]]);
    }
    let area = 0; for (let b = 0; b < nb; b++) area += w[b] * ds;
    return { e1, e2, cp, area };
  }

  // ---------- color ----------
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const STOPS = [[0, hex('#141516')], [0.55, hex('#2f62e8')], [0.85, hex('#8fb0ff')], [1, hex('#eef3ff')]];
  const LUT = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255; let a = 0; while (a < STOPS.length - 2 && t > STOPS[a + 1][0]) a++;
    const [ta, ca] = STOPS[a], [tb, cb] = STOPS[a + 1], u = (t - ta) / (tb - ta);
    for (let ch = 0; ch < 3; ch++) LUT[i * 3 + ch] = Math.round(ca[ch] + (cb[ch] - ca[ch]) * u);
  }
  const LG_LO = Math.log10(J_LO), LG_SPAN = Math.log10(J_HI) - LG_LO;
  const tOfJ = j => j <= J_LO ? 0 : Math.min(1, (Math.log10(j) - LG_LO) / LG_SPAN);

  function paintRaster(page) {
    const s = page.state, d = s.img.data, vd = s.voidImg.data, S = s.main, fieldOn = s.field;
    for (let k = 0; k < s.N; k++) {
      const o = k * 4;
      if (!s.inBoard[k]) { d[o + 3] = 0; vd[o + 3] = 0; continue; }
      if (s.copper[k] && S.active[k]) {
        if (fieldOn) { const li = Math.round(tOfJ(S.Jm[k]) * 255) * 3; d[o] = LUT[li]; d[o + 1] = LUT[li + 1]; d[o + 2] = LUT[li + 2]; }
        else { d[o] = 40; d[o + 1] = 44; d[o + 2] = 49; }
        d[o + 3] = 255; vd[o + 3] = 0;
      } else {
        d[o] = 8; d[o + 1] = 9; d[o + 2] = 10; d[o + 3] = 255;
        // void overlay: knife cuts lighter-edged gray-brown, antipads and zone gaps near black, islands dark gray
        if (s.cut[k] && s.base[k]) { vd[o] = 0; vd[o + 1] = 0; vd[o + 2] = 0; vd[o + 3] = 255; }
        else if (s.copper[k]) { vd[o] = 30; vd[o + 1] = 31; vd[o + 2] = 33; vd[o + 3] = 255; }   // island: copper, no path
        else { vd[o] = 4; vd[o + 1] = 4; vd[o + 2] = 5; vd[o + 3] = 255; }
      }
    }
    s.off.getContext('2d').putImageData(s.img, 0, 0);
    s.voidOff.getContext('2d').putImageData(s.voidImg, 0, 0);
  }

  // ---------- readouts ----------
  const FIELD_TILES = ['area', 'extra', 'offset'];
  function readouts(page) {
    const s = page.state, S = s.main, R = s.ref;
    page.set('len', traceLen(s.trace));
    const settled = S.rel < TOL, refSettled = R.rel < TOL;
    page.set('solver', !S.ok ? 'no plane' : settled ? 'settled' : 'settling');
    setSub('solver', !S.ok ? '' : 'residual ' + S.rel.toExponential(0) + (settled && !refSettled ? ' · uncut ref solving' : ''));
    const off = s.offLen > OFF_MAX, offTxt = s.offLen.toFixed(1) + ' mm of trace has no plane under it';
    if (s.blind === 'routing') { FIELD_TILES.forEach(id => page.set(id, 'hidden')); setSub('extra', ''); setSub('area', ''); }
    else if (off) { page.set('area', 'off plane'); page.set('extra', 'off plane'); page.set('offset', '–'); setSub('area', 'no return'); setSub('extra', offTxt); }
    else if (S.split) { page.set('area', 'split'); page.set('extra', 'split'); page.set('offset', '–'); setSub('area', ''); setSub('extra', 'plane cut between the ends: no return path'); }
    else if (s.m) {
      page.set('area', s.m.area); page.set('offset', s.m.offset); setSub('area', '');
      if (s.refM && s.offLenRef <= OFF_MAX) { page.set('extra', s.m.area - s.refM.area); setSub('extra', '×' + (s.m.area / s.refM.area).toFixed(2) + ' of uncut plane (' + s.refM.area.toFixed(1) + ' mm²)'); }
      else { page.set('extra', '…'); setSub('extra', 'solving uncut reference'); }
    }
    // scorecard
    const live = off ? 'off plane' : (s.m && !S.split ? s.m.area : null);
    if (s.blind === 'routing') { page.set('blind', 'routing'); page.set('withf', '–'); setSub('blind', 'Reveal ↓', 'Field hidden: route as you would, then press Reveal (Controls, below) to score this route'); setSub('withf', 'after Reveal', 'Scored after Reveal, once you improve the route with the field on'); }
    else if (s.blind === 'revealed') {
      if (s.blindVal == null && s.ghostPending && (off || (settled && live != null))) { s.blindVal = live; s.ghostPending = false; }
      page.set('blind', s.blindVal == null ? 'solving…' : s.blindVal); setSub('blind', s.blindVal == null ? 'measuring…' : 'gray ghost', s.blindVal == null ? 'Measuring your blind route' : 'Loop area of your blind route, drawn as the gray ghost');
      if (s.blindVal == null) { page.set('withf', '–'); setSub('withf', 'measuring…', 'Waiting for the blind score'); }
      if (s.blindVal != null && live != null) {
        page.set('withf', live);
        setSub('withf', typeof live === 'number' && typeof s.blindVal === 'number' ? 'change ' + ((live / s.blindVal - 1) * 100).toFixed(0) + ' % vs blind' : typeof live === 'number' ? 'blind route ran off plane' : 'route back over the plane');
      }
    } else { page.set('blind', '–'); page.set('withf', '–'); setSub('blind', 'Blind test ↓', 'Not measured yet: press Blind test (Controls, below) and route without the field'); setSub('withf', 'after Reveal', 'Not measured yet: press Blind test, route, then Reveal'); }
    unitFix();
  }
  function unitFix() { document.querySelectorAll('.lab-tiles .ax-value').forEach(v => { const sp = v.querySelector('span'), sm = v.querySelector('small');
    if (sp) sp.style.color = /off plane|split/.test(sp.textContent) ? 'var(--ax-critical)' : '';
    if (sp && sm) sm.style.display = /^[-+\d.,\s−]+$/.test(sp.textContent) && sp.textContent.trim() !== '–' ? '' : 'none'; }); }
  function setSub(id, txt, tip) {
    const el = document.getElementById('tile-' + id); if (!el) return;
    const sub = el.closest('.ax-tile').querySelector('.ax-sub'); if (sub && sub.textContent !== txt) sub.textContent = txt; if (sub) sub.title = tip || txt;
  }

  // ---------- trace hit tests ----------
  function hitVertex(page, pt) {
    const p = page.state.trace, tol = page.view.px(9); let best = -1, bd = tol;
    p.forEach((q, i) => { const d = G.dist(q[0], q[1], pt.x, pt.y); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function hitSegment(page, pt) {
    const p = page.state.trace, tol = page.view.px(7) + page.state.w / 2; let best = -1, bd = tol;
    for (let i = 0; i + 1 < p.length; i++) { const d = G.distPointSeg(pt.x, pt.y, p[i][0], p[i][1], p[i + 1][0], p[i + 1][1]); if (d < bd) { bd = d; best = i; } }
    return best;
  }

  // ---------- page ----------
  const FAKED = [
    '<b>Weighted-conductance sheet (proxy).</b> The return is solved as a DC sheet problem ∇·(σ∇φ) = 0 on the plane, I = 1 A (normalized) entering under the trace\'s load end and leaving under its source end. σ = 0 in voids, elsewhere σ = 1 + β(f) / (1 + (d/h)²), d = distance from the cell to the trace centreline, h = F.Cu to In1.Cu height from the stackup. This stands in for the minimum-impedance (least-inductance) return; a true answer needs an inductance (PEEC) solve.',
    `<b>β(f) = min(${RP.BETA_MAX}, f / 10 kHz)</b>. The corner frequency and the cap are chosen, not derived. The cap is reached at ${RP.BETA_MAX / 100} MHz, so the slider's top decades look the same. That is expected: on real boards the return distribution also stops changing once the plane is inductance-dominated, roughly above 100 kHz to 1 MHz.`,
    '<b>Red patch</b>: for each 0.25 mm sample along the trace, the cells whose nearest trace point it is (cells behind the two ends left out) give a width w = Σ |J| d · cell area / 0.25 mm and a |J|-weighted signed centroid (the dashed return centroid path). The band has width w and leans toward the centroid side, both lightly smoothed. It is a picture of the loop-area number, which is the |J|·d sum itself.',
    'The ends are labelled A and B. The solve is symmetric: swapping which end drives only reverses the current direction (the arrows); |J|, the patch and every number are unchanged. Path order, not part role, decides which end is A.',
    'Picker: clicking an F.Cu track of any non-ground net makes the longest pad-to-pad F.Cu path through that track\'s connected copper the trace (track ends at vias count as ends when fewer than two pads are reached). Your cuts stay; the seed slot is not re-cut.',
    '<b>Off plane</b>: the trace is sampled every 0.1 mm; a sample with no plane copper within 3h (0.63 mm) has no return under it. When more than 0.5 mm of trace is off plane, loop area, extra and the scorecard show "off plane" instead of a number (the uncut reference uses the same rule). Over a narrow slot copper is within 3h, so slots still give a number. The first and last 1 mm round each trace end are not tested, since a through-hole end pad sits in its own antipad.',
    'The loop-area number includes the fan-out where current enters and leaves the plane at the two trace ends. The uncut-plane reference includes it too, so "extra" cancels most of it.',
    '<b>Loop area (proxy), mm²</b> = Σ<sub>cells</sub> (|J| / I) · d · cell area, plan view. For a filament return at offset d along length L it is exactly d·L. The vertical part h·L is constant and left out. <b>Extra</b> = this minus the same sum on the plane with your cuts removed (antipads kept); × is the ratio.',
    '<b>Mean return offset, mm</b> = Σ |J| d / Σ |J|, the current-weighted distance from the trace.',
    '<b>|J|, A/mm per 1 A</b>: sheet current density at cell centres from face currents F = g·Δφ, g = harmonic mean of the two cells\' σ. White lines are 18 streamlines carrying equal shares of the current leaving the load end (seeded by outward flux on a 0.6 mm circle).',
    '<span id="rp-raster"></span>',
    '<span id="rp-plane"></span>',
    'Solver: Jacobi-preconditioned conjugate gradient, warm-started from the last frame, about 7 ms of iterations per frame; one sink cell pinned to φ = 0; cells not connected to the sink (islands) are dropped. "settled" = relative residual &lt; 1e-5.',
    'Patch only erases your own cuts; it does not add copper where the board\'s zone has none. Islands (copper cut off from the source end) carry no current and are drawn dark gray.',
    'One plane only (In1.Cu). No displacement current through the dielectric along the trace (the return is injected only at the two ends), no decoupling capacitors, no layer-change return vias, no other planes. Trace width is not modelled; d is to the centreline.',
    '<span id="rp-self">Self-check: running…</span>',
  ];

  const page = LAB.page({
    num: '12', title: 'Return path', stream: 'C fields', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'The ground plane under the trace is drawn as a live current map. Drag the trace and its return current follows underneath like a shadow; cut the plane with a knife and the return has to go round the end of the cut, and the loop area it opens is counted in mm².',
    assumption: 'Seeing the return current makes you reroute a trace that crosses a plane gap or via field, or move the gap, where blind you would have left it. Measured: loop area of your field route is at most half that of your blind route on the seeded "trace over a slot" scene.',
    tryThis: ['Grab the segment crossing the dark slot (not a corner) and drag it along the slot toward a slot end and past it: the return current snaps back under the trace and the loop area falls. Slide the frequency to DC and back to see the return spread out, then hug the trace.',
      'Pick Knife (K) and cut across the trace somewhere else; Patch (P) paints copper back over your cuts. Click any other track to study its return (on esp32s3, try a trace through the via field).',
      'Press Blind test: the trace resets and the field hides. Reroute it as you would in KiCad, press Reveal, then improve it with the field on. The scorecard compares the two loop areas.'],
    faked: FAKED,
    tiles: [
      { id: 'area', label: 'Loop area (proxy)', unit: 'mm²', digits: 1, sub: ' ' },
      { id: 'extra', label: 'Extra over uncut plane', unit: 'mm²', digits: 1, sub: ' ' },
      { id: 'offset', label: 'Return offset', unit: 'mm', digits: 2 },
      { id: 'len', label: 'Trace length', unit: 'mm', digits: 1 },
      { id: 'net', label: 'Studied net' },
      { id: 'solver', label: 'Solver', sub: ' ' },
      { id: 'blind', label: 'Blind · loop', unit: 'mm²', digits: 1, sub: ' ' },
      { id: 'withf', label: 'With field · loop', unit: 'mm²', digits: 1, sub: ' ' },
    ],
    controls: `
      <div class="rp-row"><button class="ax-btn rp-tool" data-tool="move" title="V">Move</button><button class="ax-btn rp-tool" data-tool="knife" title="K">Knife</button><button class="ax-btn rp-tool" data-tool="patch" title="P">Patch</button></div>
      <label>Frequency <span id="rp-fv">100 MHz</span></label><input type="range" id="rp-f" min="0" max="600" step="1" value="500">
      <label>Return <span><span id="rp-reg">inductive (hugs trace)</span> <small id="rp-bv" style="opacity:.7">β 1000</small></span></label>
      <div class="rp-row"><button class="ax-btn" id="rp-field">Field: on</button><button class="ax-btn" id="rp-blind">Blind test</button></div>
      <div class="rp-row"><button class="ax-btn" id="rp-clear">Clear cuts</button><button class="ax-btn" id="rp-reslot">Re-cut seed slot</button></div>`,
    hint: 'drag trace · click a track: study it · dbl-click: add vertex · right-click: delete vertex · K knife · P patch · V move · F field · right-drag/wheel: view',
    onBoard(page) {
      const s = page.state;
      s.tool = s.tool || 'move'; s.field = true; s.blind = null; s.ghost = null; s.blindVal = null;
      s.f = fOf(+document.getElementById('rp-f').value);
      buildPlane(page);
      applySeed(page, findSeed(page.board));
      seedSlot(s);
      s.dirtyTrace = s.dirtyFreq = true; s.refBuilt = false; s.m = null; s.refM = null;
      document.getElementById('rp-raster').textContent = `Raster: ${s.c} mm per cell, ${s.nx} × ${s.ny} cells; h = ${s.h} mm (stackup).`;
      document.getElementById('rp-plane').textContent = `Plane: ${s.planeName}, minus ${s.nAnti} antipads (drill/2 + 0.3 mm round every via and through-hole pad not on the plane net), minus your cuts. Seeded trace: the longest F.Cu chain of a signal net (${page.board.nets[s.net] ? page.board.nets[s.net].name : '?'}), with a 4 mm slot cut across its longest segment.`;
      syncUI(page);
      runSelfCheck(s);
    },
    onReset(page) { page.reload(); },
    frame(page) {
      const s = page.state;
      if (s.dirtyTrace || s.dirtyCut || s.dirtyFreq) rebuild(page);
      const t0 = performance.now();
      if (s.main.rel >= TOL) while (performance.now() - t0 < 7) { if (!s.main.step(8, TOL)) break; }
      if (s.main.rel < TOL) { const t1 = performance.now(); while (performance.now() - t1 < 5) { if (!s.ref.step(8, TOL)) break; } }
      else s.ref.step(6, TOL);
      if (s.main.jDirty) { s.main.current(); s.m = s.main.metrics(s.dist); s.lines = null; s.patch = s.main.ok ? loopPatch(s) : null; }
      if (s.ref.jDirty) { s.ref.current(); if (s.ref.rel < 1e-3) s.refM = s.ref.metrics(s.dist); }
      if (s.field && !s.lines && s.main.ok) s.lines = streamlines(page);
      readouts(page);
    },
    draw(page, ctx, view) {
      const s = page.state, b = page.board;
      view.board(ctx);
      LAB.draw.outline(ctx, view, b);
      paintRaster(page);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(s.off, s.x0, s.y0, s.nx * s.c, s.ny * s.c);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s.voidOff, s.x0, s.y0, s.nx * s.c, s.ny * s.c);
      ctx.imageSmoothingEnabled = true;
      // seed slot outline + knife cuts: thin dashed edge so cuts read as cuts
      // muted board copper on top
      const mA = s.field ? 0.3 : 0.6, mC = `rgba(154,160,168,${mA})`;
      LAB.draw.tracks(ctx, view, { tracks: s.muted }, { alpha: mA, color: () => '#9aa0a8' });
      if (s.hoverNet) { ctx.strokeStyle = 'rgba(242,201,76,0.85)'; ctx.lineWidth = view.px(1.5); ctx.lineCap = 'round';
        for (const t of b.tracks) if (t.layer === 'F.Cu' && t.net === s.hoverNet) { ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); } }
      LAB.draw.pads(ctx, view, b, { side: 'F', color: () => mC });
      ctx.save(); ctx.globalAlpha = 0.35; LAB.draw.footprints(ctx, view, b, { labels: view.scale > 14 }); ctx.restore();
      // loop patch: red band between trace and return, its area is the Σ|J|d number (end fans excluded)
      if (s.field && s.patch && !s.main.split) {
        const P = s.patch; ctx.beginPath(); ctx.moveTo(P.e1[0][0], P.e1[0][1]);
        for (let i = 1; i < P.e1.length; i++) ctx.lineTo(P.e1[i][0], P.e1[i][1]);
        for (let i = P.e2.length - 1; i >= 0; i--) ctx.lineTo(P.e2[i][0], P.e2[i][1]);
        ctx.closePath(); ctx.fillStyle = 'rgba(224,58,47,0.3)'; ctx.fill('nonzero');
        ctx.setLineDash([view.px(4), view.px(3)]); poly(ctx, P.cp, 'rgba(240,120,110,0.9)', view.px(1.2)); ctx.setLineDash([]);
      }
      // streamlines
      if (s.field && s.lines && !s.main.split) {
        // opacity and width follow local |J| on the legend's log scale, in 6 buckets
        const NB = 6, paths = [], heads = [];
        for (let q = 0; q < NB; q++) { paths.push(new Path2D()); heads.push([]); }
        const bk = m => Math.min(NB - 1, Math.floor(tOfJ(m) * NB));
        for (const L of s.lines) { let acc = 0; for (let i = 1; i < L.length; i++) { const q = bk(L[i][2] || L[i - 1][2]); paths[q].moveTo(L[i - 1][0], L[i - 1][1]); paths[q].lineTo(L[i][0], L[i][1]);
          acc += G.dist(L[i - 1][0], L[i - 1][1], L[i][0], L[i][1]); if (acc > 2.2) { acc = 0; heads[q].push([L[i - 1], L[i]]); } } }
        ctx.lineCap = 'round';
        for (let q = 0; q < NB; q++) { const u = q / (NB - 1), al = 0.06 + 0.8 * u * u;
          ctx.strokeStyle = `rgba(238,236,228,${al})`; ctx.lineWidth = view.px(0.6 + 1.0 * u); ctx.stroke(paths[q]);
          ctx.fillStyle = `rgba(238,236,228,${Math.min(1, al * 1.2)})`; for (const [a, b2] of heads[q]) arrow(ctx, view, a, b2); }
      }
      // ghost of the blind route
      if (s.ghost) { ctx.setLineDash([view.px(6), view.px(5)]); poly(ctx, s.ghost, 'rgba(228,225,216,0.7)', view.px(1.5)); ctx.setLineDash([]); }
      // the trace
      const col = '#f2c94c';
      poly(ctx, s.trace, '#0d0e0f', Math.max(s.w, view.px(5)));
      poly(ctx, s.trace, col, Math.max(s.w, view.px(3)));
      if (s.offLen > OFF_MAX) for (const run of s.offRuns) if (run.length > 1) poly(ctx, run, '#ff5a4a', Math.max(s.w, view.px(4)));
      for (let i = 0; i < s.trace.length; i++) { const q = s.trace[i], r = view.px(i === 0 || i === s.trace.length - 1 ? 5 : 4); ctx.fillStyle = '#0d0e0f'; ctx.strokeStyle = col; ctx.lineWidth = view.px(1.5); ctx.beginPath(); ctx.rect(q[0] - r, q[1] - r, 2 * r, 2 * r); ctx.fill(); ctx.stroke(); }
      // labels and legend in screen px
      view.screen(ctx);
      ctx.font = "11px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle'; ctx.fillStyle = '#e4e1d8';
      const a = view.toScreen(s.trace[0][0], s.trace[0][1]), z = view.toScreen(s.trace[s.trace.length - 1][0], s.trace[s.trace.length - 1][1]);
      label(ctx, 'A', a[0], a[1] + 16); label(ctx, 'B', z[0], z[1] - 16);
      if (s.slot) { const k = cellAt(s, (s.slot[0][0] + s.slot[1][0]) / 2, (s.slot[0][1] + s.slot[1][1]) / 2), e0 = s.slot[0][1] < s.slot[1][1] ? s.slot[0] : s.slot[1], e = view.toScreen(e0[0], e0[1]);
        if (k >= 0 && s.cut[k] && !s.touched) { ctx.textAlign = 'center'; ctx.fillStyle = '#e4e1d8'; label(ctx, 'slot in In1.Cu', e[0], e[1] - 14); } }
      if (s.main.split && s.blind !== 'routing') { ctx.fillStyle = '#e6c229'; ctx.textAlign = 'center'; ctx.fillText('plane split between the trace ends: the return has no path in In1.Cu', view.w / 2, 18); }
      if (s.field) legend(ctx, s);
      else { ctx.textAlign = 'left'; ctx.fillStyle = '#8a877e'; ctx.fillText(s.blind === 'routing' ? 'BLIND TEST · field hidden · route as you would, then press Reveal' : 'field off · In1.Cu plane in gray, voids black', 12, 18); }
      if (s.tool !== 'move' && page.mouse) {
        ctx.strokeStyle = s.tool === 'knife' ? '#e4e1d8' : '#7fa0ff'; ctx.lineWidth = 1; ctx.beginPath();
        ctx.arc(page.mouse.px, page.mouse.py, Math.max(3, Math.max(BRUSH, 0.75 * s.c) * view.scale), 0, Math.PI * 2); ctx.stroke();
      }
    },
    drag: {
      down(page, pt, ev) {
        const s = page.state; page.tip(null); s.touched = true;
        if (s.tool !== 'move') { s.drag = { kind: 'paint', last: pt }; paintSeg(s, pt.x, pt.y, pt.x, pt.y, s.tool === 'knife' ? 1 : 0); return true; }
        const v = hitVertex(page, pt);
        if (v >= 0 && ev.altKey) { delVertex(page, v); return true; }
        if (v >= 0) { s.drag = { kind: 'vertex', i: v }; return true; }
        const g = hitSegment(page, pt);
        if (g >= 0) { s.drag = { kind: 'seg', i: g, last: pt }; return true; }
        if (pickable(page, pt) >= 0) { s.drag = { kind: 'pick', at: pt }; return true; }   // click (no drag) picks the net
        return false;
      },
      move(page, pt) {
        const s = page.state, d = s.drag; if (!d) return;
        if (d.kind === 'pick') return;
        if (d.kind === 'paint') { paintSeg(s, d.last.x, d.last.y, pt.x, pt.y, s.tool === 'knife' ? 1 : 0); d.last = pt; return; }
        if (d.kind === 'vertex') { s.trace[d.i] = [pt.x, pt.y]; }
        else { const dx = pt.x - d.last.x, dy = pt.y - d.last.y; for (const i of [d.i, d.i + 1]) { s.trace[i][0] += dx; s.trace[i][1] += dy; } d.last = pt; }
        s.dirtyTrace = true;
      },
      up(page, pt) {
        const s = page.state, d = s.drag; s.drag = null;
        if (d && d.kind === 'pick' && Math.hypot(pt.px - d.at.px, pt.py - d.at.py) < 5) pickAt(page, d.at);
      },
    },
    hover(page, pt) {
      const s = page.state;
      s.hoverNet = 0;
      if (s.tool === 'move') {
        const onTrace = hitVertex(page, pt) >= 0 ? 'move' : hitSegment(page, pt) >= 0 ? 'grab' : null;
        const pj = onTrace ? -1 : pickable(page, pt);
        if (pj >= 0) { s.hoverNet = page.board.tracks[pj].net; page.canvas.style.cursor = 'pointer'; page.tip('click: study ' + (page.board.nets[s.hoverNet].name || 'net') + "'s return", pt.px, pt.py); return; }
        page.canvas.style.cursor = onTrace || 'default';
      }
      else page.canvas.style.cursor = 'crosshair';
      const k = cellAt(s, pt.x, pt.y);
      if (k >= 0 && s.field && s.blind !== 'routing' && s.inBoard[k]) page.tip(s.copper[k] && s.main.active[k] ? `|J| ${s.main.Jm[k].toPrecision(2)} A/mm · d ${s.dist[k].toFixed(2)} mm` : (s.cut[k] && s.base[k] ? 'your cut' : s.anti[k] ? 'antipad' : s.copper[k] ? 'island (no path)' : 'no plane copper'), pt.px, pt.py);
      else page.tip(null);
    },
  });

  function applySeed(page, seed) {
    const s = page.state, fcu = page.board.tracks.filter(t => t.layer === 'F.Cu');
    if (seed) { s.seed = seed; s.net = seed.net; s.w = seed.w; s.muted = fcu.filter(t => t.net !== seed.net).concat(seed.pieces.filter((q, i) => !seed.usedPieces.has(i))); }
    else { const p = page.board.pads; s.seed = { pts: [[p[0].x, p[0].y], [p[1].x, p[1].y]] }; s.net = 0; s.w = 0.25; s.muted = fcu; }
    s.trace = s.seed.pts.map(q => q.slice()); s.dirtyTrace = true; s.lines = null;
    page.set('net', page.board.nets[s.net] ? page.board.nets[s.net].name || '?' : '?');
  }
  /** F.Cu track of a non-ground net under the pointer that is not already the studied path, or -1 */
  function pickable(page, pt) {
    const b = page.board, i = LAB.hit.track(b, pt.x, pt.y, { layer: 'F.Cu', tol: undefined });
    const j = i >= 0 ? i : LAB.hit.track(b, pt.x, pt.y, { layer: 'F.Cu', tol: page.view.px(5) });
    if (j < 0) return -1;
    const t = b.tracks[j], n = b.nets[t.net], k = n && n.intent && n.intent.kind;
    if (!t.net || k === 'ground' || k === 'nc') return -1;
    return j;
  }
  function pickAt(page, pt) {
    const j = pickable(page, pt); if (j < 0) return false;
    const seed = findSeed(page.board, { net: page.board.tracks[j].net, at: [pt.x, pt.y] }); if (!seed) return false;
    applySeed(page, seed); page.state.touched = true; return true;
  }
  window.RP12 = { findSeed, pickAt };   // for scripted checks
  function cellAt(s, x, y) { const i = Math.floor((x - s.x0) / s.c), j = Math.floor((y - s.y0) / s.c); return i >= 0 && j >= 0 && i < s.nx && j < s.ny ? j * s.nx + i : -1; }
  function poly(ctx, p, col, w) { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0], p[i][1]); ctx.stroke(); }
  function arrow(ctx, view, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], m = Math.hypot(dx, dy) || 1, ux = dx / m, uy = dy / m, L = view.px(6), W = view.px(3);
    ctx.beginPath(); ctx.moveTo(b[0] + ux * L * 0.5, b[1] + uy * L * 0.5); ctx.lineTo(b[0] - ux * L * 0.5 - uy * W, b[1] - uy * L * 0.5 + ux * W); ctx.lineTo(b[0] - ux * L * 0.5 + uy * W, b[1] - uy * L * 0.5 - ux * W); ctx.closePath(); ctx.fill();
  }
  function label(ctx, t, x, y) { ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(13,14,15,0.75)'; const w = ctx.measureText(t).width + 8; ctx.fillRect(x - w / 2, y - 8, w, 16); ctx.fillStyle = '#e4e1d8'; ctx.fillText(t, x, y); }
  function legend(ctx, s) {
    const x = 14, y = 14, w = 240, h = 10;
    ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(x - 8, y - 6, w + 120, 96);
    ctx.fillStyle = 'rgba(224,58,47,0.45)'; ctx.fillRect(x, y + 60, 18, 10);
    ctx.strokeStyle = 'rgba(240,120,110,0.9)'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x, y + 80); ctx.lineTo(x + 18, y + 80); ctx.stroke(); ctx.setLineDash([]);
    ctx.textAlign = 'left'; ctx.fillStyle = '#e4e1d8'; ctx.font = "11px 'Roboto Mono', monospace";
    ctx.fillText('red patch = loop opened between trace and return', x + 26, y + 65);
    ctx.fillText('dashed = return centroid path', x + 26, y + 81);
    ctx.textAlign = 'left'; ctx.fillStyle = '#e4e1d8'; ctx.font = "11px 'Roboto Mono', monospace";
    ctx.fillText('return |J|, A/mm per 1 A (log)', x, y + 4);
    for (let i = 0; i < w; i++) { const li = Math.round(i / (w - 1) * 255) * 3; ctx.fillStyle = `rgb(${LUT[li]},${LUT[li + 1]},${LUT[li + 2]})`; ctx.fillRect(x + i, y + 14, 1, h); }
    ctx.strokeStyle = '#3a3c3f'; ctx.strokeRect(x - 0.5, y + 13.5, w + 1, h + 1);
    ctx.fillStyle = '#8a877e'; ctx.font = "10px 'Roboto Mono', monospace";
    for (const v of [J_LO, 0.03, 0.1, 0.3, 1, J_HI]) { const t = tOfJ(v); ctx.textAlign = v === J_LO ? 'left' : v === J_HI ? 'right' : 'center'; ctx.fillText(String(v), x + t * w, y + 34); }
    ctx.textAlign = 'left'; ctx.fillStyle = '#e4e1d8'; ctx.fillText(`${s.c} mm/cell · ${fTxt(s.f)} · black = no copper`, x, y + 50);
  }
  function delVertex(page, i) {
    const s = page.state; if (s.trace.length <= 2) return; s.trace.splice(i, 1); s.dirtyTrace = true;
  }
  function runSelfCheck(s) {
    if (RP._self) return showSelf(RP._self);
    setTimeout(() => { RP._self = RP.selfCheck(s.h, 0.2); showSelf(RP._self); }, 50);
  }
  function showSelf(r) {
    const el = document.getElementById('rp-self'); if (!el) return;
    el.innerHTML = `<b>Self-check (computed at load, h = ${r.h} mm, β = ${RP.BETA_MAX}, 0.2 mm cells).</b> (a) Uncut strip ${r.A.W} × ${r.A.L} mm, trace on the centreline, current fed across the end edges: J ∝ σ, so by hand the mean offset is [W²/4 + βh² ln(1 + (W/2h)²)] / [W + 2βh atan(W/2h)] = <b>${r.A.continuous.toFixed(3)} mm</b> (continuous), ${r.A.discrete.toFixed(3)} mm summed over the cell rows; the solver gives <b>${r.A.solver.toFixed(3)} mm</b> (middle third, ${r.A.iters} CG iterations). (b) The spec's case, uncut 25.4 mm square plane at 100 MHz, straight 20 mm trace: mean return offset <b>${r.B.offset.toFixed(2)} mm</b> (${(r.B.offset / r.h).toFixed(1)} h; of order h, inflated by the σ = 1 background spread and the end fans), loop area ${r.B.area.toFixed(1)} mm².`;
  }

  // ---------- UI wiring ----------
  function syncUI(page) {
    const s = page.state;
    document.querySelectorAll('.rp-tool').forEach(b => b.classList.toggle('rp-on', b.dataset.tool === s.tool));
    document.getElementById('rp-field').textContent = 'Field: ' + (s.field ? 'on' : 'off');
    document.getElementById('rp-blind').textContent = s.blind === 'routing' ? 'Reveal' : 'Blind test';
    document.getElementById('rp-blind').classList.toggle('rp-on', s.blind === 'routing');
    document.getElementById('rp-fv').textContent = fTxt(s.f);
    const bt = RP.beta(s.f); document.getElementById('rp-bv').textContent = 'β ' + (bt >= RP.BETA_MAX ? RP.BETA_MAX + ' cap' : bt === 0 ? '0' : bt >= 10 ? bt.toFixed(0) : bt.toFixed(2));
    document.getElementById('rp-reg').textContent = bt < 1 ? 'resistive (spreads)' : bt < 100 ? 'mixed' : 'inductive (hugs trace)';
  }
  const setTool = t => { page.state.tool = t; syncUI(page); };
  document.querySelectorAll('.rp-tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
  const toggleField = () => { const s = page.state; if (s.blind === 'routing') return; s.field = !s.field; s.lines = null; syncUI(page); };
  document.getElementById('rp-field').addEventListener('click', toggleField);
  document.getElementById('rp-f').addEventListener('input', e => { const s = page.state; s.f = fOf(+e.target.value); s.dirtyFreq = true; syncUI(page); });
  document.getElementById('rp-clear').addEventListener('click', () => { const s = page.state; s.cut.fill(0); s.dirtyCut = true; });
  document.getElementById('rp-reslot').addEventListener('click', () => { const s = page.state; paintSeg(s, s.slot[0][0], s.slot[0][1], s.slot[1][0], s.slot[1][1], 1); });
  document.getElementById('rp-blind').addEventListener('click', () => {
    const s = page.state;
    if (s.blind !== 'routing') {
      s.blind = 'routing'; s.field = false; s.ghost = null; s.blindVal = null;
      s.trace = s.seed.pts.map(q => q.slice()); s.dirtyTrace = true; s.tool = 'move';
    } else {
      s.blind = 'revealed'; s.field = true; s.ghost = s.trace.map(q => q.slice()); s.ghostPending = true; s.blindVal = null; s.lines = null;
    }
    syncUI(page);
  });
  page.canvas.addEventListener('pointerleave', () => page.tip(null));
  page.canvas.addEventListener('dblclick', e => {
    const s = page.state; if (s.tool !== 'move') return;
    const r = page.canvas.getBoundingClientRect(), [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    if (hitVertex(page, { x, y }) >= 0) return;
    const g = hitSegment(page, { x, y }); if (g < 0) return;
    const a = s.trace[g], b = s.trace[g + 1], q = G.pointSeg(x, y, a[0], a[1], b[0], b[1]);
    s.trace.splice(g + 1, 0, [q.x, q.y]); s.dirtyTrace = true;
  });
  page.canvas.addEventListener('contextmenu', e => {
    const s = page.state; if (s.tool !== 'move') return;
    const r = page.canvas.getBoundingClientRect(), [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    const v = hitVertex(page, { x, y }); if (v >= 0) delVertex(page, v);
  });
  window.addEventListener('keydown', e => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
    const k = e.key.toLowerCase();
    if (k === 'f') toggleField(); else if (k === 'k') setTool('knife'); else if (k === 'p') setTool('patch'); else if (k === 'v' || k === 'escape') setTool('move');
  });
})();
