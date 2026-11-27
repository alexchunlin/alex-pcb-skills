// 16 node-graph: the layout is a program. Board view on top, node editor below; the board is whatever the graph evaluates to.
(function () {
  'use strict';
  const S = { graph: NG.defaultGraph(), base: null, last: null, coarse: false, dirty: true, gen: 0, ghost: false, loads: 0,
    hl: null, drag: null, hover: -1, orig: null, origStats: null, wires: [], stats: null, err: null, editor: null, seen: new Set(), sweep: null, boardName: 'qwiic' };

  function tileSub(id, text) {
    const t = document.getElementById('tile-' + id); if (!t) return;
    const s = t.closest('.ax-tile').querySelector('.ax-sub'); if (s) s.textContent = text;
  }

  /** apply a Layout to a board and measure it; returns stats + unrouted airwires */
  function metrics(L, board, count) {
    const tracks = NG.apply(board, S.base, L);
    const geo = NG.realize(S.base, L.parts);
    const m = NG.measure(geo, tracks, board.vias, geo.box, geo.side);
    const all = NG.routable(S.base), wires = [];
    let unrouted = 0;
    for (const n of all) {
      if (L.routes && L.routes.routedNets.has(n)) continue;
      unrouted++;
      if (L.routes && L.routes.failed.has(n)) wires.push(...L.routes.unrouted.filter(w => w.net === n));
      else wires.push(...NG.mstOf(S.base, geo, n));
    }
    // distinct-layout hash: part positions (0.01 mm) + per-route lengths (0.1 mm)
    let h = 0; const mix = v => { h = (Math.imul(h ^ v, 2654435761) + 0x9e3779b9) | 0; };
    for (const f of S.base.fps) { const P = L.parts[f.ref]; mix(Math.round(P.x * 100)); mix(Math.round(P.y * 100)); mix(P.rot | 0); }
    if (L.routes) for (const r of L.routes.routes) { let len = 0; for (let i = 1; i < r.pts.length; i++) len += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]); mix(r.net); mix(Math.round(len * 10)); }
    if (count) S.seen.add(S.boardName + ':' + h);
    return { len: m.len, vias: m.vias, unrouted, nets: all.length, ovl: m.overlaps, outside: m.outside, clr: m.minClr, tracks: tracks.length, wires, grid: L.routes ? L.routes.grid : null, routed: !!L.routes };
  }

  function regen(page) {
    if (!S.base) return;
    S.dirty = false;
    const t0 = performance.now(); S.gen++;
    const ctx = { base: S.base, boardKey: S.boardKey, coarse: S.coarse, gen: S.gen };
    const r = NG.evaluate(S.graph, ctx);
    const flash = new Set(S.graph.nodes.filter(n => n.st.used && n.st.ok && !n.st.cached).map(n => n.id));
    if (r.ok && r.layout && r.layout.parts) {
      const L = r.layout; S.last = L; S.err = null;
      const st = metrics(L, page.board, !S.coarse); // count alternatives only at release / commit, not every scrub frame
      S.wires = st.wires; st.ms = performance.now() - t0; st.coarse = S.coarse; S.stats = st;
      page.set('len', st.len); page.set('vias', st.vias); page.set('unr', st.unrouted); page.set('ovl', st.ovl + st.outside);
      tileSub('ovl', `${st.outside} outside outline · orig ${S.origStats.ovl}`);
      const ce = document.getElementById('tile-clr');
      if (!st.tracks) { page.set('clr', '–'); ce.style.color = ''; }
      else if (st.clr < 0) { page.set('clr', `−${(-st.clr).toFixed(2)} overlap`); ce.style.color = 'var(--ax-critical)'; }
      else { page.set('clr', st.clr); ce.style.color = ''; }
      page.set('ms', st.ms);
      tileSub('unr', `of ${st.nets} · GND on plane`);
      tileSub('ms', L.routes ? (S.coarse ? `scrub · ${L.routes.grid.toFixed(2)} mm grid` : `${L.routes.grid.toFixed(2)} mm grid`) : 'no Route node');
    } else {
      const n = r.errNode; S.err = n ? `${NG.TYPES[n.type].title}: ${n.st.err}` : (r.err || 'graph error');
    }
    page.set('alt', S.seen.size);
    if (S.editor) {
      S.editor.refresh(ctx, flash);
      const st = S.stats;
      S.editor.status(S.err ? `<b>⚠ ${S.err}</b>`
        : st ? `<em>${st.ms.toFixed(1)} ms</em> · ${flash.size}/${S.graph.nodes.filter(n => n.st.used).length} nodes recomputed` : '');
      if (S.hlNode != null) S.hl = selectionOf(NG.byId(S.graph, S.hlNode));
    }
    banner();
  }

  // ---------- parameter sweep: 7 layouts across one number field, one evaluation per frame ----------
  function sweepValues(n, q) {
    let lo = q.min, hi = q.sweepMax != null ? q.sweepMax : q.max;
    if (q.sweepRel) { lo = Math.max(q.min, n.params[q.key] - q.sweepRel); hi = Math.min(q.max, n.params[q.key] + q.sweepRel); }
    const out = [];
    for (let i = 0; i < 7; i++) out.push(+(Math.round((lo + (hi - lo) * i / 6) / q.step) * q.step).toFixed(4));
    // the current value is always one of the seven, so it can be outlined and compared
    const cur = +n.params[q.key]; let k = 0; out.forEach((v, i) => { if (Math.abs(v - cur) < Math.abs(out[k] - cur)) k = i; }); out[k] = cur;
    return [...new Set(out)].sort((a, b) => a - b);
  }
  function startSweep(n, q) {
    const vals = sweepValues(n, q);
    S.sweep = { node: n.id, q, vals, i: 0, res: [], board: LAB.loadBoard(S.boardName), cur: n.params[q.key] };
    S.editor.sweepOn = { id: n.id, key: q.key };
    const strip = document.getElementById('ng-strip');
    strip.classList.add('show');
    strip.querySelector('.ng-strip-h span').innerHTML = `Sweep <b>${NG.TYPES[n.type].title} → ${q.label}</b> · ${vals.length} layouts · ★ best = shortest with 0 unrouted, 0 overlaps, inside outline, clr ≥ rule · outlined: current · click one to use it`;
    strip.querySelector('.ng-thumbs').innerHTML = vals.map((v, i) => `<div class="ng-thumb" data-i="${i}"><canvas></canvas><div class="ng-wait">evaluating…</div><div class="ng-cap"><span class="val">${fmtVal(q, v)}</span></div></div>`).join('');
    document.querySelector('.lab-main').classList.add('sweeping');
    S.editor.toast(`sweeping ${q.label}: ${vals.length} layouts`);
    S.editor.refresh();
  }
  const fmtVal = (q, v) => (+v).toFixed(q.digits != null ? q.digits : (q.step < 0.1 ? 2 : 1)) + (q.unit ? (q.unit === '°' ? '°' : ' ' + q.unit) : '');
  function sweepStep(page) {
    const sw = S.sweep; if (!sw || sw.i >= sw.vals.length) return;
    const n = NG.byId(S.graph, sw.node); if (!n) { closeSweep(); return; }
    const v = sw.vals[sw.i], keep = n.params[sw.q.key];
    n.params[sw.q.key] = v;
    S.gen++;
    const r = NG.evaluate(S.graph, { base: S.base, boardKey: S.boardKey, coarse: false, gen: S.gen });
    n.params[sw.q.key] = keep;
    const el = document.querySelector(`.ng-thumb[data-i="${sw.i}"]`);
    if (r.ok && r.layout && r.layout.parts) {
      const st = metrics(r.layout, sw.board, true); st.v = v; sw.res[sw.i] = st;
      drawThumb(el.querySelector('canvas'), sw.board, st.wires);
      el.querySelector('.ng-wait').remove();
      el.querySelector('.ng-cap').innerHTML = `<span class="val">${fmtVal(sw.q, v)}</span><br>${st.len.toFixed(1)} mm · ${st.vias} vias<br><span class="${st.unrouted ? 'bad' : ''}">${st.unrouted} unrouted</span> · <span class="${st.tracks && st.clr < S.base.board.rules.clearance - 1e-6 ? 'bad' : ''}">clr ${st.tracks ? st.clr.toFixed(2) + ' mm' : '–'}</span>${st.ovl + st.outside ? ` · <span class="bad">${st.ovl + st.outside} ovl</span>` : ''}`;
      // snapshot for the hover preview on the main board (apply() makes fresh arrays each time, so references are safe)
      st.snap = { tracks: sw.board.tracks, vias: sw.board.vias, cy: sw.board.footprints.map(f => f.courtyard) };
    } else { el.querySelector('.ng-wait').textContent = 'graph error'; sw.res[sw.i] = null; }
    sw.i++;
    if (sw.i >= sw.vals.length) finishSweep(page);
    page.set('alt', S.seen.size);
  }
  function finishSweep(page) {
    const sw = S.sweep; let best = -1; const rule = S.base.board.rules.clearance - 1e-6;
    // clean = 0 unrouted, 0 courtyard overlaps, nothing outside the outline, clearance >= rule; best = shortest clean
    sw.res.forEach((st, i) => { if (st && st.unrouted === 0 && st.ovl === 0 && st.outside === 0 && st.tracks && st.clr >= rule && (best < 0 || st.len < sw.res[best].len)) best = i; });
    if (best >= 0) document.querySelector(`.ng-thumb[data-i="${best}"]`).insertAdjacentHTML('beforeend', `<span class="ng-best">★</span>`);
    else document.querySelector('.ng-strip-h span').insertAdjacentHTML('beforeend', ' · <b style="color:var(--ax-warning)">no clean layout in this range</b>');
    markCurrent();
    S.dirty = true; // restore caches and node states for the live value
  }
  function markCurrent() {
    const sw = S.sweep; if (!sw) return; const n = NG.byId(S.graph, sw.node); if (!n) return;
    document.querySelectorAll('.ng-thumb').forEach(t => t.classList.toggle('cur', Math.abs(sw.vals[+t.dataset.i] - n.params[sw.q.key]) < 1e-9));
  }
  function closeSweep() {
    S.sweep = null; S.preview = null; if (S.editor) { S.editor.sweepOn = null; S.editor.refresh(); }
    document.getElementById('ng-strip').classList.remove('show'); document.querySelector('.lab-main').classList.remove('sweeping');
  }
  function drawThumb(cv, b, wires) {
    const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
    const ctx = cv.getContext('2d'), bb = b.bbox, bw = bb[2] - bb[0], bh = bb[3] - bb[1];
    const sc = Math.min(r.width / (bw * 1.08), r.height / (bh * 1.08)), ox = r.width / 2 - (bb[0] + bw / 2) * sc, oy = r.height / 2 - (bb[1] + bh / 2) * sc;
    const view = { scale: sc, ox, oy, dpr, w: r.width, h: r.height, px: n => n / sc, board(c) { c.setTransform(sc * dpr, 0, 0, sc * dpr, ox * dpr, oy * dpr); return c; }, screen(c) { c.setTransform(dpr, 0, 0, dpr, 0, 0); return c; }, toScreen: (x, y) => [x * sc + ox, y * sc + oy] };
    LAB.draw.board(ctx, view, b, { zones: false, footprints: false });
    ctx.strokeStyle = LAB.css('critical'); ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(3), view.px(2)]);
    ctx.beginPath(); for (const w of wires) { ctx.moveTo(w.ax, w.ay); ctx.lineTo(w.bx, w.by); } ctx.stroke(); ctx.setLineDash([]);
  }

  function banner() {
    const b = document.getElementById('ng-banner'); if (!b) return;
    let h = '<span>GND is not routed: inner plane by via on the real board</span>';
    if (S.err) h += `<span class="bad">graph error at ${S.err.replace(/</g, '&lt;')} · showing last good output</span>`;
    if (S.stats && S.stats.unrouted && S.boardName === 'qwiic') h += `<span class="bad">${S.stats.unrouted} unrouted net${S.stats.unrouted > 1 ? 's' : ''}: dashed airwires</span>`;
    if (S.coarse && S.stats && S.stats.grid) h += `<span class="live">scrubbing: ${S.stats.grid.toFixed(2)} mm grid${S.stats.grid > 0.26 ? ', refines on release' : ''}</span>`;
    if (S.ghost) h += '<span class="live">ghost: original KiCad board</span>';
    if (S.boardName !== 'qwiic' && S.stats && S.stats.unrouted) h += `<span class="bad">sequential grid router is the limit here, not the graph: ${S.stats.unrouted} nets unrouted (dashed airwires)</span>`;
    b.innerHTML = h;
  }

  function origStats(page) {
    const ob = LAB.loadBoard(page.boardName), geo = NG.realize(S.base, NG.originalLayout(S.base).parts);
    // like for like: only the nets the Route node routes by default (everything but GND / no-connect)
    const same = new Set(NG.routable(S.base));
    const m = NG.measure(geo, ob.tracks.filter(t => same.has(t.net)), ob.vias.filter(v => same.has(v.net)), geo.box, geo.side);
    S.orig = ob;
    S.origStats = { len: m.len, vias: m.vias, clr: m.minClr, ovl: m.overlaps, unrouted: NG.unroutedOriginal(ob).length };
    const o = S.origStats;
    tileSub('len', `orig ${o.len.toFixed(1)} · same nets`); tileSub('vias', `orig ${o.vias} · same nets`);
    tileSub('clr', `orig ${o.clr < 0 ? '−' + (-o.clr).toFixed(2) + ' overlap' : o.clr.toFixed(2)} · rule ${page.board.rules.clearance}`);
  }

  function selectionOf(n) {
    if (!n) return null;
    if (n.type === 'selParts' || n.type === 'selNets') return n._val || null;
    const i = NG.TYPES[n.type].inputs.findIndex(x => x.type === 'Selection');
    if (i >= 0 && n.inputs[i]) { const s = NG.byId(S.graph, n.inputs[i].node); return s ? s._val || null : null; }
    return null;
  }

  // board drag writes an Offset node for that part (spliced in before Route, or before Output)
  function offsetFor(ref) {
    const g = S.graph;
    let n = g.nodes.find(m => m.type === 'offset' && !m.inputs[1] && m.params.refs.trim() === ref && m.st.used);
    if (n) return n;
    const target = g.nodes.find(m => m.type === 'route' && m.st.used) || g.nodes.find(m => m.type === 'output');
    if (!target || !target.inputs[0]) return null;
    const below = g.nodes.filter(m => m.type === 'offset').length;
    n = NG.newNode(g, 'offset', [428, 218, 8][below % 3] + Math.floor(below / 3) * 16, [196, 330, 300][below % 3] + Math.floor(below / 3) * 16, { refs: ref });
    n.inputs[0] = target.inputs[0]; target.inputs[0] = { node: n.id, out: 0 };
    S.editor.build(); S.editor.toast(`Offset node for ${ref} written into the graph`);
    return n;
  }

  const r05 = v => Math.round(v / 0.05) * 0.05;

  const page = LAB.page({
    num: '16', title: 'Node graph', stream: 'D generative', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'The board stores no positions and no tracks; it stores a node graph, Blender geometry-nodes style, and the layout is whatever the graph evaluates to. Scrub a number or rewire a socket and every part and trace regenerates while the mouse is still down. Dragging a part writes an <b>Offset</b> node into the graph, so the drag and the recipe stay one thing.',
    assumption: 'A layout written as a rewireable recipe lets you see more usable alternatives in five minutes than dragging parts does. <b>Yes</b> if, after scrubbing three parameters, you see a layout you would rather start from than the board\'s own; <b>no</b> if every regenerated layout is something you would redo by hand.',
    tryThis: ['Scrub <b>Route → via cost</b> from 0 to 7 mm: every trace reroutes while you drag, vias drop from 16 to 3 and the copper grows from 135 to 173 mm, all on the qwiic board.',
      'Press the <b>⇶</b> button beside <b>Pull to pin → distance</b> (or alt-drag any value): seven complete layouts appear above the graph with their length, vias, unrouted nets and clearance. The best one is starred; click any one to use it.',
      'Drag U1 on the board and an Offset node appears in the graph. Then drag the wire off <b>Edge snap</b>\'s Layout input onto <b>Board</b>\'s output to bypass Pull to pin, or untick <b>Board → keep placement</b> and let Relax place everything from scratch. Press <b>G</b> to ghost the original board.'],
    faked: [
      'Router is a sequential grid A* (8-connected, binary heap, typed arrays) on F.Cu and B.Cu, not a production router: 45° staircase paths, no push-and-shove, order-dependent. Grid 0.25 mm by default, its origin shifted so the IC\'s 0.5 mm-pitch pins sit on grid lines (at 0.2 mm the middle pins of U1 cannot escape). While a scrub or drag is in progress the grid doubles (0.5 mm) only if a full-grid route took over 30 ms (esp32s3, motor); it refines on release. Nets that fail get up to two rip-up-and-retry passes with the failed nets routed first. Obstacles are copper of other nets inflated by clearance + half width; cost = length mm + via cost + bend cost per 45° turn. Unrouted nets are counted and drawn as dashed airwires, never hidden.',
      'GND and plane connections are not routed (inner plane by via on the real board). Zones are not drawn on the generated board.',
      'Width from current: current per net is the kit\'s name-based heuristic (e.g. 3V3 0.5 A, VIN 3 A); width = IPC-2221 external-layer fit A = (I / (0.048 ΔT<sup>0.44</sup>))<sup>1/0.725</sup> mil², 1 oz (1.378 mil) copper, floored at the board\'s minimum track. Nets without that node use the netclass track width.',
      '"Pull to pin" picks the nearest shared-net pin on an IC (refs U*); it does not understand which cap decouples which pin beyond net sharing. "Decoupling caps" = 2-pad parts with one pad on a power net and one on GND (name-based net kinds).',
      'Relax: spring force k × (net centroid − pad) per pad, all non-GND nets, step capped at 0.5 mm, then courtyard overlap projection with the clearance, inside the board bbox. Pinned parts (Edge snap, Offset) do not move.',
      'Courtyards are treated as their bounding rectangles (rotations in 90° steps) for placement and the overlap count; pads as rectangles or circles.',
      'Routed length = sum of generated track segment lengths, mm. Min clearance = smallest edge-to-edge gap between generated tracks, vias and other-net pads on the same layer, mm, measured on the generated geometry; zones ignored. Negative = copper overlap, shown in red. The original row uses the same measure on the KiCad tracks and vias of the same nets the Route node routes (GND and no-connect excluded; inner layers included). Overlaps + outside = courtyard pairs overlapping (bounding rectangles) + parts whose courtyard leaves the outline bbox by more than 0.25 mm; Offset holds parts inside the outline. Alternatives seen counts distinct layouts (hash of part positions and route lengths) at scrub release, commits, rewires and sweep thumbnails, not every scrub frame.',
      'Regenerate = wall time of graph evaluation + measurement in this browser, ms. Nodes whose params and inputs did not change are served from cache.',
    ],
    tiles: [
      { id: 'len', label: 'Routed length', unit: 'mm', digits: 1, sub: ' ' },
      { id: 'vias', label: 'Vias', digits: 0, sub: ' ' },
      { id: 'unr', label: 'Nets unrouted', digits: 0, sub: ' ' },
      { id: 'ovl', label: 'Overlaps + outside', digits: 0, sub: ' ' },
      { id: 'clr', label: 'Min clearance', unit: 'mm', digits: 2, sub: ' ' },
      { id: 'ms', label: 'Regenerate', unit: 'ms', digits: 1, sub: ' ' },
      { id: 'alt', label: 'Alternatives seen', digits: 0, sub: 'distinct, this session' },
    ],
    controls: `<p class="ng-legend">Sockets: <span style="color:${LAB.SERIES[0]}">● Layout</span> · <span style="color:${LAB.SERIES[2]}">■ Selection</span> · <span style="color:var(--ax-muted)">◆ Number</span>. A hollow input socket is unlinked; optional inputs say what they default to.</p>
      <p class="ng-legend">Right-click the graph or press <b>+ Add node</b>. With a Layout node selected, a new Layout node is spliced in after it. Delete removes the selected node and heals the wire through it (Shift+Delete: no heal).</p>`,
    hint: 'drag a part: writes an Offset node · right-drag: pan · wheel: zoom · G: original ghost',
    onBoard(pg) {
      S.base = NG.makeBase(pg.board); S.boardKey = pg.boardName + ':' + (++S.loads); S.boardName = pg.boardName;
      if (S.sweep) closeSweep();
      origStats(pg); S.coarse = false; S.dirty = true; S.drag = null;
      if (S.editor) regen(pg);
    },
    onReset(pg) {
      S.graph = NG.defaultGraph(); S.hl = null; S.hlNode = null;
      if (S.editor) S.editor.setGraph(S.graph);
      pg.reload(); if (S.editor) S.editor.home();
    },
    frame(pg) { if (S.sweep && S.sweep.i < S.sweep.vals.length) sweepStep(pg); else if (S.dirty) { regen(pg); markCurrent(); } },
    drag: {
      down(pg, pt) {
        const fi = LAB.hit.footprint(pg.board, pt.x, pt.y); if (fi < 0) return false;
        const ref = pg.board.footprints[fi].ref, n = offsetFor(ref);
        if (!n) { S.editor.toast('no Layout reaches Output: wire the graph first'); return false; }
        S.editor.select(n.id);
        S.drag = { fi, n, x: pt.x, y: pt.y, dx0: n.params.dx, dy0: n.params.dy };
        return true;
      },
      move(pg, pt) {
        const d = S.drag; if (!d) return;
        const cl = v => Math.max(-30, Math.min(30, v)); d.n.params.dx = cl(+r05(d.dx0 + pt.x - d.x).toFixed(2)); d.n.params.dy = cl(+r05(d.dy0 + pt.y - d.y).toFixed(2));
        S.editor.refreshParams(d.n); S.coarse = true; S.dirty = true;
      },
      up() { S.drag = null; S.coarse = false; S.dirty = true; },
    },
    hover(pg, pt) {
      const fi = LAB.hit.footprint(pg.board, pt.x, pt.y); S.hover = fi;
      const pi = LAB.hit.pad(pg.board, pt.x, pt.y);
      if (pi >= 0) { const p = pg.board.pads[pi]; pg.tip(`${p.ref}.${p.num} · ${pg.board.nets[p.net].name || 'no net'}`, pt.px, pt.py); }
      else if (fi >= 0) pg.tip(`${pg.board.footprints[fi].ref} · drag: writes an Offset node`, pt.px, pt.py);
      else pg.tip(null);
    },
    draw(pg, ctx, view) {
      const b = pg.board;
      LAB.draw.board(ctx, view, b, { zones: false, selected: S.drag ? S.drag.fi : -1, hover: S.hover });
      // selection highlight from the selected node
      if (S.hl && S.hl.set) {
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2);
        if (S.hl.kind === 'parts') { for (const f of b.footprints) if (S.hl.set.has(f.ref)) { ctx.beginPath(); LAB.draw.polyPath(ctx, f.courtyard); ctx.stroke(); } }
        else for (const p of b.pads) if (S.hl.set.has(p.net)) { ctx.beginPath(); if (p.poly.length) LAB.draw.polyPath(ctx, p.poly); else ctx.arc(p.x, p.y, Math.max(p.w, p.h) / 2, 0, 7); ctx.stroke(); }
      }
      // unrouted connections: dashed airwires
      if (S.wires.length) {
        ctx.strokeStyle = LAB.css('critical') || '#ff5a4a'; ctx.lineWidth = view.px(1.5); ctx.setLineDash([view.px(5), view.px(4)]);
        ctx.beginPath(); for (const w of S.wires) { ctx.moveTo(w.ax, w.ay); ctx.lineTo(w.bx, w.by); } ctx.stroke(); ctx.setLineDash([]);
      }
      if (S.preview) { // hovered sweep thumbnail, ghosted over the current layout
        const pv = S.preview; ctx.globalAlpha = 0.85; ctx.strokeStyle = LAB.ACCENT; ctx.lineCap = 'round';
        for (const t of pv.tracks) { ctx.lineWidth = Math.max(t.w * 0.6, view.px(1.2)); ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); }
        ctx.lineWidth = view.px(1.2); ctx.setLineDash([view.px(4), view.px(3)]);
        for (const c of pv.cy) { ctx.beginPath(); LAB.draw.polyPath(ctx, c); ctx.stroke(); }
        ctx.setLineDash([]); for (const v of pv.vias) { ctx.beginPath(); ctx.arc(v.x, v.y, v.d / 2, 0, 7); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      if (S.ghost && S.orig) {
        const o = S.orig, ink = LAB.css('ink') || '#e4e1d8';
        ctx.globalAlpha = 0.55; ctx.strokeStyle = ink; ctx.lineWidth = view.px(1); ctx.lineCap = 'round';
        ctx.beginPath(); for (const t of o.tracks) if (t.layer === 'F.Cu' || t.layer === 'B.Cu') { ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); } ctx.stroke();
        ctx.setLineDash([view.px(3), view.px(3)]);
        for (const f of o.footprints) { ctx.beginPath(); LAB.draw.polyPath(ctx, f.courtyard); ctx.stroke(); }
        ctx.setLineDash([]);
        for (const v of o.vias) { ctx.beginPath(); ctx.arc(v.x, v.y, v.d / 2, 0, 7); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
    },
  });

  // ---- sweep strip and node editor pane below the board ----
  const strip = document.createElement('section'); strip.className = 'ng-strip'; strip.id = 'ng-strip';
  strip.innerHTML = '<div class="ng-strip-h"><span></span><button class="ax-btn" id="ng-strip-x">Close sweep</button></div><div class="ng-thumbs"></div>';
  document.querySelector('.lab-main').appendChild(strip);
  strip.querySelector('#ng-strip-x').addEventListener('click', closeSweep);
  strip.querySelector('.ng-thumbs').addEventListener('pointerover', e => {
    const t = e.target.closest('.ng-thumb'); const sw = S.sweep; const st = t && sw && sw.res[+t.dataset.i];
    S.preview = st && st.snap ? st.snap : null;
  });
  strip.querySelector('.ng-thumbs').addEventListener('pointerleave', () => { S.preview = null; });
  strip.querySelector('.ng-thumbs').addEventListener('click', e => {
    const t = e.target.closest('.ng-thumb'); const sw = S.sweep; if (!t || !sw || sw.i < sw.vals.length) return;
    const n = NG.byId(S.graph, sw.node); if (!n) return;
    n.params[sw.q.key] = sw.vals[+t.dataset.i]; S.editor.refreshParams(n); S.coarse = false; S.dirty = true;
    S.editor.toast(`${sw.q.label} = ${fmtVal(sw.q, n.params[sw.q.key])}`);
  });
  const pane = document.createElement('section'); pane.className = 'ng-pane'; pane.id = 'ng-pane';
  document.querySelector('.lab-main').appendChild(pane);
  // the graph toolbar doubles as a divider: drag it up or down to trade board height for graph height
  const splitBar = pane.querySelector('.ng-bar') || null;
  function bindSplit() {
    const bar = pane.querySelector('.ng-bar'); if (!bar) return; bar.classList.add('ng-split'); bar.title = 'drag to resize board / graph';
    bar.addEventListener('pointerdown', e => {
      if (e.target.closest('button')) return; e.preventDefault(); bar.setPointerCapture(e.pointerId);
      const main = document.querySelector('.lab-main'), name = main.classList.contains('sweeping') ? '--ng-graph-h-sw' : '--ng-graph-h';
      const h0 = pane.getBoundingClientRect().height, y0 = e.clientY;
      const mv = ev => main.style.setProperty(name, Math.max(120, Math.min(window.innerHeight - 300, h0 - (ev.clientY - y0))) + 'px');
      const up = () => { bar.removeEventListener('pointermove', mv); bar.removeEventListener('pointerup', up); };
      bar.addEventListener('pointermove', mv); bar.addEventListener('pointerup', up);
    });
  }
  const ban = document.createElement('div'); ban.className = 'ng-banner'; ban.id = 'ng-banner';
  document.getElementById('lab-stage').appendChild(ban);
  // original ghost toggle in the header
  const gb = document.createElement('button'); gb.className = 'ax-btn ng-ghost'; gb.id = 'ng-ghost'; gb.textContent = 'Original ghost';
  document.querySelector('.lab-ctrl').insertBefore(gb, document.getElementById('lab-fit'));
  const setGhost = v => { S.ghost = v; gb.classList.toggle('on', v); banner(); };
  gb.addEventListener('click', () => setGhost(!S.ghost));
  window.addEventListener('keydown', e => { if ((e.key === 'g' || e.key === 'G') && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) setGhost(!S.ghost); });

  S.editor = new NG.Editor(pane, S.graph, {
    changed(o) { S.coarse = !!o.scrub; S.dirty = true; },
    select(n) { S.hlNode = n ? n.id : null; S.hl = selectionOf(n); },
    sweep(n, q) { startSweep(n, q); },
  });
  bindSplit();
  regen(page);
  requestAnimationFrame(() => { S.editor.home(); });

  // scripted access for checks: NG16.set('pull', 'dist', 1.5) -> stats after a synchronous regenerate
  window.NG16 = {
    S,
    set(type, key, value) { const n = S.graph.nodes.find(m => m.type === type); if (!n) return null; n.params[key] = value; S.editor.refreshParams(n); S.coarse = false; regen(page); return S.stats; },
    stats: () => S.stats,
    sweep(type, key) { const n = this.node(type); startSweep(n, NG.TYPES[n.type].params.find(q => q.key === key)); while (S.sweep.i < S.sweep.vals.length) sweepStep(page); return S.sweep.res.map(r => r && { v: r.v, len: +r.len.toFixed(1), vias: r.vias, unr: r.unrouted, clr: +r.clr.toFixed(3) }); },
    node: type => S.graph.nodes.find(m => m.type === type),
    del(type, heal) { const n = this.node(type); if (n) S.editor.deleteNode(n.id, !!heal); regen(page); return { err: S.err, stats: S.stats }; },
    link(fromType, toType, idx) { const a = this.node(fromType), b = this.node(toType); const ok = S.editor.connect(a.id, b.id, idx || 0); S.editor.build(); regen(page); return { ok, err: S.err, stats: S.stats }; },
    timeFull() { // full regenerate with caches dropped
      for (const n of S.graph.nodes) n._key = null; const t0 = performance.now(); regen(page); return performance.now() - t0;
    },
  };
})();
