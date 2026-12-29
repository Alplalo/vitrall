"""The binary scene the view loads: a JSON header and aligned typed arrays.

Layout: b"VTRL", uint32 version, uint32 header length, the UTF-8 JSON header padded
with spaces to a multiple of 16 bytes, then each array at the offset the header gives
(relative to the start of the buffer, a multiple of 16). All little-endian.
"""
from __future__ import annotations

import json
import struct

import numpy as np

from . import elements
from .model import CATEGORY_NAMES, Structure

VERSION = 2
_ALIGN = 16
_U2_LIMIT = 65535  # a table this long or shorter is indexed with u2, a longer one with u4


def _table(values: np.ndarray) -> tuple[list[str], np.ndarray]:
    """The distinct strings in order of first appearance, and each value's index into them (u2 or u4)."""
    values = np.asarray(values).astype(str).reshape(-1)
    if values.size == 0:
        return [], np.zeros(0, dtype="<u2")
    unique, first, inverse = np.unique(values, return_index=True, return_inverse=True)
    order = np.argsort(first, kind="stable")  # sorted position -> rank by first appearance
    rank = np.empty(order.size, dtype=np.int64)
    rank[order] = np.arange(order.size)
    dtype = "<u2" if order.size <= _U2_LIMIT else "<u4"
    return unique[order].tolist(), rank[inverse.reshape(-1)].astype(dtype)


def unplaced(positions: np.ndarray) -> int:
    """How many atoms of positions (n, 3) have no position: any of their coordinates is NaN or infinite."""
    return int(np.count_nonzero(~np.isfinite(positions).all(axis=1)))


def refuse_unplaced(structure: Structure) -> None:
    """ValueError when atoms of the structure have no position, saying how many."""
    if lost := unplaced(structure.positions):
        raise ValueError(f"no position for {lost} of its {structure.atom_count} atoms: the run that wrote it blew up")


def _cell(structure: Structure) -> np.ndarray | None:
    """The structure's box; None when it has none, or one with a number that is not finite, which is no cell."""
    return structure.box if structure.box is not None and np.isfinite(structure.box).all() else None


def _code_byte(code: str) -> int:
    """An insertion code as the scene has it: its character's code, 0 for none, that of '?' for what is no one byte."""
    if not code:
        return 0
    return ord(code) if len(code) == 1 and code <= "\xff" else ord("?")


def encode(structure: Structure, extra: dict | None = None) -> bytes:
    """The scene; extra fields, when given, join the JSON header (a trajectory's count of frames and
    the time of its first). ValueError when an atom has no position, as a run that blew up leaves them."""
    structure.check()
    refuse_unplaced(structure)
    box = _cell(structure)
    radii = elements.VDW_RADII[structure.elements]
    if structure.points is not None:
        radii[structure.points] = 0  # what tells them from the atoms, in the page
    atom_table, atom_names = _table(structure.names)
    residue_table, residue_names = _table(structure.residue_names)
    chain_table, residue_chains = _table(structure.chains)
    arrays = {
        "positions": structure.positions.astype("<f4"),
        "elements": structure.elements.astype("u1"),
        "categories": structure.categories().astype("u1"),
        "radii": radii.astype("<f4"),
        "residue_index": structure.residue_index.astype("<u4"),
        "bonds": structure.bonds.astype("<u4"),
        "atom_names": atom_names,
        "residue_names": residue_names,
        "residue_chains": residue_chains,
        "residue_numbers": np.asarray(structure.residue_numbers).astype("<i4"),
    }
    if structure.coordination is not None and structure.coordination.size:  # else left out: the scene is as without it
        arrays["coordination"] = structure.coordination.astype("<u4")
    if structure.insertions is not None and any(structure.insertions):  # the same
        arrays["insertions"] = np.array([_code_byte(code) for code in structure.insertions], dtype="u1")
    lo, hi = structure.positions.min(axis=0), structure.positions.max(axis=0)
    header = {"format": "vitrall-scene", "version": VERSION, "title": structure.title,
              "atoms": structure.atom_count, "bonds": int(structure.bonds.shape[0]),
              "residues": int(structure.residue_names.shape[0]), "bounds": [lo.tolist(), hi.tolist()],
              "box": box.tolist() if box is not None else None,
              "categories": list(CATEGORY_NAMES),
              "names": {"atoms": atom_table, "residues": residue_table, "chains": chain_table}, "arrays": {}}
    # What the file has and the scene does not, left out when it has all: its other models, the atoms of the first at other
    # locations than those read, and those that cannot be read: how many, and the line of the first.
    if (models := structure.extra.get("models", 1)) > 1:
        header["models"] = models
    if elsewhere := structure.extra.get("elsewhere", 0):
        header["elsewhere"] = elsewhere
    if unread := structure.extra.get("unread"):
        header["unread"] = unread
    # How many hydrogens each heavy atom of its ligands has, by the file's record of them: {residue name: {atom name: how many}}.
    if components := structure.extra.get("components"):
        header["components"] = components
    if extra:
        header.update(extra)
    # Offsets depend on the header's own length: lay out until it stops growing.
    size = 0
    while True:
        offset = 12 + size
        offset += (-offset) % _ALIGN
        layout = {}
        for name, array in arrays.items():
            layout[name] = {"offset": offset, "dtype": array.dtype.str.lstrip("<|"), "shape": list(array.shape)}
            offset += array.nbytes + (-array.nbytes) % _ALIGN
        header["arrays"] = layout
        text = json.dumps(header).encode()
        padded = len(text) + (-(12 + len(text))) % _ALIGN
        if padded <= size:
            break
        size = padded
    out = bytearray(b"VTRL" + struct.pack("<II", VERSION, size) + text.ljust(size))
    for name, array in arrays.items():
        out += b"\0" * (layout[name]["offset"] - len(out))
        out += array.tobytes()
    return bytes(out)


def decode(buffer: bytes) -> tuple[dict, dict[str, np.ndarray]]:
    """The header and arrays of an encoded scene (the view does the same in TypeScript)."""
    if buffer[:4] != b"VTRL":
        raise ValueError("not a vitrall scene")
    version, size = struct.unpack("<II", buffer[4:12])
    if version != VERSION:
        raise ValueError(f"scene version {version}, expected {VERSION}")
    header = json.loads(buffer[12:12 + size])
    arrays = {name: np.frombuffer(buffer, dtype="<" + spec["dtype"] if spec["dtype"][0] in "fiu" and
                                  spec["dtype"] not in ("u1", "i1") else spec["dtype"],
                                  count=int(np.prod(spec["shape"])), offset=spec["offset"]).reshape(spec["shape"])
              for name, spec in header["arrays"].items()}
    return header, arrays


def tile(structure: Structure, nx: int, ny: int) -> Structure:
    """nx * ny copies side by side in the membrane plane (by the periodic box when there is one)."""
    lo, hi = structure.positions.min(axis=0), structure.positions.max(axis=0)
    box = _cell(structure)
    step = box[:2] if box is not None else (hi - lo)[:2] + 5.0
    n, copies = structure.atom_count, nx * ny
    offsets = np.array([[i * step[0], j * step[1], 0.0] for i in range(nx) for j in range(ny)], dtype=np.float32)
    positions = (structure.positions[None, :, :] + offsets[:, None, :]).reshape(-1, 3)

    def repeated(pairs: np.ndarray) -> np.ndarray:
        return (pairs[None, :, :] + (np.arange(copies, dtype=np.int32) * n)[:, None, None]).reshape(-1, 2).astype(np.int32)

    r = structure.residue_names.shape[0]
    return Structure(title=f"{structure.title} x{copies}", names=np.tile(structure.names, copies),
                     elements=np.tile(structure.elements, copies),
                     residue_index=(structure.residue_index[None, :] + (np.arange(copies) * r)[:, None]
                                    ).reshape(-1).astype(np.int32),
                     residue_names=np.tile(structure.residue_names, copies),
                     residue_numbers=np.tile(structure.residue_numbers, copies),
                     chains=np.tile(structure.chains, copies), positions=positions.astype(np.float32),
                     bonds=repeated(structure.bonds), box=None,
                     extra=dict(structure.extra),  # what the file has, however many copies
                     coordination=None if structure.coordination is None else repeated(structure.coordination),
                     insertions=None if structure.insertions is None else np.tile(structure.insertions, copies),
                     points=None if structure.points is None else np.tile(structure.points, copies))
