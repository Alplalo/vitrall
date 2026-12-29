// The part of the target that what changes how it looks acts on, chosen once, in Style's Colour and opacity (#part): all of
// it, its atoms, its carbons, its ribbon or its surface. The swatches, the colour of one's own and Default
// (ui/select_panel.ts), the schemes and the opacity (ui/style_panel.ts) act on it, and write it in their lines (partWords)
// and their titles (partSaid) from here alone. Choosing one sends no line, and it stays chosen as the selection changes.
import type { ColorPart } from "../core/style.ts";
import { $ } from "./dom.ts";

/** A part of the target: all three parts a rule may hold, one of them, or the atoms of its carbons. */
export type Part = ColorPart | "all" | "carbons";

/** The parts, in the order of their buttons. */
export const PARTS: readonly Part[] = ["all", "atoms", "carbons", "cartoon", "surface"];

/** Each part's button: its label, and its title (it sends no line). */
const BUTTONS: Readonly<Record<Part, readonly [label: string, title: string]>> = {
  all: ["All", "Have the colours and the opacity act on all of it: the atoms, the cartoon and the surface"],
  atoms: ["Atoms", "Have the colours and the opacity act on the atoms alone, their spheres and sticks"],
  carbons: ["Carbons", "Have the colours and the opacity act on the carbons' atoms alone"],
  cartoon: ["Cartoon", "Have the colours and the opacity act on the cartoon alone, the ribbon"],
  surface: ["Surface", "Have the colours and the opacity act on the surface alone"],
};

/** The part a rule on it holds: none (null) for all, the atoms for the carbons, which its selection picks. */
export function rulePart(part: Part): ColorPart | null {
  return part === "all" ? null : part === "carbons" ? "atoms" : part;
}

/** What a line says after its value, `SEL[, PART]`: `selected` or, with no selection, `all`; the part after it (`selected,
 * cartoon`); the carbons `selected and elem C, atoms`, `elem C, atoms`. */
export function partWords(selection: boolean, part: Part): string {
  const on = part !== "carbons" ? (selection ? "selected" : "all") : selection ? "selected and elem C" : "elem C";
  const held = rulePart(part);
  return held === null ? on : `${on}, ${held}`;
}

/** The same in a title's words: `the selection`, `the selection's cartoon`, or with no selection `everything`, `all the
 * atoms`, `all the carbons`, `the cartoon`, `the surface`. */
export function partSaid(selection: boolean, part: Part): string {
  if (part === "all") return selection ? "the selection" : "everything";
  if (selection) return `the selection's ${part}`;
  return part === "atoms" || part === "carbons" ? `all the ${part}` : `the ${part}`;
}

/** The part chosen, as its controls hold it. */
export interface PartChoice {
  /** The part chosen now. */
  now(): Part;
  /** Have `changed` called each time another is chosen. */
  follow(changed: () => void): void;
  /** Whether one can be chosen: not with nothing open. */
  enable(open: boolean): void;
}

/** Make the buttons of the parts in #part, All chosen at first, and disabled until enable(true), nothing being open yet: the
 * one chosen has the class `on` and `aria-pressed`. */
export function mountPart(): PartChoice {
  let chosen: Part = "all";
  const followers: (() => void)[] = [];
  const buttons = PARTS.map((part) => {
    const button = document.createElement("button");
    button.type = "button";
    button.id = `part-${part}`;
    [button.textContent, button.title] = BUTTONS[part];
    button.disabled = true;
    button.onclick = () => {
      if (part === chosen) return;
      chosen = part;
      show();
      for (const changed of followers) changed();
    };
    return button;
  });
  const show = () => buttons.forEach((button, k) => {
    button.classList.toggle("on", PARTS[k] === chosen);
    button.setAttribute("aria-pressed", String(PARTS[k] === chosen));
  });
  $("part").replaceChildren(...buttons);
  show();
  return {
    now: () => chosen,
    follow: (changed) => { followers.push(changed); },
    enable: (open) => { for (const button of buttons) button.disabled = !open; },
  };
}
