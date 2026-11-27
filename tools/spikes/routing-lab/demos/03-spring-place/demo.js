// 03 spring-place: every ratsnest edge is a spring, decoupling caps are pulled hard to their IC pin,
// temperature shakes the board, the cursor is a local heat source. Parts collide on courtyards (BodiesCore).
(function () {
  'use strict';
  const BC = window.BodiesCore;
  const K_NET = 1.0, K_PLANE = 0.1, K_DECAP = 8.0;   // spring stiffness ratios, chosen by hand
  const KICK_MM = 0.5;                               // kick sd per frame = T * 0.5 mm
  const KICK_RAD = 0.06;                             // rotation kick sd per frame = T * 0.06 rad
  const STEP = 0.3, MAX_MOVE = 0.3, MAX_TURN = 0.04; // gradient relaxation fraction, per-frame caps
  const HELD_SPEED = 0.3, HELD_SUB = 4;              // held part follows the hand 0.3 mm per sub-step, up to 4 sub-steps (1.2 mm) per frame
  const COURT_TOL = 0.002;                           // mm of courtyard overlap tolerated before roll-back
  const HIST_S = 120, HIST_DT = 0.1;

  const css = LAB.css;
  const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const clamp = (v, a) => v > a ? a : v < -a ? -a : v;

  // ---------- model ----------
  function setup(page) {
    const s = page.state, board = page.board;
    const planeNets = new Set(board.zones.map(z => z.net).filter(n => n));
    const work = JSON.parse(JSON.stringify(board));
    LAB.stripCopper(work, { zones: true });
    const W = BC.build(work, { iters: 10, keepContacts: true });
    s.W = W; s.planeNets = planeNets;
    // nets for springs: every net with 2+ pads except no-connect
    s.nets = [];
    board.nets.forEach((n, i) => {
      if (!i || !n.pads || n.pads.length < 2) return; const kind = n.intent ? n.intent.kind : 'signal';
      if (kind === 'nc') return;
      const plane = planeNets.has(i) && (kind === 'ground' || kind === 'power');
      s.nets.push({ id: i, pads: n.pads.slice(), k: plane ? K_NET * K_PLANE : K_NET, shown: kind !== 'ground', kind });
    });
    // decoupling pairs: a capacitor pad on a power net -> nearest IC (U*) pad of the same net at the shipped placement
    s.decaps = [];
    W.parts.forEach((pt, pi) => {
      if (!/^C\d/.test(pt.ref)) return;
      pt.pads.forEach(ci => {
        const cp = W.pads[ci], n = board.nets[cp.net]; if (!n || !n.intent || n.intent.kind !== 'power') return;
        let best = -1, bd = Infinity;
        n.pads.forEach(j => { const q = W.pads[j]; if (!/^U\d/.test(W.parts[q.part].ref)) return; const d = Math.hypot(q.x - cp.x, q.y - cp.y); if (d < bd) { bd = d; best = j; } });
        if (best >= 0) s.decaps.push({ a: ci, b: best, net: cp.net, cap: pi });
      });
    });
    s.heat = W.parts.map(() => 0);
    s.T = 0; s.jam = 0; s.unjams = 0; s.springs = false; s.held = null; s.rollbacks = 0; s.stalled = 0; s.prevCourt = 0; s.time = 0; s.histAcc = 0; s.hist = [];
    s.m = BC.measure(W); s.prevCourt = s.m.court;
    s.met = metrics(s); s.ship = Object.assign({}, s.met);
    s.hist.push({ t: 0, E: s.met.E });
  }

  // Prim MST over the current pad positions of one net -> [[padA, padB], ...]
  function mst(W, ids) {
    const m = ids.length, inT = new Uint8Array(m), best = new Float64Array(m).fill(Infinity), from = new Int32Array(m).fill(-1), out = [];
    best[0] = 0;
    for (let it = 0; it < m; it++) {
      let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
      inT[u] = 1; if (from[u] >= 0) out.push([ids[from[u]], ids[u]]);
      const pu = W.pads[ids[u]];
      for (let i = 0; i < m; i++) if (!inT[i]) { const p = W.pads[ids[i]], d = Math.hypot(p.x - pu.x, p.y - pu.y); if (d < best[i]) { best[i] = d; from[i] = u; } }
    }
    return out;
  }

  function metrics(s) {
    const W = s.W, springs = [], wires = [];
    let len = 0, E = 0;
    for (const n of s.nets) for (const [a, b] of mst(W, n.pads)) {
      const A = W.pads[a], B = W.pads[b], d = Math.hypot(B.x - A.x, B.y - A.y);
      springs.push({ a, b, k: n.k, net: n.id, shown: n.shown }); E += n.k * d * d;
      if (n.shown) { len += d; wires.push({ net: n.id, ax: A.x, ay: A.y, bx: B.x, by: B.y, len: d, parts: [A.part, B.part] }); }
    }
    let capSum = 0;
    for (const c of s.decaps) { const A = W.pads[c.a], B = W.pads[c.b], d = Math.hypot(B.x - A.x, B.y - A.y); capSum += d; E += K_NET * K_DECAP * d * d; springs.push({ a: c.a, b: c.b, k: K_NET * K_DECAP, net: c.net, decap: true }); }
    const cx = crossings(wires, W.parts.length);
    return { springs, wires, len, cross: cx.pts.length, xpts: cx.pts, xByPart: cx.byPart, cap: s.decaps.length ? capSum / s.decaps.length : 0, E };
  }

  // crossings between airwires of different nets: intersection points, and per part the number of crossings its airwires are in
  function crossings(wires, nParts) {
    const pts = [], byPart = new Int32Array(nParts);
    for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
      const a = wires[i], b = wires[j]; if (a.net === b.net) continue;
      if (!LAB.geom.segsIntersect(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by)) continue;
      const rx = a.bx - a.ax, ry = a.by - a.ay, qx = b.bx - b.ax, qy = b.by - b.ay, den = rx * qy - ry * qx;
      const t = Math.abs(den) < 1e-12 ? 0.5 : ((b.ax - a.ax) * qy - (b.ay - a.ay) * qx) / den;
      pts.push([a.ax + rx * t, a.ay + ry * t]);
      new Set(a.parts.concat(b.parts)).forEach(k => byPart[k]++);
    }
    return { pts, byPart };
  }

  // a stalled drag warms the parts it is jammed against, like a small Shift-brush stroke, so a wedged passive shakes out sideways
  function warmBlockers(s) {
    if (!s.held || !s.blockers) return;
    for (const c of s.blockers) for (const p of [c.a, c.b]) {
      if (!p || !p.ref || !p.w) continue; const i = s.W.parts.indexOf(p); if (i < 0 || i === s.held.i) continue;
      s.heat[i] = Math.min(0.4, s.heat[i] + 0.05);
    }
  }

  const T_MAX = 1.5;   // cap on a part's total temperature (global + brush): kick sd at most 0.75 mm
  function partTemp(s, i) { return Math.min(T_MAX, s.T + s.heat[i]); }
  function maxKick(s) { let m = 0; for (let i = 0; i < s.W.parts.length; i++) if (s.W.parts[i].w) m = Math.max(m, partTemp(s, i)); return m * KICK_MM; }

  // spring gradient step plus temperature kicks, applied once per frame before the collision solve
  function drive(s, scale) {
    scale = scale == null ? 1 : scale;
    const W = s.W, n = W.parts.length, F = new Float64Array(n * 5); // Fx, Fy, tau, K, Kr
    for (const sp of s.met.springs) {
      const A = W.pads[sp.a], B = W.pads[sp.b]; if (A.part === B.part) continue;
      const dx = B.x - A.x, dy = B.y - A.y;
      for (const [P, sx] of [[A, 1], [B, -1]]) {
        const pt = W.parts[P.part], o = P.part * 5, fx = sp.k * dx * sx, fy = sp.k * dy * sx, rx = P.x - pt.x, ry = P.y - pt.y;
        F[o] += fx; F[o + 1] += fy; F[o + 2] += rx * fy - ry * fx; F[o + 3] += sp.k; F[o + 4] += sp.k * (rx * rx + ry * ry);
      }
    }
    for (let i = 0; i < n; i++) {
      const pt = W.parts[i]; if (!pt.w || (s.held && s.held.i === i)) continue;
      const o = i * 5, Ti = partTemp(s, i);
      if (s.springs) {
        pt.x += scale * clamp(STEP * F[o] / (F[o + 3] + 0.05), MAX_MOVE); pt.y += scale * clamp(STEP * F[o + 1] / (F[o + 3] + 0.05), MAX_MOVE);
        if (Ti > 0.005) pt.th += clamp(STEP * F[o + 2] / (F[o + 4] + 0.5), MAX_TURN);   // torque only while hot
      }
      if (Ti === 0) {   // cold part: ease its angle to the nearest quarter turn, so only visibly hot parts are ever off-axis
        const d = offAxis(pt); if (d) pt.th -= clamp(d, EASE_TURN * scale) || d;
      }
      if (Ti > 0) {   // bounded kicks: clipped at 3 sd, walls then project the part back inside
        pt.x += clamp(gauss(), 3) * Ti * KICK_MM; pt.y += clamp(gauss(), 3) * Ti * KICK_MM; pt.th += clamp(gauss(), 3) * Ti * KICK_RAD;
      }
    }
  }

  const QT = Math.PI / 2, EASE_TURN = 0.03;   // rad per frame
  function offAxis(pt) { const d = pt.th - Math.round(pt.th / QT) * QT; return Math.abs(d) < 1e-9 ? 0 : d; }
  // a rolled-back cold frame with a tilted part: snap the tilted cold parts square and push neighbours clear
  function squareUp(s) {
    const W = s.W; let any = false;
    W.parts.forEach((pt, i) => { if (pt.w && partTemp(s, i) === 0 && !(s.held && s.held.i === i) && offAxis(pt)) { pt.th = Math.round(pt.th / QT) * QT; any = true; } });
    if (!any) return false;
    BC.updatePads(W); s.m = BC.measure(W);
    for (let k = 0; k < 200 && s.m.court > COURT_TOL; k++) { BC.step(W); s.m = BC.measure(W); }
    unjam(s); s.prevCourt = s.m.court; s.resting = false; return true;
  }

  function keepInside(W, pt) {
    const h = BC.worldHull(pt), wl = W.wall; let sx = 0, sy = 0, tx = 0, ty = 0;
    for (const q of h) { sx = Math.max(sx, wl.x0 - q[0]); sy = Math.max(sy, wl.y0 - q[1]); tx = Math.max(tx, q[0] - wl.x1); ty = Math.max(ty, q[1] - wl.y1); }
    pt.x += sx - tx; pt.y += sy - ty; pt.wh = BC.worldHull(pt);
  }

  function moveHeld(s, sc) {
    const h = s.held; if (!h || h.tx == null) return;
    const pt = s.W.parts[h.i], dx = h.tx - pt.x, dy = h.ty - pt.y, d = Math.hypot(dx, dy);
    if (d < 1e-6) return; const f = Math.min(1, HELD_SPEED * (sc || 1) / d);
    pt.x += dx * f; pt.y += dy * f; keepInside(s.W, pt);
  }

  // a part wedged between a pinned part and a wall cannot be projected free; move it to the nearest free spot
  function unjam(s) {
    const W = s.W;
    for (let tries = 0; tries < 8 && s.m.court > COURT_TOL && s.m.courtPair; tries++) {
      const pair = s.m.courtPair.map(r => W.parts.find(p => p.ref === r)).filter(p => p && p.w && !(s.held && W.parts[s.held.i] === p));
      if (!pair.length) return;
      const pt = pair.sort((a, b) => a.rad - b.rad)[0], x0 = pt.x, y0 = pt.y;
      let placed = false;
      for (let k = 0; k < 400 && !placed; k++) {
        const r = 0.5 + k * 0.05, a = k * 2.399;   // spiral outward from where it is
        pt.x = x0 + r * Math.cos(a); pt.y = y0 + r * Math.sin(a); keepInside(W, pt);
        placed = W.parts.every(q => q === pt || !(BC.partOverlap(pt, q) && BC.partOverlap(pt, q).depth > -W.skin));
      }
      if (!placed) { pt.x = x0; pt.y = y0; pt.wh = BC.worldHull(pt); return; }
      BC.updatePads(W); s.m = BC.measure(W); s.unjams = (s.unjams || 0) + 1;
    }
  }

  function relax(s, n) { for (let i = 0; i < n; i++) BC.step(s.W); s.m = BC.measure(s.W); s.prevCourt = s.m.court; s.met = metrics(s); }

  function solve(page, dt) {
    const s = page.state, W = s.W;
    let anyHeat = false; for (let i = 0; i < s.heat.length; i++) { s.heat[i] *= 0.97; if (s.heat[i] < 0.003) s.heat[i] = 0; else anyHeat = true; }
    const cold0 = s.T === 0 && !anyHeat;
    const active = (s.springs || s.held || !cold0) && !(s.resting && cold0 && !s.held);   // asleep at rest until the next input
    if (active) {
      const snap = BC.snapshot(W), cold = s.T === 0 && !anyHeat;
      // cold frames backtrack: try the full spring step, then half, then a quarter; if all overlap, roll back
      let m, ok = false;
      for (const sc of cold ? [1, 0.5, 0.25, 0.1] : [1]) {
        if (sc < 1) BC.restore(W, snap);
        drive(s, sc);
        const h = s.held, nsub = h && h.tx != null ? Math.max(1, Math.min(HELD_SUB, Math.ceil(Math.hypot(h.tx - W.parts[h.i].x, h.ty - W.parts[h.i].y) / HELD_SPEED))) : 1;
        for (let k = 0; k < nsub; k++) { moveHeld(s, sc); BC.step(W); }
        m = BC.measure(W);
        ok = !(cold && m.court > COURT_TOL && m.court > s.prevCourt + 1e-4);   // hot frames may overlap briefly; cold ones may not
        if (ok) break;
      }
      // the core skips pairs where both parts have w = 0, so a held part (w = 0) would pass through pinned parts:
      // at any temperature, if the held part now overlaps a pinned part, it goes back to where it was
      if (ok && s.held) {
        const hp = W.parts[s.held.i]; hp.wh = BC.worldHull(hp);
        const hit = W.parts.some((q, j) => { if (j === s.held.i || q.w) return false; const o = BC.partOverlap(hp, q); return o && o.depth - (W.slack[Math.min(j, s.held.i) + ',' + Math.max(j, s.held.i)] || 0) > COURT_TOL; });
        if (hit) { const v = snap.parts[s.held.i]; hp.x = v[0]; hp.y = v[1]; hp.th = v[2]; BC.updatePads(W); s.stalled = 20; s.blockers = W.contacts.filter(c => c.pen > 0.002).map(c => ({ a: c.a, b: c.b, kind: c.kind, pen: c.pen })); warmBlockers(s); }
      }
      if (!ok) {   // measured overlap grew: roll back to the last good state
        BC.restore(W, snap);
        if (!(cold && squareUp(s))) { s.rollbacks++; s.resting = !s.held && cold; if (s.held) s.stalled = 20; s.blockers = W.contacts.filter(c => c.pen > 0.002).map(c => ({ a: c.a, b: c.b, kind: c.kind, pen: c.pen })); warmBlockers(s); }
      } else {
        if (cold) {   // sleep: tiny moves at T = 0 are reverted so the layout is still at rest
          let moved = false;
          W.parts.forEach((pt, i) => { const v = snap.parts[i]; if (Math.hypot(pt.x - v[0], pt.y - v[1]) < 1e-3 && Math.abs(pt.th - v[2]) < 1e-4) { pt.x = v[0]; pt.y = v[1]; pt.th = v[2]; } else moved = true; });
          BC.updatePads(W); s.resting = !moved && !W.parts.some((pt, i) => pt.w && offAxis(pt) && !(s.held && s.held.i === i));
        } else s.resting = false;
        s.m = BC.measure(W);
        if (cold && s.m.court > COURT_TOL) {   // overlap left over from a hot phase: collision-only steps until it clears
          for (let k = 0; k < 6 && s.m.court > COURT_TOL; k++) { BC.step(W); s.m = BC.measure(W); }
          s.resting = false;
          if (s.m.court > COURT_TOL && ++s.jam > 60) { unjam(s); s.jam = 0; }
        } else s.jam = 0;
        s.prevCourt = s.m.court;
        if (s.stalled > 0) s.stalled--;
      }
      s.met = metrics(s);
    }
    s.time += dt; s.histAcc += dt;
    if (s.histAcc >= HIST_DT) { s.histAcc = 0; s.hist.push({ t: s.time, E: s.met.E }); while (s.hist.length && s.hist[0].t < s.time - HIST_S) s.hist.shift(); }
    syncBoard(page);
  }

  // keep page.board footprint centres on the parts so the kit's fpScreen (scripted checks) points at them
  function syncBoard(page) {
    const W = page.state.W;
    W.parts.forEach((pt, i) => { const f = page.board.footprints[i], dx = pt.x - f.x, dy = pt.y - f.y; if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) LAB.moveFootprint(page.board, i, dx, dy); });
  }

  // ---------- readouts ----------
  const TILES = [
    { id: 'len', label: 'Ratsnest length', unit: 'mm', digits: 1, key: 'len' },
    { id: 'cross', label: 'Crossings', unit: 'count', digits: 0, key: 'cross' },
    { id: 'cap', label: 'Cap to IC pin, mean', unit: 'mm', digits: 2, key: 'cap' },
    { id: 'E', label: 'Spring energy', unit: 'mm² proxy', digits: 0, key: 'E' },
  ];
  // values change every frame while the solver runs, so tiles are set directly (no tween) at most 8 times a second
  // and flash on change; axSet's 400 ms tweens would overlap and show stale numbers
  function setNum(id, v, digits) {
    const el = document.getElementById('tile-' + id); if (!el) return;
    const txt = v.toFixed(digits), node = [...el.childNodes].find(n => n.nodeType === 3) || el.insertBefore(document.createTextNode(''), el.firstChild);
    if (node.textContent === txt) return;
    node.textContent = txt; el.classList.add('changed'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('changed')));
  }
  function readouts(page, force) {
    const s = page.state, met = s.met; let better = 0;
    const now = performance.now(); if (!force && now - (s.lastTiles || 0) < 125) return; s.lastTiles = now;
    for (const t of TILES) {
      setNum(t.id, met[t.key], t.digits);
      const sh = s.ship[t.key], eq = Math.abs(met[t.key] - sh) < Math.pow(10, -t.digits) / 2, b = !eq && met[t.key] < sh; if (b) better++;
      const sub = document.getElementById('tile-' + t.id).closest('.ax-tile').querySelector('.ax-sub');
      const txt = `shipped ${sh.toFixed(t.digits)} · ${eq ? 'same' : b ? 'better' : 'worse'}`;
      if (sub.textContent !== txt) sub.textContent = txt;
    }
    page.set('beat', `${better} / ${TILES.length}`);
    setNum('T', Math.min(T_MAX, s.T) * KICK_MM, 2);
    setNum('court', s.m.court, 3);
    const cs = document.getElementById('tile-court').closest('.ax-tile').querySelector('.ax-sub');
    const ct = `rolled back ${s.rollbacks} frames`; if (cs.textContent !== ct) cs.textContent = ct;
    status(page);
  }

  function status(page) {
    const s = page.state, el = document.getElementById('sp-status'); if (!el) return;
    let t;
    if (s.held && s.stalled > 0 && s.blockers && s.blockers.length) {
      const names = new Set(); s.blockers.forEach(c => { if (c.a && c.a.ref) names.add(c.a.ref); if (c.b && c.b.ref) names.add(c.b.ref); if (c.kind === 'part-wall') names.add('board edge'); });
      t = `Held ${s.W.parts[s.held.i].ref} stalled: jammed against ${[...names].filter(r => r !== s.W.parts[s.held.i].ref).join(', ') || 'neighbours'}`;
    } else if (s.held) t = `Holding ${s.W.parts[s.held.i].ref}${s.W.parts[s.held.i].pinned ? ' (pinned)' : ''}`;
    else if (!s.springs) t = 'Springs paused at the shipped placement. Drag a part, heat, or scramble to start.';
    else if (s.T === 0 && !s.heat.some(h => h > 0)) t = s.resting ? 'Cold and at rest.' : 'Cold, settling.';
    else t = `Hot: global kick sd ${(Math.min(T_MAX, s.T) * KICK_MM).toFixed(2)} mm per frame; largest kick sd on any part now (global + brush) ${maxKick(s).toFixed(2)} mm.`;
    const pins = s.W.parts.filter(p => p.pinned).length;
    t += ` ${pins} pinned.`; if (s.unjams) t += ` ${s.unjams} wedged parts moved free.`; if (s.W.exemptList.length) t += ` ${s.W.exemptList.length} net pairs already under clearance in the shipped board are exempt.`;
    if (el.textContent !== t) el.textContent = t;
  }

  // ---------- energy strip chart (alex-style: one series s1, labelled axes, dashed y grid, crosshair) ----------
  function drawChart(page) {
    const cv = document.getElementById('sp-chart'); if (!cv) return;
    const s = page.state, dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const L = 46, R = 8, Tp = 8, B = 30, pw = w - L - R, ph = h - Tp - B;
    const H = s.hist; if (!H.length) return;
    const t1 = Math.max(s.time, 10), t0 = Math.max(0, t1 - HIST_S);
    let ymax = s.ship.E; for (const p of H) ymax = Math.max(ymax, p.E); ymax *= 1.1;
    const step = niceStep(ymax / 3);
    const X = t => L + (t - t0) / (t1 - t0) * pw, Y = e => Tp + ph - e / ymax * ph;
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.fillStyle = css('muted'); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = css('grid'); ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
    for (let v = step; v < ymax; v += step) { ctx.beginPath(); ctx.moveTo(L, Y(v) + 0.5); ctx.lineTo(L + pw, Y(v) + 0.5); ctx.stroke(); ctx.fillText(fmt(v), L - 4, Y(v)); }
    ctx.setLineDash([]); ctx.strokeStyle = css('axis') || css('muted'); ctx.beginPath(); ctx.moveTo(L, Tp + ph + 0.5); ctx.lineTo(L + pw, Tp + ph + 0.5); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const tStep = (t1 - t0) > 60 ? 30 : 10;
    for (let t = Math.ceil(t0 / tStep) * tStep; t <= t1; t += tStep) ctx.fillText(String(t), X(t), Tp + ph + 3);
    ctx.font = "11px Roboto, sans-serif"; ctx.fillText('Time since load, s', L + pw / 2, Tp + ph + 15);
    ctx.save(); ctx.translate(10, Tp + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText('Energy, proxy mm²', 0, 0); ctx.restore();
    // shipped reference
    ctx.strokeStyle = css('muted'); ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(L, Y(s.ship.E)); ctx.lineTo(L + pw, Y(s.ship.E)); ctx.stroke(); ctx.setLineDash([]);
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillStyle = css('muted'); ctx.fillText('shipped', L + pw - 2, Y(s.ship.E) - 2);
    ctx.save(); ctx.beginPath(); ctx.rect(L, Tp, pw, ph); ctx.clip();
    ctx.strokeStyle = css('s1'); ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.beginPath();
    H.forEach((p, i) => { if (i) ctx.lineTo(X(p.t), Y(p.E)); else ctx.moveTo(X(p.t), Y(p.E)); }); ctx.stroke(); ctx.restore();
    // crosshair
    const hv = s.chartHover;
    if (hv != null && hv >= L && hv <= L + pw) {
      const t = t0 + (hv - L) / pw * (t1 - t0); let best = H[0]; for (const p of H) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
      ctx.strokeStyle = css('muted'); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X(best.t) + 0.5, Tp); ctx.lineTo(X(best.t) + 0.5, Tp + ph); ctx.stroke();
      ctx.fillStyle = css('s1'); ctx.beginPath(); ctx.arc(X(best.t), Y(best.E), 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = css('ink'); ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = "10px 'Roboto Mono', monospace";
      ctx.fillText(`${best.t.toFixed(1)} s · ${fmt(best.E)} mm²`, L + 4, Tp + 2);
    }
  }
  function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x || 1))), f = x / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
  function fmt(v) { return v >= 10000 ? (v / 1000).toFixed(0) + 'k' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(0); }

  // ---------- actions ----------
  function start(s) { s.springs = true; s.resting = false; }
  function scramble(page) {
    const s = page.state, W = s.W, wl = W.wall;
    W.parts.forEach(pt => {
      if (!pt.w) return; pt.th = Math.floor(Math.random() * 4) * Math.PI / 2;
      const r = Math.min(pt.rad, (wl.x1 - wl.x0) / 2 - 0.1, (wl.y1 - wl.y0) / 2 - 0.1);
      pt.x = wl.x0 + r + Math.random() * (wl.x1 - wl.x0 - 2 * r); pt.y = wl.y0 + r + Math.random() * (wl.y1 - wl.y0 - 2 * r); keepInside(W, pt);
    });
    BC.updatePads(W); relax(s, 80); start(s);
  }
  function quench(page) {
    const s = page.state, W = s.W;
    setT(page, 0); s.heat.fill(0);
    W.parts.forEach(pt => { if (pt.w || (s.held && W.parts[s.held.i] === pt)) pt.th = Math.round(pt.th / (Math.PI / 2)) * (Math.PI / 2); });
    BC.updatePads(W); relax(s, 40);
    for (let k = 0; k < 400 && s.m.court > COURT_TOL; k++) { BC.step(W); s.m = BC.measure(W); }
    unjam(s); s.prevCourt = s.m.court;
  }
  function setT(page, v) {
    const s = page.state; s.T = v; s.resting = false; const el = document.getElementById('sp-T'), lv = document.getElementById('sp-Tv');
    if (el && +el.value !== v) el.value = v; if (lv) lv.textContent = (Math.min(T_MAX, v) * KICK_MM).toFixed(2) + ' mm';
  }
  function brush(page, pt) {
    const s = page.state, W = s.W, R = s.brushR || 3;
    W.parts.forEach((p, i) => { if (!p.w) return; const d = Math.hypot(p.x - pt.x, p.y - pt.y); if (d < R + p.rad * 0.5) s.heat[i] = Math.min(1, s.heat[i] + 0.06 * (1 - Math.min(1, d / (R + p.rad * 0.5)))); });
    start(s);
  }
  function hitPart(s, x, y) {
    let best = -1, br = Infinity;
    s.W.parts.forEach((p, i) => { const h = p.wh || BC.worldHull(p); if (BC.inPoly(x, y, h) && p.rad < br) { br = p.rad; best = i; } });
    return best;
  }

  // ---------- page ----------
  let dragCfg;
  const page = LAB.page({
    num: '03', title: 'Spring place', stream: 'A bodies', board: 'qwiic', boards: ['qwiic', 'esp32s3'],
    idea: 'Every ratsnest line is a spring and every decoupling cap is pulled hard to the IC pin it serves. Parts collide on their courtyards and stay on the board. Temperature shakes the whole board; your cursor with Shift is a local heat source, so you can shake one region loose while the rest stays frozen.',
    assumption: 'Springs plus heat applied by hand reach a placement with shorter ratsnest and fewer crossings than the shipped placement within two minutes, and holding a few parts is enough steering to keep it sensible. The tiles show the shipped value under each live one; the <b>Beats shipped</b> tile counts how many of the four you have beaten.<br><br>Scripted result: unattended, springs beat shipped on length in 6 of 8 runs and on crossings in 1 of 8; the crossings are yours to fix. Accent dots mark every crossing.',
    tryThis: ['Drag U1 a few mm and let go: the caps and resistors follow it, and the tiles compare against the shipped numbers.',
      'Press Scramble, set Temperature to about 0.5 mm, then lower it in steps over 20 s and press Quench. Did the result beat shipped on length and crossings?',
      'Hold Shift and rub over a cluster to shake only that region loose; click a part to pin it so the anneal works around it.'],
    faked: [
      'Ratsnest length = sum of per-net minimum spanning tree edges over pad centres (Prim), ground left out because a plane carries it, mm. A lower bound on routed length.',
      'Crossings = pairs of ratsnest edges of different nets whose straight segments intersect, all layers flattened, count.',
      'Cap to IC pin = mean distance from each capacitor pad on a power net to the nearest IC (U*) pad on the same net, paired once at the shipped placement, mm. Power and ground come from the name-based net intent guess.',
      'Spring energy (proxy) = Σ k·d² over MST edges and decoupling springs, mm². k = 1 per signal edge, 0.1 for ground and power nets that have a zone in the shipped board, 8 for decoupling. Ratios chosen by hand.',
      'Temperature: each unpinned part gets a Gaussian kick per frame, sd = min(1.5, T + local brush heat) · 0.5 mm, so at most 0.75 mm (plus the same temperature · 0.06 rad of turn), clipped at 3 sd. The Shift brush adds local heat that decays 3 % per frame.',
      'Solver: one Jacobi gradient step on the springs per frame (30 % toward the spring equilibrium, capped at 0.3 mm), then BodiesCore position projection for courtyard-against-courtyard and walls. No velocities, so nothing coasts.',
      'Courtyard overlap is measured independently after each frame (BodiesCore.measure); at T = 0 a frame that makes it exceed 0.002 mm (and grow) is rolled back. While hot, kicks may overlap courtyards briefly; the tile shows it. Overlaps already present in the shipped board are allowed as slack.',
      'Walls are the board outline bounding box, so rounded corners and cut-outs are not modelled. Tracks and zones are hidden; nothing here says the result is routable.',
      'A part still wedged into another after 60 cold frames (or at Quench) is moved along an outward spiral to the nearest free spot; the status line counts these moves.',
      'A stalled drag warms the parts it is jammed against: each stalled frame adds 0.05 of local heat (up to 0.4, the same decaying heat the Shift brush applies) to the unpinned parts in the held part\'s loaded contacts.',
      'A part whose heat has decayed to zero at T = 0 eases to the nearest quarter turn (0.03 rad per frame); if that would overlap a neighbour it snaps square and the neighbours are pushed clear.',
      'Crossing dots sit at the intersection of the two straight airwires; the part tooltip counts the crossings any of its airwires is in.',
      'Thermal, mechanical and assembly constraints are absent apart from pins. Connectors, holes, test points and switches start pinned.',
    ],
    tiles: [
      { id: 'len', label: 'Ratsnest length', unit: 'mm', digits: 1, sub: ' ' },
      { id: 'cross', label: 'Crossings', unit: 'count', digits: 0, sub: ' ' },
      { id: 'cap', label: 'Cap to IC pin, mean', unit: 'mm', digits: 2, sub: ' ' },
      { id: 'E', label: 'Spring energy', unit: 'mm² proxy', digits: 0, sub: ' ' },
      { id: 'beat', label: 'Beats shipped', sub: 'of the four tiles' },
      { id: 'T', label: 'Temperature, kick sd', unit: 'mm', digits: 2 },
      { id: 'court', label: 'Courtyard overlap', unit: 'mm', digits: 3, sub: ' ' },
    ],
    controls: `
      <label>Temperature <span id="sp-Tv">0.00 mm</span></label><input type="range" id="sp-T" min="0" max="1.5" step="0.01" value="0">
      <label>Heat brush radius <span id="sp-Rv">3.0 mm</span></label><input type="range" id="sp-R" min="1" max="10" step="0.5" value="3">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="ax-btn" id="sp-run">Run springs</button>
        <button class="ax-btn" id="sp-scr">Scramble</button>
        <button class="ax-btn primary" id="sp-q" data-fx="sparks">Quench</button>
      </div>
      <p id="sp-status" style="font-size:12px;color:var(--ax-muted);margin:0;min-height:32px"></p>`,
    hint: 'drag: hold a part · click: pin/unpin · shift+move: heat brush · R while dragging: rotate 90° · right-drag: pan · wheel: zoom',
    onBoard(page) { setup(page); setT(page, 0); readouts(page, true); updRun(page); },
    frame(page, dt) {
      solve(page, dt); readouts(page); drawChart(page); updRun(page);
    },
    drag: dragCfg = {
      down(page, pt, ev) {
        const s = page.state;
        if (ev.shiftKey) { s.brushing = true; brush(page, pt); return true; }
        const i = hitPart(s, pt.x, pt.y); if (i < 0) return false;
        const p = s.W.parts[i];
        s.held = { i, offx: pt.x - p.x, offy: pt.y - p.y, tx: null, ty: null, px: pt.px, py: pt.py, moved: false, w0: p.w };
        p.w = 0; start(s); return true;
      },
      move(page, pt, ev) {
        const s = page.state;
        if (s.brushing) { brush(page, pt); return; }
        const h = s.held; if (!h) return;
        if (Math.hypot(pt.px - h.px, pt.py - h.py) > 4) h.moved = true;
        if (h.moved) { h.tx = pt.x - h.offx; h.ty = pt.y - h.offy; }
      },
      up(page) {
        const s = page.state; s.brushing = false; const h = s.held; if (!h) return;
        const p = s.W.parts[h.i];
        if (!h.moved) { p.pinned = !p.pinned; }
        p.w = p.pinned ? 0 : 1; s.held = null; s.resting = false;
      },
    },
    hover(page, pt, ev) {
      const s = page.state; s.hover = hitPart(s, pt.x, pt.y);
      if (ev && ev.shiftKey) { brush(page, pt); page.tip(null); return; }
      if (s.hover >= 0) { const p = s.W.parts[s.hover]; page.tip(`${p.ref} ${p.value || ''} · ${s.met.xByPart[s.hover]} crossings${p.pinned ? ' · pinned' : ''}${s.heat[s.hover] > 0 ? ' · heat ' + s.heat[s.hover].toFixed(2) : ''}`, pt.px, pt.py); }
      else page.tip(null);
    },
    draw(page, ctx, view) { drawWorld(page, ctx, view); },
  });

  function updRun(page) {
    const b = document.getElementById('sp-run'), t = page.state.springs ? 'Pause springs' : 'Run springs';
    if (b && b.textContent !== t) b.textContent = t;
  }

  // ---------- drawing ----------
  function drawWorld(page, ctx, view) {
    const s = page.state, W = s.W, board = page.board;
    view.board(ctx); LAB.draw.outline(ctx, view, board);
    // hulls
    W.parts.forEach((p, i) => {
      const h = p.wh || BC.worldHull(p); ctx.beginPath(); LAB.draw.polyPath(ctx, h);
      if (s.heat[i] > 0 || s.T > 0) { ctx.globalAlpha = Math.min(0.35, partTemp(s, i) * 0.35); ctx.fillStyle = css('warning'); ctx.fill(); ctx.globalAlpha = 1; }
      const sel = s.held && s.held.i === i;
      ctx.strokeStyle = sel ? LAB.ACCENT : i === s.hover ? '#d8dbe0' : p.pinned ? '#9aa0a8' : '#6b7178';
      ctx.lineWidth = view.px(sel || i === s.hover ? 1.6 : p.pinned ? 1.2 : 0.8); ctx.stroke();
      if (sel) { ctx.fillStyle = 'rgba(226,104,60,0.08)'; ctx.fill(); }
    });
    // pads
    W.pads.forEach(pd => { ctx.fillStyle = LAB.netColor(board, pd.net); ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.fill(); });
    // ratsnest: ground springs faint, signals and power in net colour, decoupling springs dashed and thicker
    ctx.lineCap = 'round';
    for (const sp of s.met.springs) {
      const A = W.pads[sp.a], B = W.pads[sp.b];
      if (sp.decap) { ctx.setLineDash([view.px(4), view.px(3)]); ctx.lineWidth = view.px(2); ctx.globalAlpha = 0.95; }
      else if (!sp.shown) { ctx.lineWidth = view.px(0.8); ctx.globalAlpha = 0.3; }
      else { ctx.lineWidth = view.px(1.2); ctx.globalAlpha = 0.85; }
      ctx.strokeStyle = LAB.netColor(board, sp.net); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    // jam: contacts carrying load when the held part stalls
    if (s.stalled > 0 && s.blockers) {
      ctx.strokeStyle = LAB.ACCENT;
      for (const c of s.blockers) {
        ctx.lineWidth = view.px(1.5 + Math.min(4, c.pen * 40));
        if (c.kind === 'part-part') { ctx.beginPath(); ctx.moveTo(c.a.x, c.a.y); ctx.lineTo(c.b.x, c.b.y); ctx.stroke(); }
        else if (c.a) { ctx.beginPath(); LAB.draw.polyPath(ctx, c.a.wh || BC.worldHull(c.a)); ctx.stroke(); }
      }
    }
    // crossing dots: the live quantity under test, in accent
    ctx.fillStyle = LAB.ACCENT; const rdot = view.px(3);
    for (const q of s.met.xpts) { ctx.beginPath(); ctx.arc(q[0], q[1], rdot, 0, Math.PI * 2); ctx.fill(); }
    // measured courtyard overlap marker
    if (s.m.court > COURT_TOL && s.m.courtPair) {
      const A = W.parts.find(p => p.ref === s.m.courtPair[0]), B = W.parts.find(p => p.ref === s.m.courtPair[1]);
      if (A && B) { ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); ctx.arc((A.x + B.x) / 2, (A.y + B.y) / 2, view.px(9), 0, Math.PI * 2); ctx.stroke(); }
    }
    // labels and pin marks
    view.screen(ctx);
    const showLabels = view.scale > 6;
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    W.parts.forEach((p, i) => {
      const [sx, sy] = view.toScreen(p.x, p.y);
      if (p.pinned) { ctx.fillStyle = css('ink'); ctx.fillRect(sx - 3, sy + 6, 6, 6); }
      if (showLabels) { ctx.fillStyle = s.held && s.held.i === i ? LAB.ACCENT : 'rgba(216,219,224,0.8)'; ctx.fillText(p.ref, sx, sy); }
    });
    // heat brush ring
    if (s.shift && page.mouse) {
      ctx.strokeStyle = css('warning'); ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(page.mouse.px, page.mouse.py, (s.brushR || 3) * view.scale, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // ---------- wiring ----------
  const chartBox = document.createElement('div');
  chartBox.className = 'ax-panel';
  chartBox.style.cssText = 'position:absolute;right:8px;bottom:22px;width:300px;padding:8px 10px;z-index:3';
  chartBox.innerHTML = `<div style="font-family:var(--ax-font-title);text-transform:uppercase;letter-spacing:0.08em;font-size:11px;color:var(--ax-ink)">Spring energy over time</div>
    <div style="font-size:11px;color:var(--ax-muted);margin-bottom:4px">A drop after a rise is an escape from a local minimum. Dashed: shipped.</div>
    <canvas id="sp-chart" style="position:static;inset:auto;width:100%;height:120px;display:block"></canvas>`;
  document.getElementById('lab-stage').appendChild(chartBox);
  const Tsl = document.getElementById('sp-T'), Rsl = document.getElementById('sp-R');
  Tsl.addEventListener('input', () => { setT(page, +Tsl.value); if (page.state.T > 0) start(page.state); });
  Rsl.addEventListener('input', () => { page.state.brushR = +Rsl.value; document.getElementById('sp-Rv').textContent = (+Rsl.value).toFixed(1) + ' mm'; });
  document.getElementById('sp-run').addEventListener('click', () => { page.state.springs = !page.state.springs; page.state.resting = false; });
  document.getElementById('sp-scr').addEventListener('click', () => scramble(page));
  document.getElementById('sp-q').addEventListener('click', () => quench(page));
  const chart = document.getElementById('sp-chart');
  chart.addEventListener('mousemove', e => { page.state.chartHover = e.clientX - chart.getBoundingClientRect().left; });
  chart.addEventListener('mouseleave', () => { page.state.chartHover = null; });
  window.addEventListener('keydown', e => {
    const s = page.state;
    if (e.key === 'Shift') s.shift = true;
    if ((e.key === 'r' || e.key === 'R') && s.held) { const p = s.W.parts[s.held.i]; p.th += Math.PI / 2; keepInside(s.W, p); BC.updatePads(s.W); s.prevCourt = Math.max(s.prevCourt, BC.measure(s.W).court); }
  });
  window.addEventListener('keyup', e => { if (e.key === 'Shift') page.state.shift = false; });
  // brush radius survives board reloads
  // fit the board above the energy chart so the chart never hides parts
  function fitClear() {
    const v = page.view, bb = page.board.bbox; v.resize(); v.fit(bb);
    const need = chartBox.offsetHeight + 30, [, sy1] = v.toScreen(bb[2], bb[3]);
    if (sy1 > v.h - need) v.fit([bb[0], bb[1], bb[2], bb[3] + need / v.scale * 1.15]);
  }
  const origReload = page.reload; page.reload = function (n) { const r = page.state.brushR; origReload(n); page.state.brushR = r || +Rsl.value; page.tip(null); fitClear(); };
  document.getElementById('lab-fit').addEventListener('click', fitClear);
  fitClear();
  page.state.brushR = +Rsl.value;
  // scripted drag through the same handlers the pointer uses: 12 moves, 2 frames each, release, settle
  function dragFp(ref, dx, dy, settle) {
    const W = page.state.W, p = W.parts.find(q => q.ref === ref); if (!p) return false;
    const x0 = p.x, y0 = p.y, at = k => ({ x: x0 + dx * k / 12, y: y0 + dy * k / 12, px: 1e3 * k, py: 0 });
    if (!dragCfg.down(page, at(0), {})) return false;
    for (let k = 1; k <= 12; k++) { dragCfg.move(page, at(k), {}); SPRING.solve(2); }
    dragCfg.up(page, at(12), {}); SPRING.solve(settle == null ? 300 : settle); readouts(page, true); return true;
  }
  window.SPRING = { dragFp, scramble: () => scramble(page), quench: () => quench(page), setT: v => setT(page, v), solve: n => { for (let i = 0; i < n; i++) solve(page, 1 / 60); } };
})();
