/* shove.js: demo 02 shove-all, the model on top of bodies-core.js (left unedited).
 * A trace head drawn by hand pushes traces, traces push pads, pads carry their parts.
 * Measure-then-roll-back every substep: a frame that breaks the rule is undone, so a blocked driver stalls.
 * Classic script (window.Shove) and node (module.exports) for headless tests. Units mm. */
(function (root) {
  'use strict';
  var BC = root.BodiesCore || (typeof require !== 'undefined' ? require('./bodies-core.js') : null);
  var SH = {};

  SH.TRACE_W = 4;        // inverse mass of trace, junction and via particles
  SH.HEAD_W = 0.02;       // inverse mass of the head while the solver runs (it moves kinematically first)
  SH.IC_W = 0.5;         // inverse weight of ICs
  SH.STEP = 0.1;         // mm the driver moves per substep
  SH.RETRY = 6;          // extra solver steps with the driver held before a failed step is rolled back
  SH.YIELD = 0.4;        // W.partYield
  SH.TOL = 0.002;        // mm below the rule the measurement tolerates before a roll-back
  SH.SPRING = 0.004;     // fraction of the offset to home pulled back per solver iteration
  SH.RIP = { qwiic: ['SDA', 'PU_SDA', 'PU_SCL'], esp32s3: ['GPIO38', 'GPIO40', 'GPIO42', 'GPIO46'] };

  /** cost-to-move scale: pinned 0, connectors and holes 0, ICs 0.2, passives 1 */
  SH.weightOf = function (ref) {
    if (/^(J|H|MH|TP|SW|BT|USB|CN|P)\d/.test(ref)) return 0;
    if (/^(U|IC|Q|Y|X)\d/.test(ref)) return SH.IC_W;
    return 1;
  };

  function find(uf, a) { while (uf[a] !== a) { uf[a] = uf[uf[a]]; a = uf[a]; } return a; }

  /** board: a deep copy (it is stripped in place). LAB: the kit (for stripCopper and connectivity). */
  SH.create = function (board, LAB, boardName) {
    var S_stick;
    var names = SH.RIP[boardName] || [], rip = [];
    names.forEach(function (n) { if (board.netByName && board.netByName[n] != null) rip.push(board.netByName[n]); else board.nets.forEach(function (nn, i) { if (nn.name === n) rip.push(i); }); });
    LAB.stripCopper(board, { nets: rip });
    var conn = LAB.connectivity(board);
    var W = BC.build(board, { keepContacts: true, iters: 6 });
    S_stick = W.stick; W.partYield = SH.YIELD; W.padSkin = 0; W.skin = 0.001;
    W.parts.forEach(function (p) { p.wt = SH.weightOf(p.ref); p.pinned = p.wt === 0; p.w = p.wt; });
    var S = {
      W: W, board: board, rip: rip, LAB: LAB, island: conn.padIsland.slice(), uf: {}, rolled: 0, frames: 0, retries: 0, saved: 0, stick0: S_stick,
      driver: null, chain: null, head: -1, stall: 0, stallInfo: null, fail: null, spring: true,
      awake: 60, quiet: 0, msg: '', committed: 0, routes: [], anch: []
    };
    S.island.forEach(function (k) { S.uf[k] = k; });
    W.chains.forEach(function (c) { c.old = true; });
    W.P.forEach(function (p) { if (p.kind === 't' || p.kind === 'junction') p.w = SH.TRACE_W; });
    SH.freeze(S, W.chains);
    SH.carryStubs(S);
    W.chains.forEach(function (c) { var a = W.P[c.idx[0]], b = W.P[c.idx[c.idx.length - 1]]; c.end0 = Math.hypot(b.x - a.x, b.y - a.y); });
    S.m = BC.measure(W); S.mGood = S.m;
    W.floor = Math.min(W.c, S.m.clr) - SH.TOL; // existing traces keep their drawn shape (no settle needed): floor from the board as loaded
    S.snap = BC.snapshot(W);
    return S;
  };

  /** make chains shape-keeping: interior particles get no band tension; a Laplacian pulls them to their present shape */
  SH.freeze = function (S, chains) {
    var W = S.W, P = W.P;
    chains.forEach(function (c) {
      c.old = true;
      c.idx.forEach(function (i) { var p = P[i]; if (p.w > 0 && p.nb.length >= 2) p.rope = true; });
    });
    P.forEach(function (p) {
      if (!p.rope) return;
      var mx = 0, my = 0; for (var k = 0; k < p.nb.length; k++) { mx += P[p.nb[k]].x; my += P[p.nb[k]].y; }
      p.ox = p.x - mx / p.nb.length; p.oy = p.y - my / p.nb.length; p.sig = p.nb.length * 1e7; for (var k2 = 0; k2 < p.nb.length; k2++) p.sig += p.nb[k2];
    });
  };

  function restShape(P, p, sig) {
    var mx = 0, my = 0; for (var k = 0; k < p.nb.length; k++) { mx += P[p.nb[k]].x; my += P[p.nb[k]].y; }
    p.ox = p.x - mx / p.nb.length; p.oy = p.y - my / p.nb.length; p.sig = sig;
  }
  /* Override of a core behaviour: in bodies-core an anchor particle collides with the other pads of its own part, and
   * with partYield > 0 it pushes its own part, which carries the anchor along: the part walks off by itself (0.43 mm
   * in one frame on qwiic U1). Anchors are taken out of the particle collision pass and placed on their pads here. */
  function placeAnchors(S) {
    var W = S.W;
    for (var i = 0; i < S.anch.length; i++) {
      var p = S.anch[i], pt = W.parts[p.part], c = Math.cos(pt.th), s = Math.sin(pt.th);
      p.x = pt.x + p.lx * c - p.ly * s; p.y = pt.y + p.lx * s + p.ly * c;
    }
  }
  /* A part carries its stubs: a chain from one of its pad anchors to a via that nothing else joins (a stub to a plane,
   * e.g. a decoupling cap's ground via), under SH.STUB_MAX mm long, rides rigidly with the part (w = 0, placed from
   * the part pose like an anchor). Other copper pressing on a carried stub pushes the part, scaled by partYield. */
  SH.STUB_MAX = 2.5;
  SH.carryStubs = function (S) {
    var W = S.W, P = W.P; S.carried = []; S.stubs = 0;
    W.chains.forEach(function (c) {
      var a = P[c.idx[0]], b = P[c.idx[c.idx.length - 1]], anc = null, via = null;
      if (a.kind === 'anchor' && b.kind === 'via') { anc = a; via = b; } else if (b.kind === 'anchor' && a.kind === 'via') { anc = b; via = a; }
      if (!anc || via.nb.length !== 1) return;
      var L = 0; for (var k = 0; k + 1 < c.idx.length; k++) L += Math.hypot(P[c.idx[k + 1]].x - P[c.idx[k]].x, P[c.idx[k + 1]].y - P[c.idx[k]].y);
      if (L > SH.STUB_MAX) return;
      var part = W.parts[anc.part]; c.mode = 'rope'; c.carried = anc.part; S.stubs++;
      c.idx.forEach(function (i) {
        var q = P[i]; if (q === anc) return;
        q.cpart = anc.part; q.clx = q.x - part.x; q.cly = q.y - part.y; q.w = 0; q.rope = false; S.carried.push(q);
      });
    });
  };
  function placeCarried(S) {
    var W = S.W, L = S.carried; if (!L) return;
    for (var i = 0; i < L.length; i++) { var q = L[i], pt = W.parts[q.cpart]; q.x = pt.x + q.clx; q.y = pt.y + q.cly; }
  }
  // contacts on carried copper: split the correction between the other particle and the carrying part
  function pushCarried(S) {
    var W = S.W, P = W.P, H = W.hash; if (!H || !S.carried.length) return;
    for (var i = 0; i < P.length; i++) {
      var p = P[i]; if (!p.alive || !p.w || p.cpart != null) continue;
      var cell = H.get(Math.floor(p.x) * 8192 + Math.floor(p.y)); if (!cell) continue;
      for (var k = 0; k < cell.length; k++) {
        var sg = cell[k]; if (sg.pad) continue;
        var a = sg.a, b = sg.b, cp = a.cpart != null ? a.cpart : b.cpart; if (cp == null) continue;
        if (sg.net === p.net && p.net !== 0) continue;
        if (W.exempt[(sg.net < p.net ? sg.net + ',' + p.net : p.net + ',' + sg.net)]) continue;
        if (p.layer >= 0 && sg.layer >= 0 && p.layer !== sg.layer) continue;
        var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
        var qx = a.x + dx * t, qy = a.y + dy * t, nx = p.x - qx, ny = p.y - qy, d = Math.hypot(nx, ny), need = p.r + sg.r + W.c + W.skin;
        if (d >= need || d < 1e-9) continue; nx /= d; ny /= d;
        var part = W.parts[cp], pw = part.w * W.partYield, ws = p.w + pw, pen = need - d, lam = pen / ws;
        if (W.cap && lam * Math.max(p.w, pw) > W.cap) lam = W.cap / Math.max(p.w, pw);
        p.x += nx * lam * p.w; p.y += ny * lam * p.w; part.x -= nx * lam * pw; part.y -= ny * lam * pw;
        part.load += pen; if (W.keepContacts) W.contacts.push({ kind: 'trace-stub', a: p, b: part, x: qx, y: qy, pen: pen });
      }
    }
  }
  // a kept-shape trace whose ends were pushed closer together than it was drawn goes slack: let it pull taut (band)
  // instead of buckling into its neighbours. Only shortening releases it; the drawn shape is kept otherwise.
  function slacken(S) {
    var W = S.W, P = W.P;
    for (var i = 0; i < W.chains.length; i++) {
      var c = W.chains[i]; if (!c.old || c.slack || c.carried != null || c.end0 == null) continue;
      var a = P[c.idx[0]], b = P[c.idx[c.idx.length - 1]];
      if (Math.hypot(b.x - a.x, b.y - a.y) < c.end0 - 0.15) { c.slack = true; for (var k = 0; k < c.idx.length; k++) { var q = P[c.idx[k]]; if (q.w > 0 && q.kind === 't') q.rope = false; } }
    }
  }
  // carried vias against chords of other nets: a rigid via sitting between two particles would otherwise cut the chord
  function viaChords(S) {
    var W = S.W, H = W.hash; if (!H) return;
    for (var i = 0; i < S.carried.length; i++) {
      var v = S.carried[i]; if (v.kind !== 'via' || !v.alive) continue;
      var cell = H.get(Math.floor(v.x) * 8192 + Math.floor(v.y)); if (!cell) continue;
      for (var k = 0; k < cell.length; k++) {
        var sg = cell[k]; if (sg.pad || sg.a === sg.b || (sg.net === v.net && v.net !== 0)) continue;
        var a = sg.a, b = sg.b; if (a.cpart != null || b.cpart != null || (!a.w && !b.w)) continue;
        if (W.exempt[(sg.net < v.net ? sg.net + ',' + v.net : v.net + ',' + sg.net)]) continue;
        var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((v.x - a.x) * dx + (v.y - a.y) * dy) / l2));
        if (t <= 0.02 || t >= 0.98) continue; // ends are particles: handled by the particle pass
        var qx = a.x + dx * t, qy = a.y + dy * t, nx = qx - v.x, ny = qy - v.y, d = Math.hypot(nx, ny), need = v.r + sg.r + W.c + W.skin;
        if (d >= need || d < 1e-9) continue; nx /= d; ny /= d;
        var part = W.parts[v.cpart], pw = part.w * W.partYield, wa = a.w * (1 - t), wb = b.w * t, ws = wa * (1 - t) + wb * t + pw; if (ws < 1e-9) continue;
        var pen = need - d, lam = Math.min(pen / ws, W.cap || 1);
        a.x += nx * lam * wa; a.y += ny * lam * wa; b.x += nx * lam * wb; b.y += ny * lam * wb; part.x -= nx * lam * pw; part.y -= ny * lam * pw;
      }
    }
  }
  function endStep(S) { placeAnchors(S); placeCarried(S); for (var i = 0; i < S.anch.length; i++) S.anch[i].alive = true; }
  /* Override for a core bug (bodies-core of 17:17): in step(), the trace-against-trace correction sits behind a
   * line comment ("// a short lever arm would launch the free end p.x += ..."), so traces pass through each other in
   * the solve and only the measurement catches it. When that text is present this pass does the same contact after
   * each iteration, with the core's own weights and per-iteration cap. It turns itself off once the core is fixed. */
  SH.coreTraceBug = !!(BC && /launch the free end p\.x \+=/.test(BC.step.toString()));
  function traceTrace(S) {
    var W = S.W, P = W.P, H = W.hash; if (!H) return;
    for (var i = 0; i < P.length; i++) {
      var p = P[i]; if (!p.alive) continue;
      var cell = H.get(Math.floor(p.x) * 8192 + Math.floor(p.y)); if (!cell) continue;
      for (var k = 0; k < cell.length; k++) {
        var sg = cell[k]; if (sg.pad) continue;
        if ((sg.net === p.net && p.net !== 0) || sg.a === p || sg.b === p) continue;
        if (W.exempt[(sg.net < p.net ? sg.net + ',' + p.net : p.net + ',' + sg.net)]) continue;
        if (p.layer >= 0 && sg.layer >= 0 && p.layer !== sg.layer) continue;
        var a = sg.a, b = sg.b, dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        var t = l2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
        var qx = a.x + dx * t, qy = a.y + dy * t, nx = p.x - qx, ny = p.y - qy, d = Math.hypot(nx, ny), need = p.r + sg.r + W.c + W.skin;
        if (d >= need) continue;
        if (d < 1e-9) { nx = -dy; ny = dx; d = Math.hypot(nx, ny); if (d < 1e-9) { nx = 1; ny = 0; d = 1; } nx /= d; ny /= d; d = 0; } else { nx /= d; ny /= d; }
        var pen = need - d, wa = a.w * (1 - t), wb = a === b ? 0 : b.w * t, ws = p.w + wa * (1 - t) + wb * t; if (ws < 1e-9) continue;
        var lam = pen / ws, big = lam * Math.max(p.w, wa, wb); if (W.cap && big > W.cap) lam *= W.cap / big;
        p.x += nx * lam * p.w; p.y += ny * lam * p.w; a.x -= nx * lam * wa; a.y -= ny * lam * wa; if (a !== b) { b.x -= nx * lam * wb; b.y -= ny * lam * wb; }
      }
    }
  }
  function hooks(S) {
    var W = S.W, P = W.P;
    return {
      pre: function (W_, it) {
        var i, p, k;
        if (it === 0) {
          S.anch.length = 0;
          for (i = 0; i < P.length; i++) {
            p = P[i]; if (!p.alive) continue;
            // anchors sit out of the collision pass (see placeAnchors); they are placed on their pads here instead
            if (p.kind === 'anchor') { p.alive = false; S.anch.push(p); continue; }
            if ((p.kind === 't' || p.kind === 'junction') && p.cpart == null && p.w !== SH.TRACE_W) p.w = SH.TRACE_W;
            if (p.rope) { var sig = p.nb.length * 1e7; for (k = 0; k < p.nb.length; k++) sig += p.nb[k]; if (sig !== p.sig) restShape(P, p, sig); }
          }
        }
        placeAnchors(S); placeCarried(S); pushCarried(S); viaChords(S);
        if (it === 0) slacken(S);
        // shape-keeping Laplacian on frozen chains: zero force at the drawn shape, smooth bending when pushed
        for (i = 0; i < P.length; i++) {
          p = P[i]; if (!p.alive || !p.rope || !p.w || p.nb.length < 2) continue;
          var mx = 0, my = 0; for (k = 0; k < p.nb.length; k++) { mx += P[p.nb[k]].x; my += P[p.nb[k]].y; }
          p.x += (mx / p.nb.length + (p.ox || 0) - p.x) * W.tension; p.y += (my / p.nb.length + (p.oy || 0) - p.y) * W.tension;
        }
      },
      post: function (W_, it, cleanup) {
        if (SH.coreTraceBug) traceTrace(S);
        if (!S.spring || cleanup) return;
        for (var i = 0; i < W.parts.length; i++) {
          var pt = W.parts[i]; if (!pt.w || pt === S.held) continue;
          pt.x += (pt.x0 - pt.x) * SH.SPRING; pt.y += (pt.y0 - pt.y) * SH.SPRING;
        }
      }
    };
  }

  function clampTarget(S, x, y, r) {
    var w = S.W.wall0, m = r + S.W.edge + 0.02;
    return [Math.max(w.x0 + m, Math.min(w.x1 - m, x)), Math.max(w.y0 + m, Math.min(w.y1 - m, y))];
  }

  /** pad index under (x,y) using moved pad geometry, or -1 */
  SH.padAt = function (S, x, y, filter) {
    var W = S.W;
    for (var i = W.pads.length - 1; i >= 0; i--) {
      var pd = W.pads[i]; if (Math.hypot(pd.x - x, pd.y - y) > pd.rad + 0.01) continue;
      if (BC.inPoly(x, y, pd.wp) && (!filter || filter(pd, i))) return i;
    }
    return -1;
  };
  SH.partAt = function (S, x, y) {
    var best = -1, ba = Infinity;
    S.W.parts.forEach(function (p, i) {
      var h = p.wh || BC.worldHull(p); if (!BC.inPoly(x, y, h)) return;
      var a = 0; for (var k = 0, j = h.length - 1; k < h.length; j = k++) a += (h[j][0] + h[k][0]) * (h[j][1] - h[k][1]);
      a = Math.abs(a); if (a < ba) { ba = a; best = i; }
    });
    return best;
  };

  SH.islandOf = function (S, pad) { return find(S.uf, S.island[pad]); };
  SH.netOpen = function (S, net) {
    var pads = S.board.nets[net].pads, r = SH.islandOf(S, pads[0]);
    for (var i = 1; i < pads.length; i++) if (SH.islandOf(S, pads[i]) !== r) return true;
    return false;
  };
  /** airwires of the ripped nets between islands, from the moved pad positions (Kruskal) */
  SH.airwires = function (S) {
    var out = [], W = S.W;
    S.rip.forEach(function (net) {
      var pads = S.board.nets[net].pads, e = [], par = {};
      pads.forEach(function (p) { var k = SH.islandOf(S, p); par[k] = k; });
      if (Object.keys(par).length < 2) return;
      for (var a = 0; a < pads.length; a++) for (var b = a + 1; b < pads.length; b++) {
        var A = W.pads[pads[a]], B = W.pads[pads[b]]; if (SH.islandOf(S, pads[a]) === SH.islandOf(S, pads[b])) continue;
        e.push([Math.hypot(A.x - B.x, A.y - B.y), pads[a], pads[b]]);
      }
      e.sort(function (x, y) { return x[0] - y[0]; });
      e.forEach(function (ed) {
        var ra = find(par, SH.islandOf(S, ed[1])), rb = find(par, SH.islandOf(S, ed[2])); if (ra === rb) return; par[ra] = rb;
        var A = W.pads[ed[1]], B = W.pads[ed[2]]; out.push({ net: net, ax: A.x, ay: A.y, bx: B.x, by: B.y, len: ed[0], pa: ed[1], pb: ed[2] });
      });
    });
    return out;
  };

  /** begin a trace on pad pi: anchor on the pad, head on top of it */
  SH.startTrace = function (S, pi) {
    var W = S.W, pd = W.pads[pi], board = S.board, net = pd.net, layer = -1, li;
    for (li = 0; li < board.layers.length; li++) if (pd.mask >> li & 1) { layer = li; break; }
    var nc = board.netclasses && board.netclasses[board.nets[net].class], w = (nc && nc.track) || board.rules.track || 0.25, r = w / 2;
    var part = W.parts[pd.part];
    function add(kind, wt) { W.P.push({ id: W.P.length, x: pd.x, y: pd.y, r: r, w: wt, net: net, layer: layer, kind: kind, alive: true, pad: -1, lx: 0, ly: 0, nb: [], load: 0, x0: pd.x, y0: pd.y }); return W.P.length - 1; }
    var a = add('anchor', 0); var A = W.P[a]; A.pad = pi; A.part = pd.part; A.lx = pd.lx; A.ly = pd.ly;
    var h = add('head', 0);
    var ch = { net: net, layer: layer, r: r, idx: [a, h], mode: 'band', len0: 0, rest: W.spacing, fresh: true, startPad: pi };
    W.chains.push(ch); BC.linkNeighbors(W);
    S.chain = ch; S.head = h; S.path = []; S.driver = { kind: 'head', tx: pd.x, ty: pd.y }; S.pending = -1; S.stall = 0; S.stallInfo = null; S.msg = '';
    S.snap = BC.snapshot(W); S.awake = 60;
    return ch;
  };
  SH.aim = function (S, x, y) {
    if (!S.driver) return; S.driver.tx = x; S.driver.ty = y; S.awake = 60;
    // the head follows the path the hand drew, not the straight line to the cursor
    var path = S.path || (S.path = []), last = path.length ? path[path.length - 1] : (S.head >= 0 ? [S.W.P[S.head].x, S.W.P[S.head].y] : null);
    if (S.driver.kind === 'head' && last && Math.hypot(x - last[0], y - last[1]) > 0.25) path.push([x, y]);
  };
  function removeChain(S, ch) {
    var W = S.W, i = W.chains.indexOf(ch); if (i < 0) return;
    ch.idx.forEach(function (k) { W.P[k].alive = false; });
    W.chains.splice(i, 1); BC.linkNeighbors(W);
  }
  /** pointer released with the trace in hand: commit on a same-net pad (the head finishes its run first), else cancel */
  SH.SNAP = 0.6; // mm beyond the pad outline: release inside this ring, or a head inside it, picks the pad
  /** valid destination pads for the trace in hand (same net, other island, shared layer), live positions */
  SH.targets = function (S) {
    var ch = S.chain; if (!ch) return [];
    var out = [], start = ch.startPad, W = S.W, isl = SH.islandOf(S, start);
    S.board.nets[ch.net].pads.forEach(function (i) { var pd = W.pads[i]; if (i !== start && (pd.mask >> ch.layer & 1) && SH.islandOf(S, i) !== isl) out.push(i); });
    return out;
  };
  function nearestTarget(S, x, y, reach) {
    var best = -1, bd = Infinity;
    SH.targets(S).forEach(function (i) { var d = BC.polyDist(x, y, S.W.pads[i].wp).d; if (d <= reach && d < bd) { bd = d; best = i; } });
    return best;
  }
  SH.release = function (S, x, y) {
    var ch = S.chain; if (!ch) return;
    var net = ch.net, start = ch.startPad, W = S.W;
    var h = W.P[S.head], pi = nearestTarget(S, x, y, SH.SNAP); if (pi < 0) pi = nearestTarget(S, h.x, h.y, SH.SNAP);
    if (pi < 0) { SH.cancel(S, 'released off a pad of ' + S.board.nets[net].name + ': trace dropped'); return; }
    S.pending = pi; S.pendingFrames = 0;
  };
  SH.cancel = function (S, msg) {
    if (!S.chain) return;
    removeChain(S, S.chain); S.chain = null; S.head = -1; S.driver = null; S.pending = -1; S.stall = 0; S.stallInfo = null;
    S.snap = BC.snapshot(S.W); S.msg = msg || ''; S.awake = 60;
  };
  function commit(S) {
    var W = S.W, ch = S.chain, h = W.P[S.head], pd = W.pads[S.pending], part = W.parts[pd.part];
    h.kind = 'anchor'; h.w = 0; h.pad = S.pending; h.part = pd.part; h.lx = h.x - part.x; h.ly = h.y - part.y;
    var a = SH.islandOf(S, ch.startPad), b = SH.islandOf(S, S.pending); S.uf[a] = b;
    ch.fresh = false; ch.settle = true; S.routes.push(ch); S.committed++;
    S.msg = S.board.nets[ch.net].name + ': ' + SH.padName(S, ch.startPad) + ' to ' + SH.padName(S, S.pending) + ' committed';
    S.chain = null; S.head = -1; S.driver = null; S.pending = -1; S.stall = 0; S.stallInfo = null;
    S.snap = BC.snapshot(W); S.awake = 120;
  }
  SH.padName = function (S, i) { var pd = S.W.pads[i]; return S.W.parts[pd.part].ref + '.' + pd.num; };

  SH.grab = function (S, pi) {
    var p = S.W.parts[pi]; S.held = p; p.w = 0; S.driver = { kind: 'part', tx: p.x, ty: p.y, ox: 0, oy: 0 }; S.awake = 60; S.stall = 0; S.stallInfo = null;
  };
  SH.aimPart = function (S, x, y) { if (S.driver && S.driver.kind === 'part') { S.driver.tx = x; S.driver.ty = y; S.awake = 60; } };
  SH.drop = function (S) {
    S.idleRej = 0;
    if (!S.held) return; S.held.w = S.held.pinned ? 0 : S.held.wt; S.held = null; S.driver = null; S.stall = 0; S.stallInfo = null; S.awake = 60;
  };
  SH.togglePin = function (S, pi) {
    S.idleRej = 0;
    var p = S.W.parts[pi]; p.pinned = !p.pinned; p.w = p.pinned ? 0 : (p.wt || 1); if (!p.pinned && !p.wt) p.wt = 1; S.awake = 60;
  };

  function describe(S, it) {
    if (!it) return '';
    var W = S.W;
    if (it.poly) { var pt = W.parts[it.part]; return pt.ref + (pt.pinned ? ' (pinned)' : pt.w === 0 && pt !== S.held ? ' (pinned)' : ''); }
    var n = S.board.nets[it.net]; return 'trace ' + (n ? n.name : '?');
  }

  /** one driver move + one solver step + measurement; rolls back if the measurement breaks the rule */
  function substep(S, H, moveDriver) {
    var W = S.W, d = S.driver, from = null;
    if (d && moveDriver) {
      if (d.kind === 'head') {
        var h = W.P[S.head], path = S.path || (S.path = []), gx = d.tx, gy = d.ty;
        while (path.length && (Math.hypot(path[0][0] - h.x, path[0][1] - h.y) < 0.12 || S.stall > 15)) { path.shift(); if (S.stall > 15) S.stall = 0; }
        if (path.length) { gx = path[0][0]; gy = path[0][1]; } else if (S.pending >= 0) { var pd = W.pads[S.pending]; gx = pd.x; gy = pd.y; }
        var t = clampTarget(S, gx, gy, h.r), dx = t[0] - h.x, dy = t[1] - h.y, L = Math.hypot(dx, dy), s = Math.min(L, SH.STEP);
        from = [h.x, h.y, L];
        if (L > 1e-6) { h.x += dx / L * s; h.y += dy / L * s; }
        h.w = SH.HEAD_W;
      } else {
        var p = S.held, hh = p.wh || BC.worldHull(p), ex0 = Infinity, ey0 = Infinity, ex1 = -Infinity, ey1 = -Infinity;
        hh.forEach(function (q) { ex0 = Math.min(ex0, q[0] - p.x); ey0 = Math.min(ey0, q[1] - p.y); ex1 = Math.max(ex1, q[0] - p.x); ey1 = Math.max(ey1, q[1] - p.y); });
        var wl = W.wall0, tx = Math.max(wl.x0 - ex0, Math.min(wl.x1 - ex1, d.tx)), ty = Math.max(wl.y0 - ey0, Math.min(wl.y1 - ey1, d.ty));
        var px = tx - p.x, py = ty - p.y, Lp = Math.hypot(px, py), sp = Math.min(Lp, SH.STEP);
        from = [p.x, p.y, Lp];
        if (Lp > 1e-6) { p.x += px / Lp * sp; p.y += py / Lp * sp; p.wh = BC.worldHull(p); }
      }
    }
    W.iters = d ? 12 : 6; W.stick = d ? 0 : S.stick0; // static friction off while driven: it resets the slow creep a squeeze needs
    BC.step(W, H); endStep(S);
    if (d && d.kind === 'head') W.P[S.head].w = 0;
    var m = BC.measure(W), fails = function (m) { return m.clr < W.floor || m.court > 0.005; };
    // give the solver time before rolling back: hold the driver where it is (w = 0) and relax up to SH.RETRY more steps
    if (fails(m) && d && from) {
      for (var r = 0; r < SH.RETRY && fails(m); r++) { BC.step(W, H); endStep(S); m = BC.measure(W); S.retries++; }
      if (!fails(m)) S.saved++;
    }
    if (fails(m)) {
      S.stallInfo = {
        contacts: W.contacts.filter(function (c) { return c.pen > 0.004; }).map(function (c) {
          var ax = c.a.x, ay = c.a.y, bx = c.b ? (c.b.pad === null ? (c.b.a.x + c.b.b.x) / 2 : c.b.x) : c.x, by = c.b ? (c.b.pad === null ? (c.b.a.y + c.b.b.y) / 2 : c.b.y) : c.y;
          return { kind: c.kind, x: c.x, y: c.y, pen: c.pen, ax: ax, ay: ay, bx: bx, by: by, pinA: c.a.hull ? c.a.w === 0 : false, pinB: c.b && c.b.hull ? c.b.w === 0 : false, refA: c.a.ref, refB: c.b && c.b.ref };
        }),
        at: m.at, clr: m.clr, court: m.court, courtPair: m.courtPair,
        who: m.court > 0.01 ? (m.courtPair || []).join(' against ') : describe(S, m.a) + ' against ' + describe(S, m.b)
      };
      BC.restore(W, S.snap);
      if (d) { S.rolled++; S.stall++; } else S.idleRej = (S.idleRej || 0) + 1; // idle (spring-back) rejects are not counted; 3 in a row put the world to sleep
      return false;
    }
    var mv = 0, sp = S.snap.parts, sP = S.snap.P, i;
    for (i = 0; i < W.parts.length; i++) mv = Math.max(mv, Math.abs(W.parts[i].x - sp[i][0]) + Math.abs(W.parts[i].y - sp[i][1]));
    for (i = 0; i < sP.length; i++) { var q = W.P[i]; if (q.alive) mv = Math.max(mv, Math.abs(q.x - sP[i][0]) + Math.abs(q.y - sP[i][1])); }
    S.lastMotion = mv;
    S.snap = BC.snapshot(W); S.m = m; S.mGood = m; if (!d) S.idleRej = 0;
    if (d && from) {
      var cur = d.kind === 'head' ? W.P[S.head] : S.held, nowL = Math.hypot((d.kind === 'head' ? clampTarget(S, d.tx, d.ty, cur.r || 0)[0] : d.tx) - cur.x, (d.kind === 'head' ? clampTarget(S, d.tx, d.ty, cur.r || 0)[1] : d.ty) - cur.y);
      var gained = from[2] - nowL;
      if (from[2] > 0.05 && gained < 0.15 * Math.min(from[2], SH.STEP)) S.stall++; else { S.stall = 0; S.stallInfo = null; }
      if (S.stall > 0 && !S.stallInfo) S.stallInfo = { contacts: loadedContacts(S), at: null, who: heldBy(S) };
      else if (S.stall > 0 && S.stall % 10 === 0) { S.stallInfo.contacts = loadedContacts(S); S.stallInfo.who = S.stallInfo.who || heldBy(S); }
    }
    return true;
  }
  function loadedContacts(S) {
    return S.W.contacts.filter(function (c) { return c.pen > 0.004; }).map(function (c) {
      var bx = c.b ? (c.b.pad === null ? (c.b.a.x + c.b.b.x) / 2 : c.b.x) : c.x, by = c.b ? (c.b.pad === null ? (c.b.a.y + c.b.b.y) / 2 : c.b.y) : c.y;
      return { kind: c.kind, x: c.x, y: c.y, pen: c.pen, ax: c.a.x, ay: c.a.y, bx: bx, by: by, pinA: c.a.hull ? c.a.w === 0 : false, pinB: c.b && c.b.hull ? c.b.w === 0 : false, refA: c.a.ref, refB: c.b && c.b.ref };
    });
  }
  function heldBy(S) {
    var names = {};
    S.W.contacts.forEach(function (c) {
      if (c.pen < 0.004) return;
      if (c.kind === 'part-wall') names['board edge'] = 1;
      [c.a, c.b].forEach(function (o) { if (o && o.hull && o.w === 0 && o !== S.held) names[o.ref + ' (pinned)'] = 1; });
    });
    var k = Object.keys(names); return k.length ? k.slice(0, 3).join(', ') : 'load spread over traces';
  }

  /** run substeps for up to budgetMs. now(): ms clock. */
  SH.frame = function (S, budgetMs, now) {
    now = now || function () { return Date.now(); };
    var t0 = now(), n = 0, H = S.H || (S.H = hooks(S)), W = S.W;
    S.frames++;
    if (!S.driver && S.awake <= 0) return 0;
    var maxN = S.driver ? 40 : 1;
    while (n < maxN) {
      var ok = substep(S, H, true); n++;
      if (S.driver && S.driver.kind === 'head' && S.pending >= 0) {
        var h = W.P[S.head], pd = W.pads[S.pending];
        S.pendingFrames++;
        if (BC.polyDist(h.x, h.y, pd.wp).d < h.r * 0.5) { commit(S); break; } // trace end copper overlaps the pad
        if (S.stall > 60) { SH.cancel(S, 'blocked before ' + SH.padName(S, S.pending) + ': ' + ((S.stallInfo && S.stallInfo.who) || '') + '; trace dropped'); break; }
      }
      if (!ok && S.driver) break; // a real roll-back: try again next frame
      if (now() - t0 > budgetMs) break;
      if (S.driver && S.driver.kind === 'head') { var hd = W.P[S.head], tg = clampTarget(S, S.driver.tx, S.driver.ty, hd.r); if (Math.hypot(hd.x - tg[0], hd.y - tg[1]) < 1e-3 && S.pending < 0 && !(S.path && S.path.length)) break; }
      if (S.driver && S.driver.kind === 'part' && Math.hypot(S.held.x - S.driver.tx, S.held.y - S.driver.ty) < 1e-3) break;
      if (S.stall > 0) break; // stalled: one attempt per frame is enough
    }
    if (!S.driver) {
      if ((S.lastMotion || 0) < 2e-4) S.quiet++; else S.quiet = 0;
      S.idle = (S.idle || 0) + 1;
      S.awake = S.quiet > 20 || S.idle > 180 || S.idleRej >= 3 ? 0 : Math.max(S.awake - 1, S.quiet ? 0 : 5);
      if (S.awake <= 0) { var fr = W.chains.filter(function (c) { return c.settle; }); if (fr.length) { fr.forEach(function (c) { c.settle = false; }); SH.freeze(S, fr); } }
    } else { S.quiet = 0; S.idle = 0; S.idleRej = 0; }
    return n;
  };

  SH.stats = function (S) {
    var W = S.W, moved = 0, tot = 0, max = 0, mref = '–';
    W.parts.forEach(function (p) { var d = Math.hypot(p.x - p.x0, p.y - p.y0); if (d > 0.05) moved++; tot += d; if (d > max) { max = d; mref = p.ref; } });
    var len = 0; if (S.chain) { var c = S.chain; for (var k = 0; k + 1 < c.idx.length; k++) len += Math.hypot(W.P[c.idx[k + 1]].x - W.P[c.idx[k]].x, W.P[c.idx[k + 1]].y - W.P[c.idx[k]].y); }
    var left = S.rip.filter(function (n) { return SH.netOpen(S, n); }).length;
    return { moved: moved, total: tot, max: max, maxRef: max > 0.005 ? mref : '–', len: len, left: left, rolled: S.rolled, clr: S.mGood.clr, at: S.mGood.at };
  };

  root.Shove = SH;
  if (typeof module !== 'undefined' && module.exports) module.exports = SH;
})(typeof window !== 'undefined' ? window : globalThis);
