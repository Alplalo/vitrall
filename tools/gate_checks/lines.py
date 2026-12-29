"""The gate `lines`: `vitrall FILE... -c LINE...` opens a view already prepared.

The lines run in the window once its files stand together, in their order, each answered in the terminal, and stop at the first that
fails, saying which and where, the window left open; the view they leave is that of the same lines typed. A window closed or vitrall
told to end while they run ends it as ever, and a page that cannot draw is said once."""
from __future__ import annotations

import contextlib
import re
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from . import browsers
from .common import ROOT, fail

PDB = ROOT / "tests" / "data" / "pdb"
# How many atoms each has; the big ones twice, enough to take a while to stand together.
FILES = {"3PTB": 1701, "4HHB": 4779, "6LU7": 2500, "1BNA": 566, "./4HHB": 4779, "./6LU7": 2500}
ELSEWHERE = ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")  # what would make it a window of another computer's
COMMAND = [sys.executable, "-B", "-m", "vitrall.cli"]


def check(gates) -> None:
    gates.bundle()
    exe = gates.browser()
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-lines-", ignore_cleanup_errors=True) as home:
        folder = Path(home)
        for entry in {Path(entry).name for entry in FILES}:
            (folder / f"{entry}.pdb").write_bytes((PDB / f"{entry}.pdb").read_bytes())
        base = {key: value for key, value in gates.environment().items() if key not in ELSEWHERE}

        @contextlib.contextmanager
        def window(name: str, *words: str, more: str = ""):
            """`vitrall WORDS` in a window of its own: the process, its environment, what it has said on stdout and on stderr so far,
            and what closes its window. Both end with the body."""
            tag, profile = browsers.own_profile(exe, "lines")
            env = base | {"VITRALL_STATE": str(folder / name), "VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": f"--headless=new {more}"}
            out, wrong = folder / f"{name}.out", folder / f"{name}.err"
            with out.open("w") as a, wrong.open("w") as b:
                process = subprocess.Popen([*COMMAND, *words, "--browser", exe], cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=a, stderr=b)
            try:
                yield process, env, out.read_text, wrong.read_text, lambda: browsers.stop(exe, tag, profile)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                browsers.stop(exe, tag, profile)

        def until(test, process, seconds: float = 90) -> bool:
            end = time.monotonic() + seconds
            while not (got := test()) and time.monotonic() < end and process.poll() is None:
                time.sleep(0.3)
            return bool(got or test())

        def ends(process, seconds: float) -> bool:
            with contextlib.suppress(subprocess.TimeoutExpired):
                process.wait(timeout=seconds)
            return process.poll() is not None

        # In a window, its files together; it stays open after a line that fails, and says which, counted as they were given.
        lines = ("objects", "# a note", "", "select nucleic", "frobnicate", "select none")
        with window("given", *(f"{entry}.pdb" for entry in FILES), *(word for line in lines for word in ("-c", line))) as (process, env, said, wrong, _):
            until(lambda: "^" in wrong(), process)
            if not re.search(r"^vitrall: line 5: unknown command 'frobnicate'.*\nfrobnicate\n\^$", wrong(), re.M):
                fail(f"lines: `vitrall FILE -c` with a line that is none says {wrong()!r}, and {said()!r}")
            after = subprocess.run([*COMMAND, "cmd", "selection"], cwd=folder, env=env, capture_output=True, text=True)
            if process.poll() is not None or "selection · nucleic · 486 atoms" not in after.stdout:
                fail(f"lines: the window after its lines: {after.stdout!r} {after.stderr!r}")
            together = ", ".join(f"{Path(entry).name}{'_2' if '/' in entry else ''} (structure, {n} atoms)" for entry, n in FILES.items())
            if f"> objects\n{together}\n> select nucleic\n" not in said() or "> select none" in said():
                fail(f"lines: the lines given with the files are answered {said()!r}")
            process.send_signal(signal.SIGTERM)  # as Ctrl+C, which a gate started in the background may have been told to ignore
            if not ends(process, 20):
                fail("lines: vitrall told to end after its lines goes on")

        # While they run, its window closed ends vitrall as ever (some ten seconds), and so does being told to.
        busy = [word for _ in range(200) for word in ("-c", "surface all", "-c", "surface off")]
        for how in ("its window closed", "told to end"):
            with window(how.split()[0], "4HHB.pdb", *busy) as (process, env, said, wrong, close):
                if not until(lambda: "> surface all\nsurface · all" in said(), process):
                    fail(f"lines: no line answered as it ends: {said()!r} {wrong()!r}")
                if how == "told to end":
                    process.send_signal(signal.SIGTERM)
                else:
                    close()
                if not ends(process, 40) or process.returncode or "Traceback" in wrong():
                    fail(f"lines: while its lines run, {how}: exit {process.returncode} {wrong()[-600:]!r}")

        # A page that cannot draw: said, once, and vitrall can be ended.
        with window("blind", "1BNA.pdb", "-c", "objects", more="--disable-gpu --disable-software-rasterizer") as (process, env, said, wrong, _):
            if not until(lambda: "the lines were not run" in wrong(), process, 60):
                fail(f"lines: without WebGPU: {said()!r} {wrong()!r}")
            if "WebGPU" not in wrong() or wrong().count("the lines were not run") != 1 or "> objects" in said() or process.poll() is not None:
                fail(f"lines: without WebGPU: exit {process.poll()}: {said()!r} {wrong()!r}")
            process.send_signal(signal.SIGTERM)
            if not ends(process, 20):
                fail("lines: vitrall told to end, its page unable to draw, goes on")
    print("lines: the lines given with the files run once these stand together, are answered, and stop at the first that fails; nothing hangs meanwhile")
