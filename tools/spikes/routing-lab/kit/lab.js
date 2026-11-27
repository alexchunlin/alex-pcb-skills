/* routing-lab kit: page shell, board view, draw helpers, hit tests, geometry. Classic script, globals only.
   Read kit/README.md. Everything is in mm, KiCad frame (y down). Global: window.LAB */
(function () {
  'use strict';
  const LAB = window.LAB = window.LAB || {};
  LAB.version = '1';

  // ---------- colors ----------
  const css = v => getComputedStyle(document.documentElement).getPropertyValue('--ax-' + v).trim();
  LAB.css = css;
  const SERIES = ['#2f62e8', '#e03a2f', '#0f9a66', '#a45ee0', '#1a9cc0', '#d9539a'];
  LAB.SERIES = SERIES;
  LAB.ACCENT = '#e2683c';
  // signal nets get hues spread around the wheel, avoiding pure red (power) and gray (ground)
  const SIG = [];
  for (let i = 0; i < 24; i++) { const h = (200 + i * 137.5) % 360; SIG.push(`hsl(${h.toFixed(0)},62%,${i % 2 ? 58 : 66}%)`); }
  /** Consistent per-net color. Ground gray, power red/orange, everything else a stable hue by net id. */
  LAB.netColor = function (board, net) {
    if (!net) return '#555b62';
    const n = board.nets[net]; const k = n && n.intent ? n.intent.kind : 'signal';
    if (k === 'ground') return '#7d858e';
    if (k === 'power') return n.intent.amps >= 1.5 ? '#e03a2f' : '#e8743c';
    if (k === 'nc') return '#555b62';
    return SIG[net % SIG.length];
  };

  // ---------- geometry ----------
  const G = LAB.geom = {};
  G.dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
  /** distance from point to segment, also returns t in [0,1] and the closest point */
  G.pointSeg = function (px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx, cy = ay + t * dy;
    return { d: Math.hypot(px - cx, py - cy), t, x: cx, y: cy };
  };
  G.distPointSeg = (px, py, ax, ay, bx, by) => G.pointSeg(px, py, ax, ay, bx, by).d;
  function orient(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }
  /** true if segments ab and cd properly intersect or touch */
  G.segsIntersect = function (ax, ay, bx, by, cx, cy, dx, dy) {
    const o1 = orient(ax, ay, bx, by, cx, cy), o2 = orient(ax, ay, bx, by, dx, dy);
    const o3 = orient(cx, cy, dx, dy, ax, ay), o4 = orient(cx, cy, dx, dy, bx, by);
    return ((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0));
  };
  /** minimum distance between segments ab and cd (0 if they cross) */
  G.segSeg = function (ax, ay, bx, by, cx, cy, dx, dy) {
    if (G.segsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
    return Math.min(G.distPointSeg(ax, ay, cx, cy, dx, dy), G.distPointSeg(bx, by, cx, cy, dx, dy),
      G.distPointSeg(cx, cy, ax, ay, bx, by), G.distPointSeg(dx, dy, ax, ay, bx, by));
  };
  /** poly = [[x,y],...]; even-odd rule */
  G.pointInPoly = function (x, y, poly) {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  };
  /** distance from point to polygon boundary (unsigned) */
  G.distPointPolyEdge = function (x, y, poly) {
    let d = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, G.distPointSeg(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
    return d;
  };
  /** signed: negative inside */
  G.signedDistPoly = (x, y, poly) => (G.pointInPoly(x, y, poly) ? -1 : 1) * G.distPointPolyEdge(x, y, poly);
  /** distance between two polygons (0 if they overlap) */
  G.polyPoly = function (a, b) {
    if (G.pointInPoly(a[0][0], a[0][1], b) || G.pointInPoly(b[0][0], b[0][1], a)) return 0;
    let d = Infinity;
    for (let i = 0, j = a.length - 1; i < a.length; j = i++)
      for (let k = 0, l = b.length - 1; k < b.length; l = k++)
        d = Math.min(d, G.segSeg(a[j][0], a[j][1], a[i][0], a[i][1], b[l][0], b[l][1], b[k][0], b[k][1]));
    return d;
  };
  G.polyArea = function (poly) { let s = 0; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]); return Math.abs(s) / 2; };
  G.polyCentroid = function (poly) { let x = 0, y = 0; for (const p of poly) { x += p[0]; y += p[1]; } return [x / poly.length, y / poly.length]; };
  G.bbox = function (pts) { let a = [Infinity, Infinity, -Infinity, -Infinity]; for (const p of pts) { a[0] = Math.min(a[0], p[0]); a[1] = Math.min(a[1], p[1]); a[2] = Math.max(a[2], p[0]); a[3] = Math.max(a[3], p[1]); } return a; };
  G.rotate = function (x, y, cx, cy, deg) { const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), dx = x - cx, dy = y - cy; return [cx + dx * c - dy * s, cy + dx * s + dy * c]; };
  /**
   * Delaunay triangulation (Bowyer-Watson). pts = [[x,y],...]. Returns flat array of triangle vertex indices
   * [i0,j0,k0, i1,j1,k1, ...]. Fine up to a few thousand points.
   */
  G.delaunay = function (pts) {
    const n = pts.length; if (n < 3) return [];
    const bb = G.bbox(pts), dx = bb[2] - bb[0] || 1, dy = bb[3] - bb[1] || 1, m = Math.max(dx, dy) * 20;
    const cx = (bb[0] + bb[2]) / 2, cy = (bb[1] + bb[3]) / 2;
    const P = pts.map(p => [p[0], p[1]]).concat([[cx - m, cy - m], [cx + m, cy - m], [cx, cy + m]]);
    function circ(a, b, c) {
      const ax = P[a][0], ay = P[a][1], bx = P[b][0], by = P[b][1], qx = P[c][0], qy = P[c][1];
      const d = 2 * (ax * (by - qy) + bx * (qy - ay) + qx * (ay - by));
      if (Math.abs(d) < 1e-12) return { x: 0, y: 0, r2: Infinity };
      const ux = ((ax * ax + ay * ay) * (by - qy) + (bx * bx + by * by) * (qy - ay) + (qx * qx + qy * qy) * (ay - by)) / d;
      const uy = ((ax * ax + ay * ay) * (qx - bx) + (bx * bx + by * by) * (ax - qx) + (qx * qx + qy * qy) * (bx - ax)) / d;
      return { x: ux, y: uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 };
    }
    let tris = [{ v: [n, n + 1, n + 2], c: circ(n, n + 1, n + 2) }];
    for (let i = 0; i < n; i++) {
      const [px, py] = P[i]; const bad = [], keep = [];
      for (const t of tris) ((px - t.c.x) ** 2 + (py - t.c.y) ** 2 < t.c.r2 ? bad : keep).push(t);
      const edges = new Map();
      for (const t of bad) for (let e = 0; e < 3; e++) {
        const a = t.v[e], b = t.v[(e + 1) % 3], k = a < b ? a + ',' + b : b + ',' + a;
        edges.set(k, edges.has(k) ? null : [a, b]);
      }
      tris = keep;
      for (const e of edges.values()) if (e) tris.push({ v: [e[0], e[1], i], c: circ(e[0], e[1], i) });
    }
    const out = [];
    for (const t of tris) if (t.v[0] < n && t.v[1] < n && t.v[2] < n) out.push(t.v[0], t.v[1], t.v[2]);
    return out;
  };
  /** unique undirected edges [[i,j],...] of a triangle index list */
  G.delaunayEdges = function (tri) {
    const s = new Set(), out = [];
    for (let t = 0; t < tri.length; t += 3) for (let e = 0; e < 3; e++) {
      const a = tri[t + e], b = tri[t + (e + 1) % 3], k = a < b ? a * 1e6 + b : b * 1e6 + a;
      if (!s.has(k)) { s.add(k); out.push([Math.min(a, b), Math.max(a, b)]); }
    }
    return out;
  };
  /** Uniform grid for neighbor queries. g = new LAB.geom.Grid(cellMm); g.insert(id, x, y[, r]); g.query(x, y, r) -> ids */
  G.Grid = function (cell) { this.cell = cell; this.map = new Map(); };
  G.Grid.prototype.key = function (i, j) { return i * 73856093 ^ j * 19349663; };
  G.Grid.prototype.clear = function () { this.map.clear(); };
  G.Grid.prototype.insert = function (id, x, y, r) {
    r = r || 0; const c = this.cell;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) {
        const k = this.key(i, j); let a = this.map.get(k); if (!a) this.map.set(k, a = []); a.push(id);
      }
  };
  G.Grid.prototype.query = function (x, y, r) {
    const c = this.cell, out = new Set();
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) {
        const a = this.map.get(this.key(i, j)); if (a) for (const id of a) out.add(id);
      }
    return [...out];
  };

  // ---------- board data ----------
  /** names of boards whose script is loaded */
  LAB.boardNames = () => Object.keys(window.LAB_BOARDS || {});
  /** deep copy of a board so a demo can mutate it freely */
  LAB.loadBoard = function (name) {
    const b = (window.LAB_BOARDS || {})[name];
    if (!b) throw new Error('LAB: board "' + name + '" not loaded; add <script src="../../kit/boards/' + name + '.js">');
    const c = JSON.parse(JSON.stringify(b));
    c.fpByRef = {}; c.footprints.forEach((f, i) => { c.fpByRef[f.ref] = i; });
    c.netByName = {}; c.nets.forEach((n, i) => { c.netByName[n.name] = i; });
    c.rev = 0; // bump when geometry changes (draw caches key on it)
    return c;
  };
  /** move footprint fi by (dx,dy) mm: position, courtyard, bbox, pad centers and polygons */
  LAB.moveFootprint = function (board, fi, dx, dy) {
    const f = board.footprints[fi]; f.x += dx; f.y += dy;
    for (const p of f.courtyard) { p[0] += dx; p[1] += dy; }
    f.bbox[0] += dx; f.bbox[2] += dx; f.bbox[1] += dy; f.bbox[3] += dy;
    for (const pi of f.pads) { const p = board.pads[pi]; p.x += dx; p.y += dy; for (const q of p.poly) { q[0] += dx; q[1] += dy; } }
    board.rev++;
  };
  /** rotate footprint fi by deg about its origin */
  LAB.rotateFootprint = function (board, fi, deg) {
    const f = board.footprints[fi], R = (x, y) => G.rotate(x, y, f.x, f.y, deg);
    f.rot = (f.rot + deg) % 360;
    f.courtyard = f.courtyard.map(p => R(p[0], p[1]));
    f.bbox = G.bbox(f.courtyard);
    for (const pi of f.pads) { const p = board.pads[pi]; [p.x, p.y] = R(p.x, p.y); p.rot = (p.rot + deg) % 360; p.poly = p.poly.map(q => R(q[0], q[1])); p.dx = p.x - f.x; p.dy = p.y - f.y; }
    board.rev++;
  };
  /**
   * Airwires: per net, a minimum spanning tree over pad centers (Prim), ignoring existing copper.
   * opts.skipKinds default ['ground','nc'] (ground is usually a plane). Returns [{net, ax, ay, bx, by, len}].
   */
  LAB.ratsnest = function (board, opts) {
    opts = opts || {}; const skip = opts.skipKinds || ['ground', 'nc']; const out = [];
    for (let ni = 1; ni < board.nets.length; ni++) {
      const n = board.nets[ni]; if (!n.pads || n.pads.length < 2) continue;
      if (n.intent && skip.includes(n.intent.kind)) continue;
      if (opts.nets && !opts.nets.includes(ni)) continue;
      const P = n.pads.map(i => board.pads[i]), m = P.length, inT = new Array(m).fill(false), best = new Array(m).fill(Infinity), from = new Array(m).fill(-1);
      best[0] = 0;
      for (let it = 0; it < m; it++) {
        let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
        inT[u] = true;
        if (from[u] >= 0) out.push({ net: ni, ax: P[from[u]].x, ay: P[from[u]].y, bx: P[u].x, by: P[u].y, len: best[u] });
        for (let i = 0; i < m; i++) if (!inT[i]) { const d = Math.hypot(P[i].x - P[u].x, P[i].y - P[u].y); if (d < best[i]) { best[i] = d; from[i] = u; } }
      }
    }
    return out;
  };
  LAB.ratsnestLength = (wires) => wires.reduce((s, w) => s + w.len, 0);

  /**
   * Copper connectivity of the board as it is: which pads are already joined by tracks, vias and zone fills.
   * Returns {padIsland: Int32Array (island id per pad), trackIsland, viaIsland}. Same island = electrically joined.
   * Rules: track ends join pads they lie in (same layer), other track ends or segments within half width (same layer),
   * and vias they touch (any layer the via spans; vias treated as through). Pads and vias inside a same-net zone fill
   * on a shared layer join that zone. Tolerance 0.01 mm. Cost O(n) with a grid; recompute after moving copper.
   */
  LAB.connectivity = function (board) {
    const P = board.pads, T = board.tracks, V = board.vias, Z = board.zones;
    const nP = P.length, nT = T.length, nV = V.length, n = nP + nT + nV + Z.length;
    const par = new Int32Array(n); for (let i = 0; i < n; i++) par[i] = i;
    const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
    const tol = 0.01, g = new G.Grid(1.0);
    P.forEach((p, i) => g.insert(i, p.x, p.y, Math.max(p.w, p.h) / 2 + tol));
    V.forEach((v, i) => g.insert(nP + nT + i, v.x, v.y, v.d / 2 + tol));
    T.forEach((t, i) => { const L = Math.hypot(t.x2 - t.x1, t.y2 - t.y1), k = Math.max(1, Math.ceil(L / 0.8));
      for (let s = 0; s <= k; s++) g.insert(nP + i, t.x1 + (t.x2 - t.x1) * s / k, t.y1 + (t.y2 - t.y1) * s / k, t.w / 2 + tol); });
    const padHit = (p, x, y, r) => p.poly.length ? (G.pointInPoly(x, y, p.poly) || G.distPointPolyEdge(x, y, p.poly) <= r) : Math.hypot(x - p.x, y - p.y) <= Math.max(p.w, p.h) / 2 + r;
    T.forEach((t, i) => {
      for (const [x, y] of [[t.x1, t.y1], [t.x2, t.y2]]) for (const id of g.query(x, y, t.w / 2 + tol)) {
        if (id === nP + i) continue;
        if (id < nP) { const p = P[id]; if (p.net === t.net && p.layers.includes(t.layer) && padHit(p, x, y, tol)) join(nP + i, id); }
        else if (id < nP + nT) { const u = T[id - nP]; if (u.layer === t.layer && u.net === t.net && G.distPointSeg(x, y, u.x1, u.y1, u.x2, u.y2) <= u.w / 2 + tol) join(nP + i, id); }
        else { const v = V[id - nP - nT]; if (v.net === t.net && Math.hypot(x - v.x, y - v.y) <= v.d / 2 + tol) join(nP + i, id); }
      }
    });
    // a track passing over a pad (not only ending in it) joins it
    T.forEach((t, i) => {
      const L = Math.hypot(t.x2 - t.x1, t.y2 - t.y1), k = Math.max(1, Math.ceil(L / 0.8)), seen = new Set();
      for (let s = 0; s <= k; s++) for (const id of g.query(t.x1 + (t.x2 - t.x1) * s / k, t.y1 + (t.y2 - t.y1) * s / k, t.w / 2 + 0.5)) {
        if (id >= nP || seen.has(id)) continue; seen.add(id); const p = P[id];
        if (p.net !== t.net || !p.layers.includes(t.layer)) continue;
        if (G.distPointSeg(p.x, p.y, t.x1, t.y1, t.x2, t.y2) <= t.w / 2 + Math.min(p.w, p.h) / 2) join(nP + i, id);
      }
    });
    // overlapping or touching same-net pads (tabs, multi-pad pins) join
    P.forEach((p, i) => { for (const id of g.query(p.x, p.y, Math.max(p.w, p.h) / 2)) {
      if (id >= i || id >= nP) continue; const q = P[id];
      if (q.net === p.net && p.net && q.layers.some(l => p.layers.includes(l)) && p.poly.length && q.poly.length && G.polyPoly(p.poly, q.poly) <= tol) join(i, id);
    } });
    V.forEach((v, i) => { for (const id of g.query(v.x, v.y, v.d / 2)) {
      if (id < nP) { if (P[id].net === v.net && padHit(P[id], v.x, v.y, v.d / 2)) join(nP + nT + i, id); }
      else if (id < nP + nT) { const t = T[id - nP]; if (t.net === v.net && G.distPointSeg(v.x, v.y, t.x1, t.y1, t.x2, t.y2) <= t.w / 2 + tol) join(nP + nT + i, id); }
    } });
    Z.forEach((z, zi) => {
      if (!z.net) return; const zid = nP + nT + nV + zi;
      const inFill = (x, y) => z.fill.some(f => G.pointInPoly(x, y, f.outer) && !f.holes.some(h => G.pointInPoly(x, y, h)));
      P.forEach((p, i) => { if (p.net === z.net && p.layers.includes(z.layer) && inFill(p.x, p.y)) join(zid, i); });
      V.forEach((v, i) => { if (v.net === z.net && inFill(v.x, v.y)) join(zid, nP + nT + i); });
      T.forEach((t, i) => { if (t.net === z.net && t.layer === z.layer && (inFill(t.x1, t.y1) || inFill(t.x2, t.y2))) join(zid, nP + i); });
    });
    const padIsland = new Int32Array(nP), trackIsland = new Int32Array(nT), viaIsland = new Int32Array(nV);
    for (let i = 0; i < nP; i++) padIsland[i] = find(i);
    for (let i = 0; i < nT; i++) trackIsland[i] = find(nP + i);
    for (let i = 0; i < nV; i++) viaIsland[i] = find(nP + nT + i);
    return { padIsland, trackIsland, viaIsland };
  };
  /**
   * Unrouted airwires: like LAB.ratsnest but pads already joined by copper count as one island, so only the
   * missing connections remain (Kruskal over pad pairs, shortest first). conn = LAB.connectivity(board) (pass it in
   * to reuse; recompute after moving parts, since copper does not follow). Same opts and output as LAB.ratsnest.
   */
  LAB.ratsnestUnrouted = function (board, opts, conn) {
    opts = opts || {}; conn = conn || LAB.connectivity(board); const skip = opts.skipKinds || ['ground', 'nc']; const out = [];
    for (let ni = 1; ni < board.nets.length; ni++) {
      const n = board.nets[ni]; if (!n.pads || n.pads.length < 2) continue;
      if (n.intent && skip.includes(n.intent.kind)) continue;
      if (opts.nets && !opts.nets.includes(ni)) continue;
      const ids = n.pads, par = new Map(); const find = a => { while (par.get(a) !== a) a = par.get(a); return a; };
      for (const i of ids) { const k = conn.padIsland[i]; if (!par.has(k)) par.set(k, k); }
      if (par.size < 2) continue;
      const e = [];
      for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
        const pa = board.pads[ids[a]], pb = board.pads[ids[b]]; if (conn.padIsland[ids[a]] === conn.padIsland[ids[b]]) continue;
        e.push([Math.hypot(pa.x - pb.x, pa.y - pb.y), ids[a], ids[b]]);
      }
      e.sort((x, y) => x[0] - y[0]);
      for (const [d, a, b] of e) {
        const ra = find(conn.padIsland[a]), rb = find(conn.padIsland[b]); if (ra === rb) continue; par.set(ra, rb);
        const pa = board.pads[a], pb = board.pads[b]; out.push({ net: ni, ax: pa.x, ay: pa.y, bx: pb.x, by: pb.y, len: d, pa: a, pb: b });
      }
    }
    return out;
  };
  /** remove all tracks and vias (optionally only of some nets) so a demo can start from an unrouted board */
  LAB.stripCopper = function (board, opts) {
    opts = opts || {}; const keep = x => opts.nets ? !opts.nets.includes(x.net) : false;
    board.tracks = board.tracks.filter(keep); board.vias = board.vias.filter(keep);
    if (opts.zones) board.zones = board.zones.filter(keep);
    board.rev++;
  };
  /** number of crossing pairs among airwire segments (O(n^2), fine to ~1500 wires) */
  LAB.countCrossings = function (wires) {
    let c = 0;
    for (let i = 0; i < wires.length; i++) for (let j = i + 1; j < wires.length; j++) {
      const a = wires[i], b = wires[j]; if (a.net === b.net) continue;
      if (G.segsIntersect(a.ax, a.ay, a.bx, a.by, b.ax, b.ay, b.bx, b.by)) c++;
    }
    return c;
  };

  // ---------- hit testing (board coords, mm) ----------
  LAB.hit = {
    /** topmost pad containing (x,y), or -1 */
    pad(board, x, y, opts) {
      opts = opts || {};
      for (let i = board.pads.length - 1; i >= 0; i--) {
        const p = board.pads[i]; if (opts.side && !p.layers.some(l => l[0] === opts.side)) continue;
        if (p.poly.length ? G.pointInPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) < Math.max(p.w, p.h) / 2) return i;
      }
      return -1;
    },
    /** smallest footprint whose courtyard contains (x,y), or -1 */
    footprint(board, x, y, opts) {
      opts = opts || {}; let best = -1, ba = Infinity;
      board.footprints.forEach((f, i) => {
        if (opts.side && f.side !== opts.side) return;
        if (G.pointInPoly(x, y, f.courtyard)) { const a = G.polyArea(f.courtyard); if (a < ba) { ba = a; best = i; } }
      });
      return best;
    },
    /** nearest track segment within tol mm (default half width + 0.1), or -1. opts.layer filters */
    track(board, x, y, opts) {
      opts = opts || {}; let best = -1, bd = Infinity;
      board.tracks.forEach((t, i) => {
        if (opts.layer && t.layer !== opts.layer) return;
        const d = G.distPointSeg(x, y, t.x1, t.y1, t.x2, t.y2), tol = opts.tol != null ? opts.tol : t.w / 2 + 0.1;
        if (d <= tol && d < bd) { bd = d; best = i; }
      });
      return best;
    },
    via(board, x, y) { for (let i = 0; i < board.vias.length; i++) { const v = board.vias[i]; if (Math.hypot(x - v.x, y - v.y) <= v.d / 2) return i; } return -1; },
  };

  // ---------- view: pan, zoom, mm<->px, dpr ----------
  function View(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.scale = 10; this.ox = 0; this.oy = 0; this.dpr = 1; this.w = 1; this.h = 1;
  }
  View.prototype.resize = function () {
    const r = this.canvas.getBoundingClientRect(); this.dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (w !== this.w || h !== this.h || this.canvas.width !== Math.round(w * this.dpr)) {
      this.w = w; this.h = h; this.canvas.width = Math.round(w * this.dpr); this.canvas.height = Math.round(h * this.dpr); return true;
    }
    return false;
  };
  /** fit bbox [x0,y0,x1,y1] mm with margin fraction */
  View.prototype.fit = function (bb, margin) {
    margin = margin == null ? 0.06 : margin;
    const bw = bb[2] - bb[0], bh = bb[3] - bb[1];
    this.scale = Math.min(this.w / (bw * (1 + 2 * margin)), this.h / (bh * (1 + 2 * margin)));
    this.ox = this.w / 2 - (bb[0] + bw / 2) * this.scale; this.oy = this.h / 2 - (bb[1] + bh / 2) * this.scale;
  };
  /** board mm -> canvas CSS px */
  View.prototype.toScreen = function (x, y) { return [x * this.scale + this.ox, y * this.scale + this.oy]; };
  /** canvas CSS px -> board mm */
  View.prototype.toBoard = function (px, py) { return [(px - this.ox) / this.scale, (py - this.oy) / this.scale]; };
  /** set ctx transform so drawing is in mm (line widths in mm too) */
  View.prototype.board = function (ctx) { ctx = ctx || this.ctx; const s = this.scale * this.dpr; ctx.setTransform(s, 0, 0, s, this.ox * this.dpr, this.oy * this.dpr); return ctx; };
  /** set ctx transform to CSS px (for text and overlays) */
  View.prototype.screen = function (ctx) { ctx = ctx || this.ctx; ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); return ctx; };
  View.prototype.zoomAt = function (px, py, f) { const [x, y] = this.toBoard(px, py); this.scale *= f; this.ox = px - x * this.scale; this.oy = py - y * this.scale; };
  /** pixels per mm, handy for constant-pixel line widths: ctx.lineWidth = view.px(1) */
  View.prototype.px = function (n) { return n / this.scale; };
  LAB.View = View;

  // ---------- draw helpers (ctx must be in board transform: view.board(ctx)) ----------
  const D = LAB.draw = {};
  function polyPath(ctx, poly) { ctx.moveTo(poly[0][0], poly[0][1]); for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]); ctx.closePath(); }
  D.polyPath = polyPath;
  D.outline = function (ctx, view, board) {
    ctx.beginPath(); polyPath(ctx, board.outline); for (const h of board.outline_holes || []) polyPath(ctx, h);
    ctx.fillStyle = '#17191b'; ctx.fill('evenodd');
    ctx.strokeStyle = '#c9b458'; ctx.lineWidth = view.px(1.5); ctx.stroke();
  };
  const zoneCache = new WeakMap();
  /** zone fills; opts.layers (default all), opts.alpha (default 0.18) */
  D.zones = function (ctx, view, board, opts) {
    opts = opts || {};
    let c = zoneCache.get(board);
    if (!c) { c = board.zones.map(z => { const p = new Path2D(); for (const f of z.fill) { const a = [f.outer].concat(f.holes); for (const r of a) { p.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) p.lineTo(r[i][0], r[i][1]); p.closePath(); } } return p; }); zoneCache.set(board, c); }
    ctx.globalAlpha = opts.alpha != null ? opts.alpha : 0.18;
    board.zones.forEach((z, i) => { if (opts.layers && !opts.layers.includes(z.layer)) return; ctx.fillStyle = LAB.netColor(board, z.net); ctx.fill(c[i], 'evenodd'); });
    ctx.globalAlpha = 1;
  };
  /** tracks; opts.layers, opts.alpha, opts.color(t) override, opts.highlightNet */
  D.tracks = function (ctx, view, board, opts) {
    opts = opts || {}; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const t of board.tracks) {
      if (opts.layers && !opts.layers.includes(t.layer)) continue;
      ctx.globalAlpha = (opts.alpha != null ? opts.alpha : 0.9) * (opts.highlightNet && opts.highlightNet !== t.net ? 0.25 : 1) * (t.layer === 'B.Cu' && !opts.layers ? 0.5 : 1);
      ctx.strokeStyle = opts.color ? opts.color(t) : LAB.netColor(board, t.net); ctx.lineWidth = t.w;
      ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };
  D.vias = function (ctx, view, board, opts) {
    opts = opts || {};
    for (const v of board.vias) {
      ctx.fillStyle = opts.color ? opts.color(v) : LAB.netColor(board, v.net);
      ctx.beginPath(); ctx.arc(v.x, v.y, v.d / 2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(v.x, v.y, v.drill / 2, 0, Math.PI * 2); ctx.fill();
    }
  };
  /** pads; opts.side 'F'|'B', opts.color(pad), opts.highlight (Set of pad indices) */
  D.pads = function (ctx, view, board, opts) {
    opts = opts || {};
    board.pads.forEach((p, i) => {
      if (opts.side && !p.layers.some(l => l[0] === opts.side)) return;
      const back = !p.layers.includes('F.Cu');
      ctx.globalAlpha = back && !opts.side ? 0.45 : 1;
      ctx.fillStyle = opts.color ? opts.color(p, i) : LAB.netColor(board, p.net);
      ctx.beginPath();
      if (p.poly.length) polyPath(ctx, p.poly); else ctx.arc(p.x, p.y, Math.max(p.w, p.h) / 2, 0, Math.PI * 2);
      ctx.fill();
      if (opts.highlight && opts.highlight.has(i)) { ctx.strokeStyle = LAB.ACCENT; ctx.lineWidth = view.px(2); ctx.stroke(); }
      if (p.drill) { ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(p.x, p.y, p.drill / 2, 0, Math.PI * 2); ctx.fill(); }
    });
    ctx.globalAlpha = 1;
  };
  /** courtyards and refs; opts.selected (fp index), opts.hover, opts.labels (default true when zoomed in) */
  D.footprints = function (ctx, view, board, opts) {
    opts = opts || {};
    board.footprints.forEach((f, i) => {
      const sel = i === opts.selected, hov = i === opts.hover;
      ctx.beginPath(); polyPath(ctx, f.courtyard);
      ctx.strokeStyle = sel ? LAB.ACCENT : hov ? '#d8dbe0' : (f.side === 'B' ? '#4a4f56' : '#6b7178');
      ctx.lineWidth = view.px(sel || hov ? 1.6 : 0.8);
      if (f.side === 'B') ctx.setLineDash([view.px(3), view.px(3)]);
      ctx.stroke(); ctx.setLineDash([]);
      if (sel) { ctx.fillStyle = 'rgba(226,104,60,0.08)'; ctx.fill(); }
    });
    const showLabels = opts.labels != null ? opts.labels : view.scale > 6;
    if (showLabels) {
      view.screen(ctx); ctx.font = "10px 'Roboto Mono', monospace"; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      board.footprints.forEach((f, i) => {
        const [sx, sy] = view.toScreen((f.bbox[0] + f.bbox[2]) / 2, (f.bbox[1] + f.bbox[3]) / 2);
        ctx.fillStyle = i === opts.selected ? LAB.ACCENT : 'rgba(216,219,224,0.75)'; ctx.fillText(f.ref, sx, sy);
      });
      view.board(ctx);
    }
  };
  /** airwires from LAB.ratsnest; opts.color, opts.width px */
  D.ratsnest = function (ctx, view, board, wires, opts) {
    opts = opts || {}; ctx.lineWidth = view.px(opts.width || 1.2);
    for (const w of wires) { ctx.strokeStyle = opts.color || LAB.netColor(board, w.net); ctx.globalAlpha = 0.85; ctx.beginPath(); ctx.moveTo(w.ax, w.ay); ctx.lineTo(w.bx, w.by); ctx.stroke(); }
    ctx.globalAlpha = 1;
  };
  /** the whole board in a sensible default order. opts: {zones, tracks, vias, pads, footprints, ratsnest:wires, selected, hover, layers} */
  D.board = function (ctx, view, board, opts) {
    opts = opts || {}; view.board(ctx);
    D.outline(ctx, view, board);
    if (opts.zones !== false) D.zones(ctx, view, board, { layers: opts.zoneLayers || ['F.Cu', 'B.Cu'], alpha: 0.12 });
    if (opts.tracks !== false) D.tracks(ctx, view, board, { layers: opts.layers });
    if (opts.vias !== false) D.vias(ctx, view, board);
    if (opts.pads !== false) D.pads(ctx, view, board);
    if (opts.footprints !== false) D.footprints(ctx, view, board, { selected: opts.selected, hover: opts.hover });
    if (opts.ratsnest) D.ratsnest(ctx, view, board, opts.ratsnest);
  };

  // ---------- page shell ----------
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const list = (a, tag) => Array.isArray(a) ? `<${tag}>${a.map(x => `<li>${x}</li>`).join('')}</${tag}>` : `<p>${a || ''}</p>`;
  /**
   * Build the standard demo page into <body>. cfg:
   *  num, title, stream, idea, assumption, tryThis:[3 strings], faked:[strings] (HTML allowed in these),
   *  boards:['qwiic','esp32s3','motor'] (default: all loaded), board:'qwiic',
   *  tiles:[{id, label, unit, digits}], controls: HTML string for the side panel's Controls box (or omit),
   *  onBoard(page) called after (re)loading the board, onReset(page) (default: reload board),
   *  frame(page, dt) per frame before draw, draw(page, ctx, view) (default: LAB.draw.board),
   *  drag: {down(page, pt, ev) -> truthy to claim, move(page, pt, ev), up(page, pt, ev)} pt = {x,y} mm,
   *  hover(page, pt) pointer move without button, hint: text bottom-left of canvas.
   * Returns page: {cfg, board, boardName, view, ctx, canvas, state:{}, set(id, v), get(id), reload(name), fpScreen(ref)}.
   */
  LAB.page = function (cfg) {
    const names = (cfg.boards || LAB.boardNames()).filter(n => (window.LAB_BOARDS || {})[n]);
    document.body.classList.add('ax', 'lab');
    document.title = (cfg.num ? cfg.num + ' ' : '') + cfg.title + ' · routing lab';
    document.body.innerHTML = `
      <header class="lab-head">
        <h1>${esc(cfg.title)}</h1>
        <span class="lab-meta">${esc(cfg.num || '')} · ${esc(cfg.stream || '')} · routing lab</span>
        <div class="lab-ctrl">
          ${names.length > 1 ? `<select id="lab-board" title="Board">${names.map(n => `<option value="${n}">${n}</option>`).join('')}</select>` : ''}
          <button class="ax-btn" id="lab-fit">Fit view</button>
          <button class="ax-btn primary" id="lab-reset" data-fx="ripple">Reset</button>
        </div>
      </header>
      <div class="lab-tiles">${(cfg.tiles || []).map(t => `
        <div class="ax-tile"><div class="ax-label">${esc(t.label)}</div>
        <div class="ax-value"><span id="tile-${t.id}">–</span>${t.unit ? ` <small>${esc(t.unit)}</small>` : ''}</div>
        ${t.sub ? `<div class="ax-sub">${esc(t.sub)}</div>` : ''}</div>`).join('')}</div>
      <main class="lab-main">
        <div class="lab-stage" id="lab-stage"><canvas id="lab-canvas"></canvas>
          <div class="lab-tip" id="lab-tip"></div>
          <div class="lab-hint">${esc(cfg.hint || 'drag: interact · right-drag or space-drag: pan · wheel: zoom')}</div>
          <div class="lab-fps" id="lab-fps"></div></div>
        <aside class="lab-side">
          <section class="ax-panel"><h2>Idea</h2><p>${cfg.idea || ''}</p></section>
          <section class="ax-panel"><h2>Assumption under test</h2><p>${cfg.assumption || ''}</p></section>
          <section class="ax-panel"><h2>Try this</h2>${list(cfg.tryThis, 'ol')}</section>
          ${cfg.controls ? `<section class="ax-panel"><h2>Controls</h2><div class="lab-controls" id="lab-controls">${cfg.controls}</div></section>` : ''}
          <section class="ax-panel"><h2>What is faked</h2>${list(cfg.faked, 'ul')}</section>
        </aside>
      </main>`;
    const canvas = document.getElementById('lab-canvas');
    const view = new View(canvas);
    const page = { cfg, view, canvas, ctx: view.ctx, state: {}, board: null, boardName: null, tiles: {}, fps: 0, mouse: null };
    const tileDigits = {}; (cfg.tiles || []).forEach(t => { tileDigits[t.id] = t.digits != null ? t.digits : 1; });
    /** set a readout tile; numbers flash and tween via axSet; strings set as-is */
    page.set = function (id, v) {
      const el = document.getElementById('tile-' + id); if (!el) return;
      if (page.tiles[id] === v) return; page.tiles[id] = v;
      if (typeof v === 'number' && isFinite(v) && window.axSet) window.axSet(el, v, { digits: tileDigits[id] });
      else el.textContent = typeof v === 'number' ? v.toFixed(tileDigits[id]) : v;
    };
    page.get = id => page.tiles[id];
    page.tip = function (html, px, py) {
      const t = document.getElementById('lab-tip');
      if (!html) { t.style.display = 'none'; return; }
      t.innerHTML = html; t.style.display = 'block'; t.style.left = (px + 14) + 'px'; t.style.top = (py + 10) + 'px';
    };
    /** client coords of footprint center (for scripted checks) */
    page.fpScreen = function (ref) {
      const f = page.board.footprints[page.board.fpByRef[ref]]; if (!f) return null;
      const [sx, sy] = view.toScreen((f.bbox[0] + f.bbox[2]) / 2, (f.bbox[1] + f.bbox[3]) / 2);
      const r = canvas.getBoundingClientRect(); return [r.left + sx, r.top + sy];
    };
    /** client coords of a board point in mm */
    page.clientOf = function (x, y) { const [sx, sy] = view.toScreen(x, y), r = canvas.getBoundingClientRect(); return [r.left + sx, r.top + sy]; };
    page.reload = function (name) {
      name = name || page.boardName || cfg.board || names[0];
      page.boardName = name; page.board = LAB.loadBoard(name); page.state = {};
      const s = document.getElementById('lab-board'); if (s && s.value !== name) s.value = name;
      view.resize(); view.fit(page.board.bbox);
      if (cfg.onBoard) cfg.onBoard(page);
    };
    page.fit = () => { view.resize(); view.fit(page.board.bbox); };

    // pointer plumbing
    let drag = null, space = false;
    const pt = e => { const r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, b = view.toBoard(px, py); return { x: b[0], y: b[1], px, py }; };
    window.addEventListener('keydown', e => { if (e.code === 'Space' && e.target === document.body) { space = true; e.preventDefault(); } });
    window.addEventListener('keyup', e => { if (e.code === 'Space') space = false; });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId); const p = pt(e);
      if (e.button === 0 && !space && cfg.drag && cfg.drag.down && cfg.drag.down(page, p, e)) drag = { kind: 'demo' };
      else drag = { kind: 'pan', px: p.px, py: p.py };
    });
    canvas.addEventListener('pointermove', e => {
      const p = pt(e); page.mouse = p;
      if (!drag) { if (cfg.hover) cfg.hover(page, p, e); return; }
      if (drag.kind === 'pan') { view.ox += p.px - drag.px; view.oy += p.py - drag.py; drag.px = p.px; drag.py = p.py; }
      else if (cfg.drag.move) cfg.drag.move(page, p, e);
    });
    const end = e => { if (drag && drag.kind === 'demo' && cfg.drag.up) cfg.drag.up(page, pt(e), e); drag = null; };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', e => { e.preventDefault(); const p = pt(e); view.zoomAt(p.px, p.py, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    page.dragging = () => !!drag;

    const sel = document.getElementById('lab-board');
    if (sel) { sel.value = cfg.board && names.includes(cfg.board) ? cfg.board : names[0]; sel.addEventListener('change', () => page.reload(sel.value)); }
    document.getElementById('lab-reset').addEventListener('click', () => { if (cfg.onReset) cfg.onReset(page); else page.reload(); });
    document.getElementById('lab-fit').addEventListener('click', page.fit);
    window.addEventListener('resize', () => { view.resize(); });

    // frame loop
    let last = performance.now(), acc = 0, frames = 0;
    const fpsEl = document.getElementById('lab-fps');
    function frame(now) {
      const dt = Math.min(0.1, (now - last) / 1000); last = now; acc += dt; frames++;
      if (acc > 0.5) { page.fps = frames / acc; fpsEl.textContent = page.fps.toFixed(0) + ' fps'; acc = 0; frames = 0; }
      view.resize();
      try {
        if (cfg.frame) cfg.frame(page, dt);
        const ctx = view.ctx; view.screen(ctx); ctx.clearRect(0, 0, view.w, view.h);
        if (cfg.draw) cfg.draw(page, ctx, view); else D.board(ctx, view, page.board);
      } catch (err) { frameError(err); }
      requestAnimationFrame(frame);
    }
    // A throw in a demo's frame or draw is reported once (console and side panel) and the loop keeps running.
    const seenErrors = new Set();
    function frameError(err) {
      const msg = String(err && err.stack || err);
      if (seenErrors.has(msg)) return; seenErrors.add(msg);
      console.error(err);
      const side = document.querySelector('.ax-panel');
      if (!side) return;
      let box = document.getElementById('lab-error');
      if (!box) {
        box = document.createElement('section'); box.className = 'ax-panel'; box.id = 'lab-error';
        box.innerHTML = '<h2>Error in this frame</h2><pre style="white-space:pre-wrap;font-size:11px;color:var(--ax-critical,#ff5a4a);margin:0"></pre>';
        side.parentNode.insertBefore(box, side);
      }
      box.querySelector('pre').textContent = String(err && err.message || err) + ' (frame loop kept running; see console)';
    }
    if (!names.length) throw new Error('LAB: no boards loaded; add <script src="../../kit/boards/qwiic.js">');
    page.reload(sel ? sel.value : (cfg.board || names[0]));
    requestAnimationFrame(frame);
    window.LAB_PAGE = page;
    return page;
  };
})();
