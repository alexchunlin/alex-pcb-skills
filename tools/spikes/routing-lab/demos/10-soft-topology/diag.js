global.window = global; window.LAB_BOARDS = {};
const path = require('path'), SOFT = require('./solver.js');
const name = process.argv[2] || 'qwiic', seed = +(process.argv[3] || 1), opts = {};
for (const a of process.argv.slice(4)) { const [k, v] = a.split('='); opts[k] = +v; }
require(path.join(__dirname, '../../kit/boards', name + '.js'));
const b = window.LAB_BOARDS[name];
const run = SOFT.Run(b, seed, opts); while (!run.advance(500));
const r = SOFT.measure(run.m);
console.log(JSON.stringify(run.res));
for (const f of r.list) { let s = f.kind + ' ' + f.a + ' ' + f.b + ' gap ' + f.gap.toFixed(3) + ' @' + f.x.toFixed(2) + ',' + f.y.toFixed(2);
  for (const id of [f.a, f.b]) { if (id[0] === 'p') { const p = b.pads[+id.slice(1)]; s += '  [' + p.ref + '.' + p.num + ' ' + b.nets[p.net].name + ' ' + p.w + 'x' + p.h + ']'; } if (id[0] === 'c') { const ch = run.m.chains[+id.slice(1).split('.')[0]]; s += '  [' + b.nets[ch.net].name + ' ' + b.pads[ch.a].ref + '.' + b.pads[ch.a].num + '-' + b.pads[ch.b].ref + '.' + b.pads[ch.b].num + ']'; } }
  console.log(s); }
