"""Molecular orbitals from Gaussian's formatted checkpoints (.fchk, .fch), as the Wavefunction of orbitals.py.

The file is two lines of title, then fields: a name in columns 1-40, a type in column 44 and either a value or `N=` and
a count, whose values follow, so many a line. Only the fields the orbitals and an optimization's steps need are kept: a
file holds tens of megabytes of others, passed over by their number of lines."""
from __future__ import annotations

import re
from collections import deque
from itertools import islice
from pathlib import Path
from typing import BinaryIO, Callable

import numpy as np

from .. import elements
from .orbitals import _CARTESIAN, Orbital, OrbitalFileError, Shell, Steps, Wavefunction

ATOMS, FUNCTIONS, NUMBERS, POSITIONS = ("Number of atoms", "Number of basis functions", "Atomic numbers",
                                        "Current cartesian coordinates")
TYPES, PRIMITIVES, CENTRES = "Shell types", "Number of primitives per shell", "Shell to atom map"
EXPONENTS, WEIGHTS, P_WEIGHTS = ("Primitive exponents", "Contraction coefficients",
                                 "P(S=P) Contraction coefficients")
ELECTRONS = {"Alpha": "Number of alpha electrons", "Beta": "Number of beta electrons"}
ENERGIES = {"Alpha": "Alpha Orbital Energies", "Beta": "Beta Orbital Energies"}
COEFFICIENTS = {"Alpha": "Alpha MO coefficients", "Beta": "Beta MO coefficients"}
PER_GEOMETRY = "Optimization Num results per geometry"
NEEDED = {ATOMS, FUNCTIONS, NUMBERS, POSITIONS, TYPES, PRIMITIVES, CENTRES, EXPONENTS, WEIGHTS, P_WEIGHTS,
          *ELECTRONS.values(), *ENERGIES.values(), *COEFFICIENTS.values(), PER_GEOMETRY}
# The geometries of an optimization and their results, needed too; a relaxed scan has several points, one after another.
GEOMETRIES, RESULTS = "Opt point {:7d} Geometries", "Opt point {:7d} Results for each geome"
OPT_POINT = re.compile(r"Opt point [ \d]{7} (Geometries|Results for each geome)")
SAME = 1e-4  # bohr: a geometry whose coordinates are all this near another's is the same

HEADER = re.compile(rb"(\S.{39}) {3}([IRCLH])(.*)")
COUNT = re.compile(rb"\s+N= *(\d{1,12})\s*")
PER_LINE = {b"I": 6, b"R": 5, b"C": 5, b"L": 72, b"H": 9}  # values
WIDTH = {b"I": 12, b"R": 16}  # characters of a number
NO_E = re.compile(rb"(\.\d+)([+-]\d{3})(?!\d)")  # 1.23456789-100: Fortran drops the E before three figures

# The functions of a Cartesian g in the file's order. Those of every other shell are in Molden's.
_G = [tuple(powers.count(axis) for axis in "xyz") for powers in
      "zzzz yzzz yyzz yyyz yyyy xzzz xyzz xyyz xyyy xxzz xxyz xxyy xxxz xxxy xxxx".split()]


def _needed(name: str) -> bool:
    return name in NEEDED or OPT_POINT.fullmatch(name) is not None


class _Checkpoint:
    """The needed fields of a file, each read as numbers when asked for. What it refuses is an OrbitalFileError that
    begins with the path."""

    def __init__(self, path: str | Path) -> None:
        self.path = path
        self.fields: dict[str, tuple[bytes, int | None, bytes]] = {}  # type, count (None: unreadable), text
        with open(path, "rb") as file:
            deque(islice(file, 2), maxlen=0)
            line = next(file, b"")
            while line:
                header, line = HEADER.match(line), b""
                if header is not None:
                    name, kind, rest = header[1].decode("latin-1").rstrip(), header[2], header[3]
                    if b"N=" in rest:
                        line = self._values(file, name, kind, COUNT.fullmatch(rest))
                    elif _needed(name):
                        self.fields[name] = kind, 1, rest + b"\n"
                line = line or next(file, b"")

    def _values(self, file: BinaryIO, name: str, kind: bytes, count: re.Match | None) -> bytes:
        """Reads the lines of a field's values, kept when it is needed. The header of the next field when it comes where
        numbers should be, as lines are missing (a text may look like a header), else nothing."""
        lines = 0 if count is None else -(-int(count[1]) // PER_LINE[kind])
        needed, numeric, kept, found = _needed(name), kind in WIDTH, [], b""
        for line in islice(file, lines):
            if numeric and line[0] > 32 and HEADER.match(line):  # 32, a space: lines of numbers begin with one
                found = line
                break
            if needed:
                kept.append(line)
        if needed:
            self.fields[name] = kind, None if count is None else int(count[1]), b"".join(kept)
        return found

    def refused(self, why: str) -> OrbitalFileError:
        return OrbitalFileError(f"{self.path}: {why}")

    def damaged(self, name: str, why: str) -> OrbitalFileError:
        return self.refused(f"{name}: {why}: the file is cut or damaged")

    def words(self, name: str) -> list[bytes]:
        """The values of a field as written, as many as its count."""
        kind, count, text = self.fields[name]
        words = text.split()
        if not text.endswith(b"\n") and len(text.rpartition(b"\n")[2].rstrip()) % WIDTH.get(kind, 1):
            words = words[:-1]  # the file ends inside its last number
        if len(words) != count:
            raise self.damaged(name, f"{len(words)} values, not {count}")
        return words

    def _numbers(self, name: str, convert: Callable, expected: int | None) -> list:
        if name not in self.fields:
            raise self.damaged(name, "missing")
        _, count, text = self.fields[name]
        if not count:
            raise self.damaged(name, "no count of its values" if count is None else "no values")
        words = self.words(name)
        try:
            try:
                numbers = list(map(convert, words))
            except ValueError:
                numbers = list(map(convert, NO_E.sub(rb"\1E\2", text).split()))
        except ValueError:
            raise self.damaged(name, "not all its values are numbers") from None
        if expected is not None and count != expected:
            raise self.damaged(name, f"{count} values where the other fields ask for {expected}")
        return numbers

    def integers(self, name: str, expected: int | None = None, least: int | None = 0,
                 most: int | None = None) -> list[int]:
        """The whole numbers of a field, as many as expected and each from least to most, but for what is None."""
        numbers = self._numbers(name, int, expected)
        for number in (min(numbers), max(numbers)):
            if (least is not None and number < least) or (most is not None and number > most):
                raise self.damaged(name, f"{number} is out of range")
        return numbers

    def reals(self, name: str, expected: int | None = None) -> np.ndarray:
        """The numbers of a field, as many as expected, when given."""
        numbers = np.array(self._numbers(name, float, expected), dtype=np.float64)
        if not np.isfinite(numbers).all():
            raise self.damaged(name, "not all its values are numbers")
        return numbers


def _basis(checkpoint: _Checkpoint, atoms: int) -> tuple[list[Shell], list[int]]:
    """The shells, an sp one as an s and a p, and where the file has each of their functions, which orbitals.py takes in
    Molden's order."""
    types = checkpoint.integers(TYPES, least=None)
    for kind in types:
        if abs(kind) > 4:
            raise checkpoint.refused(f"a shell of type {kind}: shells past g (4 and -4) are not supported")
    lengths = checkpoint.integers(PRIMITIVES, len(types), least=1)
    centres = checkpoint.integers(CENTRES, len(types), least=1, most=atoms)
    exponents = checkpoint.reals(EXPONENTS, sum(lengths))
    if exponents.min() <= 0:
        raise checkpoint.damaged(EXPONENTS, "not all its values are above 0")
    weights = checkpoint.reals(WEIGHTS, sum(lengths))
    p_weights = checkpoint.reals(P_WEIGHTS, sum(lengths)) if -1 in types else weights
    shells, order, start = [], [], 0
    for kind, length, centre in zip(types, lengths, centres):
        own = slice(start, start + length)
        start += length
        for l in (0, 1) if kind == -1 else (abs(kind),):
            spherical = kind < -1
            of_l = p_weights if kind == -1 and l == 1 else weights
            shells.append(Shell(centre - 1, l, exponents[own], of_l[own], spherical))
            first, functions = len(order), 2 * l + 1 if spherical else (l + 1) * (l + 2) // 2
            places = [_G.index(powers) for powers in _CARTESIAN[4]] if kind == 4 else range(functions)
            order += [first + place for place in places]
    return shells, order


def _orbitals(checkpoint: _Checkpoint, order: list[int]) -> list[Orbital]:
    """The alpha orbitals, then the beta ones when the file has them; the alpha ones alone hold the electrons of both
    spins."""
    electrons = {spin: checkpoint.integers(name, 1)[0] for spin, name in ELECTRONS.items()}
    unrestricted = ENERGIES["Beta"] in checkpoint.fields or COEFFICIENTS["Beta"] in checkpoint.fields
    orbitals = []
    for spin in ("Alpha", "Beta") if unrestricted else ("Alpha",):
        energies = checkpoint.reals(ENERGIES[spin])
        rows = checkpoint.reals(COEFFICIENTS[spin], len(energies) * len(order)).reshape(-1, len(order))[:, order]
        holding = [electrons[spin]] if unrestricted else list(electrons.values())
        orbitals += [Orbital(str(k + 1), float(energy), float(sum(k < n for n in holding)), spin, row)
                     for k, (energy, row) in enumerate(zip(energies, rows))]
    return orbitals


def _steps(checkpoint: _Checkpoint, positions: np.ndarray) -> Steps | None:
    """The geometries of the optimization, point after point, each with its energy, the first of its results; None when
    there are not two, or the last is not the orbitals' (positions): an optimization that ends elsewhere."""
    geometries, energies, point = [], [], 0
    if PER_GEOMETRY in checkpoint.fields:
        checkpoint.integers(PER_GEOMETRY, 1)  # refused when the file is cut there, before any geometry
    while True:
        point += 1
        names = GEOMETRIES.format(point), RESULTS.format(point)
        counts = [checkpoint.fields[name][1] for name in names if name in checkpoint.fields]
        if not counts:
            break
        if counts == [0, 0]:  # a point without geometries
            continue
        if names[0] not in checkpoint.fields:
            checkpoint.reals(names[1])  # the field cut is this one, when it is: the geometries come after it
        places = checkpoint.reals(names[0])
        if places.size % positions.size:
            raise checkpoint.damaged(names[0], f"{places.size} values, no whole number of geometries of "
                                               f"{positions.size}")
        geometries.append(places.reshape(-1, *positions.shape))
        each = checkpoint.integers(PER_GEOMETRY, 1, least=1)[0]
        energies.append(checkpoint.reals(names[1], each * len(geometries[-1]))[::each])
    if sum(map(len, energies)) < 2 or np.abs(geometries[-1][-1] - positions).max() > SAME:
        return None
    return Steps(np.concatenate(geometries), np.concatenate(energies))


def read_fchk(path: str | Path) -> Wavefunction:
    """The atoms, basis and orbitals of a formatted checkpoint, with the steps of an optimization that ends at them.
    OrbitalFileError, beginning with the path, for a file that is none, holds no orbitals, is cut or damaged, or has
    shells past g or atoms past radon."""
    checkpoint = _Checkpoint(path)
    if ATOMS not in checkpoint.fields:
        raise checkpoint.refused("not a formatted checkpoint")
    if COEFFICIENTS["Alpha"] not in checkpoint.fields:
        for name, (_, count, _) in checkpoint.fields.items():
            if count:
                checkpoint.words(name)  # refused naming it when the file is cut there, before the coefficients
        raise checkpoint.refused("no orbital coefficients: give the checkpoint of a calculation, formatted by "
                                 "Gaussian's formchk (some converters write .fchk files with force constants alone)")
    atoms = checkpoint.integers(ATOMS, 1, least=1)[0]
    numbers = checkpoint.integers(NUMBERS, atoms)
    if (heaviest := max(numbers)) >= len(elements.SYMBOLS):
        raise checkpoint.refused(f"an atom of atomic number {heaviest}: elements past radon (86) are not supported")
    positions = checkpoint.reals(POSITIONS, 3 * atoms).reshape(-1, 3)
    shells, order = _basis(checkpoint, atoms)
    if (functions := checkpoint.integers(FUNCTIONS, 1)[0]) != len(order):
        raise checkpoint.damaged(FUNCTIONS, f"{functions}, but the shells hold {len(order)}")
    return Wavefunction(np.array(numbers, dtype=np.uint8), positions, shells, _orbitals(checkpoint, order),
                        title=Path(path).stem, steps=_steps(checkpoint, positions))
