// Report key: skin_regions, checked by tools/gate_checks/skin_regions.py.
// Every skin whole: in each skin (taller, the one skin), in the page's one theme, Paper (reported under
// `paper`), in the check's layout, with the console opened (#console-toggle clicked, as a person would, unless it is open)
// and at least a few lines logged, once the layout has settled:
// - the rect of #console-log, and the element `document.elementFromPoint` finds at its centre, and whether that is
//   #console-log or inside it;
// - the background colours (their own, and as drawn: the nearest one not transparent) of the left column (#scenes),
//   the selection bar (#selbar) and #console-log.
// It runs after the fit step and before the light step, and logs no step. It leaves the page as it found it: the skin,
// layout, dock and inspector, the scene, and the selection field, its result line, the console's input, the echo, the
// scene menu and the status line.
import type { CheckCtx } from "./context.ts";
import { type Background, backgroundOfId, nameOf, type Rect, rectOf, settle, SKINS, typeLine, useSkin,
  withPageRestored } from "./page_state.ts";

/** The fewest lines logged while measured. */
const MIN_LINES = 3;
/** The page's one theme. */
const THEME = "paper";

export interface RegionsMeasure {
  /** The theme measured (the page's one, paper), body's data-dock, and the window's inner size. */
  theme: string;
  dock: string | null;
  window: [number, number];
  console_log: Rect | null;
  /** The point at #console-log's centre, the element found there (null: none), and whether it is in #console-log. */
  centre: [number, number] | null;
  hit: string | null;
  inside: boolean;
  backgrounds: { left: Background | null; selbar: Background | null; console_log: Background | null };
}

export type SkinRegions = Record<string, Record<string, RegionsMeasure>>;

/** The console's log and the regions' backgrounds, now. */
function measure(): RegionsMeasure {
  const log = document.getElementById("console-log");
  const backgrounds = { left: backgroundOfId("scenes"), selbar: backgroundOfId("selbar"),
    console_log: backgroundOfId("console-log") };
  const base = { theme: THEME, dock: document.body.dataset.dock ?? null,
    window: [window.innerWidth, window.innerHeight] as [number, number] };
  if (!log) return { ...base, console_log: null, centre: null, hit: null, inside: false, backgrounds };
  const rect = rectOf(log);
  const x = rect[0] + rect[2] / 2, y = rect[1] + rect[3] / 2;
  const hit = document.elementFromPoint(x, y);
  return { ...base, console_log: rect, centre: [Math.round(x * 100) / 100, Math.round(y * 100) / 100],
    hit: hit ? nameOf(hit) : null, inside: hit !== null && log.contains(hit), backgrounds };
}

/** Open the console in every skin, find what lies at the log's centre and read the regions' colours, then put the
 * page back. */
export async function checkSkinRegions(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  if (!app.installed) return;
  ctx.report.skin_regions = await withPageRestored(app, async (): Promise<SkinRegions> => {
    const log = document.getElementById("console-log");
    while (log && log.children.length < MIN_LINES) await typeLine("ui dock");
    const regions: SkinRegions = {};
    for (const skin of SKINS) {
      await useSkin(skin);
      if (document.body.dataset.dock !== "console") document.getElementById("console-toggle")?.click();
      await settle(`${skin}, ${THEME}: the console opened`);
      regions[skin] = { [THEME]: measure() };
    }
    return regions;
  });
}
