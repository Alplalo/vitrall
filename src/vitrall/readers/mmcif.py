"""mmCIF files, read with a CIF 1.1 tokenizer: the data blocks with atoms, as one structure; atoms from _atom_site, what the
metals are bonded to from _struct_conn, how many hydrogens a ligand's atoms have from _chem_comp_atom and _chem_comp_bond. Of
an _atom_site cut short or with rows that cannot be read, the rest (rough.py)."""
from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import groupby
from pathlib import Path

import numpy as np

from ..model import LIGAND, Structure, residue_category
from .locations import atoms_read, is_hydrogen, places
from .pdb import assemble, element_numbers, linked
from .rough import by_lines, parted, placed, told

# One token on a line: a comment, a quoted value (the quote ends it only before whitespace or the
# line end), or a bare value.
_TOKEN = re.compile(r"""[ \t]*(?:(#.*)|'(.*?)'(?=[ \t]|$)|"(.*?)"(?=[ \t]|$)|(\S+))""")
_GROUPS = {"ATOM", "HETATM", None}  # what the first column of _atom_site, group_PDB, has


def tokens(text: str, at: list[int] | None = None):
    """(value, quoted) for each value of a CIF text, text fields included; comments are dropped. at, when given, holds
    the line of the text (from 1) where the value just given starts."""
    lines = text.splitlines()
    k = 0
    while k < len(lines):
        line = lines[k]
        k += 1
        if at is not None:
            at[:] = [k]
        if line.startswith(";"):
            field = [line[1:]]
            while k < len(lines) and not lines[k].startswith(";"):
                field.append(lines[k])
                k += 1
            yield "\n".join(field), True
            if k < len(lines):
                line = lines[k][1:]  # what follows the closing ';' is read as usual
                k += 1
                if at is not None:
                    at[:] = [k]
            else:
                continue
        for match in _TOKEN.finditer(line):
            comment, single, double, bare = match.groups()
            if comment is not None:
                break
            if single is not None:
                yield single, True
            elif double is not None:
                yield double, True
            elif bare is not None:
                yield bare, False


def _value(value: str, quoted: bool):
    """None for the bare '?' (unknown) and '.' (not applicable)."""
    if not quoted and value in ("?", "."):
        return None
    return value


@dataclass
class Block:
    """A data block: its name; tag in lower case -> its values, one unless in a loop; the first tag of each loop whose
    values are not whole rows, read as far as these go; and the lines of the file (from 1) it starts and ends on, `end`
    None for the last block."""
    name: str
    start: int
    items: dict[str, list] = field(default_factory=dict)
    broken: list[str] = field(default_factory=list)
    end: int | None = None


def read_block(text: str) -> tuple[str, dict[str, list]]:
    """The name and the items of the first data block."""
    block = next(read_blocks(text))
    return block.name, block.items


def read_blocks(text: str) -> Iterator[Block]:
    """The data blocks, one at least, in the file's order; what is before the first `data_` is of the first."""
    block, named = Block("", 1), False
    items, broken = block.items, block.broken
    at: list[int] = []
    stream = tokens(text, at)
    pending = None  # a token read ahead by a loop

    def next_token():
        nonlocal pending
        if pending is not None:
            token, pending = pending, None
            return token
        return next(stream, None)

    while True:
        token = next_token()
        if token is None:
            break
        value, quoted = token
        lower = value.lower()
        if not quoted and lower.startswith("data_"):
            if named:
                block.end = at[0]
                yield block
                block = Block("", at[0])
                items, broken = block.items, block.broken
            block.name, named = value[5:], True
        elif not quoted and lower == "loop_":
            tags = []
            token = next_token()
            while token is not None and not token[1] and token[0].startswith("_"):
                tags.append(token[0].lower())
                token = next_token()
            values = []
            while token is not None and (token[1] or not (token[0].startswith("_") or token[0].lower() == "loop_"
                                                          or token[0].lower().startswith(("data_", "save_")))):
                values.append(_value(*token))
                token = next_token()
            pending = token
            width = len(tags)
            if width and (over := len(values) % width):
                del values[-over:]
                broken.append(tags[0])
            for c, tag in enumerate(tags):
                items[tag] = values[c::width] if width else []
        elif not quoted and value.startswith("_"):
            token = next_token()
            items[lower] = [_value(*token)] if token is not None else [None]
    yield block


def _number(text) -> float | None:
    """A CIF number, without its standard uncertainty in parentheses."""
    if text is None:
        return None
    try:
        return float(text.split("(", 1)[0])
    except ValueError:
        return None


def _integer(text: str | None) -> int | None:
    """A residue's number, 0 without one; None for a text that is no number."""
    try:
        number = int(text) if text is not None else 0
    except ValueError:
        return None
    # The model keeps them in four bytes; 1_2 is a number to Python alone.
    return number if abs(number) < 2 ** 31 and "_" not in (text or "") else None


def _atom_values(text: str, block: Block) -> tuple[list[int], list]:
    """The values of the block's first _atom_site, and the line of the file that each is on."""
    lines, values = [], []
    at: list[int] = []
    ours = False  # whether the last tag is one of _atom_site
    before = block.start - 1
    for value, quoted in tokens("\n".join(text.splitlines()[before:block.end]), at):
        lower = "" if quoted else value.lower()
        if lower.startswith(("_", "data_", "save_")) or lower == "loop_":
            ours = lower.startswith("_atom_site.")
            if values and not ours:
                break
        elif ours:
            lines.append(before + at[0])
            values.append(_value(value, quoted))
    return lines, values


def _declared(items: dict[str, list], read: list[int]) -> list[tuple[int, int]]:
    """The pairs of atoms _struct_conn links by a metal's bond or a covalent one (hydrogen bonds and the rest left out),
    both of one copy of the crystal; `read` are the rows of _atom_site read, a pair's atoms being their places in it.

    An atom is named by its author's chain and number, its label's where there is none, its insertion code and its label
    name. Each of the two that a link gives by the label is looked for among the labels, which are others than the
    author's; a label's number, which only the label's chain makes one atom's, along with that chain where it is given."""
    kinds = items.get("_struct_conn.conn_type_id", [])
    rows = [k for k, kind in enumerate(kinds) if (kind or "").lower().startswith(("metalc", "covale"))]
    if not rows or not read:
        return []

    def conn(tag: str) -> list:
        return items.get(f"_struct_conn.{tag}", [None] * len(kinds))

    def atom(tag: str) -> list:
        return items.get(f"_atom_site.{tag}", [None] * len(items["_atom_site.cartn_x"]))

    def names(chain, number, label_chain, label_number, insertion, name):
        """(row, way) -> the atom it names that way: which of the author's chain and number and the label's it goes by."""
        def of(k: int, way: tuple[bool, ...]) -> tuple:
            said = (chain[k] or label_chain[k], number[k] or label_number[k], label_chain[k], label_number[k])
            return (way, *(value if used else None for value, used in zip(said, way)), insertion[k], name[k])
        return of

    def partner(p: int):
        """Row -> that end of its link: the atom, and the alternate location it says."""
        chain, number = conn(f"ptnr{p}_auth_asym_id"), conn(f"ptnr{p}_auth_seq_id")
        label_chain = conn(f"ptnr{p}_label_asym_id")
        of = names(chain, number, label_chain, conn(f"ptnr{p}_label_seq_id"),
                   conn(f"pdbx_ptnr{p}_pdb_ins_code"), conn(f"ptnr{p}_label_atom_id"))
        location = conn(f"pdbx_ptnr{p}_label_alt_id")

        def end(k: int) -> tuple[tuple, str]:
            by_chain, by_number = bool(chain[k]), bool(number[k])
            way = (by_chain, by_number, not by_chain or (not by_number and bool(label_chain[k])), not by_number)
            return of(k, way), location[k] or ""
        return end

    first, second = partner(1), partner(2)
    copy, other_copy = conn("ptnr1_symmetry"), conn("ptnr2_symmetry")
    links = [(first(k), second(k)) for k in rows if copy[k] == other_copy[k]]
    label_names = [label or author for label, author in zip(atom("label_atom_id"), atom("auth_atom_id"))]
    of = names(atom("auth_asym_id"), atom("auth_seq_id"), atom("label_asym_id"), atom("label_seq_id"),
               atom("pdbx_pdb_ins_code"), label_names)
    location = atom("label_alt_id")

    def naming(way: tuple[bool, ...]):
        """The atoms read, named that way, one at a time: they may be many."""
        return ((of(k, way), location[k] or "") for k in read)
    return linked(links, *map(naming, {key[0] for ends in links for key, _ in ends}))


def _recorded(items: dict[str, list]) -> dict[str, dict[str, int]]:
    """How many hydrogens each heavy atom has, zeros too, by the file's record of each component (_chem_comp_atom,
    _chem_comp_bond), in the dictionary's names. Not of one whose hydrogens are not all bonded to its heavy atoms, 4 to one at
    most: such a record does not say it."""
    heavy: dict[str, dict[str, int]] = {}
    light: dict[str, set[str]] = {}

    def rows(category: str, *tags: str):
        return zip(*(items.get(f"_chem_comp_{category}.{tag}", []) for tag in ("comp_id", *tags)))

    for name, atom, symbol in rows("atom", "atom_id", "type_symbol"):
        if name is not None and atom is not None:
            if is_hydrogen(symbol or "", atom, name):
                light.setdefault(name, set()).add(atom)
            else:
                heavy.setdefault(name, {})[atom] = 0
    for name, one, other in rows("bond", "atom_id_1", "atom_id_2"):
        if name in heavy and name in light:
            for atom, hydrogen in ((one, other), (other, one)):
                if atom in heavy[name] and hydrogen in light[name]:
                    heavy[name][atom] += 1
    return {name: counts for name, counts in heavy.items()
            if sum(counts.values()) == len(light.get(name, ())) and max(counts.values()) <= 4}


def _components(items: dict[str, list], residues: list[tuple], names: list[str], components: list,
                atoms: list) -> dict[str, dict[str, int]]:
    """The records of the ligands read (_recorded), in the names they have in the scene, the author's where there are:
    {residue name: {atom name: how many hydrogens}}. Per atom read: its residue, whose name is the last of what tells it; its
    name; and what the dictionary calls its residue and it. An atom of the record that was not read keeps its name there. None
    of a residue name whose records differ, nor where two atoms of the record would have one name, or one of them two."""
    records = _recorded(items)
    if not records:
        return {}
    called: dict[tuple, dict[str, set[str]]] = {}  # by residue name and component: the names of each atom of the dictionary
    start = 0
    for residue, run in groupby(residues):
        own = range(start, start + len(list(run)))
        start = own.stop
        if residue_category(residue[-1], len(own) == 1) == LIGAND:
            for k in own:
                called.setdefault((residue[-1], components[k]), {}).setdefault(atoms[k], set()).add(names[k])
    found: dict[str, list[dict[str, int]]] = {}
    for (name, component), names_of in called.items():
        record = records.get(component, {})
        said = [(one, count) for atom, count in record.items() for one in names_of.get(atom, {atom})]
        counts = dict(said)
        found.setdefault(name, []).append(counts if len(counts) == len(said) == len(record) else {})
    return {name: each[0] for name, each in found.items() if each[0] and all(other == each[0] for other in each)}


def _reread(text: str, block: Block) -> tuple[list[int], list[tuple[int, int]]]:
    """Read _atom_site again, a row a line, into the block's items: the line of each row, and the other lines
    (rough.by_lines)."""
    tags = [tag for tag in block.items if tag.startswith("_atom_site.")]
    lines, values, short = by_lines(*_atom_values(text, block), len(tags))
    block.items.update((tag, values[c::len(tags)]) for c, tag in enumerate(tags))
    return lines, short


@dataclass
class _Part:
    """What is read of a data block: the fields of each atom, the pairs of atoms its links join, how many models it has,
    how many atoms of the first are at other locations, how many can be read, the lines of those that cannot, and the
    hydrogens of its ligands' atoms (_components)."""
    names: list[str]
    symbols: list[str]
    chains: list[str]
    residue_numbers: list[int]
    insertions: list[str]
    residue_names: list[str]
    positions: np.ndarray
    declared: list[tuple[int, int]]
    models: int
    elsewhere: int
    readable: int
    left: list[int]
    components: dict[str, dict[str, int]]

    def atoms(self) -> set[tuple]:
        """What tells each atom from the others: its chain, number, insertion code, residue and name."""
        return set(zip(self.chains, self.residue_numbers, self.insertions, self.residue_names, self.names))


def _together(parts: list[_Part]) -> _Part:
    """The parts as one, in order: the first, with the others added to it. A ligand whose records differ has none."""
    whole, *others = parts
    records = [record for part in parts for record in part.components.items()]
    whole.components = {name: counts for name, counts in records if all(more == counts for other, more in records if other == name)}
    for part in others:
        before = len(whole.names)
        whole.declared += [(i + before, j + before) for i, j in part.declared]
        for of in ("names", "symbols", "chains", "residue_numbers", "insertions", "residue_names", "left"):
            getattr(whole, of).extend(getattr(part, of))
        whole.models = max(whole.models, part.models)
        whole.elsewhere += part.elsewhere
        whole.readable += part.readable
    if others:
        whole.positions = np.concatenate([part.positions for part in parts])
    return whole


def read_mmcif(path: str | Path) -> Structure:
    """The data blocks that have an _atom_site as one structure, in the file's order, with the title and the cell of the
    first of them. One with an atom already read from a block before it is another state of the same, a model more or
    several, and is not read."""
    path = Path(path)
    text = path.read_text(encoding="utf-8", errors="replace")
    blocks = list(read_blocks(text))
    blocks = [block for block in blocks if any(tag.startswith("_atom_site.") for tag in block.items)] or blocks[:1]
    parts: list[_Part] = []
    seen: set[tuple] = set()
    states = 0  # the models of the blocks not read
    for block in blocks:
        part = _read(text, block)
        own = part.atoms() if len(blocks) > 1 else set()
        if seen.isdisjoint(own):
            seen |= own
            parts.append(part)
        else:
            states += part.models
    whole = _together(parts)
    items = blocks[0].items
    cell = [_number((items.get(f"_cell.{tag}") or [None])[0])
            for tag in ("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma")]
    box = None
    if all(v is not None for v in cell) and min(cell[:3]) > 1.0:
        box = np.array(cell, dtype=np.float64)
    title = ((items.get("_struct.title") or [None])[0] or "").strip() or blocks[0].name
    unread = told(whole.readable, whole.left)
    numbers = element_numbers(whole.symbols, whole.names, whole.residue_names)
    return assemble(title, whole.names, numbers, whole.chains, whole.residue_numbers, whole.insertions, whole.residue_names,
                    whole.positions, box, whole.models + states, whole.declared, whole.elsewhere, unread, whole.components)


def _read(text: str, block: Block) -> _Part:
    """The atoms of the block's first model, each residue at one location."""
    items = block.items
    lines, short = None, []
    # Rows left without their end may make up whole ones between them: those after are then out of step.
    if any(tag.startswith("_atom_site.") for tag in block.broken) or set(items.get("_atom_site.group_pdb", ())) - _GROUPS:
        lines, short = _reread(text, block)

    def column(tag: str, rows: int):
        return items.get(f"_atom_site.{tag}", [None] * rows)

    # Without its x, as many as any other column of its has: atoms that cannot be read.
    others = (values for tag, values in items.items() if tag.startswith("_atom_site."))
    rows = len(items.get("_atom_site.cartn_x") or next(others, []))
    models_column = column("pdbx_pdb_model_num", rows)
    first_model = models_column[0] if rows else None
    model_rows = [k for k in range(rows) if models_column[k] == first_model]
    models = len(set(models_column)) if rows and "_atom_site.pdbx_pdb_model_num" in items else 1

    def pick(auth: str, label: str) -> list:
        a, b = column(auth, rows), column(label, rows)
        return [a[k] if a[k] is not None else b[k] for k in model_rows]

    numbered = {n: _integer(n) for n in set(pick("auth_seq_id", "label_seq_id"))}
    x, y, z = (column(f"cartn_{axis}", rows) for axis in "xyz")
    # A line that is no row is of the model of the row before it: of another than the first, it is not read anyway.
    short = [line for before, line in short if before == 0 or models_column[before - 1] == first_model]
    left: list[int] = []
    try:
        positions = np.array([(float(x[k]), float(y[k]), float(z[k])) for k in model_rows],
                             dtype=np.float64).reshape(-1, 3)
        whole = not short and None not in numbered.values() and bool(np.isfinite(positions).all())
    except (TypeError, ValueError):
        whole = False
    if not whole:
        if lines is None:
            of_values = _atom_values(text, block)[0]
            lines = of_values[::len(of_values) // rows or 1]
        can = [numbered[n] is not None and placed(_number(axis[k]) for axis in (x, y, z))
               for n, k in zip(pick("auth_seq_id", "label_seq_id"), model_rows)]
        kept, left = parted(can, [lines[k] for k in model_rows], short)
        model_rows = [model_rows[k] for k in kept]
        positions = np.array([[_number(axis[k]) for axis in (x, y, z)] for k in model_rows],
                             dtype=np.float64).reshape(-1, 3)

    chains = [c or "" for c in pick("auth_asym_id", "label_asym_id")]
    residue_numbers = [numbered[n] for n in pick("auth_seq_id", "label_seq_id")]
    residue_names = [r or "" for r in pick("auth_comp_id", "label_comp_id")]
    names = [a or "" for a in pick("auth_atom_id", "label_atom_id")]
    insertion_column = column("pdbx_pdb_ins_code", rows)
    insertions = [insertion_column[k] or "" for k in model_rows]
    symbol_column = column("type_symbol", rows)
    symbols = [symbol_column[k] or "" for k in model_rows]

    keep = list(range(len(model_rows)))
    location_column = column("label_alt_id", rows)
    locations = [location_column[k] or "" for k in model_rows]
    if any(locations):
        occupancies = column("occupancy", rows)
        found = places(list(zip(chains, residue_numbers, insertions)), residue_names,
                       lambda k: is_hydrogen(symbols[k], names[k], residue_names[k]))
        keep = atoms_read(found, residue_names, names, locations, [_number(occupancies[k]) for k in model_rows])
    elsewhere = len(model_rows) - len(keep)
    if elsewhere:
        chains, residue_numbers, insertions, residue_names, names, symbols = (
            [values[k] for k in keep] for values in (chains, residue_numbers, insertions, residue_names, names,
                                                     symbols))
        positions = positions[keep]
    components, atoms = ([values[k] for k in keep] for values in (pick("label_comp_id", "auth_comp_id"),
                                                                  pick("label_atom_id", "auth_atom_id")))
    residues = list(zip(chains, residue_numbers, insertions, residue_names))
    return _Part(names, symbols, chains, residue_numbers, insertions, residue_names, positions,
                 _declared(items, [model_rows[k] for k in keep]), models, elsewhere, len(model_rows), left,
                 _components(items, residues, names, components, atoms))
