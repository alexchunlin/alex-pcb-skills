/* 08 uncross: place parts by crossing count. Drag a part: the board is tinted with the crossing count you would get
   by dropping it at each spot. Model in uncross-model.js (global UNX). */
(function () {
  'use strict';
  const U = window.UNX;
  const FRONT = '#e03a2f', BACK = '#3d78ff', INK = '#e4e1d8', MUTED = '#8a877e', ACC = LAB.ACCENT, CRIT = '#ff5a4a';
  let shuffleN = 0;            // shuffles since Reset / board change; seeds are 1000 + n so the sequence repeats
  let includePlanes = false;
  let K = 1;                   // landscape and hint score = crossings + K x foreign-pad hits
  const score = e => e.cross + K * e.over;
  const fmtS = v => Number.isInteger(v) ? String(v) : v.toFixed(1);
  // locks per board, by ref; mounting holes (H*) and connectors (J*) start locked since their position is mechanical
  const locks = {};
  function lockSet(page, fresh) {
    const n = page.boardName;
    if (!locks[n] || fresh) locks[n] = new Set(page.board.footprints.map(f => f.ref).filter(r => /^[HJ]\d/.test(r)));
    return locks[n];
  }
  const isLocked = (page, fi) => lockSet(page).has(page.board.footprints[fi].ref);

  // ---------- measure ----------
  function measure(page, final) {
    const s = page.state, b = page.board;
    const conns = U.connections(b, s.nets);
    const pairs = U.crossPairs(conns);
    const asg = U.assign(b, conns, pairs, s.forced);
    s.conns = conns; s.pairs = pairs; s.asg = asg;
    s.resSet = new Set(asg.residual);
    s.ovl = U.overlaps(b);
    s.ovlFp = new Set(); s.ovl.forEach(([i, j]) => { s.ovlFp.add(i); s.ovlFp.add(j); });
    // over-pads is the slowest term; on big boards it updates on drop only
    if (final || conns.length <= 80 || !s.over) s.over = U.overPads(b, conns);
    const r = asg.residual.length;
    page.set('cross', pairs.length);
    page.set('layers', pairs.length === 0 ? '1' : r === 0 ? '2' : `2 + ${r} hop${r > 1 ? 's' : ''}`);
    page.set('via', asg.vias);
    page.set('len', U.length(conns));
    page.set('over', s.over.length);
    page.set('ovl', s.ovl.length);
    const R = s.real;
    sub('cross', `shipped: ${R.cross} · change ${fmtD(pairs.length - R.cross)}`);
    sub('layers', r ? `${r} same-layer crossing${r > 1 ? 's' : ''} left` : pairs.length ? 'graph two-colours' : 'no crossings');
    sub('via', `shipped board: ${R.vias} vias · this estimate there: ${R.viaEst}`);
    sub('len', `shipped: ${R.len.toFixed(1)} mm`);
    sub('over', `shipped: ${R.over}${conns.length > 80 ? ' · updates on drop' : ''}`);
    sub('ovl', `shipped: ${R.ovl}`);
    s.dirty = false;
  }
  const fmtD = d => (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d);
  function sub(id, text) {
    const el = document.getElementById('tile-' + id); if (!el) return;
    const t = el.closest('.ax-tile').querySelector('.ax-sub'); if (t && t.textContent !== text) t.textContent = text;
  }
  function realNumbers(page) {
    const b = LAB.loadBoard(page.boardName), nets = page.state.nets;
    const conns = U.connections(b, nets), pairs = U.crossPairs(conns), asg = U.assign(b, conns, pairs);
    page.state.real = { cross: pairs.length, vias: U.realVias(b, nets), viaEst: asg.vias, len: U.length(conns),
      over: U.overPads(b, conns).length, ovl: U.overlaps(b).length, resid: asg.residual.length };
  }

  // ---------- landscape ----------
  function fpCentre(f) { return [(f.bbox[0] + f.bbox[2]) / 2, (f.bbox[1] + f.bbox[3]) / 2]; }
  function startLandscape(page, fi) {
    const b = page.board, s = page.state, f = b.footprints[fi];
    const ctx = U.moveContext(b, s.nets, fi);
    const bb = b.bbox, W = bb[2] - bb[0], H = bb[3] - bb[1];
    const target = b.footprints.length > 30 ? 34 : 40;   // coarser on big boards
    const cs = Math.max(W, H) / target, nx = Math.ceil(W / cs), ny = Math.ceil(H / cs);
    const vals = new Float32Array(nx * ny).fill(NaN), inside = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = bb[0] + (i + 0.5) * cs, y = bb[1] + (j + 0.5) * cs;
      inside[j * nx + i] = U.pip(x, y, b.outline) ? 1 : 0;
    }
    const c = fpCentre(f);
    // legal drop: the held part's courtyard, moved so its bbox centre sits on the cell, stays inside the outline
    // (bbox corners) and overlaps no other same-side courtyard
    const legal = new Uint8Array(nx * ny), others = b.footprints.filter((g, gi) => gi !== fi && g.side === f.side);
    for (let k = 0; k < nx * ny; k++) {
      if (!inside[k]) continue;
      const i = k % nx, j = (k / nx) | 0, dx = bb[0] + (i + 0.5) * cs - c[0], dy = bb[1] + (j + 0.5) * cs - c[1];
      const x0 = f.bbox[0] + dx, y0 = f.bbox[1] + dy, x1 = f.bbox[2] + dx, y1 = f.bbox[3] + dy;
      if (![[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(q => U.pip(q[0], q[1], b.outline))) continue;
      let ok = true;
      for (const g of others) {
        if (x0 >= g.bbox[2] || g.bbox[0] >= x1 || y0 >= g.bbox[3] || g.bbox[1] >= y1) continue;
        if (U.polysOverlap(f.courtyard.map(q => [q[0] + dx, q[1] + dy]), g.courtyard)) { ok = false; break; }
      }
      legal[k] = ok ? 1 : 0;
    }
    // visit cells coarse-to-fine (stride 4, 2, 1) so a partial landscape already covers the board
    const order = [], seen = new Uint8Array(nx * ny);
    for (const st of [4, 2, 1]) for (let j = 0; j < ny; j += st) for (let i = 0; i < nx; i += st) { const k = j * nx + i; if (!seen[k] && legal[k]) { seen[k] = 1; order.push(k); } }
    s.land = { fi, ctx, nx, ny, cs, x0: bb[0], y0: bb[1], vals, order, inside, legal, next: 0, cx: c[0], cy: c[1],
      px: new Float64Array(f.pads.length), py: new Float64Array(f.pads.length), min: Infinity, max: -Infinity, minK: -1, rot: f.rot };
    s.dial = null;
  }
  function stepLandscape(page, budgetMs) {
    const L = page.state.land; if (!L || L.next >= L.order.length) return;
    const t0 = performance.now();
    while (L.next < L.order.length && performance.now() - t0 < budgetMs) {
      for (let n = 0; n < 8 && L.next < L.order.length; n++) {
        const k = L.order[L.next++], i = k % L.nx, j = (k / L.nx) | 0;
        const x = L.x0 + (i + 0.5) * L.cs, y = L.y0 + (j + 0.5) * L.cs;
        U.placed(L.ctx, 0, x - L.cx, y - L.cy, L.px, L.py);
        L.vals[k] = score(U.evalWith(L.ctx, L.px, L.py, 0));
        const v = L.vals[k];   // float32-rounded, so ties compare exactly
        if (v < L.min || (v === L.min && dist2Cell(L, k) < dist2Cell(L, L.minK))) { L.min = v; L.minK = k; }
        if (v > L.max) L.max = v;
      }
    }
  }
  function dist2Cell(L, k) { if (k < 0) return Infinity; const i = k % L.nx, j = (k / L.nx) | 0, x = L.x0 + (i + 0.5) * L.cs, y = L.y0 + (j + 0.5) * L.cs; return (x - L.cx) ** 2 + (y - L.cy) ** 2; }
  /** crossings for the held part at its current position, at each of 4 rotations */
  function dial(page) {
    const L = page.state.land; if (!L) return;
    const f = page.board.footprints[L.fi];
    // ctx base = pads at pick-up/rotation time; current shift = origin moved since
    const dx = f.x - L.ctx.ox, dy = f.y - L.ctx.oy, out = [];
    for (let k = 0; k < 4; k++) { U.placed(L.ctx, k, dx, dy, L.px, L.py); out.push(U.evalWith(L.ctx, L.px, L.py, k)); }
    page.state.dial = out;
  }
  /** why the part's current placement is an illegal drop ('' when legal): bbox corner off the outline, or courtyard overlap */
  function illegalWhy(page, fi) {
    const b = page.board, f = b.footprints[fi], q = f.bbox;
    if (![[q[0], q[1]], [q[2], q[1]], [q[2], q[3]], [q[0], q[3]]].every(p => U.pip(p[0], p[1], b.outline))) return 'off the outline';
    const hit = b.footprints.filter((g, gi) => gi !== fi && g.side === f.side && !(q[0] >= g.bbox[2] || g.bbox[0] >= q[2] || q[1] >= g.bbox[3] || g.bbox[1] >= q[3]) && U.polysOverlap(f.courtyard, g.courtyard));
    return hit.length ? 'overlaps ' + hit.map(g => g.ref).join(', ') : '';
  }
  function snapLegal(page) { const s = page.state, f = page.board.footprints[s.held]; if (!illegalWhy(page, s.held)) s.lastLegal = { x: f.x, y: f.y, rot: f.rot }; }
  function rotateHeld(page, fi, dir) {
    LAB.rotateFootprint(page.board, fi, dir > 0 ? 90 : -90);
    const s = page.state;
    if (s.held === fi) { startLandscape(page, fi); dial(page); snapLegal(page); }
    s.dirty = true;
  }

  // ---------- shuffle / hint ----------
  function shuffle(page) {
    const b = page.board, rnd = U.rng(1000 + shuffleN++), bb = b.bbox;
    page.reload();   // start from the real placement so shuffle n is the same every time
    const B = page.board;
    // biggest parts first; each takes the first random spot whose bbox clears the parts already placed on its side,
    // else the spot with the least bbox overlap
    const area = f => (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]);
    const order = B.footprints.map((f, i) => i).sort((i, j) => area(B.footprints[j]) - area(B.footprints[i]));
    const placed = B.footprints.filter((f, fi) => isLocked(page, fi));
    for (const fi of order) {
      if (isLocked(page, fi)) continue;
      const f = B.footprints[fi];
      LAB.rotateFootprint(B, fi, 90 * Math.floor(rnd() * 4));
      const w = f.bbox[2] - f.bbox[0], h = f.bbox[3] - f.bbox[1];
      let best = null;
      for (let t = 0; t < 80; t++) {
        const x = bb[0] + w / 2 + rnd() * Math.max(0, bb[2] - bb[0] - w), y = bb[1] + h / 2 + rnd() * Math.max(0, bb[3] - bb[1] - h);
        if (!U.pip(x, y, B.outline)) continue;
        let ov = 0;
        for (const g of placed) if (g.side === f.side) {
          const ox = Math.min(x + w / 2, g.bbox[2]) - Math.max(x - w / 2, g.bbox[0]), oy = Math.min(y + h / 2, g.bbox[3]) - Math.max(y - h / 2, g.bbox[1]);
          if (ox > 0 && oy > 0) ov += ox * oy;
        }
        if (!best || ov < best.ov) best = { x, y, ov };
        if (ov === 0) break;
      }
      if (best) { const c = fpCentre(f); LAB.moveFootprint(B, fi, best.x - c[0], best.y - c[1]); }
      placed.push(f);
    }
    page.state.note = `Shuffle #${shuffleN} (seed ${1000 + shuffleN - 1}). Real placement restores.`;
    measure(page, true);
    void b;
  }
  /** greedy hint as a chunked job: try every part x 4 rotations x coarse grid, apply the best single move */
  function hintStart(page, btn) {
    const s = page.state, b = page.board;
    if (s.hint) return;
    const cand = [];
    b.footprints.forEach((f, fi) => { if (!isLocked(page, fi) && f.pads.some(pi => s.nets.includes(b.pads[pi].net))) cand.push(fi); });
    const bb = b.bbox, W = bb[2] - bb[0], H = bb[3] - bb[1], cs = Math.max(W, H) / (b.footprints.length > 30 ? 16 : 22);
    const cells = [];
    for (let y = bb[1] + cs / 2; y < bb[3]; y += cs) for (let x = bb[0] + cs / 2; x < bb[2]; x += cs) if (U.pip(x, y, b.outline)) cells.push([x, y]);
    const over0 = U.overPads(b, s.conns).length;
    s.hint = { cand, ci: 0, cells, best: null, cur: s.pairs.length, curOver: over0, curScore: s.pairs.length + K * over0, curLen: U.length(s.conns), btn };
    if (window.axBusy) window.axBusy(btn, true, 'Searching');
  }
  function hintStep(page, budgetMs) {
    const s = page.state, H = s.hint; if (!H) return;
    const b = page.board, t0 = performance.now();
    while (H.ci < H.cand.length && performance.now() - t0 < budgetMs) {
      const fi = H.cand[H.ci++], f = b.footprints[fi], ctx = U.moveContext(b, s.nets, fi);
      const px = new Float64Array(f.pads.length), py = new Float64Array(f.pads.length);
      const others = b.footprints.filter((g, gi) => gi !== fi && g.side === f.side).map(g => g.bbox);
      for (let k = 0; k < 4; k++) {
        // bbox of the part rotated k*90 about its origin, relative to the origin
        const r = k * Math.PI / 2, c = Math.round(Math.cos(r)), sn = Math.round(Math.sin(r));
        const pts = f.courtyard.map(p => [(p[0] - f.x) * c - (p[1] - f.y) * sn, (p[0] - f.x) * sn + (p[1] - f.y) * c]);
        const rb = LAB.geom.bbox(pts), rcx = (rb[0] + rb[2]) / 2, rcy = (rb[1] + rb[3]) / 2;
        for (const [x, y] of H.cells) {
          const ox = x - rcx, oy = y - rcy;   // origin so that the rotated bbox centre lands on the cell
          const x0 = ox + rb[0], y0 = oy + rb[1], x1 = ox + rb[2], y1 = oy + rb[3];
          if (![[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(q => U.pip(q[0], q[1], b.outline))) continue;
          if (others.some(o => !(x0 >= o[2] || o[0] >= x1 || y0 >= o[3] || o[1] >= y1))) continue;
          U.placed(ctx, k, ox - f.x, oy - f.y, px, py);
          const e = U.evalWith(ctx, px, py, k), sc = score(e);
          const better = !H.best || sc < H.best.score || (sc === H.best.score && e.len < H.best.len);
          if (better) H.best = { fi, k, ox, oy, score: sc, cross: e.cross, over: e.over, len: e.len, baseLen: U.length(s.conns.filter(cn => ctx.aff.includes(cn.net))) };
        }
      }
    }
    if (H.ci >= H.cand.length) {
      const B = H.best; s.hint = null;
      if (window.axBusy) window.axBusy(H.btn, false);
      if (B && (B.score < H.curScore - 1e-9 || (B.score === H.curScore && B.len < B.baseLen - 0.5))) {
        const f = b.footprints[B.fi], from = fpCentre(f);
        if (B.k) LAB.rotateFootprint(b, B.fi, 90 * B.k);
        LAB.moveFootprint(b, B.fi, B.ox - f.x, B.oy - f.y);
        s.hintArrow = { from, to: fpCentre(f), t: 2.5, fi: B.fi };
        s.note = `Hint moved ${f.ref}${B.k ? ' and turned it ' + 90 * B.k + '°' : ''}: score ${fmtS(H.curScore)} → ${fmtS(B.score)} (crossings ${H.cur} → ${B.cross}, pad hits ${H.curOver} → ${B.over}).`;
        s.hints = (s.hints || 0) + 1;
      } else s.note = `Hint: no single move or turn of one unlocked part lowers score ${fmtS(H.curScore)} (bboxes may not overlap).`;
      measure(page, true);
    }
  }

  // ---------- conflict graph panel ----------
  /** two columns: front connections left, back right; only connections that cross something.
      Front-back crossings are grey lines across the middle; same-layer leftovers are accent arcs inside a column. */
  function drawGraph(page) {
    const cv = document.getElementById('ux-graph'); if (!cv) return;
    const s = page.state, b = page.board; if (!s.conns) return;
    const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = 180;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + 'px'; }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const deg = new Int32Array(s.conns.length); s.pairs.forEach(p => { deg[p.i]++; deg[p.j]++; });
    const cols = [[], []];
    s.conns.forEach((c, i) => { if (deg[i]) cols[s.asg.layer[i]].push(i); });
    // order each column by net name, then position, so a net's connections sit together
    const nm = i => b.nets[s.conns[i].net].name;
    cols.forEach(cl => cl.sort((i, j) => nm(i) < nm(j) ? -1 : nm(i) > nm(j) ? 1 : (s.conns[i].ay + s.conns[i].by) - (s.conns[j].ay + s.conns[j].by)));
    const top = 20, bot = h - 8, X = [Math.round(w * 0.36), Math.round(w * 0.64)], pos = new Map();
    cols.forEach((cl, k) => cl.forEach((i, n) => pos.set(i, [X[k], cl.length === 1 ? (top + bot) / 2 : top + (bot - top) * n / (cl.length - 1)])));
    s.gnodes = [...pos.entries()].map(([i, p]) => ({ i, x: p[0], y: p[1] }));
    g.font = "500 9px 'Roboto Mono', monospace"; g.textBaseline = 'middle';
    g.fillStyle = MUTED; g.textAlign = 'center';
    g.fillText(`FRONT ${cols[0].length}`, X[0], 8); g.fillText(`BACK ${cols[1].length}`, X[1], 8);
    const hv = s.hoverConn;
    // front-back crossings: resolved by the layer split
    s.pairs.forEach((p, k) => {
      if (s.resSet.has(k)) return;
      const a = pos.get(p.i), c = pos.get(p.j), on = hv === p.i || hv === p.j;
      g.strokeStyle = on ? INK : 'rgba(228,225,216,0.2)'; g.lineWidth = on ? 1.4 : 1;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(c[0], c[1]); g.stroke();
    });
    // same-layer leftovers: arcs bulging into the gap from their column, each one a forced hop
    s.pairs.forEach((p, k) => {
      if (!s.resSet.has(k)) return;
      const a = pos.get(p.i), c = pos.get(p.j), dir = a[0] === X[0] ? 1 : -1, bulge = Math.min((X[1] - X[0]) * 0.8, 10 + Math.abs(c[1] - a[1]) * 0.35);
      g.strokeStyle = ACC; g.lineWidth = hv === p.i || hv === p.j ? 2.4 : 1.6;
      g.beginPath(); g.moveTo(a[0], a[1]); g.quadraticCurveTo(a[0] + dir * bulge, (a[1] + c[1]) / 2, c[0], c[1]); g.stroke();
    });
    const step = Math.min(cols[0].length > 1 ? (bot - top) / (cols[0].length - 1) : 99, cols[1].length > 1 ? (bot - top) / (cols[1].length - 1) : 99);
    for (const n of s.gnodes) {
      const c = s.conns[n.i], back = s.asg.layer[n.i] === 1, on = n.i === hv, r = on ? 4 : 2.6;
      g.fillStyle = back ? BACK : FRONT; g.fillRect(n.x - r, n.y - r, 2 * r, 2 * r);
      if (s.forced.has(U.connKey(c))) { g.strokeStyle = INK; g.lineWidth = 1; g.strokeRect(n.x - r - 1.5, n.y - r - 1.5, 2 * r + 3, 2 * r + 3); }
      if (step >= 8.5 || on) {
        g.fillStyle = on ? ACC : MUTED; g.textAlign = back ? 'left' : 'right';
        g.fillText(b.nets[c.net].name, n.x + (back ? 7 : -7), n.y);
      }
    }
    const cap = document.getElementById('ux-graph-cap');
    const iso = s.conns.length - s.gnodes.length, r = s.asg.residual.length;
    const txt = `${s.gnodes.length} connections that cross something (${iso} that cross nothing omitted) · ${s.pairs.length - r} crossings resolved by the split · ${r} same-layer hop${r === 1 ? '' : 's'}${step < 8.5 ? ' · hover a node for its net' : ''}`;
    if (cap.textContent !== txt) cap.textContent = txt;
  }

  // ---------- board drawing ----------
  function nearestConn(page, pt, px) {
    const s = page.state; if (!s.conns) return -1; let best = -1, bd = page.view.px(px);
    s.conns.forEach((c, i) => { const d = LAB.geom.distPointSeg(pt.x, pt.y, c.ax, c.ay, c.bx, c.by); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  function draw(page, ctx, view) {
    const s = page.state, b = page.board;
    view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    // landscape cells under the board art
    const L = s.land;
    if (L && s.held >= 0) {
      const span = Math.max(1, L.max - L.min);
      for (let k = 0; k < L.vals.length; k++) {
        const v = L.vals[k]; if (v !== v) continue;
        const i = k % L.nx, j = (k / L.nx) | 0, t = (v - L.min) / span;
        // one sequential ramp: dark (few crossings) to light (many)
        ctx.fillStyle = `hsl(32, ${(30 + 25 * t).toFixed(0)}%, ${(9 + 58 * t).toFixed(1)}%)`;
        ctx.globalAlpha = 0.62;
        ctx.fillRect(L.x0 + i * L.cs, L.y0 + j * L.cs, L.cs + view.px(0.6), L.cs + view.px(0.6));
      }
      ctx.globalAlpha = 1;
      // illegal drops (courtyard would overlap a part or leave the outline): untinted, hatched
      ctx.strokeStyle = 'rgba(138,135,126,0.35)'; ctx.lineWidth = view.px(1); ctx.beginPath();
      for (let k = 0; k < L.vals.length; k++) {
        if (!L.inside[k] || L.legal[k]) continue;
        const x = L.x0 + (k % L.nx) * L.cs, y = L.y0 + ((k / L.nx) | 0) * L.cs;
        ctx.moveTo(x, y + L.cs); ctx.lineTo(x + L.cs, y);
      }
      ctx.stroke();
    }
    // pads neutral so the layer colours of the connections read
    const heldPads = s.held >= 0 ? new Set(b.footprints[s.held].pads) : null;
    LAB.draw.pads(ctx, view, b, { color: (p, i) => heldPads && heldPads.has(i) ? '#d8c9a8' : p.drill ? '#9a968c' : '#6f6c66' });
    // courtyards, overlaps in red
    b.footprints.forEach((f, i) => {
      if (!s.ovlFp || !s.ovlFp.has(i)) return;
      ctx.beginPath(); LAB.draw.polyPath(ctx, f.courtyard); ctx.fillStyle = 'rgba(255,90,74,0.18)'; ctx.fill();
      ctx.strokeStyle = CRIT; ctx.lineWidth = view.px(1.4); ctx.stroke();
    });
    LAB.draw.footprints(ctx, view, b, { selected: s.held >= 0 ? s.held : -1, hover: s.hover, labels: true });
    // lock glyph at the top-right of each locked part
    view.screen(ctx);
    b.footprints.forEach((f, i) => {
      if (!isLocked(page, i)) return;
      const [x, y] = view.toScreen(f.bbox[2], f.bbox[1]);
      ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(x - 13, y + 1, 12, 13);
      ctx.strokeStyle = MUTED; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(x - 7, y + 6, 2.6, Math.PI, 0); ctx.stroke();
      ctx.fillStyle = MUTED; ctx.fillRect(x - 11, y + 6, 8, 6);
    });
    view.board(ctx);
    // connections: solid front, dashed back
    if (s.conns) {
      ctx.lineCap = 'round';
      s.conns.forEach((c, i) => {
        const back = s.asg.layer[i] === 1, forced = s.forced.has(U.connKey(c)), hov = i === s.hoverConn;
        ctx.strokeStyle = back ? BACK : FRONT; ctx.lineWidth = view.px(hov ? 3 : forced ? 2.4 : 1.6);
        ctx.setLineDash(back ? [view.px(5), view.px(4)] : []);
        ctx.beginPath(); ctx.moveTo(c.ax, c.ay); ctx.lineTo(c.bx, c.by); ctx.stroke();
      });
      ctx.setLineDash([]);
      // crossing marks: one per crossing; same-layer leftovers in accent
      const r = view.px(3.5);
      s.pairs.forEach((p, k) => {
        const res = s.resSet.has(k);
        ctx.strokeStyle = res ? ACC : INK; ctx.lineWidth = view.px(res ? 2.2 : 1.5);
        ctx.beginPath(); ctx.moveTo(p.x - r, p.y - r); ctx.lineTo(p.x + r, p.y + r); ctx.moveTo(p.x + r, p.y - r); ctx.lineTo(p.x - r, p.y + r); ctx.stroke();
        if (res) { ctx.beginPath(); ctx.arc(p.x, p.y, r * 1.7, 0, Math.PI * 2); ctx.stroke(); }
      });
    }
    // overlay in screen space
    view.screen(ctx);
    ctx.font = "11px 'Roboto Mono', monospace"; ctx.textBaseline = 'middle';
    if (L && s.held >= 0) {
      if (L.minK >= 0) {
        const i = L.minK % L.nx, j = (L.minK / L.nx) | 0;
        const [sx, sy] = view.toScreen(L.x0 + i * L.cs, L.y0 + j * L.cs), cw = L.cs * view.scale;
        // outline the whole region of cells that tie the minimum
        ctx.strokeStyle = ACC; ctx.lineWidth = 2; ctx.beginPath();
        const isMin = (ii, jj) => ii >= 0 && jj >= 0 && ii < L.nx && jj < L.ny && L.vals[jj * L.nx + ii] === L.min;
        for (let jj = 0; jj < L.ny; jj++) for (let ii = 0; ii < L.nx; ii++) {
          if (!isMin(ii, jj)) continue;
          const [ax, ay] = view.toScreen(L.x0 + ii * L.cs, L.y0 + jj * L.cs), bx = ax + cw, by = ay + cw;
          if (!isMin(ii, jj - 1)) { ctx.moveTo(ax, ay); ctx.lineTo(bx, ay); }
          if (!isMin(ii, jj + 1)) { ctx.moveTo(ax, by); ctx.lineTo(bx, by); }
          if (!isMin(ii - 1, jj)) { ctx.moveTo(ax, ay); ctx.lineTo(ax, by); }
          if (!isMin(ii + 1, jj)) { ctx.moveTo(bx, ay); ctx.lineTo(bx, by); }
        }
        ctx.stroke();
        const lbl = `best ${fmtS(L.min)} · shipped ${fmtS(s.real.cross + K * s.real.over)}`; ctx.font = "bold 11px 'Roboto Mono', monospace";
        const tw = ctx.measureText(lbl).width; ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(sx + cw + 4, sy + cw / 2 - 8, tw + 8, 16);
        ctx.fillStyle = ACC; ctx.textAlign = 'left'; ctx.fillText(lbl, sx + cw + 8, sy + cw / 2);
      }
      // legend
      const lx = 12, ly = 12, lw = 150;
      ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(lx - 6, ly - 6, 490, 66);
      for (let q = 0; q < lw; q++) { const t = q / lw; ctx.fillStyle = `hsl(32, ${(30 + 25 * t).toFixed(0)}%, ${(9 + 58 * t).toFixed(1)}%)`; ctx.fillRect(lx + q, ly + 16, 1, 10); }
      ctx.fillStyle = INK; ctx.textAlign = 'left'; ctx.font = "10px 'Roboto Mono', monospace";
      ctx.fillText(`SCORE IF ${b.footprints[s.held].ref} DROPS HERE`, lx, ly + 4);
      ctx.fillText(`${L.min === Infinity ? '–' : fmtS(L.min)} best`, lx, ly + 38);
      ctx.fillStyle = ACC; ctx.font = "bold 11px 'Roboto Mono', monospace"; ctx.fillText(s.dial ? `score here ${fmtS(score(s.dial[0]))} · best ${L.min === Infinity ? '–' : fmtS(L.min)} · shipped ${fmtS(s.real.cross + K * s.real.over)}` : '', lx + lw + 50, ly + 21); ctx.fillStyle = INK; ctx.font = "10px 'Roboto Mono', monospace";
      ctx.textAlign = 'right'; ctx.fillText(`${L.max === -Infinity ? '–' : fmtS(L.max)}`, lx + lw, ly + 38);
      ctx.textAlign = 'left'; ctx.fillStyle = MUTED; ctx.fillText(`score = crossings + ${K.toFixed(1)} × foreign-pad hits · hatched: illegal drop`, lx, ly + 52);
      const pct = L.order.length ? Math.round(100 * L.next / L.order.length) : 100;
      ctx.textAlign = 'left'; ctx.fillStyle = MUTED; ctx.fillText(pct < 100 ? `${pct}%` : 'done', lx + lw + 8, ly + 21);
      // rotation dial around the held part: counts for each 90° turn
      const f = b.footprints[s.held];
      if (s.dial) {
        const [cx, cy] = view.toScreen(f.x, f.y), rr = Math.max(28, 0.5 * Math.hypot(f.bbox[2] - f.bbox[0], f.bbox[3] - f.bbox[1]) * view.scale + 16);
        const pos = [[0, -1], [1, 0], [0, 1], [-1, 0]];
        for (let k = 0; k < 4; k++) {
          const ang = ((f.rot + 90 * k) % 360 + 360) % 360, cur = k === 0;
          const t = `${ang}° ${fmtS(score(s.dial[k]))}`;
          ctx.font = cur ? "bold 12px 'Roboto Mono', monospace" : "10px 'Roboto Mono', monospace";
          const tw = ctx.measureText(t).width;
          const x = Math.max(tw / 2 + 6, Math.min(view.w - tw / 2 - 6, cx + pos[k][0] * rr)), y = Math.max(12, Math.min(view.h - 24, cy + pos[k][1] * rr)); ctx.fillStyle = 'rgba(14,15,16,0.88)'; ctx.fillRect(x - tw / 2 - 4, y - 9, tw + 8, 18);
          if (cur) { ctx.strokeStyle = ACC; ctx.lineWidth = 1; ctx.strokeRect(x - tw / 2 - 4, y - 9, tw + 8, 18); }
          ctx.fillStyle = cur ? ACC : (score(s.dial[k]) < score(s.dial[0]) ? INK : MUTED); ctx.textAlign = 'center'; ctx.fillText(t, x, y);
        }
      }
      // count under the cursor
      if (page.mouse && s.dial) {
        const d = s.dial[0], t = `score ${fmtS(score(d))} here = ${d.cross} crossings + ${K.toFixed(1)} × ${d.over} pad hits`; ctx.font = "bold 12px 'Roboto Mono', monospace"; ctx.textAlign = 'left';
        const tw = ctx.measureText(t).width; ctx.fillStyle = 'rgba(14,15,16,0.88)'; ctx.fillRect(page.mouse.px + 14, page.mouse.py + 12, tw + 10, 18);
        ctx.fillStyle = ACC; ctx.fillText(t, page.mouse.px + 19, page.mouse.py + 21);
      }
    } else {
      // layer legend
      const lx = 12, ly = 14;
      ctx.fillStyle = 'rgba(14,15,16,0.8)'; ctx.fillRect(lx - 6, ly - 8, 380, 20);
      ctx.lineWidth = 2; ctx.strokeStyle = FRONT; ctx.beginPath(); ctx.moveTo(lx, ly + 2); ctx.lineTo(lx + 22, ly + 2); ctx.stroke();
      ctx.fillStyle = INK; ctx.textAlign = 'left'; ctx.font = "10px 'Roboto Mono', monospace"; ctx.fillText('FRONT', lx + 28, ly + 2);
      ctx.strokeStyle = BACK; ctx.setLineDash([5, 4]); ctx.beginPath(); ctx.moveTo(lx + 78, ly + 2); ctx.lineTo(lx + 100, ly + 2); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillText('BACK', lx + 106, ly + 2);
      ctx.strokeStyle = INK; ctx.lineWidth = 1.5; const mx = lx + 152, my = ly + 2;
      ctx.beginPath(); ctx.moveTo(mx - 4, my - 4); ctx.lineTo(mx + 4, my + 4); ctx.moveTo(mx + 4, my - 4); ctx.lineTo(mx - 4, my + 4); ctx.stroke();
      ctx.fillText('CROSSING', mx + 9, my);
      ctx.strokeStyle = ACC; const nx = mx + 82; ctx.beginPath(); ctx.arc(nx, my, 5, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = ACC; ctx.fillText('SAME LAYER', nx + 9, my);
    }
    // hint arrow
    if (s.hintArrow) {
      const A = s.hintArrow, [x1, y1] = view.toScreen(A.from[0], A.from[1]), [x2, y2] = view.toScreen(A.to[0], A.to[1]);
      ctx.globalAlpha = Math.min(1, A.t); ctx.strokeStyle = ACC; ctx.lineWidth = 2; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
      const a = Math.atan2(y2 - y1, x2 - x1); ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - 9 * Math.cos(a - 0.4), y2 - 9 * Math.sin(a - 0.4)); ctx.lineTo(x2 - 9 * Math.cos(a + 0.4), y2 - 9 * Math.sin(a + 0.4)); ctx.closePath(); ctx.fillStyle = ACC; ctx.fill();
      ctx.globalAlpha = 1;
    }
    drawGraph(page);
    const note = document.getElementById('ux-note'); const nt = s.note || '';
    if (note && note.textContent !== nt) note.textContent = nt;
  }

  // ---------- page ----------
  const page = LAB.page({
    num: '08', title: 'Uncross', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'Before routing, the crossing graph decides the board: two-colouring it is the layer assignment, and what will not two-colour is vias nobody can avoid. Placement becomes a puzzle with a score.',
    assumption: 'Crossing count, shown live with its landscape, is a good enough objective to place by: a placement driven to low crossings is one you would accept. Second question, answered no: at the shipped placements the two-colour via estimate is 3 against 8 real vias (qwiic), 76 against 45 (esp32s3) and 20 against 14 (motor), so it does not predict the real count. Straight lines over-count crossings around dense pin fans, real routes bend round pads instead, and real vias also serve reasons other than crossings (escapes, stitching, plane drops).',
    tryThis: ['Drag U1: the board tints with the score you would get by dropping it there (hatched cells are illegal drops). Drop it on the darkest cell (orange outline).',
      'While holding, press R or roll the wheel to turn it; the four numbers around the part are the counts at each angle.',
      'Click a ratsnest line to force it to the other layer (click again to release) and watch the via estimate. Shuffle, then try to beat Hint.'],
    faked: [
      'Connections are straight lines of a per-net minimum spanning tree (Prim) over pad centres. Real traces bend around pads, so the topological crossing number is lower than this count, and another tree order can cross less.',
      'Plane nets are left out by default: ground-kind nets and any net with a zone (name-based <code>intent</code> guess plus zones). Toggle below.',
      '<b>Crossings</b> = pairs of connections of different nets whose segments properly cross (touching does not count), pairs.',
      '<b>Landscape score</b> = crossings + k × foreign-pad hits (k slider, default 1), for the held part at its current angle with its bbox centre moved to each cell centre; also used by the rotation dial, the "here" label and Hint. The Crossings tile stays pure crossings. Only nets touching the part are re-treed; the rest are a constant. ~40 cells across (34 on big boards), recomputed on pick-up and on turn. A cell is legal when the moved courtyard\'s bbox corners are inside the outline and the courtyard polygon overlaps no other same-side courtyard; illegal cells are hatched and never chosen as best.',
      '<b>Layers needed</b>: 1 if no crossings, 2 if the crossing graph two-colours, else "2 + r hops" with r same-layer crossings left after BFS colouring and local flips. Heuristic, not a proven minimum.',
      '<b>Via estimate</b> = distinct SMD pads reached by a connection on the other side (through-hole pads cost 0) + 2 × r. Each graph component takes the flip with fewer vias. Ignores whether a via fits.',
      '<b>Real board vias</b> = vias in the KiCad file on the same nets as the connections.',
      '<b>Over foreign pads</b> = (connection, pad of another net) pairs where the segment touches the pad polygon, hits. On boards with more than 80 connections it updates on drop.',
      '<b>Courtyard overlaps</b> = pairs of same-side courtyard polygons that intersect, pairs. Parts may overlap; they are drawn red.',
      '<b>Hint</b>: greedy, tries every unlocked part × 4 angles × a ~22-cell grid with the bbox corners inside the outline and not overlapping other same-side bboxes, and applies the single move that lowers the landscape score most (ties: shorter ratsnest). Locked parts are skipped by Hint and Shuffle. Dragging is clamped so the part bbox stays inside the outline bounding box.',
      'No routing space check: zero crossings does not mean routable. Shipped tracks, vias and zones are hidden since they would not follow the parts.'],
    tiles: [
      { id: 'cross', label: 'Crossings', unit: 'pairs', digits: 0, sub: ' ' },
      { id: 'layers', label: 'Layers needed', sub: ' ' },
      { id: 'via', label: 'Via estimate', unit: 'vias', digits: 0, sub: ' ' },
      { id: 'len', label: 'Ratsnest length', unit: 'mm', digits: 1, sub: ' ' },
      { id: 'over', label: 'Over foreign pads', unit: 'hits', digits: 0, sub: ' ' },
      { id: 'ovl', label: 'Courtyard overlaps', unit: 'pairs', digits: 0, sub: ' ' },
    ],
    controls: `
      <canvas id="ux-graph"></canvas>
      <div class="ux-cap" id="ux-graph-cap"></div>
      <div class="ux-cap">Left column front, right column back; a square per connection, labelled with its net. Grey line = crossing resolved by putting the two on different layers. Orange arc = same-layer crossing left, a forced hop (about 2 vias). Outlined = forced by a click. Hover a node to find it on the board.</div>
      <label class="ux-check"><span>Include plane nets (GND, zones)</span><input type="checkbox" id="ux-planes"></label>`,
    hint: 'drag a part · R/wheel: turn · L: lock (H*, J* start locked: mechanical) · click line: flip layer · right-drag: pan',
    onBoard(page) {
      const s = page.state;
      s.held = -1; s.hover = -1; s.hoverConn = -1; s.forced = new Map(); s.land = null;
      s.nets = U.activeNets(page.board, includePlanes);
      realNumbers(page);
      measure(page, true);
    },
    onReset(page) { shuffleN = 0; delete locks[page.boardName]; page.reload(); page.state.note = 'Reset: real placement, shuffle sequence restarted.'; },
    frame(page, dt) {
      const s = page.state;
      if (s.dirty) { measure(page, false); if (s.held >= 0) dial(page); }
      stepLandscape(page, 6);
      hintStep(page, 12);
      if (s.hintArrow) { s.hintArrow.t -= dt; if (s.hintArrow.t <= 0) s.hintArrow = null; }
    },
    draw,
    drag: {
      down(page, pt) {
        const s = page.state, fi = LAB.hit.footprint(page.board, pt.x, pt.y);
        if (fi >= 0 && isLocked(page, fi)) { s.note = `${page.board.footprints[fi].ref} is locked (mechanical). Hover and press L to unlock.`; return true; }
        if (fi >= 0) {
          s.held = fi; s.last = pt; s.note = ''; { const f0 = page.board.footprints[fi]; s.pickup = { x: f0.x, y: f0.y, rot: f0.rot }; s.lastLegal = null; snapLegal(page); } { const c = fpCentre(page.board.footprints[fi]); s.grab = [pt.x - c[0], pt.y - c[1]]; }
          startLandscape(page, fi); dial(page); page.tip(null);
          return true;
        }
        const ci = nearestConn(page, pt, 6);
        if (ci >= 0) {
          const c = s.conns[ci], key = U.connKey(c), cur = s.forced.get(key);
          if (cur == null) s.forced.set(key, s.asg.layer[ci] ? 0 : 1); else s.forced.delete(key);
          const st = s.forced.get(key);
          s.note = `${page.board.nets[c.net].name} ${page.board.pads[c.a].ref}–${page.board.pads[c.b].ref}: ${st == null ? 'auto' : st ? 'forced back' : 'forced front'}.`;
          measure(page, true);
          return true;
        }
        return false;
      },
      move(page, pt) {
        const s = page.state; if (s.held < 0) return;
        // clamp so the part's bbox stays inside the outline's bounding box
        const b = page.board, f = b.footprints[s.held], c = fpCentre(f), hw = (f.bbox[2] - f.bbox[0]) / 2, hh = (f.bbox[3] - f.bbox[1]) / 2;
        let tx = pt.x - s.grab[0], ty = pt.y - s.grab[1];
        const cx = Math.max(b.bbox[0] + hw, Math.min(b.bbox[2] - hw, tx)), cy = Math.max(b.bbox[1] + hh, Math.min(b.bbox[3] - hh, ty));
        const clamped = Math.abs(cx - tx) > 0.05 || Math.abs(cy - ty) > 0.05;
        s.note = clamped ? `${f.ref} held at the board edge.` : (s.note && /board edge/.test(s.note) ? '' : s.note);
        if (Math.abs(cx - c[0]) > 1e-9 || Math.abs(cy - c[1]) > 1e-9) { LAB.moveFootprint(b, s.held, cx - c[0], cy - c[1]); s.dirty = true; }
        s.last = pt; snapLegal(page);
      },
      up(page) {
        const s = page.state;
        if (s.held >= 0) {
          // an illegal drop goes back to the last legal spot of this drag (else the pick-up spot)
          const why = illegalWhy(page, s.held);
          if (why) {
            const b = page.board, f = b.footprints[s.held], to = s.lastLegal || s.pickup;
            const dr = ((to.rot - f.rot) % 360 + 360) % 360; if (dr) LAB.rotateFootprint(b, s.held, dr);
            LAB.moveFootprint(b, s.held, to.x - f.x, to.y - f.y);
            s.note = `illegal drop: ${why}, returned.`;
          }
          s.held = -1; s.land = null; s.dial = null; measure(page, true);
        }
      },
    },
    hover(page, pt) {
      const s = page.state; s.hover = LAB.hit.footprint(page.board, pt.x, pt.y);
      s.hoverConn = s.hover >= 0 ? -1 : nearestConn(page, pt, 6);
      if (s.hover >= 0) {
        const f = page.board.footprints[s.hover];
        page.tip(`${f.ref} · ${f.value} · ${isLocked(page, s.hover) ? 'locked · L: unlock' : 'drag to place · R or shift-wheel: turn · L: lock'}`, pt.px, pt.py);
      } else if (s.hoverConn >= 0) {
        const c = s.conns[s.hoverConn], n = s.pairs.filter(p => p.i === s.hoverConn || p.j === s.hoverConn).length;
        const st = s.forced.get(U.connKey(c));
        page.tip(`${page.board.nets[c.net].name} · ${c.len.toFixed(1)} mm · ${n} crossings · ${s.asg.layer[s.hoverConn] ? 'back' : 'front'}${st != null ? ' (forced)' : ''} · click: flip layer`, pt.px, pt.py);
      } else page.tip(null);
    },
  });

  // put Controls (with the conflict graph) at the top of the side panel, above the prose
  { const cp = document.getElementById('lab-controls').closest('section'); cp.querySelector('h2').textContent = 'Conflict graph';
    const tb = document.createElement('div'); tb.className = 'ux-toolbar';
    tb.innerHTML = `<div class="ux-btns"><button class="ax-btn primary" id="ux-hint" data-fx="sparks">Hint: best move</button>
      <button class="ax-btn" id="ux-shuffle">Shuffle</button><button class="ax-btn" id="ux-real">Real placement</button></div>
      <label class="ux-k" title="Landscape, dial and Hint score; the Crossings tile stays pure crossings">landscape and hint score: crossings + k × foreign-pad hits · k <input type="range" id="ux-k" min="0" max="2" step="0.1" value="1"> <span id="ux-kv">1.0</span></label>
      <div class="ux-note" id="ux-note"></div>`;
    document.getElementById('lab-stage').appendChild(tb); }
  // graph hover <-> board highlight
  { const cv = document.getElementById('ux-graph');
    cv.addEventListener('mousemove', e => {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; let best = -1, bd = 7;
      for (const n of page.state.gnodes || []) { const d = Math.hypot(n.x - x, n.y - y); if (d < bd) { bd = d; best = n.i; } }
      page.state.hoverConn = best;
      if (best >= 0) { const c = page.state.conns[best]; cv.title = `${page.board.nets[c.net].name} ${page.board.pads[c.a].ref}–${page.board.pads[c.b].ref}`; }
    });
    cv.addEventListener('mouseleave', () => { page.state.hoverConn = -1; }); }

  // wheel: turn the held part (or shift-wheel over a hovered part); otherwise the kit zooms
  let wheelAcc = 0, wheelT = 0;
  page.canvas.parentElement.addEventListener('wheel', e => {
    const s = page.state, fi = s.held >= 0 ? s.held : (e.shiftKey ? s.hover : -1);
    if (fi < 0 || isLocked(page, fi)) return;
    e.preventDefault(); e.stopPropagation();
    wheelAcc += e.deltaY || e.deltaX; const now = performance.now();
    if (Math.abs(wheelAcc) >= 40 && now - wheelT > 160) { rotateHeld(page, fi, wheelAcc > 0 ? 1 : -1); wheelAcc = 0; wheelT = now; }
  }, { capture: true, passive: false });
  window.addEventListener('keydown', e => {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if ((e.key === 'l' || e.key === 'L') && page.state.hover >= 0 && page.state.held < 0) {
      const L = lockSet(page), ref = page.board.footprints[page.state.hover].ref;
      if (L.has(ref)) L.delete(ref); else L.add(ref);
      page.state.note = `${ref} ${L.has(ref) ? 'locked' : 'unlocked'}.`; return;
    }
    if (e.key !== 'r' && e.key !== 'R') return;
    const s = page.state, fi = s.held >= 0 ? s.held : s.hover; if (fi < 0 || isLocked(page, fi)) return;
    rotateHeld(page, fi, e.shiftKey ? -1 : 1);
  });
  document.getElementById('ux-k').addEventListener('input', e => { K = +e.target.value; document.getElementById('ux-kv').textContent = K.toFixed(1); });
  document.getElementById('ux-shuffle').addEventListener('click', () => shuffle(page));
  document.getElementById('ux-real').addEventListener('click', () => { page.reload(); page.state.note = 'Real placement restored.'; });
  const hb = document.getElementById('ux-hint'); hb.addEventListener('click', () => hintStart(page, hb));
  document.getElementById('ux-planes').addEventListener('change', e => { includePlanes = e.target.checked; page.reload(); });
  const sel = document.getElementById('lab-board'); if (sel) sel.addEventListener('change', () => { shuffleN = 0; });
})();
