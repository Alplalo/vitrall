// The molecular surface in the view.
//
//   surface SEL   computes the surface of SEL's atoms on the installed scene at the positions shown, in place of the
//                 one shown before, answering 'surface · SEL · V vertices'
//   surface off   removes it, answering 'surface · off'
//   surface       changes nothing, answering 'surface · SEL · V vertices' or 'surface · off'
//
// SEL is read as zoom reads it (`selected` names the saved selection): refused at its position when it does not
// parse, with "'SEL' selects no atoms" when it selects none, and with "surface is for up to 50000 atoms: SEL selects
// N" above SURFACE.maxAtoms, before any work. One surface at a time. It follows the view: a new style or new rules
// recolour it (core/surface.ts's recolor, nothing remeshed); a frame shown recomputes it (follow); a new installed
// scene beside it (a pose shown, an object added, copied or closed: the session's `scene` event) recomputes it on SEL's
// atoms, kept as a rule's are (the session's keptFrom: read again on a pose where the text named them, else carried),
// removing it when none is left, or too many; one atoms were moved to make (the session's keepsAtomsOf) keeps its very atoms, its text written
// as the session's are (onRename: their index ranges when it no longer selects them); another scene opened removes it (remove, the opening's resetDrawn). The atoms of an object hidden
// (`object NAME off`, the session's `hidden`) are left out of it, so it is neither drawn nor picked there; with all of
// SEL's atoms hidden nothing is drawn (V is 0) until one of their objects is shown again. The
// mesh goes to the renderer through the host's draw. No DOM and no GPU here.
//
// A line that draws, colours or removes it is an undo step (history.ts's HistoryPart): what is held is the surface asked
// for (SurfaceAsked), new only then, or as a new scene or a name writes it anew; not as what follows of itself (rules, a
// frame, an object hidden) draws it again. Put back, it is drawn at the positions shown in the colours there are then,
// the one drawn only coloured again when it is of the same atoms.
//
//   surface color chain | atoms | charge | potential [R] | hydrophobicity
//                 colours the surface drawn by chain (the default: core/schemes.ts's surfaceChainColors, each chain's
//                 colour lightened, with the colour and scheme rules that reach the surface on top, the base style's
//                 scheme not), as its atoms are drawn, or by a property (core/surface_color.ts):
//                 'surface · color chain', 'surface · color atoms', 'surface · color charge · N charged atoms, net Q',
//                 'surface · color potential · ±R kT/e · from MIN to MAX' (before clamping; R 10 unless given),
//                 'surface · color hydrophobicity · Kyte–Doolittle'
//
// Every colouring's colours are blended between the vertex's atoms (core/surface.ts's blendColors), the potential's
// per vertex already. The charges are SEL's atoms'. The colouring stays with the surface through its recomputations
// (a frame, a new installed scene, an object hidden or shown) and through a new `surface SEL`, until another `surface
// color` or the surface is removed (`surface off`, or by the view), which gives back chain. Under chain the rules
// recolour it, under atoms the style and the rules; in a property's colouring neither does. The opacity rules reaching
// the surface (the host's opacities) make it translucent in every colouring, each vertex's opacity blended from its
// atoms' as its colour is (core/surface.ts's blendOpacities), the mesh drawn again when they change. `surface` alone answers
// as before, followed by ' · color MODE' when the colouring is not chain. Refused: with no surface drawn, a colouring
// not known (at its position), an R not a positive number (at its position).
// sessionLines: `surface SEL`, the words that name the surface's atoms (those of hidden objects too), else
// their index ranges (keptText), then `surface color MODE [R]` when not chain (a session without it opens in chain).
import type { Scene } from "../core/scene.ts";
import { surfaceChainColors } from "../core/schemes.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import { blendOpacities, recolor, SURFACE, surfaceMesh, type SurfaceMesh } from "../core/surface.ts";
import {
  atomCharges, atomHydrophobicity, chargeColors, groupCharges, hydrophobicityColors, potentialColors, SURFACE_COLOR,
  SURFACE_COLORINGS, surfacePotentials, type SurfaceColoring, valueRange,
} from "../core/surface_color.ts";
import type { Commands } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import type { HistoryPart } from "./history.ts";
import { keptText } from "./kept_text.ts";
import { chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** What the surface command needs of the view. */
export interface SurfaceHost {
  /** The installed scene, the style, the rules and the saved selection. */
  readonly session: Session;
  /**
   * The packed colour of each atom of the scene, as the view draws it now (the build's, after the rules): the
   * colouring `surface color atoms` takes.
   */
  colors(scene: Scene): ArrayLike<number>;
  /**
   * How opaque each atom of the scene makes the surface, as the opacity rules give it (the build's surfaceOpacities),
   * or null (or no such method) while it is opaque everywhere.
   */
  opacities?(scene: Scene): ArrayLike<number> | null;
  /** Draw this surface in place of the one drawn, or none with null. */
  draw(mesh: SurfaceMesh | null): void;
}

/** The surface the lines asked for, on the installed scene. */
export interface SurfaceAsked {
  /** SEL as typed, which the answer names. */
  readonly label: string;
  /** SEL's text with `selected` written out (the saved selection's text), kept with its atoms. */
  readonly text: string;
  /** SEL's atoms. */
  readonly mask: Uint8Array;
  readonly coloring: Coloring;
}

/** The surface shown, as the view drives it; undo's part, the surface asked for (null: none). */
export interface SurfaceShown extends HistoryPart<SurfaceAsked | null> {
  /** The surface's mesh drawn now, on the installed scene, or null. */
  readonly mesh: SurfaceMesh | null;
  /** The atoms that mesh is made of, those of hidden objects aside, or null. */
  readonly atoms: Uint8Array | null;
  /** What colours it: under chain and atoms the rules reach it, under a property none does. */
  readonly coloring: SurfaceColoring;
  /** SEL's atoms, a mask over the installed scene's, which follow() computes it from; none without a surface. */
  readonly used: readonly Uint8Array[];
  /** Compute it again at the installed scene's positions (a trajectory frame shown); nothing when none is shown. */
  follow(): void;
  /** Remove it (another scene opened). */
  remove(): void;
  /** The surface now, its mesh and its colouring: what is returned puts it back and draws that very mesh, on the scene it
   * is of, shown again. */
  keep(): () => void;
  /** The lines that draw it again: `surface SEL`, then `surface color MODE [R]` when not chain; none without. */
  sessionLines(): string[];
}

/** How the surface is coloured: its mode, and for the potential its range R (±R kT/e). */
interface Coloring {
  readonly mode: SurfaceColoring;
  readonly range: number;
}

/** By chain: the default. */
const CHAIN: Coloring = { mode: "chain", range: SURFACE_COLOR.range };

/** A surface line read (`query`: `surface` alone). */
type SurfaceArgs = { kind: "query" } | { kind: "off" } | { kind: "selection"; selection: CommandSelection }
  | { kind: "color"; coloring: Coloring; position: number };

/** A positive number as typed (no sign but +, no exponent). */
const POSITIVE = /^\+?(\d+(\.\d*)?|\.\d+)$/;

/** The colourings a refusal names. */
const COLORINGS_NAMED = `${SURFACE_COLORINGS.slice(0, -1).join(", ")} or ${SURFACE_COLORINGS.at(-1)}`;

/**
 * A positive number written out in decimals, never in exponent form (1e-7 as 0.0000001, 1e+24 as 1 and 24 zeros),
 * its digits String's, so the R a line gives reads back as the same number.
 */
function decimal(value: number): string {
  const text = String(value);
  const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const digits = m[1] + (m[2] ?? ""), point = 1 + Number(m[3]);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** A value with its sign (+ or −) and `digits` decimals; 0 without a sign. */
function signed(value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${value < 0 ? "−" : "+"}${text}`;
}

/** Read `color MODE [R]` from `line` at `start` (just after `color`); refused at a word's position. */
function parseColoring(line: string, start: number): Coloring {
  const words: { text: string; position: number }[] = [];
  const pattern = /\S+/g;
  pattern.lastIndex = start;
  for (let m = pattern.exec(line); m; m = pattern.exec(line)) words.push({ text: m[0], position: m.index });
  const [first, second, extra] = words;
  if (!first) {
    throw new CommandError(`surface color takes a colouring: ${COLORINGS_NAMED}`, line.trimEnd().length);
  }
  const mode = SURFACE_COLORINGS.find((c) => c === first.text.toLowerCase());
  if (!mode) throw new CommandError(`${first.text} is not a colouring: ${COLORINGS_NAMED}`, first.position);
  if (mode !== "potential" && second) {
    throw new CommandError(`'${second.text}' is not part of surface color ${mode}`, second.position);
  }
  if (extra) throw new CommandError(`'${extra.text}' is not part of surface color ${mode}`, extra.position);
  if (!second) return { mode, range: SURFACE_COLOR.range };
  const range = POSITIVE.test(second.text) ? Number(second.text) : NaN;
  if (!(range > 0 && Number.isFinite(range))) {
    throw new CommandError(`R is a positive number of kT/e: '${second.text}' is not`, second.position);
  }
  return { mode, range };
}

/** The surface drawn: what its answer names, the text its atoms were chosen by, and how it was made. */
interface Drawn extends Omit<SurfaceAsked, "coloring"> {
  readonly scene: Scene;
  /** The atoms meshed: SEL's less those of the objects hidden (the very `mask` when none is hidden). */
  readonly shown: Uint8Array;
  readonly colors: ArrayLike<number>;
  /** The mesh drawn, or null when every one of SEL's atoms belongs to a hidden object. */
  readonly mesh: SurfaceMesh | null;
}

/** How many atoms the mask (one byte per atom) selects. */
function countOf(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] !== 0) n++;
  return n;
}

/** The mask's atoms less the hidden ones (one byte per atom each): the mask itself when none is hidden. */
function shownOf(mask: Uint8Array, hidden: Uint8Array | null): Uint8Array {
  if (!hidden || hidden.length !== mask.length) return mask;
  const shown = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) shown[i] = mask[i] !== 0 && hidden[i] === 0 ? 1 : 0;
  return shown;
}

/** Whether two masks select the same atoms. */
function sameAtoms(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) return false;
  return true;
}

/** Register `surface [SEL | off]`; returns the surface shown, for the view to follow and pick. */
export function registerSurfaceCommands(commands: Commands, host: SurfaceHost): SurfaceShown {
  let drawn: Drawn | null = null;
  let coloring: Coloring = CHAIN;
  /** The surface asked for: the same object until a line, a new scene or a name makes it another (settle). */
  let asked: SurfaceAsked | null = null;
  const session = host.session;
  /** Hold what is drawn as the surface asked for, the object held staying when it says the same. */
  const settle = () => {
    if (drawn && asked && drawn.label === asked.label && drawn.text === asked.text && coloring.mode === asked.coloring.mode
      && coloring.range === asked.coloring.range && sameAtoms(drawn.mask, asked.mask)) return;
    asked = drawn && { label: drawn.label, text: drawn.text, mask: drawn.mask, coloring };
  };
  /**
   * The per-atom colours a mesh is built with: the atoms' (the host's) under atoms, else the chain colouring's under
   * the session's rules (a property's colouring paints over them).
   */
  const colorsOf = (scene: Scene): ArrayLike<number> =>
    (coloring.mode === "atoms" ? host.colors(scene) : surfaceChainColors(scene, session.rules));
  /** The mesh in the colouring set: as built (chain's or the atoms') or by a property of SEL's atoms (the mask). */
  const paint = (scene: Scene, mask: Uint8Array, mesh: SurfaceMesh | null): SurfaceMesh | null => {
    if (!mesh || coloring.mode === "atoms" || coloring.mode === "chain") return mesh;
    if (coloring.mode === "charge") return { ...mesh, colors: chargeColors(mesh, groupCharges(scene, mask)) };
    if (coloring.mode === "hydrophobicity") {
      return { ...mesh, colors: hydrophobicityColors(mesh, atomHydrophobicity(scene)) };
    }
    const potentials = surfacePotentials(mesh, scene.positions, atomCharges(scene, mask));
    return { ...mesh, colors: potentialColors(potentials, coloring.range) };
  };
  /** The mesh of the atoms shown on the scene at its positions now, in the colouring set, or null when none. */
  const meshOf = (scene: Scene, mask: Uint8Array, shown: Uint8Array, colors: ArrayLike<number>): SurfaceMesh | null =>
    (countOf(shown) === 0 ? null : paint(scene, mask, surfaceMesh(scene, scene.positions, shown, colors)));
  /** The atoms' opacities the mesh drawn last was given (null: opaque everywhere). */
  let faded: ArrayLike<number> | null = null;
  /** The mesh the renderer was given last, those opacities in it, or null. */
  let given: SurfaceMesh | null = null;
  /** The atoms' opacities for the surface drawn now, as the host gives them (null without a surface). */
  const opacitiesNow = () => (drawn?.mesh ? host.opacities?.(drawn.scene) ?? null : null);
  /**
   * Hand the renderer the mesh now drawn (`drawn`'s), its vertices' opacities blended from its atoms' (blendOpacities),
   * unless neither it nor the one before is anything.
   */
  const show = (before: SurfaceMesh | null, mesh: SurfaceMesh | null) => {
    faded = mesh ? opacitiesNow() : null;
    if (!before && !mesh) return;
    given = mesh ? blendOpacities(mesh, faded) : null;
    host.draw(given);
  };
  /**
   * Draw a surface of the mask's atoms (less the hidden objects') on the scene at its positions now, as made for
   * `label` and `text`.
   */
  const make = (label: string, text: string, scene: Scene, mask: Uint8Array): Drawn => {
    const before = drawn?.mesh ?? null;
    const colors = colorsOf(scene);
    const shown = shownOf(mask, session.installed === scene ? session.hidden : null);
    const mesh = meshOf(scene, mask, shown, colors);
    drawn = { label, text, scene, mask, shown, colors, mesh };
    settle();
    show(before, mesh);
    return drawn;
  };
  const remove = () => {
    coloring = CHAIN;
    asked = null;
    if (!drawn) return;
    const before = drawn.mesh;
    drawn = null;
    show(before, null);
  };
  /** The answer naming the surface drawn and its colouring when not chain, or saying there is none. */
  const answer = () => {
    if (!drawn) return "surface · off";
    const said = `surface · ${drawn.label} · ${drawn.mesh?.colors.length ?? 0} vertices`;
    return coloring.mode === "chain" ? said : `${said} · color ${coloring.mode}`;
  };
  /** Colour the surface drawn as `next` says, answering what it shows. */
  const colorWith = (next: Coloring, d: Drawn): string => {
    coloring = next;
    let mesh: SurfaceMesh | null;
    let colors = d.colors;
    let potentials: Float32Array | null = null;
    if (next.mode === "atoms" || next.mode === "chain") {
      if (d.scene === session.installed) colors = colorsOf(d.scene);
      mesh = d.mesh ? recolor(d.mesh, colors) : null;
    } else if (next.mode === "potential" && d.mesh) {
      // Computed once, for the colours and the answer's range.
      potentials = surfacePotentials(d.mesh, d.scene.positions, atomCharges(d.scene, d.mask));
      mesh = { ...d.mesh, colors: potentialColors(potentials, next.range) };
    } else {
      mesh = paint(d.scene, d.mask, d.mesh);
    }
    drawn = { ...d, colors, mesh };
    settle();
    show(d.mesh, mesh);
    if (next.mode === "atoms" || next.mode === "chain") return `surface · color ${next.mode}`;
    if (next.mode === "hydrophobicity") return "surface · color hydrophobicity · Kyte–Doolittle";
    if (next.mode === "charge") {
      const charges = atomCharges(d.scene, d.mask);
      let count = 0, net = 0;
      for (let i = 0; i < charges.length; i++) {
        if (charges[i] === 0) continue;
        count++;
        net += charges[i];
      }
      const q = Math.round(net * 100) / 100;
      return `surface · color charge · ${count} charged atoms, net ${signed(q, Number.isInteger(q) ? 0 : 2)}`;
    }
    const [lo, hi] = valueRange(potentials ?? []);
    return `surface · color potential · ±${decimal(next.range)} kT/e · from ${signed(lo, 1)} to ${signed(hi, 1)}`;
  };

  // An object hidden or shown: the surface of SEL's atoms on the objects visible, none while all are hidden. (A new
  // installed scene, which also emits `objects` before `scene`, is left to the `scene` listener.)
  session.on("objects", () => {
    const d = drawn;
    if (!d || d.scene !== session.installed) return;
    const shown = shownOf(d.mask, session.hidden);
    if (sameAtoms(shown, d.shown)) return;
    const mesh = meshOf(d.scene, d.mask, shown, d.colors);
    drawn = { ...d, shown, mesh };
    show(d.mesh, mesh);
  });

  // A new installed scene beside the surface (a pose, an object added, copied or closed): SEL's atoms where the session
  // keeps them (keptFrom), as it keeps a rule's; no text is read here.
  session.on("scene", () => {
    const d = drawn;
    if (!d) return;
    const scene = session.installed;
    if (scene === d.scene) return;
    if (!scene) {
      remove();
      return;
    }
    // Atoms moved to an object of their own: the very atoms, at their indices, never chosen again by the text.
    if (session.keepsAtomsOf(d.scene)) {
      make(d.label, d.text, scene, d.mask);
      return;
    }
    const mask = session.keptFrom(d.scene)?.(d.text, d.mask).mask, atoms = mask ? countOf(mask) : 0;
    if (!mask || atoms === 0 || atoms > SURFACE.maxAtoms) remove();
    else make(d.label, d.text, scene, mask);
  });
  // New rules, under chain or atoms, or a new style, under atoms (the base style does not reach chain): the surface
  // recoloured, nothing remeshed; not in a property's colouring (`surface color chain` or `atoms` takes the colours as
  // they are then).
  const recolour = (modes: readonly SurfaceColoring[]) => () => {
    const d = drawn;
    if (!d || d.scene !== session.installed || !modes.includes(coloring.mode)) return;
    const colors = colorsOf(d.scene);
    const mesh = d.mesh ? recolor(d.mesh, colors) : null;
    drawn = { ...d, colors, mesh };
    show(d.mesh, mesh);
  };
  session.on("style", recolour(["atoms"]));
  session.on("rules", recolour(["atoms", "chain"]));
  // New rules that change the surface's opacities, in any colouring: the same mesh drawn with the new ones.
  session.on("rules", () => {
    const d = drawn;
    if (!d || !d.mesh || d.scene !== session.installed) return;
    const next = opacitiesNow(), last = faded;
    if (next === last) return;
    if (next && last && next.length === last.length) {
      let same = true;
      for (let i = 0; i < next.length && same; i++) same = next[i] === last[i];
      if (same) return;
    }
    show(d.mesh, d.mesh);
  });
  // An object renamed, atoms moved or an object closed: its answer and its text say the names now, the mesh drawn the
  // very one; at a move, a text that no longer selects its atoms becomes their index ranges (kept_text.ts's keptAcross).
  session.onRename((rewrite, kept) => {
    const d = drawn;
    if (!d) return;
    const named = rewrite(d.text), saved = session.selection;
    const text = kept(d.text, { mask: d.mask, context: () => (saved ? { selected: saved.mask } : {}) });
    drawn = { ...d, label: text === named ? rewrite(d.label) : text, text };
    settle();
  });

  const shown: SurfaceShown = {
    get mesh() { return drawn && drawn.scene === session.installed ? drawn.mesh : null; },
    get atoms() { return shown.mesh && drawn ? drawn.shown : null; },
    get coloring() { return coloring.mode; },
    now: () => asked,
    put: (state) => {
      const d = drawn, scene = session.installed;
      if (!state || !scene) {
        remove();
        return;
      }
      const { label, text, mask } = state;
      if (d?.scene === scene && sameAtoms(d.mask, mask)) colorWith(state.coloring, { ...d, label, text });
      else {
        coloring = state.coloring;
        make(label, text, scene, mask);
      }
      asked = state; // the very one, by which the steps tell it
    },
    get used() { return drawn && drawn.scene === session.installed ? [drawn.mask] : []; },
    follow: () => {
      const d = drawn;
      if (!d || d.scene !== session.installed) return;
      const mesh = meshOf(d.scene, d.mask, d.shown, d.colors);
      drawn = { ...d, mesh };
      show(d.mesh, mesh);
    },
    remove,
    keep: () => {
      const kept = { drawn, coloring, asked, faded, given };
      return () => {
        ({ drawn, coloring, asked, faded, given } = kept);
        if (given) host.draw(given);
      };
    },
    sessionLines: () => {
      if (!drawn) return [];
      const lines = [`surface ${keptText(drawn.scene, drawn.text, drawn.mask)}`];
      if (coloring.mode === "potential" && coloring.range !== SURFACE_COLOR.range) {
        lines.push(`surface color potential ${decimal(coloring.range)}`);
      } else if (coloring.mode !== "chain") {
        lines.push(`surface color ${coloring.mode}`);
      }
      return lines;
    },
  };
  commands.register<SurfaceArgs>({
    name: "surface",
    usage: "surface [SEL|off|color chain|atoms|charge|potential [R]|hydrophobicity]",
    summary: "Draws the molecular surface of the selection's atoms, removes it, says which is drawn, or colours it "
      + "by chain (the default), as its atoms, by charge, by electrostatic potential (±R kT/e, 10 unless given) or by "
      + "hydrophobicity.",
    parse: (line) => {
      const word = /\S+/.exec(line);
      if (!word) throw new Error(`'${line}' is not a 'surface' command`);
      const end = word.index + word[0].length;
      const rest = line.slice(end);
      const text = rest.trim();
      if (!text) return { kind: "query" };
      const position = end + (rest.length - rest.trimStart().length);
      if (text.toLowerCase() === "off") return { kind: "off" };
      const head = /^\S+/.exec(text);
      if (head && head[0].toLowerCase() === "color") {
        return { kind: "color", coloring: parseColoring(line, position + head[0].length), position };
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
      if (args.kind === "query") return answer();
      if (args.kind === "off") {
        remove();
        return "surface · off";
      }
      if (args.kind === "color") {
        if (!drawn) throw new CommandError("no surface: `surface SEL` draws one", args.position);
        return colorWith(args.coloring, drawn);
      }
      const { text: typed, position } = args.selection;
      const { scene, text, mask, atoms } = chosen(host, args.selection);
      if (atoms === 0) throw new CommandError(`'${typed}' selects no atoms`, position);
      if (atoms > SURFACE.maxAtoms) {
        throw new CommandError(`surface is for up to ${SURFACE.maxAtoms} atoms: ${typed} selects ${atoms}`, position);
      }
      make(typed, text, scene, mask);
      return answer();
    },
  });
  return shown;
}
