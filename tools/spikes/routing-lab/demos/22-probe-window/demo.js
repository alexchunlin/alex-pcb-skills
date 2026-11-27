// 22 Probe window: route a signal with the bring-up probe in hand.
// Drag the route's elbow between two fixed pads; a disk of the probe envelope radius is tested at
// arclength samples <= 0.1 mm apart against front-side courtyards and the board edge. Contiguous clear
// runs are probe windows; the ruler under the board shows them in mm.
(function () {
  'use strict';
  const G = LAB.geom;
  const STEP = 0.1;          // max sample spacing along the route, mm
  const FIELD = 0.1;         // clearance-field raster, mm per cell
  const FIELD_CAP = 2.6;     // clearance field saturates here, mm (above max slider radius)
  const RULER_H = 64;        // ruler band height, px
  const C = { good: '#4fbf5a', warn: '#e6c229', crit: '#ff5a4a', ink: '#e4e1d8', muted: '#8a877e', grid: '#26282b' };
  const DEFAULT_ROUTE = { qwiic: 'SDA: U1.14 → J1.3', esp32s3: 'GPIO41: U1.47 → J2.14' };

  const DEF = { R: 0.75, need: 2.0 };
  const opt = { R: DEF.R, need: DEF.need, overlay: true };
  const TRACE_W = 0.25;      // drawn width of the demo route, mm; used for the foreign-copper clearance test

  // ---------- foreign F.Cu copper: other nets' tracks, vias and front pads, as distance functions ----------
  function buildForeign(board, net) {
    const out = [];
    board.tracks.forEach(t => { if (t.layer !== 'F.Cu' || t.net === net) return; const hw = t.w / 2;
      out.push({ bb: [Math.min(t.x1, t.x2) - hw, Math.min(t.y1, t.y2) - hw, Math.max(t.x1, t.x2) + hw, Math.max(t.y1, t.y2) + hw], d: (x, y) => G.distPointSeg(x, y, t.x1, t.y1, t.x2, t.y2) - hw }); });
    board.vias.forEach(v => { if (v.net === net) return; const r = v.d / 2; out.push({ bb: [v.x - r, v.y - r, v.x + r, v.y + r], d: (x, y) => Math.hypot(x - v.x, y - v.y) - r }); });
    board.pads.forEach(pd => { if (pd.net === net || !(pd.layers.includes('F.Cu') || pd.layers.includes('*.Cu'))) return;
      if (pd.poly && pd.poly.length) { const poly = pd.poly; out.push({ bb: G.bbox(poly), d: (x, y) => G.signedDistPoly(x, y, poly) }); }
      else { const r = Math.max(pd.w, pd.h) / 2; out.push({ bb: [pd.x - r, pd.y - r, pd.x + r, pd.y + r], d: (x, y) => Math.hypot(x - pd.x, y - pd.y) - r }); } });
    return out;
  }
  // true when a TRACE_W trace centred at (x, y) is closer than the board clearance to foreign F.Cu
  function hitsForeign(page, x, y) {
    const s = page.state, m = s.clr + TRACE_W / 2;
    for (const o of s.foreign) {
      if (x < o.bb[0] - m || x > o.bb[2] + m || y < o.bb[1] - m || y > o.bb[3] + m) continue;
      if (o.d(x, y) < m - 1e-9) return true;
    }
    return false;
  }

  // ---------- candidate routes: two-pad legs of real signal nets ----------
  function candidates(board) {
    const wires = LAB.ratsnest(board, { skipKinds: ['ground', 'power', 'nc'] });
    const out = [];
    for (const w of wires) {
      if (w.len < 3 || w.len > 30) continue;
      const pa = board.pads.findIndex(p => p.net === w.net && p.x === w.ax && p.y === w.ay);
      const pb = board.pads.findIndex(p => p.net === w.net && p.x === w.bx && p.y === w.by);
      if (pa < 0 || pb < 0) continue;
      const A = board.pads[pa], B = board.pads[pb];
      out.push({ net: w.net, pa, pb, label: `${board.nets[w.net].name}: ${A.ref}.${A.num} → ${B.ref}.${B.num}` });
    }
    out.sort((a, b) => a.label < b.label ? -1 : 1);
    return out;
  }

  // ---------- obstacles: front-side courtyards and the board outline ----------
  function buildObstacles(board) {
    const obs = board.footprints.map((f, i) => ({ fi: i, ref: f.ref, poly: f.courtyard, bb: G.bbox(f.courtyard), side: f.side }))
      .filter(o => o.side === 'F');
    const grid = new G.Grid(2.0);
    obs.forEach((o, k) => { const cx = (o.bb[0] + o.bb[2]) / 2, cy = (o.bb[1] + o.bb[3]) / 2; grid.insert(k, cx, cy, Math.hypot(o.bb[2] - o.bb[0], o.bb[3] - o.bb[1]) / 2); });
    return { obs, grid };
  }
  /** Worst obstruction of a probe disk (radius R) centered at (x, y): {who: -1 clear | -2 edge | obstacle index, over: overlap mm, gap: min clearance mm}. */
  function probeTest(page, x, y, R) {
    const b = page.board, O = page.state.O;
    let who = -1, over = 0, gap = Infinity;
    // board edge: centre inside outline and outside holes, edge distance >= R
    let inside = G.pointInPoly(x, y, b.outline);
    let de = G.distPointPolyEdge(x, y, b.outline);
    for (const h of b.outline_holes || []) { if (G.pointInPoly(x, y, h)) inside = false; de = Math.min(de, G.distPointPolyEdge(x, y, h)); }
    const edgeGap = inside ? de : -de;
    gap = edgeGap;
    if (edgeGap < R) { who = -2; over = R - edgeGap; }
    for (const k of O.grid.query(x, y, R + 1)) {
      const o = O.obs[k];
      if (x < o.bb[0] - R || x > o.bb[2] + R || y < o.bb[1] - R || y > o.bb[3] + R) { continue; }
      const sd = G.signedDistPoly(x, y, o.poly);      // negative inside the courtyard
      if (sd < gap) gap = sd;
      if (sd < R && R - sd > over) { who = k; over = R - sd; }
    }
    return { who, over, gap };
  }

  // ---------- clearance field: largest probe radius that fits at each point (for the feasible-zone overlay) ----------
  function buildField(page, bb) {
    const nx = Math.ceil((bb[2] - bb[0]) / FIELD), ny = Math.ceil((bb[3] - bb[1]) / FIELD);
    const f = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = bb[0] + (i + 0.5) * FIELD, y = bb[1] + (j + 0.5) * FIELD;
      f[j * nx + i] = Math.min(FIELD_CAP, probeTest(page, x, y, FIELD_CAP).gap);
    }
    return { bb, nx, ny, f, img: null, imgR: -1 };
  }
  function fieldImage(F, R) {
    if (F.img && F.imgR === R) return F.img;
    const cv = F.img || document.createElement('canvas'); cv.width = F.nx; cv.height = F.ny;
    const cx = cv.getContext('2d'), id = cx.createImageData(F.nx, F.ny), d = id.data;
    for (let k = 0; k < F.f.length; k++) {
      const v = F.f[k];
      if (v >= R) { d[k * 4] = 79; d[k * 4 + 1] = 191; d[k * 4 + 2] = 90; d[k * 4 + 3] = v - R < 0.12 ? 120 : 34; }
    }
    cx.putImageData(id, 0, 0); F.img = cv; F.imgR = R; return cv;
  }

  // ---------- route sampling and windows ----------
  function routePts(s) { return [[s.A.x, s.A.y], [s.E[0], s.E[1]], [s.B.x, s.B.y]]; }
  function sampleRoute(page) {
    const s = page.state, P = routePts(s);
    const segL = [G.dist(P[0][0], P[0][1], P[1][0], P[1][1]), G.dist(P[1][0], P[1][1], P[2][0], P[2][1])];
    const L = segL[0] + segL[1], n = Math.max(1, Math.ceil(L / STEP)), ds = L / n;
    const S = [];
    for (let i = 0; i <= n; i++) {
      const sl = i * ds; let x, y;
      if (sl <= segL[0] || segL[1] === 0) { const t = segL[0] ? Math.min(1, sl / segL[0]) : 0; x = P[0][0] + (P[1][0] - P[0][0]) * t; y = P[0][1] + (P[1][1] - P[0][1]) * t; }
      else { const t = (sl - segL[0]) / segL[1]; x = P[1][0] + (P[2][0] - P[1][0]) * t; y = P[1][1] + (P[2][1] - P[1][1]) * t; }
      const r = probeTest(page, x, y, opt.R);
      S.push({ s: sl, x, y, who: r.who, over: r.over, cu: s.foreign ? hitsForeign(page, x, y) : false });
    }
    // contiguous clear runs; a run's length is last-minus-first clear sample, so an isolated sample is 0 mm
    const W = []; let st = -1;
    for (let i = 0; i <= S.length; i++) {
      const clear = i < S.length && S[i].who === -1;
      if (clear && st < 0) st = i;
      if (!clear && st >= 0) { W.push({ i0: st, i1: i - 1, s0: S[st].s, s1: S[i - 1].s, len: S[i - 1].s - S[st].s }); st = -1; }
    }
    // blocked runs, labelled by the blocker that dominates them
    const B = []; st = -1;
    for (let i = 0; i <= S.length; i++) {
      const blk = i < S.length && S[i].who !== -1, same = blk && st >= 0 && S[i].who === S[st].who;
      if (st >= 0 && !same) { B.push({ s0: S[st].s, s1: S[i - 1].s, who: S[st].who }); st = -1; }
      if (blk && st < 0) st = i;
    }
    let best = null; for (const w of W) if (!best || w.len > best.len) best = w;
    // stretches where the route breaks clearance to other nets' F.Cu copper (excluding its own end pads)
    let cuRuns = 0; for (let i = 0; i < S.length; i++) if (S[i].cu && (i === 0 || !S[i - 1].cu)) cuRuns++;
    s.S = S; s.W = W; s.Bk = B; s.best = best; s.L = L; s.ds = ds; s.cuRuns = cuRuns;
    s.probeS = Math.min(s.probeS, L);
    return { L, best, W };
  }
  function windowsAtLeast(W, need) { return W.filter(w => w.len >= need - 1e-9).length; }
  function straightWindow(page) {
    const s = page.state, E = s.E; s.E = [(s.A.x + s.B.x) / 2, (s.A.y + s.B.y) / 2];
    const r = sampleRoute(page); s.E = E; return r;
  }
  function blockerName(page, who) { return who === -2 ? 'board edge' : who >= 0 ? page.state.O.obs[who].ref : 'clear'; }
  function probeSample(page) { const s = page.state; if (!s.S) return null; return s.S[Math.max(0, Math.min(s.S.length - 1, Math.round(s.probeS / s.ds)))]; }
  function windowAt(page, i) { return page.state.W.find(w => i >= w.i0 && i <= w.i1) || null; }

  function landingVerdict(page) {
    const s = page.state, p = probeSample(page); if (!p) return '–';
    if (p.who !== -1) return 'blocked · ' + blockerName(page, p.who);
    const w = windowAt(page, s.S.indexOf(p));
    if (w.len >= opt.need && s.cuRuns) return `in ${w.len.toFixed(1)} mm window · not a pass: route crosses Cu ×${s.cuRuns}`;
    return w.len >= opt.need ? `in ${w.len.toFixed(1)} mm window` : `clear, window ${w.len.toFixed(1)} mm < need`;
  }

  function measure(page) {
    const s = page.state; if (!s.A) return;
    const r = sampleRoute(page);
    const p = probeSample(page);
    if (opt.overlay) {
      page.set('win', r.best ? r.best.len : 0);
      page.set('nwin', s.cuRuns ? `0 · crosses Cu ×${s.cuRuns}` : windowsAtLeast(r.W, opt.need));
      page.set('probe', p.who === -1 ? 'clear' : blockerName(page, p.who));
      page.set('straight', s.straight);
    } else { page.set('win', 'hidden'); page.set('nwin', 'hidden'); page.set('probe', 'hidden'); page.set('straight', 'hidden'); }
    for (const id of ['win', 'straight']) { const u = document.getElementById('tile-' + id).nextElementSibling; if (u) u.style.display = opt.overlay ? '' : 'none'; }
    page.set('len', r.L - Math.hypot(s.A.x - s.B.x, s.A.y - s.B.y));
    page.set('cu', s.cuRuns);
    page.set('land', s.landings ? (opt.overlay || s.revealed ? s.lastVerdict : `${s.landings} placed`) : '–');
  }

  // ---------- route selection ----------
  function selectRoute(page, idx) {
    const s = page.state, b = page.board, c = s.cands[idx]; if (!c) return;
    s.ci = idx; s.A = b.pads[c.pa]; s.B = b.pads[c.pb]; s.net = c.net;
    s.E = [(s.A.x + s.B.x) / 2, (s.A.y + s.B.y) / 2];
    s.probeS = 0; s.landings = 0; s.lastVerdict = '–'; s.revealed = false;
    // the demo route replaces this net's existing copper so it does not draw twice
    b.tracks = s.allTracks.filter(t => t.net !== c.net); b.vias = s.allVias.filter(v => v.net !== c.net);
    s.clr = (b.rules && b.rules.clearance) || 0.2; s.foreign = buildForeign(b, c.net);
    const sw = straightWindow(page);
    s.straight = sw.best ? sw.best.len : 0;
    s.probeS = sw.L * 0.22;   // start the probe off the elbow so the two handles never overlap
    sampleRoute(page);
    // crop: route bbox plus 6 mm, clipped to the board, with room at the bottom for the ruler
    const m = 6, bb = [Math.max(b.bbox[0], Math.min(s.A.x, s.B.x) - m), Math.max(b.bbox[1], Math.min(s.A.y, s.B.y) - m),
      Math.min(b.bbox[2], Math.max(s.A.x, s.B.x) + m), Math.min(b.bbox[3], Math.max(s.A.y, s.B.y) + m)];
    s.crop = bb;
    fitCrop(page);
    page.set('straight', s.straight);
    measure(page);
    const sel = document.getElementById('pw-net'); if (sel) sel.value = String(idx);
  }
  function fitCrop(page) {
    const v = page.view, bb = page.state.crop; v.resize();
    const h = v.h; v.h = Math.max(50, h - RULER_H - 34); v.fit(bb, 0.05); v.h = h;
  }

  // ---------- drawing ----------
  function drawRuler(page, ctx, view) {
    const s = page.state; if (!s.S) return;
    const x0 = 56, x1 = view.w - 24, top = view.h - RULER_H - 22, barY = top + 22, barH = 14;
    const sx = sl => x0 + (x1 - x0) * sl / s.L;
    view.screen(ctx);
    ctx.fillStyle = 'rgba(13,14,15,0.92)'; ctx.fillRect(0, top - 8, view.w, RULER_H + 30);
    ctx.strokeStyle = '#3a3d41'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, top - 8.5); ctx.lineTo(view.w, top - 8.5); ctx.stroke();
    ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillStyle = C.muted;
    ctx.fillText('PROBE WINDOWS ALONG ROUTE', x0, top + 4);
    ctx.textAlign = 'right';
    ctx.fillText(`envelope r ${opt.R.toFixed(2)} mm · need ${opt.need.toFixed(1)} mm · samples ${s.S.length} @ ${s.ds.toFixed(3)} mm`, x1, top + 4);
    ctx.fillStyle = '#1b1d1f'; ctx.fillRect(x0, barY, x1 - x0, barH);
    if (opt.overlay) {
      for (const k of s.Bk) {
        const a = sx(Math.max(0, k.s0 - s.ds / 2)), b = sx(Math.min(s.L, k.s1 + s.ds / 2));
        ctx.fillStyle = 'rgba(255,90,74,0.30)'; ctx.fillRect(a, barY, b - a, barH);
        if (b - a > 34) { ctx.fillStyle = 'rgba(255,170,160,0.9)'; ctx.textAlign = 'center'; ctx.font = "9px 'Roboto Mono', monospace"; ctx.fillText(blockerName(page, k.who), (a + b) / 2, barY + barH / 2 + 0.5); }
      }
      for (const w of s.W) {
        const a = sx(w.s0), b = Math.max(a + 2, sx(w.s1));
        const ok = w.len >= opt.need && !s.cuRuns; ctx.fillStyle = ok ? C.good : C.warn; ctx.globalAlpha = ok ? 0.9 : 0.75; ctx.fillRect(a, barY, b - a, barH); ctx.globalAlpha = 1;
        if (b - a > 40) { ctx.fillStyle = '#0d0e0f'; ctx.textAlign = 'center'; ctx.font = "700 9px 'Roboto Mono', monospace"; ctx.fillText(w.len.toFixed(2), (a + b) / 2, barY + barH / 2 + 0.5); }
      }
      if (s.best && s.best.len > 0) {   // bracket the longest window with its endpoints
        const a = sx(s.best.s0), b = sx(s.best.s1);
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 1.5; ctx.beginPath();
        ctx.moveTo(a, barY - 5); ctx.lineTo(a, barY - 2); ctx.lineTo(b, barY - 2); ctx.lineTo(b, barY - 5); ctx.stroke();
      }
    }
    // ticks
    ctx.strokeStyle = '#5a5e64'; ctx.fillStyle = C.muted; ctx.font = "9px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const major = s.L > 20 ? 5 : s.L > 8 ? 2 : 1;
    for (let m = 0; m <= s.L + 1e-6; m += 0.5) {
      const x = Math.round(sx(m)) + 0.5, isMaj = Math.abs(m / major - Math.round(m / major)) < 1e-6;
      ctx.beginPath(); ctx.moveTo(x, barY + barH); ctx.lineTo(x, barY + barH + (isMaj ? 6 : Number.isInteger(m) ? 4 : 2)); ctx.stroke();
      if (isMaj) ctx.fillText(String(m), x, barY + barH + 7);
    }
    ctx.textAlign = 'left'; ctx.fillText(`Arclength from ${s.A.ref}.${s.A.num}, mm`, x0, barY + barH + 19);
    ctx.textAlign = 'right'; ctx.fillText(`${s.B.ref}.${s.B.num} at ${s.L.toFixed(2)} mm`, x1, barY + barH + 19);
    if (opt.overlay && s.best && s.best.len > 0) {
      ctx.fillStyle = LAB.ACCENT; ctx.textAlign = 'center';
      ctx.fillText(`longest ${s.best.s0.toFixed(2)} to ${s.best.s1.toFixed(2)} mm`, (sx(s.best.s0) + sx(s.best.s1)) / 2, barY + barH + 19);
    }
    // probe marker
    const p = probeSample(page), px = sx(p.s);
    const col = !opt.overlay ? C.ink : p.who === -1 ? C.good : C.crit;
    ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(px, barY - 1); ctx.lineTo(px - 6, barY - 10); ctx.lineTo(px + 6, barY - 10); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(px, barY); ctx.lineTo(px, barY + barH); ctx.stroke();
    ctx.fillStyle = C.ink; ctx.textAlign = px > x1 - 80 ? 'right' : 'left'; ctx.textBaseline = 'middle'; ctx.font = "500 10px 'Roboto Mono', monospace";
    ctx.fillText(`s ${p.s.toFixed(2)} mm`, px + (px > x1 - 80 ? -9 : 9), barY - 7);
    s.ruler = { x0, x1, y0: barY - 14, y1: barY + barH + 8 };
  }

  function draw(page, ctx, view) {
    const s = page.state, b = page.board;
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    LAB.draw.zones(ctx, view, b, { layers: ['F.Cu'], alpha: 0.08 });
    LAB.draw.tracks(ctx, view, b, { layers: ['F.Cu'], alpha: 0.35 });
    LAB.draw.vias(ctx, view, b);
    LAB.draw.pads(ctx, view, b, { side: 'F' });
    if (!s.S) return;
    if (opt.overlay && s.F) {   // where a probe centre of this radius fits
      const img = fieldImage(s.F, opt.R); ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, s.F.bb[0], s.F.bb[1], s.F.nx * FIELD, s.F.ny * FIELD);
    }
    const p = probeSample(page);
    // courtyards; the one blocking the probe goes red
    s.O.obs.forEach((o, k) => {
      const hit = opt.overlay && p.who === k;
      ctx.beginPath(); LAB.draw.polyPath(ctx, o.poly);
      if (hit) { ctx.fillStyle = 'rgba(255,90,74,0.22)'; ctx.fill(); }
      ctx.strokeStyle = hit ? C.crit : (k === s.hoverObs ? '#d8dbe0' : '#6b7178'); ctx.lineWidth = view.px(hit ? 2 : 0.8); ctx.stroke();
    });
    if (opt.overlay && p.who === -2) { ctx.beginPath(); LAB.draw.polyPath(ctx, b.outline); ctx.strokeStyle = C.crit; ctx.lineWidth = view.px(2.5); ctx.stroke(); }
    // refs
    view.screen(ctx); ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const o of s.O.obs) { const [x, y] = view.toScreen((o.bb[0] + o.bb[2]) / 2, (o.bb[1] + o.bb[3]) / 2); ctx.fillStyle = opt.overlay && p.who >= 0 && s.O.obs[p.who] === o ? C.crit : 'rgba(216,219,224,0.6)'; ctx.fillText(o.ref, x, y); }
    view.board(ctx);
    // straight reference (dashed) and the route coloured by sample state
    ctx.setLineDash([view.px(4), view.px(4)]); ctx.strokeStyle = 'rgba(138,135,126,0.6)'; ctx.lineWidth = view.px(1);
    ctx.beginPath(); ctx.moveTo(s.A.x, s.A.y); ctx.lineTo(s.B.x, s.B.y); ctx.stroke(); ctx.setLineDash([]);
    const tw = 0.25; ctx.lineCap = 'butt';
    for (let i = 1; i < s.S.length; i++) {
      const a = s.S[i - 1], c = s.S[i];
      let col = LAB.netColor(b, s.net);
      if (opt.overlay) { if (a.who !== -1 || c.who !== -1) col = 'rgba(255,90,74,0.85)'; else { const w = windowAt(page, i); col = w && w.len >= opt.need && !s.cuRuns ? C.good : C.warn; } }
      ctx.strokeStyle = col; ctx.lineWidth = tw; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.stroke();
    }
    // stretches that break clearance to foreign F.Cu: a hatched band either side of the route (always shown; it is DRC, not the probe answer)
    for (let i = 1; i < s.S.length; i++) {
      const a = s.S[i - 1], c = s.S[i]; if (!(a.cu && c.cu)) continue;
      const dx = c.x - a.x, dy = c.y - a.y, l = Math.hypot(dx, dy) || 1, nx = -dy / l, ny = dx / l, h = TRACE_W * 0.9;
      ctx.strokeStyle = C.crit; ctx.lineWidth = view.px(1.2);
      ctx.beginPath(); ctx.moveTo(a.x + nx * h - dx * 0.4, a.y + ny * h - dy * 0.4); ctx.lineTo(c.x - nx * h + dx * 0.4, c.y - ny * h + dy * 0.4); ctx.stroke();
    }
    if (opt.overlay && s.best && s.best.len > 0) {   // endpoints of the longest window
      for (const sm of [s.S[s.best.i0], s.S[s.best.i1]]) { ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.beginPath(); ctx.arc(sm.x, sm.y, view.px(5), 0, 7); ctx.stroke(); }
    }
    // anchors and elbow
    for (const P of [s.A, s.B]) { ctx.strokeStyle = C.ink; ctx.lineWidth = view.px(1.5); ctx.strokeRect(P.x - view.px(5), P.y - view.px(5), view.px(10), view.px(10)); }
    // elbow: solid terracotta diamond with a label, so it never reads as the round probe
    const e = view.px(8); ctx.beginPath(); ctx.moveTo(s.E[0], s.E[1] - e); ctx.lineTo(s.E[0] + e, s.E[1]); ctx.lineTo(s.E[0], s.E[1] + e); ctx.lineTo(s.E[0] - e, s.E[1]); ctx.closePath();
    ctx.fillStyle = LAB.ACCENT; ctx.fill(); ctx.strokeStyle = '#0d0e0f'; ctx.lineWidth = view.px(1.5); ctx.stroke();
    view.screen(ctx); { const [ex, ey] = view.toScreen(s.E[0], s.E[1]); ctx.font = "700 10px 'Roboto Mono', monospace"; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillStyle = LAB.ACCENT; ctx.fillText('ELBOW', ex - 12, ey); } view.board(ctx);
    // probe envelope disk
    const pc = !opt.overlay ? C.ink : p.who === -1 ? C.good : C.crit;
    // blind attempt: while the probe is being placed only its crosshair shows, so the landing is not a disk-vs-box check by eye
    const blindPlacing = !opt.overlay && (s.drag === 'probe' || s.drag === 'ruler');
    if (!blindPlacing) {
      ctx.beginPath(); ctx.arc(p.x, p.y, opt.R, 0, Math.PI * 2);
      ctx.fillStyle = !opt.overlay ? 'rgba(228,225,216,0.10)' : p.who === -1 ? 'rgba(79,191,90,0.16)' : 'rgba(255,90,74,0.16)'; ctx.fill();
      ctx.strokeStyle = pc; ctx.lineWidth = view.px(1.8); ctx.stroke();
    } else ctx.strokeStyle = pc;
    ctx.lineWidth = view.px(1); ctx.beginPath(); ctx.moveTo(p.x - opt.R * 0.35, p.y); ctx.lineTo(p.x + opt.R * 0.35, p.y); ctx.moveTo(p.x, p.y - opt.R * 0.35); ctx.lineTo(p.x, p.y + opt.R * 0.35); ctx.stroke();
    // label next to the probe
    view.screen(ctx); const [qx, qy] = view.toScreen(p.x + opt.R, p.y - opt.R);
    ctx.font = "500 11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    const txt = !opt.overlay ? 'probe ?' : p.who === -1 ? 'probe fits' : `blocked by ${blockerName(page, p.who)} · ${p.over.toFixed(2)} mm overlap`;
    const tw2 = ctx.measureText(txt).width; ctx.fillStyle = 'rgba(13,14,15,0.85)'; ctx.fillRect(qx + 4, qy - 16, tw2 + 8, 16);
    ctx.fillStyle = pc; ctx.fillText(txt, qx + 8, qy - 2);
    if (opt.overlay && s.cuRuns && s.best && s.best.len >= opt.need) {   // a route that breaks clearance is not a pass, however long its window
      ctx.fillStyle = C.crit; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(`■ Not a pass: the route crosses foreign copper in ${s.cuRuns} stretch${s.cuRuns > 1 ? 'es' : ''} (red hatching). Move the elbow until it reads 0.`, 12, 10);
    } else if (opt.overlay && s.best && s.best.len >= opt.need && !(p.s >= s.best.s0 - 1e-9 && p.s <= s.best.s1 + 1e-9)) {
      ctx.fillStyle = C.good; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(`■ A ${s.best.len.toFixed(1)} mm window exists: scrub the probe into the bracket on the ruler.`, 12, 10);
    }
    if (!opt.overlay) { ctx.fillStyle = C.warn; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText('■ Blind attempt: overlay hidden. Place the probe, then toggle the overlay to score it.', 12, 10); }
    drawRuler(page, ctx, view);
  }

  // ---------- page ----------
  const page = LAB.page({
    num: '22', title: 'Probe window', stream: 'E wildcard', board: 'qwiic', boards: ['qwiic', 'esp32s3'],
    idea: 'Route a signal with the bring-up technician\'s probe in hand. Bend the trace into a service loop and the board shows, along its length, where a probe envelope can come straight down onto it without landing on a part or falling off the edge.',
    assumption: 'Alex can turn a route with no probe access into one with a continuous 2 mm probeable interval by hand, and find that interval without guessing landing positions.',
    tryThis: ['On qwiic, start on SDA from U1 to the J1 header: the straight route has a 2.99 mm clear window, but it runs through foreign copper twice, so <b>Crosses foreign copper</b> reads 2 and <b>Windows ≥ need</b> reads 0 · crosses Cu. A window on a route that breaks clearance does not count.',
      'Drag on the board to pull the elbow up and right, above the via, until <b>Crosses foreign copper</b> reads 0 and <b>Windows ≥ need</b> reads 1 (about 0.9 mm of added length gives a 4.6 mm window). Pick SCL: U1.13 → J3.4 in Route to see a 2 mm window that never counts: every one-elbow shape crosses copper.',
      'Turn <b>Overlay</b> off, scrub the probe along the ruler and drop it where you think it fits, then turn the overlay back on to score the landing. Raise the envelope radius and watch windows split.'],
    faked: ['Access is top-down only: a probe of envelope radius r (slider, mm) fits at a point when a disk of radius r there misses every front-side courtyard and stays r inside the board outline. Back-side parts are ignored.',
      'Component bodies are their KiCad courtyards (bounding box where none), not 3D bodies, so tall parts and side approach angles are not modelled.',
      'Samples are spaced at most 0.1 mm along the route. A window\'s length is last minus first clear sample in a run, mm, so a single clear sample counts as 0 mm, not as a window.',
      'The trace is treated as if it were an exposed test land along its whole length. No solder-mask opening, pad DRC, impedance, jig mechanics or probe-tip accuracy. The radius is a chosen envelope, not a commercial probe spec.',
      'Crosses foreign copper = number of contiguous stretches where a 0.25 mm trace on the route is closer than the board clearance (qwiic and esp32s3: 0.20 mm) to another net\'s F.Cu track, via or front pad; those stretches are hatched red. A route with any such stretch is not a pass: Windows ≥ need reads 0 with the crossing count, its windows draw amber, the landing verdict says not a pass, and Longest window still shows the geometric clear run, mm. B.Cu and zones are not checked.',
      'Blind attempt (Overlay off): window tiles read hidden and, while the probe is dragged, only its crosshair is drawn; the envelope disk returns on release. A green hint appears with the overlay on when a window ≥ need exists and the probe sits outside it.',
      'Added length is route length minus the straight pad-to-pad distance, mm. Green shading is where a probe centre of the current radius fits anywhere, from a 0.1 mm clearance raster. The route is one elbow between the two pad centres; the net\'s existing copper is hidden.'],
    tiles: [
      { id: 'win', label: 'Longest window', unit: 'mm', digits: 2 },
      { id: 'nwin', label: 'Windows ≥ need', digits: 0 },
      { id: 'straight', label: 'Straight route window', unit: 'mm', digits: 2 },
      { id: 'len', label: 'Added length', unit: 'mm', digits: 2 },
      { id: 'probe', label: 'Probe at s' },
      { id: 'land', label: 'Last landing' },
      { id: 'cu', label: 'Crosses foreign copper', digits: 0 },
    ],
    controls: `
      <label>Route <span></span></label><select id="pw-net" style="width:100%;background:var(--ax-panel);color:var(--ax-ink);border:1px solid var(--ax-border);font:12px var(--ax-font-mono);padding:4px"></select>
      <label>Envelope radius <span id="pw-rv">0.75 mm</span></label><input type="range" id="pw-r" min="0.3" max="2" step="0.05" value="0.75">
      <label>Required window <span id="pw-nv">2.0 mm</span></label><input type="range" id="pw-n" min="0.5" max="5" step="0.1" value="2">
      <label style="justify-content:flex-start;gap:8px;cursor:pointer"><input type="checkbox" id="pw-ov" checked> Overlay (off for a blind attempt)</label>
      <button class="ax-btn" id="pw-straight">Straighten route</button>`,
    hint: 'drag: move elbow · drag probe or ruler: scrub · right-drag: pan · wheel: zoom',
    onReset(page) {
      opt.R = DEF.R; opt.need = DEF.need; opt.overlay = true;
      $('pw-r').value = String(DEF.R); $('pw-rv').textContent = DEF.R.toFixed(2) + ' mm';
      $('pw-n').value = String(DEF.need); $('pw-nv').textContent = DEF.need.toFixed(1) + ' mm';
      $('pw-ov').checked = true; page.tip(null); page.reload();
    },
    onBoard(page) {
      const s = page.state, b = page.board;
      page.tip(null);
      s.allTracks = b.tracks.slice(); s.allVias = b.vias.slice();
      s.O = buildObstacles(b);
      s.cands = candidates(b);
      const sel = document.getElementById('pw-net');
      if (sel) sel.innerHTML = s.cands.map((c, i) => `<option value="${i}">${c.label}</option>`).join('');
      let idx = s.cands.findIndex(c => c.label === DEFAULT_ROUTE[page.boardName]);
      if (idx < 0) idx = 0;
      s.F = null;
      selectRoute(page, idx);
      // clearance field over the crop, built after first paint so the page opens fast
      const bb = s.crop.slice(), st = s;
      setTimeout(() => { if (page.state === st) { st.F = buildField(page, bb); } }, 30);
    },
    drag: {
      down(page, pt) {
        const s = page.state, r = s.ruler;
        if (r && pt.py >= r.y0 && pt.py <= r.y1 + 16 && pt.px >= r.x0 - 10 && pt.px <= r.x1 + 10) { s.drag = 'ruler'; this.move(page, pt); return true; }
        const p = probeSample(page);
        if (p && Math.hypot(pt.x - p.x, pt.y - p.y) <= Math.max(opt.R, page.view.px(10))) { s.drag = 'probe'; return true; }
        s.drag = 'elbow'; s.E = [pt.x, pt.y]; measure(page); return true;
      },
      move(page, pt) {
        const s = page.state;
        if (s.drag === 'elbow') { s.E = [pt.x, pt.y]; measure(page); }
        else if (s.drag === 'ruler') { const r = s.ruler; s.probeS = Math.max(0, Math.min(s.L, (pt.px - r.x0) / (r.x1 - r.x0) * s.L)); measure(page); }
        else if (s.drag === 'probe') {   // project the pointer onto the route
          let best = 0, bd = Infinity; for (const sm of s.S) { const d = Math.hypot(sm.x - pt.x, sm.y - pt.y); if (d < bd) { bd = d; best = sm.s; } }
          s.probeS = best; measure(page);
        }
      },
      up(page) {
        const s = page.state;
        if (s.drag === 'ruler' || s.drag === 'probe') { s.landings++; s.lastVerdict = landingVerdict(page); s.revealed = false; measure(page); }
        s.drag = null;
      },
    },
    hover(page, pt) {
      const s = page.state; if (!s.O) return;
      let k = -1; s.O.obs.forEach((o, i) => { if (k < 0 && G.pointInPoly(pt.x, pt.y, o.poly)) k = i; }); s.hoverObs = k;
      if (!opt.overlay) { page.tip(null); return; }
      const r = probeTest(page, pt.x, pt.y, opt.R);
      page.tip(r.who === -1 ? `probe fits here · ${r.gap.toFixed(2)} mm to nearest body` : `r ${opt.R.toFixed(2)} mm blocked by ${blockerName(page, r.who)}`, pt.px, pt.py);
    },
    draw,
  });

  // ---------- controls ----------
  const $ = id => document.getElementById(id);
  $('pw-net').addEventListener('change', e => { page.state.F = null; selectRoute(page, +e.target.value); const st = page.state, bb = st.crop.slice(); setTimeout(() => { if (page.state === st) st.F = buildField(page, bb); }, 30); });
  $('pw-r').addEventListener('input', e => { opt.R = +e.target.value; $('pw-rv').textContent = opt.R.toFixed(2) + ' mm'; const s = page.state; const sw = straightWindow(page); s.straight = sw.best ? sw.best.len : 0; page.set('straight', s.straight); measure(page); });
  $('pw-n').addEventListener('input', e => { opt.need = +e.target.value; $('pw-nv').textContent = opt.need.toFixed(1) + ' mm'; measure(page); });
  $('pw-ov').addEventListener('change', e => {
    opt.overlay = e.target.checked; const s = page.state; page.tip(null);
    if (opt.overlay && s.landings) s.revealed = true;   // score the landing as it was placed blind
    measure(page);
  });
  $('pw-straight').addEventListener('click', () => { const s = page.state; s.E = [(s.A.x + s.B.x) / 2, (s.A.y + s.B.y) / 2]; measure(page); });
  window.addEventListener('resize', () => { if (page.state.crop) setTimeout(() => fitCrop(page), 0); });

  // scripted-check helpers
  window.PW = { state: () => { const s = page.state; return { L: +s.L.toFixed(3), best: s.best && { s0: +s.best.s0.toFixed(2), s1: +s.best.s1.toFixed(2), len: +s.best.len.toFixed(2) }, windows: s.W.map(w => +w.len.toFixed(2)), straight: +s.straight.toFixed(2), elbow: s.E.map(v => +v.toFixed(2)), samples: s.S.length, ds: +s.ds.toFixed(4) }; },
    setElbow: (x, y) => { page.state.E = [x, y]; measure(page); return window.PW.state(); },
    probe: s => { page.state.probeS = s; measure(page); return { verdict: landingVerdict(page) }; } };
})();
