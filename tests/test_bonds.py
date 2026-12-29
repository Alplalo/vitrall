"""Bonds by distance between residues: stricter than within one, backbone links kept."""
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import between_held_plainly
from vitrall import bonds
from vitrall.elements import COVALENT_RADII
from vitrall.model import ION, LIGAND, NUCLEIC, PROTEIN, WATER
from vitrall.readers import pdb

ENTRIES = Path(__file__).parent / "data" / "pdb"
# Bonds between residues, the same before this rule and after it.
BETWEEN = {"1L2Y": 19, "3PTB": 228, "6LU7": 311, "1BNA": 22, "2VB1": 132}


class Atoms:
    """A synthetic structure built residue by residue."""

    def __init__(self):
        self.names, self.elements, self.residue_index, self.positions = [], [], [], []
        self.residue_names, self.residue_categories = [], []

    def residue(self, name: str, category: int) -> int:
        self.residue_names.append(name)
        self.residue_categories.append(category)
        return len(self.residue_names) - 1

    def atom(self, name: str, element: int, residue: int, xyz) -> int:
        self.names.append(name)
        self.elements.append(element)
        self.residue_index.append(residue)
        self.positions.append(xyz)
        return len(self.names) - 1

    def bonds(self, names: bool = True) -> set[tuple[int, int]]:
        residue_index = np.array(self.residue_index)
        categories = np.array(self.residue_categories)[residue_index]
        found = bonds.perceive(np.array(self.positions, dtype=np.float64), np.array(self.elements), residue_index,
                               categories, names=np.array(self.names) if names else None,
                               residue_names=np.array(self.residue_names) if names else None)
        return {(int(a), int(b)) for a, b in found.tolist()}


def pair(a: int, b: int) -> tuple[int, int]:
    return (min(a, b), max(a, b))


class ClosePairsTest(unittest.TestCase):
    def assertAllPairs(self, positions: np.ndarray, reach: float) -> int:
        """close_pairs gives what comparing all the atoms with all gives, to the last bit; how many pairs."""
        d = np.linalg.norm(positions[:, None, :] - positions[None, :, :], axis=-1)
        i, j = np.nonzero(np.triu(d < reach, k=1))
        pairs, distances = bonds.close_pairs(positions, reach)
        self.assertEqual((pairs.dtype, pairs.shape), (np.int32, (len(i), 2)))
        np.testing.assert_array_equal(pairs, np.stack([i, j], axis=1))
        np.testing.assert_array_equal(distances, d[i, j])
        return len(i)

    def test_random_atoms(self):
        rng = np.random.default_rng(3)
        for size, reach in ((6, 1.7), (15, 1.7), (15, 4.9), (2, 5.0)):  # the last, all in one cell
            self.assertGreater(self.assertAllPairs((rng.random((400, 3)) - 0.5) * size, reach), 50)

    def test_atoms_on_the_borders_of_the_cells(self):
        for reach in (1.7, 0.1, 1 / 3, 3.036):
            lattice = np.stack(np.meshgrid(*[np.arange(4)] * 3), axis=-1).reshape(-1, 3) * reach
            # As far as reach, and by the least there is nearer and farther.
            for positions in (lattice, lattice / 2, np.concatenate([lattice, np.nextafter(lattice, np.inf)]),
                              np.concatenate([lattice, np.nextafter(lattice, -np.inf)])):
                self.assertAllPairs(positions, reach)

    def test_atoms_far_from_the_others(self):
        near = np.random.default_rng(5).random((60, 3)) * 5
        for far in (1e3, 1e9, 1e30):
            self.assertAllPairs(np.concatenate([near, near + [far, 0, 0], near - [0, far, far]]), 1.5)

    def test_few_atoms(self):
        for positions in (np.zeros((0, 3)), np.zeros((1, 3)), np.zeros((2, 3)), np.array([[0.0, 0, 0], [np.nan, 0, 0]])):
            self.assertAllPairs(positions, 1.5)

    def test_a_whole_system(self):
        positions = np.random.default_rng(9).random((100_000, 3)) * 100  # 10 TB in a matrix of all with all
        pairs, distances = bonds.close_pairs(positions, 1.9)
        self.assertGreater(len(pairs), 100_000)
        self.assertLess(distances.max(), 1.9)


class BetweenResiduesTest(unittest.TestCase):
    def setUp(self):
        s = self.s = Atoms()
        # A ligand touching the protein: O-O at 1.5 Å, C-O at 1.75 Å (FAD's O3 to ASP's OD1, O2 to VAL's CB).
        fad, asp, val = s.residue("FAD", LIGAND), s.residue("ASP", PROTEIN), s.residue("VAL", PROTEIN)
        self.o3 = s.atom("O3", 8, fad, (0.0, 0.0, 0.0))
        self.od1 = s.atom("OD1", 8, asp, (1.5, 0.0, 0.0))
        self.o2 = s.atom("O2", 8, fad, (0.0, 6.0, 0.0))
        self.cb = s.atom("CB", 6, val, (1.75, 6.0, 0.0))
        # A covalent ligand: C-S at 1.81 Å (6LU7's C20 to CYS 145's SG).
        lig, cys = s.residue("LIG", LIGAND), s.residue("CYS", PROTEIN)
        self.c20 = s.atom("C20", 6, lig, (20.0, 0.0, 0.0))
        self.sg = s.atom("SG", 16, cys, (21.81, 0.0, 0.0))
        # A hydrogen 1.0 Å from another residue's oxygen.
        nad, ser = s.residue("NAD", LIGAND), s.residue("SER", PROTEIN)
        self.h = s.atom("H1", 1, nad, (40.0, 0.0, 0.0))
        self.og = s.atom("OG", 8, ser, (41.0, 0.0, 0.0))
        # ACE then ARG: C-N at 1.33 Å, CH3 1.83 Å from N (and 1.5 Å from C).
        ace, arg = s.residue("ACE", PROTEIN), s.residue("ARG", PROTEIN)
        self.n = s.atom("N", 7, arg, (60.0, 0.0, 0.0))
        self.c = s.atom("C", 6, ace, (61.33, 0.0, 0.0))
        self.ch3 = s.atom("CH3", 6, ace, (61.0781, 1.4787, 0.0))
        # A heme's iron: bonded to its own nitrogen at 2.0 Å, not to a histidine's NE2 at 2.1 Å.
        hem, his = s.residue("HEM", LIGAND), s.residue("HIS", PROTEIN)
        self.fe = s.atom("FE", 26, hem, (80.0, 0.0, 0.0))
        self.na = s.atom("NA", 7, hem, (82.0, 0.0, 0.0))
        self.ne2 = s.atom("NE2", 7, his, (80.0, 2.1, 0.0))
        # A stretched peptide bond, C-N at 1.7 Å, between consecutive residues, and the same between residues apart.
        ala, gly = s.residue("ALA", PROTEIN), s.residue("GLY", PROTEIN)
        self.stretched = pair(s.atom("C", 6, ala, (100.0, 0.0, 0.0)), s.atom("N", 7, gly, (101.7, 0.0, 0.0)))
        ala, _, gly = s.residue("ALA", PROTEIN), s.residue("SER", PROTEIN), s.residue("GLY", PROTEIN)
        self.apart = pair(s.atom("C", 6, ala, (100.0, 10.0, 0.0)), s.atom("N", 7, gly, (101.7, 10.0, 0.0)))
        # Backwards: residue k's N to residue k+1's C is no backbone link.
        first, second = s.residue("ALA", PROTEIN), s.residue("GLY", PROTEIN)
        self.backwards = pair(s.atom("N", 7, first, (100.0, 20.0, 0.0)), s.atom("C", 6, second, (101.7, 20.0, 0.0)))
        # O3'-P (and the older O3*) at 1.9 Å between consecutive nucleotides, beyond r_i + r_j + 0.1 = 1.83 Å.
        self.nucleic = []
        for k, o3 in enumerate(("O3'", "O3*")):
            da, dc = s.residue("DA", NUCLEIC), s.residue("DC", NUCLEIC)
            self.nucleic.append(pair(s.atom(o3, 8, da, (120.0, 10.0 * k, 0.0)),
                                     s.atom("P", 15, dc, (121.9, 10.0 * k, 0.0))))

    def test_with_names(self):
        found = self.s.bonds()
        self.assertNotIn(pair(self.o3, self.od1), found)
        self.assertNotIn(pair(self.o2, self.cb), found)
        self.assertIn(pair(self.c20, self.sg), found)
        self.assertNotIn(pair(self.h, self.og), found)
        self.assertIn(pair(self.c, self.n), found)
        self.assertIn(pair(self.c, self.ch3), found)
        self.assertNotIn(pair(self.ch3, self.n), found)
        self.assertIn(pair(self.fe, self.na), found)
        self.assertNotIn(pair(self.fe, self.ne2), found)
        self.assertIn(self.stretched, found)
        self.assertNotIn(self.apart, found)
        self.assertNotIn(self.backwards, found)
        for link in self.nucleic:
            self.assertIn(link, found)
        self.assertEqual(found, {pair(self.c20, self.sg), pair(self.c, self.n), pair(self.c, self.ch3),
                                 pair(self.fe, self.na), self.stretched, *self.nucleic})

    def test_without_names_consecutive_heavy_atoms_keep_the_old_tolerance(self):
        found = self.s.bonds(names=False)
        self.assertIn(pair(self.o3, self.od1), found)  # FAD then ASP: consecutive residues
        self.assertNotIn(pair(self.o2, self.cb), found)  # FAD and VAL: not consecutive
        self.assertIn(pair(self.ch3, self.n), found)
        self.assertIn(self.backwards, found)
        self.assertNotIn(self.apart, found)
        self.assertNotIn(pair(self.h, self.og), found)  # never a hydrogen
        self.assertNotIn(pair(self.fe, self.ne2), found)  # never a metal
        self.assertIn(pair(self.fe, self.na), found)
        self.assertIn(pair(self.c20, self.sg), found)

    def test_against_all_pairs_without_names(self):
        rng = np.random.default_rng(7)
        n = 1500
        positions = (rng.random((n, 3)) * 25.0).astype(np.float32)
        z = rng.choice([1, 6, 7, 8, 16, 26], n)
        residues = np.sort(rng.integers(0, 300, n))
        categories = rng.choice([PROTEIN, LIGAND, WATER, ION], 300)[residues]
        found = bonds.perceive(positions, z, residues, categories)
        d = np.linalg.norm(positions[:, None, :].astype(np.float64) - positions[None, :, :], axis=2)
        r = COVALENT_RADII[z]
        same = residues[:, None] == residues[None, :]
        consecutive = np.abs(residues[:, None] - residues[None, :]) == 1
        heavy = (z != 1) & (z != 26) & (categories != WATER)
        tolerance = np.where(same | consecutive, 0.4, 0.1)
        ok = (d > 0.4) & (d < r[:, None] + r[None, :] + tolerance)
        ok &= (categories[:, None] != ION) & (categories[None, :] != ION)
        ok &= same | (heavy[:, None] & heavy[None, :])
        ok &= (z[:, None] != 26) | (z[None, :] != 26)
        ok &= ~between_held_plainly(z, d, ok)
        expected = np.argwhere(np.triu(ok, 1))
        self.assertGreater(len(expected), 100)
        self.assertGreater(int(np.sum(~same[expected[:, 0], expected[:, 1]])), 10)
        np.testing.assert_array_equal(found, expected)

    def test_an_atom_without_position_has_no_bonds_and_is_paired_with_none(self):
        rng = np.random.default_rng(11)
        n, lost = 2000, 700
        whole = rng.random((n, 3)) * 25.0
        z = rng.choice([1, 6, 7, 8], n)
        residues = np.sort(rng.integers(0, 300, n))
        categories = np.full(n, LIGAND)
        others = bonds.perceive(whole, z, residues, categories)
        others = others[(others != lost).all(axis=1)]
        self.assertGreater(len(others), 100)
        expand = bonds._expand

        def paired(*atoms) -> tuple[np.ndarray, int]:
            """The bonds, and how many pairs of atoms were compared to find them."""
            made = []

            def counted(starts, ends):
                owner, members = expand(starts, ends)
                made.append(members.size)
                return owner, members

            with mock.patch.object(bonds, "_expand", counted):
                return bonds.perceive(*atoms), sum(made)

        _, without = paired(*(np.delete(values, lost, axis=0) for values in (whole, z, residues, categories)))
        for at, value in ((slice(None), np.nan), (1, np.nan), (2, np.inf), (0, -np.inf)):
            with self.subTest(at=at, value=value):
                positions = whole.copy()
                positions[lost, at] = value
                found, pairs = paired(positions, z, residues, categories)
                np.testing.assert_array_equal(found, others)
                self.assertEqual(pairs, without)

    def test_metals(self):
        for z in (3, 11, 12, 13, 20, 25, 26, 29, 30, 48, 80, 31, 50, 82):
            self.assertTrue(bonds.METALS[z], z)
        for z in (0, 1, 5, 6, 7, 8, 9, 14, 15, 16, 17, 32, 33, 34, 35, 51, 53):
            self.assertFalse(bonds.METALS[z], z)


def coordinated(atoms, declared=(), had=()) -> list[list[int]]:
    """coordination() of (element, residue, x, y, z) atoms."""
    return bonds.coordination(np.array([a[2:] for a in atoms], dtype=np.float32), np.array([a[0] for a in atoms]),
                              np.array([a[1] for a in atoms]), np.array(had, dtype=np.int32).reshape(-1, 2),
                              declared).tolist()


class CoordinationTest(unittest.TestCase):
    def test_two_metals_of_one_residue_are_not_bonded(self):
        positions = np.array([[0, 0, 0], [2.7, 0, 0], [1.35, 1.74, 0]])
        found = bonds.perceive(positions, np.array([26, 26, 16]), np.zeros(3, int), np.full(3, LIGAND))
        self.assertEqual(found.tolist(), [[0, 2], [1, 2]])

    def test_residues_of_many_metals_against_all_pairs(self):
        rng = np.random.default_rng(11)
        n = 240
        positions, z = rng.random((n, 3)) * 12.0, rng.choice([8, 11, 16, 26, 29], n)
        residues = np.arange(n) // 60
        d = np.linalg.norm(positions[:, None, :] - positions[None, :, :], axis=2)
        near = np.triu((d > 0.4) & (d < COVALENT_RADII[z][:, None] + COVALENT_RADII[z][None, :] + 0.4), 1)
        near &= residues[:, None] == residues[None, :]
        metals = bonds.METALS[z][:, None] & bonds.METALS[z][None, :]
        self.assertGreater(int(np.sum(near & metals)), 20)
        found = bonds.perceive(positions, z, residues * 2, np.full(n, LIGAND))  # * 2: none consecutive
        same = found[residues[found[:, 0]] == residues[found[:, 1]]]
        np.testing.assert_array_equal(same, np.argwhere(near & ~metals & ~between_held_plainly(z, d, near)))
        self.assertFalse(np.any(metals[found[:, 0], found[:, 1]]))

    def test_the_tables(self):
        every = range(bonds.METALS.size)
        self.assertEqual([z for z in every if bonds.TRANSITION[z]], [*range(21, 31), *range(39, 49), *range(57, 81)])
        self.assertEqual([z for z in every if bonds.DONORS[z]], [7, 8, 9, 16, 17, 34, 35, 53])
        self.assertFalse(np.any(bonds.TRANSITION & ~bonds.METALS))
        self.assertFalse(np.any(bonds.DONORS & bonds.METALS))

    def test_a_declared_pair_has_exactly_one_metal(self):
        atoms = [(12, 0, 0, 0, 0), (8, 1, 3, 0, 0), (11, 2, 0, 3, 0), (6, 3, 3, 1.5, 0)]
        self.assertEqual(coordinated(atoms, [(1, 0)]), [[0, 1]])  # the lower index first
        self.assertEqual(coordinated(atoms, [(0, 3)]), [[0, 3]])  # a carbon, when the file says so
        self.assertEqual(coordinated(atoms, [(0, 2)]), [])  # two metals
        self.assertEqual(coordinated(atoms, [(1, 3)]), [])  # none
        self.assertEqual(coordinated(atoms, [(0, 0)]), [])
        self.assertEqual(coordinated(atoms, [(2, 1), (1, 0), (0, 1)]), [[0, 1]])  # Na-O is 4.24 Å; the other once
        self.assertEqual(coordinated(atoms), [])

    def test_a_declared_pair_is_4_angstroms_long_at_most(self):
        self.assertEqual(coordinated([(20, 0, 0, 0, 0), (8, 1, 4.0, 0, 0)], [(0, 1)]), [[0, 1]])
        self.assertEqual(coordinated([(20, 0, 0, 0, 0), (8, 1, 4.01, 0, 0)], [(0, 1)]), [])

    def test_a_metal_with_a_declared_bond_does_not_look_around(self):
        atoms = [(30, 0, 0, 0, 0), (16, 1, 2.3, 0, 0), (7, 2, 0, 2.0, 0), (30, 3, 0, 20, 0), (7, 4, 0, 22, 0)]
        self.assertEqual(coordinated(atoms), [[0, 1], [0, 2], [3, 4]])
        self.assertEqual(coordinated(atoms, [(0, 1)]), [[0, 1], [3, 4]])  # the other zinc still does
        # What is declared but is no bond (too far, of two metals) says nothing of the metal.
        self.assertEqual(coordinated(atoms, [(0, 4), (0, 3)]), [[0, 1], [0, 2], [3, 4]])

    def test_a_pair_declared_inside_the_residue_counts_and_is_not_repeated(self):
        atoms = [(26, 0, 0, 0, 0), (16, 0, 2.2, 0, 0), (8, 1, 0, 2.0, 0)]
        self.assertEqual(coordinated(atoms, [], [(0, 1)]), [[0, 2]])
        self.assertEqual(coordinated(atoms, [(1, 0)], [(0, 1)]), [])
        self.assertEqual(coordinated(atoms, [(1, 0)]), [[0, 1]])

    def test_each_limit_by_distance(self):
        for metal in (26, 30, 79):
            for donor in np.flatnonzero(bonds.DONORS).tolist():
                limit = 1.15 * (COVALENT_RADII[metal] + COVALENT_RADII[donor])
                for d, found in ((limit - 0.001, [[0, 1]]), (limit + 0.001, [])):
                    with self.subTest(metal=metal, donor=donor, d=d):
                        self.assertEqual(coordinated([(metal, 0, 0, 0, 0), (donor, 1, 0, d, 0)]), found)

    def test_only_transition_metals_and_donors_of_other_residues_by_distance(self):
        for metal in (11, 12, 13, 19, 20, 50, 82):
            self.assertEqual(coordinated([(metal, 0, 0, 0, 0), (8, 1, 1.9, 0, 0)]), [], metal)
        for other in (1, 15, 30):
            self.assertEqual(coordinated([(26, 0, 0, 0, 0), (other, 1, 1.6, 0, 0)]), [], other)
        self.assertEqual(coordinated([(26, 0, 0, 0, 0), (8, 0, 1.9, 0, 0)]), [])  # its own residue is perceive's

    def test_many_metals(self):
        rng = np.random.default_rng(3)
        n, golds = 100_000, 5_000
        positions = rng.random((n, 3)) * 100.0
        z = rng.choice([1, 6, 7, 8, 16], n)
        z[rng.choice(n, golds, replace=False)] = 79
        residues = np.arange(n) // 4
        started = time.perf_counter()
        found = bonds.coordination(positions, z, residues, np.zeros((0, 2), np.int32), ())
        self.assertLess(time.perf_counter() - started, 5.0)  # a few tenths of a second; minutes with every pair at once
        self.assertEqual(found.dtype, np.int32)
        self.assertTrue(np.all(found[:, 0] < found[:, 1]))
        np.testing.assert_array_equal(found, np.unique(found, axis=0))
        for gold in np.flatnonzero(z == 79)[::100]:
            d = np.linalg.norm(positions - positions[gold], axis=1)
            near = np.isin(z, (6, 7, 8, 16)) & (d < 1.15 * (COVALENT_RADII[79] + COVALENT_RADII[z]))
            mine = found[(found == gold).any(axis=1)]
            self.assertEqual(sorted(mine.sum(axis=1) - gold), np.flatnonzero(near & (residues != residues[gold])).tolist())


class CarbonTest(unittest.TestCase):
    """The carbon that ends its molecule, which a transition metal takes whatever its file declares."""

    # An iron, a water 2.1 Å from it, and a carbon monoxide 1.8 Å from it.
    HEME = [(26, 0, 0, 0, 0), (8, 1, 0, 2.1, 0), (6, 2, 1.8, 0, 0), (8, 2, 2.95, 0, 0)]

    def test_carbon_monoxide_whatever_the_file_declares(self):
        self.assertEqual(coordinated(self.HEME, [], [(2, 3)]), [[0, 1], [0, 2]])
        self.assertEqual(coordinated(self.HEME, [(0, 1)], [(2, 3)]), [[0, 1], [0, 2]])
        self.assertEqual(coordinated(self.HEME, [(2, 0)], [(2, 3)]), [[0, 2]])  # once; the water, no longer looked for
        nitric = [(7 if z == 6 else z, *rest) for z, *rest in self.HEME]
        self.assertEqual(coordinated(nitric, [(0, 1)], [(2, 3)]), [[0, 1]])  # a nitrogen, as before

    def test_how_many_atoms_it_is_bonded_to(self):
        self.assertEqual(bonds.CARBON_ENDS, 1)
        around = [(1, 1, 2.2, 1, 0), (1, 1, 2.2, -.5, .9), (1, 1, 2.2, -.5, -.9)]
        for beside, taken in (((), True), ((6,), True), ((7,), True), ((6, 6), False), ((7, 8), False), ((6, 6, 6), False)):
            atoms = [(26, 0, 0, 0, 0), (6, 1, 2.0, 0, 0), *around, *((z, 1, 9, 3 * k, 0) for k, z in enumerate(beside))]
            for had in ([(1, k) for k in range(2, len(atoms))], [(k, 1) for k in range(2, len(atoms))]):
                with self.subTest(beside=beside, had=had):  # its hydrogens do not count, whichever comes first
                    self.assertEqual(coordinated(atoms, [], had), [[0, 1]] if taken else [])

    def test_a_carbon_of_another_residue_and_a_transition_metal(self):
        for metal in (11, 12, 20, 13, 50, 82):
            self.assertEqual(coordinated([(metal, 0, 0, 0, 0), (6, 1, 1.9, 0, 0)]), [], metal)
        self.assertEqual(coordinated([(26, 0, 0, 0, 0), (6, 0, 1.9, 0, 0)]), [])

    def test_its_limit(self):
        for metal in (26, 30, 44, 79):
            limit = 1.15 * (COVALENT_RADII[metal] + COVALENT_RADII[6])
            for d, found in ((limit - 0.001, [[0, 1]]), (limit + 0.001, [])):
                with self.subTest(metal=metal, d=d):
                    self.assertEqual(coordinated([(metal, 0, 0, 0, 0), (6, 1, 0, d, 0)]), found)


def beside(metal: int, middle: int, one: int, other: int, x: float = 2.8) -> list[tuple]:
    """A metal, two atoms 2.45 Å from it and, bonded to both, one between them at x."""
    return [(metal, 0, 0, 0, 0), (one, 1, 2.194, 1.093, 0), (other, 1, 2.194, -1.093, 0), (middle, 1, x, 0, 0)]


class BetweenHeldTest(unittest.TestCase):
    """A metal is not joined to the atom between two that it holds."""

    PAIRS = [(0, 1), (0, 2), (0, 3), (1, 3), (2, 3)]

    def left(self, atoms, pairs=PAIRS) -> list[tuple[int, int]]:
        """The pairs between_held says to leave out."""
        out = bonds.between_held(np.array([a[2:] for a in atoms], dtype=np.float32), np.array([a[0] for a in atoms]), pairs)
        self.assertEqual((out.dtype, out.shape), (np.dtype(bool), (len(pairs),)))
        return [pair for pair, own in zip(pairs, out.tolist()) if own]

    def test_what_is_between(self):
        self.assertEqual(bonds.HELD_BESIDE, 2)
        for atoms in ((20, 6, 8, 8), (57, 7, 8, 8), (12, 15, 8, 8), (30, 6, 16, 16), (26, 6, 7, 8), (11, 16, 8, 8)):
            self.assertEqual(self.left(beside(*atoms)), [(0, 3)], atoms)

    def test_what_stays(self):
        for what, atoms in (("an allyl's carbon", (46, 6, 6, 6)), ("a thiophene's sulfur", (46, 16, 6, 6)),
                            ("a borohydride's boron", (40, 5, 1, 1)), ("a nitrogen between nitrogens", (57, 7, 7, 7)),
                            ("of an amide's carbon, one alone counts", (20, 6, 8, 6)), ("nor its own", (57, 7, 8, 7)),
                            ("nor a metal", (26, 16, 8, 26)), ("nor a hydrogen", (26, 7, 8, 1))):
            self.assertEqual(self.left(beside(*atoms)), [], what)

    def test_only_those_nearer_than_it(self):
        self.assertEqual(self.left(beside(57, 6, 7, 7, 2.2)), [])
        atoms = beside(20, 6, 8, 8)
        atoms[2] = (8, 1, 2.9, -1.2, 0)  # one nearer than the carbon, one farther
        self.assertEqual(self.left(atoms), [])
        self.assertEqual(self.left([(20, 0, 0, 0, 0), (8, 1, 0, 2.5, 0), (8, 1, 0, -2.5, 0), (6, 1, 2.5, 0, 0)]), [])  # as near

    def test_both_held_and_both_bonded_to_it(self):
        atoms = beside(20, 6, 8, 8)
        for k in (0, 1, 3, 4):
            self.assertEqual(self.left(atoms, self.PAIRS[:k] + self.PAIRS[k + 1:]), [], self.PAIRS[k])

    def test_three_that_it_holds(self):
        atoms = [*beside(12, 15, 8, 8), (8, 1, 2.3, 0, 1.0)]
        self.assertEqual(self.left(atoms, [*self.PAIRS, (0, 4), (3, 4)]), [(0, 3)])

    def test_the_pairs_in_any_order_and_repeated(self):
        atoms = beside(20, 6, 8, 8)
        self.assertEqual(self.left(atoms, [(3, 2), (3, 0), (1, 0), (3, 1), (0, 3), (2, 0)]), [(3, 0), (0, 3)])
        self.assertEqual(self.left(atoms, [(0, 1), (1, 0), (0, 3), (1, 3), (3, 1), (2, 3)]), [])  # one oxygen, said twice
        self.assertEqual(self.left(atoms, []), [])

    def test_each_metal_holds_its_own(self):
        # A calcium on the other side holds the carbon and one oxygen: the two do not count for one another.
        atoms = [*beside(20, 6, 8, 8), (20, 2, 5.2, 1.5, 0)]
        self.assertEqual(self.left(atoms, [*self.PAIRS, (1, 4), (3, 4)]), [(0, 3)])
        self.assertEqual(self.left(atoms, [(0, 1), (0, 3), (2, 4), (3, 4), (1, 3), (2, 3)]), [])
        self.assertEqual(self.left(atoms, [*self.PAIRS, (0, 4)]), [(0, 3)])  # two metals: neither left out nor counted

    def test_in_a_residue(self):
        def perceived(atoms) -> list[list[int]]:
            return bonds.perceive(np.array([a[2:] for a in atoms]), np.array([a[0] for a in atoms]),
                                  np.zeros(len(atoms), int), np.full(len(atoms), LIGAND)).tolist()
        self.assertEqual(perceived(beside(20, 6, 8, 8)), [[0, 1], [0, 2], [1, 3], [2, 3]])
        allyl = [(46, 0, 0, 0, 0), (6, 0, 1.75, 1.2, 0), (6, 0, 1.75, -1.2, 0), (6, 0, 2.3, 0, 0.6)]
        self.assertEqual(perceived(allyl), [[0, 1], [0, 2], [0, 3], [1, 3], [2, 3]])

    def test_in_other_residues(self):
        nitrate = [(60, 0, 0, 0, 0), (8, 1, 2.32, 1.09, 0), (8, 1, 2.32, -1.09, 0), (7, 1, 2.95, 0, 0), (8, 1, 4.2, 0, 0)]
        own = [(1, 3), (2, 3), (3, 4)]
        self.assertEqual(coordinated(nitrate, [], own), [[0, 1], [0, 2]])
        self.assertEqual(coordinated(nitrate), [[0, 1], [0, 2], [0, 3]])  # bonded to neither, it is between none
        # One of the oxygens is of the metal's residue, held by a bond that perceive found.
        nitrate[1] = (8, 0, 2.32, 1.09, 0)
        self.assertEqual(coordinated(nitrate, [], [(0, 1), *own]), [[0, 2]])

    def test_held_by_what_is_declared(self):
        # Only a carbon is looked for once a bond is declared, and one that ends its molecule is between none.
        with mock.patch.object(bonds, "CARBON_ENDS", 2):
            self.assertEqual(coordinated(beside(60, 6, 8, 8), [(0, 1), (2, 0)], [(1, 3), (2, 3)]), [[0, 1], [0, 2]])
            self.assertEqual(coordinated(beside(60, 6, 8, 8), [(0, 1)], [(1, 3), (2, 3)]), [[0, 1], [0, 3]])

    def test_a_declared_pair_is_kept(self):
        for metal in (20, 60):
            for middle in (6, 7):
                atoms, own = beside(metal, middle, 8, 8), [(1, 3), (2, 3)]
                with self.subTest(metal=metal, middle=middle):
                    self.assertEqual(coordinated(atoms, [(0, 1), (0, 2), (3, 0)], own), [[0, 1], [0, 2], [0, 3]])
                    # Of its own residue: perceive no longer has it, so that it goes apart.
                    inside = [(z, 0, *xyz) for z, _, *xyz in atoms]
                    self.assertEqual(coordinated(inside, [(0, 3)], [(0, 1), (0, 2), *own]), [[0, 3]])

    def test_a_large_structure(self):
        n, metals = 500_000, 400
        rng = np.random.default_rng(17)
        positions = rng.random((n, 3)) * 4
        z = rng.choice([1, 6, 7, 8], n)
        z[:metals] = 26
        chain = np.stack([np.arange(metals, n - 1), np.arange(metals + 1, n)], axis=1)
        held = np.stack([np.repeat(np.arange(metals), 6), np.arange(metals, metals + 6 * metals)], axis=1)
        pairs = np.concatenate([held, chain])
        started = time.perf_counter()
        out = bonds.between_held(positions, z, pairs)
        self.assertLess(time.perf_counter() - started, 1.0)  # some hundredths of a second
        few = metals * 7  # the atoms the metals hold, all of them among the first
        near = np.zeros((few, few), dtype=bool)
        near[tuple(pairs[(pairs < few).all(axis=1)].T)] = True
        d = np.linalg.norm(positions[:few, None] - positions[None, :few], axis=-1)
        plain = between_held_plainly(z[:few], d, near)
        self.assertGreater(int(out.sum()), 20)
        self.assertEqual(sorted(map(tuple, pairs[out].tolist())), list(map(tuple, np.argwhere(np.triu(plain)).tolist())))


def between(s) -> set[tuple[int, int]]:
    return {(int(a), int(b)) for a, b in s.bonds.tolist() if s.residue_index[a] != s.residue_index[b]}


def before(s) -> set[tuple[int, int]]:
    """The bonds between residues by the former rule: 0.4 < d < r_i + r_j + 0.4 Å, ions and water apart."""
    categories = s.categories()
    eligible = (categories != ION) & (categories != WATER)
    xyz = s.positions.astype(np.float64)
    r = COVALENT_RADII[s.elements]
    residues = s.residue_index
    every = np.arange(s.atom_count)
    found = set()
    for start in range(0, s.atom_count, 256):
        i = every[start:start + 256]
        d2 = np.sum((xyz[i, None, :] - xyz[None, :, :]) ** 2, axis=2)
        limit = r[i, None] + r[None, :] + 0.4
        ok = (d2 > 0.16) & (d2 < limit * limit) & (residues[i, None] != residues[None, :])
        ok &= eligible[i, None] & eligible[None, :] & (i[:, None] < every[None, :])
        found.update((int(i[a]), int(b)) for a, b in np.argwhere(ok))
    return found


def named(s, bond) -> set[str]:
    return {str(s.names[bond[0]]), str(s.names[bond[1]])}


class EntriesTest(unittest.TestCase):
    def test_bonds_between_residues_unchanged(self):
        for entry, count in BETWEEN.items():
            with self.subTest(entry=entry):
                s = pdb.read_pdb(ENTRIES / f"{entry}.pdb")
                found, former = between(s), before(s)
                self.assertEqual((len(former), len(found)), (count, count))
                self.assertEqual(found, former)
                if entry == "1L2Y":
                    self.assertTrue(all(named(s, bond) == {"C", "N"} for bond in found))
                if entry == "1BNA":
                    self.assertTrue(all(named(s, bond) == {"O3'", "P"} for bond in found))
                if entry in ("3PTB", "2VB1"):
                    disulfides = [bond for bond in found if named(s, bond) == {"SG"}]
                    self.assertEqual(len(disulfides), {"3PTB": 6, "2VB1": 4}[entry])
                if entry == "6LU7":
                    self.assertTrue(any(named(s, bond) == {"C20", "SG"} for bond in found))

    def test_4hhb_loses_its_iron_histidine_and_broken_c_ca_bonds(self):
        s = pdb.read_pdb(ENTRIES / "4HHB.pdb")
        found, former = between(s), before(s)
        self.assertLessEqual(found, former)
        lost = sorted(former - found)
        iron = [bond for bond in lost if named(s, bond) == {"FE", "NE2"}]
        self.assertTrue(all(26 in (s.elements[a], s.elements[b]) for a, b in iron))
        broken = [bond for bond in lost if named(s, bond) == {"C", "CA"}]
        self.assertEqual((len(iron), len(broken), len(lost)), (4, 3, 7))
        lengths = sorted(float(np.linalg.norm(s.positions[a] - s.positions[b])) for a, b in broken)
        np.testing.assert_allclose(lengths, [1.64, 1.78, 1.81], atol=0.006)
        for a, b in broken:
            self.assertEqual(abs(int(s.residue_index[a]) - int(s.residue_index[b])), 1)
            c, ca = (a, b) if s.names[a] == "C" else (b, a)
            n = int(np.flatnonzero((s.residue_index == s.residue_index[ca]) & (s.names == "N"))[0])
            self.assertIn(pair(c, n), found)  # the peptide bond of the same residues stays
        peptide = [bond for bond in former if named(s, bond) == {"C", "N"}]
        self.assertGreater(len(peptide), 500)
        self.assertLessEqual(set(peptide), found)


if __name__ == "__main__":
    unittest.main()
