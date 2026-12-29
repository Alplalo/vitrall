"""The gate `truthful`: an answer says what is seen once its line has run.

On trypsin, lines from states a person reaches, each with the picture before and after it: an answer that says nothing drawn, no ribbon
or no surface there, a surface coloured by something else, or that nothing changes goes with the very same picture, and any other with
another one; the atoms it counts out of sight are those that are, counted here from the file. `show only` leaves its atoms and nothing
else, whatever hid them."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
NOTHING = re.compile(r"none drawn|no ribbon there|no surface there|the surface is coloured by|nothing changes")


def check(gates) -> None:
    from vitrall import formats, scene
    _, s = scene.decode(scene.encode(formats.load(PDB / "3PTB.pdb")))
    names = [line for line in (PDB / "3PTB.pdb").read_text().splitlines() if line.startswith(("ATOM", "HETATM"))]
    resi, name = np.array([int(a[22:26]) for a in names]), np.array([a[12:16].strip() for a in names])
    resn, protein = np.array([a[17:20].strip() for a in names]), np.array([a.startswith("ATOM") for a in names])
    if len(names) != len(s["elements"]):
        fail("truthful: the atoms of the file are not those of the scene")
    backbone = protein & (np.isin(name, ("C", "O", "OXT")) | ((name == "N") & (resn != "PRO")))
    P, W, B, H57 = int(protein.sum()), int((resn == "HOH").sum()), int(backbone.sum()), int((protein & (resi == 57)).sum())
    CB, near = int((protein & (name == "CB")).sum()), int((resn == "BEN").sum())
    cases = [  # the state, the line, and what its answer ends with
        ([], "draw licorice, name CB", f"licorice · {CB} atoms"),
        ([], "draw licorice, water", f"{W} atoms · none drawn: {W} with water off"),
        ([], "show resi 57 and protein", f"{H57} atoms · {H57} in the ribbon"),
        ([], "draw spacefill, resi 57 and name N", "spacefill · 1 atoms"),
        ([], "draw licorice, protein", f"{P} atoms · {B} in the ribbon"),
        ([], "draw spacefill, protein", f"spacefill · {P} atoms"),
        ([], "color red, protein", f"{P} atoms"),
        ([], "color red, protein, atoms", f"{P} atoms · none drawn: {P} in the ribbon"),
        ([], "color red, protein, surface", f"{P} atoms · no surface there"),
        ([], "color red, resn BEN, cartoon", f"{near} atoms · no ribbon there"),
        ([], "color red, resi 57 and name CB", "1 atoms · none drawn: 1 in the ribbon"),
        ([], "color red, resi 57 and name CA", "1 atoms"),
        ([], "opacity 40, protein, surface", f"{P} atoms · no surface there"),
        ([], "opacity 40, protein", f"{P} atoms"),
        ([], "show cartoon, resn BEN", f"{near} atoms · no ribbon there"),
        ([], "hide cartoon", f"{len(names)} atoms · {P} drawn in its place"),
        ([], "hide protein", f"hide · {P} atoms"),
        ([], "scheme rainbow", "scheme · rainbow"),
        ([], "style licorice", "style · licorice"),
        ([], "water on", "water · on"),
        ([], "hydrogens off", "hydrogens · off · none here"),
        (["hide resn BEN"], "draw spacefill, resn BEN", f"{near} atoms · none drawn: {near} hidden"),
        (["hide resn BEN"], "color red, resn BEN", f"{near} atoms · none drawn: {near} hidden"),
        (["color grey, all"], "scheme rainbow", "scheme · rainbow · nothing changes: rules are over it"),
        (["style licorice", "draw spacefill, all"], "style ballstick", "style · ballstick · nothing changes: rules are over it"),
        (["draw licorice, resi 57 and protein"], "color red, resi 57 and protein, atoms", f"{H57} atoms"),
        (["hide water"], "water on", f"water · on · {W} hidden by rules"),
        (["show water"], "water off", f"water · off · {W} shown by rules"),
        (["surface protein"], "color red, protein, surface", f"{P} atoms"),
        (["surface protein"], "color red, resi 40-60 and elem N", " atoms"),
        (["surface protein", "surface color charge"], "color red, protein, surface", f"{P} atoms · the surface is coloured by charge"),
    ]
    with gates.served_view([("tryp", PDB / "3PTB.pdb")]) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"truthful: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def read(said: str) -> np.ndarray:
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        for state, line, end in cases:
            said = say("open tryp fresh", *state, "png truthful 480 360", line, "png truthful2 480 360")
            before, after, answer = read(said[-3]), read(said[-1]), said[-2]
            told = "; ".join([*state, line])
            if not answer.endswith(end) or (" · " not in end and answer.count(" · ") > 1):
                fail(f"truthful: `{told}` answers {answer!r}, not {end!r}")
            moved = bool((before != after).any())
            still = bool(NOTHING.search(answer)) or line.startswith(("show resi", "hydrogens")) or "by rules" in answer
            if moved == still:
                fail(f"truthful: `{told}` answers {answer!r}, and the picture {'changes' if moved else 'does not change'}")

        for state, only in (([], "resn BEN"), (["hide resn BEN"], "resn BEN"), ([], "water"), (["color red, all", "select resi 57"], "selected")):
            answer, *_, saved = say("open tryp fresh", *state, "zoom all", f"show only {only}", "select none", "png truthful 480 360")[len(state) + 2:]
            got = read(saved)
            text = "resi 57" if only == "selected" else only
            want = read(say("open tryp fresh", *(l for l in state if l.startswith("color")), "zoom all", "hide all", f"show {text}", "select none", "png truthful 480 360")[-1])
            if not answer.startswith("show only · ") or (got != want).any() or (got == got[0, 0]).all():
                fail(f"truthful: `{'; '.join([*state, 'show only ' + only])}` answers {answer!r} and does not leave it alone, or leaves nothing")
        first = say("open tryp fresh", "show only resn BEN", "undo", "rules")[-1]
        if "hide" in first:
            fail(f"truthful: `undo` after `show only` leaves {first!r}: it is one step")
    print(f"truthful: {len(cases)} answers say what is seen, by the picture before and after; `show only` leaves its atoms alone")
