"""Report key: opacity_panel. The Item panel's Opacity slider and the opacity rules' rows, driven on the
membrane after every other step of the check, as a person would: with the selection `ligand` and the part Atoms, the
slider set to 40 sends `opacity 40, selected, atoms` (one row, 'atoms opacity 40% · ligand', and the ligand's pixels
change); set again to 60 on the same selection and part, it rewrites that rule (`rule 1 = opacity 60, ligand, atoms`,
still one row) instead of stacking another; the row's own range set to 25 sends `rule 1 = opacity 25, ligand, atoms`,
and the slider then shows the selection's 25; the row's range can be dragged without dragging its row (a
person dragging it moved the row): while a pointer is down on the range its row is not draggable, it is again once the
pointer is up, a dragstart that begins on the range is cancelled and the rows stay as they were; with no selection and
the part All the slider set to 50 sends `opacity 50, all` (a second row), and every opacity row's label then shows its
whole text, wrapping as the other rows' labels do rather than ending in an ellipsis (its percent was hidden);
that row's × sends `remove 2`; the first row's range dragged to 30 shows 'atoms opacity 30% · ligand' in its label
before it is released (an input event, no line sent), then sends `rule 1 = opacity 30, ligand, atoms` at release; Reset
styles leaves no row. The slider runs from 5 to 100 by 5, shows its value as a percent, offers the parts All, Atoms,
Carbons, Cartoon and Surface, and names its target as the other groups do. Each panel action's line is in the console log,
marked."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()

LINES = ("opacity 40, selected, atoms", "rule 1 = opacity 60, ligand, atoms", "rule 1 = opacity 25, ligand, atoms",
         "opacity 50, all", "remove 2", "rule 1 = opacity 30, ligand, atoms")


def _rows(rows, what: str) -> list[tuple[str, bool]]:
    if not isinstance(rows, list) or not all(isinstance(r, list) and len(r) == 2 for r in rows):
        fail(f"opacity_panel: {what} must be a list of [label, on]: {rows!r}")
    return [(str(label), on) for label, on in rows]


def check(report: dict, flags: frozenset[str]) -> None:
    panel = report.get("opacity_panel")
    if not isinstance(panel, dict):
        fail(f"no opacity_panel in the report: {panel!r}")
    control = panel.get("control")
    want = {"min": 5, "max": 100, "step": 5, "value": 100, "text": "100%",
            "parts": ["all", "atoms", "carbons", "cartoon", "surface"], "target": "Everything"}
    if control != want:
        fail(f"opacity_panel: the slider before any rule must be {want}: {control!r}")
    for key, rows in (
        ("rows_first", [("atoms opacity 40% · ligand", True)]),
        ("rows_again", [("atoms opacity 60% · ligand", True)]),
        ("rows_edited", [("atoms opacity 25% · ligand", True)]),
        ("rows_everything", [("atoms opacity 25% · ligand", True), ("opacity 50% · all", True)]),
        ("rows_removed", [("atoms opacity 25% · ligand", True)]),
        ("rows_reset", []),
    ):
        got = _rows(panel.get(key), key)
        if got != rows:
            fail(f"opacity_panel: {key} must be {rows}: {got}")
    drag = panel.get("range_drag")
    want_drag = {"draggable_pressed": False, "draggable_released": True, "dragstart_cancelled": True,
                 "rows_unchanged": True}
    if drag != want_drag:
        fail(f"opacity_panel: dragging a row's range must not drag its row: {drag!r}, expected {want_drag}")
    if panel.get("row_range") != {"min": 5, "max": 100, "step": 5, "value": 25}:
        fail(f"opacity_panel: the edited row's range must run 5 to 100 by 5 at 25: {panel.get('row_range')!r}")
    if panel.get("slider_after_edit") != {"value": 25, "text": "25%", "target": "ligand"}:
        fail(f"opacity_panel: after the row's edit the slider must show the selection's 25%: "
             f"{panel.get('slider_after_edit')!r}")
    if panel.get("labels_whole") is not True:
        fail(f"opacity_panel: with two opacity rows, every row's label must show its whole text (no ellipsis, its "
             f"scrollWidth within its clientWidth): {panel.get('labels_whole')!r}")
    if panel.get("label_live") != "atoms opacity 30% · ligand":
        fail(f"opacity_panel: dragging rule 1's range to 30 must show 'atoms opacity 30% · ligand' in its label "
             f"before release: {panel.get('label_live')!r}")
    changed = panel.get("ligand_changed")
    if not isinstance(changed, (int, float)) or changed < 2:
        fail(f"opacity_panel: at 40% the ligand's crop changed by {changed!r} on average (at least 2)")
    log = panel.get("log") or []
    for line in LINES:
        if not any(entry.get("text") == f"> {line}" and entry.get("panel") for entry in log):
            fail(f"opacity_panel: the console log has no panel line '> {line}': {log}")
    print("opacity_panel: the slider on the selection's atoms, again on the same rule, the row's range, everything, "
          "whole labels, the row's ×, a live drag, the range dragged alone, Reset styles")
