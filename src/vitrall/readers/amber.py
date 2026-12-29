"""Amber topologies (parm7/prmtop) and restarts (ASCII inpcrd/rst7 or NetCDF restart)."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np

from .. import elements
from ..bonds import settle_points
from ..model import Structure
from .netcdf import NetCDF

_FORMAT = re.compile(r"\((\d+)([aIEF])(\d+)(?:\.\d+)?\)")
TOO_LARGE = "*" * 12  # a field of a text restart whose number did not fit: read as NaN
POINT_MASS = 0.5  # u: an atom without a number that weighs less is none


class TopologyError(ValueError):
    """The topology is malformed or inconsistent with itself."""


def _sections(path: Path) -> dict[str, tuple[str, list[str]]]:
    """flag -> (its %FORMAT line, its data lines). Formats are read only for the flags used."""
    text = path.read_text(encoding="ascii", errors="replace")
    # tleap writes %COMMENT lines between a flag and its %FORMAT (ff19SB's CMAP). They go before the split into
    # flags, so that a comment may say anything, "%FLAG " included.
    text = re.sub(r"(%FLAG .*\n)(?:%COMMENT.*\n)+", r"\1", text)
    out = {}
    for block in text.split("%FLAG ")[1:]:
        lines = block.split("\n")
        flag = lines[0].strip()
        if len(lines) < 2 or not lines[1].startswith("%FORMAT"):
            raise TopologyError(f"{path}: flag {flag} has no %FORMAT line")
        out[flag] = (lines[1], [line.rstrip("\r") for line in lines[2:]
                                if line.strip() and not line.startswith("%")])
    return out


def _parse(flag: str, format_line: str, body: list[str]) -> tuple[str, int, str]:
    """(kind, width, the fields' text without line breaks)."""
    match = _FORMAT.search(format_line)
    if not match:
        raise TopologyError(f"flag {flag} has an unknown format {format_line.strip()}")
    per_line, kind, width = int(match.group(1)), match.group(2), int(match.group(3))
    # Each full line holds per_line fields; pad short lines so fields stay aligned.
    return kind, width, "".join(line.ljust(per_line * width) if i < len(body) - 1
                                else line.ljust(-(-len(line) // width) * width) for i, line in enumerate(body))


def _fields(sections, flag: str, count: int | None = None, required: bool = True):
    if flag not in sections:
        if required:
            raise TopologyError(f"missing %FLAG {flag}")
        return None
    kind, width, raw = _parse(flag, *sections[flag])
    n = len(raw) // width
    data = np.frombuffer(raw[: n * width].encode("ascii", "replace"), dtype=f"S{width}")
    if kind == "a":
        values = np.char.strip(data.astype(str))
    elif kind == "I":
        values = data.astype(np.int64)
    else:
        values = np.char.replace(np.char.upper(data), b"D", b"E").astype(np.float64)
    if count is not None:
        if values.shape[0] < count:
            raise TopologyError(f"%FLAG {flag} has {values.shape[0]} values, expected {count}")
        values = values[:count]
    return values


def read_parm7(path: str | Path) -> Structure:
    """A topology; positions are zero until a restart or trajectory frame is applied."""
    path = Path(path)
    s = _sections(path)
    pointers = _fields(s, "POINTERS")
    natom, nres = int(pointers[0]), int(pointers[11])
    nbonh, nbona = int(pointers[2]), int(pointers[3])
    names = _fields(s, "ATOM_NAME", natom)
    residue_names = _fields(s, "RESIDUE_LABEL", nres)
    starts = _fields(s, "RESIDUE_POINTER", nres) - 1
    if starts[0] != 0 or np.any(np.diff(starts) <= 0) or starts[-1] >= natom:
        raise TopologyError(f"{path}: RESIDUE_POINTER is not increasing within 1..{natom}")
    residue_index = (np.searchsorted(starts, np.arange(natom), side="right") - 1).astype(np.int32)
    numbers = _fields(s, "ATOMIC_NUMBER", natom, required=False)
    masses = _fields(s, "MASS", natom)
    # Each atom by its number, and by its mass where it has none, as the extra point of a water of four or five: where
    # hydrogens took mass from the atoms they are on (repartitioned), a carbon's says it is lithium or boron.
    said = numbers > 0 if numbers is not None else np.zeros(natom, dtype=bool)
    z = np.zeros(natom, dtype=np.uint8)
    z[~said] = elements.from_masses(masses[~said])
    if numbers is not None:
        z[said] = numbers[said]
    # Without a number nor a mass it is no atom, but a point with a charge: a water's or a halogen's lone pair.
    points = ~said & (masses < POINT_MASS)
    z[points] = 0
    bonds = []
    for flag, count in (("BONDS_INC_HYDROGEN", nbonh), ("BONDS_WITHOUT_HYDROGEN", nbona)):
        triples = _fields(s, flag, 3 * count).reshape(count, 3)
        bonds.append(triples[:, :2] // 3)
    bonds = np.concatenate(bonds).astype(np.int32)
    bonds.sort(axis=1)
    charges = (_fields(s, "CHARGE", natom) / 18.2223).astype(np.float32)  # Amber stores q * 18.2223
    title_flag = "TITLE" if "TITLE" in s else "CTITLE" if "CTITLE" in s else None
    title = _parse(title_flag, *s[title_flag])[2].strip() if title_flag else ""  # one text, not fields
    numbers_in_file = np.arange(1, nres + 1, dtype=np.int32)
    structure = Structure(title=title or path.stem, names=names, elements=z, residue_index=residue_index,
                          residue_names=residue_names, residue_numbers=numbers_in_file,
                          chains=np.array([""] * nres), positions=np.zeros((natom, 3), dtype=np.float32),
                          bonds=bonds, charges=charges)
    structure.check()
    settle_points(structure, points)
    return structure


def read_restart(path: str | Path, natom: int | None = None) -> tuple[np.ndarray, np.ndarray | None]:
    """(positions (n,3) float32 Å, box (6,) or None) from an ASCII or NetCDF restart; NaN for a number that did not fit
    its field (TOO_LARGE)."""
    path = Path(path)
    with path.open("rb") as handle:
        magic = handle.read(4)
    if magic[:3] == b"CDF":
        f = NetCDF.open(path)
        xyz = f.read("coordinates").astype(np.float32)
        box = None
        if "cell_lengths" in f.variables:
            box = np.concatenate([f.read("cell_lengths"), f.read("cell_angles")])
    else:
        lines = path.read_text(encoding="ascii", errors="replace").split("\n")
        n = int(lines[1].split()[0])
        text = "".join(line.rstrip("\r") for line in lines[2:])
        fields = np.frombuffer(text[: (len(text) // 12) * 12].encode(), dtype="S12")
        values = np.where(fields == TOO_LARGE.encode(), b"NaN", fields).astype(np.float64)
        if values.size < 3 * n:
            raise TopologyError(f"{path}: {values.size} coordinates for {n} atoms")
        xyz = values[: 3 * n].reshape(n, 3).astype(np.float32)
        rest = values[3 * n:]
        box = rest[-6:] if rest.size in (6, 3 * n + 6) else None
    if natom is not None and xyz.shape[0] != natom:
        raise TopologyError(f"{path}: {xyz.shape[0]} atoms, the topology has {natom}")
    return xyz, box


def load(topology: str | Path, coordinates: str | Path) -> Structure:
    structure = read_parm7(topology)
    structure.positions, structure.box = read_restart(coordinates, structure.atom_count)
    return structure
