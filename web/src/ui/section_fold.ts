// The fold any section of Style can take (from the Style rules' fold): a long section out of the way.
// The section's heading has the fold button before its text (▾ open, ▸ folded; aria-expanded, aria-controls the body,
// aria-label the section's name, titled 'Hide WHAT' / 'Show WHAT') and a count at the row's end (`span.fold-count`,
// empty while there is nothing to count); a click on the button or on the heading folds or opens the body, hidden while
// folded. The choice is the browser's, as the skin is (ui/skins.ts): localStorage KEY = "folded" | "open", read as the
// panel mounts, a missing or unreadable value meaning as the section starts, written at each click. No command: no line, no undo
// step, nothing in a session. Mounted for Style rules (ui/rules_fold.ts) and Interactions (ui/interactions_panel.ts).
// The count's text, the titles and the reading of the stored value are pure.
import { $ } from "./dom.ts";

/** A section's fold: its name, what the titles name, its elements' DOM ids and where the choice is stored. */
export interface SectionFoldSpec {
  /** The section's name, the fold button's aria-label: 'Style rules'. */
  readonly label: string;
  /** What the button's title names: 'the style rules' ('Hide the style rules'). */
  readonly what: string;
  /** The fold button's id; its parent is the heading. */
  readonly button: string;
  /** The body's id, hidden while folded. */
  readonly body: string;
  /** The heading's count's id. */
  readonly count: string;
  /** The localStorage key the choice is kept under. */
  readonly key: string;
  /** Whether it starts folded, until the browser keeps a choice; open without it. */
  readonly folded?: boolean;
}

/** A count in a heading: '' for none, '1 rule' (one), '3 rules' (many). */
export function countText(count: number, one: string, many: string): string {
  if (count <= 0) return "";
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/**
 * Whether the section starts folded, from `read` (the stored value): "folded" or "open"; with a missing value, any
 * other, or a storage that cannot be read (`read` throws), as it starts by itself, `otherwise`.
 */
export function foldedFrom(read: () => string | null, otherwise = false): boolean {
  try {
    const kept = read();
    return kept === "folded" || (kept !== "open" && otherwise);
  } catch {
    return otherwise;
  }
}

/** The fold button's title: 'Show WHAT' while folded, 'Hide WHAT' while open. */
export function sectionFoldTitle(what: string, folded: boolean): string {
  return `${folded ? "Show" : "Hide"} ${what}`;
}

/** The fold button's chevron: ▸ folded, ▾ open. */
export function foldChevron(folded: boolean): string {
  return folded ? "▸" : "▾";
}

/**
 * Wire a section's fold button, heading and body, found by their DOM ids: the section folded as stored, folding and
 * opening at each click on the heading (the button's click bubbles to it). Returns the function that writes the
 * heading's count (its text, '' for none).
 */
export function mountSectionFold(spec: SectionFoldSpec): (text: string) => void {
  const button = $<HTMLButtonElement>(spec.button);
  const body = $(spec.body);
  const count = $(spec.count);
  const heading = button.parentElement ?? button;
  button.setAttribute("aria-label", spec.label);
  const show = (folded: boolean) => {
    body.hidden = folded;
    button.setAttribute("aria-expanded", String(!folded));
    button.title = sectionFoldTitle(spec.what, folded);
    button.textContent = foldChevron(folded);
  };
  show(foldedFrom(() => localStorage.getItem(spec.key), spec.folded));
  // A click on the button bubbles to the heading: one handler for both.
  heading.addEventListener("click", () => {
    const folded = !body.hidden;
    show(folded);
    try {
      localStorage.setItem(spec.key, folded ? "folded" : "open");
    } catch {
      // The section folds the same; only the next visit does not know.
    }
  });
  return (text: string) => {
    if (count.textContent !== text) count.textContent = text;
  };
}
