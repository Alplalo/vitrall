"""The gate `undone`: undo takes back the last thing done, whatever it was, and a session keeps it.

A walk on trypsin (rules, the surface drawn, coloured, made again, taken off) and one on a calculation (its lobes' look, its bonds put
and taken by hand, rules between them), a picture after each line: undone one by one they give back each picture there was, in order, and
redone, each again. A line that changes nothing is no step. In the middle of each walk the session is saved: opened again over something
else, the picture and what the view says of itself are the same; one saved with the lobes as they come shows them so, whatever the
view had. `hide` and `reset` say that a surface stays."""
from __future__ import annotations

from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

DATA = ROOT / "tests" / "data"
WALKS = (
    ("trypsin", [("tryp", DATA / "pdb" / "3PTB.pdb")], (), "tryp", ("surface", "rules", "measures"), (
        "color red, protein", "distance resi 57 and name CA, resi 195 and name CA", "surface protein", "surface color charge", "hide resi 40-60", "surface color hydrophobicity", "color blue, resi 57, surface",
        "surface color chain", "surface resi 20-90", "opacity 50, all, surface", "angle resi 57 and name CA, resi 102 and name CA, resi 195 and name CA", "outline off", "surface off", "measures off", "surface protein or resn BEN")),
    ("benzene's orbital", [], ("--orbital", f"benz={DATA / 'benzene_def2svp.molden'}"), "benz", ("lobes", "bonds", "rules"), (
        "lobes color red blue", "color teal, elem C", "lobes opacity 40", "unbond index 0, index 1", "lobes color occupied orange green", "bond partial index 0, index 1",
        "lobes label on", "bond index 0, index 3", "outline off", "lobes opacity 100", "lobes color default")),
)


def check(gates) -> None:
    for who, structures, options, name, asked, lines in WALKS:
        with gates.served_view(structures, options) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

            def say(*typed: str) -> list[str]:
                done = vitrall("cmd", stdin="\n".join(typed) + "\n")
                if done.returncode:
                    fail(f"undone: {who}: {typed}: {done.stderr.strip()!r}")
                return done.stdout.splitlines()

            def look() -> tuple[np.ndarray, list[str]]:
                *_, saved = say("png undone 480 360")
                return read_png(Path(saved.split(" · saved ", 1)[1]))[:, :, :3].astype(int), say(*asked)

            def same(a, b) -> bool:
                return (a[0] == b[0]).all() and a[1] == b[1]

            seen, middle = [look()], len(lines) // 2 + 1
            say("session save plain")
            for k, line in enumerate(lines):
                say(line)
                seen.append(look())
                if same(seen[-1], seen[-2]):
                    fail(f"undone: {who}: `{line}` changes nothing seen or said: the walk says nothing")
                if k + 1 == middle:
                    say("session save half")
            for k in range(len(lines), 0, -1):
                said = say("undo")[-1]
                if said != f"undo · {lines[k - 1]}" or not same(look(), seen[k - 1]):
                    fail(f"undone: {who}: after {len(lines) - k + 1} undos ({said!r}) the view is not as before `{lines[k - 1]}`: {say(*asked)}, not {seen[k - 1][1]}")
            if vitrall("cmd", "undo").returncode == 0:
                fail(f"undone: {who}: there is a step more than lines that changed something")
            for k, line in enumerate(lines):
                said = say("redo")[-1]
                if said != f"redo · {line}" or not same(look(), seen[k + 1]):
                    fail(f"undone: {who}: `redo` ({said!r}) does not give back what `{line}` did")
            say("session save end", "session open half")
            if not same(look(), seen[middle]):
                fail(f"undone: {who}: the session saved after `{lines[middle - 1]}` opens as {say(*asked)}, not as {seen[middle][1]}, or with another picture")
            say("session open end")
            if not same(look(), seen[-1]):
                fail(f"undone: {who}: the session saved at the end, opened over another, is {say(*asked)}, not {seen[-1][1]}, or another picture")
            say("session open plain")
            if not same(look(), seen[0]):
                fail(f"undone: {who}: a session saved before any line, opened over what they did, is {say(*asked)}, not {seen[0][1]}, or another picture")
            if name == "tryp":
                say("surface protein")
                for typed in ("hide resi 20-60", "reset"):
                    if "the surface stays" not in (said := say(typed)[-1]):
                        fail(f"undone: `{typed}` does not say that the surface stays: {said!r}")
                if "stays" in (said := say("surface off", "hide resi 20-60")[-1]):
                    fail(f"undone: `hide` speaks of a surface there is not: {said!r}")
            else:
                last = say("rules", "unbond index 6, index 9", "undo")[-1]
                if "unbond" in last:
                    fail(f"undone: `unbond` of two atoms that are not joined is a step: {last!r}")
    print("undone: on trypsin and on benzene's orbital, each line undone and redone gives the pictures there were, and a session keeps them")
