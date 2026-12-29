"""The hydrogens a crystal structure leaves out, for the interactions alone: nothing of them is drawn or written.

How many each atom has: what the file says of its residue (an mmCIF of the PDB brings the record of each), else the table of the amino acids and
nucleotides here, else, for any other residue, its geometry and valences (valence.py); then as at pH 7. Where they are: those that cannot turn, by
their neighbours, at 2 degrees (median) from where neutrons see them. Those that turn (O-H, NH3+, a water) are put anywhere and named in `turns`:
nobody knows where they point, so what depends on them is possible, never found (measure.py).
"""
from __future__ import annotations

from typing import NamedTuple

import numpy as np

from .chemistry import Topology, _closed
from .criteria import METALS, WATERS
from .geometry import pairs
from .valence import VALENCE, hydrogen_counts

LENGTH = {7: 1.01, 8: 0.97, 16: 1.34}  # Å, to a hydrogen; the rest 1.09
MULTIPLE = 1.35  # Å: two atoms alone and nearer have a multiple bond, and no hydrogen
TOO_NEAR = 1.7  # Å: no two hydrogens of different atoms are nearer
_BACKBONE = "N1 CA1"
# The hydrogens of each atom at pH 7, by residue; those not named have none. A His has one N-H, no file says on which N: both are named.
_TABLE = {
    "GLY": "N1 CA2", "ALA": f"{_BACKBONE} CB3", "SER": f"{_BACKBONE} CB2 OG1", "CYS": f"{_BACKBONE} CB2 SG1", "THR": f"{_BACKBONE} CB1 OG11 CG23",
    "VAL": f"{_BACKBONE} CB1 CG13 CG23", "LEU": f"{_BACKBONE} CB2 CG1 CD13 CD23", "ILE": f"{_BACKBONE} CB1 CG12 CG23 CD13", "MET": f"{_BACKBONE} CB2 CG2 CE3",
    "MSE": f"{_BACKBONE} CB2 CG2 CE3", "PRO": "CA1 CB2 CG2 CD2", "PHE": f"{_BACKBONE} CB2 CD11 CD21 CE11 CE21 CZ1", "TYR": f"{_BACKBONE} CB2 CD11 CD21 CE11 CE21 OH1",
    "TRP": f"{_BACKBONE} CB2 CD11 NE11 CE31 CZ21 CZ31 CH21", "HIS": f"{_BACKBONE} CB2 ND11 CD21 CE11 NE21", "LYS": f"{_BACKBONE} CB2 CG2 CD2 CE2 NZ3",
    "ARG": f"{_BACKBONE} CB2 CG2 CD2 NE1 NH12 NH22", "ASP": f"{_BACKBONE} CB2", "ASN": f"{_BACKBONE} CB2 ND22", "GLU": f"{_BACKBONE} CB2 CG2", "GLN": f"{_BACKBONE} CB2 CG2 NE22",
    "DA": "C5'2 C4'1 C3'1 C2'2 C1'1 C81 N62 C21", "DG": "C5'2 C4'1 C3'1 C2'2 C1'1 C81 N11 N22", "DC": "C5'2 C4'1 C3'1 C2'2 C1'1 N42 C51 C61", "DT": "C5'2 C4'1 C3'1 C2'2 C1'1 N31 C73 C61",
    "A": "C5'2 C4'1 C3'1 C2'1 O2'1 C1'1 C81 N62 C21", "G": "C5'2 C4'1 C3'1 C2'1 O2'1 C1'1 C81 N11 N22", "C": "C5'2 C4'1 C3'1 C2'1 O2'1 C1'1 N42 C51 C61", "U": "C5'2 C4'1 C3'1 C2'1 O2'1 C1'1 N31 C51 C61",
}
COUNTS = {name: {word[:-1]: int(word[-1]) for word in row.split()} for name, row in _TABLE.items()}
SATURATED = {("THR", "CB"), ("VAL", "CB"), ("ILE", "CB"), ("LEU", "CG")}  # with one hydrogen, as a CA and the C of a sugar
AMINO = frozenset(name for name in COUNTS if name not in ("DA", "DG", "DC", "DT", "A", "G", "C", "U"))


class Completed(NamedTuple):
    """A system with its hydrogens: where each atom was (-1: a hydrogen put here); which donors' hydrogens turn, or may not be there; which
    N of a His or of a ligand's ring, one of which has a hydrogen that all of them are given here; the hydrogens given so to those that by the
    valences have none, not to be counted in the charges; and the names of the residues told by their geometry."""
    topology: Topology
    positions: np.ndarray
    origin: list[int]
    turns: np.ndarray
    either: frozenset[int]
    spare: frozenset[int]
    guessed: list[str]


def complete(topology: Topology, x, records=()) -> Completed:
    """The system with what its residues without any hydrogen lack. records: per residue, {atom name: how many} as its file tells, or None."""
    z, near, of, first, names = topology.z, topology.neighbours, topology.residue_of, topology.first, topology.names
    n = len(z)
    heavy = [[v for v in near[i] if z[v] not in METALS] for i in range(n)]
    held = [any(z[v] in METALS for v in near[i]) for i in range(n)]
    metals = [i for i in range(n) if z[i] in METALS]
    away = {}  # the metal that an alcohol holds: its hydrogen points away from it, and does not turn
    for m in metals:  # the bonds of a metal to other residues are not in the list
        for i in np.nonzero(np.linalg.norm(x - x[m], axis=1) <= 2.8)[0].tolist():
            held[i] = held[i] or (i != m and z[i] in (7, 16))
            if z[i] == 8 and len(heavy[i]) == 1:
                away[i] = m
    count, own, perhaps, either, spare, guessed = [0] * n, [False] * n, set(), set(), set(), []
    for r, name in enumerate(topology.residues):
        atoms = range(first[r], first[r + 1])
        if any(z[i] == 1 for i in atoms) or all(z[i] in METALS for i in atoms):
            continue
        if name in WATERS:
            count[atoms[0]], own[atoms[0]] = 2, True
            continue
        told = COUNTS.get(name) or (records[r] if records else None)
        if told is not None and name not in COUNTS:
            there, links = {names[i] for i in atoms}, sum(of[v] != r for i in atoms for v in heavy[i])
            if not there <= set(told) or len(set(told) - there) > links:
                told = None  # the record of another residue of that name, or one with atoms that were not seen
        if told is not None:
            for i in atoms:
                own[i] = True
                count[i] = told.get(names[i], 0)
                if name in COUNTS and names[i] in ("O3'", "O5'") and len(heavy[i]) == 1:  # a strand's end
                    count[i] = 1
                if name in COUNTS and z[i] == 6 and (count[i] > 1 or (name, names[i]) in SATURATED or names[i] == "CA" or names[i][-1] == "'"):
                    count[i] = 4  # as many as it has room for: of a residue seen in part, one for each neighbour that is not there
                if name not in COUNTS and z[i] != 6:  # a bond to another residue takes the place of one
                    count[i] -= sum(of[v] != r for v in heavy[i])
                most = 4 if z[i] == 6 or (name == "LYS" and names[i] == "NZ") else 3 if z[i] == 7 else 2 if z[i] in (8, 16) else 4
                count[i] = max(0, min(count[i], most - len(heavy[i])))  # a disulfide, a sugar on an Asn
        elif all(z[i] in VALENCE or z[i] in METALS for i in atoms):
            kept = [i for i in atoms if z[i] not in METALS]
            if len(kept) == 2 and np.linalg.norm(x[kept[0]] - x[kept[1]]) < MULTIPLE:
                continue  # O2, CO, NO, a cyanide
            place = {i: k for k, i in enumerate(kept)}
            around = sorted({v for i in kept for v in heavy[i] if v not in place})
            place |= {v: len(kept) + k for k, v in enumerate(around)}
            bonds = sorted({(min(place[i], place[v]), max(place[i], place[v])) for i in kept for v in heavy[i]})
            for i, k in zip(kept, hydrogen_counts([z[i] for i in (*kept, *around)], bonds, x[[*kept, *around]])):
                own[i], count[i] = True, k
            for i in {i for ring in _closed(near, z, kept) for i in ring if z[i] == 7 and len(heavy[i]) == 2 and count[i] <= 1 and _flat(i, heavy, z, x)}:
                if not count[i]:
                    spare.add(i)
                count[i] = 1  # on which N of a ring its hydrogen is, no geometry tells
                either.add(i)
            if any(count[i] and z[i] != 6 for i in atoms):
                guessed.append(name)
    _as_at_ph_7(topology, heavy, held, own, count, perhaps, either, spare)
    beside = [[*around, away[i]] if i in away else around for i, around in enumerate(heavy)]
    whole = _put(topology, x, beside, own, count, perhaps | either, either, spare, guessed)
    without = _crossed(whole)
    for i in without:
        others = [j for j in either - without if of[j] == of[i]]
        if i not in spare:  # by the valences it has one: it is another's
            if not (free := [j for j in others if j in spare]):
                continue
            spare.discard(min(free, key=lambda j: float(np.linalg.norm(x[j] - x[i]))))
        count[i] = 0
        either.discard(i)
        spare.discard(i)
        if topology.residues[of[i]] == "HIS":  # its other N is then the one that has it
            either.difference_update(others)
            spare.difference_update(others)
    return _put(topology, x, beside, own, count, perhaps | either, either, spare, guessed) if without else whole


def polar(whole: Completed) -> bool:
    """Whether a hydrogen was put on an N, an O or a S: one of a carbon changes little."""
    z, near = whole.topology.z, whole.topology.neighbours
    return any(origin < 0 and z[near[h][0]] != 6 for h, origin in enumerate(whole.origin))


def _crossed(whole: Completed) -> set[int]:
    """The N of `either`, as numbered before, whose hydrogen would be where another that cannot turn is: they have none."""
    z, near = whole.topology.z, whole.topology.neighbours
    mine = [h for i in whole.either for h in near[i] if z[h] == 1]
    fixed = [h for h in range(len(z)) if z[h] == 1 and near[h] and z[near[h][0]] in (7, 8, 16) and not whole.turns[near[h][0]]]
    a, b, _ = pairs(whole.positions[mine], whole.positions[fixed], TOO_NEAR) if mine and fixed else ((), (), ())
    return {whole.origin[near[mine[i]][0]] for i in a}


def _as_at_ph_7(topology, heavy, held, own, count, perhaps, either, spare) -> None:
    """Acids without their hydrogen and amines, amidines and guanidines with one more; what a metal holds without it."""
    z, of, names = topology.z, topology.residue_of, topology.names
    saturated = lambda c: z[c] == 6 and len(heavy[c]) + count[c] == 4
    for i in range(len(z)):
        if not own[i]:
            continue
        name = topology.residues[of[i]]
        if z[i] in (6, 15, 16):
            ends = [v for v in heavy[i] if z[v] == 8 and len(heavy[v]) == 1]
            if (z[i] == 6 and len(ends) == 2 and len(heavy[i]) + count[i] == 3) or z[i] == 15 or (z[i] == 16 and len(ends) >= 3):
                for v in ends:
                    count[v] = 0
        if z[i] == 7 and name != "HIS":
            around = heavy[i]
            if around and len(around) + count[i] == 3 and all(saturated(v) for v in around):
                count[i] += 1
            if (count[i] == 1 and len(around) == 1 and z[around[0]] == 6 and not any(z[v] in (8, 16) for v in heavy[around[0]])
                    and any(z[v] == 7 and v != i and len(heavy[v]) + count[v] == 3 for v in heavy[around[0]])):
                count[i] = 2
            if held[i] and len(around) + count[i] >= 3:
                count[i] = max(0, 2 - len(around)) if len(around) + count[i] == 3 else 0
        if z[i] == 16 and held[i]:
            count[i] = 0
        if name in AMINO and names[i] == "N" and all(of[v] == of[i] for v in heavy[i]):  # a chain's start, or a gap: nobody knows
            count[i] = 2
            perhaps.add(i)
    for r, name in enumerate(topology.residues):
        if name == "HIS" and own[topology.first[r]]:
            at = {names[i]: i for i in range(topology.first[r], topology.first[r + 1])}
            if "ND1" in at and "NE2" in at:
                d, e = at["ND1"], at["NE2"]
                count[d], count[e] = int(not held[d]), int(not held[e])  # with a metal on one N, the hydrogen is the other's
                if count[d] and count[e]:
                    either.update((d, e))
                    spare.add(d)  # its charge is that of one


def _put(topology, x, heavy, own, count, perhaps, either, spare, guessed) -> Completed:
    """The hydrogens after the atoms of their residue."""
    z, names, first = topology.z, topology.names, topology.first
    numbers, at, of, called, origin, starts, turns, moved, added = [], [], [], [], [], [], [], {}, []
    for r in range(len(topology.residues)):
        starts.append(len(numbers))
        for i in range(first[r], first[r + 1]):
            moved[i] = len(numbers)
            numbers.append(z[i]), at.append(x[i]), of.append(r), called.append(names[i]), origin.append(i), turns.append(False)
        for i in range(first[r], first[r + 1]):
            if own[i] and count[i]:
                points, turn = _places(i, count[i], heavy, count, z, x)
                turns[moved[i]] = turn or i in perhaps
                for p in points:
                    added.append((moved[i], len(numbers)))
                    numbers.append(1), at.append(p), of.append(r), called.append(""), origin.append(-1), turns.append(False)
    starts.append(len(numbers))
    near: list[list[int]] = [[] for _ in numbers]
    for i, around in enumerate(topology.neighbours):
        near[moved[i]] = [moved[v] for v in around]
    for a, h in added:
        near[a].append(h)
        near[h].append(a)
    return Completed(Topology(numbers, near, of, called, topology.residues, starts), np.array(at), origin, np.array(turns, bool), frozenset(moved[i] for i in either),
                     frozenset(h for a, h in added if origin[a] in spare), guessed)


def _flat(i: int, heavy, z, x) -> bool:
    """Whether the N is of an unsaturated ring: its neighbours in it are flat, or have two themselves."""
    return all(z[v] != 6 or len(heavy[v]) < 3 or _out(x, v, heavy[v]) < 0.2 for v in heavy[i]) and any(len(heavy[v]) == 3 or np.linalg.norm(x[v] - x[i]) < 1.42 for v in heavy[i])


def _out(x, i: int, around) -> float:
    a, b, c = (x[v] - x[i] for v in around[:3])
    normal = np.cross(b - a, c - a)
    return abs(float(a @ normal)) / max(float(np.linalg.norm(normal)), 1e-9)


def _unit(v):
    return v / max(float(np.linalg.norm(v)), 1e-9)


def cone(x, d: int, b: int, turns) -> np.ndarray:
    """Where a hydrogen of d, bonded to b, is at each of those turns (radians): the angle b-d-H is 109.5 degrees."""
    e = _unit(x[b] - x[d])
    u = _unit(np.cross(e, (1.0, 0.0, 0.0) if abs(e[0]) < 0.9 else (0.0, 1.0, 0.0)))
    return -0.334 * e + 0.943 * (np.cos(turns)[:, None] * u + np.sin(turns)[:, None] * np.cross(e, u))


def _places(i: int, k: int, heavy, count, z, x) -> tuple[list, bool]:
    """Where the k hydrogens of i go, and whether they turn."""
    around, reach = heavy[i], LENGTH.get(z[i], 1.09)
    if len(around) >= 3:
        return [x[i] - reach * _unit(sum(_unit(x[v] - x[i]) for v in around[:3]))] * min(k, 1), False
    if len(around) == 2:
        a, b = (_unit(x[v] - x[i]) for v in around)
        s = -_unit(a + b)
        if k == 1:
            return [x[i] + reach * s], False
        t = _unit(np.cross(a, b))
        return [x[i] + reach * (0.577 * s + 0.816 * e * t) for e in (1, -1)][:k], False
    if len(around) == 1:
        c = around[0]
        others = [v for v in heavy[c] if v != i]
        if z[i] == 7 and k == 2 and len(heavy[c]) + count[c] == 3 and len(others) == 2:  # flat: an amide's, an aniline's
            e = _unit(x[c] - x[i])
            s = np.cross(_unit(np.cross(x[others[0]] - x[c], x[others[1]] - x[c])), e)
            return [x[i] + reach * _unit(-0.5 * e + 0.866 * t * s) for t in (1, -1)], False
        return list(x[i] + reach * cone(x, i, c, 2 * np.pi * np.arange(k) / max(k, 3))), z[i] != 6
    ways = ((1, 0, 0), (-0.33, 0.94, 0), (-0.33, -0.47, 0.82), (-0.33, -0.47, -0.82))
    return [x[i] + reach * np.array(w) for w in ways[:k]], z[i] != 6
