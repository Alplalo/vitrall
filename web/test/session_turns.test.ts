// A session opened on a run whose water is hidden: its lines wait for the water of the frame shown (session/commands.ts),
// and each, run in its turn (dispatchInTurn), completes with its answer and the load it started, if any.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type CommandResult, Commands, WAITING } from "../src/session/commands.ts";
import { CommandError } from "../src/session/grammar.ts";
import { Superseded } from "../src/session/scene_commands.ts";
import { dispatchInTurn, registerSessionCommands, type SessionHost, type SessionScene, type SessionTurn }
  from "../src/session/session_commands.ts";

/**
 * What opening the session of these lines comes to, the lines run and those that waited. `frame N` shows a frame without
 * its water, which comes as soon as a line waits for it; `loads` gives the load a line starts, as the view's do: none for
 * `pose add` and `style`. `style nope` is refused. An `open` line installs a scene, its own; so does an opening of
 * somebody else, as the water comes, with `overtaken`, or, given `install`, as a load wants. The window is empty with
 * `empty`: its `add` then installs one too.
 */
async function opened(lines: readonly string[],
  loads: Record<string, (install: () => void) => Promise<unknown>> = {}, overtaken = false, empty = false) {
  const commands = new Commands(), ran: string[] = [], waited: string[] = [];
  let lacking = false, started: Promise<unknown> | null = null, openings = 0, made: SessionScene | undefined;
  const objects: unknown[] = empty ? [] : ["shown"];
  commands.waitFor(() => (lacking ? Promise.resolve().then(() => {
    lacking = false;
    if (overtaken) openings++;
  }) : null), () => "md");
  for (const name of ["open", "add", "frame", "pose", "style"]) {
    commands.register<string>({ name, usage: name, summary: name, parse: (line) => line, run: (line) => {
      if (line === "style nope") throw new CommandError("no such style", 6);
      ran.push(line);
      if (name === "open" || (name === "add" && objects.length === 0)) {
        openings++;
        made?.left?.();
        objects.push(line);
      }
      started = loads[line]?.(() => { openings++; }) ?? null;
      if (name === "frame") lacking = true;
      if (!line.startsWith("pose add")) return line === "pose next" ? "pose 3" : line;
      return { text: "adding", later: Promise.resolve<CommandResult>({ ok: true, text: "added" }) };
    } });
  }
  registerSessionCommands(commands, { read: async () => lines.join("\n"), baseline: () => undefined,
    scenes: () => [], openings: () => openings, session: { objects },
    dispatch: (line: string, turn: SessionTurn, scene?: SessionScene) => {
      const dispatched = dispatchInTurn(commands, line, () => turn(() => {
        started = null;
        made = scene;
        const result = commands.dispatch(line, "panel");
        return { result, load: started };
      }));
      if (dispatched.result?.ok && dispatched.result.text === WAITING) waited.push(line);
      return dispatched;
    } } as unknown as SessionHost);
  const result = commands.dispatch("session open s1", "console");
  assert.ok(result?.ok && result.later);
  return { said: await result.later, ran, waited };
}

const FRAME = { "frame 6": async () => 5 };
const stopped = (message: string) => ({ ok: false, position: 0, message: `session open · s1 · ${message}` });

test("a line that waited and started no load is complete with its answer: the session goes on to its last", async () => {
  const lines = ["frame 6", "pose add 2", "style licorice"];
  const { said, ran, waited } = await opened(lines, FRAME);
  assert.deepEqual(said, { ok: true, text: "session open · s1 · 3 lines" });
  assert.deepEqual([ran, waited], [lines, ["pose add 2"]]);
});

test("a pose that waited, shown, lets the session go on; superseded, it stops it", async () => {
  const lines = ["frame 6", "pose 3", "style licorice"];
  const shown = await opened(lines, { ...FRAME, "pose 3": async () => undefined });
  assert.deepEqual([shown.said, shown.ran, shown.waited], [{ ok: true, text: "session open · s1 · 3 lines" }, lines, ["pose 3"]]);
  for (const line of ["pose 3", "pose next"]) {
    const { said, ran, waited } = await opened(["frame 6", line, "style licorice"], { ...FRAME, [line]: async () => null });
    assert.deepEqual(said, stopped("line 2: pose 3 was not shown"));
    assert.deepEqual([ran, waited], [["frame 6", line], [line]]);
  }
});

test("a line waiting as another scene is opened is not run in its turn, nor those after it; the session's own openings stop nothing", async () => {
  const lines = ["open md", "frame 6", "pose add 2", "style licorice"];
  assert.deepEqual((await opened(lines, FRAME)).ran, lines);
  const { said, ran, waited } = await opened(lines, FRAME, true);
  assert.deepEqual(said, stopped("line 3: another scene was opened, so this line and those after it were not run"));
  assert.deepEqual([ran, waited], [["open md", "frame 6"], ["pose add 2"]]);
});

const OVERTAKEN = "another scene was opened, so this line and those after it were not run";

test("an opening of another's stops the lines once it installs its scene, whenever it was asked for", async () => {
  // Asked for before the session, or since: installed while the second line's load is awaited, or the first's.
  const lines = ["style cartoon", "pose 2", "style licorice"];
  const during = await opened(lines, { "pose 2": async (install) => { install(); } });
  assert.deepEqual([during.said, during.ran], [stopped(`line 3: ${OVERTAKEN}`), ["style cartoon", "pose 2"]]);
  // What it made the line in progress fail with is said so: a pose never drawn, an object added to no scene.
  const drawn = await opened(lines, { "pose 2": async (install) => { install(); return null; } });
  assert.deepEqual(drawn.said, stopped(`line 2: ${OVERTAKEN}`));
  const added = await opened(["open md", "add cage", "style licorice"], { "add cage": async () => false });
  assert.deepEqual([added.said, added.ran], [stopped(`line 2: ${OVERTAKEN}`), ["open md", "add cage"]]);
  // The session's own opening, overtaken before it is installed.
  const own = await opened(["open md", "style licorice"], { "open md": async () => { throw new Superseded("md"); } });
  assert.deepEqual([own.said, own.ran], [stopped(`line 1: ${OVERTAKEN}`), ["open md"]]);
  // One that installs nothing (it failed, or shows the scene shown) stops nothing; nor does a second scene of its own.
  const twice = ["open md", "style cartoon", "open cage", "style licorice"];
  assert.deepEqual((await opened(twice)).ran, twice);
});

test("a session whose first line adds in an empty window goes on in the scene that opens", async () => {
  const lines = ["add cage", "add md", "style licorice"];
  const { said, ran } = await opened(lines, {}, false, true);
  assert.deepEqual([said, ran], [{ ok: true, text: "session open · s1 · 3 lines" }, lines]);
});

test("a line that waited and is refused, or whose load fails, stops the session", async () => {
  const refused = await opened(["frame 6", "style nope", "style licorice"], FRAME);
  assert.deepEqual([refused.said, refused.ran, refused.waited],
    [stopped("line 2: no such style"), ["frame 6"], ["style nope"]]);
  const failed = await opened(["frame 6", "pose 3", "style licorice"],
    { ...FRAME, "pose 3": async () => { throw new Error("pose 3 could not be read"); } });
  assert.deepEqual([failed.said, failed.ran, failed.waited],
    [stopped("line 2: pose 3 could not be read"), ["frame 6", "pose 3"], ["pose 3"]]);
});
