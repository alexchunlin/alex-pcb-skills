(window.LAB_MANIFEST = window.LAB_MANIFEST || []);
/* Stream C fields: demos 11 to 15. Claim under test across the stream:
   a field shown live while routing changes the route a person draws.
   Every demo has a Field on/off toggle (F) and a Blind test that scores a blind route against a field route. */
window.LAB_MANIFEST.push({
  num: "11", slug: "coupling-glow", title: "Coupling glow", stream: "C fields",
  idea: "Crosstalk glows pink in every gap as you drag a trace, over a quiet-field map of mV picked up per mm; hold S and every trace spreads into free room.",
  assumption: "With the glow on, Alex picks a different channel and the worst victim's noise falls 30 % or more for at most 10 % more length.",
  path: "demos/11-coupling-glow/index.html", shot: "shots/11-coupling-glow.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "12", slug: "return-path", title: "Return path", stream: "C fields",
  idea: "Return current on the ground plane follows the trace like a shadow; cut the plane with a knife and watch it detour, loop area counted in mm².",
  assumption: "Seeing the return current makes Alex reroute a trace over a plane gap he would have left blind: loop area at most half.",
  path: "demos/12-return-path/index.html", shot: "shots/12-return-path.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "13", slug: "current-heat", title: "Current and heat", stream: "C fields",
  idea: "Paint a power net as one copper shape; current density and temperature rise solve under the brush, idle copper goes gray.",
  assumption: "With the solve live, Alex meets the same limits (20 °C rise, 50 mV drop) with 25 % less copper than his blind shape, or fixes a neck it had.",
  path: "demos/13-current-heat/index.html", shot: "shots/13-current-heat.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "14", slug: "cost-landscape", title: "Cost landscape", stream: "C fields",
  idea: "The board as terrain: extra cost of routing through each point, one arrow per design concern on every vertex, weights as sliders, layer hops priced per crossing.",
  assumption: "With landscape and arrows on, Alex's hand route ends within 10 % of the optimum where his blind route is over 25 % off.",
  path: "demos/14-cost-landscape/index.html", shot: "shots/14-cost-landscape.png", status: "ready"
});
window.LAB_MANIFEST.push({
  num: "15", slug: "impedance-ribbon", title: "Impedance ribbon", stream: "C fields",
  idea: "The trace colored by local impedance with a live TDR strip chart and the receiver's edge, re-simulated as you drag, and the rise time below which it matters.",
  assumption: "A live ribbon and TDR change where Alex crosses plane voids and neck-downs, and tell him the rise time below which it matters.",
  path: "demos/15-impedance-ribbon/index.html", shot: "shots/15-impedance-ribbon.png", status: "ready"
});
