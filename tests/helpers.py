"""Small writers for test inputs, classic NetCDF files and Amber topologies, a port nobody listens on, a molecule given its
hydrogens, and the rule of the atom between two that a metal holds, worked out plainly."""
from __future__ import annotations

import socket
import struct
import sys
import unittest
from pathlib import Path

import numpy as np

from vitrall.elements import METALS

_NC_TYPE = {np.dtype(">i1"): 1, np.dtype(">i2"): 3, np.dtype(">i4"): 4, np.dtype(">f4"): 5, np.dtype(">f8"): 6}


def with_hydrogens(elements: str, bonds, count: str) -> tuple[str, list[tuple[int, int]]]:
    """A molecule, "C O O C" and its bonds, with so many hydrogens on each atom, "0103", all after its own."""
    on = [i for i, n in enumerate(count) for _ in range(int(n))]
    first = len(elements.split())
    return elements + " H" * len(on), [*bonds, *((i, first + k) for k, i in enumerate(on))]


def _pad(raw: bytes) -> bytes:
    return raw + b"\0" * ((-len(raw)) % 4)


def _name(text: str) -> bytes:
    raw = text.encode()
    return struct.pack(">i", len(raw)) + _pad(raw)


def _attributes(attrs: dict) -> bytes:
    if not attrs:
        return struct.pack(">ii", 0, 0)
    out = struct.pack(">ii", 0x0C, len(attrs))
    for key, value in attrs.items():
        if isinstance(value, str):
            raw = value.encode()
            out += _name(key) + struct.pack(">ii", 2, len(raw)) + _pad(raw)
        else:
            array = np.atleast_1d(np.asarray(value, dtype=">f8"))
            out += _name(key) + struct.pack(">ii", 6, array.size) + _pad(array.tobytes())
    return out


def write_netcdf(path: Path, dimensions: dict[str, int], variables: dict, records: int = 0,
                 attributes: dict | None = None, version: int = 2) -> None:
    """dimensions: name -> length (0 for the record dimension); variables: name -> (dims, array, attrs).

    A record variable's array has the records as its first axis.
    """
    names = list(dimensions)
    order = list(variables)
    offset_size = 8 if version == 2 else 4

    def header(begins: dict[str, int]) -> bytes:
        out = b"CDF" + bytes([version]) + struct.pack(">i", records)
        out += struct.pack(">ii", 0x0A, len(names))
        for name in names:
            out += _name(name) + struct.pack(">i", dimensions[name])
        out += _attributes(attributes or {})
        out += struct.pack(">ii", 0x0B, len(order))
        for name in order:
            dims, array, attrs = variables[name]
            array = np.asarray(array)
            is_record = dims and dimensions[dims[0]] == 0
            one = array[0] if is_record else array
            vsize = one.nbytes + (-one.nbytes) % 4
            out += _name(name) + struct.pack(">i", len(dims)) + b"".join(struct.pack(">i", names.index(d)) for d in dims)
            out += _attributes(attrs) + struct.pack(">ii", _NC_TYPE[array.dtype], vsize)
            out += struct.pack(">q" if offset_size == 8 else ">i", begins.get(name, 0))
        return out

    size = len(header({}))
    begins, at = {}, size
    fixed = [n for n in order if not (variables[n][0] and dimensions[variables[n][0][0]] == 0)]
    record = [n for n in order if n not in fixed]
    for name in fixed:
        begins[name] = at
        at += len(_pad(np.asarray(variables[name][1]).tobytes()))
    for name in record:
        begins[name] = at
        at += len(_pad(np.asarray(variables[name][1])[0].tobytes())) if len(record) > 1 else \
            np.asarray(variables[name][1])[0].nbytes
    body = header(begins)
    for name in fixed:
        body += _pad(np.asarray(variables[name][1]).tobytes())
    for r in range(records):
        for name in record:
            chunk = np.asarray(variables[name][1])[r:r + 1].tobytes()  # a slice keeps the byte order
            body += _pad(chunk) if len(record) > 1 else chunk
    Path(path).write_bytes(body)


def write_trajectory(path: Path, frames: np.ndarray, times=None, box=None, version: int = 2) -> None:
    """An Amber NetCDF trajectory: frames (k, n, 3) Å; times (k,) ps and box (k, 6) when given."""
    frames = np.asarray(frames, dtype=">f4")
    k, n = frames.shape[:2]
    dimensions = {"frame": 0, "spatial": 3, "atom": n}
    variables = {}
    if times is not None:
        variables["time"] = (["frame"], np.asarray(times, dtype=">f4"), {"units": "picosecond"})
    variables["coordinates"] = (["frame", "atom", "spatial"], frames, {"units": "angstrom"})
    if box is not None:
        box = np.asarray(box, dtype=">f8").reshape(k, 6)
        dimensions.update({"cell_spatial": 3, "cell_angular": 3})
        variables["cell_lengths"] = (["frame", "cell_spatial"], box[:, :3].copy(), {"units": "angstrom"})
        variables["cell_angles"] = (["frame", "cell_angular"], box[:, 3:].copy(), {"units": "degree"})
    write_netcdf(path, dimensions, variables, records=k,
                 attributes={"Conventions": "AMBER", "ConventionVersion": "1.0"}, version=version)


def _section(flag: str, fmt: str, values, per_line: int, width: int, kind: str) -> str:
    def field(v):
        if kind == "a":
            return f"{v:<{width}s}"
        if kind == "I":
            return f"{int(v):>{width}d}"
        return f"{float(v):>{width}.8E}"

    cells = [field(v) for v in values]
    lines = ["".join(cells[i:i + per_line]) for i in range(0, len(cells), per_line)] or [""]
    return f"%FLAG {flag}\n%FORMAT({fmt})\n" + "\n".join(lines) + "\n"


def write_parm7(path: Path, atoms: list[tuple[str, int, float, float]], residues: list[tuple[str, int]],
                bonds_h: list[tuple[int, int]], bonds: list[tuple[int, int]], with_numbers: bool = True) -> None:
    """atoms: (name, atomic number, mass, charge e); residues: (label, first atom, 0-based)."""
    natom, nres = len(atoms), len(residues)
    # NATOM, NTYPES, NBONH, MBONA, NTHETH, MTHETA, NPHIH, MPHIA, NHPARM, NPARM, NNB, NRES, ...
    pointers = [natom, 0, len(bonds_h), len(bonds), 0, 0, 0, 0, 0, 0, 0, nres] + [0] * 19
    text = "%VERSION  VERSION_STAMP = V0001.000  DATE = 01/01/26  00:00:00\n"
    text += _section("TITLE", "20a4", ["test system"], 20, 4, "a").replace("test system", "test system ")
    # POINTERS with a blank tail line, as some writers leave.
    text += _section("POINTERS", "10I8", pointers, 10, 8, "I") + "        \n"
    text += _section("ATOM_NAME", "20a4", [a[0] for a in atoms], 20, 4, "a")
    text += _section("CHARGE", "5E16.8", [a[3] * 18.2223 for a in atoms], 5, 16, "E")
    if with_numbers:
        text += _section("ATOMIC_NUMBER", "10I8", [a[1] for a in atoms], 10, 8, "I")
    text += _section("MASS", "5E16.8", [a[2] for a in atoms], 5, 16, "E")
    text += _section("RESIDUE_LABEL", "20a4", [r[0] for r in residues], 20, 4, "a")
    text += _section("RESIDUE_POINTER", "10I8", [r[1] + 1 for r in residues], 10, 8, "I")
    text += _section("BONDS_INC_HYDROGEN", "10I8", [v for i, j in bonds_h for v in (3 * i, 3 * j, 1)], 10, 8, "I")
    text += _section("BONDS_WITHOUT_HYDROGEN", "10I8", [v for i, j in bonds for v in (3 * i, 3 * j, 2)], 10, 8, "I")
    # A flag Vitrall never reads, in a format it does not parse: it must not get in the way.
    text += "%FLAG IPOL\n%FORMAT(i2,a78)\n 0\n"
    Path(path).write_text(text)


def write_rst7(path: Path, xyz: np.ndarray, box: list[float] | None = None) -> None:
    values = list(np.asarray(xyz, dtype=float).reshape(-1)) + (box or [])
    cells = [f"{v:12.7f}" for v in values]
    lines = ["".join(cells[i:i + 6]) for i in range(0, len(cells), 6)]
    Path(path).write_text(f"test\n{len(xyz):6d}\n" + "\n".join(lines) + "\n")


def between_held_plainly(z: np.ndarray, d: np.ndarray, near: np.ndarray) -> np.ndarray:
    """(n, n) bool: the pairs of a metal and the atom between two it holds, worked out one by one. d holds the distances
    of all the atoms to all, near whether each two are bonded (either half of it, or both)."""
    near = (near | near.T) & ~np.eye(len(z), dtype=bool)
    beside = ~METALS[z] & (z != 1) & (z != 6)
    out = np.zeros_like(near)
    for m in np.flatnonzero(METALS[z]):
        for x in np.flatnonzero(near[m] & ~METALS[z]):
            two = near[m] & near[x] & beside & (z != z[x]) & (d[m] < d[m, x])
            out[m, x] = out[x, m] = np.count_nonzero(two) >= 2
    return out


# A water, a sodium ion, and a small ligand: enough to check names, elements, bonds and categories.
ATOMS = [("O", 8, 16.0, -0.834), ("H1", 1, 1.008, 0.417), ("H2", 1, 1.008, 0.417), ("Na+", 11, 22.99, 1.0),
         ("C1", 6, 12.01, -0.1), ("CL1", 17, 35.45, 0.1)]
RESIDUES = [("WAT", 0), ("Na+", 3), ("LIG", 4)]
BONDS_H = [(0, 1), (0, 2)]
BONDS = [(4, 5)]
XYZ = np.array([[0.0, 0.0, 0.1173], [0.0, 0.7572, -0.4692], [0.0, -0.7572, -0.4692], [3.0, 0.0, 0.0],
                [-3.0, 0.0, 0.0], [-4.77, 0.0, 0.0]])


def free_port(test: unittest.TestCase) -> int:
    """A port on 127.0.0.1 that nothing listens on: bound by a socket that does not listen, and kept so until the
    test's cleanup, so that no other process can take it meanwhile; let go at once on macOS, where a connection to
    such a socket is not refused but times out."""
    probe = socket.socket()
    test.addCleanup(probe.close)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    if sys.platform == "darwin":
        probe.close()
    return port
