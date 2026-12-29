import assert from "node:assert/strict";
import { test } from "node:test";
import { type Modifiers, NO_MODIFIERS } from "../src/core/figure.ts";
import { ownBlock } from "../src/core/layout.ts";
import { composeScenes, nameObject, subScene } from "../src/core/objects.ts";
import { DEFAULT_STYLE, type Rule, type Style } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";
import { type ObjectPart, Session, type SessionEvent, type SessionSelection } from "../src/session/session.ts";

const EVENTS: SessionEvent[] = ["objects", "scene", "style", "look", "rules", "selection", "pick"];
const RECOMPOSED: SessionEvent[] = ["objects", "scene", "pick", "selection", "rules"];

/** The Session only keeps scenes by reference: a stand-in is enough. */
const sceneNamed = (title: string): Scene => ({ header: { title } }) as unknown as Scene;

/** A session with a log of every event it emits, in order. */
function logged(style: Style = { ...DEFAULT_STYLE }, look = "studio"): { session: Session; log: SessionEvent[] } {
  const session = new Session(style, look);
  const log: SessionEvent[] = [];
  for (const event of EVENTS) session.on(event, () => log.push(event));
  return { session, log };
}

const selectionOn = (scene: Scene, text = "protein"): SessionSelection =>
  ({ scene, mask: new Uint8Array([1, 0, 1]), atoms: 2, residues: 1, text });

/** Each object of the scene: its name, and its block's first atom and atom count. */
const placed = (scene: Scene) => (scene.header.objects ?? []).map((name, k) => {
  const block = scene.header.blocks?.[k];
  return [name, block?.start, block?.atoms];
});

test("a new session has the style and look given, and nothing installed, ruled, selected or picked", () => {
  const style = { ...DEFAULT_STYLE };
  const session = new Session(style, "studio");
  assert.equal(session.style, style);
  assert.equal(session.look, "studio");
  assert.equal(session.installed, null);
  assert.deepEqual(session.objects, []);
  assert.deepEqual(session.rules, []);
  assert.equal(session.selection, null);
  assert.equal(session.picked, null);
});

test("install sets the scene with no rules and clears the pick and the selection, emitting objects, scene, pick, selection, rules", () => {
  const { session, log } = logged();
  const before = sceneNamed("before");
  session.install(before);
  session.addRule({ kind: "show", value: false }, "water", new Uint8Array([1]));
  session.setSelection(selectionOn(before));
  session.setPick(2);
  log.length = 0;
  const scene = sceneNamed("next");
  const style = session.style;
  session.install(scene);
  assert.deepEqual(log, ["objects", "scene", "pick", "selection", "rules"]);
  assert.equal(session.installed, scene);
  assert.deepEqual(session.rules, []);
  assert.equal(session.picked, null);
  assert.equal(session.selection, null);
  assert.equal(session.style, style); // the style and the look stay
  assert.equal(session.look, "studio");
});

test("install with rules keeps the very array given", () => {
  const { session, log } = logged();
  const scene = sceneNamed("pose");
  const rules: Rule[] = [{ kind: "color", value: [240, 150, 44], text: "resn UNL", mask: new Uint8Array([0, 1]) }];
  session.install(scene, rules);
  assert.deepEqual(log, ["objects", "scene", "pick", "selection", "rules"]);
  assert.equal(session.rules, rules);
  assert.equal(session.installed, scene);
});

test("the state is already changed when the listeners are called", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sceneNamed("a");
  const seen: unknown[] = [];
  session.on("scene", () => seen.push(session.installed));
  session.on("pick", () => seen.push(session.picked));
  session.on("selection", () => seen.push(session.selection));
  session.on("rules", () => seen.push(session.rules.length));
  session.install(scene);
  assert.deepEqual(seen, [scene, null, null, 0]);
});

test("setStyle keeps the very object given and emits style, even when it is the same", () => {
  const { session, log } = logged();
  const style: Style = { ...DEFAULT_STYLE, representation: "licorice" };
  session.setStyle(style);
  assert.equal(session.style, style);
  session.setStyle(style);
  assert.equal(session.style, style);
  assert.deepEqual(log, ["style", "style"]);
});

test("setLook sets the look by name and emits look, even when it is the same", () => {
  const { session, log } = logged();
  session.setLook("paper");
  assert.equal(session.look, "paper");
  session.setLook("paper");
  assert.deepEqual(log, ["look", "look"]);
});

test("setModifiers keeps the very object given and emits look; the modifiers stay when the look or the scene changes", () => {
  const { session, log } = logged();
  assert.equal(session.modifiers, NO_MODIFIERS);
  const modifiers: Modifiers = { background: [0, 0, 0], outline: false, shadows: null };
  session.setModifiers(modifiers);
  assert.equal(session.modifiers, modifiers);
  assert.deepEqual(log, ["look"]);
  session.setLook("swift");
  session.install(sceneNamed("a"));
  session.resetRules();
  assert.equal(session.modifiers, modifiers);
});

test("addRule appends a rule with its text and mask in a new array, and emits rules", () => {
  const { session, log } = logged();
  session.install(sceneNamed("a"));
  log.length = 0;
  const first = session.rules;
  const mask = new Uint8Array([1, 1, 0]);
  session.addRule({ kind: "show", value: false }, "water", mask);
  const second = session.rules;
  assert.notEqual(second, first);
  assert.deepEqual(first, []); // the array before is never changed
  assert.deepEqual(second, [{ kind: "show", value: false, text: "water", mask }]);
  assert.equal(second[0].mask, mask);
  session.addRule({ kind: "representation", value: "ballstick" }, "resn UNL", mask);
  assert.equal(session.rules.length, 2);
  assert.deepEqual(session.rules[1], { kind: "representation", value: "ballstick", text: "resn UNL", mask });
  assert.deepEqual(second.length, 1);
  assert.deepEqual(log, ["rules", "rules"]);
});

test("removeRule drops the k-th rule in a new array and emits rules, even with no k-th rule", () => {
  const { session, log } = logged();
  const mask = new Uint8Array([1]);
  session.addRule({ kind: "show", value: false }, "water", mask);
  session.addRule({ kind: "show", value: true }, "protein", mask);
  session.addRule({ kind: "color", value: [1, 2, 3] }, "ion", mask);
  log.length = 0;
  const before = session.rules;
  session.removeRule(1);
  assert.notEqual(session.rules, before);
  assert.equal(before.length, 3);
  assert.deepEqual(session.rules.map((r) => r.text), ["water", "ion"]);
  assert.deepEqual(log, ["rules"]);
  const kept = session.rules;
  session.removeRule(2);
  assert.notEqual(session.rules, kept);
  assert.deepEqual(session.rules, kept);
  session.removeRule(-1);
  assert.deepEqual(session.rules.map((r) => r.text), ["water", "ion"]);
  assert.deepEqual(log, ["rules", "rules", "rules"]);
});

test("removeRule on a session with no rules emits rules", () => {
  const { session, log } = logged();
  session.removeRule(0);
  assert.deepEqual(session.rules, []);
  assert.deepEqual(log, ["rules"]);
});

test("resetRules drops every rule in a new array and emits rules, even with none", () => {
  const { session, log } = logged();
  session.addRule({ kind: "show", value: false }, "water", new Uint8Array([1]));
  log.length = 0;
  const before = session.rules;
  session.resetRules();
  assert.deepEqual(session.rules, []);
  assert.equal(before.length, 1);
  const empty = session.rules;
  session.resetRules();
  assert.notEqual(session.rules, empty);
  assert.deepEqual(log, ["rules", "rules"]);
});

test("setRules keeps the very array given and emits rules, even when it is the same", () => {
  const { session, log } = logged();
  session.addRule({ kind: "show", value: false }, "water", new Uint8Array([1]));
  const ruled = session.rules;
  session.resetRules();
  log.length = 0;
  session.setRules(ruled);
  assert.equal(session.rules, ruled);
  session.setRules(ruled);
  assert.equal(session.rules, ruled);
  assert.deepEqual(log, ["rules", "rules"]);
});

/** A session with three rules, 'a', 'b' and 'c', the log emptied. */
function threeRules(): { session: Session; log: SessionEvent[] } {
  const { session, log } = logged();
  session.addRule({ kind: "show", value: false }, "a", new Uint8Array([1, 0]));
  session.addRule({ kind: "color", value: [1, 2, 3] }, "b", new Uint8Array([0, 1]));
  session.addRule({ kind: "representation", value: "licorice" }, "c", new Uint8Array([1, 1]));
  log.length = 0;
  return { session, log };
}

const texts = (session: Session) => session.rules.map((r) => `${r.text}${r.off ? " (off)" : ""}`);

test("setRuleOff turns a rule off and on again as a new object in a new array; a change of nothing is none", () => {
  const { session, log } = threeRules();
  const before = session.rules;
  session.setRuleOff(1, true);
  assert.notEqual(session.rules, before);
  assert.deepEqual(texts(session), ["a", "b (off)", "c"]);
  assert.notEqual(session.rules[1], before[1]); // a new object
  assert.equal(session.rules[0], before[0]); // the others the very same
  assert.equal(session.rules[2], before[2]);
  assert.equal(before[1].off, undefined); // the rule before is never changed
  assert.equal(session.rules[1].mask, before[1].mask);
  assert.deepEqual(log, ["rules"]);
  // Already off: nothing changes, nothing is emitted.
  const off = session.rules;
  session.setRuleOff(1, true);
  assert.equal(session.rules, off);
  session.setRuleOff(5, true);
  session.setRuleOff(-1, false);
  assert.equal(session.rules, off);
  assert.deepEqual(log, ["rules"]);
  // On again: the flag gone, not merely false.
  session.setRuleOff(1, false);
  assert.deepEqual(texts(session), ["a", "b", "c"]);
  assert.equal("off" in session.rules[1], false);
  assert.deepEqual(session.rules[1], before[1]);
  assert.notEqual(session.rules[1], before[1]);
  session.setRuleOff(1, false);
  assert.deepEqual(log, ["rules", "rules"]);
});

test("moveRule moves a rule to a place, the others in order, off as it was; a move to its own place is none", () => {
  const { session, log } = threeRules();
  session.setRuleOff(0, true);
  log.length = 0;
  const before = session.rules;
  session.moveRule(0, 2);
  assert.deepEqual(texts(session), ["b", "c", "a (off)"]);
  assert.notEqual(session.rules, before);
  assert.notEqual(session.rules[2], before[0]); // a new object
  assert.deepEqual(session.rules[2], before[0]);
  assert.equal(session.rules[0], before[1]);
  assert.deepEqual(log, ["rules"]);
  session.moveRule(2, 1);
  assert.deepEqual(texts(session), ["b", "a (off)", "c"]);
  session.moveRule(0, 1);
  assert.deepEqual(texts(session), ["a (off)", "b", "c"]);
  const now = session.rules;
  session.moveRule(1, 1);
  session.moveRule(1, 3);
  session.moveRule(3, 0);
  session.moveRule(1, -1);
  assert.equal(session.rules, now);
  assert.deepEqual(log, ["rules", "rules", "rules"]);
});

test("a colour rule's part is kept turned off, on and moved; replaceRule puts the setting's part, or none", () => {
  const { session } = threeRules();
  session.replaceRule(1, { kind: "color", value: [1, 2, 3], part: "cartoon" }, "b", new Uint8Array([0, 1]));
  const ribbon = { kind: "color", value: [1, 2, 3], part: "cartoon", text: "b", mask: new Uint8Array([0, 1]) };
  assert.deepEqual(session.rules[1], ribbon);
  session.setRuleOff(1, true);
  assert.deepEqual(session.rules[1], { ...ribbon, off: true });
  session.moveRule(1, 0);
  assert.deepEqual(session.rules[0], { ...ribbon, off: true });
  session.setRuleOff(0, false);
  assert.deepEqual(session.rules[0], ribbon);
  session.replaceRule(0, { kind: "scheme", value: "ss" }, "b", new Uint8Array([0, 1]));
  assert.equal("part" in session.rules[0], false);
});

test("replaceRule puts a new rule, on, in a rule's place, with its frame when fixed; no such rule is none", () => {
  const { session, log } = threeRules();
  session.setRuleOff(1, true);
  log.length = 0;
  const before = session.rules;
  const mask = new Uint8Array([1, 1]);
  session.replaceRule(1, { kind: "scheme", value: "chain" }, "protein", mask);
  assert.deepEqual(session.rules[1], { kind: "scheme", value: "chain", text: "protein", mask });
  assert.equal(session.rules[0], before[0]);
  assert.equal(session.rules[2], before[2]);
  assert.deepEqual(log, ["rules"]);
  const now = session.rules;
  session.replaceRule(3, { kind: "show", value: true }, "x", mask);
  session.replaceRule(-1, { kind: "show", value: true }, "x", mask);
  assert.equal(session.rules, now);
  assert.deepEqual(log, ["rules"]);
  // On a trajectory, a text using within is fixed at the frame shown, as addRule fixes it.
  const still = sceneOf("md", [0, 1]);
  session.install({ ...still, header: { ...still.header, trajectory: { frames: 5, time: 0 } } }, now);
  session.followFrames(() => 4);
  session.replaceRule(0, { kind: "show", value: true }, "within 2 of index 0", mask);
  assert.equal(session.rules[0].frame, 4);
});

test("a kept pose's own rule turned off, on or moved stays its own; one replaced is not", () => {
  const { session } = threeRules();
  session.markPoseRule(session.rules[2], 7);
  session.setRuleOff(2, true);
  assert.equal(session.poseRuleOf(session.rules[2]), 7);
  session.moveRule(2, 0);
  assert.equal(session.poseRuleOf(session.rules[0]), 7);
  assert.equal(session.rules[0].off, true);
  session.setRuleOff(0, false);
  assert.equal(session.poseRuleOf(session.rules[0]), 7);
  assert.equal(session.poseRuleOf(session.rules[1]), null);
  session.replaceRule(0, { kind: "show", value: true }, "c", new Uint8Array([1, 1]));
  assert.equal(session.poseRuleOf(session.rules[0]), null);
});

test("drawRules leaves an off rule out, the same array until the rules change; none off, the rules themselves", () => {
  const { session } = threeRules();
  assert.equal(session.drawRules, session.rules);
  session.setRuleOff(1, true);
  const drawn = session.drawRules;
  assert.deepEqual(drawn.map((r) => r.text), ["a", "c"]);
  assert.equal(drawn[0], session.rules[0]);
  assert.equal(session.drawRules, drawn);
  session.setRuleOff(1, false);
  assert.equal(session.drawRules, session.rules);
});

test("drawRules caches every case: the rules themselves read twice, then an off rule and the rules after it", () => {
  const { session } = threeRules();
  const all = session.rules;
  assert.equal(session.drawRules, all);
  assert.equal(session.drawRules, all);
  session.setRuleOff(0, true);
  const drawn = session.drawRules;
  assert.deepEqual(drawn.map((r) => r.text), ["b", "c"]);
  assert.equal(session.drawRules, drawn);
  session.resetRules();
  assert.equal(session.drawRules.length, 0);
  assert.equal(session.drawRules, session.rules);
  session.addRule({ kind: "show", value: true }, "d", new Uint8Array([1, 1]));
  assert.equal(session.drawRules, session.rules);
  assert.deepEqual(session.drawRules.map((r) => r.text), ["d"]);
});

test("drawRules reads the rules once until they change: a second read, all on, does not scan them again", () => {
  const { session } = logged();
  let reads = 0;
  const counted = { kind: "show", value: false, text: "a", mask: new Uint8Array([1, 0]) } as Rule;
  Object.defineProperty(counted, "off", { get: () => { reads++; return undefined; }, enumerable: true });
  session.setRules([counted]);
  assert.equal(session.drawRules, session.rules);
  const first = reads;
  assert.ok(first > 0, "the first read scans the rules");
  assert.equal(session.drawRules, session.rules);
  assert.equal(session.drawRules, session.rules);
  assert.equal(reads, first, "a cached read scans nothing");
  session.setRules([counted]);
  session.drawRules;
  assert.ok(reads > first, "new rules are scanned again");
});

test("setSelection keeps the record given and emits selection; clearSelection forgets it, even with none", () => {
  const { session, log } = logged();
  const scene = sceneNamed("a");
  const selection = selectionOn(scene);
  session.setSelection(selection);
  assert.equal(session.selection, selection);
  assert.equal(session.selection?.residues, 1);
  session.clearSelection();
  assert.equal(session.selection, null);
  session.clearSelection();
  assert.equal(session.selection, null);
  assert.deepEqual(log, ["selection", "selection", "selection"]);
});

test("on a trajectory, setSelection and addRule record the frame shown for a text using within, in a copy", () => {
  const { session, log } = logged();
  const scene = sceneNamed("md");
  session.install(scene);
  let frame: number | null = 3;
  session.followFrames(() => frame);
  log.length = 0;
  const given = selectionOn(scene, "protein and (byres within 5 of index 0)");
  session.setSelection(given);
  assert.notEqual(session.selection, given);
  assert.deepEqual(session.selection, { ...given, frame: 3 });
  const mask = new Uint8Array([1, 1, 0]);
  session.addRule({ kind: "show", value: false }, "within 3 of ligand", mask);
  assert.deepEqual(session.rules, [{ kind: "show", value: false, text: "within 3 of ligand", mask, frame: 3 }]);
  frame = 5;
  assert.equal(session.selection?.frame, 3); // the frames play: it stays as chosen
  // The selection's very text and mask (`selected`) keep the frame they were chosen at.
  const held = session.selection;
  assert.ok(held);
  session.addRule({ kind: "color", value: [1, 2, 3] }, held.text, held.mask);
  assert.equal(session.rules[1].frame, 3);
  session.setSelection({ scene, mask: held.mask, atoms: 2, residues: 1, text: held.text });
  assert.equal(session.selection?.frame, 3);
  // A frame given is kept as given.
  const framed: SessionSelection = { ...selectionOn(scene, "within 1 of all"), frame: 2 };
  session.setSelection(framed);
  assert.equal(session.selection, framed);
  assert.deepEqual(log, ["selection", "rules", "rules", "selection", "selection"]);
});

test("no frame is recorded on a scene without frames, nor for a text without within", () => {
  const { session } = logged();
  const scene = sceneNamed("a");
  session.install(scene);
  const within = selectionOn(scene, "byres within 5 of index 0");
  session.setSelection(within);
  assert.equal(session.selection, within); // the very record given
  session.addRule({ kind: "show", value: false }, "within 3 of ligand", new Uint8Array([1]));
  assert.equal("frame" in session.rules[0], false);
  session.followFrames(() => null);
  assert.equal(session.fixedFrame("within 3 of ligand"), null);
  session.followFrames(() => 4);
  assert.equal(session.fixedFrame("within 3 of ligand"), 4);
  const plain = selectionOn(scene, "index 0-10");
  session.setSelection(plain);
  assert.equal(session.selection, plain);
  session.addRule({ kind: "show", value: true }, "protein", new Uint8Array([1]));
  assert.equal("frame" in session.rules[1], false);
  assert.equal(session.fixedFrame("resn within"), null); // a name, not the word
  assert.equal(session.fixedFrame("within of"), null); // does not parse
});

test("setPick sets the atom picked or nothing and emits pick, even when it is the same", () => {
  const { session, log } = logged();
  session.setPick(5);
  assert.equal(session.picked, 5);
  session.setPick(0);
  assert.equal(session.picked, 0);
  session.setPick(null);
  assert.equal(session.picked, null);
  session.setPick(null);
  assert.deepEqual(log, ["pick", "pick", "pick", "pick"]);
});

test("each method emits only its own events", () => {
  const { session, log } = logged();
  const scene = sceneNamed("a");
  session.install(scene);
  session.setStyle({ ...DEFAULT_STYLE });
  session.setLook("paper");
  session.addRule({ kind: "show", value: false }, "water", new Uint8Array([1]));
  session.removeRule(0);
  session.resetRules();
  session.setSelection(selectionOn(scene));
  session.clearSelection();
  session.setPick(1);
  assert.deepEqual(log, ["objects", "scene", "pick", "selection", "rules", "style", "look", "rules", "rules", "rules",
    "selection", "selection", "pick"]);
});

test("on returns an unsubscribe; listeners are called in the order they subscribed, synchronously", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const calls: string[] = [];
  const offA = session.on("pick", () => calls.push("a"));
  session.on("pick", () => calls.push("b"));
  const listener = () => calls.push("c");
  const offC1 = session.on("pick", listener);
  session.on("pick", listener); // the same function twice: called twice, unsubscribed one at a time
  session.setPick(1);
  assert.deepEqual(calls, ["a", "b", "c", "c"]);
  calls.length = 0;
  offA();
  offC1();
  offC1(); // a second call does nothing
  session.setPick(2);
  assert.deepEqual(calls, ["b", "c"]);
});

test("a listener unsubscribed by another during an emit is still called for that emit; one added is not", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const calls: string[] = [];
  let offB = () => {};
  session.on("look", () => {
    calls.push("a");
    offB();
    session.on("look", () => calls.push("late"));
  });
  offB = session.on("look", () => calls.push("b"));
  session.setLook("paper");
  assert.deepEqual(calls, ["a", "b"]);
});

// Objects: real scenes, since add and remove compose them.

/** A scene of carbon atoms 1 Å apart, atom i in residue residueOf[i] (residues numbered from 0, in order). */
function sceneOf(title: string, residueOf: number[]): Scene {
  const n = residueOf.length, m = Math.max(...residueOf) + 1;
  return {
    header: {
      format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: m,
      bounds: [[0, 0, 0], [n - 1, 0, 0]], box: null, categories: ["protein"],
      names: { atoms: ["C"], residues: ["RES"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(residueOf.flatMap((_, i) => [i, 0, 0])),
    elements: new Uint8Array(n).fill(6),
    categories: new Uint8Array(n),
    radii: new Float32Array(n).fill(1.7),
    residueIndex: new Uint32Array(residueOf),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n),
    residueNames: new Uint16Array(m),
    residueChains: new Uint16Array(m),
    residueNumbers: new Int32Array(m).map((_, r) => r + 1),
  };
}

/** a: 3 atoms in 2 residues; b: 2 atoms in 2 residues; c: 4 atoms in 1 residue. */
const A = sceneOf("a", [0, 0, 1]);
const B = sceneOf("b", [0, 1]);
const C = sceneOf("c", [0, 0, 0, 0]);

const part = (name: string, scene: Scene, kind = "structure"): ObjectPart => ({ name, kind, scene });

/** The parts composed, as one scene, with the parts. */
function composed(...parts: ObjectPart[]): { scene: Scene; parts: ObjectPart[] } {
  return { scene: composeScenes(parts.map((p) => ({ name: p.name, scene: p.scene }))), parts };
}

const bits = (...values: number[]) => new Uint8Array(values);

const names = (session: Session) => session.objects.map((o) => o.name);

/** A session with a, b and c installed: rule 'ra' on a's first two atoms, rule 'rbc' on b's first and c's second
 * atom, the selection 'sel' on a's last atom and b's last atom, and c's second atom picked. */
function threeObjects(): { session: Session; log: SessionEvent[] } {
  const { session, log } = logged();
  const { scene, parts } = composed(part("a", A), part("b", B), part("c", C));
  session.install(scene, [], parts);
  session.addRule({ kind: "show", value: false }, "ra", bits(1, 1, 0, 0, 0, 0, 0, 0, 0));
  session.addRule({ kind: "color", value: [1, 2, 3] }, "rbc", bits(0, 0, 0, 1, 0, 0, 1, 0, 0));
  session.setSelection({ scene, mask: bits(0, 0, 1, 0, 1, 0, 0, 0, 0), atoms: 2, residues: 2, text: "sel" });
  session.setPick(6);
  log.length = 0;
  return { session, log };
}

test("install without parts opens one visible 'structure', the scene itself, named 'scene'", () => {
  const { session, log } = logged();
  const scene = sceneNamed("one");
  session.install(scene);
  assert.equal(session.objects.length, 1);
  const [object] = session.objects;
  assert.equal(object.name, "scene");
  assert.equal(object.kind, "structure");
  assert.equal(object.scene, scene);
  assert.equal(object.visible, true);
  const before = session.objects;
  session.install(scene);
  assert.notEqual(session.objects, before); // replaced, never changed
  assert.equal(before.length, 1);
  assert.deepEqual(log, [...RECOMPOSED, ...RECOMPOSED]);
});

test("install without parts names the object after the scene's single object, else 'scene'", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const single = composeScenes([{ name: "lig", scene: B }]);
  session.install(single);
  assert.deepEqual(names(session), ["lig"]);
  assert.equal(session.objects[0].scene, single);
  assert.equal(session.objects[0].kind, "structure");
  const two = composed(part("a", A), part("b", B)).scene;
  session.install(two);
  assert.deepEqual(names(session), ["scene"]);
  assert.equal(session.objects[0].scene, two);
});

test("install with parts opens each part as a visible object, in order, keeping the scene and the rules given", () => {
  const { session, log } = logged();
  const { scene, parts } = composed(part("a", A), part("b", B, "ligand"));
  const rules: Rule[] = [{ kind: "show", value: false, text: "water", mask: bits(0, 0, 0, 1, 1) }];
  session.install(scene, rules, parts);
  assert.deepEqual(log, RECOMPOSED);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
  assert.deepEqual(names(session), ["a", "b"]);
  assert.deepEqual(session.objects.map((o) => o.kind), ["structure", "ligand"]);
  assert.equal(session.objects[0].scene, A);
  assert.equal(session.objects[1].scene, B);
  assert.ok(session.objects.every((o) => o.visible));
});

test("install throws, changing nothing, when the parts' atoms do not add up to the scene's or a name is given twice", () => {
  const { session, log } = logged();
  const { scene, parts } = composed(part("a", A), part("b", B));
  session.install(scene, [], parts);
  session.setPick(1);
  log.length = 0;
  const objects = session.objects, rules = session.rules;
  assert.throws(() => session.install(scene, [], [part("a", A)]), Error);
  assert.throws(() => session.install(scene, [], [part("a", A), part("b", B), part("c", C)]), Error);
  assert.throws(() => session.install(scene, [], [part("a", A), part("a", B)]), /twice/);
  assert.deepEqual(log, []);
  assert.equal(session.installed, scene);
  assert.equal(session.objects, objects);
  assert.equal(session.rules, rules);
  assert.equal(session.picked, 1);
});

test("add onto one object composes them, carrying the rules, the selection and the pick", () => {
  const { session, log } = logged();
  session.install(A); // A has no header.objects
  session.addRule({ kind: "show", value: false }, "r", bits(1, 0, 1));
  session.setSelection({ scene: A, mask: bits(0, 1, 1), atoms: 2, residues: 2, text: "sel" });
  session.setPick(2);
  log.length = 0;
  session.add(part("b", B, "ligand"));
  assert.deepEqual(log, RECOMPOSED);
  const scene = session.installed!;
  assert.equal(scene.header.atoms, 5);
  assert.deepEqual(scene.header.objects, ["scene", "b"]);
  assert.deepEqual(scene.header.blocks, [
    { start: 0, atoms: 3, residueStart: 0, residues: 2, id: session.objects[0].id },
    { start: 3, atoms: 2, residueStart: 2, residues: 2, id: session.objects[1].id },
  ]);
  assert.deepEqual(names(session), ["scene", "b"]);
  assert.equal(session.objects[0].scene, A);
  assert.equal(session.objects[1].scene, B);
  assert.equal(session.objects[1].kind, "ligand");
  assert.equal(session.objects[1].visible, true);
  assert.deepEqual(session.rules, [{ kind: "show", value: false, text: "r", mask: bits(1, 0, 1, 0, 0) }]);
  assert.deepEqual(session.selection, { scene, mask: bits(0, 1, 1, 0, 0), atoms: 2, residues: 2, text: "sel" });
  assert.equal(session.selection?.scene, scene);
  assert.equal(session.picked, 2);
});

test("a scene installed as its objects' own, or replaced alone, has each object's block say its id (ownBlock)", () => {
  const { session } = logged();
  session.install(nameObject(sceneOf("t", [0, 0, 1]), "t"));
  assert.deepEqual(ownBlock(session.installed!, session.objects[0].id),
    { start: 0, atoms: 3, residueStart: 0, residues: 2, id: session.objects[0].id });
  session.replace("t", nameObject(sceneOf("u", [0, 1]), "t"), () => []);
  assert.deepEqual(ownBlock(session.installed!, session.objects[0].id),
    { start: 0, atoms: 2, residueStart: 0, residues: 2, id: session.objects[0].id });
  const { scene, parts } = composed(part("a", sceneOf("a", [0, 0, 1])), part("b", sceneOf("b", [0, 1])));
  session.install(scene, [], parts);
  assert.deepEqual(session.objects.map((o) => ownBlock(session.installed!, o.id)?.start), [0, 3]);
});

test("add onto nothing installs the part alone, as a new scene over its arrays, with no rules, selection or pick", () => {
  const { session, log } = logged();
  session.addRule({ kind: "show", value: false }, "r", bits(1));
  session.setSelection(selectionOn(sceneNamed("x")));
  session.setPick(0);
  log.length = 0;
  session.add(part("a", A));
  assert.deepEqual(log, RECOMPOSED);
  const scene = session.installed!;
  assert.notEqual(scene, A);
  assert.equal(scene.positions, A.positions);
  assert.deepEqual([scene.header.objects, scene.header.blocks],
    [["a"], [{ start: 0, atoms: 3, residueStart: 0, residues: 2, id: session.objects[0].id }]]);
  assert.deepEqual(names(session), ["a"]);
  assert.deepEqual(session.rules, []);
  assert.equal(session.selection, null);
  assert.equal(session.picked, null);
});

test("add throws, changing nothing, when an object of that name is open", () => {
  const { session, log } = threeObjects();
  const objects = session.objects, scene = session.installed, rules = session.rules, selection = session.selection;
  assert.throws(() => session.add(part("b", C)), /'b'/);
  assert.deepEqual(log, []);
  assert.equal(session.objects, objects);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
  assert.equal(session.selection, selection);
  assert.equal(session.picked, 6);
});

test("add drops a rule that selects no atom, and an emptied selection becomes null", () => {
  const { session } = logged();
  session.install(A);
  session.addRule({ kind: "show", value: false }, "none", bits(0, 0, 0));
  session.addRule({ kind: "show", value: true }, "first", bits(1, 0, 0));
  session.setSelection({ scene: A, mask: bits(0, 0, 0), atoms: 0, residues: 0, text: "nothing" });
  session.add(part("b", B));
  assert.deepEqual(session.rules, [{ kind: "show", value: true, text: "first", mask: bits(1, 0, 0, 0, 0) }]);
  assert.equal(session.selection, null);
});

test("add after three objects keeps their atoms' rules and pick at the same indices", () => {
  const { session } = threeObjects();
  session.add(part("d", B));
  assert.equal(session.installed!.header.atoms, 11);
  assert.deepEqual(session.rules.map((r) => [...r.mask]),
    [[1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]]);
  assert.equal(session.picked, 6);
});

const MADE: MadeFrom = { text: "index 1 3 6", before: [{ id: 1, name: "a" }, { id: 2, name: "b" }, { id: 3, name: "c" }],
  context: [] };

test("an object's origin is the one given, else the entry of its name, and stays whatever becomes of the object", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const lyso: Origin = { kind: "entry", entry: "lyso" };
  const pose: Origin = { kind: "pose", docking: "dock", pose: 1, colour: "#2a9d8f" };
  const origins = () => session.objects.map((o) => [o.name, o.origin]);
  session.install(A, [], [{ ...part("mine", A), origin: lyso }]);
  session.add({ ...part("best", B, "pose"), origin: pose });
  session.add(part("b", B));
  const given = [["mine", lyso], ["best", pose], ["b", { kind: "entry", entry: "b" }]];
  assert.deepEqual(origins(), given);
  session.replace("mine", B, () => []);
  session.setVisible("best", false);
  assert.deepEqual(origins(), given);
  session.remove("mine"); // the others composed again
  assert.deepEqual(origins(), given.slice(1));
  assert.equal(session.objects[0].origin, pose);
  // A scene installed without parts: the entry of the name it is given.
  session.install(sceneNamed("alone"));
  assert.deepEqual(origins(), [["scene", { kind: "entry", entry: "scene" }]]);
});

test("copy appends the atoms, at the positions installed, as a structure after the others, and says where from", () => {
  const { session, log } = threeObjects();
  let sets = 0;
  session.on("sets", () => sets++);
  const before = session.objects;
  session.installed!.positions[3] = 42; // as a frame shown moves the installed scene: the copy is taken there
  assert.deepEqual(session.copy("d", bits(0, 1, 0, 1, 0, 0, 1, 0, 0), MADE), { atoms: 3, from: ["a", "b", "c"] });
  assert.deepEqual(log, RECOMPOSED);
  assert.equal(sets, 1);
  assert.deepEqual(names(session), ["a", "b", "c", "d"]);
  for (const k of [0, 1, 2]) assert.equal(session.objects[k], before[k]); // as they were
  const copy = session.objects[3];
  assert.deepEqual([copy.kind, copy.visible, copy.origin], ["structure", true, { kind: "copy", made: MADE }]);
  assert.deepEqual([...copy.scene.positions], [42, 0, 0, 0, 0, 0, 1, 0, 0]);
  assert.deepEqual([copy.scene.header.objects, copy.scene.header.blocks],
    [["d"], [{ start: 0, atoms: 3, residueStart: 0, residues: 3 }]]);
  assert.deepEqual(placed(session.installed!), [["a", 0, 3], ["b", 3, 2], ["c", 5, 4], ["d", 9, 3]]);
  assert.deepEqual(session.objects[0].origin, { kind: "entry", entry: "a" }); // the others keep theirs
});

test("copy made of atoms taken earlier has the positions they had then; atoms that are not the mask's are refused", () => {
  const { session, log } = threeObjects();
  const mask = bits(0, 1, 0, 1, 0, 0, 1, 0, 0);
  const taken = subScene(session.installed!, mask);
  session.installed!.positions[3] = 42; // moved since
  const objects = session.objects;
  assert.throws(() => session.copy("d", bits(1, 0, 0, 0, 0, 0, 0, 0, 0), MADE, taken), /taken are 3, the mask's 1/);
  assert.deepEqual(log, []);
  assert.equal(session.objects, objects);
  assert.deepEqual(session.copy("d", mask, MADE, taken), { atoms: 3, from: ["a", "b", "c"] });
  assert.deepEqual([...session.objects[3].scene.positions], [1, 0, 0, 0, 0, 0, 1, 0, 0]);
  assert.deepEqual([...session.installed!.positions.subarray(27)], [1, 0, 0, 0, 0, 0, 1, 0, 0]);
});

test("copy names only the objects its atoms came from, in order", () => {
  const { session } = threeObjects();
  assert.deepEqual(session.copy("d", bits(0, 0, 0, 0, 0, 1, 1, 1, 1), MADE), { atoms: 4, from: ["c"] });
  assert.deepEqual(session.copy("e", bits(1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0), MADE), { atoms: 2, from: ["a", "d"] });
});

test("copy gives its atoms the rules' bits of the atoms copied; an off rule stays off, a pose's own rule its own", () => {
  const { session } = threeObjects();
  session.setRuleOff(1, true);
  session.markPoseRule(session.rules[1], 2);
  session.copy("d", bits(0, 1, 1, 1, 0, 0, 1, 0, 0), MADE);
  // ra holds a's first two atoms (the copy's first is a's second), rbc b's first and c's second.
  assert.deepEqual(session.rules.map((r) => [...r.mask]),
    [[1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1]]);
  assert.deepEqual(texts(session), ["ra", "rbc (off)"]);
  assert.deepEqual(session.rules.map((r) => session.poseRuleOf(r)), [null, 2]);
  // Its object closed, the rule left on the copy's atoms is still that object's.
  session.remove("b");
  assert.deepEqual(session.rules.map((r) => session.poseRuleOf(r)), [null, 2]);
});

test("copy leaves the selection, the sets and the pick as they were, its atoms in none of them", () => {
  const { session } = threeObjects();
  session.defineSet("all", { scene: session.installed!, mask: new Uint8Array(9).fill(1), atoms: 9, residues: 5, text: "all" });
  session.copy("d", bits(0, 0, 1, 0, 0, 0, 1, 0, 0), MADE);
  const scene = session.installed!;
  assert.deepEqual(session.selection,
    { scene, mask: bits(0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0), atoms: 2, residues: 2, text: "sel" });
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, [...s.mask], s.atoms]),
    [["all", "all", [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0], 9]]);
  assert.equal(session.picked, 6);
});

test("copy throws, changing nothing, for no scene, a mask of another size or of no atom, and a name taken or refused", () => {
  const { session, log } = threeObjects();
  const objects = session.objects, scene = session.installed, rules = session.rules, selection = session.selection;
  const one = bits(1, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.throws(() => session.copy("d", bits(1, 0), MADE), /2 atoms/);
  assert.throws(() => session.copy("d", new Uint8Array(9), MADE), { message: "no atoms to copy" });
  assert.throws(() => session.copy("b", one, MADE), { message: "'b' is already open" });
  assert.throws(() => session.copy("d e", one, MADE), /'d e' has whitespace/);
  assert.throws(() => session.copy("", one, MADE), /needs a name/);
  assert.deepEqual(log, []);
  assert.equal(session.objects, objects);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
  assert.equal(session.selection, selection);
  assert.equal(session.picked, 6);
  const empty = new Session({ ...DEFAULT_STYLE }, "studio");
  assert.throws(() => empty.copy("d", one, MADE), { message: "no scene is shown" });
});

test("a copy keeps what it was made from when hidden, when another object is replaced, added or closed", () => {
  const { session } = threeObjects();
  session.copy("d", bits(0, 1, 0, 1, 0, 0, 1, 0, 0), MADE);
  const made = () => session.objects.map((o) => (o.origin.kind === "copy" ? o.origin.made : null));
  session.setVisible("d", false);
  assert.deepEqual(made(), [null, null, null, MADE]);
  session.replace("b", A, () => []);
  assert.deepEqual(made(), [null, null, null, MADE]);
  session.replace("d", B, () => []);
  assert.deepEqual(made(), [null, null, null, MADE]);
  session.add(part("e", B));
  session.remove("a");
  assert.deepEqual(made(), [null, null, MADE, null]);
  assert.deepEqual(session.objects.map((o) => o.visible), [true, true, false, true]);
});

test("a copy of a trajectory's atoms has no frames: the trajectory closed, no frame is left", () => {
  const { session } = logged();
  const still = sceneOf("md", [0, 1]);
  const md: Scene = { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } };
  session.install(md, [], [part("md", md, "trajectory")]);
  let frame: number | null = 3;
  session.followFrames(() => frame);
  session.addRule({ kind: "show", value: false }, "within 2 of index 0", bits(1, 1));
  session.copy("snap", bits(0, 1), { text: "index 1", before: [{ id: 1, name: "md" }],
    context: ["align off", "frame 3"] });
  assert.equal(session.objects[1].scene.header.trajectory, undefined);
  assert.equal(session.rules[0].frame, 3);
  frame = null;
  session.remove("md");
  assert.deepEqual([[...session.rules[0].mask], "frame" in session.rules[0]], [[1], false]);
});

test("closed keeps the objects closed that one open needs, their id, name, kind and origin only; an install forgets them", () => {
  const { session } = threeObjects();
  const [a, b, c] = session.objects;
  const closed = () => session.closed.map(({ id, name, kind, origin }) => ({ id, name, kind, origin }));
  // Closed with nothing made beside it: not kept.
  session.remove("c");
  assert.deepEqual(closed(), []);
  session.copy("d", bits(0, 1, 0, 1, 0), { text: "x", before: [{ id: a.id, name: "a" }, { id: b.id, name: "b" }],
    context: [] });
  session.copy("e", bits(0, 0, 0, 0, 1, 0, 0), { text: "y", before: [{ id: b.id, name: "b" }], context: [] });
  const e = session.objects[session.objects.length - 1];
  session.remove("a");
  session.rename("b", "bee");
  session.remove("bee");
  // With each, how many objects had been made as it was closed (e the last), and the name `rename` gave it, marked so.
  assert.deepEqual(session.closed, [{ id: a.id, name: "a", kind: "structure", origin: a.origin, made: e.id },
    { id: b.id, name: "bee", kind: "structure", origin: b.origin, made: e.id, renamed: true }]);
  // d closed: a, which only d needed, goes; bee stays while e needs it.
  session.remove("d");
  assert.deepEqual(closed().map((o) => o.name), ["bee"]);
  session.add(part("c", C));
  assert.deepEqual(closed().map((o) => o.name), ["bee"]);
  assert.ok(!closed().some((o) => o.id === c.id));
  session.install(A, [], [part("a", A)]);
  assert.deepEqual(closed(), []);
});

test("an object given the name of a closed one kept: the closed one renamed first, to the first NAME-K none has", () => {
  const { session } = threeObjects();
  const [a, b, c] = session.objects;
  session.followLibrary(() => ["a-1"]);
  session.copy("d", bits(0, 1, 0, 1, 0, 0, 0, 0, 0), { text: "object a", context: ["align object a"],
    before: [a, b, c].map(({ id, name }) => ({ id, name })) });
  const rules = session.rules, d = () => session.objects.find((o) => o.name === "d")!;
  session.remove("a");
  session.remove("b");
  session.rename("c", "a-2");
  // `add`: a-1 is a scene of the library's, a-2 an object's; what d was made from says a-3.
  session.add(part("a", A));
  assert.deepEqual(closed(), ["a-3", "b"]);
  assert.deepEqual(d().origin, { kind: "copy", made: { text: "object a-3", context: ["align object a-3"],
    before: [{ id: a.id, name: "a-3" }, { id: b.id, name: "b" }, { id: c.id, name: "a-2" }] } });
  // A copy, and `rename`.
  const one = new Uint8Array(session.installed!.header.atoms).fill(1, 0, 1);
  session.copy("b", one, { text: "index 0", before: [], context: [] });
  session.rename("a", "a-3");
  assert.deepEqual(closed(), ["a-3-1", "b-1"]);
  assert.deepEqual(session.objects.map((o) => o.name), ["a-2", "d", "a-3", "b"]);
  const made = d().origin;
  assert.ok(made.kind === "copy");
  assert.deepEqual([made.made.text, made.made.before.map((o) => o.name)], ["object a-3-1", ["a-3-1", "b-1", "a-2"]]);
  // Nothing a person sees says it: the rules' texts are as they were.
  assert.deepEqual(session.rules.map((r) => r.text), rules.map((r) => r.text));

  function closed() {
    return session.closed.map((o) => o.name);
  }
});

test("remove the first object composes the others, carrying the rules, the selection and the pick", () => {
  const { session, log } = threeObjects();
  session.remove("a");
  assert.deepEqual(log, RECOMPOSED);
  const scene = session.installed!;
  assert.deepEqual(names(session), ["b", "c"]);
  assert.deepEqual(placed(scene), [["b", 0, 2], ["c", 2, 4]]);
  assert.deepEqual(session.rules, [{ kind: "color", value: [1, 2, 3], text: "rbc", mask: bits(1, 0, 0, 1, 0, 0) }]);
  assert.deepEqual(session.selection, { scene, mask: bits(0, 1, 0, 0, 0, 0), atoms: 1, residues: 1, text: "sel" });
  assert.equal(session.picked, 3);
});

test("remove a middle object carries the atoms after it back", () => {
  const { session, log } = threeObjects();
  session.remove("b");
  assert.deepEqual(log, RECOMPOSED);
  const scene = session.installed!;
  assert.deepEqual(names(session), ["a", "c"]);
  assert.equal(scene.header.atoms, 7);
  assert.deepEqual(session.rules.map((r) => [r.text, [...r.mask]]),
    [["ra", [1, 1, 0, 0, 0, 0, 0]], ["rbc", [0, 0, 0, 0, 1, 0, 0]]]);
  assert.deepEqual(session.selection, { scene, mask: bits(0, 0, 1, 0, 0, 0, 0), atoms: 1, residues: 1, text: "sel" });
  assert.equal(session.picked, 4);
});

test("remove the object picked leaves no pick; an emptied selection becomes null", () => {
  const { session } = threeObjects();
  session.remove("c");
  assert.deepEqual(names(session), ["a", "b"]);
  assert.equal(session.picked, null);
  assert.deepEqual(session.rules.map((r) => [r.text, [...r.mask]]), [["ra", [1, 1, 0, 0, 0]], ["rbc", [0, 0, 0, 1, 0]]]);
  assert.deepEqual(session.selection?.mask, bits(0, 0, 1, 0, 1));
  session.setSelection({ scene: session.installed!, mask: bits(0, 0, 0, 1, 1), atoms: 2, residues: 2, text: "b" });
  session.remove("b");
  assert.equal(session.selection, null);
  assert.deepEqual(session.rules.map((r) => r.text), ["ra"]);
});

test("remove the last object leaves nothing installed, ruled, selected or picked", () => {
  const { session, log } = logged();
  session.install(A);
  session.addRule({ kind: "show", value: false }, "r", bits(1, 1, 1));
  session.setSelection({ scene: A, mask: bits(1, 0, 0), atoms: 1, residues: 1, text: "sel" });
  session.setPick(0);
  log.length = 0;
  session.remove("scene");
  assert.deepEqual(log, RECOMPOSED);
  assert.equal(session.installed, null);
  assert.deepEqual(session.objects, []);
  assert.deepEqual(session.rules, []);
  assert.equal(session.selection, null);
  assert.equal(session.picked, null);
  assert.equal(session.hidden, null);
});

test("remove throws, changing nothing, when no object has that name", () => {
  const { session, log } = threeObjects();
  const objects = session.objects, scene = session.installed, rules = session.rules;
  assert.throws(() => session.remove("d"), /'d'/);
  const empty = new Session({ ...DEFAULT_STYLE }, "studio");
  assert.throws(() => empty.remove("scene"), Error);
  assert.deepEqual(log, []);
  assert.equal(session.objects, objects);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
  assert.equal(session.picked, 6);
});

test("replace of the only object installs the very scene given, with the rules from the callback on it", () => {
  const { session, log } = logged();
  const { scene: before, parts } = composed(part("a", A, "poses"));
  session.install(before, [], parts);
  session.addRule({ kind: "show", value: false }, "r", bits(1, 0, 1));
  session.setSelection({ scene: before, mask: bits(0, 1, 1), atoms: 2, residues: 2, text: "sel" });
  session.setPick(2);
  log.length = 0;
  const seen: Scene[] = [];
  const rules: Rule[] = [{ kind: "color", value: [1, 2, 3], text: "r", mask: bits(1, 1, 0, 0) }];
  session.replace("a", C, (installed) => {
    seen.push(installed);
    return rules;
  });
  assert.deepEqual(log, RECOMPOSED);
  assert.equal(session.installed, C);
  assert.deepEqual(seen, [C]);
  assert.equal(seen[0], C);
  assert.equal(session.rules, rules);
  assert.equal(session.objects.length, 1);
  const [object] = session.objects;
  assert.deepEqual({ name: object.name, kind: object.kind, visible: object.visible },
    { name: "a", kind: "poses", visible: true });
  assert.equal(object.scene, C);
  assert.deepEqual(session.selection?.mask, bits(0, 1, 0, 0)); // `sel` reads as nothing: its atoms carried
  assert.equal(session.picked, null);
});

test("replace keeps the selection by its text, evaluated on the new scene, and emits 'selection' with its counts", () => {
  const { session, log } = logged();
  const { scene: before, parts } = composed(part("a", A, "poses"));
  session.install(before, [], parts);
  session.setSelection({ scene: before, mask: bits(1, 0, 0), atoms: 1, residues: 1, text: "index 0" });
  session.setSelection({ scene: before, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: "resi 1" });
  session.setPick(2);
  const seen: (SessionSelection | null)[] = [];
  session.on("selection", () => seen.push(session.selection));
  log.length = 0;
  session.replace("a", C, () => []);
  assert.deepEqual(log, RECOMPOSED);
  const kept = session.selection!;
  assert.equal(kept.scene, C);
  assert.equal(kept.text, "resi 1");
  assert.deepEqual(kept.mask, bits(1, 1, 1, 1));
  assert.deepEqual([kept.atoms, kept.residues], [4, 1]);
  assert.deepEqual(seen, [kept]); // emitted once, with the new counts
  assert.deepEqual(session.history, []); // `select back` has nothing to go back to
  assert.equal(session.picked, null);
});

test("replace carries the atoms of a selection whose text cannot be read, and never drops it", () => {
  const { session } = logged();
  const { scene: before, parts } = composed(part("a", A, "poses"));
  session.install(before, [], parts);
  // `selected` names nothing in a text kept: the atoms are carried, by what they are.
  const same = sceneOf("a2", [0, 1, 1]);
  session.setSelection({ scene: before, mask: bits(1, 0, 0), atoms: 1, residues: 1, text: "selected or resi 2" });
  session.replace("a", same, () => []);
  const kept = session.selection!;
  assert.equal(kept.scene, same);
  assert.equal(kept.text, "selected or resi 2");
  assert.deepEqual(kept.mask, bits(1, 0, 0));
  assert.deepEqual([kept.atoms, kept.residues], [1, 1]);
  // On one of another atom count, as well; and so a text that does not parse.
  session.replace("a", C, () => []);
  assert.deepEqual(session.selection?.mask, bits(1, 0, 0, 0));
  assert.deepEqual(session.history, []);
  session.setSelection({ scene: C, mask: bits(1, 0, 0, 0), atoms: 1, residues: 1, text: "(" });
  session.replace("a", A, () => []);
  assert.deepEqual([session.selection?.text, session.selection?.mask], ["(", bits(1, 0, 0)]);
  assert.deepEqual(session.history, []);
});

test("a trajectory installed fixes the rules and selection using within, evaluated on its positions, at frame 1", () => {
  const { session } = logged();
  const still = sceneOf("md", [0, 0, 1]);
  const md: Scene = { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } };
  const near: Rule = { kind: "show", value: false, text: "within 1 of index 0", mask: bits(1, 1, 0) };
  const water: Rule = { kind: "show", value: false, text: "water", mask: bits(0, 0, 0) };
  const rules = [near, water];
  const selection: SessionSelection = { scene: md, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: near.text };
  session.install(md, rules, undefined, selection);
  assert.deepEqual(session.rules, [{ ...near, frame: 1 }, water]);
  assert.equal(session.rules[1], water);
  assert.deepEqual(session.selection, { ...selection, frame: 1 });
  // Nothing using within: the very array and record given.
  const plain = [water], index: SessionSelection = { ...selection, text: "index 0-1" };
  session.install(md, plain, undefined, index);
  assert.equal(session.rules, plain);
  assert.equal(session.selection, index);
  // A scene without frames: none fixed.
  session.install(still, rules, undefined, { ...selection, scene: still });
  assert.equal(session.rules, rules);
  assert.equal(session.selection?.frame, undefined);
});

test("replace fixes the rules and selection evaluated again with within at the frame shown, and none without one", () => {
  const { session } = logged();
  const { scene: before, parts } = composed(part("a", A, "poses"));
  session.install(before, [], parts);
  session.setSelection({ scene: before, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: "within 1 of index 0" });
  assert.equal(session.selection?.frame, undefined); // no frame shown
  const rules = (installed: Scene): Rule[] => [
    { kind: "show", value: false, text: "within 1 of index 0", mask: new Uint8Array(installed.header.atoms) },
    { kind: "show", value: true, text: "index 0", mask: new Uint8Array(installed.header.atoms) },
  ];
  session.followFrames(() => 7); // a pose changes beside a trajectory shown at frame 7
  session.replace("a", C, rules);
  assert.equal(session.selection?.frame, 7);
  assert.deepEqual(session.rules.map((r) => r.frame), [7, undefined]);
  session.followFrames(() => null);
  session.replace("a", A, rules);
  assert.equal(session.selection?.frame, undefined);
  assert.deepEqual(session.rules.map((r) => r.frame), [undefined, undefined]);
});

test("closing the trajectory drops the frames of the selection and rules carried, keeping their masks and texts", () => {
  const { session } = logged();
  const still = sceneOf("md", [0, 1]);
  const md: Scene = { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } };
  session.install(A, [], [part("a", A)]);
  session.add(part("md", md, "trajectory"));
  let frame: number | null = 3;
  session.followFrames(() => frame);
  // Atoms of the structure only, chosen at frame 3.
  const scene = session.installed;
  assert.ok(scene);
  session.setSelection({ scene, mask: bits(1, 1, 0, 0, 0), atoms: 2, residues: 1, text: "within 2 of index 0" });
  session.addRule({ kind: "show", value: true }, "within 2 of index 0", bits(1, 1, 0, 0, 0));
  assert.equal(session.selection?.frame, 3);
  assert.equal(session.rules[0].frame, 3);
  // Another object opened beside the trajectory keeps them fixed.
  session.add(part("b", B));
  assert.equal(session.selection?.frame, 3);
  assert.equal(session.rules[0].frame, 3);
  session.remove("b");
  // The trajectory closed: no frame is shown, and the atoms kept no longer move.
  frame = null;
  session.remove("md");
  const held = session.selection;
  assert.ok(held);
  assert.deepEqual([held.text, [...held.mask], held.atoms], ["within 2 of index 0", [1, 1, 0], 2]);
  assert.equal("frame" in held, false);
  assert.deepEqual(session.rules.map((r) => [r.text, [...r.mask], "frame" in r]),
    [["within 2 of index 0", [1, 1, 0], false]]);
  // A rule made from `selected` afterwards (its very text and mask) is not fixed either.
  session.addRule({ kind: "show", value: false }, held.text, held.mask);
  assert.equal("frame" in session.rules[1], false);
});

test("atoms made from the saved selection with no within of their own keep its frame; chosenAt names a mask's", () => {
  const { session } = logged();
  const scene = sceneNamed("md");
  session.install(scene);
  let frame = 3;
  session.followFrames(() => frame);
  session.setSelection(selectionOn(scene, "within 2 of index 0"));
  frame = 5;
  // widen and a Shift+click make their texts from '(SAVED TEXT)'.
  session.setSelection({ ...selectionOn(scene, "byres (within 2 of index 0)"), mask: bits(1, 1, 1) });
  assert.equal(session.selection?.frame, 3);
  session.setSelection({ ...selectionOn(scene, "(byres (within 2 of index 0)) or index 7"), mask: bits(1, 1, 0) });
  assert.equal(session.selection?.frame, 3);
  // A within of its own is chosen now.
  session.setSelection({ ...selectionOn(scene, "((byres (within 2 of index 0)) or index 7) and within 1 of index 9"),
    mask: bits(1, 0, 0) });
  assert.equal(session.selection?.frame, 5);
  // What chosenAt says of the very mask wins over the text.
  const kept = bits(0, 1, 1), now = bits(1, 1, 0);
  session.chosenAt(kept, 3);
  session.addRule({ kind: "show", value: false }, "not (within 2 of index 0)", kept);
  session.chosenAt(now, null);
  session.addRule({ kind: "show", value: false }, "within 2 of index 0", now);
  assert.deepEqual(session.rules.map((r) => r.frame), [3, undefined]);
});

test("replace among others composes the objects in order, keeping their kind, visibility and place", () => {
  const { session, log } = threeObjects();
  session.setVisible("a", false);
  const before = session.objects;
  log.length = 0;
  const seen: Scene[] = [];
  const rules: Rule[] = [{ kind: "show", value: true, text: "x", mask: bits(1, 0, 0, 1, 1, 1, 0, 0, 0, 0) }];
  session.replace("b", A, (installed) => {
    seen.push(installed);
    assert.deepEqual(log, []); // nothing emitted yet
    return rules;
  });
  assert.deepEqual(log, RECOMPOSED);
  const scene = session.installed!;
  assert.deepEqual(seen, [scene]);
  assert.equal(seen[0], scene);
  assert.equal(scene.header.atoms, 10);
  assert.deepEqual(placed(scene), [["a", 0, 3], ["b", 3, 3], ["c", 6, 4]]);
  assert.deepEqual([...scene.residueIndex], [0, 0, 1, 2, 2, 3, 4, 4, 4, 4]);
  assert.deepEqual(names(session), ["a", "b", "c"]);
  assert.deepEqual(session.objects.map((o) => o.visible), [false, true, true]);
  assert.deepEqual(session.objects.map((o) => o.kind), ["structure", "structure", "structure"]);
  assert.equal(session.objects[0], before[0]);
  assert.equal(session.objects[2], before[2]);
  assert.equal(session.objects[1].scene, A);
  assert.equal(before[1].scene, B); // the array before is never changed
  assert.equal(session.rules, rules);
  assert.deepEqual(session.selection?.mask, bits(0, 0, 1, 0, 0, 1, 0, 0, 0, 0)); // `sel` reads as nothing: carried
  assert.equal(session.picked, null);
  assert.deepEqual(session.hidden, bits(1, 1, 1, 0, 0, 0, 0, 0, 0, 0));
});

test("replace throws, changing nothing, when no object has that name", () => {
  const { session, log } = threeObjects();
  const objects = session.objects, scene = session.installed, rules = session.rules, selection = session.selection;
  let called = false;
  assert.throws(() => session.replace("d", A, () => {
    called = true;
    return [];
  }), /'d'/);
  const empty = new Session({ ...DEFAULT_STYLE }, "studio");
  assert.throws(() => empty.replace("scene", A, () => []), Error);
  assert.equal(called, false);
  assert.deepEqual(log, []);
  assert.equal(session.objects, objects);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
  assert.equal(session.selection, selection);
  assert.equal(session.picked, 6);
  assert.equal(empty.installed, null);
});

test("setVisible replaces that object with the visibility given and emits objects, even when it is the same", () => {
  const { session, log } = threeObjects();
  const before = session.objects, scene = session.installed, rules = session.rules;
  session.setVisible("b", false);
  assert.notEqual(session.objects, before);
  assert.equal(before[1].visible, true); // the array before is never changed
  assert.equal(session.objects[0], before[0]);
  assert.equal(session.objects[2], before[2]);
  assert.deepEqual(session.objects.map((o) => o.visible), [true, false, true]);
  assert.equal(session.objects[1].name, "b");
  assert.equal(session.objects[1].scene, B);
  assert.equal(session.objects[1].kind, "structure");
  const hidden = session.objects;
  session.setVisible("b", false);
  assert.notEqual(session.objects, hidden);
  assert.deepEqual(session.objects.map((o) => o.visible), [true, false, true]);
  assert.throws(() => session.setVisible("d", true), /'d'/);
  assert.deepEqual(log, ["objects", "objects"]);
  assert.equal(session.installed, scene);
  assert.equal(session.rules, rules);
});

const ids = (session: Session) => session.objects.map((o) => o.id);

test("an object keeps its id while it is open: added to, copied from, replaced, hidden, its neighbours closed", () => {
  const { session } = threeObjects();
  const [a, b, c] = ids(session);
  assert.equal(new Set([a, b, c]).size, 3);
  session.add(part("d", B));
  const d = ids(session)[3];
  assert.deepEqual(ids(session), [a, b, c, d]);
  session.copy("e", bits(0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0), MADE);
  const e = ids(session)[4];
  assert.deepEqual(ids(session), [a, b, c, d, e]);
  session.replace("b", A, () => []);
  session.replace("e", C, () => []);
  assert.deepEqual(ids(session), [a, b, c, d, e]);
  session.setVisible("c", false);
  session.setVisible("c", true);
  assert.deepEqual(ids(session), [a, b, c, d, e]);
  session.remove("a");
  session.remove("d");
  assert.deepEqual(ids(session), [b, c, e]);
});

test("an id is never given twice: not to an object of a name closed, nor to a scene opened again", () => {
  const { session } = logged();
  const given: number[] = [];
  const opened = () => given.push(...ids(session).filter((id) => !given.includes(id)));
  session.install(A); // one object, the scene itself
  opened();
  session.install(A); // the very scene opened again is another object
  opened();
  assert.equal(given.length, 2);
  const { scene, parts } = composed(part("a", A), part("b", B));
  session.install(scene, [], parts);
  opened();
  assert.equal(given.length, 4);
  session.remove("b");
  session.add(part("b", B)); // its name and its scene, another object
  opened();
  assert.equal(given.length, 5);
  session.copy("copy", bits(1, 0, 0, 0, 0), MADE);
  opened();
  session.remove("copy");
  session.copy("copy", bits(1, 0, 0, 0, 0), MADE);
  opened();
  assert.equal(given.length, 7);
  for (const name of ["a", "b", "copy"]) session.remove(name); // nothing left open
  session.add(part("a", A));
  opened();
  assert.equal(given.length, 8);
  assert.equal(new Set(given).size, 8);
});

test("the ids of the objects ascend along the list of objects, whatever is opened, added, copied, replaced or closed", () => {
  const { session } = threeObjects();
  const ascending = () => {
    const now = ids(session);
    for (let k = 1; k < now.length; k++) assert.ok(now[k - 1] < now[k], `ids ${now.join(", ")}`);
  };
  ascending();
  session.add(part("d", B));
  ascending();
  session.copy("e", bits(0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0), MADE);
  ascending();
  session.replace("b", A, () => []);
  ascending();
  session.remove("a");
  session.add(part("a", A)); // a name closed, opened again: the last
  ascending();
  assert.deepEqual(names(session), ["b", "c", "d", "e", "a"]);
  session.rename("c", "cee");
  session.setVisible("d", false);
  ascending();
  const { scene, parts } = composed(part("x", A), part("y", B), part("z", C));
  session.install(scene, [], parts);
  ascending();
});

test("an object's atoms are those it owns: hidden and copy read the owners of a composition", () => {
  const { session } = threeObjects();
  const scene = session.installed!;
  assert.deepEqual(scene.header.objects, ["a", "b", "c"]);
  assert.deepEqual([...scene.atomOwners!], [0, 0, 0, 1, 1, 2, 2, 2, 2]);
  session.setVisible("c", false);
  assert.deepEqual(session.hidden, bits(0, 0, 0, 0, 0, 1, 1, 1, 1));
  session.setVisible("c", true);
  assert.deepEqual(session.copy("d", bits(0, 0, 0, 1, 0, 0, 0, 0, 1), MADE).from, ["b", "c"]);
  assert.deepEqual(placed(session.installed!), [["a", 0, 3], ["b", 3, 2], ["c", 5, 4], ["d", 9, 2]]);
  assert.deepEqual([...session.installed!.atomOwners!], [0, 0, 0, 1, 1, 2, 2, 2, 2, 3, 3]);
  session.setVisible("d", false);
  assert.deepEqual(session.hidden, bits(0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1));
});

test("the same structure twice: closing one leaves the rules, the selection and the pick on the other's own atoms", () => {
  const { session } = logged();
  const { scene, parts } = composed(part("one", A), part("two", A));
  session.install(scene, [], parts);
  session.addRule({ kind: "show", value: false }, "of one", bits(1, 1, 0, 0, 0, 0));
  session.addRule({ kind: "show", value: false }, "of both", bits(1, 0, 0, 0, 0, 1));
  session.setSelection({ scene, mask: bits(0, 1, 0, 0, 0, 0), atoms: 1, residues: 1, text: "sel" });
  session.setPick(1);
  session.remove("one");
  assert.deepEqual(session.rules.map((r) => [r.text, [...r.mask]]), [["of both", [0, 0, 1]]]);
  assert.equal(session.selection, null);
  assert.equal(session.picked, null);
});

test("hidden marks the atoms of the objects not visible, or is null; drawRules appends a rule hiding them", () => {
  const empty = new Session({ ...DEFAULT_STYLE }, "studio");
  assert.equal(empty.hidden, null);
  assert.deepEqual(empty.drawRules, []);
  const { session } = threeObjects();
  assert.equal(session.hidden, null);
  assert.equal(session.drawRules, session.rules);
  session.setVisible("b", false);
  const hidden = session.hidden;
  assert.deepEqual(hidden, bits(0, 0, 0, 1, 1, 0, 0, 0, 0));
  const draw = session.drawRules;
  assert.equal(draw.length, 3);
  assert.equal(draw[0], session.rules[0]);
  assert.equal(draw[1], session.rules[1]);
  assert.deepEqual(draw[2], { kind: "show", value: false, text: "hidden objects", mask: hidden, away: true });
  assert.equal(draw[2].mask, hidden);
  assert.equal(session.rules.length, 2); // the rules themselves stay
  session.setVisible("c", false);
  assert.deepEqual(session.hidden, bits(0, 0, 0, 1, 1, 1, 1, 1, 1));
  session.setVisible("b", true);
  session.setVisible("c", true);
  assert.equal(session.hidden, null);
  assert.equal(session.drawRules, session.rules);
});

test("hidden and drawRules keep their identity until the rules, the objects or the installed scene change", () => {
  const { session } = threeObjects();
  session.setVisible("a", false);
  const hidden = session.hidden, draw = session.drawRules;
  assert.equal(session.hidden, hidden);
  assert.equal(session.drawRules, draw);
  session.setStyle({ ...DEFAULT_STYLE });
  session.setLook("paper");
  session.setPick(1);
  session.clearSelection();
  assert.equal(session.hidden, hidden);
  assert.equal(session.drawRules, draw);

  session.addRule({ kind: "show", value: true }, "more", bits(1, 1, 1, 1, 1, 1, 1, 1, 1)); // the rules change
  const afterRule = session.drawRules;
  assert.notEqual(afterRule, draw);
  assert.equal(afterRule.length, 4);
  assert.equal(afterRule[3].mask, session.hidden);
  assert.equal(session.drawRules, afterRule);

  session.setVisible("a", false); // the objects change, even to the same visibility
  const renewed = session.hidden;
  assert.notEqual(renewed, hidden);
  assert.deepEqual(renewed, hidden);
  assert.notEqual(session.drawRules, afterRule);

  session.remove("c"); // the installed scene changes
  assert.deepEqual(session.hidden, bits(1, 1, 1, 0, 0));
  const draw2 = session.drawRules;
  assert.equal(session.drawRules, draw2);
  session.remove("a"); // the hidden object goes
  assert.equal(session.hidden, null);
  assert.equal(session.drawRules, session.rules);
});

// Named sets: selections with a name, following the selection's paths.

/** A session that logs the 'sets' event only. */
function setsLogged(): { session: Session; log: string[] } {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const log: string[] = [];
  session.on("sets", () => log.push(session.sets.map((s) => s.name).join(",")));
  return { session, log };
}

test("defineSet appends a set, or replaces one of that name in any case in its place with the new spelling; 'sets' each time", () => {
  const { session, log } = setsLogged();
  session.install(A);
  log.length = 0;
  assert.equal(session.sets.length, 0);
  session.defineSet("pocket", selectionOn(A, "index 0 2"));
  session.defineSet("lig", { ...selectionOn(A, "index 1"), mask: bits(0, 1, 0), atoms: 1 });
  const before = session.sets;
  assert.deepEqual(session.sets.map((s) => [s.name, s.text]), [["pocket", "index 0 2"], ["lig", "index 1"]]);
  session.defineSet("Pocket", { ...selectionOn(A, "index 0"), mask: bits(1, 0, 0), atoms: 1 });
  assert.notEqual(session.sets, before); // replaced, never changed
  assert.deepEqual(before.map((s) => s.name), ["pocket", "lig"]);
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, [...s.mask], s.atoms]),
    [["Pocket", "index 0", [1, 0, 0], 1], ["lig", "index 1", [0, 1, 0], 1]]);
  assert.equal(session.sets[0].scene, A);
  assert.equal("frame" in session.sets[0], false);
  assert.equal(session.setNamed("POCKET"), session.sets[0]);
  assert.equal(session.setNamed("LIG")?.name, "lig");
  assert.equal(session.setNamed("site"), null);
  assert.deepEqual(log, ["pocket", "pocket,lig", "Pocket,lig"]);
});

test("undefineSet removes the set of that name in any case and says so; none changes nothing and emits nothing", () => {
  const { session, log } = setsLogged();
  session.install(A);
  session.defineSet("pocket", selectionOn(A));
  session.defineSet("lig", selectionOn(A));
  log.length = 0;
  assert.equal(session.undefineSet("POCKET"), true);
  assert.deepEqual(session.sets.map((s) => s.name), ["lig"]);
  const sets = session.sets;
  assert.equal(session.undefineSet("pocket"), false);
  assert.equal(session.sets, sets);
  assert.deepEqual(log, ["lig"]);
});

test("the sets are no part of the selection: setSelection, clearSelection, back and resetRules leave them", () => {
  const { session, log } = setsLogged();
  session.install(A);
  session.defineSet("pocket", selectionOn(A));
  log.length = 0;
  const sets = session.sets;
  session.setSelection(selectionOn(A, "index 0"));
  session.clearSelection();
  session.back();
  session.resetRules();
  assert.equal(session.sets, sets);
  assert.deepEqual(log, []);
});

test("install clears the sets, or takes those given; it emits 'sets'", () => {
  const { session, log } = setsLogged();
  session.install(A);
  session.defineSet("pocket", selectionOn(A));
  log.length = 0;
  session.install(B);
  assert.equal(session.sets.length, 0);
  const given = [{ ...selectionOn(B, "index 0"), mask: bits(1, 0), atoms: 1, name: "first" }];
  session.install(B, [], undefined, null, given);
  assert.equal(session.sets, given); // nothing using within: the very array
  assert.deepEqual(log, ["", "first"]);
});

test("a trajectory installed fixes its sets using within at frame 1, as the selection", () => {
  const { session } = setsLogged();
  const still = sceneOf("md", [0, 0, 1]);
  const md: Scene = { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } };
  const near = { scene: md, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: "within 1 of index 0", name: "near" };
  const plain = { ...near, text: "index 0-1", name: "plain" };
  session.install(md, [], undefined, null, [near, plain]);
  assert.deepEqual(session.sets, [{ ...near, frame: 1 }, plain]);
  assert.equal(session.sets[1], plain);
});

test("add and remove carry each set's mask as the selection's, dropping a set left with no atoms", () => {
  const { session, log } = threeObjects();
  const scene = session.installed!;
  session.defineSet("ab", { scene, mask: bits(1, 0, 0, 0, 1, 0, 0, 0, 0), atoms: 2, residues: 2, text: "sab" });
  session.defineSet("c", { scene, mask: bits(0, 0, 0, 0, 0, 0, 1, 1, 0), atoms: 2, residues: 1, text: "sc" });
  const seen: string[] = [];
  session.on("sets", () => seen.push(session.sets.map((s) => s.name).join(",")));
  log.length = 0;
  session.add(part("d", B));
  let installed = session.installed!;
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, [...s.mask], s.atoms, s.residues, s.scene === installed]), [
    ["ab", "sab", [1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], 2, 2, true],
    ["c", "sc", [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0], 2, 1, true],
  ]);
  session.remove("a");
  installed = session.installed!;
  assert.deepEqual(session.sets.map((s) => [s.name, [...s.mask], s.atoms, s.residues, s.scene === installed]), [
    ["ab", [0, 1, 0, 0, 0, 0, 0, 0], 1, 1, true],
    ["c", [0, 0, 0, 1, 1, 0, 0, 0], 2, 1, true],
  ]);
  session.remove("c"); // c's set has no atoms left
  assert.deepEqual(session.sets.map((s) => [s.name, [...s.mask]]), [["ab", [0, 1, 0, 0]]]);
  assert.deepEqual(seen, ["ab,c", "ab,c", "ab"]);
});

test("replace reads each set's text again, carries one that cannot be read, and drops one left with no atoms", () => {
  const { session, log } = setsLogged();
  const { scene: before, parts } = composed(part("a", A, "poses"));
  session.install(before, [], parts);
  session.defineSet("first", { scene: before, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: "resi 1" });
  session.defineSet("broken", { scene: before, mask: bits(1, 0, 0), atoms: 1, residues: 1, text: "(" });
  session.defineSet("second", { scene: before, mask: bits(0, 0, 1), atoms: 1, residues: 1, text: "resi 2" });
  session.defineSet("near", { scene: before, mask: bits(1, 1, 0), atoms: 2, residues: 1, text: "within 1 of index 0" });
  log.length = 0;
  session.followFrames(() => 7);
  session.replace("a", C, () => []);
  // C has one residue: 'resi 2' selects no atoms there.
  assert.deepEqual(session.sets.map((s) => [s.name, s.text, [...s.mask], s.atoms, s.residues, s.scene === C, s.frame]),
    [["first", "resi 1", [1, 1, 1, 1], 4, 1, true, undefined], ["broken", "(", [1, 0, 0, 0], 1, 1, true, undefined], ["near", "within 1 of index 0", [1, 1, 0, 0], 2, 1, true, 7]]);
  assert.deepEqual(log, ["first,broken,near"]);
});

test("closing the last object clears the sets", () => {
  const { session, log } = setsLogged();
  session.install(A);
  session.defineSet("pocket", selectionOn(A));
  log.length = 0;
  session.remove("scene");
  assert.equal(session.sets.length, 0);
  assert.deepEqual(log, [""]);
});

test("on a trajectory a set whose text uses within is fixed at the frame shown when defined; chosenAt names a mask's", () => {
  const { session } = setsLogged();
  const scene = sceneNamed("md");
  session.install(scene);
  let frame = 3;
  session.followFrames(() => frame);
  session.defineSet("near", selectionOn(scene, "within 2 of index 0"));
  session.defineSet("plain", selectionOn(scene, "index 0"));
  frame = 5;
  const kept = bits(1, 1, 1);
  session.chosenAt(kept, 3);
  session.defineSet("made", { ...selectionOn(scene, "(within 2 of index 0) or index 4"), mask: kept });
  assert.deepEqual(session.sets.map((s) => [s.name, s.frame]), [["near", 3], ["plain", undefined], ["made", 3]]);
  // A set given with its frame keeps it.
  session.defineSet("given", { ...selectionOn(scene, "within 1 of index 0"), frame: 2 });
  assert.equal(session.setNamed("given")?.frame, 2);
});

test("an off rule is carried off when an object is added or closed, a pose's mark kept, and through its frame", () => {
  const { session } = threeObjects();
  session.setRuleOff(1, true);
  session.markPoseRule(session.rules[1], 2);
  session.add(part("d", B));
  assert.deepEqual(texts(session), ["ra", "rbc (off)"]);
  assert.deepEqual([...session.rules[1].mask], [0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]);
  assert.equal(session.poseRuleOf(session.rules[1]), 2);
  session.remove("a");
  assert.deepEqual(texts(session), ["rbc (off)"]);
  assert.equal(session.poseRuleOf(session.rules[0]), 2);
  // On a trajectory: fixed at the frame shown, off; carried with its frame, off; the trajectory closed, no frame, off.
  const still = sceneOf("md", [0, 1]);
  const md: Scene = { ...still, header: { ...still.header, trajectory: { frames: 10, time: 0 } } };
  session.install(A, [], [part("a", A)]);
  session.add(part("md", md, "trajectory"));
  let frame: number | null = 3;
  session.followFrames(() => frame);
  session.addRule({ kind: "show", value: false }, "within 2 of index 0", bits(1, 1, 0, 0, 0));
  session.setRuleOff(0, true);
  assert.deepEqual([session.rules[0].frame, session.rules[0].off], [3, true]);
  session.add(part("b", B));
  assert.deepEqual([session.rules[0].frame, session.rules[0].off], [3, true]);
  session.remove("b");
  frame = null;
  session.remove("md");
  assert.deepEqual([session.rules[0].text, "frame" in session.rules[0], session.rules[0].off],
    ["within 2 of index 0", false, true]);
  // A trajectory installed with an off rule using within fixes it at frame 1, off.
  const rule: Rule = { kind: "show", value: false, text: "within 2 of index 0", mask: bits(1, 0), off: true };
  session.install(md, [rule], [part("md", md, "trajectory")]);
  assert.deepEqual([session.rules[0].frame, session.rules[0].off], [1, true]);
});

test("rename: the listeners of onRename see a closed one of the new name renamed first, the object renamed after", () => {
  const { session } = threeObjects();
  const [a, b, c] = session.objects;
  session.copy("d", bits(0, 1, 0, 0, 0, 0, 0, 0, 0), { text: "object a", context: [],
    before: [a, b, c].map(({ id, name }) => ({ id, name })) });
  session.remove("a");
  assert.deepEqual(session.closed.map((o) => o.name), ["a"]);
  const seen: string[][] = [];
  session.onRename(() => seen.push([...names(session), "|", ...session.closed.map((o) => o.name)]));
  session.rename("c", "a");
  assert.deepEqual(seen, [["b", "c", "d", "|", "a-1"]]);
  assert.deepEqual([names(session), session.closed.map((o) => o.name)], [["b", "a", "d"], ["a-1"]]);
});
