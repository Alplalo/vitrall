"""Report key: kit (one visual system, the taller skin). In the taller skin with `ui layout default`, the
Item tab and the console shown, in its one theme (paper), over every visible button and select of the title
bar, the left column, the selection bar, the inspector and the dock: one font-family; at most two button
heights, each from 24 to 32 px; one border-radius; each title-bar button reads as a button (a visible border, or a
background other than the title bar's), but the names of its menus, words as high as the bar;
the inspector's panel area, the left column and the selection bar share one background colour (as drawn); the left
column's luminance is above 0.6. Once: the run's bar shows on neither cage nor the docking, which
have no frames."""
from __future__ import annotations

import re

from .common import fail
from .page import THEMES, TOLERANCE, colour, fail_if_any, fmt, listed, luminance, px, same_colour

NEEDS: frozenset[str] = frozenset({"poses"})

HEIGHTS = (24, 32)
MOST_HEIGHTS = 2
SURFACES = (("panel", "the inspector's panel area (#inspector-item)"), ("left", "the left column (#scenes)"),
            ("selbar", "the selection bar (#selbar)"))
MENU_NAME = re.compile(r"'(File|Edit|Select|View|Tools|Help)'$")
LEAD_BELOW, PAPER_ABOVE = 0.25, 0.6


def _name(c: dict) -> str:
    return f"{c.get('region')} {c.get('name')}"


def _by_value(controls: list[dict], prop: str) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    for c in controls:
        groups.setdefault((c.get("style") or {}).get(prop, ""), []).append(_name(c))
    return groups


def _groups_text(groups: dict[str, list[str]]) -> str:
    return "; ".join(f"{value!r} on {len(names)} ({listed(names, 3)})" for value, names in groups.items())


def _theme(theme: str, t: dict, problems: list[str]) -> None:
    where = f"taller, {theme}"
    controls = t.get("controls") or []
    if not controls:
        problems.append(f"{where}: no visible buttons or selects were found")
        return
    families = _by_value(controls, "font-family")
    if len(families) > 1:
        problems.append(f"{where}: {len(families)} font-families on buttons and selects: {_groups_text(families)}")

    menus = [c for c in controls if c.get("region") == "titlebar" and MENU_NAME.search(c.get("name") or "")]
    tall = [f"{_name(c)} {(c.get('style') or {}).get('height')}" for c in menus
            if abs((px((c.get("style") or {}).get("height")) or 0) - 36) > TOLERANCE]
    if tall:
        problems.append(f"{where}: names of menus not as high as the bar: {listed(tall)}")
    buttons = [c for c in controls if c.get("tag") == "button" and c not in menus]
    heights: list[tuple[float, list[str]]] = []
    unread = []
    for c in buttons:
        h = px((c.get("style") or {}).get("height"))
        if h is None:
            unread.append(f"{_name(c)} {(c.get('style') or {}).get('height')!r}")
            continue
        group = next((g for g in heights if abs(g[0] - h) <= TOLERANCE), None)
        if group:
            group[1].append(_name(c))
        else:
            heights.append((h, [_name(c)]))
    if unread:
        problems.append(f"{where}: button heights not in px: {listed(unread)}")
    if len(heights) > MOST_HEIGHTS:
        problems.append(f"{where}: {len(heights)} button heights, at most {MOST_HEIGHTS}: "
                        + "; ".join(f"{fmt(h)} px on {len(n)} ({listed(n, 3)})" for h, n in heights))
    outside = [(h, n) for h, n in heights if not HEIGHTS[0] - TOLERANCE <= h <= HEIGHTS[1] + TOLERANCE]
    if outside:
        problems.append(f"{where}: button heights outside {HEIGHTS[0]}-{HEIGHTS[1]} px: "
                        + "; ".join(f"{fmt(h)} px on {len(n)} ({listed(n, 3)})" for h, n in outside))

    radii = _by_value(controls, "border-radius")
    if len(radii) > 1:
        problems.append(f"{where}: {len(radii)} border-radii on buttons and selects: {_groups_text(radii)}")

    backgrounds = t.get("backgrounds") or {}
    bar = (backgrounds.get("titlebar") or {}).get("effective")
    for c in controls:
        if c.get("region") != "titlebar" or c not in buttons:
            continue
        style = c.get("style") or {}
        width = px(style.get("border-top-width"))
        edge, fill = style.get("border-top-color"), style.get("background-color")
        edge_c, fill_c = colour(edge), colour(fill)
        bordered = bool(width) and edge_c is not None and edge_c[3] > 0 and not same_colour(edge, bar)
        filled = fill_c is not None and fill_c[3] > 0 and not same_colour(fill, bar)
        if not (bordered or filled):
            problems.append(f"{where}: the title bar's {c.get('name')} reads as bare text: border "
                            f"{style.get('border-top-width')} {edge}, background {fill}, on the title bar's {bar}")

    if not isinstance(t.get("selected_tab"), dict):
        problems.append(f"{where}: the inspector's selected tab is missing: {t.get('selected_tab')!r}")

    drawn = {key: (backgrounds.get(key) or {}).get("effective") for key, _ in SURFACES}
    first = drawn[SURFACES[0][0]]
    if any(v is None for v in drawn.values()) or not all(same_colour(first, v) for v in drawn.values()):
        problems.append(f"{where}: the panel surfaces differ: "
                        + ", ".join(f"{label} {drawn[key]}" for key, label in SURFACES))

    left = drawn["left"]
    lum = luminance(left)
    if lum is None:
        problems.append(f"{where}: the left column's background {left!r} cannot be read")
    elif theme == "lead" and not lum < LEAD_BELOW:
        problems.append(f"{where}: the left column's background {left} has luminance {lum:.3f}, "
                        f"not below {LEAD_BELOW}")
    elif theme == "paper" and not lum > PAPER_ABOVE:
        problems.append(f"{where}: the left column's background {left} has luminance {lum:.3f}, "
                        f"not above {PAPER_ABOVE}")


def check(report: dict, flags: frozenset[str]) -> None:
    kit = report.get("kit")
    if not isinstance(kit, dict):
        fail(f"no kit in the report: {kit!r}")
    themes = kit.get("themes") or {}
    problems: list[str] = []
    for theme in THEMES:
        t = themes.get(theme)
        if not isinstance(t, dict):
            problems.append(f"taller, {theme}: not measured (themes in the report: {sorted(themes)})")
            continue
        if t.get("theme") != theme:
            problems.append(f"taller, {theme}: measured with data-theme {t.get('theme')!r}")
        _theme(theme, t, problems)
    run = kit.get("run") or {}
    for scene in ("cage", "dock"):
        m = run.get(scene)
        if not isinstance(m, dict):
            problems.append(f"vitrall: the run's bar was not looked for on {scene}: {m!r}")
        elif m.get("shown") is not False:
            problems.append(f"vitrall: the run's bar shows on {scene}, which has no frames ({m!r})")
    fail_if_any("kit", problems)
