"""The gate `scripts`: a script of `vitrall cmd` that opens scenes runs as it reads, each line on what the ones before left.

Its lines go one after another with nothing between them. After `open` the next line finds the scene open: a frame of its
run, the orbital and the isovalue given it, a selection of its atoms, seen in the figures saved; after `add` and `close`,
the objects there are then. The answers are those of always. An opening that fails, fails its line, and the script ends
there: no line after it runs on the scene before. A line is answered when it is done: `pose` and `frame`, then `png`, save that pose and
that frame, never one before, with the interactions followed asked again for them, and `png` says which; so it is with lines typed in the
page faster than they are done, and in a window hidden (covered by another, or minimized), which draws all the same what it is asked for."""
from __future__ import annotations

import json
import shutil
import tempfile
import time
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .made_trajectory import write_topology, write_trajectory
from .xyz import STEPS, geometry, written

DATA = ROOT / "tests" / "data"
SIZE = "320 240"

SCRIPT = f"""# a figure of each scene, opened in turn
open path
frame 4
open benzene
orbital lumo
iso 1
png bare {SIZE}
iso 0.03
png lobes {SIZE}
open trypsin fresh
select resn BEN
add dna
objects
close trypsin
objects
open path
frame 13
png last {SIZE}
"""
ASKED = [("pose", k) for k in (4, 7, 8, 2, 3)] + [("frame", k) for k in (210, 37, 398, 120, 5)]  # none shown before
THEN = (("pose", 6), ("frame", 290))  # nor these: the line after finds them shown


def saved(line: str) -> Path:
    return Path(line.split(" · saved ", 1)[1].strip())


def pictures(gates, folder: Path) -> None:
    """The docking and a run, each pose and frame photographed right after it is asked for, then again once it has been shown a while."""
    import numpy as np
    rng = np.random.default_rng(3)
    write_topology(folder / "run.parm7", [("C", 6, 12.01)] * 4000)
    write_trajectory(folder / "run.nc", (rng.uniform(0, 60, (4000, 3)).astype(np.float32) for _ in range(400)), range(400))
    options = ("--trajectory", f"run={folder / 'run.parm7'},{folder / 'run.nc'}",
               "--poses", f"dock={gates.POSE_FIXTURES / '3PTB_receptor.pdbqt'},{gates.POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with gates.served_view([], options) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", f"png first {SIZE}").returncode == 0, show=lambda: vitrall("cmd", "objects").stderr)
        wrong = []
        for (kind, k), name in zip(THEN, ("dock", "run")):
            done = vitrall("cmd", stdin=f"open {name}\n{kind} {k}\nobjects\n")
            if f", {kind} {k} / " not in done.stdout:
                fail(f"scripts: the line after `{kind} {k}` finds another shown: {done.stdout!r} {done.stderr!r}")
        for kind, name, before in (("pose", "dock", "focus resn UNL\ninteractions resn UNL\n"), ("frame", "run", "")):
            numbers = [k for what, k in ASKED if what == kind]
            script = f"open {name}\n{before}" + "".join(f"{kind} {k}\npng {kind}{k} {SIZE}\n" for k in numbers)
            if kind == "frame":
                script += f"step 20\npng step {SIZE}\nstep -20\n"
            done = vitrall("cmd", stdin=script)
            if done.returncode:
                fail(f"scripts: {kind}s asked for and photographed: {done.stderr.strip()!r}")
            pngs = [line for line in done.stdout.splitlines() if " · saved " in line]
            for k, line in zip([*numbers, *([numbers[-1] + 20] if kind == "frame" else [])], pngs, strict=True):
                if f" · {kind} {k}" not in line:
                    fail(f"scripts: `{kind} {k}`, then `png`, answers {line!r}: it does not say of which {kind}")
                once = read_png(saved(line))[..., :3].astype(int)
                vitrall("cmd", f"{kind} {k}")
                time.sleep(0.7)
                again = read_png(saved(vitrall("cmd", f"png again {SIZE}").stdout))[..., :3]
                if (off := float((np.abs(once - again).sum(-1) > 45).mean())) > 0.002:
                    wrong.append(f"{kind} {k} ({off:.1%} of it)")
        if wrong:
            fail(f"scripts: `png` right after a pose or a frame is asked for saves another view than its own: {', '.join(wrong)}")
        done = vitrall("cmd", stdin=f"frame 9999\npng none {SIZE}\n")
        if done.returncode != 1 or done.stdout:
            fail(f"scripts: a frame there is not, then `png`: {done.returncode}, {done.stdout!r}, {done.stderr!r}")
    server = gates.Server(*options, "--results", str(folder / "typed"))
    try:
        seen = drive(gates, server, PAGE)
    finally:
        server.close()
    print(f"scripts: typed in the page: {json.dumps(seen, ensure_ascii=False)}", flush=True)
    for name, k in (("typed", 6), ("hidden", 9), ("run", 333)):
        if f" {k}" not in (seen.get(name) or "") or " · saved " not in seen[name]:
            fail(f"scripts: {name}: `png` right after {k} is asked for says {seen.get(name)!r}")
    if seen["opened"] != "run":
        fail(f"scripts: in a hidden window a scene opened is not drawn: {seen['opened']!r}")
    typed, slow = (read_png(saved(seen[k]))[..., :3].astype(int) for k in ("typed", "slow"))
    if np.abs(typed - slow).max() > 45:
        fail("scripts: `pose 6`, then `png` typed at once, saves another pose")


PAGE = r"""
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
const said = (name) => [...document.querySelectorAll("#console-log *")].map((x) => x.textContent).filter((t) => t.startsWith(`png ${name}.png`) && !t.includes("saving")).pop();
const answer = async (name) => { try { await until(name, () => said(name)); } catch { return "nothing"; } return said(name); };
const out = {};
await until("a scene", () => $("status").textContent.includes("atoms"));
type("open dock");
await until("the docking", () => !$("poses-panel").hidden);
await sleep(800);
type("pose 6"); type("png typed 320 240");
out.typed = await answer("typed");
await sleep(600);
type("png slow 320 240");
out.slow = await answer("slow");
Object.defineProperty(document, "hidden", { get: () => true });
Object.defineProperty(document, "visibilityState", { get: () => "hidden" });
window.requestAnimationFrame = () => 0;
document.dispatchEvent(new Event("visibilitychange"));
await sleep(200);
type("pose 9"); type("png hidden 320 240");
out.hidden = await answer("hidden");
type("open run");
await until("the run", () => !$("playback").hidden);
await sleep(500);
type("frame 333"); type("png run 320 240");
out.run = await answer("run");
out.opened = $("playback").hidden ? "nothing" : "run";
seen(out);
"""


def check(gates) -> None:
    import numpy as np
    folder = Path(tempfile.mkdtemp(prefix="vitrall-scripts-"))
    try:
        (folder / "path.xyz").write_text(written([geometry(k) for k in range(STEPS)], [-100.01 - .003 * k for k in range(STEPS)]))
        (folder / "broken.xyz").write_text("3\n\nO 0 0 0\nH 0 0 1\n")
        flags = [w for n, p in (("path", folder / "path.xyz"), ("benzene", DATA / "benzene_def2svp.molden"), ("broken", folder / "broken.xyz"))
                 for w in ("--orbital", f"{n}={p}")]
        structures = [("trypsin", DATA / "pdb" / "3PTB.pdb"), ("dna", DATA / "pdb" / "1BNA.pdb")]
        with gates.served_view(structures, tuple(flags)) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", f"png first {SIZE}").returncode == 0, show=lambda: vitrall("cmd", "objects").stderr)
            for turn in range(3):  # a race is not lost every time
                done = vitrall("cmd", stdin=SCRIPT)
                said = done.stdout.splitlines()
                if done.returncode or len(said) != len(SCRIPT.splitlines()) - 1:
                    fail(f"scripts: the script ends with {done.returncode} after {len(said)} answers, {said[-2:]}: {done.stderr!r}")
                answers = dict(zip([f"{k} {line}" for k, line in enumerate(SCRIPT.splitlines()[1:], 1)], said))
                for line, want in (("1 open path", "opening path"), ("2 frame 4", "frame 4"), ("5 iso 1", "iso 1"), ("11 add dna", "adding dna"),
                                   ("13 close trypsin", "close")):
                    if not answers[line].startswith(want):
                        fail(f"scripts: `{line}` answers {answers[line]!r}, not {want!r}")
                if "9 atoms" not in answers["10 select resn BEN"]:
                    fail(f"scripts: after `open trypsin fresh`, `select resn BEN` answers {answers['10 select resn BEN']!r}")
                both, one = answers["12 objects"], answers["14 objects"]
                if not ("trypsin" in both and "dna" in both) or "trypsin" in one or "dna" not in one:
                    fail(f"scripts: the objects are {both!r} after `add dna`, and {one!r} after `close trypsin`")
                bare, lobes = (read_png(Path(answers[k].split(" · saved ", 1)[1]))[..., :3].astype(int)
                               for k in (f"6 png bare {SIZE}", f"8 png lobes {SIZE}"))
                if (seen := float((np.abs(bare - lobes).sum(-1) > 60).mean())) < 0.02:
                    fail(f"scripts: `iso 1` right after an opening is lost: its figure has the lobes of `iso 0.03` ({seen:.2%} differs)")
                last, again = (read_png(Path(x.split(" · saved ", 1)[1].strip()))[..., :3].astype(int) for x in
                               (answers[f"17 png last {SIZE}"], vitrall("cmd", stdin=f"frame {STEPS}\npng again {SIZE}\n").stdout.splitlines()[-1]))
                first = read_png(Path(vitrall("cmd", stdin=f"frame 1\npng first {SIZE}\n").stdout.splitlines()[-1].split(" · saved ", 1)[1]))[..., :3]
                if np.abs(last - again).max() > 0 or np.abs(last - first.astype(int)).max() < 60:
                    fail(f"scripts: `frame {STEPS}` right after an opening is lost: the figure saved next is of another frame")
            for script, want in (("\ufeff# as some editors save a script\nopen benzene\n", "opening benzene\n"), ("\ufeffopen path\n", "opening path\n")):
                done = vitrall("cmd", stdin=script)
                if (done.returncode, done.stdout) != (0, want):
                    fail(f"scripts: a script that begins with a byte order mark: {done.returncode}, {done.stdout!r}, {done.stderr!r}")
            done = vitrall("cmd", stdin="open broken\nselect resn BEN\n")
            if done.returncode != 1 or done.stdout or "broken" not in done.stderr or "geometry 1 is not whole" not in done.stderr:
                fail(f"scripts: `open` of a file that cannot be read: {done.returncode}, {done.stdout!r}, {done.stderr!r}")
            if "path" not in vitrall("cmd", "objects").stdout:
                fail("scripts: an opening that fails takes away the scene there was")
        pictures(gates, folder)
        print("scripts: five openings, an add and a close in one script, each line on what the ones before left; an opening that fails ends it")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
