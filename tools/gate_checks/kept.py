"""The gate `kept`: what was chosen stays chosen.

A rule, a set, the selection and the surface each keep a text and the atoms it chose. As a pose is shown, or an object is added or
closed, each keeps its very atoms wherever its words had come to name others too, and is read again where they named exactly those: a
pocket follows its ligand, a pose kept beside keeps its colours, and the picture of a pose is the same after going to another and
back. What `selection`, `sets`, `rules` and a session say, typed again, gives those atoms, or the answer says that it does not. A
set's name that a field would swallow is refused, and no set takes the name of a part."""
from __future__ import annotations

import re
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png
from .said import read

DATA = ROOT / "tests" / "data"
PDB, POSES = DATA / "pdb", DATA / "poses"
OTHERS = "its words name other atoms now"
POCKET = "byres within 3.5 of (object free and ligand) and object tryp and protein"


SMALL = """small
  made here

  3  2  0  0  0  0  0  0  0  0999 V2000
   -1.8000   14.4000   16.9000 C   0  0
   -1.0000   14.9000   15.7000 C   0  0
   -1.7000   14.6000   14.5000 O   0  0
  1  2  1  0
  2  3  1  0
M  END
$$$$
"""


def check(gates) -> None:
    with tempfile.TemporaryDirectory(prefix="vitrall-kept-") as folder:
        sizes = Path(folder) / "sizes.sdf"  # a docking whose poses are of other sizes
        sizes.write_text((POSES / "benzamidine_poses_v2000.sdf").read_text().split("$$$$")[0] + "$$$$\n" + SMALL)
        _check(gates, sizes)


def _check(gates, sizes: Path) -> None:
    shown = [("tryp", PDB / "3PTB.pdb"), ("crambin", PDB / "1CBN.pdb"), ("rubre", PDB / "8RXN.pdb")]
    loose = ("--poses", f"free={POSES / 'benzamidine_vina_out.pdbqt'}")
    other = ("--poses", f"sizes={sizes}")
    with gates.served_view(shown, (*loose, *other)) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"kept: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def refused(line: str, *words: str) -> None:
            done = vitrall("cmd", stdin=line + "\n")
            if done.returncode == 0 or any(w not in done.stderr for w in words):
                fail(f"kept: `{line}` is not refused with {words}: {(done.stderr or done.stdout).strip()!r}")

        def one(line: str, *heads: str) -> str:
            """The last answer of the line that starts as asked."""
            rows = [row for row in say(line) if row.startswith(heads or (line.split()[0],))]
            return rows[-1] if rows else fail(f"kept: `{line}` answers nothing")

        def atoms(text: str) -> int:
            """How many atoms the words name now."""
            done = vitrall("cmd", stdin=f"list {text}\n")
            if "selects no atoms" in done.stderr:
                return 0
            got = re.search(r"([\d,]+) atoms", done.stdout)
            return int(got[1].replace(",", "")) if got else fail(f"kept: `list {text}`: {(done.stderr or done.stdout).strip()!r}")

        def kept() -> tuple[str, int]:
            got = re.fullmatch(r"selection · (.+?) · ([\d,]+) atoms · [\d,]+ residues.*", one("selection"))
            return (got[1], int(got[2].replace(",", ""))) if got else ("", 0)

        def true_words(what: str, words: str, count: int) -> None:
            """The words said name that many atoms, or it says they do not."""
            if OTHERS in words:
                if atoms(words.split(f" ({OTHERS}")[0]) == count:
                    fail(f"kept: {what}: {words!r} names its {count} atoms, and it says it does not")
            elif atoms(words) != count:
                fail(f"kept: {what} says {words!r}, which names {atoms(words)} atoms; it holds {count}")

        def picture(name: str) -> Path:
            return Path(one(f"png {name} 640 480", "png").split(" · saved ")[1].strip())

        def residue() -> str:
            """The one residue selected, and how many of its atoms."""
            got = re.search(r"\w:\w+ -?\d+\w? · \d+ atoms", say("list selected")[-1])
            return got[0] if got else say("list selected")[-1]

        def vertices() -> str:
            return re.search(r"([\d,]+) vertices", one("surface")) and one("surface") or "off"

        # 1. A pose kept beside: colours, a set and the selection stay on what they were given to.
        start = ("open free fresh", "color red, ligand", "define lig = ligand", "select ligand")
        say(*start)
        own = kept()[1]
        say("pose add 1 as K", "orient all", "zoom all")
        before = picture("kept_a").read_bytes()
        say("pose 2")
        if kept()[1] != own:
            fail(f"kept: `select ligand` held {own} atoms; a pose kept beside and `pose 2`, it holds {kept()[1]}")
        true_words("`selection` after `pose 2`", *kept())
        held = re.search(r"\blig ([\d,]+)", one("sets"))
        if not held or int(held[1]) != own:
            fail(f"kept: the set lig held {own} atoms, and after `pose 2`: {say('sets')}")
        say("pose 1")
        if picture("kept_b").read_bytes() != before:
            fail("kept: pose 1, then pose 2 and pose 1 again, with a pose kept beside, is another picture (kept_a.png, kept_b.png)")

        # 2. A pocket follows its ligand from pose to pose, in the receptor of another object.
        say("open free fresh", "add tryp", f"select {POCKET}", f"define pocket = {POCKET}")
        for k in (6, 3, 1):
            say(f"pose {k}")
            words, count = kept()
            if words != POCKET or count != atoms(POCKET):
                fail(f"kept: at pose {k} the pocket is {atoms(POCKET)} atoms, and `selection` answers {words!r}, {count}")

        # 3. By its number in an object added, a residue stays that residue though the poses before it are of another size.
        names = read(PDB / "8RXN.pdb")[0]
        trp = next(k for k, a in enumerate(names) if a[1] == "TRP" and a[3] == "CA")
        say("open sizes fresh", "add rubre")
        at = atoms("object sizes") + trp
        say(f"select byres index {at}", f"surface byres index {at}")
        own, skin = residue(), vertices()
        say("pose 2")
        if atoms("object sizes") + trp == at:
            fail("kept: the two poses made are of one size")
        if residue() != own or vertices().split(" · ")[2:] != skin.split(" · ")[2:]:
            fail(f"kept: `pose 2`, of another size, took the selection from {own!r} to {residue()!r}, "
                 f"the surface from {skin!r} to {vertices()!r}")

        # 4. An object closed or added: what is said names the atoms held, or says that it does not.
        say("open crambin fresh", "add rubre")
        first = atoms("object crambin")
        at = first + trp
        say(f"select byres index {at}", f"color red, byres index {at}", f"surface byres index {at}")
        count, skin = kept()[1], vertices()
        own = residue()
        say("close crambin")
        if residue() != own or kept()[1] != count:
            fail(f"kept: `close crambin` took the selection from {own!r} to {residue()!r}")
        if vertices().split(" · ")[2:] != skin.split(" · ")[2:]:
            fail(f"kept: the surface of {own!r} was {skin!r}, and after `close crambin` it is {vertices()!r}")
        words, held = kept()
        true_words("`selection` after `close crambin`", words, held)
        if OTHERS not in words or OTHERS not in one("rules"):
            fail(f"kept: `byres index {at}` names no TRP now, and `selection` answers {words!r}, `rules` {one('rules')!r}")

        say("open crambin fresh", "select protein", "define mine = protein", "color orange, protein", "surface protein")
        count, skin = kept()[1], vertices()
        say("add rubre")
        for what, line in (("selection", one("selection")), ("rules", one("rules"))):
            if "(protein) and object crambin" not in line:
                fail(f"kept: `{what}` after `add rubre`: {line!r}, which does not say whose protein it is")
        true_words("`selection` after `add rubre`", *kept())
        if kept()[1] != count or vertices().split(" · ")[2:] != skin.split(" · ")[2:]:
            fail(f"kept: `add rubre` took the selection from {count} to {kept()[1]} atoms, the surface from {skin!r} to {vertices()!r}")

        # 5. A session gives them back.
        before = read_png(picture("kept_c"))[:, :, :3].astype(int)
        say("session save kept_gate", "open rubre fresh", "session open kept_gate")
        # The camera it writes is rounded: an edge moves by less than a pixel.
        moved = int((np.abs(read_png(picture("kept_d"))[:, :, :3].astype(int) - before).max(-1) > 60).sum())
        if kept()[1] != count or moved > 50:
            fail(f"kept: the session opened again selects {kept()} (it was {count} atoms), and {moved} pixels of its picture are others")

        # 6. A set's name after a value.
        say("open tryp fresh", "define site = resi 57 and protein")
        both = atoms("chain A and site")
        refused("select chain A site", "'site' after 'chain A'", "write 'and' before it")
        refused("color red, name CA site", "'site' after 'name CA'")
        if atoms("chain A and site") != both or not 0 < both < 20:
            fail(f"kept: `chain A and site` is {both} atoms")
        say("define ca = resn CA")
        if atoms("name CB CA and protein") <= atoms("name CB and protein"):
            fail("kept: a value that atoms have is read as a value, though a set has that name")
        for word in ("surface", "atoms"):
            refused(f"define {word} = resi 57", f"'{word}' cannot name a set")
        if np.any([OTHERS in row for row in say("select protein", "selection", "rules", "sets")]):
            fail("kept: with one object, nothing is chosen before")
