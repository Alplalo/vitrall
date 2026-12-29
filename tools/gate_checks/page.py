"""What the page's checks share (texts, bar_layout, inspector_layout, kit, skin_regions): CSS colours and lengths read
from computed styles, WCAG relative luminance, rects, and one failure listing every problem found."""
from __future__ import annotations

import re

from .common import fail

SKINS = ("taller",)
THEMES = ("paper",)
TOLERANCE = 0.5  # px: two rects or lengths within it are the same
MOST_PROBLEMS = 24  # problems listed in one failure; the rest are counted


def colour(text) -> tuple[float, float, float, float] | None:
    """A computed CSS colour ('rgb(r, g, b)', 'rgba(r, g, b, a)', 'transparent') as (r, g, b, a), r-b in 0-255."""
    if not isinstance(text, str):
        return None
    text = text.strip()
    if text == "transparent":
        return (0.0, 0.0, 0.0, 0.0)
    found = re.fullmatch(r"rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)", text)
    if not found:
        return None
    r, g, b = (float(found.group(k)) for k in (1, 2, 3))
    alpha = found.group(4)
    a = 1.0 if alpha is None else float(alpha[:-1]) / 100 if alpha.endswith("%") else float(alpha)
    return (r, g, b, a)


def same_colour(a, b) -> bool:
    """Whether two computed colours are the same, to one unit per channel and 0.01 of alpha."""
    ca, cb = colour(a), colour(b)
    if ca is None or cb is None:
        return a == b
    return all(abs(x - y) <= 1 for x, y in zip(ca[:3], cb[:3])) and abs(ca[3] - cb[3]) <= 0.01


def luminance(text) -> float | None:
    """The WCAG 2 relative luminance of a computed colour (its alpha ignored), or None if it cannot be read."""
    c = colour(text)
    if c is None:
        return None

    def linear(v: float) -> float:
        v /= 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4

    r, g, b = (linear(v) for v in c[:3])
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def px(text) -> float | None:
    """A computed length in px ('28px', '27.5px') as a number, or None."""
    if isinstance(text, (int, float)):
        return float(text)
    if not isinstance(text, str):
        return None
    found = re.fullmatch(r"\s*(-?[\d.]+)px\s*", text)
    return float(found.group(1)) if found else None


def is_rect(rect) -> bool:
    return isinstance(rect, list) and len(rect) == 4 and all(isinstance(v, (int, float)) for v in rect)


def shown(rect) -> bool:
    """Whether a rect has a size."""
    return is_rect(rect) and rect[2] > 0 and rect[3] > 0


def fmt(v) -> str:
    """A number as the messages write it: at most two decimals."""
    return f"{v:.2f}".rstrip("0").rstrip(".") if isinstance(v, float) else str(v)


def rect_text(rect) -> str:
    if not is_rect(rect):
        return repr(rect)
    left, top, width, height = rect
    return f"left {fmt(left)}, top {fmt(top)}, {fmt(width)}×{fmt(height)}"


def listed(items, most: int = 4) -> str:
    """Items joined with ', ', the first `most` only, then how many more."""
    items = list(items)
    head = ", ".join(str(i) for i in items[:most])
    return head if len(items) <= most else f"{head} and {len(items) - most} more"


def fail_if_any(key: str, problems: list[str]) -> None:
    """Fail naming the key and every problem (the first MOST_PROBLEMS of them, then how many more), if any."""
    if not problems:
        return
    shown_problems = problems[:MOST_PROBLEMS]
    more = len(problems) - len(shown_problems)
    fail(f"{key}: {len(problems)} problem{'s' if len(problems) != 1 else ''}:\n- " + "\n- ".join(shown_problems)
         + (f"\n- ... and {more} more" if more else ""))
