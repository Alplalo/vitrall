"""The gate `numbers`: a number is read with its own line, or it is not written.

`distance A, B, short` writes one decimal and no unit, by what is seen of its line: with most of it behind atoms, by the part that is
not; with all of it behind them, nothing, while a plain distance is still written. `orient SEL`, with distances
that end on SEL, looks from where they are read, as clear a side as before."""
from __future__ import annotations

import concurrent.futures
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
PLAIN = ("look swift", "outline off", "shadows off", "background white", "style licorice", "label size 36")
TURNS = ("1 0 0 0", "0.5 0.5 -0.5 0.5", "0.1 0.7 0.2 0.6", "0.7 0.1 0.7 0", "0 0.4 0.9 0.1")
A, B = "resi 57 and name CA", "resi 189 and name CA"
# The inhibitor of 6LU7 and the pairs of its contacts.
SITE = "(chain A and resi 143 145 163 164 166 189 190) or chain C"
PAIRS = (("resi 163 and name NE2", "resi 5 and name O8"), ("resi 143 and name N", "resi 6 and name O"), ("resi 166 and name O", "resi 3 and name N"),
         ("resi 166 and name N", "resi 3 and name O"), ("resi 190 and name O", "resi 2 and name N"), ("resi 189 and name OE1", "resi 4 and name N"),
         ("resi 164 and name O", "resi 5 and name N"), ("resi 166 and name OE2", "resi 5 and name N6"))


NEAR = 30  # px: how far a number, 23 px high, is from the nearest dot seen of its line, at most
LEAST = 7  # of the inhibitor's distances, those read from where `orient` looks


def lines_read(back: np.ndarray) -> int:
    """Of the inhibitor's distances, those of which 0.9 Å are free of the sticks of the site, looking against `back`."""
    names, at = [], []
    for line in (PDB / "6LU7.pdb").read_text().splitlines():
        if line[:6] in ("ATOM  ", "HETATM") and line[17:20] != "HOH" and line[16] in " A" and line[76:78].strip() != "H" \
                and (line[21] == "C" or int(line[22:26]) in (143, 145, 163, 164, 166, 189, 190)):
            names.append((line[21], int(line[22:26]), line[12:16].strip()))
            at.append([float(line[30:38]), float(line[38:46]), float(line[46:54])])
    p = np.array(at)
    bonds = [(i, j) for i in range(len(p)) for j in range(i) if np.linalg.norm(p[i] - p[j]) < 1.95]
    u = np.cross(back, [1.0, 0, 0] if abs(back[0]) < 0.9 else [0, 1.0, 0])
    u /= np.linalg.norm(u)
    flat = p @ np.array([u, np.cross(back, u)]).T
    a, b = (np.array([flat[pair[k]] for pair in bonds]) for k in (0, 1))
    read = 0
    for one, other in PAIRS:
        ends = [flat[names.index((chain, int(said.split()[1]), said.split()[-1]))] for chain, said in (("A", one), ("C", other))]
        steps = max(2, int(np.hypot(*(ends[1] - ends[0])) / 0.05))
        free = 0
        for t in np.linspace(0, 1, steps):
            q = ends[0] + t * (ends[1] - ends[0])
            along = np.clip(((q - a) * (b - a)).sum(1) / np.maximum(((b - a) ** 2).sum(1), 1e-9), 0, 1)[:, None]
            free += np.hypot(*(q - a - along * (b - a)).T).min() > 0.35
        read += free * np.hypot(*(ends[1] - ends[0])) / steps >= 0.9
    return read


def marks_of(there: np.ndarray) -> list[tuple[int, int, int, int]]:
    """The marks apart from one another in a mask: left, top, right, bottom each."""
    left = {(int(y), int(x)) for y, x in np.argwhere(there)}
    found = []
    while left:
        todo, ys, xs = [left.pop()], [], []
        while todo:
            y, x = todo.pop()
            ys.append(y)
            xs.append(x)
            for q in ((y + j, x + i) for j in (-1, 0, 1) for i in (-1, 0, 1)):
                if q in left:
                    left.remove(q)
                    todo.append(q)
        found.append((min(xs), min(ys), max(xs) + 1, max(ys) + 1))
    return found


def read(there: np.ndarray) -> tuple[tuple[float, float, float, float] | None, np.ndarray]:
    """Of what a distance adds to a picture: the box of its number (None without one), and the middles of its dots."""
    marks = marks_of(there)
    tall = [m for m in marks if m[3] - m[1] > 14]
    if not tall:
        return None, np.array([((m[0] + m[2]) / 2, (m[1] + m[3]) / 2) for m in marks if m[2] - m[0] > 1])
    box = min(m[0] for m in tall), min(m[1] for m in tall), max(m[2] for m in tall), max(m[3] for m in tall)
    dots = [((m[0] + m[2]) / 2, (m[1] + m[3]) / 2) for m in marks if m not in tall and m[2] - m[0] > 1
            and not (box[0] - 3 < (m[0] + m[2]) / 2 < box[2] + 3 and box[1] - 3 < (m[1] + m[3]) / 2 < box[3] + 3)]
    return box, np.array(dots)


def check(gates) -> None:
    gates.bundle()
    exe = gates.browser()
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-numbers-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        env = {key: value for key, value in gates.environment().items() if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")}

        def shot(name: str, entry: str, *lines: str, fails: bool = False, plain: bool = True) -> tuple[np.ndarray, str]:
            words = [word for line in (*(PLAIN if plain else ()), *lines) for word in ("-c", line)]
            done = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "shot", str(PDB / f"{entry}.pdb"), *words, "-o", f"{name}.png",
                                   "--size", "1600x900", "--browser", exe], cwd=folder, env=env | {"VITRALL_STATE": str(folder / name)}, text=True,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=150)
            if fails:
                return np.zeros((1, 1, 3), int), done.stdout + done.stderr if done.returncode else ""
            if done.returncode:
                fail(f"numbers: {entry}, {lines}: exit {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return read_png(folder / f"{name}.png")[:, :, :3].astype(int), done.stdout

        def added(a: np.ndarray, b: np.ndarray) -> np.ndarray:
            return np.abs(a - b).sum(-1) > 90

        def by_its_part(k: int) -> str:
            """A line most of which is behind atoms: its number is by the part that is seen."""
            scene = f"hide not (({A}) or (byres within 6 of ({B})))", f"draw spacefill, byres within 6 of ({B})", f"view 0 0 0 {TURNS[k]} 60", \
                f"zoom ({A}) or (byres within 6 of ({B}))"
            bare = shot(f"part{k}-bare", "3PTB", *scene)[0]
            box, dots = read(added(shot(f"part{k}", "3PTB", *scene, f"distance {A}, {B}, short")[0], bare))
            if box is None or len(dots) < 3:
                fail(f"numbers: turned {TURNS[k]}, a line with {len(dots)} dots seen has {'no number' if box is None else 'a number'}")
            x0, y0, x1, y1 = box
            off = min(float(np.hypot(max(x0 - x, 0, x - x1), max(y0 - y, 0, y - y1))) for x, y in dots)
            if off > NEAR:
                fail(f"numbers: turned {TURNS[k]}, a line is seen by {len(dots)} dots and its number is {off:.0f} px from the nearest")
            return f"turned {TURNS[k]}: {len(dots)} dots seen, the number {off:.0f} px from one"

        def hidden() -> None:
            """A line inside the atoms: no number of its own by it; a plain distance's is written all the same."""
            pair = "resi 189 and name CA, resi 189 and name CB"
            scene = "hide not (byres within 6 of resi 189)", "draw spacefill, byres within 6 of resi 189", "zoom resi 189"
            bare = shot("hidden-bare", "3PTB", *scene)[0]
            plain, short = (read(added(shot(f"hidden-{k}", "3PTB", *scene, f"distance {pair}{more}")[0], bare))[0] for k, more in enumerate(("", ", short")))
            if plain is None or short is not None:
                fail(f"numbers: of a line wholly behind atoms, only a plain distance's number is written: here the plain one's {plain}, the short one's {short}")

        def wide() -> None:
            """What it says: one decimal, no unit; given again by the line that opens the picture again; refused elsewhere."""
            scene = f"hide not (({A}) or ({B}))", f"zoom ({A}) or ({B})"
            bare = shot("wide-bare", "3PTB", *scene)[0]
            picture, said = shot("wide-short", "3PTB", *scene, f"distance {A}, {B}, short")
            plain, short = (read(added(p, bare))[0] for p in (shot("wide-plain", "3PTB", *scene, f"distance {A}, {B}")[0], picture))
            if plain is None or short is None or not 0.35 < (short[2] - short[0]) / (plain[2] - plain[0]) < 0.8:
                fail(f"numbers: '18.7' and '18.75 Å' are written in boxes {short} and {plain}")
            again = tuple(w for w in shlex.split(said.rsplit("again · ", 1)[1])[2:] if w != "-c")
            if (np.abs(shot("wide-again", "3PTB", *again, plain=False)[0] - picture).sum(-1) > 60).mean() > 0.002:
                fail("numbers: the line `shot` gives for a picture with a short distance gives another")
            listed = shot("wide-list", "3PTB", f"distance {A}, {B}, short", "measures")[1]
            if f"distance 18.75 Å · {A}, {B}" not in listed:
                fail(f"numbers: `measures` does not say the whole distance: {listed[-600:]!r}")
            for line in (f"distance {A}, {B}, long", f"angle {A}, {B}, resi 195 and name CA, short"):
                if not re.search("needs t(wo|hree) selections", shot("wide-refused", "3PTB", line, fails=True)[1]):
                    fail(f"numbers: `{line}` is not refused")

        def sides(k: int) -> str:
            """`orient` with the distances there, and without: how many of their lines are free of the sticks, seen so."""
            scene = f"hide not ({SITE})", f"view 0 0 0 {TURNS[k]} 60"
            measured = tuple(f"distance chain A and {a}, chain C and {b}" for a, b in PAIRS)
            at = {}
            for name, lines in (("without", (*scene, "orient chain C")), ("with", (*scene, *measured, "orient chain C")), ("after", (*scene, *measured, "measures off", "orient chain C"))):
                view = re.search(r"'view ([^']+)'\s*$", shot(f"sides{k}-{name}", "6LU7", *lines)[1].strip())
                x, y, z, w = (float(v) for v in view[1].split()[3:7])
                at[name] = lines_read(np.array([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]))
            if at["after"] != at["without"] or at["with"] < max(at["without"], LEAST):
                fail(f"numbers: turned {TURNS[k]}, `orient` looks from where {at['with']} of {len(PAIRS)} distances are read, {at['without']} without them, "
                     f"{at['after']} once they are off")
            return f"turned {TURNS[k]}: of {len(PAIRS)} distances {at['with']} are read, {at['without']} from where `orient` looks without them"

        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            jobs = [pool.submit(by_its_part, k) for k in range(len(TURNS))] + [pool.submit(sides, k) for k in range(3)]
            others = [pool.submit(hidden), pool.submit(wide)]
            for job in jobs:
                print(f"numbers: {job.result()}", flush=True)
            for job in others:
                job.result()
    print("numbers: a short number is by what is seen of its line or is not written, and `orient` looks from where the distances are read")
