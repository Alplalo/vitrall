"""The atoms of a residue that are alike: the two O of a carboxylate, the ortho C of a phenyl. An interaction with one is
named by all of them, as it could be with any. Each pair of atoms is an interaction of its own all the same: two pairs of
atoms alike are two, with the same names (the two hydrogen bonds of an amidinium and a carboxylate)."""
from __future__ import annotations

import numpy as np

MAX_STEPS = 20000  # of the search of one automorphism: when it is not found by then, the two atoms are not joined


def root(parent, i: int) -> int:
    """Who stands for i in a union-find: parent[i], a list or a dict, goes from each to another of its group."""
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i


def join(parent, i: int, j: int) -> None:
    """Make one group of those of i and j; the least index stands for it."""
    a, b = root(parent, i), root(parent, j)
    if a != b:
        parent[max(a, b)] = min(a, b)


def _colours(atoms, neighbours, z, inside, marked=None) -> dict[int, int]:
    """The Weisfeiler-Lehman colours of a residue's atoms. At first, the element and the neighbours outside the residue (an O
    bonded to a metal is not the other O); then the colour and those of the neighbours, until nothing more is told apart.
    Two atoms that are alike have the same colour (not always the other way round). marked: an atom with a colour of its
    own."""
    colour = {i: (z[i], tuple(sorted(v for v in neighbours[i] if v not in inside)), i == marked) for i in atoms}
    n = 0
    while True:
        names = {c: k for k, c in enumerate(sorted(set(colour.values()), key=repr))}
        colour = {i: names[c] for i, c in colour.items()}
        if len(names) == n:
            return colour
        n = len(names)
        colour = {i: (colour[i], tuple(sorted(colour[v] for v in neighbours[i] if v in inside))) for i in atoms}


def _handedness(four, positions) -> int:
    """The sign of the volume of a centre's 4 neighbours, in this order (0: flat, or they are not 4)."""
    if len(four) != 4:
        return 0
    p = positions[list(four)]
    volume = float(np.linalg.det(p[1:] - p[0]))
    return 0 if abs(volume) < 0.1 else (1 if volume > 0 else -1)


def _automorphism(a, b, neighbours, colour, inside, positions) -> dict[int, int] | None:
    """An automorphism of the residue that takes a to b and keeps the handedness of each centre of 4 neighbours (so the two
    O of a phosphodiester are not joined, nor the two methyls of a Val: to swap them is to invert a centre): {atom: image},
    or None. A search in depth from a, pruned by the colours, with a stack of its own: how deep Python may go is set for the
    whole process, and a residue may have more atoms than that."""
    order, parent = [a], {a: None}
    for u in order:  # the order of the visit, in breadth from a (only what is joined to it: the rest does not move)
        for v in neighbours[u]:
            if v in inside and v not in parent:
                parent[v] = u
                order.append(v)
    image, used, steps = {}, set(), 0

    def keeps(u) -> bool:
        """The handedness of u and of its neighbours, where all that is around them has its image."""
        for c in [u, *(v for v in neighbours[u] if v in inside)]:
            if len(neighbours[c]) != 4 or c not in image or any(v in parent and v not in image for v in neighbours[c]):
                continue
            sign = _handedness(neighbours[c], positions)
            if sign and sign != _handedness([image.get(v, v) for v in neighbours[c]], positions):
                return False
        return True

    left = [iter([b])]  # for each atom of the order that has an image, and for the next one, the images still to be tried
    while left:
        u = order[len(left) - 1]
        if u in image:  # what comes after it had none: its image is another
            used.discard(image.pop(u))
        for v in left[-1]:
            steps += 1
            if steps > MAX_STEPS:
                return None
            if v in used or colour[v] != colour[u]:
                continue
            if any(w in image and image[w] not in neighbours[v] for w in neighbours[u] if w in inside):
                continue
            image[u] = v
            used.add(v)
            if keeps(u):
                break
            del image[u]
            used.discard(v)
        else:
            left.pop()
            continue
        if len(left) == len(order):
            return image
        after = parent[order[len(left)]]
        left.append(iter([v for v in neighbours[image[after]] if v in inside]))
    return None


def equivalent(atoms, neighbours, z, positions) -> dict[int, int]:
    """The atoms of a residue that are alike: {atom: the one of least index among those like it}. Alike: an automorphism of
    the residue's graph, its bonds to other residues held, takes one to the other and keeps the handedness. They are looked
    for among the heavy atoms; the H come with those automorphisms."""
    atoms = list(atoms)
    inside = set(atoms)
    colour = _colours(atoms, neighbours, z, inside)
    parent = {i: i for i in atoms}
    classes: dict[int, list[int]] = {}
    for i in atoms:
        if z[i] > 1:
            classes.setdefault(colour[i], []).append(i)
    for members in classes.values():
        for k, m in enumerate(members[1:], start=1):
            for r in members[:k]:
                if root(parent, r) == root(parent, m):
                    break
                # Before the search: with r marked and with m marked, the colours must be shared out alike.
                if (sorted(_colours(atoms, neighbours, z, inside, r).values())
                        != sorted(_colours(atoms, neighbours, z, inside, m).values())):
                    continue
                image = _automorphism(r, m, neighbours, colour, inside, positions)
                if image:
                    for u, v in image.items():
                        join(parent, u, v)
                    break
    return {i: root(parent, i) for i in atoms}
