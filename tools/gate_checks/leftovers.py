"""The gate `leftovers`: nothing vitrall opened is left running, or on the disk, however it ends.

A window is closed with its own ✕, not by stopping its processes: vitrall ends and no process of the browser stays. The
terminal is closed with the window open: vitrall ends, and the window, which is the person's, leaves nothing once closed.
`vitrall check`, whose browser nobody sees, is stopped in every way there is, a terminal closed and `kill -9` among them,
and `vitrall bench` runs to its end: its browser and its profile go. Last, a gate is killed: the gates' own browsers too."""
from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import browsers
from .common import GateFailure, ROOT, fail

GONE = 20  # seconds within which all of it is gone
AWAY = "--window-position=-32000,-32000"  # a real window, out of the screens


def _profile_of(exe: str, mark: str) -> tuple[str, str]:
    """The profile, and its folder's name, of the browser started on that address."""
    if exe.lower().endswith(".exe"):
        line = browsers.powershell(f"({browsers.WINDOWS} | Where-Object {{ $_.CommandLine -like '*{mark}*' }} | Select-Object -First 1).CommandLine")
    else:
        line = subprocess.run(["pgrep", "-af", mark], capture_output=True, text=True).stdout
    profile = line.split("--user-data-dir=", 1)[1].split('"')[0].split(" --")[0].strip()
    return profile, profile.replace("\\", "/").rsplit("/", 1)[-1]


def _there(exe: str, profile: str) -> bool:
    return browsers.powershell(f"Test-Path -LiteralPath '{profile}'") == "True" if exe.lower().endswith(".exe") else Path(profile).exists()


def _close(exe: str, tag: str) -> int:
    """The windows of that profile closed as their ✕ does; how many."""
    if not exe.lower().endswith(".exe"):
        fail("leftovers: closing a window by its own button is written for Windows' browsers alone")
    return int(browsers.powershell(f"$n = 0; {browsers.WINDOWS} | Where-Object {{ $_.CommandLine -like '*{tag}*' }} | ForEach-Object {{ $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; "
                                   "if ($p -and $p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $n++ } }; $n") or 0)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _until(what: str, test, seconds: float):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if got := test():
            return got
        time.sleep(.5)
    fail(f"leftovers: {what} within {seconds:.0f} s")


def check(gates) -> None:
    exe, folder = gates.browser(), Path(tempfile.mkdtemp(prefix="vitrall-leftovers-"))
    command = [sys.executable, "-B", "-m", "vitrall.cli"]
    base = {k: v for k, v in gates.environment().items() if k not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")}
    cage = ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb"

    def window(how: str) -> str:
        tag, profile = browsers.own_profile(exe, "left")
        state = folder / how
        env = base | {"VITRALL_STATE": str(state), "VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": AWAY}
        said = folder / f"{how}.txt"
        with said.open("w") as out:
            process = subprocess.Popen([*command, str(cage), "--browser", exe], cwd=folder, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            _until(f"{how}: the view does not answer", lambda: subprocess.run([*command, "cmd", "objects"], cwd=folder, env=env, capture_output=True, text=True, timeout=60)
                   .stdout.startswith("1L2Y ("), 60)
            if how == "terminal":
                os.killpg(process.pid, signal.SIGHUP)
                _until(f"{how}: vitrall goes on without its terminal", lambda: process.poll() is not None, GONE)
            if _close(exe, tag) < 1:
                fail(f"leftovers: {how}: no window of its own to close")
            _until(f"{how}: vitrall does not end with its window", lambda: process.poll() is not None, GONE)
            _until(f"{how}: its window closed, processes of the browser stay", lambda: browsers.running(exe, tag) == 0, GONE)
            if left := [p.name for p in state.rglob("*") if p.is_file()]:
                fail(f"leftovers: {how}: vitrall leaves {left}; it said {said.read_text()[-600:]!r}")
            return f"a window, {how}"
        finally:
            if process.poll() is None:
                process.kill()
            browsers.stop(exe, tag, profile)

    def hidden(how: str, stop: int | None) -> str:
        port = _free_port()
        options = ["--browser", exe, "--port", str(port), "--results", str(folder / how), "--structure", f"cage={cage}"]
        words = ["check", *options] if stop else ["bench", *options, "--plan", str(folder / "plan.json"), "--timeout", "8"]
        with (folder / f"{how}.txt").open("w") as out:
            process = subprocess.Popen([*command, *words], cwd=folder, env=base, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
        profile = tag = ""
        try:
            _until(f"{how}: no browser", lambda: browsers.running(exe, f":{port}/") > 0, 40)
            profile, tag = _profile_of(exe, f":{port}/")
            if stop:
                time.sleep(3)
                os.kill(process.pid, stop)
            _until(f"{how}: `vitrall {words[0]}` does not end", lambda: process.poll() is not None, 60)
            _until(f"{how}: `vitrall {words[0]}` ended, its hidden browser goes on", lambda: browsers.running(exe, tag) == 0, GONE)
            _until(f"{how}: `vitrall {words[0]}` leaves its profile {profile}", lambda: not _there(exe, profile), GONE)
            return f"`vitrall {words[0]}`, {how}"
        finally:
            if process.poll() is None:
                process.kill()
            if tag:
                browsers.stop(exe, tag, profile)

    def killed_gate() -> str:
        script = (f"import sys, time; sys.path.insert(0, {str(ROOT / 'tools')!r}); import gates\n"
                  f"with gates.served_view([('cage', {str(cage)!r})], (), {str(folder / 'gate')!r}): print('up', flush=True); time.sleep(99)")
        process = subprocess.Popen([sys.executable, "-B", "-c", script], stdout=subprocess.PIPE, text=True, start_new_session=True)
        try:
            while (line := process.stdout.readline()).strip() != "up":
                if not line:
                    fail("leftovers: the gate to kill did not start")
            url = json.loads(next(p for p in (folder / "gate").rglob("*") if p.is_file()).read_text())["url"]
            _, tag = _profile_of(exe, f":{url.split(':')[2].split('/')[0]}/")
            os.killpg(process.pid, signal.SIGKILL)
            _until("a gate killed leaves its browser", lambda: browsers.running(exe, tag) == 0, GONE)
            return "a gate killed"
        finally:
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGKILL)

    try:
        (folder / "plan.json").write_text("[]")
        cases = [lambda: window("closed"), lambda: window("terminal"), lambda: hidden("stopped", signal.SIGTERM), lambda: hidden("terminal closed", signal.SIGHUP),
                 lambda: hidden("killed", signal.SIGKILL), lambda: hidden("to its end", None), killed_gate]
        with ThreadPoolExecutor(4) as pool:
            wrong = []
            for done in [pool.submit(case) for case in cases]:
                try:
                    print(f"leftovers: {done.result()}: nothing stays", flush=True)
                except GateFailure as e:
                    wrong.append(str(e))
        if wrong:
            raise GateFailure("\n".join(wrong))
    finally:
        shutil.rmtree(folder, ignore_errors=True)
