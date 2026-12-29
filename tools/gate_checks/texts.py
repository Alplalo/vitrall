"""Report key: texts (stale text, numbers, console scroll). In the vitrall skin, on the scene the check has
open (the membrane): after `select protein` then `pick none`, after `select protein` then `open cage`, and once the
first scene is open again, the selection field is empty and its result line is empty or reads exactly `nothing
selected` (once the first scene is open again, it may instead show the selection that scene was left with, `protein`,
and its count); no number shown in the quick chips, in the result line after `select water` or in the objects list is
written with a thousands separator (',', '.', U+00A0 or U+202F followed by exactly three digits); and with the
console open and at least 40 lines logged, once `png texts-check 64 64` has its final answer, the log is
scrolled to its end (scrollTop + clientHeight >= scrollHeight - 1)."""
from __future__ import annotations

import re

from .common import fail
from .page import fail_if_any

NEEDS: frozenset[str] = frozenset()

SKIN = "vitrall"
NOTHING = "nothing selected"
SEPARATED = re.compile("\\d[,.\u00a0\u202f]\\d{3}(?!\\d)")
MIN_LINES = 40


def _field(where: str, measure, problems: list[str]) -> None:
    """The field empty and the result line empty or `nothing selected`, after `where`."""
    if not isinstance(measure, dict):
        problems.append(f"{where}: not measured ({measure!r})")
        return
    field, result = measure.get("field"), measure.get("result")
    scene = measure.get("scene")
    if field is None:
        problems.append(f"{where} (on {scene}): no #select-input on the page")
    elif field != "":
        problems.append(f"{where} (on {scene}): #select-input still reads {field!r}; it must be empty "
                        f"(#select-result reads {result!r})")
    if result is None:
        problems.append(f"{where} (on {scene}): no #select-result on the page")
    elif result not in ("", NOTHING):
        problems.append(f"{where} (on {scene}): #select-result reads {result!r}; it must be empty or read {NOTHING!r}")


def check(report: dict, flags: frozenset[str]) -> None:
    texts = report.get("texts")
    if not isinstance(texts, dict):
        fail(f"no texts in the report: {texts!r}")
    where = f"{texts.get('skin', SKIN)} skin, {texts.get('scene')}"
    problems: list[str] = []
    _field(f"{where}: after `select protein` then `pick none`", texts.get("after_pick_none"), problems)
    other = texts.get("other_scene")
    if other is None:
        problems.append(f"{where}: no other scene was opened (the server lists no other structure)")
    else:
        _field(f"{where}: after `select protein` then `open {other}`", texts.get("after_open"), problems)
        back = texts.get("after_back")
        # A scene opened again brings back the selection it was left with: `protein`, with its count.
        restored = isinstance(back, dict) and back.get("field") == "protein" and back.get("result") not in (
            None, "", NOTHING)
        if not restored:
            _field(f"{where}: after `select protein`, `open {other}`, then `open {texts.get('scene')}` again",
                   back, problems)

    numbers = texts.get("numbers") or {}
    sources = [("the quick chip", t) for t in numbers.get("chips") or []]
    sources += [("#select-result after `select water`", numbers.get("select_water"))]
    sources += [("the objects list's row", t) for t in numbers.get("objects") or []]
    if not numbers.get("chips"):
        problems.append(f"{where}: no quick chips were found in #quick-panel")
    for source, text in sources:
        if not isinstance(text, str):
            problems.append(f"{where}: {source}: no text ({text!r})")
            continue
        found = SEPARATED.findall(text)
        if found:
            problems.append(f"{where}: {source} {text!r} writes a number with a thousands separator "
                            f"({', '.join(repr(f) for f in found)})")

    scroll = texts.get("console")
    if not isinstance(scroll, dict):
        problems.append(f"{where}: the console's scroll was not measured ({scroll!r}): no #console-log or #console-toggle")
    else:
        top, client, height = scroll.get("scroll_top"), scroll.get("client_height"), scroll.get("scroll_height")
        lines, answer = scroll.get("lines"), scroll.get("answer")
        if not all(isinstance(v, (int, float)) for v in (top, client, height)):
            problems.append(f"{where}: the console's scroll measures {top!r}, {client!r}, {height!r}")
        elif top + client < height - 1:
            problems.append(f"{where}, console open, {lines} lines logged: after `{scroll.get('line')}` answered "
                            f"{answer!r}, #console-log shows down to {top + client} of {height} px "
                            f"(scrollTop {top} + clientHeight {client} < scrollHeight {height} - 1): "
                            f"the final answer is out of view")
        if isinstance(lines, int) and lines < MIN_LINES:
            problems.append(f"{where}: only {lines} lines were logged before `{scroll.get('line')}`; "
                            f"at least {MIN_LINES} are needed")
        if not isinstance(answer, str) or answer.endswith("saving…"):
            problems.append(f"{where}: `{scroll.get('line')}` has no final answer: {answer!r}")
    fail_if_any("texts", problems)
