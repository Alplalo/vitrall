// What the interactions command (interaction_commands.ts) sends and says, pure: the system around a selection and its
// indices back on the scene, the partners of the events drawn, the answer's lines and the distances written on the lines
// drawn. No DOM, no request.
import { atomSegments, type InteractionEnds, interactionSegments } from "../core/interaction_lines.ts";
import type { Label } from "../core/labels.ts";
import type { EngineEvent, InteractionsPayload } from "../net/api.ts";
import { residueNumber, type Scene } from "../core/scene.ts";
import { evaluateSelection } from "../core/select.ts";
import type { LeftOutFor } from "./laid.ts";
import type { Session } from "./session.ts";

/** What brought positions followed: a pose shown (a new installed scene) or a trajectory frame. */
export type FollowCause = "pose" | "frame";

/** How far around SEL residues are sent (Å): every residue with an atom this close. */
export const SURROUNDING = 8;
/** The engine's types, in the lines' order. */
export const TYPE_ORDER = ["hbond", "salt_bridge", "salt_bridge_water", "hydrophobic", "pi_stacking", "pi_t",
  "cation_pi", "halogen", "metal", "water_bridge", "water_bridge2", "contact"];
/** The types whose lines give an angle (the engine's `ang`). */
const ANGLED = new Set(["hbond", "water_bridge", "water_bridge2", "halogen"]);

/** A system to send, and where its atoms and residues are in the scene (by the system's index). */
export interface System {
  payload: InteractionsPayload;
  atoms: number[];
  residues: number[];
}

/**
 * The system around the mask's atoms: every residue with an atom within SURROUNDING Å of one (the mask's own among
 * them), in the scene's order, each with all its atoms, their bonds among them and their positions now, and a ligand's
 * with how many hydrogens each has by the file's record, if it has one (header.components); group A every
 * one of the mask's residues, waters or not (the server applies the engine's own water mask). `without`: atoms that are
 * not there with the mask's, whose residues are left out (session/laid.ts).
 */
export function systemAround(scene: Scene, mask: Uint8Array, without?: Uint8Array): System {
  const n = scene.header.atoms, count = scene.header.residues;
  const near = evaluateSelection({ kind: "within", distance: SURROUNDING, of: { kind: "selected", position: 0 } },
    scene, { selected: mask });
  const included = new Uint8Array(count), chosenResidue = new Uint8Array(count);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (mask[i] || (near[i] && !without?.[i])) included[r] = 1;
    if (mask[i]) chosenResidue[r] = 1;
  }
  const members = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (!included[r]) continue;
    const list = members.get(r);
    if (list) list.push(i);
    else members.set(r, [i]);
  }
  const residues = [...members.keys()].sort((x, y) => x - y);
  const names = scene.header.names;
  const local = new Int32Array(n).fill(-1);
  const atoms: number[] = [];
  const payload: InteractionsPayload = { atoms: [], positions: [], residues: [], bonds: [], a: [] };
  const p = scene.positions;
  residues.forEach((r, k) => {
    const name = names.residues[scene.residueNames[r]], hydrogens = scene.header.components?.[name];
    payload.residues.push({ name, ...(hydrogens && { hydrogens }) });
    if (chosenResidue[r]) payload.a.push(k);
    for (const i of members.get(r) ?? []) {
      local[i] = atoms.length;
      atoms.push(i);
      payload.atoms.push({ z: scene.elements[i], name: names.atoms[scene.atomNames[i]], residue: k });
      payload.positions.push([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
    }
  });
  const b = scene.bonds;
  for (let k = 0; k + 1 < b.length; k += 2) {
    const u = local[b[k]], v = local[b[k + 1]];
    if (u >= 0 && v >= 0) payload.bonds.push([u, v]);
  }
  return { payload, atoms, residues };
}

/** The events with the scene's indices instead of the system's (an index the system does not have is null; in a
 * centre, -1, so the centre stays incomplete and is not drawn). */
export function inScene(events: EngineEvent[], system: System): EngineEvent[] {
  const atom = (i: number | null): number | null => i === null ? null : system.atoms[i] ?? null;
  const atomsOf = (list: number[] | undefined): number[] | undefined => list?.map((i) => system.atoms[i] ?? -1);
  return events.map((e) => {
    const mapped: EngineEvent = { ...e, at_a: atom(e.at_a), at_b: atom(e.at_b), agua: atom(e.agua),
      agua2: atom(e.agua2), atoms_a: [...e.atoms_a], atoms_b: [...e.atoms_b], ra: system.residues[e.ra] ?? -1,
      rb: system.residues[e.rb] ?? -1 };
    const centreA = atomsOf(e.centre_a), centreB = atomsOf(e.centre_b);
    if (centreA) mapped.centre_a = centreA;
    else delete mapped.centre_a;
    if (centreB) mapped.centre_b = centreB;
    else delete mapped.centre_b;
    return mapped;
  });
}

/** A system to ask the engine about, the atoms left out of it (`without`), and which of what it finds there counts (all
 * without `theirs`). */
export interface Question extends Partial<LeftOutFor> {
  readonly system: System;
}

/** What the engine is asked for the mask's interactions: once, or once for each part of them that something else is left
 * out for (laid.ts's leftOut), every time with all the mask's residues as group A, so that none is in group B. */
export function questionsAround(scene: Scene, mask: Uint8Array, parts?: readonly LeftOutFor[]): Question[] {
  return parts ? parts.map((part) => ({ system: systemAround(scene, mask, part.without), ...part }))
    : [{ system: systemAround(scene, mask) }];
}

/** What the engine answered to a question, with the scene's indices, what does not count left out. */
export function counted({ system, theirs }: Question, events: EngineEvent[]): EngineEvent[] {
  const found = inScene(events, system);
  return theirs ? found.filter(theirs) : found;
}

/** A type's rank in the lines' order: the engine's, then any other type, by name. */
function rank(type: string): number {
  const k = TYPE_ORDER.indexOf(type);
  return k >= 0 ? k : TYPE_ORDER.length;
}

/** The events ordered by type (TYPE_ORDER), then distance; equal ones keep their order. */
export function ordered(events: EngineEvent[]): EngineEvent[] {
  return [...events].sort((x, y) => rank(x.type) - rank(y.type) || (x.type < y.type ? -1 : x.type > y.type ? 1 : 0)
    || (x.d ?? Infinity) - (y.d ?? Infinity));
}

/**
 * The partners of the events drawn (with the scene's indices; an event of incomplete geometry, which draws no line,
 * names none): every atom of the residues on either side (ra, rb) and of each bridging water's residue (agua, agua2).
 */
export function partnerMask(scene: Scene, events: readonly EngineEvent[]): Uint8Array {
  const n = scene.header.atoms, count = scene.header.residues;
  const residues = new Uint8Array(count);
  const residue = (r: number) => {
    if (Number.isInteger(r) && r >= 0 && r < count) residues[r] = 1;
  };
  const water = (i: number | null) => {
    if (i !== null && Number.isInteger(i) && i >= 0 && i < n) residue(scene.residueIndex[i]);
  };
  for (const e of events) {
    if (interactionSegments([e], scene.positions, n).length === 0) continue;
    residue(e.ra);
    residue(e.rb);
    water(e.agua);
    water(e.agua2);
  }
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = scene.residueIndex[i];
    if (r < count && residues[r]) mask[i] = 1;
  }
  return mask;
}

/** A residue as the file numbers it: 'A:SER 190', without 'A:' when it has no chain. */
function residueLabel(scene: Scene, r: number): string {
  const names = scene.header.names;
  if (!(r >= 0 && r < scene.header.residues)) return "? ?";
  const chain = names.chains[scene.residueChains[r]];
  return `${chain ? `${chain}:` : ""}${names.residues[scene.residueNames[r]]} ${residueNumber(scene, r)}`;
}

/** The engine's atom names joined by '/', or the name of the atom given when it lists none. */
export function atomsLabel(scene: Scene, names: string[], atom: number | null): string {
  if (names.length > 0) return names.join("/");
  if (atom === null || !(atom >= 0 && atom < scene.header.atoms)) return "?";
  return scene.header.names.atoms[scene.atomNames[atom]];
}

/** How the line of an event that is part of a salt bridge ends, here and in the panel's list; '' for any other. */
export function saltText(e: Pick<EngineEvent, "salt">): string {
  return e.salt ? " · in the salt bridge" : "";
}

/** How the line of an event that is only possible ends, here and in the panel's list; '' for any other. */
export function possibleText(e: Pick<EngineEvent, "possible">): string {
  return e.possible ? " · possible" : "";
}

/** An event's line: 'TYPE · RESA NUMA ATOMS_A → RESB NUMB ATOMS_B · D Å[ · ANG°][ · in the salt bridge][ · possible]'. */
export function eventLine(scene: Scene, e: EngineEvent): string {
  const d = e.d === null ? "?" : e.d.toFixed(2);
  const angle = ANGLED.has(e.type) && e.ang !== null && Number.isFinite(e.ang) ? ` · ${Math.round(e.ang)}°` : "";
  return `${e.type} · ${residueLabel(scene, e.ra)} ${atomsLabel(scene, e.atoms_a, e.at_a)} → ` +
    `${residueLabel(scene, e.rb)} ${atomsLabel(scene, e.atoms_b, e.at_b)} · ${d} Å${angle}${saltText(e)}${possibleText(e)}`;
}

/** These counted by type: 'N (k1 TYPE1, k2 TYPE2, …)', or '0', with a word after the N. */
function counts(events: readonly Pick<EngineEvent, "type">[], word = ""): string {
  const each = new Map<string, number>();
  for (const e of events) each.set(e.type, (each.get(e.type) ?? 0) + 1);
  return `${events.length}${word}${events.length > 0 ? ` (${[...each].map(([type, k]) => `${k} ${type}`).join(", ")})` : ""}`;
}

/** The events counted, as the answer's first line gives them: 'N (k1 TYPE1, k2 TYPE2, …)', or '0', then those that are only
 * possible, if any, apart: ' · N possible (…)'. */
export function countsText(events: readonly Pick<EngineEvent, "type" | "possible">[]): string {
  const possible = events.filter((e) => e.possible);
  return counts(events.filter((e) => !e.possible)) + (possible.length > 0 ? ` · ${counts(possible, " possible")}` : "");
}

/** The events whose lines, numbers, partners and rows are shown: all, or none of the possible ones while they are off. */
export function eventsShown<E extends Pick<EngineEvent, "possible">>(session: Pick<Session, "interactionPossible">,
  events: readonly E[]): readonly E[] {
  return session.interactionPossible === false ? events.filter((e) => !e.possible) : events;
}

/** What the first line says of the hydrogens the engine placed, by the names of the residues whose were told by their
 * geometry alone; '' when it placed none on an N, O or S (undefined). */
export function placedText(names: readonly string[] | undefined): string {
  if (!names) return "";
  return ` · hydrogens missing from the file placed${names.length > 0 ? `, those of ${names.join(", ")} by geometry alone` : ""}`;
}

/** The answer's lines for events already ordered (with the scene's indices): the count by type, with what was left out and
 * the hydrogens placed (`out`, '' for nothing), then one per event. */
export function interactionLines(scene: Scene, events: EngineEvent[], out = ""): string[] {
  return [`interactions · ${countsText(events)}${out}`, ...events.map((e) => eventLine(scene, e))];
}

/** The line logged when a pose or a frame followed brings a result drawn: 'interactions · pose N · COUNTS'. */
export function followedLine(cause: FollowCause, n: number, events: readonly Pick<EngineEvent, "type" | "possible">[]): string {
  return `interactions · ${cause} ${n} · ${countsText(events)}`;
}

/** A distance as its label says it: one decimal and the unit, '2.9 Å'. */
export function distanceText(d: number): string {
  return `${d.toFixed(1)} Å`;
}

/**
 * The distances written on the lines drawn (with the scene's indices, on its positions, `atoms` atoms): one label per
 * piece drawn whose two ends are atoms (at_a → at_b, or a leg to or from a water; none on the centre of a ring or a
 * group), anchored at their midpoint, saying the piece's length at these positions ('2.9 Å'), in the lines' order. Two
 * atoms that several pieces join have one, the first's.
 */
export function distanceLabels(events: readonly InteractionEnds[], positions: Float32Array | readonly number[],
  atoms: number): Label[] {
  const joined = new Set<string>();
  return atomSegments(events, positions, atoms).filter(({ a, b }) => {
    const pair = a < b ? `${a} ${b}` : `${b} ${a}`;
    return !joined.has(pair) && joined.add(pair);
  }).map(({ a, b }) => {
    const d = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1],
      positions[a * 3 + 2] - positions[b * 3 + 2]);
    return { anchor: [a, b] as const, text: distanceText(d) };
  });
}
