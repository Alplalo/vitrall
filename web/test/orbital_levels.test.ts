// The levels in the Orbital section (ui/orbital_levels.ts), as the app wires them (app/levels.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createLevels } from "../src/app/levels.ts";
import type { Opening } from "../src/app/opening.ts";
import { type Electrons, levelColumns, type LevelOrbital } from "../src/core/levels.ts";
import { LOBE_LOOK, type LobeLook } from "../src/core/lobes.ts";
import type { Scene } from "../src/core/scene.ts";
import { Commands } from "../src/session/commands.ts";
import { levelsImageLine, mountOrbitalLevels } from "../src/ui/orbital_levels.ts";

/** A stand-in for an element of the page. */
class Element extends EventTarget {
  tag: string;
  textContent = "";
  title = "";
  value = "";
  hidden = false;
  checked = false;
  disabled = false;
  readonly parentElement = { title: "" };
  readonly classes = new Set<string>();
  readonly attributes = new Map<string, string>();
  children: Element[] = [];
  readonly classList = { toggle: (name: string, on: boolean) => { this.classes[on ? "add" : "delete"](name); } };
  constructor(tag = "div") {
    super();
    this.tag = tag;
  }
  set className(names: string) { for (const name of names.split(" ").filter(Boolean)) this.classes.add(name); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  click() { this.dispatchEvent(new Event("click")); }
}

/** For the test's length, a page of stand-ins, each made as it is asked for. */
function pageOf(t: TestContext) {
  const page = new Map<string, Element>();
  const at = (id: string) => page.get(id) ?? page.set(id, new Element()).get(id)!;
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { getElementById: at, createElement: (tag: string) => new Element(tag) } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const columns = () => at("levels-columns").children;
  const buttons = () => columns().flatMap((column) => column.children.filter(({ tag }) => tag === "button"));
  return { at, columns, buttons,
    open: () => [!at("levels-body").hidden, at("levels-toggle").attributes.get("aria-expanded")],
    marked: () => buttons().filter((b) => b.classes.has("is-selected")).map((b) => b.title) };
}

const CLOSED: LevelOrbital[] = [["HOMO-1", 2, -0.7], ["HOMO", 2, -0.5], ["LUMO", 0, 0.1234]].map(([label, n, e]) =>
  ({ label, occupation: n, energy: e }) as LevelOrbital);
const OPEN: LevelOrbital[] = [["alpha-HOMO", 1, -0.5], ["alpha-LUMO", 0, 0.1], ["beta-HOMO", 1, -0.4], ["beta-LUMO", 0, 0.2]]
  .map(([label, n, e]) => ({ label, occupation: n, energy: e }) as LevelOrbital);

test("a row has the name, the electrons and the energy of its level; the one shown is marked, and a gap parts the filled", (t) => {
  const { at, columns, buttons, open, marked } = pageOf(t), lines: string[] = [];
  const show = mountOrbitalLevels((line) => lines.push(line), () => "water");
  assert.deepEqual(open(), [false, "false"]);
  assert.equal(at("levels-toggle").title, "List the levels with their electrons · levels on");
  const levels = levelColumns(CLOSED), shown = { columns: levels, electrons: { alpha: 2, beta: 2 }, current: 1 };
  show(shown);
  assert.deepEqual(open(), [true, "true"]);
  assert.equal(at("levels-toggle").title, "Put the levels away · levels off");
  assert.equal(at("levels-electrons").textContent, "4 electrons: 2 ↑ and 2 ↓");
  assert.deepEqual(columns().map((column) => column.children.map(({ tag }) => tag)), [["button", "button", "button"]]);
  assert.deepEqual(buttons().map((b) => b.children.map((s) => s.textContent)),
    [["LUMO", "", "0.123"], ["HOMO", "↑↓", "-0.500"], ["HOMO-1", "↑↓", "-0.700"]]);
  assert.deepEqual(buttons().map((b) => b.classes.has("level-apart")), [false, true, false]);
  assert.deepEqual(marked(), ["Show HOMO · orbital 2"]);
  // Another orbital, whoever chose it: the rows are the same ones, so the one clicked keeps the focus.
  const before = buttons();
  show({ ...shown, current: 0 });
  assert.deepEqual(marked(), ["Show HOMO-1 · orbital 1"]);
  assert.deepEqual(buttons().map((b) => b.attributes.get("aria-current")), ["false", "false", "true"]);
  assert.ok(buttons().every((b, k) => b === before[k]));
  show(null);
  assert.deepEqual(open(), [false, "false"]);
});

test("each control sends its line: the button what it would change, a level its orbital, Save image the scene's name", (t) => {
  const { at, buttons } = pageOf(t), lines: string[] = [];
  const show = mountOrbitalLevels((line) => lines.push(line), () => "water");
  at("levels-toggle").click();
  show({ columns: levelColumns(CLOSED), electrons: { total: 4 }, current: 1 });
  at("levels-toggle").click();
  for (const button of buttons()) button.click();
  at("levels-save").click();
  assert.deepEqual(lines, ["levels on", "levels off", "orbital 3", "orbital 2", "orbital 1", "levels png water-levels"]);
});

test("two spins are two columns with their heads, set closer where occupations are in words", (t) => {
  const { at, columns, buttons, marked } = pageOf(t);
  const show = mountOrbitalLevels(() => undefined, () => "water");
  show({ columns: levelColumns(OPEN), electrons: { alpha: 1, beta: 1 }, current: 2 });
  assert.deepEqual(columns().map(({ children: [head] }) => [head.tag, head.textContent]), [["h3", "alpha ↑"], ["h3", "beta ↓"]]);
  assert.deepEqual(buttons().map((b) => b.children[1].textContent), ["", "↑", "", "↓"]);
  assert.deepEqual(marked(), ["Show HOMO · orbital 3"]);
  const close = () => at("levels-columns").classes.has("levels-close");
  assert.equal(close(), false);
  show({ columns: levelColumns(OPEN.map((o) => ({ ...o, occupation: 0.4 }))), electrons: { total: 1.6 }, current: 0 });
  assert.equal(close(), true);
  show({ columns: levelColumns(CLOSED.map((o) => ({ ...o, occupation: 1.4 }))), electrons: { total: 4.2 }, current: 0 });
  assert.equal(close(), false);
});

test("Save image gives a name that png's rule takes, whatever the scene's", () => {
  assert.equal(levelsImageLine("water"), "levels png water-levels");
  assert.equal(levelsImageLine("fe4s4.v2"), "levels png fe4s4-v2-levels");
  assert.equal(levelsImageLine("x".repeat(80)), `levels png ${"x".repeat(57)}-levels`);
  assert.equal(levelsImageLine(""), "levels png levels");
});

test("wired, the panel follows the command, the orbital chosen and the scene, and the choice stays", (t) => {
  const { at, buttons, marked, open } = pageOf(t);
  const scenes = [CLOSED, OPEN].map((orbitals) => ({ scene: {} as Scene, bounds: [[0, 0, 0], [1, 1, 1]],
    orbital: { current: 1, data: { orbitals, electrons: { alpha: 2, beta: 2 } as Electrons } } }) as unknown as Opening["loaded"]);
  const opening = { loaded: scenes[0], withOrbitals: true, lobes: LOBE_LOOK, orbital: 1, orbitalFrame: null as number | null,
    lobesDrawn: true, chooseLobes(look: LobeLook) { this.lobes = look; } };
  const commands = new Commands(), session = { installed: scenes[0]!.scene as Scene | null };
  const say = (line: string) => commands.dispatch(line, "console");
  const levels = createLevels({ commands, opening, session, stage: { presented: "water" }, dispatch: say, family: () => "Sans" });
  levels.show();
  assert.deepEqual(open(), [false, "false"]);
  at("levels-toggle").click();
  assert.deepEqual([open(), marked()], [[true, "true"], ["Show HOMO · orbital 2"]]);
  opening.orbital = 2;
  levels.show();
  assert.deepEqual(marked(), ["Show LUMO · orbital 3"]);
  opening.loaded = null; // a structure: the section is hidden, and the choice held
  levels.show();
  assert.equal(say("levels")?.ok, false);
  Object.assign(opening, { loaded: scenes[1], orbital: 0 });
  levels.show();
  assert.deepEqual([open(), buttons().length, marked()], [[true, "true"], 4, ["Show HOMO · orbital 1"]]);
  say("levels off");
  assert.deepEqual(open(), [false, "false"]);

  // The name is of the scene installed alone: the one loaded is the one before while another is being opened.
  assert.equal(levels.caption(), null);
  say("lobes label on");
  assert.equal(at("lobes-label").checked, true);
  assert.equal(levels.caption(), null);
  session.installed = scenes[1]!.scene;
  Object.assign(scenes[1]!.scene, { positions: new Float32Array(3) });
  assert.equal(levels.caption()?.text, "alpha-LUMO");
  opening.lobesDrawn = false; // others being built
  assert.equal(levels.caption(), null);
});

test("the page has the levels under the orbitals' menu, put away, their buttons titled with their lines", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const part = /<select id="orbital"><\/select>\s*(<button id="levels-toggle"[^]*?)<label for="iso">/.exec(html)?.[1] ?? "";
  assert.match(part, /^<button id="levels-toggle" aria-expanded="false" aria-controls="levels-body" title="[^"]* · levels on">Levels</);
  assert.match(part, /<div id="levels-body" hidden>[^]*id="levels-electrons"[^]*id="levels-columns"[^]*id="levels-save"/);
  assert.match(part, /<button id="levels-save" title="[^"]* · levels png NAME">Save image</);
});
