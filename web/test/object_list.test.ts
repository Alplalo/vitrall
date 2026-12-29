import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "../src/core/scene.ts";
import { ObjectList, type ObjectPart, onlyShown } from "../src/session/object_list.ts";
import type { MadeFrom, Origin } from "../src/session/origin.ts";

/** The list keeps scenes by reference and never reads them: a stand-in is enough. */
const sceneNamed = (title: string): Scene => ({ header: { title } }) as unknown as Scene;

const part = (name: string, origin?: Origin): ObjectPart =>
  ({ name, kind: "structure", scene: sceneNamed(name), ...(origin ? { origin } : {}) });

/** A copy's origin, made beside these objects (their ids and names) from this text. */
const copyOf = (text: string, ...objects: { id: number; name: string }[]): Origin => {
  const made: MadeFrom = { text, before: objects.map(({ id, name }) => ({ id, name })), context: [`align ${text}`] };
  return { kind: "copy", made };
};

const names = (list: ObjectList) => list.objects.map((o) => o.name);
const closedNames = (list: ObjectList) => list.closed.map((o) => o.name);

test("a new list has no object, none closed and none made", () => {
  const list = new ObjectList();
  assert.deepEqual([list.objects, list.closed, list.made], [[], [], 0]);
  assert.equal(list.named("a"), null);
  assert.equal(list.withId(1), null);
  assert.equal(list.isOpen("a"), false);
});

test("ids: each object opened has the next, never given twice, an opening forgetting none of them", () => {
  const first = new ObjectList().opening([part("a"), part("b")]);
  assert.deepEqual(first.objects.map((o) => [o.id, o.name, o.visible]), [[1, "a", true], [2, "b", true]]);
  assert.equal(first.made, 2);
  const added = first.adding(part("c"), []);
  assert.deepEqual(added.objects.map((o) => o.id), [1, 2, 3]);
  const closed = added.closing("c");
  assert.equal(closed.made, 3);
  // A closed one's id is not given again, nor are those of an opening before.
  assert.equal(closed.adding(part("c"), []).objects[2].id, 4);
  const again = closed.opening([part("x")]);
  assert.deepEqual(again.objects.map((o) => o.id), [4]);
  assert.equal(again.made, 4);
});

test("after: a list put back gives no id that others were given since, its objects the very ones", () => {
  const first = new ObjectList().opening([part("a"), part("b")]), other = first.opening([part("x"), part("y")]);
  const back = first.after(other.made);
  assert.deepEqual([back.objects === first.objects, back.closed === first.closed], [true, true]);
  assert.equal(back.adding(part("c"), []).objects[2].id, 5);
  assert.equal(other.after(first.made), other);
});

test("onlyShown: hiding and showing objects alone leaves the list the same", () => {
  const list = new ObjectList().opening([part("a"), part("b")]), { objects } = list;
  const same = (now: ObjectList) => onlyShown(objects, now.objects);
  assert.deepEqual([same(list), same(list.showing("b", false)), same(list.showing("b", false).showing("a", false))],
    [true, true, true]);
  for (const now of [list.adding(part("c"), []), list.closing("b"), list.renaming("b", "c", []), new ObjectList(),
    list.withScene("b", sceneNamed("b")), list.opening([part("a"), part("b")]), list.showing("a", false).closing("b")]) {
    assert.equal(same(now), false);
  }
});

test("opening: each part of the entry of its name unless given another origin; a name given twice refused", () => {
  const pose: Origin = { kind: "pose", docking: "dock", pose: 1, colour: "#2a9d8f" };
  const list = new ObjectList().opening([part("lyso"), part("dock-2", pose)]);
  assert.deepEqual(list.objects.map((o) => o.origin), [{ kind: "entry", entry: "lyso" }, pose]);
  assert.throws(() => list.opening([part("a"), part("a")]), /the object name 'a' is given twice/);
});

test("the questions: an object by name, by id, and whether a name is open", () => {
  const list = new ObjectList().opening([part("a"), part("b")]);
  const [a, b] = list.objects;
  assert.equal(list.named("b"), b);
  assert.equal(list.withId(a.id), a);
  assert.equal(list.named("c"), null);
  assert.equal(list.withId(9), null);
  assert.equal(list.isOpen("a"), true);
  assert.equal(list.closing("a").isOpen("a"), false);
});

test("each change answers a new list, the one asked left as it was; the records it leaves are the very ones", () => {
  const list = new ObjectList().opening([part("a"), part("b")]);
  const [a, b] = list.objects;
  const hidden = list.showing("b", false);
  assert.notEqual(hidden, list);
  assert.deepEqual(list.objects.map((o) => o.visible), [true, true]);
  assert.deepEqual(hidden.objects.map((o) => o.visible), [true, false]);
  assert.equal(hidden.objects[0], a);
  const scene = sceneNamed("b2");
  const replaced = list.withScene("b", scene);
  assert.deepEqual(replaced.objects[1], { ...b, scene });
  assert.equal(replaced.objects[0], a);
  for (const change of [() => list.showing("c", true), () => list.withScene("c", scene), () => list.closing("c")]) {
    assert.throws(change, /no object is named 'c'/);
  }
  assert.throws(() => list.adding(part("a"), []), /'a' is already open/);
});

test("closing: the closed ones kept are those still needed, in the order made, with how many had been made", () => {
  const list = new ObjectList().opening([part("a"), part("b"), part("c")]);
  const [a, b] = list.objects;
  // Closed with nothing made beside it: not kept.
  const noC = list.closing("c");
  assert.deepEqual(noC.closed, []);
  const d = noC.adding(part("d", copyOf("x", a, b)), []);
  const e = d.adding(part("e", copyOf("y", b)), []);
  const closed = e.closing("b").closing("a");
  assert.deepEqual(closed.closed, [{ id: a.id, name: "a", kind: "structure", origin: a.origin, made: 5 },
    { id: b.id, name: "b", kind: "structure", origin: b.origin, made: 5 }]);
  // d closed: a, which only d needed, is forgotten; b stays while e needs it, and goes with it.
  assert.deepEqual(closedNames(closed.closing("d")), ["b"]);
  assert.deepEqual(closedNames(closed.closing("d").closing("e")), []);
  // A kept pose needs its docking, while none of its entry is open.
  const pose: Origin = { kind: "pose", docking: "dock", pose: 1, colour: "#2a9d8f" };
  const docked = new ObjectList().opening([part("dock"), part("dock-2", pose)]).closing("dock");
  assert.deepEqual(closedNames(docked), ["dock"]);
  assert.deepEqual(closedNames(docked.adding(part("dock"), [])), ["dock-1"]);
});

test("a name freed: the closed one that has it renamed to the first NAME-K none has, open, closed or in the library", () => {
  const list = new ObjectList().opening([part("a"), part("b")]);
  const [a, b] = list.objects;
  const kept = list.adding(part("d", copyOf("object a", a, b)), []).closing("a").closing("b");
  assert.deepEqual(closedNames(kept), ["a", "b"]);
  const taken = kept.adding(part("a-2"), []);
  const added = taken.adding(part("a"), ["a-1"]);
  assert.deepEqual(names(added), ["d", "a-2", "a"]);
  assert.deepEqual(added.closed.map(({ name, renamed }) => [name, renamed]), [["a-3", true], ["b", undefined]]);
  // What the copy was made from says the name now, its texts too.
  assert.deepEqual(added.named("d")!.origin, copyOf("object a-3", { id: a.id, name: "a-3" }, { id: b.id, name: "b" }));
  // No closed one of that name: the objects left as they were.
  const plain = kept.adding(part("c"), []);
  assert.equal(plain.objects[0], kept.objects[0]);
  assert.equal(plain.closed, kept.closed);
});

test("renaming: the name, marked renamed, and the texts of the copies, open or closed, saying it", () => {
  const list = new ObjectList().opening([part("wt"), part("mut")]);
  const [wt, mut] = list.objects;
  const copied = list.adding(part("lig", copyOf("object wt", wt)), []).adding(part("core", copyOf("object lig",
    { id: 3, name: "lig" })), []);
  const renamed = copied.renaming("wt", "apo", []);
  assert.deepEqual(names(renamed), ["apo", "mut", "lig", "core"]);
  assert.deepEqual([renamed.objects[0].renamed, renamed.objects[1].renamed], [true, undefined]);
  assert.equal(renamed.objects[0].id, wt.id);
  assert.deepEqual(renamed.named("lig")!.origin, copyOf("object apo", { id: wt.id, name: "apo" }));
  // A closed copy's texts say the names now too; a closed one keeps its own name in them.
  const shut = copied.closing("lig").renaming("wt", "apo", []);
  assert.deepEqual(closedNames(shut), ["lig"]);
  assert.deepEqual(shut.closed[0].origin, copyOf("object apo", { id: wt.id, name: "apo" }));
  const gone = copied.closing("lig").closing("wt").renaming("mut", "x", []);
  assert.deepEqual(gone.closed.map((c) => c.origin), [wt.origin, copyOf("object wt", wt)]);
  // To the name of a closed one: that one renamed first, then `to` given.
  const freed = copied.closing("lig").renaming("mut", "lig", ["lig-1"]);
  assert.deepEqual([names(freed), closedNames(freed)], [["wt", "lig", "core"], ["lig-2"]]);
  assert.deepEqual(freed.named("core")!.origin, copyOf("object lig-2", { id: 3, name: "lig-2" }));
  assert.equal(freed.named("lig")!.id, mut.id);
  assert.throws(() => list.renaming("x", "y", []), /no object is named 'x'/);
  assert.throws(() => list.renaming("wt", "mut", []), /'mut' is already open/);
});

test("moving: the objects left given their scenes and firstIn in place, the new one after, kept closed while needed", () => {
  const firstIn = (...indices: number[]) => ({ ids: indices.map(() => 1), indices,
    residues: { ids: [1], indices: [0] } });
  const list = new ObjectList().opening([part("tryp"), part("cage")]).closing("cage").adding(part("x"), [])
    .adding(part("wat"), []).closing("wat"), [tryp, x] = list.objects;
  assert.deepEqual([names(list), closedNames(list)], [["tryp", "x"], []]);
  const less = sceneNamed("tryp less"), left = new Map([[tryp.id, { scene: less, firstIn: firstIn(0, 1) }]]);
  const origin: Origin = { kind: "copy", made: { text: "resn HOH", before: [tryp, x], context: [] }, left: [tryp.id] };
  const moved = list.moving(left, { ...part("lig", origin), firstIn: firstIn(2) }, []);
  assert.deepEqual(names(moved), ["tryp", "x", "lig"]);
  assert.deepEqual(moved.objects.map((o) => o.id), [1, 3, 5]);
  assert.equal(moved.made, 5);
  const [t, same, lig] = moved.objects;
  assert.deepEqual([t.id, t.name, t.kind, t.visible, t.origin, t.scene, t.firstIn], [1, "tryp", "structure", true,
    tryp.origin, less, firstIn(0, 1)]);
  assert.equal(same, x);
  assert.deepEqual([lig.origin, lig.firstIn, lig.visible, lig.kind], [origin, firstIn(2), true, "structure"]);
  // Closed, it is kept while tryp is open; tryp closed after it, neither is.
  assert.deepEqual(closedNames(moved.closing("lig")), ["lig"]);
  assert.deepEqual(closedNames(moved.closing("lig").closing("tryp")), []);
  assert.deepEqual(closedNames(moved.closing("x")), ["x"]); // lig was made beside it, as a copy
  // A closed one of its name renamed first; an open one refused.
  const again = moved.closing("lig").moving(new Map(), { ...part("lig"), firstIn: firstIn() }, []);
  assert.deepEqual([names(again), closedNames(again)], [["tryp", "x", "lig"], ["lig-1"]]);
  assert.throws(() => moved.moving(new Map(), { ...part("x"), firstIn: firstIn() }, []), /'x' is already open/);
});

test("freeing: the closed one of that name renamed first, as an object taking it would; the very list when none", () => {
  const list = new ObjectList().opening([part("a"), part("b")]);
  const kept = list.adding(part("c", copyOf("object a", { id: 1, name: "a" })), []).closing("a");
  assert.deepEqual([names(kept), closedNames(kept)], [["b", "c"], ["a"]]);
  assert.equal(kept.freeing("z", []), kept);
  const freed = kept.freeing("a", ["a-1"]);
  assert.deepEqual([names(freed), closedNames(freed)], [["b", "c"], ["a-2"]]);
  assert.deepEqual(freed.named("c")!.origin, copyOf("object a-2", { id: 1, name: "a-2" }));
});
