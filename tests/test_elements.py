"""Elements guessed from atom names, as PDB files without an element column (Amber's tleap) need them."""
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

from vitrall import elements
from vitrall.readers import mmcif, pdb

ENTRIES = Path(__file__).parent / "data" / "pdb"


def guess(name: str, residue: str) -> int:
    return int(elements.from_names([name], [residue])[0])


class FromNamesTest(unittest.TestCase):
    def test_organic_names_in_organic_residues(self):
        for residue in ("ALA", "ARG", "SER", "LEU", "HEM", "FAD"):
            for name, number in (("CA", 6), ("CD", 6), ("HG", 1), ("NA", 7)):
                with self.subTest(name=name, residue=residue):
                    self.assertEqual(guess(name, residue), number)

    def test_the_ions_themselves(self):
        for name, residue, number in (("CA", "CA", 20), ("CD", "CD", 48), ("HG", "HG", 80), ("NA", "NA", 11),
                                      ("NA", "Na+", 11), ("Na+", "Na+", 11), ("CA", "CA2", 20),
                                      ("Cl-", "Cl-", 17), ("CL", "Cl-", 17), ("MG", "MG", 12)):
            with self.subTest(name=name, residue=residue):
                self.assertEqual(guess(name, residue), number)

    def test_other_two_letter_elements_as_before(self):
        self.assertEqual(guess("FE", "HEM"), 26)
        self.assertEqual(guess("ZN", "LIG"), 30)
        self.assertEqual(guess("CL", "LIG"), 17)
        self.assertEqual(guess("SE", "MSE"), 34)
        self.assertEqual(guess("LI", "LIG"), 3)
        self.assertEqual(guess("AL", "LIG"), 13)

    def assertGuesses(self, *cases: tuple[str, str, int]):
        self.assertEqual([(name, residue, guess(name, residue)) for name, residue, _ in cases], list(cases))

    def test_seven_elements_numbered_in_any_residue(self):
        self.assertGuesses(*((f"{symbol}{after}", residue, elements.NUMBER[symbol]) for symbol in ("CL", "BR", "FE", "ZN", "MG", "MN", "SE")
                             for after in ("", "1", "12") for residue in ("LIG", "SF4", "")))
        self.assertGuesses(("CLA1", "LIG", 6), ("BRA", "LIG", 5), ("FEX", "LIG", 9), ("SEG", "LIG", 16))  # letters after: the first's

    def test_the_other_metals_only_in_a_residue_of_their_name(self):
        self.assertGuesses(("CO1", "LIG", 6), ("NI1", "LIG", 7), ("CU1", "LIG", 6), ("CD1", "LEU", 6), ("HG11", "VAL", 1),
                           ("CO", "CO", 27), ("CO", "3CO", 27), ("NI", "NI", 28), ("CU", "CU1", 29), ("CS", "CS", 55), ("CS", "LIG", 6),
                           ("Cs+", "Cs+", 55), ("SR", "SR", 38), ("BA", "BA", 56), ("AG", "AG", 47), ("K+", "K+", 19), ("YB", "YB3", 70))

    def test_cobalt_nickel_and_copper_as_the_whole_name_in_any_residue(self):
        self.assertGuesses(*((name, residue, number) for name, number in (("CO", 27), ("NI", 28), ("CU", 29), (" Co ", 27))
                             for residue in ("B12", "LIG", "GLY", "")))
        self.assertGuesses(("COA", "LIG", 6), ("1CO", "LIG", 6), ("CO1", "CO", 27), ("CO12", "3CO", 27), ("NI2", "NI", 28))

    def test_the_ions_of_charmm(self):
        ions = (("SOD", 11), ("POT", 19), ("CLA", 17), ("CAL", 20), ("CES", 55), ("LIT", 3), ("RUB", 37), ("BAR", 56), ("IOD", 53))
        self.assertGuesses(*((name, name, number) for name, number in ions))
        self.assertGuesses(("CAL", "LIG", 6), ("SOD", "LIG", 16), ("NA", "CLA", 7), ("MG", "CLA", 12))  # an organic atom; chlorophyll

    def test_deuterium_and_what_is_before_the_letters(self):
        self.assertGuesses(("D", "ALA", 1), ("D1", "DOD", 1), ("DD21", "ASN", 1), ("DA", "ALA", 1), ("2DB", "ALA", 1),
                           ("DUM", "DUM", 0), ("DU", "LIG", 0), ("T1", "LIG", 0),
                           ("1HB", "ALA", 1), ("'HO2", "G", 1), ("\"H5'", "G", 1), ("1CL1", "LIG", 17))
        self.assertEqual(pdb.element_numbers(["D", "T", "d", " D"], ["X"] * 4, ["LIG"] * 4).tolist(), [1] * 4)

    def test_without_residue_names(self):
        self.assertEqual(elements.from_names(["CA", "CD", "HG", "NA", "FE", "1HG1"]).tolist(), [6, 6, 1, 7, 26, 1])


# Cordero et al., Dalton Trans. 2008, 2832, table 2 (Å): the carbon sp3, the Mn, Fe and Co of low spin.
CORDERO = """
H 0.31 He 0.28 Li 1.28 Be 0.96 B 0.84 C 0.76 N 0.71 O 0.66 F 0.57 Ne 0.58 Na 1.66 Mg 1.41 Al 1.21 Si 1.11 P 1.07 S 1.05
Cl 1.02 Ar 1.06 K 2.03 Ca 1.76 Sc 1.70 Ti 1.60 V 1.53 Cr 1.39 Mn 1.39 Fe 1.32 Co 1.26 Ni 1.24 Cu 1.32 Zn 1.22 Ga 1.22
Ge 1.20 As 1.19 Se 1.20 Br 1.20 Kr 1.16 Rb 2.20 Sr 1.95 Y 1.90 Zr 1.75 Nb 1.64 Mo 1.54 Tc 1.47 Ru 1.46 Rh 1.42 Pd 1.39
Ag 1.45 Cd 1.44 In 1.42 Sn 1.39 Sb 1.39 Te 1.38 I 1.39 Xe 1.40 Cs 2.44 Ba 2.15 La 2.07 Ce 2.04 Pr 2.03 Nd 2.01 Pm 1.99
Sm 1.98 Eu 1.98 Gd 1.96 Tb 1.94 Dy 1.92 Ho 1.92 Er 1.89 Tm 1.90 Yb 1.87 Lu 1.87 Hf 1.75 Ta 1.70 W 1.62 Re 1.51 Os 1.44
Ir 1.41 Pt 1.36 Au 1.36 Hg 1.32 Tl 1.45 Pb 1.46 Bi 1.48 Po 1.40 At 1.50 Rn 1.50"""


class CovalentRadiiTest(unittest.TestCase):
    def test_every_element_to_radon(self):
        words = CORDERO.split()
        self.assertEqual(words[::2], elements.SYMBOLS[1:])
        self.assertEqual(elements.COVALENT_RADII.shape, (len(elements.SYMBOLS),))
        for symbol, radius in zip(words[::2], words[1::2]):
            with self.subTest(symbol=symbol):
                self.assertEqual(elements.COVALENT_RADII[elements.NUMBER[symbol.upper()]], float(radius))

    def test_no_known_element(self):
        self.assertEqual(elements.COVALENT_RADII[0], 1.5)


class BlankElementColumnTest(unittest.TestCase):
    """A PDB entry whose element columns (77-78) are blanked reads the same elements from its atom names."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def blanked(self, entry: str) -> Path:
        lines = (ENTRIES / f"{entry}.pdb").read_text().splitlines()
        lines = [line[:76] + "  " + line[78:] if line.startswith(("ATOM  ", "HETATM")) else line for line in lines]
        path = self.dir / f"{entry}.pdb"
        path.write_text("\n".join(lines) + "\n")
        return path

    def assert_same_elements(self, entry: str):
        original = pdb.read_pdb(ENTRIES / f"{entry}.pdb")
        blank = pdb.read_pdb(self.blanked(entry))
        np.testing.assert_array_equal(blank.names, original.names)
        differ = np.flatnonzero(blank.elements != original.elements)
        self.assertEqual([(str(original.residue_names[original.residue_index[k]]), str(original.names[k]),
                           int(original.elements[k]), int(blank.elements[k])) for k in differ], [])
        return original, blank

    def test_1l2y(self):
        original, blank = self.assert_same_elements("1L2Y")
        np.testing.assert_array_equal(blank.bonds, original.bonds)

    def test_4hhb(self):
        self.assert_same_elements("4HHB")


class MetalsByNameTest(unittest.TestCase):
    """Cobalt, nickel and copper in files of both formats without the elements: the atom's name and its residue's tell."""
    ATOMS = (("CO", "B12", 27), ("CO", "LIG", 27), ("NI", "B12", 28), ("NI", "LIG", 28), ("CU", "B12", 29), ("CU", "LIG", 29),
             ("CO1", "B12", 6), ("CO1", "LIG", 6), ("NI1", "LIG", 7), ("CU1", "LIG", 6), ("CO1", "CO", 27), ("NI2", "NI", 28), ("CU1", "CU", 29))

    def test_read_from_a_file(self):
        rows = [(name, residue, k, 10.0 * k) for k, (name, residue, _) in enumerate(self.ATOMS, 1)]
        tags = ("label_atom_id", "label_comp_id", "auth_asym_id", "auth_seq_id", "Cartn_x", "Cartn_y", "Cartn_z")
        lines = {"x.pdb": [f"HETATM{k:>5} {name:<4} {residue:>3} A{k:>4}    {x:8.3f}   0.000   0.000  1.00  0.00" for name, residue, k, x in rows],
                 "x.cif": ["data_x", "loop_", *(f"_atom_site.{tag}" for tag in tags),
                           *(f"{name} {residue} A {k} {x:.3f} 0.000 0.000" for name, residue, k, x in rows)]}
        with tempfile.TemporaryDirectory() as folder:
            for file, read in (("x.pdb", pdb.read_pdb), ("x.cif", mmcif.read_mmcif)):
                with self.subTest(file):
                    path = Path(folder) / file
                    path.write_text("\n".join([*lines[file], ""]))
                    s = read(path)
                    self.assertEqual(list(zip(s.names.tolist(), s.residue_names[s.residue_index].tolist(), s.elements.tolist())),
                                     list(self.ATOMS))


class ManyAtomsTest(unittest.TestCase):
    """A large file without the elements: thousands of waters, of three different atoms."""
    WATERS = 5000
    ATOMS = (("O", 0.0, 0.0), ("H1", 0.96, 0.0), ("H2", -0.24, 0.93))

    def test_read_from_a_file(self):
        rows = [(name, k + 1, 4.0 * (k % 100) + x, 4.0 * (k // 100) + y) for k in range(self.WATERS) for name, x, y in self.ATOMS]
        lines = {"x.pdb": [f"ATOM      1  {name:<3} WAT A{number:>4}    {x:8.3f}{y:8.3f}{0.0:8.3f}" for name, number, x, y in rows],
                 "x.cif": ["data_x", "loop_", *(f"_atom_site.{tag}" for tag in ("label_atom_id", "label_comp_id", "auth_asym_id", "auth_seq_id",
                                                                                "Cartn_x", "Cartn_y", "Cartn_z")),
                           *(f"{name} WAT A {number} {x:.3f} {y:.3f} 0.000" for name, number, x, y in rows)]}
        with tempfile.TemporaryDirectory() as folder:
            for file, read in (("x.pdb", pdb.read_pdb), ("x.cif", mmcif.read_mmcif)):
                path = Path(folder) / file
                path.write_text("\n".join([*lines[file], ""]))
                np.testing.assert_array_equal(read(path).elements, [8, 1, 1] * self.WATERS)

    def test_no_python_for_each_atom(self):
        names, residues = [name for name, _, _ in self.ATOMS] * self.WATERS, ["WAT"] * 3 * self.WATERS
        steps = 0

        def trace(frame, event, arg):
            nonlocal steps
            steps += event == "line"
            return trace

        before = sys.gettrace()
        for symbols, expected in (([""] * len(names), [8, 1, 1]), (["O", "H", "D"] * self.WATERS, [8, 1, 1]), (["O", "", "X"] * self.WATERS, [8, 1, 1])):
            steps = 0
            sys.settrace(trace)
            try:
                found = pdb.element_numbers(symbols, names, residues)
            finally:
                sys.settrace(before)
            np.testing.assert_array_equal(found, expected * self.WATERS)
            self.assertGreater(steps, 0)
            self.assertLess(steps, 1000)

    def test_of_no_atoms(self):
        self.assertEqual((pdb.element_numbers([], [], []).tolist(), elements.from_names([]).tolist()), ([], []))


if __name__ == "__main__":
    unittest.main()
