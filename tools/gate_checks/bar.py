"""Report key: selection_bar. The selection bar acts on the selection, or with none on everything shown: each of its
controls, clicked in both states, sends the line expected and the line runs without error (read back from the
console's echo of panel lines); the controls with no meaning without a selection are disabled then."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()

SWATCH = "#3fa7a0"  # the second swatch (teal), in web/src/core/swatches.ts

EXPECTED = {
    "selected": {
        "hide-others": "show only selected",
        "carbons": f"color {SWATCH}, selected and elem C, atoms",
        "swatch": f"color {SWATCH}, selected",
        "show": "show selected",
    },
    "none": {
        "show": "show all",
        "swatch": f"color {SWATCH}, all",
        "carbons": f"color {SWATCH}, elem C, atoms",
        "zoom": "zoom all",
    },
}
DISABLED_WITHOUT = {"hide", "hide-others"}


def check(report: dict, flags: frozenset[str]) -> None:
    bar = report.get("selection_bar")
    if not isinstance(bar, dict):
        fail(f"no selection_bar in the report: {bar!r}")
    for state, lines in EXPECTED.items():
        clicks = {c.get("control"): c for c in (bar.get(state) or [])}
        for control, line in lines.items():
            click = clicks.get(control)
            if not click:
                fail(f"selection_bar {state}: no click on {control} recorded: {sorted(clicks)}")
            if click.get("line") != line:
                fail(f"selection_bar {state}: {control} sent {click.get('line')!r}; expected {line!r}")
            if not click.get("ok"):
                fail(f"selection_bar {state}: {control}'s line {line!r} was answered {click.get('answer')!r}")
    disabled = set(bar.get("disabled_without") or [])
    if not DISABLED_WITHOUT <= disabled:
        fail(f"selection_bar: without a selection {sorted(DISABLED_WITHOUT - disabled)} are not disabled")
    for state, target in (("selected", "MOL"), ("none", "Everything")):
        if target not in (bar.get(f"target_{state}") or ""):
            fail(f"selection_bar {state}: the strip says {bar.get(f'target_{state}')!r}, not {target!r}")
