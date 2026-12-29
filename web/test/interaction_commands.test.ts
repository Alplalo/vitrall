import assert from "node:assert/strict";
import { test } from "node:test";
import type { InteractionSegment } from "../src/core/interaction_lines.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { EngineEvent, InteractionsAnswer, InteractionsPayload } from "../src/net/api.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { type Interactions, type Partners, registerInteractionCommands } from "../src/session/interaction_commands.ts";
import { countsText, distanceLabels, distanceText, followedLine, partnerMask, SURROUNDING }
  from "../src/session/interaction_texts.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/**
 * 0-1: A:ALA 1 (N, CA); 2: A:WAT 2, a water; 3-4: UNL 3 without a chain, the ligand (C1, O1); 5: A:GLY 4, 30 Å away;
 * 6: B:SER 5 (OG), 5 Å from O1. Bonds N-CA, C1-O1, and CA-CA(GLY), which crosses out of the system. With
 * `hydrogens`, the ligand has that many more atoms after O1, all named H (as pdbqt's polar hydrogens), and the
 * receptor's GLY and SER come that much later.
 */
function sample(hydrogens = 0): Scene {
  const atoms: [string, string, number, number, string, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", "A", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", "A", [1, 0, 0]],
    ["O", "WAT", 2, 8, "water", "A", [0, 2, 0]],
    ["C1", "UNL", 3, 6, "ligand", "", [0, 4, 0]],
    ["O1", "UNL", 3, 8, "ligand", "", [0, 5, 0]],
    ...Array.from({ length: hydrogens }, (_, k): [string, string, number, number, string, string,
      [number, number, number]] => ["H", "UNL", 3, 1, "ligand", "", [0, 4.5, 1 + k]]),
    ["CA", "GLY", 4, 6, "protein", "A", [30, 0, 0]],
    ["OG", "SER", 5, 8, "protein", "B", [0, 10, 0]],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const chainTable = [...new Set(atoms.map((a) => a[5]))];
  const residues: number[] = [];
  const firsts: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) {
      residues.push(a[2]);
      firsts.push(i);
    }
    residueIndex[i] = residues.length - 1;
  });
  const bonds = [0, 1, 3, 4, 1, 5 + hydrogens];
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: bonds.length / 2, residues: residues.length,
      bounds: [[0, 0, 0], [30, 10, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[6])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(bonds),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(firsts.map((i) => residueTable.indexOf(atoms[i][1]))),
    residueChains: new Uint16Array(firsts.map((i) => chainTable.indexOf(atoms[i][5]))),
    residueNumbers: new Int32Array(residues),
  };
}

/** An event as the engine answers it, with the system's indices. */
function event(type: string, ra: number, rb: number, at_a: number, at_b: number, d: number, ang: number | null,
  atoms_a: string[], atoms_b: string[], more: Partial<EngineEvent> = {}): EngineEvent {
  return { type, sense: "", cumple: 1, d, d2: null, ang, ang2: null, at_a, at_b, agua: null, agua2: null, atoms_a,
    atoms_b, ra, rb, ...more };
}

/** In the system of `interactions resn UNL`: residues ALA, WAT, UNL, SER (0-3); atoms N, CA, O, C1, O1, OG (0-5). */
const EVENTS: EngineEvent[] = [
  event("hbond", 2, 3, 4, 5, 3.1, 160.4, ["O1"], ["OG"]),
  event("hydrophobic", 2, 0, 3, 1, 3.9, null, [], []),
  event("water_bridge", 2, 0, 4, 0, 2.7, 140.6, ["O1"], ["N"], { agua: 2 }),
  event("pi_t", 2, 0, 3, 0, 5.0, 80, ["C1", "O1"], ["N", "CA"], { centre_a: [3, 4], centre_b: [0, 1] }),
  event("hbond", 2, 0, 4, 0, 2.8, 150, ["O1"], ["N"]),
];

/** The command over a Session with the sample installed; the fake api records the payloads and answers `answer`
 * (or rejects with `fails`). */
function setUp(options: { answer?: InteractionsAnswer; fails?: string; install?: boolean } = {}) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  if (options.install !== false) session.install(scene);
  const asked: InteractionsPayload[] = [];
  const commands = new Commands();
  registerInteractionCommands(commands, { session, ask: (payload) => {
    asked.push(payload);
    if (options.fails !== undefined) return Promise.reject(new Error(options.fails));
    return Promise.resolve(options.answer ?? { events: EVENTS });
  } });
  return { session, scene, asked, run: (line: string) => commands.dispatch(line, "console") };
}

/** The final answer of a line answered later. */
async function final(result: CommandResult | null): Promise<CommandResult> {
  assert.ok(result && result.ok && result.later, `answered later: ${JSON.stringify(result)}`);
  return result.later;
}

test("the system sent: residues within 8 Å of SEL, waters among them, bonds among them, grouped by residue", async () => {
  assert.equal(SURROUNDING, 8);
  const { asked, run } = setUp();
  const first = run("interactions resn UNL");
  assert.deepEqual(first && first.ok && first.text, "interactions · asking the engine…");
  await final(first);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], {
    atoms: [{ z: 7, name: "N", residue: 0 }, { z: 6, name: "CA", residue: 0 }, { z: 8, name: "O", residue: 1 },
      { z: 6, name: "C1", residue: 2 }, { z: 8, name: "O1", residue: 2 }, { z: 8, name: "OG", residue: 3 }],
    positions: [[0, 0, 0], [1, 0, 0], [0, 2, 0], [0, 4, 0], [0, 5, 0], [0, 10, 0]],
    residues: [{ name: "ALA" }, { name: "WAT" }, { name: "UNL" }, { name: "SER" }],
    bonds: [[0, 1], [3, 4]],
    a: [2],
  });
});

test("every selected residue is sent in group A, one Vitrall shows as water too: the engine decides", async () => {
  const { asked, run } = setUp();
  await final(run("interactions resn UNL or resn WAT"));
  assert.deepEqual(asked[0].a, [1, 2]);
  assert.deepEqual(asked[0].residues.map((r) => r.name), ["ALA", "WAT", "UNL", "SER"]);
  // A selection of only what Vitrall calls water is asked too: the engine answers, or the server refuses it.
  const alone = setUp();
  await final(alone.run("interactions resn WAT"));
  assert.equal(alone.asked.length, 1);
  assert.deepEqual(alone.asked[0].a.map((k) => alone.asked[0].residues[k].name), ["WAT"]);
});

test("the positions sent are those shown now", async () => {
  const { session, asked, run } = setUp();
  session.installed!.positions.set([0, 6, 0], 6 * 3); // a frame moves OG
  await final(run("interactions resn UNL"));
  assert.deepEqual(asked[0].positions[5], [0, 6, 0]);
});

test("the lines: counted by type, then by type and distance", async () => {
  const { run } = setUp();
  const answer = await final(run("interactions resn UNL"));
  assert.ok(answer.ok);
  assert.deepEqual(answer.text.split("\n"), [
    "interactions · 5 (2 hbond, 1 hydrophobic, 1 pi_t, 1 water_bridge)",
    "hbond · UNL 3 O1 → A:ALA 1 N · 2.80 Å · 150°",
    "hbond · UNL 3 O1 → B:SER 5 OG · 3.10 Å · 160°",
    "hydrophobic · UNL 3 C1 → A:ALA 1 CA · 3.90 Å",
    "pi_t · UNL 3 C1/O1 → A:ALA 1 N/CA · 5.00 Å",
    "water_bridge · UNL 3 O1 → A:ALA 1 N · 2.70 Å · 141°",
  ]);
});

test("the result is kept in the session with the scene's indices", async () => {
  const { session, scene, run } = setUp();
  assert.equal(session.interactions === undefined, true);
  await final(run("interactions resn UNL"));
  const kept = session.interactions;
  assert.ok(kept);
  assert.equal(kept.scene, scene);
  assert.equal(kept.text, "resn UNL");
  assert.deepEqual(kept.events.map((e) => [e.type, e.ra, e.rb, e.at_a, e.at_b]), [
    ["hbond", 2, 0, 4, 0], ["hbond", 2, 4, 4, 6], ["hydrophobic", 2, 0, 3, 1], ["pi_t", 2, 0, 3, 0],
    ["water_bridge", 2, 0, 4, 0]]);
  assert.equal(kept.events[4].agua, 2);
  assert.deepEqual([kept.events[3].centre_a, kept.events[3].centre_b], [[3, 4], [0, 1]]);
  assert.equal(kept.events[0].centre_a, undefined);
});

test("no interactions: the count alone", async () => {
  const { run } = setUp({ answer: { events: [] } });
  assert.deepEqual(await final(run("interactions resn UNL")), { ok: true, text: "interactions · 0" });
});

test("errors at the word", async () => {
  const { asked, run } = setUp();
  assert.deepEqual(run("interactions"), { ok: false, position: 0, message: "'interactions' needs a selection" });
  assert.deepEqual(run("  interactions   "), { ok: false, position: 2,
    message: "'interactions' needs a selection" });
  assert.deepEqual(run("interactions resn XYZ"), { ok: false, position: 0, message: "'resn XYZ' selects no atoms" });
  assert.deepEqual(run("   interactions resn XYZ"), { ok: false, position: 3,
    message: "'resn XYZ' selects no atoms" });
  assert.deepEqual(run("interactions resn ("), { ok: false, position: 0, message: "'resn (' selects no atoms" });
  const bad = run("interactions (resn UNL");
  assert.ok(bad && !bad.ok && bad.position >= 13, "a selection that does not parse: in the selection");
  assert.deepEqual(run("interactions selected"), { ok: false, position: 13, message: "there is no selection" });
  assert.equal(asked.length, 0, "nothing is asked of the server");
  assert.deepEqual(setUp({ install: false }).run("interactions resn UNL"),
    { ok: false, position: 0, message: "no scene is shown" });
});

test("a late answer does not replace the result of a later query", async () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const pending: ((answer: InteractionsAnswer) => void)[] = [];
  const commands = new Commands();
  registerInteractionCommands(commands, { session, ask: () => new Promise((resolve) => pending.push(resolve)) });
  const first = commands.dispatch("interactions resn UNL", "console");
  const second = commands.dispatch("interactions resn SER", "console");
  assert.equal(pending.length, 1, "one request in flight: the second waits its turn");
  pending[0]({ events: EVENTS });
  const firstAnswer = await final(first);
  assert.ok(firstAnswer.ok && firstAnswer.text.startsWith("interactions · 5"), "its lines are still given");
  assert.equal(session.interactions === undefined, true, "the earlier query's result is not kept");
  assert.equal(pending.length, 2, "the second is asked once the first answered");
  pending[1]({ events: [] });
  assert.deepEqual(await final(second), { ok: true, text: "interactions · 0" });
  assert.equal(session.interactions?.text, "resn SER", "the later query's result is kept");
  assert.deepEqual(session.interactions?.events, []);
});

test("the server's refusal is the final answer, at the word", async () => {
  const { session, run } = setUp({ fails: "unauthorized" });
  assert.deepEqual(await final(run(" interactions resn UNL")), { ok: false, position: 1, message: "unauthorized" });
  assert.equal(session.interactions, undefined);
  const failed = setUp({ fails: "the interactions engine failed: boom" });
  assert.deepEqual(await final(failed.run("interactions resn UNL")),
    { ok: false, position: 0, message: "the interactions engine failed: boom" });
  const water = setUp({ fails: "a has only residues the engine takes for water" });
  assert.deepEqual(await final(water.run("interactions resn WAT")),
    { ok: false, position: 0, message: "a has only residues the engine takes for water" });
});

/** Let every promise settled so far run its reactions. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The command over a Session with the sample installed and a fake api whose requests wait: each is kept with its
 * payload, answered (or failed) by the test. What is drawn and warned is recorded, and the most requests ever
 * outstanding at once.
 */
function following(installed: Scene = sample()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = installed;
  session.install(scene);
  const requests: { payload: InteractionsPayload; answer: (events: EngineEvent[]) => void;
    fail: (message: string) => void }[] = [];
  const drawn: (InteractionSegment[] | null)[] = [];
  const warned: string[] = [];
  const changes: (Interactions | undefined)[] = [];
  const partnered: (Partners | null)[] = [];
  const outstanding = { now: 0, most: 0 };
  /** The pose and the frame the host says are shown (from 1), null for none; the lines it logged; how many times it
   * was told of `interactions distances on|off`, and the choice then. */
  const at: { pose: number | null; frame: number | null } = { pose: null, frame: null };
  const logged: string[] = [];
  const toggled: (boolean | undefined)[] = [];
  const commands = new Commands();
  const lines = registerInteractionCommands(commands, {
    session,
    partners: (p) => { partnered.push(p); },
    distances: () => { toggled.push(session.interactionDistances); },
    shownAt: (cause) => at[cause],
    log: (line) => { logged.push(line); },
    ask: (payload) => new Promise<InteractionsAnswer>((resolve, reject) => {
      outstanding.now++;
      outstanding.most = Math.max(outstanding.most, outstanding.now);
      requests.push({ payload,
        answer: (events) => {
          outstanding.now--;
          resolve({ events });
        },
        fail: (message) => {
          outstanding.now--;
          reject(new Error(message));
        } });
    }),
    draw: (segments) => { drawn.push(segments); },
    warn: (message) => { warned.push(message); },
    changed: () => { changes.push(session.interactions); },
  });
  return { session, scene, requests, drawn, warned, outstanding, lines, changes, partnered, at, logged, toggled,
    run: (line: string) => commands.dispatch(line, "console") };
}

/** Show a pose as the view does: the first object, the poses', given its scene (Session.replace). */
function showPose(session: Session, pose: Scene): void {
  session.replace(session.objects[0].name, pose, () => []);
}

/** The atoms of a partner mask set. */
const marked = (mask: Uint8Array | undefined) => Array.from(mask ?? []).flatMap((v, i) => v ? [i] : []);

test("the partners: every atom of the residues on both sides of each interaction drawn, and of its waters", () => {
  const s = sample();
  // Scene indices: atoms N, CA (ALA 0), O (WAT 1), C1, O1 (UNL 2), CA (GLY 3), OG (SER 4).
  assert.deepEqual(marked(partnerMask(s, [event("hbond", 2, 4, 4, 6, 3.1, 160, ["O1"], ["OG"])])), [3, 4, 6]);
  assert.deepEqual(marked(partnerMask(s, [event("water_bridge", 2, 0, 4, 0, 2.7, 140, ["O1"], ["N"], { agua: 2 })])),
    [0, 1, 2, 3, 4]);
  // A two-water bridge names both waters' residues: here the one water, and GLY's atom as the second.
  assert.deepEqual(marked(partnerMask(s, [event("water_bridge2", 2, 4, 4, 6, 3, null, [], [],
    { agua: 2, agua2: 5 })])), [2, 3, 4, 5, 6]);
  // An event that draws no line (an atom missing) names none; nor does no event.
  assert.deepEqual(marked(partnerMask(s, [event("hbond", 3, 4, 5, 6, 3, null, [], [], { at_b: null })])), []);
  assert.deepEqual(marked(partnerMask(s, [])), []);
});

test("interactions partners off|on: the partners go and come back with the lines kept, and the choice is kept", async () => {
  const { session, scene, requests, drawn, partnered, changes, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  // O1 (UNL 3, atoms 3-4) to OG (SER 5, atom 6): both residues, given before the panel is told.
  assert.equal(partnered.length, 1);
  assert.equal(partnered[0]?.scene, scene);
  assert.deepEqual(marked(partnered[0]?.mask), [3, 4, 6]);
  assert.equal(changes.length, 1);
  assert.deepEqual(run("interactions partners off"), { ok: true, text: "interactions · partners off" });
  assert.equal(session.interactionPartners, false);
  assert.deepEqual(partnered.slice(1), [null]);
  assert.equal(drawn.length, 1, "the lines stay");
  assert.ok(session.interactions);
  assert.equal(changes.length, 1, "the result is the same");
  // While off, a new result draws its lines and no partners.
  const second = run("interactions resn UNL");
  requests[1].answer(ONE_HBOND);
  await final(second);
  assert.equal(drawn.length, 2);
  assert.deepEqual(partnered.slice(1), [null]);
  assert.deepEqual(run("  Interactions  PARTNERS  On "), { ok: true, text: "interactions · partners on" });
  assert.equal(session.interactionPartners, true);
  assert.deepEqual(marked(partnered.at(-1)?.mask), [3, 4, 6]);
  // `interactions off` removes them with the lines; partners on or off with none drawn draws none, and answers.
  run("interactions off");
  assert.equal(partnered.at(-1), null);
  assert.deepEqual(run("interactions partners off"), { ok: true, text: "interactions · partners off" });
  assert.deepEqual(run("interactions partners on"), { ok: true, text: "interactions · partners on" });
  assert.equal(partnered.at(-1), null);
  assert.equal(drawn.at(-1), null);
});

test("the partners follow the results: replaced on a frame, gone with remove()", async () => {
  const { requests, partnered, lines, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  lines.follow();
  assert.equal(partnered.at(-1), null, "the lines and their partners go with the positions they were for");
  requests[1].answer([event("water_bridge", 2, 0, 4, 0, 2.7, 140, ["O1"], ["N"], { agua: 2 })]);
  await settled();
  await settled();
  assert.deepEqual(marked(partnered.at(-1)?.mask), [0, 1, 2, 3, 4]);
  const count = partnered.length;
  lines.remove();
  assert.equal(partnered.length, count + 1);
  assert.equal(partnered.at(-1), null);
  lines.remove();
  assert.equal(partnered.length, count + 1, "none drawn: nothing to remove");
});

test("interactions partners needs on or off", () => {
  const { requests, partnered, run } = following();
  const message = "'interactions partners' needs on or off";
  assert.deepEqual(run("interactions partners"), { ok: false, position: 13, message });
  assert.deepEqual(run("interactions partners maybe"), { ok: false, position: 13, message });
  assert.deepEqual(run("interactions partners on now"), { ok: false, position: 13, message });
  assert.deepEqual(partnered, []);
  assert.equal(requests.length, 0);
});

test("the host is told once each time session.interactions is set or removed", async () => {
  const { session, requests, lines, changes, run } = following();
  run("interactions off");
  assert.equal(changes.length, 0, "nothing kept: nothing removed, nothing told");
  const first = run("interactions resn UNL");
  assert.equal(changes.length, 0, "nothing before the answer");
  requests[0].answer([EVENTS[0]]);
  await final(first);
  assert.equal(changes.length, 1);
  assert.equal(changes[0], session.interactions, "told after the result is kept");
  // A trajectory frame: the result goes (told), and the new one comes (told).
  lines.follow();
  assert.equal(changes.length, 2);
  assert.equal(changes[1], undefined);
  requests[1].answer(EVENTS);
  await settled();
  await settled();
  assert.equal(changes.length, 3);
  assert.equal(changes[2]?.events.length, 5);
  // An empty result is a result too.
  const empty = run("interactions resn UNL");
  requests[2].answer([]);
  await final(empty);
  assert.equal(changes.length, 4);
  assert.deepEqual(changes[3]?.events, []);
  // off and another scene opened remove it, told once each; again, nothing to tell.
  run("interactions off");
  assert.equal(changes.length, 5);
  assert.equal(changes[4], undefined);
  run("interactions off");
  lines.remove();
  assert.equal(changes.length, 5);
  const last = run("interactions resn UNL");
  requests[3].answer([EVENTS[0]]);
  await final(last);
  lines.remove();
  assert.equal(changes.length, 7);
  assert.equal(changes[6], undefined);
});

/** The residues' names of a payload's group A. */
const groupA = (payload: InteractionsPayload) => payload.a.map((k) => payload.residues[k].name);

/** One hydrogen bond in the system of `interactions resn UNL`: O1 (system atom 4) to OG (5). */
const ONE_HBOND = [event("hbond", 2, 3, 4, 5, 3.1, 160, ["O1"], ["OG"])];

test("interactions SEL draws its result, the engine's events on the positions shown, in their order", async () => {
  const { requests, drawn, run } = following();
  const first = run("interactions resn UNL");
  assert.equal(requests.length, 1);
  assert.deepEqual(drawn, [], "nothing is drawn before the answer");
  requests[0].answer(EVENTS);
  await final(first);
  assert.equal(drawn.length, 1);
  // Ordered as the lines: hbond N, hbond OG, hydrophobic, pi_t (centre to centre), water_bridge (through the water).
  assert.deepEqual(drawn[0], [
    { type: "hbond", a: [0, 5, 0], b: [0, 0, 0] },
    { type: "hbond", a: [0, 5, 0], b: [0, 10, 0] },
    { type: "hydrophobic", a: [0, 4, 0], b: [1, 0, 0] },
    { type: "pi_t", a: [0, 4.5, 0], b: [0.5, 0, 0] },
    { type: "water_bridge", a: [0, 5, 0], b: [0, 2, 0] },
    { type: "water_bridge", a: [0, 2, 0], b: [0, 0, 0] },
  ]);
  // Another query replaces them.
  const second = run("interactions resn UNL");
  requests[1].answer(ONE_HBOND);
  await final(second);
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 10, 0] }]);
});

test("interactions off removes the lines and says so; a stale answer is then dropped", async () => {
  const { session, requests, drawn, run } = following();
  assert.deepEqual(run("interactions off"), { ok: true, text: "interactions · off" });
  assert.deepEqual(run("  INTERACTIONS   Off "), { ok: true, text: "interactions · off" });
  assert.deepEqual(drawn, [], "nothing was drawn: nothing to remove");
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  assert.equal(drawn.length, 1);
  assert.deepEqual(run("interactions off"), { ok: true, text: "interactions · off" });
  assert.deepEqual(drawn, [drawn[0], null]);
  assert.equal(session.interactions, undefined);
  // Asked, then off before its answer: the answer's lines are given, nothing is drawn.
  const late = run("interactions resn UNL");
  run("interactions off");
  requests[1].answer(ONE_HBOND);
  const answer = await final(late);
  assert.ok(answer.ok && answer.text.startsWith("interactions · 1"));
  assert.deepEqual(drawn, [drawn[0], null]);
  assert.equal(session.interactions, undefined);
});

test("interactions alone and a word that is neither a selection nor off are refused", () => {
  const { requests, run } = following();
  assert.deepEqual(run("interactions"), { ok: false, position: 0, message: "'interactions' needs a selection" });
  const offf = run("interactions offf");
  assert.ok(offf && !offf.ok, JSON.stringify(offf));
  assert.equal(requests.length, 0);
});

test("following: one request in flight, the newest positions win, a stale answer is never drawn", async () => {
  const { session, scene, requests, drawn, outstanding, lines, run } = following();
  lines.follow(); // nothing drawn: nothing asked
  assert.equal(requests.length, 0);
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  assert.equal(drawn.length, 1);
  // A frame moves OG: the lines drawn (for positions no longer shown) go at once, and the engine is asked again, on
  // the new positions.
  scene.positions.set([0, 9, 0], 6 * 3);
  lines.follow();
  assert.deepEqual(drawn, [drawn[0], null], "the stale lines are removed at once");
  assert.equal(session.interactions === undefined, true, "nor kept");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].payload.positions[5], [0, 9, 0]);
  // Two more frames while it is in flight: no request more, nothing drawn.
  scene.positions.set([0, 8, 0], 6 * 3);
  lines.follow();
  scene.positions.set([0, 7, 0], 6 * 3);
  lines.follow();
  assert.equal(requests.length, 2, "one request in flight");
  assert.equal(drawn.length, 2);
  // Its answer is for positions no longer shown: not drawn; the newest are asked for, once.
  requests[1].answer(ONE_HBOND);
  await settled();
  assert.equal(drawn.length, 2, "the stale answer is not drawn");
  assert.equal(session.interactions === undefined, true);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].payload.positions[5], [0, 7, 0]);
  requests[2].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 7, 0] }]);
  assert.equal(session.interactions?.scene, scene);
  assert.equal(requests.length, 3);
  assert.equal(outstanding.most, 1);
});

test("following: a frame while the command's own request is in flight asks again once it answers", async () => {
  const { session, scene, requests, drawn, lines, run } = following();
  const first = run("interactions resn UNL");
  scene.positions.set([0, 7, 0], 6 * 3);
  lines.follow();
  assert.equal(requests.length, 1, "one request in flight");
  requests[0].answer(ONE_HBOND);
  const answer = await final(first);
  assert.ok(answer.ok && answer.text.startsWith("interactions · 1"), "its lines are given");
  assert.deepEqual(drawn, [], "for positions no longer shown: not drawn");
  assert.equal(session.interactions?.scene, undefined, "nor kept");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].payload.positions[5], [0, 7, 0]);
  requests[1].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn, [[{ type: "hbond", a: [0, 5, 0], b: [0, 7, 0] }]]);
  assert.equal(session.interactions?.scene, scene);
});

test("following: a late answer of an earlier query never overwrites a later one's", async () => {
  const { session, requests, drawn, outstanding, lines, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  lines.follow(); // a follow-up in flight
  const second = run("interactions resn SER");
  assert.equal(requests.length, 2, "the command waits for the follow-up in flight");
  requests[1].answer(EVENTS); // the follow-up of the earlier query answers late: dropped
  await settled();
  assert.equal(drawn.at(-1), null);
  assert.equal(session.interactions === undefined, true);
  assert.equal(requests.length, 3, "then the command is asked");
  assert.deepEqual(groupA(requests[2].payload), ["SER"]);
  requests[2].answer([]);
  assert.deepEqual(await final(second), { ok: true, text: "interactions · 0" });
  assert.equal(session.interactions?.text, "resn SER");
  assert.deepEqual(drawn.at(-1), []);
  assert.equal(outstanding.most, 1);
});

test("following: commands given while a request is in flight wait their turn, each with its own answer", async () => {
  const { session, requests, drawn, outstanding, lines, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  lines.follow(); // a follow-up in flight
  const second = run("interactions resn SER");
  const third = run("interactions resn UNL");
  lines.follow(); // a frame: merged into one follow-up, after the commands
  assert.equal(requests.length, 2);
  requests[1].answer([]);
  await settled();
  assert.equal(requests.length, 3);
  assert.deepEqual(groupA(requests[2].payload), ["SER"]);
  requests[2].answer([]);
  assert.deepEqual(await final(second), { ok: true, text: "interactions · 0" }, "the second command's own");
  assert.equal(requests.length, 4);
  assert.deepEqual(groupA(requests[3].payload), ["UNL"]);
  requests[3].answer(ONE_HBOND);
  const answer = await final(third);
  assert.ok(answer.ok && answer.text.startsWith("interactions · 1"), "the third command's own answer");
  // The frame came after the third command was given: its answer is not drawn, the newest positions are asked for.
  assert.equal(requests.length, 5);
  assert.deepEqual(groupA(requests[4].payload), ["UNL"]);
  requests[4].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 10, 0] }]);
  assert.equal(session.interactions?.text, "resn UNL");
  assert.equal(requests.length, 5);
  assert.equal(outstanding.most, 1, "never more than one request outstanding");
});

test("following: `off` while a request is in flight keeps the next one waiting until it answers", async () => {
  const { requests, drawn, outstanding, run } = following();
  const first = run("interactions resn UNL");
  run("interactions off");
  const second = run("interactions resn SER");
  assert.equal(requests.length, 1, "the given-up request is still outstanding");
  requests[0].answer(ONE_HBOND);
  await final(first);
  assert.equal(requests.length, 2);
  requests[1].answer([]);
  await final(second);
  assert.deepEqual(drawn, [[]]);
  assert.equal(outstanding.most, 1);
});

/** Select these atoms of the installed scene, named `text`. */
function selectAtoms(session: Session, atoms: number[], text: string): void {
  const scene = session.installed!;
  const mask = new Uint8Array(scene.header.atoms);
  for (const i of atoms) mask[i] = 1;
  session.setSelection({ scene, mask, atoms: atoms.length, residues: atoms.length > 0 ? 1 : 0, text });
}

test("following: a compound selection with `selected` keeps the selection it named when given", async () => {
  const { session, requests, lines, run } = following();
  selectAtoms(session, [3, 4], "resn UNL");
  const first = run("interactions byres selected");
  assert.deepEqual(groupA(requests[0].payload), ["UNL"]);
  requests[0].answer(ONE_HBOND);
  await final(first);
  selectAtoms(session, [6], "resn SER"); // another selection: what is followed stays UNL
  lines.follow();
  assert.deepEqual(groupA(requests[1].payload), ["UNL"]);
  requests[1].answer(ONE_HBOND);
  await settled();
  // A pose shown evaluates the selection again, SER on it: what is followed is still UNL, on the pose.
  showPose(session, sample());
  assert.equal(session.selection?.text, "resn SER");
  assert.deepEqual(marked(session.selection?.mask), [6]);
  assert.equal(requests.length, 3);
  assert.deepEqual(groupA(requests[2].payload), ["UNL"]);
});

test("following: a set's name keeps the atoms the set named when given, on a frame and on a pose", async () => {
  const { session, requests, lines, run } = following();
  const scene = session.installed!;
  const mask = new Uint8Array(scene.header.atoms);
  mask[3] = mask[4] = 1;
  session.defineSet("lig", { scene, mask, atoms: 2, residues: 1, text: "resn UNL" });
  const first = run("interactions byres lig");
  assert.deepEqual(groupA(requests[0].payload), ["UNL"]);
  requests[0].answer(ONE_HBOND);
  await final(first);
  session.undefineSet("lig"); // removed later: what is followed stays
  lines.follow();
  assert.equal(requests.length, 2, "still followed");
  assert.deepEqual(groupA(requests[1].payload), ["UNL"]);
  requests[1].answer(ONE_HBOND);
  await settled();
  // A pose shown, no set of that name left: still UNL, on the pose.
  showPose(session, sample());
  assert.deepEqual(session.sets, []);
  assert.equal(requests.length, 3);
  assert.deepEqual(groupA(requests[2].payload), ["UNL"]);
});

test("following: a saved selection is carried onto a pose of another size by atom identity", async () => {
  // The receptor stays as it is while the ligand gains an atom: SER's OG, atom 6, is atom 7 on the next pose.
  for (const line of ["interactions selected", "interactions byres selected", "interactions selected or resn XYZ"]) {
    const { session, requests, drawn, warned, run } = following();
    selectAtoms(session, [6], "resn SER");
    const first = run(line);
    assert.deepEqual(groupA(requests[0].payload), ["SER"], line);
    requests[0].answer([]);
    await final(first);
    const pose = sample(1);
    pose.positions.set([0, 9, 0], 7 * 3);
    showPose(session, pose);
    assert.equal(requests.length, 2, `${line}: asked again on the pose`);
    const payload = requests[1].payload;
    assert.deepEqual(groupA(payload), ["SER"], line);
    // The system around OG at (0, 9, 0): the water, the ligand (C1, O1, H) and SER.
    assert.deepEqual(payload.residues.map((r) => r.name), ["WAT", "UNL", "SER"], line);
    assert.deepEqual(payload.positions.at(-1), [0, 9, 0], line);
    requests[1].answer([event("hbond", 2, 1, 4, 2, 4, 150, ["OG"], ["O1"])]);
    await settled();
    assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 9, 0], b: [0, 5, 0] }], line);
    assert.equal(session.interactions?.scene, pose, line);
    assert.deepEqual(warned, [], line);
    // Back to a pose of the first size: still SER.
    showPose(session, sample());
    assert.equal(requests.length, 3, line);
    assert.deepEqual(groupA(requests[2].payload), ["SER"], line);
  }
});

test("following: `selected` alone, as a mask or in an expression, stops with its message when its atoms are gone",
  async () => {
    for (const line of ["interactions selected", "interactions (selected)", "interactions byres selected"]) {
      const { session, requests, drawn, warned, run } = following(sample(1));
      selectAtoms(session, [5], "name H");
      const first = run(line);
      assert.deepEqual(groupA(requests[0].payload), ["UNL"], line);
      requests[0].answer(ONE_HBOND);
      await final(first);
      assert.equal(drawn.length, 1, line);
      showPose(session, sample()); // the ligand without its hydrogen
      assert.equal(requests.length, 1, `${line}: nothing is asked`);
      assert.deepEqual(drawn.at(-1), null, line);
      assert.equal(warned.length, 1, line);
      assert.match(warned[0], /^interactions · '.*name H.*' selects no atoms on what is shown; the lines are removed$/,
        line);
      showPose(session, sample(1));
      assert.equal(requests.length, 1, `${line}: nothing is followed any more`);
      assert.equal(warned.length, 1, `${line}: said once`);
    }
  });

test("following: `selected or resn UNL` keeps following resn UNL after the saved atoms disappear", async () => {
  const { session, requests, drawn, warned, run } = following(sample(1));
  selectAtoms(session, [5], "name H");
  const first = run("interactions selected or resn UNL");
  assert.deepEqual(groupA(requests[0].payload), ["UNL"]);
  requests[0].answer([]);
  await final(first);
  showPose(session, sample()); // the ligand without its hydrogen: the saved H is gone, `selected` selects nothing
  assert.equal(requests.length, 2, "still followed");
  assert.deepEqual(groupA(requests[1].payload), ["UNL"]);
  requests[1].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 10, 0] }]);
  assert.deepEqual(warned, []);
  // Back on a pose with the hydrogen: the saved H is there again.
  showPose(session, sample(1));
  assert.equal(requests.length, 3);
  assert.deepEqual(groupA(requests[2].payload), ["UNL"]);
  // Another branch elsewhere: the saved H's residue drops out of group A once it is gone, SER stays.
  const other = following(sample(1));
  selectAtoms(other.session, [5], "name H");
  const given = other.run("interactions selected or resn SER");
  assert.deepEqual(groupA(other.requests[0].payload), ["UNL", "SER"]);
  other.requests[0].answer([]);
  await final(given);
  showPose(other.session, sample());
  assert.equal(other.requests.length, 2, "still followed");
  assert.deepEqual(groupA(other.requests[1].payload), ["SER"]);
  other.requests[1].answer([]);
  await settled();
  // Back on a pose with the hydrogen: its residue is in group A again, carried from where the query was given.
  showPose(other.session, sample(1));
  assert.deepEqual(groupA(other.requests[2].payload), ["UNL", "SER"]);
  assert.deepEqual(other.warned, []);
});

test("following: a pose of the same size in another atom order is followed by its atoms, not their indices", async () => {
  // The same seven atoms, SER's OG first: at atom 0 on the pose, where atom 6 is GLY's CA.
  const pose = sample();
  const last = pose.header.atoms - 1, turned = (i: number) => (i + last) % pose.header.atoms;
  const residues = pose.header.residues, turnedResidue = (r: number) => (r + residues - 1) % residues;
  const other: Scene = { ...pose,
    positions: pose.positions.map((_, i) => pose.positions[turned(Math.floor(i / 3)) * 3 + i % 3]),
    elements: pose.elements.map((_, i) => pose.elements[turned(i)]),
    categories: pose.categories.map((_, i) => pose.categories[turned(i)]),
    residueIndex: pose.residueIndex.map((_, i) => (pose.residueIndex[turned(i)] + 1) % residues),
    bonds: pose.bonds.map((i) => (i + 1) % pose.header.atoms),
    atomNames: pose.atomNames.map((_, i) => pose.atomNames[turned(i)]),
    residueNames: pose.residueNames.map((_, r) => pose.residueNames[turnedResidue(r)]),
    residueChains: pose.residueChains.map((_, r) => pose.residueChains[turnedResidue(r)]),
    residueNumbers: pose.residueNumbers.map((_, r) => pose.residueNumbers[turnedResidue(r)]) };
  for (const line of ["interactions selected", "interactions byres selected"]) {
    const { session, requests, warned, run } = following();
    selectAtoms(session, [6], "resn SER");
    const first = run(line);
    assert.deepEqual(groupA(requests[0].payload), ["SER"], line);
    requests[0].answer([]);
    await final(first);
    showPose(session, other);
    assert.deepEqual(groupA(requests[1].payload), ["SER"], line);
    assert.deepEqual(warned, [], line);
  }
});

/**
 * The same structure open twice, as 'scene' and 'twin' 100 Å further along x: the first's OG saved as the selection
 * and as the set 'kept', then `line` given and answered.
 */
async function twins(line: string) {
  const view = following();
  const twin = sample();
  twin.positions.forEach((x, i) => { if (i % 3 === 0) twin.positions[i] = x + 100; });
  view.session.add({ name: "twin", kind: "structure", scene: twin });
  selectAtoms(view.session, [6], "object scene and resn SER");
  view.session.defineSet("kept", view.session.selection!);
  const given = view.run(line);
  assert.deepEqual(groupA(view.requests[0].payload), ["SER"], line);
  assert.ok(view.requests[0].payload.positions.every(([x]) => x < 50), `${line}: the first's surroundings`);
  view.requests[0].answer([]);
  await final(given);
  return view;
}

test("following: the same structure twice, the one followed closed: its atoms are gone, never the other's", async () => {
  for (const line of ["interactions selected", "interactions byres selected", "interactions kept",
    "interactions byres kept"]) {
    const { session, requests, drawn, warned } = await twins(line);
    session.remove("scene");
    assert.equal(requests.length, 1, `${line}: nothing is asked`);
    assert.equal(drawn.at(-1), null, line);
    assert.equal(warned.length, 1, line);
    assert.match(warned[0], /^interactions · '.*' selects no atoms on what is shown; the lines are removed$/, line);
  }
});

test("following: the one followed closed, the rest of the expression goes on", async () => {
  for (const line of ["interactions selected or (object twin and resn SER)",
    "interactions kept or (object twin and resn SER)"]) {
    const view = following();
    view.session.add({ name: "twin", kind: "structure", scene: sample() });
    selectAtoms(view.session, [3, 4], "object scene and resn UNL"); // UNL of the first
    view.session.defineSet("kept", view.session.selection!);
    const given = view.run(line);
    assert.deepEqual(groupA(view.requests[0].payload), ["UNL", "SER"], line);
    view.requests[0].answer([]);
    await final(given);
    view.session.remove("scene");
    assert.equal(view.requests.length, 2, `${line}: still followed`);
    assert.deepEqual(groupA(view.requests[1].payload), ["SER"], `${line}: not the twin's UNL`);
    assert.deepEqual(view.warned, [], line);
  }
});

test("following: adding or closing another object never changes the atoms followed", async () => {
  for (const line of ["interactions selected", "interactions byres selected", "interactions kept"]) {
    const { session, requests, warned } = await twins(line);
    const followed = async (k: number, what: string) => {
      assert.equal(requests.length, k + 1, `${line}: ${what}`);
      assert.deepEqual(requests[k].payload, requests[0].payload, `${line}: ${what}`);
      requests[k].answer([]);
      await settled();
    };
    session.add({ name: "third", kind: "structure", scene: sample(2) });
    // The third stands where the first does, so it is in the surroundings sent: group A is still the one SER.
    assert.equal(requests.length, 2, line);
    assert.deepEqual(groupA(requests[1].payload), ["SER"], line);
    requests[1].answer([]);
    await settled();
    session.remove("third");
    await followed(2, "the third closed");
    session.remove("twin");
    await followed(3, "the twin closed");
    session.add({ name: "twin", kind: "structure", scene: following().scene });
    assert.deepEqual(groupA(requests[4].payload), ["SER"], `${line}: a twin opened again`);
    assert.deepEqual(warned, [], line);
  }
});

test("following: a compound query given with an empty saved selection keeps following as the coordinates change",
  async () => {
    const { session, scene, requests, drawn, warned, lines, run } = following();
    selectAtoms(session, [], "none");
    const first = run("interactions selected or resn UNL");
    assert.deepEqual(groupA(requests[0].payload), ["UNL"]);
    requests[0].answer(ONE_HBOND);
    await final(first);
    assert.equal(drawn.length, 1);
    scene.positions.set([0, 8, 0], 6 * 3); // a frame moves OG
    lines.follow();
    assert.equal(requests.length, 2, "still followed");
    assert.deepEqual(groupA(requests[1].payload), ["UNL"]);
    assert.deepEqual(requests[1].payload.positions[5], [0, 8, 0]);
    requests[1].answer(ONE_HBOND);
    await settled();
    assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 8, 0] }]);
    // A pose of the same size: still followed.
    showPose(session, sample());
    assert.equal(requests.length, 3);
    assert.deepEqual(groupA(requests[2].payload), ["UNL"]);
    assert.deepEqual(warned, []);
  });

test("following: a centre with an atom not in the system draws nothing for its event", async () => {
  const { session, requests, drawn, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer([event("salt_bridge", 2, 3, 4, 5, 3.5, null, ["O1"], ["OG"], { centre_a: [3, 99] }),
    ...ONE_HBOND]);
  await final(first);
  assert.deepEqual(session.interactions?.events[1].centre_a, [3, -1], "the missing member is kept, as -1");
  assert.deepEqual(drawn, [[{ type: "hbond", a: [0, 5, 0], b: [0, 10, 0] }]]);
});

test("following: a new installed scene (a pose) is asked about, the selection evaluated on it", async () => {
  const { session, requests, drawn, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  const pose = sample();
  pose.positions.set([0, 6, 0], 6 * 3);
  showPose(session, pose);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].payload.a, [2]);
  assert.deepEqual(requests[1].payload.positions[5], [0, 6, 0]);
  requests[1].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn.at(-1), [{ type: "hbond", a: [0, 5, 0], b: [0, 6, 0] }]);
  assert.equal(session.interactions?.scene, pose);
});

test("following: remove() drops the lines and any answer in flight", async () => {
  const { session, requests, drawn, lines, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  lines.follow();
  lines.remove(); // another scene opened
  assert.deepEqual(drawn.at(-1), null);
  requests[1].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(drawn.at(-1), null);
  assert.equal(session.interactions, undefined);
  session.install(sample());
  assert.equal(requests.length, 2, "nothing followed after the removal");
});

test("following: the engine's failure removes the lines and says so once", async () => {
  const { requests, drawn, warned, lines, run } = following();
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  lines.follow();
  requests[1].fail("the interactions engine failed: boom");
  await settled();
  assert.deepEqual(drawn.at(-1), null);
  assert.deepEqual(warned, ["interactions · the interactions engine failed: boom; the lines are removed"]);
  lines.follow();
  lines.follow();
  assert.equal(requests.length, 2, "nothing is followed any more");
  assert.equal(warned.length, 1);
});

test("the distances: one label per piece drawn from atom to atom, the water legs, none on a centre", () => {
  const s = sample();
  // Scene indices: N 0 (0,0,0), CA 1 (1,0,0), O 2 (WAT, 0,2,0), C1 3 (0,4,0), O1 4 (0,5,0), CA 5 (GLY, 30,0,0),
  // OG 6 (0,10,0).
  const labels = (events: EngineEvent[]) => distanceLabels(events, s.positions, s.header.atoms);
  // at_a → at_b, anchored at the midpoint of both atoms (the anchor's two atoms, A side first).
  assert.deepEqual(labels([event("hbond", 2, 4, 4, 6, 3.1, 160, ["O1"], ["OG"])]),
    [{ anchor: [4, 6], text: "5.0 Å" }]);
  // Through a water: a label on each leg, to the water and from it.
  assert.deepEqual(labels([event("water_bridge", 2, 0, 4, 0, 2.7, 140, ["O1"], ["N"], { agua: 2 })]),
    [{ anchor: [4, 2], text: "3.0 Å" }, { anchor: [2, 0], text: "2.0 Å" }]);
  // Through two waters (GLY's CA standing for the second): three legs.
  assert.deepEqual(labels([event("water_bridge2", 2, 4, 4, 6, 3, null, [], [], { agua: 2, agua2: 5 })]),
    [{ anchor: [4, 2], text: "3.0 Å" }, { anchor: [2, 5], text: "30.1 Å" }, { anchor: [5, 6], text: "31.6 Å" }]);
  // A piece ending on a ring's centre has none: π-stacking, T-shaped π, cation–π (its cation an atom).
  assert.deepEqual(labels([
    event("pi_stacking", 2, 0, 3, 0, 4, null, [], [], { centre_a: [3, 4], centre_b: [0, 1] }),
    event("pi_t", 2, 0, 3, 0, 5, 80, [], [], { centre_a: [3, 4], centre_b: [0, 1] }),
    event("cation_pi", 2, 4, 3, 6, 5, null, [], [], { centre_a: [3, 4] }),
  ]), []);
  // A side without its centre is its atom: a salt bridge from atom to atom has one.
  assert.deepEqual(labels([event("salt_bridge", 2, 0, 3, 0, 4, null, [], [])]), [{ anchor: [3, 0], text: "4.0 Å" }]);
  // An event that draws no line (an atom missing), or a type drawn in no colour, has none.
  assert.deepEqual(labels([event("hbond", 2, 4, 4, 6, 3, null, [], [], { at_b: null }),
    event("unknown", 2, 4, 4, 6, 3, null, [], [])]), []);
  // In the events' order; the length at the positions given (a frame moved OG).
  const moved = new Float32Array(s.positions);
  moved.set([0, 7.9, 0], 6 * 3);
  assert.deepEqual(distanceLabels([event("hbond", 2, 4, 4, 6, 3.1, 160, [], []),
    event("hydrophobic", 2, 0, 3, 1, 3.9, null, [], [])], moved, s.header.atoms),
    [{ anchor: [4, 6], text: "2.9 Å" }, { anchor: [3, 1], text: "4.1 Å" }]);
});

test("a distance's text: one decimal and the unit", () => {
  assert.equal(distanceText(2.94), "2.9 Å");
  assert.equal(distanceText(3), "3.0 Å");
  assert.equal(distanceText(12.26), "12.3 Å");
});

test("interactions distances off|on: the distances go and come back with the lines kept, the choice kept", async () => {
  const { session, requests, drawn, lines, toggled, run } = following();
  assert.deepEqual(lines.distances, [], "none before any result");
  const first = run("interactions resn UNL");
  requests[0].answer(ONE_HBOND);
  await final(first);
  // O1 (atom 4) to OG (atom 6), 5 Å apart.
  assert.deepEqual(lines.distances, [{ anchor: [4, 6], text: "5.0 Å" }]);
  const shown = lines.distances;
  assert.equal(lines.distances, shown, "the same list until it changes");
  assert.deepEqual(run("interactions distances off"), { ok: true, text: "interactions · distances off" });
  assert.equal(session.interactionDistances, false);
  assert.deepEqual(toggled, [false], "the host is told, after the choice is set");
  assert.deepEqual(lines.distances, []);
  assert.equal(drawn.length, 1, "the lines stay");
  // While off, a new result draws its lines and no distances.
  const second = run("interactions resn UNL");
  requests[1].answer([event("water_bridge", 2, 0, 4, 0, 2.7, 140, ["O1"], ["N"], { agua: 2 })]);
  await final(second);
  assert.equal(drawn.length, 2);
  assert.deepEqual(lines.distances, []);
  assert.deepEqual(run("  Interactions  DISTANCES  On "), { ok: true, text: "interactions · distances on" });
  assert.equal(session.interactionDistances, true);
  assert.deepEqual(toggled, [false, true]);
  assert.deepEqual(lines.distances, [{ anchor: [4, 2], text: "3.0 Å" }, { anchor: [2, 0], text: "2.0 Å" }]);
  // A frame followed: they go with the lines at once, and come with the new result.
  lines.follow();
  assert.deepEqual(lines.distances, []);
  requests[2].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(lines.distances, [{ anchor: [4, 6], text: "5.0 Å" }]);
  // `interactions off` removes them; on or off with none drawn shows none, and answers.
  run("interactions off");
  assert.deepEqual(lines.distances, []);
  assert.deepEqual(run("interactions distances off"), { ok: true, text: "interactions · distances off" });
  assert.deepEqual(run("interactions distances on"), { ok: true, text: "interactions · distances on" });
  assert.deepEqual(lines.distances, []);
  // Another scene opened (remove()) removes them too.
  const third = run("interactions resn UNL");
  requests[3].answer(ONE_HBOND);
  await final(third);
  assert.equal(lines.distances.length, 1);
  lines.remove();
  assert.deepEqual(lines.distances, []);
});

test("interactions distances needs on or off", () => {
  const { requests, toggled, session, run } = following();
  const message = "'interactions distances' needs on or off";
  assert.deepEqual(run("interactions distances"), { ok: false, position: 13, message });
  assert.deepEqual(run("interactions distances maybe"), { ok: false, position: 13, message });
  assert.deepEqual(run("interactions distances on now"), { ok: false, position: 13, message });
  assert.deepEqual(toggled, []);
  assert.equal(session.interactionDistances, undefined);
  assert.equal(requests.length, 0);
});

test("the line logged on a new pose or frame: 'interactions · pose N · COUNTS', the first answer's counts", async () => {
  const { session, requests, lines, at, logged, run } = following();
  at.pose = 2;
  const first = run("interactions resn UNL");
  requests[0].answer(EVENTS);
  const answer = await final(first);
  assert.deepEqual(logged, [], "the command's own answer is not logged again");
  assert.ok(answer.ok);
  const head = `interactions · ${countsText(session.interactions?.events ?? [])}`;
  assert.equal(answer.text.split("\n")[0], head);
  // A pose shown: once its result is drawn, one line, the first answer's counts.
  at.pose = 3;
  showPose(session, sample());
  assert.deepEqual(logged, [], "nothing until the result is drawn");
  requests[1].answer(EVENTS);
  await settled();
  assert.deepEqual(logged, [`interactions · pose 3 · ${head.slice("interactions · ".length)}`]);
  assert.equal(logged[0], "interactions · pose 3 · 5 (2 hbond, 1 hydrophobic, 1 pi_t, 1 water_bridge)");
  // A trajectory frame: 'frame N'.
  at.frame = 7;
  lines.follow();
  requests[2].answer(ONE_HBOND);
  await settled();
  assert.deepEqual(logged.slice(1), ["interactions · frame 7 · 1 (1 hbond)"]);
  // A stale answer (the positions moved meanwhile) logs nothing; the newest one does, once.
  lines.follow();
  at.frame = 8;
  lines.follow();
  requests[3].answer(ONE_HBOND);
  await settled();
  assert.equal(logged.length, 2);
  requests[4].answer([]);
  await settled();
  assert.deepEqual(logged.slice(2), ["interactions · frame 8 · 0"]);
  // With no pose or frame shown, nothing is logged.
  at.frame = null;
  lines.follow();
  requests[5].answer(ONE_HBOND);
  await settled();
  assert.equal(logged.length, 3);
  assert.equal(followedLine("pose", 4, []), "interactions · pose 4 · 0");
});

test("session lines: 'interactions SEL' while followed, a `selected` operand self-contained, then the switches off",
  async () => {
    const { session, requests, lines, toggled, run } = following();
    assert.deepEqual(lines.sessionLines(), []);
    // A `selected` term is written as the saved selection's text.
    selectAtoms(session, [3, 4], "resn UNL");
    const first = run("interactions byres selected");
    requests[0].answer(ONE_HBOND);
    await final(first);
    assert.deepEqual(lines.sessionLines(), ["interactions byres (resn UNL)"]);
    // Another selection saved later changes nothing written: the line never depends on the selection of the moment.
    selectAtoms(session, [6], "resn SER");
    assert.deepEqual(lines.sessionLines(), ["interactions byres (resn UNL)"]);
    // The line written, given again, asks about the same residues.
    const again = run(lines.sessionLines()[0]);
    assert.deepEqual(groupA(requests[1].payload), ["UNL"]);
    requests[1].answer(ONE_HBOND);
    await final(again);
    assert.deepEqual(lines.sessionLines(), ["interactions byres (resn UNL)"]);
    // `selected` alone: the saved selection's text, as it is.
    const alone = run("interactions selected");
    assert.deepEqual(groupA(requests[2].payload), ["SER"]);
    requests[2].answer([]);
    await final(alone);
    assert.deepEqual(lines.sessionLines(), ["interactions resn SER"]);
    // Each switch turned off follows, on its own line.
    run("interactions partners off");
    assert.deepEqual(lines.sessionLines(), ["interactions resn SER", "interactions partners off"]);
    run("interactions distances off");
    assert.deepEqual(lines.sessionLines(),
      ["interactions resn SER", "interactions partners off", "interactions distances off"]);
    // resetSwitches() puts both back on, the host told of the distances; with both on it does nothing.
    lines.resetSwitches();
    assert.equal(session.interactionPartners, true);
    assert.equal(session.interactionDistances, true);
    assert.deepEqual(toggled, [false, true]);
    assert.deepEqual(lines.sessionLines(), ["interactions resn SER"]);
    lines.resetSwitches();
    assert.deepEqual(toggled, [false, true]);
    // Off, or another scene opened (remove()): no line; a switch off with nothing followed is still written.
    run("interactions off");
    assert.deepEqual(lines.sessionLines(), []);
    run("interactions distances off");
    assert.deepEqual(lines.sessionLines(), ["interactions distances off"]);
    lines.remove();
    assert.deepEqual(lines.sessionLines(), ["interactions distances off"]);
  });

test("session lines: the atoms followed by their index ranges once the text selects others, its text again when it does not",
  async () => {
    const { session, requests, lines, run } = following();
    const scene = session.installed!.header.atoms;
    session.add({ name: "twin", kind: "structure", scene: sample() });
    // SER of the twin, the last atom, by its index.
    const og = 2 * scene - 1;
    selectAtoms(session, [og], `index ${og}`);
    const first = run("interactions selected");
    requests[0].answer([]);
    await final(first);
    assert.deepEqual(lines.sessionLines(), [`interactions index ${og}`]);
    session.remove("scene");
    assert.deepEqual(groupA(requests[1].payload), ["SER"]);
    assert.deepEqual(lines.sessionLines(), [`interactions index ${og - scene}`]);
    requests[1].answer([]);
    await settled();
    assert.deepEqual(lines.sessionLines(), [`interactions index ${og - scene}`]);
    // A selection followed as it was saved, its `within` since selecting others on the frame shown.
    selectAtoms(session, [3, 4], "within 1.5 of name C1");
    const fixed = run("interactions selected");
    requests[2].answer([]);
    await final(fixed);
    assert.deepEqual(lines.sessionLines(), ["interactions within 1.5 of name C1"]);
    session.installed!.positions.set([0, 9, 0], 4 * 3); // O1 away from C1
    lines.follow();
    assert.deepEqual(lines.sessionLines(), ["interactions index 3-4"]);
    requests[3].answer([]);
    await settled();
    // The `within` given itself is evaluated again at each frame: its text still selects what is followed.
    const given = run("interactions within 1.5 of name C1");
    requests[4].answer([]);
    await final(given);
    session.installed!.positions.set([0, 5, 0], 4 * 3);
    lines.follow();
    assert.deepEqual(lines.sessionLines(), ["interactions within 1.5 of name C1"]);
  });

test("session lines: none for a query whose atoms are all gone, its request in flight not answered yet", async () => {
  const { session, requests, lines, run } = following();
  session.add({ name: "twin", kind: "structure", scene: sample() });
  selectAtoms(session, [3, 4], "index 3-4"); // of the first object
  run("interactions selected");
  assert.deepEqual(lines.sessionLines(), ["interactions index 3-4"]);
  session.remove("scene"); // `index 3-4` would name the twin's
  assert.deepEqual(lines.sessionLines(), []);
  requests[0].answer([]);
  await settled();
  assert.deepEqual(lines.sessionLines(), []);
});

test("session lines: a set's name is written as the set's text, as a `selected` term is: evaluated again when given",
  async () => {
    const { session, requests, lines, run } = following();
    const scene = session.installed!;
    const mask = new Uint8Array(scene.header.atoms);
    mask[3] = mask[4] = 1;
    session.defineSet("lig", { scene, mask, atoms: 2, residues: 1, text: "resn UNL" });
    const first = run("interactions byres within 4 of (lig)");
    requests[0].answer([]);
    await final(first);
    assert.deepEqual(lines.sessionLines(), ["interactions byres within 4 of (resn UNL)"]);
    const alone = run("interactions lig");
    requests[1].answer([]);
    await final(alone);
    assert.deepEqual(lines.sessionLines(), ["interactions resn UNL"]);
  });
