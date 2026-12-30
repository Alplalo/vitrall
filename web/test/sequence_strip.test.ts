// The sequence's strip (ui/sequence_strip.ts): the structure over the letters, its rows' names and how it starts, pure; then
// its presses, and what it makes, on a stand-in for the page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test,type TestContext } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { SS_COIL, SS_HELIX, SS_SHEET } from "../src/core/secondary.ts";
import { evaluateSelection, parseSelection, selectionSummary } from "../src/core/select.ts";
import type { SequenceRow } from "../src/core/sequence.ts";
import { Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";
import { COLUMN, LETTERS, mountSequence, openFrom, ROW, rowName, RULER, SEQUENCE_KEY, STRUCTURE, structurePaths }
  from "../src/ui/sequence_strip.ts";
import { Fake, fakePage } from "./fake_page.ts";
import { type Made, run, sceneOf } from "./made_residues.ts";

const H = SS_HELIX, E = SS_SHEET, C = SS_COIL;
const row = (cells: number[]): SequenceRow =>
  ({ band: 0, object: 0, name: "A", lettered: true, kind: "protein", cells: Int32Array.from(cells), ligands: [] });
/** The x at which each piece of a path begins. */
const starts = (d: string) => [...d.matchAll(/M([\d.]+)/g)].map((m) => Number(m[1]) / COLUMN);

test("a helix is waves and a strand an arrow, as long as they are, the rest a thread, and nothing where no residue is", () => {
  const { line, arrows } = structurePaths(row([0, 1, 2, 3, 4, -2, -1, 5, 6]), [C, H, H, H, C, E, E], 0, 9);
  assert.deepEqual(starts(line), [0, 1, 4]);
  assert.match(line, /q/);
  assert.deepEqual(starts(arrows), [7]);
  assert.ok(arrows.includes(`L${9 * COLUMN} `));
});

test("a piece that begins out of sight is drawn from its beginning, so that it does not move as the row does", () => {
  const cells = Array.from({ length: 30 }, (_, k) => k), codes = cells.map((k) => (k < 25 ? H : C));
  assert.equal(structurePaths(row(cells), codes, 12, 20).line, structurePaths(row(cells), codes, 0, 20).line);
});

test("it starts closed, unless the browser remembers it open, and with storage that cannot be read", () => {
  assert.equal(openFrom(() => "open"), true);
  assert.equal(openFrom(() => null), false);
  assert.equal(openFrom(() => { throw new Error("denied"); }), false);
});

test("a row is called by its chain, and its object with several; one of ligands says so, and once", () => {
  assert.deepEqual(rowName({ name: "A", kind: "protein" }, null), { object: "", name: "A", title: "Select chain A" });
  assert.deepEqual(rowName({ name: "A", kind: "protein" }, "hb"), { object: "hb", name: "A", title: "Select chain hb A" });
  assert.deepEqual(rowName({ name: "Z", kind: null }, null), { object: "", name: "Z", title: "Select the ligands of Z" });
  assert.deepEqual(rowName({ name: "", kind: null }, null), { object: "", name: "ligands", title: "Select the ligands" });
  assert.deepEqual(rowName({ name: "", kind: null }, "hb"), { object: "hb", name: "ligands", title: "Select the ligands of hb" });
});

/** The width of the names here, all of one letter. */
const NAME = 30;

/** The strip on a stand-in for the page, as the browser remembers it, over these residues, its lines run on their session:
 * at once or, once `late` is on, as `answer` is called, each in its turn. */
function mounted(t: TestContext, made: Made[], { remembered = "open", objects }:
  { remembered?: string | null; objects?: string[] } = {}) {
  const page = fakePage(t, ["sequence", "sequence-scroll", "sequence-table", "sequence-none", "sequence-toggle", "sequence-arrow"]);
  const scroller = page.element("sequence-scroll"), table = page.element("sequence-table");
  const stored = new Map(remembered === null ? [] : [[SEQUENCE_KEY, remembered]]);
  Object.assign(scroller, { scrollLeft: 0, clientWidth: 600, clientHeight: 157, scrollHeight: 157 });
  Object.assign(document, { createElementNS: () => new Fake() });
  const globals = { requestAnimationFrame: (draw: () => void) => { draw(); }, localStorage: {
    getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });

  const session = new Session({ ...DEFAULT_STYLE }, "studio"), scene = sceneOf(made, objects), lines: string[] = [];
  const state = { late: false, tables: 0 }, commands = new Commands(), failed: string[] = [];
  commands.register<string>({ name: "select", usage: "select SEL", summary: "Selects.", parse: (line) => line.slice("select ".length),
    run: (text) => {
      const { selection } = session, on = session.installed!;
      const mask = evaluateSelection(parseSelection(text), on, selection ? { selected: selection.mask } : {});
      session.setSelection({ scene: on, mask, ...selectionSummary(on, mask), text });
      return "";
    } });
  let water: { come: () => void; fail: (e: Error) => void } | null = null;
  commands.waitFor(() => (state.late ? new Promise<void>((come, fail) => { water = { come, fail }; }) : null), () => scene);
  const strip = mountSequence({ session, colours: () => { state.tables++; return { atoms: null, ribbon: null }; },
    inTurn: (run) => {
      const waits = commands.inTurn(run);
      waits?.catch((e: unknown) => failed.push(String(e)));
      return waits;
    },
    dispatch: (line) => {
      lines.push(line);
      assert.deepEqual(commands.dispatch(line, "panel"), { ok: true, text: "" }, line);
    } });
  session.install(scene);
  const at = (column: number, y: number) =>
    ({ button: 0, pointerId: 1, clientX: NAME + column * COLUMN + 5, clientY: y, ctrlKey: false, metaKey: false, shiftKey: false });
  return { strip, session, lines, scroller, table, stored, state, at, failed,
    /** A line typed, or what a click on the image sends: not the strip's. */
    typed: (line: string) => { commands.dispatch(line, "console"); },
    /** A press on a column of a row of the first band, and its release on another column. */
    press: (column: number, more: Record<string, unknown> = {}, to = column) => {
      const y = RULER + ROW / 2;
      table.tell("pointerdown", { ...at(column, y), ...more });
      table.tell("pointermove", { ...at(to, y), ...more });
      table.tell("pointerup", { ...at(to, y), ...more });
      return lines.at(-1);
    },
    /** The water comes, or the first of what waits fails for want of it and it comes for the rest: all is run, in order. */
    answer: async (fails = false) => {
      state.late = false;
      if (fails) water!.fail(new Error("no water"));
      else water!.come();
      await new Promise((done) => { setTimeout(done, 0); });
    },
    lit: () => table.all().filter((one) => one.className === "seq-cell lit").map((one) => one.title) };
}

test("a press selects, with Shift to it from the last, with Ctrl adds and takes away; what is selected is lit", (t) => {
  const { press, lit, lines, session } = mounted(t, run("A", 1, 9));
  assert.equal(press(1), "select chain A and resi 2");
  assert.equal(press(3, { shiftKey: true }), "select chain A and resi 2-4");
  assert.deepEqual(lit(), ["GLY A 2", "GLY A 3", "GLY A 4"]);
  assert.equal(press(2, { ctrlKey: true }), "select selected and not (chain A and resi 3)");
  assert.equal(press(6, { metaKey: true }), "select selected or (chain A and resi 7)");
  assert.deepEqual(lit(), ["GLY A 2", "GLY A 4", "GLY A 7"]);
  assert.equal(press(4, {}, 7), "select chain A and resi 5-8");
  assert.equal(lines.length, 5);
  session.clearSelection();
  assert.deepEqual(lit(), []);
});

test("Shift goes from the residue pressed before, though its line had to wait for its turn", async (t) => {
  const { press, state, answer, session } = mounted(t, run("A", 1, 9));
  state.late = true;
  press(1, {}, 2);
  const selected = () => session.selection?.residues ?? 0;
  assert.equal(selected(), 0);
  await answer();
  assert.equal(selected(), 2);
  assert.equal(press(5, { shiftKey: true }), "select chain A and resi 2-6");
});

test("presses made while they wait are each by the selection that those before it left", async (t) => {
  const { press, state, answer, typed, lines, lit } = mounted(t, run("A", 1, 30));
  state.late = true;
  press(9);
  press(19, { ctrlKey: true });
  press(9, { ctrlKey: true });
  assert.deepEqual(lines, []);
  await answer();
  assert.deepEqual(lines.splice(0), ["select chain A and resi 10", "select selected or (chain A and resi 20)",
    "select selected and not (chain A and resi 10)"]);
  assert.deepEqual(lit(), ["GLY A 20"]);
  // Another residue selected elsewhere in between: Shift goes from it, not from the one pressed before.
  state.late = true;
  press(9);
  typed("select chain A and resi 20");
  press(24, { shiftKey: true });
  await answer();
  assert.deepEqual(lines.splice(0), ["select chain A and resi 10", "select chain A and resi 20-25"]);
});

test("with nothing selected in its turn a press with Ctrl, or Shift, is a plain one, dragged too", async (t) => {
  const { press, state, answer, lines, session, lit } = mounted(t, run("A", 1, 9));
  press(8);
  state.late = true;
  press(1, { ctrlKey: true }, 3);
  session.clearSelection();
  await answer();
  assert.deepEqual(lines.splice(0), ["select chain A and resi 9", "select chain A and resi 2-4"]);
  assert.deepEqual(lit(), ["GLY A 2", "GLY A 3", "GLY A 4"]);
  session.clearSelection();
  assert.equal(press(4, { shiftKey: true }, 5), "select chain A and resi 5-6");
});

test("a press whose turn fails does nothing, its end neither; nor one whose scene is gone by its turn", async (t) => {
  const { press, state, answer, lines, failed, session } = mounted(t, run("A", 1, 9));
  press(1);
  state.late = true;
  press(3, { ctrlKey: true });
  await answer(true);
  assert.deepEqual([lines.splice(0), failed.length], [["select chain A and resi 2"], 1]);
  state.late = true;
  press(3);
  session.install(sceneOf(run("B", 1, 9)));
  await answer();
  assert.deepEqual(lines, []);
});

test("what is selected elsewhere moves the strip when no letter of it is whole in sight, whatever of its row is out", (t) => {
  const { session, scroller, typed } = mounted(t, ["A", "B", "C", "D"].flatMap((c) => run(c, 1, 150)));
  const box = scroller as unknown as { scrollLeft: number; scrollTop: number };
  const after = (x: number, y: number, text: string) => {
    session.clearSelection();
    Object.assign(box, { scrollLeft: x, scrollTop: y });
    typed(`select ${text}`);
    return [box.scrollLeft, box.scrollTop];
  };
  const both = "chain A and resi 1 100";
  assert.deepEqual(after(990, 5, both), [990, 5]); // 100 is whole, under the ruler, its row not
  assert.deepEqual(after(990, STRUCTURE, both), [990, STRUCTURE]);
  assert.deepEqual(after(990, STRUCTURE + 1, both), [0, 0]); // the ruler is over it
  assert.deepEqual(after(99 * COLUMN + 1, 5, both), [0, 0]); // the names are
  // The letters of the third row, at the box's bottom, to their last pixel.
  const low = RULER + 2 * ROW + STRUCTURE + LETTERS;
  Object.assign(box, { clientHeight: low });
  assert.deepEqual(after(0, 0, "chain C and resi 5"), [0, 0]);
  Object.assign(box, { clientHeight: low - 1 });
  assert.deepEqual(after(0, 0, "chain C and resi 5"), [0, 2 * ROW]);
});

test("a ligand is in sight while a column of its words is, in a row that has no ruler over it too", (t) => {
  const { session, scroller, typed } = mounted(t, [{ name: "HEM", letter: "Z", number: 1 }, { name: "BEN", letter: "Z", number: 2 }]);
  const box = scroller as unknown as { scrollLeft: number; scrollTop: number };
  const after = (x: number, y: number) => {
    session.clearSelection();
    Object.assign(box, { scrollLeft: x, scrollTop: y });
    typed("select resn HEM");
    return [box.scrollLeft, box.scrollTop];
  };
  assert.deepEqual(after(3 * COLUMN, STRUCTURE), [3 * COLUMN, STRUCTURE]);
  assert.equal(after(20 * COLUMN, 0)[0], 0);
});

test("a row's name keeps its chain apart from its object, which alone is cut", (t) => {
  const name = "receptor_equilibrated", { table } = mounted(t,
    [...run("A", 1, 5), ...run("B", 1, 5), ...run("A", 1, 5, { object: 1 })], { objects: [name, "t"] });
  const labels = table.all().filter((one) => one.className === "seq-name");
  assert.deepEqual(labels.map((one) => one.children.map((part) => [part.className, part.textContent])),
    [[name, " A"], [name, " B"], ["t", " A"]].map(([object, chain]) => [["seq-object", object], ["seq-chain", chain]]));
  assert.equal(labels[1].title, `Select chain ${name} B`);
  const css = readFileSync(new URL("../static/skins/taller/skin.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.split(`\n${selector} {`)[1].split("}")[0];
  assert.match(rule(".seq-name"), /display: flex;/);
  assert.match(rule(".seq-object"), /flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;/);
  assert.match(rule(".seq-chain"), /flex: none;/);
});

test("a press on a band's ruler is on no residue, the last row of the band before being the nearest", (t) => {
  const { table, lines, at } = mounted(t, [...run("A", 1, 9), ...run("B", 21, 29)]);
  const [, ruler] = table.all().filter((one) => one.className === "seq-ruler");
  Object.assign(ruler, { closest: (wanted: string) => (wanted.includes(".seq-ruler") ? ruler : null) });
  ruler.tell("pointerdown", at(1, RULER + ROW + 5));
  ruler.tell("pointerup", at(1, RULER + ROW + 5));
  assert.deepEqual(lines, []);
});

test("closed it makes nothing and lets go of what it had; open, a scene installed is made into a table once", (t) => {
  const { strip, table, state, stored } = mounted(t, run("A", 1, 9), { remembered: null });
  strip.follow();
  assert.deepEqual([strip.show(null), state.tables, table.children.length], ["sequence off", 0, 0]);
  assert.deepEqual([strip.show(true), state.tables, table.children.length, stored.get(SEQUENCE_KEY)], ["sequence on", 1, 1, "open"]);
  assert.deepEqual([strip.show(false), table.children.length, stored.get(SEQUENCE_KEY)], ["sequence off", 0, "closed"]);
  strip.follow();
  assert.equal(state.tables, 1);
});

test("a scene installed while it is open is made into a table once", (t) => {
  assert.equal(mounted(t, run("A", 1, 9)).state.tables, 1);
});

test("the wheel goes along the rows, but with Ctrl it is the browser's; on a Mac a press with Ctrl opens no menu", (t) => {
  const { scroller, table } = mounted(t, run("A", 1, 9)), wheel = { deltaX: 0, deltaY: 30, shiftKey: false };
  assert.equal(scroller.tell("wheel", { ...wheel, ctrlKey: true }).prevented, false);
  assert.equal(scroller.tell("wheel", { ...wheel, ctrlKey: false }).prevented, true);
  assert.equal((scroller as unknown as { scrollLeft: number }).scrollLeft, 30);
  assert.deepEqual([true, false].map((ctrlKey) => table.tell("contextmenu", { ctrlKey }).prevented), [true, false]);
});
