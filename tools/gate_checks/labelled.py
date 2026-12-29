"""The gate `labelled`: a name is read, and what it names is seen.

`zoom SEL` fills the picture with SEL, whatever the direction and the picture's shape: whole, in its middle, from side to side one way
or the other; a lone atom keeps some room about it. The labels and the distances' numbers are placed off the atoms drawn, all of them
where there is room; seen from anywhere, a number is nearer its own line than another's, and a name its own residue; a residue's name takes the colour of its carbons, dark enough to read; `label size N` sets their size, undone and
kept in a session as any line. An interaction, a measure and an overlap are rows of dots; the periodic box keeps its dashes."""
from __future__ import annotations

import concurrent.futures
import json
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
PLAIN = ("look swift", "outline off", "shadows off", "background white")
TURNS = ("1 0 0 0", "0.5 0.5 -0.5 0.5", "0.1 0.7 0.2 0.6")
LEAST, MOST, MIDDLE = 0.80, 0.97, 0.03  # of the picture's side that limits it: how much a subject fills; how far off the middle it is
COVERED = 0.045  # of the atoms' pixels, those under a name or a number
# A site: the entry, what is looked at, what is named, and the pairs measured.
SITES = (("3PTB", "resn BEN", "resi 189 190 219", ("resn BEN and name N1, resi 189 and name OD1", "resn BEN and name N2, resi 189 and name OD2",
                                                   "resn BEN and name N1, resi 219 and name O", "resn BEN and name N2, resi 190 and name OG")),
         ("4HHB", "chain A and resn HEM", "chain A and resi 87 45 58",
          ("chain A and resn HEM and name O2D, chain A and resi 45 and name NE2", "chain A and resn HEM and name FE, chain A and resi 58 and name NE2")),
         ("1BNA", "chain A and resi 6", "chain B and resi 19", ("chain A and resi 6 and name N6, chain B and resi 19 and name O4",
                                                                 "chain A and resi 6 and name N1, chain B and resi 19 and name N3")))

# Of the numbers of the distances (N or O to N or O, under 3.4 Å) of these pockets, from 80 directions: those nearer another
# distance's line than their own, and of the residues' names, those nearer another residue's atoms than their own's by more than
# half a letter: each is read as the other's. The most allowed, by the size of the text.
POCKETS = (("3PTB", "resn BEN"), ("4HHB", "chain A and resn HEM"), ("6LU7", "chain C"), ("1BNA", "chain A and resi 6"))
STRAY = {13: 0.01, 30: 0.04}
LAWS = """
import { readFileSync } from "node:fs";
const root = process.argv[1], from = (name) => import(`${root}/web/src/core/${name}.ts`);
const [{ decodeScene }, { selectAtoms }, { layoutLabels, residueLabels }, { sticksOf, glassOf }] =
  await Promise.all(["scene", "select", "labels", "coordination"].map(from));
const W = 1600, H = 900, FOV = 0.5, scale = (depth) => H / (2 * Math.tan(FOV / 2) * depth), told = {};
const away = (x, y, [p, q]) => {
  const dx = q[0] - p[0], dy = q[1] - p[1], t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / Math.max(1e-6, dx * dx + dy * dy)));
  return Math.hypot(p[0] + t * dx - x, p[1] + t * dy - y);
};
for (const [path, subject] of JSON.parse(readFileSync(0, "utf8"))) {
  const raw = readFileSync(path), scene = decodeScene(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), p = scene.positions;
  const own = selectAtoms(scene, subject), near = selectAtoms(scene, `byres within 5 of (${subject}) and not resn HOH`);
  const others = selectAtoms(scene, `(protein or nucleic) and not (${subject})`), polar = (i) => scene.elements[i] === 7 || scene.elements[i] === 8;
  const pairs = [], n = own.length, radii = new Float32Array(n * 4), c = [0, 0, 0];
  for (let i = 0; i < n; i++) if (own[i] && polar(i)) for (let j = 0; j < n; j++) {
    if (others[j] && polar(j) && Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]) < 3.4) pairs.push([j, i]);
  }
  pairs.splice(8);
  let count = 0, reach = 0;
  for (let i = 0; i < n; i++) if (near[i]) { count++; for (let k = 0; k < 3; k++) c[k] += p[i * 3 + k]; }
  for (let k = 0; k < 3; k++) c[k] /= count;
  for (let i = 0; i < n; i++) {
    radii.set([p[i * 3], p[i * 3 + 1], p[i * 3 + 2], near[i] ? 0.22 : 0], i * 4);
    if (near[i]) reach = Math.max(reach, Math.hypot(p[i * 3] - c[0], p[i * 3 + 1] - c[1], p[i * 3 + 2] - c[2]));
  }
  const held = new Set(pairs.map(([j]) => scene.residueIndex[j])), eye = (reach + 1.7) / Math.sin(FOV / 2);
  const labels = [...residueLabels(scene, near.map((v, i) => (v && !own[i] && held.has(scene.residueIndex[i]) ? 1 : 0))),
    ...pairs.map(([i, j]) => ({ anchor: [i, j], text: `${Math.hypot(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]).toFixed(2)} Å` }))];
  for (const size of [13, 30]) for (let k = 0; k < 80; k++) {
    const yaw = k * 2.399963, pitch = Math.asin(1 - 2 * (k + 0.5) / 80), [a, b, e, f] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
    const turn = [[a, 0, b], [b * f, e, -a * f], [-b * e, f, a * e]];
    const project = (x, y, z) => {
      const v = turn.map((r) => r[0] * (x - c[0]) + r[1] * (y - c[1]) + r[2] * (z - c[2])), depth = eye - v[2];
      return [W / 2 + v[0] * scale(depth), H / 2 - v[1] * scale(depth), depth];
    };
    const placed = layoutLabels(labels, p, project, W, H, size, undefined,
      { radii, sticks: sticksOf(scene), glass: glassOf(scene), residues: scene.residueIndex, perAngstrom: scale });
    const lines = pairs.map((pair) => pair.map((i) => project(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]))), one = told[size] ??= [0, 0, 0, 0, 0];
    const atoms = [];
    for (let i = 0; i < n; i++) if (near[i]) atoms.push([...project(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]), scene.residueIndex[i]]);
    for (const box of placed) if (typeof box.label.anchor === "number") {
      const residue = scene.residueIndex[box.label.anchor], least = [Infinity, Infinity];
      for (const [x, y, , r] of atoms) {
        const off = Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height));
        least[r === residue ? 0 : 1] = Math.min(least[r === residue ? 0 : 1], off);
      }
      one[3]++;
      if (least[1] < least[0] - size / 2) one[4]++;
    }
    pairs.forEach((pair, m) => {
      const box = placed.find(({ label: { anchor } }) => typeof anchor !== "number" && anchor[0] === pair[0] && anchor[1] === pair[1]);
      one[0]++;
      if (!box) return void one[2]++;
      const off = lines.map((line) => away(box.x + box.width / 2, box.y + box.height / 2, line));
      if (off.some((v) => v < off[m])) one[1]++;
    });
  }
}
console.log(JSON.stringify(told));
"""


def by_their_own(node: str) -> None:
    """Each number by its own line, not by another's; each name by its own residue."""
    from vitrall import formats, scene
    with tempfile.TemporaryDirectory(prefix="vitrall-by-their-own-") as folder:
        given = []
        for entry, subject in POCKETS:
            path = Path(folder) / f"{entry}.vtrl"
            path.write_bytes(scene.encode(formats.load(PDB / f"{entry}.pdb")))
            given.append([str(path), subject])
        done = subprocess.run([node, "--input-type=module", "-e", LAWS, str(ROOT)], input=json.dumps(given), capture_output=True, text=True, timeout=120)
    if done.returncode:
        fail(f"labelled: node: {done.stderr.strip()[-600:]}")
    for size, (count, stray, lost, names, strange) in json.loads(done.stdout).items():
        said = f"at {size} px, {stray} of {count} numbers are nearer another distance's line than their own, {lost} have no place; \
{strange} of {names} names are nearer another residue"
        if stray + lost > STRAY[int(size)] * count or strange > STRAY[int(size)] * names:
            fail(f"labelled: {said} ({STRAY[int(size)]:.0%} allowed)")
        print(f"labelled: {said}", flush=True)


def check(gates) -> None:
    by_their_own(gates.node())
    gates.bundle()
    exe = gates.browser()
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-labelled-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        env = {key: value for key, value in gates.environment().items() if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")}

        def shot(name: str, entry: str, lines: tuple[str, ...], size: str = "800x600", fails: bool = False) -> tuple[np.ndarray, str]:
            words = [word for line in (*PLAIN, *lines) for word in ("-c", line)]
            done = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "shot", str(PDB / f"{entry}.pdb"), *words, "-o", f"{name}.png",
                                   "--size", size, "--browser", exe], cwd=folder, env=env | {"VITRALL_STATE": str(folder / name)}, text=True,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=150)
            if fails:
                return np.zeros((1, 1, 3), int), done.stdout + done.stderr if done.returncode else ""
            if done.returncode:
                fail(f"labelled: {entry}, {lines}: exit {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return read_png(folder / f"{name}.png")[:, :, :3].astype(int), done.stdout

        def drawn(picture: np.ndarray) -> np.ndarray:
            return picture.sum(-1) < 720

        def changed(a: np.ndarray, b: np.ndarray) -> np.ndarray:
            return np.abs(a - b).sum(-1) > 60

        def zooms(k: int, entry: str, subject: str, turn: str, size: str) -> str:
            lines = ("style spacefill", f"hide not ({subject})", f"view 0 0 0 {turn} 90", f"zoom {subject}")
            there = drawn(shot(f"zoom{k}", entry, lines, size)[0])
            high, wide = there.shape
            sides = [(np.flatnonzero(there.any(axis)), length) for axis, length in ((0, wide), (1, high))]
            if not all(len(at) for at, _ in sides):
                fail(f"labelled: after `zoom {subject}` ({entry}, {turn}, {size}) nothing of it is in the picture")
            fills = [(at[-1] - at[0] + 1) / length for at, length in sides]
            off = [abs((at[0] + at[-1] + 1) / 2 / length - 0.5) for at, length in sides]
            said = f"{entry}, {subject}, {turn}, {size}: {fills[0]:.0%} × {fills[1]:.0%} of the picture, {max(off):.1%} off its middle"
            if not LEAST <= max(fills) <= MOST or max(off) > MIDDLE:
                fail(f"labelled: `zoom` does not fill the picture with what it is asked for: {said}")
            return said

        def lone(entry: str) -> None:
            there = drawn(shot("lone", entry, ("style spacefill", "hide not (resi 57 and name CA)", "zoom resi 57 and name CA"))[0])
            if not 0.2 < (high := float(there.any(1).mean())) < 0.6:
                fail(f"labelled: `zoom` on one atom shows it {high:.0%} of the picture's height")

        def off_atoms(entry: str, subject: str, others: str, pairs: tuple[str, ...], turn: str) -> str:
            """The atoms' pixels under the names and the numbers, at the size of a printed figure; every name there."""
            both = f"({subject}) or ({others})"
            scene = ("style licorice", f"hide not ({both})", f"view 0 0 0 {turn} 90", f"zoom {both}", "label size 36")
            name = f"{entry}-{TURNS.index(turn)}"
            bare = shot(f"{name}-bare", entry, scene, "1600x900")[0]
            full, said = shot(f"{name}-full", entry, (*scene, f"label {others}", *(f"distance {pair}" for pair in pairs)), "1600x900")
            if "labels not drawn" in said:
                fail(f"labelled: {entry}, {turn}: with room for them, {said[said.index('labels not drawn'):].splitlines()[0]}")
            under = float((changed(full, bare) & drawn(bare)).sum()) / float(drawn(bare).sum())
            if under > COVERED:
                fail(f"labelled: {entry}, {turn}: the names and the numbers cover {under:.1%} of the atoms drawn ({COVERED:.1%} allowed)")
            return f"{entry}, {turn}: {under:.1%} of the atoms under a name or a number"

        def ink() -> None:
            """One name, by its size and its colour; its line undone; the line that gives the same picture again."""
            scene = "style licorice", "hide not resi 57", "zoom resi 57", "color #c81e1e, resi 57 and elem C, atoms"
            bare = shot("ink-bare", "3PTB", scene)[0]
            tall, seen = {}, {}
            for name, lines in {"plain": ("label resi 57",), "large": ("label resi 57", "label size 39"), "before": ("label size 39", "label resi 57"),
                                "undone": ("label resi 57", "label size 39", "undo")}.items():
                seen[name], said = shot(f"ink-{name}", "3PTB", (*scene, *lines))
                there = changed(seen[name], bare)
                rows = np.flatnonzero(there.any(1))
                tall[name] = len(rows) and rows[-1] - rows[0] + 1
            if not 2.4 < tall["large"] / max(tall["plain"], 1) < 3.6 or tall["before"] != tall["large"] or changed(seen["undone"], seen["plain"]).any():
                fail(f"labelled: a name's height in pixels, by the lines that set its size: {tall} (39 is three times 13)")
            words = seen["large"][changed(seen["large"], bare) & drawn(seen["large"])]
            red = (words[:, 0] > words[:, 1] + 60) & (words[:, 0] > words[:, 2] + 60)
            if red.mean() < 0.6:
                fail(f"labelled: with the residue's carbons red, {red.mean():.0%} of its name is")
            said = shot("ink-again", "3PTB", (*scene, "label resi 57", "label size 39"))[1]
            again = tuple(w for w in shlex.split(said.rsplit("again · ", 1)[1])[2:] if w != "-c")
            if changed(shot("ink-same", "3PTB", again)[0], seen["large"]).mean() > 0.01:  # its view is rounded
                fail("labelled: the line `shot` gives for a picture with `label size 39` gives another")
            for line in ("label size 5", "label size 101", "label size big"):
                if "size" not in shot("ink-refused", "3PTB", (line,), fails=True)[1]:
                    fail(f"labelled: `{line}` is not refused with a word on the size")

        def dots() -> None:
            """A distance of 6.7 Å alone in the picture is a row of round marks, all alike; the box's lines are longer than wide."""
            pair = "resi 57 and name CA", "resi 195 and name CA"
            scene = "style licorice", "hide all", f"zoom ({pair[0]}) or ({pair[1]})", f"distance {pair[0]}, {pair[1]}"
            rows = shot("dots", "3PTB", scene, "1600x900")[0]
            marks = [mark for mark in blobs(drawn(rows)) if mark[2] < 400]
            shapes = [max(w, h) / min(w, h) for w, h, _ in marks]
            if len(marks) < 18 or float(np.median(shapes)) > 1.25:
                fail(f"labelled: a distance is drawn with {len(marks)} marks, {float(np.median(shapes or [0])):.2f} times as long as wide; dots are round")
            box = blobs(drawn(shot("box", "4HHB", ("style licorice", "hide all", "box on"), "1600x900")[0]))
            long = [max(w, h) / min(w, h) for w, h, area in box if area > 12]
            if not long or float(np.median(long)) < 1.25:
                fail(f"labelled: the box's lines are not dashes: {len(long)} marks, {float(np.median(long or [0])):.2f} times as long as wide")

        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            jobs = [pool.submit(zooms, 10 * i + j, entry, subject, turn, size)
                    for i, (entry, subject) in enumerate((("3PTB", "resn BEN"), ("4HHB", "chain A and resn HEM"), ("6LU7", "chain C")))
                    for j, (turn, size) in enumerate(((TURNS[0], "1600x900"), (TURNS[1], "600x900"), (TURNS[2], "800x600")))]
            jobs += [pool.submit(off_atoms, *site, turn) for site in SITES for turn in TURNS]
            others = [pool.submit(lone, "3PTB"), pool.submit(ink), pool.submit(dots)]
            for job in jobs:
                print(f"labelled: {job.result()}", flush=True)
            for job in others:
                job.result()
    print("labelled: `zoom` fills the picture; the names and the numbers are off the atoms, of their residue's colour and the size "
          "asked for; distances are dots")


def blobs(there: np.ndarray) -> list[tuple[float, float, int]]:
    """Each mark of a picture: how long it is, how wide, along its own axes, and its pixels."""
    left, found = there.copy(), []
    for y, x in np.argwhere(there):
        if not left[y, x]:
            continue
        stack, mark = [(y, x)], []
        left[y, x] = False
        while stack:
            j, i = stack.pop()
            mark.append((j, i))
            for b, a in ((j - 1, i), (j + 1, i), (j, i - 1), (j, i + 1), (j - 1, i - 1), (j - 1, i + 1), (j + 1, i - 1), (j + 1, i + 1)):
                if 0 <= b < left.shape[0] and 0 <= a < left.shape[1] and left[b, a]:
                    left[b, a] = False
                    stack.append((b, a))
        if len(mark) > 5:
            spread = np.sqrt(np.maximum(np.linalg.eigvalsh(np.cov(np.array(mark, float).T)), 0.08))
            found.append((float(spread[1]), float(spread[0]), len(mark)))
    return found
