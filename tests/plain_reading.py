"""The readers of PDB and mmCIF as they were before those of rough files (readers/rough.py), which close a file with
anything the format does not say. test_rough.py compares the readers with these, on files as the format says: the same
scenes, in no more time. What did not change since is called where it is."""
from __future__ import annotations

from itertools import groupby
from pathlib import Path

import numpy as np

from vitrall.readers import locations, mmcif, pdb


def _atoms_read(places, residues, names, at, occupancies) -> list[int]:
    shared = {place for place, location in zip(places, at) if location}
    by_place: dict = {}
    for k, place in enumerate(places):
        if place in shared:
            by_place.setdefault(place, []).append(k)
    out: set[int] = set()
    for own in by_place.values():
        out.update(locations._left_out(own, residues, names, at, occupancies))
    return [k for k in range(len(places)) if k not in out]


def _locations(records: list[str]) -> list[str]:
    if all(line[16] == " " for line in records):
        return [""] * len(records)
    found: list[str] = []
    for _, records_there in groupby(records, key=lambda line: line[21:27]):
        run = list(records_there)
        located = pdb._located(run)
        found += [line[16] if line[16] in located else "" for line in run]
    return found


def read_pdb(path: Path):
    text = path.read_text(encoding="ascii", errors="replace")
    records, titles, box, models, ended = [], [], None, 0, False
    links = []
    for line in text.splitlines():
        kind = line[:6]
        if kind == "MODEL ":
            models += 1
            continue
        if kind == "LINK  ":
            line = line.ljust(80)
            if line[59:65].strip() == line[66:72].strip():
                links.append((pdb._named(line[12:27]), pdb._named(line[42:57])))
            continue
        if ended:
            continue
        if kind == "ATOM  " or kind == "HETATM":
            records.append(line.ljust(80))
        elif kind == "ENDMDL":
            ended = True
        elif kind == "TITLE ":
            titles.append(line[10:80])
        elif kind == "CRYST1":
            box = pdb._box(line.ljust(80))

    in_file = len(records)
    at = _locations(records)
    residue_names = [line[17 if location else 16:21].strip() for line, location in zip(records, at)]
    if any(at):
        keep = _atoms_read([line[21:27] for line in records], residue_names, [line[12:16].strip() for line in records],
                           at, [pdb._occupancy(line) for line in records])
        records, residue_names = [records[k] for k in keep], [residue_names[k] for k in keep]

    names = [line[12:16].strip() for line in records]
    chains = [line[21].strip() for line in records]
    decoded = {field: pdb.hybrid36(field) for field in {line[22:26] for line in records}}
    residue_numbers = [decoded[line[22:26]] for line in records]
    insertions = [line[26].strip() for line in records]
    positions = np.array([(float(line[30:38]), float(line[38:46]), float(line[46:54])) for line in records],
                         dtype=np.float64).reshape(-1, 3)
    numbers = pdb.element_numbers([line[76:78] for line in records], names, residue_names)
    title = " ".join(" ".join(titles).split()) or path.stem
    declared = pdb.linked(links, (pdb._named(line[12:27]) for line in records))
    return pdb.assemble(title, names, numbers, chains, residue_numbers, insertions, residue_names, positions, box,
                        max(models, 1), declared, in_file - len(records))


def _read_block(text: str) -> tuple[str, dict[str, list]]:
    name, items = None, {}
    stream = mmcif.tokens(text)
    pending = None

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
            if name is not None:
                break
            name = value[5:]
        elif not quoted and lower == "loop_":
            tags = []
            token = next_token()
            while token is not None and not token[1] and token[0].startswith("_"):
                tags.append(token[0].lower())
                token = next_token()
            values = []
            while token is not None and (token[1] or not (token[0].startswith("_") or token[0].lower() == "loop_"
                                                          or token[0].lower().startswith(("data_", "save_")))):
                values.append(mmcif._value(*token))
                token = next_token()
            pending = token
            width = len(tags)
            if width and len(values) % width:
                raise ValueError(f"a loop of {width} tags ({tags[0]}...) has {len(values)} values")
            for c, tag in enumerate(tags):
                items[tag] = values[c::width] if width else []
        elif not quoted and value.startswith("_"):
            token = next_token()
            items[lower] = [mmcif._value(*token)] if token is not None else [None]
    return name or "", items


def read_mmcif(path: Path):
    block, items = _read_block(path.read_text(encoding="utf-8", errors="replace"))

    def column(tag: str, rows: int):
        return items.get(f"_atom_site.{tag}", [None] * rows)

    rows = len(items.get("_atom_site.cartn_x", []))
    models_column = column("pdbx_pdb_model_num", rows)
    first_model = models_column[0] if rows else None
    model_rows = [k for k in range(rows) if models_column[k] == first_model]
    models = len(set(models_column)) if rows and "_atom_site.pdbx_pdb_model_num" in items else 1

    def pick(auth: str, label: str) -> list:
        a, b = column(auth, rows), column(label, rows)
        return [a[k] if a[k] is not None else b[k] for k in model_rows]

    chains = [c or "" for c in pick("auth_asym_id", "label_asym_id")]
    residue_numbers = [int(n) if n is not None else 0 for n in pick("auth_seq_id", "label_seq_id")]
    residue_names = [r or "" for r in pick("auth_comp_id", "label_comp_id")]
    names = [a or "" for a in pick("auth_atom_id", "label_atom_id")]
    insertion_column = column("pdbx_pdb_ins_code", rows)
    insertions = [insertion_column[k] or "" for k in model_rows]
    symbol_column = column("type_symbol", rows)
    symbols = [symbol_column[k] or "" for k in model_rows]
    x, y, z = (column(f"cartn_{axis}", rows) for axis in "xyz")
    positions = np.array([(float(x[k]), float(y[k]), float(z[k])) for k in model_rows],
                         dtype=np.float64).reshape(-1, 3)

    keep = list(range(len(model_rows)))
    location_column = column("label_alt_id", rows)
    at = [location_column[k] or "" for k in model_rows]
    if any(at):
        occupancies = column("occupancy", rows)
        keep = _atoms_read(list(zip(chains, residue_numbers, insertions)), residue_names, names, at,
                           [mmcif._number(occupancies[k]) for k in model_rows])
    elsewhere = len(model_rows) - len(keep)
    if elsewhere:
        chains, residue_numbers, insertions, residue_names, names, symbols = (
            [values[k] for k in keep] for values in (chains, residue_numbers, insertions, residue_names, names,
                                                     symbols))
        positions = positions[keep]

    numbers = pdb.element_numbers(symbols, names, residue_names)
    cell = [mmcif._number(items.get(f"_cell.{tag}", [None])[0])
            for tag in ("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma")]
    box = None
    if all(v is not None for v in cell) and min(cell[:3]) > 1.0:
        box = np.array(cell, dtype=np.float64)
    title = (items.get("_struct.title", [None])[0] or "").strip() or block
    return mmcif.assemble(title, names, numbers, chains, residue_numbers, insertions, residue_names, positions, box,
                          models, mmcif._declared(items, [model_rows[k] for k in keep]), elsewhere)
