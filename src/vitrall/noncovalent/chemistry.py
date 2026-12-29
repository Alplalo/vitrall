"""What each atom, ring and charged group of a system is, from its bonds and the hydrogens that are there: nothing is
guessed of what is missing."""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

from .criteria import LIMIT, METALS, WATERS
from .geometry import off_plane
from .symmetry import equivalent, join, root
from .valence import VALENCE, formal_charges


class Topology(NamedTuple):
    """A system without its positions: per atom, its atomic number, its neighbours by the bonds, its residue and its name;
    per residue, its name and its first atom (then the atom count)."""
    z: list[int]
    neighbours: list[list[int]]
    residue_of: list[int]
    names: list[str]
    residues: list[str]
    first: list[int]


class Charged(NamedTuple):
    """A charged group: +1 or -1, the atoms that carry the charge, those whose centre is the charge's for cation-π, and its
    residue."""
    sign: int
    atoms: list[int]
    centre: list[int]
    residue: int


def accepts(z, neighbours, i: int) -> bool:
    """Whether atom i accepts a hydrogen bond. An O; an N with two neighbours or fewer (pyridine, imine, nitrile, the N
    without H of a His) or a neutral amine (3 neighbours with its H, none of them sp2 or sp, S, P, B or a metal: a neutral
    Lys too). Not an ammonium (4 neighbours, a quaternary one without H as well), an amide, an aniline or a sulfonamide, as
    in PLIP."""
    if z[i] != 7:
        return z[i] == 8
    if len(neighbours[i]) <= 2:
        return True
    return len(neighbours[i]) == 3 and not any(
        z[v] in METALS or z[v] in (5, 15, 16) or (z[v] == 6 and len(neighbours[v]) <= 3) for v in neighbours[i])


def _closed(neighbours, z, atoms) -> list[list[int]]:
    """The rings of 5 or 6 heavy atoms among these, each in its order."""
    may = [i for i in atoms if z[i] > 1 and sum(z[v] > 1 for v in neighbours[i]) >= 2]
    among, seen, found = set(may), set(), []
    for start in may:
        stack = [(start, [start])]
        while stack:
            at, path = stack.pop()
            for v in neighbours[at]:
                if v not in among:
                    continue
                if v == start and len(path) in (5, 6):
                    if (key := frozenset(path)) not in seen:
                        seen.add(key)
                        found.append(path)
                elif v not in path and len(path) < 6 and v > start:
                    stack.append((v, [*path, v]))
    return found


class Chemistry:
    """What the interactions need of each atom. The positions tell the flat rings, the carbons whose hydrogens are not there,
    and the handedness of the centres when the atoms alike are looked for. spare: the hydrogens not to be counted in the
    charges (hydrogens.py)."""

    def __init__(self, topology: Topology, positions, spare=frozenset()):
        z, neighbours = topology.z, topology.neighbours
        n, count = len(z), len(topology.residues)
        positions = np.asarray(positions, dtype=float)
        self.topology = topology
        self.z = np.array(z)
        self.residue = np.array(topology.residue_of)
        # The neighbours without the metals: the N of a His bonded to a Zn has 3 still.
        self.bonded = bonded = [[v for v in around if z[v] not in METALS] for around in neighbours]
        # Those of its own residue alone: no charge goes to another one, the bond between the two staying single.
        self.inside = [[v for v in around if self.residue[v] == self.residue[i]] for i, around in enumerate(bonded)]
        self.hydrogens = hydrogens = [[v for v in around if z[v] == 1] for around in bonded]
        # Water, per residue: by its name, or by its atoms, an O with two H and nothing else (an extra point is no atom).
        self.water = np.zeros(count, dtype=bool)
        for r in range(count):
            atoms = sorted(z[i] for i in range(topology.first[r], topology.first[r + 1]) if z[i] > 0)
            self.water[r] = topology.residues[r] in WATERS or atoms == [1, 1, 8]
        # Donors: each N or O with an H. The H that is there tells HID from HIE, and GLH from GLU.
        self.donors = np.array([i for i in range(n) if z[i] in (7, 8) and hydrogens[i]], dtype=int)
        self.acceptor = np.array([accepts(z, neighbours, i) for i in range(n)], dtype=bool)
        self.polar = np.isin(self.z, (7, 8))
        # An apolar C is bonded only to C or H (PLIP's rule): that of a C-Cl, a C-O or a C-N is not.
        self.hydrophobic = np.array([z[i] == 6 and all(z[v] in (1, 6) for v in bonded[i]) for i in range(n)], dtype=bool)
        self.metal = np.isin(self.z, sorted(METALS))
        self.coordinates = np.array([z[i] in (8, 16) or (z[i] == 7 and len(bonded[i]) < 4) for i in range(n)], dtype=bool)
        # The C and the X of each C-X. F is none: it has no σ hole to speak of.
        self.halogens = np.array([(bonded[i][0], i) for i in range(n) if z[i] in (17, 35, 53) and len(bonded[i]) == 1
                                  and z[bonded[i][0]] == 6], dtype=int).reshape(-1, 2)
        # The heavy neighbours and the H of each N or O, 4 at most, -1 where there is none.
        self.heavy4, self.hydrogens4 = np.full((n, 4), -1, dtype=int), np.full((n, 4), -1, dtype=int)
        for i in range(n):
            if z[i] in (7, 8):
                heavy = [v for v in bonded[i] if z[v] > 1][:4]
                self.heavy4[i, :len(heavy)] = heavy
                self.hydrogens4[i, :len(hydrogens[i][:4])] = hydrogens[i][:4]
        self._near: dict[int, np.ndarray] = {}
        self._valences(positions, spare)
        self._aromatic_rings(positions)
        self._charged_groups()
        self._who_is_alike(positions)

    def _valences(self, positions, spare) -> None:
        """charge, per atom; extra, what each bond (i < j) has over a single one; known, whether that could be told of the
        atom: its residue has hydrogens, and no neighbour is missing; and spread, for each charged atom, those its charge
        reaches."""
        z, first, bonded = self.topology.z, self.topology.first, self.bonded
        self.charge, self.extra, self.known = [0] * len(z), {}, np.zeros(len(z), dtype=bool)
        for r in range(len(self.water)):
            atoms = [i for i in range(first[r], first[r + 1]) if z[i] in VALENCE and i not in spare]
            if self.water[r] or not any(z[i] == 1 for i in atoms):
                continue
            place = {i: k for k, i in enumerate(atoms)}
            numbers, x = [z[i] for i in atoms], [positions[i] for i in atoms]
            bonds = [(place[i], place[v]) for i in atoms for v in bonded[i] if i < v and v in place]
            for i in atoms:
                for v in bonded[i]:
                    if v not in place and v not in spare:  # of another residue, or of no known valence: a single bond that stays one
                        bonds.append((place[i], len(numbers)))
                        numbers.append(1)
                        x.append(positions[v])
            carbons = [i for i in atoms if z[i] == 6]
            bare = bool(carbons) and not any(self.hydrogens[i] for i in carbons)  # the polar hydrogens alone
            charge, extra, unknown = formal_charges(numbers, bonds, np.array(x) if bare else None, ends=len(atoms))
            for i, k in place.items():
                self.charge[i], self.known[i] = charge[k], k not in unknown
            self.extra.update({(atoms[a], atoms[b]): m for (a, b), m in extra.items()})
        self.spread = {i: self._reached(i) for i in range(len(z)) if self.charge[i]}

    def _over(self, a: int, b: int) -> int:
        """What the bond of a and b has over a single one."""
        return self.extra.get((min(a, b), max(a, b)), 0)

    def _reached(self, i: int) -> list[int]:
        """The atoms of its residue the charge of i goes to by making double bonds single and single ones double, itself among
        them: from an N+ to other N of three neighbours, from an anion to the terminal O, S or Se and the N of two neighbours
        or fewer."""
        z, bonded, inside, plus = self.topology.z, self.bonded, self.inside, self.charge[i] > 0
        found, stack, seen = [i], [i], {i}
        if plus and z[i] != 7:
            return found
        while stack:
            a = stack.pop()
            for c in inside[a]:
                if (self._over(a, c) > 0) != plus:
                    continue
                for j in inside[c]:
                    if j in seen or (self._over(c, j) == 0) != plus:
                        continue
                    if plus:
                        takes = z[j] == 7 and len(bonded[j]) == 3
                    else:
                        takes = (z[j] in (8, 16, 34) and len(bonded[j]) == 1) or (z[j] == 7 and len(bonded[j]) <= 2)
                    if z[j] == 6 or (takes and self.charge[j] == 0):
                        seen.add(j)
                        stack.append(j)
                        if z[j] != 6:
                            found.append(j)
        return found

    def _aromatic_rings(self, positions) -> None:
        """rings, the aromatic ones: 5 or 6 atoms, sp2 by how many neighbours they have, a C among them, flat, and with 4n+2
        π electrons in some way of sharing them; rich[k], without a C=O out of the ring: those that count for cation-π."""
        z, first, bonded = self.topology.z, self.topology.first, self.bonded
        anions = {j for i, reached in self.spread.items() if self.charge[i] < 0 for j in reached}
        metalled = [any(z[v] in METALS for v in around) for around in self.topology.neighbours]
        self.rings, self.rich = [], []
        for r in range(len(self.water)):
            if self.water[r] or first[r + 1] - first[r] < 5:
                continue
            for ring in _closed(self.topology.neighbours, z, range(first[r], first[r + 1])):
                if not all((z[i] in (6, 7) and 2 <= len(bonded[i]) <= 3) or (z[i] in (8, 16, 34) and len(bonded[i]) == 2)
                           for i in ring):
                    continue
                if not any(z[i] == 6 for i in ring) or off_plane(positions[ring]) > LIMIT["RING_PLANAR_MAX"]:
                    continue
                ends = {i: [v for v in bonded[i] if v not in ring and z[v] in (8, 16, 34) and len(bonded[v]) == 1]
                        for i in ring if z[i] == 6}
                out = [v for terminal in ends.values() for v in terminal]
                # A phenolate gives its ring an electron, or none. Where no hydrogen tells it from a C=O, the only O of a ring
                # of C may be one (a Tyr without its H).
                phenolate = {v for v in out if v in anions or (len(out) == 1 and z[v] == 8 and not self.known[v]
                                                               and all(z[i] == 6 for i in ring))}
                sums = {0}
                for i in ring:
                    if z[i] == 6:
                        gives = (1,) if not ends[i] else (0, 1) if ends[i][0] in phenolate else (0,)
                    elif z[i] == 7:  # with a pair of its own: a pyrrole's, that of an anion, that of a haem's held by its iron
                        gives = (1, 2) if len(bonded[i]) == 3 or i in anions or metalled[i] else (1,)
                    else:
                        gives = (2,)
                    sums = {s + g for s in sums for g in gives}
                if any(s % 4 == 2 for s in sums):
                    self.rings.append(ring)
                    self.rich.append(not set(out) - phenolate)

    def _charged_groups(self) -> None:
        """charged, and which of them each atom is of (group_of, -1: none): the atoms a charge reaches, those that share the
        neighbour it goes through in one group. Where the valences could not be told, the groups that need no hydrogen to be
        known."""
        z, bonded, charge = self.topology.z, self.bonded, self.charge
        rings_of: dict[int, set[int]] = {}
        for k, ring in enumerate(self.rings):
            for i in ring:
                rings_of.setdefault(i, set()).add(k)
        found: list[Charged] = []

        def add(sign: int, atoms: list[int], centre: list[int]) -> None:
            found.append(Charged(sign, atoms, centre, self.topology.residue_of[atoms[0]]))

        for sign in (1, -1):
            carry = {j for i, reached in self.spread.items() if charge[i] * sign > 0 for j in reached}
            done: set[int] = set()
            for i in sorted(carry):
                if i in done:
                    continue
                done.add(i)
                group, stack = [i], [i]
                while stack:
                    a = stack.pop()
                    for c in self.inside[a]:
                        for j in self.inside[c]:
                            if j in carry and j not in done and (self._over(a, c) or self._over(c, j)):
                                done.add(j)
                                group.append(j)
                                stack.append(j)
                group.sort()
                beside = {c for j in group for c in bonded[j]} - set(group)
                if sign > 0 and any(charge[c] < 0 for c in beside):  # an N-oxide, a nitro: its neighbours have the charge
                    continue
                if (sign < 0 and any(charge[j] for j in group)
                        and sum(charge[j] for j in group) + sum(charge[c] for c in beside if charge[c] > 0) >= 0):
                    continue
                if sign < 0 and len(group) == 1 and any(z[v] in METALS for v in self.topology.neighbours[i]):  # a metal's
                    continue
                centre = group
                if sign > 0 and z[i] == 7:  # that of the ring they are of, or the atom between them
                    rings = set.intersection(*(rings_of.get(j, set()) for j in group))
                    between = set.intersection(*(set(bonded[j]) for j in group)) if len(group) > 1 else set()
                    centre = list(self.rings[min(rings)]) if rings else [min(between)] if between else group
                add(sign, group, centre)
        for c in range(len(z)):
            if self.known[c]:
                continue
            ends = sorted(v for v in self.inside[c] if z[v] == 8 and len(bonded[v]) == 1)  # in the file's order
            if ((z[c] == 6 and len(ends) == 2 and len(bonded[c]) == 3) or (z[c] == 15 and len(ends) >= 2)
                    or (z[c] == 16 and len(ends) >= 3)):
                add(-1, ends, ends)
            elif z[c] == 7 and len(bonded[c]) == 4 and not ends:  # quaternary, and no N-oxide
                add(1, [c], [c])
        self.charged = found
        self.group_of = np.full(len(z), -1, dtype=int)
        # The terminal O of an oxo group (carboxylate, phosphate, sulfate), alike or not: the H lies on the face of the O, so
        # as acceptors they have no angle at the acceptor, and one counts for each donor. Not those that share it with an S.
        self.oxo_of = np.full(len(z), -1, dtype=int)
        for k, group in enumerate(found):
            self.group_of[group.atoms] = k
            if (group.sign < 0 and len(group.atoms) >= 2 and all(z[i] == 8 and len(bonded[i]) == 1 for i in group.atoms)
                    and set.intersection(*(set(bonded[i]) for i in group.atoms))):
                self.oxo_of[group.atoms] = k

    def _who_is_alike(self, positions) -> None:
        """alike[i], who stands for the atoms like i (itself when there is none), and alike_hbond[i], the same for hydrogen
        bonds and bridging waters: there the terminal O of an oxo group are one even when they are not alike (the two of a
        phosphodiester, those of a carboxylate with one O bonded to a metal). It is the group that accepts: by atoms, a
        bond that is always there would be two, each there half of the time."""
        topology, z, neighbours = self.topology, self.topology.z, self.topology.neighbours
        self.alike = np.arange(len(z))
        done: dict[tuple, list[int]] = {}  # a residue with the same atoms and bonds as another has the same ones alike
        for r in range(len(self.water)):
            p, q = topology.first[r], topology.first[r + 1]
            if self.water[r] or q - p < 3:
                continue
            atoms = range(p, q)
            key = (topology.residues[r], tuple(z[p:q]),
                   tuple(tuple(v - p if p <= v < q else -1 for v in neighbours[i]) for i in atoms))
            if key not in done:
                same = equivalent(atoms, neighbours, z, positions)
                done[key] = [same[i] - p for i in atoms]
            self.alike[p:q] = np.array(done[key]) + p
        parent = self.alike.tolist()
        first: dict[int, int] = {}
        for i in np.nonzero(self.oxo_of >= 0)[0].tolist():
            join(parent, i, first.setdefault(int(self.oxo_of[i]), i))
        self.alike_hbond = np.array([root(parent, i) for i in range(len(z))])

    def names(self, i: int, hbond: bool = False) -> list[str]:
        """The names of the atoms like i, ['OE1', 'OE2']; `hbond`: as a donor or an acceptor (alike_hbond)."""
        alike = self.alike_hbond if hbond else self.alike
        return [self.topology.names[k] for k in np.nonzero(alike == alike[i])[0].tolist()]

    def near(self, a, b, least: int) -> np.ndarray:
        """Whether a[k] and b[k] are fewer than `least` bonds apart. With TOPO_MIN_BONDS, the pairs 1-2, 1-3 and 1-4 do not
        interact: the N-H of a residue with the O of its own carbonyl, or that of the one before, is no hydrogen bond."""
        a, b = np.asarray(a, dtype=np.int64), np.asarray(b, dtype=np.int64)
        n = len(self.z)
        if least not in self._near:
            neighbours, codes = self.topology.neighbours, []
            for i in np.nonzero(np.isin(self.z, (7, 8, 16, 17, 35, 53)) | self.metal)[0].tolist():
                seen, edge = {i}, [i]
                for _ in range(least - 1):
                    beyond = {v for u in edge for v in neighbours[u]} - seen
                    seen |= beyond
                    edge = list(beyond)
                codes += [i * n + v for v in seen]
            self._near[least] = np.unique(np.array(codes, dtype=np.int64))
        table = self._near[least]  # in order: each pair is looked up in it
        if not len(table):
            return np.zeros(len(a), dtype=bool)

        def there(code):
            return table[np.minimum(np.searchsorted(table, code), len(table) - 1)] == code

        return there(a * n + b) | there(b * n + a)
