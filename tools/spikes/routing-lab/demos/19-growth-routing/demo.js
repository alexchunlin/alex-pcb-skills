// 19 growth-routing: every net is a slime mold. All nets grow noisy shortest-path tendrils at once on a
// two-layer grid; agreeing tendrils thicken into tubes, the rest decay. Nets repel each other's trails,
// paint repels or attracts, clicking a tube poisons it. Freeze cools to zero and extracts tracks.
(function () {
  'use strict';
  const G = LAB.geom;

  // ---------- parameters ----------
  const CELL = { qwiic: 0.2, esp32s3: 0.3, motor: 0.3 };   // grid pitch, mm
  const BUDGET_MS = 12;          // solver time per frame before the net rotation pauses
  const RHO = 0.08;              // trail decay per net update
  const REINF = 0.6;             // self reinforcement weight
  const FLOOR = 0.3;             // cell cost floor
  const HW = 0.6;                // A* heuristic weight per mm-cell
  const MARGIN = 0.06;           // hysteresis: new best must be 6 % cheaper
  const HIST_INC = 0.06, HIST_MAX = 6, HIST_DECAY = 0.9993;
  const K_DECAY = 0.9985, K_POISON = 7;
  const PAD_INFL_EXTRA = 0.05;   // foreign pads blocked to clearance + this, measured from the track centerline
  const EDGE_CLEAR = 0.3;        // keep tube centerlines this far from the board edge, mm
  const ctl = { temp: 1.0, comp: 2.0, viaMM: 2.5, brush: 'repel', ghost: false, brushR: 0.8, paint: 6, seqGhost: false };
  const BIRTH_MS = 4000, BIRTH_T = 3.0, HEAT_MS = 1500, HEAT_T = 1.5;

  // ---------- smooth noise tile (fresh field per search = random offset into it) ----------
  const NS = 256, NOISE = new Float32Array(NS * NS);
  (function () {
    let a = new Float32Array(NS * NS), b = new Float32Array(NS * NS);
    for (let i = 0; i < a.length; i++) a[i] = Math.random();
    const r = 4;
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < NS; y++) for (let x = 0; x < NS; x++) { let s = 0; for (let k = -r; k <= r; k++) s += a[y * NS + ((x + k) & 255)]; b[y * NS + x] = s / (2 * r + 1); }
      for (let y = 0; y < NS; y++) for (let x = 0; x < NS; x++) { let s = 0; for (let k = -r; k <= r; k++) s += b[((y + k) & 255) * NS + x]; a[y * NS + x] = s / (2 * r + 1); }
    }
    let lo = Infinity, hi = -Infinity; for (const v of a) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < a.length; i++) NOISE[i] = (a[i] - lo) / (hi - lo);
  })();

  const rgbCache = {};
  const cvs1 = document.createElement('canvas').getContext('2d');
  function rgbOf(col) {
    if (rgbCache[col]) return rgbCache[col];
    cvs1.fillStyle = '#000'; cvs1.fillStyle = col; const h = cvs1.fillStyle;
    let r = [200, 200, 200];
    if (h[0] === '#') r = [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    else { const m = h.match(/\d+/g); if (m) r = [+m[0], +m[1], +m[2]]; }
    return (rgbCache[col] = r);
  }

  let S = null;   // solver state for the loaded board

  // ---------- build ----------
  function build(page) {
    const b = page.board, h = CELL[page.boardName] || 0.25;
    const x0 = b.bbox[0], y0 = b.bbox[1];
    const W = Math.ceil((b.bbox[2] - x0) / h) + 1, H = Math.ceil((b.bbox[3] - y0) / h) + 1, N = W * H;
    const clear = b.rules.clearance || 0.2;
    S = {
      h, x0, y0, W, H, N, clear, page,
      inside: new Uint8Array(N), insideBase: new Uint8Array(N), own: new Int32Array(2 * N), vown: new Int32Array(2 * N),
      P: new Float32Array(N), Hist: new Float32Array(2 * N), Tsum: new Float32Array(2 * N),
      other: new Float32Array(2 * N), tmp: new Float32Array(2 * N), diff: new Float32Array(2 * N), dep: new Float32Array(2 * N),
      g: new Float32Array(2 * N), par: new Int32Array(2 * N), stamp: new Int32Array(2 * N), closed: new Int32Array(2 * N), gen: 0,
      heapN: new Int32Array(1 << 16), heapF: new Float32Array(1 << 16), hs: 0,
      occ: new Int32Array(2 * N), conflictNodes: [], conflicts: 0,
      nets: [], rr: 0, mode: 'live', coolStart: 0, frozen: null, solveMs: 0, frameNo: 0, dirty: false, lastBuild: 0,
      paintDirty: true, lastTiles: 0, netsPerFrame: 0,
      offF: document.createElement('canvas'), offB: document.createElement('canvas'), offP: document.createElement('canvas'),
    };
    for (const c of [S.offF, S.offB, S.offP]) { c.width = W; c.height = H; }
    S.imgF = S.offF.getContext('2d').createImageData(W, H); S.imgB = S.offB.getContext('2d').createImageData(W, H);
    S.imgP = S.offP.getContext('2d').createImageData(W, H);
    S.maxT = new Float32Array(N); S.arg = new Int16Array(N);
    // board inside mask, cell centers at x0 + i*h
    const holes = b.outline_holes || [];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = x0 + i * h, y = y0 + j * h;
      if (!G.pointInPoly(x, y, b.outline) || G.distPointPolyEdge(x, y, b.outline) < EDGE_CLEAR) continue;
      if (holes.some(o => G.pointInPoly(x, y, o) || G.distPointPolyEdge(x, y, o) < EDGE_CLEAR)) continue;
      S.insideBase[j * W + i] = 1;
    }
    // nets to grow
    const skip = ['ground', 'nc'];
    for (let ni = 1; ni < b.nets.length; ni++) {
      const n = b.nets[ni];
      if (!n.pads || n.pads.length < 2 || (n.intent && skip.includes(n.intent.kind))) continue;
      const pads = n.pads.filter(pi => b.pads[pi].layers.some(l => l === 'F.Cu' || l === 'B.Cu'));
      if (pads.length < 2) continue;
      const nc = (b.netclasses && b.netclasses[n.class]) || {};
      const w = nc.track || b.rules.track || 0.25, vd = nc.via || 0.6;
      const col = LAB.netColor(b, ni);
      S.nets.push({ id: ni, name: n.name, pads, w, vd, col, rgb: rgbOf(col), r: Math.max(1, Math.floor((w + clear) / h - 1e-6)),
        T: new Float32Array(2 * N), K: new Float32Array(2 * N), edges: [], updates: 0 });
    }
    S.netIndex = {}; S.nets.forEach((n, i) => { S.netIndex[n.id] = i; });
    S.wmax = Math.max(0.25, ...S.nets.map(n => Math.max(n.w, n.vd)));
    rebuildOwners();
    // real board numbers, same nets
    const ids = new Set(S.nets.map(n => n.id));
    let L = 0; for (const t of b.tracks) if (ids.has(t.net)) L += Math.hypot(t.x2 - t.x1, t.y2 - t.y1);
    S.realLen = L; S.realVias = b.vias.filter(v => ids.has(v.net)).length;

  }

  const cellOf = (x, y) => { const i = Math.round((x - S.x0) / S.h), j = Math.round((y - S.y0) / S.h); return Math.max(0, Math.min(S.H - 1, j)) * S.W + Math.max(0, Math.min(S.W - 1, i)); };
  const padLmask = p => (p.layers.includes('F.Cu') ? 1 : 0) | (p.layers.includes('B.Cu') ? 2 : 0);

  /** pad ownership per layer: interior cells belong to the pad's net; cells within clearance of a pad are reserved for it */
  function rebuildOwners() {
    const b = S.page.board, { W, H, N, h, x0, y0 } = S;
    S.own.fill(0); S.vown.fill(0); S.inside.set(S.insideBase);
    const interior = new Uint8Array(2 * N); S.padIn = new Int32Array(2 * N);
    const stamp = (arr, p, infl, interiorPass) => {
      const net = p.net > 0 ? p.net : -1, lm = padLmask(p); if (!lm) return;
      const R = Math.max(p.w, p.h) / 2 + infl;
      const i0 = Math.max(0, Math.floor((p.x - R - x0) / h)), i1 = Math.min(W - 1, Math.ceil((p.x + R - x0) / h));
      const j0 = Math.max(0, Math.floor((p.y - R - y0) / h)), j1 = Math.min(H - 1, Math.ceil((p.y + R - y0) / h));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + i * h, y = y0 + j * h;
        const d = p.poly.length ? G.signedDistPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) - Math.max(p.w, p.h) / 2;
        const c = j * W + i;
        for (let l = 0; l < 2; l++) {
          if (!(lm & (1 << l))) continue; const n = l * N + c;
          if (interiorPass) {
            if (d > 0) continue;
            if (arr === S.own) { S.inside[c] = 1; interior[n] = 1; S.padIn[n] = S.padIn[n] === 0 || S.padIn[n] === net ? net : -1; }
            arr[n] = arr[n] === 0 || arr[n] === net ? net : -1;
          } else {
            if (d > infl || (arr !== S.vown && interior[n])) continue;
            arr[n] = arr[n] === 0 || arr[n] === net ? net : -1;
          }
        }
      }
    };
    for (const p of b.pads) stamp(S.own, p, 0, true);
    // wide nets (power classes) get their own map, blocked to clearance + half their width so the whole track clears
    S.wideMaps = {};
    for (const net of S.nets) if (net.w > 0.3 && !S.wideMaps[net.w]) S.wideMaps[net.w] = Int32Array.from(S.own);
    for (const p of b.pads) stamp(S.own, p, S.clear + PAD_INFL_EXTRA, false);
    for (const w in S.wideMaps) for (const p of b.pads) stamp(S.wideMaps[w], p, S.clear + w / 2, false);
    for (const net of S.nets) net.own = S.wideMaps[net.w] || S.own;
    for (const p of b.pads) stamp(S.vown, p, S.clear + 0.3, false);
    for (const p of b.pads) stamp(S.vown, p, 0, true);
    // pad endpoints for each net, MST edges kept by pad pair so their best paths survive a rebuild
    for (const net of S.nets) {
      const P = net.pads.map(pi => b.pads[pi]);
      net.ends = P.map(p => { const c = cellOf(p.x, p.y), lm = padLmask(p); S.inside[c] = 1; for (let l = 0; l < 2; l++) if (lm & (1 << l)) net.own[l * N + c] = net.id; return { cell: c, lm }; });
      const m = P.length, inT = new Array(m).fill(false), best = new Array(m).fill(Infinity), from = new Array(m).fill(-1); best[0] = 0;
      const old = {}; for (const e of net.edges) old[e.a + ',' + e.b] = e;
      const edges = [];
      for (let it = 0; it < m; it++) {
        let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
        inT[u] = true;
        if (from[u] >= 0) { const a = Math.min(from[u], u), bb = Math.max(from[u], u); edges.push(old[a + ',' + bb] || { a, b: bb, best: null, bestCost: Infinity, changedAt: performance.now(), stable: 0 }); }
        for (let i = 0; i < m; i++) if (!inT[i]) { const d = Math.hypot(P[i].x - P[u].x, P[i].y - P[u].y); if (d < best[i]) { best[i] = d; from[i] = u; } }
      }
      net.edges = edges;
    }
    S.dirty = false; S.lastBuild = performance.now(); seqStart();
  }

  // ---------- A* on the 2-layer grid ----------
  function heapPush(n, f) {
    if (S.hs >= S.heapN.length) { const a = new Int32Array(S.heapN.length * 2); a.set(S.heapN); S.heapN = a; const b = new Float32Array(S.heapF.length * 2); b.set(S.heapF); S.heapF = b; }
    const HN = S.heapN, HF = S.heapF; let i = S.hs++;
    while (i > 0) { const p = (i - 1) >> 1; if (HF[p] <= f) break; HN[i] = HN[p]; HF[i] = HF[p]; i = p; }
    HN[i] = n; HF[i] = f;
  }
  function heapPop() {
    const HN = S.heapN, HF = S.heapF, top = HN[0], n = HN[--S.hs], f = HF[S.hs]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= S.hs) break; if (c + 1 < S.hs && HF[c + 1] < HF[c]) c++; if (HF[c] >= f) break; HN[i] = HN[c]; HF[i] = HF[c]; i = c; }
    HN[i] = n; HF[i] = f; return top;
  }
  const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

  function cellCost(net, n, c, x, y, l, noise, ox, oy, temp) {
    const t = net.T[n];
    let v = 1 + ctl.comp * (S.other[n] + S.Hist[n]) + (S.P[c] > 0 ? ctl.paint * S.P[c] : 0.65 * S.P[c]) + net.K[n] - REINF * t / (1 + t);
    if (noise) v += temp * NOISE[(((y + oy) & 255) << 8) | ((x + ox + l * 131) & 255)];
    return v < FLOOR ? FLOOR : v;
  }
  const passable = (net, n, c) => S.inside[c] && (net.own[n] === 0 || net.own[n] === net.id);
  const viaOk = (net, c) => { const a = S.vown[c], b = S.vown[S.N + c]; return S.inside[c] && (a === 0 || a === net.id) && (b === 0 || b === net.id); };

  function search(net, A, B, noise, temp, blk) {
    const { N, W, H, g, par, stamp, closed } = S, gen = ++S.gen; S.hs = 0;
    const gx = B.cell % W, gy = (B.cell - gx) / W, viaC = ctl.viaMM / S.h;
    const ox = (Math.random() * 256) | 0, oy = (Math.random() * 256) | 0;
    const heur = c => { const x = c % W, y = (c - x) / W, dx = Math.abs(x - gx), dy = Math.abs(y - gy); return HW * (Math.max(dx, dy) + 0.4142 * Math.min(dx, dy)); };
    for (let l = 0; l < 2; l++) if (A.lm & (1 << l)) { const n = l * N + A.cell; g[n] = 0; stamp[n] = gen; par[n] = -1; heapPush(n, heur(A.cell)); }
    let exp = 0, found = -1;
    while (S.hs) {
      const n = heapPop(); if (closed[n] === gen) continue; closed[n] = gen;
      const l = n >= N ? 1 : 0, c = n - l * N;
      if (c === B.cell && (B.lm & (1 << l))) { found = n; break; }
      if (++exp > 2 * N) break;
      const x = c % W, y = (c - x) / W, gn = g[n];
      for (let k = 0; k < 8; k++) {
        const nx = x + DX[k], ny = y + DY[k]; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const nc = ny * W + nx, nn = l * N + nc;
        if (closed[nn] === gen || !passable(net, nn, nc)) continue;
        if (blk && blk.tB[nn] && S.padIn[nn] !== net.id) continue;
        if (k >= 4 && (!passable(net, l * N + y * W + nx, y * W + nx) || !passable(net, l * N + ny * W + x, ny * W + x))) continue; // no corner cutting past pads
        const ng = gn + (blk ? 1 : cellCost(net, nn, nc, nx, ny, l, noise, ox, oy, temp)) * DL[k];
        if (stamp[nn] !== gen || ng < g[nn]) { stamp[nn] = gen; g[nn] = ng; par[nn] = n; heapPush(nn, ng + heur(nc)); }
      }
      const nn = (1 - l) * N + c;
      if (closed[nn] !== gen && passable(net, nn, c) && viaOk(net, c) && (!blk || !blk.vB[c] || (S.padIn[c] === net.id && S.padIn[N + c] === net.id))) {
        const ng = gn + viaC + (blk ? 1 : cellCost(net, nn, c, x, y, 1 - l, noise, ox, oy, temp));
        if (stamp[nn] !== gen || ng < g[nn]) { stamp[nn] = gen; g[nn] = ng; par[nn] = n; heapPush(nn, ng + heur(c)); }
      }
    }
    if (found < 0) return null;
    const out = []; for (let n = found; n >= 0; n = par[n]) out.push(n);
    out.reverse(); return Int32Array.from(out);
  }

  /** noise-free cost of a path under the current fields; Infinity if blocked or detached from its pads */
  function pathCost(net, nodes, A, B) {
    const { N, W } = S; if (!nodes || !nodes.length) return Infinity;
    const f = nodes[0], e = nodes[nodes.length - 1];
    if (f % N !== A.cell || e % N !== B.cell) return Infinity;
    let s = 0;
    for (let i = 1; i < nodes.length; i++) {
      const n = nodes[i], l = n >= N ? 1 : 0, c = n - l * N, x = c % W, y = (c - x) / W;
      if (!passable(net, n, c)) return Infinity;
      const p = nodes[i - 1], pc = p % N;
      let step;
      if (pc === c) { if (!viaOk(net, c)) return Infinity; step = ctl.viaMM / S.h; } else step = 0;
      const len = pc === c ? 1 : (Math.abs((pc % W) - x) + Math.abs(((pc - pc % W) / W) - y) === 2 ? Math.SQRT2 : 1);
      s += step + cellCost(net, n, c, x, y, l, false, 0, 0, 0) * len;
    }
    return s;
  }

  // ---------- per-net update ----------
  function otherField(net) {
    const { N, W, H, Tsum, diff, tmp, other } = S, T = net.T, r = net.r;
    for (let i = 0; i < 2 * N; i++) { const d = Tsum[i] - T[i]; diff[i] = d > 1e-4 ? d : 0; }
    for (let l = 0; l < 2; l++) {
      const o = l * N;
      for (let y = 0; y < H; y++) { const row = o + y * W; for (let x = 0; x < W; x++) { let m = 0; const a = Math.max(0, x - r), b = Math.min(W - 1, x + r); for (let k = a; k <= b; k++) { const v = diff[row + k]; if (v > m) m = v; } tmp[row + x] = m; } }
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { let m = 0; const a = Math.max(0, y - r), b = Math.min(H - 1, y + r); for (let k = a; k <= b; k++) { const v = tmp[o + k * W + x]; if (v > m) m = v; } other[o + y * W + x] = m; }
    }
  }

  /** slider temperature, plus the birth anneal (hot to slider over 4 s) and local reheating after a hand action */
  function netTemp(net, now) {
    let t = ctl.temp;
    const b = 1 - (now - S.birth) / BIRTH_MS; if (b > 0) t += (Math.max(BIRTH_T, ctl.temp) - ctl.temp) * b;
    const hh = 1 - (now - (net.heatAt || -1e9)) / HEAT_MS; if (hh > 0) t += HEAT_T * hh;
    return t;
  }
  function heatNear(x, y, R, extraNet) {
    const { N, W, h, x0, y0 } = S, now = performance.now();
    for (const net of S.nets) {
      let hit = net === extraNet;
      for (const e of net.edges) { if (hit || !e.best) continue; for (let i = 0; i < e.best.length; i += 2) { const c = e.best[i] % N; if (Math.hypot(x0 + (c % W) * h - x, y0 + ((c - c % W) / W) * h - y) < R) { hit = true; break; } } }
      if (hit) net.heatAt = now;
    }
  }
  function updateNet(net, now) {
    const temp = S.mode === 'cooling' ? 0 : netTemp(net, now);
    const m = temp > 0 ? (S.page.boardName === 'qwiic' ? 3 : 2) : 1;
    otherField(net);
    const dep = S.dep; dep.fill(0); net.tendrils = [];
    for (const e of net.edges) {
      const A = net.ends[e.a], B = net.ends[e.b];
      let cand = null, cc = Infinity;
      for (let s = 0; s < m; s++) {
        const p = search(net, A, B, temp > 0, temp); if (!p) continue;
        if (temp > 0) net.tendrils.push(p);
        for (let i = 0; i < p.length; i++) { const v = dep[p[i]] + 1 / m; dep[p[i]] = v > 1 ? 1 : v; }
        const c = pathCost(net, p, A, B); if (c < cc) { cc = c; cand = p; }
      }
      const bc = pathCost(net, e.best, A, B); e.bestCost = bc;
      if (cand && (!isFinite(bc) || cc < bc * (1 - MARGIN))) { e.best = cand; e.bestCost = cc; e.changedAt = now; e.stable = 0; }
      else e.stable++;
    }
    const T = net.T, K = net.K, Ts = S.Tsum;
    for (let i = 0; i < 2 * S.N; i++) {
      const o = T[i]; let v = (1 - RHO) * o + RHO * dep[i]; if (v < 1e-3) v = 0;
      if (v !== o) { T[i] = v; Ts[i] += v - o; }
      if (K[i]) K[i] = K[i] > 0.05 ? K[i] * K_DECAY : 0;
    }
    net.updates++;
  }

  // ---------- one legality rule, shared by the conflict counter (growth) and the one-at-a-time baseline ----------
  // A path cell of net k is legal against other nets' committed copper when every other-net path cell is at least
  // (its half width, or via radius) + (k's half width, or via radius) + clearance away, centre to centre, on the same
  // layer (via cells: both layers). Cells inside k's own pad copper are exempt (pin escape), and are not copper
  // obstacles for others either (the pad keepout map, identical for both methods, covers pads).
  const tooClose = (d, rA, rB) => d < rA + rB + S.clear - 1e-6;
  const isViaAt = (p, i, c) => (i > 0 && p[i - 1] % S.N === c) || (i + 1 < p.length && p[i + 1] % S.N === c);
  function stampOcc(net, p, occ, occR, list) {
    const N = S.N;
    for (let i = 0; i < p.length; i++) {
      const n = p[i]; if (S.padIn[n] === net.id) continue;
      const r = isViaAt(p, i, n % N) ? net.vd / 2 : net.w / 2;
      if (!occ[n]) { occ[n] = net.id; occR[n] = r; if (list) list.push(n); } else if (occ[n] === net.id) occR[n] = Math.max(occR[n], r);
    }
  }

  // ---------- one-at-a-time baseline: same grid, A*, pad keepouts and legality rule; earlier nets are hard obstacles ----------
  function seqOrder(kind, failedFirst) {
    const W = S.W, cd = (a, b) => Math.hypot(a % W - b % W, (a - a % W) / W - (b - b % W) / W);
    let o = S.nets.map(n => ({ n, L: n.edges.reduce((t, e) => t + cd(n.ends[e.a].cell, n.ends[e.b].cell), 0) })).sort((a, b) => a.L - b.L).map(x => x.n);
    if (kind === 'long') o.reverse();
    if (failedFirst) o = failedFirst.concat(o.filter(n => !failedFirst.includes(n)));
    return o;
  }
  function seqRun(kind, order) {
    return { kind, order, i: 0, occ: new Int32Array(2 * S.N), occR: new Float32Array(2 * S.N), list: [], tB: new Uint8Array(2 * S.N), vB: new Uint8Array(S.N),
      paths: [], len: 0, vias: 0, failed: 0, failedNets: [], done: false };
  }
  function seqStart() { S.seqRuns = [seqRun('shortest first', seqOrder('short'))]; S.seq = S.seqRuns[0]; }
  /** block maps for net k from the committed copper, by the shared rule */
  function seqBlocks(q, net) {
    const { N, W, H, h } = S; q.tB.fill(0); q.vB.fill(0);
    for (const n of q.list) {
      const l = n >= N ? 1 : 0, c = n - l * N, x = c % W, y = (c - x) / W, rO = q.occR[n];
      const R = Math.ceil((rO + Math.max(net.w, net.vd) / 2 + S.clear) / h);
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const d = Math.hypot(dx, dy) * h, cc = yy * W + xx;
        if (tooClose(d, net.w / 2, rO)) q.tB[l * N + cc] = 1;
        if (tooClose(d, net.vd / 2, rO)) q.vB[cc] = 1;
      }
    }
  }
  function seqStep(budget) {
    const t0 = performance.now();
    for (;;) {
      const q = S.seqRuns.find(r => !r.done); if (!q) return;
      while (q.i < q.order.length) {
        if (performance.now() - t0 > budget) return;
        const net = q.order[q.i++]; let ok = true; const mine = [];
        seqBlocks(q, net);
        for (const e of net.edges) {
          const p = search(net, net.ends[e.a], net.ends[e.b], false, 0, q);
          if (!p) { ok = false; continue; }
          mine.push(p); const st = pathStats(p); q.len += st.len; q.vias += st.vias;
        }
        if (!ok) { q.failed++; q.failedNets.push(net); }
        for (const p of mine) stampOcc(net, p, q.occ, q.occR, q.list);
        q.paths.push({ net, paths: mine });
      }
      q.done = true;
      if (q.kind === 'shortest first') {   // variants, reported beside the main baseline
        S.seqRuns.push(seqRun('longest first', seqOrder('long')));
        S.seqRuns.push(seqRun('failed nets first (one rip-up retry)', seqOrder('short', q.failedNets.slice())));
      }
    }
  }

  // ---------- measures ----------
  function pathStats(nodes) {
    const { N, W, h } = S; let len = 0, vias = 0;
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1] % N, b = nodes[i] % N;
      if (a === b) { vias++; continue; }
      const ax = a % W, bx = b % W; len += (ax !== bx && (a - ax) !== (b - bx)) ? h * Math.SQRT2 : h;
    }
    return { len, vias };
  }
  /** conflicts measured on the current best paths: path cells closer than (w1+w2)/2 + clearance to another net's path */
  function measureConflicts() {
    const { N, W, H, h, occ } = S; occ.fill(0); const occR = S.occR || (S.occR = new Float32Array(2 * N)); occR.fill(0);
    const flagged = new Set(), pts = [];
    for (const net of S.nets) for (const e of net.edges) if (e.best) {
      for (const n of e.best) if (S.padIn[n] !== net.id && occ[n] && occ[n] !== net.id) flagged.add(n);   // same cell, two nets
      stampOcc(net, e.best, occ, occR, null);
    }
    const R = Math.ceil((S.wmax + S.clear) / h);
    for (const net of S.nets) for (const e of net.edges) {
      const p = e.best; if (!p) continue;
      for (let i = 0; i < p.length; i++) {
        const n = p[i], l = n >= N ? 1 : 0, c = n - l * N, x = c % W, y = (c - x) / W;
        if (S.padIn[n] === net.id) continue;
        const isVia = isViaAt(p, i, c);
        const myR = isVia ? net.vd / 2 : net.w / 2;
        let hit = flagged.has(n);
        for (let ll = 0; ll < 2 && !hit; ll++) {
          if (ll !== l && !isVia) continue;
          for (let dy = -R; dy <= R && !hit; dy++) for (let dx = -R; dx <= R; dx++) {
            const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            const o = occ[ll * N + yy * W + xx]; if (!o || o === net.id) continue;
            if (tooClose(Math.hypot(dx, dy) * h, myR, occR[ll * N + yy * W + xx])) { hit = true; break; }
          }
        }
        if (hit) { flagged.add(n); pts.push(n); }
      }
    }
    for (const n of flagged) { const v = S.Hist[n] + HIST_INC; S.Hist[n] = v > HIST_MAX ? HIST_MAX : v; }
    S.conflicts = flagged.size; S.conflictNodes = pts;
  }

  function settledCount(now) {
    let k = 0;
    for (const net of S.nets) if (net.edges.every(e => e.best && e.stable >= 3 && now - e.changedAt > 1000)) k++;
    return k;
  }
  function bestHash() { return S.nets.map(n => n.edges.map(e => e.best ? e.best.length + ':' + e.best.reduce((a, v) => (a * 31 + v) | 0, 7) : 'x').join(',')).join('|'); }

  // ---------- freeze: extract simplified centerlines ----------
  function extract() {
    const { N, W, h, x0, y0 } = S, out = [];
    let L = 0, V = 0;
    const xy = n => { const c = n % N, x = c % W; return [x0 + x * h, y0 + (c - x) / W * h]; };
    for (const net of S.nets) {
      const polys = [], vias = [];
      for (const e of net.edges) {
        const p = e.best; if (!p) continue;
        let run = [p[0]];
        const flush = () => { if (run.length > 1) polys.push({ layer: run[0] >= N ? 1 : 0, pts: simplify(run.map(xy), h * 0.55) }); };
        for (let i = 1; i < p.length; i++) {
          if (p[i] % N === p[i - 1] % N) { flush(); vias.push(xy(p[i])); run = [p[i]]; } else run.push(p[i]);
        }
        flush();
      }
      for (const q of polys) for (let i = 1; i < q.pts.length; i++) L += Math.hypot(q.pts[i][0] - q.pts[i - 1][0], q.pts[i][1] - q.pts[i - 1][1]);
      V += vias.length; out.push({ net, polys, vias });
    }
    return { nets: out, len: L, vias: V };
  }
  function simplify(pts, eps) {   // Ramer-Douglas-Peucker
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const st = [[0, pts.length - 1]];
    while (st.length) {
      const [a, b] = st.pop(); let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) { const d = G.distPointSeg(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]); if (d > md) { md = d; mi = i; } }
      if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function setMode(mode) {
    S.mode = mode;
    const btn = document.getElementById('g-freeze');
    if (mode === 'live') { S.frozen = null; btn.textContent = 'Freeze'; }
    else if (mode === 'cooling') { S.coolStart = performance.now(); btn.textContent = 'Cooling…'; }
    else btn.textContent = 'Thaw';
    const st = document.getElementById('g-state');
    if (st) st.textContent = mode === 'live' ? 'growing' : mode === 'cooling' ? 'cooling to T = 0' : `frozen (${S.frozen && S.frozen.why})`;
  }
  function thawIfFrozen() { if (S && S.mode !== 'live') setMode('live'); }

  // ---------- frame ----------
  function frame(page) {
    if (!S) return;
    const t0 = performance.now();
    if (S.dirty && t0 - S.lastBuild > 50) rebuildOwners();
    if (!page.dragging()) seqStep(3);   // baseline runs in its own 3 ms slice, after part drags end
    if (S.mode !== 'frozen' && S.nets.length) {
      let k = 0;
      do { const t1 = performance.now(); updateNet(S.nets[S.rr], t0); S.rr = (S.rr + 1) % S.nets.length; k++; const d = performance.now() - t1; S.netMs = S.netMs ? S.netMs * 0.8 + d * 0.2 : d; }
      while (k < S.nets.length && performance.now() - t0 + S.netMs < BUDGET_MS);   // stop before a net that would overrun the budget
      S.netsPerFrame = S.netsPerFrame ? S.netsPerFrame * 0.9 + k * 0.1 : k;
      measureConflicts();
      for (let i = 0; i < S.Hist.length; i++) if (S.Hist[i]) S.Hist[i] = S.Hist[i] > 0.01 ? S.Hist[i] * HIST_DECAY : 0;
      if (S.mode === 'cooling') {
        const now = performance.now();
        const done = settledCount(now) === S.nets.length && now - S.coolStart > 1200, timeout = now - S.coolStart > 10000;
        if (done || timeout) { S.frozen = extract(); S.frozen.why = done ? 'settled' : 'timeout, still changing'; S.frozen.coolS = (now - S.coolStart) / 1000; S.frozen.conflicts = S.conflicts; S.frozen.settled = settledCount(now); setMode('frozen'); }
      }
    }
    const ms = performance.now() - t0; S.solveMs = S.solveMs ? S.solveMs * 0.9 + ms * 0.1 : ms; S.frameNo++;
    if (S.frameNo % 2 === 0 || S.page.boardName === 'qwiic') renderTrails();
    if (S.paintDirty) renderPaint();
    if (t0 - S.lastTiles > 250) { S.lastTiles = t0; tiles(page, t0); }
  }

  function tiles(page, now) {
    const pill = document.getElementById('g-pill');
    if (pill) {
      const k = settledCount(now), n = S.nets.length;
      pill.textContent = S.mode === 'frozen' ? `frozen · ${S.frozen.conflicts} conflicts` : S.mode === 'cooling' ? 'cooling to T = 0'
        : k === n ? `settled · ${S.conflicts} conflicts` : `growing · ${k}/${n} settled`;
      pill.dataset.s = S.mode === 'frozen' ? 'frozen' : k === n && S.mode === 'live' ? 'settled' : 'growing';
    }
    let len = 0, vias = 0, cs = 0, cn = 0;
    if (S.frozen) { len = S.frozen.len; vias = S.frozen.vias; }
    for (const net of S.nets) for (const e of net.edges) if (e.best) {
      if (!S.frozen) { const s = pathStats(e.best); len += s.len; vias += s.vias; }
      for (const n of e.best) { cs += Math.min(1, net.T[n]); cn++; }
    }
    const q = S.seq;
    page.set('seq', q && q.done ? `${q.len.toFixed(1)} · ${q.vias} · ${q.failed}` : 'routing…');
    const sv = document.getElementById('g-seqvar');
    if (sv && S.seqRuns) sv.textContent = S.seqRuns.slice(1).map(r => `${r.kind}: ${r.done ? r.failed + ' failed nets, ' + r.len.toFixed(1) + ' mm' : '…'}`).join('; ');
    page.set('real', `${S.realLen.toFixed(1)} · ${S.realVias}`);
    const xs = []; for (const net of S.nets) if (net.edges.some(e => e.best && e.best.some(n => S.P[n % S.N] > 0.3))) xs.push(net.name);
    const xe = document.getElementById('g-xpaint');
    if (xe) { xe.textContent = xs.length ? `${xs.length} tube${xs.length > 1 ? 's' : ''} cross repel paint: ${xs.join(', ')}` : 'no tube crosses repel paint'; xe.style.color = xs.length ? 'var(--ax-warning)' : 'var(--ax-muted)'; }
    page.set('len', `${len.toFixed(1)} · ${vias}`); page.set('conf', S.conflicts);
    page.set('settled', `${S.mode === 'frozen' ? S.frozen.settled : settledCount(now)} / ${S.nets.length}`);
    page.set('confid', cn ? 100 * cs / cn : 0); page.set('unr', S.nets.reduce((k, n) => k + n.edges.filter(e => !e.best).length, 0)); page.set('ms', S.solveMs);
    const nf = document.getElementById('g-npf'); if (nf) nf.textContent = `${S.netsPerFrame.toFixed(1)} of ${S.nets.length} nets updated per frame`;
  }

  // ---------- rendering ----------
  function renderTrails() {
    const { N, maxT, arg } = S;
    for (let l = 0; l < 2; l++) {
      maxT.fill(0); arg.fill(-1);
      S.nets.forEach((net, k) => { const T = net.T, o = l * N; for (let c = 0; c < N; c++) { const v = T[o + c]; if (v > maxT[c]) { maxT[c] = v; arg[c] = k; } } });
      const img = l ? S.imgB : S.imgF, d = img.data;
      for (let c = 0; c < N; c++) {
        const k = arg[c], q = c * 4;
        if (k < 0) { d[q + 3] = 0; continue; }
        const rgb = S.nets[k].rgb, t = Math.min(1, maxT[c] * 1.4);
        if (l) { d[q] = (rgb[0] + 255) >> 1; d[q + 1] = (rgb[1] + 255) >> 1; d[q + 2] = (rgb[2] + 255) >> 1; d[q + 3] = 150 * t; }
        else { d[q] = rgb[0]; d[q + 1] = rgb[1]; d[q + 2] = rgb[2]; d[q + 3] = 215 * Math.sqrt(t); }
      }
      (l ? S.offB : S.offF).getContext('2d').putImageData(img, 0, 0);
    }
  }
  function renderPaint() {
    const d = S.imgP.data;
    for (let c = 0; c < S.N; c++) {
      const v = S.P[c], q = c * 4;
      if (v > 0) { d[q] = 255; d[q + 1] = 90; d[q + 2] = 74; d[q + 3] = 40 + v * 110; }
      else if (v < 0) { d[q] = 79; d[q + 1] = 191; d[q + 2] = 90; d[q + 3] = 30 - v * 100; }
      else d[q + 3] = 0;
    }
    S.offP.getContext('2d').putImageData(S.imgP, 0, 0); S.paintDirty = false;
  }

  function drawPaths(ctx, view, layer) {
    const { N, W, h, x0, y0 } = S;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (layer) ctx.setLineDash([view.px(5), view.px(4)]);
    for (const net of S.nets) for (const e of net.edges) {
      const p = e.best; if (!p) continue;
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1], b = p[i]; if ((a >= N) !== (layer === 1) || (b >= N) !== (layer === 1)) continue;
        const ca = a % N, cb = b % N, t = Math.min(1, (net.T[a] + net.T[b]) / 2);
        ctx.globalAlpha = layer ? 0.2 + 0.6 * t : 0.25 + 0.75 * t;
        ctx.strokeStyle = layer ? `rgb(${(net.rgb[0] + 255) >> 1},${(net.rgb[1] + 255) >> 1},${(net.rgb[2] + 255) >> 1})` : net.col;
        ctx.lineWidth = net.w * (0.7 + 0.8 * t);   // 1.5 x track width at full confidence
        ctx.beginPath(); ctx.moveTo(x0 + (ca % W) * h, y0 + ((ca - ca % W) / W) * h); ctx.lineTo(x0 + (cb % W) * h, y0 + ((cb - cb % W) / W) * h); ctx.stroke();
      }
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  function drawTendrils(ctx, view) {
    const { N, W, h, x0, y0 } = S;
    ctx.lineWidth = view.px(1); ctx.lineJoin = 'round';
    for (const net of S.nets) {
      if (!net.tendrils || !net.tendrils.length) continue;
      const settled = net.edges.every(e => e.stable >= 3);
      ctx.strokeStyle = net.col; ctx.globalAlpha = settled ? 0.16 : 0.5;
      ctx.beginPath();
      for (const p of net.tendrils) for (let i = 0; i < p.length; i++) { const c = p[i] % N, X = x0 + (c % W) * h, Y = y0 + ((c - c % W) / W) * h; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function drawSeq(ctx, view) {
    const q = S.seq; if (!q) return; const { N, W, h, x0, y0 } = S;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (const r of q.paths) for (const p of r.paths) {
      for (const pass of [0, 1]) {
        ctx.strokeStyle = pass ? r.net.col : 'rgba(255,255,255,0.85)'; ctx.lineWidth = view.px(pass ? 1.5 : 3.5);
        ctx.setLineDash(pass ? [] : [view.px(2), view.px(3)]);
        ctx.beginPath();
        for (let i = 0; i < p.length; i++) { const c = p[i] % N, X = x0 + (c % W) * h, Y = y0 + ((c - c % W) / W) * h; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }
  function drawVias(ctx, view) {
    const { N, W, h, x0, y0 } = S;
    for (const net of S.nets) for (const e of net.edges) {
      const p = e.best; if (!p) continue;
      for (let i = 1; i < p.length; i++) if (p[i] % N === p[i - 1] % N) {
        const c = p[i] % N, x = x0 + (c % W) * h, y = y0 + ((c - c % W) / W) * h;
        ctx.fillStyle = net.col; ctx.beginPath(); ctx.arc(x, y, net.vd / 2, 0, 7); ctx.fill();
        ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(x, y, net.vd / 4, 0, 7); ctx.fill();
      }
    }
  }
  function drawFrozen(ctx, view, layer) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const fn of S.frozen.nets) {
      for (const q of fn.polys) {
        if (q.layer !== layer) continue;
        ctx.strokeStyle = layer ? `rgb(${(fn.net.rgb[0] + 255) >> 1},${(fn.net.rgb[1] + 255) >> 1},${(fn.net.rgb[2] + 255) >> 1})` : fn.net.col;
        ctx.globalAlpha = layer ? 0.75 : 1; ctx.lineWidth = fn.net.w;
        if (layer) ctx.setLineDash([view.px(5), view.px(4)]);
        ctx.beginPath(); ctx.moveTo(q.pts[0][0], q.pts[0][1]); for (let i = 1; i < q.pts.length; i++) ctx.lineTo(q.pts[i][0], q.pts[i][1]); ctx.stroke();
        ctx.setLineDash([]);
      }
      if (layer === 0) for (const v of fn.vias) {
        ctx.globalAlpha = 1; ctx.fillStyle = fn.net.col; ctx.beginPath(); ctx.arc(v[0], v[1], fn.net.vd / 2, 0, 7); ctx.fill();
        ctx.fillStyle = '#0d0e0f'; ctx.beginPath(); ctx.arc(v[0], v[1], fn.net.vd / 4, 0, 7); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  function draw(page, ctx, view) {
    const b = page.board; view.board(ctx);
    LAB.draw.outline(ctx, view, b);
    if (!S) return;
    if (ctl.ghost) {   // original part positions: nets touching a moved part are faded, since their copper no longer meets the pads
      const moved = page.state.movedNets || new Set();
      ctx.lineCap = 'round';
      for (const t of b.tracks) { ctx.globalAlpha = moved.has(t.net) ? 0.07 : 0.3; ctx.strokeStyle = LAB.netColor(b, t.net); ctx.lineWidth = t.w; ctx.beginPath(); ctx.moveTo(t.x1, t.y1); ctx.lineTo(t.x2, t.y2); ctx.stroke(); }
      for (const v of b.vias) { ctx.globalAlpha = moved.has(v.net) ? 0.07 : 0.35; ctx.fillStyle = LAB.netColor(b, v.net); ctx.beginPath(); ctx.arc(v.x, v.y, v.d / 2, 0, 7); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    const gx = S.x0 - S.h / 2, gy = S.y0 - S.h / 2, gw = S.W * S.h, gh = S.H * S.h;
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = S.mode === 'frozen' ? 0.6 : 0.85; ctx.drawImage(S.offP, gx, gy, gw, gh); ctx.globalAlpha = 1;
    const dim = S.mode === 'frozen' ? 0 : 1;
    ctx.globalAlpha = dim; ctx.drawImage(S.offB, gx, gy, gw, gh); ctx.globalAlpha = 1;
    if (S.mode === 'frozen') drawFrozen(ctx, view, 1); else drawPaths(ctx, view, 1);
    LAB.draw.pads(ctx, view, b, { color: p => { const n = b.nets[p.net]; return p.net && n && n.intent && n.intent.kind === 'ground' ? '#5d636a' : LAB.netColor(b, p.net); } });
    ctx.globalAlpha = dim; ctx.drawImage(S.offF, gx, gy, gw, gh); ctx.globalAlpha = 1;
    if (S.mode !== 'frozen') drawTendrils(ctx, view);
    if (S.mode === 'frozen') drawFrozen(ctx, view, 0); else { drawPaths(ctx, view, 0); drawVias(ctx, view); }
    const intro = S.touched ? 0 : 1 - (performance.now() - S.birth - 3500) / 1500;   // first 5 s: show the baseline, fading out
    if (ctl.seqGhost) drawSeq(ctx, view);
    else if (intro > 0 && S.seq && S.seq.done) { ctx.globalAlpha = Math.min(1, intro) * 0.9; drawSeq(ctx, view); ctx.globalAlpha = 1; }
    const lg = document.getElementById('g-leg-seq'); if (lg) lg.classList.toggle('hot', ctl.seqGhost || intro > 0);
    // conflicts
    const { N, W, h, x0, y0 } = S;
    ctx.strokeStyle = LAB.css('critical') || '#ff5a4a'; ctx.lineWidth = view.px(1.5);
    for (const n of S.conflictNodes) { const c = n % N; ctx.beginPath(); ctx.arc(x0 + (c % W) * h, y0 + ((c - c % W) / W) * h, view.px(4), 0, 7); ctx.stroke(); }
    LAB.draw.footprints(ctx, view, b, { selected: page.state.sel, hover: page.state.hover });
    // brush ring
    if (page.mouse && page.state.mode !== 'fp' && page.state.hover < 0) {
      ctx.strokeStyle = ctl.brush === 'repel' ? 'rgba(255,90,74,0.7)' : ctl.brush === 'attract' ? 'rgba(79,191,90,0.7)' : 'rgba(228,225,216,0.5)';
      ctx.lineWidth = view.px(1); ctx.setLineDash([view.px(3), view.px(3)]);
      ctx.beginPath(); ctx.arc(page.mouse.x, page.mouse.y, ctl.brushR, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // ---------- hands ----------
  function paintAt(x, y) {
    const { W, H, h, x0, y0, P } = S, R = ctl.brushR;
    const i0 = Math.max(0, Math.floor((x - R - x0) / h)), i1 = Math.min(W - 1, Math.ceil((x + R - x0) / h));
    const j0 = Math.max(0, Math.floor((y - R - y0) / h)), j1 = Math.min(H - 1, Math.ceil((y + R - y0) / h));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(x0 + i * h - x, y0 + j * h - y); if (d > R) continue;
      const c = j * W + i, f = 1 - 0.5 * d / R;
      if (ctl.brush === 'repel') P[c] = Math.min(1, Math.max(0, P[c]) + 0.4 * f);
      else if (ctl.brush === 'attract') P[c] = Math.max(-1, Math.min(0, P[c]) - 0.4 * f);
      else P[c] = 0;
    }
    S.paintDirty = true;
  }
  function paintStroke(a, b) {
    const L = Math.hypot(b.x - a.x, b.y - a.y), k = Math.max(1, Math.ceil(L / (S.h * 1.5)));
    for (let i = 1; i <= k; i++) paintAt(a.x + (b.x - a.x) * i / k, a.y + (b.y - a.y) * i / k);
  }
  /** nearest best-path tube within tol mm of (x,y) */
  function hitTube(x, y, tol) {
    const { N, W, h, x0, y0 } = S; let best = null, bd = tol;
    for (const net of S.nets) for (const e of net.edges) if (e.best) for (const n of e.best) {
      const c = n % N, d = Math.hypot(x0 + (c % W) * h - x, y0 + ((c - c % W) / W) * h - y);
      if (d < bd) { bd = d; best = { net, e }; }
    }
    return best;
  }
  function prune(hit) {
    const { net, e } = hit, p = e.best, n = p.length, A = net.ends[e.a], B = net.ends[e.b];
    const { N, W, h } = S, xy = c => [c % W, (c - c % W) / W];
    const [ax, ay] = xy(A.cell), [bx, by] = xy(B.cell), keep = 0.6 / h;
    for (let i = 0; i < n; i++) {
      const c = p[i] % N, [x, y] = xy(c);
      if (Math.hypot(x - ax, y - ay) < keep || Math.hypot(x - bx, y - by) < keep) continue;   // pads stay reachable
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= S.H) continue;
        const cc = yy * W + xx;
        for (let l = 0; l < 2; l++) { const q = l * N + cc; net.K[q] = Math.max(net.K[q], K_POISON); S.Tsum[q] -= net.T[q] * 0.85; net.T[q] *= 0.15; }
      }
    }
    e.bestCost = Infinity; e.best = null; e.changedAt = performance.now(); e.stable = 0;
    S.lastPrune = { net: net.name, t: performance.now() };
  }

  // ---------- page ----------
  const controls = `
    <div class="g-row" role="group" aria-label="Brush">
      <button class="ax-btn g-brush on" data-b="repel">Repel</button><button class="ax-btn g-brush" data-b="attract">Attract</button><button class="ax-btn g-brush" data-b="erase">Erase paint</button>
    </div>
    <label>Temperature (noise) <span id="v-temp"></span></label><input type="range" id="c-temp" min="0" max="2.5" step="0.05">
    <label>Competition <span id="v-comp"></span></label><input type="range" id="c-comp" min="0" max="6" step="0.1">
    <label>Via cost <span id="v-via"></span></label><input type="range" id="c-via" min="0.2" max="8" step="0.1">
    <label>Paint strength <span id="v-paint"></span></label><input type="range" id="c-paint" min="0.5" max="12" step="0.5">
    <label>Brush radius <span id="v-br"></span></label><input type="range" id="c-br" min="0.3" max="2.5" step="0.1">
    <div class="g-row"><button class="ax-btn primary" id="g-freeze">Freeze</button><button class="ax-btn" id="g-clearpaint">Clear paint</button></div>
    <label class="g-chk"><span><input type="checkbox" id="c-ghost"> Ghost: board's own tracks (original part positions)</span></label>
    <label class="g-chk"><span><input type="checkbox" id="c-seq"> Ghost: one-at-a-time result</span></label>
    <div class="g-note">State: <span id="g-state">growing</span><br><span id="g-npf"></span><br><span id="g-seqvar"></span><br><span id="g-board-note" style="color:var(--ax-warning)"></span></div>`;

  const page = LAB.page({
    num: '19', title: 'Growth routing', stream: 'D generative', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
    idea: 'Every net is a slime mold. All nets grow noisy tendrils between their pads at once; tendrils that agree thicken into a tube, the rest fade, and nets push each other\'s tubes away. You do not draw traces: you garden, then freeze.',
    assumption: '<b>Watching all nets compete for space at once, and steering with paint, gets you to a topology you accept faster than routing net by net.</b> Yes if the frozen result has no conflicts and you would keep which side of what each net passes; no if you end up fighting the growth.',
    tryThis: ['Drag a stroke of <b>repel</b> paint across the tubes between J1 and U1: they bend away within a few frames.',
      '<b>Click</b> a tube you dislike: it is poisoned for that net, which grows a different way round.',
      'Drag a part (U1), then press <b>Freeze</b>: temperature goes to 0, the tubes go still and become tracks. Compare with the ghost of the real routing.'],
    faked: [
      'Not biological Physarum and not a flow solve: tubes are reinforced A* shortest paths with noise (Tero et al. 2007 reinforcement and decay in spirit only; PathFinder history cost for standoffs).',
      'Grid: 2 layers (F.Cu, B.Cu), 0.2 mm cells on qwiic, 0.3 mm on esp32s3 and motor, 8-connected, via edge cost = <i>via cost</i> mm of track. Inner layers unused. Paths simplified (Ramer-Douglas-Peucker, 0.55 cell) on Freeze; width = the net class track width, not grown from current.',
      'Cell cost = 1 + competition·(max of other nets\' trail within that net\'s width + clearance, plus shared history) + paint strength·paint level + prune poison − 0.6·T/(1+T) + temperature·noise, floored at 0.3. Noise: a smooth random field (≈1.5 mm blobs) at a fresh random offset per search.',
      'Trail T per net: each update decays by 8 % and adds 8 % of the fraction of that net\'s 3 tendrils (2 on the bigger boards) on each cell. Tube width and opacity = T on the best path. <b>Mean confidence %</b> = mean T over best-path cells.',
      'Best path per pad pair = cheapest tendril under the noise-free cost, kept unless a new one is 6 % cheaper (hysteresis). Multi-pad nets: minimum spanning tree over pads, every edge grown each update. <b>Nets settled</b>: best path unchanged for 1 s and 3 updates.',
      'Foreign pads block cells within clearance + 0.05 mm of their copper, measured from the track centerline, for 0.25-0.3 mm tracks (soft on fine pitch by up to 0.075 mm); wider (power class) nets are blocked to clearance + half their width. Track-to-track clearance is enforced only softly, through the competition cost, until Freeze. <b>Conflicts</b> = best-path cells outside the net\'s own pads that lie closer than (w1+w2)/2 + clearance (via: diameter/2) to another net\'s best path, measured, not assumed.',
      '<b>Tube length</b> = sum of best-path grid steps, mm (0.2 or 0.28 mm per step), over the pad pairs that have a path; <b>No path found</b> counts the minimum-spanning-tree pad pairs with none (usually fine-pitch pads boxed in on the 0.3 mm grid), so length is not like-for-like with the real board while it is above 0. <b>Real board</b> length and vias: the KiCad file\'s own tracks (all copper layers, including inner) and vias on the same nets.',
      '<b>One at a time</b> (the comparator): same grid, same pad keepouts, same clearance rule, shortest airwire first, no rip-up. Each net is routed once by A* on plain length + via cost (no noise, trail or paint) and then becomes a hard obstacle. The clearance rule is the one the Conflicts counter judges growth by: a path cell must be at least half width (or via radius) of each net + clearance from the other net\'s path cells, centre to centre; cells inside a net\'s own pad copper are exempt for both methods. Failed nets = nets with at least one pad pair left without a path. The notes under Controls give two variants: longest first, and the failed nets rerouted first (one rip-up retry). Recomputed at load and after a part drag, in its own 3 ms slice per frame.',
      'Temperature: the page starts hot (3.0) and anneals to the slider over 4 s; a paint stroke, prune or part drag adds +1.5 to nets within 3-4 mm, fading over 1.5 s. Tendrils = the noisy searches of each net\'s last update, drawn 1 px. Paint: repel adds strength × level (0-1) per cell, so a net with no other way still crosses it (listed in the legend); attract subtracts up to 0.65.',
      'esp32s3: the 0.3 mm grid cannot resolve U1\'s 0.4 mm-pitch fanout; conflicts and no-path pad pairs there are a limit of this demo\'s grid.',
      'GND is left to the inner planes, as on the real board, and not grown; no-connect nets are skipped. No length matching, impedance or return-path awareness.',
      'Solve ms = solver time per frame (EMA). When the next net\'s update would push a frame past 12 ms of solving, the remaining nets wait for the next frame, so on esp32s3 and motor each net updates every few frames.'],
    tiles: [
      { id: 'len', label: 'Growth: mm · vias' },
      { id: 'conf', label: 'Conflicts', unit: 'cells', digits: 0 },
      { id: 'settled', label: 'Nets settled' },
      { id: 'unr', label: 'No path', unit: 'pairs', digits: 0 },
      { id: 'confid', label: 'Confidence', unit: '%', digits: 0 },
      { id: 'seq', label: '1 at a time: mm · vias · failed' },
      { id: 'real', label: 'Real board: mm · vias' },
      { id: 'ms', label: 'Solve', unit: 'ms/frame', digits: 1 },
    ],
    controls,
    hint: 'drag empty board: paint · click a tube: prune · drag a part: move · right-drag: pan · wheel: zoom',
    onBoard(page) {
      page.state.sel = -1; page.state.hover = -1; page.state.mode = null; page.state.movedNets = new Set();
      ctl.ghost = false; ctl.seqGhost = false;
      for (const id of ['c-ghost', 'c-seq']) { const el = document.getElementById(id); if (el) el.checked = false; }
      page.board.tracks = page.board.tracks.slice(); build(page);
      setMode('live'); S.birth = performance.now();
      const bn = document.getElementById('g-board-note');
      if (bn) bn.textContent = page.boardName === 'esp32s3' ? '0.3 mm grid cannot resolve U1\'s 0.4 mm-pitch fanout; conflicts there are a limit of this demo\'s grid.' : '';
    },
    frame,
    draw,
    drag: {
      down(page, pt) {
        if (!S) return false;
        const st = page.state; st.down = pt; st.last = pt; st.moved = false;
        st.tube = hitTube(pt.x, pt.y, Math.max(0.25, page.view.px(6)));
        st.fp = LAB.hit.footprint(page.board, pt.x, pt.y);
        st.mode = 'pending';
        return true;
      },
      move(page, pt) {
        const st = page.state;
        if (st.mode === 'pending') {
          if (Math.hypot(pt.px - st.down.px, pt.py - st.down.py) < 5) return;
          thawIfFrozen();
          if (st.fp >= 0) { st.mode = 'fp'; st.sel = st.fp; for (const pi of page.board.footprints[st.fp].pads) st.movedNets.add(page.board.pads[pi].net); } else { st.mode = 'paint'; paintStroke(st.down, st.down); }
        }
        if (st.mode === 'fp') {
          LAB.moveFootprint(page.board, st.sel, pt.x - st.last.x, pt.y - st.last.y); S.dirty = true; heatNear(pt.x, pt.y, 4);
          const now = performance.now(); for (const net of S.nets) if (net.pads.some(pi => page.board.pads[pi].fp === st.sel || page.board.pads[pi].ref === page.board.footprints[st.sel].ref)) net.heatAt = now;
        }
        else if (st.mode === 'paint') { paintStroke(st.last, pt); heatNear(pt.x, pt.y, 3); }
        st.last = pt;
      },
      up(page) {
        const st = page.state;
        if (st.mode === 'pending' && st.tube) { thawIfFrozen(); heatNear(st.down.x, st.down.y, 3, st.tube.net); prune(st.tube); }
        else if (st.mode === 'pending' && st.fp >= 0) st.sel = st.sel === st.fp ? -1 : st.fp;
        if (st.mode === 'fp') S.dirty = true;
        st.mode = null;
      },
    },
    hover(page, pt) {
      if (!S) return;
      page.state.hover = LAB.hit.footprint(page.board, pt.x, pt.y);
      const t = hitTube(pt.x, pt.y, Math.max(0.25, page.view.px(6)));
      if (t) {
        let s = 0; for (const n of t.e.best) s += Math.min(1, t.net.T[n]);
        const st = pathStats(t.e.best);
        page.tip(`<b>${t.net.name}</b> tube · confidence ${(100 * s / t.e.best.length).toFixed(0)} % · ${st.len.toFixed(1)} mm, ${st.vias} via${st.vias === 1 ? '' : 's'}<br>click to prune`, pt.px, pt.py);
      } else if (page.state.hover >= 0) page.tip(`${page.board.footprints[page.state.hover].ref} · drag to move`, pt.px, pt.py);
      else page.tip(null);
    },
  });

  // ---------- DOM wiring ----------
  const $ = id => document.getElementById(id);
  const style = document.createElement('style');
  style.textContent = `
    .lab-side .lab-controls .g-row { display: flex; gap: 6px; flex-wrap: wrap; }
    .lab-side .lab-controls .g-row .ax-btn { flex: 1; }
    .g-brush.on { border-color: var(--ax-accent); color: var(--ax-accent); }
    .g-note { font-family: var(--ax-font-mono); font-size: 11px; color: var(--ax-muted); line-height: 1.5; }
    .g-chk input { vertical-align: middle; }
    .g-legend { position: absolute; left: 8px; top: 8px; max-width: 200px; font-size: 10px !important; line-height: 1.45 !important; background: rgba(20,21,22,0.86); border: 1px solid var(--ax-border);
      padding: 6px 8px; font-family: var(--ax-font-mono); color: var(--ax-ink); pointer-events: none; }
    .ax .g-legend svg { display: inline-block; width: 28px; height: 10px; vertical-align: middle; margin-right: 6px; }
    .g-legend .m { color: var(--ax-muted); }
    .g-legend .hot { color: var(--ax-accent); }
    .g-pill { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); padding: 4px 12px; border-radius: 12px; pointer-events: none;
      font-family: var(--ax-font-mono); font-size: 11px; background: rgba(20,21,22,0.86); border: 1px solid var(--ax-border); color: var(--ax-muted); }
    .g-pill[data-s=settled] { color: var(--ax-good); border-color: var(--ax-good); }
    .g-pill[data-s=frozen] { color: var(--ax-ink); border-color: var(--ax-border-strong); }`;
  document.head.appendChild(style);
  const leg = document.createElement('div'); leg.className = 'g-legend';
  leg.innerHTML = `
    <div><svg width="28" height="8"><line x1="1" y1="4" x2="27" y2="4" stroke="#d8dbe0" stroke-width="4" stroke-linecap="round"/></svg>F.Cu tube</div>
    <div><svg width="28" height="8"><line x1="1" y1="4" x2="27" y2="4" stroke="#d8dbe0" stroke-opacity="0.6" stroke-width="3" stroke-dasharray="5 4"/></svg>B.Cu tube (dashed)</div>
    <div><svg width="28" height="10"><circle cx="14" cy="5" r="4" fill="#d8dbe0"/><circle cx="14" cy="5" r="2" fill="#0d0e0f"/></svg>via (layer change)</div>
    <div><svg width="28" height="10"><circle cx="14" cy="5" r="4" fill="none" stroke="#ff5a4a" stroke-width="1.5"/></svg>conflict cell</div>
    <div><svg width="28" height="10"><rect x="2" y="1" width="24" height="8" fill="rgba(255,90,74,0.45)"/></svg>repel paint</div>
    <div><svg width="28" height="10"><rect x="2" y="1" width="24" height="8" fill="rgba(79,191,90,0.45)"/></svg>attract</div>
    <div><svg width="28" height="8"><line x1="1" y1="4" x2="27" y2="4" stroke="#d8dbe0" stroke-width="1"/></svg>tendril (live search)</div>
    <div id="g-leg-seq"><svg width="28" height="8"><line x1="1" y1="4" x2="27" y2="4" stroke="#fff" stroke-width="3" stroke-dasharray="2 3"/></svg>one-at-a-time ghost</div>
    <div id="g-xpaint" class="m"></div>
    <div class="m">opacity = confidence (trail level); glow = recent tendrils</div>`;
  $('lab-stage').appendChild(leg);
  const pill = document.createElement('div'); pill.id = 'g-pill'; pill.className = 'g-pill'; $('lab-stage').appendChild(pill);
  $('lab-canvas').addEventListener('pointerdown', () => { if (S) S.touched = true; });

  const bindRange = (id, vid, key, fmt) => {
    const el = $(id); el.value = ctl[key]; const show = () => { $(vid).textContent = fmt(ctl[key]); };
    el.addEventListener('input', () => { ctl[key] = +el.value; show(); if (key !== 'brushR') thawIfFrozen(); }); show();
  };
  bindRange('c-temp', 'v-temp', 'temp', v => v.toFixed(2) + ' × base cost');
  bindRange('c-comp', 'v-comp', 'comp', v => v.toFixed(1) + ' × trail');
  bindRange('c-via', 'v-via', 'viaMM', v => v.toFixed(1) + ' mm');
  bindRange('c-paint', 'v-paint', 'paint', v => v.toFixed(1) + ' / cell');
  bindRange('c-br', 'v-br', 'brushR', v => v.toFixed(1) + ' mm');
  document.querySelectorAll('.g-brush').forEach(bt => bt.addEventListener('click', () => {
    ctl.brush = bt.dataset.b; document.querySelectorAll('.g-brush').forEach(x => x.classList.toggle('on', x === bt));
  }));
  $('g-freeze').addEventListener('click', () => { if (!S) return; setMode(S.mode === 'live' ? 'cooling' : 'live'); });
  $('g-clearpaint').addEventListener('click', () => { if (!S) return; S.P.fill(0); S.paintDirty = true; thawIfFrozen(); });
  $('c-ghost').addEventListener('change', e => { ctl.ghost = e.target.checked; });
  $('tile-seq').closest('.ax-tile').title = 'One-at-a-time baseline: same grid, same pad keepouts, same clearance rule as the Conflicts counter, shortest airwire first, no rip-up. Failed = nets with a pad pair left unconnected.';
  $('c-seq').addEventListener('change', e => { ctl.seqGhost = e.target.checked; });

  // scripted-check hooks
  window.G19 = {
    state: () => S, hash: bestHash, ctl, _dbg: { seqBlocks, search, padLmask },
    freeze() { setMode('cooling'); }, thaw() { setMode('live'); },
    summary() {
      let len = 0, vias = 0; for (const n of S.nets) for (const e of n.edges) if (e.best) { const s = pathStats(e.best); len += s.len; vias += s.vias; }
      return { board: S.page.boardName, mode: S.mode, conflicts: S.conflicts, len: +len.toFixed(1), vias, frozen: S.frozen && { len: +S.frozen.len.toFixed(1), vias: S.frozen.vias, why: S.frozen.why, coolS: +S.frozen.coolS.toFixed(1), conflicts: S.frozen.conflicts },
        unroutedEdges: S.nets.reduce((k, n) => k + n.edges.filter(e => !e.best).length, 0), edges: S.nets.reduce((k, n) => k + n.edges.length, 0), realLen: +S.realLen.toFixed(1), realVias: S.realVias, solveMs: +S.solveMs.toFixed(2), netsPerFrame: +S.netsPerFrame.toFixed(1), nets: S.nets.length, settled: settledCount(performance.now()) };
    },
    /** wait n frames at the current settings and report whether the best paths changed */
    still(n) { return new Promise(res => { const h0 = bestHash(); let k = 0; const f = () => { if (++k >= n) res({ unchanged: bestHash() === h0, frames: n }); else requestAnimationFrame(f); }; requestAnimationFrame(f); }); },
    /** prune the tube nearest (x, y) mm, as a click does; returns the net name */
    pruneAt(x, y) { const t = hitTube(x, y, 1); if (!t) return null; const xy = t.e.best[t.e.best.length >> 1] % S.N; t.net._probe = xy; prune(t); return t.net.name; },
    tubePoint(name) { const n = S.nets.find(q => q.name === name); const p = n.edges[0].best, c = p[p.length >> 1] % S.N; return [S.x0 + (c % S.W) * S.h, S.y0 + ((c - c % S.W) / S.W) * S.h]; },
    /** fraction of best-path cells that sit in repel paint */
    inPaint() { let a = 0, b = 0; for (const n of S.nets) for (const e of n.edges) if (e.best) for (const q of e.best) { b++; if (S.P[q % S.N] > 0.5) a++; } return { inPaint: a, cells: b, paintCells: S.P.reduce((s, v) => s + (v > 0.5), 0) }; },
  };
})();
