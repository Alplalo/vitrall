"""Docking poses: SDF (V2000 and V3000), MOL2 and PDBQT, on texts written by the tests and on a real Vina run."""
import json
import tempfile
import unittest
import urllib.error
import urllib.request
from functools import partial
from pathlib import Path

import numpy as np

from vitrall import entries, formats, scene
from vitrall.readers import poses
from vitrall.server import Inbox, Library, start

FIXTURES = Path(__file__).parent / "data" / "poses"  # benzamidine docked into trypsin (3PTB) by Vina
VINA_SCORES = [-6.100, -4.892, -4.876, -4.825, -4.189, -4.030, -3.950, -3.895, -3.597]


def v2000_atom(x: float, y: float, z: float, symbol: str) -> str:
    line = f"{x:10.4f}{y:10.4f}{z:10.4f} {symbol:<3} 0  0  0  0  0  0  0  0  0  0  0  0"
    assert line[31:34].strip() == symbol
    return line


def v2000_counts(atoms: int, bonds: int) -> str:
    return f"{atoms:3d}{bonds:3d}  0  0  0  0  0  0  0  0999 V2000"


def v2000_bond(a: int, b: int) -> str:
    return f"{a:3d}{b:3d}  1  0"


def pdbqt_line(serial: int, name: str, residue: str, chain: str, number: str, xyz, charge: float, kind: str,
               icode: str = " ", record: str = "ATOM") -> str:
    """An ATOM/HETATM record of a PDBQT file: PDB columns, the charge in 71-76 and the type in 78-79 (-80)."""
    line = (f"{record:<6}{serial:>5} {name:<4}{residue:>4} {chain:1}{number:>4}{icode:1}   "
            f"{xyz[0]:8.3f}{xyz[1]:8.3f}{xyz[2]:8.3f}{1.0:6.2f}{0.0:6.2f}    {charge:+6.3f} {kind:<2}")
    assert len(line) in (79, 80) and line[70:76] == f"{charge:+6.3f}" and line[77:] == f"{kind:<2}"
    return line


class PosesTestCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)

    def write(self, name: str, lines: list[str]) -> Path:
        path = self.dir / name
        path.write_text("\n".join(lines) + "\n")
        return path


class SDFTest(PosesTestCase):
    def test_v2000_records_data_fields_and_2d(self):
        lines = ["first record", "  RDKit          3D", "", v2000_counts(4, 4),
                 v2000_atom(0.0, 0.0, 0.0, "C"), v2000_atom(1.5, 0.0, 0.0, "c"),
                 v2000_atom(2.2, 1.2, 0.5, "O"), v2000_atom(2.2, -1.4, -0.5, "Cl"),
                 v2000_bond(1, 2), v2000_bond(2, 3), v2000_bond(3, 2), v2000_bond(4, 2),
                 "M  CHG  1   3  -1", "M  END",
                 ">  <score>  (1) ", "-1.0", "",
                 "> <Docking_Score>", "n/a", "",
                 ">  <VINA_SCORE>", "-7.25", "",
                 "> <notes>", "line one", "line two", "",
                 "$$$$",
                 # A blank title, 2D coordinates and symbols that are not elements.
                 "   ", "  ChemDraw          2D", "", v2000_counts(6, 0),
                 v2000_atom(0.0, 0.0, 0.0, "R#"), v2000_atom(1.0, 0.0, 0.0, "*"), v2000_atom(2.0, 0.0, 0.0, "A"),
                 v2000_atom(3.0, 1.0, 0.0, "Q"), v2000_atom(4.0, 1.0, 0.0, "L"), v2000_atom(5.0, 2.5, 0.0, "br"),
                 "M  END", "$$$$", "", ""]
        got = poses.read_poses(self.write("ligands.sdf", lines))
        self.assertEqual(len(got), 2)  # the blank record after the last '$$$$' is not a molecule

        first = got[0]
        self.assertEqual(first.title, "first record")
        s = first.structure
        s.check()
        self.assertEqual(s.title, "first record")
        self.assertEqual(s.elements.tolist(), [6, 6, 8, 17])
        np.testing.assert_allclose(s.positions[2], [2.2, 1.2, 0.5], atol=1e-6)
        self.assertEqual(s.positions.dtype, np.float32)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [1, 2], [1, 3]])
        self.assertEqual(s.bonds.dtype, np.int32)
        self.assertEqual(s.residue_names.tolist(), ["LIG"])
        self.assertEqual(s.residue_numbers.tolist(), [1])
        self.assertEqual(s.chains.tolist(), [""])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 0])
        self.assertIsNone(s.charges)
        self.assertEqual(first.properties, {"score": "-1.0", "Docking_Score": "n/a", "VINA_SCORE": "-7.25",
                                            "notes": "line one\nline two"})
        # docking_score comes before vina_score but does not parse; score comes after.
        self.assertEqual(first.score, -7.25)

        second = got[1]
        self.assertEqual(second.title, "ligands 2")
        self.assertEqual(second.structure.elements.tolist(), [0, 0, 0, 0, 0, 35])
        np.testing.assert_allclose(second.structure.positions[:, 2], 0.0)  # 2D, read as it is
        np.testing.assert_allclose(second.structure.positions[5], [5.0, 2.5, 0.0])
        self.assertEqual(second.structure.bonds.shape, (0, 2))
        self.assertIsNone(second.score)
        self.assertEqual(second.properties, {})

    def test_v3000_continuations_and_a_last_record_without_terminator(self):
        lines = ["v3", "  ChemDraw12012615013D", "", "  0  0  0     0  0            999 V3000",
                 "M  V30 BEGIN CTAB",
                 "M  V30 COUNTS 3 2 0 0 0",
                 "M  V30 BEGIN ATOM",
                 "M  V30 10 C 0.0 0.0 0.0 0",
                 "M  V30 20 o 1.4-",                     # continues within a number
                 "M  V30 3 0.5 -0.25 0 CHG=-1 -",
                 "M  V30 MASS=17",
                 "M  V30 30 Cl -1.77 0.0 0.0 0",
                 "M  V30 END ATOM",
                 "M  V30 BEGIN BOND",
                 "M  V30 1 1 10 20",
                 "M  V30 2 1 -",
                 "M  V30 30 10",
                 "M  V30 END BOND",
                 "M  V30 END CTAB",
                 "M  END",
                 "> <score>", "-3", "",
                 "> <minimizedAffinity>", "-8.1", "",
                 "$$$$",
                 "plain", "", "", v2000_counts(1, 0), v2000_atom(1.0, 2.0, 3.0, "N"), "M  END"]
        got = poses.read_poses(self.write("mixed.SDF", lines))
        self.assertEqual([p.title for p in got], ["v3", "plain"])
        s = got[0].structure
        s.check()
        self.assertEqual(s.elements.tolist(), [6, 8, 17])
        np.testing.assert_allclose(s.positions, [[0, 0, 0], [1.43, 0.5, -0.25], [-1.77, 0, 0]], atol=1e-6)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2]])  # atoms named by their ids
        self.assertEqual(got[0].score, -8.1)  # minimizedAffinity is preferred to score
        self.assertEqual(got[0].properties, {"score": "-3", "minimizedAffinity": "-8.1"})
        self.assertEqual(got[1].structure.elements.tolist(), [7])
        np.testing.assert_allclose(got[1].structure.positions, [[1.0, 2.0, 3.0]])
        self.assertIsNone(got[1].score)

    def test_mol_extension(self):
        lines = ["", "", "", v2000_counts(2, 1), v2000_atom(0, 0, 0, "C"), v2000_atom(1.2, 0, 0, "O"),
                 v2000_bond(1, 2), "M  END"]
        got = poses.read_poses(self.write("single.Mol", lines))
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0].title, "single 1")
        self.assertEqual(got[0].structure.bonds.tolist(), [[0, 1]])


MOL2 = """##########                 Name:                pose 1
@<TRIPOS>MOLECULE
complex
 6 3 2 0 0
SMALL
USER_CHARGES

@<TRIPOS>ATOM
      1 C1          0.0000    0.0000    0.0000 C.3     1  LIG1       -0.1000
      2 N1          1.4700    0.0000    0.0000 N.am    1  LIG1       -0.3000
      3 CL1        -1.7700    0.0000    0.0000 cl      1  LIG1       -0.0500
      4 O          10.0000    0.0000    0.0000 O.t3p   2  HOH        -0.8300
      5 DU         20.0000    0.0000    0.0000 Du      X1 DUM         0.0000
      6 LP1        21.0000    0.0000    0.0000 LP      X1 DUM         0.0000
@<TRIPOS>UNITY_ATOM_ATTR
2 1
charge 1
@<TRIPOS>BOND
     1     1     2   am
     2     3     1    1
     3     2     1    1
@<TRIPOS>SUBSTRUCTURE
     1 LIG1        1 RESIDUE           4 A     LIG     1 ROOT
     2 HOH         4 RESIDUE           4 A     HOH     0
@<TRIPOS>MOLECULE

 3 2
SMALL
NO_CHARGES

@<TRIPOS>ATOM
 1 C 0.0 0.0 0.0 C.ar
 2 C 1.39 0.0 0.0 C.ar
 3 H 2.48 0.0 0.0 H
@<TRIPOS>BOND
 1 1 2 ar
 2 2 3 1
##########                 Name:                pose 3
##########   Grid_Score:          -31.5

@<TRIPOS>MOLECULE
# annotation
partial
 6 0
SMALL
USER_CHARGES

@<TRIPOS>ATOM
 1 C 0.0 0.0 0.0 C.3 1 LIG 0.1
 2 O 1.4 0.0 0.0 O.3 1 LIG
 3 X 5.0 0.0 0.0 Hal 1 LIG 0.0
 4 Y 6.0 0.0 0.0 Any 1 LIG 0.0
 5 Z 7.0 0.0 0.0 Het 1 LIG 0.0
 6 V 8.0 0.0 0.0 Hev 1 LIG 0.0
"""


class MOL2Test(PosesTestCase):
    def test_molecules_sections_and_residues(self):
        path = self.dir / "poses.mol2"
        path.write_text(MOL2)
        got = poses.read_poses(path)
        # DOCK's '##########' metadata between molecules is skipped, as is a comment before a title.
        self.assertEqual([p.title for p in got], ["complex", "poses 2", "partial"])
        for pose in got:
            pose.structure.check()
            self.assertIsNone(pose.score)
            self.assertEqual(pose.properties, {})

        s = got[0].structure
        self.assertEqual(s.names.tolist(), ["C1", "N1", "CL1", "O", "DU", "LP1"])
        self.assertEqual(s.elements.tolist(), [6, 7, 17, 8, 0, 0])
        self.assertEqual(s.residue_names.tolist(), ["LIG1", "HOH", "DUM"])
        self.assertEqual(s.residue_numbers.tolist(), [1, 2, 1])  # X1 is not an int
        self.assertEqual(s.chains.tolist(), ["", "", ""])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 1, 2, 2])
        np.testing.assert_allclose(s.charges, [-0.1, -0.3, -0.05, -0.83, 0.0, 0.0], atol=1e-6)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2]])  # the BOND section, after a skipped one
        np.testing.assert_allclose(s.positions[1], [1.47, 0.0, 0.0])

        bare = got[1].structure  # no substructure columns
        self.assertEqual(bare.residue_names.tolist(), ["LIG"])
        self.assertEqual(bare.residue_numbers.tolist(), [1])
        self.assertEqual(bare.residue_index.tolist(), [0, 0, 0])
        self.assertEqual(bare.elements.tolist(), [6, 6, 1])
        self.assertEqual(bare.bonds.tolist(), [[0, 1], [1, 2]])
        self.assertIsNone(bare.charges)

        partial = got[2].structure  # one atom without a charge
        self.assertIsNone(partial.charges)
        self.assertEqual(partial.elements.tolist(), [6, 8, 0, 0, 0, 0])
        self.assertEqual(partial.residue_names.tolist(), ["LIG"])
        self.assertEqual(partial.bonds.shape, (0, 2))


class PDBQTTest(PosesTestCase):
    def test_vina_models_and_autodock_types(self):
        ligand = [("C1", (0.0, 0.0, 0.0), "A"), ("C2", (1.5, 0.0, 0.0), "C"), ("N1", (2.9, 0.0, 0.0), "NA"),
                  ("H1", (3.9, 0.0, 0.0), "HD"), ("O1", (0.0, 1.4, 0.0), "OA"), ("S1", (-1.8, 0.0, 0.5), "SA"),
                  ("CL1", (0.0, -1.75, 0.0), "CL"), ("C3", (10.0, 0.0, 0.0), "G0"),
                  ("C4", (11.5, 0.0, 0.0), "CG0"), ("W1", (20.0, 0.0, 0.0), "W"), ("BR1", (30.0, 0.0, 0.0), "Br"),
                  ("ZN1", (40.0, 0.0, 0.0), "Zn")]
        lines = ["MODEL 1", "REMARK VINA RESULT:    -7.123      1.250      2.500",
                 "REMARK VINA RESULT:    -1.000      0.000      0.000", "REMARK INTER + INTRA:   -8.0", "ROOT"]
        lines += [pdbqt_line(k + 1, n, "UNL", " ", "1", xyz, -0.1 * k, t) for k, (n, xyz, t) in enumerate(ligand)]
        lines += ["ENDROOT", "BRANCH   1   2", "ENDBRANCH   1   2", "TORSDOF 1", "ENDMDL",
                  "MODEL 2", "REMARK VINA RESULT:    -4.5", "ROOT"]
        lines += [pdbqt_line(1, "N1", "UNL", " ", "1", (5.0, 5.0, 5.0), 0.25, "N"),
                  pdbqt_line(2, "H1", "UNL", " ", "1", (6.0, 5.0, 5.0), 0.15, "H", record="HETATM")]
        lines += ["ENDROOT", "TORSDOF 0", "ENDMDL",
                  "MODEL 3", pdbqt_line(1, "O1", "UNL", " ", "1", (0.0, 0.0, 0.0), 0.0, "OS"), "ENDMDL",
                  "MODEL 4", "REMARK VINA RESULT:    -5.2      1.3",
                  pdbqt_line(1, "C1", "UNL", " ", "1", (0.0, 0.0, 0.0), 0.0, "C"), "ENDMDL"]
        got = poses.read_poses(self.write("dock.pdbqt", lines))
        self.assertEqual([p.title for p in got], ["dock model 1", "dock model 2", "dock model 3", "dock model 4"])
        self.assertEqual([p.score for p in got], [-7.123, -4.5, None, -5.2])
        self.assertEqual(got[0].properties, {"rmsd_lb": "1.250", "rmsd_ub": "2.500"})
        self.assertEqual(got[1].properties, {})
        self.assertEqual(got[2].properties, {})
        self.assertEqual(got[3].properties, {"rmsd_lb": "1.3"})  # a two-number remark keeps its lower bound

        s = got[0].structure
        s.check()
        self.assertEqual(s.title, "dock model 1")
        self.assertEqual(s.names.tolist(), [n for n, _, _ in ligand])
        self.assertEqual(s.elements.tolist(), [6, 6, 7, 1, 8, 16, 17, 6, 6, 0, 35, 30])
        np.testing.assert_allclose(s.charges, [-0.1 * k for k in range(len(ligand))], atol=1e-6)
        self.assertEqual(s.residue_names.tolist(), ["UNL"])
        self.assertEqual(s.residue_numbers.tolist(), [1])
        self.assertEqual(s.chains.tolist(), [""])
        # Bonds from distances.
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 4], [0, 5], [0, 6], [1, 2], [2, 3], [7, 8]])
        np.testing.assert_allclose(s.positions[5], [-1.8, 0.0, 0.5], atol=1e-6)

        two = got[1].structure
        self.assertEqual(two.elements.tolist(), [7, 1])
        self.assertEqual(two.bonds.tolist(), [[0, 1]])
        np.testing.assert_allclose(two.charges, [0.25, 0.15], atol=1e-6)
        self.assertEqual(got[2].structure.elements.tolist(), [8])

    def test_receptor_without_models(self):
        lines = ["REMARK  Name = receptor",
                 pdbqt_line(1, "N", "ALA", "A", "1", (0.0, 0.0, 0.0), -0.35, "N"),
                 pdbqt_line(2, "CA", "ALA", "A", "1", (1.46, 0.0, 0.0), 0.18, "C"),
                 pdbqt_line(3, "H", "ALA", "A", "1", (-0.5, 0.85, 0.0), 0.16, "HD"),
                 pdbqt_line(4, "N", "GLY", "A", "2", (5.0, 0.0, 0.0), -0.35, "N"),
                 pdbqt_line(5, "N", "GLY", "A", "2", (9.0, 0.0, 0.0), -0.35, "N", icode="A"),
                 pdbqt_line(6, "O", "HOH", "B", "A000", (20.0, 0.0, 0.0), -0.41, "OA", record="HETATM"),
                 pdbqt_line(7, "S", "MET", "B", "A001", (25.0, 0.0, 0.0), -0.1, "S"),
                 "TER",
                 # Types are case-sensitive: NA is a nitrogen acceptor, Na is sodium.
                 pdbqt_line(8, "N1", "LIG", "C", "1", (40.0, 0.0, 0.0), -0.2, "NA", record="HETATM"),
                 pdbqt_line(9, "NA", "NA", "C", "2", (50.0, 0.0, 0.0), 1.0, "Na", record="HETATM")]
        got = poses.read_poses(self.write("receptor.PDBQT", lines))
        self.assertEqual(len(got), 1)
        pose = got[0]
        self.assertEqual(pose.title, "receptor model 1")
        self.assertIsNone(pose.score)
        self.assertEqual(pose.properties, {})
        s = pose.structure
        s.check()
        self.assertEqual(s.names.tolist(), ["N", "CA", "H", "N", "N", "O", "S", "N1", "NA"])
        self.assertEqual(s.elements.tolist(), [7, 6, 1, 7, 7, 8, 16, 7, 11])
        self.assertEqual(s.residue_names.tolist(), ["ALA", "GLY", "GLY", "HOH", "MET", "LIG", "NA"])
        self.assertEqual(s.residue_numbers.tolist(), [1, 2, 2, 10000, 10001, 1, 2])
        self.assertEqual(s.chains.tolist(), ["A", "A", "A", "B", "B", "C", "C"])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 1, 2, 3, 4, 5, 6])
        np.testing.assert_allclose(s.charges, [-0.35, 0.18, 0.16, -0.35, -0.35, -0.41, -0.1, -0.2, 1.0],
                                   atol=1e-6)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2]])


class ErrorsTest(PosesTestCase):
    def test_unsupported_extension(self):
        for name in ("a.pdb", "b.xyz", "c", "d.sdf.gz"):
            path = self.write(name, ["x"])
            with self.assertRaises(ValueError) as caught:
                poses.read_poses(path)
            for supported in (".sdf", ".mol", ".mol2", ".pdbqt"):
                self.assertIn(supported, str(caught.exception))

    def test_no_molecule(self):
        for name, lines in (("empty.sdf", [""]), ("blank.sdf", ["", "$$$$", "  ", ""]),
                            ("none.mol2", ["# nothing", "@<TRIPOS>COMMENT", "just words"]),
                            ("remarks.pdbqt", ["REMARK  Name = nothing", "TORSDOF 0"]),
                            # Explicitly empty models and molecules hold no molecule either.
                            ("empty_model.pdbqt", ["MODEL 1", "ENDMDL"]),
                            ("header.mol2", ["@<TRIPOS>MOLECULE", "empty", " 0 0"]),
                            ("zero.sdf", ["zero", "", "", v2000_counts(0, 0), "M  END", "$$$$"])):
            with self.subTest(name=name), self.assertRaises(ValueError):
                poses.read_poses(self.write(name, lines))


class FixturesTest(unittest.TestCase):
    """The files of tools/make_pose_fixtures.py: benzamidine docked into trypsin by Vina, and its receptor."""

    def counts(self, s) -> dict:
        values, n = np.unique(s.elements, return_counts=True)
        return {int(v): int(c) for v, c in zip(values, n)}

    def bond_set(self, s) -> set:
        return {(int(a), int(b)) for a, b in s.bonds}

    def test_vina_output(self):
        got = poses.read_poses(FIXTURES / "benzamidine_vina_out.pdbqt")
        self.assertEqual(len(got), 9)
        np.testing.assert_allclose([p.score for p in got], VINA_SCORES, atol=1e-6)
        self.assertEqual(got[0].properties, {"rmsd_lb": "0.000", "rmsd_ub": "0.000"})
        self.assertEqual(got[1].properties, {"rmsd_lb": "3.004", "rmsd_ub": "3.776"})
        for k, pose in enumerate(got):
            pose.structure.check()
            self.assertEqual(pose.title, f"benzamidine_vina_out model {k + 1}")
            self.assertEqual(self.counts(pose.structure), {1: 4, 6: 7, 7: 2})  # polar hydrogens only
            self.assertEqual(len(pose.structure.bonds), 13)  # a ring and its amidine: 13 atoms, 13 bonds
        self.assertAlmostEqual(float(got[0].structure.charges[0]), -0.287, places=6)

    def test_sdf_and_mol2_agree(self):
        v2000 = poses.read_poses(FIXTURES / "benzamidine_poses_v2000.sdf")
        v3000 = poses.read_poses(FIXTURES / "benzamidine_poses_v3000.sdf")
        mol2 = poses.read_poses(FIXTURES / "benzamidine_poses.mol2")
        vina = poses.read_poses(FIXTURES / "benzamidine_vina_out.pdbqt")
        self.assertEqual((len(v2000), len(v3000), len(mol2)), (9, 9, 9))
        for k in range(9):
            a, b, m = v2000[k], v3000[k], mol2[k]
            for pose in (a, b, m):
                pose.structure.check()
                self.assertEqual(pose.title, f"benzamidine pose {k + 1}")
                self.assertEqual(self.counts(pose.structure), {1: 9, 6: 7, 7: 2})
                self.assertEqual(len(pose.structure.bonds), 18)
            for pose in (a, b):
                self.assertEqual(pose.properties["minimizedAffinity"], f"{VINA_SCORES[k]:.3f}")
                self.assertEqual(pose.properties["pose"], str(k + 1))
                self.assertAlmostEqual(pose.score, VINA_SCORES[k], places=6)
            self.assertIsNone(m.score)
            self.assertEqual(m.structure.charges.shape, (18,))
            for other in (b, m):
                np.testing.assert_array_equal(a.structure.elements, other.structure.elements)
                np.testing.assert_allclose(a.structure.positions, other.structure.positions, atol=1e-4)
                self.assertEqual(self.bond_set(a.structure), self.bond_set(other.structure))
            # Vina's atoms are among the SDF's, and the bonds found from distances are the SDF's between them.
            q, s = vina[k].structure, a.structure
            mapping = [int(np.argmin(np.linalg.norm(s.positions - p, axis=1))) for p in q.positions]
            np.testing.assert_allclose(s.positions[mapping], q.positions, atol=2e-3)
            np.testing.assert_array_equal(s.elements[mapping], q.elements)
            index = {j: i for i, j in enumerate(mapping)}
            expected = {tuple(sorted((index[x], index[y]))) for x, y in self.bond_set(s)
                        if x in index and y in index}
            self.assertEqual(self.bond_set(q), expected)

    def test_receptor(self):
        got = poses.read_poses(FIXTURES / "3PTB_receptor.pdbqt")
        self.assertEqual(len(got), 1)
        s = got[0].structure
        s.check()
        self.assertEqual(got[0].title, "3PTB_receptor model 1")
        self.assertIsNone(got[0].score)
        self.assertEqual(s.atom_count, 2005)
        self.assertFalse((s.elements == 0).any())
        self.assertEqual(s.charges.shape, (2005,))
        self.assertEqual(np.setdiff1d(np.arange(s.atom_count), s.bonds.reshape(-1)).size, 0)


class LoadTest(PosesTestCase):
    def test_new_extensions(self):
        for name, upper, atoms in (("benzamidine_vina_out.pdbqt", "A.PDBQT", 13),
                                   ("benzamidine_poses_v2000.sdf", "B.SDF", 18),
                                   ("benzamidine_poses_v3000.sdf", "C.Mol", 18),
                                   ("benzamidine_poses.mol2", "D.MOL2", 18)):
            with self.subTest(name=name):
                first = poses.read_poses(FIXTURES / name)[0].structure
                (self.dir / upper).write_text((FIXTURES / name).read_text())
                for path in (FIXTURES / name, self.dir / upper):
                    self.assertIs(formats.reader(path), formats.first_pose)
                    s = formats.load(path)
                    self.assertEqual(s.atom_count, atoms)
                    np.testing.assert_array_equal(s.positions, first.positions)
                    np.testing.assert_array_equal(s.bonds, first.bonds)
        receptor = formats.load(FIXTURES / "3PTB_receptor.pdbqt")
        self.assertEqual(receptor.atom_count, 2005)
        with self.assertRaises(ValueError) as caught:
            formats.load(self.dir / "e.xyz")
        for supported in (".pdb", ".ent", ".cif", ".mmcif", ".sdf", ".mol", ".mol2", ".pdbqt"):
            self.assertIn(supported, str(caught.exception))


class UnplacedTest(PosesTestCase):
    """Poses with atoms without position, as the server answers them."""

    def test_refused_saying_how_many(self):
        def molecule(title: str, x: float) -> list[str]:
            return [title, "  test", "", v2000_counts(2, 1), v2000_atom(0.0, 0.0, 0.0, "C"), v2000_atom(x, 0.0, 0.0, "O"),
                    v2000_bond(1, 2), "M  END", "$$$$"]

        whole, lost = molecule("whole", 1.2), molecule("lost", float("nan"))
        library = Library()
        for name, lines in (("later", whole + lost + whole), ("first", lost + whole)):
            library.add_poses(name, partial(poses.read_poses, self.write(f"{name}.sdf", lines)))
        server = start(self.dir, library, Inbox(self.dir / "results"))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        def get(path: str) -> tuple[int, bytes]:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{server.server_address[1]}{path}") as answer:
                    return answer.status, answer.read()
            except urllib.error.HTTPError as e:
                return e.code, e.read()

        for path in ("/api/scene/later", "/api/pose/later/0", "/api/pose/later/2", "/api/pose/first/1"):
            status, body = get(path)
            self.assertEqual((status, scene.decode(body)[0]["title"]), (200, "whole"), path)
        for path, error in (("/api/pose/later/1", "no position for 1 of the 2 atoms of pose 2"),
                            ("/api/pose/first/0", "no position for 1 of the 2 atoms of pose 1"),
                            ("/api/scene/first",
                             "first: no position for 1 of its 2 atoms: the run that wrote it blew up")):
            status, body = get(path)
            self.assertEqual((status, json.loads(body)), (422, {"error": error}), path)

    def test_over_a_receptor_refused_as_it_is_added_only_when_the_first_is_lost(self):
        receptor, sdf = str(FIXTURES / "3PTB_receptor.pdbqt"), (FIXTURES / "benzamidine_poses_v2000.sdf").read_text()
        whole = Library()
        entries.add_files(whole, "dock", [receptor, str(FIXTURES / "benzamidine_poses_v2000.sdf")])
        for k in (0, 1):
            records = sdf.split("$$$$\n")
            lines = records[k].split("\n")
            lines[4] = f"{'nan':>10}" + lines[4][10:]  # the x of its first atom
            records[k] = "\n".join(lines)
            path = self.dir / f"lost{k}.sdf"
            path.write_text("$$$$\n".join(records))
            library = Library()
            if k == 0:
                with self.assertRaises(ValueError) as refused:
                    entries.add_files(library, "dock", [receptor, str(path)])
                self.assertEqual(str(refused.exception),
                                 "no position for 1 of its 18 atoms: the run that wrote it blew up")
                self.assertEqual(library.names(), [])
            else:
                self.assertEqual(entries.add_files(library, "dock", [receptor, str(path)]), "poses")
                self.assertEqual(library.get("dock"), whole.get("dock"))
                self.assertEqual([scene.unplaced(pose.structure.positions) for pose in library.poses("dock")[0][:3]],
                                 [0, 1, 0])


if __name__ == "__main__":
    unittest.main()
