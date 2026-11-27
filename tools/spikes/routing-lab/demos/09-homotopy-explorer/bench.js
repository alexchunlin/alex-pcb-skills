// node bench.js [board] : solver timing and shipped-rank tally, no browser
global.window = global;
const K = __dirname + '/../../kit/';
for (const b of ['qwiic', 'esp32s3', 'motor']) require(K + 'boards/' + b + '.js');
global.getComputedStyle = () => ({ getPropertyValue: () => '' });
require(K + 'lab.js'); require('./homotopy.js');
const name = process.argv[2] || 'qwiic', board = LAB.loadBoard(name);
const opt = { w: board.rules.track, clr: board.rules.clearance, tmin: board.rules.track_min };
let t0 = Date.now(); const C = HOMO.build(board, opt); console.log(name, 'build', Date.now() - t0, 'ms', 'verts', C.verts.length, 'tris', C.T);
const conns = HOMO.connections(board);
const st = {}; conns.forEach(c => st[c.shipped.status] = (st[c.shipped.status] || 0) + 1); console.log('connections', conns.length, JSON.stringify(st));
const segs = HOMO.crossSegs(board, []);
let cN = 0, cT5 = 0, N = 0, top5 = 0, M = 0, notFound = 0, nofit = 0, counts = [], tt = 0; const rows = [];
for (const c of conns) {
  if (c.shipped.status !== 'ok') continue;
  const o = { w: c.shipped.w || opt.w, fid: { spacing: 0.25, maxIter: 300, tol: 0.001 }, segs, maxClasses: 60, cap: 20000 };
  const t1 = Date.now(); const g = HOMO.solve(C, c, o); while (!g.next().done); const dt = Date.now() - t1; tt += dt;
  const r = o.out; M++;
  counts.push(r.classes.length);
  const sc = r.shippedClass; let tag;
  if (!sc) { notFound++; tag = 'not found d=' + r.shippedDist.toFixed(3); } else if (!sc.fits) { nofit++; tag = 'no-fit'; } else { tag = 'lenRank ' + sc.lenRank + ' costRank ' + sc.rank; if (sc.rank === 1) cN++; if (sc.rank <= 5) cT5++; if (sc.lenRank === 1) N++; if (sc.lenRank <= 5) top5++; }
  const A = board.pads[c.pa], B = board.pads[c.pb]; tag += ' groups=' + r.groups.length;
  rows.push(`${board.nets[c.net].name.padEnd(12)} ${A.ref}.${A.num}-${B.ref}.${B.num} d=${Math.hypot(A.x-B.x,A.y-B.y).toFixed(1)} sleeves=${r.en.sleeves.length} classes=${r.classes.length} merged=${r.merged} cap=${r.en.capHit} exp=${r.en.expansions} ${dt}ms ship=${r.shippedLen.toFixed(1)} tight best=${r.classes[0] && r.classes.filter(x=>x.fits).sort((a,b)=>a.len-b.len)[0]?.len.toFixed(2)} ${tag}`);
}
rows.forEach(r => console.log(' ', r));
console.log(`TALLY ${name}: shortest ${N} of ${M}; top5 ${top5}; by cost first ${cN} top5 ${cT5}; matched-but-no-fit ${nofit}; not found ${notFound}; classes median ${counts.sort((a,b)=>a-b)[counts.length>>1]} max ${Math.max(...counts)}; total ${tt} ms`);
