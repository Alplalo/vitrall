// Report key: named_sets, checked by tools/gate_checks/named_sets.py.
// The named sets, on the membrane as the chips step leaves it (no selection, the console's input empty): with the lipids
// selected, `define` typed with names it refuses (3x, and, back), with `bilayer` and with a name of 32 characters; the
// sets listed in the title bar's Select > Sets, and #select-result after its row of `bilayer` is chosen, water being
// selected before; the selection field's `bilayer` and `Bilayer or water`; then `undefine` typed for both.
// It puts back what it changed: the selection field and the status line as found, no selection and no set. The membrane
// stays open.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { typeLine } from "./page_state.ts";
import { enterSelection } from "./selections.ts";

/** The name saved, and the names typed that `define` refuses. */
const NAME = "bilayer";
const REFUSED = ["3x", "and", "back"];
/** A name as long as a set's name can be (32 characters). */
const LONG = "MEMBRANE_OUTER_LEAFLET_HEADGROUP";

export interface NamedSets {
  /** #select-result with the lipids selected, and with water. */
  lipid: string | null;
  water: string | null;
  /** Each refused name typed, with its answer. */
  refused: { name: string; ok: boolean; answer: string | null }[];
  /** The names in Select > Sets once both are saved, and once both are removed (null: the row is greyed). */
  listed: string[] | null;
  after_remove: string[] | null;
  /** #select-result after the menu's row of NAME, then NAME and `Bilayer or water` in the selection field. */
  menu_result: string | null;
  field_result: string | null;
  field_or: string | null;
}

/** Open Select > Sets with the pointer: its rows by their words, null while the row is greyed. The menus are left open. */
async function openSets(): Promise<Map<string, HTMLElement> | null> {
  const name = [...document.querySelectorAll<HTMLButtonElement>("#menubar button")].find((b) => b.textContent === "Select");
  if (!name) throw new Error("named sets: no Select menu");
  name.click();
  await nextFrames(2);
  const row = [...name.parentElement!.querySelectorAll<HTMLElement>("[role=menuitem]")]
    .find((r) => r.firstElementChild?.textContent === "Sets");
  if (!row) throw new Error("named sets: no Sets in the Select menu");
  if (row.getAttribute("aria-disabled") === "true") return null;
  row.dispatchEvent(new PointerEvent("pointerenter"));
  await nextFrames(2);
  return new Map([...row.querySelectorAll<HTMLElement>("[role=menu] [role=menuitem]")]
    .map((r) => [r.firstElementChild?.textContent ?? "", r]));
}

/** Drive the named sets on the membrane the chips step leaves open, and record what they did. */
export async function checkNamedSets(ctx: CheckCtx): Promise<void> {
  if (!ctx.app.installed) return;
  const status = $("status"), selectInput = $<HTMLTextAreaElement>("select-input"), result = $("select-result");
  const statusBefore = status.textContent, fieldBefore = selectInput.value;
  const type = async (line: string) => {
    const answer = await typeLine(line);
    ctx.step(`type ${line}`);
    return answer;
  };
  const enter = async (text: string) => {
    await enterSelection(text);
    selectInput.blur();
    ctx.step(`enter selection ${text}`);
    return result.textContent;
  };
  const closeMenus = async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await nextFrames(1);
  };

  await type("select water");
  const water = result.textContent;
  await type("select lipid");
  const lipid = result.textContent;
  const refused: NamedSets["refused"] = [];
  for (const name of REFUSED) {
    const answer = await type(`define ${name} = selected`);
    refused.push({ name, ok: answer.ok, answer: answer.text });
  }
  for (const name of [NAME, LONG]) await type(`define ${name} = selected`);
  await type("select water");
  const sets = await openSets();
  const listed = sets && [...sets.keys()];
  sets?.get(NAME)?.click();
  await nextFrames(2);
  await closeMenus();
  ctx.step(`choose Select > Sets > ${NAME}`);
  const menuResult = result.textContent;
  await type("select water");
  const fieldResult = await enter(NAME), fieldOr = await enter(`${NAME.charAt(0).toUpperCase()}${NAME.slice(1)} or water`);
  for (const name of [NAME, LONG]) await type(`undefine ${name}`);
  const left = await openSets();
  const afterRemove = left && [...left.keys()];
  await closeMenus();

  await type("pick none");
  selectInput.value = fieldBefore;
  status.textContent = statusBefore;
  await nextFrames(4);
  const report: NamedSets = { lipid, water, refused, listed, after_remove: afterRemove, menu_result: menuResult,
    field_result: fieldResult, field_or: fieldOr };
  // A key of its own, after the ones CheckReport names.
  Object.assign(ctx.report, { named_sets: report });
}
