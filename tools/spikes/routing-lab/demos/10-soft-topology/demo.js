// 10 soft-topology: page wiring. The solver, the checker and the batch runner live in solver.js (global SOFT).
(function () {
  'use strict';
  const FRONT = [224, 58, 47], BACK = [47, 98, 232];           // front red, back blue (alex-style s2, s1; KiCad's habit)
  const LUT = []; for (let i = 0; i <= 16; i++) { const t = i / 16; LUT.push(`rgb(${Math.round(FRONT[0] + (BACK[0] - FRONT[0]) * t)},${Math.round(FRONT[1] + (BACK[1] - FRONT[1]) * t)},${Math.round(FRONT[2] + (BACK[2] - FRONT[2]) * t)})`); }
  const P0 = SOFT.DEFAULTS;
  const scores = {};      // per board: {alone: [results], hand: [results], edited: bool, nextSeed, cal}
  let S = null;           // per-load state
  let domReady = false, hoverX = null;
  const $ = id => document.getElementById(id);
  const fmt = (v, d) => v == null || !isFinite(v) ? '–' : v.toFixed(d);

  // lower fidelity on the bigger boards before the frame rate drops
  const xyFirst = () => !!($('soft-xy') && $('soft-xy').checked);
  function optsFor(name) { return Object.assign(name === 'qwiic' ? {} : { ds: 0.5 }, xyFirst() ? { zGate: 0.3 } : {}); }
  // which part a point belongs to: the footprint whose body box is nearest (smallest box wins a tie)
  function partAt(board, x, y) {
    let best = '?', bd = Infinity, ba = Infinity;
    for (const f of board.footprints) { const b = f.bbox, d = Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3])), a = (b[2] - b[0]) * (b[3] - b[1]); if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && a < ba)) { bd = d; ba = a; best = f.ref; } }
    return best;
  }
  function byPart(board, marks) { const t = {}; for (const q of marks) { const r = partAt(board, q[0], q[1]); t[r] = (t[r] || 0) + 1; } return Object.entries(t).sort((a, b) => b[1] - a[1]); }

  function freshModel(page) {
    S.m = SOFT.build(page.board, optsFor(page.boardName)); S.cross0 = SOFT.crossings(S.m).same;
    S.h = 0; S.T = 0; S.running = false; S.runStep = 0; S.simT = 0; S.runNudges = 0; S.shake = 0; S.frozen = false;
    S.trace = []; S.lastCross = -1; S.lastChangeH = null; S.meas = null; S.finished = null; S.sinceMeas = 99; S.idle = 0; S.dirty = true;
    setSliders();
  }
  function setSliders() {
    if (!domReady) return;
    $('soft-h').value = S.h; $('soft-hv').textContent = S.h.toFixed(2);
    $('soft-t').value = S.T; $('soft-tv').textContent = S.T.toFixed(3) + ' mm²/s';
  }
  function sc(page) {
    const n = page.boardName + (xyFirst() ? ' + xy first' : '');
    if (!scores[n]) scores[n] = { alone: [], hand: [], edited: false, nextSeed: 1, cal: SOFT.check(SOFT.shippedGeom(window.LAB_BOARDS[page.boardName]), window.LAB_BOARDS[page.boardName], { edgeClr: P0.edgeClr }) };
    return scores[n];
  }

  // ---------- DOM the kit shell does not have: strip chart and scoreboard under the canvas ----------
  function ensureDom(page) {
    if (domReady) return; domReady = true;
    const main = document.querySelector('.lab-main'), bottom = document.createElement('div');
    bottom.id = 'soft-bottom';
    bottom.innerHTML = `
      <section class="ax-panel" id="soft-chart-panel"><div class="soft-head"><h2>Crossings and violations, this run</h2>
        <div class="ax-legend"><span style="--c:var(--ax-s1)">Same-layer crossings</span><span style="--c:var(--ax-s2)">Clearance violations</span></div></div>
        <div id="soft-chart-wrap"><canvas id="soft-chart"></canvas><div class="lab-tip" id="soft-chart-tip"></div></div>
</section>
      <section class="ax-panel" id="soft-score-panel"><div class="soft-head"><h2>Scoreboard</h2><span class="soft-cap" id="soft-score-cap"></span></div>
        <table class="soft-table"><thead><tr><th rowspan="2">Runs</th><th rowspan="2">Count</th><th rowspan="2">Legal</th><th colspan="2">Median, legal runs</th><th colspan="3">Median, all runs</th></tr>
          <tr><th>mm</th><th>vias</th><th>mm</th><th>vias</th><th title="clearance violations">viol.</th></tr></thead><tbody id="soft-score-body"></tbody></table></section>`;
    main.appendChild(bottom);
    const side = document.querySelector('.lab-side'), ctl = $('lab-controls').closest('section'), wp = document.createElement('section');
    const tools = document.createElement('div'); tools.id = 'soft-tools'; tools.className = 'soft-btns';
    tools.innerHTML = '<button class="ax-btn primary" id="soft-anneal" data-fx="sparks">Anneal</button><button class="ax-btn" id="soft-shake">Shake</button><button class="ax-btn" id="soft-batch">Run 20 seeds</button>';
    $('lab-stage').appendChild(tools);
    wp.className = 'ax-panel'; wp.innerHTML = '<h2>Energy weights and schedule</h2><div class="soft-weights" id="soft-weights"></div>';
    side.insertBefore(wp, side.lastElementChild);
    const vp = document.createElement('section'); vp.className = 'ax-panel'; vp.id = 'soft-say';
    vp.innerHTML = '<h2>What the runs say</h2><p class="soft-verdict" id="soft-verdict"></p><p class="soft-find" id="soft-find-a">Topology: no run yet.</p><p class="soft-find" id="soft-find-b">Violations by part: none yet.</p>';
    side.insertBefore(vp, ctl);
    $('soft-anneal').addEventListener('click', () => startAnneal(page));
    $('soft-shake').addEventListener('click', () => { S.shake = 1; S.frozen = false; S.idle = 0; S.m.zLock = false; });
    $('soft-batch').addEventListener('click', () => startBatch(page));
    $('soft-xy').addEventListener('change', () => { if (S.batch) { $('soft-xy').checked = !$('soft-xy').checked; return; } S.running = false; busy('soft-anneal', false); freshModel(page); renderScore(page); drawChart(); });
    $('soft-zoom').addEventListener('click', () => {
      const parts = S.meas ? byPart(page.board, S.meas.list.map(f => [f.x, f.y])) : []; if (!parts.length) return;
      const f = page.board.footprints[page.board.fpByRef[parts[0][0]]]; if (!f) return;
      page.view.fit([f.bbox[0] - 1.5, f.bbox[1] - 1.5, f.bbox[2] + 1.5, f.bbox[3] + 1.5]);
    });
    $('soft-h').addEventListener('input', e => { S.running = false; busy('soft-anneal', false); S.h = +e.target.value; S.frozen = false; S.idle = 0; S.m.zLock = false; setSliders(); });
    $('soft-t').addEventListener('input', e => { S.running = false; busy('soft-anneal', false); S.T = +e.target.value; S.frozen = false; S.idle = 0; S.m.zLock = false; setSliders(); });
    const cv = $('soft-chart');
    cv.addEventListener('pointermove', e => { const r = cv.getBoundingClientRect(); hoverX = e.clientX - r.left; drawChart(); });
    cv.addEventListener('pointerleave', () => { hoverX = null; $('soft-chart-tip').style.display = 'none'; drawChart(); });
    $('soft-weights').innerHTML = weightsHtml();
    setTimeout(() => page.fit(), 0);
  }
  function busy(id, on, label) { const b = $(id); if (!b) return; if (window.axBusy) window.axBusy(b, on, label); else b.disabled = on; }
  function weightsHtml() {
    const P = P0, row = (k, v, u) => `<span>${k}</span><b>${v}</b><i>${u}</i>`;
    return row('k_len', P.k_len, '1/s') + row('k_bend', P.k_bend, '1/s') + row('k_pad', P.k_pad, '1/(mm s)') + row('k_net', P.k_net, '1/(mm s)') +
      row('k_edge', P.k_edge, '1/(mm s)') + row('k_via', P.k_via, '1/s') + row('k_bin', P.k_bin, '1/s') + row('blur(0)', P.blur0, 'mm') +
      row('T start', P.T0, 'mm²/s') + row('z noise', P.zNoise, '× xy') + row('dt', (P.dt * 1000).toFixed(2), 'ms') + row('spacing', P.ds, 'mm') + row('margin', P.margin, 'mm') +
      row('run', P.duration, 's') + row('h = 1 at', (P.rampEnd * P.duration).toFixed(1), 's') + row('T = 0 at', (P.coolEnd * P.duration).toFixed(1), 's');
  }

  // ---------- runs ----------
  function startAnneal(page) {
    if (S.batch) return;
    const s = sc(page); freshModel(page);
    S.seed = 1000 + (s.screenRuns = (s.screenRuns || 0) + 1); S.rng = SOFT.rng(S.seed);
    S.running = true; S.total = Math.round(S.m.P.duration / S.m.P.dt);
    busy('soft-anneal', true, 'Annealing');
    S.dirty = true; S.sinceMeas = 0; sample(page);     // the straight ghosts at t = 0 are the first point on the chart
  }
  function finishAnneal(page) {
    S.running = false; SOFT.finish(S.m); S.h = 1; S.T = 0; setSliders(); busy('soft-anneal', false);
    const r = SOFT.measure(S.m), res = { seed: S.seed, legal: r.violations === 0, violations: r.violations, length: r.length, vias: r.vias, crossings: r.crossings, lastChangeH: S.lastChangeH, marks: r.list.map(f => [f.x, f.y]) };
    res.nudges = S.runNudges; (S.runNudges > 0 ? sc(page).hand : sc(page).alone).push(res); S.finished = res; S.sinceMeas = 99; S.freezeAfter = true; S.idle = 99; S.m.lastMove = 0; S.dirty = true;
    renderScore(page);
  }
  function startBatch(page) {
    if (S.batch) return;
    S.running = false; busy('soft-anneal', false);
    const s = sc(page), n = 20, first = s.nextSeed; s.nextSeed += n;
    S.batch = { i: 0, n, first, run: SOFT.Run(page.board, first, optsFor(page.boardName)) };
    busy('soft-batch', true, 'Seed 1 of ' + n);
    const slice = () => {
      const b = S && S.batch; if (!b) return;
      const t0 = performance.now(); let done = false;
      while (!done && performance.now() - t0 < 12) done = b.run.advance(10);
      if (done) {
        s.alone.push(b.run.res); b.i++; renderScore(page);
        if (b.i >= b.n) { S.batch = null; busy('soft-batch', false); return; }
        b.run = SOFT.Run(page.board, b.first + b.i, optsFor(page.boardName));
        busy('soft-batch', true, 'Seed ' + (b.i + 1) + ' of ' + b.n);
      }
      setTimeout(slice, 0);
    };
    setTimeout(slice, 0);
  }

  // ---------- scoreboard ----------
  function renderScore(page) {
    if (!domReady) return;
    const s = sc(page), ship = S.m.shipped, a = SOFT.score(s.alone), h = SOFT.score(s.hand), c0 = S.cross0;
    const n1 = v => v == null ? '–' : (v % 1 ? v.toFixed(1) : String(v));
    const row = (name, list, q) => `<tr><td>${name}</td><td>${q.runs}</td><td>${q.runs ? q.legal + ' (' + q.pct.toFixed(0) + '%)' : '–'}</td><td>${fmt(q.medLen, 1)}</td><td>${n1(q.medVias)}</td><td>${fmt(q.medLenAll, 1)}</td><td>${n1(q.medViasAll)}</td><td>${n1(SOFT.median(list.map(r => r.violations)))}</td></tr>`;
    let best = null; for (const r of s.alone) if (!best || r.violations < best.violations || (r.violations === best.violations && r.length < best.length)) best = r;
    $('soft-score-body').innerHTML = row('Annealing alone', s.alone, a) + row('With my nudges', s.hand, h) +
      (best ? `<tr><td>Best alone (seed ${best.seed})</td><td>1</td><td>${best.legal ? 1 : 0}</td><td>${best.legal ? best.length.toFixed(1) : '–'}</td><td>${best.legal ? best.vias : '–'}</td><td>${best.length.toFixed(1)}</td><td>${best.vias}</td><td>${best.violations}</td></tr>` : '<tr><td>Best alone</td><td>0</td><td>–</td><td>–</td><td>–</td><td>–</td><td>–</td><td>–</td></tr>') +
      `<tr><td>Shipped board</td><td>1</td><td>${s.cal.count === 0 ? 1 : 0}</td><td>${s.cal.count === 0 ? ship.len.toFixed(1) : '–'}</td><td>${s.cal.count === 0 ? ship.vias : '–'}</td><td>${ship.len.toFixed(1)}</td><td>${ship.vias}</td><td>${s.cal.count}</td></tr>`;
    $('soft-score-cap').textContent = `${S.m.nets.size} routed nets${xyFirst() ? ', xy first' : ''}. Checker on the shipped routing: ${s.cal.count} violations.` + (s.edited ? ' Placement edited: shipped numbers are for the original.' : '');
    let v;
    if (!a.runs) v = 'No runs yet. Press Run 20 seeds.';
    else if (a.runs < 10) v = `Legal in ${a.legal} of ${a.runs} run${a.runs > 1 ? 's' : ''} alone so far. Too few to judge the claim: press Run 20 seeds.`;
    else {
      const half = a.legal * 2 < a.runs, medViol = SOFT.median(s.alone.map(r => r.violations));
      v = `Legal in ${a.legal} of ${a.runs} runs alone (${a.pct.toFixed(0)}%): the first half of the claim ${half ? 'holds' : 'is dead'} on this board.`;
      if (a.legal) {
        const longer = a.medLen > ship.len, more = a.medVias > ship.vias, fewer = a.medVias < ship.vias;
        v += ` Legal runs are ${longer ? 'longer' : 'shorter'} than shipped with ${more ? 'more' : fewer ? 'fewer' : 'the same'} vias: ` + (longer && more ? 'worse on both, the second half holds too.' : !longer && !more ? 'not worse on either, the second half is dead.' : `the second half is split (${more ? 'worse on vias, better on length' : 'worse on length, not on vias'}).`);
      } else v += ` No legal run to compare: the median run has ${n1(medViol)} violations at ${a.medLenAll.toFixed(1)} mm and ${n1(a.medViasAll)} vias, against ${ship.len.toFixed(1)} mm and ${ship.vias} shipped.`;
      // the two findings, from the counts
      const medCross = SOFT.median(s.alone.map(r => r.crossings));
      v += ` Same-layer crossings left at the end: median ${n1(medCross)} of ${c0} at the start, so the layer coordinate ${medCross <= 0.2 * c0 ? 'does clear' : 'does not clear all'} crossings.`;
      const marks = []; for (const r of s.alone) if (r.marks) for (const q of r.marks) marks.push(q);
      const parts = byPart(page.board, marks);
      if (parts.length) {
        const share = 100 * parts[0][1] / marks.length;
        v += ` ${share.toFixed(0)}% of all leftover violations (${parts[0][1]} of ${marks.length}) sit at ${parts[0][0]}` + (share >= 50 ? ': what the flow does not find is a legal way round that part.' : '; the failures are spread over several parts.');
      }
    }
    if (h.runs) v += ` With my nudges: legal in ${h.legal} of ${h.runs}.`;
    $('soft-verdict').textContent = v;
  }
  // the two findings for the run on screen, in words, from the trace and the checker's marks
  function renderFindings(page) {
    if (!domReady || !S) return;
    const tr = S.trace; let ta = 'Topology: no run yet. Press Anneal.';
    if (tr.length >= 3) {
      let lo = Infinity; for (const p of tr) if (p.cross < lo) lo = p.cross;
      let i = 0; while (i < tr.length - 1 && tr[i].cross > lo + 1) i++;
      let mn = Infinity, mx = -Infinity; for (let k = i; k < tr.length; k++) { if (tr[k].cross < mn) mn = tr[k].cross; if (tr[k].cross > mx) mx = tr[k].cross; }
      ta = `Topology: same-layer crossings went ${tr[0].cross} to ${tr[i].cross} by h = ${tr[i].h.toFixed(2)} (t = ${tr[i].t.toFixed(1)} s); since then the count has stayed between ${mn} and ${mx}.`;
    }
    $('soft-find-a').textContent = ta;
    const parts = S.meas ? byPart(page.board, S.meas.list.map(f => [f.x, f.y])) : [];
    $('soft-find-b').textContent = !S.meas ? 'Violations by part: none yet.' : !parts.length ? 'Violations by part: none. This state is legal.' :
      `Violations by part, now (${S.meas.list.length}): ` + parts.slice(0, 6).map(q => q[0] + ' ' + q[1]).join(', ') + (parts.length > 6 ? ', others ' + parts.slice(6).reduce((t, q) => t + q[1], 0) : '') + '.';
    $('soft-zoom').disabled = !parts.length;
  }

  // ---------- strip chart (2D canvas, alex-style marks) ----------
  function drawChart() {
    const cv = $('soft-chart'); if (!cv || !S) return;
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, W = Math.round(r.width), H = Math.round(r.height); if (W < 10 || H < 10) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
    const css = LAB.css, tr = S.trace, L = 34, R = 30, T = 14, B = 28, gap = 10, pw = W - L - R, ph = (H - T - B - gap) / 2;
    const xmax = Math.max(S.m.P.duration, tr.length ? tr[tr.length - 1].t : 0), X = t => L + pw * t / xmax;
    const mono = "10px 'Roboto Mono', monospace", sans = "11px Roboto, sans-serif";
    // two plots on one time axis: crossings on top, violations under it (one unit per plot)
    const plots = [{ key: 'cross', col: css('s1'), title: 'Crossings', top: T }, { key: 'viol', col: css('s2'), title: 'Violations', top: T + ph + gap }];
    for (const q of plots) {
      let ymax = 4; for (const p of tr) if (p[q.key] > ymax) ymax = p[q.key];
      const raw = ymax / 2, p10 = Math.pow(10, Math.floor(Math.log10(raw))), step = Math.max(1, [1, 2, 5, 10].map(k => k * p10).find(v => v >= raw)); ymax = Math.ceil(ymax / step) * step;
      const Y = v => q.top + ph * (1 - v / ymax); q.Y = Y; q.y0 = Y(0);
      c.font = mono; c.textBaseline = 'middle'; c.strokeStyle = css('grid'); c.setLineDash([2, 4]); c.lineWidth = 1; c.fillStyle = css('muted'); c.textAlign = 'right';
      for (let v = 0; v <= ymax; v += step) { if (v > 0) { c.beginPath(); c.moveTo(L, Y(v) + 0.5); c.lineTo(L + pw, Y(v) + 0.5); c.stroke(); } c.fillText(String(v), L - 6, Y(v)); }
      c.setLineDash([]); c.strokeStyle = css('axis'); c.beginPath(); c.moveTo(L, Y(0) + 0.5); c.lineTo(L + pw, Y(0) + 0.5); c.stroke();
      c.font = sans; c.textAlign = 'right'; c.textBaseline = 'top'; c.fillStyle = css('muted'); c.fillText(q.title + ', count', L + pw - 2, q.top + 1);
    }
    const yb = plots[1].y0; c.font = mono; c.fillStyle = css('muted'); c.textAlign = 'center'; c.textBaseline = 'top';
    const xs = xmax <= 12 ? 2 : xmax <= 30 ? 5 : xmax <= 60 ? 10 : 30;
    for (let t = 0; t <= xmax + 1e-6; t += xs) c.fillText(String(t), X(t), yb + 5);
    c.font = sans; c.fillText('Run time, s', L + pw / 2, H - 13);
    // hardness marks through both plots
    c.font = mono; c.textBaseline = 'bottom'; let prev = 0;
    for (const p of tr) {
      for (const q of [0.25, 0.5, 0.75, 1]) if (prev < q && p.h >= q) {
        c.strokeStyle = css('axis'); c.setLineDash([4, 3]); c.beginPath(); c.moveTo(X(p.t) + 0.5, T); c.lineTo(X(p.t) + 0.5, yb); c.stroke(); c.setLineDash([]);
        c.fillStyle = css('muted'); c.textAlign = 'center'; c.fillText('h ' + q, X(p.t), T - 2);
      }
      prev = p.h;
    }
    if (!tr.length) { c.fillStyle = css('muted'); c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = "12px Roboto, sans-serif"; c.fillText('No run yet. Press Anneal, or drag a ghost.', L + pw / 2, T + ph / 2); return; }
    for (const q of plots) {
      c.strokeStyle = q.col; c.lineWidth = 2.5; c.lineJoin = 'round'; c.beginPath();
      tr.forEach((p, i) => { if (i) c.lineTo(X(p.t), q.Y(p[q.key])); else c.moveTo(X(p.t), q.Y(p[q.key])); }); c.stroke();
      const last = tr[tr.length - 1]; c.fillStyle = css('ink'); c.textAlign = 'left'; c.textBaseline = 'middle'; c.font = mono;
      c.fillText(String(last[q.key]), Math.min(X(last.t) + 5, W - R + 4), Math.max(q.top + 5, q.Y(last[q.key]) - 7));
    }
    if (hoverX != null && hoverX >= L && hoverX <= L + pw) {
      const t = (hoverX - L) / pw * xmax; let best = tr[0]; for (const p of tr) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
      c.strokeStyle = css('muted'); c.lineWidth = 1; c.beginPath(); c.moveTo(X(best.t) + 0.5, T); c.lineTo(X(best.t) + 0.5, yb); c.stroke();
      const tip = $('soft-chart-tip'); tip.style.display = 'block';
      tip.innerHTML = `t ${best.t.toFixed(1)} s · h ${best.h.toFixed(2)} · T ${best.T.toFixed(3)} mm²/s<br>crossings ${best.cross} · violations ${best.viol} · vias ${best.vias}`;
      tip.style.left = Math.max(0, Math.min(X(best.t) + 10, W - 260)) + 'px'; tip.style.top = '4px';
    }
  }

  // ---------- per-frame: step the physics with the hands in the loop, then measure ----------
  function stepOnce(page) {
    const m = S.m, P = m.P;
    if (S.running) { const s = SOFT.schedule(P, S.runStep * P.dt); S.h = s.h; S.T = s.T; S.runStep++; }
    SOFT.step(m, S.h, S.T + (S.shake > 0 ? P.T0 * S.shake : 0), S.rng);
    if (S.shake > 0) S.shake = Math.max(0, S.shake - P.dt);
    if (!S.frozen) S.simT += P.dt;
    if (S.running && S.runStep >= S.total) { finishAnneal(page); return false; }
    return true;
  }
  function sample(page) {
    const m = S.batch ? S.batch.run.m : S.m, r = SOFT.measure(m); S.meas = r;
    let h = S.h, T = S.T;
    if (S.batch) { const s = SOFT.schedule(m.P, S.batch.run.step * m.P.dt); h = s.h; T = s.T; }
    else {
      if (r.crossings !== S.lastCross) { if (S.lastCross >= 0) S.lastChangeH = S.h; S.lastCross = r.crossings; }
      if (!S.frozen && (S.running || S.simT > 0)) {
        S.trace.push({ t: S.simT, h: S.h, T: S.T, cross: r.crossings, viol: r.violations, vias: r.vias });
        if (S.trace.length > 1500) S.trace = S.trace.filter((p, i) => i % 2 === 0 || i === S.trace.length - 1);
      }
      if (S.freezeAfter) { S.freezeAfter = false; S.frozen = true; }
    }
    page.set('h', h); page.set('T', T); page.set('cross', r.crossings); page.set('viol', r.violations);
    page.set('len', r.length); page.set('vias', r.vias); page.set('nudges', S.nudges);
    page.set('topo', S.lastChangeH == null ? '–' : S.lastChangeH);
    drawChart(); renderFindings(page);
  }
  function frame(page, dt) {
    if (!S || !S.m) return;
    if (!S.batch) {
      // the solver sleeps 1 s (of model time) after the last input once temperature is zero, and at the end of a run
      const active = S.running || S.m.grab || S.shake > 0 || S.T > 0 || S.mode === 'fp';
      if (active) S.idle = 0; else S.idle += dt;
      // sleep once nothing moves: 1 s after the last input and every particle under 0.0002 mm per step (20 s at most)
      if (S.idle < 1 || (S.m.lastMove > 2e-4 && S.idle < 20)) {
        const t0 = performance.now(), sub = S.sub || 5;
        for (let k = 0; k < sub; k++) if (!stepOnce(page)) break;
        const cost = (performance.now() - t0) / sub;     // ms per step; keep the frame under about 10 ms of physics
        // an anneal runs at 5 steps per frame (real time at 60 fps); free play runs up to 4 times faster so a released ghost springs back
        S.sub = Math.max(1, Math.min(S.running ? 5 : 20, Math.floor(10 / Math.max(cost, 0.05))));
        if (S.running) setSliders();
        S.dirty = true;
      }
    } else S.dirty = true;
    if (++S.sinceMeas >= 6 && S.dirty) { S.sinceMeas = 0; S.dirty = false; sample(page); }
  }
  // for the scripted check: run one whole anneal now, same schedule and step count as the button, no waiting
  window.SOFT_DEMO = {
    annealNow() {
      const page = window.LAB_PAGE; startAnneal(page);
      while (S.running) { for (let k = 0; k < 30 && S.running; k++) stepOnce(page); sample(page); }
      S.dirty = true; sample(page); page.tip(null); return S.finished;
    },
    // run the Run-20-seeds batch to the end without waiting on timers (same code path as the button's runs)
    batchNow(n) {
      const page = window.LAB_PAGE, s = sc(page);
      for (let i = 0; i < (n || 20); i++) { const run = SOFT.Run(page.board, s.nextSeed++, optsFor(page.boardName)); while (!run.advance(1000)); s.alone.push(run.res); }
      renderScore(page); return SOFT.score(s.alone);
    },
    state() { return { h: S.h, marks: S.meas ? S.meas.list.length : -1, trace: S.trace.length }; },
  };

  // ---------- drawing ----------
  function draw(page, ctx, view) {
    const board = page.board, m = S.batch ? S.batch.run.m : S.m, P = m.P;
    let h = S.h; if (S.batch) h = SOFT.schedule(P, S.batch.run.step * P.dt).h;
    LAB.draw.board(ctx, view, board, { zones: false, tracks: false, vias: false, pads: false, selected: S.selFp, hover: S.hoverFp });
    if ($('soft-shipped') && $('soft-shipped').checked) {
      LAB.draw.tracks(ctx, view, board, { alpha: 0.35, color: t => t.layer === 'B.Cu' ? LUT[16] : LUT[0] });
      ctx.globalAlpha = 0.35; LAB.draw.vias(ctx, view, board, { color: () => '#8a877e' }); ctx.globalAlpha = 1;
    }
    LAB.draw.pads(ctx, view, board, { color: p => m.nets.has(p.net) ? '#8d949c' : '#3f4449' });
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // halo: how far each ghost is felt. Two halos touching means the pair has started to interact.
    const halo = P.w + P.clr + SOFT.blur(P, h);
    ctx.strokeStyle = 'rgba(228,225,216,0.07)'; ctx.lineWidth = halo;
    for (const ch of m.chains) { ctx.beginPath(); ctx.moveTo(ch.x[0], ch.y[0]); for (let i = 1; i < ch.n; i++) ctx.lineTo(ch.x[i], ch.y[i]); ctx.stroke(); }
    // core at true track width, coloured by z
    const cw = Math.max(P.w, view.px(1.5)); ctx.lineWidth = cw; ctx.globalAlpha = 0.6 + 0.4 * h;
    for (const ch of m.chains) {
      let cur = -1;
      for (let i = 0; i < ch.n - 1; i++) {
        const k = Math.round((ch.z[i] + ch.z[i + 1]) * 8);
        if (k !== cur) { if (cur >= 0) ctx.stroke(); ctx.beginPath(); ctx.moveTo(ch.x[i], ch.y[i]); ctx.strokeStyle = LUT[k]; cur = k; }
        ctx.lineTo(ch.x[i + 1], ch.y[i + 1]);
      }
      if (cur >= 0) ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // vias where z crosses 0.5
    for (const ch of m.chains) for (let i = 0; i < ch.n - 1; i++) {
      if ((ch.z[i] >= 0.5) === (ch.z[i + 1] >= 0.5)) continue;
      if ((i === 0 && ch.za < 0) || (i === ch.n - 2 && ch.zb < 0)) continue;
      const x = (ch.x[i] + ch.x[i + 1]) / 2, y = (ch.y[i] + ch.y[i + 1]) / 2;
      // faint while the ghosts are soft (the layer change is still a suggestion), solid at hardness 1
      ctx.globalAlpha = 0.25 + 0.75 * h * h;
      ctx.fillStyle = '#e4e1d8'; ctx.beginPath(); ctx.arc(x, y, P.viaD / 2, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(x, y, 0.15, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // violations from the checker, once the ghosts are nearly hard
    if (S.meas && h >= 0.8) {
      ctx.strokeStyle = LAB.css('critical'); ctx.lineWidth = view.px(2);
      for (const f of S.meas.list) { ctx.beginPath(); ctx.arc(f.x, f.y, Math.max(0.5, view.px(8)), 0, 6.2832); ctx.stroke(); }
    }
    if (m.grab) { const ch = m.chains[m.grab.c]; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); ctx.arc(ch.x[m.grab.i], ch.y[m.grab.i], view.px(7), 0, 6.2832); ctx.stroke(); }
    // legend and run status, in screen px
    view.screen(ctx); ctx.font = "11px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    let x = 10; const y = 14, sw = (col, label, ring) => {
      if (ring) { ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x + 5, y, 4.5, 0, 6.2832); ctx.stroke(); } else { ctx.fillStyle = col; ctx.fillRect(x, y - 5, 10, 10); }
      ctx.fillStyle = LAB.css('muted'); ctx.fillText(label, x + 15, y); x += 15 + ctx.measureText(label).width + 16;
    };
    sw(LUT[0], 'front (z = 0)'); sw(LUT[8], 'between layers'); sw(LUT[16], 'back (z = 1)'); sw('#e4e1d8', 'via (z crosses 0.5)'); sw(LAB.css('critical'), 'violation (h ≥ 0.8)', true);
    ctx.fillStyle = LAB.css('muted');
    const st = S.batch ? `batch: watching seed ${S.batch.first + S.batch.i}, ${(S.batch.run.step * P.dt).toFixed(1)} of ${P.duration} s` :
      S.running ? `seed ${S.seed}: ${(S.runStep * P.dt).toFixed(1)} of ${P.duration} s` :
        S.finished ? `seed ${S.finished.seed} finished: ${S.finished.legal ? 'legal' : S.finished.violations + (S.finished.violations === 1 ? ' violation' : ' violations')}${S.finished.nudges ? ', with ' + S.finished.nudges + (S.finished.nudges === 1 ? ' nudge' : ' nudges') : ''}` : 'hardness 0: ghosts are straight and ignore everything. Drag one.';
    ctx.fillText(st, 10, 34);
  }

  // ---------- hands ----------
  function nearest(m, x, y, tol) {
    let best = null, bd = tol;
    m.chains.forEach((ch, c) => { for (let i = 1; i < ch.n - 1; i++) { const d = Math.hypot(ch.x[i] - x, ch.y[i] - y); if (d < bd) { bd = d; best = { c, i }; } } });
    return best;
  }
  const drag = {
    down(page, pt, ev) {
      if (S.batch) return false;
      const grabPart = () => {
        const fi = LAB.hit.footprint(page.board, pt.x, pt.y); if (fi < 0 || S.running) return false;
        const s = sc(page); if (!s.edited) { s.edited = true; s.alone = []; s.hand = []; renderScore(page); }
        S.mode = 'fp'; S.selFp = fi; S.last = pt; return true;
      };
      if (ev && ev.shiftKey) return grabPart();            // shift-drag: the part, even under a ghost
      const hit = nearest(S.m, pt.x, pt.y, Math.max(0.4, page.view.px(10)));
      if (hit) { S.m.grab = { c: hit.c, i: hit.i, x: pt.x, y: pt.y }; S.nudges++; S.runNudges++; S.frozen = false; S.idle = 0; S.mode = 'ghost'; return true; }
      return grabPart();
    },
    move(page, pt) {
      if (S.mode === 'ghost' && S.m.grab) { S.m.grab.x = pt.x; S.m.grab.y = pt.y; }
      else if (S.mode === 'fp') { LAB.moveFootprint(page.board, S.selFp, pt.x - S.last.x, pt.y - S.last.y); S.last = pt; SOFT.repin(S.m); S.frozen = false; }
    },
    up(page) { S.m.grab = null; S.mode = null; S.selFp = -1; S.idle = 0; },
  };
  function hover(page, pt) {
    if (!S || S.batch) { page.tip(null); return; }
    const hit = nearest(S.m, pt.x, pt.y, Math.max(0.4, page.view.px(10)));
    S.hoverFp = hit ? -1 : LAB.hit.footprint(page.board, pt.x, pt.y);
    if (hit) { const ch = S.m.chains[hit.c], b = page.board; page.tip(`${b.nets[ch.net].name} · ${b.pads[ch.a].ref}.${b.pads[ch.a].num} to ${b.pads[ch.b].ref}.${b.pads[ch.b].num} · z ${ch.z[hit.i].toFixed(2)} · drag to pull`, pt.px, pt.py); }
    else if (S.hoverFp >= 0) page.tip(`${page.board.footprints[S.hoverFp].ref} · drag to move the part`, pt.px, pt.py);
    else page.tip(null);
  }

  LAB.page({
    num: '10', title: 'Soft topology', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'Every connection starts as a straight ghost that ignores everything; a hardness control ramps from 0 to 1 until overlap is forbidden. Each point also carries a continuous layer coordinate z, so a crossing can resolve by one ghost sinking to the back layer, and a via appears where z flips. No discrete search runs anywhere: gradient flow, noise and the hardness schedule only.',
    assumption: 'The lead\'s claim, which Alex doubts: continuous physics can polish a topology but cannot find one. Stated so this page can kill it: <b>annealing alone ends in a DRC-legal routing in fewer than half of runs on the default board, and where it is legal it is worse than the shipped routing.</b> The scoreboard under the canvas answers it with counts. Your hands answer the rest: do nudges during the anneal rescue runs that would fail?',
    tryThis: ['Drag a ghost: at hardness 0 it pulls like a string and springs back. Press Anneal and keep dragging while hardness ramps.',
      'Scrub Hardness and Temperature by hand; press Shake for a second of noise.',
      'Press Run 20 seeds and read the scoreboard against the shipped board. Then tick xy first and run 20 more: about 1 in 5 legal instead of 1 in 20 under node. Shift-drag a part to change the placement.'],
    faked: [
      'Only the two outer layers exist. Inner layers, planes and copper pours are ignored; nets with a plane (ground, 3V3 and the like) get no ghost.',
      'One ghost per edge of each net\'s minimum spanning tree over pad centres. No T-junctions: a multi-pad net is a tree of pad-to-pad chains.',
      'One track width (the board\'s default rule) for every net. Vias are discs of the minimum via diameter with the same clearance.',
      'In the energy, pads are oriented boxes (ovals as capsules) fitted to the pad outline, and the board edge is a 0.25 mm distance grid. The checker uses the true pad polygons and outline.',
      'Energy, hardness h, rates with mobility folded in: length k_len Σ|Δxy|² + bend k_bend Σ|Δ²xy|² + pads h k_pad Σ φ(d − (clr + w/2 + margin)) · same_layer + nets h k_net Σ φ(d − (w + clr + margin) − blur(h)) · same_layer(z_a, z_b) + via cost k_via Σ|Δz| + layer snap h k_bin Σ z(1 − z) + edge h k_edge Σ φ(d_edge − (w/2 + 0.2 mm)). φ(u) = max(0, −u)², same_layer(a, b) = max(0, 1 − 2|a − b|), blur(h) = 2 mm · (1 − h)².',
      'Added beyond the spec, so the method gets a fair chance: a via-footprint term (a particle in a layer change repels foreign copper on both layers as a via-sized disc, weighted by |Δz|), a 0.03 mm margin on every clearance target in the energy (0.01 mm in the pad projection), the board-edge term, and noise that is partly correlated along each chain (four sine modes) so whole spans move together. All are still gradient flow plus Gaussian noise.',
      'Solver: explicit overdamped steps, displacement clamped to 0.05 mm and 0.08 in z per step; chains split and merge particles to hold spacing. At h = 1 a position-based projection pushes same-layer copper apart to the clearance target each step; it cannot uncross anything.',
      'Temperature is the Langevin noise strength, mm²/s: per-step noise has standard deviation √(2 T dt). Hardness is a unitless weight.',
      'The solver stops stepping 1 s after the last input once temperature is 0, and at the end of a run. After a finished run the layers stay snapped and the soft repulsion is off: a ghost you drag then moves under tension, bend and the hard projection only. Moving a slider or pressing Shake brings the full soft physics back.',
      'Same-layer crossings = segment pairs of different nets that intersect in plan with both z on the same side of 0.5.',
      'Violations = pairs of copper items (a ghost\'s run on one layer, a via, a pad) of different nets on a shared layer closer than 0.2 mm, plus items within 0.2 mm of the board edge (proxy for an edge rule). The checker reads only final segments, vias and pads. Legal means zero. Connectivity is by construction: chain ends are pinned at pad centres.',
      'Length = summed plan length of all ghosts, mm. Vias = z flips across 0.5, not counting a flip at a through-hole pad. Shipped length and vias are summed from the board file for the same nets.',
      'Free play (no anneal running) steps up to 4 times faster than the anneal, so a released ghost springs back quickly. The anneal always takes the same 3000 steps.',
      'Violations by part: each violation is given to the footprint whose body box is nearest to it.',
      'xy first (checkbox): the layer forces from pads and nets stay off until hardness 0.3 and ramp in by 0.5, so ghosts can first slide round things in the plane; z noise stays on. Measured under node on qwiic: legal in 21 of 100 seeds, against 5 of 100 without it. It is the best variant I found and still under half.',
      'Also tried on qwiic without raising the legal rate (0 to 2 legal in 20 seeds each): start temperature 0.6, a 30 s run, z noise 0.6, via cost 1.5 and 6, pads given half the blur, z mobility 0.1 and 0.3.',
      'The weights and the schedule are hand-tuned. A different schedule could change the legal rate.'],
    tiles: [
      { id: 'h', label: 'Hardness', digits: 2 },
      { id: 'T', label: 'Temperature', unit: 'mm²/s', digits: 3 },
      { id: 'cross', label: 'Same-layer crossings', digits: 0 },
      { id: 'viol', label: 'Violations', digits: 0 },
      { id: 'len', label: 'Length', unit: 'mm', digits: 1, sub: 'shipped' },
      { id: 'vias', label: 'Vias', digits: 0, sub: 'shipped' },
      { id: 'topo', label: 'Crossings last changed', unit: 'at h', digits: 2 },
      { id: 'nudges', label: 'Hand nudges', digits: 0 },
    ],
    controls: `
      <label>Hardness <span id="soft-hv">0.00</span></label><input type="range" id="soft-h" min="0" max="1" step="0.01" value="0">
      <label>Temperature <span id="soft-tv">0.000 mm²/s</span></label><input type="range" id="soft-t" min="0" max="${P0.T0}" step="${P0.T0 / 100}" value="0">
      <label class="soft-check"><span><input type="checkbox" id="soft-shipped"> Show shipped routing</span></label>
      <label class="soft-check"><span><input type="checkbox" id="soft-xy"> xy first (layer forces from h 0.3)</span></label>
      <div class="soft-btns"><button class="ax-btn" id="soft-zoom" disabled>Zoom to worst part</button></div>`,
    hint: 'drag a ghost: pull it · shift-drag a part: move it · right-drag: pan · wheel: zoom',
    onBoard(page) {
      const wasBatch = S && S.batch; S = { rng: SOFT.rng(7), selFp: -1, hoverFp: -1, nudges: 0 };
      if (wasBatch) busy('soft-batch', false);
      ensureDom(page); busy('soft-anneal', false); page.tip(null);
      const s = sc(page); if (s.edited) { s.edited = false; s.alone = []; s.hand = []; }
      freshModel(page);
      const sub = (id, txt) => { const el = $('tile-' + id); if (el) { const t = el.closest('.ax-tile').querySelector('.ax-sub'); if (t) t.textContent = txt; } };
      sub('len', 'shipped ' + S.m.shipped.len.toFixed(1) + ' mm'); sub('vias', 'shipped ' + S.m.shipped.vias);
      renderScore(page); drawChart();
    },
    frame, draw, drag, hover,
  });
})();
