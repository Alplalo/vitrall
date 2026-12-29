"""The gate `lobe_pairs`: the lobes of an orbital with electrons in one pair of colours, those of an empty one in another.

In figures of benzene, and of water with occupations written here (alpha and beta orbitals; natural ones, of 0.6 and 0.4
electrons): an orbital has the pair of its kind, occupied over half an electron, as the names HOMO and LUMO part them.
`lobes color occupied` and `lobes color empty` change that pair alone: the picture of an orbital of the other kind stays
as it is, pixel for pixel, and one drawn next has the pair held. `lobes color POSITIVE NEGATIVE` gives both the same.
In the panel each kind has its two swatches, which send its line and show what is held, and all of them fit."""
from __future__ import annotations

import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .lobes import EMPTY, TODAY, nearer
from .pieces import Say
from .spin import molden

BENZENE = ROOT / "tests" / "data" / "benzene_def2svp.molden"
RED_BLUE, PURPLE_TEAL, PINK_GREEN = ("#e0473c", "#3366ff"), ("#8a5cd6", "#3fa7a0"), ("#d4409f", "#4caf50")
SIZE = "480 360"
SEEN = 0.001  # the least share of the figure of a lobe seen: one of water's shows only through the holes of the other

PAGE = """
const type = (line) => {
  const input = $("console-input");
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return $("console-log").lastElementChild.textContent;
};
const IDS = ["occupied-positive", "occupied-negative", "empty-positive", "empty-negative"];
const state = () => [...IDS.map((id) => $(id).value), $("lobes-default").disabled];
const change = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event("change", { bubbles: true })); };
await until("the orbital", () => /atoms/.test($("status").textContent) && shows(IDS[0]));
const states = [[state(), type("lobes")]];
const step = (act) => { act(); states.push([state(), type("lobes")]); };
step(() => change("empty-positive", "#112233"));
step(() => change("occupied-negative", "#445566"));
step(() => type("lobes color empty purple teal"));
step(() => type("lobes color red blue"));
step(() => $("lobes-default").click());
const panel = $("orbital-panel").getBoundingClientRect();
const out = [...IDS, "lobes-default"].filter((id) => {
  const box = $(id).getBoundingClientRect();
  return !(box.width > 0 && box.left >= panel.left - 1 && box.right <= panel.right + 1);
});
const over = $("orbital-controls").scrollWidth - $("orbital-controls").clientWidth;
seen({ states, out, over, lines: [...$("console-log").children].map((c) => c.textContent) });
"""


def text(occupied, empty, rest: str = "solid") -> str:
    """What `lobes` says of two pairs."""
    pairs = " ".join(empty) if occupied == empty else f"occupied {' '.join(occupied)}, empty {' '.join(empty)}"
    return f"lobes · {pairs} · {rest}"


def check_figures(gates, scenes: dict[str, tuple[Path, str, str]], up: threading.Event) -> None:
    """On the first scene all of it; on the others, an occupied orbital and an empty one in the colours kept."""
    import numpy as np
    flags = [word for name, (path, *_) in scenes.items() for word in ("--orbital", f"{name}={path}")]
    with gates.served_view([], tuple(flags)) as (vitrall, until):
        up.set()
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the orbital", lambda: "saved" in run(f"png first {SIZE}").stdout, show=lambda: run("lobes").stderr)
        count = 0

        def picture():
            nonlocal count
            count += 1
            said = cmd(f"png shot{count} {SIZE}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[..., :3].astype(float)

        def expect(line: str, said: str) -> None:
            if (got := cmd(line)) != said:
                fail(f"lobe_pairs: `{line}` says {got!r}, not {said!r}")

        def drawn(orbital: str, colors, when: str):
            """The orbital's picture, once both its lobes are found in these colours, and in no other."""
            cmd(f"orbital {orbital}")
            shot = picture()
            sign, likeness, strength = nearer(shot, colors)
            lobe = (np.abs(shot - bare).sum(-1) > 90) & (strength > 25)
            shares = [float((lobe & (sign == k) & (likeness > 0.95)).mean()) for k in (0, 1)]
            right = float((likeness > 0.95)[lobe].mean()) if lobe.any() else 0.0
            if min(shares) < SEEN or right < 0.8:
                fail(f"lobe_pairs: {name}: {when}, {orbital} is not in {colors}: {shares[0]:.2%} and {shares[1]:.2%} of "
                     f"the figure, {right:.0%} of its lobes")
            return shot

        def at_once(line: str, said: str, orbital: str, colors) -> None:
            """The line changes the picture of the orbital drawn there and then: drawn again, it is the same."""
            expect(line, said)
            shot = picture()
            if np.abs(drawn(orbital, colors, f"after `{line}`") - shot).max() > 0:
                fail(f"lobe_pairs: {name}: `{line}` is not drawn at once on {orbital}: only once it is drawn again")

        for name, (_, occupied, empty) in scenes.items():
            if name != next(iter(scenes)):
                cmd(f"open {name}")
                until(name, lambda: name in cmd("objects"), show=lambda: cmd("objects"))
                picture()  # taken once the scene is whole: an isovalue asked for before is not its
            cmd("iso 1")
            bare = picture()  # no lobes: an orbital is nowhere as dense
            cmd("iso 0.03")
            if name != next(iter(scenes)):
                drawn(occupied, RED_BLUE, "kept from the scene before")
                drawn(empty, PURPLE_TEAL, "kept from the scene before")
                continue
            expect("lobes", text(TODAY, EMPTY))
            drawn(occupied, TODAY, "untouched")
            before = drawn(empty, EMPTY, "untouched")
            at_once(f"lobes color {' '.join(PINK_GREEN)}", text(PINK_GREEN, PINK_GREEN), empty, PINK_GREEN)
            drawn(occupied, PINK_GREEN, "after `lobes color` of all")
            expect("lobes color default", text(TODAY, EMPTY))
            if np.abs(drawn(empty, EMPTY, "back to the default") - before).max() > 0:
                fail(f"lobe_pairs: {name}: back to the default, the picture of {empty} is not the one it was")
            expect("lobes color occupied red blue", text(RED_BLUE, EMPTY))
            if np.abs(picture() - before).max() > 0:
                fail(f"lobe_pairs: {name}: a pair for the occupied orbitals changes the picture of {empty}")
            at_once("lobes color EMPTY purple teal", text(RED_BLUE, PURPLE_TEAL), empty, PURPLE_TEAL)
            drawn(occupied, RED_BLUE, "after `lobes color occupied red blue`")
            at_once(f"lobes color occupied {' '.join(PINK_GREEN)}", text(PINK_GREEN, PURPLE_TEAL), occupied, PINK_GREEN)
            before = picture()
            expect("lobes color empty red blue", text(PINK_GREEN, RED_BLUE))
            if np.abs(picture() - before).max() > 0:
                fail(f"lobe_pairs: {name}: a pair for the empty orbitals changes the picture of {occupied}")
            expect("lobes color occupied red blue", text(RED_BLUE, RED_BLUE))
            expect("lobes color empty purple teal", text(RED_BLUE, PURPLE_TEAL))
            for line, *why in (("lobes color empty", "[occupied | empty] POSITIVE NEGATIVE"),
                               ("lobes color occupied red", "POSITIVE NEGATIVE"),
                               ("lobes color empty red blue teal", "POSITIVE NEGATIVE"), ("lobes color full red blue", "full")):
                refused(line, *why)
            expect("lobes opacity 90", text(RED_BLUE, PURPLE_TEAL, "opacity 90%"))
            expect("lobes opacity 100", text(RED_BLUE, PURPLE_TEAL))
        print(f"lobe_pairs: {', '.join(scenes)}: an occupied and an empty orbital each in the pair of its kind")


def check_page(gates, say: Say) -> None:
    with say.serving(BENZENE):
        got = drive(gates, say.at, PAGE)
    want = ((TODAY, EMPTY), (TODAY, ("#112233", EMPTY[1])), ((TODAY[0], "#445566"), ("#112233", EMPTY[1])),
            ((TODAY[0], "#445566"), PURPLE_TEAL), (RED_BLUE, RED_BLUE), (TODAY, EMPTY))
    for k, ((shown, said), pairs) in enumerate(zip(got["states"], want, strict=True)):
        if shown != [*pairs[0], *pairs[1], pairs == want[0]] or said != text(*pairs):
            fail(f"lobe_pairs: in the page, after step {k}, the panel shows {shown} and `lobes` says {said!r}, not {pairs}")
    for line in (f"lobes color empty #112233 {EMPTY[1]}", f"lobes color occupied {TODAY[0]} #445566"):
        if not any(line in said for said in got["lines"]):
            fail(f"lobe_pairs: a swatch does not send `{line}`: {got['lines'][-20:]}")
    if got["out"] or got["over"] > 4:  # the pencil of a button at the edge goes 2 px out
        fail(f"lobe_pairs: these do not fit in the panel: {got['out']}, {got['over']} px over")
    print("lobe_pairs: the panel's swatches send the line of their kind, show what is held, and fit")


def check(gates) -> None:
    with tempfile.TemporaryDirectory(prefix="vitrall-pairs-") as name:
        folder = Path(name)
        (folder / "open.molden").write_text(molden([1] * 6, [1] * 4))
        (folder / "natural.molden").write_text(molden([2, 2, 2, 2, 0.6, 0.4], None))
        scenes = {"benzene": (BENZENE, "homo", "lumo"), "open": (folder / "open.molden", "alpha-homo-1", "beta-lumo"),
                  "natural": (folder / "natural.molden", "homo", "lumo")}
        with ThreadPoolExecutor(1) as pool:
            up = threading.Event()  # the figures' view builds the page's code: the page is opened after that
            figures = pool.submit(check_figures, gates, scenes, up)
            while not up.wait(0.1) and not figures.done():
                pass
            check_page(gates, Say(gates, folder))
            figures.result()
