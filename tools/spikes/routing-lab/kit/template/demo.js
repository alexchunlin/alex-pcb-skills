// Template demo: drag a footprint, the airwire (ratsnest) length and crossing count update live.
(function () {
  'use strict';
  const G = LAB.geom;

  function measure(page) {
    const wires = LAB.ratsnest(page.board);
    page.state.wires = wires;
    page.set('len', LAB.ratsnestLength(wires));
    page.set('cross', LAB.countCrossings(wires));
    page.set('wires', wires.length);
  }

  LAB.page({
    num: '00', title: 'Kit template', stream: 'kit',
    board: 'qwiic',
    idea: 'The smallest demo on the kit: drag a part and watch its airwires and the total airwire length follow.',
    assumption: 'The kit is enough to build a hands-on demo on a real board in one file.',
    tryThis: ['Drag U1 toward the connector and watch airwire length drop.',
      'Switch the board picker to esp32s3 and drag a decoupling cap.',
      'Press Reset to restore the KiCad placement.'],
    faked: ['Airwires are a per-net minimum spanning tree over pad centers (Prim), ignoring existing copper. Length is the sum of MST edges, mm.',
      'Ground nets are left out of airwires because they go to a plane.',
      'Crossings count pairs of airwires of different nets whose straight segments intersect (all layers flattened).',
      'Existing tracks are drawn but do not follow the moved part.'],
    tiles: [
      { id: 'len', label: 'Airwire length', unit: 'mm', digits: 1 },
      { id: 'cross', label: 'Airwire crossings', digits: 0 },
      { id: 'wires', label: 'Airwires', digits: 0 },
      { id: 'sel', label: 'Selected' },
    ],
    hint: 'drag a part · right-drag: pan · wheel: zoom',
    onBoard(page) { page.state.sel = -1; page.set('sel', '–'); measure(page); },
    drag: {
      down(page, pt) {
        const fi = LAB.hit.footprint(page.board, pt.x, pt.y);
        if (fi < 0) return false;
        page.state.sel = fi; page.state.last = pt; page.set('sel', page.board.footprints[fi].ref);
        return true;
      },
      move(page, pt) {
        const s = page.state; LAB.moveFootprint(page.board, s.sel, pt.x - s.last.x, pt.y - s.last.y); s.last = pt; measure(page);
      },
      up() {},
    },
    hover(page, pt) {
      const fi = LAB.hit.footprint(page.board, pt.x, pt.y); page.state.hover = fi;
      const pi = LAB.hit.pad(page.board, pt.x, pt.y);
      if (pi >= 0) { const p = page.board.pads[pi]; page.tip(`${p.ref}.${p.num} · ${page.board.nets[p.net].name || 'no net'}`, pt.px, pt.py); }
      else page.tip(null);
    },
    draw(page, ctx, view) {
      LAB.draw.board(ctx, view, page.board, { ratsnest: page.state.wires, selected: page.state.sel, hover: page.state.hover });
    },
  });
})();
