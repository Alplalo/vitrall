// What the answer of `interactions` says of the hydrogens that the engine placed, and what is of the interactions only
// possible for want of them: their count and their rows, `interactions possible on|off`, and the panel.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type InteractionSegment, interactionSegments } from "../src/core/interaction_lines.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import { dotsOf } from "../src/gpu/dashes.ts";
import type { EngineEvent, InteractionsAnswer, InteractionsPayload } from "../src/net/api.ts";
import { Commands } from "../src/session/commands.ts";
import { type InteractionHost, parseInteractions, type Partners, registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { countsText, distanceLabels, eventLine, placedText, systemAround } from "../src/session/interaction_texts.ts";
import { Session } from "../src/session/session.ts";
import { mountInteractionsPanel, placedRow, possibleLine, possibleTitle, rowText } from "../src/ui/interactions_panel.ts";
import { fakePage } from "./fake_page.ts";

const PLACED = " · hydrogens missing from the file placed";
const NAMES = ["LIG", "SER", "ASP"];

/** Three residues of one oxygen each, 3 Å apart: LIG 1, SER 2 and ASP 3; `components` in the header, if given. */
function sample(components?: Scene["header"]["components"]): Scene {
  return {
    header: { format: "vitrall-scene", version: 2, title: "test", atoms: 3, bonds: 0, residues: 3,
      bounds: [[0, 0, 0], [6, 0, 0]], box: null, categories: ["protein", "ligand"],
      names: { atoms: ["O"], residues: NAMES, chains: ["A"] }, arrays: {}, ...(components && { components }) },
    positions: Float32Array.of(0, 0, 0, 3, 0, 0, 6, 0, 0), elements: Uint8Array.of(8, 8, 8), categories: Uint8Array.of(1, 0, 0),
    radii: new Float32Array(3).fill(1.5), residueIndex: Uint32Array.of(0, 1, 2), bonds: new Uint32Array(0),
    atomNames: new Uint16Array(3), residueNames: Uint16Array.of(0, 1, 2), residueChains: new Uint16Array(3),
    residueNumbers: Int32Array.of(1, 2, 3),
  };
}

const event = (type: string, b: number, d: number, more: Partial<EngineEvent> = {}): EngineEvent => ({ type, sense: "", cumple: 1,
  d, d2: null, ang: null, ang2: null, at_a: 0, at_b: b, agua: null, agua2: null, atoms_a: ["O"], atoms_b: ["O"], ra: 0, rb: b, ...more });
/** LIG to the SER for sure, to the ASP perhaps, in a salt bridge. */
const SURE = event("hbond", 1, 3), POSSIBLE = event("hbond", 2, 6, { possible: true, salt: true });
const EVENTS = [SURE, POSSIBLE];

/** The command over the sample, answered with what `answer` holds, everything it gives the host recorded. */
function setUp(more: Partial<InteractionHost> = {}, session = new Session({ ...DEFAULT_STYLE }, "studio")) {
  session.install(sample());
  const commands = new Commands(), logged: string[] = [], asked: InteractionsPayload[] = [];
  const drawn: (InteractionSegment[] | null)[] = [], partners: (Partners | null)[] = [], told: unknown[] = [];
  const answer: InteractionsAnswer = { events: EVENTS };
  const lines = registerInteractionCommands(commands, { session, ask: async (payload) => {
    asked.push(payload);
    return { ...answer };
  }, log: (line) => { logged.push(line); }, shownAt: () => logged.length + 2, draw: (segments) => { drawn.push(segments); },
    partners: (given) => { partners.push(given); }, possible: () => { told.push(session.interactionPossible); }, ...more });
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, JSON.stringify(result));
    const last = result.later ? await result.later : result;
    assert.ok(last.ok);
    return last.text;
  };
  return { session, commands, lines, logged, asked, drawn, partners, told, answer, run };
}

const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

test("the first line counts the possible ones apart, and their rows say so, after the salt bridge", async () => {
  assert.equal(countsText([]), "0");
  assert.equal(countsText([SURE, SURE, event("hydrophobic", 1, 4)]), "3 (2 hbond, 1 hydrophobic)");
  assert.equal(countsText([SURE, POSSIBLE, event("water_bridge", 1, 3, { possible: true })]),
    "1 (1 hbond) · 2 possible (1 hbond, 1 water_bridge)");
  assert.equal(countsText([POSSIBLE]), "0 · 1 possible (1 hbond)");
  assert.equal(eventLine(sample(), POSSIBLE), "hbond · A:LIG 1 O → A:ASP 3 O · 6.00 Å · in the salt bridge · possible");
  assert.equal(rowText(sample(), POSSIBLE), "H-bond · LIG 1 O → ASP 3 O · 6.0 Å · in the salt bridge · possible");
  assert.ok(!rowText(sample(), SURE).includes("possible"));
  const { run, answer } = setUp();
  answer.placed = ["LIG", "UNL"];
  assert.deepEqual((await run("interactions resn LIG")).split("\n"), [
    `interactions · 1 (1 hbond) · 1 possible (1 hbond)${PLACED}, those of LIG, UNL by geometry alone`,
    "hbond · A:LIG 1 O → A:SER 2 O · 3.00 Å", "hbond · A:LIG 1 O → A:ASP 3 O · 6.00 Å · in the salt bridge · possible"]);
});

test("what was placed: nothing, those the file or a table tells, and those told by geometry alone", () => {
  assert.equal(placedText(undefined), "");
  assert.equal(placedText([]), PLACED);
  assert.equal(placedText(["BTN"]), `${PLACED}, those of BTN by geometry alone`);
  assert.equal(placedRow(placedText([])), PLACED.slice(" · ".length));
});

test("the result keeps it for the panel, and a pose or a frame says it only once it differs", async () => {
  const { session, lines, logged, answer, run } = setUp();
  Object.assign(answer, { events: [], placed: [] });
  assert.equal(await run("interactions resn LIG"), `interactions · 0${PLACED}`);
  assert.equal(session.interactions?.placed, PLACED);
  const pose = async (placed?: string[]) => {
    if (placed) answer.placed = placed;
    else delete answer.placed;
    session.replace(session.objects[0].name, sample(), () => []);
    await settled();
    return logged.at(-1);
  };
  assert.equal(await pose([]), "interactions · pose 2 · 0");
  assert.equal(await pose(["LIG"]), `interactions · pose 3 · 0${PLACED}, those of LIG by geometry alone`);
  lines.follow();
  await settled();
  assert.equal(logged.at(-1), "interactions · frame 4 · 0");
  assert.equal(await pose(), "interactions · pose 5 · 0");
  assert.equal(session.interactions?.placed, undefined);
  // None was placed then: it is said again. Kept with its scene, what was said last is too.
  assert.equal(await pose([]), `interactions · pose 6 · 0${PLACED}`);
  const back = lines.keep();
  lines.remove();
  back();
  lines.follow();
  await settled();
  assert.equal(logged.at(-1), "interactions · frame 7 · 0");
});

test("a residue is sent with what its file's record says of its hydrogens, zeros too, and without it with none", () => {
  const all = (scene: Scene) => systemAround(scene, selectAtoms(scene, "all")).payload.residues;
  assert.deepEqual(all(sample({ LIG: { O: 0 }, HEM: { FE: 0 } })), [{ name: "LIG", hydrogens: { O: 0 } }, { name: "SER" }, { name: "ASP" }]);
  assert.deepEqual(all(sample()), NAMES.map((name) => ({ name })));
});

test("a possible one is drawn with its dots further apart, and two atoms that several join have one number", () => {
  const { positions, header } = sample();
  const [sure, possible] = interactionSegments(EVENTS, positions, header.atoms);
  assert.deepEqual(sure, { type: "hbond", a: [0, 0, 0], b: [3, 0, 0] });
  assert.deepEqual(possible, { type: "hbond", a: [0, 0, 0], b: [6, 0, 0], possible: true });
  assert.deepEqual([dotsOf(sure), dotsOf({ ...sure, possible: true })], [14, 7]);
  // From one to the other and back, through a water that is the third atom: each pair once.
  const twice = [SURE, event("hydrophobic", 1, 3), event("water_bridge", 1, 6, { agua: 2 }), event("hbond", 0, 3, { at_a: 1 })];
  assert.deepEqual(distanceLabels(twice, positions, header.atoms).map(({ anchor }) => anchor), [[0, 1], [0, 2], [2, 1]]);
});

test("interactions possible off: they lose their lines, numbers and partners, nothing is asked, and the answer lists them", async () => {
  const { session, lines, drawn, partners, told, asked, run } = setUp();
  const whole = await run("interactions resn LIG");
  assert.deepEqual([drawn.at(-1)!.length, lines.distances.length, [...partners.at(-1)!.mask]], [2, 2, [1, 1, 1]]);
  assert.equal(await run("interactions possible off"), "interactions · possible off");
  assert.deepEqual([session.interactionPossible, told], [false, [false]]);
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 0, 0], b: [3, 0, 0] }]);
  assert.deepEqual(lines.distances, [{ anchor: [0, 1], text: "3.0 Å" }]);
  assert.deepEqual([...partners.at(-1)!.mask], [1, 1, 0]);
  assert.deepEqual([session.interactions?.events.length, asked.length], [2, 1]);
  // Kept across results, whose lines say them all still.
  assert.equal(await run("interactions resn LIG"), whole);
  assert.equal(drawn.at(-1)!.length, 1);
  assert.equal(await run("Interactions POSSIBLE on"), "interactions · possible on");
  assert.deepEqual([drawn.at(-1)!.length, lines.distances.length, [...partners.at(-1)!.mask], asked.length], [2, 2, [1, 1, 1], 2]);
  // With none drawn, nothing is.
  await run("interactions off");
  const before = drawn.length;
  await run("interactions possible off");
  assert.deepEqual([drawn.length, drawn.at(-1), partners.at(-1)], [before, null, null]);
});

test("the switch is written in a session, put back by resetSwitches, and kept with a scene left", async () => {
  const { session, lines, drawn, told, run } = setUp();
  await run("interactions resn LIG");
  for (const name of ["partners", "distances", "possible"]) await run(`interactions ${name} off`);
  const written = ["interactions resn LIG", "interactions partners off", "interactions distances off", "interactions possible off"];
  assert.deepEqual(lines.sessionLines(), written);
  const back = lines.keep();
  lines.remove();
  lines.resetSwitches();
  assert.deepEqual([lines.sessionLines(), session.interactionPossible, told], [[], true, [false, true]]);
  lines.resetSwitches();
  assert.equal(told.length, 2, "all on: nothing to put back");
  back();
  assert.deepEqual([lines.sessionLines(), drawn.at(-1)!.length], [written, 1]);
});

test("interactions possible needs on or off", () => {
  const { commands, session } = setUp();
  const message = "'interactions possible' needs on or off";
  for (const line of ["interactions possible", "interactions possible maybe", "interactions possible on now"]) {
    assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position: 13, message });
  }
  assert.equal(session.interactionPossible, undefined);
  for (const on of [true, false]) {
    assert.deepEqual(parseInteractions(possibleLine(on)), { word: 0, off: false, possible: !on });
    assert.ok(possibleTitle(on).startsWith(on ? "Hide" : "Show") && possibleTitle(on).endsWith(` · ${possibleLine(on)}`));
  }
});

/** The panel over the command, in a page of its own, its lines run. */
async function panel(t: TestContext) {
  const page = fakePage(t, ["run", "off", "legend", "list", "panel", "partners", "distances", "possible", "possible-row", "fold", "body",
    "count"].map((id) => `interactions-${id}`));
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), sent: string[] = [];
  let made: ReturnType<typeof setUp> | null = null;
  const show = mountInteractionsPanel({ session, dispatch: (line) => {
    sent.push(line);
    made!.commands.dispatch(line, "panel");
  } });
  made = setUp({ changed: show, possible: show }, session);
  const element = (id: string) => page.element(`interactions-${id}`);
  return { ...made, sent, element, rows: () => element("list").children.map((row) => row.textContent) };
}

test("the panel: a first row says what was placed, the checkbox hides the possible ones, and they leave its counts", async (t) => {
  const { session, answer, run, sent, element, rows } = await panel(t);
  assert.equal(element("possible-row").hidden, true, "no result");
  answer.placed = ["LIG"];
  await run("interactions resn LIG");
  const first = `${PLACED.slice(3)}, those of LIG by geometry alone`, sure = "H-bond · LIG 1 O → SER 2 O · 3.0 Å";
  assert.deepEqual(rows(), [first, sure, "H-bond · LIG 1 O → ASP 3 O · 6.0 Å · in the salt bridge · possible"]);
  assert.deepEqual([element("possible-row").hidden, element("possible").checked, element("count").textContent],
    [false, true, "2 interactions"]);
  const box = element("possible");
  box.checked = false;
  box.onchange?.();
  assert.deepEqual([sent, session.interactionPossible], [["interactions possible off"], false]);
  assert.deepEqual([rows(), element("count").textContent, element("legend").textContent], [[first, sure], "1 interaction", "H-bond1"]);
  assert.deepEqual([box.checked, element("possible-row").hidden, element("panel").hidden], [false, false, false]);
  // From the console it follows too; with all of them only possible the section stays, and so the way back to them.
  answer.events = [POSSIBLE];
  await run("interactions resn LIG");
  assert.deepEqual([rows(), element("count").textContent, element("panel").hidden, element("possible-row").hidden], [[first], "", false, false]);
  await run("interactions possible on");
  assert.deepEqual([rows().length, element("count").textContent, box.checked], [2, "1 interaction", true]);
  answer.events = [SURE];
  delete answer.placed;
  await run("interactions resn LIG");
  assert.deepEqual([rows(), element("possible-row").hidden], [[sure], true]);
});
