// Sessions: the view saved as the command lines that rebuild it, and opened again by running them.
//
//   session save NAME · session open NAME · sessions
//
// `session save NAME` writes, one command per line, in this order: the lines that make the objects, open and closed
// since, with their `close` lines and `object NAME off` for each hidden object (object_lines.ts); `pose N` for the pose
// shown; `wrap on` while the molecules are wrapped, the fit and the frame shown (so every line after them is evaluated
// at the frame saved), `align off` first when a copy's lines held it, so that no copy's fit is left, and then `wrap
// off` when a copy's lines left it on (none of these while no docking or trajectory is open); the
// base style (`style`, `scheme`, `thickness`, `water`, `ions`,
// `hydrogens`); the rules, in order, each as the line that makes it (a colour or scheme rule on one part ending with
// `, PART`; a rule on no atoms too, which an opening session keeps on none), an off one's followed at
// once by `rule last off` (an open kept pose's own rule, told apart by identity, left out: its `pose add` line makes
// it again), then `rule K to M` for each open kept pose's own rule that was not first, so that the rules come back in
// their order; a comment, `# focus: rules N N ...`, the numbers of those that are focus's, when some are
// (focus_commands.ts), and another, `# figure: rules N N ...`, of those a `figure` made (focus_rules.ts); the named sets, in the order defined, each as `define NAME = TEXT`; `look`, then `background`, `outline` and
// `shadows` when set, then `plate TEXT` while there is a plate and `label size N` when it is not 13; with a calculation shown, `bonds metal-metal on` when it is
// on, a line for each bond put or taken by hand and the `lobes` lines that differ; the interactions; the surface (`surface SEL`, then
// `surface color MODE [R]` when not chain); the residue labels; the measures; the box; `select TEXT`; `view …`, then `clip D`. Each module holding part of that
// state gives its own lines (the host's `lines`). The text of a rule, a set, the selection, a measure, the interactions,
// a fit or a copy is written through kept_text.ts: itself while it selects the very atoms kept with it, else their index
// ranges (an object added, closed or copied since, a `within` fixed at another frame).
// The text, after a first line that says how its numbers are read (LETTERS_READ), is posted to /api/session/NAME, which
// saves it as NAME.vitrall where the figures go; it answers at once 'session save · NAME.vitrall · L lines · saving…' (L
// the commands and that first line), then '… · saved PATH'. It refuses, writing nothing, when the objects cannot be made
// again (object_lines.ts).
//
// `session open NAME` reads the file back. What it opens is a scene of its own, its key NAME.vitrall (app/opening.ts),
// a name no scene the server lists has: the one shown is kept as it is, and only then is put back
// what the file does not say: the figure modifiers to the look's own (no plate, the labels at 13), the interactions' partners and
// distances switches to their defaults, the lobes' look and the pairs of metals to how the view starts. A session whose
// first line opens no scene acts on the one shown, that put back before the line. It dispatches the lines one by one (origin `session`), each once the one before has completed: its
// later answer, and the load it started (an opening, an object added or closed, a pose shown, a frame), whose failure is
// the line's (a frame or pose superseded, resolving null, never drawn, too: 'frame N was not shown', 'pose N was not
// shown'); blank lines and lines starting with `#` are skipped, but that those two comments give focus those rules
// back as they are reached: the next `focus`, and `focus off`, take them as they would have. A scene the session opens starts bare, with nothing of an
// earlier visit, the lines after it giving its rules, its selection, its sets and its plane. It stops at the first line
// refused or failing, 'session open · NAME · line K: MESSAGE' (at 0), nothing after it run, and at the first line whose
// turn comes once an opening of anybody else, asked for before the session or since, has installed another scene
// (OVERTAKEN), so that none runs on another scene than its own; one that fails, or shows the scene shown, stops nothing;
// else answers 'session open · NAME · L lines' once all are done, L the lines it ran: one less than the save said, which
// counts the file's first. That one, a comment, says that its `resi 221` is not 221A (LETTERS_READ); in a file without it,
// saved before insertion codes were read or written by hand, `resi 221` took both, and each line is run with the range that
// takes them now (old_numbers.ts). `sessions` lists the names saved, one per line, or 'no sessions'. No DOM and no GPU here.
import { backgroundName, type Modifiers } from "../core/figure.ts";
import type { RuleSetting, Style } from "../core/style.ts";
import type { Scene } from "../core/scene.ts";
import { type CommandResult, type Commands, waitingAnswer } from "./commands.ts";
import { NAME_MESSAGE } from "./figure_commands.ts";
import type { FocusRules } from "./focus_commands.ts";
import { CommandError } from "./grammar.ts";
import { keptText } from "./kept_text.ts";
import { objectLines, type SavedObjects } from "./object_lines.ts";
import { letteredNumbers, LETTERS_READ, lettersTaken, readsLetters } from "./old_numbers.ts";
import { Superseded } from "./scene_commands.ts";
import { plateSessionLines } from "./view_commands.ts";

/** A rule as a session writes it: its setting and its text, whether it is off, and its atoms (a Session's have them). */
export type SessionRuleText = RuleSetting & { readonly text: string; readonly off?: true; readonly mask?: Uint8Array };

/**
 * The selection or a set as a session writes it: its text, with its atoms on their scene (a Session's have them). One
 * whose text no longer selects them there (an object closed before them, its `index` numbers shifted; a `within` fixed
 * at another frame) is written by their index ranges.
 */
export interface SavedSelection {
  readonly text: string;
  readonly scene?: Scene;
  readonly mask?: Uint8Array;
}

/** The view's own state a session writes (the Session's): its objects, open and closed, and its rules as
 * object_lines.ts reads them, and the rest. */
export interface SessionState extends SavedObjects<SessionRuleText> {
  /** The scene installed (a Session's): a rule's text is checked on it, at the frame saved, before it is written. */
  readonly installed?: Scene | null;
  readonly style: Style;
  readonly look: string;
  readonly modifiers: Modifiers;
  readonly selection: SavedSelection | null;
  /** The named sets, in the order defined. */
  readonly sets: readonly (SavedSelection & { readonly name: string })[];
}

/** The selection's or a set's text as its line writes it: what keptText gives for its atoms on its scene, so that the
 * line selects those very atoms; its text alone when no scene and mask are given. */
function savedText({ text, scene, mask }: SavedSelection): string {
  return scene && mask ? keptText(scene, text, mask) : text;
}

/** The lines of the modules that hold state of their own, each module's own. */
export interface SessionLines {
  /** With a calculation shown, its bonds as chosen and put by hand (core/bond_edits.ts's bondLines), then the lobes' look
   * (lobe_commands.ts's lobeLines); without this entry, none. */
  calculation?(): string[];
  /** InteractionLines.sessionLines. */
  interactions(): string[];
  /** SurfaceShown.sessionLines: `surface SEL`, then `surface color MODE [R]` when not the atoms'. */
  surface(): string[];
  /** LabelsShown.sessionLines. */
  labels(): string[];
  /** MeasureLines.sessionLines. */
  measures(): string[];
  /** WrapLines.sessionLines, `wrap on` while the molecules are wrapped, then AlignLines.sessionLines: on a trajectory,
   * the fit at its frame, then the frame shown. */
  fit(): string[];
  /** BoxLines.sessionLines. */
  box(): string[];
  /** viewSessionLines of the camera. */
  view(): string[];
  /** clipSessionLines of the camera's front plane. */
  clip(): string[];
}

/** A line dispatched by a session: its result (null for a blank line), and the load it started, if any. */
export interface SessionDispatch {
  readonly result: CommandResult | null;
  /** The opening, object added or closed, pose shown or frame sought the line started: rejects when that load fails, an
   * opening overtaken with Superseded, a step never drawn saying of which frame; a frame sought or a pose shown resolves
   * null when superseded, never drawn, and an object not added, its scene no longer the one installed, false. */
  readonly load: Promise<unknown> | null;
}

/**
 * A line dispatched by `run`, which gives its result and the load it started: now; or, when it waits for the water of the
 * frame shown (commands.ts), in its turn, its answer and its load then to come. The load also rejects when the line, once
 * run, is refused, or is not run; it resolves undefined, never null (superseded), when the line, once run, started none.
 */
export function dispatchInTurn(commands: Commands, line: string, run: () => SessionDispatch): SessionDispatch {
  const ran = commands.turnOf(line, run);
  if (!ran) return run();
  const load = ran.then(({ result, load }) => {
    if (result && !result.ok) throw `error at ${result.position}: ${result.message}`; // as the panel says it
    return load ?? undefined;
  });
  load.catch(() => undefined); // who reads the answer may have no use for it
  return { result: waitingAnswer(ran.then(({ result }) => result)), load };
}

/** The scene an `open` line of a session makes: one of its own, which takes the place of no other. */
export interface SessionScene {
  /** Its key: the session's file, NAME.vitrall. */
  readonly session: string;
  /** Called once the scene shown before has been kept, before this one is installed. */
  readonly left?: () => void;
}

/** Runs a session's line, its turn come; throws, `run` not called, once another scene is installed. */
export type SessionTurn = <T>(run: () => T) => T;

/** Why a session's line is not run, once another scene is installed. */
const OVERTAKEN = "another scene was opened, so this line and those after it were not run";

/** What the session commands need of the view. */
export interface SessionHost {
  readonly session: SessionState;
  /** The docking open (its entry and the pose shown, a file index: the pose browser), or null. */
  docking(): { readonly name: string; readonly shown: number } | null;
  readonly lines: SessionLines;
  /** Which of the rules are focus's (registerFocusCommands); without it, no session says it nor gives them back. */
  readonly focus?: FocusRules;
  /** The names of the scenes the server lists, plans excluded, as they are now. */
  scenes(): readonly string[];
  /** Dispatch a line with the origin `session`, run through `turn` when its turn comes; `scene`, given with an `open`
   * line: the scene it opens, bare. */
  dispatch(line: string, turn: SessionTurn, scene?: SessionScene): SessionDispatch;
  /** How many openings have installed a scene, or brought one back, so far, by anyone (Opening.installs): the scene
   * installed is another once it changes (when not given, it never is). */
  openings?(): number;
  /** Put back what a session file does not say: the figure modifiers to the look's own, the interactions' partners and
   * distances switches to their defaults, the lobes' look and the pairs of metals to how the view starts. */
  baseline(): void;
  /** POST the text to /api/session/NAME: the server's JSON answer; rejects if the post fails. */
  save(name: string, text: string): Promise<unknown>;
  /** GET /api/session/NAME: its text, or null when there is no session of that name; rejects if the request fails. */
  read(name: string): Promise<string | null>;
  /** GET /api/sessions: the names saved; rejects if the request fails. */
  list(): Promise<readonly string[]>;
}

/** A session's name: png's rule, letters, digits, '-' and '_', 1 to 64 characters. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** A rule's colour (0 to 255 each) as #rrggbb. */
function hex(rgb: readonly number[]): string {
  return `#${rgb.map((v) => Math.round(Math.min(Math.max(v, 0), 255)).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The line that makes a rule again, on its text: show or hide, draw, color (a colour as #rrggbb, a scheme by its
 * command name: `color ss, resn BEN`), ending with `, PART` when it colours one part (`color #f0962c, resn BEN,
 * cartoon`), show or hide cartoon, opacity (its percent: `opacity 40, protein, surface`).
 */
export function ruleSessionLine(rule: SessionRuleText): string {
  switch (rule.kind) {
    case "show": return `${rule.value ? "show" : "hide"} ${rule.text}`;
    case "representation": return `draw ${rule.value}, ${rule.text}`;
    case "color": return `color ${hex(rule.value)}, ${rule.text}${rule.part ? `, ${rule.part}` : ""}`;
    case "scheme": return `color ${rule.value}, ${rule.text}${rule.part ? `, ${rule.part}` : ""}`;
    case "cartoon": return `${rule.value ? "show" : "hide"} cartoon, ${rule.text}`;
    case "opacity": return `opacity ${Math.round(rule.value * 100)}, ${rule.text}${rule.part ? `, ${rule.part}` : ""}`;
  }
}

/**
 * The line that makes a person's rule again when the session opens (at the frame saved, on the same objects): on the
 * words that name exactly the rule's atoms on the scene now, else on their index ranges (keptText: an object
 * added, closed or copied since, a `within` fixed at another frame). A rule on no atoms keeps its text while that
 * selects none (a later pose can give it atoms again), and is on `none` once it selects some; a session's line keeps its
 * rule on no atoms, so the `rule last off` or `rule K to M` after it act on it. Without a scene or a mask, its text's line.
 */
function savedRuleLine(rule: SessionRuleText, scene: Scene | null | undefined): string {
  const { text, mask } = rule;
  return ruleSessionLine(scene && mask ? { ...rule, text: keptText(scene, text, mask) } : rule);
}

/** The comments that say which of the rules listed are focus's, and which of those a `figure` made, by their numbers from 1:
 * none of a kind when none is. */
function focusLines(focus: FocusRules): string[] {
  const said = (whose: string, numbers: readonly number[]) => (numbers.length > 0 ? [`# ${whose}: rules ${numbers.join(" ")}`] : []);
  return [...said("focus", focus.numbers()), ...said("figure", focus.figures())];
}

/** Give focus the rules such a comment says; any other line gives none. */
function giveFocus(focus: FocusRules, line: string): void {
  const said = /^\s*# (focus|figure): rules((?: \d+)+)\s*$/.exec(line);
  if (said) focus.take(said[2].trim().split(" ").map(Number), said[1] === "figure");
}

/**
 * The lines that rebuild the view, in the order the file holds them. A CommandError at 0 when no scene is open, or when
 * the objects cannot be made again (objectLines).
 */
export function sessionLines(host: Pick<SessionHost, "session" | "docking" | "lines" | "scenes" | "focus">): string[] {
  const { session, lines } = host;
  if (session.objects.length === 0) throw new CommandError("no scene is shown", 0);
  const docking = host.docking();
  // The rules the object lines give back as the session opens, in the order they come: each the saved rule it is.
  const { lines: out, rules: replayed, refitted } = objectLines(session, host.scenes());
  if (docking) out.push(`pose ${docking.shown + 1}`);
  // The fit, ending at the frame shown: every line after it is evaluated at the frame saved. A copy's fit goes first;
  // a trajectory closed has none. So does what a copy's lines wrapped, when the frame shown is not.
  const fit = lines.fit();
  if (refitted && fit.length > 0) {
    out.push("align off");
    if (!fit.includes("wrap on") && out.lastIndexOf("wrap on") > out.lastIndexOf("wrap off")) out.push("wrap off");
  }
  out.push(...fit);
  const style = session.style;
  const on = (value: boolean) => (value ? "on" : "off");
  out.push(`style ${style.representation}`, `scheme ${style.color}`, `thickness ${String(style.thickness)}`,
    `water ${on(style.showWater)}`, `ions ${on(style.showIons)}`, `hydrogens ${on(style.showHydrogens)}`);
  for (const rule of session.rules) {
    if (replayed.includes(rule)) continue;
    out.push(savedRuleLine(rule, session.installed));
    replayed.push(rule);
    if (rule.off) out.push("rule last off");
  }
  // The kept poses' own rules came first: each moved to its place among the others (the last rule on an atom wins).
  // From the last place back, so that the places after the one filled are final.
  const order = session.rules.filter((r) => replayed.includes(r));
  for (let i = order.length - 1; i >= 0; i--) {
    const j = replayed.indexOf(order[i]);
    if (j === i) continue;
    replayed.splice(j, 1);
    replayed.splice(i, 0, order[i]);
    out.push(`rule ${j + 1} to ${i + 1}`);
  }
  if (host.focus) out.push(...focusLines(host.focus));
  for (const set of session.sets) out.push(`define ${set.name} = ${savedText(set)}`);
  out.push(`look ${session.look}`);
  const { background, outline, shadows, labels } = session.modifiers;
  if (background !== null) out.push(`background ${backgroundName(background)}`);
  if (outline !== null) out.push(`outline ${on(outline)}`);
  if (shadows !== null) out.push(`shadows ${on(shadows)}`);
  out.push(...plateSessionLines(session.modifiers));
  if (labels !== undefined) out.push(`label size ${labels}`);
  out.push(...lines.calculation?.() ?? [], ...lines.interactions(), ...lines.surface(), ...lines.labels(),
    ...lines.measures(), ...lines.box());
  if (session.selection) out.push(`select ${savedText(session.selection)}`);
  out.push(...lines.view(), ...lines.clip());
  return out;
}

/** An error's message. */
function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Post the lines through the host, LETTERS_READ before them: the saved answer, or an error at 0 if the post fails. */
async function save(host: SessionHost, name: string, lines: readonly string[], head: string): Promise<CommandResult> {
  try {
    const answer = await host.save(name, `${[LETTERS_READ, ...lines].join("\n")}\n`);
    const saved = typeof answer === "object" && answer !== null ? (answer as { saved?: unknown }).saved : undefined;
    if (typeof saved !== "string") throw new Error("the server did not say where it saved the session");
    return { ok: true, text: `${head} · saved ${saved}` };
  } catch (e) {
    return { ok: false, position: 0, message: `${name}.vitrall not saved: ${message(e)}` };
  }
}

/** Whether a line is a comment or blank: a session skips it. */
function skipped(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === "" || trimmed.startsWith("#");
}

/** Why a line did not complete, and where in it; `overtaken` when another scene took the place of its own. */
export interface LineFailure {
  readonly position: number;
  readonly message: string;
  readonly overtaken?: true;
}

/**
 * A line's completion: its later answer and the load it started; what failed, or null when it completed. A `frame` or
 * `pose` line whose load resolves null was superseded, its frame or pose never drawn: that fails it too (a `step`'s load
 * rejects then, saying so itself). So does another scene taking the place of the one its opening was to install, or of the
 * one its object was to be added to (`overtaken`). It is what a session asks of each of its lines, and what `vitrall cmd`
 * waits for (app/remote_commands.ts). Rejects as the later answer does, if it does.
 */
export async function completion(line: string, { result, load }: SessionDispatch): Promise<LineFailure | null> {
  if (result && !result.ok) return { position: result.position, message: result.message };
  let said = result?.text;
  if (result?.later) {
    const later = await result.later;
    if (!later.ok) return { position: later.position, message: later.message };
    said = later.text;
  }
  if (load) {
    let loaded: unknown;
    try {
      loaded = await load;
    } catch (e) {
      return { position: 0, message: message(e), ...(e instanceof Superseded ? { overtaken: true } : {}) };
    }
    if (loaded === false) return { position: 0, message: "another scene was opened", overtaken: true };
    const superseded = loaded === null ? /^\s*(frame|pose)\s+(\S+)/i.exec(line) : null;
    if (superseded) {
      // The number the line resolved to, from its answer (`pose next` answers `pose 3`), else the line's own word.
      const kind = superseded[1].toLowerCase();
      const answered = new RegExp(`^${kind} (\\d+)`).exec(said ?? "");
      return { position: 0, message: `${kind} ${answered ? answered[1] : superseded[2]} was not shown` };
    }
  }
  return null;
}

/**
 * Read the session and dispatch its lines one by one, each once the one before has completed; '#' and blank lines
 * skipped (focus given the rules that giveFocus reads), the numbers of a file of before read as they were (old_numbers.ts). An unknown name is refused at `at`; a line
 * refused or failing stops it, and so does another scene installed.
 */
async function replay(host: SessionHost, name: string, at: number): Promise<CommandResult> {
  const openings = () => host.openings?.() ?? 0;
  /** The scene installed that the lines are for, as `openings` tells it: the one shown as the session was asked for, then
   * each its own lines install. */
  let known = openings();
  const overtaken = () => openings() !== known;
  const turn: SessionTurn = (run) => {
    if (overtaken()) throw new Error(OVERTAKEN);
    return run();
  };
  let text: string | null;
  try {
    text = await host.read(name);
  } catch (e) {
    return { ok: false, position: 0, message: `session '${name}' not read: ${message(e)}` };
  }
  if (text === null) return { ok: false, position: at, message: `no session '${name}'` };
  const lines = text.split(/\r?\n/);
  const opens = (line: string) => /^open$/i.test(/\S+/.exec(line)?.[0] ?? "");
  // The scene shown is changed only by a session that opens none first: else it is kept before the baseline. Such a one is
  // for the scene shown as it was asked for; one that opens its own, whatever was opened while its file was read.
  const first = lines.findIndex((line) => !skipped(line));
  if (first >= 0 && opens(lines[first])) known = openings();
  else if (!overtaken()) host.baseline();
  const sceneOf = (k: number): SessionScene => ({ session: `${name}.vitrall`, left: () => {
    known = openings(); // the scene being installed is the session's own
    if (k === first) host.baseline();
  } });
  const asWritten = readsLetters(lines);
  let count = 0;
  for (let k = 0; k < lines.length; k++) {
    if (skipped(lines[k])) {
      if (host.focus && !overtaken()) giveFocus(host.focus, lines[k]);
      continue;
    }
    // On the scene installed as it is about to run: what the lines before it opened, added or closed.
    const line = asWritten ? lines[k] : lettersTaken(lines[k], letteredNumbers(host.session?.installed));
    let failed: string | null;
    // In an empty window an `add` is an opening, the session's own.
    const started = /^\s*add\s/i.test(line) && host.session.objects.length === 0;
    try {
      const why = await completion(line, opens(line) ? host.dispatch(line, turn, sceneOf(k)) : host.dispatch(line, turn));
      failed = why && (why.overtaken ? OVERTAKEN : why.message);
    } catch (e) {
      failed = message(e);
    }
    // What failed for its scene having left while it waited its turn in the queue (a pose, a frame, a copy, a close).
    if (failed !== null && !opens(line) && overtaken()) failed = OVERTAKEN;
    if (failed !== null) return { ok: false, position: 0, message: `session open · ${name} · line ${k + 1}: ${failed}` };
    if (started) known = openings();
    count++;
  }
  return { ok: true, text: `session open · ${name} · ${count} lines` };
}

/** What a session line asks. */
type SessionArgs = { kind: "save" | "open"; name: string; position: number };

const USAGE = "'session' takes save NAME or open NAME";

/** Read a line 'session save NAME' or 'session open NAME'; a CommandError at the word that is wrong. */
export function parseSession(line: string): SessionArgs {
  const words = Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], at: m.index ?? 0 }));
  const verb = words[1];
  if (!verb) throw new CommandError(USAGE, line.length);
  const kind = verb.text.toLowerCase();
  if (kind !== "save" && kind !== "open") throw new CommandError(USAGE, verb.at);
  const name = words[2];
  if (!name) throw new CommandError(`'session ${kind}' needs a name`, line.length);
  if (!NAME.test(name.text)) throw new CommandError(NAME_MESSAGE, name.at);
  const extra = words[3];
  if (extra) throw new CommandError(`'session ${kind}' takes one name, found '${line.slice(extra.at).trim()}'`, extra.at);
  return { kind, name: name.text, position: name.at };
}

/** Register `session save NAME`, `session open NAME` and `sessions`, after the commands a session's lines run. */
export function registerSessionCommands(commands: Commands, host: SessionHost): void {
  commands.register<SessionArgs>({
    name: "session",
    usage: "session save NAME · session open NAME",
    summary: "Saves the view as the command lines that rebuild it, through the server, or opens a session saved by "
      + "running its lines.",
    parse: parseSession,
    run: ({ kind, name, position }) => {
      if (kind === "save") {
        const lines = sessionLines(host);
        // Those a session opened runs, not the comments (what `superpose` answered), and the file's first, LETTERS_READ.
        const head = `session save · ${name}.vitrall · ${lines.filter((line) => !skipped(line)).length + 1} lines`;
        return { text: `${head} · saving…`, later: save(host, name, lines, head) };
      }
      return { text: `session open · ${name} · reading…`, later: replay(host, name, position) };
    },
  });
  commands.register<null>({
    name: "sessions",
    usage: "sessions",
    summary: "Lists the sessions saved, one per line.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      const end = word ? word.index + word[0].length : 0;
      const after = line.slice(end);
      const rest = after.trim();
      if (rest) {
        throw new CommandError(`'sessions' takes no value, found '${rest}'`, end + after.length - after.trimStart().length);
      }
      return null;
    },
    run: () => ({
      text: "sessions · asking the server…",
      later: host.list().then(
        (names): CommandResult => ({ ok: true, text: names.length > 0 ? names.join("\n") : "no sessions" }),
        (e: unknown): CommandResult => ({ ok: false, position: 0, message: `sessions not read: ${message(e)}` })),
    }),
  });
}
