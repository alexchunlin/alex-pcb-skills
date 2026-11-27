// 02 shove-all: draw a trace by hand; its head shoulders traces aside, and traces push the parts behind them.
(function () {
  'use strict';
  const SH = window.Shove, BC = window.BodiesCore;
  const ink = () => LAB.css('ink') || '#d8dbe0';

  function sync(page) {
    const S = page.state.S; if (!S) return;
    const st = SH.stats(S);
    page.set('clr', st.clr);
    page.set('left', st.left + ' of ' + S.rip.length);
    page.set('len', st.len);
    page.set('moved', st.moved);
    page.set('disp', st.total);
    page.set('maxd', st.max > 0.005 ? st.max.toFixed(2) + ' mm · ' + st.maxRef : '–');
    page.set('rb', st.rolled);
    page.state.wires = SH.airwires(S);
    const msg = document.getElementById('s02-msg'); if (msg && msg.textContent !== S.msg) msg.textContent = S.msg || '';
    const nets = document.getElementById('s02-nets');
    if (nets) {
      const html = S.rip.map(n => `<span style="color:${LAB.netColor(S.board, n)}">${S.board.nets[n].name}</span> ${SH.netOpen(S, n) ? 'open' : 'routed'}`).join(' · ');
      if (nets.innerHTML !== html) nets.innerHTML = html;
    }
  }

  function chainPath(ctx, W, c) {
    ctx.beginPath(); const P = W.P;
    ctx.moveTo(P[c.idx[0]].x, P[c.idx[0]].y);
    for (let k = 1; k < c.idx.length; k++) ctx.lineTo(P[c.idx[k]].x, P[c.idx[k]].y);
  }

  const page = LAB.page({
    num: '02', title: 'Shove-all', stream: 'A bodies', board: 'qwiic', boards: ['qwiic'],
    idea: 'KiCad push-and-shove treats parts as walls. Here everything yields: the trace you draw shoulders other traces aside, and when they run out of room the parts behind them slide too, the cheap ones first.',
    assumption: 'With parts yielding, you finish routes you would otherwise stop and re-place for, and the part moves it makes are ones you would keep. After routing the ripped-up nets: would you keep the displaced placement?',
    tryThis: ['Seeded route: press on R1.2 (purple SDA pad on top of R1), drag up-left into C3 (about 2.5 mm up and left, through the GND and 3V3 traces), then up-right to J2.3 (purple pad on J2) and release inside its accent ring. The trace commits and C3 stays shoved about 1.5 to 3.5 mm, with its KiCad ghost dashed behind it.',
      'Any pad with a dashed airwire starts a trace; the head follows the path you draw, and every valid destination shows an accent snap ring at its live position (release within 0.6 mm of the pad, or let the head reach it).',
      'Push the head into a connector (pinned): it stalls and the loaded contacts light up in accent. Click a part to pin or unpin it; drag a part to shove with it.'],
    faked: [
      'One trace layer at a time: the new trace runs on the first copper layer of the pad it starts from (F.Cu here). No via insertion. Pours and zones are dropped.',
      'Parts translate only, never rotate. Collision shape is the convex hull of the courtyard.',
      'Weights are a made-up cost-to-move scale, not mass: inverse weight pinned 0, connectors, holes and test points 0, ICs 0.5, passives 1, trace particles 4, vias 0.5. Parts yield to traces at 0.4 of that (partYield). The head is driven 0.1 mm per solver step, several steps per frame while it lags the cursor, and has inverse weight 0.02 in the solve, so heavy things slow it.',
      'A short stub and its via move rigidly with their part: a trace under 2.5 mm from a pad to a via that nothing else joins (a ground or power drop beside a capacitor) rides with the part, and copper pressing on it pushes the part (scaled by partYield). An existing trace whose ends are pushed more than 0.15 mm closer than drawn goes slack and pulls taut instead of buckling.',
      'Existing traces keep their drawn shape and spring back when the pressure goes (a shape-keeping Laplacian spring); they are not pulled taut like rubber bands.',
      'The ripped-up nets (SDA, PU_SDA, PU_SCL) were chosen because they are single-layer (F.Cu only) in the shipped board. The other signal nets need vias, which this demo cannot place, so on one layer they are blocked by topology, not by room.',
      'The dense esp32s3 board is left out: routing on it was not play-tested with this solver, so it is not shown.',
      'Parts can have a weak spring to their KiCad position (0.4 % of the offset per solver iteration). It is off by default so a shove stays put and can be read; turn it on below to watch parts drift back. A spring blocked by copper retries 3 times, then sleeps until you touch the board again; those idle retries are not counted as roll-backs.',
      'A short stub and its via move rigidly with their part: a trace under 2.5 mm from a pad to a via that nothing else joins (a ground or power drop beside a capacitor) rides with the part, and copper pressing on it pushes the part (scaled by partYield). An existing trace whose ends are pushed more than 0.15 mm closer than drawn goes slack and pulls taut instead of buckling.',
      'Existing traces keep their drawn shape with a Laplacian spring and bend smoothly when pushed; the committed trace relaxes as a taut band, then keeps its shape.',
      'Min clearance (mm) is measured independently every substep: copper to copper between different nets on a shared layer, plus courtyard overlap. When a step fails, the driver is held where it is and the solver gets up to 6 more steps, measured after each; only if it still fails is the step rolled back to the last legal state. "Rolled-back steps" counts those real roll-backs. Floor = clearance at load − 0.002 mm (0.198 mm).',
      'Displacement (mm) = distance of each part centre from its KiCad position. "Parts moved" counts parts moved more than 0.05 mm.',
      'Accent lines on a stall are the solver contacts carrying load in the last iteration; line width is a pressure proxy = penetration corrected, mm. The stall label names pinned parts or the board edge in that set, or the pair the measurement flagged.',
      'Any-angle geometry. Moving a part ignores assembly, thermal and mechanical constraints other than pinning.'],
    tiles: [
      { id: 'clr', label: 'Min clearance', unit: 'mm', digits: 3, sub: 'measured · rule 0.200 · floor 0.198' },
      { id: 'left', label: 'Nets left to route', sub: 'ripped-up nets still open' },
      { id: 'len', label: 'Trace in hand', unit: 'mm', digits: 1 },
      { id: 'moved', label: 'Parts moved', digits: 0, sub: '> 0.05 mm' },
      { id: 'disp', label: 'Total part displacement', unit: 'mm', digits: 2 },
      { id: 'maxd', label: 'Largest displacement' },
      { id: 'rb', label: 'Rolled-back steps', digits: 0 },
    ],
    controls: `<div class="lab-row"><label><input type="checkbox" id="s02-weights"> Weights view (fill density = cost to move)</label></div>
      <div class="lab-row"><label><input type="checkbox" id="s02-spring"> Parts spring back to their KiCad position (off by default, so a shove stays where you can read it)</label></div>
      <p class="ax-sub" id="s02-nets"></p>
      <p class="ax-sub" id="s02-exempt"></p>
      <p class="ax-sub" id="s02-msg" style="color:${LAB.ACCENT}"></p>`,
    hint: 'drag from a pad with an airwire: route · drag a part: shove · click a part: pin/unpin · right-drag: pan · wheel: zoom',
    onBoard(page) {
      const S = SH.create(page.board, LAB, page.boardName);
      page.state.S = S;
      S.spring = document.getElementById('s02-spring') ? document.getElementById('s02-spring').checked : true;
      const ex = document.getElementById('s02-exempt');
      if (ex) ex.textContent = `Exempt net pairs (already under the rule in the shipped board, skipped by solver and measurement): ${S.W.exemptList.length}`;
      sync(page);
    },
    frame(page) {
      const S = page.state.S; if (!S) return;
      SH.frame(S, 12, () => performance.now());
      sync(page);
    },
    drag: {
      down(page, pt) {
        const S = page.state.S; if (!S) return false; page.tip(null);
        if (S.chain) SH.cancel(S);
        const pi = SH.padAt(S, pt.x, pt.y, pd => S.rip.includes(pd.net) && SH.netOpen(S, pd.net));
        if (pi >= 0) { SH.startTrace(S, pi); SH.aim(S, pt.x, pt.y); page.state.mode = 'trace'; return true; }
        const fi = SH.partAt(S, pt.x, pt.y);
        if (fi >= 0) { page.state.mode = 'part'; page.state.part = fi; page.state.down = pt; page.state.movedPx = 0; page.state.grabbed = false; return true; }
        return false;
      },
      move(page, pt) {
        const S = page.state.S, st = page.state;
        if (st.mode === 'trace') SH.aim(S, pt.x, pt.y);
        else if (st.mode === 'part') {
          st.movedPx = Math.max(st.movedPx, Math.hypot(pt.px - st.down.px, pt.py - st.down.py));
          if (!st.grabbed && st.movedPx > 4) { const p = S.W.parts[st.part]; st.off = [p.x - st.down.x, p.y - st.down.y]; SH.grab(S, st.part); st.grabbed = true; }
          if (st.grabbed) SH.aimPart(S, pt.x + st.off[0], pt.y + st.off[1]);
        }
      },
      up(page, pt) {
        const S = page.state.S, st = page.state; page.tip(null); st.hover = -1;
        if (st.mode === 'trace') SH.release(S, pt.x, pt.y);
        else if (st.mode === 'part') { if (st.grabbed) SH.drop(S); else SH.togglePin(S, st.part); }
        st.mode = null;
      },
    },
    hover(page, pt) {
      const S = page.state.S; if (!S) return;
      const pi = SH.padAt(S, pt.x, pt.y);
      if (pi >= 0) {
        const pd = S.W.pads[pi], n = S.board.nets[pd.net];
        const open = S.rip.includes(pd.net) && SH.netOpen(S, pd.net);
        page.tip(`${SH.padName(S, pi)} · ${n && n.name || 'no net'}${open ? ' · drag to route' : ''}`, pt.px, pt.py); page.state.hover = pd.part; return;
      }
      const fi = SH.partAt(S, pt.x, pt.y); page.state.hover = fi;
      if (fi >= 0) {
        const p = S.W.parts[fi], d = Math.hypot(p.x - p.x0, p.y - p.y0);
        page.tip(`${p.ref} · ${p.pinned ? 'pinned' : 'inverse weight ' + p.wt} · moved ${d.toFixed(2)} mm · click: ${p.pinned ? 'unpin' : 'pin'}`, pt.px, pt.py);
      } else page.tip(null);
    },
    draw(page, ctx, view) {
      const S = page.state.S; if (!S) return;
      const W = S.W, board = page.board, P = W.P, wv = document.getElementById('s02-weights');
      view.board(ctx);
      LAB.draw.outline(ctx, view, board);
      // ghosts: KiCad positions of moved parts, with a line to where each part is now
      W.parts.forEach(p => {
        const d = Math.hypot(p.x - p.x0, p.y - p.y0); if (d < 0.02) return;
        ctx.beginPath(); LAB.draw.polyPath(ctx, p.hull.map(q => [q[0] + p.x0, q[1] + p.y0]));
        ctx.setLineDash([view.px(3), view.px(3)]); ctx.strokeStyle = 'rgba(216,219,224,0.35)'; ctx.lineWidth = view.px(1); ctx.stroke(); ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(p.x0, p.y0); ctx.lineTo(p.x, p.y); ctx.strokeStyle = 'rgba(216,219,224,0.6)'; ctx.lineWidth = view.px(1.2); ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x0, p.y0, view.px(2), 0, 7); ctx.fillStyle = 'rgba(216,219,224,0.6)'; ctx.fill();
      });
      // parts: hulls; weights view fills by cost to move
      W.parts.forEach((p, i) => {
        const h = p.wh || BC.worldHull(p);
        ctx.beginPath(); LAB.draw.polyPath(ctx, h);
        if (wv && wv.checked) { const a = p.w === 0 ? 0.42 : p.wt <= 0.2 ? 0.24 : 0.07; ctx.fillStyle = `rgba(216,219,224,${a})`; ctx.fill(); }
        const sel = S.held === p, hov = i === page.state.hover;
        ctx.strokeStyle = sel ? LAB.ACCENT : hov ? '#d8dbe0' : (p.side === 'B' ? '#4a4f56' : '#6b7178');
        ctx.lineWidth = view.px(p.pinned ? 2 : sel || hov ? 1.6 : 0.8);
        if (p.side === 'B') ctx.setLineDash([view.px(3), view.px(3)]);
        ctx.stroke(); ctx.setLineDash([]);
      });
      // copper: back layers first, chains as round-capped strokes of their real width
      const order = [3, 2, 1, 0];
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const li of order) {
        W.chains.forEach(c => {
          if (c.layer !== li) return;
          ctx.globalAlpha = li === 0 ? 0.92 : 0.45;
          ctx.strokeStyle = LAB.netColor(board, c.net); ctx.lineWidth = c.r * 2; chainPath(ctx, W, c); ctx.stroke();
        });
      }
      ctx.globalAlpha = 1;
      P.forEach(p => {
        if (!p.alive || p.kind !== 'via') return;
        ctx.fillStyle = LAB.netColor(board, p.net); ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
        ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.5, 0, 7); ctx.fill();
      });
      W.pads.forEach((pd, i) => {
        const front = pd.mask & 1;
        ctx.globalAlpha = front ? 1 : 0.45;
        ctx.fillStyle = LAB.netColor(board, pd.net); ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.fill();
        const bp = board.pads[i]; if (bp && bp.drill) { ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(pd.x, pd.y, bp.drill / 2, 0, 7); ctx.fill(); }
      });
      ctx.globalAlpha = 1;
      // airwires of the ripped nets
      if (page.state.wires) {
        ctx.lineWidth = view.px(1.6); ctx.setLineDash([view.px(5), view.px(3)]);
        for (const w of page.state.wires) {
          ctx.strokeStyle = LAB.netColor(board, w.net); ctx.beginPath(); ctx.moveTo(w.ax, w.ay); ctx.lineTo(w.bx, w.by); ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const w of page.state.wires) for (const [x, y] of [[w.ax, w.ay], [w.bx, w.by]]) {
          ctx.beginPath(); ctx.arc(x, y, view.px(4), 0, 7); ctx.strokeStyle = LAB.netColor(board, w.net); ctx.lineWidth = view.px(1.5); ctx.stroke();
        }
      }
      // the trace in hand: head ring, and a thin lead to the cursor when the head lags
      if (S.chain) {
        const h = P[S.head], d = S.driver;
        ctx.beginPath(); ctx.arc(h.x, h.y, h.r + view.px(3), 0, 7); ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1.5); ctx.stroke();
        if (d && Math.hypot(d.tx - h.x, d.ty - h.y) > 0.2) {
          ctx.setLineDash([view.px(4), view.px(4)]); ctx.beginPath(); ctx.moveTo(h.x, h.y); ctx.lineTo(d.tx, d.ty); ctx.strokeStyle = 'rgba(226,104,60,0.6)'; ctx.lineWidth = view.px(1); ctx.stroke(); ctx.setLineDash([]);
        }
        // snap rings: every valid destination at its live position; release (or a head) inside the ring picks it
        for (const i of SH.targets(S)) {
          const pd = W.pads[i], on = i === S.pending;
          ctx.beginPath(); LAB.draw.polyPath(ctx, pd.wp); ctx.lineJoin = 'round';
          ctx.strokeStyle = on ? 'rgba(226,104,60,0.55)' : 'rgba(226,104,60,0.25)'; ctx.lineWidth = SH.SNAP * 2; ctx.stroke();
          ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(on ? 2.5 : 1.5); ctx.stroke();
        }
      }
      // stall: loaded contacts in accent, width by load
      if (S.stall > 2 && S.stallInfo) {
        const I = S.stallInfo; ctx.strokeStyle = LAB.ACCENT; ctx.fillStyle = LAB.ACCENT;
        for (const c of I.contacts) {
          ctx.globalAlpha = 0.9; ctx.lineWidth = view.px(2 + Math.min(4, c.pen * 80));
          ctx.beginPath(); ctx.moveTo(c.ax, c.ay); ctx.lineTo(c.x, c.y); ctx.lineTo(c.bx, c.by); ctx.stroke();
          ctx.beginPath(); ctx.arc(c.x, c.y, view.px(3 + Math.min(4, c.pen * 80)), 0, 7); ctx.fill();
        }
        W.parts.forEach(p => {
          if (!(p.w === 0 && p !== S.held)) return;
          if (!I.contacts.some(c => c.refA === p.ref || c.refB === p.ref) && !(I.who || '').includes(p.ref)) return;
          ctx.beginPath(); LAB.draw.polyPath(ctx, p.wh || BC.worldHull(p)); ctx.lineWidth = view.px(2.5); ctx.stroke();
        });
        if (I.at) { ctx.beginPath(); ctx.arc(I.at[0], I.at[1], view.px(7), 0, 7); ctx.lineWidth = view.px(1.5); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      // labels
      view.screen(ctx); ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      W.parts.forEach(p => {
        const [sx, sy] = view.toScreen(p.x, p.y);
        ctx.fillStyle = S.held === p ? LAB.ACCENT : 'rgba(216,219,224,0.8)'; ctx.fillText(p.ref + (p.pinned ? ' ⊗' : ''), sx, sy);
      });
      function label(text, sx, sy, color) {
        ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        const w = ctx.measureText(text).width; ctx.fillStyle = 'rgba(13,14,15,0.85)'; ctx.fillRect(sx - 3, sy - 8, w + 6, 16);
        ctx.fillStyle = color; ctx.fillText(text, sx, sy);
      }
      // stall label at the driver
      if (S.stall > 2 && S.stallInfo && S.driver) {
        const at = S.driver.kind === 'head' ? P[S.head] : S.held, [sx, sy] = view.toScreen(at.x, at.y);
        label('stalled: ' + S.stallInfo.who, sx + 14, sy + 16, LAB.ACCENT);
      }
      // min clearance marker
      const m = S.mGood;
      if (m && m.at) {
        const [sx, sy] = view.toScreen(m.at[0], m.at[1]);
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(sx, sy, 9, 0, 7); ctx.stroke();
        label(`min ${m.clr.toFixed(3)} mm`, sx + 12, sy - 14, LAB.ACCENT);
      }
      view.board(ctx);
    },
  });
  const spring = document.getElementById('s02-spring');
  spring.addEventListener('change', () => { const S = page.state.S; if (S) { S.spring = spring.checked; S.awake = 60; S.idleRej = 0; } });
})();
