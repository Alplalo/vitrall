// Report key: objects_trajectory, checked by tools/gate_checks/objects_trajectory.py (gpu --trajectory).
// A trajectory added after another object, through the panel as a person would: with cage open, the trajectory chosen
// in + Add; frame 5 sought, and the first atom of cage and the trajectory's first and last atoms read as
// uploaded; then cage closed from its menu, and frame 0 sought with the trajectory alone.
import { objectAtoms } from "../core/scene.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { addFromMenu, closeObject } from "./page_state.ts";

/** The structure open before the trajectory is added. */
const SCENE = "cage";
/** The frame sought with both objects open. */
const FRAME = 5;
/** The longest the check waits for the objects to change, in ms. */
const WAIT_MS = 300000;

/** Wait, frame by frame (up to WAIT_MS), until done() holds; throws, naming what, if it never does. */
async function until(what: string, done: () => boolean): Promise<void> {
  const begun = performance.now();
  while (!done()) {
    if (performance.now() - begun > WAIT_MS) throw new Error(`${what}: not after ${WAIT_MS / 1000} s`);
    await nextFrames(1);
  }
}

/** With cage open, if the server lists it and a trajectory, add the trajectory from + Add, and record where
 * the atoms of each object are uploaded at frame 5, then with cage closed at frame 0. */
export async function checkObjectsTrajectory(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  const trajectoryScene = app.scenes.find((s) => s.kind === "trajectory");
  if (!trajectoryScene || !app.scenes.some((s) => s.name === SCENE)) return;
  const added = trajectoryScene.name;
  const list = $("objects");

  /** Atom i of the renderer's buffers: x, y, z as last uploaded. */
  const uploadedAt = (i: number): number[] => {
    const up = app.renderer.uploaded();
    if (!up) throw new Error("no atoms are uploaded");
    return Array.from(up.atoms.subarray(i * 4, i * 4 + 3));
  };
  /** The first and last atoms the object `name` owns in the installed scene. */
  const rangeOf = (name: string) => {
    const scene = app.installed, k = scene?.header.objects?.indexOf(name) ?? -1;
    const own = scene && k >= 0 ? objectAtoms(scene, k) : null;
    if (!own || own.indexOf(1) < 0) throw new Error(`${name} is not installed as an object`);
    return { first: own.indexOf(1), last: own.lastIndexOf(1) };
  };
  /** Seek frame k and wait until the GPU has drawn it; returns the frame shown. */
  const seek = async (k: number): Promise<number> => {
    const shown = await app.seekTo(k);
    if (shown === null) throw new Error(`the seek to frame ${k} was never drawn`);
    await app.renderer.device.queue.onSubmittedWorkDone(); // drawn means the GPU has finished drawing it
    return shown;
  };

  if (app.objects.length !== 1 || app.objects[0].name !== SCENE) {
    await app.open(SCENE, { fresh: true }); // alone, whatever was added to it before
    ctx.step(`opened ${SCENE}`);
  }

  if (!(await addFromMenu(added)).includes(added)) throw new Error(`+ Add does not list ${added}`);
  await until(`adding ${added}`, () => app.objects.length === 2 && app.trajectory !== null);
  ctx.step(`added ${added}`);
  const objects = app.objects.map((o) => o.name);

  const frame = await seek(FRAME);
  ctx.step(`sought frame ${FRAME}`);
  const cage = rangeOf(SCENE), md = rangeOf(added);
  const cageFirst = uploadedAt(cage.first);
  const mdFirst = uploadedAt(md.first);
  const mdLast = uploadedAt(md.last);

  const item = list.querySelector<HTMLElement>(`li[data-object="${SCENE}"]`);
  if (!item) throw new Error(`the objects panel has no row for ${SCENE}`);
  await closeObject(SCENE);
  await until(`closing ${SCENE}`, () => app.objects.length === 1);
  ctx.step(`closed ${SCENE}`);
  const afterFrame = await seek(0);
  ctx.step("sought frame 0");
  const afterClose = {
    objects: app.objects.map((o) => o.name), frame: afterFrame, md_first: uploadedAt(rangeOf(added).first),
  };

  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { objects_trajectory?: Record<string, unknown> }).objects_trajectory = {
    added, objects, frame, cage_first: cageFirst, md_first: mdFirst, md_last: mdLast, after_close: afterClose,
  };
  await nextFrames(10);
}
