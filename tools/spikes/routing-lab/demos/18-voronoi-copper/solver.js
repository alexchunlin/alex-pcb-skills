/* 18 voronoi-copper solver: raster partition of one copper layer into one connected territory per net.
   Classic script, global window.VC. All lengths mm, raster index c = j*nx + i. */
(function () {
  'use strict';
  const VC = window.VC = {};
  const SQ2 = Math.SQRT2;

  // ---------- binary min-heap on (Float64 key, Int32 value) ----------
  function Heap(cap) { this.k = new Float64Array(cap); this.v = new Int32Array(cap); this.n = 0; }
  Heap.prototype.push = function (key, val) {
    if (this.n >= this.k.length) { const k = new Float64Array(this.k.length * 2), v = new Int32Array(this.k.length * 2); k.set(this.k); v.set(this.v); this.k = k; this.v = v; }
    let i = this.n++; const K = this.k, V = this.v;
    while (i > 0) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = key; V[i] = val;
  };
  Heap.prototype.pop = function () { // returns value; key in this.top
    const K = this.k, V = this.v, rv = V[0]; this.top = K[0];
    const n = --this.n; if (n === 0) return rv;
    const key = K[n], val = V[n]; let i = 0;
    for (;;) { let l = 2 * i + 1; if (l >= n) break; const r = l + 1; if (r < n && K[r] < K[l]) l = r; if (K[l] >= key) break; K[i] = K[l]; V[i] = V[l]; i = l; }
    K[i] = key; V[i] = val; return rv;
  };
  VC.Heap = Heap;

  // ---------- IPC-2221 external width for current ----------
  /** width in mm for current I (A), 1 oz (1.378 mil), dT 10 C, external layer */
  VC.ipcWidth = function (I) {
    if (!(I > 0)) return 0;
    const area = Math.pow(I / (0.048 * Math.pow(10, 0.44)), 1 / 0.725); // mil^2
    return area / 1.378 * 0.0254;
  };

  function pip(x, y, poly) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  /** Build the static raster for (board, layer, cell h): outline mask, pad cells, pad keepouts, skeletons.
      opts.exclude: Set of net ids that do not grow (still obstacles). */
  VC.build = function (board, layer, h, opts) {
    opts = opts || {};
    const bb = board.bbox, x0 = bb[0], y0 = bb[1];
    const nx = Math.ceil((bb[2] - bb[0]) / h), ny = Math.ceil((bb[3] - bb[1]) / h), N = nx * ny;
    const R = { board, layer, h, x0, y0, nx, ny, N };
    // outline mask (scanline crossings per row)
    const inside = new Uint8Array(N);
    const rings = [board.outline].concat(board.outline_holes || []);
    for (let j = 0; j < ny; j++) {
      const y = y0 + (j + 0.5) * h, xs = [];
      for (const poly of rings) for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const ya = poly[a][1], yb = poly[b][1];
        if ((ya > y) !== (yb > y)) xs.push(poly[a][0] + (y - ya) / (yb - ya) * (poly[b][0] - poly[a][0]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - x0) / h - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - x0) / h - 0.5));
        for (let i = i0; i <= i1; i++) inside[j * nx + i] = 1;
      }
    }
    // pads on this layer (TH pads are on every copper layer)
    const padNet = new Int32Array(N).fill(-1), padOf = new Int32Array(N).fill(-1);
    const padsOn = [];
    board.pads.forEach((p, pi) => {
      if (!p.layers.includes(layer) && !(p.drill > 0)) return;
      padsOn.push(pi);
      const poly = p.poly && p.poly.length ? p.poly : null, rr = Math.max(p.w, p.h) / 2;
      let bx0 = p.x - rr, by0 = p.y - rr, bx1 = p.x + rr, by1 = p.y + rr;
      if (poly) { bx0 = Infinity; by0 = Infinity; bx1 = -Infinity; by1 = -Infinity; for (const q of poly) { bx0 = Math.min(bx0, q[0]); by0 = Math.min(by0, q[1]); bx1 = Math.max(bx1, q[0]); by1 = Math.max(by1, q[1]); } }
      const i0 = Math.max(0, Math.floor((bx0 - x0) / h)), i1 = Math.min(nx - 1, Math.floor((bx1 - x0) / h));
      const j0 = Math.max(0, Math.floor((by0 - y0) / h)), j1 = Math.min(ny - 1, Math.floor((by1 - y0) / h));
      const net = p.npth ? 0 : p.net;
      let any = false, best = -1, bd = Infinity;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * h, y = y0 + (j + 0.5) * h, c = j * nx + i;
        const d = Math.hypot(x - p.x, y - p.y); if (d < bd) { bd = d; best = c; }
        if (poly ? pip(x, y, poly) : d <= rr) { padNet[c] = net; padOf[c] = pi; any = true; }
      }
      if (!any && best >= 0) { padNet[best] = net; padOf[best] = pi; } // tiny pad: at least its center cell
    });
    // clearance in cells and the disc of offsets
    const clr = board.rules.clearance || 0.2;
    const rf = Math.max(1, clr / h), rc = Math.ceil(rf); // keepout radius in cells, centre to centre
    const disc = []; for (let dj = -rc; dj <= rc; dj++) for (let di = -rc; di <= rc; di++) if (di * di + dj * dj <= rf * rf + 0.01 && (di || dj)) disc.push(di, dj);
    // keep[c]: -1 free, k only net k may take it, -2 nobody (no-net pad, NPTH, or two nets' keepouts overlap)
    const keep = new Int32Array(N).fill(-1);
    const stamp = (c, k) => { const cur = keep[c]; if (cur === -1) keep[c] = k; else if (cur !== k) keep[c] = -2; };
    for (let c = 0; c < N; c++) {
      const k = padNet[c]; if (k < 0) continue;
      const kk = k === 0 ? -2 : k; stamp(c, kk);
      const i = c % nx, j = (c / nx) | 0;
      for (let q = 0; q < disc.length; q += 2) { const a = i + disc[q], b = j + disc[q + 1]; if (a >= 0 && b >= 0 && a < nx && b < ny) stamp(b * nx + a, kk); }
    }
    for (let c = 0; c < N; c++) if (padNet[c] > 0) keep[c] = padNet[c]; // a pad cell always belongs to its own net
    // crowd[c]: net of a pad within ~0.6 mm (or -2 if several); skeletons pay extra to pass foreign pins so they don't wall them in
    const crowd = new Int32Array(N).fill(-1), rcr = Math.max(2, Math.round(0.6 / h)), discC = [];
    for (let dj = -rcr; dj <= rcr; dj++) for (let di = -rcr; di <= rcr; di++) if (di * di + dj * dj <= rcr * rcr) discC.push(di, dj);
    for (let c = 0; c < N; c++) {
      const k = padNet[c]; if (k <= 0) continue; const i = c % nx, j = (c / nx) | 0;
      for (let q = 0; q < discC.length; q += 2) { const a = i + discC[q], b = j + discC[q + 1]; if (a >= 0 && b >= 0 && a < nx && b < ny) { const m = b * nx + a, cur = crowd[m]; crowd[m] = cur === -1 || cur === k ? k : -2; } }
    }
    R.crowd = crowd;
    Object.assign(R, { inside, padNet, padOf, padsOn, keep, rc, disc, clr });
    skeletons(R, opts.exclude || new Set());
    return R;
  };

  // neighbor offsets (8-connected) and step costs
  function nbrs(nx) { return { d: [1, -1, nx, -nx, nx + 1, nx - 1, -nx + 1, -nx - 1], di: [1, -1, 0, 0, 1, -1, 1, -1], w: [1, 1, 1, 1, SQ2, SQ2, SQ2, SQ2] }; }

  /** Skeleton-first: join each net's pads on this layer by a cheap tree, highest current first; later nets route around. */
  function skeletons(R, exclude) {
    const { board, nx, ny, N, inside, padNet, padOf, keep, disc } = R;
    const skel = new Int32Array(N).fill(-1), skKeep = new Int32Array(N).fill(-1);
    const dist = new Float64Array(N), par = new Int32Array(N), seen = new Int32Array(N), inTree = new Int32Array(N);
    let gen = 0;
    const NB = nbrs(nx), heap = new Heap(1 << 14);
    const netPads = new Map();
    for (const pi of R.padsOn) { const p = board.pads[pi]; if (p.npth || !p.net) continue; if (!netPads.has(p.net)) netPads.set(p.net, []); netPads.get(p.net).push(pi); }
    const padCells = new Map(); for (let c = 0; c < N; c++) if (padOf[c] >= 0) { const pi = padOf[c]; if (!padCells.has(pi)) padCells.set(pi, []); padCells.get(pi).push(c); }
    // highest current first; ground last (on the real board it has two planes, and its star tree would wall others in)
    const rank = k => { const it = board.nets[k].intent || {}; return it.kind === 'ground' ? -1 : (it.amps || 0); };
    const order = [...netPads.keys()].sort((a, b) => rank(b) - rank(a) || a - b);
    const skelIslands = {};
    const pass = (c, k) => inside[c] && (keep[c] === -1 || keep[c] === k) && (skKeep[c] === -1 || skKeep[c] === k);
    for (const k of order) {
      if (exclude.has(k)) { skelIslands[k] = 0; continue; }
      const pads = netPads.get(k).filter(pi => padCells.has(pi));
      if (pads.length < 2) { skelIslands[k] = 1; continue; }
      gen++;
      const remaining = new Set(pads);
      // pads that touch through overlapping cells count as already joined via the pad raster
      let comps = 0;
      const addSource = (c) => { dist[c] = 0; par[c] = -1; seen[c] = gen; inTree[c] = gen; heap.push(0, c); };
      const addPad = (pi) => { remaining.delete(pi); for (const c of padCells.get(pi)) if (inTree[c] !== gen) addSource(c); };
      while (remaining.size) {
        comps++;
        addPad(remaining.values().next().value);
        while (heap.n && remaining.size) {
          const c = heap.pop(), d = heap.top; if (d > dist[c]) continue;
          const pi = padOf[c];
          if (pi >= 0 && remaining.has(pi) && board.pads[pi].net === k) {
            // trace back to the tree, make the path part of the tree
            let t = c; while (t >= 0 && inTree[t] !== gen) { const nt = par[t]; skel[t] = k; addSource(t); t = nt; }
            addPad(pi); continue;
          }
          const i = c % nx;
          for (let q = 0; q < 8; q++) {
            const ii = i + NB.di[q]; if (ii < 0 || ii >= nx) continue;
            const n = c + NB.d[q]; if (n < 0 || n >= N || !pass(n, k)) continue;
            // diagonal moves may not squeeze between two blocked orthogonal cells
            if (q >= 4 && (!pass(c + NB.di[q], k) || !pass(n - NB.di[q], k))) continue;
            const cr = R.crowd[n], nd = d + NB.w[q] * (cr === -1 || cr === k ? 1 : 4);
            if (seen[n] !== gen || nd < dist[n]) { seen[n] = gen; dist[n] = nd; par[n] = c; heap.push(nd, n); }
          }
        }
        heap.n = 0;
      }
      skelIslands[k] = comps;
      // keep other nets one clearance away from this skeleton
      for (let c = 0; c < N; c++) if (skel[c] === k) {
        const i = c % nx, j = (c / nx) | 0; if (skKeep[c] === -1) skKeep[c] = k;
        for (let q = 0; q < disc.length; q += 2) { const a = i + disc[q], b = j + disc[q + 1]; if (a >= 0 && b >= 0 && a < nx && b < ny) { const m = b * nx + a; if (skKeep[m] === -1) skKeep[m] = k; } }
      }
    }
    Object.assign(R, { skel, skKeep, netPads, padCells, skelIslands });
  }

  /** Bias raster from brush strokes [{net, x, y, r}] */
  VC.bias = function (R, strokes) {
    const { nx, ny, h, x0, y0 } = R, b = new Int32Array(R.N).fill(-1);
    for (const s of strokes) {
      const i0 = Math.max(0, Math.floor((s.x - s.r - x0) / h)), i1 = Math.min(nx - 1, Math.floor((s.x + s.r - x0) / h));
      const j0 = Math.max(0, Math.floor((s.y - s.r - y0) / h)), j1 = Math.min(ny - 1, Math.floor((s.y + s.r - y0) / h));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * h, y = y0 + (j + 0.5) * h; if (Math.hypot(x - s.x, y - s.y) <= s.r) b[j * nx + i] = s.net;
      }
    }
    return b;
  };

  /** Grow: weighted multi-source Dijkstra. speed[k] > 0; exclude: Set of nets that don't grow. Returns final labels after the gap. */
  VC.grow = function (R, speed, bias, exclude, cap) { // cap[k]: max reach in mm from pads/skeleton (Infinity = uncapped)
    const { nx, N, inside, padNet, keep, skel, skKeep } = R;
    const label = new Int32Array(N).fill(-1), dist = new Float64Array(N).fill(Infinity), fixed = new Uint8Array(N), gd = new Float32Array(N);
    const heap = new Heap(N), NB = nbrs(nx);
    for (let c = 0; c < N; c++) {
      let k = padNet[c] > 0 ? padNet[c] : skel[c];
      if (k > 0) { label[c] = k; fixed[c] = 1; if (!exclude.has(k)) { dist[c] = 0; heap.push(0, c); } }
    }
    const pass = (c, k) => inside[c] && !fixed[c] && (keep[c] === -1 || keep[c] === k) && (skKeep[c] === -1 || skKeep[c] === k);
    while (heap.n) {
      const c = heap.pop(), d = heap.top; if (d > dist[c]) continue;
      const k = label[c], inv = 1 / (speed[k] || 1), i = c % nx;
      for (let q = 0; q < 8; q++) {
        const ii = i + NB.di[q]; if (ii < 0 || ii >= nx) continue;
        const n = c + NB.d[q]; if (n < 0 || n >= N || !pass(n, k)) continue;
        const bn = bias ? bias[n] : -1;
        const ngd = bn === k ? 0 : gd[c] + NB.w[q] * R.h; if (cap && ngd > cap[k]) continue; // a brush stroke lifts the greed cap
        const f = bn < 0 ? 1 : bn === k ? 0.08 : 6;

        const nd = d + NB.w[q] * inv * f;
        if (nd < dist[n]) { dist[n] = nd; label[n] = k; gd[n] = ngd; heap.push(nd, n); }
      }
    }
    // gap: clear cells within half the clearance of another net (or the board edge); pads and skeletons stay
    const out = new Int32Array(label), r = Math.max(1, Math.ceil(R.clr / 2 / R.h)), ny = R.ny;
    for (let c = 0; c < N; c++) {
      const k = label[c]; if (k < 0 || fixed[c]) continue;
      const i = c % nx, j = (c / nx) | 0; let clear = false;
      for (let dj = -r; dj <= r && !clear; dj++) for (let di = -r; di <= r; di++) {
        if (di * di + dj * dj > r * r + 0.01) continue;
        const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) { clear = true; break; }
        const m = b * nx + a; if (!inside[m] || (label[m] >= 0 && label[m] !== k)) { clear = true; break; }
      }
      if (clear) out[c] = -1;
    }
    for (let c = 0; c < N; c++) if (exclude.has(out[c]) && !fixed[c]) out[c] = -1;
    // drop grown copper the gap cut off from its pads and skeleton (orphan slivers, like KiCad's island removal)
    const reach = new Uint8Array(N), st = new Int32Array(N); let sp = 0, orphan = 0;
    for (let c = 0; c < N; c++) if (fixed[c] && out[c] >= 0) { reach[c] = 1; st[sp++] = c; }
    while (sp) {
      const t = st[--sp], k = out[t], i = t % nx;
      for (let q = 0; q < 8; q++) { const ii = i + NB.di[q]; if (ii < 0 || ii >= nx) continue; const n = t + NB.d[q]; if (n < 0 || n >= N || reach[n] || out[n] !== k) continue; reach[n] = 1; st[sp++] = n; }
    }
    for (let c = 0; c < N; c++) if (out[c] >= 0 && !reach[c]) { out[c] = -1; orphan++; }
    return { label: out, fixed, orphanMm2: orphan * R.h * R.h };
  };

  /** Measure: distance transform, components per net, area, neck + bottleneck path + resistance proxy per net. */
  VC.measure = function (R, L, exclude) {
    const { nx, ny, N, h, board } = R, lab = L.label;
    // chamfer distance (cells) to the nearest cell not of the same net
    const dt = new Float32Array(N);
    for (let c = 0; c < N; c++) dt[c] = lab[c] >= 0 ? 1e9 : 0;
    const get = (a, b, k) => (a < 0 || b < 0 || a >= nx || b >= ny) ? 0 : (lab[b * nx + a] === k ? dt[b * nx + a] : 0);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i, k = lab[c]; if (k < 0) continue;
      dt[c] = Math.min(dt[c], get(i - 1, j, k) + 1, get(i, j - 1, k) + 1, get(i - 1, j - 1, k) + SQ2, get(i + 1, j - 1, k) + SQ2);
    }
    for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const c = j * nx + i, k = lab[c]; if (k < 0) continue;
      dt[c] = Math.min(dt[c], get(i + 1, j, k) + 1, get(i, j + 1, k) + 1, get(i + 1, j + 1, k) + SQ2, get(i - 1, j + 1, k) + SQ2);
    }
    // components (8-connected) and area per net
    const comp = new Int32Array(N).fill(-1), nets = {}, compSize = [];
    const stack = new Int32Array(N); let nc = 0, copper = 0, inside = 0;
    for (let c = 0; c < N; c++) { if (R.inside[c]) inside++; if (lab[c] >= 0) copper++; }
    for (let c = 0; c < N; c++) {
      const k = lab[c]; if (k < 0 || comp[c] >= 0) continue;
      const s = nets[k] || (nets[k] = { net: k, comps: 0, cells: 0 }); s.comps++;
      const before = s.cells; let sp = 0; stack[sp++] = c; comp[c] = nc;
      while (sp) {
        const t = stack[--sp]; s.cells++; const i = t % nx, j = (t / nx) | 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
          const m = b * nx + a; if (lab[m] === k && comp[m] < 0) { comp[m] = nc; stack[sp++] = m; }
        }
      }
      compSize[nc] = s.cells - before; nc++;
    }
    // neck: bottleneck (max-min width) path between the two largest pads of the net in one component
    const best = new Float64Array(N), par = new Int32Array(N), seen = new Int32Array(N), NB = nbrs(nx), heap = new Heap(1 << 12);
    let gen = 0;
    // pad-limited: the border nearest the neck is within 0.6 mm of another net's pad (or a no-net pad / hole)
    const padLimited = (c0, k) => { // returns 'pad', 'skeleton' or '' for what fixes the border nearest the neck
      const i0 = c0 % nx, j0 = (c0 / nx) | 0, rr = Math.ceil(dt[c0]) + 2; let bd = Infinity, lim = '';
      const why = m => ((R.crowd[m] !== -1 && R.crowd[m] !== k) || R.keep[m] === -2) ? 'pad' : (R.skKeep[m] !== -1 && R.skKeep[m] !== k) ? 'skeleton' : '';
      for (let dj = -rr; dj <= rr; dj++) for (let di = -rr; di <= rr; di++) {
        const a = i0 + di, b = j0 + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
        const m = b * nx + a; if (lab[m] === k) continue;
        const d = di * di + dj * dj;
        if (d < bd - 1e-9) { bd = d; lim = why(m); } else if (Math.abs(d - bd) < 1e-9 && !lim) lim = why(m);
      }
      return lim;
    };
    const width = c => Math.max(0, (2 * dt[c] - 1)) * h; // mm, a 1-cell strip is h wide
    for (const key in nets) {
      const s = nets[key], k = s.net; s.area = s.cells * h * h;
      if (exclude.has(k)) continue;
      const pads = (R.netPads.get(k) || []).filter(pi => R.padCells.has(pi));
      if (pads.length < 2) continue;
      const area = pi => board.pads[pi].w * board.pads[pi].h;
      const sorted = pads.slice().sort((a, b) => area(b) - area(a) || a - b);
      const A = sorted[0], cA = comp[R.padCells.get(A)[0]];
      let B = -1, bestD = -1;
      // second pad: the largest pad of another footprint in the same component; ties broken by distance
      for (const pi of sorted.slice(1)) {
        if (comp[R.padCells.get(pi)[0]] !== cA) continue;
        const pa = board.pads[A], pb = board.pads[pi]; if (pb.ref === pa.ref && B >= 0) continue;
        const sc = area(pi) * 1000 + Math.hypot(pb.x - pa.x, pb.y - pa.y) + (pb.ref !== pa.ref ? 1e6 : 0);
        if (sc > bestD) { bestD = sc; B = pi; }
      }
      if (B < 0) continue;
      gen++;
      const srcSet = R.padCells.get(A), dstPad = B;
      for (const c of srcSet) { best[c] = Infinity; par[c] = -1; seen[c] = gen; heap.push(-Infinity, c); }
      let hit = -1;
      while (heap.n) {
        const c = heap.pop(), v = -heap.top; if (v < best[c]) continue;
        if (R.padOf[c] === dstPad) { hit = c; break; }
        const i = c % nx;
        for (let q = 0; q < 8; q++) {
          const ii = i + NB.di[q]; if (ii < 0 || ii >= nx) continue;
          const n = c + NB.d[q]; if (n < 0 || n >= N || lab[n] !== k) continue;
          const w = (R.padOf[n] === A || R.padOf[n] === dstPad) ? Infinity : width(n);
          const nv = Math.min(v, w);
          if (seen[n] !== gen || nv > best[n]) { seen[n] = gen; best[n] = nv; par[n] = c; heap.push(-nv, n); }
        }
      }
      heap.n = 0;
      if (hit < 0) continue;
      const path = []; let neckC = -1, neckW = Infinity, sq = 0, len = 0;
      for (let t = hit, prev = -1; t >= 0; prev = t, t = par[t]) {
        path.push(t);
        const own = R.padOf[t] === A || R.padOf[t] === dstPad;
        const w = width(t);
        if (!own && w < neckW) { neckW = w; neckC = t; }
        if (prev >= 0) { const ds = (Math.abs(prev - t) === 1 || Math.abs(prev - t) === nx) ? h : h * SQ2; len += ds; sq += ds / Math.max(w, h); }
      }
      if (neckC < 0) { neckW = Math.max(width(hit), h); neckC = hit; } // pads touch directly
      s.neckC = neckC; s.padLimited = padLimited(neckC, k); s.neck = neckW; s.neckX = R.x0 + (neckC % nx + 0.5) * h; s.neckY = R.y0 + (((neckC / nx) | 0) + 0.5) * h;
      s.path = path.map(c => [R.x0 + (c % nx + 0.5) * h, R.y0 + (((c / nx) | 0) + 0.5) * h]);
      s.squares = sq; s.pathLen = len; s.padA = A; s.padB = B;
    }
    // pole of inaccessibility: the cell with the largest distance to the border, per net
    for (let c = 0; c < N; c++) { const k = lab[c]; if (k < 0) continue; const st = nets[k]; if (!st.poleD || dt[c] > st.poleD) { st.poleD = dt[c]; st.poleC = c; } }
    for (const key in nets) { const st = nets[key]; st.poleX = R.x0 + (st.poleC % nx + 0.5) * h; st.poleY = R.y0 + (((st.poleC / nx) | 0) + 0.5) * h; st.poleR = Math.max(0, st.poleD - 0.5) * h; }
    // islands beyond the largest: one marker per island at a pad of that island
    for (const key in nets) {
      const st = nets[key]; if (st.comps < 2) continue;
      const byComp = new Map();
      for (const pi of (R.netPads.get(st.net) || [])) { const cs = R.padCells.get(pi); if (!cs) continue; const cc = comp[cs[0]]; if (cc >= 0 && !byComp.has(cc)) byComp.set(cc, pi); }
      let main = -1; for (const cc of byComp.keys()) if (main < 0 || compSize[cc] > compSize[main]) main = cc;
      st.islandPads = [...byComp.entries()].filter(e => e[0] !== main).map(e => e[1]);
    }
    return { dt, nets, fill: inside ? copper / inside : 0 };
  };
})();
