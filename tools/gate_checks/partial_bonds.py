"""The gate `partial_bonds [FILE...]`: a calculation's bonds half made or half broken, and those the person changes.

Two non-metals too far for a bond by distance (1.15 times the sum of their covalent radii) but within the sum plus
0.4 Å are a partial bond: a stick as thick as the others, in dashes, each in the colour and the opacity of its half's
atom and closed at its ends, at least two seen between the two balls. `bond S1, S2` draws a whole one between any two
atoms, `bond partial S1, S2` a dashed one, `unbond S1, S2` none, and `bonds reset` gives all back to the rule, the very
picture of before; the Orbital section has the same for the two atoms selected. `bonds` and its caption count them.
A pair of metals longer than 4 Å is drawn when asked for, too.

On molecules made here and on the files given, whose pairs are worked out here too."""
from __future__ import annotations

import json
import math
import shutil
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .pieces import Say
from .qm_bonds import CORDERO, NOT_METALS, SYMBOLS, molden

FOV = 30.0  # degrees, up and down: core/camera.ts
# Atoms (Å). transit: a hydrogen between a nitrogen and a carbon, and a whole bond in line with them.
MADE = {
    "transit": [("N", -1.22, 0, 0), ("H", 0, 0, 0), ("C", 1.36, 0, 0), ("C", 2.88, 0, 0), ("H", -1.22, 1.02, 0),
                ("H", 1.36, 1.09, 0)],
    "edge": [("C", 0, 0, 0), ("H", 1.22, 0, 0), ("C", 0, 9, 0), ("H", 1.24, 9, 0), ("C", 0, 18, 0), ("H", 1.46, 18, 0),
             ("C", 0, 27, 0), ("H", 1.48, 27, 0), ("Fe", 0, 36, 0), ("C", 2.43, 36, 0), ("O", 0, 45, 0),
             ("O", 1.6, 45, 0)],
    "apart": [("C", -2.5, 0, 0), ("O", 2.5, 0, 0)],
    "caesium": [("Cs", -2.325, 0, 0), ("Cs", 2.325, 0, 0)],
}

PANEL = """
const type = (line) => {
  const input = $("console-input"), log = $("console-log"), had = log.children.length;
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return [...log.children].slice(had).map((c) => c.textContent);
};
const out = {}, bonds = () => type("bonds").at(-1);
await until("the orbital", () => shows("orbital") && bonds().startsWith("bonds"));
out.none = shows("bond-pair");
type("select index 1 or index 4 or index 5");
out.three = shows("bond-pair");
type("select index 1 or index 2");
out.two = [shows("bond-pair"), $("bond-pair").textContent.trim().replace(/\\s+/g, " ")];
const panel = $("orbital-panel").getBoundingClientRect();
out.fits = ["bond-whole", "bond-partial", "bond-none"].every((id) => {
  const box = $(id).getBoundingClientRect();
  return box.left >= panel.left - 1 && box.right <= panel.right + 1;
});
for (const id of ["bond-whole", "bond-partial", "bond-none"]) {
  const had = $("console-log").children.length;
  $(id).click();
  out[id] = [$("console-log").children[had]?.textContent, bonds()];
}
type("bonds reset");
out.reset = bonds();
seen(out);
"""


def pairs_of(numbers, positions) -> set:
    """The partial bonds of these atoms (positions in Å), worked out here."""
    import numpy as np
    radii = np.array([0, *map(float, CORDERO.split())])[numbers]
    light = [SYMBOLS[z] in NOT_METALS for z in numbers]
    out = set()
    for i in range(len(numbers)):
        d, total = np.linalg.norm(positions[i + 1:] - positions[i], axis=1), radii[i] + radii[i + 1:]
        out |= {(i, int(j) + i + 1) for j in np.flatnonzero((d >= 1.15 * total) & (d < total + 0.4))
                if light[i] and light[j + i + 1]}
    return out


def check_served(get, name: str) -> int:
    import numpy as np
    atoms = json.loads(get(f"/api/scene/{name}")[1])["atoms"]
    want = pairs_of(atoms["elements"], np.array(atoms["positions"]).reshape(-1, 3))
    got = {tuple(p) for p in np.array(atoms.get("partial", []), int).reshape(-1, 2).tolist()}
    if got != want or ("partial" in atoms) != bool(want):
        fail(f"partial_bonds: {name}: the partial bonds are {sorted(got)[:8]}, not {sorted(want)[:8]}")
    return len(want)


def pieces(mask) -> list:
    """The connected pieces of a mask (4 neighbours), each as its rows and columns."""
    import numpy as np
    left, out = mask.copy(), []
    while left.any():
        stack, own = [tuple(np.argwhere(left)[0])], []
        left[stack[0]] = False
        while stack:
            r, c = stack.pop()
            own.append((r, c))
            for q in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                if 0 <= q[0] < left.shape[0] and 0 <= q[1] < left.shape[1] and left[q]:
                    left[q] = False
                    stack.append(q)
        out.append(np.array(own))
    return out


def fullness(piece) -> float:
    """How much of its convex hull a piece fills: a solid without a hole or an open end, all of it."""
    points = sorted({(float(r) + a, float(c) + b) for r, c in piece for a in (0, 1) for b in (0, 1)})

    def chain(points):
        out = []
        for p in points:
            while len(out) > 1 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) <= \
                    (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]):
                out.pop()
            out.append(p)
        return out[:-1]
    hull = chain(points) + chain(points[::-1])
    area = sum(a[0] * b[1] - a[1] * b[0] for a, b in zip(hull, hull[1:] + hull[:1])) / 2
    return len(piece) / abs(area)


def check_transit(shot, at: tuple[float, ...], row: int, style: str) -> None:
    """The row through the four atoms in line, at those columns: dashes on both sides of the hydrogen, none in the
    whole bond beside them, all as thick as it is and in the colours of their atoms."""
    import numpy as np
    solid = shot[..., 3] > 127
    n, h, c, c2 = (int(round(x)) for x in at)

    def runs(a: int, b: int) -> list[tuple[int, int]]:
        line, out = solid[row, a:b], []
        for k, on in enumerate(line):
            if on and (k == 0 or not line[k - 1]):
                out.append([a + k, a + k])
            if on:
                out[-1][1] = a + k
        return [tuple(x) for x in out]

    if len(runs(c, c2)) != 1:
        fail(f"partial_bonds: {style}: the whole bond has gaps: {runs(c, c2)}")
    middle = (c + c2) // 2
    whole = solid[row - 60:row + 60, middle].sum()
    for a, b, what in ((n, h, "N-H"), (h, c, "H-C")):
        # The balls' own runs are the first and the last; a dash that touches one belongs to it.
        between = runs(a, b)
        if not 3 <= len(between) <= 6:
            fail(f"partial_bonds: {style}: along {what} there are {len(between)} pieces, not some dashes: {between}")
        for left, right in between[1:-1]:
            thick = solid[row - 60:row + 60, (left + right) // 2].sum()
            if abs(int(thick) - int(whole)) > 3:
                fail(f"partial_bonds: {style}: a dash of {what} is {thick} pixels thick, the whole bond {whole}")
            if right - left < 4:
                fail(f"partial_bonds: {style}: a dash of {what} is a crumb: {left} to {right}")
    red, _, blue = (shot[row, :, k].astype(int) for k in range(3))
    mid = (n + h) / 2
    for left, right in runs(n, h):
        at = (left + right) // 2
        is_blue = blue[at] - red[at] > 60
        if abs(at - mid) > 3 and is_blue != (at < mid):
            fail(f"partial_bonds: {style}: the dash at {at} of N-H (its middle, {mid:.0f}) has the other atom's colour")


def check_view(gates, folder: Path) -> None:
    import numpy as np
    flags = [w for n in ("transit", "apart", "caesium") for w in ("--orbital", f"{n}={folder / n}.molden")]
    protein = ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb"
    with gates.served_view([("protein", protein)], tuple(flags)) as (vitrall, until):
        run, cmd, refused, _ = gates.view_driver(vitrall)

        def opened(name: str) -> None:
            until(name, lambda: run(f"open {name}").returncode == 0 and name in cmd("objects")
                  and run("png wait 64 48").returncode == 0, show=lambda: run("objects").stderr)

        def picture(name: str, transparent: bool = True):
            said = cmd(f"png {name} 1200 900" + (" transparent" if transparent else ""))
            return read_png(Path(said.split(" · saved ", 1)[1]))

        opened("transit")
        cmd("iso 0.9")  # no lobes
        first = cmd("bonds")
        if first != "bonds · 3 drawn, 2 partial":
            fail(f"partial_bonds: `bonds` says {first!r}, not 'bonds · 3 drawn, 2 partial'")
        far = float(cmd("view").split()[-1])
        pixels = 450 / math.tan(math.radians(FOV) / 2) / far  # an Å, at the target's distance
        shots = {}
        for style in ("ballstick", "licorice"):
            cmd(f"style {style}")
            cmd(f"view 0.8 0.3 0 0 0 0 1 {far}")
            shot = shots[style] = picture(style)
            check_transit(shot, tuple(600 + pixels * (x - 0.8) for x in (-1.22, 0, 1.36, 2.88)),
                          int(round(450 + pixels * 0.3)), style)
        cmd("opacity 40, elem N, atoms")
        faint = picture("faint")
        cmd("opacity 100, elem N, atoms")
        alpha = faint[..., 3].astype(int)
        lost = np.argwhere((shots["licorice"][..., 3] > 250) & (alpha < 200))
        if not len(lost) or not 600 - pixels * 1.8 < lost[:, 1].max() < 600 - pixels * 1.35:
            fail("partial_bonds: with the nitrogen translucent, the dashes of its half and no other are not")

        # By hand, and back.
        whole = picture("before")
        steps = (("unbond index 2, index 3", "unbond · C3-C4 1.52 Å", "bonds · 2 drawn, 2 partial · 1 changed by hand"),
                 ("bond index 0, index 1", "bond · N1-H2 1.22 Å", "bonds · 3 drawn, 1 partial · 2 changed by hand"),
                 ("bond partial index 0, index 3", "bond · N1-C4 4.10 Å · partial",
                  "bonds · 3 drawn, 2 partial · 3 changed by hand"),
                 ("bond index 3, index 2", "bond · C4-C3 1.52 Å", "bonds · 4 drawn, 2 partial · 2 changed by hand"))
        seen = [whole]
        for line, answer, then in steps:
            said, counted = cmd(line), cmd("bonds")
            if (said, counted) != (answer, then):
                fail(f"partial_bonds: `{line}` answers {said!r}, then `bonds` {counted!r}; not {answer!r} and {then!r}")
            seen.append(picture("hand"))
            changed = (np.abs(seen[-1].astype(int) - seen[-2]).max(-1) > 0).mean()
            if changed < 0.0005 and "index 0, index 3" not in line:  # that one lies inside the others
                fail(f"partial_bonds: `{line}` leaves the picture as it was")
        if "2 pairs are changed by hand" not in cmd("bonds caption"):
            fail(f"partial_bonds: `bonds caption` says nothing of the pairs changed by hand: {cmd('bonds caption')!r}")
        if cmd("bonds reset") != first or np.abs(picture("after").astype(int) - whole).max() > 0:
            fail(f"partial_bonds: after `bonds reset`, {cmd('bonds')!r}, or the picture is not the one of before")
        caption = cmd("bonds caption")
        if any(w not in caption for w in ("dashed", "0.4 Å", "1.15")) or "hand" in caption or not caption.endswith("."):
            fail(f"partial_bonds: `bonds caption` says {caption!r}")
        for line, why in (("bond", "two atoms"), ("bond elem H, elem N", "selects 3 atoms, not 1"),
                          ("bond elem H", "selects 3 atoms, not 2"), ("unbond index 0, index 0", "itself"),
                          ("bond index 0, index 1, index 2", "two atoms"), ("bonds reset now", "reset")):
            refused(line, why)
        if cmd("bonds") != first:
            fail(f"partial_bonds: a line refused changes the bonds: {cmd('bonds')!r}")

        opened("apart")
        cmd("style ballstick")  # thinner sticks: seen aslant, a dash does not lie over the next
        cmd("iso 0.9")
        if cmd("bonds") != "bonds · 0 drawn" or "dashed" in cmd("bonds caption"):
            fail(f"partial_bonds: two atoms 5 Å apart: {cmd('bonds')!r}, {cmd('bonds caption')!r}")
        cmd("bond partial index 0, index 1")
        far = float(cmd("view").split()[-1])
        for turned in (0, 10):
            half = math.radians(turned) / 2
            cmd(f"view 0 0 0 0 {math.sin(half):.6f} 0 {math.cos(half):.6f} {far}")
            solid = picture("tilted")[..., 3] > 127
            found = sorted(pieces(solid), key=lambda p: p[:, 1].min())
            if not 10 <= len(found) <= 18:
                fail(f"partial_bonds: 5 Å apart and turned {turned}°, a partial bond has {len(found) - 2} dashes")
            if (worst := min(fullness(p) for p in found[1:-1] if len(p) > 60)) < 0.93:
                fail(f"partial_bonds: turned {turned}°, a dash fills {worst:.0%} of its outline: its end is open")

        opened("caesium")
        cmd("style licorice")
        cmd("iso 0.9")
        cmd("bonds metal-metal off")
        # Apart, each is a ball; joined, a stick: what tells is what lies between them, in the middle of the picture.
        between = lambda name: (picture(name)[400:500, 590:610, 3] > 60).sum(axis=0).min()
        if between("two"):
            fail("partial_bonds: something is drawn between two caesiums 4.65 Å apart with `bonds metal-metal off`")
        cmd("bonds metal-metal on")
        if between("joined") < 4:
            fail("partial_bonds: two caesiums 4.65 Å apart are not joined by `bonds metal-metal on`")
        opened("protein")
        refused("bond index 0, index 1", "no orbital is shown")
    print("partial_bonds: dashes as thick as the bonds, closed, in their atoms' colours; bonds by hand, and back")


def check(gates, *files: Path) -> None:
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-partial-"))
    try:
        for name, atoms in MADE.items():
            (folder / f"{name}.molden").write_text(molden(atoms))
        gates.bundle()
        say = Say(gates, folder)
        with say.serving(*(f"{n}.molden" for n in MADE), *map(str, files)) as (get, _):
            counts = {n: check_served(get, n) for n in (*MADE, *(f.stem for f in files))}
        if [counts[n] for n in MADE] != [2, 3, 0, 0]:
            fail(f"partial_bonds: this gate's own rule finds {counts}")
        print("partial_bonds: " + ", ".join(f"{n} {k}" for n, k in counts.items()))
        with say.serving("transit.molden"):
            got = drive(gates, say.at, PANEL)
        want = {"none": False, "three": False, "fits": True,
                "bond-whole": ["> bond selected", "bonds · 4 drawn, 1 partial · 1 changed by hand"],
                "bond-partial": ["> bond partial selected", "bonds · 3 drawn, 2 partial"],
                "bond-none": ["> unbond selected", "bonds · 3 drawn, 1 partial · 1 changed by hand"],
                "reset": "bonds · 3 drawn, 2 partial"}
        if wrong := {k: got.get(k) for k in want if got.get(k) != want[k]}:
            fail(f"partial_bonds: the panel's row of the two atoms selected gives {wrong}, not "
                 f"{ {k: want[k] for k in wrong} }")
        if got["two"][0] is not True or not got["two"][1].startswith("H2-C3"):
            fail(f"partial_bonds: with two atoms selected the panel shows {got['two']}")
        check_view(gates, folder)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
