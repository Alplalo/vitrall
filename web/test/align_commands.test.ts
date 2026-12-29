import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScenes } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { type AlignedTrajectory, registerAlignCommands } from "../src/session/align_commands.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-3: ALA 1, protein (N, CA, C, O, in no plane); 4: UNL 2, the ligand. */
function sample(): Scene {
  const atoms: [string, string, number, number, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1.5, 0, 0]],
    ["C", "ALA", 1, 6, "protein", [2, 1.4, 0]],
    ["O", "ALA", 1, 8, "protein", [2.5, 1.8, 1.1]],
    ["C1", "UNL", 2, 6, "ligand", [0, 3, 0]],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) residues.push(a[2]);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [2.5, 3, 1.1]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues),
  };
}

/** Frame 1 is the scene's positions; frame 2 the same turned 90° about z and moved; frame 3 frame 1 moved along x,
 * its ligand moved further. */
function frames(scene: Scene): Float32Array[] {
  const first = Float32Array.from(scene.positions);
  const second = new Float32Array(first.length);
  const third = Float32Array.from(first);
  for (let i = 0; i < first.length; i += 3) {
    second[i] = -first[i + 1] + 10;
    second[i + 1] = first[i] - 4;
    second[i + 2] = first[i + 2] + 2;
    third[i] += 5;
  }
  third[12] += 3;
  return [first, second, third];
}

/** align and rmsd over a Session with the sample installed and a trajectory of three frames (or none); `drawn` is
 * what the view draws: each frame shown and each redraw goes through the fit. */
function setUp(withTrajectory = true) {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const read = frames(scene);
  const state = { shown: 0, drawn: read[0], redraws: 0 };
  const key = {};
  const commands = new Commands();
  const lines = registerAlignCommands(commands, { session,
    trajectory: (): AlignedTrajectory | null => withTrajectory
      ? { key, shown: state.shown, start: 0, atoms: 5, positions: read[state.shown] } : null,
    frame: (k) => Promise.resolve(read[k]),
    redraw: () => {
      state.redraws++;
      state.drawn = lines.fit(read[state.shown]);
    } });
  /** Show frame k (from 0), as the playback does: its positions fitted, then drawn. */
  const show = (k: number) => {
    state.drawn = lines.fit(read[k]);
    state.shown = k;
  };
  return { lines, state, read, show, run: (line: string) => commands.dispatch(line, "console") };
}

function close(a: ArrayLike<number>, b: ArrayLike<number>, tolerance = 1e-4): boolean {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tolerance) return false;
  return a.length === b.length;
}

test("align SEL answers its atoms and frame, and a frame shown after it is fitted onto that frame", () => {
  const { lines, state, read, show, run } = setUp();
  assert.deepEqual(run("align"), { ok: true, text: "align · off" });
  assert.deepEqual(run("align protein"), { ok: true, text: "align · protein · on frame 1 · 4 atoms" });
  assert.equal(state.redraws, 1); // the frame shown is drawn again, fitted onto itself
  assert.ok(close(state.drawn, read[0]));
  show(1);
  assert.ok(!close(read[1], read[0]));
  assert.ok(close(state.drawn, read[0]), `frame 2 drawn at ${state.drawn}`);
  assert.deepEqual(run("align"), { ok: true, text: "align · protein · on frame 1" });
  assert.equal(lines.alignment?.atoms, 4);
  // Frame 3: the protein moved along x, the ligand further; fitted on the protein, the ligand keeps its own motion.
  show(2);
  assert.ok(close(state.drawn.subarray(0, 12), read[0].subarray(0, 12)));
  assert.ok(Math.abs(state.drawn[12] - (read[0][12] + 3)) < 1e-4);
  // Off: drawn again as read, and later frames as read too.
  assert.deepEqual(run("align off"), { ok: true, text: "align · off" });
  assert.equal(state.drawn, read[2]);
  show(1);
  assert.equal(state.drawn, read[1]);
  assert.deepEqual(run("align"), { ok: true, text: "align · off" });
});

test("align SEL again takes the frame shown, as drawn, as the reference", () => {
  const { state, read, show, run } = setUp();
  run("align protein");
  show(1);
  assert.deepEqual(run("align resn ALA"), { ok: true, text: "align · resn ALA · on frame 2 · 4 atoms" });
  assert.ok(close(state.drawn, read[0])); // the frame shown stays where it was drawn
  show(0);
  assert.ok(close(state.drawn, read[0]));
});

test("rmsd SEL: after its own fit, against the alignment's frame, else frame 1; aligned, also as aligned", async () => {
  const { show, run } = setUp();
  // Frame 1 shown, no alignment: against itself.
  assert.deepEqual(run("rmsd protein"), { ok: true, text: "rmsd · protein · frame 1 against frame 1 · 0.00 Å after its own fit" });
  // Frame 2, a rigid motion of frame 1: 0 once fitted; frame 1 is read for it.
  show(1);
  const result = run("rmsd protein");
  assert.ok(result?.ok && result.later, JSON.stringify(result));
  assert.equal(result.text, "rmsd · protein · frame 2 against frame 1 · reading frame 1…");
  assert.deepEqual(await result.later,
    { ok: true, text: "rmsd · protein · frame 2 against frame 1 · 0.00 Å after its own fit" });
  // Frame 3 against frame 2, the alignment's: the protein moved rigidly, the ligand did not move with it.
  run("align protein");
  show(2);
  assert.deepEqual(run("rmsd protein"),
    { ok: true, text: "rmsd · protein · frame 3 against frame 2 · 0.00 Å after its own fit · 0.00 Å as aligned" });
  // All five atoms: the alignment lays the protein's four on theirs and leaves the ligand's 3 Å away, √(3²/5) = 1.34 Å;
  // a fit of their own takes some of it back.
  const all = run("rmsd all") as CommandResult & { ok: true };
  const [, own, aligned] = /^rmsd · all · frame 3 against frame 2 · (\S+) Å after its own fit · (\S+) Å as aligned$/.exec(all.text) ?? [];
  assert.ok(Number(own) > 0.5 && Number(own) < 1.34, all.text);
  assert.equal(aligned, "1.34");
});

test("rmsd of a part that moved: nothing after its own fit, all it moved as aligned; centred, its own fit alone", async () => {
  const { read, show, run } = setUp();
  // Frame 3's protein put back where it was in frame 1, but the ligand's atom, and three of the protein's 12 Å away.
  for (const i of [1, 2, 3]) read[2].set([read[0][i * 3], read[0][i * 3 + 1] + 12, read[0][i * 3 + 2]], i * 3);
  const part = "name CA C O";
  run(`align ${part}`);
  show(2);
  assert.deepEqual(run(`rmsd ${part}`),
    { ok: true, text: `rmsd · ${part} · frame 3 against frame 1 · 0.00 Å after its own fit · 0.00 Å as aligned` });
  show(0);
  run("align off");
  run("align name N C1 CA");
  show(2);
  const said = (run(`rmsd ${part}`) as { text: string }).text;
  assert.match(said, / · 0\.00 Å after its own fit · (?!0\.00)\d+\.\d\d Å as aligned$/);
  run("center protein");
  const centred = await (run(`rmsd ${part}`) as { later: Promise<CommandResult> }).later;
  assert.deepEqual(centred, { ok: true, text: `rmsd · ${part} · frame 3 against frame 1 · 0.00 Å after its own fit` });
});

test("refusals: no trajectory, fewer than 3 atoms, a selection that does not parse, rmsd alone", () => {
  const none = setUp(false);
  assert.deepEqual(none.run("align protein"), { ok: false, position: 0, message: "align needs a trajectory open" });
  assert.deepEqual(none.run("align"), { ok: false, position: 0, message: "align needs a trajectory open" });
  assert.deepEqual(none.run("align off"), { ok: false, position: 0, message: "align needs a trajectory open" });
  assert.deepEqual(none.run("rmsd protein"), { ok: false, position: 0, message: "rmsd needs a trajectory open" });
  const { lines, state, run } = setUp();
  assert.deepEqual(run("align resn UNL"), { ok: false, position: 6,
    message: "'resn UNL' selects 1 of the trajectory's atoms: align needs at least 3" });
  assert.deepEqual(run("rmsd resn XYZ"), { ok: false, position: 5,
    message: "'resn XYZ' selects 0 of the trajectory's atoms: rmsd needs at least 3" });
  const bad = run("align resn (");
  assert.ok(bad && !bad.ok && bad.position >= 6, JSON.stringify(bad));
  assert.equal(run("rmsd")?.ok, false);
  assert.equal(lines.alignment, null);
  assert.equal(state.redraws, 0);
});

/** The mean of atoms 0-3 (ALA 1, the protein). */
function proteinCentre(p: ArrayLike<number>): [number, number, number] {
  const c: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 4; i++) for (let d = 0; d < 3; d++) c[d] += p[i * 3 + d] / 4;
  return c;
}

test("center SEL answers its atoms and frame, and keeps SEL's centre still by translation only", () => {
  const { lines, state, read, show, run } = setUp();
  assert.deepEqual(run("center"), { ok: true, text: "center · off" });
  assert.deepEqual(run("center protein"), { ok: true, text: "center · protein · on frame 1 · 4 atoms" });
  assert.equal(state.redraws, 1);
  assert.ok(close(state.drawn, read[0])); // the frame shown stays where it is
  assert.equal(lines.centring?.atoms, 4);
  assert.equal(lines.alignment, null);
  assert.deepEqual(run("center"), { ok: true, text: "center · protein · on frame 1" });
  // Frame 2 is turned: centred, the protein's centre is frame 1's, and the frame is not turned back.
  show(1);
  assert.ok(close(proteinCentre(state.drawn), proteinCentre(read[0])));
  const c1 = proteinCentre(read[1]), c0 = proteinCentre(read[0]);
  const t = [c0[0] - c1[0], c0[1] - c1[1], c0[2] - c1[2]];
  assert.ok(close(state.drawn, read[1].map((v, i) => v + t[i % 3])), "a translation of frame 2, nothing else");
  assert.ok(!close(state.drawn, read[0]));
  const motion = lines.motion(read[1]);
  assert.deepEqual(motion?.rotation, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  // Off: drawn as read again.
  assert.deepEqual(run("center off"), { ok: true, text: "center · off" });
  assert.equal(state.drawn, read[1]);
  assert.equal(lines.motion(read[1]), null);
  assert.deepEqual(run("center"), { ok: true, text: "center · off" });
});

test("center at a later frame keeps SEL's centre where it is drawn then", () => {
  const { state, read, show, run } = setUp();
  show(2);
  assert.deepEqual(run("center resn ALA"), { ok: true, text: "center · resn ALA · on frame 3 · 4 atoms" });
  assert.ok(close(state.drawn, read[2]));
  show(0);
  assert.ok(close(proteinCentre(state.drawn), proteinCentre(read[2])));
  assert.ok(close(state.drawn, read[0].map((v, i) => (i % 3 === 0 ? v + 5 : v))));
});

test("one fit at a time: center replaces an alignment, align a centring, and either off stops the one in force", () => {
  const { lines, state, read, show, run } = setUp();
  run("align protein");
  show(1);
  assert.ok(close(state.drawn, read[0])); // aligned: frame 2 turned back onto frame 1
  // Centring now keeps the centre where it is drawn (aligned) at frame 2, without turning frame 2 any more.
  assert.deepEqual(run("center protein"), { ok: true, text: "center · protein · on frame 2 · 4 atoms" });
  assert.equal(lines.alignment, null);
  assert.deepEqual(run("align"), { ok: true, text: "align · off" });
  assert.ok(close(proteinCentre(state.drawn), proteinCentre(read[0])));
  assert.deepEqual(lines.motion(read[1])?.rotation, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  // rmsd is unchanged: with no alignment, against frame 1.
  show(0);
  assert.deepEqual(run("rmsd protein"), { ok: true, text: "rmsd · protein · frame 1 against frame 1 · 0.00 Å after its own fit" });
  // Align replaces the centring.
  assert.deepEqual(run("align protein"), { ok: true, text: "align · protein · on frame 1 · 4 atoms" });
  assert.equal(lines.centring, null);
  assert.deepEqual(run("center"), { ok: true, text: "center · off" });
  // center off stops the alignment in force, align off a centring.
  assert.deepEqual(run("center off"), { ok: true, text: "center · off" });
  assert.equal(lines.alignment, null);
  show(1);
  assert.equal(state.drawn, read[1]);
  run("center protein");
  assert.deepEqual(run("align off"), { ok: true, text: "align · off" });
  assert.equal(lines.centring, null);
  assert.equal(state.drawn, read[1]);
});

test("center refusals: as align's", () => {
  const none = setUp(false);
  assert.deepEqual(none.run("center protein"), { ok: false, position: 0, message: "center needs a trajectory open" });
  assert.deepEqual(none.run("center"), { ok: false, position: 0, message: "center needs a trajectory open" });
  assert.deepEqual(none.run("center off"), { ok: false, position: 0, message: "center needs a trajectory open" });
  const { lines, state, run } = setUp();
  assert.deepEqual(run("center resn UNL"), { ok: false, position: 7,
    message: "'resn UNL' selects 1 of the trajectory's atoms: center needs at least 3" });
  const bad = run("center resn (");
  assert.ok(bad && !bad.ok && bad.position >= 7, JSON.stringify(bad));
  assert.equal(lines.centring, null);
  assert.equal(state.redraws, 0);
});

test("stop() ends the alignment without drawing; kept before, the very one is put back, or the centring", () => {
  const { lines, state, read, show, run } = setUp();
  run("align protein");
  const { alignment } = lines, back = lines.keep(), { redraws } = state;
  lines.stop();
  assert.equal(lines.alignment, null);
  show(1);
  assert.equal(state.drawn, read[1]);
  assert.deepEqual(run("align"), { ok: true, text: "align · off" });
  back();
  assert.deepEqual([lines.alignment === alignment, alignment !== null, state.redraws], [true, true, redraws]);
  show(1);
  assert.ok(close(state.drawn, read[0]));
  run("center protein");
  const { centring } = lines, centred = lines.keep();
  lines.stop();
  centred();
  assert.deepEqual([lines.centring === centring, centring !== null, lines.alignment], [true, true, null]);
});

test("session lines: the fit in force at its frame, then the frame shown; a `selected` operand kept self-contained", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const read = frames(scene);
  const state = { shown: 0, open: true };
  const key = {};
  const commands = new Commands();
  const lines = registerAlignCommands(commands, { session,
    trajectory: (): AlignedTrajectory | null => state.open
      ? { key, shown: state.shown, start: 0, atoms: 5, positions: read[state.shown] } : null,
    frame: (k) => Promise.resolve(read[k]),
    redraw: () => undefined });
  const run = (line: string) => commands.dispatch(line, "console");
  // No fit: the frame shown alone.
  assert.deepEqual(lines.sessionLines(), ["frame 1"]);
  // An alignment on a `selected` operand: kept with the saved selection's text in its place, at its frame.
  const installed = session.installed!;
  session.setSelection({ scene: installed, mask: new Uint8Array([1, 1, 1, 0, 0]), atoms: 3, residues: 1,
    text: "name N CA C" });
  state.shown = 1;
  assert.deepEqual(run("align selected and protein"),
    { ok: true, text: "align · (name N CA C) and protein · on frame 2 · 3 atoms" });
  state.shown = 2;
  assert.deepEqual(lines.sessionLines(), ["frame 2", "align (name N CA C) and protein", "frame 3"]);
  // Another selection saved later changes nothing written: the line never depends on the selection of the moment.
  session.setSelection({ scene: installed, mask: new Uint8Array([0, 0, 0, 0, 1]), atoms: 1, residues: 1,
    text: "resn UNL" });
  assert.deepEqual(lines.sessionLines(), ["frame 2", "align (name N CA C) and protein", "frame 3"]);
  assert.deepEqual(run("align"), { ok: true, text: "align · (name N CA C) and protein · on frame 2" });
  // The line written, given again, takes the same atoms.
  assert.deepEqual(run("align (name N CA C) and protein"),
    { ok: true, text: "align · (name N CA C) and protein · on frame 3 · 3 atoms" });
  // A centring, on `selected` alone: the saved selection's text, as it is.
  session.setSelection({ scene: installed, mask: new Uint8Array([0, 1, 1, 1, 0]), atoms: 3, residues: 1,
    text: "name CA C O" });
  assert.deepEqual(run("center selected"), { ok: true, text: "center · name CA C O · on frame 3 · 3 atoms" });
  state.shown = 0;
  assert.deepEqual(lines.sessionLines(), ["frame 3", "center name CA C O", "frame 1"]);
  // Off: the frame shown alone again; no trajectory: none.
  run("center off");
  assert.deepEqual(lines.sessionLines(), ["frame 1"]);
  state.open = false;
  assert.deepEqual(lines.sessionLines(), []);
});

test("a fit's line names its atoms by their index ranges where the trajectory is now, once its text no longer selects them", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const traj = sample();
  session.install(composeScenes([{ name: "lig", scene: sample() }, { name: "md", scene: traj }]));
  const read = frames(traj);
  const key = {}, state = { start: 5 };
  const commands = new Commands();
  const lines = registerAlignCommands(commands, { session,
    trajectory: (): AlignedTrajectory => ({ key, shown: 0, start: state.start, atoms: 5, positions: read[0] }),
    frame: (k) => Promise.resolve(read[k]), redraw: () => undefined });
  assert.equal(commands.dispatch("center index 5-7", "console")?.ok, true);
  // Its text still selects those atoms: kept.
  assert.deepEqual(lines.sessionLines(), ["frame 1", "center index 5-7", "frame 1"]);
  // The object before the trajectory closed: its atoms are 0-4 now, which `index 5-7` no longer names.
  session.install(traj);
  state.start = 0;
  assert.deepEqual(lines.sessionLines(), ["frame 1", "center index 0-2", "frame 1"]);
});

/** The align commands on the sample's trajectory, the installed scene moved to each frame shown, as the view moves it. */
function moving() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const traj = sample(), read = frames(traj), key = {};
  session.install(traj);
  let shown = 0;
  const commands = new Commands();
  const draw = () => session.installed!.positions.set(lines.fit(read[shown]));
  const lines = registerAlignCommands(commands, { session,
    trajectory: (): AlignedTrajectory => ({ key, shown, start: 0, atoms: 5, positions: read[shown] }),
    frame: (k) => Promise.resolve(read[k]), redraw: draw });
  const show = (k: number) => {
    shown = k;
    draw();
  };
  return { session, lines, show, run: (line: string) => commands.dispatch(line, "console") };
}

/** Three of the sample's atoms (N, C, O) on frames 1 and 2, two on frame 3. */
const NEAR = "protein and within 3.1 of name C1";

test("a fit on a selection chosen on another frame is written by its atoms, and its lines replayed fit on them", () => {
  for (const name of ["align", "center"] as const) {
    const { session, lines, show, run } = moving();
    session.setSelection({ scene: session.installed!, mask: new Uint8Array([1, 0, 1, 1, 0]), atoms: 3, residues: 1,
      text: NEAR });
    show(2);
    assert.equal(run(`${name} ${NEAR}`)?.ok, false); // on frame 3 the text selects two atoms
    assert.deepEqual(run(`${name} selected`), { ok: true, text: `${name} · ${NEAR} · on frame 3 · 3 atoms` });
    show(0); // where the text selects the three again
    const written = lines.sessionLines();
    assert.deepEqual(written, ["frame 3", `${name} index 0 2-3`, "frame 1"]);
    // Replayed: the same atoms, on the same frame.
    const again = moving();
    again.show(2);
    assert.equal(again.run(written[1])?.ok, true);
    const fit = (l: typeof lines) => (name === "align" ? l.alignment : l.centring)!;
    assert.deepEqual([...fit(again.lines).mask], [...fit(lines).mask]);
    again.show(0);
    assert.deepEqual([...again.session.installed!.positions], [...session.installed!.positions]);
  }
});

test("a fit whose atoms depend on positions (within, helix, sheet, coil) is written by its atoms' index ranges", () => {
  const { lines, run } = moving();
  // Read again at the fit's frame, a `within` may choose other atoms (a selection chosen on another frame, a frame
  // another fit had moved): its atoms by index, always.
  assert.equal(run(`center ${NEAR}`)?.ok, true);
  assert.deepEqual(lines.sessionLines(), ["frame 1", "center index 0 2-3", "frame 1"]);
  run("center off");
  // A secondary structure is computed from positions, and cached with the scene: by index too.
  assert.equal(run("center coil")?.ok, true);
  assert.deepEqual(lines.sessionLines(), ["frame 1", "center index 0-3", "frame 1"]);
  run("center off");
  // A text that does not depend on positions, selecting the same atoms: kept as it is.
  assert.equal(run("center protein and not name CA")?.ok, true);
  assert.deepEqual(lines.sessionLines(), ["frame 1", "center protein and not name CA", "frame 1"]);
});

test("a fit's text that selects atoms of another object too is written by the trajectory's atoms alone", () => {
  const { session, lines, run } = moving();
  assert.equal(run("align protein")?.ok, true);
  assert.deepEqual(lines.sessionLines(), ["frame 1", "align protein", "frame 1"]);
  // As `object snap = protein` leaves it: the copy's protein is selected too.
  session.install(composeScenes([{ name: "md", scene: session.installed! }, { name: "snap", scene: sample() }]));
  assert.deepEqual(lines.sessionLines(), ["frame 1", "align (protein) and object md", "frame 1"]);
});
