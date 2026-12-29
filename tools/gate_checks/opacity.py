"""Gate opacity: a translucent surface, ribbon and atoms, in the real view driven by `vitrall cmd`
on trypsin at 960×720 under Studio. `opacity N, SEL, PART` (N from 1 to 100, percent; PART surface, cartoon or atoms) is
a rule like a
colour rule: answered `PART opacity N% · K atoms`, listed by `rules`, undone by `undo`, removed by `remove`, kept by a
session. With the protein's surface at 40% the ribbon shows through: inside the surface, the figure moves from the
opaque surface's toward the ribbon's (mean change over 12 per channel, and the change correlates over 0.5 with the
difference between the ribbon's figure and the surface's), and outside it nothing changes. At 100% the figure is the
opaque one. The ribbon at 40% over the white background is lighter by over 20, and so are the protein's sticks at 40%
(licorice); a rule with no part makes the sticks translucent too. Translucent spheres keep their volume and are clean
where the front clipping plane cuts them: the protein in spacefill at 35% around the ligand (`focus resn
BEN`, which clips) has a luminance spread over the drawn pixels at least half the opaque one's (0.33 before it was fixed, flat
discs), and the share of its drawn pixels standing out from their 3×3 median by over 40 (thin rims count too) is at
most 1.5 times the share with the clipping off (4.4 times before it was fixed: speckles on the cut faces), and under 1%.
Refused: 0 (nothing would be drawn: hide does that), over 100, not a number, an unknown part."""
from __future__ import annotations

import re
from pathlib import Path

from .common import fail, read_png


def _median3(image):
    import numpy as np

    pad = np.pad(image, ((1, 1), (1, 1), (0, 0)), mode="edge")
    rows, cols = image.shape[:2]
    return np.median(np.stack([pad[dy:dy + rows, dx:dx + cols] for dy in range(3) for dx in range(3)]), axis=0)


def _speckle(image, drawn) -> float:
    """The share of the drawn pixels standing out from their 3×3 median by over 40 (isolated dots, not edges)."""
    import numpy as np

    return float((np.abs(image - _median3(image)).sum(-1)[drawn] > 40).mean())


def _luminance(image):
    return image @ (0.2126, 0.7152, 0.0722)


def check(gates) -> None:
    import numpy as np

    entries = gates.PDB_ENTRIES
    with gates.served_view([("tryp", entries / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, refused, rules = gates.view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 960 720")
            if " · saved " not in said:
                fail(f"opacity: `png {name} 960 720` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(float)

        def expect(line: str, pattern: str) -> str:
            said = cmd(line)
            if not re.fullmatch(pattern, said):
                fail(f"opacity: `{line}` said {said!r}, expected {pattern!r}")
            return said

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("look studio")
        cmd("style cartoon")
        ribbon = figure("ribbon")
        cmd("surface protein")
        solid = figure("solid")
        inside = np.abs(solid - ribbon).sum(-1) > 60
        if float(inside.mean()) < 0.1:
            fail(f"opacity: the surface covers {float(inside.mean()):.1%} of the figure")

        expect("opacity 40, protein, surface", r"surface opacity 40% · \d+ atoms")
        if not any("surface opacity 40%" in part for part in cmd("rules").split(" · ")):
            fail(f"opacity: `rules` said {cmd('rules')!r}, with no 'surface opacity 40%'")
        glass = figure("glass")
        change = (glass - solid)[inside]
        toward = (ribbon - solid)[inside]
        if float(np.abs(change).mean()) < 12:
            fail(f"opacity: at 40% the surface's pixels changed by {float(np.abs(change).mean()):.1f} on average: "
                 "nothing shows through")
        corr = float(np.corrcoef(change.ravel(), toward.ravel())[0, 1])
        if corr < 0.5:
            fail(f"opacity: at 40% the change inside the surface correlates {corr:.2f} with the ribbon behind it")
        outside = float(np.abs(glass - solid)[~inside].mean())
        if outside > 1.5:
            fail(f"opacity: at 40% the figure outside the surface changed by {outside:.2f} on average")

        cmd("undo")
        if float(np.abs(figure("undone") - solid).mean()) > 1.0:
            fail("opacity: after `undo` the surface is not opaque again")
        cmd("opacity 40, protein, surface")
        said = cmd("session save glass")
        if " · saved " not in said:
            fail(f"opacity: `session save glass` said {said!r}")
        cmd("surface off")
        cmd("remove 1")
        cmd("session open glass")
        until("the session opened with its opacity rule",
              lambda: any("surface opacity 40%" in part for part in cmd("rules").split(" · ")),
              show=lambda: cmd("rules"))
        until("its surface back", lambda: cmd("surface").startswith("surface · protein"), show=lambda: cmd("surface"))
        if float(np.abs(figure("reopened") - glass).mean()) > 1.5:
            fail("opacity: the session reopened does not draw the translucent surface as before")
        cmd("remove 1")
        expect("opacity 100, protein, surface", r"surface opacity 100% · \d+ atoms")
        if float(np.abs(figure("full") - solid).mean()) > 1.0:
            fail("opacity: at 100% the surface is not the opaque one")
        cmd("remove 1")

        cmd("surface off")
        expect("opacity 40, protein, cartoon", r"cartoon opacity 40% · \d+ atoms")
        faded = figure("faded")
        drawn = np.abs(ribbon - 255).sum(-1) > 60
        lighter = float(faded[drawn].mean() - ribbon[drawn].mean())
        if lighter < 20:
            fail(f"opacity: the ribbon at 40% over white is lighter by {lighter:.1f} only")
        cmd("remove 1")

        cmd("style licorice")
        sticks = figure("sticks")
        expect("opacity 40, protein, atoms", r"atoms opacity 40% · \d+ atoms")
        drawn = np.abs(sticks - 255).sum(-1) > 60
        paler = float(figure("pale-sticks")[drawn].mean() - sticks[drawn].mean())
        if paler < 20:
            fail(f"opacity: the protein's sticks at 40% over white are lighter by {paler:.1f} only")
        cmd("remove 1")
        expect("opacity 40, protein", r"opacity 40% · \d+ atoms")
        if float(figure("pale-all")[drawn].mean() - sticks[drawn].mean()) < 20:
            fail("opacity: a rule with no part left the protein's sticks opaque")
        cmd("remove 1")

        cmd("style spacefill")
        cmd("focus resn BEN")
        cmd("style spacefill")
        solid_spheres = figure("spheres")
        drawn = np.abs(solid_spheres - 255).sum(-1) > 30
        expect("opacity 35, protein, atoms", r"atoms opacity 35% · \d+ atoms")
        glass_spheres = figure("glass-spheres")
        spread = float(_luminance(glass_spheres)[drawn].std() / max(_luminance(solid_spheres)[drawn].std(), 1e-6))
        if spread < 0.5:
            fail(f"opacity: translucent spheres at 35% keep {spread:.2f} of the opaque ones' luminance spread (at "
                 "least 0.5): flat discs, no volume")
        dots = _speckle(glass_spheres, drawn)
        cmd("clip off")
        unclipped = figure("glass-unclipped")
        dots_unclipped = _speckle(unclipped, np.abs(unclipped - 255).sum(-1) > 30)
        if dots > 0.01 or dots > 1.5 * dots_unclipped + 1e-4:
            fail(f"opacity: {dots:.2%} of the translucent spheres' pixels stand out where the clipping plane cuts "
                 f"them, {dots_unclipped:.2%} without clipping (at most 1.5 times that, and 1%)")
        cmd("reset")  # drops every rule (focus's and the opacity one) and the clipping plane
        cmd("style cartoon")

        refused("opacity 0, protein, surface", "hide")
        refused("opacity 150, protein, surface", "1 to 100")
        refused("opacity half, protein, surface", "")
        refused("opacity 40, protein, ribbon", "is not a part")
        if rules() != 0:
            fail(f"opacity: {rules()} rules left after the refusals")
    print(f"opacity: the surface at 40% shows the ribbon (change {float(np.abs(change).mean()):.1f}, correlation "
          f"{corr:.2f}, outside {outside:.2f}); undo, sessions, 100%; the ribbon at 40% lighter by {lighter:.1f}, the "
          f"sticks by {paler:.1f}; spheres keep {spread:.2f} of their spread, dots {dots:.2%}; refusals")
