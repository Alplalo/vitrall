"""Report keys: styles, styles_next. The view drew the docking with the style rules applied in order, as the gate
resolves them atom by atom on the receptor and the pose shown: on the first pose, and again on the next pose (the
rules evaluated anew)."""
from __future__ import annotations

from .common import fail
from .fixtures import dock_structure, drawn_radii, expected_selections, label, within

NEEDS = frozenset({"poses"})

# The rules the check applies through the panel, in order: (kind, value, selection).
STYLE_RULES = [
    ("show", False, "not (byres within 6 of resn UNL)"),
    ("representation", "ballstick", "resn UNL"),
    ("color", [240, 150, 44], "resn UNL and elem C"),
    ("color", [51, 102, 255], "chain A and resi 189"),
    ("show", True, "chain A and resi 57"),
    ("representation", "spacefill", "resn UNL and elem N"),
]
STYLE_SELECTIONS = {
    "not (byres within 6 of resn UNL)": lambda v: ~v["byres"](within(v["pos"], v["resn"] == "UNL", 6.0)),
    "resn UNL": lambda v: v["resn"] == "UNL",
    "resn UNL and elem C": lambda v: (v["resn"] == "UNL") & (v["sym"] == "C"),
    "chain A and resi 189": lambda v: (v["chain"] == "A") & (v["resi"] == 189),
    "chain A and resi 57": lambda v: (v["chain"] == "A") & (v["resi"] == 57),
    "resn UNL and elem N": lambda v: (v["resn"] == "UNL") & (v["sym"] == "N"),
}
SPHERE = {"spacefill": 1.0, "ballstick": 0.28}
STICK = {"spacefill": 0.0, "ballstick": 0.16, "licorice": 0.24}


def check_styles(styles: dict, pose: int | None, rule_list=None, selections=None, need_hidden: bool = True) -> None:
    """pose None: any pose but 0, the one the check moved to."""
    import numpy as np
    from vitrall import elements as table

    rule_list = STYLE_RULES if rule_list is None else rule_list
    selections = STYLE_SELECTIONS if selections is None else selections
    if not isinstance(styles, dict) or styles.get("scene") != "dock" or not isinstance(styles.get("pose"), int):
        fail(f"the check reported no styles for dock: {str(styles)[:200]}")
    if pose is not None and styles["pose"] != pose or pose is None and not 1 <= styles["pose"] <= 8:
        fail(f"the styles were reported on pose {styles['pose']}, expected {pose if pose is not None else '1 to 8'}")
    structure = dock_structure(styles["pose"])
    want_rules = [[k, v, t] for k, v, t in rule_list]
    if styles.get("rules") != want_rules:
        fail(f"the check applied the rules {styles.get('rules')}, expected {want_rules}")
    base = styles["base"]
    n = structure.atom_count
    for key in ("radii", "sticks", "rgb", "base_rgb"):
        if not isinstance(styles.get(key), list) or len(styles[key]) != n:
            fail(f"styles.{key} is not a list of {n} values")
    visible = drawn_radii(structure, base) > 0
    rep = np.full(n, base["representation"], dtype=object)
    rgb = np.asarray(styles["base_rgb"], dtype=np.int64)
    masks = expected_selections(structure, selections)
    for kind, value, text in rule_list:
        m = masks[text]
        if kind == "show":
            visible[m] = value
        elif kind == "representation":
            rep[m] = value
        else:
            rgb[m] = value[0] | (value[1] << 8) | (value[2] << 16)
    vdw = table.VDW_RADII[structure.elements].astype(np.float64)
    radius = np.array([vdw[i] * SPHERE[r] if r != "licorice" else 0.24 for i, r in enumerate(rep)])
    radius = np.where(visible, radius, 0.0)
    stick = np.where(visible, np.array([STICK[r] for r in rep]), 0.0)
    got_r, got_s = np.asarray(styles["radii"], dtype=np.float64), np.asarray(styles["sticks"], dtype=np.float64)
    for what, got, want, tol in (("radius", got_r, radius, 1e-4), ("stick", got_s, stick, 1e-6)):
        bad = np.flatnonzero(np.abs(got - want) > tol)
        if bad.size:
            i = int(bad[0])
            fail(f"dock pose {styles['pose']}: {bad.size} atoms have the wrong {what}; first {i} "
                 f"({label(structure, i)}): {got[i]} vs {want[i]}")
    bad = np.flatnonzero(np.asarray(styles["rgb"], dtype=np.int64) != rgb)
    if bad.size:
        i = int(bad[0])
        fail(f"dock pose {styles['pose']}: {bad.size} atoms have the wrong colour; first {i} ({label(structure, i)}): "
             f"{styles['rgb'][i]:#08x} vs {int(rgb[i]):#08x}")
    if need_hidden and (not visible.any() or visible.all()):
        fail("dock: the rules left every atom visible or none; the check must hide part of the receptor")


def check(report: dict, flags: frozenset[str]) -> None:
    check_styles(report.get("styles"), 0)
    check_styles(report.get("styles_next"), None)
