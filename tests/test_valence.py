"""Formal charges from the valences alone (noncovalent/valence.py): each kind of group neutral and charged, and where nothing
can be said."""
import math
import random
import unittest

import numpy as np

from helpers import with_hydrogens
from vitrall.elements import NUMBER, SYMBOLS
from vitrall.noncovalent.valence import formal_charges

THREE, FOUR, SIX = [(0, 1), (0, 2), (0, 3)], [(0, 1), (0, 2), (0, 3), (0, 4)], [(k, (k + 1) % 6) for k in range(6)]
FIVE = [(k, (k + 1) % 5) for k in range(5)]
RING = "C C C C C C"
# What it is, its heavy atoms and their bonds, how many hydrogens each has, and the charges that come out.
MOLECULES = [
    ("acetic acid", "C O O C", THREE, "0103", ""), ("acetate", "C O O C", THREE, "0003", "O-"),
    ("a phosphoric acid", "P O O O O C", [*FOUR, (4, 5)], "011003", ""),
    ("a phosphate, -1", "P O O O O C", [*FOUR, (4, 5)], "010003", "O-"),
    ("a phosphate, -2", "P O O O O C", [*FOUR, (4, 5)], "000003", "O- O-"),
    ("amidine", "C N N C", THREE, "0213", ""), ("amidinium", "C N N C", THREE, "0223", "N+"),
    ("amidinate", "C N N C", THREE, "0113", "N-"),
    ("guanidine", "C N N N", THREE, "0221", ""), ("guanidinium", "C N N N", THREE, "0222", "N+"),
    ("imidazole", "C N C C N", FIVE, "11110", ""), ("imidazolium", "C N C C N", FIVE, "11111", "N+"),
    ("pyridine", "N C C C C C", SIX, "011111", ""), ("pyridinium", "N C C C C C", SIX, "111111", "N+"),
    ("thiazole", "S C N C C", FIVE, "01011", ""), ("thiazolium", "S C N C C C", [*FIVE, (2, 5)], "010113", "N+"),
    ("a thiol", "S C", [(0, 1)], "13", ""), ("a thiolate", "S C", [(0, 1)], "03", "S-"),
    ("thiourea", "C S N N", THREE, "0022", ""), ("its cation", "C S N N C", [*THREE, (1, 4)], "00223", "N+"),
    ("phenol", RING + " O", [*SIX, (0, 6)], "0111111", ""), ("phenolate", RING + " O", [*SIX, (0, 6)], "0111110", "O-"),
    ("quinone", RING + " O O", [*SIX, (0, 6), (3, 7)], "01101100", ""),
    ("nitromethane", "N O O C", THREE, "0003", "N+ O-"),
    ("an amine's N-oxide", "N O C C C", FOUR, "00333", "N+ O-"),
    ("pyridine's N-oxide", "N C C C C C O", [*SIX, (0, 6)], "0111110", "N+ O-"),
    ("a sulfoxide", "S O C C", THREE, "0033", ""), ("sulfonium", "S C C C", THREE, "0333", "S+"),
    ("a sulfone", "S O O C C", FOUR, "00033", ""), ("a sulfonate", "S O O O C", FOUR, "00003", "O-"),
    ("an azide", "N N N C", [(0, 1), (1, 2), (0, 3)], "0003", "N+ N-"),
    ("an imidazolate", "C N C C N", FIVE, "10110", "N-"), ("a tetrazolate", "C N N N N", FIVE, "10000", "N-"),
    ("a tetrazole", "C N N N N", FIVE, "11000", ""), ("an oxime", "N O C C C", [(0, 1), (0, 2), (2, 3), (2, 4)], "01033", ""),
    ("an oximate", "N O C C C", [(0, 1), (0, 2), (2, 3), (2, 4)], "00033", "O-"),
    ("a hydroxamic acid", "N O C O C", [(0, 1), (0, 2), (2, 3), (2, 4)], "11003", ""),
    ("a hydroxamate", "N O C O C", [(0, 1), (0, 2), (2, 3), (2, 4)], "10003", "O-"),
    ("urea", "C O N N", THREE, "0022", ""), ("an amine", "N C", [(0, 1)], "23", ""), ("ammonium", "N C", [(0, 1)], "33", "N+"),
]


def numbers(elements: str) -> list[int]:
    return [NUMBER[e.upper()] for e in elements.split()]


def said(z, charges) -> str:
    return " ".join(sorted(SYMBOLS[e] + ("+" if q > 0 else "-") * abs(q) for e, q in zip(z, charges) if q))


class ValenceTest(unittest.TestCase):
    def test_each_kind(self):
        for what, heavy, joined, count, expected in MOLECULES:
            with self.subTest(what=what):
                elements, bonds = with_hydrogens(heavy, joined, count)
                charges, _, unknown = formal_charges(numbers(elements), bonds)
                self.assertEqual((said(numbers(elements), charges), unknown), (expected, set()))

    def test_whatever_the_order_of_the_atoms(self):
        shuffle = random.Random(7).shuffle
        for what, heavy, joined, count, expected in MOLECULES:
            elements, bonds = with_hydrogens(heavy, joined, count)
            z = numbers(elements)
            double = sum(formal_charges(z, bonds)[1].values())
            for _ in range(8):
                order, turned = list(range(len(z))), list(bonds)  # order[k]: who is now the k-th
                shuffle(order)
                shuffle(turned)
                place = {i: k for k, i in enumerate(order)}
                again = [z[i] for i in order]
                charges, extra, unknown = formal_charges(again, [(place[b], place[a]) for a, b in turned])
                with self.subTest(what=what, order=order):
                    self.assertEqual((said(again, charges), sum(extra.values()), unknown), (expected, double, set()))

    def test_the_double_bonds(self):
        elements, bonds = with_hydrogens("C O O C", THREE, "0103")
        self.assertEqual(formal_charges(numbers(elements), bonds)[1], {(0, 2): 1}, "of the O without the hydrogen")
        self.assertEqual(formal_charges(numbers("C N H"), [(0, 1), (0, 2)])[1], {(0, 1): 2}, "a triple bond")

    def test_a_hydrogen_or_a_neighbour_missing(self):
        for what, heavy, joined, count, lost in (
                ("a methyl of two", "C C", [(0, 1)], "32", {1}), ("an amine", "N C C", [(0, 1), (0, 2)], "033", {0}),
                ("a C=O cut from what follows it", "C O C", [(0, 1), (0, 2)], "003", {0, 1})):
            with self.subTest(what=what):
                elements, bonds = with_hydrogens(heavy, joined, count)
                charges, _, unknown = formal_charges(numbers(elements), bonds)
                self.assertEqual((any(charges), unknown), (False, lost))
        # What is apart from the C without its hydrogen, an acetate's end beyond a CH2, is told all the same.
        elements, bonds = with_hydrogens("C O O C C", [*THREE, (3, 4)], "00022")
        charges, _, unknown = formal_charges(numbers(elements), bonds)
        self.assertEqual((said(numbers(elements), charges), unknown), ("O-", {4}))

    def test_more_charges_than_a_radical_costs(self):
        """A chain of phosphates is one part: told however long, as what counts is what its dearest atom costs, not the total."""
        for count in (5, 6, 14):
            bonds = [(p + end, p) for p in range(1, 4 * count, 4) for end in (-1, 1, 2, 3)]
            charges, extra, unknown = formal_charges([8] + [15, 8, 8, 8] * count, bonds)
            with self.subTest(phosphates=count):
                self.assertEqual((sum(charges), len(extra), unknown), (-count - 2, count, set()))

    def test_without_the_hydrogens_of_the_carbons(self):
        ring = [(1.39 * math.cos(k * math.pi / 3), 1.39 * math.sin(k * math.pi / 3), 0) for k in range(6)]
        charges, extra, unknown = formal_charges([6] * 6, SIX, ring)
        self.assertEqual((charges, sorted(extra.values()), unknown), ([0] * 6, [1, 1, 1], set()), "benzene")
        self.assertEqual(len({i for bond in extra for i in bond}), 6)
        acetate = [(0, 0, 0), (0.62, 1.08, 0), (0.62, -1.08, 0), (-1.52, 0, 0)]
        charges, extra, unknown = formal_charges([6, 8, 8, 6], THREE, acetate)
        self.assertEqual((charges[1] + charges[2], charges[0], charges[3], unknown), (-1, 0, 0, set()), "acetate")
        self.assertEqual(sum(extra.values()), 1)

    def test_an_amine_cut_short_without_the_hydrogens_of_its_carbons(self):
        """C-NH-C with its H is neutral; without it, no N-: the hydrogen is missing, the two C being saturated."""
        x = np.array([(0, 0, 0), (1.47, 0, 0), (-0.49, 1.386, 0), (-0.5, -0.8, 0.3)])
        self.assertEqual(formal_charges([7, 6, 6, 1], THREE, x), ([0] * 4, {}, set()))
        charges, _, unknown = formal_charges([7, 6, 6], THREE[:2], x[:3])
        self.assertEqual((charges, 0 in unknown), ([0] * 3, True))

    def test_what_stands_for_another_part(self):
        """A bond to another residue, given as an H from `ends` on: a peptide's C, its N, is neutral."""
        charges, extra, unknown = formal_charges([6, 8, 6, 1, 1, 1, 1], [(0, 1), (0, 2), (2, 3), (2, 4), (2, 5), (0, 6)], ends=6)
        self.assertEqual((charges, extra, unknown), ([0] * 7, {(0, 1): 1}, set()))


if __name__ == "__main__":
    unittest.main()
