"""Orbitals from Molden files against PySCF's own values (saved next to each fixture)."""
import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np

from helpers import between_held_plainly
from vitrall.readers import orbitals

DATA = Path(__file__).parent / "data"


class AgainstPySCF(unittest.TestCase):
    """Fixtures made by tools/make_orbital_fixtures.py: spherical d and f, and Cartesian d."""

    def check(self, name: str, functions: int):
        wf = orbitals.read_molden(DATA / f"{name}.molden")
        self.assertEqual(len(wf.functions), functions)
        ref = np.load(DATA / f"{name}.reference.npz")
        self.assertEqual(wf.homo(), int(ref["orbitals"][2]))
        for column, index in enumerate(ref["orbitals"]):
            theirs = ref["values"][:, column]
            mine = orbitals.evaluate(wf, int(index), ref["points"])
            error = np.abs(mine - theirs).max() / np.abs(theirs).max()
            self.assertLess(error, 1e-8, f"{name} orbital {index}")

    def test_benzene_def2svp(self):
        self.check("benzene_def2svp", 114)

    def test_water_ccpvtz_spherical_f(self):
        self.check("water_ccpvtz", 58)

    def test_water_631gss_cartesian_d(self):
        self.check("water_631gss_cart", 25)


MOLDEN = """[Molden Format]
[Atoms] Angs
H 1 1 0.0 0.0 0.0
[GTO]
1 0
s 1 1.0
 0.5 1.0
sp 1 1.0
 0.8 1.0 1.0

[MO]
Sym= A
Ene= -0.5
Spin= Alpha
Occup= 2.0
1 1.0
Sym= A
Ene= 0.2
Spin= Alpha
Occup= 0.0
3 1.0
"""


class Normalisation(unittest.TestCase):
    """Functions are normalised whatever the file's primitive coefficients are."""

    def setUp(self):
        path = Path(tempfile.mkdtemp()) / "h.molden"
        path.write_text(MOLDEN)
        self.wf = orbitals.read_molden(path)

    def test_shells(self):
        self.assertEqual(len(self.wf.functions), 1 + 1 + 3)  # s, then sp = s + p
        self.assertEqual(self.wf.homo(), 0)

    def test_s_value_at_centre(self):
        psi = orbitals.evaluate(self.wf, 0, np.zeros((1, 3)))
        self.assertAlmostEqual(psi[0], (2 * 0.5 / math.pi) ** 0.75, places=12)

    def test_p_function_integrates_to_one(self):
        # The second orbital is the px function of the sp shell: integrate psi^2 on a grid.
        axis = np.linspace(-7, 7, 71)
        step = axis[1] - axis[0]
        points = np.stack(np.meshgrid(axis, axis, axis, indexing="ij"), axis=-1).reshape(-1, 3)
        psi = orbitals.evaluate(self.wf, 1, points)
        self.assertAlmostEqual(float((psi ** 2).sum() * step ** 3), 1.0, places=6)
        self.assertGreater(orbitals.evaluate(self.wf, 1, np.array([[0.5, 0, 0]]))[0], 0)

    def test_errors(self):
        path = Path(tempfile.mkdtemp()) / "bad.molden"
        path.write_text("[Molden Format]\n[Atoms] AU\n")
        with self.assertRaises(orbitals.OrbitalFileError):
            orbitals.read_molden(path)


class ForView(unittest.TestCase):
    def test_payload(self):
        wf = orbitals.read_molden(DATA / "water_ccpvtz.molden")
        data = orbitals.for_view(wf)
        json.dumps(data)  # plain JSON
        labels = [o["label"] for o in data["orbitals"]]
        self.assertEqual(labels, ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"])
        self.assertEqual(len(data["atoms"]["elements"]), 3)
        self.assertEqual(len(data["atoms"]["bonds"]), 4)  # two O-H bonds
        # Each atom is named by its element and its 1-based number.
        symbols = {1: "H", 8: "O"}
        self.assertEqual(data["atoms"]["names"],
                         [f"{symbols[z]}{i + 1}" for i, z in enumerate(data["atoms"]["elements"])])
        g = data["grid"]
        ref = data["reference"]
        homo = data["orbitals"][ref["orbital"]]
        self.assertEqual(homo["label"], "HOMO")
        # The reference values are psi at the listed grid points.
        nx, ny = g["shape"][0], g["shape"][1]
        i = np.array(ref["indices"][:20])
        ijk = np.stack([i % nx, (i // nx) % ny, i // (nx * ny)], axis=1)
        points = (np.array(g["origin"]) + ijk * g["spacing"]) / orbitals.BOHR
        np.testing.assert_allclose(orbitals.evaluate(wf, homo["index"], points), ref["values"][:20], rtol=1e-9)
        # The flattened terms give the same orbital as the basis does.
        terms = np.array(homo["terms"]).reshape(-1, 8)
        d = points[:, None, :] - terms[None, :, :3]
        psi = (terms[:, 4] * d[..., 0] ** terms[:, 5] * d[..., 1] ** terms[:, 6] * d[..., 2] ** terms[:, 7]
               * np.exp(-terms[:, 3] * (d ** 2).sum(-1))).sum(1)
        np.testing.assert_allclose(psi, ref["values"][:20], rtol=1e-6, atol=1e-9)


class Electrons(unittest.TestCase):
    """The electrons of the file's orbitals, by spin where the occupations tell it."""

    def count(self, alpha: list[float], beta: list[float] | None = None) -> dict:
        rows = [orbitals.Orbital("", k, n, spin, np.zeros(1)) for spin, given in (("Alpha", alpha), ("beta", beta or []))
                for k, n in enumerate(given)]
        shell = orbitals.Shell(0, 0, np.array([0.4]), np.array([1.0]), False)
        return orbitals.electrons(orbitals.Wavefunction(np.array([2], dtype=np.uint8), np.zeros((1, 3)), [shell], rows))

    def test_by_spin(self):
        self.assertEqual(self.count([2, 2, 0]), {"alpha": 2, "beta": 2})
        self.assertEqual(self.count([2, 1, 1, 0]), {"alpha": 3, "beta": 1})  # half filled: alphas
        self.assertEqual(self.count([1, 1, 1, 0], [1, 0, 0, 0]), {"alpha": 3, "beta": 1})
        self.assertEqual(self.count([1, 0], [1, 1]), {"alpha": 1, "beta": 2})
        self.assertEqual(self.count([0, 0], [1, 0]), {"alpha": 0, "beta": 1})

    def test_near_a_whole_number_is_that_number(self):
        self.assertEqual(self.count([1.9995, 0.999, 0.001]), {"alpha": 2, "beta": 1})
        self.assertEqual(self.count([0.9995, 0.0005], [0.999]), {"alpha": 1, "beta": 1})

    def test_occupations_that_tell_no_spins(self):
        for alpha, beta, total in (([2, 1.96, 1.37, 0.63, 0.04], None, 6), ([2, 1.998], None, 3.998),
                                   ([2, 0.002], None, 2.002), ([2, -1], None, 1), ([3, 0], None, 3), ([2, 0], [1, 0], 3),
                                   ([1, 0.5], [1, 0.5], 3)):
            told = self.count(alpha, beta)
            self.assertEqual(list(told), ["total"], (alpha, beta))
            self.assertAlmostEqual(told["total"], total, places=12)

    def test_all_the_orbitals_of_the_file_count(self):
        wf = orbitals.read_molden(DATA / "benzene_def2svp.molden")
        data = orbitals.for_view(wf)
        self.assertEqual(list(data)[2:4], ["orbitals", "electrons"])
        self.assertEqual(data["electrons"], {"alpha": 21, "beta": 21})  # of six orbitals sent, three filled


def scene_atoms(*atoms: tuple[int, float, float, float]) -> dict:
    """The atoms of the scene of these (atomic number, then Å), an s function on each, the first orbital full."""
    shells = [orbitals.Shell(k, 0, np.array([0.4]), np.array([1.0]), False) for k in range(len(atoms))]
    rows = [orbitals.Orbital(str(k), k - 0.5, 0.0 if k else 2.0, "Alpha", row)
            for k, row in enumerate(np.eye(len(atoms)))]
    wf = orbitals.Wavefunction(np.array([a[0] for a in atoms], dtype=np.uint8),
                               np.array([a[1:] for a in atoms]) / orbitals.BOHR, shells, rows)
    return json.loads(json.dumps(orbitals.for_view(wf)))["atoms"]


class Bonds(unittest.TestCase):
    """The bonds of a calculation's scene, found by distance, and its metals side by side, apart."""

    def test_two_metals_side_by_side_are_apart(self):
        atoms = scene_atoms((26, 1.35, 0, 0), (16, 0, 1.7371, 0), (26, -1.35, 0, 0), (42, -4.05, 0, 0))
        self.assertEqual(atoms["bonds"], [0, 1, 1, 2])  # a metal's bonds to any other element stay
        self.assertEqual(atoms["metal_metal"], [0, 2, 2, 3])  # whichever the metals

    def test_without_them_the_scene_is_what_it_was(self):
        keys = ["positions", "elements", "bonds", "radii", "names"]
        self.assertEqual(list(scene_atoms((26, 0, 0, 0), (16, 0, 2.2, 0))), keys)
        self.assertEqual(list(scene_atoms((26, 0, 0, 0), (26, 0, 5.0, 0))), keys)  # too far apart
        self.assertEqual(list(scene_atoms((26, 0, 0, 0))), keys)

    def test_a_metal_is_not_joined_to_the_atom_between_two_it_holds(self):
        acetate = [(8, 2.194, 1.093, 0), (8, 2.194, -1.093, 0), (6, 2.8, 0, 0), (6, 4.3, 0, 0)]
        self.assertEqual(scene_atoms((20, 0, 0, 0), *acetate)["bonds"], [0, 1, 0, 2, 1, 3, 2, 3, 3, 4])
        allyl = [(6, 1.75, 1.2, 0), (6, 1.75, -1.2, 0), (6, 2.3, 0, 0.6)]
        self.assertEqual(scene_atoms((46, 0, 0, 0), *allyl)["bonds"], [0, 1, 0, 2, 0, 3, 1, 3, 2, 3])

    def test_side_by_side(self):
        z = np.array([26, 42, 16, 6], dtype=np.uint8)
        pairs = np.array([[0, 1], [0, 2], [2, 3], [1, 0]], dtype=np.int32)
        self.assertEqual(orbitals.side_by_side(z, pairs).tolist(), [True, False, False, True])
        self.assertEqual(orbitals.side_by_side(z, pairs[:0]).tolist(), [])

    def test_bonds_that_one_radius_for_every_heavy_element_got_wrong(self):
        # 1.15 times the sum of the radii: La-O 3.14 Å and Pt-O 2.32 Å, both 2.48 Å when they were 1.5 Å.
        self.assertEqual(scene_atoms((57, 0, 0, 0), (8, 0, 0, 2.9))["bonds"], [0, 1])
        self.assertEqual(scene_atoms((78, 0, 0, 0), (8, 0, 0, 2.4))["bonds"], [])

    def test_a_partial_bond_is_past_a_bond_and_within_the_sum_plus_0_4(self):
        # C-H: the radii sum 1.07 Å; a bond under 1.2305 Å, a partial one from there to under 1.47 Å.
        for distance, bonds, partial in ((1.23, [0, 1], None), (1.231, [], [0, 1]), (1.469, [], [0, 1]),
                                         (1.471, [], None)):
            atoms = scene_atoms((6, 0, 0, 0), (1, distance, 0, 0))
            self.assertEqual((atoms["bonds"], atoms.get("partial")), (bonds, partial), distance)
        z = np.array([6, 1], dtype=np.uint8)
        total = float(orbitals.elements.COVALENT_RADII[z].sum())
        for distance, count in ((total * 1.15, 1), (total + 0.4, 0)):  # at the limits themselves
            pairs = orbitals.partial_bonds(z, np.array([[0, 0, 0], [distance, 0, 0]]))
            self.assertEqual(pairs.shape, (count, 2), distance)

    def test_a_metal_has_no_partial_bond(self):
        for other in (6, 26):  # Fe-C and Fe-Fe, past a bond's reach and within the sum plus 0.4 Å
            total = float(orbitals.elements.COVALENT_RADII[[26, other]].sum())
            xyz = np.array([[0, 0, 0], [max(total * 1.15, total + 0.39), 0, 0]])
            self.assertEqual(orbitals.partial_bonds(np.array([26, other]), xyz).tolist(), [])
        self.assertNotIn("partial", scene_atoms((26, 0, 0, 0), (6, 2.43, 0, 0)))

    def test_a_hydrogen_in_transit(self):
        atoms = scene_atoms((7, -1.22, 0, 0), (1, 0, 0, 0), (6, 1.36, 0, 0), (6, 2.88, 0, 0))
        self.assertEqual((atoms["bonds"], atoms["partial"]), ([2, 3], [0, 1, 1, 2]))

    def test_both_rules_against_all_pairs(self):
        rng = np.random.default_rng(13)
        lattice = np.stack(np.meshgrid(*[np.arange(6)] * 3), axis=-1).reshape(-1, 3)
        places = [rng.random((300, 3)) * size for size in (4, 9, 14)]
        # Lattices of the sides that the cells of each rule may have: the atoms are on their borders.
        places += [lattice * side for side in (1.15 * 2 * 1.32, 2 * 1.05 + 0.4, 1.15 * 1.07, 1.07 + 0.4)]
        for numbers in ([1, 6, 7, 8, 16, 26], [1, 6], [26, 42, 55], [1]):
            for xyz in places:
                z = rng.choice(numbers, len(xyz)).astype(np.uint8)
                d = np.linalg.norm(xyz[:, None] - xyz[None], axis=-1)
                radii, light = orbitals.elements.COVALENT_RADII[z], ~orbitals.METALS[z]
                total = radii[:, None] + radii[None]
                partial = (d >= total * 1.15) & (d < total + 0.4) & light[:, None] & light[None]
                bonded = d < total * 1.15
                bonded &= ~between_held_plainly(z, d, bonded)
                for got, near in ((orbitals.bonds_by_distance(z, xyz), bonded),
                                  (orbitals.partial_bonds(z, xyz), partial)):
                    self.assertEqual(got.dtype, np.int32)
                    np.testing.assert_array_equal(got, np.argwhere(np.triu(near, k=1)).reshape(-1, 2))


def transit(x: float) -> list[tuple[float, float, float]]:
    """A hydrogen at x between a carbon and a nitrogen, 2.95 Å apart, and two irons as far apart as twice x."""
    return [(0, 0, 0), (x, 0, 0), (2.95, 0, 0), (0, 9, 0), (2 * x, 9, 0)]


class Geometries(unittest.TestCase):
    """What is drawn between the atoms at each geometry, with orbitals or without."""

    Z = np.array([6, 1, 7, 26, 26], dtype=np.uint8)
    PLACES = (1.09, 1.1, 1.4, 1.4, 1.93, 1.09)
    BONDED, HALF, GIVEN = ({"bonds": [0, 1], "metal_metal": [3, 4]}, {"bonds": [], "metal_metal": [3, 4], "partial": [0, 1]},
                           {"bonds": [1, 2]})

    def made(self, places=PLACES, energies=None) -> tuple[dict, orbitals.Steps | None]:
        given = np.full(len(places), np.nan) if energies is None else np.array(energies)
        data, steps = orbitals.geometries_for_view(self.Z, np.array([transit(x) for x in places], dtype=float), given)
        return json.loads(json.dumps(data, allow_nan=False)), steps

    def test_the_bonds_of_one(self):
        for x, lists in ((1.09, self.BONDED), (1.4, self.HALF), (1.93, self.GIVEN)):
            self.assertEqual(orbitals.bonds_for_view(self.Z, np.array(transit(x))), lists)

    def test_several_from_the_first(self):
        data, steps = self.made(energies=[-1.5, np.nan, -3, -4, -5, -6])
        self.assertEqual(list(data), ["title", "atoms", "steps"])
        self.assertEqual({key: data["atoms"][key] for key in self.BONDED}, self.BONDED)
        self.assertNotIn("partial", data["atoms"])
        np.testing.assert_allclose(np.reshape(data["atoms"]["positions"], (-1, 3)), transit(1.09), atol=1e-12)
        # An item where they change alone, back to the first ones too.
        self.assertEqual(data["steps"], {"energies": [-1.5, None, -3, -4, -5, -6], "bonds": [
            [0, self.BONDED], [2, self.HALF], [4, self.GIVEN], [5, self.BONDED]]})
        self.assertEqual(steps.frames, 6)
        np.testing.assert_allclose(steps.block(4, 1)[0][0], transit(1.93), atol=1e-6)

    def test_a_carboxylate_held_by_two_oxygens_and_by_one(self):
        both = [(0, 0, 0), (2.194, 1.093, 0), (2.194, -1.093, 0), (2.8, 0, 0)]  # Ca, O, O and the carbon between
        one = [*both[:2], (3.4, -1.093, 0), both[3]]  # the second oxygen turned away, 3.6 Å from the calcium
        data, _ = orbitals.geometries_for_view(np.array([20, 8, 8, 6], dtype=np.uint8), np.array([both, both, one, both]),
                                               np.full(4, np.nan))
        held, joined = {"bonds": [0, 1, 0, 2, 1, 3, 2, 3]}, {"bonds": [0, 1, 0, 3, 1, 3, 2, 3]}
        self.assertEqual(data["atoms"]["bonds"], held["bonds"])
        self.assertEqual(data["steps"]["bonds"], [[0, held], [2, joined], [3, held]])

    def test_the_same_all_along(self):
        self.assertEqual(self.made((1.09, 1.1), [-1, -2])[0]["steps"], {"energies": [-1, -2]})

    def test_one_alone_is_as_it_is_among_others(self):
        for x in self.PLACES:
            alone, steps = self.made((x,), [-1])
            self.assertEqual((list(alone), steps), (["title", "atoms"], None))
            self.assertEqual(alone["atoms"], self.made((x, 5.0))[0]["atoms"])


if __name__ == "__main__":
    unittest.main()
