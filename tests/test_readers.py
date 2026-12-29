"""NetCDF and Amber readers, on files written by the tests themselves; PDB residues from runs of atoms."""
import tempfile
import unittest
from pathlib import Path

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_netcdf, write_parm7, write_rst7
from vitrall import formats, scene
from vitrall.readers import amber, mmcif, pdb
from vitrall.model import ION, LIGAND, WATER
from vitrall.readers.netcdf import HEADER_READ, NetCDF, NetCDFError


class NetCDFTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def test_fixed_and_record_variables_in_both_versions(self):
        frames = np.arange(2 * 4 * 3, dtype=">f4").reshape(2, 4, 3)
        times = np.array([1.5, 3.0], dtype=">f8")
        for version in (1, 2):
            path = self.dir / f"traj{version}.nc"
            write_netcdf(path, {"frame": 0, "atom": 4, "spatial": 3},
                         {"spatial_ids": (["spatial"], np.array([1, 2, 3], dtype=">i2"), {}),
                          "time": (["frame"], times, {"units": "picosecond"}),
                          "coordinates": (["frame", "atom", "spatial"], frames, {"units": "angstrom"})},
                         records=2, attributes={"Conventions": "AMBER"}, version=version)
            f = NetCDF.open(path)
            self.assertEqual(f.records, 2)
            self.assertEqual(f.attributes["Conventions"], "AMBER")
            self.assertEqual(f.variables["coordinates"].attributes["units"], "angstrom")
            np.testing.assert_array_equal(f.read("spatial_ids"), [1, 2, 3])
            np.testing.assert_array_equal(f.read("coordinates", 1), frames[1])
            np.testing.assert_array_equal(f.read("coordinates"), frames)
            np.testing.assert_array_equal(f.read("time"), times)
            self.assertEqual(f.read("coordinates").dtype.byteorder, "=")

    def test_errors(self):
        bad = self.dir / "bad.nc"
        bad.write_bytes(b"HDF\x01" + b"\0" * 64)
        with self.assertRaises(NetCDFError):
            NetCDF.open(bad)
        good = self.dir / "one.nc"
        write_netcdf(good, {"atom": 2, "spatial": 3},
                     {"coordinates": (["atom", "spatial"], np.ones((2, 3), dtype=">f4"), {})})
        f = NetCDF.open(good)
        with self.assertRaises(KeyError):
            f.read("velocities")
        good.write_bytes(good.read_bytes()[:-8])
        with self.assertRaises(NetCDFError):
            NetCDF.open(good).read("coordinates")

    def test_a_header_longer_than_its_first_read(self):
        path, times = self.dir / "long.nc", np.array([0.1, 0.2], dtype=">f4")
        for size in (HEADER_READ - 200, HEADER_READ, 5 * HEADER_READ):  # about one read, one and a bit, several
            with self.subTest(size=size):
                history = "x" * size
                write_netcdf(path, {"frame": 0}, {"time": (["frame"], times, {"units": "picosecond"})}, records=2,
                             attributes={"history": history})
                f = NetCDF.open(path)
                self.assertEqual((f.records, f.attributes["history"]), (2, history))
                np.testing.assert_array_equal(f.read("time"), times)
                path.write_bytes(path.read_bytes()[:size - 100])
                with self.assertRaises(NetCDFError) as refused:
                    NetCDF.open(path)
                self.assertEqual(str(refused.exception), f"{path}: truncated header")


class AmberTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.parm = self.dir / "system.parm7"
        write_parm7(self.parm, ATOMS, RESIDUES, BONDS_H, BONDS)

    def test_topology(self):
        s = amber.read_parm7(self.parm)
        self.assertEqual(s.title, "test system")
        self.assertEqual(list(s.names), [a[0] for a in ATOMS])
        self.assertEqual(list(s.elements), [a[1] for a in ATOMS])
        self.assertEqual(list(s.residue_index), [0, 0, 0, 1, 2, 2])
        self.assertEqual(sorted(map(tuple, s.bonds.tolist())), sorted(BONDS_H + BONDS))
        np.testing.assert_allclose(s.charges, [a[3] for a in ATOMS], atol=1e-6)
        self.assertEqual(list(s.categories()), [WATER] * 3 + [ION] + [LIGAND] * 2)

    def test_elements_from_masses_when_numbers_are_missing(self):
        write_parm7(self.parm, ATOMS, RESIDUES, BONDS_H, BONDS, with_numbers=False)
        self.assertEqual(list(amber.read_parm7(self.parm).elements), [a[1] for a in ATOMS])

    def test_an_atom_without_number_says_nothing_of_the_others(self):
        # Repartitioned masses (a methyl's carbon of 5.96 u, near lithium's) and a water's extra point.
        atoms = [("O", 8, 16.0, 0.0), ("H1", 1, 3.024, 0.6), ("H2", 1, 3.024, 0.6), ("EPW", 0, 0.0, -1.2), ("C1", 6, 5.962, 0.0),
                 ("H1", 1, 3.024, 0.0), ("S1", 0, 32.06, 0.0)]
        for missing in (0, -1):
            write_parm7(self.parm, [(name, number or missing, *more) for name, number, *more in atoms], [("WAT", 0), ("LIG", 4)],
                        [(0, 1), (0, 2), (4, 5)], [(0, 3), (4, 6)])
            s = amber.read_parm7(self.parm)
            self.assertEqual(s.elements[[0, 1, 2, 4, 5, 6]].tolist(), [8, 1, 1, 6, 1, 16])  # the sulfur by its mass
            self.assertEqual(s.elements.dtype, np.uint8)
            self.assertEqual(s.categories().tolist(), [WATER] * 4 + [LIGAND] * 3)

    def test_ascii_restart_with_box(self):
        rst = self.dir / "system.rst7"
        write_rst7(rst, XYZ, [40.0, 41.0, 42.0, 90.0, 90.0, 90.0])
        s = amber.load(self.parm, rst)
        np.testing.assert_allclose(s.positions, XYZ, atol=1e-6)
        np.testing.assert_allclose(s.box, [40, 41, 42, 90, 90, 90])

    def test_ascii_restart_with_numbers_that_did_not_fit(self):
        rst, stars = self.dir / "system.rst7", "*" * 12
        write_rst7(rst, XYZ, [40.0, 41.0, 42.0, 90.0, 90.0, 90.0])
        whole = rst.read_text()
        one = whole.replace("   0.7572000", stars)  # the second atom's y
        every = "\n".join(whole.split("\n")[:2] + [stars * 6] * 3) + "\n"
        for text, lost in ((one, [[1, 1]]), (every, [[i, d] for i in range(6) for d in range(3)])):
            rst.write_text(text)
            s = amber.load(self.parm, rst)
            self.assertEqual(np.argwhere(np.isnan(s.positions)).tolist(), lost)
            with self.assertRaisesRegex(ValueError, f"^no position for {len({i for i, _ in lost})} of its 6 atoms: "):
                scene.encode(s)
        rst.write_text(whole.replace("  40.0000000  41.0000000  42.0000000", stars * 3))
        s = amber.load(self.parm, rst)
        np.testing.assert_array_equal(s.box, [np.nan, np.nan, np.nan, 90, 90, 90])
        header, arrays = scene.decode(scene.encode(s))  # its atoms open, without a box
        self.assertIsNone(header["box"])
        np.testing.assert_allclose(arrays["positions"], XYZ, atol=1e-6)

    def test_netcdf_restart(self):
        rst = self.dir / "system.ncrst"
        write_netcdf(rst, {"atom": 6, "spatial": 3, "cell_spatial": 3, "cell_angular": 3},
                     {"coordinates": (["atom", "spatial"], XYZ.astype(">f8"), {}),
                      "cell_lengths": (["cell_spatial"], np.array([50.0, 50.0, 60.0], dtype=">f8"), {}),
                      "cell_angles": (["cell_angular"], np.array([90.0, 90.0, 90.0], dtype=">f8"), {})})
        s = amber.load(self.parm, rst)
        np.testing.assert_allclose(s.positions, XYZ, atol=1e-6)
        np.testing.assert_allclose(s.box, [50, 50, 60, 90, 90, 90])

    def test_restart_must_match_the_topology(self):
        rst = self.dir / "short.rst7"
        write_rst7(rst, XYZ[:4])
        with self.assertRaises(amber.TopologyError):
            amber.load(self.parm, rst)

    def test_missing_flag(self):
        text = self.parm.read_text()
        self.parm.write_text(text.replace("%FLAG ATOM_NAME", "%FLAG ATOM_NAMES"))
        with self.assertRaises(amber.TopologyError):
            amber.read_parm7(self.parm)

    def assert_same_structure(self, got, want):
        self.assertEqual(got.title, want.title)
        for key in ("names", "elements", "residue_index", "residue_names", "residue_numbers", "chains", "positions",
                    "bonds", "charges"):
            a, b = getattr(got, key), getattr(want, key)
            self.assertEqual((a.dtype, a.shape, a.tobytes()), (b.dtype, b.shape, b.tobytes()), key)

    def test_comments_before_the_format_change_nothing(self):
        text, want = self.parm.read_text(), amber.read_parm7(self.parm)
        cmap = "%FLAG CMAP_PARAMETER_01\n%COMMENT  Gly CMAP\n%FORMAT(8F9.5)\n  0.82366  1.09817\n"
        note = "%COMMENT  a note\n"
        cases = {"as tleap writes ff19SB": text + cmap,
                 "one, on a flag the reader uses": text.replace("%FLAG ATOM_NAME\n", "%FLAG ATOM_NAME\n" + note),
                 "one on every flag": text.replace("\n%FORMAT", "\n" + note + "%FORMAT"),
                 "several on every flag": text.replace("\n%FORMAT", "\n" + note + "%COMMENT\n" + note + "%FORMAT"),
                 "one that names a format": text.replace("\n%FORMAT", "\n%COMMENT was %FORMAT(3I5)\n%FORMAT"),
                 "one that names a flag": text.replace("\n%FORMAT", "\n%COMMENT see %FLAG MASS\n%FORMAT")}
        for what, changed in cases.items():
            self.assertNotEqual(changed, text)
            for newline in ("\n", "\r\n"):
                with self.subTest(what, newline=newline):
                    self.parm.write_bytes(changed.replace("\n", newline).encode("ascii"))
                    self.assert_same_structure(amber.read_parm7(self.parm), want)

    def test_a_comment_does_not_stand_for_the_format(self):
        text = self.parm.read_text()
        names = "%FLAG ATOM_NAME\n%FORMAT(20a4)\n"
        self.assertIn(names, text)
        cases = [("ATOM_NAME", text.replace(names, "%FLAG ATOM_NAME\n%COMMENT  a note\n")),
                 ("ATOM_NAME", text.replace(names, "%FLAG ATOM_NAME\n%COMMENT %FORMAT(20a4)\n")),
                 ("ATOM_NAME", text.replace(names, "%FLAG ATOM_NAME\n%COMMENT  a note\nO   \n%FORMAT(20a4)\n")),
                 ("IPOL", text.replace("%FORMAT(i2,a78)", "%COMMENT  a note"))]  # a flag the reader never uses
        cases += [("LAST", text + "%FLAG LAST" + end) for end in ("", "\n", "\n%COMMENT  a note", "\n%COMMENT\n")]
        for flag, changed in cases:
            with self.subTest(flag, end=changed[-30:]):
                self.parm.write_text(changed)
                with self.assertRaisesRegex(amber.TopologyError, f"flag {flag} has no %FORMAT line"):
                    amber.read_parm7(self.parm)


def _assembled(atoms):
    """assemble() over (name, element, chain, number, residue name, x) tuples, the atoms on a line along x."""
    names = [a[0] for a in atoms]
    return pdb.assemble("runs", names, np.array([a[1] for a in atoms], dtype=np.uint8), [a[2] for a in atoms],
                        [a[3] for a in atoms], [""] * len(atoms), [a[4] for a in atoms],
                        np.array([(a[5], 0.0, 0.0) for a in atoms], dtype=np.float64), None, 1)


class HydrogenRunsTest(unittest.TestCase):
    """Runs of hydrogens written after their residues, as Open Babel writes a receptor's."""

    def test_a_run_of_hydrogens_joins_its_residue_in_file_order(self):
        s = _assembled([("N", 7, "A", 1, "ALA", 0.0), ("CA", 6, "A", 1, "ALA", 1.46),
                        ("N", 7, "A", 2, "GLY", 10.0), ("CA", 6, "A", 2, "GLY", 11.46),
                        ("H", 1, "A", 1, "ALA", -1.0), ("HA", 1, "A", 1, "ALA", 2.5), ("H", 1, "A", 2, "GLY", 9.0)])
        self.assertEqual(list(s.residue_index), [0, 0, 1, 1, 0, 0, 1])
        self.assertEqual(list(s.names), ["N", "CA", "N", "CA", "H", "HA", "H"])
        self.assertEqual(list(s.residue_names), ["ALA", "GLY"])
        self.assertEqual(list(s.residue_numbers), [1, 2])
        self.assertEqual(list(s.chains), ["A", "A"])
        self.assertIn((0, 4), map(tuple, s.bonds.tolist()))
        self.assertIn((1, 5), map(tuple, s.bonds.tolist()))
        self.assertIn((2, 6), map(tuple, s.bonds.tolist()))

    def test_a_run_of_hydrogens_joins_the_latest_residue_with_its_key(self):
        s = _assembled([("C1", 6, "L", 5, "UNL", 0.0), ("N", 7, "A", 1, "ALA", 20.0),
                        ("C1", 6, "L", 5, "UNL", 40.0), ("O", 8, "W", 1, "HOH", 60.0),
                        ("H1", 1, "L", 5, "UNL", 41.0)])
        self.assertEqual(list(s.residue_index), [0, 1, 2, 3, 2])
        self.assertEqual(list(s.residue_names), ["UNL", "ALA", "UNL", "HOH"])
        self.assertEqual(s.bonds.tolist(), [[2, 4]])

    def test_a_joined_hydrogen_bonds_only_within_its_residue(self):
        s = _assembled([("OD2", 8, "A", 20, "ASH", 0.0), ("OE1", 8, "A", 41, "GLU", 2.43),
                        ("HD2", 1, "A", 20, "ASH", 1.08)])
        self.assertEqual(list(s.residue_index), [0, 1, 0])
        self.assertEqual(s.bonds.tolist(), [[0, 2]])

    def test_a_joined_hydrogen_bonds_to_a_real_atom_not_a_virtual_site(self):
        # A 4-point water: the virtual site EP (atomic number 0) sits 0.15 A from the oxygen, nearer the hydrogen.
        s = _assembled([("O", 8, "W", 1, "HOH", 0.0), ("EP", 0, "W", 1, "HOH", 0.15),
                        ("N", 7, "A", 1, "ALA", 20.0),
                        ("H1", 1, "W", 1, "HOH", 0.96)])
        self.assertEqual(list(s.residue_index), [0, 0, 1, 0])
        self.assertEqual([bond for bond in s.bonds.tolist() if 3 in bond], [[0, 3]])

    def test_a_water_numbered_alike_stays_apart(self):
        s = _assembled([("O", 8, "W", 1, "HOH", 0.0), ("H1", 1, "W", 1, "HOH", 0.96),
                        ("N", 7, "A", 1, "ALA", 20.0),
                        ("O", 8, "W", 1, "HOH", 40.0), ("H1", 1, "W", 1, "HOH", 40.96)])
        self.assertEqual(list(s.residue_index), [0, 0, 1, 2, 2])
        self.assertEqual(list(s.residue_numbers), [1, 1, 1])

    def test_a_mixed_run_stays_apart(self):
        s = _assembled([("N", 7, "A", 2, "GLY", 0.0), ("CA", 6, "A", 2, "GLY", 1.46),
                        ("O", 8, "W", 1, "HOH", 20.0),
                        ("HA2", 1, "A", 2, "GLY", 40.0), ("CB", 6, "A", 2, "GLY", 41.0)])
        self.assertEqual(list(s.residue_index), [0, 0, 1, 2, 2])
        self.assertEqual(list(s.names), ["N", "CA", "O", "HA2", "CB"])

    def test_the_docking_receptor_reads_as_its_residues(self):
        path = Path(__file__).parent / "data" / "poses" / "3PTB_receptor.pdbqt"
        s = formats.load(path)
        lines = [line for line in path.read_text().splitlines() if line.startswith(("ATOM", "HETATM"))]
        self.assertEqual(s.atom_count, len(lines))
        xyz = np.array([(float(x[30:38]), float(x[38:46]), float(x[46:54])) for x in lines])
        np.testing.assert_allclose(s.positions, xyz, atol=1e-3)
        self.assertEqual(len(s.residue_names), 223)
        hydrogen = s.elements == 1
        degree = np.bincount(s.bonds.ravel(), minlength=s.atom_count)
        self.assertTrue((degree[hydrogen] == 1).all())
        a, b = s.bonds[:, 0], s.bonds[:, 1]
        touching = hydrogen[a] | hydrogen[b]
        self.assertTrue((s.residue_index[a[touching]] == s.residue_index[b[touching]]).all())


def _end(name: str, residue: str, number: int, alt: str = " ", icode: str = " ") -> str:
    """Columns 13 to 27 of a PDB record: an atom of chain A."""
    return f"{name:<4}{alt}{residue:>3} A{number:4d}{icode}"


def _link(a: str, b: str, copies: str = "  1555   1555") -> str:
    return f"LINK        {a}               {b}  {copies}  2.00"


# A magnesium and what the links may name: its element, name, residue, number, alternate location, insertion code and x.
_SITE = [("O", " OG ", "SER", 5, "A", " ", 2.0), ("O", " OG ", "SER", 5, "B", " ", -2.0),
         ("O", " O  ", "GLY", 7, " ", " ", 3.0), ("O", " O  ", "GLY", 7, " ", "A", 3.5),
         ("MG", "MG  ", " MG", 9, " ", " ", 0.0)]
_OG, _O, _OA, _MG = range(4)  # as read: one location of SER's OG


class DeclaredBondsTest(unittest.TestCase):
    """The metals' bonds that a file declares: LINK records and _struct_conn."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)

    def pdb(self, before: list[str], after: list[str] = ()):
        atoms = [f"HETATM{k:5d} {_end(name, residue, number, alt, icode)}   {x:8.3f}{0:8.3f}{0:8.3f}{1:6.2f}{0:6.2f}"
                 f"          {element:>2}" for k, (element, name, residue, number, alt, icode, x) in enumerate(_SITE, 1)]
        path = self.dir / "site.pdb"
        path.write_text("\n".join([*before, "MODEL        1", *atoms, "ENDMDL", *after, "END", ""]))
        return pdb.read_pdb(path)

    def cif(self, rows: list[str], tags: str = "", author: bool = True):
        """The site, whose labels are other chains and numbers than the author's; the links' columns in `tags`."""
        columns = ("type_symbol label_atom_id label_alt_id label_comp_id label_asym_id label_seq_id pdbx_PDB_ins_code "
                   "Cartn_x Cartn_y Cartn_z") + (" auth_asym_id auth_seq_id auth_atom_id" if author else "")
        lines = ["data_site", "loop_", *(f"_atom_site.{tag}" for tag in columns.split())]
        for element, name, residue, number, alt, icode, x in _SITE:
            said = [element, name.strip(), alt.strip() or ".", residue.strip(), "L", number + 100, icode.strip() or "?", x, 0, 0]
            lines.append(" ".join(map(str, said + (["A", number, "X" + name.strip()] if author else []))))
        tags = tags or ("conn_type_id ptnr1_auth_asym_id ptnr1_auth_seq_id ptnr1_label_atom_id pdbx_ptnr1_label_alt_id "
                        "pdbx_ptnr1_PDB_ins_code ptnr1_symmetry ptnr2_auth_asym_id ptnr2_auth_seq_id "
                        "ptnr2_label_atom_id ptnr2_symmetry")
        lines += ["loop_", *(f"_struct_conn.{tag}" for tag in tags.split()), *rows]
        path = self.dir / "site.cif"
        path.write_text("\n".join([*lines, ""]))
        return mmcif.read_mmcif(path)

    def assertHeld(self, structure, *atoms: int):
        """The magnesium's bonds: to these atoms."""
        if not atoms:
            self.assertIsNone(structure.coordination)
            return
        self.assertEqual(structure.coordination.tolist(), [[k, _MG] for k in atoms])
        self.assertEqual(structure.coordination.dtype, np.int32)
        self.assertFalse(np.isin(structure.bonds, _MG).any())

    def test_link_records_before_and_after_the_atoms(self):
        mg = _end("MG  ", " MG", 9)
        self.assertHeld(self.pdb([]))
        self.assertHeld(self.pdb([_link(mg, _end(" O  ", "GLY", 7))]), _O)
        self.assertHeld(self.pdb([], [_link(_end(" O  ", "GLY", 7), mg)]), _O)
        self.assertHeld(self.pdb([_link(mg, _end(" O  ", "GLY", 7))], [_link(mg, _end(" OG ", "SER", 5))]), _OG, _O)

    def test_link_records_that_do_not_count(self):
        mg, o = _end("MG  ", " MG", 9), _end(" O  ", "GLY", 7)
        self.assertHeld(self.pdb([_link(mg, o, "  1555   2655")]))  # another copy of the crystal
        self.assertHeld(self.pdb([_link(mg, o, "  2655   2655")]), _O)  # one and the same copy
        self.assertHeld(self.pdb([_link(mg, o, "             ").rstrip()]), _O)  # none said
        self.assertHeld(self.pdb([f"LINK        {mg}               {o}"]), _O)  # nor its columns
        self.assertHeld(self.pdb([_link(mg, _end(" OG ", "SER", 5, "B"))]))  # a location not read
        self.assertHeld(self.pdb([_link(mg, _end(" OG ", "SER", 5, "A"))]), _OG)
        self.assertHeld(self.pdb([_link(mg, _end(" O  ", "GLY", 7, " ", "A"))]), _OA)  # an insertion code
        self.assertHeld(self.pdb([_link(mg, _end(" O  ", "GLY", 7, "A"))]))  # a location the atom has not
        for other in (_end(" OX ", "GLY", 7), _end(" O  ", "ALA", 7), _end(" O  ", "GLY", 8)):  # no atom of the file
            self.assertHeld(self.pdb([_link(mg, other)]))
        self.assertHeld(self.pdb(["LINK", "LINK        what is this"]))

    def test_struct_conn(self):
        def row(kind="metalc", name="O", number="7", alt="?", icode="?", copy="1_555"):
            return f"{kind} A {number} {name} {alt} {icode} {copy} A 9 MG 1_555"
        self.assertHeld(self.cif([]))
        self.assertHeld(self.cif([row()]), _O)
        self.assertHeld(self.cif([row("covale")]), _O)
        self.assertHeld(self.cif([row("covale_base"), row(name="OG", number="5")]), _OG, _O)
        for kind in ("hydrog", "disulf", "?"):
            self.assertHeld(self.cif([row(kind)]))
        self.assertHeld(self.cif([row(copy="2_655")]))
        self.assertHeld(self.cif([row(name="OG", number="5", alt="B")]))
        self.assertHeld(self.cif([row(name="OG", number="5", alt="A")]), _OG)
        self.assertHeld(self.cif([row(icode="A")]), _OA)
        self.assertHeld(self.cif([row(number="8")]))
        self.assertHeld(self.cif([row(name="XO")]))  # the label's name, not the author's
        self.assertHeld(self.cif([row(number="107")]))  # the author's number, not the label's

    def test_struct_conn_by_its_labels(self):
        tags = ("conn_type_id ptnr1_label_asym_id ptnr1_label_seq_id ptnr1_label_atom_id ptnr2_label_asym_id "
                "ptnr2_label_seq_id ptnr2_label_atom_id")
        for author in (True, False):
            self.assertHeld(self.cif(["metalc L 109 MG L 107 O"], tags, author), _O)
            self.assertHeld(self.cif(["metalc L 109 MG L 7 O"], tags, author))

    def test_struct_conn_by_one_of_the_authors_and_one_of_the_labels(self):
        ends = [f"ptnr{p}_{tag}" for p in (1, 2)
                for tag in ("auth_asym_id", "auth_seq_id", "label_asym_id", "label_seq_id", "label_atom_id")]
        tags = " ".join(["conn_type_id", *ends])
        named = ("A {0} L 10{0}", "? {0} L 10{0}", "? {0} L ?", "A ? L 10{0}", "A ? ? 10{0}", "? ? L 10{0}")
        for mg in named:
            for o in named:
                self.assertHeld(self.cif([f"metalc {mg.format(9)} MG {o.format(7)} O"], tags), _O)
        # The label's chain is not the author's, nor its number; and a chain not said is not any chain.
        for o in ("? 7 A 107", "? 107 L 107", "A ? L 7", "A ? A 107", "L ? L 107", "? 7 ? 107"):
            self.assertHeld(self.cif([f"metalc A 9 L 109 MG {o} O"], tags))

    def test_the_entries_without_some_of_the_authors_columns(self):
        for entry, count in (("3PTB", 6), ("4HHB", 4)):
            path = Path(__file__).parent / "data" / "pdb" / f"{entry}.cif"
            s = mmcif.read_mmcif(path)
            whole = s.coordination.tolist()
            self.assertEqual(len(whole), count)
            # The labels number no water: without the author's number, which one a link means is not said.
            numbered = [pair for pair in whole if "HOH" not in s.residue_names[s.residue_index[pair]]]
            self.assertEqual(len(numbered), 4)
            for lost, held in ((("asym",), whole), (("seq",), numbered), (("asym", "seq"), numbered)):
                text = path.read_text()
                for tag in (f"_struct_conn.ptnr{p}_auth_{which}_id" for p in (1, 2) for which in lost):
                    self.assertIn(tag, text)
                    text = text.replace(tag, tag + "_lost")
                changed = self.dir / path.name
                changed.write_text(text)
                self.assertEqual(mmcif.read_mmcif(changed).coordination.tolist(), held, (entry, lost))

    def test_the_entries_declare_the_same_in_both_formats(self):
        entries = Path(__file__).parent / "data" / "pdb"
        for entry, held in (("4HHB", {("FE", "NE2")}), ("3PTB", {("CA", "O"), ("CA", "OE1"), ("CA", "OE2")}),
                            ("6LU7", None), ("1L2Y", None)):
            found = []
            for s in (pdb.read_pdb(entries / f"{entry}.pdb"), mmcif.read_mmcif(entries / f"{entry}.cif")):
                pairs = s.coordination.tolist() if s.coordination is not None else []
                found.append({frozenset((str(s.names[k]), str(s.chains[s.residue_index[k]]),
                                         int(s.residue_numbers[s.residue_index[k]])) for k in pair) for pair in pairs})
            self.assertEqual(found[0], found[1], entry)
            self.assertEqual({tuple(sorted(name for name, _, _ in pair)) for pair in found[0]}, held or set(), entry)
            self.assertEqual(len(found[0]), {"4HHB": 4, "3PTB": 6}.get(entry, 0))

    def test_a_docking_receptor_in_pdbqt_is_given_none(self):
        self.assertIsNone(_assembled([("ZN", 30, "A", 1, "ZN", 0.0), ("O", 8, "A", 2, "HOH", 2.0)]).coordination)


if __name__ == "__main__":
    unittest.main()
