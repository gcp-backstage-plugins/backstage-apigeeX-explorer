#!/usr/bin/env python3
"""Build the two README diagrams as .excalidraw files (light + dark).

Usage: python3 gen.py OUTDIR
Writes functional (who does what, and what the code does with it) and
architecture (what the repository is made of), each as NAME.excalidraw and
NAME-dark.excalidraw. Layout as code: fixed coordinates, fixed seeds, so a
second run gives the same files. Evidence rule: a box or an arrow exists only
if the code on the default branch does it; planned work is never drawn.
"""

import json
import random
import sys

LIGHT = {"bg": "#ffffff", "ink": "#1e1e1e", "muted": "#6b737c", "claude": "#d97757", "stop": "#c92a2a"}
DARK = {"bg": "#0d1117", "ink": "#d0d7de", "muted": "#8b949e", "claude": "#d97757", "stop": "#ff8787"}
# light fill -> dark fill (same hue, low luminance)
FILLS = {
    "blue": ("#a5d8ff", "#1b3a57"),
    "green": ("#b2f2bb", "#1d4428"),
    "teal": ("#c3fae8", "#143f37"),
    "red": ("#ffc9c9", "#562525"),
    "violet": ("#d0bfff", "#35275c"),
    "yellow": ("#ffec99", "#4a3f12"),
    "claude": ("#f9d9cb", "#5c2f1f"),
    "gray": ("#e9ecef", "#262c33"),
    "none": ("transparent", "transparent"),
}
EXCALIFONT = 5
CHAR_W = 0.5  # average glyph width / font size, enough to size free text


class Scene:
    def __init__(self, dark):
        self.dark = dark
        self.pal = DARK if dark else LIGHT
        self.els = []
        self.n = 0
        self.rnd = random.Random(42)

    def _base(self, kind, x, y, w, h, **kw):
        self.n += 1
        el = {
            "id": f"{kind[:2]}{self.n}",
            "type": kind,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "angle": 0,
            "strokeColor": self.pal["ink"],
            "backgroundColor": "transparent",
            "fillStyle": "solid",
            "strokeWidth": 2,
            "strokeStyle": "solid",
            "roughness": 1,
            "opacity": 100,
            "groupIds": [],
            "frameId": None,
            "roundness": None,
            "seed": self.rnd.randint(1, 2**31 - 1),
            "version": 1,
            "versionNonce": self.rnd.randint(1, 2**31 - 1),
            "isDeleted": False,
            "boundElements": [],
            "updated": 1,
            "link": None,
            "locked": False,
        }
        el.update(kw)
        self.els.append(el)
        return el

    def text(self, x, y, s, size=20, align="left", w=None, color=None, container=None, valign="top"):
        lines = s.split("\n")
        h = len(lines) * size * 1.25
        if w is None:
            w = max(len(line) for line in lines) * size * CHAR_W
        return self._base(
            "text",
            x,
            y,
            w,
            h,
            text=s,
            originalText=s,
            fontSize=size,
            fontFamily=EXCALIFONT,
            textAlign=align,
            verticalAlign=valign,
            containerId=container,
            lineHeight=1.25,
            autoResize=True,
            strokeColor=self.pal.get(color, color) or self.pal["ink"],
        )

    def note(self, x, y, s, size=18, color="muted"):
        return self.text(x, y, s, size=size, color=color)

    def box(self, x, y, w, h, label="", fill="gray", size=20, dashed=False, ellipse=False, stroke=None, width=2):
        el = self._base(
            "ellipse" if ellipse else "rectangle",
            x,
            y,
            w,
            h,
            backgroundColor=FILLS[fill][1 if self.dark else 0],
            strokeStyle="dashed" if dashed else "solid",
            strokeWidth=width,
            strokeColor=self.pal.get(stroke, stroke) or self.pal["ink"],
            roundness=None if ellipse else {"type": 3},
        )
        if label:
            th = (label.count("\n") + 1) * size * 1.25
            t = self.text(
                x + 6, y + (h - th) / 2, label, size=size, align="center", w=w - 12, container=el["id"], valign="middle"
            )
            el["boundElements"].append({"type": "text", "id": t["id"]})
        return el

    def frame(self, x, y, w, h, title, size=22, stroke="muted", width=2):
        el = self.box(x, y, w, h, fill="none", stroke=stroke, width=width)
        self.text(x + 14, y + 10, title, size=size, color=stroke)
        return el

    def arrow(self, pts, both=False, dashed=False, start=None, end=None, color=None):
        x0, y0 = pts[0]
        rel = [[px - x0, py - y0] for px, py in pts]
        xs = [p[0] for p in rel]
        ys = [p[1] for p in rel]
        el = self._base(
            "arrow",
            x0,
            y0,
            max(xs) - min(xs),
            max(ys) - min(ys),
            points=rel,
            lastCommittedPoint=None,
            startArrowhead="arrow" if both else None,
            endArrowhead="arrow",
            elbowed=False,
            strokeStyle="dashed" if dashed else "solid",
            strokeColor=self.pal.get(color, color) or self.pal["ink"],
            roundness={"type": 2} if len(pts) == 2 else None,
            startBinding=None,
            endBinding=None,
        )
        for key, tgt in (("startBinding", start), ("endBinding", end)):
            if tgt is not None:
                el[key] = {"elementId": tgt["id"], "focus": 0, "gap": 4}
                tgt["boundElements"].append({"type": "arrow", "id": el["id"]})
        return el

    def doc(self):
        return {
            "type": "excalidraw",
            "version": 2,
            "source": "docs/diagrams/gen.py",
            "elements": self.els,
            "appState": {"viewBackgroundColor": self.pal["bg"], "gridSize": None},
            "files": {},
        }


def functional(dark):
    """Two lanes: what runs once the backend plugin is installed, and what is built but only called by tests."""
    s = Scene(dark)
    s.text(40, 20, "Apigee X explorer: how it works for a platform team", size=30)
    s.note(40, 66, "pre-alpha · solid box: code of this repository · dashed box: outside it")

    s.frame(40, 110, 860, 330, "Runs today: the backend plugin")
    team = s.box(60, 166, 230, 100, "Platform team\nwrites app-config", fill="gray", dashed=True, ellipse=True, size=19)
    start = s.box(350, 166, 250, 100, "Backend plugin starts\nchecks every key of\napigeeExplorer", fill="green")
    log = s.box(350, 340, 250, 80, "Backend log\neach wrong key, by name", fill="yellow", size=19)
    health = s.box(660, 166, 220, 100, "GET /health\nstatus: ok", fill="blue")
    s.arrow([(290, 216), (350, 216)], start=team, end=start)
    s.arrow([(600, 216), (660, 216)], start=start, end=health)
    s.arrow([(475, 266), (475, 340)], start=start, end=log)
    s.text(490, 282, "wrong or missing\nsection", size=18)
    spaces = s.box(60, 340, 230, 80, "Spaces source\nreads spaces.json", fill="green", size=19)
    s.arrow([(350, 250), (270, 340)], start=start, end=spaces)
    s.note(590, 122, "the plugin starts in every case")
    ann = s.box(660, 340, 220, 80, "Annotation source\nreads the catalog", fill="green", size=19)
    s.arrow([(600, 256), (750, 340)], start=start, end=ann)

    s.frame(40, 480, 860, 180, "Runs today: the scheduled inventory")
    apigee = s.box(60, 530, 230, 110, "Apigee X\nManagement API\n(fixtures in tests)", fill="violet", dashed=True)
    client = s.box(350, 530, 250, 110, "Read-only client\nlisted GETs only,\nrate-limited", fill="green")
    snap = s.box(660, 530, 220, 110, "Snapshot store\nPostgreSQL, one\nper organization", fill="teal")
    s.arrow([(290, 585), (350, 585)], start=apigee, end=client)
    s.arrow([(600, 585), (660, 585)], start=client, end=snap)

    s.frame(40, 680, 860, 480, "Built and tested, not called by the plugin yet", stroke="stop")
    files = s.box(60, 735, 230, 110, "Adopter's file\ndesired-state.json", fill="gray", dashed=True)
    readers = s.box(350, 735, 250, 110, "Contract reader\ntyped data, or\nlocated errors", fill="green")
    s.arrow([(290, 790), (350, 790)], start=files, end=readers)

    engines = s.frame(60, 890, 820, 200, "Pure engines", stroke="ink")
    s.box(80, 940, 240, 130, "Spaces\none Space per proxy,\nunassigned or conflict", fill="yellow", size=19)
    s.box(340, 940, 250, 130, "Matrix\nper environment: revision,\nabsent or unknown", fill="yellow", size=19)
    s.box(610, 940, 250, 130, "Drift\nmissing, unmanaged,\nchanged, in sync...", fill="yellow", size=19)
    s.arrow([(475, 845), (475, 890)], start=readers, end=engines)
    s.text(490, 854, "what should be", size=18)
    s.arrow([(770, 640), (770, 890)], start=snap, end=engines)
    s.text(690, 700, "what is", size=18)

    s.text(60, 1112, "Not there yet: data API, screens, dormancy.", size=20, color="stop")
    return s.doc()


def architecture(dark):
    """Packages, contracts, fixtures and checks of the repository, and what sits outside it."""
    s = Scene(dark)
    s.text(40, 20, "Apigee X explorer: what it is made of", size=30)
    s.note(40, 66, "pre-alpha · solid box: in this repository · dashed box: outside it")

    app = s.box(40, 110, 640, 80, "Backstage app of the adopter\nadds the packages it wants", fill="gray", dashed=True)
    apigee = s.box(720, 110, 180, 80, "Apigee X\nManagement API", fill="violet", dashed=True)

    s.frame(40, 270, 860, 390, "plugins/")
    fe = s.box(60, 322, 250, 130, "apigee-explorer\nfrontend plugin:\nregisters, no screen yet", fill="blue", size=19)
    mod = "catalog-backend-\nmodule-apigee-explorer\nregisters, empty"
    cat = s.box(335, 322, 250, 130, mod, fill="blue", size=19)
    be = s.box(610, 322, 270, 130, "apigee-explorer-backend\nconfig check, /health,\ninventory to PostgreSQL", fill="green", size=19)
    lab = "apigee-explorer-common\nconfiguration reader · contracts (Zod) · data model\nengines: Spaces, matrix, drift"
    com = s.box(60, 530, 820, 110, lab, fill="green")
    s.arrow([(185, 322), (185, 190)], start=fe, end=app)
    s.arrow([(460, 322), (460, 190)], start=cat, end=app)
    s.arrow([(650, 322), (650, 190)], start=be, end=app)
    s.text(200, 224, "plug into", size=18)
    s.arrow([(820, 322), (820, 190)], start=be, end=apigee)
    s.text(682, 210, "GET only,\non a schedule", size=18)
    s.arrow([(185, 452), (185, 530)], start=fe, end=com)
    s.text(200, 478, "imports", size=18)
    s.arrow([(745, 452), (745, 530)], start=be, end=com)
    s.text(760, 478, "imports", size=18)

    sch = s.box(60, 740, 250, 110, "schemas/\nJSON Schemas of the\ntwo adopter files", fill="teal")
    fix = s.box(335, 740, 250, 110, "fixtures/\nsynthetic Apigee\nresponses", fill="teal")
    tpl = s.box(610, 740, 270, 110, "templates/\nexample app-config", fill="teal")
    s.arrow([(185, 640), (185, 740)], start=com, end=sch)
    s.text(200, 682, "generates", size=18)
    s.arrow([(460, 740), (460, 640)], start=fix, end=com)
    s.text(475, 682, "feed the tests", size=18)
    s.arrow([(745, 740), (745, 640)], start=tpl, end=com)
    s.text(760, 682, "checked by a test", size=18)

    ci = s.box(335, 900, 250, 110, ".github/workflows/\nCI on a ready PR,\nscheduled updates", fill="yellow")
    scr = s.box(60, 900, 215, 110, "scripts/\nguards, and the\nlocal CI replay", fill="yellow")
    har = s.box(645, 900, 235, 110, ".harness/\nrules and checks,\nvendored", fill="yellow")
    s.arrow([(335, 955), (275, 955)], start=ci, end=scr)
    s.text(290, 920, "runs", size=18)
    s.arrow([(585, 955), (645, 955)], start=ci, end=har)
    s.text(597, 920, "runs", size=18)
    bel = s.box(335, 1100, 545, 80, "Belayline repository\nshared harness", fill="gray", dashed=True)
    s.arrow([(460, 1010), (460, 1100)], start=ci, end=bel)
    s.text(475, 1042, "calls its workflows", size=18)
    s.arrow([(762, 1100), (762, 1010)], start=bel, end=har)
    s.text(777, 1042, "copied into", size=18)
    return s.doc()


def main():
    out = sys.argv[1]
    for name, fn in (("functional", functional), ("architecture", architecture)):
        for dark, suffix in ((False, ""), (True, "-dark")):
            with open(f"{out}/{name}{suffix}.excalidraw", "w", encoding="utf-8", newline="\n") as f:
                json.dump(fn(dark), f, indent=1)
                f.write("\n")


if __name__ == "__main__":
    main()
