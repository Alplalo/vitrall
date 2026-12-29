"""The images `vitrall check` posts, for the gpu gate: the render (check.png) and captures of the whole page.

Besides the render, the check posts a capture of the whole page as it leaves it, panel and view (check-page.png), and
a step may post one of its own state (check-page-NAME.png). The gate requires the render and the first capture, checks
each capture is a real one, and keeps them all in VITRALL_GATE_ARTIFACTS when that names a folder: the panel's text
is read there, which the render does not show.
"""
from __future__ import annotations

import shutil
from pathlib import Path

from .common import fail, read_png

# The most page captures a check posts.
PAGE_CAPTURES = 6


def check_page_captures(results: Path) -> list[Path]:
    """The page captures in results, check-page.png first: each at least 1000x500 (the window is 1600x900) and not
    one flat colour. Fails without check-page.png or past PAGE_CAPTURES."""
    first = results / "check-page.png"
    if not first.is_file():
        fail("`vitrall check` posted no capture of the page (check-page.png): the tab, panel and view as the check "
             "leaves them")
    pages = [first, *sorted(results.glob("check-page-*.png"))]
    if len(pages) > PAGE_CAPTURES:
        fail(f"`vitrall check` posted {len(pages)} page captures; at most {PAGE_CAPTURES}")
    for page in pages:
        pixels = read_png(page)[..., :3]
        height, width = pixels.shape[:2]
        if width < 1000 or height < 500:
            fail(f"{page.name} is {width}x{height}: not a capture of the 1600x900 window (at least 1000x500)")
        common = (pixels.reshape(-1, 3) == pixels[0, 0]).all(axis=1).mean()
        if common > 0.98:
            fail(f"{page.name} is one flat colour ({common:.1%} of it): the capture saw no page")
    return pages


def keep_check_images(results: Path, keep: str | None, base: str) -> None:
    """Check the render and the page captures, then copy them into keep (when there is one) as BASE.png and
    BASE-page*.png."""
    image = results / "check.png"
    if not image.is_file():
        fail("`vitrall check` posted no image")
    pages = check_page_captures(results)
    if keep:
        for source in (image, *pages):
            shutil.copy(source, Path(keep) / (base + source.name[len("check"):]))
