/* noodle.js: rope extensions for bodies-core (demo 05). Classic script; also loads under node for tuning.
 *
 *   NOODLE.init(W)                       adds W.nd (settings, net modes)
 *   NOODLE.setNet(W, net, 'band'|'rope'|'match')
 *   NOODLE.step(W, dt)                   pays out length, then BodiesCore.step with the rope hooks
 *   NOODLE.netLength(W, net)             {len: routed mm (sum of particle spacings), rest: mm the rope is cut to}
 *   NOODLE.stats(W)                      tightest bend, compressed stretches, slack that does not fit, worst stretch
 *
 * Hooks added through pre/post (bodies-core is not edited):
 *   - bending: each interior rope particle's turn angle is held under 2 asin(s / 2 R_min), so the radius stays >= R_min
 *   - self-spacing: non-adjacent particles of the same rope net keep width + c apart (or 3 * width, serpentine rule)
 *   - lateral noise under compression, to seed the first buckle
 *   - extra rope-only distance passes, so a push travels the length of the rope inside one frame
 */
(function (root) {
  'use strict';
  var BC = root.BodiesCore || (typeof require !== 'undefined' ? require('./bodies-core.js') : null);
  var N = {};

  N.init = function (W, o) {
    o = o || {};
    W.nd = {
      rmin: o.rmin || 0.8, serp: !!o.serp, noise: o.noise == null ? 0.06 : o.noise, payRate: o.payRate || 4, extra: o.extra || 0,
      ropeIters: o.ropeIters || 4, bendIters: o.bendIters || 3, smooth: o.smooth == null ? 0.02 : o.smooth, mode: {}, target: 0, payChain: {}, seed: 12345,
      ready: !!o.ready, pending: [], settleSteps: 0
    };
    W.chains.forEach(function (c) { if (W.nd.mode[c.net] == null) W.nd.mode[c.net] = 'band'; });
    return W.nd;
  };

  /* Core build gap: a track that ends on the middle of another track (a T on a segment) leaves a junction
   * particle with one chain, dangling. Split the passing chain there so the junction joins both. */
  N.fixTees = function (W) {
    var P = W.P, deg = {}, fixed = 0;
    W.chains.forEach(function (c) { [c.idx[0], c.idx[c.idx.length - 1]].forEach(function (i) { deg[i] = (deg[i] || 0) + 1; }); });
    Object.keys(deg).forEach(function (key) {
      var ji = +key, J = P[ji]; if (deg[ji] !== 1 || J.kind !== 'junction') return;
      var best = null;
      W.chains.forEach(function (c) {
        if (c.net !== J.net || c.layer !== J.layer) return;
        for (var k = 0; k + 1 < c.idx.length; k++) {
          if (c.idx[k] === ji || c.idx[k + 1] === ji) return;
          var a = P[c.idx[k]], b = P[c.idx[k + 1]], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1e-12;
          var t = Math.max(0, Math.min(1, ((J.x - a.x) * dx + (J.y - a.y) * dy) / l2)), d = Math.hypot(a.x + dx * t - J.x, a.y + dy * t - J.y);
          if (d < 0.05 && (!best || d < best.d)) best = { c: c, k: k, d: d };
        }
      });
      if (!best) return;
      var c = best.c, tail = c.idx.slice(best.k + 1);
      c.idx = c.idx.slice(0, best.k + 1).concat([ji]);
      var nc = { net: c.net, layer: c.layer, r: c.r, idx: [ji].concat(tail), mode: c.mode, len0: 0, rest: c.rest };
      W.chains.push(nc); c.len0 = chainLen(W, c); nc.len0 = chainLen(W, nc); // shipped lengths of both halves
      fixed++;
    });
    if (fixed) BC.linkNeighbors(W);
    return fixed;
  };

  function rnd(W) { W.nd.seed = (W.nd.seed * 1103515245 + 12345) & 0x7fffffff; return W.nd.seed / 0x7fffffff - 0.5; }

  function chainLen(W, c) { var L = 0; for (var k = 0; k + 1 < c.idx.length; k++) { var a = W.P[c.idx[k]], b = W.P[c.idx[k + 1]]; L += Math.hypot(b.x - a.x, b.y - a.y); } return L; }
  N.chainLen = chainLen;

  // junction and via particles whose chains are all ropes take no band tension (it would fight the rope's distance constraints)
  function markJoints(W) {
    var deg = {}, rope = {};
    W.chains.forEach(function (c) {
      [c.idx[0], c.idx[c.idx.length - 1]].forEach(function (i) { deg[i] = (deg[i] || 0) + 1; if (c.mode === 'rope') rope[i] = (rope[i] || 0) + 1; });
    });
    Object.keys(deg).forEach(function (i) { var p = W.P[i]; if (p.kind === 'junction' || p.kind === 'via') p.rope = rope[i] === deg[i]; });
  }

  N.setNet = function (W, net, mode) {
    if (!W.nd.ready) { W.nd.pending.push([net, mode]); return; } // ropes are cut from the settled board
    var was = W.nd.mode[net];
    W.nd.mode[net] = mode;
    W.chains.forEach(function (c) {
      if (c.net !== net) return;
      var m = mode === 'band' ? 'band' : 'rope';
      if (m === 'rope' && c.mode === 'rope' && was !== 'band') { if (mode === 'rope') c.base = c.rest * (c.idx.length - 1); return; } // keep rest if already a rope
      if (m === 'rope') {
        BC.setMode(W, c, 'rope');
        if (!(c.rest > 1e-3)) c.rest = W.spacing; // zero-length stubs
        var now = c.rest * (c.idx.length - 1);
        // a matched rope is cut to its shipped routed length (the board's own copper); a plain rope keeps what it has now
        c.base = mode === 'match' && c.len0 > 0.05 ? Math.max(c.len0, now) : now;
      } else BC.setMode(W, c, 'band');
    });
    markJoints(W); BC.linkNeighbors(W);
    N.updateTarget(W);
  };

  N.matched = function (W) { return Object.keys(W.nd.mode).filter(function (k) { return W.nd.mode[k] === 'match'; }).map(Number); };

  // len: routed (sum of particle spacings); rest: what the rope is cut to now; target: what it is being paid out to; ship: shipped copper
  N.netLength = function (W, net) {
    var len = 0, rest = 0, target = 0, ship = 0;
    W.chains.forEach(function (c) {
      if (c.net !== net) return; var L = chainLen(W, c); len += L;
      if (c.mode === 'rope') { rest += c.rest * (c.idx.length - 1); target += c.target == null ? c.rest * (c.idx.length - 1) : c.target; ship += c.base; }
      else { rest += L; target += L; ship += L; }
    });
    return { len: len, rest: rest, target: target, ship: ship };
  };

  // group target = the longest member's rope length; the others are paid out to it
  // the group target is the longest member's shipped length plus the extra-length slider; the difference goes into each net's longest chain
  N.updateTarget = function (W) {
    var nd = W.nd, t = 0, ship = {};
    W.chains.forEach(function (c) { if (c.mode === 'rope') c.target = c.base; });
    N.matched(W).forEach(function (n) {
      var sh = 0; W.chains.forEach(function (c) { if (c.net === n && c.mode === 'rope') sh += c.base; }); ship[n] = sh; t = Math.max(t, sh);
    });
    nd.target = t + (N.matched(W).length ? nd.extra : 0);
    N.matched(W).forEach(function (n) {
      var best = null, bl = -1; W.chains.forEach(function (c) { if (c.net === n && c.mode === 'rope' && c.base > bl) { bl = c.base; best = c; } });
      nd.payChain[n] = best; if (best) best.target = best.base + (nd.target - ship[n]);
    });
  };
  N.setExtra = function (W, mm) { W.nd.extra = mm; if (W.nd.ready) N.updateTarget(W); };

  // split every segment of a rope chain at its midpoint (rest halves)
  function refine(W, c) {
    var P = W.P, out = [c.idx[0]];
    for (var k = 0; k + 1 < c.idx.length; k++) {
      var a = P[c.idx[k]], b = P[c.idx[k + 1]];
      P.push({ id: P.length, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: c.r, w: 1, net: c.net, layer: c.layer, kind: 't', alive: true, pad: -1, lx: 0, ly: 0, nb: [], load: 0, x0: 0, y0: 0, rope: true });
      out.push(P.length - 1, c.idx[k + 1]);
    }
    c.idx = out; c.rest /= 2;
  }

  // merge segment pairs of a rope chain (rest roughly doubles), used when reeling in
  function coarsen(W, c) {
    var L = c.rest * (c.idx.length - 1), out = [];
    for (var k = 0; k < c.idx.length; k++) { if (k % 2 === 0 || k === c.idx.length - 1) out.push(c.idx[k]); else W.P[c.idx[k]].alive = false; }
    c.idx = out; c.rest = L / (out.length - 1);
  }

  // paying out and reeling in: each rope moves its cut length toward its target at a bounded rate (mm per second per chain)
  N.payOut = function (W, dt) {
    var changed = false, nd = W.nd; nd.paying = {};
    W.chains.forEach(function (c) {
      if (c.mode !== 'rope' || c.target == null) return;
      var seg = c.idx.length - 1, have = c.rest * seg, want = c.target - have; if (Math.abs(want) < 0.003) return;
      var d = Math.max(-nd.payRate * dt, Math.min(nd.payRate * dt, want));
      c.rest = Math.max(0.02, (have + d) / seg); nd.paying[c.net] = (nd.paying[c.net] || 0) + want;
      if (c.rest > 1.4 * W.spacing) { refine(W, c); changed = true; }
      else if (c.rest < 0.6 * W.spacing && c.idx.length > 4) { coarsen(W, c); changed = true; }
    });
    if (changed) BC.linkNeighbors(W);
  };

  function selfGap(W, c) { return W.nd.serp ? 6 * c.r : 2 * c.r + W.c; }

  // ---- the rope hooks ----
  function ropeChains(W) { return W.chains.filter(function (c) { return c.mode === 'rope' && c.idx.length > 2; }); }

  function distancePass(W, chs) {
    var P = W.P;
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i];
      for (var k = 0; k + 1 < ch.idx.length; k++) {
        var a = P[ch.idx[k]], b = P[ch.idx[k + 1]], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-9, ws = a.w + b.w; if (!ws) continue;
        var lam = (d - ch.rest) / d / ws; a.x += dx * lam * a.w; a.y += dy * lam * a.w; b.x -= dx * lam * b.w; b.y -= dy * lam * b.w;
      }
    }
  }

  // stride 1 holds the radius at each particle; stride 2 and 3 forbid the short zigzag that stride 1 alone lets through
  // elastic rod: a weak pull of every particle toward its neighbors' midpoint (a bending energy that is lowest when straight).
  // With length held by the distance constraint it picks the longest buckle that fits, so the rope settles as a smooth curve.
  function smoothPass(W, chs, k0) {
    var P = W.P;
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i];
      for (var k = 1; k + 1 < ch.idx.length; k++) {
        var a = P[ch.idx[k - 1]], p = P[ch.idx[k]], b = P[ch.idx[k + 1]]; if (!p.w) continue;
        var ex = ((a.x + b.x) / 2 - p.x) * k0, ey = ((a.y + b.y) / 2 - p.y) * k0, ws = p.w + 0.25 * (a.w + b.w);
        p.x += ex * p.w / ws; p.y += ey * p.w / ws; a.x -= ex * 0.5 * a.w / ws; a.y -= ey * 0.5 * a.w / ws; b.x -= ex * 0.5 * b.w / ws; b.y -= ey * 0.5 * b.w / ws;
      }
    }
  }

  function bendPass(W, chs, k0, st) {
    var P = W.P, rmin = W.nd.rmin; st = st || 1;
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i], s = ch.rest * st, tmax = 2 * Math.asin(Math.min(1, s / (2 * rmin)));
      for (var k = st; k + st < ch.idx.length; k++) {
        var a = P[ch.idx[k - st]], p = P[ch.idx[k]], b = P[ch.idx[k + st]]; if (!p.w) continue;
        var ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y, lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy); if (lu < 1e-6 || lv < 1e-6) continue;
        var cs = (ux * vx + uy * vy) / (lu * lv), th = Math.acos(Math.max(-1, Math.min(1, cs)));
        if (th <= tmax) continue;
        var f = Math.min(1, (th - tmax) / th) * k0, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, ex = (mx - p.x) * f, ey = (my - p.y) * f;
        // p moves toward the neighbors' midpoint, the neighbors move back by half as much each (mass weighted)
        var ws = p.w + 0.25 * (a.w + b.w), fa = 0.5 * a.w / ws, fb = 0.5 * b.w / ws, fp = p.w / ws;
        p.x += ex * fp; p.y += ey * fp; a.x -= ex * fa; a.y -= ey * fa; b.x -= ex * fb; b.y -= ey * fb;
      }
    }
  }

  // same-net, non-adjacent particles keep the self gap
  function selfPass(W, chs) {
    var P = W.P, H = new Map(), cell = 0.8, list = [];
    chs.forEach(function (ch, ci) {
      var gap = selfGap(W, ch), skip = Math.ceil(gap * 1.7 / Math.max(0.05, ch.rest)) + 1;
      for (var k = 0; k < ch.idx.length; k++) {
        var p = P[ch.idx[k]]; list.push({ p: p, ch: ci, k: k, n: ch.idx.length, net: ch.net, gap: gap, skip: skip });
      }
    });
    list.forEach(function (e, i) { var key = Math.floor(e.p.x / cell) * 8192 + Math.floor(e.p.y / cell), a = H.get(key); if (!a) H.set(key, a = []); a.push(i); });
    var load = 0;
    for (var i = 0; i < list.length; i++) {
      var A = list[i], cx = Math.floor(A.p.x / cell), cy = Math.floor(A.p.y / cell);
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
        var g = H.get((cx + dx) * 8192 + cy + dy); if (!g) continue;
        for (var q = 0; q < g.length; q++) {
          var j = g[q]; if (j <= i) continue; var B = list[j];
          if (B.net !== A.net || A.p === B.p) continue;
          if (A.ch === B.ch) { if (Math.abs(A.k - B.k) <= A.skip) continue; }
          else if (A.k < A.skip || A.k > A.n - 1 - A.skip || B.k < B.skip || B.k > B.n - 1 - B.skip) continue; // near a shared joint
          var need = Math.max(A.gap, B.gap), ex = B.p.x - A.p.x, ey = B.p.y - A.p.y, d = Math.hypot(ex, ey);
          if (d >= need) continue; if (d < 1e-9) { ex = 1; ey = 0; d = 1e-9; }
          var ws = A.p.w + B.p.w; if (!ws) continue; var lam = (need - d) / d / ws;
          A.p.x -= ex * lam * A.p.w; A.p.y -= ey * lam * A.p.w; B.p.x += ex * lam * B.p.w; B.p.y += ey * lam * B.p.w; load += need - d;
        }
      }
    }
    return load;
  }

  function turn(P, ch, k) {
    var a = P[ch.idx[k - 1]], p = P[ch.idx[k]], b = P[ch.idx[k + 1]], ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y, lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-6 || lv < 1e-6) return 0;
    return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv))));
  }

  function noisePass(W, chs) {
    var P = W.P, amp = W.nd.noise;
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i];
      if (chainLen(W, ch) > 0.995 * ch.rest * (ch.idx.length - 1)) continue; // only a rope that is short of its cut length gets nudged
      if (ch.seed == null) ch.seed = rnd(W) < 0 ? -1 : 1;
      var n = ch.idx.length;
      for (var k = 1; k + 1 < n; k++) {
        var a = P[ch.idx[k - 1]], p = P[ch.idx[k]], b = P[ch.idx[k + 1]]; if (!p.w) continue;
        var l1 = Math.hypot(p.x - a.x, p.y - a.y), l2 = Math.hypot(b.x - p.x, b.y - p.y), comp = 1 - (l1 + l2) / (2 * ch.rest);
        if (comp < 0.01) continue; // only the compressed stretch
        if (turn(P, ch, k) > 0.02 || (k > 1 && turn(P, ch, k - 1) > 0.02) || (k + 2 < n && turn(P, ch, k + 1) > 0.02)) continue; // and only while it is still straight
        // one smooth bump along the chain, same side every frame: it seeds a single buckle, not a zigzag
        var tx = b.x - a.x, ty = b.y - a.y, tl = Math.hypot(tx, ty) || 1, m = ch.seed * amp * ch.rest * Math.sin(Math.PI * k / (n - 1)) * Math.min(1, comp * 10);
        p.x += -ty / tl * m; p.y += tx / tl * m;
      }
    }
  }

  N.hooks = function (W) {
    var chs = ropeChains(W), nd = W.nd;
    return {
      pre: function (W, it) {
        if (!chs.length) return;
        if (it === 0) noisePass(W, chs);
        for (var r = 0; r < nd.ropeIters; r++) { distancePass(W, chs); for (var q = 0; q < nd.bendIters; q++) { smoothPass(W, chs, nd.smooth); bendPass(W, chs, 1, 1); } }
        nd.selfLoad = selfPass(W, chs);
      },
      post: function (W, it, cleanup) { // after the core's distance and contact pass: bend again so the rope comes out smooth
        if (cleanup || !chs.length) return;
        for (var q = 0; q < nd.bendIters; q++) bendPass(W, chs, 1, 1);
      }
    };
  };

  N.step = function (W, dt) {
    N.payOut(W, dt || 1 / 60);
    BC.step(W, N.hooks(W));
  };

  // readouts: tightest bend (mm), compressed segments, slack that does not fit (mm), worst stretch (fraction)
  N.stats = function (W) {
    var P = W.P, out = { rTight: Infinity, rAt: null, comp: [], sharp: [], noFit: 0, stretch: 0, stretchChain: null, perNet: {} };
    W.chains.forEach(function (ch) {
      if (ch.mode !== 'rope') return;
      var L = chainLen(W, ch), R = ch.rest * (ch.idx.length - 1);
      if (R > 0.05) { var st = L / R - 1; if (st > out.stretch) { out.stretch = st; out.stretchChain = ch; } }
      if (R - L > 0) out.noFit += R - L;
      for (var k = 0; k + 1 < ch.idx.length; k++) {
        var a = P[ch.idx[k]], b = P[ch.idx[k + 1]], d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d < ch.rest * 0.85) out.comp.push([a, b, 1 - d / ch.rest, ch.r]);
        if (k > 0) {
          var o = P[ch.idx[k - 1]], ux = a.x - o.x, uy = a.y - o.y, vx = b.x - a.x, vy = b.y - a.y, lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
          if (lu < 1e-6 || lv < 1e-6) continue;
          var th = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv))));
          if (th < 1e-4) continue;
          var r = (lu + lv) / 2 / (2 * Math.sin(th / 2));
          if (W.nd.mode[ch.net] !== 'band' && r < W.nd.rmin * 0.98) out.sharp.push([o, a, b, ch.r]);
          if (r < out.rTight && W.nd.mode[ch.net] === 'match') { out.rTight = r; out.rAt = a; }
        }
      }
    });
    return out;
  };

  // worst stretch over rope chains tied to the driver (an end anchored on the dragged part, or containing the held particle)
  function attachedStretch(W, drv) {
    var best = { st: 0, ch: null };
    W.chains.forEach(function (c) {
      if (c.mode !== 'rope' || c.idx.length < 2) return;
      var e0 = W.P[c.idx[0]], e1 = W.P[c.idx[c.idx.length - 1]], tied;
      if (drv.part != null) tied = (e0.kind === 'anchor' && e0.part === drv.part) || (e1.kind === 'anchor' && e1.part === drv.part);
      else tied = c.idx.indexOf(drv.particle) >= 0;
      if (!tied) return;
      var R = c.rest * (c.idx.length - 1); if (R < 0.05) return;
      var st = chainLen(W, c) / R - 1; if (st > best.st) best = { st: st, ch: c };
    });
    return best;
  }

  // 'settling' until the board has been quiet for a second, then 'at rest'
  N.restState = function (W) { var nd = W.nd; return !nd.ready ? 'settling' : payPending(W) ? 'paying out' : (nd.quiet || 0) >= 1 ? 'at rest' : 'settling'; };

  function payPending(W) { return W.chains.some(function (c) { return c.mode === 'rope' && c.target != null && Math.abs(c.target - c.rest * (c.idx.length - 1)) >= 0.003; }); }
  N.wake = function (W, n) { W.nd.wake = Math.max(W.nd.wake || 0, n || 60); };

  N.snapshot = function (W) { return { core: BC.snapshot(W), rest: W.chains.map(function (c) { return c.rest; }) }; };
  N.restore = function (W, s) { BC.restore(W, s.core); s.rest.forEach(function (r, i) { W.chains[i].rest = r; }); };

  /* One frame: move the driver (a part or a rope particle held at w = 0) toward its target by a bounded step,
   * relax, measure. Roll back on a measured clearance violation, or when a rope would stretch more than 2 %
   * (the rope is taut: the part stops at the end of its rope). drv = {part: i | particle: i, tx, ty, vmax mm/s}. */
  N.frame = function (W, dt, drv) {
    var nd = W.nd; dt = Math.min(dt || 1 / 60, 1 / 30);
    if (!nd.ready) { // settle on screen: bands relax with no driver and no roll-back, then the floor is set and ropes are cut
      BC.step(W); nd.settleSteps++;
      if (BC.lastMove(W) < 3e-3 || nd.settleSteps > 150) {
        BC.setFloor(W); nd.ready = true;
        nd.pending.forEach(function (q) { N.setNet(W, q[0], q[1]); }); nd.pending = [];
        nd.snap = N.snapshot(W);
      }
      nd.stats = N.stats(W); nd.meas = BC.measure(W);
      return { stats: nd.stats, meas: nd.meas, moved: 0, settling: true };
    }
    if (!nd.snap) nd.snap = N.snapshot(W);
    var pending = payPending(W);
    // sleep at rest: nothing driven, nothing paying out, nothing moved last step
    if (!drv && !pending && !(nd.wake > 0) && BC.lastMove(W) < 3e-3 && nd.stats) { nd.quiet = (nd.quiet || 0) + dt; nd.taut = false; nd.blocked = false; nd.block = null; return { stats: nd.stats, meas: nd.meas, moved: 0, asleep: true }; }
    if (nd.wake > 0) nd.wake--;
    nd.taut = false; nd.blocked = false;
    var now = function () { return typeof performance !== 'undefined' ? performance.now() : Date.now(); };
    var t0 = now(), moved = 0, s, m, o = drv ? (drv.part != null ? W.parts[drv.part] : W.P[drv.particle]) : null;
    var floor = W.floor; // = min(rule, clearance of the settled board) - 0.002 (BodiesCore.setFloor)
    function judge(stepMoved) {
      s = N.stats(W); m = BC.measure(W);
      // taut: some rope is stretched past 2 % and this step made it worse (an anchor pulling it, or a part body pushing it off its path)
      var att = drv ? attachedStretch(W, drv) : { st: 0, ch: null };
      if (s.stretch > att.st) att = { st: s.stretch, ch: s.stretchChain };
      return { bad: m.clr < floor || m.court > 0.005, taut: stepMoved > 0 && att.st > 0.02 && att.st > (nd.lastStretch || 0) + 1e-5, ch: att.ch, st: att.st };
    }
    do {
      var stepMoved = 0;
      if (drv) { // the driver moves at most 0.08 mm per core step (the core's hash slack is 0.2 mm)
        var dx = drv.tx - o.x, dy = drv.ty - o.y, d = Math.hypot(dx, dy), st = Math.min(d, 0.08);
        if (d > 1e-4) { o.x += dx / d * st; o.y += dy / d * st; stepMoved = st; }
      }
      N.step(W, dt);
      var j = judge(stepMoved);
      // a failed measurement gets up to 4 more solver steps with the driver held, before the roll-back
      for (var q = 0; q < 4 && (j.bad || j.taut); q++) { N.step(W, dt); j = judge(stepMoved); }
      if (j.bad || j.taut) {
        nd.rej = m; N.restore(W, nd.snap); s = N.stats(W); m = BC.measure(W);
        if (j.bad) { nd.rolled = (nd.rolled || 0) + 1; nd.blocked = true; nd.block = { at: nd.rej.at, clr: nd.rej.clr, kind: nd.rej.kind, a: nd.rej.a && nd.rej.a.net, b: nd.rej.b && nd.rej.b.net, court: nd.rej.court, courtPair: nd.rej.courtPair }; }
        if (j.taut) { nd.taut = true; nd.tautChain = j.ch; }
        break;
      }
      moved += stepMoved; nd.block = null;
      nd.snap = N.snapshot(W); nd.lastStretch = j.st;
    } while (drv && stepMoved > 0 && Math.hypot(drv.tx - o.x, drv.ty - o.y) > 1e-3 && now() - t0 < 10);
    nd.frames = (nd.frames || 0) + 1;
    nd.stats = s; nd.meas = m;
    // quiet time: how long the board has moved less than the sleep threshold (3e-3 mm per step) with nothing driven or paying out
    nd.quiet = !drv && !payPending(W) && BC.lastMove(W) < 3e-3 ? (nd.quiet || 0) + dt : 0;
    return { stats: s, meas: m, moved: moved };
  };

  root.NOODLE = N;
  if (typeof module !== 'undefined' && module.exports) module.exports = N;
})(typeof window !== 'undefined' ? window : globalThis);
