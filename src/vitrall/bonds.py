"""Bonds found from distances and residue templates, for files that declare few of them (PDB, mmCIF).

Atoms i and j of one residue are bonded when 0.4 < d_ij < r_i + r_j + 0.4 Å, r being the covalent radius of
each atom's element, but never two metals (the irons of an Fe4S4). Ions bond to nothing, and water bonds to no other
residue.

Atoms of two different residues are held to a stricter rule: neither is a hydrogen, neither is a metal (alkali and
alkaline-earth metals, Al, the transition metals, the metals of the p block: coordination is not a bond), and
0.4 < d_ij < r_i + r_j + 0.1 Å. The backbone link of two consecutive residues (residue k's C to residue k+1's N,
residue k's O3' or O3* to residue k+1's P) keeps r_i + r_j + 0.4 Å; without atom names, every pair of heavy atoms of
two consecutive residues does.

Given the atom and residue names, the heavy atoms of standard residues are also bonded by name, as
residue_templates lists them, whatever the distance up to 4 Å: poorly modelled side chains stay whole.

The bonds of the metals to other residues are a list of their own (coordination): those the file declares, up to 4 Å;
those of a transition metal, whatever the file declares of it, to the carbons of other residues that end their molecule
(carbon monoxide's, cyanide's) closer than 1.15 times the sum of the covalent radii: files declare the bonds to N, O and
S and leave carbon out; and, of a transition metal it declares none of, those to the atoms of other residues that
coordinate metals (DONORS), as near.

No metal is joined by distance to the atom between two that it holds nearer, as a carboxylate's carbon (between_held),
in its residue, in another or in a calculation. What a file declares stays.

Of a structure read from any file, whether its bonds are the file's or found here, settle_points tells the points that are
no atom, and gives each water the bonds it has.

close_pairs, the atoms closer than a distance, is what the bonds of a calculation are found with (readers/orbitals.py).
"""
from __future__ import annotations

from typing import Iterator

import numpy as np

from . import kinds, residue_templates
from .elements import COVALENT_RADII, METALS, SYMBOLS
from .model import ION, WATER, Structure

MIN_DISTANCE = 0.4
TOLERANCE = 0.4
BETWEEN_TOLERANCE = 0.1  # between residues, but for the backbone link of consecutive residues
TEMPLATE_LIMIT = 4.0  # a template bond longer than this means broken coordinates, not a bond
DECLARED_LIMIT = 4.0  # nor is a metal's bond that the file declares, when longer than this
DONOR_FACTOR = 1.15  # of the sum of the covalent radii: a transition metal's reach, as in a calculation's bonds

CARBON_ENDS = 1  # the most atoms, hydrogens apart, that a carbon a transition metal takes is bonded to
HELD_BESIDE = 2  # an atom bonded to as many that a metal holds nearer is between them, and not joined to it

# The metals bonded by distance to other residues: the transition metals.
TRANSITION = np.zeros(len(SYMBOLS), dtype=bool)
TRANSITION[[*range(21, 31), *range(39, 49), *range(57, 81)]] = True
# What they are bonded to when the file declares nothing of them: N, O, F, S, Cl, Se, Br and I.
DONORS = np.zeros(len(SYMBOLS), dtype=bool)
DONORS[[7, 8, 9, 16, 17, 34, 35, 53]] = True
# The two ends of a backbone link, by atom name: residue k's C (1) to residue k+1's N (1), O3' (2) to P (2).
_HEADS = {"C": 1, "O3'": 2, "O3*": 2}
_TAILS = {"N": 1, "P": 2}

# Half of the 26 neighbouring cells, plus the cell itself: each pair of cells is visited once.
_OFFSETS = [(0, 0, 0)] + [(dx, dy, dz) for dx in (-1, 0, 1) for dy in (-1, 0, 1) for dz in (-1, 0, 1)
                          if (dx, dy, dz) > (0, 0, 0)]
_NONE = np.zeros(0, dtype=np.int64)


def _expand(starts: np.ndarray, ends: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For ranges [starts[k], ends[k]): (k repeated once per member, every member)."""
    counts = np.maximum(ends - starts, 0)
    total = int(counts.sum())
    owner = np.repeat(np.arange(starts.shape[0]), counts)
    first = np.cumsum(counts) - counts
    members = np.arange(total, dtype=np.int64) - first[owner] + starts[owner]
    return owner, members


def _neighbours(xyz: np.ndarray, cell: float) -> Iterator[tuple[np.ndarray, np.ndarray]]:
    """Pairs of places (i, j), each pair once, those of the points in the same cell and then in each neighbouring one: all
    those closer than cell, the side of the cells, and some farther apart. The empty stretches between cells are
    shortened, so that a point far from the others asks for no more of them."""
    grid = np.empty(xyz.shape, dtype=np.int64)
    for axis, along in enumerate(np.floor((xyz - xyz.min(axis=0)) / cell).T):
        cells, own = np.unique(along, return_inverse=True)
        grid[:, axis] = np.append(0, np.cumsum(np.minimum(np.diff(cells), 2))).astype(np.int64)[own.reshape(-1)]
    shape = grid.max(axis=0) + 1
    ids = (grid[:, 0] * shape[1] + grid[:, 1]) * shape[2] + grid[:, 2]
    order = np.argsort(ids, kind="stable")
    grid, ids = grid[order], ids[order]
    position_in_sorted = np.arange(order.shape[0], dtype=np.int64)
    for offset in _OFFSETS:
        neighbour = grid + np.array(offset, dtype=np.int64)
        inside = np.all((neighbour >= 0) & (neighbour < shape), axis=1)
        sources = position_in_sorted[inside]
        target = (neighbour[inside, 0] * shape[1] + neighbour[inside, 1]) * shape[2] + neighbour[inside, 2]
        starts = np.searchsorted(ids, target, side="left")
        ends = np.searchsorted(ids, target, side="right")
        if offset == (0, 0, 0):
            starts = sources + 1  # within a cell, each pair once
        owner, j = _expand(starts, ends)
        if j.size:
            yield order[sources[owner]], order[j]


def close_pairs(positions: np.ndarray, reach: float) -> tuple[np.ndarray, np.ndarray]:
    """(m, 2) int32 pairs of the atoms closer than reach, the lower index first, sorted, and their (m,) distances: found
    with a cell list, as those of _by_distance, never comparing all the atoms with all."""
    atoms = np.flatnonzero(np.isfinite(positions).all(axis=1))  # nothing is close to one that is nowhere
    found, distances = [np.zeros((0, 2), dtype=np.int64)], [np.zeros(0)]
    if atoms.size > 1:
        xyz = positions[atoms]
        # Cells a hair wider: two atoms almost at reach are then never two cells apart by the rounding of the division.
        for i, j in _neighbours(xyz, reach * (1 + 1e-9)):
            d = np.linalg.norm(xyz[i] - xyz[j], axis=1)
            near = d < reach
            found.append(atoms[np.sort(np.stack([i[near], j[near]], axis=1), axis=1)])
            distances.append(d[near])
    pairs, d = np.concatenate(found), np.concatenate(distances)
    order = np.lexsort((pairs[:, 1], pairs[:, 0]))
    return pairs[order].astype(np.int32), d[order]


def _link_ends(names) -> tuple[np.ndarray, np.ndarray]:
    """Per atom, the head (C 1, O3' 2) and the tail (N 1, P 2) of a backbone link it can be; 0 for neither."""
    unique, inverse = np.unique(np.asarray(names).astype(str), return_inverse=True)
    keys = [u.strip().upper() for u in unique]
    heads = np.array([_HEADS.get(k, 0) for k in keys], dtype=np.int8)[inverse.reshape(-1)]
    tails = np.array([_TAILS.get(k, 0) for k in keys], dtype=np.int8)[inverse.reshape(-1)]
    return heads, tails


def _by_distance(positions, radii, residue_index, categories, between, heads=None,
                 tails=None) -> tuple[np.ndarray, np.ndarray]:
    """Atom pairs (a, b) within bonding distance, found with a cell list (linear in the atoms).

    between: per atom, whether it may bond to another residue (neither a hydrogen nor a metal). heads and tails: per
    atom, the backbone link ends (_link_ends); None when the names are unknown, any heavy pair of two consecutive
    residues then counting as a link.
    """
    # Nor has an atom without position any: in the cell list, one would leave all the atoms in a single cell.
    atoms = np.flatnonzero((categories != ION) & np.isfinite(positions).all(axis=1))
    if atoms.size < 2:
        return _NONE, _NONE
    xyz = positions[atoms]
    cell = 2.0 * float(radii[atoms].max()) + TOLERANCE  # the longest bond possible
    found_i, found_j = [_NONE], [_NONE]
    for i, j in _neighbours(xyz, cell):
        d2 = np.sum((xyz[i] - xyz[j]) ** 2, axis=1)
        a, b = atoms[i], atoms[j]
        limit = radii[a] + radii[b] + TOLERANCE
        keep = (d2 > MIN_DISTANCE ** 2) & (d2 < limit * limit)
        a, b, d2 = a[keep], b[keep], d2[keep]
        ra, rb = residue_index[a], residue_index[b]
        watery = (categories[a] == WATER) | (categories[b] == WATER)
        if heads is None:
            link = np.abs(ra - rb) == 1
        else:
            link = (((rb == ra + 1) & (heads[a] > 0) & (heads[a] == tails[b]))
                    | ((ra == rb + 1) & (heads[b] > 0) & (heads[b] == tails[a])))
        strict = radii[a] + radii[b] + BETWEEN_TOLERANCE
        allowed = between[a] & between[b] & ~watery & (link | (d2 < strict * strict))
        keep = (ra == rb) | allowed
        found_i.append(a[keep])
        found_j.append(b[keep])
    return np.concatenate(found_i).astype(np.int64), np.concatenate(found_j).astype(np.int64)


def _by_template(positions, residue_index, names, residue_names) -> tuple[np.ndarray, np.ndarray]:
    """Atom pairs (a, b) bonded by their residue's template, both atoms present and less than 4 Å apart.

    Vectorised over residues: one sort of the distinct residue names and one of the atom names (np.unique, so
    O(n log n) in the atoms), then a pass that fills a table, a row per templated residue and a column per template
    atom name, with the first atom of that name; each template's bonds then read it directly for all its residues.
    """
    residue_names = np.asarray(residue_names).astype(str)
    if not residue_names.size or not residue_index.size:
        return _NONE, _NONE
    unique_residues, inverse = np.unique(residue_names, return_inverse=True)
    per_name = np.array([residue_templates.template_index(r) for r in unique_residues], dtype=np.int64)
    per_residue = per_name[inverse.reshape(-1)]
    atoms = np.flatnonzero(per_residue[residue_index] >= 0)
    if atoms.size < 2:
        return _NONE, _NONE
    unique_names, name_inverse = np.unique(np.asarray(names).astype(str)[atoms], return_inverse=True)
    codes = np.array([residue_templates.NAME_CODES.get(n.strip().upper(), -1) for n in unique_names],
                     dtype=np.int64)[name_inverse.reshape(-1)]
    atoms, codes = atoms[codes >= 0], codes[codes >= 0]
    if atoms.size < 2:
        return _NONE, _NONE
    k = np.int64(len(residue_templates.ATOM_NAMES))
    templated = np.flatnonzero(per_residue >= 0)
    row = np.full(per_residue.shape[0], -1, dtype=np.int64)
    row[templated] = np.arange(templated.shape[0], dtype=np.int64)
    missing = np.int64(positions.shape[0])  # no atom has this index
    first = np.full(templated.shape[0] * int(k), missing, dtype=np.int64)
    np.minimum.at(first, row[residue_index[atoms]] * k + codes, atoms)  # the first atom of each name

    kinds = per_residue[templated]
    found_a, found_b = [_NONE], [_NONE]
    for t in np.flatnonzero(np.bincount(kinds, minlength=len(residue_templates.RESIDUES))):
        rows = np.flatnonzero(kinds == t)
        first_names, second_names = residue_templates.CODED[int(t)]
        a = first[(rows[:, None] * k + first_names[None, :]).reshape(-1)]
        b = first[(rows[:, None] * k + second_names[None, :]).reshape(-1)]
        both = (a != missing) & (b != missing)
        found_a.append(a[both])
        found_b.append(b[both])
    a, b = np.concatenate(found_a), np.concatenate(found_b)
    near = np.sum((positions[a] - positions[b]) ** 2, axis=1) < TEMPLATE_LIMIT ** 2
    return a[near], b[near]


def between_held(positions, elements, pairs) -> np.ndarray:
    """(m,) bool: which of the (m, 2) pairs join a metal to an atom between two that it holds, those to leave out.

    The atom X of a metal's pair is bonded, among the pairs, to HELD_BESIDE atoms Y or more that are paired with the
    metal too, each nearer to it than X, of another element than X, and neither a carbon, a hydrogen nor a metal: the
    carbon of a carboxylate, the nitrogen of a nitrate, the phosphorus of a phosphate. The carbon of an allyl, the sulfur
    of a thiophene, the boron of a borohydride and a nitrogen between nitrogens are not. The pairs may be in any order,
    and one of them there twice; only those of the metals, and those between the atoms these hold, are gone through.
    """
    a, b = np.asarray(pairs, dtype=np.int64).reshape(-1, 2).T
    numbers = np.clip(np.asarray(elements, dtype=np.int64), 0, METALS.size - 1)
    metal = METALS[numbers]
    left = np.zeros(a.size, dtype=bool)
    own = np.flatnonzero(metal[a] != metal[b])
    if not own.size:
        return left
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    n = np.int64(numbers.size)
    metals = np.where(metal[a[own]], a[own], b[own])
    others = a[own] + b[own] - metals
    held = np.zeros(numbers.size, dtype=bool)
    held[others] = True
    beside = held[a] & held[b]  # the bonds between atoms that metals hold, seen from each end
    x, y = np.concatenate([a[beside], b[beside]]), np.concatenate([b[beside], a[beside]])
    counted = (numbers[x] != numbers[y]) & (numbers[y] != 1) & (numbers[y] != 6)
    bonded = np.unique(x[counted] * n + y[counted])  # sorted by x, each once
    x, y = bonded // n, bonded % n
    which, k = _expand(np.searchsorted(x, others, side="left"), np.searchsorted(x, others, side="right"))
    m, y = metals[which], y[k]
    away = np.linalg.norm(positions[metals] - positions[others], axis=1)
    nearer = np.linalg.norm(positions[m] - positions[y], axis=1) < away[which]
    counted = nearer & np.isin(m * n + y, metals * n + others)
    left[own] = np.bincount(which[counted], minlength=own.size) >= HELD_BESIDE
    return left


def perceive(positions, elements, residue_index, categories, *, names=None, residue_names=None) -> np.ndarray:
    """(m, 2) int32 bonds, sorted and unique, i < j: by distance, and by template when the names are given; never of
    two metals, nor of a metal and the atom between two it holds (between_held).

    names holds each atom's name (n,), residue_names each residue's name (r,), indexed by residue_index. The names
    tell the backbone links between consecutive residues (C to N, O3' to P) from other contacts.
    """
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    elements = np.asarray(elements, dtype=np.int64)
    residue_index = np.asarray(residue_index, dtype=np.int64)
    categories = np.asarray(categories)
    clipped = np.clip(elements, 0, COVALENT_RADII.shape[0] - 1)
    radii = COVALENT_RADII[clipped]
    metal = METALS[clipped]  # METALS and COVALENT_RADII: one entry per element
    between = (elements != 1) & ~metal
    heads, tails = _link_ends(names) if names is not None else (None, None)

    a, b = _by_distance(positions, radii, residue_index, categories, between, heads, tails)
    if names is not None and residue_names is not None:
        ta, tb = _by_template(positions, residue_index, names, residue_names)
        a, b = np.concatenate([a, ta]), np.concatenate([b, tb])
    asserted = ~(metal[a] & metal[b])  # two metals side by side: a contact, not a bond
    a, b = a[asserted], b[asserted]
    if not a.size:
        return np.zeros((0, 2), dtype=np.int32)
    n = np.int64(positions.shape[0])
    keys = np.unique(np.minimum(a, b) * n + np.maximum(a, b))  # sorted by i, then j
    pairs = np.stack([keys // n, keys % n], axis=1)
    return pairs[~between_held(positions, elements, pairs)].astype(np.int32)


def _within_reach(positions, numbers, residue_index, metals, donors) -> tuple[np.ndarray, np.ndarray]:
    """Pairs (metal, donor): of each of these metals, those of these donors that are of other residues and closer than
    DONOR_FACTOR times the sum of the covalent radii. The donors are sorted along the axis they spread most on, and each
    metal is measured only against those within the longest reach there."""
    if not metals.size or not donors.size:
        return _NONE, _NONE
    axis = int(np.argmax(np.ptp(positions[donors], axis=0)))
    donors = donors[np.argsort(positions[donors, axis], kind="stable")]
    xyz, donor_radii = positions[donors], COVALENT_RADII[numbers[donors]]
    metal_radii, along = COVALENT_RADII[numbers[metals]], positions[metals, axis]
    reach = DONOR_FACTOR * (metal_radii + donor_radii.max())
    starts = np.searchsorted(xyz[:, axis], along - reach, side="left")
    ends = np.searchsorted(xyz[:, axis], along + reach, side="right")
    found_metal, found_donor = [_NONE], [_NONE]
    for metal, radius, start, end in zip(metals.tolist(), metal_radii.tolist(), starts.tolist(), ends.tolist()):
        apart = xyz[start:end] - positions[metal]
        limit = DONOR_FACTOR * (radius + donor_radii[start:end])
        near = donors[start:end][np.einsum("ij,ij->i", apart, apart) < limit * limit]
        near = near[residue_index[near] != residue_index[metal]]
        found_metal.append(np.full(near.size, metal, dtype=np.int64))
        found_donor.append(near)
    return np.concatenate(found_metal), np.concatenate(found_donor)


def _ending_carbons(numbers, had) -> np.ndarray:
    """The carbons bonded, among the pairs had (b, 2), to CARBON_ENDS atoms at most, hydrogens apart."""
    a, b = had.T
    bonded = (np.bincount(a[numbers[b] != 1], minlength=numbers.size)
              + np.bincount(b[numbers[a] != 1], minlength=numbers.size))
    return np.flatnonzero((numbers == 6) & (bonded <= CARBON_ENDS))


def coordination(positions, elements, residue_index, bonds, declared) -> np.ndarray:
    """(k, 2) int32 bonds of the metals that are not among `bonds`, sorted and unique, i < j.

    declared: the pairs of atoms the file links, (d, 2) or empty. Those of exactly one metal, at most DECLARED_LIMIT Å
    apart, are bonds. A TRANSITION metal in none of these is bonded to the DONORS of other residues within its reach;
    in one or in none, to the carbons of other residues within it that end their molecule (_ending_carbons, by `bonds`).
    A pair declared inside a residue counts as declared even when `bonds` has it. Of those found by distance, not of
    those declared, the ones between_held says are left out, the metal holding what is declared, found or in `bonds`.
    """
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    numbers = np.clip(np.asarray(elements, dtype=np.int64), 0, METALS.size - 1)
    residue_index = np.asarray(residue_index, dtype=np.int64)
    metal = METALS[numbers]
    a, b = np.asarray(declared, dtype=np.int64).reshape(-1, 2).T
    held = (metal[a] != metal[b]) & (np.sum((positions[a] - positions[b]) ** 2, axis=1) <= DECLARED_LIMIT ** 2)
    a, b = a[held], b[held]
    said = np.zeros(numbers.size, dtype=bool)
    said[a] = said[b] = True
    had = np.asarray(bonds, dtype=np.int64).reshape(-1, 2)
    transition = np.flatnonzero(TRANSITION[numbers])
    if transition.size:
        found = np.concatenate([np.stack(_within_reach(positions, numbers, residue_index, metals, donors), axis=1)
                                for metals, donors in ((transition[~said[transition]], np.flatnonzero(DONORS[numbers])),
                                                       (transition, _ending_carbons(numbers, had)))])
        every = np.concatenate([found, np.stack([a, b], axis=1), had])
        found = found[~between_held(positions, numbers, every)[:len(found)]]
        a, b = np.concatenate([a, found[:, 0]]), np.concatenate([b, found[:, 1]])
    if not a.size:
        return np.zeros((0, 2), dtype=np.int32)
    n = np.int64(numbers.size)
    keys = np.unique(np.minimum(a, b) * n + np.maximum(a, b))  # sorted by i, then j
    keys = keys[~np.isin(keys, had.min(axis=1) * n + had.max(axis=1))]
    return np.stack([keys // n, keys % n], axis=1).astype(np.int32)


def settle_points(structure: Structure, said: np.ndarray | None = None) -> None:
    """Tell the points of a structure that are no atom (structure.points), and give the waters their bonds, in place.

    The points are those its file says are none (said, a bool per atom, of element 0) and, of a water that has an oxygen,
    its atoms of element 0 (the EPW or MW of a four-point one). A water's point is bonded to that oxygen alone, the first of
    its residue, whatever the file or the distances say; any other point to what the file says. Two hydrogens of one water,
    which the topologies of rigid waters link, are not bonded.
    """
    numbers, bonds = structure.elements, structure.bonds
    points = np.zeros(numbers.shape, dtype=bool) if said is None else said.copy()
    hydrogen, none = numbers == 1, numbers == 0
    paired = hydrogen[bonds].all(axis=1)
    if none.any() or paired.any():
        residues = structure.residue_names.shape[0]
        # A water is told by its name and its atoms, never by its bonds.
        water = kinds.categories(structure.names, numbers, structure.residue_index, structure.residue_names,
                                 structure.chains, np.zeros((0, 2), dtype=np.int32)) == WATER
        first = np.full(residues, -1, dtype=np.int64)  # the first oxygen of each water
        oxygens = np.flatnonzero((numbers == 8) & water[structure.residue_index])[::-1]
        first[structure.residue_index[oxygens]] = oxygens
        sites = np.flatnonzero(none & (first[structure.residue_index] >= 0))
        points[sites] = True
        a, b = structure.residue_index[bonds].T
        bonds = bonds[~(paired & (a == b) & water[a])]
        if sites.size:
            own = np.zeros(numbers.shape, dtype=bool)
            own[sites] = True
            joined = np.sort(np.stack([first[structure.residue_index[sites]], sites], axis=1), axis=1)
            bonds = np.concatenate([bonds[~own[bonds].any(axis=1)], joined]).astype(np.int32)
            bonds = bonds[np.lexsort((bonds[:, 1], bonds[:, 0]))]
            if structure.coordination is not None:
                held = structure.coordination[~own[structure.coordination].any(axis=1)]
                structure.coordination = held if held.size else None
        structure.bonds = bonds
    structure.points = points if points.any() else None
