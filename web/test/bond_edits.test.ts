import assert from "node:assert/strict";
import { test } from "node:test";
import { allBonds, type BondEdits, bondLines, type BondRuns, bondsAt, type BondWord, drawnBonds, heldEdits, keptBonds,
  NO_EDITS, pairKey, sameEdits, withWord } from "../src/core/bond_edits.ts";

/** Two bonds, a pair of metals side by side and a partial bond. */
const ATOMS = { bonds: [0, 1, 1, 2], metal_metal: [3, 4], partial: [2, 5] };
/** The person's words, one after another. */
const words = (...said: [number, number, BondWord][]): BondEdits =>
  said.reduce<BondEdits>((edits, [i, j, word]) => withWord([ATOMS], false, edits, i, j, word), NO_EDITS);

test("without a word, the core's lists, the pairs of metals among the whole ones when asked for", () => {
  const none = { asked: [], contacts: [3, 4] };
  assert.deepEqual(drawnBonds(ATOMS, false, NO_EDITS), { whole: [0, 1, 1, 2], partial: [2, 5], ...none });
  assert.deepEqual(drawnBonds(ATOMS, true, NO_EDITS), { whole: [0, 1, 1, 2, 3, 4], partial: [2, 5], ...none });
  assert.deepEqual(drawnBonds({ bonds: [] }, true, NO_EDITS), { whole: [], partial: [], asked: [], contacts: [] });
});

test("the pairs put by hand, whole or dashed, are told apart; those taken are not among them", () => {
  const { asked } = drawnBonds(ATOMS, true, words([0, 9, "partial"], [8, 0, "whole"], [0, 1, "none"]));
  assert.deepEqual(asked, [0, 8, 0, 9]);
});

test("a word goes over the core's, in either order of the two atoms", () => {
  for (const flip of [false, true]) {
    const drawn = (i: number, j: number, word: BondWord) => {
      const { whole, partial } = drawnBonds(ATOMS, false, flip ? words([j, i, word]) : words([i, j, word]));
      return [whole, partial];
    };
    assert.deepEqual(drawn(1, 2, "none"), [[0, 1], [2, 5]]);
    assert.deepEqual(drawn(1, 2, "partial"), [[0, 1], [2, 5, 1, 2]]);
    assert.deepEqual(drawn(2, 5, "whole"), [[0, 1, 1, 2, 2, 5], []]);
    assert.deepEqual(drawn(2, 5, "none"), [[0, 1, 1, 2], []]);
    assert.deepEqual(drawn(0, 12, "whole"), [[0, 1, 1, 2, 0, 12], [2, 5]]);
  }
  assert.equal(pairKey(12, 3), pairKey(3, 12));
});

test("a pair of metals with a word of its own is no contact, drawn or not", () => {
  for (const metalMetal of [false, true]) {
    const drawn = (word: BondWord) => drawnBonds(ATOMS, metalMetal, new Map([[pairKey(4, 3), word]]));
    assert.deepEqual(drawn("whole"), { whole: [0, 1, 1, 2, 3, 4], partial: [2, 5], asked: [3, 4], contacts: [] });
    assert.deepEqual(drawn("none"), { whole: [0, 1, 1, 2], partial: [2, 5], asked: [], contacts: [] });
  }
});

test("a word that says what there would be without it is forgotten, and the last one on a pair holds", () => {
  assert.equal(words([0, 1, "whole"], [5, 2, "partial"], [0, 2, "none"], [3, 4, "none"]).size, 0);
  assert.deepEqual([...words([0, 1, "none"], [1, 0, "partial"])], [["0-1", "partial"]]);
  assert.equal(words([0, 1, "none"], [1, 0, "whole"]).size, 0);
  assert.equal(words([0, 1, "none"], [0, 2, "whole"]).size, 2);
  // Of a pair of metals, as they are drawn or not.
  const joined = words([3, 4, "whole"]);
  assert.deepEqual([joined.size, heldEdits([ATOMS], true, joined).size], [1, 0]);
  // With none forgotten, they are the very ones.
  for (const said of [NO_EDITS, words([0, 1, "none"])]) assert.equal(heldEdits([ATOMS], true, said), said);
});

test("two sets of words are the same where each pair has the same word, in any order", () => {
  const said = words([0, 1, "none"], [0, 2, "whole"]);
  assert.ok(sameEdits(said, said) && sameEdits(NO_EDITS, new Map()));
  assert.ok(sameEdits(said, words([2, 0, "whole"], [1, 0, "none"])));
  assert.ok(!sameEdits(said, words([0, 1, "none"])) && !sameEdits(words([0, 1, "none"]), said));
  assert.ok(!sameEdits(said, words([0, 1, "partial"], [0, 2, "whole"])));
  assert.ok(!sameEdits(said, words([0, 1, "none"], [0, 4, "whole"])));
  assert.ok(sameEdits(said, withWord([ATOMS], false, said, 0, 9, "none"))); // not joined, and said so
});

test("the lines of a session: the metals' switch while it is on, then a line for each word", () => {
  assert.deepEqual(bondLines(false, NO_EDITS), []);
  assert.deepEqual(bondLines(true, NO_EDITS), ["bonds metal-metal on"]);
  assert.deepEqual(bondLines(false, words([1, 0, "none"], [0, 12, "whole"], [2, 1, "partial"])),
    ["unbond index 0, index 1", "bond index 0, index 12", "bond partial index 1, index 2"]);
  assert.deepEqual(bondLines(true, words([0, 2, "whole"])), ["bonds metal-metal on", "bond index 0, index 2"]);
});

/** Three geometries' lists, from the first, the third and the fourth: a bond half broken, then broken, two metals apart. */
const RUNS: BondRuns = [[0, { bonds: [0, 1], metal_metal: [3, 4] }], [2, { bonds: [], metal_metal: [3, 4], partial: [0, 1] }],
  [3, { bonds: [1, 2] }]];

test("each geometry has the lists of the last change up to it, the same object while they are the same", () => {
  const lists = RUNS.map(([, own]) => own);
  assert.deepEqual([0, 1, 2, 3, 9].map((frame) => lists.indexOf(bondsAt(ATOMS, RUNS, frame))), [0, 0, 1, 2, 2]);
  for (const frame of [0, 5]) assert.equal(bondsAt(ATOMS, undefined, frame), ATOMS);
  assert.deepEqual([allBonds(ATOMS, RUNS), allBonds(ATOMS, undefined)], [lists, [ATOMS]]);
});

test("what follows from the lists, the switch and the words is kept while they are the same, each geometry's own", () => {
  const following = keptBonds(), edits = words([0, 1, "none"], [3, 4, "whole"]), [[, first], [, second]] = RUNS;
  for (const lists of [first, second, ATOMS]) {
    for (const metalMetal of [false, true]) {
      for (const said of [NO_EDITS, edits]) {
        const got = following(lists, metalMetal, said), here = heldEdits([lists], metalMetal, said);
        assert.deepEqual([[...got.here], got.contacts], [[...here], drawnBonds(lists, metalMetal, here).contacts]);
        assert.equal(following(lists, metalMetal, said), got);
      }
    }
  }
  const last = following(first, true, edits);
  following(second, true, edits);
  assert.equal(following(first, true, edits), last); // back at them
});

test("a word is forgotten only when it changes nothing in any of the geometries", () => {
  const all = allBonds(ATOMS, RUNS);
  const held = (word: BondWord, i: number, j: number, metalMetal = false) =>
    [...withWord(all, metalMetal, NO_EDITS, i, j, word)].length;
  assert.equal(held("whole", 0, 1), 1); // drawn already in the first, not further on
  assert.equal(held("none", 0, 1), 1);
  assert.equal(held("none", 1, 2), 1); // nothing there until the last
  assert.equal(held("none", 0, 2), 0); // nor ever
  assert.deepEqual([held("none", 3, 4), held("none", 3, 4, true), held("whole", 3, 4, true)], [0, 1, 1]);
  assert.equal(heldEdits([all[0]], false, new Map([["0-1", "whole"]])).size, 0);
  assert.equal(heldEdits([], false, new Map([["0-1", "whole"]])).size, 0);
});
