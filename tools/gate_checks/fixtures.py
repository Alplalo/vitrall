"""The structures the report checks compare with, loaded once, and the gate's own ways of computing what the view
claims: labels, drawn radii, selections. Nothing here calls the view's code."""
from __future__ import annotations

from functools import lru_cache

from .common import BENZENE, POSE_FIXTURES, RESTART, TOPOLOGY, use_checkout

use_checkout()


@lru_cache(maxsize=None)
def membrane():
    use_checkout()
    from vitrall.readers import amber
    return amber.load(TOPOLOGY, RESTART)


@lru_cache(maxsize=None)
def benzene_elements() -> tuple[int, ...]:
    use_checkout()
    from vitrall.readers import orbitals
    return tuple(int(v) for v in orbitals.read_molden(BENZENE).elements)


@lru_cache(maxsize=None)
def receptor():
    use_checkout()
    from vitrall import formats
    return formats.load(POSE_FIXTURES / "3PTB_receptor.pdbqt")


@lru_cache(maxsize=None)
def pose(k: int):
    use_checkout()
    from vitrall.readers.poses import read_poses
    return read_poses(POSE_FIXTURES / "benzamidine_vina_out.pdbqt")[k].structure


@lru_cache(maxsize=None)
def dock_structure(k: int):
    """The docking fixture's receptor with pose k, as the view combines them."""
    import numpy as np
    from vitrall.model import Structure

    r, p = receptor(), pose(k)
    return Structure(title="dock", names=np.concatenate([r.names, p.names]),
                     elements=np.concatenate([r.elements, p.elements]),
                     residue_index=np.concatenate([r.residue_index, p.residue_index + len(r.residue_names)]),
                     residue_names=np.concatenate([r.residue_names, p.residue_names]),
                     residue_numbers=np.concatenate([r.residue_numbers, p.residue_numbers]),
                     chains=np.concatenate([r.chains, p.chains]),
                     positions=np.concatenate([r.positions, p.positions]),
                     bonds=np.concatenate([r.bonds, p.bonds + r.atom_count]).astype(np.int32))


def label(structure, i: int) -> str:
    """An atom as the view labels it: [chain:]residue number · atom."""
    r = int(structure.residue_index[i])
    chain = str(structure.chains[r])
    return (f"{chain}:" if chain else "") + f"{structure.residue_names[r]} {int(structure.residue_numbers[r])} · " \
        f"{structure.names[i]}"


def three_labels(structure) -> list[str]:
    n = structure.atom_count
    return [label(structure, i) for i in (0, n // 2, n - 1)]


def drawn_radii(structure, style: dict):
    """The radius each atom is drawn with in that style (0 when hidden), as the view's palette does."""
    import numpy as np
    from vitrall import elements as table
    from vitrall.model import ION, WATER

    categories = structure.categories()
    visible = np.ones(structure.atom_count, dtype=bool)
    if not style["showWater"]:
        visible &= categories != WATER
    if not style["showIons"]:
        visible &= categories != ION
    if not style["showHydrogens"]:
        visible &= structure.elements != 1
    rep = style["representation"]
    radius = table.VDW_RADII[structure.elements].astype(np.float64) * {"spacefill": 1.0, "ballstick": 0.28}[rep] \
        if rep != "licorice" else np.full(structure.atom_count, 0.24)
    return np.where(visible, radius, 0.0)


def within(positions, sources, distance: float):
    """Atoms within distance (inclusive) of any source atom: sources in spatially sorted chunks, each against the
    atoms in its box grown by distance."""
    import numpy as np

    out = np.zeros(len(positions), dtype=bool)
    src = np.flatnonzero(sources)
    if src.size == 0:
        return out
    cells = np.floor(positions[src] / 8.0).astype(np.int64)
    src = src[np.lexsort((cells[:, 2], cells[:, 1], cells[:, 0]))]
    for k in range(0, src.size, 256):
        chunk = positions[src[k:k + 256]]
        lo, hi = chunk.min(axis=0) - distance, chunk.max(axis=0) + distance
        near = np.flatnonzero(np.all((positions >= lo) & (positions <= hi), axis=1))
        d2 = ((positions[near][:, None, :] - chunk[None, :, :]) ** 2).sum(axis=2)
        out[near[(d2 <= distance * distance).any(axis=1)]] = True
    return out


def isin(values, wanted):
    import numpy as np
    return np.isin(values, wanted)


def expected_selections(structure, cases: dict) -> dict:
    """Each selection computed here by direct predicates (no parser), as the contract defines them. A case is a
    function of v: the atoms' fields (pos, names, resn, resi, chain, sym, index), byres, prefix and a mask per
    molecule type."""
    import numpy as np
    from vitrall import elements as table
    from vitrall.model import CATEGORY_NAMES

    s = structure
    pos = s.positions.astype(np.float64)
    res = s.residue_index
    cats = s.categories()
    names, resn = s.names.astype(str), s.residue_names.astype(str)[res]
    resi, chain = s.residue_numbers[res], s.chains.astype(str)[res]
    sym = np.array([table.SYMBOLS[z].upper() for z in s.elements])
    index = np.arange(s.atom_count)
    cat = {n: cats == k for k, n in enumerate(CATEGORY_NAMES)}

    def byres(mask):
        return np.isin(res, np.unique(res[mask]))

    def prefix(values, p):
        return np.char.startswith(values, p)

    v = {"pos": pos, "names": names, "resn": resn, "resi": resi, "chain": chain, "sym": sym, "index": index,
         "byres": byres, "prefix": prefix, **cat}
    return {text: f(v) for text, f in cases.items()}


def selection_digest(mask) -> dict:
    """count, sum of indices, and sum of (i * 2654435761 mod 2^32), mod 2^32: what the view reports."""
    import numpy as np

    idx = np.flatnonzero(mask).astype(np.uint64)
    h = int(((idx * np.uint64(2654435761)) & np.uint64(0xFFFFFFFF)).sum() & 0xFFFFFFFF)
    return {"count": int(idx.size), "sum": int(idx.sum()), "hash": h}
