"""Report key: clipped (no text cut). In the one skin (taller) with `ui layout default` at the check's window
size, a selection made, an atom picked and a style rule whose row label is at least 40 characters long, in two states,
`item` (the inspector's Item tab open) and `figure` (its Figure tab open): every visible button, label, heading, chip,
rule row label, the Picked text and the selection bar's count in the title bar, the left column, the selection bar,
the inspector and the dock is measured, and none is clipped: its content wider or taller than its box while its overflow
hides it (an ellipsis, or text cut at its edge). Inputs, selects, the console's log and the status line are not measured.
In each state too, the console open, its field's placeholder fits it whole (the placeholder's text width, in the field's
font, within the field's content width)."""
from __future__ import annotations

from .common import fail
from .page import fail_if_any, listed

NEEDS: frozenset[str] = frozenset()

STATES = ("item", "figure")
LEAST_MEASURED = 30
LEAST_RULE = 40


def check(report: dict, flags: frozenset[str]) -> None:
    clipped = report.get("clipped")
    if not isinstance(clipped, dict):
        fail(f"no clipped in the report: {clipped!r}")
    problems: list[str] = []
    if clipped.get("skin") != "taller":
        problems.append(f"measured in the skin {clipped.get('skin')!r}, not taller")
    states = clipped.get("states") or {}
    for name in STATES:
        s = states.get(name)
        if not isinstance(s, dict):
            problems.append(f"{name}: not measured (states in the report: {sorted(states)})")
            continue
        measured = s.get("measured")
        if not isinstance(measured, int) or measured < LEAST_MEASURED:
            problems.append(f"{name}: {measured!r} elements measured, fewer than {LEAST_MEASURED}")
        rule = s.get("longest_rule")
        if not isinstance(rule, str) or len(rule) < LEAST_RULE:
            problems.append(f"{name}: the longest style rule row label {rule!r} is shorter than {LEAST_RULE} characters")
        if not s.get("picked"):
            problems.append(f"{name}: no Picked text shown ({s.get('picked')!r})")
        field = s.get("field")
        if not isinstance(field, dict):
            problems.append(f"{name}: the console's field not measured: {field!r}")
        else:
            text, room = field.get("placeholder_width"), field.get("content_width")
            if not all(isinstance(v, (int, float)) and v > 0 for v in (text, room)):
                problems.append(f"{name}: the console's field measures must be positive numbers: {field}")
            elif text > room + 1:
                problems.append(f"{name}: the console's placeholder needs {text:.0f}px, the field has {room:.0f}px: it is cut")
        cut = s.get("clipped")
        if not isinstance(cut, list):
            problems.append(f"{name}: clipped must be a list: {cut!r}")
        elif cut:
            problems.append(f"{name}: {len(cut)} texts cut: " + listed(
                [f"{c.get('region')} {c.get('name')} {c.get('text')!r} ({c.get('scroll')} in {c.get('client')})"
                 for c in cut], 8))
    fail_if_any("clipped", problems)
