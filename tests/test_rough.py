"""Files as programs leave them, and not as the format says (readers/rough.py), in PDB and in mmCIF where both can have
it; and files as the format says, read as before and in no more time."""
import contextlib
import gc
import io
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

import plain_reading
from test_locations import as_cif, as_pdb, atom
from test_poses import pdbqt_line
from vitrall import entries, formats, scene
from vitrall.library import Library
from vitrall.model import LIGAND, PROTEIN
from vitrall.readers import mmcif, pdb, poses

ENTRIES = Path(__file__).parent / "data" / "pdb"
RECORDS = [line for line in (ENTRIES / "3PTB.pdb").read_text().splitlines() if line.startswith("ATOM")][:60]
CIF = (ENTRIES / "3PTB.cif").read_text()


def put(line: str, at: int, text: str) -> str:
    return line[:at] + text + line[at + len(text):]


def moved(records: list[str], by: float) -> list[str]:
    return [put(line, 30, f"{float(line[30:38]) + by:8.3f}") for line in records]


class RoughTestCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def write(self, text: str | list[str], name: str = "x.pdb") -> Path:
        path = self.dir / name
        path.write_text(text if isinstance(text, str) else "\n".join(text) + "\n")
        return path

    def read(self, text: str | list[str], name: str = "x.pdb"):
        return formats.load(self.write(text, name))

    def assertLeaves(self, s, whole, out: list[int], line: int | None = None):
        """s is `whole` without the atoms `out`, and says so, the first being on that line."""
        kept = np.delete(np.arange(whole.atom_count), out)
        self.assertEqual(s.names.tolist(), whole.names[kept].tolist())
        np.testing.assert_array_equal(s.positions, whole.positions[kept])
        for of in ("residue_names", "residue_numbers", "chains"):
            self.assertEqual(getattr(s, of)[s.residue_index].tolist(), getattr(whole, of)[whole.residue_index][kept].tolist())
        self.assertEqual(s.extra.get("unread"), [len(out), line] if out else None)


class UnreadTest(RoughTestCase):
    """Rule 1: an atom that cannot be read is left out, and the rest are read."""
    HEAD = ["TITLE     A TITLE", "REMARK   1"]

    def test_a_pdb_atom_without_its_coordinates_or_its_number(self):
        whole = self.read([*self.HEAD, *RECORDS])
        self.assertNotIn("unread", whole.extra)
        for at, text in ((30, "********"), (38, "********"), (46, "     nan"), (30, "     inf"), (38, "        "), (46, "  1.2.3 "),
                         (22, "????"), (22, "****"), (22, "1.5 "), (22, " NaN"), (22, "   X"), (22, "None"), (22, " A00"), (22, "A00 "),
                         (22, "A-00"), (22, "1_23")):
            with self.subTest(at=at, text=text):
                self.assertLeaves(self.read([*self.HEAD, *RECORDS[:5], put(RECORDS[5], at, text), *RECORDS[6:]]), whole, [5], 8)
        several = [put(line, 38, "********") if k in (3, 9, 10) else line for k, line in enumerate(RECORDS)]
        self.assertLeaves(self.read([*self.HEAD, *several]), whole, [3, 9, 10], 6)

    def test_a_blank_number_is_zero(self):
        s = self.read([put(line, 22, "    ") for line in RECORDS[:4]])
        self.assertEqual((s.residue_numbers.tolist(), "unread" in s.extra), ([0], False))

    def test_an_mmcif_row(self):
        atoms = [atom("CA", "", "GLY", k) for k in range(1, 9)]
        rows = as_cif(atoms).splitlines()
        whole = self.read(rows, "x.cif")
        first = len(rows) - len(atoms)
        for column, text in ((8, "?"), (9, "."), (10, "x"), (9, "nan"), (8, "1.2.3"), (6, "x"), (6, "1.5"), (6, "9999999999"),
                             (6, "NaN"), (6, "1_2")):
            with self.subTest(column=column, text=text):
                own = rows[first + 2].split()
                own[column] = text
                made = [*rows[:first + 2], " ".join(own), *rows[first + 3:]]
                self.assertLeaves(self.read(made, "x.cif"), whole, [2], first + 3)
                # A row on two lines is one all the same: the line of its first value.
                made = [half for row in made[first:] for half in (row[:9], row[9:])]
                self.assertLeaves(self.read([*rows[:first], *made], "x.cif"), whole, [2], first + 5)
        own = rows[first + 2].split()
        own[6], own[8] = "?", "6.000(2)"  # no number is 0; the uncertainty is no part of a coordinate
        s = self.read([*rows[:first + 2], " ".join(own), *rows[first + 3:]], "x.cif")
        self.assertEqual((s.residue_numbers.tolist(), "unread" in s.extra), ([1, 2, 0, 4, 5, 6, 7, 8], False))

    def test_more_that_cannot_be_read_than_can(self):
        atoms = [atom("CA", "", "GLY", k) for k in range(1, 11)]
        for name, text, column in (("x.pdb", as_pdb(atoms), None), ("x.cif", as_cif(atoms), 8)):
            lines = text.splitlines()
            at = [k for k, line in enumerate(lines) if line.startswith("ATOM")]

            def bad(line: str) -> str:
                return put(line, 30, "********") if column is None else " ".join(
                    "?" if c == column else value for c, value in enumerate(line.split()))
            with self.subTest(name):
                half = [bad(line) if k in at[2:7] else line for k, line in enumerate(lines)]
                self.assertEqual(self.read(half, name).extra["unread"], [5, at[2] + 1])
                most = [bad(line) if k in at[2:8] else line for k, line in enumerate(lines)]
                with self.assertRaises(ValueError) as refused:
                    self.read(most, name)
                self.assertEqual(str(refused.exception), f"6 of its 10 atoms cannot be read, the first on line {at[2] + 1}")

    def test_numbers_missing_in_more_atoms_than_not(self):
        with self.assertRaisesRegex(ValueError, "^3 of its 5 atoms cannot be read, the first on line 2$"):
            self.read([put(line, 22, " NaN") if k in (1, 2, 4) else line for k, line in enumerate(RECORDS[:5])])

    def test_an_mmcif_without_a_column_of_the_coordinates(self):
        rows = as_cif([atom("N", "", "GLY", 1), atom("CA", "", "GLY", 1)]).splitlines()
        first = len(rows) - 2
        for left_out in ({8}, {9}, {10}, {8, 9, 10}):
            with self.subTest(left_out):
                made = [*rows[:2], *(tag for column, tag in enumerate(rows[2:first]) if column not in left_out),
                        *(" ".join(value for column, value in enumerate(row.split()) if column not in left_out) for row in rows[first:])]
                line = first + 1 - len(left_out)
                with self.assertRaisesRegex(ValueError, f"^2 of its 2 atoms cannot be read, the first on line {line}$"):
                    self.read(made, "x.cif")

    def test_a_pdb_cut_anywhere_in_its_last_line(self):
        whole = self.read(RECORDS)
        n = len(RECORDS)
        for cut in range(1, 81):
            with self.subTest(cut=cut):
                s = self.read("\n".join([*RECORDS[:-1], RECORDS[-1][:cut]]))
                # Of less than its first word, nothing says that it was an atom; its z without an end is another number.
                self.assertLeaves(s, whole, [n - 1] if cut < 54 else [], n) if cut > 3 else self.assertEqual(s.atom_count, n - 1)

    def test_a_short_last_line_that_ends_is_whole(self):
        s = self.read([*RECORDS[:2], RECORDS[2][:46] + "1.5"])
        self.assertEqual((s.atom_count, float(s.positions[2, 2])), (3, 1.5))

    def test_with_alternate_locations(self):
        # What cannot be read has no say in which location is; what is at others is said apart.
        atoms = [atom("CB", "A", "SER", 5, 0.4), atom("CB", "B", "SER", 5, 0.6), atom("N", "", "GLY", 6), atom("CA", "", "GLY", 6)]
        lines = as_pdb(atoms).splitlines()
        s = self.read([lines[0], put(lines[1], 30, "********"), *lines[2:]])
        self.assertEqual((s.names.tolist(), s.extra["unread"], s.extra["elsewhere"]), (["CB", "N", "CA"], [1, 2], 0))
        s = self.read([*lines[:2], put(lines[2], 30, "********"), *lines[3:]])
        self.assertEqual((s.names.tolist(), s.extra["unread"], s.extra["elsewhere"]), (["CB", "CA"], [1, 3], 1))


class BrokenLoopTest(RoughTestCase):
    """Rule 2: an mmCIF whose loops are not whole."""

    def setUp(self):
        super().setUp()
        self.start = CIF.index("_atom_site.group_PDB")
        self.rows = CIF[self.start:CIF.index("\n#", self.start)].splitlines()
        self.tags = sum(row.startswith("_") for row in self.rows)
        self.line = CIF[:self.start].count("\n") + 1  # of the first of these
        self.whole = formats.load(ENTRIES / "3PTB.cif")

    def made(self, rows: list[str], after: str = "\n#\n"):
        return self.read(CIF[:self.start] + "\n".join(rows) + after, "x.cif")

    def test_cut_anywhere_in_its_last_atom(self):
        last = len(self.rows) - 1
        for cut in range(1, len(self.rows[-1]), 7):
            with self.subTest(cut=cut):
                s = self.made([*self.rows[:-1], self.rows[-1][:cut]], "")
                read = len(self.rows[-1][:cut].split()) == len(self.rows[-1].split())
                self.assertLeaves(s, self.whole, [] if read else [last - self.tags], self.line + last)

    def test_rows_without_their_end_or_with_more(self):
        a, b, c = self.tags + 100, self.tags + 101, self.tags + 700
        for changed in ({a: self.rows[a][:40]}, {a: self.rows[a][:40], c: self.rows[c][:20]}, {b: self.rows[b] + " 1"}):
            with self.subTest(changed):
                s = self.made([changed.get(k, row) for k, row in enumerate(self.rows)])
                self.assertLeaves(s, self.whole, [k - self.tags for k in changed], self.line + min(changed))
        # Two on one line are a line that cannot be read.
        s = self.made([*self.rows[:a], f"{self.rows[a]} {self.rows[b][:30]}", *self.rows[b + 1:]])
        self.assertEqual((s.atom_count, s.extra["unread"]), (self.whole.atom_count - 2, [1, self.line + a]))

    def test_rows_that_make_up_whole_ones(self):
        # Between them, these lack as many values as a row has: the rows between are not out of step.
        width = len(self.rows[-1].split())
        a, b = self.tags + 100, self.tags + 700
        rows = list(self.rows)
        rows[a], rows[b] = " ".join(rows[a].split()[:8]), " ".join(rows[b].split()[:width - 8])
        self.assertLeaves(self.made(rows), self.whole, [100, 700], self.line + a)

    def test_all_broken(self):
        with self.assertRaisesRegex(ValueError, f"^2 of its 2 atoms cannot be read, the first on line {self.line + self.tags}$"):
            self.made([*self.rows[:self.tags], self.rows[-2][:30], self.rows[-1][:20]])

    def test_of_the_model_read(self):
        text = (ENTRIES / "1L2Y.cif").read_text()
        start = text.index("_atom_site.group_PDB")
        rows = text[start:text.index("\n#", start)].splitlines()
        first = sum(row.startswith("_") for row in rows)
        whole = formats.load(ENTRIES / "1L2Y.cif")
        for at, out in ((first + 10, [10]), (first + 303, [303]), (len(rows) - 1, [])):  # a cut in the 38th is not of the first
            with self.subTest(at=at):
                s = self.read(text[:start] + "\n".join([*rows[:at], rows[at][:40], *rows[at + 1:]]) + "\n#\n", "x.cif")
                self.assertLeaves(s, whole, out, text[:start].count("\n") + 1 + at)
                self.assertEqual(s.extra["models"], 38)

    def test_another_category(self):
        for name, loop in (("odd", "loop_\n_odd.a\n_odd.b\n1 2 3\n"), ("none", "loop_\n_odd.a\n_odd.b\n1\n"),
                           ("cell", "loop_\n_cell.length_a\n_cell.length_b\n30\n"),
                           ("title", "loop_\n_struct.title\n_struct.x\nA\n"),
                           ("links", "loop_\n_struct_conn.conn_type_id\n_struct_conn.ptnr1_auth_asym_id\nmetalc A metalc\n")):
            with self.subTest(name):
                atoms = as_cif([atom("CA", "", "GLY", 1), atom("CA", "", "GLY", 2)])
                for text in (atoms.replace("data_small\n", f"data_small\n{loop}"), atoms + loop):
                    s = self.read(text, "x.cif")
                    self.assertEqual((s.atom_count, s.box, s.title, "unread" in s.extra), (2, None, "small", False))
        self.assertEqual(mmcif.read_block("data_x\nloop_\n_odd.a\n_odd.b\n1 2 3\n4 5\n")[1], {"_odd.a": ["1", "3"], "_odd.b": ["2", "4"]})


class ToldTest(RoughTestCase):
    """Rule 3: what was left out is said."""
    STARS = [*RECORDS[:5], put(RECORDS[5], 30, "********"), *RECORDS[6:]]

    def test_in_the_header_when_there_is_something(self):
        header, _ = scene.decode(scene.encode(self.read(self.STARS)))
        self.assertEqual((header["atoms"], header["unread"]), (59, [1, 6]))
        self.assertNotIn("unread", scene.decode(scene.encode(self.read(RECORDS)))[0])
        header, _ = scene.decode(scene.encode(scene.tile(self.read(self.STARS), 2, 1)))
        self.assertEqual((header["atoms"], header["unread"]), (118, [1, 6]))

    def said(self, name: str, kind: str, paths: list[str], tile: int = 0, ask: str = "") -> str:
        """What the terminal says as the entry is loaded; nothing before."""
        library, out, err = Library(), io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            entries.add_entry(library, kind, name, paths, tile)
            self.assertEqual(err.getvalue(), "")
            library.get(ask or name)
            library.get(ask or name)  # once
        self.assertEqual(out.getvalue(), "")
        return err.getvalue()

    def test_in_the_terminal_as_the_entry_is_loaded(self):
        stars, whole = str(self.write(self.STARS, "stars.pdb")), str(self.write(RECORDS, "whole.pdb"))
        two = str(self.write([put(line, 30, "********") if k in (3, 9) else line for k, line in enumerate(RECORDS)], "two.pdb"))
        self.assertEqual(self.said("stars", "structure", [stars]), "stars: 1 atom not read, the first at line 6\n")
        self.assertEqual(self.said("s", "structure", [two]), "s: 2 atoms not read, the first at line 4\n")
        self.assertEqual(self.said("whole", "structure", [whole]), "")
        self.assertEqual(self.said("s", "structure", [stars], 2, "s_x2"), "s_x2: 1 atom not read, the first at line 6\n")
        poses_file = str(Path(__file__).parent / "data" / "poses" / "benzamidine_vina_out.pdbqt")
        self.assertEqual(self.said("dock", "poses", [stars, poses_file]), "dock: 1 atom not read, the first at line 6\n")
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            entries.add_files(Library(), "given", [stars])
        self.assertEqual(err.getvalue(), "given: 1 atom not read, the first at line 6\n")


class FramesTest(RoughTestCase):
    """Rule 4: the frames of a PDB, with END between them or without ENDMDL."""

    def assertReads(self, s, records: list[str], models: int):
        self.assertEqual(s.extra["models"], models)
        self.assertLeaves(s, self.read(records, "whole.pdb"), [])

    def test_end_between_the_same_atoms(self):
        frames = [moved(RECORDS, k) for k in range(3)]
        self.assertReads(self.read([line for frame in frames for line in (*frame, "END")]), RECORDS, 3)
        self.assertReads(self.read([*frames[0], "END   ", "", *frames[1]]), RECORDS, 2)  # as others write it, the last not there
        self.assertReads(self.read([*RECORDS, "TER", "END"]), RECORDS, 1)
        self.assertReads(self.read(["END", *RECORDS, "END", "END"]), RECORDS, 1)

    def test_the_title_and_the_cell_are_the_first_s(self):
        def frame(k: int) -> list[str]:
            return [f"TITLE     FRAME {k}", f"CRYST1{30 + k:9.3f}   40.000   50.000  90.00  90.00  90.00 P 1", *moved(RECORDS, k)]
        for made in ([*frame(0), "END", *frame(1), "END"], ["MODEL        1", *frame(0), "MODEL        2", *frame(1)]):
            s = self.read(made)
            self.assertEqual((s.title, float(s.box[0]), s.extra["models"]), ("FRAME 0", 30.0, 2))
        s = self.read([*frame(0), "END", *frame(1)[:20], "END"])  # not frames: as ever, the last cell
        self.assertEqual((s.title, float(s.box[0])), ("FRAME 0 FRAME 1", 31.0))

    def test_other_atoms_are_read_together(self):
        n = len(RECORDS)
        for name, other in (("fewer", RECORDS[:40]), ("a chain", [put(line, 21, "B") for line in RECORDS]),
                            ("a number", [*RECORDS[:-1], put(RECORDS[-1], 22, " 999")]), ("a name", [put(RECORDS[0], 12, " X  "), *RECORDS[1:]]),
                            ("a residue", [put(RECORDS[0], 17, "LIG"), *RECORDS[1:]]), ("the order", [*RECORDS[1:], RECORDS[0]])):
            with self.subTest(name):
                s = self.read([*RECORDS, "END", *moved(other, 50), "END"])
                self.assertEqual((s.atom_count, s.extra["models"]), (n + len(other), 1))
        s = self.read([*RECORDS, "END", *moved(RECORDS, 50), "END", *moved(RECORDS[:5], 90), "END"])  # every piece, or none
        self.assertEqual((s.atom_count, s.extra["models"]), (2 * n + 5, 1))

    def test_models_without_endmdl(self):
        frames = [moved(RECORDS, k) for k in range(3)]
        alone = [line for k, frame in enumerate(frames, 1) for line in (f"MODEL     {k:>4}", *frame)]
        self.assertReads(self.read(alone), RECORDS, 3)
        self.assertReads(self.read([line for k, frame in enumerate(frames, 1) for line in (f"MODEL     {k:>4}", *frame, "END")]), RECORDS, 3)
        self.assertReads(self.read([*alone[:61], "ENDMDL", *alone[61:]]), RECORDS, 3)
        other = ["MODEL        1", *RECORDS, "MODEL        2", *RECORDS[:7]]  # of other atoms, a model all the same
        self.assertReads(self.read(other), RECORDS, 2)
        self.assertReads(self.read(["MODEL        1", *RECORDS, "END", *frames[1], "END"]), RECORDS, 2)

    def test_atoms_before_the_first_model_are_a_model(self):
        first, second, third = (moved(RECORDS, k) for k in range(3))
        self.assertReads(self.read([*first, "MODEL        2", *second, "ENDMDL"]), RECORDS, 2)
        self.assertReads(self.read([*first, "ENDMDL", "MODEL        2", *second, "ENDMDL"]), RECORDS, 2)
        self.assertReads(self.read([*first, "MODEL        2", *second, "MODEL        3", *third]), RECORDS, 3)
        self.assertReads(self.read([*first, "END", *second, "END", "MODEL        3", *third, "ENDMDL"]), RECORDS, 3)
        self.assertReads(self.read(["REMARK   1", "MODEL        1", *first, "ENDMDL"]), RECORDS, 1)

    def test_the_same_atoms_written_otherwise(self):
        def of(location: str) -> list[str]:
            return as_pdb([atom("CA", location, "SER", 5), atom("CB", location, "SER", 5), atom("CA", "", "GLY", 6)]).splitlines()[:-1]
        for one, other in (("A", "B"), ("", "A"), ("A", "")):  # at a location or another, each piece has the same three atoms
            with self.subTest(one=one, other=other):
                self.assertReads(self.read([*of(one), "END", *moved(of(other), 50), "END"]), of(one), 2)
        for name, padded in (("names", [put(line, 12, f"{line[12:16].strip():<4}") for line in RECORDS]),
                             ("numbers", [put(line, 22, f"{line[22:26].strip():<4}") for line in RECORDS])):
            with self.subTest(name):
                self.assertNotEqual(padded, RECORDS)
                self.assertReads(self.read([*RECORDS, "END", *moved(padded, 50), "END"]), RECORDS, 2)
                two, alike = ([put(line, 20, "AB") for line in lines] for lines in (RECORDS, padded))
                self.assertReads(self.read([*two, "END", *moved(alike, 50), "END"]), two, 2)

    def test_other_names_of_four_letters_and_other_long_chains(self):
        def named(name: str) -> list[str]:
            return [put(line, 16, f"{name} ") for line in RECORDS[:5]]
        self.assertReads(self.read([*named("PIMA"), "END", *moved(named("PIMA"), 50)]), named("PIMA"), 2)
        self.assertEqual(self.read([*named("PIMA"), "END", *moved(named("QUOL"), 50)]).extra["models"], 1)
        one, other = ([put(line, 20, chain) for line in RECORDS] for chain in ("AB", "CB"))
        s = self.read([*one, "END", *moved(other, 50), "END"])
        self.assertEqual((s.atom_count, s.extra["models"], set(s.chains.tolist())), (2 * len(RECORDS), 1, {"AB", "CB"}))

    def test_what_cannot_be_read_is_told_of_the_first(self):
        bad = [put(line, 30, "********") if k == 4 else line for k, line in enumerate(RECORDS)]
        whole = self.read(RECORDS)
        self.assertLeaves(self.read([*bad, "END", *RECORDS, "END"]), whole, [4], 5)
        self.assertLeaves(self.read([*RECORDS, "END", *bad, "END"]), whole, [])


class LongNumbersTest(RoughTestCase):
    """Rule 5: residues numbered with five digits."""

    def test_in_the_column_of_the_code_too(self):
        true = self.read(RECORDS)
        s = self.read([line[:22] + f"{int(line[22:26]) + 12340:5d}" + line[27:] for line in RECORDS])
        self.assertEqual(s.residue_numbers.tolist(), [number + 12340 for number in true.residue_numbers.tolist()])
        self.assertIsNone(s.insertions)
        np.testing.assert_array_equal(s.bonds, true.bonds)
        s = self.read(as_cif([atom("CA", "", "GLY", number) for number in (9999, 10000, 123456)]), "x.cif")
        self.assertEqual(s.residue_numbers.tolist(), [9999, 10000, 123456])

    def test_a_digit_after_fewer_is_a_code(self):
        for field, number, code in ((" 1234", 123, "4"), ("1234A", 1234, "A"), ("A0001", 10000, "1"), ("-1234", -123, "4"), ("99999", 99999, ""),
                                    ("A000 ", 10000, ""), ("a000B", 10000 + 26 * 36 ** 3, "B")):
            s = self.read([put(line, 22, field) for line in RECORDS[:4]])
            self.assertEqual((s.residue_numbers.tolist(), [""] if s.insertions is None else s.insertions.tolist()), ([number], [code]), field)

    def test_in_a_pdbqt(self):
        lines = [pdbqt_line(k + 1, "N", "GLY", "A", "1234", (4.0 * k, 0.0, 0.0), -0.35, "N", icode=str(k)) for k in range(3)]
        s = poses.read_poses(self.write(lines, "x.pdbqt"))[0].structure
        self.assertEqual((s.residue_numbers.tolist(), s.insertions), ([12340, 12341, 12342], None))


class LongChainsTest(RoughTestCase):
    """Rule 6: chains of two letters."""

    def test_a_protein(self):
        true = self.read(RECORDS)
        s = self.read([put(line, 20, "AB") for line in RECORDS])
        self.assertEqual((set(s.chains.tolist()), s.residue_names.tolist()), ({"AB"}, true.residue_names.tolist()))
        self.assertEqual(set(s.categories().tolist()), {PROTEIN})
        np.testing.assert_array_equal(s.bonds, true.bonds)

    def test_all_of_the_chain_and_its_links(self):
        text = (ENTRIES / "3PTB.pdb").read_text()
        true = formats.load(ENTRIES / "3PTB.pdb")
        lines = []
        for line in text.splitlines():
            if line.startswith(("ATOM", "HETATM", "LINK")):
                line = put(line, 20, "xA")
            lines.append(put(line, 50, "xA") if line.startswith("LINK") else line)
        s = self.read(lines)
        self.assertEqual((set(s.chains.tolist()), s.residue_names.tolist()), ({"xA"}, true.residue_names.tolist()))
        np.testing.assert_array_equal(s.coordination, true.coordination)
        self.assertIsNotNone(s.coordination)

    def test_two_that_end_alike_with_locations(self):
        def of(chain: str) -> list[str]:
            made = as_pdb([atom("N", "", "GLY", 4), atom("CB", "A", "SER", 5, 0.4), atom("CB", "B", "SER", 5, 0.6)])
            return [put(line, 20, chain) for line in made.splitlines()[:-1]]
        s = self.read([*of("AB"), *moved(of("CB"), 50)])
        self.assertEqual(list(zip(s.chains.tolist(), s.residue_names.tolist())), [("AB", "GLY"), ("AB", "SER"), ("CB", "GLY"), ("CB", "SER")])
        np.testing.assert_allclose(s.positions[:, 0], [0, 6, 50, 56])

    def test_nucleic_acids(self):
        s = self.read([put(line, 20, "AB") for line in as_pdb([atom("P", "", name, k) for k, name in enumerate(("A", "C", "G"), 1)]).splitlines()[:-1]])
        self.assertEqual((set(s.chains.tolist()), s.residue_names.tolist()), ({"AB"}, ["A", "C", "G"]))

    def test_names_of_four_letters(self):
        gly = [line for line in RECORDS if line[17:20] == "GLY"][:4]
        for names, chain in ((["CYSP"], "A"), (["LYSH"], "B"), (["CYSP", "LYSH"], "A"), (["LIGA", "DRGA"], "B"), (["LYSH", "HISH"], " ")):
            with self.subTest(names=names, chain=chain):
                s = self.read([put(line, 17, f"{name}{chain}{k:>4}") for k, name in enumerate(names) for line in gly])
                self.assertEqual((s.residue_names.tolist(), set(s.chains.tolist())), (names, {chain.strip()}))
        s = self.read([put(line, 17, f"CYSP{'A'}{k:>4}") for k in range(5) for line in gly])  # one name, however many
        self.assertEqual((s.residue_names.tolist(), set(s.categories().tolist())), (["CYSP"] * 5, {LIGAND}))


class PlacesTest(RoughTestCase):
    """Rule 7: a place is a run of consecutive atoms."""

    def both(self, atoms: list[tuple], kept: list[int], residues: list[str]):
        for name, text in (("x.pdb", as_pdb(atoms)), ("x.cif", as_cif(atoms))):
            with self.subTest(name):
                s = self.read(text, name)
                self.assertEqual(np.rint(s.positions[:, 0] / 3).astype(int).tolist(), kept)
                self.assertEqual(s.residue_names.tolist(), residues)
                self.assertEqual(s.extra["elsewhere"], len(atoms) - len(kept))
                yield s

    def test_waters_of_one_number(self):
        list(self.both([atom("O", "A", "HOH", 1, 0.5), atom("O", "", "HOH", 2), atom("O", "", "HOH", 1)], [0, 1, 2], ["HOH"] * 3))
        list(self.both([atom("O", "A", "HOH", 1, 0.4), atom("O", "B", "HOH", 1, 0.6), atom("O", "", "HOH", 2),
                        atom("O", "A", "HOH", 1, 0.7), atom("O", "B", "HOH", 1, 0.3)], [1, 2, 3], ["HOH"] * 3))

    def test_hydrogens_after_all_the_rest(self):
        # Of the serine, whose B is the most occupied though its hydrogens alone would be read at A; a water is numbered as it is.
        atoms = [atom("CB", "A", "SER", 5, 0.2), atom("CB", "B", "SER", 5, 0.8), atom("CA", "", "GLY", 6), atom("O", "", "HOH", 5),
                 atom("HB", "A", "SER", 5, 0.5), atom("HB", "B", "SER", 5, 0.4), atom("HA", "", "GLY", 6)]
        for s in self.both(atoms, [1, 2, 3, 5, 6], ["SER", "GLY", "HOH"]):
            self.assertEqual(s.residue_index.tolist(), [0, 1, 2, 0, 1])

    def test_hydrogens_of_the_latest(self):
        atoms = [atom("CB", "A", "SER", 5, 0.2), atom("CB", "B", "SER", 5, 0.8), atom("CA", "", "GLY", 6),
                 atom("CB", "A", "SER", 5, 0.9), atom("CB", "B", "SER", 5, 0.1), atom("CA", "", "GLY", 7),
                 atom("HB", "A", "SER", 5, 0.9), atom("HB", "B", "SER", 5, 0.1)]
        for s in self.both(atoms, [1, 2, 3, 5, 6], ["SER", "GLY", "SER", "GLY"]):
            self.assertEqual(s.residue_index.tolist(), [0, 1, 2, 3, 2])

    def test_the_column_17_of_hydrogens_is_told_with_their_place(self):
        # There in full, but of a ligand that is there in part: AATP is no name of four letters.
        atoms = [atom("PA", "A", "ATP", 5, 0.5), atom("CA", "", "GLY", 6), atom("HA", "A", "ATP", 5, 1.0)]
        for s in self.both(atoms, [0, 1, 2], ["ATP", "GLY"]):
            self.assertEqual(s.residue_index.tolist(), [0, 1, 0])


class AsTheFormatSaysTest(RoughTestCase):
    """The rest: the same scenes, in no more time."""

    def test_the_same_scenes(self):
        for path in sorted(ENTRIES.iterdir()):
            with self.subTest(path.name):
                plain = plain_reading.read_pdb if path.suffix == ".pdb" else plain_reading.read_mmcif
                read = formats.load(path)
                read.extra.pop("components", None)  # what its ligands' records say, which the plain reading does not read
                self.assertEqual(scene.encode(read), scene.encode(plain(path)))

    def water(self, atoms: int) -> Path:
        lines = ["CRYST1  150.000  150.000  150.000  90.00  90.00  90.00 P 1           1"]
        for k in range(atoms):
            n = k // 3
            name, x, y = (("O", 0.0, 0.0), ("H1", 0.957, 0.0), ("H2", -0.24, 0.927))[k % 3]
            lines.append(f"HETATM{k % 99999 + 1:>5}  {name:<3} HOH {chr(65 + n // 9999)}{n % 9999 + 1:>4}    {3.1 * (n % 47) + x:8.3f}"
                         f"{3.1 * (n // 47 % 47) + y:8.3f}{3.1 * (n // 2209):8.3f}  1.00  0.00           {name[0]}  ")
        return self.write([*lines, "END"], "water.pdb")

    def test_in_no_more_time(self):
        # What the readers do of their own, each the best of several times by turns, against 5 % of the whole reading:
        # `assemble`, the same for both, is timed once, and does not blur the difference.
        def timed(read, path: Path) -> float:
            start = time.process_time()
            read(path)
            return time.process_time() - start

        for path, module, times in ((ENTRIES / "4HHB.pdb", pdb, 40), (ENTRIES / "4HHB.cif", mmcif, 20), (self.water(300_000), pdb, 7)):
            now, plain = ((pdb.read_pdb, plain_reading.read_pdb) if module is pdb else (mmcif.read_mmcif, plain_reading.read_mmcif))
            with self.subTest(path.name):
                whole = min(timed(plain, path) for _ in range(2))
                gc.collect()
                gc.disable()
                try:
                    with mock.patch.object(module, "assemble", lambda *_: None):
                        rounds = [(timed(now, path), timed(plain, path)) for _ in range(times)]
                finally:
                    gc.enable()
                mine, theirs = (min(of_one) for of_one in zip(*rounds))
                self.assertLess(mine - theirs, 0.05 * whole, f"{mine:.4f} s now, {theirs:.4f} s before, of {whole:.4f} s")


if __name__ == "__main__":
    unittest.main()
