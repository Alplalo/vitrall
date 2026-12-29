"""The gate `pictured`: `figure SEL [, clear | night | warm]` makes the whole picture of a ligand and what holds it.

What it says is around is what the file has: the residues in contact and by where, the six nearest and those left out, worked out here from
the coordinates; the metal and what holds it; what is bonded to the ligand. The ligand is seen, whole, of its colour, and what a person
coloured there stays so. The ribbon is solid at the contacts, less so near the ligand and faint far from it, and a residue there by its
backbone alone has its side chain, paler. Copies in several places: the first, saying so. It is one step of undo, a second one takes the
first one's place, `focus off` takes it off, and the line `shot` gives for the picture gives it again. `vitrall shot --help` begins with it."""
from __future__ import annotations

import concurrent.futures
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
THREE = {"clear": (255, 255, 255), "night": (14, 19, 29), "warm": (250, 246, 238)}


RADII = {"H": 0.4, "S": 1.1, "P": 1.1, "CL": 1.0}
METALS = {"MG", "CA", "ZN", "FE", "MN", "NA", "K", "CU", "CO", "NI"}
AMINO = set("ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL".split())


def around(entry: str, name: str, chain: str) -> list[tuple[str, str]]:
    """The residues in contact with a ligand, the nearest first, and by where, how near: ('Glu 166', 'C=O 2.8 NH 3.0'). A pair of N, O
    or S within 3.5 Å, not two sulphurs nor within three bonds; not two sure acceptors farther than 2.7 Å, nor two atoms of one metal; of
    a residue the nearest, and more from atoms not used yet at 90° or more, or from one used within 3.2 Å at 100° or more."""
    atoms = [(line[76:78].strip().upper(), line[12:16].strip(), line[17:20].strip(), line[21], line[22:26].strip(),
              [float(line[30:38]), float(line[38:46]), float(line[46:54])]) for line in (PDB / f"{entry}.pdb").read_text().splitlines()
             if line[:6] in ("ATOM  ", "HETATM") and line[16] in " A"]
    p, kind = np.array([a[5] for a in atoms]), [a[0] for a in atoms]
    bonds: dict[int, list[int]] = {}

    def bonded(i: int) -> list[int]:
        if i not in bonds:
            d = np.linalg.norm(p - p[i], axis=1)
            bonds[i] = [int(j) for j in np.flatnonzero(d < 2.6) if j != i and not {kind[i], kind[j]} & METALS
                        and d[j] <= RADII.get(kind[i], 0.77) + RADII.get(kind[j], 0.77) + 0.35]
        return bonds[i]

    def heavy(i: int) -> list[int]:
        return [j for j in bonded(i) if kind[j] != "H"]

    def acceptor(i: int) -> bool:
        if kind[i] != "O" or any(kind[j] == "H" for j in bonded(i)):
            return False
        if atoms[i][2] in AMINO:
            return atoms[i][1] not in ("OG", "OG1", "OH")
        beside = heavy(i)
        if len(beside) != 1:
            return len(beside) == 2
        on = beside[0]
        return kind[on] in ("P", "S") or kind[on] == "C" and (
            np.linalg.norm(p[on] - p[i]) <= 1.3 or any(j != i and kind[j] == "O" and len(bonded(j)) == 1 for j in heavy(on)))

    def angle(i: int, j: int) -> float:
        out = [180.0]
        for a, b in ((i, j), (j, i)):
            for c in heavy(a):
                u, v = p[c] - p[a], p[b] - p[a]
                out.append(float(np.degrees(np.arccos(np.clip(u @ v / np.linalg.norm(u) / np.linalg.norm(v), -1, 1)))))
        return min(out)

    def linked(i: int, j: int) -> bool:
        ends = {i}
        for _ in range(3):
            ends = {k for end in ends for k in bonded(end)}
            if j in ends:
                return True
        return False

    held = [{m for m in range(len(atoms)) if kind[m] in METALS and np.linalg.norm(p[m] - p[i]) < 2.75} if kind[i] in ("N", "O", "S") else set()
            for i in range(len(atoms))]
    pairs: dict[tuple[str, ...], list[tuple[float, int, int]]] = {}
    for j in (j for j, a in enumerate(atoms) if a[2] == name and a[3] == chain and a[0] in ("N", "O", "S")):
        for i in (int(i) for i in np.flatnonzero(np.linalg.norm(p - p[j], axis=1) <= 3.5)):
            if kind[i] in ("N", "O", "S") and atoms[i][2] not in (name, "HOH") and {kind[i], kind[j]} != {"S"} and not linked(i, j):
                pairs.setdefault(atoms[i][2:5], []).append((float(np.linalg.norm(p[i] - p[j])), i, j))
    out = []
    for (residue, _, number), near in pairs.items():
        used, kept = set(), []
        for d, i, j in sorted(near):
            if (d > 2.7 and acceptor(i) and acceptor(j)) or held[i] & held[j]:
                continue
            if kept and (d > 3.2 or angle(i, j) < 100 if i in used else angle(i, j) < 90):
                continue
            used.add(i)
            kept.append((d, {"O": "C=O", "OXT": "C=O", "N": "NH"}.get(atoms[i][1], "side chain") if residue in AMINO else "side chain"))
        if kept:
            alone = all(where == "side chain" for _, where in kept)
            said = [f"{'' if alone or k and kept[k - 1][1] == where else where + ' '}{d:.1f}" for k, (d, where) in enumerate(kept)]
            out.append((kept[0][0], f"{residue.capitalize()} {number}", " ".join(said)))
    return [(who, said) for _, who, said in sorted(out)]


def check(gates) -> None:
    gates.bundle()
    exe = gates.browser()
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-pictured-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        env = {key: value for key, value in gates.environment().items() if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")}

        def shot(name: str, entry: str, *lines: str, fails: bool = False) -> tuple[np.ndarray, str]:
            words = [word for line in lines for word in ("-c", line)]
            done = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "shot", str(PDB / f"{entry}.pdb"), *words, "-o", f"{name}.png",
                                   "--size", "1200x675", "--browser", exe], cwd=folder, env=env | {"VITRALL_STATE": str(folder / name)}, text=True,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=150)
            if fails:
                return np.zeros((1, 1, 3), int), done.stdout + done.stderr if done.returncode else ""
            if done.returncode:
                fail(f"pictured: {entry}, {lines}: exit {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return read_png(folder / f"{name}.png")[:, :, :3].astype(int), done.stdout

        def answer(said: str) -> str:
            return next((line[line.index("figure · "):] for line in said.splitlines() if "figure · " in line), "")

        def apart(a: np.ndarray, b: np.ndarray) -> float:
            return float((np.abs(a - b).sum(-1) > 60).mean())

        def like(picture: np.ndarray, colour: str) -> float:
            """The share of the picture of this hue, lit or in shade."""
            want = np.array([int(colour[k:k + 2], 16) for k in (1, 3, 5)], float)
            size = np.linalg.norm(picture, axis=-1)
            same = picture @ want / (np.maximum(size, 1) * np.linalg.norm(want))
            return float(((same > 0.985) & (size > 60)).mean())

        def says(entry: str, name: str, chain: str, more: str) -> str:
            line = f"figure resn {name}" + (f" and chain {chain}" if entry == "6LU7" else "")
            picture, said = shot(f"says-{entry}", entry, line)
            text, near = re.sub(r" \(\w\)", "", answer(said)), around(entry, name, chain)
            drawn = " ".join(re.findall(r"(?:held by|bonded to) ([^·]*)", text)).replace(",", "").split()
            there = {f"{a} {b}" for a, b in zip(drawn, drawn[1:])}  # drawn already: no place of the six
            six = [who for who, _ in near if who not in there][:6]
            want, out = ([f"{who} {by}" for who, by in near if (who in six or who in there) is whether] for whether in (True, False))
            told, left = (re.search(rf"{start}(\w+ \d+ [^·]*) Å(?: · |$)", text) for start in ("atoms · ", "left out "))
            if (told[1].split(", ") if told else []) != want or bool(left) is not bool(out) or more not in text or \
                    (left and [" ".join(one.split()[:2]) for one in left[1].split(", ")] != [" ".join(one.split()[:2]) for one in out]):
                fail(f"pictured: `{line}` on {entry} answers {text!r}; the file has {want}, {out} left out, and {more!r}")
            seen = int((re.search(r"(\d+)% seen", text) or [0, 0])[1])
            if seen < 90:
                fail(f"pictured: {entry}: {text!r}: what the picture is of is covered")
            if (share := like(picture, "#a8437f")) < 0.004:
                fail(f"pictured: {entry}: the ligand is {share:.2%} of its picture")
            again = tuple(w for w in shlex.split(said.rsplit("again · ", 1)[1])[2:] if w != "-c")
            bare = "label off", "measures off"  # its view is rounded, and a name may then go to another side of its residue
            if (off := apart(shot(f"again-{entry}", entry, *again, *bare)[0], shot(f"bare-{entry}", entry, line, *bare)[0])) > 0.01:
                fail(f"pictured: {entry}: the line `shot` gives for the picture gives another ({off:.2%} of it)")
            return text

        def solid() -> str:
            """How solid the ribbon is at the residues in contact, near the ligand and far from it: what painting it red there changes in the
            picture, of what it changes with all of the ribbon solid. And the side chain of one in contact by its backbone alone, in a paler colour."""
            line, there, every = "figure chain C, warm", "chain A and resi 143 145 163 164 166 189 190", "opacity 100, protein, cartoon"
            zones = {"at the contacts": (there, 0.9, 1.0), "far from it": ("protein and not byres within 14 of chain C", 0.18, 0.33),
                     "near the ligand": (f"protein and byres within 6 of chain C and not ({there}) and not chain C", 0.73, 0.88)}
            seen, whole = (shot(f"solid-{k}", "6LU7", line, *more)[0].astype(float) for k, more in enumerate(((), (every,))))
            much = {}
            for k, (name, (where, least, most)) in enumerate(zones.items()):
                red = f"color #ff0000, {where}, cartoon"
                faint, full = (np.abs(shot(f"solid-{k}-{n}", "6LU7", line, red, *more)[0] - was).sum(-1) for n, (more, was) in enumerate((((), seen), ((every,), whole))))
                if (full > 30).sum() < 2000:
                    fail(f"pictured: {(full > 30).sum()} pixels of the ribbon {name} are in the picture of 6LU7's inhibitor")
                much[name] = float(np.median((faint / np.maximum(full, 1))[full > 30]))
                if not least < much[name] < most:
                    fail(f"pictured: the ribbon {name} is {much[name]:.0%} solid, not between {least:.0%} and {most:.0%}")
            bare = shot("pale", "6LU7", line, "hide (chain A and resi 164 190) and not name N CA C O")[0]
            side = seen[(np.abs(seen - bare).sum(-1) > 60)]
            pale, strong = (np.array([int(c[k:k + 2], 16) for k in (1, 3, 5)], float) for c in ("#d3a183", "#b5623f"))
            if len(side) < 200 or np.linalg.norm(np.median(side, 0) - pale) > np.linalg.norm(np.median(side, 0) - strong):
                fail(f"pictured: the side chains of His 164 and Thr 190, there by their backbone, are {len(side)} pixels of {np.median(side, 0) if len(side) else None}")
            return "the ribbon is " + ", ".join(f"{share:.0%} solid {name}" for name, share in much.items())

        def three() -> None:
            """The looks, by their background; the last one asked is the one there is, with no rule left of the first."""
            alone = {}
            for look, ground in THREE.items():
                alone[look], said = shot(f"look-{look}", "3PTB", f"figure resn BEN, {look}", "rules")
                kinds, times = np.unique(alone[look].reshape(-1, 3), axis=0, return_counts=True)
                if max(abs(int(a) - b) for a, b in zip(kinds[times.argmax()], ground)) > 3:
                    fail(f"pictured: `figure resn BEN, {look}` is on {kinds[times.argmax()]}, not {ground}")
            twice, _ = shot("look-twice", "3PTB", "figure resn BEN, warm", "figure resn BEN, night")
            if (off := apart(twice, alone["night"])) > 0.0005:
                fail(f"pictured: a second `figure` does not take the first one's place: {off:.2%} of the picture is another")

        def kept() -> None:
            """What a person coloured, one undo, `focus off`, and `focus` after it."""
            mine = like(shot("mine", "3PTB", "color #20b020, resn BEN and elem C, atoms", "figure resn BEN")[0], "#20b020")
            if mine < 0.004:
                fail(f"pictured: the ligand's carbons a person coloured are {mine:.2%} of the picture: `figure` painted over them")
            before = "look swift", "style cartoon", "label resi 57", "distance resi 57 and name CA, resi 195 and name CA"
            # The camera and the selection are no part of a step: both pictures are taken from one place, with one selection.
            there = "select resi 57", "view 5.282 17.875 24.362 0 0 0 1 40", "label", "measures", "rules"
            (start, was), (undone, now) = shot("start", "3PTB", *before, *there), shot("undone", "3PTB", *before, "figure resn BEN", "undo", *there)
            was, now = (re.split(r"\n\S+\.png · ", text.split("> label\n")[-1])[0] for text in (was, now))
            if was != now or apart(undone, start) > 0.0005:
                fail(f"pictured: one `undo` does not give back what there was before `figure`: {now!r}, not {was!r}, or another picture")
            plain = shot("off", "3PTB", "figure resn BEN", "focus off", "rules")[1]
            if not re.search(r"focus · off · \d\d? rules removed", plain):
                fail(f"pictured: `focus off` after `figure`: {plain!r}")
            focus = shot("focus", "3PTB", "focus resn BEN")[1], shot("focus-after", "3PTB", "figure resn BEN", "focus resn BEN", "rules")[1]
            if "opacity" in focus[1].split("again · ")[0]:
                fail(f"pictured: `focus` after `figure` leaves rules of the figure's: {focus[1]!r}")

        def refused() -> None:
            for line, word in (("figure protein", "at most 300"), ("figure resn BEN, sepia", "clear, night"), ("figure resn XYZ", "no atoms"), ("figure", "selection")):
                if word not in (said := shot("refused", "3PTB", line, fails=True)[1]):
                    fail(f"pictured: `{line}` answers {said!r}")
            said = answer(shot("copies", "4HHB", "figure resn HEM")[1])
            if "the first of 4" not in said:
                fail(f"pictured: four haems in four places: {said!r}")

        def found() -> None:
            """Who has only a shell learns of it from what is read first: before `focus`, with a line to copy."""
            helps = {words: subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", *words], cwd=folder, env=env, text=True, stdin=subprocess.DEVNULL,
                                           capture_output=True, timeout=60).stdout for words in (("--help",), ("shot", "--help"))}
            told = helps["shot", "--help"].split("\n\n", 1)[-1]
            if "figure SEL" not in told or "vitrall shot 3PTB -c 'figure resn BEN' -o benzamidine.png" not in told or told.index("figure SEL") > (told + "focus").index("focus"):
                fail(f"pictured: `vitrall shot --help` does not begin with `figure SEL` and an example of it: {told[:600]!r}")
            if "figure resn BEN" not in helps["--help",]:
                fail("pictured: `vitrall --help` has no example with `figure`")

        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            jobs = [pool.submit(says, *site) for site in (("3PTB", "BEN", "A", ""), ("4HHB", "HEM", "A", "held by"), ("6LU7", "PJE", "C", "bonded to"))]
            others = [pool.submit(job) for job in (found, three, kept, refused)]
            for job in (*jobs, pool.submit(solid)):
                print(f"pictured: {job.result()}", flush=True)
            for job in others:
                job.result()
    print("pictured: `figure` draws a ligand with its nearest contacts, its metal and its bonds, seen, in three looks, and is taken back whole")
