import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { LOBE_LOOK, type LobeLook } from "../src/core/lobes.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { SceneBonds } from "../src/session/bond_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { registerLobeCommands } from "../src/session/lobe_commands.ts";
import { Session } from "../src/session/session.ts";
import { mountOrbitalPanel, mountOrbitalSection, translucentLine, translucentTitle } from "../src/ui/orbital_panel.ts";

/** A stand-in for a control of the page. */
class Control extends EventTarget {
  value = "";
  textContent = "";
  title = "";
  checked = false;
  disabled = false;
  hidden = false;
  readonly parentElement = { title: "" };
}

const SWATCHES = ["occupied-positive", "occupied-negative", "empty-positive", "empty-negative"] as const;
const IDS = [...SWATCHES, "lobes-default", "lobes-translucent", "lobes-opacity", "lobes-opacity-row", "lobes-opacity-value",
  "lobes-label"] as const;

/** The panel on stand-ins, with the command as the app wires them; `lines` has what the panel sends. */
function mounted(t: TestContext) {
  const page = Object.fromEntries(IDS.map((id) => [id, new Control()])) as Record<(typeof IDS)[number], Control>;
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { getElementById: (id: (typeof IDS)[number]) => page[id] } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const commands = new Commands(), lines: string[] = [];
  let look: LobeLook = LOBE_LOOK;
  const show = mountOrbitalPanel({ look: () => look, dispatch: (line) => {
    lines.push(line);
    commands.dispatch(line, "panel");
  } });
  registerLobeCommands(commands, { shown: () => true, installed: () => true, get look() { return look; },
    choose: (next) => {
      look = next;
      show();
    } });
  /** The occupied orbitals' colours and the empty ones', whether Default can be pressed, Translucent and its opacity. */
  const shown = () => [...SWATCHES.map((id) => page[id].value), !page["lobes-default"].disabled,
    page["lobes-translucent"].checked, page["lobes-opacity-row"].hidden ? null : page["lobes-opacity"].value];
  const change = (id: (typeof IDS)[number], set: Partial<Control>) => {
    Object.assign(page[id], set);
    page[id].dispatchEvent(new Event("change"));
  };
  return { page, commands, lines, shown, change };
}

test("each control sends its line, and all show what holds then", (t) => {
  const { page, lines, shown, change } = mounted(t);
  const first = ["#e36b4f", "#4f87e3", "#e0a030", "#2a9d8f"], [, , ...empty] = first;
  assert.deepEqual(shown(), [...first, false, false, null]);
  change("occupied-positive", { value: "#112233" });
  assert.deepEqual(shown(), ["#112233", "#4f87e3", ...empty, true, false, null]);
  change("occupied-negative", { value: "#445566" });
  change("lobes-translucent", { checked: true });
  assert.deepEqual(shown(), ["#112233", "#445566", ...empty, true, true, "65"]);
  change("lobes-opacity", { value: "40" });
  assert.deepEqual(shown(), ["#112233", "#445566", ...empty, true, true, "40"]);
  page["lobes-default"].dispatchEvent(new Event("click"));
  assert.deepEqual(shown(), [...first, false, true, "40"]);
  change("lobes-translucent", { checked: false });
  assert.deepEqual(shown(), [...first, false, false, null]);
  assert.deepEqual(lines, ["lobes color occupied #112233 #4f87e3", "lobes color occupied #112233 #445566", "lobes opacity 65",
    "lobes opacity 40", "lobes color default", "lobes opacity 100"]);
});

test("the empty orbitals' row sends its own pair, and Default waits for either row", (t) => {
  const { lines, shown, change } = mounted(t);
  change("empty-negative", { value: "#445566" });
  assert.deepEqual(shown(), ["#e36b4f", "#4f87e3", "#e0a030", "#445566", true, false, null]);
  change("empty-positive", { value: "#112233" });
  assert.deepEqual(shown(), ["#e36b4f", "#4f87e3", "#112233", "#445566", true, false, null]);
  assert.deepEqual(lines, ["lobes color empty #e0a030 #445566", "lobes color empty #112233 #445566"]);
});

test("the controls follow a line from the console, and a line refused leaves what holds", (t) => {
  const { commands, lines, shown, change } = mounted(t);
  commands.dispatch("lobes color purple teal", "console");
  commands.dispatch("lobes opacity 80", "console");
  assert.deepEqual(shown(), ["#8a5cd6", "#3fa7a0", "#8a5cd6", "#3fa7a0", true, true, "80"]);
  commands.dispatch("lobes color empty red blue", "console");
  assert.deepEqual(shown(), ["#8a5cd6", "#3fa7a0", "#e0473c", "#3366ff", true, true, "80"]);
  assert.deepEqual(lines, []);
  change("lobes-opacity", { value: "5" });
  assert.deepEqual(shown(), ["#8a5cd6", "#3fa7a0", "#e0473c", "#3366ff", true, true, "80"]);
});

test("the exact percent is beside the range, following a drag, which sends its line as it ends", (t) => {
  const { page, commands, lines, change } = mounted(t);
  const percent = () => page["lobes-opacity-value"].textContent;
  change("lobes-translucent", { checked: true });
  assert.equal(percent(), "65%");
  commands.dispatch("lobes opacity 67", "console"); // between two steps of the range
  assert.equal(percent(), "67%");
  lines.length = 0;
  for (const value of ["70", "75"]) {
    page["lobes-opacity"].value = value;
    page["lobes-opacity"].dispatchEvent(new Event("input"));
    assert.equal(percent(), `${value}%`);
  }
  assert.deepEqual(lines, []);
  change("lobes-opacity", {});
  assert.deepEqual([percent(), lines], ["75%", ["lobes opacity 75"]]);
  change("lobes-opacity", { value: "5" }); // refused: what holds
  assert.equal(percent(), "75%");
});

test("the box says what a click does, and its line", (t) => {
  assert.deepEqual([true, false].map(translucentLine), ["lobes opacity 65", "lobes opacity 100"]);
  const { page, change } = mounted(t), box = page["lobes-translucent"];
  assert.equal(box.title, "See what is behind the lobes through them · lobes opacity 65");
  change("lobes-translucent", { checked: true });
  assert.equal(box.title, "Draw the lobes solid · lobes opacity 100");
  assert.equal(box.parentElement.title, translucentTitle(true));
});

test("the box of the name sends its line, follows the console's, and says what a click does", (t) => {
  const { page, commands, lines, change } = mounted(t), box = page["lobes-label"];
  assert.equal(box.checked, false);
  assert.equal(box.title, "Name the orbital, with its electrons, under the molecule · lobes label on");
  change("lobes-label", { checked: true });
  assert.deepEqual([lines, box.checked], [["lobes label on"], true]);
  assert.equal(box.title, "Leave the orbital without its name · lobes label off");
  assert.equal(box.parentElement.title, box.title);
  commands.dispatch("lobes label off", "console");
  assert.equal(box.checked, false);
  commands.dispatch("lobes label on", "console");
  change("lobes-label", { checked: false });
  assert.deepEqual([lines, box.checked], [["lobes label on", "lobes label off"], false]);
});

/** The section on stand-ins, its scene three atoms: `open` installs one of a calculation with orbitals or without, or of
 * none, as the app does, `select` selects atoms of it. */
function section(t: TestContext) {
  const page = Object.fromEntries(["orbital-panel", "orbital-heading", "orbital-controls"].map((id) => [id, new Control()]));
  Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: (id: string) => page[id] } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  let bonds: SceneBonds | null = null, without = false;
  const show = mountOrbitalSection({ host: { session, get bonds() { return bonds; } }, withoutOrbitals: () => without });
  const pairs = (metals: boolean) => {
    bonds = { drawn: 1, partial: 0, byHand: 0, elements: [6, 26, 26],
      pairs: metals ? { count: 1, of: "Fe-Fe", shortest: 2.7, longest: 2.7 } : null };
    show();
  };
  const open = (kind: "orbitals" | "geometries" | "structure") => {
    without = kind === "geometries";
    bonds = null;
    if (kind !== "structure") pairs(false);
    session.install({ header: { atoms: 3, residues: 1, names: { atoms: ["C1"], residues: ["MOL"], chains: [""] } },
      atomNames: new Uint16Array(3), residueNames: new Uint16Array(1), residueChains: new Uint16Array(1),
      residueNumbers: Int32Array.of(1), residueIndex: new Uint32Array(3), positions: new Float32Array(9) } as unknown as Scene);
    show();
  };
  const select = (...atoms: number[]) => session.setSelection({ scene: session.installed!, text: "these",
    mask: Uint8Array.from({ length: 3 }, (_, i) => (atoms.includes(i) ? 1 : 0)), atoms: atoms.length, residues: 1 });
  /** The heading and whether the orbital's controls are there; null while the section is hidden. */
  const shown = () => (page["orbital-panel"].hidden ? null
    : [page["orbital-heading"].textContent, !page["orbital-controls"].hidden]);
  return { page, open, pairs, select, shown };
}

test("without orbitals the section is Molecule, there for two atoms selected or for its metals alone", (t) => {
  const { page, open, pairs, select, shown } = section(t);
  assert.equal(shown(), null); // nothing is open
  open("geometries");
  assert.equal(shown(), null);
  select(0, 1);
  assert.deepEqual(shown(), ["Molecule", false]);
  select(0, 1, 2);
  assert.equal(shown(), null);
  pairs(true); // another frame is shown
  assert.deepEqual(shown(), ["Molecule", false]);
  pairs(false);
  assert.equal(shown(), null);
  // One with orbitals: its opening shows the section, which a selection then leaves.
  open("orbitals");
  page["orbital-panel"].hidden = false;
  select(0);
  assert.deepEqual(shown(), ["Orbital", true]);
  open("structure");
  select(0, 1);
  assert.equal(shown(), null);
});

test("the page has every control, the others titled with their line", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  // What goes without orbitals: all but the heading, the bond of two atoms and the metals' box.
  const controls = /<h2 id="orbital-heading">Orbital<\/h2>\s*<div id="orbital-controls">([^]*)<\/div>\s*<div id="bond-pair"/.exec(html)![1];
  for (const id of ["orbital", "levels-toggle", "iso", ...IDS]) assert.ok(controls.includes(` id="${id}"`), id);
  assert.match(html, /id="lobes-opacity-value"[^]{0,60}<label class="check"><input type="checkbox" id="lobes-label"> Name and electrons</);
  const tag = (id: string) => new RegExp(`<[^>]*\\bid="${id}"[^>]*>`).exec(html)?.[0] ?? "";
  for (const id of IDS) assert.ok(tag(id), id);
  for (const id of SWATCHES) {
    const [kind, sign] = id.split("-");
    assert.match(tag(id), new RegExp(`type="color".* aria-label="${kind}, ${sign}" title="[^"]* ${kind} orbital's lobes where `
      + `it is ${sign} · lobes color ${kind} POSITIVE NEGATIVE"`, "i"));
  }
  assert.match(tag("lobes-default"), / · lobes color default"/);
  assert.match(tag("lobes-opacity"), /min="10" max="95" step="5"[^>]* · lobes opacity N"/);
  assert.match(tag("lobes-opacity-value"), /class="range-value"/);
});
