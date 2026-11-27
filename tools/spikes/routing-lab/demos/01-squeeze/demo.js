// 01 squeeze: the board outline is a vise. Drag a wall in; parts shove, the real traces follow as taut bands,
// every frame is measured independently and rolled back if it breaks the rule. When the wall stalls, the loaded
// contacts and the chain of bodies between the walls are drawn and listed.
(function () {
  'use strict';
  const BC = window.BodiesCore;
  const STEP_MAX = 0.1, STEP_MIN = 0.004;    // wall step per solver step, mm
  const PART_STEP = 0.1;                     // held part step per solver step, mm
  const RELEASE_STEP = 0.1;                  // wall spring-back per frame, mm
  const EDGES = ['x0', 'x1', 'y0', 'y1'];
  const EDGE_NAME = { x0: 'left wall', x1: 'right wall', y0: 'top wall', y1: 'bottom wall' };
  const OPP = { x0: 'x1', x1: 'x0', y0: 'y1', y1: 'y0' };
  const OUTLINE = '#c9b458';
  const PIN_RE = /^(J|H|MH)\d/;   // connectors and mounting holes start pinned; test points and switches are free

  // ---------- helpers ----------
  function ext(part) { // world hull extents
    const h = part.wh || BC.worldHull(part); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of h) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return { x0, y0, x1, y1 };
  }
  // signed gap from a wall to a body interval, positive = inside the board
  function wallGap(e, wl, b) { return e === 'x0' ? b.x0 - wl.x0 : e === 'x1' ? wl.x1 - b.x1 : e === 'y0' ? b.y0 - wl.y0 : wl.y1 - b.y1; }
  function shiftFor(e, d) { return e === 'x0' ? [d, 0] : e === 'x1' ? [-d, 0] : e === 'y0' ? [0, d] : [0, -d]; }
  function area(wl) { return (wl.x1 - wl.x0) * (wl.y1 - wl.y0); }
  function sub(id, text) { const el = document.getElementById('tile-' + id); if (el) { const s = el.closest('.ax-tile').querySelector('.ax-sub'); if (s) s.textContent = text; } }

  function build(page) {
    const s = page.state, big = page.board.tracks.length > 400;
    const W = s.W = BC.build(page.board, { keepContacts: true, pinRe: PIN_RE });
    // relax the bands at load (they pull taut), then promise the clearance the relaxed board really has:
    // W.floor = min(rule, relaxed clearance) - 0.002 mm. Every later frame under it is rolled back.
    s.m = BC.settle(W, big ? 60 : 200);
    s.floor = W.floor; s.courtFloor = 0.005;
    s.snap = BC.snapshot(W); s.rolled = 0; s.tried = 0; s.step = STEP_MAX;
    s.area0 = area(W.wall0); s.len0 = W.len0; s.drag = null; s.release = false; s.settle = 30; s.jam = null; s.wallLoad = 0; s.hoverEdge = null;
    // pinned parts ride a wall once it reaches them: threshold per wall = min(gap at load, 0) so overhanging connectors keep their overhang
    W.parts.forEach(p => { p.wh = BC.worldHull(p); const b = ext(p); p.ride = {}; EDGES.forEach(e => { p.ride[e] = Math.min(wallGap(e, W.wall, b), 0); }); });
    // particle -> body maps for the jam graph
    page.set('rolled', 0); page.set('load', 0);
    readouts(page);
    const ex = W.exemptList.length;
    document.getElementById('sq-exempt').textContent = ex ? `${ex} net pair${ex > 1 ? 's' : ''} already under the rule in the shipped board (smallest ${Math.min(...W.exemptList.map(e => e.clr)).toFixed(3)} mm) ${ex > 1 ? 'are' : 'is'} exempt from solver and measurement.` : 'No net pairs exempt: the shipped board holds the rule everywhere.';
    document.getElementById('sq-rule').innerHTML = `Rule ${W.rule.toFixed(3)} mm; the relaxed shipped board has ${W.rest.toFixed(3)} mm at its tightest, so the guaranteed floor is ${W.floor.toFixed(3)} mm (smaller of the two, minus 0.002). Any frame measured under the floor, or with a courtyard overlap over 0.005 mm, is rolled back. Copper to wall ${W.edge.toFixed(2)} mm.`;
    jamText(page);
  }

  function readouts(page) {
    const s = page.state, W = s.W, a = area(W.wall);
    page.set('area', a); sub('area', `${(100 * a / s.area0).toFixed(1)} % · ${(W.wall.x1 - W.wall.x0).toFixed(2)} × ${(W.wall.y1 - W.wall.y0).toFixed(2)} mm`);
    page.set('clr', s.m.clr); sub('clr', s.m.clr >= 0.999 ? `rule ${W.rule.toFixed(3)} mm · nothing within 1 mm` : `rule ${W.rule.toFixed(3)} · floor ${s.floor.toFixed(3)} · ${s.m.kind}`);
    const L = BC.totalLength(W); page.set('len', L); sub('len', `${(100 * L / s.len0).toFixed(1)} % of ${s.len0.toFixed(1)} shipped`);
    page.set('load', s.wallLoad); sub('load', 'proxy, mm pushed per frame');
    page.set('rolled', s.rolled); sub('rolled', `of ${s.tried} pushes · ${s.held || 0} saved by 4 extra steps`);
  }

  // ---------- one frame of the vise: solver ticks until the driver catches up or 10 ms are spent ----------
  function frame(page) {
    const s = page.state; if (!s.W) return;
    const t0 = performance.now(); let n = 0, r, load = 0, pushed = false;
    do { r = tick(page); n++; if (r.driven) { load = Math.max(load, r.load); pushed = true; } } while (r.go && performance.now() - t0 < 10 && n < 40);
    if (pushed) s.wallLoad = load;
    if (r.ran) readouts(page);
  }
  function tick(page) {
    const s = page.state, W = s.W;
    const d = s.drag, walls = d && d.kind === 'wall' ? d.edges : null;
    const wallDriving = walls && walls.some(e => Math.abs(d.tgt[e] - W.wall[e]) > 1e-4);
    const partDriving = d && d.kind === 'part' && d.moved && Math.hypot(d.tx - W.parts[d.pi].x, d.ty - W.parts[d.pi].y) > 1e-4;
    const idle = { go: false, ran: false, driven: false, load: 0 };
    if (!wallDriving && !partDriving && !s.release && s.settle <= 0) return idle;
    if (!wallDriving && !partDriving && !s.release && s.tried && BC.lastMove(W) < 3e-3) { s.settle = 0; return idle; }
    // the snapshot is the last accepted pose, taken before any driven motion
    const snap = BC.snapshot(W), before = W.parts.map(p => [p.x, p.y]);
    let req = 0, outwardOnly = false;
    if (wallDriving) for (const e of walls) {
      let dv = d.tgt[e] - W.wall[e]; dv = Math.max(-s.step, Math.min(s.step, dv)); W.wall[e] += dv;
      if ((e === 'x0' && dv > 0) || (e === 'x1' && dv < 0) || (e === 'y0' && dv > 0) || (e === 'y1' && dv < 0)) req = Math.max(req, Math.abs(dv));
    }
    if (wallDriving && !req) outwardOnly = true;
    if (s.release) {
      outwardOnly = !req; let done = true;
      for (const e of EDGES) { const dv = W.wall0[e] - W.wall[e]; if (Math.abs(dv) > 1e-6) { done = false; W.wall[e] += Math.max(-RELEASE_STEP, Math.min(RELEASE_STEP, dv)); } }
      if (done) s.release = false;
    }
    let load = 0, movePart = partDriving;
    const pre = (W2, it) => {
      // pinned parts ride the wall that reaches them
      for (const p of W.parts) {
        if (p.w || (d && d.kind === 'part' && W.parts[d.pi] === p)) continue;
        const b = ext(p); let mx = 0, my = 0;
        for (const e of EDGES) { const g = wallGap(e, W.wall, b) - p.ride[e]; if (g < 0) { const sh = shiftFor(e, -g); mx += sh[0]; my += sh[1]; if (walls && walls.includes(e)) load += -g; } }
        if (mx || my) { p.x += mx; p.y += my; p.wh = BC.worldHull(p); }
      }
      // held part: bounded step toward the cursor on the first iteration of the first solve only
      if (it === 0 && movePart) {
        movePart = false;
        const p = W.parts[d.pi], dx = d.tx - p.x, dy = d.ty - p.y, l = Math.hypot(dx, dy), k = Math.min(1, PART_STEP * s.step / STEP_MAX / l);
        p.x += dx * k; p.y += dy * k; p.wh = BC.worldHull(p);
      }
      // wall load proxy: how far the dragged walls sit inside free bodies before the wall projection corrects them
      if (walls) for (const e of walls) {
        for (const p of W.parts) if (p.w) { const g = wallGap(e, W.wall, ext(p)); if (g < 0) load += -g; }
        for (const q of W.P) if (q.alive && q.w) { const m = q.r + W.edge, g = wallGap(e, W.wall, { x0: q.x - m, x1: q.x + m, y0: q.y - m, y1: q.y + m }); if (g < 0) load += -g; }
      }
    };
    const dragged = d && d.kind === 'part' ? W.parts[d.pi] : null, w0 = dragged ? dragged.w : 0;
    if (dragged) dragged.w = 0;   // the held part is kinematic; the measurement decides whether its step stands
    BC.step(W, { pre });
    // a part that started inside the board must stay inside (ride threshold 0); one overhanging at load keeps its overhang
    const outside = () => W.parts.some(p => { const b = ext(p); return EDGES.some(e => wallGap(e, W.wall, b) - p.ride[e] < -0.005); });
    const judge = mm => mm.clr < s.floor || mm.court > s.courtFloor || outside();
    let m = BC.measure(W), bad = judge(m), extra = 0;
    // give the solver time before rolling back: hold the driver where it is and relax up to 4 more steps
    while (bad && extra < 4) { BC.step(W, { pre }); m = BC.measure(W); bad = judge(m); extra++; }
    if (dragged) dragged.w = w0;
    s.tried++; if (extra && !bad) s.held = (s.held || 0) + 1;
    const driven = !!(wallDriving || partDriving);
    if (bad) {
      // keep what the failed attempt pushed against, then roll back
      const failed = { contacts: W.contacts.slice(), parts: W.parts.map(p => ({ x: p.x, y: p.y, load: p.load, wh: p.wh.map(q => q.slice()) })), m };
      // an outward wall move cannot cause a violation by itself: keep the new walls, restore only copper and parts
      const keepWall = outwardOnly && !req ? { x0: W.wall.x0, y0: W.wall.y0, x1: W.wall.x1, y1: W.wall.y1 } : null;
      BC.restore(W, snap); s.rolled++;
      if (keepWall) { Object.assign(W.wall, keepWall); s.m = BC.measure(W); return { go: true, ran: true, driven, load }; }
      if (driven) {
        s.step = Math.max(STEP_MIN, s.step / 2);
        if (s.step <= STEP_MIN + 1e-9) {
          s.stall = (s.stall || 0) + 1;
          if (wallDriving && (s.stall === 2 || s.stall % 10 === 0)) { s.jam = jamChain(page, failed, walls); jamText(page); }
          if (s.stall > 25 && !page.dragging()) { // let go and the wall gives up
            if (walls) walls.forEach(e => { d.tgt[e] = W.wall[e]; });
            if (d && d.kind === 'part') { d.tx = W.parts[d.pi].x; d.ty = W.parts[d.pi].y; }
          }
          return { go: false, ran: true, driven, load };   // stalled: no more ticks this frame
        }
      } else s.settle--;
      return { go: driven, ran: true, driven, load };
    }
    s.step = Math.min(STEP_MAX, s.step * 1.5); s.stall = 0; s.m = m;
    if (req > 0 && s.jam) { s.jam = null; jamText(page); }
    let mv = 0; W.parts.forEach((p, i) => { mv = Math.max(mv, Math.hypot(p.x - before[i][0], p.y - before[i][1])); });
    if (driven || s.release) s.settle = 40; else if (mv < 2e-4) s.settle -= 4; else s.settle--;
    return { go: driven || s.release, ran: true, driven, load };
  }

  // ---------- the jam: graph of loaded contacts, shortest heavy path from the dragged wall to the far side ----------
  function jamChain(page, failed, walls) {
    const s = page.state, W = s.W, wl = W.wall, eps = 0.02, adj = new Map();
    const edgeAdd = (a, b, pen, x, y) => {
      if (a === b || !(pen > 0)) return;
      for (const [u, v] of [[a, b], [b, a]]) { if (!adj.has(u)) adj.set(u, new Map()); const m = adj.get(u), o = m.get(v); if (!o || o.pen < pen) m.set(v, { pen, x, y }); }
    };
    // Touch graph in the last good state (the one on screen): two bodies are joined when their gap is within
    // TOL of what the rule requires. Edge load = the larger correction either body took in the failed attempt.
    const TOL = 0.03, loaded = failed.contacts.slice(), P = W.P, nL = W.board.layers.length;
    const body = new Map();
    P.forEach((p, i) => { if (p.kind === 'via') body.set(p, 'v' + i); else if (p.kind === 'anchor') body.set(p, 'p' + p.part); });
    W.chains.forEach((c, ci) => c.idx.forEach(i => { if (!body.has(P[i])) body.set(P[i], 'c' + ci); }));
    const ld = n => n[0] === 'p' ? failed.parts[+n.slice(1)].load : n[0] === 'w' ? 0 : 0;
    const cload = new Map(); P.forEach(p => { const n = body.get(p); if (n && n[0] !== 'p') cload.set(n, Math.max(cload.get(n) || 0, p.load)); });
    const L = n => n[0] === 'p' ? ld(n) : (cload.get(n) || 0);
    const join = (a, b, x, y) => { if (a && b && a !== b) edgeAdd(a, b, 1e-4 + Math.max(L(a), L(b)), x, y); };
    // parts against parts and walls
    W.parts.forEach((p, i) => {
      p.wh = BC.worldHull(p); const bx = ext(p);
      for (const e of EDGES) if (wallGap(e, wl, bx) - (p.w ? 0 : p.ride[e]) < TOL) join('p' + i, 'w' + e, e[0] === 'x' ? wl[e] : p.x, e[0] === 'y' ? wl[e] : p.y);
    });
    for (let i = 0; i < W.parts.length; i++) for (let k = i + 1; k < W.parts.length; k++) {
      const ov = BC.partOverlap(W.parts[i], W.parts[k]); if (ov && ov.depth > -TOL) join('p' + i, 'p' + k, (W.parts[i].x + W.parts[k].x) / 2, (W.parts[i].y + W.parts[k].y) / 2);
    }
    // copper: segments in a grid, particles queried against them, pads and walls
    const G = new Map(), CS = 1.0, gk = (x, y) => Math.floor(x / CS) * 8192 + Math.floor(y / CS);
    const segs = [];
    W.chains.forEach((c, ci) => { for (let k = 0; k + 1 < c.idx.length; k++) segs.push({ a: P[c.idx[k]], b: P[c.idx[k + 1]], net: c.net, layer: c.layer, r: c.r, n: 'c' + ci }); });
    P.forEach((p, i) => { if (p.alive && p.kind === 'via') segs.push({ a: p, b: p, net: p.net, layer: -1, r: p.r, n: 'v' + i }); });
    segs.forEach(sg => { const x0 = Math.min(sg.a.x, sg.b.x) - 0.6, x1 = Math.max(sg.a.x, sg.b.x) + 0.6, y0 = Math.min(sg.a.y, sg.b.y) - 0.6, y1 = Math.max(sg.a.y, sg.b.y) + 0.6;
      for (let x = Math.floor(x0 / CS); x <= Math.floor(x1 / CS); x++) for (let y = Math.floor(y0 / CS); y <= Math.floor(y1 / CS); y++) { const k = x * 8192 + y; let g = G.get(k); if (!g) G.set(k, g = []); g.push(sg); } });
    const ex = (a, b) => W.exempt[a < b ? a + ',' + b : b + ',' + a];
    P.forEach(p => {
      if (!p.alive) return; const n = body.get(p); if (!n) return;
      const m = p.r + W.edge;
      for (const e of EDGES) if (p.w && wallGap(e, wl, { x0: p.x - m, x1: p.x + m, y0: p.y - m, y1: p.y + m }) < TOL) join(n, 'w' + e, p.x, p.y);
      const g = G.get(gk(p.x, p.y));
      if (g) for (const sg of g) {
        if (sg.n === n || (sg.net === p.net && p.net) || ex(sg.net, p.net)) continue;
        if (p.layer >= 0 && sg.layer >= 0 && p.layer !== sg.layer) continue;
        const r = LAB.geom.pointSeg(p.x, p.y, sg.a.x, sg.a.y, sg.b.x, sg.b.y);
        if (r.d - p.r - sg.r - W.c < TOL) join(n, sg.n, (p.x + r.x) / 2, (p.y + r.y) / 2);
      }
      for (const pd of W.pads) {
        if ((pd.net === p.net && p.net) || ex(pd.net, p.net) || (p.layer >= 0 && !(pd.mask >> p.layer & 1))) continue;
        if (Math.abs(pd.x - p.x) > pd.rad + 0.8 || Math.abs(pd.y - p.y) > pd.rad + 0.8) continue;
        const r = BC.polyDist(p.x, p.y, pd.wp); if (r.d - p.r - W.c < TOL) join(n, 'p' + pd.part, (p.x + r.qx) / 2, (p.y + r.qy) / 2);
      }
    });
    void nL; void body;
    // Dijkstra from the dragged wall: cheap through heavy contacts. Targets: the opposite wall, or a pinned part not on the dragged wall.
    const src = 'w' + walls[0], axis = walls[0][0], dst = new Set(['w' + OPP[walls[0]]]);
    W.parts.forEach((p, i) => { if (!p.w && !(wallGap(walls[0], wl, ext(p)) - p.ride[walls[0]] < eps)) dst.add('p' + i); });
    const dist = new Map([[src, 0]]), prev = new Map(), done = new Set();
    let end = null;
    for (;;) {
      let u = null, du = Infinity; for (const [k, v] of dist) if (!done.has(k) && v < du) { du = v; u = k; }
      if (u === null) break; done.add(u); if (dst.has(u)) { end = u; break; }
      const nb = adj.get(u); if (!nb) continue;
      for (const [v, e] of nb) { if (u !== src && v[0] === 'w' && !dst.has(v)) continue; const nd = du + 0.02 + 0.001 / (e.pen + 1e-5); if (nd < (dist.has(v) ? dist.get(v) : Infinity)) { dist.set(v, nd); prev.set(v, { u, e }); } }
    }
    const res = { loaded, axis, walls, path: null, parts: failed.parts };
    if (!end) return res;
    const path = [end], links = []; let k = end; while (prev.has(k)) { const pv = prev.get(k); links.unshift(pv.e); k = pv.u; path.unshift(k); }
    res.path = path; res.links = links;
    // needs vs has along the axis: union of body intervals plus the required gaps between disjoint ones
    const lo = axis + '0', hi = axis + '1', iv = [];
    path.forEach((n, j) => {
      if (n[0] === 'w') return;
      if (n[0] === 'p') { const b = ext(W.parts[+n.slice(1)]); if (n !== end || end[0] === 'w') iv.push({ a: b[lo], b: b[hi], cu: false }); return; }
      const ln = links[j - 1] || links[j], r = n[0] === 'v' ? W.P[+n.slice(1)].r : W.chains[+n.slice(1)].r, c = axis === 'x' ? ln.x : ln.y;
      iv.push({ a: c - r, b: c + r, cu: true });
    });
    // clip to the span that is available (a connector overhanging the wall does not need board space)
    let spanA, spanB;
    if (end[0] === 'w') { spanA = wl[lo]; spanB = wl[hi]; }
    else { const eb = ext(W.parts[+end.slice(1)]); if (walls[0] === lo) { spanA = wl[lo]; spanB = eb[lo]; } else { spanA = eb[hi]; spanB = wl[hi]; } }
    for (let q = iv.length - 1; q >= 0; q--) { iv[q].a = Math.max(iv[q].a, spanA); iv[q].b = Math.min(iv[q].b, spanB); if (iv[q].b <= iv[q].a) iv.splice(q, 1); }
    iv.sort((p, q) => p.a - q.a);
    let need = 0, cur = null;
    const startW = walls[0] === lo ? wl[lo] : null;
    for (const v of iv) {
      if (!cur) { cur = { a: v.a, b: v.b, cuB: v.cu, cuA: v.cu }; continue; }
      if (v.a <= cur.b) { if (v.b > cur.b) { cur.b = v.b; cur.cuB = v.cu; } }
      else { need += cur.b - cur.a + ((cur.cuB || v.cu) ? W.c : 0); cur = { a: v.a, b: v.b, cuA: v.cu, cuB: v.cu }; }
    }
    let has;
    if (cur) need += cur.b - cur.a;
    if (end[0] === 'w') {
      has = wl[hi] - wl[lo];
      if (iv.length) { need += (iv[0].cu ? W.edge : 0) + (cur.cuB ? W.edge : 0); }
    } else {
      const b = ext(W.parts[+end.slice(1)]), dragLo = walls[0] === lo;
      has = dragLo ? b[lo] - wl[lo] : wl[hi] - b[hi];
      if (iv.length) need += (dragLo ? iv[0].cu : cur.cuB) ? W.edge : 0;
      if (iv.length) need += (dragLo ? cur.cuB : iv[0].cu) ? W.c : 0;
    }
    res.need = need; res.has = has; void startW;
    return res;
  }

  function nodeName(W, n) {
    if (n[0] === 'w') return EDGE_NAME[n.slice(1)];
    if (n[0] === 'p') { const p = W.parts[+n.slice(1)]; return p.ref + (p.w ? '' : ' (pinned)'); }
    if (n[0] === 'v') return 'via ' + (W.board.nets[W.P[+n.slice(1)].net].name || '');
    const c = W.chains[+n.slice(1)]; return 'trace ' + (W.board.nets[c.net].name || '?') + ' (' + W.board.layers[c.layer] + ')';
  }
  function jamText(page) {
    const s = page.state, W = s.W, el = document.getElementById('sq-jam'); if (!el) return;
    const j = s.jam;
    if (!j) { el.innerHTML = '<span class="sq-muted">No jam. Drag a wall in until it stalls.</span>'; return; }
    if (!j.path) { el.innerHTML = `<b class="sq-acc">Stalled</b> with ${j.loaded.length} loaded contacts, but no closed chain to the far side (the load path runs diagonally or through a junction the graph does not see).`; return; }
    const names = j.path.map(n => nodeName(W, n));
    el.innerHTML = `<b class="sq-acc">Jammed</b> along ${j.axis}: ${names.map(x => `<span class="sq-ref">${x}</span>`).join(' → ')}<br>needs <b>${j.need.toFixed(2)} mm</b>, has <b>${j.has.toFixed(2)} mm</b> <span class="sq-muted">(${j.loaded.length} loaded contacts; the strongest drawn as dots)</span>`;
  }

  // ---------- hit tests ----------
  function hitEdges(page, pt) {
    const W = page.state.W, wl = W.wall, tol = page.view.px(9), out = [];
    const inY = pt.y > wl.y0 - tol && pt.y < wl.y1 + tol, inX = pt.x > wl.x0 - tol && pt.x < wl.x1 + tol;
    if (inY && Math.abs(pt.x - wl.x0) < tol) out.push('x0'); else if (inY && Math.abs(pt.x - wl.x1) < tol) out.push('x1');
    if (inX && Math.abs(pt.y - wl.y0) < tol) out.push('y0'); else if (inX && Math.abs(pt.y - wl.y1) < tol) out.push('y1');
    return out.length ? out : null;
  }
  function hitPart(page, pt) {
    const W = page.state.W; let best = -1, ba = Infinity;
    W.parts.forEach((p, i) => { const h = p.wh || BC.worldHull(p); if (BC.inPoly(pt.x, pt.y, h)) { const a = Math.abs(LAB.geom.polyArea(h)); if (a < ba) { ba = a; best = i; } } });
    return best;
  }

  // ---------- draw ----------
  function draw(page, ctx, view) {
    const s = page.state, W = s.W; if (!W) return;
    const wl = W.wall, w0 = W.wall0, board = W.board, nL = board.layers.length;
    view.board(ctx);
    // original outline, faint, and the current board
    ctx.setLineDash([view.px(4), view.px(4)]); ctx.strokeStyle = LAB.css('axis'); ctx.lineWidth = view.px(1);
    ctx.strokeRect(w0.x0, w0.y0, w0.x1 - w0.x0, w0.y1 - w0.y0); ctx.setLineDash([]);
    ctx.fillStyle = '#17191b'; ctx.fillRect(wl.x0, wl.y0, wl.x1 - wl.x0, wl.y1 - wl.y0);
    // copper, back to front
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const order = []; for (let l = nL - 1; l >= 0; l--) order.push(l);
    for (const l of order) {
      const back = l !== 0;
      for (const c of W.chains) {
        if (c.layer !== l) continue;
        ctx.globalAlpha = l === nL - 1 ? 0.5 : back ? 0.7 : 0.95;
        ctx.strokeStyle = LAB.netColor(board, c.net); ctx.lineWidth = 2 * c.r; ctx.beginPath();
        c.idx.forEach((i, k) => { const p = W.P[i]; if (k) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }); ctx.stroke();
      }
      W.pads.forEach(pd => {
        if (!(pd.mask >> l & 1) || (pd.mask & 1 && l !== 0)) return; // through pads drawn once on top
        ctx.globalAlpha = l === 0 ? 1 : 0.5; ctx.fillStyle = LAB.netColor(board, pd.net); ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.fill();
      });
    }
    ctx.globalAlpha = 1;
    W.P.forEach(p => {
      if (!p.alive || p.kind !== 'via') return;
      ctx.fillStyle = LAB.netColor(board, p.net); ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
      ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.5, 0, 7); ctx.fill();
    });
    // courtyards
    const j = s.jam, inChain = new Set(j && j.path ? j.path : []);
    W.parts.forEach((p, i) => {
      const h = p.wh || BC.worldHull(p), sel = s.drag && s.drag.kind === 'part' && s.drag.pi === i, hov = s.hoverPart === i;
      ctx.beginPath(); LAB.draw.polyPath(ctx, h);
      ctx.strokeStyle = sel || inChain.has('p' + i) ? LAB.ACCENT : hov ? '#d8dbe0' : (p.side === 'B' ? '#4a4f56' : '#6b7178');
      ctx.lineWidth = view.px(sel || inChain.has('p' + i) ? 2 : hov ? 1.6 : (p.w ? 0.8 : 1.4));
      if (p.side === 'B') ctx.setLineDash([view.px(3), view.px(3)]);
      ctx.stroke(); ctx.setLineDash([]);
      if (inChain.has('p' + i)) { ctx.fillStyle = 'rgba(226,104,60,0.10)'; ctx.fill(); }
    });
    // jam: loaded contacts in accent, thickness by load; the chain as a line through its contacts
    if (j) {
      let mx = 1e-6; j.loaded.forEach(c => { mx = Math.max(mx, c.pen); });
      if (!j.top) j.top = j.loaded.filter(c => c.pen >= 0.2 * mx).sort((a, b) => b.pen - a.pen).slice(0, 120);
      ctx.fillStyle = LAB.ACCENT;
      j.top.forEach(c => { const r = view.px(2.5 + 5 * Math.sqrt(c.pen / mx)); ctx.globalAlpha = 0.35 + 0.65 * c.pen / mx; ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, 7); ctx.fill(); });
      ctx.globalAlpha = 1;
      if (j.path) {
        j.path.forEach(n => { if (n[0] !== 'c') return; const c = W.chains[+n.slice(1)]; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2 * c.r + view.px(2); ctx.globalAlpha = 0.55; ctx.beginPath(); c.idx.forEach((i, k) => { const p = W.P[i]; if (k) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }); ctx.stroke(); });
        ctx.globalAlpha = 1; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2.5); ctx.setLineDash([view.px(6), view.px(3)]); ctx.beginPath();
        const pts = j.links.map(e => [e.x, e.y]);
        const ax = j.axis, w = j.walls[0];
        if (pts.length) { // start and end on the walls
          const first = pts[0], last = pts[pts.length - 1];
          const startP = ax === 'x' ? [wl[w], first[1]] : [first[0], wl[w]];
          ctx.moveTo(startP[0], startP[1]); pts.forEach(p => ctx.lineTo(p[0], p[1]));
          const endN = j.path[j.path.length - 1];
          if (endN[0] === 'w') { const e = endN.slice(1); ctx.lineTo(ax === 'x' ? wl[e] : last[0], ax === 'x' ? last[1] : wl[e]); }
        }
        ctx.stroke(); ctx.setLineDash([]);
      }
    }
    // pinned marker
    W.parts.forEach(p => { if (p.w) return; ctx.fillStyle = OUTLINE; ctx.beginPath(); ctx.arc(p.x, p.y, view.px(3), 0, 7); ctx.fill(); });
    // labels
    if (view.scale > 6) {
      view.screen(ctx); ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      W.parts.forEach((p, i) => { const sc = view.toScreen(p.x, p.y); ctx.fillStyle = inChain.has('p' + i) ? LAB.ACCENT : 'rgba(216,219,224,0.75)'; ctx.fillText(p.ref, sc[0], sc[1] + (p.w ? 0 : 10)); });
      view.board(ctx);
    }
    // walls and handles
    const de = s.drag && s.drag.kind === 'wall' ? s.drag.edges : (s.hoverEdge || []);
    const stalled = !!(s.jam && s.drag && s.drag.kind === 'wall');
    const segs = { x0: [wl.x0, wl.y0, wl.x0, wl.y1], x1: [wl.x1, wl.y0, wl.x1, wl.y1], y0: [wl.x0, wl.y0, wl.x1, wl.y0], y1: [wl.x0, wl.y1, wl.x1, wl.y1] };
    for (const e of EDGES) {
      const g = segs[e], on = de.includes(e); ctx.strokeStyle = on ? LAB.ACCENT : OUTLINE; ctx.lineWidth = view.px(on ? (stalled ? 4 : 3) : 1.5);
      ctx.beginPath(); ctx.moveTo(g[0], g[1]); ctx.lineTo(g[2], g[3]); ctx.stroke();
      const hx = (g[0] + g[2]) / 2, hy = (g[1] + g[3]) / 2, hs = view.px(e[0] === 'x' ? 5 : 14), vs = view.px(e[0] === 'x' ? 14 : 5);
      ctx.fillStyle = on ? LAB.ACCENT : OUTLINE; ctx.fillRect(hx - hs / 2, hy - vs / 2, hs, vs);
    }
    for (const [cx, cy] of [['x0', 'y0'], ['x1', 'y0'], ['x0', 'y1'], ['x1', 'y1']]) {
      const on = de.includes(cx) && de.includes(cy), r = view.px(4.5); ctx.fillStyle = on ? LAB.ACCENT : OUTLINE; ctx.fillRect(wl[cx] - r, wl[cy] - r, 2 * r, 2 * r);
    }
    // measured minimum clearance marker
    if (s.m && s.m.at && s.m.clr < 0.999) {
      const [x, y] = s.m.at; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1.5); ctx.beginPath(); ctx.arc(x, y, view.px(9), 0, 7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - view.px(13), y); ctx.lineTo(x - view.px(5), y); ctx.moveTo(x + view.px(5), y); ctx.lineTo(x + view.px(13), y); ctx.stroke();
      view.screen(ctx); const sc = view.toScreen(x, y); ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = LAB.ACCENT; ctx.fillText(`min ${s.m.clr.toFixed(3)} mm`, sc[0] + 14, sc[1] - 12); view.board(ctx);
    }
  }

  // ---------- page ----------
  const cfg = {
    num: '01', title: 'Squeeze', stream: 'A bodies', board: 'qwiic', boards: ['qwiic', 'motor'],
    idea: 'The outline is a vise. Drag a wall in: parts slide, the real traces follow as taut bands, and nothing comes closer than the board\'s own floor (0.196 mm on qwiic, rule 0.200: fine-pitch pads already sit at the rule and the solver\'s skin costs 0.002 mm). At the jam, the chain carrying the load from wall to wall lights up: that is why the board cannot get smaller.',
    assumption: 'Squeezing the outline and letting everything shove reaches a smaller legal layout than moving parts one at a time, and the jam chain it stops on is the bottleneck you would name yourself.',
    tryThis: ['Drag the right wall of qwiic inward (grab the gold handle) and keep pulling until it stalls. Read the jam chain in the panel.',
      'With the board squeezed, drag the part named in the chain somewhere roomier, then squeeze again and see if the board gets smaller.',
      'Click a connector to unpin it (gold dot = pinned) or a part to pin it; press Release to let the walls spring back out.'],
    faked: [
      'Board outline is the axis-aligned rectangle of the outline bbox; rounded corners and cut-outs are dropped. Area = width × height of the rectangle, mm², and % of the original rectangle.',
      'Pours and zones are dropped. Parts translate only (no rotation). Trace corners are whatever the band gives (any angle, no 45° cleanup).',
      'Traces are particle chains (0.4 mm spacing) built from the real tracks, pulled taut toward their neighbors (tension 0.35); they keep clearance from other nets\' copper on their own layer. Vias are free discs on all layers.',
      'Pinned parts (refs J, H, MH at load: connectors and mounting holes; test points start free; or any part you click) never yield. They ride a wall once it reaches them (I move them myself by the wall\'s step), so the wall pushes the connector inward with it instead of stalling on it.',
      'Min clearance is measured each frame by separate code (segment-to-segment copper distance, different nets, shared layer, plus courtyard overlap). At load the bands relax until still; floor = min(rule, tightest clearance of the relaxed board) − 0.002 mm (value in Controls). A frame measured under the floor or with a courtyard overlap over 0.005 mm is rolled back. Rolled back = count of such frames.',
      'The wall (or held part) advances up to 0.1 mm per solver step, and the page runs solver steps until it catches the cursor or 10 ms of the frame are spent. When a step measures bad, the driver holds still for up to 4 more relaxation steps; only if it is still bad is the step rolled back (Rolled back counts only these). After a roll-back the step halves, down to 0.004 mm; the wall stalls when even that fails. The snapshot is the last accepted pose, taken before the driver moves, so a roll-back always restores a legal layout.',
      'Wall load is a proxy: per solver step, the sum over iterations of how far the dragged wall sits inside free parts and copper (and how far it shoves pinned parts riding it) before they are pushed back; the tile shows the largest step of the frame, in mm. It reads 0 while the wall moves through empty board, holds its last value when the wall stops, and returns to 0 when you press Release (the walls spring back without pushing). No physical unit.',
      'Jam chain: contacts from the last failed attempt (correction depth = load proxy, dot size), joined into a graph of parts, traces, vias and walls; the chain is the cheapest path through heavy contacts from the dragged wall to the far wall or a pinned part. "Needs" sums body extents along one axis (courtyard width for parts, copper width for traces) plus clearance between disjoint ones and the copper-to-edge margin; it ignores diagonal load paths. "Has" is the wall spacing.',
      'Thermal, impedance and assembly keep-outs are ignored.',
      'esp32s3 is left out of the board picker: the band solver does not hold the rule on that dense board (its relaxed clearance is 0.09 mm against the 0.2 mm rule).',
    ],
    tiles: [
      { id: 'area', label: 'Board area', unit: 'mm²', digits: 1, sub: '–' },
      { id: 'clr', label: 'Min clearance (measured)', unit: 'mm', digits: 3, sub: '–' },
      { id: 'len', label: 'Trace length', unit: 'mm', digits: 1, sub: '–' },
      { id: 'load', label: 'Wall load', unit: 'mm', digits: 3, sub: '–' },
      { id: 'rolled', label: 'Rolled-back frames', digits: 0, sub: '–' },
    ],
    controls: `<button class="ax-btn" id="sq-release">Release walls</button>
      <div class="sq-box"><h3>Jam chain</h3><div id="sq-jam"></div></div>
      <p class="sq-note" id="sq-rule"></p><p class="sq-note" id="sq-exempt"></p>`,
    hint: 'drag a wall or corner: squeeze · drag a part: shove · click a part: pin/unpin · right-drag: pan · wheel: zoom',
    onBoard(page) { build(page); page.tip(null); },
    onReset(page) { page.reload(); },
    frame(page) { frame(page); },
    draw,
    drag: {
      down(page, pt) {
        const s = page.state; if (!s.W) return false;
        const edges = hitEdges(page, pt);
        if (edges) { s.release = false; s.drag = { kind: 'wall', edges, off: {}, tgt: {} }; edges.forEach(e => { s.drag.off[e] = s.W.wall[e] - (e[0] === 'x' ? pt.x : pt.y); s.drag.tgt[e] = s.W.wall[e]; }); s.step = STEP_MAX; s.stall = 0; return true; }
        const pi = hitPart(page, pt); if (pi < 0) return false;
        const p = s.W.parts[pi]; s.drag = { kind: 'part', pi, ox: p.x - pt.x, oy: p.y - pt.y, tx: p.x, ty: p.y, px: pt.px, py: pt.py, moved: false }; s.step = STEP_MAX; s.stall = 0; return true;
      },
      move(page, pt) {
        const s = page.state, d = s.drag; if (!d) return;
        if (d.kind === 'wall') {
          const wl = s.W.wall;
          d.edges.forEach(e => {
            let v = (e[0] === 'x' ? pt.x : pt.y) + d.off[e], o = OPP[e], minW = 2;
            if (e === 'x0' || e === 'y0') v = Math.min(v, wl[o] - minW); else v = Math.max(v, wl[o] + minW);
            d.tgt[e] = v;
          });
        } else {
          if (!d.moved && Math.hypot(pt.px - d.px, pt.py - d.py) > 4) d.moved = true;
          d.tx = pt.x + d.ox; d.ty = pt.y + d.oy;
        }
      },
      up(page) {
        const s = page.state, d = s.drag; if (!d) return;
        if (d.kind === 'part' && !d.moved) { // click: pin or unpin
          const p = s.W.parts[d.pi]; p.w = p.w ? 0 : 1; p.pinned = !p.w;
          if (!p.w) { const b = ext(p); EDGES.forEach(e => { p.ride[e] = Math.min(wallGap(e, s.W.wall, b), 0); }); }
          s.drag = null; s.settle = 20; return;
        }
        // keep the drag target: a released wall keeps pressing toward where you let go, until it gets there or stalls
        s.settle = 40;
      },
    },
    hover(page, pt) {
      const s = page.state; if (!s.W) return;
      s.hoverEdge = hitEdges(page, pt);
      s.hoverPart = s.hoverEdge ? -1 : hitPart(page, pt);
      page.canvas.style.cursor = s.hoverEdge ? (s.hoverEdge.length === 2 ? (s.hoverEdge.join('') === 'x0y0' || s.hoverEdge.join('') === 'x1y1' ? 'nwse-resize' : 'nesw-resize') : s.hoverEdge[0][0] === 'x' ? 'ew-resize' : 'ns-resize') : s.hoverPart >= 0 ? 'grab' : '';
      if (s.hoverPart >= 0) { const p = s.W.parts[s.hoverPart]; page.tip(`${p.ref} ${p.value || ''} · ${p.w ? 'free' : 'pinned'} · moved ${Math.hypot(p.x - p.x0, p.y - p.y0).toFixed(2)} mm`, pt.px, pt.py); }
      else page.tip(null);
    },
  };
  const page = LAB.page(cfg);

  // scripted driver for checks: same code path as a wall drag that was let go at `mm` inward of the wall
  const SIDE = { left: 'x0', right: 'x1', top: 'y0', bottom: 'y1' };
  window.SQUEEZE = {
    drive(side, mm) {
      const s = page.state, e = SIDE[side] || side, W = s.W, sg = e === 'x0' || e === 'y0' ? 1 : -1;
      s.release = false; s.drag = { kind: 'wall', edges: [e], off: { [e]: 0 }, tgt: { [e]: W.wall[e] + sg * mm } }; s.step = STEP_MAX; s.stall = 0; s.settle = 40;
      return s.drag.tgt[e];
    },
    // hold part `ref` and move its target by (dx, dy) mm, as a drag would
    dragPart(ref, dx, dy) {
      const s = page.state, i = s.W.parts.findIndex(p => p.ref === ref), p = s.W.parts[i];
      s.release = false; s.drag = { kind: 'part', pi: i, ox: 0, oy: 0, tx: p.x + dx, ty: p.y + dy, px: 0, py: 0, moved: true }; s.step = STEP_MAX; s.stall = 0; s.settle = 40;
    },
    togglePin(ref) { const s = page.state, i = s.W.parts.findIndex(p => p.ref === ref); s.drag = { kind: 'part', pi: i, moved: false }; cfg.drag.up(page, {}); },
    release() { document.getElementById('sq-release').click(); },
    state: () => page.state,
  };
  // wall drag ends: the drag object stays (it holds the target); a new drag replaces it
  document.getElementById('sq-release').addEventListener('click', () => { const s = page.state; s.drag = null; s.jam = null; s.release = true; s.settle = 40; s.wallLoad = 0; page.set('load', 0); jamText(page); });

  const st = document.createElement('style');
  st.textContent = `.sq-box{margin-top:10px;padding:8px 10px;border:1px solid var(--ax-border);border-radius:4px}
    .sq-box h3{margin:0 0 6px;font:500 11px var(--ax-font);letter-spacing:.06em;text-transform:uppercase;color:var(--ax-muted)}
    #sq-jam{font-size:12.5px;line-height:1.55}.sq-acc{color:var(--ax-accent)}.sq-muted{color:var(--ax-muted)}
    .sq-ref{font-family:var(--ax-font-mono);font-size:11.5px}.sq-note{font-size:11.5px;color:var(--ax-muted);margin:8px 0 0}`;
  document.head.appendChild(st);
})();
