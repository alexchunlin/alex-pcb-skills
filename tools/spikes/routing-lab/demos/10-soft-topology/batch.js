// node batch.js [board] [seeds] [key=value ...]   - calibrate the checker on the shipped routing, then run the schedule for N seeds
global.window = global; window.LAB_BOARDS = {};
const path = require('path'), SOFT = require('./solver.js');
const name = process.argv[2] || 'qwiic', nSeeds = +(process.argv[3] || 20), opts = {};
for (const a of process.argv.slice(4)) { const [k, v] = a.split('='); opts[k] = +v; }
require(path.join(__dirname, '../../kit/boards', name + '.js'));
const board = window.LAB_BOARDS[name];
const cal = SOFT.check(SOFT.shippedGeom(board), board, {});
console.log(name, 'checker on the shipped routing:', cal.count, 'violations', JSON.stringify(cal.byKind), 'worst gap', cal.worst);
if (process.env.CAL) { for (const f of cal.list) console.log('  ', f.kind, f.a, f.b, f.gap.toFixed(3), f.x.toFixed(2), f.y.toFixed(2)); }
const m0 = SOFT.build(board, opts);
console.log('connections', m0.conns.length, 'nets', m0.nets.size, 'particles', m0.chains.reduce((s, c) => s + c.n, 0), 'shipped', m0.shipped.len.toFixed(1), 'mm', m0.shipped.vias, 'vias', 'crossings at start', JSON.stringify(SOFT.crossings(m0)));
const res = []; const t0 = Date.now();
for (let s = 1; s <= nSeeds; s++) {
  const run = SOFT.Run(board, s, opts); while (!run.advance(500)); res.push(run.res);
  if (!process.env.QUIET) console.log(' seed', s, run.res.legal ? 'LEGAL' : 'illegal', 'viol', run.res.violations, JSON.stringify(run.res.byKind), 'cross', run.res.crossings, 'len', run.res.length.toFixed(1), 'vias', run.res.vias, 'last topo change h', run.res.lastChangeH.toFixed(2));
}
const sc = SOFT.score(res);
console.log(JSON.stringify(sc), 'time/run', ((Date.now() - t0) / nSeeds / 1000).toFixed(2), 's');
