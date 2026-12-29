// The Figure tab's Save figure: Save PNG dispatches the png line its controls give (exportLine) as the panel's
// other lines (so the console logs it), the name the field's (its placeholder, SCENE-LOOK, when left empty), the size
// the preset's, Custom's width and height fields', a print width (85, 114 or 178 mm) or the field's of another width
// (mm), with the Resolution's dpi (shown only with a print width), then `transparent` with Transparent background; each
// starts at today's behaviour (3840 × 2160, the box off). Under the sizes, what the picture will measure (figureSays),
// which follows them and the view. The box of the plate and its caption field send `plate TEXT` or
// `plate off` (a modifier of every figure, the Session's, not a word of the png line). The framing is the view's.
// Nothing is downloaded. The line under Save PNG says the answer: saving, then the path saved or the error (a line png
// refuses, at once). A name png's NAME rule does not take sends no line: the line under it says png's message for a
// bad name. The name follows the scene presented and the look until the person types in it. Save PNG is disabled
// while no figure can be taken.
import type { CommandResult } from "../session/commands.ts";
import { CUSTOM_LENGTH, CUSTOM_SIZE, exportLine, fieldName, figureName, figureSays, printWidth, savedPath }
  from "../session/figure_commands.ts";
import type { Session } from "../session/session.ts";
import type { Stage } from "../session/stage.ts";
import { plateLine } from "../session/view_commands.ts";
import { $ } from "./dom.ts";

export interface FigurePanelOptions {
  /** The scene presented (the name's default) and whether a figure can be taken now (Save PNG enabled). */
  readonly stage: Pick<Stage, "presented" | "exportable" | "on">;
  /** The look (the name's default), followed by its event. */
  readonly session: Session;
  /** The view's aspect, as a figure takes it: the height of a print width follows it. */
  readonly aspect: () => number;
  /** Run the png line as the panel's: its result, with the final answer to come. */
  readonly dispatch: (line: string) => CommandResult | null;
}

/** Wire the controls of Save figure, found by their DOM ids. */
export function mountFigurePanel({ stage, session, aspect, dispatch }: FigurePanelOptions): void {
  const button = $<HTMLButtonElement>("export");
  const name = $<HTMLInputElement>("export-name");
  const size = $<HTMLSelectElement>("export-size");
  const width = $<HTMLInputElement>("export-width");
  const height = $<HTMLInputElement>("export-height");
  const custom = $("export-custom");
  const length = $<HTMLInputElement>("export-length");
  const lengthRow = $("export-custom-length");
  const dpi = $<HTMLSelectElement>("export-dpi");
  const dpiRow = $("export-dpi-row");
  const transparent = $<HTMLInputElement>("export-transparent");
  const saved = $("export-saved");
  // From a scene's install until it is drawn, the renderer no longer holds what the canvas shows.
  const enable = () => { button.disabled = !stage.exportable; };
  enable();
  stage.on("export", enable);
  let nameTyped = false;
  const followName = () => {
    const figure = figureName(stage.presented, session.look);
    name.placeholder = figure;
    if (!nameTyped) name.value = figure;
  };
  followName();
  name.addEventListener("input", () => { nameTyped = true; });
  stage.on("export", followName);
  session.on("look", followName);
  // The plate: the box and the caption field show the Session's (on every 'look' event, which the modifiers emit), the
  // field only while the box is ticked; ticking or editing sends `plate TEXT`, unticking `plate off`, as panel lines.
  const plate = $<HTMLInputElement>("export-plate");
  const plateText = $<HTMLInputElement>("export-plate-text");
  const showPlate = () => {
    const caption = session.modifiers.plate;
    plate.checked = caption !== undefined;
    if (caption !== undefined) plateText.value = caption;
    plateText.hidden = !plate.checked;
  };
  showPlate();
  session.on("look", showPlate);
  const sendPlate = () => {
    dispatch(plateLine(plate.checked, plateText.value));
    showPlate(); // a line refused leaves the Session's value
  };
  plate.addEventListener("change", sendPlate);
  plateText.addEventListener("change", () => { if (plate.checked) sendPlate(); });
  /** The line of a figure of that name, as the controls are. */
  const line = (named = "figure") => exportLine(named, size.value, width.value, height.value,
    { dpi: dpi.value, length: length.value, transparent: transparent.checked });
  const sayMeasures = () => {
    $("export-pixels").textContent = figureSays(line(), aspect());
  };
  const showSize = () => {
    custom.hidden = size.value !== CUSTOM_SIZE;
    lengthRow.hidden = size.value !== CUSTOM_LENGTH;
    dpiRow.hidden = !printWidth(size.value);
    sayMeasures();
  };
  showSize();
  size.addEventListener("change", showSize);
  dpi.addEventListener("change", sayMeasures);
  for (const field of [width, height, length]) field.addEventListener("input", sayMeasures);
  // After the view's own (app/loop.ts), which gives the canvas its pixels.
  new ResizeObserver(sayMeasures).observe($("view"));
  /** The latest save: an earlier one's final answer, coming after it, does not overwrite its line. */
  let saves = 0;
  button.onclick = () => {
    const save = ++saves;
    const out = line(fieldName(name.value, name.placeholder));
    if ("refused" in out) {
      saved.textContent = out.refused;
      return;
    }
    const result = dispatch(out.line);
    saved.textContent = savedPath(result);
    if (result?.ok && result.later) {
      result.later.then((final) => {
        if (save === saves) saved.textContent = savedPath(final);
      }, (e: unknown) => {
        if (save === saves) saved.textContent = String(e);
      });
    }
  };
}
