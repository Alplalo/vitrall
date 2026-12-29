import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, type Modifiers, NO_MODIFIERS } from "../src/core/figure.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { PLATE_DEFAULT, PLATE_INK, PLATE_MAX, plateGeometry, plateInk, type Rect, ruleBands }
  from "../src/core/plate.ts";
import { defaultActions } from "../src/session/actions.ts";
import { clipSessionLines } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { Session } from "../src/session/session.ts";
import { type SessionState, sessionLines } from "../src/session/session_commands.ts";
import { parsePlate, plateAnswer, plateLine, plateSessionLines, registerPlateCommand, withPlate }
  from "../src/session/view_commands.ts";

const CAPTION = "Fig. 1 · Trypsin with benzamidine";

/** Whether `inside` lies within `outside`, `by` pixels in from each side at least. */
function within(inside: Rect, outside: Rect, by: number): boolean {
  return inside.x >= outside.x + by && inside.y >= outside.y + by
    && inside.x + inside.width <= outside.x + outside.width - by
    && inside.y + inside.height <= outside.y + outside.height - by;
}

test("a plate's geometry: a margin, the outer rule, the inner one a little inside, the figure inside it", () => {
  const plate = plateGeometry(1200, 900);
  assert.equal(plate.margin, 36);
  assert.equal(plate.rule, 2);
  assert.equal(plate.fineRule, 1);
  assert.deepEqual(plate.outer, { x: 36, y: 36, width: 1128, height: plate.caption.y - 36 - 13 });
  // The inner rule a gap inside the outer one; the figure past the inner rule and the padding.
  const gap = plate.inner.x - plate.outer.x - plate.rule;
  assert.ok(gap >= 1);
  assert.equal(plate.inner.y - plate.outer.y, plate.rule + gap);
  assert.ok(within(plate.inner, plate.outer, plate.rule + 1));
  assert.ok(within(plate.figure, plate.inner, plate.fineRule));
  // Every length whole pixels.
  for (const r of [plate.outer, plate.inner, plate.figure, plate.caption]) {
    for (const v of Object.values(r)) assert.ok(Number.isInteger(v), JSON.stringify(r));
  }
});

test("the caption's line is under the frame, as wide as it, and the margin is under it", () => {
  const plate = plateGeometry(1200, 900);
  const bottom = plate.outer.y + plate.outer.height;
  assert.ok(plate.caption.y > bottom);
  assert.equal(plate.caption.x, plate.outer.x);
  assert.equal(plate.caption.width, plate.outer.width);
  assert.equal(plate.caption.y + plate.caption.height + plate.margin, 900);
  assert.ok(plate.caption.height > plate.fontPx);
  // The frame's bottom stays above the lowest 4% of the rows, its top in the top 12%.
  assert.ok(bottom < 900 * 0.96);
  assert.ok(plate.outer.y < 900 * 0.12 && plate.outer.x < 1200 * 0.12);
});

test("a plate scales with the figure's height: at twice the size, about twice every length", () => {
  const small = plateGeometry(1200, 900);
  const big = plateGeometry(2400, 1800);
  assert.equal(big.margin, 2 * small.margin);
  assert.equal(big.rule, 2 * small.rule);
  assert.equal(big.fineRule, 2 * small.fineRule);
  for (const [a, b] of [[small.fontPx, big.fontPx], [small.caption.height, big.caption.height],
    [small.figure.x, big.figure.x], [small.figure.height, big.figure.height]]) {
    assert.ok(Math.abs(b / a - 2) < 0.1, `${a} → ${b}`);
  }
  // The same at any dpi: a figure 85 mm wide at 300 or 600 dpi.
  assert.ok(Math.abs(plateGeometry(2008, 1130).margin / plateGeometry(1004, 565).margin - 2) < 0.1);
});

test("the smallest figure still has its rules, each 1 px at least, and a figure inside them", () => {
  const plate = plateGeometry(16, 16);
  assert.ok(plate.margin >= 1 && plate.rule >= 1 && plate.fineRule >= 1 && plate.fontPx >= 1);
  assert.ok(plate.figure.width >= 1 && plate.figure.height >= 1);
  assert.ok(within(plate.figure, plate.outer, plate.rule));
});

test("a rule is four bands along the inside of its edge, whole pixels", () => {
  assert.deepEqual(ruleBands({ x: 36, y: 36, width: 1128, height: 780 }, 2), [
    { x: 36, y: 36, width: 1128, height: 2 },
    { x: 36, y: 814, width: 1128, height: 2 },
    { x: 36, y: 38, width: 2, height: 776 },
    { x: 1162, y: 38, width: 2, height: 776 },
  ]);
});

test("the ink: the look's own (Engraving's), else the plate's near-black warm ink", () => {
  assert.deepEqual(plateInk(LOOKS.engraving), LOOKS.engraving.hatch!.ink);
  assert.deepEqual(plateInk(LOOKS.studio), PLATE_INK);
  const luma = 0.2126 * PLATE_INK[0] + 0.7152 * PLATE_INK[1] + 0.0722 * PLATE_INK[2];
  assert.ok(luma < 0.2 && PLATE_INK[0] > PLATE_INK[2]);
});

test("plate's line: alone answers it, off takes it off, else the caption, 1 to 120 characters", () => {
  assert.equal(parsePlate("plate"), null);
  assert.equal(parsePlate("  plate   "), null);
  assert.deepEqual(parsePlate("plate off"), { caption: null });
  assert.deepEqual(parsePlate("plate OFF"), { caption: null });
  assert.deepEqual(parsePlate(`plate   ${CAPTION}  `), { caption: CAPTION });
  assert.deepEqual(parsePlate("plate off the coast"), { caption: "off the coast" });
  assert.deepEqual(parsePlate(`plate ${"é".repeat(PLATE_MAX)}`), { caption: "é".repeat(PLATE_MAX) });
  assert.throws(() => parsePlate(`plate  ${"x".repeat(121)}`),
    { message: "a plate's caption is 1 to 120 characters, not 121", position: 7 });
  assert.equal(plateAnswer(undefined), "plate · off");
  assert.equal(plateAnswer(CAPTION), `plate · ${CAPTION}`);
});

test("the Figure tab's line: the field's caption while ticked (Fig. 1 if empty), else plate off", () => {
  assert.equal(plateLine(true, CAPTION), `plate ${CAPTION}`);
  assert.equal(plateLine(true, ""), `plate ${PLATE_DEFAULT}`);
  assert.equal(plateLine(true, "   "), "plate Fig. 1");
  assert.equal(plateLine(false, CAPTION), "plate off");
});

test("the plate is a modifier: set, answered, removed with its key, one undo step each", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const commands = new Commands();
  const changes: Modifiers[] = [];
  const changeModifiers = (next: Modifiers) => {
    changes.push(next);
    session.setModifiers(next);
  };
  const history = new History({
    read: () => ({ style: session.style, look: session.look, modifiers: session.modifiers, rules: session.rules,
      front: null }),
    apply: (state) => {
      if (state.modifiers !== undefined && state.modifiers !== session.modifiers) changeModifiers(state.modifiers);
    },
  });
  recordSteps(commands, history);
  registerPlateCommand(commands, { session, changeModifiers });
  registerHistoryCommands(commands, history);
  const run = (line: string) => commands.dispatch(line, "console");
  assert.equal(commands.describe("plate")?.split("\n")[0], "plate [TEXT|off]");
  assert.deepEqual(run("plate"), { ok: true, text: "plate · off" });
  assert.deepEqual(run(`plate ${CAPTION}`), { ok: true, text: `plate · ${CAPTION}` });
  assert.deepEqual(session.modifiers, { ...NO_MODIFIERS, plate: CAPTION });
  assert.deepEqual(run("plate"), { ok: true, text: `plate · ${CAPTION}` });
  assert.deepEqual(run("plate off"), { ok: true, text: "plate · off" });
  assert.deepEqual(session.modifiers, NO_MODIFIERS);
  assert.ok(!("plate" in session.modifiers));
  assert.equal(run("undo")?.ok, true);
  assert.deepEqual(run("plate"), { ok: true, text: `plate · ${CAPTION}` });
  // A line that changes nothing changes nothing; one refused neither.
  assert.equal(changes.length, 3);
  run(`plate ${CAPTION}`);
  const refused = run(`plate ${"x".repeat(200)}`);
  assert.equal(refused?.ok, false);
  assert.equal(changes.length, 3);
  // The other modifiers stay.
  assert.deepEqual(withPlate({ background: [0, 0, 0], outline: false, shadows: null }, "A"),
    { background: [0, 0, 0], outline: false, shadows: null, plate: "A" });
  assert.deepEqual(withPlate({ background: null, outline: true, shadows: null, plate: "A" }, null),
    { background: null, outline: true, shadows: null });
});

test("a session writes `plate TEXT` after the look's modifiers, none while off", () => {
  assert.deepEqual(plateSessionLines(NO_MODIFIERS), []);
  assert.deepEqual(plateSessionLines({ ...NO_MODIFIERS, plate: CAPTION }), [`plate ${CAPTION}`]);
  const state = (modifiers: Modifiers): SessionState => ({ objects: [{ id: 1, name: "trypsin", visible: true,
    origin: { kind: "entry", entry: "trypsin" } }], style: DEFAULT_STYLE, rules: [], look: "studio", modifiers,
  selection: null, sets: [], poseRuleOf: () => null });
  const none = () => [];
  const lines = (modifiers: Modifiers) => sessionLines({ session: state(modifiers), docking: () => null,
    scenes: () => [], lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none,
      view: none, clip: () => clipSessionLines(null) } });
  const plated = lines({ background: [0, 0, 0], outline: null, shadows: null, plate: CAPTION });
  assert.equal(plated.indexOf(`plate ${CAPTION}`), plated.indexOf("background black") + 1);
  assert.ok(!lines(NO_MODIFIERS).some((line) => line.startsWith("plate")));
});

test("the palette lists the plate, in Figure", () => {
  const figure = defaultActions({ looks: [], skins: [] }).filter((a) => a.group === "Figure").map((a) => a.line);
  assert.ok(figure.includes("plate Fig. 1") && figure.includes("plate off"));
});
