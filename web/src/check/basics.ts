// Report keys: steps, fps, capture_ms, canvas, on_screen, targets, gpu_errors, status, panel_target, checked by
// tools/gate_checks/basics.py (gpu_errors, canvas and targets; the others are timings and logs).
// The panel's buttons, the orbit timed, the image captured, and the report posted.
import { api } from "../net/api.ts";
import type { SessionSelection } from "../session/session.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";

/** The panel controls used in turn: a button by its DOM id, or the colour scheme chosen (`color=SCHEME`). */
const PANEL_BUTTONS = ["representation-licorice", "representation-ballstick", "representation-spacefill",
  "color=category", "color=element", "look-illustration", "look-swift", "look-studio"];

/** What pressButtons reads and sets of the view's session: its selection, cleared and set back. */
export interface PanelSession {
  readonly selection: SessionSelection | null;
  clearSelection(): void;
  back(): boolean;
  setSelection(selection: SessionSelection): void;
}

/** The view's session, given by the view before the check runs (panelSession); none outside `vitrall check`. */
let viewSession: PanelSession | null = null;

/** Give pressButtons the view's session, whose selection it clears and sets back. */
export function panelSession(session: PanelSession): void {
  viewSession = session;
}

/** What the panel says its controls act on: what panel_target records for each target. */
export interface PanelTargetTexts {
  /** The titles of Licorice, Zoom and the first swatch. */
  selection: string[];
  none: string[];
}

/** The titles of Licorice, Zoom and the first swatch. */
function panelTexts(): string[] {
  return [$("representation-licorice").title, $("select-zoom").title,
    document.querySelector<HTMLElement>("#select-swatches button")?.title ?? ""];
}

/** Choose the colour scheme in its menu, as a person would. */
async function chooseScheme(ctx: CheckCtx, scheme: string): Promise<void> {
  const menu = $<HTMLSelectElement>("color");
  menu.value = scheme;
  menu.dispatchEvent(new Event("change"));
  await nextFrames(2);
  ctx.step(`choose the colour scheme ${scheme}`);
}

/**
 * Use each of the panel's controls, logging each step. They set the base style: before them the titles of some
 * are recorded (panel_target) with the check's selection on, then with it cleared through the session
 * (as `pick none` clears it, nothing typed); the presses follow with no selection, and the selection is then set back.
 */
export async function pressButtons(ctx: CheckCtx): Promise<void> {
  const session = viewSession;
  const saved = session?.selection ?? null;
  if (session && saved) {
    const selection = panelTexts();
    session.clearSelection();
    await nextFrames(1);
    const panelTarget: PanelTargetTexts = { selection, none: panelTexts() };
    (ctx.report as { panel_target?: PanelTargetTexts }).panel_target = panelTarget;
  }
  for (const id of PANEL_BUTTONS) {
    if (id.startsWith("color=")) await chooseScheme(ctx, id.slice("color=".length));
    else await ctx.press(id);
  }
  // Set back as the session had it: `back` takes the selection cleared off the history it went to (the history as it
  // was); set again should that not give it.
  if (session && saved) {
    session.back();
    if (session.selection !== saved) session.setSelection(saved);
  }
}

/** Orbit the camera for 60 frames and record the frame rate. */
export async function timeOrbit(ctx: CheckCtx): Promise<void> {
  const canvas = $<HTMLCanvasElement>("view");
  const started = performance.now();
  for (let i = 0; i < 60; i++) {
    ctx.app.camera.orbit(6, 2, canvas.clientHeight);
    await nextFrames(1);
  }
  ctx.report.fps = 60000 / (performance.now() - started);
}

/** Capture the image and post it, then post the report. */
export async function postReport(ctx: CheckCtx): Promise<void> {
  const { app, report } = ctx;
  const canvas = $<HTMLCanvasElement>("view");
  const started = performance.now();
  const png = await app.renderer.capture(app.camera, app.looks[app.lookName], 1600, 900, 32);
  report.capture_ms = performance.now() - started;
  await api(`/api/image/${ctx.check}`, { method: "POST", body: png });
  report.steps = ctx.steps;
  report.canvas = [canvas.width, canvas.height];
  report.on_screen = [canvas.clientWidth, canvas.clientHeight];
  report.targets = [app.targets.width, app.targets.height];
  report.gpu_errors = app.gpuErrors;
  report.status = $("status").textContent;
  await api(`/api/report/${ctx.check}`, { method: "POST", body: JSON.stringify(report) });
}
