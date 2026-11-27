/* bodies-core.js: stream A shared solver. Copy this file into your demo folder; edit your copy freely.
 *
 * Parts are rigid convex bodies (courtyard hulls). Traces are particle chains built from the board's real tracks.
 * Solver is quasi-static projection (no velocities): each step relaxes constraints, so nothing coasts or explodes.
 * Units mm. Works as a classic script (window.BodiesCore) and under node (module.exports).
 *
 *   var W = BodiesCore.build(board, {spacing: 0.4});
 *   BodiesCore.step(W);                 // one frame of relaxation (W.iters iterations)
 *   var m = BodiesCore.measure(W);      // independent clearance measurement {clr, at:[x,y], kind, court}
 *   BodiesCore.lastMove(W);             // largest displacement in the last step, mm: stop stepping when it is under ~2e-4 and nothing is driven
 *   BodiesCore.settle(W);               // after build: relax until still, then set W.floor (the clearance to roll back on) and W.rest
 *   var s = BodiesCore.snapshot(W);  BodiesCore.restore(W, s);   // for measure-then-roll-back
 *
 * World: W.parts[{ref,x,y,th,x0,y0,hull,w,pinned,side,pads}], W.pads[{part,net,lx,ly,poly,mask,x,y,wp}],
 *        W.P[{x,y,r,w,net,layer,kind,alive,...}]  kind: 't' trace, 'anchor' (rides a pad), 'via', 'junction'
 *        W.chains[{net,layer,r,idx:[particle index...],mode:'band'|'rope',rest}], W.wall{x0,y0,x1,y1}
 *        W.rule (board clearance), W.c (clearance the solver holds = min(rule, clearance measured at load)), W.edge
 */
(function (root) {
  'use strict';
  var BC = {};

  function hull(pts) {
    var p = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }), n = p.length, h = [], i, k = 0;
    function cr(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    for (i = 0; i < n; i++) { while (k >= 2 && cr(h[k - 2], h[k - 1], p[i]) <= 0) k--; h[k++] = p[i]; }
    for (i = n - 2, n = k + 1; i >= 0; i--) { while (k >= n && cr(h[k - 2], h[k - 1], p[i]) <= 0) k--; h[k++] = p[i]; }
    h.length = k - 1; return h;
  }
  BC.hull = hull;

  // closest point on segment a-b to p: returns t in [0,1]
  function segT(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return 0;
    var t = ((px - ax) * dx + (py - ay) * dy) / l2;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }
  function segSegDist(a, b, c, d) { // min distance between segments a-b and c-d, with midpoint of the closest pair
    function orient(p, q, r) { return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); }
    var o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
    if (((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0)) && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return { d: 0, x: (a[0] + b[0] + c[0] + d[0]) / 4, y: (a[1] + b[1] + c[1] + d[1]) / 4 };
    var best = { d: Infinity, x: 0, y: 0 };
    function pt(p, s0, s1) {
      var t = segT(p[0], p[1], s0[0], s0[1], s1[0], s1[1]), qx = s0[0] + (s1[0] - s0[0]) * t, qy = s0[1] + (s1[1] - s0[1]) * t;
      var dd = Math.hypot(p[0] - qx, p[1] - qy);
      if (dd < best.d) best = { d: dd, x: (p[0] + qx) / 2, y: (p[1] + qy) / 2 };
    }
    pt(a, c, d); pt(b, c, d); pt(c, a, b); pt(d, a, b);
    return best;
  }
  BC.segSegDist = segSegDist;
  function inPoly(x, y, poly) {
    var c = false, n = poly.length, i, j;
    for (i = 0, j = n - 1; i < n; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  // signed distance from point to polygon (negative inside) and nearest boundary point
  function polyDist(x, y, poly) {
    var best = Infinity, qx = 0, qy = 0, n = poly.length, i, j;
    for (i = 0, j = n - 1; i < n; j = i++) {
      var a = poly[j], b = poly[i], t = segT(x, y, a[0], a[1], b[0], b[1]);
      var cx = a[0] + (b[0] - a[0]) * t, cy = a[1] + (b[1] - a[1]) * t, d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < best) { best = d; qx = cx; qy = cy; }
    }
    best = Math.sqrt(best);
    return { d: inPoly(x, y, poly) ? -best : best, qx: qx, qy: qy };
  }
  BC.polyDist = polyDist; BC.inPoly = inPoly;

  function layerMask(board, names) {
    var m = 0;
    names.forEach(function (n) { var i = board.layers.indexOf(n); if (i >= 0) m |= 1 << i; if (n === '*.Cu') m = (1 << board.layers.length) - 1; });
    return m;
  }

  BC.build = function (board, o) {
    o = o || {};
    var s = o.spacing || 0.4, bb = board.bbox;
    var W = {
      board: board, parts: [], pads: [], P: [], chains: [], spacing: s, rule: board.rules.clearance, c: board.rules.clearance,
      skin: o.skin == null ? 0.002 : o.skin, edge: 0.3, iters: o.iters || 6, tension: o.tension == null ? 0.35 : o.tension,
      wall: { x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] }, wall0: { x0: bb[0], y0: bb[1], x1: bb[2], y1: bb[3] },
      pinRe: o.pinRe || /^(J|H|MH|TP|SW)\d/, slack: {}, contacts: [], keepContacts: !!o.keepContacts,
      partYield: o.partYield || 0, cleanup: o.cleanup == null ? 3 : o.cleanup, stick: o.stick == null ? 0.0015 : o.stick, cap: 0.1, maxPull: 0.012, slackHash: 0.2, // per-iteration limits: contact push and tension pull. Keep (iters * maxPull) under slackHash, the hash is built once per step
       padSkin: o.padSkin == null ? 0.002 : o.padSkin, exempt: {}, exemptList: []
    };
    var allMask = (1 << board.layers.length) - 1;
    board.footprints.forEach(function (fp) {
      var cy = fp.courtyard && fp.courtyard.length >= 3 ? fp.courtyard : [[fp.bbox[0], fp.bbox[1]], [fp.bbox[2], fp.bbox[1]], [fp.bbox[2], fp.bbox[3]], [fp.bbox[0], fp.bbox[3]]];
      var h = hull(cy).map(function (p) { return [p[0] - fp.x, p[1] - fp.y]; }), rad = 0;
      h.forEach(function (p) { rad = Math.max(rad, Math.hypot(p[0], p[1])); });
      var pinned = W.pinRe.test(fp.ref);
      W.parts.push({ ref: fp.ref, value: fp.value, x: fp.x, y: fp.y, th: 0, x0: fp.x, y0: fp.y, hull: h, rad: rad, w: pinned ? 0 : 1, pinned: pinned, side: fp.side, pads: [], wh: null, load: 0 });
    });
    board.pads.forEach(function (pd, i) {
      var part = W.parts[pd.fp], rad = 0;
      var poly = pd.poly.map(function (q) { rad = Math.max(rad, Math.hypot(q[0] - pd.x, q[1] - pd.y)); return [q[0] - part.x, q[1] - part.y]; });
      W.pads.push({ part: pd.fp, net: pd.net, num: pd.num, lx: pd.x - part.x, ly: pd.y - part.y, poly: poly, rad: rad, mask: layerMask(board, pd.layers), x: pd.x, y: pd.y, wp: pd.poly.map(function (q) { return [q[0], q[1]]; }) });
      part.pads.push(i);
    });

    // ---- chains from real tracks ----
    var nodes = {}, nodeList = [];
    function node(layer, x, y) {
      var k = layer + ':' + x.toFixed(3) + ',' + y.toFixed(3);
      if (!nodes[k]) { nodes[k] = { layer: layer, x: x, y: y, tr: [], pi: -1, brk: false }; nodeList.push(nodes[k]); }
      return nodes[k];
    }
    var tracks = board.tracks.map(function (t) {
      var li = board.layers.indexOf(t.layer), a = node(li, t.x1, t.y1), b = node(li, t.x2, t.y2), tr = { a: a, b: b, net: t.net, w: t.w, layer: li, used: false };
      a.tr.push(tr); b.tr.push(tr); return tr;
    });
    function addP(x, y, r, w, net, layer, kind) { W.P.push({ id: W.P.length, x: x, y: y, r: r, w: w, net: net, layer: layer, kind: kind, alive: true, pad: -1, lx: 0, ly: 0, nb: [], load: 0, x0: x, y0: y }); return W.P.length - 1; }
    var viaP = board.vias.map(function (v) { return addP(v.x, v.y, v.d / 2, 0.5, v.net, -1, 'via'); }); // vias are heavier than trace particles; a via joining two chains slides under their tension
    nodeList.forEach(function (n) {
      var net = n.tr[0].net, i, r = n.tr[0].w / 2;
      for (i = 0; i < board.vias.length; i++) { var v = board.vias[i]; if (v.net === net && Math.hypot(v.x - n.x, v.y - n.y) < v.d / 2) { n.pi = viaP[i]; n.brk = true; return; } }
      for (i = 0; i < W.pads.length; i++) {
        var pd = W.pads[i];
        if (pd.net === net && (pd.mask >> n.layer & 1) && Math.hypot(pd.x - n.x, pd.y - n.y) < pd.rad + 0.01 && inPoly(n.x, n.y, pd.wp)) {
          n.pi = addP(n.x, n.y, r, 0, net, n.layer, 'anchor'); var p = W.P[n.pi], part = W.parts[pd.part];
          p.pad = i; p.part = pd.part; p.lx = n.x - part.x; p.ly = n.y - part.y; n.brk = true; return;
        }
      }
      if (n.tr.length !== 2 || n.tr[0].w !== n.tr[1].w) { n.pi = addP(n.x, n.y, r, 1, net, n.layer, 'junction'); n.brk = true; }
    });
    function walk(n0, tr0) {
      var idx = [n0.pi], n = n0, tr = tr0, len = 0;
      for (;;) {
        tr.used = true;
        var m = tr.a === n ? tr.b : tr.a, L = Math.hypot(m.x - n.x, m.y - n.y), k = Math.max(1, Math.round(L / s)), j;
        for (j = 1; j < k; j++) idx.push(addP(n.x + (m.x - n.x) * j / k, n.y + (m.y - n.y) * j / k, tr.w / 2, 1, tr.net, tr.layer, 't'));
        len += L;
        if (m.brk) { idx.push(m.pi); break; }
        if (m === n0) { idx.push(n0.pi); break; }
        if (m.pi < 0) m.pi = addP(m.x, m.y, tr.w / 2, 1, tr.net, tr.layer, 't');
        idx.push(m.pi);
        var nx = m.tr[0] === tr ? m.tr[1] : m.tr[0];
        if (!nx || nx.used) break;
        n = m; tr = nx;
      }
      W.chains.push({ net: tr0.net, layer: tr0.layer, r: tr0.w / 2, idx: idx, mode: 'band', len0: len, rest: s });
    }
    nodeList.forEach(function (n) { if (n.brk) n.tr.forEach(function (tr) { if (!tr.used) walk(n, tr); }); });
    tracks.forEach(function (tr) { if (!tr.used) { if (tr.a.pi < 0) { tr.a.pi = addP(tr.a.x, tr.a.y, tr.w / 2, 1, tr.net, tr.layer, 'junction'); tr.a.brk = true; } walk(tr.a, tr); } });
    W.allMask = allMask;

    // clearance the board really has at load; the solver holds min(rule, that)
    BC.linkNeighbors(W);
    // net pairs that already violate the rule in the shipped board are exempt from collision and from measurement
    var m0 = BC.measure(W), guard = 0;
    while (m0.clr < W.rule - 0.011 && m0.a && guard++ < 60) {
      var ek = Math.min(m0.a.net, m0.b.net) + ',' + Math.max(m0.a.net, m0.b.net);
      W.exempt[ek] = true; W.exemptList.push({ a: m0.a.net, b: m0.b.net, clr: m0.clr, at: m0.at });
      m0 = BC.measure(W);
    }
    W.clr0 = m0.clr; W.c = Math.min(W.rule, m0.clr);
    // courtyards that already overlap at load keep that overlap as allowed slack
    var i, j;
    for (i = 0; i < W.parts.length; i++) for (j = i + 1; j < W.parts.length; j++) { var ov = BC.partOverlap(W.parts[i], W.parts[j]); if (ov && ov.depth > 0) W.slack[i + ',' + j] = ov.depth; }
    // edge clearance the board really has
    var e = 0.3;
    W.P.forEach(function (p) { e = Math.min(e, p.x - p.r - W.wall.x0, W.wall.x1 - p.x - p.r, p.y - p.r - W.wall.y0, W.wall.y1 - p.y - p.r); });
    W.edge = Math.max(0, e);
    W.len0 = BC.totalLength(W); W.floor = W.c - 0.002; W.rest = W.c;
    return W;
  };

  BC.linkNeighbors = function (W) { // per-particle list of chain neighbors (for band tension on vias and junctions)
    W.P.forEach(function (p) { p.nb.length = 0; });
    W.chains.forEach(function (c) { for (var k = 0; k + 1 < c.idx.length; k++) { W.P[c.idx[k]].nb.push(c.idx[k + 1]); W.P[c.idx[k + 1]].nb.push(c.idx[k]); } });
  };

  BC.worldHull = function (part) {
    var c = Math.cos(part.th), s = Math.sin(part.th);
    return part.hull.map(function (p) { return [part.x + p[0] * c - p[1] * s, part.y + p[0] * s + p[1] * c]; });
  };
  BC.updatePads = function (W) {
    for (var i = 0; i < W.parts.length; i++) {
      var part = W.parts[i], c = Math.cos(part.th), s = Math.sin(part.th);
      part.wh = BC.worldHull(part);
      for (var k = 0; k < part.pads.length; k++) {
        var pd = W.pads[part.pads[k]];
        pd.x = part.x + pd.lx * c - pd.ly * s; pd.y = part.y + pd.lx * s + pd.ly * c;
        for (var q = 0; q < pd.poly.length; q++) { pd.wp[q][0] = part.x + pd.poly[q][0] * c - pd.poly[q][1] * s; pd.wp[q][1] = part.y + pd.poly[q][0] * s + pd.poly[q][1] * c; }
      }
    }
  };

  // SAT between two parts' world hulls. Returns {depth, nx, ny} with n pointing from a to b; depth<0 means separated by -depth.
  BC.partOverlap = function (a, b) {
    if (a.side !== b.side) return null;
    if (Math.hypot(a.x - b.x, a.y - b.y) > a.rad + b.rad + 0.5) return null;
    var A = a.wh || BC.worldHull(a), B = b.wh || BC.worldHull(b), best = Infinity, bx = 0, by = 0, polys = [A, B], pi, i;
    for (pi = 0; pi < 2; pi++) {
      var Pp = polys[pi];
      for (i = 0; i < Pp.length; i++) {
        var p = Pp[i], q = Pp[(i + 1) % Pp.length], nx = q[1] - p[1], ny = p[0] - q[0], l = Math.hypot(nx, ny);
        if (l < 1e-9) continue; nx /= l; ny /= l;
        var a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity, k, d;
        for (k = 0; k < A.length; k++) { d = A[k][0] * nx + A[k][1] * ny; if (d < a0) a0 = d; if (d > a1) a1 = d; }
        for (k = 0; k < B.length; k++) { d = B[k][0] * nx + B[k][1] * ny; if (d < b0) b0 = d; if (d > b1) b1 = d; }
        var o1 = a1 - b0, o2 = b1 - a0, ov = Math.min(o1, o2);
        if (ov < best) { best = ov; if (o1 < o2) { bx = nx; by = ny; } else { bx = -nx; by = -ny; } }
      }
    }
    return { depth: best, nx: bx, ny: by };
  };

  // ---- spatial hash of segments and pads, rebuilt once per step ----
  var CELL = 1.0;
  function key(cx, cy) { return cx * 8192 + cy; }
  function buildHash(W) {
    var H = new Map(), segs = [];
    function put(x0, y0, x1, y1, item, pad) {
      var cx0 = Math.floor((Math.min(x0, x1) - pad) / CELL), cx1 = Math.floor((Math.max(x0, x1) + pad) / CELL), cy0 = Math.floor((Math.min(y0, y1) - pad) / CELL), cy1 = Math.floor((Math.max(y0, y1) + pad) / CELL), cx, cy;
      for (cx = cx0; cx <= cx1; cx++) for (cy = cy0; cy <= cy1; cy++) { var k = key(cx, cy), a = H.get(k); if (!a) H.set(k, a = []); a.push(item); }
    }
    W.chains.forEach(function (c) {
      for (var k = 0; k + 1 < c.idx.length; k++) { var a = W.P[c.idx[k]], b = W.P[c.idx[k + 1]], sg = { a: a, b: b, net: c.net, layer: c.layer, r: c.r, pad: null }; segs.push(sg); put(a.x, a.y, b.x, b.y, sg, c.r + W.c + W.slackHash); }
    });
    W.P.forEach(function (p) { if (p.alive && p.kind === 'via') { var sg = { a: p, b: p, net: p.net, layer: -1, r: p.r, pad: null }; segs.push(sg); put(p.x, p.y, p.x, p.y, sg, p.r + W.c + W.slackHash); } });
    W.pads.forEach(function (pd) { put(pd.x, pd.y, pd.x, pd.y, { pad: pd }, pd.rad + W.c + W.slackHash); });
    W.hash = H; W.segs = segs;
  }

  function contact(W, kind, a, b, x, y, pen) { if (W.keepContacts) W.contacts.push({ kind: kind, a: a, b: b, x: x, y: y, pen: pen }); }

  BC.step = function (W, o) {
    o = o || {};
    var it, i, k, P = W.P, need, d, nx, ny, pen, lam;
    BC.updatePads(W);
    BC.resample(W);
    buildHash(W);
    for (i = 0; i < P.length; i++) { P[i].load = 0; P[i].sx = P[i].x; P[i].sy = P[i].y; }
    for (i = 0; i < W.parts.length; i++) W.parts[i].load = 0;
    var total = W.iters + W.cleanup; // the last `cleanup` passes are contacts only, so tension cannot leave a residual violation
    for (it = 0; it < total; it++) {
      var last = it === total - 1, tens = it < W.iters;
      if (last) W.contacts.length = 0;
      if (tens && o.pre) o.pre(W, it);
      BC.updatePads(W);
      // anchors ride their pads
      for (i = 0; i < P.length; i++) { var p = P[i]; if (p.kind === 'anchor' && p.alive) { var pt = W.parts[p.part], c = Math.cos(pt.th), s = Math.sin(pt.th); p.x = pt.x + p.lx * c - p.ly * s; p.y = pt.y + p.lx * s + p.ly * c; } }
      // band tension: move toward the mean of chain neighbors. rope: hold segment rest length.
      for (i = 0; i < P.length; i++) {
        p = P[i]; if (!tens) break; if (!p.alive || p.w === 0 || p.nb.length < 2 || p.rope) continue; // set p.rope = true on particles of rope chains (BC.setMode)
        var mx = 0, my = 0; for (k = 0; k < p.nb.length; k++) { mx += P[p.nb[k]].x; my += P[p.nb[k]].y; }
        mx = (mx / p.nb.length - p.x) * W.tension; my = (my / p.nb.length - p.y) * W.tension; var ml = Math.hypot(mx, my); if (ml > W.maxPull) { mx *= W.maxPull / ml; my *= W.maxPull / ml; }
        p.x += mx; p.y += my;
      }
      for (i = 0; i < W.chains.length; i++) {
        var ch = W.chains[i]; if (ch.mode !== 'rope' || !tens) continue;
        for (k = 0; k + 1 < ch.idx.length; k++) {
          var a = P[ch.idx[k]], b = P[ch.idx[k + 1]], dx = b.x - a.x, dy = b.y - a.y; d = Math.hypot(dx, dy) || 1e-9;
          var ws = a.w + b.w; if (!ws) continue; lam = (d - ch.rest) / d / ws;
          a.x += dx * lam * a.w; a.y += dy * lam * a.w; b.x -= dx * lam * b.w; b.y -= dy * lam * b.w;
        }
      }
      // particle against segments and pads of other nets
      for (i = 0; i < P.length; i++) {
        p = P[i]; if (!p.alive) continue;
        var cxa = Math.floor((p.x - p.r) / CELL), cxb = Math.floor((p.x + p.r) / CELL), cya = Math.floor((p.y - p.r) / CELL), cyb = Math.floor((p.y + p.r) / CELL), cxi, cyi;
        for (cxi = cxa; cxi <= cxb; cxi++) for (cyi = cya; cyi <= cyb; cyi++) {
        var cell = W.hash.get(key(cxi, cyi)); if (!cell) continue;
        for (k = 0; k < cell.length; k++) {
          var sg = cell[k];
          if (sg.pad) {
            var pd = sg.pad; if (pd.net === p.net && p.net !== 0) continue; if (W.exempt[(pd.net < p.net ? pd.net + ',' + p.net : p.net + ',' + pd.net)]) continue;
            if (p.layer >= 0 && !(pd.mask >> p.layer & 1)) continue;
            if (p.kind === 'anchor' && pd.part === p.part) continue; // an anchor must not push on the other pads of its own part
            if (Math.hypot(p.x - pd.x, p.y - pd.y) > pd.rad + p.r + W.c + 0.1) continue;
            var pdist = polyDist(p.x, p.y, pd.wp); need = p.r + W.c + W.padSkin; if (pdist.d >= need) continue;
            nx = p.x - pdist.qx; ny = p.y - pdist.qy; d = Math.hypot(nx, ny);
            if (d < 1e-9) { nx = p.x - pd.x; ny = p.y - pd.y; d = Math.hypot(nx, ny) || 1; }
            nx /= d; ny /= d; if (pdist.d < 0) { nx = -nx; ny = -ny; }
            pen = need - pdist.d; var prt = W.parts[pd.part], pw = prt.w * W.partYield; ws = p.w + pw; if (!ws) continue;
            lam = pen / ws; p.x += nx * lam * p.w; p.y += ny * lam * p.w; prt.x -= nx * lam * pw; prt.y -= ny * lam * pw;
            p.load += pen; prt.load += pen; if (last) contact(W, 'trace-pad', p, prt, pdist.qx, pdist.qy, pen);
            continue;
          }
          if ((sg.net === p.net && p.net !== 0) || sg.a === p || sg.b === p) continue; if (W.exempt[(sg.net < p.net ? sg.net + ',' + p.net : p.net + ',' + sg.net)]) continue;
          if (p.layer >= 0 && sg.layer >= 0 && p.layer !== sg.layer) continue;
          a = sg.a; b = sg.b;
          var t = segT(p.x, p.y, a.x, a.y, b.x, b.y), qx = a.x + (b.x - a.x) * t, qy = a.y + (b.y - a.y) * t;
          nx = p.x - qx; ny = p.y - qy; d = Math.hypot(nx, ny); need = p.r + sg.r + W.c + W.skin;
          // side memory: which side of this segment the particle was on while alongside it. A flip means it tunnelled; push it back.
          var flipped = false;
          if (a !== b) {
            var sk = a.id * 131072 + b.id, sd = p.sd || (p.sd = new Map());
            if (t > 0.001 && t < 0.999) {
              var sideNow = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0 ? 1 : -1, rec = sd.get(sk);
              if (!rec) { if (sd.size > 48) sd.clear(); sd.set(sk, sideNow); } else if (rec !== sideNow) flipped = true;
            } else sd.delete(sk);
          }
          if (flipped) { if (d < 1e-9) { nx = (b.y - a.y) * -rec; ny = (b.x - a.x) * rec; var fl = Math.hypot(nx, ny) || 1; nx /= fl; ny /= fl; } else { nx = -nx / d; ny = -ny / d; } d = -d; }
          else if (d >= need) continue;
          else if (d < 1e-9) { nx = -(b.y - a.y); ny = b.x - a.x; d = Math.hypot(nx, ny); if (d < 1e-9) { nx = 1; ny = 0; d = 1; } nx /= d; ny /= d; d = 0; } else { nx /= d; ny /= d; }
          pen = need - d; var wa = a.w * (1 - t), wb = a === b ? 0 : b.w * t; ws = p.w + wa * (1 - t) + wb * t; if (ws < 1e-9) continue;
          lam = pen / ws; var big = lam * Math.max(p.w, wa, wb); if (big > W.cap) lam *= W.cap / big; /* a short lever arm would launch the free end */
          p.x += nx * lam * p.w; p.y += ny * lam * p.w; a.x -= nx * lam * wa; a.y -= ny * lam * wa; if (a !== b) { b.x -= nx * lam * wb; b.y -= ny * lam * wb; }
          p.load += pen; a.load += pen * (1 - t); b.load += pen * t; if (last) contact(W, 'trace-trace', p, sg, (p.x + qx) / 2, (p.y + qy) / 2, pen);
        }
        }
      }
      // pad corners against segments, so the chord between two particles cannot cut a pad corner
      for (i = 0; i < W.segs.length; i++) {
        sg = W.segs[i]; a = sg.a; b = sg.b; if (a === b || (!a.w && !b.w)) continue;
        var hx = (a.x + b.x) / 2, hy = (a.y + b.y) / 2;
        cell = W.hash.get(key(Math.floor(hx / CELL), Math.floor(hy / CELL))); if (!cell) continue;
        for (k = 0; k < cell.length; k++) {
          pd = cell[k].pad; if (!pd || (pd.net === sg.net && sg.net !== 0) || !(pd.mask >> sg.layer & 1)) continue;
          if (W.exempt[(pd.net < sg.net ? pd.net + ',' + sg.net : sg.net + ',' + pd.net)]) continue;
          if (Math.hypot(hx - pd.x, hy - pd.y) > pd.rad + sg.r + W.c + 0.3) continue;
          need = sg.r + W.c + W.padSkin; var bd = need, bt = 0, bqx = 0, bqy = 0, bv = null, vi;
          for (vi = 0; vi < pd.wp.length; vi++) {
            var v = pd.wp[vi]; t = segT(v[0], v[1], a.x, a.y, b.x, b.y); qx = a.x + (b.x - a.x) * t; qy = a.y + (b.y - a.y) * t;
            d = Math.hypot(v[0] - qx, v[1] - qy); if (d < bd) { bd = d; bt = t; bqx = qx; bqy = qy; bv = v; }
          }
          if (!bv || bt <= 0.02 || bt >= 0.98 || bd < 1e-9) continue; // ends are handled by the particle test
          nx = (bqx - bv[0]) / bd; ny = (bqy - bv[1]) / bd; pen = need - bd;
          wa = a.w * (1 - bt); wb = b.w * bt; ws = wa * (1 - bt) + wb * bt; if (ws < 1e-9) continue; lam = pen / ws; big = lam * Math.max(wa, wb); if (big > W.cap) lam *= W.cap / big;
          a.x += nx * lam * wa; a.y += ny * lam * wa; b.x += nx * lam * wb; b.y += ny * lam * wb; a.load += pen * (1 - bt); b.load += pen * bt;
          hx = (a.x + b.x) / 2; hy = (a.y + b.y) / 2;
        }
      }
      // part against part (courtyards may touch)
      BC.updatePads(W);
      for (i = 0; i < W.parts.length; i++) for (k = i + 1; k < W.parts.length; k++) {
        var A = W.parts[i], B = W.parts[k]; if (!A.w && !B.w) continue;
        var ov = BC.partOverlap(A, B); if (!ov) continue;
        pen = ov.depth + W.skin - (W.slack[i + ',' + k] || 0); if (pen <= 0) continue;
        ws = A.w + B.w; lam = pen / ws;
        A.x -= ov.nx * lam * A.w; A.y -= ov.ny * lam * A.w; B.x += ov.nx * lam * B.w; B.y += ov.ny * lam * B.w; A.wh = BC.worldHull(A); B.wh = BC.worldHull(B);
        A.load += pen; B.load += pen; if (last) contact(W, 'part-part', A, B, (A.x + B.x) / 2, (A.y + B.y) / 2, pen);
      }
      // walls
      var wl = W.wall;
      for (i = 0; i < W.parts.length; i++) {
        A = W.parts[i]; if (!A.w) continue; var h = A.wh, sx = 0, sy = 0;
        for (k = 0; k < h.length; k++) { sx = Math.max(sx, wl.x0 - h[k][0]); sy = Math.max(sy, wl.y0 - h[k][1]); }
        var tx = 0, ty = 0; for (k = 0; k < h.length; k++) { tx = Math.max(tx, h[k][0] - wl.x1); ty = Math.max(ty, h[k][1] - wl.y1); }
        if (sx || tx || sy || ty) { A.x += sx - tx; A.y += sy - ty; A.load += sx + tx + sy + ty; A.wh = BC.worldHull(A); if (last) contact(W, 'part-wall', A, null, A.x, A.y, sx + tx + sy + ty); }
      }
      for (i = 0; i < P.length; i++) {
        p = P[i]; if (!p.alive || !p.w) continue; var m = p.r + W.edge;
        if (p.x < wl.x0 + m) { p.load += wl.x0 + m - p.x; p.x = wl.x0 + m; } else if (p.x > wl.x1 - m) { p.load += p.x - wl.x1 + m; p.x = wl.x1 - m; }
        if (p.y < wl.y0 + m) { p.load += wl.y0 + m - p.y; p.y = wl.y0 + m; } else if (p.y > wl.y1 - m) { p.load += p.y - wl.y1 + m; p.y = wl.y1 - m; }
      }
      if (o.post) o.post(W, it, !tens);
    }
    // static friction: a particle that moved less than `stick` this step goes back, so nothing creeps or buzzes at rest
    if (W.stick) for (i = 0; i < P.length; i++) { p = P[i]; if (p.alive && p.w && p.sx != null && Math.abs(p.x - p.sx) + Math.abs(p.y - p.sy) < W.stick) { p.x = p.sx; p.y = p.sy; } }
    BC.updatePads(W);
    for (i = 0; i < P.length; i++) { p = P[i]; if (p.kind === 'anchor' && p.alive) { pt = W.parts[p.part]; c = Math.cos(pt.th); s = Math.sin(pt.th); p.x = pt.x + p.lx * c - p.ly * s; p.y = pt.y + p.lx * s + p.ly * c; } }
  };

  /* Relax the freshly built board until it stops (band traces pull taut), then record what clearance the relaxed
   * board really has. W.floor is the value a demo may promise never to go under: min(rule, relaxed clearance) - 0.002.
   * Call once after build (synchronous; about 100 to 200 steps), or step on screen and call BC.setFloor(W) once settled. */
  BC.settle = function (W, maxSteps) {
    for (var i = 0; i < (maxSteps || 200); i++) { BC.step(W); if (BC.lastMove(W) < 3e-3) break; }
    return BC.setFloor(W);
  };
  BC.setFloor = function (W) {
    var m = BC.measure(W); W.rest = m.clr; W.floor = Math.min(W.c, m.clr) - 0.002; W.lenRest = BC.totalLength(W); return m;
  };

  BC.lastMove = function (W) { // largest particle or part displacement in the last step (mm); use it to sleep when settled
    var m = 0, i, p;
    for (i = 0; i < W.P.length; i++) { p = W.P[i]; if (p.alive && p.sx != null) m = Math.max(m, Math.abs(p.x - p.sx) + Math.abs(p.y - p.sy)); }
    return m;
  };

  // keep band chains sampled between 0.5 and 1.6 of the spacing so chains cannot tunnel
  BC.resample = function (W) {
    var P = W.P, s = W.spacing, changed = false;
    W.chains.forEach(function (c) {
      if (c.mode !== 'band') return;
      for (var k = 0; k + 1 < c.idx.length; k++) {
        var a = P[c.idx[k]], b = P[c.idx[k + 1]], d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d > 1.6 * s) {
          P.push({ id: P.length, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: c.r, w: 1, net: c.net, layer: c.layer, kind: 't', alive: true, pad: -1, lx: 0, ly: 0, nb: [], load: 0, x0: 0, y0: 0 });
          c.idx.splice(k + 1, 0, P.length - 1); changed = true;
        } else if (k + 2 < c.idx.length && b.kind === 't') {
          var e = P[c.idx[k + 2]], L = Math.hypot(e.x - a.x, e.y - a.y);
          if (L < 1.0 * s) { // drop b if it sits on the chord
            var t = segT(b.x, b.y, a.x, a.y, e.x, e.y), off = Math.hypot(b.x - (a.x + (e.x - a.x) * t), b.y - (a.y + (e.y - a.y) * t));
            if (off < 0.01) { b.alive = false; c.idx.splice(k + 1, 1); changed = true; }
          }
        }
      }
    });
    if (changed) BC.linkNeighbors(W);
    return changed;
  };

  BC.setMode = function (W, chain, mode) { // 'rope': fixed segment rest length chain.rest, no tension, no resampling. 'band': taut.
    chain.mode = mode;
    if (mode === 'rope') { var L = 0, k; for (k = 0; k + 1 < chain.idx.length; k++) L += Math.hypot(W.P[chain.idx[k + 1]].x - W.P[chain.idx[k]].x, W.P[chain.idx[k + 1]].y - W.P[chain.idx[k]].y); chain.rest = L / (chain.idx.length - 1); }
    for (var i = 1; i + 1 < chain.idx.length; i++) W.P[chain.idx[i]].rope = mode === 'rope';
  };

  BC.totalLength = function (W, net) {
    var L = 0;
    W.chains.forEach(function (c) { if (net != null && c.net !== net) return; for (var k = 0; k + 1 < c.idx.length; k++) { var a = W.P[c.idx[k]], b = W.P[c.idx[k + 1]]; L += Math.hypot(b.x - a.x, b.y - a.y); } });
    return L;
  };

  /* Independent measurement. Shares no contact code with step(): own grid, segment-to-segment distances.
   * Returns clr = smallest copper-to-copper gap (mm) between different nets on a shared layer over
   * trace-trace, trace-pad, via-anything; at = where; court = deepest courtyard overlap beyond load-time slack (mm, 0 if none).
   * Gaps above `range` (default 1 mm) are not searched; clr is then reported as `range`. */
  BC.measure = function (W, range) {
    range = range || 1.0;
    BC.updatePads(W);
    var P = W.P, items = [], G = new Map(), cell = 2.0, best = { clr: range, at: null, kind: 'none', a: null, b: null, court: 0, courtPair: null };
    W.chains.forEach(function (c) { for (var k = 0; k + 1 < c.idx.length; k++) { var a = P[c.idx[k]], b = P[c.idx[k + 1]]; items.push({ a: [a.x, a.y], b: [b.x, b.y], r: c.r, net: c.net, mask: 1 << c.layer, poly: null }); } });
    P.forEach(function (p) { if (p.alive && p.kind === 'via') items.push({ a: [p.x, p.y], b: [p.x, p.y], r: p.r, net: p.net, mask: W.allMask, poly: null }); });
    var nSeg = items.length;
    W.pads.forEach(function (pd) { items.push({ a: [pd.x, pd.y], b: [pd.x, pd.y], r: pd.rad, net: pd.net, mask: pd.mask, poly: pd.wp, part: pd.part }); });
    items.forEach(function (it, i) {
      var cx = Math.floor((it.a[0] + it.b[0]) / 2 / cell), cy = Math.floor((it.a[1] + it.b[1]) / 2 / cell), k = cx * 8192 + cy, g = G.get(k);
      if (!g) G.set(k, g = []); g.push(i); it.cx = cx; it.cy = cy;
    });
    function gap(A, B) {
      if (!A.poly && !B.poly) { var r = segSegDist(A.a, A.b, B.a, B.b); return { d: r.d - A.r - B.r, x: r.x, y: r.y }; }
      var S = A.poly ? B : A, Pd = A.poly ? A : B, bestd = Infinity, bx = 0, by = 0, n = Pd.poly.length, i, j;
      if (S.poly) { // pad to pad
        if (A.part === B.part) return null;
        for (i = 0; i < S.poly.length; i++) for (j = 0; j < n; j++) { var r2 = segSegDist(S.poly[i], S.poly[(i + 1) % S.poly.length], Pd.poly[j], Pd.poly[(j + 1) % n]); if (r2.d < bestd) { bestd = r2.d; bx = r2.x; by = r2.y; } }
        if (inPoly(S.poly[0][0], S.poly[0][1], Pd.poly) || inPoly(Pd.poly[0][0], Pd.poly[0][1], S.poly)) bestd = -bestd;
        return { d: bestd, x: bx, y: by };
      }
      for (i = 0, j = n - 1; i < n; j = i++) { var r3 = segSegDist(S.a, S.b, Pd.poly[j], Pd.poly[i]); if (r3.d < bestd) { bestd = r3.d; bx = r3.x; by = r3.y; } }
      if (inPoly(S.a[0], S.a[1], Pd.poly)) bestd = -bestd;
      return { d: bestd - S.r, x: bx, y: by };
    }
    for (var i = 0; i < items.length; i++) {
      var A = items[i];
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
        var g = G.get((A.cx + dx) * 8192 + A.cy + dy); if (!g) continue;
        for (var q = 0; q < g.length; q++) {
          var j = g[q]; if (j <= i) continue; var B = items[j];
          if (A.net === B.net && A.net !== 0) continue; if (!(A.mask & B.mask)) continue;
          if (W.exempt[(A.net < B.net ? A.net + ',' + B.net : B.net + ',' + A.net)]) continue;
          if (i >= nSeg && j >= nSeg && A.part === B.part) continue;
          var mx = (A.a[0] + A.b[0] - B.a[0] - B.b[0]) / 2, my = (A.a[1] + A.b[1] - B.a[1] - B.b[1]) / 2;
          if (Math.hypot(mx, my) > best.clr + A.r + B.r + 1.0) continue;
          var r = gap(A, B); if (r && r.d < best.clr) { best.clr = r.d; best.at = [r.x, r.y]; best.kind = (i >= nSeg ? 'pad' : 'trace') + '-' + (j >= nSeg ? 'pad' : 'trace'); best.a = A; best.b = B; }
        }
      }
    }
    for (i = 0; i < W.parts.length; i++) for (j = i + 1; j < W.parts.length; j++) {
      var ov = BC.partOverlap(W.parts[i], W.parts[j]); if (!ov) continue;
      var dep = ov.depth - (W.slack[i + ',' + j] || 0); if (dep > best.court) { best.court = dep; best.courtPair = [W.parts[i].ref, W.parts[j].ref]; }
    }
    return best;
  };

  BC.snapshot = function (W) {
    return { parts: W.parts.map(function (p) { return [p.x, p.y, p.th]; }), P: W.P.map(function (p) { return [p.x, p.y, p.alive, p.r]; }), n: W.P.length, idx: W.chains.map(function (c) { return c.idx.slice(); }), nch: W.chains.length, wall: { x0: W.wall.x0, y0: W.wall.y0, x1: W.wall.x1, y1: W.wall.y1 } };
  };
  BC.restore = function (W, s) {
    s.parts.forEach(function (v, i) { var p = W.parts[i]; p.x = v[0]; p.y = v[1]; p.th = v[2]; });
    W.P.length = s.n; W.chains.length = s.nch;
    s.P.forEach(function (v, i) { var p = W.P[i]; p.x = v[0]; p.y = v[1]; p.alive = v[2]; p.r = v[3]; });
    s.idx.forEach(function (ix, i) { W.chains[i].idx = ix.slice(); });
    W.wall.x0 = s.wall.x0; W.wall.y0 = s.wall.y0; W.wall.x1 = s.wall.x1; W.wall.y1 = s.wall.y1;
    BC.linkNeighbors(W); BC.updatePads(W);
  };

  root.BodiesCore = BC;
  if (typeof module !== 'undefined' && module.exports) module.exports = BC;
})(typeof window !== 'undefined' ? window : globalThis);
