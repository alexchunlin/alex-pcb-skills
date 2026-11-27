// 21 Registration loupe: place one layer-change via while the whole family of misregistered drill
// positions (a tolerance disk) is checked against the real foreign copper around it.
(function () {
  'use strict';
  const G = LAB.geom;
  const COPPER_F = '#6c737c', COPPER_B = '#34557f', OWN = '#e9dcae';
  // status colors are alex-style status tokens (good / warning / critical), not the series palette
  const tok = (n, d) => (getComputedStyle(document.body).getPropertyValue(n) || '').trim() || d;
  const GOOD = tok('--ax-good', '#4fbf5a'), BAD = tok('--ax-critical', '#ff5a4a'), WARN = tok('--ax-warning', '#e6c229'), INK = '#d8dbe0', MUTED = '#8b9199';
  const PLATING = 0.10;      // tool diameter = finished hole + this, mm (study assumption)
  const DEF = { T: 0.10, web: 0.25, ar: 0.03 };   // study thresholds on load, mm
  const SCAN_T = DEF.T, EPS = 1e-6;
  const VIA_SIZES = [[0.60, 0.30], [0.50, 0.25], [0.45, 0.20]];   // land, finished hole, mm

  // ---------- geometry against one foreign copper object ----------
  // every obstacle: {kind, layers:[...], label, net, near(x,y) -> {d, cx, cy}, seg(ax,ay,bx,by) -> distance}
  function closestOnPoly(x, y, poly) {
    let best = { d: Infinity, x: 0, y: 0 };
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const r = G.pointSeg(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
      if (r.d < best.d) best = r;
    }
    return best;
  }
  function makeObstacles(b, skipNet) {
    const obs = [];
    b.pads.forEach((p, i) => {
      if (p.net === skipNet && skipNet) return;
      const lay = p.layers.filter(l => /Cu$/.test(l) && l !== '*.Cu');
      if (p.layers.includes('*.Cu')) lay.push('F.Cu', 'B.Cu');
      const label = `${p.ref}.${p.num} pad`, net = p.net;
      if (p.poly.length) {
        const poly = p.poly;
        obs.push({ kind: 'pad', i, layers: lay, label, net, poly, bb: G.bbox(poly),
          near(x, y) { const c = closestOnPoly(x, y, poly); const ins = G.pointInPoly(x, y, poly); return { d: ins ? -c.d : c.d, cx: c.x, cy: c.y }; },
          seg(ax, ay, bx, by) {
            if (G.pointInPoly(ax, ay, poly) || G.pointInPoly(bx, by, poly)) return 0;
            let d = Infinity; for (let k = 0, j = poly.length - 1; k < poly.length; j = k++) d = Math.min(d, G.segSeg(ax, ay, bx, by, poly[j][0], poly[j][1], poly[k][0], poly[k][1]));
            return d;
          } });
      } else {
        const r = Math.max(p.w, p.h) / 2;
        obs.push(circleObs('pad', i, lay, label, net, p.x, p.y, r));
      }
    });
    b.tracks.forEach((t, i) => {
      if (t.net === skipNet && skipNet) return;
      const hw = t.w / 2;
      obs.push({ kind: 'track', i, layers: [t.layer], label: `${b.nets[t.net].name || 'no net'} track, ${t.layer}`, net: t.net,
        bb: [Math.min(t.x1, t.x2) - hw, Math.min(t.y1, t.y2) - hw, Math.max(t.x1, t.x2) + hw, Math.max(t.y1, t.y2) + hw],
        near(x, y) { const r = G.pointSeg(x, y, t.x1, t.y1, t.x2, t.y2), k = r.d > 1e-9 ? hw / r.d : 0; return { d: r.d - hw, cx: r.x + (x - r.x) * k, cy: r.y + (y - r.y) * k }; },
        seg(ax, ay, bx, by) { return Math.max(0, G.segSeg(ax, ay, bx, by, t.x1, t.y1, t.x2, t.y2) - hw); } });
    });
    b.vias.forEach((v, i) => {
      if (v.net === skipNet && skipNet) return;
      obs.push(circleObs('via', i, ['F.Cu', 'B.Cu', 'In1.Cu', 'In2.Cu'], `${b.nets[v.net].name || 'no net'} via`, v.net, v.x, v.y, v.d / 2));
    });
    obs.forEach(o => { o.name = b.nets[o.net] ? b.nets[o.net].name : ''; });
    return obs;
  }
  function circleObs(kind, i, layers, label, net, ox, oy, r) {
    return { kind, i, layers, label, net, circle: [ox, oy, r], bb: [ox - r, oy - r, ox + r, oy + r],
      near(x, y) { const d = Math.hypot(x - ox, y - oy), k = d > 1e-9 ? r / d : 0; return { d: d - r, cx: ox + (x - ox) * k, cy: oy + (y - oy) * k }; },
      seg(ax, ay, bx, by) { return Math.max(0, G.distPointSeg(ox, oy, ax, ay, bx, by) - r); } };
  }
  const bbDist = (bb, x, y) => Math.hypot(Math.max(bb[0] - x, 0, x - bb[2]), Math.max(bb[1] - y, 0, y - bb[3]));

  // ---------- scene: a real via and its two legs ----------
  const near0 = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by) < 0.005;
  // walk back from the via along same-net same-layer segments, through plain bends, up to ~1.4 mm
  function legChain(b, v, first) {
    const used = new Set([first]); let t = b.tracks[first];
    let [ex, ey] = near0(t.x1, t.y1, v.x, v.y) ? [t.x2, t.y2] : [t.x1, t.y1];
    let len = Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
    while (len < 1.4) {
      const onPad = b.pads.some(p => p.net === v.net && (p.poly.length ? G.pointInPoly(ex, ey, p.poly) : Math.hypot(p.x - ex, p.y - ey) < p.w / 2));
      if (onPad) break;
      const nxt = []; b.tracks.forEach((u, k) => { if (!used.has(k) && u.net === v.net && u.layer === t.layer && (near0(u.x1, u.y1, ex, ey) || near0(u.x2, u.y2, ex, ey))) nxt.push(k); });
      if (nxt.length !== 1 || b.vias.some(w => near0(w.x, w.y, ex, ey))) break;
      const k = nxt[0], u = b.tracks[k]; used.add(k); t = u;
      [ex, ey] = near0(u.x1, u.y1, ex, ey) ? [u.x2, u.y2] : [u.x1, u.y1]; len += Math.hypot(u.x2 - u.x1, u.y2 - u.y1);
    }
    return { used: [...used], ax: ex, ay: ey, layer: t.layer, w: t.w, len };
  }
  function candidates(b) {
    const out = [];
    const all = makeObstacles(b, 0);
    b.vias.forEach((v, vi) => {
      const net = b.nets[v.net]; if (!net || !net.intent || ['ground', 'power', 'nc'].includes(net.intent.kind)) return;
      const legs = []; b.tracks.forEach((t, k) => { if (t.net === v.net && (near0(t.x1, t.y1, v.x, v.y) || near0(t.x2, t.y2, v.x, v.y))) legs.push(k); });
      const fl = legs.filter(k => b.tracks[k].layer === 'F.Cu'), bl = legs.filter(k => b.tracks[k].layer !== 'F.Cu');
      if (fl.length !== 1 || bl.length !== 1) return;
      let dMin = Infinity, ex = (b.rules && b.rules.clearance) || 0.2;
      for (const o of all) { if (o.net === v.net || (o.kind === 'via' && o.i === vi)) continue; if (bbDist(o.bb, v.x, v.y) > 2) continue; dMin = Math.min(dMin, o.near(v.x, v.y).d); }
      const land = dMin - v.d / 2, web0 = dMin - (v.drill + PLATING) / 2 - DEF.web, drill = web0 - SCAN_T;
      if (land < ex - EPS || web0 < EPS) return;          // fails unshifted: not a near miss
      // prefer a clear robust fail of about 0.05 mm
      out.push({ vi, net: net.name, fl: fl[0], bl: bl[0], land, drill, score: drill <= -0.02 ? Math.abs(drill + 0.05) : 10 - drill });
    });
    out.sort((a, c) => a.score - c.score);
    return out;
  }

  function buildScene(page, idx, quick) {
    const src = page.src, s = page.state, cand = page.cands[idx % page.cands.length];
    const v = src.vias[cand.vi];
    const A = legChain(src, v, cand.fl), B = legChain(src, v, cand.bl);
    const removeT = new Set(A.used.concat(B.used));
    const b = page.board;
    b.tracks = src.tracks.filter((t, k) => !removeT.has(k)).map(t => Object.assign({}, t));
    b.vias = src.vias.filter((w, k) => k !== cand.vi).map(w => Object.assign({}, w));
    b.rev++;
    Object.assign(s, {
      cand, ci: idx % page.cands.length, net: v.net, netName: cand.net,
      A, B, orig: [v.x, v.y], vx: v.x, vy: v.y, land: v.d, hole: v.drill,
      obs: makeObstacles(b, v.net), trials: 0, history: [],
    });
    s.sizeIdx = VIA_SIZES.findIndex(z => Math.abs(z[0] - v.d) < 1e-6 && Math.abs(z[1] - v.drill) < 1e-6);
    if (s.sizeIdx < 0) { s.sizeIdx = 0; VIA_SIZES[0] = [v.d, v.drill]; }
    document.getElementById('via').value = String(s.sizeIdx);
    s.detour = null; s.detourKey = '';
    if (quick) return;
    frameScene(page);
    evaluate(page);
  }
  function frameScene(page) {
    // a 7 mm tall crop centred a little off the via, leaving the opposite quadrant for the loupe
    const s = page.state, h = 3.5, v = page.view; v.resize();
    const asp = v.w / Math.max(1, v.h), cx = s.vx + h * asp * 0.35, cy = s.vy - h * 0.3;
    v.fit([cx - h * asp, cy - h, cx + h * asp, cy + h], 0);
  }

  // ---------- evaluation ----------
  function params() {
    return {
      T: +document.getElementById('tol').value, web: +document.getElementById('web').value,
      ar: +document.getElementById('ar').value,
    };
  }
  /** all margins for a via at (x, y). Returns null-free record. */
  function analyse(page, x, y, P) {
    const s = page.state, b = page.board, clr = (b.rules && b.rules.clearance) || 0.2;
    const [Dl, Dh] = VIA_SIZES[s.sizeIdx], toolR = (Dh + PLATING) / 2;
    let drill = { d: Infinity }, land = { d: Infinity }, legA = { d: Infinity }, legB = { d: Infinity };
    const reach = Dl / 2 + 2, segBB = (L) => [Math.min(L.ax, x), Math.min(L.ay, y), Math.max(L.ax, x), Math.max(L.ay, y)];
    const bbA = segBB(s.A), bbB = segBB(s.B);
    for (const o of s.obs) {
      const near = bbDist(o.bb, x, y) < reach;
      if (near) {
        const r = o.near(x, y);
        if (r.d < drill.d) drill = { d: r.d, cx: r.cx, cy: r.cy, o };                     // drill hits every layer
        if ((o.layers.includes('F.Cu') || o.layers.includes(s.B.layer)) && r.d < land.d) land = { d: r.d, cx: r.cx, cy: r.cy, o };
      }
      if (o.layers.includes(s.A.layer) && boxesNear(o.bb, bbA, s.A.w / 2 + 1)) { const d = o.seg(s.A.ax, s.A.ay, x, y); if (d < legA.d) legA = { d, o }; }
      if (o.layers.includes(s.B.layer) && boxesNear(o.bb, bbB, s.B.w / 2 + 1)) { const d = o.seg(s.B.ax, s.B.ay, x, y); if (d < legB.d) legB = { d, o }; }
    }
    // nothing within reach (via dragged out into empty board or off it): fall back to a full scan
    if (!drill.o || !land.o) for (const o of s.obs) {
      const r = o.near(x, y);
      if (r.d < drill.d) drill = { d: r.d, cx: r.cx, cy: r.cy, o };
      if ((o.layers.includes('F.Cu') || o.layers.includes(s.B.layer)) && r.d < land.d) land = { d: r.d, cx: r.cx, cy: r.cy, o };
    }
    if (!drill.o) drill = { d: 99, cx: x + 99, cy: y, o: null };     // board with no foreign copper at all
    if (!land.o) land = { d: drill.d, cx: drill.cx, cy: drill.cy, o: drill.o };
    const legClr = Math.min(legA.d - s.A.w / 2, legB.d - s.B.w / 2);
    // adversarial displacement: toward the closest point of the limiting object, bounded by the distance to it
    const ux = drill.cx - x, uy = drill.cy - y, ul = Math.hypot(ux, uy) || 1;
    const disp = Math.min(P.T, Math.max(0, drill.d));
    return {
      x, y, clr, Dl, Dh, toolR,
      drill, land, legA, legB,
      web0: drill.d - toolR - P.web,                   // unshifted drill web margin
      drillMargin: drill.d - P.T - toolR - P.web,      // signed: robust web left in the worst corner of the disk
      landClr: land.d - Dl / 2,                          // nominal via land to foreign copper
      legClr, arReserve: (Dl - Dh) / 2 - P.T - P.ar,
      ghost: [x + ux / ul * disp, y + uy / ul * disp], disp, dir: [ux / ul, uy / ul],
      len: Math.hypot(x - s.A.ax, y - s.A.ay) + Math.hypot(x - s.B.ax, y - s.B.ay),
    };
  }
  const boxesNear = (a, b, m) => a[0] <= b[2] + m && b[0] <= a[2] + m && a[1] <= b[3] + m && b[1] <= a[3] + m;
  const verdictOf = (r) => {
    const nominal = r.landClr >= r.clr - EPS && r.legClr >= r.clr - EPS && r.web0 >= -EPS;
    const robust = nominal && r.drillMargin >= -EPS && r.arReserve >= -EPS;
    return robust ? 'robust' : nominal ? 'nominal' : 'fail';
  };

  // shortest robust spot: coarse grid, then refine. Cached on (T, web, ar, size).
  function findDetour(page, P) {
    const s = page.state, key = [P.T, P.web, P.ar, s.sizeIdx, s.ci].join(',');
    if (s.detourKey === key) return s.detour;
    // shortcut: shortest spot that passes nominally; detour: shortest spot with >= SPARE worst-case web margin
    const SPARE = 0.005, ok = { short: r => verdictOf(r) !== 'fail', detour: r => verdictOf(r) === 'robust' && r.drillMargin >= SPARE };
    const best = { short: null, detour: null };
    const [ox, oy] = s.orig;
    const scan = (cx, cy, R, step, k) => {
      for (let dx = -R; dx <= R + 1e-9; dx += step) for (let dy = -R; dy <= R + 1e-9; dy += step) {
        const r = analyse(page, cx + dx, cy + dy, P);
        for (const key of k) if (ok[key](r) && (!best[key] || r.len < best[key].len - 1e-9)) best[key] = r;
      }
    };
    scan(ox, oy, 2.0, 0.05, ['short', 'detour']);
    for (const key of ['short', 'detour']) if (best[key]) scan(best[key].x, best[key].y, 0.06, 0.005, [key]);
    s.shortcut = best.short; s.detour = best.detour; s.detourKey = key;
    return best.detour;
  }

  function evaluate(page) {
    const s = page.state, P = params();
    const r = s.res = analyse(page, s.vx, s.vy, P);
    s.verdict = verdictOf(r);
    s.kicad = analyse(page, s.orig[0], s.orig[1], P);
    findDetour(page, P);
    if (s.shortcut) s.shortcut = analyse(page, s.shortcut.x, s.shortcut.y, P);
    if (s.detour) s.detour = analyse(page, s.detour.x, s.detour.y, P);
    // family of misregistered drill positions: 32 points on the rim of the tolerance disk
    s.family = [];
    for (let k = 0; k < 32; k++) {
      const a = k / 32 * Math.PI * 2, gx = r.x + Math.cos(a) * P.T, gy = r.y + Math.sin(a) * P.T;
      let d = Infinity; for (const o of s.obs) { if (bbDist(o.bb, gx, gy) > r.toolR + P.web + 0.5) continue; d = Math.min(d, o.near(gx, gy).d); }
      s.family.push([gx, gy, d - r.toolR - P.web]);
    }
    const blind = document.getElementById('blind').checked;
    const hide = v => blind ? 'hidden' : v;
    setT(page, 'drill', blind ? 'hidden' : +r.drillMargin.toFixed(3));
    setT(page, 'land', +r.landClr.toFixed(3));
    setT(page, 'leg', isFinite(r.legClr) ? +r.legClr.toFixed(3) : '–');
    setT(page, 'ar', blind ? 'hidden' : +r.arReserve.toFixed(3));
    setT(page, 'len', +r.len.toFixed(3));
    page.set('lim', hide(r.drill.o ? `${r.drill.o.label}${r.drill.d > Dreach(r) ? ` (${r.drill.d.toFixed(2)} mm away)` : ''}` : 'no foreign copper'));
    page.set('verdict', hide(s.verdict === 'robust' ? 'Robust' : s.verdict === 'nominal' ? 'Nominal only' : 'Fails nominal'));
    page.set('trials', s.trials);
    renderTable(page, P, blind);
    renderLog(page);
  }
  const Dreach = r => r.Dl / 2 + 2;
  // strings (hidden, –) drop the unit so a tile never reads "hidden mm"; numbers keep it
  function setT(page, id, v) {
    const el = document.getElementById('tile-' + id), u = el && el.nextElementSibling;
    if (u) u.style.display = typeof v === 'number' ? '' : 'none';
    page.set(id, v);
  }

  // ---------- attempt log: loupe against blind ----------
  // One attempt = one scene in one condition. It starts on load, Next near miss, Reset or a Blind toggle,
  // and records trials (drag releases), trials to the first Robust release, the last margin and added length.
  const LOG = [];
  function startAttempt(page) {
    const s = page.state; if (!s.res && !s.A) return;
    s.trials = 0; s.history = [];
    s.attempt = { board: page.boardName, scene: s.ci + 1, cond: document.getElementById('blind').checked ? 'blind' : 'loupe', trials: 0, toRobust: null, margin: null, added: null };
  }
  function recordRelease(page) {
    const s = page.state, a = s.attempt; if (!a) return;
    if (!LOG.includes(a)) LOG.push(a);
    a.trials = s.trials; a.margin = s.res.drillMargin; a.added = s.res.len - s.kicad.len;
    if (a.toRobust === null && s.verdict === 'robust') a.toRobust = s.trials;
  }
  function renderLog(page) {
    const el = document.getElementById('attempts'); if (!el) return;
    if (!LOG.length) { el.innerHTML = '<p class="rl-note">Attempt log: empty. Each scene and condition (loupe or blind) is one row once you release a drag.</p>'; return; }
    const blind = document.getElementById('blind').checked, cur = page.state.attempt;
    const mean = c => { const xs = LOG.filter(a => a.cond === c && a.toRobust !== null).map(a => a.toRobust), n = LOG.filter(a => a.cond === c).length;
      return n ? `${xs.length}/${n} reached Robust${xs.length ? `, mean ${(xs.reduce((u, v) => u + v, 0) / xs.length).toFixed(1)} trials` : ''}` : 'no attempts'; };
    el.innerHTML = `<table class="rl-cmp"><thead><tr><th>Scene</th><th>Mode</th><th>Trials</th><th>To robust</th><th>Margin, mm</th><th>Added, mm</th></tr></thead><tbody>
      ${LOG.map(a => { const hideIt = blind && a === cur; return `<tr><td>${a.board} ${a.scene}</td><td>${a.cond}</td><td class="ax-n">${a.trials}</td>
        <td class="ax-n">${hideIt ? '·' : a.toRobust === null ? 'not yet' : a.toRobust}</td><td class="ax-n">${hideIt ? '·' : a.margin.toFixed(3)}</td><td class="ax-n">${a.added.toFixed(2)}</td></tr>`; }).join('')}
      </tbody></table><p class="rl-note">Loupe: ${mean('loupe')}. Blind: ${blind ? 'hidden until you untick Blind (reveal)' : mean('blind')}. Use each scene once per condition: a scene you have seen with the loupe is no longer blind.</p>`;
  }

  function renderTable(page, P, blind) {
    const s = page.state, el = document.getElementById('cmp'); if (!el) return;
    const row = (name, r, extra) => {
      if (!r) return `<tr><td>${name}</td><td colspan="4" class="muted">${name === 'Detour' && s.res && s.res.arReserve < -EPS ? 'ring reserve negative at this T: no position can pass' : 'no passing spot within 2 mm'}</td></tr>`;
      const v = verdictOf(r), c = v === 'robust' ? GOOD : v === 'nominal' ? WARN : BAD;
      return `<tr${extra || ''}><td>${name}</td><td class="ax-n">${r.len.toFixed(2)}</td><td class="ax-n">${r.landClr.toFixed(3)}</td>
        <td class="ax-n">${blind ? '·' : r.drillMargin.toFixed(3)}</td><td><span style="color:${blind ? MUTED : c}">■</span> ${blind ? '·' : v}</td></tr>`;
    };
    el.innerHTML = `<table class="rl-cmp"><thead><tr><th></th><th>Len, mm</th><th>Land clr, mm</th><th>Web margin, mm</th><th>Verdict</th></tr></thead><tbody>
      ${row('Yours', s.res)}${row('KiCad via', s.kicad)}${blind ? '<tr><td>Shortcut</td><td colspan="4" class="muted">hidden in blind mode</td></tr>' : row('Shortcut', s.shortcut)}${blind ? '<tr><td>Detour</td><td colspan="4" class="muted">hidden in blind mode</td></tr>' : row('Detour', s.detour)}</tbody></table>`;
  }

  // ---------- drawing ----------
  function drawScene(page, ctx, view, opts) {
    const s = page.state, r = s.res, b = page.board, P = params(), blind = document.getElementById('blind').checked;
    // foreign copper in two muted layer tones so the limiting object and the live via read first
    view.board(ctx); LAB.draw.outline(ctx, view, b);
    const own = OWN, fc = (net, layer) => net === s.net ? own : layer === 'F.Cu' ? COPPER_F : COPPER_B;
    LAB.draw.tracks(ctx, view, b, { color: t => fc(t.net, t.layer) });
    LAB.draw.vias(ctx, view, b, { color: v => fc(v.net, 'F.Cu') });
    LAB.draw.pads(ctx, view, b, { color: p => fc(p.net, p.layers.includes('F.Cu') ? 'F.Cu' : 'B.Cu') });
    if (!opts.loupe) LAB.draw.footprints(ctx, view, b, {});
    // our net: the fixed remainder is already drawn; draw the two live legs
    ctx.lineCap = 'round';
    const legCol = (leg) => leg.d - (leg === r.legA ? s.A.w : s.B.w) / 2 < r.clr - EPS ? BAD : OWN;
    ctx.globalAlpha = 0.55; ctx.strokeStyle = legCol(r.legB); ctx.lineWidth = s.B.w; ctx.setLineDash([view.px(5), view.px(3)]);
    ctx.beginPath(); ctx.moveTo(s.B.ax, s.B.ay); ctx.lineTo(r.x, r.y); ctx.stroke(); ctx.setLineDash([]);
    ctx.globalAlpha = 0.95; ctx.strokeStyle = legCol(r.legA); ctx.lineWidth = s.A.w;
    ctx.beginPath(); ctx.moveTo(s.A.ax, s.A.ay); ctx.lineTo(r.x, r.y); ctx.stroke(); ctx.globalAlpha = 1;
    // anchors
    for (const L of [s.A, s.B]) { ctx.strokeStyle = MUTED; ctx.lineWidth = view.px(1.2); ctx.beginPath(); ctx.rect(L.ax - view.px(4), L.ay - view.px(4), view.px(8), view.px(8)); ctx.stroke(); }
    // shortcut position marker
    ctx.strokeStyle = MUTED; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(2), view.px(3)]);
    ctx.beginPath(); ctx.arc(s.orig[0], s.orig[1], r.Dl / 2, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    if (!blind && s.detour && opts.loupe !== true) {
      ctx.strokeStyle = GOOD; ctx.globalAlpha = 0.7; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(2), view.px(3)]);
      ctx.beginPath(); ctx.arc(s.detour.x, s.detour.y, r.Dl / 2, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    // land, drawn as the via
    const landBad = r.landClr < r.clr - EPS;
    ctx.globalAlpha = opts.loupe ? 0.6 : 1; ctx.fillStyle = landBad ? BAD : LAB.ACCENT; ctx.beginPath(); ctx.arc(r.x, r.y, r.Dl / 2, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1; ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(r.x, r.y, r.Dh / 2, 0, Math.PI * 2); ctx.fill();
    if (blind) return;
    // limiting object outline
    const o = r.drill.o || {}; ctx.strokeStyle = s.verdict === 'robust' ? GOOD : BAD; ctx.lineWidth = view.px(2);
    ctx.beginPath(); if (o.poly) LAB.draw.polyPath(ctx, o.poly); else if (o.circle) ctx.arc(o.circle[0], o.circle[1], o.circle[2], 0, Math.PI * 2);
    else if (o.kind === 'track') { const t = b.tracks[o.i]; ctx.lineWidth = t.w + view.px(3); ctx.globalAlpha = 0.5; ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); }
    ctx.stroke(); ctx.globalAlpha = 1;
    // swept drill disk: tool radius + tolerance
    ctx.fillStyle = 'rgba(216,219,224,0.10)'; ctx.beginPath(); ctx.arc(r.x, r.y, r.toolR + P.T, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(216,219,224,0.55)'; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(3), view.px(3)]);
    ctx.beginPath(); ctx.arc(r.x, r.y, r.toolR + P.T, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(r.x, r.y, r.toolR + P.T + P.web, 0, Math.PI * 2); ctx.globalAlpha = 0.35; ctx.stroke(); ctx.globalAlpha = 1; ctx.setLineDash([]);
    // the family: drill-center positions on the rim of the tolerance disk, colored by their own web margin
    if (opts.loupe) for (const [gx, gy, m] of s.family) {
      ctx.fillStyle = m >= 0 ? GOOD : BAD; ctx.beginPath(); ctx.arc(gx, gy, view.px(2.2), 0, Math.PI * 2); ctx.fill();
    }
    if (document.getElementById('ghost').checked) {
      const [gx, gy] = r.ghost, ok = r.drillMargin >= 0;
      ctx.strokeStyle = ok ? GOOD : BAD; ctx.lineWidth = view.px(1.8);
      ctx.beginPath(); ctx.arc(gx, gy, r.toolR, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 0.25; ctx.fillStyle = ok ? GOOD : BAD; ctx.fill(); ctx.globalAlpha = 1;
      // displacement arrow and the web gap to the limiting copper
      ctx.lineWidth = view.px(1.5); ctx.beginPath(); ctx.moveTo(r.x, r.y); ctx.lineTo(gx, gy); ctx.stroke();
      const ex = gx + r.dir[0] * r.toolR, ey = gy + r.dir[1] * r.toolR;
      ctx.strokeStyle = WARN; ctx.setLineDash([view.px(2), view.px(2)]);
      ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(r.drill.cx, r.drill.cy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = WARN; ctx.beginPath(); ctx.arc(r.drill.cx, r.drill.cy, view.px(2.5), 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawLoupe(page, ctx, view) {
    const s = page.state, r = s.res, P = params();
    const size = Math.min(380, view.h * 0.52, view.w * 0.42), [vsx, vsy] = view.toScreen(r.x, r.y);
    const x0 = vsx > view.w / 2 ? 14 : view.w - size - 14, y0 = vsy > view.h / 2 ? 14 : view.h - size - 34;
    const lv = Object.create(LAB.View.prototype);
    Object.assign(lv, { canvas: view.canvas, ctx, dpr: view.dpr, w: size, h: size });
    const span = 2 * (Math.max(r.toolR + P.T + P.web, Math.min(r.drill.d, 0.8)) + 0.12);
    lv.scale = size / span; lv.ox = x0 + size / 2 - r.x * lv.scale; lv.oy = y0 + size / 2 - r.y * lv.scale;
    view.screen(ctx);
    ctx.fillStyle = '#101112'; ctx.fillRect(x0, y0, size, size);
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, size, size); ctx.clip();
    drawScene(page, ctx, lv, { loupe: true });
    ctx.restore();
    view.screen(ctx);
    ctx.strokeStyle = '#3a3f45'; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, size - 1, size - 1);
    ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x0, y0 + 9); ctx.lineTo(x0, y0); ctx.lineTo(x0 + 9, y0); ctx.stroke();
    ctx.fillStyle = 'rgba(16,17,18,0.88)'; ctx.fillRect(x0 + 1, y0 + 1, size - 2, 20); ctx.fillRect(x0 + 1, y0 + size - 40, size - 2, 39);
    ctx.font = "500 10px 'Roboto Mono', monospace"; ctx.fillStyle = MUTED; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(`LOUPE ×${(lv.scale / view.scale).toFixed(1)} · ${span.toFixed(2)} mm across`, x0 + 8, y0 + 6);
    ctx.textAlign = 'right'; ctx.fillStyle = COPPER_F; ctx.fillText('■ F.Cu', x0 + size - 100, y0 + 6);
    ctx.fillStyle = '#5f86bd'; ctx.fillText('■ B.Cu', x0 + size - 50, y0 + 6); ctx.fillStyle = OWN; ctx.fillText('■ net', x0 + size - 8, y0 + 6); ctx.textAlign = 'left';
    const blind = document.getElementById('blind').checked;
    if (!blind) {
      const ok = r.drillMargin >= 0;
      ctx.fillStyle = ok ? GOOD : BAD; ctx.font = "700 12px 'Roboto Mono', monospace"; ctx.textBaseline = 'bottom';
      ctx.fillText(`worst-case web margin ${r.drillMargin >= 0 ? '+' : ''}${r.drillMargin.toFixed(3)} mm`, x0 + 8, y0 + size - 22);
      ctx.fillStyle = MUTED; ctx.font = "10px 'Roboto Mono', monospace";
      const deg = (Math.atan2(-r.dir[1], r.dir[0]) * 180 / Math.PI + 360) % 360;
      ctx.fillText(`shift ${r.disp.toFixed(3)} mm at ${deg.toFixed(0)}° → ${r.drill.o ? r.drill.o.label : 'no foreign copper'}`, x0 + 8, y0 + size - 8);
    } else {
      ctx.fillStyle = MUTED; ctx.font = "10px 'Roboto Mono', monospace"; ctx.textBaseline = 'bottom';
      ctx.fillText('blind placement: tolerance answer hidden', x0 + 8, y0 + size - 8);
    }
    // where the loupe looks, on the main view
    const [sx, sy] = view.toScreen(r.x, r.y), half = span / 2 * view.scale;
    ctx.strokeStyle = 'rgba(226,104,60,0.6)'; ctx.lineWidth = 1; ctx.strokeRect(sx - half, sy - half, half * 2, half * 2);
  }

  // ---------- page ----------
  const controls = `
    <label>Registration tolerance T <span><span id="tolv">0.100</span> mm</span></label>
    <input type="range" id="tol" min="0" max="0.200" step="0.005" value="0.100">
    <label>Required hole-to-copper web <span><span id="webv">0.250</span> mm</span></label>
    <input type="range" id="web" min="0.10" max="0.35" step="0.01" value="0.25">
    <label>Min annular ring after shift <span><span id="arv">0.030</span> mm</span></label>
    <input type="range" id="ar" min="0" max="0.15" step="0.005" value="0.03">
    <label>Via land / finished hole <select id="via">${VIA_SIZES.map((z, i) => `<option value="${i}">${z[0].toFixed(2)} / ${z[1].toFixed(2)} mm</option>`).join('')}</select></label>
    <label><span><input type="checkbox" id="ghost" checked> Worst-case ghost</span></label>
    <label><span><input type="checkbox" id="blind"> Blind placement (hide the answer, count trials)</span></label>
    <div class="rl-btns">
      <button class="ax-btn" id="b-kicad">KiCad via</button>
      <button class="ax-btn" id="b-short">Shortcut</button>
      <button class="ax-btn" id="b-detour">Detour</button>
      <button class="ax-btn" id="b-next">Next near miss</button>
    </div>
    <div id="cmp"></div>
    <div id="attempts"></div>
    <p class="rl-note" id="scene-note"></p>`;

  const page = LAB.page({
    num: '21', title: 'Registration loupe', stream: 'E wildcard', board: 'esp32s3', boards: ['esp32s3', 'motor'],
    idea: 'Place a layer-change via while the whole disk of possible drill positions is checked against the real copper around it. The worst corner of the fab\'s registration tolerance becomes a ghost drill you can pull away from the copper.',
    assumption: 'With the loupe visible, Alex moves a via and its two legs into a corridor that stays clear for every drill displacement within T in fewer trial placements than blind.',
    tryThis: [
      'On load a real KiCad via passes nominally (land clearance and unshifted web OK) but its worst-case drill eats the web (red ghost). Drag anywhere to move the via; watch the ghost swing to the new limiting copper.',
      'Scrub T from 0 to 0.2 mm: the verdict flips from robust to nominal-only. Press Shortcut, then Detour: the table shows the route length the tolerance costs.',
      'Tick Blind placement, press Next near miss, place the via by eye until you think it is robust, untick to reveal. The attempt log below the table puts trials-to-Robust blind beside the same count with the loupe.',
    ],
    faked: [
      'One two-layer transition: the real via and up to 1.4 mm of each attached leg are removed; the legs become straight F.Cu and B.Cu segments from their real anchor points (squares) to your via. Route length = sum of the two straight legs, mm.',
      'Worst-case web margin, mm = d − T − r<sub>tool</sub> − web<sub>req</sub> (unshifted margin = d − r<sub>tool</sub> − web<sub>req</sub>, part of the nominal check), with d the distance from the via center to the closest foreign copper on any layer, r<sub>tool</sub> = (finished hole + 0.10 mm plating allowance) / 2 (study assumption). Negative = the worst-placed drill leaves less than the required web.',
      'Worst-case ghost: the drill center shifted toward the closest point of the limiting copper, by min(T, d). This is the exact worst case for a disk: no fixed compass direction. The 32 dots in the loupe are rim positions colored by their own web.',
      'Land clearance, mm = d − land/2 over F.Cu and the leg layer (nominal, no shift), against the board rule 0.20 mm. Leg clearance = min distance from each straight leg to foreign copper on its layer, minus half its width.',
      'Annular ring reserve, mm = (land − hole)/2 − T − AR<sub>min</sub>. The ring is position-independent; T, AR<sub>min</sub> and the via size move it.',
      'Pad bodies are the exported KiCad pad polygons (roundrect corners flattened to segments); circle pads are circles; tracks are capsules; foreign vias are their land circles on every layer. Zones and inner-layer pours are ignored (pours clear themselves). Hole-to-hole spacing is not checked.',
      'Trials = drag releases in this attempt; To robust = the release on which the verdict first read Robust (blind attempts are scored on reveal); Added = route length minus the KiCad via\'s straight-leg length, mm. An attempt is one scene in one mode; it restarts on Next near miss, a Blind toggle or Reset. Scenes are few (esp32s3 2, motor 4), so a seen scene is not blind again.',
      'If the via is dragged further than 2.3 mm from any foreign copper, the limiter falls back to a full-board scan and its tile shows the distance.',
      'Thresholds are study values, each a slider: web 0.25 mm, AR 0.03 mm, T 0.10 mm. The tolerance disk bounds the shift and assigns no probability. No stackup, etch, yield or full DRC.',
      'Shortcut = shortest spot (sum of straight legs) that passes nominally; Detour = shortest spot whose worst-case web margin is at least +0.005 mm. Both from a 0.05 mm grid within 2 mm of the KiCad via, refined to 0.005 mm, recomputed when T, web, AR or via size change.',
    ],
    tiles: [
      { id: 'drill', label: 'Worst-case web margin', unit: 'mm', digits: 3 },
      { id: 'land', label: 'Land clearance', unit: 'mm', digits: 3 },
      { id: 'leg', label: 'Leg clearance', unit: 'mm', digits: 3 },
      { id: 'ar', label: 'Ring reserve', unit: 'mm', digits: 3 },
      { id: 'len', label: 'Route length', unit: 'mm', digits: 3 },
      { id: 'verdict', label: 'Verdict' },
      { id: 'lim', label: 'Limiting copper' },
      { id: 'trials', label: 'Trials', digits: 0 },
    ],
    controls,
    hint: 'drag anywhere: place the via · right-drag: pan · wheel: zoom',
    onBoard(p) {
      p.src = LAB.loadBoard(p.boardName);
      const all = candidates(p.src), P = params();
      // keep only true near misses once the legs are straightened: nominal pass, robust fail at the KiCad spot
      p.cands = all.filter((c, i) => { p.cands = all; p.state = {}; buildScene(p, i, true); return verdictOf(analyse(p, p.state.vx, p.state.vy, P)) === 'nominal'; });
      p.nearMiss = p.cands.length > 0;
      if (!p.cands.length) p.cands = all;
      p.state = {};
      if (!p.cands.length) { p.state.none = true; return; }
      // seed with the best-ranked near miss that also has a robust spot nearby
      for (let i = 0; i < Math.min(6, p.cands.length); i++) { p.state = {}; buildScene(p, i); if (p.state.detour) break; }
      if (!p.state.detour) { p.state = {}; buildScene(p, 0); }
      startAttempt(p);
      noteScene(p);
    },
    onReset(p) { document.getElementById('blind').checked = false; document.getElementById('ghost').checked = true; LOG.length = 0; document.getElementById('tol').value = String(DEF.T); document.getElementById('web').value = String(DEF.web); document.getElementById('ar').value = String(DEF.ar); syncLabels(); p.reload(); },
    drag: {
      down(p, pt) { if (!p.state.res) return false; p.state.vx = pt.x; p.state.vy = pt.y; evaluate(p); return true; },
      move(p, pt) { p.state.vx = pt.x; p.state.vy = pt.y; evaluate(p); },
      up(p) { p.state.trials++; p.state.history.push([p.state.vx, p.state.vy, p.state.verdict]); evaluate(p); recordRelease(p); renderLog(p); },
    },
    hover(p, pt) {
      const s = p.state; if (!s.obs) return;
      let best = null; for (const o of s.obs) { if (bbDist(o.bb, pt.x, pt.y) > 0.05) continue; const r = o.near(pt.x, pt.y); if (r.d <= 0.02 && (!best || r.d < best.d)) best = { d: r.d, o }; }
      if (best) p.tip(`${best.o.label} · ${best.o.layers.filter(l => l === 'F.Cu' || l === 'B.Cu').join('/') || best.o.layers[0]}`, pt.px, pt.py); else p.tip(null);
    },
    draw(p, ctx, view) {
      if (!p.state.res) { LAB.draw.board(ctx, view, p.board); return; }
      drawScene(p, ctx, view, {});
      drawLoupe(p, ctx, view);
    },
  });

  function syncLabels() {
    document.getElementById('tolv').textContent = (+document.getElementById('tol').value).toFixed(3);
    document.getElementById('webv').textContent = (+document.getElementById('web').value).toFixed(3);
    document.getElementById('arv').textContent = (+document.getElementById('ar').value).toFixed(3);
  }
  function noteScene(p) {
    const s = p.state, el = document.getElementById('scene-note'); if (!el) return;
    el.textContent = (p.nearMiss ? '' : 'No via on this board is a nominal-pass, robust-fail near miss at these thresholds; showing the closest call. ') + `Scene ${s.ci + 1} of ${p.cands.length}: net ${s.netName}, KiCad via at (${s.orig[0].toFixed(2)}, ${s.orig[1].toFixed(2)}) mm, legs on ${s.A.layer} and ${s.B.layer}. Near misses are vias that pass the land rule and unshifted web but lose web at T = ${SCAN_T} mm.`;
  }
  ['tol', 'web', 'ar'].forEach(id => document.getElementById(id).addEventListener('input', () => { syncLabels(); if (page.state.res) evaluate(page); }));
  document.getElementById('ghost').addEventListener('change', () => { if (page.state.res) evaluate(page); });
  // toggling Blind starts a new attempt on the same scene, so the log keeps the two conditions apart
  document.getElementById('blind').addEventListener('change', () => { if (page.state.res) { startAttempt(page); evaluate(page); } });
  document.getElementById('via').addEventListener('change', e => { page.state.sizeIdx = +e.target.value; evaluate(page); });
  document.getElementById('b-kicad').addEventListener('click', () => { const s = page.state; s.vx = s.orig[0]; s.vy = s.orig[1]; evaluate(page); });
  document.getElementById('b-short').addEventListener('click', () => { const s = page.state; if (!s.shortcut) return; s.vx = s.shortcut.x; s.vy = s.shortcut.y; evaluate(page); });
  document.getElementById('b-detour').addEventListener('click', () => { const s = page.state; if (document.getElementById('blind').checked || !s.detour) return; s.vx = s.detour.x; s.vy = s.detour.y; evaluate(page); });
  document.getElementById('b-next').addEventListener('click', () => {
    const p = page, ci = (p.state.ci || 0) + 1; p.board = LAB.loadBoard(p.boardName);
    p.state = {}; buildScene(p, ci); startAttempt(p); noteScene(p); evaluate(p);
  });
  // bring the controls up under the Idea panel so Blind and the buttons start above the fold
  { const cp = document.getElementById('blind').closest('.ax-panel'), side = cp && cp.parentElement;
    if (side && side.children[1] && side.children[1] !== cp) side.insertBefore(cp, side.children[1]); }
  syncLabels();
  if (page.state.res) evaluate(page);

  // tiny styles for the comparison table
  const st = document.createElement('style');
  st.textContent = `.rl-cmp{width:100%;border-collapse:collapse;font-family:var(--ax-font-mono);font-size:11px}
    .rl-cmp th{text-transform:uppercase;font-weight:500;color:var(--ax-muted);text-align:right;padding:3px 4px;border-bottom:1px solid var(--ax-grid)}
    .rl-cmp th:first-child,.rl-cmp td:first-child{text-align:left}.rl-cmp td{padding:3px 4px;border-bottom:1px solid var(--ax-grid);text-align:right}
    .rl-cmp td:last-child{text-align:left;white-space:nowrap}.rl-cmp tr:hover td{background:rgba(226,104,60,0.06)}.rl-cmp .muted{color:var(--ax-muted);text-align:left}
    .rl-btns{display:flex;gap:6px;flex-wrap:wrap}.rl-note{color:var(--ax-muted);font-size:11px;margin:0}
    .lab-side .lab-controls select{font-family:var(--ax-font-mono);background:var(--ax-bg,#141516);color:var(--ax-ink);border:1px solid var(--ax-grid)}`;
  document.head.appendChild(st);

  // for scripted checks
  window.RL21 = { analyse: (x, y) => analyse(page, x, y, params()), state: () => page.state, log: () => LOG };
})();
