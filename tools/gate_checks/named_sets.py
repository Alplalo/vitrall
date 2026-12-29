"""Report key: named_sets. The named sets on the membrane: with the lipids selected, `define` makes a set of them under a name,
and refuses a name it cannot have, saying why; the title bar's Select > Sets lists them, one chosen there selects its atoms, and
so does its name in the selection field, alone or with more; `undefine` takes them away, and the menu's row is greyed again."""
from __future__ import annotations

import re

from .common import fail

NEEDS: frozenset[str] = frozenset()

COUNT = re.compile(r"([\d,]+) atoms?")
#: The name saved, one as long as a set's name can be (SET_NAME_MAX, 32 characters), and why each refused name is.
NAME, LONG = "bilayer", "MEMBRANE_OUTER_LEAFLET_HEADGROUP"
REFUSED = {"3x": "a name starts with a letter", "and": "it is a word of the selection language",
           "back": "a command reads it in place of a selection"}


def _atoms(text: str | None, what: str) -> int:
    match = COUNT.search(text or "")
    if not match:
        fail(f"named_sets: {what} shows {text!r}, with no atom count")
    return int(match.group(1).replace(",", ""))


def check(report: dict, flags: frozenset[str]) -> None:
    sets = report.get("named_sets")
    if not isinstance(sets, dict):
        fail(f"no named_sets in the report: {sets!r}")
    lipid, water = (_atoms(sets.get(key), f"{key} selected") for key in ("lipid", "water"))
    refused = {entry.get("name"): entry for entry in sets.get("refused") or []}
    for name, reason in REFUSED.items():
        entry = refused.get(name) or {}
        if entry.get("ok") is not False or reason not in (entry.get("answer") or ""):
            fail(f"named_sets: `define {name} = selected` must be refused, saying {reason!r}: {entry}")
    if sorted(sets.get("listed") or []) != sorted([NAME, LONG]):
        fail(f"named_sets: Select > Sets lists {sets.get('listed')}, not {[NAME, LONG]}")
    for key, wanted, what in (("menu_result", lipid, f"{NAME} chosen in Select > Sets"), ("field_result", lipid, f"{NAME!r} in the selection field"),
                              ("field_or", lipid + water, f"'{NAME.capitalize()} or water' in the selection field")):
        got = _atoms(sets.get(key), what)
        if got != wanted:
            fail(f"named_sets: {what} selected {got} atoms; expected {wanted}: {sets.get(key)!r}")
    if sets.get("after_remove") is not None:
        fail(f"named_sets: with both removed, Select > Sets still lists {sets.get('after_remove')}")
