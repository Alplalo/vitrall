// The dock, under the view: the run's bar while there are frames (ui/playback_bar.ts shows and hides it), the strip
// (#console-strip) and the console, a drawer that the strip's button, #console-toggle, opens and closes. A press on the
// strip opens it with the focus in its field, and the same closes it; Escape inside it closes it, the focus back on the
// strip, and goes no further. `ui dock console|close` (session/ui_commands.ts) opens and closes it, the focus left where
// it is. Closed, the console is only hidden: its log, what was half typed and the history stay (ui/console_view.ts).
// The status, on the strip, is read or is not there: with too little room for it (noRoom) it has the class `no-room`, and
// the skin shows neither it nor the rule before it.
//
// The panels beside the view, left (the scenes) and right (Style and Figure), are shown or hidden by `ui left|right on|off`:
// one hidden leaves its column to the view. The layouts: default (both panels), clear (only the image: neither panel, but
// the title bar and all that is under the view) and full (both panels, and the console open). A panel asked for in the
// clear layout ends it: the layout is default then, the other panel hidden still.
//
// On <body>, `data-dock` is "closed" or "console", `data-layout` "default", "clear" or "full", and `data-left` and
// `data-right` "on" or "off". What index.html puts in
// the dock never moves, in any skin. A skin's stylesheets change the log's lines (their font and height) without
// scrolling it: a log shown at its end when the skin changes shows its end once each new stylesheet has loaded
// (keepLogEnd).
import type { DockChoice, LayoutName, Side } from "../session/ui_commands.ts";
import { atEnd } from "./console_view.ts";
import { $ } from "./dom.ts";

/** The ui command's answer, the console open or not: 'dock console' or 'dock closed'. */
export function dockAnswer(open: boolean): string {
  return `dock ${open ? "console" : "closed"}`;
}

/** The fewest letters of the status worth reading, but for one shorter. */
const LEAST = 10;

/** Whether a status of `length` letters, `whole` px wide in `room` px, is not to be seen: with room for fewer than ten of
 * them, or than all of a shorter one. The widths are whole pixels: one more is no less room. */
export function noRoom(length: number, room: number, whole: number): boolean {
  return whole > room + 1 && room * length < Math.min(LEAST, length) * whole;
}

/** What is shown of the page around the view: each panel, the console, and whether the layout is clear. */
export interface PageShown {
  readonly left: boolean;
  readonly right: boolean;
  readonly console: boolean;
  readonly clear: boolean;
}

/** The mounted dock: the ui command's answers, the console opened or closed, a panel shown or hidden, and the layout asked
 * for or set (each answering the state after). */
export interface Dock {
  readonly answer: () => string;
  /** Open the console or close it, without taking the focus; the state after. The timeline, a script's of before,
   * changes nothing: the state, or null when refused, on a scene without frames. */
  readonly show: (what: DockChoice) => string | null;
  readonly layout: () => string;
  readonly setLayout: (name: LayoutName) => string;
  /** Show the panel of a side or hide it, or only say it (null): 'left panel on' or 'left panel off'. */
  readonly panel: (side: Side, on: boolean | null) => string;
  /** What is shown now. */
  readonly page: () => PageShown;
  /** Run `apply` (a skin linked: its stylesheets' links changed); a console log shown at its end before shows its end
   * after, and again as each new stylesheet loads. */
  readonly keepLogEnd: (apply: () => void) => void;
}

/** Wire the strip's button and Escape in the console, found by their DOM ids, and show the console closed, both panels and
 * the default layout on the page. */
export function mountDock(): Dock {
  const body = document.body;
  const toggle = $<HTMLButtonElement>("console-toggle");
  const arrow = $("console-arrow");
  const panel = $("console");
  const input = $<HTMLInputElement>("console-input");
  const consoleLog = $("console-log");
  /** The links of the skin's stylesheets (ui/skins.ts sets their href). */
  const skinLinks = [$<HTMLLinkElement>("skin-tokens"), $<HTMLLinkElement>("skin")];
  let layout: LayoutName = "default";

  // Looked at as its room changes, and as its text does in the same room; the skin leaves a status hidden its place, so
  // that hiding it changes neither.
  const status = $("status");
  const lookAtStatus = () => {
    const before = Number.parseFloat(getComputedStyle(status).paddingLeft);
    status.classList.toggle("no-room",
      noRoom(status.textContent?.length ?? 0, status.clientWidth - before, status.scrollWidth - before));
  };
  new ResizeObserver(lookAtStatus).observe(status);
  new MutationObserver(lookAtStatus).observe(status, { childList: true, characterData: true, subtree: true });

  const isOpen = () => !panel.hidden;
  const setOpen = (open: boolean) => {
    panel.hidden = !open;
    body.dataset.dock = open ? "console" : "closed";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = open ? "Close the console" : "Open the console, to type commands";
    arrow.textContent = open ? "▾" : "▴";
  };
  const panels: Record<Side, boolean> = { left: true, right: true };
  const setPanel = (side: Side, on: boolean) => {
    panels[side] = on;
    body.dataset[side] = on ? "on" : "off";
  };
  const sidePanel = (side: Side, on: boolean | null): string => {
    if (on !== null) setPanel(side, on);
    if (on && layout === "clear") {
      layout = "default";
      body.dataset.layout = layout;
    }
    return `${side} panel ${panels[side] ? "on" : "off"}`;
  };
  const setLayout = (name: LayoutName): string => {
    layout = name;
    body.dataset.layout = name;
    setPanel("left", name !== "clear");
    setPanel("right", name !== "clear");
    if (name === "full") setOpen(true);
    return `layout ${name}`;
  };

  // Enter and Space press it too, as any button; the window's keys leave them to it (ui/keymap.ts).
  toggle.addEventListener("click", () => {
    setOpen(!isOpen());
    if (isOpen()) input.focus();
  });
  // Stopped here, before the pick, which Escape clears.
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    toggle.focus();
  });
  const keepLogEnd = (apply: () => void) => {
    // Measured before the links change; a hidden log (measuring nothing) shows its end when shown again, if it was
    // pinned there (ui/console_view.ts, endOnShow).
    const end = consoleLog.clientHeight > 0
      && atEnd(consoleLog.scrollTop, consoleLog.clientHeight, consoleLog.scrollHeight);
    const before = skinLinks.map((link) => link.getAttribute("href"));
    apply();
    if (!end) return;
    const toEnd = () => { consoleLog.scrollTop = consoleLog.scrollHeight; };
    skinLinks.forEach((link, i) => {
      if (link.getAttribute("href") !== before[i]) link.addEventListener("load", toEnd, { once: true });
    });
    toEnd();
  };
  body.dataset.layout = layout;
  setPanel("left", true);
  setPanel("right", true);
  setOpen(false);

  return {
    answer: () => dockAnswer(isOpen()),
    show: (what) => {
      if (what === "timeline" && $("playback").hidden) return null;
      if (what !== "timeline") setOpen(what === "console");
      return dockAnswer(isOpen());
    },
    layout: () => `layout ${layout}`,
    setLayout,
    panel: sidePanel,
    page: () => ({ ...panels, console: isOpen(), clear: layout === "clear" }),
    keepLogEnd,
  };
}
