// Editable-trace graph for demo 11: joins coincident track ends of the same net on one layer into shared vertices.
(function () {
  'use strict';
  const C = window.C11 = window.C11 || {};
  const G = LAB.geom;

  /** build {verts:[{x,y,net,pinned,segs:[]}], segs:[{t,a,b}]} for tracks on layer */
  C.buildGraph = function (board, layer) {
    const verts = [], segs = [], map = new Map();
    const key = (net, x, y) => net + '|' + Math.round(x * 1000) + '|' + Math.round(y * 1000);
    const pinnedAt = (net, x, y) => {
      for (const v of board.vias) if (v.net === net && Math.hypot(x - v.x, y - v.y) <= v.d / 2 + 1e-3) return true;
      for (const p of board.pads) {
        if (p.net !== net || !p.layers.includes(layer)) continue;
        if (Math.abs(x - p.x) > p.w + p.h || Math.abs(y - p.y) > p.w + p.h) continue;
        if (p.poly.length ? G.pointInPoly(x, y, p.poly) : Math.hypot(x - p.x, y - p.y) <= Math.max(p.w, p.h) / 2) return true;
      }
      return false;
    };
    const vert = (net, x, y) => {
      const k = key(net, x, y); let i = map.get(k);
      if (i == null) { i = verts.length; map.set(k, i); verts.push({ x, y, net, pinned: pinnedAt(net, x, y), segs: [] }); }
      return i;
    };
    for (const t of board.tracks) {
      if (t.layer !== layer) continue;
      const s = { t, a: vert(t.net, t.x1, t.y1), b: vert(t.net, t.x2, t.y2) };
      segs.push(s); verts[s.a].segs.push(s); verts[s.b].segs.push(s);
    }
    return { verts, segs };
  };

  /** write vertex positions back into the tracks that touch vertex vi */
  C.syncVert = function (g, vi) {
    const v = g.verts[vi];
    for (const s of v.segs) { if (s.a === vi) { s.t.x1 = v.x; s.t.y1 = v.y; } if (s.b === vi) { s.t.x2 = v.x; s.t.y2 = v.y; } }
  };

  C.hitVert = function (g, x, y, tol, pred) {
    let best = -1, bd = tol;
    g.verts.forEach((v, i) => { if (pred && !pred(v)) return; const d = Math.hypot(v.x - x, v.y - y); if (d <= bd) { bd = d; best = i; } });
    return best;
  };
  C.hitSeg = function (g, x, y, tol) {
    let best = null, bd = Infinity;
    for (const s of g.segs) {
      const d = G.distPointSeg(x, y, s.t.x1, s.t.y1, s.t.x2, s.t.y2);
      if (d <= tol + s.t.w / 2 && d < bd) { bd = d; best = s; }
    }
    return best;
  };

  /** split segment s at its point nearest (x,y); returns new vertex index */
  C.split = function (board, g, s, x, y) {
    const q = G.pointSeg(x, y, s.t.x1, s.t.y1, s.t.x2, s.t.y2), t = s.t;
    const nt = Object.assign({}, t, { x1: q.x, y1: q.y });
    t.x2 = q.x; t.y2 = q.y;
    board.tracks.splice(board.tracks.indexOf(t) + 1, 0, nt);
  };

  /** delete a free vertex of degree 2 by merging its two segments; true if done */
  C.dissolve = function (board, g, vi) {
    const v = g.verts[vi]; if (v.pinned || v.segs.length !== 2) return false;
    const [s1, s2] = v.segs;
    const far = s2.a === vi ? [s2.t.x2, s2.t.y2] : [s2.t.x1, s2.t.y1];
    if (s1.a === vi) { s1.t.x1 = far[0]; s1.t.y1 = far[1]; } else { s1.t.x2 = far[0]; s1.t.y2 = far[1]; }
    board.tracks.splice(board.tracks.indexOf(s2.t), 1);
    return true;
  };
})();
