"""The gate `menus`: the title bar's six menus as a person uses them, with the pointer and with the keys, in a wide window and
in one that holds a page of about 1280 x 640. Each lists what it should, in order, whole and over all else, inside the window.
Every row is chosen: a greyed one says why and does nothing; any other does what it says and is not refused; one that ticks
turns what it names on, then off; one that ends in … starts its line in the console, the part to write chosen, and runs
nothing. View hides each panel and brings it back, and `Only the image` leaves the title bar and the strip; the camera never
moves. No key pressed in the menus reaches the view."""
from __future__ import annotations

import json
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive
from .made_trajectory import write_trajectory

PDB, AMBER = ROOT / "tests" / "data" / "pdb", ROOT / "tests" / "data" / "amber"
# Each menu's rows, in order: a tuple is a menu at the side, `|` a line between groups, `#` a heading.
WANTED = {
    "File": ["Open…", "Add to this scene…", "|", "Save session…", "Open session", "|", "Save figure…"],
    "Edit": ["Undo", "Redo", "|", "Reset styles", "Start this scene again"],
    "Select": ["Everything", "Nothing", "|", "Protein", "Ligand", "Water", "Ions", "Chain", "|", "Extend to", "Widen the selection", "Previous selection",
               "A click selects", "|", "Save as a set…", "Sets"],
    "View": ["Show everything", "Show only the selection", "Hide the selection", "|", "Water", "Ions", "Hydrogens", "Periodic box", "|", "Zoom to everything",
             "Zoom to the selection", "Look from the clearest side", "Focus on the selection", "Clip in front", "|", "Left panel", "Right panel", "Sequence", "Console", "Only the image"],
    "Tools": ["#Draw on the image", "Interactions", "Clashes", "Surface", "Residue labels", "Distance…", "Angle…", "|", "#Objects", "Superpose…",
              "New object from the selection…", "Rename…", "|", "#Trajectory", "Align on the selection", "Keep the selection centred", "Keep molecules whole"],
    "Help": ["Find a command…", "Mouse and keys", "How to write a selection", "All commands"],
}
SIDES = {"Extend to": ["Residues within 5 Å", "Whole molecules", "Whole chains"], "A click selects": ["What suits it", "The atom", "The residue", "The chain", "The molecule", "The object"]}

PAGE = r"""
const wrong = [], must = (what, ok, got) => { if (!ok && wrong.length < 14) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const field = $("console-input"), log = $("console-log"), view = $("view"), bar = $("menubar");
const box = (el) => el.getBoundingClientRect(), text = (el) => el.textContent;
const shown = (el) => !!el && box(el).width > 0 && box(el).height > 0;
const press = (key, more = {}) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
const enter = async (line) => { field.value = line; field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return answer(log.childElementCount - 1); };
const answer = async () => { let last; for (let k = 0; k < 160; k++) { await sleep(20); last = log.lastElementChild; if (last && !last.className.includes("console-command") && !/waiting for|…$/.test(text(last))) break; }
  return { text: text(last), refused: last.className.includes("error") }; };
const camera = async () => (await enter("view")).text;
await until("the view", () => $("fps").textContent === "refined"); await sleep(500);
if (!bar) return seen({ wrong: ["there are no menus in the title bar (#menubar)"], window: [innerWidth, innerHeight] });
const names = () => [...bar.querySelectorAll("[role=menuitem][aria-haspopup=menu]")].filter((b) => b.closest("[role=menu]") === null);
const nameOf = (words) => names().find((b) => text(b) === words);
/** What is where a person's pointer goes: the middle of the element. */
const at = (el) => { const b = box(el); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); };
const point = (el, type) => { const b = box(el), o = { bubbles: type !== "pointerenter", clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }; el.dispatchEvent(new PointerEvent(type, o)); };
const click = (el) => { const there = at(el); if (!there || !(el === there || el.contains(there))) { must(`'${text(el)}' is covered or outside the window`, false, [box(el), there?.id]); return; }
  point(el, "pointerdown"); there.click(); };
const list = () => [...bar.querySelectorAll("[role=menu]")].filter(shown);
const rows = (menu) => [...menu.children].filter((r) => r.getAttribute("role")?.startsWith("menuitem"));
const words = (row) => text(row.firstElementChild ?? row), end = (row) => text(row.children[1]);
const told = (menu) => [...menu.children].map((r) => r.getAttribute("role") === "separator" ? "|" : r.getAttribute("role")?.startsWith("menuitem") ? words(r) : `#${text(r)}`);
const openMenu = async (name) => { if (nameOf(name).getAttribute("aria-expanded") !== "true") { click(nameOf(name)); await sleep(60); } return list()[0]; };
const closed = () => list().length === 0;

// 1. What each lists; whole, over everything, inside the window.
must("the names on the bar", JSON.stringify(names().map(text)) === JSON.stringify(Object.keys(WITH.wanted)), names().map(text));
must("a menu is open as the page opens", closed(), "open");
for (const line of ["pick none", "level auto"]) await enter(line);
const spare = (menu, name) => {
  const b = box(menu);
  must(`${name} leaves the window`, b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.top >= 0, b);
  for (const row of rows(menu)) {
    const [w, e] = [...row.children].map(box), r = box(row);
    must(`${name} > ${words(row)}: cut or crowded`, w.right <= e.left + 0.5 && e.right <= r.right && row.scrollWidth <= row.clientWidth && r.height >= 24, [w.right, e.left, e.right, r.right]);
    const there = at(row);
    must(`${name} > ${words(row)}: covered`, there && row.contains(there), there?.outerHTML?.slice(0, 80));
  }
};
for (const [name, want] of Object.entries(WITH.wanted)) {
  const menu = await openMenu(name);
  must(`${name} lists`, JSON.stringify(told(menu)) === JSON.stringify(want), told(menu));
  must(`${name} does not hang from its name`, Math.abs(box(menu).left - box(nameOf(name)).left) < 8 && Math.abs(box(menu).top - box(nameOf(name)).bottom) < 4, [box(menu), box(nameOf(name))]);
  spare(menu, name);
  click(nameOf(name)); await sleep(40);
  must(`${name}: a second press does not close it`, closed(), "open");
}
// 2. Every row chosen, with nothing selected and then with something.
const before = await camera(); const dark = {};
let chosen = 0;
const real = $("open-file-input").click; let asked = 0; $("open-file-input").click = () => { asked++; };
const path = async (name, side) => {
  const menu = await openMenu(name);
  if (side === null) return menu;
  const row = rows(menu).find((r) => words(r) === side); point(row, "pointerenter"); await sleep(60);
  return list().find((m) => m !== menu && m.parentElement === row) ?? null;
};
const tryRow = async (name, side, k, state) => {
  const menu = await path(name, side); if (!menu) return;
  const row = rows(menu)[k], it = `${name} > ${side ? `${side} > ` : ""}${words(row)} (${state})`, role = row.getAttribute("role"), grey = row.getAttribute("aria-disabled") === "true";
  const lines = log.childElementCount, wasAsked = asked;
  if (side && k === 0) spare(menu, `${name} > ${side}`);
  if (row.getAttribute("aria-haspopup") === "menu") return "side";
  if (grey) {
    must(`${it}: greyed, it does not say why`, /^(needs|no|nothing|stop) /.test(end(row)), end(row));
    dark[end(row)] = true; click(row); await sleep(60);
    must(`${it}: greyed, it does something`, !closed() && log.childElementCount === lines, end(row)); return;
  }
  if (WITH.quiet.includes(words(row))) return;
  const says = end(row), was = row.getAttribute("aria-checked"); chosen++;
  click(row); await sleep(50);
  must(`${it}: chosen, the menu stays`, closed(), "open");
  if (words(row) === "Open…") return must(`${it}: no file chooser`, asked === wasAsked + 1, asked);
  if (words(row) === "Find a command…") { must(`${it}: no search`, shown($("palette")), "hidden"); press("Escape"); await sleep(50); return; }
  if (words(row).endsWith("…") && words(row) !== "Save figure…") {
    must(`${it}: its line is not started in the console`, shown(field) && document.activeElement === field && field.value.length > 4 && field.selectionEnd > field.selectionStart && log.childElementCount === lines,
      [field.value, field.selectionStart, field.selectionEnd, document.activeElement?.id]);
    field.value = ""; press("Escape"); await sleep(50); return;
  }
  const got = await answer();
  must(`${it}: refused, not greyed`, !got.refused && log.childElementCount > lines, [says, got.text]);
  if (name === "Help") { must(`${it}: its answer is not shown`, shown(log) && got.text.length > 80, got.text.slice(0, 100)); await enter("ui dock close"); }
  if (role === "menuitemcheckbox" || role === "menuitemradio") {
    const again = await path(name, side), now = rows(again)[k].getAttribute("aria-checked");
    must(`${it}: chosen, its tick does not change`, role === "menuitemradio" ? now === "true" : now !== was, [was, now]);
    if (role === "menuitemcheckbox") { click(rows(again)[k]); await answer(); await sleep(60); const back = await path(name, side); must(`${it}: chosen again, its tick is not as it was`, rows(back)[k].getAttribute("aria-checked") === was, was); }
    if (!closed()) click(nameOf(name)); await sleep(30);
  }
};
for (const [state, lines] of [["nothing selected", ["reset", "pick none"]], ["something selected", ["reset", WITH.pick]]]) {
  for (const name of Object.keys(WITH.wanted)) {
    for (let k = 0, n = rows(await openMenu(name)).length; k < n; k++) {
      if (!closed()) { click(names().find((b) => b.getAttribute("aria-expanded") === "true")); await sleep(30); }
      for (const line of lines) await enter(line);
      if (await tryRow(name, null, k, state) !== "side") continue;
      const side = words(rows(await openMenu(name))[k]), m = await path(name, side);
      if (!m) { must(`${name} > ${side}: greyed, it does not say why`, /^(needs|no) /.test(end(rows(await openMenu(name))[k])), side); continue; }
      if (WITH.sides[side]) must(`${name} > ${side} lists`, JSON.stringify(told(m)) === JSON.stringify(WITH.sides[side]), told(m));
      for (let j = 0, all = rows(m).length; j < all; j++) { for (const line of lines) { if (!closed()) press("Escape"), press("Escape"); await enter(line); } await tryRow(name, side, j, state); }
    }
    if (!closed()) { click(names().find((b) => b.getAttribute("aria-expanded") === "true")); await sleep(30); }
  }
}
$("open-file-input").click = real;
must("few reasons are seen", WITH.reasons.every((w) => dark[w]), Object.keys(dark));
await enter("ui layout default"); await enter("ui dock close"); await enter("level auto"); await enter("reset"); await enter("pick none"); await enter(before.replace(/ · .*$/, ""));
// A rule that hides some of it: neither on nor off, and said.
const [some, lineOn, lineHide, lineOff] = WITH.some; await enter(lineOn); await enter(lineHide);
must(`${lineOn}, then ${lineHide}: its tick is not mixed`, rows(await openMenu("View")).find((r) => words(r) === some).getAttribute("aria-checked") === "mixed", some); click(nameOf("View")); await enter("reset"); await enter(lineOff);
// 3. The panels.
const left = $("scenes"), right = $("inspector"), wide = () => Math.round(box(view).width), start = [wide(), Math.round(box(view).height)], from = await camera();
const row = async (words_) => { const m = await openMenu("View"); return rows(m).find((r) => words(r) === words_); };
const go = async (words_) => { click(await row(words_)); await sleep(350); };
await go("Left panel"); must("without the left panel the image does not take its place", !shown(left) && shown(right) && wide() > start[0] + 150, [wide(), start]);
await go("Right panel"); must("without the right panel the image does not take its place", !shown(right) && wide() > innerWidth - 40, [wide(), innerWidth]);
await go("Left panel"); await go("Right panel"); must("the panels do not come back as they were", shown(left) && shown(right) && wide() === start[0], [wide(), start]);
await go("Only the image");
must("only the image: something else is there, or the title bar or the strip is not", !shown(left) && !shown(right) && !shown($("selbar")) && shown($("titlebar")) && shown($("console-toggle")) && wide() > innerWidth - 40
  && box(view).height >= start[1], [wide(), box(view).height, start]);
must("only the image: its tick", (await row("Only the image")).getAttribute("aria-checked") === "true" && (await row("Left panel")).getAttribute("aria-checked") === "false", "ticks"); click(nameOf("View")); await sleep(50);
await go("Only the image"); must("unticked, all does not come back", shown(left) && shown(right) && wide() === start[0], [wide(), start]);
document.body.focus(); document.activeElement.blur?.(); press("\\"); await sleep(200); must("a key hides the panels", shown(left), "hidden");
must("the camera moved", await camera() === from, [from, await camera()]);
// 4. The keys: along the bar, down, out; the focus back; nothing goes on to the view.
const said = () => text($("frame-label")); view.tabIndex = -1; $("tab-item").click(); $("select-input").focus();
click(nameOf("File")); await sleep(60);
press("ArrowRight"); press("ArrowRight"); await sleep(40); must("→ does not open the next menus", nameOf("Select").getAttribute("aria-expanded") === "true", names().map((b) => b.getAttribute("aria-expanded")));
press("ArrowDown"); must("↓ does not go to the first row", document.activeElement === rows(list()[0])[0], text(document.activeElement));
press("ArrowUp"); press("ArrowUp"); press("ArrowDown"); press("ArrowDown"); must("the rows do not go round", document.activeElement === rows(list()[0])[0], text(document.activeElement));
const extend = rows(list()[0]).findIndex((r) => words(r) === "A click selects"); for (let k = 0; k < extend; k++) press("ArrowDown");
press("ArrowRight"); await sleep(40); must("→ does not go into the menu at the side", words(document.activeElement) === "What suits it", text(document.activeElement));
press("ArrowDown"); press("ArrowDown"); press("Enter"); await sleep(80);
must("Enter does not choose", closed() && text(log.lastElementChild).includes("residue"), text(log.lastElementChild));
must("the focus is not back where it was", document.activeElement === $("select-input"), document.activeElement?.id);
click(nameOf("View")); await sleep(40); press("ArrowDown"); press("Escape"); await sleep(40); must("Escape does not close it, or the focus is lost", closed() && document.activeElement === $("select-input"), document.activeElement?.id);
click(nameOf("View")); await sleep(40); point(nameOf("Edit"), "pointerenter"); await sleep(40); must("with one open, the pointer over another does not open it", nameOf("Edit").getAttribute("aria-expanded") === "true" && list().length === 1, list().length);
point(view, "pointerdown"); await sleep(40); must("a press outside does not close it", closed(), "open");
if (WITH.frames) {
  document.activeElement.blur(); const k = said(), lines = log.childElementCount; click(nameOf("File")); await sleep(40); press("ArrowRight"); press("ArrowLeft"); press("ArrowDown"); press("f"); press("g"); press("Escape"); await sleep(200);
  must("a key pressed in the menus goes on to the view", said() === k && log.childElementCount === lines, [k, said(), text(log.lastElementChild)]);
  document.activeElement.blur(); press("ArrowRight"); await sleep(400); must("closed, the view's keys do not work", said() !== k, said());
}
let files = 0; $("open-file-input").click = () => { files++; }; press("o", { ctrlKey: true }); must("Ctrl+O opens no file chooser", files === 1, files);
seen({ wrong, chosen, window: [innerWidth, innerHeight] });
"""


def check(gates) -> None:
    folder = Path(tempfile.mkdtemp(prefix="vitrall-menus-"))
    try:
        lines = (AMBER / "ff19sb.parm7").read_text().splitlines()
        atoms = int(lines[next(k for k, line in enumerate(lines) if line.startswith("%FLAG POINTERS")) + 2].split()[0])
        write_trajectory(folder / "md.nc", [[(1.4 * (i % 9) + 0.1 * k, 1.4 * (i // 9 % 9), 1.4 * (i // 81)) for i in range(atoms)] for k in range(5)], range(5))
        given = {"wanted": WANTED, "sides": SIDES, "quiet": []}
        views = [("a structure, in 1500 x 900", ["--structure", f"s={PDB / '3PTB.pdb'}"], {**given, "frames": False, "some": ["Water", "water on", "hide water", "water off"], "pick": "select resn BEN", "reasons": ["needs a selection", "no trajectory is open"]}, (1500, 900)),
                 ("a trajectory, in 1296 x 733", ["--trajectory", f"t={AMBER / 'ff19sb.parm7'},{folder / 'md.nc'}"], {**given, "frames": True, "some": ["Hydrogens", "hydrogens on", "hide elem H", "hydrogens on"], "pick": "select resi 2", "reasons": ["needs a selection", "no ligand here"]}, (1296, 733))]

        def one(view) -> dict:
            name, options, with_, size = view
            server = gates.Server("--results", str(folder / str(size[0])), *options)
            try:
                return drive(gates, server, f"const WITH = {json.dumps(with_)};\n{PAGE}", seconds=110, width=size[0], height=size[1])
            finally:
                server.close()

        with ThreadPoolExecutor(2) as pool:
            got = list(pool.map(one, views))
        for (name, *_), each in zip(views, got):
            if each["wrong"]:
                fail(f"menus: with {name} (a page of {each['window']}), {len(each['wrong'])} things are not as they should be:\n  " + "\n  ".join(each["wrong"]))
        print(f"menus: six menus, {' and '.join(str(g['chosen']) for g in got)} rows chosen, in pages of {json.dumps([g['window'] for g in got])}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
