"""Amber files the gates make themselves, from arrays: a topology of loose atoms and a NetCDF trajectory of any frames
and times. Written here, not with the tests' helpers."""
from __future__ import annotations

import struct
from pathlib import Path


def _section(flag: str, form: str, cells: list[str], per_line: int) -> str:
    lines = ["".join(cells[i:i + per_line]) for i in range(0, len(cells), per_line)] or [""]
    return f"%FLAG {flag}\n%FORMAT({form})\n" + "\n".join(lines) + "\n"


def write_topology(path: Path, atoms: list[tuple[str, int, float]], residue: str = "FRM",
                   starts: list[int] | None = None) -> None:
    """A parm7 of atoms (name, atomic number, mass) without bonds, each a residue of its own, or in residues that begin at
    the atoms `starts` (from 1)."""
    n, starts = len(atoms), starts or list(range(1, len(atoms) + 1))
    pointers = [n, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, len(starts)] + [0] * 19
    whole = lambda values: [f"{v:8d}" for v in values]  # noqa: E731
    real = lambda values: [f"{v:16.8E}" for v in values]  # noqa: E731
    path.write_text("%VERSION  VERSION_STAMP = V0001.000  DATE = 01/01/26  00:00:00\n"
                    + _section("TITLE", "20a4", ["made by the gate"], 20)
                    + _section("POINTERS", "10I8", whole(pointers), 10)
                    + _section("ATOM_NAME", "20a4", [f"{a[0]:<4}" for a in atoms], 20)
                    + _section("CHARGE", "5E16.8", real([0.0] * n), 5)
                    + _section("ATOMIC_NUMBER", "10I8", whole([a[1] for a in atoms]), 10)
                    + _section("MASS", "5E16.8", real([a[2] for a in atoms]), 5)
                    + _section("RESIDUE_LABEL", "20a4", [f"{residue:<4}"] * len(starts), 20)
                    + _section("RESIDUE_POINTER", "10I8", whole(starts), 10)
                    + _section("BONDS_INC_HYDROGEN", "10I8", [], 10)
                    + _section("BONDS_WITHOUT_HYDROGEN", "10I8", [], 10))


def _name(text: str) -> bytes:
    raw = text.encode()
    return struct.pack(">i", len(raw)) + raw + b"\0" * (-len(raw) % 4)


def _attributes(values: dict[str, str]) -> bytes:
    return struct.pack(">ii", 0x0C, len(values)) + b"".join(
        _name(k) + struct.pack(">i", 2) + _name(v) for k, v in values.items())


def write_trajectory(path: Path, frames, times, box=None, clock: str = "time", more: tuple[str, ...] = ()) -> None:
    """A CDF-2 trajectory as pmemd writes one: time, coordinates and, with a box, the cell, per frame. `frames` gives
    one (atoms, 3) array per time, in order: a long one need not fit in memory. `box` is the cell of all, or one each.
    Under another name than `time`, its clock is none a reader knows: a trajectory without times. `more` names what
    else is written of each atom (velocities, forces), as large as the coordinates and nothing a viewer reads."""
    import itertools

    import numpy as np

    frames = iter(frames)
    first = next(frames)
    n = len(first)
    dims = [("frame", 0), ("spatial", 3), ("atom", n), ("cell_spatial", 3), ("cell_angular", 3)]
    # (name, dimensions, nc type, bytes per record, units); all are record variables.
    variables = [(clock, (0,), 5, 4, "picosecond"), ("coordinates", (0, 2, 1), 5, n * 12, "angstrom")]
    if box is not None:
        variables += [("cell_lengths", (0, 3), 6, 24, "angstrom"), ("cell_angles", (0, 4), 6, 24, "degree")]

    variables += [(name, (0, 2, 1), 5, n * 12, "kcal/mol") for name in more]

    def header(begins: list[int]) -> bytes:
        out = b"CDF\x02" + struct.pack(">iii", len(times), 0x0A, len(dims))
        out += b"".join(_name(d) + struct.pack(">i", size) for d, size in dims)
        out += _attributes({"Conventions": "AMBER", "ConventionVersion": "1.0", "program": "vitrall gates"})
        out += struct.pack(">ii", 0x0B, len(variables))
        for (name, of, kind, size, units), begin in zip(variables, begins):
            out += _name(name) + struct.pack(f">i{len(of)}i", len(of), *of) + _attributes({"units": units})
            out += struct.pack(">iiq", kind, size, begin)
        return out

    start = len(header([0] * len(variables)))
    begins = list(itertools.accumulate([v[3] for v in variables[:-1]], initial=start))
    cells = iter(box) if np.ndim(box) == 2 else itertools.repeat(box)
    with path.open("wb") as f:
        f.write(header(begins))
        for time, frame in zip(times, itertools.chain([first], frames), strict=True):
            # An array, not a scalar: a numpy scalar is always native-endian, whatever astype says.
            f.write(np.asarray([time], dtype=">f4").tobytes() + np.asarray(frame).astype(">f4").tobytes())
            if box is not None:
                f.write(np.asarray(next(cells), dtype=">f8").tobytes())
            f.write(bytes(n * 12 * len(more)))
