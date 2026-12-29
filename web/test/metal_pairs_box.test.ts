import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { type BondHost, registerBondCommands, type SceneBonds } from "../src/session/bond_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { mountMetalPairs } from "../src/ui/metal_pairs.ts";

/** A stand-in for an element of the page. */
class Element extends EventTarget {
  textContent = "";
  title = "";
  checked = false;
  hidden = true;
}

const IDS = ["metal-metal-row", "metal-metal", "metal-metal-label"] as const;
const CLUSTER: SceneBonds = { drawn: 12, partial: 0, byHand: 0, elements: [26, 16],
  pairs: { count: 6, of: "Fe-Fe", shortest: 2.68, longest: 2.88 } };
const WATER: SceneBonds = { drawn: 2, partial: 0, byHand: 0, pairs: null, elements: [8, 1, 1] };

/** The box on stand-ins, with the command as the app wires them; `lines` has what the box sends, `open` shows another
 * scene. */
function mounted(t: TestContext, first: SceneBonds | null) {
  const page = Object.fromEntries(IDS.map((id) => [id, new Element()])) as Record<(typeof IDS)[number], Element>;
  Object.defineProperty(globalThis, "document", { configurable: true,
    value: { getElementById: (id: (typeof IDS)[number]) => page[id] } });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const commands = new Commands(), lines: string[] = [];
  let bonds = first, metalMetal = false;
  const host: BondHost = { get bonds() { return bonds; }, get metalMetal() { return metalMetal; },
    choose: (on) => {
      metalMetal = on;
      show();
    },
    reset: () => undefined };
  const show = mountMetalPairs({ host, dispatch: (line) => {
    lines.push(line);
    commands.dispatch(line, "panel");
  } });
  registerBondCommands(commands, host);
  const [row, box, label] = IDS.map((id) => page[id]);
  const shown = () => (row.hidden ? null : [box.checked, label.textContent]);
  const tick = (checked: boolean) => {
    box.checked = checked;
    box.dispatchEvent(new Event("change"));
  };
  const open = (scene: SceneBonds | null) => {
    bonds = scene;
    show();
  };
  return { row, box, commands, lines, shown, tick, open };
}

test("the box sends the command's line, and reads what holds then", (t) => {
  const { row, box, lines, shown, tick } = mounted(t, CLUSTER);
  assert.deepEqual(shown(), [false, "Fe-Fe contacts (6 not drawn)"]);
  assert.equal(box.title, "Draw the Fe-Fe contacts as bonds · bonds metal-metal on");
  tick(true);
  assert.deepEqual(shown(), [true, "Fe-Fe contacts (6 drawn)"]);
  assert.equal(box.title, "Leave the Fe-Fe contacts out · bonds metal-metal off");
  assert.equal(row.title, box.title);
  tick(false);
  assert.deepEqual(shown(), [false, "Fe-Fe contacts (6 not drawn)"]);
  assert.deepEqual(lines, ["bonds metal-metal on", "bonds metal-metal off"]);
});

test("the box follows the console, and is shown only while the scene has pairs", (t) => {
  const { commands, lines, shown, open } = mounted(t, null);
  assert.equal(shown(), null);
  open(WATER);
  assert.equal(shown(), null);
  commands.dispatch("bonds metal-metal on", "console");
  assert.equal(shown(), null);
  open(CLUSTER);
  assert.deepEqual(shown(), [true, "Fe-Fe contacts (6 drawn)"]);
  commands.dispatch("bonds metal-metal off", "console");
  assert.deepEqual(shown(), [false, "Fe-Fe contacts (6 not drawn)"]);
  assert.deepEqual(lines, []);
});

test("a line refused leaves what held", (t) => {
  const { box, tick, open } = mounted(t, CLUSTER);
  open(null);
  tick(true);
  assert.equal(box.checked, false);
});

test("the page has the box at the end of the Orbital section, its row hidden until a scene has pairs", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const section = /<section id="orbital-panel"[^]*?<\/section>/.exec(html)![0];
  assert.match(section, /<label class="check" id="metal-metal-row" hidden>.*<\/label>\s*<\/section>$/);
  for (const id of IDS) assert.ok(section.includes(`id="${id}"`), id);
  const css = readFileSync(new URL("../static/skins/taller/skin.css", import.meta.url), "utf8");
  assert.match(css, /#metal-metal-row\[hidden\] \{ display: none; \}/);
});
