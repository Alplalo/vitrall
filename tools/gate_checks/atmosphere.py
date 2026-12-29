"""The gate `atmosphere`: the three looks of a picture, clear, warm and night.

Each has its background; its ribbon and surface fade about the middle of the picture, whatever their depth, and the atoms drawn do not;
a translucent ribbon in them lets through what its opacity says, once, its edges denser. In the other looks a translucent ribbon counts
its two faces, as ever, and nothing fades by where it is. A look set in a session comes back with it."""
from __future__ import annotations

import concurrent.futures
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
GROUNDS = {"clear": (255, 255, 255), "warm": (250, 246, 238), "night": (14, 19, 29)}
VIEW = "style cartoon", "color #000000, all, cartoon", "zoom chain A and resn HEM"


def check(gates) -> None:
    gates.bundle()
    exe = gates.browser()
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-atmosphere-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        env = {key: value for key, value in gates.environment().items() if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")}

        def shot(name: str, lines: tuple[str, ...]) -> tuple[np.ndarray, str]:
            words = [word for line in lines for word in ("-c", line)]
            done = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "shot", str(PDB / "4HHB.pdb"), *words, "-o", f"{name}.png",
                                   "--size", "1600x900", "--browser", exe], cwd=folder, env=env | {"VITRALL_STATE": str(folder / name)}, text=True,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=150)
            if done.returncode:
                fail(f"atmosphere: {lines}: exit {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return read_png(folder / f"{name}.png")[:, :, :3].astype(int), done.stdout

        def dark(picture: np.ndarray, ground: tuple[int, int, int]) -> np.ndarray:
            """How far each pixel is from the background, 0 to 1 (1: as far as black from white)."""
            return np.abs(picture - np.array(ground)).sum(-1) / 765

        def fades(look: str) -> str:
            ground = GROUNDS.get(look, (255, 255, 255))
            ink = "#ffffff" if look == "night" else "#000000"
            picture, said = shot(f"fade-{look}", (f"look {look}", "outline off", "shadows off", VIEW[0], f"color {ink}, all, cartoon", VIEW[2]))
            kinds, times = np.unique(picture.reshape(-1, 3), axis=0, return_counts=True)
            there = [int(v) for v in kinds[times.argmax()]]
            if look in GROUNDS and max(abs(a - b) for a, b in zip(there, ground)) > 3:
                fail(f"atmosphere: the background of `look {look}` is {there}, not {ground}")
            high, wide = picture.shape[:2]
            y, x = np.mgrid[:high, :wide]
            far = np.hypot(x - wide / 2, y - high / 2) / (high / 2)
            shown = dark(picture, ground)
            near, away = (float(np.percentile(shown[where & (shown > 0.02)], 90)) for where in (far < 0.4, far > 1.6))
            most = 0.85 if look == "night" else 0.5  # what is left of a white ribbon shows more on a dark ground
            if look in GROUNDS and away > most * near or look not in GROUNDS and away < 0.7 * near:
                fail(f"atmosphere: `look {look}`: the ribbon is {near:.2f} dark by the middle and {away:.2f} by the corners")
            if look in GROUNDS:
                again = tuple(w for w in shlex.split(said.rsplit("again · ", 1)[1])[2:] if w != "-c")
                if (np.abs(shot(f"again-{look}", again)[0] - picture).sum(-1) > 60).mean() > 0.01:  # its view is rounded
                    fail(f"atmosphere: the line `shot` gives for a picture in `look {look}` gives another")
            return f"{look}: the ribbon {near:.2f} by the middle, {away:.2f} by the corners"

        def atoms_stay() -> None:
            """A magenta residue alone, in the middle and one and a half halves of the height off it: as bright there."""
            x, y, z = at = [float(v) for v in middle_of(PDB / "4HHB.pdb", "A", 87)]
            off = 1.5 * 60 * np.tan(np.radians(15))  # from 60 Å, a view 30° high
            seen = {}
            for name, target in (("middle", at), ("side", (x - off, y, z))):
                picture = shot(f"atoms-{name}", ("look clear", "style spacefill", "hide not (chain A and resi 87)", "color #ff00ff, all, atoms",
                                                 "view {:.3f} {:.3f} {:.3f} 0 0 0 1 60".format(*target)))[0]
                pink = (picture[:, :, 0] > picture[:, :, 1] + 25) & (picture[:, :, 2] > picture[:, :, 1] + 25)
                place = np.flatnonzero(pink.any(0)).mean() if pink.sum() > 200 else -1
                if not (abs(place - 800) < 60 if name == "middle" else place > 1350):
                    fail(f"atmosphere: the residue is not where it is looked for, in the {name}: column {place:.0f} of 1600")
                seen[name] = float(np.percentile(dark(picture, (255, 255, 255))[pink], 50))
            if min(seen.values()) < 0.25 or abs(seen["middle"] - seen["side"]) > 0.05:
                fail(f"atmosphere: an atom drawn is not as bright away from the middle: {seen}")

        def glass(look: str) -> float:
            """What a black ribbon at 50 % hides, of what it hides opaque, where it is one ribbon deep: about half by one of its faces,
            three quarters by both."""
            through, whole = (dark(shot(f"glass-{look}-{part}", (f"look {look}", "outline off", "shadows off", "style cartoon", "hide not (chain A and resi 118-138)",
                                                                 "color #000000, all, cartoon", "zoom chain A and resi 118-138", f"opacity {part}, all, cartoon"))[0], (255, 255, 255))
                              for part in (50, 100))
            return float(np.percentile((through / np.maximum(whole, 1e-3))[whole > 0.3], 25))

        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            faded = [pool.submit(fades, look) for look in (*GROUNDS, "studio")]
            stay, through = pool.submit(atoms_stay), {look: pool.submit(glass, look) for look in ("clear", "studio")}
            for job in faded:
                print(f"atmosphere: {job.result()}", flush=True)
            stay.result()
            twice = {look: job.result() for look, job in through.items()}
        print(f"atmosphere: a ribbon at 50 % hides, of what it hides opaque: {twice}")
        if not 0.45 < twice["clear"] < 0.64 or twice["studio"] < 0.7:
            fail(f"atmosphere: a ribbon at 50 % counts both its faces in studio (three quarters), one in clear (half): it hides {twice}")
    print("atmosphere: clear, warm and night fade the ribbon about the middle and leave the atoms; their glass ribbon counts once")


def middle_of(entry: Path, chain: str, residue: int) -> np.ndarray:
    """The middle of a residue's atoms, by the columns of its PDB file."""
    rows = [line for line in entry.read_text().splitlines() if line.startswith("ATOM") and line[21] == chain and int(line[22:26]) == residue]
    return np.array([[float(line[k:k + 8]) for k in (30, 38, 46)] for line in rows]).mean(0)
