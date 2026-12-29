"""PDB files (wwPDB format v3.3), as the PDB, cpptraj and CHARMM-GUI write them, and as others do (rough.py).

Only the ATOM and HETATM records of the first model are read, each residue at one location (locations.py); bonds come
from distances and, inside standard residues, from templates by atom name. The LINK records say what the metals are
bonded to.
"""
from __future__ import annotations

from collections.abc import Iterable, Sequence
from pathlib import Path

import numpy as np

from .. import bonds as bond_perception
from .. import elements
from ..model import LIGAND, Structure, residue_category
from .locations import atoms_read, is_hydrogen, places
from .rough import first_frame, hybrid36, long_chains, one_column, readable  # noqa: F401  (hybrid36: for its callers)


def assemble(title: str, names: list[str], numbers: np.ndarray, chains: list[str], residue_numbers: list[int],
             insertions: list[str], residue_names: list[str], positions: np.ndarray, box, models: int,
             declared: list[tuple[int, int]] | None = None, elsewhere: int = 0, unread: list[int] | None = None,
             components: dict[str, dict[str, int]] | None = None) -> Structure:
    """A Structure from per-atom fields, in the file's atom order.

    A run is consecutive atoms with the same key (chain, residue number, insertion code, residue name). A run of
    hydrogens only whose key an earlier residue has joins the latest such residue, as Open Babel writes a protonated
    receptor's hydrogens after all its heavy atoms; any other run (a second water numbered like the first: numbers
    wrap in large systems) is a residue of its own. residue_index is then not monotonic where a run joins an earlier
    residue; each residue keeps the name, number, insertion code and chain of its first run. Bonds are perceived as for any file; a
    hydrogen of a joined run then keeps one bond only, to the nearest heavy atom of its own residue it is bonded to.

    declared: the pairs of atoms the file links (none: an empty list), with which the metals are given their bonds to
    other residues (bonds.coordination); None for a format that is not asked for them (PDBQT): they are given none.

    models, elsewhere and unread: how many models the file has, how many atoms of this one are not here, being at other
    locations, and what rough.told says of those that cannot be read; components: how many hydrogens each heavy atom of a
    ligand has by the file's record of it, {residue name: {atom name: how many}}. All kept in `extra`, for the scene's header.
    """
    n = len(names)
    numbers = np.asarray(numbers, dtype=np.uint8)
    starts: list[int] = []  # each residue's first atom
    latest: dict[tuple, int] = {}  # the latest residue with each key
    residue_index = np.zeros(n, dtype=np.int32)
    joined = np.zeros(n, dtype=bool)  # the hydrogens of runs that joined an earlier residue
    k = 0
    while k < n:
        key = (chains[k], residue_numbers[k], insertions[k], residue_names[k])
        end = k + 1
        while end < n and (chains[end], residue_numbers[end], insertions[end], residue_names[end]) == key:
            end += 1
        if key in latest and bool(np.all(numbers[k:end] == 1)):
            residue = latest[key]
            joined[k:end] = True
        else:
            residue = len(starts)
            starts.append(k)
            latest[key] = residue
        residue_index[k:end] = residue
        k = end
    structure = Structure(
        title=title,
        names=np.array(names, dtype=str),
        elements=numbers,
        residue_index=residue_index,
        residue_names=np.array([residue_names[k] for k in starts], dtype=str),
        residue_numbers=np.array([residue_numbers[k] for k in starts], dtype=np.int32),
        chains=np.array([chains[k] for k in starts], dtype=str),
        positions=np.asarray(positions, dtype=np.float32).reshape(n, 3),
        bonds=np.zeros((0, 2), dtype=np.int32),
        box=box,
        extra={"models": models, "elsewhere": elsewhere} | ({"unread": unread} if unread else {})
        | ({"components": components} if components else {}),
        insertions=np.array([insertions[k] for k in starts], dtype=str) if any(insertions) else None,
    )
    structure.bonds = bond_perception.perceive(structure.positions, structure.elements, structure.residue_index,
                                               structure.categories(), names=structure.names,
                                               residue_names=structure.residue_names)
    if joined.any():
        structure.bonds = _one_bond_each(structure.bonds, joined, structure.positions, structure.elements,
                                         structure.residue_index)
    if declared is not None:
        held = bond_perception.coordination(structure.positions, structure.elements, structure.residue_index,
                                            structure.bonds, declared)
        structure.coordination = held if held.size else None
    bond_perception.settle_points(structure)
    structure.check()
    return structure


# An atom as a file names it: what tells it from the others, and its alternate location, "" for none.
Named = tuple[tuple, str]


def linked(links: Sequence[tuple[Named, Named]], *namings: Iterable[Named]) -> list[tuple[int, int]]:
    """The pairs of atoms, by index, that the links name. Each naming names every atom read, in order (a file may name
    them in more than one way). A link is left out when an end is no atom read, or names another alternate location
    than the one read; an end that names none is the atom of any. Of several atoms named alike, the first."""
    wanted = {key for ends in links for key, _ in ends}
    found: dict[tuple, tuple[int, str]] = {}
    for naming in namings if wanted else ():
        for k, (key, location) in enumerate(naming):
            if key in wanted:
                found.setdefault(key, (k, location))
    pairs = []
    for ends in links:
        atoms = [found[key][0] for key, location in ends if key in found and location in ("", found[key][1])]
        if len(atoms) == 2:
            pairs.append((atoms[0], atoms[1]))
    return pairs


def _named(columns: str) -> Named:
    """The atom that columns 13 to 27 of an ATOM record name, or those a LINK record has laid out alike (13 to 27, 43 to
    57): by its name, residue name, chain, number and insertion code."""
    return (columns[:4].strip(), columns[5:9].strip(), columns[9], columns[10:14].strip(), columns[14]), columns[4].strip()


def _one_bond_each(bonds: np.ndarray, hydrogens: np.ndarray, positions: np.ndarray, numbers: np.ndarray,
                   residue_index: np.ndarray) -> np.ndarray:
    """The bonds, with each of these hydrogens bonded only to the nearest heavy atom (atomic number above 1, so not a
    virtual site) of its own residue among those it is bonded to: a short contact between residues (a
    carboxyl-carboxyl hydrogen bond) does not give it a second."""
    if not bonds.size:
        return bonds
    a, b = bonds[:, 0].astype(np.int64), bonds[:, 1].astype(np.int64)
    touching = hydrogens[a] | hydrogens[b]
    kept = bonds[~touching]
    h = np.concatenate([a[touching & hydrogens[a]], b[touching & hydrogens[b]]])
    other = np.concatenate([b[touching & hydrogens[a]], a[touching & hydrogens[b]]])
    eligible = (numbers[other] > 1) & (residue_index[other] == residue_index[h])
    h, other = h[eligible], other[eligible]
    if h.size:
        d2 = np.sum((positions[h].astype(np.float64) - positions[other].astype(np.float64)) ** 2, axis=1)
        order = np.lexsort((d2, h))  # by hydrogen, then nearest first
        h, other = h[order], other[order]
        _, first = np.unique(h, return_index=True)
        h, other = h[first], other[first]
    chosen = np.stack([np.minimum(h, other), np.maximum(h, other)], axis=1).astype(np.int32)
    merged = np.concatenate([kept.astype(np.int32), chosen])
    n = np.int64(positions.shape[0])
    keys = np.unique(merged[:, 0].astype(np.int64) * n + merged[:, 1].astype(np.int64))  # sorted by i, then j
    return np.stack([keys // n, keys % n], axis=1).astype(np.int32)


def element_numbers(symbols: list[str], names: list[str], residue_names: list[str]) -> np.ndarray:
    """Atomic numbers from element symbols (any case); from the atom names where a symbol is blank or unknown."""
    said, each = np.unique(np.array(symbols, dtype=str), return_inverse=True)
    numbers = np.array([elements.NUMBER.get(s.strip().upper(), 0) for s in said.tolist()], dtype=np.uint8)[each.reshape(-1)]
    missing = numbers == 0
    if missing.any():
        numbers[missing] = elements.from_names(np.array(names, dtype=str)[missing], np.array(residue_names, dtype=str)[missing])
    return numbers


def _box(line: str):
    try:
        values = [float(line[6:15]), float(line[15:24]), float(line[24:33]),
                  float(line[33:40]), float(line[40:47]), float(line[47:54])]
    except ValueError:
        return None
    if min(values[:3]) <= 1.0:
        return None  # NMR entries carry a 1 x 1 x 1 cell
    return np.array(values, dtype=np.float64)


def _occupancy(line: str) -> float | None:
    """The occupancy of an ATOM record, None where it has no number."""
    try:
        return float(line[54:60])
    except ValueError:
        return None


def _known(residue_name: str) -> bool:
    return residue_category(residue_name) != LIGAND


def _located(run: list[str]) -> set[str]:
    """Of the records of one place, the characters of column 17 that are alternate locations. Where there are
    none, one that is not blank is the first of a four-letter residue name, which cpptraj starts there. Nothing but the
    place tells, so it is read alike in any file:
    - one character, in all: a location when an atom is there in part, or before a name the tables know, the four letters
      being none ("AHOH"; but not N or C, which Amber puts before the residues at the ends of a chain: "CALA")
    - several, the blank one of them: locations ("ASER" and "BSER", "1ATP" and "2ADP"), unless the four-letter names are
      all known ("TIP3" and "DPPC" numbered alike), or nothing is there twice, nor in part: no name after two of the
      characters, no atom's name under two, no occupancy below 1 ("PIMA" and "QUOL")"""
    characters = {line[16] for line in run}
    if characters == {" "}:
        return set()
    words = {line[16:21] for line in run}
    if len(characters) == 1:
        named = not characters & {"N", "C"} and any(_known(word[1:]) and not _known(word) for word in words)
        return characters if named or any(0 < (_occupancy(line) or 0) < 1 for line in run) else set()
    if all(_known(word) for word in words if word[0] != " "):
        return set()
    atoms = {(line[16], line[12:16].strip()) for line in run}
    if (len({word[1:].strip() for word in words}) == len(words) and len({name for _, name in atoms}) == len(atoms)
            and not any((share := _occupancy(line)) is not None and share < 1 for line in run)):
        return set()
    return {character for character in characters if character.isalnum()}


def _locations(records: list[str]) -> tuple[list[str], list[list[int]]]:
    """The alternate location of each record, "" for none, told place by place, and the places (locations.py)."""
    locations = [""] * len(records)
    if all(line[16] == " " for line in records):
        return locations, []
    found = places([line[21:27] for line in records], [line[17:21] for line in records],
                   lambda k: is_hydrogen(records[k][76:78], records[k][12:16], records[k][17:21]))
    for own in found:
        if located := _located([records[k] for k in own]):
            for k in own:
                locations[k] = records[k][16] if records[k][16] in located else ""
    return locations, found


def read_pdb(path: str | Path) -> Structure:
    path = Path(path)
    text = path.read_text(encoding="ascii", errors="replace")
    records, lines, models, ended = [], [], 0, False  # the first model's atoms, and the line of the file each is on
    said, ends, links = [], [], []  # titles and cells, and each END, after so many atoms
    for number, line in enumerate(text.splitlines(), 1):
        kind = line[:6]
        if kind == "ATOM  " or kind == "HETATM" or (kind := kind.rstrip()) == "ATOM":  # the last, of a file cut there
            if not ended:
                records.append(line.ljust(80))
                lines.append(number)
        elif kind == "LINK":  # wherever it is, after the first model too
            line = line.ljust(80)
            if line[59:65].strip() == line[66:72].strip():  # both atoms of one copy of the crystal
                links.append((line[12:27], line[42:57]))
        elif kind == "MODEL":
            if records and not ended:  # the one before has no ENDMDL: what is after its atoms is this one's
                ended, said = True, [one for one in said if one[0] < len(records)]
            models = max(models, 1 if records else 0) + 1  # atoms before any MODEL are of one too
        elif ended:
            continue
        elif kind == "ENDMDL":
            ended = True
        elif kind == "END":
            ends.append(len(records))
        elif kind == "TITLE" or kind == "CRYST1":
            said.append((len(records), kind, line.ljust(80)))
    if lines and lines[-1] == number and len(line) < 54 and not text.endswith("\n"):
        records[-1] = line[:46].ljust(80)  # the file ends inside its z: what there is of it is another number

    size, frames = first_frame(records, ends, _locations)
    if frames > 1:
        records, said = records[:size], [one for one in said if one[0] < size]
    if long := long_chains(records):
        records = [one_column(line, 20, long) for line in records]
    records, positions, numbered, unread = readable(records, lines)

    in_file = len(records)
    names = [line[12:16].strip() for line in records]
    locations, found = _locations(records)
    residue_names = [line[17 if location else 16:21].strip() for line, location in zip(records, locations)]
    if any(locations):
        keep = atoms_read(found, residue_names, names, locations, [_occupancy(line) for line in records])
        records, names, residue_names = ([values[k] for k in keep] for values in (records, names, residue_names))
        positions = positions[keep]

    pairs = {character: pair for pair, character in long.items()}
    chains = [pairs.get(line[21]) or line[21].strip() for line in records] if pairs else [line[21].strip() for line in records]
    fields = [numbered[line[22:27]] for line in records]
    numbers = element_numbers([line[76:78] for line in records], names, residue_names)
    title = " ".join(" ".join(line[10:80] for _, kind, line in said if kind == "TITLE").split()) or path.stem
    cells = [line for _, kind, line in said if kind == "CRYST1"]
    ends_of_links = [(_named(one_column(a, 8, long)), _named(one_column(b, 8, long))) for a, b in links]
    declared = linked(ends_of_links, (_named(line[12:27]) for line in records))
    return assemble(title, names, numbers, chains, [n for n, _ in fields], [code for _, code in fields], residue_names,
                    positions, _box(cells[-1]) if cells else None, max(models, 1) + frames - 1, declared,
                    in_file - len(records), unread)
