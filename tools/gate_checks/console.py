"""Report key: console. The console ran the good commands, refused the bad ones at the right place without changing
anything, walked its history, and the rule list's remove button dropped the first rule (on the docking's second
pose)."""
from __future__ import annotations

from .common import fail
from .fixtures import dock_structure, expected_selections, within
from .styles import check_styles

NEEDS = frozenset({"poses"})

# The console's colour names (Vitrall's own values).
COLOR_NAMES = {
    "red": "#e0473c", "orange": "#f0962c", "yellow": "#e8c23c", "green": "#5bb85d", "cyan": "#3fbfcf",
    "blue": "#3366ff", "purple": "#8a5cd6", "magenta": "#d14fa8", "pink": "#f29bb8", "white": "#f4f2ec",
    "grey": "#9a9ea6", "black": "#26282c",
}
CONSOLE_GOOD = [
    "reset",
    "hide not (byres within 5 of resn UNL)",
    "draw ballstick, resn UNL",
    "color orange, resn UNL and elem C",
    "Color #3366FF, chain A and resi 189",
    "show chain A and resi 57",
    "remove 4",
    "zoom resn UNL",
    "select byres within 4 of resn UNL",
]
# Each bad command, with the position its error must name.
CONSOLE_BAD = {
    "hide": 4,
    "hide resn": 9,
    "colour red, all": 0,
    "color red resn UNL": 18,
    "color , resn UNL": 6,
    "draw sticks, all": 5,
    "remove 9": 7,
    "remove x": 7,
    "reset now": 6,
    "zoom (": 6,
    "select": 6,
}
CONSOLE_RULES = [
    ("show", False, "not (byres within 5 of resn UNL)"),
    ("representation", "ballstick", "resn UNL"),
    ("color", [240, 150, 44], "resn UNL and elem C"),
    ("show", True, "chain A and resi 57"),
]
CONSOLE_SELECTIONS = {
    "not (byres within 5 of resn UNL)": lambda v: ~v["byres"](within(v["pos"], v["resn"] == "UNL", 5.0)),
    "resn UNL": lambda v: v["resn"] == "UNL",
    "resn UNL and elem C": lambda v: (v["resn"] == "UNL") & (v["sym"] == "C"),
    "chain A and resi 57": lambda v: (v["chain"] == "A") & (v["resi"] == 57),
    "byres within 4 of resn UNL": lambda v: v["byres"](within(v["pos"], v["resn"] == "UNL", 4.0)),
}


def check(report: dict, flags: frozenset[str]) -> None:
    import re
    import numpy as np

    console = report.get("console")
    if not isinstance(console, dict) or not isinstance(console.get("pose"), int):
        fail(f"the check reported no console session: {str(console)[:200]}")
    pose = console["pose"]
    structure = dock_structure(pose)
    responses = console.get("responses") or {}
    for text in CONSOLE_GOOD:
        r = responses.get(text)
        if not isinstance(r, str) or not r or r.startswith("error"):
            fail(f"console: '{text}' answered {r!r}, expected it to run")
    for text, position in CONSOLE_BAD.items():
        r = responses.get(text)
        m = re.match(r"error at (\d+): \S", r or "")
        if not m or int(m.group(1)) != position:
            fail(f"console: {text!r} answered {r!r}, expected 'error at {position}: ...'")
    after = console.get("after_good") or {}
    check_styles({**after, "scene": "dock", "pose": pose}, pose, CONSOLE_RULES, CONSOLE_SELECTIONS)
    masks = expected_selections(structure, {"byres within 4 of resn UNL": CONSOLE_SELECTIONS["byres within 4 of resn UNL"],
                                            "resn UNL": CONSOLE_SELECTIONS["resn UNL"]})
    sel = masks["byres within 4 of resn UNL"]
    want_panel = {"text": "byres within 4 of resn UNL",
                  "result": f"{int(sel.sum())} atoms · {len(np.unique(structure.residue_index[sel]))} residues"}
    if after.get("panel") != want_panel:
        fail(f"console: after 'select', the panel showed {after.get('panel')}, expected {want_panel}")
    ligand = structure.positions[masks["resn UNL"]].astype(np.float64)
    centre = (ligand.min(axis=0) + ligand.max(axis=0)) / 2
    target = np.asarray(after.get("target", [np.nan] * 3), dtype=np.float64)
    if not np.linalg.norm(target - centre) < 1.5:
        fail(f"console: 'zoom resn UNL' left the camera at {target.tolist()}, expected by its middle, {centre.round(3).tolist()}")
    want_rules = [[k, v, t] for k, v, t in CONSOLE_RULES]
    if console.get("rules_after_bad") != want_rules:
        fail(f"console: the bad commands changed the rules to {console.get('rules_after_bad')}")
    if console.get("target_after_bad") != after.get("target"):
        fail(f"console: the bad commands moved the camera to {console.get('target_after_bad')}")
    entered = CONSOLE_GOOD + list(CONSOLE_BAD)
    want_history = [entered[-1], entered[-2], entered[-1]]
    if console.get("history") != want_history:
        fail(f"console: ArrowUp, ArrowUp, ArrowDown gave {console.get('history')}, expected {want_history}")
    final = console.get("after_remove") or {}
    check_styles({**final, "scene": "dock", "pose": pose}, pose, CONSOLE_RULES[1:], CONSOLE_SELECTIONS,
                 need_hidden=False)
