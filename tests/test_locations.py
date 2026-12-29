"""One residue in one place: the alternate locations of PDB and mmCIF, read by one rule, on the same small files in both."""
import tempfile
import unittest
from pathlib import Path

import numpy as np
from test_poses import MOL2, v2000_atom, v2000_counts

from vitrall import formats, scene

ENTRIES = Path(__file__).parent / "data" / "pdb"
TAGS = ("group_PDB", "type_symbol", "label_atom_id", "label_alt_id", "label_comp_id", "auth_asym_id", "auth_seq_id",
        "pdbx_PDB_ins_code", "Cartn_x", "Cartn_y", "Cartn_z")


def atom(name: str, location: str, residue: str, number: int, occupancy: float | None = 1.0, insertion: str = "",
         chain: str = "A") -> tuple:
    return name, location, residue, number, occupancy, insertion, chain


def element(name: str) -> str:
    return "CL" if name == "CL" else name[0]


def as_pdb(atoms: list[tuple], at: list[tuple] | None = None) -> str:
    """The atoms, where `at` says or 3 Å apart along x, in the order given; an occupancy of None is left blank."""
    lines = []
    for k, (name, location, residue, number, occupancy, insertion, chain) in enumerate(atoms):
        share = " " * 6 if occupancy is None else f"{occupancy:6.2f}"
        x, y, z = at[k] if at else (3.0 * k, 0.0, 0.0)
        named = f"{location}{residue:>3}"  # a four-letter name without location starts in column 17
        lines.append(f"ATOM  {k + 1:>5}  {name:<3}{named:>4} {chain or ' '}{number:>4}{insertion or ' '}   "
                     f"{x:8.3f}{y:8.3f}{z:8.3f}{share}{(99.0 - k) % 100:6.2f}          {element(name):>2}")
    return "\n".join([*lines, "END", ""])


def as_cif(atoms: list[tuple], occupancies: bool = True, at: list[tuple] | None = None) -> str:
    """The same atoms; without the column of the occupancies when not asked for."""
    lines = ["data_small", "loop_", *(f"_atom_site.{tag}" for tag in TAGS), "_atom_site.B_iso_or_equiv"]
    lines += ["_atom_site.occupancy"] if occupancies else []
    for k, (name, location, residue, number, occupancy, insertion, chain) in enumerate(atoms):
        share = [] if not occupancies else ["?" if occupancy is None else f"{occupancy:.2f}"]
        x, y, z = at[k] if at else (3.0 * k, 0.0, 0.0)
        lines.append(" ".join(["ATOM", element(name), name, location or ".", residue, chain or ".", str(number), insertion or "?",
                               f"{x:.3f}", f"{y:.3f}", f"{z:.3f}", f"{(99.0 - k) % 100:.2f}", *share]))
    return "\n".join([*lines, ""])


class LocationsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def read(self, name: str, text: str):
        path = self.dir / name
        path.write_text(text)
        return formats.load(path)

    def reads(self, atoms: list[tuple], kept: list[int], residues: list[str], texts=None) -> None:
        """The files of these atoms are read as the atoms `kept`, in order, of these residues, and say how many are not."""
        for name, text in texts or (("a.pdb", as_pdb(atoms)), ("a.cif", as_cif(atoms))):
            with self.subTest(name):
                s = self.read(name, text)
                self.assertEqual(np.rint(s.positions[:, 0] / 3).astype(int).tolist(), kept)
                self.assertEqual(s.names.tolist(), [atoms[k][0] for k in kept])
                self.assertEqual(s.residue_names.tolist(), residues)
                header, _ = scene.decode(scene.encode(s))
                self.assertEqual(header.get("elsewhere"), len(atoms) - len(kept) or None)

    def test_the_most_occupied_is_read_with_what_has_no_location(self):
        self.reads([atom("N", "", "SER", 5), atom("CB", "A", "SER", 5, 0.3), atom("CB", "B", "SER", 5, 0.7),
                    atom("OG", "A", "SER", 5, 0.3), atom("OG", "B", "SER", 5, 0.7)], [0, 2, 4], ["SER"])

    def test_the_mean_of_the_place_decides_not_an_atom(self):
        # B has the most occupied atom, and A the higher mean: 0.55 to 0.5.
        self.reads([atom("CB", "A", "SER", 5, 0.5), atom("CB", "B", "SER", 5, 0.8), atom("OG", "A", "SER", 5, 0.6),
                    atom("OG", "B", "SER", 5, 0.2)], [0, 2], ["SER"])

    def test_the_first_of_the_file_among_equals(self):
        self.reads([atom("CB", "B", "SER", 5, 0.5), atom("CB", "A", "SER", 5, 0.5)], [0], ["SER"])
        # Three of 0.1 have the mean of one of 0.1, whatever the rounding of their sum.
        self.reads([atom("N", "A", "SER", 5, 0.1), atom("N", "B", "SER", 5, 0.1), atom("CA", "B", "SER", 5, 0.1),
                    atom("CB", "B", "SER", 5, 0.1)], [0, 2, 3], ["SER"])

    def test_without_occupancies_all_are_one(self):
        atoms = [atom("CB", "A", "SER", 5, None), atom("CB", "B", "SER", 5, None), atom("OG", "B", "SER", 5, None)]
        self.reads(atoms, [0, 2], ["SER"])
        self.reads(atoms, [0, 2], ["SER"], [("none.cif", as_cif(atoms, occupancies=False))])
        # One that has none counts as 1 beside one that has.
        self.reads([atom("CB", "A", "SER", 5, 0.9), atom("CB", "B", "SER", 5, None)], [1], ["SER"])

    def test_atoms_that_only_other_locations_have_come_from_the_most_occupied(self):
        self.reads([atom("CB", "A", "SER", 5, 0.5), atom("CB", "B", "SER", 5, 0.2), atom("CB", "C", "SER", 5, 0.3),
                    atom("OG", "B", "SER", 5, 0.2), atom("OG", "C", "SER", 5, 0.3), atom("HG", "B", "SER", 5, 0.2)],
                   [0, 4, 5], ["SER"])

    def test_two_residues_in_a_place_the_most_occupied_whole(self):
        def place(pro: float, ser: float) -> list[tuple]:
            return [atom("N", "A", "PRO", 22, pro), atom("CA", "A", "PRO", 22, pro), atom("CD", "A", "PRO", 22, pro),
                    atom("N", "B", "SER", 22, ser), atom("CA", "B", "SER", 22, ser), atom("OG", "B", "SER", 22, ser),
                    atom("N", "", "GLY", 23)]
        self.reads(place(0.6, 0.4), [0, 1, 2, 6], ["PRO", "GLY"])
        self.reads(place(0.4, 0.6), [3, 4, 5, 6], ["SER", "GLY"])
        self.reads(place(0.5, 0.5), [0, 1, 2, 6], ["PRO", "GLY"])
        self.reads(place(None, None), [0, 1, 2, 6], ["PRO", "GLY"])

    def test_a_residue_left_out_leaves_out_its_atoms_without_location(self):
        self.reads([atom("N", "", "SER", 22), atom("CA", "B", "SER", 22, 0.4), atom("CA", "A", "PRO", 22, 0.6)], [2], ["PRO"])

    def test_a_place_is_a_chain_a_number_and_an_insertion_code(self):
        self.reads([atom("CA", "A", "GLY", 5, 0.4), atom("CA", "B", "GLY", 5, 0.6),
                    atom("CA", "A", "GLY", 5, 0.6, "A"), atom("CA", "B", "GLY", 5, 0.4, "A"),
                    atom("CA", "A", "GLY", 5, 0.7, chain="B"), atom("CA", "B", "GLY", 5, 0.3, chain="B")],
                   [1, 2, 4], ["GLY"] * 3)

    def test_waters_numbered_alike_are_all_read(self):
        waters = [atom("O", "", "HOH", 1), atom("N", "", "GLY", 2), atom("O", "", "HOH", 1), atom("CA", "", "GLY", 3),
                  atom("O", "", "HOH", 1)]
        self.reads(waters, [0, 1, 2, 3, 4], ["HOH", "GLY", "HOH", "GLY", "HOH"])
        # One of them at two locations is read at one; the others, as they are.
        self.reads([*waters, atom("O", "A", "HOH", 1, 0.4), atom("O", "B", "HOH", 1, 0.6)], [0, 1, 2, 3, 4, 6],
                   ["HOH", "GLY", "HOH", "GLY", "HOH"])
        # Numbered like a residue at two locations, a water that has none shares no place by halves.
        self.reads([atom("CA", "A", "GLY", 1, 0.4), atom("CA", "B", "GLY", 1, 0.6), atom("O", "", "HOH", 1)], [1, 2],
                   ["GLY", "HOH"])

    def test_a_location_beside_none_is_its_other_half(self):
        self.reads([atom("CB", "", "SER", 5, 0.6), atom("CB", "B", "SER", 5, 0.4), atom("OG", "B", "SER", 5, 0.4)],
                   [0, 2], ["SER"])

    def test_locations_that_no_atom_has_twice(self):
        # Known in column 17 by what is left of the name without it.
        self.reads([atom("O", "A", "HOH", 7, 0.5), atom("N", "", "GLY", 8)], [0, 1], ["HOH", "GLY"])
        self.reads([atom("N", "", "SER", 7), atom("OG", "A", "SER", 7)], [0, 1], ["SER"])
        self.reads([atom("P", "A", "DA", 7), atom("N", "", "GLY", 8)], [0, 1], ["DA", "GLY"])

    def test_two_ligands_of_no_known_name_in_a_place(self):
        def place(atp: float | None, adp: float | None, first: str = "A", second: str = "B") -> list[tuple]:
            return [atom("PA", first, "ATP", 401, atp), atom("PB", first, "ATP", 401, atp), atom("PG", first, "ATP", 401, atp),
                    atom("PA", second, "ADP", 401, adp), atom("PB", second, "ADP", 401, adp)]
        self.reads(place(0.4, 0.6), [3, 4], ["ADP"])
        self.reads(place(0.6, 0.4), [0, 1, 2], ["ATP"])
        self.reads(place(0.5, 0.5), [0, 1, 2], ["ATP"])
        self.reads(place(0.3, 0.6, "1", "2"), [3, 4], ["ADP"])
        # There in full, or without occupancies: the atoms there twice tell, whatever the characters.
        for characters in (("A", "B"), ("1", "2")):
            self.reads(place(1.0, 1.0, *characters), [0, 1, 2], ["ATP"])
            self.reads(place(None, None, *characters), [0, 1, 2], ["ATP"])
            self.reads(place(0.0, 1.0, *characters), [3, 4], ["ADP"])

    def test_one_location_alone(self):
        self.reads([atom("PA", "A", "ATP", 401, 0.5), atom("PB", "A", "ATP", 401, 0.5)], [0, 1], ["ATP"])
        self.reads([atom("PA", "A", "ATP", 401), atom("PB", "A", "ATP", 401, 0.5)], [0, 1], ["ATP"])
        # There in full, before a name the tables know.
        self.reads([atom("CA", "A", "ALA", 5), atom("CB", "A", "ALA", 5), atom("O", "B", "HOH", 6)], [0, 1, 2], ["ALA", "HOH"])
        self.reads([atom("CA", "C", "ALA", 5, 0.5)], [0], ["ALA"])
        # Else the four letters are the name: after the first none known, or Amber's of the ends of a chain. 0 is not in part.
        self.reads([atom("PA", "", "AATP", 401), atom("N", "", "NALA", 1), atom("C", "", "CALA", 2, None),
                    atom("O", "", "TIP3", 3, 0.0)], [0, 1, 2, 3], ["AATP", "NALA", "CALA", "TIP3"])

    def test_four_letter_names_beside_alternate_locations(self):
        ser = [atom("CB", "A", "SER", 5, 0.4), atom("CB", "B", "SER", 5, 0.6)]
        self.reads([*ser, atom("C1", "", "AGLC", 10), atom("C1", "", "BGLC", 11)], [1, 2, 3], ["SER", "AGLC", "BGLC"])
        self.reads([atom("CB", "A", "SER", 84, 0.3), atom("CB", "B", "SER", 84, 0.3), atom("CB", "C", "SER", 84, 0.4),
                    atom("CA", "", "CALA", 85), atom("CB", "", "CALA", 85)], [2, 3, 4], ["SER", "CALA"])
        self.reads([atom("O", "", "TIP3", 4), *ser, atom("O", "", "TIP3", 6), atom("C1", "", "DPPC", 7),
                    atom("C1", "", "PIMA", 8)], [0, 2, 3, 4, 5], ["TIP3", "SER", "TIP3", "DPPC", "PIMA"])

    def test_several_characters_of_names(self):
        # The names all known, though an atom is in both and in part.
        self.reads([atom("C1", "", "TIP3", 5), atom("C1", "", "DPPC", 5, 0.5), atom("N", "", "SER", 5)], [0, 1, 2],
                   ["TIP3", "DPPC", "SER"])
        # Or not known, and nothing there twice nor in part.
        self.reads([atom("C1", "", "PIMA", 5), atom("C2", "", "QUOL", 5, None), atom("N", "", "GLY", 5)], [0, 1, 2],
                   ["PIMA", "QUOL", "GLY"])

    def test_where_a_place_is_ambiguous_the_rule_decides(self):
        # In a PDB alone, where the first letter of a name and a location have one column.
        for atoms, kept, residues in (
                ([atom("C1", "", "PIMA", 5), atom("C2", "", "QUOL", 5, 0.9)], [0], ["IMA"]),  # in part
                ([atom("C1", "", "PIMA", 5), atom("C1", "", "QUOL", 5)], [0], ["IMA"]),  # an atom there twice
                ([atom("C1", "", "AGLC", 5), atom("C2", "", "BGLC", 5)], [0, 1], ["GLC"]),  # a name there twice
                ([atom("C1", "", "DPPC", 5, 0.5)], [0], ["PPC"]),
                ([atom("CB", "A", "SER", 5, 0.4), atom("CB", "B", "SER", 5, 0.6), atom("O", "", "TIP3", 5)], [2], ["IP3"])):
            self.reads(atoms, kept, residues, [("a.pdb", as_pdb(atoms))])

    def test_a_place_reads_the_same_whatever_file_it_is_in(self):
        def of(s, number: int, chain: str) -> tuple:
            own = ((s.residue_numbers == number) & (s.chains == chain))[s.residue_index]
            return s.residue_names[np.unique(s.residue_index[own])].tolist(), s.names[own].tolist(), s.positions[own].tolist()
        # Places of each kind, alone and before all of 2VB1, which has locations A, B and C.
        places = [atom("C1", "", "AGLC", 10, chain="Z"), atom("C1", "", "BGLC", 11, chain="Z"), atom("CA", "", "CALA", 85, chain="Z"),
                  atom("PA", "", "AATP", 86, chain="Z"), atom("O", "", "TIP3", 87, chain="Z"), atom("PA", "1", "ATP", 88, None, chain="Z"),
                  atom("PA", "2", "ADP", 88, None, chain="Z"), atom("PA", "A", "ATP", 89, 0.5, chain="Z")]
        entry = (ENTRIES / "2VB1.pdb").read_text()
        alone, among = self.read("a.pdb", as_pdb(places)), self.read("b.pdb", as_pdb(places) + entry)
        for number, name in ((10, "AGLC"), (11, "BGLC"), (85, "CALA"), (86, "AATP"), (87, "TIP3"), (88, "ATP"), (89, "ATP")):
            self.assertEqual(of(alone, number, "Z")[0], [name])
            self.assertEqual(of(among, number, "Z"), of(alone, number, "Z"))
        self.assertEqual(among.extra["elsewhere"], 697 + 1)
        # And its own serine 85, at three, in both formats.
        found = []
        for suffix, number in (("pdb", lambda line: line[22:26].strip()), ("cif", lambda line: line.split()[16])):
            path = ENTRIES / f"2VB1.{suffix}"
            lines = [line for line in path.read_text().splitlines()
                     if not line.startswith(("ATOM ", "HETATM")) or number(line) == "85"]
            alone = of(self.read(f"85.{suffix}", "\n".join(lines) + "\n"), 85, "A")
            self.assertEqual(alone[0], ["SER"])
            self.assertEqual(alone, of(formats.load(path), 85, "A"))
            found.append(alone)
        self.assertEqual(found[0][1], found[1][1])

    def test_four_letter_names_in_column_17_are_names(self):
        def named(rows: list[tuple[str, str, int, float]]) -> str:
            return "\n".join(f"ATOM  {k + 1:>5}  {name:<3}{residue:<5}{' '}{number:>4}    {3.0 * k:8.3f}{0.0:8.3f}{0.0:8.3f}"
                             f"{share:6.2f}{0.0:6.2f}           {name[0]}" for k, (name, residue, number, share)
                             in enumerate(rows)) + "\nEND\n"
        rows = [("N", "NALA", 1, 1.0), ("C", " ALA", 2, 1.0), ("C", "CALA", 3, 1.0), ("C1", "PIMA", 4, 1.0),
                ("C1", "PIMD", 4, 1.0), ("C1", "PIMA", 5, 0.0), ("O", " WAT", 6, 1.0), ("O", "TIP3", 7, 1.0)]
        s = self.read("names.pdb", named(rows))
        self.assertEqual(s.residue_names.tolist(), [r[1].strip() for r in rows])
        self.assertEqual(s.extra["elsewhere"], 0)

    def test_crambin_has_pro_22_and_leu_25(self):
        found = []
        for suffix in ("pdb", "cif"):
            s = formats.load(ENTRIES / f"1CBN.{suffix}")
            self.assertEqual([str(n) for n, k in zip(s.residue_names, s.residue_numbers) if k in (22, 25)], ["PRO", "LEU"])
            found.append(s)
        p, c = found
        np.testing.assert_array_equal(p.names, c.names)
        np.testing.assert_allclose(p.positions, c.positions, atol=1e-3)
        np.testing.assert_array_equal(p.bonds, c.bonds)
        self.assertEqual(p.extra["elsewhere"], c.extra["elsewhere"])
        self.assertGreater(p.extra["elsewhere"], 0)


class ToldTest(unittest.TestCase):
    """What the header says of what is not shown."""

    def test_models_and_nothing_when_there_is_nothing(self):
        for suffix in ("pdb", "cif"):
            header, _ = scene.decode(scene.encode(formats.load(ENTRIES / f"1L2Y.{suffix}")))
            self.assertEqual((header["models"], "elsewhere" in header), (38, False))
            header, _ = scene.decode(scene.encode(formats.load(ENTRIES / f"3PTB.{suffix}")))
            self.assertFalse({"models", "elsewhere"} & set(header))
            header, _ = scene.decode(scene.encode(formats.load(ENTRIES / f"2VB1.{suffix}")))
            self.assertEqual((header["atoms"], header["elsewhere"], "models" in header), (2203, 697, False))

    def test_copies_side_by_side_say_what_the_file_has(self):
        header, _ = scene.decode(scene.encode(scene.tile(formats.load(ENTRIES / "2VB1.pdb"), 2, 1)))
        self.assertEqual((header["atoms"], header["elsewhere"]), (2 * 2203, 697))
        header, _ = scene.decode(scene.encode(scene.tile(formats.load(ENTRIES / "1L2Y.pdb"), 2, 1)))
        self.assertEqual(header["models"], 38)

    def test_the_first_of_several_poses(self):
        poses = Path(__file__).parent / "data" / "poses"
        header, _ = scene.decode(scene.encode(formats.load(poses / "benzamidine_vina_out.pdbqt")))
        self.assertGreater(header["models"], 1)
        header, _ = scene.decode(scene.encode(formats.load(poses / "3PTB_receptor.pdbqt")))
        self.assertNotIn("models", header)

    def test_the_molecules_of_a_library_are_no_models(self):
        # Three molecules of other atoms, and two: the first is read, as ever.
        with tempfile.TemporaryDirectory() as folder:
            library = Path(folder) / "library.mol2"
            library.write_text(MOL2)
            sdf = Path(folder) / "library.sdf"
            sdf.write_text("\n".join(line for symbols in ("CO", "CCN") for line in (
                symbols, "  test", "", v2000_counts(len(symbols), 0),
                *(v2000_atom(1.4 * k, 0.0, 0.0, symbol) for k, symbol in enumerate(symbols)), "M  END", "$$$$")) + "\n")
            for path, atoms in ((library, 6), (sdf, 2)):
                header, _ = scene.decode(scene.encode(formats.load(path)))
                self.assertEqual((header["atoms"], "models" in header), (atoms, False), path.name)


if __name__ == "__main__":
    unittest.main()
