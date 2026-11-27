(window.LAB_MANIFEST = window.LAB_MANIFEST || []).push(
  {
    num: "16", slug: "node-graph", title: "Node graph", stream: "D generative",
    idea: "The board stores no positions and no tracks, only a node graph. Scrub a number or rewire a socket and placement and routing regenerate under your hand.",
    assumption: "A layout written as a rewireable recipe lets you see more usable alternatives in five minutes than dragging parts does.",
    path: "demos/16-node-graph/index.html", status: "ready"
  },
  {
    num: "17", slug: "bus-curve", title: "Bus curve", stream: "D generative",
    idea: "A bus is one ribbon: draw a spine, edit a cross-section, and the members order, fan out and length-match themselves while you drag.",
    assumption: "Routing a bus as one spine plus a cross-section is faster than N single traces, and the automatic ordering, fan-out and length matching need no hand repair.",
    path: "demos/17-bus-curve/index.html", status: "ready"
  },
  {
    num: "18", slug: "voronoi-copper", title: "Voronoi copper", stream: "D generative",
    idea: "No traces. Every net grows a copper territory from its pads, borders are clearance gaps, and current is the pressure that decides who gets the area.",
    assumption: "For a power stage, copper as a partition of the plane gives a layout you would rather ship than traces, and pushing borders is enough control.",
    path: "demos/18-voronoi-copper/index.html", status: "ready"
  },
  {
    num: "19", slug: "growth-routing", title: "Growth routing", stream: "D generative",
    idea: "Every net is a slime mold: all nets grow at once, short uncontested tubes thicken, the rest starve. You garden with repellent, food and pruning.",
    assumption: "Watching all nets compete for space at once, and steering with paint, gets you to a topology you accept faster than routing net by net.",
    path: "demos/19-growth-routing/index.html", status: "ready"
  },
  {
    num: "20", slug: "consequence-preview", title: "Consequence preview", stream: "D generative",
    idea: "While you draw one trace, every unrouted net is ghost-routed around it and the bill it charges the rest of the board counts up before you commit.",
    assumption: "Seeing every unrouted net's ghost and the total-cost change while drawing one trace changes where you put it.",
    path: "demos/20-consequence-preview/index.html", status: "ready"
  }
);
