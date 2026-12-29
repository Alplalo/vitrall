"""The gate `polished`: the page's small things as a person sees them, read from its picture.

The stroke under a heading is as long as its words and under them. Of poses whose titles begin alike each row shows what tells it from the
others, and Vina's nine rows are whole. The strip's name is not cut by the count of a large system, said in thousands, every figure in its
tooltip. Under the view, the status is read or is not there, no rule left alone. A key is written as the computer writes it: ⌘K on a Mac,
Ctrl+K elsewhere. Play and the steps are buttons as the others, and a colour of one's own a square field as the others. With nothing open
every control is off alike."""
from __future__ import annotations

import re
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from .common import AMBER, POSE_FIXTURES, RESTART, ROOT, TOPOLOGY, fail
from .page_pixels import SCALE, opened

DATA = ROOT / "tests" / "data"
TRYPSIN = ("--structure", f"trypsin={DATA / 'pdb' / '3PTB.pdb'}")
RECEPTOR, VINA, SDF = (ROOT / POSE_FIXTURES / name for name in ("3PTB_receptor.pdbqt", "benzamidine_vina_out.pdbqt", "benzamidine_poses_v2000.sdf"))

HEADINGS = r"""
return [...document.querySelectorAll("h2")].filter(shown).map((h) => {
  const range = document.createRange(), walk = document.createTreeWalker(h, NodeFilter.SHOW_TEXT), at = [Infinity, Infinity, -Infinity, -Infinity];
  let words = "";
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!node.data.trim() || node.parentElement.closest("button, select, .fold-count")) continue;
    range.selectNodeContents(node); const b = box(range); words += node.data.trim();
    [0, 1].forEach((k) => { at[k] = Math.min(at[k], b[k]); at[k + 2] = Math.max(at[k + 2], b[k + 2]); });
  }
  return [words, at, parseFloat(getComputedStyle(h).lineHeight)];
});"""
TOKENS = r"""
const probe = document.body.appendChild(document.createElement("i"));
const colour = (name) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number); };
const got = Object.fromEntries(["--line", "--raised", "--pane", "--text-off"].map((name) => [name, colour(name)])); probe.remove(); return got;"""
ROWS = r"""
await until("the poses", () => document.querySelector("#pose-list button")); const list = $("pose-list");
return { rows: [...list.children].map((row) => { const title = row.querySelector(".pose-title"); return [title.textContent, seenText(title), box(row)]; }), list: box(list), scrolls: list.scrollHeight > list.clientHeight + 1 };"""
KEYS = r"""
await enter("style licorice"); await enter("style spacefill"); await enter("undo");
const said = [], look = (where) => { said.push([where, document.body.innerText]); for (const el of document.querySelectorAll("[title]")) if (shown(el)) said.push([`${where}, a tooltip`, el.title]); };
look("the page");
for (const name of ["File", "Edit", "Help"]) {
  const button = [...document.querySelectorAll("#menubar button")].find((b) => b.textContent.trim() === name);
  button.click(); await sleep(80); look(`the menu ${name}`); button.click(); await sleep(80);
}
$("add-object").click(); await sleep(80); look("+ Add"); $("add-object").click(); await sleep(80);
$("open-palette").click(); await sleep(80);
for (const words of ["undo", "redo", "open files", "find a command"]) { $("palette-input").value = words; $("palette-input").dispatchEvent(new Event("input", { bubbles: true })); await sleep(60); look(`the palette, ${words}`); }
$("palette-input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
return said;"""
STATUS = r"""
await sleep(250); const el = $("status"), b = box(el), strip = box($("console-strip"));
return { there: shown(el) && b[2] - b[0] > .5 && b[1] < strip[3] - 4 && b[3] > strip[1] + 4 && getComputedStyle(el).opacity !== "0", text: seenText(el), whole: el.textContent, wide: innerWidth };"""
OFF = r"""
const of = (el, pseudo) => { const s = getComputedStyle(el, pseudo); return { color: s.color, edge: s.borderTopColor, fill: s.backgroundColor, opacity: s.opacity, content: s.content }; };
const word = [...document.querySelectorAll("label.range")].find((l) => l.contains($("opacity")));
return { disabled: $("color").disabled && $("opacity").disabled && $("color-default").disabled, menu: of($("color")), field: of($("select-input")), button: of($("color-default")), word: of(word), percent: of($("opacity-value")), on: of($("part-all"), "::after") };"""


def rgb(css: str) -> list[float]:
    return [float(v) for v in re.findall(r"[\d.]+", css)[:3]]


def strokes(page, where: str, wanted: tuple[str, ...]) -> list[str]:
    """What is wrong with the strokes under the headings seen, which are at least those wanted."""
    found, picture, wrong = page.run(HEADINGS), page.picture(), []
    if missing := set(wanted) - {words for words, *_ in found}:
        return [f"{where}: no heading {sorted(missing)}"]
    for words, (left, top, right, bottom), line in found:
        under = (top + bottom + line) / 2  # the lower edge of the words' line
        low, high, a, b = (round(v * SCALE) for v in (under, under + 9, left - 8, right + 20))
        if high > picture.shape[0]:
            continue  # below the window
        dark = np.nonzero((picture[low:high, max(a, 0):b].mean(axis=2) < 150).any(axis=0))[0] + max(a, 0)
        if not len(dark):
            wrong.append(f"{where}: nothing under {words!r}")
            continue
        start, end, covered = dark[0] / SCALE - left, (dark[-1] + 1) / SCALE - right, len(dark) / SCALE / (right - left)
        if abs(start) > 3 or not -4 <= end <= 9 or covered < .75:
            wrong.append(f"{where}: the stroke under {words!r}, {right - left:.0f} px wide, starts {start:+.0f} px from its first letter and ends "
                         f"{end:+.0f} px from its last")
    return wrong


def framed(picture, at) -> float:
    """How much of a box's outline is drawn, its least drawn side: 0 to 1."""
    left, top, right, bottom = (round(v * SCALE) for v in at)
    ink, reach = picture.mean(axis=2) < 150, 3 * SCALE
    sides = [ink[top - reach:top + reach, left:right].any(axis=0), ink[bottom - reach:bottom + reach, left:right].any(axis=0),
             ink[top:bottom, left - reach:left + reach].any(axis=1), ink[top:bottom, right - reach:right + reach].any(axis=1)]
    return min(float(side.mean()) for side in sides)


def swatch(picture, at, colour, tokens) -> str | None:
    """What is wrong with a colour's field: a square one, edged and filled as the others, its colour a square in it."""
    left, top, right, bottom = (round(v * SCALE) for v in at)
    field, near = picture[top:bottom, left:right], lambda px, to, by=10: np.abs(px - np.array(to)).max(axis=-1) <= by
    edge = field[field.shape[0] // 2, 1]  # a box that starts between two pixels is drawn from the next one
    if not all(near(field[y, x], edge, 24) for y in (1, -2) for x in (1, -2)):
        return "its corners are round"
    if not near(edge, tokens["--line"], 24):
        return f"its edge is {edge.round()}, not the fields' {tokens['--line']}"
    of = near(field, colour, 6)
    ys, xs = np.nonzero(of)
    if not len(ys) or of.mean() < .4:
        return f"its colour is {of.mean():.0%} of it"
    if not of[ys.min():ys.max() + 1, xs.min():xs.max() + 1].all():
        return "the colour in it is not a square"
    inner = field[SCALE + 1:-SCALE - 1, SCALE + 1:-SCALE - 1]
    rest = ~(near(inner, colour, 6) | near(inner, tokens["--raised"]) | near(inner, tokens["--pane"]))
    return "something of the browser's own is in it" if rest.mean() > .03 else None


def colours(page, where: str, ids: tuple[str, ...]) -> list[str]:
    seen, tokens, picture = page.run(f"return {list(ids)!r}.map((q) => {{ const el = document.querySelector(q); return shown(el) ? [q, box(el), el.value] : [q, null, null]; }});"), \
        page.run(TOKENS), page.picture()
    wrong = [f"{where}: {q}: " + ("not seen" if at is None else said) for q, at, value in seen
             if at is None or (said := swatch(picture, at, [int(value[k:k + 2], 16) for k in (1, 3, 5)], tokens))]
    return wrong


def keys(page, where: str, mac: bool) -> list[str]:
    said, wanted = page.run(KEYS), ("⌘K", "⌘O", "⌘Z", "⇧⌘Z") if mac else ("Ctrl K", "Ctrl+K", "Ctrl+O", "Ctrl+Z", "Ctrl+Shift+Z")
    everything = "\n".join(text for _, text in said)
    wrong = [f"{where}: {name} says {re.search('.{0,24}(Ctrl|Cmd).{0,9}' if mac else '.{0,24}[⌘⇧].{0,9}', text)[0]!r}" for name, text in said
             if re.search("Ctrl|Cmd" if mac else "[⌘⇧]", text)]
    return wrong[:4] + [f"{where}: nowhere is {key} written" for key in wanted if key not in everything]


def a_structure(page) -> list[str]:
    page.run('await until("the scene", () => /atoms/.test($("status").textContent)); await enter("color #3b82f6, resn BEN"); $("rules-fold").click(); await sleep(100);')
    wrong = strokes(page, "a structure", ("Objects", "Select", "Draw as", "Colour and opacity", "Style rules"))
    wrong += colours(page, "a structure", ("#select-color", "#style-rules .rule-color"))
    count = page.run('return $("select-result").dataset.chip;')
    if not re.fullmatch(r"1701 atoms, \d+ hidden", count):
        wrong.append(f"a structure: its count is {count!r}")
    page.run('$("tab-figure").click(); await sleep(100);')
    wrong += strokes(page, "Figure", ("Look", "Save figure"))
    page.run('$("tab-item").click(); await sleep(60);')
    wrong += keys(page, "on a Mac", True)
    for width in (1500, 1100, 1000, 900, 800, 700):
        page.size(width, 640)
        for line in ("select resi 6", "select all"):
            page.run(f'await enter("{line}");')
            seen = page.run(STATUS)
            text = seen["text"].rstrip("…")
            if seen["there"] and len(text) < min(8, len(seen["whole"])):
                wrong.append(f"in a window of {width}, after `{line}`: the status is {seen['text']!r} between its rules")
            if width == 1500 and not (seen["there"] and len(text) > 20):
                wrong.append(f"in a window of {width} the status is not seen: {seen}")
    return wrong


def nothing(page) -> list[str]:
    page.run('await until("the notice", () => shown($("empty-notice"))); await sleep(200);')
    wrong = strokes(page, "nothing open", ("Nothing is open yet", "Colour and opacity", "Style rules"))
    off, tokens = page.run(OFF), page.run(TOKENS)
    if not off["disabled"]:
        return [*wrong, "nothing open: the colours can be used"]
    dim = tokens["--text-off"]
    for name in ("menu", "button", "word", "percent"):
        if rgb(off[name]["color"]) != dim or off[name]["opacity"] != "1":
            wrong.append(f"nothing open: {name}: its words are {off[name]['color']}, opacity {off[name]['opacity']}, not dimmed as the others, {dim}")
    if rgb(off["menu"]["edge"]) != rgb(off["field"]["edge"]) or rgb(off["menu"]["fill"]) != tokens["--raised"]:
        wrong.append(f"nothing open: the menu of colours has not the edge and the fill of a field: {off['menu']}")
    if off["on"]["content"] != "none" and rgb(off["on"]["fill"]) != dim:
        wrong.append(f"nothing open: the stroke of what is on is as if it could be used: {off['on']['fill']}")
    return wrong + keys_static(page)


def keys_static(page) -> list[str]:
    said = page.run('return [$("open-palette").innerText, $("open-palette").title, $("empty-notice").querySelector("button").title];')
    return [f"on Linux: {said}"] if not all(re.search(r"Ctrl[ +][KO]", text) for text in said) else []


def poses(page) -> list[str]:
    seen, wrong = page.run(ROWS), strokes(page, "a docking", ("Objects", "Poses", "Select"))
    rows, (_, top, _, bottom) = seen["rows"], seen["list"]
    if [title for title, *_ in rows] != [f"benzamidine_vina_out model {k}" for k in range(1, 10)]:
        wrong.append(f"a docking: a row is not of its title: {[title for title, *_ in rows][:3]}")
    for k, (title, text, at) in enumerate(rows, 1):
        if not (text.startswith("ben") and text.endswith(f"model {k}")):
            wrong.append(f"a docking: pose {k}, {title!r}, is read {text!r}")
        if at[1] < top - .6 or at[3] > bottom + .6:
            wrong.append(f"a docking: the row of pose {k} is cut")
    return wrong + keys(page, "on Linux", False)


def made(page) -> list[str]:
    """Twelve titles that a number tells apart, then two without anything alike, then two alike."""
    wrong = []
    for name, titles, reads in (("numbered", NUMBERED, lambda t, text: text[0] == "c" and text.endswith(t[-9:])),
                                ("named", NAMED, lambda t, text: text == t), ("same", SAME, lambda t, text: text.startswith("benzam"))):
        page.run(f'await enter("open {name}"); await until("{name}", () => new RegExp("^{name} ").test($("status").textContent)); await sleep(200);')
        seen = page.run(ROWS)
        for title, (whole, text, _) in zip(titles, seen["rows"], strict=True):
            if whole != title or not reads(title, text):
                wrong.append(f"poses {name}: {title!r} is read {text!r}")
        tall = seen["list"][3] - seen["list"][1]
        if tall > 300 or seen["scrolls"] != (len(titles) > 9):
            wrong.append(f"poses {name}: {len(titles)} rows in a list {tall:.0f} px tall that {'scrolls' if seen['scrolls'] else 'does not scroll'}")
    return wrong


def a_run(page) -> list[str]:
    page.run('await until("the bar", () => shown($("playback")));  await sleep(300);')
    at = page.run('return ["add-object", "play", "step-back", "step-forward"].map((id) => [id, box($(id))]);')
    drawn = {name: framed(page.picture(), box) for name, box in at}
    if drawn["add-object"] < .85:
        fail(f"polished: the gate does not see the frame of + Add: {drawn}")
    return [f"a run: #{name} has no frame as the other buttons: {share:.0%} of a side drawn" for name, share in drawn.items() if share < .85]


def an_orbital(page) -> list[str]:
    page.run('await until("the orbital", () => shown($("orbital-panel"))); await sleep(200);')
    return strokes(page, "an orbital", ("Orbital", "Draw as")) + colours(page, "an orbital", ("#occupied-positive", "#empty-negative"))


def large(page) -> list[str]:
    page.run('await until("the membrane", () => /494769 atoms/.test($("status").textContent), 60);')
    wrong = []
    for line, name, count, exact in (("pick none", "Everything", r"495k atoms, \d\d\dk hidden", r"494769 atoms, \d{6} hidden"),
                                     ("select protein", "protein", r"\d\dk atoms(, \d+k? hidden)?", r"\d{5} atoms")):
        got = page.run(f'await enter("{line}"); await sleep(150); const c = $("select-result"), says = []; '
                       'for (let at = c; at && at.id !== "inspector"; at = at.parentElement) says.push(at.title ?? ""); '
                       'return [seenText($("select-target")), c.dataset.chip, says.join("\\n"), c.scrollWidth <= c.clientWidth + 1];')
        if got[0] != name or not re.fullmatch(count, got[1]) or not got[3]:
            wrong.append(f"a large system, `{line}`: the strip reads {got[0]!r} and {got[1]!r}")
        if not re.search(exact, got[2]):
            wrong.append(f"a large system, `{line}`: no tooltip of the count gives every figure: {got[2]!r}")
    return wrong


NUMBERED = [f"compound_library_2026_run3_{k:04d}" for k in range(1, 13)]
NAMED, SAME = ["aspirin", "caffeine"], ["benzamidine"] * 2


def check(gates) -> None:
    gates.bundle()
    if not AMBER.exists():
        fail(f"polished: no {AMBER}")
    with tempfile.TemporaryDirectory(prefix="vitrall-polished-") as folder:
        there, blocks = Path(folder), SDF.read_text().split("$$$$\n")[:-1]
        for name, titles in (("numbered", NUMBERED), ("named", NAMED), ("same", SAME)):
            (there / f"{name}.sdf").write_text("".join(title + "\n" + blocks[k % len(blocks)].split("\n", 1)[1] + "$$$$\n" for k, title in enumerate(titles)))
        water = (("O", 0, 0), ("H", .96, 0), ("H", -.24, .93))
        (there / "water.xyz").write_text("".join(f"3\n E {-76 - k / 100:.4f}\n" + "".join(f"{e} {x * (1 + k / 50):.3f} {y * (1 + k / 50):.3f} 0.000\n" for e, x, y in water) for k in range(12)))
        views = [("a structure", TRYPSIN, a_structure, "MacIntel"), ("nothing open", (), nothing, "Linux x86_64"),
                 ("a docking", ("--poses", f"dock={RECEPTOR},{VINA}"), poses, "Linux x86_64"),
                 ("poses made here", [w for n in ("numbered", "named", "same") for w in ("--poses", f"{n}={there / n}.sdf")], made, None),
                 ("a run", ("--orbital", f"water={there / 'water.xyz'}"), a_run, None),
                 ("an orbital", ("--orbital", f"benzene={DATA / 'benzene_def2svp.molden'}"), an_orbital, None),
                 ("a large system", ("--structure", f"membrane={TOPOLOGY},{RESTART}"), large, None)]

        def one(view) -> list[str]:
            _, options, look, platform = view
            server = gates.Server(*options)
            try:
                with opened(gates, server, 1500, 1000, platform) as page:
                    return look(page)
            finally:
                server.close()

        with ThreadPoolExecutor(5) as pool:
            found = list(pool.map(one, views))
    for (name, *_), wrong in zip(views, found):
        print(f"polished: {name}: " + ("\n  ".join(["wrong", *wrong]) if wrong else "as it should be"), flush=True)
    if any(found):
        fail(f"polished: {sum(map(len, found))} things of the page are not as they should be")
