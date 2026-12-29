"""The gate `box_shape`: `box on` draws the shape the molecules fill, and says which one it is.

A truncated octahedron (the cell of three edges alike at 109.47 degrees) is drawn as one, around the middle of the cube of
its edge, where Amber leaves it; any other cell as its edges make it, from the origin; and with `wrap on` every cell as the
points nearest to the middle the molecules are put around: a box, a hexagonal prism, an octahedron.

A made ligand has its atoms all along the edges expected (worked out here), around a small protein. Pictures of those atoms
alone and of the box alone must be of the same lines, whole, from two sides, on frames of two sizes, centred or not."""
from __future__ import annotations

import itertools
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import fail, read_png
from .made_trajectory import write_trajectory
from .wrap import edges as vectors
from .wrap import write_system

ANGLE = 109.471219
CELLS = {"octahedron": ((60.0, 60.0, 60.0, ANGLE, ANGLE, ANGLE), " · truncated octahedron", 24),
         "hexagonal": ((52.0, 52.0, 66.0, 90.0, 90.0, 120.0), " · 90.0 × 90.0 × 120.0°", 12),
         "right": ((56.0, 62.0, 68.0, 90.0, 90.0, 90.0), "", 8),
         "slanted": ((54.0, 60.0, 66.0, 82.0, 97.0, 104.0), " · 82.0 × 97.0 × 104.0°", 24)}
BEADS, RESIDUES, GROWS = 640, 9, 1.06  # the cell of frame 2 is larger
MIDDLE, STEP = (37.0, 21.0, 44.0), (6.0, -4.0, 3.0)  # of the protein, wrapped; and how far it goes in frame 2
SIZE, NEAR, WIDE = (360, 300), 1, 16  # px: a line is over its atoms to NEAR, and they are within WIDE of it
TURNS = ("0.13 0.21 0.05 0.9677", "-0.35 0.62 0.2 0.6731")


def parallelepiped(cell):
    """Its corners from the origin and its edges."""
    import numpy as np
    at = np.array(list(itertools.product((0, 1), repeat=3)))
    return at @ vectors(cell), [(a, b) for a, b in itertools.combinations(range(8), 2) if abs(at[a] - at[b]).sum() == 1]


def nearest(cell):
    """The corners and edges of the points nearer to the origin than to any image of it."""
    import numpy as np
    to = np.array([v for v in itertools.product((-2, -1, 0, 1, 2), repeat=3) if any(v)]) @ vectors(cell)
    half = (to ** 2).sum(1) / 2
    keep = [k for k in range(len(to)) if ((to[k] / 2) @ to.T <= half + 1e-4).all()]
    to, half = to[keep], half[keep]
    corners = []
    for three in itertools.combinations(range(len(to)), 3):
        M = to[list(three)]
        if abs(np.linalg.det(M)) < 1:
            continue
        at = np.linalg.solve(M, half[list(three)])
        if (to @ at <= half + 1e-4).all() and all(np.linalg.norm(at - c) > 1e-3 for c in corners):
            corners.append(at)
    on = [set(np.flatnonzero(abs(to @ c - half) < 1e-3)) for c in corners]
    return np.array(corners), [(a, b) for a, b in itertools.combinations(range(len(corners)), 2) if len(on[a] & on[b]) > 1]


def beads(corners, edges):
    """BEADS atoms evenly along the edges, every corner taken."""
    import numpy as np
    lengths = np.array([np.linalg.norm(corners[b] - corners[a]) for a, b in edges])
    counts = np.maximum(2, np.floor(BEADS * lengths / lengths.sum()).astype(int))
    counts[np.argsort(-lengths)[:max(0, BEADS - counts.sum())]] += 1
    at = np.concatenate([corners[a] + np.linspace(0, 1, n)[:, None] * (corners[b] - corners[a]) for (a, b), n in zip(edges, counts)])
    return np.concatenate([at, np.repeat(at[:1], max(0, BEADS - len(at)), 0)])[:BEADS]


def made(folder: Path) -> None:
    """The system (one topology) and each cell's two runs: as Amber leaves it, and to be wrapped."""
    import numpy as np
    ca = (np.arange(RESIDUES) - (RESIDUES - 1) / 2)[:, None] * np.array([2.4, .9, 0])
    chain = np.stack([ca - [1.1, .3, .4], ca, ca + [1.0, .5, .3]], axis=1).reshape(-1, 3)
    names = [("N", "ALA", 7, 14.01), ("CA", "ALA", 6, 12.01), ("C", "ALA", 6, 12.01)] * RESIDUES
    write_system(folder / "sys.parm7", [(names, chain), ([(f"C{k}"[:4], "LIG", 6, 12.01) for k in range(BEADS)], None)])
    for name, (cell, _, count) in CELLS.items():
        sizes = [tuple(np.array(cell) * ([grown] * 3 + [1] * 3)) for grown in (1, GROWS)]
        wrapped, plain = [], []
        for k, now in enumerate(sizes):
            corners, edges = nearest(now)
            if len(corners) != count or not np.allclose(corners.mean(axis=0), 0, atol=1e-6):
                fail(f"box_shape: the gate's own {name} has {len(corners)} corners")
            middle = np.array(MIDDLE) + k * np.array(STEP)
            wrapped.append(np.concatenate([chain, beads(corners, edges)]) + middle)
            if name == "octahedron":
                corners = corners + now[0] / 2
            else:
                corners, edges = parallelepiped(now)
            plain.append(np.concatenate([chain + corners.mean(axis=0), beads(corners, edges)]))
        for kind, frames in (("wrapped", wrapped), ("plain", plain)):
            write_trajectory(folder / f"{name}_{kind}.nc", [f.astype(np.float32) for f in frames], np.arange(2) * 2.0, np.array(sizes))


def grown(mask, by: int):
    import numpy as np
    out = np.zeros_like(mask)
    for dy, dx in itertools.product(range(-by, by + 1), repeat=2):
        if dy * dy + dx * dx <= by * by + 1:
            out |= np.roll(np.roll(mask, dy, 0), dx, 1)
    return out


def check_cell(gates, folder: Path, name: str) -> int:
    import numpy as np
    cell, angles, _ = CELLS[name]
    flags = [w for kind in ("plain", "wrapped") for w in ("--trajectory", f"{kind}={folder / 'sys.parm7'},{folder / f'{name}_{kind}.nc'}")]
    with gates.served_view([], tuple(flags), folder / f"state-{name}") as (vitrall, until):
        run, cmd, _, _ = gates.view_driver(vitrall)
        until("the run", lambda: "saved" in run("png first 64 48").stdout, show=lambda: run("objects").stderr)
        shots = 0

        def drawn():
            """Where the picture is not its background."""
            nonlocal shots
            shots += 1
            image = read_png(Path(cmd(f"png {name}{shots} {SIZE[0]} {SIZE[1]}").split(" · saved ", 1)[1]))[..., :3].astype(int)
            return np.abs(image - image[0, 0]).max(-1) > 24

        for kind in ("plain", "wrapped"):
            cmd(f"open {kind}")
            until(kind, lambda: kind in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
            for line in ("style spacefill", *(["wrap on"] if kind == "wrapped" else [])):
                cmd(line)
            looks = [(1, "", TURNS[kind == "wrapped"]), (2, "", TURNS[kind == "plain"])]
            if kind == "wrapped" and name == "octahedron":
                looks.append((2, "center protein", TURNS[1]))
            for frame, line, turn in looks:
                cmd("frame 1")
                if line:
                    cmd(line)
                cmd(f"frame {frame}")
                size = np.array(cell[:3]) * (GROWS if frame == 2 else 1)
                want = "box · on · " + " × ".join(f"{v:.1f}" for v in size) + " Å" + angles
                for said in (cmd("box on"), cmd("box")):
                    if said != want:
                        fail(f"box_shape: {name}, {kind}, frame {frame}: `box` says {said!r}, not {want!r}")
                middle = np.array(MIDDLE) if kind == "wrapped" else (
                    np.full(3, size[0] / 2) if name == "octahedron" else vectors((*size, *cell[3:])).sum(axis=0) / 2)
                if kind == "wrapped" and frame == 2 and not line:
                    middle = middle + STEP
                cmd("box off")
                cmd("hide all")
                cmd("show resn LIG")
                cmd(f"view {middle[0]:.3f} {middle[1]:.3f} {middle[2]:.3f} {turn} 190")
                atoms = drawn()
                cmd("hide all")
                cmd("box on")
                cmd(f"view {middle[0]:.3f} {middle[1]:.3f} {middle[2]:.3f} {turn} 190")
                lines = drawn()
                what = f"box_shape: {name}, {'wrapped' if kind == 'wrapped' else 'as read'}{', centred' if line else ''}, frame {frame}"
                if atoms.sum() < 1500 or lines.sum() < 200:
                    fail(f"{what}: {atoms.sum()} pixels of atoms and {lines.sum()} of lines are drawn")
                if (off := (lines & ~grown(atoms, NEAR)).sum()):
                    fail(f"{what}: {off} of the {lines.sum()} pixels of the box are not on the edges of its shape")
                if (bare := (atoms & ~grown(lines, WIDE)).sum()) > .003 * atoms.sum():  # but for the balls nearest to the eye
                    fail(f"{what}: {bare} of the {atoms.sum()} pixels along the edges of its shape have no line")
            cmd("center off")
            cmd("box off")
        return shots


def check(gates) -> None:
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-box-"))
    try:
        made(folder)
        gates.bundle()
        with ThreadPoolExecutor(2) as pool:
            shots = sum(pool.map(lambda name: check_cell(gates, folder, name), CELLS))
        print(f"box_shape: {len(CELLS)} cells, as read and wrapped, centred too: the lines of {shots // 2} pictures are the edges "
              "of the shape the molecules fill", flush=True)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
