"""The gate `target`: the right panel, Style, as a person uses it, on a structure in a wide window and in one that holds a page of
about 1280 x 640. At its top, what the controls act on: everything, a selection by its name and lit, nothing found, with its
atoms and those hidden; nothing under it moves whatever it says, an error too. Each control sends the line it should, on the
selection or on everything, and shows what is so; the part, chosen once, is what the colours, the schemes, Default and the opacity act on. What is of one thing is there only while that thing is drawn. With the panel
hidden, the strip under the image still says what is selected. Figure says what the picture will measure."""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor

from .common import ROOT, fail
from .driven_page import drive

DATA = ROOT / "tests" / "data"

PAGE = r"""
const wrong = [], must = (what, ok, got) => { if (!ok && wrong.length < 14) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const box = (el) => el.getBoundingClientRect(), shown = (el) => !!el && box(el).width > 0 && box(el).height > 0;
const command = $("console-input"), log = $("console-log"), view = $("view"), field = $("select-input"), strip = $("target"), name = $("select-target"), result = $("select-result");
const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }));
const settle = async (n) => { let last; for (let k = 0; k < 160; k++) { await sleep(20); last = log.lastElementChild; if (log.childElementCount > n && last && !last.className.includes("console-command") && !/waiting for|…$/.test(last.textContent)) break; } await sleep(60); return last?.textContent ?? ""; };
const enter = async (line) => { const n = log.childElementCount; command.value = line; key(command, "Enter"); return settle(n); };
/** What the panel sent since `n` lines: its commands, without their mark. */
const sent = (n) => [...log.children].slice(n).filter((l) => l.className.includes("console-panel")).map((l) => l.textContent.replace(/^> /, ""));
const does = async (what, run, line) => { const n = log.childElementCount; run(); await settle(n); const got = sent(n), last = log.lastElementChild; must(what, JSON.stringify(got) === JSON.stringify([line]) && !last.className.includes("error"), [got, last.textContent]); };
const count = () => result.dataset.chip ?? "", lit = () => getComputedStyle(strip).backgroundColor === amber();
const amber = () => { const probe = document.createElement("i"); probe.style.background = "var(--sel)"; document.body.append(probe); const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c; };
await until("the view", () => $("fps").textContent === "refined"); await sleep(500);
const old = ["select-representation", "water", "ions", "hydrogens", "opacity-part", "select-carbons"].filter((id) => document.getElementById(id));
must("controls that left the panel are still on the page", old.length === 0, old);
if (!strip || !field) return seen({ wrong: ["there is no target at the top of the right panel (#target, #select-input)"], window: [innerWidth, innerHeight] });

// 1. What it says, and nothing moves.
const panel = $("inspector");
must("the panel is not 300 px wide at the window's right, or Style is not what it shows", Math.abs(box(panel).width - 300) < 0.6 && innerWidth - box(panel).right < 12 && shown($("inspector-item")) && $("tab-item").textContent === "Style", box(panel));
const PLACES = ["target", "select-input", "select-zoom", "selbar-focus", "select-show", "select-hide", "select-hide-others", "representation-cartoon", "representation-licorice", "representation-ballstick", "representation-spacefill", "part-all", "part-atoms", "part-carbons", "part-cartoon", "part-surface", "color", "select-color", "color-default", "opacity"];
const places = () => PLACES.map((id) => { const b = box($(id)); return [id, b.top, b.height, id === "target" ? 0 : b.left, id === "target" ? 0 : b.width].map((v) => typeof v === "number" ? Math.round(v * 2) / 2 : v); });
for (const id of PLACES) { const el = $(id), b = box(el), there = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); must(`#${id} is not seen whole in the panel`, shown(el) && b.right <= box(panel).right && b.bottom <= innerHeight && there && (el.contains(there) || there.contains(el)), [b.left, b.right, b.top, b.bottom]); }
must("the image does not take the room between the title bar and what is under it", box(view).top - box($("titlebar")).bottom < 12 && box($("dock")).top - box(view).bottom < 12 && box(view).height > innerHeight / 2 && box(view).left - box($("scenes")).right < 12, box(view));
must("the field is not two lines tall", field.tagName === "TEXTAREA" && box(field).height >= 40 && box(field).height < 60, [field.tagName, box(field).height]);
const first = places();
const says = async (what, want, wantCount, on) => {
  must(`${what}: its name`, want.test(name.textContent), name.textContent); must(`${what}: its count`, wantCount.test(count()), count());
  must(`${what}: ${on ? "not lit" : "lit"}`, lit() === on, getComputedStyle(strip).backgroundColor);
  must(`${what}: the cross`, shown($("select-clear")) === (on || what === "no atoms"), on);
  must(`${what}: something moved`, JSON.stringify(places()) === JSON.stringify(first), places().filter((p, k) => JSON.stringify(p) !== JSON.stringify(first[k])));
  must(`${what}: its count is cut`, box(result).right <= box(panel).right && result.scrollWidth <= result.clientWidth + 1, box(result).right);
};
const all = WITH.atoms, hiding = (n) => new RegExp(`^${all} atoms${n ? `, ${n} hidden` : ""}$`);
await enter("water on"); await enter("ions on"); await enter("hydrogens on"); await says("everything", /^Everything$/, hiding(0), false);
await enter("water off"); await says("the water hidden", /^Everything$/, hiding(WITH.water), false);
await enter("show water"); await says("the water shown by a rule", /^Everything$/, hiding(0), false); await enter("reset"); await enter("water on");
await enter("select resn BEN"); await says("a residue", /^BEN A 1$/, /^9 atoms$/, true);
must("lit, it does not reach the image", box(strip).left <= box(view).right + 0.6, [box(strip).left, box(view).right]);
await enter("hide resn BEN"); must("a residue hidden: its count", count() === "9 atoms, 9 hidden", count()); await enter("reset"); await enter("water on"); await enter("ions on");
await does("the cross", () => $("select-clear").click(), "pick none"); await says("nothing selected again", /^Everything$/, hiding(0), false);
await enter("select resn XYZ"); await says("no atoms", /^Nothing matches$/, /^0 atoms$/, false);
const long = "protein and not (resi 16 or resi 17 or resi 18 or resi 19 or resi 20 or resi 21 or resi 22) and not elem H";
await enter(`select ${long}`); await says("a long selection", /^protein and not/, /^\d+ atoms$/, true); must("a long name is not whole in its title", name.title === long, name.title);
// 2. The field: Enter selects, what is wrong is said over what is under it, and its keys are its own.
await enter("select resn BEN"); const where = await enter("view");
field.focus(); field.value = "resn )"; field.dispatchEvent(new Event("input", { bubbles: true })); let n = log.childElementCount; key(field, "Enter"); await sleep(250);
const told = $("select-error"); must("what is wrong with a selection is not said under the field", shown(told) && box(told).top >= box(field).bottom - 1 && told.textContent.length > 5 && field.getAttribute("aria-invalid") === "true", [told.textContent, field.getAttribute("aria-invalid")]);
await says("an error, the selection as it was", /^BEN A 1$/, /^9 atoms$/, true);
field.value = "resn CA"; field.dispatchEvent(new Event("input", { bubbles: true })); await sleep(60); must("the error stays while the field is written in", !shown(told), told.textContent);
for (const k of [" ", "ArrowRight", "f", "w", "Home"]) key(field, k); key(field, "Enter"); await sleep(250);
must("Enter in the field does not select", /^CA A \d+$/.test(name.textContent) && field.value === "resn CA", [name.textContent, field.value]);
field.blur(); must("a key pressed in the field moves the view", (await enter("view")) === where, [where, (await enter("view"))]);
// 3. What each control sends, on the selection and on everything, and what it shows.
const swatch = (k) => document.querySelectorAll("#select-swatches button")[k], scheme = $("color"), part = (name) => $(`part-${name}`).click();
const choose = (value) => { scheme.value = value; scheme.dispatchEvent(new Event("change")); };
const buttons = ["cartoon", "licorice", "ballstick", "spacefill"], on = () => buttons.filter((b) => $(`representation-${b}`).classList.contains("on"));
for (const [state, SEL, line] of [["selected", "selected", "select resn BEN"], ["everything", "all", "pick none"]]) {
  await enter("reset"); await enter(line);
  for (const b of buttons) { await does(`${b}, ${state}`, () => $(`representation-${b}`).click(), SEL === "all" ? `style ${b}` : `draw ${b}, selected`); must(`${b}, ${state}: not the one lit`, on().join() === b, on()); }
  await does(`a scheme, ${state}`, () => choose("chain"), SEL === "all" ? "scheme chain" : "color chain, selected"); must(`a scheme, ${state}: not shown`, scheme.value === "chain", scheme.value);
  const colour = getComputedStyle(swatch(1)).getPropertyValue("--swatch").trim();
  await does(`a colour, ${state}`, () => swatch(1).click(), `color ${colour}, ${SEL}`); must(`a colour, ${state}: a scheme is still shown`, scheme.selectedOptions[0]?.textContent === "Mixed" || scheme.value === "", scheme.value);
  await does(`zoom, ${state}`, () => $("select-zoom").click(), `zoom ${SEL}`); await does(`show, ${state}`, () => $("select-show").click(), `show ${SEL}`);
  if (SEL === "all") { must("with nothing selected, Focus, Hide and Show only are not greyed", ["selbar-focus", "select-hide", "select-hide-others"].every((id) => $(id).disabled), "enabled"); continue; }
  await does("hide", () => $("select-hide").click(), "hide selected"); await does("show only", () => $("select-hide-others").click(), "show only selected");
}
// 3b. The part, chosen once: the swatches, the schemes, Default and the opacity act on it alone and show what it has.
const parts = ["all", "atoms", "carbons", "cartoon", "surface"], opacity = $("opacity"), percent = () => $("opacity-value").textContent;
const slide = (value) => { opacity.value = String(value); for (const kind of ["input", "change"]) opacity.dispatchEvent(new Event(kind, { bubbles: true })); };
const howMany = async () => ((await enter("rules")).match(/ · \d+ /g) ?? []).length, litPart = () => parts.filter((p) => $(`part-${p}`).classList.contains("on")).join();
must("All is not the part at first", litPart() === "all", litPart());
must("the five parts are not whole on one row", new Set(parts.map((p) => Math.round(box($(`part-${p}`)).top))).size === 1 && parts.every((p) => $(`part-${p}`).scrollWidth <= $(`part-${p}`).clientWidth), parts.map((p) => [box($(`part-${p}`)).top, $(`part-${p}`).scrollWidth, $(`part-${p}`).clientWidth]));
for (const [state, line, words] of [["selected", "select resi 30-60", { atoms: "selected, atoms", carbons: "selected and elem C, atoms", cartoon: "selected, cartoon", surface: "selected, surface" }],
  ["everything", "pick none", { atoms: "all, atoms", carbons: "elem C, atoms", cartoon: "all, cartoon", surface: "all, surface" }]]) for (const p of parts.slice(1)) {
  await enter("reset"); await enter(line); const lines = log.childElementCount; part(p); await sleep(60);
  must(`${p}, ${state}: choosing it sends a line, or it is not the one lit`, log.childElementCount === lines && litPart() === p, litPart());
  const hex = getComputedStyle(swatch(1)).getPropertyValue("--swatch").trim(), to = words[p];
  must(`${p}, ${state}: the titles do not say its lines`, [[swatch(1), `color ${hex}, ${to}`], [$("color-default"), `color default, ${to}`], [opacity, `opacity N, ${to}`], [scheme, `color SCHEME, ${to}`]].every(([el, said]) => el.title.endsWith(` · ${said}`)), [swatch(1), $("color-default"), opacity, scheme].map((el) => el.title));
  await does(`a colour of the ${p}, ${state}`, () => swatch(1).click(), `color ${hex}, ${to}`); must(`${p}, ${state}: a scheme is still shown`, scheme.selectedOptions[0]?.textContent === "Mixed", scheme.value);
  await does(`a scheme of the ${p}, ${state}`, () => choose("rainbow"), `color rainbow, ${to}`); must(`${p}, ${state}: its scheme is not shown`, scheme.value === "rainbow", scheme.value);
  await does(`the ${p} by default, ${state}`, () => $("color-default").click(), `color default, ${to}`); must(`${p}, ${state}: by default its scheme is not the base's`, scheme.value !== "rainbow" && scheme.value !== "", scheme.value);
  await does(`the opacity of the ${p}, ${state}`, () => slide(40), `opacity 40, ${to}`); must(`${p}, ${state}: its opacity is not shown`, percent() === "40%", percent());
  part("all"); must(`${p}, ${state}: All does not say the opacities differ`, percent() === "mixed", percent());
  part(p === "cartoon" ? "atoms" : "cartoon"); must(`${p}, ${state}: another part has its opacity`, percent() === "100%", percent()); part("all");
}
await enter("reset"); await enter("select resi 30-60"); part("cartoon"); swatch(0).click(); await sleep(250); swatch(2).click(); await sleep(250); must("colours tried on one part do not leave one rule", await howMany() === 1, await enter("rules"));
part("atoms"); swatch(1).click(); await sleep(250); must("a colour of another part does not add a rule", await howMany() === 2, await enter("rules"));
$("color-default").click(); await sleep(250); let ruled = await enter("rules"); must("Default after a colour tried does not take its place", await howMany() === 2 && /atoms colour default resi 30-60/.test(ruled) && /cartoon colour #/.test(ruled), ruled);
await enter("undo"); ruled = await enter("rules"); must("undo does not take Default back", await howMany() === 2 && !/default/.test(ruled), ruled);
await enter("select resn XYZ"); must("with no atoms, Default or the opacity can be used", $("color-default").disabled && opacity.disabled && litPart() === "atoms", litPart());
await enter("reset"); await enter("pick none"); part("all");
await enter("reset"); await enter("pick none"); must("no rules: something is said of them", $("rules-note").textContent === "", $("rules-note").textContent);
await enter("color teal, resn BEN"); must("one rule is not said", $("rules-note").textContent === "1 style rule in force", $("rules-note").textContent); await enter("color red, protein"); must("two rules are not said", $("rules-note").textContent === "2 style rules in force", $("rules-note").textContent);
// 4. What is there: Style rules folded, with its count and the sticks' thickness; nothing of what is not drawn.
const rules = $("style-rules-body"); must("Style rules does not start folded with its count", !shown(rules) && /2/.test($("rules-count").textContent), $("rules-count").textContent);
$("rules-fold").click(); await sleep(60); must("Style rules does not open with the thickness and Reset styles", shown(rules) && shown($("thickness")) && shown($("style-reset")), "hidden"); $("rules-fold").click(); await enter("reset");
must("the panel has a section of something not drawn", !shown($("interactions-panel")) && !shown($("orbital-panel")), "shown");
// 5. The two tabs, and the panel hidden.
$("tab-figure").click(); await sleep(80); must("Figure does not take Style's place", shown($("inspector-figure")) && !shown($("inspector-item")) && !shown(strip), "shown");
const pixels = () => $("export-pixels").textContent, pick = (id, value) => { $(id).value = value; for (const kind of ["input", "change"]) $(id).dispatchEvent(new Event(kind, { bubbles: true })); };
pick("export-size", "1920x1080"); must("Figure does not say the pixels of a size", pixels() === "1920 × 1080 pixels" && !shown($("export-dpi")), pixels());
pick("export-size", "85mm"); pick("export-dpi", "600"); const aspect = box(view).width / box(view).height, [across, down, w, h] = (pixels().match(/\d+/g) ?? []).map(Number);
must("Figure does not say what a print width measures", /^\d+ × \d+ mm · \d+ × \d+ pixels$/.test(pixels()) && across === 85 && w === 2008 && Math.abs(h - w / aspect) < 4 && Math.abs(down - 85 / aspect) < 1.1, [pixels(), aspect]);
for (const el of $("inspector-figure").querySelectorAll("select, input, button")) if (shown(el)) must(`#${el.id || el.textContent} goes out of the panel`, box(el).left >= box(panel).left && box(el).right <= box(panel).right, [box(el).left, box(el).right]);
pick("export-size", "3840x2160");
$("tab-item").click(); await sleep(80); await enter("select resn BEN");
const chip = $("strip-target"); must("with the panel shown the strip under the image says it too", !shown(chip), chip?.textContent);
await enter("ui right off"); await sleep(300); must("with the panel hidden the strip under the image does not say what is selected", shown(chip) && /BEN A 1/.test(chip.textContent) && /9 atoms/.test(chip.textContent) && !shown(panel), [chip?.textContent]);
await enter("pick none"); must("with nothing selected the strip says something is", !shown(chip), chip.textContent);
await enter("ui inspector figure"); await sleep(300); must("`ui inspector figure` does not bring the panel back on Figure", shown($("inspector-figure")), "hidden"); await enter("ui inspector item"); await sleep(100); must("`ui inspector item` does not show Style", shown(strip), "hidden");
seen({ wrong, window: [innerWidth, innerHeight] });
"""

LEVELS = r"""
const shown = (el) => !!el && el.getClientRects().length > 0, wrong = [], must = (what, ok, got) => { if (!ok) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
await until("the view", () => $("fps").textContent === "refined");
if (!document.getElementById("item-sections")) return seen({ wrong: ["Style has no sections of its own (#item-sections)"], window: [innerWidth, innerHeight] });
await until("the orbital's section", () => shown($("orbital-panel")));
must("Orbital is not the first section", [...$("item-sections").children].filter(shown)[0] === $("orbital-panel"), "another is first");
$("levels-toggle").click(); const level = await until("the level drawn", () => document.querySelector("#levels-columns button.is-selected"));
const probe = document.createElement("i"); probe.style.background = "var(--sel)"; document.body.append(probe);
must("the level drawn has the selection's amber: it is not selected atoms", getComputedStyle(level).backgroundColor !== getComputedStyle(probe).backgroundColor, getComputedStyle(level).backgroundColor);
seen({ wrong, window: [innerWidth, innerHeight] });
"""


def check(gates) -> None:
    gates.bundle()
    pdb = DATA / "pdb" / "3PTB.pdb"
    rows = [line for line in pdb.read_text().splitlines() if line.startswith(("ATOM", "HETATM"))]
    kept = {(r[21], r[22:27], r[12:16]) for r in rows}
    given = json.dumps({"atoms": len(kept), "water": len({(r[21], r[22:27], r[12:16]) for r in rows if r[17:20] == "HOH"})})
    asked = [("a structure, in 1500 x 900", ("--structure", f"s={pdb}"), PAGE, (1500, 900)), ("a structure, in 1296 x 733", ("--structure", f"s={pdb}"), PAGE, (1296, 733)),
             ("an orbital", ("--orbital", f"o={DATA / 'benzene_def2svp.molden'}"), LEVELS, (1296, 733))]

    def one(view) -> dict:
        _, options, page, (width, height) = view
        server = gates.Server(*options)
        try:
            return drive(gates, server, f"const WITH = {given};\n{page}", seconds=80, width=width, height=height)
        finally:
            server.close()

    with ThreadPoolExecutor(3) as pool:
        got = list(pool.map(one, asked))
    for (name, *_), seen in zip(asked, got):
        if seen["wrong"]:
            fail(f"target: {name}: " + "\n  ".join(seen["wrong"]))
        print(f"target: {name}: all as it should be, in a page of {seen['window'][0]} x {seen['window'][1]}", flush=True)
