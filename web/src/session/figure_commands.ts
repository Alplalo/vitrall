// The figure command, that saves the view as a PNG through the server:
//
//   png NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]
//
// It renders the view as it is now (camera, look, style, the labels shown), never with the selection light, at
// WIDTH×HEIGHT (1600×900 by default) with 32 refined frames, and posts the image to /api/image/NAME. It answers at
// once, 'png NAME.png · W×H · saving…', and later, once the server has saved the file, 'png NAME.png · W×H · saved PATH' (PATH the server's),
// or an error if the capture or the post fails, or if what is drawn changed while the capture ran (nothing is posted
// then). With a dpi the answers name it: 'png NAME.png · W×H · 300 dpi · saving…'. The final one says what the figure is
// of, the frame, the pose and the orbital there are (figureOf), 'png NAME.png · W×H · pose 4 · saved PATH', then what it
// leaves out, if anything: 'png NAME.png · W×H · 1 Fe-Fe contact not drawn · saved PATH', the atoms selected that the
// clipping plane cuts (clip_commands.ts's cutText) and the labels not drawn (label_commands.ts) after such contacts.
// Every word after the name is optional, those after the sizes in any order (parseFigure): sizes in pixels (both) or
// as lengths (85mm, 8.5cm, 3.35in; the height may be left out, then following the view's aspect, so the figure is
// what the view frames), `dpi N` (72 to 2400; 300 for lengths) written into the PNG as its pHYs chunk (core/print.ts),
// `transparent` the background left out, `card` a line more for each fact of what the same picture shows of the selection
// (card.ts), refused without one. The framing is always the view's. Without them a figure is as it always was.
// No DOM and no GPU here: the capture and the post are the host's.
import { withPhys } from "../core/print.ts";
import { CommandError } from "./grammar.ts";
import type { CommandResult, Commands } from "./commands.ts";
import type { Stage } from "./stage.ts";

/** How a figure is captured beyond its size: each off unless asked for. */
export interface FigureOptions {
  /** Leave the background out (alpha 0), the edges given the partial alpha that gives back the opaque figure. */
  transparent?: boolean;
  /** Work out what it shows of the selection too, as its render starts: FigureHost.card gives it. */
  card?: boolean;
}

/** A figure's height: pixels, or what gives them as the render starts (a height following the view). */
export type FigureSize = number | (() => number);

/** What the figure command needs of the view. */
export interface FigureHost {
  /**
   * Render the view as now at width×height, with `samples` refined frames and without the selection light, with the
   * options: a PNG; null if what is drawn changed while it rendered (the atoms redrawn, the orbital changed), the
   * image then mixing two views. A height to follow (a length width alone) is a function, called as the render
   * starts, on the view it renders (an export queued before it may have waited while the view changed).
   */
  capture(width: number, height: FigureSize, samples: number, options: FigureOptions): Promise<Blob | null>;
  /** POST body to path (/api/image/NAME); resolves to the server's JSON answer, rejects if the post fails. */
  post(path: string, body: Blob): Promise<unknown>;
  /** The view's aspect, the canvas's width over its height: a length width's height when none is given. */
  aspect(): number;
  /** What that picture, one that capture gave, is of (figureOf), as its render started; null for none of these: said with
   * the file saved. */
  of?(png: Blob): string | null;
  /** What it leaves out (bond_commands.ts's leftOut, clip_commands.ts's cutText, the labels' FigureLabels, joined by
   * ' · '), null for nothing: said after what it is of. */
  leftOut?(png: Blob): string | null;
  /** Whether there is a selection for a card to be of; without one (or no such method) `card` is refused. */
  selected?(): boolean;
  /** The lines of the card of that picture (card.ts), when it was asked for. */
  card?(png: Blob): readonly string[] | null;
}

/** What a figure is of, as the lines that show each say it, those there are: `frame 200 / 1000`, `pose 4`,
 * `orbital 21 · HOMO` (its lobes drawn); null for none. Numbers count from 1. */
export function figureOf({ frame, pose, orbital }: { readonly frame?: readonly [n: number, frames: number];
  readonly pose?: number; readonly orbital?: readonly [n: number, label: string] }): string | null {
  const said = [...(frame ? [`frame ${frame[0]} / ${frame[1]}`] : []), ...(pose !== undefined ? [`pose ${pose}`] : []),
    ...(orbital ? [`orbital ${orbital[0]} · ${orbital[1]}`] : [])];
  return said.length > 0 ? said.join(" · ") : null;
}

/**
 * The orbital refreshes the commands asked for (an orbital chosen, an isovalue): counted as asked, and held as pending
 * until they end. A figure starts only once none is pending, and is not posted if one was asked for while it rendered.
 */
export class OrbitalRefreshes {
  #asked = 0;
  readonly #pending = new Set<Promise<void>>();

  /** How many refreshes were asked for. */
  get asked(): number {
    return this.#asked;
  }

  /** Whether a refresh asked for has not ended yet. */
  get pending(): boolean {
    return this.#pending.size > 0;
  }

  /** Count a refresh asked for, at once, and hold it as pending until it settles (its failure is the caller's). */
  track(refresh: Promise<unknown>): void {
    this.#asked++;
    const held: Promise<void> = refresh.then(() => undefined, () => undefined).then(() => {
      this.#pending.delete(held);
    });
    this.#pending.add(held);
  }

  /** Resolves once no refresh asked for is pending (at once if none). */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
  }
}

/** What a figure's capture needs of the app: the stage, the atoms' redraws, the orbital refreshes, the renderer. */
export interface FigureView {
  /** The stage: the scene installed and not yet drawn, the exports and orbital refreshes in progress. */
  stage: Pick<Stage, "incoming" | "on" | "quiet">;
  /** How many times the atoms were redrawn (a style, a rule, an object shown or hidden). */
  redraws(): number;
  /** The orbital refreshes asked for by commands. */
  refreshes: OrbitalRefreshes;
  /** The interactions followed: whether they are to come for what is shown, or failed since the figure was asked for, and
   * their coming, which rejects saying why when they fail (InteractionLines.forFigure). */
  interactions?: { readonly pending: boolean; settled(): Promise<void> };
  /** Whether what is shown is still what the figure is of (Opening.figure), asked as its render starts; not given, it is. */
  still?(): boolean;
  /**
   * Render the view as now (on a copy of the camera taken now, in the look shown,
   * the labels shown drawn over it for the figure's size, without the background with `transparent`), held as the
   * export in progress.
   */
  render(width: number, height: number, samples: number, options: FigureOptions): Promise<Blob>;
}

/** Resolves once no scene is installed and not yet drawn (at once if none): the renderer holds what is shown. */
function presented(stage: FigureView["stage"]): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!stage.incoming) {
      resolve();
      return;
    }
    const off = stage.on("export", () => {
      if (stage.incoming) return;
      off();
      resolve();
    });
  });
}

/**
 * Capture the view for a figure: once no scene installed waits to be drawn, no orbital
 * refresh asked for is pending, the interactions followed are those of what is shown (it rejects if they fail), and no
 * export or refresh is in progress, it renders at once after the last check.
 * The render awaits the GPU between its samples: if the atoms were redrawn or an orbital refresh was asked for
 * meanwhile, its samples may mix two views, and it comes to null (nothing to post); so it does, nothing rendered, when
 * what is shown by then is no longer what it is of (`still`). A height to follow is worked out
 * then, right before the render takes its copy of the camera (it throws there if it comes out of range).
 */
export async function captureFigure(view: FigureView, width: number, height: FigureSize,
  samples: number, options: FigureOptions = {}): Promise<Blob | null> {
  const { stage, refreshes } = view;
  for (;;) {
    await presented(stage);
    await refreshes.settled();
    if (view.interactions?.pending) await view.interactions.settled();
    let redraws = 0;
    let asked = 0;
    let left = false;
    const png = await stage.quiet(() => {
      left = view.still?.() === false;
      if (left) return null;
      // A scene installed, a refresh asked for, or the interactions asked again, since the checks above: wait for it first.
      if (stage.incoming || refreshes.pending || view.interactions?.pending) return null;
      redraws = view.redraws();
      asked = refreshes.asked;
      return view.render(width, typeof height === "number" ? height : height(), samples, options);
    });
    if (left) return null;
    if (png === null) continue;
    return view.redraws() === redraws && refreshes.asked === asked ? png : null;
  }
}

/** The size of a figure when none is given. */
export const FIGURE_WIDTH = 1600;
export const FIGURE_HEIGHT = 900;
/** The refined frames of a figure. */
export const FIGURE_SAMPLES = 32;
/** The smallest and largest width or height. */
const MIN_SIZE = 16;
const MAX_SIZE = 8192;
/** An image's name: letters, digits, '-' and '_', 1 to 64 characters. */
export const FIGURE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** png's refusal of a name its rule (FIGURE_NAME) does not take. */
export const NAME_MESSAGE = "a name is letters, digits, - and _";
/** The line written well, after it: a path or a .png given as the name, or a name forgotten, is mended by seeing one. */
const NAME_EXAMPLE = "png fig 1200 900";
/** The final answer when what is drawn changed while the figure was captured: nothing is posted. */
export const VIEW_CHANGED = "the view changed while saving; run png again";
/** The refusal of `card` without a selection. */
export const CARD_NEEDS = "a card needs a selection: what the picture is of";

/** The dpi a figure in lengths says when none is given, and the dpi taken. */
export const DEFAULT_DPI = 300;
const MIN_DPI = 72;
const MAX_DPI = 2400;
/** A length's units, in inches. */
const INCHES: Readonly<Record<string, number>> = { mm: 1 / 25.4, cm: 1 / 2.54, in: 1 };
/** A length: a number (a decimal point allowed) and its unit, mm, cm or in. */
const LENGTH = /^(\d+(?:\.\d*)?|\.\d+)(mm|cm|in)$/i;
/** The words after the sizes. */
const OPTION_WORDS = new Set(["dpi", "transparent", "card"]);

/**
 * What a png line asks: the name (without .png), the size in pixels and the options, each key there only when given
 * (a line of a name and pixels alone reads as { name, width, height }).
 */
export interface FigureRequest {
  name: string;
  width: number;
  /** Null for a length width given alone: the height follows the view's aspect. */
  height: number | null;
  /** The dpi the PNG says (its pHYs): `dpi N`, else DEFAULT_DPI for lengths, else none. */
  dpi?: number;
  transparent?: true;
  /** Where the word `card` is, when it is there. */
  card?: number;
  /** With a height to follow: the width's word's position, where a height out of range is refused. */
  at?: number;
}

const USAGE = "'png' takes NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]";
/** png's refusal of a word in a size's place that is neither pixels nor a length. */
const SIZE_MESSAGE = `a size is ${MIN_SIZE} to ${MAX_SIZE} px, or a length: 85mm, 8.5cm, 3.35in`;

/** The pixels a size comes to: refused at `at` below 16 or past 8192, saying the limit and the pixels it would be. */
function inRange(pixels: number, at: number, what: string): number {
  if (pixels > MAX_SIZE) throw new CommandError(`a size is at most ${MAX_SIZE} px: ${what} is ${pixels} px`, at);
  if (pixels < MIN_SIZE) throw new CommandError(`a size is ${MIN_SIZE} to ${MAX_SIZE}: ${what} is ${pixels} px`, at);
  return pixels;
}

/** A length's units as a fraction of an inch, exact: [numerator, denominator]. */
const INCH_FRACTION: Readonly<Record<string, readonly [bigint, bigint]>> = { mm: [10n, 254n], cm: [100n, 254n],
  in: [1n, 1n] };

/**
 * A length's pixels at the dpi (an integer), rounded half up (85 mm at 300 dpi: 1004). The length as written (`3.035`)
 * is read as the decimal it says and the product worked out exactly, so equal lengths in any unit come to the same
 * pixels (3.035in and 77.089mm, 910.5 at 300 dpi, are both 911); a number not written as a decimal, as floats.
 */
export function lengthPixels(value: number | string, unit: string, dpi: number): number {
  const text = String(value);
  const decimal = /^(\d*)(?:\.(\d*))?$/.exec(text);
  const fraction = INCH_FRACTION[unit.toLowerCase()];
  if (!decimal || !(decimal[1] || decimal[2]) || !Number.isInteger(dpi) || dpi < 0) {
    return Math.round(Number(value) * INCHES[unit.toLowerCase()] * dpi);
  }
  const digits = decimal[2] ?? "";
  const num = BigInt(`${decimal[1]}${digits}` || "0") * BigInt(dpi) * fraction[0];
  const den = 10n ** BigInt(digits.length) * fraction[1];
  return Number((2n * num + den) / (2n * den));
}

type Word = { text: string; at: number };

/** A size's word read: pixels (an integer), a length (its number as written and unit), or a CommandError at it. */
function sizeWord(word: Word): { pixels: number } | { value: string; unit: string } {
  const length = LENGTH.exec(word.text);
  if (length) return { value: length[1], unit: length[2].toLowerCase() };
  if (!/^\d+$/.test(word.text)) throw new CommandError(SIZE_MESSAGE, word.at);
  const pixels = Number(word.text);
  if (pixels > MAX_SIZE) throw new CommandError(`a size is at most ${MAX_SIZE} px, not ${pixels}`, word.at);
  if (pixels < MIN_SIZE) throw new CommandError(`a size is ${MIN_SIZE} to ${MAX_SIZE}`, word.at);
  return { pixels };
}

/**
 * Read a line 'png NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]', the words after the sizes in any order (their
 * words in any case); throws a CommandError at the word that is wrong (at the line's end for one missing). The sizes
 * are both pixels (16 to 8192; a number alone refused; `1200x900` is taken as `1200 900`) or both lengths (mm, cm, in), turned into pixels at the dpi
 * and rounded, the height of a length width left out to follow (null). Past 8192 px a size is refused saying the
 * limit and the pixels it would be; a dpi outside 72–2400 and an unknown word are refused, naming them.
 */
export function parseFigure(line: string): FigureRequest {
  const words: Word[] = Array.from(line.matchAll(/\S+/g), (m) => ({ text: m[0], at: m.index ?? 0 }));
  const name = words[1];
  if (!name) throw new CommandError(USAGE, line.length);
  if (!FIGURE_NAME.test(name.text)) throw new CommandError(`${NAME_MESSAGE}: ${NAME_EXAMPLE}`, name.at);
  const joined = /^(\d+)x(\d+)$/i.exec(words[2]?.text ?? ""); // 1200x900, read as 1200 900
  if (joined) {
    const [, w, h] = joined, { at } = words[2];
    words.splice(2, 1, { text: w, at }, { text: h, at: at + w.length + 1 });
  }
  const option = (w: Word | undefined) => w !== undefined && OPTION_WORDS.has(w.text.toLowerCase());
  // A word in a size's place reads as one when it starts as a number does or is a unit alone; any other word, right
  // after NAME too (a number following it or not: 'dppi 300'), is an unknown word, named.
  const numeric = (w: Word | undefined) => w !== undefined && /^[+-]?[\d.]|^(?:mm|cm|in)$/i.test(w.text);
  let i = 2;
  const sizes: Word[] = [];
  if (words[i] && !option(words[i]) && numeric(words[i])) sizes.push(words[i++]);
  if (sizes.length && words[i] && !option(words[i]) && /^[+-]?[\d.]/.test(words[i].text)) sizes.push(words[i++]);
  const read = sizes.map(sizeWord);
  let dpi: number | undefined;
  const options: Pick<FigureRequest, "transparent" | "card"> = {};
  for (; i < words.length; i++) {
    const word = words[i].text.toLowerCase();
    if (word === "transparent") options.transparent = true;
    else if (word === "card") options.card ??= words[i].at;
    else if (word === "dpi") {
      const value = words[++i];
      const n = value && /^\d+$/.test(value.text) ? Number(value.text) : NaN;
      if (!(n >= MIN_DPI && n <= MAX_DPI)) {
        throw new CommandError(`dpi is ${MIN_DPI} to ${MAX_DPI}`, value ? value.at : line.length);
      }
      dpi = n;
    } else {
      throw new CommandError(`unknown word '${words[i].text}': after the sizes png takes dpi N, transparent and card`,
        words[i].at);
    }
  }
  const [w, h] = read;
  if (!w) return { name: name.text, width: FIGURE_WIDTH, height: FIGURE_HEIGHT, ...(dpi ? { dpi } : {}), ...options };
  if ("pixels" in w) {
    if (!h) throw new CommandError("a width in pixels needs its height", words[3]?.at ?? line.length);
    if (!("pixels" in h)) throw new CommandError("the two sizes are both pixels or both lengths", sizes[1].at);
    return { name: name.text, width: w.pixels, height: h.pixels, ...(dpi ? { dpi } : {}), ...options };
  }
  if (h && "pixels" in h) throw new CommandError("the two sizes are both pixels or both lengths", sizes[1].at);
  const at = dpi ?? DEFAULT_DPI;
  const pixels = (size: { value: string; unit: string }, word: Word) =>
    inRange(lengthPixels(size.value, size.unit, at), word.at, `${word.text} at ${at} dpi`);
  const width = pixels(w, sizes[0]);
  if (!h) return { name: name.text, width, height: null, dpi: at, ...options, at: sizes[0].at };
  return { name: name.text, width, height: pixels(h, sizes[1]), dpi: at, ...options };
}

/**
 * The figure's height in pixels: the line's, or for a length width given alone the width over the view's aspect,
 * rounded (the figure is what the view frames); refused at the width's word below 16 or past 8192.
 */
export function figureHeight(request: FigureRequest, host: Pick<FigureHost, "aspect">): number {
  if (request.height !== null) return request.height;
  const height = Math.round(request.width / host.aspect());
  return inRange(height, request.at ?? 0, "the height");
}

/** The answer's start: `png NAME.png · W×H`, and ` · N dpi` with a dpi. */
function figureText(request: FigureRequest, height: number): string {
  return `png ${request.name}.png · ${request.width}×${height}${request.dpi ? ` · ${request.dpi} dpi` : ""}`;
}

/** Where the server's answer to an image posted says it saved it; throws when it does not say. */
export function pathSaved(answer: unknown): string {
  const saved = typeof answer === "object" && answer !== null ? (answer as { saved?: unknown }).saved : undefined;
  if (typeof saved !== "string") throw new Error("the server did not say where it saved the image");
  return saved;
}

/**
 * Capture the figure and post it, its pHYs added with a dpi: the saved answer; VIEW_CHANGED (at 0), posting nothing,
 * if what is drawn changed during the capture; or an error (at 0) if the capture or the post fails. A height to
 * follow is worked out again as the render starts (figureHeight, on the view's aspect then), and the saved answer says
 * the size rendered; with `card`, the card's lines after it.
 */
async function save(host: FigureHost, request: FigureRequest, height: number): Promise<CommandResult> {
  const { name, width, dpi } = request;
  let rendered = height;
  try {
    const options: FigureOptions = { ...(request.transparent ? { transparent: true } : {}),
      ...(request.card !== undefined ? { card: true } : {}) };
    const size: FigureSize = request.height !== null ? height : () => (rendered = figureHeight(request, host));
    const captured = await host.capture(width, size, FIGURE_SAMPLES, options);
    if (captured === null) return { ok: false, position: 0, message: VIEW_CHANGED };
    const said = [host.of?.(captured), host.leftOut?.(captured)].flatMap((what) => (what ? [` · ${what}`] : [])).join("");
    const card = options.card ? host.card?.(captured) ?? [] : [];
    const png = dpi
      ? new Blob([withPhys(new Uint8Array(await captured.arrayBuffer()), dpi)], { type: "image/png" })
      : captured;
    const saved = pathSaved(await host.post(`/api/image/${name}`, png));
    return { ok: true, text: [`${figureText(request, rendered)}${said} · saved ${saved}`, ...card].join("\n") };
  } catch (e) {
    return { ok: false, position: 0, message: `${name}.png not saved: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** The Figure tab's size option whose width and height are the two number fields'. */
export const CUSTOM_SIZE = "custom";
/** The Figure tab's size option whose width is the length field's, in mm (the height following). */
export const CUSTOM_LENGTH = "custom-mm";

/** Whether a size menu's value is a print width (a length in mm, or CUSTOM_LENGTH): the dpi menu is shown with one. */
export function printWidth(size: string): boolean {
  return size === CUSTOM_LENGTH || /^\d+(?:\.\d+)?mm$/.test(size);
}

/** The Figure tab's options beyond the name and the size, each off (or absent) as the tab starts. */
export interface ExportOptions {
  /** The dpi menu's value, written with a print width (`dpi N`) and only then. */
  dpi?: string;
  /** The length field's text (mm), for CUSTOM_LENGTH. */
  length?: string | number;
  /** The Transparent background box. */
  transparent?: boolean;
}

/** The Figure tab's name until the person types one: SCENE-LOOK, the scene presented and the look (the look alone
 * before any scene is presented). */
export function figureName(scene: string, look: string): string {
  return scene ? `${scene}-${look}` : look;
}

/** The name Save PNG gives exportLine: the field's text, or its placeholder only when the field is empty (a field of
 * spaces is its text, which exportLine refuses, never the placeholder). */
export function fieldName(value: string, placeholder: string): string {
  return value === "" ? placeholder : value;
}

/** What Save PNG does with the Figure tab's fields: dispatch the png line, or refuse the name and send nothing. */
export type ExportLine = { line: string } | { refused: string };

/**
 * The png line the Figure tab's Save PNG dispatches: `png NAME W H`, the size the preset's (`WxH`, as the size
 * menu's values are) or, with CUSTOM_SIZE, the width and height fields' text; a field left empty is written 0, so png
 * refuses it at that word instead of saving at its default size. The name is trimmed; one png's NAME rule does not
 * take (a space inside it included, which would make png read its second word as the width) gives no line but png's
 * own message for a bad name (NAME_MESSAGE).
 * A print width (`85mm`, the size menu's value, or with CUSTOM_LENGTH the length field's text and `mm`, 0 when
 * empty) gives `png NAME LENGTH dpi N`, N the dpi menu's (300 if none), the height following the view. Then
 * ` transparent` with the transparent box: without it and with a size in pixels, the line is the one Save PNG always
 * sent.
 */
export function exportLine(name: string, size: string, width: string | number, height: string | number,
  options: ExportOptions = {}): ExportLine {
  const trimmed = name.trim();
  if (!FIGURE_NAME.test(trimmed)) return { refused: NAME_MESSAGE };
  const field = (value: string | number) => String(value).trim() || "0";
  let sizes: string;
  if (printWidth(size)) {
    const length = size === CUSTOM_LENGTH ? `${field(options.length ?? "")}mm` : size;
    sizes = `${length} dpi ${options.dpi?.trim() || DEFAULT_DPI}`;
  } else {
    const [w, h] = size === CUSTOM_SIZE ? [field(width), field(height)] : size.split("x");
    sizes = `${w ?? ""} ${h ?? ""}`;
  }
  return { line: `png ${trimmed} ${sizes}${options.transparent ? " transparent" : ""}` };
}

/**
 * What the picture of that png line will measure, in a view of that aspect: `1920 × 1080 pixels`, or for a print width
 * `85 × 67 mm · 2008 × 1576 pixels`, its height the view's; "" for a line png refuses.
 */
export function figureSays(out: ExportLine, aspect: number): string {
  if ("refused" in out) return "";
  try {
    const request = parseFigure(out.line), height = figureHeight(request, { aspect: () => aspect });
    const size = `${request.width} × ${height} pixels`;
    if (request.dpi === undefined) return size;
    const mm = (pixels: number) => Math.round(pixels / request.dpi! * 25.4);
    return `${mm(request.width)} × ${mm(height)} mm · ${size}`;
  } catch (e) {
    if (e instanceof CommandError) return "";
    throw e;
  }
}

/**
 * What the Figure tab's line under Save PNG says of a png answer: `saving NAME.png…` for the first answer, `saved
 * PATH` for the final one, after what the figure leaves out if anything, `error at P: MESSAGE` for a refusal or a
 * failure (as the console writes errors), "" for none.
 */
export function savedPath(answer: CommandResult | null): string {
  if (!answer) return "";
  if (!answer.ok) return `error at ${answer.position}: ${answer.message}`;
  const saving = /^png (\S+) · \d+×\d+(?: · \d+ dpi)? · saving…$/.exec(answer.text);
  if (saving) return `saving ${saving[1]}…`;
  const saved = SAVED.exec(answer.text);
  return saved ? saved[1] : answer.text;
}

/** png's final answer: its size and what the figure is of (figureOf), then what the tab says of it: what it leaves out (the
 * contacts, the atoms the plane cuts, the labels) and where it is. */
const SAVED = new RegExp("^png \\S+ · \\d+×\\d+(?: · \\d+ dpi)?(?: · frame \\d+ / \\d+)?(?: · pose \\d+)?"
  + "(?: · orbital \\d+ · \\S+)? · ((?:[^·]* not drawn · )?(?:clip cuts \\d+ of the \\d+ atoms? selected · )?"
  + "(?:labels not drawn: [^·]* · )?saved [^]*)$");

/** Register `png NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]`, capturing and posting through the host. */
export function registerFigureCommands(commands: Commands, host: FigureHost): void {
  commands.register<FigureRequest>({
    name: "png",
    usage: "png NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]",
    summary: "Saves the view as a PNG through the server, in results/; with card, says what it shows of the selection: how "
      + "much is seen, what covers it, what is beside and not drawn.",
    parse: parseFigure,
    run: (request) => {
      if (request.card !== undefined && !host.selected?.()) throw new CommandError(CARD_NEEDS, request.card);
      const height = figureHeight(request, host);
      return { text: `${figureText(request, height)} · saving…`, later: save(host, request, height) };
    },
  });
}
