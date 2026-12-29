"""Report key: rule_rows. The Item panel's style rule rows as layers, driven on the membrane: three rules typed (hide
protein, a red colour and licorice on the ligand) give three rows, each with its label and on; unticking the first
row's box turns that rule off (more atoms drawn, its row unticked); the colour row's swatch and the representation
row's menu change their rule in its place; dragging the third row onto the first moves it there (the off rule staying
off); a click on a row's label puts `rule N = LINE` in the console's input. Each panel action's line is in the console
log, marked."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()

HIDE = "hide · protein"
RED = "colour #ff0000 · ligand"
GREEN = "colour #00ff00 · ligand"
LICORICE = "licorice · ligand"
BALLSTICK = "ball & stick · ligand"


def _rows(rows, what: str) -> list[tuple[str, bool]]:
    if not isinstance(rows, list) or not all(isinstance(r, list) and len(r) == 2 for r in rows):
        fail(f"rule_rows: {what} must be a list of [label, on]: {rows!r}")
    return [(str(label), on) for label, on in rows]


def check(report: dict, flags: frozenset[str]) -> None:
    rows = report.get("rule_rows")
    if not isinstance(rows, dict):
        fail(f"no rule_rows in the report: {rows!r}")
    for key, want in (
        ("rows_start", [(HIDE, True), (RED, True), (LICORICE, True)]),
        ("rows_off", [(HIDE, False), (RED, True), (LICORICE, True)]),
        ("rows_colour", [(HIDE, False), (GREEN, True), (LICORICE, True)]),
        ("rows_representation", [(HIDE, False), (GREEN, True), (BALLSTICK, True)]),
        ("rows_dragged", [(BALLSTICK, True), (HIDE, False), (GREEN, True)]),
    ):
        got = _rows(rows.get(key), key)
        if got != want:
            fail(f"rule_rows: {key} must be {want}: {got}")
    on, off = rows.get("drawn_on"), rows.get("drawn_off")
    if not isinstance(on, int) or not isinstance(off, int) or not 0 < on < off:
        fail(f"rule_rows: with `hide protein` off, more atoms must be drawn than with it on: {on} then {off}")
    if rows.get("refilled") != "rule 2 = hide protein":
        fail(f"rule_rows: a click on rule 2's label must put 'rule 2 = hide protein' in the console's input: "
             f"{rows.get('refilled')!r}")
    if rows.get("after_reset") != []:
        fail(f"rule_rows: after Reset styles, no rule row may remain: {rows.get('after_reset')!r}")
    log = rows.get("log") or []
    for line in ("rule 1 off", "rule 2 = color #00ff00, ligand", "rule 3 = draw ballstick, ligand", "rule 3 to 1"):
        if not any(entry.get("text") == f"> {line}" and entry.get("panel") for entry in log):
            fail(f"rule_rows: the console log has no panel line '> {line}': {log}")
