// The left panel's Objects (ui/objects_list.ts): the rows of its menus with their reasons, pure; then its rows on a stand-in
// for the page: what they say, the lines they send, the colours they follow and the focus they keep.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { Session } from "../src/session/session.ts";
import { addRows, mountObjectsList, objectRows, objectSelection, selectedText } from "../src/ui/objects_list.ts";
import { Fake, fakePage } from "./fake_page.ts";

const CATEGORIES = ["protein", "nucleic", "ligand"];
const RED = 0xff0000ff, BLUE = 0xffff0000;
const [red, blue] = ["rgb(255, 0, 0)", "rgb(0, 0, 255)"];

/** A scene of an atom of each of these categories. */
function scene(name: string, ...categories: string[]): Scene {
  const n = categories.length;
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: n, bounds: [[0, 0, 0], [n, 1, 1]],
      box: null, categories: CATEGORIES, names: { atoms: ["X"], residues: ["X"], chains: [""] }, arrays: {} },
    positions: new Float32Array(3 * n), elements: new Uint8Array(n).fill(6), radii: new Float32Array(n).fill(1.7),
    categories: Uint8Array.from(categories, (c) => CATEGORIES.indexOf(c)), residueIndex: Uint32Array.from({ length: n }, (_, i) => i),
    bonds: new Uint32Array(0), atomNames: new Uint16Array(n), residueNames: new Uint16Array(n), residueChains: new Uint16Array(n),
    residueNumbers: new Int32Array(n) }, name);
}

/** A session with these objects open, the first opened, each [scene, kind]. */
function opened(objects: [Scene, string?][]): Session {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  objects.forEach(([scene, kind = "structure"], k) => {
    const part = { name: scene.header.objects![0], kind, scene };
    if (k) session.add(part);
    else session.install(scene, [], [part]);
  });
  return session;
}

/** What choosing in the menus does, written down. */
function acts() {
  const done: string[] = [];
  return { done, dispatch: (line: string) => { done.push(line); }, chooseFile: () => { done.push("files"); },
    start: (line: string, part: string) => { done.push(`${line} [${part}]`); } };
}

/** The menu of object k: its words and, at the end, the line or, in brackets, the reason. */
const menuOf = (session: Session, k: number) => objectRows(session.objects, k, "SEL", acts())
  .map(({ words, end, why }) => [words, why ? `(${why})` : end]);

test("an object alone: its menu acts on all, and greys what needs another", () => {
  const session = opened([[scene("mio", "protein")]]);
  assert.equal(objectSelection(session.objects, 0, session.installed!), "all");
  assert.deepEqual(menuOf(session, 0), [["Select its atoms", "select SEL"], ["Zoom to it", "zoom SEL"],
    ["Superpose on another", "(it is the first)"], ["Rename…", "rename mio, name"], ["Close", "(it is the only one)"]]);
});

test("a row but the first is laid on it when both hold protein, or both nucleic acid, and neither is a calculation", () => {
  const session = opened([[scene("mio", "protein", "ligand")], [scene("4G73", "ligand", "protein")], [scene("dna", "nucleic")],
    [scene("lig", "ligand")], [scene("both", "nucleic", "protein"), "trajectory"]]);
  const superpose = (s: Session) => s.objects.map((_, k) => menuOf(s, k)[2]);
  assert.deepEqual(superpose(session), [["Superpose on another", "(it is the first)"],
    ["Superpose on mio", "superpose 4G73 on mio"], ["Superpose on mio", "(nothing to match)"],
    ["Superpose on mio", "(nothing to match)"], ["Superpose on mio", "superpose both on mio"]]);
  assert.deepEqual(menuOf(session, 0)[4], ["Close", "close mio"]);
  session.rename("mio", "ref");
  assert.deepEqual(superpose(session)[1], ["Superpose on ref", "superpose 4G73 on ref"]);
  const beside = opened([[scene("benzene", "protein"), "orbital"], [scene("mio", "protein")]]);
  assert.deepEqual(superpose(beside)[1], ["Superpose on benzene", "(nothing to match)"]);
});

test("Rename… starts its line in the console, the name to write chosen; the others send theirs", () => {
  const session = opened([[scene("mio", "protein")], [scene("4G73", "protein")]]), act = acts();
  for (const { run } of objectRows(session.objects, 1, "object 4G73", act)) run(false);
  assert.deepEqual(act.done, ["select object 4G73", "zoom object 4G73", "superpose 4G73 on mio", "rename 4G73, name [name]", "close 4G73"]);
});

test("a name that no selection can write is selected through an atom of the object", () => {
  const session = opened([[scene("mio", "protein", "ligand")], [scene("OR", "protein")]]);
  assert.deepEqual(session.objects.map((_, k) => objectSelection(session.objects, k, session.installed!)),
    ["object mio", "byobject index 2"]);
});

const LISTED = [{ name: "a", kind: "structure" }, { name: "md", kind: "trajectory" }, { name: "dock", kind: "poses" },
  { name: "b", kind: "structure" }, { name: "homo", kind: "orbital" }];

test("+ Add lists the structures and the runs not open, no run beside one, then a file and a PDB code", (t) => {
  fakePage(t, []); // on Linux, whatever this computer is
  const act = acts();
  const said = (objects: { name: string; kind: string }[]) => addRows(LISTED, objects, act).map((r) => [r.words, r.why ?? r.end]);
  const last = [["A file…", "Ctrl+O"], ["A PDB code…", "add 1ABC"]];
  assert.deepEqual(said([{ name: "a", kind: "structure" }]), [["md", "add md"], ["b", "add b"], ...last]);
  assert.deepEqual(said([{ name: "other", kind: "trajectory" }]), [["a", "add a"], ["b", "add b"], ...last]);
  assert.deepEqual(said([]), [["a", "add a"], ["md", "add md"], ["b", "add b"], ...last]);
  // Beside orbitals nothing can be added: a file opens in their place.
  assert.deepEqual(said([{ name: "homo", kind: "orbital" }]), [["a", "not beside orbitals"], ["md", "not beside orbitals"],
    ["b", "not beside orbitals"], ["A file…", "Ctrl+O"], ["A PDB code…", "not beside orbitals"]]);
  for (const { run } of addRows(LISTED, [{ name: "a", kind: "structure" }, { name: "x", kind: "trajectory" }], act)) run(false);
  assert.deepEqual(act.done, ["add b", "files", "add 1ABC [1ABC]"]);
  Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true });
  assert.deepEqual(said([]).at(-2), ["A file…", "⌘O"]);
});

test("+ Add leaves out a scene open under the name it is given, its own naming no object", () => {
  const scenes = ["OF", "b"].map((name) => ({ name, kind: "structure" }));
  const words = (name: string) => addRows(scenes, [{ name, kind: "structure" }], acts()).map((r) => r.words).slice(0, -2);
  assert.deepEqual([words("OF-1"), words("x")], [["b"], ["OF", "b"]]);
});

test("how many atoms are selected: whole under 10000, in thousands from there, nothing for none", () => {
  assert.deepEqual([0, 1, 9999, 10000, 364837].map(selectedText), ["", "1", "9999", "10k", "365k"]);
});

/** The rows on a page, of a session with these objects, and the colours of its atoms in the buffer. */
function mounted(t: TestContext, objects: [Scene, string?][]) {
  const page = fakePage(t, ["add-object", "objects", "objects-none"]), session = opened(objects), act = acts(), reads = { colours: 0 };
  const buffer = { colors: Uint32Array.from({ length: session.installed!.header.atoms }, () => RED) as Uint32Array | null };
  const showGlass = mountObjectsList({ session, scenes: () => LISTED, ...act,
    colours: () => { reads.colours++; return buffer.colors; } });
  const items = () => page.element("objects").children;
  const part = (k: number, className: string) => items()[k].all().find((one) => one.className === className)!;
  const says = (k: number) => items()[k].children.slice(2, 5).map((one) => one.textContent);
  const panes = () => items().map((_, k) => (part(k, "object-glass").hidden ? [] : part(k, "object-glass").children
    .map((one) => one.style.background)));
  return { ...page, session, act, buffer, showGlass, items, part, says, panes };
}

test("a row for one object too: the box, the glass, the name, the count, what it is, its menu, in this order", (t) => {
  const { items, says, part, session, act, click, rows } = mounted(t, [[scene("mio", "protein", "ligand")]]);
  assert.deepEqual(items().map((item) => [item.dataset.object, item.children.map((one) => one.className)]), [["mio",
    ["object-visible", "object-glass", "object-name", "object-selected", "object-info", "object-more"]]]);
  assert.deepEqual([says(0), part(0, "object-visible").checked, part(0, "object-more").textContent], [["mio", "", ""], true, "···"]);
  assert.equal(part(0, "object-name").title, "Select mio: structure, 2 atoms · select all");
  click(part(0, "object-name"));
  part(0, "object-visible").checked = false;
  part(0, "object-visible").onchange!();
  assert.deepEqual(act.done, ["select all", "object mio off"]);
  session.setSelection({ scene: session.installed!, mask: Uint8Array.of(0, 1), atoms: 1, residues: 1, text: "ligand" });
  assert.deepEqual([says(0), part(0, "object-selected").title], [["mio", "1", ""], "1 atom selected"]);
  session.clearSelection();
  assert.deepEqual(says(0), ["mio", "", ""]);
  click(part(0, "object-more"));
  assert.deepEqual(rows().map(([words]) => words), ["Select its atoms", "Zoom to it", "Superpose on another", "Rename…", "Close"]);
});

test("the list says None open while it is empty, and only then", (t) => {
  assert.equal(mounted(t, [[scene("mio", "protein")]]).element("objects-none").hidden, true);
  const page = fakePage(t, ["add-object", "objects", "objects-none"]), session = opened([]);
  mountObjectsList({ session, scenes: () => LISTED, ...acts(), colours: () => null });
  assert.equal(page.element("objects-none").hidden, false);
  const first = scene("mio", "protein");
  session.install(first, [], [{ name: "mio", kind: "structure", scene: first }]);
  assert.equal(page.element("objects-none").hidden, true);
});

test("what an object is, when it is no structure, or what it was laid on; each counts its own atoms selected", (t) => {
  const { session, says, part } = mounted(t, [[scene("mio", "protein")], [scene("md", "protein"), "trajectory"],
    [scene("dock", "protein"), "poses"], [scene("dock-2", "ligand"), "pose"], [scene("4G73", "protein", "ligand")]]);
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => says(k)[2]), ["", "run", "docking", "pose", ""]);
  const [first, , , , last] = session.objects;
  session.setPlaces(new Map([[last.id, { translation: [1, 0, 0], rotation: [0, 0, 0, 1], laid: { on: first.id } }]]));
  assert.equal(says(4)[2], "on mio");
  assert.equal(part(4, "object-name").title, "Select 4G73: structure, 2 atoms · select object 4G73");
  session.setSelection({ scene: session.installed!, mask: Uint8Array.of(1, 0, 0, 0, 1, 1), atoms: 3, residues: 3, text: "x" });
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => says(k)[1]), ["1", "", "", "", "2"]);
});

test("of a file of several models, the row says which this is in the place of its kind, but for what it is laid on; a copy's does not", (t) => {
  const cage = scene("cage", "protein"), dock = scene("dock", "protein");
  cage.header.models = 38;
  dock.header.models = 2;
  const { session, says, part, items } = mounted(t, [[cage], [scene("mio", "protein")], [dock, "poses"]]);
  assert.deepEqual([0, 1, 2].map((k) => says(k)[2]), ["model 1 of 38", "", "model 1 of 2"]);
  assert.equal(part(0, "object-info").title, "model 1 of 38");
  // It has a line of its own under the row's, out of the way of the name and the count, in the same order in the page.
  const under = () => items().map((item, k) => [part(k, "object-info").style.position ?? "", item.style.paddingBottom ?? ""]);
  assert.deepEqual(under(), [["absolute", "16px"], ["", ""], ["absolute", "16px"]]);
  assert.deepEqual(items()[0].children.map((one) => one.className), items()[1].children.map((one) => one.className));
  const [first, second] = session.objects;
  session.setPlaces(new Map([[first.id, { translation: [1, 0, 0], rotation: [0, 0, 0, 1], laid: { on: second.id } }]]));
  assert.deepEqual([0, 1, 2].map((k) => says(k)[2]), ["on mio", "", "model 1 of 2"]);
  assert.deepEqual(under(), [["", ""], ["", ""], ["absolute", "16px"]]);
  // Copied from the scene shown, whose header is the first object's.
  session.copy("part", Uint8Array.of(0, 1, 0), { text: "object mio", before: [], context: [] });
  assert.equal(session.objects[3].scene.header.models, 38);
  assert.equal(says(3)[2], "");
});

test("the glass follows the buffer: other colours drawn, others shown; none known, none shown", (t) => {
  const { session, buffer, showGlass, panes, part } = mounted(t, [[scene("mio", "protein", "ligand")]]);
  assert.deepEqual(panes(), [[red]]);
  const before = part(0, "object-glass").children[0];
  showGlass();
  assert.equal(part(0, "object-glass").children[0], before, "made again with nothing changed");
  buffer.colors = Uint32Array.of(BLUE, RED);
  assert.deepEqual(panes(), [[red]]);
  showGlass();
  assert.deepEqual(panes(), [[blue, red]]);
  // An object added: the buffer is still of the atoms before, then of all.
  session.add({ name: "4G73", kind: "structure", scene: scene("4G73", "protein") });
  assert.deepEqual(panes(), [[], []]);
  buffer.colors = Uint32Array.of(BLUE, BLUE, RED);
  showGlass();
  assert.deepEqual(panes(), [[blue], [red]]);
  buffer.colors = null;
  showGlass();
  assert.deepEqual(panes(), [[], []]);
});

test("rows made again keep the focus on the same control of the same object, and close the menu that hung from one", (t) => {
  const { session, part, menu, click } = mounted(t, [[scene("mio", "protein")], [scene("4G73", "protein")]]);
  part(1, "object-visible").focus();
  session.setVisible("4G73", false);
  assert.deepEqual([Fake.focused === part(1, "object-visible"), part(1, "object-visible").checked], [true, false]);
  session.rename("4G73", "ref");
  assert.equal(Fake.focused, part(1, "object-visible"));
  click(part(1, "object-more"));
  assert.ok(menu());
  session.remove("mio");
  assert.deepEqual([menu(), Fake.focused === part(0, "object-more")], [null, true]);
});

test("+ Add lists what there is as it opens, and closes as the objects change", (t) => {
  const { session, element, menu, click, rows, row, act } = mounted(t, [[scene("a", "protein")]]);
  click(element("add-object"));
  assert.deepEqual(rows(), [["md", "add md"], ["b", "add b"], ["A file…", "Ctrl+O"], ["A PDB code…", "add 1ABC"]]);
  click(row("b"));
  assert.deepEqual(act.done, ["add b"]);
  // Open again as the run asked for before comes: no longer to be added, nor another beside it.
  click(element("add-object"));
  session.add({ name: "md", kind: "trajectory", scene: scene("md", "protein") });
  assert.deepEqual([menu(), Fake.focused === element("add-object")], [null, true]);
  click(element("add-object"));
  assert.deepEqual(rows().map(([words]) => words), ["b", "A file…", "A PDB code…"]);
});
