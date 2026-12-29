import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { SceneBonds } from "../src/session/bond_commands.ts";
import { Session } from "../src/session/session.ts";
import { mountBondPair } from "../src/ui/bond_pair.ts";

/** A stand-in for an element of the page. */
class Element extends EventTarget {
  textContent = "";
  hidden = true;
}

const BUTTONS = { "bond-whole": "bond selected", "bond-partial": "bond partial selected", "bond-none": "unbond selected" };
const BONDS: SceneBonds = { drawn: 1, partial: 0, byHand: 0, pairs: null, elements: [6, 1, 6] };

/** Three atoms: C1, H2, C3. */
function molecule(): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "m", atoms: 3, bonds: 0, residues: 1,
      bounds: [[0, 0, 0], [2, 0, 0]], box: null, categories: ["other"],
      names: { atoms: ["C1", "H2", "C3"], residues: ["MOL"], chains: [""] }, arrays: {} },
    positions: new Float32Array(9), elements: Uint8Array.of(6, 1, 6), categories: new Uint8Array(3),
    radii: new Float32Array(3).fill(1.5), residueIndex: new Uint32Array(3), bonds: new Uint32Array(0),
    atomNames: Uint16Array.of(0, 1, 2), residueNames: new Uint16Array(1), residueChains: new Uint16Array(1),
    residueNumbers: Int32Array.of(1),
  };
}

/** The row on stand-ins: `open` installs a scene, a calculation's or not, `select` atoms of it. */
function mounted(t: TestContext) {
  const page = new Map(["bond-pair", "bond-pair-atoms", ...Object.keys(BUTTONS)].map((id) => [id, new Element()]));
  Object.defineProperty(globalThis, "document", { configurable: true, value: { getElementById: (id: string) => page.get(id) } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), lines: string[] = [];
  let bonds: SceneBonds | null = null;
  mountBondPair({ host: { session, get bonds() { return bonds; } }, dispatch: (line) => lines.push(line) });
  const open = (calculation: boolean) => {
    bonds = calculation ? BONDS : null;
    session.install(molecule());
  };
  const select = (...atoms: number[]) => session.setSelection({ scene: session.installed!, text: "these",
    mask: Uint8Array.from({ length: 3 }, (_, i) => (atoms.includes(i) ? 1 : 0)), atoms: atoms.length, residues: 1 });
  const shown = () => (page.get("bond-pair")!.hidden ? null : page.get("bond-pair-atoms")!.textContent);
  return { page, lines, open, select, shown };
}

test("the row is shown only while exactly two atoms of a calculation are selected, with their names", (t) => {
  const { open, select, shown } = mounted(t);
  assert.equal(shown(), null);
  open(true);
  assert.equal(shown(), null);
  select(1, 2);
  assert.equal(shown(), "H2-C3");
  select(0, 1, 2);
  assert.equal(shown(), null);
  select(0, 2);
  assert.equal(shown(), "C1-C3");
  select(1);
  assert.equal(shown(), null);
  select(0, 1);
  open(true); // another scene, nothing selected on it
  assert.equal(shown(), null);
  open(false);
  select(0, 1);
  assert.equal(shown(), null);
});

test("each button sends its line", (t) => {
  const { page, lines } = mounted(t);
  for (const id of Object.keys(BUTTONS)) page.get(id)!.dispatchEvent(new Event("click"));
  assert.deepEqual(lines, Object.values(BUTTONS));
});

test("the page has the row just before the metals' box, hidden, each button titled with its line", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const row = /<div id="bond-pair"[^>]* hidden>[^]*?<\/div>\s*<label class="check" id="metal-metal-row"/.exec(html)?.[0];
  assert.ok(row);
  const buttons = [...row.matchAll(/<button id="([^"]*)" title="[^"]* · ([^"]*)">([^<]*)<\/button>/g)];
  assert.deepEqual(buttons.map((m) => [m[1], m[2]]), Object.entries(BUTTONS));
  assert.deepEqual(buttons.map((m) => m[3]), ["Bond", "Partial", "None"]);
  const css = readFileSync(new URL("../static/skins/taller/skin.css", import.meta.url), "utf8");
  assert.match(css, /#bond-pair\[hidden\][^{}]*\{ display: none; \}/);
});
