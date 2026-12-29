"""What a residue is by what it is made of and bonded to, on small files, PDB and mmCIF alike: the rules of kinds.py."""
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

from vitrall import formats
from vitrall.model import ION, LIGAND, LIPID, LIPID_REPEATS, NUCLEIC, PROTEIN, WATER, Structure

Atoms = list[tuple[str, str, float, float]]  # each one's name, element, x and y in the residue
Residue = tuple[str, Atoms, float]  # its name, its atoms, and where it is along x

AMINO: Atoms = [("N", "N", 0.0, 0.0), ("CA", "C", 1.5, 0.0), ("C", "C", 3.0, 0.0), ("O", "O", 3.0, 1.23)]
PEPTIDE = 4.33  # Å from a residue to the next: C to N is 1.33 Å
NUCLEOTIDE: Atoms = [("P", "P", 0.0, 0.0), ("C4'", "C", 1.8, 0.0), ("C3'", "C", 3.3, 0.0), ("O3'", "O", 4.7, 0.0),
                     ("C1'", "C", 1.8, 1.5)]
STRAND = 6.3  # O3' to P is 1.6 Å
RING: Atoms = [("C1", "C", 0.0, 0.0), ("C2", "C", 1.4, 0.0), ("C3", "C", 2.1, 1.2), ("C4", "C", 1.4, 2.4), ("C5", "C", 0.0, 2.4),
               ("O1", "O", -0.7, 1.2)]
FAR = 50.0


def without(atoms: Atoms, *names: str) -> Atoms:
    return [atom for atom in atoms if atom[0] not in names]


def row(names: list[str], atoms: Atoms, step: float) -> list[Residue]:
    """Residues of these names and atoms, one after the other: a chain."""
    return [(name, atoms, step * k) for k, name in enumerate(names)]


def apart(names: list[str], atoms: Atoms) -> list[Residue]:
    return row(names, atoms, FAR)


def one(element: str) -> Atoms:
    return [(element, element, 0.0, 0.0)]


class KindsCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def kinds(self, residues: list[Residue], chain: str = "A") -> list[int]:
        """What each residue is, the same in a PDB and an mmCIF of them all in one chain."""
        pdb, cif = [], ["data_x", "loop_", *(f"_atom_site.{tag}" for tag in (
            "type_symbol", "label_atom_id", "label_comp_id", "auth_asym_id", "auth_seq_id", "Cartn_x", "Cartn_y", "Cartn_z"))]
        for number, (residue, atoms, at) in enumerate(residues, start=1):
            for name, element, x, y in atoms:
                pdb.append(f"HETATM    1  {name:<3}{residue:>4} {chain or ' '}{number:>4}    {x + at:8.3f}{y:8.3f}{0.0:8.3f}  1.00  0.00          {element:>2}")
                cif.append(f'{element} "{name}" {residue} {chain or "."} {number} {x + at:.3f} {y:.3f} 0.000')
        found = []
        for file, lines in (("x.pdb", pdb), ("x.cif", cif)):
            (self.dir / file).write_text("\n".join([*lines, ""]))
            s = formats.load(self.dir / file)
            self.assertEqual(s.residue_names.tolist(), [name for name, _, _ in residues])
            found.append(s.categories()[np.unique(s.residue_index, return_index=True)[1]].tolist())
        self.assertEqual(*found)
        return found[0]


class LinkTest(KindsCase):
    def test_any_name_in_a_chain_of_protein(self):
        for name in ("HYP", "QQQ", "DHA"):  # DHA, dehydroalanine, is a lipid's name too
            chain = row(["ALA"] * 6 + [name] + ["GLY"] * 5, AMINO, PEPTIDE)
            self.assertEqual(self.kinds(chain), [PROTEIN] * 12)
            self.assertEqual(self.kinds(chain[:6] + chain[7:] + [chain[6]]), [PROTEIN] * 12)  # after the others in the file
            self.assertEqual(self.kinds(chain[6:7]), [LIGAND])
        self.assertEqual(self.kinds(row(["QQQ"] * 12, AMINO, PEPTIDE)), [PROTEIN] * 12)  # however many: no lipid

    def test_at_the_ends_of_a_chain(self):
        self.assertEqual(self.kinds(row(["QQQ"] + ["ALA"] * 10 + ["RRR"], AMINO, PEPTIDE)), [PROTEIN] * 12)

    def test_no_link_without_its_atoms_or_its_bond(self):
        chain = row(["ALA"] * 12, AMINO, PEPTIDE)
        for lost in ("CA", "N"):  # without its N, it is bonded by its C
            self.assertEqual(self.kinds(chain[:6] + [("QQQ", without(AMINO, lost), chain[6][2])] + chain[7:])[6], LIGAND)
        # Bonded to one that is no amino acid, and to none.
        self.assertEqual(self.kinds([("ACE", without(AMINO, "N"), 0.0), ("QQQ", AMINO, PEPTIDE)], chain=""), [PROTEIN, LIGAND])
        self.assertEqual(self.kinds(chain[:11] + [("QQQ", AMINO, FAR + 11 * PEPTIDE)]), [PROTEIN] * 11 + [LIGAND])
        # By other atoms: its N beside a side chain's carbon.
        side = AMINO + [("CB", "C", 1.5, -1.5)]
        self.assertEqual(self.kinds([("ALA", side, 0.0), ("QQQ", [(n, e, x + 1.5, y - 2.83) for n, e, x, y in AMINO], 0.0)], chain=""),
                         [PROTEIN, LIGAND])

    def test_any_name_in_a_strand(self):
        old = [(name.replace("'", "*"), *more) for name, *more in NUCLEOTIDE]
        for atoms in (NUCLEOTIDE, old):
            chain = row(["G"] * 6 + ["PSU"] + ["C"] * 5, atoms, STRAND)
            self.assertEqual(self.kinds(chain), [NUCLEIC] * 12)
            self.assertEqual(self.kinds(chain[:6] + chain[7:] + [chain[6]]), [NUCLEIC] * 12)
            self.assertEqual(self.kinds([("ATP", atoms, 0.0)]), [LIGAND])
        chain[6] = ("PSU", without(old, "C1*"), chain[6][2])
        self.assertEqual(self.kinds(chain), [NUCLEIC] * 6 + [LIGAND] + [NUCLEIC] * 5)


class ShortChainTest(KindsCase):
    def test_a_peptide_with_an_unknown_residue_is_one_ligand(self):
        self.assertEqual(self.kinds(row(["ALA", "QQQ", "LEU"], AMINO, PEPTIDE)), [LIGAND] * 3)
        self.assertEqual(self.kinds(row(["ALA", "QQQ", "LEU"], AMINO, PEPTIDE), chain=""), [PROTEIN] * 3)

    def test_a_piece_of_rna_with_a_modified_base_is_nucleic(self):
        self.assertEqual(self.kinds(row(["G", "PSU", "C"], NUCLEOTIDE, STRAND)), [NUCLEIC] * 3)
        # What is bonded to nothing in it is a ligand; a drug alone still takes the strand with it, as before.
        self.assertEqual(self.kinds([*row(["G", "PSU", "C"], NUCLEOTIDE, STRAND), ("DRG", RING, FAR)]), [NUCLEIC] * 3 + [LIGAND])
        self.assertEqual(self.kinds([*row(["G", "C"], NUCLEOTIDE, STRAND), ("DRG", RING, FAR)]), [LIGAND] * 3)

    def test_the_caps_are_protein(self):
        cap, end = [("C", "C", 3.0, 0.0), ("O", "O", 3.0, 1.23)], [("N", "N", 0.0, 0.0)]
        chain = [("FOR", cap, 0.0), ("ALA", AMINO, PEPTIDE), ("NH2", end, 2 * PEPTIDE)]
        self.assertEqual(self.kinds(chain), [PROTEIN] * 3)

    def test_an_ion_of_an_unknown_name_makes_no_ligand_of_its_chain(self):
        self.assertEqual(self.kinds([*row(["ALA"] * 3, AMINO, PEPTIDE), ("FE", one("FE"), FAR)]), [PROTEIN] * 3 + [ION])


class AloneTest(KindsCase):
    def test_one_atom_of_a_metal_or_a_halogen(self):
        names = {"FE": "FE", "SR": "SR", "3CO": "CO", "YB": "YB", "LA": "LA", "UNX": "ZN", "HOH": "MG", "IDO": "I", "FLO": "F", "QQQ": "CL"}
        self.assertEqual(self.kinds([(name, one(element), FAR * k) for k, (name, element) in enumerate(names.items())]), [ION] * len(names))

    def test_no_ion(self):
        for name in ("XE", "KR", "AR"):
            self.assertEqual(self.kinds([(name, one(name), 0.0)]), [LIGAND])
        self.assertEqual(self.kinds([("FES", [("FE1", "FE", 0.0, 0.0), ("S1", "S", 2.2, 0.0)], 0.0)]), [LIGAND])
        self.assertEqual(self.kinds([("CLA", RING, 0.0)]), [LIGAND])

    def test_a_water_has_no_carbon(self):
        light = [("O", "O", 0.0, 0.0), ("H1", "H", 0.96, 0.0)]
        heavy = [("O", "O", 0.0, 0.0), ("D1", "D", 0.96, 0.0)]
        names = ["HOH", "DOD", "TIP4", "TIP5", "TP4", "TP5", "SPCE", "OPC3", "SPC", "OPC", "T3P", "TP3", "SOL"]
        for atoms in (one("O"), light, heavy):
            self.assertEqual(self.kinds(apart(names, atoms)), [WATER] * len(names))
        for name in ("SPC", "OPC", "T3P", "TP3", "SOL"):
            self.assertEqual(self.kinds([(name, RING, 0.0)]), [LIGAND])
        self.assertEqual(self.kinds([("SOL", RING, 0.0), ("SOL", light, FAR)]), [LIGAND, WATER])


class LipidNamesTest(KindsCase):
    SHORT = ["PA", "PC", "PE", "PS", "OL", "LA", "MY", "ST", "AR"]

    def test_alone_they_are_other_molecules(self):
        for name in [*self.SHORT, "SA", "DHA", "CHL", "SPM"]:
            self.assertEqual(self.kinds([(name, RING, 0.0)]), [LIGAND], name)
        self.assertEqual(self.kinds([("CHL1", RING, 0.0), ("POPC", RING, FAR)]), [LIPID] * 2)

    def test_bonded_to_another(self):
        tail: Atoms = [(f"C{k}", "C", 1.5 * k, 0.0) for k in range(1, 10)]  # the next residue's first is 1.5 Å after its last
        parts = row(["PA", "PC", "OL"], tail, 13.5)
        self.assertEqual(self.kinds(parts), [LIPID] * 3)
        self.assertEqual(self.kinds([parts[0], ("QQQ", *parts[1][1:])]), [LIGAND] * 2)  # not to one of no lipid's name

    def test_as_many_as_a_membrane_has(self):
        names = [*self.SHORT, "POPC"]
        self.assertEqual(len(names), LIPID_REPEATS)
        self.assertEqual(self.kinds(apart(names, RING)), [LIPID] * LIPID_REPEATS)
        self.assertEqual(self.kinds(apart(names[:-1], RING)), [LIGAND] * (LIPID_REPEATS - 1))

    def test_an_ion_with_a_lipid_s_name_counts(self):
        residues = [*apart(["POPC"] * (LIPID_REPEATS - 2) + ["SPM"], RING), ("LA", one("LA"), FAR * LIPID_REPEATS)]
        self.assertEqual(self.kinds(residues, chain=""), [LIPID] * (LIPID_REPEATS - 1) + [ION])
        self.assertEqual(self.kinds(residues[1:], chain=""), [LIPID] * (LIPID_REPEATS - 3) + [LIGAND, ION])

    def test_never_with_a_metal(self):
        green = [*RING, ("MG", "MG", 0.7, 3.9)]
        self.assertEqual(self.kinds(apart(["CHL"] * LIPID_REPEATS, green)), [LIGAND] * LIPID_REPEATS)
        # Nor when its atoms are bonded to nothing, which is no shape to deny it.
        loose = [("MG", "MG", 0.0, 0.0), ("NA", "N", 9.0, 0.0)]
        self.assertEqual(self.kinds(apart(["CHL"] * LIPID_REPEATS, loose)), [LIGAND] * LIPID_REPEATS)


class StructureTest(unittest.TestCase):
    def structure(self, atoms: list[tuple[str, int]], residues: list[tuple[str, int]], bonds: np.ndarray) -> Structure:
        """Residues of a name and how many of the atoms, in order."""
        n, r = len(atoms), len(residues)
        s = Structure(title="x", names=np.array([a[0] for a in atoms], dtype=str), elements=np.array([a[1] for a in atoms], np.uint8),
                      residue_index=np.repeat(np.arange(r, dtype=np.int32), np.array([k for _, k in residues], dtype=int)),
                      residue_names=np.array([name for name, _ in residues], dtype=str), residue_numbers=np.arange(r, dtype=np.int32),
                      chains=np.array([""] * r, dtype=str), positions=np.zeros((n, 3), np.float32),
                      bonds=np.asarray(bonds, dtype=np.int32).reshape(-1, 2))
        s.check()
        return s

    def test_without_atoms(self):
        found = self.structure([], [], []).categories()
        self.assertEqual((found.shape, found.dtype), ((0,), np.uint8))

    def test_without_bonds(self):
        s = self.structure([("N", 7), ("CA", 6), ("C", 6)] * 3 + [("NA", 11)], [("ALA", 3), ("HYP", 3), ("PC", 3), ("NA", 1)], [])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 3 + [LIGAND] * 6 + [ION])

    def test_the_file_s_own_bonds(self):
        # As a topology: the residues are linked whatever their places.
        s = self.structure([("N", 7), ("CA", 6), ("C", 6)] * 2, [("HYP", 3), ("ALA", 3)], [(0, 1), (1, 2), (3, 4), (4, 5), (0, 5)])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 6)

    def test_an_element_of_no_table(self):
        self.assertEqual(self.structure([("U", 92)], [("IUM", 1)], []).categories().tolist(), [LIGAND])

    def test_the_cost_of_a_membrane_in_parts(self):
        lipids, waters, length = 1500, 100_000, 40
        n = 3 * lipids * length
        inside = np.arange(n - 1)
        bonds = np.concatenate([np.stack([inside, inside + 1], 1)[(inside + 1) % (3 * length) != 0],
                                n + 3 * np.arange(waters)[:, None].repeat(2, 1) + [0, 1]])
        s = self.structure([("C1", 6)] * n + [("O", 8), ("H1", 1), ("H2", 1)] * waters,
                           [("PA", length), ("PC", length), ("OL", length)] * lipids + [("OPC", 3)] * waters, bonds)
        spent = []
        for _ in range(5):
            start = time.process_time()
            found = s.categories()
            spent.append(time.process_time() - start)
        self.assertEqual((set(found[:n].tolist()), set(found[n:].tolist())), ({LIPID}, {WATER}))
        self.assertLess(min(spent), 0.2)


if __name__ == "__main__":
    unittest.main()
