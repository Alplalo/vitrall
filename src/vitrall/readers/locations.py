"""Which atoms are read where a file has alternate locations: one residue in one place. The rule of PDB and mmCIF alike.

A place is a run of consecutive atoms of one chain, residue number and insertion code (places). Its location is the most
occupied, by the mean of the occupancies of its atoms; among equals, the first of the file's. Read there are the residue
of that location, whole: its atoms at it, those that have no location, and those it has only at others, at the most
occupied of these. A residue of the place that is only at other locations shares it by halves (1CBN's 22, PRO or SER),
and is left out. One of whose atoms none has a location shares nothing: it is read as ever.
"""
from __future__ import annotations

import math
from collections import Counter
from collections.abc import Callable, Hashable, Sequence
from functools import lru_cache
from itertools import groupby

from .. import elements

_DIGITS = 6  # of a mean occupancy: equal ones stay equal whatever the number of atoms they are the mean of


@lru_cache(maxsize=4096)
def is_hydrogen(symbol: str, name: str, residue: str) -> bool:
    """Whether an atom is a hydrogen: by its element's symbol, or by its name and its residue's where that is none."""
    return (elements.NUMBER.get(symbol.strip().upper(), 0) or int(elements.from_names([name], [residue])[0])) == 1


def places(keys: Sequence[Hashable], residues: Sequence[str], hydrogen: Callable[[int], bool]) -> list[list[int]]:
    """The atoms of each place, by their indices. Per atom: its key, which is its chain, number and insertion code, and
    its residue's name; hydrogen(k): whether atom k is one. A run of the key of an earlier place is another, as a second
    water numbered like the first; but a run of a residue's hydrogens alone is of the latest place of its key that has the
    residue, which `assemble` joins them to: Open Babel writes a receptor's after all its heavy atoms."""
    found: list[list[int]] = []
    keyed: dict[Hashable, list[list[int]]] = {}  # the places of each key, in order
    start = 0
    for key, run in groupby(keys):
        own = list(range(start, start + len(list(run))))
        start = own[-1] + 1
        before = keyed.setdefault(key, [])
        for residue in {residues[k] for k in own} if before else ():
            mine = [k for k in own if residues[k] == residue]
            if all(map(hydrogen, mine)):
                home = next((place for place in reversed(before) if any(residues[k] == residue for k in place)), None)
                if home is not None:
                    home[:] = sorted([*home, *mine])
                    own = [k for k in own if residues[k] != residue]
        if own:
            found.append(own)
            before.append(own)
    return found


def atoms_read(places: Sequence[Sequence[int]], residues: Sequence[str], names: Sequence[str], locations: Sequence[str],
               occupancies: Sequence[float | None]) -> list[int]:
    """The indices of the atoms read, in the file's order, of these places. Per atom: its residue's name, its name, its
    location, "" for none, and its occupancy, 1 when the file has none (None) or no finite number."""
    out: set[int] = set()
    for own in places:
        if any(locations[k] for k in own):
            out.update(_left_out(own, residues, names, locations, occupancies))
    return [k for k in range(len(names)) if k not in out]


def _left_out(own: list[int], residues: Sequence[str], names: Sequence[str], locations: Sequence[str],
              occupancies: Sequence[float | None]) -> list[int]:
    """Of the atoms of a place with locations, those not read."""
    shares: dict[str, list[float]] = {}  # in the file's order
    for k in own:
        if locations[k]:
            share = occupancies[k]
            shares.setdefault(locations[k], []).append(1.0 if share is None or not math.isfinite(share) else share)
    order = sorted(shares, key=lambda location: -round(sum(shares[location]) / len(shares[location]), _DIGITS))
    located = [k for k in own if locations[k]]
    read = {residues[k] for k in located if locations[k] == order[0]}
    out = {residues[k] for k in located} - read
    # Each atom's locations, and how many of its name have none. One of a single location beside one without is the other
    # half of it (" " and "B"), which is read; else those without are other atoms, as of waters numbered alike.
    at: dict[tuple[str, str], set[str]] = {}
    for k in located:
        at.setdefault((residues[k], names[k]), set()).add(locations[k])
    plain = Counter((residues[k], names[k]) for k in own if not locations[k])
    chosen = {atom: None if plain[atom] == 1 and len(there) == 1 else min(there, key=order.index)
              for atom, there in at.items()}
    return [k for k in own if residues[k] in out
            or (locations[k] and locations[k] != chosen[residues[k], names[k]])]
