// 13 current-heat: paint a power net's copper by hand; current density and temperature rise solve under the brush.
(function () {
  'use strict';
  const CELL = 0.2, LAYER = 'F.Cu';
  const SC = CH.selfCheck();
  const scErr = (SC.actual / SC.expected - 1) * 100;
  const SC2 = CH.selfCheck2(), sc2Err = (SC2.actual / SC2.expected - 1) * 100;

  // ---------- color ramps (alex-style: single hue from panel dark through the chart color to a pale tip) ----------
  function ramp(stops) { // stops [[t, r, g, b]]
    const lut = new Uint8Array(256 * 3);
    for (let k = 0; k < 256; k++) {
      const t = k / 255; let j = 0; while (j < stops.length - 2 && t > stops[j + 1][0]) j++;
      const a = stops[j], b = stops[j + 1], u = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
      for (let c = 0; c < 3; c++) lut[k * 3 + c] = Math.round(a[c + 1] + (b[c + 1] - a[c + 1]) * u);
    }
    return lut;
  }
  const RAMP_J = ramp([[0, 0x2b, 0x34, 0x4a], [0.55, 0x2f, 0x62, 0xe8], [1, 0xe6, 0xee, 0xff]]);
  const RAMP_T = ramp([[0, 0x16, 0x17, 0x18], [0.55, 0xe0, 0x3a, 0x2f], [1, 0xff, 0xe6, 0xdf]]);
  const COPPER = [0xb9, 0x82, 0x4f], FLOAT = [0x80, 0x85, 0x8c], IDLE = [0xa9, 0xac, 0xb0], WORK = [0x2f, 0x62, 0xe8];
  const lutCss = (lut, t) => { const k = Math.round(Math.max(0, Math.min(1, t)) * 255) * 3; return `rgb(${lut[k]},${lut[k + 1]},${lut[k + 2]})`; };

  // ---------- net setup ----------
  function fPads(b, ni) { return b.nets[ni].pads.filter(pi => CH.onLayer(b.pads[pi].layers, LAYER)); }
  function candidates(b) {
    const out = [];
    b.nets.forEach((n, ni) => {
      if (!ni || !n.intent || n.intent.kind === 'ground' || n.intent.kind === 'nc') return;
      if (fPads(b, ni).length < 2) return;
      const ft = b.tracks.filter(t => t.net === ni && t.layer === LAYER).length;
      const conn = fPads(b, ni).some(pi => /^J/.test(b.pads[pi].ref)) ? 1 : 0;
      out.push({ ni, amps: n.intent.amps, ft, conn, name: n.name });
    });
    // highest amps first; ties go to nets fed from a connector (a clear source), then to nets with F.Cu tracks
    out.sort((a, b) => (b.amps - a.amps) || ((b.ft > 0) - (a.ft > 0)) || (b.conn - a.conn) || (a.ni - b.ni));
    return out;
  }

  function setupBoard(page) {
    const b = page.board, s = page.state, g = s.g = new CH.Grid(b.bbox, CELL);
    s.inBoard = new Uint8Array(g.N);
    g.cells(b.bbox, 0, (i, x, y) => {
      let ins = LAB.geom.pointInPoly(x, y, b.outline);
      for (const h of b.outline_holes || []) if (LAB.geom.pointInPoly(x, y, h)) ins = false;
      s.inBoard[i] = ins ? 1 : 0;
    });
    s.therm = new CH.Therm(g, s.inBoard);
    s.elec = new CH.Elec(g);
    s.K = new Float32Array(g.N); s.q = new Float64Array(g.N);
    s.img = document.createElement('canvas'); s.img.width = g.nx; s.img.height = g.ny;
    s.imgCtx = s.img.getContext('2d'); s.imgData = s.imgCtx.createImageData(g.nx, g.ny);
    s.hatch = document.createElement('canvas'); s.hatch.width = g.nx; s.hatch.height = g.ny;
    s.cands = candidates(b);
    const sel = document.getElementById('net');
    sel.innerHTML = s.cands.map(c => `<option value="${c.ni}">${c.name} · ${c.amps} A</option>`).join('');
    // default: solve every candidate (power or >= 1 A, F.Cu copper joining source to a load) at its guessed current
    // and open on the one with the highest peak rise; ties (within 0.5 C) go to the longest source-to-load span
    const t0 = performance.now(), ranked = [];
    for (const c of s.cands) {
      const kind = b.nets[c.ni].intent.kind;
      if (!(c.ft > 0 && (kind === 'power' && c.amps >= 0.1 || c.amps >= 1))) continue;
      setNet(page, c.ni); s.elec.build(s.paint, s.role, s.fac); if (s.elec.open) continue;
      s.dirty = true; const t1 = performance.now();
      do solve(page); while ((s.elec.cg.res > 1e-7 || s.therm.cg.res > 1e-3) && performance.now() - t1 < 300);
      const sp = b.pads[s.srcPad]; c.span = Math.max(...s.loadPads.map(q => Math.hypot(b.pads[q].x - sp.x, b.pads[q].y - sp.y)));
      c.tmax1 = s.metrics.tmax1; c.rise = s.metrics.tmax1 * c.amps * c.amps; ranked.push(c);
    }
    ranked.sort((a, b) => Math.abs(b.rise - a.rise) > 0.5 ? b.rise - a.rise : b.span - a.span);
    s.rankMs = performance.now() - t0; s.ranked = ranked.map(c => c.name + ' ' + c.rise.toFixed(1) + ' C ' + c.span.toFixed(1) + ' mm');
    const isPow = c => b.nets[c.ni].intent.kind === 'power';
    const def = ranked[0] || s.cands.filter(isPow).sort((a, b) => b.amps - a.amps)[0] || s.cands[0];
    s.openedBy = ranked[0] === def ? 'hot' : 'open';
    if (def) {
      sel.value = def.ni; setNet(page, def.ni);
      if (def.tmax1 > 0 && def.rise < 10) { // board copper runs cool at the guess: start the slider where it runs hot
        const I = Math.max(0.5, Math.min(20, Math.round(Math.sqrt(25 / def.tmax1) * 2) / 2));
        setCurrent(page, I);
        document.getElementById('curnote').textContent = `Set to ${I.toFixed(1)} A so the board's own copper runs hot (peak rise near 25 °C); name-based guess was ${def.amps} A.`;
      }
    }
  }

  /** Try this step 1 names the net the page actually opened on */
  function updateTry(page) {
    const s = page.state, b = page.board, li = [...document.querySelectorAll('.lab-side section')].find(x => /Try this/i.test(x.querySelector('h2').textContent));
    if (!li || s.srcPad == null) return; const first = li.querySelector('li'); if (!first) return;
    const sp = b.pads[s.srcPad], name = b.nets[s.net].name, l0 = s.loadPads.map(q => b.pads[q]).find((p, k) => true);
    const ends = `${sp.ref}.${sp.num} to ${s.loadPads.length > 1 ? s.loadPads.length + ' loads' : l0 ? l0.ref + '.' + l0.num : 'its loads'}`;
    first.innerHTML = s.openedBy === 'picked'
      ? `You picked ${name} on ${page.boardName}, ${ends}. Paint across its brightest neck (or from the source to a dashed ring if it is open): peak rise, drop and peak J (p99) fall. Shift-drag erases.`
      : s.openedBy === 'open'
      ? `The page opens on ${name} (${page.boardName}), the highest-current net; its copper on this layer does not reach a load. Paint from source ${sp.ref}.${sp.num} to a dashed ring to close the circuit, then widen the brightest neck. Shift-drag erases.`
      : `The page opens on the net whose own copper runs hottest here: ${name} on ${page.boardName}, ${ends}. Paint across its brightest neck: peak rise, drop and peak J (p99) fall. Shift-drag erases.`;
  }

  function setNet(page, ni) {
    const b = page.board, s = page.state, g = s.g, clr = (b.rules && b.rules.clearance) || 0.2; s.clr = clr;
    s.net = ni; s.blind = 0; s.blindRec = null; s.ghost = null; updateBlindUi(page);
    s.amps = b.nets[ni].intent.amps; setCurrent(page, s.amps);
    const cn = document.getElementById('curnote'); if (cn) cn.textContent = `Name-based guess for ${b.nets[ni].name}: ${s.amps} A (min 0.5 A), not a measured load.`;
    // obstacles: other nets' copper on this layer, dilated by clearance + half a cell
    s.obst = new Uint8Array(g.N); s.other = new Uint8Array(g.N);
    const grow = clr + g.c / 2;
    b.pads.forEach(p => { if (p.net === ni || !CH.onLayer(p.layers, LAYER)) return; CH.stampPad(g, s.obst, p, grow, 1); CH.stampPad(g, s.other, p, 0, 1); });
    b.tracks.forEach(t => { if (t.net === ni || t.layer !== LAYER) return; CH.stampTrack(g, s.obst, t, grow, 1); CH.stampTrack(g, s.other, t, 0, 1); });
    b.vias.forEach(v => { if (v.net === ni) return; CH.stampDisc(g, s.obst, v.x, v.y, v.d / 2 + grow, 1); CH.stampDisc(g, s.other, v.x, v.y, v.d / 2, 1); });
    for (let i = 0; i < g.N; i++) if (!s.inBoard[i]) s.obst[i] = 1;
    // pads of this net: source (prefer a connector J*) and loads
    const pads = fPads(b, ni);
    const src = pads.find(pi => /^J/.test(b.pads[pi].ref)) ?? pads[0];
    s.role = new Int8Array(g.N); s.lockPad = new Uint8Array(g.N);
    const grow0 = g.c * 0.25;
    setSource(page, src);
    for (let i = 0; i < g.N; i++) if (s.role[i]) { s.lockPad[i] = 1; s.obst[i] = 0; }
    // start copper: the net's own tracks, pads and vias on this layer
    // coverage: each cell's covered fraction (8x8 supersample) is its sheet-conductance factor; pads count as full cells
    s.fac0 = new Float32Array(g.N); s.paint0 = new Uint8Array(g.N);
    b.tracks.forEach(t => { if (t.net === ni && t.layer === LAYER) CH.coverTrack(g, s.fac0, t); });
    b.vias.forEach(v => { if (v.net === ni) CH.coverDisc(g, s.fac0, v.x, v.y, v.d / 2); });
    for (let i = 0; i < g.N; i++) { if (s.lockPad[i]) s.fac0[i] = 1; if (s.fac0[i] > 0 && !s.obst[i] || s.lockPad[i]) s.paint0[i] = 1; else s.fac0[i] = 0; }
    s.paint = s.paint0.slice(); s.fac = s.fac0.slice();
    s.elec.cg.x.fill(0); s.therm.cg.x.fill(0);
    drawHatch(page);
    s.dirty = true; s.solveT = 0;
    fitNet(page); updateTry(page);
  }

  /** make pad pi the source; every other pad of the net on this layer is a load */
  function setSource(page, pi) {
    const s = page.state, b = page.board, g = s.g, grow0 = g.c * 0.25;
    s.srcPad = pi; s.loadPads = fPads(b, s.net).filter(q => q !== pi); s.role.fill(0);
    s.loadCells = {};
    for (const q of s.loadPads) {
      const m = new Uint8Array(g.N); CH.stampPad(g, m, b.pads[q], grow0, 1);
      const cells = []; for (let i = 0; i < g.N; i++) if (m[i]) { s.role[i] = 2; cells.push(i); }
      s.loadCells[q] = cells;
    }
    CH.stampPad(g, s.role, b.pads[pi], grow0, 1);
    s.dirty = true;
  }

  /** zoom to the net's pads and tracks on this layer, at least 22 x 16 mm */
  function fitNet(page) {
    const b = page.board, s = page.state, g = s.g, pts = [], v = page.view;
    for (const pi of [s.srcPad, ...s.loadPads]) { const q = CH.padBB(b.pads[pi]); pts.push([q[0], q[1]], [q[2], q[3]]); }
    for (let i = 0; i < g.N; i++) if (s.paint[i]) pts.push([g.cx(i), g.cy(i)]);
    let bb = LAB.geom.bbox(pts); const M = 3; bb = [bb[0] - M, bb[1] - M, bb[2] + M, bb[3] + M];
    // usable area: below the legend box (top 125 px) and above the hint line (bottom 28 px)
    v.resize(); const top = 125, bot = 28, side = 16, aw = v.w - 2 * side, ah = v.h - top - bot;
    const bw = bb[2] - bb[0], bh = bb[3] - bb[1]; v.scale = Math.min(aw / bw, ah / bh);
    v.ox = side + aw / 2 - (bb[0] + bw / 2) * v.scale; v.oy = top + ah / 2 - (bb[1] + bh / 2) * v.scale;
  }

  function drawHatch(page) {
    const s = page.state, g = s.g, ctx = s.hatch.getContext('2d'), im = ctx.createImageData(g.nx, g.ny);
    for (let i = 0; i < g.N; i++) {
      if (!s.obst[i] || !s.inBoard[i]) continue;
      im.data[i * 4] = 0xff; im.data[i * 4 + 1] = 0x5a; im.data[i * 4 + 2] = 0x4a; im.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(im, 0, 0); // flat mask in the critical color; drawn at ~11 % alpha, brighter where the brush is refused
  }

  function setCurrent(page, I) {
    I = Math.max(0.5, Math.min(20, I)); page.state.I = I;
    const el = document.getElementById('cur'), lv = document.getElementById('curv');
    if (el) el.value = I; if (lv) lv.textContent = I.toFixed(1) + ' A';
    const ipc = document.getElementById('ipc'); if (ipc) ipc.textContent = CH.ipc(I, 1).toFixed(1);
    const ipcI = document.getElementById('ipcI'); if (ipcI) ipcI.textContent = I.toFixed(1);
  }

  // ---------- solve each frame ----------
  function solve(page) {
    const s = page.state, b = page.board, g = s.g;
    if (!s.g || s.net == null) return;
    const now = performance.now();
    if (s.dirty) {
      s.elec.build(s.paint, s.role, s.fac);
      const cu = new Float32Array(g.N); for (let i = 0; i < g.N; i++) cu[i] = Math.max(s.paint[i] ? s.fac[i] : 0, s.other[i]);
      const planes = document.getElementById('planes').checked ? 2 * CH.K_CU * CH.T_CU : 0;
      s.therm.build(cu, planes, b.thickness || 1.6); s.therm.cg.restart();
      s.dirty = false; s.elecSettled = false; s.qStale = true;
    }
    const e = s.elec;
    // electrical: unit current, fixed time budget per frame
    if (!e.open && e.cg.res > 1e-7) { e.cg.run(1e-7, 6); s.qStale = true; }
    const eSet = e.open || e.cg.res <= 1e-7;
    s.drop1 = e.post(1, s.K, s.q); // per 1 A
    // thermal: restart from the latest loss map at most every 150 ms while the electrical solve moves, once more when settled
    if (s.qStale && (eSet || now - (s.tRestart || 0) > 150)) { s.therm.setSource(s.q); s.tRestart = now; s.qStale = !eSet; }
    s.therm.cg.run(2e-6, 7);
    s.settled = eSet && s.therm.cg.res <= 2e-6;
    s.metrics = metrics(page);
  }

  function metrics(page) {
    const s = page.state, g = s.g, I = s.I, A = g.c * g.c, act = s.elec.active;
    let area = 0, n = 0, kmax = 0; const ks = [];
    for (let i = 0; i < g.N; i++) if (s.paint[i]) { area += A; if (act[i]) { const k = s.K[i]; ks.push(k); if (k > kmax) kmax = k; } }
    ks.sort((a, b) => a - b);
    const p95 = ks.length ? ks[Math.floor(0.95 * (ks.length - 1))] : 0, p90 = ks.length ? ks[Math.floor(0.9 * (ks.length - 1))] : 0, p99 = ks.length ? ks[Math.floor(0.99 * (ks.length - 1))] : 0;
    let idle = 0, tot = 0;
    for (let i = 0; i < g.N; i++) if (s.paint[i]) { tot++; if (!act[i] || s.K[i] < 0.05 * p95) idle++; }
    let tmax = 0; const T = s.therm.cg.x; for (let i = 0; i < g.N; i++) if (T[i] > tmax) tmax = T[i];
    const open = s.elec.open;
    return {
      open, area, kmax: kmax * I, p95: p95 * I, p90u: p90, idle: tot ? idle / tot : 0,
      drop: open ? NaN : s.drop1 * I, res: open ? NaN : s.drop1, loss: open ? NaN : s.drop1 * I * I,
      jpk: open ? NaN : p99 * I / (CH.T_CU * 1e3), jmax: kmax * I / (CH.T_CU * 1e3), rise: open ? NaN : tmax * I * I, tmax1: tmax,
    };
  }

  function showTiles(page) {
    const s = page.state, m = s.metrics; if (!m) return;
    const hide = s.blind === 1;
    const num = (id, v) => page.set(id, hide ? 'hidden' : m.open ? '–' : v);
    num('drop', m.drop * 1e3); num('res', m.res * 1e3); num('loss', m.loss * 1e3); num('jpk', m.jpk); num('rise', m.rise > T_MODEL ? '>' + T_MODEL : m.rise);
    const lim = limits();
    if (m.open && !hide) sub('drop', 'open circuit', 'var(--ax-critical)');
    else status('drop', hide || m.open ? null : m.drop * 1e3 > lim.V, `${lim.V} mV`);
    if (!hide && !m.open && m.rise > T_MODEL) { sub('rise', 'outside model', 'var(--ax-critical)'); document.getElementById('tile-rise').style.color = 'var(--ax-critical)'; document.getElementById('tile-rise').title = 'outside model: no copper TCR, no radiation'; }
    else status('rise', hide || m.open ? null : m.rise > lim.T, `${lim.T} °C`);
    page.set('idle', hide ? 'hidden' : m.open ? '–' : m.idle * 100);
    page.set('area', m.area);
    page.set('state', hide ? 'hidden' : s.settled ? 'settled' : 'settling');
    sub('state', hide ? '' : `residual ${Math.max(s.elec.cg.res, s.therm.cg.res).toExponential(0)}`);
    const st = document.getElementById('tile-state'); if (st) st.style.opacity = s.settled || hide ? 1 : 0.6;
    // blind scorecard
    if (s.blind === 2 && !s.blindRec && s.settled) { s.blindRec = snap(m); }
    if (s.blind === 2 && s.blindRec) {
      const w = snap(m), d = (w.area / s.blindRec.area - 1) * 100;
      if (s.blindRec.open) { page.set('score', 'open'); sub('score', 'blind open: no Δ'); }
      else if (w.open) { page.set('score', 'open'); sub('score', 'field shape open'); }
      else { page.set('score', (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(0) + ' %'); sub('score', 'with field vs blind'); }
      renderScore(s.blindRec, w);
    } else { page.set('score', '–'); sub('score', s.blind === 1 ? 'painting blind' : s.blind === 2 ? 'measuring' : 'not run'); }
  }
  const T_MODEL = 100; // °C rise above which the fixed-resistivity, convection-only model is not trusted
  const limits = () => ({ T: +document.getElementById('limT').value || 20, V: +document.getElementById('limV').value || 50 });
  /** plain sub-line under a tile (fixed height, so the tile never changes size) */
  function sub(id, txt, color) {
    const tile = document.getElementById('tile-' + id).closest('.ax-tile'); let el = tile.querySelector('.ch-stat');
    if (!el) { el = document.createElement('div'); el.className = 'ch-stat'; tile.appendChild(el); }
    if (el.textContent !== txt) el.textContent = txt; el.style.color = color || 'var(--ax-muted)';
    document.getElementById('tile-' + id).style.color = '';
  }
  /** limit status line under a tile: over (critical) / ok (good) / blank */
  function status(id, over, txt) {
    const tile = document.getElementById('tile-' + id).closest('.ax-tile'); let el = tile.querySelector('.ch-stat');
    if (!el) { el = document.createElement('div'); el.className = 'ch-stat'; tile.appendChild(el); }
    const val = document.getElementById('tile-' + id);
    val.title = '';
    if (over == null) { el.textContent = ''; val.style.color = ''; return; }
    el.textContent = over ? `over · limit ${txt}` : `ok · limit ${txt}`;
    el.style.color = over ? 'var(--ax-critical)' : 'var(--ax-good)'; val.style.color = over ? 'var(--ax-critical)' : '';
  }
  const snap = m => { const l = limits(); return { area: m.area, drop: m.drop * 1e3, rise: m.rise, ok: !m.open && m.drop * 1e3 < l.V && m.rise < l.T, open: m.open }; };
  function renderScore(a, b) {
    const el = document.getElementById('scorecard'); if (!el) return;
    const f = (v, d) => isFinite(v) ? v.toFixed(d) : 'open';
    const both = !a.open && !b.open; // percentages only when both shapes conduct
    const pct = (x, y) => (both && isFinite(x) && isFinite(y) && x) ? ((y / x - 1) * 100).toFixed(0) + ' %' : '–';
    const okS = o => o ? 'yes' : 'no';
    el.innerHTML = `<table class="ch-score"><tr><th></th><th>Blind</th><th>With field</th><th>Δ</th></tr>
      <tr><td>Area mm²</td><td>${f(a.area, 1)}</td><td class="live">${f(b.area, 1)}</td><td class="live">${pct(a.area, b.area)}</td></tr>
      <tr><td>Drop mV</td><td>${f(a.drop, 1)}</td><td class="live">${f(b.drop, 1)}</td><td>${pct(a.drop, b.drop)}</td></tr>
      <tr><td>Rise °C</td><td>${f(a.rise, 1)}</td><td class="live">${f(b.rise, 1)}</td><td>${pct(a.rise, b.rise)}</td></tr>
      <tr><td>Limits met</td><td>${okS(a.ok)}</td><td class="live">${okS(b.ok)}</td><td></td></tr></table>
      ${a.open ? '<p class="ch-note">Blind shape open: no comparison.</p>' : b.open ? '<p class="ch-note">With-field shape is open: no comparison until it reaches a load.</p>' : ''}`;
  }

  // ---------- painting ----------
  function stamp(page, x, y, erase) {
    const s = page.state, g = s.g, r = s.brush / 2;
    let ch = false, refused = false;
    g.cells([x, y, x, y], r + g.c, (i, cx, cy) => {
      if (Math.hypot(cx - x, cy - y) > r) return;
      if (erase) { if (s.paint[i] && !s.lockPad[i]) { s.paint[i] = 0; s.fac[i] = 0; ch = true; } }
      else if (s.fac[i] < 1 && !s.obst[i] && s.inBoard[i]) { s.paint[i] = 1; s.fac[i] = 1; ch = true; }
      else if (s.obst[i] && s.inBoard[i] && !s.paint[i]) refused = true;
    });
    if (refused) s.refuse = { x, y, r, t: performance.now() };
    if (ch) s.dirty = true;
  }
  function strokeTo(page, pt, erase) {
    const s = page.state, l = s.last || pt, d = Math.hypot(pt.x - l.x, pt.y - l.y), step = Math.max(CELL / 2, s.brush / 4);
    const n = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= n; k++) stamp(page, l.x + (pt.x - l.x) * k / n, l.y + (pt.y - l.y) * k / n, erase);
    s.last = { x: pt.x, y: pt.y };
  }

  // ---------- blind test ----------
  function updateBlindUi(page) {
    const s = page.state, bt = document.getElementById('blind'); if (!bt) return;
    bt.textContent = s.blind === 1 ? 'Reveal' : s.blind === 2 ? 'Blind test again' : 'Blind test';
    const sc = document.getElementById('scorecard'); if (sc && s.blind !== 2) sc.innerHTML = s.blind === 1 ? '<p class="ch-note">Paint the whole shape as you would in KiCad, then press Reveal.</p>' : '';
  }
  function blindClick(page) {
    const s = page.state;
    if (s.blind !== 1) {
      s.blind = 1; s.blindRec = null; s.ghost = null; s.openAsked = false; setField(page, false);
      s.paint = new Uint8Array(s.g.N); s.fac = new Float32Array(s.g.N); for (let i = 0; i < s.g.N; i++) if (s.lockPad[i]) { s.paint[i] = 1; s.fac[i] = 1; } s.dirty = true;
    } else {
      // finish the solve now so the blind column is the settled blind shape, whatever is painted next
      const t0 = performance.now(); do solve(page); while (!s.settled && performance.now() - t0 < 2000);
      if (s.metrics.open && !s.openAsked) { s.openAsked = true; updateBlindUi(page); return; } // ask once
      s.blind = 2; s.openAsked = false; setField(page, true); s.ghost = ghostPath(s.g, s.paint);
      s.blindRec = snap(s.metrics);
    }
    updateBlindUi(page);
  }
  function ghostPath(g, m) {
    const p = new Path2D(), nx = g.nx, c = g.c;
    for (let i = 0; i < g.N; i++) {
      if (!m[i]) continue; const x = g.x0 + (i % nx) * c, y = g.y0 + ((i / nx) | 0) * c;
      if (!m[i - 1]) { p.moveTo(x, y); p.lineTo(x, y + c); } if (!m[i + 1]) { p.moveTo(x + c, y); p.lineTo(x + c, y + c); }
      if (!m[i - nx]) { p.moveTo(x, y); p.lineTo(x + c, y); } if (!m[i + nx]) { p.moveTo(x, y + c); p.lineTo(x + c, y + c); }
    }
    return p;
  }
  function setField(page, on) {
    page.state.field = on; const b = document.getElementById('field'); if (b) b.textContent = 'Field: ' + (on ? 'on' : 'off');
  }
  function setView(page, v) {
    page.state.view = v; for (const k of ['J', 'T', 'idle']) { const b = document.getElementById('v-' + k); if (b) b.classList.toggle('on', k === v); }
  }
  function setMode(page, erase) {
    page.state.erase = erase; const b = document.getElementById('mode'); if (b) b.textContent = erase ? 'Eraser (E)' : 'Brush (E)';
  }

  // ---------- drawing ----------
  function paintRaster(page) {
    const s = page.state, g = s.g, d = s.imgData.data, m = s.metrics, act = s.elec.active, I = s.I;
    d.fill(0);
    const field = s.field && !(s.blind === 1);
    // fixed scales: |J| 0 .. max(10 A/mm2, p99 |J|); temperature 0 .. max(40, 2 x limit) C
    const lim = limits(), jTop = Math.max(10, m && !m.open ? m.jpk : 0), kTop = jTop * CH.T_CU * 1e3, tHi = Math.max(40, 2 * lim.T);
    s.legend = null;
    if (field && s.view === 'T') {
      const T = s.therm.cg.x, sc = I * I / tHi;
      for (let i = 0; i < g.N; i++) {
        if (!s.inBoard[i]) continue; const k = Math.round(Math.max(0, Math.min(1, T[i] * sc)) * 255) * 3;
        d[i * 4] = RAMP_T[k]; d[i * 4 + 1] = RAMP_T[k + 1]; d[i * 4 + 2] = RAMP_T[k + 2]; d[i * 4 + 3] = 235;
      }
      s.legend = { lut: RAMP_T, lo: 0, hi: tHi, tick: lim.T, unit: '°C', title: 'temperature rise over ambient', note: m && !m.open && m.rise > T_MODEL ? ['peak > 100 °C: outside model', '(no copper TCR, no radiation)'] : null };
    } else {
      for (let i = 0; i < g.N; i++) {
        if (!s.paint[i]) continue; let c;
        if (!field) c = COPPER;
        else if (!act[i]) c = FLOAT;
        else if (s.view === 'idle') c = (s.K[i] * I < 0.05 * m.p95) ? IDLE : WORK;
        else { const k = Math.round(Math.max(0, Math.min(1, s.K[i] * I / kTop)) * 255) * 3; c = [RAMP_J[k], RAMP_J[k + 1], RAMP_J[k + 2]]; }
        d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
      }
      if (field && s.view === 'J' && s.hint && m && !m.open && m.p90u > 0) {
        const nx = g.nx, ok = j => s.paint[j] && act[j] && s.K[j] >= m.p90u;
        for (let i = 0; i < g.N; i++) {
          if (s.paint[i] || s.obst[i] || !s.inBoard[i]) continue;
          if (ok(i - 1) || ok(i + 1) || ok(i - nx) || ok(i + nx)) { d[i * 4] = 0xe4; d[i * 4 + 1] = 0xe1; d[i * 4 + 2] = 0xd8; d[i * 4 + 3] = 150; }
        }
      }
      if (field && m && m.open) s.legend = { msg: ['paint from source to a load to close the circuit', 'source: thick ring · loads: dashed rings'] };
      else if (field && s.view === 'J') s.legend = { lut: RAMP_J, lo: 0, hi: jTop, unit: 'A/mm²', title: '|J| current density, top = p99', hint: s.hint };
      if (field && s.view === 'idle') s.legend = { swatches: [[WORK, 'carrying current'], [IDLE, 'idle: |J| < 5 % of p95'], [FLOAT, 'floating: not tied to source']] };
    }
    s.imgCtx.putImageData(s.imgData, 0, 0);
  }

  function draw(page, ctx, view) {
    const s = page.state, b = page.board, g = s.g;
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    if (!g || s.net == null) return;
    const field = s.field && s.blind !== 1;
    // GND pour, very dim: it would be re-poured round the painted shape
    LAB.draw.zones(ctx, view, b, { layers: [LAYER], alpha: 0.05 });
    // other nets' copper on this layer, muted so the field reads first
    const muted = field ? '#3b3f45' : null;
    LAB.draw.tracks(ctx, view, b, { layers: [LAYER], alpha: 0.9, color: t => t.net === s.net ? 'rgba(0,0,0,0)' : (muted || LAB.netColor(b, t.net)) });
    paintRaster(page);
    ctx.imageSmoothingEnabled = false;
    if (field && s.view === 'T') ctx.drawImage(s.img, g.x0, g.y0, g.nx * g.c, g.ny * g.c);
    LAB.draw.pads(ctx, view, b, { side: 'F', color: (p) => p.net === s.net ? 'rgba(0,0,0,0)' : (muted || LAB.netColor(b, p.net)) });
    LAB.draw.vias(ctx, view, { vias: b.vias.filter(v => v.net !== s.net) }, { color: v => muted || LAB.netColor(b, v.net) });
    // unpaintable area (other nets' copper + clearance): flat faint tint, no pattern
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 0.11; ctx.drawImage(s.hatch, g.x0, g.y0, g.nx * g.c, g.ny * g.c); ctx.globalAlpha = 1;
    const rf = s.refuse, age = rf ? performance.now() - rf.t : 1e9;
    if (age < 450) { // brief flash under the brush where painting was refused
      ctx.save(); ctx.beginPath(); ctx.arc(rf.x, rf.y, rf.r + 0.3, 0, 7); ctx.clip();
      ctx.globalAlpha = 0.5 * (1 - age / 450); ctx.drawImage(s.hatch, g.x0, g.y0, g.nx * g.c, g.ny * g.c); ctx.restore(); ctx.globalAlpha = 1;
    }
    if (!(field && s.view === 'T')) ctx.drawImage(s.img, g.x0, g.y0, g.nx * g.c, g.ny * g.c);
    else { // temperature view: outline the painted shape
      if (!s.outline || s.outlineRev !== s.paintRev) { s.outline = ghostPath(g, s.paint); s.outlineRev = s.paintRev; }
      ctx.strokeStyle = 'rgba(228,225,216,0.75)'; ctx.lineWidth = view.px(1); ctx.stroke(s.outline);
    }
    if (s.ghost) { ctx.setLineDash([view.px(4), view.px(3)]); ctx.strokeStyle = 'rgba(228,225,216,0.8)'; ctx.lineWidth = view.px(1.2); ctx.stroke(s.ghost); ctx.setLineDash([]); }
    // source and loads
    const pads = b.pads, act = s.elec.active;
    const ring = (pi, w, dash) => { const p = pads[pi]; ctx.beginPath(); if (p.poly.length) LAB.draw.polyPath(ctx, p.poly); else ctx.arc(p.x, p.y, Math.max(p.w, p.h) / 2, 0, 7); ctx.lineWidth = view.px(w); ctx.setLineDash(dash ? [view.px(3), view.px(3)] : []); ctx.strokeStyle = '#e4e1d8'; ctx.stroke(); ctx.setLineDash([]); };
    ring(s.srcPad, 2.4);
    // load shares from the solve: current into each load pad's 0 V cells from its connected neighbors
    const x = s.elec.cg.x, wE = s.elec.wE, wS = s.elec.wS, nx = g.nx, share = {}; let tot = 0;
    for (const q of s.loadPads) {
      let f = 0; const joined = (s.loadCells[q] || []).some(i => act[i] === 2);
      if (joined && !s.elec.open) for (const i of s.loadCells[q]) {
        if (act[i] !== 2) continue;
        if (act[i + 1] === 1) f += wE[i] * x[i + 1]; if (act[i - 1] === 1) f += wE[i - 1] * x[i - 1];
        if (act[i + nx] === 1) f += wS[i] * x[i + nx]; if (act[i - nx] === 1) f += wS[i - nx] * x[i - nx];
      }
      share[q] = { joined, f }; tot += f;
    }
    for (const q of s.loadPads) ring(q, share[q].joined ? 2.4 : 1.4, !share[q].joined);
    LAB.draw.footprints(ctx, view, b, { labels: false });
    // labels
    view.screen(ctx); ctx.font = "11px 'Roboto Mono', monospace"; ctx.textBaseline = 'bottom'; ctx.textAlign = 'center';
    const sp = pads[s.srcPad], [sx, sy] = view.toScreen(sp.x, sp.y - Math.max(sp.w, sp.h) / 2);
    ctx.fillStyle = '#e4e1d8'; ctx.fillText(`source ${sp.ref}.${sp.num} · ${s.I.toFixed(1)} A in`, sx, sy - 4);
    ctx.textBaseline = 'top';
    s.share = share; s.unjoined = s.loadPads.filter(q => !share[q].joined).length;
    for (const q of s.loadPads) {
      const p = pads[q], sh = share[q];
      if (!sh.joined) continue; // unjoined loads: dashed ring only, name in the hover tooltip, counted near the legend
      let t = `load ${p.ref}.${p.num}`;
      if (s.loadPads.length > 1 && tot > 0 && s.blind !== 1) t += ` · ${(100 * sh.f / tot).toFixed(0)} % (${(s.I * sh.f / tot).toFixed(2)} A)`;
      // label on the side of the pad facing away from the source, on a dark backing so it reads over copper
      const bb = CH.padBB(p), dx = p.x - sp.x, dy = p.y - sp.y, tw = ctx.measureText(t).width + 8;
      let lx, ly;
      if (Math.abs(dx) > Math.abs(dy)) { const e = view.toScreen(dx > 0 ? bb[2] : bb[0], p.y); lx = dx > 0 ? e[0] + 6 : e[0] - 6 - tw; ly = e[1] - 8; }
      else { const e = view.toScreen(p.x, dy > 0 ? bb[3] : bb[1]); lx = e[0] - tw / 2; ly = dy > 0 ? e[1] + 4 : e[1] - 20; }
      ctx.fillStyle = 'rgba(14,15,16,0.88)'; ctx.fillRect(lx, ly, tw, 16);
      ctx.textAlign = 'left'; ctx.fillStyle = sh.joined ? '#e4e1d8' : '#8a877e'; ctx.fillText(t, lx + 4, ly + 2);
    }
    // brush ring
    if (page.mouse) {
      const [mx, my] = [page.mouse.px, page.mouse.py], r = s.brush / 2 * view.scale;
      ctx.beginPath(); ctx.arc(mx, my, r, 0, 7); ctx.lineWidth = 1.2; ctx.strokeStyle = s.erase ? 'rgba(228,225,216,0.9)' : 'rgba(228,225,216,0.6)';
      if (s.erase) ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
    }
    s.legendBottom = 8; drawLegend(page, ctx, view);
    if (s.unjoined > 0) {
      const t = `${s.unjoined} load${s.unjoined > 1 ? 's' : ''} not joined on this layer (dashed rings)`;
      ctx.font = "11px 'Roboto Mono', monospace"; const tw = ctx.measureText(t).width + 12, ly = s.legendBottom + 6;
      ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(view.w - 12 - tw, ly, tw, 18);
      ctx.fillStyle = '#8a877e'; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(t, view.w - 6 - tw, ly + 3);
    }
    if (s.blind === 1 && s.openAsked) {
      const t = 'blind shape does not reach a load yet: keep painting, or press Reveal again to score it as open';
      ctx.font = "12px 'Roboto Mono', monospace"; const tw = ctx.measureText(t).width + 16;
      ctx.fillStyle = 'rgba(20,21,22,0.95)'; ctx.fillRect(12, 12, tw, 26); ctx.strokeStyle = '#ff5a4a'; ctx.lineWidth = 1; ctx.strokeRect(12, 12, tw, 26);
      ctx.fillStyle = '#e4e1d8'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(t, 20, 25);
    }
  }

  function drawLegend(page, ctx, view) {
    const s = page.state, L = s.legend; if (!L) return;
    const x = view.w - 300, y = 12, w = 280;
    ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.strokeStyle = '#2a2c2f'; ctx.lineWidth = 1;
    if (L.msg) {
      ctx.font = "12px 'Roboto Mono', monospace"; const mw = Math.max(ctx.measureText(L.msg[0]).width, 260), mx = view.w - mw - 20;
      ctx.fillRect(mx - 8, y - 4, mw + 16, 40); ctx.strokeRect(mx - 8, y - 4, mw + 16, 40);
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillStyle = '#e4e1d8'; ctx.fillText(L.msg[0], mx, y); ctx.font = "11px 'Roboto Mono', monospace"; ctx.fillStyle = '#8a877e'; ctx.fillText(L.msg[1], mx, y + 17); s.legendBottom = y + 36; return;
    }
    const h = (L.swatches ? 22 + L.swatches.length * 16 : L.hint ? 110 : 96) + (L.note ? 30 : 0);
    ctx.fillRect(x - 8, y - 4, w + 16, h); ctx.strokeRect(x - 8, y - 4, w + 16, h); s.legendBottom = y - 4 + h;
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = "11px 'Roboto Mono', monospace"; ctx.fillStyle = '#8a877e';
    if (L.swatches) {
      ctx.fillText('idle copper · 0.2 mm/cell', x, y);
      L.swatches.forEach((sw, k) => { ctx.fillStyle = `rgb(${sw[0]})`; ctx.fillRect(x, y + 18 + k * 16, 12, 10); ctx.fillStyle = '#e4e1d8'; ctx.fillText(sw[1], x + 18, y + 16 + k * 16); });
      return;
    }
    ctx.fillText(L.unit === 'A/mm²' ? L.title.replace(',', ', A/mm²,') : `${L.title}, ${L.unit}`, x, y);
    for (let k = 0; k < w; k++) { ctx.fillStyle = lutCss(L.lut, k / (w - 1)); ctx.fillRect(x + k, y + 18, 1.5, 12); }
    ctx.fillStyle = '#e4e1d8'; ctx.fillText('0', x, y + 34);
    if (L.tick != null) { const tx = x + w * Math.min(1, L.tick / L.hi); ctx.fillRect(tx - 1, y + 14, 2, 20); ctx.textAlign = 'center'; ctx.fillText('limit ' + L.tick, tx, y + 34); }
    ctx.textAlign = 'right'; ctx.fillText(L.hi.toFixed(L.hi < 10 ? 1 : 0) + ' ' + L.unit, x + w, y + 34);
    ctx.textAlign = 'left'; ctx.fillStyle = '#8a877e'; ctx.fillText('linear · 0.2 mm/cell · grey: floating', x, y + 48);
    ctx.fillText('ring: source / load · dashed: not joined', x, y + 62);
    ctx.fillStyle = 'rgba(255,90,74,0.35)'; ctx.fillRect(x, y + (L.hint ? 93 : 79), 8, 8); ctx.fillStyle = '#8a877e';
    ctx.fillText(`tinted = unpaintable: other nets + ${s.clr} mm`, x + 14, y + (L.hint ? 90 : 76));
    if (L.note) { ctx.fillStyle = '#ff5a4a'; const ny = y + (L.hint ? 104 : 90); ctx.fillText(L.note[0], x, ny); ctx.fillText(L.note[1], x, ny + 14); }
    if (L.hint) { ctx.fillStyle = 'rgb(228,225,216)'; ctx.fillRect(x, y + 79, 8, 8); ctx.fillStyle = '#8a877e'; ctx.fillText('hint: bare cell next to top-10 % |J|', x + 14, y + 76); }
  }

  // ---------- page ----------
  const controls = `
    <label>Net <select id="net"></select></label>
    <label>Current <span id="curv">3.0 A</span></label><input type="range" id="cur" min="0.5" max="20" step="0.5" value="3">
    <p class="ch-note" id="curnote">Starts at the kit's name-based guess for the net (min 0.5 A), not a measured load.</p>
    <label>Limits <span><input type="number" id="limT" value="20" min="1" max="200" step="1" class="ch-num"> °C rise · <input type="number" id="limV" value="50" min="1" max="2000" step="5" class="ch-num"> mV drop</span></label>
    <label>Brush <span id="brv">1.0 mm</span></label><input type="range" id="br" min="0.4" max="6" step="0.2" value="1">
    <div class="ch-row"><button class="ax-btn" id="mode">Brush (E)</button><button class="ax-btn" id="field">Field: on</button></div>
    <div class="ch-row"><button class="ax-btn on" id="v-J">Current</button><button class="ax-btn" id="v-T">Temperature</button><button class="ax-btn" id="v-idle">Idle</button></div>
    <div class="ch-row"><button class="ax-btn primary" id="blind">Blind test</button><button class="ax-btn" id="clear">Clear to pads</button></div>
    <label style="text-transform:none"><span>Hint: outline bare cells that want copper</span><input type="checkbox" id="hint" checked></label>
    <label style="text-transform:none"><span>Inner planes spread heat (In1, In2 as solid 35 µm copper)</span><input type="checkbox" id="planes"></label>
    <div id="scorecard"></div>`;

  const page = LAB.page({
    num: '13', title: 'Current heat', stream: 'C fields', board: 'motor', boards: ['motor', 'qwiic', 'esp32s3'],
    idea: 'A power net has no traces here, only copper you paint with a brush. Current density and temperature rise solve under the brush: necks glow, idle copper goes grey, and the tiles count millivolts, milliwatts and square millimetres.',
    assumption: 'With current density and temperature live, you paint a shape that meets the same limits (rise under 20 °C, drop under 50 mV) with at least 25 % less copper than the shape you paint blind, or you fix a hot neck the blind shape had.',
    tryThis: ['The page opens on the net whose own copper runs hottest (motor board: MOTOR_B, J2 to U1.10, Peak rise over its limit). Paint across the thin bright neck at U1: peak rise, drop and peak J (p99) fall. Shift-drag erases.',
      'Switch the view to Idle and erase grey copper the current does not use; watch area fall while drop barely moves. Then Temperature, and push the current slider to 10 A.',
      'Press Blind test: the net is cleared to its pads, field and field numbers hidden. Paint the shape as in KiCad, press Reveal, then improve it with the field on and read the scorecard.'],
    faked: [
      `Raster ${CELL} mm per cell, one layer (F.Cu). The board's own tracks and vias rasterize with coverage: each cell is supersampled 8 × 8 and the covered fraction is its sheet-conductance factor; the conductance between two cells is the harmonic mean of their factors / R<sub>s</sub>. (3 × 3 quantizes width to a third of a cell and read the 0.25 mm check 25 % high.) Brush strokes and pads are full cells. Drill holes in this net's pads count as copper.`,
      `Electrical: Laplace on painted cells, 5-point stencil, sheet resistance R<sub>s</sub> = ρ/t = 1.72e-8 Ω·m / 35 µm = ${(CH.RS * 1e3).toFixed(3)} mΩ per square (1 oz, 20 °C, no temperature coefficient). Current I enters spread evenly over the source pad cells; all load pad cells held at 0 V, so the split between loads comes from the solve, not real load demand. Jacobi-preconditioned CG, warm-started, about 6 ms per frame.`,
      'Copper not connected to the source pad is left out of the solve and drawn grey as floating. If no load connects, the Drop tile says open circuit.',
      'Drop V = mean source-pad potential (mV). Resistance R = V / I (mΩ). Loss P = I·V (mW). Sheet current K = |∇φ| / R<sub>s</sub> (A/mm), current density J = K / 35 µm (A/mm²); K is averaged over each cell and its connected 4 neighbors. Peak J is the 99th percentile of |J| over connected copper cells, labeled p99: on a raster an inside corner is a singularity, so the single hottest cell depends on the mesh, not the copper. The J color scale runs 0 to max(10 A/mm², p99); the temperature scale is fixed at 0 to max(40, 2 × limit) °C with the limit ticked.',
      'Hint (a hint, not a rule): bare paintable cells touching copper whose |J| is in the top 10 % get a pale dot, because adding conductance where |J| is high lowers R the most (dR/dσ ∝ −|J|²).',
      'Idle copper: painted cells with |J| under 5 % of the 95th-percentile |J| of the connected copper, plus floating cells. Idle share = idle cells / painted cells.',
      `Thermal: 2D fin over the whole board, ∇·(G∇T) − h T + q = 0, T = rise over ambient (°C). G = 0.3 W/mK × board thickness, + 385 W/mK × 35 µm on any F.Cu copper (painted or other nets), + two more 35 µm planes if the inner-plane box is ticked; face values are harmonic means. h = 20 W/m²K (10 per side, still air), no radiation, board edges adiabatic. q = this net's I²R loss only (each face's (Δφ)²/R<sub>s</sub>, half to each cell); parts' own dissipation is left out.`,
      'The F.Cu GND pour is not an obstacle and not a heat spreader here: it would be re-poured round your shape. Other nets\' F.Cu pads, tracks and vias plus 0.2 mm clearance (+ half a cell) are unpaintable, drawn as a faint flat red tint that flashes brighter under the brush where it refuses paint. Vias of this net are copper but carry no current to other layers.',
      'Default current is the kit\'s name-based guess (VIN and motor supply 3 A, motor outputs 2 A), not a measured load. Field and temperature scale with I and I², so the slider rescales the settled solve without re-solving. At load every candidate net (power or ≥ 1 A, F.Cu copper joining source to a load) is solved at its guess and the page opens on the highest peak rise (ties: longest source-to-load span); if that is under 10 °C the slider starts where its peak rise is near 25 °C, rounded to 0.5 A, and says so under the slider.',
      `Self-check at load: strip 1 mm × 20 mm, 1 A end to end. Hand: R<sub>s</sub> × 20 squares = <b>${(SC.expected * 1e3).toFixed(2)} mΩ</b>. Solver: <b>${(SC.actual * 1e3).toFixed(2)} mΩ</b> (${scErr >= 0 ? '+' : ''}${scErr.toFixed(1)} %, ${SC.its} CG iterations; loss Σ cells ${(SC.loss * 1e3).toFixed(2)} mW vs I²R ${(SC.expected * 1e3).toFixed(2)} mW).`,
      `Self-check 2, coverage raster: track 0.25 mm × 10 mm, centerline off the cell grid, 1 A. Hand: R<sub>s</sub> × 40 squares = <b>${(SC2.expected * 1e3).toFixed(2)} mΩ</b>. Solver: <b>${(SC2.actual * 1e3).toFixed(2)} mΩ</b> (${sc2Err >= 0 ? '+' : ''}${sc2Err.toFixed(1)} %, ${SC2.its} CG iterations).`,
      'Cross-reference only: IPC-2221 external rise for that 1 mm strip at <span id="ipcI">3.0</span> A, ΔT = (I / (0.048 · A<sup>0.725</sup>))<sup>1/0.44</sup> with A = 54.3 mil², is <b><span id="ipc">–</span> °C</b>. IPC includes the whole board\'s real cooling; the fin model here does not, so they differ.',
    ],
    tiles: [
      { id: 'drop', label: 'Drop', unit: 'mV', digits: 1 },
      { id: 'res', label: 'Resistance', unit: 'mΩ', digits: 2 },
      { id: 'loss', label: 'Loss', unit: 'mW', digits: 1 },
      { id: 'jpk', label: 'Peak J p99', unit: 'A/mm²', digits: 0 },
      { id: 'rise', label: 'Peak rise', unit: '°C', digits: 1 },
      { id: 'area', label: 'Copper area', unit: 'mm²', digits: 1 },
      { id: 'idle', label: 'Idle copper', unit: '%', digits: 0 },
      { id: 'state', label: 'Solver' },
      { id: 'score', label: 'Blind test, area Δ' },
    ],
    controls,
    hint: 'drag: paint · Shift-drag or E: erase · [ ]: brush size · Alt-click pad: make source · F: field · right-drag: pan · wheel: zoom',
    onBoard(page) {
      const s = page.state; s.brush = +document.getElementById('br').value; s.field = true; s.view = 'J'; s.erase = false; s.blind = 0; s.hint = document.getElementById('hint').checked;
      setField(page, true); setView(page, 'J'); setMode(page, false);
      page.tip(null); setupBoard(page);
    },
    frame(page) {
      const s = page.state; if (!s.g) return;
      solve(page); showTiles(page);
    },
    draw,
    drag: {
      down(page, pt, ev) {
        const s = page.state; if (!s.g) return false; page.tip(null);
        if (ev.altKey) { // Alt-click a pad of this net: make it the source
          const pi = LAB.hit.pad(page.board, pt.x, pt.y, { side: 'F' });
          if (pi >= 0 && pi !== s.srcPad && s.loadPads.includes(pi)) setSource(page, pi);
          s.noPaint = true; return true;
        }
        s.noPaint = false; s.last = null; s.strokeErase = s.erase || ev.shiftKey; strokeTo(page, pt, s.strokeErase); s.paintRev = (s.paintRev || 0) + 1; return true;
      },
      move(page, pt) { const s = page.state; if (s.noPaint) return; strokeTo(page, pt, s.strokeErase); s.paintRev++; },
      up(page) { page.state.last = null; },
    },
    hover(page, pt) {
      const s = page.state; if (!s.g) return;
      const i = s.g.at(pt.x, pt.y), b = page.board; let html = '';
      const pi = LAB.hit.pad(b, pt.x, pt.y, { side: 'F' });
      if (pi >= 0) { const p = b.pads[pi]; html += `${p.ref}.${p.num} · ${b.nets[p.net].name || 'no net'}${pi === s.srcPad ? ' · source' : s.loadPads.includes(pi) ? ' · load' + (s.share && s.share[pi] && !s.share[pi].joined ? ' · not joined on this layer' : '') : ''}<br>`; }
      if (i >= 0 && s.field && s.blind !== 1 && s.metrics && !s.metrics.open) {
        const J = s.K[i] * s.I / (CH.T_CU * 1e3), T = s.therm.cg.x[i] * s.I * s.I;
        html += (s.paint[i] ? `J ${J.toFixed(1)} A/mm² · K ${(s.K[i] * s.I).toFixed(2)} A/mm<br>` : '') + `rise ${T.toFixed(2)} °C${T > T_MODEL ? ' (model limit passed)' : ''}`;
      } else if (i >= 0 && s.obst[i] && !s.paint[i]) html += 'keep-out: other net + clearance';
      page.tip(html || null, pt.px, pt.py);
    },
  });

  // ---------- wire controls ----------
  const $ = id => document.getElementById(id);
  const st = document.createElement('style');
  st.textContent = `.ch-row{display:flex;gap:6px;flex-wrap:wrap}.ch-row .ax-btn{flex:1;padding:5px 6px;font-size:12px}
    .ax-btn.on{border-color:var(--ax-ink);color:var(--ax-ink)}
    .ch-note{font-size:11px!important;color:var(--ax-muted)}
    .ch-num{width:46px;background:var(--ax-panel);color:var(--ax-ink);border:1px solid var(--ax-border);font-family:var(--ax-font-mono);font-size:11px}
    .ch-stat{font-family:var(--ax-font-mono);font-size:10px;line-height:12px;height:12px;text-transform:uppercase;letter-spacing:.04em;margin-top:2px;overflow:hidden;white-space:nowrap}
    .lab-tiles{flex-wrap:nowrap!important;overflow:hidden}
    .lab-tiles .ax-tile{flex:1 1 0!important;min-width:0!important;width:0;white-space:nowrap;overflow:hidden}
    .lab-tiles .ax-value,.lab-tiles .ax-label{white-space:nowrap;overflow:hidden}
    #net{background:var(--ax-panel);color:var(--ax-ink);border:1px solid var(--ax-border);font-family:var(--ax-font-mono);font-size:11px}
    .ch-score{width:100%;border-collapse:collapse;font-family:var(--ax-font-mono);font-size:11px}
    .ch-score td,.ch-score th{padding:2px 4px;text-align:right;border-bottom:1px solid var(--ax-rule)}
    .ch-score td:first-child{text-align:left;color:var(--ax-muted)}.ch-score .live{color:var(--ax-accent)}`;
  document.head.appendChild(st);
  // every tile gets a fixed-height sub-line now, so tile height never changes with its words
  document.querySelectorAll('.lab-tiles .ax-tile').forEach(t => { if (!t.querySelector('.ch-stat')) { const e = document.createElement('div'); e.className = 'ch-stat'; t.appendChild(e); } });
  // controls first in the side panel, so they are on screen without scrolling
  $('net').addEventListener('change', e => { page.state.openedBy = 'picked'; setNet(page, +e.target.value); });
  $('cur').addEventListener('input', e => {
    setCurrent(page, +e.target.value);
    $('curnote').textContent = `Set by hand. Name-based guess for ${page.board.nets[page.state.net].name} was ${page.state.amps} A.`;
  });
  const setBrush = v => { page.state.brush = Math.max(0.4, Math.min(6, v)); $('br').value = page.state.brush; $('brv').textContent = page.state.brush.toFixed(1) + ' mm'; };
  $('br').addEventListener('input', e => setBrush(+e.target.value));
  $('mode').addEventListener('click', () => setMode(page, !page.state.erase));
  $('field').addEventListener('click', () => { if (page.state.blind !== 1) setField(page, !page.state.field); });
  for (const k of ['J', 'T', 'idle']) $('v-' + k).addEventListener('click', () => { setView(page, k); if (page.state.blind !== 1) setField(page, true); });
  $('blind').addEventListener('click', () => blindClick(page));
  $('clear').addEventListener('click', () => { const s = page.state; for (let i = 0; i < s.g.N; i++) { s.paint[i] = s.lockPad[i]; s.fac[i] = s.lockPad[i]; } s.dirty = true; s.paintRev = (s.paintRev || 0) + 1; });
  $('hint').addEventListener('change', e => { page.state.hint = e.target.checked; });
  $('planes').addEventListener('change', () => { page.state.dirty = true; });
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === '[') setBrush(page.state.brush - 0.2);
    else if (e.key === ']') setBrush(page.state.brush + 0.2);
    else if (e.key === 'e' || e.key === 'E') setMode(page, !page.state.erase);
    else if (e.key === 'f' || e.key === 'F') { if (page.state.blind !== 1) setField(page, !page.state.field); }
  });
  window.CH13 = { solve: () => solve(page), page };
  setBrush(+$('br').value); setCurrent(page, page.state.I || 3);
})();
