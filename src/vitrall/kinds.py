"""What each residue is: by its name where the tables know it, and by what it is made of and bonded to.

- An ion is one atom, of a metal, F, Cl, Br or I, whatever its residue's name, or of any element with an ion's name.
- A water has a water's name and no carbon: SPC, OPC, T3P, TP3 and SOL are other molecules too.
- The names of three letters or fewer of the lipids are other molecules' too: a residue of one is a lipid when it is
  bonded to another with a lipid's name, or when LIPID_REPEATS residues or more have such names; never with a metal in it.
- A residue the tables do not tell is a link of a chain, protein or nucleic, when it has the atoms of one and is bonded
  as one to another residue that has them too (CHAINS).
- Else, it is a ligand; but a lipid when its name, one of no table, repeats LIPID_REPEATS times, as those of CHARMM-GUI
  do (PIMA), and it has a lipid's tails, or no bonds to tell (_lipid_shaped).
- A short chain that holds a residue the tables do not tell is one ligand, all of it (_whole_ligands).

The atoms and the bonds are gone through by numpy, all at once; in Python, only those of the residues looked at.
"""
from __future__ import annotations

import numpy as np

from .elements import METALS

# What a residue is, for colouring and for selections. Values are stable: the view uses them.
OTHER, PROTEIN, NUCLEIC, LIPID, WATER, ION, LIGAND = range(7)
CATEGORY_NAMES = ("other", "protein", "nucleic", "lipid", "water", "ion", "ligand")
LIPID_REPEATS = 10  # an unknown residue repeated this often, with a lipid's tails, is a membrane component
TAIL = 8  # the carbons one after the other, at least, of a lipid's tail
SHORT_NAME = 3  # letters: a lipid's name of these or fewer is another molecule's too (SPM, spermine)
SHORT_CHAIN = 10  # residues; fewer than this, with a ligand among them, make one ligand

_AMINO = {"ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE", "LEU", "LYS", "MET", "PHE",
          "PRO", "SER", "THR", "TRP", "TYR", "VAL", "HID", "HIE", "HIP", "HSD", "HSE", "HSP", "CYX", "CYM",
          "ASH", "GLH", "LYN", "ACE", "NME", "NHE", "FOR", "NH2", "MSE", "SEP", "TPO", "PTR"}
_NUCLEIC = {"DA", "DC", "DG", "DT", "A", "C", "G", "U", "RA", "RC", "RG", "RU", "DA5", "DA3", "DC5", "DC3",
            "DG5", "DG3", "DT5", "DT3", "RA5", "RA3", "RC5", "RC3", "RG5", "RG3", "RU5", "RU3"}
_WATER = {"WAT", "HOH", "DOD", "TIP3", "TIP4", "TIP5", "TIP", "SOL", "T3P", "T4P", "SPC", "SPCE", "TP3", "TP4", "TP5",
          "H2O", "OPC", "OPC3"}
_IONS = {"NA", "NA+", "CL", "CL-", "K", "K+", "SOD", "CLA", "POT", "MG", "MG2", "CA", "CAL", "ZN", "ZN2",
         "LI", "LI+", "RB", "CS", "BR", "IOD", "F", "CES", "FE2", "CU", "CU1", "MN", "CO", "NI", "CD"}
# Amber Lipid21 splits a lipid into head and tail residues; CHARMM names whole lipids.
_LIPIDS = {"PA", "PC", "OL", "PE", "PS", "PGR", "PGS", "PH-", "SA", "ST", "AR", "DHA", "CHL", "LA", "MY",
           "SPM", "LAL", "MYR", "PALM", "OLEO", "POPC", "POPE", "POPS", "POPG", "DOPC", "DOPE", "DPPC", "DMPC",
           "DLPC", "CHL1", "PSM", "SDPC", "DSPC", "POPA", "POPI", "PIP2", "CER"}

# The links of a chain: what they are, the two atoms that bond one to the next, and the atoms each of the two has.
CHAINS = ((PROTEIN, ("C", "N"), ("N", "CA", "C")),
          (NUCLEIC, ("O3'", "P"), ("C1'", "C3'", "C4'", "O3'")))

# The elements of which one atom alone is an ion: the metals, F, Cl, Br and I.
_IONIC = METALS.copy()
_IONIC[[9, 17, 35, 53]] = True


def residue_category(name: str, one_atom: bool = True) -> int:
    """What a residue is by its name; one of several atoms (one_atom False) is no ion, whatever its name: chlorophyll a
    is CLA, as CHARMM's chloride."""
    key = name.strip().upper()
    if key in _WATER:
        return WATER
    if key in _IONS and one_atom:
        return ION
    if key in _LIPIDS:
        return LIPID
    if key in _AMINO or (len(key) == 4 and key[0] in "NC" and key[1:] in _AMINO):
        return PROTEIN  # Amber names termini NALA, CALA
    if key in _NUCLEIC:
        return NUCLEIC
    return LIGAND


def categories(names: np.ndarray, elements: np.ndarray, residue_index: np.ndarray, residue_names: np.ndarray,
               chains: np.ndarray, bonds: np.ndarray) -> np.ndarray:
    """(r,) uint8: what each residue is, by the rules above. The arrays are a Structure's (model.py)."""
    count = residue_names.shape[0]
    atoms = np.bincount(residue_index, minlength=count)

    def holding(which: np.ndarray) -> np.ndarray:
        """The residues of these atoms (indices, or a mask of all)."""
        held = np.zeros(count, dtype=bool)
        held[residue_index[which]] = True
        return held

    table, inverse = np.unique(residue_names, return_inverse=True)
    name = inverse.reshape(-1)  # per residue, its name's index
    alone, whole = (np.array([residue_category(n, one) for n in table], dtype=np.uint8) for one in (True, False))
    kinds = np.where(atoms > 1, whole[name], alone[name])
    if (kinds == WATER).any():
        kinds[(kinds == WATER) & holding(elements == 6)] = LIGAND
    single = np.flatnonzero((atoms == 1)[residue_index])
    kinds[residue_index[single[_of(_IONIC, elements[single])]]] = ION

    lipid = (whole == LIPID)[name]  # those with a lipid's name, one that is an ion too (LA, lanthanum)
    unsure = (kinds == LIPID) & np.array([len(n.strip()) <= SHORT_NAME for n in table], dtype=bool)[name]
    pairs = ends = np.zeros((0, 2), dtype=np.int64)  # the bonds between residues, and the residues they are of
    if bonds.size and (unsure.any() or (kinds == LIGAND).any()):
        ends = residue_index[bonds]
        between = ends[:, 0] != ends[:, 1]
        pairs, ends = bonds[between], ends[between]
    if unsure.any():
        told = np.full(count, np.count_nonzero(lipid) >= LIPID_REPEATS)
        told[ends[lipid[ends].all(axis=1)]] = True
        kinds[unsure & ~(told & ~holding(_of(METALS, elements)))] = LIGAND

    unknown = kinds == LIGAND  # those the tables do not tell, whatever the rules below say of them
    asked = unknown[ends].any(axis=1)
    linked = _links(names, residue_index, pairs[asked], ends[asked], count)
    for kind, links in linked.items():
        kinds[unknown & links] = kind

    left = (kinds == LIGAND) & ~unsure
    repeated = np.bincount(name[left], minlength=table.size) >= LIPID_REPEATS
    if repeated.any():
        # One residue of each is looked at, the first of those with the most atoms: a model may lack some.
        own = np.flatnonzero(left & repeated[name])
        own = own[np.argsort(-atoms[own], kind="stable")]
        found, first = np.unique(name[own], return_index=True)
        shaped = np.zeros(table.size, dtype=bool)
        shaped[found] = _lipid_shaped(own[first], elements, residue_index, bonds, count)
        kinds[left & shaped[name]] = LIPID
    kinds[_whole_ligands(chains, unknown, unknown & linked[NUCLEIC]) & (kinds != WATER) & (kinds != ION)] = LIGAND
    return kinds


def _of(those: np.ndarray, elements: np.ndarray) -> np.ndarray:
    """Whether each atom's element is one of those of a table with an entry per element, whose last is none of them."""
    return those[np.minimum(elements, those.size - 1)]


def _links(names: np.ndarray, residue_index: np.ndarray, pairs: np.ndarray, ends: np.ndarray,
           count: int) -> dict[int, np.ndarray]:
    """Of each of CHAINS, the residues that are links of one: those with its atoms that one of these bonds joins, as it
    joins them, to another with its atoms. pairs: (k, 2) atoms bonded, of two residues; ends: (k, 2) those residues."""
    linked = {kind: np.zeros(count, dtype=bool) for kind, _, _ in CHAINS}
    if not pairs.size:
        return linked

    def called(atoms: np.ndarray) -> np.ndarray:
        """These atoms' names, with the ' that old files write *."""
        return np.char.replace(np.char.upper(np.char.strip(names[atoms].astype(str))), "*", "'")

    one, other = called(pairs[:, 0]), called(pairs[:, 1])
    for kind, (head, tail), backbone in CHAINS:
        joined = ends[((one == head) & (other == tail)) | ((one == tail) & (other == head))]
        if not joined.size:
            continue
        whole = np.zeros(count, dtype=bool)
        whole[joined] = True
        atoms = np.flatnonzero(whole[residue_index])
        said = called(atoms)
        for atom in backbone:
            has = np.zeros(count, dtype=bool)
            has[residue_index[atoms[said == atom]]] = True
            whole &= has
        linked[kind][joined[whole[joined].all(axis=1)]] = True
    return linked


def _whole_ligands(chains: np.ndarray, unknown: np.ndarray, nucleotides: np.ndarray) -> np.ndarray:
    """The residues of the short chains that are one ligand: of fewer than SHORT_CHAIN residues, one of them unknown to
    the tables (6LU7's inhibitor N3, chain C: 02J ALA VAL LEU PJE 010), and none a nucleotide unknown to them: a short
    piece of RNA with a modified base is nucleic. How often a name occurs elsewhere does not decide it. Chains with a
    blank chain id are left alone (a file without chain ids holds everything in one "chain")."""
    ids, inverse, sizes = np.unique(chains, return_inverse=True, return_counts=True)
    of = inverse.reshape(-1)
    named = np.array([str(c).strip() != "" for c in ids], dtype=bool)
    holds, spared = (np.bincount(of[which], minlength=ids.size) > 0 for which in (unknown, nucleotides))
    return ((sizes < SHORT_CHAIN) & named & holds & ~spared)[of]


# The atoms of a residue, or some of them, each with those it is bonded to there.
Graph = dict[int, set[int]]


def _in_rings(near: Graph) -> set[int]:
    """The atoms of a ring: of every bond that closes one, those on the two ways up to where they meet."""
    ringed: set[int] = set()
    above: dict[int, int] = {}
    depth: dict[int, int] = {}
    for start in near:
        if start in depth:
            continue
        above[start], depth[start] = start, 0
        reached = [start]
        for atom in reached:  # it grows as it is gone through
            for other in near[atom]:
                if other not in depth:
                    above[other], depth[other] = atom, depth[atom] + 1
                    reached.append(other)
                elif other != above[atom]:
                    a, b = atom, other
                    ringed.update((a, b))
                    while a != b:
                        if depth[a] < depth[b]:
                            a, b = b, a
                        a = above[a]
                        ringed.add(a)
    return ringed


def _reached(near: Graph, start: int) -> dict[int, int]:
    """The atoms reached from one, the farthest last: how many there are on the way to each, both ends counted."""
    way = {start: 1}
    reached = [start]
    for atom in reached:
        for other in near[atom]:
            if other not in way:
                way[other] = way[atom] + 1
                reached.append(other)
    return way


def _chains(near: Graph) -> list[int]:
    """Of each piece of a graph without rings, the atoms of its longest chain."""
    lengths = []
    left = set(near)
    while left:
        end = list(_reached(near, next(iter(left))))[-1]
        way = _reached(near, end)
        lengths.append(max(way.values()))
        left -= way.keys()
    return lengths


def _lipid_shaped(residues: np.ndarray, elements: np.ndarray, residue_index: np.ndarray, bonds: np.ndarray,
                  count: int) -> np.ndarray:
    """Whether each of these residues has a lipid's shape: two tails, or one and no ring. A tail is TAIL carbons or
    more joined one to the next, each bonded to carbons and hydrogens alone and in no ring; a chain that branches is
    one. A residue without bonds of its own has no shape to deny it."""
    near: dict[int, Graph] = {r: {} for r in residues.tolist()}
    mixed: set[int] = set()  # the atoms bonded to something else than carbon and hydrogen
    looked = np.zeros(count, dtype=bool)
    looked[residues] = True
    atoms = looked[residue_index]
    for pair in bonds[atoms[bonds].any(axis=1)].tolist():
        for one, other in (pair, pair[::-1]):
            residue = int(residue_index[one])
            if elements[other] not in (1, 6):
                mixed.add(one)
            if residue in near and residue_index[other] == residue:
                near[residue].setdefault(one, set()).add(other)
    shaped = []
    for graph in near.values():
        ringed = _in_rings(graph)
        plain = {a for a in graph if elements[a] == 6 and a not in mixed and a not in ringed}
        tails = sum(length >= TAIL for length in _chains({a: graph[a] & plain for a in plain}))
        shaped.append(not graph or tails >= (2 if ringed else 1))
    return np.array(shaped, dtype=bool)
