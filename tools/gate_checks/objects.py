"""Report key: objects. The view opened cage (a small structure), added the membrane through the Add menu, listed
both in the objects panel, selected `object cage`, hid and showed the membrane with its box, and closed it."""
from __future__ import annotations

from pathlib import Path

from .common import fail, use_checkout
from .fixtures import membrane

CAGE = Path("tests") / "data" / "pdb" / "1L2Y.pdb"  # the gpu gate serves it as cage

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    got = report.get("objects")
    if not isinstance(got, dict):
        fail("the check reported no objects")
    use_checkout()
    from vitrall import formats
    cage = formats.load(CAGE)
    n_cage, n_membrane = cage.atom_count, membrane().atom_count
    residues = int(cage.residue_names.shape[0])
    want = {
        # The Add menu lists the structures not open, and the trajectories while none is open.
        "scene": "cage", "added": "membrane", "menu": ["membrane", *(["membrane_md"] if "trajectory" in flags else [])],
        "rows": [{"name": "cage", "info": f"Select cage: structure, {n_cage} atoms · select object cage", "visible": True},
                 {"name": "membrane", "info": f"Select membrane: structure, {n_membrane} atoms · select object membrane", "visible": True}],
        "selection": f"{n_cage} atoms · {residues} residues",
        "hidden_drawn": 0, "after_close": ["cage"],
    }
    for key, value in want.items():
        if got.get(key) != value:
            fail(f"objects: {key} is {got.get(key)!r}, expected {value!r}")
    shown = got.get("shown_drawn")
    if not isinstance(shown, int) or not 0 < shown <= n_membrane:
        fail(f"objects: shown_drawn is {shown!r}, expected some of the membrane's {n_membrane} atoms drawn again")
    if not isinstance(got.get("add_ms"), (int, float)) or got["add_ms"] > 30000:
        fail(f"objects: adding the membrane took {got.get('add_ms')} ms")
