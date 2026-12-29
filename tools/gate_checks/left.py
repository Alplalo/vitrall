"""The gate `left`: the left panel as a person uses it. The objects open are always listed, one too, each with the colours it is
drawn in and how many of its atoms are selected; its box, its name and its menu, ···, do what they say; + Add lists what can be
added, a file and a PDB code. Select has the parts of what is open, greyed with the reason those it has not, the ligands one
by one when there are several, and the chains. A docking's poses are one stop of the Tab key and the one shown is in sight. All
of it is seen whole, and no key pressed in a menu reaches the view."""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor

from .common import ROOT, fail
from .driven_page import drive

DATA = ROOT / "tests" / "data"

COMMON = r"""
const wrong = [], must = (what, ok, got) => { if (!ok && wrong.length < 14) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const box = (el) => el.getBoundingClientRect(), shown = (el) => !!el && box(el).width > 0 && box(el).height > 0;
const command = $("console-input"), log = $("console-log"), panel = $("scenes");
const key = (el, k, more = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }));
const settle = async (n) => { let last; for (let k = 0; k < 300; k++) { await sleep(20); last = log.lastElementChild; if (log.childElementCount > n && last && !last.className.includes("console-command") && !/waiting for|…$/.test(last.textContent)) break; } await sleep(80); return last?.textContent ?? ""; };
const enter = async (line) => { const n = log.childElementCount; command.value = line; key(command, "Enter"); return settle(n); };
const sent = (n) => [...log.children].slice(n).filter((l) => l.className.includes("console-panel")).map((l) => l.textContent.replace(/^> /, ""));
const does = async (what, run, line) => { const n = log.childElementCount; run(); await settle(n); const got = sent(n), last = log.lastElementChild; must(what, JSON.stringify(got) === JSON.stringify([line]) && !last.className.includes("error"), [got, last.textContent]); };
const rows = () => [...document.querySelectorAll("#objects li")], row = (name) => rows().find((r) => r.dataset.object === name);
const menu = () => [...document.querySelectorAll("[role=menu]")].find(shown), items = () => [...(menu()?.querySelectorAll("[role=menuitem]") ?? [])];
const words = (el) => el.firstElementChild.textContent, end = (el) => el.lastElementChild.textContent, item = (w) => items().find((i) => words(i) === w);
const whole = (el, what) => { const b = box(el), there = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); must(`${what} is not seen whole`, b.left >= 0 && b.right <= innerWidth + .5 && b.bottom <= innerHeight + .5 && there && el.contains(there), [b.left, b.right, b.top, b.bottom, there?.id]); };
const parts = () => [...$("quick-chips").querySelectorAll("button")], part = (w) => parts().find((b) => b.textContent.startsWith(w));
const glass = (name) => [...row(name).querySelectorAll(".object-glass i")].map((i) => getComputedStyle(i).backgroundColor);
const tidy = () => {
  const text = (h) => { const r = document.createRange(); r.selectNodeContents(h.firstChild); return r.getBoundingClientRect(); };
  const edge = box($("objects")).right;
  for (const id of ["add-object", "pose-order"]) { const b = $(id), h = b?.closest("h2"); if (!shown(b) || !h) continue; must(`${id} is not at the end of its heading, clear of its words`, Math.abs(box(b).right - edge) <= 6 && box(b).left >= text(h).right + 6 && Math.abs(box(b).top + box(b).height / 2 - text(h).top - text(h).height / 2) <= 6, [box(b).left, box(b).right, text(h).right, edge]); }
  for (const el of [panel, $("quick-chains"), $("pose-list")]) if (shown(el)) must(`#${el.id} has to be moved sideways to be read`, el.scrollWidth <= el.clientWidth, [el.scrollWidth, el.clientWidth]);
  for (const el of document.querySelectorAll(".object-name")) must(`the name ${el.textContent} is cut`, el.scrollWidth <= el.clientWidth, [el.scrollWidth, el.clientWidth]);
};
await until("the view", () => $("fps").textContent === "refined"); await sleep(500);
if (!document.querySelector("#objects .object-more")) return seen({ wrong: ["the object open is not listed with its menu (#objects li .object-more)"], window: [innerWidth, innerHeight] });
"""

STRUCTURE = COMMON + r"""
// 1. One object: listed, in its colours; what the panel no longer has.
must("one object open is not one row", rows().length === 1 && row("s") && row("s").querySelector(".object-visible").checked, rows().length);
must("the panel is not between 192 and 204 px wide", box(panel).width >= 191.5 && box(panel).width <= 204.5, box(panel).width);
tidy(); const old = ["neighbour-add", "set-name", "set-chips", "open-file"].filter((id) => document.getElementById(id)); must("controls that left the panel are still on the page", old.length === 0, old);
for (const el of [...rows(), ...rows()[0].children, ...parts(), ...$("quick-chains").querySelectorAll("button"), $("add-object")]) if (shown(el)) { whole(el, el.id || el.className || el.textContent); must(`${el.className || el.textContent} is wider than the panel`, box(el).right <= box(panel).right, box(el).right); }
await enter("reset"); await enter("pick none"); await enter("style cartoon"); await enter("scheme element"); await enter("color #336699, all"); await sleep(300);
must("an object all of one colour does not show it", JSON.stringify(glass("s")) === JSON.stringify(["rgb(51, 102, 153)"]), glass("s"));
await enter("color #cc3311, chain A and resi 16-120"); await sleep(300); must("an object of two colours does not show both", glass("s").length === 2 && glass("s").includes("rgb(204, 51, 17)"), glass("s")); await enter("reset");
// 2. Select: what there is, what there is not and why, several ligands one by one.
must("Select does not list the four parts, or in another order", parts().slice(0, 4).map((b) => b.textContent.replace(/[^A-Za-z]/g, "")).join() === "Protein,Ligand,Water,Ions", parts().map((b) => b.textContent));
await does("Protein", () => part("Protein").click(), "select protein"); await does("Water with Shift", () => part("Water").dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })), "select selected or water");
await enter("pick none"); const chain = $("quick-chains").querySelector("button"); await does("a chain", () => chain.click(), `select chain ${chain.textContent}`);
if (WITH.ligands > 1) {
  part("Ligand").click(); await sleep(60); must("Ligand does not list each one, after All of them", items().length === WITH.ligands + 1 && words(items()[0]) === "All of them", items().map(words)); whole(menu(), "the list of ligands");
  for (const [k, one] of WITH.each.entries()) {
    if (!menu()) { part("Ligand").click(); await sleep(60); }
    const it = items().find((i) => words(i) === one.name); must(`${one.name} is not listed with its atoms`, it && end(it) === (one.atoms === 1 ? "1 atom" : `${one.atoms} atoms`), items().map((i) => i.textContent)); if (!it) continue;
    it.click(); await sleep(400); must(`${one.name} chosen, other atoms are selected`, $("select-result").textContent.startsWith(`${one.atoms} atoms · 1 residue`), $("select-result").textContent);
    must(`${one.name} chosen: its object does not count its atoms`, row("s").querySelector(".object-selected").textContent === String(one.atoms), row("s").querySelector(".object-selected").textContent);
  }
}
// 3. The object's own controls, its menu with the keys too.
await does("the object's name", () => row("s").querySelector(".object-name").click(), "select all");
await does("its box", () => row("s").querySelector(".object-visible").click(), "object s off"); await does("its box again", () => row("s").querySelector(".object-visible").click(), "object s on");
const more = () => row("s").querySelector(".object-more"); more().click(); await sleep(60); whole(menu(), "the menu of an object");
must("the only object can be closed or laid on itself, or the reason is not said", ["Close", "Superpose on another"].every((w) => item(w)?.getAttribute("aria-disabled") === "true" && end(item(w)).startsWith("it is the")), items().map((i) => i.textContent));
const lines = log.childElementCount; item("Close").click(); await sleep(150); must("greyed, Close does something", log.childElementCount === lines && !!menu(), log.lastElementChild.textContent);
key(document.activeElement, "ArrowDown"); key(document.activeElement, "g"); key(document.activeElement, "f"); key(document.activeElement, "Escape"); await sleep(150); must("a key pressed in the menu reaches the view, or Escape does not close it back on its button", log.childElementCount === lines && !menu() && document.activeElement === more(), [log.lastElementChild.textContent, document.activeElement?.className]);
await does("Zoom to it", () => { more().click(); item("Zoom to it").click(); }, "zoom all");
more().click(); item("Rename…").click(); await sleep(100); must("Rename does not start its line in the console, the name to write chosen", command.value === "rename s, name" && command.selectionEnd - command.selectionStart === 4 && document.activeElement === command, [command.value, command.selectionStart, command.selectionEnd]); command.value = ""; await enter("ui dock close");
// 4. + Add, and two objects.
$("add-object").click(); await sleep(60); must("+ Add does not list the other structure, a file and a PDB code", items().map(words).join() === "t,A file…,A PDB code…", items().map(words)); whole(menu(), "the menu of + Add");
let asked = 0; const real = $("open-file-input").click; $("open-file-input").click = () => { asked++; }; item("A file…").click(); must("A file… opens no file chooser", asked === 1, asked); $("open-file-input").click = real;
$("add-object").click(); await sleep(60); item("t").click(); await until("the other structure", () => rows().length === 2, 30); await sleep(600);
await does("a second object's name", () => row("t").querySelector(".object-name").click(), "select object t"); must("only the object chosen has atoms selected", row("s").querySelector(".object-selected").textContent === "" && row("t").querySelector(".object-selected").textContent !== "", rows().map((r) => r.textContent));
const second = row("t").querySelector(".object-more"); second.click(); await sleep(60); must("a second object cannot be laid on the first", item("Superpose on s") && !item("Superpose on s").hasAttribute("aria-disabled"), items().map((i) => i.textContent)); item("Close").click(); await until("it closed", () => rows().length === 1, 20);
seen({ wrong, window: [innerWidth, innerHeight] });
"""

POSES = COMMON + r"""
const list = $("pose-list"), poses = () => [...list.querySelectorAll("[data-pose]")];
tidy(); must("the docking is not listed as one", row("docking") && row("docking").querySelector(".object-more").previousElementSibling.textContent.includes("docking"), rows().map((r) => r.textContent));
must("the poses are more than one stop of the Tab key", poses().length === WITH.poses && poses().filter((p) => p.tabIndex === 0).length === 1, poses().filter((p) => p.tabIndex === 0).length);
await enter(`pose ${WITH.poses}`); await sleep(400); const on = poses().find((p) => p.getAttribute("aria-current") === "true"), l = box(list), b = box(on);
must("the pose shown is out of sight in its list", Number(on.dataset.pose) === WITH.poses - 1 && b.top >= l.top - 1 && b.bottom <= l.bottom + 1, [b.top, b.bottom, l.top, l.bottom]);
$("pose-order").value = "score"; $("pose-order").dispatchEvent(new Event("change", { bubbles: true })); await sleep(200); must("in the order of the scores, the poses are more than one stop, or not on the one shown", poses().filter((p) => p.tabIndex === 0).length === 1 && poses().find((p) => p.tabIndex === 0).dataset.pose === String(WITH.poses - 1), poses().map((p) => p.tabIndex));
must("Frame and Keep this pose are not side by side", Math.abs(box($("pose-frame")).top - box($("pose-keep")).top) < 2, [box($("pose-frame")).top, box($("pose-keep")).top]);
await does("Keep this pose", () => $("pose-keep").click(), `pose add ${WITH.poses}`); await until("the pose kept", () => rows().length === 2 && $("pose-keep").disabled, 20).catch(() => {}); must("the pose kept is not an object", rows().length === 2, rows().length); must("a pose kept can be kept again", $("pose-keep").disabled, "enabled");
seen({ wrong, window: [innerWidth, innerHeight] });
"""


def _ligands(path) -> list[dict]:
    """The ligands of a PDB file as Select lists them: each residue of the HETATM lines that is no water (4HHB has no ion)."""
    seen: dict[tuple, int] = {}
    for line in path.read_text().splitlines():
        if line.startswith("HETATM") and line[17:20] != "HOH":
            at = (line[17:20].strip(), line[21], line[22:26].strip())
            seen[at] = seen.get(at, 0) + 1
    return [{"name": " ".join(at), "atoms": n} for at, n in seen.items()]


def check(gates) -> None:
    gates.bundle()
    pdb, poses = DATA / "pdb", DATA / "poses"
    ligands = _ligands(pdb / "4HHB.pdb")
    both = ("--structure", f"s={pdb / '4HHB.pdb'}", "--structure", f"t={pdb / '3PTB.pdb'}")
    asked = [("a structure, in 1500 x 900", both, STRUCTURE, {"ligands": len(ligands), "each": ligands}, (1500, 900)),
             ("a structure, in 1296 x 733", both, STRUCTURE, {"ligands": len(ligands), "each": ligands[:1]}, (1296, 733)),
             ("a docking", ("--poses", f"docking={poses / '3PTB_receptor.pdbqt'},{poses / 'benzamidine_vina_out.pdbqt'}"), POSES,
              {"poses": (poses / "benzamidine_vina_out.pdbqt").read_text().count("MODEL ")}, (1296, 733))]

    def one(view) -> dict:
        _, options, page, given, (width, height) = view
        server = gates.Server(*options)
        try:
            return drive(gates, server, f"const WITH = {json.dumps(given)};\n{page}", seconds=80, width=width, height=height)
        finally:
            server.close()

    with ThreadPoolExecutor(3) as pool:
        got = list(pool.map(one, asked))
    for (name, *_), seen in zip(asked, got):
        if seen["wrong"]:
            fail(f"left: {name}: " + "\n  ".join(seen["wrong"]))
        print(f"left: {name}: all as it should be, in a page of {seen['window'][0]} x {seen['window'][1]}", flush=True)
