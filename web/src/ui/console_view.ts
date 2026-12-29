// The console: the one place to type a command, each line answered in its log, with a history walked with the arrow
// keys. It lies in the dock, whose strip opens and closes it (ui/dock.ts); its log scrolls inside it. The lines run
// elsewhere (the panel's, the keys', the palette's, `focus SEL`'s, a session's, `vitrall cmd`'s) are logged too, marked
// console-panel, each with its answer; only those of origin `check` are not. A click on any command line logged puts it
// back in the input. The strip's echo says the last line run, wherever it came from, and its answer, so a closed console
// loses nothing. An answer with a final one to come (png's 'saving…') is logged and echoed at once, then its log line,
// and the echo if it still shows that line, are replaced by the final answer. On every line logged and every final
// answer put in its place, the log scrolls to its end, unless the person has scrolled up to read: it stays pinned to the
// bottom only while it was at the bottom before the change (stickToEnd), as measured just before the change while the
// log is shown, as it last was while shown when it is hidden. An action chosen for its answer takes it to its end first
// (toEnd). A log pinned to its end that becomes visible, or that gives
// way in a lower window (endOnShow), or whose width changes, shows its end.
import type { CommandResult, DispatchListener } from "../session/commands.ts";
import { $ } from "./dom.ts";

/** A dispatched line's response, or where and why it failed (as the command registry gives it), with the final
 * answer to come, if any. */
export type ConsoleResult = CommandResult;

/** The final answer a result's `later` comes to; a rejection is an error at 0. */
const finalOf = (later: Promise<ConsoleResult>): Promise<ConsoleResult> =>
  later.catch((e: unknown): ConsoleResult => ({ ok: false, position: 0, message: e instanceof Error ? e.message : String(e) }));

export interface ConsoleOptions {
  /** Run a line typed in the console (the registry's dispatch, with origin 'console'); null for a blank line. */
  readonly dispatch: (line: string) => ConsoleResult | null;
  /** Subscribe to every line the registry dispatches (its onDispatch): those run elsewhere are logged and echoed. */
  readonly onDispatch: (listener: DispatchListener) => void;
}

/** The console mounted: the lines the view says by itself. */
export interface ConsoleView {
  /** Log a line the view says by itself, no command's answer, as an answer is logged. */
  readonly note: (text: string) => void;
  /** Start a line for the person to end: it is put in the field, the focus there, `part` (its last place in the line)
   * selected, to be written over. Nothing runs until Enter. The console is open by then. */
  readonly start: (line: string, part: string) => void;
  /** Take the log to its end, wherever the person had scrolled it, so that what is logged next is seen. */
  readonly toEnd: () => void;
}

/** Whether a scrolled box shows its end: its scrollTop, clientHeight and scrollHeight, within a pixel. */
export function atEnd(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
  return scrollTop + clientHeight >= scrollHeight - 1;
}

/**
 * Whether the log, measured just before a change, is to be scrolled to its end after it: while it is shown (a height
 * above zero), whether it is at its end now, whatever was last recorded; while it is hidden (it measures nothing),
 * `pinned`, whether it was at its end when last shown.
 */
export function stickToEnd(log: { readonly scrollTop: number; readonly clientHeight: number;
  readonly scrollHeight: number }, pinned: boolean): boolean {
  if (log.clientHeight > 0) return atEnd(log.scrollTop, log.clientHeight, log.scrollHeight);
  return pinned;
}

/**
 * Whether the log, last seen `before` px high and now `after` px high, is to be scrolled to its end now: when it was
 * pinned to its end and has just become visible (hidden before, a height of zero; shown now) or lower, which leaves its
 * last lines out of sight.
 */
export function endOnShow(before: number, after: number, pinned: boolean): boolean {
  return pinned && after > 0 && (!(before > 0) || after < before);
}

/** The text of an error as the panel and the console show it. */
const errorText = (result: { position: number; message: string }) =>
  `error at ${result.position}: ${result.message}`;

/** Wire the console, found by its DOM ids. */
export function mountConsole({ dispatch, onDispatch }: ConsoleOptions): ConsoleView {
  const consoleLog = $("console-log");
  const consoleInput = $<HTMLInputElement>("console-input");
  const echoLine = $("echo");
  /** How many times the echo was set: a final answer replaces the echo only if nothing was echoed since. */
  let echoes = 0;
  /** Say `> LINE · ANSWER` (or `> LINE · error at P: M`, marked echo-error) on the strip. */
  const showEcho = (line: string, result: ConsoleResult) => {
    echoLine.textContent = `> ${line} · ${result.ok ? result.text : errorText(result)}`;
    echoLine.classList.toggle("echo-error", !result.ok);
  };
  const echo = (line: string, result: ConsoleResult) => {
    const shown = ++echoes;
    showEcho(line, result);
    if (result.ok && result.later) {
      void finalOf(result.later).then((final) => {
        if (echoes === shown) showEcho(line, final);
      });
    }
  };
  /** The non-blank lines entered, newest last, and the one the input shows (history.length: a new line). */
  const history: string[] = [];
  let historyAt = 0;
  /** The line of each command line logged, as dispatched (without the '> '). */
  const commandLines = new WeakMap<Element, string>();
  /** Whether the log was at its end when last measured while shown: used while it is hidden (the console closed), when
   * it measures nothing, and as it gives way. */
  let pinned = true;
  /** The log's height and width when last seen: zero while hidden. */
  let seenHeight = consoleLog.clientHeight, seenWidth = consoleLog.clientWidth;
  /** A log pinned to its end that has become visible (the console opened) or lower, or whose lines wrap anew at another
   * width, shows its end: seen as it resizes, and before any change to it. */
  const reveal = () => {
    const height = consoleLog.clientHeight, width = consoleLog.clientWidth;
    const rewrapped = pinned && height > 0 && width !== seenWidth;
    if (rewrapped || endOnShow(seenHeight, height, pinned)) consoleLog.scrollTop = consoleLog.scrollHeight;
    seenHeight = height;
    seenWidth = width;
  };
  new ResizeObserver(reveal).observe(consoleLog);
  consoleLog.addEventListener("scroll", () => {
    reveal(); // a scroll of before a change of size, told after it, does not unpin the log
    if (consoleLog.clientHeight > 0) pinned = atEnd(consoleLog.scrollTop, consoleLog.clientHeight, consoleLog.scrollHeight);
  });
  /** Make a change to the log, then scroll it to its end if it was at its end just before the change. */
  const keepEnd = (change: () => void) => {
    reveal();
    const stick = stickToEnd(consoleLog, pinned);
    change();
    if (stick) consoleLog.scrollTop = consoleLog.scrollHeight;
    pinned = stick;
  };
  const logLine = (text: string, kind: string): HTMLElement => {
    const line = document.createElement("div");
    line.className = kind;
    line.textContent = text;
    keepEnd(() => consoleLog.append(line));
    return line;
  };
  /** Log `> LINE` (with the classes given), its line kept for a click. */
  const logCommand = (text: string, kind: string) => {
    commandLines.set(logLine(`> ${text}`, kind), text);
  };
  /** Log a line's response, or its error; a response with a final answer to come is replaced by it, when it comes. */
  const logResult = (result: ConsoleResult) => {
    if (!result.ok) {
      logLine(errorText(result), "console-error");
      return;
    }
    const logged = logLine(result.text, "console-response");
    if (!result.later) return;
    void finalOf(result.later).then((final) => keepEnd(() => {
      logged.className = final.ok ? "console-response" : "console-error";
      logged.textContent = final.ok ? final.text : errorText(final);
    }));
  };
  /** Run a line typed in the console, log it with its response and echo both; a blank line does nothing. */
  const enterCommand = (text: string) => {
    if (!text.trim()) return;
    history.push(text);
    historyAt = history.length;
    logCommand(text, "console-command");
    const result = dispatch(text);
    if (!result) return;
    echo(text, result);
    logResult(result);
  };
  // The lines run elsewhere, logged as typed ones are, marked, and echoed; the console's own are as typed, above.
  onDispatch((line, origin, result) => {
    if (origin === "console" || origin === "check" || result === null) return;
    logCommand(line, "console-command console-panel");
    logResult(result);
    echo(line, result);
  });
  // A click on a command line logged puts its line in the input, focused, to be edited or run again.
  consoleLog.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target.closest(".console-command") : null;
    const text = target ? commandLines.get(target) : undefined;
    if (text === undefined) return;
    consoleInput.value = text;
    consoleInput.focus();
  });
  consoleInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return; // held down on the strip, which it opened: what was half typed is not run
      const text = consoleInput.value;
      consoleInput.value = "";
      enterCommand(text);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      if (e.key === "ArrowUp" ? historyAt === 0 : historyAt === history.length) return;
      historyAt += e.key === "ArrowUp" ? -1 : 1;
      consoleInput.value = history[historyAt] ?? "";
    }
  });
  return {
    note: (text) => { logLine(text, "console-response"); },
    start: (line, part) => {
      historyAt = history.length;
      consoleInput.value = line;
      consoleInput.focus();
      const at = line.lastIndexOf(part);
      consoleInput.setSelectionRange(at, at + part.length);
    },
    toEnd: () => {
      pinned = true;
      consoleLog.scrollTop = consoleLog.scrollHeight;
    },
  };
}
