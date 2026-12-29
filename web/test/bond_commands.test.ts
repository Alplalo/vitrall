import assert from "node:assert/strict";
import { test } from "node:test";
import { captionText, leftOut, openedText, parseBonds, registerBondCommands, type SceneBonds }
  from "../src/session/bond_commands.ts";
import { Commands } from "../src/session/commands.ts";

const IRON: SceneBonds = { drawn: 6, partial: 0, byHand: 0, elements: [26, 26, 16, 16, 8, 1],
  pairs: { count: 1, of: "Fe-Fe", shortest: 2.7, longest: 2.7 } };
const CLUSTER: SceneBonds = { drawn: 12, partial: 0, byHand: 0, elements: [26, 26, 26, 26, 16, 16, 16, 16],
  pairs: { count: 6, of: "Fe-Fe", shortest: 2.68, longest: 2.88 } };
const WATER: SceneBonds = { drawn: 2, partial: 0, byHand: 0, pairs: null, elements: [8, 1, 1] };

/** The command on a view of this scene, whose pairs are drawn once chosen, and which a reset leaves without changes by
 * hand; `say` runs a line of the console's. */
function view(scene: SceneBonds | null) {
  const commands = new Commands();
  const held = { metalMetal: false, chosen: 0, resets: 0 };
  registerBondCommands(commands, {
    get bonds() { return scene && { ...scene, drawn: scene.drawn + (held.metalMetal ? scene.pairs?.count ?? 0 : 0) }; },
    get metalMetal() { return held.metalMetal; },
    choose: (metalMetal) => {
      held.metalMetal = metalMetal;
      held.chosen++;
    },
    reset: () => {
      scene = { ...scene!, byHand: 0 };
      held.resets++;
    },
  });
  return { held, say: (line: string) => commands.dispatch(line, "console") };
}

const answer = (text: string) => ({ ok: true, text });
const error = (message: string, position: number) => ({ ok: false, position, message });

test("bonds says what is drawn and what is not, and changes nothing", () => {
  const { held, say } = view(IRON);
  assert.deepEqual(say("bonds"), answer("bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn"));
  assert.deepEqual(say("  BONDS "), answer("bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn"));
  assert.deepEqual(view(CLUSTER).say("bonds"), answer("bonds · 12 drawn · 6 Fe-Fe contacts (2.68-2.88 Å) not drawn"));
  assert.deepEqual(view(WATER).say("bonds"), answer("bonds · 2 drawn"));
  assert.equal(held.chosen, 0);
});

test("bonds metal-metal on and off choose, and answer as bonds does then", () => {
  const { held, say } = view(IRON);
  const drawn = answer("bonds · 7 drawn, 1 Fe-Fe contact (2.70 Å) among them");
  assert.deepEqual(say("bonds metal-metal on"), drawn);
  assert.equal(held.metalMetal, true);
  assert.deepEqual(say("bonds"), drawn);
  assert.deepEqual(say("bonds Metal-Metal OFF"), answer("bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn"));
  assert.equal(held.metalMetal, false);
});

test("partial bonds are counted apart, and the pairs changed by hand last", () => {
  const { say } = view({ ...IRON, partial: 2 });
  assert.deepEqual(say("bonds"), answer("bonds · 6 drawn, 2 partial · 1 Fe-Fe contact (2.70 Å) not drawn"));
  assert.deepEqual(say("bonds metal-metal on"),
    answer("bonds · 7 drawn, 1 Fe-Fe contact (2.70 Å) among them, 2 partial"));
  assert.deepEqual(view({ ...WATER, drawn: 3, partial: 2 }).say("bonds"), answer("bonds · 3 drawn, 2 partial"));
  assert.deepEqual(view({ ...WATER, partial: 2, byHand: 1 }).say("bonds"),
    answer("bonds · 2 drawn, 2 partial · 1 changed by hand"));
  assert.deepEqual(view({ ...IRON, byHand: 2 }).say("bonds"),
    answer("bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn · 2 changed by hand"));
});

test("bonds reset forgets what was changed by hand, and answers as bonds does then", () => {
  const { held, say } = view({ ...WATER, partial: 1, byHand: 2 });
  assert.deepEqual(say("bonds Reset"), answer("bonds · 2 drawn, 1 partial"));
  assert.deepEqual([held.resets, held.chosen], [1, 0]);
});

/** What the caption says after the rule of the radii when the calculation has a metal. */
const BETWEEN = "; a metal is not joined to the atom between two it holds";

test("the caption says what a metal is not joined to, with any metal and only then", () => {
  const rule = "Sticks join atoms closer than 1.15 times the sum of their covalent radii (Cordero et al., 2008";
  const caption = (...elements: number[]) => captionText({ bonds: { ...WATER, elements }, metalMetal: false });
  for (const metal of [20, 11, 13, 30, 57, 82]) assert.equal(caption(8, 6, metal), `${rule})${BETWEEN}.`, `${metal}`);
  assert.equal(caption(8, 26), `${rule}; low-spin Fe)${BETWEEN}.`);
  assert.equal(caption(1, 5, 6, 7, 8, 14, 15, 16, 34, 53), `${rule}).`);
  assert.equal(captionText({ bonds: null, metalMetal: false }), `${rule}).`);
});

test("the caption tells the dashed ones' rule, before the metals, and last how many pairs are changed by hand", () => {
  const rule = "Sticks join atoms closer than 1.15 times the sum of their covalent radii (Cordero et al., 2008";
  const dashed = "; dashed ones, non-metals beyond that but within the sum plus 0.4 Å";
  assert.equal(captionText({ bonds: { ...WATER, partial: 2 }, metalMetal: false }), `${rule})${dashed}.`);
  assert.equal(captionText({ bonds: { ...IRON, partial: 2, byHand: 1 }, metalMetal: false }),
    `${rule}; low-spin Fe)${BETWEEN}${dashed}; the 1 Fe-Fe contact (2.70 Å) is not drawn; 1 pair is changed by hand.`);
  assert.equal(captionText({ bonds: { ...WATER, byHand: 2 }, metalMetal: false }),
    `${rule}); 2 pairs are changed by hand.`);
});

test("the choice is taken in a scene without pairs too", () => {
  const { held, say } = view(WATER);
  assert.deepEqual(say("bonds metal-metal on"), answer("bonds · 2 drawn"));
  assert.equal(held.metalMetal, true);
});

test("bonds caption is a sentence true of what is drawn, and changes nothing", () => {
  const { held, say } = view(IRON);
  const rule = "Sticks join atoms closer than 1.15 times the sum of their covalent radii (Cordero et al., 2008";
  assert.deepEqual(say("bonds caption"), answer(`${rule}; low-spin Fe)${BETWEEN}; the 1 Fe-Fe contact (2.70 Å) is not drawn.`));
  say("bonds metal-metal on");
  assert.deepEqual(say("bonds caption"), answer(`${rule}; low-spin Fe)${BETWEEN}; the 1 Fe-Fe contact (2.70 Å) is drawn too.`));
  assert.equal(held.chosen, 1);
  assert.equal(captionText({ bonds: CLUSTER, metalMetal: false }),
    `${rule}; low-spin Fe)${BETWEEN}; the 6 Fe-Fe contacts (2.68-2.88 Å) are not drawn.`);
  assert.equal(captionText({ bonds: CLUSTER, metalMetal: true }),
    `${rule}; low-spin Fe)${BETWEEN}; the 6 Fe-Fe contacts (2.68-2.88 Å) are drawn too.`);
  assert.equal(captionText({ bonds: WATER, metalMetal: true }), `${rule}).`);
});

test("low-spin names those of Mn, Fe and Co that the scene has", () => {
  const spin = (...elements: number[]) =>
    /; low-spin ([^)]*)\)/.exec(captionText({ bonds: { ...WATER, elements }, metalMetal: false }))?.[1];
  assert.deepEqual([spin(27, 8), spin(26, 25, 26), spin(27, 26, 25), spin(28, 42, 8)],
    ["Co", "Mn and Fe", "Mn, Fe and Co", undefined]);
});

test("what is left out: with a figure without its distances, as a scene opens with them and the line that draws it", () => {
  const left = (bonds: SceneBonds | null, metalMetal: boolean) =>
    [leftOut({ bonds, metalMetal }), openedText({ bonds, metalMetal })];
  assert.deepEqual(left(IRON, false),
    ["1 Fe-Fe contact not drawn", "1 Fe-Fe contact not drawn (2.70 Å) · bonds metal-metal on"]);
  assert.deepEqual(left(CLUSTER, false),
    ["6 Fe-Fe contacts not drawn", "6 Fe-Fe contacts not drawn (2.68-2.88 Å) · bonds metal-metal on"]);
  for (const none of [left(IRON, true), left(WATER, false), left(null, false)]) assert.deepEqual(none, [null, null]);
});

test("a line it cannot take is refused at the word, or at the end where one is missing, and changes nothing", () => {
  const { held, say } = view(IRON);
  const takes = "'bonds' takes metal-metal on, metal-metal off, reset or caption";
  for (const [line, position] of [["bonds Fe", 6], ["bonds on", 6], ["bonds metal-metal", 17], ["bonds metal-metal ", 18],
    ["bonds metal-metal yes", 18], ["bonds metal-metal on now", 21], ["bonds caption now", 14],
    ["bonds reset now", 12]] as const) {
    assert.deepEqual(say(line), error(takes, position), line);
  }
  assert.deepEqual([held.chosen, held.resets], [0, 0]);
  assert.deepEqual(parseBonds("bonds metal-metal off"), { metalMetal: false });
});

test("without an orbital scene every line is refused", () => {
  const { held, say } = view(null);
  for (const line of ["bonds", "bonds metal-metal on", "bonds reset", "bonds caption"]) {
    assert.deepEqual(say(line), error("no orbital is shown", 0), line);
  }
  assert.deepEqual([held.chosen, held.resets], [0, 0]);
});
