// 04 pressure-copper: traces inflate to the current they carry, shove neighbors by pressure, and neck where crowded.
(function () {
  'use strict';
  const BC = window.BodiesCore;
  const STEP = 0.08; // mm per frame: the most a dragged part or trace node moves toward the cursor
  const JMAX = 200;  // A/mm² at the top of the ramp

  // sequential ramp: panel dark through the first series blue to a pale tip (same construction as demo 13)
  function ramp(stops) {
    const lut = [];
    for (let k = 0; k < 256; k++) {
      const t = k / 255; let j = 0; while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
      const a = stops[j], b = stops[j + 1], u = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
      lut.push(`rgb(${[1, 2, 3].map(c => Math.round(a[c] + (b[c] - a[c]) * u)).join(',')})`);
    }
    return lut;
  }
  const RAMP = ramp([[0, 0x2b, 0x34, 0x4a], [0.55, 0x2f, 0x62, 0xe8], [1, 0xe6, 0xee, 0xff]]);
  const jColor = J => RAMP[Math.round(Math.max(0, Math.min(1, J / JMAX)) * 255)];

  const controls = `
    <label>Layer in front <select id="pc-layer"></select></label>
    <label style="text-transform:none"><span>Uniform width (board's real widths)</span><input type="checkbox" id="pc-uni"></label>
    <div class="ax-label" style="margin-top:4px">Current per net · name-based guess</div>
    <div id="pc-nets"></div>
    <p class="ax-muted" style="font-size:12px;margin:0">Click a net name to zoom to its neck. Shift-drag up or down on a trace also sets its current.</p>`;

  const page = LAB.page({
    num: '04', title: 'Pressure copper', stream: 'A bodies', board: 'motor', boards: ['motor', 'qwiic'],
    idea: 'Nobody types a width. Each net carries a current and each trace is a tube that inflates toward the IPC-2221 width for that current until it presses on a neighbor at clearance. A net with more unmet demand shoves the other aside; two hungry nets side by side both stop short and leave a labeled neck.',
    assumption: 'The necks the inflation leaves are the places you would widen by hand, and moving a part or a trace to open a neck is faster than typing widths. Did the necks match your judgment, and did you ever want to type a number?',
    tryThis: ['Watch the motor board relax, inflate and reach "settled" (State tile), then read the neck labels: each gives the width achieved of the net\'s IPC target and the IPC temperature rise there.',
      'Raise VIN or MOTOR_A with its slider (or shift-drag up on the trace) and watch it shove the signal traces aside until it hits a pad or another power net. Finding: at 6 A the VIN neck does not move, because pads and vias set it, so the remedy is moving a part.',
      'Drag a trace node or a part (U1, L1, C-parts) to open a neck, and watch the neck width, ΔT and voltage drop in the net list change. Toggle "Uniform width" to compare with the board as routed.'],
    faked: [
      'Current per net is the kit\'s <b>name-based guess</b> (<code>intent.amps</code>), not a circuit solve. Equal along the whole net: no branch split, every branch carries the full current.',
      'Target width: IPC-2221 fit <code>A[mil²] = (I / (k·ΔT^0.44))^(1/0.725)</code>, <code>w = A / t</code>, ΔT = 10 °C, k = 0.048 outer / 0.024 inner, t from the board stackup (35 µm outer, 15.2 µm inner). Never below the board\'s min track width. A conservative chart fit for long isolated traces; a short neck runs cooler (heat spreads along the copper). IPC-2152 would give other numbers.',
      'Neck ΔT (°C) is the same fit inverted for the neck\'s width: <code>ΔT = (I / (k·A^0.725))^(1/0.44)</code>. Neck labels skip the first 0.8 mm of a trace at a pad (pad-entry neck-downs). IPC-2221 is for a long isolated trace: a short neck runs cooler than this ΔT says.',
      'Resistance (mΩ) = <code>ρ·Σ ds / (w_i·t)</code>, ρ = 1.72e-8 Ω·m, summed over all of the net\'s trace segments on all layers; drop (mV) = I·R. Pours, planes and vias are not current paths and add no resistance.',
      'Fill color = local current density <code>J = I / (w·t)</code> in A/mm², a proxy for heating per area, linear 0 to ' + JMAX + ' A/mm².',
      '"Uniform width" changes only the geometry the traces grow toward (the shipped width instead of the IPC width). Demand is unchanged: the IPC target, unmet demand, necks, ΔT and drop are still scored against the IPC width for the net\'s current, so the toggle shows what the board as routed costs.',
      'Unmet demand (mm², proxy) = <code>Σ max(0, w_target − w)·ds</code> over all trace segments.',
      'The pressure split is a design choice, not physics: pressure <code>p = max(0, w_target − w) / w_target</code>; when two nets press, the one with lower p gives up more width, and the excess beyond what the higher-p net may keep is resolved by moving the particles, with the high-p net stiffer (mobility 1 − 0.85p). Pads and vias never widen and never move unless you drag a part.',
      'Vias are pinned where the board put them and are never widened. Parts are pinned unless held: a held part is a body in the solve that courtyards and trace-to-pad clearance stop; released, it is pinned again. Traces are particle chains (0.4 mm spacing) under band tension. Zones and pours are not modelled and not drawn.',
      'Exempt pairs: net pairs already under the rule in the board as shipped (the motor board has real shorts); the solver and the measurement skip them. Floor = the clearance held: min(rule, clearance of the relaxed board) − 0.002 mm. Rolled back = frames rejected because the measured clearance went under the floor or courtyards overlapped.',
      'Min clearance is measured each frame by separate code (segment-to-segment distance minus the two local half-widths, trace/via/pad, plus courtyard overlap); a frame that would go below the floor is held for up to 4 more solver steps, then rolled back and counted. Pad-to-pad gaps are not measured (pads ride their parts; courtyard overlap is checked instead).'],
    tiles: [
      { id: 'state', label: 'State' },
      { id: 'clr', label: 'Min clearance', unit: 'mm', digits: 3 },
      { id: 'unmet', label: 'Unmet demand, proxy', unit: 'mm²', digits: 2 },
      { id: 'hot', label: 'Hottest neck ΔT', unit: '°C', digits: 0 },
      { id: 'drop', label: 'Worst net drop', unit: 'mV', digits: 1 },
      { id: 'floor', label: 'Floor / rule', unit: 'mm' },
      { id: 'rolled', label: 'Rolled back', digits: 0 },
      { id: 'exempt', label: 'Exempt pairs', digits: 0 },
    ],
    controls,
    hint: 'drag a trace or part · shift-drag a trace: current · click a neck label: zoom · right-drag: pan · wheel: zoom',
    onBoard,
    frame,
    draw,
    drag: { down, move, up },
    hover,
  });

  // ---------------- setup ----------------
  function onBoard(page) {
    const s = page.state, b = page.board;
    const W = BC.build(b, { spacing: 0.4, keepContacts: false });
    W.parts.forEach(p => { p.w = 0; p.pinned = true; });
    PC.setup(W, b);
    s.W = W; s.frameN = 0; s.labels = []; s.block = null; s.blockAge = 0;
    s.m0 = PC.measure(W); s.thr = -1; s.phase = 'settle'; s.quiet = 0;
    s.m = s.m0; s.stats = {};
    // routed nets ranked by current
    const routed = new Set(W.chains.map(c => c.net));
    s.top = b.nets.filter(n => n.id && routed.has(n.id)).sort((x, y) => (y.intent.amps - x.intent.amps) || (BC.totalLength(W, y.id) - BC.totalLength(W, x.id))).slice(0, 6).map(n => n.id);
    s.amps0 = Object.assign({}, W.amps);
    // layer select: layers that carry tracks
    const used = [...new Set(W.chains.map(c => c.layer))].sort((x, y) => x - y);
    s.focus = used[0];
    const ls = document.getElementById('pc-layer');
    ls.innerHTML = used.map(li => `<option value="${li}">${b.layers[li]}</option>`).join('');
    ls.value = String(s.focus);
    document.getElementById('pc-uni').checked = false;
    buildNetList(page);
    page.set('exempt', W.exemptList.length);
    page.set('rolled', 0);
  }

  function buildNetList(page) {
    const s = page.state, W = s.W, b = page.board, el = document.getElementById('pc-nets');
    el.innerHTML = s.top.map(id => {
      const n = b.nets[id], I = W.amps[id], max = Math.max(4, Math.ceil(I * 2));
      return `<div class="pc-net" style="border-top:1px solid var(--ax-rule);padding:4px 0">
        <div style="display:flex;justify-content:space-between;gap:6px;align-items:baseline">
          <a href="#" data-zoom="${id}" style="color:${LAB.netColor(b, id)};font:500 13px var(--ax-font-mono);text-decoration:none">■ ${n.name}</a>
          <span class="ax-mono" style="font-size:12px"><span id="pc-I-${id}">${I.toFixed(2)}</span> A <span class="ax-muted">(guess ${s.amps0[id].toFixed(2)})</span></span></div>
        <input type="range" id="pc-r-${id}" min="0" max="${max}" step="0.05" value="${I}" style="width:100%">
        <div class="ax-mono ax-muted" style="font-size:11px;line-height:1.35" id="pc-s-${id}">–</div></div>`;
    }).join('');
    s.top.forEach(id => {
      document.getElementById('pc-r-' + id).addEventListener('input', e => setAmps(page, id, +e.target.value));
    });
    el.querySelectorAll('[data-zoom]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); zoomNeck(page, +a.dataset.zoom); }));
  }

  function setAmps(page, id, I) {
    const W = page.state.W; page.state.quiet = 0; W.amps[id] = Math.max(0, I); PC.retarget(W);
    const t = document.getElementById('pc-I-' + id); if (t) t.textContent = W.amps[id].toFixed(2);
    const r = document.getElementById('pc-r-' + id); if (r && +r.value !== W.amps[id]) { if (W.amps[id] > +r.max) r.max = Math.ceil(W.amps[id]); r.value = W.amps[id]; }
  }

  function zoomNeck(page, id) {
    const st = page.state.stats[id]; if (!st || !st.neck) return;
    const n = st.neck; page.view.fit([n.x - 3, n.y - 3, n.x + 3, n.y + 3], 20);
  }

  document.getElementById('pc-layer').addEventListener('change', e => { page.state.focus = +e.target.value; });
  document.getElementById('pc-uni').addEventListener('change', e => { const W = page.state.W; page.state.quiet = 0; W.uniform = e.target.checked; PC.retarget(W); });

  // ---------------- frame: drive, solve, measure, roll back ----------------
  // driven motion: the held part or trace node moves toward the cursor by at most STEP per frame
  function drive(d) {
    if (d && d.kind === 'part') {
      const pt = d.part, dx = d.tx - pt.x, dy = d.ty - pt.y, L = Math.hypot(dx, dy);
      if (L > 1e-4) { const k = Math.min(1, STEP / L); pt.x += dx * k; pt.y += dy * k; }
    } else if (d && d.kind === 'p' && d.p.alive) {
      const p = d.p, dx = d.tx - p.x, dy = d.ty - p.y, L = Math.hypot(dx, dy);
      if (L > 1e-4) { const k = Math.min(1, STEP / L); p.x += dx * k; p.y += dy * k; }
    }
  }
  const driven = d => d && (d.kind === 'part' || d.kind === 'p');

  function frame(page) {
    const s = page.state, W = s.W; if (!W) return;
    const d = s.drag;
    s.frameN++;
    if (s.phase === 'settle') { // relax the board as routed (band traces pull taut) before any inflation
      const snap = driven(d) ? BC.snapshot(W) : null;
      drive(d); BC.step(W);
      if (snap) { // while settling, only driven motion is rolled back
        const m = PC.measure(W);
        if (m.clr < Math.min(W.c, s.m0.clr) - 0.002 || m.court > 0.005) { BC.restore(W, snap); W.rolled++; s.block = m; s.blockAge = 0; s.m = PC.measure(W); }
        else s.m = m;
      }
      if (!driven(d) && (BC.lastMove(W) < 3e-3 || s.frameN > 300)) { BC.setFloor(W); s.m = PC.measure(W); s.thr = W.floor = Math.min(W.floor, s.m.clr - 0.002); s.phase = 'grow'; PC.wake(W); }
      if (s.frameN % 6 === 1) readouts(page);
      return;
    }
    if (!driven(d) && s.quiet > 20) { if (s.quiet++ === 21 || s.frameN % 30 === 0) readouts(page); return; } // at rest: nothing driven, nothing growing
    // several driven steps per frame while the held thing lags the cursor (until caught up or 10 ms spent, at least one)
    const t0 = performance.now(); let dr = 0, n = 0;
    const pos0 = new Float64Array(W.P.length * 2); W.P.forEach((p, i) => { pos0[2 * i] = p.x; pos0[2 * i + 1] = p.y; });
    do {
      const snap = BC.snapshot(W); // last accepted state, taken before any driven motion
      drive(d);
      dr = Math.max(dr, PC.frame(W));
      let m = PC.measure(W);
      for (let k = 0; k < 4 && (m.clr < s.thr || m.court > 0.005); k++) { dr = Math.max(dr, PC.frame(W)); m = PC.measure(W); } // hold the driver, let the rest settle
      if (m.clr < s.thr || m.court > 0.005) {
        BC.restore(W, snap); PC.sync(W); W.rolled++; s.block = m; s.blockAge = 0;
        s.m = PC.measure(W); // what is on screen now
        n++; break;
      }
      s.m = m; s.blockAge++; if (s.blockAge > 40) s.block = null; n++;
    } while (driven(d) && lag(d) > 1e-3 && performance.now() - t0 < 10);
    // visible motion this frame (start of frame to end, so a particle pushed out and back within a step counts as still)
    let mv = 0; const nn = Math.min(W.P.length, pos0.length / 2);
    for (let i = 0; i < nn; i++) { const p = W.P[i]; if (p.alive && !(p.born != null && W.fc - p.born < 4)) mv = Math.max(mv, Math.abs(p.x - pos0[2 * i]) + Math.abs(p.y - pos0[2 * i + 1])); }
    s.move = mv;
    s.quiet = (dr < 2e-4 && mv < 3e-3) ? s.quiet + 1 : 0;
    if (s.frameN % 6 === 1 || s.blockAge === 0) readouts(page);
  }
  function lag(d) {
    if (d.kind === 'part') return Math.hypot(d.tx - d.part.x, d.ty - d.part.y);
    if (d.kind === 'p') return d.p.alive ? Math.hypot(d.tx - d.p.x, d.ty - d.p.y) : 0;
    return 0;
  }

  function readouts(page) {
    const s = page.state, W = s.W, b = page.board;
    let unmet = 0, hot = 0, drop = 0;
    const routed = [...new Set(W.chains.map(c => c.net))];
    s.stats = {};
    routed.forEach(id => {
      const st = PC.netStats(W, id); s.stats[id] = st; unmet += st.unmet;
      if (W.amps[id] >= 0.1) { hot = Math.max(hot, st.dT); drop = Math.max(drop, st.V * 1000); }
    });
    page.set('state', s.phase === 'settle' ? 'relaxing' : s.quiet > 20 && !driven(s.drag) ? 'settled' : 'inflating');
    page.set('clr', s.m.court > 0.005 ? `overlap ${s.m.court.toFixed(3)}` : +s.m.clr.toFixed(3));
    page.set('floor', s.phase === 'settle' ? 'relaxing…' : `${Math.max(0, s.thr).toFixed(3)} / ${W.rule.toFixed(3)}`);
    page.set('unmet', +unmet.toFixed(2));
    page.set('hot', Math.round(hot));
    page.set('drop', +drop.toFixed(1));
    page.set('rolled', W.rolled);
    s.top.forEach(id => {
      const st = s.stats[id], el = document.getElementById('pc-s-' + id); if (!st || !el) return;
      const T = 2 * PC.demand(W, W.P[W.chains.find(c => c.net === id).idx[1] || 0]);
      const nk = st.neck ? `neck ${(2 * st.neck.r).toFixed(2)} mm near ${nearRef(W, st.neck)} · ΔT ${st.dT.toFixed(0)} °C` : 'no neck';
      el.innerHTML = `IPC target ${T.toFixed(2)} mm · ${nk}<br>R ${(st.R * 1000).toFixed(1)} mΩ · drop ${(st.V * 1000).toFixed(1)} mV · ${st.L.toFixed(1)} mm`;
    });
  }

  function nearRef(W, pt) {
    let best = null, bd = Infinity;
    W.parts.forEach(p => { const d = Math.hypot(p.x - pt.x, p.y - pt.y); if (d < bd) { bd = d; best = p.ref; } });
    return best || '–';
  }

  // ---------------- input ----------------
  function hitParticle(W, x, y, focus) {
    let best = null, bd = Infinity;
    W.chains.forEach(c => {
      if (c.layer !== focus) return;
      c.idx.forEach(i => { const p = W.P[i]; if (!p.alive || p.kind === 'via' || p.kind === 'anchor') return; const d = Math.hypot(p.x - x, p.y - y) - p.r; if (d < 0.25 && d < bd) { bd = d; best = p; } });
    });
    return best;
  }
  function hitPart(W, x, y) {
    let best = -1, ba = Infinity;
    W.parts.forEach((p, i) => { const h = p.wh || BC.worldHull(p); if (BC.inPoly(x, y, h)) { const a = Math.abs(LAB.geom.polyArea(h)); if (a < ba) { ba = a; best = i; } } });
    return best;
  }

  function down(page, pt, ev) {
    const s = page.state, W = s.W; if (!W) return false;
    for (const L of s.labels) if (pt.px >= L.x0 && pt.px <= L.x1 && pt.py >= L.y0 && pt.py <= L.y1) { zoomNeck(page, L.net); s.drag = { kind: 'none' }; return true; }
    s.dragState = page.get('state'); PC.wake(W); s.quiet = 0;
    const p = hitParticle(W, pt.x, pt.y, s.focus);
    if (p && ev.shiftKey) { s.drag = { kind: 'amps', net: p.net, py0: pt.py, I0: W.amps[p.net] || 0.01 }; return true; }
    if (p) { s.drag = { kind: 'p', p, tx: pt.x, ty: pt.y, kind0: p.kind, w0: p.w }; p.kind = 'junction'; p.w = 0; return true; }
    const fi = hitPart(W, pt.x, pt.y);
    if (fi >= 0) { const part = W.parts[fi]; part.w = 1; s.drag = { kind: 'part', part, ox: pt.x - part.x, oy: pt.y - part.y, tx: part.x, ty: part.y }; return true; }
    return false;
  }
  function move(page, pt) {
    const s = page.state, d = s.drag; if (!d) return;
    PC.wake(s.W); s.quiet = 0;
    if (d.kind === 'p') { d.tx = pt.x; d.ty = pt.y; }
    else if (d.kind === 'part') { d.tx = pt.x - d.ox; d.ty = pt.y - d.oy; }
    else if (d.kind === 'amps') setAmps(page, d.net, Math.round(d.I0 * Math.exp(-(pt.py - d.py0) / 90) * 100) / 100);
  }
  function up(page) {
    const s = page.state, d = s.drag; if (!d) return;
    if (d.kind === 'p') { d.p.kind = d.kind0; d.p.w = d.w0; }
    if (d.kind === 'part') d.part.w = 0; // a held part is a body in the solve (stopped by courtyards); released, it is pinned again
    PC.wake(s.W); s.quiet = 0; s.drag = null;
  }
  function hover(page, pt) {
    const s = page.state, W = s.W; if (!W) return;
    const p = hitParticle(W, pt.x, pt.y, s.focus);
    if (p) {
      const I = W.amps[p.net] || 0, t = W.tLayer[p.layer], n = page.board.nets[p.net];
      page.tip(`<b>${n ? n.name : '?'}</b> · ${I.toFixed(2)} A (name-based guess)<br>width ${(2 * p.r).toFixed(3)} mm of IPC target ${(2 * PC.demand(W, p)).toFixed(3)} mm<br>J ${(I / (2 * p.r * t)).toFixed(0)} A/mm² · ${page.board.layers[p.layer]}`, pt.px, pt.py);
      return;
    }
    const fi = hitPart(W, pt.x, pt.y);
    if (fi >= 0) page.tip(`${W.parts[fi].ref} · drag to move (pinned otherwise)`, pt.px, pt.py); else page.tip(null);
  }

  // ---------------- draw ----------------
  // a net is drawn as the union of tapered capsules (circle at each particle, quad between): pass one in the net
  // color at r + outline width, pass two filled at r with the density color, so the outline is even and never self-crosses
  function segEnds(P, c, k) { // the two particles of segment k and their half-widths (a via end takes the trace's width)
    const a = P[c.idx[k]], b = P[c.idx[k + 1]];
    const ra = a.kind === 'via' ? (b.kind === 'via' ? c.r0 : b.r) : a.r, rb = b.kind === 'via' ? (a.kind === 'via' ? c.r0 : a.r) : b.r;
    return [a, b, ra, rb];
  }
  function capsulePath(ctx, a, b, ra, rb) {
    let nx = -(b.y - a.y), ny = b.x - a.x; const l = Math.hypot(nx, ny);
    if (l > 1e-9) { nx /= l; ny /= l;
      ctx.moveTo(a.x + nx * ra, a.y + ny * ra); ctx.lineTo(b.x + nx * rb, b.y + ny * rb); ctx.lineTo(b.x - nx * rb, b.y - ny * rb); ctx.lineTo(a.x - nx * ra, a.y - ny * ra); ctx.closePath(); }
    ctx.moveTo(a.x + ra, a.y); ctx.arc(a.x, a.y, ra, 0, 2 * Math.PI);
    ctx.moveTo(b.x + rb, b.y); ctx.arc(b.x, b.y, rb, 0, 2 * Math.PI);
  }
  function drawNets(ctx, view, W, chains, b, alpha, outline) {
    const P = W.P, groups = new Map();
    chains.forEach(c => { if (c.idx.length < 2) return; const k = c.net; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); });
    ctx.globalAlpha = alpha;
    const ow = view.px(1.2);
    groups.forEach((cs, net) => {
      if (outline) { // pass one: the union at r + outline width in the net color
        ctx.fillStyle = LAB.netColor(b, net); ctx.beginPath();
        cs.forEach(c => { for (let k = 0; k + 1 < c.idx.length; k++) { const [p, q, ra, rb] = segEnds(P, c, k); capsulePath(ctx, p, q, ra + ow, rb + ow); } });
        ctx.fill('nonzero');
      }
      const I = W.amps[net] || 0; // pass two: the same capsules at r, colored by local current density
      cs.forEach(c => {
        const t = W.tLayer[c.layer] || 0.035;
        for (let k = 0; k + 1 < c.idx.length; k++) {
          const [p, q, ra, rb] = segEnds(P, c, k); ctx.fillStyle = jColor(I / ((ra + rb) * t));
          ctx.beginPath(); capsulePath(ctx, p, q, ra, rb); ctx.fill('nonzero');
        }
      });
    });
    ctx.globalAlpha = 1;
  }

  function draw(page, ctx, view) {
    const s = page.state, W = s.W, b = page.board; if (!W) return;
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    // courtyards
    ctx.lineWidth = view.px(1); ctx.strokeStyle = LAB.css('border-strong') || '#3a3c3f';
    W.parts.forEach(p => { const h = p.wh || BC.worldHull(p); ctx.beginPath(); LAB.draw.polyPath(ctx, h); ctx.stroke(); });
    if (s.drag && s.drag.kind === 'part') { ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); LAB.draw.polyPath(ctx, s.drag.part.wh); ctx.stroke(); }
    // chains: other layers behind and faint, focus layer in front
    const fmask = 1 << s.focus;
    // pads of other layers first
    W.pads.forEach(pd => { if (pd.mask & fmask) return; ctx.globalAlpha = 0.25; ctx.fillStyle = LAB.netColor(b, pd.net); ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.fill(); });
    ctx.globalAlpha = 1;
    [...new Set(W.chains.map(c => c.layer))].filter(l => l !== s.focus).sort((x, y) => y - x).forEach(l => drawNets(ctx, view, W, W.chains.filter(c => c.layer === l), b, 0.28, false));
    W.pads.forEach(pd => { if (!(pd.mask & fmask)) return; ctx.globalAlpha = 0.6; ctx.fillStyle = LAB.netColor(b, pd.net); ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.fill(); });
    ctx.globalAlpha = 1;
    drawNets(ctx, view, W, W.chains.filter(c => c.layer === s.focus), b, 1, true);
    // vias (not widened)
    W.P.forEach(p => { if (!p.alive || p.kind !== 'via') return; ctx.fillStyle = '#9a9a95'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 2 * Math.PI); ctx.fill(); });
    ctx.fillStyle = LAB.css('bg') || '#0e0f10';
    W.P.forEach(p => { if (!p.alive || p.kind !== 'via') return; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.5, 0, 2 * Math.PI); ctx.fill(); });
    // held particle
    if (s.drag && s.drag.kind === 'p') { const p = s.drag.p; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); ctx.arc(p.x, p.y, p.r + view.px(4), 0, 2 * Math.PI); ctx.stroke(); }

    // overlays in screen px
    view.screen(ctx);
    ctx.font = "11px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle';
    const ink = LAB.css('ink') || '#e4e1d8', muted = LAB.css('muted') || '#8a877e';
    // necks of the top nets
    s.labels = [];
    const rects = [];
    s.top.forEach(id => {
      const st = s.stats[id]; if (!st || !st.neck) return;
      const n = st.neck, [sx, sy] = view.toScreen(n.x, n.y), rr = Math.max(6, n.target * view.scale);
      ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1.5; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.arc(sx, sy, rr, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
      const txt = `${b.nets[id].name} neck ${(2 * n.r).toFixed(2)} of IPC ${(2 * n.target).toFixed(2)} mm · ΔT ${st.dT.toFixed(0)} °C`;
      const w = ctx.measureText(txt).width + 10, h = 18; let x0 = sx + rr + 6, y0 = sy - h / 2;
      if (x0 + w > view.w - 4) x0 = sx - rr - 6 - w;
      for (let guard = 0; guard < 12 && rects.some(R => x0 < R.x1 && x0 + w > R.x0 && y0 < R.y1 && y0 + h > R.y0); guard++) y0 += h + 2;
      const R = { x0, y0, x1: x0 + w, y1: y0 + h, net: id }; rects.push(R); s.labels.push(R);
      ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(sx + (x0 > sx ? rr : -rr), sy); ctx.lineTo(x0 > sx ? x0 : x0 + w, y0 + h / 2); ctx.stroke();
      ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(x0, y0, w, h); ctx.strokeRect(x0, y0, w, h);
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.fillText(txt, x0 + 5, y0 + h / 2 + 0.5);
    });
    // measured min clearance marker
    if (s.m && s.m.at) {
      const [sx, sy] = view.toScreen(s.m.at[0], s.m.at[1]);
      ctx.strokeStyle = ink; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(sx, sy, 9, 0, 2 * Math.PI); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(sx - 13, sy); ctx.lineTo(sx - 5, sy); ctx.moveTo(sx + 5, sy); ctx.lineTo(sx + 13, sy); ctx.stroke();
      const txt = `min gap ${s.m.clr.toFixed(3)} mm (rule ${W.rule.toFixed(3)})`, w = ctx.measureText(txt).width + 10, h = 18;
      const tries = [[16, -h - 6], [16, 6], [-16 - w, -h - 6], [-16 - w, 6], [-w / 2, -h - 16], [-w / 2, 16]];
      let x0 = sx + 16, y0 = sy - h - 6;
      for (const [ox, oy] of tries) { const X = sx + ox, Y = sy + oy; if (!rects.some(R => X < R.x1 && X + w > R.x0 && Y < R.y1 && Y + h > R.y0) && X > 0 && X + w < view.w) { x0 = X; y0 = Y; break; } }
      for (let guard = 0; guard < 12 && rects.some(R => x0 < R.x1 && x0 + w > R.x0 && y0 < R.y1 && y0 + h > R.y0); guard++) y0 += h + 2;
      rects.push({ x0, y0, x1: x0 + w, y1: y0 + h });
      ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.fillText(txt, x0 + 5, y0 + h / 2 + 0.5);
    }
    // what blocked the last rolled-back frame
    if (s.block && s.block.at) {
      const [sx, sy] = view.toScreen(s.block.at[0], s.block.at[1]);
      ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(sx - 7, sy - 7); ctx.lineTo(sx + 7, sy + 7); ctx.moveTo(sx + 7, sy - 7); ctx.lineTo(sx - 7, sy + 7); ctx.stroke();
      const why = s.block.court > 0.01 ? `courtyards ${s.block.courtPair.join(' / ')} overlap` : `${b.nets[s.block.na] ? b.nets[s.block.na].name : '?'} vs ${b.nets[s.block.nb] ? b.nets[s.block.nb].name : '?'} at ${s.block.clr.toFixed(3)} mm`;
      const txt = 'blocked: ' + why, w = ctx.measureText(txt).width + 10, h = 18; let x0 = sx + 10, y0 = sy + 6;
      for (let guard = 0; guard < 12 && rects.some(R => x0 < R.x1 && x0 + w > R.x0 && y0 < R.y1 && y0 + h > R.y0); guard++) y0 += h + 2;
      ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(x0, y0, w, h);
      ctx.fillStyle = LAB.ACCENT; ctx.textAlign = 'left'; ctx.fillText(txt, x0 + 5, y0 + h / 2 + 0.5);
    }
    drawLegend(ctx, view, muted, ink, b, s);
  }

  function drawLegend(ctx, view, muted, ink, b, s) {
    const x = view.w - 250, y = 12, w = 230;
    ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.strokeStyle = LAB.css('border') || '#2a2c2f'; ctx.lineWidth = 1;
    ctx.fillRect(x - 8, y - 4, w + 16, 66); ctx.strokeRect(x - 8, y - 4, w + 16, 66);
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = "11px 'Roboto Mono', monospace"; ctx.fillStyle = muted;
    ctx.fillText('current density J = I/(w·t), A/mm²', x, y);
    for (let k = 0; k < w; k++) { ctx.fillStyle = jColor(k / (w - 1) * JMAX); ctx.fillRect(x + k, y + 18, 1.5, 12); }
    ctx.fillStyle = ink; ctx.fillText('0', x, y + 34); ctx.textAlign = 'right'; ctx.fillText(`≥ ${JMAX} A/mm²`, x + w, y + 34);
    ctx.textAlign = 'left'; ctx.fillStyle = muted; ctx.fillText(`front: ${b.layers[s.focus]} · outline = net color`, x, y + 48);
    ctx.textBaseline = 'alphabetic';
  }
})();
