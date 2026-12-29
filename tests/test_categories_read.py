"""Ions, ligands and lipids as small files give them, in PDB and in mmCIF: their bonds found by distance, then what they are."""
import tempfile
import unittest
from math import cos, pi, sin
from pathlib import Path

import numpy as np
from test_locations import as_cif, as_pdb, atom

from vitrall import formats
from vitrall.model import ION, LIGAND, LIPID, LIPID_REPEATS, TAIL

Placed = list[tuple[str, float, float]]  # each atom's element, x and y, all in a plane


def carbons(count: int, x: float = 0.0, way: int = 1) -> Placed:
    """A chain of that many carbons from x on, 1.5 Å from one to the next, along x or against it."""
    return [("C", x + way * 1.27 * k, 0.8 * (k % 2)) for k in range(count)]


def acid(count: int) -> Placed:
    """A fatty acid of that many carbons after the carboxylate's."""
    return [("O", -0.6, -1.1), ("O", -1.2, 0.7), *carbons(count + 1)]


RING: Placed = [("C", 1.4 * cos(k * pi / 3), 1.4 * sin(k * pi / 3)) for k in range(6)]
# Each residue's name, chain and atoms, the bonds in it and what it is, repeated LIPID_REPEATS times.
KINDS = [
    ("CLA", "I", [("CL", 0.0, 0.0)], 0, ION),
    ("CLA", "L", RING, 6, LIGAND),
    ("FAT", "F", acid(TAIL), TAIL + 2, LIPID),
    ("SHO", "S", acid(TAIL - 1), TAIL + 1, LIGAND),
    ("ONE", "O", RING + carbons(TAIL, 2.9), TAIL + 6, LIGAND),
    ("TWO", "T", RING + carbons(TAIL, 2.9) + carbons(TAIL, -2.9, -1), 2 * TAIL + 6, LIPID),
]


class ReadTest(unittest.TestCase):
    def test_what_repeats_is_what_its_shape_says(self):
        atoms, at = [], []
        for k, (name, chain, placed, _, _) in enumerate(KINDS):
            for copy in range(LIPID_REPEATS):
                for n, (element, x, y) in enumerate(placed, start=1):
                    atoms.append(atom("CL" if element == "CL" else f"{element}{n}", "", name, copy + 1, chain=chain))
                    at.append((x, y + 10.0 * copy, 10.0 * k))
        with tempfile.TemporaryDirectory() as folder:
            for file, text in (("a.pdb", as_pdb(atoms, at)), ("a.cif", as_cif(atoms, at=at))):
                path = Path(folder) / file
                path.write_text(text)
                s = formats.load(path)
                chains, found = s.chains[s.residue_index], s.categories()
                np.testing.assert_array_equal(s.residue_index[s.bonds[:, 0]], s.residue_index[s.bonds[:, 1]])
                for name, chain, placed, bonds, kind in KINDS:
                    with self.subTest(file=file, name=name, chain=chain):
                        own = chains == chain
                        self.assertEqual(set(s.residue_names[s.residue_index[own]].tolist()), {name})
                        self.assertEqual(int(own.sum()), LIPID_REPEATS * len(placed))
                        self.assertEqual(int(own[s.bonds[:, 0]].sum()), LIPID_REPEATS * bonds)
                        self.assertEqual(set(found[own].tolist()), {kind})


if __name__ == "__main__":
    unittest.main()
