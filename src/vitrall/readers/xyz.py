"""The geometries of an XYZ file, one after another, as ORCA leaves those of an optimization in NAME_trj.xyz: the steps of
a .gbw given with it (gbw.steps_of), or a scene of their own (orbitals.geometries_for_view).

Each is a line with its number of atoms, a comment, and a line an atom: its symbol and x, y, z in Å; what follows is
ignored. ORCA's comment ends in the energy (hartree): `Coordinates from ORCA-job orca E -2012.989567600736`."""
from __future__ import annotations

import math
import re
from pathlib import Path

import numpy as np

from .. import elements
from .orbitals import OrbitalFileError

ENERGY = re.compile(r"\sE\s+([-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|(?i:nan|inf|infinity)))\s*$")
DECIMALS = 6  # so many at least in each coordinate that a program writes


def _count(line: str) -> int:
    """The number of atoms a line says, 0 when it says none."""
    try:
        return max(int(line), 0)
    except ValueError:
        return 0


def _energy(comment: str) -> float | None:
    """The energy a comment ends in, NaN when it has none; None when it is no finite number."""
    found = ENERGY.search(comment)
    if found is None:
        return math.nan
    energy = float(found[1])
    return energy if math.isfinite(energy) else None


def _places(rows: list[list[str]], count: int) -> np.ndarray | None:
    """The positions in the atoms' lines, split; None unless they are count whole ones, all of finite numbers."""
    if len(rows) != count or any(len(row) < 4 for row in rows):
        return None
    try:
        places = np.array([[float(x) for x in row[1:4]] for row in rows])
    except ValueError:
        return None
    return places if np.isfinite(places).all() else None


def _shortened(rows: list[list[str]]) -> bool:
    """Whether the last number of a geometry has fewer decimals than all its others, which have the same, DECIMALS or
    more, as programs write them: those typed by hand may have any. An exponent is no decimals: 1.0E-05 has one."""
    *others, last = [len(re.split("[eE]", x)[0].partition(".")[2]) for row in rows for x in row[1:4]]
    return len(set(others)) == 1 and others[0] >= DECIMALS and last < others[0]


def read_xyz(path: str | Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The atomic numbers (n,), the positions (geometries, n, 3) in Å and each geometry's energy in hartree, NaN for one
    without. OrbitalFileError, beginning with the path, for a file without geometries, one of which is not whole or is
    of other atoms than the first, or with an unknown symbol."""
    def refused(why: str) -> OrbitalFileError:
        return OrbitalFileError(f"{path}: {why}")

    text = Path(path).read_text(encoding="utf-8-sig", errors="replace")
    lines = text.rstrip().split("\n")
    if not _count(lines[0]):
        raise refused("no geometries: not an XYZ file")
    first: list[int] = []
    positions, energies = [], []
    at = 0
    while at < len(lines):
        k, count = len(positions) + 1, _count(lines[at])
        rows = [line.split(None, 4) for line in lines[at + 2:at + 2 + count]]
        places = _places(rows, count) if count else None
        energy = _energy(lines[at + 1]) if places is not None else None
        at += 2 + count
        # A file that ends right after a number may end inside it.
        ends_in_a_number = at >= len(lines) and not text[-1].isspace() and bool(rows) and len(rows[-1]) == 4
        if places is None or energy is None or (ends_in_a_number and _shortened(rows)):
            raise refused(f"geometry {k} is not whole: the file is cut or damaged")
        numbers = [elements.NUMBER.get(row[0].upper(), 0) for row in rows]
        if 0 in numbers:  # X, of no element, too
            raise refused(f"geometry {k}: an atom of unknown symbol {rows[numbers.index(0)][0]!r}")
        first = first or numbers
        if numbers != first:
            raise refused(f"geometry {k} is of other atoms than the first")
        positions.append(places)
        energies.append(energy)
    return np.array(first, dtype=np.uint8), np.array(positions), np.array(energies)
