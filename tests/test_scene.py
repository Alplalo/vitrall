"""The binary scene the view loads, tiling, and what each atom is."""
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_parm7, write_rst7
from vitrall import scene
from vitrall.readers import amber
from vitrall.model import ION, LIGAND, LIPID, LIPID_REPEATS, PROTEIN, WATER, Structure

# Shared with the view's tests (web/test), which decode it in TypeScript.
FIXTURE = Path(__file__).parent / "data" / "tiny.vtrl"


def tiny() -> Structure:
    folder = Path(tempfile.mkdtemp())
    write_parm7(folder / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
    write_rst7(folder / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
    return amber.load(folder / "t.parm7", folder / "t.rst7")


def named(names: list[str], residue_index: list[int], residue_names: list[str], numbers: list[int],
          chains: list[str]) -> Structure:
    """Carbon atoms in a line, with the names given."""
    n = len(names)
    return Structure(title="named", names=np.array(names), elements=np.full(n, 6, np.uint8),
                     residue_index=np.array(residue_index, dtype=np.int32), residue_names=np.array(residue_names),
                     residue_numbers=np.array(numbers, dtype=np.int32), chains=np.array(chains),
                     positions=np.stack([np.arange(n), np.zeros(n), np.zeros(n)], axis=1).astype(np.float32),
                     bonds=np.zeros((0, 2), np.int32))


class SceneTest(unittest.TestCase):
    def test_round_trip(self):
        s = tiny()
        data = scene.encode(s)
        self.assertEqual(data[:4], b"VTRL")
        header, arrays = scene.decode(data)
        self.assertEqual(header["atoms"], 6)
        self.assertEqual(header["bonds"], 3)
        self.assertEqual(header["box"], [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        np.testing.assert_allclose(header["bounds"], [XYZ.min(axis=0), XYZ.max(axis=0)], atol=1e-6)
        for spec in header["arrays"].values():
            self.assertEqual(spec["offset"] % 16, 0)  # typed-array views need aligned offsets
        np.testing.assert_allclose(arrays["positions"], XYZ, atol=1e-6)
        self.assertEqual(arrays["elements"].tolist(), [a[1] for a in ATOMS])
        self.assertEqual(arrays["categories"].tolist(), s.categories().tolist())
        self.assertEqual(arrays["bonds"].tolist(), s.bonds.tolist())
        self.assertAlmostEqual(float(arrays["radii"][0]), 1.52, places=5)  # oxygen

    def test_names_of_the_tiny_system(self):
        header, arrays = scene.decode(scene.encode(tiny()))
        self.assertEqual(header["version"], 2)
        self.assertEqual(header["names"], {"atoms": ["O", "H1", "H2", "Na+", "C1", "CL1"],
                                           "residues": ["WAT", "Na+", "LIG"], "chains": [""]})
        self.assertEqual(arrays["atom_names"].tolist(), [0, 1, 2, 3, 4, 5])
        self.assertEqual(arrays["residue_names"].tolist(), [0, 1, 2])
        self.assertEqual(arrays["residue_chains"].tolist(), [0, 0, 0])
        self.assertEqual(arrays["residue_numbers"].tolist(), [1, 2, 3])
        for name, dtype in (("atom_names", "u2"), ("residue_names", "u2"), ("residue_chains", "u2"),
                            ("residue_numbers", "i4")):
            self.assertEqual(header["arrays"][name]["dtype"], dtype)
            self.assertEqual(header["arrays"][name]["offset"] % 16, 0)

    def test_names_in_order_of_first_appearance(self):
        # Three residues in two chains (one of them the empty chain), names repeated out of sorted order.
        s = named(["N", "CA", "C", "O", "N", "CA", "OW", "HW"], [0, 0, 0, 0, 1, 1, 2, 2],
                  ["THR", "GLY", "WAT"], [7, -2, 41752], ["B", "", "B"])
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(header["names"], {"atoms": ["N", "CA", "C", "O", "OW", "HW"],
                                           "residues": ["THR", "GLY", "WAT"], "chains": ["B", ""]})
        self.assertEqual(arrays["atom_names"].tolist(), [0, 1, 2, 3, 0, 1, 4, 5])
        self.assertEqual(arrays["residue_names"].tolist(), [0, 1, 2])
        self.assertEqual(arrays["residue_chains"].tolist(), [0, 1, 0])
        self.assertEqual(arrays["residue_numbers"].dtype, np.dtype("<i4"))
        self.assertEqual(arrays["residue_numbers"].tolist(), [7, -2, 41752])
        # The empty chain first is an entry like any other.
        s = named(["C1", "C2", "C1"], [0, 1, 2], ["LIG", "LIG", "ZN"], [1, 2, 3], ["", "A", ""])
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(header["names"], {"atoms": ["C1", "C2"], "residues": ["LIG", "ZN"], "chains": ["", "A"]})
        self.assertEqual(arrays["atom_names"].tolist(), [0, 1, 0])
        self.assertEqual(arrays["residue_names"].tolist(), [0, 0, 1])
        self.assertEqual(arrays["residue_chains"].tolist(), [0, 1, 0])

    def test_names_round_trip(self):
        s = tiny()
        tiled = scene.tile(s, 2, 2)
        for structure in (s, tiled):
            header, arrays = scene.decode(scene.encode(structure))
            tables = header["names"]
            self.assertEqual([tables["atoms"][k] for k in arrays["atom_names"]], structure.names.tolist())
            self.assertEqual([tables["residues"][k] for k in arrays["residue_names"]], structure.residue_names.tolist())
            self.assertEqual([tables["chains"][k] for k in arrays["residue_chains"]], structure.chains.tolist())
            self.assertEqual(arrays["residue_numbers"].tolist(), structure.residue_numbers.tolist())
            self.assertEqual(arrays["atom_names"].shape, (structure.atom_count,))
            self.assertEqual(arrays["residue_names"].shape, (len(structure.residue_names),))

    def test_index_type_switches_to_u4_past_65535_names(self):
        n = 65536
        s = named([f"X{k}" for k in range(n)], [0] * n, ["BIG"], [1], ["A"])
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(len(header["names"]["atoms"]), n)
        self.assertEqual(header["names"]["atoms"][:3], ["X0", "X1", "X2"])
        self.assertEqual(header["arrays"]["atom_names"]["dtype"], "u4")
        self.assertEqual(arrays["atom_names"].dtype, np.dtype("<u4"))
        self.assertEqual(arrays["atom_names"].tolist(), list(range(n)))
        self.assertEqual(header["arrays"]["residue_names"]["dtype"], "u2")
        self.assertEqual(header["arrays"]["residue_chains"]["dtype"], "u2")
        # One name fewer stays u2: 65535 entries is the largest table u2 indexes.
        s = named([f"X{k}" for k in range(n - 1)] + ["X0"], [0] * n, ["BIG"], [1], ["A"])
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(len(header["names"]["atoms"]), n - 1)
        self.assertEqual(header["arrays"]["atom_names"]["dtype"], "u2")
        self.assertEqual(int(arrays["atom_names"][-1]), 0)
        self.assertEqual(int(arrays["atom_names"][-2]), n - 2)

    def test_other_versions_are_refused(self):
        data = bytearray(scene.encode(tiny()))
        data[4:8] = (1).to_bytes(4, "little")
        with self.assertRaisesRegex(ValueError, "scene version 1, expected 2"):
            scene.decode(bytes(data))

    def test_shared_fixture_is_current(self):
        self.assertEqual(FIXTURE.read_bytes(), scene.encode(tiny()),
                         "regenerate it with: python tests/test_scene.py --write")

    def test_atoms_without_position_are_counted_and_refused(self):
        self.assertEqual(scene.unplaced(tiny().positions), 0)
        for lost, count in (({(1, 2): np.nan}, 1), ({(5, 0): np.inf}, 1), ({(5, 1): -np.inf}, 1),
                            ({(3, 0): np.nan, (3, 2): np.inf}, 1), ({(0, 0): np.nan, (4, 1): np.inf}, 2),
                            ({...: np.nan}, 6)):
            with self.subTest(lost=lost):
                s = tiny()
                for at, value in lost.items():
                    s.positions[at] = value
                self.assertEqual(scene.unplaced(s.positions), count)
                with self.assertRaises(ValueError) as refused:
                    scene.encode(s)
                self.assertEqual(str(refused.exception),
                                 f"no position for {count} of its 6 atoms: the run that wrote it blew up")

    def test_a_cell_that_is_not_finite_is_none(self):
        s = tiny()
        s.box = None
        without, tiled = scene.encode(s), scene.encode(scene.tile(s, 2, 1))
        for k, value in ((0, np.nan), (5, np.inf)):
            s.box = np.array([30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
            s.box[k] = value
            self.assertEqual(scene.encode(s), without)
            self.assertEqual(scene.encode(scene.tile(s, 2, 1)), tiled)

    def test_tile(self):
        s = tiny()
        t = scene.tile(s, 2, 3)
        self.assertEqual(t.atom_count, 36)
        self.assertEqual(t.bonds.shape, (18, 2))
        np.testing.assert_allclose(t.positions[6 * 3], s.positions[0] + [30.0, 0.0, 0.0], atol=1e-5)
        self.assertEqual(t.bonds[3:6].tolist(), (s.bonds + 6).tolist())
        self.assertEqual(int(t.residue_index[6]), 3)
        t.check()

    def test_the_bonds_of_the_metals_are_an_array_of_their_own(self):
        s = tiny()
        without = scene.encode(s)
        self.assertNotIn("coordination", scene.decode(without)[0]["arrays"])
        s.coordination = np.zeros((0, 2), np.int32)
        self.assertEqual(scene.encode(s), without)  # none: byte for byte as before
        s.coordination = np.array([[0, 3], [3, 5]], np.int32)
        header, arrays = scene.decode(scene.encode(s))
        self.assertEqual(header["arrays"]["coordination"]["dtype"], "u4")
        self.assertEqual(header["arrays"]["coordination"]["offset"] % 16, 0)
        self.assertEqual(arrays["coordination"].tolist(), [[0, 3], [3, 5]])
        self.assertEqual((header["bonds"], arrays["bonds"].tolist()), (3, s.bonds.tolist()))
        for wrong in ([[0, 6]], [[-1, 3]]):
            s.coordination = np.array(wrong, np.int32)
            with self.assertRaisesRegex(ValueError, "a bond names an atom out of range"):
                scene.encode(s)

    def test_tile_repeats_the_bonds_of_the_metals(self):
        s = tiny()
        self.assertIsNone(scene.tile(s, 2, 1).coordination)
        s.coordination = np.array([[0, 3]], np.int32)
        t = scene.tile(s, 3, 1)
        self.assertEqual(t.coordination.tolist(), [[0, 3], [6, 9], [12, 15]])
        self.assertEqual(t.coordination.dtype, np.int32)
        self.assertEqual(t.bonds.shape, (9, 2))

    def test_repeated_unknown_residues_are_membrane(self):
        def structure(copies: int) -> Structure:
            n = copies
            return Structure(title="x", names=np.array(["C1"] * n), elements=np.full(n, 6, np.uint8),
                             residue_index=np.arange(n, dtype=np.int32), residue_names=np.array(["PIMA"] * n),
                             residue_numbers=np.arange(1, n + 1, dtype=np.int32), chains=np.array([""] * n),
                             positions=np.zeros((n, 3), np.float32), bonds=np.zeros((0, 2), np.int32))

        self.assertEqual(set(structure(LIPID_REPEATS).categories()), {LIPID})
        self.assertEqual(set(structure(1).categories()), {LIGAND})


def chained(residues: list[tuple[str, str]]) -> Structure:
    """One atom per residue, given as (name, chain id) pairs."""
    n = len(residues)
    return Structure(title="x", names=np.array(["CA"] * n), elements=np.full(n, 6, np.uint8),
                     residue_index=np.arange(n, dtype=np.int32),
                     residue_names=np.array([name for name, _ in residues]),
                     residue_numbers=np.arange(1, n + 1, dtype=np.int32),
                     chains=np.array([chain for _, chain in residues]),
                     positions=np.zeros((n, 3), np.float32), bonds=np.zeros((0, 2), np.int32))


N3 = ["02J", "ALA", "VAL", "LEU", "PJE", "010"]  # 6LU7's inhibitor, chain C


class PeptideLigandTest(unittest.TestCase):
    def test_short_chain_with_a_ligand_residue_is_all_ligand(self):
        s = chained([(name, "C") for name in ["ALA", "VAL", "LEU", "GLY", "SER", "PJE"]])
        self.assertEqual(s.categories().tolist(), [LIGAND] * 6)
        self.assertEqual(chained([(name, "C") for name in N3]).categories().tolist(), [LIGAND] * 6)

    def test_short_chain_of_standard_residues_is_protein(self):
        s = chained([(name, "B") for name in ["ALA", "VAL", "LEU", "GLY", "SER", "THR"]])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 6)

    def test_long_chain_keeps_its_protein(self):
        s = chained([("ALA", "A")] * 12 + [("PJE", "A")])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 12 + [LIGAND])
        # Ten residues are not fewer than ten.
        s = chained([("ALA", "A")] * 9 + [("PJE", "A")])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 9 + [LIGAND])

    def test_blank_chain_id_is_unchanged(self):
        s = chained([(name, "") for name in N3])
        self.assertEqual(s.categories().tolist(), [LIGAND, PROTEIN, PROTEIN, PROTEIN, LIGAND, LIGAND])

    def test_waters_and_ions_keep_their_category(self):
        s = chained([(name, "C") for name in N3] + [("HOH", "C"), ("ZN", "C")])
        s.elements[6] = 8  # a water has no carbon
        self.assertEqual(s.categories().tolist(), [LIGAND] * 6 + [WATER, ION])

    def test_repeated_copies_of_a_modified_peptide_stay_ligand(self):
        # Five copies bring DAL to LIPID_REPEATS; each short chain still holds a ligand by name.
        peptide = ["ALA", "DAL", "VAL", "DAL", "LEU", "GLY"]
        s = chained([(name, chain) for chain in "CDEFG" for name in peptide])
        self.assertEqual(s.categories().tolist(), [LIGAND] * 30)
        # Outside such chains the repeat rule is as before.
        s = chained([(name, "") for name in peptide * 5])
        self.assertEqual(s.categories().tolist(), [PROTEIN, LIPID, PROTEIN, LIPID, PROTEIN, PROTEIN] * 5)

    def test_other_chains_are_unchanged(self):
        s = chained([("ALA", "A")] * 12 + [(name, "C") for name in N3] + [("GLY", "D"), ("SER", "D")])
        self.assertEqual(s.categories().tolist(), [PROTEIN] * 12 + [LIGAND] * 6 + [PROTEIN] * 2)


if __name__ == "__main__":
    if "--write" in sys.argv:
        FIXTURE.write_bytes(scene.encode(tiny()))
        print(f"wrote {FIXTURE}")
    else:
        unittest.main()
