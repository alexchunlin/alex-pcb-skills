/* 16 node-graph: layout model, node types and the memoized evaluator. Classic script, global NG. All lengths mm. */
(function () {
  'use strict';
  const NG = window.NG = window.NG || {};
  const G = LAB.geom;

  // ---------- base geometry: everything relative to each footprint origin ----------
  NG.makeBase = function (board) {
    const fps = board.footprints.map(f => ({
      ref: f.ref, value: f.value || '', x0: f.x, y0: f.y, rot0: f.rot, side: f.side, pads: f.pads.slice(),
      cy: f.courtyard.map(p => [p[0] - f.x, p[1] - f.y]), rotCache: new Map(),
    }));
    const pads = board.pads.map(p => {
      const f = board.footprints[p.fp];
      let mask = 0; for (const l of p.layers) { if (l === '*.Cu') mask |= 15; else mask |= NG.LAYER_BIT[l] || 0; }
      return { fp: p.fp, net: p.net, rx: p.x - f.x, ry: p.y - f.y, poly: p.poly.map(q => [q[0] - p.x, q[1] - p.y]),
        circle: p.shape === 'circle' && !p.poly.length, r: Math.max(p.w, p.h) / 2, mask, rotCache: new Map() };
    });
    const isIC = fps.map(f => /^U\d/.test(f.ref));
    if (!isIC.some(Boolean)) { let bi = 0; fps.forEach((f, i) => { if (f.pads.length > fps[bi].pads.length) bi = i; }); isIC[bi] = true; }
    const kind = board.nets.map(n => (n && n.intent ? n.intent.kind : 'signal'));
    const icPads = []; pads.forEach((p, i) => { if (isIC[p.fp] && p.net) icPads.push(i); });
    return { board, fps, pads, isIC, kind, icPads, nf: fps.length, np: pads.length };
  };

  function rotRel(x, y, deg) { const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [x * c - y * s, x * s + y * c]; }
  NG.rotRel = rotRel;
  const norm = d => ((Math.round(d) % 360) + 360) % 360;

  /** original placement as a Layout */
  NG.originalLayout = function (base) {
    const parts = {}; for (const f of base.fps) parts[f.ref] = { x: f.x0, y: f.y0, rot: f.rot0 };
    return { parts, pinned: {}, attach: {}, widths: {}, routes: null, notes: [] };
  };

  /** realize pads and courtyard boxes for a Layout. Returns typed arrays used by every node and the router. */
  NG.realize = function (base, parts) {
    const nP = base.np, nF = base.nf;
    const geo = { padX: new Float64Array(nP), padY: new Float64Array(nP), padHW: new Float64Array(nP), padHH: new Float64Array(nP),
      padR: new Float64Array(nP), padMask: new Uint8Array(nP), padNet: new Int32Array(nP), box: new Float64Array(4 * nF),
      fpX: new Float64Array(nF), fpY: new Float64Array(nF), side: [], bbox: base.board.bbox };
    for (let fi = 0; fi < nF; fi++) {
      const f = base.fps[fi], P = parts[f.ref] || { x: f.x0, y: f.y0, rot: f.rot0 }, d = norm(P.rot - f.rot0);
      geo.fpX[fi] = P.x; geo.fpY[fi] = P.y; geo.side.push(f.side);
      let cb = f.rotCache.get(d);
      if (!cb) { const pts = f.cy.map(q => rotRel(q[0], q[1], d)); cb = G.bbox(pts); cb.pts = pts; f.rotCache.set(d, cb); }
      geo.box[4 * fi] = P.x + cb[0]; geo.box[4 * fi + 1] = P.y + cb[1]; geo.box[4 * fi + 2] = P.x + cb[2]; geo.box[4 * fi + 3] = P.y + cb[3];
      for (const pi of f.pads) {
        const p = base.pads[pi];
        let rc = p.rotCache.get(d);
        if (!rc) {
          const c = rotRel(p.rx, p.ry, d); let hw = p.r, hh = p.r;
          if (p.poly.length) { const bb = G.bbox(p.poly.map(q => rotRel(q[0], q[1], d))); hw = (bb[2] - bb[0]) / 2; hh = (bb[3] - bb[1]) / 2; c[0] += (bb[0] + bb[2]) / 2; c[1] += (bb[1] + bb[3]) / 2; }
          rc = { x: c[0], y: c[1], hw, hh }; p.rotCache.set(d, rc);
        }
        geo.padX[pi] = P.x + rc.x; geo.padY[pi] = P.y + rc.y; geo.padHW[pi] = rc.hw; geo.padHH[pi] = rc.hh;
        geo.padR[pi] = p.circle ? p.r : 0; geo.padMask[pi] = p.mask; geo.padNet[pi] = p.net;
      }
    }
    return geo;
  };

  /** write a Layout into a kit board (for drawing and hit tests) */
  NG.apply = function (board, base, layout) {
    for (let fi = 0; fi < base.nf; fi++) {
      const f = base.fps[fi], bf = board.footprints[fi], P = layout.parts[f.ref] || { x: f.x0, y: f.y0, rot: f.rot0 }, d = norm(P.rot - f.rot0);
      bf.x = P.x; bf.y = P.y; bf.rot = P.rot;
      bf.courtyard = f.cy.map(q => { const r = rotRel(q[0], q[1], d); return [P.x + r[0], P.y + r[1]]; });
      bf.bbox = G.bbox(bf.courtyard);
      for (const pi of f.pads) {
        const p = base.pads[pi], bp = board.pads[pi], c = rotRel(p.rx, p.ry, d);
        bp.x = P.x + c[0]; bp.y = P.y + c[1]; bp.dx = c[0]; bp.dy = c[1];
        bp.poly = p.poly.map(q => { const r = rotRel(q[0], q[1], d); return [bp.x + r[0], bp.y + r[1]]; });
      }
    }
    const tracks = [];
    if (layout.routes) for (const r of layout.routes.routes) for (let i = 1; i < r.pts.length; i++)
      tracks.push({ layer: r.layer, net: r.net, w: r.width, x1: r.pts[i - 1][0], y1: r.pts[i - 1][1], x2: r.pts[i][0], y2: r.pts[i][1] });
    board.tracks = tracks; board.vias = layout.routes ? layout.routes.vias : []; board.zones = [];
    board.rev++;
    return tracks;
  };

  // ---------- selections ----------
  const decaps = base => base.fps.filter(f => f.pads.length === 2 && (() => {
    const k = f.pads.map(pi => base.kind[base.pads[pi].net]); return k.includes('power') && k.includes('ground');
  })()).map(f => f.ref);
  function partsOf(base, sel, dflt) {
    if (!sel) return new Set(dflt);
    if (sel.kind === 'parts') return sel.set;
    const s = new Set(); for (const p of base.pads) if (sel.set.has(p.net)) s.add(base.fps[p.fp].ref); return s;
  }
  function netsOf(base, sel, dflt) {
    if (!sel) return new Set(dflt);
    if (sel.kind === 'nets') return sel.set;
    const s = new Set(); for (const p of base.pads) if (p.net && sel.set.has(base.fps[p.fp].ref)) s.add(p.net); return s;
  }
  const routable = base => { const out = []; base.board.nets.forEach((n, i) => { if (i && n.pads && n.pads.length >= 2 && base.kind[i] !== 'ground' && base.kind[i] !== 'nc') out.push(i); }); return out; };
  NG.routable = routable;
  const clone = L => ({ parts: Object.assign({}, L.parts), pinned: Object.assign({}, L.pinned), attach: Object.assign({}, L.attach), widths: Object.assign({}, L.widths), routes: null, notes: [] });
  const fpIndex = base => { if (!base._fi) { base._fi = {}; base.fps.forEach((f, i) => { base._fi[f.ref] = i; }); } return base._fi; };

  // keep a footprint box inside the board bbox
  function clampInside(base, geo, fi, P, inset) {
    const bb = base.board.bbox, b = geo.box;
    const w0 = b[4 * fi] - geo.fpX[fi], w1 = b[4 * fi + 2] - geo.fpX[fi], h0 = b[4 * fi + 1] - geo.fpY[fi], h1 = b[4 * fi + 3] - geo.fpY[fi];
    P.x = Math.min(Math.max(P.x, bb[0] + inset - w0), bb[2] - inset - w1);
    P.y = Math.min(Math.max(P.y, bb[1] + inset - h0), bb[3] - inset - h1);
  }

  // ---------- node types ----------
  const T = NG.TYPES = {};
  const L = 'Layout', S = 'Selection', N = 'Number';

  T.board = {
    title: 'Board', cat: 'input', inputs: [], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'keep', label: 'keep placement', kind: 'bool', def: true }],
    info: ctx => 'board: ' + ctx.base.board.name + ' (header)',
    eval(ctx, inp, p) {
      const Lo = NG.originalLayout(ctx.base);
      if (!p.keep) {
        // start from nothing: every part in a row-major grid by ref, inside the outline
        const bb = ctx.base.board.bbox, fps = ctx.base.fps.slice().sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }));
        const n = fps.length, cols = Math.ceil(Math.sqrt(n * (bb[2] - bb[0]) / (bb[3] - bb[1]))), rows = Math.ceil(n / cols);
        fps.forEach((f, i) => { const c = i % cols, r = Math.floor(i / cols);
          Lo.parts[f.ref] = { x: bb[0] + (c + 0.5) * (bb[2] - bb[0]) / cols, y: bb[1] + (r + 0.5) * (bb[3] - bb[1]) / rows, rot: f.rot0 }; });
        Lo.notes.push('placement discarded');
      }
      return Lo;
    },
  };

  T.selParts = {
    title: 'Select parts', cat: 'select', inputs: [], outputs: [{ name: 'Selection', type: S }],
    params: [{ key: 'mode', label: 'by', kind: 'enum', options: ['decoupling caps', 'ref prefix', 'value regex'], def: 'decoupling caps' },
      { key: 'text', label: 'pattern', kind: 'text', def: 'J' }],
    eval(ctx, inp, p) {
      const base = ctx.base; let refs;
      if (p.mode === 'decoupling caps') refs = decaps(base);
      else if (p.mode === 'ref prefix') { const pre = p.text.split(',').map(s => s.trim()).filter(Boolean); refs = base.fps.filter(f => pre.some(q => f.ref.startsWith(q) && /^\d/.test(f.ref.slice(q.length)))).map(f => f.ref); }
      else { let re; try { re = new RegExp(p.text, 'i'); } catch (e) { throw new Error('bad regex'); } refs = base.fps.filter(f => re.test(f.value)).map(f => f.ref); }
      return { kind: 'parts', set: new Set(refs), summary: refs.length + ' parts: ' + refs.slice(0, 6).join(' ') + (refs.length > 6 ? ' …' : '') };
    },
  };

  T.selNets = {
    title: 'Select nets', cat: 'select', inputs: [], outputs: [{ name: 'Selection', type: S }],
    params: [{ key: 'mode', label: 'by', kind: 'enum', options: ['signal + power', 'power', 'signal', 'name regex'], def: 'signal + power' },
      { key: 'text', label: 'regex', kind: 'text', def: 'SDA|SCL' }],
    eval(ctx, inp, p) {
      const base = ctx.base, ids = routable(base); let out;
      if (p.mode === 'name regex') { let re; try { re = new RegExp(p.text, 'i'); } catch (e) { throw new Error('bad regex'); } out = ids.filter(i => re.test(base.board.nets[i].name)); }
      else if (p.mode === 'power') out = ids.filter(i => base.kind[i] === 'power');
      else if (p.mode === 'signal') out = ids.filter(i => base.kind[i] !== 'power');
      else out = ids;
      return { kind: 'nets', set: new Set(out), summary: out.length + ' nets: ' + out.slice(0, 5).map(i => base.board.nets[i].name).join(' ') + (out.length > 5 ? ' …' : '') };
    },
  };

  T.pull = {
    title: 'Pull to pin', cat: 'place', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'decoupling caps' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'dist', label: 'distance', kind: 'num', min: 0, max: 5, step: 0.05, unit: 'mm', def: 0.3 }],
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]), refs = partsOf(base, inp[1], decaps(base)), fi = fpIndex(base);
      const geo = NG.realize(base, Lo.parts); const used = new Set(); let moved = 0;
      for (const ref of refs) {
        const ci = fi[ref]; if (ci == null) continue; const f = base.fps[ci]; if (f.pads.length !== 2) continue;
        const pw = f.pads.find(pi => base.kind[base.pads[pi].net] !== 'ground' && base.pads[pi].net); if (pw == null) continue;
        const net = base.pads[pw].net;
        let best = -1, bd = Infinity;
        for (let k = 0; k < base.np; k++) {
          if (base.pads[k].net !== net || !base.isIC[base.pads[k].fp] || base.pads[k].fp === ci) continue;
          const d = Math.hypot(geo.padX[k] - geo.fpX[ci], geo.padY[k] - geo.fpY[ci]) + (used.has(k) ? 50 : 0);
          if (d < bd) { bd = d; best = k; }
        }
        if (best < 0) continue; used.add(best);
        const ic = base.pads[best].fp, b = geo.box;
        const icx = (b[4 * ic] + b[4 * ic + 2]) / 2, icy = (b[4 * ic + 1] + b[4 * ic + 3]) / 2;
        const ex = (geo.padX[best] - icx) / Math.max(0.1, b[4 * ic + 2] - b[4 * ic]), ey = (geo.padY[best] - icy) / Math.max(0.1, b[4 * ic + 3] - b[4 * ic + 1]);
        const nx = Math.abs(ex) >= Math.abs(ey) ? Math.sign(ex) || 1 : 0, ny = nx ? 0 : Math.sign(ey) || 1;
        // rotate so the power pad faces the pin
        const P = Lo.parts[ref], vx = geo.padX[pw] - geo.fpX[ci], vy = geo.padY[pw] - geo.fpY[ci];
        const want = Math.atan2(-ny, -nx), have = Math.atan2(vy, vx);
        const drot = Math.round(((want - have) * 180 / Math.PI) / 90) * 90;
        const np = { x: P.x, y: P.y, rot: norm(P.rot + drot) };
        const g2 = NG.realize(base, Object.assign({}, Lo.parts, { [ref]: np }));
        const vx2 = g2.padX[pw] - g2.fpX[ci], vy2 = g2.padY[pw] - g2.fpY[ci], Lv = Math.hypot(vx2, vy2);
        const pinExt = nx ? geo.padHW[best] : geo.padHH[best], capExt = nx ? g2.padHW[pw] : g2.padHH[pw];
        const reach = pinExt + p.dist + capExt + Lv;
        const tx = -ny, ty = nx; // tangent
        const bw = g2.box, cw0 = bw[4 * ci] - g2.fpX[ci], cw1 = bw[4 * ci + 2] - g2.fpX[ci], ch0 = bw[4 * ci + 1] - g2.fpY[ci], ch1 = bw[4 * ci + 3] - g2.fpY[ci];
        let placed = false;
        for (let a = 0; a < 12 && !placed; a++) for (let tt = 0; tt < 9 && !placed; tt++) {
          const tOff = (tt % 2 ? 1 : -1) * Math.ceil(tt / 2) * 0.5, nOff = a * 0.25;
          const x = geo.padX[best] + nx * (reach + nOff) + tx * tOff, y = geo.padY[best] + ny * (reach + nOff) + ty * tOff;
          let hit = false;
          for (let o = 0; o < base.nf && !hit; o++) {
            if (o === ci || geo.side[o] !== geo.side[ci]) continue;
            if (Math.min(x + cw1, b[4 * o + 2]) - Math.max(x + cw0, b[4 * o]) > 0.01 && Math.min(y + ch1, b[4 * o + 3]) - Math.max(y + ch0, b[4 * o + 1]) > 0.01) hit = true;
          }
          if (!hit || (a === 11 && tt === 8)) {
            np.x = x; np.y = y; placed = true;
            b[4 * ci] = x + cw0; b[4 * ci + 2] = x + cw1; b[4 * ci + 1] = y + ch0; b[4 * ci + 3] = y + ch1; geo.fpX[ci] = x; geo.fpY[ci] = y;
          }
        }
        Lo.parts[ref] = np; moved++;
        const icRef = base.fps[ic].ref, IP = Lo.parts[icRef]; Lo.attach[ref] = { to: icRef, dx: np.x - IP.x, dy: np.y - IP.y };
      }
      Lo.summary = moved + ' parts pulled';
      return Lo;
    },
  };

  T.ring = {
    title: 'Ring / Row / Grid', cat: 'place', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'mode', label: 'shape', kind: 'enum', options: ['ring', 'row', 'grid'], def: 'row' },
      { key: 'pitch', label: 'pitch', kind: 'num', min: 0.5, max: 20, step: 0.1, unit: 'mm', def: 2.5 },
      { key: 'angle', label: 'angle', kind: 'num', min: -180, max: 180, step: 1, unit: '°', def: 0, digits: 0 },
      { key: 'anchor', label: 'anchor ref', kind: 'text', def: '' }],
    eval(ctx, inp, p) {
      if (!inp[1]) throw new Error('needs a Selection input');
      const base = ctx.base, Lo = clone(inp[0]), fi = fpIndex(base);
      const refs = [...partsOf(base, inp[1], [])].filter(r => r !== p.anchor && fi[r] != null).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      if (!refs.length) { Lo.summary = 'empty selection'; return Lo; }
      let cx, cy;
      const A = Lo.parts[p.anchor];
      if (A) { cx = A.x; cy = A.y; } else { cx = 0; cy = 0; for (const r of refs) { cx += Lo.parts[r].x; cy += Lo.parts[r].y; } cx /= refs.length; cy /= refs.length; }
      const a0 = p.angle * Math.PI / 180, n = refs.length;
      refs.forEach((r, i) => {
        let x, y;
        if (p.mode === 'ring') { const a = a0 + 2 * Math.PI * i / n; x = cx + p.pitch * Math.cos(a); y = cy + p.pitch * Math.sin(a); }
        else if (p.mode === 'row') { const s = (i - (A ? -1 : (n - 1) / 2)) * p.pitch; x = cx + s * Math.cos(a0); y = cy + s * Math.sin(a0); }
        else { const cols = Math.ceil(Math.sqrt(n)), c = i % cols, rr = Math.floor(i / cols), u = (c - (cols - 1) / 2) * p.pitch, v = (rr - (Math.ceil(n / cols) - 1) / 2) * p.pitch;
          x = cx + u * Math.cos(a0) - v * Math.sin(a0); y = cy + u * Math.sin(a0) + v * Math.cos(a0); }
        Lo.parts[r] = { x, y, rot: Lo.parts[r].rot };
      });
      Lo.summary = n + ' parts in a ' + p.mode;
      return Lo;
    },
  };

  T.edge = {
    title: 'Edge snap', cat: 'place', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'connectors J*' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'edge', label: 'edge', kind: 'enum', options: ['nearest', 'N', 'E', 'S', 'W'], def: 'nearest' },
      { key: 'inset', label: 'inset', kind: 'num', min: -1, max: 5, step: 0.05, unit: 'mm', def: 0 }],
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]), fi = fpIndex(base), bb = base.board.bbox;
      const refs = partsOf(base, inp[1], base.fps.filter(f => /^J\d/.test(f.ref)).map(f => f.ref));
      const geo = NG.realize(base, Lo.parts); let n = 0;
      for (const r of refs) {
        const i = fi[r]; if (i == null) continue; const b = geo.box, P = Object.assign({}, Lo.parts[r]);
        const d = { W: b[4 * i] - bb[0], N: b[4 * i + 1] - bb[1], E: bb[2] - b[4 * i + 2], S: bb[3] - b[4 * i + 3] };
        const e = p.edge === 'nearest' ? Object.keys(d).reduce((a, k) => (d[k] < d[a] ? k : a), 'W') : p.edge;
        if (e === 'W') P.x += bb[0] + p.inset - b[4 * i]; if (e === 'E') P.x += bb[2] - p.inset - b[4 * i + 2];
        if (e === 'N') P.y += bb[1] + p.inset - b[4 * i + 1]; if (e === 'S') P.y += bb[3] - p.inset - b[4 * i + 3];
        Lo.parts[r] = P; Lo.pinned[r] = true; n++;
      }
      Lo.summary = n + ' parts on edge, pinned';
      return Lo;
    },
  };

  T.offset = {
    title: 'Offset', cat: 'place', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'refs below' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'dx', label: 'dx', kind: 'num', min: -30, max: 30, step: 0.05, unit: 'mm', def: 0, sweepRel: 3 },
      { key: 'dy', label: 'dy', kind: 'num', min: -30, max: 30, step: 0.05, unit: 'mm', def: 0, sweepRel: 3 },
      { key: 'rot', label: 'rot', kind: 'enum', options: ['0', '90', '180', '270'], def: '0' },
      { key: 'refs', label: 'refs', kind: 'text', def: '' }],
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]), fi = fpIndex(base);
      const refs = inp[1] ? partsOf(base, inp[1], []) : new Set(p.refs.split(/[\s,]+/).filter(Boolean));
      let n = 0, clamped = 0;
      for (const r of refs) { if (fi[r] == null) continue; const P = Lo.parts[r]; Lo.parts[r] = { x: P.x + p.dx, y: P.y + p.dy, rot: norm(P.rot + (+p.rot)) }; Lo.pinned[r] = true; n++; }
      // keep every offset part's courtyard inside the board outline bbox
      const geo = NG.realize(base, Lo.parts);
      for (const r of refs) { const i = fi[r]; if (i == null) continue; const P = Lo.parts[r], x = P.x, y = P.y; clampInside(base, geo, i, P, 0); if (Math.abs(P.x - x) + Math.abs(P.y - y) > 1e-6) clamped++; }
      Lo.summary = n ? n + ' moved, pinned' + (clamped ? ' · held inside outline' : '') : 'no matching refs';
      return Lo;
    },
  };

  T.relax = {
    title: 'Relax', cat: 'place', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'all unpinned' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'iters', label: 'iterations', kind: 'num', min: 0, max: 200, step: 1, def: 20, digits: 0, sweepMax: 120 },
      { key: 'k', label: 'spring k', kind: 'num', min: 0, max: 1, step: 0.01, def: 0.1 },
      { key: 'clr', label: 'cyd clr', kind: 'num', min: 0, max: 2, step: 0.05, unit: 'mm', def: 0.25 }],
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]), nf = base.nf;
      const movable = new Uint8Array(nf);
      const sel = inp[1] ? partsOf(base, inp[1], []) : null;
      const fix = fpIndex(base), att = [];
      base.fps.forEach((f, i) => { const hasNet = f.pads.some(pi => base.pads[pi].net); movable[i] = (sel ? sel.has(f.ref) : hasNet) && !Lo.pinned[f.ref] ? 1 : 0;
        const a = Lo.attach && Lo.attach[f.ref]; if (a && fix[a.to] != null && movable[i]) { movable[i] = 0; att.push([i, fix[a.to], a.dx, a.dy]); } });
      const host = new Int32Array(nf); for (let i = 0; i < nf; i++) host[i] = i; for (const a of att) host[a[0]] = a[1];
      const nets = routable(base).filter(n => base.kind[n] !== 'power' || true);
      const X = new Float64Array(nf), Y = new Float64Array(nf); base.fps.forEach((f, i) => { X[i] = Lo.parts[f.ref].x; Y[i] = Lo.parts[f.ref].y; });
      const geo = NG.realize(base, Lo.parts);
      const ox = new Float64Array(base.np), oy = new Float64Array(base.np);
      for (let k = 0; k < base.np; k++) { const fi = base.pads[k].fp; ox[k] = geo.padX[k] - X[fi]; oy[k] = geo.padY[k] - Y[fi]; }
      const bw = new Float64Array(4 * nf); for (let i = 0; i < nf; i++) { bw[4 * i] = geo.box[4 * i] - X[i]; bw[4 * i + 1] = geo.box[4 * i + 1] - Y[i]; bw[4 * i + 2] = geo.box[4 * i + 2] - X[i]; bw[4 * i + 3] = geo.box[4 * i + 3] - Y[i]; }
      const netPads = nets.map(n => base.board.nets[n].pads);
      const FX = new Float64Array(nf), FY = new Float64Array(nf), bb = base.board.bbox, c = p.clr;
      for (let it = 0; it < p.iters; it++) {
        FX.fill(0); FY.fill(0);
        for (const pads of netPads) {
          let cx = 0, cy = 0; for (const k of pads) { const fi = base.pads[k].fp; cx += X[fi] + ox[k]; cy += Y[fi] + oy[k]; }
          cx /= pads.length; cy /= pads.length;
          for (const k of pads) { const fi = base.pads[k].fp; FX[fi] += p.k * (cx - X[fi] - ox[k]); FY[fi] += p.k * (cy - Y[fi] - oy[k]); }
        }
        for (const a of att) { FX[a[1]] += FX[a[0]]; FY[a[1]] += FY[a[0]]; }
        for (let i = 0; i < nf; i++) if (movable[i]) {
          const m = Math.hypot(FX[i], FY[i]), s = m > 0.5 ? 0.5 / m : 1; X[i] += FX[i] * s; Y[i] += FY[i] * s;
        }
        for (const a of att) { X[a[0]] = X[a[1]] + a[2]; Y[a[0]] = Y[a[1]] + a[3]; }
        for (let pass = 0; pass < 4; pass++) {
          for (let a = 0; a < nf; a++) for (let b = a + 1; b < nf; b++) {
            const A = host[a], B = host[b];
            if (A === B || (!movable[A] && !movable[B]) || geo.side[a] !== geo.side[b]) continue;
            const ox1 = Math.min(X[a] + bw[4 * a + 2], X[b] + bw[4 * b + 2]) - Math.max(X[a] + bw[4 * a], X[b] + bw[4 * b]) + c;
            const oy1 = Math.min(Y[a] + bw[4 * a + 3], Y[b] + bw[4 * b + 3]) - Math.max(Y[a] + bw[4 * a + 1], Y[b] + bw[4 * b + 1]) + c;
            if (ox1 <= 0 || oy1 <= 0) continue;
            const wa = movable[A] ? (movable[B] ? 0.5 : 1) : 0, wb = movable[B] ? (movable[A] ? 0.5 : 1) : 0;
            if (ox1 < oy1) { const sgn = (X[a] + (bw[4 * a] + bw[4 * a + 2]) / 2) < (X[b] + (bw[4 * b] + bw[4 * b + 2]) / 2) ? -1 : 1; X[A] += sgn * ox1 * wa; X[B] -= sgn * ox1 * wb; }
            else { const sgn = (Y[a] + (bw[4 * a + 1] + bw[4 * a + 3]) / 2) < (Y[b] + (bw[4 * b + 1] + bw[4 * b + 3]) / 2) ? -1 : 1; Y[A] += sgn * oy1 * wa; Y[B] -= sgn * oy1 * wb; }
            for (const q of att) if (q[1] === A || q[1] === B) { X[q[0]] = X[q[1]] + q[2]; Y[q[0]] = Y[q[1]] + q[3]; }
          }
          for (const a of att) { X[a[0]] = X[a[1]] + a[2]; Y[a[0]] = Y[a[1]] + a[3]; }
          for (let i = 0; i < nf; i++) if (movable[i]) {
            X[i] = Math.min(Math.max(X[i], bb[0] + 0.3 - bw[4 * i]), bb[2] - 0.3 - bw[4 * i + 2]);
            Y[i] = Math.min(Math.max(Y[i], bb[1] + 0.3 - bw[4 * i + 1]), bb[3] - 0.3 - bw[4 * i + 3]);
          }
        }
      }
      for (const a of att) { X[a[0]] = X[a[1]] + a[2]; Y[a[0]] = Y[a[1]] + a[3]; movable[a[0]] = 1; }
      let n = 0; base.fps.forEach((f, i) => { if (movable[i]) { Lo.parts[f.ref] = { x: X[i], y: Y[i], rot: Lo.parts[f.ref].rot }; n++; } });
      Lo.summary = n + ' parts relaxed';
      return Lo;
    },
  };

  /** IPC-2221 external layer: A = (I / (0.048 dT^0.44))^(1/0.725) mil², 1 oz = 1.378 mil thick */
  NG.ipcWidth = (I, dT) => Math.pow(I / (0.048 * Math.pow(dT, 0.44)), 1 / 0.725) / 1.378 * 0.0254;
  T.width = {
    title: 'Width from current', cat: 'route', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'all nets' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'dT', label: 'ΔT', kind: 'num', min: 1, max: 100, step: 1, unit: '°C', def: 10, digits: 0, sweepMax: 60 }],
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]), nets = netsOf(base, inp[1], routable(base));
      const wmin = base.board.rules.track_min || 0.15; let wmax = 0, maxNet = '';
      for (const n of nets) { const I = (base.board.nets[n].intent || {}).amps || 0.01; const w = Math.max(wmin, NG.ipcWidth(I, p.dT)); Lo.widths[n] = w; if (w > wmax) { wmax = w; maxNet = base.board.nets[n].name; } }
      Lo.summary = nets.size + ' nets · widest ' + maxNet + ' ' + wmax.toFixed(2) + ' mm';
      return Lo;
    },
  };

  T.route = {
    title: 'Route', cat: 'route', inputs: [{ name: 'Layout', type: L }, { name: 'Selection', type: S, opt: 'all but GND' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'order', label: 'order', kind: 'enum', options: ['shortest first', 'longest first', 'power first'], def: 'power first' },
      { key: 'grid', label: 'grid', kind: 'num', min: 0.1, max: 1, step: 0.05, unit: 'mm', def: 0.25 },
      { key: 'clr', label: 'clr', kind: 'num', min: 0.1, max: 0.6, step: 0.01, unit: 'mm', def: 0.2 },
      { key: 'via', label: 'via cost', kind: 'num', min: 0, max: 20, step: 0.1, unit: 'mm', def: 3 },
      { key: 'bend', label: 'bend', kind: 'num', min: 0, max: 2, step: 0.01, unit: 'mm', def: 0.1 }],
    quality: true,
    eval(ctx, inp, p) {
      const base = ctx.base, Lo = clone(inp[0]); Lo.routes = null;
      const want = netsOf(base, inp[1], routable(base));
      const nets = routable(base).filter(n => want.has(n));
      const geo = NG.realize(base, Lo.parts);
      const mst = {}; for (const n of nets) mst[n] = LAB.ratsnestLength(mstOf(base, geo, n));
      if (p.order === 'shortest first') nets.sort((a, b) => mst[a] - mst[b]);
      else if (p.order === 'longest first') nets.sort((a, b) => mst[b] - mst[a]);
      else nets.sort((a, b) => (base.kind[b] === 'power') - (base.kind[a] === 'power') || mst[a] - mst[b]);
      const nc = base.board.netclasses.Default || {};
      // coarsen while scrubbing only when a full-grid route is too slow to keep up (big boards); qwiic routes at full grid
      const slow = (base._routeMs || 0) > 30, grid = ctx.coarse && slow && p.grid < 0.3 ? p.grid * 2 : p.grid;
      const opt = { nets, width: Lo.widths, defWidth: nc.track || base.board.rules.track || 0.25, grid, clearance: p.clr,
        viaCost: p.via, bendCost: p.bend, viaD: nc.via || 0.6, viaDrill: nc.via_drill || 0.3, align: base.icPads, budgetMs: ctx.coarse ? 70 : 0 };
      let r = NG.route(base.board, geo, opt), passes = 1, ms = r.ms;
      // rip-up and retry: failed nets go first, keep the better pass (fewer unrouted, then shorter)
      let order = nets;
      while (r.failed.size && r.failed.size <= 6 && passes < (ctx.coarse ? 1 : 3)) {
        order = [...r.failed].concat(order.filter(n => !r.failed.has(n)));
        const r2 = NG.route(base.board, geo, Object.assign({}, opt, { nets: order })); passes++; ms += r2.ms;
        const len = x => x.routes.reduce((a, q) => a + q.pts.length, 0);
        if (r2.failed.size < r.failed.size || (r2.failed.size === r.failed.size && len(r2) < len(r))) r = r2;
      }
      r.ms = ms; r.passes = passes; if (grid === p.grid) base._routeMs = r.ms / passes;
      r.routedNets = new Set(nets.filter(n => !r.failed.has(n) && !r.skipped.has(n)));
      Lo.routes = r;
      Lo.summary = `${r.routedNets.size}/${nets.length} nets · ${r.vias.length} vias · ${grid.toFixed(2)} mm grid · ${passes} pass${passes > 1 ? 'es' : ''}${r.skipped.size ? ' · ' + r.skipped.size + ' over time budget' : ''}`;
      return Lo;
    },
  };
  function mstOf(base, geo, n) {
    const P = base.board.nets[n].pads, m = P.length, inT = new Uint8Array(m), best = new Float64Array(m).fill(Infinity), from = new Int32Array(m).fill(-1), out = [];
    best[0] = 0;
    for (let it = 0; it < m; it++) {
      let u = -1; for (let i = 0; i < m; i++) if (!inT[i] && (u < 0 || best[i] < best[u])) u = i;
      inT[u] = 1;
      if (from[u] >= 0) out.push({ net: n, ax: geo.padX[P[from[u]]], ay: geo.padY[P[from[u]]], bx: geo.padX[P[u]], by: geo.padY[P[u]], len: best[u] });
      for (let i = 0; i < m; i++) if (!inT[i]) { const d = Math.hypot(geo.padX[P[i]] - geo.padX[P[u]], geo.padY[P[i]] - geo.padY[P[u]]); if (d < best[i]) { best[i] = d; from[i] = u; } }
    }
    return out;
  }
  NG.mstOf = mstOf;

  T.mix = {
    title: 'Mix', cat: 'place', inputs: [{ name: 'A', type: L }, { name: 'B', type: L }, { name: 'Factor', type: N, opt: 'field' }], outputs: [{ name: 'Layout', type: L }],
    params: [{ key: 'f', label: 'factor', kind: 'num', min: 0, max: 1, step: 0.01, def: 0.5, sock: 2 }],
    eval(ctx, inp, p) {
      if (!inp[1]) throw new Error('needs Layout B');
      const f = inp[2] != null ? Math.min(1, Math.max(0, inp[2])) : p.f, A = inp[0], B = inp[1], Lo = clone(A);
      for (const r in A.parts) { const a = A.parts[r], b = B.parts[r] || a; Lo.parts[r] = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, rot: f < 0.5 ? a.rot : b.rot }; }
      Object.assign(Lo.pinned, B.pinned); Object.assign(Lo.widths, f < 0.5 ? {} : B.widths);
      Lo.summary = 'factor ' + f.toFixed(2) + ' · routes dropped';
      return Lo;
    },
  };

  T.value = {
    title: 'Value', cat: 'input', inputs: [], outputs: [{ name: 'Number', type: N }],
    params: [{ key: 'v', label: 'value', kind: 'num', min: 0, max: 1, step: 0.01, def: 0.5 }],
    eval(ctx, inp, p) { return p.v; },
  };

  T.output = {
    title: 'Output', cat: 'output', inputs: [{ name: 'Layout', type: L }], outputs: [], params: [],
    eval(ctx, inp) { return inp[0]; },
  };

  NG.ADD_ORDER = ['selParts', 'selNets', 'pull', 'edge', 'offset', 'relax', 'ring', 'mix', 'width', 'route', 'value', 'board', 'output'];

  // ---------- graph ----------
  NG.newNode = function (graph, type, x, y, params) {
    const def = T[type], p = {}; for (const q of def.params) p[q.key] = q.def;
    const n = { id: graph.next++, type, x, y, params: Object.assign(p, params || {}), inputs: def.inputs.map(() => null), st: {} };
    graph.nodes.push(n); return n;
  };
  NG.byId = (graph, id) => graph.nodes.find(n => n.id === id);
  NG.link = (graph, to, idx, from) => { to.inputs[idx] = { node: from.id, out: 0 }; };

  NG.defaultGraph = function () {
    // 160 px nodes on a 210 px pitch (50 px gutters) so the wires read as wires; Width + Output on a second row
    const g = { nodes: [], next: 1 };
    const board = NG.newNode(g, 'board', 8, 8);
    const caps = NG.newNode(g, 'selParts', 8, 170, { mode: 'decoupling caps' });
    const pull = NG.newNode(g, 'pull', 218, 8);
    const conn = NG.newNode(g, 'selParts', 218, 200, { mode: 'ref prefix', text: 'J' });
    const edge = NG.newNode(g, 'edge', 428, 8);
    const relax = NG.newNode(g, 'relax', 638, 8);
    const width = NG.newNode(g, 'width', 638, 212);
    const route = NG.newNode(g, 'route', 848, 8);
    const out = NG.newNode(g, 'output', 848, 262);
    NG.link(g, pull, 0, board); NG.link(g, pull, 1, caps);
    NG.link(g, edge, 0, pull); NG.link(g, edge, 1, conn);
    NG.link(g, relax, 0, edge);
    NG.link(g, width, 0, relax);
    NG.link(g, route, 0, width);
    NG.link(g, out, 0, route);
    return g;
  };

  /** true if `from` depends (transitively) on `to` — linking to <- from would make a cycle */
  NG.wouldCycle = function (graph, from, to) {
    if (from.id === to.id) return true;
    const stack = [from], seen = new Set();
    while (stack.length) {
      const n = stack.pop(); if (seen.has(n.id)) continue; seen.add(n.id);
      for (const l of n.inputs) if (l) { if (l.node === to.id) return true; const s = NG.byId(graph, l.node); if (s) stack.push(s); }
    }
    return false;
  };

  let VER = 0;
  /**
   * Pull-evaluate from the Output node. Memoized per node on (params, input versions, board, coarse flag for Route).
   * Sets node.st = {ok, err, wait, ms, summary, used}. Returns {ok, layout, errNode}.
   */
  NG.evaluate = function (graph, ctx) {
    for (const n of graph.nodes) { n.st.used = false; }
    const out = graph.nodes.find(n => n.type === 'output');
    if (!out) return { ok: false, err: 'no Output node' };
    const visiting = new Set();
    let errNode = null;
    function ev(n) {
      if (n._evGen === ctx.gen) return n._res;
      if (visiting.has(n.id)) throw new Error('cycle');
      visiting.add(n.id);
      const def = T[n.type]; n.st.used = true;
      const vals = [], vers = []; let res = null;
      for (let i = 0; i < def.inputs.length; i++) {
        const l = n.inputs[i], src = l && NG.byId(graph, l.node);
        if (!src) {
          if (l) n.inputs[i] = null;
          if (!def.inputs[i].opt && !res) { res = { ok: false }; n.st = { used: true, ok: false, err: 'needs a ' + def.inputs[i].type + ' input (' + def.inputs[i].name + ')' }; errNode = errNode || n; }
          vals.push(null); vers.push(0); continue;
        }
        const r = ev(src);
        if (!r.ok && !res) { res = { ok: false }; n.st = { used: true, ok: false, wait: true }; }
        vals.push(r.value); vers.push(r.ver);
      }
      if (!res) {
        const key = JSON.stringify(n.params) + '|' + vers.join(',') + '|' + ctx.boardKey + '|' + (def.quality ? (ctx.coarse ? 'c' : 'f') : '');
        if (n._key === key && n._val !== undefined) { res = { ok: true, value: n._val, ver: n._ver }; n.st.ok = true; n.st.err = null; n.st.wait = false; n.st.cached = true; }
        else {
          const t0 = performance.now();
          try {
            const v = def.eval(ctx, vals, n.params);
            n._val = v; n._key = key; n._ver = ++VER;
            res = { ok: true, value: v, ver: n._ver };
            n.st = { used: true, ok: true, ms: performance.now() - t0, summary: v && v.summary, cached: false };
          } catch (e) {
            n._key = null; n._val = undefined; res = { ok: false };
            n.st = { used: true, ok: false, err: e.message || String(e) }; errNode = errNode || n;
          }
        }
      }
      visiting.delete(n.id); n._evGen = ctx.gen; n._res = res;
      return res;
    }
    const r = ev(out);
    return r.ok ? { ok: true, layout: r.value } : { ok: false, errNode };
  };
})();
