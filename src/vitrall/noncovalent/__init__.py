"""The non-covalent interactions of a group of residues with those around it, at one instant: `find`. The criteria are the
author's (criteria.py); chemistry.py tells what each atom is, measure.py measures each kind. Numpy alone, and nothing is kept
from one call to the next: the server answers in threads."""
from __future__ import annotations

import numpy as np

from .chemistry import Chemistry, Topology
from .hydrogens import complete, polar
from .measure import Interaction, Measure

__all__ = ["Interaction", "OnlyWater", "Topology", "find"]


class OnlyWater(ValueError):
    """The group asked for is water alone, which is in no group: it can only bridge."""


def find(topology: Topology, positions, a, records=()) -> tuple[list[Interaction], list[str] | None]:
    """What there is between the residues `a` and every other, with the atoms at `positions` (Å, one row each), and the names of the
    residues whose hydrogens were told by their geometry (None: none was put on an N, O or S). Waters are in neither group, and
    bridge them; OnlyWater when `a` has nothing else. records: per residue, how many hydrogens each atom has by its file, or None."""
    positions = np.asarray(positions, dtype=np.float64).reshape(-1, 3)
    whole = complete(topology, positions, records)
    chemistry = Chemistry(whole.topology, whole.positions, whole.spare)
    solute = set(np.nonzero(~chemistry.water)[0].tolist())
    mine = solute & set(a)
    if not mine:
        raise OnlyWater(", ".join(sorted({topology.residues[r] for r in a})))
    back = lambda i: whole.origin[i] if i >= 0 else i
    many = lambda atoms: None if atoms is None else [back(i) for i in atoms]
    found = Measure(chemistry, mine, solute - mine, whole.turns, whole.either).found(whole.positions)
    return [e._replace(atom_a=back(e.atom_a), atom_b=back(e.atom_b), water=back(e.water), water2=back(e.water2), centre_a=many(e.centre_a),
                       centre_b=many(e.centre_b)) for e in found], sorted(set(whole.guessed)) if polar(whole) else None
