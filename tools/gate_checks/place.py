"""The gate `place`: an object put somewhere else is there for everything, its file's coordinates untouched.

Two views get the same lines. In one of them every object opened or added is at once put elsewhere by the same rigid motion,
`place NAME X Y Z QX QY QZ QW`, and its camera is moved by that motion too. So both must say the same and draw the same, line
after line: the ribbons, the surface, the interactions, the measures, the labels, the overlaps, the periodic box, `within`, copies,
atoms moved to an object of their own, a run's frames, wrapped and aligned, a docking's poses, kept or not. A motion of one object
alone puts its atoms where the arithmetic says; it is one step of undo; a session saved with places opens as it was; `place NAME
off` gives back the very picture."""
from __future__ import annotations

import os
import re
import shutil
import tempfile
import time
from pathlib import Path

from .common import fail, read_png
from .made_trajectory import write_trajectory
from .wrap import CELLS, molecules, runs, write_system

SIZE = "480 360"
SHIFT, TURN = (31.25, -12.5, 7.75), (0.36, -0.48, 0.48, 0.64)
MOVE = " ".join(map(str, SHIFT + TURN))
# Lines run in both views; `@NAME` puts the object there in the one that moves; `PICTURE` compares the figures.
CASES = {
    "structures": """open tryp
@tryp
color teal, resn HIS
interactions resn BEN
surface resn BEN
label resi 57
distance resi 57 and name NE2, resi 195 and name OG
box on
zoom byres within 5 of resn BEN
PICTURE
add dna
@dna
overlaps object dna
object lig = object tryp and resn BEN
object loop = object tryp and resi 60-80, move
select within 6 of object lig
measures
zoom
PICTURE
label object dna and resi 1
undo
distance object lig, object dna
close dna
measures
zoom object loop
PICTURE""",
    "a run": """open md
@md
frame 2
wrap on
align resn ALA
box on
frame 4
rmsd resn ALA
distance resn LIG, resn MG
zoom resn LIG
PICTURE
object lig = resn LIG and object md
frame 5
distance object lig, object md and resn LIG
select within 8 of object lig
wrap
PICTURE
align off
wrap off
frame 3
measures
zoom
PICTURE""",
    "a docking": """open dock
@dock
pose 3
pose add 5
distance object dock and resn UNL, object dock-5
draw licorice, byres within 4 of object dock-5
zoom object dock-5
PICTURE
pose next
pose add 1
measures
select within 4 of resn UNL
PICTURE
close dock
zoom
PICTURE""",
}
SAME = 60  # of 255; from nearer, the edge of a surface, made on a grid that does not turn with it, is another
MOST = 0.0005  # of the squares: 5 of 10,800


def _turned(q, points):
    import numpy as np
    x, y, z, w = q
    return points @ np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                              [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                              [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]).T


def _after(a, b):
    """The quaternion of turning by b, then by a."""
    (x, y, z, w), (p, q, r, s) = a, b
    return (w * p + x * s + y * r - z * q, w * q - x * r + y * s + z * p, w * r + x * q - y * p + z * s, w * s - x * p - y * q - z * r)


def check(gates) -> None:
    import numpy as np
    entries, folder = gates.PDB_ENTRIES, Path(tempfile.mkdtemp(prefix="vitrall-place-"))
    try:
        made, cell = molecules(), CELLS["octahedron"]
        write_system(folder / "md.parm7", made)
        _whole, apart, cells = runs(made, cell)
        write_trajectory(folder / "md.nc", apart, [10.0 * k for k in range(len(apart))], cells)
        scenes = [("tryp", entries / "3PTB.pdb"), ("dna", entries / "1BNA.pdb")]
        options = ("--trajectory", f"md={folder / 'md.parm7'},{folder / 'md.nc'}",
                   "--poses", f"dock={gates.POSE_FIXTURES / '3PTB_receptor.pdbqt'},{gates.POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}",
                   "--orbital", f"benzene={gates.ROOT / 'tests' / 'data' / 'benzene_def2svp.molden'}")

        n = [0]

        def view(vitrall, what: str):
            def cmd(line: str) -> str:
                done = vitrall("cmd", *line.split(" "))
                if done.returncode:
                    fail(f"place: {what}: `{line}` was refused: {done.stderr.strip()!r}")
                if frame := re.fullmatch(r"frame (\d+)", line):  # answered before it is drawn
                    for _ in range(100):
                        if f"frame {frame[1]} /" in vitrall("cmd", "objects").stdout:
                            break
                        time.sleep(.1)
                    else:
                        fail(f"place: {what}: `{line}` was never shown")
                return done.stdout.strip()

            def figure():
                path = Path(cmd(f"png now {SIZE}").split(" · saved ", 1)[1])
                if os.environ.get("KEEP"):
                    n[0] += 1
                    shutil.copy(path, f"{os.environ['KEEP']}/{n[0]:02}_{'still' if 'nothing' in what else 'moved'}.png")
                return read_png(path)[..., :3].astype(int)
            return cmd, figure

        def off(a, b) -> float:
            # By squares of 4 pixels: where an edge falls, the last digit of a position says which pixel is drawn.
            a, b = (p.reshape(90, 4, 120, 4, 3).mean(axis=(1, 3)) for p in (a, b))
            return float((np.abs(a - b).max(-1) > SAME).mean())

        with gates.served_view(scenes, options, folder / "still") as (still, _), gates.served_view(scenes, options, folder / "moved") as (moved, _):
            here, picture = view(still, "the view that moves nothing")
            there, picture_there = view(moved, "the view that moves everything")

            def look() -> None:
                """The camera of the view that moves nothing, and the same, moved as the objects are, in the other."""
                numbers = [float(x) for x in here("view").replace("·", " ").split()[1:]]
                target, turn, distance = np.array(numbers[:3]), numbers[3:7], numbers[7]
                here(f"view {' '.join(map(str, numbers))}")
                x, y, z, w = TURN
                at = _turned(TURN, target) + SHIFT
                there(f"view {' '.join(f'{v:.9f}' for v in (*at, *_after(turn, (-x, -y, -z, w)), distance))}")

            for name, lines in CASES.items():
                said = "it opens"
                for line in lines.splitlines():
                    if line.startswith("@"):
                        answer = there(f"place {line[1:]} {MOVE}")
                        if answer != f"place · {line[1:]} · 31.250 -12.500 7.750 · 0.36000 -0.48000 0.48000 0.64000":
                            fail(f"place: `place {line[1:]} {MOVE}` answered {answer!r}")
                    elif line == "PICTURE":
                        look()
                        one, two = picture(), picture_there()
                        print(f"place: {name}, after {said}: {off(one, two):.3%}", flush=True)
                        if (part := off(one, two)) > (1 if os.environ.get("KEEP") else MOST):
                            fail(f"place: {name}, after {said}: moved with everything, the camera too, {part:.2%} of the figure is another")
                    else:
                        a, b = (re.sub(r" · nearest atoms 0\.00 Å: .*", "", at(line)) for at in (here, there))  # any pair of a copy's
                        said = f"`{line}`"
                        if a != b:
                            fail(f"place: {name}: {said} answers {b!r} with everything moved, and {a!r} as it was")
            print("place: moved with the camera, structures, a run and a docking say and draw the same", flush=True)

            # One object alone, by the arithmetic; undo; a session; back to the very picture.
            gates.own_import()
            from vitrall import formats
            at = {n: formats.load(p).positions for n, p in scenes}
            for line in ("open tryp fresh", "add dna", "zoom", "background white"):
                here(line)
            before = picture()
            here(f"place dna {MOVE}")
            centre = lambda v: v.mean(axis=0)  # noqa: E731
            want = float(np.linalg.norm(centre(_turned(TURN, at["dna"].astype(float)) + SHIFT) - centre(at["tryp"].astype(float))))
            got = float(re.search(r"([\d.]+) Å", here("distance object tryp, object dna")).group(1))
            if abs(got - want) > 0.011:
                fail(f"place: the centres of tryp and dna, dna moved, are {got} Å apart, not {want:.3f}")
            here("undo")  # the distance, the last step
            placed = picture()
            if off(before, placed) < 0.005:
                fail("place: `place dna …` moves nothing in the figure")
            for line, want_picture in (("undo", before), ("redo", placed)):
                if not here(line).startswith(f"{line} · place dna"):
                    fail(f"place: `{line}` after `place dna …` is not its step")
                if off(want_picture, picture()) > MOST:
                    fail(f"place: `{line}` does not give back the picture")
            # A copy made with dna away, dna then back: the session says each place when it matters.
            here("object part = object dna and resi 1-3")
            here("place dna 5 0 0 0 0 0 1")
            here("object other = object dna and resi 4-6")
            here("place dna off")
            here("place tryp 0 3 0 0 0 1 0")
            here("select object part or object other")
            here("zoom")
            shown, told = picture(), [here(x) for x in ("objects", "distance object part, object other", "selection", "place tryp", "place dna")]
            text = Path(here("session save places").split(" · saved ", 1)[1]).read_text()
            here("session open places")
            if [here(x) for x in ("objects", "distance object part, object other", "selection", "place tryp", "place dna")] != told:
                fail(f"place: a session saved with places does not open as it was; its lines: {text}")
            here("measures off")
            if (part := off(shown, picture())) > MOST:
                fail(f"place: a session saved with places draws {part:.2%} of the figure another; its lines: {text}")
            here("open dna")
            here("open tryp fresh")
            here("add dna")
            here("zoom")
            here(f"place tryp {MOVE}")
            here(f"place dna {MOVE}")
            here("place dna off")
            here("place tryp off")
            here("zoom")
            if off(before, picture()) > 0:
                fail("place: `place NAME off` does not give back the very picture")
            for line, words in (("place dna 1 2 3", "takes X Y Z"), ("place dna 1 2 3 0 0 0 0", "zero length"), ("place dna 1 2 three 0 0 0 1", "takes X Y Z"),
                                ("place nobody", "no object"), ("open benzene", None), ("place benzene 1 0 0 0 0 0 1", "calculat")):
                done = still("cmd", *line.split(" "))
                if words is not None and (done.returncode == 0 or words not in done.stderr):
                    fail(f"place: `{line}` should be refused with {words!r}: {done.stdout + done.stderr!r}")
        print("place: one object alone, undo, sessions and off as they should be", flush=True)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
