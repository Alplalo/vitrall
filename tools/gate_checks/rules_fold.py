"""Report key: rules_fold. The Item tab's Style rules section folds away, as the user asked: with many rules
the list grows long and one may want it out of the way. Driven on the membrane after every other step of the check, as
a person would: three rules typed in the console (`color red, ligand`, `draw licorice, ligand`, `opacity 50, protein,
cartoon`) show the section open, its fold button `#rules-fold` (aria-expanded "true", titled "Hide the style rules")
and the count `#rules-count` "3 rules" in the heading; a click on the button folds it: the body `#style-rules-body`
(the base row, the rules, the clipping row) hidden, aria-expanded "false", titled "Show the style rules", the count
still "3 rules", the section at least 40 px shorter, and the choice stored in the browser
(localStorage "vitrall.rules-fold" = "folded"); a fourth rule typed while folded (`color blue, ligand`) leaves it folded
and the count reads "4 rules"; a click on the heading's text opens it again (stored "open"); after Reset styles the
count is empty, and with one rule (`color red, ligand`) it reads "1 rule". Folding is not a command: no console line,
no undo step, nothing in the session."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()


def _state(fold, what: str) -> dict:
    if not isinstance(fold, dict):
        fail(f"rules_fold: {what} must be an object: {fold!r}")
    return fold


def check(report: dict, flags: frozenset[str]) -> None:
    fold = report.get("rules_fold")
    if not isinstance(fold, dict):
        fail(f"no rules_fold in the report: {fold!r}")
    want = {
        "start": {"expanded": "true", "body_shown": True, "count": "3 rules", "title": "Hide the style rules"},
        "folded": {"expanded": "false", "body_shown": False, "count": "3 rules", "title": "Show the style rules",
                   "stored": "folded"},
        "added_folded": {"expanded": "false", "body_shown": False, "count": "4 rules"},
        "heading_click": {"expanded": "true", "body_shown": True, "count": "4 rules", "title": "Hide the style rules",
                          "stored": "open"},
        "after_reset": {"count": ""},
        "one_rule": {"count": "1 rule"},
    }
    for key, values in want.items():
        got = _state(fold.get(key), key)
        wrong = {name: got.get(name) for name, value in values.items() if got.get(name) != value}
        if wrong:
            fail(f"rules_fold: {key} must have {values}: {wrong} differ ({got})")
    moved = fold.get("moved_up")
    if not isinstance(moved, (int, float)) or moved < 40:
        fail(f"rules_fold: folding three rules must make the section at least 40 px shorter: {moved!r}")
    log = fold.get("log") or []
    if any("fold" in str(entry.get("text", "")) for entry in log):
        fail(f"rules_fold: folding must send no console line: {log}")
    if fold.get("undo_steps_added") != 0:
        fail(f"rules_fold: folding and opening must add no undo step: {fold.get('undo_steps_added')!r}")
    print("rules_fold: open with its count, folded (body hidden, stored, the sections below moved up), a rule added "
          "while folded, opened from the heading, counts after Reset styles and with one rule")
