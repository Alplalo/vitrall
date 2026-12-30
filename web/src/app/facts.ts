// What the list of actions knows of the view (session/actions.ts's Facts): whether what a line needs is there, and what
// is on. Each is read from the module that holds it, each time it is asked: nothing is kept here.
import type { Camera } from "../core/camera.ts";
import type { Scene } from "../core/scene.ts";
import { SURFACE } from "../core/surface.ts";
import { type Cell, isPeriodic } from "../core/wrap.ts";
import type { Facts, Need, State } from "../session/actions.ts";
import { FIT_MIN_ATOMS } from "../session/align_commands.ts";
import type { History } from "../session/history.ts";
import type { LabelsShown } from "../session/label_commands.ts";
import type { PickHost } from "../session/pick_commands.ts";
import { keepRefusal, type PoseBrowser } from "../session/pose_browser.ts";
import type { Session } from "../session/session.ts";
import type { SurfaceShown } from "../session/surface_commands.ts";
import type { PageShown } from "../ui/dock.ts";
import { type AtomKind, baseShows, kindRuled } from "../ui/in_force.ts";
import type { Analysis } from "./analysis.ts";

/** What holds what is asked. */
export interface FactsView {
  readonly session: Pick<Session, "installed" | "objects" | "selection" | "history" | "style" | "rules">;
  /** The trajectory open, or an optimization, whose steps have energies; the cell of each frame, and the one shown. */
  readonly playback: { readonly trajectory: { readonly energies?: unknown; readonly shown: number;
    readonly stream: { cell(k: number): Cell | null } } | null };
  readonly poses: { readonly browser: Pick<PoseBrowser, "name" | "shown"> | null };
  readonly analysis: Pick<Analysis, "ownAtoms"> & {
    readonly align: Pick<Analysis["align"], "alignment" | "centring">;
    readonly wrap: Pick<Analysis["wrap"], "wrapping">;
    readonly box: Pick<Analysis["box"], "there" | "on">;
    readonly interactions: Pick<Analysis["interactions"], "following">;
    readonly overlaps: Pick<Analysis["overlaps"], "on">;
  };
  readonly surface: Pick<SurfaceShown, "used">;
  readonly labels: Pick<LabelsShown, "labels">;
  readonly history: Pick<History, "undoSteps" | "redoSteps">;
  readonly camera: Pick<Camera, "front">;
  /** Whether the selection marks are on. */
  readonly marks: boolean;
  /** The level a click picks at. */
  readonly level: PickHost["level"];
  /** What is shown of the page around the view. */
  readonly page: PageShown;
  /** Whether the sequence is open. */
  readonly sequence: boolean;
}

/** Whether the scene has an atom of the category, as the selection word of its name finds them. */
function holds(scene: Scene | null, category: string): boolean {
  const k = scene ? scene.header.categories.indexOf(category) : -1;
  return k >= 0 && scene!.categories.includes(k);
}

/** Whether more than `most` of these per-atom values, from `start` to before `end`, are as `counts` says. */
function moreThan(most: number, values: Uint8Array, counts: (value: number) => boolean, start = 0,
  end = values.length): boolean {
  let n = 0;
  for (let i = start; i < end; i++) if (counts(values[i]) && ++n > most) return true;
  return false;
}

/** The facts of the view, `view` giving what holds them as it is when it is asked. */
export function createFacts(view: () => FactsView): Facts {
  /** Whether there is a selection on the scene shown, of some atom. */
  const selected = ({ session }: FactsView): boolean => {
    if (session.selection?.atoms === 0) return false;
    return session.selection !== null && session.selection.scene === session.installed;
  };
  /** Whether `select back` goes back to something: no selection, or one of some atom. */
  const earlier = ({ session: { history } }: FactsView): boolean => {
    const last = history.at(-1);
    return last !== undefined && last?.atoms !== 0;
  };
  /** Whether the selection holds enough atoms of the trajectory's own block for a fit. */
  const fit = (v: FactsView): boolean => {
    const own = v.analysis.ownAtoms();
    return own !== null && selected(v)
      && moreThan(FIT_MIN_ATOMS - 1, v.session.selection!.mask, (m) => m !== 0, own.start, own.start + own.atoms);
  };
  /** Whether the scene has no more protein than `surface` takes. */
  const small = ({ session: { installed } }: FactsView): boolean => {
    const k = installed ? installed.header.categories.indexOf("protein") : -1;
    return k < 0 || !moreThan(SURFACE.maxAtoms, installed!.categories, (c) => c === k);
  };
  /** Whether an alignment or a centring is in force, and whether the molecules are wrapped. */
  const fitted = ({ analysis: { align } }: FactsView) => align.alignment !== null || align.centring !== null;
  const whole = ({ analysis: { wrap } }: FactsView) => wrap.wrapping() !== null;
  /** Whether a kind is shown: as the base has it, but mixed while a rule touches it. */
  const shown = (k: AtomKind) => ({ session }: FactsView): boolean | "mixed" =>
    (kindRuled(session.installed, session.rules, k) ? "mixed" : baseShows(session.style, k));
  const holding = (category: string) => ({ session }: FactsView): boolean => holds(session.installed, category);

  const has: Readonly<Record<Need, (v: FactsView) => boolean>> = {
    scene: ({ session }) => session.installed !== null,
    protein: holding("protein"), ligand: holding("ligand"), water: holding("water"), ion: holding("ion"),
    lipid: holding("lipid"),
    selection: selected,
    earlier,
    trajectory: ({ playback }) => playback.trajectory !== null,
    run: ({ playback }) => playback.trajectory !== null && !playback.trajectory.energies,
    fit,
    cell: ({ analysis }) => analysis.box.there,
    periodic: ({ playback: { trajectory: t } }) => t !== null && isPeriodic(t.stream.cell(t.shown)),
    poses: ({ poses }) => poses.browser !== null,
    // As the button Keep this pose is told (ui/pose_list.ts).
    unkept: ({ poses: { browser: b }, session }) => b !== null && keepRefusal(session.objects, b, b.shown) === null,
    small,
    surface: ({ surface }) => surface.used.length > 0,
    // `wrap` is refused only where it would change something.
    unfitted: (v) => !fitted(v) || whole(v),
    unfittedOff: (v) => !fitted(v) || !whole(v),
    undo: ({ history }) => history.undoSteps.length > 0,
    redo: ({ history }) => history.redoSteps.length > 0,
  };
  const on: Readonly<Record<Exclude<State, `level ${string}`>, (v: FactsView) => boolean | "mixed">> = {
    water: shown("water"), ions: shown("ions"), hydrogens: shown("hydrogens"),
    marks: ({ marks }) => marks,
    box: ({ analysis }) => analysis.box.on,
    clip: ({ camera }) => camera.front !== null,
    interactions: ({ analysis }) => analysis.interactions.following,
    overlaps: ({ analysis }) => analysis.overlaps.on,
    surface: ({ surface }) => surface.used.length > 0,
    labels: ({ labels }) => labels.labels.length > 0,
    aligned: ({ analysis }) => analysis.align.alignment !== null,
    centred: ({ analysis }) => analysis.align.centring !== null,
    whole,
    left: ({ page }) => page.left, right: ({ page }) => page.right, console: ({ page }) => page.console,
    clear: ({ page }) => page.clear, sequence: ({ sequence }) => sequence,
  };
  return {
    has: (need) => has[need](view()),
    on: (state) => (state in on ? on[state as keyof typeof on](view()) : state === `level ${view().level}`),
  };
}
