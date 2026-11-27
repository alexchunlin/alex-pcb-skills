// node hands.js  - stability with a hand in the loop: drag one ghost in fast circles through the whole anneal, check nothing explodes
global.window = global; window.LAB_BOARDS = {};
const SOFT = require('./solver.js'); require('../../kit/boards/qwiic.js'); const b = window.LAB_BOARDS.qwiic;
const m = SOFT.build(b, {}), P = m.P, rng = SOFT.rng(3), total = Math.round(P.duration / P.dt);
let worst = 0, bad = 0, maxN = 0;
for (let k = 0; k < total; k++) {
  const s = SOFT.schedule(P, k * P.dt), c = (k / 600 | 0) % m.chains.length, ch = m.chains[c];
  if (k % 600 === 0) m.grab = { c, i: ch.n >> 1, x: ch.x[ch.n >> 1], y: ch.y[ch.n >> 1] };
  if (k % 600 === 450) m.grab = null;
  if (m.grab) { const a = k * 0.05; m.grab.x = 112.7 + 9 * Math.cos(a); m.grab.y = 112.7 + 9 * Math.sin(a); }   // about 135 mm/s
  SOFT.step(m, s.h, s.T, rng);
  for (const q of m.chains) { maxN = Math.max(maxN, q.n); for (let i = 0; i < q.n; i++) { if (!isFinite(q.x[i] + q.y[i] + q.z[i])) bad++; worst = Math.max(worst, Math.abs(q.x[i] - 112.7), Math.abs(q.y[i] - 112.7)); } }
}
SOFT.finish(m); const r = SOFT.measure(m);
console.log('non-finite values:', bad, '| farthest particle from board centre:', worst.toFixed(1), 'mm (board half-width 12.7) | longest chain:', maxN, 'particles | end: violations', r.violations, 'length', r.length.toFixed(1), 'mm');
