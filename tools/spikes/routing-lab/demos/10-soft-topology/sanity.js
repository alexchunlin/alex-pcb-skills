// node sanity.js [key=value ...]  - one crossing pair in free space: does the anneal resolve it?
const SOFT = require('./solver.js'); const opts = {};
for (const a of process.argv.slice(2)) { const [k, v] = a.split('='); opts[k] = +v; }
function pad(i, x, y, net) { const h = 0.5; return { fp: i, ref: 'P' + i, num: '1', net, shape: 'rectangle', w: 1, h: 1, x, y, rot: 0, layers: ['F.Cu'], drill: 0, poly: [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]] }; }
const board = { name: 'x', bbox: [0, 0, 20, 20], outline: [[0, 0], [20, 0], [20, 20], [0, 20]], outline_holes: [], rules: { clearance: 0.2, track: 0.25, via_min: 0.6 },
  nets: [{ id: 0, name: '', pads: [] }, { id: 1, name: 'A', pads: [0, 1] }, { id: 2, name: 'B', pads: [2, 3] }], pads: [pad(0, 5, 5, 1), pad(1, 15, 15, 1), pad(2, 5, 15, 2), pad(3, 15, 6, 2)], tracks: [], vias: [], zones: [], footprints: [] };
let legal = 0; const n = 10, out = [];
for (let s = 1; s <= n; s++) { const run = SOFT.Run(board, s, opts); while (!run.advance(500)); const r = run.res; if (r.legal) legal++; out.push(`${r.legal ? 'L' : 'x' + r.violations}/c${r.crossings}/v${r.vias}/${r.length.toFixed(0)}mm`); }
console.log('free-space crossing pair: legal', legal, 'of', n, out.join(' '));
