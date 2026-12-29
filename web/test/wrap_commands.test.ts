import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_MODIFIERS } from "../src/core/figure.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import type { Cell } from "../src/core/wrap.ts";
import { type CommandOrigin, Commands, registerHelpCommand } from "../src/session/commands.ts";
import { registerSessionCommands, type SessionHost, sessionLines, type SessionState }
  from "../src/session/session_commands.ts";
import { FIT_FIRST, registerWrapCommands, type WrappedTrajectory } from "../src/session/wrap_commands.ts";

const CELL: Cell = [40, 40, 40, 90, 90, 90];

/** A chain of three residues' CA around (3, 0, 0), and a water's oxygen at (6, 5, 0). */
function sample(): Scene {
  return {
    header: { atoms: 4, categories: ["protein", "water"], names: { atoms: ["CA", "O"], residues: ["X"], chains: [""] } },
    positions: new Float32Array([0, 0, 0, 3, 0, 0, 6, 0, 0, 6, 5, 0]), elements: new Uint8Array([6, 6, 6, 8]),
    categories: new Uint8Array([0, 0, 0, 1]), bonds: new Uint32Array([0, 1, 1, 2]), atomNames: new Uint16Array([0, 0, 0, 1]),
  } as unknown as Scene;
}

/** The wrap command over a trajectory of the sample with this cell, or none open. */
function setUp(cell: Cell | null = CELL, open = true) {
  const scene = sample();
  const state = { trajectory: (open ? { scene, cell, first: cell && scene.positions.slice() } : null) as WrappedTrajectory | null,
    fitted: false, redraws: 0 };
  const commands = new Commands();
  const lines = registerWrapCommands(commands, { trajectory: () => state.trajectory, fitted: () => state.fitted,
    redraw: () => { state.redraws++; } });
  return { scene, state, lines, commands, run: (line: string) => commands.dispatch(line, "console") };
}

const ON = { ok: true, text: "wrap · on · 2 molecules" }, OFF = { ok: true, text: "wrap · off" };
const refusal = (message: string, position = 0) => ({ ok: false, position, message });

test("wrap on, wrap alone and wrap off answer what holds, and draw the frame again when it changes", () => {
  const { state, lines, run } = setUp();
  assert.deepEqual([run("wrap"), run("wrap off"), state.redraws, lines.wrapping()], [OFF, OFF, 0, null]);
  assert.deepEqual([run("wrap on"), state.redraws], [ON, 1]);
  assert.deepEqual([run("wrap"), run(" WRAP  On "), state.redraws], [ON, ON, 1]);
  assert.deepEqual([run("wrap off"), state.redraws, lines.wrapping()], [OFF, 2, null]);
  assert.deepEqual(run("wrap"), OFF);
});

test("refused: without a trajectory, for a frame without a cell, anything but on or off", () => {
  const closed = setUp(CELL, false);
  for (const line of ["wrap", "wrap on", "wrap off"]) {
    assert.deepEqual(closed.run(line), refusal("wrap needs a trajectory open"));
  }
  for (const cell of [null, [40, NaN, 40, 90, 90, 90], [0, 0, 0, 90, 90, 90]]) {
    const bare = setUp(cell);
    assert.deepEqual([bare.run("wrap"), bare.run("  wrap on")],
      [refusal("no periodic box here"), refusal("no periodic box here", 2)]);
    // A copy's lines say it on any run.
    assert.deepEqual([bare.run("wrap off"), bare.state.redraws], [OFF, 0]);
  }
  assert.deepEqual(setUp().run("wrap  perhaps"), refusal("'wrap' takes on or off", 6));
});

test("refused while an alignment or a centring is in force, only when it would change", () => {
  const { state, run } = setUp();
  state.fitted = true;
  assert.deepEqual([run("wrap on"), run("wrap off"), run("wrap")], [refusal(FIT_FIRST), OFF, OFF]);
  state.fitted = false;
  run("wrap on");
  state.fitted = true;
  assert.deepEqual([run("wrap off"), run("wrap on"), run("wrap")], [refusal(FIT_FIRST), ON, ON]);
  assert.equal(state.redraws, 1);
  assert.equal(FIT_FIRST, "wrap comes before align and center: 'align off' first");
});

test("the largest chain is kept where it is in frame 1 as read, whatever the frame shown when it is given", () => {
  const { scene, state, lines, run } = setUp();
  // Another frame shown: the scene holds it, the chain a cell away along x and the water two along y.
  const now = scene.positions.map((v, i) => v + (i < 9 ? (i % 3 === 0 ? 40 : 0) : i === 10 ? -80 : 0));
  scene.positions.set(now);
  run("wrap on");
  const got = lines.wrapping()!(now, CELL)!;
  assert.deepEqual([...got.positions], [...state.trajectory!.first!]);
  assert.deepEqual(got.centre.map((v) => Number(v.toFixed(6))), [3, 0, 0]);
  assert.equal(lines.wrapping()!(now, null), null);
});

test("another trajectory opened, or stop(), turns it off; a session and a copy say what holds", () => {
  const { state, lines, run } = setUp();
  assert.deepEqual([lines.sessionLines(), lines.contextLine()], [[], "wrap off"]);
  run("wrap on");
  assert.deepEqual([lines.sessionLines(), lines.contextLine()], [["wrap on"], "wrap on"]);
  const open = state.trajectory!;
  state.trajectory = { ...open, scene: sample() };
  assert.deepEqual([lines.sessionLines(), lines.contextLine(), lines.wrapping(), run("wrap")], [[], "wrap off", null, OFF]);
  state.trajectory = open;
  const back = lines.keep(), wrapped = lines.wrapping()!(open.first!, CELL)!;
  lines.stop();
  assert.deepEqual([run("wrap"), state.redraws], [OFF, 1]);
  const off = lines.keep();
  back(); // as it was kept, nothing drawn; its frames go where they went
  assert.deepEqual([run("wrap"), lines.wrapping()!(open.first!, CELL), state.redraws], [ON, wrapped, 1]);
  off();
  assert.deepEqual([run("wrap"), state.redraws], [OFF, 1]);
});

/** The lines of a session of a trajectory, with a copy made of it on that context, that end by those of the fit. */
function written(fit: string[], context: string[] | null): string[] {
  const md = { id: 1, name: "md", visible: true, origin: { kind: "entry", entry: "md" } } as const;
  const copy = { id: 2, name: "snap", visible: true, origin: { kind: "copy",
    made: { text: "protein", before: [{ id: 1, name: "md" }], context: context ?? [] } } } as const;
  const session: SessionState = { objects: context ? [md, copy] : [md], style: DEFAULT_STYLE, rules: [], look: "studio",
    modifiers: NO_MODIFIERS, selection: null, sets: [], poseRuleOf: () => null };
  const none = () => [];
  const lines = sessionLines({ session, docking: () => null, scenes: none, lines: { interactions: none, surface: none,
    labels: none, measures: none, fit: () => fit, box: none, view: none, clip: none } });
  return lines.slice(0, lines.findIndex((l) => l.startsWith("style ")));
}

test("a session says `wrap on` before the fit and the frame, and `wrap off` only to undo a copy's lines", () => {
  const fit = ["frame 2", "align protein", "frame 4"], copy = "object snap = protein";
  assert.deepEqual(written(["wrap on", ...fit], null), ["open md", "wrap on", ...fit]);
  assert.deepEqual(written(fit, null), ["open md", ...fit]);
  const on = ["align off", "wrap on", "frame 3"], off = ["align off", "wrap off", "frame 3"];
  assert.deepEqual(written(["wrap on", ...fit], off), ["open md", ...off, copy, "align off", "wrap on", ...fit]);
  assert.deepEqual(written(fit, on), ["open md", ...on, copy, "align off", "wrap off", ...fit]);
  assert.deepEqual(written(fit, off), ["open md", ...off, copy, "align off", ...fit]);
  // The trajectory closed since: nothing to put back.
  assert.deepEqual(written([], on), ["open md", ...on, copy]);
});

/** The origin of a session's lines, as the view gives it. */
const SESSION = "session" as string as CommandOrigin;

test("a session saved wrapped opens again though the frames shown before its own have no cell", async () => {
  const { scene, state, lines, commands, run } = setUp();
  const first = scene.positions.slice(), cells = [[0, 0, 0, 90, 90, 90], CELL, [40, NaN, 40, 90, 90, 90]];
  let shown = 0;
  const show = (k: number) => {
    shown = k;
    state.trajectory = { scene, cell: cells[k - 1], first };
    return `frame ${k}`;
  };
  const made = (name: string, act: (line: string) => string) => commands.register<string>({ name, usage: name, summary: name,
    parse: (line) => line, run: act });
  made("open", () => {
    lines.stop();
    return show(1);
  });
  made("frame", (line) => show(Number(line.split(" ")[1])));
  for (const name of ["align", "object"]) made(name, (line) => line);
  const files = new Map<string, string>();
  registerSessionCommands(commands, { read: async (name: string) => files.get(name) ?? null, baseline: () => {}, scenes: () => [],
    dispatch: (line: string) => ({ result: commands.dispatch(line, SESSION), load: null }),
  } as unknown as SessionHost);

  run("frame 2");
  assert.deepEqual(run("wrap on"), ON);
  files.set("alone", written([...lines.sessionLines(), "frame 2"], null).join("\n"));
  assert.equal(files.get("alone"), "open md\nwrap on\nframe 2");
  // A copy made at frame 3, whose cell has a value missing.
  files.set("copied", written([...lines.sessionLines(), "frame 2"], ["align off", lines.contextLine(), "frame 3"]).join("\n"));
  for (const [name, text] of files) {
    lines.stop();
    show(3);
    const result = run(`session open ${name}`);
    assert.deepEqual(result?.ok && await result.later,
      { ok: true, text: `session open · ${name} · ${text.split("\n").length} lines` });
    assert.deepEqual([shown, run("wrap")], [2, ON]);
    assert.deepEqual([...lines.wrapping()!(first.map((v, i) => v + (i === 9 ? 40 : 0)), CELL)!.positions], [...first]);
  }
  // Given by a person there, it is refused as before.
  run("wrap off");
  for (const k of [1, 3]) {
    show(k);
    assert.deepEqual([run("wrap on"), run("wrap")], [refusal("no periodic box here"), refusal("no periodic box here")]);
  }
  // And by a session, on a run without cells.
  assert.deepEqual(setUp(null).commands.dispatch("wrap on", SESSION), refusal("no periodic box here"));
});

test("help lists it with its usage and says what it does", () => {
  const { commands, run } = setUp();
  registerHelpCommand(commands);
  assert.deepEqual(run("help"), { ok: true, text: "wrap [on|off]\nhelp [NAME]" });
  const said = run("help wrap");
  assert.ok(said?.ok && /^wrap \[on\|off\]\nBrings the molecules .* one periodic cell/.test(said.text), JSON.stringify(said));
});
