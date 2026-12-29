// Style's Interactions section (#interactions-panel), there only while some are drawn: the interactions the engine found
// for the last `interactions SEL` (session.interactions), legible and usable from the panel:
// - two buttons: `#interactions-run` dispatches `interactions selected` (disabled with no selection), `#interactions-off`
//   dispatches `interactions off`;
// - under them, a checkbox (`#interactions-partners`) "Show the partners as sticks", ticked while the partners are on
//   (session.interactionPartners), dispatching `interactions partners on|off`; under it, `#interactions-distances`
//   "Show distances", ticked while the distances are written on the lines (session.interactionDistances),
//   dispatching `interactions distances on|off`; under it, `#interactions-possible` "Show the possible ones", ticked while
//   those only possible are shown (session.interactionPossible), dispatching `interactions possible on|off`, and hidden
//   while the result has none. Unticked, they have no place in the legend, the list or the heading's count;
// - a legend (`#interactions-legend`): one item per type present, in TYPE_ORDER, with a
//   square of its colour (INTERACTION_COLOURS), its readable name and its count;
// - a list (`#interactions-list`): one row per interaction, in the console's order, 'H-bond · ASP 189 OD1 → BEN 1 N1 ·
//   2.9 Å', with ' · in the salt bridge' and ' · possible' as the answer's lines, each starting with its colour square; a
//   click on a row dispatches a `select` line for both residues, by their legible expressions; at most ROW_CAP rows, then
//   one saying how many more there are. Before them, one with the hydrogens placed, if any, as the answer says it.
// The section follows each result and its removal through the notification the interaction commands' host gives.
// It folds as Style rules does (the shared section fold, ui/section_fold.ts): the heading's count
// `#interactions-count` ('12 interactions', '1 interaction', empty while none are drawn), the fold button
// `#interactions-fold`, the body `#interactions-body` (all under the heading) and localStorage
// "vitrall.interactions-fold".
import { INTERACTION_COLOURS, interactionSegments } from "../core/interaction_lines.ts";
import { residueNumber, type Scene } from "../core/scene.ts";
import type { Interactions } from "../session/interaction_commands.ts";
import { atomsLabel, eventsShown, possibleText, saltText, TYPE_ORDER } from "../session/interaction_texts.ts";
import { levelExpression } from "../session/pick_commands.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { countText, mountSectionFold, type SectionFoldSpec } from "./section_fold.ts";

/** One interaction, with the scene's indices, as session.interactions keeps it. */
export type InteractionEvent = Interactions["events"][number];

/** Where the section's fold is remembered between visits. */
export const INTERACTIONS_FOLD_KEY = "vitrall.interactions-fold";

/** The Interactions section's fold. */
export const INTERACTIONS_FOLD: SectionFoldSpec = {
  label: "Interactions", what: "the interactions", button: "interactions-fold", body: "interactions-body",
  count: "interactions-count", key: INTERACTIONS_FOLD_KEY,
};

/** The count in the heading: '' with none drawn, '1 interaction', '12 interactions'. */
export function interactionsCountText(count: number): string {
  return countText(count, "interaction", "interactions");
}

/** Each type's readable name. */
export const TYPE_NAMES: Readonly<Record<string, string>> = {
  hbond: "H-bond",
  salt_bridge: "salt bridge",
  salt_bridge_water: "salt bridge via water",
  hydrophobic: "hydrophobic",
  pi_stacking: "π-stacking",
  pi_t: "T-shaped π",
  cation_pi: "cation–π",
  halogen: "halogen bond",
  metal: "metal",
  water_bridge: "water bridge",
  water_bridge2: "two-water bridge",
  contact: "contact",
};

/** The most rows listed; a last row says how many more there are. */
export const ROW_CAP = 200;
/** The buttons' lines and titles. */
export const RUN_LINE = "interactions selected";
export const OFF_LINE = "interactions off";
export const RUN_TITLE = `Find what holds the selection's residues to their surroundings · ${RUN_LINE}`;
export const OFF_TITLE = `Remove the interactions drawn · ${OFF_LINE}`;
/** The partners checkbox's line: the one a click sends, from the state shown (on: ticked). */
export function partnersLine(on: boolean): string {
  return `interactions partners ${on ? "off" : "on"}`;
}
/** The partners checkbox's title, 'WHAT IT DOES · LINE', from the state shown (on: ticked). */
export function partnersTitle(on: boolean): string {
  return on
    ? `Stop drawing the interactions' residues and bridging waters as sticks · ${partnersLine(on)}`
    : `Draw the interactions' residues and bridging waters as sticks · ${partnersLine(on)}`;
}
/** The distances checkbox's line: the one a click sends, from the state shown (on: ticked). */
export function distancesLine(on: boolean): string {
  return `interactions distances ${on ? "off" : "on"}`;
}
/** The distances checkbox's title, 'WHAT IT DOES · LINE', from the state shown (on: ticked). */
export function distancesTitle(on: boolean): string {
  return on
    ? `Stop writing each interaction's distance on its line · ${distancesLine(on)}`
    : `Write each interaction's distance on its line · ${distancesLine(on)}`;
}
/** The possible ones' checkbox's line: the one a click sends, from the state shown (on: ticked). */
export function possibleLine(on: boolean): string {
  return `interactions possible ${on ? "off" : "on"}`;
}
/** The possible ones' checkbox's title, 'WHAT IT DOES · LINE', from the state shown (on: ticked). */
export function possibleTitle(on: boolean): string {
  return `${on ? "Hide" : "Show"} the interactions that are only possible: they depend on a hydrogen the file does not have · `
    + possibleLine(on);
}
/** A row's title: what a click does (its line is built only then). */
export const ROW_TITLE = "Select both residues";

/** A type's readable name ('H-bond'), or the type itself for one the table does not name. */
export function typeName(type: string): string {
  return TYPE_NAMES[type] ?? type;
}

/** A type's colour (sRGB hex), the lines' (INTERACTION_COLOURS), or null for a type drawn in none. */
export function typeColour(type: string): string | null {
  return INTERACTION_COLOURS[type] ?? null;
}

/** One item of the legend: a type present, its name, its colour and how many interactions of it there are. */
export interface LegendItem {
  type: string;
  name: string;
  colour: string | null;
  count: number;
}

/** A type's place in the legend: TYPE_ORDER's, then any other type. */
function rank(type: string): number {
  const k = TYPE_ORDER.indexOf(type);
  return k >= 0 ? k : TYPE_ORDER.length;
}

/** The legend's items: one per type present, in TYPE_ORDER (any other type after them, by name), with its count. */
export function legendItems(events: readonly Pick<InteractionEvent, "type">[]): LegendItem[] {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  return [...counts.keys()]
    .sort((x, y) => rank(x) - rank(y) || (x < y ? -1 : x > y ? 1 : 0))
    .map((type) => ({ type, name: typeName(type), colour: typeColour(type), count: counts.get(type) ?? 0 }));
}

/** A legend item's text: 'H-bond 3'. */
export function legendText(item: LegendItem): string {
  return `${item.name} ${item.count}`;
}

/** A residue as the row names it: 'ASP 189'; '?' when the scene has no such residue. */
function residueText(scene: Scene, r: number): string {
  if (!(Number.isInteger(r) && r >= 0 && r < scene.header.residues)) return "?";
  return `${scene.header.names.residues[scene.residueNames[r]]} ${residueNumber(scene, r)}`;
}

/** A row's text: 'H-bond · ASP 189 OD1 → BEN 1 N1 · 2.9 Å[ · in the salt bridge][ · possible]'. */
export function rowText(scene: Scene, e: InteractionEvent): string {
  const d = e.d === null || !Number.isFinite(e.d) ? "?" : e.d.toFixed(1);
  return `${typeName(e.type)} · ${residueText(scene, e.ra)} ${atomsLabel(scene, e.atoms_a, e.at_a)} → ` +
    `${residueText(scene, e.rb)} ${atomsLabel(scene, e.atoms_b, e.at_b)} · ${d} Å${saltText(e)}${possibleText(e)}`;
}

/** The first atom of residue r in the scene, or -1. */
function firstAtom(scene: Scene, r: number): number {
  if (!(Number.isInteger(r) && r >= 0 && r < scene.header.residues)) return -1;
  for (let i = 0; i < scene.header.atoms; i++) if (scene.residueIndex[i] === r) return i;
  return -1;
}

/** Residue r's legible expression ('chain A and resn ASP and resi 189', pick_commands.ts's levelExpression at the
 * residue level), or null when the scene has no such residue. */
export function residueExpression(scene: Scene, r: number): string | null {
  const atom = firstAtom(scene, r);
  return atom < 0 ? null : levelExpression(scene, atom, "residue");
}

/** The line a click on a row dispatches: both residues selected, 'select (chain A and resn ASP and resi 189) or (resn
 * BEN and resi 1)'; one residue alone when both sides are the same or one is missing; null when neither is there. */
export function selectLine(scene: Scene, e: InteractionEvent): string | null {
  const a = residueExpression(scene, e.ra);
  const b = e.rb === e.ra ? null : residueExpression(scene, e.rb);
  if (a !== null && b !== null) return `select (${a}) or (${b})`;
  const one = a ?? b;
  return one === null ? null : `select ${one}`;
}

/** Whether a row can select its residues (selectLine not null), told cheaply: either side is a residue of the scene. */
export function selectable(scene: Scene, e: Pick<InteractionEvent, "ra" | "rb">): boolean {
  const residue = (r: number) => Number.isInteger(r) && r >= 0 && r < scene.header.residues;
  return residue(e.ra) || residue(e.rb);
}

/** The rows listed, at most `cap`, and how many more there are. */
export function cappedRows<T>(events: readonly T[], cap = ROW_CAP): { rows: T[]; more: number } {
  return { rows: events.slice(0, cap), more: Math.max(0, events.length - cap) };
}

/** The last row's text when some are not listed: '37 more not listed'. */
export function moreText(more: number): string {
  return `${more} more not listed`;
}

/** The first row's text when hydrogens were placed: what the answer's first line ends with. */
export function placedRow(placed: string): string {
  return placed.replace(/^ · /, "");
}

/** Whether interactions are drawn: a result with at least one line on its scene's positions (interactionSegments, as
 * the lines are drawn: an event of incomplete geometry draws none). */
export function drawnInteractions(result: Interactions | undefined): result is Interactions {
  if (result === undefined || result.events.length === 0) return false;
  const { scene, events } = result;
  return interactionSegments(events, scene.positions, scene.header.atoms).length > 0;
}

export interface InteractionsPanelOptions {
  /** The selection (the run button) and session.interactions (the legend and the list). */
  readonly session: Session;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
}

/** A colour square, its colour the inline custom property --interaction. */
function square(colour: string | null): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "interaction-square";
  span.setAttribute("aria-hidden", "true");
  if (colour !== null) span.style.setProperty("--interaction", colour);
  return span;
}

/**
 * Wire the section's buttons, found by their DOM ids, to the session's selection, and return the function that shows
 * session.interactions as it is now: the interaction commands' host calls it on each change.
 */
export function mountInteractionsPanel({ session, dispatch }: InteractionsPanelOptions): () => void {
  const run = $<HTMLButtonElement>("interactions-run");
  const off = $<HTMLButtonElement>("interactions-off");
  const legend = $("interactions-legend");
  const list = $("interactions-list");
  const section = $("interactions-panel");
  // The section folds away (its body hidden), as the browser remembers; its heading counts the interactions drawn.
  const showCount = mountSectionFold(INTERACTIONS_FOLD);
  run.title = RUN_TITLE;
  off.title = OFF_TITLE;
  run.onclick = () => dispatch(RUN_LINE);
  off.onclick = () => dispatch(OFF_LINE);
  // The partners checkbox: its click sends the line for the state it had (the box shows the session's after it).
  const partners = $<HTMLInputElement>("interactions-partners");
  const partnersLabel = partners.closest("label");
  const showPartners = () => {
    const on = session.interactionPartners !== false;
    partners.checked = on;
    const title = partnersTitle(on);
    partners.title = title;
    if (partnersLabel) partnersLabel.title = title;
  };
  partners.onchange = () => {
    dispatch(partnersLine(!partners.checked));
    showPartners();
  };
  showPartners();
  // The distances checkbox, under it, likewise.
  const distances = $<HTMLInputElement>("interactions-distances");
  const distancesLabel = distances.closest("label");
  const showDistances = () => {
    const on = session.interactionDistances !== false;
    distances.checked = on;
    const title = distancesTitle(on);
    distances.title = title;
    if (distancesLabel) distancesLabel.title = title;
  };
  distances.onchange = () => {
    dispatch(distancesLine(!distances.checked));
    showDistances();
  };
  showDistances();
  // The possible ones' checkbox, under it, likewise; its row there only while the result has some.
  const possible = $<HTMLInputElement>("interactions-possible");
  const possibleLabel = possible.closest("label"), possibleRow = $("interactions-possible-row");
  const showPossible = () => {
    const on = session.interactionPossible !== false;
    possible.checked = on;
    const title = possibleTitle(on);
    possible.title = title;
    if (possibleLabel) possibleLabel.title = title;
    possibleRow.hidden = !session.interactions?.events.some((e) => e.possible);
  };
  possible.onchange = () => {
    dispatch(possibleLine(!possible.checked));
    showPossible();
  };
  showPossible();

  // The run button: enabled while the installed scene has a selection of some atoms.
  const showRun = () => {
    const selection = session.selection;
    const disabled = !(selection && selection.scene === session.installed && selection.atoms > 0);
    if (run.disabled !== disabled) run.disabled = disabled;
  };
  session.on("selection", showRun);
  session.on("scene", showRun);
  showRun();

  /** The result shown, by identity, and whether with its possible ones: the same is not listed again. */
  let shown: Interactions | undefined, whole = true;
  const show = () => {
    showPartners();
    showDistances();
    showPossible();
    const result = session.interactions;
    const drawn = drawnInteractions(result); // with those only possible, hidden or not: the way back to them stays
    const events = drawn ? eventsShown(session, result.events) : [];
    off.disabled = !drawn;
    legend.hidden = !drawn;
    list.hidden = !drawn;
    section.hidden = !drawn;
    showCount(interactionsCountText(events.length));
    const listed = drawn ? result : undefined, all = session.interactionPossible !== false;
    if (listed === shown && all === whole) return;
    shown = listed;
    whole = all;
    if (!listed) {
      legend.replaceChildren();
      list.replaceChildren();
      return;
    }
    legend.replaceChildren(...legendItems(events).map((item) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "interaction-name";
      name.textContent = item.name;
      const count = document.createElement("span");
      count.className = "interaction-count";
      count.textContent = String(item.count);
      li.append(square(item.colour), name, count);
      return li;
    }));
    const scene = listed.scene;
    const { rows, more } = cappedRows(events);
    const items = rows.map((e) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = rowText(scene, e);
      li.append(square(typeColour(e.type)), text);
      if (selectable(scene, e)) {
        // The select line is built only when the row is activated: levelExpression searches the scene, too much work
        // for every row of every result (a pose or a frame brings a new one).
        const activate = () => {
          const line = selectLine(scene, e);
          if (line !== null) dispatch(line);
        };
        li.title = ROW_TITLE;
        li.tabIndex = 0;
        li.setAttribute("role", "button");
        li.onclick = activate;
        li.onkeydown = (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          activate();
        };
      }
      return li;
    });
    if (more > 0) {
      const li = document.createElement("li");
      li.className = "interactions-more";
      li.textContent = moreText(more);
      items.push(li);
    }
    if (listed.placed) {
      const li = document.createElement("li");
      li.className = "interactions-more"; // no interaction: said as that row is, and not counted
      li.textContent = placedRow(listed.placed);
      items.unshift(li);
    }
    list.replaceChildren(...items);
  };
  show();
  return show;
}
