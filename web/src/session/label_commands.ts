// Residue labels in the view.
//
//   label SEL   adds SEL's residue labels to those shown, answering 'label · N residues' ('label · 1 residue')
//   label off   removes them all, answering 'label · off'
//   label size N  sets the size of every label, the distances' too: pixels at 900 lines, a whole number from 6 to 100,
//               answering 'label · size N'
//   label       changes nothing, answering 'label · N labels' ('label · 1 label') or 'label · none'
//
// The size is a modifier of the figure (core/figure.ts's `labels`, absent at 13): it outlives the labels and the scene.
// With a set named `size`, a selection that starts with it (`label size and resi 57`) is read as one.
//
// SEL is read as the selection commands read it (`selected` names the saved selection); a residue already labelled (at
// any of its atoms) is not labelled twice. The labels belong to the installed scene: the app clears them when another
// scene is opened. They follow the positions (anchored at atom indices, drawn where those atoms are now): when the
// installed scene changes beside them (a pose shown, an object added or closed), they are carried (core/carry.ts, by
// place) to their atoms' new indices, those whose atoms no longer exist dropped, and a residue label (one atom) says
// again what the residue at its anchor is in the new scene; a midpoint label keeps its text.
// A residue's label is drawn while anything of it is, an atom or its ribbon; else it is kept, not drawn, and comes back
// when the residue does (`drawn`). A figure says the labels it lacks, and why (`figure`).
// `label SEL`, `label off` and `label size N` are undo steps (the history's state holds the labels and the modifiers, by
// identity). No DOM here.
import { type Carry, carryBetween } from "../core/carry.ts";
import { LABEL_SIZE, type Modifiers, withLabelSize } from "../core/figure.ts";
import { anchorAtoms, atomResidueText, type Label, type LabelAnchor, type LostLabels, lostText, residueLabels,
  type UnplacedLabels, withChain } from "../core/labels.ts";
import type { Scene } from "../core/scene.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import { chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What the label commands need of the view. */
export interface LabelHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** The scene's atoms as drawn now, four floats each, the fourth its radius (0 if hidden): another array when any
   * changes. Not given, every residue is drawn. */
  drawnAtoms?(scene: Scene): Float32Array;
  /** Its residues drawn as ribbons now, one byte each, null for none: another array when any changes. */
  drawnRibbons?(scene: Scene): Uint8Array | null;
  /** Give the session these modifiers of the figure, and redraw; not given, the session's own. */
  changeModifiers?(next: Modifiers): void;
}

/** The labels there are, by whether anything of their residue is drawn: an atom, or its ribbon. */
export interface DrawnLabels {
  /** Those to lay out: the very `labels` when none is hidden. */
  readonly seen: readonly Label[];
  readonly hidden: readonly Label[];
}

/** The labels of one figure, those there were as its render started. */
export interface FigureLabels {
  /** Take those its layout found no place for. */
  readonly lacks: (unplaced: UnplacedLabels) => void;
  /** What it says of those it lacks (core/labels.ts's lostText), once laid out; null when it lacks none. */
  text(): string | null;
}

/** The labels shown, as the view and the history drive them. */
export interface LabelsShown {
  /** The labels there are on the installed scene, drawn or not; the array is replaced on every change, never changed. */
  readonly labels: readonly Label[];
  /** Which of them are drawn, worked out again only as they, the scene or what is drawn change: the same arrays until
   * then. A label of two atoms is of no residue: always drawn. */
  drawn(): DrawnLabels;
  /** Those of the figure whose render starts now. */
  figure(): FigureLabels;
  /**
   * Show these labels instead (the history's undo and redo): those whose atoms the installed scene lacks are dropped,
   * and a residue label's text is written again from the installed scene.
   */
  set(labels: readonly Label[]): void;
  /** Remove them all (another scene opened). */
  clear(): void;
  /** The labels shown now: what is returned puts them back, on the scene they are of, shown again. */
  keep(): () => void;
  /** The lines that give them back in a session (labelSessionLines). */
  sessionLines(): string[];
}

/** The lines that make the residue labels again, in their order: 'label index I', I the label's anchor atom; a midpoint
 * label (two atoms) has none. */
export function labelSessionLines(labels: readonly Label[]): string[] {
  const out: string[] = [];
  for (const { anchor } of labels) if (typeof anchor === "number") out.push(`label index ${anchor}`);
  return out;
}

/** A label line read (`query`: `label` alone). */
type LabelArgs = { kind: "query" } | { kind: "off" } | { kind: "size"; size: number }
  | { kind: "selection"; selection: CommandSelection };

/** The least and the largest size of the labels. */
const SIZE_MIN = 6, SIZE_MAX = 100;

/** Whether the text reads as a selection. */
function isSelection(text: string): boolean {
  try {
    parseSelection(text);
    return true;
  } catch {
    return false;
  }
}

/** 'N things', 'one thing' as '1 thing'. */
function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * What a label stands for, as one key: its residue (the installed scene's residue index of its atom) for a one-atom
 * anchor, so a residue whose nearest atom moved is still labelled once; its atoms for a midpoint anchor.
 */
function labelKey(label: Label, scene: Scene): string {
  const { anchor } = label;
  if (typeof anchor === "number") {
    return anchor >= 0 && anchor < scene.residueIndex.length ? `r${scene.residueIndex[anchor]}` : `a${anchor}`;
  }
  return `a${anchorAtoms(anchor).join(" ")}`;
}

/** The labels whose atoms all exist on a scene of `atoms` atoms: the same array when none is dropped. */
function existing(labels: readonly Label[], atoms: number): readonly Label[] {
  const kept = labels.filter((l) => anchorAtoms(l.anchor).every((i) => i >= 0 && i < atoms));
  return kept.length === labels.length ? labels : kept;
}

/**
 * The labels with each residue label's (one-atom anchor's) text written again from the residue at its anchor in the
 * scene (as residueLabels writes it); midpoint labels keep theirs. The same array when no text changed.
 */
function retexted(labels: readonly Label[], scene: Scene | null): readonly Label[] {
  if (!scene || labels.length === 0) return labels;
  let changed = false;
  const out = labels.map((label) => {
    if (typeof label.anchor !== "number") return label;
    const text = atomResidueText(scene, label.anchor);
    if (text === null || text === label.text) return label;
    changed = true;
    return { anchor: label.anchor, text };
  });
  return changed ? out : labels;
}

/**
 * The labels carried: each anchor's atoms at their new indices, the labels with an atom whose object closed or whose
 * pose lacks it dropped; the same array when none moved or dropped.
 */
function carried(labels: readonly Label[], carry: Carry): readonly Label[] {
  let changed = false;
  const out: Label[] = [];
  for (const label of labels) {
    const atoms = anchorAtoms(label.anchor).map((i) => carry.atom(i));
    if (atoms.some((i) => i === null)) {
      changed = true;
      continue;
    }
    const moved = atoms as number[];
    const anchor: LabelAnchor = typeof label.anchor === "number" ? moved[0] : [moved[0], moved[1]];
    if (anchorAtoms(anchor).every((i, k) => i === anchorAtoms(label.anchor)[k])) {
      out.push(label);
    } else {
      changed = true;
      out.push({ anchor, text: label.text });
    }
  }
  return changed ? out : labels;
}

/** No labels: the one empty list. */
const NONE: readonly Label[] = Object.freeze([]);

/** The residues of which anything is drawn, not 0 each: an atom (`atoms`, four floats each, the fourth its radius) or the
 * ribbon (`ribbons`, one byte per residue). */
export function drawnResidues(scene: Scene, atoms: Float32Array, ribbons: Uint8Array | null): Uint8Array {
  const { residueIndex } = scene, drawn = new Uint8Array(scene.header.residues);
  if (ribbons) drawn.set(ribbons.subarray(0, drawn.length));
  for (let i = 0; i < residueIndex.length; i++) if (atoms[i * 4 + 3] > 0) drawn[residueIndex[i]] = 1;
  return drawn;
}

/** The labels by whether anything of their residue is drawn. */
function byDrawn(labels: readonly Label[], scene: Scene, atoms: Float32Array, ribbons: Uint8Array | null): DrawnLabels {
  const { residueIndex } = scene, drawn = drawnResidues(scene, atoms, ribbons);
  const shows = ({ anchor }: Label) => typeof anchor !== "number" || drawn[residueIndex[anchor]] > 0;
  const seen = labels.filter(shows);
  return seen.length === labels.length ? { seen: labels, hidden: NONE }
    : { seen, hidden: labels.filter((label) => !shows(label)) };
}

/** Register `label [SEL | off | size N]`; returns the labels shown, for the view to draw and the history to read and set. */
export function registerLabelCommands(commands: Commands, host: LabelHost): LabelsShown {
  let labels: readonly Label[] = [];
  const atoms = () => host.session.installed?.header.atoms ?? 0;
  // The installed scene changed beside the labels (a pose, an object added or closed): each label is carried to its
  // atoms' new indices, by place (in a pose of other residues it stays at its place), those whose atoms are gone
  // dropped, and each residue label's text written again from the new scene.
  let objects = host.session.objects; // those the labels' atoms are on
  host.session.on("scene", () => {
    const next = host.session.objects;
    labels = retexted(existing(carried(labels, carryBetween(objects, next, "place")), atoms()), host.session.installed);
    objects = next;
  });
  /** What was found of the labels last, and what it was found from. */
  let last: { readonly from: readonly unknown[]; readonly found: DrawnLabels } | null = null;
  const drawn = (): DrawnLabels => {
    const scene = host.session.installed;
    if (labels.length === 0 || !scene || !host.drawnAtoms) {
      last = null;
      return { seen: labels, hidden: NONE };
    }
    const atoms = host.drawnAtoms(scene), ribbons = host.drawnRibbons?.(scene) ?? null;
    const from = [labels, scene, atoms, ribbons];
    if (!last || from.some((v, i) => v !== last!.from[i])) last = { from, found: byDrawn(labels, scene, atoms, ribbons) };
    return last.found;
  };
  const shown: LabelsShown = {
    get labels() { return labels; },
    drawn,
    figure: () => {
      const { hidden } = drawn(), scene = host.session.installed;
      let list: LostLabels = { room: NONE, view: NONE, hidden };
      return { text: () => lostText(list), lacks: (unplaced) => {
        list = { ...unplaced, hidden: scene && unplaced.chains ? hidden.map((label) => withChain(scene, label)) : hidden };
      } };
    },
    set: (next) => { labels = retexted(existing(next, atoms()), host.session.installed); },
    clear: () => {
      if (labels.length > 0) labels = [];
    },
    keep: () => {
      const kept = labels;
      return () => { labels = kept; };
    },
    sessionLines: () => labelSessionLines(labels),
  };
  commands.register<LabelArgs>({
    name: "label",
    usage: "label [SEL|off|size N]",
    summary: `Labels the selection's residues, removes the labels, sets their size (pixels, ${SIZE_MIN} to ${SIZE_MAX}; ${
      LABEL_SIZE} at first), or counts them.`,
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'label' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim();
      if (!text) return { kind: "query" };
      const position = end + (rest.length - rest.trimStart().length);
      if (text.toLowerCase() === "off") return { kind: "off" };
      const sized = /^size(?:\s+(.*))?$/i.exec(text);
      if (sized && !(host.session.setNamed("size") && isSelection(text))) { // a set may have that name
        const given = sized[1] ?? "", size = /^\d+$/.test(given) ? Number(given) : NaN;
        if (size >= SIZE_MIN && size <= SIZE_MAX) return { kind: "size", size };
        throw new CommandError(`the labels' size is a whole number from ${SIZE_MIN} to ${SIZE_MAX}${given && `, not '${given}'`}`,
          position + text.length - given.length);
      }
      if (text.toLowerCase() === "selected") {
        return { kind: "selection", selection: { text, position, current: true, parsed: null } };
      }
      try {
        return { kind: "selection", selection: { text, position, current: false, parsed: parseSelection(text) } };
      } catch (e) {
        if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
        throw e;
      }
    },
    run: (args) => {
      if (args.kind === "query") return labels.length === 0 ? "label · none" : `label · ${count(labels.length, "label")}`;
      if (args.kind === "off") {
        shown.clear();
        return "label · off";
      }
      if (args.kind === "size") {
        const { session } = host, { modifiers } = session;
        if (args.size !== (modifiers.labels ?? LABEL_SIZE)) {
          const next = withLabelSize(modifiers, args.size);
          if (host.changeModifiers) host.changeModifiers(next);
          else session.setModifiers(next);
        }
        return `label · size ${args.size}`;
      }
      const { scene, mask } = chosen(host, args.selection);
      const found = residueLabels(scene, mask);
      const have = new Set(labels.map((l) => labelKey(l, scene)));
      const added = found.filter((l) => !have.has(labelKey(l, scene)));
      if (added.length > 0) labels = [...labels, ...added];
      return `label · ${count(found.length, "residue")}`;
    },
  });
  return shown;
}
