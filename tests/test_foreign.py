"""Files as other programs write them: MOL2 types and residue names, mmCIF of several data blocks, points that are no atom,
and Molden files whose coefficients carry their norms or that ORCA wrote. All are written here."""
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

from helpers import write_parm7, write_rst7
from vitrall import formats, scene
from vitrall.elements import NUMBER
from vitrall.readers import amber, gbw, orbitals, poses

SUGAR = "P C1' C3' C4' O3'"
WATER = [("O", (0, 0, 0)), ("H1", (.9572, 0, 0)), ("H2", (-.24, .9266, 0)), ("EPW", (.0977, .1254, 0))]


class Written(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.dir = Path(home.name)

    def write(self, name: str, text: str) -> Path:
        path = self.dir / name
        path.write_text(text)
        return path

    def load(self, name: str, text: str):
        return formats.load(self.write(name, text))


def mol2(residues, bonds=(), title: str = "made") -> str:
    """A molecule: residues, (name, [(atom's name, its type, (x, y, z))]), numbered from 1 by their ids."""
    atoms = [(k, name, *atom) for k, (name, own) in enumerate(residues, 1) for atom in own]
    out = ["@<TRIPOS>MOLECULE", title, f"{len(atoms)} {len(bonds)} {len(residues)}", "SMALL", "USER_CHARGES", "@<TRIPOS>ATOM"]
    out += [f"{i} {atom} {x} {y} {z} {kind} {k} {name} 0.0" for i, (k, name, atom, kind, (x, y, z)) in enumerate(atoms, 1)]
    out += ["@<TRIPOS>BOND", *(f"{k} {i + 1} {j + 1} 1" for k, (i, j) in enumerate(bonds, 1))]
    return "\n".join(out) + "\n"


class Mol2TypesTest(Written):
    def elements(self, **residues: str) -> list[int]:
        """The elements of a molecule: residues by name, each atom 'NAME TYPE', between commas."""
        own = [(name.replace("_", "+"), [(*atom.split(), (3 * i, 0, 0)) for i, atom in enumerate(atoms.split(","))])
               for name, atoms in residues.items()]
        return poses.read_poses(self.write("types.mol2", mol2(own)))[0].structure.elements.tolist()

    def expect(self, symbols: str, **residues: str) -> None:
        self.assertEqual(self.elements(**residues), [NUMBER.get(symbol.upper(), 0) if symbol != "-" else 0 for symbol in symbols.split()])

    def test_sybyl_when_some_has_a_dot_or_all_are_symbols(self):
        self.expect("C N O Ca Co Os", LIG="X1 C.ar,X2 N.pl3,X3 O.co2,X4 Ca,X5 Co.oh,X6 Os")
        self.expect("Cd Cl O Na", LIG="C1 Cd,C2 Cl,C3 O,C4 Na")
        # Not in their exact capitals, they are not all symbols: a cadmium's type is then GAFF's carbon.
        self.expect("C C", LIG="C1 cd,C2 C")
        self.expect("C O", LIG="C1 CD,O1 OS")

    def test_sybyls_names_of_no_element_in_any_capitals(self):
        self.expect("C - - - - - - -", LIG="C1 C,C2 Du,C3 ANY,C4 hal,C5 Het,C6 hev,C7 LP,C8 ep")
        self.expect("C -", LIG="C1 C.3,C2 Du.C")

    def test_what_is_no_symbol_among_sybyls_is_a_force_fields(self):
        self.expect("C Cl C N", LIG="C1 C.3,CL2 CL,C3 CL,N4 nb")

    def test_points_and_halogens(self):
        self.expect("C - - Br Br Cl Cl Cl C", LIG="C1 c3,X1 EP,X2 lp,X3 br,X4 BR,X5 cl,X6 Cl,CL7 CL,C21 CL")

    def test_the_symbol_before_a_charge(self):
        self.expect("C Na Zn Cl", LIG="C1 c3,X1 Na+,X2 Zn2+,X3 Cl-")

    def test_the_element_the_names_say_when_the_type_begins_with_it_or_the_atom_is_alone(self):
        self.expect("Fe N C", HEM="FE FE,NA NP,CHA CD")
        self.expect("C Ca Na", GLU="CD CO", CA="CA C0", SOD="SOD IP")

    def test_the_first_letter_of_a_type(self):
        self.expect("H C N O F P S I", LIG="X1 hc,X2 c3,X3 na,X4 os,X5 f,X6 pb,X7 ss,X8 i")
        self.expect("C B", LIG="X1 ca,X2 Bz")

    def test_what_the_names_say_for_opls_and_for_what_is_left(self):
        self.expect("N C H S O", CYS="N opls_238,CA opls_224,HA opls_140,SG opls_200,O opls_236")
        self.expect("C N", LIG="C1 6C,N1 2x")

    def test_each_molecule_by_its_own(self):
        both = mol2([("LIG", [("X1", "Cd", (0, 0, 0))])]) + mol2([("LIG", [("C1", "cd", (0, 0, 0)), ("C2", "c3", (1.5, 0, 0))])])
        read = poses.read_poses(self.write("two.mol2", both))
        self.assertEqual([pose.structure.elements.tolist() for pose in read], [[48], [6, 6]])


class Mol2ResiduesTest(Written):
    def named(self, *residues: tuple[str, str], numbers_from: int = 1) -> list[tuple[str, int, str]]:
        own = [(name, [(atom, atom.lstrip("0123456789")[0], (4 * i, 0, 0)) for i, atom in enumerate(atoms.split())]) for name, atoms in residues]
        s = self.load("names.mol2", mol2(own))
        codes = s.insertions.tolist() if s.insertions is not None else [""] * len(own)
        return list(zip(s.residue_names.tolist(), s.residue_numbers.tolist(), codes, strict=True))

    def test_a_number_with_its_code_and_its_sign(self):
        self.assertEqual(self.named(("ASN1", "N CA C"), ("GLY184A", "N CA C"), ("GLY-1", "N CA C"), ("HOH401", "O"), ("TIP3401", "OH2 H1 H2"),
                                    ("Cl-402", "Cl"), ("DA12", SUGAR)),
                         [("ASN", 1, ""), ("GLY", 184, "A"), ("GLY", -1, ""), ("HOH", 401, ""), ("TIP3", 401, ""), ("Cl-", 402, ""), ("DA", 12, "")])

    def test_what_kinds_does_not_know_before_them_stays(self):
        # An ion's name with several atoms, a nucleotide of one letter, and one of two without its C1', are not known.
        self.assertEqual(self.named(("ALA7", "N CA C"), ("LIG1", "C1 C2"), ("B12", "CO N1"), ("A23", SUGAR), ("CO3901", "C O1 O2 O3"), ("DA99", "C1 C2")),
                         [("ALA", 7, ""), ("LIG1", 2, ""), ("B12", 3, ""), ("A23", 4, ""), ("CO3901", 5, ""), ("DA99", 6, "")])

    def test_what_may_be_a_whole_name_stays_unless_another_that_may_not_is_split(self):
        whole = [("DC3", SUGAR), ("DG1", SUGAR), ("NA5", "NA"), ("NH2", "N"), ("ALA", "N CA C")]
        self.assertEqual(self.named(*whole), [(name, k, "") for k, (name, _) in enumerate(whole, 1)])
        self.assertEqual(self.named(*whole, ("GLY9", "N CA C")),
                         [("DC", 3, ""), ("DG", 1, ""), ("NA", 5, ""), ("NH2", 4, ""), ("ALA", 5, ""), ("GLY", 9, "")])
        # A name longer than three that is not split tells nothing.
        self.assertEqual(self.named(*whole[:1], ("UNL1", "C1 C2")), [("DC3", 1, ""), ("UNL1", 2, "")])

    def test_a_molecule_with_a_carbon_is_no_water(self):
        self.assertEqual(self.named(("SOL1", "C1 O1"), ("SOL2", "O H1 H2")), [("SOL1", 1, ""), ("SOL", 2, "")])

    def test_a_number_that_is_0_or_begins_with_it(self):
        self.assertEqual(self.named(("TP40", "O H1 H2"), ("TP4001", "O H1 H2"), ("TP41", "O H1 H2"), ("HOH0", "O"), ("NH20", "N")),
                         [("TP4", 0, ""), ("TP4", 1, ""), ("TP4", 1, ""), ("HOH", 0, ""), ("NH2", 0, "")])
        # Not when a shorter name is known, nor of an ion: the 201 of an iron called FE.
        self.assertEqual(self.named(("OPC301", "O H1 H2"), ("TIP401", "O H1 H2"), ("FE201", "FE")), [("OPC", 301, ""), ("TIP", 401, ""), ("FE201", 3, "")])
        water = [("O", "O.3", (0, 0, 0)), ("H1", "H", (.9572, 0, 0)), ("H2", "H", (-.24, .9266, 0)), ("MW", "Du", (.0977, .1254, 0))]
        self.assertEqual(self.load("x.mol2", mol2([("TP40", water)])).points.tolist(), [False] * 3 + [True])

    def apart(self, *runs: tuple[int, str, str], bonds=()):
        """A molecule of runs of atoms: a substructure's id, its name, and its atoms, of the element they begin with but MW."""
        atoms = [(number, name, atom) for number, name, own in runs for atom in own.split()]
        rows = [f"{i} {atom} {3 * i} 0 0 {'Du' if atom == 'MW' else atom[0] + '.x'} {number} {name}" for i, (number, name, atom) in enumerate(atoms, 1)]
        links = [f"{k} {i + 1} {j + 1} 1" for k, (i, j) in enumerate(bonds, 1)]
        return self.load("apart.mol2", "\n".join(["@<TRIPOS>MOLECULE", "apart", "@<TRIPOS>ATOM", *rows, "@<TRIPOS>BOND", *links]) + "\n")

    def told(self, s) -> list[tuple[str, int]]:
        return list(zip(s.residue_names.tolist(), s.residue_numbers.tolist(), strict=True))

    def test_atoms_written_after_the_rest_are_of_their_substructure(self):
        s = self.apart((1, "DA12", "C1' C2'"), (2, "DC13", "C1' C2'"), (1, "DA12", "H1'"), (2, "DC13", "H1'"))
        self.assertEqual((self.told(s), s.residue_index.tolist()), ([("DA", 12), ("DC", 13)], [0, 0, 1, 1, 0, 1]))
        # A nucleotide is told by its C1', though it comes later.
        s = self.apart((1, "DA12", "P"), (2, "GLY13", "N"), (1, "DA12", "C1'"))
        self.assertEqual((self.told(s), s.residue_index.tolist()), ([("DA", 12), ("GLY", 13)], [0, 1, 0]))

    def test_a_waters_points_written_after_the_rest(self):
        s = self.apart((1, "WAT", "O H1 H2"), (2, "WAT", "O H1 H2"), (1, "WAT", "MW"), (2, "WAT", "MW"), bonds=[(0, 1), (0, 2), (3, 4), (3, 5)])
        self.assertEqual((s.residue_index.tolist(), s.points.tolist()), ([0, 0, 0, 1, 1, 1, 0, 1], [False] * 6 + [True] * 2))
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2], [0, 6], [3, 4], [3, 5], [3, 7]])
        self.assertEqual((scene.decode(scene.encode(s))[1]["radii"] == 0).tolist(), s.points.tolist())

    def test_the_residues_of_two_chains_with_the_same_id_and_name_are_two(self):
        # Open Babel's ids are the residues' numbers; the two cysteines are bonded, and their hydrogens, all called H, come last.
        chain = [(16, "CYS16", "N CA SG"), (17, "GLY17", "N CA")]
        s = self.apart(*chain, *chain, (16, "CYS16", "H H H"), (17, "GLY17", "H"), bonds=[(2, 7), (0, 10), (5, 11), (0, 12), (8, 13)])
        self.assertEqual(self.told(s), [("CYS", 16), ("GLY", 17)] * 2)
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 0, 2, 0, 3])
        # Hydrogens with a name that the residue has already are its own by their bonds.
        s = self.apart((1, "GLY1", "N H CA"), (2, "GLY2", "N H CA"), (1, "GLY1", "H H"), (2, "GLY2", "H"), bonds=[(2, 6), (2, 7), (5, 8)])
        self.assertEqual(s.residue_index.tolist(), [0, 0, 0, 1, 1, 1, 0, 0, 1])


TAGS = ("group_PDB type_symbol label_atom_id label_alt_id label_comp_id label_asym_id label_seq_id pdbx_PDB_ins_code Cartn_x Cartn_y Cartn_z "
        "occupancy auth_seq_id auth_asym_id pdbx_PDB_model_num").split()


def row(name: str, residue: str, number: int, x, symbol: str = "C", alt: str = ".", chain: str = "A", model: int = 1, occupancy: float = 1.0) -> str:
    return f"ATOM {symbol} {name} {alt} {residue} {chain} {number} ? {x} 0 0 {occupancy} {number} {chain} {model}"


def block(name: str, rows, *more: str) -> str:
    return "\n".join([f"data_{name}", *more, "loop_", *(f"_atom_site.{tag}" for tag in TAGS), *rows, "#"]) + "\n"


def link(first: tuple[str, str, int], second: tuple[str, str, int]) -> str:
    """A row of _struct_conn between two atoms, (name, residue, number) of chain A."""
    ends = [(f"_struct_conn.ptnr{p}_{tag}", value) for p, (name, residue, number) in enumerate((first, second), 1)
            for tag, value in (("auth_asym_id", "A"), ("auth_seq_id", number), ("label_comp_id", residue), ("label_atom_id", name))]
    return "\n".join(f"{tag} {value}" for tag, value in [("_struct_conn.conn_type_id", "metalc"), *ends])


def cell(a: float) -> str:
    return "\n".join(f"_cell.{tag} {v}" for tag, v in zip(("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"),
                                                         (a, 50, 60, 90, 90, 90)))


class MmcifBlocksTest(Written):
    LIGAND = [row("C1", "BEN", 1, 0), row("C2", "BEN", 1, 1.5)]
    PROTEIN = [row("CA", "GLY", 5, 20), row("C", "GLY", 5, 21.5)]

    def blocks(self, *texts: str):
        return self.load("blocks.cif", "".join(texts))

    def test_one_structure_in_the_files_order_with_the_first_ones_title_and_cell(self):
        about = "data_about\n_struct.title 'no atoms here'\n_cell.length_a 9\n#\n"
        s = self.blocks(about, block("lig", self.LIGAND, "_struct.title 'the ligand'", cell(41)),
                        block("pro", self.PROTEIN, "_struct.title 'the protein'", cell(42)))
        self.assertEqual((s.title, round(float(s.box[0]))), ("the ligand", 41))
        self.assertEqual(s.names.tolist(), ["C1", "C2", "CA", "C"])
        self.assertEqual(s.bonds.tolist(), [[0, 1], [2, 3]])
        self.assertNotIn("models", {k for k, v in s.extra.items() if k == "models" and v > 1})
        # Without a title nor a cell in the first, the others' are not taken.
        s = self.blocks(block("lig", self.LIGAND), block("pro", self.PROTEIN, "_struct.title 'the protein'", cell(42)))
        self.assertEqual((s.title, s.box), ("lig", None))

    def test_a_block_with_an_atom_already_read_is_another_state(self):
        moved = [row("C1", "BEN", 1, 9), row("C7", "BEN", 1, 10.5)]  # one atom of it is enough
        s = self.blocks(block("lig", self.LIGAND), block("pro", self.PROTEIN), block("again", moved))
        self.assertEqual((s.positions[:, 0].tolist(), s.extra["models"]), ([0, 1.5, 20, 21.5], 2))
        # Another chain, number, residue or name is another atom.
        for other in (row("C1", "BEN", 1, 9, chain="B"), row("C1", "BEN", 2, 9), row("C1", "BEZ", 1, 9), row("C3", "BEN", 1, 9)):
            self.assertEqual(self.blocks(block("lig", self.LIGAND), block("other", [other])).atom_count, 3)

    def test_the_models_are_the_most_of_a_block_read_and_those_of_the_blocks_not_read(self):
        def models(rows, k: int) -> list[str]:
            return [text[:-1] + str(m) for m in range(1, k + 1) for text in rows]
        s = self.blocks(block("lig", models(self.LIGAND, 2)), block("pro", models(self.PROTEIN, 3)), block("more", models(self.LIGAND, 4)))
        self.assertEqual((s.atom_count, s.extra["models"]), (4, 7))

    def test_each_blocks_locations_and_links_are_its_own(self):
        site = [row("CA", "CA", 7, 40, "CA"), row("O", "HOH", 8, 42.4, "O")]
        bridge = link(("CA", "CA", 7), ("O", "HOH", 8))
        s = self.blocks(block("lig", self.LIGAND), block("site", site, bridge))
        self.assertEqual(s.coordination.tolist(), [[2, 3]])
        self.assertIsNone(self.blocks(block("lig", self.LIGAND, bridge), block("site", site)).coordination)
        halves = [row("CB", "SER", 9, 60 + k, alt=alt, occupancy=q) for k, (alt, q) in enumerate((("A", 0.4), ("B", 0.6)))]
        others = [row("CB", "SER", 10, 70 + k, alt=alt, occupancy=q) for k, (alt, q) in enumerate((("A", 0.7), ("B", 0.3)))]
        s = self.blocks(block("one", halves), block("two", others))
        self.assertEqual((s.positions[:, 0].tolist(), s.extra["elsewhere"]), ([61, 70], 2))

    def test_what_cannot_be_read_adds_up_and_is_judged_on_all_together(self):
        spoilt = [row("CA", "GLY", 5, "?"), row("C", "GLY", 5, 21.5), row("O", "GLY", 5, "?", "O")]
        first = block("lig", self.LIGAND + [row("C3", "BEN", 1, "?"), row("C4", "BEN", 1, 4.5)])
        text = first + block("pro", spoilt)
        s = self.load("spoilt.cif", text)
        lines = text.splitlines()
        self.assertEqual((s.atom_count, s.extra["unread"]), (4, [3, next(k for k, line in enumerate(lines, 1) if " ? ? 0 0 " in line)]))
        # The first line is counted in the file, though it is of the second block.
        text = block("lig", self.LIGAND) + block("pro", spoilt[:2])
        self.assertEqual(self.load("spoilt.cif", text).extra["unread"], [1, text[:text.index(" ? ? 0 0 ")].count("\n") + 1])
        with self.assertRaisesRegex(ValueError, r"2 of its 3 atoms cannot be read, the first on line 18"):
            self.blocks(block("pro", spoilt))
        with self.assertRaisesRegex(ValueError, r"4 of its 7 atoms cannot be read, the first on line 20"):
            self.blocks(block("lig", self.LIGAND + [row("C3", "BEN", 1, "?")]), block("pro", [*spoilt, row("N", "GLY", 5, "?", "N")]))

    def test_rows_cut_short_are_their_blocks(self):
        text = block("lig", self.LIGAND) + block("pro", [*self.PROTEIN, "ATOM O O . GLY A 5"])
        s = self.load("short.cif", text)
        self.assertEqual((s.names.tolist(), s.extra["unread"]), (["C1", "C2", "CA", "C"], [1, len(text.splitlines()) - 1]))


class PointsTest(Written):
    """A water of four points, its hydrogens linked, a chlorine with its lone pair, and hydrogen."""
    ATOMS = [("O", 8, 16.0, 0), ("H1", 1, 3.024, 0), ("H2", 1, 3.024, 0), ("EPW", 0, 0.0, 0),
             ("C1", 6, 12.01, 0), ("CL1", 17, 35.45, 0), ("LP1", 0, 0.0, 0), ("H1", 1, 1.008, 0), ("H2", 1, 1.008, 0)]
    AT = np.array([*(xyz for _, xyz in WATER), (8.26, 0, 0), (10, 0, 0), (11.64, 0, 0), (20, 0, 0), (20.74, 0, 0)])
    RESIDUES = [("WAT", 0), ("LIG", 4), ("HYD", 7)]
    POINTS = [False, False, False, True, False, False, True, False, False]
    BONDS = [[0, 1], [0, 2], [0, 3], [4, 5], [5, 6], [7, 8]]

    def topology(self, missing: int | None = 0):
        atoms = [(name, z or missing or 0, mass, q) for name, z, mass, q in self.ATOMS]
        write_parm7(self.dir / "x.parm7", atoms, self.RESIDUES, [(0, 1), (0, 2), (1, 2), (7, 8)], [(0, 3), (4, 5), (5, 6)], missing is not None)
        write_rst7(self.dir / "x.rst7", self.AT)
        return amber.load(self.dir / "x.parm7", self.dir / "x.rst7")

    def test_a_topologys_atoms_with_no_number_and_no_mass(self):
        for missing in (0, -1, None):
            s = self.topology(missing)
            self.assertEqual(s.points.tolist(), self.POINTS)
            self.assertEqual(s.elements.tolist(), [z for _, z, *_ in self.ATOMS])
            self.assertEqual(s.bonds.tolist(), self.BONDS)

    def test_an_atom_with_a_mass_or_a_number_is_one(self):
        light = [("H1", 0, 1.008, 0), ("H2", 1, 0.0, 0), ("XX", 0, 0.49, 0), ("H3", 0, 0.5, 0)]
        write_parm7(self.dir / "x.parm7", light, [("LIG", 0)], [], [])
        s = amber.read_parm7(self.dir / "x.parm7")
        self.assertEqual((s.elements.tolist()[:3], s.points.tolist()), ([1, 1, 0], [False, False, True, False]))

    def test_none_is_none(self):
        write_parm7(self.dir / "x.parm7", self.ATOMS[:3], [("WAT", 0)], [(0, 1), (0, 2), (1, 2)], [])
        s = amber.read_parm7(self.dir / "x.parm7")
        self.assertIsNone(s.points)
        self.assertEqual(s.bonds.tolist(), [[0, 1], [0, 2]])

    def test_a_radius_of_0_in_the_scene_and_in_its_copies(self):
        s = self.topology()
        for structure, points in ((s, self.POINTS), (scene.tile(s, 2, 1), self.POINTS * 2)):
            _, arrays = scene.decode(scene.encode(structure))
            self.assertEqual((arrays["radii"] == 0).tolist(), points)

    def test_a_mol2s_points_and_a_water_bonded_as_it_is_whatever_the_file_says(self):
        water = [("O", "OW"), ("H1", "HW"), ("H2", "HW"), ("EPW", "ep")]
        own = [("WAT", [(name, kind, at) for (name, kind), (_, at) in zip(water, WATER)]),
               ("LIG", [("C1", "c3", (8.26, 0, 0)), ("X1", "LP", (10, 0, 0)), ("X2", "Du", (15, 0, 0))])]
        s = self.load("x.mol2", mol2(own, [(0, 1), (0, 2), (1, 2), (1, 3), (2, 3), (4, 5)]))
        self.assertEqual((s.points.tolist(), s.bonds.tolist()), ([False, False, False, True, False, True, False], [[0, 1], [0, 2], [0, 3], [4, 5]]))
        # Another type of no element is an atom, as an X is.
        s = self.load("x.mol2", mol2([("LIG", [("C1", "C.3", (0, 0, 0)), ("X1", "Du", (1.5, 0, 0))])]))
        self.assertIsNone(s.points)

    def pdb(self, *atoms) -> str:
        """HETATM records: (name, residue, number, (x, y, z), symbol)."""
        return "".join(f"HETATM{k:5d}  {name:<4}{residue:>3} A{number:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00          {symbol:>2}\n"
                       for k, (name, residue, number, (x, y, z), symbol) in enumerate(atoms, 1)) + "END\n"

    def test_a_waters_atoms_of_no_element_in_any_file(self):
        water = [(name, "HOH", 1, xyz, "" if name == "EPW" else name[0]) for name, xyz in WATER]
        # Beside another water's hydrogen, nearer to it than bonds are long, and of two points, each to its oxygen.
        five = [("O", "HOH", 2, (0, 5, 0), "O"), ("LP1", "HOH", 2, (0, 5.4, .5), "X"), ("LP2", "HOH", 2, (0, 5.4, -.5), "X")]
        s = self.load("x.pdb", self.pdb(*water, *five))
        self.assertEqual((s.points.tolist(), s.bonds.tolist()), ([False] * 3 + [True, False, True, True], [[0, 1], [0, 2], [0, 3], [4, 5], [4, 6]]))
        rows = [f"HETATM {'X' if name == 'EPW' else name[0]} {name} . HOH A . ? {x} {y} {z} 1 1 A 1" for name, (x, y, z) in WATER]
        s = self.load("x.cif", block("water", rows))
        self.assertEqual((s.points.tolist(), s.bonds.tolist()), ([False] * 3 + [True], [[0, 1], [0, 2], [0, 3]]))

    def test_the_first_oxygen_of_its_residue_has_the_point(self):
        own = [("HOH", [("EP", "EP", (.1, 0, 0)), ("O1", "O.3", (0, 0, 0)), ("O2", "O.3", (.3, 0, 0))])]
        self.assertEqual(self.load("x.mol2", mol2(own, [(0, 2)])).bonds.tolist(), [[0, 1]])

    def test_an_unknown_atom_alone_in_a_water_or_elsewhere_is_an_atom(self):
        s = self.load("x.pdb", self.pdb(("X1", "HOH", 1, (0, 0, 0), "X"), ("UNK", "UNX", 2, (9, 0, 0), "X"), ("C1", "LIG", 3, (20, 0, 0), "C"),
                                        ("X1", "LIG", 3, (21.5, 0, 0), "X")))
        self.assertIsNone(s.points)
        self.assertTrue((scene.decode(scene.encode(s))[1]["radii"] > 0).all())

    def test_hydrogens_of_a_water_are_not_bonded_and_those_of_h2_are(self):
        close = [("O", "HOH", 1, (0, 0, 0), "O"), ("H1", "HOH", 1, (.7, .4, 0), "H"), ("H2", "HOH", 1, (.7, -.4, 0), "H"),
                 ("H1", "HYD", 2, (9, 0, 0), "H"), ("H2", "HYD", 2, (9.74, 0, 0), "H")]
        self.assertEqual(self.load("x.pdb", self.pdb(*close)).bonds.tolist(), [[0, 1], [0, 2], [3, 4]])


SHELLS = {0: ([40.0, 7.0, 1.3], [.2, .5, .5]), 1: ([9.0, 2.0, .5], [.2, .5, .5]), 2: ([3.0, .7], [.5, .7]), 3: ([2.5, .6], [.4, .8]),
          4: ([2.0, .9], [.6, .5])}
TITLE = "Molden file created by orca_2mkl for BaseName=made"


def normal(l: int, a, d) -> np.ndarray:
    """The contraction of norm one."""
    a, d = np.array(a), np.array(d)
    return d / math.sqrt(d @ (2 * np.sqrt(np.outer(a, a)) / np.add.outer(a, a)) ** (l + 1.5) @ d)


def carrying(l: int, a, d) -> np.ndarray:
    """Its coefficients with the norm of each primitive, that of x, xy, xyz or xxyz times the Gaussian, as ORCA writes them."""
    a = np.array(a)
    return d * (2 * a / math.pi) ** .75 * (4 * a) ** (l / 2) / (math.sqrt(3) if l == 4 else 1)


class MoldenTest(Written):
    def molden(self, title: str, shells: dict, spherical: bool = True) -> orbitals.Wavefunction:
        """An orbital for each function, 1 of it alone."""
        size = sum(2 * l + 1 if spherical or l < 2 else (l + 1) * (l + 2) // 2 for l in shells)
        gto = [line for l, (a, d) in shells.items() for line in (f"{'spdfg'[l]} {len(a)} 1.0", *(f"{e:.12g} {c:.14g}" for e, c in zip(a, d)))]
        text = ["[Molden Format]", "[Title]", title, "[Atoms] AU", "Ar 1 18 0 0 0", "[GTO]", "1 0", *gto, "", *(["[5D7F]", "[9G]"] if spherical else []),
                "[MO]", *(f"Ene= {k}\nSpin= Alpha\nOccup= 0\n{k + 1} 1.0" for k in range(size))]
        return orbitals.read_molden(self.write("made.molden", "\n".join(text) + "\n"))

    def signs(self, wave: orbitals.Wavefunction) -> list[float]:
        return [float(orbital.coefficients[k]) for k, orbital in enumerate(wave.orbitals)]

    def expect_shapes(self, wave: orbitals.Wavefunction, true: dict) -> None:
        for shell in wave.shells:
            ratio = shell.coefficients / np.array(true[shell.l])
            np.testing.assert_allclose(ratio, ratio[0], rtol=1e-9, err_msg=f"shell {'spdfg'[shell.l]}")

    def test_the_norms_are_told_by_the_shells_whatever_the_title(self):
        true = {l: normal(l, a, d) for l, (a, d) in SHELLS.items()}
        for title in ("made", TITLE):
            self.expect_shapes(self.molden(title, {l: (a, true[l]) for l, (a, _) in SHELLS.items()}), true)
            self.expect_shapes(self.molden(title, {l: (a, carrying(l, a, true[l])) for l, (a, _) in SHELLS.items()}), true)

    def test_the_whole_file_is_read_one_way(self):
        # A contraction of no norm one, which alone would be taken for one that carries the norms, with others that are.
        loose = ([3.0, 1.9], [.544, .643])
        true = {l: normal(l, a, d) for l, (a, d) in SHELLS.items()} | {0: np.array(loose[1])}
        shells = {l: (a, true[l]) for l, (a, _) in SHELLS.items()} | {0: loose}
        self.expect_shapes(self.molden("made", shells), true)
        alone = self.molden("made", {0: loose}).shells[0].coefficients
        self.assertGreater(abs(alone[0] / alone[1] - loose[1][0] / loose[1][1]), 1e-3)

    def test_the_signs_are_turned_by_the_title_in_any_capitals_whatever_the_norms(self):
        turned = [1] * 9 + [1] * 5 + [-1] * 2 + [1] * 5 + [-1] * 4
        true = {l: normal(l, a, d) for l, (a, d) in SHELLS.items()}
        for shells in ({l: (a, true[l]) for l, (a, _) in SHELLS.items()}, {l: (a, carrying(l, a, true[l])) for l, (a, _) in SHELLS.items()}):
            for title, signs in ((TITLE, turned), (TITLE.upper(), turned), ("by ORCA, not by its converter", [1] * 25)):
                self.assertEqual(self.signs(self.molden(title, shells)), signs)
        # Cartesian functions have no m.
        self.assertEqual(self.signs(self.molden(TITLE, {3: (SHELLS[3][0], true[3])}, spherical=False)), [1] * 10)

    def test_a_gbw_undoes_them_with_the_same_two_functions(self):
        self.assertIs(gbw.without_norms, orbitals.without_norms)
        self.assertIs(gbw.orca_signs, orbitals.orca_signs)
        self.assertEqual([orbitals.orca_signs(l) for l in range(5)], [[1], [1] * 3, [1] * 5, [1] * 5 + [-1] * 2, [1] * 5 + [-1] * 4])


if __name__ == "__main__":
    unittest.main()
