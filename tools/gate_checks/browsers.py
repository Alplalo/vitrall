"""The browsers the gates open, each on a profile of its own: none outlives its gate, however the gate ends.

A gate cut short (a time limit, a terminal closed, `kill -9`) runs no `finally`, and a browser without a window is seen
by nobody. So each has a guard, a process of its own session that holds the other end of a pipe: when the gate is gone,
the pipe closes, and the guard stops that browser and removes its profile."""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

WINDOWS = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\""
GUARD = ("import sys; sys.path.insert(0, sys.argv[1]); from gate_checks import browsers\n"
         "if not sys.stdin.read(): browsers.stop(*sys.argv[2:])")


def _windows(exe: str) -> bool:
    return exe.lower().endswith(".exe")


def powershell(script: str, seconds: float = 60) -> str:
    return subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], cwd="/mnt/c", capture_output=True, text=True, errors="replace", timeout=seconds).stdout.strip()


def temporary(exe: str) -> str:
    """Where the profiles go: the temporary folder of the system the browser is of."""
    if not _windows(exe):
        return tempfile.gettempdir()
    return subprocess.run(["cmd.exe", "/c", "echo %TEMP%"], capture_output=True, text=True, cwd="/mnt/c", check=True).stdout.strip()


def running(exe: str, mark: str) -> int:
    """How many browser processes were started with that in their command line."""
    if _windows(exe):
        return int(powershell(f"@({WINDOWS} | Where-Object {{ $_.CommandLine -like '*{mark}*' }}).Count") or 0)
    return len(subprocess.run(["pgrep", "-f", mark], capture_output=True, text=True).stdout.split())


def stop(exe: str, tag: str, profile: str) -> int:
    """Stop the browser processes started with that profile and remove it, once they are gone; how many there were."""
    found = _stop(exe, tag, profile)
    if guard := GUARDS.pop(tag, None):
        guard.communicate("done")
    return found


def _stop(exe: str, tag: str, profile: str) -> int:
    if _windows(exe):
        done = powershell(f"$of = {{ @({WINDOWS} | Where-Object {{ $_.CommandLine -like '*{tag}*' }}) }}; $n = (& $of).Count; "
                          "foreach ($k in 1..20) { $p = & $of; if (-not $p.Count) { break }; "
                          "$p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 300 }; "
                          f"foreach ($k in 1..20) {{ if (-not (Test-Path -LiteralPath '{profile}')) {{ break }}; "
                          f"Remove-Item -LiteralPath '{profile}' -Recurse -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300 }}; $n", 120)
        last = done.splitlines()[-1:] or ["0"]
        return int(last[0]) if last[0].isdigit() else 0
    found = running(exe, tag)
    subprocess.run(["pkill", "-f", tag])
    for _ in range(20):
        shutil.rmtree(profile, ignore_errors=True)
        if not Path(profile).exists() and not running(exe, tag):
            break
        time.sleep(.3)
    return found


GUARDS: dict[str, subprocess.Popen] = {}


def own_profile(exe: str, kind: str) -> tuple[str, str]:
    """A profile of its own for a browser about to be opened: its tag, that the browser's command line then has, and its
    folder. stop() ends it; when this process is gone without having done so, its guard does."""
    tag, folder = f"vitrall-{kind}-{uuid.uuid4().hex[:10]}", temporary(exe)
    profile = f"{folder}\\{tag}" if _windows(exe) else str(Path(folder) / tag)
    GUARDS[tag] = subprocess.Popen([sys.executable, "-B", "-c", GUARD, str(Path(__file__).resolve().parents[1]), exe, tag, profile],
                                   stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, text=True)
    return tag, profile
