"""Report key: selection_light. The selection is lit in the view (an amber band with an ink rim around the selected
atoms' silhouette), never in a figure, and nothing amber appears without it: checked here with numpy on the three
crops the check posts per look (marks on, marks off, the export), around the selection on the membrane. A translucent
selection is lit too: a fourth crop per look, `glass`, marks on with the selection's atoms at 40%
(`opacity 40, SELECTION, atoms`), has at least half the amber pixels of the opaque one's band, 70% of them rimmed in
ink within 3 px (before it was fixed a translucent selection lost its band)."""
from __future__ import annotations

import base64

from .common import fail

NEEDS: frozenset[str] = frozenset()

AMBER = (242, 182, 64)  # #F2B640, the selection's colour (DECISIONS §3 --sel)
TOLERANCE = 14  # RGB distance (0-255) still counted as amber: the band is drawn flat, after the lighting
INK_LUMINANCE = 0.14  # a rim pixel: relative luminance at most this, so ink against amber (0.53) is at least 3:1


def _pixels(text: str, size: int):
    import numpy as np

    raw = np.frombuffer(base64.b64decode(text), dtype=np.uint8)
    if raw.size != size * size * 4:
        fail(f"selection_light: a crop has {raw.size} bytes, expected {size * size * 4}")
    return raw.reshape(size, size, 4)[:, :, :3].astype(np.float64)


def _amber(rgb):
    import numpy as np

    return np.sqrt(((rgb - np.array(AMBER, dtype=np.float64)) ** 2).sum(-1)) <= TOLERANCE


def _luminance(rgb):
    import numpy as np

    c = rgb / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return lin @ np.array([0.2126, 0.7152, 0.0722])


def check(report: dict, flags: frozenset[str]) -> None:
    import numpy as np

    light = report.get("selection_light")
    if not isinstance(light, dict):
        fail(f"no selection_light in the report: {light!r}")
    if not light.get("atoms"):
        fail(f"selection_light: the selection {light.get('selection')!r} selected no atoms")
    looks = light.get("looks") or []
    names = sorted(str(entry.get("look")) for entry in looks)
    if names != ["clear", "engraving", "illustration", "night", "studio", "swift", "warm"]:
        fail(f"selection_light: looks {names}, expected the seven there are")
    size = int(light.get("size") or 0)
    for entry in looks:
        name = entry.get("look")
        marks, plain, export = (_pixels(entry[k], size) for k in ("marks", "plain", "export"))
        lit, unlit, exported = _amber(marks), _amber(plain), _amber(export)
        n_lit, n_unlit, n_exported = int(lit.sum()), int(unlit.sum()), int(exported.sum())
        if n_lit < 40:
            fail(f"selection_light {name}: only {n_lit} amber pixels with marks on")
        if n_lit < 5 * (n_unlit + 1):
            fail(f"selection_light {name}: {n_lit} amber pixels with marks on against {n_unlit} without: no band")
        if abs(n_exported - n_unlit) > 5:
            fail(f"selection_light {name}: the export has {n_exported} amber pixels, the view without marks "
                 f"{n_unlit}: the light reached the figure")
        # The rim: most band pixels have an ink pixel within 3 px (the band is 3 px wide at 1080 lines, between the rims).
        ink = _luminance(marks) <= INK_LUMINANCE
        near = np.zeros_like(ink)
        for dy in range(-3, 4):
            for dx in range(-3, 4):
                near |= np.roll(np.roll(ink, dy, 0), dx, 1)
        rimmed = float((lit & near).sum()) / n_lit
        if rimmed < 0.8:
            fail(f"selection_light {name}: only {rimmed:.0%} of the band has an ink rim within 3 px")
        if "glass" not in entry:
            fail(f"selection_light {name}: no `glass` crop (the selection's atoms at 40%, marks on)")
        glass = _pixels(entry["glass"], size)
        glass_lit = _amber(glass)
        n_glass = int(glass_lit.sum())
        if n_glass < max(40, n_lit // 2):
            fail(f"selection_light {name}: the selection at 40% has {n_glass} amber pixels, the opaque one {n_lit}: "
                 "a translucent selection loses its band (at least half)")
        glass_ink = _luminance(glass) <= INK_LUMINANCE
        glass_near = np.zeros_like(glass_ink)
        for dy in range(-3, 4):
            for dx in range(-3, 4):
                glass_near |= np.roll(np.roll(glass_ink, dy, 0), dx, 1)
        glass_rimmed = float((glass_lit & glass_near).sum()) / n_glass
        if glass_rimmed < 0.7:
            fail(f"selection_light {name}: only {glass_rimmed:.0%} of the translucent selection's band has an ink "
                 "rim within 3 px (at least 70%)")
        # The dimming (S3b): with marks on, the unselected atoms' pixels move toward the look's background and lose
        # saturation. Atom pixels: away from the background in the plain crop, and neither band nor ink with marks on.
        background, dim = entry.get("background"), entry.get("dim")
        if not (isinstance(background, list) and len(background) == 3) or not isinstance(dim, (int, float)):
            fail(f"selection_light {name}: background {background!r} and dim {dim!r} missing")
        bg = np.array(background, dtype=np.float64)
        far_plain = np.sqrt(((plain - bg) ** 2).sum(-1))
        far_marks = np.sqrt(((marks - bg) ** 2).sum(-1))
        atoms_px = (far_plain > 30) & ~lit & ~ink & ~_amber(plain)
        if int(atoms_px.sum()) < 200:
            fail(f"selection_light {name}: only {int(atoms_px.sum())} atom pixels in the crop to measure dimming on")
        nearer = far_marks[atoms_px] < far_plain[atoms_px] * (1 - 0.1 * dim)
        if dim > 0 and nearer.mean() < 0.3:
            fail(f"selection_light {name}: only {nearer.mean():.0%} of the atom pixels moved toward the background "
                 f"with marks on (dim {dim})")

        def saturation(rgb):
            return rgb.max(-1) - rgb.min(-1)

        if dim > 0 and saturation(marks)[atoms_px].mean() >= saturation(plain)[atoms_px].mean():
            fail(f"selection_light {name}: the atoms are no less saturated with marks on (dim {dim})")
    # Offscreen renders are reproducible: the first look's marks crop, rendered a second time, is the same bytes.
    again = looks[0].get("again")
    if again is None:
        fail("selection_light: the first look has no `again` crop (its marks render repeated)")
    if again != looks[0]["marks"]:
        changed = int((_pixels(again, size) != _pixels(looks[0]["marks"], size)).any(-1).sum())
        fail(f"selection_light: rendering the first look again changed {changed} pixels; offscreen renders must "
             "be reproducible")
