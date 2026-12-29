"""The molecular data model shared by every reader and by the view."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from . import kinds
# What a residue is, told by kinds.py: the readers and the rest of the core take it from here.
from .kinds import (CATEGORY_NAMES, ION, LIGAND, LIPID, LIPID_REPEATS, NUCLEIC, OTHER, PROTEIN, TAIL, WATER,  # noqa: F401
                    residue_category)


@dataclass
class Structure:
    """Atoms with their residues, bonds and one set of coordinates (Ångström)."""

    title: str
    names: np.ndarray            # (n,) str
    elements: np.ndarray         # (n,) uint8 atomic number, 0 when unknown
    residue_index: np.ndarray    # (n,) int32 index into residue_names
    residue_names: np.ndarray    # (r,) str
    residue_numbers: np.ndarray  # (r,) int32 as numbered in the file
    chains: np.ndarray           # (r,) str, "" when the file has none
    positions: np.ndarray        # (n, 3) float32
    bonds: np.ndarray            # (m, 2) int32, i < j
    charges: np.ndarray | None = None  # (n,) float32 elementary charges, when the file has them
    box: np.ndarray | None = None      # (6,) a, b, c, alpha, beta, gamma
    extra: dict = field(default_factory=dict)
    # (k, 2) int32, i < j: the bonds of a PDB or mmCIF's metals that `bonds` does not have (bonds.coordination); None
    # without any
    coordination: np.ndarray | None = None
    # (r,) str: each residue's insertion code, the letter after its number in the file (221A), "" for none; None when no
    # residue has one
    insertions: np.ndarray | None = None
    # (n,) bool: the points that are no atom, a force field's charge or lone pair (bonds.settle_points); None without any
    points: np.ndarray | None = None

    @property
    def atom_count(self) -> int:
        return int(self.names.shape[0])

    def categories(self) -> np.ndarray:
        """(n,) uint8: what each atom's residue is (protein, lipid, water...), by its name, its atoms and its bonds
        (kinds.py). Without the bonds yet, waters and ions are told already."""
        return kinds.categories(self.names, self.elements, self.residue_index, self.residue_names, self.chains,
                                self.bonds)[self.residue_index]

    def check(self) -> None:
        n = self.atom_count
        for name in ("elements", "residue_index"):
            if getattr(self, name).shape != (n,):
                raise ValueError(f"{name} has shape {getattr(self, name).shape}, expected ({n},)")
        if self.positions.shape != (n, 3):
            raise ValueError(f"positions has shape {self.positions.shape}, expected ({n}, 3)")
        for pairs in (self.bonds, self.coordination):
            if pairs is not None and pairs.size and (pairs.min() < 0 or pairs.max() >= n):
                raise ValueError("a bond names an atom out of range")
        r = self.residue_names.shape[0]
        if n and (self.residue_index.min() < 0 or self.residue_index.max() >= r):
            raise ValueError("an atom names a residue out of range")
        if self.insertions is not None and self.insertions.shape != (r,):
            raise ValueError(f"insertions has shape {self.insertions.shape}, expected ({r},)")
        if self.points is not None and self.points.shape != (n,):
            raise ValueError(f"points has shape {self.points.shape}, expected ({n},)")
