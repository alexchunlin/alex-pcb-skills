// 05 noodle: matched traces are ropes cut to length. Move a part closer and the rope buckles into a meander.
(function () {
  'use strict';
  const BC = window.BodiesCore, N = window.NOODLE;
  const PS_PER_MM = 6.0;
  const CONTROLS = { rmin: 0.8, extra: 0, serp: false }; // cold-open values; Reset restores them
  const DEFAULT_MATCH = { qwiic: ['SDA', 'SCL'], esp32s3: ['USB_DP', 'USB_DN'] };

  function el(id) { return document.getElementById(id); }

  function setup(page) {
    const s = page.state, board = page.board;
    const W = BC.build(board, { spacing: 0.5 });
    s.W = W; s.tees = N.fixTees(W);
    N.init(W, { rmin: +el('rmin').value, serp: el('serp').checked, extra: +el('extra').value });
    (DEFAULT_MATCH[page.boardName] || []).forEach(name => { const n = board.netByName[name]; if (n != null) N.setNet(W, typeof n === 'object' ? n.id : n, 'match'); });
    s.drag = null; s.sel = -1; s.hold = null; s.lastUi = 0;
    s.fpPos = board.footprints.map(f => [f.x, f.y]);
  }

  function netName(page, n) { const x = page.board.nets[n]; return x && x.name ? x.name : 'net ' + n; }

  // footprints in page.board follow the solver's parts (pads, courtyards: used by the kit draw and hit helpers)
  function syncBoard(page) {
    const s = page.state, W = s.W;
    W.parts.forEach((p, i) => { const dx = p.x - s.fpPos[i][0], dy = p.y - s.fpPos[i][1]; if (Math.abs(dx) + Math.abs(dy) > 1e-6) { LAB.moveFootprint(page.board, i, dx, dy); s.fpPos[i] = [p.x, p.y]; } });
  }

  function hitPart(W, x, y) {
    let best = -1, ba = Infinity;
    W.parts.forEach((p, i) => { const h = p.wh || BC.worldHull(p); if (BC.inPoly(x, y, h)) { const a = Math.abs(LAB.geom.polyArea(h)); if (a < ba) { ba = a; best = i; } } });
    return best;
  }
  function hitChain(page, x, y, tol) {
    const W = page.state.W; let best = null;
    W.chains.forEach(ch => {
      for (let k = 0; k + 1 < ch.idx.length; k++) {
        const a = W.P[ch.idx[k]], b = W.P[ch.idx[k + 1]], r = LAB.geom.pointSeg(x, y, a.x, a.y, b.x, b.y);
        if (r.d < ch.r + tol && (!best || r.d < best.d)) best = { d: r.d, ch, pi: r.t < 0.5 ? ch.idx[k] : ch.idx[k + 1] };
      }
    });
    return best;
  }

  function readouts(page) {
    const s = page.state, W = s.W, nd = W.nd, st = nd.stats || N.stats(W), m = nd.meas || BC.measure(W);
    const mt = N.matched(W);
    const lens = mt.map(n => ({ n, name: netName(page, n), L: N.netLength(W, n) }));
    [0, 1].forEach(i => { // one tile per matched net (the first two; the table lists all)
      const l = lens[i], lab = el('tile-l' + i).closest('.ax-tile').querySelector('.ax-label');
      const txt = l ? `${l.name} routed / target ${l.L.target.toFixed(2)}` : `matched net ${i + 1}`; if (lab.textContent !== txt) lab.textContent = txt;
      page.set('l' + i, !nd.ready ? 'settling' : l ? l.L.len : '–');
    });
    let lo = Infinity, hi = -Infinity; lens.forEach(l => { lo = Math.min(lo, l.L.len); hi = Math.max(hi, l.L.len); });
    // a group needs two matched nets; with fewer there is no mismatch to report, so show a dash, not a perfect 0
    const grp = lens.length > 1, mis = grp ? hi - lo : null;
    page.set('mis', grp ? mis : '–'); page.set('ps', grp ? mis * PS_PER_MM : '–');
    [['mis', 'Group mismatch'], ['ps', 'Mismatch delay']].forEach(([id, base]) => {
      const lab = el('tile-' + id).closest('.ax-tile').querySelector('.ax-label'), txt = grp ? base : `${base}: no group`;
      if (lab.textContent !== txt) lab.textContent = txt;
    });
    page.set('nofit', st.noFit);
    page.set('bend', isFinite(st.rTight) ? st.rTight : 0);
    page.set('clr', m.clr);
    page.set('drive', !nd.ready ? 'settling' : s.hold ? (nd.taut ? 'rope taut' : nd.blocked ? 'blocked' : 'moving') : N.restState(W));
    const tEl = el('tile-drive'); if (tEl) tEl.style.color = nd.taut || nd.blocked ? LAB.ACCENT : '';
    // matched group table
    const rows = lens.map(l => {
      const pay = nd.paying && nd.paying[l.n] ? ` <span style="color:${LAB.ACCENT}">+${nd.paying[l.n].toFixed(2)} paying out</span>` : '';
      return `<tr><td><span class="nd-sw" style="background:${LAB.netColor(page.board, l.n)}"></span>${l.name}</td><td>${l.L.len.toFixed(2)}</td><td>${l.L.target.toFixed(2)}</td><td>${l.L.ship.toFixed(2)}</td><td>${(l.L.len * PS_PER_MM).toFixed(1)} ps</td></tr>`;
    }).join('');
    const ropes = Object.keys(nd.mode).filter(k => nd.mode[k] === 'rope').map(k => netName(page, +k));
    el('nd-group').innerHTML = `<table class="nd-tab"><tr><th>net</th><th>routed mm</th><th>target mm</th><th>shipped mm</th><th>delay</th></tr>${rows || '<tr><td colspan="5">no matched nets: click a trace</td></tr>'}</table>`
      + `<div class="nd-note">Group target ${nd.target.toFixed(2)} mm = longest shipped member + extra ${nd.extra.toFixed(1)} mm. Rolled-back frames: ${nd.rolled || 0}. Plain ropes (not matched): ${ropes.length ? ropes.join(', ') : 'none'}.`
      + ` Band nets shrink taut. Exempt net pairs (already under the rule in the shipped board): ${W.exemptList.length}.</div>`;
  }

  function release(page) {
    const s = page.state, W = s.W;
    if (!s.hold) return;
    if (s.hold.part != null) { const p = W.parts[s.hold.part]; p.w = p.pinned ? 0 : 1; }
    if (s.hold.particle != null) W.P[s.hold.particle].w = s.hold.w0;
    s.hold = null;
  }

  LAB.page({
    num: '05', title: 'Noodle', stream: 'A bodies',
    board: 'qwiic', boards: ['qwiic'],
    idea: 'A matched trace is a <b>rope</b> with a fixed length and a bend stiffness. Move a part closer and the rope cannot get shorter, so it buckles sideways into free board: the buckle is the tuning meander. A matched group is a set of ropes cut to the same length, and it stays matched through every placement change.',
    assumption: 'A rope that conserves its length puts its meanders where you would accept them, by itself, while you move parts, so matched nets never need a separate tuning pass. After dragging parts around: are the meanders where you would have drawn them, and is the group still matched?',
    tryThis: [
      'Watch the page open: the bands relax, then SDA and SCL are paid out to their shipped length and SDA to the group target, and the slack buckles into meanders. Drag R1 up toward the bus: its rope cannot shorten and loops sideways. Drag R1 down: the meander pulls straight, then R1 stops ("rope taut").',
      'Grab a matched trace and pull: the slack slides along the rope toward your hand while its length stays put.',
      'Scrub "extra length for the matched group": the meanders grow and shrink live. Click a trace to add it to (or drop it from) the matched group; shift-click toggles rope ↔ band. Raise R_min and the meanders open up.',
      'Finding: rope length is also a placement limit: a part cannot move away from a matched net without using up slack.',
    ],
    faked: [
      'Routed length = sum of particle spacings along every chain of the net (mm). A net with branches (SDA goes to five pads) is matched on its total copper length, not pad to pad.',
      'Group mismatch (mm) = longest − shortest routed length among the matched nets; mismatch delay (ps) = mismatch × the same ps/mm factor. With fewer than two matched nets both tiles show a dash and "no group": there is nothing to match.',
      `Delay (ps) = length × ${PS_PER_MM.toFixed(1)} ps/mm: a microstrip estimate for effective permittivity 3.2. Real delay depends on layer, width and neighbors, and a meander couples to itself and runs faster than its length says.`,
      'Buckles are smooth curves, not the trombone or sawtooth shapes a fab-ready tuner draws; no 45° cleanup.',
      'Bend stiffness: each interior rope particle turns by at most 2·asin(s / 2·R_min) (s = rope spacing). Tightest bend (mm) = s / (2·sin(turn/2)) over matched ropes; a bend under R_min that contacts force is drawn in accent.',
      'Self-spacing: non-adjacent particles of the same rope net keep width + clearance apart (serpentine rule: 3 × width). Particles within a few spacings of a shared junction are not checked against the other branch.',
      'Slack that does not fit (mm) = cut length − routed length, summed over compressed ropes (drawn in accent). It is the length the rope cannot place.',
      'Cut lengths: each matched rope is cut to its shipped routed length (sum of the original track lengths, chain by chain). The group target is the longest shipped member plus the extra-length slider; the difference goes into each net\'s longest chain. Paying out and reeling in run at ≤ 4 mm/s per chain. Via barrel lengths are left out.',
      'Smoothing: besides the R_min limit, every rope particle is pulled weakly (2 % per pass) toward its neighbors\' midpoint, an elastic-rod bending energy, so a buckle settles as one smooth curve instead of a zigzag. Seed noise is a single smooth sideways bump, applied only to a compressed stretch that is still straight.',
      'Only qwiic is offered. The dense esp32s3 board is left out because the band solver does not hold the rule there (it settles at 0.05 mm against 0.2). Matched pairs are two separate ropes with no pair-spacing or coupling constraint.',
      'Rope taut: a dragged part steps toward the cursor in 0.08 mm solver steps (several per frame while it lags, up to 10 ms). If a rope stretches past 2 % or the clearance check fails, the solver gets 4 more steps with the part held; if it still fails, the step is rolled back and the part stops.',
      'Min clearance (mm) is measured each frame by separate code (segment-to-segment, trace to pad polygon). On load the bands relax first (settling), then the floor is set: Guaranteed ≥ = min(rule, clearance of the settled board) − 0.002 mm. A frame that measures below it, or overlaps courtyards by more than 0.005 mm, is rolled back and counted. Zones and pours are not modelled.',
      'The taut (settled) board is about 15 % shorter than the shipped copper; that difference is the slack you see as meanders on load.',
      'Parts translate only. Unmatched nets are bands (taut rubber) on their real layers; layers are flattened only for drawing.',
    ],
    tiles: [
      { id: 'l0', label: 'matched net 1', unit: 'mm', digits: 2 },
      { id: 'l1', label: 'matched net 2', unit: 'mm', digits: 2 },
      { id: 'mis', label: 'Group mismatch', unit: 'mm', digits: 2 },
      { id: 'ps', label: 'Mismatch delay', unit: 'ps', digits: 1 },
      { id: 'nofit', label: 'Slack not fitting', unit: 'mm', digits: 2 },
      { id: 'bend', label: 'Tightest bend', unit: 'mm', digits: 2 },
      { id: 'clr', label: 'Min clearance', unit: 'mm', digits: 3 },
      { id: 'drive', label: 'Drive' },
    ],
    controls: `
      <label>Min bend radius <span id="rminv">0.80</span> mm</label><input type="range" id="rmin" min="0.2" max="1.6" step="0.05" value="0.8">
      <label>Extra length for the matched group <span id="extrav">+0.0</span> mm</label><input type="range" id="extra" min="0" max="15" step="0.1" value="0">
      <label><input type="checkbox" id="serp"> serpentine rule: self-spacing 3 × width (off: width + clearance)</label>
      <div id="nd-group"></div>
      <div class="nd-note">Click a trace: matched ↔ band. Shift-click: rope ↔ band (fixed length, not matched).</div>
      <style>.lab-tiles{flex-wrap:nowrap}.lab-tiles .ax-tile{flex:1 1 0;min-width:0}.lab-tiles .ax-tile:nth-child(-n+2){flex:1.5 1 0}.lab-tiles .ax-label{white-space:nowrap;overflow:hidden}.lab-tiles .ax-value{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nd-tab{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;margin:8px 0 4px}.nd-tab td,.nd-tab th{text-align:left;padding:2px 6px 2px 0;font-weight:400}.nd-tab th{color:var(--ax-muted,#8a9099)}.nd-sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}.nd-note{color:var(--ax-muted,#8a9099);font-size:12px;margin-top:4px}</style>`,
    hint: 'drag a part or a matched trace · click a trace: match · shift-click: rope/band · right-drag: pan · wheel: zoom',
    onBoard(page) { setup(page); readouts(page); },
    onReset(page) { // every control back to its cold-open value, then rebuild, so each trial starts like the first
      el('rmin').value = CONTROLS.rmin; el('rminv').textContent = CONTROLS.rmin.toFixed(2);
      el('extra').value = CONTROLS.extra; el('extrav').textContent = '+' + CONTROLS.extra.toFixed(1);
      el('serp').checked = CONTROLS.serp;
      page.reload();
    },
    frame(page, dt) {
      const s = page.state, W = s.W;
      let drv = null;
      if (s.hold && W.nd.ready) {
        drv = s.hold.part != null ? { part: s.hold.part, tx: s.hold.tx, ty: s.hold.ty, vmax: 10 } : { particle: s.hold.particle, tx: s.hold.tx, ty: s.hold.ty, vmax: 10 };
      }
      const r = N.frame(W, dt, drv);
      if (s.hold && W.nd.ready && !page.dragging()) { // after release the part finishes its move, then lets go
        const o = s.hold.part != null ? W.parts[s.hold.part] : W.P[s.hold.particle];
        if (Math.hypot(o.x - s.hold.tx, o.y - s.hold.ty) < 0.01 || r.moved === 0 || W.nd.taut || ++s.hold.after > 120) release(page);
      }
      syncBoard(page);
      s.lastUi += dt; if (s.lastUi > 0.12) { s.lastUi = 0; readouts(page); }
    },
    drag: {
      down(page, pt, ev) {
        const s = page.state, W = s.W, tol = page.view.px(5);
        release(page);
        const hc = hitChain(page, pt.x, pt.y, tol), fi = hitPart(W, pt.x, pt.y);
        s.down = { pt, hc, fi, shift: ev.shiftKey, moved: false };
        if (!hc && fi < 0) return false;
        return true;
      },
      move(page, pt) {
        const s = page.state, W = s.W, d = s.down; if (!d) return;
        if (!d.moved && Math.hypot(pt.px - d.pt.px, pt.py - d.pt.py) < 4) return;
        if (!d.moved) {
          d.moved = true;
          const p = d.hc && W.P[d.hc.pi];
          if (p && d.hc.ch.mode === 'rope' && p.w > 0) { s.hold = { particle: d.hc.pi, w0: p.w, ox: p.x - d.pt.x, oy: p.y - d.pt.y, after: 0 }; p.w = 0; }
          else if (d.fi >= 0 && !W.parts[d.fi].pinned) { const P = W.parts[d.fi]; s.hold = { part: d.fi, ox: P.x - d.pt.x, oy: P.y - d.pt.y, after: 0 }; P.w = 0; s.sel = d.fi; }
          else return;
        }
        if (s.hold) { s.hold.tx = pt.x + s.hold.ox; s.hold.ty = pt.y + s.hold.oy; }
      },
      up(page, pt) {
        const s = page.state, W = s.W, d = s.down; s.down = null;
        if (!d || d.moved) return;
        if (d.hc) {
          const n = d.hc.ch.net, cur = W.nd.mode[n];
          const next = d.shift ? (cur === 'band' ? 'rope' : 'band') : (cur === 'match' ? 'band' : 'match');
          N.setNet(W, n, next); readouts(page);
        } else if (d.fi >= 0) s.sel = d.fi;
      },
    },
    hover(page, pt) {
      const s = page.state; if (!s.W) return;
      const hc = hitChain(page, pt.x, pt.y, page.view.px(5));
      if (hc) {
        const n = hc.ch.net, L = N.netLength(s.W, n), mode = s.W.nd.mode[n];
        page.tip(`${netName(page, n)} · ${mode === 'match' ? 'matched rope' : mode} · ${L.len.toFixed(2)} mm` + (mode !== 'band' ? ` (cut ${L.rest.toFixed(2)})` : ''), pt.px, pt.py);
        s.hoverNet = n;
      } else {
        s.hoverNet = null;
        const fi = hitPart(s.W, pt.x, pt.y);
        if (fi >= 0) page.tip(s.W.parts[fi].ref + (s.W.parts[fi].pinned ? ' (pinned)' : ''), pt.px, pt.py); else page.tip(null);
      }
    },
    draw(page, ctx, view) {
      const s = page.state, W = s.W, board = page.board, nd = W.nd, P = W.P;
      view.board(ctx);
      LAB.draw.outline(ctx, view, board);
      LAB.draw.pads(ctx, view, board, {});
      LAB.draw.footprints(ctx, view, board, { selected: s.hold && s.hold.part != null ? s.hold.part : s.sel });
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const order = W.chains.slice().sort((a, b) => (b.layer - a.layer) || ((nd.mode[a.net] !== 'band') - (nd.mode[b.net] !== 'band')));
      for (const ch of order) {
        const back = ch.layer === board.layers.length - 1 || ch.layer > 0, mode = nd.mode[ch.net];
        const dim = (back ? 0.45 : 0.95) * (s.hoverNet != null && s.hoverNet !== ch.net ? 0.5 : 1);
        ctx.beginPath(); ctx.moveTo(P[ch.idx[0]].x, P[ch.idx[0]].y);
        for (let k = 1; k < ch.idx.length; k++) ctx.lineTo(P[ch.idx[k]].x, P[ch.idx[k]].y);
        if (mode !== 'band') { // ropes get a light halo so they read apart from the bands
          ctx.globalAlpha = dim * (mode === 'match' ? 0.35 : 0.18); ctx.strokeStyle = LAB.css('ink') || '#e4e1d8'; ctx.lineWidth = 2 * ch.r + view.px(3); ctx.stroke();
        }
        ctx.globalAlpha = dim; ctx.strokeStyle = LAB.netColor(board, ch.net); ctx.lineWidth = 2 * ch.r; ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // vias
      for (const p of P) {
        if (!p.alive || p.kind !== 'via') continue;
        ctx.fillStyle = LAB.netColor(board, p.net); ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.5, 0, Math.PI * 2); ctx.fill();
      }
      const st = nd.stats;
      // compressed stretches (slack that does not fit) in accent
      if (st) {
        ctx.strokeStyle = LAB.ACCENT;
        for (const [a, b, c, r] of st.comp) { ctx.globalAlpha = Math.min(1, 0.4 + c * 2); ctx.lineWidth = 2 * r + view.px(2); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
        for (const [a, p, b, r] of st.sharp) { ctx.globalAlpha = 0.9; ctx.lineWidth = 2 * r + view.px(2); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(p.x, p.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
        ctx.globalAlpha = 1;
        if (nd.taut && nd.tautChain) { // the rope that holds the part back
          const ch = nd.tautChain; ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2 * ch.r + view.px(3); ctx.globalAlpha = 0.7;
          ctx.beginPath(); ctx.moveTo(P[ch.idx[0]].x, P[ch.idx[0]].y); for (let k = 1; k < ch.idx.length; k++) ctx.lineTo(P[ch.idx[k]].x, P[ch.idx[k]].y); ctx.stroke(); ctx.globalAlpha = 1;
        }
        if (st.rAt) { ctx.strokeStyle = LAB.css('ink') || '#e6e8eb'; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(2), view.px(2)]); ctx.beginPath(); ctx.arc(st.rAt.x, st.rAt.y, Math.max(st.rTight, view.px(6)), 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
      }
      // min clearance marker
      const m = nd.meas;
      view.screen(ctx); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.font = '500 12px "Roboto Mono", monospace';
      if (m && m.at) {
        const [sx, sy] = view.toScreen(m.at[0], m.at[1]);
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx, sy, 9, 0, Math.PI * 2); ctx.stroke();
      }
      const lines = [];
      if (!nd.ready) lines.push(['settling: bands relax before the ropes are cut', LAB.css('muted')]);
      if (st && st.sharp.length) lines.push([`${st.sharp.length} bend(s) under R_min ${nd.rmin.toFixed(2)} mm, in accent`, LAB.ACCENT]);
      if (m) lines.push([`rolled back ${nd.rolled || 0} frames · ring: min clearance ${m.clr.toFixed(3)} mm · rule ${W.rule.toFixed(3)} · guaranteed ≥ ${W.floor.toFixed(3)} mm`, LAB.ACCENT]);
      if (nd.block && nd.block.at && s.hold) { // what stops the driver: the rejected frame's closest pair
        const [sx, sy] = view.toScreen(nd.block.at[0], nd.block.at[1]);
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(sx, sy, 13, 0, Math.PI * 2); ctx.stroke();
        const why = nd.block.court > 0.005 ? `courtyards ${nd.block.courtPair.join(' / ')} would overlap` : `${netName(page, nd.block.a)} vs ${netName(page, nd.block.b)} would be ${nd.block.clr.toFixed(3)} mm`;
        lines.push(['blocked (thick ring): ' + why, LAB.ACCENT]);
      }
      if (s.hold && nd.taut && nd.tautChain) lines.push([`rope taut: ${netName(page, nd.tautChain.net)} is pulled straight, the part stops at the end of its rope`, LAB.ACCENT]);
      if (st && st.noFit > 0.05) lines.push([`${st.noFit.toFixed(2)} mm of rope does not fit (accent stretches are compressed)`, LAB.ACCENT]);
      ctx.font = '500 12px "Roboto Mono", monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      lines.forEach(([t, c], i) => { ctx.fillStyle = 'rgba(13,14,15,0.8)'; ctx.fillRect(10, 10 + i * 20, ctx.measureText(t).width + 12, 18); ctx.fillStyle = c; ctx.fillText(t, 16, 23 + i * 20); });
      // matched net labels at the middle of each net's longest chain
      ctx.font = '500 11px "Roboto Mono", monospace';
      N.matched(W).forEach(n => {
        const ch = nd.payChain[n]; if (!ch) return; const p = P[ch.idx[Math.floor(ch.idx.length / 2)]], [sx, sy] = view.toScreen(p.x, p.y);
        const t = `${netName(page, n)} ${N.netLength(W, n).len.toFixed(2)} mm`;
        ctx.fillStyle = 'rgba(13,14,15,0.75)'; ctx.fillRect(sx + 8, sy - 20, ctx.measureText(t).width + 8, 16);
        ctx.fillStyle = LAB.netColor(board, n); ctx.fillText(t, sx + 12, sy - 8);
      });
      if (s.hold && nd.taut) {
        const o = s.hold.part != null ? W.parts[s.hold.part] : P[s.hold.particle], [sx, sy] = view.toScreen(o.x, o.y);
        ctx.fillStyle = LAB.ACCENT; ctx.font = '700 13px "Roboto Condensed", sans-serif'; ctx.fillText('rope taut', sx + 14, sy + 4);
      }
    },
  });

  const page = window.LAB_PAGE;
  el('rmin').addEventListener('input', () => { const v = +el('rmin').value; el('rminv').textContent = v.toFixed(2); page.state.W.nd.rmin = v; N.wake(page.state.W); });
  el('serp').addEventListener('change', () => { page.state.W.nd.serp = el('serp').checked; N.wake(page.state.W); });
  el('extra').addEventListener('input', () => { const v = +el('extra').value; el('extrav').textContent = '+' + v.toFixed(1); N.setExtra(page.state.W, v); });
})();
