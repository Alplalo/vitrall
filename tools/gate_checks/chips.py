"""Report key: selection_chips. The left panel's Select and the console's echo of panel lines, driven by clicks on the
membrane: a button for each part the scene has, a click selects it, a Shift+click adds it, and each click's line appears in the
console log, marked, and comes back to the input when clicked."""
from __future__ import annotations

import re

from .common import fail

NEEDS: frozenset[str] = frozenset()

COUNT = re.compile(r"([\d,]+) atoms?")


def _atoms(text: str | None, what: str) -> int:
    match = COUNT.search(text or "")
    if not match:
        fail(f"selection_chips: {what} shows {text!r}, with no atom count")
    return int(match.group(1).replace(",", ""))


def check(report: dict, flags: frozenset[str]) -> None:
    chips = report.get("selection_chips")
    if not isinstance(chips, dict):
        fail(f"no selection_chips in the report: {chips!r}")
    listed = {label: count for label, count in chips.get("chips") or []}
    for part in ("Protein", "Lipids", "Water", "Ions", "Ligand"):
        if not listed.get(part):
            fail(f"selection_chips: no {part} button with atoms on the membrane: {listed}")
    lipid, water = listed["Lipids"], listed["Water"]
    if _atoms(chips.get("after_click"), "a click on lipid") != lipid:
        fail(f"selection_chips: a click on lipid ({lipid} atoms) showed {chips.get('after_click')!r}")
    if _atoms(chips.get("after_shift"), "a Shift+click on water") != lipid + water:
        fail(f"selection_chips: a Shift+click on water after lipid ({lipid + water} atoms) showed "
             f"{chips.get('after_shift')!r}")
    if not _atoms(chips.get("after_ligand"), "a click on Ligand"):
        fail(f"selection_chips: a click on Ligand showed {chips.get('after_ligand')!r}")
    log = chips.get("log") or []
    wanted = ["select lipid", "select selected or water", "select ligand"]
    for line in wanted:
        if not any(entry.get("text") == f"> {line}" and entry.get("panel") for entry in log):
            fail(f"selection_chips: the console log has no panel line '> {line}': {log}")
    if chips.get("refilled") != wanted[0]:
        fail(f"selection_chips: a click on the logged '> {wanted[0]}' put {chips.get('refilled')!r} in the input")
