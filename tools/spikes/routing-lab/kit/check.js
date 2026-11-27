// Headless check for one routing-lab page. Drives Playwright's cached Chromium over the DevTools protocol with
// node's built-in fetch and WebSocket (node >= 22), so there is no npm dependency. See check.sh for usage.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');

const args = process.argv.slice(2);
const opt = { drags: [], wait: 1500, w: 1400, h: 900, expect: null, page: 'index.html', shot: null };
let target = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--drag') opt.drags.push({ kind: 'px', v: args[++i] });
  else if (a === '--drag-fp') opt.drags.push({ kind: 'fp', v: args[++i] });
  else if (a === '--drag-mm') opt.drags.push({ kind: 'mm', v: args[++i] });
  else if (a === '--expect-change') opt.expect = args[++i];
  else if (a === '--wait') opt.wait = +args[++i];
  else if (a === '--size') { const [w, h] = args[++i].split('x').map(Number); opt.w = w; opt.h = h; }
  else if (a === '--page') opt.page = args[++i];
  else if (a === '--shot') opt.shot = args[++i];
  else if (a === '--eval') opt.evalAfter = args[++i];
  else target = a;
}
if (!target) { console.error('usage: check.sh <demo dir> [--drag-fp REF:dx,dy] [--drag x1,y1,x2,y2] [--drag-mm x1,y1,x2,y2] [--expect-change "#tile-len"] [--wait ms] [--page file.html] [--shot out.png]'); process.exit(2); }
const lab = path.resolve(__dirname, '..');
const dir = path.resolve(target);
const file = fs.statSync(dir).isDirectory() ? path.join(dir, opt.page) : dir;
const name = fs.statSync(dir).isDirectory() ? path.basename(dir) : path.basename(dir, '.html');
const shot = opt.shot || path.join(lab, 'shots', (name === 'template' ? '00-template' : name) + '.png');

function findChrome() {
  const base = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).filter(d => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) for (const sub of ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome']) {
    const p = path.join(base, d, sub); if (fs.existsSync(p)) return p;
  }
  throw new Error('no Playwright chromium under ' + base);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const port = 9200 + Math.floor(Math.random() * 700);
  const udd = fs.mkdtempSync(path.join(os.tmpdir(), 'labcheck-'));
  const proc = spawn(findChrome(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
    '--remote-debugging-port=' + port, '--user-data-dir=' + udd, `--window-size=${opt.w},${opt.h}`, 'about:blank'], { stdio: 'ignore' });
  const fail = [], info = [];
  let ok = false;
  try {
    let t;
    for (let i = 0; i < 75; i++) { try { t = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (t.find(x => x.type === 'page')) break; } catch (e) { } await sleep(200); }
    const ws = new WebSocket(t.find(x => x.type === 'page').webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let id = 0; const pend = {};
    ws.onmessage = m => {
      const d = JSON.parse(m.data);
      if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; }
      if (d.method === 'Runtime.consoleAPICalled') {
        const txt = d.params.args.map(a => a.value !== undefined ? a.value : a.description).join(' ');
        if (d.params.type === 'error' || d.params.type === 'assert') fail.push('console.error: ' + txt); else info.push('console.' + d.params.type + ': ' + txt);
      }
      if (d.method === 'Runtime.exceptionThrown') { const e = d.params.exceptionDetails; fail.push('page error: ' + ((e.exception && e.exception.description) || e.text) + ' @' + (e.url || '') + ':' + e.lineNumber); }
      if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') {
        const e = d.params.entry;
        if (/fonts\.(googleapis|gstatic)\.com/.test(e.url || '')) info.push('ignored (font offline): ' + e.text);
        else fail.push('log.error: ' + e.text + ' ' + (e.url || ''));
      }
    };
    const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
    const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined; };
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: opt.w, height: opt.h, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: 'file://' + file });
    await sleep(opt.wait);
    const readouts = () => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(opt.expect || '.ax-value')})].map(e => e.textContent.trim()))`);
    const before = await readouts();
    const mouse = (type, x, y, buttons) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, pointerType: 'mouse' });
    for (const d of opt.drags) {
      let x1, y1, x2, y2;
      if (d.kind === 'px') [x1, y1, x2, y2] = d.v.split(',').map(Number);
      else if (d.kind === 'mm') {
        const v = d.v.split(',').map(Number);
        [x1, y1] = await ev(`LAB_PAGE.clientOf(${v[0]},${v[1]})`); [x2, y2] = await ev(`LAB_PAGE.clientOf(${v[2]},${v[3]})`);
      } else {
        const [ref, dd] = d.v.split(':'); const [dx, dy] = dd.split(',').map(Number);
        const c = await ev(`LAB_PAGE.fpScreen(${JSON.stringify(ref)})`);
        if (!c) { fail.push('drag-fp: footprint ' + ref + ' not found'); continue; }
        [x1, y1] = c; const c2 = await ev(`(function(){var p=LAB_PAGE.view.toBoard(${x1}-LAB_PAGE.canvas.getBoundingClientRect().left,${y1}-LAB_PAGE.canvas.getBoundingClientRect().top);return LAB_PAGE.clientOf(p[0]+${dx},p[1]+${dy});})()`);
        [x2, y2] = c2;
      }
      await mouse('mouseMoved', x1, y1, 0); await mouse('mousePressed', x1, y1, 1);
      for (let k = 1; k <= 12; k++) { await mouse('mouseMoved', x1 + (x2 - x1) * k / 12, y1 + (y2 - y1) * k / 12, 1); await sleep(30); }
      await mouse('mouseReleased', x2, y2, 0);
      info.push(`drag ${d.kind} ${d.v}: (${x1.toFixed(0)},${y1.toFixed(0)}) -> (${x2.toFixed(0)},${y2.toFixed(0)}) px`);
    }
    if (opt.drags.length) await sleep(800);
    if (opt.evalAfter) { info.push('eval: ' + JSON.stringify(await ev(opt.evalAfter))); await sleep(400); }
    const after = await readouts();
    info.push('readouts before: ' + before); info.push('readouts after:  ' + after);
    if (opt.drags.length && before === after) fail.push('scripted drag did not change any readout (' + (opt.expect || '.ax-value') + ')');
    const fps = await ev('window.LAB_PAGE ? Math.round(LAB_PAGE.fps) : null'); if (fps != null) info.push('fps (headless, no GPU): ' + fps);
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    const s = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(shot, Buffer.from(s.result.data, 'base64'));
    info.push('screenshot: ' + path.relative(process.cwd(), shot));
    // refresh shots/index.js so the gallery shows this shot (atomic rename: streams run checks concurrently)
    try {
      const sd = path.join(lab, 'shots'), list = fs.readdirSync(sd).filter(f => f.endsWith('.png')).sort();
      const tmp = path.join(sd, '.index.js.' + process.pid);
      fs.writeFileSync(tmp, 'window.LAB_SHOTS = ' + JSON.stringify(list, null, 1) + ';\n'); fs.renameSync(tmp, path.join(sd, 'index.js'));
    } catch (e) { info.push('shots/index.js not updated: ' + e.message); }
    ok = fail.length === 0;
  } catch (e) { fail.push('check crashed: ' + (e.stack || e)); }
  finally { proc.kill(); try { fs.rmSync(udd, { recursive: true, force: true }); } catch (e) { } }
  for (const l of info) console.log('  ' + l);
  for (const l of fail) console.log('  FAIL ' + l);
  console.log((ok ? 'PASS ' : 'FAIL ') + name);
  process.exit(ok ? 0 : 1);
})();
