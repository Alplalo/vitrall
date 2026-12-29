// One structure laid on another by its chains (core/matching.ts says what corresponds to what):
//
//   superpose A on B [, core] [, X=Y …]
//
// A and B are each an object's name, or a selection whose atoms are all of one object; the first ` on ` after A's first
// word (an object may be named so) splits the line before anything is read, and an object's name wins over a word of the
// language, the answer saying so. The whole of A moves, by a place (core/place.ts); B, the camera and the files'
// coordinates stay. The motion is worked out from A's own positions to where B is drawn, so that the same line twice gives
// the very same place.
//
// Its answer, 'superpose · 4G73 on mio · A on 1, B on 2 · 1.81 Å over 926 CA, 98 % identical · 640 within 2 Å', then,
// each when there is something to say: ' · core 1.12 Å over 640'; the pairs of residues not fitted for want of a guide
// atom, ' · 3 pairs without CA'; the chains of A left alone, ' · C alone'; another pairing nearly the same, with its line;
// ' · at frame 12' (the frame shown of a run, which alone it holds); the copies made from A, which stay, ' · not moved:
// lig'; and a name read as an object's. With `core`, the deviation and the atoms within 2 Å are those of the first fit, of
// all the pairs, and A is put where the core's puts it.
//
// Refused, nothing moving: a side that is no object's name nor a selection of one object's atoms, at it; both of one
// object; a calculation, as `place` refuses it; the pose kept from the very docking that would move, which it goes with;
// no protein nor nucleic acid; no chains alike, but for parts named by a selection on both sides, whose chains are then
// paired in order, and for chains named (X of A, Y of B: those pairs and no others); under 3 pairs.
// One step of undo. No DOM and no GPU here.
import { formatCount } from "../core/format.ts";
import { layoutOf, ownersIn } from "../core/layout.ts";
import { type Aligned, type Chain, type ChainPair, chainsOf, compareChains, FEWEST_PAIRS, identityOf, inOrder, type Kind,
  measure, pairChains, type Pairing, pairingOf, TOGETHER } from "../core/matching.ts";
import type { Quat, Vec3 } from "../core/math.ts";
import { type Place, placeOf } from "../core/place.ts";
import { SELECTION_WORDS } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError } from "./grammar.ts";
import { superposed } from "./laid.ts";
import { holderNames } from "./moving.ts";
import { openObject } from "./object_commands.ts";
import type { SessionObject } from "./object_list.ts";
import { restOf, type TypedName } from "./object_names.ts";
import { dockingOf } from "./origin.ts";
import { calculationRefusal } from "./place_commands.ts";
import { chosen, selectionAt } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What `superpose` needs of the view. */
export interface SuperposeHost {
  /** The objects open, the scene installed and the selections. */
  readonly session: Session;
  /** Put the object of this id there (as PlaceHost's). */
  place(id: number, place: Place): void;
  /** The frame shown, from 1, of the trajectory open; null without one. */
  frame(): number | null;
}

/** Two chains named, X of A and Y of B, and where they are in the line. */
interface NamedPair {
  readonly x: string;
  readonly y: string;
  readonly position: number;
}

/** A line read: its two sides, whether the fit goes on with the core, and the chains named. */
export interface SuperposeArgs {
  readonly a: TypedName;
  readonly b: TypedName;
  readonly core: boolean;
  readonly chains: readonly NamedPair[];
}

const USAGE = "superpose A on B[, core][, X=Y …]";

/** Read a superpose line; a CommandError at what is wrong. */
export function parseSuperpose(line: string): SuperposeArgs {
  const word = /\S+/.exec(line), start = word ? word.index + word[0].length : 0;
  // The first after A's first word, which may be an object named `on`; else that very word, nothing before it.
  const first = start + (/^\s*\S+/.exec(line.slice(start))?.[0].length ?? 0);
  const [split] = [first, start].flatMap((at) => {
    const on = /\son(?=\s|$)/i.exec(line.slice(at));
    return on ? [at + on.index] : [];
  });
  if (split === undefined) throw new CommandError(`'superpose' takes A on B: ${USAGE}`, line.length);
  const from = split + " on".length;
  const commas = Array.from(line.slice(from).matchAll(/,/g), (m) => from + m.index);
  const a = restOf(line.slice(0, split), start), b = restOf(line.slice(0, commas[0] ?? line.length), from);
  if (!a.text || !b.text) {
    throw new CommandError(`'superpose' needs an object or a selection ${a.text ? "after" : "before"} 'on': ${USAGE}`,
      a.text ? b.position : split);
  }
  let core = false;
  const chains: NamedPair[] = [];
  commas.forEach((comma, k) => {
    const said = restOf(line.slice(0, commas[k + 1] ?? line.length), comma + 1);
    if (said.text.toLowerCase() === "core") {
      core = true;
      return;
    }
    if (!said.text) throw new CommandError("'superpose' takes core or pairs of chains, X=Y, after the comma", said.position);
    for (const m of said.text.matchAll(/\S+/g)) {
      const position = said.position + m.index, pair = /^([^=]+)=([^=]+)$/.exec(m[0]);
      if (!pair) throw new CommandError(`'${m[0]}' is not core nor a pair of chains, X=Y`, position);
      const [, x, y] = pair;
      if (chains.some((c) => c.x === x)) throw new CommandError(`chain ${x} of A is named twice`, position);
      if (chains.some((c) => c.y === y)) throw new CommandError(`chain ${y} of B is named twice`, position);
      chains.push({ x, y, position });
    }
  });
  return { a, b, core, chains };
}

/** A side of the line: its object, the atoms of it that are meant, and where it is typed. */
interface Side {
  readonly object: SessionObject;
  readonly typed: TypedName;
  /** Per atom of the scene installed, whether it is meant; null for the whole object. */
  readonly mask: Uint8Array | null;
  /** What the answer says of how it was read; '' for nothing. */
  readonly note: string;
}

/** Read a side of the line on the objects open; a CommandError at it. */
function sideOf(session: Session, typed: TypedName): Side {
  const { objects } = session, { text, position } = typed, named = objects.find((o) => o.name === text);
  const side = (object: SessionObject, mask: Uint8Array | null, note = ""): Side => {
    if (object.kind === "orbital") throw new CommandError(calculationRefusal(object.name), position);
    return { object, typed, mask, note };
  };
  if (named) {
    const word = SELECTION_WORDS.includes(text.toLowerCase()) || session.setNamed(text) !== null;
    return side(named, null, word ? ` · ${text} read as the object of that name` : "");
  }
  const selection = selectionAt(text, position);
  const { parsed } = selection; // a name alone, in parentheses too: a set's, or no object is open of that name
  if (parsed?.kind === "set" && !session.setNamed(parsed.name)) openObject(objects, { text: parsed.name, position });
  const { scene, mask, atoms } = chosen({ session }, selection);
  if (atoms === 0) throw new CommandError(`'${text}' selects no atoms`, position);
  const from = holderNames(objects, ownersIn(scene, objects), mask);
  if (from.length > 1) {
    const names = `${from.slice(0, -1).join(", ")} and ${from[from.length - 1]}`;
    throw new CommandError(`'${text}' has atoms of ${names}: name one, object ${from[0]} and …`, position);
  }
  return side(openObject(objects, { text: from[0], position }), mask);
}

/** The chains of a side, of the atoms meant: where its own scene has them, or, with `drawn`, where the scene installed
 * does. A CommandError at the side without any. */
function chainsIn(session: Session, { object, mask, typed }: Side, drawn: boolean): Chain[] {
  const { scene } = object, n = scene.header.atoms, layout = layoutOf(session.objects), k = session.objects.indexOf(object);
  const part = new Uint8Array(n), at = drawn ? new Float32Array(n * 3) : scene.positions;
  const installed = session.installed!.positions;
  for (let i = 0; i < n; i++) {
    const c = layout.atomOf(k, i);
    part[i] = !mask || mask[c] ? 1 : 0;
    if (drawn) for (let d = 0; d < 3; d++) at[i * 3 + d] = installed[c * 3 + d];
  }
  const chains = chainsOf(scene, part, at);
  if (chains.length === 0) throw new CommandError("superpose needs protein or nucleic acid on both sides", typed.position);
  return chains;
}

/** The pairs of chains the line names, aligned; a CommandError at one that is not there, or of two kinds. */
function namedPairs(named: readonly NamedPair[], a: Side, b: Side, inA: readonly Chain[], inB: readonly Chain[]):
  ChainPair[] {
  const those = (side: Side, chains: readonly Chain[], name: string, position: number) => {
    const found = chains.filter((c) => c.name === name);
    if (found.length > 0) return found;
    throw new CommandError(`${side.object.name} has no chain ${name}: ${chains.map((c) => c.name).join(", ")}`, position);
  };
  const known = new Map<string, Aligned>(); // two sequences are aligned once, whatever the chains that have them
  const pairs = named.map(({ x, y, position }) => {
    const [pair] = compareChains(those(a, inA, x, position), those(b, inB, y, position), known);
    if (!pair) throw new CommandError(`chains ${x} and ${y} are a protein and a nucleic acid`, position);
    return pair;
  });
  return pairs.sort((p, q) => inA.indexOf(p.a) - inA.indexOf(q.a));
}

/** Why no chain goes with any: the likest of them, and how to name the parts that are to be. */
function unlike(a: Side, b: Side, pairs: readonly ChainPair[]): string {
  const none = `${a.object.name} and ${b.object.name} have no chain alike`;
  const [nearest] = [...pairs].sort((p, q) => identityOf(q) - identityOf(p));
  if (!nearest) return `${none}: one is a protein, the other a nucleic acid`;
  const part = ({ object }: Side, chain: Chain, residues: readonly number[]) => {
    const numbers = residues.map((r) => chain.numbers[r]);
    const least = numbers.reduce((x, y) => Math.min(x, y)), most = numbers.reduce((x, y) => Math.max(x, y));
    return `object ${object.name}${chain.lettered ? ` and chain ${chain.name}` : ""} and resi ${least}-${most}`;
  };
  const { aligned } = nearest, name = "name the parts that are equal";
  const line = `superpose ${part(a, nearest.a, aligned.a)} on ${part(b, nearest.b, aligned.b)}`;
  // Two sequences with nothing in common meet by an end or two: no part to propose.
  return `${none}, the nearest ${Math.floor(100 * identityOf(nearest))} % identical: ${
    aligned.a.length < FEWEST_PAIRS ? name : `${name}, ${line}`}`;
}

/** The guide atoms of the chains paired, as the answers name them. */
const guidesOf = (pairs: readonly ChainPair[]): string =>
  (["protein", "nucleic"] satisfies Kind[]).filter((kind) => pairs.some((p) => p.a.kind === kind))
    .map((kind) => (kind === "protein" ? "CA" : "C4'")).join(" and ");

/** Register `superpose A on B [, core] [, X=Y …]`. */
export function registerSuperposeCommand(commands: Commands, host: SuperposeHost): void {
  const { session } = host;

  /** The pairing the line asks for, and the next best nearly the same; a CommandError without one. */
  const pairingFor = ({ chains, a: { position } }: SuperposeArgs, a: Side, b: Side, inA: readonly Chain[],
    inB: readonly Chain[]): { best: Pairing; next: Pairing | null } => {
    const tooFew = (pairs: readonly ChainPair[]) => new CommandError(`${a.object.name} and ${b.object.name} have under ${
      FEWEST_PAIRS} pairs of ${guidesOf(pairs)}: superpose needs ${FEWEST_PAIRS} at least`, position);
    const given = namedPairs(chains, a, b, inA, inB), all = given.length ? given : compareChains(inA, inB);
    const like = given.length ? [] : all.filter((pair) => pair.alike);
    if (like.length > 0) {
      const found = pairChains(like);
      if (!found) throw tooFew(like);
      return found;
    }
    // Chains named, or parts named on both sides: those, whatever their likeness.
    const pairs = given.length || !a.mask || !b.mask ? given : inOrder(all);
    if (pairs.length === 0) throw new CommandError(unlike(a, b, all), position);
    const best = pairingOf(pairs);
    if (!best) throw tooFew(pairs);
    return { best, next: null };
  };

  commands.register<SuperposeArgs>({
    name: "superpose",
    usage: USAGE,
    summary: "Lays the structure A on B, each an object's name or a selection in one object, by their sequences and "
      + "backbones, and says how well; with core, on what fits best; with X=Y, chain X of A on chain Y of B.",
    parse: parseSuperpose,
    run: (args) => {
      const a = sideOf(session, args.a), b = sideOf(session, args.b);
      const [over, under] = [a.object, b.object];
      if (over === under) {
        throw new CommandError(`both are of ${over.name}: superpose lays one object on another`, args.b.position);
      }
      if (dockingOf(session.objects, under) === over) {
        throw new CommandError(`${under.name} was kept from ${over.name} and goes with it: superpose ${under.name} on ${
          over.name}`, args.b.position);
      }
      const inA = chainsIn(session, a, false), inB = chainsIn(session, b, true);
      const { best, next } = pairingFor(args, a, b, inA, inB);
      const { fit, within, core, lacking, residues, identical } = measure(best, args.core);
      const guides = guidesOf(best.pairs), alone = inA.filter((c) => !best.pairs.some((p) => p.a === c));
      // Not said to be all the same when some are not.
      const same = identical === residues ? 100 : Math.min(99, Math.round((100 * identical) / residues));
      const other = next && `superpose ${args.a.text} on ${args.b.text}${args.core ? ", core" : ""}, ${
        next.pairs.map((p) => `${p.a.name}=${p.b.name}`).join(" ")}`;
      const frame = over.kind === "trajectory" || under.kind === "trajectory" ? host.frame() : null;
      // The copies made from it, and the atoms moved out of it.
      const stay = session.objects.filter((o) => o !== under && (o.from?.includes(over.id)
        || (o.origin.kind === "copy" && o.origin.left?.includes(over.id))));
      const found = [best.pairs.map((p) => `${p.a.name} on ${p.b.name}`).join(", "),
        `${best.deviation.toFixed(2)} Å over ${formatCount(best.atoms)} ${guides}, ${same} % identical`,
        `${formatCount(within)} within ${TOGETHER} Å`,
        ...(core ? [`core ${core.deviation.toFixed(2)} Å over ${formatCount(core.atoms)}`] : []),
        ...(lacking ? [`${formatCount(lacking)} ${lacking === 1 ? "pair" : "pairs"} without ${guides}`] : []),
        ...(alone.length ? [`${alone.map((c) => c.name).join(", ")} alone`] : []),
        ...(next ? [`nearly the same, ${next.deviation.toFixed(2)} Å: ${other}`] : []),
        ...(frame === null ? [] : [`at frame ${frame}`]),
        ...(stay.length ? [`not moved: ${stay.map((o) => o.name).join(", ")}`] : [])].join(" · ") + a.note + b.note;
      const place = placeOf(fit.translation as Vec3, [...fit.turn] as Quat)!; // the turn is a unit one
      host.place(over.id, { ...place, laid: { on: under.id, said: found } });
      return superposed(over, under, found);
    },
  });
}
