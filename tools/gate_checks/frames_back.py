"""The gate `frames_back`: a scene with a trajectory, or with a docking, left for another, comes back whole, as `scene_back`
has one of structures do.

Two views get the same work: a periodic run wrapped, aligned and stopped at a frame, a structure added beside it; a
docking at another pose, one of its poses kept. One view then leaves each for other scenes and returns; its twin never
does. From there both must be the same view: the same session file, the same figure, and the same answers and figures as
frames and poses go on, the fit and the wrapping stop, and what was added closes. In the page, a return asks the server
for nothing."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import time
from pathlib import Path

from .common import fail, read_png
from .driven_page import drive
from .made_trajectory import write_trajectory
from .wrap import CELLS, molecules, runs, write_system

SIZE = "480 360"
# The scene, the work on it, and the lines run on both views once one of them has left it and returned.
RUN = """open md
add cage
frame 2
wrap on
align object md and resn ALA
frame 4
box on
style licorice
color #ff00ff, object md and resn LIG
define near = byres within 6 of resn LIG
distance object md and resn LIG, object md and resn MG
label object md and resn LIG
overlaps object cage
background #336699
select near
orient object md and resn LIG
zoom object md and resn LIG
opacity 40, object cage
"""
THEN_RUN = ("frame", "rmsd object md and resn ALA", "measures", "PICTURE", "align off", "PICTURE", "wrap off", "PICTURE", "wrap on",
            "align object md and resn ALA", "frame 5", "measures", "PICTURE", "wrap", "align", "undo", "redo",
            "align off", "wrap off", "PICTURE", "frame 1", "close cage", "box", "overlaps", "PICTURE")
DOCK = """open dock
pose 3
pose add 5
pose next
draw licorice, byres within 4 of resn UNL
distance object dock and resn UNL, object dock-5
surface object dock-5
select within 4 of object dock-5
zoom object dock-5
"""
THEN_DOCK = ("pose", "measures", "PICTURE", "pose next", "measures", "selection", "PICTURE", "undo", "pose 5", "pose 1", "pose add 2", "rules", "close dock-5",
             "PICTURE")


def _view(vitrall, what: str):
    """`answer(line)`, what a line answers in this view, and `saved(line)`, the file it says it saved."""
    def answer(line: str) -> tuple[int, str]:
        done = vitrall("cmd", *line.split(" "))
        if done.returncode == 0 and (frame := re.fullmatch(r"frame (\d+)", line)):  # answered before it is drawn
            for _ in range(100):
                if f"frame {frame[1]} /" in vitrall("cmd", "objects").stdout:
                    break
                time.sleep(.1)
            else:
                fail(f"frames_back: {what}: `{line}` was never shown")
        return done.returncode, (done.stdout + done.stderr).strip()

    def saved(line: str) -> Path:
        code, said = answer(line)
        if code or " · saved " not in said:
            fail(f"frames_back: {what}: `{line}` said {said!r}")
        return Path(said.split(" · saved ", 1)[1])
    return answer, saved


def check(gates) -> None:
    import numpy as np
    entries, folder = gates.PDB_ENTRIES, Path(tempfile.mkdtemp(prefix="vitrall-frames-back-"))
    try:
        made, cell = molecules(), CELLS["octahedron"]
        write_system(folder / "md.parm7", made)
        _whole, apart, cells = runs(made, cell)
        write_trajectory(folder / "md.nc", apart, [10.0 * k for k in range(len(apart))], cells)
        receptor = gates.POSE_FIXTURES / "3PTB_receptor.pdbqt"
        scenes = [("dna", entries / "1BNA.pdb"), ("cage", entries / "1L2Y.pdb")]
        options = ("--trajectory", f"md={folder / 'md.parm7'},{folder / 'md.nc'}",
                   "--poses", f"dock={receptor},{gates.POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
        with gates.served_view(scenes, options, folder / "stays") as (stays, _), gates.served_view(scenes, options, folder / "goes") as (goes, _):
            there, kept_there = _view(stays, "the view that stays")
            here, kept_here = _view(goes, "the view that leaves")

            def same(what: str) -> None:
                lines, back = (at("session save now").read_text().splitlines() for at in (kept_there, kept_here))
                if back != lines:
                    fail(f"frames_back: {what}: the scene is not the one that never left: it lacks {[x for x in lines if x not in back]}, "
                         f"and has {[x for x in back if x not in lines]}")
                picture(what)

            def picture(what: str) -> None:
                a, b = (read_png(at(f"png now {SIZE}"))[..., :3].astype(int) for at in (kept_there, kept_here))
                if (off := float((np.abs(a - b).sum(-1) > 45).mean())) > 0.002:
                    fail(f"frames_back: {what}: {off:.2%} of the figure is another than in the view that never left")

            for name, work, away, then in (("md", RUN, "open dock\npose 2\nopen dna\nselect all\n", THEN_RUN),
                                           ("dock", DOCK, "open md\nframe 3\nopen dna\n", THEN_DOCK)):
                for at in (there, here):
                    for line in work.splitlines():
                        code, said = at(line)
                        if code:
                            fail(f"frames_back: the work on {name}: `{line}`: {said!r}")
                same(f"{name}, before it is left")
                done = goes("cmd", stdin=away + f"open {name}\n")
                if done.returncode:
                    fail(f"frames_back: leaving {name} and coming back: {done.stderr.strip()!r}")
                same(f"{name}, left for two others and opened again")
                here(f"open {name}")
                same(f"`open {name}` on itself")
                said = "coming back"
                for line in then:
                    if line == "PICTURE":
                        picture(f"{name}, after {said}")
                        continue
                    a, b, said = there(line), here(line), f"`{line}`"
                    if a != b:
                        fail(f"frames_back: {name}, back: {said} answers {b[1]!r}; in the view that never left, {a[1]!r}")
                here("open dna")
                here(f"open {name} fresh")
                code, objects = here("objects")
                if re.findall(r"(?:^|\), )(\S+) \(", objects) != [name] or here("rules")[1] != "rules · none":
                    fail(f"frames_back: `open {name} fresh` shows {objects!r}, {here('rules')[1]!r}")
        print("frames_back: a run and a docking come back whole, against a view that never left", flush=True)

        server = gates.Server(*(word for name, path in scenes for word in ("--structure", f"{name}={path}")), *options)
        try:
            seen = drive(gates, server, PAGE)
        finally:
            server.close()
        print(f"frames_back: in the page: {json.dumps(seen, ensure_ascii=False)}", flush=True)
        want = {"asked": [], "frame": "4", "bar": True, "pose": True, "poses": True, "barGone": False}
        for k, v in want.items():
            if seen.get(k) != v:
                fail(f"frames_back: in the page, {k}: {seen.get(k)!r}, not {v!r}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)


PAGE = r"""
const asked = [], fetched = window.fetch;
window.fetch = (...what) => { asked.push(String(what[0]?.url ?? what[0])); return fetched(...what); };
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
const says = (what, text) => until(what, () => $("status").textContent.includes(text));
const chosen = () => document.querySelector("#pose-list .on")?.textContent;
await says("first scene", "atoms");
type("open md");
await until("the run", () => !$("playback").hidden);
type("frame 5");
await until("frame 5", () => $("frame").value === "4");
await sleep(500);
type("open dock");
await until("the docking", () => !$("poses-panel").hidden);
type("pose 3");
await says("pose 3", "atoms");
await sleep(800);
const out = { barGone: !$("playback").hidden };
const pose = chosen();
asked.length = 0;
type("open md");
await until("the run back", () => !$("playback").hidden);
await sleep(600);
out.frame = $("frame").value;
out.bar = !$("playback").hidden;
type("open dock");
await until("the docking back", () => !$("poses-panel").hidden);
await sleep(600);
out.poses = !$("poses-panel").hidden;
out.pose = !!pose && chosen() === pose;
out.asked = asked.filter((url) => /api\/(scene|poses?|frames)/.test(url));
seen(out);
"""
