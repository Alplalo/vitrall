"""The gate `said`: what the view answers is what it shows.

`distance` between selections of several atoms says that it goes between their centres, and gives the nearest atoms, each against
numpy; `focus` draws the ions beside what it is given, names them, and says how many waters beside it are not drawn; a scene opened
is seen from the front and without the caption of the one before, which gets its own back when it is opened again."""
from __future__ import annotations

import re
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
ION = np.array([-1.0, 1.6, 1.2])  # the made ion, from BEN's first nitrogen


def read(path: Path) -> tuple[list[tuple[str, str, str, str]], np.ndarray]:
    """Each atom's chain, residue name, number and name, and the places."""
    lines = [line for line in path.read_text().splitlines() if line[:6] in ("ATOM  ", "HETATM")]
    return ([(line[21], line[17:20].strip(), line[22:27].strip(), line[12:16].strip()) for line in lines],
            np.array([[float(line[k:k + 8]) for k in (30, 38, 46)] for line in lines]))


def nearest(a: np.ndarray, b: np.ndarray) -> tuple[float, int, int]:
    d = np.sqrt(((a[:, None] - b[None]) ** 2).sum(-1))
    i, j = np.unravel_index(d.argmin(), d.shape)
    return float(d[i, j]), int(i), int(j)


def check(gates) -> None:
    with tempfile.TemporaryDirectory(prefix="vitrall-said-") as folder:
        atoms, at = read(PDB / "3PTB.pdb")
        ben = [k for k, a in enumerate(atoms) if a[1] == "BEN"]
        n1 = next(k for k in ben if atoms[k][3] == "N1")
        x, y, z = at[n1] + ION
        made = Path(folder) / "zinc.pdb"
        text = (PDB / "3PTB.pdb").read_text().splitlines()
        last = max(k for k, line in enumerate(text) if line[:6] == "HETATM")
        text.insert(last + 1, f"HETATM 9001 ZN    ZN A 901    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 10.00          ZN")
        made.write_text("\n".join(text) + "\n")
        shown = [("tryp", PDB / "3PTB.pdb"), ("zinc", made), ("haem", PDB / "4HHB.pdb"), ("dna", PDB / "1BNA.pdb")]
        with gates.served_view(shown) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

            def say(*lines: str) -> list[str]:
                done = vitrall("cmd", stdin="\n".join(lines) + "\n")
                if done.returncode:
                    fail(f"said: {lines}: {done.stderr.strip()!r}")
                return done.stdout.splitlines()

            def measured(name: str, one: str, other: str, a: list[int], b: list[int], places: np.ndarray, listed) -> None:
                answer = say(f"open {name} fresh", f"distance {one}, {other}")[-1]
                centres = float(np.linalg.norm(places[a].mean(0) - places[b].mean(0)))
                d, i, j = nearest(places[a], places[b])
                got = re.fullmatch(r"distance · (\d+\.\d\d) Å between centres · nearest atoms (\d+\.\d\d) Å: (.+) – (.+)", answer)
                if not got or abs(float(got[1]) - centres) > 0.011 or abs(float(got[2]) - d) > 0.011:
                    fail(f"said: `distance {one}, {other}` answers {answer!r}: {centres:.2f} Å between centres, {d:.2f} Å the nearest")
                for text_, k in ((got[3], a[i]), (got[4], b[j])):
                    if any(not re.search(rf"\b{re.escape(part)}\b", text_) for part in listed[k][1:]):
                        fail(f"said: `distance {one}, {other}` names {text_!r}, not {listed[k]}")

            asp = [k for k, a in enumerate(atoms) if a[1:3] == ("ASP", "189")]
            measured("tryp", "resn BEN", "resi 189 and protein", ben, asp, at, atoms)
            haem, places = read(PDB / "4HHB.pdb")
            of = {c: [k for k, a in enumerate(haem) if a[0] == c and a[1] not in ("HOH", "HEM", "PO4")] for c in "AC"}
            measured("haem", "chain A and protein", "chain C and protein", of["A"], of["C"], places, haem)
            answers = say("open tryp fresh", "distance resn BEN and name N1, resi 189 and name OD1", "distance resn BEN, resi 189 and name CA",
                          "angle resn BEN, resi 189, resi 57", "measures")
            one = float(np.linalg.norm(at[n1] - at[next(k for k in asp if atoms[k][3] == "OD1")]))
            if answers[1] != f"distance · {one:.2f} Å":
                fail(f"said: two atoms: {answers[1]!r}, not {one:.2f} Å alone")
            if " between centres · nearest atoms " not in answers[2] or not answers[3].endswith("° between centres"):
                fail(f"said: a centre and an atom, and an angle of centres: {answers[2:4]}")
            rows = answers[4:]
            if [" between centres · " in row for row in rows] != [False, True, True]:
                fail(f"said: `measures` lists {rows}")

            def waters(near: float) -> int:
                return len({a[:3] for k, a in enumerate(atoms) if a[1] == "HOH" and np.linalg.norm(at[ben] - at[k], axis=1).min() <= near})

            n = waters(3.5)
            beside = f" · {n} water{'' if n == 1 else 's'} within 3.5 Å not drawn"
            plain = say("open tryp fresh", "focus resn BEN", "rules")
            if not re.fullmatch(rf"focus · {len(ben)} atoms · \d+ residues within 5 Å{beside}", plain[1]) or "show " in " ".join(plain[2:]):
                fail(f"said: `focus resn BEN` without an ion beside it: {plain[1:]}, not {beside!r}")
            wet = say("open tryp fresh", "water on", "focus resn BEN")[-1]
            if "not drawn" in wet:
                fail(f"said: with the waters drawn, `focus` answers {wet!r}")
            here = say("open zinc fresh", "focus resn BEN")[-1]
            d = float(np.linalg.norm(at[ben] - (at[n1] + ION), axis=1).min())
            if not re.search(rf"within 5 Å · with [^·(]*\bZN 901\b[^(]* \({d:.2f} Å\){beside}$", here):
                fail(f"said: `focus resn BEN` beside a zinc at {d:.2f} Å answers {here!r}")
            pictures = []
            for line in ("clip off", "hide resn ZN"):
                saved = say(line, f"png zinc{len(pictures)} 640 480")[-1].split(" · saved ", 1)[1]
                pictures.append(read_png(Path(saved))[:, :, :3].astype(int))
            seen = int((np.abs(pictures[0] - pictures[1]).sum(-1) > 60).sum())
            if seen < 60:
                fail(f"said: `focus` does not draw the zinc beside BEN: {seen} pixels are its own")

            turned = "view 1 2 3 0.5 0.5 0.5 0.5 60"
            first = say("open tryp fresh", "plate Trypsin", turned, "view", "open dna fresh", "plate", "view", "open tryp", "plate", "view")
            if first[5] != "plate · off" or " · 0.0000 0.0000 0.0000 1.0000 · " not in re.sub(r"(-?\d+\.\d{4})\d*", r"\1", first[6]).replace("-0.0000", "0.0000"):
                fail(f"said: a scene opened after a turned one with a caption has {first[5:7]}")
            if first[8] != "plate · Trypsin" or first[9] != first[3]:
                fail(f"said: the scene opened again has {first[8:]}, not its caption and {first[3]!r}")
            print(f"said: {here}", flush=True)
    print("said: distances between centres and their nearest atoms, the ion beside a ligand, and each scene its own caption and side")
