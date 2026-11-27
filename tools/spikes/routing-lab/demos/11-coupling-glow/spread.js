// Spread for demo 11: every free vertex on the layer descends the coupling proxy under a clearance barrier and tension.
(function () {
  'use strict';
  const C = window.C11 = window.C11 || {};
  const G = LAB.geom;
  const R_C = 1.5;       // coupling repulsion radius, mm
  const CAP = 0.02;      // step cap, mm per frame
  const F_REF = 0.25;    // force at which the step reaches the cap
  const F_REST = 0.03;   // below this a vertex stays put
  const K_BAR = 40;      // clearance barrier stiffness, 1/mm
  const T_TEN = 0.4;     // tension, 1/mm

  /** −dk/dD for k = 1/(1+(D/h)²) */
  C.dk = (D, h) => { const u = D / h, q = 1 + u * u; return 2 * D / (h * h) / (q * q); };

  function nearestOnSeg(px, py, s) {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((px - s.x1) * dx + (py - s.y1) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    return [s.x1 + t * dx, s.y1 + t * dy];
  }

  /** static obstacles (pads and vias on the layer) in a LAB.geom.Grid */
  function obstacles(board, layer) {
    const g = new G.Grid(1.0), list = [];
    board.pads.forEach(p => { if (p.layers.includes(layer)) { const r = Math.max(p.w, p.h) / 2 + 0.05; g.insert(list.length, p.x, p.y, r); list.push({ pad: p, net: p.net, r }); } });
    board.vias.forEach(v => { g.insert(list.length, v.x, v.y, v.d / 2); list.push({ via: v, net: v.net, r: v.d / 2 }); });
    return { g, list };
  }
  /** edge gap from point (with half width hw) to an obstacle, and push direction */
  function obsGap(px, py, hw, o) {
    if (o.via) { const d = Math.hypot(px - o.via.x, py - o.via.y); return [d - o.via.d / 2 - hw, (px - o.via.x) / (d || 1), (py - o.via.y) / (d || 1)]; }
    const p = o.pad; const d = Math.hypot(px - p.x, py - p.y);
    let e;
    if (p.poly.length) { e = G.distPointPolyEdge(px, py, p.poly); if (G.pointInPoly(px, py, p.poly)) e = -e; }
    else e = d - Math.max(p.w, p.h) / 2;
    return [e - hw, (px - p.x) / (d || 1), (py - p.y) / (d || 1)];
  }
  /** min edge gap of segment t (net n) to other-net copper */
  function segGap(t, n, grid, segs, obs) {
    let gmin = Infinity;
    const mx = (t.x1 + t.x2) / 2, my = (t.y1 + t.y2) / 2, r = Math.hypot(t.x2 - t.x1, t.y2 - t.y1) / 2 + 0.8;
    grid.each(mx, my, r, id => {
      const o = segs[id]; if (o.net === n || o === t) return;
      const d = G.segSeg(t.x1, t.y1, t.x2, t.y2, o.x1, o.y1, o.x2, o.y2) - t.w / 2 - o.w / 2; if (d < gmin) gmin = d;
    });
    for (const id of obs.g.query(mx, my, r)) {
      const o = obs.list[id]; if (o.net === n) continue;
      let d;
      if (o.via) d = G.distPointSeg(o.via.x, o.via.y, t.x1, t.y1, t.x2, t.y2) - o.via.d / 2 - t.w / 2;
      else {
        const p = o.pad;
        if (p.poly.length) {
          if (G.pointInPoly(t.x1, t.y1, p.poly) || G.pointInPoly(t.x2, t.y2, p.poly)) d = -t.w / 2;
          else { d = Infinity; const q = p.poly; for (let i = 0, j = q.length - 1; i < q.length; j = i++) d = Math.min(d, G.segSeg(t.x1, t.y1, t.x2, t.y2, q[j][0], q[j][1], q[i][0], q[i][1])); d -= t.w / 2; }
        } else d = G.distPointSeg(p.x, p.y, t.x1, t.y1, t.x2, t.y2) - Math.max(p.w, p.h) / 2 - t.w / 2;
      }
      if (d < gmin) gmin = d;
    }
    return gmin;
  }

  /**
   * One spread frame. ctx = {board, layer, g (graph), h, rule, wt(net), movable(net)}. Mutates vertex positions.
   * Returns {maxStep, moved, rejected}.
   */
  C.spreadStep = function (ctx, state) {
    const { board, layer, g, h, rule, wt, movable } = ctx;
    if (!state.obs || state.obsLayer !== layer || state.obsBoard !== board) { state.obs = obstacles(board, layer); state.obsLayer = layer; state.obsBoard = board; state.scale = new Map(); state.last = new Map(); }
    const segs = board.tracks.filter(t => t.layer === layer), bb = board.bbox;
    const grid = new C.SegGrid(segs, bb, 1.0), obs = state.obs, floor = rule - 0.001, barrier = rule + 0.05;
    let maxStep = 0, moved = 0, rejected = 0;
    g.verts.forEach((v, vi) => {
      if (v.pinned || !movable(v.net) || !v.segs.length) return;
      let fx = 0, fy = 0;
      const hw = Math.max(...v.segs.map(s => s.t.w)) / 2;
      // evaluation points: the vertex (weight 1) and the midpoints of its segments (weight 1/2: split with the other end)
      const pts = [[v.x, v.y, 1]];
      for (const s of v.segs) pts.push([(s.t.x1 + s.t.x2) / 2, (s.t.y1 + s.t.y2) / 2, 0.5]);
      for (const [px, py, wgt] of pts) {
        grid.each(px, py, R_C + 0.5, id => {
          const o = segs[id]; if (o.net === v.net) return;
          const [qx, qy] = nearestOnSeg(px, py, o), D = Math.hypot(px - qx, py - qy);
          if (D > R_C || D < 1e-6) return;
          const ux = (px - qx) / D, uy = (py - qy) / D;
          const w = wt(o.net); if (w) { const m = wgt * w * C.dk(D, h); fx += m * ux; fy += m * uy; }
          const gap = D - hw - o.w / 2; if (gap < barrier) { const m = wgt * K_BAR * (barrier - gap); fx += m * ux; fy += m * uy; }
        });
        for (const id of obs.g.query(px, py, 1.0)) {
          const o = obs.list[id]; if (o.net === v.net) continue;
          const [gap, ux, uy] = obsGap(px, py, hw, o);
          if (gap < barrier) { const m = wgt * K_BAR * (barrier - gap); fx += m * ux; fy += m * uy; }
        }
      }
      // tension toward the midpoint of the two neighbors along the net
      if (v.segs.length === 2) {
        const nb = v.segs.map(s => s.a === vi ? g.verts[s.b] : g.verts[s.a]);
        fx += T_TEN * ((nb[0].x + nb[1].x) / 2 - v.x); fy += T_TEN * ((nb[0].y + nb[1].y) / 2 - v.y);
      }
      const F = Math.hypot(fx, fy); if (F < F_REST) return;
      let sc = state.scale.get(vi); if (sc == null) sc = 1;
      const last = state.last.get(vi), ux0 = fx / F, uy0 = fy / F, dot = last ? last[0] * ux0 + last[1] * uy0 : 1;
      if (dot < 0) sc *= 0.5;                       // direction reversed: damp this vertex
      const step = CAP * Math.min(1, F / F_REF) * sc, dx = ux0 * step, dy = uy0 * step;
      if (step < 0.0005) { state.scale.set(vi, sc); return; }   // at rest
      const before = v.segs.map(s => segGap(s.t, v.net, grid, segs, obs));
      const ox = v.x, oy = v.y; v.x += dx; v.y += dy; C.syncVert(g, vi);
      let ok = true;
      v.segs.forEach((s, i) => { const a = segGap(s.t, v.net, grid, segs, obs); if (a < Math.min(floor, before[i] - 1e-6)) ok = false; });
      if (!ok) { v.x = ox; v.y = oy; C.syncVert(g, vi); state.scale.set(vi, Math.max(0.05, sc / 2)); rejected++; return; }
      state.scale.set(vi, dot > 0.5 ? Math.min(1, sc * 1.1) : sc); state.last.set(vi, [ux0, uy0]);
      moved++; if (step > maxStep) maxStep = step;
    });
    return { maxStep, moved, rejected };
  };
})();
