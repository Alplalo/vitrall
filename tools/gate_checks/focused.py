"""The gate `focused`: `focus` shows what it is given and keeps to its place.

On trypsin's benzamidine, rubredoxin's iron and haemoglobin's haem: what is focused on and its pocket are drawn whatever hid them
before; the ligand is licorice, its metals balls, its carbons and its pocket's of colours that are no element's; the plane cuts no
residue of the pocket; what a person drew or coloured there, before or since, stays as it was made; `focus off` takes the focus off
and nothing else; and a session opened knows which rules are the focus's. The pictures are compared byte by byte."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
S, P = "resn BEN", "byres within 5 of (resn BEN) and protein"


def check(gates) -> None:
    shown = [("tryp", PDB / "3PTB.pdb"), ("rubre", PDB / "8RXN.pdb"), ("haem", PDB / "4HHB.pdb")]
    with gates.served_view(shown) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"focused: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def picture(*lines: str) -> np.ndarray:
            said = say(*lines, "select none", "png focused 640 480")[-1]
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def rules() -> list[str]:
            return re.split(r" · (?=\d+ )", say("rules")[-1])[1:]

        def same(what: str, a: np.ndarray, b: np.ndarray) -> None:
            differ = float((np.abs(a - b).sum(-1) > 0).mean())
            if differ > 0:
                fail(f"focused: {what}: {differ:.2%} of the picture differs")

        def other(what: str, a: np.ndarray, b: np.ndarray, least: float) -> None:
            differ = float((np.abs(a - b).sum(-1) > 30).mean())
            if differ < least:
                fail(f"focused: {what}: only {differ:.3%} of the picture differs, {least:.3%} at least expected")

        # 1. What it is given is drawn, whatever hid it.
        plain = picture("open tryp fresh", f"focus {S}")
        listed = rules()
        same(f"`focus {S}` after `hide {S}`", picture("open tryp fresh", f"hide {S}", f"focus {S}"), plain)
        same(f"`focus {S}` again after `hide {S}`", picture("open tryp fresh", f"focus {S}", f"hide {S}", f"focus {S}"), plain)
        bare = picture("open tryp fresh", "hide protein", f"focus {S}")
        other(f"after `hide protein`, `focus {S}` draws no pocket", bare, picture(f"hide {P}"), .02)
        for name, metal, least in (("rubre", "resn FE", .001), ("haem", "chain A and resn HEM and name FE", .0005)):
            on = picture(f"open {name} fresh", f"focus {metal}")
            other(f"`focus {metal}` does not draw it", on, picture(f"hide {metal}"), least)

        # 2. How: licorice, metals as balls, and carbons that are not taken for an element or another ligand.
        if not any(re.fullmatch(rf"\d+ licorice \(?{S}\)?", row) for row in listed) or any("ball" in row for row in listed):
            fail(f"focused: `focus {S}` does not draw it as licorice alone: {listed}")
        say("open haem fresh", "focus chain A and resn HEM")
        if not any("ball" in row and "FE" in row.upper() for row in rules()):
            fail(f"focused: the haem's iron is not a ball: {rules()}")
        colours = re.findall(r"#[0-9a-f]{6}", " ".join(listed))
        rgb = [np.array([int(c[i:i + 2], 16) for i in (1, 3, 5)]) for c in colours]
        taken = {"phosphorus": (240, 150, 44), "another ligand": (108, 195, 93), "oxygen": (224, 71, 60), "nitrogen": (51, 102, 255), "sulphur": (232, 194, 60)}
        if len(rgb) != 2 or np.abs(rgb[0] - rgb[1]).sum() < 90:
            fail(f"focused: the ligand's carbons and the pocket's are not told apart: {listed}")
        for c, name in zip(rgb, colours):
            for what, t in taken.items():
                if np.abs(c - np.array(t)).sum() < 90:
                    fail(f"focused: {name} is taken for {what}")

        # 3. The plane cuts nothing of the pocket.
        near = say("open tryp fresh", f"focus {S}", "clip")[-1]
        whole = say(f"clip byres within 5 of ({S})")[-1]
        if near != whole:
            fail(f"focused: `focus` clips at {near!r}, and the pocket whole needs {whole!r}")

        # 4. What a person said there stays: between two focus, or before the first.
        for line in (f"color red, {S} and elem C", f"draw spacefill, {S}", "color cyan, resi 189", "color white, protein", "draw spacefill, resi 189"):
            made = picture("open tryp fresh", f"focus {S}", line)
            other(f"`{line}` changes nothing", made, plain, .0003)
            same(f"`{line}` between two `focus {S}`", picture("open tryp fresh", f"focus {S}", line, f"focus {S}"), made)
            if "protein" not in line:
                same(f"`{line}` before `focus {S}`", picture("open tryp fresh", line, f"focus {S}"), made)

        # 5. `focus off`: the rules of before, no plane, and the rest as it was.
        say("open tryp fresh", "color white, protein")
        first = rules()
        say(f"focus {S}", "color red, resi 57")
        said = say("focus off")[-1]
        left = rules()
        if not re.fullmatch(rf"focus · off · {len(listed)} rules removed", said) or len(left) != len(first) + 1 or "resi 57" not in left[-1]:
            fail(f"focused: `focus off` answers {said!r} and leaves {left}")
        if say("clip")[-1] != "clip · off" or say("focus off")[-1] != "focus · nothing to take off":
            fail("focused: `focus off` leaves the plane, or finds something more to take off")
        say("undo")
        if len(rules()) != len(first) + 1 + len(listed):
            fail(f"focused: `undo` does not give the focus back: {rules()}")

        # 6. A session opened knows them.
        go = "focus resn CA"
        direct = picture("open tryp fresh", f"focus {S}", "color red, resi 57", go)
        count = len(rules())
        again = picture("open tryp fresh", f"focus {S}", "color red, resi 57", "session save focused", "open rubre fresh", "session open focused", go)
        if len(rules()) != count:
            fail(f"focused: after a session, `{go}` leaves {len(rules())} rules, {count} without it: {rules()}")
        same(f"`{go}` in a session opened", again, direct)
        print(f"focused: {len(listed)} rules; drawn whatever hid it, a person's colours and drawings kept, taken off, known to a session")
