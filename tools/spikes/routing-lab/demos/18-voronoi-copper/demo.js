// 18 voronoi-copper: no traces, only territory. Each net grows from its pads; current is pressure; the meeting line is the gap.
(function () {
  'use strict';
  const FINE = 0.15, COARSE = 0.3;    // mm per cell at rest / while dragging a part
  const MAX_ITER = 60, TOL = 0.002;   // pressure rounds after an edit, then the partition is frozen
  const RHO = 0.5;                    // mΩ per square, 1 oz copper

  const controls = `
    <label>Layer <select id="vc-layer"><option>F.Cu</option><option>B.Cu</option></select></label>
    <label><span>Current of <b id="vc-net" style="color:var(--ax-ink)">–</b></span><span id="vc-amps">–</span></label>
    <input type="range" id="vc-scrub" min="0" max="8" step="0.05" value="0">
    <label>Signal greed <span id="vc-gv">3× width</span></label>
    <input type="range" id="vc-greed" min="1" max="11" step="0.5" value="3">
    <label>Brush radius <span id="vc-brv">1.2 mm</span></label>
    <input type="range" id="vc-br" min="0.4" max="3" step="0.1" value="1.2">
    <label><span>Label all nets</span><input type="checkbox" id="vc-labels"></label>
    <label><span>Show necks</span><input type="checkbox" id="vc-necks" checked></label>
    <label><span>Original tracks ghost</span><input type="checkbox" id="vc-ghost"></label>
    <label><span>Trace view (needed width)</span><input type="checkbox" id="vc-trace"></label>
    <label><span>Exclude GND (planes)</span><input type="checkbox" id="vc-gnd"></label>
    <button class="ax-btn" id="vc-erase">Erase brush strokes</button>
    <div id="vc-conv" style="font-family:var(--ax-font-mono);font-size:11px;color:var(--ax-ink)"></div>
    <div id="vc-status" style="font-family:var(--ax-font-mono);font-size:11px;color:var(--ax-muted)"></div>`;

  const rgbCache = {};
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1; const cctx = cvs.getContext('2d', { willReadFrequently: true });
  function rgb(col) {
    if (rgbCache[col]) return rgbCache[col];
    cctx.clearRect(0, 0, 1, 1); cctx.fillStyle = col; cctx.fillRect(0, 0, 1, 1);
    const d = cctx.getImageData(0, 0, 1, 1).data; return (rgbCache[col] = [d[0], d[1], d[2]]);
  }

  const greedVal = () => { const v = +document.getElementById('vc-greed').value; return v >= 11 ? Infinity : v; };
  const amps = (s, k) => s.amps[k] != null ? s.amps[k] : ((s.board.nets[k].intent || {}).amps || 0);
  const exclude = s => { const e = new Set(); if (s.noGnd) s.board.nets.forEach((n, i) => { if (n.intent && n.intent.kind === 'ground') e.add(i); }); return e; };

  function solve(page) {
    const s = page.state, b = page.board; s.board = b;
    const h = s.coarse ? COARSE : FINE, ex = exclude(s);
    const key = b.rev + '|' + s.layer + '|' + h + '|' + s.noGnd + '|' + page.boardName;
    const t0 = performance.now();
    if (s.key !== key) { s.R = VC.build(b, s.layer, h, { exclude: ex }); s.key = key; s.biasKey = null; }
    const R = s.R;
    const bk = key + '|' + s.strokes.length; if (s.biasKey !== bk) { s.bias = VC.bias(R, s.strokes); s.biasKey = bk; }
    const speed = new Float64Array(b.nets.length), cap = new Float64Array(b.nets.length).fill(Infinity);
    const trackW = b.rules.track || 0.25;
    if (isFinite(s.greed)) for (let k = 1; k < b.nets.length; k++) { const it = b.nets[k].intent || {}; if (it.kind !== 'ground') cap[k] = s.greed * Math.max(VC.ipcWidth(amps(s, k)), trackW); }
    for (let k = 1; k < b.nets.length; k++) { if (s.p[k] == null) s.p[k] = Math.max(amps(s, k), 0.1); speed[k] = Math.min(6, Math.max(0.25, Math.sqrt(s.p[k]))); }
    s.L = VC.grow(R, speed, s.bias, ex, cap);
    s.M = VC.measure(R, s.L, ex);
    s.solveMs = performance.now() - t0;
    // damped pressure update: p -> I / neck (A per mm), a starved net pushes harder
    let dmax = 0;
    for (const key2 in s.M.nets) {
      const st = s.M.nets[key2], k = st.net; if (st.neck == null) continue;
      const target = Math.max(amps(s, k), 0.1) / Math.max(st.neck, h);
      const np = s.p[k] + 0.3 / (1 + s.iter / 8) * (target - s.p[k]); dmax = Math.max(dmax, Math.abs(np - s.p[k]) / s.p[k]); s.p[k] = np;
    }
    s.iter++; s.lastD = dmax;
    let hsh = 0; const LL = s.L.label; for (let i = 0; i < LL.length; i++) hsh = (hsh * 31 + LL[i] + 7) | 0;
    s.same = hsh === s.lastHash ? (s.same || 0) + 1 : 0; s.lastHash = hsh;
    if (!s.coarse) {
      if (dmax < TOL) { s.settled = true; s.conv = `settled in ${s.iter} rounds (pressure converged)`; }
      else if (s.same >= 3) { s.settled = true; s.conv = `settled in ${s.iter} rounds (borders unchanged 3 rounds)`; }
      else if (s.iter >= MAX_ITER) { s.settled = true; s.conv = `frozen at ${MAX_ITER} rounds (not converged)`; }
      else s.conv = `settling… round ${s.iter}`;
      if (s.settled && s.pendingDiff) {
        const now = splitSet(s), was = s.pendingDiff.before, nm = k => b.nets[k].name;
        const split = [...now].filter(k => !was.has(k)).map(nm), joined = [...was].filter(k => !now.has(k)).map(nm);
        s.diffMsg = split.length || joined.length ? `this ${s.pendingDiff.kind}` + (split.length ? ` split: ${split.join(', ')}` : '') + (joined.length ? `${split.length ? ';' : ''} joined: ${joined.join(', ')}` : '') : `this ${s.pendingDiff.kind} split or joined no nets`;
        s.pendingDiff = null;
      }
    } else s.conv = 'dragging (0.3 mm cells)';
    s.solves++;
    render(page); readouts(page);
  }

  const UP = 4; // render upsample: borders smoothed by bilinear upscale + alpha threshold (looks only)
  function render(page) {
    const s = page.state, R = s.R, lab = s.L.label, b = page.board;
    if (!s.small || s.small.width !== R.nx || s.small.height !== R.ny) {
      s.small = document.createElement('canvas'); s.small.width = R.nx; s.small.height = R.ny;
      s.img = document.createElement('canvas'); s.img.width = R.nx * UP; s.img.height = R.ny * UP;
    }
    const sctx = s.small.getContext('2d'), id = sctx.createImageData(R.nx, R.ny), d = id.data;
    const cols = {};
    for (let c = 0; c < R.N; c++) {
      const k = lab[c]; if (k < 0) continue;
      let col = cols[k];
      if (!col) {
        // same-class nets share a netColor hue; a stable per-net shade keeps neighbours apart
        const base = rgb(LAB.netColor(b, k)), f = 0.78 + 0.3 * ((k * 0.6180339) % 1), dim = s.sel >= 0 && k !== s.sel;
        const g = (base[0] + base[1] + base[2]) / 3;
        col = cols[k] = base.map(v => Math.min(255, Math.round((dim ? 0.55 * v + 0.45 * g : v) * f * (dim ? 0.8 : 1.1))));
      }
      d[4 * c] = col[0]; d[4 * c + 1] = col[1]; d[4 * c + 2] = col[2]; d[4 * c + 3] = 255;
    }
    sctx.putImageData(id, 0, 0);
    const ictx = s.img.getContext('2d', { willReadFrequently: true });
    ictx.clearRect(0, 0, s.img.width, s.img.height); ictx.imageSmoothingEnabled = true; ictx.imageSmoothingQuality = 'high';
    ictx.filter = s.coarse ? 'none' : 'blur(' + (UP * 0.75) + 'px)'; ictx.drawImage(s.small, 0, 0, s.img.width, s.img.height); ictx.filter = 'none';
    const big = ictx.getImageData(0, 0, s.img.width, s.img.height), q = big.data;
    for (let i = 3; i < q.length; i += 4) {
      const a = q[i]; if (!a) continue;
      const na = a < 96 ? 0 : a > 160 ? 255 : (a - 96) * 4;
      if (na && a < 255) { const m = 255 / a; q[i - 3] = Math.min(255, q[i - 3] * m); q[i - 2] = Math.min(255, q[i - 2] * m); q[i - 1] = Math.min(255, q[i - 1] * m); }
      q[i] = na;
    }
    ictx.putImageData(big, 0, 0);
  }

  function readouts(page) {
    const s = page.state, M = s.M, b = page.board;
    let below = 0, split = 0, worst = Infinity;
    for (const key in M.nets) {
      const st = M.nets[key]; if (st.comps > 1) split++;
      if (st.neck != null) { const m = st.neck / Math.max(VC.ipcWidth(amps(s, st.net)), 1e-6); if (m < 1) below++; worst = Math.min(worst, m); }
    }
    s.splitNets = split;
    page.set('fill', 100 * M.fill); page.set('below', below); page.set('split', split);
    const k = s.sel, st = k >= 0 ? M.nets[k] : null;
    const name = k >= 0 ? b.nets[k].name : '–';
    page.set('sel', name);
    const I = k >= 0 ? amps(s, k) : 0;
    page.set('amps', k >= 0 ? I : '–'); const al = document.getElementById('tile-amps').closest('.ax-tile').querySelector('.ax-label'); al.textContent = k >= 0 && s.scrubbed.has(k) ? 'I (set by you)' : 'I (name guess)';
    page.set('area', st ? st.area : '–');
    const req = VC.ipcWidth(I);
    page.set('req', k >= 0 ? req : '–');
    page.set('neck', st && st.neck != null ? st.neck : '–');
    page.set('margin', st && st.neck != null && req > 0 ? st.neck / req : '–');
    page.set('res', st && st.squares != null ? st.squares * RHO : '–');
    document.getElementById('vc-net').textContent = name;
    document.getElementById('vc-conv').textContent = (s.conv || '') + (s.diffMsg ? ' · ' + s.diffMsg : '');
    if (s.hoverPt && !page.dragging()) tipAt(page, s.hoverPt);
    document.getElementById('vc-amps').textContent = k >= 0 ? `${I.toFixed(2)} A${s.scrubbed.has(k) ? '' : ' (name-based guess)'}` : '–';
    const sc = document.getElementById('vc-scrub'); if (k >= 0 && document.activeElement !== sc) sc.value = I;
    document.getElementById('vc-status').textContent =
      `${k >= 0 ? name + ' area ' + (st ? st.area.toFixed(1) : '–') + ' mm²' + (st && st.comps > 1 ? ` · split: ${st.comps} islands (needs a via or the other layer)` : '') + ' · ' : ''}solve ${s.solveMs.toFixed(0)} ms · cell ${s.R.h} mm · ${s.R.nx}×${s.R.ny} · round ${s.iter}${s.settled ? ' · at rest' : ''} · orphans removed ${s.L.orphanMm2.toFixed(1)} mm² · nets below needed ${below} · worst margin ${isFinite(worst) ? worst.toFixed(2) + '×' : '–'}`;
  }

  function smooth(path) { // 7-point moving average of raster cell centres, for drawing only
    return path.map((p, i) => { let x = 0, y = 0, n = 0; for (let j = Math.max(0, i - 3); j <= Math.min(path.length - 1, i + 3); j++) { x += path[j][0]; y += path[j][1]; n++; } return [x / n, y / n]; });
  }
  function tipAt(page, pt) {
    const s = page.state; if (!s.L) return;
    s.hover = LAB.hit.footprint(page.board, pt.x, pt.y, { side: s.layer[0] });
    const k = netAt(s, pt.x, pt.y);
    if (k < 0) { page.tip(null); return; }
    const st = s.M.nets[k], I = amps(s, k);
    page.tip(`<b>${page.board.nets[k].name}</b> · ${I.toFixed(2)} A ${s.scrubbed.has(k) ? '(set by you)' : '(name guess)'}<br>` +
      (st ? `area ${st.area.toFixed(1)} mm²` + (st.neck != null ? ` · neck / needed ${st.neck.toFixed(2)} / ${VC.ipcWidth(I).toFixed(2)} mm` : '') + (st.comps > 1 ? `<br>split: ${st.comps} islands (needs a via or the other layer)` : '') : ''), pt.px, pt.py);
  }
  function splitSet(s) { const o = new Set(); if (s.M) for (const k in s.M.nets) if (s.M.nets[k].comps > 1) o.add(+k); return o; }
  function dirty(page) { const s = page.state; s.settled = false; s.iter = 0; }

  function cellAt(s, x, y) {
    const R = s.R; if (!R) return -1;
    const i = Math.floor((x - R.x0) / R.h), j = Math.floor((y - R.y0) / R.h);
    if (i < 0 || j < 0 || i >= R.nx || j >= R.ny) return -1; return s.L ? s.L.label[j * R.nx + i] : -1;
  }
  function netAt(s, x, y) {
    // the cell under the pointer, or the nearest labeled cell within 2 cells (so clicking a gap still picks a side)
    let k = cellAt(s, x, y); if (k >= 0) return k;
    const h = s.R.h; for (let r = 1; r <= 2; r++) for (let a = 0; a < 8; a++) { k = cellAt(s, x + r * h * Math.cos(a * Math.PI / 4), y + r * h * Math.sin(a * Math.PI / 4)); if (k >= 0) return k; }
    return -1;
  }

  const page = LAB.page({
    num: '18', title: 'Voronoi copper', stream: 'D generative', board: 'motor', boards: ['motor', 'qwiic', 'esp32s3'],
    idea: 'No traces, only territory. The copper layer is solid, cut into one region per net: each net grows from its pads until it meets a neighbour, and the meeting line becomes the clearance gap. Current is pressure, so a 3 A net shoulders a logic net aside. <b>Signal greed</b> caps how far a non-ground net may reach; GND takes the leftover as the pour. At ∞ it is the pure partition.',
    assumption: 'For a power stage, copper as a partition of the plane (one region per net, sized by current) gives a layout you would rather ship than traces, and pushing borders is enough control. <b>Yes</b> if VIN, BUCK.SW, MOTOR_A and MOTOR_B come out as shapes you would draw yourself; <b>no</b> if you keep wanting to draw a track.',
    tryThis: ['Drag on copper: the net under the pointer pushes its border along the stroke (the push brush). Watch the neck number on its neighbour.',
      'Click VIN, then scrub its current in Controls down to 0.1 A and back up to 6 A: the borders glide and settle.',
      'Drag a part by one of its pads, or shift-drag it (try the motor connector J2) and watch the partition regrow; toggle "Original tracks ghost" to compare with the routed board.'],
    faked: [
      'One layer at a time; no vias, no inner planes. A net whose pads cannot be joined on this layer is reported as "split: N islands (needs a via or the other layer)". GND grows like any other net unless excluded.',
      'Currents are the kit\'s name-based guesses, labelled "name guess" (signals 0.01 A, 3V3 0.5 A, 5V 1 A, VIN 3 A, motor and switch nodes 2 A) until you scrub them.',
      'Raster: 0.15 mm cells at rest, 0.3 mm while a part is dragged. Borders are staircase at cell size and drawn smoothed for looks; every number comes from the raster.',
      'Growth: multiplicatively weighted Voronoi by Dijkstra from all pads and skeletons, front speed = clamp(√pressure, 0.25, 6). Skeleton first: each net\'s pads are joined by a shortest raster tree before growth, highest current first, so every territory is one piece.',
      'Pressure = I / w_neck in A/mm (start max(I, 0.1 A)), updated with step 0.3 / (1 + round / 8) per round (shrinking, so borders come to rest) for at most 60 rounds or until it changes < 0.2 %; then the partition is frozen.',
      'Gap: cells within half the clearance (board rule, mm) of another net or the board edge are cleared, so the gap is at least the clearance. Grown copper the gap cuts off from its pads is removed (island removal, area shown in the status line); no thermal reliefs, sliver or acid-trap cleanup. Skeletons pay 4× per cell within 0.6 mm of another net\'s pad so they do not wall pins in.',
      'Neck: narrowest width on the widest (max-min) path between the net\'s two largest pads, width = 2 × chamfer distance-to-border − 1 cell, measured outside the two end pads, mm.',
      'Width needed: IPC-2221 external, A = (I / (0.048 · ΔT^0.44))^(1/0.725) mil², 1 oz (1.378 mil), ΔT 10 °C, converted to mm. Margin = neck / needed.',
      'Path R proxy: R ≈ ρ_sheet · Σ(ds / w(s)) along that path, ρ_sheet = 0.5 mΩ/sq (1 oz). Squares along one path, not a field solve; overestimates for wide regions.',
      'Signal greed: a non-ground net may reach at most greed × max(needed IPC width, board track width) mm from its pads and skeleton (path length along the growth front). GND is uncapped and takes the leftover; with GND excluded the leftover is bare board and copper fill % drops. ∞ = the pure partition, no cap.',
      'Settled = pressure changed < 0.2 % in a round, or the borders did not change for 3 rounds; otherwise frozen at 60 rounds and the page says "not converged".',
      'Pressure cannot widen a net past the gap between fixed pads: when a neck sits within 0.6 mm of another net\'s pad its callout says "pad-limited", and moving parts, not pushing borders, is the fix. When the nearest border is another net\'s fixed skeleton (its pad-to-pad spine) it says "skeleton-limited". With no tag, the neck is held by a neighbour\'s pressure (on motor at 6 A VIN reaches 2.45 of 3.56 mm because VIN_IN at 3 A pushes back, and front speed is capped at 6× for pressure); scrub the neighbour down or move parts.',
      'Region labels sit at each region\'s pole of inaccessibility (largest distance to its border), for nets ≥ 0.5 A or all with the toggle; hidden when the region is too small or a neck callout is in the way.',
      'Parts are clamped so their courtyard stays inside the board outline\'s bounding box.',
      'Island markers: one ringed via glyph at a pad of each island beyond the largest; a suggestion, not a placed via.',
      'Push brush: strokes are a pinned bias (step cost ×0.08 for the stroke\'s net, ×6 for others) kept until Reset or Erase.',
      'Trace view draws each net\'s neck path at its IPC width, for comparison with ordinary routing; it is not a router.'],
    tiles: [
      { id: 'sel', label: 'Net' },
      { id: 'amps', label: 'I (name guess)', unit: 'A', digits: 2 },
      { id: 'neck', label: 'Neck width', unit: 'mm', digits: 2 },
      { id: 'req', label: 'Needed IPC', unit: 'mm', digits: 2 },
      { id: 'margin', label: 'Margin', unit: '×', digits: 2 },
      { id: 'res', label: 'R proxy', unit: 'mΩ', digits: 2 },
      { id: 'area', label: 'Net area', unit: 'mm²', digits: 1 },
      { id: 'fill', label: 'Fill', unit: '%', digits: 0 },
      { id: 'split', label: 'Split, need via', digits: 0 },
    ],
    controls,
    hint: 'drag copper: push brush · drag a pad (or shift-drag a part): move it · click: select net · right-drag: pan · wheel: zoom',
    onBoard(page) {
      const s = page.state, b = page.board;
      Object.assign(s, { layer: s.layer || document.getElementById('vc-layer').value, noGnd: document.getElementById('vc-gnd').checked,
        necks: document.getElementById('vc-necks').checked, labelAll: document.getElementById('vc-labels').checked, ghost: document.getElementById('vc-ghost').checked, trace: document.getElementById('vc-trace').checked,
        brushR: +document.getElementById('vc-br').value, greed: greedVal(), amps: {}, scrubbed: new Set(), p: {}, strokes: [], iter: 0, settled: false, solves: 0, board: b });
      // default selection: the highest-current net
      let best = -1, bi = -1; b.nets.forEach((n, i) => { if (i && n.intent && n.intent.kind !== 'ground' && n.intent.amps > bi) { bi = n.intent.amps; best = i; } });
      s.sel = best;
    },
    frame(page) {
      const s = page.state;
      const wantCoarse = !!(s.fpDrag && page.dragging());
      if (wantCoarse !== !!s.coarse) { s.coarse = wantCoarse; s.settled = false; if (!wantCoarse) s.iter = 0; }
      if (!s.settled) solve(page);
    },
    draw(page, ctx, view) {
      const s = page.state, b = page.board;
      view.board(ctx);
      LAB.draw.outline(ctx, view, b);
      if (s.img) {
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.globalAlpha = s.trace ? 0.16 : 1;
        ctx.drawImage(s.img, s.R.x0, s.R.y0, s.R.nx * s.R.h, s.R.ny * s.R.h); ctx.globalAlpha = 1;
      }
      if (s.ghost) LAB.draw.tracks(ctx, view, b, { layers: [s.layer], alpha: 0.55, color: () => '#f2f2f2' });
      if (s.trace && s.M) {
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (const key in s.M.nets) {
          const st = s.M.nets[key]; if (!st.path) continue;
          ctx.strokeStyle = LAB.netColor(b, st.net); ctx.lineWidth = Math.max(VC.ipcWidth(amps(s, st.net)), b.rules.track_min || 0.2);
          ctx.beginPath(); smooth(st.path).forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
        }
      }
      const side = s.layer[0];
      LAB.draw.pads(ctx, view, b, { side, color: (p) => p.npth ? '#0d0e0f' : LAB.netColor(b, p.net) });
      LAB.draw.footprints(ctx, view, b, { selected: s.fpSel, hover: s.hover, labels: false });
      view.board(ctx);
      // selected net outline: its pads ringed
      if (s.sel >= 0) {
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1.5);
        for (const pi of (b.nets[s.sel].pads || [])) { const p = b.pads[pi]; if (!p.layers.includes(s.layer) && !p.drill) continue; ctx.beginPath(); LAB.draw.polyPath(ctx, p.poly); ctx.stroke(); }
      }
      // necks
      if (s.M) {
        const crit = LAB.css('critical') || '#e03a2f', good = LAB.css('good') || '#0f9a66';
        const marks = [];
        for (const key in s.M.nets) {
          const st = s.M.nets[key]; if (st.neck == null) continue;
          const I = amps(s, st.net); const isSel = st.net === s.sel;
          if (!isSel && !(s.necks && I >= 0.3)) continue;
          const req = VC.ipcWidth(I), ok = st.neck >= req;
          ctx.strokeStyle = isSel ? LAB.ACCENT : ok ? good : crit; ctx.lineWidth = view.px(isSel ? 2.2 : 1.6);
          ctx.beginPath(); ctx.arc(st.neckX, st.neckY, Math.max(st.neck / 2, view.px(4)), 0, Math.PI * 2); ctx.stroke();
          if (isSel && st.path && !s.trace) {
            ctx.setLineDash([view.px(4), view.px(3)]); ctx.lineWidth = view.px(1); ctx.globalAlpha = 0.8;
            ctx.beginPath(); smooth(st.path).forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
          }
          marks.push({ x: st.neckX, y: st.neckY, r: st.neck / 2, txt: `${b.nets[st.net].name} ${st.neck.toFixed(2)} / ${req.toFixed(2)} mm${st.padLimited ? ' · ' + st.padLimited + '-limited' : ''}`, col: ctx.strokeStyle, sel: isSel });
        }
        view.screen(ctx); ctx.font = "500 11px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        const placed = []; // screen rects of callouts and labels, so labels never overlap them
        const hit = (r) => placed.some(q => r[0] < q[0] + q[2] && q[0] < r[0] + r[2] && r[1] < q[1] + q[3] && q[1] < r[1] + r[3]);
        for (const m of marks) {
          const [sx, sy] = view.toScreen(m.x, m.y), off = Math.max(m.r * view.scale, 4) + 6;
          const w = ctx.measureText(m.txt).width;
          ctx.fillStyle = 'rgba(13,14,15,0.82)'; ctx.fillRect(sx + off - 3, sy - 8, w + 6, 16);
          ctx.fillStyle = m.sel ? LAB.ACCENT : m.col; ctx.fillText(m.txt, sx + off, sy);
          placed.push([sx + off - 3, sy - 8, w + 6, 16], [sx - 4, sy - 4, 8, 8]);
        }
        // region labels at each region's pole of inaccessibility: nets >= 0.5 A, or all with the toggle
        if (!s.trace) {
          ctx.textAlign = 'center';
          const nets = Object.values(s.M.nets).filter(st => st.poleR > 0 && (s.labelAll || amps(s, st.net) >= 0.5)).sort((a, c) => amps(s, c.net) - amps(s, a.net));
          for (const st of nets) {
            const I = amps(s, st.net), name = b.nets[st.net].name, txt = `${name} · ${I >= 0.1 ? +I.toFixed(2) : I.toFixed(2)} A`;
            const rpx = st.poleR * view.scale; const fs = Math.max(9, Math.min(13, rpx * 0.55));
            ctx.font = `500 ${fs.toFixed(0)}px 'Roboto Condensed', sans-serif`;
            const w = ctx.measureText(txt).width;
            if (w > rpx * 2.6 || fs * 1.1 > rpx * 2) continue; // region too small for the text
            const [sx, sy] = view.toScreen(st.poleX, st.poleY);
            let rect = null;
            for (const dy of [0, -fs * 1.3, fs * 1.3]) { const r = [sx - w / 2 - 3, sy + dy - fs * 0.65, w + 6, fs * 1.3]; if (Math.abs(dy) < rpx && !hit(r)) { rect = r; break; } }
            if (!rect) continue;
            placed.push(rect);
            ctx.fillStyle = 'rgba(13,14,15,0.45)'; ctx.fillRect(rect[0], rect[1], rect[2], rect[3]);
            ctx.fillStyle = 'rgba(240,242,245,0.92)'; ctx.fillText(txt, sx, rect[1] + rect[3] / 2);
          }
          ctx.textAlign = 'left';
        }
      }
      // split islands: a ringed via glyph at a pad of every island beyond the largest
      if (s.M) {
        view.board(ctx); const isl = [];
        for (const key in s.M.nets) {
          const st = s.M.nets[key]; if (!st.islandPads) continue;
          const gnd = (b.nets[st.net].intent || {}).kind === 'ground';
          for (const pi of st.islandPads) {
            const p = b.pads[pi], r = Math.max(view.px(6), 0.45);
            ctx.fillStyle = 'rgba(13,14,15,0.85)'; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = LAB.css('warning') || '#e8a33c'; ctx.lineWidth = view.px(2); ctx.stroke();
            ctx.beginPath(); ctx.arc(p.x, p.y, r * 0.45, 0, Math.PI * 2); ctx.stroke();
            isl.push({ x: p.x + r, y: p.y - r, t: gnd ? 'stitch via' : 'via?' });
          }
        }
        if (view.scale > 22) {
          view.screen(ctx); ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillStyle = LAB.css('warning') || '#e8a33c';
          for (const m of isl) { const [sx, sy] = view.toScreen(m.x, m.y); ctx.fillText(m.t, sx + 2, sy); }
        }
        // legend
        view.screen(ctx); ctx.font = "500 11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        const items = [['neck callouts: neck / needed, mm  ', LAB.css('muted') || '#999'], ['green = meets  ', LAB.css('good') || '#0f9a66'], ['red = below  ', LAB.css('critical') || '#e03a2f'], ['◎ = island: needs a via or the other layer', LAB.css('warning') || '#e8a33c']];
        let lx = 12; ctx.fillStyle = 'rgba(13,14,15,0.8)'; ctx.fillRect(6, 6, items.reduce((a, it) => a + ctx.measureText(it[0]).width, 0) + 12, 20);
        for (const [t, c] of items) { ctx.fillStyle = c; ctx.fillText(t, lx, 10); lx += ctx.measureText(t).width; }
      }
      // brush cursor
      if (s.brushing && page.mouse) { view.board(ctx); ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = view.px(1); ctx.beginPath(); ctx.arc(page.mouse.x, page.mouse.y, s.brushR || 1.2, 0, Math.PI * 2); ctx.stroke(); }
    },
    drag: {
      down(page, pt, ev) {
        const s = page.state, b = page.board; s.splitBefore = splitSet(s); s.editKind = null;
        const pi = LAB.hit.pad(b, pt.x, pt.y, { side: s.layer[0] });
        const fi = pi >= 0 ? b.pads[pi].fp : (ev && ev.shiftKey ? LAB.hit.footprint(b, pt.x, pt.y) : -1);
        if (fi >= 0) { s.editKind = 'part move'; s.fpDrag = true; s.fpSel = fi; s.last = pt; if (pi >= 0 && b.pads[pi].net) s.sel = b.pads[pi].net; dirty(page); return true; }
        const k = netAt(s, pt.x, pt.y);
        if (k < 0) return false;
        s.editKind = 'stroke'; s.sel = k; s.brushing = true; s.brushNet = k; s.last = pt; s.fpSel = -1; dirty(page); readouts(page); render(page);
        return true;
      },
      move(page, pt) {
        const s = page.state;
        if (s.fpDrag) {
          // keep the courtyard inside the board outline's bbox
          const f = page.board.footprints[s.fpSel], bb = page.board.bbox; let dx = pt.x - s.last.x, dy = pt.y - s.last.y;
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of f.courtyard) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
          dx = Math.max(bb[0] - x0, Math.min(bb[2] - x1, dx)); dy = Math.max(bb[1] - y0, Math.min(bb[3] - y1, dy));
          if (x1 - x0 > bb[2] - bb[0]) dx = 0; if (y1 - y0 > bb[3] - bb[1]) dy = 0;
          LAB.moveFootprint(page.board, s.fpSel, dx, dy); s.last = { x: s.last.x + dx, y: s.last.y + dy }; dirty(page); return;
        }
        if (!s.brushing) return;
        const r = s.brushR || 1.2, d = Math.hypot(pt.x - s.last.x, pt.y - s.last.y), n = Math.max(1, Math.ceil(d / (r / 3)));
        for (let i = 1; i <= n; i++) s.strokes.push({ net: s.brushNet, r, x: s.last.x + (pt.x - s.last.x) * i / n, y: s.last.y + (pt.y - s.last.y) * i / n });
        s.last = pt; dirty(page);
      },
      up(page) { const s = page.state; s.fpDrag = false; s.brushing = false; if (s.editKind) s.pendingDiff = { kind: s.editKind, before: s.splitBefore }; dirty(page); },
    },
    hover(page, pt) { page.state.hoverPt = pt; tipAt(page, pt); },
  });

  // ---------- controls ----------
  const $ = id => document.getElementById(id);
  $('vc-layer').addEventListener('change', e => { page.state.layer = e.target.value; dirty(page); });
  $('vc-scrub').addEventListener('input', e => {
    const s = page.state; if (s.sel < 0) return;
    s.amps[s.sel] = +e.target.value; s.scrubbed.add(s.sel); dirty(page);
  });
  $('vc-br').addEventListener('input', e => { page.state.brushR = +e.target.value; $('vc-brv').textContent = (+e.target.value).toFixed(1) + ' mm'; });
  $('vc-labels').addEventListener('change', e => { page.state.labelAll = e.target.checked; });
  $('vc-necks').addEventListener('change', e => { page.state.necks = e.target.checked; });
  $('vc-ghost').addEventListener('change', e => { page.state.ghost = e.target.checked; });
  $('vc-trace').addEventListener('change', e => { page.state.trace = e.target.checked; render(page); });
  $('vc-gnd').addEventListener('change', e => { page.state.noGnd = e.target.checked; page.state.p = {}; dirty(page); });
  $('vc-erase').addEventListener('click', () => { page.state.strokes = []; dirty(page); });
  page.state.brushR = 1.2;
  $('vc-greed').addEventListener('input', () => { const g = greedVal(); page.state.greed = g; $('vc-gv').textContent = isFinite(g) ? g.toFixed(1) + '× width' : '∞ (pure partition)'; dirty(page); });
  page.canvas.addEventListener('pointerleave', () => { page.state.hoverPt = null; page.tip(null); });
})();
