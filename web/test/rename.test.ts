// An object renamed: every text kept says its new name, in the session and in each module that keeps texts, and nothing
// is drawn, carried, computed or asked again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes } from "../src/core/objects.ts";
import { DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import type { InteractionsPayload } from "../src/net/api.ts";
import { type AlignedTrajectory, registerAlignCommands } from "../src/session/align_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { registerFocusCommands } from "../src/session/focus_commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";
import { Session, type SessionEvent } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";
import { registerSurfaceCommands } from "../src/session/surface_commands.ts";

/** ALA 1 (N, CA, C, O, protein) and BEN 2 (C1, N1, a ligand), moved along x. */
function sample(x = 0): Scene {
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: 6, bonds: 0, residues: 2,
      bounds: [[x, 0, 0], [x + 3, 3, 1.1]], box: null, categories: ["other", "protein", "ligand"],
      names: { atoms: ["N", "CA", "C", "O", "C1", "N1"], residues: ["ALA", "BEN"], chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array([x, 0, 0, x + 1.5, 0, 0, x + 2, 1.4, 0, x + 2.5, 1.8, 1.1, x, 3, 0, x + 1.3, 3, 0]),
    elements: new Uint8Array([7, 6, 6, 8, 6, 7]),
    categories: new Uint8Array([1, 1, 1, 1, 2, 2]),
    radii: new Float32Array(6).fill(1.5),
    residueIndex: new Uint32Array([0, 0, 0, 0, 1, 1]),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array([0, 1, 2, 3, 4, 5]),
    residueNames: new Uint16Array([0, 1]),
    residueChains: new Uint16Array(2),
    residueNumbers: new Int32Array([1, 2]),
  };
}

const entry = (name: string): Origin => ({ kind: "entry", entry: name });

/** A session with tryp and cage open, 6 atoms each, and its events. */
function two(): { session: Session; log: SessionEvent[] } {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const parts = [["tryp", sample()], ["cage", sample(20)]] as const;
  session.install(composeScenes(parts.map(([name, scene]) => ({ name, scene }))), [],
    parts.map(([name, scene]) => ({ name, kind: "structure", scene, origin: entry(name) })));
  const log: SessionEvent[] = [];
  for (const event of ["objects", "scene", "style", "look", "rules", "selection", "sets", "pick"] as const) {
    session.on(event, () => { log.push(event); });
  }
  return { session, log };
}

const color: RuleSetting = { kind: "color", value: [1, 2, 3] };
const rule = (session: Session, text: string) => session.addRule(color, text, selectAtoms(session.installed!, text));
function select(session: Session, text: string): void {
  const scene = session.installed!, mask = selectAtoms(scene, text);
  const { atoms, residues } = selectionSummary(scene, mask);
  session.setSelection({ scene, mask, atoms, residues, text });
}

test("the session's texts say the new name, their atoms, the scene and the other rules the very ones", () => {
  const { session, log } = two();
  for (const text of ["object tryp and resn BEN", "resn BEN", "object tr* and elem C"]) rule(session, text);
  select(session, "object tryp");
  select(session, "object cage tryp");
  session.defineSet("tryp", session.selection!);
  session.setPick(2);
  const { installed, objects, rules, picked } = session, own = objects.map((o) => o.scene);
  const masks = rules.map((r) => r.mask), hidden = session.hidden;
  log.length = 0;
  session.rename("tryp", "wt");
  assert.deepEqual(log, ["objects"]);
  assert.equal(session.installed, installed);
  assert.deepEqual(installed!.header.objects, ["wt", "cage"]);
  assert.deepEqual(session.objects.map((o) => [o.name, o.id, o.origin]),
    objects.map((o, k) => [["wt", "cage"][k], o.id, o.origin]));
  assert.deepEqual(session.objects.map((o) => o.renamed), [true, undefined]);
  assert.deepEqual(objects.map((o) => o.name), ["tryp", "cage"], "the list replaced, never changed");
  session.objects.forEach((o, k) => assert.equal(o.scene, own[k]));
  assert.deepEqual(session.rules.map((r) => r.text), ["object wt and resn BEN", "resn BEN", "object tr* wt and elem C"]);
  session.rules.forEach((r, k) => assert.equal(r.mask, masks[k]));
  assert.equal(session.rules[1], rules[1]);
  assert.equal(session.picked, picked);
  assert.equal(session.hidden, hidden);
  // A set's name is not an object's.
  assert.deepEqual(session.sets.map((s) => [s.name, s.text]), [["tryp", "object cage wt"]]);
  assert.equal(session.selection?.text, "object cage wt");
  assert.equal(session.back(), true);
  assert.equal(session.selection?.text, "object wt");
  // Each text selects the atoms kept with it, by the name it says now.
  for (const r of session.rules) assert.deepEqual(selectAtoms(installed!, r.text), r.mask, r.text);
});

test("rules that do not say the name stay the very list", () => {
  const { session } = two();
  rule(session, "resn BEN");
  const { rules } = session;
  session.rename("cage", "box");
  assert.equal(session.rules, rules);
});

test("a name that is not open, or that is, changes nothing", () => {
  const { session, log } = two();
  let told = 0;
  session.onRename(() => { told++; });
  const { objects } = session;
  assert.throws(() => session.rename("nope", "x"), { message: "no object is named 'nope'" });
  assert.throws(() => session.rename("tryp", "cage"), { message: "'cage' is already open" });
  assert.throws(() => session.rename("tryp", "tryp"), { message: "'tryp' is already open" });
  assert.throws(() => session.rename("tryp", "a b"));
  assert.equal(session.objects, objects);
  assert.deepEqual([log, told], [[], 0]);
});

test("a hidden object renamed stays hidden, and is shown by its new name", () => {
  const { session } = two();
  session.setVisible("cage", false);
  session.rename("cage", "box");
  assert.deepEqual([...session.hidden!], [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
  session.setVisible("box", true);
  assert.ok(session.objects.every((o) => o.visible));
});

test("what a copy was made from says the new name, one closed since keeping its own; a pose's own rule stays its own", () => {
  const { session } = two();
  const [tryp, cage] = session.objects;
  const made: MadeFrom = { text: "object tryp and resn BEN",
    before: [{ id: tryp.id, name: "tryp" }, { id: cage.id, name: "cage" }],
    context: ["pose 3", "align off", "frame 1", "align object tryp and protein", "frame 5"] };
  session.copy("lig", selectAtoms(session.installed!, "object tryp and resn BEN"), made);
  rule(session, "object cage and elem C");
  session.markPoseRule(session.rules[0], cage.id);
  session.rename("tryp", "wt");
  session.rename("cage", "best");
  const now = { kind: "copy", made: { text: "object wt and resn BEN",
    before: [{ id: tryp.id, name: "wt" }, { id: cage.id, name: "best" }],
    context: ["pose 3", "align off", "frame 1", "align object wt and protein", "frame 5"] } };
  assert.deepEqual(session.objects[2].origin, now);
  assert.equal(session.rules[0].text, "object best and elem C");
  assert.equal(session.poseRuleOf(session.rules[0]), cage.id);
  session.rename("lig", "ben");
  assert.deepEqual(session.objects.map((o) => o.name), ["wt", "best", "ben"]);
  // `wt` closed keeps its name there; one that takes it since is not it: the closed one is renamed wt-1 first, and
  // the texts say that.
  session.remove("wt");
  assert.deepEqual(session.objects[1].origin, now);
  session.add({ name: "late", kind: "structure", scene: sample() });
  session.rename("late", "wt");
  assert.deepEqual(session.objects.map((o) => o.name), ["best", "ben", "wt"]);
  assert.deepEqual(session.closed.map((o) => o.name), ["wt-1"]);
  assert.deepEqual(session.objects[1].origin, { kind: "copy", made: { text: "object wt-1 and resn BEN",
    before: [{ id: tryp.id, name: "wt-1" }, { id: cage.id, name: "best" }],
    context: ["pose 3", "align off", "frame 1", "align object wt-1 and protein", "frame 5"] } });
});

test("what a copy closed since was made from says the new name, as an open one's does", () => {
  const { session } = two();
  const [tryp, cage] = session.objects;
  const before = [{ id: tryp.id, name: "tryp" }, { id: cage.id, name: "cage" }];
  session.copy("lig", selectAtoms(session.installed!, "object tryp and resn BEN"),
    { text: "object tryp and resn BEN", before, context: ["align off", "align object tryp", "frame 2"] });
  const lig = session.objects[2];
  session.copy("core", selectAtoms(session.installed!, "object lig"),
    { text: "object lig", before: [...before, { id: lig.id, name: "lig" }], context: [] });
  session.remove("lig");
  session.rename("tryp", "wt");
  assert.deepEqual(session.closed.map((o) => o.origin), [{ kind: "copy", made: { text: "object wt and resn BEN",
    before: [{ id: tryp.id, name: "wt" }, { id: cage.id, name: "cage" }],
    context: ["align off", "align object wt", "frame 2"] } }]);
  // The open copy made beside it: lig closed keeps its name there.
  assert.deepEqual(session.objects[2].origin, { kind: "copy", made: { text: "object lig",
    before: [{ id: tryp.id, name: "wt" }, { id: cage.id, name: "cage" }, { id: lig.id, name: "lig" }], context: [] } });
});

test("onRename gives each module the function for its texts, until it unsubscribes", () => {
  const { session } = two();
  const said: string[] = [];
  const stop = session.onRename((rewrite) => said.push(rewrite("object tryp cage"), rewrite("not a selection (")));
  session.rename("tryp", "wt");
  stop();
  session.rename("wt", "tryp");
  assert.deepEqual(said, ["object wt cage", "not a selection ("]);
});

test("a rename empties the undo history and is no step of its own", () => {
  const { session } = two();
  const commands = new Commands();
  const history = new History({ apply: () => undefined,
    read: () => ({ style: session.style, look: session.look, rules: session.rules, front: null }) });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  session.on("objects", () => history.clear());
  commands.register({ name: "go", usage: "go", summary: "", parse: () => null, run: () => {
    rule(session, "object tryp");
    return "";
  } });
  commands.register({ name: "name", usage: "name", summary: "", parse: () => null, run: () => {
    session.rename("tryp", "wt");
    return "";
  } });
  commands.dispatch("go", "console");
  commands.dispatch("name", "console");
  assert.deepEqual(commands.dispatch("undo", "console"), { ok: false, position: 0, message: "nothing to undo" });
});

test("the surface says the new name, the mesh the very one", () => {
  const { session } = two();
  const commands = new Commands();
  let draws = 0, coloured = 0;
  const shown = registerSurfaceCommands(commands, { session, draw: () => { draws++; }, colors: (s) => {
    coloured++;
    return new Uint32Array(s.header.atoms);
  } });
  assert.equal(commands.dispatch("surface object tryp and resn BEN", "console")?.ok, true);
  const before = commands.dispatch("surface", "console")!, { mesh } = shown, counts = [draws, coloured];
  assert.ok(before.ok && before.text.includes("object tryp and resn BEN"));
  session.rename("tryp", "wt");
  assert.equal(shown.mesh, mesh);
  assert.deepEqual([draws, coloured], counts);
  assert.deepEqual(commands.dispatch("surface", "console"), { ...before, text: before.text.replaceAll("tryp", "wt") });
  assert.deepEqual(shown.sessionLines(), ["surface object wt and resn BEN"]);
});

test("the measures say the new name, drawn the very ones", () => {
  const { session } = two();
  const commands = new Commands();
  let draws = 0;
  const lines = registerMeasureCommands(commands, { session, draw: () => { draws++; } });
  assert.equal(commands.dispatch("distance object tryp and resn BEN, object cage", "console")?.ok, true);
  const before = commands.dispatch("measures", "console")!, drawn = draws;
  session.rename("tryp", "wt");
  assert.equal(draws, drawn);
  assert.ok(before.ok);
  assert.deepEqual(commands.dispatch("measures", "console"), { ...before, text: before.text.replaceAll("tryp", "wt") });
  assert.deepEqual(lines.sessionLines(), ["distance object wt and resn BEN, object cage"]);
});

test("the fit in force says the new name in its session lines", async () => {
  for (const command of ["align", "center"]) {
    const { session } = two();
    const commands = new Commands();
    const { positions } = session.objects[0].scene, key = {};
    const lines = registerAlignCommands(commands, { session, redraw: () => undefined,
      trajectory: (): AlignedTrajectory => ({ key, shown: 0, start: 0, atoms: 6, positions }),
      frame: () => Promise.resolve(positions) });
    const result = commands.dispatch(`${command} object tryp and protein`, "console");
    assert.ok(result?.ok, command);
    await result.later;
    assert.deepEqual(lines.sessionLines(), ["frame 1", `${command} object tryp and protein`, "frame 1"]);
    session.rename("tryp", "wt");
    assert.deepEqual(lines.sessionLines(), ["frame 1", `${command} object wt and protein`, "frame 1"]);
  }
});

test("the interactions followed say the new name, nothing asked nor drawn again; a later pose follows by it", async () => {
  const { session } = two();
  const commands = new Commands();
  const asked: InteractionsPayload[] = [], answers: (() => void)[] = [];
  let draws = 0, changes = 0;
  const lines = registerInteractionCommands(commands, { session,
    ask: (payload) => new Promise((resolve) => {
      asked.push(payload);
      answers.push(() => resolve({ events: [] }));
    }),
    draw: () => { draws++; }, changed: () => { changes++; } });
  const result = commands.dispatch("interactions object tryp and resn BEN", "console");
  assert.ok(result?.ok);
  // Renamed while the engine works: the answer is kept under the name now.
  session.rename("tryp", "wt");
  answers[0]();
  assert.equal((await result.later!).ok, true);
  assert.equal(session.interactions?.text, "object wt and resn BEN");
  const { interactions } = session, counts = [draws, changes];
  session.rename("wt", "back");
  assert.deepEqual(session.interactions, { ...interactions, text: "object back and resn BEN" });
  assert.deepEqual([asked.length, draws, changes], [1, counts[0], counts[1] + 1]);
  assert.ok(lines.sessionLines().includes("interactions object back and resn BEN"));
  // A pose shown: the same object, found by the name its text says now.
  session.replace("back", sample(1), () => []);
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[1].a.map((k) => asked[1].residues[k].name), ["BEN"]);
});

test("an object renamed to a name a text would match is not selected by it: the rules, the selections, the sets", () => {
  const { session } = two();
  session.rename("tryp", "ref");
  for (const text of ["object ref* and resn BEN", "not object ref*", "object ref2", "object re* ref2 and elem C"]) rule(session, text);
  select(session, "object ref*");
  select(session, "object ref* cage");
  session.defineSet("near", session.selection!);
  const masks = session.rules.map((r) => r.mask);
  session.rename("cage", "ref2");
  assert.deepEqual(session.rules.map((r) => r.text),
    ["object ref and resn BEN", "not object ref", "none", "object ref and elem C"]);
  session.rules.forEach((r, k) => {
    assert.equal(r.mask, masks[k]);
    assert.deepEqual(selectAtoms(session.installed!, r.text), r.mask, r.text);
  });
  assert.equal(session.selection?.text, "object ref* ref2");
  assert.equal(session.sets[0].text, "object ref* ref2");
  session.back();
  assert.equal(session.selection?.text, "object ref");
});

test("the surface's line gives back its very atoms once an object takes a name its text would match", () => {
  for (const [text, now] of [["not object ref*", "not object ref"], ["object ref*", "object ref"]]) {
    const { session } = two();
    const commands = new Commands();
    const shown = registerSurfaceCommands(commands, { session, draw: () => undefined,
      colors: (s) => new Uint32Array(s.header.atoms) });
    session.rename("tryp", "ref");
    assert.equal(commands.dispatch(`surface ${text}`, "console")?.ok, true);
    const { mesh } = shown;
    assert.deepEqual(shown.sessionLines(), [`surface ${text}`]);
    session.rename("cage", "ref2");
    assert.equal(shown.mesh, mesh);
    const [line] = shown.sessionLines();
    assert.equal(line, `surface ${now}`);
    // Given again, the same surface.
    assert.equal(commands.dispatch(line, "console")?.ok, true);
    assert.deepEqual(shown.mesh, mesh);
  }
});

test("a surface of a selection carried beside an object its text matches too: its line gives back its very atoms", () => {
  const surfaces = (session: Session) => {
    const commands = new Commands();
    const shown = registerSurfaceCommands(commands, { session, draw: () => undefined,
      colors: (s) => new Uint32Array(s.header.atoms) });
    return { shown, run: (line: string) => assert.equal(commands.dispatch(line, "console")?.ok, true, line) };
  };
  // open tryp as ref, select object ref*, rename ref, wt, add cage as ref2, surface selected, rename ref2, alt.
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(composeScenes([{ name: "ref", scene: sample() }]), [],
    [{ name: "ref", kind: "structure", scene: sample(), origin: entry("tryp") }]);
  const { shown, run } = surfaces(session);
  select(session, "object ref*");
  session.rename("ref", "wt");
  session.add({ name: "ref2", kind: "structure", scene: sample(20), origin: entry("cage") });
  run("surface selected");
  session.rename("ref2", "alt");
  const { mesh } = shown;
  assert.ok(mesh && [...mesh.nearest].every((a) => a < 6));
  assert.deepEqual([...session.selection!.mask], [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
  const lines = shown.sessionLines();
  assert.deepEqual(lines, ["surface (object ref* wt alt) and object wt"]);
  // Read again on the same objects by the names saved: the same surface.
  const again = new Session({ ...DEFAULT_STYLE }, "studio");
  const parts = session.objects.map(({ name, kind, scene, origin }) => ({ name, kind, scene, origin }));
  again.install(composeScenes(parts), [], parts);
  const replayed = surfaces(again);
  for (const line of lines) replayed.run(line);
  assert.deepEqual(replayed.shown.mesh, mesh);
  // Its object hidden, nothing is drawn, and the line still says all its atoms.
  session.setVisible("wt", false);
  assert.equal(shown.mesh, null);
  assert.deepEqual(shown.sessionLines(), lines);
});

/** The interactions commands on a session, each request answered with no event by `answers[k]()`. */
function interactive(session: Session) {
  const commands = new Commands();
  const asked: InteractionsPayload[] = [], answers: (() => void)[] = [], warned: string[] = [];
  const lines = registerInteractionCommands(commands, { session, warn: (message) => { warned.push(message); },
    ask: (payload) => new Promise((resolve) => {
      asked.push(payload);
      answers.push(() => resolve({ events: [] }));
    }) });
  const run = (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok, line);
    return result.later;
  };
  return { asked, answers, warned, lines, run };
}

test("the interactions go on following their atoms once an object takes a name their text would match", async () => {
  for (const [text, now] of [["not object ref* and resn BEN", "not object ref and resn BEN"],
    ["object ref* and resn BEN", "object ref and resn BEN"]]) {
    const { session } = two();
    const { asked, answers, warned, lines, run } = interactive(session);
    session.rename("tryp", "ref");
    const later = run(`interactions ${text}`);
    assert.deepEqual(lines.sessionLines(), [`interactions ${text}`]);
    session.rename("cage", "ref2");
    // Still being asked, then drawn.
    assert.deepEqual(lines.sessionLines(), [`interactions ${now}`]);
    answers[0]();
    await later;
    assert.equal(session.interactions?.text, now);
    assert.deepEqual(lines.sessionLines(), [`interactions ${now}`]);
    assert.equal(asked.length, 1);
    // Another frame: the text is evaluated again, and selects the same atoms by the names now.
    lines.follow();
    assert.deepEqual(asked[1].a, asked[0].a);
    assert.deepEqual(warned, []);
  }
});

test("a rename while another query is asked: the result drawn goes on saying its own text", async () => {
  const { session } = two();
  const { answers, lines, run } = interactive(session);
  const first = run("interactions object tryp");
  answers[0]();
  await first;
  const second = run("interactions object cage");
  session.rename("tryp", "alt");
  assert.equal(session.interactions?.text, "object alt");
  session.rename("cage", "box");
  assert.equal(session.interactions?.text, "object alt");
  assert.deepEqual(lines.sessionLines(), ["interactions object box"]);
  answers[1]();
  await second;
  assert.equal(session.interactions?.text, "object box");
});

test("focus again still takes back the rules it added, once an object they name was renamed", () => {
  const { session } = two();
  const commands = new Commands();
  // The lines focus dispatches: here each adds one rule on what it names, and `remove N` removes one.
  for (const name of ["style", "draw", "color", "hide", "show", "orient", "zoom", "clip", "select"]) {
    commands.register({ name, usage: name, summary: "", parse: () => null, run: () => {
      if (name === "draw" || name === "color") rule(session, `object ${session.objects[0].name}`);
      return "";
    } });
  }
  commands.register({ name: "remove", usage: "remove N", summary: "", parse: (text: string) => Number(/\d+/.exec(text)![0]),
    run: (n) => {
      session.removeRule(Number(n) - 1);
      return "";
    } });
  registerFocusCommands(commands, { session });
  rule(session, "object tryp and resn BEN"); // a person's
  assert.equal(commands.dispatch("focus object tryp and resn BEN", "console")?.ok, true);
  const count = session.rules.length;
  assert.ok(count > 1);
  session.rename("tryp", "wt");
  assert.equal(commands.dispatch("focus object wt and resn BEN", "console")?.ok, true);
  assert.equal(session.rules.length, count);
  assert.equal(session.rules[0].text, "object wt and resn BEN");
});

test("the stage names the scene presented, or the one on its way, by the new name", () => {
  const stage = new Stage({ redraw: () => undefined });
  let told = 0;
  stage.on("export", () => { told++; });
  stage.rename("", "wt");
  assert.equal(stage.presented, "wt");
  stage.rename("tryp", "x");
  assert.equal(stage.presented, "wt");
  assert.ok(told >= 1);
});
