"""Report keys: selections, selection_panel, selection_zoom. The view evaluated each selection as the gate does
(membrane, and with poses the docking's receptor and first pose), refused the bad ones, answered in time, showed
the panel's line, and Zoom framed the ligand."""
from __future__ import annotations

from .common import fail
from .fixtures import dock_structure, expected_selections, isin, membrane, selection_digest, within

NEEDS: frozenset[str] = frozenset()

MEMBRANE_SELECTIONS = {
    "protein": lambda v: v["protein"],
    "water": lambda v: v["water"],
    "resn WAT and name O": lambda v: (v["resn"] == "WAT") & (v["names"] == "O"),
    "RESN WAT AND NAME O": lambda v: (v["resn"] == "WAT") & (v["names"] == "O"),
    "name CA and resi 1-100": lambda v: (v["names"] == "CA") & (v["resi"] >= 1) & (v["resi"] <= 100),
    "resi -5-3": lambda v: (v["resi"] >= -5) & (v["resi"] <= 3),
    "elem P": lambda v: v["sym"] == "P",
    "not water and not lipid": lambda v: ~v["water"] & ~v["lipid"],
    "resn MOL NDP": lambda v: isin(v["resn"], ["MOL", "NDP"]),
    "ligand or ion": lambda v: v["ligand"] | v["ion"],
    "byres (within 4 of resn MOL)": lambda v: v["byres"](within(v["pos"], v["resn"] == "MOL", 4.0)),
    "within 5 of resn NDP and not resn NDP": lambda v: within(v["pos"], v["resn"] == "NDP", 5.0) & (v["resn"] != "NDP"),
    "(resn PIMA or resn PIMD) and elem P": lambda v: isin(v["resn"], ["PIMA", "PIMD"]) & (v["sym"] == "P"),
    "index 0-9 or index 494760-494768": lambda v: (v["index"] <= 9) | (v["index"] >= 494760),
    "name C2*": lambda v: v["prefix"](v["names"], "C2"),
    "all": lambda v: v["index"] >= 0,
    "none": lambda v: v["index"] < 0,
    "within 3 of protein": lambda v: within(v["pos"], v["protein"], 3.0),
}
DOCK_SELECTIONS = {
    "resn UNL": lambda v: v["resn"] == "UNL",
    "byres within 4 of resn UNL": lambda v: v["byres"](within(v["pos"], v["resn"] == "UNL", 4.0)),
    "chain A and resi 189": lambda v: (v["chain"] == "A") & (v["resi"] == 189),
    "within 3.5 of (resn UNL and elem N)": lambda v: within(v["pos"], (v["resn"] == "UNL") & (v["sym"] == "N"), 3.5),
    "ligand": lambda v: v["ligand"],
    "elem n": lambda v: v["sym"] == "N",
    "not protein": lambda v: ~v["protein"],
}
BAD_SELECTIONS = ["", "resn", "within of protein", "within 5 protein", "(protein", "protein and", "foo",
                  "resi 1-x", "protein )"]


def check_selections(report: dict, structure, name: str, cases: dict) -> None:
    got = (report.get("selections") or {}).get(name)
    if not isinstance(got, dict):
        fail(f"the check reported no selections for {name}")
    want = expected_selections(structure, cases)
    for text, mask in want.items():
        item = got.get(text) or {}
        digest = selection_digest(mask)
        if item.get("error") or {k: item.get(k) for k in digest} != digest:
            fail(f"{name}: '{text}' gave {item}, expected {digest}")
        if not isinstance(item.get("ms"), (int, float)) or item["ms"] > 3000:
            fail(f"{name}: '{text}' took {item.get('ms')} ms")
    for text in BAD_SELECTIONS:
        item = got.get(text) or {}
        if not isinstance(item.get("error"), str) or not isinstance(item.get("position"), int) \
                or not 0 <= item["position"] <= len(text):
            fail(f"{name}: the bad selection {text!r} gave {item}, expected an error with a position in it")


def check(report: dict, flags: frozenset[str]) -> None:
    import numpy as np

    check_selections(report, membrane(), "membrane", MEMBRANE_SELECTIONS)
    panel = report.get("selection_panel") or {}
    if panel.get("text") != "resn WAT and name O" or panel.get("result") != "121731 atoms · 121731 residues":
        fail(f"the selection field reported {panel}, expected 'resn WAT and name O' -> "
             f"'121731 atoms · 121731 residues'")
    if "poses" in flags:
        both = dock_structure(0)
        check_selections(report, both, "dock", DOCK_SELECTIONS)
        zoom = report.get("selection_zoom") or {}
        ligand = both.positions[both.residue_names[both.residue_index] == "UNL"].astype(np.float64)
        centre = (ligand.min(axis=0) + ligand.max(axis=0)) / 2
        if zoom.get("text") != "resn UNL" or not np.linalg.norm(np.asarray(zoom.get("target", [np.nan] * 3)) - centre) < 1.5:
            fail(f"Zoom on 'resn UNL' left the camera at {zoom}, expected a target by its middle, {centre.round(3).tolist()}")
