"""Gate cutfaces: opaque atoms cut by the front clipping plane show clean cut faces. Seen
on trypsin in spacefill around benzamidine (`focus resn BEN`, which clips): the faces of the spheres the plane cuts
were speckled, where neighbouring atoms' faces overlap on the plane (each fragment's depth rounds by turns around the
plane's: it was fixed first for translucent atoms only). Figures at 960 × 720 under Studio and Swift (Swift draws no
occlusion: the dots are not the occlusion's). An isolated dot: a drawn pixel standing out from its 3×3 median by over
40 with at most one of its 8 neighbours within 20 of it (a line, an outline or an edge has two or more: it does not
count). With the plane the share of isolated dots is at most RATIO_MAX times the share with `clip off`, plus 0.05%,
and at most DOTS_MAX (before it was fixed: Studio 1.15% against 0.40%, Swift 0.98% against 0.25%). Two renders of the clipped
view are the same bytes."""
from __future__ import annotations

from pathlib import Path

from .common import fail

DOTS_MAX = 0.008
RATIO_MAX = 1.6


def _median3(image):
    import numpy as np

    pad = np.pad(image, ((1, 1), (1, 1), (0, 0)), mode="edge")
    rows, cols = image.shape[:2]
    return np.median(np.stack([pad[dy:dy + rows, dx:dx + cols] for dy in range(3) for dx in range(3)]), axis=0)


def dots(image) -> float:
    """The share of the drawn pixels (away from a white background) that are isolated dots: standing out from their
    3×3 median by over 40, at most one of their 8 neighbours within 20 of them."""
    import numpy as np

    rgb = image[..., :3].astype(float)
    drawn = np.abs(rgb - 255).sum(-1) > 30
    out = np.abs(rgb - _median3(rgb)).sum(-1) > 40
    pad = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
    rows, cols = rgb.shape[:2]
    similar = np.zeros((rows, cols), int)
    for dy in range(3):
        for dx in range(3):
            if (dy, dx) != (1, 1):
                similar += np.abs(pad[dy:dy + rows, dx:dx + cols] - rgb).sum(-1) <= 20
    return float((out & (similar <= 1))[drawn].mean())


def check(gates) -> None:
    from .common import read_png

    results = []
    with gates.served_view([("tryp", gates.PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, _refused, _rules = gates.view_driver(vitrall)
        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))

        def figure(name: str):
            said = cmd(f"png {name} 960 720")
            return read_png(Path(said.split(" · saved ", 1)[1]))

        for look in ("studio", "swift"):
            cmd("reset")
            cmd(f"look {look}")
            cmd("style spacefill")
            cmd("focus resn BEN")
            cmd("style spacefill")
            clipped = figure(f"{look}-clipped")
            again = figure(f"{look}-again")
            if (clipped != again).any():
                fail(f"cutfaces {look}: two renders of the clipped view differ in "
                     f"{int((clipped != again).any(-1).sum())} pixels")
            cmd("clip off")
            whole = figure(f"{look}-whole")
            cut, uncut = dots(clipped), dots(whole)
            if cut > DOTS_MAX or cut > RATIO_MAX * uncut + 0.0005:
                fail(f"cutfaces {look}: {cut:.2%} of the drawn pixels are isolated dots where the plane cuts the "
                     f"spheres, {uncut:.2%} without it (at most {RATIO_MAX} times that plus 0.05%, and {DOTS_MAX:.1%})")
            results.append(f"{look} {cut:.2%} vs {uncut:.2%}")
    print("cutfaces: " + "; ".join(results) + "; reproducible")
