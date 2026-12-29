"""The gate `leftout`: a picture says what it leaves out of what was asked for.

Labels without room, out of the view or of hidden atoms are named in `png`'s answer: taking away those named changes no pixel of the
picture, taking away another does; a label of hidden atoms is not drawn. `png` counts the selected atoms that the clipping plane
cuts, against the camera `view` answers; and a pose shown behind the plane set for another says so."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

TRYPSIN = ROOT / "tests" / "data" / "pdb" / "3PTB.pdb"
SIZE = "480 360"
RESIDUES = range(180, 196)


def check(gates) -> None:
    lines = [line for line in TRYPSIN.read_text().splitlines() if line[:6] in ("ATOM  ", "HETATM")]
    ben = np.array([[float(line[k:k + 8]) for k in (30, 38, 46)] for line in lines if line[17:20] == "BEN"])
    dock = f"dock={gates.POSE_FIXTURES / '3PTB_receptor.pdbqt'},{gates.POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}"
    with gates.served_view([("tryp", TRYPSIN)], ("--poses", dock)) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*script: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(script) + "\n")
            if done.returncode:
                fail(f"leftout: {script}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def picture(*script: str) -> tuple[str, np.ndarray]:
            answer = say(*script, f"png shot {SIZE}")[-1]
            said, path = answer.split(" · saved ", 1)
            return said, read_png(Path(path))[:, :, :3].astype(int)

        def differ(a: np.ndarray, b: np.ndarray) -> int:
            return int((np.abs(a - b).sum(-1) > 60).sum())

        def named(said: str, words: str) -> list[str]:
            got = re.search(rf"(\d+) {words} \(([^)]*)\)", said)
            return got[2].split(", ") if got else []

        scene = ["open tryp fresh", "style cartoon", "zoom resi 57 or resi 189", "label size 100"]
        label = [f"label protein and resi {r}" for r in RESIDUES if r not in (184, 188)]  # two residues each, by their insertion codes
        said, every = picture(*scene, *label)
        lost = named(said, "without room")
        if "labels not drawn: " not in said or not lost or len(lost) == len(label):
            fail(f"leftout: {len(label)} labels in a small picture: {said!r}")
        numbers = {text.split()[-1] for text in lost if text != "…"}
        if "…" in lost:
            fail(f"leftout: choose fewer labels: {said!r} does not name them all")
        kept = [line for line in label if line.split()[-1] not in numbers | {t.split()[-1] for t in named(said, "out of the view")}]
        less, without = picture("label off", *kept)
        if (off := differ(every, without)) > 5:
            fail(f"leftout: without the labels it names as not drawn, {said!r}, the picture has {off} pixels changed")
        if "not drawn" in less:
            fail(f"leftout: every label left has its place, and `png` says {less!r}")
        if differ(every, picture("label off", *kept[1:])[1]) < 20:
            fail("leftout: taking away a label drawn changes nothing: this checks nothing")

        bare, none = picture("label off", "label size 13", "style licorice", "zoom resi 57", "hide resi 57")
        said, hidden = picture("label protein and resi 57")
        if named(said, "of hidden atoms") != ["His 57"] or differ(hidden, none) > 5 or "not drawn" in bare:
            fail(f"leftout: the label of a hidden residue: {said!r}, {differ(hidden, none)} pixels of it drawn")
        said, back = picture("show resi 57 and protein", "label")
        if "not drawn" in said or differ(back, picture("label off")[1]) < 20:
            fail(f"leftout: the label of a residue shown again: {said!r}")
        said, _ = picture("style cartoon", "label protein and resi 57")
        if "not drawn" in said:
            fail(f"leftout: the label of a residue of the ribbon: {said!r}")
        said, _ = picture("zoom resn BEN", "label off", "label protein and resi 73")
        if named(said, "out of the view") != ["Ile 73"]:
            fail(f"leftout: the label of a residue far from the view: {said!r}")

        answers = say("open tryp fresh", "focus resn BEN", f"png whole {SIZE}", "view", "clip 0.2", f"png cut {SIZE}")
        if "clip cuts" in answers[2]:
            fail(f"leftout: `focus` cuts what it is given: {answers[2]!r}")
        x, y, z, a, b, c, w = map(float, re.findall(r"-?\d+(?:\.\d+)?", answers[3])[:7])
        toward = np.array([2 * (a * c - w * b), 2 * (b * c + w * a), 1 - 2 * (a * a + b * b)])  # the eye's side, in the scene's axes
        cut = int(((ben - [x, y, z]) @ toward > 0.2).sum())
        if not 0 < cut < len(ben) or f" · clip cuts {cut} of the {len(ben)} atoms selected · saved " not in answers[5]:
            fail(f"leftout: a plane that cuts {cut} of BEN's {len(ben)} atoms: {answers[5]!r}")
        poses = say("open dock fresh", "focus resn UNL", "clip resn UNL", *(line for k in range(2, 10) for line in (f"pose {k}", f"png pose{k} {SIZE}")))
        cuts = {int(m[1]): int(m[2]) for line in poses if (m := re.search(r" · pose (\d+) · .*clip cuts (\d+) of the \d+ atoms selected", line))}
        print(f"leftout: after `clip` on pose 1, the atoms cut of each other: {cuts}", flush=True)
        if not cuts or len(cuts) == 8:
            fail(f"leftout: the poses behind the plane set for pose 1: {cuts}")
    print("leftout: labels without room, hidden or out of the view, and the atoms the plane cuts, are said by the picture")
