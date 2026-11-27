// Synthetic 8-bit MCU-to-memory scene for demo 17. Not a real board: built here so length matching can be judged on a clean bus.
(function () {
  'use strict';
  const pads = [], fps = [], nets = [{ id: 0, name: '', class: 'Default', pads: [], intent: { kind: 'nc', amps: 0 } }];
  function rect(x, y, w, h) { return [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]; }
  function fp(ref, value, x0, y0, x1, y1) {
    const f = { ref, value, lib: 'synthetic', x: (x0 + x1) / 2, y: (y0 + y1) / 2, rot: 0, side: 'F', courtyard: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], bbox: [x0, y0, x1, y1], pads: [] };
    fps.push(f); return fps.length - 1;
  }
  function pad(fi, num, net, x, y, w, h) {
    const f = fps[fi];
    pads.push({ fp: fi, ref: f.ref, num: String(num), net, shape: 'rectangle', w, h, x, y, rot: 0, layers: ['F.Cu'], drill: 0, poly: rect(x, y, w, h), dx: x - f.x, dy: y - f.y });
    f.pads.push(pads.length - 1); if (net) nets[net].pads.push(pads.length - 1);
  }
  for (let i = 0; i < 8; i++) nets.push({ id: i + 1, name: 'D' + i, class: 'Default', pads: [], intent: { kind: 'signal', amps: 0.01, heuristic: true } });
  nets.push({ id: 9, name: 'GND', class: 'Default', pads: [], intent: { kind: 'ground', amps: 0.5, heuristic: true } });
  nets.push({ id: 10, name: '+3V3', class: 'Default', pads: [], intent: { kind: 'power', amps: 0.3, heuristic: true } });
  // MCU, data pins down its right side at 0.5 mm pitch
  const u1 = fp('U1', '8-bit MCU', 104, 108, 114, 124);
  for (let i = 0; i < 8; i++) pad(u1, 20 + i, i + 1, 114.6, 112.25 + i * 0.5, 1.2, 0.28);
  pad(u1, 28, 9, 114.6, 116.5, 1.2, 0.28); pad(u1, 29, 10, 114.6, 117, 1.2, 0.28);
  // memory, data pins along its top edge at 0.65 mm pitch
  const u2 = fp('U2', 'SRAM 8-bit', 136, 126, 150, 136);
  for (let i = 0; i < 8; i++) pad(u2, 1 + i, 8 - i, 138.7 + i * 0.65, 125.4, 0.35, 1.2);
  // decoupling cap and a test point that sit near the obvious straight path
  const c1 = fp('C1', '100nF', 124.4, 116.6, 126.6, 118.0);
  pad(c1, 1, 10, 125.0, 117.3, 0.6, 0.9); pad(c1, 2, 9, 126.0, 117.3, 0.6, 0.9);
  const tp = fp('TP1', 'TP', 131.0, 109.0, 133.0, 111.0);
  pad(tp, 1, 9, 132.0, 110.0, 1.4, 1.4);
  const outline = [[100, 100], [160, 100], [160, 140], [100, 140]];
  window.LAB_BOARDS = window.LAB_BOARDS || {};
  window.LAB_BOARDS['synthetic-8bit'] = {
    name: 'synthetic-8bit', file: '(synthetic, built in synthetic.js)', units: 'mm', kicad: '', thickness: 1.6,
    bbox: [100, 100, 160, 140], outline, outline_holes: [], layers: ['F.Cu', 'B.Cu'],
    stackup: [{ name: 'F.Cu', type: 'copper', thickness: 0.035 }, { name: 'core', type: 'core', thickness: 1.5, er: 4.5 }, { name: 'B.Cu', type: 'copper', thickness: 0.035 }],
    rules: { clearance: 0.15, track: 0.2, track_min: 0.15, via_min: 0.6, drill_min: 0.3, hole_clearance: 0.3 },
    netclasses: { Default: { clearance: 0.15, track: 0.2, via: 0.6, via_drill: 0.3 } },
    nets, footprints: fps, pads, tracks: [], vias: [], zones: [],
  };
})();
