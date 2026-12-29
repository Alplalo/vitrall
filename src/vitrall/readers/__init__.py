"""File readers, one module per format family: Amber (prmtop, restart; NetCDF via netcdf.py), PDB, mmCIF,
docking poses (PDBQT, SDF, MOL2) and orbitals (Molden in orbitals.py, Gaussian's formatted checkpoints in fchk.py,
ORCA 6's .gbw in gbw.py, the geometries of its optimizations in xyz.py, those of Gaussian's outputs in gaussian_log.py).

The registry below is the only table of suffixes: a Reader of kind 'structure' loads a Structure, one of kind
'poses' the list of Pose. A new format is a reader module plus one register call. Amber pairs, NetCDF and orbital
files are not registered: entries.py has their suffixes."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from ..model import Structure
from .mmcif import read_mmcif
from .pdb import read_pdb
from .poses import read_mol2, read_pdbqt, read_poses, read_sdf


@dataclass(frozen=True)
class Reader:
    name: str  # the format as people call it: 'PDB', 'SDF'
    suffixes: tuple[str, ...]  # lower-case, with their dot
    kind: str  # 'structure' or 'poses'
    load: Callable  # load(path): a Structure for 'structure', the list of Pose for 'poses'


# kind -> suffix -> Reader, in registration order.
_REGISTRY: dict[str, dict[str, Reader]] = {}


def register(reader: Reader) -> None:
    """Add the reader under each of its suffixes; ValueError when one is already registered for its kind."""
    table = _REGISTRY.setdefault(reader.kind, {})
    for suffix in reader.suffixes:
        if suffix in table:
            raise ValueError(f"{reader.name}: {suffix!r} is already registered for {reader.kind} "
                             f"by {table[suffix].name}")
    for suffix in reader.suffixes:
        table[suffix] = reader


def suffixes(kind: str) -> list[str]:
    """The kind's suffixes, in registration order."""
    return list(_REGISTRY.get(kind, {}))


def find(kind: str, path: str | Path) -> Reader:
    """The reader of that kind for the path's suffix (in any case); ValueError naming the supported ones."""
    suffix = Path(path).suffix.lower()
    table = _REGISTRY.get(kind, {})
    if suffix not in table:
        raise ValueError(f"{path}: unsupported extension {suffix or '(none)'!r}; "
                         f"supported: {', '.join(suffixes(kind))}")
    return table[suffix]


def first_pose(path: str | Path) -> Structure:
    """The structure of the file's first pose (a receptor PDBQT is its only one). A PDBQT's poses are models, and it says
    how many there are; the molecules of an SDF or a MOL2 are none: they may be of other atoms."""
    poses = read_poses(path)
    structure = poses[0].structure
    if find("poses", path).name == "PDBQT":
        structure.extra["models"] = len(poses)
    return structure


register(Reader("PDB", (".pdb", ".ent"), "structure", read_pdb))
register(Reader("mmCIF", (".cif", ".mmcif"), "structure", read_mmcif))
register(Reader("SDF", (".sdf", ".mol"), "structure", first_pose))
register(Reader("MOL2", (".mol2",), "structure", first_pose))
register(Reader("PDBQT", (".pdbqt",), "structure", first_pose))

register(Reader("SDF", (".sdf", ".mol"), "poses", read_sdf))
register(Reader("MOL2", (".mol2",), "poses", read_mol2))
register(Reader("PDBQT", (".pdbqt",), "poses", read_pdbqt))
