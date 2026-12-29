"""Report key: cartoon. The Trp-cage (scene cage) drawn as cartoon: every residue gets the ribbon, a click on the
ribbon picks the CA of the residue under the cursor, and a selection lights the ribbon (amber band in the view,
nothing amber in the export), checked here with numpy on the crops the check posts."""
from __future__ import annotations

from .common import fail
from .light import _amber, _pixels

NEEDS: frozenset[str] = frozenset()


def check(report: dict, flags: frozenset[str]) -> None:
    cartoon = report.get("cartoon")
    if not isinstance(cartoon, dict):
        fail(f"no cartoon in the report: {cartoon!r}")
    residues, drawn = int(cartoon.get("residues") or 0), int(cartoon.get("drawn") or 0)
    if residues < 15 or drawn < residues - 1:
        fail(f"cartoon: {drawn} of {residues} protein residues drawn as cartoon in the cage; expected all")
    if cartoon.get("hidden_atoms") != cartoon.get("residue_atoms"):
        fail(f"cartoon: {cartoon.get('hidden_atoms')} of the cartoon residues' {cartoon.get('residue_atoms')} atoms "
             f"hidden; expected all of them")

    clicks = cartoon.get("clicks") or []
    if len(clicks) < 4:
        fail(f"cartoon: {len(clicks)} clicks on the ribbon, expected at least 4")
    good = 0
    for click in clicks:
        name, residue, expected = click.get("name"), click.get("residue"), click.get("expected")
        if name is None:
            fail(f"cartoon: a click on the ribbon over residue {expected} picked nothing: {click}")
        try:
            near = abs(int(residue) - int(expected)) <= 1
        except (TypeError, ValueError):
            near = False
        good += name == "CA" and near
    if good < len(clicks) - 1:
        fail(f"cartoon: {good} of {len(clicks)} clicks on the ribbon picked the CA of the residue under the cursor "
             f"(±1): {clicks}")

    light = cartoon.get("light") or {}
    if not light.get("atoms"):
        fail(f"cartoon: the selection {light.get('selection')!r} selected no atoms")
    size = int(light.get("size") or 0)
    marks, plain, export = (_pixels(light[k], size) for k in ("marks", "plain", "export"))
    n_lit, n_unlit, n_exported = (int(_amber(x).sum()) for x in (marks, plain, export))
    if n_lit < 40:
        fail(f"cartoon: only {n_lit} amber pixels around the selected ribbon with marks on")
    if n_lit < 5 * (n_unlit + 1):
        fail(f"cartoon: {n_lit} amber pixels with marks on against {n_unlit} without: the ribbon is not lit")
    if n_exported > n_unlit + 5:
        fail(f"cartoon: the export has {n_exported} amber pixels against {n_unlit} unlit: a figure never shows the light")
    print(f"cartoon: {drawn}/{residues} residues as ribbon; {good}/{len(clicks)} clicks picked the CA under the "
          f"cursor; selection light {n_lit} amber pixels (unlit {n_unlit}, export {n_exported})")
