"""The gate `card`: `png NAME ... card` says what the picture shows of the selection.

How much of it is seen, against pixels: the selection painted in the scene and alone, from its clearest side, from others and with the
plane near, within 3 points; what covers it is what, hidden, uncovers it; a surface covers, what is translucent does not and is said.
How large it is, what of it is beyond the picture's sides, before the plane, by its ribbon alone. What is beside and not drawn, against
numpy, hidden objects aside, its waters those `focus` counts; the others alike. The picture is the one without `card`, in any order of
its words; a card of no selection is refused, and `png` without `card` answers as before."""
from __future__ import annotations

import re
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png
from .said import ION, read

PDB = ROOT / "tests" / "data" / "pdb"
SIZE = "900 700"
MOST = 0.03


def where(path: str) -> np.ndarray:
    a = read_png(Path(path))[:, :, :3].astype(int)
    return (a[:, :, 0] > 120) & (a[:, :, 2] > 120) & (a[:, :, 1] < 100)


def painted(path: str) -> int:
    return int(where(path).sum())


def check(gates) -> None:
    with tempfile.TemporaryDirectory(prefix="vitrall-card-") as folder:
        atoms, at = read(PDB / "3PTB.pdb")
        ben = np.array([a[1] == "BEN" for a in atoms])
        x, y, z = at[next(k for k, a in enumerate(atoms) if a[1] == "BEN" and a[3] == "N1")] + ION
        made = Path(folder) / "zinc.pdb"
        text = (PDB / "3PTB.pdb").read_text().splitlines()
        last = max(k for k, line in enumerate(text) if line[:6] == "HETATM")
        text.insert(last + 1, f"HETATM 9001 ZN    ZN A 901    {x:8.3f}{y:8.3f}{z:8.3f}  1.00 10.00          ZN")
        made.write_text("\n".join(text) + "\n")
        shown = [("tryp", PDB / "3PTB.pdb"), ("haem", PDB / "4HHB.pdb"), ("mpro", PDB / "6LU7.pdb"), ("zinc", made), ("lyso", PDB / "2VB1.cif")]
        with gates.served_view(shown) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

            def say(*lines: str) -> str:
                done = vitrall("cmd", stdin="\n".join(lines) + "\n")
                if done.returncode:
                    fail(f"card: {lines}: {done.stderr.strip()!r}")
                return done.stdout

            def card(*lines: str, words: str = f"{SIZE} card") -> tuple[str, dict[str, str]]:
                answer = say(*lines, f"png shot {words}")
                rows = answer[answer.rindex("\npng ") + 1:].splitlines() if "\npng " in answer else answer.splitlines()
                if " · saved " not in rows[0] or any(" · " not in row for row in rows[1:]):
                    fail(f"card: {lines}: the answer is {rows}")
                return rows[0].split(" · saved ")[1], dict(row.split(" · ", 1) for row in rows[1:])

            def also(facts: dict, words: str) -> float:
                got = re.search(rf" · (\d+)% {words}(?= · |$)", facts["seen"])
                return int(got[1]) / 100 if got else 0.0

            def share(facts: dict, what: str) -> float:
                got = re.match(r"(\d+)%", facts.get("seen", ""))
                if not got:
                    fail(f"card: {what}: `seen` is {facts.get('seen')!r}")
                return int(got[1]) / 100

            worst = 0.0
            for name, subject in (("tryp", "resn BEN"), ("haem", "chain A and resn HEM"), ("mpro", "chain C")):
                target, distance = re.fullmatch(r"view · (.+) · .+ · (.+)", say(f"open {name} fresh", f"focus {subject}", "view").splitlines()[-1]).groups()
                for style in ("cartoon", "licorice", "spacefill"):
                    for turn in ("1 0 0 0", "0.5 0.5 -0.5 0.5", "0.1 0.7 0.2 0.6")[:3 if style == "cartoon" else 1]:
                        scene = [f"open {name} fresh", "look swift", "outline off", "shadows off", *([f"focus {subject}"] if style == "cartoon" else
                                 [f"style {style}", f"select {subject}"]), "color #ffffff, all", f"color #ff00ff, {subject}", f"view {target} {turn} {distance}"]
                        path, facts = card(*scene)
                        there = painted(path)
                        whole = where(say(f"hide not ({subject})", f"png alone {SIZE}").split(" · saved ")[1].strip())
                        alone = int(whole.sum())
                        # At most all of it: hidden, HIS 87 takes with it the haem's half of the bond between them.
                        got, real = share(facts, f"{name}, {style}"), min(there / max(alone, 1), 1.0)
                        print(f"card: {name}, {style}, {turn}: {facts['seen']}; {real:.1%} of its pixels", flush=True)
                        worst = max(worst, abs(got - real))
                        if abs(got - real) > MOST + 0.005:
                            fail(f"card: {name}, {style}: it says {got:.0%} is seen, and {real:.1%} of its pixels are")
                        size = re.match(r"\d+% · (\d+) × (\d+) px", facts["seen"])
                        wide, high = (int(np.ptp(np.flatnonzero(whole.any(k)))) + 1 for k in (0, 1))
                        if not size or abs(int(size[1]) - wide) > 4 + 0.03 * wide or abs(int(size[2]) - high) > 4 + 0.03 * high:
                            fail(f"card: {name}, {style}: alone it is {wide} × {high} px: {facts['seen']!r}")
                        if style == "cartoon" and got < 0.9:
                            by = [(c, n, int(p) / 100) for c, n, p in re.findall(r"\b(\w):\w+ (-?\d+\w?) (\d+)%", facts["seen"])]
                            more = re.search(r" and (\d+) more", facts["seen"])
                            if not by or [p for *_, p in by] != sorted((p for *_, p in by), reverse=True) or len(by) > 4:
                                fail(f"card: {name}: {got:.0%} seen, covered by {by}: {facts['seen']!r}")
                            left = 1 - got - sum(p for *_, p in by)  # what covers it and is not named
                            if not -0.03 <= left <= (int(more[1]) if more else 0) * by[-1][2] + 0.05:
                                fail(f"card: {name}: {got:.0%} seen, and what covers it does not make up the rest: {facts['seen']!r}")
                            for chain, number, _ in by[:2]:
                                say(*scene)
                                _, less = card(f"hide chain {chain} and resi {number}")
                                if share(less, name) <= got:
                                    fail(f"card: {name}: without {chain} {number} no more of it is seen: {facts['seen']!r}, then {less['seen']!r}")

            # What covers is translucent, or a surface; what of it is beyond the sides, before the plane.
            view = "view 18.461 16.940 23.942 0.1 0.7 0.2 0.6 82.17"
            haem = ["open haem fresh", "look swift", "outline off", "shadows off", "focus chain A and resn HEM", "color #ffffff, all",
                    "color #ff00ff, chain A and resn HEM", view]
            hides = 1 - share(card(*haem)[1], "a haem")
            _, facts = card("opacity 30, not (chain A and resn HEM)")
            if share(facts, "behind what is translucent") < 0.99 or abs(also(facts, "through what is 30% opaque") - hides) > MOST + 0.01:
                fail(f"card: behind what is 30% opaque, that covered {hides:.0%} of it: {facts['seen']!r}")
            path, facts = card(*haem, "surface protein")
            there, alone = painted(path), painted(say("surface off", "hide not (chain A and resn HEM)", f"png alone {SIZE}").split(" · saved ")[1].strip())
            got = share(facts, "under a surface")
            print(f"card: under a surface: {facts['seen']}; {there / alone:.1%} of its pixels", flush=True)
            if abs(got - there / alone) > MOST + 0.005 or not re.search(r"\ba surface \d+%", facts["seen"]):
                fail(f"card: under a surface {there / alone:.1%} of its pixels are seen: {facts['seen']!r}")
            path, facts = card(*haem, "hide not (chain A and resn HEM)", "view 33 17 24 0 0 0 1 80", words="500 700 card")
            wide = painted(say("png alone 1800 700").split(" · saved ")[1].strip())
            got, out, real = share(facts, "a haem at the side"), also(facts, "out of the picture"), painted(path) / wide
            print(f"card: at the side: {facts['seen']}; {real:.1%} of its pixels", flush=True)
            if not 0.2 < real < 0.8:
                fail(f"card: the haem at the picture's side has {real:.0%} of its pixels in it: this checks nothing")
            if abs(got - real) > MOST + 0.005 or abs(got + out - 1) > 0.011:
                fail(f"card: at the picture's side, {real:.1%} of its pixels in it: {facts['seen']!r}")
            _, facts = card("open tryp fresh", "focus resn BEN", "clip -8")
            if facts["seen"] != "0% · before the clipping plane":
                fail(f"card: a ligand that the plane takes away whole: {facts['seen']!r}")

            _, facts = card("open haem fresh", "focus chain A and resn HEM")
            if facts["of"] != "A:HEM 142 · 43 atoms" or facts["others alike"] != "B:HEM 148, C:HEM 142, D:HEM 148":
                fail(f"card: a haem of four: {facts}")
            _, facts = card("open tryp fresh", "focus resn BEN")
            near = {a[:3]: float(np.linalg.norm(at[ben] - p, axis=1).min()) for a, p in zip(atoms, at) if a[1] == "HOH"}
            waters = sorted(d for d in near.values() if d <= 3.5)
            want = f"{len(waters)} water{'' if len(waters) == 1 else 's'} from {waters[0]:.2f} Å"
            if facts["beside, not drawn"] != want or facts["others alike"] != "none":
                fail(f"card: beside benzamidine: {facts}, not {want!r}")
            asp = np.array([a[1:3] == ("ASP", "189") for a in atoms])
            d = float(np.linalg.norm(at[ben][:, None] - at[asp][None], axis=2).min())
            _, facts = card("hide resi 189 and protein")
            if facts["beside, not drawn"] != f"A:ASP 189 ({d:.2f} Å), {want}":
                fail(f"card: ASP 189 hidden, {d:.2f} Å from benzamidine: {facts}")
            _, facts = card("open tryp fresh", "add zinc", "object zinc off", "focus object tryp and resn BEN")
            if facts["beside, not drawn"] != want or facts["others alike"] != "none":
                fail(f"card: what a hidden object has beside benzamidine is said: {facts}, not {want!r}")
            _, facts = card("open mpro fresh", "focus chain C")
            if facts["others alike"] != "none":
                fail(f"card: residues of the protein are said to be as those of a ligand made of residues: {facts}")
            said = say("open lyso fresh", "focus resi 57 and protein", f"png shot {SIZE} card")
            counts = re.search(r"(\d+) waters? within 3\.5 Å not drawn", said), re.search(r"beside, not drawn · .*?(\d+) waters? from", said)
            if None in counts or counts[0][1] != counts[1][1]:
                fail(f"card: `focus` and the card count other waters beside GLN 57 of a structure with hydrogens: {said!r}")
            _, facts = card("open zinc fresh", "select resn BEN", "zoom selected")
            d = float(np.linalg.norm(at[ben] - (x, y, z), axis=1).min())
            if not facts["beside, not drawn"].startswith(f"A:ZN 901 ({d:.2f} Å), "):
                fail(f"card: the zinc not drawn is not the first said: {facts}")
            _, facts = card("focus resn BEN")
            if "ZN" in facts["beside, not drawn"]:
                fail(f"card: the zinc drawn by `focus` is said not to be: {facts}")
            _, facts = card("open haem fresh", "focus chain A and resn HEM", "view 118 17 24 0 0 0 1 80")
            if facts["seen"] != "0% · out of the picture":
                fail(f"card: a haem out of the picture: {facts}")
            _, facts = card("open tryp fresh", "select resn HOH and resi 416")
            if facts["seen"] != "nothing of it is drawn":
                fail(f"card: a water not drawn: {facts}")
            _, facts = card("open tryp fresh", "select resi 57 and protein")
            if not re.fullmatch(r"\d+% · .* · 0 of its 10 atoms drawn, and a ribbon", facts["seen"]) or "others alike" in facts:
                fail(f"card: a residue that is its ribbon alone: {facts}")
            scene = ["open tryp fresh", "focus resn BEN"]
            bare = read_png(Path(say(*scene, "png bare 900 700 dpi 150").split(" · saved ")[1].strip()))
            for words in ("900 700 card dpi 150", "900 700 dpi 150 card"):
                other = read_png(Path(card(words=words)[0]))
                if other.shape != bare.shape or (np.abs(other.astype(int) - bare.astype(int)).sum(-1) > 60).sum() > 5:
                    fail(f"card: `png shot {words}` is not the picture without `card`")
            clear = read_png(Path(card(words="card transparent")[0]))
            if clear.shape != (900, 1600, 4) or clear[0, 0, 3] != 0:
                fail(f"card: `png shot card transparent` saved {clear.shape}, its corner {clear[0, 0]}")
            done = vitrall("cmd", stdin=f"open tryp fresh\npng shot {SIZE} card\n")
            if done.returncode == 0 or "needs a selection" not in done.stderr:
                fail(f"card: without a selection: {done.stdout!r} {done.stderr!r}")
            if len(say("select resn BEN", f"png shot {SIZE}").splitlines()) != 2:
                fail("card: `png` without `card` answers more than its line")
    print(f"card: what is seen of a selection, within {worst:.1%} of its pixels, what covers it, what is beside and not drawn, and the others alike")
