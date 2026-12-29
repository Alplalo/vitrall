import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { composeScenes } from "../src/core/objects.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session, type SessionRule } from "../src/session/session.ts";
import { colorLine, colorTitle, describeSetting as describe, draggedLabel, dropLine, keyLine, labelTitle, onBoxLine,
  onBoxTitle, opacityLine, opacityTitle, representationLine, representationTitle, editText, mountRulesList, rewriteLine,
  rowWords, ruleRow, sendText } from "../src/ui/rules_list.ts";

const some = new Uint8Array([0, 1, 1]);
const none = new Uint8Array([0, 0, 0]);
const hide: SessionRule = { kind: "show", value: false, text: "protein", mask: some };
const red: SessionRule = { kind: "color", value: [255, 0, 0], text: "ligand", mask: some };
const licorice: SessionRule = { kind: "representation", value: "licorice", text: "ligand", mask: some };

test("settings are named as the rules list names them", () => {
  assert.equal(describe({ kind: "show", value: false }), "hide");
  assert.equal(describe({ kind: "show", value: true }), "show");
  assert.equal(describe({ kind: "representation", value: "ballstick" }), "ball & stick");
  assert.equal(describe({ kind: "color", value: [240, 150, 44] }), "colour #f0962c");
  assert.equal(describe({ kind: "scheme", value: "chain" }), "colour chain");
  assert.equal(describe({ kind: "cartoon", value: false }), "cartoon off");
});

test("a show or hide rule's row: its label and on, no swatch, no menu", () => {
  const row = ruleRow(hide, 1, describe);
  assert.equal(row.n, 1);
  assert.equal(row.label, "hide · protein");
  assert.equal(row.on, true);
  assert.equal(row.color, null);
  assert.equal(row.representation, null);
  assert.equal(row.why, null);
  assert.equal(row.rewrite, "rule 1 = hide protein");
  assert.equal(ruleRow({ ...hide, off: true }, 1, describe).on, false);
});

test("a colour rule's row has its colour, a representation rule's its representation", () => {
  const colour = ruleRow(red, 2, describe);
  assert.equal(colour.label, "colour #ff0000 · ligand");
  assert.equal(colour.color, "#ff0000");
  assert.equal(colour.representation, null);
  assert.equal(colour.rewrite, "rule 2 = color #ff0000, ligand");
  const drawn = ruleRow(licorice, 3, describe);
  assert.equal(drawn.label, "licorice · ligand");
  assert.equal(drawn.representation, "licorice");
  assert.equal(drawn.color, null);
  assert.equal(drawn.rewrite, "rule 3 = draw licorice, ligand");
  assert.equal(ruleRow({ kind: "scheme", value: "chain", text: "resn BEN", mask: some }, 1, describe).rewrite,
    "rule 1 = color chain, resn BEN");
});

test("the swatch and the menu are disabled, titled why, for a rule fixed at a frame or on no atoms", () => {
  const fixed = ruleRow({ ...red, text: "within 5 of resn UNL", frame: 3 }, 2, describe);
  assert.equal(fixed.label, "colour #ff0000 · within 5 of resn UNL · at frame 3");
  assert.equal(fixed.why, "rule 2 is fixed at frame 3: rewrite it in the console");
  assert.equal(colorTitle(fixed), "rule 2 is fixed at frame 3: rewrite it in the console");
  const empty = ruleRow({ ...licorice, mask: none }, 4, describe);
  assert.equal(empty.why, "rule 4 selects no atoms now");
  assert.equal(representationTitle(empty), "rule 4 selects no atoms now");
  // Fixed at a frame comes first; an off rule is not disabled for being off.
  assert.equal(ruleRow({ ...red, mask: none, frame: 2 }, 1, describe).why,
    "rule 1 is fixed at frame 2: rewrite it in the console");
  assert.equal(ruleRow({ ...red, off: true }, 1, describe).why, null);
});

test("a colour or scheme rule on one part is named with the part first, and its lines keep the part", () => {
  assert.equal(describe({ kind: "color", value: [240, 150, 44], part: "cartoon" }), "cartoon colour #f0962c");
  assert.equal(describe({ kind: "scheme", value: "element", part: "atoms" }), "atoms colour element");
  assert.equal(describe({ kind: "color", value: [255, 0, 255], part: "surface" }), "surface colour #ff00ff");
  const ribbon: SessionRule = { ...red, part: "cartoon" };
  const row = ruleRow(ribbon, 2, describe);
  assert.equal(row.label, "cartoon colour #ff0000 · ligand");
  assert.equal(row.color, "#ff0000");
  assert.equal(row.part, "cartoon");
  assert.equal(row.rewrite, "rule 2 = color #ff0000, ligand, cartoon");
  assert.equal(colorLine(2, "#00FF00", "ligand", "cartoon"), "rule 2 = color #00ff00, ligand, cartoon");
  assert.equal(colorTitle(row), "Change rule 2's colour · rule 2 = color #ff0000, ligand, cartoon");
  assert.equal(ruleRow(red, 1, describe).part, null);
  const scheme: SessionRule = { kind: "scheme", value: "chain", part: "surface", text: "protein", mask: some };
  assert.equal(ruleRow(scheme, 1, describe).rewrite, "rule 1 = color chain, protein, surface");
  assert.equal(ruleRow(scheme, 1, describe).part, null);
});

test("the box sends `rule N off` or `rule N on`, titled with the line it would send", () => {
  assert.equal(onBoxLine(1, false), "rule 1 off");
  assert.equal(onBoxLine(1, true), "rule 1 on");
  assert.equal(onBoxTitle(2, true), "Turn rule 2 off · rule 2 off");
  assert.equal(onBoxTitle(2, false), "Turn rule 2 on · rule 2 on");
});

test("the swatch and the menu replace their rule in its place, on the rule's text", () => {
  assert.equal(colorLine(2, "#00FF00", "ligand"), "rule 2 = color #00ff00, ligand");
  assert.equal(colorTitle(ruleRow(red, 2, describe)), "Change rule 2's colour · rule 2 = color #ff0000, ligand");
  assert.equal(representationLine(3, "ballstick", "ligand"), "rule 3 = draw ballstick, ligand");
  assert.equal(representationTitle(ruleRow(licorice, 3, describe)),
    "Change rule 3's representation · rule 3 = draw licorice, ligand");
});

test("an opacity rule's row has its percent and part; its range replaces it in its place, keeping the part", () => {
  const glass: SessionRule = { kind: "opacity", value: 0.4, part: "atoms", text: "ligand", mask: some };
  const row = ruleRow(glass, 1, describe);
  assert.equal(row.label, "atoms opacity 40% · ligand");
  assert.equal(row.opacity, 40);
  assert.equal(row.part, "atoms");
  assert.equal(row.color, null);
  assert.equal(row.representation, null);
  assert.equal(row.why, null);
  assert.equal(row.rewrite, "rule 1 = opacity 40, ligand, atoms");
  assert.equal(opacityLine(1, 25, "ligand", "atoms"), "rule 1 = opacity 25, ligand, atoms");
  assert.equal(opacityLine(2, 50, "all"), "rule 2 = opacity 50, all");
  assert.equal(opacityTitle(row), "Change rule 1's opacity · rule 1 = opacity 40, ligand, atoms");
  const whole = ruleRow({ kind: "opacity", value: 0.5, text: "all", mask: some }, 2, describe);
  assert.equal(whole.label, "opacity 50% · all");
  assert.equal(whole.opacity, 50);
  assert.equal(whole.part, null);
  assert.equal(opacityTitle(whole), "Change rule 2's opacity · rule 2 = opacity 50, all");
  assert.equal(ruleRow(red, 1, describe).opacity, null);
  // Disabled, titled why, as the swatch: fixed at a frame, or on no atoms now.
  const fixed = ruleRow({ ...glass, frame: 3 }, 1, describe);
  assert.equal(opacityTitle(fixed), "rule 1 is fixed at frame 3: rewrite it in the console");
  assert.equal(opacityTitle(ruleRow({ ...glass, mask: none }, 4, describe)), "rule 4 selects no atoms now");
  // Its label's title has its full text after what a click does; another rule's, what a click does only.
  assert.equal(labelTitle(row), "Rewrite rule 1 in the console · atoms opacity 40% · ligand");
  assert.equal(labelTitle(whole), "Rewrite rule 2 in the console · opacity 50% · all");
  assert.equal(labelTitle(ruleRow(red, 3, describe)), "Rewrite rule 3 in the console");
});

test("while its range is dragged, an opacity rule's label shows the percent it would have", () => {
  const glass: SessionRule = { kind: "opacity", value: 0.4, part: "atoms", text: "ligand", mask: some };
  assert.equal(draggedLabel(glass, 30), "atoms opacity 30% · ligand");
  assert.equal(draggedLabel(glass, 30), ruleRow({ ...glass, value: 0.3 }, 1, describe).label, "the label at release");
  assert.equal(draggedLabel({ kind: "opacity", value: 0.5, text: "all", mask: some }, 5), "opacity 5% · all");
  assert.equal(draggedLabel({ ...glass, frame: 3 }, 100), "atoms opacity 100% · ligand · at frame 3");
  assert.equal(draggedLabel(red, 30), null);
  assert.equal(draggedLabel(hide, 30), null);
});

test("the label rewrites the rule's session line; a drop moves a row; Alt+↑ and Alt+↓ move it one place", () => {
  assert.equal(rewriteLine(2, hide), "rule 2 = hide protein");
  assert.equal(rewriteLine(1, { kind: "cartoon", value: true, text: "resi 40-60", mask: some }),
    "rule 1 = show cartoon, resi 40-60");
  assert.equal(dropLine(3, 1), "rule 3 to 1");
  assert.equal(dropLine(1, 3), "rule 1 to 3");
  assert.equal(dropLine(2, 2), null);
  assert.equal(keyLine(2, 3, "ArrowUp", true), "rule 2 up");
  assert.equal(keyLine(2, 3, "ArrowDown", true), "rule 2 down");
  assert.equal(keyLine(1, 3, "ArrowUp", true), null);
  assert.equal(keyLine(3, 3, "ArrowDown", true), null);
  assert.equal(keyLine(2, 3, "ArrowUp", false), null);
  assert.equal(keyLine(2, 3, " ", true), null);
});

/** A scene of n carbon atoms 1 Å apart, one residue each. */
function carbons(title: string, n: number, category = "protein"): Scene {
  return {
    header: {
      format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: n,
      bounds: [[0, 0, 0], [n - 1, 0, 0]], box: null, categories: [category],
      names: { atoms: ["C"], residues: ["RES"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(Array.from({ length: n }, (_, i) => [i, 0, 0]).flat()),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n),
    radii: new Float32Array(n).fill(1.7),
    residueIndex: new Uint32Array(Array.from({ length: n }, (_, i) => i)),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(n),
    residueChains: new Uint16Array(n),
    residueNumbers: new Int32Array(n).map((_, r) => r + 1),
  };
}

test("a swatch or menu edit keeps the rule's atoms: its text while it selects them, else their index ranges", () => {
  const one = carbons("one", 3);
  const both = composeScenes([{ name: "one", scene: one }, { name: "two", scene: carbons("two", 2) }]);
  const mask = (...bits: number[]) => Uint8Array.from(bits);
  // On the scene it was made on, the text selects the rule's atoms: the text itself.
  const all: SessionRule = { kind: "color", value: [255, 0, 0], text: "all", mask: mask(1, 1, 1) };
  assert.equal(editText(all, one), "all");
  assert.equal(editText(all, null), "all");
  // An object added: `all` would now take its atoms too; the edit names the rule's own.
  const carried: SessionRule = { ...all, mask: mask(1, 1, 1, 0, 0) };
  assert.equal(editText(carried, both), "(all) and object one");
  const row = ruleRow(carried, 1, describe, rowWords(carried, both));
  assert.equal(colorLine(row.n, "#00ff00", row.text), "rule 1 = color #00ff00, (all) and object one");
  assert.equal(row.rewrite, "rule 1 = color #ff0000, (all) and object one", "the console's rewrite names its atoms");
  assert.equal(row.label, "colour #ff0000 · (all) and object one", "the label names the rule's atoms");
  // An object closed: `index 4` selects nothing now, the rule still has its atom (index 1 since).
  const closed: SessionRule = { kind: "representation", value: "licorice", text: "index 4", mask: mask(0, 1, 0) };
  assert.equal(editText(closed, one), "index 1");
  const lost = ruleRow(closed, 2, describe, rowWords(closed, one));
  assert.equal(representationLine(2, "ballstick", lost.text), "rule 2 = draw ballstick, index 1");
  assert.equal(lost.label, "licorice · index 4 (its words name other atoms now)");
  assert.equal(lost.rewrite, "rule 2 = draw licorice, index 4", "what is said after its text is no part of its line");
  // One fixed at a frame says its frame alone; an opacity's label, dragged, says the words its row does.
  assert.equal(ruleRow({ ...closed, frame: 3 }, 2, describe, rowWords({ ...closed, frame: 3 }, one)).label,
    "licorice · index 4 · at frame 3");
  const glass: SessionRule = { ...carried, kind: "opacity", value: 0.4 };
  assert.equal(draggedLabel(glass, 30, rowWords(glass, both)), "opacity 30% · (all) and object one");
  // A text that no longer reads (an error) also gives the atoms.
  assert.equal(editText({ ...closed, text: "resn" }, one), "index 1");
});

test("the edit text is read on the positions now: a frame that moves atoms into a within changes it", () => {
  const scene = carbons("md", 2);
  scene.positions[3] = 6; // atom 1 starts 6 Å from atom 0
  const near: SessionRule = { kind: "color", value: [255, 0, 0], text: "within 4 of index 0",
    mask: Uint8Array.from([1, 0]) };
  assert.equal(editText(near, scene), "within 4 of index 0");
  scene.positions[3] = 3; // the same scene, its positions moved in place by a frame
  assert.equal(editText(near, scene), "index 0");
});

test("a swatch or menu line reads the rule numbered N as it is sent, not the rule its row was made with", () => {
  // A receptor of four atoms and a ligand of three; a rule on the ligand's atoms (4-6).
  const ligand = carbons("ligand", 3);
  const both = composeScenes([{ name: "receptor", scene: carbons("receptor", 4) }, { name: "ligand", scene: ligand }]);
  const made: SessionRule = { kind: "color", value: [255, 0, 0], text: "index 4-6",
    mask: Uint8Array.from([0, 0, 0, 0, 1, 1, 1]) };
  assert.equal(sendText([made], 1, both), "index 4-6");
  // The receptor closed: the rule is made anew, its atoms renumbered (0-2); its row looks the same, so it is kept.
  const now: SessionRule = { ...made, mask: Uint8Array.from([1, 1, 1]) };
  assert.equal(JSON.stringify(ruleRow(made, 1, describe)), JSON.stringify(ruleRow(now, 1, describe)));
  assert.equal(editText(made, ligand), "index 4-6", "the rule the row was made with names atoms gone");
  assert.equal(colorLine(1, "#00ff00", sendText([now], 1, ligand) ?? ""), "rule 1 = color #00ff00, index 0-2");
  assert.equal(representationLine(1, "ballstick", sendText([now], 1, ligand) ?? ""),
    "rule 1 = draw ballstick, index 0-2");
  // No rule numbered N now: no line.
  assert.equal(sendText([now], 2, ligand), null);
});

/** A stand-in for an element of the page, as much of one as the rules list uses. */
class FakeElement {
  children: FakeElement[] = [];
  readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => { this.classes.add(name); },
    remove: (name: string) => { this.classes.delete(name); },
    contains: (name: string) => this.classes.has(name),
  };
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Array<(e: unknown) => void>>();
  className = "";
  type = "";
  title = "";
  value = "";
  checked = false;
  disabled = false;
  draggable = false;
  hidden = false;
  textContent: string | null = "";
  onclick: ((e: unknown) => void) | null = null;
  onchange: ((e: unknown) => void) | null = null;
  oninput: ((e: unknown) => void) | null = null;
  onkeydown: ((e: unknown) => void) | null = null;
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  addEventListener(type: string, listener: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  append(...nodes: FakeElement[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeElement[]): void { this.children = nodes; }
  querySelector(): null { return null; }
  querySelectorAll(): FakeElement[] { return []; }
  contains(): boolean { return false; }
  focus(): void {}
  /** The element children with this class, at any depth. */
  find(name: string): FakeElement[] {
    return this.children.flatMap((child) => [...(child.className === name ? [child] : []), ...child.find(name)]);
  }
}

const saved = new Map<string, PropertyDescriptor | undefined>();
/** Replace the global `name` by `value` for the test, the original kept to restore. */
function stub(name: string, value: unknown): void {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

/** A page of stand-ins for the test's length: the element of each id, made when first asked for. */
function fakePage(): (id: string) => FakeElement {
  const elements = new Map<string, FakeElement>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id)!;
  };
  stub("document", { getElementById: element, createElement: () => new FakeElement(), activeElement: null,
    body: { dataset: {} } });
  stub("HTMLElement", FakeElement);
  return element;
}

/** Nothing to wait for: what would wait for its turn is run at once. */
const inTurn = () => null;

test("mounted, a rule on `object ref*`, another object renamed ref2: its row's title and the line it sends are the same",
  () => {
    const element = fakePage();
    const session = new Session({ ...DEFAULT_STYLE }, "studio");
    session.add({ name: "ref", kind: "structure", scene: carbons("ref", 2) });
    session.add({ name: "wt", kind: "structure", scene: carbons("wt", 3) });
    const dispatched: string[] = [];
    mountRulesList({ session, dispatch: (line) => dispatched.push(line), inTurn, front: () => null, onDispatch: () => {} });
    session.addRule({ kind: "color", value: [255, 0, 0] }, "object ref*", Uint8Array.from([1, 1, 0, 0, 0]));
    const swatch = () => element("style-rules").find("rule-color")[0];
    assert.equal(swatch().title, "Change rule 1's colour · rule 1 = color #ff0000, object ref*");
    session.rename("wt", "ref2");
    const line = "rule 1 = color #ff0000, object ref";
    assert.equal(element("style-rules").find("rule-label")[0].textContent, "colour #ff0000 · object ref");
    assert.equal(swatch().title, `Change rule 1's colour · ${line}`);
    swatch().onchange?.({});
    assert.deepEqual(dispatched, [line]);
  });

test("mounted, a rule whose words hold the name of a set defined since: its lines write its atoms, and are taken", () => {
  const element = fakePage();
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  session.install(carbons("one", 2));
  registerSelectionCommands(commands, { session, addRule: (setting, text, mask) => session.addRule(setting, text, mask),
    removeRule: () => {}, resetRules: () => {}, zoomTo: () => {}, drawnAtoms: () => new Float32Array(8).fill(1),
    describeSetting: describe });
  registerSetCommands(commands, { session });
  const run = (line: string) => assert.equal(commands.dispatch(line, "panel")?.ok, true, line);
  mountRulesList({ session, dispatch: run, inTurn, front: () => null, onDispatch: () => {} });
  run("color red, chain A B");
  const swatch = () => element("style-rules").find("rule-color")[0], title = "Change rule 1's colour · rule 1 = color";
  const { text, mask } = session.rules[0], red = swatch().value;
  assert.equal(swatch().title, `${title} ${red}, chain A B`);
  run("define b = index 0");
  assert.equal(swatch().title, `${title} ${red}, index 0-1`);
  assert.equal(element("style-rules").find("rule-label")[0].textContent, `colour ${red} · chain A B`);
  run("undefine b");
  assert.equal(swatch().title, `${title} ${red}, chain A B`);
  run("define B = index 0");
  assert.equal(text, "chain A B");
  swatch().value = "#112233";
  swatch().onchange?.({});
  assert.deepEqual([swatch().value, [...session.rules[0].mask], session.rules.length], ["#112233", [...mask], 1]);
});

test("mounted, a colour row kept across an object closed sends its line on the rule now, not the one it was made with",
  () => {
    const element = fakePage();
    const session = new Session({ ...DEFAULT_STYLE }, "studio");
    session.add({ name: "receptor", kind: "structure", scene: carbons("receptor", 4) });
    session.add({ name: "ligand", kind: "structure", scene: carbons("ligand", 3, "ligand") });
    const dispatched: string[] = [];
    mountRulesList({ session, dispatch: (line) => dispatched.push(line), inTurn, front: () => null, onDispatch: () => {} });
    session.addRule({ kind: "color", value: [255, 0, 0] }, "ligand", Uint8Array.from([0, 0, 0, 0, 1, 1, 1]));
    const [swatch] = element("style-rules").find("rule-color");
    assert.ok(swatch, "the colour rule's row has its swatch");
    assert.equal(swatch.title, "Change rule 1's colour · rule 1 = color #ff0000, ligand");
    // The receptor closed: the rule is carried (its atoms now 0-2), its row the same, so the swatch stays mounted.
    session.remove("receptor");
    assert.deepEqual(Array.from(session.rules[0].mask), [1, 1, 1]);
    assert.equal(element("style-rules").find("rule-color")[0], swatch, "the same swatch, kept");
    swatch.value = "#00ff00";
    swatch.onchange?.({});
    assert.deepEqual(dispatched, ["rule 1 = color #00ff00, ligand"]);
  });

test("mounted, an opacity row's label follows its range while dragged, no line sent; the line goes at release", () => {
  const element = fakePage();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.add({ name: "receptor", kind: "structure", scene: carbons("receptor", 4) });
  session.add({ name: "ligand", kind: "structure", scene: carbons("ligand", 3, "ligand") });
  const dispatched: string[] = [];
  mountRulesList({ session, dispatch: (line) => dispatched.push(line), inTurn, front: () => null, onDispatch: () => {} });
  session.addRule({ kind: "opacity", value: 0.25, part: "atoms" }, "ligand", Uint8Array.from([0, 0, 0, 0, 1, 1, 1]));
  const [range] = element("style-rules").find("rule-opacity");
  const [label] = element("style-rules").find("rule-label");
  assert.ok(range && label, "the opacity rule's row has its range and its label");
  assert.equal(label.textContent, "atoms opacity 25% · ligand");
  range.value = "30";
  range.oninput?.({});
  assert.equal(label.textContent, "atoms opacity 30% · ligand");
  assert.deepEqual(dispatched, [], "no line while dragged");
  range.onchange?.({});
  assert.deepEqual(dispatched, ["rule 1 = opacity 30, ligand, atoms"]);
});

test("mounted, a swatch, a menu and a range changed on a frame without its water read the scene once it is there", async () => {
  const element = fakePage();
  stub("Option", FakeElement);
  const text = "protein and not within 3 of water", mask = Uint8Array.from([1, 0, 0]);
  const scene = carbons("md", 3);
  scene.header.categories = ["protein", "water"];
  scene.categories[2] = 1;
  scene.positions.set([10, 0, 0, 11, 0, 0], 3); // atom 1 beside the water, atom 0 far from it
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), dispatched: string[] = [];
  session.install(scene);
  registerSelectionCommands(commands, { session, addRule: () => {}, removeRule: () => {}, resetRules: () => {},
    zoomTo: () => {}, drawnAtoms: () => new Float32Array(12).fill(1), describeSetting: () => "" });
  mountRulesList({ session, inTurn: (run) => commands.inTurn(run), front: () => null, onDispatch: () => {},
    dispatch: (line) => {
      dispatched.push(line);
      assert.equal(commands.dispatch(line, "panel")?.ok, true, line);
    } });
  session.addRule({ kind: "color", value: [255, 0, 0] }, text, mask);
  session.addRule({ kind: "representation", value: "licorice" }, text, mask);
  session.addRule({ kind: "opacity", value: 0.25 }, text, mask);
  const settles: ((e?: Error) => void)[] = [], tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  commands.waitFor(() => (Number.isNaN(scene.positions[6]) ? new Promise((resolve, reject) => {
    settles.push((e) => {
      if (e) return reject(e);
      scene.positions.set([11, 0, 0], 6);
      resolve();
    });
  }) : null), () => scene);
  const control = (name: string) => element("style-rules").find(name)[0];
  const change = (name: string, value: string) => {
    control(name).value = value;
    control(name).onchange?.({});
  };
  scene.positions.fill(NaN, 6); // the text would select atom 1 too: not the rules' atoms
  change("rule-color", "#00ff00");
  change("rule-representation", "ballstick");
  change("rule-opacity", "40");
  change("rule-color", "#0000ff"); // released again meanwhile: both run, in order
  assert.deepEqual(dispatched, []);
  settles[0]();
  await tick();
  assert.deepEqual(dispatched, [`rule 1 = color #00ff00, ${text}`, `rule 2 = draw ballstick, ${text}`,
    `rule 3 = opacity 40, ${text}`, `rule 1 = color #0000ff, ${text}`]);
  assert.deepEqual(session.rules.map((rule) => [rule.text, [...rule.mask]]), [0, 1, 2].map(() => [text, [1, 0, 0]]));
  // The water does not come: no line, and each control shows its rule again.
  scene.positions.fill(NaN, 6);
  change("rule-color", "#123456");
  settles[1](new Error("offline"));
  await tick();
  assert.deepEqual([control("rule-color").value, dispatched.length], ["#0000ff", 4]);
});

test("mounted, a row is not draggable while a pointer is down on a control, again once it is up or cancelled; a drag " +
  "begun on a control is cancelled, by the rest of the row it moves the row", () => {
  const element = fakePage();
  const windowListeners = new Map<string, Set<() => void>>();
  stub("window", {
    addEventListener: (type: string, listener: () => void) => {
      windowListeners.set(type, (windowListeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener: (type: string, listener: () => void) => { windowListeners.get(type)?.delete(listener); },
  });
  const atWindow = (type: string) => { for (const listener of [...(windowListeners.get(type) ?? [])]) listener(); };
  const fire = (target: FakeElement, type: string, event: unknown) => {
    for (const listener of target.listeners.get(type) ?? []) listener(event);
  };
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.add({ name: "receptor", kind: "structure", scene: carbons("receptor", 4) });
  session.add({ name: "ligand", kind: "structure", scene: carbons("ligand", 3, "ligand") });
  const dispatched: string[] = [];
  mountRulesList({ session, dispatch: (line) => dispatched.push(line), inTurn, front: () => null, onDispatch: () => {} });
  const mask = Uint8Array.from([0, 0, 0, 0, 1, 1, 1]);
  session.addRule({ kind: "opacity", value: 0.25, part: "atoms" }, "ligand", mask);
  session.addRule({ kind: "color", value: [255, 0, 0] }, "ligand", mask);
  const [first, second] = element("style-rules").children;
  assert.ok(first && second);
  const [range] = first.find("rule-opacity");
  assert.equal(first.draggable, true);
  fire(range, "pointerdown", {});
  assert.equal(first.draggable, false, "pressed on its range");
  assert.equal(second.draggable, true, "the other row stays draggable");
  atWindow("pointerup");
  assert.equal(first.draggable, true, "released anywhere");
  assert.equal(windowListeners.get("pointerup")?.size, 0);
  assert.equal(windowListeners.get("pointercancel")?.size, 0);
  // Every control: the on box, the range, the ×; the swatch of a colour row.
  for (const [row, name] of [[first, "rule-on"], [first, "rule-opacity"], [first, "remove-rule"],
    [second, "rule-color"], [second, "rule-on"]] as const) {
    fire(row.find(name)[0], "pointerdown", {});
    assert.equal(row.draggable, false, name);
    atWindow("pointercancel");
    assert.equal(row.draggable, true, name);
  }
  // Its label is no control: pressed on it, the row stays draggable.
  fire(first.find("rule-label")[0], "pointerdown", {});
  assert.equal(first.draggable, true);
  // A dragstart begun on the range is cancelled: dropped on row 2, nothing is sent.
  let cancelled = false;
  fire(first, "dragstart", { target: range, preventDefault: () => { cancelled = true; }, dataTransfer: null });
  assert.equal(cancelled, true);
  fire(second, "drop", { preventDefault: () => {} });
  assert.deepEqual(dispatched, []);
  // Begun on its label (the rest of the row), it moves the row.
  fire(first, "dragstart", { target: first.find("rule-label")[0], preventDefault: () => assert.fail("cancelled"),
    dataTransfer: null });
  fire(second, "drop", { preventDefault: () => {} });
  assert.deepEqual(dispatched, ["rule 1 to 2"]);
});
