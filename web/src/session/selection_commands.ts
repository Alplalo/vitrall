// The console's commands, that do what the panel's 'Select' section does:
//
//   show [cartoon,] SEL · show only SEL · hide [cartoon,] SEL · select SEL · select back · selection · zoom [SEL] ·
//   color COLOUR|SCHEME|default, SEL[, PART] · draw REPRESENTATION, SEL · opacity N[, SEL[, PART]] · remove N · rules ·
//   rule N off|on|up|down|to M|= LINE · reset · orient SEL
// (`opacity` adds an opacity rule as color adds a colour rule: 'surface opacity 40% · K atoms'; grammar.ts reads it.)
//
// The rules are layers: `rules` lists them, 'rules · 1 hide protein (off) · 2 colour #e0473c resn BEN' (each as
// N SETTING TEXT, SETTING as describeSetting names it, TEXT the words that name its atoms now, or that they do not
// (kept_text.ts's saidText), one fixed in time then ' (fixed at frame F)', an off one ending ' (off)'), or 'rules · none'; it changes
// nothing and refuses anything after the word. In `rule N …`, N is a rule's number from 1, or `last`. `rule N off` and
// `rule N on` keep the rule in its place, applied nowhere or applied again, answering 'rule N · off' or 'rule N · on'
// (also when it already was so: then nothing changes). `rule N up`, `rule N down` and `rule N to M` (M the place it
// ends at, from 1) move it, answering 'rule N → M'; refused 'rule 1 is first', 'rule R is last', 'there is no place M:
// R rules'. `rule N = LINE` puts the rule LINE adds (a show, hide, draw, color or opacity line, as those commands read and
// choose it) in N's place, on, answering 'rule N · SETTING · K atoms'; a SEL of no atoms is refused at it, a LINE that
// adds no rule at its start, LINE's own errors at their place. A rule N not listed is refused at N, 'there is no rule
// N: R rules'. Each change is one undo step (a new array, the rule changed a new object); a line that changes nothing is none.
//
// `color SCHEME, SEL` (SCHEME a name `scheme` takes, in any case) adds a scheme rule: each atom of SEL coloured as the
// base style would colour it with that scheme; `default`, as with no colour rule. It answers 'colour NAME · N atoms', NAME
// the scheme's in the menu in lower case ('colour chain', 'colour molecule type'), as the rules list names it, or default.
//
// `color COLOUR|SCHEME|default, SEL, PART` (PART atoms, cartoon or surface, in any case) adds a colour or scheme rule on that
// part alone: the atoms', the ribbon's or the surface's colours; without a part, all three. A setting with a part is
// named with the part first, in the answer ('cartoon colour #ff00ff · N atoms'), in `rules` ('1 cartoon colour
// #ff00ff protein') and in `rule N = …` ('rule N · surface colour #ff00ff · N atoms').
//
// `orient SEL` turns the camera to look at SEL from its clearest side (core/orient.ts: the direction with the fewest
// points drawn now between the eye and SEL, a flat SEL face-on among near-ties, then the smallest turn, the screen's up
// kept; with measures drawn that end on SEL, one from which their lines are read), keeping the camera's target, distance and
// front plane; it answers 'orient · A atoms · B in front', B the points in front along the direction chosen. SEL
// is read as zoom reads it (`selected` alone the saved selection); one that does not parse is refused at its position, one
// of no atoms with "'SEL' selects no atoms". It is registered apart (registerOrientCommand), on a host of its own.
//
// `selection` answers the saved selection, 'selection · TEXT · N atoms · R residues', or 'selection · none' when there
// is none on the installed scene; it changes nothing, and refuses anything after the word. TEXT names exactly those atoms:
// '(protein) and object NAME' once an object was added; else it is said that it does not (saidText). A selection fixed in time
// (on a trajectory, a text using `within`, chosen at the frame shown) ends with ' · fixed at frame F'.
//
// `show cartoon, SEL` and `hide cartoon, SEL` add a cartoon rule (the ribbon layer on or off; alone, on all atoms) and
// answer 'show cartoon · N atoms', 'hide cartoon · N atoms'.
//
// `select back` restores the selection that the last change of the selection replaced (by select, pick, widen or pick
// none), from the session's history (up to 20, emptied when another scene is installed); it is not itself kept there.
//
// SEL is evaluated on the installed scene when the command runs; the word `selected` alone names the Session's current
// selection as it was saved (its mask and its text), not evaluated again. Inside a longer selection, `selected` is the
// saved selection's mask, and the text kept for it is the selection with each `selected` replaced by '(SAVED TEXT)', so
// that it can be evaluated again later. A set's name (core/select.ts's set term, in any case) is the set's mask, the
// text kept for it '(SET TEXT)' in the same way, so that rules, selections and sets never hold a name; a set's name
// alone keeps the set's text as it is, as `selected` alone keeps the saved text. A text whose only `within` comes from
// `selected` or sets keeps their frame (the first one's that has one).
//
//   define NAME = SEL · undefine NAME · sets
//
// `define NAME = SEL` (the spaces around '=' optional) names the atoms SEL selects now, SEL evaluated as `select`
// evaluates it (it may name `selected` and the sets, the one being defined among them, as they are before the change),
// and answers 'define NAME · N atoms · R residues', with ' · fixed at frame F' when fixed in time. A set of that name in
// any case is replaced in its place, taking the new spelling. A NAME starts with a letter, then letters, digits or '_',
// at most 32 characters, and is no word of the selection language nor one a command reads in place of a selection
// (session/set_names.ts): else it is refused at the name ('X' cannot name a set: why). A set's name after a field's value
// ('chain A site') is refused at it (refuseSwallowed). Without '=' or SEL it is refused ("'define' needs NAME = SEL"), and so is a SEL of no atoms. A set is its
// atoms, not its words: redefining or removing one leaves what was made through it as it is. `undefine NAME` (any
// case) removes one, answering 'undefine NAME' in the set's own spelling ("there is no set 'NAME'" when none); `sets`
// answers 'sets · NAME COUNT · …' in the order defined, or 'sets · none'; after COUNT, a set fixed in time says its frame,
// and one whose own text names other atoms now what saidText says of it. None is an undo step; `reset` leaves the sets.
//
// show, hide, color, draw and opacity on a selection of no atoms add no rule and answer 'SETTING · no atoms'; else
// 'SETTING · N atoms' and what of them is not in sight, and why (answers.ts).
// `show only SEL` adds two rules, those of `hide not (SEL)` (none when SEL is every atom) and `show SEL`.
// `reset` resets the view's styling, as one line: it drops every rule, puts the base style back to the one the scene
// shown opened with (openingStyle of the installed scene: cartoon, by chain or by secondary structure; DEFAULT_STYLE
// with no scene) and removes the front clipping plane, and answers 'reset · rules, base style and clipping plane';
// the look, the selection, the camera, the marks and the surface (it says so) stay. The panel's Show, Hide, representation,
// colour and Zoom send it. They read their line with parseCommand and act on the view through a host. No DOM here.
import { type AnswersHost, resetAnswer, ruleAnswer } from "./answers.ts";
import { COLOURS_TAKEN, type Command, CommandError, type CommandSelection, opacitySetting, parseCommand } from "./grammar.ts";
import type { Camera } from "../core/camera.ts";
import { DEFAULT_STYLE, openingStyle, type RuleSetting, type Style } from "../core/style.ts";
import type { Scene } from "../core/scene.ts";
import type { LinesAmong } from "../core/lines_seen.ts";
import { orient } from "../core/orient.ts";
import { formatCount } from "../core/format.ts";
import { onlyInserted } from "../core/inserted.ts";
import { evaluateSelection, parseSelection, type Selection, type SelectionContext, SelectionError, selectionSummary,
  swallowedSet } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { hasWithin, saidText } from "./kept_text.ts";
import type { Session, SessionSet } from "./session.ts";
import { badSetName, LATER_WORDS } from "./set_names.ts";

/** What the selection commands need of the view. */
export interface SelectionHost extends AnswersHost {
  /** The installed scene, the rules and the selection; the page follows its events. */
  readonly session: Session;
  /** Add a rule on the atoms of the mask (on the installed scene), with the text that selected them, and redraw. */
  addRule(setting: RuleSetting, text: string, mask: Uint8Array): void;
  /** Remove the k-th rule as listed (from 0), and redraw. */
  removeRule(k: number): void;
  /** Redraw after the rules changed through the session (`rule N off|on|up|down|to M|= LINE`); without it, the
   * session's own events alone follow the change. */
  restyle?(): void;
  /** Drop every rule, and redraw. */
  resetRules(): void;
  /** Draw the atoms in the new base style, then give it to the Session, as `style` does (without it, reset leaves the
   * base style). */
  changeStyle?(next: Style): void;
  /** The camera's front clipping plane (without it, reset leaves the plane). */
  readonly camera?: Pick<Camera, "front" | "setFront">;
  /** Frame the atoms of the mask (at least one, on the installed scene), or, with `box`, the box that holds them. */
  zoomTo(scene: Scene, mask: Uint8Array, box?: boolean): void;
  /** The scene's atoms as drawn now: four floats each, the fourth its radius (0 if hidden). */
  drawnAtoms(scene: Scene): Float32Array;
  /** A setting as the rule list names it: 'hide', 'ball & stick', 'colour #f0962c'. */
  describeSetting(setting: RuleSetting): string;
}

/** A command of this kind, as parseCommand gives it. */
type CommandOf<K extends Command["kind"]> = Command & { kind: K };

/** Register the command named kind: it parses its line with parseCommand (a CommandError placed in the line). */
function add<K extends Command["kind"]>(commands: Commands, kind: K, usage: string, summary: string,
  run: (command: CommandOf<K>) => string): void {
  commands.register<CommandOf<K>>({
    name: kind,
    usage,
    summary,
    parse: (line) => {
      const command = parseCommand(line);
      if (!command || command.kind !== kind) throw new Error(`'${line}' is not a '${kind}' command`);
      return command as CommandOf<K>;
    },
    run,
  });
}

/** The scene a command acts on (the installed one), the atoms it picks there, their text, and their counts. */
export interface Chosen {
  scene: Scene;
  text: string;
  mask: Uint8Array;
  atoms: number;
  residues: number;
}

/** The scene the commands act on: the installed one. */
function commandScene(host: { readonly session: Session }): Scene {
  const scene = host.session.installed;
  if (!scene) throw new CommandError("no scene is shown", 0);
  return scene;
}

/** A term `selected` or a set term. */
export type NamedTerm = Extract<Selection, { kind: "selected" | "set" }>;

/** The terms `selected` and the set terms of a parsed selection, in the order they start in its text. */
export function namedTerms(selection: Selection): NamedTerm[] {
  const terms: NamedTerm[] = [];
  const walk = (s: Selection): void => {
    if (s.kind === "selected" || s.kind === "set") terms.push(s);
    else if (s.kind === "and" || s.kind === "or") s.terms.forEach(walk);
    else if ("of" in s) walk(s.of);
  };
  walk(selection);
  return terms.sort((a, b) => a.position - b.position);
}

/** Whether the text from `start` to `end` is alone in a pair of parentheses, spaces aside: '(lig)', '( lig )'. */
function enclosed(text: string, start: number, end: number): boolean {
  let i = start - 1;
  while (i >= 0 && /\s/.test(text[i])) i--;
  let j = end;
  while (j < text.length && /\s/.test(text[j])) j++;
  return text[i] === "(" && text[j] === ")";
}

/**
 * A parsed selection's text with each term `selected` and each set term replaced by what `written` gives for it, in
 * parentheses; a set's name already alone in parentheses takes it without a second pair, and a set's name that is the
 * whole selection takes it bare.
 */
export function namedText(text: string, parsed: Selection, written: (term: NamedTerm, k: number) => string): string {
  const terms = namedTerms(parsed);
  if (parsed.kind === "set") return written(terms[0], 0);
  let out = text;
  // From the last term back, so that the positions before it hold.
  for (let k = terms.length - 1; k >= 0; k--) {
    const t = terms[k], length = t.kind === "set" ? t.name.length : "selected".length;
    const bare = t.kind === "set" && enclosed(text, t.position, t.position + length);
    const w = written(t, k);
    out = `${out.slice(0, t.position)}${bare ? w : `(${w})`}${out.slice(t.position + length)}`;
  }
  return out;
}

/** The session's sets on the scene, by name in lower case. */
export function setsOn(session: Session, scene: Scene): Map<string, SessionSet> {
  const sets = new Map<string, SessionSet>();
  for (const set of session.sets) if (set.scene === scene) sets.set(set.name.toLowerCase(), set);
  return sets;
}

/** What a selection on the scene is evaluated with: the saved selection's mask (when on it) and the sets' masks. */
export function selectionContext(session: Session, scene: Scene): SelectionContext {
  const saved = session.selection;
  const sets = new Map(Array.from(setsOn(session, scene), ([name, set]) => [name, set.mask] as const));
  return saved && saved.scene === scene ? { selected: saved.mask, sets } : { sets };
}

/** Per session, whether the line running is a saved session's (registerSetCommands says it). */
const REPLAYING = new WeakMap<Session, () => boolean>();

/** Refuse, at its word, a set's name a field would take for one more value (core/select.ts's swallowedSet) in a selection
 * at `position` in the line; not in a saved session's line, read as it was. */
export function refuseSwallowed(session: Session, scene: Scene, text: string, position: number): void {
  if (REPLAYING.get(session)?.()) return;
  const swallowed = swallowedSet(text, scene, setsOn(session, scene));
  if (swallowed) throw new CommandError(swallowed.message, position + swallowed.position);
}

/**
 * The atoms a command's selection picks on the installed scene: for `selected` alone, the current selection as saved
 * (a CommandError at the word if there is none on the installed scene, or no scene at all); else its text evaluated
 * now, a term `selected` being the saved selection's mask and a set's name the set's mask (no scene shown is an error
 * at 0, or at the first `selected` if it has one; the selection's errors, "there is no selection" and an unknown word
 * and a set's name read as a field's value among them, are placed in the line). The text kept has each `selected` term replaced by '(SAVED TEXT)' and each set
 * term by '(SET TEXT)' (by the bare text when the name is already alone in parentheses), so that it holds no name; a
 * set's name alone keeps the set's text as it is. Other commands
 * taking a selection (clip) use it.
 */
export function chosen(host: { readonly session: Session }, s: CommandSelection): Chosen {
  const saved = host.session.selection;
  if (s.parsed === null) { // `selected` (s.current)
    const scene = host.session.installed;
    if (!saved || !scene || saved.scene !== scene) throw new CommandError("there is no selection", s.position);
    return { scene, text: saved.text, mask: saved.mask, atoms: saved.atoms, residues: saved.residues };
  }
  const terms = namedTerms(s.parsed);
  const firstSelected = terms.find((t) => t.kind === "selected");
  if (!host.session.installed && firstSelected) {
    throw new CommandError("there is no selection", s.position + firstSelected.position);
  }
  const scene = commandScene(host);
  const current = saved && saved.scene === scene ? saved : null;
  const sets = setsOn(host.session, scene);
  refuseSwallowed(host.session, scene, s.text, s.position);
  let mask: Uint8Array;
  try {
    mask = evaluateSelection(s.parsed, scene, selectionContext(host.session, scene));
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, s.position + e.position);
    throw e;
  }
  // Each term evaluated, so each names the saved selection or a set: what it stands for.
  const held = terms.map((t) => (t.kind === "selected" ? current! : sets.get(t.name.toLowerCase())!));
  const text = namedText(s.text, s.parsed, (_, k) => held[k].text);
  // The frame its atoms are chosen at: with `selected` or sets and no `within` of its own, theirs, the first one's
  // that has one (their atoms are not chosen again); else the frame shown, for a text using `within` (fixedFrame).
  const derived = terms.length > 0 && !hasWithin(s.parsed);
  const frame = derived ? held.find((h) => h.frame !== undefined)?.frame ?? null : host.session.fixedFrame(text);
  host.session.chosenAt(mask, frame);
  return { scene, text, mask, ...selectionSummary(scene, mask) };
}

/** Whether two base styles set the same values. */
function sameStyle(a: Style, b: Style): boolean {
  return a.representation === b.representation && a.color === b.color && a.showWater === b.showWater
    && a.showIons === b.showIons && a.showHydrogens === b.showHydrogens && a.thickness === b.thickness;
}

/** A count of rules as `remove` and `rule` write it: '1 rule', '3 rules'. */
function ruleCount(count: number): string {
  return count === 1 ? "1 rule" : `${count} rules`;
}

/**
 * A `rule N …` line: N as written (a number, or `last` in any case) and where it starts, and what it asks: off, on,
 * up or down (with where that word starts), to M (M as written, digits, and where it starts), or = LINE (the setting
 * and the selection of the rule LINE adds).
 */
type RuleEdit = { n: string; at: number } & (
  | { kind: "off" | "on" | "up" | "down"; verb: number }
  | { kind: "to"; verb: number; to: { text: string; at: number } }
  | { kind: "line"; setting: RuleSetting; selection: CommandSelection });

/** The setting a color line adds: a scheme or a colour, with its part when it names one (absent when it does not). */
function colorSetting(command: CommandOf<"color">): RuleSetting {
  const part = command.part === undefined ? {} : { part: command.part };
  return "scheme" in command ? { kind: "scheme", value: command.value, ...part }
    : { kind: "color", value: command.value, ...part };
}

/** What `rules` and `sets` say of one fixed at a frame: ' (fixed at frame F)'; '' for any other. */
const fixedNote = ({ frame }: { readonly frame?: number }) => (frame === undefined ? "" : ` (fixed at frame ${frame})`);

/** The commands whose line adds a rule: what `rule N = LINE` takes. */
const RULE_LINES = ["show", "hide", "draw", "color", "opacity"];

/**
 * Read a line `rule N off|on|up|down|to M|= LINE`. Without N, or with one that is neither digits nor `last`, it is
 * refused at it ("'rule' needs a rule number: …", at the line's end when there is nothing); anything else after N
 * at the word after N ("'rule N' takes off, on, up, down, to M or = LINE"). LINE is read as the console reads it,
 * its errors placed in the whole line; one that does not start with show, hide, draw, color or opacity is refused at
 * its start.
 */
function parseRuleEdit(line: string): RuleEdit {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a 'rule' command`);
  const after = word.index + word[0].length;
  const named = /^(\s*)([^\s=]*)/.exec(line.slice(after))!;
  const at = after + named[1].length, n = named[2];
  if (!/^\d+$/.test(n) && n.toLowerCase() !== "last") {
    throw new CommandError("'rule' needs a rule number: rule N off|on|up|down|to M|= LINE", at);
  }
  const end = at + n.length;
  const equals = /^\s*=/.exec(line.slice(end));
  if (equals) {
    const from = end + equals[0].length;
    const lineAt = from + line.slice(from).length - line.slice(from).trimStart().length;
    const first = /^\S+/.exec(line.slice(lineAt))?.[0].toLowerCase();
    const needsLine = () =>
      new CommandError("'rule N = LINE' needs a line that adds a rule: show, hide, draw, color or opacity", lineAt);
    if (!first || !RULE_LINES.includes(first)) throw needsLine();
    // Read where it stands, so that its errors and its selection's position are the whole line's.
    const command = parseCommand(" ".repeat(lineAt) + line.slice(lineAt));
    let setting: RuleSetting;
    if (!command) throw needsLine();
    if ("only" in command) throw new CommandError("'show only' adds two rules: 'rule N = LINE' takes one", lineAt);
    if (command.kind === "show" || command.kind === "hide") {
      const on = command.kind === "show";
      setting = "cartoon" in command ? { kind: "cartoon", value: on } : { kind: "show", value: on };
    } else if (command.kind === "color") {
      setting = colorSetting(command);
    } else if (command.kind === "draw") {
      setting = { kind: "representation", value: command.value };
    } else if (command.kind === "opacity") {
      setting = opacitySetting(command);
    } else {
      throw needsLine();
    }
    return { n, at, kind: "line", setting, selection: command.selection };
  }
  const words = Array.from(line.slice(end).matchAll(/\S+/g), (m) => ({ text: m[0], at: end + (m.index ?? 0) }));
  const [verb, next, extra] = words;
  const takes = (position: number) =>
    new CommandError("'rule N' takes off, on, up, down, to M or = LINE", position);
  if (!verb) throw takes(line.length);
  const kind = verb.text.toLowerCase();
  if (kind === "off" || kind === "on" || kind === "up" || kind === "down") {
    if (next) throw takes(verb.at);
    return { n, at, kind, verb: verb.at };
  }
  if (kind === "to" && next && /^\d+$/.test(next.text) && !extra) {
    return { n, at, kind: "to", verb: verb.at, to: next };
  }
  throw takes(verb.at);
}

/**
 * Frame every atom drawn now on the installed scene, as `zoom` alone does (a CommandError when no scene is shown), and
 * return how many they are; with none drawn, nothing is framed.
 */
export function zoomDrawn(host: Pick<SelectionHost, "session" | "drawnAtoms" | "zoomTo">): number {
  const scene = commandScene(host);
  const radii = host.drawnAtoms(scene);
  const mask = new Uint8Array(scene.header.atoms);
  for (let i = 0; i < mask.length; i++) mask[i] = radii[i * 4 + 3] > 0 ? 1 : 0;
  const { atoms } = selectionSummary(scene, mask);
  if (atoms > 0) host.zoomTo(scene, mask, true);
  return atoms;
}

/**
 * Register show, hide, select, selection, zoom, color, draw, remove, rules, rule and reset, acting on the view through
 * the host.
 */
export function registerSelectionCommands(commands: Commands, host: SelectionHost): void {
  /**
   * Add the rule on the command's selection; the response names the setting and the atoms it reaches. A selection of no
   * atoms adds no rule ('SETTING · no atoms', still a success), except in a session being opened (origin `session`):
   * there the rule was kept on no atoms when saved (a pose or a frame left it so), and the lines after it (`rule last
   * off`, `rule K to M`) count on it. On atoms not drawn it is added too, so that a later show reveals them styled.
   */
  const ruleOn = (setting: RuleSetting, selection: CommandSelection, name?: string): string => {
    const { text, mask, atoms } = chosen(host, selection);
    const named = name ?? host.describeSetting(setting);
    if (atoms === 0) {
      if ((commands.last?.origin as string | undefined) === "session") host.addRule(setting, text, mask);
      return `${named} · no atoms`;
    }
    host.addRule(setting, text, mask);
    return `${named} · ${atoms} atoms${ruleAnswer(host, setting, mask)}`;
  };
  /** `show only`: the others hidden as `hide not (SEL)` hides them, the rule in the session alone, redrawn with the next. */
  const showOnly = (selection: CommandSelection): string => {
    const { mask, atoms } = chosen(host, selection), { text, position } = selection;
    if (atoms === 0) return "show only · no atoms";
    if (atoms < mask.length) {
      const others = chosen(host, selectionAt(selection.current ? "not selected" : `not (${text})`, position));
      host.session.addRule({ kind: "show", value: false }, others.text, others.mask);
    }
    return ruleOn({ kind: "show", value: true }, selection, "show only");
  };
  // show cartoon and hide cartoon set the ribbon layer, and answer 'show cartoon · N atoms', 'hide cartoon · N atoms'.
  add(commands, "show", "show [cartoon,] SEL · show only SEL", "Shows the selection's atoms, as before a hide of the same, with "
    + "cartoon its ribbon, or with only its atoms and no others.",
    (command) => "only" in command ? showOnly(command.selection) : "cartoon" in command
    ? ruleOn({ kind: "cartoon", value: true }, command.selection, "show cartoon")
    : ruleOn({ kind: "show", value: true }, command.selection));
  add(commands, "hide", "hide [cartoon,] SEL", "Hides the selection's atoms and ribbon, or with cartoon its ribbon alone.",
    (command) => "cartoon" in command
    ? ruleOn({ kind: "cartoon", value: false }, command.selection, "hide cartoon")
    : ruleOn({ kind: "show", value: false }, command.selection));
  // `select back` restores the selection the last change replaced (the session's history), and is not kept in it.
  commands.register<CommandOf<"select"> | { kind: "back"; position: number }>({
    name: "select",
    usage: "select SEL · select back",
    summary: "Selects the atoms SEL picks, or goes back to the previous selection.",
    parse: (line) => {
      const back = /^(\s*select\s+)back\s*$/i.exec(line);
      if (back) return { kind: "back", position: back[1].length };
      const command = parseCommand(line);
      if (!command || command.kind !== "select") throw new Error(`'${line}' is not a 'select' command`);
      return command as CommandOf<"select">;
    },
    run: (command) => {
      const { session } = host;
      if (command.kind === "back") {
        if (!session.back()) throw new CommandError("no earlier selection", command.position);
        const restored = session.selection;
        return restored ? `select · ${restored.atoms} atoms · ${restored.residues} residues` : "select cleared";
      }
      // Set in the session: the page shows it from the 'selection' event (the field its text, the line its count).
      const { scene, text, mask, atoms, residues } = chosen(host, command.selection);
      const { parsed } = command.selection, context = selectionContext(session, scene);
      const only = atoms === 0 && parsed ? onlyInserted(parsed, scene, context) : [];
      session.setSelection({ scene, mask, atoms, residues, text });
      return [`select · ${atoms} atoms · ${residues} residues`, ...only].join(" · ");
    },
  });
  // `selection` answers the saved selection (on the installed scene), with the frame it is fixed at if any, and changes
  // nothing.
  commands.register<null>({
    name: "selection",
    usage: "selection",
    summary: "Says what the selection is and how many atoms and residues it holds.",
    parse: (line) => {
      const extra = /^\s*\S+\s+(?=\S)/.exec(line);
      if (extra) throw new CommandError("'selection' takes nothing after it", extra[0].length);
      return null;
    },
    run: () => {
      const scene = host.session.installed, saved = host.session.selection;
      if (!scene || !saved || saved.scene !== scene) return "selection · none";
      const fixed = saved.frame === undefined ? "" : ` · fixed at frame ${saved.frame}`;
      return `selection · ${saidText(scene, saved)} · ${saved.atoms} atoms · ${saved.residues} residues${fixed}`;
    },
  });
  add(commands, "zoom", "zoom [SEL]", "Zooms the camera to the atoms SEL picks, or to every atom drawn.", (command) => {
    if (!command.selection) return `zoom · ${zoomDrawn(host)} atoms`;
    const { scene, mask, atoms } = chosen(host, command.selection);
    if (atoms > 0) host.zoomTo(scene, mask);
    return `zoom · ${atoms} atoms`;
  });
  // A scheme's name gives a scheme rule ('colour chain · N atoms'); a colour name or #rrggbb a colour rule. A part
  // colours that part alone ('cartoon colour #f0962c · N atoms'); without one, the atoms, the cartoon and the surface.
  add(commands, "color", "color COLOUR|SCHEME|default, SEL[, PART]", "Colours the selection, or its PART (atoms, cartoon or "
    + `surface) alone, with a rule over the base \`scheme\`: ${COLOURS_TAKEN}, the colours it has with no colour rule.`,
    (command) => ruleOn(colorSetting(command), command.selection));
  add(commands, "draw", "draw REPRESENTATION, SEL", "Draws the selection's atoms in a representation, with a rule.",
    (command) => ruleOn({ kind: "representation", value: command.value }, command.selection));
  add(commands, "opacity", "opacity N[, SEL[, PART]]", "Makes the selection's atoms, cartoon or surface (PART), or "
    + "all three, translucent with a rule: N a percent from 1 to 100 (100 opaque).",
    (command) => ruleOn(opacitySetting(command), command.selection));
  add(commands, "remove", "remove N", "Removes the rule numbered N.", (command) => {
    const rules = host.session.rules;
    if (command.n > rules.length) {
      throw new CommandError(`there is no rule ${command.n}: ${ruleCount(rules.length)}`, command.position);
    }
    host.removeRule(command.n - 1);
    return `removed rule ${command.n}`;
  });
  // `rules` lists the rules, numbered as `remove N` numbers them, an off one marked; it changes nothing.
  commands.register<null>({
    name: "rules",
    usage: "rules",
    summary: "Lists the style rules in the order they apply, numbered, an off one marked.",
    parse: (line) => {
      const [extra] = wordsAfterFirst(line);
      if (extra) throw new CommandError("'rules' takes nothing after it", extra.at);
      return null;
    },
    run: () => {
      const { rules, installed: scene } = host.session;
      if (rules.length === 0) return "rules · none";
      return `rules · ${rules.map((rule, k) => `${k + 1} ${host.describeSetting(rule)} `
        + `${scene ? saidText(scene, rule) : rule.text}${fixedNote(rule)}${rule.off ? " (off)" : ""}`).join(" · ")}`;
    },
  });
  // `rule N …`: rule N (from 1, or `last`) turned off or on, moved, or replaced in its place. Each change is a new
  // array of rules, so one undo step; a line that changes nothing is none.
  commands.register<RuleEdit>({
    name: "rule",
    usage: "rule N off|on|up|down|to M|= LINE",
    summary: "Turns the rule numbered N (or the last) off or on, moves it, or replaces it with the rule a line adds.",
    parse: parseRuleEdit,
    run: (edit) => {
      const { session } = host;
      const rules = session.rules, count = rules.length;
      const k = edit.n.toLowerCase() === "last" ? count - 1 : Number(edit.n) - 1;
      if (k < 0 || k >= count) throw new CommandError(`there is no rule ${edit.n}: ${ruleCount(count)}`, edit.at);
      const n = k + 1;
      /** Redraw when the rules changed. */
      const changed = () => {
        if (session.rules !== rules) host.restyle?.();
      };
      if (edit.kind === "off" || edit.kind === "on") {
        session.setRuleOff(k, edit.kind === "off");
        changed();
        return `rule ${n} · ${edit.kind}`;
      }
      if (edit.kind === "line") {
        const { text, mask, atoms } = chosen(host, edit.selection);
        if (atoms === 0) throw new CommandError(`'${edit.selection.text}' selects no atoms`, edit.selection.position);
        session.replaceRule(k, edit.setting, text, mask);
        changed();
        return `rule ${n} · ${host.describeSetting(edit.setting)} · ${atoms} atoms`;
      }
      let to: number;
      if (edit.kind === "up") {
        if (k === 0) throw new CommandError(`rule ${n} is first`, edit.verb);
        to = k - 1;
      } else if (edit.kind === "down") {
        if (k === count - 1) throw new CommandError(`rule ${n} is last`, edit.verb);
        to = k + 1;
      } else if (edit.kind === "to") {
        const m = Number(edit.to.text);
        if (m < 1 || m > count) {
          throw new CommandError(`there is no place ${edit.to.text}: ${ruleCount(count)}`, edit.to.at);
        }
        to = m - 1;
      } else {
        throw new Error(`rule ${n}: no move '${edit.kind}'`); // off and on are answered above
      }
      session.moveRule(k, to);
      changed();
      return `rule ${n} → ${to + 1}`;
    },
  });
  // The base style is given again only when it differs from the one the scene shown opened with (openingStyle of the
  // installed scene; DEFAULT_STYLE with none), and the plane removed only when there is one.
  add(commands, "reset", "reset", "Removes every rule, the base style's changes and the clipping plane.", () => {
    host.resetRules();
    const style = host.session.style, installed = host.session.installed;
    const opening = installed ? openingStyle(installed) : { ...DEFAULT_STYLE };
    if (host.changeStyle && !sameStyle(style, opening)) host.changeStyle(opening);
    if (host.camera && host.camera.front !== null) host.camera.setFront(null);
    return `reset · rules, base style and clipping plane${resetAnswer(host)}`;
  });
}

/** The selection at `position` in the line, its text trimmed: `selected` alone, or parsed (its errors placed). */
export function selectionAt(text: string, position: number): CommandSelection {
  if (text.toLowerCase() === "selected") return { text, position, current: true, parsed: null };
  try {
    return { text, position, current: false, parsed: parseSelection(text) };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
}

/** The words after a line's first, each with where it starts. */
function wordsAfterFirst(line: string): { text: string; at: number }[] {
  return Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], at: m.index ?? 0 })).slice(1);
}

/**
 * Register `define NAME = SEL`, `undefine NAME` and `sets`, the named sets of the installed scene, through the
 * session. None of them is an undo step.
 */
export function registerSetCommands(commands: Commands, host: { readonly session: Session }): void {
  REPLAYING.set(host.session, () => commands.replaying);
  const needs = (at: number) => new CommandError("'define' needs NAME = SEL", at);
  commands.register<{ name: string; selection: CommandSelection }>({
    name: "define",
    usage: "define NAME = SEL",
    summary: "Names the atoms SEL selects now: the name then works wherever a selection does.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'define' command`);
      const after = word.index + word[0].length;
      const named = /^(\s*)([^\s=]*)/.exec(line.slice(after))!;
      const at = after + named[1].length, name = named[2];
      if (!name) throw needs(at);
      const why = badSetName(name), saved = commands.replaying && LATER_WORDS.includes(name.toLowerCase());
      if (why && !saved) throw new CommandError(`'${name}' cannot name a set: ${why}`, at);
      const end = at + name.length;
      const equals = /^\s*=/.exec(line.slice(end));
      if (!equals) throw needs(line.slice(end).trim() ? end + line.slice(end).search(/\S/) : line.length);
      const rest = line.slice(end + equals[0].length);
      const text = rest.trim();
      if (!text) throw needs(line.length);
      return { name, selection: selectionAt(text, end + equals[0].length + rest.length - rest.trimStart().length) };
    },
    run: ({ name, selection }) => {
      const { scene, text, mask, atoms, residues } = chosen(host, selection);
      if (atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, selection.position);
      host.session.defineSet(name, { scene, mask, atoms, residues, text });
      const frame = host.session.setNamed(name)?.frame;
      const fixed = frame === undefined ? "" : ` · fixed at frame ${frame}`;
      return `define ${name} · ${atoms} atoms · ${residues} residues${fixed}`;
    },
  });
  commands.register<{ name: string; at: number }>({
    name: "undefine",
    usage: "undefine NAME",
    summary: "Removes the set of that name; what was made through it stays as it is.",
    parse: (line) => {
      const [name, extra] = wordsAfterFirst(line);
      if (!name) throw new CommandError("'undefine' needs NAME", line.length);
      if (extra) throw new CommandError(`'undefine' takes one name, found '${line.slice(extra.at).trim()}'`, extra.at);
      return { name: name.text, at: name.at };
    },
    run: ({ name, at }) => {
      const set = host.session.setNamed(name);
      if (!set) throw new CommandError(`there is no set '${name}'`, at);
      host.session.undefineSet(name);
      return `undefine ${set.name}`;
    },
  });
  commands.register<null>({
    name: "sets",
    usage: "sets",
    summary: "Lists the named sets, in the order defined, with their atoms.",
    parse: (line) => {
      const [extra] = wordsAfterFirst(line);
      if (extra) throw new CommandError("'sets' takes nothing after it", extra.at);
      return null;
    },
    run: () => {
      const sets = host.session.sets;
      if (sets.length === 0) return "sets · none";
      return `sets · ${sets.map((s) => {
        const said = saidText(s.scene, s); // the set's own text goes unsaid
        return `${s.name} ${formatCount(s.atoms)}${fixedNote(s)}${said === s.text ? "" : ` ${said}`}`;
      }).join(" · ")}`;
    },
  });
}

/** What `orient` needs of the view. */
export interface OrientHost {
  /** The installed scene and the selection. */
  readonly session: Session;
  /** The camera it turns (its target, distance and front plane kept). */
  readonly camera: Pick<Camera, "rotation" | "setRotation">;
  /**
   * The points drawn now that are not in the mask (on the installed scene), x, y, z each: the atoms of radius above 0
   * as drawn, and the CA of every residue drawn as cartoon. Nothing is built again for it.
   */
  occluders(scene: Scene, mask: Uint8Array): Float32Array;
  /** The lines of the measures drawn that end on an atom of the mask, among the sticks drawn (core/lines_seen.ts's
   * linesAmong): it looks from where they are read. Null, or not given: as with none. */
  lines?(scene: Scene, mask: Uint8Array): LinesAmong | null;
}

/** Register `orient SEL`: the camera turned to look at SEL from its clearest side, through the host. */
export function registerOrientCommand(commands: Commands, host: OrientHost): void {
  commands.register<CommandSelection>({
    name: "orient",
    usage: "orient SEL",
    summary: "Turns the camera to look at the selection from its clearest side.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not an 'orient' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim();
      if (!text) throw new CommandError("'orient' needs a selection", word.index);
      return selectionAt(text, end + (rest.length - rest.trimStart().length));
    },
    run: (selection) => {
      const { scene, mask, atoms } = chosen(host, selection);
      if (atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, selection.position);
      const p = scene.positions, points = new Float32Array(atoms * 3);
      for (let i = 0, k = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        points[k++] = p[i * 3];
        points[k++] = p[i * 3 + 1];
        points[k++] = p[i * 3 + 2];
      }
      const chosenView = orient(points, host.occluders(scene, mask), host.camera.rotation, host.lines?.(scene, mask));
      host.camera.setRotation(chosenView.rotation);
      return `orient · ${atoms} atoms · ${chosenView.score} in front`;
    },
  });
}
