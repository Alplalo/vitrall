"""The gate `near`: what is close to a selection, and what a selection has, by name.

`near SEL, D` against numpy, on trypsin and haemoglobin: the same residues, in the same order, each with its nearest pair of heavy
atoms and their distance, and with hydrogens on lysozyme when asked for; the limit itself counts; what is not drawn is said.
`list SEL`: each residue once, its atoms, its kind, and a selection that takes that residue and nothing else."""
from __future__ import annotations

import re

import numpy as np

from .common import ROOT, fail
from .said import read

PDB = ROOT / "tests" / "data" / "pdb"
ROW = re.compile(r"(?:(\w+)/)?(?:(\w):)?(\S+) (-?\d+\w?) · (\d+\.\d\d) Å · (\S+) \((\w+)\) to (?:\S+ -?\d+\w? )?(\S+) \((\w+)\)( · not drawn)?")


def heavy(atoms) -> np.ndarray:
    return np.array([not re.match(r"\d*H", name) or residue in ("HG", "HO") for _, residue, _, name in atoms])


def expected(atoms, at, chosen, reach: float, hydrogens: bool) -> dict:
    """Each residue within reach of the chosen atoms: its distance."""
    use = np.ones(len(atoms), bool) if hydrogens else heavy(atoms)
    mine = at[chosen & use]
    out: dict = {}
    for k in np.flatnonzero(~chosen & use):
        d = float(np.sqrt(((mine - at[k]) ** 2).sum(-1)).min())
        if d <= reach + 1e-4 and d < out.get(atoms[k][:3], np.inf):
            out[atoms[k][:3]] = d
    return out


def check(gates) -> None:
    shown = [("tryp", PDB / "3PTB.pdb"), ("haem", PDB / "4HHB.pdb"), ("lyso", PDB / "2VB1.cif"), ("dna", PDB / "1BNA.pdb")]
    with gates.served_view(shown) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"near: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def asked(entry: str, name: str, line: str, chosen, reach: float) -> list[re.Match]:
            atoms, at = read(PDB / f"{entry}.pdb")
            picked = np.array([chosen(a) for a in atoms])
            want = expected(atoms, at, picked, reach, False)
            head, *rows = say(f"open {name} fresh", line)[1:]
            if f"{len(want)} residues within {reach:g} Å of {int(picked.sum())} atoms, by their heavy atoms" not in head:
                fail(f"near: `{line}` on {entry}: {head!r}, not {len(want)} residues")
            got = [ROW.fullmatch(row) for row in rows]
            if None in got:
                fail(f"near: `{line}` on {entry}: a row {rows[got.index(None)]!r}")
            if [g[5] for g in got] != sorted((g[5] for g in got), key=float):
                fail(f"near: `{line}` on {entry}: not the nearest first: {rows}")
            numbers = {(g[2], g[3], g[4]): float(g[5]) for g in got}
            for (chain, residue, number), d in want.items():
                if abs(numbers.get((chain, residue, number), 99) - d) > 0.011:
                    fail(f"near: `{line}` on {entry}: {residue} {number} is {d:.2f} Å away, and it says {numbers.get((chain, residue, number))}")
            place = {(a[2], a[1], a[3]): p for a, p in zip(atoms, at)}
            for g in got:
                far = min(float(np.linalg.norm(place[(g[4], g[3], g[6])] - p)) for a, p, own in zip(atoms, at, picked) if own and a[3] == g[8])
                if len({a[0] for a in atoms}) == 1 and abs(far - float(g[5])) > 0.011:
                    fail(f"near: `{line}` on {entry}: {g[0]!r}: those atoms are {far:.2f} Å apart")
            return got

        rows = asked("3PTB", "tryp", "near resn BEN, 5", lambda a: a[1] == "BEN", 5)
        if not any(g[3] == "HOH" and g[10] for g in rows) or any(g[10] for g in rows if g[3] != "HOH"):
            fail(f"near: waters are not drawn, and the ribbon is: {[g[0] for g in rows]}")
        nearest = asked("3PTB", "tryp", "near resn BEN", lambda a: a[1] == "BEN", 4)
        edge = nearest[-1][5]
        asked("4HHB", "haem", "near chain A and resn HEM, 3.6", lambda a: a[0] == "A" and a[1] == "HEM", 3.6)
        many = say("open haem fresh", "near protein and chain A, 8")
        if len(many) != 103 or not re.fullmatch(r"and \d+ more", many[-1]):
            fail(f"near: a long list has {len(many)} lines, the last {many[-1]!r}")
        plain, more = (say("open lyso fresh", f"near resn EDO and resi 301, 3{h}")[1:] for h in ("", ", hydrogens"))
        if "hydrogens too" not in more[0] or " (H) " not in " ".join(more[1:]) or " (H) " in " ".join(plain[1:]) or len(more) <= len(plain):
            fail(f"near: with hydrogens {more[:4]}, without {plain[:4]}")
        for wrong, word in (("near resn BEN, 0", "distance"), ("near resn BEN, 21", "distance"), ("near resn BEN, 4, water", "hydrogens"), ("near resn XYZ", "no atoms"), ("near", "selection")):
            done = vitrall("cmd", wrong)
            if done.returncode == 0 or word not in done.stderr:
                fail(f"near: `{wrong}`: {done.stdout!r} {done.stderr!r}")

        head, *rows = say("open haem fresh", "list not protein and not water")[1:]
        atoms, _ = read(PDB / "4HHB.pdb")
        want = {a[:3]: sum(b[:3] == a[:3] for b in atoms) for a in atoms if a[1] in ("HEM", "PO4")}
        if not head.startswith(f"list · {len(want)} residues · {sum(want.values())} atoms") or len(rows) != len(want):
            fail(f"near: `list` of 4HHB's ligands: {head!r}, {rows}")
        for row in rows:
            got = re.fullmatch(r"(?:(\w):)?(\S+) (-?\d+) · (\d+) atoms? · (\w+) · (.+)", row)
            if not got or want.get((got[1] or " ", got[2], got[3])) != int(got[4]) or got[5] != "ligand":
                fail(f"near: `list` says {row!r}")
            if f"select · {got[4]} atoms · 1 residues" not in say(f"select {got[6]}")[0]:
                fail(f"near: the selection of {row!r} takes something else")
        print(f"near: {nearest[0][0]} … the last at {edge} Å; {rows[0]}", flush=True)
    print("near: the residues close to a selection, with their nearest atoms, and a selection's residues, by name")
