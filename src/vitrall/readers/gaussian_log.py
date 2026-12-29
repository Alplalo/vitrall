"""The geometries of an output of Gaussian (.log, .out), each with its energy: the steps of its optimization, scan or path.
An output has no orbitals: they are in the checkpoint (fchk.py).

A geometry is a table, `Input orientation:` (or `Z-Matrix orientation:`) or `Standard orientation:`, often one of each;
its energy, the last one said before the next geometry. An output is one job or more, one after another, and the route
of each, its first line that begins with ` #`, says whether it moves the atoms: of one that does, every geometry is a
step; of any other, the first alone (a frequency job may move each atom in turn). The table that repeats the last step,
at the end of an optimization or as the next job begins, is no step. A step whose last energy is of another kind than
that of the step before it in its job (an SCF energy, after one of MP2) was not finished: it is given none.

Outputs have hundreds of MB: MARKS goes over the text once, and of the rest only the tables are read."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .. import elements
from .orbitals import OrbitalFileError

HEAD = 4096  # the characters at the beginning that say which program wrote the file
GAUSSIAN, ORCA = "Gaussian System", "O   R   C   A"
SAME = 1e-4  # Å: a geometry whose atoms are all this near those of another is that one
STANDARD = "Standard"
TITLES = ("Input", "Z-Matrix", STANDARD)  # of the tables, the one a geometry is read from first
MOVING = {"opt", "fopt", "popt", "scan", "irc", "ircmax", "bomd", "admp"}  # the keywords of a job that moves the atoms

# What is looked for, each at the beginning of a line. An energy has something after it: the end of the file may cut one.
# The name of its pattern is its kind.
MARKS = re.compile(r"""\n\ *(?:
    (?P<title>Input|Z-Matrix|Standard)\ orientation:
  | SCF\ Done:\ *E\([^\n=]*=\ *(?P<scf>\S+)(?=\s)
  | E2[^\n=]*=\ *\S+\ +E[^\n=]*=\ *(?P<second>\S+)(?=\s)                # MP2, a double hybrid
  | ONIOM:\ extrapolated\ energy\ *=\ *(?P<oniom>\S+)(?=\s)
  | (?P<unread>Total\ Energy,\ *E\( | D?E\((?:CI|Corr\)|CORR\)) | CCSD\(T\)\ *=)  # of a method whose energy is not read
  | (?P<job>Entering\ Link\ 1(?!\d) | Link1:\ +Proceeding\ to\ internal\ job\ step)
  | (?P<route>(?<=\n\ )\#)
)""", re.VERBOSE)
DASHES = re.compile(r"\n *-+ *(?![^\n])")
# After a table's title: a line of dashes, two of what each column is, and the same dashes, which also end the table.
HEADING = re.compile(r"[^\n]*\n( *-+)[^\n]*\n[^\n]*\n[^\n]*\n\1[^\n]*\n")
# Centre, atomic number, type, x, y, z: the last three may touch.
ROW = re.compile(r"^ *\d+ +(-?\d+) +-?\d+ *(-?\d+\.\d+) *(-?\d+\.\d+) *(-?\d+\.\d+) *$", re.MULTILINE)
GROUPED = re.compile(r"\s*=?\s*\([^()]*\)")  # the options of a keyword: Opt=(CalcFC,Tight), 6-31G(d)
OPTION = re.compile(r"\s*=\s*[^\s,/]*")  # its only one: Stable=Opt


@dataclass
class _Geometry:
    alone: bool  # the first of a job that moves nothing
    before: str | None  # the kind of the energy of the one before it in its job, None without
    tables: dict[str, tuple[np.ndarray, np.ndarray]] = field(default_factory=dict)  # by title: atomic numbers, places
    energy: float = math.nan  # the last one said
    kind: str | None = None  # of that energy, though it be one that is not read; None when none was said

    @property
    def finished(self) -> bool:
        """Whether its last energy may be that of the job's method: it is of the kind of the one before."""
        return None in (self.kind, self.before) or self.kind == self.before


def _route(text: str, at: int) -> str:
    """The route that begins at the `#` there. Its lines, up to the dashes, are cut at 70 characters, inside a word too."""
    end = DASHES.search(text, at)
    return re.sub(r"\n ?", "", text[at:end.start() if end else len(text)])


def _moves(route: str) -> bool:
    """Whether a job of this route moves the atoms: one of MOVING among its keywords, not among their options."""
    while (bare := GROUPED.sub("", route)) != route:  # the innermost parentheses first
        route = bare
    return not MOVING.isdisjoint(re.split(r"[\s,/]+", OPTION.sub("", route).lower().lstrip("#")))


def _table(text: str, at: int) -> tuple[np.ndarray, np.ndarray] | None:
    """The atomic numbers and the positions (Å) in the table whose title ends there, without ghosts and dummies; None for
    one that is not whole, or without atoms."""
    heading = HEADING.match(text, at)
    if heading is None:
        return None
    first = heading.end()
    end = text.find(f"\n{heading[1]}", first - 1)
    rows = ROW.findall(text, first, end) if end > first else []
    if not rows or len(rows) != text.count("\n", first, end) + 1:
        return None
    table = np.array(rows, dtype=float)
    table = table[table[:, 0] > 0]
    return (table[:, 0].astype(int), table[:, 1:]) if len(table) else None


def _energy(said: str) -> float:
    """An energy as Gaussian writes it, -0.32105D+04 too; NaN when it is no finite number."""
    try:
        energy = float(said.upper().replace("D", "E"))
    except ValueError:
        return math.nan
    return energy if math.isfinite(energy) else math.nan


def _geometries(text: str) -> list[_Geometry]:
    """The geometries of every job, in order: all those of one that moves the atoms, the first of any other."""
    found: list[_Geometry] = []
    here: _Geometry | None = None  # the one the next energy is of
    said: str | None = None  # the kind of the last energy of a geometry of the job
    routed = moves = closed = False  # of the job: its route was read, it moves the atoms, nothing more of it is wanted
    for mark in MARKS.finditer(text):
        kind = mark.lastgroup
        if kind == "job":
            here, said, routed, moves, closed = None, None, False, False, False
        elif kind == "route":
            if not routed:
                routed, moves = True, _moves(_route(text, mark.start("route")))
        elif closed:
            continue
        elif kind == "title":
            title = mark["title"]
            if here is not None and (here.kind or title in here.tables):  # another geometry begins
                here, closed = None, not moves
            table = None if closed else _table(text, mark.end())
            if table is None:
                continue
            if here is None:
                here = _Geometry(alone=not moves, before=said)
                found.append(here)
            here.tables[title] = table
        elif here is not None:
            here.energy, here.kind = math.nan if kind == "unread" else _energy(mark[kind]), kind
            said = kind
    return found


def laid_over(places: np.ndarray, before: np.ndarray) -> np.ndarray:
    """The places (n, 3) turned and moved, never mirrored, to lie over those before: by least squares (Kabsch)."""
    here, there = places.mean(axis=0), before.mean(axis=0)
    u, _, vt = np.linalg.svd((places - here).T @ (before - there))
    u[:, -1] *= np.sign(np.linalg.det(u) * np.linalg.det(vt))
    return (places - here) @ u @ vt + there


def read_log(path: str | Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The atomic numbers (n,), the positions (geometries, n, 3) in Å and each geometry's energy in hartree, NaN for one
    without: the steps of the calculation. They are in the orientation of its input when the output has it for every
    geometry; else each is laid over the one before, the standard orientation being another at each step.
    OrbitalFileError, beginning with the path, for what cannot be read, is no output of Gaussian, has no geometry, is of
    several molecules or has atoms past radon."""
    def refused(why: str) -> OrbitalFileError:
        return OrbitalFileError(f"{path}: {why}")

    try:
        with open(path, encoding="latin-1") as file:  # its lines end in \n here, those of Windows too
            head = file.read(HEAD)
            if GAUSSIAN not in head:
                raise refused("an output of ORCA: open its .gbw, or the _trj.xyz of its geometries" if ORCA in head
                              else "not an output of Gaussian")
            text = "".join(("\n", head, file.read()))  # every line after a line break, the first too
    except OSError as e:
        raise refused(e.strerror or str(e)) from None
    found = _geometries(text)
    if not found:
        raise refused("no geometry: the calculation ended before its first one")
    tables = [table for geometry in found for table in geometry.tables.values()]
    numbers = tables[0][0]
    if any(not np.array_equal(others, numbers) for others, _ in tables):
        raise refused("its geometries are not all of the same atoms")
    if (heaviest := numbers.max()) >= len(elements.SYMBOLS):
        raise refused(f"an atom of atomic number {heaviest}: elements past radon (86) are not supported")
    as_given = all(geometry.tables.keys() - {STANDARD} for geometry in found)
    steps: list[np.ndarray] = []
    energies: list[float] = []
    for geometry in found:
        places = next(geometry.tables[title][1] for title in TITLES if title in geometry.tables)
        if steps:
            if not as_given:
                places = laid_over(places, steps[-1])
            again = np.linalg.norm(places - steps[-1], axis=1).max() <= SAME
            if again and (geometry.alone or math.isnan(geometry.energy)):
                continue
        steps.append(places)
        energies.append(geometry.energy if geometry.finished else math.nan)
    return numbers.astype(np.uint8), np.array(steps), np.array(energies)
