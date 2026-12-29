"""The gate `spin [FCHK...]`: which electrons an orbital holds, and of which spin.

On water's orbitals with occupations written here: closed, open with alpha and beta orbitals, half filled ones shared by
both spins, and natural ones, of no whole number of electrons. The Orbital section lists the levels of the menu from the
highest energy down (`levels on`), each with its electrons as arrows, alpha's and beta's in a column each, under the
count of the electrons of each spin; what is no whole number is said as one, without arrows. The level shown is marked,
a click shows another, and all fits in the panel. `levels png` saves the same as an image.

`lobes label on` names the orbital under the molecule with its arrows, on screen and in figures: in its place however the
molecule is turned, inside the picture however near, in light ink over a dark background, and gone with the lobes while
another step of an optimization is shown. Off, the picture is the one it was."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .pieces import Say
from .steps import ENERGIES, SCALES, optimization

WATER = ROOT / "tests" / "data" / "water_631gss_cart.molden"
SHIFT = 0.0625  # Eh: how far above alpha's the beta energies written here are
# name: the occupations of the first orbitals (alpha's, and beta's or None), and the count to be said
MADE = {
    "closed": ([2] * 5, None, "10 electrons: 5 ↑ and 5 ↓"),
    "open": ([1] * 6, [1] * 4, "10 electrons: 6 ↑ and 4 ↓, 2 more ↑"),
    "less": ([1] * 4, [1] * 5, "9 electrons: 4 ↑ and 5 ↓, 1 more ↓"),
    "half": ([2] * 4 + [1, 1], None, "10 electrons: 6 ↑ and 4 ↓, 2 more ↑"),
    "natural": ([2, 2, 2, 1.96, 1.37, 0.63, 0.04], None, "10 electrons"),
}

PAGE = """
const type = (line) => {
  const input = $("console-input");
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
};
const boxOf = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
const state = () => ({ shown: shows("levels-body"), count: $("levels-electrons").textContent, menu: $("orbital").value,
  panel: boxOf($("orbital-panel")), bodies: [boxOf($("levels-body"))],
  columns: [...$("levels-columns").children].map((c) => ({ head: c.querySelector("h3")?.textContent ?? "",
    rows: [...c.querySelectorAll("button")].map((b) => ({ words: [...b.children].map((s) => s.textContent.trim()),
      boxes: [...b.children].map(boxOf), wide: [...b.children].map((s) => s.scrollWidth - s.clientWidth),
      marked: b.classList.contains("is-selected"), title: b.title })) })) });
await until("the orbital", () => /atoms/.test($("status").textContent) && shows("orbital"));
const states = { opened: state() };
$("levels-toggle").click();
await sleep(100);
states.on = state();
const rows = [...$("levels-columns").querySelectorAll("button")];
rows[rows.length - 1].click();
await sleep(400);
states.clicked = state();
$("lobes-label").click();
await sleep(100);
states.ticked = $("lobes-label").checked;
type("lobes label off");
await sleep(100);
states.unticked = $("lobes-label").checked;
$("levels-toggle").click();
await sleep(100);
states.off = state();
seen({ states, lines: [...$("console-log").children].map((c) => c.textContent) });
"""


def molden(alpha, beta) -> str:
    """Water's file with these occupations, and beta orbitals like the alpha ones SHIFT higher."""
    head, body = WATER.read_text().split("[MO]", 1)
    blocks = re.split(r"(?m)^(?= *Sym=)", body)
    start, blocks = blocks[0], blocks[1:]

    def filled(block: str, k: int, given, spin: str) -> str:
        block = re.sub(r"(?m)^( *Occup=).*$", rf"\g<1> {given[k] if k < len(given) else 0:.6f}", block)
        block = re.sub(r"(?m)^( *Spin=).*$", rf"\g<1> {spin}", block)
        return re.sub(r"(?m)^( *Ene=) *(\S+)", lambda m: f"{m[1]} {float(m[2]) + (SHIFT if spin == 'Beta' else 0):.9f}", block)
    text = "".join(filled(b, k, alpha, "Alpha") for k, b in enumerate(blocks))
    if beta is not None:
        text += "".join(filled(b, k, beta, "Beta") for k, b in enumerate(blocks))
    return f"{head}[MO]{start}{text}"


def center() -> list[float]:
    """The middle of the box around water's atoms (Å)."""
    text = WATER.read_text()
    unit = 0.529177210903 if re.search(r"(?mi)^\s*\[Atoms\]\s*(AU|\(AU\))", text) else 1.0
    rows = re.findall(r"(?m)^ *[A-Z][a-z]? +\d+ +\d+ +(\S+) +(\S+) +(\S+) *$", text.split("[GTO]", 1)[0])
    return [(min(c) + max(c)) / 2 * unit for c in zip(*(map(float, r) for r in rows))]


def wanted(alpha, beta) -> list[tuple[str, list[tuple[str, str, str]]]]:
    """The columns to be listed: the head and, from the highest energy, each level's name, electrons and energy."""
    energies = [float(e) for e in re.findall(r"(?m)^ *Ene= *(\S+)", WATER.read_text())]
    out = []
    for head, given, shift, one in ((("alpha ↑" if beta else ""), alpha, 0, "↑"), ("beta ↓", beta, SHIFT, "↓")):
        if given is None:
            continue
        filled = sum(o > .5 for o in given)
        rows = []
        for k in range(max(0, filled - 3), filled + 3):
            o = given[k] if k < len(given) else 0
            name = ("HOMO", k - filled + 1) if k < filled else ("LUMO", k - filled)
            arrows = {0: "", 1: one, 2: "↑↓"}.get(o, f"{o:.2f} e")
            rows.append((name[0] + (f"{name[1]:+d}" if name[1] else ""), arrows, f"{energies[k] + shift:.3f}"))
        out.append((head, rows[::-1]))
    return out


def components(ink, corners: bool = True):
    """The separate pieces of a mask, as (top, left, mask), tall ones first; pixels that touch by a corner alone are of one piece
    with `corners`."""
    import numpy as np
    todo, out = set(map(tuple, np.argwhere(ink).tolist())), []
    beside = [(1, 0), (-1, 0), (0, 1), (0, -1)] + corners * [(1, 1), (-1, -1), (1, -1), (-1, 1)]
    while todo:
        stack, piece = [todo.pop()], []
        while stack:
            y, x = stack.pop()
            piece.append((y, x))
            for q in ((y + dy, x + dx) for dy, dx in beside):
                if q in todo:
                    todo.remove(q)
                    stack.append(q)
        at = np.array(piece)
        low = at.min(0)
        mask = np.zeros(at.max(0) - low + 1, bool)
        mask[tuple((at - low).T)] = True
        out.append((int(low[0]), int(low[1]), mask))
    return sorted(out, key=lambda c: -c[2].shape[0])


def arrow(mask) -> str:
    """↑ or ↓ for a piece shaped so: a shaft with a head at one end, the same on its left and its right; else nothing."""
    import numpy as np
    height, width = mask.shape
    if height < 10 or height < 1.6 * width:
        return ""
    wide = mask.sum(1)
    first, last = mask.argmax(1), width - 1 - mask[:, ::-1].argmax(1)
    if (last - first + 1 != wide).mean() > 0.12 or np.abs(first + last - (width - 1)).max() > 0.2 * width + 1:
        return ""  # but for the barbs of a head and a rough edge, each of its rows is one piece
    if wide.max() < 1.8 * np.median(wide):
        return ""
    at = float(np.mean(np.flatnonzero(wide > 0.8 * wide.max()))) / height
    return "↑" if at < .5 else "↓"


def arrows_in(ink, least: float = 0.8) -> list[tuple[int, int, str]]:
    """The large arrows of a mask, (top, left, which), each row's from the left."""
    found = [(y, x, a, m.shape[0]) for y, x, m in components(ink) if (a := arrow(m))]
    tall = max((h for *_, h in found), default=0)
    return sorted((y, x, a) for y, x, a, h in found if h > least * tall)


def check_page(gates, say: Say, name: str, path: Path, alpha, beta, count: str) -> None:
    with say.serving(path):
        got = drive(gates, say.at, PAGE, seconds=60)
    states, want = got["states"], wanted(alpha, beta) if alpha is not None else None
    if states["opened"]["shown"] or states["off"]["shown"] or not states["on"]["shown"]:
        fail(f"spin: {name}: the Levels button does not show the levels, or hide them; they start hidden")
    if not states["ticked"] or states["unticked"]:
        fail(f"spin: {name}: the box of the name does not follow `lobes label`")
    for line in ("levels on", "levels off", "lobes label on"):
        if not any(line in said for said in got["lines"]):
            fail(f"spin: {name}: the panel sends no `{line}`: {got['lines'][-8:]}")
    for when in ("on", "clicked"):
        s = states[when]
        if s["count"] != count:
            fail(f"spin: {name}: the electrons are said as {s['count']!r}, not {count!r}")
        listed = [(c["head"], [tuple(r["words"]) for r in c["rows"]]) for c in s["columns"]]
        if want is not None and listed != want:
            fail(f"spin: {name}: the levels listed are {json.dumps(listed, ensure_ascii=False)}, not "
                 f"{json.dumps(want, ensure_ascii=False)}")
        marked = [r["title"] for c in s["columns"] for r in c["rows"] if r["marked"]]
        if len(marked) != 1 or f"orbital {int(s['menu']) + 1}" not in marked[0]:
            fail(f"spin: {name}: the levels marked are {marked}, the menu shows the orbital {int(s['menu']) + 1}")
        left, _, right, _ = s["panel"]
        for c in s["columns"]:
            for r in c["rows"]:
                edges = [e for b in r["boxes"] for e in (b[0], b[2])]
                if edges[0] < left - 1 or edges[-1] > right + 1 or max(r["wide"]) > 1 or \
                        any(b < a - 1 for a, b in zip(edges, edges[1:])):
                    fail(f"spin: {name}: the level {r['words']} does not fit in its column: {edges} in {left} to {right}")
        ends = [max(b[2] for r in c["rows"] for b in r["boxes"]) for c in s["columns"]]
        starts = [min(b[0] for r in c["rows"] for b in r["boxes"]) for c in s["columns"]]
        if any(b < a for a, b in zip(ends, starts[1:])):
            fail(f"spin: {name}: a column of levels runs over the next")
    last = [r["marked"] for r in states["clicked"]["columns"][-1]["rows"]]
    if not last[-1] or states["clicked"]["menu"] == states["on"]["menu"]:
        fail(f"spin: {name}: a click on the last level does not show its orbital")


def check_figures(gates, folder: Path, up: threading.Event) -> None:
    import numpy as np
    flags = [w for n in ("closed", "open", "natural") for w in ("--orbital", f"{n}={folder / f'{n}.molden'}")]
    flags += ["--orbital", f"steps={folder / 'steps.fchk'}"]
    with gates.served_view([], tuple(flags)) as (vitrall, until):
        up.set()
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the orbital", lambda: "saved" in run("png first 64 48").stdout, show=lambda: run("lobes").stderr)
        shots = 0

        def picture(options: str = "", line: str = "png"):
            nonlocal shots
            shots += 1
            size = " 800 640" if line == "png" else ""
            return read_png(Path(cmd(f"{line} spin{shots}{size}{options}").split(" · saved ", 1)[1])).astype(int)

        def caption(plain, options: str = "", dark: bool = False):
            """The ink of the name: where the picture with it differs, and is dark (or light); its box."""
            with_ = picture(options)
            gray = with_[..., :3].mean(-1)
            ink = (np.abs(with_ - plain).sum(-1) > 60) & (gray > 170 if dark else gray < 100)
            if ink.sum() < 100:
                fail("spin: `lobes label on` names nothing in the figure")
            y, x = np.nonzero(ink)
            return ink, (int(x.min()), int(y.min()), int(x.max()), int(y.max()))

        def said(ink) -> str:
            return "".join(a for *_, a in sorted(arrows_in(ink), key=lambda a: a[1]))
        if cmd("levels") != "levels off" or "label" in cmd("lobes"):
            fail("spin: the levels and the name do not start off")
        middle = " ".join(f"{x:.3f}" for x in center())  # turned about it, the atoms stay in the middle
        view = middle + " {} 14"
        turns = ("0 0 0 1", "0.5 0.5 0.5 0.5", "0 0.7071068 0 0.7071068")
        for scene, orbital, arrows in (("closed", "homo", "↑↓"), ("closed", "homo-1", "↑↓"), ("closed", "lumo", ""), ("open", "alpha-homo", "↑"),
                                       ("open", "beta-homo-1", "↓"), ("open", "beta-lumo", ""), ("natural", "homo", "")):
            if scene not in cmd("objects"):
                cmd(f"open {scene}")
                until(scene, lambda s=scene: s in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
            cmd(f"orbital {orbital}")
            cmd("view " + view.format(turns[0]))
            plain = picture()
            cmd("lobes label on")
            ink, box = caption(plain)
            if (got := said(ink)) != arrows:
                fail(f"spin: {scene}: under the molecule {orbital} has the arrows {got!r}, not {arrows!r}")
            y, x = np.nonzero(plain[..., :3].min(-1) < 200)
            if box[1] <= y.max() or abs((box[0] + box[2]) / 2 - (x.min() + x.max()) / 2) > 40 or box[3] >= 638:
                fail(f"spin: {scene}: the name of {orbital} is at {box}, not under the molecule, {x.min()} to {x.max()}, "
                     f"down to {y.max()}")
            if not 14 < box[3] - box[1] < 48:
                fail(f"spin: the name is {box[3] - box[1]} pixels high in a figure of 640")
            if (scene, orbital) == ("closed", "homo"):
                for turned in turns[1:]:
                    cmd("lobes label off")
                    cmd("view " + view.format(turned))
                    plain = picture()
                    cmd("lobes label on")
                    now = caption(plain)[1]
                    if max(abs(a - b) for a, b in zip(now, box)) > 3:
                        fail(f"spin: the name moves as the molecule turns about its middle, from {box} to {now}")
                cmd("lobes label off")
                cmd(f"view {middle} 0 0 0 1 4")
                plain = picture()
                cmd("lobes label on")
                ink, near = caption(plain)
                if near[0] < 2 or near[1] < 2 or near[2] > 797 or near[3] > 637 or near[2] - near[0] < box[2] - box[0] - 2:
                    fail(f"spin: from near, the name is cut by the picture's edge: {near}")
                cmd("view " + view.format(turns[0]))
                cmd("background black")
                cmd("lobes label off")
                plain = picture()
                cmd("lobes label on")
                if said(caption(plain, dark=True)[0]) != "↑↓":
                    fail("spin: over a black background the name is not in light ink")
                cmd("background look")
                clear = picture(" transparent")
                x0, y0, x1, y1 = box
                if (clear[y0:y1 + 1, x0:x1 + 1, 3] > 200).sum() < 100 or clear[2, 2, 3] != 0:
                    fail("spin: without the background, the figure has no name")
            cmd("lobes label off")
        if (np.abs(picture() - picture()).max() > 0) or "label" in cmd("lobes"):
            fail("spin: `lobes label off` leaves something")
        for scene, want in (("closed", [["↑", "↓"]] * 3), ("open", [["↑", "↓"]] * 3)):
            cmd(f"open {scene}")
            until(scene, lambda s=scene: s in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
            shot = picture(line="levels png")
            if min(shot.shape[:2]) < 700 or shot[2, 2, :3].min() < 250:
                fail(f"spin: `levels png` saves an image of {shot.shape[1]}×{shot.shape[0]}, its corner {shot[2, 2]}: too "
                     "small for a figure, or not on white")
            found = arrows_in(shot[..., :3].max(-1) < 110)
            lines: list[list[tuple[int, int, str]]] = []
            for one in found:  # from the top; a line's arrows start within a few pixels of one another
                if lines and one[0] - lines[-1][0][0] < 20:
                    lines[-1].append(one)
                else:
                    lines.append([one])
            rows = [[a for _, a in sorted((x, a) for _, x, a in line)] for line in lines]
            apart = [max(x for _, x, _ in line) - min(x for _, x, _ in line) for line in lines] or [0]
            if rows != want or (min(apart) > shot.shape[1] / 4) != (scene == "open"):
                fail(f"spin: {scene}: the image of the levels has the arrows {rows}, not {want}, a column for each spin")
        cmd("open steps")
        until("the steps", lambda: "steps" in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
        cmd("lobes label on")
        cmd("frame 1")
        away = picture()
        cmd("lobes label off")
        if np.abs(away - picture()).max() > 0:
            fail("spin: at a step the orbital is not of, its name is still there")
        for line, *why in (("levels maybe", "on, off or png"), ("levels png", "on, off or png"), ("levels png a/b", "letters"),
                           ("levels on now", "on, off or png"), ("lobes label", "label on"), ("lobes label maybe", "label on")):
            refused(line, *why)
    print("spin: under the molecule the name and the arrows of seven orbitals, in place however it is turned; the levels saved "
          "as an image; none at another step")


def check(gates, *files: Path) -> None:
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-spin-"))
    try:
        for name, (alpha, beta, _) in MADE.items():
            (folder / f"{name}.molden").write_text(molden(alpha, beta))
        (folder / "steps.fchk").write_text(optimization([(ENERGIES, SCALES)]))
        gates.bundle()
        pages = [(name, folder / f"{name}.molden", *made) for name, made in MADE.items()]
        for path in files:
            text = path.read_text("latin-1")
            a, b = (int(re.search(rf"^Number of {s} electrons +I +(\d+)", text, re.MULTILINE)[1]) for s in ("alpha", "beta"))
            more = f", {abs(a - b)} more {'↑' if a > b else '↓'}" if a != b else ""
            pages.append((path.name, path.resolve(), None, None, f"{a + b} electrons: {a} ↑ and {b} ↓{more}"))

        def one(k: int) -> None:
            (own := folder / f"page{k}").mkdir()
            check_page(gates, Say(gates, own), *pages[k])
        with ThreadPoolExecutor(3) as pool:
            up = threading.Event()  # the figures' view builds the page's code again: the pages are opened after that
            figures = pool.submit(check_figures, gates, folder, up)
            while not up.wait(0.1) and not figures.done():
                pass
            list(pool.map(one, range(len(pages))))
            figures.result()
        print(f"spin: the levels of {len(MADE) + len(files)} calculations, their electrons counted by spin")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
