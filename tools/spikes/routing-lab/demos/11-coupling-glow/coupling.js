// Coupling engine for demo 11: microstrip crosstalk estimate on one layer, plus the quiet-field raster.
// Board-independent so the self-check runs the same code on a synthetic pair.
(function () {
  'use strict';
  const C = window.C11 = window.C11 || {};
  C.R = 3.0;        // neighbor radius, mm
  C.DS = 0.25;      // sample step along a victim, mm
  C.V_PROP = 150;   // mm/ns

  /** k = cos²θ / (1 + (D/h)²) */
  C.k = (D, h, cos2) => cos2 / (1 + (D / h) * (D / h));

  /** dense bucket grid of segments (faster than LAB.geom.Grid for 25k raster queries) */
  function SegGrid(segs, bb, cell) {
    const pad = C.R + 1;
    this.x0 = bb[0] - pad; this.y0 = bb[1] - pad; this.cell = cell;
    this.nx = Math.max(1, Math.ceil((bb[2] - bb[0] + 2 * pad) / cell)); this.ny = Math.max(1, Math.ceil((bb[3] - bb[1] + 2 * pad) / cell));
    this.b = new Array(this.nx * this.ny);
    for (let i = 0; i < this.b.length; i++) this.b[i] = null;
    segs.forEach((s, id) => {
      const n = Math.max(1, Math.ceil(Math.hypot(s.x2 - s.x1, s.y2 - s.y1) / (cell * 0.5)));
      let last = -1;
      for (let m = 0; m <= n; m++) {
        const x = s.x1 + (s.x2 - s.x1) * m / n, y = s.y1 + (s.y2 - s.y1) * m / n;
        const c = this.idx(x, y); if (c < 0 || c === last) continue; last = c;
        (this.b[c] || (this.b[c] = [])).push(id);
      }
    });
    this.stamp = new Int32Array(segs.length); this.gen = 1;
  }
  SegGrid.prototype.idx = function (x, y) {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((y - this.y0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return -1; return j * this.nx + i;
  };
  /** call fn(id) once for every segment in cells within r of (x,y) */
  SegGrid.prototype.each = function (x, y, r, fn) {
    const g = ++this.gen, c = this.cell;
    const i0 = Math.max(0, Math.floor((x - r - this.x0) / c)), i1 = Math.min(this.nx - 1, Math.floor((x + r - this.x0) / c));
    const j0 = Math.max(0, Math.floor((y - r - this.y0) / c)), j1 = Math.min(this.ny - 1, Math.floor((y + r - this.y0) / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const a = this.b[j * this.nx + i]; if (!a) continue;
      for (let q = 0; q < a.length; q++) { const id = a[q]; if (this.stamp[id] === g) continue; this.stamp[id] = g; fn(id); }
    }
  };
  C.SegGrid = SegGrid;

  function pointSeg(px, py, s) {
    const dx = s.x2 - s.x1, dy = s.y2 - s.y1, L2 = dx * dx + dy * dy;
    let t = L2 > 0 ? ((px - s.x1) * dx + (py - s.y1) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = s.x1 + t * dx, y = s.y1 + t * dy; return [Math.hypot(px - x, py - y), x, y];
  }

  /**
   * Line-integral coupling for every (victim, aggressor) net pair.
   * segs: [{x1,y1,x2,y2,net}], h mm, wt(net) aggressor weight, vic(net) bool, skip(v,a) bool.
   * Returns { pairs: Map(v*4096+a -> {v, a, I (mm), kmax}), glow: Float32Array [mx,my,D,k*w,v,a, ...], ng }
   */
  C.couple = function (segs, bb, h, wt, vic, skip) {
    const grid = new SegGrid(segs, bb, 1.0), R = C.R, pairs = new Map();
    const glow = []; const best = new Map();
    for (let si = 0; si < segs.length; si++) {
      const s = segs[si]; if (!vic(s.net)) continue;
      const L = Math.hypot(s.x2 - s.x1, s.y2 - s.y1); if (L < 1e-6) continue;
      const ux = (s.x2 - s.x1) / L, uy = (s.y2 - s.y1) / L, n = Math.max(1, Math.ceil(L / C.DS)), ds = L / n;
      for (let m = 0; m < n; m++) {
        const t = (m + 0.5) / n, px = s.x1 + (s.x2 - s.x1) * t, py = s.y1 + (s.y2 - s.y1) * t;
        best.clear();
        grid.each(px, py, R, id => {
          const o = segs[id]; if (o.net === s.net) return;
          const w = wt(o.net); if (!w || skip(s.net, o.net)) return;
          const [D, qx, qy] = pointSeg(px, py, o); if (D > R) return;
          const oL = Math.hypot(o.x2 - o.x1, o.y2 - o.y1); if (oL < 1e-6) return;
          const cs = (ux * (o.x2 - o.x1) + uy * (o.y2 - o.y1)) / oL, k = C.k(D, h, cs * cs);
          const b = best.get(o.net); if (!b || k > b.k) best.set(o.net, { k, w, D, qx, qy });
        });
        for (const [a, b] of best) {
          const key = s.net * 4096 + a; let p = pairs.get(key);
          if (!p) pairs.set(key, p = { v: s.net, a, I: 0, kmax: 0 });
          p.I += b.k * ds; if (b.k > p.kmax) p.kmax = b.k;
          if (b.k * b.w > 0.004) glow.push((px + b.qx) / 2, (py + b.qy) / 2, b.D, b.k * b.w, s.net, a);
        }
      }
    }
    return { pairs, glow: Float32Array.from(glow), ng: glow.length / 6 };
  };

  /** near-end noise in mV for one pair: min(A·w·I/Lsat, A·w·kmax), A = Vswing/4 in mV */
  C.pairV = (p, w, A, Lsat) => Math.min(A * w * p.I / Lsat, A * w * p.kmax);

  /**
   * Quiet field for a victim net: per cell, Σ over aggressor nets of w · max k(D) with cos²θ = 1. Dimensionless;
   * multiply by A/Lsat for mV per mm of victim route.
   */
  C.field = function (segs, bb, h, wt, victim, skip, cell) {
    const grid = new SegGrid(segs, bb, 1.0), R = C.R;
    const nx = Math.max(1, Math.ceil((bb[2] - bb[0]) / cell)), ny = Math.max(1, Math.ceil((bb[3] - bb[1]) / cell));
    const out = new Float32Array(nx * ny); const best = new Map(); let max = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const px = bb[0] + (i + 0.5) * cell, py = bb[1] + (j + 0.5) * cell;
      best.clear();
      grid.each(px, py, R, id => {
        const o = segs[id]; if (o.net === victim) return;
        const w = wt(o.net); if (!w || skip(victim, o.net)) return;
        const D = pointSeg(px, py, o)[0]; if (D > R) return;
        const k = w * C.k(D, h, 1); const b = best.get(o.net); if (b == null || k > b) best.set(o.net, k);
      });
      let s = 0; for (const v of best.values()) s += v;
      out[j * nx + i] = s; if (s > max) max = s;
    }
    return { nx, ny, cell, x0: bb[0], y0: bb[1], data: out, max };
  };

  /**
   * Edge-to-edge gap from each track of net n on layer to other-net copper on that layer (tracks, pads, vias; zones left out).
   * Returns { min, bad: Set(track) of tracks under rule }.
   */
  C.minGap = function (board, layer, n, rule, tracks) {
    const G = LAB.geom, mine = (tracks || board.tracks).filter(t => t.layer === layer && t.net === n);
    let min = Infinity; const bad = new Set();
    const others = board.tracks.filter(t => t.layer === layer && t.net !== n);
    for (const t of mine) {
      const x0 = Math.min(t.x1, t.x2) - 3, x1 = Math.max(t.x1, t.x2) + 3, y0 = Math.min(t.y1, t.y2) - 3, y1 = Math.max(t.y1, t.y2) + 3;
      let g = Infinity;
      for (const o of others) {
        if (Math.max(o.x1, o.x2) < x0 || Math.min(o.x1, o.x2) > x1 || Math.max(o.y1, o.y2) < y0 || Math.min(o.y1, o.y2) > y1) continue;
        g = Math.min(g, G.segSeg(t.x1, t.y1, t.x2, t.y2, o.x1, o.y1, o.x2, o.y2) - t.w / 2 - o.w / 2);
      }
      for (const p of board.pads) {
        if (p.net === n || p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
        if (!p.layers.includes(layer)) continue;
        let d;
        if (p.poly.length) {
          if (G.pointInPoly(t.x1, t.y1, p.poly) || G.pointInPoly(t.x2, t.y2, p.poly)) d = 0;
          else { d = Infinity; const q = p.poly; for (let i = 0, j = q.length - 1; i < q.length; j = i++) d = Math.min(d, G.segSeg(t.x1, t.y1, t.x2, t.y2, q[j][0], q[j][1], q[i][0], q[i][1])); }
        } else d = G.distPointSeg(p.x, p.y, t.x1, t.y1, t.x2, t.y2) - Math.max(p.w, p.h) / 2;
        g = Math.min(g, d - t.w / 2);
      }
      for (const v of board.vias) {
        if (v.net === n || v.x < x0 || v.x > x1 || v.y < y0 || v.y > y1) continue;
        g = Math.min(g, G.distPointSeg(v.x, v.y, t.x1, t.y1, t.x2, t.y2) - v.d / 2 - t.w / 2);
      }
      g = Math.max(0, g); if (g < rule - 0.005) bad.add(t); if (g < min) min = g;
    }
    return { min, bad };
  };

  /** spec self-check: two parallel 10 mm traces at D = 2h, t_r = 1 ns, 3.3 V */
  C.selfCheck = function (h) {
    const D = 2 * h, segs = [{ x1: 0, y1: 0, x2: 10, y2: 0, net: 1 }, { x1: 0, y1: D, x2: 10, y2: D, net: 2 }];
    const r = C.couple(segs, [0, 0, 10, D], h, () => 1, n => n === 1, () => false);
    const p = r.pairs.get(1 * 4096 + 2), A = 3300 / 4, Lsat = 1 * C.V_PROP / 2;
    return { kExp: 0.2, k: p.kmax, vExp: 825 * 0.2 * 10 / 75, v: C.pairV(p, 1, A, Lsat) };
  };
})();
