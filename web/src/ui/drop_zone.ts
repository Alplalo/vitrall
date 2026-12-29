// Taking files from the person: dropped anywhere on the window, a veil (#drop-veil) saying where they go while they
// are over it, or chosen (#open-file-input) with File > Open…, Ctrl+O, + Add > A file… or the notice of an empty window. Only
// drags of files are taken: any other (a style rule's row, text, a link) passes untouched. It listens from the page's start:
// files given before the view can take them wait here.
import { $ } from "./dom.ts";

/** What takes the files: the view's side (app/drops.ts). */
export interface DropTaker {
  /** Take the files dropped or chosen (one at least), in their order, given when opened() was `since`; resolves once
   * they are in, or refused. */
  take(files: readonly File[], since: number): Promise<void>;
  /** Where files dropped now would go: the veil's line, read as a drag enters. */
  what(): string;
  /** How many openings the person asked for so far: none before the view is there. */
  opened(): number;
}

export interface DropZone {
  /** What takes the files is there: it counts what is opened from now on, and is given no file before ready(). */
  connect(taker: DropTaker): void;
  /** The view can take files (connect() came before): those that waited are taken, in the order given, and from now on
   * each as it comes. */
  ready(): void;
  /** Open the file chooser, as Ctrl+O does. */
  choose(): void;
}

/** The veil's line until the view can take files. */
const EARLY = "Drop to open";

/** What a drop with a folder among its files is refused with: a folder's files are not read. */
export const FOLDERS = "folders cannot be dropped: drop their files";

/** Whether a drag is of files, by its data's types (all that a page may read of it before the drop). */
export function dragsFiles(types: readonly string[] | null | undefined): boolean {
  return types?.includes("Files") ?? false;
}

/** What droppedFiles reads of a drop's DataTransfer. */
export interface DropData {
  readonly items: ArrayLike<Pick<DataTransferItem, "kind" | "webkitGetAsEntry">>;
  readonly files: ArrayLike<File>;
}

/** The files of a drop, in their order (none for one that brings no file); null when a folder is among them. */
export function droppedFiles({ items, files }: DropData): File[] | null {
  if (Array.from(items).some((item) => item.kind === "file" && item.webkitGetAsEntry()?.isDirectory)) return null;
  return Array.from(files);
}

/** Files given, or null for a drop with a folder, which is refused; and what was opened by then. */
interface Given {
  readonly files: File[] | null;
  readonly since: number;
}

/** Take the files dropped on the window and those chosen in the page's one file field. */
export function mountDropZone(): DropZone {
  const veil = $("drop-veil");
  const line = veil.querySelector("span")!;
  let taker: DropTaker | null = null;
  /** What was given so far, until the view is ready; null from then on. */
  let waiting: Given[] | null = [];
  /** Once the files taken last are in, or refused: a folder's refusal waits for it, so that the last drop made has the
   * last word on the status line. */
  let taken: Promise<void> = Promise.resolve();
  const take = ({ files, since }: Given) => {
    if (files === null) void taken.then(() => { $("status").textContent = FOLDERS; });
    else taken = taker!.take(files, since);
  };
  const give = (files: File[] | null) => {
    const given = { files, since: taker?.opened() ?? 0 };
    if (waiting) waiting.push(given);
    else take(given);
  };
  const show = () => {
    if (!veil.hidden) return;
    line.textContent = waiting ? EARLY : taker!.what();
    veil.hidden = false;
  };
  const hide = () => {
    veil.hidden = true;
  };
  window.addEventListener("dragenter", (e) => {
    if (!dragsFiles(e.dataTransfer?.types)) return;
    e.preventDefault();
    show();
  });
  window.addEventListener("dragover", (e) => {
    if (!dragsFiles(e.dataTransfer?.types)) return;
    e.preventDefault(); // else the browser would open the file in place of the view
    e.dataTransfer!.dropEffect = "copy";
    show();
  });
  // The drag goes from element to element, each left with the next as relatedTarget: without one, it left the window,
  // or was given up with Escape. (Counting enters and leaves would lose count over an element that goes meanwhile.)
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) hide();
  });
  window.addEventListener("dragend", hide);
  window.addEventListener("drop", (e) => {
    hide();
    if (!e.dataTransfer || !dragsFiles(e.dataTransfer.types)) return;
    e.preventDefault();
    const files = droppedFiles(e.dataTransfer);
    if (files?.length !== 0) give(files);
  });

  const input = $<HTMLInputElement>("open-file-input");
  const choose = () => input.click();
  // Ctrl+O or Cmd+O exactly, whatever has the focus, before the browser's own; once for a key held down.
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey === e.metaKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "o") return;
    e.preventDefault();
    if (!e.repeat) choose();
  }, true);
  input.onchange = () => {
    const files = Array.from(input.files ?? []);
    input.value = ""; // so that the same file can be chosen again
    if (files.length > 0) give(files);
  };
  return {
    connect(to) { taker = to; },
    ready() {
      const early = waiting ?? [];
      waiting = null;
      early.forEach(take);
    },
    choose,
  };
}
