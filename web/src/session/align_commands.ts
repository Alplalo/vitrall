// Aligning a trajectory, centring it, and its RMSD:
//
//   align [SEL | off]
//   center [SEL | off]
//   rmsd SEL
//
// `align SEL` takes the positions of the trajectory's frame shown, as drawn, as the reference: every frame shown after
// that (and the one shown now) is fitted onto it on SEL's atoms (core/fit.ts, Horn's quaternion fit) before it is drawn,
// and it answers 'align · SEL · on frame K · A atoms'. `align` alone answers 'align · SEL · on frame K' or 'align · off';
// `align off` stops fitting, draws the frame shown as it is, and answers 'align · off'. `rmsd SEL` answers
// 'rmsd · SEL · frame N against frame K · D Å after its own fit', D the RMSD (two decimals) on SEL's atoms after their
// optimal fit between the frame shown and the alignment's frame, frame 1 without an alignment (then answered once frame 1
// has come, when another frame is shown); with an alignment, then the RMSD of SEL where it puts it, not fitted again, as
// ' · D Å' and 'as aligned'. SEL is read as the selection commands read it (`selected` the saved selection; kept and
// answered with each `selected` term as the saved selection's text, as measures keep theirs), counting the
// trajectory's atoms only; one that does not parse, or selects fewer than 3 of them, is refused at its position. Both
// are refused at the word on a scene without frames, 'align needs a trajectory open'; `align A, B`, the names of two objects
// open, with the line that lays one on the other (`superpose A on B`, superpose_commands.ts).
//
// `center SEL` works as align does but translates only: every frame shown (the one shown now included) is moved so
// SEL's centre (the mean of its atoms) stays where it is, as drawn, at the frame shown when it was given; nothing is
// turned. It answers 'center · SEL · on frame K · A atoms'; `center` alone 'center · SEL · on frame K' or
// 'center · off'; `center off` 'center · off'. Its refusals are align's ('center needs a trajectory open', a selection
// that does not parse, fewer than 3 atoms). One fit is in force at a time: center replaces an alignment and align a
// centring; `align off` and `center off` each stop the one in force. rmsd is unchanged: it reads an alignment only.
// While the molecules are wrapped (`wrap on`, wrap_commands.ts), the frames the host gives are wrapped already: "as
// read" is then as read and wrapped. No DOM here.
import { formatCount } from "../core/format.ts";
import { applyFit, type Fit, kabsch, rmsd } from "../core/fit.ts";
import { parseSelection, SelectionError } from "../core/select.ts";
import type { CommandResult, Commands, LaterAnswer } from "./commands.ts";
import { CommandError, type CommandSelection } from "./grammar.ts";
import { indexText, keptText } from "./kept_text.ts";
import { chosen } from "./selection_commands.ts";
import type { Session } from "./session.ts";

/** The trajectory open, as the align commands see it. */
export interface AlignedTrajectory {
  /** What tells this trajectory from another opened since (its scene, in the app). */
  readonly key: object;
  /** The frame shown, from 0. */
  readonly shown: number;
  /** Its atoms' first index in the installed scene, and their count. */
  readonly start: number;
  readonly atoms: number;
  /** The frame shown's positions as read, not fitted (x, y, z per atom of the trajectory). */
  readonly positions: Float32Array;
}

/** What the align commands need of the view. */
export interface AlignHost {
  /** The installed scene and the saved selection. */
  readonly session: Session;
  /** The trajectory open, or null. */
  trajectory(): AlignedTrajectory | null;
  /** Frame k's positions as read (k from 0). */
  frame(k: number): Promise<Float32Array>;
  /** Draw the frame shown again, fitted as the alignment (or the centring) now says. */
  redraw(): void;
}

/** An alignment in force. */
export interface Alignment {
  readonly key: object;
  /** The selection's text, each `selected` term as the saved selection's text: self-contained. */
  readonly text: string;
  /** The frame it was made at, from 0. */
  readonly frame: number;
  /** The trajectory's positions then, as drawn, and its atoms fitted on. */
  readonly reference: Float32Array;
  readonly mask: Uint8Array;
  readonly atoms: number;
}

/** A centring in force: its atoms' centre, as drawn at the frame it was made at, kept where it was then. */
export interface Centring {
  readonly key: object;
  /** The selection's text, each `selected` term as the saved selection's text: self-contained. */
  readonly text: string;
  /** The frame it was made at, from 0. */
  readonly frame: number;
  /** Where its atoms' centre stays (Å). */
  readonly centre: [number, number, number];
  /** Its atoms, over the trajectory's, and their count. */
  readonly mask: Uint8Array;
  readonly atoms: number;
}

/** What `registerAlignCommands` returns: the fit of each frame shown, and the stop. */
export interface AlignLines {
  /** A frame's positions (the trajectory's, as read) as they are to be drawn: fitted while aligned or centred, else
   * themselves. */
  fit(positions: Float32Array): Float32Array;
  /** The rigid motion `fit` applies to a frame's positions (as read), or null when it applies none. */
  motion(positions: Float32Array): Fit | null;
  /** Stop aligning or centring, drawing nothing (another scene opens). */
  stop(): void;
  /** The fit in force now, an alignment or a centring: what is returned puts it back, on the trajectory it is of, open
   * again; nothing is drawn. */
  keep(): () => void;
  /** The alignment in force, if any. */
  readonly alignment: Alignment | null;
  /** The centring in force, if any. */
  readonly centring: Centring | null;
  /** The atoms of the one in force, a mask over the trajectory's own; none without. */
  readonly used: readonly Uint8Array[];
  /**
   * The lines that give the trajectory's frames back in a session: on a trajectory, the alignment or centring in force
   * at its frame ('frame K', then 'align SEL' or 'center SEL', SEL its text as kept, self-contained), then 'frame N'
   * for the frame shown; none without a trajectory. A fit taken on frames another fit had already moved is written as
   * itself alone, taken again on the raw frame K (a limit of a session written as lines). SEL is the kept text while it
   * selects, on the installed scene, exactly the trajectory's atoms fitted on and no other, and its atoms do not depend
   * on positions (no `within`, helix, sheet or coil); else (an object closed or copied since, a selection whose atoms
   * depend on the frame) those atoms' index ranges where the trajectory is now (kept_text.ts's keptText).
   */
  sessionLines(): string[];
}

/** The fewest atoms a fit takes. */
export const FIT_MIN_ATOMS = 3;

type AlignArgs = { at: number; kind: "query" } | { at: number; kind: "off" }
  | { at: number; kind: "selection"; selection: CommandSelection };

/** The one fit in force: an alignment or a centring. */
type InForce = { kind: "align"; alignment: Alignment } | { kind: "center"; centring: Centring };

/** A selection read as clip reads it, from `position` in the line. */
function readSelection(text: string, position: number): CommandSelection {
  if (text.toLowerCase() === "selected") return { text, position, current: true, parsed: null };
  try {
    return { text, position, current: false, parsed: parseSelection(text) };
  } catch (e) {
    if (e instanceof SelectionError) throw new CommandError(e.message, position + e.position);
    throw e;
  }
}

/** The line's word and what follows it: its position, and the rest's text and position. */
function split(line: string, name: string): { at: number; text: string; position: number } {
  const word = /\S+/.exec(line);
  if (!word) throw new Error(`'${line}' is not a '${name}' command`);
  const end = word.index + word[0].length;
  const rest = line.slice(end);
  return { at: word.index, text: rest.trim(), position: end + (rest.length - rest.trimStart().length) };
}

/** `align [SEL|off]` and `center [SEL|off]` read alike. */
function parseFitLine(line: string, name: string): AlignArgs {
  const { at, text, position } = split(line, name);
  if (!text) return { at, kind: "query" };
  if (text.toLowerCase() === "off") return { at, kind: "off" };
  return { at, kind: "selection", selection: readSelection(text, position) };
}

/** The masked atoms' centre (positions x, y, z per atom, the mask one entry per atom); the origin with none masked. */
function maskedCentre(positions: ArrayLike<number>, mask: ArrayLike<number>): [number, number, number] {
  let x = 0, y = 0, z = 0, n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    x += positions[i * 3];
    y += positions[i * 3 + 1];
    z += positions[i * 3 + 2];
    n++;
  }
  return n === 0 ? [0, 0, 0] : [x / n, y / n, z / n];
}

/** Register `align [SEL | off]`, `center [SEL | off]` and `rmsd SEL`; returns the fit the view applies to each frame
 * shown. */
export function registerAlignCommands(commands: Commands, host: AlignHost): AlignLines {
  let held: InForce | null = null;
  // An object renamed, atoms moved or one closed: the fit's text says the names now, the fit the same. At a move, the fit
  // in force is checked as the other live texts are (the session's `kept`): its text, no longer selecting exactly its
  // atoms where the trajectory is, becomes their index ranges.
  host.session.onRename((rewrite, kept) => {
    const t = host.trajectory(), live = held !== null && fitInForce(t) === held;
    const said = (fit: Alignment | Centring) => (live ? kept(fit.text, { mask: wholeMask(t!, fit.mask) })
      : rewrite(fit.text));
    if (held?.kind === "align") {
      held = { kind: "align", alignment: { ...held.alignment, text: said(held.alignment) } };
    } else if (held) {
      held = { kind: "center", centring: { ...held.centring, text: said(held.centring) } };
    }
  });

  /** The fit in force on this trajectory, if any. */
  const fitInForce = (t: AlignedTrajectory | null): InForce | null => {
    if (!held || !t) return null;
    if (held.kind === "align") {
      const a = held.alignment;
      return a.key === t.key && a.reference.length === t.atoms * 3 ? held : null;
    }
    const c = held.centring;
    return c.key === t.key && c.mask.length === t.atoms ? held : null;
  };

  /** The alignment in force on this trajectory, if any. */
  const inForce = (t: AlignedTrajectory | null): Alignment | null => {
    const f = fitInForce(t);
    return f && f.kind === "align" ? f.alignment : null;
  };

  /** The centring in force on this trajectory, if any. */
  const centredBy = (t: AlignedTrajectory | null): Centring | null => {
    const f = fitInForce(t);
    return f && f.kind === "center" ? f.centring : null;
  };

  /** The rigid motion the fit f applies to these positions: Horn's fit for an alignment, a translation alone for a
   * centring; null without a fit, or for positions not of its size. */
  const motionOf = (f: InForce | null, positions: Float32Array): Fit | null => {
    if (!f) return null;
    if (f.kind === "align") {
      const a = f.alignment;
      return positions.length === a.reference.length ? kabsch(a.reference, positions, a.mask) : null;
    }
    const c = f.centring;
    if (positions.length !== c.mask.length * 3) return null;
    const now = maskedCentre(positions, c.mask);
    return { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      translation: [c.centre[0] - now[0], c.centre[1] - now[1], c.centre[2] - now[2]] };
  };

  /** The trajectory's atoms of the mask (over the trajectory's), as a mask over the installed scene's. */
  const wholeMask = (t: AlignedTrajectory, mask: Uint8Array): Uint8Array => {
    const whole = new Uint8Array(host.session.installed?.header.atoms ?? t.start + mask.length);
    for (let i = 0; i < mask.length; i++) if (mask[i]) whole[t.start + i] = 1;
    return whole;
  };

  /** A fit's text as a session writes it (keptText), for the trajectory's atoms it fits on, where the trajectory is now:
   * its line is read again at the fit's frame, on a secondary structure that may be another's. */
  const fitText = (t: AlignedTrajectory, fit: Alignment | Centring): string => {
    const scene = host.session.installed, whole = wholeMask(t, fit.mask);
    return scene ? keptText(scene, fit.text, whole, { otherPositions: true }) : indexText(whole);
  };

  const fitted = (f: InForce | null, positions: Float32Array): Float32Array => {
    const motion = motionOf(f, positions);
    return motion ? applyFit(positions, motion) : positions;
  };

  const trajectory = (name: string, at: number): AlignedTrajectory => {
    const t = host.trajectory();
    if (!t) throw new CommandError(`${name} needs a trajectory open`, at);
    return t;
  };

  /** SEL's mask over the trajectory's atoms, and their count: at least FIT_MIN_ATOMS, else refused at SEL. */
  const fitMask = (name: string, t: AlignedTrajectory, selection: CommandSelection):
    { mask: Uint8Array; atoms: number; text: string } => {
    const { mask: whole, text } = chosen(host, selection);
    const mask = whole.slice(t.start, t.start + t.atoms);
    let atoms = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) atoms++;
    if (atoms < FIT_MIN_ATOMS) {
      throw new CommandError(`'${selection.text}' selects ${formatCount(atoms)} of the trajectory's atoms: ${name} `
        + `needs at least ${FIT_MIN_ATOMS}`, selection.position);
    }
    return { mask, atoms, text };
  };

  commands.register<AlignArgs>({
    name: "align",
    usage: "align [SEL|off]",
    summary: "Fits every trajectory frame shown onto the frame shown now on the selection's atoms, stops fitting, or "
      + "says what the frames are fitted on.",
    parse: (line) => {
      // Two objects' names: another command's, which is said.
      const { text, position } = split(line, "align"), names = text.split(",").map((name) => name.trim());
      const { objects } = host.session;
      if (names.length === 2 && names[0] !== names[1] && names.every((name) => objects.some((o) => o.name === name))) {
        throw new CommandError(`align holds a run's frames; this puts one on the other: superpose ${names.join(" on ")}`,
          position);
      }
      return parseFitLine(line, "align");
    },
    run: (args) => {
      const t = trajectory("align", args.at);
      const current = inForce(t);
      if (args.kind === "query") return current ? `align · ${current.text} · on frame ${current.frame + 1}` : "align · off";
      if (args.kind === "off") {
        held = null; // the fit in force, an alignment or a centring
        host.redraw();
        return "align · off";
      }
      const { mask, atoms, text } = fitMask("align", t, args.selection);
      // The frame shown as drawn now (fitted, if an alignment or a centring was in force): it stays where it is.
      const reference = Float32Array.from(fitted(fitInForce(t), t.positions));
      held = { kind: "align", alignment: { key: t.key, text, frame: t.shown, reference, mask, atoms } };
      host.redraw();
      return `align · ${text} · on frame ${t.shown + 1} · ${formatCount(atoms)} atoms`;
    },
  });

  commands.register<AlignArgs>({
    name: "center",
    usage: "center [SEL|off]",
    summary: "Keeps the selection's centre where it is now in every trajectory frame shown, moving the frames without "
      + "turning them, stops it, or says what is kept still.",
    parse: (line) => parseFitLine(line, "center"),
    run: (args) => {
      const t = trajectory("center", args.at);
      const current = centredBy(t);
      if (args.kind === "query") {
        return current ? `center · ${current.text} · on frame ${current.frame + 1}` : "center · off";
      }
      if (args.kind === "off") {
        held = null; // the fit in force, a centring or an alignment
        host.redraw();
        return "center · off";
      }
      const { mask, atoms, text } = fitMask("center", t, args.selection);
      // SEL's centre in the frame shown as drawn now (fitted, if a fit was in force): it stays there.
      const centre = maskedCentre(fitted(fitInForce(t), t.positions), mask);
      held = { kind: "center", centring: { key: t.key, text, frame: t.shown, centre, mask, atoms } };
      host.redraw();
      return `center · ${text} · on frame ${t.shown + 1} · ${formatCount(atoms)} atoms`;
    },
  });

  commands.register<{ at: number; selection: CommandSelection }>({
    name: "rmsd",
    usage: "rmsd SEL",
    summary: "Gives the RMSD of the selection's atoms, after their own best fit, between the frame shown and the "
      + "alignment's frame (frame 1 without one); aligned, also where the alignment puts them.",
    parse: (line) => {
      const { at, text, position } = split(line, "rmsd");
      if (!text) throw new CommandError("'rmsd' needs a selection: rmsd SEL", position);
      return { at, selection: readSelection(text, position) };
    },
    run: (args): string | LaterAnswer => {
      const t = trajectory("rmsd", args.at);
      const { mask } = fitMask("rmsd", t, args.selection);
      const current = inForce(t);
      const against = current ? current.frame : 0;
      const head = `rmsd · ${args.selection.text} · frame ${t.shown + 1} against frame ${against + 1}`;
      const shown = Float32Array.from(t.positions);
      const answer = (reference: ArrayLike<number>) =>
        `${head} · ${rmsd(reference, applyFit(shown, kabsch(reference, shown, mask)), mask).toFixed(2)} Å after its own fit`;
      if (current) {
        const aligned = rmsd(current.reference, fitted(fitInForce(t), shown), mask);
        return `${answer(current.reference)} · ${aligned.toFixed(2)} Å as aligned`;
      }
      if (t.shown === 0) return answer(shown);
      const later: Promise<CommandResult> = host.frame(0).then(
        (first) => ({ ok: true, text: answer(first) }),
        (e: unknown) => ({ ok: false, position: args.at, message: e instanceof Error ? e.message : String(e) }));
      return { text: `${head} · reading frame 1…`, later };
    },
  });

  return {
    fit: (positions) => fitted(fitInForce(host.trajectory()), positions),
    motion: (positions) => motionOf(fitInForce(host.trajectory()), positions),
    stop: () => { held = null; },
    keep: () => {
      const kept = held;
      return () => { held = kept; };
    },
    get alignment() { return held && held.kind === "align" ? held.alignment : null; },
    get centring() { return held && held.kind === "center" ? held.centring : null; },
    get used() { return held ? [held.kind === "align" ? held.alignment.mask : held.centring.mask] : []; },
    sessionLines: () => {
      const t = host.trajectory();
      if (!t) return [];
      const f = fitInForce(t);
      const fit = !f ? [] : f.kind === "align"
        ? [`frame ${f.alignment.frame + 1}`, `align ${fitText(t, f.alignment)}`]
        : [`frame ${f.centring.frame + 1}`, `center ${fitText(t, f.centring)}`];
      return [...fit, `frame ${t.shown + 1}`];
    },
  };
}
