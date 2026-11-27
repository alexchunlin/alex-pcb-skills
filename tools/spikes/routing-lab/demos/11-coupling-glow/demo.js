// 11 coupling-glow: crosstalk glows in the gaps; the quiet field shows where a trace would pick up least noise.
(function () {
  'use strict';
  const C = window.C11, G = LAB.geom;
  const BLUE = [47, 98, 232], PALE = [228, 235, 255], BG = [20, 21, 22];
  const MUTED = '#5d6269', INK = '#e4e1d8';
  // parameters that survive board reloads
  const P = { tr: 1.0, vs: 3.3, budget: 100, fieldOn: true };
  const A = () => P.vs * 1000 / 4;                 // mV
  const Lsat = () => P.tr * C.V_PROP / 2;          // mm
  const SC = C.selfCheck(0.2104);

  // ---------- net weights from the kit's name heuristic ----------
  const kindOf = (b, n) => (b.nets[n] && b.nets[n].intent && b.nets[n].intent.kind) || 'nc';
  const wtFn = b => n => { if (!n) return 0; const it = b.nets[n].intent || {}; const k = it.kind;
    if (k === 'ground' || k === 'power' || k === 'nc') return 0; return it.aggressor ? 1 : 0.3; };
  const vicFn = b => n => n > 0 && ['signal', 'diff_pair', 'clock'].includes(kindOf(b, n));
  const pkey = s => s.replace(/D[PN]/, 'D*').replace(/_[PN]$/, '_*');
  const skipFn = b => (v, a) => kindOf(b, v) === 'diff_pair' && kindOf(b, a) === 'diff_pair' && pkey(b.nets[v].name) === pkey(b.nets[a].name);

  /** height to nearest plane (a copper layer carrying a ground/power zone) from the stackup */
  function planeH(b, layer) {
    const su = b.stackup || [], i = su.findIndex(s => s.name === layer);
    let best = null;
    for (const d of [-1, 1]) {
      const diel = su[i + d], cu = su[i + 2 * d];
      if (i < 0 || !diel || !cu || cu.type !== 'copper') continue;
      const plane = b.zones.some(z => z.layer === cu.name && ['ground', 'power'].includes(kindOf(b, z.net)));
      if (plane && (!best || diel.thickness < best.h)) best = { h: diel.thickness, src: `${layer} → ${cu.name} ${diel.type}, er ${diel.er || '?'}` };
    }
    return best || { h: 0.2, src: 'assumed 0.2 mm (no plane found in stackup)' };
  }

  // ---------- glow sprite ----------
  const sprite = document.createElement('canvas'); sprite.width = sprite.height = 64;
  { const g = sprite.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(215,226,255,1)'); gr.addColorStop(0.3, 'rgba(90,130,245,0.75)'); gr.addColorStop(1, 'rgba(47,98,232,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64); }
  const MAG = '#d9539a', CRIT = '#ff5a4a';
  const spriteM = document.createElement('canvas'); spriteM.width = spriteM.height = 64;
  { const g = spriteM.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,214,236,1)'); gr.addColorStop(0.3, 'rgba(217,83,154,0.85)'); gr.addColorStop(1, 'rgba(217,83,154,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64); }

  function ramp(t) {
    if (t < 0.6) { const u = t / 0.6; return BG.map((c, i) => c + (BLUE[i] - c) * u); }
    const u = (t - 0.6) / 0.4; return BLUE.map((c, i) => c + (PALE[i] - c) * u);
  }
  const rgb = a => `rgb(${a.map(Math.round).join(',')})`;

  // ---------- model ----------
  function recompute(page) {
    const st = page.state, b = page.board;
    st.segs = b.tracks.filter(t => t.layer === st.layer);
    st.res = C.couple(st.segs, b.bbox, st.h, st.wt, st.vic, st.skip);
    const noise = new Map(), inflict = new Map(), from = new Map();
    for (const p of st.res.pairs.values()) {
      const V = C.pairV(p, st.wt(p.a), A(), Lsat());
      noise.set(p.v, (noise.get(p.v) || 0) + V);
      inflict.set(p.a, Math.max(inflict.get(p.a) || 0, V));
      if (!from.has(p.v)) from.set(p.v, []); from.get(p.v).push([p.a, V]);
    }
    st.noise = noise; st.inflict = inflict; st.from = from;
    const len = new Map(); for (const t of b.tracks) len.set(t.net, (len.get(t.net) || 0) + Math.hypot(t.x2 - t.x1, t.y2 - t.y1));
    st.len = len; st.dirty = false; st.uiDirty = true;
  }
  const metric = (st, n) => Math.max(st.noise.get(n) || 0, st.inflict.get(n) || 0);

  function computeField(page) {
    const st = page.state, b = page.board; st.fieldDirty = false;
    if (!st.victim) { st.field = null; return; }
    const area = (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1]); const cell = Math.max(0.25, Math.sqrt(area / 60000));
    st.cell = cell;
    const f = C.field(st.segs, b.bbox, st.h, st.wt, st.victim, st.skip, cell);
    const cv = st.fcanvas || (st.fcanvas = document.createElement('canvas'));
    cv.width = f.nx; cv.height = f.ny;
    const g = cv.getContext('2d'), img = g.createImageData(f.nx, f.ny);
    for (let i = 0; i < f.data.length; i++) {
      const t = Math.min(1, Math.sqrt(f.data[i])), c = ramp(t);
      img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2]; img.data[i * 4 + 3] = Math.min(200, t * 0.9 * 255);
    }
    g.putImageData(img, 0, 0);
    st.field = f; st.fieldNet = st.victim;
    const el = document.getElementById('c11-cell'); if (el) el.textContent = cell.toFixed(2);
  }
  function fieldAt(st, x, y) {
    const f = st.field; if (!f) return null;
    const i = Math.floor((x - f.x0) / f.cell), j = Math.floor((y - f.y0) / f.cell);
    if (i < 0 || j < 0 || i >= f.nx || j >= f.ny) return null; return f.data[j * f.nx + i] * A() / Lsat();
  }

  function setVictim(page, n) {
    const st = page.state; if (!n || n === st.victim) return;
    st.victim = n; st.fieldDirty = true; st.uiDirty = true;
  }

  function rebuild(page) { const st = page.state; st.g = C.buildGraph(page.board, st.layer); st.dirty = true; st.sp = null; }

  function setupLayer(page, layer) {
    const st = page.state, b = page.board;
    st.rule = (b.rules && b.rules.clearance) || 0.2;
    st.layer = layer; const ph = planeH(b, layer); st.h = ph.h; st.hSrc = ph.src;
    document.getElementById('c11-h').textContent = `${st.h.toFixed(4)} mm (${ph.src})`;
    rebuild(page); recompute(page);
    const lt = st.orig.filter(t => t.layer === layer);
    st.origPairs = C.couple(lt, b.bbox, st.h, st.wt, st.vic, st.skip).pairs;
    st.origLen = new Map(); for (const t of st.orig) st.origLen.set(t.net, (st.origLen.get(t.net) || 0) + segLen(t));
    chooseSeed(page);
  }

  /** fit the view to the seed net's bbox + 4 mm, leaving room for the legend at the bottom */
  function fitSeed(page) {
    const st = page.state, ts = page.board.tracks.filter(t => t.layer === st.layer && t.net === st.focus);
    if (!ts.length) return;
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of ts) { bb[0] = Math.min(bb[0], t.x1, t.x2); bb[1] = Math.min(bb[1], t.y1, t.y2); bb[2] = Math.max(bb[2], t.x1, t.x2); bb[3] = Math.max(bb[3], t.y1, t.y2); }
    const m = [bb[0] - 4, bb[1] - 4, bb[2] + 4, bb[3] + 4], v = page.view; v.resize();
    v.fit(m, 0);
    for (let i = 0; i < 3; i++) { const e = 150 / v.scale; v.fit([m[0], m[1], m[2], m[3] + e], 0); }
    st.seedBox = bb;
  }

  /** noise on net n alone, at fixed defaults (1 ns, 3.3 V) so the seed does not depend on the sliders */
  function netNoise(page, n, A0, L0) {
    const st = page.state, r = C.couple(st.segs, page.board.bbox, st.h, st.wt, x => x === n, st.skip);
    let v = 0; for (const p of r.pairs.values()) v += C.pairV(p, st.wt(p.a), A0, L0); return v;
  }
  /**
   * Seed: try every (net, segment with both ends free) moved ±1.5 mm perpendicular; keep the largest noise drop
   * that stays at or above the clearance rule. Falls back to the noisiest net with a free vertex.
   */
  function chooseSeed(page) {
    const st = page.state, b = page.board, A0 = 3300 / 4, L0 = 1 * C.V_PROP / 2, g = st.g;
    st.segs = b.tracks.filter(t => t.layer === st.layer);
    const base = new Map(); let best = null; C.seedTrials = [];
    for (const sg of g.segs) {
      const n = sg.t.net, va = g.verts[sg.a], vb = g.verts[sg.b];
      if (!st.vic(n) || va.pinned || vb.pinned || segLen(sg.t) < 0.8) continue;
      if (!base.has(n)) base.set(n, netNoise(page, n, A0, L0));
      const b0 = base.get(n); if (b0 < 1) continue;
      const L = segLen(sg.t), nx = -(sg.t.y2 - sg.t.y1) / L, ny = (sg.t.x2 - sg.t.x1) / L;
      for (const step of [1.5, -1.5, 1, -1]) {
        const dx = nx * step, dy = ny * step;
        for (const vi of [sg.a, sg.b]) { g.verts[vi].x += dx; g.verts[vi].y += dy; C.syncVert(g, vi); }
        const v1 = netNoise(page, n, A0, L0), gap = C.minGap(b, st.layer, n, st.rule).min;
        for (const vi of [sg.a, sg.b]) { g.verts[vi].x -= dx; g.verts[vi].y -= dy; C.syncVert(g, vi); }
        C.seedTrials.push([b.nets[n].name, step, +(b0 - v1).toFixed(1), +gap.toFixed(3)]);
        if (gap >= st.rule - 0.005 && (!best || b0 - v1 > best.drop)) best = { n, sg, dx, dy, drop: b0 - v1, b0, v1 };
      }
    }
    let seed = 0; C.seed = null; st.arrow = null; st.noSeed = false;
    if (best && best.drop > 0.5) {
      seed = best.n; const t = best.sg.t, mx = (t.x1 + t.x2) / 2, my = (t.y1 + t.y2) / 2;
      C.seed = { x: +mx.toFixed(3), y: +my.toFixed(3), x2: +(mx + best.dx).toFixed(3), y2: +(my + best.dy).toFixed(3), net: b.nets[seed].name, from: +best.b0.toFixed(1), to: +best.v1.toFixed(1) };
      st.arrow = { x: mx, y: my, dx: best.dx, dy: best.dy, drop: best.drop };
    } else {
      const free = new Set(); g.verts.forEach(v => { if (!v.pinned) free.add(v.net); });
      const cand = [...st.noise.entries()].filter(([n]) => free.has(n)).sort((a, c) => c[1] - a[1]);
      seed = cand.length ? cand[0][0] : 0; st.noSeed = true;
    }
    st.focus = seed; st.victim = 0; setVictim(page, seed); st.dirty = true;
  }
  const segLen = t => Math.hypot(t.x2 - t.x1, t.y2 - t.y1);

  // ---------- spread ----------
  function spreadCtx(page) {
    const st = page.state, b = page.board;
    return { board: b, layer: st.layer, g: st.g, h: st.h, rule: st.rule, wt: st.wt,
      movable: n => n > 0 && !['ground', 'power', 'nc'].includes(kindOf(b, n)) };
  }
  function spreadFrame(page) {
    const st = page.state; st.sp = st.sp || {}; st.spreadN = st.spreadN || 0;
    const r = C.spreadStep(spreadCtx(page), st.sp);
    st.dirty = true; st.touched = true; st.wasSpreading = true; st.spreadLast = r;
    return r;
  }
  /** scripted: run up to n spread frames, return the numbers (rest = first frame with max step < 0.001 mm) */
  C.spreadRun = function (n) {
    const page = window.LAB_PAGE, st = page.state;
    const tot = () => { let s = 0; for (const v of st.noise.values()) s += v; return s; };
    const len = () => page.board.tracks.reduce((a, t) => a + Math.hypot(t.x2 - t.x1, t.y2 - t.y1), 0);
    recompute(page); const t0 = tot(), l0 = len(), w0 = Math.max(...st.noise.values()); let rest = -1, f = 0, rej = 0;
    const tStart = performance.now();
    for (f = 1; f <= n; f++) { const r = spreadFrame(page); rej += r.rejected; if (r.maxStep < 0.001) { rest = f; break; } }
    const ms = (performance.now() - tStart) / Math.min(f, n);
    recompute(page); st.fieldDirty = true;
    const nets = [...new Set(page.board.tracks.filter(t => t.layer === st.layer).map(t => t.net))].filter(x => spreadCtx(page).movable(x));
    let gmin = Infinity; for (const x of nets) gmin = Math.min(gmin, C.minGap(page.board, st.layer, x, st.rule).min);
    return { boardTotalBefore: +t0.toFixed(1), boardTotalAfter: +tot().toFixed(1), pct: +((tot() - t0) / t0 * 100).toFixed(1),
      worstBefore: +w0.toFixed(1), worstAfter: +Math.max(...st.noise.values()).toFixed(1),
      lenBefore: +l0.toFixed(1), lenAfter: +len().toFixed(1), lenPct: +((len() - l0) / l0 * 100).toFixed(2),
      minGap: +gmin.toFixed(3), framesRun: Math.min(f, n), restAt: rest, rejectedSteps: rej, msPerFrame: +ms.toFixed(1) };
  };

  /** '' if the route is scoreable, else the reason: clearance under the rule or length > 150 % of the board's */
  function invalid(page, n) {
    const st = page.state; if (!n) return '';
    const g = C.minGap(page.board, st.layer, n, st.rule).min; if (isFinite(g) && g < st.rule - 0.005) return 'clearance';
    const L = st.len.get(n) || 0, L0 = st.origLen.get(n) || 0;
    if (L0 > 0 && L > 1.5 * L0) return `length +${((L / L0 - 1) * 100).toFixed(0)} %`;
    return '';
  }
  /** scorecard metric on the board's own routing (same t_r and swing) */
  function origMetric(page, n) {
    const st = page.state; let no = 0, inf = 0;
    for (const p of st.origPairs.values()) { const V = C.pairV(p, st.wt(p.a), A(), Lsat()); if (p.v === n) no += V; if (p.a === n) inf = Math.max(inf, V); }
    return Math.max(no, inf);
  }

  // ---------- UI ----------
  function tileLabel(id, text) { const el = document.getElementById('tile-' + id); if (el) el.closest('.ax-tile').querySelector('.ax-label').textContent = text; }
  /** variable text goes on a fixed-height sub-line so the tile row never re-wraps */
  function tileSub(id, text) {
    const el = document.getElementById('tile-' + id); if (!el) return;
    const tile = el.closest('.ax-tile'); let sub = tile.querySelector('.c11-sub');
    if (!sub) { sub = document.createElement('div'); sub.className = 'c11-sub'; tile.appendChild(sub); }
    sub.textContent = text || '\u00a0'; sub.title = text || '';
  }
  const nm = (b, n) => (b.nets[n] && b.nets[n].name) || '–';
  const f1 = v => v.toFixed(1);

  function updateUI(page) {
    const st = page.state, b = page.board; st.uiDirty = false; st.lastUI = performance.now();
    const hid = st.blind;
    const v = st.victim;
    page.set('vname', v ? nm(b, v) : '–');
    tileSub('vname', v && b.nets[v].intent ? b.nets[v].intent.kind + ' (by name)' : ''); tileSub('vnoise', hid ? '' : 'near-end, Σ aggr.'); tileSub('total', 'USB + crystal');
    page.set('vnoise', hid ? 'hidden' : (st.noise.get(v) || 0));
    page.set('vlen', st.len.get(v) || 0);
    const pctS = (a, c) => { if (!(c > 0)) return '–'; const x = (a - c) / c * 100; return (x >= 0.05 ? '+' : x <= -0.05 ? '−' : '±') + Math.abs(x).toFixed(Math.abs(x) < 10 ? 1 : 0); };
    const ol = st.origLen.get(v) || 0; tileSub('vlen', `${pctS(st.len.get(v) || 0, ol)} % vs board`);
    let on0 = 0; for (const p of st.origPairs.values()) if (p.v === v) on0 += C.pairV(p, st.wt(p.a), A(), Lsat());
    const inv = invalid(page, v);
    page.set('vsorig', hid ? 'hidden' : pctS(st.noise.get(v) || 0, on0));
    tileSub('vsorig', hid ? '' : inv ? 'invalid: ' + inv : `tᵣ ${P.tr.toFixed(1)} ns · was ${on0.toFixed(0)}`);
    { const el = document.getElementById('tile-vsorig'); el.closest('.ax-value').style.opacity = inv && !hid ? '0.35' : '';
      el.closest('.ax-tile').querySelector('.c11-sub').style.color = inv && !hid ? 'var(--ax-critical)' : ''; }
    const gp = C.minGap(b, st.layer, v, st.rule); st.gapBad = gp.bad;
    page.set('gap', isFinite(gp.min) ? gp.min : '–');
    const gel = document.getElementById('tile-gap'), viol = isFinite(gp.min) && gp.min < st.rule - 0.005;
    gel.style.color = viol ? 'var(--ax-critical)' : '';
    tileSub('gap', viol ? `violation < ${st.rule} mm` : `rule ${st.rule} mm`);
    gel.closest('.ax-tile').querySelector('.c11-sub').style.color = viol ? 'var(--ax-critical)' : '';
    let wn = 0, wv = 0, tot = 0;
    for (const [n, x] of st.noise) { if (x > wv) { wv = x; wn = n; } if (b.nets[n].intent && b.nets[n].intent.sensitive) tot += x; }
    page.set('worst', hid ? 'hidden' : wv); tileSub('worst', hid ? '' : nm(b, wn));
    page.set('total', hid ? 'hidden' : tot);
    let bt = 0, bo = 0; for (const x of st.noise.values()) bt += x;
    for (const p of st.origPairs.values()) bo += C.pairV(p, st.wt(p.a), A(), Lsat());
    let L1 = 0, L0 = 0; for (const t of b.tracks) L1 += segLen(t); for (const t of st.orig) L0 += segLen(t);
    page.set('btot', hid ? 'hidden' : pctS(bt, bo));
    tileSub('btot', `length ${pctS(L1, L0)} %`);
    // scorecard
    let sc = document.getElementById('c11-score');
    if (!sc) { const val = document.getElementById('tile-score').closest('.ax-value'); val.innerHTML = '<div class="c11-score" id="c11-score"></div>'; sc = document.getElementById('c11-score'); }
    const n = st.blindRes ? st.blindRes.net : st.focus;
    const liveM = metric(st, n), liveL = st.len.get(n) || 0;
    const B = st.blindRes;
    const pct = (a, c) => (c > 0 ? ((a - c) / c * 100 >= 0 ? '+' : '') + ((a - c) / c * 100).toFixed(0) + ' %' : '–');
    const liveInv = invalid(page, n), bInv = B && B.inv, oM = origMetric(page, n), oL = st.origLen.get(n) || 0;
    const bad = '<span class="v" style="color:var(--ax-critical)">invalid</span>';
    sc.innerHTML = `<span class="h">${nm(b, n)}</span><span class="h">Board</span><span class="h">Blind</span><span class="h">Field</span>
      <span class="h">worst</span><span class="v">${hid ? 'hidden' : f1(oM) + ' mV'}</span>${bInv ? bad : `<span class="v">${B ? f1(B.M) + ' mV' : '–'}</span>`}${liveInv && !hid ? bad : `<span class="v">${hid ? 'hidden' : f1(liveM) + ' mV'}</span>`}
      <span class="h">length</span><span class="v">${f1(oL)} mm</span><span class="v">${B ? f1(B.L) + ' mm' : '–'}</span><span class="v">${f1(liveL)} mm</span>
      <span class="h">Δ blind</span><span class="v"></span><span class="v"></span><span class="v">${B && !hid && !bInv && !liveInv ? pct(liveM, B.M) + ' · ' + pct(liveL, B.L) : '–'}</span>`;
    // victim list
    const vl = document.getElementById('c11-vl');
    if (hid) { vl.innerHTML = '<span class="h">victim list hidden during blind test</span>'; return; }
    const top = [...st.noise.entries()].sort((a, c) => c[1] - a[1]).slice(0, 5);
    const scale = Math.max(P.budget * 1.25, top.length ? top[0][1] : 0);
    vl.innerHTML = top.map(([n2, x]) => `<div class="row"><span>${nm(b, n2)}</span><span class="bar"><i style="width:${(x / scale * 100).toFixed(1)}%"></i><b style="left:${(P.budget / scale * 100).toFixed(1)}%"></b></span><span class="val">${f1(x)} mV</span></div>`).join('')
      + `<div class="row"><span style="color:var(--ax-muted)">budget line</span><span></span><span style="text-align:right">${P.budget} mV</span></div>`;
  }

  function setField(page, on) {
    const st = page.state; if (st.blind && on) return;
    P.fieldOn = on; const bt = document.getElementById('c11-field'); bt.textContent = 'Field: ' + (on ? 'on' : 'off');
    if (on) st.fieldDirty = true;
  }

  function restoreTracks(page) {
    const st = page.state; page.board.tracks = st.orig.map(t => Object.assign({}, t)); rebuild(page); recompute(page);
  }

  function blindButton(page) {
    const st = page.state, bt = document.getElementById('c11-blind');
    if (!st.blind) {
      restoreTracks(page); st.ghost = null; st.blindRes = null; st.edited = new Set();
      st.blind = true; setField(page, false); document.getElementById('c11-field').disabled = true;
      bt.textContent = 'Reveal';
    } else {
      const n = st.focus;
      st.blindRes = { net: n, M: metric(st, n), L: st.len.get(n) || 0, inv: invalid(page, n) };
      st.ghost = page.board.tracks.filter(t => st.edited.has(t.net) || t.net === n).map(t => Object.assign({}, t));
      st.blind = false; document.getElementById('c11-field').disabled = false; setField(page, true);
      bt.textContent = 'Blind test';
    }
    st.uiDirty = true;
  }

  // ---------- drawing ----------
  function drawLegend(page, ctx, view) {
    const st = page.state; view.screen(ctx);
    const w = 350, hh = 92, x = 10, y = view.h - 24 - hh;
    ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(x, y, w, hh);
    ctx.strokeStyle = '#2a2c2f'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w, hh);
    ctx.font = "10px 'Roboto Mono', monospace"; ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.fillStyle = INK;
    const vn = nm(page.board, st.fieldNet);
    ctx.fillText(`Quiet field for ${vn}: mV per mm if routed here`, x + 8, y + 6);
    ctx.fillStyle = '#8a877e'; ctx.fillText(`√ color scale · ${(st.cell || 0.25).toFixed(2)} mm/cell`, x + 8, y + 19);
    const bx = x + 8, by = y + 33, bw = w - 16;
    for (let i = 0; i < bw; i++) { ctx.fillStyle = rgb(ramp(i / (bw - 1))); ctx.fillRect(bx + i, by, 1, 10); }
    const F = A() / Lsat();
    ctx.fillStyle = INK;
    [0, 0.25, 0.5, 1].forEach(t => { const px = bx + t * (bw - 1); ctx.fillRect(px, by + 10, 1, 3);
      ctx.textAlign = t === 0 ? 'left' : t === 1 ? 'right' : 'center'; ctx.fillText((t * t * F).toFixed(t ? 2 : 0), px, by + 14); });
    ctx.textAlign = 'left';
    const gy = by + 30; const gr = ctx.createRadialGradient(bx + 7, gy + 5, 0, bx + 7, gy + 5, 7);
    gr.addColorStop(0, 'rgb(255,214,236)'); gr.addColorStop(0.4, MAG); gr.addColorStop(1, 'rgba(217,83,154,0)');
    ctx.fillStyle = gr; ctx.fillRect(bx, gy - 2, 14, 14);
    ctx.fillStyle = INK; ctx.fillText(`coupling into ${vn}, k per gap (k = 0.2 at D = 2h)`, bx + 20, gy);
    ctx.fillStyle = '#8a877e'; ctx.fillText('aggressor nets ×1, other signals ×0.3 (name heuristic)', bx, gy + 15);
  }

  function draw(page, ctx, view) {
    const st = page.state, b = page.board, on = P.fieldOn && !st.blind;
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    LAB.draw.zones(ctx, view, b, { layers: [st.layer], alpha: 0.05 });
    if (on && st.field && st.fcanvas) {
      ctx.imageSmoothingEnabled = true; const f = st.field;
      ctx.drawImage(st.fcanvas, f.x0, f.y0, f.nx * f.cell, f.ny * f.cell);
    }
    const other = b.layers.filter(l => l !== st.layer);
    LAB.draw.tracks(ctx, view, b, { layers: other, alpha: 0.12, color: () => '#8a877e' });
    if (on) { // victim halos scaled by total mV
      ctx.lineCap = 'round'; ctx.strokeStyle = 'rgb(47,98,232)';
      for (const t of st.segs) { const x = st.noise.get(t.net) || 0; if (x < 0.2 * P.budget) continue;
        ctx.globalAlpha = Math.min(0.55, 0.55 * x / P.budget); ctx.lineWidth = t.w + 0.15 + Math.min(0.6, 0.6 * x / P.budget);
        ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); }
      ctx.globalAlpha = 1;
    }
    LAB.draw.tracks(ctx, view, b, { layers: [st.layer], alpha: 0.95,
      color: t => t.net === st.victim ? INK : on ? MUTED : LAB.netColor(b, t.net) });
    LAB.draw.vias(ctx, view, b, on ? { color: () => '#4a4f56' } : {});
    LAB.draw.pads(ctx, view, b, { side: st.layer[0], color: on ? (p => p.net === st.victim ? '#9a978e' : '#3e4248') : undefined });
    LAB.draw.footprints(ctx, view, b, { labels: false });
    if (on && st.res) { // glow in the gaps, additive
      ctx.globalCompositeOperation = 'lighter';
      const gl = st.res.glow;
      for (let i = 0; i < gl.length; i += 6) {
        const kw = gl[i + 3], mine = gl[i + 4] === st.victim || gl[i + 5] === st.victim;
        if (kw < (mine ? 0.01 : 0.03)) continue;
        const s = Math.max(0.3, Math.min(1.6, gl[i + 2] * 1.3));
        if (mine) { ctx.globalAlpha = Math.min(1, kw / 0.1) * 0.45; ctx.drawImage(spriteM, gl[i] - s / 2, gl[i + 1] - s / 2, s, s); }
        else { ctx.globalAlpha = Math.min(1, kw / 0.15) * 0.05; ctx.drawImage(sprite, gl[i] - s / 2, gl[i + 1] - s / 2, s, s); }
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    if (st.ghost) {
      ctx.setLineDash([view.px(5), view.px(4)]); ctx.strokeStyle = INK; ctx.lineWidth = view.px(1.3); ctx.globalAlpha = 0.8;
      for (const t of st.ghost) if (t.layer === st.layer) { ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (st.gapBad && st.gapBad.size) { ctx.strokeStyle = CRIT; ctx.lineCap = 'round';
      for (const t of st.gapBad) { if (t.net !== st.victim) continue; ctx.lineWidth = t.w; ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); } }
    if (st.arrow && !st.touched && st.victim === st.focus) { // first-drag hint: which way lowers the noise
      const a = st.arrow, [sx, sy] = view.toScreen(a.x, a.y), L = Math.hypot(a.dx, a.dy), ux = a.dx / L, uy = a.dy / L;
      view.screen(ctx); const len = Math.max(28, 1.5 * view.scale), ex = sx + ux * len, ey = sy + uy * len;
      ctx.strokeStyle = INK; ctx.fillStyle = INK; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(ex + ux * 7, ey + uy * 7); ctx.lineTo(ex - uy * 5, ey + ux * 5); ctx.lineTo(ex + uy * 5, ey - ux * 5); ctx.fill();
      ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = ux < -0.3 ? 'right' : ux > 0.3 ? 'left' : 'center'; ctx.textBaseline = uy < -0.3 ? 'bottom' : uy > 0.3 ? 'top' : 'middle';
      ctx.fillText(`drag ${(Math.hypot(a.dx, a.dy)).toFixed(1)} mm: −${a.drop.toFixed(0)} mV`, ex + ux * 12, ey + uy * 12);
      view.board(ctx);
    }
    if (st.noSeed && !st.touched && st.seedBox && st.victim === st.focus) {
      view.screen(ctx); const [sx, sy] = view.toScreen(st.seedBox[0], st.seedBox[1]);
      const msg = 'no free segment improves by a short drag on this board; hover a net and drag any vertex';
      ctx.font = "11px 'Roboto Mono', monospace"; const w = ctx.measureText(msg).width;
      const x = Math.max(8, Math.min(view.w - w - 16, sx)), y = Math.max(8, sy - 28);
      ctx.fillStyle = 'rgba(20,21,22,0.92)'; ctx.fillRect(x, y, w + 12, 20);
      ctx.fillStyle = INK; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(msg, x + 6, y + 10);
      view.board(ctx);
    }
    // vertices of the victim net
    const r = view.px(3.2);
    for (const v of st.g.verts) {
      if (v.net !== st.victim) continue;
      ctx.fillStyle = v.pinned ? '#8a877e' : INK; ctx.strokeStyle = '#0d0e0f'; ctx.lineWidth = view.px(1);
      if (v.pinned) { ctx.fillRect(v.x - r * 0.8, v.y - r * 0.8, r * 1.6, r * 1.6); }
      else { ctx.beginPath(); ctx.arc(v.x, v.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    }
    if (on && st.field) drawLegend(page, ctx, view);
    if (st.blind) { view.screen(ctx); ctx.font = "11px 'Roboto Mono', monospace"; ctx.fillStyle = INK; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('BLIND TEST · field and noise hidden · route as you would, then press Reveal', 10, 10); }
  }

  // ---------- page ----------
  const page = LAB.page({
    num: '11', title: 'Coupling glow', stream: 'C fields', board: 'esp32s3', boards: ['esp32s3', 'qwiic', 'motor'],
    idea: 'Every pair of neighboring traces glows in the gap between them in proportion to the crosstalk they exchange, and under the trace you hover or drag a <b>quiet field</b> shows how many mV per mm it would pick up if it ran through each point. You see the noise before you draw into it.',
    assumption: 'With the glow on, Alex moves a trace to a different channel than he would have chosen blind, and the worst victim\'s noise falls by 30 % or more for no more than 10 % extra length.',
    tryThis: ['Hold S: all traces spread into free room; watch Board total fall. Or drag the highlighted net\'s segment the way the dashed arrow points (1 to 2 mm): the pink bloom in its gap fades and "Noise vs board" goes negative. Then drag it back into a neighbor and watch the pink come back. Double-click a segment to add a bend.',
      'Hover other nets: each becomes the victim and gets its own quiet field. Change rise time and swing; the mV scale with them.',
      'Press <b>Blind test</b>, reroute the net as you would in KiCad, press <b>Reveal</b>, then improve it with the field on and read the scorecard change.'],
    faked: [
      'Same-layer coupling only; broadside coupling to other layers, far-end (forward) crosstalk and termination are left out. Grounded neighbors do not shield (guard traces have no effect).',
      'Local coupling k = cos²θ / (1 + (D/h)²) (Johnson and Graham microstrip estimate with a parallelism factor), D = centre distance from a victim sample to the nearest point of an aggressor segment, mm. Good to about a factor of two against a field solver.',
      'h = <span id="c11-h">–</span>.',
      'Spread (hold S): every free vertex of every non-ground, non-power net moves at most 0.02 mm per frame along the sum of (a) coupling repulsion w × (−dk/dD) = w × 2D/h² / (1 + (D/h)²)² from other-net segments within 1.5 mm, evaluated at the vertex and half-weighted at its segment midpoints, (b) a stiff clearance barrier from copper closer than rule + 0.05 mm, (c) weak tension toward the midpoint of its neighbors. This is the analytic spacing derivative of the coupling proxy plus barrier and tension, a descent direction, not the exact gradient of the mV numbers. A step that would take a segment under the 0.2 mm rule or across another net is rejected and that vertex\'s step halves. Topology never changes; pads and vias do not move; other layers and zones are ignored.',
      'A route is "invalid" (not scored, Noise vs board muted) while the victim\'s min gap is under the rule or its length is more than 150 % of the board\'s routing. "Noise vs board" depends on t<sub>r</sub> through L<sub>sat</sub>, so its sub-line names the t<sub>r</sub>.',
      '"Board total vs orig": (Σ victim noise over all nets now − the same on the board\'s routing) / that, %; label shows the total track length change, %.',
      `With h = 0.21 mm, k falls to ${(100 * C.k(1, 0.2104, 1)).toFixed(1)} % at D = 1 mm (and ${(100 * C.k(0.6, 0.2104, 1)).toFixed(0)} % at 0.6 mm), so on this stackup crosstalk is a within-three-trace-widths effect; that is why the field hugs the copper.`,
      'Pink glow: gaps between the current victim and its aggressors, brightness ∝ k·w per gap. Other pairs glow faint blue. Victim halos: blue, width and alpha ∝ victim mV / budget.',
      'Min gap: edge-to-edge distance from the victim\'s tracks to other-net tracks, pads and vias on the layer, mm; zones left out. Red with "violation" under the board\'s clearance rule. It is shown only; the physics ignores DRC.',
      '"Noise vs board routing": (victim noise now − its noise on the board\'s own routing) / that, %, same t<sub>r</sub> and swing. Length change in the length tile, %.',
      'Seed net at load: every segment with two free ends is trial-moved ±1.5 mm perpendicular at fixed 1 ns / 3.3 V; the largest noise drop that keeps min gap ≥ the rule wins, and the dashed arrow shows that direction.',
      'Victim sampled every 0.25 mm; neighbors within 3 mm (own bucket grid). For each victim sample the nearest-coupled segment of each aggressor net counts.',
      'Near-end noise per pair V = min(V<sub>swing</sub>/4 × w × ∫k ds / L<sub>sat</sub>, V<sub>swing</sub>/4 × w × k<sub>max</sub>), L<sub>sat</sub> = t<sub>r</sub> × 150 mm/ns / 2. Unit mV. Victim noise = sum over aggressors (worst case, in phase).',
      'Aggressor weight w from the kit\'s <b>name heuristic</b> intent: aggressor nets (clocks, USB, EN, XTAL) ×1, other signals ×0.3, ground, power and no-connect ×0. Diff-pair partners (USB_DP/USB_DN, XTAL_P/N) are not counted against each other.',
      'Quiet field F(x) = V<sub>swing</sub>/(4 L<sub>sat</sub>) × Σ<sub>aggressor nets</sub> w × max k(D) with cos²θ = 1 (upper bound, any direction). Unit mV per mm of victim route. Raster <span id="c11-cell">0.25</span> mm/cell, √ color scale.',
      'Board total = sum of victim noise over nets the heuristic marks sensitive (USB, crystal), mV. Scorecard "worst" = max(noise on the net, worst noise it puts on one victim), mV.',
      'Recompute is a full direct sum on every edit (cheap at this size), not only pairs of the moved net. Tracks are edited on one layer; vias and pad ends stay pinned (gray squares). No DRC: a dragged trace may cross others.',
      `<span class="c11-check">Self-check: two parallel 10 mm traces at D = 2h, t<sub>r</sub> = 1 ns, 3.3 V. Expected k = ${SC.kExp.toFixed(3)}, V = ${SC.vExp.toFixed(1)} mV. This page computes k = ${SC.k.toFixed(3)}, V = ${SC.v.toFixed(1)} mV.</span>`,
    ],
    tiles: [
      { id: 'vname', label: 'Victim net' },
      { id: 'vnoise', label: 'Victim noise', unit: 'mV', digits: 1 },
      { id: 'vsorig', label: 'Noise vs board', unit: '%' },
      { id: 'vlen', label: 'Length', unit: 'mm', digits: 1 },
      { id: 'gap', label: 'Min gap', unit: 'mm', digits: 2 },
      { id: 'worst', label: 'Worst victim', unit: 'mV', digits: 1 },
      { id: 'total', label: 'Sensitive total', unit: 'mV', digits: 1 },
      { id: 'btot', label: 'Board total Δ', unit: '%' },
      { id: 'score', label: 'Blind test' },
    ],
    controls: `<div class="c11-row"><button class="ax-btn" id="c11-field">Field: on</button><button class="ax-btn primary" id="c11-blind">Blind test</button></div>
      <button class="ax-btn" id="c11-spread" title="hold (or hold the S key)">Hold to spread (S)</button>
      <label>Layer <select id="c11-layer"></select></label>
      <label>Rise time <span id="c11-trv">1.0 ns</span></label><input type="range" id="c11-tr" min="0.2" max="5" step="0.1" value="1">
      <label>Swing <select id="c11-vs"><option value="1.8">1.8 V</option><option value="3.3" selected>3.3 V</option><option value="5">5 V</option></select></label>
      <label>Noise budget <span><input type="number" id="c11-budget" value="100" min="1" step="5"> mV</span></label>
      <div style="font:11px var(--ax-font-mono);color:var(--ax-muted);text-transform:uppercase">Top 5 victims</div>
      <div class="c11-vl" id="c11-vl"></div>`,
    hint: 'drag a vertex or segment · dbl-click: add vertex · right/alt-click: delete vertex · hover: pick victim · F: field · right-drag: pan',
    onBoard(page) {
      const st = page.state, b = page.board;
      st.wt = wtFn(b); st.vic = vicFn(b); st.skip = skipFn(b);
      st.orig = b.tracks.map(t => Object.assign({}, t)); st.edited = new Set(); st.blind = false; st.ghost = null; st.blindRes = null;
      const lens = {}; for (const t of b.tracks) lens[t.layer] = (lens[t.layer] || 0) + Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
      const layers = Object.keys(lens).sort((a, c) => lens[c] - lens[a]);
      const sel = document.getElementById('c11-layer');
      sel.innerHTML = layers.map(l => `<option value="${l}">${l} · ${lens[l].toFixed(0)} mm</option>`).join('');
      setupLayer(page, layers[0] || 'F.Cu'); sel.value = st.layer;
      fitSeed(page);
      const bt = document.getElementById('c11-blind'); if (bt) bt.textContent = 'Blind test';
      document.getElementById('c11-field').disabled = false; setField(page, P.fieldOn);
    },
    frame(page) {
      const st = page.state;
      if (P.spreading && !st.blind) { spreadFrame(page); if (++st.spreadN % 15 === 0) st.fieldDirty = true; }
      else if (st.wasSpreading) { st.wasSpreading = false; st.fieldDirty = true; st.uiDirty = true; }
      if (st.dirty) recompute(page);
      if (st.fieldDirty && P.fieldOn && !st.blind) computeField(page);
      if (st.uiDirty && (!page.dragging() || performance.now() - (st.lastUI || 0) > 90)) updateUI(page);
    },
    draw,
    drag: {
      down(page, pt, ev) {
        const st = page.state, tol = page.view.px(8);
        let vi = C.hitVert(st.g, pt.x, pt.y, tol, v => !v.pinned);
        if (ev.altKey) { if (vi >= 0 && C.dissolve(page.board, st.g, vi)) { rebuild(page); return true; } return false; }
        let d = null;
        if (vi >= 0) d = { verts: [vi], net: st.g.verts[vi].net };
        else { const s = C.hitSeg(st.g, pt.x, pt.y, page.view.px(5));
          if (s) { const vs = [s.a, s.b].filter(i => !st.g.verts[i].pinned); if (vs.length) d = { verts: vs, net: s.t.net }; } }
        if (!d) return false;
        d.last = pt; st.drag = d; st.touched = true; st.focus = d.net; st.edited.add(d.net); setVictim(page, d.net); page.tip(null);
        return true;
      },
      move(page, pt) {
        const st = page.state, d = st.drag; if (!d) return;
        const dx = pt.x - d.last.x, dy = pt.y - d.last.y; d.last = pt;
        for (const vi of d.verts) { const v = st.g.verts[vi]; v.x += dx; v.y += dy; C.syncVert(st.g, vi); }
        st.dirty = true; if (st.fieldNet !== d.net) st.fieldDirty = true;
      },
      up(page) { const st = page.state; st.drag = null; st.uiDirty = true; },
    },
    hover(page, pt) {
      const st = page.state; if (!st.g) return;
      const s = C.hitSeg(st.g, pt.x, pt.y, page.view.px(4)), b = page.board;
      if (s) {
        const n = s.t.net; if (st.vic(n)) setVictim(page, n);
        const it = b.nets[n].intent || {};
        const top = (st.from.get(n) || []).sort((a, c) => c[1] - a[1]).slice(0, 3).map(([a, V]) => `${nm(b, a)} ${f1(V)} mV`).join(', ');
        page.tip(`${nm(b, n)} · ${it.kind || '?'}${it.aggressor ? ', aggressor' : ''}${it.sensitive ? ', sensitive' : ''} (name heuristic)` +
          (st.blind ? '' : `<br>noise ${f1(st.noise.get(n) || 0)} mV${top ? ' · from ' + top : ''}`), pt.px, pt.py);
      } else if (!st.blind && P.fieldOn && st.field) {
        const F = fieldAt(st, pt.x, pt.y);
        page.tip(F == null ? null : `${nm(b, st.fieldNet)} here would pick up ${F.toFixed(2)} mV/mm`, pt.px, pt.py);
      } else page.tip(null);
    },
  });

  // ---------- wiring ----------
  const $ = id => document.getElementById(id);
  $('c11-field').addEventListener('click', () => setField(page, !P.fieldOn));
  $('c11-blind').addEventListener('click', () => blindButton(page));
  const spreadOn = v => { P.spreading = v && !page.state.blind; $('c11-spread').classList.toggle('on', P.spreading); };
  $('c11-spread').addEventListener('pointerdown', () => spreadOn(true));
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(e => $('c11-spread').addEventListener(e, () => spreadOn(false)));
  window.addEventListener('keydown', e => { if ((e.key === 's' || e.key === 'S') && !/INPUT|SELECT/.test(e.target.tagName)) spreadOn(true); });
  window.addEventListener('keyup', e => { if (e.key === 's' || e.key === 'S') spreadOn(false); });
  window.addEventListener('blur', () => spreadOn(false));
  window.addEventListener('keydown', e => { if ((e.key === 'f' || e.key === 'F') && !/INPUT|SELECT/.test(e.target.tagName)) setField(page, !P.fieldOn); });
  $('c11-layer').addEventListener('change', e => setupLayer(page, e.target.value));
  $('c11-tr').addEventListener('input', e => { P.tr = +e.target.value; $('c11-trv').textContent = P.tr.toFixed(1) + ' ns'; page.state.dirty = true; });
  $('c11-vs').addEventListener('change', e => { P.vs = +e.target.value; page.state.dirty = true; });
  $('c11-budget').addEventListener('input', e => { P.budget = Math.max(1, +e.target.value || 100); page.state.uiDirty = true; });
  page.canvas.addEventListener('dblclick', e => {
    const st = page.state, r = page.canvas.getBoundingClientRect(), [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    const s = C.hitSeg(st.g, x, y, page.view.px(5)); if (!s) return;
    C.split(page.board, st.g, s, x, y); rebuild(page);
  });
  let rdown = null;
  page.canvas.addEventListener('pointerdown', e => { if (e.button === 2) rdown = [e.clientX, e.clientY]; });
  page.canvas.addEventListener('contextmenu', e => {
    if (rdown && Math.hypot(e.clientX - rdown[0], e.clientY - rdown[1]) > 4) return; // that was a pan
    const st = page.state, r = page.canvas.getBoundingClientRect(), [x, y] = page.view.toBoard(e.clientX - r.left, e.clientY - r.top);
    const vi = C.hitVert(st.g, x, y, page.view.px(8), v => !v.pinned); if (vi >= 0 && C.dissolve(page.board, st.g, vi)) rebuild(page);
  });
})();
