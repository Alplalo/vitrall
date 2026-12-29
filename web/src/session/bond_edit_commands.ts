// A calculation's bonds put or taken by hand, between any two of its atoms:
//
//   bond S1, S2           a whole stick: 'bond · N1-H2 1.22 Å'
//   bond partial S1, S2   a dashed one, a bond half made or half broken: 'bond · N1-H2 1.22 Å · partial'
//   unbond S1, S2         nothing: 'unbond · C3-C4 1.52 Å'
//
// S1 and S2 select one atom each, or one selection alone selects both (`bond selected`). They answer the atoms' names,
// in the order given (the scene's for one selection), and their distance as shown now. Refused at the selection that
// does not select its one atom, or its two; for two that select the same; and without two selections or one. A line
// refused, as every one is without a calculation's scene, changes nothing. What is said holds in every frame of a
// calculation of several geometries, is an undo step where it changes something, and is kept by a session
// (core/bond_edits.ts's bondLines). No DOM and no GPU here.
import { type BondWord, pairName } from "../core/bond_edits.ts";
import type { SceneBonds } from "./bond_commands.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import { distanceBetween, valueText } from "./measure_commands.ts";
import { chosen, selectionAt } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What the commands need of the view. */
export interface BondEditHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** The bonds of the calculation shown, null without one. */
  readonly bonds: SceneBonds | null;
  /** Hold the person's word on what is drawn between atoms i and j, and draw it. */
  change(i: number, j: number, word: BondWord): void;
}

/** A line read: what is to be drawn, and the selections, one or two. */
export interface BondLine {
  readonly word: BondWord;
  readonly selections: readonly CommandSelection[];
}

const TAKES = "a bond takes two atoms: S1, S2, or one selection of two";

/** `partial` before a selection, or alone; before a comma, `and` or `or` it is the name of a set, a selection itself. */
const PARTIAL = /^\s+partial(?=\s*$|\s+(?!(?:and|or)\b)[^\s,])/i;

/** Read `bond S1, S2`, `bond partial S1, S2` or `unbond S1, S2`; throws a CommandError placed in the line if it is none. */
export function parseBondLine(line: string): BondLine {
  const [start, name] = /^\s*(\S*)/.exec(line)!;
  const dashed = name.toLowerCase() === "bond" ? PARTIAL.exec(line.slice(start.length)) : null;
  let at = start.length + (dashed?.[0].length ?? 0);
  const selections = line.slice(at).split(",").map((part, k) => {
    const text = part.trim(), position = at + part.length - part.trimStart().length;
    at += part.length + 1;
    if (!text || k > 1) throw new CommandError(TAKES, position);
    return selectionAt(text, position);
  });
  return { word: name.toLowerCase() === "unbond" ? "none" : dashed ? "partial" : "whole", selections };
}

/** The atoms of a mask, in the scene's order. */
export function atomsOf(mask: Uint8Array): number[] {
  const out: number[] = [];
  mask.forEach((on, i) => {
    if (on) out.push(i);
  });
  return out;
}

/** Register `bond` and `unbond`, acting on the view through the host. */
export function registerBondEditCommands(commands: Commands, host: BondEditHost): void {
  const run = ({ word, selections }: BondLine): string => {
    const scene = host.session.installed;
    if (!host.bonds || !scene) throw new CommandError("no orbital is shown", 0);
    const wanted = 2 / selections.length;
    const [i, j] = selections.flatMap((selection) => {
      const { mask, atoms } = chosen(host, selection);
      if (atoms !== wanted) {
        throw new CommandError(`'${selection.text}' selects ${atoms} atom${atoms === 1 ? "" : "s"}, not ${wanted}`,
          selection.position);
      }
      return atomsOf(mask);
    });
    if (i === j) throw new CommandError("an atom has no bond to itself", selections[1].position);
    host.change(i, j, word);
    const place = (atom: number) => Array.from(scene.positions.subarray(atom * 3, atom * 3 + 3)) as [number, number, number];
    const apart = valueText("distance", distanceBetween(place(i), place(j)));
    return `${word === "none" ? "unbond" : "bond"} · ${pairName(scene, i, j)} ${apart}${word === "partial" ? " · partial" : ""}`;
  };
  commands.register<BondLine>({
    name: "bond",
    usage: "bond [partial] S1, S2",
    summary: "Draws a bond between two atoms of a calculation, dashed when partial (half made or half broken).",
    parse: parseBondLine,
    run,
  });
  commands.register<BondLine>({
    name: "unbond",
    usage: "unbond S1, S2",
    summary: "Draws no bond between two atoms of a calculation; `bonds reset` gives back those found by distance.",
    parse: parseBondLine,
    run,
  });
}
