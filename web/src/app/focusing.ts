// `focus` and `figure` wired to the view: the camera, what is drawn, the labels and the measures there are, and what a picture
// of the usual size taken now shows of some atoms, counted as its card counts it (picture_card.ts).
import type { Camera } from "../core/camera.ts";
import { covered } from "../core/covered.ts";
import type { Commands } from "../session/commands.ts";
import { FAINT } from "../session/figure_ribbon.ts";
import { registerFigureView } from "../session/figure_view_commands.ts";
import { type FocusHost, type FocusRules, registerFocusCommands } from "../session/focus_commands.ts";
import type { LabelsShown } from "../session/label_commands.ts";
import type { MeasureLines } from "../session/measure_commands.ts";
import type { Session } from "../session/session.ts";
import { type DrawnView, drawnNow } from "./picture_card.ts";

/** What the two need of the view. */
export interface FocusingHost {
  readonly session: Session;
  readonly camera: Camera;
  readonly renderer: DrawnView["renderer"];
  readonly drawnAtoms: NonNullable<FocusHost["drawnAtoms"]>;
  readonly labels: Pick<LabelsShown, "labels">;
  /** Asked as a line runs: the measures are made after. */
  measures(): Pick<MeasureLines, "measures">;
}

/** The size of the picture looked at, `png`'s own, and from which opacity on a ribbon hides what is behind it. */
const WIDTH = 1600, HEIGHT = 900, SOLID = 0.5;

/** Register `focus` and `figure`; returns which rules are theirs, for the sessions. */
export function registerFocusing(commands: Commands, { session, camera, renderer, drawnAtoms, labels, measures }: FocusingHost): FocusRules {
  const rules = registerFocusCommands(commands, { session, camera, drawnAtoms });
  registerFigureView(commands, { session, labels: () => labels.labels.length, measures: () => measures().measures.length,
    ribbons: () => renderer.cartoon?.drawn ?? null,
    covered: (atoms, faint) => {
      const drawn = drawnNow({ session, renderer }), mesh = drawn?.ribbon;
      if (!drawn) return null;
      const opacities = mesh && Float32Array.from(mesh.residues, (r, v) => {
        const own = faint[r] ? FAINT / 100 : mesh.opacities?.[v] ?? 1;
        return own >= SOLID ? 1 : own;
      });
      return covered({ ...drawn, ribbon: mesh && opacities ? { ...mesh, opacities } : null },
        { atoms, ribbons: new Uint8Array(faint.length) }, camera, WIDTH, HEIGHT);
    } }, rules);
  return rules;
}
