import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_MODIFIERS } from "../src/core/figure.ts";
import { nameObject } from "../src/core/objects.ts";
import { DEFAULT_STYLE, type RuleSetting } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms, selectionSummary } from "../src/core/select.ts";
import { clipSessionLines } from "../src/session/clip_commands.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { CommandError, parseCommand } from "../src/session/grammar.ts";
import { registerMeasureCommands } from "../src/session/measure_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, ruleSessionLine, type SessionHost, sessionLines, type SessionRuleText,
  type SessionState } from "../src/session/session_commands.ts";

/** The kept pose's own rule: told apart by identity only. */
const POSE_RULE: SessionRuleText = { kind: "color", value: [0, 128, 255], text: "object dock-5 and elem C" };

type Open = SessionState["objects"][number];
/** An object of a library entry, named after it. */
const of = (id: number, entry: string, visible = true): Open =>
  ({ id, name: entry, visible, origin: { kind: "entry", entry } });
/** The object of pose 5 of `dock`, kept in that colour. */
const POSE_ID = 4;
const pose5 = (colour: string): Open =>
  ({ id: POSE_ID, name: "dock-5", visible: true, origin: { kind: "pose", docking: "dock", pose: 4, colour } });
/** A scene alone. */
const ALONE: SessionState["objects"] = [of(1, "trypsin")];

/**
 * A state built here: a docking with a hidden structure added and pose 5 kept, rules (the kept pose's own among them,
 * and a person's rule with the same text), modifiers and a selection.
 */
function state(): SessionState {
  return {
    objects: [of(1, "dock"), of(2, "water-box", false), pose5("#0080ff")],
    style: { ...DEFAULT_STYLE, representation: "licorice", color: "chain", thickness: 1.5, showWater: false,
      showIons: true, showHydrogens: true },
    rules: [
      { kind: "color", value: [240, 150, 44], text: "resn UNL and elem C" },
      { kind: "show", value: false, text: "water" },
      POSE_RULE,
      { kind: "representation", value: "ballstick", text: "(resn UNL) or resi 40" },
      { kind: "color", value: [0, 128, 255], text: "object dock-5 and elem C" },
      { kind: "cartoon", value: false, text: "resi 40-60" },
      { kind: "show", value: true, text: "resi 41" },
      { kind: "cartoon", value: true, text: "all" },
    ],
    look: "illustration",
    modifiers: { background: [0, 0, 0], outline: false, shadows: null },
    selection: { text: "resn UNL" },
    sets: [{ name: "pocket", text: "byres within 5 of resn UNL" }, { name: "Lig", text: "(resn UNL) and elem C" }],
    poseRuleOf: ownRule(POSE_RULE),
  };
}

/** poseRuleOf with that very rule pose 5's own, and no other. */
function ownRule(own: SessionRuleText): SessionState["poseRuleOf"] {
  return (rule) => (rule === own ? POSE_ID : null);
}

/** What a fake host saw: the lines run, the baseline put back, the scenes given with an `open`, in order. */
type Events = string[];

/** A host on that state, its module lines fixed, dispatching into `commands`; `loads` gives a line's load. */
function host(commands: Commands, saved: Map<string, string>, events: Events = [],
  loads: (line: string) => Promise<unknown> | null = () => null): SessionHost {
  return {
    session: state(),
    docking: () => ({ name: "dock", shown: 2 }),
    scenes: () => [],
    lines: {
      interactions: () => ["interactions resn UNL", "interactions distances off"],
      surface: () => ["surface protein", "surface color potential 8"],
      labels: () => ["label index 12"],
      measures: () => ["distance index 1, index 2"],
      fit: () => ["frame 2", "align protein", "frame 4"],
      box: () => ["box on"],
      view: () => ["view 1 2 3 0 0 0 1 40"],
      clip: () => clipSessionLines(5.25),
    },
    dispatch: (line, _turn, scene) => (scene && events.push(scene.session), scene?.left?.(),
      { result: commands.dispatch(line, "console"), load: loads(line) }),
    baseline: () => events.push("baseline"),
    save: async (name, text) => {
      saved.set(name, text);
      return { saved: `/inbox/${name}.vitrall` };
    },
    read: async (name) => saved.get(name) ?? null,
    list: async () => [...saved.keys()].sort(),
  };
}

const EXPECTED = [
  "open dock",
  "add water-box",
  "pose add 5 #0080ff",
  "object water-box off",
  "pose 3",
  // The fit, ending at the frame shown, before every line evaluated at it.
  "frame 2",
  "align protein",
  "frame 4",
  "style licorice",
  "scheme chain",
  "thickness 1.5",
  "water off",
  "ions on",
  "hydrogens on",
  "color #f0962c, resn UNL and elem C",
  "hide water",
  "draw ballstick, (resn UNL) or resi 40",
  "color #0080ff, object dock-5 and elem C",
  "hide cartoon, resi 40-60",
  "show resi 41",
  "show cartoon, all",
  // The kept pose's own rule, made first by its `pose add`, back in its place: third.
  "rule 1 to 3",
  "define pocket = byres within 5 of resn UNL",
  "define Lig = (resn UNL) and elem C",
  "look illustration",
  "background black",
  "outline off",
  "interactions resn UNL",
  "interactions distances off",
  // The surface, right after the interactions.
  "surface protein",
  "surface color potential 8",
  "label index 12",
  "distance index 1, index 2",
  "box on",
  "select resn UNL",
  "view 1 2 3 0 0 0 1 40",
  "clip 5.25",
];

test("the lines rebuild the view in order, each part from its own lines", () => {
  assert.deepEqual(sessionLines(host(new Commands(), new Map())), EXPECTED);
});

/** The state above with a copy made of pose 3 before pose 5 was kept, and one after it, hidden, on a trajectory's frame. */
function copies(context: readonly string[]): SessionState["objects"] {
  const [dock, box, pose] = state().objects;
  const before = (...objects: Open[]) => objects.map(({ id, name }) => ({ id, name }));
  const lig: Open = { id: 3, name: "lig", visible: true, origin: { kind: "copy",
    made: { text: "resn UNL", before: before(dock, box), context: ["pose 3"] } } };
  return [dock, box, lig, pose, { id: 5, name: "snap", visible: false, origin: { kind: "copy",
    made: { text: "index 0-9 12", before: before(dock, box, lig, pose), context } } }];
}

test("the objects' lines are object_lines.ts's, by where the objects came from: the pose's own rule by its object", () => {
  const h = host(new Commands(), new Map());
  const [dock, box, pose] = h.session.objects;
  const named = new Map([["open dock", "open dock as site"], ["add water-box", "add water-box as dock"],
    ["pose add 5 #0080ff", "pose add 5 #0080ff as best"], ["object water-box off", "object dock off"]]);
  const objects = [{ ...dock, name: "site" }, { ...box, name: "dock" }, { ...pose, name: "best" }];
  assert.deepEqual(sessionLines({ ...h, session: { ...h.session, objects } }), EXPECTED.map((l) => named.get(l) ?? l));
});

test("an object copied from a selection is its context then its line, in its place among the objects", () => {
  const h = host(new Commands(), new Map());
  const written = sessionLines({ ...h, session: { ...h.session, objects: copies(["pose 1"]) } });
  const at = EXPECTED.indexOf("pose add 5 #0080ff");
  // No trajectory in their context: the fit's lines as without copies, and the rules' places too.
  assert.deepEqual(written, [...EXPECTED.slice(0, at), "pose 3", "object lig = resn UNL", EXPECTED[at],
    "pose 1", "object snap = index 0-9 12", EXPECTED[at + 1], "object snap off", ...EXPECTED.slice(at + 2)]);
});

test("a copy made on a trajectory: `align off` comes before the fit saved, so that the copy's fit is not left", () => {
  const h = host(new Commands(), new Map());
  const context = ["pose 1", "align off", "frame 1", "center protein", "frame 5"];
  const written = sessionLines({ ...h, session: { ...h.session, objects: copies(context) } });
  const at = written.indexOf("object snap = index 0-9 12");
  assert.deepEqual(written.slice(at - context.length, at), context);
  assert.deepEqual(written.slice(written.lastIndexOf("pose 3")),
    ["pose 3", "align off", ...EXPECTED.slice(EXPECTED.indexOf("frame 2"))]);
  assert.equal(written.filter((l) => l === "align off").length, 2);
  // The trajectory closed since: no fit at the end, nor the `align off` before it.
  const closed = sessionLines({ ...h, session: { ...h.session, objects: copies(context) },
    lines: { ...h.lines, fit: () => [] } });
  assert.equal(closed.filter((l) => l === "align off").length, 1);
});

test("session save writes a copy made beside an object closed since, and closes it where it was closed", async () => {
  const commands = new Commands(), saved = new Map<string, string>(), h = host(commands, saved);
  const [dock, box, lig, pose, snap] = copies([]);
  registerSessionCommands(commands, { ...h, session: { ...h.session, objects: [dock, lig, pose, snap],
    closed: [{ id: box.id, name: box.name, origin: box.origin, made: snap.id }] } });
  const result = commands.dispatch("session save s1", "console");
  assert.ok(result?.ok);
  assert.equal((await result.later)?.ok, true);
  const lines = saved.get("s1")!.split("\n");
  assert.deepEqual(lines.slice(1, 10), ["open dock", "add water-box", "pose 3", "object lig = resn UNL",
    "pose add 5 #0080ff", "object snap = index 0-9 12", "close water-box", "object snap off", "pose 3"]);
});

test("session save refuses a copy whose name a scene of the library took since, and writes nothing", () => {
  const commands = new Commands(), saved = new Map<string, string>(), h = host(commands, saved);
  // `vitrall open --add` can list a scene of a copy's name after the copy was made: its line would be refused.
  registerSessionCommands(commands, { ...h, session: { ...h.session, objects: copies([]) }, scenes: () => ["dock", "snap"] });
  assert.deepEqual(commands.dispatch("session save s1", "console"),
    { ok: false, position: 0, message: "snap cannot be saved: a scene of the library is named snap now" });
  assert.equal(saved.size, 0);
  // A scene's own name (the docking's, not a copy) is no reason to refuse.
  const plain = host(new Commands(), new Map());
  assert.ok(sessionLines({ ...plain, scenes: () => ["dock", "water-box"] }).length > 0);
});

test("the surface's lines come right after the interactions', and none are written without a surface", () => {
  const h = host(new Commands(), new Map());
  const after = (lines: string[]) => {
    const last = lines.lastIndexOf("interactions distances off");
    assert.ok(last >= 0);
    return lines.slice(last + 1, last + 3);
  };
  // A surface coloured by a property: `surface SEL`, then `surface color MODE [R]`, before the labels.
  const coloured = sessionLines(h);
  assert.deepEqual(after(coloured), ["surface protein", "surface color potential 8"]);
  assert.equal(coloured[coloured.indexOf("surface color potential 8") + 1], "label index 12");
  // In the atoms' colouring: `surface SEL` alone, still right after the interactions'.
  const plain = sessionLines({ ...h, lines: { ...h.lines, surface: () => ["surface resn LYS or resn ASP"] } });
  assert.deepEqual(after(plain), ["surface resn LYS or resn ASP", "label index 12"]);
  // Without a surface: no surface line, the labels right after the interactions'.
  const none = sessionLines({ ...h, lines: { ...h.lines, surface: () => [] } });
  assert.ok(!none.some((l) => l.startsWith("surface")));
  assert.deepEqual(after(none), ["label index 12", "distance index 1, index 2"]);
  assert.deepEqual(none, EXPECTED.filter((l) => !l.startsWith("surface")));
});

test("a kept pose's own rule is left out by identity; a person's rule with the same text is written", () => {
  const lines = sessionLines(host(new Commands(), new Map()));
  assert.equal(lines.filter((l) => l === "color #0080ff, object dock-5 and elem C").length, 1);
  // Without the kept pose's own rule (the same text, not the same object), both are written as a person's.
  const h = host(new Commands(), new Map());
  const s = h.session;
  const copy: SessionState = { ...s, rules: s.rules.map((r) => ({ ...r })), poseRuleOf: () => null };
  const written = sessionLines({ ...h, session: copy });
  assert.equal(written[written.indexOf("pose add 5 #0080ff") + 1], "remove 1");
  assert.equal(written.filter((l) => l === "color #0080ff, object dock-5 and elem C").length, 2);
});

test("a kept pose's colour is the one it was kept with, even once its rule was removed (by reset, say)", () => {
  // `open dock`, `pose add 5 #123456`, `reset`: the pose stays, its rule is gone.
  const h = host(new Commands(), new Map());
  const [dock, box] = h.session.objects;
  const objects = [dock, box, pose5("#123456")];
  assert.ok(sessionLines({ ...h, session: { ...h.session, objects, rules: [] } }).includes("pose add 5 #123456"));
  // The colour kept is the origin's, whatever a rule's.
  assert.ok(sessionLines({ ...h, session: { ...h.session, objects } }).includes("pose add 5 #123456"));
});

test("an off rule's line is followed at once by `rule last off`; a kept pose's own rule off, its `pose add` line", () => {
  const h = host(new Commands(), new Map());
  const s = h.session;
  // The person's `hide water` off, and the kept pose's own rule off (still its own, by identity).
  const poseOff: SessionRuleText = { ...POSE_RULE, off: true };
  const rules = s.rules.map((r, k) => (k === 1 ? { ...r, off: true as const } : r === POSE_RULE ? poseOff : r));
  const off: SessionState = { ...s, rules, poseRuleOf: ownRule(poseOff) };
  const written = sessionLines({ ...h, session: off });
  const expected = [...EXPECTED];
  expected.splice(expected.indexOf("hide water") + 1, 0, "rule last off");
  expected.splice(expected.indexOf("pose add 5 #0080ff") + 1, 0, "rule last off");
  assert.deepEqual(written, expected);
  // Every rule on: no `rule last off` at all.
  assert.ok(!sessionLines(h).includes("rule last off"));
});

/**
 * The rules the lines give back as they run, each named: a `pose add N` line's own rule 'pose N', a rule line by itself,
 * ' (off)' added by `rule last off`; `remove K` and `rule K to M` acting on them as the commands do.
 */
function replayedRules(lines: readonly string[]): string[] {
  const rules: string[] = [];
  for (const line of lines) {
    const pose = /^pose add (\d+)/.exec(line), removed = /^remove (\d+)$/.exec(line);
    const moved = /^rule (\d+) to (\d+)$/.exec(line);
    if (pose) rules.push(`pose ${pose[1]}`);
    else if (/^(color|hide|show|draw) /.test(line)) rules.push(line);
    else if (line === "rule last off") rules[rules.length - 1] += " (off)";
    else if (removed) rules.splice(Number(removed[1]) - 1, 1);
    else if (moved) rules.splice(Number(moved[2]) - 1, 0, ...rules.splice(Number(moved[1]) - 1, 1));
  }
  return rules;
}

/** The rules as replayedRules names them, as they were saved: a kept pose's own one 'pose N'. */
function savedRules(session: SessionState): string[] {
  return session.rules.map((r) => `${session.poseRuleOf(r) !== null ? `pose ${/dock-(\d+)/.exec(r.text)![1]}`
    : ruleSessionLine(r)}${r.off ? " (off)" : ""}`);
}

test("the rules come back in their order: a kept pose's own rule moved to its place, off ones off", () => {
  const h = host(new Commands(), new Map());
  const s = h.session;
  const lines = sessionLines(h);
  assert.deepEqual(replayedRules(lines), savedRules(s));
  assert.equal(lines.filter((l) => /^rule \d+ to \d+$/.test(l)).length, 1);
  // A person's colour on the pose put before the pose's own (`rule last up`): the pose's red wins, and still does.
  const red: SessionRuleText = { kind: "color", value: [255, 0, 0], text: "object dock-5 and elem C" };
  const blue: SessionRuleText = { kind: "color", value: [0, 0, 255], text: "object dock-5 and elem C" };
  const upped: SessionState = { ...s, objects: [...s.objects.slice(0, 2), pose5("#ff0000")], rules: [blue, red],
    poseRuleOf: ownRule(red) };
  const written = sessionLines({ ...h, session: upped });
  assert.ok(written.includes("pose add 5 #ff0000"));
  assert.equal(written[written.indexOf("color #0000ff, object dock-5 and elem C") + 1], "rule 1 to 2");
  assert.deepEqual(replayedRules(written), ["color #0000ff, object dock-5 and elem C", "pose 5"]);
  // The pose's own rule off and last, a person's off first.
  const poseOff: SessionRuleText = { ...red, off: true };
  const hidden: SessionRuleText = { kind: "show", value: false, text: "water", off: true };
  const last: SessionState = { ...s, rules: [hidden, blue, poseOff], poseRuleOf: ownRule(poseOff) };
  assert.deepEqual(replayedRules(sessionLines({ ...h, session: last })), savedRules(last));
  // Every rule in place already (the pose's own first): no move.
  const first: SessionState = { ...s, rules: [red, blue], poseRuleOf: ownRule(red) };
  assert.ok(!sessionLines({ ...h, session: first }).some((l) => l.startsWith("rule ")));
});

test("a kept pose whose own rule is no longer listed (replaced, removed) has the rule its `pose add` makes removed", () => {
  const h = host(new Commands(), new Map());
  const s = h.session;
  // `rule 3 = draw ballstick, object dock-5`: the pose's own colour replaced in its place.
  const ballstick: SessionRuleText = { kind: "representation", value: "ballstick", text: "object dock-5" };
  const replaced: SessionState = { ...s, rules: s.rules.map((r) => (r === POSE_RULE ? ballstick : r)) };
  const lines = sessionLines({ ...h, session: replaced });
  assert.equal(lines[lines.indexOf("pose add 5 #0080ff") + 1], "remove 1");
  assert.deepEqual(replayedRules(lines), savedRules(replaced));
  assert.equal(replayedRules(lines).length, replaced.rules.length);
  assert.ok(!lines.some((l) => /^rule \d+ to/.test(l)));
  // Removed by `reset`, its colour kept: `pose add` with it, then its rule removed.
  const reset = sessionLines({ ...h, session: { ...s, rules: [] } });
  assert.equal(reset[reset.indexOf("pose add 5 #0080ff") + 1], "remove 1");
  assert.deepEqual(replayedRules(reset), []);
});

test("a rule whose text selects no atoms now is written on its atoms' indices; one on no atoms as its text", () => {
  const scene = { header: { atoms: 4 } } as unknown as Scene;
  const none = () => [];
  const bare: SessionState = { objects: ALONE, style: DEFAULT_STYLE,
    installed: scene, look: "studio", modifiers: NO_MODIFIERS, selection: null, sets: [], poseRuleOf: () => null,
    rules: [
      { kind: "show", value: false, text: "all", mask: Uint8Array.from([1, 1, 1, 1]) },
      // On a trajectory, a `within` fixed at another frame: its text now selects none, its atoms are some.
      { kind: "color", value: [0, 0, 255], text: "index 7", mask: Uint8Array.from([0, 1, 1, 0]), off: true },
      // Left on no atoms by a pose or a frame, and off: its own line, so that `rule last off` acts on it.
      { kind: "show", value: true, text: "index 9", mask: Uint8Array.from([0, 0, 0, 0]), off: true },
    ] };
  const lines = sessionLines({ session: bare, docking: () => null, scenes: () => [],
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  assert.deepEqual(lines.filter((l) => /^(hide|show|color|rule) /.test(l)),
    ["hide all", "color #0000ff, index 1-2", "rule last off", "show index 9", "rule last off"]);
});

test("each rule is the line that makes it", () => {
  assert.equal(ruleSessionLine({ kind: "show", value: true, text: "protein" }), "show protein");
  assert.equal(ruleSessionLine({ kind: "show", value: false, text: "water" }), "hide water");
  assert.equal(ruleSessionLine({ kind: "representation", value: "spacefill", text: "ligand" }),
    "draw spacefill, ligand");
  assert.equal(ruleSessionLine({ kind: "color", value: [1, 2, 255], text: "elem C" }), "color #0102ff, elem C");
  assert.equal(ruleSessionLine({ kind: "scheme", value: "ss", text: "resn BEN" }), "color ss, resn BEN");
  assert.equal(ruleSessionLine({ kind: "cartoon", value: true, text: "chain A" }), "show cartoon, chain A");
  assert.equal(ruleSessionLine({ kind: "cartoon", value: false, text: "chain A" }), "hide cartoon, chain A");
});

test("a colour or scheme rule on one part ends its line with the part, which reads back as the same setting", () => {
  assert.equal(ruleSessionLine({ kind: "color", value: [240, 150, 44], part: "cartoon", text: "resn BEN" }),
    "color #f0962c, resn BEN, cartoon");
  assert.equal(ruleSessionLine({ kind: "color", value: [255, 0, 255], part: "surface", text: "protein" }),
    "color #ff00ff, protein, surface");
  assert.equal(ruleSessionLine({ kind: "scheme", value: "element", part: "atoms", text: "resn BEN" }),
    "color element, resn BEN, atoms");
  // On its atoms' index ranges, when its text selects none now: the part kept.
  const scene = { header: { atoms: 4 } } as unknown as Scene;
  const none = () => [];
  const bare: SessionState = { objects: ALONE, style: DEFAULT_STYLE,
    installed: scene, look: "studio", modifiers: NO_MODIFIERS, selection: null, sets: [], poseRuleOf: () => null,
    rules: [
      { kind: "color", value: [0, 0, 255], part: "cartoon", text: "index 7", mask: Uint8Array.from([0, 1, 1, 0]),
        off: true },
      { kind: "scheme", value: "chain", part: "surface", text: "all", mask: Uint8Array.from([1, 1, 1, 1]) },
    ] };
  const lines = sessionLines({ session: bare, docking: () => null, scenes: () => [],
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  assert.deepEqual(lines.filter((l) => /^(color|rule) /.test(l)),
    ["color #0000ff, index 1-2, cartoon", "rule last off", "color chain, all, surface"]);
  // Each line reads back as its rule's setting, the part included.
  for (const rule of bare.rules) {
    const command = parseCommand(ruleSessionLine(rule));
    assert.ok(command && command.kind === "color");
    assert.equal(command.part, rule.kind === "color" || rule.kind === "scheme" ? rule.part : undefined);
    assert.deepEqual(command.value, rule.value);
    assert.equal("scheme" in command, rule.kind === "scheme");
  }
});

test("a scene alone without modifiers: open, the base style, the look and the module lines", () => {
  const h = host(new Commands(), new Map());
  const bare: SessionState = { objects: ALONE, style: DEFAULT_STYLE,
    rules: [], look: "studio", modifiers: NO_MODIFIERS, selection: null, sets: [], poseRuleOf: () => null };
  const none = () => [];
  const lines = sessionLines({ session: bare, docking: () => null, scenes: () => [],
    lines: { interactions: none, surface: none, labels: none, measures: none,
      fit: () => ["frame 2", "align protein", "frame 4"], box: none, view: () => ["view 0 0 0 0 0 0 1 50"],
      clip: () => clipSessionLines(null) } });
  const on = (value: boolean) => (value ? "on" : "off");
  assert.deepEqual(lines, ["open trypsin", "frame 2", "align protein", "frame 4",
    `style ${DEFAULT_STYLE.representation}`, `scheme ${DEFAULT_STYLE.color}`, `thickness ${DEFAULT_STYLE.thickness}`,
    `water ${on(DEFAULT_STYLE.showWater)}`, `ions ${on(DEFAULT_STYLE.showIons)}`,
    `hydrogens ${on(DEFAULT_STYLE.showHydrogens)}`, "look studio", "view 0 0 0 0 0 0 1 50"]);
  assert.throws(() => sessionLines({ ...h, session: { ...bare, objects: [] } }),
    (e: unknown) => e instanceof CommandError && e.message === "no scene is shown" && e.position === 0);
});

/** The words a session's lines start with. */
const WORDS = ["open", "add", "pose", "object", "frame", "align", "style", "scheme", "thickness", "water", "ions", "hydrogens", "color",
  "hide", "draw", "show", "rule", "remove", "look", "background", "outline", "interactions", "surface", "label", "distance", "box",
  "define", "select", "view", "clip"];

/**
 * A registry with the session commands and recording commands for the words a session's lines start with: `refuse` is
 * refused when read, `later` answers later (with `laterResult`).
 */
function registry(options: { refuse?: string; later?: string; laterResult?: CommandResult;
  loads?: (line: string) => Promise<unknown> | null } = {}) {
  const commands = new Commands();
  const events: Events = [];
  const saved = new Map<string, string>();
  for (const name of WORDS) {
    commands.register<string>({ name, usage: name, summary: name, parse: (line) => line, run: (line) => {
      if (line === options.refuse) throw new CommandError("refused here", 3);
      events.push(line);
      if (line === options.later) {
        return { text: "working", later: Promise.resolve(options.laterResult ?? { ok: true, text: "done" }) };
      }
      return name;
    } });
  }
  registerSessionCommands(commands, host(commands, saved, events, options.loads));
  const ran = () => events.filter((e) => e !== "baseline" && !e.endsWith(".vitrall"));
  return { commands, events, ran, saved };
}

test("session save posts the lines and answers at once, then where it saved them", async () => {
  const { commands, saved } = registry();
  const result = commands.dispatch("session save s1", "console");
  assert.ok(result?.ok);
  // Its first line, a comment, says how its numbers are read (old_numbers.ts); it is one of the file's lines.
  assert.equal(result.text, `session save · s1.vitrall · ${EXPECTED.length + 1} lines · saving…`);
  assert.deepEqual(await result.later, { ok: true,
    text: `session save · s1.vitrall · ${EXPECTED.length + 1} lines · saved /inbox/s1.vitrall` });
  assert.equal(saved.get("s1"), `# resi N: the residue without a letter\n${EXPECTED.join("\n")}\n`);
});

test("session save writes a kept pose whose docking is closed: the docking opened first, closed, no `pose N` line", async () => {
  // `open dock`, `pose add 2`, `close dock`: dock-2 is the only object open; the docking is kept closed.
  const commands = new Commands(), saved = new Map<string, string>();
  const h = host(commands, saved);
  const alone: SessionState = { ...h.session, objects: [{ id: 2, name: "dock-2", visible: true,
    origin: { kind: "pose", docking: "dock", pose: 1, colour: "#2a9d8f" } }],
  closed: [{ id: 1, name: "dock", origin: { kind: "entry", entry: "dock" }, made: 2 }] };
  registerSessionCommands(commands, { ...h, session: alone, docking: () => null });
  const result = commands.dispatch("session save s1", "console");
  assert.ok(result?.ok);
  assert.equal((await result.later)?.ok, true);
  const lines = saved.get("s1")!.split("\n");
  assert.deepEqual(lines.slice(1, 6), ["open dock", "pose add 2 #2a9d8f", "remove 1", "close dock", "frame 2"]);
  assert.ok(!lines.some((l) => /^pose \d/.test(l)));
  // A kept pose of a docking the state holds neither open nor closed is refused, writing nothing.
  const other = new Commands(), none = new Map<string, string>();
  registerSessionCommands(other, { ...host(other, none), session: { ...alone, closed: [] }, docking: () => null });
  assert.deepEqual(other.dispatch("session save s1", "console"), { ok: false, position: 0,
    message: "dock-2 was kept from a docking no longer open: open it again, or close dock-2" });
  assert.equal(none.size, 0);
});

test("session refuses a bad line, and says when the post fails", async () => {
  const { commands } = registry();
  assert.deepEqual(commands.dispatch("session save a.b", "console"),
    { ok: false, position: 13, message: "a name is letters, digits, - and _" });
  assert.deepEqual(commands.dispatch("session", "console"),
    { ok: false, position: 7, message: "'session' takes save NAME or open NAME" });
  assert.deepEqual(commands.dispatch("session close s1", "console"),
    { ok: false, position: 8, message: "'session' takes save NAME or open NAME" });
  assert.deepEqual(commands.dispatch("session open", "console"),
    { ok: false, position: 12, message: "'session open' needs a name" });
  assert.deepEqual(commands.dispatch("session save bad name", "console"),
    { ok: false, position: 17, message: "'session save' takes one name, found 'name'" });
  const failing = new Commands();
  registerSessionCommands(failing, { ...host(failing, new Map()), save: () => Promise.reject(new Error("POST: 500")) });
  const result = failing.dispatch("session save s1", "console");
  assert.ok(result?.ok);
  assert.deepEqual(await result.later, { ok: false, position: 0, message: "s1.vitrall not saved: POST: 500" });
});

test("session open runs the lines in order, skipping # and blank lines, the baseline put back as its scene opens", async () => {
  const { commands, events, saved } = registry();
  saved.set("s1", "# trypsin, for the figure\nopen dock\n\n  # the style\nstyle licorice\r\n   \nlook illustration\n");
  const result = commands.dispatch("session open s1", "console");
  assert.ok(result?.ok);
  assert.equal(result.text, "session open · s1 · reading…");
  assert.deepEqual(await result.later, { ok: true, text: "session open · s1 · 3 lines" });
  // The baseline once the scene shown is left, for the opening to say; before the lines of a session that opens none.
  assert.deepEqual(events, ["s1.vitrall", "baseline", "open dock", "style licorice", "look illustration"]);
});

test("session open awaits each line's own load before the next", async () => {
  let opened: (() => void) | null = null;
  const loads = (line: string) => (line === "open dock" ? new Promise<void>((resolve) => { opened = resolve; }) : null);
  const { commands, ran, saved } = registry({ loads });
  saved.set("s1", "open dock\nstyle licorice\n");
  const result = commands.dispatch("session open s1", "console");
  assert.ok(result?.ok);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(ran(), ["open dock"]);
  assert.ok(opened);
  (opened as () => void)();
  assert.deepEqual(await result.later, { ok: true, text: "session open · s1 · 2 lines" });
  assert.deepEqual(ran(), ["open dock", "style licorice"]);
});

test("a load that fails stops the replay: the next line never runs", async () => {
  const loads = (line: string) => (line === "pose 3" ? Promise.reject(new Error("pose 3 could not be read")) : null);
  const { commands, ran, saved } = registry({ loads });
  saved.set("s1", "open dock\n# the pose\npose 3\nstyle licorice\n");
  const result = commands.dispatch("session open s1", "console");
  assert.ok(result?.ok);
  assert.deepEqual(await result.later, { ok: false, position: 0,
    message: "session open · s1 · line 3: pose 3 could not be read" });
  assert.deepEqual(ran(), ["open dock", "pose 3"]);
});

test("a frame or pose superseded (its load resolving null) stops the replay; one resolving void does not", async () => {
  let superseded: ((k: null) => void) | null = null;
  const loads = (line: string) => {
    if (line === "open dock") return Promise.resolve(undefined);
    if (line === "frame 4") return new Promise<null>((resolve) => { superseded = resolve; });
    return null;
  };
  const frames = registry({ loads });
  frames.saved.set("s1", "open dock\nframe 4\nstyle licorice\n");
  const one = frames.commands.dispatch("session open s1", "console");
  assert.ok(one?.ok);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(frames.ran(), ["open dock", "frame 4"]);
  assert.ok(superseded);
  (superseded as (k: null) => void)(null); // another seek asked for meanwhile: frame 4 is never drawn
  assert.deepEqual(await one.later, { ok: false, position: 0,
    message: "session open · s1 · line 2: frame 4 was not shown" });
  assert.deepEqual(frames.ran(), ["open dock", "frame 4"]);

  const poses = registry({ loads: (line) => (line === "pose 3" ? Promise.resolve(null) : null) });
  poses.saved.set("s1", "open dock\npose 3\nstyle licorice\n");
  const two = poses.commands.dispatch("session open s1", "console");
  assert.ok(two?.ok);
  assert.deepEqual(await two.later, { ok: false, position: 0,
    message: "session open · s1 · line 2: pose 3 was not shown" });
  assert.deepEqual(poses.ran(), ["open dock", "pose 3"]);
});

test("a superseded `pose next` names the pose it resolved to", async () => {
  const commands = new Commands();
  const ran: string[] = [];
  for (const name of ["open", "pose", "style"]) {
    commands.register<string>({ name, usage: name, summary: name, parse: (line) => line, run: (line) => {
      ran.push(line);
      return line === "pose next" ? "pose 3" : name;
    } });
  }
  const saved = new Map([["s1", "open dock\npose next\nstyle licorice\n"]]);
  registerSessionCommands(commands, host(commands, saved, [],
    (line) => (line === "pose next" ? Promise.resolve(null) : null)));
  const result = commands.dispatch("session open s1", "console");
  assert.ok(result?.ok);
  assert.deepEqual(await result.later, { ok: false, position: 0,
    message: "session open · s1 · line 2: pose 3 was not shown" });
  assert.deepEqual(ran, ["open dock", "pose next"]);
});

test("a later answer that fails, a refused line and an unknown command stop the replay", async () => {
  const failed: CommandResult = { ok: false, position: 0, message: "pose 5 is already in the view as dock-5" };
  const later = registry({ later: "pose add 5", laterResult: failed });
  later.saved.set("s1", "open dock\npose add 5\nstyle licorice\n");
  const one = later.commands.dispatch("session open s1", "console");
  assert.ok(one?.ok);
  assert.deepEqual(await one.later, { ok: false, position: 0,
    message: "session open · s1 · line 2: pose 5 is already in the view as dock-5" });
  assert.deepEqual(later.ran(), ["open dock", "pose add 5"]);

  const refused = registry({ refuse: "style nope" });
  refused.saved.set("s1", "open dock\n# a comment\nstyle nope\nlook illustration\n");
  const two = refused.commands.dispatch("session open s1", "console");
  assert.ok(two?.ok);
  assert.deepEqual(await two.later, { ok: false, position: 0, message: "session open · s1 · line 3: refused here" });
  assert.deepEqual(refused.ran(), ["open dock"]);

  refused.saved.set("s2", "open dock\nnope\nlook illustration\n");
  const three = refused.commands.dispatch("session open s2", "console");
  assert.ok(three?.ok);
  assert.deepEqual(await three.later, { ok: false, position: 0,
    message: "session open · s2 · line 2: unknown command 'nope': `help` lists them" });
});

test("session open refuses an unknown name, without touching the view", async () => {
  const { commands, events } = registry();
  const missing = commands.dispatch("session open nothing", "console");
  assert.ok(missing?.ok);
  assert.deepEqual(await missing.later, { ok: false, position: 13, message: "no session 'nothing'" });
  assert.deepEqual(events, []);
});

test("a session saved opens again into the same lines", async () => {
  const { commands, ran } = registry();
  const saving = commands.dispatch("session save s1", "console");
  assert.ok(saving?.ok);
  await saving.later;
  const opening = commands.dispatch("session open s1", "console");
  assert.ok(opening?.ok);
  assert.deepEqual(await opening.later, { ok: true, text: `session open · s1 · ${EXPECTED.length} lines` });
  assert.deepEqual(ran(), EXPECTED);
});

test("sessions lists the names saved, one per line, or none", async () => {
  const { commands, saved } = registry();
  const none = commands.dispatch("sessions", "console");
  assert.ok(none?.ok);
  assert.equal(none.text, "sessions · asking the server…");
  assert.deepEqual(await none.later, { ok: true, text: "no sessions" });
  saved.set("b", "open dock\n");
  saved.set("a", "open dock\n");
  const some = commands.dispatch("sessions", "console");
  assert.ok(some?.ok);
  assert.deepEqual(await some.later, { ok: true, text: "a\nb" });
  assert.deepEqual(commands.dispatch("sessions all", "console"),
    { ok: false, position: 9, message: "'sessions' takes no value, found 'all'" });
});

test("each command has its help summary", () => {
  const { commands } = registry();
  assert.match(commands.describe("session") ?? "", /^session save NAME · session open NAME\n\S/);
  assert.match(commands.describe("sessions") ?? "", /^sessions\n\S/);
});

/** A scene of these residues, one carbon each, 1 Å apart along x, as an object of that name. */
function residuesOf(name: string, ...residues: string[]): Scene {
  const n = residues.length, table = [...new Set(residues)];
  return nameObject({
    header: { format: "vitrall-scene", version: 2, title: name, atoms: n, bonds: 0, residues: n,
      bounds: [[0, 0, 0], [n - 1, 0, 0]], box: null, categories: ["other"],
      names: { atoms: ["C"], residues: table, chains: ["A"] }, arrays: {} },
    positions: Float32Array.from({ length: n * 3 }, (_, i) => (i % 3 === 0 ? i / 3 : 0)),
    elements: new Uint8Array(n).fill(6), categories: new Uint8Array(n), radii: new Float32Array(n).fill(1.7),
    residueIndex: Uint32Array.from({ length: n }, (_, i) => i), bonds: new Uint32Array(0),
    atomNames: new Uint16Array(n), residueNames: Uint16Array.from(residues, (r) => table.indexOf(r)),
    residueChains: new Uint16Array(n), residueNumbers: Int32Array.from({ length: n }, (_, i) => i + 1),
  }, name);
}

/** A real Session of these scenes, each an entry of its name, with the measure commands; what it saves. */
function opened(...scenes: Scene[]) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const parts = scenes.map((scene) => ({ name: scene.header.title, kind: "structure", scene }));
  session.install(scenes[0], [], [parts[0]]);
  for (const part of parts.slice(1)) session.add(part);
  const commands = new Commands(), measures = registerMeasureCommands(commands, { session }), none = () => [];
  /** The atoms the text selects now, with it: a rule's, a set's or the selection's. */
  const kept = (text: string) => {
    const scene = session.installed!, mask = selectAtoms(scene, text);
    return { scene, text, mask, ...selectionSummary(scene, mask) };
  };
  return { session, kept, run: (line: string) => commands.dispatch(line, "console"),
    /** The lines that start with one of these words. */
    saved: (...words: string[]) => sessionLines({ session, docking: () => null, scenes: none,
      lines: { interactions: none, surface: none, labels: none, measures: measures.sessionLines, fit: none, box: none,
        view: none, clip: none } }).filter((line) => words.includes(line.split(" ")[0])) };
}

const RED: RuleSetting = { kind: "color", value: [255, 0, 0] };

test("an object closed before them: the rule, the set, the measure and the selection are written on their own atoms", () => {
  const { session, kept, run, saved } = opened(residuesOf("first", "ALA", "GLY", "SER"),
    residuesOf("second", "BEN", "ALA", "GLY", "SER", "HIS"));
  const rule = kept("index 3"), set = kept("index 3-4"), selection = kept("index 4 6-7");
  session.addRule(RED, rule.text, rule.mask);
  session.addRule({ kind: "show", value: false }, "resn HIS", kept("resn HIS").mask);
  session.defineSet("pair", set);
  session.setSelection(selection);
  assert.equal(run("distance index 3, index 4-5")?.ok, true);
  const words = ["open", "add", "color", "hide", "define", "distance", "select"];
  // Nothing closed: every text as it was given.
  assert.deepEqual(saved(...words), ["open first", "add second", "color #ff0000, index 3", "hide resn HIS",
    "define pair = index 3-4", "distance index 3, index 4-5", "select index 4 6-7"]);
  // `index 3` still selects an atom once the first is closed, another one: the line names the rule's own.
  session.remove("first");
  assert.equal(selectAtoms(session.installed!, "index 3")[3], 1);
  assert.deepEqual(saved(...words), ["open second", "color #ff0000, index 0", "hide resn HIS", "define pair = index 0-1",
    "distance index 0, index 1-2", "select index 1 3-4"]);
  // What the view lists goes on saying the texts as given.
  assert.deepEqual([session.rules[0].text, session.sets[0].text, session.selection?.text],
    ["index 3", "index 3-4", "index 4 6-7"]);
  assert.deepEqual(run("measures"), { ok: true, text: "1 · distance 1.50 Å between centres · index 3, index 4-5" });
});

test("a rule a copy holds only by having been copied is written with the copy's atoms; one whose text selects them, as it is", () => {
  const { session, kept, saved } = opened(residuesOf("tryp", "ALA", "BEN", "BEN"));
  for (const text of ["object tryp and resn BEN", "resn BEN"]) session.addRule(RED, text, kept(text).mask);
  const { mask } = kept("resn BEN");
  session.copy("lig", mask, { text: "resn BEN", before: [{ id: session.objects[0].id, name: "tryp" }], context: [] });
  assert.deepEqual(saved("open", "object", "color"),
    ["open tryp", "object lig = resn BEN", "color #ff0000, index 1-4", "color #ff0000, resn BEN"]);
  assert.deepEqual([...session.rules[0].mask], [0, 1, 1, 1, 1]);
});

test("a rule on no atoms keeps its text, or is on `none` once an object renamed has the name it says", () => {
  const { session, kept, saved } = opened(residuesOf("tryp", "ALA", "BEN"), residuesOf("cage", "GLY"));
  session.addRule({ kind: "show", value: false }, "object ref", kept("object ref").mask);
  assert.deepEqual(saved("hide"), ["hide object ref"]);
  session.rename("tryp", "ref");
  assert.deepEqual([...session.rules[0].mask], [0, 0, 0]);
  assert.deepEqual(saved("hide"), ["hide none"]);
});

test("a copy's lines give back its very atoms once an object takes a name their text would match", () => {
  const { session, kept, saved } = opened(residuesOf("ref", "ALA", "BEN"), residuesOf("wt", "BEN"));
  const before = session.objects.map(({ id, name }) => ({ id, name }));
  for (const [name, text] of [["part", "object ref* and resn BEN"], ["rest", "not object ref* and object wt"], ["all2", "object * and resn BEN"]]) {
    const { mask } = kept(text);
    session.copy(name, mask, { text, before, context: ["align off", "align object ref*", "frame 2"] });
  }
  // No trajectory open now (no fit lines): no `align off` at the end.
  const [align, off] = ["align object ref*", "align off"];
  assert.deepEqual(saved("object", "align"), [off, align, "object part = object ref* and resn BEN", off, align,
    "object rest = not object ref* and object wt", off, align, "object all2 = object * and resn BEN"]);
  session.rename("wt", "ref2");
  const ref = "align object ref";
  assert.deepEqual(saved("object", "align"), [off, ref, "object part = object ref and resn BEN", off, ref,
    "object rest = not object ref and object ref2", off, ref, "object all2 = object * and resn BEN"]);
});

test("a rule with `within` fixed at a frame, saved with another shown, is written on its atoms", () => {
  const { session, kept, saved } = opened(residuesOf("md", "ALA", "GLY", "SER"));
  let shown = 2;
  session.followFrames(() => shown);
  const near = kept("within 1.5 of index 0");
  session.addRule(RED, near.text, near.mask);
  assert.deepEqual([...near.mask], [1, 1, 0]);
  assert.equal(session.rules[0].frame, 2);
  assert.deepEqual(saved("color"), ["color #ff0000, within 1.5 of index 0"]);
  // Another frame: atoms 1 and 2 change places, so the text selects atoms, others than the rule's.
  const positions = session.installed!.positions;
  shown = 3;
  positions[3] = 2;
  positions[6] = 1;
  assert.deepEqual([...selectAtoms(session.installed!, near.text)], [1, 0, 1]);
  assert.deepEqual(saved("color"), ["color #ff0000, index 0-1"]);
  // Its frame shown again: its text.
  shown = 2;
  positions[3] = 1;
  positions[6] = 2;
  assert.deepEqual(saved("color"), ["color #ff0000, within 1.5 of index 0"]);
});

test("a set whose text no longer selects its atoms is written by their indices; one that does, by its text", () => {
  const atoms = 4;
  const scene = { header: { atoms } } as unknown as Scene;
  const bare: SessionState = { objects: ALONE, style: DEFAULT_STYLE,
    rules: [], look: "studio", modifiers: NO_MODIFIERS, selection: null, poseRuleOf: () => null,
    sets: [
      { name: "all4", text: "all", scene, mask: Uint8Array.from([1, 1, 1, 1]) },
      { name: "moved", text: "index 7", scene, mask: Uint8Array.from([1, 0, 0, 0]) }, // an object closed before it
      { name: "plain", text: "resn UNL" }, // no scene and mask given: the text, as it is
    ] };
  const none = () => [];
  const lines = sessionLines({ session: bare, docking: () => null, scenes: () => [],
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: none } });
  assert.deepEqual(lines.filter((l) => l.startsWith("define ")),
    ["define all4 = all", "define moved = index 0", "define plain = resn UNL"]);
});
