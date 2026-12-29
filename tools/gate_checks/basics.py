"""Report keys: error, gpu_errors, canvas, targets, panel_target. The view ran without GPU errors at the size it drew;
the panel's controls say they act on the selection while there is one, and on everything once it is cleared."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()

# What the titles of Licorice, Zoom and the first swatch say: the target, then the line.
PANEL_TARGET = {
    "selection": [("the selection", "draw licorice, selected"), ("the selection", "zoom selected"), ("", ", selected")],
    "none": [("everything", "style licorice"), ("everything", "zoom all"), ("", ", all")],
}


def check(report: dict, flags: frozenset[str]) -> None:
    if report.get("error") or report.get("gpu_errors"):
        fail(f"the view reported errors: {report.get('error') or report.get('gpu_errors')}")
    if report.get("canvas") != report.get("targets"):
        fail(f"the canvas {report.get('canvas')} and its render targets {report.get('targets')} differ")
    told = report.get("panel_target") or {}
    for state, asked in PANEL_TARGET.items():
        titles = told.get(state) or []
        if len(titles) != len(asked) or any(who not in t or not t.endswith(line) for t, (who, line) in zip(titles, asked)):
            fail(f"the panel's controls, {state}: {titles}, expected {asked}")
