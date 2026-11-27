# Routing lab kit

Shared kit for the routing-lab demos. Everything works from `file://` by double-click: classic `<script src>` tags and globals, no fetch, no modules, no build. The one network request allowed is the Google Fonts link.

## Start a demo in 4 steps

1. `cp -R tools/spikes/routing-lab/kit/template tools/spikes/routing-lab/demos/<nn>-<slug>` (the `../../kit/` paths in it work unchanged there).
2. Edit `demo.js`: the config object passed to `LAB.page({...})`. Drop the board `<script>` tags you don't need from `index.html`.
3. Put your check arguments in `demos/<nn>-<slug>/check.args`, for example `--drag-fp U1:-6,-3 --expect-change "#tile-len"`.
4. Run `tools/spikes/routing-lab/kit/check.sh tools/spikes/routing-lab/demos/<nn>-<slug>` until it prints `PASS`. The screenshot lands in `shots/<nn>-<slug>.png`. Add your manifest entry.

## Files

| File | What |
|---|---|
| `ax-tokens.css`, `ax-fx.js` | Copies of alex-style `web/tokens.css` and `web/ax-fx.js` (`axSet`, `axBusy`, `data-fx`). Link `ax-tokens.css` before `lab.css`. |
| `lab.css` | Page shell layout: header, tiles row, canvas stage, side panel. |
| `lab.js` | `window.LAB`: page shell, view, draw helpers, hit tests, ratsnest, geometry. |
| `boards/<name>.js` | Board data. Each file does `window.LAB_BOARDS.<name> = {...}`. |
| `export_board.py` | Makes a `boards/<name>.js` from a `.kicad_pcb`. |
| `template/` | Minimal working demo: drag a footprint, airwire length updates. |
| `check.sh`, `check.js`, `check-all.sh`, `shots-index.sh` | Headless check, screenshots, gallery shot list. |
| `vendor/` | Third-party libraries, if a demo needs one (vendor the file, never a CDN). |

Boards: `qwiic` (default, small 25x25 mm, 15 parts, 4 layers), `esp32s3` (dense, 60x26 mm, 60 parts, 70 nets, USB pair, crystal), `motor` (power, 50x40 mm, motor driver plus buck, net classes Motor, VIN, Power5V, Sense).

## Page shell: `LAB.page(cfg)`

```js
LAB.page({
  num: '07', title: 'Gap gauges', stream: 'B topology', board: 'qwiic', boards: ['qwiic', 'esp32s3', 'motor'],
  idea: '...', assumption: '...',                         // HTML allowed
  tryThis: ['step 1', 'step 2', 'step 3'], faked: ['proxy X = formula, unit', '...'],
  tiles: [{ id: 'len', label: 'Airwire length', unit: 'mm', digits: 1 }, { id: 'n', label: 'Crossings', digits: 0 }],
  controls: '<label>Stiffness <span id="kv">1.0</span></label><input type="range" id="k" min="0" max="5" step="0.1" value="1">',
  hint: 'drag a part · right-drag: pan · wheel: zoom',
  onBoard(page) { /* board (re)loaded: page.board is a fresh deep copy; page.state = {} */ },
  onReset(page) { page.reload(); },                     // default
  frame(page, dt) { /* per frame, dt in s, before draw: run your solver here */ },
  draw(page, ctx, view) { LAB.draw.board(ctx, view, page.board, { ratsnest: page.state.wires }); },  // default draws the board
  drag: {                                               // left-drag on the canvas; return truthy from down to claim it
    down(page, pt, ev) { return LAB.hit.footprint(page.board, pt.x, pt.y) >= 0; },   // pt = {x, y} mm, {px, py} canvas px
    move(page, pt, ev) {}, up(page, pt, ev) {},
  },
  hover(page, pt, ev) { page.tip('text', pt.px, pt.py); },   // pointer move with no button; page.tip(null) hides
});
```

Unclaimed left-drag, right-drag and space-drag pan; the wheel zooms about the pointer. `page` has:

- `page.board`: mutable deep copy of the board (schema below), `page.boardName`, `page.state` (your scratch object, cleared on reload).
- `page.set(id, value)`: set a tile. Numbers tween and flash (alex-style `axSet`) with the tile's `digits`; strings are set as-is. `page.get(id)`.
- `page.view`: the `LAB.View`. `page.ctx`, `page.canvas`, `page.fps`, `page.mouse` (last pointer `pt`), `page.dragging()`.
- `page.reload(name?)` (also syncs the board picker), `page.fit()`, `page.fpScreen(ref)` and `page.clientOf(x, y)` (client px, used by check).
- Controls you put in `cfg.controls` are ordinary DOM: wire them with `document.getElementById` after `LAB.page()` returns.
- `window.LAB_PAGE` is the page, for scripted checks.

## View: `LAB.View`

- `view.scale` px per mm, `view.ox`, `view.oy`, `view.w`, `view.h` (CSS px), `view.dpr`.
- `view.toScreen(x, y)` mm to canvas px; `view.toBoard(px, py)` back.
- `view.board(ctx)` sets the transform so you draw in mm (line widths in mm too); `view.screen(ctx)` for CSS-px text and overlays.
- `view.px(n)`: n screen pixels in mm, for constant-pixel strokes: `ctx.lineWidth = view.px(1.5)`.
- `view.fit(bbox, margin)`, `view.zoomAt(px, py, factor)`.

## Draw helpers: `LAB.draw.*(ctx, view, board, opts)`

Call `view.board(ctx)` first (the default `LAB.draw.board` does).

- `outline`, `zones({layers, alpha})`, `tracks({layers, alpha, color(t), highlightNet})`, `vias({color(v)})`, `pads({side, color(pad, i), highlight: Set})`, `footprints({selected, hover, labels})`, `ratsnest(ctx, view, board, wires, {color, width})`.
- `board(ctx, view, board, {zones, tracks, vias, pads, footprints: false to skip, ratsnest: wires, selected, hover, layers, zoneLayers})`.
- `LAB.draw.polyPath(ctx, poly)` adds a closed path.
- Colors: `LAB.netColor(board, netId)`: ground gray, power red (>= 1.5 A) or orange, signals a stable hue per net. `LAB.SERIES` (alex-style categorical, for charts), `LAB.ACCENT` (terracotta, for selection and live readouts only), `LAB.css('ink')` reads any `--ax-*` token.

## Board operations

- `LAB.loadBoard(name)` deep copy, adds `fpByRef`, `netByName`, `rev`. `LAB.boardNames()`.
- `LAB.moveFootprint(board, fi, dx, dy)`, `LAB.rotateFootprint(board, fi, deg)`: move pads, pad polygons, courtyard and bbox; bump `board.rev`. Tracks do not follow.
- `LAB.ratsnest(board, {skipKinds: ['ground', 'nc'], nets: [ids]})` → `[{net, ax, ay, bx, by, len}]`: per-net minimum spanning tree over pad centers, ignoring existing copper. `LAB.ratsnestLength(wires)`, `LAB.countCrossings(wires)`.
- `LAB.connectivity(board)` → `{padIsland, trackIsland, viaIsland}`: union-find over the copper as it is (track ends and T-junctions, tracks passing over pads, vias on track ends or middles, touching same-net pads, pads and vias inside same-net zone fills). Checked against KiCad DRC: 0 unconnected on `qwiic` and `esp32s3`; on `motor` it finds the same real opens KiCad reports (GND C7-D1, 5V, 3V3, nSLEEP) plus one GND island KiCad reports as split zone fill.
- `LAB.ratsnestUnrouted(board, opts, conn?)`: airwires for missing connections only (pads already joined by copper are one island; Kruskal, shortest first). Same output as `LAB.ratsnest` plus `pa`, `pb` pad indices. The three boards are fully routed, so this is near empty until a demo moves parts or strips copper.
- `LAB.stripCopper(board, {nets?: [ids], zones?: bool})`: drop tracks and vias (optionally zones) to start from an unrouted board. `LAB.ratsnest` after that gives the full airwire set.
- Hit tests, board mm in, index or -1 out: `LAB.hit.pad(board, x, y, {side})`, `LAB.hit.footprint(board, x, y, {side})` (smallest courtyard containing the point), `LAB.hit.track(board, x, y, {layer, tol})`, `LAB.hit.via(board, x, y)`.

## Geometry: `LAB.geom`

`dist`, `pointSeg(px,py,ax,ay,bx,by) → {d, t, x, y}`, `distPointSeg`, `segsIntersect`, `segSeg` (min distance between segments), `pointInPoly(x, y, poly)`, `distPointPolyEdge`, `signedDistPoly` (negative inside), `polyPoly` (min distance, 0 if overlapping), `polyArea`, `polyCentroid`, `bbox(pts)`, `rotate(x, y, cx, cy, deg)`, `delaunay(pts) → [i,j,k, ...]` (Bowyer-Watson, fine to a few thousand points), `delaunayEdges(tri) → [[i,j], ...]`, and a uniform grid:

```js
const g = new LAB.geom.Grid(1.0);            // cell size mm
board.pads.forEach((p, i) => g.insert(i, p.x, p.y, Math.max(p.w, p.h) / 2));
const near = g.query(x, y, 0.5);             // candidate ids within the cells covering radius 0.5 mm
```

## Board data schema (`window.LAB_BOARDS.<name>`)

All lengths mm, KiCad frame, y down. Indices are into the arrays shown.

```
name, file, units: 'mm', kicad, thickness,
bbox: [x0, y0, x1, y1],                         // board outline extent
outline: [[x, y], ...], outline_holes: [[[x, y], ...], ...],
layers: ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'],
stackup: [{name, type: 'copper'|'core'|'prepreg'..., thickness, material?, er?}],
rules: {clearance, track, track_min, via_min, drill_min, hole_clearance},
netclasses: {Default: {clearance, track, via, via_drill}, Motor: {...}, ...},
nets: [{id, name, class, pads: [padIdx], intent: {kind, amps, aggressor, sensitive, heuristic: true}}],   // nets[0] = no net
footprints: [{ref, value, lib, x, y, rot, side: 'F'|'B', courtyard: [[x, y], ...], bbox: [x0, y0, x1, y1], pads: [padIdx]}],
pads: [{fp, ref, num, net, shape: 'circle'|'rectangle'|'oval'|'roundrect'|'trapezoid'|'chamfered_rect'|'custom',
        w, h, x, y, rot, layers: ['F.Cu'], drill (0 = SMD), poly: [[x, y], ...], dx, dy, npth?}],
tracks: [{layer, net, w, x1, y1, x2, y2, arc?}],      // arcs are flattened into 8 segments each with arc: true
vias: [{x, y, d, drill, net, layers: ['F.Cu', 'B.Cu']}],
zones: [{net, layer, name, priority, outline: [[x, y], ...], fill: [{outer: [[x, y]...], holes: [[[x, y]...]...]}]}]
```

`courtyard` comes from KiCad's courtyard polygon; when a footprint has none it is its bounding box. `bbox` is the footprint body without text. `pad.dx, dy` is the pad offset from the footprint origin in board orientation. Zone `fill` is the fill saved in the file.

### Net `intent` is a heuristic

`intent` is guessed from the net name and net class in `export_board.py` (`intent()`), not computed from the circuit: `kind` is `ground`, `power`, `signal`, `diff_pair`, `clock` or `nc`; `amps` is a rough current guess (signals 0.01 A, 3V3 0.5 A, 5V and VBUS 1 A, VIN and motor supply 3 A, motor outputs and switch nodes 2 A); `aggressor` marks fast or high-di/dt nets (clocks, PWM, switch nodes, motor outputs, USB); `sensitive` marks analog, sense, feedback, reference and crystal nets. Say so on the page wherever a number comes from it, for example "current 3 A (name-based guess)". Override per demo if your idea needs better numbers.

Add a board: `$KICAD_PY -I kit/export_board.py examples/<x>/board/<b>.kicad_pcb <name>` with `KICAD_PY=/Applications/KiCad/KiCad.app/Contents/Frameworks/Python.framework/Versions/Current/bin/python3`, then add `<script src="../../kit/boards/<name>.js">`.

## Manifest entry (gallery card)

Each stream owns one file, `manifest/<stream>.js` (`a.js` … `e.js`). Push one entry per demo:

```js
(window.LAB_MANIFEST = window.LAB_MANIFEST || []);
window.LAB_MANIFEST.push({
  num: "07", slug: "gap-gauges", title: "Gap gauges", stream: "B topology",
  idea: "one line", assumption: "assumption under test",
  path: "demos/07-gap-gauges/index.html",     // relative to routing-lab/
  shot: "shots/07-gap-gauges.png",            // optional; default shots/<num>-<slug>.png
  status: "ready"                             // optional: ready | wip | broken
});
```

## Checks

```sh
kit/check.sh <demo dir> [--drag-fp REF:dx,dy] [--drag-mm x1,y1,x2,y2] [--drag x1,y1,x2,y2] \
             [--expect-change "#tile-len"] [--wait 1500] [--size 1400x900] [--eval "JS expression"]
kit/check-all.sh          # template + every demos/*/, pass/fail table, rewrites shots/index.js
```

- Loads the page in Playwright's cached Chromium (headless, over the DevTools protocol; no npm install), fails on any `console.error`, uncaught page error or failed resource load (Google Fonts failures are ignored), and saves `shots/<dir name>.png` at 1400x900.
- `--drag-fp U1:-6,-3` drags footprint U1 by (-6, -3) mm from its center. With any drag, the readouts matched by `--expect-change` (default every `.ax-value`) must change, or the check fails. Several drags run in order.
- `check.args` in the demo dir is appended to the arguments, so `check-all.sh` replays your drag.
- Use `tile-<id>` ids for `--expect-change`: tile `len` is `#tile-len`.
- `--eval` runs a JS expression after the drags and prints the result, for asserting your own state.
- The fps it prints is headless without a GPU; judge smoothness in a real browser.
