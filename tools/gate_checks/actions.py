"""The gate `actions`: the list of actions says of each, before it is run, whether it would be refused and why, and what is
on. In the page with nothing open, with a structure (no selection, then one), with a trajectory and with docked poses,
every action is found in Ctrl+K and then its line is typed: those greyed are the ones refused, no other, and each says why
in the same words. A greyed one, clicked or entered, does nothing. What is on is marked, and no longer once it is off. The
command `actions`, which a script or an agent asks from outside, says the same."""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive
from .made_trajectory import write_trajectory

PDB, AMBER, POSES = (ROOT / "tests" / "data" / name for name in ("pdb", "amber", "poses"))
CATALOGUE = """
const { defaultActions } = await import(process.argv[1] + "/web/src/session/actions.ts");
const all = defaultActions({ looks: ["studio"], skins: ["taller"], poseShown: () => 0, selected: () => true, again: () => "open" });
// One that asks for something (a name, a file) is a line for the person to end: it is not run here.
console.log(JSON.stringify(all.map(({ id, title, line, group, ask }) => ({ id, title, line, group, asks: ask !== undefined }))));
"""
WHY = {"nothing is open", "needs a selection", "no earlier selection", "no trajectory is open", "no periodic box here", "no poses are open",
       "no surface is drawn", "stop aligning the frames first", "nothing to undo", "nothing to redo", "no protein here", "no ligand here",
       "no water here", "no ions here", "no lipids here"}
# A refusal that no list can know of before asking: the points chosen are one.
UNKNOWN = ["no angle:"]
# What is on once a line is run, and no longer after another: the action's id, the two lines.
ON = [["water.on", "water on", "water off"], ["ions.on", "ions on", "ions off"], ["hydrogens.on", "hydrogens on", "hydrogens off"],
      ["water.on", "water on", "hide water"], ["marks.on", "marks on", "marks off"], ["box.on", "box on", "box off"],
      ["overlaps.on", "overlaps", "overlaps off"], ["surface.protein", "surface protein", "surface off"], ["clip.selection", "clip selected", "clip off"],
      ["labels.selection", "label selected", "label off"], ["level.residue", "level residue", "level auto"]]
ON_FRAMES = [["run.align", "align selected", "align off"], ["run.center", "center selected", "center off"], ["run.whole", "wrap on", "wrap off"]]

PAGE = r"""
const wrong = [], must = (what, ok, got) => { if (!ok && wrong.length < 12) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const field = $("console-input"), log = $("console-log"), find = $("palette-input");
const press = (el, key, more = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
const run = async (line) => {
  field.value = line; press(field, "Enter");
  let last; for (let k = 0; k < 200; k++) { await sleep(15); last = log.lastElementChild; if (last && last.className !== "console-command" && !/waiting for|…$/.test(last.textContent)) break; }
  return { text: last.textContent, refused: last.className.includes("error") };
};
/** The action's row in Ctrl+K: its line, whether it is greyed and what its end says; and the palette closed again. */
const row = async (title, look = () => null) => {
  press(document.body, "k", { ctrlKey: true });
  find.value = title; find.dispatchEvent(new Event("input", { bubbles: true }));
  const li = [...$("palette-list").children].find((r) => r.querySelector(".palette-title").textContent === title);
  if (!li) { press(find, "Escape"); throw new Error(`Ctrl+K does not find the action '${title}'`); }
  const got = { line: li.querySelector(".palette-line").textContent, grey: li.getAttribute("aria-disabled") === "true",
    note: li.querySelector(".palette-note")?.textContent ?? "", colour: getComputedStyle(li.querySelector(".palette-title")).color };
  await look(li);
  press(find, "Escape");
  return got;
};
// Ready: the console answers, and what was opened is drawn.
await until("the console", () => { if (log.childElementCount === 0) { field.value = "ui skins"; press(field, "Enter"); } return log.childElementCount > 0; });
await until("the view", () => !WITH.scene || $("fps").textContent === "refined"); await sleep(400);
const seenWhy = new Set(), said = {};
for (const before of WITH.before) {
  for (const { id, title, line: written } of WITH.actions) {
    for (const line of before) await run(line);
    const it = await row(title);
    let answer = await run(it.line);
    // What an earlier line left on its way (a surface made again) came during the picture: it says to ask for it again.
    for (let k = 0; k < 3 && answer.text.includes("run png again"); k++) { await sleep(500); answer = await run(it.line); }
    if (WITH.unknown.some((words) => answer.text.includes(words))) continue;
    const nothing = /(^|\D)0 atoms/.test(answer.text);
    must(`${id} (${it.line}) after ${before.join(", ")}: ${it.grey ? "greyed" : "offered"}, and it answers`, it.grey === (answer.refused || nothing), [it.note, answer.text]);
    if (it.grey) { must(`${id}: greyed, and does not say why`, WITH.why.includes(it.note), it.note); seenWhy.add(it.note); said[it.note] ??= { title, line: it.line, colour: it.colour }; }
  }
}
// One greyed: a click and Enter do nothing, and it looks so.
const [note, grey] = Object.entries(said)[0];
for (const line of WITH.before.at(-1)) await run(line);
const free = await row("Look: studio");
must("greyed, it looks like the others", grey.colour !== free.colour, [grey.colour, free.colour]);
for (const line of WITH.before[0]) await run(line);
const still = log.childElementCount;
await row(grey.title, async (li) => {
  li.click(); await sleep(150);
  must("greyed, a click runs it or closes the list", !$("palette").hidden && log.childElementCount === still, $("palette").hidden);
  find.focus(); press(find, "Enter"); await sleep(150);
  must("greyed, Enter runs it or closes the list", !$("palette").hidden && log.childElementCount === still, $("palette").hidden);
});
// What is on.
const titleOf = Object.fromEntries(WITH.actions.map((a) => [a.id, a.title]));
for (const [id, on, off] of WITH.on) {
  for (const line of WITH.before.at(-1)) await run(line);
  const done = await run(on), yes = await row(titleOf[id]), undone = await run(off), no = await row(titleOf[id]);
  must(`${id}: '${on}' run, it is not marked as on, or after '${off}' it still is`, yes.note === "on" && no.note !== "on", [done, yes.note, undone, no.note]);
}
// The same from outside.
for (const line of WITH.before[0]) await run(line);
const told = await run(`actions ${grey.line}`);
must("the command `actions` does not say why", told.text.includes(`${grey.title}: ${grey.line} (${note})`), told.text);
seen({ wrong, why: [...seenWhy] });
"""


def check(gates) -> None:
    listed = subprocess.run([gates.node(), "--input-type=module", "-e", CATALOGUE, str(ROOT)], capture_output=True, text=True, timeout=60)
    if listed.returncode:
        fail(f"actions: the catalogue is not read: {listed.stderr[-600:]}")
    actions = json.loads(listed.stdout)
    names = [a.get("id") for a in actions]
    if not all(names) or len(set(names)) != len(names):
        fail(f"actions: every action has a name of its own: {sorted(str(n) for n in names if not n or names.count(n) > 1)[:8]}")
    actions = [a for a in actions if not a["asks"]]
    folder = Path(tempfile.mkdtemp(prefix="vitrall-actions-"))
    try:
        atoms = _atoms(AMBER / "ff19sb.parm7")
        write_trajectory(folder / "md.nc", [[(1.4 * (i % 9) + 0.1 * k, 1.4 * (i // 9 % 9), 1.4 * (i // 81)) for i in range(atoms)] for k in range(5)],
                         range(5), box=(40.0, 40.0, 40.0, 90.0, 90.0, 90.0))
        clean = ["reset", "surface off", "align off", "center off", "wrap off"]
        views = {
            "nothing open": ([], {"scene": False, "before": [["pick none"]], "on": []}),
            "a structure, nothing selected": (["--structure", f"s={PDB / '3PTB.pdb'}"], {"scene": True, "before": [["pick none", "surface off"]], "on": []}),
            "a structure, a ligand selected": (["--structure", f"s={PDB / '3PTB.pdb'}"], {"scene": True, "before": [["select resn BEN", "surface off"]], "on": ON}),
            "a trajectory": (["--trajectory", f"t={AMBER / 'ff19sb.parm7'},{folder / 'md.nc'}"],
                             {"scene": True, "before": [["select resi 2", *clean]], "on": ON_FRAMES}),
            "docked poses": (["--poses", f"p={POSES / '3PTB_receptor.pdbqt'},{POSES / 'benzamidine_vina_out.pdbqt'}"],
                             {"scene": True, "before": [["select ligand"]], "on": []}),
        }

        def one(name: str) -> dict:
            options, given = views[name]
            server = gates.Server("--results", str(folder / name.replace(" ", "-").replace(",", "")), *options)
            try:
                return drive(gates, server, f"const WITH = {json.dumps({**given, 'actions': actions, 'why': sorted(WHY), 'unknown': UNKNOWN})};\n{PAGE}", seconds=100)
            finally:
                server.close()

        with ThreadPoolExecutor(3) as pool:
            got = dict(zip(views, pool.map(one, views)))
        for name, each in got.items():
            if each["wrong"]:
                fail(f"actions: with {name}, {len(each['wrong'])} things are not as they should be:\n  " + "\n  ".join(each["wrong"]))
        why = {w for each in got.values() for w in each["why"]}
        print(f"actions: {len(actions)} actions in {len(views)} views: those greyed are those refused; reasons seen: {', '.join(sorted(why))}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _atoms(topology: Path) -> int:
    """How many atoms an Amber topology has: the first of its POINTERS."""
    lines = topology.read_text().splitlines()
    return int(lines[lines.index(next(line for line in lines if line.startswith("%FLAG POINTERS"))) + 2].split()[0])
