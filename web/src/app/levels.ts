// Wiring of what the view says of an orbital's lobes and electrons: the commands `lobes` and `levels` with the panel's
// controls of both, and the name of the orbital under the molecule. The choices are of any scene: the lobes' look the
// opening holds, whether the levels are listed is held here.
import { type Column, levelColumns } from "../core/levels.ts";
import type { OrbitalData } from "../gpu/orbital.ts";
import { postImage } from "../net/api.ts";
import type { Commands } from "../session/commands.ts";
import { registerLevelCommands } from "../session/level_commands.ts";
import { type LobesHeld, registerLobeCommands } from "../session/lobe_commands.ts";
import type { Session } from "../session/session.ts";
import type { Stage } from "../session/stage.ts";
import { type LevelsShown, mountOrbitalLevels } from "../ui/orbital_levels.ts";
import { mountOrbitalPanel } from "../ui/orbital_panel.ts";
import { levelsImage } from "./levels_image.ts";
import type { Opening } from "./opening.ts";
import { type Caption, orbitalCaption } from "./orbital_label.ts";

export interface LevelsHost {
  readonly commands: Commands;
  readonly opening: Pick<Opening,
    "loaded" | "withOrbitals" | "lobes" | "lobesDrawn" | "chooseLobes" | "orbital" | "orbitalFrame">;
  readonly session: Pick<Session, "installed">;
  /** The scene presented names the levels' image. */
  readonly stage: Pick<Stage, "presented">;
  /** Run a line as the panel's. */
  dispatch(line: string): unknown;
  /** The font family of the labels, and of the image. */
  family(): string;
}

export interface OrbitalLevels {
  /** Show the levels as they are now, if anything of them changed: called as an orbital is chosen, and on every animation
   * frame, so that the list follows the scene too. */
  show(): void;
  /** The orbital's name to be drawn now, null for none. */
  caption(): Caption | null;
  /** The lobes' look, for undo and the sessions: the panel shows what is put back. */
  readonly lobes: LobesHeld;
}

/** Register the commands and mount the panel's controls. */
export function createLevels({ commands, opening, session, stage, dispatch, family }: LevelsHost): OrbitalLevels {
  const showLobes = mountOrbitalPanel({ look: () => opening.lobes, dispatch });
  const shown = () => !!opening.loaded?.orbital;
  const lobes = registerLobeCommands(commands, { shown, installed: () => opening.withOrbitals,
    get look() { return opening.lobes; },
    choose: (look) => {
      opening.chooseLobes(look);
      showLobes();
    } });

  let on = false;
  /** The columns of the scene's levels, made once. */
  let made: { data: OrbitalData; columns: Column[] } | null = null;
  const levels = (): LevelsShown | null => {
    const data = opening.loaded?.orbital?.data;
    if (!data) return null;
    if (made?.data !== data) made = { data, columns: levelColumns(data.orbitals) };
    return { columns: made.columns, electrons: data.electrons, current: opening.orbital };
  };
  const draw = mountOrbitalLevels(dispatch, () => stage.presented);
  let last: LevelsShown | null = null;
  const show = () => {
    const next = on ? levels() : null;
    if (next?.columns === last?.columns && next?.current === last?.current) return;
    last = next;
    draw(next);
  };
  registerLevelCommands(commands, { shown,
    get on() { return on; },
    list: (listed) => {
      on = listed;
      show();
    },
    image: () => {
      const { columns, electrons, current } = levels()!; // the command is refused without them
      return levelsImage(columns, electrons, current, family());
    },
    post: postImage });

  const caption = orbitalCaption(opening);
  return { show, lobes,
    // While another scene is being opened, what is loaded is still the one before.
    caption: () => (opening.loaded?.scene === session.installed ? caption() : null) };
}
