"""The gate `gaussian_log [LOG FCHK ...]`: the geometries of a Gaussian output, each with its energy, without orbitals.

On outputs written here as Gaussian writes them, of a molecule that is not its own mirror image: an optimization has its
steps in order, in the orientation of its input, and opens at the last; the table repeated at its end, and the frequency
job after it (its geometry again, or every atom moved in turn), are no steps. An output with the standard orientation
alone, another at each step, gives the same molecule, each step laid over the one before and never mirrored. The energy is
MP2's or ONIOM's where the output says it, and none past methods whose energy is not read, or where a step was cut short.
Ghosts and dummies are no atoms. What is no output of Gaussian, has no geometry or is of several molecules is refused,
saying why. Of the pairs given, an output and the checkpoint of the same run have the same steps.

In the page an output opens at its last frame, its energy beside it, and plays."""
from __future__ import annotations

import json
import math
import re
import shutil
import tempfile
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive
from .fchk import values_of
from .pieces import Say

BOHR = 0.529177210903
ATOMS = [6, 9, 17, 35, 1]  # CHFClBr: its mirror image is another molecule
START = [(0.0, 0.0, 0.0), (0.76, 0.76, 0.86), (-1.01, -1.02, 1.03), (-1.12, 1.11, -1.10), (0.63, -0.62, -0.64)]
STEPS = 6
RULE = " " + "-" * 69
ROUTE = "#p B3LYP/6-31G(d) Opt=(CalcFC,Tight,MaxCycles=200) Freq SCF=(XQC,Tight) Integral=UltraFine"

PAGE = """
const label = $("frame-label"), said = [];
await until("the molecule", () => /atoms/.test($("status").textContent) && shows("play"));
await sleep(300);
said.push(label.textContent);
const heading = $("orbital-panel").hidden ? "" : $("orbital-heading").textContent;
$("play").click();
await until("another frame", () => label.textContent !== said[0], 10);
$("play").click();
said.push(label.textContent);
seen({ said, heading });
"""


def energy(k: int) -> float:
    return -3210.123456789 - 0.01 * (1 - 0.5 ** k)


def places(k: int) -> list[tuple[float, ...]]:
    """Step k: the bonds shorten, and the hydrogen goes round."""
    import math
    out = [tuple(round(x * (1 + 0.12 * 0.5 ** k), 6) for x in p) for p in START]
    x, y, z = out[-1]
    a = 0.12 * k
    out[-1] = (round(x * math.cos(a) - y * math.sin(a), 6), round(x * math.sin(a) + y * math.cos(a), 6), z)
    return out


def turned(points, k: int):
    """The points in an orientation of step k's own: turned and moved, never mirrored."""
    import numpy as np
    q = np.random.default_rng(k + 5).normal(size=4)
    w, x, y, z = q / np.linalg.norm(q)
    turn = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    return (np.array(points) @ turn.T + (0.3 * k, -0.2, 0.1)).round(6).tolist()


def table(points, title: str = "Input", atoms=ATOMS) -> str:
    rows = "".join(f"{i + 1:7d}{z:11d}{0:12d}    {x:12.6f}{y:12.6f}{w:12.6f}\n" for i, (z, (x, y, w)) in enumerate(zip(atoms, points)))
    return (f"{' ' * 26}{title} orientation:{' ' * 26}\n{RULE}\n Center     Atomic      Atomic             Coordinates (Angstroms)\n"
            f" Number     Number       Type             X           Y           Z\n{RULE}\n{rows}{RULE}\n"
            f"{' ' * 20}Distance matrix (angstroms):\n                    1          2          3\n")


def scf(e: float, cycles: int = 12) -> str:
    return (f" Requested convergence on RMS density matrix=1.00D-08 within 128 cycles.\n SCF Done:  E(RB3LYP) =  {e:.9f}     A.U. "
            f"after   {cycles} cycles\n            NFock= {cycles}  Conv=0.32D-08     -V/T= 2.0014\n")


def step(k: int) -> str:
    return (" GradGradGradGradGradGradGradGradGradGrad\n Berny optimization.\n"
            f" Step number {k + 1:3d} out of a maximum of  200\n         Item               Value     Threshold  Converged?\n")


def job(route: str, body: str, internal: bool = False) -> str:
    """A job as Gaussian writes one: its route between dashes, cut at 70 characters wherever that falls."""
    lines = "\n".join(" " + route[k:k + 70] for k in range(0, len(route), 70))
    head = (" Link1:  Proceeding to internal job step number  2.\n" if internal else
            " Entering Gaussian System, Link 0=g16\n Initial command:\n Entering Link 1 = /g16/l1.exe PID=   3559295.\n"
            " Gaussian 16:  ES64L-G16RevB.01 20-Dec-2017\n %chk=result.chk\n")
    dashes = " " + "-" * 70
    return f"{head}{dashes}\n{lines}\n{dashes}\n 1/18=20,19=15/1,3;\n Charge =  0 Multiplicity = 1\n{body}"


NORMAL = " Normal termination of Gaussian 16 at Wed Sep 30 16:27:17 2026.\n"
FREQ = "#P Geom=AllCheck Guess=TCheck SCRF=Check GenChk RB3LYP/6-31G(d) Freq"
FOUND = "    -- Stationary point found.\n                           !   Optimized Parameters   !\n"


def optimization(tables, energies=None, route: str = ROUTE, end: str = FOUND + "END" + NORMAL) -> str:
    """An optimization of these tables, each step's; END in `end` is the last one again."""
    energies = energies or [scf(energy(k)) for k in range(len(tables))]
    body = "".join(t + e + step(k) for k, (t, e) in enumerate(zip(tables, energies)))
    return job(route, body + end.replace("END", tables[-1]))


def outputs() -> dict[str, tuple[str, list, list]]:
    """name: the text of the output, and what its steps are: their positions and energies."""
    import numpy as np
    path = [places(k) for k in range(STEPS)]
    own = [table(p) for p in path]
    said = [round(energy(k), 9) for k in range(STEPS)]
    standard = [table(turned(p, k), "Standard") for k, p in enumerate(path)]
    again = job(FREQ, own[-1] + scf(energy(STEPS - 1), 1) + NORMAL, internal=True)
    moved = [(np.array(path[-1]) + d).round(6).tolist() for d in 0.01 * np.eye(15).reshape(15, 5, 3)]
    numbers = job("#p MP2/6-31G(d) Freq=Numer", own[-1] + scf(energy(5)) + "".join(table(p) + scf(energy(5) + .001) for p in moved) + NORMAL)
    second = [places(k + STEPS) for k in range(2)]
    mp2 = [scf(energy(k)) + f" E2 =    -0.4100000000D+00 EUMP2 =    -0.{32105 + k}00000000D+04\n" for k in range(STEPS)]
    layers = [scf(-40.1) + scf(-3000.2) + scf(-41.3) + f" ONIOM: extrapolated energy = {energy(k):.12f}\n" for k in range(STEPS)]
    excited = [scf(energy(k)) + f" Excited State   1:      Singlet-A      4.0 eV\n Total Energy, E(TD-HF/TD-DFT) =  {energy(k) + .2:.9f}\n" for k in range(STEPS)]
    ghosts = [table([*p, (9.0, 9.0, 9.0), (8.0, 0.0, 0.0)], atoms=[*ATOMS, 0, -1]) for p in path]
    whole = optimization(own)
    second_order, layered = optimization(own, mp2, "#p MP2/6-31G(d) Opt"), optimization(own, layers, "#p ONIOM(B3LYP/6-31G(d):AM1) Opt")

    def stops(text: str, words: str, less: int = 0) -> str:
        """The output up to the end of its last line with these words, without its end of line, nor its `less` last characters."""
        return text[:text.index("\n", text.rindex(words)) - less]
    return {
        "optfreq": (whole + again, path, said),
        "standard": (optimization(standard, route="# B3LYP/6-31G* Opt") + job(FREQ, standard[-1] + scf(energy(5)) + NORMAL, internal=True), path, said),
        "both": (optimization([a + b for a, b in zip(own, standard)]), path, said),
        "numeric": (whole + numbers, path, said),
        "twice": (whole + optimization([table(p) for p in second], [scf(-3300.5), scf(-3300.6)], "#p M062X/6-311G(d) opt"), path + second,
                  said + [-3300.5, -3300.6]),
        # A route cut inside the word that says that the atoms move, and one with Stable=Opt, that moves none.
        "folded": (optimization(own, route=f"{'#p B3LYP/6-31G(d) SCF=(XQC,Tight) Integral=UltraFine NoSymm':<68}Opt=ModRedundant"), path, said),
        "single": (job("#p B3LYP/6-31G(d) Stable=Opt", own[0] + scf(energy(0)) + own[1] + scf(energy(1)) + NORMAL), path[:1], said[:1]),
        "killed": (optimization(own, end=table(places(STEPS)) + " Requested convergence on RMS"), [*path, places(STEPS)], [*said, None]),
        "halved": (optimization(own, end=table(places(STEPS))[:640]), path, said),
        # The end of the file cuts the line of an energy: the step has none, and not that of the method under it.
        "stops": (stops(second_order, "EUMP2 ="), path, [*[-(32105 + k) / 10 for k in range(STEPS - 1)], None]),
        "stopsin": (stops(second_order, "EUMP2 =", 7), path, [*[-(32105 + k) / 10 for k in range(STEPS - 1)], None]),
        "stopslayer": (stops(layered, "ONIOM: extrapolated", 5), path, [*said[:-1], None]),
        "mp2": (second_order, path, [-(32105 + k) / 10 for k in range(STEPS)]),
        "oniom": (layered, path, said),
        "excited": (optimization(own, excited, "#p TD B3LYP/6-31G(d) Opt"), path, [None] * STEPS),
        "ghosts": (optimization(ghosts), path, said),
        "windows": (whole.replace("\n", "\r\n"), path, said),
    }


def check_cuts(folder: Path) -> None:
    """An output is cut at every character of its last step, as a job killed for its time leaves it: no step has an energy that is
    not the one its method gave it, and no step before the last is lost."""
    import numpy as np
    from vitrall.readers.gaussian_log import read_log
    made, path = outputs(), folder / "cut.log"
    for name in ("mp2", "oniom", "optfreq", "excited"):
        text, _, energies = made[name]
        text = text[:text.index("Link1:")] if "Link1:" in text else text
        whole = [math.nan if e is None else e for e in energies]
        begins = text.rindex("Input orientation", 0, text.rindex("SCF Done"))  # its table: another, the same, may end the output
        for at in range(begins, len(text)):
            path.write_text(text[:at])
            _, steps, got = read_log(path)
            if len(steps) < len(whole) - 1 or any(not (math.isnan(e) or abs(e - whole[k]) < 1e-8) for k, e in enumerate(got)) \
                    or any(math.isnan(e) and not math.isnan(whole[k]) for k, e in enumerate(got[:len(whole) - 1])):
                fail(f"gaussian_log: {name}, cut after {text[max(0, at - 40):at]!r}: the energies are {got.tolist()}, those of the steps {whole}")
    near = [table([(x + 3e-5 * k, y, z) for x, y, z in places(0)]) for k in range(2)]
    ends = [scf(energy(k)) + f" E2 =    -0.4100000000D+00 EUMP2 =    -0.{32105 + k}00000000D+04\n" for k in range(2)]
    text = optimization(near, ends, "#p MP2/6-31G(d) Opt=Tight")
    path.write_text(text[:text.rindex("EUMP2 =") + 9])
    _, steps, got = read_log(path)
    if len(steps) != 2 or not math.isnan(got[1]) or np.abs(steps[1] - steps[0]).max() == 0:
        fail(f"gaussian_log: a last step almost where the one before is, its energy cut, is lost: {len(steps)} steps, {got.tolist()}")
    print("gaussian_log: outputs cut at every character of their last step: no energy of another method, no step lost", flush=True)


def refusals() -> dict[str, tuple[str, str]]:
    """name: the text of a file that is refused, and what is said of it."""
    other = table([places(0)[k] for k in (0, 1, 2, 3)], atoms=[6, 9, 17, 35])
    return {
        "amber.log": ("| Amber 24 PMEMD\n NSTEP = 1000\n", "not an output of Gaussian"),
        "orca.out": ("\n" + " " * 33 + "*****************\n" + " " * 33 + "* O   R   C   A *\n", "ORCA"),
        "early.log": (job(ROUTE, " Error termination via Lnk1e in /g16/l101.exe\n"), "no geometry"),
        "others.log": (optimization([table(places(0))]) + optimization([other]), "same atoms"),
    }


def distances(points):
    import numpy as np
    p = np.array(points)
    return np.linalg.norm(p[:, None] - p[None], axis=-1)


def check_outputs(gates, folder: Path) -> None:
    import numpy as np
    check_cuts(folder)
    made, refused = outputs(), refusals()
    for name, (text, *_) in made.items():
        with (folder / f"{name}.{'out' if name == 'both' else 'log'}").open("w", newline="") as out:
            out.write(text)
    for name, (text, _) in refused.items():
        (folder / name).write_text(text)
    say = Say(gates, folder)
    with say.serving(*(f"{n}.{'out' if n == 'both' else 'log'}" for n in made)) as (get, _):
        for name, (_, path, energies) in made.items():
            status, body = get(f"/api/scene/{name}")
            if status != 200:
                fail(f"gaussian_log: the scene of {name} is not served: {status}, {body[:300]!r}")
            scene = json.loads(body)
            if {"grid", "orbitals", "electrons"} & scene.keys() or scene["atoms"]["elements"] != ATOMS:
                fail(f"gaussian_log: {name}: the scene has {sorted(scene)} and the atoms {scene['atoms']['elements']}")
            here = np.array(scene["atoms"]["positions"]).reshape(-1, 3)
            if len(path) == 1:
                if "steps" in scene or np.abs(here - path[0]).max() > 1e-5:
                    fail(f"gaussian_log: {name}: a calculation that moves no atom has {str(scene.get('steps'))[:200]}, or is elsewhere")
                continue
            got = scene.get("steps", {}).get("energies")
            if got is None or len(got) != len(energies):
                fail(f"gaussian_log: {name}: {len(energies)} steps are {None if got is None else len(got)}: {str(got)[:300]}")
            if any((a is None) != (b is None) or (b is not None and abs(a - b) > 1e-8) for a, b in zip(got, energies)):
                fail(f"gaussian_log: {name}: the energies are {got}, not {energies}")
            status, body = get(f"/api/frames/{name}?start=0&count=64")
            frames = np.frombuffer(body, "<f4").reshape(-1, len(ATOMS), 3) if status == 200 else np.zeros((0, len(ATOMS), 3))
            if frames.shape[0] != len(path):
                fail(f"gaussian_log: {name}: {len(path)} frames asked for, {frames.shape[0]} given ({status})")
            if np.abs(here - frames[-1]).max() > 1e-5:
                fail(f"gaussian_log: {name}: it does not open at its last geometry")
            if name != "standard":
                if (far := np.abs(frames - np.array(path)).max()) > 1e-5:
                    fail(f"gaussian_log: {name}: a step is {far:.3f} Å from where the output has it")
                continue
            for k, p in enumerate(path):
                hand = [np.linalg.det((np.array(q) - q[0])[1:4]) for q in (frames[k], np.array(p))]
                if np.abs(distances(frames[k]) - distances(p)).max() > 1e-4 or hand[0] * hand[1] < 0:
                    fail(f"gaussian_log: standard orientations: step {k + 1} is another molecule, or its mirror image")
            moves = np.sqrt(((frames[1:] - frames[:-1]) ** 2).sum((1, 2)))
            least = [laid(path[k + 1], path[k]) for k in range(len(path) - 1)]
            if (off := np.abs(moves - least).max()) > 2e-3:
                fail(f"gaussian_log: standard orientations: a step is {off:.3f} Å farther from the one before than laid over it")
        for name, (_, why) in refused.items():
            done = say.run("open", name)
            if done.returncode == 0 or why not in done.stderr or name not in done.stderr:
                fail(f"gaussian_log: `vitrall open {name}`: {done.returncode}, {done.stderr!r}, not {why!r}")
    print(f"gaussian_log: {len(made)} outputs with their steps and energies, {len(refused)} refused saying why", flush=True)


def laid(points, before) -> float:
    """How far apart two geometries are (Å, all atoms together), the first turned and moved to lie over the other."""
    import numpy as np
    a, b = np.array(points) - np.mean(points, 0), np.array(before) - np.mean(before, 0)
    u, s, vt = np.linalg.svd(a.T @ b)
    s[-1] *= np.sign(np.linalg.det(u) * np.linalg.det(vt))
    return float(np.sqrt(max((a ** 2).sum() + (b ** 2).sum() - 2 * s.sum(), 0)))


def check_pair(gates, folder: Path, log: Path, checkpoint: Path) -> None:
    """The output's steps are those its checkpoint keeps: the energies to its nine digits, and the distances."""
    import numpy as np
    atoms = len(values_of(checkpoint, "Current cartesian coordinates")) // 3
    both = np.array(values_of(checkpoint, "Opt point       1 Results for each geome"))
    want = np.array(values_of(checkpoint, "Opt point       1 Geometries")).reshape(-1, atoms, 3) * BOHR
    say = Say(gates, folder)
    with say.serving(log.resolve()) as (get, _):
        name = json.loads(get("/api/scenes")[1])[0]["name"]
        energies = np.array(json.loads(get(f"/api/scene/{name}")[1])["steps"]["energies"], float)
        frames = b"".join(get(f"/api/frames/{name}?start={k}&count=64")[1] for k in range(0, len(energies), 64))
    got = np.frombuffer(frames, "<f4").reshape(-1, atoms, 3)
    if got.shape != want.shape or np.abs(energies / both[::2] - 1).max() > 1e-8:
        fail(f"gaussian_log: {log.name} has {len(got)} steps, its checkpoint {len(want)}, or other energies")
    if (off := max(np.abs(distances(a) - distances(b)).max() for a, b in zip(got, want))) > 1e-4:
        fail(f"gaussian_log: {log.name}: a distance is {off:.4f} Å off its checkpoint's")
    print(f"gaussian_log: {log.name}: {len(got)} steps of {atoms} atoms, those of its checkpoint")


def check_page(gates, folder: Path) -> None:
    (own := folder / "page").mkdir()
    say = Say(gates, own)
    with say.serving(folder / "optfreq.log"):
        got = drive(gates, say.at, PAGE)
    first, then = got["said"]
    if first != f"frame {STEPS} / {STEPS} · {energy(STEPS - 1):.5f} Eh" or not re.fullmatch(rf"frame [1-5] / {STEPS} · -3210\.\d+ Eh", then):
        fail(f"gaussian_log: in the page it opens at {first!r}, and Play goes on at {then!r}")
    if got["heading"] == "Orbital":
        fail("gaussian_log: the panel offers the orbitals of an output, that has none")
    print("gaussian_log: in the page it opens at its last frame, with its energy, and plays")


def check(gates, *files: Path) -> None:
    if len(files) % 2:
        fail("gaussian_log takes pairs: LOG FCHK")
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-log-"))
    try:
        gates.bundle()
        check_outputs(gates, folder)
        for log, checkpoint in zip(files[::2], files[1::2]):
            check_pair(gates, folder, log, checkpoint)
        check_page(gates, folder)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
