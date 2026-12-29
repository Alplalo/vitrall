"""The gate `gbw [GBW [S.tmp] [OUT]...]`: the orbitals of an ORCA 6 .gbw are the calculation's own.

ORCA does not describe the format: the reader is held to what ORCA itself says. Of each file given, of any size, its
orbitals are orthonormal with the overlap of the functions read; that overlap is ORCA's own when FILE.S.tmp is beside it
(the order, sign and scale of every function); its occupations are the ones FILE.out prints, and so are its energies
when the calculation is of one geometry (of an optimization ORCA prints the first's, and the file holds the last's).

Those two are given after their .gbw, or left out: beside it they are found.

Water by PySCF (cc-pVTZ: s to f), written here as ORCA lays a file out, with one set of orbitals or two, must give
PySCF's values back. A file of another version or program, cut anywhere, without a basis (a QM/MM run's _MM.gbw), whose
parts disagree, or with shells past f, whose order no file at hand could confirm, is refused saying why.

Then the program: a .gbw opens where a .molden does."""
from __future__ import annotations

import json
import re
import shutil
import struct
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail
from .fchk import GAP, ORTHONORMAL, check_offered, overlap
from .pieces import Say, short

WATER = ROOT / "tests" / "data" / "water_ccpvtz"
HEAD = (-1, 149839, 7147548176113154100)
SHELL, PRIMITIVES = 608, 37
# ORCA's functions of each shell, by their place among Molden's (p x y z; d and f 0 +1 -1 +2 -2 +3 -3), and their signs.
PLACES = {0: [0], 1: [2, 0, 1], 2: [0, 1, 2, 3, 4], 3: [0, 1, 2, 3, 4, 5, 6]}
SIGNS = {0: [1], 1: [1] * 3, 2: [1] * 5, 3: [1, 1, 1, 1, 1, -1, -1]}


def orca_places(wave) -> tuple[list[int], list[int]]:
    """Of ORCA's functions in its order: the place of each among the wavefunction's, and its sign."""
    places, signs, first = [], [], 0
    for shell in wave.shells:
        places += [first + k for k in PLACES[shell.l]]
        signs += SIGNS[shell.l]
        first += 2 * shell.l + 1
    return places, signs


def orca_file(wave, sets: list[list], change=None) -> bytes:
    """The wavefunction as ORCA 6 writes it, with one set of orbitals or two; `change` edits its parts first."""
    import numpy as np
    places, signs = orca_places(wave)
    n = len(places)
    title = b"made by the gate".ljust(4096, b"\0")
    basis = struct.pack("<2i", 6, len(wave.elements))
    first = 0
    for a in range(len(wave.elements)):
        own = [s for s in wave.shells if s.center == a]
        basis += struct.pack("<2i", a, len(own))
        for s in own:
            k = len(s.exponents)
            scaled = np.asarray(s.coefficients) * np.asarray(s.exponents) ** ((2 * s.l + 3) / 4)
            basis += struct.pack("<4i", s.l, first, k, 0)
            basis += np.r_[s.exponents, np.zeros(PRIMITIVES - k), scaled, np.zeros(PRIMITIVES - k)].tobytes()
            first += 2 * s.l + 1
    atoms = struct.pack("<i", len(wave.elements)) + b"".join(
        struct.pack("<5d", *p, float(z), 0.0) + struct.pack("<d2i", 1.0, int(z), 0)
        for p, z in zip(wave.positions, wave.elements))
    orbitals = struct.pack("<3i", len(sets), n, 0)
    for own in sets:
        c = np.array([o.coefficients for o in own])[:, places] * signs
        orbitals += c.T.tobytes() + np.array([o.occupation for o in own]).tobytes()
        orbitals += np.array([o.energy for o in own]).tobytes() + bytes(8 * n)
    parts = {"title": title, "basis": basis, "atoms": atoms, "orbitals": orbitals}
    if change:
        change(parts)
    at = {}
    here = 72
    for name, part in parts.items():
        at[name] = here
        here += len(part)
    head = struct.pack("<9q", *HEAD, at["title"], at["atoms"], at["basis"], at["orbitals"], 0, 0)
    return head + b"".join(parts.values())


def printed(path: Path) -> dict[str, list[tuple[float, float]]]:
    """The occupation and energy (Eh) of every orbital in the last list the output prints, by spin."""
    text = path.read_text(errors="replace")
    text = text[text.rindex("ORBITAL ENERGIES"):]
    out = {"alpha": [], "beta": []}
    spin = "alpha"
    for line in text.split("\n"):
        if "SPIN DOWN ORBITALS" in line:
            spin = "beta"
        elif row := re.match(r"\s*(\d+)\s+(\d\.\d{4})\s+(-?\d+\.\d{6})\s+-?\d+\.\d{4}\s*$", line):
            if int(row[1]) != len(out[spin]):
                break
            out[spin].append((float(row[2]), float(row[3])))
        elif out[spin] and line.strip() and "NO" not in line and "SPIN" not in line:
            break
    return out


def check_file(orbitals, read, path: Path) -> None:
    import numpy as np
    wave = read(path)
    s = overlap(wave)
    said = [f"{len(wave.elements)} atoms", f"{len(wave.functions)} functions"]
    for spin in ("alpha", "beta"):
        c = np.array([o.coefficients for o in wave.orbitals if o.spin.lower() == spin])
        if len(c) and (off := np.abs(c @ s @ c.T - np.eye(len(c))).max()) > ORTHONORMAL:
            fail(f"gbw: {path.name}: its {spin} orbitals are not orthonormal, by {off:.1e}")
    said.append(f"{len(wave.orbitals)} orbitals, orthonormal")
    if (theirs := path.with_suffix(".S.tmp")).is_file():
        n = len(s)
        packed = np.fromfile(theirs, "<f8", offset=24)
        full = np.zeros((n, n))
        full[np.tril_indices(n)] = packed[:n * (n + 1) // 2]
        full = full + np.tril(full, -1).T
        places, signs = orca_places(wave)
        if (off := np.abs(full - s[np.ix_(places, places)] * signs * np.array(signs)[:, None]).max()) > 1e-8:
            fail(f"gbw: {path.name}: the overlap of its functions is {off:.1e} away from ORCA's own")
        said.append("the overlap is ORCA's")
    if (theirs := path.with_suffix(".out")).is_file():
        rows = printed(theirs)
        moved = re.search(r"GEOMETRY OPTIMIZATION CYCLE\s+2\b", theirs.read_text(errors="replace"))
        within = [2e-6, np.inf if moved else 2e-6]
        for spin, want in rows.items():
            got = [(o.occupation, o.energy) for o in wave.orbitals if o.spin.lower() == spin]
            if bool(got) != bool(want) or len(got) < len(want) or \
                    (want and (np.abs(np.array(got[:len(want)]) - want).max(0) > within).any()):
                fail(f"gbw: {path.name}: the {spin} orbitals are not those ORCA printed")
        electrons = {spin: sum(1 for occupation, _ in rows[spin] if occupation > 0.5) for spin in rows}
        energies = {spin: [o.energy for o in wave.orbitals if o.spin.lower() == spin] for spin in rows}
        check_offered(orbitals, wave, path.name, energies, electrons)
        said.append(f"the electrons{'' if moved else ' and energies'} are those printed")
    print(f"gbw: {path.name}: {', '.join(said)}", flush=True)


def check_refusals(orbitals, read, wave, folder: Path) -> None:
    """Everything that is no whole ORCA 6 file with a basis of s to f and its orbitals."""
    good = orca_file(wave, [wave.orbitals])
    starts = dict(zip(("title", "atoms", "basis", "orbitals"), struct.unpack("<4q", good[24:56])))

    def swap(part: str, at: int, new: bytes):
        def change(parts):
            parts[part] = parts[part][:at] + new + parts[part][at + len(new):]
        return change

    ints = struct.pack
    cases = {
        "text": (b"not a gbw\n" * 40, "ORCA 6"),
        "empty": (b"", "ORCA 6"),
        "orca5": (struct.pack("<4q", 0, 40, 5000, 9000) + good[32:], "ORCA 6"),
        "mm": (good[:starts["basis"]] + ints("<2i", -1, -1) + good[starts["basis"] + 8:], "no basis"),
        "mm-places": (good[:40] + ints("<2q", 0, 0) + good[56:], "no basis"),  # as the .gbw of the MM part of a run is
        "cut-atoms": (good[:starts["basis"] + 5000], ""),
        "cut-orbitals": (good[:-9 * 8 * len(wave.functions)], ""),
        "other-first-function": (orca_file(wave, [wave.orbitals], swap("basis", 8 + 8 + SHELL + 4, ints("<i", 7))), ""),
        "too-many-primitives": (orca_file(wave, [wave.orbitals], swap("basis", 8 + 8 + 8, ints("<i", 60))), ""),
        "other-dimension": (orca_file(wave, [wave.orbitals], swap("orbitals", 4, ints("<i", 57))), ""),
        "three-sets": (orca_file(wave, [wave.orbitals], swap("orbitals", 0, ints("<i", 3))), ""),
        "other-atoms": (orca_file(wave, [wave.orbitals], swap("atoms", 0, ints("<i", 4))), ""),
        "g-shell": (orca_file(wave, [wave.orbitals], swap("basis", 8 + 8, ints("<i", 4))), "g"),
    }
    for name, (data, words) in cases.items():
        path = folder / f"{name}.gbw"
        path.write_bytes(data)
        try:
            read(path)
        except orbitals.OrbitalFileError as e:
            if not str(e).startswith(str(path)) or words not in str(e)[len(str(path)):]:
                fail(f"gbw: {name}.gbw is refused with {str(e)!r}: it should begin with the file and say {words!r}")
        else:
            fail(f"gbw: {name}.gbw is read as if it were whole")
    print(f"gbw: {len(cases)} files that are not whole ones of ORCA 6 are refused, each saying why")


def check(gates, *files: Path) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    from vitrall.readers import orbitals
    from vitrall.readers.gbw import read_gbw

    folder = Path(tempfile.mkdtemp(prefix="vitrall-gbw-"))
    try:
        wave, reference = orbitals.read_molden(f"{WATER}.molden"), np.load(f"{WATER}.reference.npz")
        beta = [orbitals.Orbital(o.label, o.energy + 0.01, float(k < 3), "Beta", -o.coefficients)
                for k, o in enumerate(wave.orbitals)]
        alpha = [orbitals.Orbital(o.label, o.energy, float(k < 5), "Alpha", o.coefficients)
                 for k, o in enumerate(wave.orbitals)]
        for name, sets in (("w", [wave.orbitals]), ("spins", [alpha, beta])):
            (folder / f"{name}.gbw").write_bytes(orca_file(wave, sets))
            got = read_gbw(folder / f"{name}.gbw")
            n = len(wave.orbitals)
            if [(o.spin.lower(), o.occupation, o.energy) for o in got.orbitals] != \
                    [(o.spin.lower(), o.occupation, o.energy) for own in sets for o in own]:
                fail(f"gbw: {name}: the spins, occupations or energies are not the file's")
            if not np.allclose(got.positions, wave.positions) or list(got.elements) != list(wave.elements):
                fail(f"gbw: {name}: the atoms are not the file's")
            for k, theirs in zip(reference["orbitals"], reference["values"].T):
                for i, sign in ((int(k), 1),) + (((int(k) + n, -1),) if len(sets) > 1 else ()):
                    if (off := np.abs(sign * orbitals.evaluate(got, i, reference["points"]) - theirs).max()) > 1e-6:
                        fail(f"gbw: {name}: orbital {i + 1} is {off:.1e} away from PySCF's")
        check_offered(orbitals, got, "spins", {"alpha": [o.energy for o in alpha], "beta": [o.energy for o in beta]},
                      {"alpha": 5, "beta": 3})
        print("gbw: water, s to f, one set of orbitals and two: PySCF's values, both spins offered")

        check_refusals(orbitals, read_gbw, wave, folder)
        beside = [q for p in files if p.suffix == ".gbw" for q in (p, p.with_suffix(".S.tmp"), p.with_suffix(".out"))]
        if lost := [p.name for p in files if p not in beside or not p.is_file()]:
            fail(f"gbw: {lost}: not there, or of no .gbw given")
        for path in files:
            if path.suffix == ".gbw":
                check_file(orbitals, read_gbw, path)

        gates.bundle()
        say = Say(gates, folder)
        shutil.copy(folder / "w.gbw", folder / "W2.GBW")
        shutil.copy(ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb", folder)
        with say.serving("1L2Y.pdb", "w.gbw") as (get, _):
            for words in (("open", "W2.GBW"), ("open", "spins.gbw", "--name", "both")):
                done = say.run(*words)
                if done.returncode:
                    fail(f"gbw: `vitrall {short(words)}`: {done.stderr[-400:]!r}")
            listed = {s["name"]: s["kind"] for s in json.loads(get("/api/scenes")[1])}
            if listed != {"1L2Y": "structure", "w": "orbital", "W2": "orbital", "both": "orbital"}:
                fail(f"gbw: the scenes are {listed}")
            labels = {name: [o["label"] for o in json.loads(get(f"/api/scene/{name}")[1])["orbitals"]]
                      for name in ("W2", "both")}
            if labels != {"W2": GAP, "both": [f"{s}-{label}" for s in ("alpha", "beta") for label in GAP]}:
                fail(f"gbw: the orbitals offered are {labels}")
            done = say.run("open", "mm.gbw")
            if done.returncode == 0 and get("/api/scene/mm")[0] == 200:
                fail("gbw: a file without a basis opens")
        with gates.served_view([], ("--orbital", f"spins={folder / 'spins.gbw'}")) as (vitrall, until):
            run, cmd, _, _ = gates.view_driver(vitrall)
            until("the orbital", lambda: run("orbital beta-homo").stdout.strip().endswith("beta-HOMO"),
                  show=lambda: run("orbital beta-homo").stderr)
        print("gbw: opened as a file, in a serve and in the view")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
