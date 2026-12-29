"""The gate `move`: atoms moved to an object of their own (`object NAME = SEL, move`), driven by `vitrall cmd`.

On trypsin: nothing seen changes as its ligand moves, every thing that held those atoms holds them still, and the cell
stays; its waters moved and closed are gone, in the view and in the session saved. On the docking and the trajectory:
their own atoms are refused, and what moved beside a docking keeps its colour as the poses change."""
from __future__ import annotations

import contextlib
import re
import shutil
import tempfile
from pathlib import Path

from .common import fail, read_png


def check(gates) -> None:
    import numpy as np

    def driver(vitrall, until):
        _run, cmd, refused, rules = gates.view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"move: `png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def off(a, b) -> float:
            return float(np.abs(a - b).mean())

        def atoms() -> dict[str, int]:
            return {name: int(n.replace(",", "")) for name, n in
                    re.findall(r"(?:^|\), )(\S+) \(\w+, ([\d,.]+) atoms", cmd("objects"))}

        def opened(*want: str) -> None:
            until(f"{', '.join(want)} open", lambda: list(atoms()) == list(want), show=lambda: cmd("objects"))

        def selected(text: str) -> int:
            m = re.match(r"select · ([\d,.]+) atoms", said := cmd(f"select {text}"))
            return int(re.sub(r"\D", "", m.group(1))) if m else fail(f"move: `select {text}` said {said!r}")

        def moved(line: str, n: int, source: str) -> None:
            name = line.split()[1]
            if (said := cmd(line)) != f"object {name} · {n} atoms moved from {source}":
                fail(f"move: `{line}` said {said!r}, expected 'object {name} · {n} atoms moved from {source}'")

        def saved(name: str) -> list[str]:
            m = re.fullmatch(rf"session save · {name}\.vitrall · \d+ lines · saved (.+)", cmd(f"session save {name}"))
            return Path(m.group(1)).read_text().splitlines() if m else fail(f"move: `session save {name}` failed")

        return cmd, refused, rules, figure, off, atoms, opened, selected, moved, saved

    def magenta(image) -> int:
        return int(((image[:, :, 0] > 150) & (image[:, :, 2] > 150) & (image[:, :, 1] < 110)).sum())

    entries = gates.PDB_ENTRIES
    with gates.served_view([("tryp", entries / "3PTB.pdb"), ("cage", entries / "1L2Y.pdb")]) as (vitrall, until):
        cmd, refused, rules, figure, off, atoms, opened, selected, moved, saved = driver(vitrall, until)
        opened("tryp")
        cmd("scheme element")  # not by secondary structure, whose helices are pink too
        cmd("style licorice")
        cmd("show cartoon, protein")
        cmd("color #ff00ff, object tryp and resn BEN")
        cmd("label object tryp and resi 57")
        cmd("distance object tryp and index 10, object tryp and resn BEN")
        cmd("box on")
        whole, water = atoms()["tryp"], selected("water")
        cmd("zoom resn BEN")
        cmd("define pocket = byres within 5 of (object tryp and resn BEN)")
        pocket = selected("pocket")
        cmd("select object tryp and resn BEN")
        count, measured, cell = rules(), cmd("measures").split(" · ")[1], cmd("box")
        plain = figure("plain")
        moved("object lig = object tryp and resn BEN, move", 9, "tryp")
        if atoms() != {"tryp": whole - 9, "lig": 9}:
            fail(f"move: `objects` says {cmd('objects')!r}, expected tryp with {whole - 9} atoms and lig with 9")
        if (d := off(figure("moved"), plain)) > 0.3:
            fail(f"move: the figure differs by {d:.2f} after the move")
        if rules() != count or cmd("measures").split(" · ")[1] != measured or cmd("box") != cell:
            fail(f"move: the rules, the distance or the cell changed: {rules()} rules, {cmd('measures')}, {cmd('box')}")
        if " 9 atoms" not in cmd("selection"):
            fail(f"move: `selection` says {cmd('selection')!r}, expected the 9 atoms it held")
        refused("undo", "nothing to undo")
        if "object tryp lig and resn BEN" not in cmd("rules"):
            fail(f"move: `rules` says {cmd('rules')!r}, expected 'object tryp lig and resn BEN' in it")
        if selected("resn BEN") != 9 or selected("object lig") != 9 or selected("pocket") != pocket:
            fail("move: `resn BEN` or `object lig` does not select its 9 atoms, or the set does not hold its own")
        refused("object all = object lig, move", "nothing would be left of 'lig'")
        refused("object lig = water, move", "'lig' is already open")
        cmd("object lig off")
        if magenta(figure("without")) > 50:
            fail("move: with lig hidden its atoms are still drawn")
        cmd("object lig on")

        # Waters taken away: moved, and closed; then the calcium, under the same name.
        moved("object w = water, move", water, "tryp")
        cmd("close w")
        opened("tryp", "lig")
        moved("object w = resn CA and elem Ca, move", 1, "tryp")
        cmd("close w")
        opened("tryp", "lig")
        if selected("water") != 0 or selected("elem Ca") != 0:
            fail("move: the waters or the calcium are still there once their object is closed")
        cmd("pick none")
        listed, count, kept = cmd("objects"), rules(), figure("kept")
        lines = saved("move1")
        order = [line for line in lines if re.match(r"(open|add|close)\b|object \S+ =", line)]
        want = [r"open tryp", r"object lig = .+, move", r"object w = water, move", r"close w", r"object w = .+, move",
                r"close w"]
        if len(order) != len(want) or not all(re.fullmatch(w, line) for w, line in zip(want, order)):
            fail("move: the session makes its objects with " + " · ".join(order))
        cmd("open cage")
        opened("cage")
        if not cmd("session open move1").startswith("session open · move1 · "):
            fail("move: `session open move1` failed")
        until("trypsin back", lambda: cmd("objects") == listed, show=lambda: cmd("objects"))
        if rules() != count or cmd("measures").split(" · ")[1] != measured or selected("water") != 0:
            fail("move: after `session open move1` the rules, the distance or the waters differ")
        cmd("pick none")
        if (d := off(figure("reopened"), kept)) > 0.5:
            fail(f"move: after `session open move1` the figure differs by {d:.2f}")

    # Beside a docking: its atoms are refused; what moved keeps its colour as the poses change.
    fixtures = gates.ROOT / gates.POSE_FIXTURES
    docking = f"dock={fixtures / '3PTB_receptor.pdbqt'},{fixtures / 'benzamidine_vina_out.pdbqt'}"
    with gates.served_view([("tryp", entries / "3PTB.pdb")], ("--poses", docking)) as (vitrall, until):
        cmd, refused, rules, figure, off, atoms, opened, selected, moved, saved = driver(vitrall, until)
        opened("tryp")
        cmd("open dock")
        opened("dock")
        refused("object p = object dock and ligand, move", "the next pose would bring its atoms back")
        cmd("add tryp")
        opened("dock", "tryp")
        cmd("color #ff00ff, object tryp and resn BEN")
        moved("object lig = object tryp and resn BEN, move", 9, "tryp")
        cmd("pose 3")
        until("pose 3 shown", lambda: "pose 3 /" in cmd("objects"), show=lambda: cmd("objects"))
        for name in ("dock", "tryp"):
            cmd(f"object {name} off")
        cmd("zoom object lig")
        if (n := magenta(figure("lig-alone"))) < 500:
            fail(f"move: after a pose change lig shows {n} magenta pixels: it lost its colour")

    folder = Path(tempfile.mkdtemp(prefix="vitrall-move-"))
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        trajectory, _base = gates.synthetic_trajectory(folder)
        vitrall, until = cleanup.enter_context(gates.served_view(
            [("cage", entries / "1L2Y.pdb")], ("--trajectory", f"md={gates.TOPOLOGY},{trajectory}")))
        cmd, refused, *_ = driver(vitrall, until)
        until("the first scene open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("open md")
        until("the trajectory open", lambda: "frame 1 /" in cmd("objects"), show=lambda: cmd("objects"), seconds=300)
        refused("object p = protein, move", "the next frame would bring its atoms back")
    print("move: trypsin's ligand moved as it was drawn, its waters taken away and saved so, a docking's and a "
          "trajectory's atoms refused")
