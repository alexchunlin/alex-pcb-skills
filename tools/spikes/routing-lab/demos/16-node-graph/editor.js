/* 16 node-graph: the node editor (DOM nodes + SVG bezier wires). Classic script, global NG.Editor. */
(function () {
  'use strict';
  const NG = window.NG = window.NG || {};
  const T = NG.TYPES;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // socket colors from the kit's categorical series: Layout blue, Selection green; Number grey (muted token)
  NG.SOCK = { Layout: LAB.SERIES[0], Selection: LAB.SERIES[2], Number: null };
  const sockColor = t => NG.SOCK[t] || LAB.css('muted') || '#8a877e';
  const fmt = (q, v) => (q.kind === 'num' ? (+v).toFixed(q.digits != null ? q.digits : (q.step < 0.1 ? 2 : 1)) + (q.unit ? (q.unit === '°' ? '°' : ' ' + q.unit) : '') : String(v));

  function Editor(host, graph, hooks) {
    this.host = host; this.graph = graph; this.hooks = hooks; this.zoom = 1; this.panX = 0; this.panY = 0; this.sel = null;
    host.innerHTML = `
      <div class="ng-bar">
        <span class="ng-name">Node graph</span>
        <button class="ax-btn" id="ng-add" title="Add node (or right-click the graph)">+ Add node</button>
        <button class="ax-btn" id="ng-fit">Fit graph</button>
        <span class="ng-status" id="ng-status"></span>
        <span class="ng-note" id="ng-note"></span>
        <span class="ng-keys">drag value: scrub · ⇶ or alt-drag: sweep · drag socket: wire · Del: remove</span>
      </div>
      <div class="ng-view" id="ng-view"><div class="ng-world" id="ng-world"><svg class="ng-wires" id="ng-wires" width="8000" height="6000"></svg></div>
        <div class="ng-menu" id="ng-menu"></div></div>`;
    this.view = host.querySelector('#ng-view'); this.world = host.querySelector('#ng-world'); this.svg = host.querySelector('#ng-wires');
    this.menu = host.querySelector('#ng-menu'); this.toastEl = host.querySelector('#ng-note'); this.statusEl = host.querySelector('#ng-status');
    host.querySelector('#ng-fit').addEventListener('click', e => this.fit(e.shiftKey ? 0.2 : 0.9));
    host.querySelector('#ng-fit').title = 'Fit graph (never below 90 % zoom; shift-click: fit everything)';
    host.querySelector('#ng-add').addEventListener('click', e => { const r = this.view.getBoundingClientRect(); this.openMenu(r.left + 20, r.top + 10); e.stopPropagation(); });
    this.bind();
    this.build();
  }
  NG.Editor = Editor;

  Editor.prototype.setGraph = function (g) { this.graph = g; this.sel = null; this.build(); };
  Editor.prototype.apply = function () { this.world.style.transform = `translate(${this.panX}px,${this.panY}px) scale(${this.zoom})`; this.drawWires(); };
  Editor.prototype.toWorld = function (cx, cy) { const r = this.view.getBoundingClientRect(); return [(cx - r.left - this.panX) / this.zoom, (cy - r.top - this.panY) / this.zoom]; };

  Editor.prototype.build = function () {
    for (const el of [...this.world.querySelectorAll('.ng-node')]) el.remove();
    this.els = {};
    for (const n of this.graph.nodes) this.world.appendChild(this.nodeEl(n));
    this.refresh(); this.apply();
  };

  Editor.prototype.nodeEl = function (n) {
    const def = T[n.type], el = document.createElement('div');
    el.className = 'ng-node cat-' + def.cat + (this.sel === n.id ? ' sel' : ''); el.dataset.id = n.id;
    el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    let h = `<div class="ng-head" style="--ng-c:${def.outputs[0] ? sockColor(def.outputs[0].type) : 'var(--ax-accent)'}"><span class="ng-title">${esc(def.title)}</span><span class="ng-ms"></span></div>`;
    def.outputs.forEach((o, i) => { h += `<div class="ng-row out"><span class="ng-lab">${esc(o.name)}</span><span class="ng-sock" data-dir="out" data-i="${i}" data-type="${o.type}" style="--ng-s:${sockColor(o.type)}"></span></div>`; });
    def.inputs.forEach((o, i) => { h += `<div class="ng-row in"><span class="ng-sock" data-dir="in" data-i="${i}" data-type="${o.type}" style="--ng-s:${sockColor(o.type)}"></span><span class="ng-lab">${esc(o.name)}${o.opt ? `<i> · ${esc(o.opt)}</i>` : ''}</span></div>`; });
    if (def.info) h += `<div class="ng-info"></div>`;
    for (const q of def.params) {
      const v = n.params[q.key];
      if (q.kind === 'num') h += `<div class="ng-prow"><div class="ng-param num" data-key="${q.key}" title="drag to scrub · shift: fine · click to type · alt-drag: sweep"><div class="ng-fill"></div><span class="k">${esc(q.label)}</span><span class="v">${esc(fmt(q, v))}</span></div><button class="ng-sweep" data-key="${q.key}" title="sweep: 7 layouts across this range">⇶</button></div>`;
      else if (q.kind === 'enum') h += `<label class="ng-param enum"><span class="k">${esc(q.label)}</span><select data-key="${q.key}">${q.options.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
      else if (q.kind === 'bool') h += `<label class="ng-param bool"><input type="checkbox" data-key="${q.key}"${v ? ' checked' : ''}><span class="k">${esc(q.label)}</span></label>`;
      else h += `<label class="ng-param text"><span class="k">${esc(q.label)}</span><input type="text" spellcheck="false" data-key="${q.key}" value="${esc(v)}"></label>`;
    }
    h += `<div class="ng-foot"></div>`;
    el.innerHTML = h;
    this.els[n.id] = el;
    this.fillBars(n, el);
    el.querySelectorAll('select[data-key], input[data-key]').forEach(inp => {
      const key = inp.dataset.key;
      const ev = inp.type === 'text' ? 'input' : 'change';
      inp.addEventListener(ev, () => { n.params[key] = inp.type === 'checkbox' ? inp.checked : inp.value; this.hooks.changed({}); });
      inp.addEventListener('keydown', e => e.stopPropagation());
    });
    return el;
  };

  Editor.prototype.fillBars = function (n, el) {
    el = el || this.els[n.id]; if (!el) return;
    for (const q of T[n.type].params) if (q.kind === 'num') {
      const f = el.querySelector(`.ng-param[data-key="${q.key}"]`); if (!f) continue;
      f.querySelector('.v').textContent = fmt(q, n.params[q.key]);
      f.querySelector('.ng-fill').style.width = (100 * Math.max(0, Math.min(1, (n.params[q.key] - q.min) / (q.max - q.min)))) + '%';
    } else { const i = el.querySelector(`[data-key="${q.key}"]`); if (!i || document.activeElement === i) continue; if (q.kind === 'bool') i.checked = !!n.params[q.key]; else i.value = n.params[q.key]; }
  };
  Editor.prototype.refreshParams = function (n) { this.fillBars(n); };

  /** after evaluation: node state, footers, connected sockets, wires */
  Editor.prototype.refresh = function (ctx, flash) {
    this.flash = flash || null;
    for (const n of this.graph.nodes) {
      const el = this.els[n.id]; if (!el) continue; const st = n.st || {}, def = T[n.type];
      el.classList.toggle('err', !!(st.used && st.err)); el.classList.toggle('wait', !!(st.used && st.wait)); el.classList.toggle('unused', !st.used);
      el.classList.toggle('sel', this.sel === n.id);
      const foot = el.querySelector('.ng-foot');
      foot.textContent = !st.used ? 'not connected to Output' : st.err ? '⚠ ' + st.err : st.wait ? 'waiting on an upstream error' : (st.summary || (n.type === 'output' ? 'drives the board' : 'ok'));
      el.querySelector('.ng-ms').textContent = st.used && st.ok && st.ms != null ? (st.cached ? '' : st.ms.toFixed(1) + ' ms') : '';
      if (def.info && ctx) el.querySelector('.ng-info').textContent = def.info(ctx);
      el.querySelectorAll('.ng-sock[data-dir="in"]').forEach(s => s.classList.toggle('on', !!n.inputs[+s.dataset.i]));
      el.querySelectorAll('.ng-sweep').forEach(b => b.classList.toggle('on', !!(this.sweepOn && this.sweepOn.id === n.id && this.sweepOn.key === b.dataset.key)));
      for (const q of def.params) if (q.sock != null) { const f = el.querySelector(`.ng-param[data-key="${q.key}"]`); if (f) f.classList.toggle('linked', !!n.inputs[q.sock]); }
    }
    this.drawWires();
  };

  Editor.prototype.sockPos = function (id, dir, i) {
    const el = this.els[id]; if (!el) return null;
    const s = el.querySelector(`.ng-sock[data-dir="${dir}"][data-i="${i}"]`); if (!s) return null;
    const r = s.getBoundingClientRect(); return this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };
  const curve = (a, b) => { const dx = Math.max(30, Math.abs(b[0] - a[0]) * 0.5); return `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${b[0] - dx},${b[1]} ${b[0]},${b[1]}`; };
  Editor.prototype.drawWires = function () {
    let h = '';
    for (const n of this.graph.nodes) T[n.type].inputs.forEach((inp, i) => {
      const l = n.inputs[i]; if (!l) return;
      const a = this.sockPos(l.node, 'out', l.out), b = this.sockPos(n.id, 'in', i); if (!a || !b) return;
      const src = NG.byId(this.graph, l.node), dim = !(n.st && n.st.used) ? ' dim' : '';
      h += `<path class="ng-wire${dim}${src && src.st && src.st.err ? ' bad' : ''}" d="${curve(a, b)}" stroke="${sockColor(inp.type)}"/>`;
    });
    if (this.flash) {
      for (const n of this.graph.nodes) T[n.type].inputs.forEach((inp, i) => {
        const l = n.inputs[i]; if (!l || !this.flash.has(l.node) || !(n.st && n.st.used)) return;
        const a = this.sockPos(l.node, 'out', l.out), b = this.sockPos(n.id, 'in', i); if (a && b) h += `<path class="ng-wire flash" d="${curve(a, b)}"/>`;
      });
      this.flash = null;
    }
    if (this.temp) h += `<path class="ng-wire temp" d="${this.temp.rev ? curve(this.temp.b, this.temp.a) : curve(this.temp.a, this.temp.b)}" stroke="${sockColor(this.temp.type)}"/>`;
    this.svg.innerHTML = '<g transform="translate(3000,3000)">' + h + '</g>';
  };

  Editor.prototype.fit = function (minZoom) {
    minZoom = minZoom == null ? 0.9 : minZoom;
    if (!this.graph.nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of this.graph.nodes) { const el = this.els[n.id]; x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + el.offsetWidth); y1 = Math.max(y1, n.y + el.offsetHeight); }
    const r = this.view.getBoundingClientRect(), m = 16;
    this.zoom = Math.max(minZoom, Math.min(1, (r.width - 2 * m) / (x1 - x0), (r.height - 2 * m) / (y1 - y0)));
    this.panX = Math.min(m - x0 * this.zoom + Math.max(0, ((r.width - 2 * m) - (x1 - x0) * this.zoom) / 2), m - x0 * this.zoom); this.panY = m - y0 * this.zoom;
    this.apply();
  };

  Editor.prototype.select = function (id) { this.sel = id; for (const k in this.els) this.els[k].classList.toggle('sel', +k === id); this.hooks.select(id == null ? null : NG.byId(this.graph, id)); };
  Editor.prototype.toast = function (msg) { const t = this.toastEl; t.textContent = '▸ ' + msg; t.classList.add('show'); this.host.classList.add('noting'); clearTimeout(this._tt); this._tt = setTimeout(() => { t.classList.remove('show'); this.host.classList.remove('noting'); }, 2600); };
  Editor.prototype.home = function () { this.zoom = 1; this.panX = 0; this.panY = 0; this.apply(); };
  Editor.prototype.status = function (html) { this.statusEl.innerHTML = html; };

  Editor.prototype.connect = function (fromId, toId, idx) {
    const from = NG.byId(this.graph, fromId), to = NG.byId(this.graph, toId); if (!from || !to) return false;
    const ot = T[from.type].outputs[0], it = T[to.type].inputs[idx];
    if (!ot || !it || ot.type !== it.type) { this.toast(`refused: ${ot ? ot.type : '?'} output cannot feed a ${it ? it.type : '?'} input`); return false; }
    if (NG.wouldCycle(this.graph, from, to)) { this.toast('refused: that wire would make a cycle'); return false; }
    to.inputs[idx] = { node: fromId, out: 0 }; return true;
  };

  Editor.prototype.addNode = function (type, wx, wy) {
    const sel = this.sel != null ? NG.byId(this.graph, this.sel) : null, def = T[type];
    const n = NG.newNode(this.graph, type, wx, wy);
    // Blender-style convenience: with a Layout node selected, a new Layout→Layout node is spliced in after it
    if (sel && T[sel.type].outputs[0] && T[sel.type].outputs[0].type === 'Layout' && def.inputs[0] && def.inputs[0].type === 'Layout' && def.outputs[0] && def.outputs[0].type === 'Layout') {
      for (const m of this.graph.nodes) if (m !== n) T[m.type].inputs.forEach((ip, i) => { if (m.inputs[i] && m.inputs[i].node === sel.id && ip.type === 'Layout') m.inputs[i] = { node: n.id, out: 0 }; });
      n.inputs[0] = { node: sel.id, out: 0 }; n.x = sel.x + 40; n.y = sel.y + 200;
      this.toast(def.title + ' spliced in after ' + T[sel.type].title);
    }
    this.build(); this.select(n.id); this.hooks.changed({});
    return n;
  };

  Editor.prototype.deleteNode = function (id, heal) {
    const n = NG.byId(this.graph, id); if (!n) return;
    if (n.type === 'output') { this.toast('Output stays; it is what the board shows'); return; }
    const up = heal && T[n.type].inputs[0] && T[n.type].outputs[0] && T[n.type].inputs[0].type === T[n.type].outputs[0].type ? n.inputs[0] : null;
    this.graph.nodes = this.graph.nodes.filter(m => m !== n);
    for (const m of this.graph.nodes) m.inputs = m.inputs.map(l => (l && l.node === id ? (up ? { node: up.node, out: up.out } : null) : l));
    this.sel = null; this.build(); this.hooks.select(null); this.hooks.changed({});
  };

  Editor.prototype.openMenu = function (cx, cy) {
    const r = this.view.getBoundingClientRect(), w = this.toWorld(cx, cy);
    this.menu.innerHTML = '<div class="ng-menu-h">Add node</div>' + NG.ADD_ORDER.filter(t => t !== 'output' || !this.graph.nodes.some(n => n.type === 'output'))
      .map(t => `<div class="ng-mi" data-t="${t}"><span class="ng-dot" style="background:${T[t].outputs[0] ? sockColor(T[t].outputs[0].type) : 'var(--ax-accent)'}"></span>${esc(T[t].title)}</div>`).join('');
    this.menu.style.left = Math.min(cx - r.left, r.width - 190) + 'px'; this.menu.style.top = Math.max(0, Math.min(cy - r.top, r.height - 270)) + 'px';
    this.menu.style.display = 'block'; this.menuAt = w;
  };
  Editor.prototype.closeMenu = function () { this.menu.style.display = 'none'; };

  Editor.prototype.bind = function () {
    const v = this.view; let act = null;
    this.menu.addEventListener('pointerdown', e => {
      e.stopPropagation(); const it = e.target.closest('.ng-mi'); if (!it) return;
      this.closeMenu(); this.addNode(it.dataset.t, this.menuAt[0], this.menuAt[1]);
    });
    document.addEventListener('pointerdown', e => { if (!this.menu.contains(e.target)) this.closeMenu(); });
    v.addEventListener('contextmenu', e => { e.preventDefault(); this.openMenu(e.clientX, e.clientY); });
    v.addEventListener('wheel', e => {
      e.preventDefault(); const r = v.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      const z = Math.min(2, Math.max(0.3, this.zoom * Math.exp(-e.deltaY * 0.0015)));
      this.panX = px - (px - this.panX) * z / this.zoom; this.panY = py - (py - this.panY) * z / this.zoom; this.zoom = z; this.apply();
    }, { passive: false });
    v.addEventListener('pointerdown', e => {
      if (e.button === 2) return;
      const t = e.target;
      if (t.closest('select, input')) { const nd = t.closest('.ng-node'); if (nd) this.select(+nd.dataset.id); return; }
      const sock = t.closest('.ng-sock'), nodeEl = t.closest('.ng-node');
      const n = nodeEl ? NG.byId(this.graph, +nodeEl.dataset.id) : null;
      const sw = t.closest('.ng-sweep'), pf = t.closest('.ng-param.num');
      if (n && (sw || (pf && e.altKey))) {
        const key = (sw || pf).dataset.key; this.select(n.id); e.preventDefault();
        if (this.hooks.sweep) this.hooks.sweep(n, T[n.type].params.find(q => q.key === key));
        return;
      }
      v.setPointerCapture(e.pointerId);
      if (sock && n) {
        const dir = sock.dataset.dir, i = +sock.dataset.i, type = sock.dataset.type;
        if (dir === 'out') act = { k: 'wire', from: n.id, type };
        else if (n.inputs[i]) { const l = n.inputs[i]; n.inputs[i] = null; act = { k: 'wire', from: l.node, type, cut: true, to: n.id, idx: i }; this.hooks.changed({}); }
        else act = { k: 'wire', to: n.id, idx: i, type, rev: true };
        const p = this.sockPos(n.id, dir, i);
        this.temp = { a: act.rev ? p : (act.cut ? this.sockPos(act.from, 'out', 0) : p), b: this.toWorld(e.clientX, e.clientY), type, rev: !!act.rev };
        this.drawWires(); e.preventDefault(); return;
      }
      const prm = t.closest('.ng-param.num');
      if (prm && n) { const q = T[n.type].params.find(q => q.key === prm.dataset.key); act = { k: 'scrub', n, q, el: prm, x0: e.clientX, v0: +n.params[q.key], moved: false, acc: 0, lx: e.clientX }; this.select(n.id); e.preventDefault(); return; }
      if (n) { this.select(n.id); act = { k: 'move', n, x0: e.clientX, y0: e.clientY, nx: n.x, ny: n.y }; e.preventDefault(); return; }
      this.select(null); act = { k: 'pan', x0: e.clientX, y0: e.clientY, px: this.panX, py: this.panY };
    });
    v.addEventListener('pointermove', e => {
      if (!act) return;
      if (act.k === 'pan') { this.panX = act.px + e.clientX - act.x0; this.panY = act.py + e.clientY - act.y0; this.apply(); }
      else if (act.k === 'move') { act.n.x = act.nx + (e.clientX - act.x0) / this.zoom; act.n.y = act.ny + (e.clientY - act.y0) / this.zoom; const el = this.els[act.n.id]; el.style.left = act.n.x + 'px'; el.style.top = act.n.y + 'px'; this.drawWires(); }
      else if (act.k === 'wire') {
        this.temp.b = this.toWorld(e.clientX, e.clientY);
        const s = document.elementFromPoint(e.clientX, e.clientY); const sk = s && s.closest && s.closest('.ng-sock');
        v.querySelectorAll('.ng-sock.hot').forEach(x => x.classList.remove('hot')); if (sk && sk.dataset.type === act.type) sk.classList.add('hot');
        this.drawWires();
      } else if (act.k === 'scrub') {
        const q = act.q, dx = e.clientX - act.lx; act.lx = e.clientX;
        if (!act.moved && Math.abs(e.clientX - act.x0) < 3) return;
        if (!act.moved) act.el.classList.add('scrub');
        act.moved = true; this.scrubbing = true;
        act.acc += dx * (q.max - q.min) / 360 * (e.shiftKey ? 0.1 : 1);
        let val = act.v0 + act.acc; val = Math.round(val / q.step) * q.step; val = Math.max(q.min, Math.min(q.max, +val.toFixed(4)));
        if (val !== act.n.params[q.key]) { act.n.params[q.key] = val; this.fillBars(act.n); this.hooks.changed({ scrub: true }); }
      }
    });
    const up = e => {
      if (!act) return; const a = act; act = null;
      if (a.k === 'wire') {
        v.querySelectorAll('.ng-sock.hot').forEach(x => x.classList.remove('hot'));
        const sk = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest && x.closest('.ng-sock')).find(Boolean); const ne = sk && sk.closest('.ng-node');
        this.temp = null;
        if (sk && ne) {
          const id = +ne.dataset.id, i = +sk.dataset.i;
          if (!a.rev && sk.dataset.dir === 'in') { if (this.connect(a.from, id, i)) this.toast('wired'); }
          else if (a.cut && sk.dataset.dir === 'out') { if (this.connect(id, a.to, a.idx)) this.toast('re-plugged'); else this.connect(a.from, a.to, a.idx); }
          else if (a.rev && sk.dataset.dir === 'out') { if (this.connect(id, a.to, a.idx)) this.toast('wired'); }
        } else if (a.cut) this.toast('wire cut');
        this.refresh(); this.hooks.changed({});
      } else if (a.k === 'scrub') {
        this.scrubbing = false; a.el.classList.remove('scrub');
        if (!a.moved) this.editField(a.n, a.q, a.el); else this.hooks.changed({ scrub: false });
      }
    };
    v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
    window.addEventListener('keydown', e => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.sel != null && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
        e.preventDefault(); this.deleteNode(this.sel, !e.shiftKey);
      }
    });
  };

  Editor.prototype.editField = function (n, q, el) {
    const inp = document.createElement('input'); inp.type = 'text'; inp.className = 'ng-edit'; inp.value = n.params[q.key];
    el.appendChild(inp); inp.focus(); inp.select();
    const done = ok => { if (!inp.parentNode) return; if (ok) { const v = parseFloat(inp.value); if (isFinite(v)) { n.params[q.key] = Math.max(q.min, Math.min(q.max, v)); this.hooks.changed({}); } } inp.remove(); this.fillBars(n); };
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    inp.addEventListener('blur', () => done(true));
  };
})();
