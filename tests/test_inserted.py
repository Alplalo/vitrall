"""Residues with an insertion code (221A beside 221): read from each format, and kept in the scene and its copies."""
import dataclasses
import tempfile
import unittest
from pathlib import Path

import numpy as np

from test_formats import ENTRIES, pdb_line
from test_poses import pdbqt_line
from vitrall import scene
from vitrall.model import Structure
from vitrall.readers import mmcif, pdb, poses


def lettered(s: Structure) -> list[tuple[str, int, str]]:
    """Each residue with an insertion code: its name, number and code."""
    return [(str(name), int(number), str(code)) for name, number, code
            in zip(s.residue_names, s.residue_numbers, s.insertions) if code]


class InsertedTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def read(self, codes: list[str]) -> Structure:
        """A PDB file of an alanine 60 for each code, one atom each."""
        path = self.dir / "made.pdb"
        path.write_text("\n".join(pdb_line(str(k + 1), " CA ", " ALA", "A", "60", (4.0 * k, 0.0, 0.0), "C", icode=code)
                                  for k, code in enumerate(codes)) + "\n")
        return pdb.read_pdb(path)

    def test_both_formats_say_the_codes_of_an_entry(self):
        for s in (pdb.read_pdb(ENTRIES / "3PTB.pdb"), mmcif.read_mmcif(ENTRIES / "3PTB.cif")):
            self.assertEqual(s.insertions.shape, s.residue_numbers.shape)
            self.assertEqual(lettered(s), [("GLY", 184, "A"), ("GLY", 188, "A"), ("ALA", 221, "A")])  # in its order
            at = s.residue_numbers.tolist().index(221)
            self.assertEqual([(str(s.residue_names[r]), str(s.insertions[r])) for r in (at, at + 1)], [("ALA", "A"), ("GLN", "")])

    def test_none_when_no_residue_has_one(self):
        for s in (pdb.read_pdb(ENTRIES / "1BNA.pdb"), mmcif.read_mmcif(ENTRIES / "1BNA.cif"), self.read([" "])):
            self.assertIsNone(s.insertions)
            self.assertNotIn("insertions", scene.decode(scene.encode(s))[0]["arrays"])

    def test_a_docking_s_receptor_has_them(self):
        path = self.dir / "receptor.pdbqt"
        path.write_text("\n".join(pdbqt_line(k + 1, "N", "GLY", "A", "2", (4.0 * k, 0.0, 0.0), -0.35, "N", icode=code)
                                  for k, code in enumerate(" A")) + "\n")
        self.assertEqual(poses.read_poses(path)[0].structure.insertions.tolist(), ["", "A"])

    def test_the_scene_has_a_byte_for_each_residue(self):
        s = self.read([" ", "A", "a", "B"])  # upper and lower case are two
        self.assertEqual(s.insertions.tolist(), ["", "A", "a", "B"])
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(header["version"], 2)
        self.assertEqual({k: header["arrays"]["insertions"][k] for k in ("dtype", "shape")}, {"dtype": "u1", "shape": [4]})
        self.assertEqual(header["arrays"]["insertions"]["offset"] % 16, 0)
        self.assertEqual(arrays["insertions"].tolist(), [0, 65, 97, 66])
        self.assertEqual(arrays["residue_numbers"].tolist(), [60] * 4)

    def test_a_scene_without_them_is_byte_for_byte_the_same(self):
        s = self.read([" ", "A"])
        without = scene.encode(dataclasses.replace(s, insertions=None))
        self.assertEqual(scene.encode(dataclasses.replace(s, insertions=np.array(["", ""]))), without)
        self.assertNotIn(b"insertions", without)

    def test_what_is_no_one_byte_is_a_question_mark(self):
        s = dataclasses.replace(self.read([" ", "A", "B"]), insertions=np.array(["", "AB", "�"]))
        self.assertEqual(scene.decode(scene.encode(s))[1]["insertions"].tolist(), [0, 63, 63])

    def test_a_tiled_structure_repeats_them(self):
        s = self.read([" ", "A"])
        self.assertEqual(scene.tile(s, 2, 1).insertions.tolist(), ["", "A", "", "A"])
        self.assertIsNone(scene.tile(self.read([" "]), 2, 1).insertions)

    def test_one_for_each_residue_or_refused(self):
        s = dataclasses.replace(self.read([" ", "A"]), insertions=np.array(["A"]))
        with self.assertRaisesRegex(ValueError, r"insertions has shape \(1,\), expected \(2,\)"):
            s.check()


if __name__ == "__main__":
    unittest.main()
