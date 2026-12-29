"""Orbitals from Gaussian's formatted checkpoints: a water of Gaussian's against PySCF's values, and files written here."""
import json
import re
import shutil
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

from vitrall import cli, entries, typed
from vitrall.readers import orbitals
from vitrall.readers.fchk import read_fchk
from vitrall.server import Library

DATA = Path(__file__).parent / "data"
WATER = DATA / "water_631gd.fchk"
CENTRE = np.array([0.3, -0.2, 0.5])
AROUND = ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"]
# The functions of each shell type in the file's order, as sums of powers of x, y and z.
FUNCTIONS = {
    0: "1", 1: "x y z", -1: "1 x y z", 2: "xx yy zz xy xz yz", 3: "xxx yyy zzz xyy xxy xxz xzz yzz yyz xyz",
    4: "zzzz yzzz yyzz yyyz yyyy xzzz xyzz xyyz xyyy xxzz xxyz xxyy xxxz xxxy xxxx",
    -2: "2zz-xx-yy xz yz xx-yy xy",
    -3: "2zzz-3xxz-3yyz 4xzz-xxx-xyy 4yzz-xxy-yyy xxz-yyz xyz xxx-3xyy 3xxy-yyy",
    -4: "8zzzz+3xxxx+3yyyy+6xxyy-24xxzz-24yyzz 4xzzz-3xxxz-3xyyz 4yzzz-3xxyz-3yyyz 6xxzz-6yyzz-xxxx+yyyy "
        "6xyzz-xxxy-xyyy xxxz-3xyyz 3xxyz-yyyz xxxx-6xxyy+yyyy xxxy-xyyy"}


def field(name: str, value) -> str:
    """A field as Gaussian writes it: a number or a list of them, whole or real."""
    kind = "I" if isinstance(np.ravel(value)[0].item(), int) else "R"
    if not isinstance(value, list):
        return f"{name:<40}   {kind}     " + (f"{value:12d}" if kind == "I" else f"{value:22.15E}") + "\n"
    per, form = (6, "{:12d}") if kind == "I" else (5, "{:16.8E}")
    lines = ["".join(form.format(v) for v in value[k:k + per]) for k in range(0, len(value), per)]
    return "\n".join([f"{name:<40}   {kind}   N={len(value):12d}", *lines]) + "\n"


def one_shell(kind: int, functions: int, **change) -> str:
    """The text of a checkpoint: an oxygen with a shell of that type, whose orbital k is its function k. change: fields
    by name, None to leave one out."""
    fields = {"Number of atoms": 1, "Number of alpha electrons": 1, "Number of beta electrons": 1,
              "Number of basis functions": functions, "Atomic numbers": [8],
              "Current cartesian coordinates": CENTRE.tolist(), "Shell types": [kind],
              "Number of primitives per shell": [2], "Shell to atom map": [1], "Primitive exponents": [1.3, 0.4],
              "Contraction coefficients": [0.6, 0.5], "P(S=P) Contraction coefficients": [0.2, 0.9],
              "Alpha Orbital Energies": [-1.0 + 0.1 * k for k in range(functions)],
              "Alpha MO coefficients": np.eye(functions).ravel().tolist()} | change
    return "a title\nSP        RHF       Gen\n" + "".join(field(k, v) for k, v in fields.items() if v is not None)


def polynomial(text: str, r: np.ndarray) -> np.ndarray:
    """The values at r of a function of FUNCTIONS, without its Gaussian."""
    total = np.zeros(len(r))
    for sign, number, powers in re.findall(r"([+-]?)(\d*)([xyz]*)", text):
        if number or powers:
            total += float(f"{sign}{number or 1}") * np.prod([r[:, "xyz".index(axis)] for axis in powers], axis=0)
    return total


class CheckpointCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def file(self, text: str | bytes, name: str = "one.fchk") -> Path:
        path = self.folder / name
        path.write_bytes(text if isinstance(text, bytes) else text.encode("latin-1"))
        return path

    def read(self, text: str | bytes) -> orbitals.Wavefunction:
        return read_fchk(self.file(text))

    def assertRefused(self, text: str | bytes, *words: str):
        path = self.file(text)
        with self.assertRaises(orbitals.OrbitalFileError) as refused:
            read_fchk(path)
        self.assertTrue(str(refused.exception).startswith(f"{path}: "), refused.exception)
        for each in words:
            self.assertIn(each, str(refused.exception))


class ReadTest(CheckpointCase):
    def test_water_against_pyscf(self):
        wf, reference = read_fchk(WATER), np.load(DATA / "water_631gd.reference.npz")
        self.assertEqual((len(wf.functions), len(wf.orbitals), wf.homo(), wf.title), (19, 19, 4, "water_631gd"))
        self.assertEqual(wf.elements.tolist(), [8, 1, 1])
        for k, theirs in zip(reference["orbitals"], reference["values"].T):
            mine = orbitals.evaluate(wf, int(k), reference["points"])
            off = min(np.abs(mine - theirs).max(), np.abs(mine + theirs).max())  # its sign is nobody's
            self.assertLess(off, 1e-6, f"orbital {k}")

    def test_order_of_the_functions_of_each_shell(self):
        points = np.random.default_rng(3).normal(0, 1.0, (50, 3))
        r = points - CENTRE
        for kind, names in FUNCTIONS.items():
            wf = self.read(one_shell(kind, len(names.split()), **{"Number of primitives per shell": [1],
                                                                  "Primitive exponents": [0.7],
                                                                  "Contraction coefficients": [1.0],
                                                                  "P(S=P) Contraction coefficients": [1.0]}))
            self.assertEqual(len(wf.functions), len(names.split()))
            for k, name in enumerate(names.split()):
                with self.subTest(kind=kind, function=name):
                    mine = orbitals.evaluate(wf, k, points) * np.exp(0.7 * (r * r).sum(1))
                    theirs = polynomial(name, r)
                    np.testing.assert_allclose(mine / np.linalg.norm(mine), theirs / np.linalg.norm(theirs), atol=1e-9)

    def test_shells_after_a_cartesian_g(self):
        change = {"Shell types": [4, -1], "Number of primitives per shell": [1, 1], "Shell to atom map": [1, 1]}
        wf = self.read(one_shell(4, 19, **change))
        self.assertEqual([wf.functions[int(np.flatnonzero(o.coefficients)[0])][3] for o in wf.orbitals],
                         [{tuple(name.count(axis) for axis in "xyz"): 1.0}
                          for name in f"{FUNCTIONS[4]} {FUNCTIONS[-1]}".split()])

    def test_an_sp_shell_is_an_s_and_a_p(self):
        wf = self.read(one_shell(-1, 4))
        self.assertEqual([(s.center, s.l, s.exponents.tolist(), s.coefficients.tolist()) for s in wf.shells],
                         [(0, 0, [1.3, 0.4], [0.6, 0.5]), (0, 1, [1.3, 0.4], [0.2, 0.9])])

    def test_occupations(self):
        beta = {"Beta Orbital Energies": [-0.8, -0.2, 0.4], "Beta MO coefficients": np.eye(3)[::-1].ravel().tolist()}
        for name, alphas, betas, change, want in (
                ("closed", 2, 2, {}, [2, 2, 0]), ("restricted open", 2, 1, {}, [2, 1, 0]),
                ("unrestricted", 2, 1, beta, [1, 1, 0, 1, 0, 0]), ("no beta electron", 1, 0, beta, [1, 0, 0, 0, 0, 0]),
                ("more beta", 1, 2, beta, [1, 0, 0, 1, 1, 0])):
            with self.subTest(name):
                wf = self.read(one_shell(1, 3, **change, **{"Number of alpha electrons": alphas,
                                                            "Number of beta electrons": betas}))
                self.assertEqual([o.occupation for o in wf.orbitals], want)
                self.assertEqual(orbitals.electrons(wf), {"alpha": alphas, "beta": betas})  # as the file counts them
                self.assertEqual([o.spin for o in wf.orbitals], (["Alpha"] * 3 + ["Beta"] * 3)[:len(want)])
                if change:
                    self.assertEqual([o.energy for o in wf.orbitals[3:]], [-0.8, -0.2, 0.4])
                    self.assertEqual(wf.orbitals[3].coefficients.tolist(), [0, 0, 1])

    def test_fewer_orbitals_than_functions(self):
        rows = np.arange(1.0, 13.0).reshape(2, 6)
        wf = self.read(one_shell(2, 6, **{"Alpha Orbital Energies": [-0.5, 0.5],
                                          "Alpha MO coefficients": rows.ravel().tolist()}))
        self.assertEqual([o.coefficients.tolist() for o in wf.orbitals], rows.tolist())
        self.assertEqual([o["label"] for o in orbitals.for_view(wf)["orbitals"]], ["HOMO", "LUMO"])

    def test_other_fields_are_passed_over(self):
        # Of every type, one with a text that looks like a needed field.
        fake = f"{'Number of atoms':<40}   I     {9:12d}\n"
        others = (f"{'Full Title':<40}   C   N={6:12d}\n{fake}{'end':<12}\n" + f"{'Flags':<40}   L   N={80:12d}\n"
                  + "T" * 72 + "\n" + "F" * 8 + "\n" + f"{'Names':<40}   H   N={10:12d}\n" + "Alpha MO" * 9 + "\nx\n"
                  + field("Cartesian Force Constants", [0.1] * 21) + field("Empty", 0)
                  + f"{'None':<40}   R   N={0:12d}\n")
        head, rest = one_shell(1, 3).split("Atomic numbers", 1)
        wf = self.read(head + others + "Atomic numbers" + rest + others)
        self.assertEqual((len(wf.elements), len(wf.orbitals)), (1, 3))

    def test_fifty_megabytes_take_under_a_second(self):
        # 850 functions, the orbitals of both spins, and as much again that no orbital needs.
        n = 850

        def reals(name: str, count: int) -> str:
            return f"{name:<40}   R   N={count:12d}\n" + ("  1.00000000E-01" * 5 + "\n") * (count // 5)

        text = one_shell(0, 1, **{
            "Number of basis functions": n, "Shell types": [0] * n, "Number of primitives per shell": [1] * n,
            "Shell to atom map": [1] * n, "Primitive exponents": None, "Contraction coefficients": None,
            "P(S=P) Contraction coefficients": None, "Alpha Orbital Energies": None, "Alpha MO coefficients": None})
        text += "".join(reals(name, n) for name in ("Primitive exponents", "Contraction coefficients",
                                                    "Alpha Orbital Energies", "Beta Orbital Energies"))
        text += "".join(reals(name, count) for name, count in (
            ("Alpha MO coefficients", n * n), ("Beta MO coefficients", n * n), ("Cartesian Force Constants", 1_700_000)))
        path = self.file(text)
        self.assertGreater(path.stat().st_size, 50e6)
        taken = []
        for _ in range(3):  # the best of three: the machine may be at something else
            start = time.perf_counter()
            wf = read_fchk(path)
            taken.append(time.perf_counter() - start)
        self.assertEqual((len(wf.functions), len(wf.orbitals)), (n, 2 * n))
        self.assertLess(min(taken), 1.0)

    def test_the_ways_a_number_is_written(self):
        text = one_shell(1, 3)
        plain = self.read(text)
        windows = self.read(text.replace("\n", "\r\n"))
        self.assertEqual([o.coefficients.tolist() for o in windows.orbitals],
                         [o.coefficients.tolist() for o in plain.orbitals])
        self.assertEqual(len(self.read(text.rstrip("\n")).orbitals), 3)  # no end of the last line
        before, after = text.split("Alpha MO coefficients")
        small = self.read(before + "Alpha MO coefficients" + after.replace("  0.00000000E+00", "  1.23456789-101", 1))
        self.assertEqual(small.orbitals[0].coefficients.tolist(), [1, 1.23456789e-101, 0])


class RefusedTest(CheckpointCase):
    def test_no_checkpoint(self):
        self.assertRefused("", "not a formatted checkpoint")
        self.assertRefused("not a checkpoint\n", "not a formatted checkpoint")
        self.assertRefused(bytes(range(256)) * 40, "not a formatted checkpoint")

    def test_no_orbitals(self):
        force = "t\nt\n" + field("Number of atoms", 1) + field("Cartesian Force Constants", [0.1] * 6)
        self.assertRefused(force, "no orbital coefficients", "formchk", "force constants alone")
        self.assertRefused(one_shell(1, 3, **{"Alpha MO coefficients": None}), "no orbital coefficients")

    def test_a_needed_field_missing(self):
        beta = {"Beta Orbital Energies": [0.1] * 3, "Beta MO coefficients": [0.1] * 9}
        for name in ("Number of alpha electrons", "Number of beta electrons", "Number of basis functions",
                     "Atomic numbers", "Current cartesian coordinates", "Shell types", "Number of primitives per shell",
                     "Shell to atom map", "Primitive exponents", "Contraction coefficients",
                     "P(S=P) Contraction coefficients", "Alpha Orbital Energies", *beta):
            with self.subTest(name):
                self.assertRefused(one_shell(-1, 4, **(beta if name in beta else {}) | {name: None}),
                                   f": {name}: missing", "cut or damaged")

    def test_cut_anywhere_in_the_coefficients(self):
        text = one_shell(1, 3)
        start = text.index("\n", text.index("Alpha MO coefficients")) + 1
        for end in range(start, len(text) - 1):
            with self.subTest(end=end - start):
                self.assertRefused(text[:end], "Alpha MO coefficients", "cut or damaged")

    def test_lines_missing_before_the_next_field(self):
        lines = WATER.read_text().splitlines(keepends=True)
        for name in ("Atomic numbers", "Current cartesian coordinates", "Shell types", "Number of primitives per shell",
                     "Shell to atom map", "Primitive exponents", "Contraction coefficients",
                     "P(S=P) Contraction coefficients", "Alpha Orbital Energies", "Alpha MO coefficients"):
            first = next(k for k, line in enumerate(lines) if line[:40].rstrip() == name) + 1
            after = next(k for k in range(first, len(lines)) if lines[k][0] != " ")
            for kept in {after - 1, first}:  # its last line missing, or all of them
                with self.subTest(name=name, kept=kept - first):
                    self.assertRefused("".join(lines[:kept] + lines[after:]), f": {name}: ", "cut or damaged")

    def test_cut_before_the_coefficients(self):
        text = one_shell(1, 3)
        energies = text.index("\n", text.index("Alpha Orbital Energies")) + 1
        for end in (energies, energies + 20, energies + 40):
            self.assertRefused(text[:end], ": Alpha Orbital Energies: ", "cut or damaged")

    def test_lines_missing_in_a_field_passed_over(self):
        text = one_shell(1, 3)
        short = f"{'Force':<40}   R   N={15:12d}\n" + ("  1.00000000E-01" * 5 + "\n") * 2
        wf = self.read(text.replace("Alpha MO", short + "Alpha MO"))
        self.assertEqual([o.coefficients.tolist() for o in wf.orbitals], np.eye(3).tolist())

    def test_atoms_past_radon(self):
        for number in (87, 92, 300):
            with self.subTest(number=number):
                self.assertRefused(one_shell(1, 3, **{"Atomic numbers": [number]}), f"atomic number {number}", "radon")
        radon = orbitals.for_view(self.read(one_shell(1, 3, **{"Atomic numbers": [86]})))
        self.assertEqual(radon["atoms"]["names"], ["Rn1"])

    def test_what_is_no_number(self):
        text = one_shell(1, 3)
        for old, new, name in (("  1.30000000E+00", " ***************", "Primitive exponents"),
                               ("  1.30000000E+00", "             NaN", "Primitive exponents"),
                               ("  6.00000000E-01", "        Infinity", "Contraction coefficients"),
                               (f"{'Shell types':<40}   I   N={1:12d}", f"{'Shell types':<40}   I   N= ***********",
                                "Shell types"),
                               (f"{'Number of alpha electrons':<40}   I     {1:12d}",
                                f"{'Number of alpha electrons':<40}   I     {'x':>12}", "Number of alpha electrons")):
            with self.subTest(new=new):
                self.assertIn(old, text)
                self.assertRefused(text.replace(old, new, 1), f": {name}: ", "cut or damaged")

    def test_fields_that_do_not_agree(self):
        for name, value in (("Atomic numbers", [8, 1]), ("Current cartesian coordinates", [0.1, 0.2]),
                            ("Shell to atom map", [2]), ("Shell to atom map", [0]),
                            ("Number of primitives per shell", [3]), ("Number of primitives per shell", [0]),
                            ("Primitive exponents", [1.3, 0.0]), ("Number of basis functions", 4),
                            ("Alpha MO coefficients", [0.1] * 8)):
            with self.subTest(name=name, value=value):
                self.assertRefused(one_shell(1, 3, **{name: value}), "cut or damaged")

    def test_shells_past_g(self):
        for kind, functions in ((5, 21), (-5, 11), (-6, 13)):
            with self.subTest(kind=kind):
                self.assertRefused(one_shell(kind, functions), f"a shell of type {kind}")


class BothSpinsTest(CheckpointCase):
    """for_view of an open shell: ten f functions, an orbital each."""
    ALPHA = [-9.0, -2.0, -1.5, -1.0, -0.5, 0.1, 0.2, 0.3, 0.4, 0.5]
    BETA = [-8.0, -1.9, -1.4, 0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65]

    def checkpoint(self, alphas: int, betas: int, both: bool = True) -> orbitals.Wavefunction:
        """both: with beta orbitals; without them, the alpha ones hold every electron."""
        beta = {"Beta Orbital Energies": self.BETA, "Beta MO coefficients": np.eye(10)[::-1].ravel().tolist()}
        return self.read(one_shell(3, 10, **{
            "Number of alpha electrons": alphas, "Number of beta electrons": betas,
            "Alpha Orbital Energies": self.ALPHA}, **(beta if both else {})))

    def molden(self, alphas: int, betas: int, both: bool = True) -> orbitals.Wavefunction:
        """The same orbitals in a Molden file, the two spins by turns."""
        lines = ["[Molden Format]", "[Atoms] AU", "O 1 8 0.3 -0.2 0.5", "[GTO]", "1 0", "f 2 1.0", "1.3 0.6", "0.4 0.5",
                 "", "[MO]"]
        for k in range(10):
            alpha = float(k < alphas) if both else float((k < alphas) + (k < betas))
            for spin, energy, occupation, function in (("Alpha", self.ALPHA[k], alpha, k + 1),
                                                       ("Beta", self.BETA[k], float(k < betas), 10 - k))[:1 + both]:
                lines += ["Sym= A", f"Ene= {energy}", f"Spin= {spin}", f"Occup= {occupation}", f"{function} 1.0"]
        return orbitals.read_molden(self.file("\n".join(lines) + "\n", "one.molden"))

    def offered(self, wf: orbitals.Wavefunction) -> list[tuple[str, int]]:
        """The label of each orbital offered and its place, from 0, among those of its spin in the file."""
        own = {spin: [i for i, o in enumerate(wf.orbitals) if o.spin.lower() == spin] for spin in ("alpha", "beta")}
        return [(o["label"], own[wf.orbitals[o["index"]].spin.lower()].index(o["index"]))
                for o in orbitals.for_view(wf)["orbitals"]]

    def test_the_orbitals_offered(self):
        for alphas, betas, alpha, beta in ((5, 3, (2, AROUND), (0, AROUND)),
                                           (1, 0, (0, AROUND[2:]), (0, AROUND[3:])),
                                           (0, 1, (0, AROUND[3:]), (0, AROUND[2:])),
                                           (9, 10, (6, AROUND[:4]), (7, AROUND[:3]))):
            want = [(f"{spin}-{label}", energies[first + k]) for spin, energies, (first, labels)
                    in (("alpha", self.ALPHA, alpha), ("beta", self.BETA, beta)) for k, label in enumerate(labels)]
            for read in (self.checkpoint, self.molden):
                with self.subTest(read=read.__name__, alphas=alphas, betas=betas):
                    wf = read(alphas, betas)
                    data = json.loads(json.dumps(orbitals.for_view(wf)))
                    self.assertEqual([(o["label"], o["energy"]) for o in data["orbitals"]], want)
                    for o in data["orbitals"]:
                        self.assertTrue(o["label"].startswith(wf.orbitals[o["index"]].spin.lower()))
                        np.testing.assert_allclose(np.reshape(o["terms"], (-1, 8)), orbitals.terms(wf, o["index"]),
                                                   atol=1e-8)
                    grid, reference = data["grid"], data["reference"]
                    first = data["orbitals"][reference["orbital"]]
                    self.assertEqual((first["label"], first["index"]),
                                     ("alpha-HOMO" if alphas else "beta-HOMO", wf.homo()))
                    ijk = np.stack(np.unravel_index(reference["indices"], grid["shape"], order="F"), axis=1)
                    points = (np.array(grid["origin"]) + ijk * grid["spacing"]) / orbitals.BOHR
                    np.testing.assert_allclose(reference["values"], orbitals.evaluate(wf, first["index"], points),
                                               atol=1e-12)

    def test_no_electron_in_either_spin(self):
        for read in (self.checkpoint, self.molden):
            with self.subTest(read=read.__name__), self.assertRaises(orbitals.OrbitalFileError) as refused:
                orbitals.for_view(read(0, 0))
            self.assertEqual(str(refused.exception), "no occupied orbital")

    def test_occupied_and_empty_ones_by_energy(self):
        wf = self.checkpoint(5, 3)
        wf.orbitals[10].energy = -1.0  # the first beta one, above the other two occupied
        wf.orbitals[19].energy = 0.1  # the last beta one, between the first two empty
        wf.orbitals[4].occupation, wf.orbitals[6].occupation = 0.0, 1.0  # an alpha electron two orbitals up
        self.assertEqual(self.offered(wf), [*((f"alpha-{label}", k) for label, k in zip(AROUND, (2, 3, 6, 4, 5, 7))),
                                            *((f"beta-{label}", k) for label, k in zip(AROUND, (1, 2, 0, 3, 9, 4)))])
        self.assertEqual(wf.homo(), 6)

    def test_equal_energies(self):
        # As the two singly occupied orbitals of an oxygen molecule, and the two empty ones of its other spin.
        self.ALPHA = [-9.0, -2.0, -1.5, -0.5, -0.5, 0.1, 0.2, 0.3, 0.4, 0.5]
        self.BETA = [-8.0, -1.9, -1.4, 0.05, 0.05, 0.25, 0.35, 0.45, 0.55, 0.65]
        for read in (self.checkpoint, self.molden):
            for both in (True, False):
                with self.subTest(read=read.__name__, both=both):
                    wf = read(5, 3, both)
                    want = [*zip(AROUND, range(2, 8))]
                    if both:
                        want = [*((f"alpha-{label}", k) for label, k in want),
                                *((f"beta-{label}", k) for k, label in enumerate(AROUND))]
                    self.assertEqual(self.offered(wf), want)
                    data = orbitals.for_view(wf)
                    self.assertEqual([o["occupation"] for o in data["orbitals"][:6]],
                                     [1, 1, 1, 0, 0, 0] if both else [2, 1, 1, 0, 0, 0])
                    self.assertEqual(data["orbitals"][data["reference"]["orbital"]]["index"], wf.homo())
                    self.assertEqual(data["reference"]["orbital"], 2)


class OpenedTest(CheckpointCase):
    """A checkpoint wherever a Molden file is taken; test_drops.py drops one."""

    def test_suffixes(self):
        for name in ("w.fchk", "W.FCHK", "w.fch", "w.Fch"):
            with self.subTest(name):
                self.assertEqual(entries.infer_kind([f"/a/{name}"]), "orbital")
                self.assertEqual(entries.group(["a.pdb", name]), [["a.pdb"], [name]])
                self.assertEqual(entries.group(["t.parm7", name, "t.rst7"]), [[name], ["t.parm7", "t.rst7"]])

    def library(self, *words: str) -> Library:
        return typed.library_from(cli._view_parser().parse_args(list(words)))

    def test_files_and_options(self):
        for name in ("w.fchk", "W2.FCH"):
            shutil.copy(WATER, self.folder / name)
        shutil.copy(DATA / "water_631gss_cart.molden", self.folder / "other.txt")
        files = [str(self.folder / name) for name in ("w.fchk", "W2.FCH", "other.txt")]
        library = self.library(*files[:2], "--orbital", f"named={files[1]}", "--orbital", files[2])
        self.assertEqual(library.names(), [{"name": name, "kind": "orbital"} for name in ("w", "W2", "named", "other")])
        shown = [json.loads(library.get(name)[1]) for name in ("w", "W2", "named", "other")]
        self.assertEqual([o["label"] for o in shown[0]["orbitals"]], AROUND)
        self.assertEqual(shown[0]["orbitals"], shown[1]["orbitals"])
        self.assertEqual(shown[1], shown[2])
        self.assertEqual(shown[3]["title"], "other")  # of any other suffix: read as Molden

    def test_messages(self):
        path = self.file("nothing\n")
        with self.assertRaises(SystemExit) as refused:
            self.library(str(path))
        self.assertEqual(refused.exception.code, f"vitrall: {path}: {path}: not a formatted checkpoint")
        with self.assertRaises(entries.EntryError) as several:
            entries.add_entry(Library(), "orbital", "bad", ["a.fchk", "b.fchk"])
        self.assertEqual(str(several.exception), "give MOLDEN, FCHK or GBW")
        with self.assertRaises(entries.EntryError) as unknown:
            entries.group(["notes.txt"])
        self.assertIn(".molden, .fchk, .fch, .gbw, or a topology", str(unknown.exception))


if __name__ == "__main__":
    unittest.main()
