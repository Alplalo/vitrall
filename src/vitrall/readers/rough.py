"""Files as programs leave them, and not as the format says: what pdb.py and mmcif.py read of them.

An atom that cannot be read is left out and counted (readable, parted, told); a loop of an mmCIF that is not whole is
read a row a line (by_lines); the frames that END separates are told from molecules put together (first_frame); a residue's number may
have five digits (residue_number), and a chain two letters (long_chains, one_column).
"""
from __future__ import annotations

import math
import re
from collections.abc import Callable, Iterable, Sequence
from itertools import groupby

import numpy as np

from ..model import LIGAND, residue_category

_DIGITS36 = 36
_DECIMAL = re.compile(r"[+-]?[0-9]+")
_HYBRID = re.compile(r"[A-Z][0-9A-Z]*|[a-z][0-9a-z]*")
_STAND_IN = 0xE000  # the first of the characters that no file has, for private use


def hybrid36(field: str) -> int:
    """A hybrid-36 number (decimal, then A000.. upper-case, then a000.. lower-case base 36), 0 for a blank field. Past the
    decimal ones it fills its field, in letters of one case: ValueError for any other text (NaN, X)."""
    text = field.strip()
    if not text:
        return 0
    if _DECIMAL.fullmatch(text):
        return int(text)
    width = len(field)
    if not _HYBRID.fullmatch(field):
        raise ValueError(f"{text!r} is no number")
    value = int(text, _DIGITS36)  # base-36 digits are case-insensitive here
    if text[0].isupper():
        return value - 10 * _DIGITS36 ** (width - 1) + 10 ** width
    return value + 16 * _DIGITS36 ** (width - 1) + 10 ** width


def residue_number(field: str) -> tuple[int, str]:
    """The number and the insertion code in columns 23 to 27: four of the number, blank for 0, and that of the code; five
    digits are one number, without a code. ValueError when the number is none."""
    if field.isdigit():
        return int(field), ""
    return hybrid36(field[:4]), field[4].strip()


def _number_or_none(field: str) -> tuple[int, str] | None:
    try:
        return residue_number(field)
    except ValueError:
        return None


def _positions(records: Sequence[str]) -> np.ndarray:
    return np.array([(float(line[30:38]), float(line[38:46]), float(line[46:54])) for line in records],
                    dtype=np.float64).reshape(-1, 3)


def readable(records: list[str], lines: Sequence[int]) -> tuple[list[str], np.ndarray, dict, list[int] | None]:
    """Of the ATOM records of a PDB, each on that line of the file, those that can be read: with three coordinates that
    are finite numbers, and a residue number. With them, their positions (n, 3); the residue_number of each different
    text in columns 23 to 27; and what sift says of the others."""
    numbered = {field: _number_or_none(field) for field in {line[22:27] for line in records}}
    try:
        positions = _positions(records)
        if np.isfinite(positions).all() and None not in numbered.values():
            return records, positions, numbered, None
    except ValueError:  # a text that is no number: which atom's is found below
        pass
    can = [numbered[line[22:27]] is not None and placed((line[30:38], line[38:46], line[46:54])) for line in records]
    kept, unread = sift(can, lines)
    records = [records[k] for k in kept]
    return records, _positions(records), numbered, unread


def placed(coordinates: Iterable) -> bool:
    """Whether all of an atom's coordinates, as texts or numbers, are finite numbers."""
    try:
        return all(math.isfinite(float(x)) for x in coordinates)
    except (TypeError, ValueError):
        return False


def sift(can: Sequence[bool], lines: Sequence[int]) -> tuple[list[int], list[int] | None]:
    """Of the atoms of a file, by whether each can be read and the line it is on: the indices of those that can, and what
    is told of the others."""
    kept, left = parted(can, lines)
    return kept, told(len(kept), left)


def parted(can: Sequence[bool], lines: Sequence[int], short: Sequence[int] = ()) -> tuple[list[int], list[int]]:
    """Of some atoms, by whether each can be read and the line it is on: the indices of those that can, and the lines of
    the others. short: the lines of atoms that are not even among them."""
    return [k for k, read in enumerate(can) if read], [*short, *(lines[k] for k, read in enumerate(can) if not read)]


def told(kept: int, left: Sequence[int]) -> list[int] | None:
    """What the scene's header says of the atoms of a file that cannot be read, `left` their lines, `kept` how many can:
    [how many, the line of the first], None when there are none. ValueError when more cannot be read than can."""
    if len(left) > kept:
        raise ValueError(f"{len(left)} of its {len(left) + kept} atoms cannot be read, the first on line {min(left)}")
    return [len(left), min(left)] if left else None


def by_lines(lines: Sequence[int], values: Sequence, width: int) -> tuple[list[int], list, list[tuple[int, int]]]:
    """A loop of `width` tags read a row a line, from its values and the line each is on: the line of each whole row, the
    values of these, one after another, and of every other line how many whole rows are before it, and which it is."""
    whole: list[int] = []
    kept: list = []
    short: list[tuple[int, int]] = []
    for line, own in groupby(zip(lines, values), key=lambda pair: pair[0]):
        row = [value for _, value in own]
        if len(row) == width:
            whole.append(line)
            kept += row
        else:
            short.append((len(whole), line))
    return whole, kept, short


def first_frame(records: list[str], ends: Iterable[int], locate: Callable[[list[str]], tuple]) -> tuple[int, int]:
    """How many of the ATOM records are of the first frame, and how many frames there are; ends: how many records there
    are before each END. They are frames when every piece between two has the atoms of the first (names, residues, numbers
    and chains, in the same order); else, as a receptor and its ligand put together, all the records are one. locate: for
    some records, first of what it gives, the alternate location of each, "" for none."""
    cuts = sorted({0, *ends, len(records)})
    size = cuts[1] if len(cuts) > 2 else 0
    if not size or any(end - start != size for start, end in zip(cuts, cuts[1:])):
        return len(records), 1
    pieces = [records[start:start + size] for start in cuts[:-1]]
    columns = [line[12:27] for line in pieces[0]]
    others = [piece for piece in pieces[1:] if [line[12:27] for line in piece] != columns]
    if others:  # written otherwise: the same atoms all the same, if they are read as the same
        first = _atoms_of(pieces[0], locate)
        if any(_atoms_of(piece, locate) != first for piece in others):
            return len(records), 1
    return size, len(pieces)


def _atoms_of(records: list[str], locate: Callable[[list[str]], tuple]) -> list[tuple]:
    """What each atom of a piece of a file is, as the piece is read alone: its name, its residue's, its number and code,
    and its chain; not how these are aligned, nor its alternate location."""
    chains = long_chains(records)
    alone = [one_column(line, 20, chains) for line in records]
    return [(line[12:16].strip(), line[17 if location else 16:21].strip(), _number_or_none(line[22:27]),
             pair if (pair := whole[20:22]) in chains else line[21].strip())
            for whole, line, location in zip(records, alone, locate(alone)[0])]


def long_chains(records: Iterable[str]) -> dict[str, str]:
    """The chains of two letters, in columns 21 and 22, each with the character that stands for it in one_column. The
    first of the two is the fourth letter of a residue's name too (CYSP): they are a chain when two residues or more of
    different names have before them three letters that are a name the tables know."""
    names: dict[str, set[str]] = {}
    for columns in {line[17:22] for line in records}:
        if columns[3] != " " and columns[4] != " " and residue_category(columns[:3]) != LIGAND:
            names.setdefault(columns[3:], set()).add(columns[:3].strip().upper())
    chains = sorted(pair for pair, before in names.items() if len(before) > 1)
    return {pair: chr(_STAND_IN + k) for k, pair in enumerate(chains)}


def one_column(text: str, at: int, chains: dict[str, str]) -> str:
    """The columns of an atom, of which `at` is the 21st, with its chain, when it is one of these of two letters, in the
    22nd alone, as the character that stands for it: every other rule then reads it as any chain."""
    pair = text[at:at + 2]
    return f"{text[:at]} {chains[pair]}{text[at + 2:]}" if pair in chains else text
