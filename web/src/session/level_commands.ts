// The levels of the orbitals in the menu, with their electrons (core/levels.ts):
//
//   levels           answers `levels on` or `levels off`
//   levels on | off  lists them in the Orbital section, or puts them away
//   levels png NAME  saves them as an image through the server, by png's rule for names
//
// `levels png` answers as png does: 'levels · NAME.png · saving…' at once, then 'levels · NAME.png · saved PATH', or an
// error. A word a line cannot take is refused at it, a missing one at the line's end; every line is without an orbital
// scene. No DOM here: the image and its post are the host's.
import type { CommandResult, Commands } from "./commands.ts";
import { FIGURE_NAME, NAME_MESSAGE, pathSaved } from "./figure_commands.ts";
import { CommandError } from "./grammar.ts";

/** What the command needs of the view. */
export interface LevelHost {
  /** Whether an orbital scene is shown. */
  shown(): boolean;
  /** Whether the levels are listed. */
  readonly on: boolean;
  /** List them, or put them away. */
  list(on: boolean): void;
  /** The levels as they are now, as an image. */
  image(): Promise<Blob>;
  /** POST body to path (/api/image/NAME); resolves to the server's JSON answer, rejects if the post fails. */
  post(path: string, body: Blob): Promise<unknown>;
}

const TAKES = "'levels' takes on, off or png NAME";

/** What a line asks for: the levels on or off, an image's name, or null for `levels` alone. */
export type LevelsRequest = { on: boolean } | { png: string } | null;

/** Read a `levels` line; throws a CommandError placed in it if it is not one. */
export function parseLevels(line: string): LevelsRequest {
  const [, what, ...rest] = Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], position: m.index }));
  if (!what) return null;
  const word = what.text.toLowerCase();
  if (word !== "on" && word !== "off" && word !== "png") throw new CommandError(TAKES, what.position);
  if (word !== "png") {
    if (rest.length > 0) throw new CommandError(TAKES, rest[0].position);
    return { on: word === "on" };
  }
  const [name, extra] = rest;
  if (!name) throw new CommandError(TAKES, line.length);
  if (!FIGURE_NAME.test(name.text)) throw new CommandError(NAME_MESSAGE, name.position);
  if (extra) throw new CommandError(TAKES, extra.position);
  return { png: name.text };
}

/** Make the image and post it: where it was saved, or an error (at 0). */
async function save(host: LevelHost, name: string): Promise<CommandResult> {
  try {
    const saved = pathSaved(await host.post(`/api/image/${name}`, await host.image()));
    return { ok: true, text: `levels · ${name}.png · saved ${saved}` };
  } catch (e) {
    return { ok: false, position: 0, message: `${name}.png not saved: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Register `levels`, acting on the view through the host. */
export function registerLevelCommands(commands: Commands, host: LevelHost): void {
  commands.register<LevelsRequest>({
    name: "levels",
    usage: "levels [on | off | png NAME]",
    summary: "Lists the orbitals' levels with their electrons as arrows in the Orbital section, or saves them as an image "
      + "through the server.",
    parse: parseLevels,
    run: (request) => {
      if (!host.shown()) throw new CommandError("no orbital is shown", 0);
      if (request && "png" in request) {
        return { text: `levels · ${request.png}.png · saving…`, later: save(host, request.png) };
      }
      if (request) host.list(request.on);
      return `levels ${host.on ? "on" : "off"}`;
    },
  });
}
