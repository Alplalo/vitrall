// Report key: trajectory, checked by tools/gate_checks/trajectory.py (gpu --trajectory).
// The trajectory: opened, its labels recorded, every frame sought in order, played for a second, then back to 0.
import { $, delay, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { recordLabels } from "./labels.ts";
import { spacefillFramed } from "./opening.ts";

/** Open the trajectory scene, if the server lists one, seek every frame and play it. */
export async function checkTrajectory(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  const playButton = $<HTMLButtonElement>("play");
  const frameText = $("frame-label");
  const speedSelect = $<HTMLSelectElement>("speed");
  const trajectoryScene = app.scenes.find((s) => s.kind === "trajectory");
  if (!trajectoryScene) return;
  await app.open(trajectoryScene.name, { fresh: true });
  // Started anew, it is drawn as cartoon (by chain or by secondary structure): its seeks and playback are
  // measured on spacefill in the element scheme, the drawing they were made for, framed as its opening frames it in
  // that style (typed, logging no step).
  await spacefillFramed(app);
  recordLabels(ctx, trajectoryScene.name);
  const t = app.trajectory; // set by open()
  if (!t) throw new Error(`${trajectoryScene.name} opened without its trajectory`);
  const shown: number[] = [];
  let maxFrameMs = 0;
  const seekAndWait = async (k: number) => {
    const begun = performance.now();
    const drawn = await app.seekTo(k);
    if (drawn === null) throw new Error(`the seek to frame ${k} was never drawn`);
    await app.renderer.device.queue.onSubmittedWorkDone(); // drawn means the GPU has finished drawing it
    shown.push(drawn);
    maxFrameMs = Math.max(maxFrameMs, performance.now() - begun);
  };
  for (let k = 0; k < t.stream.frames; k++) await seekAndWait(k);
  speedSelect.value = "30";
  const before = app.drawnWhilePlaying;
  const begun = performance.now();
  playButton.click();
  while (performance.now() - begun < 1000) await delay(1000 - (performance.now() - begun) + 1);
  playButton.click();
  const played = app.drawnWhilePlaying - before;
  await seekAndWait(0);
  ctx.report.trajectory = { scene: trajectoryScene.name, frames: t.stream.frames, shown, played,
    max_frame_ms: maxFrameMs, label: frameText.textContent, block_size: t.stream.blockSize,
    cached_bytes: t.stream.cachedBytes };
  await nextFrames(10);
}
