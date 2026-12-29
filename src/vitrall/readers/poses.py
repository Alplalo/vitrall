"""Docking results as lists of poses: AutoDock Vina PDBQT, SDF (V2000 and V3000) and MOL2.

Each molecule (SDF record, MOL2 molecule) or model (PDBQT) is a Pose: its structure, a title,
a score when the file gives one, and the file's data fields. SDF and MOL2 bonds are the file's;
PDBQT bonds come from distances.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .. import elements
from ..bonds import settle_points
from ..model import ION, LIGAND, NUCLEIC, PROTEIN, WATER, Structure, residue_category
from .pdb import assemble
from .rough import residue_number


@dataclass
class Pose:
    structure: Structure
    title: str
    score: float | None
    properties: dict[str, str]


# SDF data fields that carry a docking score, in order of preference (compared case-insensitively).
SCORE_FIELDS = ("minimizedAffinity", "docking_score", "vina_score", "score")

# MOL2 types, in any capitals: the points that are no atom, and SYBYL's that name no element.
_POINTS = {"EP", "LP"}
_NO_ELEMENT = _POINTS | {"DU", "ANY", "HAL", "HET", "HEV"}
# The element symbols in their exact capitals (not X, none's), and deuterium's and tritium's.
_SYMBOL = {symbol: z for z, symbol in enumerate(elements.SYMBOLS) if z} | {"D": 1, "T": 1}
# A force field's type that is an ion's: its symbol, before its charge.
_ION_TYPE = re.compile(r"([A-Za-z]{1,2})(?:\d*[+-]|[+-]\d+)")
# A name that ends in digits, with an insertion letter after them or none.
_NUMBERED = re.compile(r"(.*?)([0-9]+)([A-Za-z]?)")

# AutoDock atom types that are not element symbols; any other type is read as one, except W (water).
_AUTODOCK = {"A": 6, "C": 6, "N": 7, "NA": 7, "NS": 7, "O": 8, "OA": 8, "OS": 8, "S": 16, "SA": 16,
             "H": 1, "HD": 1, "HS": 1, "G0": 6, "G1": 6, "G2": 6, "G3": 6, "CG0": 6, "CG1": 6, "CG2": 6, "CG3": 6,
             "W": 0}

_DATA_NAME = re.compile(r"<([^>]*)>")


def _element(symbol: str) -> int:
    return elements.NUMBER.get(symbol.strip().upper(), 0)


def _unique_bonds(pairs: list[tuple[int, int]]) -> np.ndarray:
    """(m, 2) int32, i < j, sorted and unique."""
    found = sorted({(min(i, j), max(i, j)) for i, j in pairs if i != j})
    return np.array(found, dtype=np.int32).reshape(-1, 2)


def _structure(title: str, names: list[str], numbers: list[int], positions: list, bonds: np.ndarray,
               residue_index: list[int] | None = None, residue_names: list[str] | None = None,
               residue_numbers: list[int] | None = None, charges: list[float] | None = None,
               insertions: list[str] | None = None, points: list[bool] | None = None) -> Structure:
    """A Structure from a file that declares its bonds; one residue LIG 1 unless residues are given. points: whether the
    file says of each atom that it is none."""
    n = len(names)
    if residue_index is None:
        residue_index, residue_names, residue_numbers = [0] * n, ["LIG"], [1]
    structure = Structure(
        title=title,
        names=np.array(names, dtype=str),
        elements=np.array(numbers, dtype=np.uint8),
        residue_index=np.array(residue_index, dtype=np.int32),
        residue_names=np.array(residue_names, dtype=str),
        residue_numbers=np.array(residue_numbers, dtype=np.int32),
        chains=np.array([""] * len(residue_names), dtype=str),
        positions=np.array(positions, dtype=np.float32).reshape(n, 3),
        bonds=bonds,
        charges=None if charges is None else np.array(charges, dtype=np.float32),
        insertions=np.array(insertions, dtype=str) if insertions and any(insertions) else None,
    )
    structure.check()
    settle_points(structure, None if points is None else np.array(points, dtype=bool))
    return structure


# ---------------------------------------------------------------------------------------------- SDF

def _v2000(lines: list[str], counts: str) -> tuple[list[str], list[int], list, list[tuple[int, int]]]:
    atoms, bonds = int(counts[0:3]), int(counts[3:6])
    names, numbers, positions, pairs = [], [], [], []
    for line in lines[4:4 + atoms]:
        symbol = line[31:34].strip()
        names.append(symbol)
        numbers.append(_element(symbol))
        positions.append((float(line[0:10]), float(line[10:20]), float(line[20:30])))
    for line in lines[4 + atoms:4 + atoms + bonds]:
        pairs.append((int(line[0:3]) - 1, int(line[3:6]) - 1))
    return names, numbers, positions, pairs


def _v3000(lines: list[str]) -> tuple[list[str], list[int], list, list[tuple[int, int]]]:
    # Logical V30 lines: a line ending in '-' continues on the next V30 line.
    logical, pending = [], None
    for line in lines[4:]:
        if line.startswith("M  END"):
            break
        if not line.startswith("M  V30"):
            continue
        content = line[7:].rstrip()
        if pending is not None:
            content = pending + content
            pending = None
        if content.endswith("-"):
            pending = content[:-1]
            continue
        logical.append(content.strip())
    if pending is not None:
        logical.append(pending.strip())

    names, numbers, positions, ids, bond_ids = [], [], [], {}, []
    block = None
    for content in logical:
        upper = content.upper()
        if upper.startswith("BEGIN "):
            block = upper.split()[1]
            continue
        if upper.startswith("END "):
            block = None
            continue
        tokens = content.split()
        if block == "ATOM":
            ids[tokens[0]] = len(names)
            names.append(tokens[1])
            numbers.append(_element(tokens[1]))
            positions.append((float(tokens[2]), float(tokens[3]), float(tokens[4])))
        elif block == "BOND":
            bond_ids.append((tokens[2], tokens[3]))
    pairs = [(ids[a], ids[b]) for a, b in bond_ids]
    return names, numbers, positions, pairs


def _data_fields(lines: list[str]) -> list[tuple[str, str]]:
    """(NAME, value) for each data field after 'M  END', in file order."""
    start = next((k + 1 for k, line in enumerate(lines) if line.startswith("M  END")), len(lines))
    fields, k = [], start
    while k < len(lines):
        line = lines[k]
        k += 1
        match = _DATA_NAME.search(line) if line.startswith(">") else None
        if match is None:
            continue
        value = []
        while k < len(lines) and lines[k].strip():
            value.append(lines[k])
            k += 1
        fields.append((match.group(1), "\n".join(value)))
    return fields


def _score(fields: list[tuple[str, str]]) -> float | None:
    for wanted in SCORE_FIELDS:
        for name, value in fields:
            if name.lower() == wanted.lower():
                try:
                    return float(value)
                except ValueError:
                    continue
    return None


def _sdf_records(text: str) -> list[list[str]]:
    records, current = [], []
    for line in text.splitlines():
        if line.rstrip() == "$$$$":
            records.append(current)
            current = []
        else:
            current.append(line)
    records.append(current)
    while records and not any(line.strip() for line in records[-1]):
        records.pop()
    return records


def read_sdf(path: str | Path) -> list[Pose]:
    path = Path(path)
    poses = []
    for k, lines in enumerate(_sdf_records(path.read_text(encoding="utf-8", errors="replace")), start=1):
        if len(lines) < 4:
            raise ValueError(f"{path}: record {k} ends before its counts line")
        title = lines[0].strip() or f"{path.stem} {k}"
        counts = lines[3]
        if "V3000" in counts:
            names, numbers, positions, pairs = _v3000(lines)
        else:
            names, numbers, positions, pairs = _v2000(lines, counts)
        fields = _data_fields(lines)
        structure = _structure(title, names, numbers, positions, _unique_bonds(pairs))
        poses.append(Pose(structure, title, _score(fields), dict(fields)))
    return poses


# --------------------------------------------------------------------------------------------- MOL2

def _of_force_field(kind: str, name: str, named: int, alone: bool) -> int:
    """The element of an atom by its type in a force field (Amber's, GAFF, GLYCAM, CHARMM's, OPLS), the first of these that
    tells it. named: the element its name and its residue's say, 0 for none; alone: whether it is all its residue."""
    key = kind.upper()
    if key in _POINTS:
        return 0
    # An ester's carbon is CL too, in CHARMM's lipids.
    if key == "BR" or (key == "CL" and (kind != "CL" or name.upper().startswith("CL"))):
        return elements.NUMBER[key]
    if (ion := _ION_TYPE.fullmatch(kind)) and (number := _element(ion[1])):
        return number
    if named and (alone or key.startswith(elements.SYMBOLS[named].upper())):
        return named
    if key[:1] in "HCNOFPSIB" and not key.startswith("OPLS"):
        return _element(key[:1])
    return named


def _type_elements(types: list[str], names: list[str], residues: list[str], alone: list[bool]) -> list[int]:
    """The elements of a MOL2 molecule's atoms, by their types, which are SYBYL's when some has a dot or all are element
    symbols; else, and for one of SYBYL's that is no symbol, a force field's. Per atom, too: its name, its residue's, and
    whether it is all its residue."""
    kinds = [kind.split(".")[0] for kind in types]
    said = [0 if kind.upper() in _NO_ELEMENT else _SYMBOL.get(kind) for kind in kinds]  # None: no symbol
    sybyl = any("." in kind for kind in types) or None not in said
    named = elements.from_names(names, residues).tolist()
    return [number if sybyl and number is not None else _of_force_field(kind, name, by_name, single)
            for kind, number, name, by_name, single in zip(kinds, said, names, named, alone)]


def _numbered(name: str, atoms: list[str]) -> tuple[str, int, str] | None:
    """A substructure's name as its residue's name, number and insertion code, when kinds.py knows what is before the
    digits that end it: a protein's residue, a water, an ion of one atom, or a nucleotide of two letters or more with its
    C1'. None otherwise. atoms: the names of its atoms."""
    if not (match := _NUMBERED.fullmatch(name)):
        return None
    before, digits, code = match.groups()

    def kind(residue: str) -> int:
        said = residue_category(residue, len(atoms) == 1)
        if said == NUCLEIC:
            return NUCLEIC if len(residue) > 1 and any(atom.replace("*", "'").upper() == "C1'" for atom in atoms) else LIGAND
        return said if said in (PROTEIN, WATER, ION) else LIGAND

    def told(ways: list[tuple[str, str]]) -> list[tuple[str, int]]:
        return [(residue, int(number)) for residue, number in ways if kind(residue) != LIGAND and abs(int(number)) < 2 ** 31]

    # A - is the ion's charge (Cl-402), else the number's sign; and the first digits may be the name's (NH2, TIP3).
    cuts = [(before + digits[:k], digits[k:]) for k in range(1, len(digits))]
    known = told([(before, digits), *([(before[:-1], f"-{digits}")] if before.endswith("-") else []),
                  *(cut for cut in cuts if cut[1][0] != "0")])
    # A number that is 0 or begins with it (TP40, TP4001) only when no other way is known (OPC301 is OPC 301), and never an
    # ion's: FE201 is no FE2.
    known = known or told([cut for cut in cuts if cut[1][0] == "0" and kind(cut[0]) != ION])
    if not known:
        return None
    # DA53 is DA 53 and ZN215 ZN 215; but TIP3401 is TIP3 401, the whole name of that water.
    return *(known[-1] if kind(known[-1][0]) == WATER else known[0]), code


def _own_numbers(names: list[str], found: list[tuple[str, int, str] | None], atoms: list[list[str]]) -> bool:
    """Whether the residues of a molecule have their numbers in their names: whether one has whose name cannot be whole,
    being none that kinds.py knows (DC3, TIP3) and of more than three characters. found: _numbered of each name."""
    return any(split and len(name) > 3 and residue_category(name, len(own)) == LIGAND
               for name, split, own in zip(names, found, atoms))


def _substructures(keys: list[tuple], names: list[str], pairs: list[tuple[int, int]]) -> tuple[list[int], list[int]]:
    """Each atom's residue, and each residue's first atom. keys: each atom's substructure, its id and name.

    Consecutive atoms of one substructure are a residue. Those of one that has come before, as the hydrogens and the points
    that a program adds after all the rest, are of that same residue when it has none of their names, or when each is bonded
    to it. Else they are another: Open Babel writes a residue's number as its id, so those of two equal chains share it. Of
    several such residues, an atom's is the one it is bonded to, or the first without its name.
    """
    near: dict[int, list[int]] = {}
    for i, j in pairs:
        near.setdefault(i, []).append(j)
        near.setdefault(j, []).append(i)
    index: list[int] = []
    starts: list[int] = []
    held: list[set[str]] = []  # the names of each residue's atoms
    opened: dict[tuple, list[int]] = {}  # the residues of each substructure
    k = 0
    while k < len(keys):
        end = k + 1
        while end < len(keys) and keys[end] == keys[k]:
            end += 1
        own, homes = names[k:end], opened.setdefault(keys[k], [])
        bonded = [next((index[other] for other in near.get(atom, ()) if other < k and index[other] in homes), None)
                  for atom in range(k, end)]
        if homes and (None not in bonded or any(held[r].isdisjoint(own) for r in homes)):
            for name, residue in zip(own, bonded):
                if residue is None:
                    residue = next((r for r in homes if name not in held[r]), homes[-1])
                held[residue].add(name)
                index.append(residue)
        else:
            homes.append(len(starts))
            index += [len(starts)] * len(own)
            starts.append(k)
            held.append(set(own))
        k = end
    return index, starts


def _mol2_pose(path: Path, k: int, title_line: str | None, atoms: list[list[str]],
               bonds: list[list[str]]) -> Pose:
    title = (title_line or "").strip() or f"{path.stem} {k}"
    names, types, positions, ids = [], [], [], {}
    keys: list[tuple[str | None, str | None]] = []  # each atom's substructure: its id and its name
    charges: list[float] | None = []
    for tokens in atoms:
        ids[tokens[0]] = len(names)
        names.append(tokens[1])
        positions.append((float(tokens[2]), float(tokens[3]), float(tokens[4])))
        types.append(tokens[5])
        keys.append((tokens[6] if len(tokens) > 6 else None, tokens[7] if len(tokens) > 7 else None))
        if charges is not None:
            try:
                charges.append(float(tokens[8]))
            except (IndexError, ValueError):
                charges = None
    pairs = [(ids[tokens[1]], ids[tokens[2]]) for tokens in bonds]
    if not names:
        return Pose(_structure(title, [], [], [], _unique_bonds(pairs)), title, None, {})
    residue_index, starts = _substructures(keys, names, pairs)
    residue_names, residue_numbers = [], []
    for subst_id, subst_name in (keys[start] for start in starts):
        residue_names.append(subst_name if subst_name is not None else "LIG")
        try:
            residue_numbers.append(int(subst_id) if subst_id is not None else 1)
        except ValueError:
            residue_numbers.append(1)
    held: list[list[str]] = [[] for _ in starts]  # the names of each residue's atoms
    for r, name in zip(residue_index, names):
        held[r].append(name)
    found = [_numbered(name, own) for name, own in zip(residue_names, held)]
    called = [split[0] if split else name for name, split in zip(residue_names, found)]
    numbers = _type_elements(types, names, [called[r] for r in residue_index], [len(held[r]) == 1 for r in residue_index])
    # What has a carbon is no water, though it is called as one (SPC1).
    carbon = {r for r, number in zip(residue_index, numbers) if number == 6}
    found = [None if split and r in carbon and residue_category(split[0]) == WATER else split for r, split in enumerate(found)]
    insertions = [""] * len(residue_names)
    if _own_numbers(residue_names, found, held):
        for r, split in enumerate(found):
            if split:
                residue_names[r], residue_numbers[r], insertions[r] = split
    points = [kind.split(".")[0].upper() in _POINTS for kind in types]
    structure = _structure(title, names, numbers, positions, _unique_bonds(pairs), residue_index,
                           residue_names, residue_numbers, charges, insertions, points)
    return Pose(structure, title, None, {})


def read_mol2(path: str | Path) -> list[Pose]:
    path = Path(path)
    molecules: list[dict] = []
    section = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("#"):  # comments (DOCK's '##########' metadata), anywhere
            continue
        if line.startswith("@<TRIPOS>"):
            section = line[len("@<TRIPOS>"):].strip().upper()
            if section == "MOLECULE":
                molecules.append({"title": None, "atoms": [], "bonds": []})
            continue
        if not molecules:
            continue
        molecule = molecules[-1]
        if section == "MOLECULE":
            if molecule["title"] is None:
                molecule["title"] = line
            continue
        tokens = line.split()
        if not tokens:
            continue
        if section == "ATOM":
            molecule["atoms"].append(tokens)
        elif section == "BOND":
            molecule["bonds"].append(tokens)
    return [_mol2_pose(path, k, m["title"], m["atoms"], m["bonds"]) for k, m in enumerate(molecules, start=1)]


# -------------------------------------------------------------------------------------------- PDBQT

def _autodock_element(kind: str) -> int:
    key = kind.strip()
    if key in _AUTODOCK:  # exact spelling: NA is a nitrogen acceptor, Na is sodium
        return _AUTODOCK[key]
    return elements.NUMBER.get(key.upper(), 0)


def _pdbqt_pose(path: Path, k: int, records: list[str], remarks: list[str]) -> Pose:
    title = f"{path.stem} model {k}"
    names = [line[12:16].strip() for line in records]
    residue_names = [line[16:21].strip() for line in records]
    chains = [line[21].strip() for line in records]
    decoded = {f: residue_number(f) for f in {line[22:27] for line in records}}
    residue_numbers = [decoded[line[22:27]][0] for line in records]
    insertions = [decoded[line[22:27]][1] for line in records]
    positions = np.array([(float(line[30:38]), float(line[38:46]), float(line[46:54])) for line in records],
                         dtype=np.float64).reshape(-1, 3)
    # The type is in columns 78-79; Vina's three-letter macrocycle types (CG0-CG3) run on into column 80.
    numbers = np.array([_autodock_element(line[77:80]) for line in records], dtype=np.uint8)
    structure = assemble(title, names, numbers, chains, residue_numbers, insertions, residue_names, positions,
                         None, 1)
    try:
        structure.charges = np.array([float(line[70:76]) for line in records], dtype=np.float32)
    except ValueError:
        structure.charges = None

    score, properties = None, {}
    for remark in remarks:
        if remark.startswith("REMARK VINA RESULT:"):
            values = remark[len("REMARK VINA RESULT:"):].split()
            try:
                score = float(values[0])
            except (IndexError, ValueError):
                score = None
            if len(values) >= 2:
                properties["rmsd_lb"] = values[1]
            if len(values) >= 3:
                properties["rmsd_ub"] = values[2]
            break
    return Pose(structure, title, score, properties)


def read_pdbqt(path: str | Path) -> list[Pose]:
    path = Path(path)
    lines = path.read_text(encoding="ascii", errors="replace").splitlines()
    has_models = any(line.startswith("MODEL") for line in lines)
    models: list[tuple[list[str], list[str]]] = []
    inside = not has_models
    if inside:
        models.append(([], []))
    for line in lines:
        if line.startswith("MODEL"):
            models.append(([], []))
            inside = True
        elif line.startswith("ENDMDL"):
            inside = False
        elif not inside:
            continue
        elif line.startswith("ATOM  ") or line.startswith("HETATM"):
            models[-1][0].append(line.ljust(80))
        elif line.startswith("REMARK"):
            models[-1][1].append(line)
    if not has_models and not models[0][0]:
        return []
    return [_pdbqt_pose(path, k, records, remarks) for k, (records, remarks) in enumerate(models, start=1)]


# --------------------------------------------------------------------------------------------------

def read_poses(path: str | Path) -> list[Pose]:
    """One Pose per molecule or model, in file order, by the reader registered for the file's extension
    (case-insensitive) as 'poses' in vitrall.readers."""
    from . import find  # vitrall.readers imports this module

    poses = find("poses", path).load(path)
    if all(pose.structure.atom_count == 0 for pose in poses):
        raise ValueError(f"{path}: no molecule")
    return poses
