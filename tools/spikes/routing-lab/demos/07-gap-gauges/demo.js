// 07 gap-gauges: every gap between pads is a gate with a capacity; all nets are globally routed through the gates
// with negotiated congestion; drag parts and watch the gauges go from accent to grey.
(function () {
  'use strict';
  const G = LAB.geom;
  let CRIT = '#ff5a4a', WARN = '#e6c229'; const GREY = '#8a9099', GREY_HI = '#d8dbe0', GREY_LO = '#3d4248', PAD = '#5b626b', INK = '#eef0f2';
  const ACC = LAB.ACCENT;
  const $ = id => document.getElementById(id);

  const controls = `
    <div class="gg-checks">
      <label><input type="checkbox" id="gg-gauges" checked> gauges</label>
      <label><input type="checkbox" id="gg-corr" checked> corridors</label>
      <label><input type="checkbox" id="gg-rats"> ratsnest</label>
      <label><input type="checkbox" id="gg-planes"> plane nets</label>
    </div>
    <label>Track width <span id="gg-wv">0.25 mm</span></label><input type="range" id="gg-w" min="0.10" max="0.60" step="0.05" value="0.25">
    <label>Clearance <span id="gg-cv">0.20 mm</span></label><input type="range" id="gg-c" min="0.10" max="0.40" step="0.05" value="0.20">
    <label>Signal layers (crude) <span id="gg-lv">1</span></label><input type="range" id="gg-l" min="1" max="4" step="1" value="1">
    <label>Routing layer <select id="gg-layer"><option value="F.Cu">F.Cu</option><option value="B.Cu">B.Cu</option></select></label>
    <button class="ax-btn" id="gg-reopen">Reopen closed gates</button>
    <button class="ax-btn" id="gg-guess">Guess first</button>
    <div class="gg-guess" id="gg-guess-out">Guess first: hides the gauges, shows only the ratsnest, and you click the gap you think is the worst bottleneck.</div>
    <div class="gg-guess" id="gg-tally">guesses: 0 hits / 0 tries</div>
`;

  const page = LAB.page({
    num: '07', title: 'Gap gauges', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'The board as plumbing. Every gap between neighbouring pads is a gate that holds n tracks; all nets are globally routed through the gates, live while you drag. Each used gate shows a gauge: slots it holds, slots asked for, overflow in red.',
    assumption: 'With the ratsnest off, a capacity-against-demand gauge on each gap lets you find and fix the worst bottleneck before any trace exists, better than the ratsnest does.',
    tryThis: [
      'Drag C3 (the cap right of U1) 2.5 mm left and 1 mm up, against U1\'s top edge (courtyards touch, no overlap): total overflow goes 0 → 6 tracks and gates beside U1 turn red. Drag it back until they go grey. <b>R</b> rotates the hovered or held part. Press <b>Guess first</b> to test yourself against the ratsnest.',
      'Hover a gauge to list the nets asking for it; hover a pad to see its net\'s corridor. Click a gate to close it and watch its demand move elsewhere; a dashed red airwire means that connection is now blocked on this layer. Click again to reopen.',
      'Drop track width to 0.15 mm or raise clearance and watch capacities change; switch to esp32s3 and count the connections its QFN pins block on one layer (they need vias).',
    ],
    faked: [
      '<b>Gates</b>: edges of a Delaunay triangulation over pad centres on the routing layer plus points every ~1 mm along the board outline. Edges between two outline points are walls. Existing tracks, vias and zones are ignored.',
      '<b>Free gap g</b> (mm) = copper-to-copper distance between the two pad polygons (pad to outline point for edge gates; no extra edge clearance).',
      '<b>Capacity</b> (tracks) = max(0, floor((g − clr) / (w + clr))) × signal layers. The layer stepper just multiplies capacity: crude, it ignores vias and the cost of changing layers. A gate holding 0 tracks is a <b>wall</b> (infinite cost), the same as a gate you close.',
      '<b>Blocked connections</b> (count) = connections with no route through gates that hold at least one track on this layer; drawn as dashed red airwires. In practice they need a via, another layer or a neck-down; their length is left out of the global route total.',
      '<b>Demand</b> (tracks) = number of connections whose global route crosses the gate. Connections = per-net minimum spanning tree over pad centres on the routing layer. Plane nets (any net with a zone, e.g. GND) are left out unless toggled.',
      '<b>Global route</b>: Dijkstra over the dual graph (triangles), from any triangle touching the source pad to any touching the target, never crossing a gate of its own end pads. Cost per crossing = mm between gate midpoints × (1 + history) × (1 + pf × max(0, demand + 1 − capacity)); pf starts at 2 and grows ×1.5 per pass, history += 0.5 × overflow per pass (PathFinder). Fixed connection order, fresh state on every change, so the result is a pure function of placement, settings and closed gates (shipped numbers come from the same function, with no closed gates). Stops when a pass changes nothing (two passes if overflow remains) or at 24 passes; whenever overflow remains when it stops, the tile reads “not settled”. While a part is held only pass 1 runs, then the rest on release. A heuristic, not a proven minimum-overflow routing.',
      '<b>Global route length</b> (mm) = source pad centre → gap midpoints → target pad centre, summed over routed connections. <b>Straight</b> (mm) = the same routed connections as straight lines; blocked ones are left out of both (sub-line says “n of m conns”).',
      '<b>Courtyard overlaps</b> (pairs) = footprint pairs whose courtyard polygons cross or contain each other; drawn red. Gates between overlapping parts are not meaningful.',
      '<b>One layer of four</b>: shipped overflow and blocked counts on a 4-layer board are what the other layer and vias carry, not defects of the shipped board.',
      '<b>Guess first</b>: hides gauges, corridors and tiles, shows the ratsnest; you click a gap; rank = 1 + number of used gates with a larger (overflow, asked/holds) key. Hit = rank 1. Tally lives until the page reloads.',
      '<b>Gauge</b>: a bar across the free gap. Grey = asked &lt; holds, yellow (warning) = full, red (critical) = over; label “asked/holds full|over” (tracks) when zoomed in. The terracotta bracket marks the worst gate. Gates holding ≥ 6 with demand ≤ half are a thin grey line; walls (0 tracks) are a short dark tick.',
      '<b>Corridors</b> are sequences of gates, not geometry. Pads are their KiCad polygons; one layer at a time.',
    ],
    tiles: [
      { id: 'over', label: 'Overflow', unit: 'tracks', digits: 0, sub: 'shipped –' },
      { id: 'nover', label: 'Over capacity', unit: 'gates', digits: 0, sub: 'shipped –' },
      { id: 'worst', label: 'Worst gate', unit: 'asked / holds', sub: 'shipped –' },
      { id: 'glen', label: 'Global route', unit: 'mm', digits: 1, sub: 'shipped –' },
      { id: 'slen', label: 'Straight', unit: 'mm', digits: 1, sub: 'shipped –' },
      { id: 'blk', label: 'Blocked', unit: 'conns', digits: 0, sub: 'shipped –' },
      { id: 'ovl', label: 'Overlaps', unit: 'pairs', digits: 0, sub: 'shipped –' },
      { id: 'neg', label: 'Negotiation', sub: 'connections –' },
    ],
    controls,
    hint: 'drag a part · R: rotate · click a gate: close / reopen · hover: nets · right-drag: pan · wheel: zoom',
    onBoard(page) { init(page); },
    frame(page) { tick(page); },
    draw(page, ctx, view) { draw(page, ctx, view); },
    drag: {
      down(page, pt) {
        if (page.state.guess === 'ask') { const gi = hitGate(page, pt); if (gi >= 0) scoreGuess(page, gi); return true; }
        const st = page.state, gi = hitGate(page, pt), fi = LAB.hit.footprint(page.board, pt.x, pt.y);
        if (gi < 0 && fi < 0) return false;
        st.press = { gi, fi, px: pt.px, py: pt.py, last: pt, moved: false }; page.tip(null);
        return true;
      },
      move(page, pt) {
        const st = page.state, p = st.press; if (!p) return;
        if (!p.moved && Math.hypot(pt.px - p.px, pt.py - p.py) > 3) p.moved = true;
        if (!p.moved || p.fi < 0) return;
        st.held = p.fi;
        LAB.moveFootprint(page.board, p.fi, pt.x - p.last.x, pt.y - p.last.y); p.last = pt; st.dirty = true;
      },
      up(page) {
        const st = page.state, p = st.press; st.press = null; st.held = -1;
        if (p && !p.moved && p.gi >= 0) {
          const k = st.M.gates[p.gi].key;
          if (st.opts.closed.has(k)) st.opts.closed.delete(k); else st.opts.closed.add(k);
          st.dirty = true;
        }
      },
    },
    hover(page, pt) { hover(page, pt); },
  });

  // ---------- state ----------
  function init(page) {
    const st = page.state, b = page.board, old = page._ggOpts;
    st.opts = old ? Object.assign({}, old, { closed: new Set() }) : { layer: 'F.Cu', w: b.rules.track, clr: b.rules.clearance, nLayers: 1, planes: false, closed: new Set() };
    CRIT = LAB.css('critical') || CRIT; WARN = LAB.css('warning') || WARN;
    const tl = document.querySelector('.lab-tiles'); if (tl) tl.style.opacity = '';
    st.cache = new Map(); st.held = -1; st.hoverFp = -1; st.hoverGate = -1; st.hoverNet = 0;
    rebuildAll(page);
  }
  function rebuildAll(page) { const st = page.state; st.dirty = true; st.snapDirty = true; page._ggOpts = st.opts; }
  function optsFor(st) { return Object.assign({}, st.opts, { cache: st.cache }); }

  function tick(page) {
    const st = page.state; if (!st.opts) return;
    if (st.snapDirty) {
      st.snapDirty = false;
      const ship = LAB.loadBoard(page.boardName);
      const r = GG.solve(ship, Object.assign({}, st.opts, { closed: new Set(), cache: st.shipCache || (st.shipCache = new Map()) }));
      st.snap = r.m; st.snap.worstStr = worstStr(r.M, r.S, r.m); st.snap.ovl = overlaps(ship).pairs.length; setSubs(page);
    }
    let changed = false;
    if (st.dirty) {
      st.dirty = false;
      st.M = GG.build(page.board, optsFor(st)); st.S = GG.newState(st.M);
      changed = true;
    }
    // The answer at rest is GG.solve's: fresh state, fixed order, run to the stop rule. While a part is held only
    // pass 1 runs per frame (lower fidelity before frame rate); on release the same run continues to the stop rule,
    // which gives exactly the state a fresh full solve would.
    if (st.S && !st.S.done) { GG.step(st.M, st.S, page.dragging() ? 0 : null); changed = true; }
    if (changed) { st.m = GG.metrics(st.M, st.S); st.ovl = overlaps(page.board); setTiles(page); }
  }

  /** pairs of footprints whose courtyard polygons intersect or contain one another */
  function overlaps(b) {
    const F = b.footprints, pairs = [], fps = new Set();
    for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
      const a = F[i], c = F[j];
      if (a.bbox[0] > c.bbox[2] || c.bbox[0] > a.bbox[2] || a.bbox[1] > c.bbox[3] || c.bbox[1] > a.bbox[3]) continue;
      const A = a.courtyard, B = c.courtyard; let hit = G.pointInPoly(A[0][0], A[0][1], B) || G.pointInPoly(B[0][0], B[0][1], A);
      for (let p = 0, q = A.length - 1; !hit && p < A.length; q = p++) for (let k = 0, l = B.length - 1; k < B.length; l = k++)
        if (G.segsIntersect(A[q][0], A[q][1], A[p][0], A[p][1], B[l][0], B[l][1], B[k][0], B[k][1])) { hit = true; break; }
      if (hit) { pairs.push([i, j]); fps.add(i); fps.add(j); }
    }
    return { pairs, fps };
  }
  const worstStr = (M, S, m) => m.worst < 0 ? '0 / –' : `${S.occ[m.worst]} / ${M.gates[m.worst].cap}`;
  function setTiles(page) {
    const st = page.state, m = st.m, M = st.M, S = st.S;
    page.set('over', m.over); page.set('nover', m.nOver); page.set('worst', worstStr(M, S, m));
    page.set('glen', m.glen); page.set('slen', m.slen);
    $('tile-worst').style.color = m.worst >= 0 && S.occ[m.worst] > M.gates[m.worst].cap ? CRIT : '';
    page.set('blk', m.blocked.length); $('tile-blk').style.color = m.blocked.length ? CRIT : '';
    page.set('ovl', st.ovl.pairs.length); $('tile-ovl').style.color = st.ovl.pairs.length ? CRIT : '';
    // global and straight are summed over the same routed connections; say so when some are blocked
    const s0 = st.snap, part = (n, t) => n < t ? ` · ${n} of ${t} conns` : '';
    if (s0) for (const [id, v, sv] of [['glen', m.glen, s0.glen], ['slen', m.slen, s0.slen]]) {
      const sub = $('tile-' + id).closest('.ax-tile').querySelector('.ax-sub');
      sub.textContent = `shipped ${sv.toFixed(1)}` + (m.nRouted < m.nConn || s0.nRouted < s0.nConn ? ` · ${m.nRouted} of ${m.nConn} conns` + (s0.nRouted !== m.nRouted ? ` (shipped ${s0.nRouted})` : '') : ' mm'); sub.title = sub.textContent;
    }
    page.set('neg', !S.done ? 'pass 1 · part held' : m.over === 0 ? `settled · ${S.pass} passes` : 'not settled');
    $('tile-over').style.color = m.over > 0 ? CRIT : '';
    const sub = $('tile-neg').closest('.ax-tile').querySelector('.ax-sub');
    if (sub) sub.textContent = `${m.nConn} conns · ${S.pass} passes` + (S.done && m.over > 0 ? ` · overflow` : '') + (m.nClosed ? ` · ${m.nClosed} closed` : '');
    if (sub) sub.title = sub.textContent;
  }
  function setSubs(page) {
    const s = page.state.snap; if (!s) return;
    const put = (id, txt) => { const el = $('tile-' + id); const sub = el && el.closest('.ax-tile').querySelector('.ax-sub'); if (sub) sub.textContent = 'shipped ' + txt; };
    put('over', s.over + ' tracks (1 layer)'); put('nover', s.nOver + ' gates');
    put('worst', s.worstStr || '–'); put('blk', s.blocked.length + ' (1 layer)'); put('ovl', s.ovl + ' pairs'); if (page.state.m) setTiles(page);
  }

  // ---------- hit tests ----------
  function hitGate(page, pt) {
    const st = page.state, M = st.M; if (!M) return -1;
    const tol = 6 / page.view.scale; let best = -1, bd = tol;
    M.gates.forEach((g, gi) => {
      if (g.wall) return;
      const shown = st.S.occ[gi] > 0 || g.cap === 0 || g.closed;
      const d = G.distPointSeg(pt.x, pt.y, g.p[0], g.p[1], g.p[2], g.p[3]) * (shown ? 0.7 : 1);
      if (d < bd) { bd = d; best = gi; }
    });
    return best;
  }
  function hover(page, pt) {
    const st = page.state; if (!st.M) return;
    st.hoverFp = LAB.hit.footprint(page.board, pt.x, pt.y);
    const pi = LAB.hit.pad(page.board, pt.x, pt.y);
    const gi = pi >= 0 ? -1 : hitGate(page, pt);
    st.hoverGate = gi; st.hoverNet = pi >= 0 ? page.board.pads[pi].net : 0;
    const b = page.board, M = st.M, nn = n => (b.nets[n] && b.nets[n].name) || 'no net';
    if (gi >= 0) {
      const g = M.gates[gi], A = M.V[g.a], B = M.V[g.b], lab = v => v.kind === 'pad' ? `${b.pads[v.pi].ref}.${b.pads[v.pi].num}` : 'edge';
      const nets = [...new Set(st.m.gateConns[gi].map(ci => M.conns[ci].net))].map(nn);
      page.tip(`<b>${lab(A)} ↔ ${lab(B)}</b>${g.closed ? ' · <b style="color:' + INK + '">closed</b>' : ''}<br>free gap ${g.gap.toFixed(2)} mm · holds ${g.cap} · asked ${st.S.occ[gi]}` +
        (st.S.occ[gi] > g.cap ? ` · <span style="color:${CRIT}">over ${st.S.occ[gi] - g.cap}</span>` : '') +
        `<br>${nets.length ? nets.join(', ') : 'no net asks for it'}<br><span style="opacity:.6">click to ${g.closed ? 'reopen' : 'close'}</span>`, pt.px, pt.py);
    } else if (pi >= 0) {
      const p = b.pads[pi], n = st.M.conns.filter(c => c.net === p.net);
      let gates = 0; st.M.conns.forEach((c, ci) => { if (c.net === p.net && st.S.paths[ci]) gates += st.S.paths[ci].length; });
      page.tip(`${p.ref}.${p.num} · <b>${nn(p.net)}</b>` + (n.length ? `<br>${n.length} connection${n.length > 1 ? 's' : ''} · crosses ${gates} gates` + (st.m.blocked.some(ci => st.M.conns[ci].net === p.net) ? `<br><span style="color:${CRIT}">blocked on this layer: needs a via or another layer</span>` : '') : '<br>not routed here (plane net or single pad)'), pt.px, pt.py);
    } else page.tip(null);
  }

  // ---------- drawing ----------
  function draw(page, ctx, view) {
    const st = page.state, b = page.board, M = st.M, S = st.S, m = st.m;
    const hoverNets = new Set();
    if (st.hoverNet) hoverNets.add(st.hoverNet);
    if (M && st.hoverGate >= 0 && m) for (const ci of m.gateConns[st.hoverGate] || []) hoverNets.add(M.conns[ci].net);
    const side = st.opts ? st.opts.layer[0] : 'F';
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    LAB.draw.pads(ctx, view, b, { color: (p) => hoverNets.has(p.net) ? LAB.netColor(b, p.net) : (p.layers.some(l => l[0] === side) ? PAD : '#24272b') });
    LAB.draw.footprints(ctx, view, b, { selected: st.held, hover: st.hoverFp });
    if (st.ovl && st.ovl.fps.size) {
      ctx.strokeStyle = CRIT; ctx.lineWidth = view.px(2); ctx.fillStyle = 'rgba(255,90,74,0.10)';
      for (const fi of st.ovl.fps) { ctx.beginPath(); LAB.draw.polyPath(ctx, b.footprints[fi].courtyard); ctx.fill(); ctx.stroke(); }
    }
    if (!M || !S || !m) return;
    const asking = st.guess === 'ask';
    const show = id => asking ? id === 'gg-rats' : $(id) && $(id).checked;
    if (show('gg-rats')) {
      ctx.lineWidth = view.px(1); ctx.globalAlpha = 0.6;
      for (const c of M.conns) { ctx.strokeStyle = LAB.netColor(b, c.net); ctx.beginPath(); ctx.moveTo(M.V[c.s].x, M.V[c.s].y); ctx.lineTo(M.V[c.t].x, M.V[c.t].y); ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    // corridors: sequences of gate midpoints
    const corridor = (ci, width, alpha, color) => {
      const c = M.conns[ci], p = S.paths[ci]; if (!p) return;
      ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = view.px(width); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(M.V[c.s].x, M.V[c.s].y);
      for (const gi of p) ctx.lineTo(M.gates[gi].mx, M.gates[gi].my);
      ctx.lineTo(M.V[c.t].x, M.V[c.t].y); ctx.stroke(); ctx.globalAlpha = 1;
    };
    // every connection's corridor, always on and faint; hovered nets bold
    if (show('gg-corr')) M.conns.forEach((c, ci) => { if (!hoverNets.has(c.net)) corridor(ci, 2.5, hoverNets.size ? 0.12 : 0.32, LAB.netColor(b, c.net)); });
    if (hoverNets.size) M.conns.forEach((c, ci) => { if (hoverNets.has(c.net)) { corridor(ci, 12, 0.22, LAB.netColor(b, c.net)); corridor(ci, 2, 0.95, LAB.netColor(b, c.net)); } });

    // blocked connections: no path through gates that hold a track on this layer; straight airwire, dashed accent
    if (m.blocked.length) {
      ctx.strokeStyle = CRIT; ctx.lineWidth = view.px(1.5); ctx.setLineDash([view.px(5), view.px(4)]);
      ctx.beginPath(); for (const ci of m.blocked) { const c = M.conns[ci]; ctx.moveTo(M.V[c.s].x, M.V[c.s].y); ctx.lineTo(M.V[c.t].x, M.V[c.t].y); } ctx.stroke();
      ctx.setLineDash([]);
    }
    // gauges in screen space so they stay readable at any zoom
    view.screen(ctx);
    const gaugesOn = show('gg-gauges');
    if (asking) {   // guess mode: walls and closed marks only, so the picture is the ratsnest
      ctx.font = "500 12px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      const t = 'GUESS FIRST: click the gap you think is the worst bottleneck';
      ctx.fillStyle = 'rgba(13,14,15,0.9)'; ctx.fillRect(8, 8, ctx.measureText(t).width + 16, 22); ctx.fillStyle = ACC; ctx.fillText(t, 16, 13);
    }
    const stateCol = (d, cap) => d > cap ? CRIT : d === cap ? WARN : GREY_HI;
    const labels = [];
    M.gates.forEach((g, gi) => {
      if (g.wall) return;
      const d = S.occ[gi], [sx, sy] = view.toScreen(g.mx, g.my);
      if (sx < -20 || sy < -20 || sx > view.w + 20 || sy > view.h + 20) return;
      // bar across the gap: along the copper-to-copper segment, at least 10 px long
      let [ax, ay] = view.toScreen(g.p[0], g.p[1]), [bx, by] = view.toScreen(g.p[2], g.p[3]);
      let ux = bx - ax, uy = by - ay, L = Math.hypot(ux, uy);
      if (L < 1e-6) { const A = M.V[g.a], B = M.V[g.b]; ux = B.x - A.x; uy = B.y - A.y; L = Math.hypot(ux, uy) || 1; }
      ux /= L; uy /= L; let half = Math.max(5, Math.min(L, 24) / 2);
      const bar = (w, col) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(sx - ux * half, sy - uy * half); ctx.lineTo(sx + ux * half, sy + uy * half); ctx.stroke(); };
      if (g.closed) {
        bar(4, INK);
        ctx.strokeStyle = INK; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(sx - 5, sy - 5); ctx.lineTo(sx + 5, sy + 5); ctx.moveTo(sx + 5, sy - 5); ctx.lineTo(sx - 5, sy + 5); ctx.stroke();
      } else if (d > 0 && gaugesOn) {
        const roomy = g.cap >= 6 && d * 2 <= g.cap;
        if (roomy) { half = 5; ctx.globalAlpha = 0.7; bar(1.5, GREY); ctx.globalAlpha = 1; }
        else { const col = stateCol(d, g.cap), under = d < g.cap; bar(under ? 5 : 7, 'rgba(13,14,15,0.9)'); bar(under ? 2.5 : 4.5, under ? GREY : col); labels.push({ gi, d, cap: g.cap, sx, sy, k: (d - g.cap) * 100 + d / Math.max(g.cap, 0.5) }); }
      } else if (g.cap === 0 && gaugesOn) {
        ctx.strokeStyle = GREY_LO; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(sx - ux * 3, sy - uy * 3); ctx.lineTo(sx + ux * 3, sy + uy * 3); ctx.stroke();
      }
      if (gi === st.hoverGate) { ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.strokeRect(sx - 11, sy - 11, 22, 22); }
    });
    // asked/holds labels when zoomed in, most severe first, skipping any that would overlap
    if (gaugesOn && view.scale >= 16) {
      labels.sort((p, q) => q.k - p.k || p.gi - q.gi);
      ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const placed = [];
      for (const l of labels) {
        const txt = l.d + '/' + l.cap + (l.d > l.cap ? ' over' : l.d === l.cap ? ' full' : ''), w = ctx.measureText(txt).width + 6, h = 13, x = l.sx + 8, y = l.sy - 8 - h / 2;
        if (placed.some(r => x < r[0] + r[2] && r[0] < x + w && y < r[1] + r[3] && r[1] < y + h)) continue;
        placed.push([x, y, w, h]);
        const col = stateCol(l.d, l.cap);
        ctx.fillStyle = 'rgba(13,14,15,0.88)'; ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.fillStyle = col; ctx.fillText(txt, x + w / 2, y + h / 2 + 0.5);
      }
    }

    // your guess, after the reveal
    if (st.pick != null && st.pick >= 0 && st.pick < M.gates.length && !asking && gaugesOn) {
      const g = M.gates[st.pick], [sx, sy] = view.toScreen(g.mx, g.my);
      ctx.strokeStyle = ACC; ctx.lineWidth = 1.5; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.arc(sx, sy, 20, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(13,14,15,0.88)'; const t = 'YOUR PICK'; ctx.fillRect(sx - 24 - ctx.measureText(t).width - 6, sy - 7, ctx.measureText(t).width + 6, 14); ctx.fillStyle = ACC; ctx.fillText(t, sx - 27, sy);
    }
    // worst gate: bracket + label, findable at a glance
    if (m.worst >= 0 && gaugesOn && !asking) {
      const g = M.gates[m.worst], d = S.occ[m.worst], [sx, sy] = view.toScreen(g.mx, g.my), over = d > g.cap;
      const col = ACC, r = 16;
      ctx.strokeStyle = col; ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.moveTo(sx + ax * r, sy + ay * (r - 5)); ctx.lineTo(sx + ax * r, sy + ay * r); ctx.lineTo(sx + ax * (r - 5), sy + ay * r); }
      ctx.stroke();
      ctx.font = "500 11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const txt = `${over ? 'WORST GATE' : 'BUSIEST GATE'} ${d}/${g.cap}`;
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(13,14,15,0.85)'; ctx.fillRect(sx + r + 3, sy + r - 8, tw + 8, 16);
      ctx.fillStyle = col; ctx.fillText(txt, sx + r + 7, sy + r);
    }
    {
      const L = st.opts.layer, n = (b.layers || []).length, t = `one-layer model (${L}) of a ${n}-layer board: shipped overflow and blocked counts are what the other layer and vias carry`;
      ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillStyle = 'rgba(13,14,15,0.8)'; ctx.fillRect(6, view.h - 34, ctx.measureText(t).width + 6, 14); ctx.fillStyle = GREY; ctx.fillText(t, 9, view.h - 21);
    }
    view.board(ctx);
  }

  // ---------- guess first ----------
  function scoreGuess(page, gi) {
    const st = page.state, M = st.M, S = st.S, key = i => { const d = S.occ[i], c = M.gates[i].cap; return d <= 0 ? -Infinity : (d - c) * 1000 + d / Math.max(c, 0.5); };
    const used = []; M.gates.forEach((g, i) => { if (!g.wall && S.occ[i] > 0) used.push(i); });
    const kp = key(gi), rank = kp === -Infinity ? null : 1 + used.filter(i => key(i) > kp).length;
    const hit = rank === 1;
    const T = page._ggTally || (page._ggTally = { hits: 0, tries: 0 }); T.tries++; if (hit) T.hits++;
    st.guess = null; st.pick = gi; document.querySelector('.lab-tiles').style.opacity = '';
    const g = M.gates[gi];
    $('gg-guess-out').innerHTML = `your pick: ${S.occ[gi]}/${g.cap} (asked/holds), ` + (rank ? `rank ${rank} of ${used.length} used gates by overflow` : `no net asks for it (${used.length} gates in use)`) +
      ` · worst ${worstStr(M, S, st.m)}` + (hit ? ` · <b style="color:${ACC}">hit</b>` : ' · miss');
    $('gg-tally').textContent = `guesses: ${T.hits} hits / ${T.tries} tries`;
  }

  // ---------- controls ----------
  function wire() {
    const st = () => page.state;
    const num = (id, key, fmt) => {
      const el = $(id), out = $(id + 'v');
      const upd = () => { out.textContent = fmt(+el.value); st().opts[key] = +el.value; st().dirty = true; };
      el.addEventListener('input', upd);
      el.addEventListener('change', () => { upd(); st().snapDirty = true; });
    };
    num('gg-w', 'w', v => v.toFixed(2) + ' mm');
    num('gg-c', 'clr', v => v.toFixed(2) + ' mm');
    num('gg-l', 'nLayers', v => v.toFixed(0) + (v > 1 ? ' (× cap)' : ''));
    $('gg-layer').addEventListener('change', e => { st().opts.layer = e.target.value; rebuildAll(page); });
    $('gg-planes').addEventListener('change', e => { st().opts.planes = e.target.checked; rebuildAll(page); });
    $('gg-guess').addEventListener('click', () => {
      const s = st(); s.guess = 'ask'; s.pick = null; page.tip(null);
      document.querySelector('.lab-tiles').style.opacity = '0.08';
      $('gg-guess-out').textContent = 'Click the gap on the board you think is the worst bottleneck. Tiles are hidden until you pick.';
    });
    const T0 = page._ggTally; if (T0) $('gg-tally').textContent = `guesses: ${T0.hits} hits / ${T0.tries} tries`;
    $('gg-reopen').addEventListener('click', () => { st().opts.closed.clear(); rebuildAll(page); });
    window.addEventListener('keydown', e => {
      if ((e.key === 'r' || e.key === 'R') && !e.metaKey && !e.ctrlKey && !(e.target && (e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && e.target.type === 'text')))) {
        const s = st(), fi = s.held >= 0 ? s.held : s.hoverFp; if (fi < 0) return;
        LAB.rotateFootprint(page.board, fi, 90); s.dirty = true;
      }
    });
    // board switch keeps the sliders' values
    const syncSliders = () => { const o = st().opts; $('gg-w').value = o.w; $('gg-c').value = o.clr; $('gg-l').value = o.nLayers; $('gg-layer').value = o.layer; $('gg-planes').checked = o.planes; };
    syncSliders();
  }
  wire();

})();
