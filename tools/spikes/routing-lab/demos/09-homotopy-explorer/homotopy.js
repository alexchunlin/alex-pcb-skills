/* 09 homotopy-explorer solver. Plain functions, no DOM, so node can test it (bench.js).
   Global: window.HOMO. Needs LAB.geom (kit lab.js). Units mm, KiCad frame. One layer: F.Cu. */
(function () {
  'use strict';
  const H = window.HOMO = {};
  const G = LAB.geom;
  const hyp = Math.hypot;

  const onF = p => p.layers.includes('F.Cu') || p.layers.includes('*.Cu');
  H.onF = onF;
  function padPoly(p) {
    if (p.poly && p.poly.length >= 3) return p.poly;
    const r = Math.max(p.w, p.h) / 2, out = [];
    for (let i = 0; i < 16; i++) { const a = i / 16 * 2 * Math.PI; out.push([p.x + r * Math.cos(a), p.y + r * Math.sin(a)]); }
    return out;
  }

  // ---------- connections and shipped routes (original copper, F.Cu only) ----------
  /** Graph of one net's F.Cu track segments. Nodes snapped at 5 um; T-junctions split. */
  function netGraph(board, net) {
    const segs = board.tracks.filter(t => t.net === net && t.layer === 'F.Cu');
    const nodes = [], adj = [];
    const key = (x, y) => Math.round(x * 200) + ',' + Math.round(y * 200);
    const idx = new Map();
    const node = (x, y) => { const k = key(x, y); let i = idx.get(k); if (i == null) { i = nodes.length; idx.set(k, i); nodes.push([x, y]); adj.push([]); } return i; };
    // split segments at endpoints of other segments lying on them (T-junctions)
    const ends = []; for (const s of segs) ends.push([s.x1, s.y1], [s.x2, s.y2]);
    for (const s of segs) {
      const cuts = [[0, s.x1, s.y1], [1, s.x2, s.y2]];
      for (const e of ends) {
        const r = G.pointSeg(e[0], e[1], s.x1, s.y1, s.x2, s.y2);
        if (r.d < 0.01 && r.t > 0.001 && r.t < 0.999) cuts.push([r.t, e[0], e[1]]);
      }
      cuts.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < cuts.length; i++) {
        const a = node(cuts[i - 1][1], cuts[i - 1][2]), b = node(cuts[i][1], cuts[i][2]);
        if (a === b) continue; const L = hyp(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]);
        adj[a].push([b, L, s.w]); adj[b].push([a, L, s.w]);
      }
    }
    return { nodes, adj };
  }
  function nodesInPad(gr, p) {
    const out = [], poly = padPoly(p);
    gr.nodes.forEach((n, i) => { if (G.pointInPoly(n[0], n[1], poly) || hyp(n[0] - p.x, n[1] - p.y) < 0.02) out.push(i); });
    return out;
  }
  /** Shipped single-layer routes of one net: every pad pair joined by an F.Cu chain that passes through no third pad. */
  function shippedPairs(board, net) {
    const n = board.nets[net], pads = n.pads.filter(i => onF(board.pads[i]));
    const gr = netGraph(board, net); if (!gr.nodes.length) return [];
    const inPad = pads.map(pi => nodesInPad(gr, board.pads[pi]));
    const owner = new Array(gr.nodes.length).fill(-1);
    inPad.forEach((ns, k) => ns.forEach(i => { if (owner[i] < 0) owner[i] = k; }));
    const out = [];
    pads.forEach((pa, ka) => {
      if (!inPad[ka].length) return;
      const pw = new Array(gr.nodes.length).fill(Infinity), dist = new Array(gr.nodes.length).fill(Infinity), prev = new Array(gr.nodes.length).fill(-1), done = new Array(gr.nodes.length).fill(false);
      for (const i of inPad[ka]) dist[i] = 0;
      for (;;) {
        let u = -1; for (let i = 0; i < dist.length; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
        if (u < 0) break; done[u] = true;
        if (owner[u] >= 0 && owner[u] !== ka) continue; // reached another pad: stop here, do not pass through
        for (const [v, L, tw] of gr.adj[u]) if (dist[u] + L < dist[v]) { dist[v] = dist[u] + L; prev[v] = u; pw[v] = tw; }
      }
      pads.forEach((pb, kb) => {
        if (kb <= ka) return;
        let best = -1; for (const i of inPad[kb]) if (dist[i] < Infinity && (best < 0 || dist[i] < dist[best])) best = i;
        if (best < 0) return;
        const chain = []; let wmin = Infinity; for (let i = best; i >= 0; i = prev[i]) { chain.push(gr.nodes[i]); if (prev[i] >= 0) wmin = Math.min(wmin, pw[i]); }
        chain.reverse();
        const A = board.pads[pa], B = board.pads[pb];
        const poly = [[A.x, A.y]].concat(chain, [[B.x, B.y]]);
        out.push({ pa, pb, poly, w: wmin, len: dist[best] });
      });
    });
    return out;
  }
  /**
   * Connections of a board: per net (not ground, not nc), the minimum spanning tree over F.Cu pads, plus every pad
   * pair the shipped F.Cu copper joins directly. Each gets shipped: {status:'ok', poly} | {status:'layer'} | {status:'none'}.
   */
  H.connections = function (board) {
    const out = [], seen = new Map();
    for (let net = 1; net < board.nets.length; net++) {
      const n = board.nets[net]; const kind = n.intent ? n.intent.kind : 'signal';
      if (kind === 'ground' || kind === 'nc') continue;
      const pads = n.pads.filter(i => onF(board.pads[i])); if (pads.length < 2) continue;
      const add = (pa, pb, why) => {
        if (pa > pb) [pa, pb] = [pb, pa]; const k = pa + ',' + pb;
        if (seen.has(k)) { seen.get(k).why.add(why); return seen.get(k); }
        const c = { id: out.length, net, pa, pb, why: new Set([why]), shipped: { status: 'none' } }; seen.set(k, c); out.push(c); return c;
      };
      // MST (Prim)
      const m = pads.length, inT = new Array(m).fill(false), best = new Array(m).fill(Infinity), from = new Array(m).fill(-1); best[0] = 0;
      for (let it = 0; it < m; it++) {
        let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
        inT[u] = true; if (from[u] >= 0) add(pads[from[u]], pads[u], 'mst');
        const pu = board.pads[pads[u]];
        for (let i = 0; i < m; i++) if (!inT[i]) { const p = board.pads[pads[i]], d = hyp(p.x - pu.x, p.y - pu.y); if (d < best[i]) { best[i] = d; from[i] = u; } }
      }
      for (const s of shippedPairs(board, net)) { const c = add(s.pa, s.pb, 'shipped'); c.shipped = { status: 'ok', w: s.w, len: s.len, poly: s.pa === c.pa ? s.poly : s.poly.slice().reverse() }; }
      const layerChange = board.tracks.some(t => t.net === net && t.layer !== 'F.Cu') || board.vias.some(v => v.net === net);
      const zone = board.zones.some(z => z.net === net);
      for (const c of out) if (c.net === net && c.shipped.status !== 'ok') c.shipped = { status: layerChange ? 'layer' : zone ? 'zone' : 'none' };
    }
    return out;
  };

  // ---------- substrate: triangulation over F.Cu pad centres and outline points ----------
  /**
   * opt: {w, clr, tmin, edgeStep}. Returns a context C used by enumerate/tighten. Pads of every net are vertices;
   * which ones are obstacles depends on the connection's net.
   */
  H.build = function (board, opt) {
    const clr = opt.clr, step = opt.edgeStep || 1.5, cache = opt.gapCache;
    const verts = [], padVert = new Map(), key = new Map();
    const P = board.pads;
    P.forEach((p, i) => {
      if (!onF(p)) return;
      const k = Math.round(p.x * 1000) + ',' + Math.round(p.y * 1000);
      if (key.has(k)) { padVert.set(i, key.get(k)); return; }
      key.set(k, verts.length); padVert.set(i, verts.length); verts.push({ x: p.x, y: p.y, pad: i });
    });
    // outline points, at most `step` apart, none closer than 0.5 mm to another vertex
    const rings = [board.outline].concat(board.outline_holes || []);
    const near = (x, y, d) => { for (const v of verts) if (Math.abs(v.x - x) < d && Math.abs(v.y - y) < d && hyp(v.x - x, v.y - y) < d) return true; return false; };
    for (const ring of rings) {
      let acc = step;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length], L = hyp(b[0] - a[0], b[1] - a[1]);
        let s = 0;
        while (acc + (L - s) >= step) { s += step - acc; acc = 0; const t = L ? s / L : 0; const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; if (!near(x, y, 0.5)) verts.push({ x, y, pad: -1 }); }
        acc += L - s;
      }
    }
    const raw = G.delaunay(verts.map(v => [v.x, v.y]));
    const tv = [];
    for (let t = 0; t < raw.length; t += 3) {
      const a = verts[raw[t]], b = verts[raw[t + 1]], c = verts[raw[t + 2]];
      const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3;
      if (!G.pointInPoly(cx, cy, board.outline)) continue;
      if ((board.outline_holes || []).some(h => G.pointInPoly(cx, cy, h))) continue;
      if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) < 1e-9) continue;
      tv.push(raw[t], raw[t + 1], raw[t + 2]);
    }
    const T = tv.length / 3, tn = new Int32Array(T * 3).fill(-1), te = new Int32Array(T * 3);
    const eA = [], eB = [], eGap = [], emap = new Map(), vertTris = verts.map(() => []);
    for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) {
      const a = tv[t * 3 + e], b = tv[t * 3 + (e + 1) % 3], k = a < b ? a * 100000 + b : b * 100000 + a;
      const o = emap.get(k); let id;
      if (!o) { id = eA.length; eA.push(a); eB.push(b); eGap.push(null); emap.set(k, { id, t, e }); }
      else { id = o.id; tn[t * 3 + e] = o.t; tn[o.t * 3 + o.e] = t; }
      te[t * 3 + e] = id;
      if (e === 0) { vertTris[tv[t * 3]].push(t); vertTris[tv[t * 3 + 1]].push(t); vertTris[tv[t * 3 + 2]].push(t); }
    }
    // copper gap of a gate, computed lazily (enumeration touches only gates near the connection):
    // pad-pad polygon distance, pad-edge point distance, edge-edge open
    const polys = new Map(), polyOf = i => { let q = polys.get(i); if (!q) { q = padPoly(P[i]); polys.set(i, q); } return q; };
    const gapOf = id => {
      if (eGap[id] != null) return eGap[id];
      const a = verts[eA[id]], b = verts[eB[id]];
      if (a.pad >= 0 && b.pad >= 0) {
        const pa = P[a.pad], pb = P[b.pad], d = hyp(pa.x - pb.x, pa.y - pb.y), ra = Math.max(pa.w, pa.h) * 0.75, rb = Math.max(pb.w, pb.h) * 0.75;
        // cache keyed on the pad pair and both positions, so dragging one part recomputes only its own gates
        const ck = a.pad < b.pad ? a.pad + ',' + b.pad : b.pad + ',' + a.pad, sig = pa.x + ',' + pa.y + ',' + pb.x + ',' + pb.y, hit = cache && cache.get(ck);
        if (hit && hit.sig === sig) eGap[id] = hit.gap;
        else { eGap[id] = d - ra - rb > 2 ? d - ra - rb : G.polyPoly(polyOf(a.pad), polyOf(b.pad)); if (cache) cache.set(ck, { sig, gap: eGap[id] }); }
      } else if (a.pad >= 0 || b.pad >= 0) {
        const v = a.pad >= 0 ? b : a, p = a.pad >= 0 ? a.pad : b.pad;
        eGap[id] = G.pointInPoly(v.x, v.y, polyOf(p)) ? 0 : G.distPointPolyEdge(v.x, v.y, polyOf(p));
      } else eGap[id] = Infinity;
      return eGap[id];
    };
    // obstacle grid for projection: flat polygons, bounding radius
    const cell = 1.0, RMAX = 0.7, grid = new Map(), pad = [];
    P.forEach((p, i) => {
      if (!onF(p)) return;
      const poly = polyOf(i); let R = 0; for (const q of poly) R = Math.max(R, hyp(q[0] - p.x, q[1] - p.y));
      const fl = new Float64Array(poly.length * 2); poly.forEach((q, j) => { fl[j * 2] = q[0]; fl[j * 2 + 1] = q[1]; });
      pad[i] = { x: p.x, y: p.y, R, poly: fl, net: p.net };
      const r = R + RMAX;
      for (let gx = Math.floor((p.x - r) / cell); gx <= Math.floor((p.x + r) / cell); gx++)
        for (let gy = Math.floor((p.y - r) / cell); gy <= Math.floor((p.y + r) / cell); gy++) {
          const k = gx * 65536 + gy; let arr = grid.get(k); if (!arr) grid.set(k, arr = []); arr.push(i);
        }
    });
    return { board, opt, verts, padVert, tv, tn, te, eA, eB, eGap, gapOf, T, vertTris, grid, cell, pad, polyOf };
  };

  // ---------- enumeration: best-first over sleeves ----------
  /** binary heap on .f */
  function Heap() { this.a = []; }
  Heap.prototype.push = function (n) { const a = this.a; a.push(n); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } };
  Heap.prototype.pop = function () {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l].f < a[m].f) m = l; if (r < a.length && a[r].f < a[m].f) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  };

  /** gate passable for a connection of net `net`: copper gap >= tmin + 2 clr, or an end is a same-net pad */
  function gateInfo(C, id, net) {
    const a = C.verts[C.eA[id]], b = C.verts[C.eB[id]], P = C.board.pads;
    const same = v => v.pad >= 0 && P[v.pad].net === net && net > 0;
    if (same(a) || same(b)) return { open: true, gap: Infinity };
    const g = C.gapOf(id); return { open: g >= C.opt.tmin + 2 * C.opt.clr, gap: g };
  }
  H.gateInfo = gateInfo;

  /**
   * Sleeves from pad pa to pad pb. opt: {maxClasses 60, boundK 3, cap 20000}.
   * Returns {sleeves:[{tris, gates, mlen}], capHit, boundHit, expansions, straight}.
   */
  H.enumerate = function (C, pa, pb, o) {
    o = o || {}; const maxC = o.maxClasses || 60, boundK = o.boundK || 4, cap = o.cap || 20000;
    const va = C.padVert.get(pa), vb = C.padVert.get(pb), A = C.verts[va], B = C.verts[vb];
    const net = C.board.pads[pa].net, straight = hyp(A.x - B.x, A.y - B.y), bound = boundK * straight + 0.5, tautBound = (o.tautK || 3) * straight + 0.5;
    const tv = C.tv, isEnd = t => tv[t * 3] === vb || tv[t * 3 + 1] === vb || tv[t * 3 + 2] === vb;
    const heap = new Heap(), res = [];
    for (const t of C.vertTris[va]) {
      const s0 = [A.x, A.y, A.x, A.y];
      heap.push({ t, x: A.x, y: A.y, g: 0, lb: 0, seg: s0, parent: null, gate: -1, done: isEnd(t), f: straight });
    }
    const gateOk = new Map();
    let exp = 0, capHit = false, boundHit = false;
    while (heap.a.length) {
      const nd = heap.pop();
      if (nd.f > bound) { boundHit = true; break; }
      if (nd.done) { res.push(nd); if (res.length >= maxC) break; continue; }
      if (++exp > cap) { capHit = true; break; }
      for (let e = 0; e < 3; e++) {
        const nb = C.tn[nd.t * 3 + e]; if (nb < 0) continue;
        const id = C.te[nd.t * 3 + e], a = C.eA[id], b = C.eB[id];
        if (a === va || b === va || a === vb || b === vb) continue;
        let ok = gateOk.get(id); if (ok == null) { ok = gateInfo(C, id, net).open; gateOk.set(id, ok); }
        if (!ok) continue;
        let rep = false; for (let q = nd; q; q = q.parent) if (q.t === nb) { rep = true; break; }
        if (rep) continue;
        const mx = (C.verts[a].x + C.verts[b].x) / 2, my = (C.verts[a].y + C.verts[b].y) / 2;
        const g = nd.g + hyp(mx - nd.x, my - nd.y), h = hyp(mx - B.x, my - B.y);
        // bound on the gate-midpoint length at boundK x straight (default 4): midpoint paths overestimate the taut
        // length, so 3 x dropped real classes (esp32s3 J1.3-J4.3: midpoint 20.8 mm, taut 13.45 mm, bound 20.2 mm).
        // Classes whose taut length exceeds 3 x straight are dropped after tightening.
        const lb = 0, seg = null;
        const ch = { t: nb, x: mx, y: my, g, lb, seg, parent: nd, gate: id, done: isEnd(nb), f: g + h };
        if (ch.f <= bound) heap.push(ch); else boundHit = true;
      }
    }
    const sleeves = res.map(nd => { const tris = [], gates = []; for (let q = nd; q; q = q.parent) { tris.push(q.t); if (q.gate >= 0) gates.push(q.gate); } return { tris: tris.reverse(), gates: gates.reverse(), mlen: nd.f }; });
    sleeves.bound = bound;
    return { sleeves, capHit, boundHit, full: res.length >= maxC, expansions: exp, straight, va, vb, net, bound: tautBound };
  };

  // ---------- tightening ----------
  function triarea2(ax, ay, bx, by, cx, cy) { return (cx - ax) * (by - ay) - (bx - ax) * (cy - ay); }
  /** simple stupid funnel (Mononen) over portals [[lx,ly,rx,ry],...] */
  function stringPull(portals) {
    const pts = [];
    let ax = portals[0][0], ay = portals[0][1], lx = ax, ly = ay, rx = portals[0][2], ry = portals[0][3];
    let apex = 0, li = 0, ri = 0; pts.push([ax, ay]);
    for (let i = 1; i < portals.length; i++) {
      const [plx, ply, prx, pry] = portals[i];
      if (triarea2(ax, ay, rx, ry, prx, pry) <= 0) {
        if ((ax === rx && ay === ry) || triarea2(ax, ay, lx, ly, prx, pry) > 0) { rx = prx; ry = pry; ri = i; }
        else { pts.push([lx, ly]); ax = lx; ay = ly; apex = li; rx = lx = ax; ry = ly = ay; ri = li = apex; i = apex; continue; }
      }
      if (triarea2(ax, ay, lx, ly, plx, ply) >= 0) {
        if ((ax === lx && ay === ly) || triarea2(ax, ay, rx, ry, plx, ply) < 0) { lx = plx; ly = ply; li = i; }
        else { pts.push([rx, ry]); ax = rx; ay = ry; apex = ri; rx = lx = ax; ry = ly = ay; ri = li = apex; i = apex; continue; }
      }
    }
    const e = portals[portals.length - 1]; pts.push([e[0], e[1]]);
    return pts;
  }
  H.stringPull = stringPull;
  /** distance from pad centre to its boundary along unit direction (ux,uy) */
  function rayToEdge(C, pi, ux, uy) {
    const p = C.pad[pi], fl = p.poly, n = fl.length / 2; let best = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const x1 = fl[j * 2] - p.x, y1 = fl[j * 2 + 1] - p.y, x2 = fl[i * 2] - p.x, y2 = fl[i * 2 + 1] - p.y;
      const ex = x2 - x1, ey = y2 - y1, den = ux * ey - uy * ex; if (Math.abs(den) < 1e-12) continue;
      const t = (x1 * ey - y1 * ex) / den, s = (x1 * uy - y1 * ux) / den;
      if (t > 0 && s >= 0 && s <= 1) best = Math.max(best, t);
    }
    return best;
  }
  /** shrunk portals of a sleeve, left/right by travel direction */
  function portalsOf(C, sl, net, w) {
    const A = C.verts[C.padVert.get(sl.pa)], B = C.verts[C.padVert.get(sl.pb)], P = C.board.pads, rr = C.opt.clr + w / 2;
    const out = [[A.x, A.y, A.x, A.y]];
    for (let k = 0; k < sl.gates.length; k++) {
      const id = sl.gates[k], t = sl.tris[k];
      let va = C.eA[id], vb = C.eB[id];
      let c = -1; for (let q = 0; q < 3; q++) { const v = C.tv[t * 3 + q]; if (v !== va && v !== vb) c = v; }
      const V = C.verts, cv = V[c];
      // left/right from the side of the previous triangle's apex
      if (triarea2(cv.x, cv.y, V[va].x, V[va].y, V[vb].x, V[vb].y) < 0) { const s = va; va = vb; vb = s; }
      const L = V[va], R = V[vb], dx = R.x - L.x, dy = R.y - L.y, d = hyp(dx, dy), ux = dx / d, uy = dy / d;
      const rad = (v, sx, sy) => v.pad < 0 ? rr : (P[v.pad].net === net && net > 0) ? 0 : rayToEdge(C, v.pad, sx, sy) + rr;
      const rl = rad(L, ux, uy), rR = rad(R, -ux, -uy);
      if (rl + rR >= d) { const t2 = rl / (rl + rR || 1); const x = L.x + dx * t2, y = L.y + dy * t2; out.push([x, y, x, y]); }
      else out.push([L.x + ux * rl, L.y + uy * rl, R.x - ux * rR, R.y - uy * rR]);
    }
    out.push([B.x, B.y, B.x, B.y]);
    return out;
  }
  function resample(poly, sp) {
    const out = [poly[0].slice()];
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1], b = poly[i], L = hyp(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / sp));
      for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    return out;
  }
  H.resample = resample;
  /** closest boundary point of pad polygon to (x,y); returns penetration-aware signed distance */
  function padSd(p, x, y, out) {
    const fl = p.poly, n = fl.length / 2; let bd = Infinity, bx = 0, by = 0, ins = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const x1 = fl[j * 2], y1 = fl[j * 2 + 1], x2 = fl[i * 2], y2 = fl[i * 2 + 1];
      if ((y2 > y) !== (y1 > y) && x < (x1 - x2) * (y - y2) / (y1 - y2) + x2) ins = !ins;
      const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      let t = l2 ? ((x - x1) * dx + (y - y1) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = x1 + t * dx, cy = y1 + t * dy, d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bd) { bd = d; bx = cx; by = cy; }
    }
    out.x = bx; out.y = by; return ins ? -Math.sqrt(bd) : Math.sqrt(bd);
  }
  const tmp = { x: 0, y: 0 };
  /** push (x,y) out of foreign pads inflated by r; returns [x,y,maxPenetration] */
  function project(C, net, X, Y, i, r) {
    let x = X[i], y = Y[i], pen = 0;
    const arr = C.grid.get(Math.floor(x / C.cell) * 65536 + Math.floor(y / C.cell)); if (!arr) return 0;
    for (let pass = 0; pass < 2; pass++) for (const pi of arr) {
      const p = C.pad[pi]; if (p.net === net && net > 0) continue;
      const dx = x - p.x, dy = y - p.y; if (dx * dx + dy * dy > (p.R + r) * (p.R + r)) continue;
      const sd = padSd(p, x, y, tmp);
      if (sd < r) {
        let nx = x - tmp.x, ny = y - tmp.y, nl = hyp(nx, ny);
        if (nl < 1e-9) { nx = dx; ny = dy; nl = hyp(nx, ny) || 1; }
        if (sd < 0) { nx = -nx; ny = -ny; }
        x = tmp.x + nx / nl * r; y = tmp.y + ny / nl * r;
        if (pass === 1) pen = Math.max(pen, r - sd);
      }
    }
    X[i] = x; Y[i] = y; return pen;
  }
  /**
   * Elastic relaxation of a particle chain: pull each interior particle toward the midpoint of its neighbours (step
   * capped at `cap` mm so it cannot hop a pad), then project it out of every foreign pad inflated by clr + w/2.
   * Endpoints fixed. Stops when the largest move is under `tol` mm or after maxIter sweeps.
   */
  H.relax = function (C, net, poly, w, o) {
    o = o || {}; const sp = o.spacing || 0.25, maxIter = o.maxIter || 200, tol = o.tol || 0.002, cap = o.cap || 0.06;
    const r = C.opt.clr + w / 2; const pts = resample(poly, sp), n = pts.length;
    const X = new Float64Array(n), Y = new Float64Array(n); pts.forEach((p, i) => { X[i] = p[0]; Y[i] = p[1]; });
    let it = 0, mv = Infinity;
    for (; it < maxIter && mv > tol; it++) {
      mv = 0;
      for (let i = 1; i < n - 1; i++) {
        const ox = X[i], oy = Y[i];
        let dx = (X[i - 1] + X[i + 1]) / 2 - ox, dy = (Y[i - 1] + Y[i + 1]) / 2 - oy; const l = hyp(dx, dy);
        if (l > cap) { dx *= cap / l; dy *= cap / l; }
        X[i] = ox + dx; Y[i] = oy + dy;
        project(C, net, X, Y, i, r);
        const m = hyp(X[i] - ox, Y[i] - oy); if (m > mv) mv = m;
      }
      // keep spacing even: when the chain has shortened a lot, drop every other particle
      if (n > 8 && it % 40 === 39) {
        let L = 0; for (let i = 1; i < n; i++) L += hyp(X[i] - X[i - 1], Y[i] - Y[i - 1]);
        if (L / (n - 1) < sp * 0.45) return H.relax(C, net, Array.from(X, (x, i) => [x, Y[i]]), w, Object.assign({}, o, { maxIter: maxIter - it }));
      }
    }
    // penetration of foreign keepouts, not counted where the chain still lies on its own end pads
    const own = (o.own || []).map(pi => C.pad[pi]).filter(Boolean);
    let pen = 0; for (let i = 1; i < n - 1; i++) { if (own.some(p => padSd(p, X[i], Y[i], tmp) < 0)) continue; pen = Math.max(pen, penAt(C, net, X[i], Y[i], r)); }
    const out = []; for (let i = 0; i < n; i++) out.push([X[i], Y[i]]);
    return { poly: simplify(out, 0.004), iters: it, settled: mv <= tol, pen };
  };
  function penAt(C, net, x, y, r) {
    const arr = C.grid.get(Math.floor(x / C.cell) * 65536 + Math.floor(y / C.cell)); if (!arr) return 0; let pen = 0;
    for (const pi of arr) { const p = C.pad[pi]; if (p.net === net && net > 0) continue; const dx = x - p.x, dy = y - p.y; if (dx * dx + dy * dy > (p.R + r) ** 2) continue; pen = Math.max(pen, r - padSd(p, x, y, tmp)); }
    return pen;
  }
  /** Douglas-Peucker */
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const st = [[0, pts.length - 1]];
    while (st.length) {
      const [a, b] = st.pop(); let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) { const d = G.distPointSeg(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]); if (d > md) { md = d; mi = i; } }
      if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    return pts.filter((p, i) => keep[i]);
  }
  H.simplify = simplify;
  const plen = poly => { let L = 0; for (let i = 1; i < poly.length; i++) L += hyp(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]); return L; };
  H.plen = plen;

  /** squeeze margin of a sleeve = min over its gates of (copper gap - (w + 2 clr)); Infinity if no gate constrains */
  H.sleeveMargin = function (C, sl, net, w) {
    let m = Infinity, at = -1;
    for (const id of sl.gates) { const gi = gateInfo(C, id, net); if (gi.gap === Infinity) continue; const v = gi.gap - (w + 2 * C.opt.clr); if (v < m) { m = v; at = id; } }
    return { margin: m, gate: at };
  };

  /** tighten one sleeve: funnel through shrunk gates, then relaxation. fid: {spacing, maxIter} */
  H.tighten = function (C, sl, net, w, fid) {
    const pull = stringPull(portalsOf(C, sl, net, w));
    const rl = H.relax(C, net, pull, w, Object.assign({ own: [sl.pa, sl.pb] }, fid));
    const mg = H.sleeveMargin(C, sl, net, w);
    let margin = mg.margin; if (rl.pen > 0.02) margin = Math.min(margin, -rl.pen);
    return { poly: rl.poly, len: plen(rl.poly), margin, gateMin: mg.gate, pen: rl.pen, iters: rl.iters, settled: rl.settled };
  };

  /** arc-length resample to n points */
  function arcN(poly, n) {
    const L = plen(poly), out = []; let i = 1, acc = 0;
    for (let k = 0; k < n; k++) {
      const s = L * k / (n - 1);
      while (i < poly.length - 1 && acc + hyp(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]) < s) { acc += hyp(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]); i++; }
      const a = poly[i - 1], b = poly[i], sl = hyp(b[0] - a[0], b[1] - a[1]) || 1, t = Math.min(1, Math.max(0, (s - acc) / sl));
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    return out;
  }
  H.arcN = arcN;
  /** mean pointwise distance after arc-length resampling to 48 points (same endpoints) */
  H.polyDist = function (a, b) {
    const A = a.s48 || (a.s48 = arcN(a, 48)), B = b.s48 || (b.s48 = arcN(b, 48)); let s = 0;
    for (let i = 0; i < 48; i++) s += hyp(A[i][0] - B[i][0], A[i][1] - B[i][1]);
    return s / 48;
  };

  H.polyMax = function (a, b) {
    const A = a.s48 || (a.s48 = arcN(a, 48)), B = b.s48 || (b.s48 = arcN(b, 48)); let m = 0;
    for (let i = 0; i < 48; i++) m = Math.max(m, hyp(A[i][0] - B[i][0], A[i][1] - B[i][1]));
    return m;
  };

  // ---------- costs ----------
  /** segments that cost a crossing: F.Cu tracks of other nets plus committed routes of other nets */
  H.crossSegs = function (board, committed) {
    const out = [];
    for (const t of board.tracks) if (t.layer === 'F.Cu') out.push({ net: t.net, x1: t.x1, y1: t.y1, x2: t.x2, y2: t.y2, committed: false });
    for (const c of committed || []) for (let i = 1; i < c.poly.length; i++) out.push({ net: c.net, x1: c.poly[i - 1][0], y1: c.poly[i - 1][1], x2: c.poly[i][0], y2: c.poly[i][1], committed: true });
    for (const s of out) s.bb = [Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.max(s.x1, s.x2), Math.max(s.y1, s.y2)];
    return out;
  };
  /** crossings (count of other-net segments the polyline crosses) and parallel run (mm within 3 w of committed copper) */
  H.costs = function (poly, net, segs, w) {
    let cross = 0, par = 0;
    const bb = G.bbox(poly), near = 3 * w;
    const cand = segs.filter(s => s.net !== net && s.bb[2] >= bb[0] - near && s.bb[0] <= bb[2] + near && s.bb[3] >= bb[1] - near && s.bb[1] <= bb[3] + near);
    if (!cand.length) return { cross, par };
    for (const s of cand) {
      for (let i = 1; i < poly.length; i++) if (G.segsIntersect(poly[i - 1][0], poly[i - 1][1], poly[i][0], poly[i][1], s.x1, s.y1, s.x2, s.y2)) { cross++; break; }
    }
    const com = cand.filter(s => s.committed);
    if (com.length) {
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1], b = poly[i], L = hyp(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 0.1));
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t;
          for (const s of com) if (G.distPointSeg(x, y, s.x1, s.y1, s.x2, s.y2) < near) { par += L / n; break; }
        }
      }
    }
    return { cross, par };
  };

  /**
   * Full solve of one connection as a generator (yield between classes so the page can time-slice).
   * o: {w, fid, maxClasses, boundK, cap, segs, weights:{len, via, par}}. Result in o.out.
   */
  H.solve = function* (C, conn, o) {
    const net = conn.net, w = o.w;
    const en = H.enumerate(C, conn.pa, conn.pb, o);
    const res = { en, classes: [], merged: 0, done: false, tightened: 0 };
    o.out = res; yield;
    const raw = [];
    for (const sl of en.sleeves) {
      sl.pa = conn.pa; sl.pb = conn.pb;
      const tt = H.tighten(C, sl, net, w, o.fid);
      raw.push(Object.assign({ sleeve: sl }, tt)); res.tightened = raw.length;
      yield;
    }
    // merge classes whose tightened polylines nearly coincide (same-net vertices give such twins)
    raw.sort((a, b) => a.len - b.len);
    res.overBound = raw.filter(c => c.len > en.bound).length;
    for (let i = raw.length - 1; i >= 0; i--) if (raw[i].len > en.bound) raw.splice(i, 1);
    const keep = [];
    for (const c of raw) {
      // twins: mean distance under 0.05 mm, or same length within 0.05 mm and never more than 0.3 mm apart
      const twin = keep.find(k => Math.abs(k.len - c.len) < 0.6 && (H.polyDist(k.poly, c.poly) < (o.mergeTol || 0.05) || (Math.abs(k.len - c.len) < 0.05 && H.polyMax(k.poly, c.poly) < 0.3)));
      if (twin) { twin.twins++; if (c.margin > twin.margin) { twin.margin = c.margin; } res.merged++; continue; }
      c.twins = 1; keep.push(c);
    }
    for (const c of keep) { const k = H.costs(c.poly, net, o.segs || [], w); c.cross = k.cross; c.par = k.par; }
    res.classes = keep; H.rank(res, o.weights, en.straight);
    // shipped route: relax its own polyline with the same obstacles, match by polyline distance
    if (conn.shipped.status === 'ok' && !o.noShipped) {
      const sp = H.relax(C, net, conn.shipped.poly, w, { spacing: 0.2, maxIter: 1500, tol: 0.001, own: [conn.pa, conn.pb] });
      res.shippedTight = sp.poly; res.shippedLen = plen(conn.shipped.poly);
      let best = -1, bd = Infinity;
      keep.forEach((c, i) => { const d = H.polyDist(c.poly, sp.poly); if (d < bd) { bd = d; best = i; } });
      res.shippedDist = bd; res.shippedClass = bd < (o.matchTol || 0.35) ? keep[best] : null;
      yield;
    }
    res.done = true;
  };
  /** order classes: fitting ones by total cost, then the ones that do not fit */
  H.rank = function (res, W, straight) {
    W = W || { len: 1, via: 1, par: 0.5 };
    for (const c of res.classes) { c.fits = c.margin >= -0.005; c.detour = c.len / (straight || 1); c.cost = W.len * c.len + W.via * 2 * c.cross + W.par * c.par; }
    res.classes.sort((a, b) => (a.fits !== b.fits ? (a.fits ? -1 : 1) : a.cost - b.cost));
    res.classes.forEach((c, i) => { c.rank = i + 1; });
    const byLen = res.classes.filter(c => c.fits).slice().sort((a, b) => a.len - b.len); byLen.forEach((c, i) => { c.lenRank = i + 1; });
    res.classes.forEach(c => { if (!c.fits) c.lenRank = null; });
    H.group(res);
  };
  /** max over A's samples of the distance to polyline B, early exit above lim */
  function oneSided(A, b, lim) {
    let m = 0;
    for (const p of A) {
      let d = Infinity; for (let i = 1; i < b.length && d > m; i++) d = Math.min(d, G.distPointSeg(p[0], p[1], b[i - 1][0], b[i - 1][1], b[i][0], b[i][1]));
      if (d > m) { m = d; if (m >= lim) return m; }
    }
    return m;
  }
  /** Groups of near-duplicate classes, in rank order: a class joins the first group whose leader's taut line stays
      within 1 mm of its own along the whole length (symmetric Hausdorff on 48 samples). Fit and no-fit never mix. */
  H.group = function (res, lim) {
    lim = lim == null ? 1.0 : lim; const groups = [];
    res.classes.forEach((c, i) => {
      const A = c.s48 || (c.s48 = arcN(c.poly, 48));
      const g = groups.find(g => { const L = res.classes[g[0]]; if (L.fits !== c.fits) return false; const B = L.s48 || (L.s48 = arcN(L.poly, 48)); return oneSided(A, L.poly, lim) < lim && oneSided(B, c.poly, lim) < lim; });
      if (g) { g.push(i); c.group = groups.indexOf(g); } else { c.group = groups.length; groups.push([i]); }
    });
    res.groups = groups;
  };
})();
