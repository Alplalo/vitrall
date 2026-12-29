"""Formal charges and double bonds from the valences alone: the Lewis structure with the fewest charges.

Every atom shares out its valence among its neighbours; what is left over is a double bond with a neighbour that has some
left over too, or a charge. The molecule is entered atom by atom, keeping only what the atoms at the edge still have to
bond: exact, and quick because that edge is narrow. A carbon whose hydrogens the file leaves out (a docking's PDBQT, a
united-atom force field) is weighed by its geometry in the same search."""
from __future__ import annotations

import numpy as np

VALENCE = {1: 1, 5: 3, 6: 4, 7: 3, 8: 2, 9: 1, 14: 4, 15: 3, 16: 2, 17: 1, 33: 3, 34: 2, 35: 1, 52: 2, 53: 1}
PAIRS = {15: 1, 16: 2, 17: 3, 33: 1, 34: 2, 35: 3, 52: 2, 53: 3}  # how many times the valence may grow by two
PLUS = {6: 6.0, 7: 0.9, 8: 3.0, 15: 1.5, 16: 0.9, 33: 0.9, 34: 0.9}  # what a positive charge costs on each element
MINUS = {5: 1.0, 6: 6.0, 7: 1.6, 8: 1.0, 9: 1.0, 16: 1.1, 17: 1.0, 34: 1.1, 35: 1.0, 53: 1.0}
GROWN = 0.05  # what each growth by two costs
RADICAL = 8.0
STRAINED = 1.5  # what an N+ that is hardly ever one costs more
CHALCOGENS = (16, 34)
CENTRES = (15, 16, 33, 34)
# Å, the length of a carbon's bond: that of an sp2 one, and that of an sp3 one.
SHORT_LONG = {6: (1.42, 1.51), 7: (1.36, 1.46), 8: (1.30, 1.42), 16: (1.72, 1.81), 34: (1.87, 1.95)}
# Å: a bond as short as the first may be double, one as long as the second is not.
DOUBLE = {(6, 6): (1.45, 1.52), (6, 7): (1.38, 1.46), (6, 8): (1.30, 1.41), (6, 16): (1.72, 1.80), (7, 7): (1.32, 1.43),
          (7, 8): (1.28, 1.40)}
# Å: a bond as long as the second may be a single one, one as short as the first is not.
SINGLE = {(6, 6): (1.30, 1.37), (6, 7): (1.27, 1.32), (6, 8): (1.23, 1.29), (6, 16): (1.64, 1.70), (7, 7): (1.23, 1.29),
          (7, 8): (1.22, 1.28), (8, 16): (1.45, 1.52), (8, 15): (1.48, 1.54)}
WEIGHT = 1.5  # what a geometry fully against a choice costs


def _choices(z: int, degree: int, beside_oxygen: bool) -> list[tuple[float, int, int]]:
    """(cost, charge, bonds still to make) of an atom with that many neighbours, the cheapest of each."""
    found: dict[tuple[int, int], float] = {}
    for charge in (0, 1, -1):
        if charge > 0 and (z not in PLUS or (z in CENTRES and (degree != (3 if z in CHALCOGENS else 4) or beside_oxygen))):
            continue
        if charge < 0 and (z not in MINUS or (z in CENTRES and degree > 1)):
            continue
        cost = PLUS[z] if charge > 0 else MINUS[z] if charge < 0 else 0.0
        # A C bonds one time fewer with either charge; a B, one more with a negative one.
        more = -abs(charge) if z == 6 else -charge if z == 5 else charge
        for grown in range(PAIRS.get(z, 0) + 1):
            for radical in (0, 1):
                left = VALENCE.get(z, 0) + more + 2 * grown - radical - degree
                if 0 <= left <= 4:
                    total = cost + GROWN * grown + RADICAL * radical
                    found[charge, left] = min(total, found.get((charge, left), np.inf))
    return [(cost, charge, left) for (charge, left), cost in sorted(found.items(), key=lambda x: (x[1], x[0]))]


def formal_charges(elements, bonds, positions=None,
                   ends=None) -> tuple[list[int], dict[tuple[int, int], int], set[int]]:
    """The charge of each atom, what each bond (i < j) has over a single one, and the atoms nothing can be said of.

    elements: atomic numbers, no metal among them. bonds: pairs of indices. positions: given only when the carbons'
    hydrogens are not in the file; the carbons are then weighed by their geometry. ends: the atoms from there on stand for
    what a part is bonded to, given as H. An atom is in the last set when its part of the molecule only comes out with a
    charge on a carbon, a radical, an O+ without two neighbours or an N- between saturated carbons (a neighbour or a
    hydrogen is missing)."""
    n = len(elements)
    near: list[list[int]] = [[] for _ in range(n)]
    for a, b in bonds:
        near[a].append(b)
        near[b].append(a)
    choices = [_choices(elements[i], len(near[i]), any(elements[v] in (8, 16) for v in near[i])) or [(99.0, 0, 0)]
               for i in range(n)]
    dear: dict[tuple[int, int], float] = {}
    for i in (i for i in range(n) if elements[i] == 7):  # an N+ that is hardly ever one: the anion is found, and not a cation
        if len(near[i]) == 2 and not any(elements[v] in (6, 7) and all(elements[w] == 1 for w in near[v] if w != i) for v in near[i]):
            # Two double bonds, and no N or C at its end as in an azide or an isocyanide: the anion of an azole, of an oxime.
            choices[i] = sorted((cost + STRAINED * (charge > 0 and left == 2), charge, left) for cost, charge, left in choices[i])
        tips = [v for v in near[i] if elements[v] == 8 and len(near[v]) == 1]
        if len(near[i]) == 3 and len(tips) == 1:  # a double bond to its O: the anion of a hydroxamate
            dear[min(i, tips[0]), max(i, tips[0])] = STRAINED
    if positions is not None:
        x = np.asarray(positions, dtype=float)
        seen_as = [*elements[:ends], *[6] * (n - ends)] if ends is not None else elements
        for i in range(n):
            if elements[i] == 6:
                choices[i] = _carbon(i, near, seen_as, x)
        for a, b in bonds:
            limits = DOUBLE.get((min(seen_as[a], seen_as[b]), max(seen_as[a], seen_as[b])))
            if limits:
                dear[min(a, b), max(a, b)] = dear.get((min(a, b), max(a, b)), 0.0) + WEIGHT * _between(float(np.linalg.norm(x[a] - x[b])), limits)
    return _bonded_whole(elements, near, choices, {bond: (0.0, cost) for bond, cost in dear.items()})


def hydrogen_counts(elements, bonds, positions) -> list[int]:
    """How many hydrogens each atom has, none of them seen: the neutral molecule that its geometry and the valences agree on best."""
    n, x = len(elements), np.asarray(positions, dtype=float)
    near: list[list[int]] = [[] for _ in range(n)]
    for a, b in bonds:
        near[a].append(b)
        near[b].append(a)
    choices = [_carbon(i, near, elements, x, 1.0) if elements[i] == 6 else _bare(i, near, elements) or _choices(elements[i], len(near[i]), False) or [(99.0, 0, 0)] for i in range(n)]
    dear = {}
    for a, b in bonds:
        pair, d = (min(elements[a], elements[b]), max(elements[a], elements[b])), float(np.linalg.norm(x[a] - x[b]))
        dear[min(a, b), max(a, b)] = (WEIGHT * (1 - _between(d, SINGLE[pair])) if pair in SINGLE else 0.0, WEIGHT * _between(d, DOUBLE[pair]) if pair in DOUBLE else 0.0)
    charges, extra, _ = _bonded_whole(elements, near, choices, dear)
    over = [0] * n
    for (a, b), m in extra.items():
        over[a] += m
        over[b] += m
    return [max(0, VALENCE[z] + (charges[i] if z in (7, 8, 16, 34) else -abs(charges[i])) - len(near[i]) - over[i]) if z in (5, 6, 7, 8, 16, 34) else 0 for i, z in enumerate(elements)]


def _bare(i: int, near, elements) -> list[tuple[float, int, int]] | None:
    """(cost, charge, bonds still to make) of an N, O, S or P that may have hydrogens: what it lacks may be them."""
    z, g = elements[i], len(near[i])
    beside = any(elements[v] in (8, 16) for v in near[i])
    if z == 7:
        neutral = [(0.0, 0, 0), (0.5 if g == 1 else 0.02, 0, 1), (0.04, 0, 2)][:max(1, 4 - g)]
        return neutral + {1: [(2.5, 1, 2)], 2: [(0.9 if beside else 2.5, 1, 1), (2.5, 1, 2)], 3: [(0.9 if beside else 2.5, 1, 1), (2.5, 1, 2)], 4: [(0.0, 1, 0)]}.get(g, [])
    if z == 8:
        return [(0.0, 0, 0), (0.0, 0, 1), (1.0 if any(elements[v] == 7 for v in near[i]) else 2.0, -1, 0)] if g <= 1 else [(0.0, 0, 0), (4.0, 1, 1)]
    if z in CHALCOGENS:
        return {0: [(0.0, 0, 0)], 1: [(0.0, 0, 0), (0.0, 0, 1)], 2: [(0.0, 0, 0)], 3: [(0.05, 0, 1), (1.0, 1, 0)]}.get(g, [(0.1, 0, 2), (0.06, 0, 1), (0.05, 0, 0)])
    if z == 15:
        return [(0.0, 0, 0)] if g <= 3 else [(0.05, 0, 1)]
    return None


def _bonded_whole(elements, near, choices, dear):
    """What formal_charges gives, of atoms with those choices; dear: what each bond costs as a single one, and as any other."""
    n = len(elements)
    open_ = [max(left for _, _, left in c) > 0 for c in choices]
    links = [[v for v in near[i] if open_[i] and open_[v]] for i in range(n)]
    charges, extra, unknown, seen = [0] * n, {}, set(), [False] * n
    for start in range(n):
        if seen[start]:
            continue
        part, stack = [], [start]
        seen[start] = True
        while stack:
            a = stack.pop()
            part.append(a)
            for v in links[a]:
                if not seen[v]:
                    seen[v] = True
                    stack.append(v)
        solved = _solve(part, links, choices, dear)
        if solved is None:
            unknown.update(part)
            continue
        own, over, dearest = solved
        double = {i for bond in over for i in bond}
        if dearest >= RADICAL or any(_missing(a, q, elements, near, double) for a, q in own.items() if q):
            unknown.update(part)
            continue
        for a, q in own.items():
            charges[a] = q
        extra.update(over)
    return charges, extra, unknown


def _missing(a: int, charge: int, elements, near, double) -> bool:
    """Whether a charge there means that the file lacks a neighbour or a hydrogen of the atom. `double`: the atoms with a
    double bond; a carbon without one is saturated, its hydrogens in the file or not."""
    z = elements[a]
    if z == 6 or (z == 8 and charge > 0 and len(near[a]) != 2):
        return True
    return z == 7 and charge < 0 and all(elements[v] == 1 or (elements[v] == 6 and v not in double) for v in near[a])


def _order(part, links) -> list[int]:
    """The atoms of a part as they enter: next, the one that leaves the narrowest edge."""
    left = {i: len(links[i]) for i in part}
    inside: set[int] = set()
    edge: set[int] = set()
    order: list[int] = []
    ready = {min(part, key=lambda i: (len(links[i]), i))}

    def width(i: int) -> tuple[int, int]:
        stays = left[i] > sum(v in inside for v in links[i])
        return len(edge) + stays - sum(left[v] == 1 for v in links[i] if v in edge), i

    while ready:
        i = min(ready, key=width)
        ready.discard(i)
        inside.add(i)
        order.append(i)
        for v in links[i]:
            if v in inside:
                left[v] -= 1
                left[i] -= 1
            else:
                ready.add(v)
        edge = {v for v in edge | {i} if left[v]}
    return order


def _solve(part, links, choices, dear):
    """({atom: charge}, {bond: over a single one}, what its dearest atom costs) of the cheapest way to bond a part whole, or
    None."""
    order = _order(part, links)
    place = {i: k for k, i in enumerate(order)}
    # What each atom of the edge lacks: the cost, and how it came to be.
    states: dict[tuple[int, ...], tuple[float, tuple | None]] = {(): (0.0, None)}
    edge: list[int] = []
    for k, i in enumerate(order):
        before = [v for v in links[i] if place[v] < k]
        slots = [edge.index(v) for v in before]
        costs = [dear.get((min(i, v), max(i, v)), (0.0, 0.0)) for v in before]
        wide = [*edge, i]
        stay = [j for j, v in enumerate(wide) if any(place[w] > k for w in links[v])]
        done = [j for j in range(len(wide)) if j not in stay]
        found: dict[tuple[int, ...], tuple[float, tuple | None]] = {}
        for state, (cost, past) in states.items():
            for own, charge, lacks in choices[i]:
                cases = [([*state, lacks], ())]
                for p in slots:  # the bond with each neighbour already in: single, double or triple
                    cases = [([*s[:p], s[p] - m, *s[p + 1:-1], s[-1] - m], (*o, m))
                             for s, o in cases for m in range(min(2, s[p], s[-1]) + 1)]
                for s, o in cases:
                    if any(s[j] for j in done):
                        continue
                    kept = tuple(s[j] for j in stay)
                    total = cost + own + sum(c[m > 0] for c, m in zip(costs, o))
                    if kept not in found or total < found[kept][0] - 1e-9:
                        found[kept] = (total, (past, i, charge, own, before, o))
        if not found:
            return None
        states, edge = found, [wide[j] for j in stay]
    step = states[()][1]
    charges, extra, dearest = {}, {}, 0.0
    while step:
        step, i, charge, own, before, o = step
        charges[i], dearest = charge, max(dearest, own)
        extra.update({(min(i, v), max(i, v)): m for v, m in zip(before, o) if m})
    return charges, extra, dearest


def _between(value: float, limits: tuple[float, float]) -> float:
    """How far the value is from the first limit, 0, to the second, 1."""
    return min(1.0, max(0.0, (value - limits[0]) / (limits[1] - limits[0])))


def _carbon(i: int, near, elements, x, weight: float = WEIGHT) -> list[tuple[float, int, int]]:
    """(cost, 0, bonds still to make) of a carbon whose hydrogens are not seen: flat, wide or short is unsaturated."""
    heavy = [v for v in near[i] if elements[v] > 1]
    if not heavy or len(heavy) > 3:
        return [(0.0, 0, 0)]
    reach = [float(np.linalg.norm(x[v] - x[i])) for v in heavy]
    long_ = min(_between(d, SHORT_LONG[elements[v]]) if elements[v] in SHORT_LONG else 1.0 for d, v in zip(reach, heavy))
    if len(heavy) == 3:
        a, b, c = (x[v] - x[i] for v in heavy)
        normal = np.cross(b - a, c - a)
        height = abs(float(a @ normal)) / max(float(np.linalg.norm(normal)), 1e-9)
        s = 0.8 * _between(height, (0.08, 0.40)) + 0.2 * long_
        return [(weight * s, 0, 1), (weight * (1 - s), 0, 0)]
    if len(heavy) == 2:
        a, b = (x[v] - x[i] for v in heavy)
        angle = float(np.degrees(np.arccos(np.clip(a @ b / max(reach[0] * reach[1], 1e-9), -1, 1))))
        if angle > 155:
            return [(0.0, 0, 2), (weight, 0, 1), (2 * weight, 0, 0)]
        out = _out_of_five(i, near, x)
        bent = 1 - _between(angle, (113, 120)) if out is None else _between(out, (0.03, 0.13))
        s = 0.6 * bent + 0.4 * long_
        return [(weight * s, 0, 1), (weight * (1 - s), 0, 0), (2 * weight, 0, 2)]
    triple = _between(reach[0], (1.22, 1.32)) if elements[heavy[0]] == 6 else 1.0
    return [(1.5 + weight * long_ / 2, 0, 1), (weight * (1 - long_) / 2, 0, 0), (1 + 2 * weight * triple, 0, 2)]


def _out_of_five(i: int, near, x) -> float | None:
    """How far a five-membered ring through the atom is from flat, in Å; None when it is in none."""
    for a in near[i]:
        for b in near[i]:
            if a >= b:
                continue
            for c in near[a]:
                for d in near[b]:
                    if i not in (c, d) and c != d and d in near[c]:
                        p = x[[i, a, c, d, b]]
                        p = p - p.mean(axis=0)
                        return float(np.abs(p @ np.linalg.svd(p)[2][2]).max())
    return None
