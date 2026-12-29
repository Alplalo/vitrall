"""Element data: symbols, van der Waals radii, masses, which are metals and covalent radii.

VDW_RADII are the van der Waals radii of Bondi (J. Phys. Chem. 1964, 68, 441), with
Rowland & Taylor's 1.10 Å for hydrogen (J. Phys. Chem. 1996, 100, 7384) and Mantina
et al. (J. Phys. Chem. A 2009, 113, 5806) for main-group elements Bondi lacks. Other
elements fall back to 2.0 Å.
"""
from __future__ import annotations

import re

import numpy as np

SYMBOLS = ("X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr "
           "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb "
           "Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn").split()
NUMBER = {s.upper(): z for z, s in enumerate(SYMBOLS)} | {"D": 1, "T": 1}  # deuterium and tritium, as files write them

_VDW = {1: 1.10, 2: 1.40, 3: 1.82, 4: 1.53, 5: 1.92, 6: 1.70, 7: 1.55, 8: 1.52, 9: 1.47, 10: 1.54, 11: 2.27,
        12: 1.73, 13: 1.84, 14: 2.10, 15: 1.80, 16: 1.80, 17: 1.75, 18: 1.88, 19: 2.75, 20: 2.31, 28: 1.63,
        29: 1.40, 30: 1.39, 31: 1.87, 32: 2.11, 33: 1.85, 34: 1.90, 35: 1.85, 36: 2.02, 37: 3.03, 38: 2.49,
        46: 1.63, 47: 1.72, 48: 1.58, 49: 1.93, 50: 2.17, 51: 2.06, 52: 2.06, 53: 1.98, 54: 2.16, 55: 3.43,
        56: 2.68, 78: 1.75, 79: 1.66, 80: 1.55, 81: 1.96, 82: 2.02, 83: 2.07}
VDW_RADII = np.array([_VDW.get(z, 2.0) for z in range(len(SYMBOLS))], dtype=np.float32)

# Standard atomic weights (rounded), to recognise elements from masses when a file gives no element.
_MASSES = [0.0, 1.008, 4.003, 6.94, 9.012, 10.81, 12.011, 14.007, 15.999, 18.998, 20.18, 22.99, 24.305, 26.982,
           28.085, 30.974, 32.06, 35.45, 39.95, 39.098, 40.078, 44.956, 47.867, 50.942, 51.996, 54.938, 55.845,
           58.933, 58.693, 63.546, 65.38, 69.723, 72.63, 74.922, 78.971, 79.904, 83.798, 85.468, 87.62, 88.906,
           91.224, 92.906, 95.95, 98.0, 101.07, 102.91, 106.42, 107.87, 112.41, 114.82, 118.71, 121.76, 127.6,
           126.9, 131.29, 132.91, 137.33, 138.91, 140.12, 140.91, 144.24, 145.0, 150.36, 151.96, 157.25, 158.93,
           162.5, 164.93, 167.26, 168.93, 173.05, 174.97, 178.49, 180.95, 183.84, 186.21, 190.23, 192.22, 195.08,
           196.97, 200.59, 204.38, 207.2, 208.98, 209.0, 210.0, 222.0]
MASSES = np.array(_MASSES, dtype=np.float64)


def from_masses(masses: np.ndarray) -> np.ndarray:
    """Atomic numbers from masses (closest standard weight; hydrogen-mass-repartitioned H still reads as H)."""
    masses = np.asarray(masses, dtype=np.float64)
    numbers = np.abs(masses[:, None] - MASSES[None, 1:]).argmin(axis=1) + 1
    numbers[(masses > 0.5) & (masses < 4.0)] = 1  # HMR moves hydrogen masses up to ~3 Da
    return numbers.astype(np.uint8)


# The elements that an atom's name says in any residue, a number after them or none (CL1).
_ANYWHERE = re.compile(r"(CL|BR|FE|ZN|MG|MN|SE)\d*")
# Two more, in any residue without a number. The rest are the names of organic atoms too, the alpha and delta carbons
# (CA, CD), the gamma hydrogen (HG), a nitrogen of a heme (NA): the metal only in a residue of that name.
_BARE = {"LI", "AL"}
# Three more, in any residue when they are the whole name (the cobalt of B12); with a number after them (CO1) they are as
# the rest, but that their residue may have a digit before too (3CO, cobalt III).
_WHOLE_NAME = {"CO", "NI", "CU"}
# CHARMM's ions, whose atom has the residue's name.
_CHARMM = {"SOD": "NA", "POT": "K", "CLA": "CL", "CAL": "CA", "CES": "CS", "LIT": "LI", "RUB": "RB", "BAR": "BA",
           "IOD": "I"}
# Deuterium: numbered or not, and with the letter of the atom it is on, as a hydrogen (DD21 of an asparagine). Not DU
# nor DUM, a dummy atom.
_DEUTERIUM = re.compile(r"D[ABGDEZH]?\d*")
_DIGITS = "0123456789"
_CHARGE = "+-" + _DIGITS


def from_names(names, residue_names=None) -> np.ndarray:
    """Atomic numbers guessed from atom names, as PDB files without an element column need: each by its atom's name and
    its residue's (_from_name). In Python, only each different pair of names is gone through, not each atom."""
    called, name = np.unique(np.asarray(names, dtype=str), return_inverse=True)
    residues, residue = np.unique(np.full(len(names), "") if residue_names is None else np.asarray(residue_names, dtype=str),
                                  return_inverse=True)
    pairs, pair = np.unique(name.reshape(-1) * residues.size + residue.reshape(-1), return_inverse=True)
    numbers = [_from_name(str(called[p // residues.size]), str(residues[p % residues.size])) for p in pairs.tolist()]
    return np.array(numbers, dtype=np.uint8)[pair.reshape(-1)]


def _from_name(name: str, residue: str) -> int:
    """The atomic number of an atom so named in a residue so named, the quotes and digits before its letters passed over.

    An ion's, named by CHARMM or as its element, is that ion's: both names, without the charge signs and digits after
    them, are the element's (Na+; CA in CA2). CL, BR, FE, ZN, MG, MN and SE are that element in any residue, and with a
    number after them; LI and AL, without one; CO, NI and CU, when they are the whole name. D is hydrogen. Any other name
    is the element of its first letter; 0 when it is none's.
    """
    if (whole := name.strip().upper()) in _WHOLE_NAME:
        return NUMBER[whole]
    name, residue = whole.lstrip("'\"" + _DIGITS), residue.strip().upper()
    if name == residue and name in _CHARMM:
        return NUMBER[_CHARMM[name]]
    if said := _ANYWHERE.fullmatch(name):
        return NUMBER[said[1]]
    symbol = name.rstrip(_CHARGE)
    own = residue.lstrip(_DIGITS) if symbol in _WHOLE_NAME else residue
    if symbol in NUMBER and symbol == own.rstrip(_CHARGE):
        return NUMBER[symbol]
    if name in _BARE:
        return NUMBER[name]
    if _DEUTERIUM.fullmatch(name):
        return 1
    return 0 if name[:1] in ("D", "T") else NUMBER.get(name[:1], 0)


# Alkali and alkaline-earth metals, Al, the transition metals (groups 3 to 12, La to Lu counted in group 3) and the
# metals of the p block.
_METAL_NUMBERS = ([3, 11, 19, 37, 55, 4, 12, 20, 38, 56, 13] + list(range(21, 31)) + list(range(39, 49))
                  + list(range(57, 81)) + [31, 49, 50, 81, 82, 83, 84])
METALS = np.zeros(len(SYMBOLS), dtype=bool)
METALS[_METAL_NUMBERS] = True

# Covalent radii (Å) of Cordero et al. (Dalton Trans. 2008, 2832), for bonds by distance: H to Rn, the carbon sp3, the
# Mn, Fe and Co of low spin; 1.5 Å for an atom of no known element (0).
_COVALENT = [1.5, 0.31, 0.28, 1.28, 0.96, 0.84, 0.76, 0.71, 0.66, 0.57, 0.58, 1.66, 1.41, 1.21, 1.11, 1.07, 1.05, 1.02,
             1.06, 2.03, 1.76, 1.70, 1.60, 1.53, 1.39, 1.39, 1.32, 1.26, 1.24, 1.32, 1.22, 1.22, 1.20, 1.19, 1.20,
             1.20, 1.16, 2.20, 1.95, 1.90, 1.75, 1.64, 1.54, 1.47, 1.46, 1.42, 1.39, 1.45, 1.44, 1.42, 1.39, 1.39,
             1.38, 1.39, 1.40, 2.44, 2.15, 2.07, 2.04, 2.03, 2.01, 1.99, 1.98, 1.98, 1.96, 1.94, 1.92, 1.92, 1.89,
             1.90, 1.87, 1.87, 1.75, 1.70, 1.62, 1.51, 1.44, 1.41, 1.36, 1.36, 1.32, 1.45, 1.46, 1.48, 1.40, 1.50,
             1.50]
COVALENT_RADII = np.array(_COVALENT, dtype=np.float64)
