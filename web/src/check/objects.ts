// Report key: objects, checked by tools/gate_checks/objects.py.
// Several objects, used through the panel as a person would: cage opened, the membrane added from + Add, the
// objects panel's rows read, `object cage` selected in the field, the membrane hidden and shown with its box, then
// closed from its menu.
import { objectAtoms } from "../core/scene.ts";
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { elementSpacefill } from "./opening.ts";
import { addFromMenu, closeObject } from "./page_state.ts";
import { enterSelection } from "./selections.ts";

/** The small structure opened first, and the structure added to it from + Add. */
const SCENE = "cage";
const ADDED = "membrane";
/** The longest the check waits for the objects to change and be drawn, in ms. */
const WAIT_MS = 120000;

/** Wait, frame by frame (up to WAIT_MS), until done() holds; throws, naming what, if it never does. */
async function until(what: string, done: () => boolean): Promise<void> {
  const begun = performance.now();
  while (!done()) {
    if (performance.now() - begun > WAIT_MS) throw new Error(`${what}: not after ${WAIT_MS / 1000} s`);
    await nextFrames(1);
  }
}

/** Open cage, if the server lists it and the membrane, add the membrane from + Add, and record what the panel
 * shows and what is drawn as the membrane is hidden, shown and closed. */
export async function checkObjects(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.scenes.some((s) => s.name === SCENE) || !app.scenes.some((s) => s.name === ADDED)) return;
  const exportButton = $<HTMLButtonElement>("export");
  const list = $("objects");
  /** The installed scene's atoms are those in the renderer's buffers, and drawn (the export is available again). */
  const drawn = () => {
    const scene = app.installed, up = app.renderer.uploaded();
    return !!scene && !!up && up.colors.length === scene.header.atoms && !exportButton.disabled;
  };
  /** The membrane's row, read again each time: the rows are rebuilt on every change of the objects. */
  const row = () => {
    const item = list.querySelector<HTMLElement>(`li[data-object="${ADDED}"]`);
    if (!item) throw new Error(`the objects panel has no row for ${ADDED}`);
    return item;
  };
  /** How many of the membrane's atoms have a radius above 0 in what was last passed to the renderer. */
  const membraneDrawn = () => {
    const scene = app.installed, up = app.renderer.uploaded();
    const k = scene?.header.objects?.indexOf(ADDED) ?? -1;
    if (!scene || !up || k < 0) throw new Error(`${ADDED} is not drawn as an object`);
    const own = objectAtoms(scene, k); // the atoms it owns
    let count = 0;
    for (let i = 0; i < own.length; i++) if (own[i] && up.atoms[i * 4 + 3] > 0) count++;
    return count;
  };

  await app.open(SCENE, { fresh: true }); // one object, whatever was done to it before
  ctx.step(`opened ${SCENE}`);
  // Opened as for the first time, it is drawn as cartoon (by chain or by secondary structure): the objects are measured on
  // spacefill in the element scheme, as they were made for (typed, logging no step).
  if (app.style.representation === "cartoon") await elementSpacefill(app);
  const { camera } = app, target = [...camera.target] as typeof camera.target, { distance } = camera;

  const begun = performance.now();
  const menu = await addFromMenu(ADDED);
  await until(`adding ${ADDED}`, () => app.objects.length === 2 && drawn());
  await app.renderer.device.queue.onSubmittedWorkDone(); // drawn means the GPU has finished drawing it
  const addMs = performance.now() - begun;
  ctx.step(`added ${ADDED}`);
  const rows = Array.from(list.querySelectorAll<HTMLElement>("li"), (item) => ({
    name: item.querySelector(".object-name")?.textContent ?? null,
    info: item.querySelector<HTMLElement>(".object-name")?.title ?? null,
    visible: item.querySelector<HTMLInputElement>(".object-visible")?.checked ?? null,
  }));

  await enterSelection(`object ${SCENE}`);
  const selection = $("select-result").textContent;
  $<HTMLInputElement>("select-input").blur(); // the keys the check sends next go to the view, not to the field

  row().querySelector<HTMLInputElement>(".object-visible")!.click();
  await nextFrames(2);
  const hiddenDrawn = membraneDrawn();
  ctx.step(`hid ${ADDED}`);
  row().querySelector<HTMLInputElement>(".object-visible")!.click();
  await nextFrames(2);
  const shownDrawn = membraneDrawn();
  ctx.step(`showed ${ADDED}`);

  await closeObject(ADDED);
  await until(`closing ${ADDED}`, () => app.objects.length === 1 && drawn());
  // The camera moved back to have the membrane in the picture: it is put back on cage, which later steps open as left.
  Object.assign(camera, { target, distance });
  camera.version++;
  await app.renderer.device.queue.onSubmittedWorkDone();
  ctx.step(`closed ${ADDED}`);

  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { objects?: Record<string, unknown> }).objects = {
    scene: SCENE, added: ADDED, menu, add_ms: addMs, rows, selection, hidden_drawn: hiddenDrawn,
    shown_drawn: shownDrawn, after_close: app.objects.map((o) => o.name),
  };
  await nextFrames(10);
}
