"""POST /api/interactions: the non-covalent interactions of a small system the view sends, between its group A and the rest
(noncovalent/ finds them). What is sent, and what refuses it:

    {"atoms": [{"z", "name", "residue"}, ...],   per atom: atomic number, name, index into residues
     "positions": [[x, y, z], ...],              per atom, in Å
     "residues": [{"name"[, "hydrogens"]}, ...], per residue; hydrogens, {atom name: how many}: what its file says of it
     "bonds": [[i, j], ...],                     atom indices
     "a": [r, ...]}                              the residue indices of group A

Atoms are grouped by residue, in order (every residue has at least one atom). Waters, as noncovalent/chemistry.py tells
them, are taken out of A; group B is every other residue that is not water. Waters stay in the system, in neither group: they
bridge. The answer is {"events": [...]}, one per interaction, with "salt": true in those that are part of a salt bridge and
"possible": true in those that depend on where a hydrogen turns; and "placed": [names], when hydrogens missing from the
system were placed on its N, O or S, the residues whose hydrogens their geometry alone told.
"""
from __future__ import annotations

import json
import math
from http import HTTPStatus

from .noncovalent import Interaction, OnlyWater, Topology, find

# The types whose events also give the atoms of the ring or charged group on each side (centre_a, centre_b).
CENTRED = ("pi_stacking", "pi_t", "cation_pi", "salt_bridge")
MOST_HYDROGENS = 4  # the most an atom may be said to have


class PayloadError(ValueError):
    """A payload that does not describe a system: what is wrong with it."""


def _integer(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def parse_system(request) -> dict:
    """The system of a decoded payload: {"z", "names", "residue_of", "residues", "records", "positions", "bonds", "a"}, each
    a list (records: per residue, its `hydrogens`, or None); a PayloadError saying what is wrong otherwise."""
    if not isinstance(request, dict):
        raise PayloadError('give a JSON object {"atoms", "positions", "residues", "bonds", "a"}')
    atoms, positions = request.get("atoms"), request.get("positions")
    residues, bonds, a = request.get("residues"), request.get("bonds"), request.get("a")
    if not isinstance(residues, list) or not residues:
        raise PayloadError("residues must be a non-empty list of {name}")
    names_r, records = [], []
    for k, residue in enumerate(residues):
        if not isinstance(residue, dict) or not isinstance(residue.get("name"), str):
            raise PayloadError(f"residue {k} must be an object with a name")
        names_r.append(residue["name"])
        record = residue.get("hydrogens")
        if "hydrogens" in residue and not (isinstance(record, dict)
                                           and all(_integer(n) and 0 <= n <= MOST_HYDROGENS for n in record.values())):
            raise PayloadError(f"residue {k}: hydrogens must be how many each atom has, {{name: 0 to {MOST_HYDROGENS}}}")
        records.append(record)
    if not isinstance(atoms, list) or not atoms:
        raise PayloadError("atoms must be a non-empty list of {z, name, residue}")
    z, names, residue_of = [], [], []
    for i, atom in enumerate(atoms):
        if not isinstance(atom, dict):
            raise PayloadError(f"atom {i} must be an object with z, name and residue")
        number, name, r = atom.get("z"), atom.get("name"), atom.get("residue")
        if not (_integer(number) and 0 <= number <= 118):
            raise PayloadError(f"atom {i}: z must be an atomic number")
        if not isinstance(name, str):
            raise PayloadError(f"atom {i}: name must be a string")
        if not (_integer(r) and 0 <= r < len(residues)):
            raise PayloadError(f"atom {i}: residue must be an index into residues")
        previous = residue_of[-1] if residue_of else 0
        if not (r == previous or r == previous + 1) or (not residue_of and r != 0):
            raise PayloadError(f"atom {i}: atoms must be grouped by residue, in order")
        z.append(number)
        names.append(name)
        residue_of.append(r)
    if residue_of[-1] != len(residues) - 1:
        raise PayloadError("every residue must have atoms")
    n = len(atoms)
    if not (isinstance(positions, list) and len(positions) == n
            and all(isinstance(p, list) and len(p) == 3 and all(_finite(x) for x in p) for p in positions)):
        raise PayloadError("positions must be one [x, y, z] of finite numbers per atom")
    if not isinstance(bonds, list):
        raise PayloadError("bonds must be a list of [i, j] atom index pairs")
    pairs = []
    for k, bond in enumerate(bonds):
        if not (isinstance(bond, list) and len(bond) == 2 and all(_integer(i) and 0 <= i < n for i in bond)
                and bond[0] != bond[1]):
            raise PayloadError(f"bond {k} must be a pair of two different atom indices")
        pairs.append((bond[0], bond[1]))
    if not (isinstance(a, list) and a and all(_integer(r) and 0 <= r < len(residues) for r in a)):
        raise PayloadError("a must be a non-empty list of residue indices")
    return {"z": z, "names": names, "residue_of": residue_of, "residues": names_r, "records": records,
            "positions": [[float(x) for x in p] for p in positions], "bonds": pairs, "a": sorted(set(a))}


def topology(system: dict) -> Topology:
    """The system without its positions, as noncovalent reads it."""
    n, residue_of = len(system["z"]), system["residue_of"]
    neighbours: list[list[int]] = [[] for _ in range(n)]
    for i, j in system["bonds"]:
        neighbours[i].append(j)
        neighbours[j].append(i)
    first = [0] * (len(system["residues"]) + 1)
    first[-1] = n
    for i in range(n - 1, -1, -1):
        first[residue_of[i]] = i
    return Topology(z=system["z"], neighbours=neighbours, residue_of=residue_of, names=system["names"],
                    residues=system["residues"], first=first)


def _real(value: float) -> float | None:
    """A measured value as JSON carries it: None when it is not finite."""
    return value if math.isfinite(value) else None


def _atom(index: int) -> int | None:
    """An atom's index; None when there is none (negative)."""
    return index if index >= 0 else None


def event(found: Interaction) -> dict:
    """An interaction as the answer gives it. `cumple` is 1: it meets its criteria, as all that is found does."""
    out = {"type": found.kind, "sense": found.sense, "cumple": 1,
           "d": _real(found.d), "d2": _real(found.d2), "ang": _real(found.angle), "ang2": _real(found.angle2),
           "at_a": _atom(found.atom_a), "at_b": _atom(found.atom_b),
           "agua": _atom(found.water), "agua2": _atom(found.water2),
           "atoms_a": found.names_a, "atoms_b": found.names_b, "ra": found.residue_a, "rb": found.residue_b}
    if found.kind in CENTRED:
        out["centre_a"], out["centre_b"] = found.centre_a, found.centre_b
    if found.salt:
        out["salt"] = True
    if found.possible:
        out["possible"] = True
    return out


def _not_json(constant: str):
    raise ValueError(f"{constant} is not JSON")


def answer(body: bytes) -> tuple[int, dict]:
    """POST /api/interactions: the status and JSON answer. 400 for a payload that is not a system, or whose group A is water
    alone; 500, saying why, when they cannot be found."""
    try:
        request = json.loads(body, parse_constant=_not_json)
    except (ValueError, RecursionError):
        request = None
    try:
        system = parse_system(request)
        found, placed = find(topology(system), system["positions"], system["a"], system["records"])
        return HTTPStatus.OK, {"events": [event(e) for e in found]} | ({} if placed is None else {"placed": placed})
    except PayloadError as e:
        return HTTPStatus.BAD_REQUEST, {"error": str(e)}
    except OnlyWater as e:
        return HTTPStatus.BAD_REQUEST, {"error": f"a has only water ({e}), which is on neither side: it bridges"}
    except Exception as e:  # what no payload should bring: said, not a connection cut
        return HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"the interactions engine failed: {str(e) or type(e).__name__}"}
