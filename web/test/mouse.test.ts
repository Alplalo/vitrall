// The mouse on the view (ui/mouse.ts): the canvas's class `turning`, which the skin's closed hand is on, from the 4 pixels
// that make a press a drag until it is over; and the lines a click sends.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import type { Session } from "../src/session/session.ts";
import { mountMouse } from "../src/ui/mouse.ts";
import { fakePage } from "./fake_page.ts";

type Handler = "onpointerdown" | "onpointermove" | "onpointerup" | "onpointercancel";

/** The view's canvas with the mouse on it, `atom` what a click picks; the class it has, and the lines sent. */
function mouse(t: TestContext, atom: number | null = 7) {
  const canvas = fakePage(t, ["view"]).element("view"), camera = new Camera(), lines: string[] = [];
  canvas.clientHeight = 400;
  mountMouse({ canvas: canvas as unknown as HTMLCanvasElement, camera, session: { picked: null } as unknown as Session,
    pickAt: () => atom, dispatch: (line) => { lines.push(line); } });
  const send = (handler: Handler, x: number, y: number, more: Partial<PointerEvent> = {}) => {
    (canvas as unknown as Record<Handler, (e: unknown) => void>)[handler]({ button: 0, shiftKey: false, pointerId: 1,
      clientX: x, clientY: y, ...more });
    return canvas.className;
  };
  return { send, camera, lines };
}

test("a press alone leaves the pointer as it is; 4 pixels on, turning or panning, it is `turning` until released", (t) => {
  const { send, camera, lines } = mouse(t);
  for (const more of [{}, { shiftKey: true }, { button: 1 }, { button: 2 }]) {
    const { moves } = camera;
    assert.deepEqual([send("onpointerdown", 100, 100, more), send("onpointermove", 103, 100, more),
      send("onpointermove", 104, 100, more), send("onpointermove", 100, 100, more), send("onpointerup", 100, 100, more)],
    ["", "", "turning", "turning", ""]); // come back to where it was pressed, it is a drag still
    assert.ok(camera.moves > moves);
  }
  assert.deepEqual(lines, []);
  assert.equal(send("onpointermove", 300, 300), ""); // no press
});

test("a drag cancelled is over: the class goes, and what the pointer does next turns nothing", (t) => {
  const { send, camera, lines } = mouse(t);
  send("onpointerdown", 100, 100);
  assert.equal(send("onpointermove", 140, 130), "turning");
  assert.equal(send("onpointercancel", 140, 130), "");
  const { moves } = camera;
  assert.equal(send("onpointermove", 200, 200), "");
  assert.equal(camera.moves, moves);
  assert.deepEqual(lines, []);
});

test("a click, less than 4 pixels from its press, sends its line; with Shift, a toggle, or none on nothing", (t) => {
  const click = (atom: number | null, more: Partial<PointerEvent> = {}, by = 3) => {
    const { send, lines } = mouse(t, atom);
    send("onpointerdown", 100, 100, more);
    send("onpointerup", 100 + by, 100, more);
    return lines;
  };
  assert.deepEqual(click(7), ["pick 7"]);
  assert.deepEqual(click(7, { shiftKey: true }), ["pick 7 toggle"]);
  assert.deepEqual(click(null), ["pick none"]);
  assert.deepEqual(click(null, { shiftKey: true }), []);
  assert.deepEqual(click(7, {}, 4), []);
  assert.deepEqual(click(7, { button: 2 }), []);
});
