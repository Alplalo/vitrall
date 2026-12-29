"""The checks of `vitrall check`'s report, one module per feature.

Each module documents the report keys it owns, declares NEEDS (the gpu gate's flags it requires: "trajectory",
"poses") and defines check(report, flags), which raises GateFailure. The gates recompute what each key claims with
their own code (fixtures.py), never by calling the view's code. To add a feature's check: write its module and
append it to MODULES (the only shared line). The view's side of each key lives in web/src/check/.
"""
from __future__ import annotations

from . import (bar, bar_layout, basics, cartoon, chips, clipped, console, edges, file_drop, fit, inspector_layout,
               interactions_fold, kit, labels, light, motion, named_sets, objects, objects_trajectory, opacity_panel,
               opening, picks, poses, rule_rows, rules_fold, selections, skin_regions, styles, texts, trajectory)

MODULES = [basics, trajectory, labels, picks, selections, styles, console, poses, objects, objects_trajectory, chips,
           bar, fit, texts, bar_layout, inspector_layout, clipped, kit, skin_regions, light, cartoon, motion, edges,
           named_sets, rule_rows, file_drop, opening, opacity_panel, rules_fold,
           interactions_fold]


def check_report(report: dict, flags: frozenset[str], pending: frozenset[str] = frozenset()) -> list[str]:
    """Run every module whose NEEDS the flags cover, in order; return the names of those run. A module named in
    pending (a feature still to come) runs too, but its failure is printed, not raised."""
    from .common import GateFailure

    ran = []
    for module in MODULES:
        if module.NEEDS <= flags:
            name = module.__name__.rsplit(".", 1)[-1]
            try:
                module.check(report, flags)
            except GateFailure as e:
                if name not in pending:
                    raise
                print(f"report check {name} (pending, not required yet): {e}", flush=True)
            ran.append(name)
    return ran
