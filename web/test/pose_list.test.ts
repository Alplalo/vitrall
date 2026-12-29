// The left panel's Poses (ui/pose_list.ts) on a stand-in for the page: the one stop of the Tab key, the pose shown in sight,
// the order, and Keep this pose.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PoseOrder } from "../src/core/poses.ts";
import type { PosesEvent } from "../src/session/pose_browser.ts";
import { mountPoseList, type PoseListOptions } from "../src/ui/pose_list.ts";
import { Fake, fakePage } from "./fake_page.ts";

/** The list mounted with four poses of these scores, the first shown; rows of 28 px in a list of 56. */
function mounted(t: TestContext) {
  const page = fakePage(t, ["poses-panel", "pose-order", "pose-list", "pose-label", "pose-frame", "pose-keep"]);
  const { element } = page, list = element("pose-list"), lines: string[] = [];
  element("poses-panel").hidden = true;
  element("pose-order").value = "file";
  const scores = [-1, -4, null, -3];
  const browser = { name: "dock", shown: 0, requested: 0, list: { name: "dock", count: 4, receptor: true,
    poses: scores.map((score, index) => ({ index, title: `p${index}`, score, atoms: 1, properties: {} })) } };
  const told = new Map<string, (() => void)[]>();
  const on = (event: string, listener: () => void) => {
    told.set(event, [...(told.get(event) ?? []), listener]);
    return () => undefined;
  };
  const emit = (event: PosesEvent | "objects") => { for (const listener of told.get(event) ?? []) listener(); };
  const poses = { browser: browser as typeof browser | null, order: "file" as PoseOrder, on, frame: () => { lines.push("frame"); },
    setOrder(order: PoseOrder) {
      this.order = order;
      emit("order");
    } };
  const session = { objects: [{ name: "dock", kind: "poses", origin: { kind: "entry", entry: "dock" } }] as unknown[], on };
  mountPoseList({ poses, session, dispatch: (line: string) => { lines.push(line); } } as unknown as PoseListOptions);
  list.box = () => ({ left: 0, top: 0, right: 100, bottom: 56 });
  const rows = () => {
    list.children.forEach((row, k) => {
      row.box = () => ({ left: 0, top: 28 * k - list.scrollTop, right: 100, bottom: 28 * (k + 1) - list.scrollTop });
    });
    return list.children;
  };
  /** The poses, from 0, in the rows' order; those the Tab key stops at. */
  const listed = () => rows().map((row) => Number(row.dataset.pose));
  const stops = () => rows().filter((row) => row.tabIndex === 0).map((row) => Number(row.dataset.pose));
  const show = (k: number) => {
    rows();
    browser.shown = k;
    emit("pose");
  };
  emit("open");
  list.scrollTop = 0; // the rows had no place of theirs yet
  return { ...page, list, lines, poses, session, emit, rows, listed, stops, show };
}

test("the list is one stop of the Tab key, on the pose shown, marked as the current one, in either order", (t) => {
  const { rows, listed, stops, show, element } = mounted(t);
  assert.deepEqual([element("poses-panel").hidden, listed(), stops()], [false, [0, 1, 2, 3], [0]]);
  show(2);
  assert.deepEqual([stops(), rows().map((row) => row.getAttribute("aria-current"))], [[2], ["false", "false", "true", "false"]]);
  assert.deepEqual([rows().map((row) => row.className), element("pose-label").textContent], [["", "", "on", ""], "pose 3 / 4 · p2"]);
  element("pose-order").value = "score";
  element("pose-order").onchange!();
  assert.deepEqual([listed(), stops()], [[1, 3, 0, 2], [2]]);
});

test("a row's title is what all the titles begin with alike, then what tells it from the others; its text is the whole title", (t) => {
  const { rows, poses, emit } = mounted(t);
  const parts = () => rows().map((row) => {
    const [title] = row.children.slice(2);
    assert.deepEqual([row.children.map((cell) => cell.className), title.children.map((part) => part.className)],
      [["pose-index", "pose-score", "pose-title"], ["pose-alike", "pose-own"]]);
    return [title.textContent, ...title.children.map((part) => part.textContent)];
  });
  assert.deepEqual(parts(), [0, 1, 2, 3].map((k) => [`p${k}`, "", `p${k}`]));
  poses.browser!.list.poses.forEach((pose, k) => { pose.title = `lig_out model ${k + 1}`; });
  emit("open");
  assert.deepEqual(parts(), [1, 2, 3, 4].map((n) => [`lig_out model ${n}`, "lig_out", ` model ${n}`]));
});

test("the pose shown is brought in sight in the list, no more than needed, and as the list is seen again", (t) => {
  const { list, show, resized, poses, emit, rows } = mounted(t);
  show(1);
  assert.equal(list.scrollTop, 0);
  show(3);
  assert.equal(list.scrollTop, 56);
  show(2);
  assert.equal(list.scrollTop, 56);
  show(0);
  assert.equal(list.scrollTop, 0);
  rows();
  list.scrollTop = 84; // as the panel comes back, the list where it was
  resized();
  assert.equal(list.scrollTop, 0);
  poses.browser = null;
  emit("drop");
  resized();
  assert.deepEqual(rows(), []);
});

test("in the list the focus goes with the pose shown; elsewhere it stays", (t) => {
  const { rows, show, element } = mounted(t);
  show(1);
  assert.equal(Fake.focused, Fake.body);
  rows()[1].focus();
  show(2);
  assert.equal(Fake.focused, rows()[2]);
  element("pose-order").focus();
  show(3);
  assert.equal(Fake.focused, element("pose-order"));
});

test("a row shows its pose; Keep this pose keeps the one shown, greyed while an object holds it", (t) => {
  const { rows, show, element, click, lines, session, emit } = mounted(t);
  click(rows()[2]);
  show(2);
  assert.equal(element("pose-keep").disabled, false);
  click(element("pose-keep"));
  session.objects = [...session.objects, { name: "dock-3", kind: "pose", origin: { kind: "pose", docking: "dock", pose: 2 } }];
  emit("objects");
  assert.equal(element("pose-keep").disabled, true);
  show(1);
  assert.equal(element("pose-keep").disabled, false);
  click(element("pose-frame"));
  assert.deepEqual(lines, ["pose 3", "pose add 3", "frame"]);
});
