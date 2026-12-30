"""Opening the view in the user's browser, for `vitrall serve --open`.

The view needs WebGPU, and a browser with graphics acceleration turned off offers WebGPU
without an adapter. A page cannot change that setting, so --open starts a Chromium-based
browser (Chrome, Edge or Chromium) in its own app window with a profile of Vitrall's, where
acceleration is on by default. That profile persists between runs and is never the user's
own. Inside WSL the Windows browser is used: it reaches the server on localhost. The window
also asks for the dedicated graphics card, where there are two. What the view then reports of
its WebGPU is said here too, with what to do when it has none, or when no page comes.
"""
from __future__ import annotations

import glob
import os
import posixpath
import shlex
import shutil
import subprocess
import sys

WSL_BROWSERS = ("/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
                "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe",
                "/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
                "/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe")
WSL_EDGE_CORE = "/mnt/c/Program Files (x86)/Microsoft/EdgeCore/*/msedge.exe"
LINUX_BROWSERS = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
                  "microsoft-edge-stable")
MACOS_BROWSERS = ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                  "/Applications/Chromium.app/Contents/MacOS/Chromium")
WINDOWS_BROWSERS = ("Google\\Chrome\\Application\\chrome.exe", "Microsoft\\Edge\\Application\\msedge.exe")
WINDOWS_ROOTS = ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")
PROFILE = ("vitrall", "browser-profile")
# On Windows, Chrome and Edge give WebGPU the adapter of all their work, generally a laptop's integrated card,
# whatever the page's powerPreference; this switch makes them use the high-performance one. One card: no effect.
HIGH_PERFORMANCE_GPU = "--force-high-performance-gpu"


def _exists(path: str) -> bool:
    return os.path.isfile(path)


def _os_release() -> str:
    try:
        with open("/proc/sys/kernel/osrelease", encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def is_wsl() -> bool:
    """Linux inside WSL: its kernel says so, or WSL named the distribution."""
    return sys.platform == "linux" and ("microsoft" in _os_release().lower() or bool(os.environ.get("WSL_DISTRO_NAME")))


def _windows_exe_from_wsl(browser: str) -> bool:
    return is_wsl() and browser.lower().endswith(".exe")


def _version(text: str) -> tuple[int, ...] | None:
    parts = text.split(".")
    return tuple(int(p) for p in parts) if all(p.isdigit() for p in parts) else None


def _newest_edge_core() -> str | None:
    """The msedge.exe of the highest EdgeCore version folder (dotted integers), if any; glob finds only files
    that exist."""
    versions = []
    for path in glob.glob(WSL_EDGE_CORE):
        version = _version(os.path.basename(os.path.dirname(path)))
        if version is not None:
            versions.append((version, path))
    return max(versions)[1] if versions else None


def find_browser() -> str | None:
    """The first Chromium-based browser found where this platform installs them, or None."""
    if is_wsl():
        for candidate in WSL_BROWSERS:
            if _exists(candidate):
                return candidate
        return _newest_edge_core()
    if sys.platform.startswith("linux"):
        for name in LINUX_BROWSERS:
            found = shutil.which(name)
            if found:
                return found
        return None
    if sys.platform == "darwin":
        candidates = list(MACOS_BROWSERS)
    elif sys.platform == "win32":
        candidates = [f"{os.environ[root]}\\{browser}" for browser in WINDOWS_BROWSERS for root in WINDOWS_ROOTS
                      if os.environ.get(root)]
    else:
        return None
    return next((candidate for candidate in candidates if _exists(candidate)), None)


def _windows_local_app_data() -> str:
    # Run from a Windows drive: cmd.exe warns (in the console code page) when started on a WSL path.
    # /u makes cmd.exe write UTF-16LE to the pipe, so a user folder with non-ASCII letters survives whatever
    # the console code page is.
    out = subprocess.run(["cmd.exe", "/u", "/c", "echo %LOCALAPPDATA%"], capture_output=True, check=True,
                         cwd="/mnt/c")
    return out.stdout.decode("utf-16-le", "replace").strip()


def profile_dir(browser: str) -> str:
    """Vitrall's own browser profile: VITRALL_BROWSER_PROFILE when set, else a folder of Vitrall's in the
    platform's place for application data (Windows' for a Windows browser from WSL)."""
    given = os.environ.get("VITRALL_BROWSER_PROFILE")
    if given is not None:
        return given
    if _windows_exe_from_wsl(browser):
        return _windows_local_app_data() + "\\" + "\\".join(PROFILE)
    if sys.platform == "win32":
        return os.environ["LOCALAPPDATA"] + "\\" + "\\".join(PROFILE)
    # macOS and Linux paths: posixpath, which is what os.path is there.
    if sys.platform == "darwin":
        return posixpath.join(posixpath.expanduser("~"), "Library", "Application Support", *PROFILE)
    data = os.environ.get("XDG_DATA_HOME") or posixpath.join(posixpath.expanduser("~"), ".local", "share")
    return posixpath.join(data, *PROFILE)


NO_ADAPTER = "no WebGPU adapter"


def cannot_draw(report) -> str | None:
    """Why the page that reports its WebGPU state cannot draw; None when it can, an adapter in its report."""
    report = report if isinstance(report, dict) else {}
    return None if isinstance(report.get("adapter"), dict) else str(report.get("error"))


def view_line(report) -> str:
    """What serve prints when the view reports its WebGPU state: the adapter, or the error and what to do."""
    error = cannot_draw(report)
    if error is None:
        adapter = report["adapter"]
        name = " ".join(" ".join(str(adapter.get(key) or "") for key in ("vendor", "architecture")).split())
        return " ".join(part for part in ("view: WebGPU on", name) if part)
    if error == NO_ADAPTER:
        advice = ("turn on graphics acceleration (chrome://settings/system or edge://settings/system) and relaunch "
                  "the browser, or run vitrall serve --open")
    else:
        advice = "use a recent Chrome or Edge, or run vitrall serve --open"
    return f"view: {error} - {advice}"


SLOW_SECONDS = 10  # no page this long after its window was asked for: a full or old computer is slow to start a browser


def slow_window(tunnel: str | None) -> str:
    """What serve says then: that it may still come, and how to do without it. tunnel: the one its address needs, when the
    window is on another computer."""
    how = f"use the tunnel\n{tunnel}" if tunnel is not None else "open the address above in Chrome or Edge"
    return f"still waiting for the window: a browser can take a while to start, the first time above all. If none comes, {how}"


def extra_args() -> list[str]:
    """More browser arguments, from VITRALL_BROWSER_ARGS (shell words); none when it is not set."""
    return shlex.split(os.environ.get("VITRALL_BROWSER_ARGS", ""))


def open_command(browser: str, url: str, profile: str, extra: list[str]) -> list[str]:
    """The command that opens url in the browser's app window, with that profile."""
    return [browser, "--app=" + url, "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
            HIGH_PERFORMANCE_GPU, *extra]


def launch(command: list[str]) -> subprocess.Popen:
    """Start the browser and leave it running: it has its own session on POSIX, so Ctrl+C in serve does not
    reach it. A Windows browser from WSL runs from /mnt/c; a relative path to it is taken from the directory
    serve runs in, while a bare command name is still looked up on PATH."""
    cwd = None
    if _windows_exe_from_wsl(command[0]):
        cwd = "/mnt/c"
        if "/" in command[0] and not posixpath.isabs(command[0]):
            command = [posixpath.abspath(command[0]), *command[1:]]
    return subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            cwd=cwd, start_new_session=os.name == "posix")
