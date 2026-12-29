"""Orbitals from ORCA 6's .gbw files: written here in ORCA's layout, from the Molden fixtures, against PySCF's values."""
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from test_fchk import CENTRE, polynomial
from vitrall import cli, entries, typed
from vitrall.readers import orbitals
from vitrall.readers.gbw import read_gbw
from vitrall.server import Library

DATA = Path(__file__).parent / "data"
AROUND = ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"]
# ORCA's functions of each shell, in its order, as sums of powers of x, y and z.
FUNCTIONS = {0: "1", 1: "z x y", 2: "2zz-xx-yy xz yz xx-yy xy",
             3: "2zzz-3xxz-3yyz 4xzz-xxx-xyy 4yzz-xxy-yyy xxz-yyz xyz 3xyy-xxx yyy-3xxy"}
# The place of each of them among Molden's, and its sign there.
IN_MOLDEN = {0: [(0, 1)], 1: [(2, 1), (0, 1), (1, 1)], 2: [(k, 1) for k in range(5)],
             3: [(0, 1), (1, 1), (2, 1), (3, 1), (4, 1), (5, -1), (6, -1)]}
SHELL = 608  # bytes
FIRST_SHELL = 16  # where it is in the basis


def gbw(numbers, positions, shells: list[orbitals.Shell], sets: list[tuple]) -> bytes:
    """A file as ORCA 6 writes it. sets: of each, the coefficients (by function in ORCA's order, then by orbital), the
    occupations and the energies."""
    atoms = struct.pack("<i", len(numbers))
    basis = struct.pack("<2i", 6, len(numbers))
    first = 0
    for k, (number, position) in enumerate(zip(numbers, positions)):
        atoms += struct.pack("<6d2i", *position, float(number), 0.5, 1.008, number, 0)
        own = [shell for shell in shells if shell.center == k]
        basis += struct.pack("<2i", k, len(own))
        for shell in own:
            length = len(shell.exponents)
            scaled = shell.coefficients * shell.exponents ** (shell.l / 2 + 0.75)
            unused = [7.5] * (37 - length)
            basis += struct.pack("<4i74d", shell.l, first, length, 0, *shell.exponents, *unused, *scaled, *unused)
            first += 2 * shell.l + 1
    found = struct.pack("<3i", len(sets), len(sets[0][1]), 0)
    for coefficients, occupations, energies in sets:
        found += b"".join(np.ascontiguousarray(each, dtype="<f8").tobytes()
                          for each in (coefficients, occupations, energies)) + b"\xff" * 8 * len(energies)
    parts = b"a title".ljust(512, b"\0"), atoms, basis, found
    starts = [72 + sum(map(len, parts[:k])) for k in range(4)]
    return struct.pack("<9q", -1, 149839, 12345, *starts, 0, 0) + b"".join(parts)


def orca_set(wave: orbitals.Wavefunction, own: list[orbitals.Orbital]) -> tuple:
    """These orbitals of the wavefunction as a set of gbw's."""
    rows, first = [], 0
    molden = np.array([orbital.coefficients for orbital in own]).T
    for shell in wave.shells:
        rows += [sign * molden[first + place] for place, sign in IN_MOLDEN[shell.l]]
        first += 2 * shell.l + 1
    return np.array(rows), [o.occupation for o in own], [o.energy for o in own]


def of_molden(name: str) -> bytes:
    """The file of a Molden fixture, with its one set of orbitals."""
    wave = orbitals.read_molden(DATA / f"{name}.molden")
    return gbw(wave.elements.tolist(), wave.positions, wave.shells, [orca_set(wave, wave.orbitals)])


def changed(data: bytes, part: str, at: int, form: str, *values) -> bytes:
    """The file with those values written at that byte of the part."""
    places = dict(zip(("title", "atoms", "basis", "orbitals"), struct.unpack("<4q", data[24:56])))
    out = bytearray(data)
    struct.pack_into(f"<{form}", out, places[part] + at, *values)
    return bytes(out)


class GbwCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def file(self, data: bytes, name: str = "one.gbw") -> Path:
        path = self.folder / name
        path.write_bytes(data)
        return path

    def read(self, data: bytes) -> orbitals.Wavefunction:
        return read_gbw(self.file(data))

    def assertRefused(self, data: bytes, *words: str):
        path = self.file(data)
        with self.assertRaises(orbitals.OrbitalFileError) as refused:
            read_gbw(path)
        self.assertTrue(str(refused.exception).startswith(f"{path}: "), refused.exception)
        for each in words:
            self.assertIn(each, str(refused.exception)[len(str(path)):])


class ReadTest(GbwCase):
    def test_one_set_against_pyscf(self):
        for name in ("water_ccpvtz", "benzene_def2svp"):
            with self.subTest(name):
                theirs = orbitals.read_molden(DATA / f"{name}.molden")
                reference = np.load(DATA / f"{name}.reference.npz")
                wave = self.read(of_molden(name))
                self.assertEqual((wave.title, wave.homo()), ("one", theirs.homo()))
                self.assertEqual(wave.elements.tolist(), theirs.elements.tolist())
                self.assertEqual(wave.positions.tolist(), theirs.positions.tolist())
                self.assertEqual([(o.spin, o.occupation, o.energy) for o in wave.orbitals],
                                 [("Alpha", o.occupation, o.energy) for o in theirs.orbitals])
                for mine, other in zip(wave.shells, theirs.shells, strict=True):
                    self.assertEqual((mine.center, mine.l), (other.center, other.l))
                    self.assertEqual(mine.exponents.tolist(), other.exponents.tolist())
                    np.testing.assert_allclose(mine.coefficients, other.coefficients, rtol=1e-12)
                for k, values in zip(reference["orbitals"], reference["values"].T):
                    np.testing.assert_allclose(orbitals.evaluate(wave, int(k), reference["points"]), values,
                                               atol=1e-8 * np.abs(values).max())

    def test_two_sets_against_pyscf(self):
        water, reference = orbitals.read_molden(DATA / "water_ccpvtz.molden"), np.load(DATA / "water_ccpvtz.reference.npz")
        n = len(water.orbitals)
        alpha = [orbitals.Orbital("", o.energy, float(k < 5), "", o.coefficients) for k, o in enumerate(water.orbitals)]
        # The beta ones the other way round and of the other sign, with energies of their own.
        beta = [orbitals.Orbital("", o.energy + 0.25, float(k < 3), "", -o.coefficients)
                for k, o in enumerate(water.orbitals)][::-1]
        wave = self.read(gbw(water.elements.tolist(), water.positions, water.shells,
                             [orca_set(water, alpha), orca_set(water, beta)]))
        self.assertEqual([(o.spin, o.occupation, o.energy) for o in wave.orbitals],
                         [(spin, o.occupation, o.energy) for spin, own in (("Alpha", alpha), ("Beta", beta)) for o in own])
        for k, values in zip(reference["orbitals"], reference["values"].T):
            for place, sign in ((int(k), 1), (2 * n - 1 - int(k), -1)):
                np.testing.assert_allclose(sign * orbitals.evaluate(wave, place, reference["points"]), values,
                                           atol=1e-8 * np.abs(values).max())
        shown = json.loads(json.dumps(orbitals.for_view(wave)))
        self.assertEqual([o["label"] for o in shown["orbitals"]],
                         [f"{spin}-{label}" for spin in ("alpha", "beta") for label in AROUND])

    def test_order_and_sign_of_the_functions_of_each_shell(self):
        points = np.random.default_rng(3).normal(0, 1.0, (50, 3))
        r = points - CENTRE
        for l, names in FUNCTIONS.items():
            names = names.split()
            # Orbital k is ORCA's function k.
            wave = self.read(gbw([8], [CENTRE], [orbitals.Shell(0, l, np.array([0.7]), np.array([1.0]), True)],
                                 [(np.eye(len(names)), [2.0] + [0.0] * (len(names) - 1), np.arange(len(names)))]))
            self.assertEqual(len(wave.orbitals), 2 * l + 1)
            for k, name in enumerate(names):
                with self.subTest(l=l, function=name):
                    mine = orbitals.evaluate(wave, k, points) * np.exp(0.7 * (r * r).sum(1))
                    theirs = polynomial(name, r)
                    np.testing.assert_allclose(mine / np.linalg.norm(mine), theirs / np.linalg.norm(theirs), atol=1e-9)

    def test_a_shell_of_37_primitives_and_an_atom_without_shells(self):
        shell = orbitals.Shell(1, 0, np.geomspace(0.1, 1e6, 37), np.linspace(0.1, 1, 37), True)
        wave = self.read(gbw([1, 86], [[0, 0, 0], [0, 0, 2]], [shell], [([[1.0]], [1.0], [-0.5])]))
        self.assertEqual([(s.center, len(s.exponents)) for s in wave.shells], [(1, 37)])
        self.assertEqual(orbitals.for_view(wave)["atoms"]["names"], ["H1", "Rn2"])


class RefusedTest(GbwCase):
    @classmethod
    def setUpClass(cls):
        cls.water = of_molden("water_ccpvtz")  # three atoms, 58 functions

    def test_no_gbw_of_orca_6(self):
        for data in (b"", b"text\n", b"not a gbw\n" * 40, self.water[:8], self.water[:15],
                     struct.pack("<4q", 0, 40, 5000, 9000) + self.water[32:],
                     struct.pack("<2q", -1, 149838) + self.water[16:], struct.pack("<q", 1) + self.water[8:]):
            with self.subTest(data=data[:16]):
                self.assertRefused(data, "not a .gbw of ORCA 6", "Molden", "orca_2mkl")

    def test_no_basis(self):
        self.assertRefused(changed(self.water, "basis", 0, "2i", -1, -1), "no basis", "QM/MM", "open the .gbw of its QM part")

    def test_no_basis_nor_orbitals(self):
        path = self.file(self.moved(self.water, basis=0, orbitals=0))
        with self.assertRaises(orbitals.OrbitalFileError) as refused:
            read_gbw(path)
        self.assertEqual(str(refused.exception),
                         f"{path}: no basis, as in the _MM.gbw of a QM/MM run: open the .gbw of its QM part")
        # Any other part inside the header, or one of the two elsewhere in it, is damage.
        for name, places in (("title", {"title": 0}), ("title", {"title": 8}), ("atoms", {"atoms": 0}),
                             ("basis", {"orbitals": 8}), ("basis", {"basis": 8})):
            with self.subTest(places=places):
                self.assertRefused(self.moved(self.water, **({"basis": 0, "orbitals": 0} | places)),
                                   f": the {name}: it begins at byte", "inside the header", "cut or damaged")

    def test_shells_past_f(self):
        for l, letter in ((4, "g"), (5, "h"), (6, "i"), (7, "k")):
            with self.subTest(l=l):
                self.assertRefused(changed(self.water, "basis", FIRST_SHELL, "i", l), f"a shell of type {letter} (l = {l})",
                                   "past f")

    def test_atoms_past_radon(self):
        for number in (87, 92, 300):
            with self.subTest(number=number):
                self.assertRefused(changed(self.water, "atoms", 4 + 56 + 48, "i", number), f"atomic number {number}",
                                   "radon")

    def test_cut_anywhere(self):
        places = struct.unpack("<4q", self.water[24:56])
        ends = {16, 24, 55, len(self.water) - 1, *range(64, len(self.water), 499),
                *(place + more for place in places for more in (0, 3, 4, 11, 12, 16))}
        for end in sorted(ends):
            with self.subTest(end=end):
                self.assertRefused(self.water[:end], "cut or damaged")

    def test_parts_that_do_not_agree(self):
        n = 58
        second = FIRST_SHELL + SHELL
        for part, at, form, value, words in (
                ("basis", 0, "i", 5, "begins with 5"),
                ("basis", 4, "i", 4, "3 atoms, and the basis is of 4"), ("atoms", 0, "i", 2, "2 atoms, and the basis is of 3"),
                ("basis", 4, "i", -2, "3 atoms, and the basis is of -2"),
                ("atoms", 0, "i", 0, "0 atoms"), ("atoms", 0, "i", -3, "-3 atoms"),
                ("atoms", 4 + 48, "i", 0, "atomic number 0"), ("atoms", 4 + 48, "i", -8, "atomic number -8"),
                ("basis", 8, "i", 1, "atom 1 where atom 0"), ("basis", 12, "i", -1, "-1 shells"),
                ("basis", 12, "i", 2 ** 31 - 1, "not all of it"), ("basis", 12, "i", 1, "the basis: "),
                ("basis", FIRST_SHELL, "i", -1, "l = -1"), ("basis", FIRST_SHELL, "i", 11, "l = 11"),
                ("basis", FIRST_SHELL, "i", 1, "first function is 1, where 3"),
                ("basis", second + 4, "i", 7, "first function is 7, where 1"),
                ("basis", FIRST_SHELL + 8, "i", 0, "0 primitives"), ("basis", FIRST_SHELL + 8, "i", -2, "-2 primitives"),
                ("basis", FIRST_SHELL + 8, "i", 38, "38 primitives"),
                ("orbitals", 0, "i", 0, "0 sets"), ("orbitals", 0, "i", 3, "3 sets"),
                ("orbitals", 0, "i", 2, "not all of it"),
                ("orbitals", 4, "i", 57, "of 57 functions, but the shells hold 58"), ("orbitals", 4, "i", -1, "-1"),
                ("orbitals", 4, "i", 2 ** 31 - 1, "functions")):
            with self.subTest(part=part, at=at, value=value):
                self.assertRefused(changed(self.water, part, at, form, value), words, "cut or damaged")
        for k in range(4, 7):  # the places of the atoms, the basis and the orbitals
            for place in (-1, 0, len(self.water), 2 ** 62):
                with self.subTest(k=k, place=place):
                    self.assertRefused(self.water[:8 * k] + struct.pack("<q", place) + self.water[8 * k + 8:],
                                       "cut or damaged")
        self.assertEqual(len(self.read(self.water).orbitals), n)

    def test_places_inside_the_header_or_past_the_end(self):
        size = len(self.water)
        for name in ("title", "atoms", "basis", "orbitals"):
            for place, where in ((-1, "outside the file"), (0, "inside the header"), (16, "inside the header"),
                                 (55, "inside the header"), (size + 1, "outside the file"), (2 ** 62, "outside the file")):
                with self.subTest(name=name, place=place):
                    self.assertRefused(self.moved(self.water, **{name: place}),
                                       f": the {name}: it begins at byte {place}, {where}", "cut or damaged")
        # Before anything else is read: the file has no basis either.
        self.assertRefused(self.moved(changed(self.water, "basis", 0, "i", -1), title=8), "the title: ")

    def test_an_active_region(self):
        atoms = struct.unpack("<q", self.water[32:40])[0]
        own = self.water[atoms + 4:atoms + 4 + 3 * 56]
        more = self.moved(self.water + struct.pack("<i", 5) + own + own[:2 * 56], atoms=len(self.water))
        for data, count, of in ((more, 5, 3), (changed(self.water, "atoms", 0, "i", 4), 4, 3),
                                (changed(self.water, "basis", 4, "i", 2), 3, 2)):
            with self.subTest(count=count, of=of):
                self.assertRefused(data, f"{count} atoms, and its basis is of {of}: ", "QM/MM run with an active region",
                                   "does not say which atoms the orbitals are of")
                with self.assertRaises(orbitals.OrbitalFileError) as refused:
                    self.read(data)
                self.assertNotIn("damaged", str(refused.exception))

    def moved(self, data: bytes, **places: int) -> bytes:
        """The file with other places of its parts."""
        now = dict(zip(("title", "atoms", "basis", "orbitals"), struct.unpack("<4q", data[24:56])))
        return data[:24] + struct.pack("<4q", *(now | places).values()) + data[56:]

    def test_parts_that_overlap(self):
        title, atoms, basis, found = struct.unpack("<4q", self.water[24:56])
        size, past = len(self.water), "past where the next part begins"
        # The eight bytes before a part gone, and the places from it on eight less.
        for name, at, places in (("the atoms", basis, {"basis": basis - 8, "orbitals": found - 8}),
                                 ("the basis", found, {"orbitals": found - 8})):
            with self.subTest(name):
                self.assertRefused(self.moved(self.water[:at - 8] + self.water[at:], **places), f"{name}: ", past,
                                   "cut or damaged")
        # The atoms last in the file: read as well, but not from within the orbitals.
        own = self.water[atoms:basis]
        self.assertEqual(self.read(self.moved(self.water + own, atoms=size)).elements.tolist(), [8, 1, 1])
        self.assertRefused(self.moved(self.water[:-8] + own, atoms=size - 8), "the orbitals: ", past)
        # The title's place counts too, and two parts at one place have no room.
        for name, place in (("the atoms", atoms + 60), ("the basis", basis + 700), ("the orbitals", size - 8),
                            ("the atoms", atoms)):
            with self.subTest(name, title=place):
                self.assertRefused(self.moved(self.water, title=place), f"{name}: ", past)

    def test_cut_while_it_is_read(self):
        size = len(self.water)
        whole = mock.Mock(st_size=size)  # what the check of its size sees
        atoms, basis, found = struct.unpack("<3q", self.water[32:56])
        for end in (20, 55, atoms + 2, atoms + 100, basis + 4, basis + 700, found + 8, found + 5000, size - 58 * 8,
                    size - 8, size - 1):
            with self.subTest(end=end), mock.patch("vitrall.readers.gbw.os.fstat", return_value=whole):
                self.assertRefused(self.water[:end], "not all of it could be read", "cut or damaged")

    def test_no_shells(self):
        empty = struct.pack("<2i", 6, 1) + struct.pack("<2i", 0, 0)
        good = gbw([8], [CENTRE], [], [(np.zeros((0, 0)), [], [])])
        self.assertIn(empty, good)
        self.assertRefused(good, "no shells")

    def test_what_is_no_finite_number(self):
        n = 58
        for name, part, at in (("coordinate", "atoms", 4 + 8), ("exponent", "basis", FIRST_SHELL + 16),
                               ("coefficient", "basis", FIRST_SHELL + 16 + 37 * 8), ("orbital", "orbitals", 12 + 8 * 70),
                               ("occupation", "orbitals", 12 + 8 * n * n), ("energy", "orbitals", 12 + 8 * n * (n + 1))):
            for value in (float("nan"), float("inf"), float("-inf")):
                with self.subTest(name=name, value=value):
                    self.assertRefused(changed(self.water, part, at, "d", value), "finite numbers", "cut or damaged")

    def test_exponents_and_coefficients_of_no_basis(self):
        for value in (0.0, -1.5):
            with self.subTest(exponent=value):
                self.assertRefused(changed(self.water, "basis", FIRST_SHELL + 16, "d", value), "above 0")
        for name, at, form, values in (("no coefficients", 16 + 37 * 8, "37d", [0.0] * 37),
                                       ("too large an exponent", 16, "d", [1e300]),
                                       ("too small an exponent", 16, "d", [5e-324])):
            with self.subTest(name):
                self.assertRefused(changed(self.water, "basis", FIRST_SHELL + at, form, *values), "normalised")


class OpenedTest(GbwCase):
    """A .gbw wherever a Molden file is taken; test_drops.py drops one."""

    def library(self, *words: str) -> Library:
        return typed.library_from(cli._view_parser().parse_args(list(words)))

    def test_suffixes(self):
        for name in ("w.gbw", "W.GBW", "w.Gbw"):
            with self.subTest(name):
                self.assertEqual(entries.infer_kind([f"/a/{name}"]), "orbital")
                self.assertEqual(entries.group(["a.pdb", name]), [["a.pdb"], [name]])
                self.assertEqual(entries.group(["t.parm7", name, "t.rst7"]), [[name], ["t.parm7", "t.rst7"]])

    def test_files_and_options(self):
        data = of_molden("water_ccpvtz")
        files = [str(self.file(data, name)) for name in ("w.gbw", "W2.GBW")]
        library = self.library(*files, "--orbital", f"named={files[1]}")
        self.assertEqual(library.names(), [{"name": name, "kind": "orbital"} for name in ("w", "W2", "named")])
        shown = [json.loads(library.get(name)[1]) for name in ("w", "W2", "named")]
        self.assertEqual([o["label"] for o in shown[0]["orbitals"]], AROUND)
        self.assertEqual(shown[0]["orbitals"], shown[1]["orbitals"])
        self.assertEqual(shown[1], shown[2])

    def test_messages(self):
        path = self.file(b"nothing\n")
        with self.assertRaises(SystemExit) as refused:
            self.library(str(path))
        self.assertTrue(refused.exception.code.startswith(f"vitrall: {path}: {path}: not a .gbw of ORCA 6"))
        with self.assertRaises(entries.EntryError) as several:
            entries.add_entry(Library(), "orbital", "bad", ["a.gbw", "b.gbw"])
        self.assertEqual(str(several.exception), "give MOLDEN, FCHK or GBW")
        with self.assertRaises(entries.EntryError) as unknown:
            entries.group(["notes.txt"])
        self.assertIn(".molden, .fchk, .fch, .gbw, or a topology", str(unknown.exception))


if __name__ == "__main__":
    unittest.main()
