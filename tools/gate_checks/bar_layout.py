"""Report key: bar_layout (a selection bar with fixed slots). In each skin (taller, the one skin), in the
check's layout, on the membrane, in five states (S0 nothing selected, S1 `protein` entered, S2 `select resn XYZ`
with no atoms, S3 `resn )` entered: an error, S4 `select water`: a long count): every control of the bar (the field,
the result line, each button, select and input, the swatches among them) keeps its left, width and top, and the bar
its height, within 0.5 px of S0's: nothing moves, wraps or grows; each swatch is at least 16 × 16 px; every button,
select and input has a non-empty title; each swatch's title names a colour the console knows (`color NAME, resn XYZ`
is answered, not refused); and in S3 an element whose text holds the error message has a size, lies inside the
viewport, and is not covered (the point at its centre is on it)."""
from __future__ import annotations

from .common import fail
from .page import SKINS, TOLERANCE, fail_if_any, fmt, is_rect, listed, rect_text

NEEDS: frozenset[str] = frozenset()

STATES = ("S0", "S1", "S2", "S3", "S4")
STATE_TEXT = {"S0": "S0 (nothing selected)", "S1": "S1 (protein)", "S2": "S2 (resn XYZ, no atoms)",
              "S3": "S3 (resn ): an error)", "S4": "S4 (water, a long count)"}
SWATCH_MIN = 16
TITLED = {"button", "select", "input", "textarea"}  # the result line is a text, not a control a title explains


def _moves(skin: str, states: dict, problems: list[str]) -> None:
    """Each control's left, width and top, and the bar's height, against S0's."""
    base = {c.get("control"): c for c in states["S0"].get("controls") or []}
    names = list(base)
    for state in STATES[1:]:
        for c in states[state].get("controls") or []:
            if c.get("control") not in base:
                names.append(c.get("control"))
                base[c.get("control")] = {"control": c.get("control"), "rect": None}
    moved = []
    for name in names:
        changed = []
        for state in STATES[1:]:
            here = next((c for c in states[state].get("controls") or [] if c.get("control") == name), None)
            a, b = base[name].get("rect"), here.get("rect") if here else None
            if not is_rect(a) or not is_rect(b):
                if a != b:
                    changed.append(f"in {state} {rect_text(b)}, in S0 {rect_text(a)}")
                continue
            changes = [f"{label} {fmt(a[k])} → {fmt(b[k])}" for k, label in ((0, "left"), (2, "width"), (1, "top"))
                       if abs(a[k] - b[k]) > TOLERANCE]
            if changes:
                changed.append(f"S0 → {state} {', '.join(changes)}")
        if changed:
            moved.append(f"{name} ({listed(changed, 2)})")
    if moved:
        problems.append(f"{skin}: {len(moved)} controls move or resize from S0 to "
                        f"{', '.join(STATE_TEXT[s] for s in STATES[1:])}: {listed(moved, 5)}")
    heights = {state: (states[state].get("bar") or [None] * 4)[3] for state in STATES}
    if not all(isinstance(h, (int, float)) for h in heights.values()):
        problems.append(f"{skin}: the bar (#selbar) is missing in some state: {heights}")
    elif max(heights.values()) - min(heights.values()) > TOLERANCE:
        problems.append(f"{skin}: the bar's height changes: "
                        + ", ".join(f"{state} {fmt(h)}" for state, h in heights.items()))


def check(report: dict, flags: frozenset[str]) -> None:
    bar = report.get("bar_layout")
    if not isinstance(bar, dict):
        fail(f"no bar_layout in the report: {bar!r}")
    skins = bar.get("skins") or {}
    message = bar.get("error_message")
    window = bar.get("window")
    problems: list[str] = []
    for skin in SKINS:
        entry = skins.get(skin)
        if not isinstance(entry, dict):
            problems.append(f"{skin}: not measured (skins in the report: {sorted(skins)})")
            continue
        states = entry.get("states") or {}
        absent = [s for s in STATES if not isinstance(states.get(s), dict)]
        if absent:
            problems.append(f"{skin}: states not measured: {absent}")
            continue
        missing = sorted({c.get("control") for s in STATES for c in states[s].get("controls") or []
                          if c.get("missing")})
        if missing:
            problems.append(f"{skin}: controls not on the page: {', '.join(missing)}")
        _moves(skin, states, problems)

        small = []
        for state in STATES:
            for c in states[state].get("controls") or []:
                rect = c.get("rect")
                if str(c.get("control", "")).startswith("swatch") and is_rect(rect) and (
                        rect[2] < SWATCH_MIN or rect[3] < SWATCH_MIN):
                    small.append(f"{c['control']} {fmt(rect[2])}×{fmt(rect[3])} in {state}")
        if small:
            problems.append(f"{skin}: swatches smaller than {SWATCH_MIN}×{SWATCH_MIN} px: {listed(small, 6)}")

        untitled: dict[str, list[str]] = {}
        for state in STATES:
            for c in states[state].get("controls") or []:
                if c.get("tag") in TITLED and not (c.get("title") or "").strip():
                    untitled.setdefault(c.get("control"), []).append(state)
        if untitled:
            named = [f"{name} (in {', '.join(s)})" if len(s) < len(STATES) else name for name, s in untitled.items()]
            problems.append(f"{skin}: {len(named)} controls without a title: {listed(named, 8)}")

        colours = entry.get("colours") or []
        if not colours:
            problems.append(f"{skin}: no swatch's colour was typed (no swatches in #select-swatches)")
        for c in colours:
            if c.get("name") is None:
                problems.append(f"{skin}: {c.get('swatch')} has no title to name its colour")
            elif not c.get("ok"):
                problems.append(f"{skin}: {c.get('swatch')} (title {c.get('title')!r}): `{c.get('line')}` is refused: "
                                f"{c.get('answer')!r}")

        texts = states["S3"].get("error_texts")
        if not message:
            problems.append(f"{skin}: S3's error message is unknown ({message!r})")
        elif not any(t.get("inside") and t.get("on_top") for t in texts or []):
            seen = "; ".join(f"{t.get('element')} at {rect_text(t.get('rect'))}"
                             f"{'' if t.get('on_top') else ', covered or hidden'}" for t in texts or []) or "none"
            problems.append(f"{skin}: in {STATE_TEXT['S3']} no element showing the error {message!r} has a size inside "
                            f"the {window} viewport, uncovered (elements holding it: {seen})")
    fail_if_any("bar_layout", problems)
