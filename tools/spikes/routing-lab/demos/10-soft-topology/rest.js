// node rest.js  - rest test. (1) fresh ghosts at h = 0, T = 0. (2) after a full run, keep stepping at h = 1, T = 0 (what the page does while a hand holds a ghost).
// Reports the largest per-step particle move, mm, in windows of 150 steps, and how often chains changed particle count.
global.window = global; window.LAB_BOARDS = {};
const SOFT = require('./solver.js'); require('../../kit/boards/qwiic.js'); const b = window.LAB_BOARDS.qwiic;
function snap(m) { const a = []; for (const ch of m.chains) for (let i = 0; i < ch.n; i++) a.push(ch.x[i], ch.y[i], ch.z[i]); return a; }
for (const mode of ['after a run, h=1', 'fresh, h=0']) {
  let m, rng = SOFT.rng(5), h;
  if (mode[0] === 'a') { const run = SOFT.Run(b, 1, {}); while (!run.advance(500)); m = run.m; h = 1; } else { m = SOFT.build(b, {}); h = 0; }
  const out = []; let mx = 0, resamples = 0;
  for (let k = 0; k < 900; k++) {
    const p = snap(m); SOFT.step(m, h, 0, rng); const q = snap(m);
    if (p.length !== q.length) resamples++; else for (let i = 0; i < p.length; i++) mx = Math.max(mx, Math.abs(p[i] - q[i]));
    if (k % 150 === 149) { out.push(mx.toExponential(1)); mx = 0; }
  }
  console.log(mode, '| max per-step move, mm, per 150-step window:', out.join(' '), '| particle-count changes:', resamples, '| violations', SOFT.measure(m).violations);
}
