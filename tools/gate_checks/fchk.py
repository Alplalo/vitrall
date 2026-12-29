"""The gate `fchk [FCHK...]`: the orbitals of a Gaussian formatted checkpoint are the calculation's own.

A water of Gaussian's (RHF/6-31G(d)) against the values of the same orbitals by PySCF, from a calculation of its own at
the same geometry. Files made here with one shell of each type, whose orbital k is its function k, against the formulas:
the order Gaussian writes them in, which no small calculation holds whole. The orbitals of each file given, any size,
must be orthonormal (C S C^T = 1, S worked out here from the functions read): a wrong order, sign, scale or centre of
any function shows there. Files that hold no orbitals, are cut or hold shells past g are refused saying why.

An open shell offers the orbitals around the gap of both spins, alpha-HOMO and beta-HOMO, whatever file they come from.

Then the program: a .fchk opens where a .molden does, and the view draws it, each spin its own."""
from __future__ import annotations

import json
import math
import re
import shutil
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .pieces import Say, short

WATER = ROOT / "tests" / "data" / "water_631gd"
# Each shell type of Gaussian's and its functions in the file's order, as powers of x, y, z or as sums of them.
CARTESIAN = {0: ["1"], 1: ["x", "y", "z"], 2: ["xx", "yy", "zz", "xy", "xz", "yz"],
             3: ["xxx", "yyy", "zzz", "xyy", "xxy", "xxz", "xzz", "yzz", "yyz", "xyz"],
             4: ["zzzz", "yzzz", "yyzz", "yyyz", "yyyy", "xzzz", "xyzz", "xyyz", "xyyy", "xxzz", "xxyz", "xxyy", "xxxz",
                 "xxxy", "xxxx"]}
SPHERICAL = {-2: ["2zz-xx-yy", "xz", "yz", "xx-yy", "xy"],
             -3: ["2zzz-3xxz-3yyz", "4xzz-xxx-xyy", "4yzz-xxy-yyy", "xxz-yyz", "xyz", "xxx-3xyy", "3xxy-yyy"],
             -4: ["8zzzz+3xxxx+3yyyy+6xxyy-24xxzz-24yyzz", "4xzzz-3xxxz-3xyyz", "4yzzz-3xxyz-3yyyz",
                  "6xxzz-6yyzz-xxxx+yyyy", "6xyzz-xxxy-xyyy", "xxxz-3xyyz", "3xxyz-yyyz", "xxxx-6xxyy+yyyy",
                  "xxxy-xyyy"]}
ORTHONORMAL = 2e-5  # the file has nine figures of each coefficient; a cc-pVTZ of 33 atoms gives 2.5e-6


def polynomial(text: str) -> dict[tuple[int, int, int], float]:
    """'2zz-xx' as {(0, 0, 2): 2.0, (2, 0, 0): -1.0}; '1' as {(0, 0, 0): 1.0}."""
    if text == "1":
        return {(0, 0, 0): 1.0}
    return {tuple(powers.count(c) for c in "xyz"): float(number or 1) * (-1 if sign == "-" else 1)
            for sign, number, powers in re.findall(r"([+-]?)(\d*)([xyz]+)", text)}


def write_fchk(path: Path, fields: list[tuple[str, str, object]], title: str = "made by the gate") -> None:
    """A checkpoint of these fields (name, I or R, a number or a list), each as Gaussian writes it."""
    lines = [f"{title:<72}", f"{'SP':<10}{'RHF':<60}{'Gen':<30}"]
    for name, kind, value in fields:
        if isinstance(value, (int, float)):
            lines.append(f"{name:<40}   {kind}     " + (f"{value:12d}" if kind == "I" else f"{value:22.15E}"))
            continue
        values = list(value)
        lines.append(f"{name:<40}   {kind}   N={len(values):12d}")
        per, form = (6, "{:12d}") if kind == "I" else (5, "{:16.8E}")
        lines += ["".join(form.format(v) for v in values[k:k + per]) for k in range(0, len(values), per)]
    path.write_text("\n".join(lines) + "\n")


def one_shell(path: Path, kind: int, functions: int, **change) -> None:
    """An atom with one shell of that type, two primitives, whose orbital k is its function k alone."""
    import numpy as np
    first = {"Number of atoms": 1, "Multiplicity": 1, "Number of electrons": 2, "Number of alpha electrons": 1,
             "Number of beta electrons": 1, "Number of basis functions": functions,
             "Number of independent functions": functions, "Atomic numbers": [8], "Nuclear charges": [8.0],
             "Current cartesian coordinates": [0.3, -0.2, 0.5], "Shell types": [kind],
             "Number of primitives per shell": [2], "Shell to atom map": [1], "Primitive exponents": [1.3, 0.4],
             "Contraction coefficients": [0.6, 0.5], "Coordinates of each shell": [0.3, -0.2, 0.5],
             "Alpha Orbital Energies": [-1.0 + 0.1 * k for k in range(functions)],
             "Alpha MO coefficients": np.eye(functions).ravel().tolist()}
    if kind == -1:
        first["P(S=P) Contraction coefficients"] = [0.2, 0.9]
    fields = {k: v for k, v in (first | change).items() if v is not None}
    write_fchk(path, [(k, "R" if isinstance(np.ravel(v)[0].item(), float) else "I", v) for k, v in fields.items()])


def expected(poly: dict, exponents, weights, points):
    """The function of that polynomial over those primitives, normalised (each primitive, then the sum), at points."""
    import numpy as np
    nodes, w = np.polynomial.hermite.hermgauss(10)

    def product(p: float) -> float:
        total = 0.0
        for a, ca in poly.items():
            for b, cb in poly.items():
                total += ca * cb * math.prod(float((w * (nodes / math.sqrt(p)) ** (i + j)).sum()) / math.sqrt(p)
                                             for i, j in zip(a, b))
        return total

    c = [d / math.sqrt(product(2 * a)) for a, d in zip(exponents, weights)]
    norm = math.sqrt(sum(x * y * product(a + b) for x, a in zip(c, exponents) for y, b in zip(c, exponents)))
    r = points - np.array([0.3, -0.2, 0.5])
    shape = sum(k * r[:, 0] ** l * r[:, 1] ** m * r[:, 2] ** n for (l, m, n), k in poly.items())
    return shape * sum(x * np.exp(-a * (r * r).sum(1)) for x, a in zip(c, exponents)) / norm


def overlap(wave):
    """The overlap of the functions read, by Gauss-Hermite quadrature of each pair of primitives (exact for them)."""
    import numpy as np
    rows = [(mu, *wave.positions[centre], a, x * k, *powers) for mu, (centre, alphas, weights, poly)
            in enumerate(wave.functions) for a, x in zip(alphas, weights) for powers, k in poly.items()]
    p = np.array(rows)
    out = np.zeros((len(wave.functions),) * 2)
    nodes, w = np.polynomial.hermite.hermgauss(6)
    for start in range(0, len(p), 300):
        a, b = p[start:start + 300, None, :], p[None]
        total = a[..., 4] + b[..., 4]
        far = sum((a[..., 1 + k] - b[..., 1 + k]) ** 2 for k in range(3))
        value = a[..., 5] * b[..., 5] * np.exp(-a[..., 4] * b[..., 4] / total * far)
        for k in range(3):
            centre = (a[..., 4] * a[..., 1 + k] + b[..., 4] * b[..., 1 + k]) / total
            axis = 0.0
            for x, weight in zip(nodes, w):
                at = centre + x / np.sqrt(total)
                axis = axis + weight * (at - a[..., 1 + k]) ** a[..., 6 + k] * (at - b[..., 1 + k]) ** b[..., 6 + k]
            value = value * axis / np.sqrt(total)
        np.add.at(out, (p[start:start + 300, 0].astype(int)[:, None], p[None, :, 0].astype(int)), value)
    return out


GAP = ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"]


def values_of(path: Path, name: str) -> list[float]:
    """The values of the checkpoint's field, read here."""
    lines = path.read_text(encoding="latin-1").split("\n")
    at = next((k for k, line in enumerate(lines) if line[:40].strip() == name), None)
    if at is None:
        return []
    if "N=" not in lines[at]:
        return [float(lines[at][44:])]
    n = int(lines[at].split("N=")[1])
    return [float(x) for line in lines[at + 1:at + 1 + (n + 4) // 5] for x in line.split()][:n]


def check_offered(orbitals, wave, name: str, energies: dict[str, list[float]], electrons: dict[str, int]) -> None:
    """The orbitals the view is given: around the gap of each spin, named, with that orbital's energy and terms."""
    import numpy as np
    data, open_shell, want = orbitals.for_view(wave), len(energies["beta"]) > 0, []
    own_reference = "alpha" if electrons["alpha"] else "beta"
    for spin, own in energies.items():
        for offset in range(-3, 3):
            if 0 <= (k := electrons[spin] + offset) < len(own):
                label = GAP[offset + 3]
                want.append((f"{spin}-{label}" if open_shell else label, own[k], spin))
    got = [(o["label"], o["energy"], wave.orbitals[o["index"]].spin.lower()) for o in data["orbitals"]]
    if got != want:
        fail(f"fchk: {name}: the orbitals offered are {got}, not {want}")
    for o in data["orbitals"]:
        if np.abs(np.reshape(o["terms"], (-1, 8)) - orbitals.terms(wave, o["index"])).max() > 1e-8:
            fail(f"fchk: {name}: the terms of {o['label']} are another orbital's")
    first = data["orbitals"][data["reference"]["orbital"]]["label"]
    if first != (f"{own_reference}-HOMO" if open_shell else "HOMO"):
        fail(f"fchk: {name}: the values the view checks itself with are of {first}")


def check(gates, *files: Path) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    from vitrall.readers import orbitals
    from vitrall.readers.fchk import read_fchk

    folder = Path(tempfile.mkdtemp(prefix="vitrall-fchk-"))
    try:
        # 1. Water, against PySCF's own calculation (an orbital's sign is nobody's).
        wave, reference = read_fchk(f"{WATER}.fchk"), np.load(f"{WATER}.reference.npz")
        if (len(wave.functions), len(wave.orbitals), wave.homo()) != (19, 19, 4):
            fail(f"fchk: water: {len(wave.functions)} functions, {len(wave.orbitals)} orbitals, HOMO {wave.homo()}")
        for k, theirs in zip(reference["orbitals"], reference["values"].T):
            mine = orbitals.evaluate(wave, int(k), reference["points"])
            off = min(np.abs(mine - theirs).max(), np.abs(mine + theirs).max())
            if off > 1e-6:
                fail(f"fchk: water: orbital {k + 1} is {off:.1e} away from PySCF's")
        print("fchk: water: five orbitals are PySCF's")

        # 2. Each type of shell, function by function.
        points = np.random.default_rng(2).normal(0, 1.1, (60, 3))
        for kind, names in (CARTESIAN | SPHERICAL | {-1: ["1", "x", "y", "z"]}).items():
            one_shell(folder / "one.fchk", kind, len(names))
            wave = read_fchk(folder / "one.fchk")
            for k, name in enumerate(names):
                weights = [0.2, 0.9] if kind == -1 and k else [0.6, 0.5]
                want = expected(polynomial(name), [1.3, 0.4], weights, points)
                got = orbitals.evaluate(wave, k, points)
                if np.abs(got - want).max() > 1e-6:
                    fail(f"fchk: function {k + 1} of a shell of type {kind} is not {name}")
        print("fchk: every function of the shells s to g, Cartesian and spherical, in its place")

        # 3. Who is occupied: closed, open by pairs of orbitals, and open with one set.
        for name, change, want in (
                ("closed", {}, [("alpha", 2.0), ("alpha", 0.0), ("alpha", 0.0)]),
                ("restricted open", {"Multiplicity": 3, "Number of alpha electrons": 2, "Number of beta electrons": 0},
                 [("alpha", 1.0), ("alpha", 1.0), ("alpha", 0.0)]),
                ("unrestricted", {"Multiplicity": 2, "Number of electrons": 3, "Number of alpha electrons": 2,
                                  "Beta Orbital Energies": [-0.8, -0.2, 0.4],
                                  "Beta MO coefficients": np.eye(3)[::-1].ravel().tolist()},
                 [("alpha", 1.0), ("alpha", 1.0), ("alpha", 0.0), ("beta", 1.0), ("beta", 0.0), ("beta", 0.0)])):
            one_shell(folder / "one.fchk", 1, 3, **change)
            wave = read_fchk(folder / "one.fchk")
            got = [(o.spin.lower(), o.occupation) for o in wave.orbitals]
            if got != want:
                fail(f"fchk: {name}: the orbitals are {got}, not {want}")
            if name == "unrestricted" and [o.energy for o in wave.orbitals[3:]] != [-0.8, -0.2, 0.4]:
                fail("fchk: unrestricted: the beta energies are not the file's")

        # 4. The orbitals offered, of both spins in an open shell: also with few orbitals, or none occupied in one.
        shape = {"Alpha Orbital Energies": [-9.0, -2.0, -1.5, -1.0, -0.5, 0.1, 0.2, 0.3, 0.4, 0.5],
                 "Beta Orbital Energies": [-8.0, -1.9, -1.4, 0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65],
                 "Alpha MO coefficients": np.eye(10).ravel().tolist(),
                 "Beta MO coefficients": np.eye(10)[::-1].ravel().tolist()}
        for a, b in ((5, 3), (1, 0), (0, 1), (9, 9)):
            one_shell(folder / "one.fchk", 3, 10, **shape, **{"Number of alpha electrons": a,
                                                              "Number of beta electrons": b})
            energies = {s: shape[f"{s.title()} Orbital Energies"] for s in ("alpha", "beta")}
            check_offered(orbitals, read_fchk(folder / "one.fchk"), f"{a} alpha and {b} beta electrons", energies,
                          {"alpha": a, "beta": b})
        # Two alpha electrons in orbitals of equal energy, as triplet oxygen's: the LUMO is the empty one after both.
        shape["Alpha Orbital Energies"] = [-9.0, -2.0, -2.0, -2.0, -0.5, 0.1, 0.2, 0.3, 0.4, 0.5]
        one_shell(folder / "one.fchk", 3, 10, **shape, **{"Number of alpha electrons": 3,
                                                          "Number of beta electrons": 1})
        check_offered(orbitals, read_fchk(folder / "one.fchk"), "equal energies",
                      {s: shape[f"{s.title()} Orbital Energies"] for s in ("alpha", "beta")}, {"alpha": 3, "beta": 1})
        print("fchk: an open shell offers the orbitals around the gap of both spins")

        # 5. What is refused, and why.
        text = Path(f"{WATER}.fchk").read_text()
        cut = text[:text.index("Alpha MO coefficients") + 400]
        orbitals_of = ("Alpha MO coefficients", "Alpha Orbital Energies")
        one_shell(folder / "none.fchk", 1, 3, **dict.fromkeys(orbitals_of))
        write_fchk(folder / "force.fchk", [("Number of atoms", "I", 1), ("Atomic numbers", "I", [8]),
                                           ("Cartesian Force Constants", "R", [0.1] * 6)])  # as converters write one
        one_shell(folder / "h.fchk", -5, 11)
        (folder / "cut.fchk").write_text(cut)
        (folder / "text.fchk").write_text("not a checkpoint\n")
        for name, words in (("none", "no orbital coefficients"), ("force", "no orbital coefficients"), ("h", "-5"),
                            ("cut", "Alpha MO coefficients"), ("text", "not a formatted checkpoint")):
            try:
                read_fchk(folder / f"{name}.fchk")
            except orbitals.OrbitalFileError as e:
                if words not in str(e) or not str(e).startswith(str(folder / f"{name}.fchk")):
                    fail(f"fchk: {name}.fchk is refused with {str(e)!r}: it should begin with the file and say "
                         f"{words!r}")
            else:
                fail(f"fchk: {name}.fchk is read as if it held orbitals")

        # 6. The files given.
        for path in files:
            wave = read_fchk(path)
            s = overlap(wave)
            for spin in ("alpha", "beta"):
                c = np.array([o.coefficients for o in wave.orbitals if o.spin.lower() == spin])
                if len(c) and (off := np.abs(c @ s @ c.T - np.eye(len(c))).max()) > ORTHONORMAL:
                    fail(f"fchk: {path.name}: its {spin} orbitals are not orthonormal, by {off:.1e}")
            check_offered(orbitals, wave, path.name,
                          {s: values_of(path, f"{s.title()} Orbital Energies") for s in ("alpha", "beta")},
                          {s: int(values_of(path, f"Number of {s} electrons")[0]) for s in ("alpha", "beta")})
            print(f"fchk: {path.name}: {len(wave.elements)} atoms, {len(wave.functions)} functions, "
                  f"{len(wave.orbitals)} orbitals, orthonormal", flush=True)

        # 7. The program: its suffixes, alone, opened in a serve, and among other files.
        gates.bundle()
        say = Say(gates, folder)
        for name in ("w.fchk", "W2.FCHK", "w3.fch"):
            shutil.copy(f"{WATER}.fchk", folder / name)
        shutil.copy(ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb", folder)
        with say.serving("1L2Y.pdb", "w.fchk") as (get, _):
            for words in (("open", "W2.FCHK"), ("open", "w3.fch", "--name", "third")):
                done = say.run(*words)
                if done.returncode:
                    fail(f"fchk: `vitrall {short(words)}`: {done.stderr[-400:]!r}")
            listed = {s["name"]: s["kind"] for s in json.loads(get("/api/scenes")[1])}
            if listed != {"1L2Y": "structure", "w": "orbital", "W2": "orbital", "third": "orbital"}:
                fail(f"fchk: the scenes are {listed}")
            payloads = [json.loads(get(f"/api/scene/{name}")[1]) for name in ("w", "W2", "third")]
            labels = [o["label"] for o in payloads[0]["orbitals"]]
            if labels != GAP:
                fail(f"fchk: the orbitals offered are {labels}")
            if any(p["orbitals"] != payloads[0]["orbitals"] for p in payloads):
                fail("fchk: the same file under another suffix gives other orbitals")
        print("fchk: opened as a file, in a serve and as an option")

        # An oxygen whose alpha HOMO is its px and whose beta one is its pz, seen from its end: a lobe hides the other.
        px, pz = np.eye(3).ravel().tolist(), np.eye(3)[::-1].ravel().tolist()
        one_shell(folder / "spins.fchk", 1, 3, **{"Beta Orbital Energies": [-0.8, -0.2, 0.4],
                                                  "Alpha MO coefficients": px, "Beta MO coefficients": pz})
        with gates.served_view([], ("--orbital", f"spins={folder / 'spins.fchk'}")) as (vitrall, until):
            run, cmd, _, _ = gates.view_driver(vitrall)
            until("the orbital", lambda: "saved" in run("png first 480 360").stdout,
                  show=lambda: run("png first 480 360").stderr)

            def lobes(name: str) -> tuple[float, float]:
                picture = read_png(Path(cmd(f"png {name} 480 360").split(" · saved ", 1)[1]))[..., :3].astype(int)
                turn = picture[..., 0] - picture[..., 2]
                return round(float((turn > 60).mean()), 3), round(float((turn < -60).mean()), 3)

            opened = lobes("opened")
            for line, both in (("orbital beta-homo", False), ("orbital Alpha-HOMO", True), ("orbital 4", False)):
                said, seen = cmd(line), lobes("then")
                if not said.lower().endswith("alpha-homo" if both else "beta-homo"):
                    fail(f"fchk: `{line}` said {said!r}")
                if max(seen) < 0.05 or (min(seen) > 0.05) != both or (both and seen != opened):
                    fail(f"fchk: `{line}` draws {seen} of the figure in each colour; opened, it drew {opened}")
        print("fchk: the view opens at the alpha HOMO and draws each spin its own")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
