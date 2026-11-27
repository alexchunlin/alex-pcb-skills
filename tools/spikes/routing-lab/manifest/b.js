(window.LAB_MANIFEST = window.LAB_MANIFEST || []);
/* Stream B topology: demos 06 to 10. Entry format is in kit/README.md. */
window.LAB_MANIFEST.push({
  num: "06", slug: "rubber-band-sketch", title: "Rubber-band sketch", stream: "B topology",
  idea: "Scribble from pad to pad on either layer; the band keeps only which side of each pad you passed, tightens to the shortest legal route, follows parts when they move, and pulls on them.",
  assumption: "A rough scribble is enough input for a route: after it tightens, you do not want to place or move a single vertex.",
  path: "demos/06-rubber-band-sketch/index.html",
  shot: "shots/06-rubber-band-sketch.png",
  status: "ready"
});
window.LAB_MANIFEST.push({
  num: "07", slug: "gap-gauges", title: "Gap gauges", stream: "B topology",
  idea: "The board as plumbing: every gap between pads shows how many tracks fit and how many nets are asking, re-flowed live as you drag parts. No traces drawn. A guess-first mode tests you against the ratsnest.",
  assumption: "A capacity-against-demand gauge on every gap shows where a placement will fail before any trace exists, better than the ratsnest does.",
  path: "demos/07-gap-gauges/index.html",
  shot: "shots/07-gap-gauges.png",
  status: "ready"
});
window.LAB_MANIFEST.push({
  num: "08", slug: "uncross", title: "Uncross", stream: "B topology",
  idea: "Placement as a crossing puzzle: pick up a part and the board is tinted with the score you would get at each legal drop spot; two-colouring the crossing graph gives layers and a via estimate.",
  assumption: "Crossing count, shown live with its landscape, is a good enough objective to place by: a placement driven to low crossings is one you would accept.",
  path: "demos/08-uncross/index.html",
  shot: "shots/08-uncross-held.png",
  status: "ready"
});
window.LAB_MANIFEST.push({
  num: "09", slug: "homotopy-explorer", title: "Homotopy explorer", stream: "B topology",
  idea: "Click a connection and see every topologically distinct way to route it, each tightened and ranked; scroll through them and commit one. The shipped route is ranked among them.",
  assumption: "For any one connection the routes worth considering are few: the one you would pick is in the top five by cost, so choosing from a list beats drawing.",
  path: "demos/09-homotopy-explorer/index.html",
  shot: "shots/09-homotopy-explorer.png",
  status: "ready"
});
window.LAB_MANIFEST.push({
  num: "10", slug: "soft-topology", title: "Soft topology", stream: "B topology",
  idea: "All nets at once as ghosts that pass through each other at a cost, each point with a continuous layer coordinate; hardness anneals overlap into a hard rule and layer changes into vias. No discrete search.",
  assumption: "Continuous physics can polish a topology but cannot find one: annealing alone ends DRC-legal in fewer than half of runs, and worse than the shipped routing when it does.",
  path: "demos/10-soft-topology/index.html",
  shot: "shots/10-soft-topology.png",
  status: "ready"
});
