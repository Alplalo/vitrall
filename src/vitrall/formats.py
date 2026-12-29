"""Structure files by their extension, case-insensitive, through the registry of vitrall.readers: PDB (.pdb, .ent),
mmCIF (.cif, .mmcif), and the docking formats SDF (.sdf, .mol), MOL2 (.mol2) and PDBQT (.pdbqt), of which the
first pose is loaded."""
from __future__ import annotations

from pathlib import Path
from typing import Callable

from .model import Structure
from .readers import find, first_pose  # noqa: F401  (first_pose: for the callers of formats.first_pose)


def reader(path: str | Path) -> Callable[[str | Path], Structure]:
    """The reader for the file's extension; ValueError naming the supported ones when there is none."""
    return find("structure", path).load


def load(path: str | Path) -> Structure:
    return reader(path)(path)
