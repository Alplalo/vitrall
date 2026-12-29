// The styling of a scene, by its texts: what a scene that is not kept whole (app/parked.ts: one with a calculation, or
// let go for the atoms kept) comes back with. Leaving a scene (another one
// opened) saves its base style, its rules (their settings, texts and off flags), its selection's text, its named sets (their names
// and texts) and its front clipping plane under its key (app/opening.ts), its texts as they are beside the names the
// objects had; opening it again restores them, the texts written once for the name it is opened with (reopenedStyling),
// the rules, the selection and the sets evaluated again by them on the scene as installed now, a text that no longer
// evaluates dropped without an error (a set that selects no atoms too), and the scene framed with the rules restored. A scene opened for the first time starts from the style it is given,
// with no rules, no selection, no sets and no plane. No DOM and no GPU here.
import { build, type Built } from "../core/palette.ts";
import type { Rule, RuleSetting, Style } from "../core/style.ts";
import type { Scene } from "../core/scene.ts";
import { renameObjects } from "../core/rename_objects.ts";
import { selectAtoms, selectionSummary } from "../core/select.ts";
import type { Origin } from "./origin.ts";
import type { SessionSelection, SessionSet } from "./session.ts";

/**
 * A rule as saved: its setting (of any kind: show, representation, colour, scheme, cartoon, opacity; a colour, scheme
 * or opacity rule's part kept), the text that selected its atoms (no mask, built again on restore), and whether it is
 * off (`off: true`; on when absent).
 */
export type SavedRule = RuleSetting & { readonly text: string; readonly off?: true };

/** A scene's styling as saved when it was left. */
export interface SceneStyling {
  /** The base style: the very object the session held. */
  readonly style: Style;
  /** The rules, in order: their settings, texts and off flags only. */
  readonly rules: readonly SavedRule[];
  /** The selection's text, or null when there was none. */
  readonly selection: string | null;
  /** The named sets, in the order defined: their names and texts only. */
  readonly sets: readonly { readonly name: string; readonly text: string }[];
  /** The front clipping plane (camera.front), or null. */
  readonly front: number | null;
  /** The objects open as it was left, in order, then the closed ones atoms were moved to, which its texts' names are
   * read among: their names then, and which of them is the scene's own. Absent: its texts name none. */
  readonly objects?: readonly { readonly name: string; readonly own: boolean }[];
}

/** A scene's styling as it is to be installed: the rules, the selection and the sets evaluated on its scene. */
export interface RestoredStyling {
  readonly style: Style;
  readonly rules: readonly Rule[];
  readonly selection: SessionSelection | null;
  readonly sets: readonly SessionSet[];
  readonly front: number | null;
}

/** Whether two base styles set the same values (an opening keeps the style object when they do). */
export function sameStyle(a: Style, b: Style): boolean {
  return a.representation === b.representation && a.color === b.color && a.showWater === b.showWater
    && a.showIons === b.showIons && a.showHydrogens === b.showHydrogens && a.thickness === b.thickness;
}

/** A rule's setting (a colour or scheme rule's part when it has one) and text, and its off flag when it is off, without
 * its mask. */
function savedRule(rule: SavedRule): SavedRule {
  const part = (rule.kind === "color" || rule.kind === "scheme" || rule.kind === "opacity") && rule.part !== undefined
    ? { part: rule.part } : {};
  return (rule.off ? { kind: rule.kind, value: rule.value, ...part, text: rule.text, off: true }
    : { kind: rule.kind, value: rule.value, ...part, text: rule.text }) as SavedRule;
}

/**
 * The styling to save of a scene being left: the base style, the rules' settings and texts, the selection's text, the
 * sets' names and texts and the plane; beside its texts, kept as they are, the objects' names, the first one's the
 * scene's own, then those of the closed objects atoms were moved to (Session.closed), which its texts may say too.
 */
export function savedStyling(state: { readonly style: Style; readonly rules: readonly Rule[];
  readonly selection: SessionSelection | null; readonly sets: readonly SessionSet[];
  readonly objects: readonly { readonly name: string }[];
  readonly closed?: readonly { readonly name: string; readonly origin: Origin; readonly was?: string }[] },
  front: number | null): SceneStyling {
  // A closed one renamed since (another given its name) is said by the texts under the name it was closed with too.
  const moved = (state.closed ?? []).filter(({ origin }) => origin.kind === "copy" && origin.left !== undefined)
    .flatMap(({ name, was }) => (was === undefined ? [name] : [name, was]));
  return { style: state.style, rules: state.rules.map(savedRule), selection: state.selection?.text ?? null,
    sets: state.sets.map((s) => ({ name: s.name, text: s.text })), front,
    objects: [...state.objects.map(({ name }, k) => ({ name, own: k === 0 })),
      ...moved.map((name) => ({ name, own: false }))] };
}

/**
 * The styling as the scene is opened again with its object named `name`: its texts written for it (renameObjects), the
 * scene's own object becoming `name` and the others open beside it gone.
 */
export function reopenedStyling(styling: SceneStyling, name: string): SceneStyling {
  const names = (styling.objects ?? []).map((o) => ({ name: o.name, becomes: o.own ? [name] : [] }));
  const rewrite = (text: string) => renameObjects(text, names);
  return { ...styling, rules: styling.rules.map((rule) => ({ ...rule, text: rewrite(rule.text) })),
    selection: styling.selection === null ? null : rewrite(styling.selection),
    sets: styling.sets.map(({ name, text }) => ({ name, text: rewrite(text) })) };
}

/**
 * The rules, each on what its text selects in the scene (selectAtoms), in order, an off one still off; a rule whose
 * text no longer evaluates is dropped without an error. For the restore of a scene, whose atoms are not kept: as a pose
 * is shown they are, and what becomes of them is kept_text.ts's keptAcrossScenes.
 */
export function reevaluateRules(rules: readonly SavedRule[], scene: Scene): Rule[] {
  const out: Rule[] = [];
  for (const rule of rules) {
    let mask: Uint8Array;
    try {
      mask = selectAtoms(scene, rule.text);
    } catch {
      continue;
    }
    out.push({ ...savedRule(rule), mask });
  }
  return out;
}

/**
 * The selection the text selects in the scene, or null when it no longer evaluates (or there is no text).
 */
export function reevaluateSelection(text: string | null, scene: Scene): SessionSelection | null {
  if (text === null) return null;
  let mask: Uint8Array;
  try {
    mask = selectAtoms(scene, text);
  } catch {
    return null;
  }
  return { scene, mask, ...selectionSummary(scene, mask), text };
}

/**
 * The sets, each on what its text selects in the scene, in order; one whose text no longer evaluates, or selects no
 * atoms, is dropped without an error.
 */
export function reevaluateSets(sets: readonly { readonly name: string; readonly text: string }[],
                               scene: Scene): SessionSet[] {
  const out: SessionSet[] = [];
  for (const { name, text } of sets) {
    const selection = reevaluateSelection(text, scene);
    if (selection && selection.atoms > 0) out.push({ ...selection, name });
  }
  return out;
}

/**
 * The styling to install a scene with: the saved one, its rules, selection and sets evaluated on the scene; for a
 * scene with none saved (opened for the first time), the style `first` with no rules, no selection, no sets and no
 * plane.
 */
export function restoreStyling(saved: SceneStyling | undefined, scene: Scene, first: Style): RestoredStyling {
  if (!saved) return { style: first, rules: [], selection: null, sets: [], front: null };
  return {
    style: saved.style,
    rules: reevaluateRules(saved.rules, scene),
    selection: reevaluateSelection(saved.selection, scene),
    sets: reevaluateSets(saved.sets, scene),
    front: saved.front,
  };
}

/**
 * The bounds a scene opened is framed with, before the view takes in the licorice of the cartoon's undrawn residues:
 * with rules (restored), those of build() in the style with them, so a visibility rule frames only what it leaves
 * drawn; with none, the bounds given (the base style's build).
 */
export function restoredBounds(scene: Scene, style: Style, rules: readonly Rule[],
                               bounds: Built["bounds"]): Built["bounds"] {
  return rules.length > 0 ? build(scene, style, rules).bounds : bounds;
}

/** The styling saved of each scene left, by its key. */
export class SceneStates {
  readonly #saved = new Map<string, SceneStyling>();

  /** Keep the styling of the scene `name`, replacing what was kept of it. */
  save(name: string, styling: SceneStyling): void {
    this.#saved.set(name, styling);
  }

  /** The styling kept of the scene `name`, or undefined when it was never left. */
  saved(name: string): SceneStyling | undefined {
    return this.#saved.get(name);
  }

  /** Keep nothing of the scene `name` (it is started anew). */
  forget(name: string): void {
    this.#saved.delete(name);
  }
}

/** How many of a scene's objects are named before the others are only counted. */
const NAMED = 3;

/** The objects of a scene, as the scene menu and the status line say them: 'mio + 4G73', and past three
 * 'mio + 4G73 + 1ABC + 2 more'. */
export function namesText(objects: readonly { readonly name: string }[]): string {
  const more = objects.length - NAMED, named = objects.slice(0, NAMED).map((o) => o.name);
  return [...named, ...(more > 0 ? [`${more} more`] : [])].join(" + ");
}
