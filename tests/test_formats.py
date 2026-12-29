"""PDB and mmCIF readers and bonds by distance, on texts written by the tests and on public entries."""
import tempfile
import unittest
from pathlib import Path

import numpy as np

from vitrall import bonds, formats
from vitrall.readers import mmcif, pdb
from vitrall.model import ION, LIGAND, PROTEIN, WATER

ENTRIES = Path(__file__).parent / "data" / "pdb"
# Atoms and residues in the first model, each residue at one location.
COUNTS = {"1BNA": (566, 104), "1L2Y": (304, 20), "2VB1": (2203, 312), "3PTB": (1701, 287), "4HHB": (4779, 801),
          "6LU7": (2500, 396)}


def pdb_line(serial: str, name: str, columns_17_21: str, chain: str, number: str, xyz, element: str = "",
             icode: str = " ", record: str = "ATOM") -> str:
    """An ATOM/HETATM record by its columns; columns 17-21 hold the alternate location and residue name."""
    line = (f"{record:<6}{serial:>5} {name:<4}{columns_17_21:<5}{chain:1}{number:>4}{icode:1}   "
            f"{xyz[0]:8.3f}{xyz[1]:8.3f}{xyz[2]:8.3f}{1.0:6.2f}{0.0:6.2f}          {element:>2}")
    assert len(line) == 78 and line[16:21] == f"{columns_17_21:<5}" and line[22:26] == f"{number:>4}"
    return line


class Hybrid36Test(unittest.TestCase):
    def test_decoding(self):
        self.assertEqual(pdb.hybrid36("   1"), 1)
        self.assertEqual(pdb.hybrid36("9999"), 9999)
        self.assertEqual(pdb.hybrid36("A000"), 10000)
        self.assertEqual(pdb.hybrid36("A001"), 10001)
        self.assertEqual(pdb.hybrid36("ZZZZ"), 10000 + 26 * 36 ** 3 - 1)
        self.assertEqual(pdb.hybrid36("a000"), 10000 + 26 * 36 ** 3)
        self.assertEqual(pdb.hybrid36("A0000"), 100000)
        self.assertEqual(pdb.hybrid36("    "), 0)
        self.assertEqual(pdb.hybrid36("  -5"), -5)

    def test_what_is_no_number(self):
        for field in (" NaN", "NaN ", "   X", "None", "Aa00", " A00", "A00 ", "A 00", "1A00", "1_23", "A_00", "????", "1.5 "):
            with self.subTest(field), self.assertRaises(ValueError):
                pdb.hybrid36(field)


class PDBTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def write(self, name: str, lines: list[str]) -> Path:
        path = self.dir / name
        path.write_text("\n".join(lines) + "\n")
        return path

    def test_cpptraj_four_letter_names_and_hybrid36(self):
        lines = ["CRYST1  150.840  150.840  211.893  90.00  90.00  90.00 P 1           1"]
        # A lipid residue named in columns 17-20, with an atom name that repeats within it.
        lines += [pdb_line("99998", " C1 ", "PIMA", " ", "9999", (0.0, 0.0, 0.0), "C"),
                  pdb_line("99999", " C1 ", "PIMA", " ", "9999", (1.5, 0.0, 0.0), "C")]
        # Waters past residue 9,999 and atom 99,999, in hybrid-36.
        lines += [pdb_line("A0000", " O  ", " WAT", " ", "A000", (10.0, 0.0, 0.0), "O"),
                  pdb_line("A0001", " H1 ", " WAT", " ", "A000", (10.9572, 0.0, 0.0), "H"),
                  pdb_line("A0002", " H2 ", " WAT", " ", "A000", (9.7600, 0.9266, 0.0), "H"),
                  pdb_line("A0003", " O  ", " WAT", " ", "A001", (11.9, 0.0, 0.0), "O")]
        lines += ["TER", "END"]
        s = pdb.read_pdb(self.write("membrane.pdb", lines))
        self.assertEqual(s.names.tolist(), ["C1", "C1", "O", "H1", "H2", "O"])
        self.assertEqual(s.residue_names.tolist(), ["PIMA", "WAT", "WAT"])
        self.assertEqual(s.residue_numbers.tolist(), [9999, 10000, 10001])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 1, 1, 1, 2])
        self.assertEqual(s.elements.tolist(), [6, 6, 8, 1, 1, 8])
        np.testing.assert_allclose(s.box, [150.84, 150.84, 211.893, 90, 90, 90])
        # Water bonds within itself only: O-H twice, not H-H, not to the next water's O (0.94 Å from H1).
        self.assertEqual(s.bonds.tolist(), [[0, 1], [2, 3], [2, 4]])
        self.assertEqual(s.bonds.dtype, np.int32)
        self.assertEqual(s.title, "membrane")
        self.assertEqual(s.extra["models"], 1)
        self.assertIsNone(s.charges)

    def test_alternate_locations_and_insertion_codes(self):
        lines = [pdb_line("1", " N  ", " SER", "A", "52", (0.0, 0.0, 0.0), "N"),
                 pdb_line("2", " CA ", " SER", "A", "52", (1.46, 0.0, 0.0), "C"),
                 pdb_line("3", " CB ", "ASER", "A", "52", (2.0, 1.4, 0.0), "C"),
                 pdb_line("4", " CB ", "BSER", "A", "52", (2.0, -1.4, 0.0), "C"),
                 pdb_line("5", " OG ", "BSER", "A", "52", (3.4, -1.5, 0.0), "O"),
                 # The same residue number with an insertion code is another residue.
                 pdb_line("6", " N  ", " GLY", "A", "52", (20.0, 0.0, 0.0), "N", icode="A"),
                 pdb_line("7", " CA ", "AGLY", "A", "52", (21.46, 0.0, 0.0), "C", icode="A"),
                 pdb_line("8", " CA ", "BGLY", "A", "52", (21.46, 0.5, 0.0), "C", icode="A")]
        s = pdb.read_pdb(self.write("alt.pdb", lines))
        self.assertEqual(s.names.tolist(), ["N", "CA", "CB", "OG", "N", "CA"])
        np.testing.assert_allclose(s.positions[2], [2.0, 1.4, 0.0])  # location A of CB
        np.testing.assert_allclose(s.positions[5], [21.46, 0.0, 0.0])
        self.assertEqual(s.residue_names.tolist(), ["SER", "GLY"])  # column 17 is not part of the name
        self.assertEqual(s.residue_numbers.tolist(), [52, 52])
        self.assertEqual(s.chains.tolist(), ["A", "A"])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 0, 1, 1])

    def test_models_nmr_box_title_and_elements(self):
        lines = ["HEADER    TEST",
                 "TITLE     A SMALL   NMR ENTRY WITH",
                 "TITLE    2  TWO MODELS",
                 "CRYST1    1.000    1.000    1.000  90.00  90.00  90.00 P 1           1",
                 "MODEL        1",
                 pdb_line("1", " C1 ", " LIG", "A", "1", (0.0, 0.0, 0.0)),        # blank element: from the name
                 pdb_line("2", "CL1 ", " LIG", "A", "1", (1.77, 0.0, 0.0), "Cl"),  # any case
                 pdb_line("3", "ZN  ", "  ZN", "A", "2", (3.0, 0.0, 0.0), "XX", record="HETATM"),
                 "ENDMDL",
                 "MODEL        2",
                 pdb_line("1", " C1 ", " LIG", "A", "1", (5.0, 0.0, 0.0), "C"),
                 pdb_line("2", "CL1 ", " LIG", "A", "1", (6.77, 0.0, 0.0), "CL"),
                 pdb_line("3", "ZN  ", "  ZN", "A", "2", (8.0, 0.0, 0.0), "ZN", record="HETATM"),
                 "ENDMDL",
                 "CONECT    1    2",
                 "END"]
        s = pdb.read_pdb(self.write("nmr.ent", lines))
        self.assertEqual(s.atom_count, 3)
        np.testing.assert_allclose(s.positions[:, 0], [0.0, 1.77, 3.0])
        self.assertEqual(s.elements.tolist(), [6, 17, 30])
        self.assertIsNone(s.box)
        self.assertEqual(s.title, "A SMALL NMR ENTRY WITH TWO MODELS")
        self.assertEqual(s.extra["models"], 2)
        self.assertEqual(s.categories().tolist(), [LIGAND, LIGAND, ION])
        self.assertEqual(s.bonds.tolist(), [[0, 1]])  # the zinc ion bonds to nothing

    def test_entries(self):
        for entry, (atoms, residues) in COUNTS.items():
            with self.subTest(entry=entry):
                p = pdb.read_pdb(ENTRIES / f"{entry}.pdb")
                c = mmcif.read_mmcif(ENTRIES / f"{entry}.cif")
                for s in (p, c):
                    s.check()
                    self.assertEqual((s.atom_count, len(s.residue_names)), (atoms, residues))
                    self.assertTrue(s.title.strip())
                    self.assertEqual(s.bonds.dtype, np.int32)
                np.testing.assert_array_equal(p.names, c.names)
                np.testing.assert_array_equal(p.elements, c.elements)
                np.testing.assert_array_equal(p.residue_index, c.residue_index)
                np.testing.assert_array_equal(p.residue_names, c.residue_names)
                np.testing.assert_array_equal(p.residue_numbers, c.residue_numbers)
                np.testing.assert_array_equal(p.chains, c.chains)
                np.testing.assert_allclose(p.positions, c.positions, atol=1e-3)
                np.testing.assert_array_equal(p.bonds, c.bonds)
                self.assertFalse((p.elements == 0).any())
                self.assertEqual(p.box is None, c.box is None)
                if p.box is not None:
                    np.testing.assert_allclose(p.box, c.box, atol=1e-3)
        # 6LU7's inhibitor N3, chain C, is a six-residue peptide with modified ends: one ligand.
        for s in (pdb.read_pdb(ENTRIES / "6LU7.pdb"), mmcif.read_mmcif(ENTRIES / "6LU7.cif")):
            categories = s.categories()
            in_c = s.chains[s.residue_index] == "C"
            self.assertEqual(int(in_c.sum()), 49)
            self.assertEqual(set(categories[in_c].tolist()), {LIGAND})
            self.assertEqual(int((categories == LIGAND).sum()), 49)
            alanine_a = (s.residue_names[s.residue_index] == "ALA") & (s.chains[s.residue_index] == "A")
            self.assertTrue(alanine_a.any())
            self.assertEqual(set(categories[alanine_a].tolist()), {PROTEIN})
        one = pdb.read_pdb(ENTRIES / "1L2Y.pdb")
        self.assertIsNone(one.box)
        self.assertGreater(one.extra["models"], 1)
        self.assertEqual(mmcif.read_mmcif(ENTRIES / "1L2Y.cif").extra["models"], one.extra["models"])
        self.assertEqual(pdb.read_pdb(ENTRIES / "3PTB.pdb").title,
                         "THE GEOMETRY OF THE REACTIVE SITE AND OF THE PEPTIDE GROUPS IN TRYPSIN, TRYPSINOGEN AND "
                         "ITS COMPLEXES WITH INHIBITORS")


MMCIF = """data_TEST
# a comment
_struct.title
;A title
in a text field
;
_cell.length_a    30.0(1)
_cell.length_b    40.0
_cell.length_c    50.0
_cell.angle_alpha 90.0
_cell.angle_beta  100.0
_cell.angle_gamma 90.0
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.auth_seq_id
_atom_site.auth_asym_id
_atom_site.auth_atom_id
_atom_site.pdbx_PDB_model_num
ATOM   1 o "O5'" . DC  A 1 ? 0.000 0.000 0.000 1  B "O5'" 1   # comment after a row
ATOM   2 C "C5'" . DC  A 1 ? 1.430 0.000 0.000 1  B "C5'" 1
ATOM   3 C CA    A SER A 2 ? 5.000 0.000 0.000 2  B CA    1
ATOM   4 C CA    B SER A 2 ? 5.000 0.700 0.000 2  B CA    1
ATOM   5 O OG    B SER A 2 ? 6.000 1.000 0.000 2  B OG    1
ATOM   6 N N     . GLY A 3 A 9.000 0.000 0.000 2  B N     1
HETATM 7 O O     . HOH C . ? 20.00 0.000 0.000 ?  ? O     1
HETATM 8 O O     . HOH C . ? 20.00 0.000 0.000 101 C O    2
data_SECOND
_struct.title 'not this one'
"""


class MMCIFTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def test_tokens(self):
        text = "a 'b c' \"O5'\" 'it's here' d#e # a comment\n;text\nfield\n; after\n? . '?'"
        self.assertEqual(list(mmcif.tokens(text)),
                         [("a", False), ("b c", True), ("O5'", True), ("it's here", True), ("d#e", False),
                          ("text\nfield", True), ("after", False), ("?", False), (".", False), ("?", True)])

    def test_block(self):
        name, items = mmcif.read_block(MMCIF)
        self.assertEqual(name, "TEST")
        self.assertEqual(items["_struct.title"], ["A title\nin a text field"])
        self.assertEqual(items["_atom_site.label_alt_id"], [None, None, "A", "B", "B", None, None, None])
        self.assertEqual(items["_atom_site.auth_atom_id"][:2], ["O5'", "C5'"])

    def test_atoms(self):
        path = self.dir / "test.CIF"
        path.write_text(MMCIF)
        s = mmcif.read_mmcif(path)
        self.assertEqual(s.title, "A title\nin a text field")
        self.assertEqual(s.names.tolist(), ["O5'", "C5'", "CA", "OG", "N", "O"])
        self.assertEqual(s.elements.tolist(), [8, 6, 6, 8, 7, 8])
        np.testing.assert_allclose(s.positions[2], [5.0, 0.0, 0.0])  # location A of CA
        self.assertEqual(s.residue_names.tolist(), ["DC", "SER", "GLY", "HOH"])
        # auth_seq_id and auth_asym_id when they have a value, else the label_ items.
        self.assertEqual(s.residue_numbers.tolist(), [1, 2, 2, 0])
        self.assertEqual(s.chains.tolist(), ["B", "B", "B", "C"])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 1, 1, 2, 3])
        np.testing.assert_allclose(s.box, [30.0, 40.0, 50.0, 90.0, 100.0, 90.0])
        self.assertEqual(s.extra["models"], 2)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [2, 3]])  # O5'-C5', and CA (location A) to OG

    def test_without_title_or_cell(self):
        path = self.dir / "bare.mmcif"
        path.write_text("data_bare\nloop_\n_atom_site.type_symbol\n_atom_site.label_atom_id\n"
                        "_atom_site.label_comp_id\n_atom_site.label_asym_id\n_atom_site.label_seq_id\n"
                        "_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\n"
                        "C C1 LIG A 1 0 0 0\nCl CL1 LIG A 1 1.77 0 0\n")
        s = mmcif.read_mmcif(path)
        self.assertEqual(s.title, "bare")
        self.assertIsNone(s.box)
        self.assertEqual(s.elements.tolist(), [6, 17])
        self.assertEqual(s.bonds.tolist(), [[0, 1]])
        self.assertEqual(s.extra["models"], 1)


class BondsTest(unittest.TestCase):
    def test_distances(self):
        # C-C bonds below 0.76 + 0.76 + 0.4 = 1.92 Å and above 0.4 Å.
        positions = np.array([[0, 0, 0], [1.9, 0, 0], [3.83, 0, 0], [10, 0, 0], [10.3, 0, 0]], dtype=np.float32)
        found = bonds.perceive(positions, np.full(5, 6), np.zeros(5, dtype=np.int32), np.full(5, LIGAND))
        self.assertEqual(found.tolist(), [[0, 1]])
        self.assertEqual(found.dtype, np.int32)
        self.assertEqual(found.shape, (1, 2))

    def test_ions_and_water(self):
        # 0: protein C, 1: protein N of the next residue, 2: an ion beside both, 3-5: a water touching the protein.
        positions = np.array([[0, 0, 0], [1.33, 0, 0], [0.7, 1.0, 0], [0, -1.2, 0], [0.96, -1.2, 0],
                              [-0.24, -2.13, 0]], dtype=np.float32)
        z = np.array([6, 7, 11, 8, 1, 1])
        residues = np.array([0, 1, 2, 3, 3, 3])
        categories = np.array([PROTEIN, PROTEIN, ION, WATER, WATER, WATER])
        found = bonds.perceive(positions, z, residues, categories)
        self.assertEqual(found.tolist(), [[0, 1], [3, 4], [3, 5]])
        self.assertEqual(bonds.perceive(np.zeros((0, 3)), [], [], []).shape, (0, 2))

    def test_against_all_pairs(self):
        rng = np.random.default_rng(7)
        n = 1500
        positions = (rng.random((n, 3)) * 25.0).astype(np.float32)
        z = rng.choice([1, 6, 7, 8, 16], n)
        residues = np.sort(rng.integers(0, 300, n))
        categories = rng.choice([PROTEIN, LIGAND, WATER, ION], 300)[residues]
        found = bonds.perceive(positions, z, residues, categories)
        from vitrall.elements import COVALENT_RADII
        d = np.linalg.norm(positions[:, None, :].astype(np.float64) - positions[None, :, :], axis=2)
        r = COVALENT_RADII[z]
        # Within a residue 0.4 Å; between residues no hydrogen, no water and 0.1 Å, but 0.4 Å for consecutive
        # residues when no names are given.
        same = residues[:, None] == residues[None, :]
        consecutive = np.abs(residues[:, None] - residues[None, :]) == 1
        tolerance = np.where(same | consecutive, 0.4, 0.1)
        ok = (d > 0.4) & (d < r[:, None] + r[None, :] + tolerance)
        ok &= (categories[:, None] != ION) & (categories[None, :] != ION)
        heavy = (z != 1) & (categories != WATER)
        ok &= same | (heavy[:, None] & heavy[None, :])
        expected = np.argwhere(np.triu(ok, 1))
        self.assertGreater(len(expected), 100)
        np.testing.assert_array_equal(found, expected)


LYSINE = [(" N  ", (0.0, 0.0, 0.0), "N"), (" CA ", (1.25, 0.75, 0.0), "C"), (" C  ", (1.25, 2.25, 0.0), "C"),
          (" O  ", (2.3, 3.0, 0.0), "O"), (" CB ", (2.5, 0.0, 0.0), "C"), (" CG ", (3.75, 0.75, 0.0), "C"),
          (" CD ", (5.0, 0.0, 0.0), "C"), (" CE ", (6.25, 0.75, 0.0), "C")]
# N-CA CA-C C-O CA-CB CB-CG CG-CD CD-CE, all within bonding distance; NZ (atom 8) follows CE (atom 7).
LYSINE_BONDS = [[0, 1], [1, 2], [1, 4], [2, 3], [4, 5], [5, 6], [6, 7]]


class TemplateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def read(self, lines: list[str]):
        path = self.dir / "t.pdb"
        path.write_text("\n".join(lines) + "\n")
        return pdb.read_pdb(path)

    def lysine(self, residue: str, ce_nz: float, record: str = "ATOM"):
        atoms = LYSINE + [(" NZ ", (6.25 + ce_nz, 0.75, 0.0), "N")]
        return self.read([pdb_line(str(k + 1), name, f"{residue:>4}", "A", "60", xyz, element, record=record)
                          for k, (name, xyz, element) in enumerate(atoms)])

    def test_stretched_lysine_is_whole(self):
        # 4HHB's LYS A 60 has CE-NZ at 2.69 Å, beyond 0.76 + 0.71 + 0.4 Å: the template bonds it all the same.
        s = self.lysine("LYS", 2.7)
        self.assertEqual(s.bonds.tolist(), sorted(LYSINE_BONDS + [[7, 8]]))
        by_distance = bonds.perceive(s.positions, s.elements, s.residue_index, s.categories())
        self.assertEqual(by_distance.tolist(), LYSINE_BONDS)
        self.assertEqual(s.bonds.dtype, np.int32)

    def test_template_bond_too_long(self):
        self.assertEqual(self.lysine("LYS", 4.5).bonds.tolist(), LYSINE_BONDS)
        self.assertEqual(self.lysine("LYS", 3.9).bonds.tolist(), sorted(LYSINE_BONDS + [[7, 8]]))

    def test_ligand_bonds_by_distance_only(self):
        s = self.lysine("LIG", 2.7, record="HETATM")
        self.assertEqual(s.categories()[0], LIGAND)
        self.assertEqual(s.bonds.tolist(), LYSINE_BONDS)

    def test_amber_terminal_lysine(self):
        s = self.lysine("NLYS", 2.7)
        self.assertEqual(s.residue_names.tolist(), ["NLYS"])
        self.assertEqual(s.bonds.tolist(), sorted(LYSINE_BONDS + [[7, 8]]))

    def test_rna(self):
        # P-OP1 and P-O2P (both namings of the phosphate oxygens), C1'-N1 and C2'-O2', each 2.5-2.6 Å long.
        atoms = [(" P  ", (0.0, 0.0, 0.0), "P"), (" OP1", (2.5, 0.0, 0.0), "O"), (" O2P", (0.0, 2.5, 0.0), "O"),
                 (" C1'", (10.0, 0.0, 0.0), "C"), (" N1 ", (12.6, 0.0, 0.0), "N"), (" C2'", (10.0, -1.5, 0.0), "C"),
                 (" O2'", (10.0, -4.1, 0.0), "O")]
        for residue in ("U", "RU", "RU5"):
            with self.subTest(residue=residue):
                s = self.read([pdb_line(str(k + 1), name, f"{residue:>4}", "A", "1", xyz, element)
                               for k, (name, xyz, element) in enumerate(atoms)])
                self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2], [3, 4], [3, 5], [5, 6]])
                by_distance = bonds.perceive(s.positions, s.elements, s.residue_index, s.categories())
                self.assertEqual(by_distance.tolist(), [[3, 5]])

    def test_terminal_phosphate(self):
        # A 5'-phosphorylated DA: OP1 and OP2 within bonding distance, the third oxygen stretched to 2.5 Å.
        for op1, op2, op3 in ((" OP1", " OP2", " OP3"), (" O1P", " O2P", " O3P")):
            with self.subTest(op3=op3):
                atoms = [(" P  ", (0.0, 0.0, 0.0), "P"), (op1, (1.5, 0.0, 0.0), "O"), (op2, (-1.5, 0.0, 0.0), "O"),
                         (op3, (0.0, 2.5, 0.0), "O")]
                s = self.read([pdb_line(str(k + 1), name, "  DA", "A", "1", xyz, element)
                               for k, (name, xyz, element) in enumerate(atoms)])
                self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2], [0, 3]])
                by_distance = bonds.perceive(s.positions, s.elements, s.residue_index, s.categories())
                self.assertEqual(by_distance.tolist(), [[0, 1], [0, 2]])

    def test_template_names(self):
        from vitrall import residue_templates
        lysine = residue_templates.template("LYS")
        self.assertIn(("CE", "NZ"), lysine)
        self.assertIs(residue_templates.template("CLYS"), lysine)
        self.assertIs(residue_templates.template("LYN"), lysine)
        self.assertIn(("CG1", "CD"), residue_templates.template("ILE"))
        self.assertIn(("CG1", "CD1"), residue_templates.template("ILE"))
        self.assertIn(("C", "OT2"), residue_templates.template("ALA"))
        self.assertIn(("SE", "CE"), residue_templates.template("MSE"))
        self.assertIn(("C5", "C7"), residue_templates.template("DT3"))
        self.assertIsNone(residue_templates.template("LIG"))
        self.assertIsNone(residue_templates.template("HOH"))
        for bonds_of in residue_templates.TEMPLATES.values():
            self.assertFalse(any(name.startswith("H") for pair in bonds_of for name in pair))


class LoadTest(unittest.TestCase):
    def test_choice_by_extension(self):
        folder = Path(tempfile.mkdtemp())
        text = (ENTRIES / "1L2Y.pdb").read_text()
        for name in ("a.pdb", "b.PDB", "c.ent", "d.Ent"):
            (folder / name).write_text(text)
            self.assertIs(formats.reader(folder / name), pdb.read_pdb)
            self.assertEqual(formats.load(folder / name).atom_count, COUNTS["1L2Y"][0])
        cif = (ENTRIES / "1L2Y.cif").read_text()
        for name in ("e.cif", "f.CIF", "g.mmcif", "h.mmCIF"):
            (folder / name).write_text(cif)
            self.assertIs(formats.reader(folder / name), mmcif.read_mmcif)
            self.assertEqual(formats.load(folder / name).atom_count, COUNTS["1L2Y"][0])
        for name in ("i.xyz", "j", "k.pdb.gz"):
            with self.assertRaises(ValueError) as caught:
                formats.load(folder / name)
            for supported in (".pdb", ".ent", ".cif", ".mmcif"):
                self.assertIn(supported, str(caught.exception))


if __name__ == "__main__":
    unittest.main()
