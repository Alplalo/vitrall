"""Report key: objects_trajectory. With cage open, the view added the synthetic membrane trajectory through the Add
menu, after cage; frame 5 moved the trajectory's atoms only (cage's stayed); with cage closed, frame 0 put the
trajectory back where the restart has it."""
from __future__ import annotations

from pathlib import Path

from .common import FRAMES, SHIFT, fail, use_checkout
from .fixtures import membrane

NEEDS = frozenset({"trajectory"})
CAGE = Path("tests") / "data" / "pdb" / "1L2Y.pdb"


def close(got, want, what: str) -> None:
    if not isinstance(got, list) or len(got) != 3 or any(abs(float(a) - float(b)) > 1e-3 for a, b in zip(got, want)):
        fail(f"objects_trajectory: {what} is {got!r}, expected {[round(float(v), 3) for v in want]}")


def check(report: dict, flags: frozenset[str]) -> None:
    got = report.get("objects_trajectory")
    if not isinstance(got, dict):
        fail("the check reported no objects_trajectory")
    use_checkout()
    from vitrall import formats
    base = membrane().positions
    cage = formats.load(CAGE).positions
    if got.get("added") != "membrane_md" or got.get("objects") != ["cage", "membrane_md"] or got.get("frame") != 5:
        fail(f"objects_trajectory: {got.get('added')!r}, {got.get('objects')!r}, frame {got.get('frame')!r}; expected "
             "membrane_md added after cage, at frame 5")
    if FRAMES <= 5:
        fail("the synthetic trajectory is too short for this check")
    close(got.get("cage_first"), cage[0], "cage's first atom at frame 5")
    close(got.get("md_first"), base[0] + [5 * SHIFT, 0, 0], "the trajectory's first atom at frame 5")
    close(got.get("md_last"), base[-1] + [5 * SHIFT, 0, 0], "the trajectory's last atom at frame 5")
    after = got.get("after_close") or {}
    if after.get("objects") != ["membrane_md"] or after.get("frame") != 0:
        fail(f"objects_trajectory: after closing cage {after!r}; expected membrane_md alone at frame 0")
    close(after.get("md_first"), base[0], "the trajectory's first atom at frame 0, alone")
