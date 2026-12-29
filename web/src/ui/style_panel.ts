// How the target is drawn (Style's Draw as, and the schemes and the opacity of Colour and opacity), the sticks' thickness,
// the looks and the Figure tab's Look (the looks, the background's menu, the outline and shadows boxes), each dispatching a
// command.
// The representation buttons and the menu of the schemes act on the selection while there is one on the installed scene
// (`draw KEY, selected`, `color KEY, selected`), else on everything, whose base style they change (`style KEY`,
// `scheme KEY`); their lines and titles are pure (panelLine, panelTitle), without DOM. The schemes and the Opacity slider
// act on the part of the target chosen (ui/part.ts: `color KEY, selected, cartoon`, `opacity N, all, surface`), and show
// what that part has; Draw as knows nothing of it. The slider rewrites the rule it made last while that is still the last
// rule, on the target's text, part and atoms (opacitySliderLine, sliderRewrites). Under it, how many style rules are in
// force (rulesNote). The thickness is the whole scene's.
import { nucleotideAtoms } from "../core/cartoon.ts";
import { backgroundName, type ModifiableLook, outlineOn, shadowsOn, unlistedBackground } from "../core/figure.ts";
import { type SelectionStyle, selectionStyle, sharedOpacity, shownAtoms } from "../core/palette.ts";
import { anchorsOf, IN_RIBBON, resolve, SEEN } from "../core/resolve.ts";
import type { Scene } from "../core/scene.ts";
import { type ColorMode, type Representation, REPRESENTATION_NAMES, type Rule, SCHEME_NAMES, type Style }
  from "../core/style.ts";
import type { SurfaceMesh } from "../core/surface.ts";
import type { SurfaceColoring } from "../core/surface_color.ts";
import { inSentence, SCHEME_WORDS } from "../session/actions.ts";
import type { DrawnNow } from "../session/answers.ts";
import type { Partners } from "../session/interaction_commands.ts";
import type { Session } from "../session/session.ts";
import { $ } from "./dom.ts";
import { type Part, type PartChoice, partSaid, partWords, rulePart } from "./part.ts";
import { editText, opacityLine } from "./rules_list.ts";

/** What they act on: the selection on the installed scene, or with none everything. */
export type PanelTarget = "selection" | "none";

/** The two groups that follow the selection: the representation buttons, and the menu of the schemes. */
export type PanelGroup = "representation" | "color";

/** The representation buttons, in the order they stand, two by two. */
export const DRAW_AS: readonly Representation[] = ["cartoon", "licorice", "ballstick", "spacefill"];

/** A group's keys: the representations, or the colour schemes. */
export type PanelKey<G extends PanelGroup> = G extends "representation" ? Representation : ColorMode;

/** The text of a group's title on a selection of no atoms, in place of the line. */
const NO_ATOMS = "the selection has no atoms";

/** The atoms of the mask that are carbons. */
export const carbonsOf = (scene: Scene, mask: Uint8Array): Uint8Array =>
  mask.map((on, i) => (on !== 0 && scene.elements[i] === 6 ? 1 : 0));

/** The atoms and the ribbons as drawn now: each atom's radius, 0 when it is not drawn, and the residues whose ribbon has
 * geometry. */
export type AtomsDrawn = Pick<DrawnNow, "atoms" | "ribbons">;

/** The atoms drawn as spheres or sticks: none that is only in a ribbon, nor of an object hidden. */
function solidAtoms(scene: Scene, drawn: AtomsDrawn | null): Uint8Array {
  const radii = drawn?.atoms(scene);
  return new Uint8Array(scene.header.atoms).map((_, i) => (radii && radii[i * 4 + 3] > 0 ? 1 : 0));
}

/** The atoms the ribbons drawn take their colour from, as build() reads it: a residue's CA, a nucleotide's C4', else its
 * guide atom. */
function ribbonAtoms(scene: Scene, drawn: AtomsDrawn | null): Uint8Array {
  const anchor = anchorsOf(scene), { c4 } = nucleotideAtoms(scene), coloured = new Uint8Array(scene.header.atoms);
  drawn?.ribbons(scene)?.forEach((on, r) => { if (on) coloured[c4[r] >= 0 ? c4[r] : anchor[r]] = 1; });
  return coloured;
}

/** The surface now (session/surface_commands.ts's SurfaceShown): its mesh, null while none is drawn, and what colours it. */
export interface SurfaceNow {
  readonly mesh: Pick<SurfaceMesh, "blendAtoms" | "blendWeights"> | null;
  readonly coloring: SurfaceColoring;
}

/** None drawn: the next one starts by chain. */
const NO_SURFACE: SurfaceNow = { mesh: null, coloring: "chain" };

/** The atoms whose colours the surface drawn blends: one buried in it colours nothing. */
function surfaceAtoms(scene: Scene, { mesh }: SurfaceNow): Uint8Array {
  const coloured = new Uint8Array(scene.header.atoms);
  mesh?.blendAtoms.forEach((atom, k) => { if (mesh.blendWeights[k] !== 0) coloured[atom] = 1; });
  return coloured;
}

/**
 * What both groups say of everything: the base's representation and scheme, each while an atom drawn still takes it, no
 * rule on (on the atoms) over it, or its last colour rule `default`; else the representation all the atoms share and the
 * scheme those drawn do (selectionStyle), or none. `off` marks the atoms of the objects hidden; `partners`, the
 * interactions' partners. For the scheme, what is drawn is what resolve() says so, the partners among it, or in a ribbon
 * drawn, its anchor always.
 */
export function sceneStyle(scene: Scene, style: Style, rules: readonly Rule[], off: Uint8Array | null = null,
  partners: Uint8Array | null = null): SelectionStyle {
  const shown = shownAtoms(scene, style, rules).map((on, i) => (off?.[i] ? 0 : on));
  const { why, ribbon, anchor } = resolve(scene, style, rules, { partners });
  const coloured = why.map((w) => (w === SEEN || w === IN_RIBBON ? 1 : 0));
  ribbon.forEach((drawn, r) => { if (drawn) coloured[anchor[r]] = 1; });
  off?.forEach((away, i) => { if (away) coloured[i] = 0; });
  const everything = new Uint8Array(shown.length).fill(1);
  const left = (drawn: Uint8Array, sets: (rule: Rule) => boolean): boolean => {
    const over = rules.filter((rule) => !rule.off && sets(rule)).reverse();
    return drawn.some((on, i) => on === 1 && (over.find((rule) => rule.mask[i])?.value ?? "default") === "default");
  };
  return {
    representation: left(shown, (rule) => rule.kind === "representation") ? style.representation
      : selectionStyle(scene, style, rules, everything).representation,
    color: left(coloured, (rule) => (rule.kind === "scheme" || rule.kind === "color")
      && (rule.part === undefined || rule.part === "atoms")) ? style.color
      : selectionStyle(scene, style, rules, coloured.includes(1) ? coloured : everything).color,
  };
}

/** What partScheme reads besides the style and the rules, each none unless given. */
export interface PartSight {
  /** The selection's atoms; null: everything. */
  readonly selected?: Uint8Array | null;
  /** The atoms and the ribbons, asked for the part they are of alone. */
  readonly drawn?: AtomsDrawn | null;
  readonly surface?: SurfaceNow;
}

/**
 * The scheme one part of the target has, or null where it has none: the one all its atoms share in that part's colouring
 * (selectionStyle), the carbons' theirs alone. Its atoms are the target's that give the part its colour as it is drawn: for
 * the ribbon ribbonAtoms, for the surface surfaceAtoms, for the atoms the selection's own, or with none solidAtoms; every
 * one of the target's while there is none. The surface by chain has the scheme chain where no rule is over it, whatever the
 * base's, as its atoms the base's, and by a property none: no rule reaches it.
 */
export function partScheme(scene: Scene, style: Style, rules: readonly Rule[], part: Exclude<Part, "all">,
  { selected = null, drawn = null, surface = NO_SURFACE }: PartSight = {}): ColorMode | null {
  const byChain = part === "surface" && surface.coloring === "chain";
  if (part === "surface" && !byChain && surface.coloring !== "atoms") return null;
  const target = selected ?? new Uint8Array(scene.header.atoms).fill(1);
  const every = part === "carbons" ? carbonsOf(scene, target) : target;
  const coloured = part === "surface" ? surfaceAtoms(scene, surface) : part === "cartoon" ? ribbonAtoms(scene, drawn)
    : selected ? every : solidAtoms(scene, drawn);
  const seen = every.map((on, i) => (on !== 0 && coloured[i] !== 0 ? 1 : 0));
  return selectionStyle(scene, byChain ? { ...style, color: "chain" } : style, rules, seen.includes(1) ? seen : every,
    rulePart(part) ?? "atoms").color;
}

/** What is said under the opacity: '1 style rule in force', '3 style rules in force', or nothing; an off one is not. */
export function rulesNote(rules: readonly Pick<Rule, "off">[]): string {
  const count = rules.filter((rule) => !rule.off).length;
  return count === 0 ? "" : `${count} style ${count === 1 ? "rule" : "rules"} in force`;
}

/**
 * The line a button or a scheme chosen sends on a target: on the selection `draw KEY, selected` (Representation) or `color KEY, selected`
 * (Colour); on everything the base style's, `style KEY` or `scheme KEY`. A scheme on one part alone is a rule on everything
 * too, `color KEY, all, cartoon` (partWords).
 */
export function panelLine<G extends PanelGroup>(group: G, key: PanelKey<G>, target: PanelTarget, part: Part = "all"):
  string {
  const selection = target === "selection";
  if (group === "representation") return selection ? `draw ${key}, selected` : `style ${key}`;
  return selection || part !== "all" ? `color ${key}, ${partWords(selection, part)}` : `scheme ${key}`;
}

/**
 * A button's title on a target: what it does, ' · ', and the line it sends ('Draw the selection as licorice · draw
 * licorice, selected', 'Colour everything by chain (the base scheme) · scheme chain'), the representation named as in
 * a sentence (inSentence) and the scheme by SCHEME_WORDS, on the part its line names (partSaid). With `empty` (a selection
 * of no atoms), the selection's text with 'the selection has no atoms' in place of the line.
 */
export function panelTitle<G extends PanelGroup>(group: G, key: PanelKey<G>, target: PanelTarget, empty = false,
  part: Part = "all"): string {
  const selection = empty || target === "selection";
  const line = empty ? NO_ATOMS : panelLine(group, key, target, part);
  if (group === "representation") {
    const name = inSentence(key as Representation);
    return selection ? `Draw the selection as ${name} · ${line}`
      : `Draw everything as ${name} (the base style) · ${line}`;
  }
  return schemeTitle(SCHEME_WORDS[key as ColorMode], selection, part, line);
}

/** What a scheme does to a part of the target, and that line. */
const schemeTitle = (words: string, selection: boolean, part: Part, line: string): string =>
  `Colour ${partSaid(selection, part)} ${words}${selection || part !== "all" ? "" : " (the base scheme)"} · ${line}`;

/** The title of the menu of the schemes, whose line is that of the one chosen: 'Colour the selection by a scheme · color
 * SCHEME, selected'. */
export function schemesTitle(target: PanelTarget, empty = false, part: Part = "all"): string {
  const line = empty ? NO_ATOMS : panelLine("color", "chain", target, part).replace("chain", "SCHEME");
  return schemeTitle("by a scheme", empty || target === "selection", part, line);
}

/** The opacity rule the slider made last: the rule as the Session held it then, and the target's text and the part. */
export interface SliderRule {
  readonly rule: Rule;
  readonly text: string;
  readonly part: Part;
}

/** Whether two masks hold the same atoms (any nonzero value an atom held), on scenes of the same size. */
export function sameAtoms(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) return false;
  return true;
}

/**
 * The number of the rule the slider rewrites, or null for a new rule: the last rule, when it is the opacity rule the
 * slider made (`made`, the same rule: nothing has changed, moved or replaced it since) on the same target text ('all'
 * on everything, the selection's text on it), the same part, and the same atoms: the target's atoms now (`mask`, the
 * selection's, or every atom of the scene installed, on the carbons them alone; null: none known) exactly the atoms that
 * rule reaches now (its mask, as the Session holds it). A target that keeps its text but holds other atoms (a selection
 * carried across an object opened, a `within` selection made again at another frame) gives a new rule.
 */
export function sliderRewrites(rules: readonly Rule[], made: SliderRule | null, text: string, part: Part,
  mask: Uint8Array | null): number | null {
  const n = rules.length;
  return made !== null && n > 0 && rules[n - 1] === made.rule && made.rule.kind === "opacity" && made.text === text
    && made.part === part && mask !== null && sameAtoms(rules[n - 1].mask, mask) ? n : null;
}

/**
 * The slider's line at a percent, on a target and a part: a new rule, `opacity N, WORDS` (partWords: `selected`,
 * `all, surface`); or, with `rewrite`, the rule it rewrites, `rule N = opacity N, TEXT[, PART]`, TEXT that rule's editText.
 */
export function opacitySliderLine(percent: number, target: PanelTarget, part: Part,
  rewrite: { readonly n: number; readonly text: string } | null = null): string {
  if (rewrite !== null) return opacityLine(rewrite.n, percent, rewrite.text, rulePart(part));
  return `opacity ${percent}, ${partWords(target === "selection", part)}`;
}

/** What the slider shows for the opacity the target shares (sharedOpacity): that percent, else 100 and 'mixed'. */
export function opacityShown(shared: number | null): { readonly value: number; readonly text: string } {
  return shared === null ? { value: 100, text: "mixed" } : { value: shared, text: `${shared}%` };
}

/** The slider's title: what it does and its line on that target and part ('How opaque the selection's atoms are drawn: 100%
 * is solid · opacity N, selected, atoms'), or while the selection selects no atoms why it is disabled. */
export function opacitySliderTitle(empty: boolean, target: PanelTarget = "none", part: Part = "all"): string {
  const what = `${partSaid(empty || target === "selection", part)} ${part === "atoms" || part === "carbons" ? "are" : "is"}`;
  if (empty) return `How opaque ${what} drawn · ${NO_ATOMS}`;
  const line = opacitySliderLine(0, target, part).replace("opacity 0", "opacity N");
  return `How opaque ${what} drawn: 100% is solid · ${line}`;
}

export interface StylePanelOptions {
  /** The base style, the rules, the selection and the look: the controls follow the Session's events. */
  readonly session: Session;
  /** The part of the target the schemes and the opacity act on: enabled here, with the rest. */
  readonly part: PartChoice;
  /** Run a panel action's command line. */
  readonly dispatch: (line: string) => void;
  /** Run what reads the scene before it sends its line in its turn, as the lines are (Commands.inTurn): null, not run,
   * when there is nothing to wait for; rejects when it is not run, or its line is refused. */
  readonly inTurn: (run: () => void) => Promise<void> | null;
  /** The looks, as [key, label] or [key, label, title], in the order of their buttons (a title the button's). */
  readonly looks: readonly (readonly [string, string, string?])[];
  /** The look of that name, whose outline and occlusion the boxes Outline and Shadows show while not modified; else none. */
  readonly look?: (name: string) => ModifiableLook | undefined;
  /** The interactions' partners drawn now, if any: the scheme shown counts them (syncScheme, as they change). */
  readonly partners?: () => Partners | null;
  /** The atoms and the ribbons as drawn, read as they are then: the schemes shown for those parts are theirs. */
  readonly drawn?: AtomsDrawn;
  /** The surface, read as it is then: the scheme shown for that part is its own (syncScheme, as it is drawn anew). */
  readonly surface?: SurfaceNow;
}

export interface StylePanel {
  /** Set every control as the Session has it. */
  syncButtons(): void;
  /** Set the scheme shown alone, as the partners, the surface or, on a frame, which residues have a ribbon change: at any
   * time, a slider being dragged then too. */
  syncScheme(): void;
}

/**
 * Make the buttons and the menu of the schemes and wire the rest, found by their DOM ids, and subscribe them to the
 * Session.
 */
export function mountStylePanel({ session, part, dispatch, inTurn, looks, look, partners, drawn, surface }:
  StylePanelOptions): StylePanel {
  const button = (id: string, text: string, press: () => void) => {
    const made = document.createElement("button");
    made.id = id;
    made.textContent = text;
    made.onclick = press;
    return made;
  };
  // A representation button sends its line on the target at the time of the click; a look button `look KEY`.
  const drawAs = DRAW_AS.map((key) => [key, button(`representation-${key}`, REPRESENTATION_NAMES[key],
    () => dispatch(panelLine("representation", key, target())))] as const);
  $("representation").append(...drawAs.map(([, made]) => made));
  const lookButtons = looks.map(([key, label, title]) => {
    const made = button(`look-${key}`, label, () => dispatch(`look ${key}`));
    if (title !== undefined) made.title = title;
    return [key, made] as const;
  });
  $("look").append(...lookButtons.map(([, made]) => made));
  /** The menu of the schemes, and its option for a target without one, which cannot be chosen. */
  const schemes = $<HTMLSelectElement>("color");
  const option = (value: string, text: string) => {
    const made = document.createElement("option");
    made.value = value;
    made.textContent = text;
    return made;
  };
  const mixed = option("", "Mixed");
  mixed.disabled = mixed.hidden = true;
  const schemeOptions = (Object.entries(SCHEME_NAMES) as [ColorMode, string][])
    .map(([key, name]) => [key, option(key, name)] as const);
  schemes.append(mixed, ...schemeOptions.map(([, made]) => made));
  /** The background select's option for a colour it does not list (`background #336699`), there only while drawn. */
  const customBackground = document.createElement("option");
  customBackground.title = "The background set by its #rrggbb";
  /** The selection on the installed scene, or null: the target is it while it is there. */
  const selectionOn = () => {
    const selection = session.selection;
    return selection !== null && selection.scene === session.installed ? selection : null;
  };
  const target = (): PanelTarget => selectionOn() ? "selection" : "none";
  const opacity = $<HTMLInputElement>("opacity");
  const opacityValue = $("opacity-value");
  /** The opacity rule the slider made last (null: none yet). */
  let made: SliderRule | null = null;
  /** Every atom of the scene installed, the mask of everything (kept for that scene). */
  let everything: { scene: Scene; mask: Uint8Array } | null = null;
  /** The target's atoms now: the selection's mask, or every atom of the scene installed; on the carbons, them alone; null
   * with no scene. */
  const targetMask = (one: Part): Uint8Array | null => {
    const scene = session.installed;
    if (!scene) return null;
    if (everything?.scene !== scene) everything = { scene, mask: new Uint8Array(scene.header.atoms).fill(1) };
    const mask = selectionOn()?.mask ?? everything.mask;
    return one === "carbons" ? carbonsOf(scene, mask) : mask;
  };
  /**
   * The Opacity group as its target has it: the range at the opacity the target's atoms share for the part chosen
   * (sharedOpacity; 100 and 'mixed' where they differ, 100 for a part of no atoms), titled with its line, or disabled and
   * titled why while the selection selects no atoms; disabled too with nothing open.
   */
  const syncOpacity = () => {
    const selection = selectionOn();
    const empty = selection !== null && selection.atoms === 0;
    const scene = session.installed;
    const mask = targetMask(part.now());
    const shown = opacityShown(!scene || !mask?.some((on) => on !== 0) ? 100
      : sharedOpacity(scene, session.rules, mask, rulePart(part.now()) ?? "all"));
    opacity.value = String(shown.value);
    opacityValue.textContent = shown.text;
    opacity.disabled = empty || !scene;
    opacity.title = opacitySliderTitle(empty, target(), part.now());
  };
  /** What everything has (sceneStyle), or the selection's atoms share (selectionStyle); the scheme, on one part alone, that
   * part's (partScheme). */
  const sharedStyle = (): SelectionStyle => {
    const selection = selectionOn(), scene = session.installed, given = partners?.(), one = part.now();
    if (!scene) return session.style;
    const { style, rules, hidden } = session;
    const shared = selection ? selectionStyle(scene, style, rules, selection.mask)
      : sceneStyle(scene, style, rules, hidden, given?.scene === scene ? given.mask : null);
    return one === "all" ? shared
      : { ...shared, color: partScheme(scene, style, rules, one, { selected: selection?.mask, drawn, surface }) };
  };
  const showScheme = ({ color }: SelectionStyle) => { schemes.value = color ?? ""; };
  /**
   * The two groups as their target has them, each control titled as panelTitle says (disabled while the selection selects
   * no atoms, and with nothing open): lit, or shown in the menu, its style (sharedStyle); no button, and Mixed, where it
   * has none; with nothing open, no button and the base scheme, and the parts disabled. Then the Opacity group and the
   * rules' note.
   */
  const syncTargets = () => {
    const selection = selectionOn();
    const now = target(), one = part.now();
    const empty = selection !== null && selection.atoms === 0, open = session.installed !== null;
    const shared = sharedStyle();
    for (const [key, made] of drawAs) {
      made.classList.toggle("on", open && key === shared.representation);
      made.disabled = empty || !open;
      made.title = panelTitle("representation", key, now, empty);
    }
    part.enable(open);
    for (const [key, made] of schemeOptions) made.title = panelTitle("color", key, now, empty, one);
    showScheme(shared);
    schemes.disabled = empty || !open;
    schemes.title = schemesTitle(now, empty, one);
    syncOpacity();
    $("rules-note").textContent = rulesNote(session.rules);
  };
  /** The target's controls, the looks, the thickness and the modifiers, as the session has them. */
  const syncButtons = () => {
    syncTargets();
    for (const [key, made] of lookButtons) made.classList.toggle("on", key === session.look);
    $<HTMLInputElement>("thickness").value = String(session.style.thickness);
    // The modifiers: the background's name, another colour as its #rrggbb in an option of its own while it is the
    // background (removed once a listed one is); the boxes their effective state.
    const modifiers = session.modifiers;
    const shown = look?.(session.look);
    const backgroundSelect = $<HTMLSelectElement>("background");
    const unlisted = unlistedBackground(modifiers.background);
    if (unlisted === null) customBackground.remove();
    else {
      customBackground.value = unlisted;
      customBackground.textContent = unlisted;
      if (customBackground.parentElement !== backgroundSelect) backgroundSelect.append(customBackground);
    }
    backgroundSelect.value = backgroundName(modifiers.background);
    $<HTMLInputElement>("outline").checked = shown ? outlineOn(shown, modifiers) : modifiers.outline ?? false;
    $<HTMLInputElement>("shadows").checked = shown ? shadowsOn(shown, modifiers) : modifiers.shadows ?? false;
  };
  session.on("style", syncButtons);
  session.on("look", syncButtons);
  session.on("rules", syncButtons);
  session.on("scene", syncButtons);
  session.on("selection", syncTargets);
  session.on("objects", syncTargets); // an object hidden or shown: what is drawn of everything
  part.follow(syncTargets);
  // A scheme chosen: its line on the target then, and the menu shows the session again.
  schemes.onchange = () => {
    const { value } = schemes;
    if (value !== "") dispatch(panelLine("color", value as ColorMode, target(), part.now()));
    syncTargets();
  };
  // The stick thickness: one line at release (the change event, not every move), at the range's step of 0.1; then the
  // range shows the session again (a refused line leaves it as it was).
  const thickness = $<HTMLInputElement>("thickness");
  thickness.onchange = () => {
    dispatch(`thickness ${Math.round(Number(thickness.value) * 10) / 10}`);
    syncButtons();
  };
  // The Opacity slider: its percent beside it as it moves; one line at release (the change event), on the target,
  // rewriting the rule it made last while sliderRewrites says so (a drag again tidies, it does not stack); then the
  // group shows the session again (a refused line leaves it as it was).
  opacity.oninput = () => {
    opacityValue.textContent = `${Math.round(Number(opacity.value))}%`;
  };
  /** The slider released at that percent, on that part: all of it in one turn, the target and the rules as they are then. */
  const setOpacity = (percent: number, one: Part) => {
    const now = target(), text = selectionOn()?.text ?? "all";
    const before = session.rules;
    const n = sliderRewrites(before, made, text, one, targetMask(one));
    const rewritten = n === null ? null : { n, text: editText(before[n - 1], session.installed) };
    try {
      dispatch(opacitySliderLine(percent, now, one, rewritten));
    } finally {
      const rules = session.rules, last = rules[rules.length - 1];
      const changed = n !== null ? last !== before[n - 1] : rules.length === before.length + 1;
      if (changed && last?.kind === "opacity") made = { rule: last, text, part: one };
      syncTargets();
    }
  };
  opacity.onchange = () => {
    const percent = Math.round(Number(opacity.value)), one = part.now();
    const release = () => setOpacity(percent, one), waits = inTurn(release);
    if (waits) waits.catch(() => syncTargets()); // not run: the session is as it was
    else release();
  };
  // The modifiers: the background chosen, and each box's new state, as a line; then they show the session again.
  const background = $<HTMLSelectElement>("background");
  background.onchange = () => {
    dispatch(`background ${background.value}`);
    syncButtons();
  };
  for (const name of ["outline", "shadows"]) {
    const box = $<HTMLInputElement>(name);
    box.onchange = () => {
      dispatch(`${name} ${box.checked ? "on" : "off"}`);
      syncButtons();
    };
  }
  return { syncButtons, syncScheme: () => showScheme(sharedStyle()) };
}
