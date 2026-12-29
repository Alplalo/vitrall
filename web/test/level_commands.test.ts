import assert from "node:assert/strict";
import { test } from "node:test";
import { Commands } from "../src/session/commands.ts";
import { parseLevels, registerLevelCommands } from "../src/session/level_commands.ts";

/** The command on a view with an orbital shown or not, its image and the server's answer as given; `say` runs a line. */
function view({ shown = true, image = async () => new Blob(["levels"]), answer = { saved: "/r/a.png" } as unknown } = {}) {
  const commands = new Commands();
  const held = { on: false, listed: 0, posts: [] as [string, number][] };
  registerLevelCommands(commands, {
    shown: () => shown,
    get on() { return held.on; },
    list: (on) => {
      held.on = on;
      held.listed++;
    },
    image,
    post: async (path, body) => {
      held.posts.push([path, body.size]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { held, say: (line: string) => commands.dispatch(line, "console") };
}

test("levels says whether they are listed, off at first, and on and off change it", () => {
  const { held, say } = view();
  assert.deepEqual(say("levels"), { ok: true, text: "levels off" });
  assert.equal(held.listed, 0);
  assert.deepEqual(say("levels on"), { ok: true, text: "levels on" });
  assert.deepEqual(say("  LEVELS  "), { ok: true, text: "levels on" });
  assert.deepEqual(say("levels Off"), { ok: true, text: "levels off" });
  assert.deepEqual([held.on, held.listed], [false, 2]);
});

test("levels png saves the image as png does its figure: an answer at once, and where it was saved", async () => {
  const { held, say } = view();
  const result = say("levels png water-levels");
  assert.ok(result?.ok && result.later);
  assert.equal(result.text, "levels · water-levels.png · saving…");
  assert.deepEqual(await result.later, { ok: true, text: "levels · water-levels.png · saved /r/a.png" });
  assert.deepEqual([held.posts, held.listed], [[["/api/image/water-levels", 6]], 0]);
});

test("an image that is not made, not posted or not saved is an error", async () => {
  const later = async (options: Parameters<typeof view>[0]) => {
    const result = view(options).say("levels png a");
    assert.ok(result?.ok);
    return result.later;
  };
  const error = (why: string) => ({ ok: false, position: 0, message: `a.png not saved: ${why}` });
  assert.deepEqual(await later({ image: () => { throw new Error("no canvas"); } }), error("no canvas"));
  assert.deepEqual(await later({ answer: new Error("POST /api/image/a: 500") }), error("POST /api/image/a: 500"));
  assert.deepEqual(await later({ answer: { saved: null } }), error("the server did not say where it saved the image"));
});

test("a line it cannot take is refused at the word, or at the end where one is missing", () => {
  const { held, say } = view();
  const takes = "'levels' takes on, off or png NAME", name = "a name is letters, digits, - and _";
  for (const [line, message, position] of [
    ["levels maybe", takes, 7], ["levels png", takes, 10], ["levels png  ", takes, 12], ["levels png a/b", name, 11],
    ["levels png a.png", name, 11], [`levels png ${"x".repeat(65)}`, name, 11], ["levels on now", takes, 10],
    ["levels png a 640", takes, 13], ["levels png a/b c", name, 11],
  ] as const) assert.deepEqual(say(line), { ok: false, position, message }, line);
  assert.deepEqual(held, { on: false, listed: 0, posts: [] });
  assert.equal(parseLevels("levels"), null);
});

test("without an orbital scene every line is refused", () => {
  const { held, say } = view({ shown: false });
  for (const line of ["levels", "levels on", "levels png a"]) {
    assert.deepEqual(say(line), { ok: false, position: 0, message: "no orbital is shown" }, line);
  }
  assert.deepEqual(held, { on: false, listed: 0, posts: [] });
});
