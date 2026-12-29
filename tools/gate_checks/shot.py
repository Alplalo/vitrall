"""The gate `shot`: a picture and its card from a shell, without a window of anyone's.

`vitrall shot FILE... -c LINE... -o PICTURE.png`: each line's answer, the picture of the size asked for, its card, and the line that opens
the same view, which gives the same picture again; two files stand together, and one that cannot is said; a line that fails, a file that
is not there, the time over and a browser without WebGPU end it with exit 1, without a picture and leaving one that was there as it was;
nothing of it is left running nor on the disk, killed or not; two at once do not meet, and it writes no serve file."""
from __future__ import annotations

import re
import shlex
import signal
import struct
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

import numpy as np

from . import browsers
from .common import ROOT, fail, read_png
from .leftovers import _there

PDB = ROOT / "tests" / "data" / "pdb"
ELSEWHERE = ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")
CHROMES = re.compile(r"\.?(?:org\.chromium|com\.google|com\.microsoft)\.")  # what the browser itself puts in the temporary folder


def check(gates) -> None:
    gates.bundle()
    exe, tag = gates.browser(), f"vitrall-gate-{uuid.uuid4().hex[:12]}"  # the tag: an option no browser knows, by which this gate's are told
    begun: list[subprocess.Popen] = []
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-shot-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        for entry in ("3PTB", "1BNA", "4HHB"):
            (folder / f"{entry}.pdb").write_bytes((PDB / f"{entry}.pdb").read_bytes())
        (folder / "poses.pdbqt").write_bytes((gates.POSE_FIXTURES / "benzamidine_vina_out.pdbqt").read_bytes())
        (folder / "tmp").mkdir()
        given = {path.name for path in folder.iterdir()}
        env = {key: value for key, value in gates.environment().items() if key not in ELSEWHERE}
        env |= {"VITRALL_STATE": str(folder / "state"), "TMPDIR": str(folder / "tmp"), "VITRALL_BROWSER_ARGS": f"--{tag}"}

        def start(*words: str, **more) -> subprocess.Popen:
            """`vitrall WORDS`; a shot in the gates' own browser."""
            own = ["--browser", exe] if words[0] == "shot" and "--help" not in words else []
            begun.append(subprocess.Popen([sys.executable, "-B", "-m", "vitrall.cli", *words, *own], cwd=folder, env=env | more, text=True,
                                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE))
            return begun[-1]

        def end(process: subprocess.Popen, seconds: float = 150) -> tuple[int, str, str]:
            try:
                out, err = process.communicate(timeout=seconds)
            except subprocess.TimeoutExpired:
                fail(f"shot: it does not end within {seconds:.0f} s: {process.args[4:]}")
            return process.returncode, out, err

        def shot(*words: str, **more) -> tuple[int, str, str, float]:
            at = time.monotonic()
            return *end(start("shot", *words, **more)), time.monotonic() - at

        def profile() -> str:
            """The profile of this gate's browser that runs now; "" while none does."""
            if exe.lower().endswith(".exe"):
                said = browsers.powershell(f"({browsers.WINDOWS} | Where-Object {{ $_.CommandLine -like '*{tag}*' }} | Select-Object -First 1).CommandLine")
            else:
                every = subprocess.run(["ps", "-A", "-ww", "-o", "command="], capture_output=True, text=True).stdout.splitlines()
                said = next((line for line in every if tag in line), "")
            return said.partition("--user-data-dir=")[2].split('"')[0].split(" --")[0].strip()

        def left(profiles: list[str]) -> list[str]:
            """What is still there of the shots: a browser, one of those profiles or its guard, a file of theirs."""
            guards = [line for line in subprocess.run(["ps", "-A", "-ww", "-o", "command="], capture_output=True, text=True).stdout.splitlines()
                      if " vitrall.headless " in line and any(line.rstrip().endswith(each) for each in profiles)]
            return ([f"{n} processes of its browser"] if (n := browsers.running(exe, tag)) else []) + guards + [each for each in profiles if _there(exe, each)] \
                + [str(path) for path in (folder / "tmp").iterdir() if not CHROMES.match(path.name)] + [str(path) for path in (folder / "state").rglob("*") if path.is_file()]

        def gone(profiles: list[str], when: str) -> None:
            until = time.monotonic() + 40
            while (rest := left(profiles)) and time.monotonic() < until:
                time.sleep(1)
            if rest:
                fail(f"shot: {when}, left behind: {rest}")

        try:
            # A picture, its answers and its card; it writes no serve file, by which `vitrall cmd` would find it.
            ligand = ("-c", "focus resn BEN", "-c", "near resn BEN, 3", "-c", "view")
            process, first = start("shot", "3PTB.pdb", *ligand, "-o", "one.png", "--size", "800x600"), ""
            while process.poll() is None:
                if found := [str(path) for path in (folder / "state").rglob("*") if path.is_file()]:
                    fail(f"shot: it writes {found}: `vitrall cmd` finds it")
                first = first or profile()
                time.sleep(0.1)
            code, out, err = end(process)
            if code or err:
                fail(f"shot: exit {code}: {out!r} {err!r}")
            if not first:
                fail(f"shot: no browser of its own was seen, started with the options of VITRALL_BROWSER_ARGS (--{tag})")
            for part in ("> focus resn BEN\nfocus · 9 atoms · ", "> near resn BEN, 3\nnear · 2 residues within 3 Å", "\none.png · 800×600",
                         "\nof · A:BEN 1 · 9 atoms\n", "\nseen · ", "\nbeside, not drawn · ", "\nothers alike · none\n", "\nagain · vitrall 3PTB.pdb -c 'focus resn BEN' "):
                if part not in out:
                    fail(f"shot: {part!r} is not in its answer {out!r}")
            camera = re.search("\nview · (.+) · (.+) · (.+)\n", out)  # as the view answers it, and as the line gives it back
            if not camera or not out.endswith(f" -c 'view {' '.join(camera.groups())}'\n"):
                fail(f"shot: the line for the same view ends in another camera than {camera and camera[0]!r}: {out!r}")
            one = read_png(folder / "one.png")[:, :, :3].astype(int)
            if one.shape != (600, 800, 3) or (one.std(axis=(0, 1)) < 5).all():
                fail(f"shot: the picture is {one.shape}, of one colour")
            gone([first], "once it has ended")

            # The line it gives opens the same view, in a window of another shape too: this narrower picture is the middle of that one.
            words = shlex.split(out.rsplit("again · ", 1)[1])[1:]
            code, twice, err, _ = shot(*words, "-o", "two.png", "--size", "500x600")
            if code:
                fail(f"shot: the line it gives for the same view: exit {code}: {twice!r} {err!r}")
            two = read_png(folder / "two.png")[:, :, :3].astype(int)
            if float((np.abs(one[:, 150:650] - two).sum(-1) > 45).mean()) > 0.004 or re.findall("\nseen · .*", twice) != re.findall("\nseen · .*", out):
                fail(f"shot: the line it gives for the same view gives another: {twice!r} {err!r}")

            # Two at once: one of two files together and a third that cannot stand beside them; one without -o, whose lines save a picture.
            both = [start("shot", "3PTB.pdb", "1BNA.pdb", "poses.pdbqt", "-c", "objects", "-c", "select nucleic", "-o", "together.png"),
                    start("shot", "4HHB.pdb", "-c", "objects", "-c", "png mine 64 64")]
            said = [end(process) for process in both]
            if [code for code, _, _ in said] != [0, 0] or "3PTB (structure, 1701 atoms), 1BNA (structure, 566 atoms)\n" not in said[0][1]:
                fail(f"shot: two at once: {said}")
            if "\nnot shown · poses (poses)" not in f"\n{said[0][1]}":
                fail(f"shot: a file that is not in the picture is not said: {said[0][1]!r}")
            if struct.unpack(">II", (folder / "together.png").read_bytes()[16:24]) != (1600, 900):
                fail("shot: without --size the picture is not of 1600x900")
            if said[1][1].count("\n") != 4 or "4HHB (structure, 4779 atoms)" not in said[1][1]:
                fail(f"shot: without -o: {said[1]}")
            if not (folder / said[1][1].strip().rsplit(" · saved ", 1)[-1]).is_file():
                fail(f"shot: the picture a line saved is not where it says: {said[1][1]!r}")

            # With nothing selected, of another shape (no window of a browser is under 500 wide): the whole of it is in the picture, so its two
            # sides are the background, alike.
            code, out, err, _ = shot("3PTB.pdb", "-o", "bare.png", "--size", "600x1200")
            if code or "nothing is selected" not in out:
                fail(f"shot: with nothing selected: {out!r} {err!r}")
            bare = read_png(folder / "bare.png")[:, :, :3].astype(int)
            if (uneven := int((np.abs(bare[:, :2] - bare[:, :-3:-1]).sum(-1) > 45).sum())) > 8:
                fail(f"shot: a picture of 600x1200 is framed for another shape: it is cut at its sides ({uneven} pixels)")

            # What fails: no picture, the one there untouched, exit 1, and which line.
            before = (folder / "one.png").read_bytes()
            refused = r"^vitrall shot: line 2: 'resn' needs at least one value\nselect resn\n {11}\^$"
            for words, why, least in ((("3PTB.pdb", "-c", "objects", "-c", "select resn", "-c", "view", "-o", "one.png"), refused, None),
                                      (("3PTB.pdb", "-c", "pose 4", "-o", "one.png"), "line 1: ", None), (("none.pdb", "-o", "one.png"), "none.pdb", 5),
                                      (("4HHB.pdb", "-o", "one.png", "--timeout", "0.5"), r"0\.5 s", 40),
                                      (("3PTB.pdb", "-o", "nowhere/one.png"), "nowhere", 5), (("3PTB.pdb", "-o", "one.png", "--size", "9x9"), "--size", 5)):
                code, out, err, took = shot(*words)
                if code != 1 or not re.search(why, err, re.M) or "again" in out or "> view" in out or "Traceback" in err or (least and took > least):
                    fail(f"shot: {words}: exit {code} after {took:.0f} s: {out!r} {err!r}, not {why!r}")
            code, out, err, took = shot("3PTB.pdb", "-o", "one.png", "--timeout", "90", VITRALL_BROWSER_ARGS=f"--{tag} --disable-gpu --disable-software-rasterizer")
            if code != 1 or "WebGPU" not in err or took > 60:
                fail(f"shot: without WebGPU: exit {code} after {took:.0f} s: {out!r} {err!r}")
            if (folder / "one.png").read_bytes() != before:
                fail("shot: a shot that failed changed the picture that was there")
            gone([], "once those that fail have ended")

            # Told to end as it works, its browser running: nothing is left either.
            process, last = start("shot", "4HHB.pdb", *(word for _ in range(200) for word in ("-c", "surface all", "-c", "surface off")), "-o", "never.png"), ""
            until = time.monotonic() + 60
            while not last and time.monotonic() < until and process.poll() is None:
                time.sleep(0.3)
                last = profile()
            time.sleep(3)
            if not last or process.poll() is not None:
                fail(f"shot: the one to end was not running: {end(process, 5) if process.poll() is not None else 'no browser of its own'}")
            process.send_signal(signal.SIGTERM)  # as Ctrl+C, which a gate started in the background may have been told to ignore
            code, _, err = end(process, 60)
            if not code or "Traceback" in err:
                fail(f"shot: told to end: exit {code}: {err[-600:]!r}")
            gone([last], "told to end")
            if extra := {path.name for path in folder.iterdir()} - given - {"state", "results", "one.png", "two.png", "together.png", "bare.png"}:
                fail(f"shot: left beside the pictures: {sorted(extra)}")

            helps = [end(start(*words)) for words in (("--help",), ("shot", "--help"))]
            if any(code for code, _, _ in helps) or not re.search(r"^ +shot ", helps[0][1], re.M) or "-c help" not in helps[1][1]:
                fail(f"shot: its help: {helps}")
        finally:
            for process in begun:  # one still running when the gate fails: its guard then stops its browser
                if process.poll() is None:
                    process.kill()
                    process.communicate()
    print("shot: a picture and what it shows from a shell, the line that opens the same view, and nothing left behind")
