"""`vitrall shortcut`: a "Vitrall" launcher where the system keeps its apps, with the closed logo (the window unlit,
web/static/logo-night.*) as its icon; `vitrall shortcut --remove` takes away what it made, and nothing else.

The launcher runs `vitrall` with no files (the empty window) through this same installation: the Python running
`vitrall shortcut`, as `PYTHON -m vitrall.cli`, never a program looked up on PATH.
  - Windows from WSL: Vitrall.lnk on the Windows desktop and in the Start menu's Programs, made by powershell.exe
    (WScript.Shell); the target wslg.exe (no console window), else wsl.exe minimized, with -d DISTRO --cd ~ --
    PYTHON -m vitrall.cli; the icon logo-night.ico, copied to %LOCALAPPDATA%\\vitrall.
  - Windows: the same two .lnk, the target pythonw.exe beside sys.executable, with -m vitrall.cli.
  - Linux: $XDG_DATA_HOME/applications/vitrall.desktop, its icon logo-night.svg copied to
    $XDG_DATA_HOME/icons/hicolor/scalable/apps/vitrall.svg.
  - macOS and the rest: not done yet.
The PowerShell scripts are passed as -EncodedCommand (UTF-16LE in base64), their strings single-quoted, so that no
path loses its spaces or its accents on the way.

What is Vitrall's own is known by record, never guessed from contents: every file vitrall shortcut writes (launchers
and icon copies) is recorded, its path and the sha256 of its bytes as written, in shortcuts.json in Vitrall's own
folder: %LOCALAPPDATA%\\vitrall on Windows and from WSL (one record for both, so each recognises the other's), else
$XDG_DATA_HOME/vitrall. A file at a launcher's or icon's place is Vitrall's own only when it is in the record, is a
regular file (a symbolic link is never followed) and its sha256 is still the recorded one; anything else there is
foreign, left alone, said so: making refuses that place (and still makes the others), --remove skips it; the exit
status is then 1. On any doubt the file is left alone too, said so, exit status 1: an error inspecting a place other
than "no such file" (a permission refused through WSL's view of a Windows folder, say) refuses that place, never
takes it as free; an error reading a recorded file (cloud contents unavailable) leaves it, its record entry kept for a
later try. An entry is dropped only when its file is gone, or deleted by vitrall shortcut. A record that cannot be read
is taken as empty, said so.
"""
from __future__ import annotations

import base64
import hashlib
import json
import ntpath
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

from . import browser, page

STATIC = page.WEB / "static"
ICO, SVG = "logo-night.ico", "logo-night.svg"
LINK = "Vitrall.lnk"
PLACES = ("Desktop", "Programs")  # [Environment]::GetFolderPath's names: the desktop and the Start menu's Programs
DESCRIPTION = "Vitrall: molecular viewer"
WSLG = "C:\\Program Files\\WSL\\wslg.exe"
WSLG_FROM_WSL = "/mnt/c/Program Files/WSL/wslg.exe"
WSL = "C:\\Windows\\System32\\wsl.exe"
WSL_POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
NORMAL, MINIMIZED = 1, 7  # a shortcut's WindowStyle
MODULE = ("-m", "vitrall.cli")
RECORD = "shortcuts.json"
NOTHING = "vitrall shortcut: no launcher of vitrall shortcut here, nothing removed"
NOT_OURS = "not made by vitrall shortcut, or changed since"
DOUBT = "cannot be checked"
FREE, OWN, FOREIGN = "free", "own", "foreign"  # what is at a launcher's or icon's place


def _exists(path: str) -> bool:
    return os.path.isfile(path)


# --- The record of what vitrall shortcut wrote -----------------------------------------------------------------------

NAME_SURROGATE = 0x20000000  # a Windows reparse tag's bit: the point names another path (a link, a junction)
LINK_TAGS = {0xA000000C, 0xA0000003, 0x8000001B}  # IO_REPARSE_TAG_SYMLINK, _MOUNT_POINT, _APPEXECLINK


def regular(path: Path) -> bool:
    """Whether path is a regular file itself: not a symbolic link (never followed), nor another Windows reparse point
    that names another path (a junction, an app execution alias). A file the system keeps with other reparse data
    (OneDrive's files on demand) is still a regular file. False when nothing is there; any other error inspecting it
    (a permission refused, say) raised: a doubt, never taken as nothing there."""
    try:
        status = os.lstat(path)
    except FileNotFoundError:
        return False
    return _regular(status)


def _regular(status) -> bool:
    if not stat.S_ISREG(status.st_mode):
        return False
    if not getattr(status, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return True
    tag = getattr(status, "st_reparse_tag", 0)
    return bool(tag) and not tag & NAME_SURROGATE and tag not in LINK_TAGS


def digest(path: Path) -> str:
    """The sha256 of the file's bytes, in hex."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Record:
    """The files vitrall shortcut wrote, each by its path as the system names it, with the sha256 of its bytes as
    written; kept at path (named name), {"files": {PATH: SHA256}}."""

    def __init__(self, path: Path, name: str):
        self.path, self.name = path, name
        self.files: dict[str, str] = {}
        self.changed = False
        try:
            try:
                status = os.lstat(path)
            except FileNotFoundError:
                return
            if not _regular(status):
                raise ValueError("not a regular file")
            data = json.loads(path.read_bytes().decode("utf-8"))
            files = data.get("files") if isinstance(data, dict) else None
            if not (isinstance(files, dict) and all(isinstance(k, str) and isinstance(v, str) for k, v in files.items())):
                raise ValueError("not a record of vitrall shortcut")
        except (OSError, ValueError) as e:
            print(f"vitrall shortcut: {name} cannot be read ({e}): taken as empty", file=sys.stderr)
            return
        self.files = files

    def state(self, name: str, path: Path) -> str:
        """What is at path, named name: FREE (nothing), OWN (in the record, a regular file, its sha256 still the
        recorded one) or FOREIGN (anything else). An error inspecting the place other than "no such file", or reading
        a recorded file, is raised: a doubt, neither free nor Vitrall's own."""
        try:
            status = os.lstat(path)
        except FileNotFoundError:
            return FREE
        recorded = self.files.get(name)
        if recorded is None or not _regular(status):
            return FOREIGN
        return OWN if digest(path) == recorded else FOREIGN

    def take(self, name: str, path: Path, what: str) -> bool:
        """Ready the place for a new file: True when nothing is there (a recorded file gone, dropped from the record),
        or Vitrall's own, then deleted; else False, said so, the file and its record entry left as they are."""
        try:
            state = self.state(name, path)
            if state == OWN:
                path.unlink()
        except OSError as e:
            print(f"vitrall shortcut: left {name}: {DOUBT} ({e.strerror or e}), no {what} put there", file=sys.stderr)
            return False
        if state == FOREIGN:
            print(f"vitrall shortcut: left {name}: {NOT_OURS}, no {what} put there", file=sys.stderr)
            return False
        self.drop(name)
        return True

    def keep(self, name: str, path: Path) -> None:
        """Record the file just written at path."""
        self.files[name] = digest(path)
        self.changed = True

    def drop(self, name: str) -> None:
        if self.files.pop(name, None) is not None:
            self.changed = True

    def save(self) -> None:
        """Write the record when it changed (through a new file of its own name, never through what is there), or
        remove it when it is empty."""
        if not self.changed:
            return
        if not self.files:
            try:
                os.unlink(self.path)
            except FileNotFoundError:
                pass
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, new = tempfile.mkstemp(prefix=self.path.name + ".", suffix=".new", dir=self.path.parent)
        try:
            with open(handle, "w", encoding="utf-8") as f:
                f.write(json.dumps({"files": self.files}, indent=1, ensure_ascii=False) + "\n")
            os.replace(new, self.path)
        except BaseException:
            if os.path.lexists(new):
                os.unlink(new)
            raise


def put(record: Record, name: str, path: Path, content: bytes, what: str) -> bool:
    """Write content at path, named name, when the place is free or Vitrall's own, and record it; else leave it."""
    if not record.take(name, path, what):
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "xb") as f:  # a new file: nothing there is written through
        f.write(content)
    record.keep(name, path)
    print(f"{what}: {name}", flush=True)
    return True


def remove_places(record: Record, places: list[tuple[str, Path]]) -> int:
    """Delete the files at places that are Vitrall's own and drop them from the record, and drop those gone; leave
    anything else there, and its record entry, for a doubt too (an error inspecting or reading it); print each one
    removed, and each one left (on stderr); 1 when one was left."""
    removed, left = [], []
    try:
        for name, path in places:
            try:
                state = record.state(name, path)
                if state == OWN:
                    path.unlink()
                    removed.append(name)
            except OSError as e:
                left.append(f"{name}: {DOUBT} ({e.strerror or e})")
                continue
            if state == FOREIGN:
                left.append(f"{name}: {NOT_OURS}")
            else:
                record.drop(name)
    finally:
        record.save()
    print("\n".join(f"removed {name}" for name in removed) if removed else NOTHING, flush=True)
    for why in left:
        print(f"vitrall shortcut: left {why}", file=sys.stderr)
    return 1 if left else 0


# --- Windows, and Windows from WSL -----------------------------------------------------------------------------------

def ps_quote(text: str) -> str:
    """text as a PowerShell string that expands nothing: single-quoted, each single quote doubled (PowerShell also
    takes the typographic ones for quotes)."""
    return "'" + "".join(c * 2 if c in "'\u2018\u2019\u201a\u201b" else c for c in text) + "'"


_HEAD = """\
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
"""

_LINK = """\
$link = $shell.CreateShortcut({path})
$link.TargetPath = {target}
$link.Arguments = {arguments}
$link.WorkingDirectory = $env:USERPROFILE
$link.IconLocation = {icon}
$link.Description = {description}
$link.WindowStyle = {style}
$link.Save()
"""


def where_script() -> str:
    """The PowerShell script that prints, one per line, %LOCALAPPDATA% and the folders of the desktop and of the Start
    menu's Programs, as Windows gives them (a desktop moved to OneDrive included)."""
    return _HEAD + "[Console]::Out.WriteLine($env:LOCALAPPDATA)\n" + "".join(
        f"[Console]::Out.WriteLine([Environment]::GetFolderPath({ps_quote(place)}))\n" for place in PLACES)


def link_script(links: list[str], target: str, arguments: str, style: int, icon: str) -> str:
    """The PowerShell script that makes a shortcut at each of links (none there now): target with arguments, the
    icon at icon (a Windows path), the description, the window style."""
    return _HEAD + "$shell = New-Object -ComObject WScript.Shell\n" + "".join(_LINK.format(
        path=ps_quote(path), target=ps_quote(target), arguments=ps_quote(arguments), icon=ps_quote(icon + ",0"),
        description=ps_quote(DESCRIPTION), style=style) for path in links)


def encoded_command(powershell: str, script: str) -> list[str]:
    """The command that runs script, passed as -EncodedCommand: UTF-16LE in base64, no quoting to lose."""
    return [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand",
            base64.b64encode(script.encode("utf-16-le")).decode("ascii")]


def _powershell(script: str, wsl: bool) -> str | None:
    """Run the script in powershell.exe (from WSL: the one on PATH, else Windows' own, from /mnt/c) and give what it
    printed; None, said so, when it fails."""
    powershell = (shutil.which("powershell.exe") or WSL_POWERSHELL) if wsl else "powershell.exe"
    try:
        done = subprocess.run(encoded_command(powershell, script), capture_output=True, stdin=subprocess.DEVNULL,
                              cwd="/mnt/c" if wsl else None)
    except OSError as e:
        print(f"vitrall shortcut: {powershell}: {e.strerror or e}", file=sys.stderr)
        return None
    out = done.stdout.decode("utf-8", "replace").lstrip("\ufeff")
    if done.returncode != 0:
        error = done.stderr.decode("utf-8", "replace").strip() or out.strip()
        print(f"vitrall shortcut: powershell.exe failed ({done.returncode}): {error}", file=sys.stderr)
        return None
    return out


def reach(folder: str, wsl: bool) -> Path:
    """A folder Windows names, as this Python reaches it: from WSL through wslpath -u, on Windows as it is."""
    if not wsl:
        return Path(folder)
    done = subprocess.run(["wslpath", "-u", folder], capture_output=True, check=True, stdin=subprocess.DEVNULL)
    return Path(done.stdout.decode("utf-8", "replace").rstrip("\r\n"))


def windows_arguments(words: list[str]) -> str:
    """The words as one Windows command line's arguments, quoted as programs read them."""
    return subprocess.list2cmdline(words)


def wsl_launch(python: str, distro: str) -> tuple[str, str, int]:
    """The target, arguments and window style of the launcher from WSL: wslg.exe, which opens no console window,
    else wsl.exe minimized."""
    arguments = windows_arguments(["-d", distro, "--cd", "~", "--", python, *MODULE])
    return (WSLG, arguments, NORMAL) if _exists(WSLG_FROM_WSL) else (WSL, arguments, MINIMIZED)


def windows_launch(python: str) -> tuple[str, str, int]:
    """The target, arguments and window style of the launcher on Windows: pythonw.exe beside python."""
    return ntpath.join(ntpath.dirname(python), "pythonw.exe"), windows_arguments(list(MODULE)), NORMAL


def _launch(wsl: bool) -> tuple[str, str, int] | None:
    if wsl:
        distro = os.environ.get("WSL_DISTRO_NAME")
        if not distro:
            print("vitrall shortcut: WSL_DISTRO_NAME is not set: run it from a shell of the WSL distribution",
                  file=sys.stderr)
            return None
        return wsl_launch(sys.executable, distro)
    launch = windows_launch(sys.executable)
    if not _exists(launch[0]):
        print(f"vitrall shortcut: no {launch[0]} beside this Python", file=sys.stderr)
        return None
    return launch


def _windows(remove_them: bool, wsl: bool) -> int:
    launch = None if remove_them else _launch(wsl)
    if not remove_them and launch is None:
        return 1
    out = _powershell(where_script(), wsl)
    if out is None:
        return 1
    folders = [line for line in out.splitlines() if line.strip()]
    if len(folders) != 1 + len(PLACES):
        print(f"vitrall shortcut: powershell.exe did not name %LOCALAPPDATA% and the folders {', '.join(PLACES)}: "
              f"{out.strip()}", file=sys.stderr)
        return 1
    local, *places = folders
    own = reach(local, wsl) / "vitrall"
    record = Record(own / RECORD, ntpath.join(local, "vitrall", RECORD))
    icon = (ntpath.join(local, "vitrall", ICO), own / ICO)
    links = [(ntpath.join(folder, LINK), reach(folder, wsl) / LINK) for folder in places]
    if remove_them:
        return remove_places(record, [*links, icon])
    try:
        made = put(record, *icon, (STATIC / ICO).read_bytes(), "icon")
        ready = [(name, path) for name, path in links if record.take(name, path, "launcher")]
        made = made and len(ready) == len(links)
        if ready and _powershell(link_script([name for name, _ in ready], *launch, icon[0]), wsl) is None:
            made = False
        for name, path in ready:
            try:
                if not regular(path):
                    made = False
                    continue
                record.keep(name, path)
            except OSError as e:
                print(f"vitrall shortcut: {name} {DOUBT} ({e.strerror or e}): not recorded", file=sys.stderr)
                made = False
                continue
            print(f"launcher: {name}", flush=True)
    finally:
        record.save()
    return 0 if made else 1


# --- Linux -----------------------------------------------------------------------------------------------------------

_EXEC_RESERVED = set(" \t\n\"'\\><~|&;$*?#()`")  # the desktop entry specification's


def exec_word(word: str) -> str:
    """A word of a desktop entry's Exec: as it is, or double-quoted, with ", `, $ and \\ escaped, when it holds a
    reserved character."""
    if word and not any(c in _EXEC_RESERVED for c in word):
        return word
    return '"' + "".join("\\" + c if c in '"`$\\' else c for c in word) + '"'


def desktop_value(text: str) -> str:
    """text as a desktop entry's string value: backslashes, tabs and line ends escaped."""
    return text.replace("\\", "\\\\").replace("\t", "\\t").replace("\n", "\\n").replace("\r", "\\r")


def desktop_entry(python: str, icon: Path) -> str:
    """The text of vitrall.desktop: runs python -m vitrall.cli, without a terminal, with that icon."""
    command = " ".join(exec_word(word) for word in (python, *MODULE)).replace("%", "%%")
    return ("[Desktop Entry]\n"
            "Type=Application\n"
            "Name=Vitrall\n"
            "Comment=Molecular viewer\n"
            f"Exec={desktop_value(command)}\n"
            f"Icon={desktop_value(str(icon))}\n"
            "Terminal=false\n"
            "Categories=Science;Chemistry;\n")


def linux_paths() -> tuple[Path, Path, Path]:
    """Where the launcher, its icon and the record go: $XDG_DATA_HOME (else ~/.local/share)
    /applications/vitrall.desktop, /icons/hicolor/scalable/apps/vitrall.svg and /vitrall/shortcuts.json."""
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return (data / "applications" / "vitrall.desktop", data / "icons" / "hicolor" / "scalable" / "apps" / "vitrall.svg",
            data / "vitrall" / RECORD)


def _linux(remove_them: bool) -> int:
    desktop, icon, kept = linux_paths()
    record = Record(kept, str(kept))
    if remove_them:
        return remove_places(record, [(str(desktop), desktop), (str(icon), icon)])
    try:
        made = [put(record, str(icon), icon, (STATIC / SVG).read_bytes(), "icon"),
                put(record, str(desktop), desktop, desktop_entry(sys.executable, icon).encode("utf-8"), "launcher")]
    finally:
        record.save()
    return 0 if all(made) else 1


def main(remove: bool = False) -> int:
    """`vitrall shortcut [--remove]`: make the launcher of this system, or remove it; 2 where that is not done yet. None is
    made for a Python in a cache."""
    if not remove and page.passing("vitrall shortcut"):
        return 1
    try:
        if browser.is_wsl():
            return _windows(remove, wsl=True)
        if sys.platform == "win32":
            return _windows(remove, wsl=False)
        if sys.platform.startswith("linux"):
            return _linux(remove)
    except (OSError, subprocess.CalledProcessError) as e:
        print(f"vitrall shortcut: {e}", file=sys.stderr)
        return 1
    system = "macOS" if sys.platform == "darwin" else sys.platform
    print(f"vitrall shortcut: not done yet on {system}", file=sys.stderr)
    return 2
