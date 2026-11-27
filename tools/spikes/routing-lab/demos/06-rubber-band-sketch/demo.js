// 06 rubber-band sketch: scribble pad to pad, the band keeps only which side of each pad it passes and tightens.
// Bands are never frozen: drag a part and every band re-tightens. Solver in band.js (global RB).
(function () {
  'use strict';
  const LAYER = 'F.Cu';
  const CRIT = '#ff5a4a';
  const MAX_SUBSTEPS = 14;        // footprint substeps per frame (each <= particle spacing)
  const SUB_ITERS = 3;            // solver iterations per substep
  let iters = 16;                 // solver iterations per frame; lowered if the frame gets slow

  const $ = id => document.getElementById(id);
  const fmt = (v, d) => (v === Infinity || v == null || isNaN(v)) ? '–' : v.toFixed(d);

  // ---------- helpers ----------
  function S(page) { return page.state; }
  function netName(page, net) { return page.board.nets[net].name || 'net ' + net; }
  function padName(page, pi) { const p = page.board.pads[pi]; return p.ref + '.' + p.num; }
  function setMsg(page, text, bad) {
    const el = $('rb-msg'); if (!el) return;
    el.textContent = text || ''; el.className = 'rb-msg' + (bad ? ' bad' : '');
    S(page).msgT = performance.now();
  }
  function setHint(text) { const el = document.querySelector('.lab-hint'); if (el && el.textContent !== text) el.textContent = text; }

  function addBand(page, net, a, b, poly, raw, layer) {
    const st = S(page), B = RB.makeBand(page.board, net, a, b, poly, raw);
    B.layer = layer || 'F'; B.netName = netName(page, net); st.bands.push(B); RB.wakeAll(st.bands); st.dirty = true;
    return B;
  }

  /** shipped F.Cu pad-to-pad routes, longest first, round robin over nets, up to 5 */
  function loadShipped(page) {
    const st = S(page), b = page.board;
    st.bands = []; st.loaded = []; st.hidden = new Set();
    const all = RB.shippedRoutes(b, LAYER).filter(r => {
      const k = b.nets[r.net].intent ? b.nets[r.net].intent.kind : 'signal';
      return k !== 'ground' && r.len > 1.5 && r.len < 14;
    });
    // prefer seeds that wall in the fewest other connections: count other-net airwires crossing the shipped path
    const wires = LAB.ratsnest(b);
    for (const r of all) {
      const pl = [[b.pads[r.a].x, b.pads[r.a].y]].concat(r.pts, [[b.pads[r.b].x, b.pads[r.b].y]]); r.cross = 0;
      for (const w of wires) { if (w.net === r.net) continue; for (let i = 1; i < pl.length; i++) if (RB.segsCross(pl[i - 1][0], pl[i - 1][1], pl[i][0], pl[i][1], w.ax, w.ay, w.bx, w.by)) { r.cross++; break; } }
    }
    all.sort((u, v) => u.cross - v.cross || v.len - u.len);
    const pick = [], used = new Map();
    for (let pass = 0; pass < 3 && pick.length < 5; pass++)
      for (const r of all) { if (pick.length >= 5 || pick.includes(r)) continue; if ((used.get(r.net) || 0) > pass) continue; used.set(r.net, (used.get(r.net) || 0) + 1); pick.push(r); }
    for (const r of pick) {
      const B = addBand(page, r.net, r.a, r.b, r.pts, null);
      B.shipped = r.len; B.w = Math.min.apply(null, r.tracks.map(t => b.tracks[t].w)); st.loaded.push(B.id); r.tracks.forEach(t => st.hidden.add(t));
    }
    setMsg(page, pick.length ? `loaded ${pick.length} shipped F.Cu routes as bands; they tighten now` : 'this board has no F.Cu pad-to-pad routes to load');
  }

  function bandAt(page, x, y) {
    const st = S(page), tol = page.view.px(5) + 0.4;
    let best = null, bd = tol;
    for (const B of st.bands) for (let i = 1; i < B.x.length; i++) {
      const d = LAB.geom.distPointSeg(x, y, B.x[i - 1], B.y[i - 1], B.x[i], B.y[i]);
      if (d < bd) { bd = d; best = { B, i: Math.max(1, Math.min(B.x.length - 2, i)) }; }
    }
    return best;
  }
  function fPadAt(page, x, y) {
    const pi = LAB.hit.pad(page.board, x, y);
    if (pi < 0) return -1;
    const p = page.board.pads[pi];
    return p.net && (p.layers.includes('F.Cu') || p.layers.includes('B.Cu')) ? pi : -1;
  }

  // ---------- footprint motion in substeps (tunnelling guard) ----------
  /** move footprint fi by up to (dx,dy) in substeps <= RB.S; revert a substep that creates a new short. Returns moved fraction */
  function moveFp(page, fi, dx, dy, budget) {
    const st = S(page), W = st.W, L = Math.hypot(dx, dy); if (!(L > 1e-9)) return { dx: 0, dy: 0, blocked: null };
    const n = Math.min(budget, Math.ceil(L / RB.S)), sx = dx / Math.ceil(L / RB.S), sy = dy / Math.ceil(L / RB.S);
    let done = 0, blocked = null;
    st.partBlocked = false;
    const TOL = 0.01;
    let base = RB.measure(W, st.bands, st.P).shorts, hits0 = partHits(page, fi);
    let legal = new Set(st.bands.filter(B => B.minClr >= st.P.clr - TOL));
    for (let k = 0; k < n; k++) {
      const snap = st.bands.map(B => [B.x.slice(), B.y.slice()]);
      LAB.moveFootprint(page.board, fi, sx, sy); RB.rehash(W); RB.wakeAll(st.bands);
      for (let it = 0; it < SUB_ITERS; it++) RB.iterate(W, st.bands, st.P, it);
      st.bands.forEach(B => RB.respace(B));
      const m = RB.measure(W, st.bands, st.P);
      const sq = st.bands.find(B => legal.has(B) && B.minClr < st.P.clr - TOL);
      if (m.shorts > base || sq) {
        LAB.moveFootprint(page.board, fi, -sx, -sy); RB.rehash(W);
        const B = sq || m.band, g = B && B.minAt;
        blocked = B ? `${B.netName} band would be squeezed to ${B.minClr.toFixed(3)} mm at ${g ? g.what : '?'} (rule ${st.P.clr.toFixed(2)} mm)` : 'a band would short';
        st.bands.forEach((B, j) => { B.x = snap[j][0]; B.y = snap[j][1]; });
        RB.measure(W, st.bands, st.P);
        break;
      }
      legal = new Set(st.bands.filter(B => B.minClr >= st.P.clr - TOL));
      let newHit = null;
      for (const [k, w] of partHits(page, fi)) if (!hits0.has(k)) { newHit = w; break; }
      if (newHit) {
        LAB.moveFootprint(page.board, fi, -sx, -sy); RB.rehash(W);
        st.bands.forEach((B, j) => { B.x = snap[j][0]; B.y = snap[j][1]; });
        blocked = newHit; st.partBlocked = true; break;
      }
      base = m.shorts; done++;
    }
    st.dirty = true;
    return { dx: sx * done, dy: sy * done, blocked };
  }

  /** collisions of footprint fi: courtyard overlaps with same-side parts, and pad copper of fi closer than the
      clearance rule to another part's pad on a shared copper layer. Returns Map key -> message; a substep that adds a key is undone */
  function partHits(page, fi) {
    const b = page.board, f = b.footprints[fi], clr = S(page).P.clr, hits = new Map();
    const cu = p => p.layers.filter(l => l === 'F.Cu' || l === 'B.Cu');
    b.footprints.forEach((g, j) => {
      if (j === fi) return;
      if (g.bbox[0] > f.bbox[2] + clr || g.bbox[2] < f.bbox[0] - clr || g.bbox[1] > f.bbox[3] + clr || g.bbox[3] < f.bbox[1] - clr) return;
      if (g.side === f.side && LAB.geom.polyPoly(f.courtyard, g.courtyard) === 0) hits.set('c' + j, `${f.ref} courtyard would overlap ${g.ref}`);
      for (const pa of f.pads) for (const pb of g.pads) {
        const A = b.pads[pa], B = b.pads[pb], la = cu(A); if (!la.some(l => B.layers.includes(l))) continue;
        if (Math.abs(A.x - B.x) > A.w + A.h + B.w + B.h || Math.abs(A.y - B.y) > A.w + A.h + B.w + B.h) continue;
        if (LAB.geom.polyPoly(A.poly, B.poly) < clr) hits.set('p' + pa + ',' + pb, `${A.ref}.${A.num} would come within ${clr.toFixed(2)} mm of ${B.ref}.${B.num}`);
      }
    });
    return hits;
  }

  // ---------- tension on parts ----------
  /** per footprint F = sum of unit pulls (endpoints along the band, contacts u_prev + u_next). |F| = -dL/dx, mm/mm */
  function tensions(page) {
    const st = S(page), b = page.board, W = st.W, F = b.footprints.map(() => [0, 0]);
    const o = { d: 0, nx: 0, ny: 0, qx: 0, qy: 0 };
    for (const B of st.bands) {
      const n = B.x.length; if (n < 3) continue;
      for (const [pi, i0, i1] of [[B.a, 0, 1], [B.b, n - 1, n - 2]]) {
        // direction the band leaves the pad: towards the first particle outside the pad copper
        let j = i1; const step = i1 > i0 ? 1 : -1;
        while (j > 0 && j < n - 1 && RB.sdPad(b.pads[pi], B.x[j], B.y[j], o).d < 0) j += step;
        const dx = B.x[j] - B.x[i0], dy = B.y[j] - B.y[i0], l = Math.hypot(dx, dy);
        if (l > 1e-9) { const f = F[b.pads[pi].fp]; f[0] += dx / l; f[1] += dy / l; }
      }
      for (let i = 1; i < n - 1; i++) {
        const cell = RB.WL(W, B).padHash.cellOf(B.x[i], B.y[i]); if (!cell) continue;
        for (const pi of cell) {
          const p = b.pads[pi]; if (p.net === B.net && p.net) continue;
          if (RB.sdPad(p, B.x[i], B.y[i], o).d > st.P.clr + RB.bw(B, st.P) / 2 + 0.01) continue;
          const ax = B.x[i - 1] - B.x[i], ay = B.y[i - 1] - B.y[i], cx = B.x[i + 1] - B.x[i], cy = B.y[i + 1] - B.y[i];
          const la = Math.hypot(ax, ay) || 1, lc = Math.hypot(cx, cy) || 1, f = F[p.fp];
          f[0] += ax / la + cx / lc; f[1] += ay / la + cy / lc;
          break;   // one contact per particle
        }
      }
    }
    st.F = F;
    let best = -1, bm = 0;
    F.forEach((f, i) => { const m = Math.hypot(f[0], f[1]); if (m > bm) { bm = m; best = i; } });
    page.set('best', best >= 0 && bm >= 0.05 ? `${b.footprints[best].ref} ${bm.toFixed(2)}` : '–');
    st.bestFp = bm >= 0.05 ? best : -1;
  }

  /** stretch: each part creeps along its F (1 mm/s at |F| = 1, capped 1.5 mm/s), blocked by courtyard overlap */
  function followParts(page, dt) {
    const st = S(page), b = page.board; if (!st.F) return;
    st.F.forEach((f, fi) => {
      if (st.fp && st.fp.fi === fi) return;
      const m = Math.hypot(f[0], f[1]); if (m < 0.15) return;
      const v = Math.min(1.5, m) * dt, dx = f[0] / m * v, dy = f[1] / m * v;
      moveFp(page, fi, dx, dy, 2);   // same guard as a hand drag: band shorts, pad clearance, courtyards
    });
  }

  /** an endpoint on a pad with no copper on the band's layer implies a via in that pad */
  function impliedVias(page) {
    const b = page.board, out = [];
    for (const B of S(page).bands) for (const pi of [B.a, B.b]) {
      const L = (B.layer || 'F') + '.Cu'; if (!b.pads[pi].layers.includes(L)) out.push(pi);
    }
    return out;
  }
  /** connections still to make: per net, pads already joined by bands are merged (union-find), then the shortest
      pad pairs join the remaining groups (Kruskal). Ground and no-connect nets are left out, as in the kit ratsnest */
  function unrouted(page) {
    const b = page.board, st = S(page), out = [];
    for (let ni = 1; ni < b.nets.length; ni++) {
      const n = b.nets[ni], k = n.intent ? n.intent.kind : 'signal'; if (!n.pads || n.pads.length < 2 || k === 'ground' || k === 'nc') continue;
      const P = n.pads, par = new Map(P.map(p => [p, p])), find = x => { while (par.get(x) !== x) x = par.get(x); return x; };
      for (const B of st.bands) if (B.net === ni) par.set(find(B.a), find(B.b));
      const e = [];
      for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) e.push([Math.hypot(b.pads[P[i]].x - b.pads[P[j]].x, b.pads[P[i]].y - b.pads[P[j]].y), P[i], P[j]]);
      e.sort((u, v) => u[0] - v[0]);
      for (const [, u, v] of e) { const ru = find(u), rv = find(v); if (ru !== rv) { par.set(ru, rv); out.push({ net: ni, a: u, b: v }); } }
    }
    return out;
  }

  // ---------- measurement ----------
  function measure(page) {
    const st = S(page), P = st.P, g = RB.measure(st.W, st.bands, P);
    st.g = g;
    let total = 0, sq = 0, shipA = 0, shipB = 0;
    for (const B of st.bands) {
      B.len = RB.length(B); total += B.len; if (B.squeezed) sq++;
      if (B.shipped != null) { shipA += B.shipped; shipB += B.len; }
    }
    page.set('total', total); page.set('bands', st.bands.length); page.set('squeezed', sq);
    st.vias = impliedVias(page); page.set('vias', st.vias.length);
    const sc = st.bands.filter(B => B.hand), tot = B => B.hand.flip + B.hand.snap + B.hand.same;
    const np = sc.reduce((a, B) => a + tot(B), 0), sum = k => sc.reduce((a, B) => a + B.hand[k], 0);
    page.set('hand', `${np} on ${sc.length}`);
    const hs = $('rb-handsub');
    if (hs) { hs.textContent = `${sc.filter(B => !tot(B)).length} untouched · ${sum('flip')} flips · ${sum('snap')} back`; hs.title = `plucks after scribble: ${sum('flip')} topology flips, ${sum('snap')} snap-backs, ${sum('same')} with no change`; }
    st.unrouted = unrouted(page);
    page.set('minclr', g.min === Infinity ? '–' : +g.min.toFixed(3));
    page.set('shipped', shipA ? `${shipA.toFixed(2)} → ${shipB.toFixed(2)}` : '–');
    const sub = $('rb-minsub');
    if (sub) { sub.textContent = g.min === Infinity ? `rule ${P.clr.toFixed(2)} mm` : `rule ${P.clr.toFixed(2)} mm · at ${g.at ? g.at.what : ''}`; sub.style.color = g.min < P.clr - 0.01 ? CRIT : ''; }
    hoverReadout(page);
  }
  function hoverReadout(page) {
    const st = S(page), B = st.hoverBand && st.bands.includes(st.hoverBand) ? st.hoverBand : null, topo = $('rb-topo');
    if (st.pluck) return;   // the frame loop shows the plucked band's live candidate line
    if (!B) { page.set('hover', '–'); if (topo) topo.textContent = ''; return; }
    const pa = page.board.pads[B.a], pb = page.board.pads[B.b], straight = Math.hypot(pb.x - pa.x, pb.y - pa.y);
    const len = RB.length(B);
    page.set('hover', `${len.toFixed(2)} mm · ${(len / (straight || 1)).toFixed(2)}x`);
    const t = RB.topology(st.W, B, 1.5);
    if (topo) topo.textContent = `${B.netName}: ` + [padName(page, B.a)].concat(t.map(e => `${e.side} of ${e.name}`), [padName(page, B.b)]).join(' > ');
  }

  // ---------- drawing ----------
  function strokeChain(ctx, X, Y) {
    const n = X.length; ctx.beginPath(); ctx.moveTo(X[0], Y[0]);
    if (n < 3) { ctx.lineTo(X[n - 1], Y[n - 1]); return; }
    ctx.lineTo((X[0] + X[1]) / 2, (Y[0] + Y[1]) / 2);
    for (let i = 1; i < n - 1; i++) ctx.quadraticCurveTo(X[i], Y[i], (X[i] + X[i + 1]) / 2, (Y[i] + Y[i + 1]) / 2);
    ctx.lineTo(X[n - 1], Y[n - 1]);
  }
  function arrow(ctx, x0, y0, x1, y1, color, w) {
    const a = Math.atan2(y1 - y0, x1 - x0), h = 7;
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = w;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - Math.cos(a) * h * 0.6, y1 - Math.sin(a) * h * 0.6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - h * Math.cos(a - 0.45), y1 - h * Math.sin(a - 0.45)); ctx.lineTo(x1 - h * Math.cos(a + 0.45), y1 - h * Math.sin(a + 0.45)); ctx.closePath(); ctx.fill();
  }

  function draw(page, ctx, view) {
    const st = S(page), b = page.board, P = st.P, D = LAB.draw;
    view.board(ctx);
    D.outline(ctx, view, b);
    // other shipped copper, faint: it is not an obstacle here
    ctx.lineCap = 'round';
    b.tracks.forEach((t, i) => {
      if (st.hidden.has(i)) return;
      ctx.globalAlpha = t.layer === LAYER ? 0.08 : 0.04; ctx.strokeStyle = LAB.netColor(b, t.net); ctx.lineWidth = t.w;
      ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke();
    });
    ctx.globalAlpha = 0.15; D.vias(ctx, view, b); ctx.globalAlpha = 1;
    const hl = new Set();
    const net = st.scrib ? st.scrib.net : (st.hoverPad >= 0 ? b.pads[st.hoverPad].net : 0);
    if (net) for (const pi of b.nets[net].pads) hl.add(pi);
    D.pads(ctx, view, b, { highlight: hl });
    D.footprints(ctx, view, b, { selected: st.fp ? st.fp.fi : -1, hover: st.hoverFp });
    // unrouted connections: thin dashed lines in the net colour; the scribbled net's are solid
    ctx.lineWidth = view.px(1.3);
    for (const w of st.unrouted || []) {
      const on = net && w.net === net, A = b.pads[w.a], B2 = b.pads[w.b];
      ctx.globalAlpha = on ? 1 : 0.8; ctx.strokeStyle = LAB.netColor(b, w.net);
      ctx.setLineDash(on ? [] : [view.px(5), view.px(4)]);
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B2.x, B2.y); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    // raw scribbles
    if (st.showScrib) for (const B of st.bands) if (B.raw) {
      ctx.strokeStyle = LAB.netColor(b, B.net); ctx.globalAlpha = 0.55; ctx.lineWidth = view.px(1.2); ctx.setLineDash([view.px(4), view.px(3)]);
      ctx.beginPath(); B.raw.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    // bands at true width; back-layer bands dashed and translucent, drawn first
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const order = st.bands.filter(B => B.layer === 'B').concat(st.bands.filter(B => B.layer !== 'B'));
    for (const B of order) {
      const back = B.layer === 'B';
      if (B === st.hoverBand || B.grab > 0) {
        strokeChain(ctx, B.x, B.y); ctx.strokeStyle = B.grab > 0 ? LAB.ACCENT : '#e4e1d8'; ctx.globalAlpha = 0.45;
        ctx.lineWidth = RB.bw(B, P) + view.px(5); ctx.stroke(); ctx.globalAlpha = 1;
      }
      strokeChain(ctx, B.x, B.y); ctx.strokeStyle = B.squeezed ? CRIT : LAB.netColor(b, B.net); ctx.lineWidth = RB.bw(B, P);
      if (back) { ctx.globalAlpha = 0.6; ctx.setLineDash([RB.bw(B, P) * 2.2, RB.bw(B, P) * 1.6]); }
      ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    // implied vias: a ring at each pad where a band ends on the other layer
    for (const pi of st.vias || []) {
      const p = b.pads[pi];
      ctx.strokeStyle = '#e4e1d8'; ctx.lineWidth = view.px(1.6); ctx.beginPath(); ctx.arc(p.x, p.y, 0.3, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(p.x, p.y, 0.15, 0, Math.PI * 2); ctx.fill();
    }
    // rejected scribble flash
    if (st.flash) {
      const a = 1 - (performance.now() - st.flash.t0) / 900;
      if (a <= 0) st.flash = null;
      else { strokeChain(ctx, st.flash.x, st.flash.y); ctx.strokeStyle = CRIT; ctx.globalAlpha = a; ctx.lineWidth = Math.max(P.w, view.px(3)); ctx.stroke(); ctx.globalAlpha = 1; }
    }
    // live scribble
    if (st.scrib) {
      const s = st.scrib.pts; ctx.strokeStyle = LAB.netColor(b, st.scrib.net); ctx.lineWidth = view.px(2);
      ctx.beginPath(); s.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
    }
    // screen-space overlays
    view.screen(ctx);
    if (st.g && st.g.at && st.g.min < Infinity) {
      const g = st.g.at, [x0, y0] = view.toScreen(g.x, g.y), [x1, y1] = view.toScreen(g.qx, g.qy);
      const bad = st.g.min < P.clr - 0.01, col = bad ? CRIT : 'rgba(228,225,216,0.8)';
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.beginPath(); ctx.arc(x0, y0, 3, 0, Math.PI * 2); ctx.stroke();
      ctx.font = "11px 'Roboto Mono', monospace"; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      const txt = `min ${st.g.min.toFixed(3)} mm`, tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(13,14,15,0.8)'; ctx.fillRect(Math.max(x0, x1) + 6, Math.min(y0, y1) - 16, tw + 8, 15);
      ctx.fillStyle = col; ctx.fillText(txt, Math.max(x0, x1) + 10, Math.min(y0, y1) - 3);
    }
    if (st.scrib) {
      ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = 2;
      for (const pi of b.nets[st.scrib.net].pads) {
        if (pi === st.scrib.a) continue;
        const p = b.pads[pi], [x, y] = view.toScreen(p.x, p.y), rr = Math.max(p.w, p.h) / 2 * view.scale + 5;
        ctx.globalAlpha = 0.95; ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 0.25; ctx.fillStyle = '#ffffff'; ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    if (st.arrows && st.F) {
      st.F.forEach((f, fi) => {
        const m = Math.hypot(f[0], f[1]); if (m < 0.05) return;
        const fp = b.footprints[fi], cx = (fp.bbox[0] + fp.bbox[2]) / 2, cy = (fp.bbox[1] + fp.bbox[3]) / 2;
        const Lmm = Math.min(6, 1.6 * m), [x0, y0] = view.toScreen(cx, cy), [x1, y1] = view.toScreen(cx + f[0] / m * Lmm, cy + f[1] / m * Lmm);
        arrow(ctx, x0, y0, x1, y1, fi === st.bestFp ? LAB.ACCENT : 'rgba(228,225,216,0.75)', fi === st.bestFp ? 2.5 : 1.5);
      });
    }
    if (st.blockedAt && performance.now() - st.blockedAt.t < 900) {
      const [x, y] = view.toScreen(st.blockedAt.x, st.blockedAt.y);
      ctx.strokeStyle = CRIT; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // ---------- page ----------
  const page = LAB.page({
    num: '06', title: 'Rubber-band sketch', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'Scribble from pad to pad. The band keeps one thing from the scribble, which side of each pad it passes, and tightens into the shortest route of that topology. Drag a part and every band re-tightens; pluck a band over a pad to flip its side.',
    assumption: 'A rough scribble is enough input for a route: after the band tightens you do not want to place or move a single vertex. (Yes or no after sketching five nets.)',
    tryThis: ['Drag R1 or JP2 (bottom right). The bands follow and stay clear; a part stops with a "blocked" message before it can short a band or land on another part.',
      'Press on a pad (its net\'s other pads get rings), scribble through the gaps to a ringed pad, release. The band tightens. A stroke that crosses another net\'s band is refused in red: press B and scribble it on the back layer (dashed; a front SMD end counts as an implied via).',
      'Pluck: scribble INT1 from U1.4 to J3.1, grab it just above J3.2, pull it down past J3.2 and release. It wraps the other side (about 10.7 to 12.3 mm) and the topology line flips. Pull a band into a gap that is too narrow and it snaps back with the measured gap. Alt-click deletes a band.'],
    faked: [
      'Two layers. An F band collides with other-net pads that have F.Cu or a drill, with other F bands and with the board edge; a B band (dashed) with drilled and back-side pads, other B bands and the edge. Front SMD pads are not obstacles for B bands. Obstacles are inflated by clearance + width/2. Shipped tracks, vias and zones of other nets are drawn faint and are <b>not</b> obstacles.',
      'Implied vias (count) = band ends on a pad with no copper on the band\'s layer. Via-in-pad is assumed, drawn as a ring at the pad centre; a real via needs room beside the pad, which is not checked.',
      'Seeded bands take the narrowest width of the shipped tracks they replace (esp32s3 QFN escapes are 0.20 mm); scribbled bands use the width slider.',
      'Hand corrections: each scribbled band counts plucks applied after the scribble, split into flips (the set of pads within 0.6 mm, with sides, changed), snap-backs, and no change. Seeded bands are not counted; Reset clears the count. Pluck feedback compares the same 0.6 mm contact list before and after.',
      'Pluck guard: after a plucked band settles (asleep, or 120 frames), if it was at or above the rule before and is now more than 0.01 mm below it, it returns to its pre-pluck shape. The message gives the gap at its tightest particle = nearest copper on one side + nearest on the opposite side (pads by signed distance, bands by centre distance − width/2), against width + 2 × clearance.',
      'Parts block on: a band that was legal going more than 0.01 mm below the clearance rule, a new band short, pad copper closer than the clearance rule to another part\'s pad on a shared copper layer (polygon distance), or a new courtyard overlap with a part on the same side.',
      'To-do airwires: per net, pads joined by bands are merged, then the shortest pad pairs join what is left (Kruskal on centre distance). Ground and no-connect nets are left out. Seeds are the shipped routes whose path crosses the fewest other airwires, longest first.',
      'Band = particle chain, spacing s = 0.15 mm kept in [0.5 s, 1.5 s], ends pinned to pad centres. Per iteration: move each particle 0.5 of the way to the straight line between neighbours at stride 1, 2, 4, …, clamped to 0.06 mm (tunnelling guard); then bands of other nets push apart equally to centre distance width + clearance; then project out of pads and the edge. 16 iterations per frame.',
      'Fan-out exemption: particles still inside the copper of their own end pad are not projected or measured (a fine-pitch pad cannot be left at full clearance from its centre).',
      'Length (mm) = sum of chain segment lengths, pad centre to pad centre; good to about 1 percent. Detour = length / straight pad-to-pad distance.',
      'Min clearance (mm), measured at particles: pad copper distance − width/2; band to band centre distance − width; signed, negative is overlap. Squeezed = band min clearance more than 0.01 mm below the rule; drawn red.',
      'Dragged parts move in substeps of at most s with 3 solver iterations each; a substep that would create a new copper overlap is undone and the part stops (blocked).',
      'Sleep: a band stops solving when its particles move less than 1e-4 mm per frame (distance to the previous frame\'s polyline), or after 60 frames below 0.05 mm (an infeasible squeeze that trades microns between two pads). A sleeping band is a fixed wall to other bands; every drag, pluck or edit wakes all bands.',
      'Shipped routes: F.Cu track graph per net, split at T-junctions, via stubs pruned, cut into pad-to-pad paths along a pad MST. "Shipped" length is that copper path; a shared trunk counts in each path that uses it.',
      'Topology line: other-net pads within 1.5 mm of the band, in band order; side = sign of cross(band direction, pad centre − nearest particle).',
      'Tension arrows: every band has unit tension regardless of net. Force on a part = sum over its pads of the unit vector along each band leaving the pad, plus (unit to previous + unit to next) for each band particle touching one of its pads. |F| = −dL/dx, mm of total band length saved per mm the part moves, dimensionless. Hidden below 0.05.',
      '"Let parts follow" moves each part along F at min(|F|, 1.5) mm/s while |F| > 0.15, through the same substep guard, and stops it where its courtyard would newly overlap another on the same side.',
      '"Shortest" is the only objective: no coupling, impedance or current. Band order is whatever order they were pushed into.'],
    tiles: [
      { id: 'total', label: 'Band length', unit: 'mm', digits: 2 },
      { id: 'bands', label: 'Bands', digits: 0 },
      { id: 'minclr', label: 'Min clearance', unit: 'mm', digits: 3, sub: 'rule' },
      { id: 'squeezed', label: 'Squeezed bands', digits: 0 },
      { id: 'vias', label: 'Implied vias', digits: 0 },
      { id: 'hand', label: 'Plucks on scribbles' },
      { id: 'hover', label: 'Hover · detour' },
      { id: 'shipped', label: 'Shipped → bands', unit: 'mm' },
      { id: 'best', label: 'Best move', unit: 'mm/mm' },
    ],
    controls: `
      <label>Track width <span id="rb-wv">–</span></label><input type="range" id="rb-w" min="0.1" max="0.8" step="0.05">
      <label>Clearance <span id="rb-cv">–</span></label><input type="range" id="rb-c" min="0.1" max="0.5" step="0.05">
      <div class="rb-row"><button class="ax-btn" id="rb-layer" title="key B">Scribble layer: F.Cu</button></div>
      <div class="rb-row"><button class="ax-btn" id="rb-clear">Clear bands</button><button class="ax-btn" id="rb-load">Load shipped routes as bands</button></div>
      <label class="rb-chk"><input type="checkbox" id="rb-scrib"> Show my scribble</label>
      <label class="rb-chk"><input type="checkbox" id="rb-arrows" checked> Tension arrows</label>
      <label class="rb-chk"><input type="checkbox" id="rb-follow"> Let parts follow (moves parts)</label>`,
    hint: 'pad: scribble · band: pluck · part: drag · empty: pan · wheel: zoom',
    onBoard(page) {
      const st = page.state, b = page.board;
      st.P = { w: b.rules.track || 0.25, clr: b.rules.clearance || 0.2 };
      st.W = RB.worlds(b); st.layer = page.layerPref || 'F'; syncLayer(page); st.bands = []; st.hidden = new Set(); st.hoverPad = -1; st.hoverFp = -1;
      st.showScrib = $('rb-scrib') ? $('rb-scrib').checked : false;
      st.arrows = $('rb-arrows') ? $('rb-arrows').checked : true;
      st.follow = $('rb-follow') ? $('rb-follow').checked : false;
      syncSliders(page);
      loadShipped(page);
      measure(page);
    },
    frame(page, dt) {
      const st = page.state, b = page.board; if (!st.W) return;
      const t0 = performance.now();
      if (st.fp && (st.fp.px || st.fp.py)) {
        const r = moveFp(page, st.fp.fi, st.fp.px, st.fp.py, MAX_SUBSTEPS);
        st.fp.px -= r.dx; st.fp.py -= r.dy;
        if (r.blocked) {
          st.fp.px = 0; st.fp.py = 0; setMsg(page, 'blocked: ' + r.blocked, true);
          if (!st.partBlocked && st.g && st.g.at) st.blockedAt = { x: st.g.at.x, y: st.g.at.y, t: performance.now() };
        }
      }
      if (st.fp && !st.fp.held && Math.hypot(st.fp.px, st.fp.py) < 1e-6) st.fp = null;
      if (st.follow && st.bands.length) followParts(page, dt);
      if (b.rev !== st.W.rev) RB.rehash(st.W);
      const awake = RB.step(st.W, st.bands, st.P, iters);
      if (st.pluckCheck) checkPluck(page);
      if (st.pluck && $('rb-topo')) {
        const B = st.pluck, t = RB.topology(st.W, B, 0.6);
        $('rb-topo').textContent = `plucking ${B.netName}, candidate: ` + [padName(page, B.a)].concat(t.map(e => `${e.side} of ${e.name}`), [padName(page, B.b)]).join(' > ');
      }
      if (awake || st.dirty) { measure(page); tensions(page); st.dirty = false; }
      const ms = performance.now() - t0;
      if (ms > 12 && iters > 6) iters -= 2; else if (ms < 5 && iters < 16) iters++;
      if (st.msgT && performance.now() - st.msgT > 6000) setMsg(page, '');
    },
    draw,
    drag: {
      down(page, pt, ev) {
        const st = page.state, b = page.board;
        const pi = fPadAt(page, pt.x, pt.y);
        if (pi >= 0 && !ev.altKey) {
          st.scrib = { net: b.pads[pi].net, a: pi, pts: [[pt.x, pt.y]] };
          setHint(`scribbling ${netName(page, b.pads[pi].net)} on ${st.layer}.Cu from ${padName(page, pi)}: release on a ringed ${netName(page, b.pads[pi].net)} pad`);
          return true;
        }
        const hb = bandAt(page, pt.x, pt.y);
        if (hb) {
          if (ev.altKey) {
            st.bands = st.bands.filter(B => B !== hb.B); RB.wakeAll(st.bands); st.dirty = true; st.hoverBand = null;
            setMsg(page, `deleted the ${hb.B.netName} band`); return true;
          }
          const B = hb.B; let gi = hb.i, bd = Infinity;
          for (let i = 1; i < B.x.length - 1; i++) { const d = Math.hypot(B.x[i] - pt.x, B.y[i] - pt.y); if (d < bd) { bd = d; gi = i; } }
          B.grab = gi; B.gx = pt.x; B.gy = pt.y; RB.wakeAll(st.bands); st.pluck = B;
          B.prePluck = { x: B.x.slice(), y: B.y.slice(), legal: B.minClr >= st.P.clr - 0.01, topo: topoMap(page, B) };
          setHint(`plucking ${B.netName}: pull it across a pad, release, it tightens on the new side`);
          return true;
        }
        const fi = LAB.hit.footprint(b, pt.x, pt.y);
        if (fi >= 0) {
          st.fp = { fi, last: pt, px: 0, py: 0, held: true };
          setHint(`dragging ${b.footprints[fi].ref}: bands follow; a pinned band stops the part`);
          return true;
        }
        return false;
      },
      move(page, pt) {
        const st = page.state;
        if (st.scrib) {
          const s = st.scrib.pts, l = s[s.length - 1];
          if (Math.hypot(pt.x - l[0], pt.y - l[1]) > 0.05 && RB.inBoard(st.W, pt.x, pt.y)) s.push([pt.x, pt.y]);
        } else if (st.pluck) {
          st.pluck.gx = pt.x; st.pluck.gy = pt.y; RB.wakeAll(st.bands);
        } else if (st.fp) {
          st.fp.px += pt.x - st.fp.last.x; st.fp.py += pt.y - st.fp.last.y; st.fp.last = pt;
        }
      },
      up(page, pt) {
        const st = page.state, b = page.board;
        if (st.scrib) { finishScribble(page, pt); st.scrib = null; }
        if (st.pluck) { st.pluck.grab = -1; st.pluck.checkFrames = 0; st.pluckCheck = st.pluck; RB.wakeAll(st.bands); st.pluck = null; st.dirty = true; }
        if (st.fp) st.fp.held = false;
        setHint('pad: scribble · band: pluck · part: drag · empty: pan · wheel: zoom');
      },
    },
    hover(page, pt, ev) {
      const st = page.state, b = page.board;
      const pi = fPadAt(page, pt.x, pt.y), hb = pi < 0 ? bandAt(page, pt.x, pt.y) : null;
      const fi = pi < 0 && !hb ? LAB.hit.footprint(b, pt.x, pt.y) : -1;
      st.hoverPad = pi; st.hoverFp = fi;
      const nb = hb ? hb.B : null;
      if (nb !== st.hoverBand) { st.hoverBand = nb; hoverReadout(page); }
      if (pi >= 0) setHint(`press: scribble on ${st.layer}.Cu from ${padName(page, pi)} (${netName(page, b.pads[pi].net)}) · B: switch layer`);
      else if (hb) setHint(`press: pluck the ${hb.B.netName} band · alt-click: delete it`);
      else if (fi >= 0) setHint(`press: drag ${b.footprints[fi].ref}`);
      else setHint('press: pan · wheel: zoom · pad: scribble · band: pluck · part: drag');
      page.tip(null);
    },
  });

  function finishScribble(page, pt) {
    const st = page.state, b = page.board, s = st.scrib;
    const pb = fPadAt(page, pt.x, pt.y), name = netName(page, s.net);
    if (pb < 0 || b.pads[pb].net !== s.net || pb === s.a) {
      setMsg(page, `dropped: release on another ${name} pad (its airwire is lit)`, true); return;
    }
    const raw = s.pts.concat([[b.pads[pb].x, b.pads[pb].y]]);
    let B = RB.makeBand(b, s.net, s.a, pb, s.pts.slice(1), raw); B.netName = name; B.layer = st.layer; B.hand = { flip: 0, snap: 0, same: 0 };
    let C = RB.crosses(B, st.bands);
    if (C) {
      // the raw stroke crosses a band; tighten a copy alone and test again
      for (let k = 0; k < 20; k++) RB.step(st.W, [B], st.P, 16);
      B.asleep = false;
      C = RB.crosses(B, st.bands);
      if (C) {
        st.flash = { x: B.x.slice(), y: B.y.slice(), t0: performance.now() };
        setMsg(page, st.layer === 'F' ? `rejected: the ${name} band crosses the ${C.netName} band on F; press B to put it on the back layer`
          : `rejected: the ${name} band crosses the ${C.netName} band on B; press B to go back to the front layer`, true); return;
      }
    }
    // one band per connection: a new scribble between the same two pads replaces the old band
    const old = st.bands.filter(o => o.net === B.net && ((o.a === B.a && o.b === B.b) || (o.a === B.b && o.b === B.a)));
    st.bands = st.bands.filter(o => !old.includes(o));
    st.bands.push(B); RB.wakeAll(st.bands); st.dirty = true;
    const v = [B.a, B.b].filter(pi => !b.pads[pi].layers.includes(B.layer + '.Cu')).length;
    setMsg(page, `${name}: ${padName(page, s.a)} to ${padName(page, pb)} ${old.length ? 'replaced the old band' : 'added'} on ${B.layer}.Cu${v ? `, ${v} implied via${v > 1 ? 's' : ''}` : ''}; it tightens now`);
  }

  /** copper-to-copper gap across the band at its tightest particle: nearest obstacle copper on one side plus the
      nearest on the opposite side (pads by signed distance, other bands by centre distance - width/2) */
  function gapAt(page, B) {
    const st = S(page), b = page.board, at = B.minAt; if (!at) return null;
    const W = RB.WL(st.W, B), o = { d: 0, nx: 0, ny: 0, qx: 0, qy: 0 }, x = at.x, y = at.y, obs = [];
    b.pads.forEach((p, pi) => {
      if (p.net === B.net || !W.reach[pi]) return; if (Math.hypot(p.x - x, p.y - y) > W.reach[pi] + 1.5) return;
      RB.sdPad(p, x, y, o); obs.push({ d: o.d, nx: o.nx, ny: o.ny, what: p.ref + '.' + p.num });
    });
    for (const C of st.bands) {
      if (C === B || C.net === B.net || (C.layer || 'F') !== (B.layer || 'F')) continue;
      let bd = Infinity, bx = 0, by = 0;
      for (let i = 0; i < C.x.length; i++) { const d = Math.hypot(C.x[i] - x, C.y[i] - y); if (d < bd) { bd = d; bx = C.x[i]; by = C.y[i]; } }
      if (bd < 1.5) obs.push({ d: bd - RB.bw(C, st.P) / 2, nx: (x - bx) / (bd || 1), ny: (y - by) / (bd || 1), what: C.netName + ' band' });
    }
    obs.sort((u, v) => u.d - v.d); const a = obs[0]; if (!a) return null;
    const c = obs.find(q => q !== a && q.nx * a.nx + q.ny * a.ny < -0.3);
    return c ? { gap: a.d + c.d, a: a.what, c: c.what } : { gap: null, a: a.what };
  }
  /** after a pluck settles: a band that was legal before and now sits below the rule snaps back, with the measured gap */
  /** contact topology for pluck feedback: other-net pads within 0.6 mm of the band, name -> side */
  function topoMap(page, B) { const m = new Map(); for (const e of RB.topology(S(page).W, B, 0.6)) m.set(e.name, e.side); return m; }
  function checkPluck(page) {
    const st = S(page), B = st.pluckCheck;
    if (!st.bands.includes(B)) { st.pluckCheck = null; return; }
    B.checkFrames++;
    if (!B.asleep && B.checkFrames < 120) return;
    st.pluckCheck = null;
    const P = st.P, need = RB.bw(B, P) + 2 * P.clr, pre = B.prePluck; B.prePluck = null;
    if (!pre) return;
    if (pre.legal && B.minClr < P.clr - 0.01) {
      const g = gapAt(page, B);
      B.x = pre.x; B.y = pre.y; RB.wakeAll(st.bands); st.dirty = true;
      if (B.hand) B.hand.snap++;
      setMsg(page, g && g.gap != null
        ? `no room on that side: gap ${g.gap.toFixed(2)} mm between ${g.a} and ${g.c}, needs ${need.toFixed(2)} mm (width + 2 clearances); band snapped back`
        : `no room on that side: ${B.minClr.toFixed(3)} mm from ${g ? g.a : 'copper'}, needs ${P.clr.toFixed(2)} mm; band snapped back`, true);
      return;
    }
    const now = topoMap(page, B), diff = [];
    for (const [n, side] of now) if (pre.topo.get(n) !== side) diff.push(`now ${side} of ${n}`);
    for (const n of pre.topo.keys()) if (!now.has(n)) diff.push(`no longer touches ${n}`);
    if (B.hand) { if (diff.length) B.hand.flip++; else B.hand.same++; }
    st.dirty = true;
    setMsg(page, diff.length ? `flipped: ${diff.slice(0, 3).join(', ')}${diff.length > 3 ? ` (+${diff.length - 3} more)` : ''}`
      : `same topology: the ${B.netName} band crossed no pad and went back to its old path`);
  }
  function syncLayer(page) {
    const el = $('rb-layer'); if (el) el.textContent = `Scribble layer: ${page.state.layer}.Cu (key B)`;
  }
  function toggleLayer(page) {
    page.state.layer = page.layerPref = page.state.layer === 'F' ? 'B' : 'F'; syncLayer(page);
    setMsg(page, page.state.layer === 'B' ? 'scribbles now go on B.Cu: only through-hole and back-side pads and other B bands are in the way; an end on a front SMD pad implies a via' : 'scribbles now go on F.Cu');
  }
  function syncSliders(page) {
    const st = page.state, w = $('rb-w'), c = $('rb-c');
    w.value = st.P.w; c.value = st.P.clr;
    $('rb-wv').textContent = st.P.w.toFixed(2) + ' mm'; $('rb-cv').textContent = st.P.clr.toFixed(2) + ' mm';
  }

  // wire controls (DOM exists after LAB.page)
  (function wire() {
    const st = () => page.state;
    // overlay for topology line and messages
    const over = document.createElement('div'); over.className = 'rb-over';
    over.innerHTML = '<div><span class="rb-topo" id="rb-topo"></span></div><div><span class="rb-msg" id="rb-msg"></span></div>';
    $('lab-stage').appendChild(over);
    const hsub = document.createElement('div'); hsub.className = 'ax-sub'; hsub.id = 'rb-handsub'; $('tile-hand').closest('.ax-tile').appendChild(hsub);
    const sub = document.createElement('div'); sub.className = 'ax-sub'; sub.id = 'rb-minsub';
    const tile = $('tile-minclr').closest('.ax-tile'); const old = tile.querySelector('.ax-sub'); if (old) old.remove(); tile.appendChild(sub);
    $('rb-w').addEventListener('input', e => { st().P.w = +e.target.value; syncSliders(page); RB.wakeAll(st().bands); st().dirty = true; });
    $('rb-c').addEventListener('input', e => { st().P.clr = +e.target.value; syncSliders(page); RB.wakeAll(st().bands); st().dirty = true; });
    $('rb-clear').addEventListener('click', () => { st().bands = []; st().hidden = new Set(); st().dirty = true; st().F = null; setMsg(page, 'bands cleared; press on a pad to scribble'); });
    $('rb-load').addEventListener('click', () => { loadShipped(page); st().dirty = true; });
    $('rb-layer').addEventListener('click', () => toggleLayer(page));
    window.addEventListener('keydown', e => { if ((e.key === 'b' || e.key === 'B') && !e.metaKey && !e.ctrlKey && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) toggleLayer(page); });
    $('rb-scrib').addEventListener('change', e => { st().showScrib = e.target.checked; });
    $('rb-arrows').addEventListener('change', e => { st().arrows = e.target.checked; });
    $('rb-follow').addEventListener('change', e => { st().follow = e.target.checked; if (e.target.checked) setMsg(page, 'parts now creep along their tension arrows; untick to stop'); });
    page.reload();   // re-run onBoard now that the controls and overlay exist
  })();
})();
