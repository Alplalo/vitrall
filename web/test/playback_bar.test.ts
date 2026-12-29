import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { type FetchLike, frameLabel, FrameStream, numberedFrames, timeText } from "../src/core/frames.ts";
import type { Scene } from "../src/core/scene.ts";
import { Playback, type Trajectory } from "../src/session/playback.ts";
import { LABEL_ROOM, mountPlaybackBar } from "../src/ui/playback_bar.ts";

const NATOM = 2;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** What a key pressed on a stand-in did: whether its default was prevented, and whether it went no further. */
interface Pressed { prevented: boolean; stopped: boolean }

/** A stand-in for an element of the page, on a page whose `focus` is the one with the focus. */
class Fake {
  textContent = "";
  value = "";
  max = "";
  hidden = false;
  clientWidth = 0;
  /** What of its text is selected: `select` takes all of it. */
  selected = "";
  children: Fake[] = [];
  readonly own = new Map<string, string>();
  title = "";
  readonly style = { width: "", setProperty: (name: string, value: string) => { this.own.set(name, value); } };
  onclick: (() => void) | null = null;
  onblur: (() => void) | null = null;
  onkeydown: ((e: unknown) => void) | null = null;
  readonly page: { focus: Fake | null };
  constructor(page: { focus: Fake | null }) { this.page = page; }
  setAttribute(): void {}
  replaceChildren(...children: Fake[]): void { this.children = children; }
  select(): void { this.selected = this.value; }
  focus(): void {
    const before = this.page.focus;
    this.page.focus = this;
    if (before !== this) before?.onblur?.();
  }
  press(key: string, repeat = false): Pressed {
    const did = { prevented: false, stopped: false };
    this.onkeydown?.({ key, repeat, preventDefault: () => { did.prevented = true; }, stopPropagation: () => { did.stopped = true; } });
    return did;
  }
}

/** The bar mounted on stand-ins for its elements, following a Playback; `lines` are those its controls dispatch, `typed`
 * those of the frames typed. */
function mounted(t: TestContext) {
  const page: { focus: Fake | null } = { focus: null };
  const ids = ["playback", "play", "frame", "frame-ticks", "frame-go", "frame-label", "frame-number", "speed", "step-back",
    "step-forward"];
  const elements = Object.fromEntries(ids.map((id) => [id, new Fake(page)]));
  elements.playback.hidden = elements["frame-number"].hidden = true;
  const ticks = elements["frame-ticks"];
  let resized = () => {};
  const globals = { document: { getElementById: (id: string) => elements[id], createElement: () => new Fake(page) },
    ResizeObserver: class {
      readonly told: () => void;
      constructor(told: () => void) { this.told = told; }
      observe(element: unknown): void { if (element === ticks) resized = () => this.told(); }
    } };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  const playback = new Playback({ showPositions: () => undefined, capturing: () => null, fps: () => 1000,
    error: (e) => { throw e; } });
  const lines: string[] = [], typed: string[] = [];
  mountPlaybackBar({ playback, dispatch: (line) => { lines.push(line); }, typed: (line) => { typed.push(line); } });
  const label = elements["frame-label"];
  /** The rule takes a width, zero as the bar hides, and the page says it. */
  const resize = (width: number) => {
    ticks.clientWidth = width;
    resized();
  };
  /** The numbers under the slider, and each one's share of the way. */
  const numbers = () => ticks.children.map((el) => Number(el.textContent));
  const shares = () => ticks.children.map((el) => Number(el.own.get("--at")));
  /** Seek frame k, have it drawn, and give the label and its room. */
  const show = async (k: number): Promise<[string, string]> => {
    const seek = playback.seekTo(k);
    for (let i = 0; i < 1000; i++) {
      const frame = playback.takeStaged();
      if (frame) {
        frame.drawn();
        break;
      }
      await tick();
    }
    assert.equal(await seek, k);
    return [label.textContent, label.style.width];
  };
  return { playback, bar: elements.playback, label, slider: elements.frame, go: elements["frame-go"],
    field: elements["frame-number"], page, lines, typed, resize, numbers, shares, show };
}

/** A trajectory of `frames` frames, `step` ps apart. */
function trajectoryOf(frames: number, step: number): Trajectory {
  const fetch: FetchLike = async (url) => {
    const query = new URL(url, "http://localhost").searchParams;
    const start = Number(query.get("start")), m = Math.min(Number(query.get("count")), frames - start);
    const times = Array.from({ length: m }, (_, j) => (start + j) * step).join(",");
    return new Response(new ArrayBuffer(m * NATOM * 12),
      { headers: { "X-Vitrall-Frames": String(m), "X-Vitrall-Times": times } });
  };
  const stream = new FrameStream({ name: "md", atoms: NATOM, frames, time: 0, fetch });
  const scene = { header: { atoms: NATOM, box: null }, positions: new Float32Array(NATOM * 3) } as unknown as Scene;
  return { stream, scene, requested: 0, shown: 0, pending: Promise.resolve(null) };
}

test("the bar shows while a trajectory is open, and only then", (t) => {
  const { playback, bar } = mounted(t);
  assert.equal(bar.hidden, true);
  playback.open(trajectoryOf(10, 1));
  assert.equal(bar.hidden, false);
  playback.close();
  assert.equal(bar.hidden, true);
});

test("the label's room: 32 characters at opening, grown to the longest label shown, never less while it is open", async (t) => {
  const { playback, label, show } = mounted(t);
  assert.equal(LABEL_ROOM, 32);
  playback.open(trajectoryOf(199_000, 10));
  assert.deepEqual([label.textContent, label.style.width], ["frame 1 / 199000 · 0.0 ps", "32ch"]);
  assert.deepEqual(await show(99), ["frame 100 / 199000 · 990.0 ps", "32ch"]);
  const long = "frame 150000 / 199000 · 1499.990 ns";
  assert.deepEqual(await show(149_999), [long, `${long.length}ch`]);
  assert.equal(long.length, 35);
  assert.ok(label.title.startsWith(`${long}\n`), "whole in its title, where the skin cuts it");
  assert.deepEqual(await show(0), ["frame 1 / 199000 · 0.0 ps", "35ch"]); // the slider beside it stays

  // The next trajectory starts at 32 again.
  playback.close();
  playback.open(trajectoryOf(10, 1));
  assert.deepEqual([label.textContent, label.style.width], ["frame 1 / 10 · 0.0 ps", "32ch"]);
  assert.deepEqual(await show(9), ["frame 10 / 10 · 9.0 ps", "32ch"]);
});

test("an optimization opens at its last frame, the slider at the end, each frame labelled with its energy", async (t) => {
  const { playback, label, slider, show } = mounted(t);
  const fetch: FetchLike = async () => new Response(new ArrayBuffer(3 * NATOM * 12),
    { headers: { "X-Vitrall-Frames": "3" } });
  const { scene } = trajectoryOf(3, 1);
  playback.open({ stream: new FrameStream({ name: "opt", atoms: NATOM, frames: 3, fetch }), scene, requested: 2,
    shown: 2, pending: Promise.resolve(null), energies: [-75.9, -76.01, -9767.402351] });
  assert.deepEqual([label.textContent, slider.value, slider.max], ["frame 3 / 3 · -9767.40235 Eh", "2", "2"]);
  assert.equal((await show(0))[0], "frame 1 / 3 · -75.90000 Eh");
  assert.equal(slider.value, "0");
  assert.equal((await show(2))[0], "frame 3 / 3 · -9767.40235 Eh");
  // The last step of a run cut short has no energy, and its label says none.
  playback.close();
  playback.open({ stream: new FrameStream({ name: "cut", atoms: NATOM, frames: 3, fetch }), scene, requested: 2,
    shown: 2, pending: Promise.resolve(null), energies: [-75.9, -76.01, null] });
  assert.equal(label.textContent, "frame 3 / 3");
  assert.equal((await show(1))[0], "frame 2 / 3 · -76.01000 Eh");
  assert.equal((await show(2))[0], "frame 3 / 3");
  // A trajectory opened after it is at its first frame again.
  playback.close();
  playback.open(trajectoryOf(10, 1));
  assert.deepEqual([label.textContent, slider.value, slider.max], ["frame 1 / 10 · 0.0 ps", "0", "9"]);
});

test("while a frame is sought by hand the slider stays where it was put, the label being of the frame shown", async (t) => {
  const { playback, label, slider } = mounted(t);
  const atoms = 2000; // a block is too heavy to be asked for at once
  const refused = new Set<number>();
  const fetch: FetchLike = async (url) => {
    const start = Number(new URL(url, "http://localhost").searchParams.get("start"));
    return refused.has(start) ? new Response("no", { status: 500 }) : new Response(new ArrayBuffer(atoms * 12),
      { headers: { "X-Vitrall-Frames": "1", "X-Vitrall-Times": String(start) } });
  };
  playback.open({ stream: new FrameStream({ name: "md", atoms, frames: 200, time: 0, fetch }), requested: 0, shown: 0,
    scene: { header: { atoms }, positions: new Float32Array(atoms * 3) } as unknown as Scene, pending: Promise.resolve(null) });
  const drag = (k: number) => {
    slider.value = String(k);
    return playback.seekTo(k);
  };
  const drawn = async (seek: Promise<number | null>) => {
    let done = false;
    const end = () => { done = true; };
    seek.then(end, end);
    while (!done) {
      playback.takeStaged()?.drawn();
      await tick();
    }
    return [slider.value, label.textContent];
  };
  const first = drag(10), last = drag(90);
  assert.deepEqual(await drawn(first), ["90", "frame 11 / 200 · 10.0 ps"]);
  assert.deepEqual(await drawn(last), ["90", "frame 91 / 200 · 90.0 ps"]);
  // A frame that fails gives the slider back to the one shown.
  refused.add(150);
  const failed = drag(150);
  failed.catch(() => undefined);
  assert.deepEqual(await drawn(failed), ["90", "frame 91 / 200 · 90.0 ps"]);
  // So does Play, which took over the frame sought, paused before it came.
  const taken = drag(40);
  playback.setPlaying(true);
  assert.equal(slider.value, "40");
  playback.setPlaying(false);
  assert.deepEqual([slider.value, await taken], ["90", null]);
  // Paused with a frame sought meanwhile still on its way, the slider stays at it.
  playback.setPlaying(true);
  const kept = drag(20);
  playback.setPlaying(false);
  assert.equal(slider.value, "20");
  assert.deepEqual(await drawn(kept), ["20", "frame 21 / 200 · 20.0 ps"]);
  playback.close();
});

test("the frames numbered on the rule: the first, then round ones in order, each with its room", () => {
  for (const n of [2, 13, 1500, 200_000]) {
    for (let width = 160; width <= 1100; width += 20) {
      const numbered = numberedFrames(n, width), where = `${n} frames in ${width} px: ${numbered}`;
      const x = numbered.map((k) => ((k - 1) / (n - 1)) * width);
      assert.equal(numbered[0], 1, where);
      assert.ok(numbered.length >= 2 && numbered.at(-1)! <= n, where);
      // The multiples of one round step, none left out but near the first.
      const step = numbered.length > 2 ? numbered[2] - numbered[1] : numbered[1];
      assert.match(String(step), /^[125]0*$/, where);
      numbered.slice(1).forEach((k, i) => assert.equal(k, numbered[1] + i * step, where));
      assert.equal(numbered[1] % step, 0, where);
      assert.ok(numbered.at(-1)! + step > n, where);
      x.slice(1).forEach((at, i) => assert.ok(at - x[i] >= (i === 0 ? 48 : 64) - 1e-6, where));
    }
  }
  assert.deepEqual(numberedFrames(2, 160), [1, 2]);
  assert.deepEqual(numberedFrames(13, 160), [1, 5, 10]);
  assert.deepEqual(numberedFrames(13, 480), [1, 4, 6, 8, 10, 12]); // the 2, at 40 px, would touch the 1
  assert.deepEqual(numberedFrames(1500, 440), [1, 500, 1000, 1500]);
  assert.deepEqual(numberedFrames(200_000, 300), [1, 50_000, 100_000, 150_000, 200_000]);
  // A single frame, and a rule not shown yet.
  assert.deepEqual([numberedFrames(1, 500), numberedFrames(1500, 0)], [[1], [1]]);
});

test("the numbers are made as the run opens and again as the rule's width changes, each at its share of the way", (t) => {
  const { playback, resize, numbers, shares } = mounted(t);
  resize(0); // told as it is first observed, the bar hidden
  assert.deepEqual(numbers(), []);
  playback.open(trajectoryOf(1500, 2));
  resize(440); // the bar shows
  assert.deepEqual(numbers(), [1, 500, 1000, 1500]);
  assert.deepEqual(shares(), [0, 499 / 1499, 999 / 1499, 1]);
  resize(800);
  assert.deepEqual(numbers(), [1, 200, 400, 600, 800, 1000, 1200, 1400]);
  resize(440);
  assert.deepEqual(numbers(), [1, 500, 1000, 1500]);
  // The mark's middle goes 10 px less than the rule: over 480, every 200 frames would be 62.7 px apart.
  resize(480);
  assert.deepEqual(numbers(), [1, 500, 1000, 1500]);
  resize(490);
  assert.deepEqual(numbers(), [1, 200, 400, 600, 800, 1000, 1200, 1400]);
  for (let width = 170; width <= 1100; width += 7) {
    resize(width);
    const x = shares().map((at) => at * (width - 10));
    assert.ok(x.slice(2).every((at, k) => at - x[k + 1] >= 64 - 1e-6), `${width}: ${x}`);
  }
  resize(440);
  // A short run opened after it, the rule as wide: nothing tells of its width.
  playback.close();
  playback.open(trajectoryOf(12, 2));
  assert.deepEqual(numbers(), [1, 4, 6, 8, 10, 12]);
  assert.equal(shares()[1], 3 / 11);
  // Closed and hidden before the next: made for the width it had.
  playback.close();
  resize(0);
  playback.open(trajectoryOf(1, 2));
  assert.deepEqual([numbers(), shares()], [[1], [0]]);
});

test("the label pressed is a field as wide, the frame shown in it, all of it selected and focused", async (t) => {
  const { playback, label, slider, go, field, page, lines, show } = mounted(t);
  playback.open(trajectoryOf(199_000, 10));
  assert.deepEqual([go.hidden, field.hidden], [false, true]);
  await show(149_999);
  go.onclick!();
  assert.deepEqual([go.hidden, field.hidden, field.value, field.selected], [true, false, "150000", "150000"]);
  assert.equal(page.focus, field);
  assert.deepEqual([field.style.width, label.style.width], ["35ch", "35ch"]);
  assert.deepEqual([slider.value, lines], ["149999", []]);
  // Any other key is the field's.
  assert.deepEqual(field.press("7"), { prevented: false, stopped: false });
  assert.equal(field.hidden, false);
});

test("Enter goes to what is typed, no frame too; Escape and the focus gone elsewhere leave all as it was", (t) => {
  const { playback, label, slider, go, field, page, lines, typed } = mounted(t);
  playback.open(trajectoryOf(1500, 2));
  const back = () => [go.hidden, field.hidden, page.focus === go, label.textContent, slider.value];
  const as = [false, true, true, "frame 1 / 1500 · 0.0 ps", "0"];
  for (const frame of ["900", "1501", "x", ""]) {
    go.onclick!();
    field.value = frame;
    assert.deepEqual(field.press("Enter"), { prevented: true, stopped: true });
    // Apart from the lines of the bar's controls, which the view never refuses: this one may be.
    assert.deepEqual([typed.at(-1), lines], [`frame ${frame}`, []]);
    assert.deepEqual(back(), as);
  }
  typed.length = 0;
  go.onclick!();
  field.value = "77";
  assert.deepEqual(field.press("Escape"), { prevented: true, stopped: true });
  assert.deepEqual([back(), typed], [as, []]);
  go.onclick!();
  assert.equal(field.value, "1"); // not what was typed and left
  field.value = "77";
  slider.focus();
  assert.deepEqual([back(), typed, page.focus], [[false, true, false, ...as.slice(3)], [], slider]);
});

test("Escape held down in the field goes no further once it is closed; pressed on the label, it is the page's", (t) => {
  const { playback, go, field, page } = mounted(t);
  playback.open(trajectoryOf(1500, 2));
  go.onclick!();
  assert.equal(field.press("Escape").stopped, true);
  assert.equal(page.focus, go); // where the key held down goes from here
  assert.deepEqual(go.press("Escape", true), { prevented: false, stopped: true });
  assert.deepEqual(go.press("Escape"), { prevented: false, stopped: false });
});

test("Enter held down neither goes at once from the label pressed nor presses it again", (t) => {
  const { playback, go, field, typed } = mounted(t);
  playback.open(trajectoryOf(1500, 2));
  assert.equal(go.press("Enter").prevented, false);
  go.onclick!();
  assert.deepEqual(field.press("Enter", true), { prevented: true, stopped: true });
  assert.deepEqual([field.hidden, typed], [false, []]);
  field.press("Enter");
  assert.deepEqual([field.hidden, typed], [true, ["frame 1"]]);
  assert.equal(go.press("Enter", true).prevented, true);
});

test("a run closed, or another opened, while the field shows puts the label back", (t) => {
  const { playback, label, go, field, lines } = mounted(t);
  playback.open(trajectoryOf(1500, 2));
  go.onclick!();
  playback.close();
  assert.deepEqual([go.hidden, field.hidden], [false, true]);
  playback.open(trajectoryOf(1500, 2));
  go.onclick!();
  playback.open(trajectoryOf(12, 2));
  assert.deepEqual([go.hidden, field.hidden, label.textContent, lines], [false, true, "frame 1 / 12 · 0.0 ps", []]);
});

test("a time is said in ps, and from 1000 ps on in ns", () => {
  assert.deepEqual([0, 12.34, 990, 999.9].map(timeText), ["0.0 ps", "12.3 ps", "990.0 ps", "999.9 ps"]);
  assert.deepEqual([1000, 2800, 1_499_990].map(timeText), ["1.000 ns", "2.800 ns", "1499.990 ns"]);
  assert.deepEqual([-500, -1000].map(timeText), ["-500.0 ps", "-1.000 ns"]);
});

test("the frame label reads frame K / N · TIME", () => {
  assert.equal(frameLabel(0, 12, 0), "frame 1 / 12 · 0.0 ps");
  assert.equal(frameLabel(11, 12, 110), "frame 12 / 12 · 110.0 ps");
  assert.equal(frameLabel(4, 300, 12.34), "frame 5 / 300 · 12.3 ps");
  assert.equal(frameLabel(1400, 1500, 2800), "frame 1401 / 1500 · 2.800 ns");
});

test("the frame label of a file without times is the frame's number alone", () => {
  assert.equal(frameLabel(0, 12, null), "frame 1 / 12");
  assert.equal(frameLabel(4, 300, null), "frame 5 / 300");
});

test("the frame label of an optimization's step names its energy, with five decimals, where a time would be", () => {
  assert.equal(frameLabel(2, 20, null, -9767.402351), "frame 3 / 20 · -9767.40235 Eh");
  assert.equal(frameLabel(0, 2, null, -76), "frame 1 / 2 · -76.00000 Eh");
  assert.equal(frameLabel(0, 2, null, 0), "frame 1 / 2 · 0.00000 Eh");
  assert.equal(frameLabel(0, 2, 10, -76), "frame 1 / 2 · 10.0 ps");
});

/** The declarations of the skin's rule for this selector alone. */
function rule(selector: string): string {
  const css = readFileSync(new URL("../static/skins/taller/skin.css", import.meta.url), "utf8");
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
}

test("the skin leaves the label's width, and the field's, to the bar; past the slider's 200 px it cuts them alike", () => {
  for (const selector of ["#frame-label", "#frame-go", "#frame-number"]) assert.doesNotMatch(rule(selector), /[\s;]width:/);
  assert.match(rule("#frame-rail"), /flex: 1; min-width: 200px;/);
  for (const selector of ["#frame-go", "#frame-number"]) assert.match(rule(selector), /flex: 0 1 auto; min-width: 0;/);
  assert.match(rule("#frame-label"), /max-width: 100%; overflow: hidden; text-overflow: ellipsis;/);
  // As wide with the same room: the same font, padding and border.
  for (const said of ["font-family: var(--font-mono)", "font-size: var(--fs-sm)"]) {
    assert.ok(rule("#frame-label").includes(said) && rule("#frame-number").includes(said), said);
  }
  assert.match(rule("#frame-go"), /padding: 0 4px;/);
  assert.match(rule("#frame-number"), /box-sizing: content-box;[\s\S]*padding: 0 4px;/);
});

test("the skin's slider is a 2px line with a plain mark of 10 x 16 px, alike in Chromium and in Firefox", () => {
  assert.match(rule("#frame-rail"), /--mark: 10px;/);
  assert.match(rule("#frame"), /appearance: none;/);
  for (const track of ["#frame::-webkit-slider-runnable-track", "#frame::-moz-range-track"]) {
    assert.match(rule(track), /height: 2px; background: var\(--text\);/, track);
  }
  for (const mark of ["#frame::-webkit-slider-thumb", "#frame::-moz-range-thumb"]) {
    for (const said of ["width: var(--mark);", "height: 16px;", "border: 0;", "border-radius: 0;", "background: var(--text);"]) {
      assert.ok(rule(mark).includes(said), `${mark} { ${said} }`);
    }
  }
  // The numbers stand on its mark, and leave the pointer to it.
  assert.match(rule("#frame-ticks"), /pointer-events: none; color: var\(--text-2\);/);
  assert.match(rule("#frame-ticks span"), /left: calc\(var\(--mark\) \/ 2 \+ \(100% - var\(--mark\)\) \* var\(--at\)\);/);
  assert.match(rule("#frame-ticks span:first-child"), /left: 0; translate: none;/);
});
