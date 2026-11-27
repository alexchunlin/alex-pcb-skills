/* 08 uncross: model. Plain functions on the kit board schema (mm). Global UNX; also exports under node for tests.
   Connections = per-net MST over pad centres. Crossings = proper intersections between connections of different nets.
   Layer assignment = BFS two-colouring of the crossing graph + local search; via estimate from the assignment. */
(function (root) {
  'use strict';
  const U = {};

  // ---------- nets ----------
  /** nets that get connections: >= 2 pads, not 'nc'; plane nets (ground kind or any zone) only if includePlanes */
  U.activeNets = function (board, includePlanes) {
    const zoneNets = new Set(board.zones.map(z => z.net));
    const out = [];
    for (let ni = 1; ni < board.nets.length; ni++) {
      const n = board.nets[ni]; if (!n.pads || n.pads.length < 2) continue;
      const k = n.intent ? n.intent.kind : 'signal';
      if (k === 'nc') continue;
      if (!includePlanes && (k === 'ground' || zoneNets.has(ni))) continue;
      out.push(ni);
    }
    return out;
  };
  U.planeNetNames = function (board) {
    const zoneNets = new Set(board.zones.map(z => z.net)); const out = [];
    for (let ni = 1; ni < board.nets.length; ni++) { const n = board.nets[ni]; if ((n.intent && n.intent.kind === 'ground') || zoneNets.has(ni)) out.push(n.name); }
    return out;
  };

  /** Prim MST over pad ids with coordinates from X,Y (indexed by pad id). Pushes {net,a,b,ax,ay,bx,by,len} to out. */
  function mst(net, ids, X, Y, out) {
    const m = ids.length; if (m < 2) return;
    const inT = new Uint8Array(m), best = new Float64Array(m).fill(Infinity), from = new Int32Array(m).fill(-1);
    best[0] = 0;
    for (let it = 0; it < m; it++) {
      let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
      inT[u] = 1; const pu = ids[u];
      if (from[u] >= 0) { const pa = ids[from[u]]; out.push({ net, a: pa, b: pu, ax: X[pa], ay: Y[pa], bx: X[pu], by: Y[pu], len: best[u] }); }
      for (let i = 0; i < m; i++) if (!inT[i]) { const p = ids[i], d = Math.hypot(X[p] - X[pu], Y[p] - Y[pu]); if (d < best[i]) { best[i] = d; from[i] = u; } }
    }
  }
  U.padXY = function (board) {
    const n = board.pads.length, X = new Float64Array(n), Y = new Float64Array(n);
    board.pads.forEach((p, i) => { X[i] = p.x; Y[i] = p.y; }); return { X, Y };
  };
  U.connections = function (board, nets, X, Y) {
    if (!X) ({ X, Y } = U.padXY(board));
    const out = []; for (const ni of nets) mst(ni, board.nets[ni].pads, X, Y, out); return out;
  };
  U.length = conns => conns.reduce((s, c) => s + c.len, 0);

  // ---------- crossings ----------
  function orient(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
  /** proper crossing (strict on both segments; touching or collinear does not count) */
  function cross(ax, ay, bx, by, cx, cy, dx, dy) {
    if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx) || Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return false;
    const o1 = orient(ax, ay, bx, by, cx, cy), o2 = orient(ax, ay, bx, by, dx, dy);
    if (o1 * o2 >= 0) return false;
    const o3 = orient(cx, cy, dx, dy, ax, ay), o4 = orient(cx, cy, dx, dy, bx, by);
    return o3 * o4 < 0;
  }
  U.cross = cross;
  /** all crossing pairs between connections of different nets: [{i, j, x, y}] */
  U.crossPairs = function (conns) {
    const out = [];
    for (let i = 0; i < conns.length; i++) {
      const a = conns[i];
      for (let j = i + 1; j < conns.length; j++) {
        const b = conns[j]; if (a.net === b.net) continue;
        if (cross(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by)) {
          const d = (a.bx - a.ax) * (b.by - b.ay) - (a.by - a.ay) * (b.bx - b.ax);
          const t = ((b.ax - a.ax) * (b.by - b.ay) - (b.ay - a.ay) * (b.bx - b.ax)) / d;
          out.push({ i, j, x: a.ax + t * (a.bx - a.ax), y: a.ay + t * (a.by - a.ay) });
        }
      }
    }
    return out;
  };
  U.countCross = function (conns) {
    let c = 0;
    for (let i = 0; i < conns.length; i++) { const a = conns[i]; for (let j = i + 1; j < conns.length; j++) { const b = conns[j]; if (a.net !== b.net && cross(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by)) c++; } }
    return c;
  };

  // ---------- over pads ----------
  function segHitsPoly(ax, ay, bx, by, poly) {
    if (pip(ax, ay, poly) || pip(bx, by, poly)) return true;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (cross(ax, ay, bx, by, poly[j][0], poly[j][1], poly[i][0], poly[i][1])) return true;
    return false;
  }
  function pip(x, y, poly) {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins; }
    return ins;
  }
  /** connections passing over a pad of another net: [{c, pad}] (pad bbox prefilter, then segment vs pad polygon) */
  U.overPads = function (board, conns) {
    const out = [], P = board.pads;
    const bb = P.map(p => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; const poly = p.poly.length ? p.poly : [[p.x - p.w / 2, p.y - p.h / 2], [p.x + p.w / 2, p.y + p.h / 2]]; for (const q of poly) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); } return [x0, y0, x1, y1]; });
    conns.forEach((c, ci) => {
      const x0 = Math.min(c.ax, c.bx), x1 = Math.max(c.ax, c.bx), y0 = Math.min(c.ay, c.by), y1 = Math.max(c.ay, c.by);
      for (let pi = 0; pi < P.length; pi++) {
        const p = P[pi]; if (p.net === c.net || pi === c.a || pi === c.b || p.npth) continue;
        const b = bb[pi]; if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        const poly = p.poly.length ? p.poly : [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
        if (segHitsPoly(c.ax, c.ay, c.bx, c.by, poly)) out.push({ c: ci, pad: pi });
      }
    });
    return out;
  };

  // ---------- courtyard overlaps ----------
  function polysOverlap(a, b) {
    if (pip(a[0][0], a[0][1], b) || pip(b[0][0], b[0][1], a)) return true;
    for (let i = 0, j = a.length - 1; i < a.length; j = i++) for (let k = 0, l = b.length - 1; k < b.length; l = k++)
      if (cross(a[j][0], a[j][1], a[i][0], a[i][1], b[l][0], b[l][1], b[k][0], b[k][1])) return true;
    return false;
  }
  /** pairs of same-side footprints whose courtyards overlap: [[fi, fj]] */
  U.overlaps = function (board) {
    const F = board.footprints, out = [];
    for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
      const a = F[i], b = F[j]; if (a.side !== b.side) continue;
      if (a.bbox[0] >= b.bbox[2] || b.bbox[0] >= a.bbox[2] || a.bbox[1] >= b.bbox[3] || b.bbox[1] >= a.bbox[3]) continue;
      if (polysOverlap(a.courtyard, b.courtyard)) out.push([i, j]);
    }
    return out;
  };

  // ---------- layer assignment ----------
  /** which copper side a pad is on for via counting: 'TH' (through hole, costs no via), 'F' or 'B' */
  function padSide(p) { if (p.drill > 0) return 'TH'; return p.layers.includes('F.Cu') ? 'F' : 'B'; }
  U.padSide = padSide;
  /**
   * conns, pairs from crossPairs, forced: Map key->0|1 (0 front, 1 back), key = U.connKey(c).
   * Returns {layer: Int8Array (0 F, 1 B), residual: [pair index], vias, viaPads: Set, comps: number}
   * Via estimate = distinct SMD pads that some connection reaches from the other side + 2 per residual crossing.
   */
  U.connKey = c => c.a < c.b ? c.a + '-' + c.b : c.b + '-' + c.a;
  U.assign = function (board, conns, pairs, forced) {
    const n = conns.length, adj = Array.from({ length: n }, () => []);
    pairs.forEach(p => { adj[p.i].push(p.j); adj[p.j].push(p.i); });
    const layer = new Int8Array(n).fill(-1), comp = new Int32Array(n).fill(-1), fixed = new Uint8Array(n);
    forced = forced || new Map();
    conns.forEach((c, i) => { const f = forced.get(U.connKey(c)); if (f != null) { layer[i] = f; fixed[i] = 1; } });
    // BFS: seed forced nodes first so their colour propagates
    let nc = 0; const order = [];
    for (let i = 0; i < n; i++) if (fixed[i]) order.push(i);
    for (let i = 0; i < n; i++) if (!fixed[i]) order.push(i);
    for (const s of order) {
      if (comp[s] >= 0) continue;
      if (layer[s] < 0) layer[s] = 0;
      const q = [s]; comp[s] = nc;
      while (q.length) {
        const u = q.shift();
        for (const v of adj[u]) {
          if (comp[v] >= 0) continue;
          comp[v] = nc; if (layer[v] < 0) layer[v] = 1 - layer[u]; q.push(v);
        }
      }
      nc++;
    }
    // local search: flip free nodes that reduce same-layer conflicts
    const same = u => { let s = 0; for (const v of adj[u]) if (layer[v] === layer[u]) s++; return s; };
    for (let pass = 0; pass < 40; pass++) {
      let changed = false;
      for (let u = 0; u < n; u++) { if (fixed[u] || !adj[u].length) continue; const s = same(u); if (s * 2 > adj[u].length) { layer[u] ^= 1; changed = true; } }
      if (!changed) break;
    }
    // per component without forced nodes, take the flip that costs fewer vias
    const viaPads = () => {
      const need = new Set();
      conns.forEach((c, i) => { const side = layer[i] ? 'B' : 'F'; for (const pi of [c.a, c.b]) { const s = padSide(board.pads[pi]); if (s !== 'TH' && s !== side) need.add(pi); } });
      return need;
    };
    const hasFixed = new Uint8Array(nc); for (let i = 0; i < n; i++) if (fixed[i]) hasFixed[comp[i]] = 1;
    for (let k = 0; k < nc; k++) {
      if (hasFixed[k]) continue;
      const before = viaPads().size;
      for (let i = 0; i < n; i++) if (comp[i] === k) layer[i] ^= 1;
      if (viaPads().size >= before) for (let i = 0; i < n; i++) if (comp[i] === k) layer[i] ^= 1;
    }
    const residual = []; pairs.forEach((p, k) => { if (layer[p.i] === layer[p.j]) residual.push(k); });
    const vp = viaPads();
    return { layer, residual, viaPads: vp, vias: vp.size + 2 * residual.length, comps: nc };
  };
  U.realVias = function (board, nets) { const s = new Set(nets); return board.vias.filter(v => s.has(v.net)).length; };

  // ---------- landscape: crossings for one part placed elsewhere ----------
  /**
   * Context for moving footprint fi: connections of nets that touch fi are recomputed per candidate;
   * the rest are fixed, and their crossings among themselves are a constant.
   */
  U.moveContext = function (board, nets, fi) {
    const f = board.footprints[fi], netSet = new Set(nets);
    const aff = [...new Set(f.pads.map(pi => board.pads[pi].net).filter(n => netSet.has(n)))];
    const affSet = new Set(aff);
    const { X, Y } = U.padXY(board);
    const stat = U.connections(board, nets.filter(n => !affSet.has(n)), X, Y);
    const S = new Float64Array(stat.length * 4); const SN = new Int32Array(stat.length);
    stat.forEach((c, i) => { S[i * 4] = c.ax; S[i * 4 + 1] = c.ay; S[i * 4 + 2] = c.bx; S[i * 4 + 3] = c.by; SN[i] = c.net; });
    // foreign-pad hits: pad polygons (rect from w,h when a pad has none) and bboxes; held pads move per candidate
    const P = board.pads, held = new Uint8Array(P.length); f.pads.forEach(pi => { held[pi] = 1; });
    const polys = P.map(p => p.poly.length ? p.poly : [[p.x - p.w / 2, p.y - p.h / 2], [p.x + p.w / 2, p.y - p.h / 2], [p.x + p.w / 2, p.y + p.h / 2], [p.x - p.w / 2, p.y + p.h / 2]]);
    const BB = polys.map(bboxOf);
    const others = []; for (let pi = 0; pi < P.length; pi++) if (!held[pi] && !P[pi].npth) others.push(pi);
    let staticOver = 0;
    for (const c of stat) for (const pi of others) if (hitPad(c, pi, P[pi].net, polys[pi], BB[pi])) staticOver++;
    const relPoly = f.pads.map(pi => polys[pi].map(q => [q[0] - f.x, q[1] - f.y]));
    return { fi, aff, X, Y, S, SN, nStat: stat.length, staticCross: U.countCross(stat), pads: f.pads.slice(), stat,
      baseX: f.pads.map(pi => board.pads[pi].x), baseY: f.pads.map(pi => board.pads[pi].y), ox: f.x, oy: f.y, board,
      polys, BB, others, staticOver, relPoly, heldNpth: f.pads.map(pi => !!P[pi].npth) };
  };
  function bboxOf(poly) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of poly) { if (q[0] < x0) x0 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[0] > x1) x1 = q[0]; if (q[1] > y1) y1 = q[1]; } return [x0, y0, x1, y1]; }
  function hitPad(c, pi, pnet, poly, b) {
    if (pnet === c.net || pi === c.a || pi === c.b) return false;
    if (b[0] > Math.max(c.ax, c.bx) || b[2] < Math.min(c.ax, c.bx) || b[1] > Math.max(c.ay, c.by) || b[3] < Math.min(c.ay, c.by)) return false;
    return segHitsPoly(c.ax, c.ay, c.bx, c.by, poly);
  }
  /**
   * With fi's pads at px[k], py[k] (rotation k*90 applied to pad polygons if given): total crossings, affected length,
   * and total foreign-pad hits (same definition as U.overPads).
   */
  U.evalWith = function (ctx, px, py, rotK) {
    const { X, Y, pads, S, nStat, board } = ctx;
    for (let k = 0; k < pads.length; k++) { X[pads[k]] = px[k]; Y[pads[k]] = py[k]; }
    const A = []; for (const ni of ctx.aff) mst(ni, board.nets[ni].pads, X, Y, A);
    let c = ctx.staticCross, len = 0;
    for (let i = 0; i < A.length; i++) {
      const a = A[i]; len += a.len;
      for (let j = 0; j < nStat; j++) { const o = j * 4; if (cross(a.ax, a.ay, a.bx, a.by, S[o], S[o + 1], S[o + 2], S[o + 3])) c++; }
      for (let j = i + 1; j < A.length; j++) { const b = A[j]; if (a.net !== b.net && cross(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by)) c++; }
    }
    // foreign-pad hits
    const P = board.pads; let over = ctx.staticOver;
    for (const a of A) for (const pi of ctx.others) if (hitPad(a, pi, P[pi].net, ctx.polys[pi], ctx.BB[pi])) over++;
    const r = (rotK || 0) * Math.PI / 2, cs = Math.round(Math.cos(r)), sn = Math.round(Math.sin(r));
    for (let k = 0; k < pads.length; k++) {
      if (ctx.heldNpth[k]) continue;
      // pad polygon placed: rotate relative-to-origin poly, then put the pad centre where px,py says
      const rel = ctx.relPoly[k], ex = ctx.baseX[k] - ctx.ox, ey = ctx.baseY[k] - ctx.oy;
      const rcx = ex * cs - ey * sn, rcy = ex * sn + ey * cs, tx = px[k] - (ctx.ox + rcx), ty = py[k] - (ctx.oy + rcy);
      const poly = rel.map(q => [ctx.ox + q[0] * cs - q[1] * sn + tx, ctx.oy + q[0] * sn + q[1] * cs + ty]);
      const b = bboxOf(poly), pi = pads[k], pnet = P[pi].net;
      for (const sc of ctx.stat) if (hitPad(sc, pi, pnet, poly, b)) over++;
      for (const a of A) if (hitPad(a, pi, pnet, poly, b)) over++;
    }
    return { cross: c, len, over };
  };
  /** pad positions of fi rotated by k*90 deg about the origin (ox,oy) then shifted by (dx,dy) */
  U.placed = function (ctx, k, dx, dy, outX, outY) {
    const r = k * Math.PI / 2, c = Math.round(Math.cos(r)), s = Math.round(Math.sin(r));
    for (let i = 0; i < ctx.pads.length; i++) {
      const ex = ctx.baseX[i] - ctx.ox, ey = ctx.baseY[i] - ctx.oy;
      outX[i] = ctx.ox + ex * c - ey * s + dx; outY[i] = ctx.oy + ex * s + ey * c + dy;
    }
  };
  U.pip = pip;
  U.polysOverlap = polysOverlap;

  // ---------- seeded scatter ----------
  U.rng = function (seed) { let a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

  root.UNX = U;
  if (typeof module !== 'undefined') module.exports = U;
})(typeof window !== 'undefined' ? window : globalThis);
