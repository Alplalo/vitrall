"""Report key: layout_fit. Every skin fits the page at the check's size: with a long count showing (`water` on the
membrane) the target's strip and its buttons are inside the panel, none cut."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()

SKINS = ("taller",)


def check(report: dict, flags: frozenset[str]) -> None:
    fit = report.get("layout_fit")
    if not isinstance(fit, dict):
        fail(f"no layout_fit in the report: {fit!r}")
    for skin in SKINS:
        entry = fit.get(skin)
        if not isinstance(entry, dict):
            fail(f"layout_fit: no entry for the {skin} skin: {sorted(fit)}")
        scroll, client = entry.get("selbar_scroll"), entry.get("selbar_client")
        if not isinstance(scroll, (int, float)) or not isinstance(client, (int, float)) or client <= 0:
            fail(f"layout_fit {skin}: the target's widths {scroll!r} / {client!r}")
        if scroll > client:
            fail(f"layout_fit {skin}: with a long count the target needs {scroll} px of its {client}: some of it is cut")
