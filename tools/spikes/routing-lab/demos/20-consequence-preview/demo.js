// 20 consequence-preview: while you route one net, every other unrouted net is routed as a ghost around it,
// and the trace's bill (how much worse everyone else got) counts up under your hand.
(function () {
  'use strict';
  const CELL = { qwiic: 0.2, esp32s3: 0.3, motor: 0.3 };
  const MARGIN = 0.3;          // mm: keep a ghost's previous path if still legal and within this of the new best
  const BUDGET = 30;           // ms: above this, pointer moves only repair broken ghosts; a full solve follows when idle
  const QUIET = '#8a9bb0', AMBER = [224, 160, 48], RED = [200, 48, 40];
  const W = { via: 3, unr: 50 };
  let S = null; const EMPTY = new Map();                // all demo state for the loaded board
  let page = null;

  const LNAME = ['F.Cu', 'B.Cu'];
  const now = () => performance.now();
  const routable = n => n && n.pads && n.pads.length > 1 && !(n.intent && ['ground', 'nc'].includes(n.intent.kind));
  const netW = (B, net) => { const n = B.nets[net], nc = B.netclasses[n.class] || B.netclasses.Default; return (nc && nc.track) || B.rules.track || 0.25; };
  const keyOf = w => w.pa + '-' + w.pb;

  // ---------------- solver ----------------
  function wiresFor(excludeKey) {
    const B = page.board; const ws = LAB.ratsnestUnrouted(B, { skipKinds: ['ground', 'nc'] })
      .filter(w => routable(B.nets[w.net])).map(w => { const a = Math.min(w.pa, w.pb), b = Math.max(w.pa, w.pb); return { net: w.net, pa: a, pb: b, len: w.len, key: a + '-' + b }; })
      .filter(w => w.key !== excludeKey);
    ws.sort((a, b) => a.len - b.len || a.net - b.net || a.pa - b.pa);   // fixed order: shortest airwire first
    return ws;
  }
  function clearGhostMarks() { for (const r of S.res.values()) if (r && r.mark) { S.R.removeMark(r.mark); r.mark = null; } }
  function markRes(w, r) { if (r) r.mark = S.R.addMark(w.net, r.cells || (r.cells = S.R.rasterNodes(r.nodes))); }
  function routeKeep(w, cur, sticky) {
    const R = S.R; R.liftNet(w.net);
    const keep = cur && R.legal(cur.nodes, w.net, w.pa, w.pb);
    const best = keep && sticky ? null : R.route(w.pa, w.pb, w.net);
    let out = best;
    if (keep && (sticky || !best || cur.cost <= best.cost + MARGIN)) out = cur;
    R.dropNet(w.net);
    return out ? { nodes: out.nodes, len: out.len, vias: out.vias, cost: out.cost, cells: out === cur ? cur.cells : null } : null;
  }
  /** full solve: sequential in fixed order (each ghost an obstacle for the next), then one rip-up pass */
  function solveFull(prev) {
    // anchor: while a trace (or what-if stroke) is in hand, ghosts keep their baseline path when still legal and within
    // MARGIN of the new best; otherwise the solve is from scratch. Same input + same anchor = same ghosts.
    const t0 = now(), R = S.R; prev = prev || ((S.hand || S.stroke || S.vd) && S.base ? S.base.res : EMPTY); clearGhostMarks();
    const res = new Map();
    // anchored to the baseline: a ghost keeps its baseline path while it is legal (only forced ghosts move)
    // a ghost already unroutable in the baseline stays so (copper in hand only adds obstacles), except on the hand's net
    const handNet = S.hand ? S.hand.net : -9, dead = w => prev !== EMPTY && prev.get(w.key) === null && w.net !== handNet;
    for (const w of S.wires) { const r = dead(w) ? null : routeKeep(w, prev.get(w.key), prev !== EMPTY); markRes(w, r); res.set(w.key, r); }
    for (const w of S.wires) {                      // rip-up pass with all other ghosts in place
      const cur = res.get(w.key), p0 = prev.get(w.key);
      if (prev !== EMPTY && ((cur && p0 && cur.nodes === p0.nodes) || dead(w))) continue;   // untouched baseline ghost
      if (cur) R.removeMark(cur.mark);
      const r = routeKeep(w, cur); markRes(w, r); res.set(w.key, r);
    }
    for (const w of S.wires) if (!res.get(w.key) && !dead(w)) ripFor(w, res);
    S.res = res; S.ms = now() - t0; S.lastFullMs = S.ms; S.refine = false; tally();
  }
  /** an unroutable ghost: route it ignoring other ghosts, rip up the ones it crosses (at most 3), re-route them; keep if C drops */
  function ripFor(w, res) {
    const R = S.R, cost = r => r ? r.cost : W.unr;
    for (const v of S.wires) { const r = res.get(v.key); if (r && r.mark) { R.removeMark(r.mark); r.mark = null; } }
    R.liftNet(w.net); const p = R.route(w.pa, w.pb, w.net); R.dropNet(w.net);
    for (const v of S.wires) markRes(v, res.get(v.key));
    if (!p) return;
    const mine = { nodes: p.nodes, len: p.len, vias: p.vias, cost: p.cost, cells: null }; markRes(w, mine);
    const victims = [];
    for (const v of S.wires) { if (v === w || v.net === w.net) continue; const r = res.get(v.key); if (!r) continue;
      R.liftNet(v.net); const ok = R.legal(r.nodes, v.net, v.pa, v.pb); R.dropNet(v.net); if (!ok) victims.push(v); }
    if (victims.length > 3) { R.removeMark(mine.mark); return; }
    const old = victims.map(v => res.get(v.key)); old.forEach(r => R.removeMark(r.mark));
    const neu = victims.map(v => { const r = routeKeep(v, null); markRes(v, r); return r; });
    const before = W.unr + old.reduce((s, r) => s + cost(r), 0), after = mine.cost + neu.reduce((s, r) => s + cost(r), 0);
    if (after < before) { res.set(w.key, mine); victims.forEach((v, i) => res.set(v.key, neu[i])); return; }
    neu.forEach(r => r && R.removeMark(r.mark)); R.removeMark(mine.mark);
    victims.forEach((v, i) => markRes(v, old[i]));
  }
  /** cheap solve: keep every ghost still legal, re-route only the ones the change broke */
  function solveRepair() {
    const t0 = now(), R = S.R; const res = S.res;
    for (const w of S.wires) {
      const cur = res.get(w.key);
      R.liftNet(w.net); const ok = cur && R.legal(cur.nodes, w.net, w.pa, w.pb); R.dropNet(w.net);
      if (ok) continue;
      if (cur) R.removeMark(cur.mark);
      const r = routeKeep(w, null); markRes(w, r); res.set(w.key, r);
    }
    S.ms = now() - t0; S.refine = true; S.lastMove = now(); tally();
  }
  /** baseline = from-scratch solve, then re-solved anchored to itself until it stops changing (max 3), so a trace
   *  that touches nothing bills exactly 0 */
  function settleBaseline() {
    S.base = null; solveFull(EMPTY); let ms = S.ms;
    for (let i = 0; i < 3; i++) { const c0 = S.others.cost; solveFull(S.res); ms += S.ms; if (Math.abs(S.others.cost - c0) < 1e-6) break; }
    S.base = { res: new Map(S.res), others: Object.assign({}, S.others), ms }; S.lastFullMs = Math.max(...[S.ms]);
  }
  /** the ghosts as they stand are the state; a trace's baseline is that state minus its own airwire, never a re-solve */
  function snapshot() { return { wires: S.wires.slice(), res: new Map(S.res) }; }
  function restore(snap) {
    clearGhostMarks(); S.wires = snap.wires.slice(); S.res = new Map(snap.res);
    for (const w of S.wires) markRes(w, S.res.get(w.key)); tally();
  }
  function beginBase(excludeKey) {
    S.pre = snapshot(); S.ghostCost = 0;
    S.ownGhost = null;
    if (excludeKey && S.res.has(excludeKey)) { const r = S.res.get(excludeKey); S.ghostCost = r ? r.cost : W.unr; S.ownGhost = r; if (r && r.mark) { S.R.removeMark(r.mark); r.mark = null; } S.res.delete(excludeKey); }
    S.wires = S.wires.filter(w => w.key !== excludeKey); tally();
    S.base = { res: new Map(S.res), others: Object.assign({}, S.others) };
  }
  function illegalGhosts() {
    const R = S.R, out = [];
    for (const w of S.wires) { const r = S.res.get(w.key); if (!r || !r.mark) continue;
      R.removeMark(r.mark); R.liftNet(w.net); const ok = R.legal(r.nodes, w.net, w.pa, w.pb); R.dropNet(w.net); r.mark = R.addMark(w.net, r.mark.cells);
      if (!ok) out.push(w); }
    return out;
  }
  /** after copper changed connectivity: keep every ghost whose airwire still exists, route new airwires in place */
  function reconcileWires() {
    const nw = wiresFor(''), keys = new Set(nw.map(w => w.key));
    for (const [k, r] of S.res) if (!keys.has(k)) { if (r && r.mark) S.R.removeMark(r.mark); S.res.delete(k); }
    S.wires = nw;
    for (const w of nw) if (!S.res.has(w.key)) { const r = routeKeep(w, null); markRes(w, r); S.res.set(w.key, r); }
    tally();
  }
  function solve() { if (S.lastFullMs <= BUDGET) solveFull(); else solveRepair(); }
  function tallyOf(snap) { let c = 0; for (const w of snap.wires) { const r = snap.res.get(w.key); c += r ? r.cost : W.unr; } return c; }
  function tally() {
    let cost = 0, vias = 0, unr = 0, len = 0;
    for (const w of S.wires) { const r = S.res.get(w.key); if (r) { len += r.len; vias += r.vias; cost += r.len + r.vias * W.via; } else { unr++; cost += W.unr; } }
    S.others = { cost, vias, unr, len };
  }
  function setWeights() { S.R.viaCost = W.via; }

  // ---------------- marks for the trace in hand / what-if stroke ----------------
  function setHandMark(pts, w, net) { if (S.handMark) S.R.removeMark(S.handMark); S.handMark = pts && pts.length > 1 ? S.R.addMark(net, S.R.rasterPoly(pts, w)) : null; }
  function polyCost(pts) { let len = 0, v = 0; for (let i = 1; i < pts.length; i++) { if (pts[i].l !== pts[i - 1].l) v++; len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); } return { len, vias: v, cost: len + v * W.via }; }

  /** per-ghost deltas against the baseline: harm = Σ max(Δi, 0) (a blocked net counts its full penalty),
   *  noise = Σ min(Δi, 0) (router re-plan), cost = net change (harm + noise), blk = nets newly blocked */
  function billParts(res) {
    let harm = 0, noise = 0, blk = 0, vias = 0; const base = S.base.res;
    for (const w of S.wires) {
      const r = res.get(w.key), b0 = base.get(w.key); if (r && b0 && r.nodes === b0.nodes) continue;
      const d = (r ? r.cost : W.unr) - (b0 ? b0.cost : W.unr);
      if (d > 0) harm += d; else noise += d;
      if (!r && b0) blk++; vias += (r ? r.vias : 0) - (b0 ? b0.vias : 0);
    }
    return { harm, noise, cost: harm + noise, blk, vias, unr: blk };
  }
  /** others' cost with candidate copper pts in place of the trace in hand (state restored afterwards) */
  function billOf(pts, net, w, cells) {
    const keepRes = S.res, keepMark = S.handMark, keepMs = S.ms, keepFull = S.lastFullMs; S.handMark = null; if (keepMark) S.R.removeMark(keepMark);
    clearGhostMarks();
    for (const r of S.base.res.values()) if (r) r.mark = null;
    const m = S.R.addMark(net, cells || S.R.rasterPoly(pts, w));
    S.res = new Map(S.base.res); solveFull(S.base.res); const parts = billParts(S.res);
    clearGhostMarks(); S.R.removeMark(m);
    S.res = keepRes; for (const w2 of S.wires) markRes(w2, S.res.get(w2.key));
    if (keepMark) { S.handMark = S.R.addMark(keepMark.net, keepMark.cells); }
    S.ms = keepMs; S.lastFullMs = keepFull; tally();
    return parts;
  }
  /** greedy (own shortest path ignoring ghosts) and considerate (ghost-occupancy penalty, best of 3 weights) */
  function computeOptions() { const it = optionSteps(); while (!it.next().done); }
  function* optionSteps() {
    const h = S.hand; if (!h || h.target < 0) return;
    const R = S.R, net = h.net, wd = h.w;
    const keepMark = S.handMark; if (keepMark) R.removeMark(keepMark); S.handMark = null;
    clearGhostMarks();
    R.liftNet(net); const g = R.route(h.pa, h.target, net); R.dropNet(net);
    // ghost occupancy of the baseline (cells within a ghost's keep-out)
    const pen = new Float32Array(R.N * 2); const cands = [];
    for (const r of S.base.res.values()) if (r) for (const k of (r.cells || [])) pen[k] = 1;
    for (const k of [0.6, 1.5, 4]) {
      const p = new Float32Array(pen.length); for (let i = 0; i < p.length; i++) p[i] = pen[i] * k;
      R.penalty = p; R.liftNet(net); const c = R.route(h.pa, h.target, net); R.dropNet(net); R.penalty = null;
      if (c) { const m = R.measure(c.nodes); cands.push({ k, path: m }); }
    }
    for (const w2 of S.wires) markRes(w2, S.res.get(w2.key));
    if (keepMark) S.handMark = R.addMark(keepMark.net, keepMark.cells);
    const opt = {};
    yield;
    if (S.hand !== h) return;
    // own length, vias and cost are of the exact polyline Adopt commits (pad-centre stubs included), not the grid path
    if (g) { const pts = R.poly(g.nodes), pc = polyCost(adoptPts(h, pts)); opt.greedy = { pts, own: pc.cost, len: pc.len, vias: pc.vias, bill: billOf(pts, net, wd) }; }
    let best = null;
    if (g) cands.unshift({ k: 0, path: g, name: '= greedy' });   // greedy itself is a candidate
    cands.forEach(c => { if (c.k) c.name = 'penalty k=' + c.k; });
    // the airwire's own ghost: legal by construction, the other ghosts already route around it, so it bills 0
    // (its own raster cells are reused, so grid rasterization asymmetry cannot make it bill > 0)
    if (S.ownGhost && S.ownGhost.nodes) cands.push({ k: -1, path: R.measure(S.ownGhost.nodes), name: 'ghost plan', cells: S.ownGhost.cells });
    const better = (a, b) => a.bill.blk !== b.bill.blk ? a.bill.blk < b.bill.blk : a.tot < b.tot - 1e-6;
    for (const c of cands) { if (c.k) yield; if (S.hand !== h) return; const pts = R.poly(c.path.nodes), pc = polyCost(adoptPts(h, pts)), bill = c.k === 0 && opt.greedy ? opt.greedy.bill : billOf(pts, net, wd), tot = pc.cost + bill.harm;
      const cand = { pts, own: pc.cost, len: pc.len, vias: pc.vias, bill, tot, k: c.k, name: c.name, cells: c.cells }; if (c.k === -1 && (bill.blk > 0 || bill.harm > 0.5)) opt.gpNote = `ghost plan not committable here: real copper keep-out wider than ghost's (as copper it bills +${bill.harm.toFixed(1)} mm-eq${bill.blk ? ', ' + bill.blk + ' blocked' : ''})`; if (!best || better(cand, best)) best = cand; }
    if (best) opt.cons = best;
    h.opt = opt;
    showOptions();
  }

  // ---------------- trace in hand ----------------
  function padLayer(p, want) { if (p.drill > 0) return want; return p.layers.includes('B.Cu') && !p.layers.includes('F.Cu') ? 1 : 0; }
  function targetFor(pa) {
    const B = page.board, net = B.pads[pa].net;
    const w = LAB.ratsnestUnrouted(B, { nets: [net], skipKinds: [] }).filter(x => x.pa === pa || x.pb === pa).sort((a, b) => a.len - b.len)[0];
    if (w) return w.pa === pa ? w.pb : w.pa;
    return -1;
  }
  function startHand(pi, how, forceTarget) {
    const B = page.board, p = B.pads[pi], net = p.net;
    const target = forceTarget != null ? forceTarget : targetFor(pi);
    const exclude = target >= 0 ? Math.min(pi, target) + '-' + Math.max(pi, target) : '';
    // baseline: the ghosts as they stand, minus this trace's own airwire
    S.hand = null; beginBase(exclude);
    const l = padLayer(p, S.layer);
    const cands = LAB.ratsnestUnrouted(B, { nets: [net], skipKinds: [] }).filter(x => x.pa === pi || x.pb === pi).map(x => x.pa === pi ? x.pb : x.pa);
    S.hand = { net, pa: pi, target, fixed: forceTarget != null, cands, w: netW(B, net), layer: l, pts: [{ x: p.x, y: p.y, l }], cur: { x: p.x, y: p.y }, how, opt: null, t0: now() };
    S.optPending = true;
    updateLive();
  }
  /** keep the cursor on the board: outside the outline it is pulled back inside */
  function clip(pt) {
    const B = page.board, bb = B.bbox, G = LAB.geom, ok = (x, y) => G.pointInPoly(x, y, B.outline) && G.distPointPolyEdge(x, y, B.outline) > 0.4;
    if (ok(pt.x, pt.y)) return { x: pt.x, y: pt.y };
    let x = Math.max(bb[0] + 0.6, Math.min(bb[2] - 0.6, pt.x)), y = Math.max(bb[1] + 0.6, Math.min(bb[3] - 0.6, pt.y));
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    for (let i = 0; i < 30 && !ok(x, y); i++) { x += (cx - x) * 0.08; y += (cy - y) * 0.08; }
    return { x, y };
  }
  /** copper of the polyline touching other nets' pads, holes, tracks or vias: [{seg, what}] */
  function shortsOf(pts, net, w) {
    const B = page.board, G = LAB.geom, out = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]; if (a.l !== b.l) continue; const L = LNAME[b.l];
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1)); let hit = null;
      for (let t = 0; t <= n && !hit; t++) {
        const x = a.x + (b.x - a.x) * t / n, y = a.y + (b.y - a.y) * t / n;
        const pi = LAB.hit.pad(B, x, y);
        if (pi >= 0) { const p = B.pads[pi]; if (p.net !== net && (p.drill > 0 || p.layers.includes(L))) hit = `${p.ref}.${p.num} (${p.net ? B.nets[p.net].name : 'hole / no net'})`; }
      }
      if (!hit) for (const tr of B.tracks) if (tr.net !== net && tr.layer === L && G.segSeg(a.x, a.y, b.x, b.y, tr.x1, tr.y1, tr.x2, tr.y2) < (w + tr.w) / 2) { hit = 'track of ' + B.nets[tr.net].name; break; }
      if (!hit) for (const v of B.vias) if (v.net !== net && G.distPointSeg(v.x, v.y, a.x, a.y, b.x, b.y) < (w + v.d) / 2) { hit = 'via of ' + B.nets[v.net].name; break; }
      if (hit) out.push({ seg: i, what: hit });
    }
    return out;
  }
  function livePts() {
    const h = S.hand; if (!h) return [];
    const last = h.pts[h.pts.length - 1]; let cx = h.cur.x, cy = h.cur.y;
    const out = h.pts.slice();
    const pi = LAB.hit.pad(page.board, cx, cy);
    if (pi >= 0 && page.board.pads[pi].net === h.net) { cx = page.board.pads[pi].x; cy = page.board.pads[pi].y; }
    const dx = cx - last.x, dy = cy - last.y;
    if (!S.anyAngle && Math.abs(dx) > 1e-6 && Math.abs(dy) > 1e-6 && Math.abs(Math.abs(dx) - Math.abs(dy)) > 1e-6) {
      const ax = Math.abs(dx), ay = Math.abs(dy), m = Math.min(ax, ay);
      const mx = ax > ay ? last.x + Math.sign(dx) * (ax - m) : last.x, my = ay > ax ? last.y + Math.sign(dy) * (ay - m) : last.y;
      out.push({ x: mx, y: my, l: h.layer });
    }
    if (Math.hypot(cx - last.x, cy - last.y) > 1e-6) out.push({ x: cx, y: cy, l: h.layer });
    return out;
  }
  /** the target is the airwire partner of the start pad nearest the cursor; switching it re-caches the baseline */
  function retarget() {
    const h = S.hand, B = page.board; if (h.fixed || !h.cands || h.cands.length < 2) return;
    let best = h.target, bd = Infinity;
    for (const c of h.cands) { const d = Math.hypot(B.pads[c].x - h.cur.x, B.pads[c].y - h.cur.y); if (d < bd - 1e-9) { bd = d; best = c; } }
    if (best === h.target) return;
    const db = Math.hypot(B.pads[h.target].x - h.cur.x, B.pads[h.target].y - h.cur.y); if (db - bd < 0.5) return;   // hysteresis
    h.target = best; setHandMark(null);
    S.hand = null; restore(S.pre); beginBase(Math.min(h.pa, best) + '-' + Math.max(h.pa, best)); S.hand = h; h.opt = null; S.optGen = null; S.optPending = true; hideOptions();
  }
  function updateLive() {
    const h = S.hand; if (!h) return;
    retarget();
    const pts = livePts(); h.live = pts; h.shorts = shortsOf(pts, h.net, h.w); if (!h.shorts.length) h.blockedMsg = null;
    setHandMark(pts, h.w, h.net);
    solve(); readouts();
  }
  function addCorner() {
    const h = S.hand; const pts = livePts(); if (pts.length > h.pts.length) h.pts = pts; updateLive();
  }
  function toggleLayer() {
    const h = S.hand; if (!h) { S.layer = 1 - S.layer; syncLayerUI(); return; }
    addCorner(); const last = h.pts[h.pts.length - 1]; h.layer = 1 - h.layer; S.layer = h.layer; h.pts.push({ x: last.x, y: last.y, l: h.layer });
    syncLayerUI(); updateLive();
  }
  function backspace() { const h = S.hand; if (!h) return; if (h.pts.length > 1) { h.pts.pop(); h.layer = h.pts[h.pts.length - 1].l; } else return cancel(); updateLive(); }
  function cancel() {
    if (!S.hand) return; setHandMark(null); S.hand = null; restore(S.pre); S.base = null; hideOptions(); readouts();
  }
  function commit(pts, label, cells) {
    const h = S.hand, B = page.board; if (!h) return;
    const sh = shortsOf(pts, h.net, h.w); if (sh.length) { h.blockedMsg = 'short: ' + sh[0].what + ' · not committed'; return; }
    const tp = B.pads[h.target >= 0 ? h.target : h.pa];
    const endPad = LAB.hit.pad(B, pts[pts.length - 1].x, pts[pts.length - 1].y);
    const ep = endPad >= 0 ? B.pads[endPad] : tp;
    if (ep.drill === 0 && !ep.layers.includes(LNAME[pts[pts.length - 1].l])) { const e = pts[pts.length - 1]; pts.push({ x: e.x, y: e.y, l: 1 - e.l }); }
    const own = polyCost(pts);
    // bill of exactly the committed copper
    if (cells) { if (S.handMark) S.R.removeMark(S.handMark); S.handMark = S.R.addMark(h.net, cells); } else setHandMark(pts, h.w, h.net);
    solveFull();
    const bill = billParts(S.res);
    const nT = 0, nV = 0, refs = copperOf(pts, h.net, h.w);
    B.rev++;
    const mark = S.R.addMark(h.net, cells || S.R.rasterPoly(pts, h.w));
    if (S.handMark) S.R.removeMark(S.handMark); S.handMark = null;
    const row = { board: page.boardName, net: B.nets[h.net].name, own: own.cost, len: own.len, bill: bill.harm, netChange: bill.cost, unr: bill.blk, ghosts: S.ghosts, how: label || h.how,
      greedy: h.opt && h.opt.greedy ? h.opt.greedy.bill.harm : null, cons: h.opt && h.opt.cons ? h.opt.cons.bill.harm : null, consName: h.opt && h.opt.cons ? h.opt.cons.name : null };
    S.log.push(row); S.committed.push({ net: h.net, pts, w: h.w, mark, refs, own, logRow: row, pre: S.pre });
    S.hand = null; hideOptions();
    reconcileWires(); S.base = null;      // the anchored ghosts at release are the new state: no re-solve
    S.lastCommit = { totalBefore: committedCost() - own.cost + tallyOf(S.pre), ghostCost: S.ghostCost, own: own.cost, bill: bill.cost, totalAfter: committedCost() + S.others.cost };
    S.lastBill = bill; S.lastOwn = own;
    readouts(true); renderLog();
  }
  /** push the tracks and vias of a polyline onto the board; returns the objects so they can be removed later */
  function copperOf(pts, net, w) {
    const B = page.board, refs = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (a.l !== b.l) { const v = { x: a.x, y: a.y, d: 0.6, drill: 0.3, net, layers: ['F.Cu', 'B.Cu'] }; B.vias.push(v); refs.push(v); }
      else if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-6) { const t = { layer: LNAME[b.l], net, w, x1: a.x, y1: a.y, x2: b.x, y2: b.y }; B.tracks.push(t); refs.push(t); }
    }
    B.rev++; return refs;
  }
  function dropCopper(refs) { const B = page.board, set = new Set(refs); B.tracks = B.tracks.filter(t => !set.has(t)); B.vias = B.vias.filter(v => !set.has(v)); B.rev++; }
  // ---- vertex drag of a committed trace: bill against the board without that trace ----
  function vertexAt(pt) {
    const tol = page.view.px(8);
    for (let ci = S.committed.length - 1; ci >= 0; ci--) { const c = S.committed[ci];
      for (let i = 1; i < c.pts.length - 1; i++) if (Math.hypot(c.pts[i].x - pt.x, c.pts[i].y - pt.y) < tol) return { c, i };
      for (let i = 1; i < c.pts.length; i++) { const a = c.pts[i - 1], b = c.pts[i];   // grab a segment: insert a vertex there
        if (a.l === b.l && LAB.geom.distPointSeg(pt.x, pt.y, a.x, a.y, b.x, b.y) < tol) { c.pts.splice(i, 0, { x: pt.x, y: pt.y, l: b.l }); return { c, i }; } } }
    return null;
  }
  function vdStart(v) {
    const c = v.c; S.R.removeMark(c.mark); c.mark = null; dropCopper(c.refs); c.refs = [];
    beginBase(''); S.vd = v; v.orig = c.pts.map(p => Object.assign({}, p)); vdMove(c.pts[v.i]);
  }
  function vdMove(pt) {
    const v = S.vd, c = v.c, p = c.pts[v.i];
    const same = c.pts.filter((q, j) => Math.abs(j - v.i) === 1 && q.x === p.x && q.y === p.y);   // a via is two points: move both
    c.pts.forEach((q, j) => { if (j === v.i || (Math.abs(j - v.i) === 1 && q.x === p.x && q.y === p.y)) { q.x = pt.x; q.y = pt.y; } }); void same;
    setHandMark(c.pts, c.w, c.net); solve(); readouts();
  }
  function vdEnd() {
    const v = S.vd, c = v.c; setHandMark(null);
    c.mark = S.R.addMark(c.net, S.R.rasterPoly(c.pts, c.w)); c.refs = copperOf(c.pts, c.net, c.w); c.own = polyCost(c.pts);
    S.lastBill = billParts(S.res);
    S.vd = null; S.base = null; readouts(true);
  }
  function undo() {
    if (S.hand) return cancel();
    const c = S.committed.pop(); if (!c) return; const B = page.board;
    dropCopper(c.refs); S.R.removeMark(c.mark);
    if (c.logRow) c.logRow.undone = true;
    restore(c.pre); S.base = null; S.lastBill = null; readouts(); renderLog();
  }
  /** the exact polyline Adopt commits for an option's grid path: pad centre stubs at both ends, plus the end via commit adds */
  function adoptPts(h, raw) {
    const B = page.board, pts = raw.map(p => ({ x: p.x, y: p.y, l: p.l }));
    pts.unshift({ x: B.pads[h.pa].x, y: B.pads[h.pa].y, l: pts[0].l });   // pad centre to first grid cell
    const tp = B.pads[h.target], e = pts[pts.length - 1]; pts.push({ x: tp.x, y: tp.y, l: e.l });
    if (tp.drill === 0 && !tp.layers.includes(LNAME[e.l])) pts.push({ x: tp.x, y: tp.y, l: 1 - e.l });
    return pts;
  }
  function adopt(which) {
    const h = S.hand; if (!h || !h.opt || !h.opt[which]) return;
    commit(adoptPts(h, h.opt[which].pts), 'adopt ' + which);   // committed copper is always rasterized as real copper (full via keep-out)
  }

  /** a press with no trace in hand: a routable pad starts a trace, a committed vertex is dragged, anywhere else is what-if copper */
  function freshDown(pg, pt) {
    const B = pg.board, pi = LAB.hit.pad(B, pt.x, pt.y);
    if (pi >= 0 && routable(B.nets[B.pads[pi].net])) { startHand(pi, 'drag'); S.press = { x: pt.x, y: pt.y, pad: pi }; return true; }
    const v = vertexAt(pt); if (v) { vdStart(v); return true; }
    strokeStart(pt); return true;
  }
  // ---------------- what-if stroke ----------------
  function strokeStart(pt) { beginBase(''); S.stroke = { pts: [{ x: pt.x, y: pt.y, l: S.layer }] }; }
  function strokeMove(pt) {
    const s = S.stroke, last = s.pts[s.pts.length - 1]; if (Math.hypot(pt.x - last.x, pt.y - last.y) < 0.3) return;
    s.pts.push({ x: pt.x, y: pt.y, l: S.layer }); setHandMark(s.pts, 0.25, -1); solve(); readouts();
  }
  function strokeEnd() { S.stroke = null; setHandMark(null); restore(S.pre); S.base = null; readouts(); }

  // ---------------- showcase: the airwire where looking pays most, measured on the fresh board ----------------
  function* showcaseSteps() {
    const B = page.board, rows = [];
    for (const w of S.wires.slice()) {
      startHand(w.pa, 'probe', w.pb); computeOptions(); const o = S.hand && S.hand.opt; cancel();
      if (o && o.greedy && o.cons) rows.push({ w, g: o.greedy, c: o.cons, gain: (o.greedy.bill.blk - o.cons.bill.blk) * 1000 + eff(o.greedy) - eff(o.cons) });
      yield;
    }
    const best = rows.filter(r => r.g.bill.harm > 0.05).sort((a, b) => b.gain - a.gain)[0];
    S.showRows = rows;
    if (best) { S.show = { pa: best.w.pa, pb: best.w.pb, row: best }; setTry1(best); } else setTry1(false);
    readouts();
  }
  function setTry1(r) {
    const li = document.querySelector('.lab-side ol li'); if (!li) return;
    const B = page.board;
    if (r === null) { li.innerHTML = 'Measuring which airwire on this board shows the idea best (a second or two)…'; return; }
    if (r === false) { li.innerHTML = 'Press any pad and drag toward the ringed target: watch ghosts redden and the bill count up; release on the target to commit.'; return; }
    const a = B.pads[r.w.pa], b = B.pads[r.w.pb], n = B.nets[r.w.net].name;
    li.innerHTML = `Press <b>${a.ref} pad ${a.num}</b> (${n}, pulsing ring) and drag toward <b>${b.ref} pad ${b.num}</b>. Measured on this fresh board: the greedy route harms the others by <b>+${r.g.bill.harm.toFixed(1)} mm-eq</b>${r.g.bill.blk > 0 ? ' and blocks ' + r.g.bill.blk + ' net' + (r.g.bill.blk > 1 ? 's' : '') : ''}; the considerate route (${r.c.name}) harms them by +${r.c.bill.harm.toFixed(1)} mm-eq with own length ${fmt(r.c.len - r.g.len)} mm vs greedy. Watch the ghosts redden; release on ${b.ref}.${b.num} to commit.`;
  }
  // ---------------- readouts ----------------
  function committedCost() { let c = 0; for (const t of S.committed) c += t.own.cost; return c; }
  function readouts(reveal) {
    const h = S.hand, active = h || S.stroke || S.vd;
    page.set('ms', +S.ms.toFixed(1));
    const ownC = h ? polyCost(h.live || h.pts) : null;
    page.set('own', ownC ? ownC.len : (S.lastOwn && reveal ? S.lastOwn.len : '–'));
    const total = committedCost() + (ownC ? ownC.cost : 0) + S.others.cost;
    page.set('total', total);
    let bill = null;
    if (active) bill = billParts(S.res);
    else if (S.lastBill) bill = S.lastBill;
    const hide = !S.ghosts && active;
    if (hide) { page.set('bill', 'hidden'); page.set('ovia', 'hidden'); page.set('blk', 'hidden'); page.set('total', 'hidden'); }
    else if (bill) { page.set('bill', bill.harm < 0.05 ? 0 : bill.harm); page.set('ovia', bill.vias); page.set('blk', bill.blk); }
    else { page.set('bill', '–'); page.set('ovia', '–'); page.set('blk', '–'); }
    page.set('ghosts', S.wires.length - S.others.unr + ' / ' + S.wires.length);
    const rf = document.getElementById('cp-refine'); if (rf) rf.style.visibility = S.refine ? 'visible' : 'hidden';
    renderPays(); scoreline();
  }
  /** when every airwire is committed: the board's final score against the ghost router alone */
  function scoreline() {
    const el = document.getElementById('cp-score'); if (!el) return;
    if (S.wires.length || !S.committed.length || S.hand) { el.style.display = 'none'; return; }
    const rows = S.log.filter(r => !r.undone && r.bill != null && r.board === page.boardName), blind = rows.filter(r => !r.ghosts), inf = rows.filter(r => r.ghosts);
    const mean = a => a.length ? (a.reduce((s, r) => s + r.bill, 0) / a.length).toFixed(1) : '–';
    el.innerHTML = `<b>Board routed:</b> your total ${committedCost().toFixed(1)} mm-eq · ghost-router-alone ${S.startTotal.toFixed(1)} mm-eq · blind traces ${blind.length}, informed traces ${inf.length} · mean bill blind ${mean(blind)} vs informed ${mean(inf)} mm-eq`;
    el.style.display = 'block';
  }
  /** who pays: every ghost whose cost changed against the baseline, worst first */
  function whoPays() {
    const out = []; if (!(S.hand || S.stroke || S.vd) || !S.base) return out;
    for (const w of S.wires) {
      const r = S.res.get(w.key), b0 = S.base.res.get(w.key); if (r && b0 && r.nodes === b0.nodes) continue;
      const c1 = r ? r.cost : W.unr, c0 = b0 ? b0.cost : W.unr, d = c1 - c0;
      if (Math.abs(d) < 0.05 && !!r === !!b0) continue;
      out.push({ key: w.key, w, r, d, dv: (r ? r.vias : 0) - (b0 ? b0.vias : 0), blocked: !r && !!b0, freed: !!r && !b0 });
    }
    out.sort((a, b) => b.d - a.d || (a.key < b.key ? -1 : 1));
    return out;
  }
  function renderPays() {
    const el = document.getElementById('cp-pays'); if (!el) return;
    S.pays = whoPays();
    const active = S.hand || S.stroke || S.vd;
    let html;
    if (!active) html = '<div class="cp-ph">Who pays</div><p class="cp-dim">Start a trace: the nets it pushes around are listed here, worst first.</p>';
    else if (!S.ghosts) html = '<div class="cp-ph">Who pays</div><p class="cp-dim">hidden (ghosts off)</p>';
    else {
      const B = page.board;
      html = `<div class="cp-ph">Who pays <span class="cp-dim">${S.pays.length ? S.pays.length + ' ghost' + (S.pays.length > 1 ? 's' : '') : 'nobody yet'}</span></div>` + S.pays.slice(0, 10).map(c => {
        const n = B.nets[c.w.net], col = LAB.netColor(B, c.w.net), pa = B.pads[c.w.pa], pb = B.pads[c.w.pb];
        const what = c.blocked ? '<span class="cp-bad">blocked</span>' : c.d <= 0.05 ? `<span class="cp-dim" title="≤ 0: router noise, your trace happened to help the estimate">${fmt(c.d)} · router noise</span>`
          : `<span style="color:${mix(AMBER, RED, Math.min(1, c.d / 6))}">${fmt(c.d)} mm-eq</span>${c.dv ? ' <span class="cp-dim">' + fmt(c.dv, 0) + ' via</span>' : ''}`;
        return `<div class="cp-pr" data-key="${c.key}" title="${pa.ref}.${pa.num} → ${pb.ref}.${pb.num}"><span class="cp-sw2" style="background:${col}"></span><span style="color:${col}">${n.name} <small class="cp-dim">${pa.ref}.${pa.num}→${pb.ref}.${pb.num}</small></span><span>${what}</span></div>`;
      }).join('') + (S.pays.length > 10 ? `<p class="cp-dim">+${S.pays.length - 10} more</p>` : '');
    }
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
  }
  const eff = x => x.own + x.bill.harm;
  function consSame(o) { return !o.cons || o.cons.k === 0 || (o.greedy && o.greedy.bill.blk === o.cons.bill.blk && eff(o.greedy) - eff(o.cons) < 0.05); }
  /** a bill as shown: ≤ 0 is router noise, never offered as a win */
  function fmtBill(v) { return v > 0.05 ? '+' + v.toFixed(1) : v < -0.05 ? '≈ 0 (' + v.toFixed(1) + ' router noise)' : '0'; }
  function fmt(v, d) { return v == null ? '–' : (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d); }
  function showOptions() {
    const o = S.hand && S.hand.opt, el = document.getElementById('cp-opts'); if (!o) return hideOptions();
    const saves = o.greedy && o.cons ? eff(o.greedy) - eff(o.cons) : 0;
    const row = (k, name, x) => x ? `<div class="cp-opt cp-${k}"><span class="cp-sw"></span><b>${name}</b>
      <span>own ${x.len.toFixed(1)} mm${x.vias ? ' +' + x.vias + ' via' : ''}</span><span>bill ${S.ghosts ? '+' + x.bill.harm.toFixed(1) + ' mm-eq' + (x.bill.blk > 0 ? ', <span class="cp-bad">' + x.bill.blk + ' blocked</span>' : '') + (x.bill.noise < -0.05 ? ' <span class="cp-dim">(re-plan ' + x.bill.noise.toFixed(1) + ', noise)</span>' : '') : 'hidden'}</span>
      ${k === 'cons' && S.ghosts ? `<span class="cp-dim">${x.name}</span><span class="cp-good">${o.greedy && o.greedy.bill.blk > x.bill.blk ? 'unblocks ' + (o.greedy.bill.blk - x.bill.blk) + ' net · ' : ''}saves ${saves.toFixed(1)} mm-eq vs greedy</span>` : ''}
      <button class="ax-btn" data-adopt="${k}">Adopt</button></div>` : '';
    const same = consSame(o);
    el.innerHTML = `<div class="cp-oh">Options for ${page.board.nets[S.hand.net].name} · ${page.board.pads[S.hand.pa].ref}.${page.board.pads[S.hand.pa].num} → ${page.board.pads[S.hand.target].ref}.${page.board.pads[S.hand.target].num}</div>`
      + (same && (S.showGreedy || S.showCons) ? row('greedy', 'Greedy', o.greedy).replace('<b>Greedy</b>', '<b>Greedy</b> <small>(considerate = greedy: no saving)</small>')
        : (S.showGreedy ? row('greedy', 'Greedy', o.greedy) : '') + (S.showCons ? row('cons', 'Considerate', o.cons) : ''));
    if (o.gpNote && S.ghosts) el.insertAdjacentHTML('beforeend', `<div class="cp-dim" style="white-space:normal">${o.gpNote}</div>`);
    el.style.display = 'block';
    el.querySelectorAll('[data-adopt]').forEach(b => b.addEventListener('click', () => adopt(b.dataset.adopt)));
  }
  function hideOptions() { const el = document.getElementById('cp-opts'); if (el) { el.style.display = 'none'; el.innerHTML = ''; } }
  function renderLog() {
    const el = document.getElementById('cp-log'); if (!el) return;
    if (!S.log.length) { el.innerHTML = '<p class="cp-dim">Commit a trace to log it here.</p>'; return; }
    el.innerHTML = `<table><thead><tr><th>#</th><th>Net</th><th>Own mm</th><th>Bill mm-eq</th><th>Ghosts</th></tr></thead><tbody>${
      S.log.map((r, i) => `<tr${r.undone ? ' style="opacity:.45;text-decoration:line-through" title="undone"' : ''}><td>${i + 1}</td><td>${r.net}${r.how && r.how.startsWith('adopt') ? ' <small>(' + r.how + ')</small>' : ''}</td><td>${r.len.toFixed(1)}</td><td>${r.bill == null ? '–' : fmt(r.bill)}${r.unr ? ' <small>' + r.unr + ' blocked</small>' : ''}</td><td>${r.ghosts ? 'on' : 'off'}</td></tr>`).join('')}</tbody></table>`;
  }
  function syncLayerUI() { const el = document.getElementById('cp-layer'); if (el) el.textContent = LNAME[S.hand ? S.hand.layer : S.layer]; }

  /** nearest ghost polyline within 5 px of the pointer */
  function ghostAt(pt, view) {
    let best = null, bd = view.px(5);
    for (const w of S.wires) { const r = S.res.get(w.key); if (!r) continue; const pts = r.pts || (r.pts = S.R.poly(r.nodes));
      for (let i = 1; i < pts.length; i++) { const d = LAB.geom.distPointSeg(pt.x, pt.y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y); if (d < bd) { bd = d; best = w; } } }
    return best;
  }
  // ---------------- drawing ----------------
  function mix(a, b, t) { return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`; }
  function strokePoly(ctx, pts, layer) { ctx.beginPath(); let started = false; for (let i = 0; i < pts.length; i++) { const p = pts[i]; if (!started) { ctx.moveTo(p.x, p.y); started = true; } else ctx.lineTo(p.x, p.y); } ctx.stroke(); }
  function drawPath(ctx, view, pts, color, w, alpha, dash) {
    // split by layer: F.Cu solid, B.Cu with a dotted texture
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    let seg = [pts[0]];
    const flush = () => { if (seg.length > 1) { const l = seg[seg.length - 1].l; ctx.globalAlpha = alpha * (l ? 0.75 : 1); ctx.strokeStyle = color; ctx.lineWidth = w;
      ctx.setLineDash(dash ? dash : (l ? [view.px(5), view.px(3)] : [])); strokePoly(ctx, seg); } };
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].l !== pts[i - 1].l) { flush(); seg = [pts[i]]; ctx.setLineDash([]); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = view.px(1.2);
        ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, 0.3, 0, 7); ctx.stroke(); continue; }
      seg.push(pts[i]);
    }
    flush(); ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  function draw(pg, ctx, view) {
    const B = pg.board;
    LAB.draw.board(ctx, view, B, { zones: false, tracks: false, vias: false, footprints: true });
    view.board(ctx);
    if (S.showReal) LAB.draw.tracks(ctx, view, S.orig, { alpha: 0.18 });
    LAB.draw.tracks(ctx, view, B, {}); LAB.draw.vias(ctx, view, B);
    const base = S.hand || S.stroke || S.vd ? S.base : null;
    if (S.ghosts) {
      for (const w of S.wires) {
        const r = S.res.get(w.key);
        if (!r) {
          const a = B.pads[w.pa], b = B.pads[w.pb]; ctx.strokeStyle = mix(RED, RED, 0); ctx.lineWidth = view.px(1.5); ctx.setLineDash([view.px(4), view.px(3)]);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, s = view.px(6); ctx.lineWidth = view.px(2.2);
          ctx.beginPath(); ctx.moveTo(mx - s, my - s); ctx.lineTo(mx + s, my + s); ctx.moveTo(mx + s, my - s); ctx.lineTo(mx - s, my + s); ctx.stroke();
          continue;
        }
        let col = QUIET, alpha = 0.5, glow = 0;
        if (base) {
          const b0 = base.res.get(w.key), d = b0 ? r.cost - b0.cost : -1;
          if (d > 0.05) { col = mix(AMBER, RED, Math.min(1, d / 6)); alpha = 0.95; glow = 8; }
        }
        if (S.hl === w.key) { alpha = 1; glow = 14; }
        r.pts = r.pts || S.R.poly(r.nodes);
        if (glow) { ctx.shadowColor = col; ctx.shadowBlur = glow * view.dpr; }
        drawPath(ctx, view, r.pts, col, Math.max(S.R.wg, view.px(S.hl === w.key ? 2.2 : 1)), alpha);
        ctx.shadowBlur = 0;
      }
    }
    const h = S.hand;
    if (h && h.opt && S.ghosts) {
      if (S.showGreedy && h.opt.greedy) drawPath(ctx, view, h.opt.greedy.pts, LAB.css('ink') || '#333', view.px(1.6), 0.7, [view.px(6), view.px(5)]);
      if (S.showCons && h.opt.cons && !(consSame(h.opt) && S.showGreedy)) drawPath(ctx, view, h.opt.cons.pts, LAB.SERIES[2] || '#3a8', view.px(2), 0.85, [view.px(2), view.px(4)]);
    }
    if (h) {
      const tp = h.target >= 0 ? B.pads[h.target] : null;
      if (tp) { ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); ctx.arc(tp.x, tp.y, Math.max(tp.w, tp.h) / 2 + view.px(5), 0, 7); ctx.stroke(); }
      drawPath(ctx, view, h.live || h.pts, LAB.ACCENT, Math.max(h.w * 1.6, view.px(3.5)), 1);
      const crit = LAB.css('critical') || '#e5484d';
      for (const sh of (h.shorts || [])) { const a = h.live[sh.seg - 1], b = h.live[sh.seg]; ctx.strokeStyle = crit; ctx.lineWidth = Math.max(h.w * 1.6, view.px(4)); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    }
    if (S.stroke) drawPath(ctx, view, S.stroke.pts, LAB.ACCENT, Math.max(0.25, view.px(2)), 0.8, [view.px(3), view.px(3)]);
    if (S.intro && S.show) {   // where to press first: soft pulsing rings on the measured showcase airwire until first input
      const a = 0.35 + 0.35 * Math.sin(now() / 260);
      for (const p of [B.pads[S.show.pa], B.pads[S.show.pb]]) {
        ctx.globalAlpha = a; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2.5); ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(p.w, p.h) / 2 + view.px(9 + 4 * Math.sin(now() / 260)), 0, 7); ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    // top-3 worsened ghosts get a small "+mm" tag at their midpoint
    view.screen(ctx);
    if (S.ghosts && base) {
      ctx.font = '500 11px "Roboto Mono", monospace';
      for (const c of (S.pays || []).filter(c => c.d > 0.05 && c.r).slice(0, 3)) {
        const pts = c.r.pts || (c.r.pts = S.R.poly(c.r.nodes)), p = pts[Math.floor(pts.length / 2)], [sx, sy] = view.toScreen(p.x, p.y);
        const t = '+' + c.d.toFixed(1), tw = ctx.measureText(t).width;
        ctx.fillStyle = LAB.css('panel') || '#1b1b1b'; ctx.fillRect(sx - tw / 2 - 4, sy - 9, tw + 8, 16);
        ctx.fillStyle = mix(AMBER, RED, Math.min(1, c.d / 6)); ctx.fillText(t, sx - tw / 2, sy + 3);
      }
    }
    chip(view);
  }
  /** one cursor-following readout chip (DOM, solid backing), offset from the trace end and clamped inside the stage */
  function chip(view) {
    const el = document.getElementById('cp-chip'); if (!el) return;
    const h = S.hand; if (!h || !h.live) { el.style.display = 'none'; return; }
    const p = h.live[h.live.length - 1], [sx, sy] = view.toScreen(p.x, p.y), oc = polyCost(h.live);
    const bp = billParts(S.res), b = bp.cost, tot = committedCost() + oc.cost + S.others.cost;
    const crit = LAB.css('critical') || '#e5484d';
    const html = `<b>own ${oc.len.toFixed(1)} mm</b>` + (S.ghosts ? `<span>others' bill +${bp.harm.toFixed(1)} mm-eq${bp.blk ? ' · ' + bp.blk + ' blocked' : ''}</span><span class="cp-dim">net ${fmt(Math.abs(b) < 0.05 ? 0 : b)} after re-plan</span><span class="cp-dim">total ${tot.toFixed(1)} mm-eq</span>` : '<span class="cp-dim">bill hidden (ghosts off)</span>')
      + (h.shorts && h.shorts.length ? `<span style="color:${crit};font-weight:700">SHORT: crosses ${h.shorts[0].what}${h.shorts.length > 1 ? ' +' + (h.shorts.length - 1) : ''} · cannot commit</span>` : '');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
    el.style.display = 'block';
    const w = el.offsetWidth, hh = el.offsetHeight, last = h.live.length > 1 ? h.live[h.live.length - 2] : p;
    const dx = p.x - last.x >= 0 ? 1 : -1, dy = p.y - last.y >= 0 ? 1 : -1;      // put it ahead-and-aside of the trace end
    let x = dx > 0 ? sx + 22 : sx - 22 - w, y = dy > 0 ? sy + 22 : sy - 22 - hh;
    x = Math.max(6, Math.min(view.w - w - 6, x)); y = Math.max(6, Math.min(view.h - hh - 6, y));
    el.style.left = x + 'px'; el.style.top = y + 'px';
  }

  const GUTTER = 300;   // px reserved on the right of the canvas for Who pays, the log and the options box
  /** fit the board into the canvas minus the right gutter */
  function fitGutter() {
    const v = page.view, bb = page.board.bbox; v.resize();
    const fw = Math.max(0.4, (v.w - GUTTER) / v.w), w = bb[2] - bb[0];
    v.fit([bb[0], bb[1], bb[0] + w / fw, bb[3]]);
  }
  // ---------------- page ----------------
  const controls = `
    <div class="cp-row"><label><input type="checkbox" id="cp-ghosts" checked> Ghosts on</label></div>
    <div class="cp-row"><label><input type="checkbox" id="cp-greedy" checked> Show greedy</label><label><input type="checkbox" id="cp-cons" checked> Show considerate</label></div>
    <div class="cp-row"><label><input type="checkbox" id="cp-any"> Any angle (/)</label><label><input type="checkbox" id="cp-real"> Board's real routing (faint)</label></div>
    <div class="cp-row">Layer <b id="cp-layer">F.Cu</b> <button class="ax-btn" id="cp-v">Via / layer (V)</button><button class="ax-btn" id="cp-undo">Undo</button></div>
    <div class="cp-row"><label>Via cost <b id="cp-vcv">3</b> mm-eq</label><input type="range" id="cp-vc" min="0" max="10" step="0.5" value="3"></div>
    <div class="cp-row"><label>Unroutable net <b id="cp-unv">50</b> mm-eq</label><input type="range" id="cp-un" min="10" max="150" step="5" value="50"></div>
    <div class="cp-row cp-dim" id="cp-board-note"></div>
`;

  page = LAB.page({
    num: '20', title: 'Consequence preview', stream: 'D generative', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'While you route one net, every net you have not routed yet is routed for you as a ghost, again on every mouse move. The trace\'s own length is the small number; the big one is its <b>bill</b>: how much worse everyone else got.',
    assumption: 'Seeing every unrouted net\'s ghost and the total-cost change while drawing one trace changes where you put it. <b>Yes</b> if with ghosts on you pick a different path than with ghosts off on the same net and the total is lower; <b>no</b> if you route the same way either way.',
    tryThis: ['On qwiic, press on <b>J1 pad 2</b> (3V3, pulsing ring) and drag toward <b>U1 pin 12</b>: on a fresh board the greedy route walls off a net (bill +49 mm-eq) while the dotted considerate route costs the others nothing. Watch the ghosts redden and "Who pays" fill up; release on U1.12 to commit.',
      'Start a trace with a click, then click corners, <kbd>V</kbd> or right-click for a via, and compare your bill with the dashed <b>greedy</b> and dotted <b>considerate</b> options. Adopt one if it is better.',
      'Turn ghosts off, route a net blind, Undo, turn ghosts on, route it again: the session log compares the two bills. Drag a corner (or segment) of a committed trace to re-bill it live.'],
    faked: ['Ghosts are one sequential grid router\'s opinion (8-connected A*, cell 0.2 mm; 0.3 mm on esp32s3 and motor; shortest airwire first; one rip-up pass), not the optimum: a "ghost router estimate". A different router would bill differently.',
      'Cost C = Σ ghost length (mm) + via cost × vias + unroutable penalty × unroutable airwires, in mm-equivalents. Weights: via 3 mm-eq, unroutable 50 mm-eq (scrubbable). No coupling, impedance, return path or current.',
      'Bill = C<sub>others</sub>(with this trace) − C<sub>others</sub>(without it), the "without" cached when the trace starts. Own length is the drawn polyline in mm. For the greedy and considerate options, own length, vias and own cost are of the exact polyline Adopt commits: the grid path plus the stubs from each pad centre to the first and last grid cell (and an end via where the layer must change), so the option row, the Own length tile and the log agree.',
      'Total cost = committed traces (length + via cost × vias) + trace in hand + all ghosts, mm-eq.',
      '"Considerate" = the best of {greedy, A* with a ghost-occupancy penalty k = 0.6, 1.5 or 4 extra steps per cell on a baseline ghost\'s keep-out, the airwire\'s own current ghost path ("ghost plan")}, ordered by (nets blocked, then own cost + harm). Harm = Σ over ghosts of max(Δ, 0), a blocked net counting its full 50 mm-eq; negative deltas are shown separately as "re-plan (noise)" and never cancel harm. One step deep: no lookahead to later traces. The Total tile uses the true net change.',
      'Clearance by inflation on the grid: each copper keep-out = its half width + 0.2 mm + half a 0.25 mm ghost. Ghosts are drawn and routed at the board track width (0.25 mm) track width. Vias 0.6 mm through. GND (and NC) nets are left to the planes and not ghosted; power nets are ghosted as tracks.',
      'While a trace is in hand, ghosts are anchored to the baseline: a ghost keeps its baseline path while still legal, so only ghosts your copper forces move; ghosts unroutable in the baseline stay unroutable. A negative bill means the forced re-route found a better arrangement the sequential router had missed: router noise, not a gift from your trace. Measured: 4 of 23 greedy first traces on qwiic bill ≤ 0 this way (tagged "router noise" in Who pays).',
      'Ghosts are marked by cell centres; committed copper is marked as the real polyline (sampled every half cell, full via keep-out), so it is slightly wider. Where that matters the options box says "ghost plan not committable here: real copper keep-out wider than ghost\'s".',
      'After a release off any pad the trace stays in hand for click-mode corners; a click adds a corner, but a press that moves more than 0.8 mm off-pad drops that trace and starts over as if nothing were in hand (from a pad: a new trace; elsewhere: what-if copper).',
      'Board starts with its tracks and vias removed; "Board\'s real routing" draws them faint for reference. Solve ms is this browser\'s wall time for the last ghost solve.'],
    tiles: [
      { id: 'own', label: 'Own length', unit: 'mm', digits: 1 },
      { id: 'bill', label: 'Others\' bill', unit: 'mm-eq', digits: 1 },
      { id: 'ovia', label: 'Others\' vias Δ', digits: 0 },
      { id: 'blk', label: 'Nets blocked', digits: 0 },
      { id: 'total', label: 'Total cost', unit: 'mm-eq', digits: 1 },
      { id: 'start', label: 'Start total (ghosts only)', unit: 'mm-eq', digits: 1 },
      { id: 'ghosts', label: 'Ghosts routed' },
      { id: 'ms', label: 'Solve', unit: 'ms', digits: 1 },
    ],
    controls,
    hint: 'press a pad and drag, or click a pad then click corners · trace in hand: click = corner, V / right-click = via, Backspace, Esc · no trace in hand: drag empty board = what-if copper · right-drag: pan · wheel: zoom',
    onBoard(pg) {
      page = pg; const B = pg.board, raw = window.LAB_BOARDS[pg.boardName];
      S = { R: null, res: new Map(), wires: [], base: null, hand: null, stroke: null, handMark: null, committed: [], log: S ? S.log : [],
        ghosts: S ? S.ghosts : true, showGreedy: S ? S.showGreedy : true, showCons: S ? S.showCons : true, anyAngle: S ? S.anyAngle : false,
        showReal: S ? S.showReal : false, layer: 0, ms: 0, lastFullMs: 0, refine: false, lastMove: 0, others: { cost: 0, vias: 0, unr: 0 } };
      S.orig = { tracks: raw.tracks.filter(t => routable(raw.nets[t.net])), vias: [], nets: raw.nets, pads: raw.pads };
      const nets = B.nets.map((n, i) => i).filter(i => routable(B.nets[i]));
      LAB.stripCopper(B, {}); // all tracks and vias off (GND has its planes; ghosted nets start unrouted)
      S.R = new window.CPRouter(B, { cell: CELL[pg.boardName] || 0.25 }); setWeights();
      S.wires = wiresFor(''); solveFull(); S.lastBill = null; S.lastOwn = null; S.startTotal = S.others.cost; S.intro = true;
      S.show = null; S.showGen = showcaseSteps(); setTry1(null);
      S.showSync = S.wires.length <= 40;   // small boards: measure all in the first frame
      page.set('start', S.startTotal);
      const nw = document.getElementById('cp-board-note'); if (nw) nw.textContent = `${pg.boardName}: ${nets.length} routable nets, ${S.wires.length} airwires, grid ${S.R.cell} mm (${S.R.W}×${S.R.H}×2).`;
      hideOptions(); readouts(); renderLog(); syncLayerUI(); fitGutter();
    },
    onReset(pg) { if (S) S.log = []; pg.reload(); },
    frame(pg) {
      if (S.showGen && !S.hand && !S.stroke && !S.vd && !pg.dragging()) {
        if (S.committed.length) { S.showGen = null; setTry1(false); }
        else { const t0 = now(); while (S.showGen && (S.showSync || now() - t0 < 25)) if (S.showGen.next().done) S.showGen = null; if (S.showSync) S.showMs = now() - t0; }
      }
      if (S.optPending && S.hand) { S.optPending = false; S.optGen = optionSteps(); }
      if (S.optGen) { if (!S.hand || S.optGen.next().done) S.optGen = null; readouts(); }
      if (S.refine && now() - S.lastMove > 120) { solveFull(); readouts(); }
    },
    draw,
    drag: {
      down(pg, pt, ev) {
        const B = pg.board; S.intro = false;
        if (S.hand) {
          const pi = LAB.hit.pad(B, pt.x, pt.y);
          S.hand.cur = clip(pt);
          if (pi >= 0 && pi !== S.hand.pa && B.pads[pi].net === S.hand.net) { const pts = livePts(); commit(pts, 'click'); S.downCommitted = true; return true; }
          addCorner(); S.downCommitted = false;
          // a press off the target pad is a click-mode corner; if it turns into a drag it is a new gesture (below)
          S.handPress = { x: pt.x, y: pt.y }; return true;
        }
        return freshDown(pg, pt);
      },
      move(pg, pt) {
        if (S.vd) return vdMove(pt);
        // a press that turns into a drag while a trace was in hand is a new gesture: drop that trace and start over as with nothing in hand
        const hp = S.handPress;
        if (S.hand && hp && Math.hypot(pt.x - hp.x, pt.y - hp.y) > 0.8) { S.handPress = null; cancel(); freshDown(pg, hp); return dragCfg.move(pg, pt); }
        if (S.hand) { S.hand.cur = clip(pt); updateLive(); }
        else if (S.stroke) strokeMove(pt);
      },
      up(pg, pt) {
        S.handPress = null;
        if (S.vd) return vdEnd();
        if (S.stroke) return strokeEnd();
        const pr = S.press; S.press = null;
        if (S.hand && pr && Math.hypot(pt.x - pr.x, pt.y - pr.y) > 0.8) {
          const pi = LAB.hit.pad(pg.board, pt.x, pt.y);
          S.hand.cur = clip(pt);
          if (pi >= 0 && pi !== S.hand.pa && pg.board.pads[pi].net === S.hand.net) commit(livePts(), 'drag');
          else addCorner();                       // released elsewhere: keep going in click mode
        } else if (S.hand && pr) S.hand.how = 'click';
      },
    },
    hover(pg, pt) {
      if (S.hand) { S.hand.cur = clip(pt); updateLive(); }
      const pi = LAB.hit.pad(pg.board, pt.x, pt.y);
      if (pi >= 0) { const p = pg.board.pads[pi], n = pg.board.nets[p.net]; pg.tip(`${p.ref}.${p.num} · ${n.name || 'no net'}${routable(n) ? '' : ' (not ghosted)'}`, pt.px, pt.py); return; }
      const g = S.ghosts && ghostAt(pt, pg.view);
      if (g) {
        const B = pg.board, b0 = S.base && (S.hand || S.stroke || S.vd) ? S.base.res.get(g.key) : undefined, r = S.res.get(g.key);
        let d = '';
        if (b0 !== undefined) { const dd = (r ? r.cost : W.unr) - (b0 ? b0.cost : W.unr); d = Math.abs(dd) < 0.05 ? ' · unchanged' : dd > 0 ? ` · <b>${fmt(dd)} mm-eq</b> vs baseline` : ` · ${fmt(dd)} mm-eq (≤ 0: router noise, your trace happened to help the estimate)`; }
        pg.tip(`ghost ${B.nets[g.net].name} · ${B.pads[g.pa].ref}.${B.pads[g.pa].num} → ${B.pads[g.pb].ref}.${B.pads[g.pb].num} · ${r ? r.len.toFixed(1) + ' mm' + (r.vias ? ', ' + r.vias + ' via' : '') : 'unroutable'}${d}`, pt.px, pt.py);
      } else pg.tip(null);
    },
  });

  // ---- extra DOM: options box, refine dot, style ----
  const stage = document.getElementById('lab-stage');
  stage.insertAdjacentHTML('beforeend', '<div id="cp-opts" class="cp-opts"></div><div id="cp-refine" class="cp-refine" title="refining: a full ghost solve is pending">refining</div><div class="cp-side"><div id="cp-pays"></div><div class="cp-ph">Session log</div><div id="cp-log"></div></div><div id="cp-chip" class="cp-chip"></div><div id="cp-score" class="cp-score"></div><div class="cp-legend"><span class="cp-l-q"></span>ghost (unchanged) <span class="cp-l-w"></span>ghost made worse <span class="cp-l-x"></span>unroutable <span class="cp-l-h"></span>trace in hand <i>ghost router estimate</i></div>');
  const css = document.createElement('style'); css.textContent = `
    .cp-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:4px 0;font-size:13px}
    .cp-row small,.cp-dim{color:var(--ax-muted,#888);font-size:12px}
    .cp-h3{font:600 12px/1.2 var(--ax-font-title,'Roboto Condensed',sans-serif);text-transform:uppercase;letter-spacing:.04em;margin:12px 0 4px;color:var(--ax-muted,#888)}
    #cp-log table{width:100%;font-size:11px !important;border-collapse:collapse;font:12px/1.4 var(--ax-font-mono,'Roboto Mono',monospace)}
    #cp-log th{text-align:left;font-weight:500;color:var(--ax-muted,#888);border-bottom:1px solid var(--ax-border,#444)}
    #cp-log td{border-bottom:1px solid var(--ax-border,#444);padding:2px 4px 2px 0}
    .cp-opts{position:absolute;right:12px;bottom:34px;width:${GUTTER - 30}px;box-sizing:border-box;display:none;background:var(--ax-panel,#1b1b1b);border:1px solid var(--ax-border,#444);border-radius:8px;padding:8px 10px;font:12px/1.5 var(--ax-font-mono,'Roboto Mono',monospace);box-shadow:0 2px 10px rgba(0,0,0,.06)}
    .cp-oh{font-weight:500;color:var(--ax-muted,#888);margin-bottom:4px}
    .cp-opt{display:flex;align-items:center;gap:4px 10px;flex-wrap:wrap;margin-top:4px}
    .cp-sw{width:14px;height:0;border-top:2px dashed var(--ax-ink,#333)} .cp-cons .cp-sw{border-top:2px dotted ${LAB.SERIES[2] || '#3a8'}}
    .cp-opt .ax-btn{padding:1px 8px;font-size:12px}
    .cp-refine{position:absolute;left:12px;top:32px;font:500 11px var(--ax-font-mono,'Roboto Mono',monospace);color:var(--ax-muted,#888);visibility:hidden}
    .cp-refine::before{content:'';display:inline-block;width:8px;height:8px;border-radius:50%;background:${LAB.ACCENT};margin-right:6px;vertical-align:middle}
    .cp-legend{position:absolute;left:12px;top:12px;font:11px var(--ax-font-mono,'Roboto Mono',monospace);color:var(--ax-muted,#888);display:flex;gap:6px;align-items:center}
    .cp-legend span{display:inline-block;width:16px;height:3px;border-radius:2px}
    .cp-l-q{background:${QUIET}} .cp-l-w{background:linear-gradient(90deg,rgb(${AMBER}),rgb(${RED}))} .cp-l-x{background:rgb(${RED})} .cp-l-h{background:${LAB.ACCENT}}
    .cp-legend i{margin-left:8px}
    .cp-side{position:absolute;right:12px;top:12px;width:${GUTTER - 30}px;box-sizing:border-box;max-height:calc(100% - 175px);overflow:auto;background:var(--ax-panel,#1b1b1b);border:1px solid var(--ax-border,#444);border-radius:8px;padding:6px 10px;font:12px/1.5 var(--ax-font-mono,'Roboto Mono',monospace)}
    .cp-ph{font:600 11px/1.6 var(--ax-font-title,'Roboto Condensed',sans-serif);text-transform:uppercase;letter-spacing:.05em;color:var(--ax-muted,#888);margin-top:4px}
    .cp-side p{margin:2px 0 6px}
    .cp-pr{display:grid;grid-template-columns:10px 1fr auto;gap:6px;align-items:center;cursor:default;border-radius:4px;padding:0 2px}
    .cp-pr:hover{background:rgba(255,255,255,.06)}
    .cp-sw2{width:8px;height:8px;border-radius:50%}
    .cp-bad{color:rgb(${RED});font-weight:700} .cp-good{color:var(--ax-good,#5a5)}
    #cp-log{font-size:11px}
    .cp-chip{position:absolute;display:none;pointer-events:none;background:var(--ax-panel,#1b1b1b);border:1px solid ${LAB.ACCENT};border-radius:6px;padding:4px 8px;font:12px/1.45 var(--ax-font-mono,'Roboto Mono',monospace);color:var(--ax-ink,#eee);box-shadow:0 2px 10px rgba(0,0,0,.35)}
    .cp-chip b{color:${LAB.ACCENT};display:block} .cp-chip span{display:block}
    .cp-score{position:absolute;left:12px;right:${GUTTER}px;top:34px;display:none;background:var(--ax-panel,#1b1b1b);border:1px solid var(--ax-good,#5a5);border-radius:6px;padding:6px 10px;font:12px/1.5 var(--ax-font-mono,'Roboto Mono',monospace)}`;
  document.head.appendChild(css);

  const $ = id => document.getElementById(id);
  document.getElementById('lab-fit').addEventListener('click', fitGutter);
  window.addEventListener('resize', () => setTimeout(fitGutter, 0));
  renderLog(); readouts();
  $('cp-pays').addEventListener('mouseover', e => { const r = e.target.closest('.cp-pr'); S.hl = r ? r.dataset.key : null; });
  $('cp-pays').addEventListener('mouseleave', () => { S.hl = null; });
  $('cp-ghosts').addEventListener('change', e => { S.ghosts = e.target.checked; showOptions(); readouts(); });
  $('cp-greedy').addEventListener('change', e => { S.showGreedy = e.target.checked; showOptions(); });
  $('cp-cons').addEventListener('change', e => { S.showCons = e.target.checked; showOptions(); });
  $('cp-any').addEventListener('change', e => { S.anyAngle = e.target.checked; updateLive(); });
  $('cp-real').addEventListener('change', e => { S.showReal = e.target.checked; });
  $('cp-v').addEventListener('click', toggleLayer);
  $('cp-undo').addEventListener('click', undo);
  const rew = () => { setWeights(); if (S.hand) { const pa = S.hand.pa; cancel(); startHand(pa, 'click'); } else { solveFull(); readouts(); } };
  $('cp-vc').addEventListener('input', e => { W.via = +e.target.value; $('cp-vcv').textContent = W.via; rew(); });
  $('cp-un').addEventListener('input', e => { W.unr = +e.target.value; $('cp-unv').textContent = W.unr; rew(); });
  window.addEventListener('keydown', e => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (e.key === 'v' || e.key === 'V') toggleLayer();
    else if (e.key === 'Escape') cancel();
    else if (e.key === 'Backspace') { e.preventDefault(); backspace(); }
    else if (e.key === '/') { S.anyAngle = !S.anyAngle; $('cp-any').checked = S.anyAngle; updateLive(); }
    else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); undo(); }
    else if (e.key === 'g' || e.key === 'G') { $('cp-ghosts').click(); }
  });
  // right-click while a trace is in hand: via (stops the kit's right-drag pan for that press)
  window.addEventListener('pointerdown', e => { if (e.button === 2 && S && S.hand && e.target === page.canvas) { e.stopPropagation(); toggleLayer(); } }, true);

  // ---- test hooks for scripted checks ----
  const dragCfg = page.cfg.drag;
  window.CP = {
    state: () => S,
    /** route every airwire by adopting 'cons' or 'greedy', ghosts on/off; returns the session numbers */
    routeAll(kind, ghostsOn) {
      CP.ghosts(ghostsOn); let guard = 0; const skipped = new Set(), names = {};
      while (guard++ < 200) {
        const w = S.wires.find(x => !skipped.has(x.key)); if (!w) break;
        startHand(w.pa, 'auto', w.pb); computeOptions();
        if (!S.hand.opt || !S.hand.opt[kind]) { skipped.add(w.key); cancel(); continue; }
        const nm = S.hand.opt[kind].name || kind; adopt(kind);
        if (S.hand) { skipped.add(w.key); cancel(); continue; }   // refused (short)
        names[nm] = (names[nm] || 0) + 1;
      }
      const el = document.getElementById('cp-score');
      return { kind, ghostsOn, committed: S.committed.length, left: S.wires.length, skipped: skipped.size, yourTotal: +committedCost().toFixed(1), ghostAlone: +S.startTotal.toFixed(1), totalC: +(committedCost() + S.others.cost).toFixed(1), blocked: S.others.unr, names, banner: el && el.style.display !== 'none' ? el.textContent : null };
    },
    /** scripted gesture in board mm: [[x,y],...]; first = press, last = release */
    sim(pts) { const P = ([x, y]) => ({ x, y, px: 0, py: 0 }); dragCfg.down(page, P(pts[0])); for (const p of pts.slice(1)) dragCfg.move(page, P(p)); dragCfg.up(page, P(pts[pts.length - 1])); },
    /** every stored ghost re-checked against all other stored copper with R.legal (the anchored re-solve's test) */
    consistent() { return illegalGhosts().map(w => page.board.nets[w.net].name + ' ' + w.key); },
    _dbgLegal() { const R = S.R, out = []; for (const w of S.wires) { const r = S.res.get(w.key); if (!r) continue; R.liftNet(w.net); if (r.mark) R.removeMark(r.mark);
      const ok = R.legal(r.nodes, w.net, w.pa, w.pb); r.mark = R.addMark(w.net, r.cells); R.dropNet(w.net); if (!ok) out.push(page.board.nets[w.net].name + ' ' + w.key); } return out; },
    _start(pa, pb) { startHand(pa, 'auto', pb); computeOptions(); }, _cancel: () => cancel(), _adopt: k => adopt(k),
    undo, ghosts(on) { const c = document.getElementById('cp-ghosts'); if (c.checked !== on) c.click(); },
    tiles: () => [...document.querySelectorAll('.ax-tile')].map(t => t.querySelector('.ax-label').textContent + '=' + t.querySelector('.ax-value').textContent.trim()),
    /** greedy vs considerate bill for every airwire of the board (each from its lower-index pad) */
    optionsTable() {
      const B = page.board, out = [];
      for (const w of wiresFor('')) {
        startHand(w.pa, 'probe', w.pb); computeOptions(); const o = S.hand.opt || {};
        out.push({ net: B.nets[w.net].name, wire: `${B.pads[w.pa].ref}.${B.pads[w.pa].num}-${B.pads[w.pb].ref}.${B.pads[w.pb].num}`, air: +w.len.toFixed(1),
          greedyOwn: o.greedy ? +o.greedy.len.toFixed(1) : null, greedyBill: o.greedy ? +o.greedy.bill.harm.toFixed(1) : null, greedyBlk: o.greedy ? o.greedy.bill.blk : null,
          consOwn: o.cons ? +o.cons.len.toFixed(1) : null, consBill: o.cons ? +o.cons.bill.harm.toFixed(1) : null, consBlk: o.cons ? o.cons.bill.blk : null, k: o.cons ? o.cons.name.replace(/ /g, '_') : null,
          saves: o.greedy && o.cons ? +(eff(o.greedy) - eff(o.cons)).toFixed(1) : null });
        cancel();
      }
      return out;
    },
    /** same input twice: identical ghosts? */
    stable() { solveFull(); const a = [...S.res.values()].map(r => r ? r.nodes.join(',') : 'x').join('|'); solveFull(); const b = [...S.res.values()].map(r => r ? r.nodes.join(',') : 'x').join('|'); return a === b; },
    timing() { const t = []; for (let i = 0; i < 5; i++) { solveFull(new Map()); t.push(S.ms); } return { full: Math.min(...t), wires: S.wires.length }; },
  };
})();
