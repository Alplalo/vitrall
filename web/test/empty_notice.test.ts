import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { mountEmptyNotice, noticeShows } from "../src/ui/empty_notice.ts";

test("the notice shows once the view is up, with nothing open and nothing being opened", () => {
  assert.equal(noticeShows({ up: true, objects: 0, openings: 0 }), true);
  assert.equal(noticeShows({ up: false, objects: 0, openings: 0 }), false);
  assert.equal(noticeShows({ up: true, objects: 1, openings: 0 }), false);
  assert.equal(noticeShows({ up: true, objects: 0, openings: 1 }), false);
  assert.equal(noticeShows({ up: true, objects: 2, openings: 1 }), false);
});

/** The notice mounted on a page of the few elements it uses, with a session of these objects. */
function page(t: TestContext) {
  const button: { onclick: (() => void) | null } = { onclick: null };
  const form: { onsubmit: ((e: { preventDefault: () => void }) => void) | null } = { onsubmit: null };
  const notice = { hidden: true, querySelector: (what: string) => (what === "form" ? form : button) };
  const status = { textContent: "starting…" };
  const openFile = { clicks: 0, click() { this.clicks++; } };
  const code = { value: "", focused: 0, focus() { this.focused++; } };
  const elements: Record<string, unknown> = { "empty-notice": notice, status, "open-file-input": openFile, "empty-code": code };
  const globals = globalThis as Record<string, unknown>;
  const before = globals.document;
  globals.document = { getElementById: (id: string) => elements[id] };
  t.after(() => { globals.document = before; });
  const objects: string[] = [];
  let changed: () => void = () => undefined;
  const session = { objects, on: (_event: string, listener: () => void) => {
    changed = listener;
    return () => undefined;
  } };
  const lines: string[] = [];
  const empty = mountEmptyNotice(session as unknown as Parameters<typeof mountEmptyNotice>[0], (line) => { lines.push(line); });
  /** Submit the form with this typed, as Open or Enter does; whether the page was kept from going elsewhere. */
  const submit = (typed: string) => {
    let kept = false;
    code.value = typed;
    form.onsubmit?.({ preventDefault: () => { kept = true; } });
    return kept;
  };
  return { button, notice, status, openFile, code, lines, submit, empty, install: (name: string) => {
    objects.splice(0, objects.length, name);
    changed();
  } };
}

/** A load that ends when told to. */
function pending() {
  let end: () => void = () => undefined, fail: (e: Error) => void = () => undefined;
  const load = new Promise<void>((resolve, reject) => { [end, fail] = [resolve, reject]; });
  return { load, end: () => end(), fail: (e: Error) => fail(e) };
}

/** Once what waits on settled promises has run. */
const settled = () => new Promise<void>((resolve) => { setImmediate(resolve); });

test("it shows as the view starts with nothing open, in place of the status line's starting…", (t) => {
  const { notice, status, empty } = page(t);
  assert.deepEqual([notice.hidden, status.textContent], [true, "starting…"]);
  empty.start();
  assert.deepEqual([notice.hidden, status.textContent], [false, "nothing is open"]);
});

test("with a scene open as the view starts, it does not show and the status line stays", (t) => {
  const { notice, status, empty, install } = page(t);
  install("lyso");
  empty.start();
  assert.deepEqual([notice.hidden, status.textContent], [true, "starting…"]);
});

test("not started, it never shows", async (t) => {
  const { notice, status, empty } = page(t);
  const { load, end } = pending();
  assert.equal(empty.during(load), load);
  end();
  await settled();
  assert.deepEqual([notice.hidden, status.textContent], [true, "starting…"]);
});

test("it goes as an opening starts, and stays away once something is open", async (t) => {
  const { notice, empty, install } = page(t);
  empty.start();
  const { load, end } = pending();
  empty.during(load);
  assert.equal(notice.hidden, true);
  install("lyso");
  assert.equal(notice.hidden, true);
  end();
  await settled();
  assert.equal(notice.hidden, true);
});

test("it comes back once every opening has failed, and an error on the status line stays", async (t) => {
  const { notice, status, empty } = page(t);
  empty.start();
  const one = pending(), two = pending();
  empty.during(one.load).catch(() => { status.textContent = "Error: one failed"; });
  empty.during(two.load).catch(() => { status.textContent = "Error: two failed"; });
  one.fail(new Error("one"));
  await settled();
  assert.equal(notice.hidden, true, "the second is still under way");
  two.fail(new Error("two"));
  await settled();
  assert.deepEqual([notice.hidden, status.textContent], [false, "Error: two failed"]);
});

test("a first scene that failed leaves its error as the notice shows", (t) => {
  const { notice, status, empty } = page(t);
  status.textContent = "Error: /api/scene/bad: 500";
  empty.start();
  assert.deepEqual([notice.hidden, status.textContent], [false, "Error: /api/scene/bad: 500"]);
});

test("its first button opens the page's file chooser", (t) => {
  const { button, openFile, lines } = page(t);
  button.onclick?.();
  assert.deepEqual([openFile.clicks, lines], [1, []]);
});

test("its form opens what was typed, whatever it is; with nothing typed the focus goes to the field", (t) => {
  const { code, lines, submit } = page(t);
  for (const typed of ["4hhb", " no such  thing "]) assert.equal(submit(typed), true);
  assert.deepEqual([lines, code.focused], [["open 4hhb", "open no such  thing"], 0]);
  for (const typed of ["", "  "]) assert.equal(submit(typed), true);
  assert.deepEqual([lines.length, code.focused], [2, 2]);
});

test("index.html: the notice's window is drawn in the text's colour; its form has the file's button, the field and Open", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const notice = /<div id="empty-notice" hidden>([\s\S]*?)<div id="palette"/.exec(html)?.[1] ?? "";
  assert.match(notice, /aria-hidden="true">\s*<svg [^>]*>(<g fill="none" stroke="currentColor"[^>]*>(<path [^>]*\/>)+<\/g>)+<\/svg>/);
  assert.doesNotMatch(notice, /#[0-9a-f]{3,8}\b/i);
  assert.match(notice, /<h2>Nothing is open yet<\/h2>\s*<p>Drop a file anywhere on this page, open one from your disk, or type a PDB code\.<\/p>/);
  const form = /<form>([\s\S]*?)<\/form>/.exec(notice)?.[1] ?? "";
  assert.deepEqual([...form.matchAll(/<(button type="\w+"|input id="[\w-]+")/g)].map((m) => m[1]),
    ['button type="button"', 'input id="empty-code"', 'button type="submit"']);
  assert.match(form, /class="primary"[^>]*>Open file…<\/button>[\s\S]*>Open<\/button>/);
  assert.match(form, /<input id="empty-code" [^>]*placeholder="PDB code"/);
});
