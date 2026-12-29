"""The interactions behind POST /api/interactions (interactions.py, noncovalent/): what is sent and refused, the route, and what
is found in small systems made here, each criterion by a value just within it and one just beyond."""
import json
import math
import shutil
import tempfile
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import with_hydrogens
from vitrall import interactions
from vitrall.noncovalent import symmetry
from vitrall.noncovalent.chemistry import Chemistry
from vitrall.server import Inbox, Library, start

# Residue 0, a ligand (C1, O1, O2); residue 1, a water (O, H1, H2); residue 2, a lysine's end (CE, NZ, HZ1).
SYSTEM = {
    "atoms": [{"z": 6, "name": "C1", "residue": 0}, {"z": 8, "name": "O1", "residue": 0},
              {"z": 8, "name": "O2", "residue": 0}, {"z": 8, "name": "O", "residue": 1},
              {"z": 1, "name": "H1", "residue": 1}, {"z": 1, "name": "H2", "residue": 1},
              {"z": 6, "name": "CE", "residue": 2}, {"z": 7, "name": "NZ", "residue": 2},
              {"z": 1, "name": "HZ1", "residue": 2}],
    "positions": [[0, 0, 0], [1.2, 0, 0], [-1.2, 0, 0], [3, 3, 0], [3.9, 3, 0], [3, 3.9, 0],
                  [5, 0, 0], [4, 0, 0], [3.2, 0, 0]],
    "residues": [{"name": "LIG"}, {"name": "HOH"}, {"name": "LYS"}],
    "bonds": [[0, 1], [0, 2], [3, 4], [3, 5], [6, 7], [7, 8]],
    "a": [0],
}


def ask(system) -> tuple[int, dict]:
    return interactions.answer(json.dumps(system).encode())


# ---- systems made by hand: a residue is its name, its atoms (name, atomic number, position) and its bonds ----

DONOR = ("DON", [("C", 6, (-1.3, 0.6, 0)), ("N", 7, (0, 0, 0)), ("H", 1, (1, 0, 0))], [(0, 1), (1, 2)])  # N-H along x
CARBONYL = ("ACC", [("O", 8, (0, 0, 0)), ("C", 6, (1.2, 0, 0))], [(0, 1)])
AMMONIUM = ("LYS", [("NZ", 7, (0, 0, 0)), ("HZ1", 1, (1.01, 0, 0)), ("HZ2", 1, (-0.34, 0.95, 0)),
                    ("HZ3", 1, (-0.34, -0.48, 0.83)), ("CE", 6, (-0.49, -0.69, -1.2))], [(0, 1), (0, 2), (0, 3), (0, 4)])
CARBOXYLATE = ("ASP", [("OD1", 8, (0, 0, 0)), ("OD2", 8, (0, 2.16, 0)), ("CG", 6, (0.62, 1.08, 0)),
                       ("CB", 6, (2.1, 1.08, 0))], [(0, 2), (1, 2), (2, 3)])
ETHANE = ("ETH", [("C1", 6, (0, 0, 0)), ("C2", 6, (0, 1.5, 0))], [(0, 1)])
CHLORIDE = ("CLB", [("C1", 6, (-1.74, 0, 0)), ("CL", 17, (0, 0, 0))], [(0, 1)])
RING = ("BNZ", [(f"C{k + 1}", 6, (1.39 * math.cos(k * math.pi / 3), 1.39 * math.sin(k * math.pi / 3), 0)) for k in range(6)],
        [(k, (k + 1) % 6) for k in range(6)])
AROUND = [(math.cos(k * math.pi / 3), math.sin(k * math.pi / 3), 0) for k in range(6)]
PYRIDINE = ("PYR", [("N1" if k == 0 else f"C{k + 1}", 7 if k == 0 else 6, tuple(1.39 * c for c in u)) for k, u in enumerate(AROUND)]
            + [(f"H{k + 1}", 1, tuple(2.45 * c for c in u)) for k, u in enumerate(AROUND) if k], RING[2] + [(k, k + 5) for k in range(1, 6)])
PYRIDINIUM = ("PYH", PYRIDINE[1] + [("H1", 1, (2.4, 0, 0))], PYRIDINE[2] + [(0, 11)])
# A pyrrole of a haem without hydrogens, and its iron, 2 Å from the N; the ring round the origin.
PYRROLE = ("HEM", [("N" if k == 0 else f"C{k}", 7 if k == 0 else 6,
                    (1.18 * math.cos(2 * k * math.pi / 5), 1.18 * math.sin(2 * k * math.pi / 5), 0)) for k in range(5)]
           + [("FE", 26, (3.18, 0, 0))], [(k, (k + 1) % 5) for k in range(5)])
# Where a water sends its H, at 110° of what gives it one from the left.
ON = (math.cos(math.radians(70)), math.sin(math.radians(70)))


def ion(name: str, z: int):
    return name, [(name, z, (0, 0, 0))], []


def put(residue, at=(0, 0, 0), turn=None):
    """The residue turned round its origin, then moved."""
    name, atoms, bonds = residue
    turn = np.eye(3) if turn is None else np.array(turn)
    return name, [(atom, z, tuple((turn @ np.array(x) + np.array(at)).tolist())) for atom, z, x in atoms], bonds


def facing(u):
    """The turn that takes x to u, in the plane of both."""
    return [[u[0], u[1], 0], [u[1], -u[0], 0], [0, 0, 1]]


def tilted(degrees: float):
    """The turn round x by that much."""
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return [[1, 0, 0], [0, c, -s], [0, s, c]]


def off(degrees: float, length: float) -> np.ndarray:
    """What is that far, at this angle from -x."""
    return length * np.array([-math.cos(math.radians(degrees)), math.sin(math.radians(degrees)), 0])


def water(at, u=ON):
    return put(("HOH", [("O", 8, (0, 0, 0)), ("H1", 1, (0.96, 0, 0)), ("H2", 1, (-0.24, -0.4, 0.84))], [(0, 1), (0, 2)]),
               at, facing(u))


def system(*residues, a=(0,), bonds=()) -> dict:
    """The payload of these residues; `bonds`: those between two of them, as ((residue, atom), (residue, atom))."""
    atoms, positions, joined, first = [], [], [], []
    for r, (_, own, inside) in enumerate(residues):
        first.append(len(atoms))
        atoms += [{"z": z, "name": name, "residue": r} for name, z, _ in own]
        positions += [list(map(float, x)) for _, _, x in own]
        joined += [[first[r] + i, first[r] + j] for i, j in inside]
    joined += [[first[r] + i, first[s] + j] for (r, i), (s, j) in bonds]
    return {"atoms": atoms, "positions": positions, "residues": [{"name": name} for name, _, _ in residues], "bonds": joined,
            "a": list(a)}


# A Lys's end, CE-NZ-H, the N bonded to a C(NH2)2 that is a residue of its own; and a carboxylate, 2.9 Å from its two N.
LINKED = system(
    ("LYS", [("CE", 6, (-2.06, -1.26, 0)), ("NZ", 7, (-1.33, 0, 0)), ("HZ", 1, (-1.83, 0.87, 0)), ("HE1", 1, (-1.4, -2.12, 0)),
             ("HE2", 1, (-2.7, -1.25, 0.88)), ("HE3", 1, (-2.7, -1.25, -0.88))], [(0, 1), (1, 2), (0, 3), (0, 4), (0, 5)]),
    ("AMD", [("CZ", 6, (0, 0, 0)), ("NH1", 7, (0.665, 1.152, 0)), ("NH2", 7, (0.665, -1.152, 0)), ("H11", 1, (1.675, 1.152, 0)),
             ("H12", 1, (0.16, 2.027, 0)), ("H21", 1, (1.675, -1.152, 0)), ("H22", 1, (0.16, -2.027, 0))],
     [(0, 1), (0, 2), (1, 3), (1, 4), (2, 5), (2, 6)]),
    put(CARBOXYLATE, (3.6, -1.08, 0)), bonds=[((0, 1), (1, 0))])


def chemistry_of(elements: str, bonds, ring: int = 0, bent: float = 0.0) -> Chemistry:
    """One residue of these elements, the first `ring` on a circle, one of them `bent` out of its plane; the others anywhere."""
    z = [{"H": 1, "C": 6, "N": 7, "O": 8, "P": 15, "S": 16, "Fe": 26, "Se": 34}[e] for e in elements.split()]
    positions = [[1.39 * math.cos(2 * math.pi * k / ring), 1.39 * math.sin(2 * math.pi * k / ring), bent * (k == 0)]
                 if k < ring else [5.0 + k, float(k * k % 7), float(k % 3)] for k in range(len(z))]
    made = {"z": z, "names": [f"X{k}" for k in range(len(z))], "residue_of": [0] * len(z), "residues": ["LIG"], "bonds": bonds}
    return Chemistry(interactions.topology(made), positions)


def cycle(n: int) -> list[tuple[int, int]]:
    return [(k, (k + 1) % n) for k in range(n)]


class FoundCase(unittest.TestCase):
    def found(self, payload: dict, kind: str | None = None) -> list[dict]:
        """What is found there, of that kind or whole."""
        status, answer = ask(payload)
        self.assertEqual(status, 200, answer)
        self.assertLessEqual(set(answer), {"events", "placed"})
        return [e for e in answer["events"] if kind in (None, e["type"])]


class TopologyTest(unittest.TestCase):
    def test_fields(self):
        top = interactions.topology(interactions.parse_system(SYSTEM))
        self.assertEqual(top.z, [6, 8, 8, 8, 1, 1, 6, 7, 1])
        self.assertEqual(top.residues, ["LIG", "HOH", "LYS"])
        self.assertEqual(top.first, [0, 3, 6, 9])
        self.assertEqual(top.residue_of, [0, 0, 0, 1, 1, 1, 2, 2, 2])
        self.assertEqual(top.names, ["C1", "O1", "O2", "O", "H1", "H2", "CE", "NZ", "HZ1"])
        self.assertEqual(top.neighbours, [[1, 2], [0], [0], [4, 5], [3], [3], [7], [6, 8], [7]])


class PayloadTest(unittest.TestCase):
    def refused(self, system, words: str):
        status, answer = ask(system)
        self.assertEqual(status, 400, system)
        self.assertIn(words, answer["error"])

    def test_bad_payloads(self):
        self.assertEqual(interactions.answer(b"not json")[0], 400)
        self.assertEqual(interactions.answer(b"[1]")[0], 400)
        atoms = SYSTEM["atoms"]
        self.refused(dict(SYSTEM, atoms=[]), "atoms")
        self.refused(dict(SYSTEM, residues=[]), "residues")
        self.refused(dict(SYSTEM, atoms=[dict(atoms[0], z="C")] + atoms[1:]), "z")
        self.refused(dict(SYSTEM, atoms=[dict(atoms[0], z=True)] + atoms[1:]), "z")
        self.refused(dict(SYSTEM, atoms=[dict(atoms[0], name=1)] + atoms[1:]), "name")
        self.refused(dict(SYSTEM, atoms=[dict(atoms[0], residue=3)] + atoms[1:]), "residue")
        self.refused(dict(SYSTEM, atoms=[atoms[3]] + atoms[:3] + atoms[4:]), "grouped by residue")
        self.refused(dict(SYSTEM, atoms=atoms[:3] + atoms[6:]), "grouped by residue")
        self.refused(dict(SYSTEM, atoms=atoms[:6], positions=SYSTEM["positions"][:6]), "every residue")
        self.refused(dict(SYSTEM, positions=SYSTEM["positions"][:-1]), "positions")
        self.refused(dict(SYSTEM, positions=[[0, 0]] + SYSTEM["positions"][1:]), "positions")
        self.refused(dict(SYSTEM, bonds=[[0, 9]]), "bond 0")
        self.refused(dict(SYSTEM, bonds=[[1, 1]]), "bond 0")
        self.refused(dict(SYSTEM, a=[]), "a must")
        self.refused(dict(SYSTEM, a=[3]), "a must")
        for hydrogens in ([3], 3, {"C1": 5}, {"C1": -1}, {"C1": True}, {"C1": "3"}, {"C1": None}):
            self.refused(dict(SYSTEM, residues=[{"name": "LIG", "hydrogens": hydrogens}] + SYSTEM["residues"][1:]), "hydrogens")
        self.assertEqual(interactions.answer(b'{"atoms": NaN}')[0], 400)

    def test_a_of_water_alone(self):
        self.refused(dict(SYSTEM, a=[1]), "only water (HOH)")
        # Water by its atoms, whatever its name; and by its name, whatever its atoms.
        self.refused(dict(SYSTEM, residues=[{"name": "LIG"}, {"name": "W1"}, {"name": "LYS"}], a=[1]), "only water (W1)")
        self.refused(dict(SYSTEM, residues=[{"name": "LIG"}, {"name": "HOH"}, {"name": "SOL"}], a=[1, 2]), "(HOH, SOL)")

    def test_what_fails_is_said(self):
        with mock.patch.object(interactions, "find", side_effect=RuntimeError("no rings here")):
            status, answer = ask(SYSTEM)
        self.assertEqual(status, 500)
        self.assertIn("no rings here", answer["error"])


class AnswerTest(FoundCase):
    def test_an_event(self):
        [bond] = self.found(system(DONOR, put(CARBONYL, (2.9, 0, 0))))
        for key, value in (("d", 2.9), ("d2", 1.9), ("ang", 180), ("ang2", 180)):
            self.assertAlmostEqual(bond.pop(key), value, 2, key)
        self.assertEqual(bond, {"type": "hbond", "sense": "donor-acceptor", "cumple": 1, "at_a": 1, "at_b": 3, "agua": None,
                                "agua2": None, "atoms_a": ["N"], "atoms_b": ["O"], "ra": 0, "rb": 1})
        [bond] = self.found(system(DONOR, put(CARBONYL, (2.9, 0, 0)), a=[1]))  # A's side first
        self.assertEqual((bond["sense"], bond["at_a"], bond["at_b"], bond["ra"], bond["rb"]), ("acceptor-donor", 3, 1, 1, 0))

    def test_the_centres(self):
        [bridge] = self.found(system(AMMONIUM, put(CARBOXYLATE, (3.8, 0, 0))), "salt_bridge")
        self.assertEqual((bridge["centre_a"], bridge["centre_b"]), ([0], [5, 6]))
        [ring] = self.found(system(RING, put(AMMONIUM, (0, 0, 4))), "cation_pi")
        self.assertEqual((sorted(ring["centre_a"]), ring["centre_b"], ring["sense"]), (list(range(6)), [6], "ring-cation"))
        [ring] = self.found(system(RING, put(AMMONIUM, (0, 0, 4)), a=[1]), "cation_pi")
        self.assertEqual((ring["centre_a"], sorted(ring["centre_b"]), ring["sense"]), ([6], list(range(6)), "cation-ring"))

    def test_a_water_in_a_is_on_neither_side(self):
        made = system(DONOR, water((2.9, 0, 0)), put(CARBONYL, (2.9 + 2.9 * ON[0], 2.9 * ON[1], 0), facing(ON)), a=[0, 1])
        self.assertEqual([(e["type"], e["ra"], e["rb"]) for e in self.found(made)], [("water_bridge", 0, 2)])
        self.assertEqual(self.found(dict(made, a=[0, 1, 2])), [], "with nothing beside it")

    def test_two_at_once(self):
        """Two systems asked by two threads, over and over, are answered as each alone."""
        asked = [system(AMMONIUM, put(CARBOXYLATE, (2.9, 0, 0))), system(RING, put(RING, (0, 0, 4)))]
        alone = [ask(each) for each in asked]
        self.assertTrue(all(status == 200 and answer["events"] for status, answer in alone))
        with ThreadPoolExecutor(2) as pool:
            for k, answer in enumerate(pool.map(ask, asked * 25)):
                self.assertEqual(answer, alone[k % 2])


class KindsTest(FoundCase):
    def limits(self, kind: str, make, within: float, beyond: float):
        """One interaction of the kind in make(within), and none in make(beyond)."""
        with self.subTest(kind=kind, within=within, beyond=beyond):
            self.assertEqual(len(self.found(make(within), kind)), 1)
            self.assertEqual(self.found(make(beyond), kind), [])

    def test_hydrogen_bond(self):
        self.limits("hbond", lambda d: system(DONOR, put(CARBONYL, (d, 0, 0))), 3.49, 3.51)

        def at_hydrogen(angle):
            u = off(angle, 1)
            return system(DONOR, put(CARBONYL, np.array([1, 0, 0]) + 1.9 * u, facing(u)))

        self.limits("hbond", at_hydrogen, 121, 119)
        self.limits("hbond", lambda angle: system(DONOR, put(CARBONYL, (2.9, 0, 0), facing(off(angle, 1)))), 91, 89)

    def test_no_hydrogen_bond_so_few_bonds_apart(self):
        near = [DONOR, put(CARBONYL, (2.9, 0, 0))]
        self.assertEqual(self.found(system(*near, bonds=[((0, 0), (1, 1))])), [], "N-C-C=O: 1-4")
        far = system(*near, ion("C", 6), bonds=[((0, 0), (2, 0)), ((2, 0), (1, 1))])
        self.assertEqual(len(self.found(far, "hbond")), 1, "one bond more")

    def test_one_oxygen_of_a_carboxylate_for_each_donor(self):
        made = system(DONOR, put(CARBOXYLATE, (2.9, -0.9, 0)), a=[1])
        [bond] = self.found(made, "hbond")
        self.assertEqual((bond["at_a"], bond["atoms_a"]), (3, ["OD1", "OD2"]), "that of the shortest H···A")
        # Another donor, on the other O, has its own.
        both = self.found(system(DONOR, put(CARBOXYLATE, (2.9, -0.9, 0)), put(DONOR, (2.9, 4.16, 0), facing((0, -1))), a=[1]), "hbond")
        self.assertEqual(sorted((e["at_a"], e["rb"]) for e in both), [(3, 0), (4, 2)])
        # The O of two carbonyls there are two acceptors.
        apart = system(DONOR, put(CARBONYL, (2.9, -0.9, 0)), put(CARBONYL, (2.9, 1.26, 0)))
        self.assertEqual(len(self.found(apart, "hbond")), 2)

    def test_the_angle_at_a_thiophosphate(self):
        """An N-H between two O of a methyl phosphate, 77° at each: one bond. With an S for the third O, each needs its 90°."""
        for z, count in ((8, 1), (16, 0)):
            phosphate = ("PHO", [("P", 15, (0, 0, 0)), ("O1", 8, (0.75, 1.3, 0)), ("O2", 8, (0.75, -1.3, 0)), ("X3", z, (-1, 0, 1.7)),
                                 ("O4", 8, (-0.8, 0, -1.35)), ("C", 6, (-2.1, 0, -1.9)), ("H1", 1, (-2, 0, -2.98)),
                                 ("H2", 1, (-2.7, 0.89, -1.55)), ("H3", 1, (-2.7, -0.89, -1.55))],
                         [(0, 1), (0, 2), (0, 3), (0, 4), (4, 5), (5, 6), (5, 7), (5, 8)])
            with self.subTest(z=z):
                self.assertEqual(len(self.found(system(put(DONOR, (3.14, 0, 0), facing((-1, 0))), phosphate), "hbond")), count)

    def test_salt_bridge(self):
        self.limits("salt_bridge", lambda d: system(AMMONIUM, put(CARBOXYLATE, (d, 0, 0))), 3.99, 4.01)
        self.assertEqual(self.found(system(AMMONIUM, put(AMMONIUM, (3, 0, 0))), "salt_bridge"), [])

    def test_a_salt_bridge_is_of_the_residue_with_the_charge(self):
        [bridge] = self.found(dict(LINKED, a=[1]), "salt_bridge")
        self.assertEqual((bridge["ra"], bridge["rb"], bridge["atoms_a"], bridge["centre_a"]), (1, 2, ["NH1", "NH2"], [7, 8]))
        self.assertEqual(self.found(dict(LINKED, a=[0]), "salt_bridge"), [], "the residue bonded to it has none")

    def test_the_order_of_the_bonds(self):
        """A group is told in the order of the file's atoms, whatever that of its bonds."""
        made = system(AMMONIUM, put(CARBOXYLATE, (3.8, 0, 0)))
        [bridge] = self.found(dict(made, bonds=made["bonds"][::-1]), "salt_bridge")
        self.assertEqual((bridge["atoms_b"], bridge["centre_b"]), (["OD1", "OD2"], [5, 6]))

    def test_what_is_part_of_a_salt_bridge(self):
        found = self.found(system(AMMONIUM, put(CARBOXYLATE, (2.9, 0, 0))))
        self.assertEqual([(e["type"], e.get("salt")) for e in found], [("hbond", True), ("salt_bridge", None)])
        # A donor without charge has none; nor is the key there.
        self.assertNotIn("salt", self.found(system(DONOR, put(CARBOXYLATE, (2.9, 0, 0))), "hbond")[0])

    def test_hydrophobic_contact(self):
        self.limits("hydrophobic", lambda d: system(ETHANE, put(ETHANE, (d, 0, 0))), 4.49, 4.51)
        self.assertEqual(self.found(system(ETHANE, put(CARBONYL, (3.5, 0, 0)))), [], "a C bonded to O is not apolar")

    def test_parallel_rings(self):
        self.limits("pi_stacking", lambda d: system(RING, put(RING, (0, 0, d))), 5.49, 5.51)
        self.limits("pi_stacking", lambda angle: system(RING, put(RING, (0, 0, 5), tilted(angle))), 29, 31)
        self.limits("pi_stacking", lambda offset: system(RING, put(RING, (offset, 0, 4))), 2.99, 3.01)

    def test_rings_in_a_t(self):
        self.limits("pi_t", lambda d: system(RING, put(RING, (0, 0, d), tilted(90))), 5.99, 6.01)
        self.limits("pi_t", lambda angle: system(RING, put(RING, (0, 0, 5), tilted(angle))), 51, 49)
        self.limits("pi_t", lambda offset: system(RING, put(RING, (offset, 0, 4.5), tilted(90))), 1.99, 2.01)

    def test_cation_and_ring(self):
        self.limits("cation_pi", lambda d: system(RING, put(AMMONIUM, (0, 0, d))), 5.99, 6.01)

        def aside(angle):
            return system(RING, put(AMMONIUM, (4 * math.sin(math.radians(angle)), 0, 4 * math.cos(math.radians(angle)))))

        self.limits("cation_pi", aside, 44, 46)

    def test_a_ring_with_the_charge(self):
        found = {e["type"]: e for e in self.found(system(RING, put(PYRIDINIUM, (0, 0, 4))))}
        self.assertEqual(set(found), {"pi_stacking", "cation_pi", "hydrophobic"})
        self.assertEqual(found["cation_pi"]["atoms_b"], ["N1"])
        for key, value in (("d", 4), ("d2", 0), ("ang", 0)):  # from the N, 4.2 Å, 1.4 Å aside
            self.assertAlmostEqual(found["cation_pi"][key], value, 5, "the centre is the ring's")
        self.assertEqual(self.found(system(RING, put(PYRIDINE, (0, 0, 4))), "cation_pi"), [])

    def test_a_ring_held_by_an_iron(self):
        held = (*PYRROLE[:2], [*PYRROLE[2], (0, 5)])
        self.assertEqual(len(self.found(system(held, put(RING, (0, 0, 4))), "pi_stacking")), 1)
        self.assertEqual(len(self.found(system(PYRROLE, put(RING, (0, 0, 4))), "pi_stacking")), 1, "the iron near, bonded or not")

    def test_halogen_bond(self):
        self.limits("halogen", lambda d: system(CHLORIDE, put(CARBONYL, (d, 0, 0))), 3.46, 3.48)  # 1.75 + 1.52 + 0.2
        self.limits("halogen", lambda angle: system(CHLORIDE, put(CARBONYL, off(angle, 3.2))), 141, 139)
        [bond] = self.found(system(CHLORIDE, put(CARBONYL, (3.2, 0, 0)), a=[1]), "halogen")
        self.assertEqual((bond["sense"], bond["at_a"], bond["at_b"]), ("acceptor-halogen", 2, 1))
        fluoride = ("FLB", [("C1", 6, (-1.35, 0, 0)), ("F", 9, (0, 0, 0))], [(0, 1)])
        self.assertEqual(self.found(system(fluoride, put(CARBONYL, (2.9, 0, 0)))), [])

    def test_metal(self):
        for name, z, most in (("ZN", 30, 2.8), ("CA", 20, 3.0), ("SR", 38, 3.1), ("BA", 56, 3.2), ("K", 19, 3.4), ("RB", 37, 3.5),
                              ("CS", 55, 3.7), ("TL", 81, 3.5), ("Y", 39, 3.0), ("LA", 57, 3.0), ("LU", 71, 3.0), ("LI", 3, 2.8),
                              ("AL", 13, 2.8), ("PT", 78, 2.8), ("TH", 90, 3.0), ("U", 92, 3.0)):
            self.limits("metal", lambda d, metal=ion(name, z): system(metal, put(CARBONYL, (d, 0, 0))), most - 0.01, most + 0.01)
        self.limits("metal", lambda d: system(ion("NA", 11), put(CARBONYL, (d, 0, 0))), 2.9, 3.1)
        bonded = system(ion("ZN", 30), put(CARBONYL, (3.4, 0, 0)), bonds=[((0, 0), (1, 0))])
        self.assertEqual([e["sense"] for e in self.found(bonded, "metal")], ["metal-donor"], "one bonded to it is always there")

    def test_an_atom_behind_another(self):
        """An O2 on an iron: its outer O is none, bonded to the iron in the file or not; and beside it, both are."""
        def oxygen(outer: float, inside=((0, 1),), bonds=(), a=(0,)):
            two = ("OXY", [("O1", 8, (1.81, 0, 0)), ("O2", 8, (0.917 * outer, 0.399 * outer, 0))], list(inside))  # 1.25 Å apart
            return self.found(system(ion("FE", 26), two, a=a, bonds=[((0, 0), (1, k)) for k in bonds]), "metal")

        for bonds in ((), (0,), (0, 1)):
            with self.subTest(bonds=bonds):
                self.assertEqual([e["atoms_b"] for e in oxygen(2.68, bonds=bonds)], [["O1"]])
                self.assertEqual([e["atoms_a"] for e in oxygen(2.68, bonds=bonds, a=(1,))], [["O1"]])
        self.assertEqual([len(oxygen(1.81 + more)) for more in (0.49, 0.51)], [2, 1])
        self.assertEqual(len(oxygen(2.68, inside=())), 2, "not bonded to each other")
        carboxylate = put(CARBOXYLATE, (2.0, 0, 0))
        self.assertEqual({e["at_b"] for e in self.found(system(ion("ZN", 30), carboxylate, bonds=[((0, 0), (1, 1))]), "metal")}, {1, 2},
                         "the two O of a carboxylate, 2.0 and 2.9 Å from it")

    def bridge(self, d: float, first=DONOR, last=CARBONYL, u=ON) -> dict:
        """The first gives its H to a water, which gives one, along u, to the last, d away from it."""
        at = np.array([2.9, 0, 0])
        return system(first, water(at, u), put(last, at + d * np.array([*u, 0]), facing(u)))

    def test_bridge_by_a_water(self):
        self.limits("water_bridge", self.bridge, 3.49, 3.51)
        [bridge] = self.found(self.bridge(2.8))
        self.assertEqual((bridge["at_a"], bridge["at_b"], bridge["agua"], bridge["agua2"], bridge["ra"], bridge["rb"]),
                         (1, 6, 3, None, 0, 2))
        self.assertAlmostEqual(bridge["d"], 2.9)
        self.assertAlmostEqual(bridge["d2"], 2.8)
        self.assertNotIn("salt", bridge)

    def test_bridge_by_two_waters(self):
        def made(d, last=CARBONYL, first=DONOR):
            one, u = np.array([2.9, 0, 0]), np.array([*ON, 0])
            return system(first, water(one), water(one + d * u), put(last, one + (d + 2.9) * u, facing(ON)))

        self.limits("water_bridge2", made, 3.49, 3.51)
        [bridge] = self.found(made(2.9))
        self.assertEqual((bridge["type"], bridge["at_a"], bridge["agua"], bridge["agua2"], bridge["at_b"]),
                         ("water_bridge2", 1, 3, 6, 9))
        charged = self.found(made(2.9, CARBOXYLATE, AMMONIUM))
        self.assertEqual([(e["type"], "salt" in e) for e in charged], [("water_bridge2", False)])

    def test_salt_bridge_by_a_water(self):
        self.limits("salt_bridge_water", lambda d: self.bridge(d, AMMONIUM, CARBOXYLATE), 3.49, 3.51)
        found = {e["type"]: e for e in self.found(self.bridge(2.9, AMMONIUM, CARBOXYLATE))}
        self.assertEqual(set(found), {"water_bridge", "salt_bridge_water"})
        self.assertIs(found["water_bridge"]["salt"], True)
        self.assertNotIn("salt", found["salt_bridge_water"])
        self.assertEqual((found["salt_bridge_water"]["agua"], found["salt_bridge_water"]["sense"]), (5, "cation-anion"))
        # The two groups in contact themselves, 3.9 Å: the bridge is of that one.
        found = {e["type"]: e for e in self.found(self.bridge(2.9, AMMONIUM, CARBOXYLATE, (-0.0957, 0.9954)))}
        self.assertEqual(set(found), {"water_bridge", "salt_bridge"})
        self.assertIs(found["water_bridge"]["salt"], True)


class ChemistryTest(unittest.TestCase):
    def test_charged_groups(self):
        """The atoms of each group, those whose centre it is, and its sign."""
        amine, five, six = [(0, 1), (0, 2), (0, 3)], cycle(5), cycle(6)
        four, benzene = [*amine, (0, 4)], "C C C C C C"
        for what, elements, bonds, count, ring, *groups in (
                ("carboxylate", "C O O C", amine, "0003", 0, (-1, [1, 2], [1, 2])),
                ("a protonated acid", "C O O C", amine, "0103", 0),
                ("phosphate", "P O O O O C", [*four, (4, 5)], "000003", 0, (-1, [1, 2, 3], [1, 2, 3])),
                ("a triester", "P O O O O C C C", [*four, (2, 5), (3, 6), (4, 7)], "00000333", 0),
                ("sulfate", "S O O O C", four, "00003", 0, (-1, [1, 2, 3], [1, 2, 3])),
                ("a sulfone", "S O O C C", four, "00033", 0),
                ("thiolate", "S C", [(0, 1)], "03", 0, (-1, [0], [0])), ("a thiol", "S C", [(0, 1)], "13", 0),
                ("one on a metal", "S C Fe", [(0, 1), (0, 2)], "030", 0),
                ("phenolate", benzene + " O", [*six, (0, 6)], "0111110", 6, (-1, [6], [6])),
                ("a phenol", benzene + " O", [*six, (0, 6)], "0111111", 6),
                ("sulfonium", "S C C C", amine, "0333", 0, (1, [0], [0])), ("a thioether", "S C C", amine[:2], "033", 0),
                ("hydroxamate", "N O C", amine[:2], "100", 0, (-1, [1], [1])), ("a nitro", "N O O C", amine, "0003", 0),
                ("an N-oxide", "N O C C C", four, "00333", 0),
                ("ammonium", "N C C C C", four, "03333", 0, (1, [0], [0])), ("a neutral amine", "N C", [(0, 1)], "23", 0),
                ("guanidinium", "C N N N C", [*amine, (3, 4)], "02213", 0, (1, [1, 2, 3], [0])),
                ("a neutral guanidine", "C N N N C", [*amine, (3, 4)], "02203", 0),
                ("amidinium", "C N N C", amine, "0223", 0, (1, [1, 2], [0])), ("an amidine", "C N N C", amine, "0213", 0),
                ("an amide", "C N O C", amine, "0203", 0),
                ("imidazolium", "C N C C N", five, "11111", 5, (1, [1, 4], [0, 1, 2, 3, 4])),
                ("an imidazole", "C N C C N", five, "11110", 5),
                ("two of one residue", "C O O C C C O O", [*amine, (3, 4), (4, 5), (5, 6), (5, 7)], "00022000", 0,
                 (-1, [1, 2], [1, 2]), (-1, [6, 7], [6, 7])),
                ("one of each sign", "C O O C N", [*amine, (3, 4)], "00023", 0, (1, [4], [4]), (-1, [1, 2], [1, 2]))):
            with self.subTest(what=what):
                charged = chemistry_of(*with_hydrogens(elements, bonds, count), ring).charged
                self.assertEqual([(g.sign, g.atoms, sorted(g.centre)) for g in charged], groups)

    def test_what_is_charged_without_hydrogens(self):
        three, four = [(0, 1), (0, 2), (0, 3)], [(0, 1), (0, 2), (0, 3), (0, 4)]
        for what, elements, bonds, groups in (
                ("a carboxylate", "C O O C", three, [(-1, [1, 2])]), ("a phosphate", "P O O O O C", [*four, (4, 5)], [(-1, [1, 2, 3])]),
                ("a sulfate", "S O O O C", four, [(-1, [1, 2, 3])]), ("a quaternary N", "N C C C C", four, [(1, [0])]),
                ("an N-oxide", "N O C C C", four, []), ("a thiolate, or a thiol", "S C", three[:1], []),
                ("an amine, or an ammonium", "N C", three[:1], []), ("an Arg's end", "C N N N C", [*three, (3, 4)], []),
                ("two of one residue", "C O O C C O O", [*three, (3, 4), (4, 5), (4, 6)], [(-1, [1, 2]), (-1, [5, 6])])):
            with self.subTest(what=what):
                self.assertEqual([(g.sign, g.atoms) for g in chemistry_of(elements, bonds).charged], groups)
        tyrosine = chemistry_of("C C C C C C O C", [*cycle(6), (0, 6), (3, 7)], 6)
        self.assertEqual((tyrosine.charged, len(tyrosine.rings), tyrosine.rich), ([], 1, [True]), "no phenolate, and its ring")
        # A methylated chain of seven phosphates, with its hydrogens: each has its own charge.
        at = range(2, 30, 4)
        chain = with_hydrogens("C O" + " P O O O" * 7, [(0, 1), *((p + end, p) for p in at for end in (-1, 1, 2, 3))], "3")
        made = chemistry_of(*chain)
        self.assertTrue(made.known[2:30].all())
        self.assertEqual([g.atoms for g in made.charged], [[p + 1, p + 2] for p in at[:-1]] + [[27, 28, 29]])

    def test_a_charge_stays_in_its_residue(self):
        """A C(NH2)2 bonded to the N of a Lys, each a residue: the charge is of the first, whose bond to the other is single."""
        found = Chemistry(interactions.topology(interactions.parse_system(LINKED)), LINKED["positions"]).charged
        self.assertEqual([(g.sign, g.atoms, g.centre, g.residue) for g in found if g.residue < 2], [(1, [7, 8], [6], 1)])

    def test_the_oxygens_of_an_oxo_group(self):
        """As acceptors those of a phosphate are one group; those of a thiophosphate, which share its charge with the S, and
        those of a sulfone are not."""
        four = [(0, 1), (0, 2), (0, 3), (0, 4)]
        for elements, oxo in (("P O O O O C", [-1, 0, 0, 0, -1]), ("P O O S O C", [-1] * 5)):
            made = chemistry_of(*with_hydrogens(elements, [*four, (4, 5)], "000003"))
            self.assertEqual(([g.atoms for g in made.charged], made.oxo_of[:5].tolist()), ([[1, 2, 3]], oxo))
        self.assertEqual(set(chemistry_of(*with_hydrogens("S O O C C", four, "00033")).oxo_of.tolist()), {-1})

    def test_aromatic_rings(self):
        six, five = cycle(6), cycle(5)
        self.assertEqual(len(chemistry_of("C C C C C C", six, 6).rings), 1)
        self.assertEqual(len(chemistry_of("N C C C C H", [*five, (0, 5)], 5).rings), 1, "a pyrrole")
        self.assertEqual(chemistry_of("C C C C C C", six, 6, bent=0.6).rings, [], "not flat")
        hydrogens = [(k, 6 + 2 * k + h) for k in range(6) for h in (0, 1)]
        self.assertEqual(chemistry_of("C C C C C C" + " H" * 12, [*six, *hydrogens], 6).rings, [], "a cyclohexane")
        self.assertEqual(chemistry_of("C C C C C C O O", [*six, (0, 6), (3, 7)], 6).rings, [], "a quinone: 4 electrons")
        ring = chemistry_of("N C C C C C O H", [*six, (1, 6), (0, 7)], 6)
        self.assertEqual((len(ring.rings), ring.rich), (1, [False]), "a pyridone, with its C=O: not for a cation")
        self.assertEqual(len(chemistry_of(*with_hydrogens("C N N N N", five, "11000"), 5).rings), 1, "a tetrazole")
        self.assertEqual(len(chemistry_of("Se C C C C", five, 5).rings), 1, "a selenophene")

    def test_who_accepts(self):
        for what, elements, bonds, does in (
                ("a carbonyl", "O C", [(0, 1)], True), ("an imine", "N C H", [(0, 1), (0, 2)], True),
                ("a neutral amine", "N C H H H H H", [(0, 1), (0, 2), (0, 3), (1, 4), (1, 5), (1, 6)], True),
                ("an ammonium", "N C H H H", [(0, 1), (0, 2), (0, 3), (0, 4)], False),
                ("an amide", "N C O C H H", [(0, 1), (1, 2), (1, 3), (0, 4), (0, 5)], False)):
            with self.subTest(what=what):
                self.assertEqual(bool(chemistry_of(elements, bonds).acceptor[0]), does)


class SymmetryTest(unittest.TestCase):
    def test_a_valine(self):
        """The two O of its carboxylate are alike; its two methyls are not: to swap them is to invert its CB."""
        names = ["N", "CA", "HA", "C", "O", "OXT", "CB", "HB", "CG1", "CG2"]
        z = [7, 6, 1, 6, 8, 8, 6, 1, 6, 6]
        bonds = [(0, 1), (1, 2), (1, 3), (3, 4), (3, 5), (1, 6), (6, 7), (6, 8), (6, 9)]
        ca = np.full(3, 0.9)
        c = ca + [-0.88, 0.88, 0.88]
        x = np.array([ca + [0.85, 0.85, -0.85], ca, ca + [0.6, -0.6, 0.6], c, c + [0, 1.2, 0], c + [0, 0, 1.2], [0, 0, 0],
                      [0.6, -0.6, -0.6], [-0.9, 0.9, -0.9], [-0.9, -0.9, 0.9]])
        made = {"z": z, "names": names, "residue_of": [0] * 10, "residues": ["VAL"], "bonds": bonds}
        chemistry = Chemistry(interactions.topology(made), x)
        self.assertEqual(chemistry.names(5), ["O", "OXT"])
        self.assertEqual(chemistry.names(8), ["CG1"])
        flat = symmetry.equivalent(range(10), interactions.topology(made).neighbours, z, x * [1, 1, 0])
        self.assertEqual(flat[9], 8, "alike by the bonds alone")

    def test_a_residue_longer_than_python_goes_deep(self):
        n = 3000
        neighbours = [[v for v in (i - 1, i + 1) if 0 <= v < n] for i in range(n)]
        colour = {i: min(i, n - 1 - i) for i in range(n)}
        image = symmetry._automorphism(0, n - 1, neighbours, colour, set(range(n)), np.zeros((n, 3)))
        self.assertEqual(image, {i: n - 1 - i for i in range(n)})

    def test_the_limit_of_steps(self):
        path = [[1], [0, 2], [1]], {0: 0, 1: 1, 2: 0}, {0, 1, 2}, np.zeros((3, 3))
        for steps, image in ((3, {0: 2, 1: 1, 2: 0}), (2, None)):  # one image tried for each of the three
            with mock.patch.object(symmetry, "MAX_STEPS", steps):
                self.assertEqual(symmetry._automorphism(0, 2, *path), image)


class RouteTest(unittest.TestCase):
    def serve(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        web = root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        server = start(web, Library(), Inbox(root / "results"), token="t")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}"

    def post(self, base, body: bytes, token="t"):
        request = urllib.request.Request(base + "/api/interactions", data=body, method="POST",
                                         headers={"X-Vitrall-Token": token})
        try:
            with urllib.request.urlopen(request) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_route(self):
        base, made = self.serve(), system(AMMONIUM, put(CARBOXYLATE, (2.9, 0, 0)))
        self.assertEqual(self.post(base, json.dumps(made).encode()), (200, ask(made)[1]))
        self.assertEqual(self.post(base, json.dumps(made).encode(), token="x")[0], 401)
        self.assertEqual(self.post(base, b"{}")[0], 400)


if __name__ == "__main__":
    unittest.main()
