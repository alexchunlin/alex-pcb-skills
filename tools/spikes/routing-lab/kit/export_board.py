"""export_board: one .kicad_pcb -> kit/boards/<name>.js for the routing lab (assigns LAB_BOARDS.<name>).

    KICAD_PY=/Applications/KiCad/KiCad.app/Contents/Frameworks/Python.framework/Versions/Current/bin/python3
    $KICAD_PY -I tools/spikes/routing-lab/kit/export_board.py BOARD.kicad_pcb NAME [--default]

Runs under KiCad's own Python (pcbnew). Geometry calls (pad and zone polygons, board outline, stackup parse) follow
the kicad-view skill's extractor (skills/kicad-view/scripts/kiview_board.py). Units are mm, y down, KiCad frame.
Net `intent` is a name/class HEURISTIC, not a simulation; see README.
"""
import json, math, os, re, sys
import pcbnew

ERR = 5000  # nm, arc-to-polygon error


def mm(v):
    return round(v / 1e6, 4)


def ring(c):
    return [[mm(c.CPoint(i).x), mm(c.CPoint(i).y)] for i in range(c.PointCount())]


def polys(ps):
    """SHAPE_POLY_SET -> [{outer:[[x,y]...], holes:[[[x,y]...]...]}]"""
    out = []
    for i in range(ps.OutlineCount()):
        o = ring(ps.Outline(i))
        if len(o) < 3:
            continue
        out.append({"outer": o, "holes": [h for h in (ring(ps.Hole(i, j)) for j in range(ps.HoleCount(i))) if len(h) >= 3]})
    return out


def stackup(path):
    txt = open(path, errors="ignore").read(400000)
    m = re.search(r"\(stackup\b", txt)
    if not m:
        return []
    i, depth, j = m.start(), 0, m.start()
    while j < len(txt):
        depth += txt[j] == "("
        depth -= txt[j] == ")"
        j += 1
        if depth == 0:
            break
    rows = []
    for lm in re.finditer(r'\(layer\s+"([^"]+)"((?:[^()]|\([^()]*\))*)\)', txt[i:j]):
        f = dict(re.findall(r'\((\w+)\s+"?([^")]*)"?\)', lm[2]))
        t = f.get("type", "")
        if t == "copper" or lm[1].startswith("dielectric"):
            try:
                th = float(f.get("thickness", 0) or 0)
            except ValueError:
                th = 0.0
            row = {"name": lm[1], "type": t, "thickness": th}
            if f.get("material"):
                row["material"] = f["material"]
            if f.get("epsilon_r"):
                try:
                    row["er"] = float(f["epsilon_r"])
                except ValueError:
                    pass
            rows.append(row)
    return rows


SHAPES = {}
for k in ("CIRCLE", "RECTANGLE", "OVAL", "TRAPEZOID", "ROUNDRECT", "CHAMFERED_RECT", "CUSTOM"):
    v = getattr(pcbnew, "PAD_SHAPE_" + k, None)
    if v is not None:
        SHAPES[v] = k.lower()


def intent(name, cls, npads):
    """Heuristic per-net intent from its name and class. Not physics."""
    full = name.upper()
    n = re.split(r"[/.]", full.lstrip("/"))[-1]
    it = {"kind": "signal", "amps": 0.01, "aggressor": False, "sensitive": False, "heuristic": True}
    if full.startswith("UNCONNECTED") or re.search(r"(^|[._])NC_", full) or n.startswith("NC_"):
        it.update(kind="nc", amps=0.0)
        return it
    if re.search(r"(^|[^A-Z])(A|D|P|S)?GND|VSS|^0V|EARTH|SHIELD", n):
        it.update(kind="ground", amps=1.0)
        return it
    if re.search(r"^(\+|-)?\d+V\d*|^V(CC|DD|IN|BUS|BAT|SYS|MOT|M|S|PWR|AA|IO|REF|CORE)|^\+?3V3|^\+?5V|^\+?12V|^VBUS|^PWR|^V\d|^VM$|VMOTOR|_VIN$|VOUT", n):
        a = 0.5
        if re.search(r"MOT|VM$|12V|24V|VIN|VBAT|VS$", n):
            a = 3.0
        elif re.search(r"VBUS|5V", n):
            a = 1.0
        elif re.search(r"VREF|AVDD|VDDA|AVCC", n):
            a = 0.01
            it["sensitive"] = True
        it.update(kind="power", amps=a)
        return it
    if re.search(r"(_|\b)(D[PN]|[PN])$|D\+|D-|USB_?D|_P$|_N$|DP$|DM$", n):
        it.update(kind="diff_pair", amps=0.02, aggressor=True, sensitive=True)
        return it
    if re.search(r"CLK|SCK|SCL|XTAL|XIN|XOUT|OSC|MCLK|BCLK|LRCK", n):
        it.update(kind="clock", amps=0.02, aggressor=True, sensitive=bool(re.search(r"XTAL|XIN|XOUT|OSC", n)))
        return it
    if re.search(r"(^|_)(OUT[AB12]?|PHASE|SW|LX|MOTOR|MOT_?[AB+-]|M[AB+-]|AOUT|BOUT|OUTA|OUTB)(\d|_|$)|^SW|PH[ABC]", n):
        it.update(kind="power", amps=2.0, aggressor=True)
        return it
    if re.search(r"SENSE|ISNS|CS[AB]?$|ADC|AIN|FB|VREF|ANALOG|NTC|THERM|IPROPI", n):
        it.update(sensitive=True)
    if re.search(r"PWM|IN[12]$|EN$", n):
        it.update(aggressor=True)
    if cls and cls.upper() not in ("DEFAULT", ""):
        c = cls.upper()
        if "POWER" in c or "PWR" in c:
            it.update(kind="power", amps=max(it["amps"], 1.0))
        if "DIFF" in c or "USB" in c:
            it.update(kind="diff_pair")
    return it


def main():
    src, name = sys.argv[1], sys.argv[2]
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "boards")
    os.makedirs(out_dir, exist_ok=True)
    b = pcbnew.LoadBoard(src)
    ds = b.GetDesignSettings()
    cu = list(b.GetEnabledLayers().CuStack())
    cuset = set(cu)
    lname = {l: str(pcbnew.LayerName(l)) for l in cu}

    nets, nidx = [], {}

    def N(item):
        n = str(item.GetNetname()) if hasattr(item, "GetNetname") else ""
        if n not in nidx:
            try:
                c = str(item.GetNetClassName())
            except Exception:
                c = ""
            nidx[n] = len(nets)
            nets.append({"name": n, "class": c, "pads": []})
        return nidx[n]
    nidx[""] = 0
    nets.append({"name": "", "class": "", "pads": []})

    fps, pads = [], []
    for fp in b.GetFootprints():
        fi = len(fps)
        pos = fp.GetPosition()
        side = "B" if fp.IsFlipped() else "F"
        crt = []
        try:
            ps = fp.GetCourtyard(pcbnew.B_CrtYd if side == "B" else pcbnew.F_CrtYd)
            pl = polys(ps)
            if pl:
                crt = pl[0]["outer"]
        except Exception:
            pass
        try:
            r = fp.GetBoundingBox(False, False)
        except TypeError:
            r = fp.GetBoundingBox()
        body = [mm(r.GetLeft()), mm(r.GetTop()), mm(r.GetRight()), mm(r.GetBottom())]
        if not crt:
            crt = [[body[0], body[1]], [body[2], body[1]], [body[2], body[3]], [body[0], body[3]]]
        pidx = []
        for pad in fp.Pads():
            on = [l for l in pad.GetLayerSet().Seq() if l in cuset]
            if not on:
                continue
            p = pad.GetPosition()
            try:
                sz = pad.GetSize(on[0])
            except TypeError:
                sz = pad.GetSize()
            ps = pcbnew.SHAPE_POLY_SET()
            try:
                pad.TransformShapeToPolygon(ps, on[0], 0, ERR, pcbnew.ERROR_INSIDE)
            except Exception:
                pass
            pl = polys(ps)
            try:
                shp = SHAPES.get(pad.GetShape(on[0]), "custom")
            except TypeError:
                shp = SHAPES.get(pad.GetShape(), "custom")
            drill = 0
            if pad.HasHole():
                ds_ = pad.GetDrillSize()
                drill = mm(min(ds_.x, ds_.y))
            ni = N(pad)
            rec = {"fp": fi, "ref": str(fp.GetReference()), "num": str(pad.GetNumber()), "net": ni,
                   "shape": shp, "w": mm(sz.x), "h": mm(sz.y), "x": mm(p.x), "y": mm(p.y),
                   "rot": round(pad.GetOrientationDegrees(), 3), "layers": [lname[l] for l in on], "drill": drill,
                   "poly": pl[0]["outer"] if pl else [], "dx": mm(p.x - pos.x), "dy": mm(p.y - pos.y)}
            if pad.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH:
                rec["npth"] = True
            pidx.append(len(pads))
            if ni:
                nets[ni]["pads"].append(len(pads))
            pads.append(rec)
        fps.append({"ref": str(fp.GetReference()), "value": str(fp.GetValue()), "x": mm(pos.x), "y": mm(pos.y),
                    "rot": round(fp.GetOrientationDegrees(), 3), "side": side, "courtyard": crt, "bbox": body,
                    "pads": pidx, "lib": str(fp.GetFPID().GetUniStringLibId())})

    tracks, vias = [], []
    for t in b.GetTracks():
        c = t.GetClass()
        n = N(t)
        if c == "PCB_VIA":
            p = t.GetPosition()
            try:
                dia = t.GetWidth(t.TopLayer())
            except TypeError:
                dia = t.GetWidth()
            vias.append({"x": mm(p.x), "y": mm(p.y), "d": mm(dia), "drill": mm(t.GetDrillValue()), "net": n,
                         "layers": [lname.get(t.TopLayer(), "F.Cu"), lname.get(t.BottomLayer(), "B.Cu")]})
        elif t.GetLayer() in cuset:
            s, e = t.GetStart(), t.GetEnd()
            L = lname[t.GetLayer()]
            if c == "PCB_ARC":
                # flatten arcs into short segments so every track is a straight segment
                m = t.GetMid()
                pts = arc_pts((s.x, s.y), (m.x, m.y), (e.x, e.y))
                for a, bb in zip(pts, pts[1:]):
                    tracks.append({"layer": L, "net": n, "w": mm(t.GetWidth()), "x1": mm(a[0]), "y1": mm(a[1]),
                                   "x2": mm(bb[0]), "y2": mm(bb[1]), "arc": True})
            else:
                tracks.append({"layer": L, "net": n, "w": mm(t.GetWidth()), "x1": mm(s.x), "y1": mm(s.y),
                               "x2": mm(e.x), "y2": mm(e.y)})

    zones = []
    for z in b.Zones():
        if z.GetIsRuleArea():
            continue
        n = N(z)
        for l in z.GetLayerSet().Seq():
            if l not in cuset:
                continue
            ol = polys(z.Outline())
            fill = polys(z.GetFilledPolysList(l))
            zones.append({"net": n, "layer": lname[l], "name": str(z.GetZoneName()), "priority": int(z.GetAssignedPriority()),
                          "outline": ol[0]["outer"] if ol else [], "fill": fill})

    outline = []
    ops = pcbnew.SHAPE_POLY_SET()
    try:
        ok = b.GetBoardPolygonOutlines(ops, False)
    except TypeError:
        ok = b.GetBoardPolygonOutlines(ops)
    if ok:
        outline = polys(ops)
    if not outline:
        r = b.GetBoardEdgesBoundingBox()
        outline = [{"outer": [[mm(r.GetLeft()), mm(r.GetTop())], [mm(r.GetRight()), mm(r.GetTop())],
                              [mm(r.GetRight()), mm(r.GetBottom())], [mm(r.GetLeft()), mm(r.GetBottom())]], "holes": []}]
    xs = [p[0] for p in outline[0]["outer"]]
    ys = [p[1] for p in outline[0]["outer"]]

    # design rules and netclasses
    rules = {"clearance": mm(ds.m_MinClearance), "track_min": mm(ds.m_TrackMinWidth), "via_min": mm(ds.m_ViasMinSize),
             "drill_min": mm(ds.m_MinThroughDrill), "hole_clearance": mm(getattr(ds, "m_HoleClearance", 0))}
    classes = {}
    try:
        ns = ds.m_NetSettings
        dc = ns.GetDefaultNetclass()
        allc = [("Default", dc)] + [(str(k), v) for k, v in ns.GetNetclasses().items()]
        for k, v in allc:
            classes[k] = {"clearance": mm(v.GetClearance()), "track": mm(v.GetTrackWidth()),
                          "via": mm(v.GetViaDiameter()), "via_drill": mm(v.GetViaDrill())}
        rules["clearance"] = max(rules["clearance"], classes["Default"]["clearance"])
        rules["track"] = classes["Default"]["track"]
    except Exception as ex:
        rules["netclass_error"] = str(ex)

    for i, n in enumerate(nets):
        n["id"] = i
        n["intent"] = intent(n["name"], n["class"], len(n["pads"])) if i else None

    data = {"name": name, "file": os.path.relpath(src), "units": "mm", "kicad": str(pcbnew.Version()),
            "bbox": [min(xs), min(ys), max(xs), max(ys)], "outline": outline[0]["outer"],
            "outline_holes": outline[0]["holes"] + [h["outer"] for h in outline[1:]],
            "thickness": mm(ds.GetBoardThickness()), "layers": [lname[l] for l in cu], "stackup": stackup(src),
            "rules": rules, "netclasses": classes, "nets": nets, "footprints": fps, "pads": pads,
            "tracks": tracks, "vias": vias, "zones": zones}
    path = os.path.join(out_dir, name + ".js")
    with open(path, "w") as f:
        f.write("// generated by kit/export_board.py from %s; do not edit\n" % os.path.relpath(src))
        f.write("window.LAB_BOARDS = window.LAB_BOARDS || {};\n")
        f.write("window.LAB_BOARDS[%s] = " % json.dumps(name))
        json.dump(data, f, separators=(",", ":"))
        f.write(";\n")
    print("EXPORT %s: %d layers, %d fps, %d pads, %d nets, %d tracks, %d vias, %d zones, %.0f kB" % (
        name, len(cu), len(fps), len(pads), len(nets) - 1, len(tracks), len(vias), len(zones), os.path.getsize(path) / 1024))


def arc_pts(s, m, e, n=8):
    ax, ay = s; bx, by = m; cx, cy = e
    d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
    if abs(d) < 1e-9:
        return [s, e]
    ux = ((ax * ax + ay * ay) * (by - cy) + (bx * bx + by * by) * (cy - ay) + (cx * cx + cy * cy) * (ay - by)) / d
    uy = ((ax * ax + ay * ay) * (cx - bx) + (bx * bx + by * by) * (ax - cx) + (cx * cx + cy * cy) * (bx - ax)) / d
    r = math.hypot(ax - ux, ay - uy)
    a0, am, a1 = (math.atan2(p[1] - uy, p[0] - ux) for p in (s, m, e))

    def norm(a):
        while a < 0:
            a += 2 * math.pi
        return a
    sweep = norm(a1 - a0)
    if norm(am - a0) > sweep:
        sweep -= 2 * math.pi
    return [(ux + r * math.cos(a0 + sweep * k / n), uy + r * math.sin(a0 + sweep * k / n)) for k in range(n + 1)]


if __name__ == "__main__":
    main()
