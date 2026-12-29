"""Report key: inspector_layout (the inspector beside the view). In each skin, with `ui layout default` at the
check's window size (1600 × 900): as found, once the Item tab is opened, and 4 frames after a click (mousedown,
mouseup, click) at the centre of the view, the panel is shown beside the view, 300 px wide; the canvas's right edge is at or left of the inspector's left edge, and of the Item
panel's while it shows (they do not overlap); and the canvas keeps at least 60% of the window's width. After the
click the Item panel still shows, and the rects of the canvas, the inspector and the panel are those before it, within
0.5 px."""
from __future__ import annotations

from .common import fail
from .page import SKINS, TOLERANCE, fail_if_any, fmt, is_rect, rect_text, shown

NEEDS: frozenset[str] = frozenset()

MOMENTS = (("initial", "as found"), ("opened", "with the Item tab opened"),
           ("after_click", "after a click at the centre of the view"))
SHARE = 0.6
PANEL = 300


def _panel_visible(moment: dict) -> bool:
    return moment.get("panel_hidden") is False and shown(moment.get("panel"))


def check(report: dict, flags: frozenset[str]) -> None:
    layout = report.get("inspector_layout")
    if not isinstance(layout, dict):
        fail(f"no inspector_layout in the report: {layout!r}")
    skins = layout.get("skins") or {}
    window = layout.get("window")
    width = window[0] if isinstance(window, list) and window else None
    problems: list[str] = []
    for skin in SKINS:
        entry = skins.get(skin)
        if not isinstance(entry, dict):
            problems.append(f"{skin}: not measured (skins in the report: {sorted(skins)})")
            continue
        for key, said in MOMENTS:
            m = entry.get(key)
            where = f"{skin}, `ui layout {layout.get('layout')}`, {window}, {said}"
            if not isinstance(m, dict):
                problems.append(f"{where}: not measured")
                continue
            view, inspector, panel = m.get("view"), m.get("inspector_rect"), m.get("panel")
            if not is_rect(view) or not is_rect(inspector):
                problems.append(f"{where}: #view {rect_text(view)}, #inspector {rect_text(inspector)}")
                continue
            visible = _panel_visible(m)
            if not m.get("shown") or not visible or abs(inspector[2] + inspector[0] - width) > 20:
                problems.append(f"{where}: the panel is not shown at the view's right: {rect_text(inspector)}, the Style tab "
                                f"{'hidden' if m.get('panel_hidden') else rect_text(panel)}")
            if abs(inspector[2] - PANEL) > TOLERANCE:
                problems.append(f"{where}: the panel is {fmt(inspector[2])} px wide, not {PANEL}")
            right = view[0] + view[2]
            if right > inspector[0] + TOLERANCE:
                problems.append(f"{where}: the canvas's right edge {fmt(right)} is right of the inspector's left edge "
                                f"{fmt(inspector[0])}")
            if visible and right > panel[0] + TOLERANCE:
                problems.append(f"{where}: the Item panel ({rect_text(panel)}) covers the canvas: its left edge "
                                f"{fmt(panel[0])} is left of the canvas's right edge {fmt(right)}")
            if isinstance(width, (int, float)) and view[2] < SHARE * width:
                problems.append(f"{where}: the canvas is {fmt(view[2])} px wide, {view[2] / width:.0%} of the window's "
                                f"{width}: under {SHARE:.0%}")
        opened, after = entry.get("opened"), entry.get("after_click")
        if isinstance(opened, dict) and isinstance(after, dict):
            where = f"{skin}, `ui layout {layout.get('layout')}`, after a click at {entry.get('click_at')} on " \
                    f"{entry.get('click_target')}"
            if not _panel_visible(after):
                problems.append(f"{where}: the Item panel no longer shows (hidden {after.get('panel_hidden')!r}, "
                                f"{rect_text(after.get('panel'))})")
            for name, label in (("view", "#view"), ("inspector_rect", "#inspector"), ("panel", "#inspector-item")):
                a, b = opened.get(name), after.get(name)
                if is_rect(a) and is_rect(b):
                    if any(abs(x - y) > TOLERANCE for x, y in zip(a, b)):
                        problems.append(f"{where}: {label} moved: {rect_text(a)} before, {rect_text(b)} after")
                elif a != b:
                    problems.append(f"{where}: {label} {rect_text(a)} before, {rect_text(b)} after")
    fail_if_any("inspector_layout", problems)
