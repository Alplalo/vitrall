"""Report key: interactions_fold. The Item tab's Interactions section folds away as Style rules does (Task
RF1), as the user asked: with many interactions the list grows long. Driven on the membrane after every other step of
the check, as a person would: `select resn MOL` then `interactions selected` typed in the console show the section
open, its fold button `#interactions-fold` (aria-expanded "true", titled "Hide the interactions") and the count
`#interactions-count` in the heading, "N interactions" with N the rows of `#interactions-list` ("1 interaction" for
one; the gpu gate's `vitrall check` has no interactions engine, so there the run is refused, no row is drawn and the
section must not be on the page: the fold is then the unit tests' and Style rules', the same code); a click on the button folds it: the body `#interactions-body` (the buttons, the two boxes, the
legend, the list and the empty line) hidden, aria-expanded "false", titled "Show the interactions", the count kept,
the Style rules heading moved up by at least 40 px, the choice stored in the browser (localStorage
"vitrall.interactions-fold" = "folded"), and Style rules left open (its own fold apart); a click on the heading's text
opens it again (stored "open"); after `interactions off` the section is gone. Folding is not a command: no console
line, no undo step, nothing in the session."""
from __future__ import annotations

import re

from .common import fail

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    fold = report.get("interactions_fold")
    if not isinstance(fold, dict):
        fail(f"no interactions_fold in the report: {fold!r}")
    rows = fold.get("rows")
    refused = "no interactions engine" in str(fold.get("run_answer") or "")
    if not isinstance(rows, int) or rows < 0 or (rows == 0 and not refused):
        fail(f"interactions_fold: `interactions selected` on resn MOL drew {rows!r} rows, its answer "
             f"{fold.get('run_answer')!r} (at least one, unless the check has no interactions engine)")
    if rows == 0:
        if any((fold.get(key) or {}).get("there") is not False for key in ("start", "after_off")):
            fail(f"interactions_fold: no interactions are drawn and their section is there: {fold}")
        print("interactions_fold: no engine here, none drawn: the section is not there")
        return
    count = "1 interaction" if rows == 1 else f"{rows} interactions"
    want = {
        "start": {"expanded": "true", "body_shown": True, "count": count, "title": "Hide the interactions"},
        "folded": {"expanded": "false", "body_shown": False, "count": count, "title": "Show the interactions",
                   "stored": "folded", "rules_expanded": "true"},
        "heading_click": {"expanded": "true", "body_shown": True, "count": count, "title": "Hide the interactions",
                          "stored": "open"},
        "after_off": {"count": "", "there": False},
    }
    for key, values in want.items():
        got = fold.get(key)
        if not isinstance(got, dict):
            fail(f"interactions_fold: {key} must be an object: {got!r}")
        wrong = {name: got.get(name) for name, value in values.items() if got.get(name) != value}
        if wrong:
            fail(f"interactions_fold: {key} must have {values}: {wrong} differ ({got})")
    moved = fold.get("rules_moved_up")
    if not isinstance(moved, (int, float)) or moved < 40:
        fail(f"interactions_fold: folding must move the Style rules heading up by at least 40 px: {moved!r}")
    log = fold.get("log") or []
    if any(re.search(r"\bfold\b", str(entry.get("text", ""))) for entry in log):
        fail(f"interactions_fold: folding must send no console line: {log}")
    if fold.get("undo_steps_added") != 0:
        fail(f"interactions_fold: folding and opening must add no undo step: {fold.get('undo_steps_added')!r}")
    print(f"interactions_fold: open with '{count}', folded (body hidden, stored, what is under moved up, Style "
          "rules open), opened from the heading, empty after interactions off")
