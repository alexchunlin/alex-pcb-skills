// 23 Scratch isolation: carve insulating kerfs out of a solid copper coupon laid over the Qwiic pullup crop.
(function () {
  'use strict';
  const C = window.COUPON;

  // Fixture: R1 and R2 pullups, each PU-side pad directly above its JP2 counterpart (checked against kit/boards/qwiic.js).
  const STOCK = [117.4, 115.4, 122.6, 119.8];          // mm, KiCad frame; clears R1.2/R2.2 (SDA, SCL) above
  const FIX2 = [
    { ref: 'R1', num: '1', group: 0, label: 'R1.1', side: 'above' },
    { ref: 'JP2', num: '1', group: 0, label: 'JP2.1', side: 'below' },
    { ref: 'R2', num: '1', group: 1, label: 'R2.1', side: 'above' },
    { ref: 'JP2', num: '3', group: 1, label: 'JP2.3', side: 'below' },
  ];
  // harder fixture: JP2.2 (3V3) sits between the two pairs as a third net, so the straight cut runs into its pad
  const FIXTURES = { pairs: FIX2, between: FIX2.concat([{ ref: 'JP2', num: '2', group: 2, label: 'JP2.2', side: 'below' }]) };
  let FIX = FIX2;
  const NETCOL = [[47, 98, 232], [15, 154, 102], [166, 99, 204]];      // blue = net A, green = net B, violet = 3V3
  const popc = m => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1);
  const grp = m => m === 1 ? 0 : m === 2 ? 1 : 2;
  const SHORT = [224, 58, 47], FLOAT = [96, 88, 74], KERF = [10, 11, 12];

  let ui = { mode: 'cut', width: 0.2, pitch: 0.05, witness: true, fixture: 'pairs' };
  // timed runs: from the first stroke on a fresh coupon to the first Isolated, logged with the witness setting
  const RUNS = [];

  function terminals(board) {
    return FIX.map(f => {
      const fp = board.footprints[board.fpByRef[f.ref]];
      const pad = fp.pads.find(pi => board.pads[pi].num === f.num);
      const p = board.pads[pad];
      return Object.assign({}, f, { pad, net: board.nets[p.net].name, x: p.x, y: p.y, w: p.w, h: p.h });
    });
  }

  function build(page) {
    const s = page.state;
    s.terms = terminals(page.board);
    s.c = C.make(STOCK, ui.pitch, s.terms, page.board);
    s.netNames = [s.terms[0].net, s.terms[2].net, s.terms[4] ? s.terms[4].net : ''];
    s.nCross = 0; s.nWanted = 0;
    for (let a = 0; a < s.terms.length; a++) for (let b = a + 1; b < s.terms.length; b++) { if (s.terms[a].group === s.terms[b].group) s.nWanted++; else s.nCross++; }
    s.run = null;
    const u1 = document.getElementById('tile-shorts'), u2 = document.getElementById('tile-wanted');
    if (u1 && u1.nextElementSibling) u1.nextElementSibling.textContent = '/ ' + s.nCross;
    if (u2 && u2.nextElementSibling) u2.nextElementSibling.textContent = '/ ' + s.nWanted;
    s.img = document.createElement('canvas'); s.img.width = s.c.nx; s.img.height = s.c.ny;
    s.imgCtx = s.img.getContext('2d'); s.data = s.imgCtx.createImageData(s.c.nx, s.c.ny);
    recompute(page);
  }

  function recompute(page) {
    const s = page.state, c = s.c, r = C.analyze(c); s.r = r;
    const d = s.data.data;
    for (let k = 0; k < c.n; k++) {
      let col;
      if (!c.cu[k]) col = KERF;
      else { const m = r.mask[r.lab[k]]; col = popc(m) > 1 ? SHORT : m ? NETCOL[grp(m)] : FLOAT; }
      const o = k * 4, t = c.term[k] >= 0;
      d[o] = t ? (col[0] + 255) / 2 : col[0]; d[o + 1] = t ? (col[1] + 255) / 2 : col[1]; d[o + 2] = t ? (col[2] + 255) / 2 : col[2];
      d[o + 3] = c.cu[k] ? (t ? 255 : 236) : 240;
    }
    s.imgCtx.putImageData(s.data, 0, 0);
    // witness polyline: keep only corners
    s.wpts = null;
    if (r.path) {
      const pts = r.path.map(k => C.center(c, k)), out = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i - 1], b = pts[i], e = pts[i + 1];
        if ((b[0] - a[0]) * (e[1] - b[1]) - (b[1] - a[1]) * (e[0] - b[0]) !== 0) out.push(b);
      }
      out.push(pts[pts.length - 1]); s.wpts = out;
    }
    const st = r.shorts ? 'Shorted' : r.wanted === s.nWanted ? 'Isolated' : 'Open';
    s.status = st;
    if (st === 'Isolated' && s.run && !s.run.done) { s.run.done = true; if ((ui.witness ? 'on' : 'off') !== s.run.witness) s.run.witness = 'mixed'; s.run.strokes = c.strokes; s.run.sec = (performance.now() - s.run.t0) / 1000; RUNS.push(s.run); renderRuns(); }
    page.set('status', st);
    page.set('wanted', r.wanted);
    page.set('shorts', r.shorts);
    page.set('wlen', r.path ? (r.path.length - 1) * c.p : 'none');
    page.set('bridge', r.bridge ? r.bridge.mm : 'none');
    const nb = r.path ? C.countBridges(c, 5) : 0; s.bridges = nb;
    page.set('nbr', nb > 5 ? '5+' : nb);
    page.set('removed', r.removed * c.p * c.p);
    page.set('strokes', c.strokes);
  }

  function fitCrop(page) { page.view.resize(); page.view.fit([STOCK[0] - 0.6, STOCK[1] - 1.4, STOCK[2] + 0.6, STOCK[3] + 1.0], 0.04); }
  function setMode(m) {
    ui.mode = m;
    document.getElementById('si-cut').classList.toggle('on', m === 'cut');
    document.getElementById('si-rep').classList.toggle('on', m === 'repair');
  }
  function undo(page) {
    const c = page.state.c; if (!c.history.length) return;
    c.cu.set(c.history.pop()); c.strokes = Math.max(0, c.strokes - 1); recompute(page);
  }

  function islandText(page, k) {
    const s = page.state, c = s.c, r = s.r;
    if (!c.cu[k]) return 'kerf · no copper';
    const m = r.mask[r.lab[k]], who = s.terms.filter((t, i) => r.tl[i] === r.lab[k]).map(t => t.label).join(', ');
    if (popc(m) > 1) return `<b>short</b> · ${[0, 1, 2].filter(g => m & (1 << g)).map(g => s.netNames[g]).join(' + ')} · ${who}`;
    if (m) return `${s.netNames[grp(m)]} · ${who}`;
    return 'floating copper · no terminal';
  }

  const page = LAB.page({
    num: '23', title: 'Scratch isolation', stream: 'E wildcard', board: 'qwiic', boards: ['qwiic'],
    idea: 'Start from a coupon of solid copper and route by removing it. Draw insulating cuts until the surviving islands are your two conductors; a white witness line traces the shortest copper path that still shorts the nets.',
    assumption: 'Following the live short witness, Alex can separate two nets by hand while keeping both terminal pairs connected, and find and erase the last bridge without hunting for it.',
    tryThis: [
      '<b>First cut:</b> drag one straight line down between the two pad columns, starting above the coupon and ending below it. Shorts drop from 4 to 0, Wanted stays 2, status turns Isolated.',
      'Undo (Z), then drag the same line but stop about 0.3 mm short of the bottom edge. The witness squeezes through the leftover bridge and the ring marks it. Erase the ring.',
      'Cut across under R1.1 to break the blue pair (status Open); X or Shift-drag repairs it. Then pick fixture <b>3V3 in between</b>: the straight cut now runs into the protected JP2.2 pad and stays Shorted. Follow the witness to finish, then try a fresh coupon with the witness off (W) and compare the two timed runs.',
    ],
    faked: [
      'One ideal copper coupon (5.2 × 4.4 mm) is laid over the real Qwiic crop around R1, R2 and JP2. The board artwork under it is reference only and does not conduct.',
      'Copper is a square grid at the pitch shown (default 0.05 mm). Cuts and repairs set whole cells; a cell changes when its center lies within half the tool width of the stroke segment, so strokes leave no gaps between pointer samples.',
      'Connectivity is DC only, 4-neighbor flood fill: diagonal corner contact does not conduct. No resistance, inductance, etch undercut, drill or current capacity.',
      'Terminals are the cells inside the real pad outlines of R1.1, JP2.1 (PU_SDA) and R2.1, JP2.3 (PU_SCL); they are protected from cuts. JP2.2 (3V3) is reference only.',
      'Wanted = same-net terminal pairs in one island (of 2). Shorts = cross-net terminal pairs in one island (of 4).',
      'Witness = shortest 4-neighbor copper path, breadth-first, from the terminals of one shorted net to any terminal of another net on the same island. Length = steps × pitch, mm.',
      'Bridge on witness is a proxy: along the witness, the smallest of each cell\'s horizontal and vertical copper run, × pitch, mm. It is the bridge on the shortest short path, not the narrowest bridge on the coupon, and not a true minimum cut.',
      'Bridges left (proxy) = how many times the page must cut the witness bridge\'s copper run and re-run the witness before no short remains (capped, shown as 5+). Counts separate leftover bridges; it is not a min-cut count.',
      'Fixture 3V3 in between adds JP2.2 (3V3) as a third, single-terminal net that must end on its own island; Wanted and Shorts denominators change to match (2 wanted, 8 cross-net pairs).',
      'Timed runs: seconds and strokes from the first stroke on a fresh coupon (load, Reset, pitch or fixture change) to the first Isolated, with the witness setting at that moment. Undo does not restart the clock.',
      'Copper removed = kerf cells × pitch², mm². Repair deposits ideal copper.',
    ],
    tiles: [
      { id: 'status', label: 'Status' },
      { id: 'wanted', label: 'Wanted pairs joined', unit: '/ 2', digits: 0 },
      { id: 'shorts', label: 'Cross-net pairs shorted', unit: '/ 4', digits: 0 },
      { id: 'wlen', label: 'Witness length', unit: 'mm', digits: 2 },
      { id: 'bridge', label: 'Bridge on witness (proxy)', unit: 'mm', digits: 2 },
      { id: 'nbr', label: 'Bridges left (proxy)', digits: 0 },
      { id: 'removed', label: 'Copper removed', unit: 'mm²', digits: 2 },
      { id: 'strokes', label: 'Strokes', digits: 0 },
    ],
    controls: `
      <div class="si-modes"><button class="ax-btn on" id="si-cut">Cut kerf</button><button class="ax-btn" id="si-rep">Repair copper</button></div>
      <label>Tool width <span id="si-wv">0.20 mm</span></label><input type="range" id="si-w" min="0.05" max="0.8" step="0.05" value="0.2">
      <label>Fixture <select id="si-fix"><option value="pairs" selected>Two pairs</option><option value="between">3V3 in between</option></select></label>
      <label>Grid pitch <select id="si-pitch"><option value="0.1">0.10 mm</option><option value="0.05" selected>0.05 mm</option><option value="0.025">0.025 mm</option></select></label>
      <label>Short witness <input type="checkbox" id="si-wit" checked></label>
      <div class="si-row"><button class="ax-btn" id="si-undo">Undo stroke</button></div>
      <div class="si-keys">X cut / repair · hold Shift to repair · Z undo · W witness<br>Changing pitch or fixture starts a fresh coupon.</div>
      <div id="si-runs"></div>`,
    hint: 'drag: cut · shift-drag: repair · right-drag: pan · wheel: zoom',
    onBoard(page) {
      build(page);
      fitCrop(page);
    },
    drag: {
      down(page, pt, ev) {
        // every left-drag is a stroke (cells outside the coupon are clipped); pan stays on right-drag and space-drag
        const s = page.state, c = s.c;
        if (!s.run) s.run = { fixture: ui.fixture, witness: ui.witness ? 'on' : 'off', t0: performance.now() };
        s.val = (ui.mode === 'repair') !== !!ev.shiftKey ? 1 : 0;
        c.history.push(c.cu.slice()); if (c.history.length > 200) c.history.shift();
        c.strokes++; s.last = pt; s.drawing = true;
        C.stroke(c, pt.x, pt.y, pt.x, pt.y, ui.width / 2, s.val); recompute(page);
        return true;
      },
      move(page, pt) {
        const s = page.state;
        if (C.stroke(s.c, s.last.x, s.last.y, pt.x, pt.y, ui.width / 2, s.val) || true) recompute(page);
        s.last = pt;
      },
      up(page) { page.state.drawing = false; },
    },
    hover(page, pt) {
      const c = page.state.c;
      const i = Math.floor((pt.x - c.x0) / c.p), j = Math.floor((pt.y - c.y0) / c.p);
      if (i >= 0 && j >= 0 && i < c.nx && j < c.ny) page.tip(islandText(page, j * c.nx + i), pt.px, pt.py);
      else page.tip(null);
    },
    draw(page, ctx, view) {
      const s = page.state, c = s.c, r = s.r, t = performance.now() / 1000;
      LAB.draw.board(ctx, view, page.board, { footprints: true });
      view.board(ctx);
      // coupon
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(s.img, c.x0, c.y0, c.nx * c.p, c.ny * c.p);
      ctx.strokeStyle = LAB.css('border-strong'); ctx.lineWidth = view.px(1);
      ctx.strokeRect(c.x0, c.y0, c.nx * c.p, c.ny * c.p);
      // terminal outlines
      s.terms.forEach((tm, k) => {
        const pad = page.board.pads[tm.pad];
        ctx.beginPath(); LAB.draw.polyPath(ctx, pad.poly);
        ctx.setLineDash([view.px(3), view.px(2)]); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = view.px(1.2); ctx.stroke();
      });
      ctx.setLineDash([]);
      // witness
      if (ui.witness && s.wpts) {
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.beginPath(); s.wpts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]));
        ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = view.px(5); ctx.stroke();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = view.px(2);
        ctx.setLineDash([view.px(7), view.px(5)]); ctx.lineDashOffset = -t * view.px(24); ctx.stroke(); ctx.setLineDash([]);
        if (r.bridge) {
          const [bx, by] = C.center(c, r.bridge.k), rr = Math.max(view.px(13), 0.15) * (1 + 0.12 * Math.sin(t * 6));
          ctx.beginPath(); ctx.arc(bx, by, rr, 0, Math.PI * 2);
          ctx.strokeStyle = LAB.css('critical'); ctx.lineWidth = view.px(2.5); ctx.stroke();
        }
      }
      // brush preview
      const m = page.mouse;
      if (m && m.x > c.x0 - 1 && m.x < c.x0 + c.nx * c.p + 1 && m.y > c.y0 - 1 && m.y < c.y0 + c.ny * c.p + 1) {
        ctx.beginPath(); ctx.arc(m.x, m.y, ui.width / 2, 0, Math.PI * 2);
        ctx.strokeStyle = ui.mode === 'repair' ? '#d8a45a' : LAB.ACCENT; ctx.lineWidth = view.px(1.5); ctx.stroke();
      }
      // labels, screen space
      view.screen(ctx);
      ctx.font = '500 11px "Roboto Mono", monospace'; ctx.textAlign = 'center';
      s.terms.forEach((tm, k) => {
        const linked = r.tl.filter(l => l === r.tl[k]).length;
        const [sx, sy] = view.toScreen(tm.x, tm.side === 'above' ? tm.y - tm.h / 2 - 0.08 : STOCK[3] + 0.06);
        const txt = `${tm.label} · ${tm.net}`;
        ctx.textBaseline = tm.side === 'above' ? 'bottom' : 'top';
        const w = ctx.measureText(txt).width + 8, y0 = tm.side === 'above' ? sy - 16 : sy;
        ctx.fillStyle = 'rgba(14,15,16,0.85)'; ctx.fillRect(sx - w / 2, y0, w, 16);
        const col = NETCOL[tm.group];
        ctx.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`; ctx.fillRect(sx - w / 2, y0, 3, 16);
        ctx.fillStyle = LAB.css('ink'); ctx.fillText(txt, sx + 1, tm.side === 'above' ? sy - 2 : sy + 2);
      });
      // status banner
      const stc = s.status === 'Isolated' ? LAB.css('good') : s.status === 'Shorted' ? LAB.css('critical') : LAB.css('warning');
      const msg = s.status === 'Shorted' ? `Shorted · ${r.shorts} cross-net pairs · follow the white witness`
        : s.status === 'Isolated' ? 'Isolated · both pairs joined, no short' : `Open · ${s.nWanted - r.wanted} wanted pair${r.wanted === 1 ? '' : 's'} broken · repair (X)`;
      ctx.font = '500 12px "Roboto Mono", monospace'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const bw = ctx.measureText(msg).width + 34;
      ctx.fillStyle = '#0e0f10'; ctx.fillRect(12, 12, bw, 26);
      ctx.strokeStyle = LAB.css('border'); ctx.lineWidth = 1; ctx.strokeRect(12.5, 12.5, bw - 1, 25);
      ctx.fillStyle = stc; ctx.fillRect(22, 21, 8, 8);
      ctx.fillStyle = LAB.css('ink'); ctx.fillText(msg, 38, 25);
      // legend
      const leg = [[NETCOL[0], s.netNames[0] + ' island'], [NETCOL[1], s.netNames[1] + ' island']].concat(s.netNames[2] ? [[NETCOL[2], s.netNames[2] + ' island']] : []).concat([[SHORT, 'shorted island'], [FLOAT, 'floating'], [KERF, 'kerf']]);
      ctx.font = '400 11px "Roboto Mono", monospace';
      const lw = leg.reduce((a, [, n]) => a + ctx.measureText(n).width + 30, 0);
      ctx.fillStyle = '#0e0f10'; ctx.fillRect(12, 42, lw - 6, 20); ctx.strokeStyle = LAB.css('border'); ctx.lineWidth = 1; ctx.strokeRect(12.5, 42.5, lw - 7, 19);
      let lx = 20;
      leg.forEach(([col, name]) => {
        ctx.fillStyle = `rgb(${col[0]},${col[1]},${col[2]})`; ctx.fillRect(lx, 48, 9, 9);
        ctx.strokeStyle = LAB.css('border-strong'); ctx.strokeRect(lx + 0.5, 48.5, 8, 8);
        ctx.fillStyle = LAB.css('muted'); ctx.fillText(name, lx + 14, 52); lx += ctx.measureText(name).width + 30;
      });
      const cap = `coupon ${(c.nx * c.p).toFixed(1)} × ${(c.ny * c.p).toFixed(1)} mm · pitch ${c.p} mm · ${c.nx}×${c.ny} cells · 4-neighbor`;
      ctx.textAlign = 'left'; ctx.fillStyle = '#0e0f10'; ctx.fillRect(12, 66, ctx.measureText(cap).width + 16, 20);
      ctx.fillStyle = LAB.css('muted'); ctx.fillText(cap, 20, 76);
      // bridge tag
      if (ui.witness && r.bridge) {
        const [bx, by] = C.center(c, r.bridge.k), [qx, qy] = view.toScreen(bx, by), tag = `bridge ${r.bridge.mm.toFixed(2)} mm`;
        ctx.font = '500 11px "Roboto Mono", monospace'; const tw = ctx.measureText(tag).width + 10;
        ctx.fillStyle = '#0e0f10'; ctx.fillRect(qx + 16, qy - 26, tw, 18);
        ctx.strokeStyle = LAB.css('critical'); ctx.strokeRect(qx + 16.5, qy - 25.5, tw - 1, 17);
        ctx.fillStyle = LAB.css('ink'); ctx.fillText(tag, qx + 21, qy - 17);
      }
    },
  });

  // hooks for scripted checks: SI.reset(), SI.cut(x1, y1, x2, y2) in mm, SI.undo()
  window.SI = {
    reset() { page.reload(); },
    fixture(name) { const el = document.getElementById('si-fix'); el.value = name; el.dispatchEvent(new Event('change')); return page.state.r.shorts; },
    runs: () => RUNS,
    cut(x1, y1, x2, y2, val) { const c = page.state.c; c.history.push(c.cu.slice()); c.strokes++; C.stroke(c, x1, y1, x2, y2, ui.width / 2, val ? 1 : 0); recompute(page); return page.state.r; },
    repair(x1, y1, x2, y2) { return this.cut(x1, y1, x2, y2, 1); },
    undo() { undo(page); },
  };
  // controls
  document.getElementById('lab-fit').addEventListener('click', () => fitCrop(page));
  document.getElementById('si-cut').addEventListener('click', () => setMode('cut'));
  document.getElementById('si-rep').addEventListener('click', () => setMode('repair'));
  const w = document.getElementById('si-w'), wv = document.getElementById('si-wv');
  w.addEventListener('input', () => { ui.width = +w.value; wv.textContent = ui.width.toFixed(2) + ' mm'; });
  document.getElementById('si-fix').addEventListener('change', e => { ui.fixture = e.target.value; FIX = FIXTURES[ui.fixture]; build(page); });
  function renderRuns() {
    const el = document.getElementById('si-runs'); if (!el) return;
    el.innerHTML = RUNS.length ? `<table class="si-runs"><thead><tr><th>Fixture</th><th>Witness</th><th>Strokes</th><th>Seconds</th></tr></thead><tbody>${RUNS.map(r => `<tr><td>${r.fixture === 'pairs' ? 'two pairs' : '3V3 between'}</td><td>${r.witness}</td><td>${r.strokes}</td><td>${r.sec.toFixed(1)}</td></tr>`).join('')}</tbody></table>` : '';
  }
  document.getElementById('si-pitch').addEventListener('change', e => { ui.pitch = +e.target.value; build(page); });
  const wit = document.getElementById('si-wit');
  wit.addEventListener('change', () => { ui.witness = wit.checked; });
  document.getElementById('si-undo').addEventListener('click', () => undo(page));
  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === 'x' || e.key === 'X') setMode(ui.mode === 'cut' ? 'repair' : 'cut');
    else if (e.key === 'z' || e.key === 'Z' || ((e.metaKey || e.ctrlKey) && e.key === 'z')) { e.preventDefault(); undo(page); }
    else if (e.key === 'w' || e.key === 'W') { ui.witness = !ui.witness; wit.checked = ui.witness; }
  });
})();
