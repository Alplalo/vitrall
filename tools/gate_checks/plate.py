"""Gate plate: an optional plate for figures, as in an old atlas: a fine frame around the figure and a
centred caption under it. Driven by `vitrall cmd` on trypsin under Studio:
- `plate` alone answers `plate · off`; `plate Fig. 1 · Trypsin with benzamidine` answers `plate · Fig. 1 · Trypsin with
  benzamidine`;
- `png` at 1200 × 900 is still 1200 × 900; on each side a line of ink (luminance under 0.35) runs at least 80% of the
  span between the other two, the top one in the top 12% of the rows, the left and right in the outer 12% of the
  columns, the bottom one above the lowest 4% of the rows; outside the frame's lines, but for the caption under it,
  every pixel is the paper (the corners' colour within 3: the molecule stays inside);
- the caption: under the frame's bottom line there is ink, spanning at least 15% of the width, its columns' centre
  within 3% of the width from the middle;
- the plate scales with the figure: at 2400 × 1800 the margin above the frame is 1.6 to 2.4 times that at 1200 × 900;
- `png … transparent`: the corners' alpha 0, the frame's top line opaque (alpha 255);
- sessions keep it (`session save`, `plate off`, `session open`: `plate` answers the caption again); `undo` after
  `plate off` gives it back;
- `plate off`: no line of ink runs 80% of the width in the top 12% of the rows."""
from __future__ import annotations

from pathlib import Path

from .common import fail

CAPTION = "Fig. 1 · Trypsin with benzamidine"


def _lum(image):
    import numpy as np

    return image[..., :3].astype(float) @ np.array([0.2126, 0.7152, 0.0722]) / 255


def frame(image) -> dict | None:
    """The frame's four lines (top, bottom, left, right: the outermost row or column of ink running 80% of its span),
    or None."""
    import numpy as np

    ink = _lum(image) < 0.35
    h, w = ink.shape
    rows, cols = ink.mean(1), ink.mean(0)
    tops = [r for r in range(int(h * 0.12)) if rows[r] >= 0.8 * 0.76]
    lefts = [c for c in range(int(w * 0.12)) if cols[c] >= 0.8 * 0.6]
    rights = [c for c in range(w - int(w * 0.12), w) if cols[c] >= 0.8 * 0.6]
    if not tops or not lefts or not rights:
        return None
    top, left, right = tops[0], lefts[0], rights[-1]
    span = ink[:, left:right + 1].mean(1)
    bottoms = [r for r in range(top + 1, h - int(h * 0.04)) if span[r] >= 0.8]
    if not bottoms or ink[top, left:right + 1].mean() < 0.8:
        return None
    bottom = bottoms[-1]
    if ink[top:bottom + 1, left].mean() < 0.8 or ink[top:bottom + 1, right].mean() < 0.8:
        return None
    return {"top": top, "bottom": bottom, "left": left, "right": right}


def check(gates) -> None:
    import numpy as np

    from .common import read_png

    with gates.served_view([("tryp", gates.PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, _refused, _rules = gates.view_driver(vitrall)
        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))

        def figure(name: str, size: str = "1200 900"):
            said = cmd(f"png {name} {size}")
            return read_png(Path(said.split(" · saved ", 1)[1]))

        def expect(line: str, want: str) -> None:
            said = cmd(line)
            if said != want:
                fail(f"plate: `{line}` said {said!r}, expected {want!r}")

        cmd("look studio")
        expect("plate", "plate · off")
        expect(f"plate {CAPTION}", f"plate · {CAPTION}")
        plate = figure("plate")
        if plate.shape[:2] != (900, 1200):
            fail(f"plate: the figure is {plate.shape[1]}×{plate.shape[0]}, expected 1200×900")
        lines = frame(plate)
        if lines is None:
            fail("plate: no frame: on some side no line of ink runs 80% of its span where it should")
        corner = plate[:6, :6, :3].reshape(-1, 3).astype(float).mean(0)
        paper = np.abs(plate[..., :3].astype(float) - corner).max(-1) <= 3
        outside = np.ones(paper.shape, bool)
        t, b, l, r = lines["top"], lines["bottom"], lines["left"], lines["right"]
        outside[t:b + 1, l:r + 1] = False
        outside[b + 1:, :] = False
        stray = float((~paper & outside).mean())
        if stray > 0.0005:
            fail(f"plate: {stray:.2%} of the pixels outside the frame are not the paper: the molecule leaves it")
        ink = _lum(plate) < 0.35
        below = ink[b + 3:, :]
        columns = np.nonzero(below.any(0))[0]
        if columns.size == 0:
            fail("plate: no caption under the frame")
        spread = (columns.max() - columns.min()) / plate.shape[1]
        centre = (columns.min() + columns.max()) / 2 / plate.shape[1]
        if spread < 0.15 or abs(centre - 0.5) > 0.03:
            fail(f"plate: the caption spans {spread:.0%} of the width around {centre:.0%} (at least 15%, centred "
                 "within 3%)")

        big = figure("plate-big", "2400 1800")
        big_lines = frame(big)
        if big_lines is None:
            fail("plate: no frame at 2400 × 1800")
        ratio = big_lines["top"] / max(t, 1)
        if not 1.6 <= ratio <= 2.4:
            fail(f"plate: the margin above the frame is {t} px at 1200 × 900 and {big_lines['top']} at 2400 × 1800 "
                 "(the ratio from 1.6 to 2.4)")

        clear = figure("plate-clear", "1200 900 transparent")
        if clear.shape[2] < 4 or clear[:6, :6, 3].max() != 0:
            fail("plate: a transparent plate's corners are not transparent")
        clear_lines = frame(clear[..., :3] * (clear[..., 3:4] > 0) + 255 * (clear[..., 3:4] == 0))
        if clear_lines is None or clear[clear_lines["top"], (l + r) // 2, 3] != 255:
            fail("plate: a transparent plate's frame is not opaque")

        said = cmd("session save plated")
        if " · saved " not in said:
            fail(f"plate: `session save plated` said {said!r}")
        expect("plate off", "plate · off")
        cmd("session open plated")
        until("the session opened with its plate", lambda: cmd("plate") == f"plate · {CAPTION}",
              show=lambda: cmd("plate"))
        expect("plate off", "plate · off")
        cmd("undo")
        expect("plate", f"plate · {CAPTION}")
        expect("plate off", "plate · off")
        bare = figure("bare")
        if frame(bare) is not None:
            fail("plate: `plate off` still draws a frame")
    print(f"plate: frame at {t}/{b}/{l}/{r} px in 1200 × 900, the molecule inside, the caption {spread:.0%} wide "
          f"centred; margin ×{ratio:.2f} at 2400 × 1800; transparent; session, undo, off")
