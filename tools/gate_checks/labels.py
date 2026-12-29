"""Report key: labels. The view names atoms as the readers do: the first, middle and last atom of each scene."""
from __future__ import annotations

from .common import fail
from .fixtures import benzene_elements, dock_structure, membrane, three_labels

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    from vitrall import elements as table

    labels = report.get("labels") or {}
    z = benzene_elements()
    k = len(z)
    want = {"membrane": three_labels(membrane()),
            "benzene": [f"MOL 1 · {table.SYMBOLS[z[i]]}{i + 1}" for i in (0, k // 2, k - 1)]}
    if "trajectory" in flags:
        want["membrane_md"] = want["membrane"]
    if "poses" in flags:
        want["dock"] = three_labels(dock_structure(0))
    for scene_name, expected_labels in want.items():
        if labels.get(scene_name) != expected_labels:
            fail(f"the view labels {scene_name}'s first, middle and last atoms {labels.get(scene_name)}, "
                 f"expected {expected_labels}")
