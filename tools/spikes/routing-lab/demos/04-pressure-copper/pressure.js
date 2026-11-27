/* pressure.js: per-particle half-widths on top of bodies-core (do not edit bodies-core.js; everything here is additive).
 *
 *   PC.setup(W, board)              per-particle r0 (real half-width), rate, per-layer copper thickness
 *   PC.frame(W, opts)               one frame: grow + pressure cap, core step with own per-radius contact, hard cap, taper
 *   PC.measure(W)                   independent clearance measurement with per-particle widths (own grid, own segment math)
 *   PC.ipcWidth(I, t, outer)        IPC-2221 width (mm) for current I (A), copper thickness t (mm), dT = 10 C
 *   PC.ipcDT(I, w, t, outer)        IPC-2221 temperature rise (C) for width w (mm)
 * Units mm, A, s.
 */
(function (root) {
  'use strict';
  var BC = root.BodiesCore, PC = {};
  var SKIN = 0.02, PADSKIN = 0.025, R0 = 0.005, MARGIN = 0.35, DT = 10;

  PC.ipcWidth = function (I, t, outer) { // IPC-2221: I = k dT^0.44 A^0.725, A in mil^2, k = 0.048 external / 0.024 internal
    var k = outer ? 0.048 : 0.024, A = Math.pow(Math.max(I, 1e-6) / (k * Math.pow(DT, 0.44)), 1 / 0.725);
    return A / (t / 0.0254) * 0.0254;
  };
  PC.ipcDT = function (I, w, t, outer) {
    var k = outer ? 0.048 : 0.024, A = (w / 0.0254) * (t / 0.0254);
    return Math.pow(Math.max(I, 1e-9) / (k * Math.pow(A, 0.725)), 1 / 0.44);
  };

  // grid with integer keys and stamp dedupe (LAB.geom.Grid allocates a Set per query; too slow at 3k queries/frame)
  function FGrid(cell) { this.cell = cell; this.map = new Map(); this.mark = []; this.stamp = 0; }
  FGrid.prototype.insert = function (id, x, y, r) {
    var c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((y - r) / c), j1 = Math.floor((y + r) / c), i, j;
    for (i = i0; i <= i1; i++) for (j = j0; j <= j1; j++) { var k = i * 65536 + j, a = this.map.get(k); if (!a) this.map.set(k, a = []); a.push(id); }
    this.mark[id] = 0;
  };
  FGrid.prototype.query = function (x, y, r, out) {
    var c = this.cell, i0 = Math.floor((x - r) / c), i1 = Math.floor((x + r) / c), j0 = Math.floor((y - r) / c), j1 = Math.floor((y + r) / c), i, j, q, st = ++this.stamp;
    out.length = 0;
    for (i = i0; i <= i1; i++) for (j = j0; j <= j1; j++) { var a = this.map.get(i * 65536 + j); if (!a) continue; for (q = 0; q < a.length; q++) if (this.mark[a[q]] !== st) { this.mark[a[q]] = st; out.push(a[q]); } }
    return out;
  };
  PC.FGrid = FGrid;

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function exKey(a, b) { return a < b ? a + ',' + b : b + ',' + a; }
  function segT(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy; if (l2 < 1e-12) return 0;
    var t = ((px - ax) * dx + (py - ay) * dy) / l2; return t < 0 ? 0 : t > 1 ? 1 : t;
  }

  PC.setup = function (W, board) {
    W.tLayer = board.layers.map(function (n) { var s = (board.stackup || []).find(function (x) { return x.name === n; }); return s && s.thickness ? s.thickness : 0.035; });
    W.outer = board.layers.map(function (n, i) { return i === 0 || i === board.layers.length - 1; });
    W.rFloor = (board.rules.track_min || board.rules.track || 0.2) / 2;
    W.amps = {}; board.nets.forEach(function (n) { W.amps[n.id] = n.intent ? n.intent.amps : 0.01; });
    W.uniform = false; W.held = null; W.rolled = 0; W.iters = 4;
    W.P.forEach(function (p) { if (p.kind === 'via') p.w = 0; }); // vias stay where the board put them
    W.chains.forEach(function (c) { c.r0 = c.r; c.idx.forEach(function (i) { var p = W.P[i]; if (p.kind !== 'via' && p.r0 == null) { p.r0 = c.r; p.r = c.r; } }); });
    W.P.forEach(function (p) { p.rate = R0; p.capped = false; });
    PC.retarget(W);
  };
  // target half-width per net and layer
  PC.retarget = function (W) {
    W.tgt = {}; W.dem = {};
    W.P.forEach(function (p) { p.rate = R0; });
  };
  PC.target = function (W, p) {
    return W.uniform ? p.r0 : PC.demand(W, p); // the geometry the particles grow toward
  };
  // electrical demand: the IPC half-width for the net's current. Never changed by the uniform toggle.
  PC.demand = function (W, p) {
    var k = p.net + ':' + p.layer, v = W.dem[k];
    if (v == null) { var I = W.amps[p.net] || 0; v = W.dem[k] = Math.max(W.rFloor, PC.ipcWidth(I, W.tLayer[p.layer] || 0.035, W.outer[p.layer]) / 2); }
    return v;
  };
  PC.wake = function (W) { W.P.forEach(function (p) { p.rate = R0; }); };

  function chainOf(W) { // particle -> chain index (first chain it belongs to as interior)
    var m = new Map(); W.chains.forEach(function (c, ci) { c.idx.forEach(function (i) { if (!m.has(i)) m.set(i, ci); }); }); return m;
  }
  // radius of particle a at the end of a segment a-b (a via end takes the trace's width from its neighbor)
  function er(a, b) { return a.kind === 'via' ? (b.kind === 'via' ? Math.min(a.r, b.r) * 0.5 : b.r) : a.r; }

  // fix particles created by core resample: r from chain neighbors
  function initNew(W) {
    W.chains.forEach(function (c) {
      for (var k = 0; k < c.idx.length; k++) {
        var p = W.P[c.idx[k]]; if (p.kind === 'via' || p.r0 != null) continue;
        var s = 0, n = 0;
        [k - 1, k + 1].forEach(function (j) { if (j >= 0 && j < c.idx.length) { var q = W.P[c.idx[j]]; if (q.kind !== 'via' && q.r0 != null) { s += q.r; n++; } } });
        p.r0 = c.r0; p.r = n ? s / n : c.r0; p.rate = R0; p.capped = false; p.born = W.fc || 0;
      }
    });
  }

  // per-frame candidate lists: for each particle, nearby copper of other nets (segments, vias, pads)
  function buildCands(W) {
    var g = new FGrid(1.0), items = [], P = W.P, ids = [];
    W.chains.forEach(function (c) {
      for (var k = 0; k + 1 < c.idx.length; k++) {
        var a = P[c.idx[k]], b = P[c.idx[k + 1]], it = { kind: 's', a: a, b: b, net: c.net, layer: c.layer };
        items.push(it); g.insert(items.length - 1, (a.x + b.x) / 2, (a.y + b.y) / 2, Math.hypot(b.x - a.x, b.y - a.y) / 2 + Math.max(a.r, b.r) + MARGIN);
      }
    });
    P.forEach(function (p) { if (p.alive && p.kind === 'via') { items.push({ kind: 'v', a: p, b: p, net: p.net, layer: -1 }); g.insert(items.length - 1, p.x, p.y, p.r + MARGIN); } });
    W.pads.forEach(function (pd) { items.push({ kind: 'p', pad: pd, net: pd.net }); g.insert(items.length - 1, pd.x, pd.y, pd.rad + MARGIN); });
    var maxT = W.rFloor; P.forEach(function (p) { if (p.alive && p.kind !== 'via') maxT = Math.max(maxT, PC.target(W, p), p.r); });
    W.cand = new Map();
    for (var i = 0; i < P.length; i++) {
      var p = P[i]; if (!p.alive || p.kind === 'via' || p.layer < 0) continue;
      g.query(p.x, p.y, maxT + W.c + MARGIN, ids); var out = [];
      for (var q = 0; q < ids.length; q++) {
        var it = items[ids[q]];
        if (it.net === p.net && p.net !== 0) continue;
        if (W.exempt[exKey(it.net, p.net)]) continue;
        if (it.kind === 's') { if (it.layer !== p.layer || it.a === p || it.b === p) continue; }
        else if (it.kind === 'p') { if (!(it.pad.mask >> p.layer & 1)) continue; }
        out.push(it);
      }
      W.cand.set(p, out);
    }
  }

  // distance from the half-chords of p (p to the midpoint toward each chain neighbor) to a via or pad.
  // returns {d (gap from the item's copper to the centerline, negative inside), t (param along p->q), q, nx, ny (unit, item -> chord)}
  function halfChordGap(W, p, it, lim) {
    var best = null, ox = it.kind === 'v' ? it.a.x : it.pad.x, oy = it.kind === 'v' ? it.a.y : it.pad.y, orad = it.kind === 'v' ? it.a.r : it.pad.rad;
    for (var k = 0; k < p.nb.length; k++) {
      var q = W.P[p.nb[k]], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, r;
      if (Math.hypot(ox - p.x, oy - p.y) - orad - Math.hypot(mx - p.x, my - p.y) > lim) continue;
      if (it.kind === 'v') {
        var v = it.a, u = segT(v.x, v.y, p.x, p.y, mx, my), cx = p.x + (mx - p.x) * u, cy = p.y + (my - p.y) * u, nx = cx - v.x, ny = cy - v.y, d = Math.hypot(nx, ny);
        if (d < 1e-9) { nx = 1; ny = 0; } else { nx /= d; ny /= d; }
        r = { d: d - v.r, t: u / 2, q: q, nx: nx, ny: ny };
      } else {
        var poly = it.pad.wp, bd = Infinity, bs = 0, bx = 0, by = 0;
        for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          var c = closest(p.x, p.y, mx, my, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
          if (c.d < bd) { bd = c.d; bs = c.s; bx = c.x; by = c.y; }
        }
        var sx = p.x + (mx - p.x) * bs, sy = p.y + (my - p.y) * bs, ins = inside(sx, sy, poly) || inside(p.x, p.y, poly);
        var dx = sx - it.pad.x, dy = sy - it.pad.y, dl = Math.hypot(dx, dy) || 1, ex = sx - (2 * bx - sx), ey = sy - (2 * by - sy), el = Math.hypot(ex, ey);
        if (!ins && el > 1e-9) { dx = ex / el; dy = ey / el; } else { dx /= dl; dy /= dl; }
        r = { d: ins ? -bd : bd, t: bs / 2, q: q, nx: dx, ny: dy };
      }
      if (!best || r.d < best.d) best = r;
    }
    return best;
  }

  function pressure(W, p) { var T = PC.target(W, p); return T > 0 ? clamp01((T - p.r) / T) : 0; }
  function shrink(W, p, dr) { var nr = Math.max(W.rFloor, p.r - dr), got = p.r - nr; p.r = nr; return got; }

  // one radius pass. grow: apply growth first. keepPush: leave part of the overlap for the contact pass to resolve by moving.
  function radiusPass(W, grow, keepPush) {
    var P = W.P, c = W.c, maxDr = 0;
    for (var i = 0; i < P.length; i++) {
      var p = P[i]; if (!p.alive || p.kind === 'via' || p.layer < 0) continue;
      var T = PC.target(W, p), r0 = p.r;
      if (grow) { p.rPrev = p.r; if (p.r < T) p.r = Math.min(T, p.r + p.rate); else if (p.r > T) p.r = Math.max(T, p.r - R0 * 2); p.rg = p.r; }
      var cand = W.cand.get(p) || [], capped = false;
      for (var q = 0; q < cand.length; q++) {
        var it = cand[q], room, ex;
        if (it.kind === 'p' || it.kind === 'v') {
          var hg = halfChordGap(W, p, it, p.r + c + 0.05); if (!hg) continue; room = hg.d - c - PADSKIN;
          if (p.r > room) { p.r = Math.max(W.rFloor, room); capped = true; }
          continue;
        }
        var a = it.a, b = it.b, t = segT(p.x, p.y, a.x, a.y, b.x, b.y), qx = a.x + (b.x - a.x) * t, qy = a.y + (b.y - a.y) * t;
        var d = Math.hypot(p.x - qx, p.y - qy); room = d - c - SKIN;
        var ra = er(a, b), rb = er(b, a), rO = ra * (1 - t) + rb * t; ex = p.r + rO - room; if (ex <= 0) continue;
        capped = true;
        var pA = pressure(W, p), pB = a.kind === 'via' ? pressure(W, b) : b.kind === 'via' ? pressure(W, a) : (pressure(W, a) * (1 - t) + pressure(W, b) * t);
        var movable = (a.w > 0 && a.kind !== 'anchor') || (b.w > 0 && b.kind !== 'anchor');
        var keep = keepPush && movable ? Math.min(0.85, Math.max(0, (pA - pB) * 1.6)) : 0;
        ex *= (1 - keep);
        // the side with less unmet demand gives up more width
        var gA = (1 - pA) + 0.05, gB = (1 - pB) + 0.05, fA = gA / (gA + gB);
        var got = shrink(W, p, ex * fA), rest = ex - got;
        var gotB = 0;
        if (a.kind !== 'via') gotB = Math.max(gotB, shrink(W, a, rest * (t < 0.5 ? 1 : 2 * (1 - t))));
        if (b.kind !== 'via') gotB = Math.max(gotB, shrink(W, b, rest * (t > 0.5 ? 1 : 2 * t)));
        rest -= gotB; if (rest > 1e-6) shrink(W, p, rest);
      }
      if (grow) p.capped = capped; else if (capped) p.capped = true;
      maxDr = Math.max(maxDr, Math.abs(p.r - r0));
    }
    return maxDr;
  }

  // contact with per-particle radii, run inside every core iteration (post hook). Pressure makes a net stiff.
  function contactPass(W) {
    var P = W.P, c = W.c;
    for (var i = 0; i < P.length; i++) {
      var p = P[i]; if (!p.alive || p.kind === 'via' || p.layer < 0) continue;
      var cand = W.cand.get(p); if (!cand) continue;
      for (var q = 0; q < cand.length; q++) {
        var it = cand[q];
        if (it.kind !== 's') {
          var hg = halfChordGap(W, p, it, 2 * p.r + c + 0.1); if (!hg) continue;
          var qq = hg.q, rr = p.r * (1 - hg.t) + er(qq, p) * hg.t, pn = rr + c + PADSKIN - hg.d; if (pn <= 0) continue;
          var w1 = p.w * (1 - hg.t), w2 = qq.kind === 'via' || qq.kind === 'anchor' ? 0 : qq.w * hg.t, sw = w1 * (1 - hg.t) + w2 * hg.t; if (sw < 1e-3) continue;
          var lm = Math.min(pn / sw, 0.1);
          p.x += hg.nx * lm * w1; p.y += hg.ny * lm * w1; qq.x += hg.nx * lm * w2; qq.y += hg.ny * lm * w2; p.load += pn;
          continue;
        }
        var a = it.a, b = it.b, t = segT(p.x, p.y, a.x, a.y, b.x, b.y), qx = a.x + (b.x - a.x) * t, qy = a.y + (b.y - a.y) * t;
        var nx = p.x - qx, ny = p.y - qy, d = Math.hypot(nx, ny), rO = er(a, b) * (1 - t) + er(b, a) * t, need = p.r + rO + c + SKIN;
        if (d >= need) continue;
        if (d < 1e-9) { nx = -(b.y - a.y); ny = b.x - a.x; d = Math.hypot(nx, ny) || 1; nx /= d; ny /= d; d = 0; } else { nx /= d; ny /= d; }
        var pen = need - d, mA = 1 - 0.85 * pressure(W, p), mB = 1 - 0.85 * (pressure(W, a) * (1 - t) + pressure(W, b) * t);
        var wp = p.w * mA, wa = a.w * (1 - t) * mB, wb = a === b ? 0 : b.w * t * mB, ws = wp + wa * (1 - t) + wb * t; if (ws < 1e-9) continue;
        var lam = pen / ws;
        p.x += nx * lam * wp; p.y += ny * lam * wp; a.x -= nx * lam * wa; a.y -= ny * lam * wa; if (a !== b) { b.x -= nx * lam * wb; b.y -= ny * lam * wb; }
        p.load += pen; a.load += pen * (1 - t); b.load += pen * t;
      }
    }
  }

  // taper: |dr| <= 0.25 ds between chain neighbors (width changes 1:2 at most), shrinking only
  function taper(W) {
    var P = W.P;
    W.chains.forEach(function (c) {
      var ix = c.idx, k;
      for (k = 1; k < ix.length; k++) { var a = P[ix[k - 1]], b = P[ix[k]]; if (a.kind === 'via' || b.kind === 'via') continue; var lim = a.r + 0.25 * Math.hypot(b.x - a.x, b.y - a.y); if (b.r > lim) b.r = Math.max(W.rFloor, lim); }
      for (k = ix.length - 2; k >= 0; k--) { a = P[ix[k + 1]]; b = P[ix[k]]; if (a.kind === 'via' || b.kind === 'via') continue; lim = a.r + 0.25 * Math.hypot(b.x - a.x, b.y - a.y); if (b.r > lim) b.r = Math.max(W.rFloor, lim); }
    });
  }

  function syncChainR(W) { // core contact uses one radius per chain: give it the narrowest (a lower bound, never over-pushes)
    W.chains.forEach(function (c) { var m = Infinity; c.idx.forEach(function (i) { var p = W.P[i]; if (p.kind !== 'via') m = Math.min(m, p.r); }); c.r = isFinite(m) ? m : c.r0; });
  }

  // returns the largest radius change this frame (mm)
  PC.frame = function (W) {
    W.fc = (W.fc || 0) + 1;
    initNew(W);
    buildCands(W);
    W.nGrow = 0;
    var dr = radiusPass(W, true, true);
    syncChainR(W);
    BC.step(W, { post: function (W, it, cleanup) { if (cleanup || it % 2 === 1) contactPass(W); } });
    initNew(W);
    dr = Math.max(dr, radiusPass(W, false, false));
    taper(W);
    syncChainR(W);
    // growth rate: a particle that ended the frame below what it grew to (capped, shared away or tapered) slows down,
    // so a blocked particle converges instead of growing and being cut back every frame
    W.nGrow = 0; dr = 0;
    for (var i = 0; i < W.P.length; i++) {
      var p = W.P[i]; if (!p.alive || p.kind === 'via' || p.rg == null) continue;
      p.rate = p.r < p.rg - 1e-7 ? p.rate * 0.6 : Math.min(R0, p.rate * 1.3 + 1e-5);
      var dd = Math.abs(p.r - p.rPrev); if (dd > dr) dr = dd; if (dd > 2e-4) W.nGrow++;
    }
    return dr;
  };
  PC.sync = syncChainR;

  // ---------- independent measurement: own grid, own closest-point math, per-particle widths ----------
  function closest(p1x, p1y, q1x, q1y, p2x, p2y, q2x, q2y) { // Ericson 5.1.9: closest points of two segments
    var d1x = q1x - p1x, d1y = q1y - p1y, d2x = q2x - p2x, d2y = q2y - p2y, rx = p1x - p2x, ry = p1y - p2y;
    var a = d1x * d1x + d1y * d1y, e = d2x * d2x + d2y * d2y, f = d2x * rx + d2y * ry, s, t, EPS = 1e-12;
    if (a <= EPS && e <= EPS) { s = 0; t = 0; }
    else if (a <= EPS) { s = 0; t = clamp01(f / e); }
    else {
      var cc = d1x * rx + d1y * ry;
      if (e <= EPS) { t = 0; s = clamp01(-cc / a); }
      else {
        var bb = d1x * d2x + d1y * d2y, den = a * e - bb * bb;
        s = den > EPS ? clamp01((bb * f - cc * e) / den) : 0; t = (bb * s + f) / e;
        if (t < 0) { t = 0; s = clamp01(-cc / a); } else if (t > 1) { t = 1; s = clamp01((bb - cc) / a); }
      }
    }
    var x1 = p1x + d1x * s, y1 = p1y + d1y * s, x2 = p2x + d2x * t, y2 = p2y + d2y * t;
    return { s: s, t: t, d: Math.hypot(x2 - x1, y2 - y1), x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  }
  function inside(x, y, poly) {
    var c = false; for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) { var a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c;
  }
  PC.measure = function (W, range) {
    range = range || 1.0;
    var P = W.P, items = [], g = new FGrid(1.5), idq = [], best = { clr: range, at: null, kind: 'none', na: 0, nb: 0, court: 0, courtPair: null };
    W.chains.forEach(function (c) {
      for (var k = 0; k + 1 < c.idx.length; k++) {
        var a = P[c.idx[k]], b = P[c.idx[k + 1]];
        items.push({ k: 's', x1: a.x, y1: a.y, x2: b.x, y2: b.y, r1: er(a, b), r2: er(b, a), net: c.net, mask: 1 << c.layer });
      }
    });
    P.forEach(function (p) { if (p.alive && p.kind === 'via') items.push({ k: 'v', x1: p.x, y1: p.y, x2: p.x, y2: p.y, r1: p.r, r2: p.r, net: p.net, mask: W.allMask }); });
    W.pads.forEach(function (pd) { items.push({ k: 'p', x1: pd.x, y1: pd.y, x2: pd.x, y2: pd.y, r1: pd.rad, r2: pd.rad, net: pd.net, mask: pd.mask, poly: pd.wp }); });
    items.forEach(function (it, i) { it.R = Math.hypot(it.x2 - it.x1, it.y2 - it.y1) / 2 + Math.max(it.r1, it.r2); it.cx = (it.x1 + it.x2) / 2; it.cy = (it.y1 + it.y2) / 2; g.insert(i, it.cx, it.cy, it.R); });
    function gap(A, B) { // A is never a pad when B is not (ordered below)
      if (!B.poly) { var r = closest(A.x1, A.y1, A.x2, A.y2, B.x1, B.y1, B.x2, B.y2); return { d: r.d - (A.r1 + (A.r2 - A.r1) * r.s) - (B.r1 + (B.r2 - B.r1) * r.t), x: r.x, y: r.y }; }
      var poly = B.poly, bd = Infinity, bx = 0, by = 0;
      for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        var q = closest(A.x1, A.y1, A.x2, A.y2, poly[j][0], poly[j][1], poly[i][0], poly[i][1]), dd = q.d - (A.r1 + (A.r2 - A.r1) * q.s);
        if (dd < bd) { bd = dd; bx = q.x; by = q.y; }
      }
      if (inside(A.x1, A.y1, poly) || inside(A.x2, A.y2, poly)) bd = Math.min(bd, -0.001);
      return { d: bd, x: bx, y: by };
    }
    for (var i = 0; i < items.length; i++) {
      var A = items[i]; if (A.k === 'p') continue;
      var ids = g.query(A.cx, A.cy, A.R + range, idq);
      for (var q = 0; q < ids.length; q++) {
        var j = ids[q], B = items[j]; if (B.k !== 'p' && j <= i) continue;
        if (A.net === B.net && A.net !== 0) continue; if (!(A.mask & B.mask)) continue;
        if (W.exempt[exKey(A.net, B.net)]) continue;
        if (Math.hypot(A.cx - B.cx, A.cy - B.cy) > A.R + B.R + best.clr) continue;
        var r = gap(A, B);
        if (r.d < best.clr) { best.clr = r.d; best.at = [r.x, r.y]; best.kind = (A.k === 's' ? 'trace' : 'via') + '-' + (B.k === 's' ? 'trace' : B.k === 'v' ? 'via' : 'pad'); best.na = A.net; best.nb = B.net; }
      }
    }
    for (i = 0; i < W.parts.length; i++) for (var k2 = i + 1; k2 < W.parts.length; k2++) {
      var ov = BC.partOverlap(W.parts[i], W.parts[k2]); if (!ov) continue;
      var dep = ov.depth - (W.slack[i + ',' + k2] || 0); if (dep > best.court) { best.court = dep; best.courtPair = [W.parts[i].ref, W.parts[k2].ref]; }
    }
    return best;
  };

  // ---------- per-net readouts ----------
  PC.netStats = function (W, net) {
    var P = W.P, rho = 1.72e-5, I = W.amps[net] || 0, R = 0, L = 0, unmet = 0, neck = null;
    W.chains.forEach(function (c) {
      if (c.net !== net) return;
      var ix = c.idx, n = ix.length, s = [0], k;
      for (k = 1; k < n; k++) s.push(s[k - 1] + Math.hypot(P[ix[k]].x - P[ix[k - 1]].x, P[ix[k]].y - P[ix[k - 1]].y));
      var tot = s[n - 1], t = W.tLayer[c.layer] || 0.035, a0 = P[ix[0]].kind === 'anchor', a1 = P[ix[n - 1]].kind === 'anchor';
      for (k = 0; k + 1 < n; k++) {
        var a = P[ix[k]], b = P[ix[k + 1]], ds = s[k + 1] - s[k], w = er(a, b) + er(b, a);
        R += rho * ds / (w * t); L += ds;
        var T = 2 * PC.demand(W, a.kind === 'via' ? b : a); unmet += Math.max(0, T - w) * ds;
      }
      for (k = 0; k < n; k++) {
        var p = P[ix[k]]; if (p.kind === 'via' || p.kind === 'anchor') continue;
        if ((a0 && s[k] < 0.8) || (a1 && tot - s[k] < 0.8)) continue; // pad-entry neck-downs are not counted
        var Tt = PC.demand(W, p); if (p.r > Tt * 0.97) continue;
        if (!neck || p.r < neck.r) neck = { r: p.r, x: p.x, y: p.y, layer: p.layer, target: Tt };
      }
    });
    var res = { I: I, R: R, L: L, V: I * R, unmet: unmet, neck: neck, dT: 0 };
    if (neck) res.dT = PC.ipcDT(I, 2 * neck.r, W.tLayer[neck.layer] || 0.035, W.outer[neck.layer]);
    return res;
  };

  root.PC = PC;
})(window);
