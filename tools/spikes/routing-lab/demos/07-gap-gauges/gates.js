/* 07 gap-gauges: gate graph and negotiated global router. Pure functions over kit board data; no DOM.
   Global: window.GG. Units mm. Runs in the browser and under node (set window.LAB first). */
(function () {
  'use strict';
  const G = LAB.geom;
  const GG = window.GG = {};

  /** closest points between two closed polygons: {d, ax, ay, bx, by}; d = 0 if they overlap */
  function polyPolyClosest(a, b) {
    let best = { d: Infinity, ax: 0, ay: 0, bx: 0, by: 0 };
    if (G.pointInPoly(a[0][0], a[0][1], b) || G.pointInPoly(b[0][0], b[0][1], a)) {
      const ca = G.polyCentroid(a), cb = G.polyCentroid(b);
      return { d: 0, ax: ca[0], ay: ca[1], bx: cb[0], by: cb[1] };
    }
    const side = (P, Q, flip) => {
      for (const v of P) for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) {
        const r = G.pointSeg(v[0], v[1], Q[j][0], Q[j][1], Q[i][0], Q[i][1]);
        if (r.d < best.d) best = flip ? { d: r.d, ax: r.x, ay: r.y, bx: v[0], by: v[1] } : { d: r.d, ax: v[0], ay: v[1], bx: r.x, by: r.y };
      }
    };
    side(a, b, false); side(b, a, true);
    return best;
  }
  function pointPolyClosest(x, y, poly) {
    if (G.pointInPoly(x, y, poly)) return { d: 0, x, y };
    let best = { d: Infinity, x, y };
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const r = G.pointSeg(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
      if (r.d < best.d) best = { d: r.d, x: r.x, y: r.y };
    }
    return best;
  }
  GG.polyPolyClosest = polyPolyClosest;

  /** points along the board outline every ~sp mm (stable for a given outline) */
  function outlineSamples(board) {
    const o = board.outline; let per = 0;
    for (let i = 0; i < o.length; i++) { const a = o[i], b = o[(i + 1) % o.length]; per += Math.hypot(b[0] - a[0], b[1] - a[1]); }
    const sp = Math.max(0.8, Math.min(2.5, per / 100)), out = [];
    let carry = 0;
    for (let i = 0; i < o.length; i++) {
      const a = o[i], b = o[(i + 1) % o.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let s = carry;
      while (s < L) { out.push([a[0] + (b[0] - a[0]) * s / L, a[1] + (b[1] - a[1]) * s / L]); s += sp; }
      carry = s - L;
    }
    return out;
  }

  /** nets carried as planes: any net with a zone (spec: plane nets excluded by default) */
  GG.planeNets = function (board) { const s = new Set(); for (const z of board.zones) if (z.net) s.add(z.net); return s; };

  /**
   * Build the gate graph. opts: {layer, w, clr, nLayers, planes (bool: include plane nets), closed (Set of gate keys)}.
   * Returns model {V, tri, gates, triEdges, vertTris, conns, ...}.
   */
  GG.build = function (board, opts) {
    const layer = opts.layer || 'F.Cu', w = opts.w, clr = opts.clr, nL = opts.nLayers || 1, closed = opts.closed || new Set(), cache = opts.cache;
    const V = [], padVert = new Map(), seen = new Map();
    board.pads.forEach((p, pi) => {
      if (!p.layers.includes(layer) || p.npth) return;
      const k = p.x.toFixed(4) + ',' + p.y.toFixed(4);
      if (seen.has(k)) { padVert.set(pi, seen.get(k)); return; }
      const vi = V.length; V.push({ kind: 'pad', pi, fp: p.fp, net: p.net, x: p.x, y: p.y, poly: p.poly, label: 'p' + pi });
      seen.set(k, vi); padVert.set(pi, vi);
    });
    const nPadV = V.length;
    if (!board._ggOutline) board._ggOutline = outlineSamples(board);
    board._ggOutline.forEach((q, i) => V.push({ kind: 'edge', x: q[0], y: q[1], label: 'o' + i }));

    const raw = G.delaunay(V.map(v => [v.x, v.y]));
    const tri = [];
    for (let t = 0; t < raw.length; t += 3) {
      const a = V[raw[t]], b = V[raw[t + 1]], c = V[raw[t + 2]];
      const ar = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (Math.abs(ar) < 1e-9) continue;
      if (!G.pointInPoly((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, board.outline)) continue;
      tri.push([raw[t], raw[t + 1], raw[t + 2]]);
    }
    const edgeIdx = new Map(), gates = [], triEdges = [], vertTris = V.map(() => []);
    tri.forEach((T, ti) => {
      const te = [];
      for (let e = 0; e < 3; e++) {
        const a = Math.min(T[e], T[(e + 1) % 3]), b = Math.max(T[e], T[(e + 1) % 3]), k = a * 100000 + b;
        let gi = edgeIdx.get(k);
        if (gi === undefined) { gi = gates.length; edgeIdx.set(k, gi); gates.push({ a, b, tris: [] }); }
        gates[gi].tris.push(ti); te.push(gi);
      }
      triEdges.push(te); vertTris[T[0]].push(ti); vertTris[T[1]].push(ti); vertTris[T[2]].push(ti);
    });
    for (const g of gates) {
      const A = V[g.a], B = V[g.b];
      g.key = A.label + '|' + B.label;
      g.wall = A.kind === 'edge' && B.kind === 'edge';
      if (g.wall) { g.gap = 0; g.cap = 0; g.mx = (A.x + B.x) / 2; g.my = (A.y + B.y) / 2; g.p = [A.x, A.y, B.x, B.y]; continue; }
      let r;
      if (A.kind === 'pad' && B.kind === 'pad') {
        // gap cache keyed by pad pair, valid while both pad polygons are where they were
        const q = P => P[0][0] + ',' + P[0][1] + ',' + P[P.length >> 1][0] + ',' + P[P.length >> 1][1], sig = q(A.poly) + ';' + q(B.poly), ce = cache && cache.get(g.key);
        if (ce && ce.sig === sig) r = ce.r; else { r = polyPolyClosest(A.poly, B.poly); if (cache) cache.set(g.key, { sig, r }); }
      }
      else { const P = A.kind === 'pad' ? A : B, E = A.kind === 'pad' ? B : A, c = pointPolyClosest(E.x, E.y, P.poly); r = { d: c.d, ax: c.x, ay: c.y, bx: E.x, by: E.y }; }
      g.gap = r.d; g.p = [r.ax, r.ay, r.bx, r.by];
      g.mx = (r.ax + r.bx) / 2; g.my = (r.ay + r.by) / 2;
      g.closed = closed.has(g.key);
      g.cap1 = Math.max(0, Math.floor((g.gap - clr) / (w + clr) + 1e-9));
      g.cap = g.closed ? 0 : g.cap1 * nL;
      g.samefp = A.kind === 'pad' && B.kind === 'pad' && A.fp === B.fp;
    }

    // connections: per-net MST over this layer's pad vertices (Prim), fixed order by net id
    const planes = GG.planeNets(board), conns = [];
    for (let ni = 1; ni < board.nets.length; ni++) {
      const n = board.nets[ni]; if (!n.pads || n.pads.length < 2) continue;
      if (n.intent && n.intent.kind === 'nc') continue;
      if (!opts.planes && planes.has(ni)) continue;
      const vs = [...new Set(n.pads.filter(pi => padVert.has(pi)).map(pi => padVert.get(pi)))];
      const m = vs.length; if (m < 2) continue;
      const inT = new Array(m).fill(false), best = new Array(m).fill(Infinity), from = new Array(m).fill(-1); best[0] = 0;
      for (let it = 0; it < m; it++) {
        let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
        inT[u] = true;
        if (from[u] >= 0) conns.push({ net: ni, s: vs[from[u]], t: vs[u], len: best[u] });
        for (let i = 0; i < m; i++) if (!inT[i]) { const d = Math.hypot(V[vs[i]].x - V[vs[u]].x, V[vs[i]].y - V[vs[u]].y); if (d < best[i]) { best[i] = d; from[i] = u; } }
      }
    }
    return { V, nPadV, padVert, tri, gates, edgeIdx, triEdges, vertTris, conns, opts, board };
  };

  // ---------- negotiated congestion (PathFinder style) ----------
  const PF0 = 2, PF_GROW = 1.5, HIST_STEP = 0.5, MAX_PASS = 24;
  GG.params = { PF0, PF_GROW, HIST_STEP, MAX_PASS };

  GG.newState = function (M) {
    const nG = M.gates.length, nN = nG * 2;
    return {
      occ: new Int32Array(nG), hist: new Float64Array(nG), paths: M.conns.map(() => null), plen: M.conns.map(() => 0),
      pass: 0, ci: 0, pf: PF0, changed: false, quiet: 0, done: M.conns.length === 0, unrouted: 0,
      dist: new Float64Array(nN), prev: new Int32Array(nN), stamp: new Int32Array(nN), fin: new Int32Array(nN), gen: 0,
    };
  };

  function heapPush(h, c, n) { h.push([c, n]); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
  function heapPop(h) {
    const top = h[0], last = h.pop();
    if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
    return top;
  }

  /** route connection c; returns {gates:[gate ids in order], len} or null if no path */
  function routeOne(M, S, c) {
    const V = M.V, gates = M.gates, s = c.s, t = c.t, sv = V[s], tv = V[t];
    if (M.edgeIdx.has(Math.min(s, t) * 100000 + Math.max(s, t))) return { gates: [], len: Math.hypot(tv.x - sv.x, tv.y - sv.y) };
    const gen = ++S.gen, dist = S.dist, prev = S.prev, stamp = S.stamp, fin = S.fin, h = [];
    const cost = gi => { const g = gates[gi]; return (1 + S.hist[gi]) * (1 + S.pf * Math.max(0, S.occ[gi] + 1 - g.cap)); };
    const usable = gi => { const g = gates[gi]; return !g.wall && !g.closed && g.cap > 0 && g.tris.length === 2 && g.a !== s && g.b !== s && g.a !== t && g.b !== t; };
    const relax = (gi, fromTri, d0, x0, y0, pn) => {
      const g = gates[gi], T2 = g.tris[0] === fromTri ? g.tris[1] : g.tris[0], node = gi * 2 + (T2 === g.tris[0] ? 0 : 1);
      const nd = d0 + Math.hypot(g.mx - x0, g.my - y0) * cost(gi);
      if (stamp[node] !== gen) { stamp[node] = gen; dist[node] = Infinity; fin[node] = 0; }
      if (nd < dist[node]) { dist[node] = nd; prev[node] = pn; heapPush(h, nd, node); }
    };
    for (const T of M.vertTris[s]) for (const gi of M.triEdges[T]) if (usable(gi)) relax(gi, T, 0, sv.x, sv.y, -1);
    let best = Infinity, bestNode = -1;
    while (h.length) {
      const [d, node] = heapPop(h);
      if (d >= best) break;
      if (fin[node] && stamp[node] === gen) continue; fin[node] = 1;
      const gi = node >> 1, g = gates[gi], T = g.tris[node & 1], Tv = M.tri[T];
      if (Tv[0] === t || Tv[1] === t || Tv[2] === t) { const tot = d + Math.hypot(tv.x - g.mx, tv.y - g.my); if (tot < best) { best = tot; bestNode = node; } continue; }
      for (const hi of M.triEdges[T]) if (hi !== gi && usable(hi)) relax(hi, T, d, g.mx, g.my, node);
    }
    if (bestNode < 0) return null;
    const seq = []; for (let n = bestNode; n >= 0; n = prev[n]) seq.push(n >> 1);
    seq.reverse();
    let len = 0, x = sv.x, y = sv.y;
    for (const gi of seq) { len += Math.hypot(gates[gi].mx - x, gates[gi].my - y); x = gates[gi].mx; y = gates[gi].my; }
    len += Math.hypot(tv.x - x, tv.y - y);
    return { gates: seq, len };
  }

  const same = (a, b) => { if (a === b) return true; if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };

  /** advance the negotiation until done or budget (ms) spent. Returns true if anything changed. */
  GG.step = function (M, S, budgetMs) {
    if (S.done) return false;
    const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
    let any = false;
    while (!S.done) {
      const c = M.conns[S.ci], old = S.paths[S.ci];
      if (old) for (const gi of old) S.occ[gi]--;
      const r = routeOne(M, S, c), np = r ? r.gates : null;
      if (np) for (const gi of np) S.occ[gi]++;
      if (!same(old, np)) { S.changed = true; any = true; }
      S.paths[S.ci] = np; S.plen[S.ci] = r ? r.len : 0;
      if (++S.ci >= M.conns.length) {
        S.ci = 0; S.pass++;
        let over = 0;
        for (let gi = 0; gi < M.gates.length; gi++) { const o = S.occ[gi] - M.gates[gi].cap; if (o > 0) { over += o; S.hist[gi] += HIST_STEP * o; } }
        S.quiet = S.changed ? 0 : S.quiet + 1;
        // stop once the assignment survives a whole pass unchanged (twice if anything still overflows)
        if ((S.quiet >= 1 && over === 0) || S.quiet >= 2 || S.pass >= MAX_PASS) S.done = true;
        S.changed = false; S.pf *= PF_GROW;
      }
      if (budgetMs != null && (typeof performance !== 'undefined' ? performance : Date).now() - t0 > budgetMs && S.pass > 0) break;
    }
    return any;
  };

  /** all live numbers from model + state */
  GG.metrics = function (M, S) {
    let over = 0, nOver = 0, worst = -1, wKey = -Infinity, glen = 0, slen = 0, unrouted = 0, nClosed = 0;
    const gateConns = M.gates.map(() => []);
    M.conns.forEach((c, i) => { const p = S.paths[i]; if (!p) { unrouted++; return; } slen += c.len; glen += S.plen[i]; for (const gi of p) gateConns[gi].push(i); });
    M.gates.forEach((g, gi) => {
      if (g.closed) nClosed++;
      const d = S.occ[gi], o = d - g.cap; if (d <= 0) return;
      if (o > 0) { over += o; nOver++; }
      const k = o * 1000 + d / Math.max(g.cap, 0.5);
      if (k > wKey) { wKey = k; worst = gi; }
    });
    const blocked = []; M.conns.forEach((c, i) => { if (!S.paths[i]) blocked.push(i); });
    return { over, nOver, worst, glen, slen, nRouted: M.conns.length - unrouted, unrouted, blocked, nClosed, nConn: M.conns.length, gateConns, pass: S.pass, done: S.done };
  };

  /** THE solve: pure function of (placement, settings, closed gates). Fresh state, fixed order, run to the stop rule.
      Used for the live result at rest and for the shipped snapshot. */
  GG.solve = function (board, opts) { const M = GG.build(board, opts), S = GG.newState(M); GG.step(M, S, null); return { M, S, m: GG.metrics(M, S) }; };
})();
