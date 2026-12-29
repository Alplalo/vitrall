"""The gate `orca_steps [GBW TRJ...]`: an ORCA optimization is seen frame by frame, from its .gbw and its _trj.xyz.

The .gbw holds the last geometry alone, the _trj.xyz every one with its energy. Given together, in any order, they are
one orbital scene whose frames are the file's geometries; a run cut short, whose .gbw is a step ahead, has that one
more, without energy. A .gbw alone takes the NAME_trj.xyz beside it when that ends at its own geometry, and else opens
as it is: it may be of another run. A file given that is cut, or of other atoms, is refused saying why.

Made here from water's orbitals, and of the pairs of files given: their steps, energies and positions are the files'.
A .gbw whose parts begin inside its header or past its end is refused, and one of a QM/MM run with an active region
(more atoms than its basis is of) says so, not that it is damaged."""
from __future__ import annotations

import re
import shutil
import struct
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive
from .gbw import WATER, orca_file
from .pieces import Say
from .steps import BOHR, check_served

SCALES = (1.3, 1.15, 1.05, 1.0)
ENERGIES = (-76.001234567891, -76.02, -76.0265, -76.026799)

PAGE = """
const label = $("frame-label"), labels = [];
const type = (line) => {
  const input = $("console-input");
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
};
await until("optimization", () => /atoms/.test($("status").textContent) && shows("play"));
labels.push(label.textContent);
for (const k of [2, 4]) {
  type(`frame ${k}`);
  await until(`frame ${k}`, () => label.textContent.startsWith(`frame ${k} /`));
  labels.push(label.textContent);
}
seen(labels);
"""


def geometries(symbols: list[str], positions, energies) -> str:
    """An XYZ file of these geometries (Å), as ORCA writes an optimization's."""
    text = ""
    for xyz, energy in zip(positions, energies):
        said = "" if energy is None else f" E {energy:.12f}"
        text += f"{len(symbols)}\nCoordinates from ORCA-job made{said}\n"
        text += "".join(f"  {s:<3}{x:18.14f}{y:18.14f}{z:18.14f}\n" for s, (x, y, z) in zip(symbols, xyz))
    return text


def read(path: Path):
    """The energies and the positions (bohr) of the file's geometries, read here."""
    import numpy as np
    lines = path.read_text().splitlines()
    n = int(lines[0])
    starts = range(0, len(lines) - n - 1, n + 2)
    energies = [float(m[1]) if (m := re.search(r" E +(-?\d+\.\d+)", lines[k + 1])) else None for k in starts]
    return energies, np.array([[[float(x) for x in line.split()[1:4]] for line in lines[k + 2:k + 2 + n]]
                               for k in starts]) / BOHR


def check_refusals(say: Say, folder: Path, good: bytes) -> None:
    """What cannot be opened, and the words that say why."""
    atoms = struct.unpack("<q", good[32:40])[0]
    record = good[atoms + 4:atoms + 4 + 56]

    def with_place(at: int, value: int) -> bytes:
        return good[:at] + struct.pack("<q", value) + good[at + 8:]

    more = struct.pack("<i", 5) + good[atoms + 4:atoms + 4 + 3 * 56] + record * 2  # two atoms the basis is not of
    files = {"title-before": with_place(24, -1), "title-past": with_place(24, len(good) + 1),
             "atoms-in-header": with_place(32, 16), "active": with_place(32, len(good)) + more}
    for name, data in files.items():
        (folder / f"{name}.gbw").write_bytes(data)
    cases = [([f"{name}.gbw"], rf"{name}\.gbw: ") for name in files if name != "active"]
    cases += [(["active.gbw"], r"active\.gbw: .*5 atoms.*3.*QM/MM"),
              (["opt.gbw", "cut_trj.xyz"], r"cut_trj\.xyz: .*4"), (["opt.gbw", "other_trj.xyz"], r"other_trj\.xyz: "),
              (["opt.gbw", "short.gbw", "stray.xyz"], r"stray\.xyz: .*\.gbw")]
    for words, why in cases:
        done = say.run("open", *words)
        if done.returncode == 0 or not re.search(why, done.stderr):
            fail(f"orca_steps: `vitrall open {' '.join(words)}`: {done.returncode}, {done.stderr[-300:]!r}, "
                 f"not {why!r}")
        if words == ["active.gbw"] and "damaged" in done.stderr:
            fail(f"orca_steps: the .gbw of a QM/MM run with an active region is called damaged: {done.stderr!r}")
    print(f"orca_steps: {len(cases)} files or pairs that cannot be opened are refused saying why")


def check(gates, *files: Path) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    from vitrall.readers import orbitals

    if len(files) % 2 or any(p.suffix != ".gbw" or q.suffix != ".xyz" for p, q in zip(files[::2], files[1::2])):
        fail("orca_steps: give each .gbw with its _trj.xyz")
    folder = Path(tempfile.mkdtemp(prefix="vitrall-orca-steps-"))
    try:
        wave = orbitals.read_molden(f"{WATER}.molden")
        here, symbols = np.array(wave.positions), ["O", "H", "H"]
        steps = [here * s for s in SCALES]
        good = orca_file(wave, [wave.orbitals])
        whole = geometries(symbols, [p * BOHR for p in steps], ENERGIES)
        for name in ("opt", "short", "alone", "stale", "broken"):
            (folder / f"{name}.gbw").write_bytes(good)
        behind = geometries(symbols, [p * BOHR for p in steps[:3]], ENERGIES)
        (folder / "opt_trj.xyz").write_text(whole)
        (folder / "short_trj.xyz").write_text(behind)
        (folder / "stale_trj.xyz").write_text(behind)
        (folder / "broken_trj.xyz").write_text(whole[:-40])
        (folder / "cut_trj.xyz").write_text(whole[:-40])
        (folder / "other_trj.xyz").write_text(geometries(["O", "H", "C"], steps, ENERGIES))
        (folder / "stray.xyz").write_text(whole)

        gates.bundle()
        say = Say(gates, folder)
        # The folder's own: `opt` and what stands beside it, `short` given with its steps, the rest alone.
        opened = {"opt": (ENERGIES, steps), "short": ((*ENERGIES[:3], None), steps), "alone": (None, None),
                  "stale": (None, None), "broken": (None, None)}
        with say.serving("short_trj.xyz", "opt.gbw", "short.gbw", "alone.gbw", "stale.gbw", "broken.gbw",
                         *map(str, files)) as (get, _):
            for name, (energies, places) in opened.items():
                check_served(get, name, energies, places)
            for gbw, trj in zip(files[::2], files[1::2]):
                energies, places = read(trj)
                last = orbitals.BOHR * np.abs(read_last(gbw, len(places[0])) - places[-1]).max()
                if last > 1e-4:
                    energies, places = [*energies, None], [*places, read_last(gbw, len(places[0]))]
                check_served(get, gbw.stem, energies, places)
                print(f"orca_steps: {gbw.name}: {len(energies)} steps, " + ("the last" if last <= 1e-4 else
                      "one more than its file: a run cut short, whose last") + " the orbitals' geometry")
            check_refusals(say, folder, good)
        with say.serving("short.gbw", "short_trj.xyz"):
            labels = drive(gates, say.at, PAGE)
        if labels != ["frame 4 / 4", f"frame 2 / 4 · {ENERGIES[1]:.5f} Eh", "frame 4 / 4"]:
            fail(f"orca_steps: the bar says {labels}: a step without energy has none, the others have theirs")
        print("orca_steps: played in the page, a step without energy named without it")
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def read_last(path: Path, n: int):
    """The positions (bohr) the .gbw holds, read here."""
    import numpy as np
    data = path.read_bytes()
    at = struct.unpack("<q", data[32:40])[0]
    return np.array([struct.unpack("<3d", data[at + 4 + 56 * k:at + 28 + 56 * k]) for k in range(n)])
