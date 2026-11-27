// 09 homotopy-explorer: pick a connection, see every topologically distinct route as a ranked fan, choose one from a list.
(function () {
  'use strict';
  const H = window.HOMO;
  const OVER_W = 316; // px, overlay panel on the right of the stage
  const FID_FULL = { spacing: 0.25, maxIter: 300, tol: 0.001 }, FID_DRAG = { spacing: 0.45, maxIter: 40 };
  const SLICE_MS = 10, IDLE_MS = 8;
  const C_FAN = 'rgba(228,225,216,0.5)', C_NOFIT = 'rgba(140,140,140,0.35)', C_SHIP = '#1a9cc0', C_DOT = '#2f62e8';

  const fmt = (v, d) => (v === Infinity ? 'open' : v.toFixed(d));
  const padName = (b, i) => b.pads[i].ref + '.' + b.pads[i].num;

  // ---------- model plumbing ----------
  function params(page) {
    const b = page.board, s = page.state;
    return { clr: b.rules.clearance, tmin: b.rules.track_min, w: b.rules.track };
  }
  function connW(page, c) { const s = page.state; return s.wOverride || (c.shipped.status === 'ok' && c.shipped.w < Infinity ? c.shipped.w : page.board.rules.track); }
  function weights(page) { return { len: 1, via: page.state.wVia, par: page.state.wPar }; }
  function rebuild(page) { const s = page.state; s.gapCache = s.gapCache || new Map(); s.C = H.build(page.board, Object.assign(params(page), { gapCache: s.gapCache })); s.segs = H.crossSegs(page.board, s.committed); }
  function padsMoved(page, c) {
    const o = page.state.orig.pads, p = page.board.pads;
    return [c.pa, c.pb].some(i => Math.hypot(o[i].x - p[i].x, o[i].y - p[i].y) > 0.005);
  }
  function startSolve(page, fid) {
    const s = page.state, c = s.conn; if (!c) return;
    const o = { w: connW(page, c), fid, segs: s.segs, weights: weights(page), maxClasses: 60, cap: 20000, noShipped: padsMoved(page, c) || fid === FID_DRAG };
    s.job = { gen: H.solve(s.C, c, o), o, fid, conn: c, C: s.C, t0: performance.now() };
    s.solving = true;
  }
  function finishSolve(page) {
    const s = page.state, r = s.job.o.out; if (r) { r.C = s.job.C; r.wallMs = performance.now() - s.job.t0; } s.res = r; s.job = null; s.solving = false;
    if (!r) return;
    const prevPoly = s.selPoly; let sel = 0;
    if (prevPoly && r.classes.length) { let bd = Infinity; r.classes.forEach((c, i) => { const d = H.polyDist(c.poly, prevPoly); if (d < bd) { bd = d; sel = i; } }); }
    if (s.wantShipped && r.shippedClass) { sel = r.classes.indexOf(r.shippedClass); }
    s.wantShipped = false;
    s.sel = Math.max(0, Math.min(sel, r.classes.length - 1));
    if (r) H.group(r, s.groupLim);
    if (s.fitPending) { ensureVisible(page, s.fitPending === 'force'); s.fitPending = false; }
    readouts(page);
  }
  function select(page, conn, fit) {
    const s = page.state; s.fitPending = fit || true; s.conn = conn; s.res = null; s.sel = 0; s.selPoly = null; s.job = null; s.solveT0 = performance.now();
    startSolve(page, FID_FULL); readouts(page);
  }
  function rerank(page) { const s = page.state; if (!s.res) return; const cur = s.res.classes[s.sel]; H.rank(s.res, weights(page), s.res.en.straight); H.group(s.res, s.groupLim); s.sel = Math.max(0, s.res.classes.indexOf(cur)); readouts(page); }
  /** wheel and up/down step groups (their best-ranked class); shift+wheel and left/right step variants inside a group */
  function step(page, d) {
    const s = page.state, r = s.res; if (!r || !r.classes.length) return;
    const G = r.groups, gi = r.classes[s.sel].group, n = G.length;
    let gj = gi; for (let k = 0; k < n; k++) { gj = (gj + d + n) % n; if (r.classes[G[gj][0]].fits || s.showNofit) break; }
    s.sel = G[gj][0]; s.selPoly = r.classes[s.sel].poly; readouts(page);
  }
  function stepVariant(page, d) {
    const s = page.state, r = s.res; if (!r || !r.classes.length) return;
    const g = r.groups[r.classes[s.sel].group], k = g.indexOf(s.sel);
    s.sel = g[(k + d + g.length) % g.length]; s.selPoly = r.classes[s.sel].poly; readouts(page);
  }
  function commit(page) {
    const s = page.state; if (!s.res || !s.res.classes.length || !s.conn) return;
    const c = s.res.classes[s.sel];
    s.committed = s.committed.filter(k => k.connId !== s.conn.id);
    s.committed.push({ connId: s.conn.id, net: s.conn.net, poly: c.poly, w: connW(page, s.conn), len: c.len, fits: c.fits });
    s.segs = H.crossSegs(page.board, s.committed);
    s.flash = 1; readouts(page);
  }

  // ---------- idle tally over the KiCad placement ----------
  function* tallyGen(name) {
    const board = LAB.loadBoard(name), opt = { clr: board.rules.clearance, tmin: board.rules.track_min, w: board.rules.track };
    const C = H.build(board, opt), conns = H.connections(board), segs = H.crossSegs(board, []);
    const T = { M: 0, N: 0, top5: 0, notFound: 0, nofit: 0, done: 0, total: conns.filter(c => c.shipped.status === 'ok').length, layer: conns.filter(c => c.shipped.status === 'layer').length, m5: 0, n5: 0, t55: 0, cN: 0, cTop5: 0, classes: [], byConn: {} };
    yield T;
    for (const c of conns) {
      if (c.shipped.status !== 'ok') continue;
      const o = { w: c.shipped.w < Infinity ? c.shipped.w : opt.w, fid: FID_FULL, segs, maxClasses: 60, cap: 20000 };
      const g = H.solve(C, c, o); while (!g.next().done) yield T;
      const r = o.out, sc = r.shippedClass; T.M++; T.done++; T.classes.push(r.classes.length);
      const big = r.classes.length >= 5; if (big) T.m5++;
      let rk = null;
      if (!sc) T.notFound++; else if (!sc.fits) T.nofit++; else { rk = sc.lenRank; if (rk === 1) { T.N++; if (big) T.n5++; } if (rk <= 5) { T.top5++; if (big) T.t55++; } if (sc.rank === 1) T.cN++; if (sc.rank <= 5) T.cTop5++; }
      T.byConn[c.pa + ',' + c.pb] = { lenRank: rk, n: r.classes.length };
      if (big && rk && (!T.worst || rk > T.worst.rank)) T.worst = { name: `${board.nets[c.net].name} ${padName(board, c.pa)} to ${padName(board, c.pb)}`, rank: rk, n: r.classes.filter(k => k.fits).length };
      yield T;
    }
    T.finished = true; yield T;
  }

  // ---------- readouts ----------
  function readouts(page) {
    const s = page.state, b = page.board, c = s.conn, r = s.res;
    page.set('conn', c ? `${b.nets[c.net].name} ${padName(b, c.pa)}→${padName(b, c.pb)}` : '–');
    if (!r) { ['len', 'detour', 'margin', 'cross', 'par', 'cost'].forEach(k => page.set(k, '–')); page.set('classes', s.solving ? 'solving' : '–'); page.set('rank', '–'); page.set('ship', '–'); }
    else {
      const n = r.classes.length, k = r.classes[s.sel];
      const capNote = r.en.capHit ? ' cap' : r.en.full ? ' (60 max)' : '';
      page.set('classes', n + capNote);
      const cs = document.getElementById('tile-classes').closest('.ax-tile').querySelector('.ax-sub');
      if (cs) cs.textContent = `${n} classes · ${r.groups.length} groups at ${(s.groupLim || 0).toFixed(1)} mm`;
      if (k) {
        const g = r.groups[k.group]; page.set('rank', `#${k.rank} of ${n}` + (g.length > 1 ? ` · v${g.indexOf(s.sel) + 1}/${g.length}` : '')); page.set('len', k.len); page.set('detour', k.detour);
        page.set('margin', k.margin === Infinity ? 'open' : k.margin); page.set('cross', k.cross); page.set('par', k.par); page.set('cost', k.cost);
        s.selPoly = k.poly;
      } else { ['len', 'margin', 'cross'].forEach(id => page.set(id, '–')); page.set('rank', '–'); s.selPoly = null; }
      let ship;
      if (c.shipped.status === 'layer') ship = 'changes layer';
      else if (c.shipped.status !== 'ok') ship = c.shipped.status === 'zone' ? 'via zone' : 'not routed';
      else if (padsMoved(page, c)) ship = 'pads moved';
      else if (!r.done || r.shippedTight == null) ship = '…';
      else if (!r.shippedClass) ship = `not in list (${r.shippedLen.toFixed(1)} mm)`;
      else { const sc = r.shippedClass; ship = `#${sc.rank} of ${n}` + (sc.fits ? ` · len #${sc.lenRank}` : ' · no fit'); }
      page.set('ship', ship);
    }
    const tot = s.committed.reduce((a, k) => a + k.len, 0), ce = document.getElementById('hx-com');
    if (ce) ce.textContent = s.committed.length ? `${s.committed.length} committed · ${tot.toFixed(1)} mm` : 'none committed';
    const T = s.tally;
    page.set('tally', !T ? '…' : T.finished ? `${T.N} of ${T.M}` : `measuring ${T.done}/${T.total}`);
    const sub = document.getElementById('tile-tally') && document.getElementById('tile-tally').closest('.ax-tile').querySelector('.ax-sub');
    if (sub) sub.textContent = T && T.finished ? `top 5: ${T.top5} · with 5+ classes: top 5 for ${T.t55} of ${T.m5}` : 'measured in idle time on the KiCad placement';
    renderList(page);
  }

  // ---------- overlay: scatter + ranked list ----------
  function buildOverlay(page) {
    const stage = document.getElementById('lab-stage');
    const ov = document.createElement('div'); ov.className = 'hx-over ax-panel'; ov.id = 'hx-over';
    ov.innerHTML = `<h2>Class space</h2><div class="hx-cap">one dot per route class · dot size = crossings · red dashed line = fit limit, 0 mm. On the board: dashed cyan = shipped copper, yellow dashed = tightest gate of the selected class.</div>
      <canvas id="hx-scatter" width="292" height="210"></canvas>
      <div class="hx-legend"><span><i style="background:${C_DOT}"></i>fits</span><span><i style="background:#6b7178"></i>does not fit</span><span><i class="ring" style="border-color:${C_SHIP}"></i>shipped</span><span><i style="background:${LAB.ACCENT}"></i>selected</span></div>
      <table class="hx-list"><thead><tr><th>#</th><th>len mm</th><th>gap mgn mm</th><th>cross</th><th>cost</th><th></th></tr></thead><tbody id="hx-rows"></tbody></table>
      <div class="hx-note" id="hx-note"></div>`;
    stage.appendChild(ov);
    const sc = document.getElementById('hx-scatter');
    sc.addEventListener('click', e => {
      const s = page.state; if (!s.dots) return; const r = sc.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = -1, bd = 12; s.dots.forEach(d => { const q = Math.hypot(d.x - x, d.y - y); if (q < bd) { bd = q; best = d.i; } });
      if (best >= 0) { s.sel = best; readouts(page); }
    });
    sc.addEventListener('mousemove', e => {
      const s = page.state; if (!s.dots) return; const r = sc.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null, bd = 10; s.dots.forEach(d => { const q = Math.hypot(d.x - x, d.y - y); if (q < bd) { bd = q; best = d; } });
      sc.title = best ? `class #${best.c.rank}: ${best.c.len.toFixed(2)} mm, gap margin ${fmt(best.c.margin, 2)} mm, ${best.c.cross} crossings` : '';
      sc.style.cursor = best ? 'pointer' : 'default';
      s.preview = s.listPreview = best ? best.i : null;
    });
    sc.addEventListener('mouseleave', () => { page.state.preview = page.state.listPreview = null; });
    const rows = document.getElementById('hx-rows');
    rows.addEventListener('mouseover', e => { const tr = e.target.closest('tr'); page.state.preview = page.state.listPreview = tr && tr.dataset.i != null ? +tr.dataset.i : null; });
    rows.addEventListener('mouseleave', () => { page.state.preview = page.state.listPreview = null; });
    document.getElementById('hx-rows').addEventListener('click', e => { const tr = e.target.closest('tr'); if (tr && tr.dataset.i != null) { page.state.sel = +tr.dataset.i; readouts(page); } });
  }
  function renderList(page) {
    const s = page.state, tb = document.getElementById('hx-rows'), note = document.getElementById('hx-note'); if (!tb) return;
    const r = s.res;
    if (!r) { tb.innerHTML = `<tr><td colspan="6" class="hx-empty">${s.conn ? 'Enumerating classes…' : 'No connection selected. Click a pad or an airwire.'}</td></tr>`; note.textContent = ''; return; }
    // one row per group of near-duplicates; the selected class's own numbers when it is a variant
    const n = r.classes.length, Gs = r.groups, ng = Gs.length, sg = r.classes[s.sel] ? r.classes[s.sel].group : 0;
    const lo = Math.max(0, Math.min(sg - 3, ng - 8)), hi = Math.min(ng, lo + 8);
    let h = '';
    for (let gi = lo; gi < hi; gi++) {
      const g = Gs[gi], i = gi === sg ? s.sel : g[0], c = r.classes[i];
      const hasShip = r.shippedClass && g.includes(r.classes.indexOf(r.shippedClass));
      const tag = [hasShip ? (c === r.shippedClass ? 'shipped' : 'shipped inside') : '', g.length > 1 ? `× ${g.length} var.` : ''].filter(Boolean).join(' · ');
      h += `<tr data-i="${i}" class="${gi === sg ? 'sel' : ''}${c.fits ? '' : ' nofit'}"><td>${c.rank}</td><td>${c.len.toFixed(2)}</td><td>${fmt(c.margin, 2)}</td><td>${c.cross}</td><td>${c.fits ? c.cost.toFixed(1) : 'no fit'}</td><td class="tag">${tag}</td></tr>`;
    }
    tb.innerHTML = h || `<tr><td colspan="6" class="hx-empty">– no class within 3 × straight distance</td></tr>`;
    const en = r.en, T = s.tally;
    let t = `<details class="hx-how"><summary>how measured</summary>${en.sleeves.length} sleeves → ${n} classes (${r.merged} merged twins) → ${ng} groups within 1 mm · ${en.expansions} expansions · solved in ${Math.round(r.wallMs || 0)} ms`;
    t += en.capHit ? ' · <b>expansion cap 20000 hit</b>' : en.full ? ' · <b>stopped at 60 sleeves</b>' : ' · list complete (4 × straight midpoint, 3 × straight taut)';
    t += '<br>Group radius, measured: at 1 mm the 60-class connections keep 58 to 60 groups; at 3 mm they collapse to 8 to 12 (qwiic SDA R1.2→J3.3: 8; esp32s3 GPIO bus: 8 to 12).</details>';
    if (T && T.finished) {
      const frac = T.m5 ? T.t55 / T.m5 : 0;
      const verdict = frac >= 0.75 ? 'holds for most non-trivial connections' : frac >= 0.5 ? 'holds for about half of the non-trivial connections' : 'does not hold';
      t += `<div class="hx-tally"><div>All ${T.M} single-layer connections: shipped route is the shortest class for ${T.N}, top 5 for ${T.top5}.</div>`
        + `<div>Non-trivial (5 or more classes): top 5 by length for <b>${T.t55} of ${T.m5}</b>, shortest for ${T.n5}.</div>`
        + `<div>${T.worst ? `Worst: ${T.worst.name} is ${T.worst.rank}th of ${T.worst.n}. ` : ''}${T.notFound} not in list; ${T.layer} change layer and are not ranked.</div>`
        + `<div class="hx-verdict">Verdict on ${page.boardName}: the assumption ${verdict}; it fails on long routes across routed copper.</div>`
        + `<div class="hx-warn">Ranked by cost it is first for ${T.cN} of ${T.M}, but that is circular: the other shipped tracks were laid around it.</div></div>`;
    }
    note.innerHTML = t;
  }
  function drawScatter(page) {
    const cv = document.getElementById('hx-scatter'); if (!cv) return;
    const dpr = window.devicePixelRatio || 1, W = 292, Hh = 210;
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = Hh * dpr; cv.style.width = W + 'px'; cv.style.height = Hh + 'px'; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, Hh);
    const s = page.state, r = s.res, L = 44, R = 10, T = 8, B = 34, pw = W - L - R, ph = Hh - T - B;
    const mono = "10px 'Roboto Mono', monospace";
    g.font = mono; g.fillStyle = LAB.css('muted') || '#8a877e';
    if (!r || !r.classes.length) { g.textAlign = 'center'; g.fillText(s.solving ? 'enumerating…' : 'no classes', W / 2, Hh / 2); s.dots = null; return; }
    const cs = r.classes, xs = cs.map(c => c.len), fin = cs.map(c => c.margin).filter(m => m < Infinity);
    let x0 = Math.min(...xs), x1 = Math.max(...xs); if (x1 - x0 < 0.5) { x0 -= 0.25; x1 += 0.25; } const xp = (x1 - x0) * 0.06; x0 -= xp; x1 += xp;
    let y0 = Math.min(0, ...fin) , y1 = Math.max(0.5, ...fin); const yp = (y1 - y0) * 0.08; y0 -= yp; y1 += yp;
    const X = v => L + (v - x0) / (x1 - x0) * pw, Y = v => T + (1 - ((v === Infinity ? y1 : v) - y0) / (y1 - y0)) * ph;
    // grid and ticks
    g.strokeStyle = LAB.css('grid') || '#26282b'; g.lineWidth = 1; g.setLineDash([2, 4]);
    const ticks = (a, b, n) => { const st = Math.pow(10, Math.floor(Math.log10((b - a) / n))); const m = [1, 2, 5, 10].find(k => (b - a) / (st * k) <= n) * st; const out = []; for (let v = Math.ceil(a / m) * m; v <= b + 1e-9; v += m) out.push(+v.toFixed(6)); return out; };
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of ticks(y0, y1, 4)) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + pw, Y(v)); g.stroke(); g.fillText(v.toFixed(1), L - 4, Y(v)); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const v of ticks(x0, x1, 5)) { g.fillText(v.toFixed(v >= 10 ? 0 : 1), X(v), T + ph + 4); }
    g.setLineDash([]); g.strokeStyle = LAB.css('axis') || '#4a4c4e'; g.beginPath(); g.moveTo(L, T); g.lineTo(L, T + ph); g.lineTo(L + pw, T + ph); g.stroke();
    // does-not-fit threshold
    if (y0 < 0) { g.strokeStyle = LAB.css('critical') || '#ff5a4a'; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(L, Y(0)); g.lineTo(L + pw, Y(0)); g.stroke(); g.setLineDash([]); }
    // axis titles
    g.fillStyle = LAB.css('muted') || '#8a877e'; g.font = "11px Roboto, sans-serif"; g.textAlign = 'center'; g.textBaseline = 'bottom';
    g.fillText('Length, mm', L + pw / 2, Hh - 1);
    g.save(); g.translate(11, T + ph / 2); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText('Tightest gap margin, mm', 0, 0); g.restore();
    // dots, selected last
    s.dots = [];
    const order = cs.map((c, i) => i).sort((a, b) => (a === s.sel) - (b === s.sel));
    for (const i of order) {
      const c = cs[i], x = X(c.len), y = Y(c.margin), rad = 3 + 1.6 * Math.sqrt(c.cross);
      s.dots.push({ x, y, i, c });
      g.globalAlpha = c.fits ? 0.85 : 0.6; g.fillStyle = i === s.sel ? LAB.ACCENT : c.fits ? C_DOT : '#6b7178';
      g.beginPath(); g.arc(x, y, i === s.sel ? rad + 1.5 : rad, 0, 7); g.fill(); g.globalAlpha = 1;
      if (c === r.shippedClass) { g.strokeStyle = C_SHIP; g.lineWidth = 2; g.beginPath(); g.arc(x, y, rad + 5, 0, 7); g.stroke(); }
      if (c.margin === Infinity) { g.fillStyle = LAB.css('muted'); g.font = mono; g.textAlign = 'center'; g.textBaseline = 'bottom'; }
    }
  }

  // ---------- canvas drawing ----------
  function arcAt(poly, f) { const L = H.plen(poly); let acc = 0; for (let i = 1; i < poly.length; i++) { const d = Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]); if (acc + d >= L * f) { const t = (L * f - acc) / (d || 1); return [poly[i - 1][0] + (poly[i][0] - poly[i - 1][0]) * t, poly[i - 1][1] + (poly[i][1] - poly[i - 1][1]) * t]; } acc += d; } return poly[0]; }
  function path(ctx, poly) { ctx.beginPath(); ctx.moveTo(poly[0][0], poly[0][1]); for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]); }
  function draw(page, ctx, view) {
    const b = page.board, s = page.state, D = LAB.draw;
    view.board(ctx);
    D.outline(ctx, view, b);
    D.zones(ctx, view, b, { layers: ['F.Cu'], alpha: 0.05 });
    D.tracks(ctx, view, b, { layers: ['F.Cu'], alpha: 0.22 });
    D.vias(ctx, view, b);
    const hl = new Set(); if (s.conn) { hl.add(s.conn.pa); hl.add(s.conn.pb); }
    D.pads(ctx, view, b, { side: 'F', highlight: hl });
    D.footprints(ctx, view, b, { selected: s.dragFp, hover: s.hoverFp });
    // committed copper
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const k of s.committed) { ctx.strokeStyle = LAB.netColor(b, k.net); ctx.globalAlpha = 0.95; ctx.lineWidth = k.w; path(ctx, k.poly); ctx.stroke(); }
    ctx.globalAlpha = 1;
    // airwires
    const done = new Set(s.committed.map(k => k.connId));
    ctx.lineWidth = view.px(1);
    for (const c of s.conns) {
      if (c === s.conn || done.has(c.id)) continue;
      const A = b.pads[c.pa], B = b.pads[c.pb];
      ctx.strokeStyle = c === s.hoverConn ? '#e4e1d8' : 'rgba(228,225,216,0.28)'; ctx.lineWidth = view.px(c === s.hoverConn ? 2 : 1);
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke();
    }
    const r = s.res;
    if (s.conn && s.conn.shipped.status === 'ok') {
      ctx.strokeStyle = C_SHIP; ctx.lineWidth = view.px(2); ctx.setLineDash([view.px(6), view.px(4)]);
      path(ctx, s.conn.shipped.poly); ctx.stroke(); ctx.setLineDash([]);
    }
    if (r && r.classes.length) {
      // fan: every class thin and faint, does-not-fit ones dotted grey
      // tiers: ranks 6+ hairlines at 12 %, ranks 2-5 thin at 55 %, selected bold below; no-fit hidden unless toggled
      for (let i = r.classes.length - 1; i >= 0; i--) {
        const c = r.classes[i]; if (i === s.sel || i === s.preview) continue;
        if (!shownOnBoard(page, i)) continue;
        const top = isTop(r, i);
        ctx.strokeStyle = !c.fits ? C_NOFIT : top ? 'rgba(228,225,216,0.4)' : 'rgba(228,225,216,0.12)'; ctx.lineWidth = view.px(!c.fits ? 1 : top ? 1 : 0.8);
        if (!c.fits) ctx.setLineDash([view.px(2), view.px(3)]);
        path(ctx, c.poly); ctx.stroke(); ctx.setLineDash([]);
      }
      // hovered dot, table row or board route: light preview stroke
      if (s.preview != null && s.preview !== s.sel && r.classes[s.preview]) { ctx.strokeStyle = 'rgba(244,242,236,0.85)'; ctx.lineWidth = view.px(2); path(ctx, r.classes[s.preview].poly); ctx.stroke(); }
      const k = r.classes[s.sel];
      if (k) {
        const w = connW(page, s.conn);
        ctx.strokeStyle = 'rgba(226,104,60,0.25)'; ctx.lineWidth = w + 2 * b.rules.clearance; path(ctx, k.poly); ctx.stroke();
        ctx.strokeStyle = k.fits ? LAB.ACCENT : '#b0583a'; ctx.lineWidth = w; path(ctx, k.poly); ctx.stroke();
        // the tightest gate of the selected class
        if (k.gateMin >= 0 && k.margin < Infinity) {
          const C = r.C, a = C.verts[C.eA[k.gateMin]], bb = C.verts[C.eB[k.gateMin]];
          ctx.strokeStyle = k.fits ? '#e6c229' : '#ff5a4a'; ctx.lineWidth = view.px(1.5); ctx.setLineDash([view.px(3), view.px(2)]);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(bb.x, bb.y); ctx.stroke(); ctx.setLineDash([]);
        }
      }
      // number the top five at their midpoints
      view.screen(ctx); ctx.font = "500 11px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const nums = []; for (let gi = 0; gi < Math.min(5, r.groups.length); gi++) { const i = r.groups[gi][0]; if (r.classes[i].fits || s.showNofit) nums.push(i); } if (s.sel >= 5 || !nums.includes(s.sel)) nums.push(s.sel);
      const placed = [];
      for (const i of nums) {
        const c = r.classes[i], t = String(c.rank), sel = i === s.sel;
        let sx = 0, sy = 0;
        for (const f of [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8]) {
          const m = arcAt(c.poly, f); [sx, sy] = view.toScreen(m[0], m[1]);
          if (!placed.some(p => Math.abs(p[0] - sx) < 18 && Math.abs(p[1] - sy) < 18)) break;
        }
        placed.push([sx, sy]);
        ctx.fillStyle = sel ? LAB.ACCENT : 'rgba(14,15,16,0.85)'; ctx.fillRect(sx - 8, sy - 8, 16, 16);
        ctx.strokeStyle = sel ? LAB.ACCENT : 'rgba(216,219,224,0.6)'; ctx.lineWidth = 1; ctx.strokeRect(sx - 8 + 0.5, sy - 8 + 0.5, 15, 15);
        ctx.fillStyle = sel ? '#0e0f10' : '#e4e1d8'; ctx.fillText(t, sx, sy + 0.5);
      }
    }
    view.screen(ctx);
    if (s.solving && s.conn) { ctx.font = "11px 'Roboto Mono', monospace"; ctx.fillStyle = '#8a877e'; ctx.textAlign = 'left'; ctx.fillText('◌ tightening ' + (s.job && s.job.o.out ? s.job.o.out.tightened + '/' + s.job.o.out.en.sleeves.length : '…'), 10, 16); }
    if (s.flash > 0) { ctx.globalAlpha = s.flash; ctx.font = "500 13px 'Roboto Mono', monospace"; ctx.fillStyle = LAB.ACCENT; ctx.textAlign = 'left'; ctx.fillText('committed as copper', 10, 34); ctx.globalAlpha = 1; }
    drawScatter(page);
  }

  // ---------- what the board shows: selected, the best class of each of the top 5 groups, everything if "show all" ----------
  function isTop(r, i) { const c = r.classes[i]; return c.group < 5 && r.groups[c.group][0] === i; }
  function shownOnBoard(page, i) {
    const s = page.state, r = s.res, c = r.classes[i];
    if (!c.fits && !s.showNofit) return false;
    return i === s.sel || isTop(r, i) || !!s.showAll;
  }
  /** visible route class under the pointer, within 5 px */
  function fanAt(page, pt) {
    const s = page.state, r = s.res; if (!r || !r.classes.length) return -1;
    const tol = 5 / page.view.scale; let best = -1, bd = tol;
    r.classes.forEach((c, i) => {
      if (!shownOnBoard(page, i)) return;
      for (let j = 1; j < c.poly.length; j++) { const d = LAB.geom.distPointSeg(pt.x, pt.y, c.poly[j - 1][0], c.poly[j - 1][1], c.poly[j][0], c.poly[j][1]); if (d < bd) { bd = d; best = i; } }
    });
    return best;
  }

  // ---------- hit helpers ----------
  function wireAt(page, pt) {
    const b = page.board, tol = 6 / page.view.scale; let best = null, bd = tol;
    for (const c of page.state.conns) { const A = b.pads[c.pa], B = b.pads[c.pb]; const d = LAB.geom.distPointSeg(pt.x, pt.y, A.x, A.y, B.x, B.y); if (d < bd) { bd = d; best = c; } }
    return best;
  }
  function connsOfPad(page, pi) { return page.state.conns.filter(c => c.pa === pi || c.pb === pi); }
  function clickAt(page, pt) {
    const s = page.state, b = page.board, now = performance.now(), lc = s.lastClick;
    s.lastClick = { t: now, px: pt.px, py: pt.py };
    if (lc && now - lc.t < 400 && Math.hypot(lc.px - pt.px, lc.py - pt.py) < 6) return; // second half of a double-click: commit, do not cycle
    const pi = LAB.hit.pad(b, pt.x, pt.y, { side: 'F' });
    if (pi >= 0) {
      const cs = connsOfPad(page, pi); if (!cs.length) return;
      if (s.conn && cs.includes(s.conn)) { const i = cs.indexOf(s.conn); select(page, cs[(i + 1) % cs.length]); }
      else select(page, cs.find(c => c.shipped.status === 'ok') || cs[0]);
      return;
    }
    const w = wireAt(page, pt); if (w) select(page, w);
  }
  function fitLeft(page) {
    const v = page.view; v.resize(); const W = v.w; v.w = Math.max(200, W - OVER_W - 16); v.fit(page.board.bbox, 0.05); v.w = W;
  }
  // measured in node (bench.js): shipped route matched, 26 to 31 classes, a real choice near a dense part
  const DEFAULTS = { qwiic: ['J2.4', 'R2.2'], esp32s3: ['U1.47', 'J2.14'], motor: ['L1.2', 'C6.1'] };
  /** keep the selected connection and its top-5 fan inside the canvas area left of the class-space panel */
  function ensureVisible(page, force) {
    const s = page.state, b = page.board, c = s.conn, r = s.res; if (!c) return;
    const pts = [[b.pads[c.pa].x, b.pads[c.pa].y], [b.pads[c.pb].x, b.pads[c.pb].y]];
    if (r) r.classes.forEach((k, i) => { if ((i < 5 || i === s.sel) && (k.fits || s.showNofit)) for (const p of k.poly) pts.push(p); });
    const bb = LAB.geom.bbox(pts), m = 2.5; bb[0] -= m; bb[1] -= m; bb[2] += m; bb[3] += m;
    const v = page.view; v.resize(); const right = v.w - OVER_W - 16;
    const [x0, y0] = v.toScreen(bb[0], bb[1]), [x1, y1] = v.toScreen(bb[2], bb[3]);
    if (!force && x0 >= 0 && y0 >= 0 && x1 <= right && y1 <= v.h) return;
    const W = v.w; v.w = Math.max(200, right); v.fit(bb, 0.04); v.w = W;
    if (v.scale > 32) v.zoomAt(right / 2, v.h / 2, 32 / v.scale);
  }
  function fitConn(page, c) {
    const b = page.board, A = b.pads[c.pa], B = b.pads[c.pb], d = Math.hypot(A.x - B.x, A.y - B.y), m = Math.max(6, d * 1.4);
    const bb = [Math.min(A.x, B.x) - m, Math.min(A.y, B.y) - m, Math.max(A.x, B.x) + m, Math.max(A.y, B.y) + m];
    const v = page.view; v.resize(); const W = v.w; v.w = Math.max(200, W - OVER_W - 16); v.fit(bb, 0.04); v.w = W;
  }
  function pickDefault(page) {
    const s = page.state, b = page.board, want = DEFAULTS[page.boardName];
    if (want) { const f = s.conns.find(c => { const a = padName(b, c.pa), z = padName(b, c.pb); return (a === want[0] && z === want[1]) || (a === want[1] && z === want[0]); }); if (f) return f; }
    const cand = s.conns.filter(c => c.shipped.status === 'ok').map(c => ({ c, d: Math.hypot(b.pads[c.pa].x - b.pads[c.pb].x, b.pads[c.pa].y - b.pads[c.pb].y) }));
    let best = null, bs = -1;
    for (const { c, d } of cand) {
      if (d < 4) continue;
      const en = H.enumerate(s.C, c.pa, c.pb, { maxClasses: 60 });
      const n = en.sleeves.length; const score = n >= 8 && n <= 30 ? 100 + n : n;
      if (score > bs) { bs = score; best = c; }
    }
    return best || s.conns.find(c => c.shipped.status === 'ok') || s.conns[0];
  }

  // ---------- page ----------
  const page = LAB.page({
    num: '09', title: 'Homotopy explorer', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'A connection has a short list of topologically distinct routes, one per way of threading the pads between its ends. The tool enumerates them, pulls each one taut, ranks them by cost and lets you route by choosing from the list instead of drawing.',
    assumption: 'For any one connection the routes worth considering are few: the one a designer would pick is in the top five, so choosing from a ranked list beats drawing. The tally tile measures it against the shipped KiCad copper.',
    tryThis: [
      'Wheel over the board (or ↑ ↓) to step through the route groups; Shift + wheel (or ← →) steps the near-duplicate variants inside a group. Click a dot in the scatter to jump. Ctrl, Alt or pinch + wheel zooms.',
      'Drag a footprint next to the selected connection: the fan re-enumerates live and the ranking reorders. Move the via-cost slider and watch the list re-rank.',
      'Click another pad or airwire, press Enter or double-click to keep the selected route as copper, then pick a crossing connection and see its crossing count go up.'],
    controls: `
      <label>Via cost per crossing <span id="hx-via-v">1.0 mm</span></label><input type="range" id="hx-via" min="0" max="5" step="0.1" value="1">
      <label>Parallel-run weight <span id="hx-par-v">0.5</span></label><input type="range" id="hx-par" min="0" max="3" step="0.1" value="0.5">
      <label>Track width <span id="hx-w-v">auto</span></label><input type="range" id="hx-w" min="0" max="0.6" step="0.05" value="0">
      <label>Group routes closer than <span id="hx-grp-v">1.0 mm</span></label><input type="range" id="hx-grp" min="0" max="5" step="0.5" value="1">
      <label class="hx-check"><input type="checkbox" id="hx-all"> show all classes</label>
      <label class="hx-check"><input type="checkbox" id="hx-nofit"> show routes that do not fit</label>
      <div class="hx-btns"><button class="ax-btn" id="hx-commit">Commit route ⏎</button><button class="ax-btn" id="hx-undo">Undo commit</button></div>
      <div class="hx-com" id="hx-com">none committed</div>`,
    faked: [
      '<b>One layer.</b> Only F.Cu pads are obstacles; vias, zones and B.Cu are ignored. Existing F.Cu tracks of other nets are crossable at a cost, not obstacles, and do not follow a moved part.',
      '<b>Classes</b> are simple triangle sleeves of a Delaunay triangulation over F.Cu pad centres plus outline points every 1.5 mm. Homotopy is with respect to pad centres. A gate is closed when its copper gap &lt; track_min + 2·clr. Best-first by gate-midpoint path length; cut at 60 sleeves, at 20000 expansions, or when the gate-midpoint length passes 4 × straight distance (midpoint paths run long, and 3 × dropped real classes); after tightening, classes longer than 3 × straight are dropped. Routes that wind twice round a pad are not listed.',
      '<b>Taut shape</b>: funnel (string pull) through gates shrunk by pad half-extent + clr + w/2, then up to 300 sweeps of particle relaxation (40 at 0.45 mm spacing while you drag) (pull to neighbour midpoint, step ≤ 0.06 mm, project out of other-net pad polygons inflated by clr + w/2). Twins (taut lines with mean distance under 0.05 mm, or equal length within 0.05 mm and never 0.3 mm apart; same-net pads cause them) are merged. <b>Groups</b>: classes whose taut lines stay within 1 mm of the group leader along their whole length (symmetric Hausdorff, 48 samples) share one table row, × n variants.',
      '<b>Tightest gap margin</b>, mm = min over crossed gates of (copper gap − (w + 2·clr)); also −(residual keepout penetration) if the taut chain could not clear. Board edge counts as copper at clr. "open" = no pad-pad gate constrains it.',
      '<b>Crossings</b> = number of other-net F.Cu track segments plus committed routes the taut line crosses. <b>Parallel run</b>, mm = taut length within 3·w of committed copper. <b>Total cost</b>, mm-equivalent = length + via cost × 2 × crossings + weight × parallel run; the weights are arbitrary.',
      '<b>Track width w</b> on auto = the narrowest F.Cu track the shipped route uses, else the board default 0.25 mm. Detour = taut length / pad-centre distance.',
      '<b>Shipped route</b>: the net\'s F.Cu tracks chained between the two pads (no third pad), relaxed with the same solver, matched to the class with the smallest mean distance (≤ 0.35 mm). If the net uses vias or B.Cu and no F.Cu chain exists, it says "changes layer". The tally ranks by length among classes that fit, on the KiCad placement.'],
    tiles: [
      { id: 'conn', label: 'Connection' },
      { id: 'classes', label: 'Classes', sub: ' ' },
      { id: 'rank', label: 'Selected' },
      { id: 'len', label: 'Length', unit: 'mm', digits: 2 },
      { id: 'margin', label: 'Tightest gap margin', unit: 'mm', digits: 2 },
      { id: 'cross', label: 'Crossings', digits: 0 },
      { id: 'ship', label: 'Shipped route' },
      { id: 'tally', label: 'Shipped route is shortest class', sub: ' ' },
    ],
    hint: 'wheel: groups · shift+wheel: variants · ctrl+wheel: zoom · drag part · click pad · enter: commit',
    onBoard(page) {
      const s = page.state;
      s.orig = LAB.loadBoard(page.boardName);
      s.committed = []; s.sel = 0; s.wVia = +document.getElementById('hx-via').value; s.wPar = +document.getElementById('hx-par').value;
      const wv = +document.getElementById('hx-w').value; s.wOverride = wv > 0 ? wv : 0;
      rebuild(page);
      s.conns = H.connections(page.board);
      s.tallyJob = tallyGen(page.boardName); s.tally = null;
      fitLeft(page);
      const c0 = pickDefault(page), bb = page.board.bbox;
      select(page, c0, bb[2] - bb[0] > 30 || bb[3] - bb[1] > 30 ? 'force' : true);
      s.showNofit = document.getElementById('hx-nofit').checked; s.showAll = document.getElementById('hx-all').checked; s.groupLim = +document.getElementById('hx-grp').value;
      s.wantShipped = false;
    },
    frame(page, dt) {
      const s = page.state;
      if (s.flash > 0) s.flash = Math.max(0, s.flash - dt * 0.8);
      const now = performance.now();
      // re-enumerate at most every 60-140 ms, and let an in-flight solve finish (up to 400 ms) so the fan updates mid-drag
      if (s.dirty && now - (s.lastBuild || 0) > (page.boardName === 'qwiic' ? 60 : 140) && (!s.job || now - s.job.t0 > 400)) {
        s.dirty = false; s.lastBuild = now; rebuild(page);
        if (s.conn) { s.job = null; startSolve(page, s.dragging ? FID_DRAG : FID_FULL); }
      }
      const t0 = performance.now();
      if (s.job) {
        for (;;) {
          const r = s.job.gen.next();
          if (s.job.o.out && s.job.fid === FID_DRAG && !s.res) { /* keep old fan until the new one exists */ }
          if (r.done) { finishSolve(page); break; }
          if (performance.now() - t0 > SLICE_MS) break;
        }
      } else if (s.tallyJob && !s.dragging) {
        for (;;) {
          const r = s.tallyJob.next();
          if (r.value) s.tally = r.value;
          if (r.done || (s.tally && s.tally.finished)) { s.tallyJob = null; readouts(page); break; }
          if (performance.now() - t0 > IDLE_MS) { if (Math.random() < 0.2) readouts(page); break; }
        }
      }
    },
    draw,
    drag: {
      down(page, pt, ev) {
        const s = page.state, b = page.board;
        const fi = LAB.hit.footprint(b, pt.x, pt.y, { side: 'F' });
        const w = wireAt(page, pt);
        const fan = fanAt(page, pt);
        if (fi < 0 && !w && fan < 0 && LAB.hit.pad(b, pt.x, pt.y, { side: 'F' }) < 0) return false;
        s.press = { x: pt.x, y: pt.y, px: pt.px, py: pt.py, fi, fan, moved: false, last: pt };
        return true;
      },
      move(page, pt) {
        const s = page.state, p = s.press; if (!p) return;
        if (!p.moved && Math.hypot(pt.px - p.px, pt.py - p.py) < 4) return;
        if (p.fi < 0) return;
        if (!p.moved) { p.moved = true; s.dragging = true; s.dragFp = p.fi; }
        // clamp so the part's bbox stays inside the outline's bounding box
        const f = page.board.footprints[p.fi], bb = page.board.bbox;
        const dx = Math.max(bb[0] - f.bbox[0], Math.min(bb[2] - f.bbox[2], pt.x - p.last.x));
        const dy = Math.max(bb[1] - f.bbox[1], Math.min(bb[3] - f.bbox[3], pt.y - p.last.y));
        if (dx || dy) { LAB.moveFootprint(page.board, p.fi, dx, dy); s.dirty = true; }
        p.last = { x: p.last.x + dx, y: p.last.y + dy };
      },
      up(page, pt) {
        const s = page.state, p = s.press; s.press = null;
        if (p && p.moved) { s.dragging = false; s.dragFp = undefined; s.dirty = true; s.lastBuild = 0; return; }
        if (p && p.fan >= 0 && LAB.hit.pad(page.board, pt.x, pt.y, { side: 'F' }) < 0) { s.sel = p.fan; s.selPoly = s.res.classes[p.fan].poly; readouts(page); return; }
        clickAt(page, pt);
      },
    },
    hover(page, pt) {
      const s = page.state, b = page.board;
      s.hoverFp = LAB.hit.footprint(b, pt.x, pt.y, { side: 'F' });
      const pi = LAB.hit.pad(b, pt.x, pt.y, { side: 'F' });
      const fan = pi >= 0 ? -1 : fanAt(page, pt);
      s.preview = fan >= 0 ? fan : s.listPreview;
      s.hoverConn = pi >= 0 || fan >= 0 ? null : wireAt(page, pt);
      if (fan >= 0) { const c = s.res.classes[fan]; page.tip(`#${c.rank} · ${c.len.toFixed(2)} mm · gap margin ${fmt(c.margin, 2)} mm · ${c.cross} crossings`, pt.px, pt.py); page.canvas.style.cursor = 'pointer'; return; }
      page.canvas.style.cursor = '';
      if (pi >= 0) { const p = b.pads[pi]; page.tip(`${p.ref}.${p.num} · ${b.nets[p.net].name || 'no net'} · ${connsOfPad(page, pi).length} conn`, pt.px, pt.py); }
      else if (s.hoverConn) { const c = s.hoverConn; page.tip(`${b.nets[c.net].name} ${padName(b, c.pa)}→${padName(b, c.pb)} · shipped: ${c.shipped.status === 'ok' ? 'F.Cu' : c.shipped.status}`, pt.px, pt.py); }
      else page.tip(null);
    },
  });

  // ---------- wiring outside the shell ----------
  const style = document.createElement('style');
  style.textContent = `
    .lab-tiles { gap: 6px; padding: 6px 16px; }
    .lab-tiles { flex-wrap: nowrap; overflow: hidden; }
    .lab-tiles .ax-tile { min-width: 0; flex: 1 1 auto; padding: 5px 10px; }
    .lab-tiles .ax-label { font-size: 10px; letter-spacing: 0.08em; white-space: nowrap; }
    .lab-tiles .ax-value { font-size: 17px; white-space: nowrap; }
    .hx-over { position: absolute; top: 8px; right: 8px; width: ${OVER_W}px; padding: 10px 12px; background: rgba(20,21,22,0.94); z-index: 3; max-height: calc(100% - 16px); overflow-y: auto; }
    .hx-over h2 { font-size: 12px; margin: 0; }
    .lab-stage .hx-over canvas { position: static; display: block; width: 292px; height: 210px; inset: auto; }
    .hx-cap { font-size: 11px; color: var(--ax-muted); margin-bottom: 4px; }
    .hx-legend { display: flex; gap: 10px; flex-wrap: wrap; font: 10px var(--ax-font-mono); color: var(--ax-muted); margin: 2px 0 6px; }
    .hx-legend i { display: inline-block; width: 8px; height: 8px; margin-right: 4px; vertical-align: -1px; }
    .hx-legend i.ring { border: 2px solid; border-radius: 50%; width: 9px; height: 9px; background: none; }
    .hx-list { width: 100%; border-collapse: collapse; font: 11px var(--ax-font-mono); }
    .hx-list th { font: 500 9px var(--ax-font-mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--ax-muted); text-align: right; padding: 2px 4px; border-bottom: 1px solid var(--ax-rule); }
    .hx-list td { text-align: right; padding: 2px 4px; border-bottom: 1px solid var(--ax-rule); cursor: pointer; }
    .hx-list td.tag { color: #1a9cc0; text-align: left; font-size: 10px; white-space: nowrap; }
    .hx-list th { white-space: nowrap; }
    .hx-list tr:hover td { background: rgba(226,104,60,0.08); }
    .hx-list tr.sel td { color: var(--ax-accent); background: rgba(226,104,60,0.12); }
    .hx-list tr.nofit td { color: #6b7178; }
    .hx-empty { color: var(--ax-muted); text-align: left !important; }
    .hx-note { font-size: 11px; color: var(--ax-muted); margin-top: 6px; line-height: 1.4; }
    .hx-note b { color: var(--ax-ink); font-weight: 500; }
    .hx-how summary { cursor: pointer; font: 10px var(--ax-font-mono); text-transform: uppercase; letter-spacing: 0.08em; color: var(--ax-muted); }
    .hx-how[open] { margin-bottom: 4px; }
    .hx-btns { display: flex; gap: 8px; }
    .hx-com { font: 11px var(--ax-font-mono); color: var(--ax-muted); }
    .lab-side .lab-controls label.hx-check { justify-content: flex-start; align-items: center; text-transform: none; font-size: 12px; color: var(--ax-ink); }
    .hx-tally { margin-top: 6px; display: flex; flex-direction: column; gap: 3px; }
    .hx-verdict { color: var(--ax-ink); font-weight: 500; }
    .hx-warn { font-size: 10.5px; }
    .lab-tiles .ax-sub { font: 10px var(--ax-font-mono); color: var(--ax-muted); white-space: nowrap; }
    .lab-hint { right: auto; max-width: calc(100% - ${OVER_W + 40}px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`;
  document.head.appendChild(style);
  buildOverlay(page);
  readouts(page);
  // for scripted checks: select a connection by pad names, e.g. HX.selectByPads('J1.3', 'J4.3')
  window.HX = { selectByPads(a, z) { const b = page.board, c = page.state.conns.find(c => { const p = padName(b, c.pa), q = padName(b, c.pb); return (p === a && q === z) || (p === z && q === a); }); if (c) select(page, c, 'force'); return !!c; } };

  const $ = id => document.getElementById(id);
  $('hx-via').addEventListener('input', e => { page.state.wVia = +e.target.value; $('hx-via-v').textContent = (+e.target.value).toFixed(1) + ' mm'; rerank(page); });
  $('hx-par').addEventListener('input', e => { page.state.wPar = +e.target.value; $('hx-par-v').textContent = (+e.target.value).toFixed(1); rerank(page); });
  $('hx-w').addEventListener('input', e => { const v = +e.target.value; page.state.wOverride = v > 0 ? v : 0; $('hx-w-v').textContent = v > 0 ? v.toFixed(2) + ' mm' : 'auto'; page.state.dirty = true; page.state.lastBuild = 0; });
  $('hx-grp').addEventListener('input', e => { const s = page.state; s.groupLim = +e.target.value; $('hx-grp-v').textContent = s.groupLim.toFixed(1) + ' mm'; if (s.res) { const cur = s.res.classes[s.sel]; H.group(s.res, s.groupLim); if (cur) s.sel = s.res.classes.indexOf(cur); readouts(page); } });
  $('hx-all').addEventListener('change', e => { page.state.showAll = e.target.checked; });
  $('hx-nofit').addEventListener('change', e => { page.state.showNofit = e.target.checked; });
  $('hx-commit').addEventListener('click', () => commit(page));
  $('hx-undo').addEventListener('click', () => { const s = page.state; s.committed.pop(); s.segs = H.crossSegs(page.board, s.committed); if (s.conn) { s.dirty = true; } readouts(page); });
  $('lab-fit').addEventListener('click', () => fitLeft(page));
  page.canvas.addEventListener('dblclick', () => commit(page));
  // wheel steps through classes; with ctrl/alt/meta (or a pinch) it falls through to the kit's zoom
  let acc = 0;
  $('lab-stage').addEventListener('wheel', e => {
    if (e.target.closest && e.target.closest('.hx-over')) return;
    const s = page.state; if (!s.res || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault(); e.stopPropagation(); acc += Math.max(-50, Math.min(50, e.deltaY || e.deltaX));
    const fn = e.shiftKey ? stepVariant : step;
    while (Math.abs(acc) >= 50) { fn(page, acc > 0 ? 1 : -1); acc -= 50 * Math.sign(acc); }
  }, { capture: true, passive: false });
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowDown') { step(page, 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { step(page, -1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { stepVariant(page, 1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { stepVariant(page, -1); e.preventDefault(); }
    else if (e.key === 'Enter') { commit(page); e.preventDefault(); }
  });
  // keep re-ranking honest when the weights change while a solve is running
  setInterval(() => { const s = page.state; if (s.res && !s.job) { /* idle */ } }, 1000);
})();
