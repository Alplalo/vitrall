// The mouse on the canvas: left drag turns, right or middle drag (or shift) pans, the wheel zooms; a left click (no
// drag) on an atom dispatches `pick N` (it picks and selects at the level), on empty space `pick none`; a Shift+click
// on an atom dispatches `pick N toggle`. Escape clears the pick only. While a drag turns or pans, the canvas has the
// class `turning`: the skin's pointer is then a closed hand, else an arrow whose tip is where a click picks.
import type { Camera } from "../core/camera.ts";
import type { Session } from "../session/session.ts";

export interface MouseOptions {
  readonly canvas: HTMLCanvasElement;
  readonly camera: Camera;
  /** The pick, which Escape clears. */
  readonly session: Session;
  /** The atom at (x, y), CSS pixels from the top-left of the canvas, of CSS size width × height, or null. */
  readonly pickAt: (x: number, y: number, width: number, height: number) => number | null;
  /** Run a command line, as the panel does. */
  readonly dispatch: (line: string) => void;
}

/** Wire the canvas's pointer handlers, its wheel and context menu, and the Escape key. */
export function mountMouse({ canvas, camera, session, pickAt, dispatch }: MouseOptions): void {
  let drag: { x: number; y: number; pan: boolean } | null = null;
  /** Where a press went down, whether the left button's and whether with shift, until it has gone 4 CSS pixels: the left's
   * released before that is a click. */
  let press: { x: number; y: number; left: boolean; shift: boolean } | null = null;
  /** The press is over: released, or cancelled by the browser. */
  const end = () => {
    drag = press = null;
    canvas.classList.toggle("turning", false);
  };
  canvas.oncontextmenu = (e) => e.preventDefault();
  canvas.onpointerdown = (e) => {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // a synthetic event (as `vitrall check` dispatches) has no active pointer to capture
    }
    drag = { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey };
    press = { x: e.clientX, y: e.clientY, left: e.button === 0, shift: e.shiftKey };
  };
  canvas.onpointermove = (e) => {
    // Once the pointer has gone 4 CSS pixels from the press, it is a drag, even if it comes back: it is shown as one.
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= 4) {
      press = null;
      canvas.classList.toggle("turning", true);
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (drag.pan) camera.pan(dx, dy, canvas.clientHeight);
    else camera.orbit(dx, dy, canvas.clientHeight);
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  canvas.onpointerup = (e) => {
    const down = press;
    end();
    if (!down?.left || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 4) return;
    const rect = canvas.getBoundingClientRect();
    const atom = pickAt(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    if (atom !== null) dispatch(down.shift ? `pick ${atom} toggle` : `pick ${atom}`);
    else if (!down.shift) dispatch("pick none");
  };
  canvas.onpointercancel = end;
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || session.picked === null) return;
    const focus = document.activeElement;
    if (focus instanceof HTMLSelectElement || focus instanceof HTMLTextAreaElement
      || (focus instanceof HTMLInputElement && (focus.type === "text" || focus.type === "number"))) return;
    session.setPick(null);
  });
  canvas.onwheel = (e) => {
    e.preventDefault();
    camera.zoom(Math.exp(e.deltaY * 0.0015));
  };
}
