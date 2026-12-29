"""Molecular orbitals from ORCA 6's binary files (.gbw), as the Wavefunction of orbitals.py.

ORCA does not describe the format: this layout was worked out from its files, and agrees with the overlap and the
energies ORCA itself gives. Little-endian. At 0, int64s: the two MARKS, one of no use, then the places in bytes of the
title, the atoms, the basis and the orbitals.
  Atoms: int32 their number, then an ATOM each.
  Basis: int32 6, int32 the number of atoms, then of each atom int32 its index and int32 its shells, a SHELL each.
  Orbitals: int32 the number of sets (two in an open shell: alpha, beta), int32 the number of functions n, an int32 of
  no use, then of each set float64s: n x n coefficients (by function, then by orbital), n occupations, n energies
  (hartree) and n of no use.
Each part ends where the next one in the file begins, whichever it is, or at the end of the file. The file of the MM part
of a run has no basis: it begins with -1, or its place and the orbitals' are both 0.

The file holds one geometry, the orbitals'. Those an optimization went through are in its NAME_trj.xyz (steps_of)."""
from __future__ import annotations

import math
import os
from functools import partial
from pathlib import Path
from typing import BinaryIO

import numpy as np

from .. import elements
from .orbitals import BOHR, Orbital, OrbitalFileError, Shell, Steps, Wavefunction, orca_signs, without_norms
from .xyz import read_xyz

MARKS = [-1, 149839]  # the second is ORCA 6's
HEAD = 16  # bytes of the marks
HEADER = 56  # bytes of the marks and the places: every part comes after them
PARTS = "the title", "the atoms", "the basis", "the orbitals"  # in the order of their places
SAME = 1e-4  # Å: a geometry whose coordinates are all this near another's is the same
BASIS, NO_BASIS = 6, -1  # how the basis begins, and how it does in a file without one
PRIMITIVES = 37  # room for so many in each shell
ATOM = np.dtype([("position", "<f8", 3), ("unused", "<f8", 2), ("mass", "<f8"), ("number", "<i4"), ("last", "<i4")])
SHELL = np.dtype([("l", "<i4"), ("first", "<i4"), ("primitives", "<i4"), ("unused", "<i4"),
                  ("exponents", "<f8", PRIMITIVES), ("coefficients", "<f8", PRIMITIVES)])
LETTERS = "spdfghiklmn"  # of each l

# Of the functions of a shell in the order of orbitals.py: the place of each among ORCA's (p: z, x, y). Their signs are
# orbitals.orca_signs'.
PLACES = {0: [0], 1: [1, 2, 0], 2: [0, 1, 2, 3, 4], 3: [0, 1, 2, 3, 4, 5, 6]}


def _refused(path: str | Path, why: str) -> OrbitalFileError:
    return OrbitalFileError(f"{path}: {why}")


class _Part:
    """A part of the file, read in order from its place and never past its end, the place of the next part (infinity
    for the last). What it refuses is an OrbitalFileError that begins with the path."""

    def __init__(self, path: str | Path, file: BinaryIO, name: str, at: int, end: float) -> None:
        self.path, self.file, self.name, self.at, self.end = path, file, name, at, end

    def damaged(self, why: str) -> OrbitalFileError:
        return _refused(self.path, f"{self.name}: {why}: the file is cut or damaged")

    def take(self, kind: str | np.dtype, count: int) -> np.ndarray:
        """The next count values of that type, all of them in the file."""
        end = self.at + count * np.dtype(kind).itemsize
        if not HEAD <= self.at <= end <= os.fstat(self.file.fileno()).st_size:
            raise self.damaged("not all of it is where it should be")
        if end > self.end:
            raise self.damaged("it goes past where the next part begins")
        self.file.seek(self.at)
        self.at = end
        values = np.fromfile(self.file, kind, count)
        if len(values) != count:  # the file was cut after its size was checked
            raise self.damaged("not all of it could be read")
        return values

    def integers(self, count: int) -> list[int]:
        return self.take("<i4", count).tolist()


def _atoms(part: _Part, expected: int) -> tuple[np.ndarray, np.ndarray]:
    """The atomic numbers and the positions (bohr) of the atoms, as many as the basis is of."""
    count, = part.integers(1)
    if count > expected >= 1:
        raise _refused(part.path, f"{count} atoms, and its basis is of {expected}: a QM/MM run with an active region, "
                                  "not supported because the file does not say which atoms the orbitals are of")
    if count != expected or count < 1:
        raise part.damaged(f"{count} atoms, and the basis is of {expected}")
    atoms = part.take(ATOM, count)
    if (lightest := atoms["number"].min()) < 1:
        raise part.damaged(f"an atom of atomic number {lightest}")
    if (heaviest := atoms["number"].max()) >= len(elements.SYMBOLS):
        raise _refused(part.path, f"an atom of atomic number {heaviest}: elements past radon (86) are not supported")
    if not np.isfinite(atoms["position"]).all():
        raise part.damaged("not all the coordinates are finite numbers")
    return atoms["number"].astype(np.uint8), atoms["position"].copy()


def _shells(part: _Part, atoms: int) -> tuple[list[Shell], list[int], list[int]]:
    """The shells, and of each of their functions, in the order of orbitals.py, its place in the file and its sign. The
    part has been read as far as its first atom."""
    shells, places, signs = [], [], []
    for atom in range(atoms):
        index, count = part.integers(2)
        if index != atom:
            raise part.damaged(f"atom {index} where atom {atom} is due")
        if count < 0:
            raise part.damaged(f"{count} shells in atom {atom}")
        for shell in part.take(SHELL, count):
            l, first, length = (int(shell[name]) for name in ("l", "first", "primitives"))
            if len(PLACES) <= l < len(LETTERS):
                raise _refused(part.path, f"a shell of type {LETTERS[l]} (l = {l}): shells past f are not supported in "
                                          "a .gbw")
            if l not in PLACES:
                raise part.damaged(f"a shell of l = {l}")
            if first != len(places):
                raise part.damaged(f"a shell whose first function is {first}, where {len(places)} is due")
            if not 1 <= length <= PRIMITIVES:
                raise part.damaged(f"a shell of {length} primitives")
            exponents, coefficients = shell["exponents"][:length].copy(), shell["coefficients"][:length].copy()
            if not (np.isfinite(exponents).all() and np.isfinite(coefficients).all() and exponents.min() > 0):
                raise part.damaged("not all the exponents and coefficients are finite numbers, the exponents above 0")
            # The file's coefficients carry the normalisation of each primitive, which a Shell adds itself.
            shells.append(Shell(atom, l, exponents, without_norms(l, exponents, coefficients), True))
            places += [first + place for place in PLACES[l]]
            signs += orca_signs(l)
    if not shells:
        raise part.damaged("no shells")
    return shells, places, signs


def _orbitals(part: _Part, places: list[int], signs: list[int]) -> list[Orbital]:
    """The orbitals of the one set, or the alpha ones and then the beta ones."""
    sets, n, _ = part.integers(3)
    if sets not in (1, 2):
        raise part.damaged(f"{sets} sets of orbitals, not 1 or 2")
    if n != len(places):
        raise part.damaged(f"of {n} functions, but the shells hold {len(places)}")
    orbitals = []
    for spin in ("Alpha", "Beta")[:sets]:
        coefficients = part.take("<f8", n * n).reshape(n, n)
        occupations, energies = part.take("<f8", n), part.take("<f8", n)
        part.take("<i8", n)  # of no use, but a whole file has them
        if not all(np.isfinite(numbers).all() for numbers in (coefficients, occupations, energies)):
            raise part.damaged("not all the coefficients, occupations and energies are finite numbers")
        rows = np.ascontiguousarray((coefficients[places] * np.array(signs)[:, None]).T)
        orbitals += [Orbital(str(k + 1), float(energy), float(occupation), spin, row)
                     for k, (energy, occupation, row) in enumerate(zip(energies, occupations, rows))]
    return orbitals


def read_gbw(path: str | Path) -> Wavefunction:
    """The atoms, basis and orbitals of a .gbw of ORCA 6. OrbitalFileError, beginning with the path, for a file that is
    none, has no basis, is cut or damaged, is of a QM/MM run with an active region, or has shells past f or atoms past
    radon."""
    with open(path, "rb") as file, np.errstate(all="ignore"):  # what overflows is no finite number, refused below
        if np.fromfile(file, "<i8", 2).tolist() != MARKS:
            raise _refused(path, "not a .gbw of ORCA 6; a Molden file, which ORCA's orca_2mkl makes of a .gbw "
                                 "(orca_2mkl NAME -molden), opens too")
        part = partial(_Part, path, file)
        _, *places = part("the places of its parts", HEAD, math.inf).take("<i8", 5).tolist()
        starts = [*sorted(places), math.inf]
        ends = [starts[starts.index(place) + 1] for place in places]  # two parts at one place: no room for either
        parts = list(map(part, PARTS, places, ends))
        size = os.fstat(file.fileno()).st_size
        _, atoms, basis, orbitals = parts
        without = basis.at == orbitals.at == 0
        for each in parts[:2] if without else parts:
            if not HEADER <= each.at <= size:
                where = "inside the header" if 0 <= each.at < HEADER else "outside the file"
                raise each.damaged(f"it begins at byte {each.at}, {where}")
        if without or (begins := basis.integers(1)[0]) == NO_BASIS:
            raise _refused(path, "no basis, as in the _MM.gbw of a QM/MM run: open the .gbw of its QM part")
        if begins != BASIS:
            raise basis.damaged(f"it begins with {begins}, not {BASIS}")
        numbers, positions = _atoms(atoms, basis.integers(1)[0])
        shells, order, signs = _shells(basis, len(numbers))
        found = _orbitals(orbitals, order, signs)
        try:
            wave = Wavefunction(numbers, positions, shells, found, title=Path(path).stem)
            whole = all(np.isfinite(weights).all() for _, _, weights, _ in wave.functions)
        except (ArithmeticError, ValueError):
            whole = False
        if not whole:  # coefficients all 0, or numbers too large or small to be of a basis
            raise basis.damaged("a shell that cannot be normalised")
        return wave


def steps_of(wave: Wavefunction, path: str | Path, given: bool = True) -> Steps | None:
    """The steps of the optimization that ends at these orbitals, from its _trj.xyz; None for a single geometry in all.
    When the file's last geometry is not the orbitals', the run was cut short, its .gbw a step ahead: theirs is one more
    step, without energy (NaN). OrbitalFileError, beginning with the path, for a file read_xyz refuses or of other
    atoms. One not `given`, only found beside the .gbw, may be of another run: None when its atoms or its last geometry
    are not the orbitals'."""
    numbers, places, energies = read_xyz(path)
    if not np.array_equal(numbers, wave.elements):
        if given:
            raise _refused(path, "its atoms are not those of the .gbw, the same elements in the same order: it is of "
                                 "another calculation")
        return None
    positions = places / BOHR
    if np.abs(places[-1] - wave.positions * BOHR).max() <= SAME:
        positions[-1] = wave.positions
    elif given:
        positions, energies = np.concatenate([positions, wave.positions[None]]), np.append(energies, np.nan)
    else:
        return None
    return Steps(positions, energies) if len(positions) > 1 else None
