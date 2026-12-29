"""Bonds between the heavy atoms of standard residues, by atom name.

PyMOL, ChimeraX and Mol* connect standard residues by their chemistry, whatever the distance; these tables let
bond perception do the same. They cover the 20 amino acids with the Amber and CHARMM variants of model.py's amino
set (HID, HIE, HIP, HSD, HSE, HSP, CYX, CYM, ASH, GLH, LYN) and MSE, their terminal oxygens (OXT, CHARMM's OT1 and
OT2), and the DNA and RNA nucleotides of model.py's nucleic set with Amber's 5'/3' variants. Where force fields
name an atom differently both names are listed (ILE's CD and CD1, the phosphate's O1P/O2P/O3P and OP1/OP2/OP3,
OP3 being the third oxygen of a 5'-terminal phosphate); a residue holds only one of them, so the other bond is never
made. Amber's four-letter terminal names (NALA, CLYS ...) use the template of their three-letter residue. Hydrogens
are not here: they bond by distance.
"""
from __future__ import annotations

import numpy as np

_BACKBONE = "N-CA CA-C C-O C-OXT C-OT1 C-OT2"
_PHENYL = "CA-CB CB-CG CG-CD1 CG-CD2 CD1-CE1 CD2-CE2 CE1-CZ CE2-CZ"
_SIDE_CHAINS = {
    "GLY": "",
    "ALA": "CA-CB",
    "SER": "CA-CB CB-OG",
    "CYS": "CA-CB CB-SG",
    "THR": "CA-CB CB-OG1 CB-CG2",
    "VAL": "CA-CB CB-CG1 CB-CG2",
    "LEU": "CA-CB CB-CG CG-CD1 CG-CD2",
    "ILE": "CA-CB CB-CG1 CB-CG2 CG1-CD1 CG1-CD",
    "MET": "CA-CB CB-CG CG-SD SD-CE",
    "MSE": "CA-CB CB-CG CG-SE SE-CE",
    "PRO": "CA-CB CB-CG CG-CD CD-N",
    "PHE": _PHENYL,
    "TYR": _PHENYL + " CZ-OH",
    "TRP": "CA-CB CB-CG CG-CD1 CG-CD2 CD1-NE1 NE1-CE2 CD2-CE2 CD2-CE3 CE2-CZ2 CE3-CZ3 CZ2-CH2 CZ3-CH2",
    "HIS": "CA-CB CB-CG CG-ND1 CG-CD2 ND1-CE1 CD2-NE2 CE1-NE2",
    "LYS": "CA-CB CB-CG CG-CD CD-CE CE-NZ",
    "ARG": "CA-CB CB-CG CG-CD CD-NE NE-CZ CZ-NH1 CZ-NH2",
    "ASP": "CA-CB CB-CG CG-OD1 CG-OD2",
    "ASN": "CA-CB CB-CG CG-OD1 CG-ND2",
    "GLU": "CA-CB CB-CG CG-CD CD-OE1 CD-OE2",
    "GLN": "CA-CB CB-CG CG-CD CD-OE1 CD-NE2",
}
# Protonation and disulfide variants (Amber, CHARMM) share the heavy atoms of their residue.
_VARIANTS = {"HID": "HIS", "HIE": "HIS", "HIP": "HIS", "HSD": "HIS", "HSE": "HIS", "HSP": "HIS",
             "CYX": "CYS", "CYM": "CYS", "ASH": "ASP", "GLH": "GLU", "LYN": "LYS"}

_SUGAR_PHOSPHATE = ("P-OP1 P-OP2 P-OP3 P-O1P P-O2P P-O3P P-O5' O5'-C5' C5'-C4' C4'-O4' C4'-C3' C3'-O3' C3'-C2' "
                    "C2'-C1' C1'-O4' C2'-O2'")
_BASES = {
    "A": "C1'-N9 N9-C8 C8-N7 N7-C5 C5-C6 C6-N6 C6-N1 N1-C2 C2-N3 N3-C4 C4-C5 C4-N9",
    "G": "C1'-N9 N9-C8 C8-N7 N7-C5 C5-C6 C6-O6 C6-N1 N1-C2 C2-N2 C2-N3 N3-C4 C4-C5 C4-N9",
    "C": "C1'-N1 N1-C2 C2-O2 C2-N3 N3-C4 C4-N4 C4-C5 C5-C6 C6-N1",
    "T": "C1'-N1 N1-C2 C2-O2 C2-N3 N3-C4 C4-O4 C4-C5 C5-C7 C5-C6 C6-N1",
    "U": "C1'-N1 N1-C2 C2-O2 C2-N3 N3-C4 C4-O4 C4-C5 C5-C6 C6-N1",
}
_NUCLEOTIDES = {"DA": "A", "DC": "C", "DG": "G", "DT": "T", "A": "A", "C": "C", "G": "G", "U": "U",
                "RA": "A", "RC": "C", "RG": "G", "RU": "U"}


def _pairs(text: str) -> tuple[tuple[str, str], ...]:
    return tuple((a, b) for a, b in (pair.split("-") for pair in text.split()))


def _expand() -> dict[str, tuple[tuple[str, str], ...]]:
    table = {name: _pairs(_BACKBONE + " " + side) for name, side in _SIDE_CHAINS.items()}
    table.update({name: table[parent] for name, parent in _VARIANTS.items()})
    for name, base in _NUCLEOTIDES.items():
        bonds = _pairs(_SUGAR_PHOSPHATE + " " + _BASES[base])
        table[name] = bonds
        if len(name) == 2:  # Amber's 5'- and 3'-terminal nucleotides: DA5, DA3, RU5 ...
            table[name + "5"] = bonds
            table[name + "3"] = bonds
    return table


TEMPLATES: dict[str, tuple[tuple[str, str], ...]] = _expand()
_AMINO = frozenset(_SIDE_CHAINS) | frozenset(_VARIANTS)

# Every atom name of the tables as a small integer, and each template as two arrays of those integers.
ATOM_NAMES: tuple[str, ...] = tuple(sorted({atom for bonds in TEMPLATES.values() for pair in bonds for atom in pair}))
NAME_CODES: dict[str, int] = {name: k for k, name in enumerate(ATOM_NAMES)}
RESIDUES: tuple[str, ...] = tuple(sorted(TEMPLATES))
CODED: tuple[tuple[np.ndarray, np.ndarray], ...] = tuple(
    (np.array([NAME_CODES[a] for a, _ in TEMPLATES[r]], dtype=np.int64),
     np.array([NAME_CODES[b] for _, b in TEMPLATES[r]], dtype=np.int64)) for r in RESIDUES)
_INDEX = {name: k for k, name in enumerate(RESIDUES)}


def template_index(residue_name: str) -> int:
    """The index into RESIDUES and CODED of a residue name's template, -1 when it has none."""
    key = str(residue_name).strip().upper()
    if key in _INDEX:
        return _INDEX[key]
    if len(key) == 4 and key[0] in "NC" and key[1:] in _AMINO:
        return _INDEX[key[1:]]  # Amber's terminal residues: NALA, CLYS
    return -1


def template(residue_name: str) -> tuple[tuple[str, str], ...] | None:
    """The heavy-atom bonds, by atom name, of a residue name; None when it has no template."""
    k = template_index(residue_name)
    return TEMPLATES[RESIDUES[k]] if k >= 0 else None
