// Report key: layout_fit, checked by tools/gate_checks/fit.py.
// Every skin fits the page at the check's window size. In each skin (taller, the one skin; applied with
// `ui skin NAME`, typed in the console, its stylesheets loaded and the layout settled): with a
// long count showing (`select water` on the membrane), the width the target's block
// (#selbar: its strip, its field, its buttons) needs and the one it has.
// It runs after the bar step (which leaves the membrane open, nothing selected) and before the light step: it ends on
// the skin it found (even when a measure fails), with the layout, the dock, the view, the canvas and the targets as
// they were, the selection cleared (`pick none`), and the console's input, the selection field and the status line as
// they were.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";

/** The skins measured: the one skin, taller. */
const SKINS = ["taller"] as const;
/** The scene the long count is selected on, and the selection. */
const SCENE = "membrane";
const LONG_SELECTION = "water";
/** The most frames waited for a skin's stylesheets, a layout, a selection, or for the layout to settle. */
const WAIT_FRAMES = 600;
/** Frames in a row the measures must stay the same for the layout to count as settled. */
const STEADY_FRAMES = 5;

/** One skin's measures: the target's widths with a long count showing. */
export interface SkinFit {
  selbar_scroll: number;
  selbar_client: number;
}

export type LayoutFit = Record<string, SkinFit>;

/** The skin's stylesheet path, as ui/skins.ts links it. */
function skinPath(name: string): string {
  return `/skins/${name}/skin.css`;
}

/** The skin whose tokens the page has loaded: the root's --skin-name without its quotes, or null. */
function tokensSkin(): string | null {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--skin-name").trim();
  return value.replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

/** Whether both stylesheets of the skin `name` have loaded: its tokens in effect, its rules' sheet the one linked. */
function skinLoaded(name: string): boolean {
  if (tokensSkin() !== name) return false;
  const sheet = $<HTMLLinkElement>("skin").sheet;
  if (!sheet || !sheet.href) return false;
  return new URL(sheet.href).pathname === skinPath(name);
}

/** The target's widths, now: all of it shows when the scroll width is the client width. */
function measureTarget(): SkinFit {
  const parts = ["selbar", "target", "select-target"].map((id) => $(id));
  const group = document.querySelector<HTMLElement>("#selbar .selbar-group")!;
  // The strip's name is cut on purpose (its title says it whole): the strip itself must not run over.
  const over = Math.max(parts[0].scrollWidth - parts[0].clientWidth, parts[1].scrollWidth - parts[1].clientWidth,
    group.lastElementChild!.getBoundingClientRect().right - group.getBoundingClientRect().right);
  return { selbar_scroll: parts[0].clientWidth + Math.max(0, over), selbar_client: parts[0].clientWidth };
}

/** Wait, frame by frame, until `ready` holds; `what` names the wait in the error after WAIT_FRAMES. */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; !ready(); i++) {
    if (i >= WAIT_FRAMES) throw new Error(`${what} after ${WAIT_FRAMES} frames`);
    await nextFrames(1);
  }
}

/** Wait for the fonts, then until `measure` gives the same for STEADY_FRAMES frames in a row; return it then. */
async function settled<T>(measure: () => T, what: string): Promise<T> {
  await document.fonts.ready;
  let last = JSON.stringify(measure());
  for (let i = 0, steady = 0; steady < STEADY_FRAMES; i++) {
    if (i >= WAIT_FRAMES) throw new Error(`${what}: the layout not settled after ${WAIT_FRAMES} frames`);
    await nextFrames(1);
    const now = JSON.stringify(measure());
    steady = now === last ? steady + 1 : 0;
    last = now;
  }
  return measure();
}

/** Type a line in the console and send it, as a person would; the input put back as it was. */
async function typeLine(ctx: CheckCtx, line: string): Promise<void> {
  const input = $<HTMLInputElement>("console-input");
  const before = input.value;
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  input.value = before;
  input.blur();
  await nextFrames(1);
  ctx.step(line);
}

/** Apply the skin `name` with `ui skin NAME`, wait for its stylesheets and fonts, then for the layout to settle. */
async function applySkin(ctx: CheckCtx, name: string): Promise<SkinFit> {
  await typeLine(ctx, `ui skin ${name}`);
  await until(() => skinLoaded(name), `ui skin ${name}: its stylesheets not loaded`);
  return settled(measureTarget, `ui skin ${name}`);
}

/** With the long count showing (`select water`), the target's widths once the layout has settled; the selection cleared. */
async function targetFit(ctx: CheckCtx, name: string): Promise<SkinFit> {
  const result = $("select-result"), selectInput = $<HTMLTextAreaElement>("select-input");
  try {
    await typeLine(ctx, `select ${LONG_SELECTION}`);
    await until(() => selectInput.value === LONG_SELECTION && / atoms · /.test(result.textContent ?? ""),
      `${name}: select ${LONG_SELECTION}: no count shown`);
    return await settled(measureTarget, `${name}, a long count`);
  } finally {
    await typeLine(ctx, "pick none");
  }
}

/** Measure the target in every skin, then put the skin found back. */
export async function checkLayoutFit(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.installed) return;
  const status = $("status");
  const selectInput = $<HTMLInputElement>("select-input");
  const statusBefore = status.textContent;
  const fieldBefore = selectInput.value;
  const canvas = $<HTMLCanvasElement>("view");
  const sizeBefore = [canvas.width, canvas.height, app.targets.width, app.targets.height];
  const found = document.documentElement.dataset.skin ?? tokensSkin() ?? SKINS[0];

  const fit: LayoutFit = {};
  let measured = false;
  try {
    for (const name of SKINS) {
      await applySkin(ctx, name);
      fit[name] = await targetFit(ctx, name);
    }
    measured = true;
  } finally {
    // Back on the skin found, whatever happened. After a failed measure its error is the one thrown: a failure
    // putting the skin back is the lesser news.
    if (measured) await applySkin(ctx, found);
    else await applySkin(ctx, found).catch(() => undefined);
  }

  // The view, the canvas and the targets back to the size they were.
  await until(() => canvas.width === sizeBefore[0] && canvas.height === sizeBefore[1]
    && app.targets.width === sizeBefore[2] && app.targets.height === sizeBefore[3],
  `back on the ${found} skin: the view not resized`);
  selectInput.value = fieldBefore;
  status.textContent = statusBefore;
  await nextFrames(4);

  ctx.report.layout_fit = fit;
}
