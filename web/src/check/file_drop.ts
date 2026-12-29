// Report key: file_drop, checked by tools/gate_checks/file_drop.py.
// A file dropped on the window, driven with synthetic drags whose data holds a file made here: the veil while a drag
// of the file is over the window, and once it left; a drag of plain text, which is the page's own; dropped.pdb (five
// atoms in the middle of what is shown) dropped, which joins what is shown; then notes.txt, which the server refuses.
// It runs after every other step and logs none. It leaves the view as it found it: the object it added closed from its
// menu, the camera, the scene menu and the status line as they were; dropped stays in the scene list.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx, CheckReport } from "./context.ts";
import { closeObject, until } from "./page_state.ts";

/** An alanine: its atoms' names, elements and places (Å) around the point it is dropped at. */
const ATOMS: readonly [string, string, number, number, number][] = [
  ["N", "N", 1.458, 0, 0], ["CA", "C", 0, 0, 0], ["C", "C", -0.551, 1.42, 0], ["O", "O", -1.77, 1.6, 0],
  ["CB", "C", -0.53, -0.774, -1.205],
];

export interface FileDrop {
  /** The veil's text while a drag of the file is over the window (null: no veil). */
  veil_files: string | null;
  /** Whether the veil shows once that drag left, and during a drag of plain text. */
  veil_after_leave: boolean;
  veil_text: boolean;
  /** Whether the drag of text was taken from the page (its dragover prevented). */
  prevented_text: boolean;
  /** The objects' names before the drop, and once it is in; the status line then. */
  objects_before: string[];
  objects_after: string[];
  status: string | null;
  /** Whether the camera's target, distance and rotation are those it had before the drop. */
  camera_kept: boolean;
  /** The status line after dropping notes.txt, and the objects then. */
  refused: string | null;
  objects_refused: string[];
  /** The command lines the console logged meanwhile, and whether each is marked as the panel's. */
  log: { text: string; panel: boolean }[];
}

/** The alanine around a point, as a PDB file. */
function alaninePdb([x, y, z]: readonly number[]): string {
  const at = (v: number) => v.toFixed(3).padStart(8);
  return `${ATOMS.map(([name, element, dx, dy, dz], i) =>
    `ATOM  ${String(i + 1).padStart(5)}  ${name.padEnd(3)} ALA A   1    ${at(x + dx)}${at(y + dy)}${at(z + dz)}`
    + `  1.00  0.00          ${element.padStart(2)}`).join("\n")}\nEND\n`;
}

/** Send a drag event with this data to the view, as if the pointer were over it; whether it was prevented. */
function drag(type: "dragenter" | "dragover" | "dragleave" | "drop", dataTransfer: DataTransfer): boolean {
  return !$("view").dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
}

/** Drag and drop files on the window beside the scene open, and record what the page shows; put the view back. Not on
 * an orbital, which a drop replaces. */
export async function checkFileDrop(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed || app.objects.some((o) => o.kind === "orbital")) return;
  const { camera } = app;
  const veil = $("drop-veil"), status = $("status"), log = $("console-log");
  const names = () => app.objects.map((o) => o.name);
  const view = () => JSON.stringify([camera.target, camera.distance, camera.rotation]);
  const before = { objects: names(), status: status.textContent, extent: camera.extent,
    view: view(), logged: log.children.length };

  // The middle of the atoms drawn.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const drawn = app.renderer.uploaded()?.atoms ?? [];
  for (let i = 0; i < drawn.length; i += 4) {
    if (!(drawn[i + 3] > 0)) continue;
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], drawn[i + k]);
      hi[k] = Math.max(hi[k], drawn[i + k]);
    }
  }
  const middle = lo.map((v, k) => (v + hi[k]) / 2);

  const pdb = new DataTransfer();
  pdb.items.add(new File([alaninePdb(middle)], "dropped.pdb"));
  drag("dragenter", pdb);
  drag("dragover", pdb);
  const veilFiles = veil.hidden ? null : veil.textContent;
  drag("dragleave", pdb);
  const veilAfterLeave = !veil.hidden;

  const text = new DataTransfer();
  text.setData("text/plain", "resn BEN");
  drag("dragenter", text);
  const preventedText = drag("dragover", text);
  const veilText = !veil.hidden;
  drag("dragleave", text);

  /** Drop the files, and wait until they are in and drawn, or refused. */
  const drop = async (data: DataTransfer) => {
    drag("dragenter", data);
    drag("dragover", data);
    drag("drop", data);
    await app.dropsEnded;
    await nextFrames(4);
    await app.renderer.device.queue.onSubmittedWorkDone();
  };
  await drop(pdb);
  const after = { objects: names(), status: status.textContent, kept: view() === before.view };

  const notes = new DataTransfer();
  notes.items.add(new File(["not a structure\n"], "notes.txt"));
  await drop(notes);
  const refused = { status: status.textContent, objects: names() };
  const lines = Array.from(log.children).slice(before.logged).filter((line) => line.classList.contains("console-command"))
    .map((line) => ({ text: line.textContent ?? "", panel: line.classList.contains("console-panel") }));

  for (const name of names().filter((n) => !before.objects.includes(n))) {
    await closeObject(name);
    await until(() => status.textContent?.startsWith(`closed ${name}`) ?? false, `closing ${name}: not closed`);
  }
  await nextFrames(4);
  camera.extent = before.extent;
  camera.version++;
  status.textContent = before.status;
  await nextFrames(4);

  const report: FileDrop = { veil_files: veilFiles, veil_after_leave: veilAfterLeave, veil_text: veilText,
    prevented_text: preventedText, objects_before: before.objects, objects_after: after.objects, status: after.status,
    camera_kept: after.kept, refused: refused.status, objects_refused: refused.objects, log: lines };
  // The report's keys are typed in context.ts; this step's key is added to it here.
  (ctx.report as CheckReport & { file_drop?: FileDrop }).file_drop = report;
}
