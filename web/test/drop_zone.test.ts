import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { dragsFiles, type DropData, droppedFiles, FOLDERS, mountDropZone } from "../src/ui/drop_zone.ts";

const a = new File(["a"], "a.pdb"), b = new File(["bb"], "b.cif");

/** A drop's data with these files; `folders` of them, the first ones, are folders. */
function data(files: File[], folders = 0): DropData {
  return { files, items: files.map((_, i) => ({ kind: "file",
    webkitGetAsEntry: () => ({ isDirectory: i < folders }) as FileSystemEntry })) };
}

test("a drag is of files when its types say so, whatever else it brings", () => {
  assert.equal(dragsFiles(["Files"]), true);
  assert.equal(dragsFiles(["text/uri-list", "text/html", "Files"]), true);
  for (const types of [[], ["text/plain"], ["text/uri-list", "text/html"], null, undefined]) {
    assert.equal(dragsFiles(types), false);
  }
});

test("the files of a drop come in their order; with a folder among them, none does", () => {
  assert.deepEqual(droppedFiles(data([b, a])), [b, a]);
  assert.deepEqual(droppedFiles(data([])), []);
  assert.equal(droppedFiles(data([a, b], 1)), null);
  // A file with no entry (a synthetic drag's) is a file; an item that is text is none.
  assert.deepEqual(droppedFiles({ files: [a], items: [{ kind: "string", webkitGetAsEntry: () => null },
    { kind: "file", webkitGetAsEntry: () => null }] }), [a]);
});

/** The zone mounted on a page of the few elements it uses: their fields, the files taken, and a drag event sent. The
 * view is there and can take files, unless the page is `starting`. */
function page(t: TestContext, starting = false) {
  const line = { textContent: "" };
  const elements: Record<string, any> = {
    "drop-veil": { hidden: true, querySelector: () => line },
    status: { textContent: "as it was" },
    "open-file-input": { files: [], value: "", clicks: 0, click() { this.clicks++; } },
  };
  const globals = globalThis as Record<string, unknown>;
  const before = [globals.window, globals.document];
  const window = new EventTarget();
  globals.window = window;
  globals.document = { getElementById: (id: string) => elements[id] };
  t.after(() => { [globals.window, globals.document] = before; });
  const taken: File[][] = [];
  let objects = "lyso";
  /** Once the files taken are in: at once, unless a test sets it. */
  const taking = { ended: Promise.resolve() };
  /** What was opened so far, and by each files taken, as they were given. */
  const opened = { now: 0, since: [] as number[] };
  const zone = mountDropZone();
  const connect = () => zone.connect({ what: () => `Drop to add beside ${objects}`, opened: () => opened.now,
    take: (files, since) => {
      taken.push([...files]);
      opened.since.push(since);
      return taking.ended;
    } });
  if (!starting) {
    connect();
    zone.ready();
  }
  /** Send a drag event; returns whether it was prevented, and the drop effect it was given. */
  const drag = (type: string, types: string[], files: DropData = data([]), relatedTarget: unknown = null) => {
    const dataTransfer = { types, ...files, dropEffect: "none" };
    const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer, relatedTarget });
    window.dispatchEvent(event);
    return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect };
  };
  return { elements, line, taken, taking, opened, zone, connect, drag, veil: elements["drop-veil"],
    show: (name: string) => { objects = name; } };
}

/** Once what waits on settled promises has run. */
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve); });

test("a drag of files shows the veil, its line read as it enters, until it leaves the window", (t) => {
  const { drag, veil, line, show } = page(t);
  assert.equal(drag("dragenter", ["Files"]).prevented, true);
  assert.equal(veil.hidden, false);
  assert.equal(line.textContent, "Drop to add beside lyso");
  assert.deepEqual(drag("dragover", ["Files"]), { prevented: true, effect: "copy" });
  // From one element to another, it is still over the window.
  drag("dragleave", ["Files"], data([]), {});
  assert.equal(veil.hidden, false);
  drag("dragleave", ["Files"]);
  assert.equal(veil.hidden, true);
  show("cage");
  drag("dragenter", ["Files"]);
  assert.equal(line.textContent, "Drop to add beside cage");
  drag("dragend", ["Files"]);
  assert.equal(veil.hidden, true);
});

test("any other drag passes untouched", (t) => {
  const { drag, veil, taken } = page(t);
  for (const type of ["dragenter", "dragover", "drop"]) {
    assert.deepEqual(drag(type, ["text/plain"]), { prevented: false, effect: "none" });
    assert.equal(veil.hidden, true);
  }
  assert.deepEqual(taken, []);
});

test("a drop gives its files; a folder is refused on the status line; a drop of no file does nothing", async (t) => {
  const { drag, veil, elements, taken } = page(t);
  drag("dragenter", ["Files"]);
  assert.equal(drag("drop", ["Files"], data([])).prevented, true);
  assert.equal(veil.hidden, true);
  await settled();
  assert.deepEqual([taken, elements.status.textContent], [[], "as it was"]);
  drag("drop", ["Files"], data([a, b], 1));
  await settled();
  assert.deepEqual([taken, elements.status.textContent], [[], FOLDERS]);
  assert.equal(FOLDERS, "folders cannot be dropped: drop their files");
  drag("drop", ["Files"], data([a, b]));
  assert.deepEqual(taken, [[a, b]]);
});

test("a folder dropped while files are being taken is refused once they are in: the last drop has the last word", async (t) => {
  const { drag, elements, taken, taking } = page(t);
  const { status } = elements;
  let end: () => void = () => undefined;
  taking.ended = new Promise<void>((resolve) => { end = resolve; }).then(() => { status.textContent = "a is in"; });
  drag("drop", ["Files"], data([a]));
  drag("drop", ["Files"], data([b], 1));
  await settled();
  assert.equal(status.textContent, "as it was");
  end();
  await settled();
  assert.equal(status.textContent, FOLDERS);
  assert.deepEqual(taken, [[a]]);
});

test("files given while the page starts wait for the view, then are taken in order", (t) => {
  const { drag, elements, veil, line, taken, opened, zone, connect } = page(t, true);
  const input = elements["open-file-input"];
  assert.equal(drag("dragenter", ["Files"]).prevented, true);
  assert.equal(line.textContent, "Drop to open");
  assert.deepEqual(drag("dragover", ["Files"]), { prevented: true, effect: "copy" });
  assert.equal(drag("drop", ["Files"], data([a])).prevented, true);
  assert.equal(veil.hidden, true);
  assert.equal(drag("drop", ["text/plain"]).prevented, false);
  connect(); // the view is there, its first scene still loading
  opened.now = 1; // another one is asked for
  Object.assign(input, { files: [b], value: "C:\\fakepath\\b.cif" });
  input.onchange();
  drag("dragenter", ["Files"]);
  assert.equal(line.textContent, "Drop to open");
  drag("drop", ["Files"], data([]));
  assert.deepEqual(taken, []);
  opened.now = 2;
  zone.ready();
  assert.deepEqual(taken, [[a], [b]]);
  drag("dragenter", ["Files"]);
  assert.equal(line.textContent, "Drop to add beside lyso");
  drag("drop", ["Files"], data([b, a]));
  assert.deepEqual(taken, [[a], [b], [b, a]]);
  assert.deepEqual(opened.since, [0, 1, 2], "each with what was opened as it was given");
});

test("a folder dropped while the page starts is refused once the view can take files, in its turn", async (t) => {
  const { drag, elements, taken, taking, zone, connect } = page(t, true);
  const { status } = elements;
  drag("drop", ["Files"], data([a]));
  drag("drop", ["Files"], data([b], 1));
  connect();
  await settled();
  assert.deepEqual([taken, status.textContent], [[], "as it was"]);
  taking.ended = Promise.resolve().then(() => { status.textContent = "a is in"; });
  zone.ready();
  await settled();
  assert.deepEqual([taken, status.textContent], [[[a]], FOLDERS]);
});

test("choose() and Ctrl+O open the field, and what is chosen is taken, the same file again too", (t) => {
  const { elements, taken, zone } = page(t), input = elements["open-file-input"];
  zone.choose(); // File > Open…, + Add > A file…
  zone.choose();
  assert.equal(input.clicks, 2);
  const none = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, repeat: false };
  for (const [key, more, clicks, prevented] of [["o", { ctrlKey: true }, 3, true], ["O", { metaKey: true }, 4, true],
    ["o", { ctrlKey: true, repeat: true }, 4, true], ["o", {}, 4, false], ["o", { ctrlKey: true, shiftKey: true }, 4, false],
    ["p", { ctrlKey: true }, 4, false]] as const) {
    const event = Object.assign(new Event("keydown", { cancelable: true }), { ...none, key, ...more });
    window.dispatchEvent(event);
    assert.deepEqual([input.clicks, event.defaultPrevented], [clicks, prevented], `${key} ${JSON.stringify(more)}`);
  }
  for (let i = 0; i < 2; i++) {
    Object.assign(input, { files: [a], value: "C:\\fakepath\\a.pdb" });
    input.onchange();
    assert.equal(input.value, "");
  }
  assert.deepEqual(taken, [[a], [a]]);
  input.files = [];
  input.onchange();
  assert.equal(taken.length, 2);
});
