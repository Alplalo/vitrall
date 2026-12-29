// The interactions command, that asks the server's engine (POST /api/interactions, src/vitrall/noncovalent/) what holds a
// selection's residues to their surroundings:
//
//   interactions SEL
//   interactions off
//   interactions partners on|off
//   interactions distances on|off
//   interactions possible on|off
//
// Group A is every one of SEL's residues. The system sent is every residue with an atom within 8 Å of SEL
// (SURROUNDING), waters among them, with their bonds and the positions now shown (the trajectory frame, or the pose).
// The view never decides what is water: the server takes what the engine calls water out of group A, and
// makes group B of every other residue that is not water. Waters stay in the system but in neither group: the engine
// uses them as bridges on its own.
// What is of a structure laid on SEL's is not sent, and the first line says so (laid.ts's leftOut); where that is so for
// some of SEL's objects alone, the engine is asked once for each part, one request after the other.
//
// It answers at once, 'interactions · asking the engine…', and later the engine's interactions: a first line
// 'interactions · N (k1 TYPE1, k2 TYPE2, …)[ · M possible (…)]' counted by type, those only possible apart, ending with the
// hydrogens the engine placed (placedText), then one line per interaction, by type then distance: 'TYPE · RESA NUMA ATOMS_A
// → RESB NUMB ATOMS_B · D Å[ · ANG°][ · in the salt bridge][ · possible]'. The result is kept in the session, as `interactions`,
// with the installed scene's indices, and drawn through the host as rows of dots (core/interaction_lines.ts's segments), in
// place of those drawn before. `interactions off` removes them. While they are drawn, they follow the positions shown: a
// new pose or trajectory frame asks the engine again, one request at a time, and only an answer for the positions still
// shown is drawn. With the lines, their partners (the residues each drawn interaction names on either side, and those of
// its bridging waters) are drawn as sticks through the host (partnerMask), not as a rule. Each piece drawn from atom to
// atom carries its length as a label at its midpoint ('2.9 Å', distanceLabels; none on a ring's or a group's centre): a
// list of their own (`distances`), gone with the lines. Three switches (interaction_switches.ts), on by default and kept for
// later results, hide the partners, the distances and those only possible. A pose or a frame followed that brings a result
// drawn is logged, 'interactions · pose N · COUNTS' ('frame N'), then what was placed when it is not what was last said. No
// DOM here. The system sent and the texts are interaction_texts.ts's; the lines drawn and their distances, without those
// that end on an atom of a hidden object, interaction_drawn.ts's.
import { type CarriedObject, type Carry, carryBetween } from "../core/carry.ts";
import type { InteractionSegment } from "../core/interaction_lines.ts";
import type { Label } from "../core/labels.ts";
import type { EngineEvent, InteractionsAnswer, InteractionsPayload } from "../net/api.ts";
import type { Scene } from "../core/scene.ts";
import { evaluateSelection, parseSelection, type SelectionContext } from "../core/select.ts";
import type { CommandResult, Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import { type InteractionArgs, parseInteractions } from "./interaction_args.ts";
import { interactionsDrawn, NO_LABELS } from "./interaction_drawn.ts";
import { interactionSwitches } from "./interaction_switches.ts";
import { counted, eventsShown, type FollowCause, followedLine, interactionLines, ordered, partnerMask, placedText,
  type Question, questionsAround } from "./interaction_texts.ts";
import { keptText } from "./kept_text.ts";
import { leftOut } from "./laid.ts";
import { chosen, namedTerms, setsOn } from "./selection_commands.ts";
import type { Session } from "./session.ts";

export { type InteractionArgs, parseInteractions };

/** What the last `interactions SEL` found: on which scene, for which selection, its events, with the scene's indices, in
 * the order its lines list them, and the hydrogens placed, as the first line ends (absent: none). */
export interface Interactions {
  scene: Scene;
  text: string;
  events: EngineEvent[];
  placed?: string;
}

declare module "./session.ts" {
  interface Session {
    /** What the last `interactions SEL` found; absent before any. */
    interactions?: Interactions;
  }
}

/** The partners drawn: atoms of a scene, one byte per atom (1 a partner). */
export interface Partners {
  scene: Scene;
  mask: Uint8Array;
}

/** What the interactions command needs of the view. */
export interface InteractionHost {
  /** The installed scene and the selection; the result is kept on it. */
  readonly session: Session;
  /** POST the system to /api/interactions: the server's answer; rejects with the server's message (400, 500). */
  ask(payload: InteractionsPayload): Promise<InteractionsAnswer>;
  /** Draw these segments (core/interaction_lines.ts's) in place of those drawn before, or none with null. */
  draw?(segments: InteractionSegment[] | null): void;
  /** Say in the console that following failed (the lines were removed). */
  warn?(message: string): void;
  /** `session.interactions` was set to a new result, or removed: called once for each change, after it. */
  changed?(): void;
  /**
   * Draw these atoms as the interactions' partners (sticks, not a rule) in place of those drawn before, or none with
   * null: called when they change, and on each `interactions partners on|off`, before its answer; and on the scene atoms
   * moved to make (Session.move), with `redraw` false: the same partners, which the view draws as it draws that scene.
   */
  partners?(partners: Partners | null, redraw?: boolean): void;
  /** Called on each `interactions distances on|off`, after session.interactionDistances is set, before its answer. */
  distances?(): void;
  /** The same on each `interactions possible on|off`, once the lines and the partners are those of the events shown. */
  possible?(): void;
  /** The pose shown (`pose`) or the trajectory frame shown (`frame`), from 1; null when there is none. */
  shownAt?(cause: FollowCause): number | null;
  /** Log a line in the console: a result drawn for a pose or a frame followed, 'interactions · pose N · COUNTS'. */
  log?(line: string): void;
}

/** The lines drawn, as the view drives them: they follow the positions shown, or go. */
export interface InteractionLines {
  /** The positions shown changed (a trajectory frame): while lines are drawn, the engine is asked again. */
  follow(): void;
  /** Remove the lines (another scene opened): nothing asked before is drawn. */
  remove(): void;
  /** The query followed, its result and the switches now: what is returned puts them back and draws them (the partners
   * given to the host without a redraw), on the scene they are of, shown again; the engine is asked again only for a
   * result that had not come. */
  keep(): () => void;
  /** Whether a query is followed: each frame shown is then asked about, its waters too. */
  readonly following: boolean;
  /** For a figure asked for now, whenever it is taken: whether it would lack them (`pending`), the result for the positions
   * shown being to come, or they having failed since it was asked for, or before with no one told; and `settled`, which ends
   * once the query followed is answered on the positions shown, or none is followed, and rejects, saying why, when they fail
   * or so failed. A failure of the following is so told to every figure asked for by then; the next goes on without them. */
  forFigure(): { readonly pending: boolean; settled(): Promise<void> };
  /** The distances written on the lines drawn (distanceLabels of the events drawn, on the installed scene), none while
   * `interactions distances off`: labels of their own; the array is replaced on every change, never changed. */
  readonly distances: readonly Label[];
  /**
   * The lines that give them back in a session: 'interactions SEL' while lines are followed, then 'interactions partners
   * off', 'interactions distances off' and 'interactions possible off' for each turned off. SEL is the text they follow (a
   * `selected` term as the saved selection's text and a set's name as the set's text) while it selects exactly the atoms
   * followed on the scene shown, else those atoms' index ranges (keptText); no such line once none of them is there: the
   * following then stops, as soon as the request in flight is answered.
   */
  sessionLines(): string[];
  /** Put the three switches back to their defaults, all on (a session opened starts from them). */
  resetSwitches(): void;
}

/**
 * What the lines drawn follow: the selection as given, its text, the objects it was given on (session.objects then),
 * its atoms when asked (the saved selection's, for `selected` alone), the saved selection's mask each term `selected`
 * named then, if any, and the masks of the named sets then: kept, so selecting something else, or redefining or
 * removing a set, later does not change what is followed. On every other scene the masks are carried from those
 * objects, by atom identity where an object's scene is another (core/carry.ts), never from the scene shown before.
 */
interface Query {
  selection: CommandSelection;
  text: string;
  objects: readonly CarriedObject[];
  mask: Uint8Array;
  selected?: Uint8Array;
  /** The masks of the named sets the query names, on its objects when it was given, by name in lower case. */
  sets: ReadonlyMap<string, Uint8Array>;
}

/** The atoms a query names on a scene (null: none), the objects open then, and, without any, whether what lost them was the
 * closing of an object. */
interface Followed {
  scene: Scene;
  mask: Uint8Array | null;
  objects: Session["objects"];
  closed: boolean;
}

/** All that was found, in order, and what the first line says of the hydrogens placed ('': none). */
interface Answered {
  events: EngineEvent[];
  placed: string;
}

/** The engine's answer checked: it lists events. */
function checked(answer: InteractionsAnswer): InteractionsAnswer {
  if (!answer || !Array.isArray(answer.events)) throw new Error("the server's answer lists no interactions");
  return answer;
}

/**
 * Register `interactions`, asking the server's engine and drawing its answer through the host. While a query is followed,
 * a new installed scene (a pose shown) or follow() (a frame) removes the lines drawn and asks again on the positions now
 * shown. At most one request is in flight: a command's waits its turn (each gets its own answer), and the follow-ups are
 * merged into one, for the newest positions; an answer for positions no longer shown is never drawn, nor one for a query
 * given up (a later `interactions`, `off`, remove()). A failure while following removes the lines and says so, once.
 */
export function registerInteractionCommands(commands: Commands, host: InteractionHost): InteractionLines {
  const session = host.session;
  /** What the lines follow, from `interactions SEL` until off, remove() or a failure; null when none. */
  let query: Query | null = null;
  /** The atoms the query followed names on the scene and positions shown (null: none), found as they change (track),
   * whenever the engine is asked: what a request asks about and what sessionLines writes. */
  let followed: Followed | null = null;
  /** The carrying of the query's kept masks onto the objects open, with the query and the list it was built for
   * (carryOf); dropped when following stops or another query takes the place of this one. */
  let carrying: { q: Query; objects: readonly CarriedObject[]; carry: Carry } | null = null;
  /** Bumped by every `interactions SEL`, off, remove() and failure: an answer asked before is dropped. */
  let generation = 0;
  /** Bumped every time the positions shown change while a query is followed. */
  let shown = 0;
  /** Whether a request is in flight (for the query followed or one given up): at most one is. */
  let inFlight = false;
  /** The commands' requests waiting for the one in flight, in the order given: each starts its own. */
  const waiting: (() => void)[] = [];
  /** Whether the query followed is to be asked again, on the positions shown then, once no request is in flight. */
  let wanted = false;
  let answered = false; // whether the result kept is the query's, on the positions shown (else it is still to come)
  const drawn = interactionsDrawn(session, (segments) => host.draw?.(segments)); // the lines drawn now, and their distances
  let partners: Partners | null = null; // the partners drawn now (given to the host's partners)
  let said = ""; // what was last said to be placed: a pose or a frame followed says it only when it differs
  let cause: FollowCause = "pose"; // what brought the positions shown last followed
  const figures: (() => void)[] = []; // those that wait for the result (forFigure), each let go on by its call
  /** Why the interactions last failed, and the failure last told, by a line or a figure: a figure asked for from then on
   * goes on without the lines, and one asked for before is still to be told (forFigure). */
  let failure: Error | null = null, told: Error | null = null;

  /** Let the figures that wait go on: the result came, or none is to come any more. */
  const letGo = () => { for (const go of figures.splice(0)) go(); };
  const failed = (message: string) => new Error(`interactions · ${message}`);
  /** Draw the partners of the result kept while they are on, else none: given to the host only when some are drawn
   * or were, or when `always` (the partners command); without a redraw of their own when `redraw` is false. */
  const showPartners = (always = false, redraw?: false) => {
    const result = session.interactions;
    const mask = result && session.interactionPartners !== false
      ? partnerMask(result.scene, eventsShown(session, result.events)) : null;
    if (mask && mask.includes(1)) {
      partners = { scene: result!.scene, mask };
      if (redraw === false) host.partners?.(partners, false);
      else host.partners?.(partners);
    } else if (partners || always) {
      partners = null;
      host.partners?.(null);
    }
  };
  const switches = interactionSwitches(session, {
    partners: () => showPartners(true),
    distances: () => host.distances?.(),
    possible: () => {
      if (session.interactions) drawn.show(session.interactions);
      showPartners();
      host.possible?.();
    },
  });
  /** Remove the lines drawn, their partners and the result kept: they are for positions no longer shown, or for no
   * query. */
  const undraw = () => {
    const kept = session.interactions !== undefined;
    delete session.interactions;
    answered = false;
    drawn.clear();
    if (partners) host.partners?.(null);
    partners = null;
    if (kept) host.changed?.();
  };
  /** Remove the lines and stop following; nothing asked before is drawn. A request in flight stays in flight. */
  const clear = () => {
    generation++;
    query = null;
    followed = null;
    carrying = null;
    wanted = false;
    told = failure; // no concern of a figure asked for from now on
    undraw();
    letGo();
  };
  /** A failure while following: the lines go, said once, and to the figures asked for or else to the next; but to none
   * when what was followed was `closed`, which a figure is then rightly without. */
  const stop = (message: string, closed = false) => {
    clear();
    if (!closed) failure = failed(message);
    host.warn?.(`interactions · ${message}; the lines are removed`);
  };
  /** Where the query's atoms are among the objects open now: built once for each query and list of objects (a frame,
   * which changes neither, builds none; after a move it is not the identity, ~38 ms on 120,000 atoms). */
  const carryOf = (q: Query): Carry => {
    const objects = session.objects;
    if (carrying?.q !== q || carrying.objects !== objects) {
      carrying = { q, objects, carry: carryBetween(q.objects, objects, "atom") };
    }
    return carrying.carry;
  };
  /** What `selected` and the sets the query names stand for among the objects open now (carryOf). */
  const contextOf = (q: Query): SelectionContext => {
    const carry = q.selected || q.sets.size > 0 ? carryOf(q) : null; // none when nothing kept is carried
    const sets = new Map(Array.from(q.sets, ([name, m]) => [name, carry!.mask(m)] as const));
    return q.selected ? { selected: carry!.mask(q.selected), sets } : { sets };
  };
  /**
   * The atoms the query names on the scene installed now, or null when it names none there (the following then stops),
   * evaluated again on each new scene and frame shown (track, but for a move):
   * - a selection saved as a mask (`interactions selected`) is that mask carried onto the objects open now
   *   (carryBetween; the atoms of an object closed, or without a counterpart, drop): never evaluated again;
   * - when the query had a saved selection, each term `selected` stands for it as it was when the query was given,
   *   carried so, empty or not (an empty mask selects nothing): `selected or resn UNL` keeps following resn UNL once the
   *   saved atoms are gone, `byres selected` stops; with no saved selection, `selected` is refused: the following stops;
   * - each set's name stands for the set as it was when the query was given, carried as `selected` is.
   * It stops only when the whole expression selects no atom. The carrying is built only for a query that keeps a mask
   * (saved, `selected` or a set), once while the objects open are the same list (carryOf).
   */
  const maskOn = (q: Query, scene: Scene): Uint8Array | null => {
    let mask: Uint8Array;
    if (q.selection.parsed === null) {
      mask = carryOf(q).mask(q.mask); // the selection as saved: never evaluated again
    } else {
      try {
        mask = evaluateSelection(q.selection.parsed, scene, contextOf(q));
      } catch {
        return null;
      }
    }
    return mask.some((v) => v !== 0) ? mask : null;
  };
  /**
   * The scene or the positions shown changed while the query is followed: the atoms it follows found at once, before
   * any request in flight is done, so that changes merged into one request each count. A scene that moves alone made
   * from theirs (Session.keepsAtomsOf: no index changed) keeps those very atoms; any other scene, and a frame, evaluates
   * the expression again (maskOn). They are lost by a closing when the very change that lost them took an object away. */
  const track = () => {
    const { installed: scene, objects } = session, before = followed;
    if (!query || !scene) return;
    const kept = before && before.scene !== scene && session.keepsAtomsOf(before.scene);
    const mask = kept ? before.mask : maskOn(query, scene);
    const closed = !mask && before !== null
      && (before.mask ? before.objects.some(({ id }) => !objects.some((o) => o.id === id)) : before.closed);
    followed = { scene, mask, objects, closed };
  };
  /** What is asked for these atoms now, and what the answer says was left out of it. */
  const askedOf = (scene: Scene, mask: Uint8Array): { questions: Question[]; out: string } => {
    const out = leftOut(session, scene, mask);
    return { questions: questionsAround(scene, mask, out?.parts), out: out?.said ?? "" };
  };
  /** Ask these, one after another, while the answer is `awaited` still: all that was found, in order, and what is said of
   * the hydrogens placed for any of them. */
  const enquire = async (questions: readonly Question[], awaited = () => true): Promise<Answered> => {
    const found: EngineEvent[] = [];
    let names: Set<string> | undefined;
    for (const [k, question] of questions.entries()) {
      if (k > 0 && !awaited()) break;
      const { events, placed } = checked(await host.ask(question.system.payload));
      found.push(...counted(question, events));
      if (placed) names = new Set([...(names ?? []), ...placed]);
    }
    return { events: ordered(found), placed: placedText(names && [...names]) };
  };
  /** The atoms the query followed names on the scene installed now (null: none): those tracked. */
  const followedOn = (q: Query, scene: Scene): Uint8Array | null =>
    followed && followed.scene === scene ? followed.mask : maskOn(q, scene);
  /** An answer of the current generation to what was `asked` on `scene` when the positions shown were `at`: drawn and
   * kept when those are still shown, and logged when a pose or a frame followed brought it (`followed`); else the query
   * is asked again, for the newest, once the request in flight is done. */
  const settle = (scene: Scene, { events, placed }: Answered, at: number, followed: FollowCause | null, out: string) => {
    if (query && at === shown && session.installed === scene) {
      // The query's text as it is now: an object it names may have been renamed since it was asked.
      session.interactions = { scene, text: query.text, events, ...(placed && { placed }) };
      answered = true;
      drawn.show(session.interactions);
      showPartners();
      host.changed?.();
      if (followed) {
        const n = host.shownAt?.(followed) ?? null;
        if (n !== null) {
          host.log?.(followedLine(followed, n, events) + out + (placed === said ? "" : placed));
          said = placed;
        }
      }
      letGo();
      return;
    }
    wanted = true;
  };
  /** The request in flight is done: the next one starts. */
  const release = () => {
    inFlight = false;
    pump();
  };
  /** Ask the engine again for the query followed, on the positions shown now. */
  const refresh = async (): Promise<void> => {
    const q = query;
    if (!q) return;
    const scene = session.installed;
    const mask = scene ? followedOn(q, scene) : null;
    if (!scene || !mask) {
      stop(`'${q.text}' selects no atoms on what is shown`, followed?.closed);
      return;
    }
    const asked = askedOf(scene, mask), gen = generation, at = shown, why = cause;
    let answer: Answered;
    try {
      answer = await enquire(asked.questions, () => gen === generation && at === shown);
    } catch (e) {
      if (gen === generation) stop(e instanceof Error ? e.message : String(e));
      return;
    }
    if (gen === generation) settle(scene, answer, at, why, asked.out);
  };
  /** With no request in flight, start the next: a command's waiting, else the follow-up wanted, if any. */
  const pump = () => {
    if (inFlight) return;
    const next = waiting.shift();
    if (next) {
      inFlight = true;
      next();
      return;
    }
    if (!wanted || !query) {
      wanted = false;
      return;
    }
    wanted = false;
    inFlight = true;
    void refresh().then(release, release);
  };
  /** The positions shown changed (`why`: a pose or a frame): while a query is followed, the lines drawn go (they are
   * for positions no longer shown), and the query is asked again, at once or once the request in flight is done. */
  const follow = (why: FollowCause) => {
    if (!query) return;
    track();
    cause = why;
    shown++;
    undraw();
    wanted = true;
    pump();
  };

  /** Ask the engine what `interactions SEL` asks, in its turn: the final answer, or the server's message at the word.
   * Its result is drawn and kept only when no later query (nor off) came meanwhile and its positions are still shown;
   * the answer's lines are given anyway, once the next request has started. */
  const find = (scene: Scene, asked: ReturnType<typeof askedOf>, word: number, gen: number,
    at: number): Promise<CommandResult> => new Promise<CommandResult>((resolve) => {
    const ask = async (): Promise<CommandResult> => {
      try {
        const answer = await enquire(asked.questions);
        if (gen === generation) {
          said = answer.placed;
          settle(scene, answer, at, null, asked.out);
        }
        return { ok: true, text: interactionLines(scene, answer.events, asked.out + answer.placed).join("\n") };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (gen === generation) {
          clear();
          failure = told = failed(message); // this line's answer says it; the figures asked for by now, too
        }
        return { ok: false, position: word, message };
      }
    };
    waiting.push(() => {
      void ask().then((result) => {
        release();
        resolve(result);
      });
    });
    pump();
  });

  commands.register<InteractionArgs>({
    name: "interactions",
    usage: "interactions SEL | off | partners on|off | distances on|off | possible on|off",
    summary: "Draws the interactions of the selection's residues with those around them, those only possible for want of "
      + "hydrogens apart, or removes them.",
    parse: parseInteractions,
    run: (args) => {
      if (args.off) {
        clear();
        return "interactions · off";
      }
      if (!("selection" in args)) return switches.turn(args);
      const { word, selection } = args;
      const { scene, mask, atoms, text } = chosen(host, selection);
      if (atoms === 0) throw new CommandError(`'${selection.text}' selects no atoms`, word);
      // The saved selection and the sets, where the query names them, as they are now: following it never reads them
      // again.
      const terms = selection.parsed ? namedTerms(selection.parsed) : [];
      const saved = session.selection;
      const selected = saved && saved.scene === scene && terms.some((t) => t.kind === "selected")
        ? saved.mask.slice() : undefined;
      const named = new Set(terms.filter((t) => t.kind === "set").map((t) => t.name.toLowerCase()));
      const sets = new Map(Array.from(setsOn(session, scene)).filter(([name]) => named.has(name))
        .map(([name, set]) => [name, set.mask.slice()] as const));
      const asked = askedOf(scene, mask);
      generation++;
      query = { selection, text, objects: session.objects, mask: mask.slice(), selected, sets };
      followed = { scene, mask: query.mask, objects: session.objects, closed: false };
      carrying = null; // the query before's
      answered = false; // the result kept, if any, is the query before's
      wanted = false; // asked on the positions shown now
      told = failure; // another query's
      return { text: "interactions · asking the engine…", later: find(scene, asked, word, generation, shown) };
    },
  });
  // A new installed scene (a pose shown, an object added or closed) moves what is shown: the lines follow it (remove()
  // first when another scene is opened). Atoms moved to an object of their own (Session.keepsAtomsOf): the result drawn
  // stays, on the new scene, its lines and partners drawn still (an atom picked among them stays picked), nothing asked.
  session.on("scene", () => {
    const scene = session.installed, result = session.interactions;
    if (!query || !scene || !result || followed?.scene !== result.scene || result.scene === scene
      || !session.keepsAtomsOf(result.scene)) return follow("pose");
    followed = { ...followed, scene, objects: session.objects };
    session.interactions = { ...result, scene };
    drawn.follow(session.interactions);
    showPartners(false, false);
    host.changed?.();
  });
  // An object hidden or shown: the lines that end on it go, or come back (interaction_drawn.ts); nothing is asked.
  session.on("objects", () => drawn.follow(session.interactions));
  // An object renamed, atoms moved or one closed: the query followed and the result kept say the names now (the list
  // shown again), the lines drawn still, nothing asked; at a move, a query that no longer selects its atoms follows them
  // by their index ranges (keptAcross; `interactions selected`, its saved mask, says them when the saved text no longer
  // selects them). The result may be an earlier query's, the one followed still being asked.
  session.onRename((rewrite, kept) => {
    const q = query;
    if (!q) return;
    const { selection } = q, mask = followed?.mask, parsed = selection.parsed !== null;
    const own = parsed ? selection.text : q.text, named = rewrite(own); // `selected` alone: the saved selection's text
    const text = mask ? kept(own, { mask, context: () => contextOf(q) }) : named;
    const ranges = text !== named; // its atoms by their indices from here
    query = { ...q, text: ranges ? text : rewrite(q.text),
      selection: parsed ? { ...selection, text, parsed: parseSelection(text) } : selection };
    if (carrying?.q === q) carrying = { ...carrying, q: query }; // the same masks kept, carried as they were
    if (!session.interactions) return;
    session.interactions = { ...session.interactions, text: ranges ? text : rewrite(session.interactions.text) };
    host.changed?.();
  });
  return {
    follow: () => follow("frame"),
    remove: clear,
    keep: () => {
      const { interactions } = session;
      const kept = { query, followed, carrying, answered, partners, said }, lines = drawn.keep(), turned = switches.keep();
      return () => {
        ({ query, followed, carrying, answered, partners, said } = kept);
        Object.assign(session, { interactions });
        turned();
        lines();
        if (partners) host.partners?.(partners, false);
        host.changed?.();
        wanted = query !== null && !answered;
        pump();
      };
    },
    get following() { return query !== null; },
    forFigure: () => {
      const known = told, coming = () => query !== null && !answered;
      return {
        get pending() { return failure !== known || coming(); },
        settled: async () => {
          if (failure === known && coming()) await new Promise<void>((resolve) => { figures.push(resolve); });
          if (failure === known) return;
          told = failure;
          throw failure;
        },
      };
    },
    get distances() { return session.interactionDistances === false ? NO_LABELS : drawn.distances; },
    sessionLines: () => {
      const scene = session.installed, mask = query && scene ? followedOn(query, scene) : null;
      return [...(query && scene && mask ? [`interactions ${keptText(scene, query.text, mask)}`] : []), ...switches.lines()];
    },
    resetSwitches: switches.reset,
  };
}
