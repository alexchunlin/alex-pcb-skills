// 17 bus-curve: a bus is one ribbon. Spine + cross-section -> members, fan-out, ordering, length matching.
(function () {
  'use strict';
  const G = LAB.geom;
  const PS_PER_MM = 6.0;              // FR-4 microstrip, eps_eff about 3.2 (proxy)
  const STEP = 0.12;                  // spine sampling, mm
  const PINCH_FLAT = 1.2, PINCH_FALL = 3.5;   // pinch zone: full effect within 1.2 mm, fades to 0 at 4.7 mm
  const RHO = 0.25, TAPER = 2.5;                   // trapezoid riser run / amplitude
  const WARN = '#e6c229', CRIT = '#ff5a4a';

  // ---------------- small vector helpers ----------------
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const mul = (a, k) => [a[0] * k, a[1] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const crs = (a, b) => a[0] * b[1] - a[1] * b[0];
  const len = a => Math.hypot(a[0], a[1]);
  const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
  const nrm = a => [-a[1], a[0]];
  const smooth = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  function polyLen(p) { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; }

  // ---------------- bundles ----------------
  // a member is {net, name, a:[x,y], b:[x,y]}; a-ends share footprint fa, b-ends footprint fb
  function padSide(board, pi) {
    const p = board.pads[pi], f = board.footprints[p.fp];
    const dx = p.x - f.x, dy = p.y - f.y;
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : (dy > 0 ? 'S' : 'N');
  }
  function findBundles(board) {
    const groups = {};
    board.nets.forEach(n => {
      if (!n.id || !n.intent || (n.intent.kind !== 'signal' && n.intent.kind !== 'clock')) return;
      if (n.pads.length !== 2) return;
      let [p, q] = n.pads; let fa = board.pads[p].ref, fb = board.pads[q].ref;
      // the "a" end is the footprint with more pins (the IC); key on its pad side so each bundle is one edge of the IC
      const cnt = r => board.footprints[board.fpByRef[r]].pads.length;
      if (cnt(fa) < cnt(fb) || (cnt(fa) === cnt(fb) && fa > fb)) { [p, q] = [q, p]; [fa, fb] = [fb, fa]; }
      const key = fa + '.' + padSide(board, p) + '>' + fb;
      (groups[key] = groups[key] || []).push({ net: n.id, name: n.name, a: [board.pads[p].x, board.pads[p].y], b: [board.pads[q].x, board.pads[q].y], pa: p, pb: q });
    });
    return Object.keys(groups).filter(k => groups[k].length >= 3).map(k => {
      const m = groups[k], [fa, rest] = k.split('>');
      return { key: k, label: `${fa.split('.')[0]} ${fa.split('.')[1]} edge → ${rest} · ${m.length}`, members: m, fa: fa.split('.')[0], fb: rest };
    }).sort((x, y) => y.members.length - x.members.length);
  }
  function bundleFromWires(board, wires) {
    // lasso: each wire a member; flip so all point roughly the same way
    if (wires.length < 2) return null;
    const ref = unit([wires[0].bx - wires[0].ax, wires[0].by - wires[0].ay]);
    const m = wires.map(w => {
      let a = [w.ax, w.ay], b = [w.bx, w.by];
      if (dot(sub(b, a), ref) < 0) [a, b] = [b, a];
      return { net: w.net, name: board.nets[w.net].name, a, b };
    });
    return { key: 'lasso', label: `lasso · ${m.length}`, members: m };
  }
  function centroid(pts) { let x = 0, y = 0; pts.forEach(p => { x += p[0]; y += p[1]; }); return [x / pts.length, y / pts.length]; }
  function spreadAxisNormal(pts, toward) {
    // outward axis perpendicular to the pad row, pointing toward `toward`
    const bb = G.bbox(pts), horiz = (bb[2] - bb[0]) >= (bb[3] - bb[1]);
    const c = centroid(pts);
    return horiz ? [0, Math.sign(toward[1] - c[1]) || 1] : [Math.sign(toward[0] - c[0]) || 1, 0];
  }
  function suggestSpine(bundle) {
    const A = bundle.members.map(m => m.a), B = bundle.members.map(m => m.b);
    const ca = centroid(A), cb = centroid(B);
    const oa = spreadAxisNormal(A, cb), ob = spreadAxisNormal(B, ca);
    const sa = add(ca, mul(oa, 1.4)), sb = add(cb, mul(ob, 2.2));
    if (oa[0] === 0 && ob[0] === 0) { const ym = (sa[1] + sb[1]) / 2; return [sa, [sa[0], ym], [sb[0], ym], sb]; }
    if (oa[1] === 0 && ob[1] === 0) { const xm = (sa[0] + sb[0]) / 2; return [sa, [xm, sa[1]], [xm, sb[1]], sb]; }
    return oa[0] === 0 ? [sa, [sa[0], sb[1]], sb] : [sa, [sb[0], sa[1]], sb];
  }

  // ---------------- spine ----------------
  // returns {pts, s, tan, nor, straight:[{i0,i1}], clamped}
  function buildSpine(ctrl, R, style) {
    const P = ctrl, m = P.length - 1;
    const out = [], tags = [], tight = []; let clamped = false;
    const corners = [];
    for (let k = 1; k < m; k++) {
      const d1 = unit(sub(P[k], P[k - 1])), d2 = unit(sub(P[k + 1], P[k]));
      const th = Math.acos(Math.max(-1, Math.min(1, dot(d1, d2))));
      if (th < 1e-3) { corners.push(null); continue; }
      const l1 = len(sub(P[k], P[k - 1])) * (k - 1 === 0 ? 1 : 0.5), l2 = len(sub(P[k + 1], P[k])) * (k + 1 === m ? 1 : 0.5);
      let r = R, T = r * Math.tan(th / 2);
      const avail = Math.min(l1, l2) * 0.98;
      if (T > avail) { T = avail; r = T / Math.tan(th / 2); clamped = true; tight.push({ r, at: P[k] }); }
      corners.push({ k, d1, d2, th, r, A: sub(P[k], mul(d1, T)), B: add(P[k], mul(d2, T)), turn: Math.sign(crs(d1, d2)) });
    }
    const pushLine = (a, b, tag) => {
      const L = len(sub(b, a)), n = Math.max(1, Math.ceil(L / STEP));
      for (let i = out.length ? 1 : 0; i <= n; i++) { out.push(add(a, mul(sub(b, a), i / n))); tags.push(tag); }
    };
    let cur = P[0];
    for (let k = 1; k <= m; k++) {
      const c = corners[k - 1];
      if (k === m || !c) { pushLine(cur, P[k], k - 1); cur = P[k]; continue; }
      pushLine(cur, c.A, k - 1);
      if (style === 'chamfer') pushLine(c.A, c.B, -1);
      else {
        const ctr = add(c.A, mul(nrm(c.d1), c.r * c.turn));
        const a0 = Math.atan2(c.A[1] - ctr[1], c.A[0] - ctr[0]);
        const n = Math.max(2, Math.ceil(c.r * c.th / (STEP * 0.8)));
        for (let i = 1; i <= n; i++) { const a = a0 + c.turn * c.th * i / n; out.push([ctr[0] + c.r * Math.cos(a), ctr[1] + c.r * Math.sin(a)]); tags.push(-1); }
      }
      cur = c.B;
    }
    // dedupe
    const pts = [], tg = [];
    out.forEach((p, i) => { if (!pts.length || len(sub(p, pts[pts.length - 1])) > 1e-6) { pts.push(p); tg.push(tags[i]); } });
    const s = [0], tan = [], nor = [];
    for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + len(sub(pts[i], pts[i - 1])));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const t = unit(sub(b, a)); tan.push(t); nor.push(nrm(t));
    }
    // per-vertex miter normals (exact offsets of straight segments joined at chamfer corners)
    const mit = pts.map((p, i) => {
      if (i === 0 || i === pts.length - 1) return 1;
      const t1 = unit(sub(pts[i], pts[i - 1])), t2 = unit(sub(pts[i + 1], pts[i]));
      const n1 = nrm(t1), n = nor[i]; const c = dot(n, n1); return c > 0.2 ? 1 / c : 5;
    });
    const straight = []; let i0 = 0;
    for (let i = 1; i <= pts.length; i++) {
      if (i === pts.length || tg[i] !== tg[i0]) { if (tg[i0] >= 0 && i - 1 > i0) straight.push({ i0, i1: i - 1 }); i0 = i; }
    }
    return { pts, s, tan, nor, mit, straight, clamped, tight, L: s[s.length - 1] };
  }

  // ---------------- model ----------------
  const DEFAULTS = { pitch: 0.8, width: 0.25, tol: 0.1, corner: 'arc', match: true, guard: false, layer: 'F', maxSwell: 1.8, tracks: false, routing: false };
  const P = { pitch: 0.8, width: 0.25, tol: 0.1, corner: 'arc', match: true, guard: false, layer: 'F', maxSwell: 1.8, tracks: false, routing: false };
  function minPitch(board) { const c = board.rules.clearance, w = P.width; return P.guard ? 2 * (w + c) : w + c; }

  function pitchAt(st, s) {
    let p = P.pitch;
    for (const pk of st.pinches) {
      const d = Math.abs(s - pk.u * st.spine.L), k = 1 - smooth((d - PINCH_FLAT) / PINCH_FALL);
      p += (pk.pitch - P.pitch) * k;
    }
    // automatic swell over the matching section: a soft pinch-out eased in and out along the spine
    const sw = st.swell;
    if (sw) p += (sw.pitch - P.pitch) * smooth((s - sw.sa) / sw.E) * smooth((sw.sb - s) / sw.E);
    // ends neck down to the pad pitch so a fine-pitch IC row is met head-on (never widened)
    const L = st.spine.L, TL = Math.min(TAPER, L / 3);
    if (st.endPitch) {
      if (s < TL && st.endPitch[0] < p) p = st.endPitch[0] + (p - st.endPitch[0]) * smooth(s / TL);
      if (L - s < TL && st.endPitch[1] < p) p = st.endPitch[1] + (p - st.endPitch[1]) * smooth((L - s) / TL);
    }
    return Math.max(st.floor, p);
  }

  function fanPath(E, fwd, lat, pad) {
    // 45-degree dogleg from ribbon end E to pad: diagonal first, then straight into the pad
    const d = sub(pad, E), f = dot(d, fwd), l = dot(d, lat);
    const al = Math.abs(l), sg = Math.sign(l);
    if (f <= 0) return [E, pad];
    if (al <= f) return [E, add(E, add(mul(fwd, al), mul(lat, l))), pad];
    return [E, add(E, add(mul(fwd, f), mul(lat, sg * f))), pad];
  }

  function cleanLoops(poly, win) {
    // remove local self-intersection loops (offset folding on clamped bends)
    let removed = 0;
    for (let i = 0; i < poly.length - 3; i++) {
      const a = poly[i], b = poly[i + 1];
      for (let j = Math.min(poly.length - 2, i + win); j >= i + 2; j--) {
        const c = poly[j], d = poly[j + 1];
        if (G.segsIntersect(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) {
          const r = sub(b, a), q = sub(d, c), den = crs(r, q);
          const t = Math.abs(den) < 1e-12 ? 0.5 : crs(sub(c, a), q) / den;
          poly.splice(i + 1, j - i, add(a, mul(r, t))); removed++; break;
        }
      }
    }
    return removed;
  }

  function serpentine(base, i0, i1, nper, per, A, sideSign) {
    const a = base[i0], b = base[i1], t = unit(sub(b, a)), n = mul(nrm(t), sideSign), L = len(sub(b, a));
    const u0 = (L - nper * per) / 2, at = (u, v) => add(add(a, mul(t, u)), mul(n, v));
    const sq = [a, at(u0, 0)];
    for (let k = 0; k < nper; k++) { const x = u0 + k * per; sq.push(at(x, A), at(x + per / 2, A), at(x + per / 2, -A), at(x + per, -A)); }
    sq.push(at(u0 + nper * per, 0), b);
    // drop collinear repeats (riser of one period continues into the next)
    const clean = [sq[0]];
    for (let i = 1; i < sq.length; i++) {
      const q = sq[i], pr = clean[clean.length - 1]; if (len(sub(q, pr)) < 1e-9) continue;
      if (clean.length >= 2) { const pp = clean[clean.length - 2]; if (Math.abs(crs(sub(pr, pp), sub(q, pr))) < 1e-9 && dot(sub(pr, pp), sub(q, pr)) > 0) { clean[clean.length - 1] = q; continue; } }
      clean.push(q);
    }
    const rc = Math.max(0.01, Math.min(per / 4 - 0.005, A * 0.6));
    return buildSpine(clean, rc, 'arc').pts;
  }
  function serpentineTrap(base, i0, i1, nper, per, A, sideSign) {
    // trapezoid meander between member points i0..i1 (a straight stretch); returns replacement points
    const a = base[i0], b = base[i1], t = unit(sub(b, a)), n = mul(nrm(t), sideSign), L = len(sub(b, a));
    const used = nper * per, u0 = (L - used) / 2, r = RHO * A;
    const pts = [a];
    for (let k = 0; k < nper; k++) {
      const u = u0 + k * per;
      [[0, 0], [r, A], [per / 2 - r, A], [per / 2 + r, -A], [per - r, -A], [per, 0]].forEach(([du, dv]) => pts.push(add(add(a, mul(t, u + du)), mul(n, dv))));
    }
    pts.push(b);
    return pts;
  }

  // lead-in: a spine end drawn close to a fine-pitch pad row is snapped to leave that row square, so the
  // 45-degree fan-out stays short and untangled however slanted the drag was
  function leadIn(ctrl, bun, Rmin, N) {
    const c = ctrl.map(p => p.slice());
    const ends = [bun.members.map(m => m.a), bun.members.map(m => m.b)];
    const fix = (atStart) => {
      const k = atStart ? 0 : c.length - 1, kn = atStart ? 1 : c.length - 2;
      const e = c[k];
      const row = ends.map(pts => ({ pts, cen: centroid(pts) })).sort((x, y) => len(sub(x.cen, e)) - len(sub(y.cen, e)))[0];
      const bb = G.bbox(row.pts), spread = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
      const rowPitch = spread / Math.max(1, N - 1);
      if (len(sub(e, row.cen)) > 3 + spread / 2) return;   // only when the spine end was drawn near the row
      const o = spreadAxisNormal(row.pts, c[kn]);
      // fine rows: 1 mm; coarse rows: far enough that straight fan lines from the ribbon clear the neighbour pads
      const hw = (N - 1) / 2 * P.pitch, D = rowPitch <= P.pitch ? 1.0 : Math.max(2.5, 1.3 + 0.5 * (spread / 2 - hw));
      const Lp = add(row.cen, mul(o, D));
      const ahead = dot(sub(c[kn], Lp), o), side = Math.abs(crs(o, sub(c[kn], Lp)));
      const pts = [Lp];
      if (side > 0.3 && ahead > 0.5) pts.push(add(Lp, mul(o, Math.min(Math.max(1, Rmin), ahead * 0.5))));
      if (atStart) c.splice(0, 1, ...pts); else c.splice(c.length - 1, 1, ...pts.reverse());
    };
    if (c.length >= 2) { fix(true); fix(false); }
    return c;
  }

  function compute(page) {
    const st = page.state; st.swell = null; st.swellInfo = null;
    computeOnce(page);
    const r0 = st.res; if (!r0) return;
    if (!P.match || r0.skew0 <= P.tol) return;
    // pick the longest straight serpentine region and swell the ribbon there until A_budget >= 2 w
    const sp = st.spine, reg = r0.regions[0]; if (!reg) { r0.swellNote = 'no straight stretch to swell'; computeOnce(page, true); keepBefore(st, r0); return; }
    const w = P.width, clr = page.board.rules.clearance, N = r0.N;
    const Aneed = 2 * w, req = P.guard ? 2 * (Aneed + w + clr) : 2 * Aneed + w + clr;
    let Ps = Math.min(Math.max(req, P.pitch), Math.max(P.pitch, P.maxSwell));
    const sa = sp.s[reg.i0], sb = sp.s[reg.i1];
    const p0 = sp.pts[reg.i0], t = unit(sub(sp.pts[reg.i1], p0)), n = nrm(t), Lr = sb - sa;
    const hwOf = pp => (N - 1) / 2 * pp + Math.max(0, P.guard ? pp / 2 - w - clr : (pp - w - clr) / 2) + w / 2 + clr;   // outer bumps reach out by their amplitude
    const obst = obstaclePoints(page);
    const inside = (q, r, hw) => { const d = sub(q, p0), u = dot(d, t), v = Math.abs(dot(d, n)); return u > -r && u < Lr + r && v < hw + r; };
    const hw0 = hwOf(P.pitch);
    let blocker = null;
    for (; Ps > P.pitch + 1e-6; Ps -= 0.05) {
      const hw = hwOf(Ps);
      blocker = obst.find(o => inside(o.p, o.r, hw) && !inside(o.p, o.r, hw0));
      if (!blocker) break;
    }
    Ps = Math.max(P.pitch, Ps);
    const E = Math.max(1.5, 2 * (N - 1) / 2 * (Ps - P.pitch));
    if (Ps <= P.pitch + 0.02 || Lr - 2 * E < 2 * Math.max(4 * w, 2 * (w + clr))) { r0.swellNote = blocker ? `swell blocked by ${blocker.name}` : 'stretch too short to swell'; computeOnce(page, true); keepBefore(st, r0); return; }
    st.swell = { sa, sb, E, pitch: Ps, mid: (sa + sb) / 2, capped: Ps < req - 1e-6, blocker: blocker && Ps < req - 1e-6 ? blocker.name : null };
    computeOnce(page, true);
    keepBefore(st, r0);
  }
  function keepBefore(st, r0) {
    const r = st.res; if (!r) return;
    r.skew0 = r0.skew0; r.members.forEach(m => { const m0 = r0.members.find(x => x.mi === m.mi); m.lenBefore = m0 ? m0.len0 : m.len0; });
    r.swellNote = r0.swellNote; r.lens0 = r0.lens0;
  }
  function obstaclePoints(page) {
    // obstacles on the ribbon's layer, as circles {p, r, name}; used to cap the automatic swell
    const b = page.board, st = page.state, nets = new Set(st.bundle.members.map(m => m.net)), out = [];
    b.pads.forEach(pd => { if (nets.has(pd.net) && pd.net) return; if (!padOnLayer(pd)) return; out.push({ p: [pd.x, pd.y], r: Math.max(pd.w, pd.h) / 2, name: pd.ref }); });
    if (P.routing) b.vias.forEach(v => { if (!nets.has(v.net)) out.push({ p: [v.x, v.y], r: v.d / 2, name: 'via' }); });
    b.footprints.forEach(f => { if (!fpOnLayer(f) || f.ref === st.bundle.fa || f.ref === st.bundle.fb) return; f.courtyard.forEach(q => out.push({ p: q, r: 0, name: f.ref })); out.push({ p: [(f.bbox[0] + f.bbox[2]) / 2, (f.bbox[1] + f.bbox[3]) / 2], r: 0, name: f.ref }); });
    if (P.routing && P.tracks) b.tracks.forEach(tk => { if (nets.has(tk.net) || tk.layer !== P.layer + '.Cu') return; out.push({ p: [(tk.x1 + tk.x2) / 2, (tk.y1 + tk.y2) / 2], r: Math.hypot(tk.x2 - tk.x1, tk.y2 - tk.y1) / 2 + tk.w / 2, name: 'track' }); });
    return out;
  }
  function padOnLayer(pd, layer) { layer = layer || P.layer; return pd.drill > 0 || pd.layers.includes(layer + '.Cu') || pd.layers.includes('*.Cu'); }
  function fpOnLayer(f, layer) { return f.side === (layer || P.layer); }

  function computeOnce(page, matchPass) {
    const st = page.state, board = page.board, bun = st.bundle;
    st.res = null;
    if (!bun || !st.ctrl || st.ctrl.length < 2) return;
    const N = bun.members.length, clr = board.rules.clearance, w = P.width;
    st.floor = minPitch(board);
    // corner radius >= outermost member offset + half width, so inner offsets never fold
    const maxP = Math.max(P.pitch, ...st.pinches.map(p => p.pitch));
    const Rmin = (N - 1) / 2 * Math.max(maxP, st.floor) + w / 2 + 0.05;
    const ctrlEff = leadIn(st.ctrl, bun, Rmin, N);
    const sp = buildSpine(ctrlEff, Rmin, P.corner); st.spine = sp;
    if (sp.pts.length < 2 || sp.L < 0.5) return;
    // which end of the bundle sits at the spine start
    const ca = centroid(bun.members.map(m => m.a)), cb = centroid(bun.members.map(m => m.b));
    const s0 = sp.pts[0], s1 = sp.pts[sp.pts.length - 1];
    const flip = len(sub(s0, ca)) + len(sub(s1, cb)) > len(sub(s0, cb)) + len(sub(s1, ca));
    const startPad = m => flip ? m.b : m.a, endPad = m => flip ? m.a : m.b;
    // order: slot by lateral position of start pads along the start normal
    const n0 = sp.nor[0], n1 = sp.nor[sp.pts.length - 1];
    const idx = bun.members.map((m, i) => i);
    const latA = idx.map(i => dot(sub(startPad(bun.members[i]), s0), n0));
    const order = idx.slice().sort((i, j) => latA[i] - latA[j]);           // order[slot] = member
    const slotOf = []; order.forEach((mi, k) => { slotOf[mi] = k; });
    const endSlot = mi => slotOf[mi];
    const latB = idx.map(i => dot(sub(endPad(bun.members[i]), s1), n1));
    const spanOf = a => (Math.max(...a) - Math.min(...a)) / Math.max(1, N - 1);
    st.endPitch = null;
    // fine-pitch ends: members meet the pads at the pads' own lateral positions (ribbon necks down over TAPER mm)
    const fineA = spanOf(latA) <= P.pitch, fineB = spanOf(latB) <= P.pitch;
    const sortA = latA.slice().sort((x, y) => x - y), sortB = latB.slice().sort((x, y) => x - y);
    const TL = Math.min(TAPER, sp.L / 3);
    const bad = new Set(); let inv = 0;
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      if ((endSlot(i) - endSlot(j)) * (latB[i] - latB[j]) < 0) { inv++; bad.add(i); bad.add(j); }
    }
    // members along the spine
    const pitch = sp.s.map(s => pitchAt(st, s));
    const offOf = (k, i) => {
      let o = (k - (N - 1) / 2) * pitch[i];
      const s = sp.s[i];
      if (fineA && s < TL) o = sortA[k] + (o - sortA[k]) * smooth(s / TL);
      if (fineB && sp.L - s < TL) o = sortB[k] + (o - sortB[k]) * smooth((sp.L - s) / TL);
      return o;
    };
    // a clamped corner only matters if its radius is below the outermost member offset there (offsets fold)
    const tightC = [];
    sp.tight.forEach(c => {
      let bi = 0, bd = Infinity; sp.pts.forEach((q, i) => { const d = len(sub(q, c.at)); if (d < bd) { bd = d; bi = i; } });
      const o = Math.max(Math.abs(offOf(0, bi)), Math.abs(offOf(N - 1, bi)));
      if (c.r < o + w / 2) tightC.push(c.at);
    });
    let loops = 0;
    const body = idx.map(mi => {
      const k = slotOf[mi];
      const pts = sp.pts.map((p, i) => add(p, mul(sp.nor[i], offOf(k, i) * sp.mit[i])));
      return pts;
    });
    // regions for serpentines: straight spine stretches outside pinch zones, longest first
    const excl = st.pinches.filter(pk => Math.abs(pk.pitch - P.pitch) > 0.01).map(pk => [pk.u * sp.L - PINCH_FLAT - PINCH_FALL, pk.u * sp.L + PINCH_FLAT + PINCH_FALL]);
    excl.push([-1, Math.min(TAPER, sp.L / 3) + 0.2], [sp.L - Math.min(TAPER, sp.L / 3) - 0.2, sp.L + 1]);
    if (st.swell) excl.push([-1, st.swell.sa + st.swell.E], [st.swell.sb - st.swell.E, sp.L + 1]);
    const regions = [];
    sp.straight.forEach(({ i0, i1 }) => {
      let a = i0 + 3, run = -1;
      for (let i = i0 + 3; i <= i1 - 3 + 1; i++) {
        const ok = i <= i1 - 3 && !excl.some(([x, y]) => sp.s[i] >= x && sp.s[i] <= y);
        if (ok && run < 0) run = i;
        if (!ok && run >= 0) { if (i - 1 > run) regions.push({ i0: run, i1: i - 1 }); run = -1; }
      }
    });
    regions.forEach(r => { r.L = sp.s[r.i1] - sp.s[r.i0]; r.pmin = Math.min(...pitch.slice(r.i0, r.i1 + 1)); });
    regions.sort((x, y) => y.L - x.L);
    const per = Math.max(4 * w, 2 * (w + clr));   // bump pitch >= 3 w and riser spacing >= w + clearance
    const budgetOf = r => Math.max(0, P.guard ? r.pmin / 2 - w - clr : (r.pmin - w - clr) / 2);

    const fanA = [], fanB = [];
    const members = idx.map(mi => {
      const m = bun.members[mi], b = body[mi];
      const fa = fanPath(b[0], mul(sp.tan[0], -1), n0, startPad(m));
      const fb = fanPath(b[b.length - 1], sp.tan[sp.tan.length - 1], n1, endPad(m));
      fanA.push(fa); fanB.push(fb);
      const pw = q => { const pd = board.pads[q]; return pd ? Math.min(w, pd.w, pd.h) : w; };
      const minSp = a => { let d = Infinity; for (let i = 1; i < a.length; i++) d = Math.min(d, a[i] - a[i - 1]); return d; };
      let na = pw(flip ? m.pb : m.pa), nb = pw(flip ? m.pa : m.pb);
      if (fineA) na = Math.max(0.1, Math.min(na, minSp(sortA) - clr - 0.02));
      if (fineB) nb = Math.max(0.1, Math.min(nb, minSp(sortB) - clr - 0.02));
      return { mi, m, slot: slotOf[mi], body: b, fa, fb, neck: [na, nb] };
    });
    // if the 45-degree doglegs at an end cross each other (spine meets the pad row at a slant), fall back to
    // pad stub + straight line: an order-preserving matching between two rows, which cannot cross
    const fansCross = key => {
      for (let x = 0; x < members.length; x++) for (let y = x + 1; y < members.length; y++) {
        const A = members[x][key], B = members[y][key];
        for (let i = 1; i < A.length; i++) for (let j = 1; j < B.length; j++)
          if (G.segSeg(A[i - 1][0], A[i - 1][1], A[i][0], A[i][1], B[j - 1][0], B[j - 1][1], B[j][0], B[j][1]) < 1e-6) return true;
      }
      return false;
    };
    const stubDir = (pi, E, pad) => {
      let d = sub(E, pad);
      if (pi != null && board.pads[pi]) { const sd = padSide(board, pi); d = sd === 'N' ? [0, -1] : sd === 'S' ? [0, 1] : sd === 'E' ? [1, 0] : [-1, 0]; if (dot(d, sub(E, pad)) < 0) d = mul(d, -1); }
      return unit(d);
    };
    const fanStyle = ['45', '45'];
    [['fa', 0], ['fb', 1]].forEach(([key, e]) => {
      if (!fansCross(key) && (e === 0 ? fineA : fineB)) return;
      fanStyle[e] = 'direct';
      const rowPts = members.map(mem => mem[key][mem[key].length - 1]);
      const rowO = spreadAxisNormal(rowPts, centroid(members.map(mem => mem[key][0])));
      members.forEach(mem => {
        const E = mem[key][0], pad = mem[key][mem[key].length - 1];
        const pi = (e === 0) !== flip ? mem.m.pa : mem.m.pb;
        const pd = pi != null ? board.pads[pi] : null, sl = pd ? Math.max(pd.w, pd.h) / 2 + clr + w / 2 : 0.5;
        const stub = add(pad, mul(rowO, Math.min(sl, len(sub(E, pad)) / 2)));
        mem[key] = [E, stub, pad];
      });
    });
    const assemble = (mem, bodyPts) => {
      const pts = mem.fa.slice().reverse().concat(bodyPts.slice(1, -1)).concat(mem.fb);
      return pts;
    };
    members.forEach(mem => { mem.raw = assemble(mem, mem.body); loops += cleanLoops(mem.raw, 90); mem.len0 = polyLen(mem.raw); });
    const target = Math.max(...members.map(m => m.len0));
    // length matching
    members.forEach(mem => {
      mem.A = 0; mem.nb = 0; mem.final = mem.raw; mem.len = mem.len0; mem.capped = false;
      const deficit = target - mem.len0;
      if (!matchPass || !P.match || deficit <= P.tol * 0.5) return;
      const use = regions.map(r => ({ r, n: Math.floor((r.L - 0.2) / per), bud: budgetOf(r) })).filter(x => x.n > 0 && x.bud > 0.01);
      if (!use.length) { mem.capped = true; return; }
      const budget = Math.min(...use.map(x => x.bud));
      const g1 = polyLen(serpentine(mem.body, use[0].r.i0, use[0].r.i1, 1, per, budget, 1)) - (sp.s[use[0].r.i1] - sp.s[use[0].r.i0]);
      const perGain = Math.max(1e-6, g1 / budget);
      const nTot = use.reduce((s, x) => s + x.n, 0);
      // fewest periods that can carry the deficit at full budget, filled longest region first
      let need = Math.min(nTot, Math.max(1, Math.ceil(deficit / (perGain * budget))));
      const alloc = use.map(x => { const k = Math.min(x.n, need); need -= k; return Object.assign({}, x, { n: k }); }).filter(x => x.n > 0);
      const nUse = alloc.reduce((s, x) => s + x.n, 0);
      const side = 1;
      const build = A => {
        let b = mem.body.slice(); // replace regions from the end so indices stay valid
        alloc.slice().sort((x, y) => y.r.i0 - x.r.i0).forEach(x => {
          const rep = serpentine(mem.body, x.r.i0, x.r.i1, x.n, per, A, side);
          b = b.slice(0, x.r.i0).concat(rep).concat(b.slice(x.r.i1 + 1));
        });
        const pts = assemble(mem, b); cleanLoops(pts, 90); return pts;
      };
      let A = Math.min(budget, deficit / (perGain * nUse));
      let pts = build(A), L = polyLen(pts);
      for (let it = 0; it < 6 && Math.abs(target - L) > P.tol * 0.25 && A < budget - 1e-6; it++) {
        const gain = (L - mem.len0) / A; if (gain <= 0) break;
        A = Math.min(budget, A + (target - L) / gain); pts = build(A); L = polyLen(pts);
      }
      mem.A = A; mem.nb = nUse; mem.final = pts; mem.len = L; mem.capped = target - L > P.tol;
    });
    const lens = members.map(m => m.len), lens0 = members.map(m => m.len0);
    // copper width per segment: necks from the pad width up to the member width over fan-out + taper
    members.forEach(mem => {
      const p = mem.final, cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + len(sub(p[i], p[i - 1])));
      const T = cum[cum.length - 1], la = polyLen(mem.fa), lb = polyLen(mem.fb);
      mem.wseg = [w];
      for (let i = 1; i < p.length; i++) {
        const c = (cum[i - 1] + cum[i]) / 2;
        let ww = w;
        if (mem.neck[0] < w && fineA) ww = Math.min(ww, mem.neck[0] + (w - mem.neck[0]) * smooth((c - la - TL / 2) / (TL / 2)));
        if (mem.neck[1] < w && fineB) ww = Math.min(ww, mem.neck[1] + (w - mem.neck[1]) * smooth((T - c - lb - TL / 2) / (TL / 2)));
        mem.wseg.push(ww);
      }
    });
    // layer: on B.Cu, members ending on SMD pads change layer through one via each, placed where the neck ends
    const nets = new Set(bun.members.map(m => m.net));
    const viaD = (board.netclasses.Default && board.netclasses.Default.via) || 0.6;
    const layerVias = [];
    members.forEach(mem => {
      const p = mem.final, cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + len(sub(p[i], p[i - 1])));
      const T = cum[cum.length - 1];
      const smdAt = e => { const pi = (e === 0) !== flip ? mem.m.pa : mem.m.pb; const pd = pi != null ? board.pads[pi] : null; return P.layer === 'B' && (!pd || !pd.drill); };
      const dA = smdAt(0) ? polyLen(mem.fa) + (fineA ? TL : 0.6) : -1, dB = smdAt(1) ? polyLen(mem.fb) + (fineB ? TL : 0.6) : -1;
      mem.lay = [P.layer];
      for (let i = 1; i < p.length; i++) { const c = (cum[i - 1] + cum[i]) / 2; mem.lay.push((dA >= 0 && c < dA) || (dB >= 0 && T - c < dB) ? 'F' : P.layer); }
      const ptAt = d => { let i = 1; while (i < p.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return add(p[i - 1], mul(sub(p[i], p[i - 1]), f)); };
      mem.vias = [];
      if (dA >= 0) mem.vias.push(ptAt(dA)); if (dB >= 0) mem.vias.push(ptAt(T - dB));
      mem.vias.forEach(v => layerVias.push({ p: v, net: mem.m.net }));
    });
    // obstacles: foreign copper within clearance (pads, vias, other nets' tracks when shown) and courtyards, per layer
    const ends = new Set([bun.fa, bun.fb].filter(Boolean));
    let minClr = Infinity; const hitPads = new Set(), hitFps = new Set(), hitVias = new Set(), hitTracks = new Set(), marks = [];
    const grid = st.padGrid;
    const segPoly = (a, b, poly) => {
      if (G.pointInPoly(a[0], a[1], poly) || G.pointInPoly(b[0], b[1], poly)) return 0;
      let d = Infinity; for (let e = 0, f = poly.length - 1; e < poly.length; f = e++) d = Math.min(d, G.segSeg(a[0], a[1], b[0], b[1], poly[f][0], poly[f][1], poly[e][0], poly[e][1])); return d;
    };
    const note = (c, set, key, at) => { if (c < minClr) minClr = c; if (c < clr - 1e-6) { if (!set.has(key)) marks.push(at); set.add(key); } };
    members.forEach(mem => {
      const p = mem.final;
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1], b = p[i], mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, half = len(sub(b, a)) / 2, ly = mem.lay[i], ww = mem.wseg[i];
        for (const pi of grid.query(mx, my, half + 2)) {
          const pd = board.pads[pi]; if (pd.net === mem.m.net && pd.net) continue;
          if (!padOnLayer(pd, ly)) continue;
          const d = pd.poly.length ? segPoly(a, b, pd.poly) : Math.max(0, G.distPointSeg(pd.x, pd.y, a[0], a[1], b[0], b[1]) - Math.max(pd.w, pd.h) / 2);
          note(d - ww / 2, hitPads, pi, [pd.x, pd.y]);
        }
        if (P.routing) for (const vi of st.viaGrid.query(mx, my, half + 1)) {
          const v = board.vias[vi]; if (v.net === mem.m.net) continue;
          note(G.distPointSeg(v.x, v.y, a[0], a[1], b[0], b[1]) - v.d / 2 - ww / 2, hitVias, vi, [v.x, v.y]);
        }
        if (P.routing && P.tracks) for (const ti of st.trackGrid.query(mx, my, half + 1)) {
          const tk = board.tracks[ti]; if (nets.has(tk.net) || tk.layer !== ly + '.Cu') continue;
          note(G.segSeg(a[0], a[1], b[0], b[1], tk.x1, tk.y1, tk.x2, tk.y2) - tk.w / 2 - ww / 2, hitTracks, ti, [(tk.x1 + tk.x2) / 2, (tk.y1 + tk.y2) / 2]);
        }
        for (const lv of layerVias) {
          if (lv.net === mem.m.net || Math.abs(lv.p[0] - mx) > half + 2 || Math.abs(lv.p[1] - my) > half + 2) continue;
          note(G.distPointSeg(lv.p[0], lv.p[1], a[0], a[1], b[0], b[1]) - viaD / 2 - ww / 2, hitVias, 'own' + lv.p.join(), lv.p);
        }
      }
    });
    layerVias.forEach(lv => {
      for (const pi of grid.query(lv.p[0], lv.p[1], viaD + 1)) {
        const pd = board.pads[pi]; if (pd.net === lv.net && pd.net) continue;
        const d = pd.poly.length ? (G.pointInPoly(lv.p[0], lv.p[1], pd.poly) ? 0 : G.distPointPolyEdge(lv.p[0], lv.p[1], pd.poly)) : Math.max(0, len(sub(lv.p, [pd.x, pd.y])) - Math.max(pd.w, pd.h) / 2);
        note(d - viaD / 2, hitPads, pi, [pd.x, pd.y]);
      }
    });
    board.footprints.forEach((f, fi) => {
      if (ends.has(f.ref)) return;
      const bb = f.bbox;
      for (const mem of members) {
        let hit = false;
        for (let i = 0; i < mem.final.length && !hit; i++) {
          const q = mem.final[i];
          if (q[0] < bb[0] - 1 || q[0] > bb[2] + 1 || q[1] < bb[1] - 1 || q[1] > bb[3] + 1) continue;
          if (fpOnLayer(f, mem.lay[Math.max(1, i)]) && G.pointInPoly(q[0], q[1], f.courtyard)) hit = true;
        }
        if (hit) { hitFps.add(fi); break; }
      }
    });
    // tight corners count only where neighbouring members actually come closer than the clearance
    let tightN = 0;
    const bySlot = members.slice().sort((a, b) => a.slot - b.slot);
    tightC.forEach(at => {
      let bad = false;
      for (let k = 0; k + 1 < bySlot.length && !bad; k++) {
        const A = bySlot[k], B = bySlot[k + 1];
        for (let i = 1; i < A.final.length && !bad; i++) {
          if (len(sub(A.final[i], at)) > 4) continue;
          for (let j = 1; j < B.final.length; j++) {
            if (len(sub(B.final[j], at)) > 4) continue;
            const d = G.segSeg(A.final[i - 1][0], A.final[i - 1][1], A.final[i][0], A.final[i][1], B.final[j - 1][0], B.final[j - 1][1], B.final[j][0], B.final[j][1]) - (A.wseg[i] + B.wseg[j]) / 2;
            if (d < clr - 1e-6) { bad = true; break; }
          }
        }
      }
      if (bad) { tightN++; marks.push(at); }
    });
    // member-to-member clearance (adjacent slots; last 1 mm into each pad excluded, pad entry is necked)
    let mmBad = 0;
    for (let k = 0; k + 1 < bySlot.length; k++) {
      const A = bySlot[k], B = bySlot[k + 1], gB = new G.Grid(1.0);
      const keep = (m, q) => len(sub(q, m.final[0])) > 1 && len(sub(q, m.final[m.final.length - 1])) > 1;
      for (let j = 1; j < B.final.length; j++) { const a = B.final[j - 1], b = B.final[j]; gB.insert(j, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, len(sub(b, a)) / 2 + 0.5); }
      let worst = Infinity, at = null;
      for (let i = 1; i < A.final.length; i++) {
        if (!keep(A, A.final[i])) continue;
        const a = A.final[i - 1], b = A.final[i];
        for (const j of gB.query((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, len(sub(b, a)) / 2 + 0.5)) {
          if (!keep(B, B.final[j])) continue;
          const c = B.final[j - 1], e = B.final[j];
          const d = G.segSeg(a[0], a[1], b[0], b[1], c[0], c[1], e[0], e[1]) - (A.wseg[i] + B.wseg[j]) / 2;
          if (d < worst) { worst = d; at = b; }
        }
      }
      if (worst < minClr) minClr = worst;
      if (worst < clr - 1e-6) { mmBad++; marks.push(at); }
    }
    // board outline: member copper must stay inside the outline, clearance away from the edge
    let outBad = 0;
    const ol = board.outline && board.outline.length > 2 ? board.outline : null;
    if (ol) members.forEach(mem => {
      for (let i = 0; i < mem.final.length; i++) {
        const q = mem.final[i];
        if (!G.pointInPoly(q[0], q[1], ol) || G.distPointPolyEdge(q[0], q[1], ol) < P.width / 2 + clr - 1e-6) { outBad++; mem.out = true; marks.push(q); break; }
      }
    });
    let narrow = Infinity;
    pitch.forEach(p => { narrow = Math.min(narrow, (N - 1) * p + w); });
    st.res = {
      N, members, order, inv, bad, target, lens, lens0, regions, per, loops,
      skew0: Math.max(...lens0) - Math.min(...lens0), skew1: Math.max(...lens) - Math.min(...lens),
      minClr, hitPads, hitFps, hitVias, hitTracks, marks, narrow, layerVias, viaD,
      tight: tightN,
      mmBad, outBad,
      viol: hitPads.size + hitFps.size + hitVias.size + hitTracks.size + mmBad + outBad, pitch,
    };
  }

  function blockers(page) {
    const r = page.state.res, b = page.board; if (!r) return [];
    const names = new Set();
    r.hitPads.forEach(i => names.add(b.pads[i].ref)); r.hitFps.forEach(i => names.add(b.footprints[i].ref));
    if (r.mmBad) names.add(r.tight ? 'a bend tighter than the ribbon (members squeezed)' : `${r.mmBad} member pair${r.mmBad > 1 ? 's' : ''} closer than clearance`);
    if (r.outBad) names.add('board edge');
    if (r.hitVias.size) names.add(`${r.hitVias.size} via${r.hitVias.size > 1 ? 's' : ''}`); if (r.hitTracks.size) names.add(`${r.hitTracks.size} track segments`);
    return [...names];
  }
  function setBanner(page) {
    const banner = document.getElementById('bc-banner'); if (!banner) return;
    const st = page.state, r = st.res, syn = page.boardName === 'synthetic-8bit' ? '<b>Synthetic scene</b> (made up, not a KiCad board) · ' : '';
    const lay = `ribbon on <b>${P.layer}.Cu</b>`;
    let msg;
    if (!st.bundle) msg = 'no two-footprint bundle on this board: shift-drag to lasso airwires';
    else if (!r) msg = `<b>${st.bundle.label}</b> · drag from one end of the bundle to the other`;
    else {
      const bl = blockers(page);
      const status = r.viol ? `<span style="color:${CRIT}">${bl.join(', ')} in the way: bend the spine${P.layer === 'F' ? ' or go to B.Cu' : ''}</span>` : '<span style="color:var(--ax-good)">■ clear</span>';
      const scope = P.routing ? 'parts + existing routing checked' : 'bus-first view: other nets\' existing vias and tracks are ignored';
      msg = `<b>${st.bundle.label}</b> · ${lay} · ${status} · ${scope}` + (st.attract ? ' · faint ribbon is a suggestion: drag from one end to the other to draw yours' : '')
        + (r.swellNote ? ` · ${r.swellNote}` : '') + (st.swell && st.swell.blocker ? ` · swell capped by ${st.swell.blocker}` : '');
    }
    banner.innerHTML = syn + msg;
  }
  function isClean(r) { return r && r.viol === 0 && r.inv === 0 && r.members.every(m => r.target - m.len <= P.tol + 1e-9); }
  function update(page) {
    const st = page.state; compute(page); setBanner(page);
    const r = st.res;
    if (!r) {
      ['skew0', 'skew1', 'vias', 'clr', 'viol', 'narrow'].forEach(id => page.set(id, '–'));
      ['skew1', 'vias'].forEach(id => { const sb = document.getElementById('tile-' + id).closest('.ax-tile').querySelector('.ax-sub'); if (sb) sb.textContent = '–'; });
      document.getElementById('tile-clr').style.color = '';
      page.set('match', st.bundle ? 'draw a spine' : 'pick a bundle'); drawChart(page); return;
    }
    page.set('skew0', r.skew0); page.set('skew1', P.match ? r.skew1 : r.skew0);
    const s1 = document.getElementById('tile-skew1').closest('.ax-tile').querySelector('.ax-sub');
    if (s1) s1.textContent = `= ${((P.match ? r.skew1 : r.skew0) * PS_PER_MM).toFixed(1)} ps at 6.0 ps/mm`;
    const lv = r.layerVias.length;
    page.set('vias', lv + r.inv);
    const sub = document.getElementById('tile-vias').closest('.ax-tile').querySelector('.ax-sub');
    if (sub) sub.textContent = `${lv} layer + ${r.inv} crossing`;
    const ce = document.getElementById('tile-clr');
    if (!isFinite(r.minClr)) { page.set('clr', '–'); ce.style.color = ''; }
    else if (r.minClr < 0) { page.set('clr', `−${(-r.minClr).toFixed(2)} overlap`); ce.style.color = CRIT; }
    else { page.set('clr', r.minClr.toFixed(2)); ce.style.color = r.minClr < page.board.rules.clearance - 1e-6 ? CRIT : ''; }
    page.set('viol', r.viol);
    page.set('narrow', r.narrow);
    const inTol = r.members.filter(m => r.target - m.len <= P.tol + 1e-9).length;
    page.set('match', `${inTol}/${r.N} in ±${P.tol.toFixed(2)}`);
    // stopwatch for the assumption: first spine drag -> first clean bus
    const tm = st.timer;
    if (tm && tm.t0 != null && tm.t1 == null && !st.attract && isClean(r)) {
      tm.t1 = performance.now(); page.set('time', (tm.t1 - tm.t0) / 1000);
      const ts = document.getElementById('tile-time').closest('.ax-tile').querySelector('.ax-sub'); if (ts) { ts.dataset.k = 'clean'; ts.textContent = '■ clean at'; ts.style.color = 'var(--ax-good)'; }
    }
    drawChart(page);
  }

  // ---------------- length bar chart (own DOM canvas) ----------------
  let chart, chartCtx, PG = null;
  function drawChart(page) {
    if (!chart) return;
    const st = page.state, r = st.res, bun = st.bundle;
    const dpr = window.devicePixelRatio || 1, Wc = 300;
    const rows = bun ? bun.members.length : 0, H = 46 + rows * 17 + 36;
    if (chart.width !== Wc * dpr || chart.height !== H * dpr) { chart.width = Wc * dpr; chart.height = H * dpr; chart.style.width = Wc + 'px'; chart.style.height = H + 'px'; }
    const c = chartCtx; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, Wc, H);
    const ink = LAB.css('ink') || '#e4e1d8', muted = LAB.css('muted') || '#8a877e';
    c.font = "700 11px 'Roboto Condensed', sans-serif"; c.fillStyle = ink; c.textBaseline = 'alphabetic';
    c.fillText('MEMBER LENGTH, mm', 10, 16);
    c.font = "10px 'Roboto Mono', monospace"; c.fillStyle = muted;
    c.fillText(r ? `target ${r.target.toFixed(2)} · tol ±${P.tol.toFixed(2)}` : 'no spine yet', 10, 30);
    if (!r || !bun) return;
    const x0 = 70, x1 = Wc - 54, lo = Math.max(0, Math.min(...r.lens0, ...r.members.map(m => m.len0)) - 1.5), hi = Math.max(r.target, ...r.lens0) + 0.5;
    const X = v => x0 + (x1 - x0) * (v - lo) / (hi - lo);
    r.members.slice().sort((a, b) => a.slot - b.slot).forEach((mem, k) => {
      const y = 40 + k * 17;
      c.fillStyle = r.bad.has(mem.mi) ? CRIT : muted; c.textAlign = 'right'; c.fillText(mem.m.name.slice(0, 9), x0 - 6, y + 10); c.textAlign = 'left';
      c.strokeStyle = muted; c.lineWidth = 1; c.strokeRect(X(lo) + 0.5, y + 2.5, X(mem.lenBefore != null ? mem.lenBefore : mem.len0) - X(lo), 10);        // before matching
      c.fillStyle = mem.capped && P.match ? WARN : LAB.netColor(page.board, mem.m.net);
      const v = P.match ? mem.len : mem.len0;
      c.fillRect(X(lo), y + 3, Math.max(1, X(v) - X(lo)), 9);
      c.fillStyle = mem.capped && P.match ? WARN : muted;
      const dl = v - r.target; c.fillText((dl >= -0.005 ? '±0.00' : dl.toFixed(2)), x1 + 6, y + 11);
    });
    const yb = 40 + rows * 17;
    c.strokeStyle = ink; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(r.target) + 0.5, 36); c.lineTo(X(r.target) + 0.5, yb); c.stroke();
    c.setLineDash([]); c.globalAlpha = 0.18; c.fillStyle = ink; c.fillRect(X(r.target - P.tol), 36, X(r.target) - X(r.target - P.tol), yb - 36); c.globalAlpha = 1;
    c.fillStyle = muted; c.fillText(`${lo.toFixed(1)}`, x0, yb + 14); c.textAlign = 'right'; c.fillText(`${hi.toFixed(1)}`, x1, yb + 14); c.textAlign = 'left';
    c.textAlign = 'center'; c.fillText('member length, mm (outline = before)', (x0 + x1) / 2, yb + 28); c.textAlign = 'left';
  }

  // ---------------- interaction helpers ----------------
  function tipIn(page, html, px, py) {
    page.tip(html, px, py);
    const t = document.getElementById('lab-tip'), W = page.view.w, H = page.view.h;
    const tw = t.offsetWidth, th = t.offsetHeight;
    let x = px + 14, y = py + 10; if (x + tw > W - 4) x = Math.max(4, px - tw - 14); if (y + th > H - 4) y = Math.max(4, py - th - 10);
    t.style.left = x + 'px'; t.style.top = y + 'px';
  }
  function rdp(pts, eps) {
    if (pts.length < 3) return pts.slice();
    let dmax = 0, idx = 0; const a = pts[0], b = pts[pts.length - 1];
    for (let i = 1; i < pts.length - 1; i++) { const d = G.distPointSeg(pts[i][0], pts[i][1], a[0], a[1], b[0], b[1]); if (d > dmax) { dmax = d; idx = i; } }
    if (dmax <= eps) return [a, b];
    return rdp(pts.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(pts.slice(idx), eps));
  }
  function spineHit(st, x, y) {
    const sp = st.spine; if (!sp) return null;
    let best = null;
    for (let i = 1; i < sp.pts.length; i++) {
      const a = sp.pts[i - 1], b = sp.pts[i], q = G.pointSeg(x, y, a[0], a[1], b[0], b[1]);
      if (!best || q.d < best.d) best = { d: q.d, s: sp.s[i - 1] + q.t * (sp.s[i] - sp.s[i - 1]), i };
    }
    return best;
  }
  function atS(sp, s) {
    let i = 1; while (i < sp.s.length - 1 && sp.s[i] < s) i++;
    const t = (s - sp.s[i - 1]) / ((sp.s[i] - sp.s[i - 1]) || 1);
    return { p: add(sp.pts[i - 1], mul(sub(sp.pts[i], sp.pts[i - 1]), t)), n: sp.nor[i], t: sp.tan[i] };
  }
  function pinchHandlePos(st, pk) {
    const sp = st.spine, q = atS(sp, pk.u * sp.L), N = st.bundle.members.length;
    const half = (N - 1) / 2 * Math.max(st.floor, pk.pitch) + 0.6;
    return add(q.p, mul(q.n, half));
  }
  function ctrlInsert(st, pt) {
    // insert a control point on the control polygon segment nearest pt
    let best = 1, bd = Infinity;
    for (let k = 1; k < st.ctrl.length; k++) {
      const a = st.ctrl[k - 1], b = st.ctrl[k], d = G.distPointSeg(pt[0], pt[1], a[0], a[1], b[0], b[1]);
      if (d < bd) { bd = d; best = k; }
    }
    st.ctrl.splice(best, 0, pt);
  }

  function selectBundle(page, bun, keepSpine, quiet) {
    const st = page.state;
    st.bundle = bun; st.pinches = [];
    if (!keepSpine) { st.ctrl = bun ? suggestSpine(bun) : null; st.attract = true; }
    if (st.ctrl && st.ctrl.length >= 2) st.pinches = [{ u: 0.5, pitch: P.pitch }];
    st.hideNets = new Set(bun ? bun.members.map(m => m.net) : []);
    st.ratsWires = bun ? bun.members.map(m => ({ net: m.net, ax: m.a[0], ay: m.a[1], bx: m.b[0], by: m.b[1] })) : [];
    if (quiet) { compute(page); return; }
    renderChips(page); update(page);
  }

  function fitBundle(page) {
    const st = page.state, pts = st.bundle.members.flatMap(m => [m.a, m.b]).concat(st.ctrl || []);
    const bb = G.bbox(pts), v = page.view;
    // keep clear of the length chart (top-right): fit beside it or below it, whichever is larger
    const box = [bb[0] - 3, bb[1] - 3, bb[2] + 3, bb[3] + 3], w0 = v.w, h0 = v.h, ch = (chart ? chart.clientHeight : 180) + 20;
    v.w = Math.max(200, w0 - 320); v.fit(box, 0.03); const sA = v.scale, oA = [v.ox, v.oy]; v.w = w0;
    v.h = Math.max(200, h0 - ch); v.fit(box, 0.03); v.h = h0;
    if (sA > v.scale) { v.scale = sA; v.ox = oA[0]; v.oy = oA[1]; }
    else { const hc = (box[3] - box[1]) * v.scale; v.oy = Math.max(ch, (h0 - hc) / 2) - box[1] * v.scale; }
  }
  function renderChips(page) {
    const el = document.getElementById('bc-chips'); if (!el) return;
    const st = page.state;
    el.innerHTML = st.bundles.slice(0, 6).map((b, i) => `<button class="bc-chip${st.bundle && st.bundle.key === b.key ? ' on' : ''}" data-i="${i}">${b.label}</button>`).join('')
      + (st.bundle && st.bundle.key === 'lasso' ? `<button class="bc-chip on">${st.bundle.label}</button>` : '');
    el.querySelectorAll('button[data-i]').forEach(btn => btn.addEventListener('click', () => { selectBundle(page, st.bundles[+btn.dataset.i]); fitBundle(page); }));
  }

  // ---------------- page ----------------
  const css = document.createElement('style');
  css.textContent = `
    .lab-tiles { flex-wrap: nowrap; overflow-x: auto; }
    .lab-tiles .ax-tile { min-width: 0; flex: 1 1 0; padding: 6px 10px; }
    .lab-tiles .ax-value { font-size: 19px; white-space: nowrap; }
    .lab-tiles .ax-sub { font-size: 10px; white-space: nowrap; }
    .lab-hint { background: var(--ax-panel); border: 1px solid var(--ax-border); padding: 2px 6px; color: var(--ax-ink) !important; }
    .bc-chips { display: flex; flex-wrap: wrap; gap: 4px; }
    .bc-chip { background: var(--ax-panel); color: var(--ax-muted); border: 1px solid var(--ax-border); border-radius: 0; font-family: var(--ax-font-mono);
      font-size: 11px; padding: 3px 6px; cursor: pointer; }
    .bc-chip:hover { border-color: var(--ax-border-strong); color: var(--ax-ink); }
    .bc-chip.on { border-color: var(--ax-accent); color: var(--ax-ink); box-shadow: var(--ax-glow); }
    .bc-row { display: flex; gap: 6px; align-items: center; font-family: var(--ax-font-mono); font-size: 11px; color: var(--ax-muted); text-transform: uppercase; }
    .bc-row label { display: flex !important; gap: 4px; align-items: center; }
    .lab-stage canvas.bc-chartc { position: static; inset: auto; display: block; }
    .bc-chart { position: absolute; right: 8px; top: 8px; background: var(--ax-panel); border: 1px solid var(--ax-border); pointer-events: none; }
    .bc-chart::before { content: ''; position: absolute; left: -1px; top: -1px; width: 8px; height: 8px; border-left: 2px solid var(--ax-accent); border-top: 2px solid var(--ax-accent); }
    .bc-banner { position: absolute; left: 8px; top: 8px; font-family: var(--ax-font-mono); font-size: 11px; color: var(--ax-ink); background: var(--ax-panel);
      border: 1px solid var(--ax-border); padding: 4px 8px; pointer-events: none; max-width: 52%; }
    .bc-banner b { color: var(--ax-accent); font-weight: 500; }
    .bc-small { font-size: 11px; color: var(--ax-muted); font-family: var(--ax-font); text-transform: none; }
  `;
  document.head.appendChild(css);

  const page = LAB.page({
    num: '17', title: 'Bus curve', stream: 'D generative', board: 'esp32s3', boards: ['esp32s3', 'synthetic-8bit', 'qwiic', 'motor'],
    idea: 'A bundle of nets becomes one object: a <b>ribbon</b> with a spine you draw and a cross-section you edit. Members are offset curves of the spine; the ribbon picks member order, fans out to the pads, and pays back the length each inner member loses on a bend with serpentines it places itself.',
    assumption: 'Routing a bus as one spine plus a cross-section is faster than N single traces, and the automatic ordering, fan-out and length matching need no hand repair. <b>Yes</b> if you route the ESP32 module-to-header bundle in under a minute and would keep it; <b>no</b> if you want to grab individual members.',
    tryThis: ['Drag on the board from just above U1 (the module) over to the J1 header: the whole bus follows your hand, and the length bars re-match live.',
      'Drag a square control point and watch the bars and the serpentines move; double-click the spine to add a point. Drag the diamond pinch handle in to squeeze the ribbon through a gap.',
      'Switch the ribbon to B.Cu or F.Cu and watch vias and violations change; pick the synthetic 8-bit scene from the board menu for a clean length-matching test. Shift-drag lassoes your own bundle of airwires.'],
    faked: ['Skew in ps = max skew, mm × 6.0 ps/mm (one constant for FR-4 microstrip, ε<sub>eff</sub> about 3.2); real delay depends on layer and geometry.',
      'Member length is the measured length of the drawn polyline: fan-out + offset curve + serpentines, mm. Target = longest member. Skew = longest − shortest member, mm.',
      'Serpentines are geometric only: trapezoids of amplitude A ≤ (pitch − width − clearance)/2 (with a guard: pitch/2 − width − clearance), period max(1.0, 2.2 × (width + clearance)) mm. No coupling between bumps, no 3W check beyond that limit.',
      'Single layer. Fan-out crossings are counted (pairs whose far-end pad order disagrees with the ribbon order), not resolved. Vias needed = layer-change vias + fan-out crossings.',
      'Obstacles are detected only: other nets\' pads and vias closer than the board clearance and courtyards of other footprints that a member crosses. Min clearance is member copper edge to foreign copper edge, mm; negative = overlap.',
      'Automatic swell: over the longest straight stretch the pitch eases up to the value that gives every member a bump amplitude budget of 2 × width (pitch = 5w + clearance, or 2(2w + w + clearance) with a guard), capped by Max swell and by the first new obstacle inside the widened ribbon (pads, vias, courtyard corners: a proxy for the true swept area). Bumps are square meanders with filleted corners, bump pitch max(4w, 2(w + clearance)); the count is the fewest that can carry the deficit, then the amplitude is solved against the measured polyline length.',
      'Layer: on B.Cu, only through-hole pads, vias and B-side courtyards obstruct; each member that ends on an SMD pad changes layer through one via (board via size) placed where its neck ends, and the copper before the via is checked on F.Cu. Vias needed = layer-change vias + fan-out crossings.',
      'Obstacles default to <b>parts only (bus routed first)</b>: footprint courtyards and pads on the ribbon\'s layer and through-hole pads. Other nets\' existing vias and tracks are ignored for violations and for the swell cap, because a designer routes the bus first and the rest around it. "+ existing routing" also checks the board\'s vias (and tracks when shown).',
      'Other nets\' existing tracks are hidden unless "other nets\' tracks" is ticked; then they are drawn and checked on the ribbon\'s layer.',
      'Bundle suggestion = signal nets with exactly two pads on the same two footprints, split by IC edge. It knows nothing about real bus membership.',
      'The synthetic 8-bit scene (MCU → SRAM, 8 data lines) is made up in synthetic.js, not a KiCad board.'],
    tiles: [
      { id: 'skew0', label: 'Max skew, unmatched', unit: 'mm', digits: 2 },
      { id: 'skew1', label: 'Max skew, matched', unit: 'mm', digits: 3, sub: '–' },
      { id: 'match', label: 'Members in tolerance' },
      { id: 'vias', label: 'Vias needed', digits: 0, sub: '–' },
      { id: 'clr', label: 'Min clearance, mm' },
      { id: 'viol', label: 'Clearance violations', digits: 0 },
      { id: 'narrow', label: 'Ribbon width, narrowest', unit: 'mm', digits: 2 },
      { id: 'time', label: 'Time to clean bus', unit: 's', digits: 1, sub: 'starts at first drag' },
    ],
    controls: `
      <div class="bc-small">Bundles (nets joining the same two footprints)</div>
      <div class="bc-chips" id="bc-chips"></div>
      <label>Pitch <span><span id="v-pitch">0.80</span> mm</span></label><input type="range" id="c-pitch" min="0.3" max="2" step="0.05" value="0.8">
      <label>Member width <span><span id="v-width">0.25</span> mm</span></label><input type="range" id="c-width" min="0.1" max="0.6" step="0.01" value="0.25">
      <label>Match tolerance <span>± <span id="v-tol">0.10</span> mm</span></label><input type="range" id="c-tol" min="0.02" max="1" step="0.01" value="0.1">
      <div class="bc-row"><span>Corners</span>
        <label><input type="radio" name="corner" value="arc" checked> arc</label>
        <label><input type="radio" name="corner" value="chamfer"> 45° chamfer</label></div>
      <label>Max swell (pitch) <span><span id="v-swell">1.80</span> mm</span></label><input type="range" id="c-swell" min="0.5" max="3" step="0.05" value="1.8">
      <div class="bc-row"><span>Layer</span>
        <label><input type="radio" name="layer" value="F"> F.Cu</label>
        <label><input type="radio" name="layer" value="B"> B.Cu</label></div>
      <div class="bc-row"><span>Obstacles</span>
        <label><input type="radio" name="obst" value="parts" checked> parts only (bus first)</label>
        <label><input type="radio" name="obst" value="routing"> + existing routing</label></div>
      <div class="bc-row"><label><input type="checkbox" id="c-tracks"> show other nets' tracks</label></div>
      <div class="bc-row"><label><input type="checkbox" id="c-match" checked> length match</label>
        <label><input type="checkbox" id="c-guard"> ground guard</label></div>
      <div class="bc-row"><button class="ax-btn" id="c-pinch">Add pinch</button></div>
      <div class="bc-small" id="bc-floor"></div>`,
    hint: 'drag: draw spine · drag squares: reshape · drag diamond: pinch',
    onBoard(page) {
      const st = page.state, b = page.board;
      st.viaGrid = new G.Grid(1.0); b.vias.forEach((v, i) => st.viaGrid.insert(i, v.x, v.y, v.d / 2));
      st.trackGrid = new G.Grid(1.0); b.tracks.forEach((t, i) => st.trackGrid.insert(i, (t.x1 + t.x2) / 2, (t.y1 + t.y2) / 2, Math.hypot(t.x2 - t.x1, t.y2 - t.y1) / 2 + t.w / 2));
      st.padGrid = new G.Grid(1.0);
      b.pads.forEach((p, i) => st.padGrid.insert(i, p.x, p.y, Math.max(p.w, p.h) / 2 + 0.1));
      st.bundles = findBundles(b);
      PG = page; P.width = b.rules.track || 0.25; syncControls();
      let def = st.bundles[0];
      if (page.boardName === 'esp32s3') def = st.bundles.find(x => x.key === 'U1.N>J1') || def;
      // default state: the first (bundle, layer) whose suggested ribbon is clean; else the one with fewest violations
      const cands = [];
      if (def) [def].concat(st.bundles.filter(x => x !== def)).slice(0, 4).forEach(bu => ['F', 'B'].forEach(ly => {
        P.layer = ly; selectBundle(page, bu, false, true); const r = st.res;
        if (r) cands.push({ bu, ly, v: r.viol, vias: r.layerVias.length + r.inv, ok: isClean(r) });
      }));
      cands.sort((x, y) => (y.ok - x.ok) || (x.v - y.v) || (x.vias - y.vias));
      st.defaultChoice = cands.map(c => `${c.bu.key}/${c.ly}: ${c.v} viol${c.ok ? ' clean' : ''}`);
      if (cands.length) { P.layer = cands[0].ly; def = cands[0].bu; } else P.layer = 'F';
      syncControls();
      selectBundle(page, def || null);
      if (def) fitBundle(page);
      setBanner(page);
    },
    onReset(page) {
      Object.assign(P, DEFAULTS);
      $('c-pitch').value = P.pitch; $('c-tol').value = P.tol; $('c-swell').value = P.maxSwell; $('v-swell').textContent = P.maxSwell.toFixed(2);
      document.querySelectorAll('input[name=corner]').forEach(r => { r.checked = r.value === P.corner; });
      document.querySelectorAll('input[name=obst]').forEach(r => { r.checked = r.value === 'parts'; });
      $('c-match').checked = P.match; $('c-guard').checked = P.guard; $('c-tracks').checked = P.tracks;
      page.reload();
    },
    frame(page) {
      const tm = page.state.timer;
      const ts = document.getElementById('tile-time').closest('.ax-tile').querySelector('.ax-sub');
      if (tm && tm.t1 == null) { page.set('time', ((performance.now() - tm.t0) / 1000).toFixed(1)); if (ts && ts.dataset.k !== 'run') { ts.dataset.k = 'run'; ts.textContent = 'running… stops when clean'; ts.style.color = 'var(--ax-warning)'; } }
      else if (!tm && ts && ts.dataset.k !== 'idle') { ts.dataset.k = 'idle'; ts.textContent = 'starts at first drag'; ts.style.color = ''; }
      else if (!tm && page.get('time') !== '–') page.set('time', '–');
    },
    drag: {
      down(page, pt, ev) {
        page.tip(null);
        const st = page.state, v = page.view, tolMm = v.px(9);
        st.drag = null;
        if (ev.shiftKey) { st.drag = { kind: 'lasso', pts: [[pt.x, pt.y]] }; return true; }
        if (!st.bundle) return false;
        if (st.ctrl && !st.attract) {
          for (const pk of st.pinches) { const h = pinchHandlePos(st, pk); if (len(sub(h, [pt.x, pt.y])) < tolMm) { st.drag = { kind: 'pinch', pk }; return true; } }
          for (let k = 0; k < st.ctrl.length; k++) if (len(sub(st.ctrl[k], [pt.x, pt.y])) < tolMm) { st.drag = { kind: 'ctrl', k }; return true; }
        }
        st.drag = { kind: 'draw', pts: [[pt.x, pt.y]] };
        if (!st.timer) st.timer = { t0: performance.now(), t1: null };
        return true;
      },
      move(page, pt) {
        const st = page.state, d = st.drag; if (!d) return;
        const p = [pt.x, pt.y];
        if (d.kind === 'lasso') { d.pts.push(p); return; }
        if (d.kind === 'draw') {
          const last = d.pts[d.pts.length - 1]; if (len(sub(p, last)) < page.view.px(3)) return;
          d.pts.push(p);
          const simp = rdp(d.pts, Math.max(0.5, page.view.px(10)));
          if (len(sub(simp[simp.length - 1], simp[0])) > 1) { st.ctrl = simp; st.attract = false; if (!st.pinches.length) st.pinches = [{ u: 0.5, pitch: P.pitch }]; update(page); }
          return;
        }
        if (d.kind === 'ctrl') { st.ctrl[d.k] = p; update(page); return; }
        if (d.kind === 'pinch') {
          const h = spineHit(st, pt.x, pt.y); if (!h) return;
          const N = st.bundle.members.length;
          d.pk.u = Math.min(0.95, Math.max(0.05, h.s / st.spine.L));
          d.pk.pitch = Math.max(st.floor, Math.min(3, (h.d - 0.6) / ((N - 1) / 2)));
          update(page);
        }
      },
      up(page) {
        page.tip(null);
        const st = page.state, d = st.drag; st.drag = null; if (!d) return;
        if (d.kind === 'lasso' && d.pts.length > 3) {
          const wires = LAB.ratsnest(page.board).filter(w => G.pointInPoly((w.ax + w.bx) / 2, (w.ay + w.by) / 2, d.pts));
          const b = bundleFromWires(page.board, wires);
          if (b) { selectBundle(page, b, false); }
        }
        update(page);
      },
    },
    hover(page, pt) {
      const st = page.state, r = st.res; page.tip(null);
      if (!r || !st.spine) return;
      let best = null;
      r.members.forEach(mem => { const p = mem.final; for (let i = 1; i < p.length; i += 1) { const d = G.distPointSeg(pt.x, pt.y, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]); if (!best || d < best.d) best = { d, mem }; } });
      if (best && best.d < page.view.px(6) + P.width / 2) {
        const m = best.mem;
        tipIn(page, `${m.m.name} · ${m.len.toFixed(2)} mm (unmatched ${m.len0.toFixed(2)})${m.A > 0 ? ` · ${m.nb} bumps, A ${m.A.toFixed(2)} mm` : ''}${m.capped && P.match ? ' · amplitude budget too small' : ''}`, pt.px, pt.py);
      }
    },
    draw(page, ctx, view) {
      const st = page.state, b = page.board, r = st.res;
      LAB.draw.board(ctx, view, b, { tracks: false, vias: false, ratsnest: null });
      ctx.globalAlpha = P.routing ? 1 : 0.3; LAB.draw.vias(ctx, view, b); ctx.globalAlpha = 1;
      // other nets' tracks dimmed; the bundle's own tracks hidden
      if (P.tracks) LAB.draw.tracks(ctx, view, b, { alpha: 0.5, color: t => st.hideNets.has(t.net) ? 'rgba(0,0,0,0)' : t.layer === P.layer + '.Cu' ? LAB.netColor(b, t.net) : 'rgba(120,120,120,0.35)' });
      // flagged footprints
      if (r) r.hitFps.forEach(fi => { ctx.beginPath(); LAB.draw.polyPath(ctx, b.footprints[fi].courtyard); ctx.fillStyle = 'rgba(255,90,74,0.12)'; ctx.fill(); ctx.strokeStyle = CRIT; ctx.lineWidth = view.px(1.2); ctx.stroke(); });
      if (st.bundle && (!r || st.attract)) { ctx.globalAlpha = 0.5; LAB.draw.ratsnest(ctx, view, b, st.ratsWires, { width: 0.8 }); ctx.globalAlpha = 1; }
      if (r) {
        const alpha = st.attract ? 0.85 : 1;
        // ribbon band
        const first = r.members.find(m => m.slot === 0), last = r.members.find(m => m.slot === r.N - 1);
        ctx.globalAlpha = alpha * 0.07; ctx.fillStyle = '#e4e1d8';
        ctx.beginPath(); first.body.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
        for (let i = last.body.length - 1; i >= 0; i--) ctx.lineTo(last.body[i][0], last.body[i][1]); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = alpha;
        // guard traces
        if (P.guard) {
          ctx.strokeStyle = LAB.css('off') || '#5a5c5e'; ctx.lineWidth = P.width; ctx.lineCap = 'round';
          for (let k = 0; k < r.N - 1; k++) {
            ctx.beginPath();
            st.spine.pts.forEach((p, i) => { const o = (k + 0.5 - (r.N - 1) / 2) * r.pitch[i] * st.spine.mit[i]; const q = add(p, mul(st.spine.nor[i], o)); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
            ctx.stroke();
          }
        }
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        r.members.forEach(mem => {
          const p = mem.final;
          ctx.strokeStyle = r.bad.has(mem.mi) || mem.out ? CRIT : (mem.capped && P.match ? WARN : LAB.netColor(b, mem.m.net));
          ctx.lineWidth = P.width;
          if (r.bad.has(mem.mi)) ctx.setLineDash([P.width * 2.5, P.width * 2]);
          // runs of equal width as one path; necked runs segment by segment
          let i = 1;
          while (i < p.length) {
            const ww = mem.wseg[i], ly = mem.lay[i]; ctx.lineWidth = ww; ctx.globalAlpha = alpha * (ly === 'B' ? 0.6 : 1);
            ctx.beginPath(); ctx.moveTo(p[i - 1][0], p[i - 1][1]);
            while (i < p.length && Math.abs(mem.wseg[i] - ww) < 1e-4 && mem.lay[i] === ly) { ctx.lineTo(p[i][0], p[i][1]); i++; }
            ctx.stroke();
          }
          ctx.globalAlpha = alpha;
          mem.vias.forEach(v => {
            ctx.fillStyle = '#b8b5ac'; ctx.beginPath(); ctx.arc(v[0], v[1], r.viaD / 2, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(v[0], v[1], r.viaD / 4, 0, Math.PI * 2); ctx.fill();
          });
          ctx.setLineDash([]);
        });
        // violation marks
        ctx.strokeStyle = CRIT; ctx.lineWidth = view.px(1.5);
        r.marks.forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, view.px(7), 0, Math.PI * 2); ctx.stroke(); });
        ctx.globalAlpha = 1;
        // spine and handles
        const sp = st.spine;
        ctx.strokeStyle = st.attract ? 'rgba(228,225,216,0.35)' : 'rgba(228,225,216,0.6)'; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(4), view.px(4)]);
        ctx.beginPath(); sp.pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke(); ctx.setLineDash([]);
        if (!st.attract) {
          ctx.strokeStyle = 'rgba(228,225,216,0.25)'; ctx.beginPath(); st.ctrl.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
          const hs = view.px(4.5);
          st.ctrl.forEach(p => { ctx.fillStyle = '#0e0f10'; ctx.fillRect(p[0] - hs, p[1] - hs, 2 * hs, 2 * hs); ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1.5); ctx.strokeRect(p[0] - hs, p[1] - hs, 2 * hs, 2 * hs); });
          st.pinches.forEach(pk => {
            const h = pinchHandlePos(st, pk), q = atS(sp, pk.u * sp.L), o = sub(h, q.p), hd = view.px(6);
            ctx.strokeStyle = 'rgba(226,104,60,0.5)'; ctx.lineWidth = view.px(1); ctx.beginPath(); ctx.moveTo(q.p[0] - o[0], q.p[1] - o[1]); ctx.lineTo(h[0], h[1]); ctx.stroke();
            ctx.fillStyle = LAB.ACCENT; ctx.beginPath(); ctx.moveTo(h[0], h[1] - hd); ctx.lineTo(h[0] + hd, h[1]); ctx.lineTo(h[0], h[1] + hd); ctx.lineTo(h[0] - hd, h[1]); ctx.closePath(); ctx.fill();
            view.screen(ctx); const [sx, sy] = view.toScreen(h[0], h[1]);
            ctx.font = "10px 'Roboto Mono', monospace"; ctx.fillStyle = LAB.ACCENT; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            ctx.fillText(`pinch ${Math.max(st.floor, pk.pitch).toFixed(2)} mm pitch`, sx + 10, sy); view.board(ctx);
          });
          if (st.swell) {
            const N = r.N, q = atS(sp, st.swell.mid), h = add(q.p, mul(q.n, -((N - 1) / 2 * st.swell.pitch + 0.6))), hd = view.px(6);
            ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1.5);
            ctx.beginPath(); ctx.moveTo(h[0], h[1] - hd); ctx.lineTo(h[0] + hd, h[1]); ctx.lineTo(h[0], h[1] + hd); ctx.lineTo(h[0] - hd, h[1]); ctx.closePath(); ctx.stroke();
            view.screen(ctx); const [sx, sy] = view.toScreen(h[0], h[1]);
            ctx.font = "10px 'Roboto Mono', monospace"; ctx.fillStyle = LAB.ACCENT; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            ctx.fillText(`auto swell ${st.swell.pitch.toFixed(2)} mm pitch`, sx + 10, sy); view.board(ctx);
          }
        }
      }
      if (st.drag && st.drag.kind === 'lasso') {
        ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(3), view.px(3)]);
        ctx.beginPath(); st.drag.pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
      }
      if (st.drag && st.drag.kind === 'draw') {
        ctx.strokeStyle = 'rgba(226,104,60,0.6)'; ctx.lineWidth = view.px(1);
        ctx.beginPath(); st.drag.pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
      }
    },
  });

  // overlays in the stage
  const stage = document.getElementById('lab-stage');
  const chartBox = document.createElement('div'); chartBox.className = 'bc-chart'; stage.appendChild(chartBox);
  chart = document.createElement('canvas'); chart.className = 'bc-chartc'; chartBox.appendChild(chart); chartCtx = chart.getContext('2d');
  const banner = document.createElement('div'); banner.className = 'bc-banner'; banner.id = 'bc-banner'; stage.appendChild(banner);

  // controls
  function $(id) { return document.getElementById(id); }
  function syncControls() {
    if (!$('c-pitch')) return;
    document.querySelectorAll('input[name=layer]').forEach(r => { r.checked = r.value === P.layer; });
    $('c-width').value = P.width; $('v-width').textContent = P.width.toFixed(2);
    $('v-pitch').textContent = P.pitch.toFixed(2); $('v-tol').textContent = P.tol.toFixed(2);
    const b = PG && PG.board;
    if (b) { const f = minPitch(b); $('c-pitch').min = f.toFixed(2); if (P.pitch < f) { P.pitch = +f.toFixed(2); } $('c-pitch').value = P.pitch; $('v-pitch').textContent = P.pitch.toFixed(2); }
    if (b) $('bc-floor').textContent = `pitch floor = width + clearance${P.guard ? ' (×2 with guard)' : ''} = ${minPitch(b).toFixed(2)} mm (board clearance ${b.rules.clearance} mm)`;
  }
  $('c-pitch').addEventListener('input', e => { const old = P.pitch; P.pitch = +e.target.value; page.state.pinches.forEach(pk => { if (Math.abs(pk.pitch - old) < 1e-9) pk.pitch = P.pitch; }); syncControls(); update(page); });
  $('c-width').addEventListener('input', e => { P.width = +e.target.value; syncControls(); update(page); });
  $('c-tol').addEventListener('input', e => { P.tol = +e.target.value; syncControls(); update(page); });
  $('c-swell').addEventListener('input', e => { P.maxSwell = +e.target.value; $('v-swell').textContent = P.maxSwell.toFixed(2); update(page); });
  document.querySelectorAll('input[name=layer]').forEach(r => r.addEventListener('change', e => { P.layer = e.target.value; update(page); }));
  document.querySelectorAll('input[name=obst]').forEach(r => r.addEventListener('change', e => { P.routing = e.target.value === 'routing'; update(page); }));
  $('c-tracks').addEventListener('change', e => { P.tracks = e.target.checked; update(page); });
  $('c-match').addEventListener('change', e => { P.match = e.target.checked; update(page); });
  $('c-guard').addEventListener('change', e => { P.guard = e.target.checked; syncControls(); update(page); });
  $('c-width').addEventListener('change', () => syncControls());
  document.querySelectorAll('input[name=corner]').forEach(r => r.addEventListener('change', e => { P.corner = e.target.value; update(page); }));
  $('c-pinch').addEventListener('click', () => { const st = page.state; st.attract = false; const u = st.pinches.length ? (st.pinches[st.pinches.length - 1].u + 0.3) % 1 : 0.5; st.pinches.push({ u: Math.max(0.1, Math.min(0.9, u)), pitch: P.pitch }); update(page); });
  page.canvas.addEventListener('dblclick', e => {
    const st = page.state; if (!st.spine || st.attract) return;
    const rc = page.canvas.getBoundingClientRect(), [x, y] = page.view.toBoard(e.clientX - rc.left, e.clientY - rc.top);
    const h = spineHit(st, x, y); if (h && h.d < page.view.px(10) + 3) { ctrlInsert(st, [x, y]); update(page); }
  });
  // first input ends the attract state; first board load happened inside LAB.page before overlays existed
  syncControls(); page.reload();

  // scripted-check hooks
  window.BUS = {
    P, page,
    try(ctrl) { page.state.ctrl = ctrl; page.state.attract = false; update(page); return this.stats(); },
    stats() {
      const r = page.state.res; if (!r) return null;
      let selfX = 0;
      r.members.forEach(m => {
        const p = m.final;
        for (let i = 1; i < p.length; i++) for (let j = i + 2; j < p.length; j++) {
          if (G.segsIntersect(p[i - 1][0], p[i - 1][1], p[i][0], p[i][1], p[j - 1][0], p[j - 1][1], p[j][0], p[j][1])) {
            // touching consecutive-ish collinear points are not crossings
            const a = p[i], b = p[j - 1]; if (j === i + 1 || (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9)) continue; selfX++;
          }
        }
      });
      // closest approach between different members, copper edge to edge, outside pad entry (1 mm)
      let memberGap = Infinity, memberX = 0, gapAt = null;
      const keep = (m, q) => len(sub(q, m.final[0])) > 1 && len(sub(q, m.final[m.final.length - 1])) > 1;
      for (let x = 0; x < r.members.length; x++) for (let y = x + 1; y < r.members.length; y++) {
        const A = r.members[x].final, B = r.members[y].final;
        for (let i = 1; i < A.length; i++) {
          if (!keep(r.members[x], A[i])) continue;
          for (let j = 1; j < B.length; j++) {
            if (!keep(r.members[y], B[j])) continue;
            if (Math.abs(A[i][0] - B[j][0]) > 3 || Math.abs(A[i][1] - B[j][1]) > 3) continue;
            const mx = r.members[x], my = r.members[y];
            const wa = mx.wseg[i], wb = my.wseg[j];
            const d = G.segSeg(A[i - 1][0], A[i - 1][1], A[i][0], A[i][1], B[j - 1][0], B[j - 1][1], B[j][0], B[j][1]) - (wa + wb) / 2;
            if (d < memberGap) { memberGap = d; gapAt = [+A[i][0].toFixed(2), +A[i][1].toFixed(2), r.members[x].m.name, r.members[y].m.name, i, A.length]; } if (d < -(wa + wb) / 2 + 1e-9) memberX++;
          }
        }
      }
      memberGap = +memberGap.toFixed(3);
      return { N: r.N, skew0: +r.skew0.toFixed(4), skew1: +r.skew1.toFixed(4), tol: P.tol, inTol: r.members.every(m => r.target - m.len <= P.tol + 1e-9), capped: r.members.filter(m => m.capped).length,
        selfX, memberX, memberGap, gapAt, clearance: page.board.rules.clearance, hitPads: [...r.hitPads].map(i => page.board.pads[i].ref + '.' + page.board.pads[i].num), hitFps: [...r.hitFps].map(i => page.board.footprints[i].ref), inv: r.inv, viol: r.viol, nbumps: r.members.map(m => m.nb), amp: r.members.map(m => +m.A.toFixed(3)), swell: page.state.swell && +page.state.swell.pitch.toFixed(2), layer: P.layer, layerVias: r.layerVias.length, hitVias: [...r.hitVias].map(k => typeof k === "number" ? [page.board.vias[k].x, page.board.vias[k].y].map(v => +v.toFixed(2)).join(",") : k).slice(0, 12), hitTracks: r.hitTracks.size, loopsCleaned: r.loops, minClr: +r.minClr.toFixed(3), attract: !!page.state.attract, ctrl: page.state.ctrl.map(p => p.map(v => +v.toFixed(2))) };
    },
  };
})();
