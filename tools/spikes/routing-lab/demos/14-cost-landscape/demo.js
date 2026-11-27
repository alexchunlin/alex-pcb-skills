// 14 cost-landscape: the board as terrain for one net. Through-cost T(x) = d_s(x) + d_t(x) - d_s(t), per-term arrows on
// every vertex of the route Alex draws, weight sliders that re-form the terrain, relax (hold R), feel mode, blind test.
(function () {
  'use strict';
  const CL = window.CL14, G = LAB.geom;
  const TERMS = ['len', 'clr', 'cpl', 'edge', 'cross'];
  const TNAME = { len: 'length', clr: 'clearance', cpl: 'coupling', edge: 'board edge', cross: 'crossing (layer hop)' };
  const TCOL = { len: LAB.SERIES[2], clr: LAB.SERIES[1], cpl: LAB.SERIES[3], edge: LAB.SERIES[5], cross: LAB.SERIES[4] };
  const TSHORT = { len: 'length', clr: 'clear', cpl: 'coupling', edge: 'edge', cross: 'crossing' };
  const CROSS_INF = 31;           // slider position meaning infinity (one layer only)
  const CAP = 10;                 // mm-equivalent where the valley fades to the background
  const LEVELS = [1, 3, 6];       // contour levels, mm-equivalent
  const ARROW_PX = 22;            // arrow px per (mm-equivalent per mm moved)
  const ARROW_MAX = 45;           // longer arrows are capped and get a bar across the tip
  const W_TRACE = 0.25;           // trace width used for blocking and gap, mm
  const RELAX_STEP = 0.05, RELAX_ETA = 0.1, RELAX_TOL = 0.03;
  const FEEL_GAMMA = 0.6, FEEL_MAX = 1.5;

  const UI = { field: true, arrows: true, optimum: true, feel: false, relaxKey: false, relaxBtn: false };
  const W = { len: 1, clr: 3, cpl: 8, edge: 2, cross: 6 };
  const gridCache = {}, pickCache = {};
  let selfChk = null;

  function grid(page) { return gridCache[page.boardName] || (gridCache[page.boardName] = CL.boardGrid(page.board)); }
  const fieldOpts = page => ({ w: W_TRACE, gmin: page.board.rules.clearance || 0.2 });
  function candidates(board) {
    const out = [];
    board.nets.forEach((n, i) => {
      if (!i || !n.pads || n.pads.length < 2 || !n.intent || !['signal', 'clock', 'diff_pair'].includes(n.intent.kind)) return;
      out.push({ net: i, name: n.name, d: CL.endPads(board, i).d });
    });
    return out;
  }
  /** the other crossing regime, for the runner-up corridor: one layer only if crossings are cheap, else cheap crossings */
  const altWs = () => [Infinity, 30, 2, 0].filter(c => c !== W.cross && !(c > W.cross * 3 && c === 30 && !isFinite(W.cross))).map(c => Object.assign({}, W, { cross: c }));
  /** first crossing regime whose optimum takes a different corridor (more than 1 mm away) */
  function altOf(F) { for (const W2 of altWs()) { const a = CL.alt(F, W, W2); if (a) { a.cross = W2.cross; return a; } } return null; }
  /** max distance (mm) of a polyline's vertices from the straight pad-to-pad line */
  function deviation(F, pts) { let m = 0; for (const p of pts) m = Math.max(m, G.distPointSeg(p[0], p[1], F.A[0], F.A[1], F.Bp[0], F.Bp[1])); return m; }
  /**
   * default net: pads 8-25 mm apart (soft crossings at the default weights), optimum far from the straight line,
   * and a bonus when the other crossing regime takes a different corridor (two distinct corridors). Also records
   * which nets have a one-layer path at all, for the picker.
   */
  const reachCache = {};
  function autoPick(page) {
    if (pickCache[page.boardName]) return pickCache[page.boardName];
    const B = grid(page), reach = reachCache[page.boardName] = {}; let best = null, bs = -Infinity, fallback = null;
    const cands = candidates(page.board);
    for (const c of cands) {
      if (c.d < 5 || c.d > 25) { reach[c.net] = undefined; continue; }
      const F = CL.netFields(B, c.net, fieldOpts(page));
      CL.solve(F, W); reach[c.net] = F.reach; if (!F.reach) continue;
      if (page.board.nets[c.net].name === 'CC2') fallback = c.net;
      // (a) honest optimum, (b) clearly not the straight line, (c) a runner-up within about +30 %
      const gap = CL.minGap(F, F.opt).gap; if (gap < F.gmin) continue;
      const ratio = F.optTerms[0] / W.len / c.d, xo = CL.crossings(F, F.opt), xs = CL.crossings(F, [F.A, F.Bp]);
      if (!(ratio >= 1.3 || xo < xs)) continue;
      const alt = altOf(F), altEx = alt ? CL.sum(alt.terms) / CL.sum(F.optTerms) - 1 : Infinity;
      const sc = (altEx <= 0.3 ? 5 : 0) + Math.min(ratio, 2.5) + (xs - xo) * 0.1;
      if (sc > bs) { bs = sc; best = c.net; }
    }
    if (best == null) best = fallback != null ? fallback : (cands[0] ? cands[0].net : 1);
    return (pickCache[page.boardName] = best);
  }

  // ---------- route metrics ----------
  const cost = t => CL.sum(t) / W.len;
  function routeComplete(S) { return S.route.length >= 2 && !S.drawing; }
  /** minus gradient of each term at interior vertex k by central differences (0.05 mm), mm-equivalent per mm */
  function gradAt(F, pts, k) {
    const h = 0.05, out = TERMS.map(() => [0, 0]), p = pts[k], a = pts[k - 1], b = pts[k + 1];
    const na = Math.max(1, Math.ceil(G.dist(a[0], a[1], p[0], p[1]) / 0.1)), nb = Math.max(1, Math.ceil(G.dist(p[0], p[1], b[0], b[1]) / 0.1));
    const ev = (x, y) => { const o = CL.zero(); CL.segTerms(F, W, a[0], a[1], x, y, o, na); CL.segTerms(F, W, x, y, b[0], b[1], o, nb); return o; };
    for (let ax = 0; ax < 2; ax++) {
      const d = ax ? [0, h] : [h, 0], fp = ev(p[0] + d[0], p[1] + d[1]), fm = ev(p[0] - d[0], p[1] - d[1]);
      for (let t = 0; t < CL.NT; t++) out[t][ax] = -(fp[t] - fm[t]) / (2 * h) / W.len;
    }
    return out;
  }
  function resultant(g) { let x = 0, y = 0; for (const v of g) { x += v[0]; y += v[1]; } return [x, y]; }

  function measure(page) {
    const S = page.state, F = S.F; S.metrics = null; S.grads = [];
    if (!F || S.route.length < 2) return;
    const pts = S.drawing && page.mouse ? S.route.concat([[page.mouse.x, page.mouse.y]]) : S.route;
    const terms = CL.polyTerms(F, W, pts), segBlk = [];
    for (let i = 1; i < pts.length; i++) { const o = CL.zero(); CL.segTerms(F, W, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], o); segBlk.push(o[5] ? (o[6] ? 2 : 1) : 0); }
    S.segBlk = segBlk;   // 0 free, 1 blocked by the one-layer rule (crossing at infinity), 2 hard-blocked (pad, via, edge)
    let len = 0; for (let i = 1; i < pts.length; i++) len += G.dist(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
    const mg = CL.minGap(F, pts);
    S.metrics = { terms, cost: cost(terms), len, gap: mg.gap, gapExcl: mg.crossed > 0, blocked: segBlk.some(x => x), hard: segBlk.some(x => x === 2), cross: CL.crossings(F, pts) };
    if (!S.drawing) for (let k = 1; k < S.route.length - 1; k++) S.grads[k] = gradAt(F, S.route, k);
  }
  function excessOf(c, F) { return F.optTerms ? (c / cost(F.optTerms) - 1) * 100 : NaN; }

  /** the cost split, one colored square per term so it reads without the header */
  let termsKey = '';
  function setTerms(t) {
    const el = document.getElementById('tile-terms'); if (!el) return;
    const html = !t ? '–' : typeof t === 'string' ? t : TERMS.map((k, i) => `<span style="display:inline-block;width:8px;height:8px;background:${TCOL[k]};margin:0 4px 0 ${i ? 8 : 0}px;vertical-align:middle"></span>${(t[i] / W.len).toFixed(1)}`).join('');
    if (html !== termsKey) { el.innerHTML = html; termsKey = html; }
  }
  function setGapLabel(excl) {
    const el = document.getElementById('tile-gap'), lab = el && el.closest('.ax-tile').querySelector('.ax-label');
    const t = excl ? 'Min gap · excl. crossed tracks' : 'Min gap'; if (lab && lab.textContent !== t) lab.textContent = t;
  }
  function updateTiles(page) {
    const S = page.state, F = S.F, m = S.metrics, hide = S.blind === 'routing';
    const H = 'hidden';
    if (!m) { ['cost', 'excess', 'len', 'gap', 'cross'].forEach(id => page.set(id, '–')); setTerms(null); }
    else {
      page.set('len', m.len);
      setGapLabel(m.gapExcl && !hide); page.set('gap', m.hard ? 'blocked' : hide ? H : m.blocked ? 'blocked' : (isFinite(m.gap) ? +m.gap.toFixed(2) : '–'));
      if (hide) { page.set('cost', H); setTerms(H); page.set('excess', H); page.set('cross', H); }
      else {
        page.set('cost', m.cost); setTerms(m.terms);
        page.set('excess', S.drawing ? '–' : excessOf(m.cost, F));
        page.set('cross', `${m.cross} · opt ${F.opt ? CL.crossings(F, F.opt) : '–'}`);
      }
    }
    page.set('opt', hide ? H : F && F.optTerms ? cost(F.optTerms) : 'no path');
    if (S.blind === 'routing') page.set('score', 'routing…');
    else if (S.blindRes) {
      const b = S.blindRes, cur = m && !S.drawing ? m.cost : NaN, ex = excessOf(cur, F);
      const sg = v => (v >= 0 ? '+' : '') + v.toFixed(0) + '%';
      const edited = !S.ghost || S.ghost.length !== S.route.length || S.route.some((p, i) => Math.abs(p[0] - S.ghost[i][0]) > 1e-6 || Math.abs(p[1] - S.ghost[i][1]) > 1e-6);
      page.set('score', edited ? `blind ${sg(b.excess)} → now ${isFinite(ex) ? sg(ex) : '–'}` : `blind ${sg(b.excess)} · now improve`);
    } else page.set('score', 'not run');
    page.set('relax', S.relaxState ? S.relaxState.replace('settling · ', '') : '–');
  }

  // ---------- field image and contours ----------
  function hexRgb(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
  const C_TIP = [170, 196, 255], C_MID = hexRgb('#2f62e8'), C_BG = hexRgb('#141516');
  function rampRGBA(t) { // t = T / CAP in [0, 1]: pale tip at 0, blue at 0.35, panel background at 1
    if (t < 0.35) { const u = t / 0.35; return [C_TIP[0] + (C_MID[0] - C_TIP[0]) * u, C_TIP[1] + (C_MID[1] - C_TIP[1]) * u, C_TIP[2] + (C_MID[2] - C_TIP[2]) * u, 235]; }
    const u = (t - 0.35) / 0.65; return [C_MID[0] + (C_BG[0] - C_MID[0]) * u, C_MID[1] + (C_BG[1] - C_MID[1]) * u, C_MID[2] + (C_BG[2] - C_MID[2]) * u, 235 * (1 - u) ** 1.3];
  }
  function Tat(F, k) { const v = F.ds[k] + F.dt[k]; return v >= CL.INF ? Infinity : (v - F.Dst) / W.len; }
  function buildImage(page) {
    const S = page.state, F = S.F; if (!F) return;
    if (!S.img || S.img.width !== F.nx || S.img.height !== F.ny) { S.img = document.createElement('canvas'); S.img.width = F.nx; S.img.height = F.ny; }
    const cx = S.img.getContext('2d'), im = cx.createImageData(F.nx, F.ny), d = im.data;
    for (let k = 0; k < F.N; k++) {
      const o = k * 4;
      if (F.blocked[k]) { d[o] = 6; d[o + 1] = 7; d[o + 2] = 8; d[o + 3] = 150; continue; }
      const T = Tat(F, k); if (!(T < CAP)) { d[o + 3] = 0; continue; }
      const c = rampRGBA(Math.max(0, T) / CAP); d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3];
    }
    cx.putImageData(im, 0, 0);
    // marching squares on T at LEVELS
    S.contours = LEVELS.map(lv => {
      const seg = [];
      for (let j = 0; j < F.ny - 1; j++) for (let i = 0; i < F.nx - 1; i++) {
        const k = j * F.nx + i, v = [Tat(F, k), Tat(F, k + 1), Tat(F, k + F.nx + 1), Tat(F, k + F.nx)];
        if (!(v[0] < 1e9 && v[1] < 1e9 && v[2] < 1e9 && v[3] < 1e9)) continue;
        const P = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], cr = [];
        for (let e = 0; e < 4; e++) {
          const a = v[e], b = v[(e + 1) % 4]; if ((a < lv) === (b < lv)) continue;
          const u = (lv - a) / (b - a), pa = P[e], pb = P[(e + 1) % 4];
          cr.push([F.x0 + (pa[0] + (pb[0] - pa[0]) * u + 0.5) * F.cell, F.y0 + (pa[1] + (pb[1] - pa[1]) * u + 0.5) * F.cell]);
        }
        for (let q = 0; q + 1 < cr.length; q += 2) seg.push(cr[q][0], cr[q][1], cr[q + 1][0], cr[q + 1][1]);
      }
      // label position: the segment midpoint nearest the middle of the pad-to-pad line, offset to one side
      const mx = (F.A[0] + F.Bp[0]) / 2, my = (F.A[1] + F.Bp[1]) / 2; let lb = null, ld = Infinity;
      for (let q = 0; q < seg.length; q += 4) { const x = (seg[q] + seg[q + 2]) / 2, y = (seg[q + 1] + seg[q + 3]) / 2, dd = Math.hypot(x - mx, y - my); if (dd < ld) { ld = dd; lb = [x, y]; } }
      return { lv, seg, label: lb };
    });
  }

  // ---------- net, solve, seed ----------
  function solve(page) {
    const S = page.state; if (!S.F) return;
    CL.solve(S.F, W); S.altDirty = performance.now(); buildImage(page); S.dirtyRoute = true;
  }
  /**
   * seed: the optimum (string-pulled), simplified toward 6 vertices by dropping the vertex whose removal costs least
   * while staying legal and within +8 % of the optimum; then ONE middle vertex is pulled out of the valley (scan of directions and 1.5-9 mm distances),
   * keeping the legal candidate whose excess is closest to +45 % (target band 30-60 %). That vertex gets a hint arrow
   * back to where it came from until the first drag.
   */
  function seedRoute(page) {
    const S = page.state, F = S.F, A = F.A, B = F.Bp;
    S.hint = null;
    if (!F.opt) { S.route = [A.slice(), [(A[0] + B[0]) / 2 + 2, (A[1] + B[1]) / 2 + 2], B.slice()]; S.seed = S.route.map(p => p.slice()); return; }
    const opt = cost(F.optTerms), legal = r => !CL.polyTerms(F, W, r)[5];
    let r = F.opt.map(p => p.slice()); const gOpt = CL.minGap(F, F.opt).gap;
    while (r.length > 6) {
      let bi = -1, bc = Infinity;
      for (let i = 1; i < r.length - 1; i++) { const q = r.filter((_, j) => j !== i), t = CL.polyTerms(F, W, q); if (t[5] || CL.minGap(F, q).gap < Math.min(F.gmin, gOpt)) continue; const c = CL.sum(t); if (c < bc) { bc = c; bi = i; } }
      if (bi < 0 || (bc / W.len > opt * 1.08 && r.length <= 8)) break; r.splice(bi, 1);
    }
    if (r.length < 4) { // too few corners: add midpoints so there is a middle vertex to pull
      const q = [r[0]]; for (let i = 1; i < r.length; i++) { q.push([(r[i - 1][0] + r[i][0]) / 2, (r[i - 1][1] + r[i][1]) / 2]); q.push(r[i]); } r = q;
    }
    let best = null, bs = Infinity; const g0 = CL.minGap(F, r).gap;
    for (let k = 1; k < r.length - 1; k++) for (let a = 0; a < 24; a++) for (let d = 1.5; d <= 9; d += 0.5) {
      const an = a * Math.PI / 12, q = r.map(p => p.slice()); q[k] = [r[k][0] + d * Math.cos(an), r[k][1] + d * Math.sin(an)];
      if (CL.bilin(F, F.B.edge, q[k][0], q[k][1]) < 0.5) continue;
      const t = CL.polyTerms(F, W, q); if (t[5]) continue;
      const g = CL.minGap(F, q).gap; if (g < Math.min(F.gmin, g0) - 1e-3) continue;
      const ex = cost(t) / opt - 1; if (ex < 0.3 || ex > 0.6) continue;
      const sc = Math.abs(ex - 0.45) - CL.crossings(F, q) * 0.01; if (sc < bs) { bs = sc; best = { q, k, home: r[k].slice() }; }
    }
    if (best) { S.route = best.q; S.hint = { k: best.k, home: best.home }; }
    else S.route = r;
    S.seed = S.route.map(p => p.slice());
  }
  /** zoom to the net: pads, optimum and seed with a 4 mm margin */
  function focusNet(page) {
    const S = page.state, F = S.F, pts = [F.A, F.Bp].concat(F.opt || [], S.route), bb = G.bbox(pts), m = 3;
    const box = [bb[0] - m, bb[1] - m, bb[2] + m, bb[3] + m], w = box[2] - box[0], h = box[3] - box[1];
    const minW = 22; if (w < minW) { box[0] -= (minW - w) / 2; box[2] += (minW - w) / 2; }
    const v = page.view; v.resize(); v.fit(box, 0.02);
    // slide the spare margin onto the board rather than off it (no empty void beyond the outline when avoidable)
    const bb2 = page.board.bbox, [, top] = v.toBoard(0, 0), [, bot] = v.toBoard(0, v.h);
    if (top < bb2[1]) { const sh = Math.min(bb2[1] - top, box[1] - top, Math.max(0, bb2[3] - bot)); if (sh > 0) v.oy -= sh * v.scale; }
    else if (bot > bb2[3]) { const sh = Math.min(bot - bb2[3], bot - box[3], Math.max(0, top - bb2[1])); if (sh > 0) v.oy += sh * v.scale; }
  }
  function setNet(page, net) {
    const S = page.state; S.F = CL.netFields(grid(page), net, fieldOpts(page)); solve(page); S.altDirty = 0; S.alt = altOf(S.F);
    S.drawing = false; S.blind = null; S.blindRes = null; S.ghost = null; seedRoute(page); focusNet(page); S.dirtyRoute = true; S.relaxState = null;
    syncButtons(page);
    const sel = document.getElementById('c-net'); if (sel) sel.value = String(net);
    const ag = document.getElementById('c-aggr'); if (ag) ag.textContent = S.F.aggr.length ? S.F.aggr.join(', ') : 'none on this layer';
  }

  // ---------- interaction helpers ----------
  function hitVertex(page, pt, interiorOnly) {
    const S = page.state, r = page.view.px(9); let best = -1, bd = r;
    S.route.forEach((p, i) => { if (interiorOnly && (i === 0 || i === S.route.length - 1)) return; const d = G.dist(p[0], p[1], pt.x, pt.y); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function hitSegment(page, pt) {
    const S = page.state, r = page.view.px(6); let best = -1, bd = r;
    for (let i = 1; i < S.route.length; i++) { const d = G.distPointSeg(pt.x, pt.y, S.route[i - 1][0], S.route[i - 1][1], S.route[i][0], S.route[i][1]); if (d < bd) { bd = d; best = i - 1; } }
    return best;
  }
  function nearTarget(page, pt) {
    const F = page.state.F, pb = page.board.pads[F.padB];
    return LAB.hit.pad(page.board, pt.x, pt.y) === F.padB || G.dist(pt.x, pt.y, pb.x, pb.y) < Math.max(0.6, page.view.px(10));
  }
  function finishDrawing(page) {
    const S = page.state; S.routeRev = (S.routeRev || 0) + 1; S.route.push(S.F.Bp.slice()); S.drawing = false; S.dirtyRoute = true;
  }
  function startDrawing(page) {
    const S = page.state; S.prevRoute = S.route; S.route = [S.F.A.slice()]; S.drawing = true; S.dirtyRoute = true;
  }
  function syncButtons(page) {
    const S = page.state, bf = document.getElementById('c-field'), bb = document.getElementById('c-blind');
    if (bf) bf.textContent = 'Field: ' + (UI.field ? 'on' : 'off');
    if (bb) { bb.textContent = S.blind === 'routing' ? 'Reveal' : 'Blind test'; bb.classList.toggle('primary', S.blind === 'routing'); }
  }
  function fieldVisible(page) { return UI.field && page.state.blind !== 'routing'; }

  function blindClick(page) {
    const S = page.state;
    if (S.blind !== 'routing') { S.blind = 'routing'; S.blindRes = null; S.ghost = null; UI.field = false; startDrawing(page); S.prevRoute = null; }
    else {
      if (S.drawing) finishDrawing(page);
      measure(page); const m = S.metrics;
      S.blindRes = { cost: m.cost, excess: excessOf(m.cost, S.F) }; S.ghost = S.route.map(p => p.slice());
      S.blind = 'revealed'; UI.field = true;
    }
    S.dirtyRoute = true; syncButtons(page);
  }

  // ---------- relax and feel ----------
  /** cost of the two segments touching vertex k (mm-eq) */
  function localCost(F, pts, k) {
    const o = CL.zero(); CL.segTerms(F, W, pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], o); CL.segTerms(F, W, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], o);
    return cost(o);
  }
  /**
   * one relax iteration: each interior vertex tries a step of eta x resultant, capped at its own step size (starts at
   * 0.05 mm). A step that does not lower the local cost is undone and that vertex's step size halves; a vertex is at
   * rest when |resultant| < tol or its step size is under 0.002 mm. Monotone, so it cannot oscillate.
   */
  function localBlocked(F, pts, k) {
    const o = CL.zero(); CL.segTerms(F, W, pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], o); const a = o[5]; o[5] = 0;
    CL.segTerms(F, W, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], o); return a + o[5];
  }
  function relaxStep(page) {
    const S = page.state; if (!routeComplete(S) || S.route.length < 3 || S.blind === 'routing') { S.relaxState = 'nothing to relax'; return; }
    if (!S.relaxSz || S.relaxSz.length !== S.route.length || S.relaxRev !== S.routeRev) S.relaxSz = S.route.map(() => RELAX_STEP);
    let res = 0, active = 0;
    for (let k = 1; k < S.route.length - 1; k++) {
      const r = resultant(gradAt(S.F, S.route, k)), m = Math.hypot(r[0], r[1]); res = Math.max(res, m);
      if (m < RELAX_TOL || S.relaxSz[k] < 0.002) continue;
      active++;
      let sx = r[0] * RELAX_ETA, sy = r[1] * RELAX_ETA; const sl = Math.hypot(sx, sy), cap = S.relaxSz[k];
      if (sl > cap) { sx *= cap / sl; sy *= cap / sl; }
      const before = localCost(S.F, S.route, k), old = S.route[k].slice(), loc = () => [S.route[k - 1], S.route[k], S.route[k + 1]];
      const g0 = CL.minGap(S.F, loc()).gap, x0 = CL.crossings(S.F, loc()), b0 = localBlocked(S.F, S.route, k);
      S.route[k][0] += sx; S.route[k][1] += sy;
      const g1 = CL.minGap(S.F, loc()).gap, rule = S.F.gmin;
      // geometric guard: never take the gap under the rule, never lower it when already under, never add a crossing
      const gapBad = g0 >= rule ? g1 < rule : g1 < g0;
      if (localCost(S.F, S.route, k) >= before || gapBad || CL.crossings(S.F, loc()) > x0 || localBlocked(S.F, S.route, k) > b0) { S.route[k] = old; S.relaxSz[k] *= 0.5; }
    }
    S.relaxRev = S.routeRev;
    S.relaxState = active ? `settling · |∇| ${res.toFixed(2)}` : 'settled';
    S.dirtyRoute = true;
  }
  function feelApply(page) {
    const S = page.state, d = S.drag; if (!d || d.kind !== 'v' || !d.cursor) return;
    const k = d.k; S.route[k] = d.cursor.slice();
    if (!UI.feel || S.blind === 'routing') return;
    const r = resultant(gradAt(S.F, S.route, k)); let ox = FEEL_GAMMA * r[0], oy = FEEL_GAMMA * r[1]; const l = Math.hypot(ox, oy);
    if (l > FEEL_MAX) { ox *= FEEL_MAX / l; oy *= FEEL_MAX / l; }
    S.route[k] = [d.cursor[0] + ox, d.cursor[1] + oy];
  }

  // ---------- drawing ----------
  function arrow(ctx, view, x, y, vx, vy, color, width) {
    let px = Math.hypot(vx, vy) * ARROW_PX; if (px < 3) return; const capped = px > ARROW_MAX; if (capped) px = ARROW_MAX;
    const [sx, sy] = view.toScreen(x, y), ux = vx / Math.hypot(vx, vy), uy = vy / Math.hypot(vx, vy), ex = sx + ux * px, ey = sy + uy * px, hd = Math.min(8, px * 0.45);
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex - ux * hd * 0.6, ey - uy * hd * 0.6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - ux * hd - uy * hd * 0.5, ey - uy * hd + ux * hd * 0.5); ctx.lineTo(ex - ux * hd + uy * hd * 0.5, ey - uy * hd - ux * hd * 0.5); ctx.closePath(); ctx.fill();
    if (capped) { ctx.beginPath(); ctx.moveTo(ex - uy * hd * 0.7, ey + ux * hd * 0.7); ctx.lineTo(ex + uy * hd * 0.7, ey - ux * hd * 0.7); ctx.stroke(); }
  }
  function drawLegend(page, ctx, view) {
    const S = page.state, F = S.F, ink = LAB.css('ink') || '#e4e1d8', muted = LAB.css('muted') || '#8a877e';
    const fvis = fieldVisible(page), w = fvis ? 330 : 300, h = fvis ? 136 : 30;
    // place the legend in the canvas corner that covers the fewest route, optimum and net-pad points
    const pts = F ? S.route.concat(F.opt || [], [F.A, F.Bp], S.alt ? S.alt.path : []) : [];
    const sp = pts.map(p => view.toScreen(p[0], p[1])), corners = [[view.w - w - 12, 12], [12, 12], [view.w - w - 12, view.h - h - 34], [12, view.h - h - 34]];
    let x = corners[0][0], y = corners[0][1], bc = Infinity;
    for (const [cx, cy] of corners) { const n = sp.filter(q => q[0] > cx - 20 && q[0] < cx + w + 20 && q[1] > cy - 20 && q[1] < cy + h + 20).length; if (n < bc) { bc = n; x = cx; y = cy; } }
    ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.strokeStyle = '#2a2c2f'; ctx.lineWidth = 1; ctx.fillRect(x, y, w, h); ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    if (fvis) { ctx.fillStyle = muted; ctx.fillText('EXTRA COST OF ROUTING THROUGH HERE', x + 10, y + 8); }
    if (F && fvis) { ctx.fillStyle = ink; ctx.textAlign = 'right'; ctx.fillText(`${page.board.nets[F.net].name} · ${F.L}`, x + w - 10, y + 8); ctx.textAlign = 'left'; }
    const bx = x + 10, by = y + 24, bw = w - 20, bh = 10;
    if (fieldVisible(page)) {
      for (let i = 0; i < bw; i++) { const c = rampRGBA(i / bw); ctx.fillStyle = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${c[3] / 255})`; ctx.fillRect(bx + i, by, 1, bh); }
      ctx.strokeStyle = ink; ctx.lineWidth = 1;
      LEVELS.forEach(lv => { const xx = bx + bw * lv / CAP; ctx.beginPath(); ctx.moveTo(xx + 0.5, by - 2); ctx.lineTo(xx + 0.5, by + bh + 2); ctx.stroke(); });
      ctx.fillStyle = ink; ctx.textAlign = 'center';
      [0].concat(LEVELS, [CAP]).forEach(lv => ctx.fillText(lv === CAP ? `≥${CAP}` : String(lv), bx + bw * lv / CAP, by + bh + 4));
      ctx.textAlign = 'left'; ctx.fillStyle = muted;
      ctx.fillText(`mm-equivalent · cell ${F ? F.cell : '?'} mm · contours ${LEVELS.join(', ')}`, bx, by + bh + 18);
      ctx.fillStyle = 'rgba(6,7,8,0.8)'; ctx.fillRect(bx, by + bh + 34, 10, 10); ctx.fillStyle = muted;
      ctx.fillText('blocked: pads, vias + 0.2 mm rule; edge 0.3 mm', bx + 16, by + bh + 34);
    } else { ctx.fillStyle = muted; ctx.fillText((S.blind === 'routing' ? 'field hidden: blind test' : 'field off (F)') + (F ? ` · ${page.board.nets[F.net].name} · ${F.L}` : ''), x + 10, y + 10); return; }
    // arrow key
    const ay = y + h - 34; ctx.textAlign = 'left';
    if (UI.arrows && S.blind !== 'routing') {
      let xx = bx; TERMS.forEach(t => { ctx.fillStyle = TCOL[t]; ctx.fillRect(xx, ay + 3, 12, 3); ctx.fillStyle = muted; const nm = TSHORT[t]; ctx.fillText(nm, xx + 16, ay); xx += 16 + ctx.measureText(nm).width + 8; });
      ctx.fillStyle = ink; ctx.fillRect(bx, ay + 17, 12, 4); ctx.fillStyle = muted; ctx.fillText(`resultant · ${ARROW_PX} px per mm-eq/mm · ⊥ bar: capped`, bx + 16, ay + 14);
    } else { ctx.fillStyle = muted; ctx.fillText('arrows hidden', bx, ay + 4); }
  }

  function draw(page, ctx, view) {
    const S = page.state, F = S.F, b = page.board, fv = fieldVisible(page) && F;
    view.board(ctx); LAB.draw.outline(ctx, view, b);
    if (fv) {
      ctx.imageSmoothingEnabled = true; ctx.drawImage(S.img, F.x0, F.y0, F.nx * F.cell, F.ny * F.cell);
      ctx.lineWidth = view.px(1); ctx.strokeStyle = 'rgba(228,225,216,0.55)';
      for (const c of S.contours) { ctx.beginPath(); for (let q = 0; q < c.seg.length; q += 4) { ctx.moveTo(c.seg[q], c.seg[q + 1]); ctx.lineTo(c.seg[q + 2], c.seg[q + 3]); } ctx.stroke(); }
    }
    // board copper, muted so the field reads first
    const L = F ? F.L : 'F.Cu', own = F ? F.net : -1;
    LAB.draw.tracks(ctx, view, b, { color: t => t.net === own ? '#5a5750' : (t.layer === L ? '#6b7178' : '#3a3e43'), alpha: fv ? 0.5 : 0.85 });
    LAB.draw.vias(ctx, view, b, { color: v => v.net === own ? '#9aa0a6' : '#6b7178' });
    LAB.draw.pads(ctx, view, b, { color: p => p.net === own ? '#e4e1d8' : (fv ? '#596068' : LAB.netColor(b, p.net)), highlight: F ? new Set([F.padA, F.padB]) : null });
    LAB.draw.footprints(ctx, view, b, { labels: false });
    if (!F) return;
    // the net's own existing tracks are faint dashed: it is being routed fresh
    // optimum hint
    if (fv && UI.optimum && F.opt) {
      ctx.beginPath(); F.opt.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.strokeStyle = 'rgba(14,15,16,0.85)'; ctx.lineWidth = view.px(3); ctx.stroke();
      ctx.setLineDash([view.px(5), view.px(4)]); ctx.strokeStyle = '#e4e1d8'; ctx.lineWidth = view.px(1.4); ctx.stroke(); ctx.setLineDash([]);
    }
    if (S.ghost) {
      ctx.setLineDash([view.px(6), view.px(4)]); ctx.strokeStyle = 'rgba(138,135,126,0.9)'; ctx.lineWidth = view.px(2);
      ctx.beginPath(); S.ghost.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); ctx.setLineDash([]);
    }
    // route
    const pts = S.drawing && page.mouse ? S.route.concat([[page.mouse.x, page.mouse.y]]) : S.route;
    const crit = LAB.css('critical') || '#ff5a4a';
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // dark casing so the white route reads on the pale valley floor
    ctx.strokeStyle = 'rgba(8,9,10,0.9)'; ctx.lineWidth = Math.max(W_TRACE, view.px(2.2)) + view.px(3);
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
    for (let i = 1; i < pts.length; i++) {
      const pv = S.drawing && i === pts.length - 1;
      const sb = S.segBlk ? S.segBlk[i - 1] : 0; ctx.strokeStyle = sb === 2 || (sb && S.blind !== 'routing') ? crit : '#ffffff'; ctx.globalAlpha = pv ? 0.6 : 1;
      ctx.lineWidth = Math.max(W_TRACE, view.px(2.2)); if (pv) ctx.setLineDash([view.px(4), view.px(3)]);
      ctx.beginPath(); ctx.moveTo(pts[i - 1][0], pts[i - 1][1]); ctx.lineTo(pts[i][0], pts[i][1]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (fv && UI.optimum && S.alt) {
      const P = S.alt.path; ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
      ctx.strokeStyle = 'rgba(8,9,10,0.8)'; ctx.lineWidth = view.px(4); ctx.setLineDash([view.px(3), view.px(4)]); ctx.stroke();
      ctx.strokeStyle = '#e4e1d8'; ctx.lineWidth = view.px(2); ctx.stroke(); ctx.setLineDash([]);
    }
    view.screen(ctx);
    S.route.forEach((p, i) => {
      const [sx, sy] = view.toScreen(p[0], p[1]), end = i === 0 || i === S.route.length - 1;
      ctx.fillStyle = end ? '#e4e1d8' : '#0e0f10'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.rect(sx - 4.5, sy - 4.5, 9, 9); ctx.fill(); ctx.stroke();
    });
    // feel thread
    if (S.drag && S.drag.kind === 'v' && S.drag.cursor && UI.feel) {
      const [ax, ay] = view.toScreen(S.drag.cursor[0], S.drag.cursor[1]), p = S.route[S.drag.k], [bx2, by2] = view.toScreen(p[0], p[1]);
      ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx2, by2); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(ax, ay, 3, 0, Math.PI * 2); ctx.stroke();
    }
    // hint: dashed arrow from the pulled-out seed vertex back into the valley, until the first drag
    if (S.hint && fieldVisible(page) && S.route[S.hint.k]) {
      const p = S.route[S.hint.k], [ax, ay] = view.toScreen(p[0], p[1]), [bx, by] = view.toScreen(S.hint.home[0], S.hint.home[1]);
      const L = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / L, uy = (by - ay) / L;
      ctx.strokeStyle = LAB.ACCENT; ctx.fillStyle = LAB.ACCENT; ctx.lineWidth = 2; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(ax + ux * 10, ay + uy * 10); ctx.lineTo(bx - ux * 8, by - uy * 8); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx - ux * 10 - uy * 5, by - uy * 10 + ux * 5); ctx.lineTo(bx - ux * 10 + uy * 5, by - uy * 10 - ux * 5); ctx.closePath(); ctx.fill();
      ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const lab = 'drag into the bright valley', tw = ctx.measureText(lab).width + 8, lx = (ax + bx) / 2 + 10, ly = (ay + by) / 2;
      ctx.fillStyle = 'rgba(14,15,16,0.88)'; ctx.fillRect(lx, ly - 9, tw, 18); ctx.fillStyle = LAB.ACCENT; ctx.fillText(lab, lx + 4, ly);
    }
    // arrows
    if (UI.arrows && fieldVisible(page) && !S.drawing) {
      for (let k = 1; k < S.route.length - 1; k++) {
        const g = S.grads[k]; if (!g) continue; const p = S.route[k];
        const focus = S.drag && S.drag.kind === 'v' ? S.drag.k : S.drag && S.drag.kind === 's' ? S.drag.i : S.hoverK;
        const full = UI.relaxKey || UI.relaxBtn || (focus != null && focus >= 0 && Math.abs(k - focus) <= 1);
        if (full) TERMS.forEach((t, ti) => arrow(ctx, view, p[0], p[1], g[ti][0], g[ti][1], TCOL[t], 2));
        const r = resultant(g); arrow(ctx, view, p[0], p[1], r[0], r[1], '#ffffff', full ? 3.5 : 1.5);
      }
    }
    // runner-up corridor label
    if (fv && UI.optimum && S.alt && F.optTerms) {
      const P = S.alt.path, q = P[Math.floor(P.length / 2)], [sx, sy] = view.toScreen(q[0], q[1]);
      const ext = cost(S.alt.terms) - cost(F.optTerms), lab = `runner-up +${Math.max(0, ext).toFixed(1)} mm-eq · ${CL.crossings(F, P)} crossings (best at w_cross ${isFinite(S.alt.cross) ? S.alt.cross : '∞'})`;
      ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(lab).width + 8; ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(sx + 6, sy - 8, tw, 16); ctx.fillStyle = '#e4e1d8'; ctx.fillText(lab, sx + 10, sy);
    }
    // contour labels
    if (fv && S.contours) {
      ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const c of S.contours) if (c.label) { const [sx, sy] = view.toScreen(c.label[0], c.label[1]); const s = c.lv + ' mm-eq'; const tw = ctx.measureText(s).width + 6; ctx.fillStyle = 'rgba(14,15,16,0.8)'; ctx.fillRect(sx - tw / 2, sy - 7, tw, 14); ctx.fillStyle = '#e4e1d8'; ctx.fillText(s, sx, sy); }
    }
    // preview running cost
    if (S.drawing && page.mouse && S.metrics) {
      ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      const s = S.blind === 'routing' ? `${S.metrics.len.toFixed(1)} mm` : `${S.metrics.cost.toFixed(1)} mm-eq · ${S.metrics.len.toFixed(1)} mm`;
      ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(page.mouse.px + 12, page.mouse.py + 12, ctx.measureText(s).width + 8, 16);
      ctx.fillStyle = LAB.ACCENT; ctx.fillText(s, page.mouse.px + 16, page.mouse.py + 14);
    }
    drawLegend(page, ctx, view);
  }

  // ---------- page ----------
  const controls = `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">
      <button class="ax-btn" id="c-field">Field: on</button>
      <button class="ax-btn" id="c-blind">Blind test</button>
      <button class="ax-btn" id="c-relax">Hold: relax (R)</button>
      <button class="ax-btn" id="c-draw">Draw new route</button>
    </div>
    <p class="ax-cap" style="margin:-4px 0 10px">Relax is local descent: it keeps the route’s side of every obstacle. The terrain is global: it is the best route through each point over all topologies.</p>
    <label class="ax-label">Net (or click a pad)</label>
    <select id="c-net" style="width:100%;margin:4px 0 10px"></select>
    ${TERMS.map(t => `<label class="ax-label" style="display:flex;justify-content:space-between"><span><span style="display:inline-block;width:10px;height:3px;background:${TCOL[t]};vertical-align:middle;margin-right:6px"></span>${TNAME[t]}${t === 'cross' ? '' : ' weight'}</span><span id="v-${t}">${W[t]}${t === 'cross' ? ' mm-eq' : ''}</span></label>
      <input type="range" id="w-${t}" min="${t === 'len' ? 0.2 : 0}" max="${t === 'cross' ? CROSS_INF : t === 'cpl' ? 30 : t === 'len' ? 3 : 10}" step="${t === 'len' ? 0.1 : 0.5}" value="${W[t]}" style="width:100%">`).join('')}
    <div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:8px;font-size:12px">
      <label><input type="checkbox" id="c-opt" checked> optimum line</label>
      <label><input type="checkbox" id="c-arrows" checked> arrows</label>
      <label><input type="checkbox" id="c-feel"> feel mode</label>
    </div>
    <p class="ax-cap" style="margin-top:8px">Aggressors on this layer (name-based guess from the kit's intent): <span id="c-aggr">–</span></p>`;

  const page = LAB.page({
    num: '14', title: 'Cost landscape', stream: 'C fields', board: 'esp32s3', boards: ['esp32s3', 'qwiic', 'motor'],
    idea: 'Pick a net and the board becomes terrain: each point is colored by how much worse the best route gets if forced through it. Bright valleys are corridors; every vertex you place carries one arrow per design concern showing where that concern wants it to go.',
    assumption: 'With the landscape and arrows on, a hand-drawn route ends within 10 % of the optimum cost for the weights set, where a blind route is more than 25 % over. Second, by feel: do the per-concern arrows tell you something the heatmap alone does not?',
    tryThis: [
      'Drag the marked vertex (dashed arrow) into the bright valley and watch Excess fall. Then pull any vertex across the tracks and hold <b>R</b>: relax polishes but cannot bring it back across. Relax is local descent: it keeps the route’s side of every obstacle; the terrain is global: it is the best route through each point over all topologies.',
      'Move the <b>crossing (layer hop)</b> slider from 6 down to 0 and up to ∞: at a low price the optimum hops straight across other nets’ tracks, at a high one it takes the long way round. The dashed line is the optimum; where a net has a second corridor within reach, a dotted line shows it with its extra cost (pick other nets from the list to find one).',
      'Press <b>Blind test</b>: draw the route click by click with no field, click the target pad, then <b>Reveal</b> and improve it with the field on. During the blind test only DRC-style blocking stays visible (red segment and “blocked” where it hits another net’s pad or via, or the edge); every cost, gap and crossing readout is hidden.'],
    faked: [
      'One layer (the one with most of the net’s pads), no vias. The net is routed fresh: its own existing tracks are removed from the obstacles and drawn faint; its own pads are open. Zones are ignored as obstacles.',
      '<span id="c-res">Raster 0.1 mm per cell</span> ( 0.2 mm on boards over 1700 mm²). Trace width 0.25 mm. Blocking rule: see the hard-wall note below. g = exact distance from the cell centre to the nearest other-net pad, track or via edge on this layer (beyond 1.5 mm: distance transform of the copper raster), minus half the trace.',
      'Cost per mm: c = w_len + w_clr·P_clr + w_cpl·P_cpl + w_edge·P_edge, with P_clr = max(0, 1 − (g − g_min)/(2 g_min))², P_edge = max(0, 1 − e/1 mm) (e = distance to outline), P_cpl = Σ over aggressor track samples on this layer within 3 mm of 1/(1 + (D/h)²)·Δs/1 mm, h = dielectric to the next copper layer from the stackup (0.2104 mm). Aggressors are the kit’s name-based guess. Weights are your sliders, not physics.',
      '“mm-equivalent” = cost ÷ w_len: millimetres of plain trace that cost the same. Through-cost T(x) = d_s(x) + d_t(x) − d_s(target), from two 8-connected Dijkstra passes (octile steps, step cost = mean cell cost × step length), shown up to 10 mm-eq; contours at 1, 3, 6.',
      'Route cost: midpoint-rule line integral of c along your polyline every 0.1 mm, bilinear-sampled, split by term. Optimum = the Dijkstra path string-pulled (a shortcut is taken only if unblocked and no costlier) and re-integrated the same way; Excess = route ÷ optimum − 1. The 8-connected raster alone overestimates any-angle length by up to 8 %. Min gap: exact segment distances to other-net pad polygons and vias on the layer, plus exact segment distances to other-net tracks the route does not cross (crossed tracks are left out: a track segment counts as crossed when the route centerline comes within the track’s half width of its centerline, so clipping a track corner also counts; the tile label says so).',
      'Per-concern arrows are drawn on the hovered or dragged vertex and its two neighbours (all vertices while relax is held); other vertices show only a thin resultant; arrows are capped at 45 px. Arrows: minus the gradient of each term’s integral with respect to the vertex, central differences ±0.05 mm, in mm-eq per mm moved, drawn 22 px per unit; under 3 px hidden. Relax: each vertex tries 0.1 × resultant, capped 0.05 mm per frame; a step that does not lower its local cost, enters a blocked cell, adds a crossing, takes the true Min gap under the rule (or lowers it when already under) is undone and its cap halves; at rest below |∇| 0.03 mm-eq/mm or a cap under 0.002 mm (the Relax tile shows settling / settled). Feel mode: vertex = cursor + 0.6 × resultant, capped 1.5 mm.',
      '<b>One routing layer is shown.</b> Other nets’ tracks are soft: a crossing stands for two vias and a hop to another layer, whose own congestion is not modeled. Cells within the clearance of an other-net track cost w_cross / (track width + 2 × clearance + trace width) extra per mm, so a square crossing costs about w_cross mm-eq and running along on top of a track costs far more. At ∞ the crossing zone is blocked (one layer only). Other nets’ pads and vias (plus clearance) stay hard-blocked. P_clr is computed from pads and vias at full weight plus tracks the route runs beside at half weight, and is zero inside the crossing zone. Crossings = proper intersections of the route’s segments with other-net track segments on the layer. Runner-up corridor = the optimum at the first of w_cross = ∞, 30, 2, 0 whose path lies more than 1 mm (sampled Hausdorff) from your optimum, re-priced at your weights; its label gives the extra cost.',
      'Why most nets have few options: other nets’ pads and the board edge are hard walls; tracks can be hopped at a price. Blocking is conservative: a 0.1 mm cell is blocked if any part of it is within clearance + half the trace of an other-net pad or via, or within 0.3 mm edge clearance + half the trace of the outline. Exception: within 0.5 mm of the two end pads the trace may neck down to the pad width (as in KiCad fanout), so there only copper overlap blocks, and Min gap skips that escape zone. String-pull shortcuts must keep the exact pad/via gap at or above the rule.',
      'Nets with more than two pads route between the two farthest-apart pads. Other nets do not react to this one. On esp32s3 almost no signal net has a one-layer path once every other net’s copper is fixed (the real board uses vias); the net list marks them “no 1-layer path”, and the crossing slider at ∞ reproduces that wall. The default net is picked automatically: pads 8-25 mm apart, optimum far from the straight line, bonus when the runner-up corridor differs.',
      '<span id="c-self">Self-check: computing…</span>'],
    tiles: [
      { id: 'cost', label: 'Route cost', unit: 'mm-eq', digits: 1 },
      { id: 'terms', label: 'Cost split', unit: 'mm-eq' },
      { id: 'opt', label: 'Optimum', unit: 'mm-eq', digits: 1 },
      { id: 'excess', label: 'Excess', unit: '%', digits: 0 },
      { id: 'len', label: 'Length', unit: 'mm', digits: 1 },
      { id: 'gap', label: 'Min gap', unit: 'mm', digits: 2 },
      { id: 'cross', label: 'Crossings · opt' },
      { id: 'score', label: 'Blind test' },
      { id: 'relax', label: 'Relax |∇|' },
    ],
    controls,
    hint: 'drag vertex · dbl-click: add · right-click: delete · click pad: net · hold R: relax · F: field · right-drag: pan',
    onBoard(page) {
      const S = page.state; S.route = []; S.grads = [];
      const B = grid(page);
      const res = document.getElementById('c-res'); if (res) res.textContent = `Raster ${B.cell} mm per cell (${B.nx} × ${B.ny})`;
      const sel = document.getElementById('c-net');
      const pick = autoPick(page), rc = reachCache[page.boardName] || {};
      if (sel) sel.innerHTML = candidates(page.board).sort((a, b) => a.name.localeCompare(b.name)).map(c => `<option value="${c.net}">${c.name} (${c.d.toFixed(1)} mm${rc[c.net] ? '' : ', no 1-layer path'})</option>`).join('');
      UI.field = true;
      setNet(page, pick);
    },
    frame(page) {
      const S = page.state; if (!S.F) return;
      if (S.dirtySolve) { S.dirtySolve = false; solve(page); }
      // runner-up corridor costs 2-3 more Dijkstra passes: recompute once the sliders have been still for 150 ms
      if (S.altDirty && performance.now() - S.altDirty > 150) { S.altDirty = 0; S.alt = altOf(S.F); }
      if (UI.relaxKey || UI.relaxBtn) relaxStep(page);
      else if (S.relaxState && S.relaxState.startsWith('settling')) S.relaxState = 'released';
      feelApply(page);
      if (S.dirtyRoute || S.drawing || (S.drag && S.drag.cursor)) { S.dirtyRoute = false; measure(page); }
      updateTiles(page);
    },
    draw,
    drag: {
      down(page, pt, ev) {
        const S = page.state; if (!S.F) return false; page.tip(null);
        if (S.drawing) {
          if (nearTarget(page, pt) && S.route.length >= 1) finishDrawing(page);
          else S.route.push([pt.x, pt.y]);
          S.dirtyRoute = true; return true;
        }
        const v = hitVertex(page, pt, true);
        if (v > 0) {
          S.hint = null;
          if (ev.altKey) { S.route.splice(v, 1); S.dirtyRoute = true; S.routeRev = (S.routeRev || 0) + 1; return true; }
          S.drag = { kind: 'v', k: v, cursor: [pt.x, pt.y] }; return true;
        }
        const sgi = hitSegment(page, pt);
        if (sgi >= 0) { S.hint = null; S.drag = { kind: 's', i: sgi, last: [pt.x, pt.y] }; return true; }
        const pi = LAB.hit.pad(page.board, pt.x, pt.y);
        if (pi >= 0) {
          const n = page.board.pads[pi].net, ok = candidates(page.board).some(c => c.net === n);
          if (ok && n !== S.F.net) { setNet(page, n); return true; }
        }
        return false;
      },
      move(page, pt) {
        const S = page.state, d = S.drag; if (!d) return;
        if (d.kind === 'v') d.cursor = [pt.x, pt.y];
        else {
          const dx = pt.x - d.last[0], dy = pt.y - d.last[1]; d.last = [pt.x, pt.y];
          for (const k of [d.i, d.i + 1]) if (k > 0 && k < S.route.length - 1) { S.route[k][0] += dx; S.route[k][1] += dy; }
        }
        S.dirtyRoute = true; S.routeRev = (S.routeRev || 0) + 1;
      },
      up(page) { const S = page.state; if (S.drag && S.drag.kind === 'v') { feelApply(page); } S.drag = null; S.dirtyRoute = true; },
    },
    hover(page, pt) {
      const S = page.state, F = S.F; if (!F) return;
      S.hoverK = hitVertex(page, pt, true);
      if (S.drawing) { S.dirtyRoute = true; page.tip(null); return; }
      const pi = LAB.hit.pad(page.board, pt.x, pt.y);
      let s = '';
      if (pi >= 0) { const p = page.board.pads[pi]; s = `${p.ref}.${p.num} · ${page.board.nets[p.net].name || 'no net'}`; }
      if (fieldVisible(page)) {
        const k = F.idx(pt.x, pt.y), T = Tat(F, k);
        s += (s ? '<br>' : '') + (F.blocked[k] ? 'blocked' : `through-cost ${isFinite(T) ? Math.max(0, T).toFixed(1) + ' mm-eq' : 'unreachable'} · gap ${F.g[k].toFixed(2)} mm`);
      }
      page.tip(s || null, pt.px, pt.py);
    },
  });

  // ---------- controls wiring ----------
  const $ = id => document.getElementById(id);
  const toggleField = () => { const S = page.state; if (S.blind === 'routing') return; UI.field = !UI.field; syncButtons(page); };
  $('c-field').addEventListener('click', toggleField);
  $('c-blind').addEventListener('click', () => blindClick(page));
  $('c-draw').addEventListener('click', () => startDrawing(page));
  const rb = $('c-relax');
  rb.addEventListener('pointerdown', () => { UI.relaxBtn = true; });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(e => rb.addEventListener(e, () => { UI.relaxBtn = false; }));
  $('c-net').addEventListener('change', e => setNet(page, +e.target.value));
  TERMS.forEach(t => $('w-' + t).addEventListener('input', e => { const v = +e.target.value; W[t] = t === 'cross' && v >= CROSS_INF ? Infinity : v; $('v-' + t).textContent = isFinite(W[t]) ? W[t] + (t === 'cross' ? ' mm-eq' : '') : '∞ = one layer only'; page.state.dirtySolve = true; page.state.routeRev = (page.state.routeRev || 0) + 1; }));
  $('c-opt').addEventListener('change', e => { UI.optimum = e.target.checked; });
  $('c-arrows').addEventListener('change', e => { UI.arrows = e.target.checked; });
  $('c-feel').addEventListener('change', e => { UI.feel = e.target.checked; });
  window.addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.code === 'KeyF') toggleField();
    else if (e.code === 'KeyR') { UI.relaxKey = true; }
    else if (e.code === 'Escape') { const S = page.state; if (S.drawing && S.blind === 'routing') { S.route = [S.F.A.slice()]; S.dirtyRoute = true; } else if (S.drawing) { S.drawing = false; S.route = S.prevRoute || S.seed.map(p => p.slice()); S.dirtyRoute = true; } }
  });
  window.addEventListener('keyup', e => { if (e.code === 'KeyR') UI.relaxKey = false; });
  window.addEventListener('blur', () => { UI.relaxKey = false; UI.relaxBtn = false; });
  page.canvas.addEventListener('dblclick', e => {
    const S = page.state; const r = page.canvas.getBoundingClientRect(); const [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    if (S.drawing) {
      // the two clicks of the double-click each dropped a vertex at the same spot: drop them, then finish at the target
      while (S.route.length > 1 && G.dist(S.route[S.route.length - 1][0], S.route[S.route.length - 1][1], x, y) < page.view.px(6)) S.route.pop();
      finishDrawing(page); return;
    }
    const sgi = hitSegment(page, { x, y });
    if (sgi >= 0) { S.route.splice(sgi + 1, 0, [x, y]); S.dirtyRoute = true; S.routeRev = (S.routeRev || 0) + 1; }
  });
  page.canvas.addEventListener('contextmenu', e => {
    const S = page.state; const r = page.canvas.getBoundingClientRect(); const [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    const v = hitVertex(page, { x, y }, true); if (v > 0 && !S.drawing) { S.route.splice(v, 1); S.dirtyRoute = true; S.routeRev = (S.routeRev || 0) + 1; }
  });
  page.cfg.onReset = p => { p.reload(); };
  syncButtons(page);

  // self-check at load
  selfChk = CL.selfCheck();
  const sc = $('c-self');
  if (sc) sc.innerHTML = `<b>Self-check</b> (computed at load): length weight only, empty 80 × 40 grid at 0.2 mm, pads 13.00 mm apart (12 × 5 mm). Hand: <b>${selfChk.hand.toFixed(2)} mm</b>. Dijkstra raster: ${selfChk.raster.toFixed(2)} mm (+${((selfChk.raster / selfChk.hand - 1) * 100).toFixed(1)} %, octile bound ${selfChk.bound.toFixed(2)} mm). String-pulled polyline re-integrated: <b>${selfChk.poly.toFixed(2)} mm</b>.`;
  // canvas rect after layout settles, for the no-reflow check
  setTimeout(() => { const r = page.canvas.getBoundingClientRect(); window.CL14_RECT0 = [r.left, r.top, r.width, r.height].join(','); }, 400);
  window.CL14_DEBUG = { page, W, UI, selfChk, relaxStep, blindClick, setNet, solve, measure, feelApply };
})();
