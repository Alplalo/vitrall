import assert from "node:assert/strict";
import { test } from "node:test";
import { LOBE_LOOK, type LobeLook } from "../src/core/lobes.ts";
import { Commands } from "../src/session/commands.ts";
import { lobesText, parseLobes, registerLobeCommands } from "../src/session/lobe_commands.ts";

/** The command on a view holding a look, an orbital shown or not, and the scene installed one or not, the same unless another
 * is being installed; `say` runs a line of the console's. */
function view(shown = true, installed = shown) {
  const commands = new Commands();
  const held = { look: LOBE_LOOK as LobeLook, chosen: 0 };
  const lobes = registerLobeCommands(commands, {
    shown: () => shown,
    installed: () => installed,
    get look() { return held.look; },
    choose: (look) => {
      held.look = look;
      held.chosen++;
    },
  });
  return { held, lobes, say: (line: string) => commands.dispatch(line, "console") };
}

const answer = (text: string) => ({ ok: true, text });
const error = (message: string, position: number) => ({ ok: false, position, message });
/** What `lobes` says of the colours the view starts with. */
const FIRST = "lobes · occupied #e36b4f #4f87e3, empty #e0a030 #2a9d8f";

test("lobes alone says what holds, and changes nothing", () => {
  const { held, say } = view();
  assert.deepEqual(say("lobes"), answer(`${FIRST} · solid`));
  held.look = { ...LOBE_LOOK, opacity: 0.65 };
  assert.deepEqual(say("  LOBES  "), answer(`${FIRST} · opacity 65%`));
  assert.equal(held.chosen, 0);
  for (let n = 10; n < 100; n++) assert.ok(lobesText({ ...LOBE_LOOK, opacity: n / 100 }).endsWith(` · opacity ${n}%`));
});

test("lobes color takes a colour for each sign, of both kinds, or default, and leaves the opacity", () => {
  const { held, say } = view();
  assert.deepEqual(say("lobes opacity 40"), answer(`${FIRST} · opacity 40%`));
  assert.deepEqual(say("lobes color purple TEAL"), answer("lobes · #8a5cd6 #3fa7a0 · opacity 40%"));
  assert.deepEqual(say("lobes Color #ABCDEF gray"), answer("lobes · #abcdef #9a9ea6 · opacity 40%"));
  const pair = { positive: "#abcdef", negative: "#9a9ea6" };
  assert.deepEqual(held.look, { occupied: pair, empty: pair, opacity: 0.4, label: false });
  assert.deepEqual(say("lobes color Default"), answer(`${FIRST} · opacity 40%`));
});

test("lobes color occupied and lobes color empty give that kind its pair, and leave the other's", () => {
  const { held, say } = view();
  assert.deepEqual(say("lobes color occupied red blue"),
    answer("lobes · occupied #e0473c #3366ff, empty #e0a030 #2a9d8f · solid"));
  assert.deepEqual(held.look, { ...LOBE_LOOK, occupied: { positive: "#e0473c", negative: "#3366ff" } });
  assert.deepEqual(say("lobes color EMPTY Purple #3FA7A0"),
    answer("lobes · occupied #e0473c #3366ff, empty #8a5cd6 #3fa7a0 · solid"));
  assert.deepEqual(say("lobes color Occupied purple teal"), answer("lobes · #8a5cd6 #3fa7a0 · solid")); // the same now
  // One colour of the two in common is not the same pair.
  assert.deepEqual(say("lobes color empty purple blue"),
    answer("lobes · occupied #8a5cd6 #3fa7a0, empty #8a5cd6 #3366ff · solid"));
  assert.deepEqual(say("lobes color default"), answer(`${FIRST} · solid`));
  assert.deepEqual(held.look, LOBE_LOOK);
});

test("lobes opacity takes a whole percent from 10 to 100, and leaves the colours", () => {
  const { held, say } = view();
  say("lobes color red blue");
  for (const n of [10, 65, 99]) {
    assert.deepEqual(say(`lobes opacity ${n}`), answer(`lobes · #e0473c #3366ff · opacity ${n}%`));
    assert.equal(held.look.opacity, n / 100);
  }
  assert.deepEqual(say("lobes opacity 100"), answer("lobes · #e0473c #3366ff · solid"));
  assert.equal(held.look.opacity, 1);
});

test("lobes label names the orbital or not, said at the end while it does, and leaves the rest", () => {
  const { held, say } = view();
  say("lobes color red blue");
  assert.deepEqual(say("lobes label on"), answer("lobes · #e0473c #3366ff · solid · label"));
  assert.deepEqual(say("lobes opacity 65"), answer("lobes · #e0473c #3366ff · opacity 65% · label"));
  assert.deepEqual(say("lobes color default"), answer(`${FIRST} · opacity 65% · label`));
  assert.deepEqual(say("lobes"), answer(`${FIRST} · opacity 65% · label`));
  assert.equal(held.look.label, true);
  assert.deepEqual(say("lobes LABEL Off"), answer(`${FIRST} · opacity 65%`));
  assert.equal(held.look.label, false);
});

test("a line gives only the change it asks for", () => {
  const pair = { positive: "#e0473c", negative: "#3fa7a0" };
  assert.deepEqual(parseLobes("lobes label on"), { label: true });
  assert.equal(parseLobes("lobes"), null);
  assert.deepEqual(parseLobes("lobes color red teal"), { occupied: pair, empty: pair });
  assert.deepEqual(parseLobes("lobes color occupied red teal"), { occupied: pair });
  assert.deepEqual(parseLobes("lobes color empty red teal"), { empty: pair });
  assert.deepEqual(parseLobes("lobes color default"), { occupied: LOBE_LOOK.occupied, empty: LOBE_LOOK.empty });
  assert.deepEqual(parseLobes("lobes opacity 30"), { opacity: 0.3 });
});

test("a line it cannot take is refused at the word, or at the end where one is missing, and changes nothing", () => {
  const { held, say } = view();
  const takes = "'lobes' takes color [occupied | empty] POSITIVE NEGATIVE, color default, opacity N, label on or label off";
  const percent = "'lobes opacity' takes a whole number from 10 to 100";
  const unknown = (word: string) => `unknown colour '${word}': a colour name or #rrggbb`;
  for (const [line, message, position] of [
    ["lobes shine", takes, 6], ["lobes color", takes, 11], ["lobes color red", takes, 15],
    ["lobes color red teal blue", takes, 21], ["lobes color default red", takes, 20],
    ["lobes color red nocolour", unknown("nocolour"), 16], ["lobes color #12345 red", unknown("#12345"), 12],
    ["lobes color empty", takes, 17], ["lobes color occupied red", takes, 24],
    ["lobes color empty red blue teal", takes, 27], ["lobes color full red blue", unknown("full"), 12],
    ["lobes color empty red nocolour", unknown("nocolour"), 22], ["lobes color red empty", unknown("empty"), 16],
    ["lobes opacity", percent, 13], ["lobes opacity 5", percent, 14], ["lobes opacity 101", percent, 14],
    ["lobes opacity 65.5", percent, 14], ["lobes opacity half", percent, 14], ["lobes opacity 65 40", percent, 17],
    ["lobes label", takes, 11], ["lobes label maybe", takes, 12], ["lobes label on off", takes, 15],
  ] as const) assert.deepEqual(say(line), error(message, position), line);
  assert.deepEqual(held, { look: LOBE_LOOK, chosen: 0 });
});

test("without an orbital scene every line is refused", () => {
  const { held, say } = view(false);
  for (const line of ["lobes", "lobes color red blue", "lobes color empty red blue", "lobes opacity 50", "lobes label on"]) {
    assert.deepEqual(say(line), error("no orbital is shown", 0), line);
  }
  assert.equal(held.chosen, 0);
});

test("undo's part is the look, another only where a line gives another one; put back, it is chosen", () => {
  const { held, lobes, say } = view();
  const first = lobes.now();
  assert.equal(first, LOBE_LOOK);
  for (const line of ["lobes", "lobes color default", "lobes opacity 100", "lobes label off"]) {
    say(line);
    assert.equal(lobes.now(), first, line);
  }
  assert.equal(held.chosen, 0);
  say("lobes opacity 40");
  assert.notEqual(lobes.now(), first);
  lobes.put(first);
  assert.deepEqual([held.look === first, held.chosen], [true, 2]);
});

test("the lines of a session give what differs from the look the view starts with, and read again give it back", () => {
  const { held, lobes, say } = view();
  assert.deepEqual(lobes.sessionLines(), []);
  for (const [given, lines] of [
    [["lobes opacity 65"], ["lobes opacity 65"]],
    [["lobes color empty purple teal"], ["lobes color empty #8a5cd6 #3fa7a0"]],
    [["lobes color occupied red blue", "lobes label on"], ["lobes color occupied #e0473c #3366ff", "lobes label on"]],
  ] as const) {
    lobes.reset();
    for (const line of given) say(line);
    assert.deepEqual(lobes.sessionLines(), lines);
    const look = held.look;
    lobes.reset();
    assert.equal(held.look, LOBE_LOOK);
    for (const line of lines) say(line);
    assert.deepEqual(held.look, look);
  }
  lobes.reset();
  say("lobes color red blue");
  say("lobes opacity 29");
  const look = held.look, both = lobes.sessionLines();
  lobes.reset();
  const { chosen } = held;
  lobes.reset(); // as it starts already
  assert.equal(held.chosen, chosen);
  for (const line of both) say(line);
  assert.deepEqual(held.look, look);
});

test("without an orbital scene the look is no part of a step nor of a session, and is not put back", () => {
  for (const shown of [false, true]) { // the scene before's orbital still shown, too
    const { held, lobes } = view(shown, false);
    held.look = { ...LOBE_LOOK, opacity: 0.5 };
    assert.deepEqual([lobes.now(), lobes.sessionLines()], [null, []]);
    lobes.put(LOBE_LOOK);
    lobes.put(null);
    assert.equal(held.chosen, 0);
  }
});
