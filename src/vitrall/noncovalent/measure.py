"""Each kind of interaction between two groups of residues, A and B, measured on the positions of one instant."""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

from .chemistry import Chemistry
from .criteria import BONDI_RADII, LIMIT, WIDER
from .geometry import angle, joined, off_axis, pairs, planes
from .hydrogens import cone

HELD = 2.8  # Å: an O or N this near a metal is held by it
TURNS = np.radians(np.arange(0, 360, 5))
HBONDED = ("hbond", "water_bridge", "water_bridge2")  # the kinds whose sides are donors and acceptors
# What each side is, A's first, and with their parts changed over (`turned`).
SENSES = {"hbond": ("donor-acceptor", "acceptor-donor"), "halogen": ("halogen-acceptor", "acceptor-halogen"),
          "metal": ("metal-donor", "donor-metal"), "cation_pi": ("ring-cation", "cation-ring")}


class Interaction(NamedTuple):
    """One interaction: its kind and sense; of each side its residue, the names of its atoms (those alike, of the group or
    of the ring; none in a hydrophobic contact) and, for rings and charged groups, the atoms whose centre it is; what was
    measured (0 where the kind has no such measure); its atoms and waters (-1: none); whether it is part of a salt
    bridge: a hydrogen bond, or a bridge by one water, between two groups of opposite charge; and whether it is only possible,
    there if a hydrogen that nobody saw points so (then no measure of that hydrogen is given: NaN)."""
    kind: str
    sense: str
    residue_a: int
    residue_b: int
    names_a: list[str]
    names_b: list[str]
    centre_a: list[int] | None
    centre_b: list[int] | None
    d: float
    d2: float
    angle: float
    angle2: float
    atom_a: int
    atom_b: int
    water: int
    water2: int
    salt: bool
    possible: bool = False


class Measure:
    """The interactions between the residues A and the residues B, none in both and none a water: every water may bridge."""

    def __init__(self, chemistry: Chemistry, a, b, turns=None, either=frozenset()):
        self.chemistry = q = chemistry
        self.turns = np.zeros(len(q.z), dtype=bool) if turns is None else turns  # nobody knows where their hydrogens point
        self.either = either  # the two N of a His, one of them with a hydrogen
        self.maybe: set[tuple] = set()  # the keys of what is possible
        self.in_a, self.in_b = np.zeros(len(q.water), bool), np.zeros(len(q.water), bool)
        self.in_a[sorted(a)] = True
        self.in_b[sorted(b)] = True
        self.of_a, self.of_b = self.in_a[q.residue], self.in_b[q.residue]  # per atom
        either = self.in_a | self.in_b
        self.cations, self.anions = (np.array([k for k, g in enumerate(q.charged) if g.sign == sign and either[g.residue]],
                                              dtype=int) for sign in (1, -1))
        self.ring_residue = np.array([q.residue[ring[0]] for ring in q.rings], dtype=int)
        # The waters that may bridge: their O and their two H (the extra point of a water of 4 is not counted).
        self.oxygens = np.array([i for i in np.nonzero(q.water[q.residue] & (q.z == 8))[0].tolist()
                                 if len(q.hydrogens[i]) == 2], dtype=int)
        self.loose = self.oxygens[self.turns[self.oxygens]]
        self.oxygens = self.oxygens[~self.turns[self.oxygens]]
        self.water_h = np.array([q.hydrogens[i] for i in self.oxygens], dtype=int).reshape(-1, 2)
        self.seen: dict[tuple, tuple] = {}  # (kind, turned, side of A, side of B, a, b, water, water2): (d, d2, angle, angle2)
        self.direct: set[tuple[int, int]] = set()  # the charged groups, A's first, in a salt bridge without a water between

    def found(self, x) -> list[Interaction]:
        """All there is with the atoms at x (n, 3)."""
        self._hydrogen_bonds(x)
        self._salt_bridges(x)
        self._hydrophobic(x)
        self._rings(x)
        self._halogens(x)
        self._metals(x)
        self._waters(x)
        self._possible_bonds(x)
        self._possible_bridges(x)
        return [self._described(*key, *measured)._replace(possible=key in self.maybe) for key, measured in self.seen.items()]

    def _sides(self, mask) -> tuple[np.ndarray, np.ndarray]:
        """The atoms of the mask that are of A, and those of B."""
        return np.nonzero(mask & self.of_a)[0], np.nonzero(mask & self.of_b)[0]

    def _note(self, kind: str, turned: bool, side_a, side_b, d, d2=None, angle=None, angle2=None, a=None, b=None,
              water=None, water2=None) -> None:
        """side_a and side_b tell which interaction it is (the atoms alike, charged groups, rings or residues); a and b, its
        atoms. One for each interaction, pair of atoms and water: that of the least distance."""
        n = len(side_a)

        def column(values, none):
            return [none] * n if values is None else np.asarray(values).tolist()

        for row in zip(column(side_a, 0), column(side_b, 0), column(a, -1), column(b, -1), column(water, -1),
                       column(water2, -1), column(d, 0.0), column(d2, 0.0), column(angle, 0.0), column(angle2, 0.0)):
            key, measured = (kind, turned, *row[:6]), row[6:]
            if key not in self.seen or measured[0] < self.seen[key][0]:
                self.seen[key] = measured

    def _angle_at_acceptor(self, x, h, acceptor) -> tuple[np.ndarray, np.ndarray]:
        """The angle H···A-X: the least of those with the heavy neighbours X of A, and how many they are. Without any (a
        water), 0 and 0: it does not apply."""
        heavy = self.chemistry.heavy4[acceptor]
        least = np.full(len(acceptor), 360.0)
        for k in range(heavy.shape[1]):
            there = heavy[:, k] >= 0
            if there.any():
                least[there] = np.minimum(least[there], angle(x[h[there]], x[acceptor[there]], x[heavy[there, k]]))
        return np.where(least > 180.0, 0.0, least), (heavy >= 0).sum(axis=1)

    def _best_hydrogen(self, x, donor, acceptor) -> tuple[np.ndarray, np.ndarray]:
        """The H of each donor with the widest angle D-H···A, and that angle; -1 without any H."""
        own = self.chemistry.hydrogens4[donor]
        best, widest = np.full(len(donor), -1, dtype=int), np.full(len(donor), -1.0)
        for k in range(own.shape[1]):
            there = own[:, k] >= 0
            if not there.any():
                continue
            wide = np.full(len(donor), -1.0)
            wide[there] = angle(x[donor[there]], x[own[there, k]], x[acceptor[there]])
            more = wide > widest
            best[more], widest[more] = own[more, k], wide[more]
        return best, widest

    def _opposite(self, a, b) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Whether the atoms a[k] and b[k] are of two groups of opposite charge, and those groups."""
        q = self.chemistry
        ga, gb = q.group_of[a], q.group_of[b]
        sign = np.array([g.sign for g in q.charged] + [0])
        return (ga >= 0) & (gb >= 0) & (sign[ga] * sign[gb] < 0), ga, gb

    def _nearest(self, x, one: int, other: int) -> tuple[int, int, float]:
        """The nearest atoms of two charged groups, and their distance."""
        a, b = self.chemistry.charged[one].atoms, self.chemistry.charged[other].atoms
        d = np.linalg.norm(x[a][:, None, :] - x[b][None, :, :], axis=2)
        p, q = np.unravel_index(int(d.argmin()), d.shape)
        return a[p], b[q], float(d[p, q])

    def _middle(self, x, group: int) -> np.ndarray:
        return x[self.chemistry.charged[group].atoms].mean(axis=0)

    # ---- each kind ----

    def _hydrogen_bonds(self, x) -> None:
        q = self.chemistry
        donors = np.zeros(len(q.z), dtype=bool)
        donors[q.donors] = True
        donors &= ~self.turns
        (donors_a, donors_b), (acceptors_a, acceptors_b) = self._sides(donors), self._sides(q.acceptor)
        for donor, acceptor, turned in ((donors_a, acceptors_b, False), (donors_b, acceptors_a, True)):
            i, j, d = pairs(x[donor], x[acceptor], LIMIT["HBOND_DA_MAX"])
            if not len(i):
                continue
            don, acc = donor[i], acceptor[j]
            ok = ~q.near(don, acc, LIMIT["TOPO_MIN_BONDS"])
            don, acc, d = don[ok], acc[ok], d[ok]
            h, dha = self._best_hydrogen(x, don, acc)
            ok = dha >= LIMIT["HBOND_DHA_MIN"]
            don, h, acc, d, dha = don[ok], h[ok], acc[ok], d[ok], dha[ok]
            hax, heavy = self._angle_at_acceptor(x, h, acc)
            ha = np.linalg.norm(x[h] - x[acc], axis=1)
            # An acceptor on its own needs the angle with each heavy neighbour, if it has any.
            oxo = q.oxo_of[acc]
            ok = (oxo >= 0) | (heavy == 0) | (hax >= LIMIT["HBOND_HAX_MIN"])
            # A terminal O of an oxo group needs none: for each donor and group only one O counts, that of the shortest H···A.
            k = np.nonzero(oxo >= 0)[0]
            if len(k):
                k = k[np.lexsort((ha[k], oxo[k], don[k]))]
                again = np.zeros(len(k), dtype=bool)
                again[1:] = (don[k][1:] == don[k][:-1]) & (oxo[k][1:] == oxo[k][:-1])
                ok[k[again]] = False
            don, acc, measured = don[ok], acc[ok], (d[ok], ha[ok], dha[ok], hax[ok])
            # It is of the donor's atoms alike with the acceptor's; A's atom comes first, and `turned` tells which it is.
            a, b = (acc, don) if turned else (don, acc)
            self._note("hbond", turned, q.alike_hbond[a], q.alike_hbond[b], *measured, a, b)

    def _salt_bridges(self, x) -> None:
        if not len(self.cations) or not len(self.anions):
            return
        q, most = self.chemistry, LIMIT["SALT_D_MAX"]
        middles = [[self._middle(x, k) for k in of] for of in (self.cations, self.anions)]
        wide = [max(float(np.linalg.norm(x[q.charged[k].atoms] - at, axis=1).max()) for k, at in zip(of, middle))
                for of, middle in zip((self.cations, self.anions), middles)]  # how far from it a group's atoms go
        # The centres farther apart than this have no atoms within the criterion.
        i, j, apart = pairs(*middles, most + sum(wide) + 0.1)
        for one, other, between in zip(self.cations[i].tolist(), self.anions[j].tolist(), apart.tolist()):
            turned = bool(self.in_b[q.charged[one].residue])  # the cation is B's
            if turned == self.in_b[q.charged[other].residue]:  # both on one side
                continue
            a, b, d = self._nearest(x, one, other)
            if d > most:
                continue
            if turned:  # A's group first
                one, other, a, b = other, one, b, a
            self.direct.add((one, other))
            self._note("salt_bridge", False, [one], [other], [d], [between], a=[a], b=[b])

    def _hydrophobic(self, x) -> None:
        """For each pair of residues, the least distance between their apolar C, and those two."""
        q = self.chemistry
        mine, others = self._sides(q.hydrophobic)
        i, j, d = pairs(x[mine], x[others], LIMIT["HYD_D_MAX"])
        a, b = mine[i], others[j]
        ra, rb = q.residue[a], q.residue[b]
        order = np.lexsort((d, rb, ra))
        a, b, ra, rb, d = a[order], b[order], ra[order], rb[order], d[order]
        first = np.ones(len(d), dtype=bool)
        first[1:] = (ra[1:] != ra[:-1]) | (rb[1:] != rb[:-1])
        self._note("hydrophobic", False, ra[first], rb[first], d[first], a=a[first], b=b[first])

    def _rings(self, x) -> None:
        q = self.chemistry
        mine, others = np.nonzero(self.in_a[self.ring_residue])[0], np.nonzero(self.in_b[self.ring_residue])[0]
        centre, normal = planes(x, q.rings, [*mine.tolist(), *others.tolist()])
        i, j, d = pairs(centre[mine], centre[others], max(LIMIT["PI_D_MAX"], LIMIT["PI_T_D_MAX"]))
        a, b = mine[i], others[j]
        v = centre[b] - centre[a]
        tilt = np.degrees(np.arccos(np.clip(np.abs((normal[a] * normal[b]).sum(axis=1)), 0, 1)))
        # How far the centre of a ring is to the side of the other's axis: the lesser of the two.
        offset = np.minimum(off_axis(v, normal[a]), off_axis(v, normal[b]))
        flat = (tilt <= LIMIT["PI_PAR_ANG_MAX"]) & (d <= LIMIT["PI_D_MAX"]) & (offset <= LIMIT["PI_PAR_OFFSET_MAX"])
        t = (tilt >= LIMIT["PI_T_ANG_MIN"]) & (d <= LIMIT["PI_T_D_MAX"]) & (offset <= LIMIT["PI_T_OFFSET_MAX"]) & ~flat
        for kind, ok in (("pi_stacking", flat), ("pi_t", t)):
            self._note(kind, False, a[ok], b[ok], d[ok], offset[ok], tilt[ok])
        if not len(self.cations):
            return
        charge = np.array([x[q.charged[k].centre].mean(axis=0) for k in self.cations])
        of = np.array([q.charged[k].residue for k in self.cations])
        rich = np.array(q.rich, dtype=bool)  # a ring with a C=O out of it is not for a cation
        for rings, near, turned in ((mine, self.in_b[of], False), (others, self.in_a[of], True)):
            rings, near = rings[rich[rings]], np.nonzero(near)[0]
            i, j, d = pairs(centre[rings], charge[near], LIMIT["CATPI_D_MAX"])
            ring, cation = rings[i], near[j]
            v = charge[cation] - centre[ring]
            offset = off_axis(v, normal[ring])
            theta = np.degrees(np.arccos(np.clip(np.abs((v * normal[ring]).sum(axis=1)) / np.maximum(d, 1e-9), 0, 1)))
            ok = theta <= LIMIT["CATPI_THETA_MAX"]  # a cone on the ring's normal
            a, b = ring[ok], self.cations[cation[ok]]
            if turned:  # the ring is B's
                a, b = b, a
            self._note("cation_pi", turned, a, b, d[ok], offset[ok], theta[ok])

    def _halogens(self, x) -> None:
        q = self.chemistry
        radius = np.zeros(max(int(q.z.max()), *BONDI_RADII) + 1)
        for element, r in BONDI_RADII.items():
            radius[element] = r
        acceptors_a, acceptors_b = self._sides(q.acceptor)
        for of, acceptor, turned in ((self.of_a, acceptors_b, False), (self.of_b, acceptors_a, True)):
            carbon, halogen = q.halogens[of[q.halogens[:, 0]]].T
            i, j, d = pairs(x[halogen], x[acceptor], 2 * max(BONDI_RADII.values()) + LIMIT["XB_D_EXTRA"])
            c, hal, acc = carbon[i], halogen[i], acceptor[j]
            ok = ~q.near(hal, acc, LIMIT["TOPO_MIN_BONDS"])
            c, hal, acc, d = c[ok], hal[ok], acc[ok], d[ok]
            touching = radius[q.z[hal]] + radius[q.z[acc]]
            cxa = angle(x[c], x[hal], x[acc])
            heavy = q.heavy4[acc, 0]
            at_acceptor = np.where(heavy >= 0, angle(x[hal], x[acc], x[np.where(heavy >= 0, heavy, acc)]), 0.0)
            ok = (d <= touching + LIMIT["XB_D_EXTRA"]) & (cxa >= LIMIT["XB_CXA_MIN"])
            a, b = (acc[ok], hal[ok]) if turned else (hal[ok], acc[ok])
            self._note("halogen", turned, q.alike[a], q.alike[b], d[ok], touching[ok], cxa[ok], at_acceptor[ok], a, b)

    def _behind(self, x, metal: int, donor: int) -> bool:
        """Whether the donor is bonded to another atom that the metal holds, bonded to it or near enough, nearer by more than
        METAL_BEHIND: the outer O of a haem's O2. The other one is looked for on either side."""
        q = self.chemistry
        most, d = WIDER.get(int(q.z[metal]), LIMIT["METAL_D_MAX"]), float(np.linalg.norm(x[donor] - x[metal]))
        for v in q.bonded[donor]:
            nearer = float(np.linalg.norm(x[v] - x[metal]))
            held = (q.z[v] > 1 and v in q.topology.neighbours[metal]) or (q.coordinates[v] and nearer <= most)
            if held and nearer < d - LIMIT["METAL_BEHIND"]:
                return True
        return False

    def _metals(self, x) -> None:
        q = self.chemistry
        (metals_a, metals_b), (donors_a, donors_b) = self._sides(q.metal), self._sides(q.coordinates)
        for metals, donors, turned in ((metals_a, donors_b, False), (metals_b, donors_a, True)):
            i, j, d = pairs(x[metals], x[donors], max(LIMIT["METAL_D_MAX"], *WIDER.values()))
            metal, donor = metals[i], donors[j]
            most = np.array([WIDER.get(z, LIMIT["METAL_D_MAX"]) for z in q.z[metal].tolist()])
            # A donor bonded to the metal is always there, however far.
            ok = ~q.near(metal, donor, 2) & (d <= most)
            may = set(donors.tolist())
            bonded = [(m, v) for m in metals.tolist() for v in q.topology.neighbours[m] if v in may]
            held, holding = np.array(bonded, dtype=int).reshape(-1, 2).T
            metal, donor = np.concatenate((metal[ok], held)), np.concatenate((donor[ok], holding))
            front = np.array([not self._behind(x, m, v) for m, v in zip(metal.tolist(), donor.tolist())], dtype=bool)
            metal, donor = metal[front], donor[front]
            d = np.linalg.norm(x[metal] - x[donor], axis=1)
            a, b = (donor, metal) if turned else (metal, donor)
            self._note("metal", turned, q.alike[a], q.alike[b], d, a=a, b=b)

    def _bonded_to_water(self, x, atom, w) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """The hydrogen bond between atom[k] and the water w[k] (a place in self.oxygens), whichever gives it, by the criteria
        of the others: whether there is one, the widest angle D-H···A, and the distance to the O."""
        q, oxygen = self.chemistry, self.oxygens[w]
        d = np.linalg.norm(x[atom] - x[oxygen], axis=1)
        widest = np.zeros(len(atom))
        for k in (0, 1):  # the water gives: the angle at the acceptor, for one on its own
            h = self.water_h[w, k]
            hax, heavy = self._angle_at_acceptor(x, h, atom)
            ok = q.acceptor[atom] & ((heavy == 0) | (q.oxo_of[atom] >= 0) | (hax >= LIMIT["HBOND_HAX_MIN"]))
            widest = np.where(ok, np.maximum(widest, angle(x[oxygen], x[h], x[atom])), widest)
        # The atom gives, with the best of its H, unless they turn: a water has no angle at the acceptor.
        widest = np.where(self.turns[atom], widest, np.maximum(widest, self._best_hydrogen(x, atom, oxygen)[1]))
        return (d <= LIMIT["HBOND_DA_MAX"]) & (widest >= LIMIT["HBOND_DHA_MIN"]), widest, d

    def _beside_water(self, x, atoms) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Those of these atoms with a hydrogen bond to a water: the atom, the water, the angle and the distance."""
        i, w, _ = pairs(x[atoms], x[self.oxygens], LIMIT["HBOND_DA_MAX"])
        atom = atoms[i]
        ok, wide, d = self._bonded_to_water(x, atom, w)
        atom, w, wide, d = atom[ok], w[ok], wide[ok], d[ok]
        # Of an oxo group only one O counts for each water, the nearest, as in a hydrogen bond.
        oxo = self.chemistry.oxo_of[atom]
        order = np.lexsort((d, oxo, w))
        again = np.zeros(len(atom), dtype=bool)
        again[order[1:]] = ((oxo[order][1:] >= 0) & (oxo[order][1:] == oxo[order][:-1])
                            & (w[order][1:] == w[order][:-1]))
        return atom[~again], w[~again], wide[~again], d[~again]

    def _waters(self, x) -> None:
        """What goes by a water: bridges of one (A···water···B, a hydrogen bond on each side) and of two; and the salt bridge
        by a water, one that bridges two groups of opposite charge that are not in contact themselves (it is no cut-off)."""
        if not len(self.oxygens):
            return
        q, alike = self.chemistry, self.chemistry.alike_hbond
        polar_a, polar_b = self._sides(q.polar)
        atom_a, water_a, angle_a, d_a = self._beside_water(x, polar_a)
        atom_b, water_b, angle_b, d_b = self._beside_water(x, polar_b)
        i, j = joined(water_a, water_b)
        ok = ~q.near(atom_a[i], atom_b[j], LIMIT["TOPO_MIN_BONDS"])
        i, j = i[ok], j[ok]
        a, b, water = atom_a[i], atom_b[j], self.oxygens[water_a[i]]
        self._note("water_bridge", False, alike[a], alike[b], d_a[i], d_b[j], angle_a[i], angle_b[j], a, b, water)
        opposite, ga, gb = self._opposite(a, b)
        for k in np.nonzero(opposite)[0]:
            one, other = int(ga[k]), int(gb[k])
            if (one, other) in self.direct:
                continue
            near_a, near_b, d = self._nearest(x, one, other)
            between = float(np.linalg.norm(self._middle(x, one) - self._middle(x, other)))
            self._note("salt_bridge_water", False, [one], [other], [d], [between], a=[near_a], b=[near_b], water=[water[k]])
        # Two waters, with a hydrogen bond between them: either gives it.
        beside_a, beside_b = np.unique(water_a), np.unique(water_b)
        xw = x[self.oxygens]
        i, j, _ = pairs(xw[beside_a], xw[beside_b], LIMIT["HBOND_DA_MAX"])
        w1, w2 = beside_a[i], beside_b[j]
        wide = np.zeros(len(w1))
        for k in (0, 1):
            wide = np.maximum(wide, angle(xw[w1], x[self.water_h[w1, k]], xw[w2]))
            wide = np.maximum(wide, angle(xw[w2], x[self.water_h[w2, k]], xw[w1]))
        ok = (w1 != w2) & (wide >= LIMIT["HBOND_DHA_MIN"])
        w1, w2 = w1[ok], w2[ok]
        # A's atom with its water, that one with the other, and the other with B's atom.
        i, pair = joined(water_a, w1)
        k, j = joined(w2[pair], water_b)
        i, pair = i[k], pair[k]
        ok = ~q.near(atom_a[i], atom_b[j], LIMIT["TOPO_MIN_BONDS"])
        i, j, pair = i[ok], j[ok], pair[ok]
        self._note("water_bridge2", False, alike[atom_a[i]], alike[atom_b[j]], d_a[i], d_b[j], angle_a[i], angle_b[j],
                   atom_a[i], atom_b[j], self.oxygens[w1[pair]], self.oxygens[w2[pair]])

    # ---- what is possible ----

    def _can_reach(self, x, donor: int, acceptor: int) -> bool:
        """Whether some turn of the donor's hydrogens gives a hydrogen bond with that acceptor, by the criteria of the others."""
        q = self.chemistry
        if donor in self.either:
            h = x[q.hydrogens[donor]]
        else:
            heavy = [v for v in q.bonded[donor] if q.z[v] > 1]
            if len(heavy) == 1:
                h = x[donor] + 0.97 * cone(x, donor, heavy[0], TURNS)
            else:  # a chain's start in a ring (a Pro), an ammonium, a water: towards it
                h = x[[donor]] + 0.97 * (x[[acceptor]] - x[[donor]]) / np.linalg.norm(x[acceptor] - x[donor])
        ok = angle(np.broadcast_to(x[donor], h.shape), h, np.broadcast_to(x[acceptor], h.shape)) >= LIMIT["HBOND_DHA_MIN"]
        if q.oxo_of[acceptor] < 0:
            for v in q.heavy4[acceptor]:
                if v >= 0:
                    ok &= angle(h, np.broadcast_to(x[acceptor], h.shape), np.broadcast_to(x[v], h.shape)) >= LIMIT["HBOND_HAX_MIN"]
        return bool(ok.any())

    def _possible_bonds(self, x) -> None:
        """The hydrogen bonds of a donor whose hydrogens turn, where some turn gives it, and those with a N of a His: to each acceptor on its
        own, and to the nearest O of an oxo group."""
        q = self.chemistry
        donors = np.zeros(len(q.z), dtype=bool)
        donors[q.donors] = True
        either = np.zeros(len(q.z), dtype=bool)
        either[list(self.either)] = True
        there = {frozenset(key[4:6]) for key in self.seen if key[0] == "hbond"}
        for giving, taking in ((donors & self.turns, q.acceptor), (donors, either)):
            (da, db), (aa, ab) = self._sides(giving), self._sides(taking)
            for donor, acceptor, turned in ((da, ab, False), (db, aa, True)):
                i, j, d = pairs(x[donor], x[acceptor], LIMIT["HBOND_DA_MAX"])
                near = q.near(donor[i], acceptor[j], LIMIT["TOPO_MIN_BONDS"])
                taken: set[tuple[int, int]] = set()
                for k in np.argsort(d, kind="stable").tolist():
                    don, acc = int(donor[i[k]]), int(acceptor[j[k]])
                    group = (don, int(q.oxo_of[acc]))
                    if near[k] or frozenset((don, acc)) in there or (group[1] >= 0 and group in taken) or not self._can_reach(x, don, acc):
                        continue
                    taken.add(group)
                    there.add(frozenset((don, acc)))
                    a, b = (acc, don) if turned else (don, acc)
                    self._perhaps("hbond", turned, a, b, float(d[k]))

    def _possible_bridges(self, x) -> None:
        """The bridges by one water that are not sure: its hydrogens are not seen, or those of a side turn. On each side, a donor
        that points to it, or that can, or an acceptor."""
        q, oxygens = self.chemistry, np.concatenate([self.loose, self.oxygens])
        if not len(oxygens) or not self.turns.any():
            return
        there = {(frozenset(key[4:6]), key[6]) for key in self.seen if key[0] == "water_bridge"}
        sides = []
        for atoms in self._sides(q.polar):
            i, w, d = pairs(x[atoms], x[oxygens], LIMIT["HBOND_DA_MAX"])
            found: dict[tuple[int, int], tuple[int, int, float]] = {}
            for k in np.argsort(d, kind="stable").tolist():
                atom, oxygen = int(atoms[i[k]]), int(oxygens[w[k]])
                group = (oxygen, int(q.oxo_of[atom]) if q.oxo_of[atom] >= 0 else -2 - atom)
                if group not in found and self._holds_water(x, atom, oxygen):
                    found[group] = (atom, oxygen, float(d[k]))
            sides.append(list(found.values()))
        by_water: dict[int, list[tuple[int, float]]] = {}
        for atom, oxygen, d in sides[1]:
            by_water.setdefault(oxygen, []).append((atom, d))
        for a, oxygen, d in sides[0]:
            for b, d2 in by_water.get(oxygen, ()):
                if (self.turns[[a, b, oxygen]].any() and (frozenset((a, b)), oxygen) not in there
                        and not q.near([a], [b], LIMIT["TOPO_MIN_BONDS"])[0]):
                    self._perhaps("water_bridge", False, a, b, d, d2, oxygen)

    def _holds_water(self, x, atom: int, oxygen: int) -> bool:
        """Whether there may be a hydrogen bond between the atom and that water, whichever gives it."""
        q, seen = self.chemistry, not self.turns[oxygen]
        metals = np.nonzero(q.metal)[0]
        near = metals[np.linalg.norm(x[metals] - x[oxygen], axis=1) <= HELD]
        if not seen and len(near) and atom not in near:  # its lone pair is the metal's: its hydrogens point away from it, and nothing gives it one
            if not q.acceptor[atom] and atom not in self.either:
                return False
            h = x[oxygen] + 0.97 * cone(x, oxygen, int(near[0]), TURNS)
            return bool((angle(np.broadcast_to(x[oxygen], h.shape), h, np.broadcast_to(x[atom], h.shape)) >= LIMIT["HBOND_DHA_MIN"]).any())
        if q.hydrogens[atom]:
            if self.turns[atom]:
                reaches = self._can_reach(x, atom, oxygen)
                if reaches or not seen:
                    return reaches
            elif self._best_hydrogen(x, np.array([atom]), np.array([oxygen]))[1][0] >= LIMIT["HBOND_DHA_MIN"]:
                return True
        if not q.acceptor[atom] and atom not in self.either:
            return False
        given = x[q.hydrogens[oxygen]] if seen else x[[oxygen]]  # the water gives: by its hydrogens, or by where it is
        ok = np.ones(len(given), dtype=bool)
        if seen:
            ok = angle(np.broadcast_to(x[oxygen], given.shape), given, np.broadcast_to(x[atom], given.shape)) >= LIMIT["HBOND_DHA_MIN"]
        if q.oxo_of[atom] < 0:
            for v in q.heavy4[atom]:
                if v >= 0:
                    ok &= angle(given, np.broadcast_to(x[atom], given.shape), np.broadcast_to(x[v], given.shape)) >= LIMIT["HBOND_HAX_MIN"]
        return bool(ok.any())

    def _perhaps(self, kind: str, turned: bool, a: int, b: int, d: float, d2: float = np.nan, water: int = -1) -> None:
        """An interaction that is only possible, noted: the distances alone, nothing being known of its hydrogen."""
        alike = self.chemistry.alike_hbond
        key = (kind, turned, int(alike[a]), int(alike[b]), a, b, water, -1)
        self.maybe.add(key)
        self.seen[key] = (d, d2, np.nan, np.nan)

    def _described(self, kind: str, turned: bool, side_a: int, side_b: int, a: int, b: int, water: int, water2: int,
                   d: float, d2: float, angle: float, angle2: float) -> Interaction:
        """An interaction noted, in words: what its sides are."""
        q = self.chemistry

        def group(k: int):
            of = q.charged[k]
            return of.residue, [q.topology.names[i] for i in of.atoms], of.atoms

        def ring(k: int):
            return int(self.ring_residue[k]), [q.topology.names[i] for i in q.rings[k]], q.rings[k]

        def atom(i: int):
            return int(q.residue[i]), q.names(i, kind in HBONDED), None

        def residue(r: int):
            return r, [], None

        sense, salt = SENSES.get(kind, ("", ""))[turned], False
        if kind in ("salt_bridge", "salt_bridge_water"):
            of_a = of_b = group
            sense = "cation-anion" if q.charged[side_a].sign > 0 else "anion-cation"
        elif kind in ("pi_stacking", "pi_t"):
            of_a = of_b = ring
        elif kind == "cation_pi":
            of_a, of_b = (group, ring) if turned else (ring, group)
        elif kind == "hydrophobic":
            of_a = of_b = residue
        else:
            of_a = of_b = atom
            # A bridge of two waters is part of none: there is no salt bridge by two waters to take it in.
            salt = kind in ("hbond", "water_bridge") and bool(self._opposite(np.array([side_a]), np.array([side_b]))[0][0])
        (residue_a, names_a, centre_a), (residue_b, names_b, centre_b) = of_a(side_a), of_b(side_b)
        return Interaction(kind, sense, residue_a, residue_b, names_a, names_b, centre_a, centre_b, d, d2, angle, angle2,
                           a, b, water, water2, salt)
