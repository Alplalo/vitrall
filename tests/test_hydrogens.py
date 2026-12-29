"""The hydrogens a file leaves out (noncovalent/hydrogens.py): where each kind goes, what is sure and what only possible for
want of them, how a ligand's are told, and the record of them that an mmCIF brings (readers/mmcif.py)."""
import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

from test_interactions import AMMONIUM, CARBONYL, CARBOXYLATE, DONOR, ON, RING, ask, facing, ion, put, system, water
from vitrall import interactions, scene
from vitrall.noncovalent.hydrogens import complete
from vitrall.readers import mmcif

SER = ("SER", [("OG", 8, (0, 0, 0)), ("CB", 6, (-1.43, 0, 0))], [(0, 1)])
LYS = ("LYS", [("NZ", 7, (0, 0, 0)), ("CE", 6, (-1.49, 0, 0))], [(0, 1)])
O = ("HOH", [("O", 8, (0, 0, 0))], [])  # a water without its hydrogens
METHANOL = ("LIG", [("O1", 8, (0, 0, 0)), ("C1", 6, (-1.43, 0, 0))], [(0, 1)])
ROUND = [(math.cos(2 * k * math.pi / 5), math.sin(2 * k * math.pi / 5)) for k in range(5)]  # where each atom of a His's ring looks to
HIS = ("HIS", [(name, 7 if name[0] == "N" else 6, (1.17 * u[0], 1.17 * u[1], 0)) for name, u in zip(("ND1", "CE1", "NE2", "CD2", "CG"), ROUND)],
       [(k, (k + 1) % 5) for k in range(5)])


def beyond(residue, u, d: float, away: int = 1):
    """The residue on the line that leaves a ring of a His by u, d from the N there, looking away from it or (-1) to it."""
    return put(residue, ((1.17 + d) * u[0], (1.17 + d) * u[1], 0), facing((away * u[0], away * u[1])))


def with_record(payload: dict, *records) -> dict:
    """The payload with the record of each residue, from the first on."""
    return dict(payload, residues=[dict(residue, hydrogens=record) for residue, record in zip(payload["residues"], records)]
                + payload["residues"][len(records):])


class PlacedTest(unittest.TestCase):
    def placed(self, *residues, bonds=()) -> dict[tuple[int, str], tuple[np.ndarray, bool]]:
        """By residue and atom, where its hydrogens are, and whether they turn; those with none are not there."""
        parsed = interactions.parse_system(system(*residues, bonds=bonds))
        whole = complete(interactions.topology(parsed), np.array(parsed["positions"]))
        self.assertEqual(sorted(i for i in whole.origin if i >= 0), list(range(len(parsed["z"]))))
        top = whole.topology
        return {(top.residue_of[i], top.names[i]): (np.array([whole.positions[h] for h in top.neighbours[i] if top.z[h] == 1]), bool(whole.turns[i]))
                for i in range(len(top.z)) if top.z[i] > 1 and any(top.z[h] == 1 for h in top.neighbours[i])}

    def test_those_that_cannot_turn(self):
        # A peptide's N-H, between its two neighbours; the NH2 of an Asn, in the plane of its C=O; the C-H of a benzene.
        n = ("ALA", [("N", 7, (0, 0, 0)), ("CA", 6, (-0.73, -1.2644, 0))], [(0, 1)])
        made = self.placed(n, ("GLY", [("C", 6, (-0.665, 1.1518, 0))], []), bonds=[((0, 0), (1, 0))])
        self.assertNotIn((1, "C"), made)
        at, turns = made[0, "N"]
        self.assertFalse(turns)
        np.testing.assert_allclose(at, [[1.01, 0, 0]], atol=0.01)
        asn = ("ASN", [("CG", 6, (0, 0, 0)), ("ND2", 7, (1.33, 0, 0)), ("OD1", 8, (-0.62, 1.06, 0)), ("CB", 6, (-0.76, -1.3, 0))], [(0, 1), (0, 2), (0, 3)])
        at, turns = self.placed(asn)[0, "ND2"]
        self.assertFalse(turns)
        np.testing.assert_allclose(sorted(at.tolist()), [[1.835, -0.875, 0], [1.835, 0.875, 0]], atol=0.01)
        made = self.placed(RING)
        self.assertEqual(len(made), 6)
        for k in range(6):
            at, turns = made[0, f"C{k + 1}"]
            self.assertFalse(turns)
            np.testing.assert_allclose(at, [[2.48 * math.cos(k * math.pi / 3), 2.48 * math.sin(k * math.pi / 3), 0]], atol=0.01)

    def test_those_that_turn(self):
        for residue, atom, count, length in ((SER, "OG", 1, 0.97), (LYS, "NZ", 3, 1.01), (O, "O", 2, 0.97)):
            with self.subTest(residue=residue[0]):
                at, turns = self.placed(residue)[0, atom]
                self.assertTrue(turns)
                np.testing.assert_allclose(np.linalg.norm(at, axis=1), [length] * count, atol=0.01)

    def test_none(self):
        for what, residue in (("O2", ("OXY", [("O1", 8, (0, 0, 0)), ("O2", 8, (1.21, 0, 0))], [(0, 1)])),
                              ("CO", ("CMO", [("C", 6, (0, 0, 0)), ("O", 8, (1.13, 0, 0))], [(0, 1)])), ("an ion", ion("ZN", 30))):
            with self.subTest(what=what):
                self.assertEqual(self.placed(residue), {})
        self.assertNotIn("placed", ask(system(ion("ZN", 30), put(CARBONYL, (2.1, 0, 0))))[1])
        self.assertEqual([k for k in self.placed(CARBOXYLATE) if k[1] != "CB"], [], "an acid at pH 7")

    def test_a_residue_with_any_is_not_touched(self):
        for residue in (DONOR, AMMONIUM, water((0, 0, 0)), (LYS[0], [*LYS[1], ("HZ1", 1, (0.34, 0.95, 0))], [(0, 1), (0, 2)])):
            parsed = interactions.parse_system(system(residue))
            whole = complete(interactions.topology(parsed), np.array(parsed["positions"]))
            self.assertEqual(whole.origin, list(range(len(parsed["z"]))))
            self.assertFalse(whole.turns.any())


class PossibleTest(unittest.TestCase):
    def bonds(self, *residues, kind: str = "hbond", a=(0,)) -> list[tuple]:
        """What there is of that kind: the atoms of each side, and whether it is only possible."""
        status, answer = ask(system(*residues, a=a))
        self.assertEqual(status, 200, answer)
        for e in answer["events"]:
            self.assertIn(e.get("possible", True), (True,), "absent where it is not so")
        return [(e["atoms_a"], e["atoms_b"], "possible" in e) for e in answer["events"] if e["type"] == kind]

    def test_a_serine_that_can_reach_and_one_that_cannot(self):
        reached = system(SER, put(CARBONYL, (2.8 * ON[0], 2.8 * ON[1], 0), facing(ON)))
        answer = ask(reached)[1]
        [bond] = answer["events"]
        self.assertEqual((bond["type"], bond["sense"], bond["possible"], bond["at_a"], bond["at_b"]), ("hbond", "donor-acceptor", True, 0, 2))
        self.assertAlmostEqual(bond["d"], 2.8, 3)
        self.assertEqual((bond["d2"], bond["ang"], bond["ang2"]), (None, None, None), "nothing is measured of a hydrogen nobody saw")
        self.assertEqual(answer["placed"], [], "by the table: none by its geometry")
        self.assertEqual(self.bonds(SER, put(CARBONYL, (2.8, 0, 0))), [], "in line with CB-OG: no turn points to it")

    def test_a_lysine(self):
        """Its charge is sure, and which acceptor each of its hydrogens has is not."""
        found = ask(system(LYS, put(CARBOXYLATE, (2.8 * ON[0], 2.8 * ON[1], 0), facing(ON))))[1]["events"]
        self.assertEqual({(e["type"], e.get("salt"), e.get("possible")) for e in found}, {("salt_bridge", None, None), ("hbond", True, True)})

    def test_an_n_h_of_the_backbone_is_sure(self):
        n = ("ALA", [("N", 7, (0, 0, 0)), ("CA", 6, (-0.73, -1.2644, 0))], [(0, 1)])
        payload = system(n, put(CARBONYL, (2.9, 0, 0)), ("GLY", [("C", 6, (-0.665, 1.1518, 0))], []), bonds=[((0, 0), (2, 0))])
        [bond] = [e for e in ask(payload)[1]["events"] if e["type"] == "hbond"]
        self.assertNotIn("possible", bond)
        self.assertAlmostEqual(bond["d2"], 1.89, 2)

    def test_a_histidine_told_by_nothing(self):
        found = self.bonds(HIS, beyond(CARBONYL, ROUND[0], 2.8), beyond(CARBONYL, ROUND[2], 2.8))
        self.assertEqual(sorted(found), [(["ND1"], ["O"], True), (["NE2"], ["O"], True)])

    def test_a_histidine_told_by_the_n_h_that_points_at_it(self):
        found = self.bonds(HIS, beyond(DONOR, ROUND[0], 2.9, -1), beyond(CARBONYL, ROUND[2], 2.8))
        self.assertEqual(sorted(found), [(["ND1"], ["N"], False), (["NE2"], ["O"], False)])

    def test_a_histidine_told_by_a_metal(self):
        found = self.bonds(HIS, beyond(CARBONYL, ROUND[0], 2.8), beyond(ion("ZN", 30), ROUND[2], 2.05))
        self.assertEqual(found, [(["ND1"], ["O"], False)])

    def test_a_water_held_by_a_metal(self):
        """Its hydrogens point away from the metal, and nothing gives it one."""
        zinc = put(ion("ZN", 30), (-2.0, 0, 0))
        first = put(CARBONYL, (2.8 * ON[0], 2.8 * ON[1], 0), facing(ON))
        across, beside = ((2.8 * u, 2.8 * v, 0) for u, v in ((ON[0], -ON[1]), (-0.5, -0.866)))
        for what, last, metal, count in (
                ("two acceptors", put(CARBONYL, across, facing((ON[0], -ON[1]))), zinc, 1),
                ("one beside the metal", put(CARBONYL, beside, facing((-0.5, -0.866))), zinc, 0),
                ("there without it", put(CARBONYL, beside, facing((-0.5, -0.866))), None, 1),
                ("a donor", put(AMMONIUM, across, facing((-ON[0], ON[1]))), zinc, 0),
                ("the donor without it", put(AMMONIUM, across, facing((-ON[0], ON[1]))), None, 1)):
            with self.subTest(what=what):
                found = self.bonds(first, O, last, *([metal] if metal else []), kind="water_bridge")
                self.assertEqual([possible for *_, possible in found], [True] * count)

    def test_a_lysine_beside_a_water_that_has_its_hydrogens(self):
        """What turns makes no sure bridge, though the water's hydrogens be seen; with its own in the file, it is sure, and there once."""
        at = (2.8 * ON[0], 2.8 * ON[1], 0)
        beside, beyond_it = water(at, (1, 0)), (at[0] + 2.8, at[1], 0)
        turns = [2 * k * math.pi / 3 for k in range(3)]  # one of its three points at the water
        seen = ("LYS", LYS[1] + [(f"HZ{k + 1}", 1, (1.01 * ON[0], 1.01 * ON[1] * math.cos(t), 1.01 * ON[1] * math.sin(t))) for k, t in enumerate(turns)],
                [(0, k) for k in range(1, 5)])
        carbonyl, serine = put(CARBONYL, beyond_it), put(SER, beyond_it, facing((-1, 0)))
        behind = put(CARBONYL, (at[0] - 2.8, at[1], 0), facing((-1, 0)))
        for what, lysine, last, bridges in (("those of the Lys not seen", LYS, carbonyl, [(["NZ"], ["O"], True)]),
                                            ("seen", seen, carbonyl, [(["NZ"], ["O"], False)]),
                                            ("seen, and an acceptor whose own turns", seen, serine, [(["NZ"], ["OG"], False)]),
                                            ("not seen, and that acceptor", LYS, serine, [(["NZ"], ["OG"], True)]),
                                            ("an acceptor that the water does not point at", LYS, behind, [])):
            with self.subTest(what=what):
                self.assertEqual(self.bonds(lysine, beside, last, kind="water_bridge"), bridges)

    def test_with_its_hydrogens_a_file_is_answered_as_before(self):
        answer = ask(system(AMMONIUM, put(CARBOXYLATE, (2.9, 0, 0)), put(water((0, 0, 0)), (0, 0, 9))))[1]
        self.assertEqual([(e["type"], "possible" in e) for e in answer["events"]], [("hbond", False), ("salt_bridge", False)])
        self.assertEqual(set(answer), {"events"}, "what was put on the CB of an Asp alone is not said")


class LigandTest(unittest.TestCase):
    """A methanol beside a carbonyl: its O-H by the record of its file, or by its geometry."""

    def answer(self, *records) -> dict:
        status, answer = ask(with_record(system(METHANOL, put(CARBONYL, (2.8 * ON[0], 2.8 * ON[1], 0), facing(ON))), *records))
        self.assertEqual(status, 200, answer)
        return answer

    def test_by_its_geometry(self):
        answer = self.answer()
        self.assertEqual([(e["type"], e.get("possible")) for e in answer["events"]], [("hbond", True)])
        self.assertEqual(answer["placed"], ["LIG"])

    def test_by_its_record(self):
        answer = self.answer({"C1": 3, "O1": 1})
        self.assertEqual([(e["type"], e.get("possible")) for e in answer["events"]], [("hbond", True)])
        self.assertEqual(answer["placed"], [])
        self.assertEqual(self.answer({"C1": 3, "O1": 0}), {"events": []}, "none on the O, says its file")

    def test_a_record_of_other_atoms_is_ignored(self):
        for what, record in (("other names", {"C9": 3, "O9": 0}), ("an atom without a name in it", {"O1": 0}),
                             ("one that was not seen", {"C1": 2, "O1": 0, "C2": 3})):
            with self.subTest(what=what):
                self.assertEqual(self.answer(record), self.answer())


class RecordTest(unittest.TestCase):
    """The hydrogens of a ligand's atoms, as an mmCIF tells them."""
    ATOMS = [("LIG", "C1", "C"), ("LIG", "O1", "O"), ("LIG", "O2", "O"), ("LIG", "H1", "H"), ("LIG", "H2", "H"), ("LIG", "HO1", "H"),
             ("ALA", "CA", "C"), ("ALA", "HA", "H"), ("HOH", "O", "O"), ("HOH", "H1", "H"), ("GOL", "C1", "C"), ("GOL", "H1", "H")]
    BONDS = [("LIG", "C1", "O1"), ("LIG", "C1", "O2"), ("LIG", "H1", "C1"), ("LIG", "C1", "H2"), ("LIG", "O1", "HO1"), ("ALA", "CA", "HA"),
             ("HOH", "O", "H1"), ("GOL", "C1", "H1")]

    def block(self, name: str, atoms=ATOMS, bonds=BONDS, first: int = 1) -> str:
        site = [("ATOM", "C", "CA", "ALA"), ("HETATM", "C", "C1", "LIG"), ("HETATM", "O", "O1", "LIG"), ("HETATM", "O", "O", "HOH")]
        lines = [f"data_{name}", "loop_", *(f"_atom_site.{tag}" for tag in (
            "group_PDB type_symbol label_atom_id label_alt_id label_comp_id label_asym_id label_seq_id Cartn_x Cartn_y Cartn_z").split()),
            *(f"{group} {z} {atom} . {residue} A {first + ('ALA', 'LIG', 'HOH').index(residue)} {4 * k} 0 0" for k, (group, z, atom, residue) in enumerate(site))]
        return "\n".join([*lines, *self.record(atoms, bonds), ""])

    @staticmethod
    def record(atoms, bonds) -> list[str]:
        """The lines of _chem_comp_atom and _chem_comp_bond."""
        lines = []
        for category, tags, rows in (("atom", "comp_id atom_id type_symbol", atoms), ("bond", "comp_id atom_id_1 atom_id_2", bonds)):
            if rows:
                lines += ["loop_", *(f"_chem_comp_{category}.{tag}" for tag in tags.split()), *(" ".join(row) for row in rows)]
        return lines

    def called(self, *residues, atoms=ATOMS, bonds=BONDS):
        """A structure read from its residues, each (its name in the dictionary, the author's, its atoms), an atom (its name in the
        dictionary, the author's, its symbol, and where it is, or else away from the others)."""
        rows = [f"HETATM {z} {atom} {comp} A . {said} {named} A {r + 1} {' '.join(map(str, at[0] if at else (9 * r, 4 * k, 0)))}"
                for r, (comp, named, own) in enumerate(residues) for k, (atom, said, z, *at) in enumerate(own)]
        tags = "group_PDB type_symbol label_atom_id label_comp_id label_asym_id label_seq_id auth_atom_id auth_comp_id auth_asym_id auth_seq_id Cartn_x Cartn_y Cartn_z"
        return self.read("\n".join(["data_x", "loop_", *(f"_atom_site.{tag}" for tag in tags.split()), *rows, *self.record(atoms, bonds), ""]))

    def read(self, *blocks: str):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "x.cif"
            path.write_text("".join(blocks))
            return mmcif.read_mmcif(path)

    def test_of_the_ligands_there_alone_zeros_too(self):
        self.assertEqual(self.read(self.block("one")).extra["components"], {"LIG": {"C1": 2, "O1": 1, "O2": 0}})
        self.assertNotIn("components", self.read(self.block("one", (), ())).extra)

    def test_a_record_that_does_not_say_it(self):
        self.assertNotIn("components", self.read(self.block("one", bonds=[b for b in self.BONDS if "HO1" not in b])).extra, "a hydrogen of no atom")
        # Without any hydrogen in it, it says that there is none.
        heavy = [a for a in self.ATOMS if a[2] != "H"]
        self.assertEqual(self.read(self.block("one", heavy, self.BONDS[:2])).extra["components"], {"LIG": {"C1": 0, "O1": 0, "O2": 0}})

    def test_two_blocks_whose_records_differ(self):
        other = [a for a in self.ATOMS if a[1] != "HO1"], [b for b in self.BONDS if "HO1" not in b]
        self.assertEqual(self.read(self.block("one"), self.block("two", first=11)).extra["components"], {"LIG": {"C1": 2, "O1": 1, "O2": 0}})
        self.assertNotIn("components", self.read(self.block("one"), self.block("two", *other, first=11)).extra)

    def test_in_the_names_of_the_scene(self):
        whole = [("C1", "C1", "C"), ("O1", "O2", "O"), ("O2", "O1", "O")]
        plain = [(atom, atom, z) for atom, _, z in whole]
        for what, residues, components in (
                ("O1 and O2 changed over", [("LIG", "DRG", whole)], {"DRG": {"C1": 2, "O2": 1, "O1": 0}}),
                ("one without a row keeps its own", [("LIG", "LIG", [("C1", "C7", "C"), ("O1", "O1", "O")])], {"LIG": {"C7": 2, "O1": 1, "O2": 0}}),
                ("two names for a residue", [("LIG", "LIG", plain), ("LIG", "DRG", whole)],
                 {"LIG": {"C1": 2, "O1": 1, "O2": 0}, "DRG": {"C1": 2, "O2": 1, "O1": 0}}),
                ("an atom with two names", [("LIG", "LIG", plain), ("LIG", "LIG", whole)], None),
                ("a name of two atoms", [("LIG", "LIG", whole[:2])], None),
                ("two components of one name", [("LIG", "DRG", plain), ("GOL", "DRG", [("C1", "C1", "C")])], None)):
            with self.subTest(what=what):
                self.assertEqual(self.called(*residues).extra.get("components"), components)

    def test_a_ligand_named_as_an_ion(self):
        green = [("CLA", "MG", "MG"), ("CLA", "NA", "N"), ("CLA", "C1", "C"), ("CLA", "H1", "H")], [("CLA", "MG", "NA"), ("CLA", "NA", "C1"), ("CLA", "C1", "H1")]
        chlorophyll = ("CLA", "CLA", [(atom, atom, z) for _, atom, z in green[0][:3]])
        self.assertEqual(self.called(chlorophyll, atoms=green[0], bonds=green[1]).extra["components"], {"CLA": {"MG": 0, "NA": 0, "C1": 1}})
        chloride = ("CLA", "CLA", [("CL", "CL", "CL")])
        self.assertNotIn("components", self.called(chloride, atoms=[("CLA", "CL", "CL")], bonds=()).extra)

    def test_from_the_reader_to_the_engine(self):
        """A hydroxyaldehyde whose author calls O1 the hydroxyl that the dictionary calls O2, beside a carbonyl: the hydroxyl gives."""
        ligand = [("C1", "C1", "C", (-1.931, -1.414, 0)), ("C2", "C2", "C", (-1.43, 0, 0)), ("O1", "O2", "O", (-3.121, -1.634, 0)), ("O2", "O1", "O", (0, 0, 0))]
        taker = [("O", "O", "O", (2.8 * ON[0], 2.8 * ON[1], 0)), ("C", "C", "C", (4 * ON[0], 4 * ON[1], 0))]
        atoms = [("LIG", atom, atom[0]) for atom in ("C1", "C2", "O1", "O2", "H1", "H21", "H22", "HO2")]
        bonds = [("LIG", *pair.split("-")) for pair in ("C1-C2", "C1-O1", "C2-O2", "C1-H1", "C2-H21", "C2-H22", "O2-HO2")]
        read = self.called(("LIG", "DRG", ligand), ("ACC", "ACC", taker), atoms=atoms, bonds=bonds)
        records = read.extra["components"]
        self.assertEqual(records, {"DRG": {"C1": 1, "C2": 2, "O2": 0, "O1": 1}})
        residues = [{"name": name} | ({"hydrogens": records[name]} if name in records else {}) for name in read.residue_names.tolist()]
        status, answer = ask({"atoms": [{"z": z, "name": name, "residue": r} for z, name, r in zip(read.elements.tolist(), read.names.tolist(), read.residue_index.tolist())],
                              "positions": read.positions.tolist(), "residues": residues, "bonds": read.bonds.tolist(), "a": [0]})
        self.assertEqual(status, 200, answer)
        self.assertEqual([(e["type"], e["sense"], e["atoms_a"], e.get("possible")) for e in answer["events"]], [("hbond", "donor-acceptor", ["O1"], True)])
        self.assertEqual(answer["placed"], [], "by its record")

    def test_in_the_header_only_when_there_is_any(self):
        def header(structure) -> dict:
            raw = scene.encode(structure)
            return json.loads(raw[12:12 + int.from_bytes(raw[8:12], "little")])

        self.assertEqual(header(self.read(self.block("one")))["components"], {"LIG": {"C1": 2, "O1": 1, "O2": 0}})
        self.assertNotIn("components", header(self.read(self.block("one", (), ()))))


if __name__ == "__main__":
    unittest.main()
