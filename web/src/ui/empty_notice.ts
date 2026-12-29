// The page with nothing open (#empty-notice), over the whole view: how to open something, by a drop, by the page's file
// chooser (#open-file-input), which its first button opens, or by a PDB code typed in its form, whose line is the one a
// person would type, `open CODE`. Opening something closes it: it has no close button.
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";

/** The status line as the page comes, which the notice replaces; any other text there (an error) stays. */
const STARTING = "starting…";
const NOTHING_OPEN = "nothing is open";

/** What the notice depends on. */
export interface NoticeState {
  /** Whether the view is up: its first scene open, or failed to, or none to open. */
  readonly up: boolean;
  /** How many objects are open. */
  readonly objects: number;
  /** How many openings are under way, from when they are asked for until they have ended. */
  readonly openings: number;
}

/** Whether the notice shows: the view is up, with nothing open and nothing being opened. */
export function noticeShows({ up, objects, openings }: NoticeState): boolean {
  return up && objects === 0 && openings === 0;
}

export interface EmptyNotice {
  /** The view is up: from now on the notice shows while nothing is open. Never called, it never shows. */
  start(): void;
  /** An opening, or an adding, starts: the notice goes until `load` has ended. Returns `load`. */
  during<T>(load: Promise<T>): Promise<T>;
}

/** Wire the notice, hidden until start(); `dispatch` runs the form's line as the panel's, and says its refusal. */
export function mountEmptyNotice(session: Pick<Session, "objects" | "on">, dispatch: (line: string) => void): EmptyNotice {
  const notice = $("empty-notice");
  const code = $<HTMLInputElement>("empty-code");
  let up = false;
  let openings = 0;
  const update = () => {
    const shows = noticeShows({ up, objects: session.objects.length, openings });
    notice.hidden = !shows;
    const status = $("status");
    if (shows && status.textContent === STARTING) status.textContent = NOTHING_OPEN;
  };
  notice.querySelector("button")!.onclick = () => $("open-file-input").click();
  // Open, or Enter in the field: whatever was typed, the command says what is wrong with it.
  notice.querySelector("form")!.onsubmit = (e) => {
    e.preventDefault();
    const words = code.value.trim();
    if (words === "") code.focus();
    else dispatch(`open ${words}`);
  };
  session.on("objects", update);
  return {
    start() {
      up = true;
      update();
    },
    during(load) {
      openings++;
      update();
      const ended = () => {
        openings--;
        update();
      };
      load.then(ended, ended);
      return load;
    },
  };
}
