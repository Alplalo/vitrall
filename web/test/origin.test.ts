import assert from "node:assert/strict";
import { test } from "node:test";
import { dockingOf, entryOf, neededClosed, type Origin, poseHolder } from "../src/session/origin.ts";

/** An object of that name and origin: the questions never read the name. */
const object = (name: string, origin: Origin) => ({ name, origin });
const entry = (name: string, of = name) => object(name, { kind: "entry", entry: of });
const pose = (name: string, docking: string, k: number) =>
  object(name, { kind: "pose", docking, pose: k, colour: "#2a9d8f" });
const copy = (name: string) => object(name, { kind: "copy", made: { text: "all", before: [], context: [] } });

test("entryOf: the library entry an object is of, whatever its name; null for a pose kept, a copy and no object", () => {
  assert.equal(entryOf(entry("lyso")), "lyso");
  assert.equal(entryOf(entry("mine", "lyso")), "lyso");
  assert.equal(entryOf(pose("dock-2", "dock", 1)), null);
  assert.equal(entryOf(copy("lyso")), null);
  assert.equal(entryOf(undefined), null);
});

test("poseHolder: the object that holds pose k of a docking, whatever its name", () => {
  const second = pose("best", "dock", 1), other = pose("dock-3", "vina", 2);
  const objects = [entry("site", "dock"), second, other, copy("dock-4"), entry("dock-5")];
  assert.equal(poseHolder(objects, "dock", 1), second);
  assert.equal(poseHolder(objects, "vina", 2), other);
  // Neither another docking's pose of that number, nor an object that only has the name a pose would take.
  for (const k of [0, 2, 3, 4]) assert.equal(poseHolder(objects, "dock", k), null);
  assert.equal(poseHolder(objects, "site", 1), null); // the docking is told by its entry
  assert.equal(poseHolder([], "dock", 1), null);
});

test("dockingOf: the object of a kept pose's docking entry, whatever its name; null for any other object", () => {
  const site = entry("site", "dock"), second = pose("best", "dock", 1);
  assert.equal(dockingOf([entry("cage"), site, second], second), site);
  assert.equal(dockingOf([entry("cage"), second], second), null);
  assert.equal(dockingOf([site], entry("dock")), null);
});

test("neededClosed: the closed ones a copy open or needed was made beside, a kept pose's docking; no other", () => {
  /** An object of that id, its origin as given. */
  const id = <T extends { name: string; origin: Origin }>(k: number, o: T) => ({ ...o, id: k });
  const made = (k: number, name: string, ...before: { id: number; name: string }[]) =>
    id(k, object(name, { kind: "copy", made: { text: "all", before, context: [] } }));
  const tryp = id(1, entry("tryp")), cage = id(2, entry("cage")), dock = id(3, entry("site", "dock"));
  const lig = made(4, "lig", tryp, cage), core = made(5, "core", lig), best = id(6, pose("best", "dock", 1));
  // core open needs lig, which needs tryp and cage; best needs its docking; nothing else is kept.
  const other = id(7, entry("other"));
  assert.deepEqual(neededClosed([core, best], [tryp, cage, dock, lig, other]), [tryp, cage, dock, lig]);
  assert.deepEqual(neededClosed([core], [tryp, cage, dock, lig, other]), [tryp, cage, lig]);
  assert.deepEqual(neededClosed([lig], [tryp, cage, dock, other]), [tryp, cage]);
  // The docking open: its closed namesake is not needed. Nothing open: nothing needed.
  assert.deepEqual(neededClosed([id(8, entry("dock")), best], [dock]), []);
  assert.deepEqual(neededClosed([], [tryp, lig]), []);
  assert.deepEqual(neededClosed([tryp, cage], [lig, other]), []);
});

test("neededClosed: an object atoms moved to, while an object they left is open or needed; it needs its before", () => {
  const id = <T extends { name: string; origin: Origin }>(k: number, o: T) => ({ ...o, id: k });
  const tryp = id(1, entry("tryp")), cage = id(2, entry("cage"));
  const before = [{ id: 1, name: "tryp" }, { id: 2, name: "cage" }];
  const moved = (k: number, name: string, ...left: number[]) =>
    id(k, object(name, { kind: "copy", made: { text: "resn HOH", before, context: [] }, left }));
  const wat = moved(3, "wat", 1, 2), lig = moved(4, "lig", 1);
  assert.deepEqual(neededClosed([tryp], [wat, lig]), [wat, lig]);
  assert.deepEqual(neededClosed([cage], [wat, lig]), [wat]);
  // A copy beside tryp, open, needs it closed, and tryp needs what its atoms moved to.
  const copy = id(5, object("core", { kind: "copy", made: { text: "all", before: [{ id: 1, name: "tryp" }],
    context: [] } }));
  assert.deepEqual(neededClosed([copy], [tryp, cage, wat, lig]), [tryp, cage, wat, lig]);
  // Nothing they left open nor needed: none is kept.
  assert.deepEqual(neededClosed([id(6, entry("other"))], [tryp, cage, wat, lig]), []);
});
