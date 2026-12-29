"""Report key: file_drop. A file dropped on the window, driven with synthetic drags: a drag of files shows the veil,
which goes when the drag leaves; a drag of text shows none and is left alone; a small PDB dropped joins what is shown
as an object of its own, by a command the console shows, the camera staying; a file the server refuses changes nothing
and says why on the status line."""
from __future__ import annotations

from .common import fail

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    drop = report.get("file_drop")
    if not isinstance(drop, dict):
        fail(f"no file_drop in the report: {drop!r}")
    before, after = drop.get("objects_before"), drop.get("objects_after")
    if not isinstance(before, list) or not before:
        fail(f"file_drop: the step needs something shown before the drop: {before!r}")
    if drop.get("veil_files") != f"Drop to add beside {before[0]}":
        fail(f"file_drop: the veil over a drag of files must say where they go: {drop.get('veil_files')!r}")
    for key, what in (("veil_after_leave", "the veil stays after the drag left the window"),
                      ("veil_text", "a drag of text shows the veil"),
                      ("prevented_text", "a drag of text is taken from the page")):
        if drop.get(key) is not False:
            fail(f"file_drop: {what} ({key}: {drop.get(key)!r})")
    if after != [*before, "dropped"]:
        fail(f"file_drop: dropped.pdb must join {before} as 'dropped': {after!r}")
    if f" atoms in {len(before) + 1} objects" not in str(drop.get("status")):
        fail(f"file_drop: the status after the drop: {drop.get('status')!r}")
    if drop.get("camera_kept") is not True:
        fail("file_drop: the camera moved, with the atoms dropped in the middle of what was shown")
    if "notes.txt" not in str(drop.get("refused")) or "vitrall-drop-" in str(drop.get("refused")):
        fail(f"file_drop: the refusal of notes.txt on the status line: {drop.get('refused')!r}")
    if drop.get("objects_refused") != after:
        fail(f"file_drop: a refused drop changed the objects: {after} then {drop.get('objects_refused')!r}")
    log = drop.get("log") or []
    if not any(entry.get("text") == "> add dropped" and entry.get("panel") for entry in log):
        fail(f"file_drop: the console log has no panel line '> add dropped': {log}")
