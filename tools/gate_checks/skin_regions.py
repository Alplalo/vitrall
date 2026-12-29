"""Report key: skin_regions (every skin whole). In each skin (taller, the one skin), in its one theme
(paper), with the console opened: the point at the centre of #console-log is inside #console-log (nothing
covers the log); and in each skin the left column's background (as drawn) has luminance above 0.6."""
from __future__ import annotations

from .common import fail
from .page import SKINS, THEMES, fail_if_any, luminance, rect_text

NEEDS: frozenset[str] = frozenset()

LEAD_BELOW, PAPER_ABOVE = 0.25, 0.6


def check(report: dict, flags: frozenset[str]) -> None:
    regions = report.get("skin_regions")
    if not isinstance(regions, dict):
        fail(f"no skin_regions in the report: {regions!r}")
    problems: list[str] = []
    for skin in SKINS:
        themes = regions.get(skin)
        if not isinstance(themes, dict):
            problems.append(f"{skin}: not measured (skins in the report: {sorted(regions)})")
            continue
        for theme in THEMES:
            m = themes.get(theme)
            if not isinstance(m, dict):
                problems.append(f"{skin}, {theme}: not measured")
                continue
            where = f"{skin}, {theme}, the console opened (data-dock {m.get('dock')!r})"
            if m.get("console_log") is None:
                problems.append(f"{where}: no #console-log on the page")
            elif not m.get("inside"):
                hit = m.get("hit") or f"nothing (outside the {m.get('window')} window)"
                problems.append(f"{where}: the point at the centre of #console-log {m.get('centre')} (the log at "
                                f"{rect_text(m.get('console_log'))}) is on {hit}, not in the log")
            backgrounds = m.get("backgrounds") or {}
            left = (backgrounds.get("left") or {}).get("effective")
            lum = luminance(left)
            others = ", ".join(f"{label} {luminance((backgrounds.get(key) or {}).get('effective')) or 0:.3f}"
                               for key, label in (("selbar", "the selection bar"), ("console_log", "#console-log")))
            if lum is None:
                problems.append(f"{where}: the left column's background {left!r} cannot be read")
            elif theme == "lead" and not lum < LEAD_BELOW:
                problems.append(f"{skin}, lead: the left column (#scenes) stays light: its background {left} has "
                                f"luminance {lum:.3f}, not below {LEAD_BELOW} ({others})")
            elif theme == "paper" and not lum > PAPER_ABOVE:
                problems.append(f"{skin}, paper: the left column (#scenes) is dark: its background {left} has "
                                f"luminance {lum:.3f}, not above {PAPER_ABOVE} ({others})")
    fail_if_any("skin_regions", problems)
