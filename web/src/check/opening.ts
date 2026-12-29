// Report key: opening (tools/gate_checks/opening.py: the first scene opened as cartoon).
// The style the first scene opened with (cartoon, by chain with several polymer chains, else by secondary
// structure), recorded before anything changes it with the count of its polymer chains; then `scheme element` and
// `style spacefill` typed, as a person would, and the scene framed as its opening frames it in that style, so that the
// steps after it (picks, selections, lights, edges, measures) run on the drawing, colours and camera they were made
// for. A step that opens a scene for the first time (the trajectory) does the same through spacefillFramed; one that
// opens one otherwise, or whose own `reset` gives the opening style back, through elementSpacefill. One that counts on a
// scene started anew, though it was opened before, opens it through openAgain, or with `fresh`.
import { build, polymerChains } from "../core/palette.ts";
import type { Scene } from "../core/scene.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import type { CheckApp } from "./harness.ts";
import { typeUnlogged } from "./page_state.ts";

/** The opening as the report records it: the style the first scene opened with, and its polymer chains. */
export interface Opening {
  /** The representation. */
  style: string;
  /** The colour scheme. */
  color: string;
  /** How many polymer chains (with a protein or nucleic atom) the scene has. */
  polymer_chains: number;
}

/** Type `line` off the log (typeUnlogged); throws unless it is answered. */
async function typeOk(line: string): Promise<void> {
  const answer = await typeUnlogged(line);
  if (!answer.ok) throw new Error(`\`${line}\` for the scenario answered ${JSON.stringify(answer.text)}`);
}

/**
 * Put back the drawing the scenario's steps were made for after an opening or a `reset` (which give the opening
 * style: cartoon, by chain or by secondary structure): `scheme element` when the scheme is another, then `style
 * spacefill` when the representation is cartoon, each typed off the log (typeUnlogged), so that the console's log,
 * which later steps record, reads as it did.
 */
export async function elementSpacefill(app: CheckApp): Promise<void> {
  if (app.style.color !== "element") await typeOk("scheme element");
  if (app.style.representation === "cartoon") await typeOk("style spacefill");
  if (app.style.color !== "element" || app.style.representation !== "spacefill") {
    throw new Error(`after an opening, the scenario's style is ${app.style.representation} in ${app.style.color}`);
  }
}

/**
 * When the scene installed is drawn as cartoon (the style a scene opens with), put back the element scheme and
 * spacefill (elementSpacefill) and frame the scene from the camera's direction as an opening frames it in spacefill:
 * the bounds of the atoms drawn, for the canvas's aspect as shown. Nothing without a scene installed, or in another
 * style.
 */
export async function spacefillFramed(app: CheckApp): Promise<void> {
  const scene = app.installed;
  if (!scene || app.style.representation !== "cartoon") return;
  await elementSpacefill(app);
  await frameDrawn(app, scene);
}

/** Frame the scene installed from the camera's direction as an opening frames it in the style it is drawn in: the bounds
 * of the atoms drawn, for the canvas's aspect as shown. */
async function frameDrawn(app: CheckApp, scene: Scene): Promise<void> {
  const canvas = $<HTMLCanvasElement>("view");
  const [lo, hi] = build(scene, app.style, app.rules).bounds;
  app.camera.frame(lo, hi, canvas.clientWidth / Math.max(canvas.clientHeight, 1));
  await app.renderer.device.queue.onSubmittedWorkDone();
  await nextFrames(4);
}

/**
 * Open the scene `name` as opening it again did when the steps that call this were written: started anew (`fresh`), so
 * alone, with nothing selected nor done to it, drawn in the base style it was left in (typed off the log) and framed in
 * it from the camera's direction. A scene opened again otherwise comes back as it was left, its camera too.
 */
export async function openAgain(app: CheckApp, name: string): Promise<void> {
  await app.open(name);
  const { representation, color, showWater, showIons, showHydrogens } = app.style;
  await app.open(name, { fresh: true });
  const on = (shown: boolean) => (shown ? "on" : "off"), now = app.style;
  if (now.showWater !== showWater) await typeOk(`water ${on(showWater)}`);
  if (now.showIons !== showIons) await typeOk(`ions ${on(showIons)}`);
  if (now.showHydrogens !== showHydrogens) await typeOk(`hydrogens ${on(showHydrogens)}`);
  if (now.representation !== representation) await typeOk(`style ${representation}`);
  if (now.color !== color) await typeOk(`scheme ${color}`);
  if (app.installed) await frameDrawn(app, app.installed);
}

/**
 * Record the style the scene installed opened with and its polymer chains; then, when it is cartoon, draw it as
 * spacefill in the element scheme, framed as its opening frames it in that style (spacefillFramed). Nothing without a
 * scene installed.
 */
export async function recordOpening(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  const scene = app.installed;
  if (!scene) return;
  ctx.report.opening = { style: app.style.representation, color: app.style.color, polymer_chains: polymerChains(scene) };
  await spacefillFramed(app);
}
