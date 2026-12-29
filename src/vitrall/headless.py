"""Running the view in a browser without a window, for measurements and images (`vitrall check`, `bench` and `shot`).

Any Chromium-based browser with WebGPU works (Chrome, Edge, Chromium). Inside WSL the
Windows browser can be used: it reaches the server on localhost and renders on the
Windows GPU driver. Each run gets its own throw-away browser profile, and only the
processes started with that profile are stopped afterwards.

Nobody sees that browser, so none may outlive its run. A process that is killed cleans
nothing up: each browser has a guard, this module run as a process of its own
(`python -m vitrall.headless BROWSER TAG PROFILE`), which stops it then. From WSL the
guard has a process of Windows' own do it, started beforehand: once the terminal is closed,
WSL may be unable to start another.
"""
from __future__ import annotations

import contextlib
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Sequence

from .inbox import Inbox
from .shortcut import ps_quote

# Where Windows' programs are run from. From WSL a Windows drive: cmd.exe warns (in the console code page) when started
# on a WSL path.
WINDOWS_FOLDER = None if os.name == "nt" else "/mnt/c"
# A process that a terminal closed, or Ctrl+C in it, does not reach: a session of its own, on Windows a console.
APART = {"start_new_session": True, "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
PROCESSES = Path("/proc")
READY = b"ready"  # the guard's word to the process it guards
DONE = b"done"  # and that process' to its guard, at an ordinary end
LATER = 2  # seconds after which the guard looks again: a browser may have been starting as its process was killed
TRIES = 10  # how many times it does, while something is left
# What a snap or a Flatpak is started through: by its path, or by a script that names it.
SNAP = re.compile(r"/snap/bin/([\w-]+)")
FLATPAK = re.compile(r"/flatpak/exports/bin/([\w.-]+)")

# Stop-Browser: whether nothing is left. A look at the processes that fails says nothing of them, and is made again.
STOP = """\
function Stop-Browser {
  $gone = $false
  foreach ($k in 1..20) {
    try {
      $found = @(Get-CimInstance Win32_Process -Filter "%(names)s" -ErrorAction Stop | Where-Object { $_.CommandLine -match %(mark)s })
      if ($found.Count -eq 0) { $gone = $true; break }
      $found | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch { }
    Start-Sleep -Milliseconds 300
  }
  if (-not $gone) { return $false }
  foreach ($k in 1..20) {
    Remove-Item -LiteralPath %(profile)s -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath %(profile)s)) { return $true }
    Start-Sleep -Milliseconds 300
  }
  return $false
}
"""
# The guard's two processes on Windows' side. The first reads the guard's word, and ends without one when the guard, the
# terminal or WSL is gone. The second, in a console of its own, waits for the first to end and then stops the browser;
# the word ends it before. $input: PowerShell itself reads the input of a -Command, and gives its lines there.
LINK = """\
$ErrorActionPreference = 'Stop'
$held = New-Object Threading.EventWaitHandle($false, 'ManualReset', %(event)s)
$script = '$link = Get-Process -Id ' + $PID + %(away)s
$code = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
$away = Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-EncodedCommand', $code
if (-not $held.WaitOne(30000)) { $away.Kill(); exit 1 }
[Console]::Out.WriteLine('%(ready)s')
if (@($input) -contains '%(done)s') { $away.Kill() }
"""
AWAY = """
[void]$link.Handle
[void][Threading.EventWaitHandle]::OpenExisting(%(event)s).Set()
$link.WaitForExit()
%(stop)s
[void](Stop-Browser)
foreach ($k in 1..%(tries)d) {
  Start-Sleep -Seconds %(later)d
  if (Stop-Browser) { break }
}
"""


def _is_windows_exe(browser: str) -> bool:
    return os.name == "nt" or browser.lower().endswith(".exe")


def _windows_temp() -> str:
    out = subprocess.run(["cmd.exe", "/c", "echo %TEMP%"], capture_output=True, check=True, cwd=WINDOWS_FOLDER)
    return out.stdout.decode("utf-8", "replace").strip()


def _posix_temp(browser: str) -> Path:
    """The folder for the browser's profile: /tmp, but for a snap or a Flatpak, which has a /tmp of its own that this
    process does not see, the folder in the user's home that both see."""
    path = shutil.which(browser) or browser
    said = [path]
    while os.path.islink(path) and len(said) < 20:
        path = os.path.join(os.path.dirname(path), os.readlink(path))
        said.append(path)
    with contextlib.suppress(OSError), open(path, "rb") as f:
        start = f.read(4096)
        if start.startswith(b"#!"):
            said.append(start.decode("utf-8", "replace"))
    if snap := SNAP.search("\n".join(said)):
        return Path.home() / "snap" / snap[1] / "common"
    if flatpak := FLATPAK.search("\n".join(said)):
        return Path.home() / ".var" / "app" / flatpak[1] / "cache"
    return Path("/tmp")


def _mark(profile: str) -> str:
    """The regular expression, Python's and .NET's, of the command line of a process started with that very profile: it
    is the browser's option, whole, or its crash reporter's folder is in it. Chromium's own processes join their
    arguments with spaces, and Windows' quote them."""
    whole = re.escape(profile)
    return (rf"(?:^|[\s\x00\x22])--(?:user-data-dir=\x22?{whole}(?=[\s\x00\x22]|$)"
            rf"|database=\x22?{whole}[\\/])")


def _powershell(script: str) -> bool:
    """Whether the script, run by Windows' PowerShell, ended with exit code 0."""
    try:
        return subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], cwd=WINDOWS_FOLDER,
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=60, **APART).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _stop_browser(browser: str, profile: str) -> str:
    """STOP for that browser and profile."""
    names = dict.fromkeys(("msedge.exe", "chrome.exe", browser.replace("\\", "/").rsplit("/", 1)[-1].lower()))
    return STOP % {"names": " OR ".join(f"Name='{name}'" for name in names), "mark": ps_quote(_mark(profile)),
                   "profile": ps_quote(profile)}


def _running(profile: str) -> list[int] | None:
    """The processes started with that very profile; None when the system did not say."""
    mark = re.compile(os.fsencode(_mark(profile)))
    try:
        if (PROCESSES / "self" / "cmdline").is_file():
            found = []
            for each in PROCESSES.iterdir():
                if each.name.isdigit():
                    # It ended meanwhile, or it is another user's.
                    with contextlib.suppress(FileNotFoundError, ProcessLookupError, PermissionError):
                        if mark.search((each / "cmdline").read_bytes()):
                            found.append(int(each.name))
            return found
        said = subprocess.run(["ps", "-A", "-ww", "-o", "pid=", "-o", "command="], stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **APART)  # macOS
    except OSError:
        return None
    if said.returncode != 0:
        return None
    return [int(line.split()[0]) for line in said.stdout.splitlines() if mark.search(line)]


def _ended(profile: str) -> bool:
    """Stop the processes with that profile, asked first and then killed; whether they are known to be gone."""
    for number, seconds in ((signal.SIGTERM, 4), (signal.SIGKILL, 4)):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            found = _running(profile)
            if found == []:
                return True
            for pid in found or ():
                with contextlib.suppress(OSError):  # it ended meanwhile
                    os.kill(pid, number)
            time.sleep(0.1)
    return _running(profile) == []


def stop(browser: str, profile: str) -> bool:
    """Stop the processes started with that profile and, once they are gone, remove it, trying again while something
    holds a file of it. Whether nothing is left."""
    if _is_windows_exe(browser):
        return _powershell(_stop_browser(browser, profile) + "if (Stop-Browser) { exit 0 }\nexit 1\n")
    if not _ended(profile):
        return False
    for _ in range(20):
        shutil.rmtree(profile, ignore_errors=True)
        if not os.path.lexists(profile):
            return True
        time.sleep(0.2)
    return False


def _reap(process: subprocess.Popen) -> None:
    """Take the process' end whenever it comes, without waiting for it here."""
    threading.Thread(target=process.wait, daemon=True).start()


def _leave(guard: subprocess.Popen) -> None:
    """Close the guard's pipes without a word: it does the stopping, by itself."""
    guard.stdin.close()
    guard.stdout.close()
    _reap(guard)


def _start_guard(browser: str, tag: str, profile: str) -> subprocess.Popen:
    """The guard, once it has said that it is READY; SystemExit when it does not start."""
    try:
        # Run from the folder this package is in, so that Python takes this package and no module of the user's folder.
        guard = subprocess.Popen([sys.executable, "-m", "vitrall.headless", browser, tag, profile],
                                 cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **APART)
    except OSError as e:
        raise SystemExit(f"vitrall: the browser's guard did not start: {e.strerror or e}") from None
    try:
        ready = guard.stdout.readline().strip() == READY
    except BaseException:  # Ctrl+C meanwhile
        _leave(guard)
        raise
    if not ready:
        guard.communicate()
        raise SystemExit("vitrall: the browser's guard did not start: it ended at once")
    return guard


@contextlib.contextmanager
def guarded(browser: str, tag: str, profile: str):
    """The browser that the body starts with that profile is stopped as the body ends, however it does: here, or by the
    guard when this process is gone, or could not do all of it."""
    guard, gone = _start_guard(browser, tag, profile), False
    try:
        yield
    finally:
        try:
            gone = stop(browser, profile)
        finally:
            if gone:
                guard.communicate(DONE)
            else:
                _leave(guard)


def _start_link(browser: str, tag: str, profile: str) -> subprocess.Popen:
    """LINK, once the process that will stop the browser waits for its end."""
    event = ps_quote(f"Local\\{tag}")
    away = AWAY % {"event": event, "stop": _stop_browser(browser, profile), "tries": TRIES, "later": LATER}
    script = LINK % {"event": event, "away": ps_quote(away), "ready": READY.decode(), "done": DONE.decode()}
    link = subprocess.Popen(["powershell.exe", "-NoProfile", "-Command", script], cwd=WINDOWS_FOLDER,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if link.stdout.readline().strip() != READY:
        link.communicate()
        raise SystemExit(1)
    return link


def guard_browser(browser: str, tag: str, profile: str) -> None:
    """The guard's process: it waits until its input closes. With a word before, the browser is stopped already."""
    link = _start_link(browser, tag, profile) if _is_windows_exe(browser) and os.name != "nt" else None
    print(READY.decode(), flush=True)
    word = sys.stdin.read()
    if link is not None:
        link.communicate(word.encode())
        return
    if word:
        return
    stop(browser, profile)
    for _ in range(TRIES):
        time.sleep(LATER)
        if stop(browser, profile):
            return


@contextlib.contextmanager
def opened(browser: str, url: str, extra: Sequence[str] = ()):
    """The browser without a window on url, for as long as the body lasts (`guarded`): its process, on a profile of its
    own. extra: more arguments for it, which take away neither that profile nor its having no window."""
    tag = f"vitrall-{uuid.uuid4().hex[:12]}"
    windows = _is_windows_exe(browser)
    profile = f"{_windows_temp()}\\{tag}" if windows else str(_posix_temp(browser) / tag)
    args = [browser, *([] if windows else ["--enable-features=Vulkan"]), *extra,
            "--headless=new", f"--user-data-dir={profile}", "--no-first-run", "--no-default-browser-check",
            # A new profile has no password to keep: no system asks anybody for that of its keys.
            "--use-mock-keychain", "--password-store=basic",
            "--disable-extensions", "--enable-unsafe-webgpu", "--window-size=1600,900",
            # The page captures its own tab (`vitrall check`'s capture of the page) with no user gesture.
            "--auto-accept-this-tab-capture", url]
    with guarded(browser, tag, profile):
        try:
            process = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       cwd=WINDOWS_FOLDER if windows else None)
        except OSError as e:
            raise SystemExit(f"vitrall: the browser did not start: {browser}: {e.strerror or e}") from None
        _reap(process)
        yield process


def run(browser: str, url: str, inbox: Inbox, report: str, timeout: float = 600.0) -> bool:
    """Open url headless and wait until the page posts `report`; True if it did in time."""
    with opened(browser, url):
        return inbox.wait(report, timeout)


if __name__ == "__main__":
    guard_browser(*sys.argv[1:])
