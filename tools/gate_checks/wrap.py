"""The gate `wrap [TOPOLOGY TRAJECTORY]`: `wrap on` brings the molecules of a periodic system back into one cell.

The gate makes two runs of one system in three kinds of cell: in one, every molecule is where it belongs; in the other,
each has gone to a cell of its own, as in a run written without putting them back. The system is the one that middles
alone get wrong: a second chain that goes away from the end of the first, a ligand and an ion bound at its far end;
besides, lipids, free ions and water. Wrapped, the second run gives the pictures of the first in every frame, but for
single pixels, and its answers: distances, `within`, `rmsd`, the box around it, alone, centred and aligned, and after
its session is opened again. `wrap off` gives the picture of before. The first run, wrapped, keeps its very picture.

A frame of 100,000 atoms is wrapped in under 60 ms. On the files given, each molecule moves whole, by the cell's edges,
and no water has a nearer image."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .made_trajectory import _section, write_trajectory

CELLS = {"box": (86.0, 88.0, 90.0, 90.0, 90.0, 90.0), "octahedron": (100.0, 100.0, 100.0, 109.471219, 109.471219, 109.471219),
         "hexagonal": (92.0, 92.0, 96.0, 90.0, 90.0, 60.0)}
FRAMES = 5
ALIKE = 60  # of 255
WATERS, LIPIDS, IONS = 700, 8, 12


def edges(cell):
    import numpy as np
    a, b, c = cell[:3]
    ca, cb, cg = (0.0 if x == 90 else float(np.cos(np.radians(x))) for x in cell[3:])
    sg = (1 - cg * cg) ** .5
    cy = (ca - cb * cg) / sg
    return np.array([[a, 0, 0], [b * cg, b * sg, 0], [c * cb, c * cy, c * (1 - cb * cb - cy * cy) ** .5]])


def images(cell, reach: int = 2):
    import numpy as np
    return np.array(np.meshgrid(*[range(-reach, reach + 1)] * 3)).reshape(3, -1).T @ edges(cell)


def molecules() -> list[tuple[list[tuple[str, str, int, float]], object]]:
    """Each molecule: its atoms (name, residue, number, mass), every three of a chain a residue, and where they are."""
    import numpy as np
    rng = np.random.default_rng(3)

    def chain(start, step, residues):
        ca = np.array(start) + np.arange(residues)[:, None] * np.array(step)
        turn = np.array([[np.cos(1.7 * k), np.sin(1.7 * k), .3] for k in range(residues)])
        at = np.stack([ca - .45 * np.array(step) + .4 * turn, ca, ca + .4 * np.array(step) + .5 * turn], axis=1).reshape(-1, 3)
        return [("N", "ALA", 7, 14.01), ("CA", "ALA", 6, 12.01), ("C", "ALA", 6, 12.01)] * residues, at
    out = [chain((-26, 0, 0), (2.6, 0, 0), 21), chain((32, 4, 3), (1.75, 1.75, .6), 17)]
    end = out[1][1][-1]
    out.append(([(f"C{k + 1}", "LIG", 6, 12.01) for k in range(8)],
                end + np.array([5, 2, 0]) + np.array([[1.3 * np.cos(k), 1.3 * np.sin(k), 1.2 * k] for k in range(8)])))
    out.append(([("MG", "MG", 12, 24.3)], end[None] + np.array([[1.5, -4.0, 2.0]])))
    for _ in range(LIPIDS):
        tail = np.cumsum(np.vstack([np.zeros(3), rng.normal((0, 0, 1.2), .4, (19, 3))]), axis=0)
        out.append(([(f"C{k + 1}", "POPC", 6, 12.01) for k in range(20)], rng.uniform(-60, 60, 3) + tail))
    out += [([("Na+", "Na+", 11, 22.99)], rng.uniform(-60, 60, (1, 3))) for _ in range(IONS)]
    water = np.array([[0, 0, 0], [.96, 0, 0], [-.24, .93, 0]])
    out += [([("O", "WAT", 8, 16.0), ("H1", "WAT", 1, 1.008), ("H2", "WAT", 1, 1.008)], rng.uniform(-60, 60, 3) + water)
            for _ in range(WATERS)]
    return out


def write_system(path: Path, made) -> None:
    """The parm7 of the molecules, each bonded along itself (water from its oxygen)."""
    atoms = [a for own, _ in made for a in own]
    residues, starts, heavy, light, at = [], [], [], [], 0
    for own, _ in made:
        step = 3 if own[0][1] == "ALA" else len(own)
        for k in range(0, len(own), step):
            residues.append(own[k][1])
            starts.append(at + k + 1)
        for k in range(1, len(own)):
            (light if own[k][2] == 1 else heavy).extend((3 * (at if own[k][2] == 1 else at + k - 1), 3 * (at + k), 1))
        at += len(own)
    n = len(atoms)
    pointers = [n, 0, len(light) // 3, len(heavy) // 3, 0, 0, 0, 0, 0, 0, 0, len(residues), len(heavy) // 3] + [0] * 18
    pointers[27] = 1
    whole = lambda values: [f"{v:8d}" for v in values]  # noqa: E731
    real = lambda values: [f"{v:16.8E}" for v in values]  # noqa: E731
    path.write_text("%VERSION  VERSION_STAMP = V0001.000  DATE = 01/01/26  00:00:00\n"
                    + _section("TITLE", "20a4", ["made by the gate"], 20) + _section("POINTERS", "10I8", whole(pointers), 10)
                    + _section("ATOM_NAME", "20a4", [f"{a[0]:<4}" for a in atoms], 20)
                    + _section("CHARGE", "5E16.8", real([0.0] * n), 5)
                    + _section("ATOMIC_NUMBER", "10I8", whole([a[2] for a in atoms]), 10)
                    + _section("MASS", "5E16.8", real([a[3] for a in atoms]), 5)
                    + _section("RESIDUE_LABEL", "20a4", [f"{r:<4}" for r in residues], 20)
                    + _section("RESIDUE_POINTER", "10I8", whole(starts), 10)
                    + _section("BONDS_INC_HYDROGEN", "10I8", whole(light), 10)
                    + _section("BONDS_WITHOUT_HYDROGEN", "10I8", whole(heavy), 10)
                    + _section("BOX_DIMENSIONS", "5E16.8", real([90.0, 80.0, 80.0, 80.0]), 5))


def runs(made, cell):
    """The frames with each molecule where it belongs, those with each in a cell of its own, and the cells."""
    import numpy as np
    rng = np.random.default_rng(11)
    whole, apart, cells = [], [], []
    drift, own = np.zeros(3), [at.copy() for _, at in made]
    guides = np.concatenate([own[0][1::3], own[1][1::3]])
    middle0 = edges(cell).sum(axis=0) / 2 - guides.mean(axis=0)  # frame 1: around the middle of the cell the box draws
    for k in range(FRAMES):
        now = np.array(cell) * np.array([1 + .004 * k] * 3 + [1] * 3)
        E, near = edges(now), images(now)
        frame, moved = [], []
        middle = None
        for m, (atoms, _) in enumerate(made):
            at = own[m] + middle0 + drift + (0 if m < 4 else rng.normal(0, .3 * k, 3))
            if middle is None:
                middle = np.concatenate([own[0][1::3], own[1][1::3]]).mean(axis=0) + middle0 + drift
            if m >= 4:
                seen = at.mean(axis=0) if len(atoms) > 4 else at[0]
                f = np.round((seen - middle) @ np.linalg.inv(E)) @ E
                d = np.linalg.norm(seen - f - middle + near, axis=1)
                best = np.sort(d)[:2]
                if best[1] - best[0] < .05 or (atoms[0][1] == "Na+" and np.linalg.norm(
                        (seen - np.concatenate(frame[:3]))[:, None] + images(now, 3)[None], axis=2).min() < 14):
                    at = at * 0 + middle + [0, 0, 24.] + [[0, 0, 1.0 * i] for i in range(len(atoms))]  # as good as any
                else:
                    at = at - f + near[d.argmin()]
            frame.append(at)
            gone = rng.integers(-3, 4, 3) @ E if k or m else np.zeros(3)
            moved.append(at + gone)
        whole.append(np.concatenate(frame).astype(np.float32))
        apart.append(np.concatenate(moved).astype(np.float32))
        cells.append(now)
        drift = drift + rng.normal(0, 4, 3)
    return whole, apart, np.array(cells)


def check_view(gates, folder: Path, name: str, counts: dict[str, int]) -> None:
    import numpy as np
    flags = [w for run in ("whole", "apart", "bare") for w in ("--trajectory", f"{run}={folder / 'sys.parm7'},{folder / f'{name}_{run}.nc'}")]
    with gates.served_view([], tuple(flags), folder / f"state-{name}") as (vitrall, until):
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the run", lambda: "saved" in run("png first 64 48").stdout, show=lambda: run("objects").stderr)
        shots, worst = 0, {}

        def picture():
            nonlocal shots
            shots += 1
            return read_png(Path(cmd(f"png {name}{shots} 560 420").split(" · saved ", 1)[1])).astype(int)

        def opened(which: str) -> None:
            cmd(f"open {which} fresh")
            until(which, lambda: which in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
            for line in ("style licorice", "water on", "ions on"):
                cmd(line)

        def same(a, b, what: str) -> None:
            # By squares of 4 pixels: where a ball and its stick meet, the last digit of a position says which is drawn.
            a, b = (p[..., :3].reshape(105, 4, 140, 4, 3).mean(axis=(1, 3)) for p in (a, b))
            if (off := np.abs(a - b).max(-1)).max() > ALIKE:
                fail(f"wrap: {name}: {what}: {(off > ALIKE).sum()} of the {off.size} squares of the picture are others, "
                     f"by up to {off.max():.0f} of 255")
            worst[what] = max(worst.get(what, 0), round(off.max()))

        middle = edges(CELLS[name]).sum(axis=0) / 2
        views = [f"view {middle[0]:.2f} {middle[1]:.2f} {middle[2]:.2f} {q} 210" for q in ("0 0 0 1", "0.5 0.5 0.5 0.5")]
        asked = [f"distance index 40, index {i}" for i in (100, 120, counts["ion"], counts["water"] + 300)]
        asked += ["select within 6 of resn LIG", "select water and within 12 of protein", "rmsd protein"]

        def look(line: str = "") -> tuple[list, list]:
            """The pictures along the run, from the last frame to the first, and the answers at two of them."""
            shown, said = [], []
            if line:
                cmd("frame 1")
                cmd(line)
            for k in (FRAMES, 2) if line else range(FRAMES, 0, -1):
                cmd(f"frame {k}")
                cmd(views[k % 2])
                shown.append(picture())
                if k in (FRAMES, 2) and not line:
                    said.append([cmd(q) for q in asked])
                    cmd("select none")
                    cmd("measures off")
            return shown, said

        opened("whole")
        if name == "box":
            if cmd("wrap") != "wrap · off":
                fail(f"wrap: opened, `wrap` says {cmd('wrap')!r}")
            refused("wrap perhaps", "on or off")
        want = {line: look(line) for line in (("", "center protein", "align resi 22-38") if name == "octahedron" else ("",))}
        if len(want) > 1:
            cmd("align off")
        cmd("frame 1")
        cmd(views[0])
        plain = picture()
        cmd("box on")
        cmd(views[0])
        boxed = picture()
        if (said := cmd("wrap on")) != f"wrap · on · {len(counts['all'])} molecules":
            fail(f"wrap: `wrap on` says {said!r}; there are {len(counts['all'])} molecules")
        cmd(views[0])
        if name == "box":
            same(picture(), boxed, "in place already, with its box")
        else:
            boxed = picture()  # drawn with another shape before (the gate box_shape)
        cmd("box off")
        cmd(views[0])
        if np.abs(picture() - plain).max() > 0:
            fail(f"wrap: {name}: a run with its molecules in place, wrapped, is not the very picture it was")
        opened("apart")
        cmd("frame 3")
        cmd(views[0])
        before = picture()
        cmd("wrap on")
        for line, (shown, said) in want.items():
            got = look(line)
            for a, b in zip(shown, got[0]):
                same(a, b, f"wrapped{', ' + line if line else ''}")
            for a, b in zip(said, got[1]):
                for q, x, y in zip(asked, a, b):
                    numbers = [[float(v) for v in re.findall(r"\d+\.\d+|\d+", s.replace(",", ""))] for s in (x, y)]
                    if re.sub(r"[\d.,]+", "#", x) != re.sub(r"[\d.,]+", "#", y) or any(abs(u - v) > .011 for u, v in zip(*numbers)):
                        fail(f"wrap: {name}: {q!r} says {y!r} wrapped{', ' + line if line else ''}, not {x!r}")
            if line:
                refused("wrap off", "align off")
                cmd("align off")
        cmd("box on")
        cmd("frame 1")
        cmd(views[0])
        same(picture(), boxed, "its box")
        cmd("box off")
        cmd("frame 3")
        cmd(views[0])
        together = picture()
        if name == "octahedron":
            cmd("session save wrapped")
            opened("whole")
            if cmd("wrap") != "wrap · off":
                fail("wrap: another run opened is wrapped too")
            cmd("session open wrapped")
            until("the session", lambda: run("wrap").stdout.startswith("wrap · on"), show=lambda: cmd("objects"))
            until("its frame", lambda: "frame 3" in cmd("frame 3"), show=lambda: cmd("objects"))
            cmd(views[0])
            same(picture(), together, "its session opened again")
        cmd("wrap off")
        cmd(views[0])
        if np.abs(picture() - before).max() > 0:
            fail(f"wrap: {name}: after `wrap off` the picture is not the one before")
        opened("bare")
        refused("wrap on", "no periodic box")
    print(f"wrap: {name}: {FRAMES} frames with each molecule in a cell of its own look and measure as with all in place "
          f"(squares of the pictures within {max(worst.values())} of 255)", flush=True)


MEASURE = """
import { readFileSync } from "node:fs";
const [scenes, wrap] = await Promise.all(["scene", "wrap"].map((n) => import(`${process.argv[2]}/web/src/core/${n}.ts`)));
const buf = (f) => { const b = readFileSync(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const scene = scenes.decodeScene(buf(process.argv[3])), n = scene.elements.length;
const m = wrap.moleculesOf(scene), frames = new Float32Array(buf(process.argv[4])), cells = JSON.parse(process.argv[5]);
const out = [], times = [], centres = [];
for (let v = 0; v < 9; v++) cells.forEach((cell, k) => {
  const read = frames.subarray(3 * n * k, 3 * n * (k + 1)), t = performance.now();
  const got = wrap.wrapped(read, cell, m, null);
  times.push(performance.now() - t);
  if (v === 0) { out.push(Buffer.from(got.positions.buffer, got.positions.byteOffset, got.positions.byteLength)); centres.push(got.centre); }
});
process.stdout.write(JSON.stringify({ ms: times.sort((a, b) => a - b)[times.length >> 1], centres }) + "\\n");
(await import("node:fs")).writeFileSync(process.argv[4] + ".out", Buffer.concat(out));
"""


def check_files(gates, folder: Path, top: Path, path: Path, limit: float | None, chosen=(0, None)) -> None:
    """A run's frames, wrapped by the view's own code, judged here."""
    import numpy as np
    server = gates.Server("--trajectory", f"run={top},{path}")
    try:
        status, _, scene = server.get("/api/scene/run")
        from vitrall import scene as scenes
        header, arrays = scenes.decode(scene)
        count, frames, cells = header["trajectory"]["frames"], [], []
        for k in (chosen[0], count - 1 if chosen[1] is None else chosen[1]):
            status, said, body = server.get(f"/api/frames/run?start={k}&count=1")
            frames.append(body)
            cells.append([float(x) for x in said["X-Vitrall-Cells"].split(",")])
    finally:
        server.close()
    (folder / "scene").write_bytes(scene)
    (folder / "frames").write_bytes(b"".join(frames))
    (folder / "measure.mjs").write_text(MEASURE)
    done = subprocess.run([gates.node(), folder / "measure.mjs", ROOT, folder / "scene", folder / "frames", json.dumps(cells)],
                          capture_output=True, text=True, timeout=100)
    if done.returncode:
        fail(f"wrap: {path.name}: {done.stderr[-600:]}")
    got = json.loads(done.stdout)
    n = header["atoms"]
    read, out = (np.fromfile(folder / f, "<f4").reshape(2, n, 3).astype(float) for f in ("frames", "frames.out"))
    bonds, kinds = np.asarray(arrays["bonds"]).reshape(-1, 2), np.asarray(arrays["categories"])
    first = kinds == header["categories"].index("water")
    first &= np.asarray(arrays["elements"]) == 8
    for k, cell in enumerate(cells):
        moved = out[k] - read[k]
        steps = np.round(moved @ np.linalg.inv(edges(cell)))
        if (off := np.abs(steps @ edges(cell) - moved).max()) > .02 or (steps[bonds[:, 0]] != steps[bonds[:, 1]]).any():
            fail(f"wrap: {path.name}: a molecule is split, or moves by no edges of the cell ({off:.3f} Å)")
        water = out[k][first]
        for a in range(0, len(water), 20_000):
            d = np.linalg.norm(water[a:a + 20_000, None] - got["centres"][k] + images(cell, 1)[None], axis=2)
            if (d[:, 13] > d.min(axis=1) + .02).any():
                fail(f"wrap: {path.name}: {(d[:, 13] > d.min(axis=1) + .02).sum()} waters have a nearer image")
    print(f"wrap: {path.name}: {n:,} atoms, {first.sum():,} waters, wrapped in {got['ms']:.0f} ms a frame", flush=True)
    if limit and got["ms"] > limit:
        fail(f"wrap: a frame of {n:,} atoms takes {got['ms']:.0f} ms to wrap, more than {limit:.0f}")


def check(gates, *files: Path) -> None:
    import numpy as np
    from concurrent.futures import ThreadPoolExecutor
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-wrap-"))
    try:
        made = molecules()
        write_system(folder / "sys.parm7", made)
        counts = {"all": made, "ion": 0, "lipid": 0, "water": 0}
        at = 0
        for atoms, _ in made:
            for key, residue in (("ion", "Na+"), ("lipid", "POPC"), ("water", "WAT")):
                if not counts[key] and atoms[0][1] == residue:
                    counts[key] = at
            at += len(atoms)
        for name, cell in CELLS.items():
            whole, apart, cells = runs(made, cell)
            for which, frames in (("whole", whole), ("apart", apart)):
                write_trajectory(folder / f"{name}_{which}.nc", frames, np.arange(FRAMES), cells)
            write_trajectory(folder / f"{name}_bare.nc", whole, np.arange(FRAMES))
        gates.bundle()
        for given in files[1:]:
            check_files(gates, folder, files[0].resolve(), given.resolve(), None)
        rng = np.random.default_rng(5)
        water, many = made[-1], 32_800
        big = made[:4] + [(water[0], water[1] - water[1][0] + at) for at in rng.uniform(-300, 300, (many, 3))]
        write_system(folder / "big.parm7", big)
        write_trajectory(folder / "big.nc", [np.concatenate([a for _, a in big]).astype(np.float32)] * 2, [0, 1],
                         (113.0, 113.0, 113.0, 109.471219, 109.471219, 109.471219))
        check_files(gates, folder, folder / "big.parm7", folder / "big.nc", 60)
        with ThreadPoolExecutor(3) as pool:
            for done in [pool.submit(check_view, gates, folder, name, counts) for name in CELLS]:
                done.result()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
