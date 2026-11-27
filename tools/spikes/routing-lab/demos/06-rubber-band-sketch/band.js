/* 06 rubber-band-sketch: band solver. Plain functions on a global RB so they run in the page and under node.
   Units mm, KiCad frame (y down). A band is a particle chain pinned to two pad centres on one copper layer. */
(function (root) {
  'use strict';
  const RB = root.RB = {};
  RB.S = 0.15;              // particle spacing, mm
  RB.MAX_STEP = 0.06;       // tension motion clamp per iteration, mm (tunnelling guard)
  RB.GHOST_MM = 1.0;        // pluck: particles within this arc length of the grab ignore pads
  RB.SLEEP = 1e-4;          // band sleeps when max displacement per frame is below this, mm

  // ---------- geometry ----------
  function pip(x, y, poly) {
    let ins = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins;
    }
    return ins;
  }
  RB.pip = pip;
  /** signed distance from (x,y) to a closed polygon boundary, negative inside; writes outward normal and nearest point into o */
  function sdPoly(poly, x, y, o) {
    let bd = Infinity, qx = 0, qy = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const ax = poly[j][0], ay = poly[j][1], dx = poly[i][0] - ax, dy = poly[i][1] - ay, l2 = dx * dx + dy * dy;
      let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = ax + t * dx, cy = ay + t * dy, d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d < bd) { bd = d; qx = cx; qy = cy; }
    }
    const d = Math.sqrt(bd), inside = pip(x, y, poly);
    let nx = x - qx, ny = y - qy;
    if (d > 1e-12) { nx /= d; ny /= d; if (inside) { nx = -nx; ny = -ny; } }
    else { nx = 0; ny = 0; }
    o.d = inside ? -d : d; o.nx = nx; o.ny = ny; o.qx = qx; o.qy = qy;
    return o;
  }
  RB.sdPoly = sdPoly;
  /** signed distance to pad copper (negative inside), outward normal in o */
  function sdPad(pad, x, y, o) {
    if (pad.shape === 'circle' || !pad.poly || pad.poly.length < 3) {
      const r = Math.max(pad.w, pad.h) / 2, dx = x - pad.x, dy = y - pad.y, l = Math.hypot(dx, dy);
      o.d = l - r; if (l > 1e-12) { o.nx = dx / l; o.ny = dy / l; } else { o.nx = 1; o.ny = 0; }
      o.qx = pad.x + o.nx * r; o.qy = pad.y + o.ny * r; return o;
    }
    sdPoly(pad.poly, x, y, o);
    if (o.nx === 0 && o.ny === 0) { const dx = x - pad.x, dy = y - pad.y, l = Math.hypot(dx, dy) || 1; o.nx = dx / l; o.ny = dy / l; }
    return o;
  }
  RB.sdPad = sdPad;
  function segsCross(ax, ay, bx, by, cx, cy, dx, dy) {
    const o1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), o2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    const o3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), o4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
    return ((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0));
  }
  RB.segsCross = segsCross;

  // ---------- spatial hash ----------
  function Hash(cell) { this.cell = cell; this.m = new Map(); }
  Hash.prototype.key = (i, j) => i * 100003 + j;
  Hash.prototype.add = function (id, x0, y0, x1, y1) {
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++) for (let j = Math.floor(y0 / c); j <= Math.floor(y1 / c); j++) {
      const k = this.key(i, j); let a = this.m.get(k); if (!a) this.m.set(k, a = []); a.push(id);
    }
  };
  Hash.prototype.cellOf = function (x, y) { return this.m.get(this.key(Math.floor(x / this.cell), Math.floor(y / this.cell))); };

  // ---------- world: obstacles of one layer ----------
  /** pads that are copper on `layer` (or drilled) become obstacles; reach = max centre-to-vertex radius */
  RB.world = function (board, layer) {
    const W = { board, layer: layer || 'F.Cu', pads: [], reach: [], outline: board.outline, outEdges: null };
    board.pads.forEach((p, i) => {
      if (!(p.layers.includes(W.layer) || p.drill > 0)) return;
      let R = Math.max(p.w, p.h) / 2;
      for (const q of p.poly || []) R = Math.max(R, Math.hypot(q[0] - p.x, q[1] - p.y));
      W.pads.push(i); W.reach[i] = R;
    });
    W.outHash = new Hash(1.0);
    const o = board.outline;
    for (let i = 0, j = o.length - 1; i < o.length; j = i++)
      W.outHash.add(j, Math.min(o[j][0], o[i][0]) - 1, Math.min(o[j][1], o[i][1]) - 1, Math.max(o[j][0], o[i][0]) + 1, Math.max(o[j][1], o[i][1]) + 1);
    RB.rehash(W);
    return W;
  };
  /** rebuild the pad hash (call after any footprint moves). Cell entries cover reach + 1 mm */
  /** both copper layers: W.F and W.B are single-layer worlds; solver functions pick W[band.layer] */
  RB.worlds = function (board) { return { board, F: RB.world(board, 'F.Cu'), B: RB.world(board, 'B.Cu'), rev: board.rev, outline: board.outline }; };
  const WL = (W, B) => W.F ? W[B.layer || 'F'] : W;
  /** band width: a band may carry its own width (seeded from shipped copper); else the slider width P.w */
  const bw = (B, P) => B.w || P.w;
  RB.bw = bw;
  const sameLayer = (A, B) => (A.layer || 'F') === (B.layer || 'F');
  RB.WL = WL;
  RB.rehash = function (W) {
    if (W.F) { RB.rehash(W.F); RB.rehash(W.B); W.rev = W.board.rev; return; }
    const b = W.board; W.padHash = new Hash(1.0);
    for (const i of W.pads) { const p = b.pads[i], R = W.reach[i] + 1.0; W.padHash.add(i, p.x - R, p.y - R, p.x + R, p.y + R); }
    W.rev = b.rev;
  };
  RB.inBoard = (W, x, y) => pip(x, y, W.board.outline);

  // ---------- bands ----------
  let nextId = 1;
  /** polyline [[x,y],...] from pad a to pad b, resampled at spacing S */
  RB.makeBand = function (board, net, a, b, poly, raw) {
    const pts = [[board.pads[a].x, board.pads[a].y]].concat(poly, [[board.pads[b].x, board.pads[b].y]]);
    const r = RB.resamplePoly(pts, RB.S);
    return { id: nextId++, net, a, b, x: r.map(p => p[0]), y: r.map(p => p[1]), raw: raw || null, asleep: false, grab: -1, gx: 0, gy: 0,
      minClr: Infinity, squeezed: false, len: 0, stride: 0 };
  };
  RB.resamplePoly = function (pts, s) {
    const out = [[pts[0][0], pts[0][1]]]; let carry = 0;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0], ay = pts[i - 1][1], bx = pts[i][0], by = pts[i][1], L = Math.hypot(bx - ax, by - ay);
      let t = s - carry;
      while (t < L) { out.push([ax + (bx - ax) * t / L, ay + (by - ay) * t / L]); t += s; }
      carry = L - (t - s);
    }
    const e = pts[pts.length - 1], l = out[out.length - 1];
    if (Math.hypot(e[0] - l[0], e[1] - l[1]) < s * 0.5 && out.length > 1) out.pop();
    out.push([e[0], e[1]]);
    return out;
  };
  RB.length = function (B) { let L = 0; for (let i = 1; i < B.x.length; i++) L += Math.hypot(B.x[i] - B.x[i - 1], B.y[i] - B.y[i - 1]); return L; };
  RB.clone = B => Object.assign({}, B, { x: B.x.slice(), y: B.y.slice() });

  /** keep spacing within [0.5 S, 1.5 S] by inserting midpoints and removing particles; tracks the grabbed index */
  RB.respace = function (B) {
    const S = RB.S, X = B.x, Y = B.y;
    let i = 1;
    while (i < X.length) {
      const d = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
      if (d > 1.5 * S) {
        X.splice(i, 0, (X[i] + X[i - 1]) / 2); Y.splice(i, 0, (Y[i] + Y[i - 1]) / 2);
        if (B.grab >= i) B.grab++;
      } else if (d < 0.5 * S && X.length > 2) {
        let k = i < X.length - 1 ? i : i - 1;          // never remove an endpoint
        if (k === B.grab) k = k === i ? i - 1 : i;
        if (k <= 0 || k >= X.length - 1 || k === B.grab) { i++; continue; }
        X.splice(k, 1); Y.splice(k, 1); if (B.grab > k) B.grab--;
      } else i++;
    }
  };

  const tmp = { d: 0, nx: 0, ny: 0, qx: 0, qy: 0 };
  /**
   * Push band B's particles out of other-net pads (inflated by r = clearance + width/2), then out of the board edge.
   * Contacts are grouped into runs of consecutive particles per pad. A run that pierces the copper (a particle or a
   * segment midpoint inside it) is sent as a whole to one side: the side of the chord between the particles just
   * outside the run, away from the pad centre. Other runs use the nearest surface. Pushes on one particle are summed
   * (Jacobi), so a particle pinched between two pads settles midway instead of flipping.
   */
  const C2 = { d: 0, nx: 0, ny: 0, qx: 0, qy: 0 };
  function projectBand(W, B, r, skip) {
    const b = W.board, X = B.x, Y = B.y, n = X.length, con = new Map();
    for (let i = 1; i < n - 1; i++) {
      if (skip(i)) continue;
      const cell = W.padHash.cellOf(X[i], Y[i]); if (!cell) continue;
      for (const pi of cell) {
        const p = b.pads[pi]; if (p.net === B.net && p.net) continue;
        const dx = X[i] - p.x, dy = Y[i] - p.y, R = W.reach[pi] + r;
        if (dx * dx + dy * dy > R * R) continue;
        sdPad(p, X[i], Y[i], tmp); if (tmp.d >= r) continue;
        let a = con.get(pi); if (!a) con.set(pi, a = []);
        a.push(i, tmp.d, tmp.nx, tmp.ny);
      }
    }
    if (!con.size) return projectEdge(W, B, r, skip);
    const sx = new Float64Array(n), sy = new Float64Array(n);
    for (const [pi, a] of con) {
      const p = b.pads[pi];
      for (let s = 0; s < a.length;) {
        let e = s; while (e + 4 < a.length && a[e + 4] === a[e] + 1) e += 4;
        const i0 = a[s], i1 = a[e];
        let pierced = false;
        for (let k = s; k <= e; k += 4) if (a[k + 1] < -0.02) { pierced = true; break; }
        let ux = 0, uy = 0;
        if (pierced) {
          const A = Math.max(0, i0 - 1), C = Math.min(n - 1, i1 + 1), tx = X[C] - X[A], ty = Y[C] - Y[A];
          const cr = tx * (p.y - Y[A]) - ty * (p.x - X[A]);
          if (Math.hypot(tx, ty) > 1e-9) { ux = cr > 0 ? ty : -ty; uy = cr > 0 ? -tx : tx; }
          else { ux = (X[A] + X[C]) / 2 - p.x; uy = (Y[A] + Y[C]) / 2 - p.y; }
          const l = Math.hypot(ux, uy) || 1; ux /= l; uy /= l;
        }
        for (let k = s; k <= e; k += 4) {
          const i = a[k], d = a[k + 1], nx = a[k + 2], ny = a[k + 3];
          if (!pierced || nx * ux + ny * uy >= 0) { sx[i] += nx * (r - d); sy[i] += ny * (r - d); continue; }
          let qx = X[i], qy = Y[i];
          for (let m = 0; m < 8; m++) { const dd = sdPad(p, qx, qy, C2).d; if (dd >= r) break; qx += ux * (r - dd + 1e-4); qy += uy * (r - dd + 1e-4); }
          sx[i] += qx - X[i]; sy[i] += qy - Y[i];
        }
        s = e + 4;
      }
    }
    for (let i = 1; i < n - 1; i++) { X[i] += sx[i]; Y[i] += sy[i]; }
    projectEdge(W, B, r, skip);
  }
  /** keep particles inside the board outline, inset by r */
  function projectEdge(W, B, r, skip) {
    const o = W.outline, X = B.x, Y = B.y;
    for (let i = 1; i < X.length - 1; i++) {
      if (skip(i)) continue;
      const oc = W.outHash.cellOf(X[i], Y[i]); if (!oc) continue;
      let bd = Infinity, qx = 0, qy = 0;
      for (const j of oc) {
        const k = (j + 1) % o.length, ax = o[j][0], ay = o[j][1], dx = o[k][0] - ax, dy = o[k][1] - ay, l2 = dx * dx + dy * dy;
        let t = l2 ? ((X[i] - ax) * dx + (Y[i] - ay) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = ax + t * dx, cy = ay + t * dy, d = Math.hypot(X[i] - cx, Y[i] - cy);
        if (d < bd) { bd = d; qx = cx; qy = cy; }
      }
      if (bd < r) {
        const inside = pip(X[i], Y[i], o);
        let nx = X[i] - qx, ny = Y[i] - qy; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        if (!inside) { nx = -nx; ny = -ny; }
        const sd = inside ? bd : -bd;
        X[i] += nx * (r - sd); Y[i] += ny * (r - sd);
      }
    }
  }

  /** one solver iteration over the awake bands. P = {w, clr} */
  RB.iterate = function (W, bands, P, it) {
    const b = W.board;
    for (const B of bands) {
      if (B.asleep) continue;
      const X = B.x, Y = B.y, n = X.length;
      X[0] = b.pads[B.a].x; Y[0] = b.pads[B.a].y; X[n - 1] = b.pads[B.b].x; Y[n - 1] = b.pads[B.b].y;
      if (B.grab > 0) { X[B.grab] = B.gx; Y[B.grab] = B.gy; }
      // tension: move toward the straight line between neighbours at stride k (strides 1,2,4.. alternate for fast tightening)
      let k = 1;
      if (it & 1) { const L = Math.max(1, Math.floor(Math.log2(Math.max(2, n / 3)))); k = 1 << (1 + ((it >> 1) % L)); }
      const nx = new Float64Array(n), ny = new Float64Array(n);
      for (let i = 1; i < n - 1; i++) {
        if (i === B.grab) { nx[i] = X[i]; ny[i] = Y[i]; continue; }
        let lo = Math.max(0, i - k), hi = Math.min(n - 1, i + k);
        if (B.grab > 0) { if (B.grab < i && B.grab > lo) lo = B.grab; if (B.grab > i && B.grab < hi) hi = B.grab; }
        const t = (i - lo) / (hi - lo), tx = X[lo] + (X[hi] - X[lo]) * t, ty = Y[lo] + (Y[hi] - Y[lo]) * t;
        let dx = 0.5 * (tx - X[i]), dy = 0.5 * (ty - Y[i]);
        const m = Math.hypot(dx, dy); if (m > RB.MAX_STEP) { dx *= RB.MAX_STEP / m; dy *= RB.MAX_STEP / m; }
        nx[i] = X[i] + dx; ny[i] = Y[i] + dy;
      }
      for (let i = 1; i < n - 1; i++) { X[i] = nx[i]; Y[i] = ny[i]; }
    }
    bandBand(bands, P);
    const ghostN = Math.round(RB.GHOST_MM / RB.S);
    for (const B of bands) {
      if (B.asleep) continue;
      projectBand(WL(W, B), B, P.clr + bw(B, P) / 2, i => (B.grab > 0 && Math.abs(i - B.grab) <= ghostN) || inOwnPad(W, B, i));
    }
  };

  /** fan-out exemption: a particle still inside the copper of its own end pad is not projected or measured */
  function inOwnPad(W, B, i) {
    const pa = W.board.pads[B.a], pb = W.board.pads[B.b], x = B.x[i], y = B.y[i];
    return sdPad(pa, x, y, tmp).d < 0 || sdPad(pb, x, y, tmp).d < 0;
  }
  RB.inOwnPad = inOwnPad;

  /** bands of different nets keep centre distance >= w + clr; both particles move half. Touching a sleeping band wakes it */
  function bandBand(bands, P) {
    if (bands.length < 2) return;
    let wmax = 0; for (const B of bands) wmax = Math.max(wmax, bw(B, P));
    const D = wmax + P.clr, H = new Hash(D), list = [];
    bands.forEach((B, bi) => { for (let i = 1; i < B.x.length - 1; i++) { const id = list.length; list.push(bi, i); H.add(id, B.x[i], B.y[i], B.x[i], B.y[i]); } });
    for (let id = 0; id < list.length; id += 2) {
      const A = bands[list[id]], i = list[id + 1], ax = A.x[i], ay = A.y[i];
      const ci = Math.floor(ax / D), cj = Math.floor(ay / D);
      for (let u = ci - 1; u <= ci + 1; u++) for (let v = cj - 1; v <= cj + 1; v++) {
        const c = H.m.get(H.key(u, v)); if (!c) continue;
        for (const jd of c) {
          const j2 = jd; if (j2 <= id) continue;
          const B = bands[list[j2]]; if (B === A || B.net === A.net || !sameLayer(A, B)) continue;
          if (A.asleep && B.asleep) continue;
          const j = list[j2 + 1]; let dx = B.x[j] - A.x[i], dy = B.y[j] - A.y[i]; const d = Math.hypot(dx, dy);
          const Dab = (bw(A, P) + bw(B, P)) / 2 + P.clr;
          if (d >= Dab || d < 1e-9) continue;
          // a sleeping band is a wall (the page wakes all bands on every drag, pluck and edit), so a settled squeezed pair stays asleep
          let fa = A.grab === i || A.asleep ? 0 : 1, fb = B.grab === j || B.asleep ? 0 : 1;
          if (!fa && !fb) continue;
          const c2 = (Dab - d) / (fa + fb) / d; dx *= c2; dy *= c2;
          A.x[i] -= dx * fa; A.y[i] -= dy * fa; B.x[j] += dx * fb; B.y[j] += dy * fb;
        }
      }
    }
  }

  /** run `iters` iterations, respace, update sleep state. Returns number of awake bands */
  RB.step = function (W, bands, P, iters) {
    const snap = bands.map(B => B.asleep ? null : { x: B.x.slice(), y: B.y.slice() });
    for (let it = 0; it < iters; it++) RB.iterate(W, bands, P, it);
    let awake = 0;
    bands.forEach((B, k) => {
      if (B.asleep) return;
      RB.respace(B);
      // motion = max distance from each particle to last frame's polyline, so respacing alone is not motion
      const s = snap[k]; let m = 0;
      if (s) {
        const n = B.x.length, mo = s.x.length;
        for (let i = 0; i < n; i++) {
          const j0 = Math.round(i * (mo - 1) / Math.max(1, n - 1)); let bd = Infinity;
          for (let j = Math.max(1, j0 - 10); j <= Math.min(mo - 1, j0 + 10); j++) {
            const ax = s.x[j - 1], ay = s.y[j - 1], dx = s.x[j] - ax, dy = s.y[j] - ay, l2 = dx * dx + dy * dy;
            let t = l2 ? ((B.x[i] - ax) * dx + (B.y[i] - ay) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
            const d = Math.hypot(B.x[i] - ax - t * dx, B.y[i] - ay - t * dy); if (d < bd) bd = d;
          }
          if (bd > m) m = bd;
        }
      } else m = Infinity;
      B.motion = m; B.awakeFrames = (B.awakeFrames || 0) + 1;
      // settled: below 1e-4 mm per frame. Stalemate: a band pinned in an infeasible squeeze can trade a few microns
      // between two constraints forever; after 60 awake frames below 0.05 mm per frame it is put to sleep too.
      if (B.grab < 0 && (m < RB.SLEEP || (B.awakeFrames > 60 && m < 0.05))) { B.asleep = true; B.awakeFrames = 0; } else awake++;
    });
    return awake;
  };
  RB.wakeAll = bands => { for (const B of bands) { B.asleep = false; B.awakeFrames = 0; } };

  /**
   * Measure clearances from geometry. Band centreline to pad copper minus w/2; band to band centre distance minus w;
   * band to board edge minus w/2. Sets B.minClr, B.minAt per band; returns global {min, at, shorts}.
   */
  RB.measure = function (W, bands, P) {
    const b = W.board, o = { d: 0, nx: 0, ny: 0, qx: 0, qy: 0 };
    let g = { min: Infinity, at: null, shorts: 0 };
    const note = (B, v, x, y, qx, qy, what) => {
      if (v < B.minClr) { B.minClr = v; B.minAt = { x, y, qx, qy, what }; }
      if (v < -1e-3) g.shorts++;
    };
    for (const B of bands) {
      B.minClr = Infinity; B.minAt = null; const w2 = bw(B, P) / 2;
      for (let i = 1; i < B.x.length - 1; i++) {
        const x = B.x[i], y = B.y[i], cell = WL(W, B).padHash.cellOf(x, y);
        if (cell && !inOwnPad(W, B, i)) for (const pi of cell) {
          const p = b.pads[pi]; if (p.net === B.net && p.net) continue;
          sdPad(p, x, y, o); if (o.d - w2 < B.minClr || o.d - w2 < -1e-3) note(B, o.d - w2, x, y, o.qx, o.qy, p.ref + '.' + p.num);
        }
      }
    }
    // band to band
    let wmax = 0; for (const B of bands) wmax = Math.max(wmax, bw(B, P));
    const D = wmax + P.clr + 0.5;
    for (let a = 0; a < bands.length; a++) for (let c = a + 1; c < bands.length; c++) {
      const A = bands[a], C = bands[c]; if (A.net === C.net || !sameLayer(A, C)) continue;
      const H = new Hash(D);
      for (let j = 1; j < C.x.length - 1; j++) H.add(j, C.x[j], C.y[j], C.x[j], C.y[j]);
      for (let i = 1; i < A.x.length - 1; i++) {
        const ci = Math.floor(A.x[i] / D), cj = Math.floor(A.y[i] / D);
        for (let u = ci - 1; u <= ci + 1; u++) for (let v = cj - 1; v <= cj + 1; v++) {
          const cl = H.m.get(H.key(u, v)); if (!cl) continue;
          for (const j of cl) {
            const d = Math.hypot(C.x[j] - A.x[i], C.y[j] - A.y[i]) - (bw(A, P) + bw(C, P)) / 2;
            if (d < A.minClr) { A.minClr = d; A.minAt = { x: A.x[i], y: A.y[i], qx: C.x[j], qy: C.y[j], what: 'band ' + C.netName }; }
            if (d < C.minClr) { C.minClr = d; C.minAt = { x: C.x[j], y: C.y[j], qx: A.x[i], qy: A.y[i], what: 'band ' + A.netName }; }
            if (d < -1e-3) g.shorts++;
          }
        }
      }
    }
    for (const B of bands) {
      B.squeezed = B.minClr < P.clr - 0.01;
      if (B.minClr < g.min) { g.min = B.minClr; g.at = B.minAt; g.band = B; }
    }
    return g;
  };

  /** true if band A's chain crosses band C's chain (different nets). Returns the first C crossed or null */
  RB.crosses = function (A, bands) {
    for (const C of bands) {
      if (C === A || C.net === A.net || !sameLayer(A, C)) continue;
      for (let i = 1; i < A.x.length; i++) {
        const ax = A.x[i - 1], ay = A.y[i - 1], bx = A.x[i], by = A.y[i];
        for (let j = 1; j < C.x.length; j++) {
          const cx = C.x[j - 1], cy = C.y[j - 1], dx = C.x[j], dy = C.y[j];
          if (Math.max(cx, dx) < Math.min(ax, bx) || Math.min(cx, dx) > Math.max(ax, bx) || Math.max(cy, dy) < Math.min(ay, by) || Math.min(cy, dy) > Math.max(ay, by)) continue;
          if (segsCross(ax, ay, bx, by, cx, cy, dx, dy)) return C;
        }
      }
    }
    return null;
  };

  /**
   * Topology of a band: pads of other nets within `near` mm, ordered along the band, with side from the sign of
   * cross(band direction, pad centre - nearest particle). y is down, so cross > 0 is the right-hand side.
   */
  RB.topology = function (W, B, near) {
    W = WL(W, B); const b = W.board, seen = new Map();
    for (let i = 1; i < B.x.length - 1; i++) {
      const cell = W.padHash.cellOf(B.x[i], B.y[i]); if (!cell) continue;
      for (const pi of cell) {
        const p = b.pads[pi]; if (p.net === B.net && p.net) continue;
        sdPad(p, B.x[i], B.y[i], tmp); if (tmp.d > near) continue;
        const cur = seen.get(pi); if (!cur || tmp.d < cur.d) seen.set(pi, { d: tmp.d, i });
      }
    }
    const out = [];
    for (const [pi, s] of seen) {
      const i = s.i, p = b.pads[pi], dx = B.x[i + 1] - B.x[i - 1], dy = B.y[i + 1] - B.y[i - 1];
      const c = dx * (p.y - B.y[i]) - dy * (p.x - B.x[i]);
      out.push({ pi, i, side: c > 0 ? 'right' : 'left', name: p.ref + '.' + p.num });
    }
    out.sort((u, v) => u.i - v.i);
    return out;
  };

  /**
   * Shipped pad-to-pad routes on `layer`. Per net, the track segments form components; dangling branches that end
   * off-pad (via stubs) are pruned; each component that still reaches two or more pads is split into pad-to-pad paths
   * along a minimum spanning tree over its pads (weight = path length along the copper). Returns
   * [{net, a, b, pts (interior polyline), len (shipped path length, mm), tracks}].
   */
  RB.shippedRoutes = function (board, layer) {
    const key = (x, y) => Math.round(x * 1000) + ',' + Math.round(y * 1000);
    const byNet = new Map();
    board.tracks.forEach((t, i) => { if (t.layer !== layer || !t.net) return; if (!byNet.has(t.net)) byNet.set(t.net, []); byNet.get(t.net).push(i); });
    const out = [];
    for (const [net, ids] of byNet) {
      const adj = new Map(), pos = new Map();
      // split segments at T-junctions: any other segment endpoint lying on a segment's interior
      const ends = []; for (const i of ids) { const t = board.tracks[i]; ends.push([t.x1, t.y1], [t.x2, t.y2]); }
      for (const i of ids) {
        const t = board.tracks[i], dx = t.x2 - t.x1, dy = t.y2 - t.y1, l2 = dx * dx + dy * dy; if (!l2) continue;
        const cuts = [[t.x1, t.y1, 0], [t.x2, t.y2, 1]];
        for (const [x, y] of ends) {
          const u = ((x - t.x1) * dx + (y - t.y1) * dy) / l2; if (u <= 1e-4 || u >= 1 - 1e-4) continue;
          if (Math.hypot(t.x1 + u * dx - x, t.y1 + u * dy - y) < 2e-3) cuts.push([x, y, u]);
        }
        cuts.sort((p, q) => p[2] - q[2]);
        for (let c = 1; c < cuts.length; c++) {
          const a = key(cuts[c - 1][0], cuts[c - 1][1]), e = key(cuts[c][0], cuts[c][1]); if (a === e) continue;
          pos.set(a, [cuts[c - 1][0], cuts[c - 1][1]]); pos.set(e, [cuts[c][0], cuts[c][1]]);
          if (!adj.has(a)) adj.set(a, new Map()); if (!adj.has(e)) adj.set(e, new Map());
          const L = Math.hypot(cuts[c][0] - cuts[c - 1][0], cuts[c][1] - cuts[c - 1][1]);
          adj.get(a).set(e, { i, L }); adj.get(e).set(a, { i, L });
        }
      }
      const padOf = new Map();
      for (const [k, [x, y]] of pos) {
        for (const pi of board.nets[net].pads) { const p = board.pads[pi]; if (!p.layers.includes(layer)) continue; if (p.poly.length ? pip(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) < p.w / 2) { padOf.set(k, pi); break; } }
      }
      // prune off-pad leaves
      let changed = true;
      while (changed) { changed = false; for (const [k, nb] of adj) if (nb.size <= 1 && !padOf.has(k)) { for (const n2 of nb.keys()) adj.get(n2).delete(k); adj.delete(k); changed = true; } }
      const pads = [...new Set([...adj.keys()].filter(k => padOf.has(k)).map(k => padOf.get(k)))];
      if (pads.length < 2) continue;
      const segLen = e => e.L;
      // Dijkstra from all nodes of pad pa; returns {dist, prev}
      const sp = pa => {
        const dist = new Map(), prev = new Map(), q = [];
        for (const k of adj.keys()) if (padOf.get(k) === pa) { dist.set(k, 0); q.push(k); }
        while (q.length) {
          q.sort((u, v) => dist.get(v) - dist.get(u)); const u = q.pop();
          for (const [v, ti] of adj.get(u)) { const d = dist.get(u) + segLen(ti); if (!dist.has(v) || d < dist.get(v) - 1e-9) { dist.set(v, d); prev.set(v, [u, ti]); q.push(v); } }
        }
        return { dist, prev };
      };
      const S = new Map(pads.map(p => [p, sp(p)]));
      const best = (pa, pb) => { let bk = null, bd = Infinity; for (const [k, d] of S.get(pa).dist) if (padOf.get(k) === pb && d < bd) { bd = d; bk = k; } return [bk, bd]; };
      // Prim over pads
      const inT = new Set([pads[0]]);
      while (inT.size < pads.length) {
        let e = null;
        for (const pa of inT) for (const pb of pads) if (!inT.has(pb)) { const [k, d] = best(pa, pb); if (k && (!e || d < e.d)) e = { pa, pb, k, d }; }
        if (!e) { inT.add(pads.find(p => !inT.has(p))); continue; }   // next component of the forest
        inT.add(e.pb);
        const pts = [], tracks = []; let k = e.k; const prev = S.get(e.pa).prev;
        while (prev.has(k)) { const [u, ti] = prev.get(k); if (padOf.get(k) !== e.pa && padOf.get(k) !== e.pb) pts.push(pos.get(k)); if (!tracks.includes(ti.i)) tracks.push(ti.i); k = u; }
        pts.reverse();
        out.push({ net, a: e.pa, b: e.pb, pts, len: e.d, tracks });
      }
    }
    return out;
  };
})(typeof window !== 'undefined' ? window : globalThis);
