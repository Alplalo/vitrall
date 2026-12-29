"""The criteria of the interactions, all of them: each constant with its value, its unit, what it measures and where it
comes from. They are the author's: nothing else in vitrall decides what is an interaction."""
from __future__ import annotations

from .. import elements

# What a water's residue is called; one called otherwise is told by its atoms (chemistry.py).
WATERS = ("WAT", "HOH", "TIP3", "TP3", "SOL", "T3P", "SPC", "OPC", "DOD", "TIP", "H2O")
BONDI_RADII = {1: 1.20, 6: 1.70, 7: 1.55, 8: 1.52, 9: 1.47, 16: 1.80, 17: 1.75, 35: 1.85, 53: 1.98}  # Å

CRITERIA = {  # constant: (value, unit, what it measures, reference)
    "RING_PLANAR_MAX": (0.25, "Å",
        "the farthest an atom of a ring of 5 or 6 may be from the ring's mean plane",
        "measured by the author: 0.12 Å at most along a simulation"),
    "TOPO_MIN_BONDS": (4, "bonds",
        "the least number of bonds between the two atoms of a pair (1-2, 1-3 and 1-4 are left out)",
        "the force fields' convention; McDonald and Thornton 1994"),
    "HBOND_DA_MAX": (3.5, "Å",
        "hydrogen bond: the distance D···A from the donor (N, O) to the acceptor (N, O)",
        "Jeffrey 1997; Steiner 2002"),
    "HBOND_DHA_MIN": (120.0, "degrees",
        "hydrogen bond: the angle D-H···A at the hydrogen",
        "Baker and Hubbard 1984; IUPAC 2011"),
    "HBOND_HAX_MIN": (90.0, "degrees",
        "hydrogen bond: the angle H···A-X at the acceptor, with each heavy neighbour X. Only for an acceptor on its own "
        "(carbonyl, hydroxyl, ether, N). Not for a water, nor for a terminal O of an oxo group (carboxylate, phosphate, "
        "sulfate): there, only the group's O with the shortest H···A counts for each donor, without an angle, and the "
        "group accepts as one",
        "McDonald and Thornton 1994 (H-A-AA > 90); measured by the author, and so is what a group of several O gives: 99 % "
        "of the other O are under 90, and so are 4-8 % of the nearest ones"),
    "SALT_D_MAX": (4.0, "Å",
        "salt bridge: the least distance from an atom with charge of the cation to one of the anion",
        "Barlow and Thornton 1983; Kumar and Nussinov 2002"),
    "HYD_D_MAX": (4.5, "Å",
        "hydrophobic contact: the least distance between an apolar C of each residue (a C bonded only to C or H)",
        "Bouysset and Fiorucci 2021 (ProLIF, 4.5); measured by the author"),
    "PI_D_MAX": (5.5, "Å",
        "parallel π stacking: the distance between the centres of the two rings",
        "Salentin 2015 (PLIP); McGaughey 1998"),
    "PI_PAR_ANG_MAX": (30.0, "degrees",
        "parallel π stacking: the angle between the normals of the two planes",
        "Salentin 2015 (PLIP)"),
    "PI_PAR_OFFSET_MAX": (3.0, "Å",
        "parallel π stacking: the lateral offset (from the centre of a ring to the normal axis of the other, the lesser of "
        "the two)",
        "measured by the author"),
    "PI_T_D_MAX": (6.0, "Å",
        "T-shaped π stacking: the distance between the centres",
        "between PLIP (5.5) and ProLIF (6.5); measured by the author"),
    "PI_T_ANG_MIN": (50.0, "degrees",
        "T-shaped π stacking: the angle between the normals of the two planes",
        "Bouysset and Fiorucci 2021 (ProLIF, 50 to 90)"),
    "PI_T_OFFSET_MAX": (2.0, "Å",
        "T-shaped π stacking: the offset of the centre of a ring on the plane of the other (the lesser)",
        "Salentin 2015 (PLIP)"),
    "CATPI_D_MAX": (6.0, "Å",
        "cation-π: the distance from the centre of charge (the N of an ammonium, the central C of a guanidinium or an "
        "amidinium, the centre of the ring of an imidazolium or a pyridinium) to the centre of the ring",
        "Gallivan and Dougherty 1999"),
    "CATPI_THETA_MAX": (45.0, "degrees",
        "cation-π: the angle between the vector from the ring's centre to the cation and the normal",
        "Marshall et al. 2009; measured by the author"),
    "XB_D_EXTRA": (0.2, "Å",
        "halogen bond: what is allowed over the sum of the Bondi radii of X and A",
        "Auffinger 2004 (sum of radii); measured by the author"),
    "XB_CXA_MIN": (140.0, "degrees", "halogen bond: the angle C-X···A", "Scholfield 2013; Auffinger 2004"),
    "METAL_D_MAX": (2.8, "Å",
        "metal: the distance to a donor (N, O, S) of the first shell",
        "Harding 2001 and 2006; Zheng 2017; MCPB.py (cut_off 2.8)"),
    "METAL_D_MAX_CA": (3.0, "Å", "the same for Ca", "Harding 2006; measured by the author"),
    "METAL_D_MAX_SR": (3.1, "Å", "the same for Sr (its sphere is wider than that of Ca)",
        "Harding 2006; measured by the author"),
    "METAL_D_MAX_BA": (3.2, "Å", "the same for Ba", "Harding 2006; measured by the author"),
    "METAL_D_MAX_NA": (3.0, "Å", "the same for Na", "Harding 2002 (Na-O 2.42), with the margin of Ca"),
    "METAL_D_MAX_K": (3.4, "Å", "the same for K", "Harding 2002 (K-O 2.84), with the margin of Ca"),
    "METAL_D_MAX_RB": (3.5, "Å", "the same for Rb", "Shannon 1976 (sum of radii), with the margin of Ca"),
    "METAL_D_MAX_CS": (3.7, "Å", "the same for Cs", "Shannon 1976 (sum of radii), with the margin of Ca"),
    "METAL_D_MAX_TL": (3.5, "Å", "the same for Tl", "Shannon 1976 (sum of radii of Tl+), with the margin of Ca"),
    "METAL_D_MAX_F": (3.0, "Å", "the same for Y, the lanthanides, Th and U",
        "Shannon 1976 (sum of radii), with the margin of Ca"),
    "METAL_BEHIND": (0.5, "Å",
        "metal: an atom bonded to another that the same metal holds nearer by more than this is behind it, and is left out",
        "the outer O of a haem's O2: 1.81 and 2.68 Å from the iron"),
}
LIMIT = {name: row[0] for name, row in CRITERIA.items()}
# The metals whose sphere is wider than METAL_D_MAX: the most each may be from a donor, in Å.
WIDER = {z: LIMIT[name] for name, of in (
    ("METAL_D_MAX_CA", (20,)), ("METAL_D_MAX_SR", (38,)), ("METAL_D_MAX_BA", (56,)), ("METAL_D_MAX_NA", (11,)),
    ("METAL_D_MAX_K", (19,)), ("METAL_D_MAX_RB", (37,)), ("METAL_D_MAX_CS", (55,)), ("METAL_D_MAX_TL", (81,)),
    ("METAL_D_MAX_F", (39, *range(57, 72), 90, 92))) for z in of}
# The metals, by atomic number: all of elements.METALS, a table that ends at Rn, and Th and U, beyond it, by their distance.
METALS = frozenset(z for z, metal in enumerate(elements.METALS.tolist()) if metal).union(WIDER)
