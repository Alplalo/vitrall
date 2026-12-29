// What `focus` leaves (session/focus_commands.ts): what it is given and its pocket drawn whatever hid them, what a person
// said there kept, its rules taken off by `focus off` and known to a session. Its answer and its lines, in
// focus_commands.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { nameObject } from "../src/core/objects.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { clipSessionLines, registerClipCommands } from "../src/session/clip_commands.ts";
import { type CommandOrigin, Commands } from "../src/session/commands.ts";
import { ionsOf, metalsOf, POCKET_CARBON, pocketOf, registerFocusCommands, SUBJECT_CARBON, viewLines }
  from "../src/session/focus_commands.ts";
import { History, recordSteps, registerHistoryCommands } from "../src/session/history.ts";
import { registerOrientCommand, registerSelectionCommands, registerSetCommands } from "../src/session/selection_commands.ts";
import { Session } from "../src/session/session.ts";
import { registerSessionCommands, ruleSessionLine } from "../src/session/session_commands.ts";
import { registerThicknessCommand, registerViewCommands } from "../src/session/view_commands.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** An atom: its name, its residue's name and number, its element, its category and where it is. */
type Atom = [name: string, residue: string, number: number, element: number, category: string, at: [number, number, number]];

/** 0-2: ALA 1, its last a hydrogen, and 3-4: GLY 2, the pocket; 5: LEU 3, far; 6: a far water; 7: NA 5, an ion beside;
 * 8-10: UNL 6, the ligand, a carbon, an oxygen and a hydrogen. */
const SITE: Atom[] = [
  ["N", "ALA", 1, 7, "protein", [0, 0, 0]], ["CA", "ALA", 1, 6, "protein", [1, 0, 0]], ["HA", "ALA", 1, 1, "protein", [1, 1, 0]],
  ["N", "GLY", 2, 7, "protein", [2, 0, 0]], ["CA", "GLY", 2, 6, "protein", [3, 0, 0]],
  ["CA", "LEU", 3, 6, "protein", [30, 0, 0]], ["O", "WAT", 4, 8, "water", [10, 0, 0]], ["NA", "NA", 5, 11, "ion", [0, 7, 0]],
  ["C1", "UNL", 6, 6, "ligand", [0, 3, 0]], ["O1", "UNL", 6, 8, "ligand", [0, 4, 0]], ["H1", "UNL", 6, 1, "ligand", [1, 3, 0]],
];
const S = "resn UNL", P = pocketOf(S), IONS = ionsOf(S), FAR = `(water or ion) and not within 5 of (${S})`;
/** What the rules of `focus resn UNL` are on the site, as lines, but for its `show` lines. */
const RULES = [`draw licorice, ${P}`, `color ${POCKET_CARBON}, ${P} and elem C, atoms`, `draw licorice, ${S}`,
  `color ${SUBJECT_CARBON}, (${S}) and elem C, atoms`, `hide ${FAR}`];

/** A scene of these atoms, all in chain A, those of a residue together. */
function sceneOf(atoms: readonly Atom[]): Scene {
  const n = atoms.length, atomTable = [...new Set(atoms.map((a) => a[0]))], residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: Atom[] = [], residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues.at(-1)?.[2] !== a[2]) residues.push(a);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [30, 7, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])), elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))), radii: new Float32Array(n).fill(1.5),
    residueIndex, bonds: new Uint32Array(0), atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((a) => residueTable.indexOf(a[1]))),
    residueChains: new Uint16Array(residues.length), residueNumbers: new Int32Array(residues.map((a) => a[2])),
  };
}

/** The commands over a session with these atoms open as `site`, their history and the sessions saved in `files`. */
function view(atoms: readonly Atom[] = SITE, files = new Map<string, string>()) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands(), camera = new Camera();
  const open = () => {
    const scene = nameObject(sceneOf(atoms), "site");
    session.install(scene, [], [{ name: "site", kind: "structure", scene, origin: { kind: "entry", entry: "site" } }]);
  };
  open();
  const drawnAtoms = (s: Scene) => build(s, session.style, session.drawRules).atoms;
  const changeStyle = (style: typeof DEFAULT_STYLE) => session.setStyle(style);
  const history = new History({ read: () => ({ style: session.style, look: session.look, rules: session.rules, front: camera.front }),
    apply: (state) => {
      session.setRules(state.rules);
      session.setStyle(state.style);
      camera.setFront(state.front);
    } });
  recordSteps(commands, history);
  registerHistoryCommands(commands, history);
  registerSelectionCommands(commands, { session, camera, changeStyle,
    addRule: (setting, text, mask) => session.addRule(setting, text, mask), removeRule: (k) => session.removeRule(k),
    resetRules: () => session.resetRules(), zoomTo: () => undefined, drawnAtoms, describeSetting: (setting) => setting.kind });
  registerSetCommands(commands, { session });
  registerViewCommands(commands, { session, changeStyle, changeLook: () => undefined, looks: ["studio"] });
  registerThicknessCommand(commands, { session, changeStyle });
  registerOrientCommand(commands, { session, camera, occluders: () => new Float32Array(0) });
  registerClipCommands(commands, { session, camera, drawnAtoms });
  const focus = registerFocusCommands(commands, { session, camera, drawnAtoms });
  commands.register({ name: "open", usage: "open", summary: "open", parse: () => null, run: () => {
    open();
    return "open";
  } });
  const none = () => [];
  registerSessionCommands(commands, { session, focus, docking: () => null, scenes: none, baseline: () => undefined,
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: () => clipSessionLines(camera.front) },
    dispatch: (line) => ({ result: commands.dispatch(line, "session" as string as CommandOrigin), load: null }),
    save: async (name, text) => {
      files.set(name, text);
      return { saved: name };
    },
    read: async (name) => files.get(name) ?? null, list: async () => [...files.keys()] });
  const told: string[] = [];
  commands.onDispatch((line, origin) => {
    if (origin === "focus") told.push(line);
  });
  /** Run the lines, each of which must be answered; what the last one said. */
  const run = (...lines: string[]): string => {
    let said = "";
    for (const line of lines) {
      const result = commands.dispatch(line, "console");
      assert.ok(result?.ok, `${line}: ${JSON.stringify(result)}`);
      said = result.text;
    }
    return said;
  };
  /** Run the lines, each once the one before has ended. */
  const wait = async (...lines: string[]): Promise<void> => {
    for (const line of lines) {
      const result = commands.dispatch(line, "console");
      const last = result?.ok && result.later ? await result.later : result;
      assert.ok(last?.ok, `${line}: ${JSON.stringify(last)}`);
    }
  };
  /** The rules as the lines that make them. */
  const rules = () => session.rules.map(ruleSessionLine);
  /** The atoms drawn. */
  const drawn = () => {
    const radii = drawnAtoms(session.installed!);
    return Array.from({ length: radii.length / 4 }, (_, i) => i).filter((i) => radii[i * 4 + 3] > 0);
  };
  return { session, camera, run, wait, rules, drawn, told, files, focus };
}

test("the rules come in order, what it is given as licorice after its pocket, and the view looks at the pocket whole", () => {
  assert.deepEqual([POCKET_CARBON, SUBJECT_CARBON], ["#8d99a8", "#12b5a5"]);
  const { run, rules, told, session } = view();
  run(`focus ${S}`);
  assert.deepEqual(rules(), [...RULES, `show ${IONS}`]);
  assert.deepEqual(told, ["style cartoon", ...RULES, `show ${IONS}`, `orient ${S}`, `zoom byres within 5 of (${S})`,
    `clip byres within 5 of (${S})`, `select ${S}`]);
  assert.deepEqual(told.slice(-4), viewLines(S));
  assert.deepEqual([...session.rules[1].mask], [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]); // the CAs too
});

test("the metals and the lone ions of what it is given are balls, they alone", () => {
  const haem: Atom[] = [["FE", "HEM", 1, 26, "ligand", [0, 0, 0]], ["NA", "HEM", 1, 7, "ligand", [2, 0, 0]],
    ["C1", "HEM", 1, 6, "ligand", [3, 0, 0]], ["CL", "CL", 2, 17, "ion", [0, 2, 0]], ["ZN", "ZN", 3, 30, "ion", [0, 0, 2]]];
  for (const [s, text, mask] of [["resn HEM", "elem Fe", [1, 0, 0, 0, 0]], ["resn CL", "ion", [0, 0, 0, 1, 0]],
    ["resn ZN", "elem Zn", [0, 0, 0, 0, 1]], ["all", "elem Fe Zn or ion", [1, 0, 0, 1, 1]]] as const) {
    const { run, session, rules } = view(haem);
    run(`focus ${s}`);
    const balls = rules().indexOf(`draw ballstick, (${s}) and (${text})`);
    assert.ok(balls > 0 && rules()[balls - 1] === `draw licorice, ${s}`, rules().join(" | "));
    assert.deepEqual([...session.rules[balls].mask], mask);
  }
  const site = sceneOf(SITE);
  assert.equal(metalsOf(site, Uint8Array.from(SITE, (a) => (a[1] === "UNL" ? 1 : 0))), "");
});

test("what it is given, its pocket and the ions beside are shown last, each only when some atom of it is hidden", () => {
  /** The `show` lines focus runs after these, and the atoms drawn. */
  const after = (...lines: string[]) => {
    const { run, told, drawn } = view();
    run(...lines, `focus ${S}`);
    const shows = told.filter((line) => line.startsWith("show "));
    // Right after the rules, and before the view.
    assert.deepEqual(told.slice(1 + RULES.length), [...shows, ...viewLines(S)]);
    return { shows, drawn: drawn() };
  };
  const ligand = [8, 9, 10];
  assert.deepEqual(after("ions on").shows, []);
  assert.deepEqual(after().shows, [`show ${IONS}`]);
  for (const line of [`hide ${S}`, "hide name C1"]) assert.deepEqual(after("ions on", line).shows, [`show ${S}`], line);
  assert.deepEqual(after("ions on", "hide protein").shows, [`show ${P}`]);
  const all = after("hide all");
  assert.deepEqual(all.shows, [`show ${S}`, `show ${P}`, `show ${IONS}`]);
  assert.deepEqual([7, ...ligand].filter((i) => !all.drawn.includes(i)), []);
  assert.ok(!all.drawn.includes(5) && !all.drawn.includes(6)); // LEU and the water stay as they were
  // A water focused on, which the style hides.
  const { run, drawn } = view();
  run("focus resn WAT");
  assert.ok(drawn().includes(6));
});

test("the hydrogens hidden on purpose stay hidden: they do not count, and the line leaves them out", () => {
  const shows = (...lines: string[]) => {
    const { run, told, drawn } = view();
    run("ions on", ...lines, `focus ${S}`);
    return [told.filter((line) => line.startsWith("show ")), drawn().includes(10)];
  };
  assert.deepEqual(shows("hydrogens off"), [[], false]);
  assert.deepEqual(shows("hydrogens off", `hide ${S}`), [[`show (${S}) and not elem H`], false]);
  assert.deepEqual(shows("hide elem H"), [[], false]);
  assert.deepEqual(shows("hide elem H", "hide protein", `hide ${S}`),
    [[`show (${S}) and not elem H`, `show (${P}) and not elem H`], false]);
  // An off rule hides none; nor one on the hydrogens of another part, any of these.
  assert.deepEqual(shows("hide elem H", "rule 1 off", `hide ${S}`), [[`show ${S}`], true]);
  assert.deepEqual(shows("hide elem H and protein", `hide ${S}`), [[`show ${S}`], true]);
  // Hidden with the rest, they are shown with it.
  assert.deepEqual(shows(`hide ${S}`), [[`show ${S}`], true]);
});

test("a hidden object stays hidden, and a point that is no atom is not waited for", () => {
  const { session, run, told, drawn } = view(SITE.slice(0, 8));
  const ligand = nameObject(sceneOf(SITE.slice(8)), "lig");
  session.add({ name: "lig", kind: "structure", scene: ligand });
  session.setVisible("lig", false);
  run("ions on", `focus ${S}`);
  assert.deepEqual(told.filter((line) => line.startsWith("show ")), []);
  // With some of it in an object shown, that alone counts.
  run("hide resi 1");
  told.length = 0;
  run(`focus ${S} or resi 1`);
  assert.deepEqual(told.filter((line) => line.startsWith("show ")), [`show ${S} or resi 1`]);
  assert.ok(drawn().includes(1) && !drawn().some((i) => i >= 8));
  const points = view();
  points.session.installed!.radii[10] = 0;
  points.run("ions on", `focus ${S}`);
  assert.deepEqual(points.told.filter((line) => line.startsWith("show ")), []);
});

test("what a person said there before stays: focus leaves those atoms out of its lines, in the words that name them", () => {
  const lines = (...said: string[]) => {
    const { run, rules } = view();
    run("ions on", ...said, `focus ${S}`);
    return rules().slice(said.length);
  };
  const grey = `color ${POCKET_CARBON}, ${P} and elem C`, teal = `color ${SUBJECT_CARBON}, (${S}) and elem C`;
  const replaced = (k: number, ...by: string[]) => [...RULES.slice(0, k), ...by, ...RULES.slice(k + 1)];
  // Colours: all of a line's atoms, and the line is not sent; some, and it says so; those of a scheme too.
  assert.deepEqual(lines(`color red, ${S} and elem C`), replaced(3));
  assert.deepEqual(lines("color cyan, resi 1"), replaced(1, `${grey} and not ((resi 1)), atoms`));
  assert.deepEqual(lines("color ss, resi 1", "color red, resi 1, atoms", "color red, name CA and resi 2"), replaced(1));
  assert.deepEqual(lines("color red, name C1", "color red, resi 2 or name O1"),
    [RULES[0], `${grey} and not ((resi 2 or name O1)), atoms`, RULES[2], RULES[4]]);
  // Drawings.
  assert.deepEqual(lines(`draw spacefill, ${S}`), replaced(2));
  assert.deepEqual(lines("draw spacefill, resi 1"), replaced(0, `${RULES[0]} and not ((resi 1))`));
  assert.deepEqual(lines("draw spacefill, name C1", "draw ballstick, name O1"),
    replaced(2, `draw licorice, (${S}) and not ((name C1) or (name O1))`));
  // On more than that place, on another part, or off, it does not count.
  for (const line of ["color white, protein", "draw spacefill, all", `color red, ${S}, surface`, `color red, ${S}, cartoon`,
    `opacity 40, ${S}`]) assert.deepEqual(lines(line), RULES, line);
  const { run, rules } = view();
  run("ions on", `color red, ${S}`, "rule 1 off", `focus ${S}`);
  assert.deepEqual(rules().slice(1), RULES);
});

test("the words a person's rule is left out by are those that name its atoms now, and hold for a selection of `or`", () => {
  const { session, run, rules } = view();
  run("ions on", "color red, ligand and elem C", "draw spacefill, name C1");
  session.add({ name: "other", kind: "structure", scene: nameObject(sceneOf([["C1", "BEN", 1, 6, "ligand", [90, 0, 0]]]), "other") });
  const s = "object site and resn UNL or resi 5";
  run(`focus ${s}`);
  assert.ok(rules().includes(`draw licorice, (${s}) and not (((name C1) and object site))`), rules().join(" | "));
  assert.ok(!rules().some((line) => line.startsWith(`color ${SUBJECT_CARBON}`)));
  const ligand = session.rules.find((r) => r.text.startsWith(`(${s}) and not`))!;
  assert.deepEqual(Array.from(ligand.mask.keys()).filter((i) => ligand.mask[i]), [7, 9, 10]);
});

test("a set defined since, named as a value in a person's words, does not stop focus: those atoms go by their indices", () => {
  const { run, rules, drawn } = view();
  run("ions on", "draw spacefill, resn UNL LIG and name C1", "color red, resn UNL LIG and name C1", "define lig = resn UNL",
    "hide lig", "focus lig");
  assert.deepEqual(rules().slice(3), [RULES[0], RULES[1], `draw licorice, (${S}) and not ((index 8))`, RULES[4], `show ${S}`]);
  assert.ok([8, 9, 10].every((i) => drawn().includes(i)));
});

test("the same atoms are told by the rule that draws them, moved or with others removed, in a session opened too", async () => {
  for (const opened of [false, true]) {
    for (const removed of [["remove 2"], ["remove 4", "remove 2"], ["remove 5", "remove 4", "remove 2"]]) {
      const { run, wait, rules, told } = view();
      run("ions on", `focus ${S}`, ...removed, "rule 1 to 2", "color white, protein");
      if (opened) await wait("session save s", "session open s");
      const before = rules();
      told.length = 0;
      run(`focus ${S}`);
      assert.deepEqual(rules(), before);
      assert.deepEqual(told, ["style cartoon", ...viewLines(S)]);
    }
  }
});

test("focus again on the same atoms leaves every rule where it is, a person's since over them, one removed gone", () => {
  const { run, rules, told, drawn, session } = view();
  const hide = "hide resn UNL or resn NA";
  run(`focus ${S}`, "remove 2", "color #010203, protein", `draw spacefill, ${S}`, "rule 1 off", hide);
  const kept = [RULES[0], RULES[2], RULES[3], RULES[4], "color #010203, protein", `draw spacefill, ${S}`, hide];
  told.length = 0;
  run(`focus ${S}`);
  assert.deepEqual(told, ["remove 5", "style cartoon", `show ${S}`, `show ${IONS}`, ...viewLines(S)]);
  assert.deepEqual(rules(), [...kept, `show ${S}`, `show ${IONS}`]);
  assert.equal(session.rules[0].off, true);
  assert.ok([7, 8, 9, 10].every((i) => drawn().includes(i)));
  // The same atoms by other words are the same focus; others are not: all its rules go, and the new ones come last.
  run("focus resi 6");
  assert.equal(rules().length, kept.length + 2);
  run("focus name C1");
  assert.deepEqual(rules().slice(0, 3), kept.slice(4));
  assert.ok(rules().slice(3).every((line) => line.includes("name C1")));
});

test("the pocket is drawn as what it is given is: focus on the pocket alone is another focus", () => {
  for (const removed of [[], ["remove 2"]]) { // its carbons' colour too
    const { run, rules } = view([...SITE.slice(0, 3), ...SITE.slice(8)]);
    run(`focus ${S}`, ...removed, "focus resi 1");
    assert.ok(rules().includes(`color ${SUBJECT_CARBON}, (resi 1) and elem C, atoms`), rules().join(" | "));
    assert.ok(rules().every((line) => line.includes("resi 1")));
  }
  // Given the pocket's own words, those are what it was given.
  const { run, rules } = view();
  run(`focus ${P}`);
  const teal = rules().indexOf(`color ${SUBJECT_CARBON}, (${P}) and elem C, atoms`);
  run(`remove ${teal + 1}`);
  const before = rules();
  run(`focus ${P}`);
  assert.deepEqual(rules(), before);
});

test("a set, and `selected`, are the same atoms again; what a person said there is left out of their lines too", () => {
  for (const [define, s] of [["define lig = resn UNL", "lig"], ["select resn UNL", "selected"]]) {
    const { run, rules, session } = view();
    run("ions on", define, "color red, name C1", `focus ${s}`, "color blue, resi 1", `focus ${s}`);
    assert.equal(rules().length, 6, rules().join(" | "));
    assert.ok(rules()[0].endsWith(", name C1") && rules().at(-1)!.endsWith(", resi 1"));
    assert.ok(session.rules.every(({ text }) => !/\b(lig|selected)\b/.test(text)));
  }
});

test("on a trajectory, focus again at another frame leaves its rules on their atoms, and shows the pocket there now", () => {
  const { session, run, rules } = view();
  let frame = 1;
  session.followFrames(() => frame);
  run("ions on", `focus ${S}`);
  assert.deepEqual(session.rules.map((r) => r.frame), [1, 1, undefined, undefined, 1]);
  const own = session.rules;
  frame = 2;
  session.installed!.positions.set([0, 0, 3], 5 * 3); // LEU 3 comes beside
  run(`focus ${S}`);
  assert.deepEqual([...session.rules], [...own]);
  run("hide resi 3", `focus ${S}`);
  assert.equal(rules().at(-1), `show ${P}`);
  assert.deepEqual([session.rules.at(-1)!.frame, session.rules.at(-1)!.mask[5]], [2, 1]);
});

test("`focus off` takes its rules and the plane off, the rest as it was; one step for undo; refused by none", () => {
  const { session, camera, run, rules, told } = view();
  assert.equal(run("focus off"), "focus · nothing to take off");
  assert.deepEqual(told, []);
  run("color white, protein", `focus ${S}`, "color red, resi 1");
  const before = session.rules, front = camera.front;
  told.length = 0;
  assert.equal(run("focus OFF"), "focus · off · 6 rules removed");
  assert.deepEqual(told, ["remove 7", "remove 6", "remove 5", "remove 4", "remove 3", "remove 2", "clip off"]);
  assert.deepEqual(rules().map((line) => line.split(", ")[1]), ["protein", "resi 1"]);
  assert.equal(camera.front, null);
  assert.equal(run("focus off"), "focus · nothing to take off");
  assert.equal(run("undo"), "undo · focus OFF");
  assert.equal(session.rules, before);
  assert.equal(camera.front, front);
  // They are focus's still.
  assert.equal(run("focus off"), "focus · off · 6 rules removed");
  const empty = new Commands();
  registerFocusCommands(empty, { session: new Session({ ...DEFAULT_STYLE }, "studio") });
  assert.deepEqual(empty.dispatch("focus off", "console"), { ok: true, text: "focus · nothing to take off" });
  assert.equal(empty.describe("focus")!.split("\n")[0], "focus SEL | off");
});

test("`focus off` takes off the plane there is, whoever put it, with none of its rules left; one step for undo", async () => {
  const styled = view(SITE.slice(8)), person = view(), saved = view(SITE.slice(8));
  for (const { run, focus } of [styled, saved]) {
    run("draw spacefill, all", "color red, all", "focus all");
    assert.deepEqual(focus.numbers(), []); // all of it as the person had it
  }
  await saved.wait("session save s", "session open s");
  assert.ok(!saved.files.get("s")!.includes("# focus"));
  person.run("color red, resi 1", "clip 4");
  const removed = view();
  removed.run("ions on", `focus ${S}`, ...Array<string>(5).fill("remove 1"));
  const opened = view();
  opened.run("ions on", `focus ${S}`);
  await opened.wait("session save s", "session open s", ...Array<string>(5).fill("remove 1"));
  for (const { camera, session, run, told } of [styled, saved, person, removed, opened]) {
    const { front } = camera, { rules } = session;
    assert.ok(front !== null);
    told.length = 0;
    assert.equal(run("focus off"), "focus · off · 0 rules removed");
    assert.deepEqual([told, camera.front, session.rules], [["clip off"], null, rules]);
    assert.equal(run("undo"), "undo · focus off");
    assert.equal(camera.front, front);
    assert.equal(run("focus off"), "focus · off · 0 rules removed");
    assert.equal(run("focus off"), "focus · nothing to take off");
  }
});

test("a session says which rules are focus's, and gives them back: focus again and `focus off` do as without it", async () => {
  const lines = ["color red, resi 2", `focus ${S}`, "color blue, resi 1", "define far = resi 3"];
  const { run, wait, rules, files, session, focus } = view();
  run(...lines);
  assert.deepEqual(focus.numbers(), [2, 3, 4, 5, 6, 7]);
  await wait("session save s1");
  const saved = files.get("s1")!.split("\n");
  const k = saved.indexOf("# focus: rules 2 3 4 5 6 7");
  assert.ok(k > 0 && saved[k - 1].endsWith(", resi 1") && saved[k + 1] === "define far = resi 3", saved.join("\n"));
  const direct = rules(), old = session.rules;
  await wait("session open s1");
  assert.deepEqual(rules(), direct);
  assert.ok(session.rules.every((rule) => !old.includes(rule)));
  assert.deepEqual(focus.numbers(), [2, 3, 4, 5, 6, 7]);
  // The same atoms: its rules stay in their places. Others: they go.
  run(`focus ${S}`);
  assert.deepEqual(rules(), [...direct.slice(0, 6), direct[7], direct[6]]);
  const plain = view();
  plain.run(...lines, "focus resi 3");
  run("focus resi 3");
  assert.deepEqual(rules(), plain.rules());
  // Without the comment it opens as before, no rule focus's; numbers of no rule are passed over, other comments too.
  files.set("s2", saved.filter((line) => !line.startsWith("# focus")).join("\n"));
  await wait("session open s2");
  assert.deepEqual([rules(), focus.numbers()], [direct, []]);
  files.set("s3", saved.join("\n").replace("rules 2 3 4 5 6 7", "rules 0 3 99\n# focus: rules\n# focus: rules 4 x"));
  await wait("session open s3");
  assert.deepEqual(focus.numbers(), [3]);
  // Without a focus, nothing is said.
  run("focus off");
  await wait("session save s4");
  assert.ok(!files.get("s4")!.includes("# focus"));
});
