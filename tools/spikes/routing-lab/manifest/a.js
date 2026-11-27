(window.LAB_MANIFEST = window.LAB_MANIFEST || []);
window.LAB_MANIFEST.push({
  num: "01", slug: "squeeze", title: "Squeeze: the board in a vise", stream: "A bodies",
  idea: "Drag a board edge inward; parts slide and the real traces follow as taut bands at rule clearance until the layout jams, and the jam chain is drawn.",
  assumption: "Squeezing the outline reaches a smaller legal layout than moving parts one at a time, and the jam chain it stops on is the bottleneck you would name yourself.",
  path: "demos/01-squeeze/index.html", shot: "shots/01-squeeze.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "02", slug: "shove-all", title: "Shove-all: the trace you draw pushes parts too", stream: "A bodies",
  idea: "Draw a trace by hand; its head shoulders other traces aside, and when they run out of room the parts behind them slide too, lightest first.",
  assumption: "When parts yield to the trace being drawn, you finish routes you would otherwise stop and re-place for, and the part moves it makes are ones you would accept.",
  path: "demos/02-shove-all/index.html", shot: "shots/02-shove-all.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "03", slug: "spring-place", title: "Spring-place: anneal the placement by hand", stream: "A bodies",
  idea: "Every airwire is a spring and decoupling caps pull toward their pins; a temperature slider and a heat brush under the cursor shake parts out of local minima.",
  assumption: "Springs plus heat applied by hand beat the shipped placement on airwire length and crossings within two minutes, with a few held parts as steering.",
  path: "demos/03-spring-place/index.html", shot: "shots/03-spring-place.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "04", slug: "pressure-copper", title: "Pressure copper: traces inflate to their current", stream: "A bodies",
  idea: "Nobody types a width: each trace inflates toward the width its current needs until it presses on a neighbor, leaving labeled necks where the layout cannot deliver.",
  assumption: "If widths come from inflation against neighbors, the necks shown are the places you would widen by hand, and moving a part to relieve one beats editing widths.",
  path: "demos/04-pressure-copper/index.html", shot: "shots/04-pressure-copper.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "05", slug: "noodle", title: "Noodle: traces are ropes that keep their length", stream: "A bodies",
  idea: "A matched trace is a rope of fixed length with bend stiffness; move a part closer and it buckles into a tuning meander by itself.",
  assumption: "A rope with conserved length puts its meanders where you would accept them while you move parts, so matched nets never need a separate tuning pass.",
  path: "demos/05-noodle/index.html", shot: "shots/05-noodle.png", status: "ready"
});
