// The Style rules section's fold, the shared section fold (ui/section_fold.ts) mounted for it: what is in it is
// seldom needed, and with many rules the list grows long, so it starts folded. Its heading has the fold button
// `#rules-fold` (▾ open, ▸ folded) before its text and, at the row's end, the rule count `#rules-count` ('3 rules',
// '1 rule', empty with none); a click on the button or on the heading folds or opens the body `#style-rules-body` (the
// base row, the thickness, the rules, the clipping row, Reset styles), hidden while folded. The choice is the browser's:
// localStorage "vitrall.rules-fold" = "folded" | "open", a missing or unreadable value meaning folded. It is not a
// command: no line, no undo step, nothing in a session.
import type { Session } from "../session/session.ts";
import { countText, mountSectionFold, sectionFoldTitle, type SectionFoldSpec } from "./section_fold.ts";

export { foldChevron, foldedFrom } from "./section_fold.ts";

/** Where the fold is remembered between visits. */
export const FOLD_KEY = "vitrall.rules-fold";

/** The Style rules section's fold. */
export const RULES_FOLD: SectionFoldSpec = {
  label: "Style rules", what: "the style rules", button: "rules-fold", body: "style-rules-body", count: "rules-count",
  key: FOLD_KEY, folded: true,
};

/** The count in the heading: '' with no rule, '1 rule', '3 rules'. */
export function rulesCountText(count: number): string {
  return countText(count, "rule", "rules");
}

/** The fold button's title: 'Show the style rules' while folded, 'Hide the style rules' while open. */
export function foldTitle(folded: boolean): string {
  return sectionFoldTitle(RULES_FOLD.what, folded);
}

/** Mount the Style rules section's fold, its count following the Session's 'rules' events. */
export function mountRulesFold(session: Pick<Session, "on" | "rules">): void {
  const showCount = mountSectionFold(RULES_FOLD);
  const show = () => showCount(rulesCountText(session.rules.length));
  session.on("rules", show);
  show();
}
