// What the page's own checks share (texts, bar_layout, inspector_layout, clipped, kit and skin_regions): console lines typed as
// a person would, without logging a step (the report's `steps` stays as the steps before left it), the scenes opened
// by a typed `open`, the skins applied, waits for the layout to settle, rects and colours read off the page, and the
// page's state saved and put back.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckApp } from "./harness.ts";

/** The skins measured: the one skin, taller. */
export const SKINS = ["taller"] as const;
/** The most frames waited for a skin's stylesheets, a scene, an answer or the layout to settle. */
export const WAIT_FRAMES = 600;
/** Frames in a row a measure must stay the same for the layout to count as settled. */
const STEADY_FRAMES = 5;

/** An element's rect: left, top, width and height in CSS pixels, to 1/100 px. */
export type Rect = [number, number, number, number];

/** A number to 1/100. */
const hundredths = (v: number) => Math.round(v * 100) / 100;

/** The rect of an element, as getBoundingClientRect gives it. */
export function rectOf(element: Element): Rect {
  const r = element.getBoundingClientRect();
  return [hundredths(r.left), hundredths(r.top), hundredths(r.width), hundredths(r.height)];
}

/** The rect of the element of DOM id `id`, or null without one. */
export function rectOfId(id: string): Rect | null {
  const element = document.getElementById(id);
  return element ? rectOf(element) : null;
}

/** An element named for the report: its id, else its tag and classes, and its text (trimmed, at most 40 characters). */
export function nameOf(element: Element): string {
  if (element.id) return `#${element.id}`;
  const classes = Array.from(element.classList).map((c) => `.${c}`).join("");
  const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return `${element.tagName.toLowerCase()}${classes}${text ? ` '${text}'` : ""}`;
}

/** Whether an rgb()/rgba() colour is transparent (alpha 0). */
function transparent(colour: string): boolean {
  return colour === "transparent" || /^rgba\(.*,\s*0\)$/.test(colour.replace(/\s+/g, " "));
}

/** A background colour: an element's own computed one, the one drawn (the nearest not transparent, its own or an
 * ancestor's) and the element that has it. */
export interface Background {
  own: string;
  effective: string;
  from: string;
}

/** An element's background colour as drawn: its own computed one, else its nearest ancestor's that is not
 * transparent; white (the canvas's default) when none is. */
export function backgroundOf(element: Element): Background {
  const own = getComputedStyle(element).backgroundColor;
  for (let e: Element | null = element; e; e = e.parentElement) {
    const colour = getComputedStyle(e).backgroundColor;
    if (!transparent(colour)) return { own, effective: colour, from: nameOf(e) };
  }
  return { own, effective: "rgb(255, 255, 255)", from: "the canvas" };
}

/** The background of the element of DOM id `id`, or null without one. */
export function backgroundOfId(id: string): Background | null {
  const element = document.getElementById(id);
  return element ? backgroundOf(element) : null;
}

/** Wait, frame by frame, until `ready` holds; `what` names the wait in the error after WAIT_FRAMES. */
export async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; !ready(); i++) {
    if (i >= WAIT_FRAMES) throw new Error(`${what} after ${WAIT_FRAMES} frames`);
    await nextFrames(1);
  }
}

/** Wait for the fonts, then until `measure` gives the same for STEADY_FRAMES frames in a row; return it then. */
export async function settled<T>(measure: () => T, what: string): Promise<T> {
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

/** The regions whose rects say the layout has settled. */
const REGIONS = ["titlebar", "scenes", "selbar", "inspector", "inspector-item", "inspector-figure", "dock", "playback",
  "console-strip", "view", "console", "console-log", "select-input", "select-result", "select-swatches"];

/** The page's layout now: its regions' rects, the canvas's size and the root's and left column's colours. */
export function pageLayout(): unknown {
  const canvas = document.getElementById("view") as HTMLCanvasElement | null;
  const scenes = document.getElementById("scenes");
  return { rects: REGIONS.map(rectOfId), canvas: canvas ? [canvas.width, canvas.height] : null,
    colours: [getComputedStyle(document.body).backgroundColor,
      scenes ? getComputedStyle(scenes).backgroundColor : null] };
}

/** Wait until the page's layout has settled. */
export function settle(what: string): Promise<unknown> {
  return settled(pageLayout, what);
}

/** A console line's answer: whether it was answered (not an error), and its text; null when nothing was logged. */
export interface Answer {
  ok: boolean;
  text: string | null;
}

/** Type a line in the console and send it, as a person would, without logging a step; the input put back as it was
 * and left. Returns the answer logged for it (its line after the `> LINE` logged). */
export async function typeLine(line: string): Promise<Answer> {
  const input = $<HTMLInputElement>("console-input");
  const log = $("console-log");
  const before = input.value;
  const logged = log.children.length;
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  input.value = before;
  input.blur();
  const answer = log.children[logged + 1] ?? null;
  await nextFrames(1);
  return { ok: answer !== null && answer.classList.contains("console-response"), text: answer?.textContent ?? null };
}

/**
 * Type a line as typeLine does, then take the lines it logged off the console's log: a line the scenario types for
 * itself (the drawing its steps were made for), not one of a step's, so that the logs the steps record read as they
 * did. Returns its answer.
 */
export async function typeUnlogged(line: string): Promise<Answer> {
  const log = $("console-log");
  const before = new Set(Array.from(log.children));
  const answer = await typeLine(line);
  for (const child of Array.from(log.children)) if (!before.has(child)) child.remove();
  return answer;
}

/** The skin whose tokens the page has loaded: the root's --skin-name without its quotes, or null. */
export function tokensSkin(): string | null {
  const value = getComputedStyle(document.documentElement).getPropertyValue("--skin-name").trim();
  return value.replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

/** The skin linked now. */
export function skinNow(): string {
  return document.documentElement.dataset.skin ?? tokensSkin() ?? SKINS[0];
}

/** Whether both stylesheets of the skin `name` have loaded: its tokens in effect, its rules' sheet the one linked. */
function skinLoaded(name: string): boolean {
  if (tokensSkin() !== name) return false;
  const sheet = $<HTMLLinkElement>("skin").sheet;
  if (!sheet || !sheet.href) return false;
  return new URL(sheet.href).pathname === `/skins/${name}/skin.css`;
}

/** Apply the skin `name` with `ui skin NAME` (unless it is the one loaded), wait for its stylesheets, then for the
 * layout to settle. */
export async function useSkin(name: string): Promise<void> {
  if (skinNow() !== name || !skinLoaded(name)) await typeLine(`ui skin ${name}`);
  await until(() => skinLoaded(name), `ui skin ${name}: its stylesheets not loaded`);
  await settle(`ui skin ${name}`);
}

/** The layout set with `ui layout` now. */
export function layoutNow(): string {
  return document.body.dataset.layout ?? "default";
}

/** Set the layout with `ui layout NAME`, unless it is set, and wait for the layout to settle. */
export async function useLayout(name: string): Promise<void> {
  if (layoutNow() !== name) await typeLine(`ui layout ${name}`);
  await until(() => layoutNow() === name, `ui layout ${name}`);
  await settle(`ui layout ${name}`);
}

/** The console under the view: 'closed' or 'console'. */
function dockNow(): string {
  return document.body.dataset.dock ?? "closed";
}

/** The right panel: hidden or not, and the tab chosen. */
export interface InspectorNow {
  shown: boolean;
  tab: string;
}

export function inspectorNow(): InspectorNow {
  const body = document.body;
  const figure = document.getElementById("tab-figure")?.getAttribute("aria-selected") === "true";
  return { shown: body.dataset.right !== "off", tab: figure ? "figure" : "item" };
}

/** Put back the panel, its tab and whether it is shown, as `saved` had them, with `ui inspector`. */
export async function restoreInspector(saved: InspectorNow): Promise<void> {
  const now = inspectorNow();
  if (now.tab !== saved.tab) await typeLine(`ui inspector ${saved.tab}`);
  if (inspectorNow().shown !== saved.shown) await typeLine(`ui right ${saved.shown ? "on" : "off"}`);
}

/** The scene open, when the session holds one object of a scene the server lists (null otherwise), and the pose it
 * shows if it is a docking. */
function sceneNow(app: CheckApp): { name: string | null; pose: number | null } {
  const name = app.objects.length === 1 && app.scenes.some((s) => s.name === app.objects[0].name)
    ? app.objects[0].name : null;
  return { name, pose: name !== null && app.poses ? app.poses.shown : null };
}

/** Open the scene `name` with `open NAME` typed in the console, as a person would (`open NAME fresh`, started anew, with
 * `fresh`), and wait until it is installed and its opening has ended (the status line no longer says it loads). */
export async function openTyped(app: CheckApp, name: string, fresh = false): Promise<void> {
  const status = $("status");
  const installed = app.installed;
  await typeLine(`open ${name}${fresh ? " fresh" : ""}`);
  await until(() => app.installed !== null && app.installed !== installed && app.objects.length === 1
    && app.objects[0].name === name && !(status.textContent ?? "").startsWith(`loading ${name}`),
  `open ${name}: not installed`);
  await nextFrames(4);
}

/** Show the pose `pose` of the docking open (its row clicked, as a person would), and wait until it is drawn. */
async function showPose(app: CheckApp, pose: number): Promise<void> {
  if (!app.poses || app.poses.shown === pose) return;
  const row = (Array.from($("pose-list").children) as HTMLElement[]).find((r) => Number(r.dataset.pose) === pose);
  if (!row) throw new Error(`no row for pose ${pose}`);
  app.clearLastSelection();
  row.click();
  const selection = app.lastSelection;
  if (!selection) throw new Error(`clicking the row of pose ${pose} started no pose selection`);
  if ((await selection) !== pose) throw new Error(`clicking the row of pose ${pose} showed another`);
  await app.renderer.device.queue.onSubmittedWorkDone();
}

/** The page as a check found it: what restorePage puts back. */
export interface PageState {
  scene: { name: string | null; pose: number | null };
  /** Whether a selection or a pick was active: none is put back only when none was. */
  selected: boolean;
  representation: string;
  skin: string;
  layout: string;
  dock: string;
  inspector: InspectorNow;
  canvas: number[];
  field: string;
  result: string | null;
  resultError: boolean;
  consoleInput: string;
  echo: string | null;
  echoError: boolean;
  status: string | null;
}

/** Save what the page's checks change: the scene, the style's representation, the skin, layout, dock and inspector,
 * the canvas's and the targets' sizes, the selection field and its result line, the console's input, the echo, the
 * scene menu and the status line. */
export async function savePage(app: CheckApp): Promise<PageState> {
  const canvas = $<HTMLCanvasElement>("view");
  const result = $("select-result");
  const echo = $("echo");
  return {
    scene: sceneNow(app), selected: app.picked !== null || app.renderer.selected !== null,
    representation: app.style.representation, skin: skinNow(), layout: layoutNow(),
    dock: dockNow(), inspector: inspectorNow(),
    canvas: [canvas.width, canvas.height, app.targets.width, app.targets.height],
    field: $<HTMLInputElement>("select-input").value, result: result.textContent,
    resultError: result.classList.contains("select-error"), consoleInput: $<HTMLInputElement>("console-input").value,
    echo: echo.textContent, echoError: echo.classList.contains("echo-error"),
    status: $("status").textContent,
  };
}

/** Put the page back as savePage found it: the scene (opened again if another is open, on the pose it showed), no
 * selection or pick when there was none (a selection found is not put back), the style's representation, the layout,
 * the dock, the inspector and the skin (each with its ui command), the canvas's size (waited for), then the texts. */
export async function restorePage(app: CheckApp, saved: PageState): Promise<void> {
  const now = sceneNow(app);
  if (saved.scene.name !== null && (now.name !== saved.scene.name || app.objects.length !== 1)) {
    await openTyped(app, saved.scene.name);
  }
  if (saved.scene.pose !== null) await showPose(app, saved.scene.pose);
  if (!saved.selected && (app.picked !== null || app.renderer.selected !== null)) await typeLine("pick none");
  if (app.style.representation !== saved.representation) await typeLine(`style ${saved.representation}`);
  if (layoutNow() !== saved.layout) await typeLine(`ui layout ${saved.layout}`);
  if (dockNow() !== saved.dock) await typeLine(`ui dock ${saved.dock === "closed" ? "close" : saved.dock}`);
  await restoreInspector(saved.inspector);
  await useSkin(saved.skin);
  const canvas = $<HTMLCanvasElement>("view");
  await until(() => canvas.width === saved.canvas[0] && canvas.height === saved.canvas[1]
    && app.targets.width === saved.canvas[2] && app.targets.height === saved.canvas[3],
  "putting the page back: the view not resized as it was");
  const now2 = { layout: layoutNow(), dock: dockNow(), inspector: inspectorNow() };
  if (now2.layout !== saved.layout || now2.dock !== saved.dock
    || now2.inspector.shown !== saved.inspector.shown || now2.inspector.tab !== saved.inspector.tab) {
    throw new Error(`putting the page back: ${JSON.stringify(now2)}, not ${JSON.stringify(saved)}`);
  }
  $<HTMLInputElement>("select-input").value = saved.field;
  const result = $("select-result");
  result.textContent = saved.result;
  result.classList.toggle("select-error", saved.resultError);
  $<HTMLInputElement>("console-input").value = saved.consoleInput;
  const echo = $("echo");
  echo.textContent = saved.echo;
  echo.classList.toggle("echo-error", saved.echoError);
  $("status").textContent = saved.status;
  await settle("putting the page back");
  await nextFrames(4);
}

/** Run `measure` with the page saved, then put it back, whatever happens: after a failed measure its error is the one
 * thrown (a failure putting the page back is the lesser news). */
export async function withPageRestored<T>(app: CheckApp, measure: () => Promise<T>): Promise<T> {
  const saved = await savePage(app);
  let result: T;
  try {
    result = await measure();
  } catch (e) {
    await restorePage(app, saved).catch(() => undefined);
    throw e;
  }
  await restorePage(app, saved);
  return result;
}

/** Close an object as a person does: its ··· menu, then Close. */
export async function closeObject(name: string): Promise<boolean> {
  document.querySelector<HTMLButtonElement>(`#objects li[data-object="${name}"] .object-more`)?.click();
  await nextFrames(1);
  const row = [...document.querySelectorAll<HTMLElement>(".menu.hung [role=menuitem]")]
    .find((r) => r.firstElementChild?.textContent === "Close");
  row?.click();
  return row !== undefined;
}

/** Choose a row of + Add as a person does; gives the names it lists to add. */
export async function addFromMenu(name: string): Promise<string[]> {
  $<HTMLButtonElement>("add-object").click();
  await nextFrames(1);
  const rows = new Map([...document.querySelectorAll<HTMLElement>(".menu.hung [role=menuitem]")]
    .map((r) => [r.firstElementChild?.textContent ?? "", r]));
  rows.get(name)?.click();
  return [...rows.keys()].filter((words) => !words.endsWith("…"));
}
