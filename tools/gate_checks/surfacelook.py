"""Gate surfacelook: how the molecular surface looks, in the real view driven by `vitrall cmd` on trypsin
(one chain) at 960×720. A surface drawn is coloured by chain by default (`surface color chain`: each polymer chain's
colour, lightened), nearly one colour on one chain: the colour spread over its pixels (the summed standard deviation
of r, g, b each divided by r + g + b) under 0.12, where the per-atom colouring measured 0.43 on main before SF1.
`surface` alone answers as ever (no colouring named) and `surface color chain` answers `surface · color chain`.
`surface color atoms` gives the atoms' colours, blended between neighbouring atoms: under 2% of the neighbouring
pixel pairs on the surface jump by more than 0.08 in that chromaticity (5.4% on main before SF1, the hard per-atom
patches); `surface` alone then ends ` · color atoms`. The chain colouring follows colour rules on the surface's
atoms (a red rule on the protein reddens it), and a session saved in the atoms colouring opens in it. `focus` colours
on the atoms only: its colour rules name the part atoms, so they leave the surface's colouring alone."""
from __future__ import annotations

from pathlib import Path

from .common import fail, read_png

SPREAD_MAX = 0.12
JUMP = 0.08
JUMPS_MAX = 0.02


def _measure(image, plain):
    import numpy as np

    rgb = image[:, :, :3].astype(float)
    surface = np.abs(rgb - plain[:, :, :3].astype(float)).sum(-1) > 60
    chroma = rgb / (rgb.sum(-1, keepdims=True) + 1e-6)
    dx = np.abs(chroma[:, 1:] - chroma[:, :-1]).sum(-1)
    dy = np.abs(chroma[1:] - chroma[:-1]).sum(-1)
    across = surface[:, 1:] & surface[:, :-1]
    down = surface[1:] & surface[:-1]
    pairs = int(across.sum() + down.sum())
    jumps = float(((dx[across] > JUMP).sum() + (dy[down] > JUMP).sum()) / max(pairs, 1))
    spread = float(chroma[surface].std(0).sum()) if surface.any() else 0.0
    return jumps, spread, float(surface.mean()), surface, rgb


def check(gates) -> None:
    entries = gates.PDB_ENTRIES
    with gates.served_view([("tryp", entries / "3PTB.pdb")]) as (vitrall, until):
        _run, cmd, refused, _rules = gates.view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 960 720")
            if " · saved " not in said:
                fail(f"surfacelook: `png {name} 960 720` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style cartoon")
        plain = figure("plain")
        said = cmd("surface protein")
        if not said.startswith("surface · protein · ") or not said.endswith(" vertices"):
            fail(f"surfacelook: `surface protein` said {said!r}, expected 'surface · protein · N vertices'")
        if cmd("surface") != said:
            fail(f"surfacelook: `surface` alone said {cmd('surface')!r} under the default colouring, expected {said!r}")
        jumps, spread, share, surface, chain_rgb = _measure(figure("chain"), plain)
        if share < 0.1:
            fail(f"surfacelook: the surface covers {share:.1%} of the figure: none drawn")
        if spread > SPREAD_MAX:
            fail(f"surfacelook: the default surface's colour spread is {spread:.3f} (at most {SPREAD_MAX}): not one "
                 "colour on trypsin's one chain")
        if cmd("surface color chain") != "surface · color chain":
            fail(f"surfacelook: `surface color chain` said {cmd('surface color chain')!r}")

        if cmd("surface color atoms") != "surface · color atoms":
            fail("surfacelook: `surface color atoms` did not answer 'surface · color atoms'")
        if not cmd("surface").endswith(" · color atoms"):
            said = cmd("surface")
            fail(f"surfacelook: `surface` alone said {said!r} under atoms, expected ' · color atoms' at its end")
        jumps_atoms, spread_atoms, _share, _s, _rgb = _measure(figure("atoms"), plain)
        if spread_atoms < 2 * spread:
            fail(f"surfacelook: the atoms' colouring spreads {spread_atoms:.3f}, the chain's {spread:.3f}: "
                 "the atoms' colours are not on the surface")
        if jumps_atoms > JUMPS_MAX:
            fail(f"surfacelook: under `surface color atoms` {jumps_atoms:.2%} of neighbouring surface pixels jump in "
                 f"colour (at most {JUMPS_MAX:.0%}; 5.4% before SF1): the atoms' patches are not blended")

        cmd("surface color chain")
        cmd("color #d03030, protein")
        red = figure("red")[:, :, :3].astype(float)
        before, after = chain_rgb[surface].mean(0), red[surface].mean(0)
        if not after[0] - after[1] > before[0] - before[1] + 30:
            fail(f"surfacelook: a red rule on the protein did not redden the chain-coloured surface: mean "
                 f"{before.round()} → {after.round()}")
        cmd("remove 1")

        cmd("surface color atoms")
        said = cmd("session save surfacelook")
        if " · saved " not in said:
            fail(f"surfacelook: `session save surfacelook` said {said!r}")
        cmd("surface off")
        cmd("session open surfacelook")
        until("the session opened in the atoms colouring", lambda: cmd("surface").endswith(" · color atoms"),
              show=lambda: cmd("surface"))

        # focus colours the pocket's and the ligand's carbons on the atoms only: its colour rules name the
        # part atoms, so a surface keeps its colouring around the pocket.
        cmd("surface color chain")
        cmd("focus resn BEN")
        listed = [part for part in cmd("rules").split(" · ") if " colour " in f" {part} "]
        if len(listed) < 2 or any(" atoms colour " not in f" {part} " for part in listed):
            fail(f"surfacelook: focus's colour rules are {listed!r}: each should name the part atoms "
                 "('N atoms colour …'), so that they leave the surface alone")
    print(f"surfacelook: chain by default (spread {spread:.3f}, jumps {jumps:.2%}); atoms blended (spread "
          f"{spread_atoms:.3f}, jumps {jumps_atoms:.2%}); rules and sessions kept; focus colours the atoms only")
