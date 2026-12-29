"""What a residue is by its shape: an ion one atom, a lipid what repeats with a lipid's tails."""
import time
import unittest

import numpy as np

from vitrall.kinds import _chains, _in_rings
from vitrall.model import ION, LIGAND, LIPID, LIPID_REPEATS, TAIL, WATER, Structure

C, H, N, O = 6, 1, 7, 8


def chain(first: int, atoms: int) -> list[tuple[int, int]]:
    """The bonds of that many atoms, one to the next."""
    return [(k, k + 1) for k in range(first, first + atoms - 1)]


def ring(first: int, atoms: int) -> list[tuple[int, int]]:
    return [*chain(first, atoms), (first, first + atoms - 1)]


def molecule(elements: list[int], bonds: list[tuple[int, int]], copies: int = LIPID_REPEATS, name: str = "XYZ") -> Structure:
    """Copies of a residue, each of these atoms and bonds."""
    n, one = len(elements), np.array(bonds, dtype=np.int32).reshape(-1, 2)
    return Structure(title="x", names=np.array(["X"] * n * copies), elements=np.tile(np.array(elements, np.uint8), copies),
                     residue_index=np.repeat(np.arange(copies, dtype=np.int32), n), residue_names=np.array([name] * copies),
                     residue_numbers=np.arange(copies, dtype=np.int32), chains=np.array([""] * copies),
                     positions=np.zeros((n * copies, 3), np.float32),
                     bonds=np.concatenate([one + k * n for k in range(copies)]).astype(np.int32))


def acid(carbons: int) -> tuple[list[int], list[tuple[int, int]]]:
    """A fatty acid: that many carbons after the carboxylate's, atoms 0 to 2 (O, O, C)."""
    return [O, O, C] + [C] * carbons, [(0, 2), (1, 2), *chain(2, carbons + 1)]


class LipidTest(unittest.TestCase):
    def kinds(self, elements, bonds, **more) -> set:
        return set(molecule(elements, bonds, **more).categories().tolist())

    def test_one_tail_without_rings(self):
        self.assertEqual(self.kinds(*acid(TAIL)), {LIPID})
        self.assertEqual(self.kinds(*acid(TAIL - 1)), {LIGAND})  # the carboxylate's own carbon is no part of it
        self.assertEqual(self.kinds(*acid(TAIL), copies=LIPID_REPEATS - 1), {LIGAND})

    def test_hydrogens_are_no_carbons_and_change_nothing(self):
        elements, bonds = acid(TAIL)
        n = len(elements)
        elements, bonds = elements + [H] * TAIL, bonds + [(3 + k, n + k) for k in range(TAIL)]
        self.assertEqual(self.kinds(elements, bonds), {LIPID})
        elements, bonds = acid(TAIL - 1)
        self.assertEqual(self.kinds(elements + [H, H], bonds + [(len(elements) - 1, len(elements) + k) for k in (0, 1)]), {LIGAND})

    def test_something_else_on_a_carbon_cuts_the_tail(self):
        elements, bonds = acid(TAIL + 4)
        self.assertEqual(self.kinds(elements + [O], bonds + [(7, len(elements))]), {LIGAND})

    def test_a_branch_is_no_longer_tail(self):
        # TAIL carbons in a star of three arms: no TAIL of them one after the other.
        arms = [(0, 1), (1, 2), (0, 3), (3, 4), (0, 5), (5, 6), (6, 7)]
        self.assertEqual(self.kinds([C] * TAIL, arms), {LIGAND})

    def test_with_a_ring_two_tails(self):
        # A ring of five carbons and an oxygen; then tails of carbons, each through an oxygen.
        elements, bonds = [C] * 5 + [O], ring(0, 6)
        for k, want in ((1, LIGAND), (2, LIPID)):
            first = len(elements)
            elements = elements + [O] + [C] * (TAIL + 1)
            bonds = bonds + [(k, first), *chain(first, TAIL + 2)]
            self.assertEqual(self.kinds(elements, bonds), {want}, k)

    def test_between_two_rings_is_in_none(self):
        # As a carotene: one chain, in no ring though a ring is at each end.
        long = 2 * TAIL
        bonds = [*ring(0, 6), *ring(6, 6), (0, 12), *chain(12, long), (11 + long, 6)]
        near = {k: set() for k in range(12 + long)}
        for a, b in bonds:
            near[a].add(b)
            near[b].add(a)
        self.assertEqual(_in_rings(near), set(range(12)))
        self.assertEqual(_chains({k: near[k] - set(range(12)) for k in range(12, 12 + long)}), [long])
        self.assertEqual(self.kinds([C] * (12 + long), bonds), {LIGAND})

    def test_a_ring_of_carbons_is_no_tail(self):
        self.assertEqual(self.kinds([C] * 2 * TAIL, ring(0, 2 * TAIL)), {LIGAND})

    def test_without_bonds_of_its_own_by_its_repeats(self):
        self.assertEqual(self.kinds([C, C, O], []), {LIPID})
        self.assertEqual(self.kinds([C, C, O], [], copies=LIPID_REPEATS - 1), {LIGAND})

    def test_the_most_whole_of_a_name_is_looked_at(self):
        s = molecule(*acid(TAIL))
        first = s.residue_index == 0
        keep = ~(first & (np.arange(s.atom_count) > 4))  # the first residue without most of its tail
        at = np.cumsum(keep) - 1
        s.bonds = at[s.bonds[keep[s.bonds].all(axis=1)]].astype(np.int32)
        s.names, s.elements, s.residue_index, s.positions = (a[keep] for a in (s.names, s.elements, s.residue_index, s.positions))
        s.check()
        self.assertEqual(set(s.categories().tolist()), {LIPID})

    def test_lipids_by_name_whatever_their_shape(self):
        self.assertEqual(self.kinds([C, C, O], [(0, 1), (1, 2)], name="POPC"), {LIPID})


class IonTest(unittest.TestCase):
    def test_an_ion_is_one_atom(self):
        self.assertEqual(set(molecule([17], [], name="CLA").categories().tolist()), {ION})
        # Of more, it is a residue of no known name: a ligand, or a lipid by the same rule as any.
        self.assertEqual(set(molecule([12, N, C], [(0, 1), (1, 2)], name="CLA").categories().tolist()), {LIGAND})
        self.assertEqual(set(molecule([12, N, C], [(0, 1), (1, 2)], copies=1, name="CLA").categories().tolist()), {LIGAND})
        self.assertEqual(set(molecule(*acid(TAIL), name="CLA").categories().tolist()), {LIPID})

    def test_both_in_one_structure(self):
        s = molecule([12, N, C], [(0, 1), (1, 2)], copies=2, name="CLA")
        s.residue_index = np.array([0, 0, 0, 1, 2, 2], np.int32)
        s.residue_names, s.chains = np.array(["CLA"] * 3), np.array([""] * 3)
        s.residue_numbers = np.arange(3, dtype=np.int32)
        self.assertEqual(s.categories().tolist(), [LIGAND] * 3 + [ION] + [LIGAND] * 2)


class CostTest(unittest.TestCase):
    def test_a_membrane_of_half_a_million_atoms(self):
        lipids, waters = 1500, 100_000
        elements, bonds = acid(130)
        lipid, water = molecule(elements, bonds, lipids, "PIMA"), molecule([O, H, H], [(0, 1), (0, 2)], waters, "WAT")
        n = lipid.atom_count
        s = Structure(title="x", residue_index=np.concatenate([lipid.residue_index, water.residue_index + lipids]),
                      bonds=np.concatenate([lipid.bonds, water.bonds + n]), box=None,
                      **{field: np.concatenate([getattr(lipid, field), getattr(water, field)]) for field in
                         ("names", "elements", "residue_names", "residue_numbers", "chains", "positions")})
        self.assertGreater(s.atom_count, 490_000)
        spent = []
        for _ in range(5):
            start = time.process_time()
            found = s.categories()
            spent.append(time.process_time() - start)
        self.assertEqual((set(found[:n].tolist()), set(found[n:].tolist())), ({LIPID}, {WATER}))
        self.assertLess(min(spent), 0.1)


if __name__ == "__main__":
    unittest.main()
