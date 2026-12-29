"""The gate `xyz [FILE...]`: geometries without orbitals, and bonds that follow the geometry.

An .xyz opens on its own (one with its .gbw is still that optimization, one with a topology still a restart): one
geometry as a molecule, several as frames with their energies, from the first. What is drawn between the atoms is of the
geometry shown: on a hydrogen passing from a carbon to a nitrogen beside two irons drawing apart, made here, each frame
is, pixel for pixel, the picture of a file with that geometry alone, also with the pairs of metals drawn, and so are the
steps of a checkpoint's optimization. The scene names the bonds only where they change. A bond put or taken by hand holds
in every frame, also when it says what is drawn already in the one shown.

Without orbitals the panel keeps what is said of the bonds alone, and `orbital`, `iso`, `lobes` and `levels` are refused. The
bonds of 6,000 atoms are found without comparing all of them with all."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .fchk import values_of
from .pieces import Say
from .steps import BOHR, ENERGIES, SCALES, WATER, optimization

RADII = {"H": .31, "C": .76, "N": .71, "O": .66, "S": 1.05, "Fe": 1.32}  # Cordero et al. 2008; iron of low spin
STEPS = 13

PAGE = """
await until("the molecule", () => /atoms/.test($("status").textContent));
await sleep(400);
const type = (line) => { const input = $("console-input"); input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };
const state = () => ({ head: [...document.querySelectorAll("#inspector-item h2")].filter((h) => h.getClientRects().length).map((h) => h.textContent)[0],
  shown: ["orbital", "iso", "occupied-positive", "lobes-translucent", "levels-toggle", "lobes-label", "bond-pair", "metal-metal"].filter(shows),
  frame: $("frame-label").textContent, metals: $("metal-metal-label").textContent });
const states = { opened: state() };
type("select index 0 1");
await sleep(400);
states.two = state();
type("frame 13");
await sleep(500);
states.last = state();
seen(states);
"""


def geometry(k: int) -> list[tuple[str, tuple[float, float, float]]]:
    """Methane giving a hydrogen to ammonia, and Fe2S2 whose irons draw apart."""
    t = k / (STEPS - 1)
    h = 1.09 + (2.95 - 1.02 - 1.09) * t
    ring = [(0.0, 1.0), (0.866, -0.5), (-0.866, -0.5)]
    out = [("C", (0, 0, 0)), ("H", (h, 0, 0)), ("N", (2.95, 0, 0))]
    out += [("H", (-.36, 1.03 * y, 1.03 * z)) for y, z in ring] + [("H", (2.95 + .38, .95 * y, -.95 * z)) for y, z in ring]
    apart = 1.25 + .45 * t
    return out + [("Fe", (1.4 - apart, 4, 0)), ("Fe", (1.4 + apart, 4, 0)), ("S", (1.4, 4, 1.75)), ("S", (1.4, 4, -1.75))]


def written(geometries, energies=None) -> str:
    out = []
    for k, atoms in enumerate(geometries):
        said = "" if energies is None else f"Coordinates from ORCA-job path E {energies[k]:.6f}"
        out.append(f"{len(atoms)}\n{said}\n" + "".join(f"{s:2s} {x:12.6f} {y:12.6f} {z:12.6f}\n" for s, (x, y, z) in atoms))
    return "".join(out)


def bonds_of(atoms) -> dict:
    """What is to be drawn of a geometry, by the distances alone."""
    out: dict[str, list[int]] = {"bonds": [], "metal_metal": [], "partial": []}
    for i, (a, p) in enumerate(atoms):
        for j in range(i + 1, len(atoms)):
            b, q = atoms[j]
            d, total = sum((x - y) ** 2 for x, y in zip(p, q)) ** .5, RADII[a] + RADII[b]
            metals = (a == "Fe") + (b == "Fe")
            key = ("metal_metal" if metals == 2 else "bonds") if d < 1.15 * total else "partial" if d < total + .4 and not metals else None
            if key:
                out[key] += [i, j]
    return {key: pairs for key, pairs in out.items() if pairs or key == "bonds"}


def runs_of(geometries) -> list:
    runs = []
    for k, atoms in enumerate(geometries):
        found = bonds_of(atoms)
        if not runs or found != runs[-1][1]:
            runs.append([k, found])
    return runs


def check_served(gates, folder: Path, path, energies, water, files) -> None:
    import numpy as np
    say = Say(gates, folder)
    with say.serving("path.xyz", "one.xyz", "bare.xyz", "opt.fchk", "still.fchk", *map(str, files)) as (get, _):
        def scene(name: str) -> dict:
            status, body = get(f"/api/scene/{name}")
            if status != 200:
                fail(f"xyz: the scene of {name} is not served: {status}, {body[:200]!r}")
            return json.loads(body)
        for name, geometries, given in (("path", path, energies), ("one", path[:1], None), ("bare", path, [None] * STEPS)):
            got = scene(name)
            if {"grid", "orbitals", "reference", "electrons"} & got.keys():
                fail(f"xyz: the scene of {name}.xyz has {sorted(got)}: it has no orbitals")
            here = np.array(got["atoms"]["positions"]).reshape(-1, 3)
            if np.abs(here - np.array([p for _, p in geometries[0]])).max() > 1e-5:
                fail(f"xyz: {name}.xyz does not open at its first geometry")
            lists = {k: got["atoms"][k] for k in ("bonds", "metal_metal", "partial") if k in got["atoms"]}
            if lists != bonds_of(geometries[0]):
                fail(f"xyz: {name}.xyz: its atoms are bonded as {lists}, not {bonds_of(geometries[0])}")
            steps, want = got.get("steps"), None if len(geometries) == 1 else {"energies": given, "bonds": runs_of(geometries)}
            if steps != want:
                fail(f"xyz: {name}.xyz: its steps are {json.dumps(steps)[:400]}, not {json.dumps(want)[:400]}")
        got = scene("opt")["steps"].get("bonds")
        if got != runs_of(water):
            fail(f"xyz: the bonds along the optimization of a checkpoint are {got}, not {runs_of(water)}")
        if "bonds" in scene("still")["steps"]:
            fail("xyz: an optimization whose bonds never change says them again")
        done = say.run("open", "cut.xyz")
        if done.returncode == 0 or "geometry 13 is not whole" not in done.stderr:
            fail(f"xyz: `vitrall open` of a file cut short: {done.returncode}, {done.stderr!r}")
        for file in files:
            got = scene(file.stem)
            print(f"xyz: {file.name}: {len(got['atoms']['elements'])} atoms, {len(got.get('steps', {}).get('energies', [0]))} geometries, bonds "
                  f"that change {max(0, len(got.get('steps', {}).get('bonds', [])) - 1)} times")
    code = ("import resource, sys, numpy as np; from vitrall.readers import orbitals as o; x = np.random.default_rng(0).random((6000, 3)) * 40\n"
            "z = np.full(6000, 6); before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss\n"
            "n = len(o.bonds_by_distance(z, x)) + len(o.partial_bonds(z, x))\n"
            "print(n, (resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - before) // (2**20 if sys.platform == 'darwin' else 1024))")  # bytes there, KB here
    done = subprocess.run([sys.executable, "-B", "-c", code], env=gates.environment() | {"PYTHONPATH": str(ROOT / "src")},
                          capture_output=True, text=True, timeout=60)
    if done.returncode or int(done.stdout.split()[1]) > 200:
        fail(f"xyz: the bonds of 6,000 atoms take {done.stdout or done.stderr[-300:]} (pairs, MB): all are compared with all")


def check_page(gates, folder: Path) -> None:
    (own := folder / "page").mkdir()
    say = Say(gates, own)
    with say.serving(folder / "path.xyz"):
        got = drive(gates, say.at, PAGE, seconds=60)
    opened, two, last = got["opened"], got["two"], got["last"]
    if opened["head"] != "Molecule" or opened["shown"] != ["metal-metal"] or two["shown"] != ["bond-pair", "metal-metal"]:
        fail(f"xyz: without orbitals the panel shows {opened}, then with two atoms selected {two}")
    if not re.search(r"\b1 */ *13\b", opened["frame"]) or "-100.01" not in opened["frame"] or "Eh" not in opened["frame"]:
        fail(f"xyz: it opens at {opened['frame']!r}, not at the first of 13 geometries with its energy")
    if "Fe-Fe" not in opened["metals"] or "metal-metal" in last["shown"]:
        fail(f"xyz: the irons are {opened['metals']!r} at the first geometry, and at the last, apart, {last}")


def check_figures(gates, folder: Path, path, up: threading.Event) -> None:
    import numpy as np
    chosen = (1, 4, 9, 13)
    names = ["path", "opt", *(f"alone{k}" for k in chosen), *(f"water{k}" for k in (1, 3))]
    flags = [w for n in names for w in ("--orbital", f"{n}={folder / n}.{'fchk' if n == 'opt' else 'xyz'}")]
    with gates.served_view([], tuple(flags)) as (vitrall, until):
        up.set()
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the molecule", lambda: "saved" in run("png first 64 48").stdout, show=lambda: run("bonds").stderr)
        shots = 0

        def opened(name: str) -> None:
            cmd(f"open {name}")
            until(name, lambda: name in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))

        def picture():
            nonlocal shots
            shots += 1
            return read_png(Path(cmd(f"png xyz{shots} 480 400").split(" · saved ", 1)[1])).astype(int)

        def counted() -> tuple[int, int]:
            said = cmd("bonds")
            return int(re.search(r"(\d+) drawn", said)[1]), int((re.search(r"(\d+) partial", said) or [0, 0])[1])
        for line in ("orbital homo", "iso 0.02", "lobes opacity 50", "levels on"):
            refused(line, "no orbital")
        view = "view 1.4 2 0 0 0 0 1 22"
        for metals in ("off", "on"):
            opened("path")
            cmd(f"bonds metal-metal {metals}")
            along = {}
            for k in (*chosen, 1):
                cmd(f"frame {k}")
                cmd(view)  # at the geometry shown: the view's depth is its atoms'
                shot, lists = picture(), bonds_of(path[k - 1])
                whole = len(lists["bonds"]) // 2 + (len(lists.get("metal_metal", [])) // 2 if metals == "on" else 0)
                if counted() != (whole, len(lists.get("partial", [])) // 2):
                    fail(f"xyz: at geometry {k} `bonds` says {cmd('bonds')!r}, not {whole} and {len(lists.get('partial', [])) // 2}")
                if k in along and np.abs(along[k] - shot).max() > 0:
                    fail("xyz: back at the first geometry, the picture is not the one it was")
                along[k] = shot
            for k in chosen:
                opened(f"alone{k}")
                cmd(view)
                off = np.abs(picture() - along[k]).max(-1)
                if off.any():
                    fail(f"xyz: geometry {k} of the path is not drawn as a file with it alone: {(off > 0).sum()} pixels, metals {metals}")
        cmd("bonds metal-metal off")
        opened("path")
        cmd("bond index 0, index 1")  # a word that changes nothing here, but does further on
        cmd("unbond index 0, index 3")
        for k in (1, 6, 13):
            cmd(f"frame {k}")
            lists = bonds_of(path[k - 1])
            pairs = {tuple(lists[key][i:i + 2]) for key in ("bonds", "partial") for i in range(0, len(lists.get(key, [])), 2)}
            pairs = (pairs - {(0, 3)}) | {(0, 1)}
            if sum(counted()) != len(pairs):
                fail(f"xyz: with a bond put and another taken by hand, at geometry {k} `bonds` says {cmd('bonds')!r}, not {len(pairs)}")
        cmd("bonds reset")
        lists = bonds_of(path[-1])
        if counted() != (len(lists["bonds"]) // 2, len(lists.get("partial", [])) // 2):
            fail(f"xyz: after `bonds reset` at the last geometry, {cmd('bonds')!r}")
        opened("opt")
        for k in (1, 3):
            cmd(f"frame {k}")
            cmd("view 0 0 0 0 0 0 1 14")
            shot = picture()
            opened(f"water{k}")
            cmd("view 0 0 0 0 0 0 1 14")
            # The grid of its orbitals changes the depth its shading is worked out over: other bonds change far more.
            if (off := np.abs(picture() - shot).max(-1) > 60).sum() > 20:
                fail(f"xyz: step {k} of the optimization of a checkpoint is not drawn with its own bonds: {off.sum()} pixels")
            opened("opt")
    print(f"xyz: {len(chosen)} geometries of a path and two steps of an optimization, each as a file with it alone draws it; bonds by "
          "hand hold all along")


def check(gates, *files: Path) -> None:
    import numpy as np
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-xyz-"))
    try:
        path = [geometry(k) for k in range(STEPS)]
        path = [[(s, tuple(round(x, 6) for x in p)) for s, p in atoms] for atoms in path]
        energies = [round(-100.01 - .003 * k, 6) for k in range(STEPS)]
        here = np.array(values_of(WATER, "Current cartesian coordinates")).reshape(-1, 3) * BOHR
        water = [[(s, tuple(p)) for s, p in zip("OHH", (here * scale).tolist())] for scale in SCALES]
        (folder / "path.xyz").write_text(whole := written(path, energies))
        (folder / "bare.xyz").write_text(written(path))
        (folder / "cut.xyz").write_text(whole[:-60])
        (folder / "one.xyz").write_text(written(path[:1]))
        for k in range(1, STEPS + 1):
            (folder / f"alone{k}.xyz").write_text(written(path[k - 1:k]))
        for k in (1, 3):
            (folder / f"water{k}.xyz").write_text("".join(f"{len(water[k - 1])}\n\n" + "".join(
                f"{s} {x:.12f} {y:.12f} {z:.12f}\n" for s, (x, y, z) in water[k - 1])))
        (folder / "opt.fchk").write_text(optimization([(ENERGIES, SCALES)]))
        (folder / "still.fchk").write_text(optimization([(ENERGIES[3:], (1.0001, 1.0))]))
        gates.bundle()
        check_served(gates, folder, path, energies, water, [f.resolve() for f in files])
        print("xyz: geometries alone served with their energies and the bonds of each; those of 6,000 atoms at once")
        with ThreadPoolExecutor(1) as pool:
            up = threading.Event()  # the figures' view builds the page's code again: the page is opened after that
            figures = pool.submit(check_figures, gates, folder, path, up)
            while not up.wait(0.1) and not figures.done():
                pass
            check_page(gates, folder)
            figures.result()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
