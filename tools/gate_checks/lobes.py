"""The gate `lobes`: an orbital's lobes in the colours chosen, solid or translucent.

On benzene and water, in figures: untouched, the lobes are as they always were, and `lobes color default` with `lobes
opacity 100` gives that very picture back; `lobes color` gives each sign its colour. Translucent (`lobes opacity 65`),
what is behind is seen through them, atoms too, and only the nearest lobe is drawn at each pixel: where the solid
picture has the positive one, the translucent picture has it over what the picture without lobes has there, and never
the other's colour. No speckles: the coverage is that of a smooth sheet. So too without a background.

The look is kept from one orbital and one scene to the next, and the panel's swatches, Translucent and Default
send the command's lines and show what it sets; they fit in the panel."""
from __future__ import annotations

import re
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive

DATA = ROOT / "tests" / "data"
TODAY = ("#e36b4f", "#4f87e3")  # the occupied orbitals', those measured here; the gate `lobe_pairs`, both kinds
EMPTY = ("#e0a030", "#2a9d8f")
CHOSEN = ("#8a5cd6", "#3fa7a0")  # purple, teal
SIZE = "640 480"

PAGE = """
const type = (line) => {
  const input = $("console-input"), log = $("console-log");
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return log.lastElementChild ? log.lastElementChild.textContent : "";
};
const lines = () => [...$("console-log").children].map((c) => c.textContent);
const state = () => ({ plus: $("occupied-positive").value, minus: $("occupied-negative").value,
  glass: $("lobes-translucent").checked, opacity: Number($("lobes-opacity").value), range: shows("lobes-opacity"),
  reset: !$("lobes-default").disabled });
const change = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event("change", { bubbles: true })); };
await until("the orbital", () => /atoms/.test($("status").textContent) && shows("occupied-positive"));
const states = { opened: state() };
change("occupied-positive", "#112233");
states.swatch = [state(), type("lobes")];
$("lobes-translucent").click();
states.translucent = [state(), type("lobes")];
change("lobes-opacity", "40");
states.range = [state(), type("lobes")];
const panel = $("orbital-panel").getBoundingClientRect();
const out = ["occupied-positive", "occupied-negative", "lobes-default", "lobes-translucent", "lobes-opacity"].filter((id) => {
  const box = $(id).getBoundingClientRect();
  return !(box.width > 0 && box.left >= panel.left - 1 && box.right <= panel.right + 1);
});
type("lobes color purple teal");
type("lobes opacity 80");
states.command = [state(), type("lobes")];
$("lobes-default").click();
$("lobes-translucent").click();
states.back = [state(), type("lobes")];
seen({ states, out, lines: lines() });
"""


def said_of(colors) -> str:
    """What `lobes` says of these colours of the occupied orbitals: today's come with the empty ones' own."""
    pair = " ".join(colors)
    return f"lobes · occupied {pair}, empty {' '.join(EMPTY)}" if tuple(colors) == TODAY else f"lobes · {pair}"


def rgb(color: str):
    import numpy as np
    return np.array([int(color[k:k + 2], 16) for k in (1, 3, 5)], dtype=float)


def nearer(image, colors):
    """Of each pixel, which of the two colours its hue is nearer to, and how much of that colour it has."""
    import numpy as np

    def hue(x):
        x = x - x.mean(-1, keepdims=True)
        return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-9), np.linalg.norm(x, axis=-1)
    direction, strength = hue(image)
    scores = np.stack([direction @ hue(rgb(c))[0] for c in colors])
    return scores.argmax(0), scores.max(0), strength


def coverage(shot, bare, solid):
    """How much of the solid picture's colour lies over the bare one, and how far the picture is from such a blend."""
    import numpy as np
    way = solid - bare
    size = (way ** 2).sum(-1) + 1e-9
    a = ((shot - bare) * way).sum(-1) / size
    return a, np.linalg.norm(shot - bare - a[..., None] * way, axis=-1) / np.sqrt(size)


def check_translucent(what: str, solid, bare, glass, colors, opacity: float) -> None:
    """One sheet, the nearest lobe's, over the bare picture; well inside the lobes, away from their outlines."""
    import numpy as np
    sign, likeness, strength = nearer(solid, colors)
    lobe = (np.abs(solid - bare).sum(-1) > 60) & (likeness > 0.95) & (strength > 25)
    inside = lobe.copy()
    for axis in (0, 1):
        for step in (-3, -2, -1, 1, 2, 3):
            inside &= np.roll(lobe, step, axis) & (np.roll(sign, step, axis) == sign)
    empty = inside & (bare.min(-1) > 235)
    atoms = inside & (bare.min(-1) < 200) & (np.ptp(bare, axis=-1) < 25)  # carbons: an oxygen is as red as a lobe
    carbons = what.startswith("benzene")
    if empty.sum() < 400 or (carbons and atoms.sum() < 400):
        fail(f"lobes: {what}: only {empty.sum()} and {atoms.sum()} pixels of lobes over nothing and over atoms")
    seen, _, _ = nearer(glass, colors)
    mixed = float((seen != sign)[empty].mean())
    if mixed > 0.005:
        fail(f"lobes: {what}: {mixed:.1%} of the pixels of a lobe over nothing have the other lobe's colour")
    for place, where, most in (("nothing", empty, 0.2), ("atoms", atoms, 0.4)):  # the solid lobes shade the atoms too
        if place == "atoms" and not carbons:
            continue
        a, off = coverage(glass, bare, solid)
        low, middle, high = np.percentile(a[where], (1, 50, 99))
        if not (opacity - 0.15 < low and opacity - 0.08 < middle < opacity + 0.2 and high < 1.15):
            fail(f"lobes: {what}: at opacity {opacity} the lobes cover {low:.2f}, {middle:.2f}, {high:.2f} (1st, 50th "
                 f"and 99th percentiles) of what is behind, {place}")
        if (far := float(np.percentile(off[where], 95))) > most:
            fail(f"lobes: {what}: over {place} the picture is no blend of the nearest lobe and what is behind it "
                 f"({far:.2f})")
    a, _ = coverage(glass, bare, solid)
    jumps = np.abs(np.diff(a, axis=1))[(empty[:, 1:] & empty[:, :-1])]
    if (spots := float((jumps > 0.15).mean())) > 0.003:
        fail(f"lobes: {what}: speckles: the coverage jumps between {spots:.1%} of the pixels side by side")


def check(gates) -> None:
    import numpy as np

    scenes = (("benzene", DATA / "benzene_def2svp.molden"), ("water", DATA / "water_ccpvtz.molden"))
    flags = [word for name, path in scenes for word in ("--orbital", f"{name}={path}")]
    with gates.served_view([], tuple(flags)) as (vitrall, until):
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the orbital", lambda: "saved" in run(f"png first {SIZE}").stdout, show=lambda: run("lobes").stderr)
        count = 0

        def picture(options: str = ""):
            nonlocal count
            count += 1
            said = cmd(f"png shot{count} {SIZE}{options}")
            return read_png(Path(said.split(" · saved ", 1)[1])).astype(float)

        if (said := cmd("lobes")) != f"{said_of(TODAY)} · solid":
            fail(f"lobes: untouched, `lobes` says {said!r}")
        for name, orbital in (("benzene", "homo-2"), ("water", "homo")):
            if name == "water":
                cmd("lobes opacity 100")
                cmd("open water")
                until("water", lambda: "water" in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
                kept = cmd("lobes")
                if kept != f"{said_of(CHOSEN)} · solid":
                    fail(f"lobes: in the scene opened next, `lobes` says {kept!r}")
                cmd("lobes color default")
            cmd(f"orbital {orbital}")
            today = picture()[..., :3]
            cmd("iso 1")
            bare = picture()[..., :3]
            cmd("iso 0.03")
            for colors, line in ((TODAY, None), (CHOSEN, "lobes color purple TEAL")):
                if line and cmd(line) != f"{said_of(colors)} · solid":
                    fail(f"lobes: `{line}` says {cmd('lobes')!r}")
                solid = picture()[..., :3]
                if line is None and np.abs(solid - today).max() > 0:
                    fail(f"lobes: {name}: the same orbital gives another picture")
                sign, likeness, strength = nearer(solid, colors)
                drawn = np.abs(solid - bare).sum(-1) > 60
                shares = [float((drawn & (sign == k) & (likeness > 0.95) & (strength > 25)).mean()) for k in (0, 1)]
                if min(shares) < 0.004:
                    fail(f"lobes: {name}: in {colors} the lobes cover {shares} of the figure: one is not in its colour")
                for percent in (65, 30):
                    if cmd(f"lobes opacity {percent}") != f"{said_of(colors)} · opacity {percent}%":
                        fail(f"lobes: `lobes opacity {percent}` says {cmd('lobes')!r}")
                    glass = picture()[..., :3]
                    check_translucent(f"{name}, {colors}", solid, bare, glass, colors, percent / 100)
                    if percent == 65:
                        clear = picture(" transparent")
                        over = clear[..., :3] * clear[..., 3:] / 255 + 255 - clear[..., 3:]
                        alone = np.median(clear[..., 3][drawn & (bare.min(-1) > 235)]) / 255
                        if clear.shape[-1] != 4 or not 0.5 < alone < 0.95:
                            fail(f"lobes: {name}: without a background the lobes are not as translucent")
                        check_translucent(f"{name}, {colors}, without a background", solid, bare, over, colors, 0.65)
                cmd("lobes opacity 100")
            cmd("lobes color default")
            if np.abs(picture()[..., :3] - today).max() > 0:
                fail(f"lobes: {name}: back to the default colours, solid, the picture is not the one it was")
            cmd("lobes color #8a5cd6 #3FA7A0")
        for line, *why in (("lobes color red", "POSITIVE NEGATIVE"), ("lobes color red nocolour", "nocolour"),
                           ("lobes opacity 5", "10 to 100"), ("lobes opacity 101", "10 to 100"),
                           ("lobes shine", "color")):
            refused(line, *why)
        if "#8a5cd6 #3fa7a0 · solid" not in cmd("lobes"):
            fail(f"lobes: a line refused changed them: {cmd('lobes')!r}")
        print("lobes: benzene and water in two pairs of colours, solid and at 65 and 30 %: the nearest lobe alone, the "
              "atoms behind it seen, and back to the picture they had")

    from tempfile import TemporaryDirectory

    from .pieces import Say
    with TemporaryDirectory(prefix="vitrall-lobes-") as folder:
        say = Say(gates, Path(folder))
        with say.serving(DATA / "water_ccpvtz.molden"):
            got = drive(gates, say.at, PAGE)
    said = {name: (value if isinstance(value, dict) else value[0]) for name, value in got["states"].items()}
    want = {"opened": (*TODAY, False), "swatch": ("#112233", TODAY[1], False),
            "translucent": ("#112233", TODAY[1], True), "range": ("#112233", TODAY[1], True),
            "command": (*CHOSEN, True), "back": (*TODAY, False)}
    for name, (plus, minus, glass) in want.items():
        s = said[name]
        if (s["plus"], s["minus"], s["glass"], s["range"]) != (plus, minus, glass, glass) or \
                s["reset"] != ((plus, minus) != TODAY):
            fail(f"lobes: the panel shows {s} at {name!r}, not {plus}, {minus}, translucent {glass}")
        if name != "opened" and f"{plus} {minus}" not in got["states"][name][1]:
            fail(f"lobes: at {name!r} `lobes` says {got['states'][name][1]!r}")
    if [said[k]["opacity"] for k in ("translucent", "range", "command")] != [65, 40, 80]:
        fail(f"lobes: the opacity shown is not 65, 40 and 80: {said}")
    if got["out"]:
        fail(f"lobes: these controls do not fit in the panel: {got['out']}")
    if not any(re.search(r"lobes color occupied #112233 #4f87e3", line) for line in got["lines"]):
        fail(f"lobes: the swatch sends no `lobes color` line: {got['lines'][-20:]}")
    print("lobes: the panel sends the command's lines and shows what it sets")
