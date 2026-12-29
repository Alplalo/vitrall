// What a place says its object lies on (session/laid.ts): by the ids, the names now; in a copy's lines, after ` on `.
import assert from "node:assert/strict";
import { test } from "node:test";
import { placeOf, samePlace, unlaid } from "../src/core/place.ts";
import { laidOf, LIES_ON, madeSaid, originSaid } from "../src/session/laid.ts";
import type { MadeFrom } from "../src/session/origin.ts";

const BARE = placeOf([1, 2, 3], [0, 0, 0, 1])!;

test("laidOf: the other by its id, among those open, with the answer by the names now", () => {
  const laid = { ...BARE, laid: { on: 1, said: "A on 1 · 0.00 Å" } }, a = { id: 2, name: "a", place: laid };
  const open = [{ id: 1, name: "ref" }, a];
  assert.deepEqual(laidOf(open, a), { on: open[0], said: "superpose · a on ref · A on 1 · 0.00 Å" });
  assert.deepEqual(laidOf(open, { name: "a", place: { ...BARE, laid: { on: 1 } } }), { on: open[0] });
  assert.equal(laidOf([a], a), null); // the other closed
  assert.equal(laidOf(open, { name: "a", place: BARE }), null);
  assert.equal(laidOf(open, open[0]), null);
});

test("a place laid on an object is another than the same numbers alone", () => {
  const laid = { ...BARE, laid: { on: 1 } };
  assert.ok(!samePlace(laid, BARE) && !samePlace(laid, { ...BARE, laid: { on: 2 } }) && samePlace(laid, { ...laid, laid: { on: 1 } }));
  assert.ok(!samePlace(laid, { ...BARE, laid: { on: 1, said: "x" } }));
  assert.deepEqual(unlaid(laid), BARE);
  assert.equal(unlaid(BARE), BARE);
});

test("a copy's lines say the names now, that of what an object lay on too, two swapped among them", () => {
  assert.deepEqual(LIES_ON.exec("place a 1 2 3 0 0 0 1 on b")!.slice(1), ["place a 1 2 3 0 0 0 1", "b"]);
  assert.equal(LIES_ON.exec("place on 1 2 3 0 0 0 1"), null);
  const before = [{ id: 1, name: "a" }, { id: 2, name: "b" }];
  const made: MadeFrom = { text: "object a", before, context: ["place b 4 5 6 0 0 0 1", "place a 1 2 3 0 0 0 1 on b", "align object b"] };
  const swapped = [{ id: 1, name: "b" }, { id: 2, name: "a" }];
  const now = { text: "object b", before: swapped, context: ["place a 4 5 6 0 0 0 1", "place b 1 2 3 0 0 0 1 on a", "align object a"] };
  assert.deepEqual(madeSaid(made, swapped), now);
  assert.equal(madeSaid(made, before), made);
  assert.deepEqual(originSaid({ kind: "copy", made }, swapped), { kind: "copy", made: now });
  const origin = { kind: "copy", made } as const, entry = { kind: "entry", entry: "a" } as const;
  assert.ok(originSaid(origin, before) === origin && originSaid(entry, swapped) === entry);
});
