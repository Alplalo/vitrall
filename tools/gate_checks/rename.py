"""The gate `rename`: objects renamed, or opened with a name of one's own, driven by `vitrall cmd`.

On trypsin: every text kept that names the object follows its new name, with the figure, the rules' count and the lines
drawn as they were; the names refused; the same structure open twice; a session that gives the names back; the styling
of a scene found again whatever it was called. On the docking: the poses go on under another name, and a kept pose is
known for what it is, not for what it is called."""
from __future__ import annotations

import re
from pathlib import Path

from .common import fail, read_png


def check(gates) -> None:
    import numpy as np

    def driver(vitrall, until):
        _run, cmd, refused, rules = gates.view_driver(vitrall)

        def expect(line: str, want: str) -> None:
            if (said := cmd(line)) != want:
                fail(f"rename: `{line}` said {said!r}, expected {want!r}")

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"rename: `png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def same(a, b, what: str) -> None:
            if (off := float(np.abs(a - b).mean())) > 0.5:
                fail(f"rename: {what}: the figure differs by {off:.2f}")

        def names() -> list[str]:
            return re.findall(r"(?:^|\), )(\S+) \(", cmd("objects"))

        def opened(*want: str) -> None:
            until(f"{', '.join(want)} open", lambda: names() == list(want), show=lambda: cmd("objects"))

        def saved(name: str) -> list[str]:
            m = re.fullmatch(rf"session save · {name}\.vitrall · \d+ lines · saved (.+)", cmd(f"session save {name}"))
            return Path(m.group(1)).read_text().splitlines() if m else fail(f"rename: `session save {name}` failed")

        def says(line: str, word: str, not_word: str) -> None:
            said = cmd(line)
            if word not in said or not_word in said:
                fail(f"rename: `{line}` said {said!r}: expected {word!r} in it, and not {not_word!r}")

        return cmd, refused, rules, expect, figure, same, names, opened, saved, says

    entries = gates.PDB_ENTRIES
    with gates.served_view([("tryp", entries / "3PTB.pdb"), ("cage", entries / "1L2Y.pdb")]) as (vitrall, until):
        cmd, refused, rules, expect, figure, same, names, opened, saved, says = driver(vitrall, until)
        opened("tryp")
        cmd("style licorice")
        cmd("color #ff00ff, object tryp and resn BEN")
        cmd("define pocket = byres within 5 of (object tryp and resn BEN)")
        cmd("surface object tryp and resn BEN")
        cmd("label object tryp and resi 57")
        cmd("distance object tryp and index 10, object tryp and resn BEN")
        cmd("zoom resn BEN")
        cmd("select object tryp and resi 57")
        count, plain = rules(), figure("plain")
        expect("rename tryp, wt", "rename · tryp → wt")
        if names() != ["wt"]:
            fail(f"rename: `objects` lists {names()}, expected wt alone")
        for line in ("rules", "selection", "measures", "surface"):
            says(line, "object wt and", "object tryp")
        if rules() != count:
            fail(f"rename: {rules()} rules; there were {count}")
        refused("undo", "nothing to undo")
        same(figure("renamed"), plain, "after `rename tryp, wt`")
        cmd("select object wt and resn BEN")  # the language knows the new name, and the old one no more
        says("selection", " 9 atoms", " 0 atoms")
        for line, words in (("rename tryp, x", "no object 'tryp' is open"), ("rename wt, wt", "'wt' is already open"),
                            ("rename wt, cage", "'cage' names a scene of the library"), ("rename wt, a b", "cannot name"),
                            ("rename wt, a(b", "cannot name"), ("rename wt, and", "cannot name"),
                            ("rename wt, x*", "cannot name"), ("object or = resn BEN", "cannot name"),
                            ("rename wt", "name"), ("add tryp as wt", "'wt' is already open"),
                            ("add tryp as cage", "'cage' names a scene of the library")):
            refused(line, words)
        if names() != ["wt"]:
            fail("rename: a refused line changed the objects")

        # The same structure twice, and a copy made and renamed: each is written with its own name.
        expect("add tryp as ref", "adding tryp as ref")
        opened("wt", "ref")
        cmd("object lig = object wt and resn BEN")
        opened("wt", "ref", "lig")
        expect("rename lig, ben", "rename · lig → ben")
        cmd("color #00ffff, object ref and resn BEN")
        cmd("object ref off")
        cmd("pick none")
        count, kept = rules(), figure("kept")
        lines = saved("names1")
        wanted = ["open tryp as wt", "add tryp as ref", "object ben = object wt and resn BEN", "object ref off"]
        if [line for line in lines if line in wanted] != wanted or any(line.startswith("rename") for line in lines):
            fail("rename: the session does not hold, in order, " + " · ".join(wanted) + ":\n" + "\n".join(lines))
        if any("object tryp" in line for line in lines):
            fail("rename: the session still says `object tryp`:\n" + "\n".join(lines))
        expect("open cage as c", "opening cage as c")
        opened("c")
        if not cmd("session open names1").startswith("session open · names1 · "):
            fail("rename: `session open names1` failed")
        opened("wt", "ref", "ben")
        if rules() != count:
            fail(f"rename: {rules()} rules after `session open names1`; there were {count}")
        cmd("pick none")
        same(figure("reopened"), kept, "after `session open names1`")

        # The styling of a scene is its entry's: found again under another name, and its own name can be taken back.
        cmd("open tryp")  # the session was a scene of its own
        opened("wt", "ref", "ben")
        cmd("close ben")
        opened("wt", "ref")
        cmd("close ref")
        opened("wt")
        cmd("reset")  # the copy made its rule one of index ranges in the file: the text again, for this object alone
        cmd("color #ff00ff, object wt and resn BEN")
        cmd("open cage as cage")  # it was left as c
        opened("cage")
        cmd("open tryp as back")
        opened("back")
        says("rules", "object back and resn BEN", "object wt")
        expect("rename back, tryp", "rename · back → tryp")
        says("rules", "object tryp and resn BEN", "object back")

    fixtures = gates.ROOT / gates.POSE_FIXTURES
    docking = f"dock={fixtures / '3PTB_receptor.pdbqt'},{fixtures / 'benzamidine_vina_out.pdbqt'}"
    with gates.served_view([("tryp", entries / "3PTB.pdb")], ("--poses", docking)) as (vitrall, until):
        cmd, refused, rules, expect, figure, same, names, opened, saved, says = driver(vitrall, until)
        opened("tryp")
        cmd("open dock")
        opened("dock")
        expect("rename dock, d", "rename · dock → d")
        cmd("color #ff00ff, object d and ligand")
        cmd("pose 3")
        until("pose 3 shown", lambda: "pose 3 /" in cmd("objects"), show=lambda: cmd("objects"))
        if names() != ["d"]:
            fail(f"rename: after `pose 3` `objects` lists {names()}, expected d alone")
        says("rules", "object d and ligand", "object dock")
        said = cmd("pose add 2 as best")
        if "best" not in said or "dock-2" in said:
            fail(f"rename: `pose add 2 as best` said {said!r}")
        opened("d", "best")
        expect("rename best, first", "rename · best → first")
        refused("pose add 2", "pose 2 is already in the view as first")
        cmd("pose add 4")
        opened("d", "first", "d-4")
        objects, count, kept = cmd("objects"), rules(), figure("poses")
        lines = saved("names2")
        adds = [line for line in lines if line.startswith(("open", "pose add"))]
        if len(adds) != 3 or adds[0] != "open dock as d" or not re.fullmatch(r"pose add 2 #[0-9a-f]{6} as first", adds[1]) \
                or not re.fullmatch(r"pose add 4 #[0-9a-f]{6}", adds[2]):
            fail(f"rename: the docking's session opens with {adds}")
        cmd("open tryp")
        opened("tryp")
        cmd("session open names2")
        until("the docking back", lambda: cmd("objects") == objects, show=lambda: cmd("objects"))
        if rules() != count:
            fail(f"rename: {rules()} rules after `session open names2`; there were {count}")
        same(figure("poses-back"), kept, "after `session open names2`")
    print("rename: texts, refusals, two of one structure, sessions, stylings and poses under names of one's own")
