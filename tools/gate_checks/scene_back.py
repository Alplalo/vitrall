"""The gate `scene_back`: a scene left, for another, comes back whole: every structure in it, and all that was done to them.

Two views get the same work on two structures in one space: styles, rules, a copy, a hidden object, sets, labels, a measure, a
surface, the interactions, the box, a turned and clipped camera, a look and a plate, a step undone. One of them then opens
other scenes, works there and returns; its twin never leaves. From there both must be the same view: the same session
file, the same figure, and the same answers and figure after lines that read what came before (undo, redo, the selection
before). `open NAME fresh` starts it again; a session opened is a scene of its own, which takes no other's place. In the
page, the menu says what each scene holds, and a choice in it brings back both structures."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import time
from pathlib import Path

from .common import fail, read_png
from .driven_page import drive

SIZE = "480 360"
WORK = """distance resi 57 and name NE2, resi 195 and name OG
surface resn BEN
overlaps resi 40-60
add dna
style licorice
color #ff00ff, object tryp and resn BEN
object lig = object tryp and resn BEN
object dna off
show cartoon, object tryp and protein
define pocket = byres within 5 of object lig
label object tryp and resi 57
angle object lig, object tryp and resi 57, object dna
surface color charge
interactions object lig
box on
look gloss
background #336699
outline off
plate Figure 1
select pocket
select object tryp and resn HIS
orient object lig
zoom object lig
clip 6
color teal, object tryp and resi 195
opacity 50, object tryp and protein, cartoon
undo
"""
AWAY = """open hb
style ballstick
color red, all
background white
plate off
interactions partners off
label resn HEM
distance index 1, index 9
box on
zoom resn HEM
open dna
scheme element
select all
"""
AFTER = ("redo", "undo", "undo", "object dna on", "undo", "redo", "select back", "selection", "rules", "measures", "sets", "label",
         "surface", "overlaps off", "interactions partners off", "box", "clip", "object lig off", "close lig", "objects", "zoom pocket")


def check(gates) -> None:
    import numpy as np
    entries = gates.PDB_ENTRIES
    scenes = [("tryp", entries / "3PTB.pdb"), ("dna", entries / "1BNA.pdb"), ("hb", entries / "4HHB.pdb")]
    options = ()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-scene-back-"))

    def names(cmd) -> list[str]:
        return re.findall(r"(?:^|\), )(\S+) \(", cmd("objects"))

    def saved(vitrall, cmd, name: str) -> list[str]:
        said = cmd(f"session save {name}")
        return Path(said.split(" · saved ", 1)[1]).read_text().splitlines() if " · saved " in said else fail(f"scene_back: {said!r}")

    def figure(cmd, name: str):
        said = cmd(f"png {name} {SIZE}")
        return read_png(Path(said.split(" · saved ", 1)[1]))[..., :3].astype(int) if " · saved " in said else fail(f"scene_back: {said!r}")

    def script(vitrall, lines: str, what: str) -> str:
        done = vitrall("cmd", stdin=lines)
        if done.returncode:
            fail(f"scene_back: {what}: {done.stderr!r}")
        return done.stdout

    try:
        with gates.served_view(scenes, options, folder / "stays") as (stays, _), gates.served_view(scenes, options, folder / "goes") as (goes, _):
            run, there, _refused, _rules = gates.view_driver(stays)
            run_b, here, refused, _rules = gates.view_driver(goes)
            for vitrall in (stays, goes):
                script(vitrall, WORK, "the work on the two structures")
            lines, picture = saved(stays, there, "whole"), figure(there, "whole")
            if saved(goes, here, "before") != lines:
                fail("scene_back: the same work gives two session files before anything is left")

            here("open hb")
            if names(here) != ["hb"]:
                fail(f"scene_back: `open hb` shows {names(here)}")
            for line, none in (("measures", "no measures"), ("label", "label · none"), ("surface", "no surface"), ("box", "box · off"),
                               ("clip", "clip · off"), ("sets", "no sets")):
                if none.split(" · ")[-1].split()[-1] not in (said := run_b(line)).stdout + said.stderr:
                    fail(f"scene_back: another scene's `{line}` answers {said.stdout + said.stderr!r}: it is the scene's that was left")
            script(goes, AWAY, "the work on the other scenes")
            if names(here) != ["dna"]:
                fail(f"scene_back: `open dna` shows {names(here)}: a scene of its own, not the one it was added to")

            def same(what: str, name: str) -> None:
                for _ in range(20):  # the interactions, if asked again, take a moment
                    if len(back := saved(goes, here, name)) >= len(lines):
                        break
                    time.sleep(.5)
                if back != lines:
                    lost, new = [x for x in lines if x not in back], [x for x in back if x not in lines]
                    fail(f"scene_back: {what}: the scene is not as it was left: it lacks {lost}, and has {new}"
                         + ("" if lost or new else ", its lines in another order"))
                if (off := float((np.abs(figure(here, name) - picture).sum(-1) > 45).mean())) > 0.002:
                    fail(f"scene_back: {what}: {off:.2%} of the figure is another")

            here("open tryp")
            same("`open tryp`, after two other scenes", "back")
            here("open tryp")
            same("`open tryp` on itself", "again")
            here("open hb")
            if "HEM" not in here("measures") + here("rules") + here("selection") and here("style") != "style · ballstick":
                fail(f"scene_back: the scene hb came back with `style` {here('style')!r}")
            here("open tryp")
            for line in AFTER:
                a, b = run(line), run_b(line)
                if (a.returncode, a.stdout, a.stderr) != (b.returncode, b.stdout, b.stderr):
                    fail(f"scene_back: after coming back, `{line}` answers {(b.stdout or b.stderr).strip()!r}; "
                         f"in the view that never left, {(a.stdout or a.stderr).strip()!r}")
            if (off := float((np.abs(figure(here, "after") - figure(there, "after")).sum(-1) > 45).mean())) > 0.002:
                fail(f"scene_back: after the same lines, {off:.2%} of the figure is another than in the view that never left")

            # A session opened is a scene of its own; the scene shown stays kept, and both come back.
            work = saved(goes, here, "work")
            if not here("session open before").startswith("session open · before · "):
                fail("scene_back: `session open before` failed")
            if names(here) != ["tryp", "dna", "lig"]:
                fail(f"scene_back: the session opens {names(here)}")
            here("open tryp")
            if saved(goes, here, "kept") != work:
                fail("scene_back: a session opened took the place of the scene tryp, which was open")
            here("open before.vitrall")
            if names(here) != ["tryp", "dna", "lig"]:
                fail(f"scene_back: `open before.vitrall`, the session's scene, shows {names(here)}")
            refused("open before.vitrall fresh", "session open")

            here("open tryp as wt")  # as it was left, under another name
            if names(here) != ["wt", "dna"]:
                fail(f"scene_back: `open tryp as wt` shows {names(here)}, not wt and dna")
            here("open tryp fresh")
            if names(here) != ["tryp"] or "none" not in here("rules") or here("style") != "style · cartoon":
                fail(f"scene_back: `open tryp fresh` shows {names(here)}, {here('rules')!r}, {here('style')!r}")
            for line in ("add dna", "color teal, object tryp", "object dna off"):
                here(line)
            if not (said := run_b("undo")).stdout.startswith("undo · color teal, object tryp"):
                fail(f"scene_back: after an object is hidden, `undo` answers {(said.stdout or said.stderr).strip()!r}")
        print("scene_back: two structures and all that was done to them come back, against a view that never left", flush=True)

        server = gates.Server(*(word for name, path in scenes for word in ("--structure", f"{name}={path}")))
        try:
            seen = drive(gates, server, PAGE)
        finally:
            server.close()
        print(f"scene_back: the menu: {json.dumps(seen, ensure_ascii=False)}", flush=True)
        want = {"alone": ["tryp", "tryp (structure)"], "both": ["tryp", "tryp + dna"], "other": ["hb", "tryp + dna"],
                "back": ["tryp", "tryp + dna", "tryp + dna · 2,268 atoms"], "closed": ["tryp", "tryp: dna"], "own": ["dna", "dna (structure)"],
                "again": ["tryp", "tryp: dna"], "listed": 3, "asked": []}
        for k, v in want.items():
            if k == "back":
                if seen[k][:2] != v[:2] or not seen[k][2].startswith("tryp + dna · "):
                    fail(f"scene_back: the menu, {k}: {seen[k]}, not {v}")
            elif seen[k] != v:
                fail(f"scene_back: the menu, {k}: {seen[k]}, not {v}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)


PAGE = r"""
const asked = [], fetched = window.fetch;
window.fetch = (...what) => { asked.push(String(what[0]?.url ?? what[0])); return fetched(...what); };
/** The scenes' menu in the title bar: its rows as they are now, and one chosen. */
const sceneRows = () => { $("scene").click(); const rows = [...document.querySelectorAll(".menu.hung .menu-row")].map((r) => [r.children[0].textContent, r.children[1].textContent]); $("scene").click(); return rows; };
const choose = (name) => { $("scene").click(); [...document.querySelectorAll(".menu.hung .menu-row")].find((r) => r.children[0].textContent.split(/ [+] |: /)[0] === name)?.click(); };
const row = (key) => sceneRows().map(([words, what]) => (words === key ? `${words} (${what})` : words)).find((text) => text.split(/ [+] |: | [(]/)[0] === key);
const now = (key) => [$("scene").dataset.scene, row(key)];
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
const says = (what, text) => until(what, () => $("status").textContent.includes(text));
await says("first scene", "atoms");
const out = { alone: now("tryp") };
type("add dna");
await says("dna added", "in 2 objects");
out.both = now("tryp");
choose("hb");
await says("hb", "hb ·");
out.other = now("tryp");
asked.length = 0;
choose("tryp");
await says("both back", "tryp + dna ·");
await sleep(300);
out.asked = asked.filter((url) => /api\/(scene|interactions)/.test(url));
out.back = [...now("tryp"), $("status").textContent];
type("close tryp");
await says("tryp closed", "closed tryp");
out.closed = now("tryp");
choose("dna");
await says("dna alone", "dna ·");
await sleep(300);
out.own = now("dna");
choose("tryp");
await sleep(1200);
out.again = now("tryp");
out.listed = sceneRows().length;
seen(out);
"""
