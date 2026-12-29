// The context every feature module of the `vitrall check` scenario receives: the view's handle, the report being
// built, the steps logged so far, and the helpers more than one feature uses.
import { $, nextFrames } from "../ui/dom.ts";
import type { SelectionBar } from "./bar.ts";
import type { BarLayout } from "./bar_layout.ts";
import type { CartoonReport } from "./cartoon.ts";
import type { Clipped } from "./clipped.ts";
import type { SelectionChips } from "./chips.ts";
import type { LayoutFit } from "./fit.ts";
import type { Edges } from "./edges.ts";
import type { CheckApp } from "./harness.ts";
import type { InspectorLayout } from "./inspector_layout.ts";
import type { Kit } from "./kit.ts";
import type { SelectionLight } from "./light.ts";
import type { MotionAo } from "./motion.ts";
import type { Opening } from "./opening.ts";
import type { SkinRegions } from "./skin_regions.ts";
import type { Texts } from "./texts.ts";

/** The report `vitrall check` posts, its keys in the order they are posted. Each key is written by one feature
 * module only, named beside it, and checked by the tools/gate_checks module of the same name. A key still undefined
 * when the report is posted is left out of it; labels, picks and selections are always posted. */
export interface CheckReport {
  steps: string[] | undefined; // basics
  fps: number | undefined; // basics
  capture_ms: number | undefined; // basics
  canvas: number[] | undefined; // basics
  on_screen: number[] | undefined; // basics
  targets: number[] | undefined; // basics
  gpu_errors: readonly string[] | undefined; // basics
  status: string | null | undefined; // basics
  /** The representation and scheme the first scene opened with, and its polymer chains. */
  opening: Opening | undefined; // opening
  /** The names of the first, middle and last atoms of the scene installed, by scene name. */
  labels: Record<string, string[]>; // labels
  picks: Record<string, unknown>[]; // picks
  trajectory: Record<string, unknown> | undefined; // trajectory
  poses: Record<string, unknown> | undefined; // poses
  selections: Record<string, Record<string, unknown>>; // selections
  selection_panel: Record<string, unknown> | undefined; // selections
  selection_zoom: Record<string, unknown> | undefined; // selections
  styles: Record<string, unknown> | undefined; // styles
  styles_next: Record<string, unknown> | undefined; // styles
  console: Record<string, unknown> | undefined; // console
  selection_chips: SelectionChips | undefined; // chips
  selection_bar: SelectionBar | undefined; // bar
  layout_fit: LayoutFit | undefined; // fit
  texts: Texts | undefined; // texts
  bar_layout: BarLayout | undefined; // bar_layout
  inspector_layout: InspectorLayout | undefined; // inspector_layout
  clipped: Clipped | undefined; // clipped
  kit: Kit | undefined; // kit
  skin_regions: SkinRegions | undefined; // skin_regions
  selection_light: SelectionLight | undefined; // light
  motion_ao: MotionAo | undefined; // motion
  edges: Edges | undefined; // edges
  cartoon: CartoonReport | undefined; // cartoon
}

export interface CheckCtx {
  readonly app: CheckApp;
  /** The name `vitrall check` gave the report and the image. */
  readonly check: string;
  readonly report: CheckReport;
  /** What was done through the panel, each with the status line after it. */
  readonly steps: string[];
  /** Log a step: what was done, and the status line now. */
  step(what: string): void;
  /** Click a page element by its DOM id, as a person would, and log the step once it has been drawn. */
  press(id: string): Promise<void>;
}

/** The context for a run of the scenario on the view; `check` names the report and the image. */
export function checkContext(app: CheckApp, check: string): CheckCtx {
  const status = $("status");
  const steps: string[] = [];
  const report: CheckReport = {
    steps: undefined, fps: undefined, capture_ms: undefined, canvas: undefined, on_screen: undefined,
    targets: undefined, gpu_errors: undefined, status: undefined, opening: undefined, labels: {}, picks: [],
    trajectory: undefined,
    poses: undefined, selections: {}, selection_panel: undefined, selection_zoom: undefined, styles: undefined,
    styles_next: undefined, console: undefined, selection_chips: undefined, selection_bar: undefined,
    layout_fit: undefined, texts: undefined, bar_layout: undefined, inspector_layout: undefined, clipped: undefined,
    kit: undefined,
    skin_regions: undefined, selection_light: undefined, motion_ao: undefined, edges: undefined, cartoon: undefined,
  };
  const step = (what: string) => {
    steps.push(`${what}: ${status.textContent}`);
  };
  const press = async (id: string) => {
    $(id).click();
    await nextFrames(4);
    step(id);
  };
  return { app, check, report, steps, step, press };
}
