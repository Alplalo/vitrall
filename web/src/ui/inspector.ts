// The right panel's two tabs, Style (`item`) and Figure, each showing its own (#inspector-item, #inspector-figure). A press
// on a tab shows it; on the tab list the arrows, Home and End go from one to the other. The panel itself is shown or hidden
// as `ui right on|off` does (ui/dock.ts): `ui inspector item|figure` shows the tab, and the panel if it was hidden;
// `ui inspector fold` and `close` hide it. The tab chosen stays while the panel is hidden.
import type { InspectorChoice } from "../session/ui_commands.ts";
import { $ } from "./dom.ts";

/** The tabs, Style first (the default). */
export const INSPECTOR_TABS = ["item", "figure"] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];

/** The ui command's answer: 'inspector docked, item', or 'inspector rail, closed' while the panel is hidden. */
export function inspectorAnswer(shown: boolean, tab: InspectorTab): string {
  return shown ? `inspector docked, ${tab}` : "inspector rail, closed";
}

/** The tab an arrow, Home or End key moves to from `tab`, or null for another key. */
export function tabAfterKey(tab: InspectorTab, key: string): InspectorTab | null {
  const k = INSPECTOR_TABS.indexOf(tab), n = INSPECTOR_TABS.length;
  if (key === "ArrowRight" || key === "ArrowDown") return INSPECTOR_TABS[(k + 1) % n] ?? null;
  if (key === "ArrowLeft" || key === "ArrowUp") return INSPECTOR_TABS[(k + n - 1) % n] ?? null;
  if (key === "Home") return INSPECTOR_TABS[0];
  if (key === "End") return INSPECTOR_TABS[n - 1] ?? null;
  return null;
}

export interface InspectorOptions {
  /** Whether the right panel is shown. */
  readonly shown: () => boolean;
  /** Show the right panel or hide it. */
  readonly show: (on: boolean) => void;
}

/** The mounted tabs: the ui command's answer, and what it asks for done (the answer after). */
export interface Inspector {
  readonly answer: () => string;
  readonly show: (what: InspectorChoice) => string;
}

/** Wire the tabs, #tab-item and #tab-figure, and what each shows, found by their DOM ids: Style shown first. */
export function mountInspector({ shown, show }: InspectorOptions): Inspector {
  const tabs: Record<InspectorTab, HTMLButtonElement> = { item: $("tab-item"), figure: $("tab-figure") };
  const panels: Record<InspectorTab, HTMLElement> = { item: $("inspector-item"), figure: $("inspector-figure") };
  let chosen: InspectorTab = "item";
  /** The tab reached with the Tab key. */
  const stop = (at: InspectorTab) => {
    for (const tab of INSPECTOR_TABS) tabs[tab].tabIndex = tab === at ? 0 : -1;
  };
  const choose = (at: InspectorTab) => {
    chosen = at;
    stop(at);
    for (const tab of INSPECTOR_TABS) {
      tabs[tab].setAttribute("aria-selected", String(tab === at));
      panels[tab].hidden = tab !== at;
    }
  };
  for (const tab of INSPECTOR_TABS) {
    tabs[tab].addEventListener("click", () => choose(tab));
    tabs[tab].addEventListener("keydown", (e) => {
      // Space presses the tab, as on any button, instead of playing or pausing; the arrows move between the tabs, not
      // through frames or poses.
      if (e.key === " ") {
        e.stopPropagation();
        return;
      }
      const next = tabAfterKey(tab, e.key);
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      stop(next);
      tabs[next].focus();
    });
  }
  choose(chosen);

  const answer = () => inspectorAnswer(shown(), chosen);
  return { answer, show: (what) => {
    if (what === "item" || what === "figure") choose(what);
    show(what === "item" || what === "figure");
    return answer();
  } };
}
