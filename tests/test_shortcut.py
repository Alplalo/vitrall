"""`vitrall shortcut`: the launcher with the closed logo, on each system, every system call faked, every file written in
a temporary folder."""
import base64
import contextlib
import errno
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from vitrall import shortcut

WSL_PYTHON = "/home/José Ruiz/vitrall/.venv/bin/python"
WIN_PYTHON = "C:\\Users\\José Ruiz\\vitrall\\.venv\\Scripts\\python.exe"
PYTHONW = "C:\\Users\\José Ruiz\\vitrall\\.venv\\Scripts\\pythonw.exe"
LOCAL = "C:\\Users\\José Ruiz\\AppData\\Local"
DESKTOP = "C:\\Users\\José Ruiz\\OneDrive\\Escritorio"
PROGRAMS = "C:\\Users\\José Ruiz\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs"
DESKTOP_LINK = DESKTOP + "\\Vitrall.lnk"
PROGRAMS_LINK = PROGRAMS + "\\Vitrall.lnk"
ICON_COPY = LOCAL + "\\vitrall\\logo-night.ico"
RECORD = LOCAL + "\\vitrall\\shortcuts.json"
ICO = (shortcut.STATIC / "logo-night.ico").read_bytes()
SVG = (shortcut.STATIC / "logo-night.svg").read_bytes()
NOT_OURS = "not made by vitrall shortcut, or changed since"
CLOUD = 0x9000001A  # IO_REPARSE_TAG_CLOUD: a OneDrive file on demand
LINK_LINE = re.compile(r"^\$link = \$shell\.CreateShortcut\('((?:[^']|'')*)'\)$", re.M)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def temporary_folder(test: unittest.TestCase) -> Path:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    return Path(folder.name)


DENIED = PermissionError(errno.EACCES, "Permission denied")  # WSL's view of a Windows folder refusing a look
UNAVAILABLE = OSError(errno.EIO, "Input/output error")  # a OneDrive file whose cloud contents cannot be had now


@contextlib.contextmanager
def failing(path: Path, call: str, error: OSError):
    """os.lstat ("lstat") or Path.read_bytes ("read") raising error at path, and only there."""
    if call == "lstat":
        lstat = os.lstat

        def failing_lstat(name, *args, **kwargs):
            if os.fspath(name) == str(path):
                raise error
            return lstat(name, *args, **kwargs)

        with mock.patch.object(os, "lstat", failing_lstat):
            yield
        return
    read_bytes = Path.read_bytes

    def failing_read(self):
        if str(self) == str(path):
            raise error
        return read_bytes(self)

    with mock.patch.object(Path, "read_bytes", failing_read):
        yield


def symlink(test: unittest.TestCase, target: Path, link: Path) -> None:
    try:
        os.symlink(target, link)
    except (OSError, NotImplementedError) as e:
        test.skipTest(f"no symbolic links here: {e}")


class Drive:
    """Windows' drives, as folders of a temporary folder: C:\\X\\Y is ROOT/c/X/Y."""

    def __init__(self, root: Path):
        self.root = root

    def local(self, path: str) -> Path:
        drive, rest = path.split(":\\", 1)
        return self.root.joinpath(drive.lower(), *rest.split("\\"))


class FakeRun:
    """subprocess.run as shortcut.py calls it, never starting a program: wslpath -u answers the drive's folder;
    powershell.exe, the folders asked (the where script) or, for the script that makes shortcuts, writes each one where
    WScript.Shell would, as the lines that describe it (so that a launcher from WSL and one from Windows differ)."""

    def __init__(self, drive: Drive, code: int = 0, error: str = ""):
        self.drive, self.code, self.error = drive, code, error
        self.calls = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        if command[:2] == ["wslpath", "-u"]:
            return subprocess.CompletedProcess(command, 0, (str(self.drive.local(command[2])) + "\n").encode(), b"")
        script = self.script(command)
        if self.code:
            return subprocess.CompletedProcess(command, self.code, b"", self.error.encode("utf-8"))
        if "GetFolderPath" in script:
            return subprocess.CompletedProcess(command, 0, f"{LOCAL}\r\n{DESKTOP}\r\n{PROGRAMS}\r\n".encode(), b"")
        for found in LINK_LINE.finditer(script):
            path = self.drive.local(found.group(1).replace("''", "'"))
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(script[found.start():script.index("$link.Save()", found.start())].encode("utf-8"))
        return subprocess.CompletedProcess(command, 0, b"", b"")

    @staticmethod
    def script(command) -> str:
        return base64.b64decode(command[command.index("-EncodedCommand") + 1]).decode("utf-16-le")

    def scripts(self) -> list[str]:
        """The PowerShell scripts run, decoded from their -EncodedCommand."""
        return [self.script(command) for command, _ in self.calls if "-EncodedCommand" in command]


class Machine:
    """Patches what shortcut.py sees: the platform, WSL, the Python running it, the files that exist, the environment,
    the home folder, PATH, subprocess.run and, on Windows, its folders on the drive."""

    def __init__(self, platform: str, wsl: bool = False, python: str = WSL_PYTHON, files=(), env=None,
                 drive: Drive | None = None, run: FakeRun | None = None, home: Path | None = None):
        drive = drive or Drive(Path(tempfile.gettempdir()) / "no drive of vitrall's tests")
        self.run = run or FakeRun(drive)
        home = home or Path(tempfile.gettempdir()) / "no home of vitrall's tests"
        self.patches = [
            mock.patch.object(shortcut.sys, "platform", platform),
            mock.patch.object(shortcut.browser, "is_wsl", lambda: wsl),
            mock.patch.object(shortcut.sys, "executable", python),
            mock.patch.object(shortcut, "_exists", lambda path: path in set(files)),
            mock.patch.dict(os.environ, env or {}, clear=True),
            mock.patch.object(shortcut.Path, "home", lambda: home),
            mock.patch.object(shortcut.shutil, "which", lambda name: None),
            mock.patch.object(shortcut.subprocess, "run", self.run),
        ]
        if platform == "win32":
            self.patches.append(mock.patch.object(shortcut, "reach", lambda folder, wsl: drive.local(folder)))
        self.out, self.err = io.StringIO(), io.StringIO()

    def __enter__(self):
        for patch in self.patches:
            patch.start()
        return self

    def __exit__(self, *exc):
        for patch in reversed(self.patches):
            patch.stop()

    def main(self, remove: bool = False) -> int:
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err):
            return shortcut.main(remove)


class PowerShellTest(unittest.TestCase):
    def test_quoting(self):
        self.assertEqual(shortcut.ps_quote("C:\\Program Files\\x"), "'C:\\Program Files\\x'")
        self.assertEqual(shortcut.ps_quote("O'Brien $env:x `n"), "'O''Brien $env:x `n'")
        self.assertEqual(shortcut.ps_quote("a\u2019b"), "'a\u2019\u2019b'")

    def test_the_script_is_passed_encoded(self):
        script = "Write-Output 'José'\n"
        command = shortcut.encoded_command("powershell.exe", script)
        self.assertEqual(command[:4], ["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand"])
        self.assertEqual(len(command), 5)
        self.assertEqual(base64.b64decode(command[4]).decode("utf-16-le"), script)

    def test_the_where_script(self):
        script = shortcut.where_script()
        self.assertTrue(script.startswith("$ErrorActionPreference = 'Stop'\n"))
        self.assertIn("[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false\n", script)
        self.assertTrue(script.endswith("[Console]::Out.WriteLine($env:LOCALAPPDATA)\n"
                                        "[Console]::Out.WriteLine([Environment]::GetFolderPath('Desktop'))\n"
                                        "[Console]::Out.WriteLine([Environment]::GetFolderPath('Programs'))\n"))


class WindowsCase(unittest.TestCase):
    """Windows' drive in a temporary folder, reached from WSL (through wslpath) and from Windows itself."""

    def setUp(self):
        self.drive = Drive(temporary_folder(self))

    def local(self, path: str) -> Path:
        return self.drive.local(path)

    def wsl(self, remove: bool = False, files=(shortcut.WSLG_FROM_WSL,), python: str = WSL_PYTHON, env=None,
            run: FakeRun | None = None):
        env = {"WSL_DISTRO_NAME": "Ubuntu"} if env is None else env
        with Machine("linux", wsl=True, python=python, files=files, env=env, drive=self.drive, run=run) as machine:
            code = machine.main(remove)
        return code, machine

    def windows(self, remove: bool = False, files=(PYTHONW,)):
        with Machine("win32", python=WIN_PYTHON, files=files, drive=self.drive) as machine:
            code = machine.main(remove)
        return code, machine

    def recorded(self) -> dict:
        return json.loads(self.local(RECORD).read_text(encoding="utf-8"))["files"]

    def assert_made(self) -> None:
        """The icon and both launchers there, each recorded with its sha256."""
        self.assertEqual(self.local(ICON_COPY).read_bytes(), ICO)
        self.assertEqual(self.recorded(), {name: sha256(self.local(name).read_bytes())
                                           for name in (ICON_COPY, DESKTOP_LINK, PROGRAMS_LINK)})

    def assert_removed(self) -> None:
        """Nothing of Vitrall's left, the record gone too; Vitrall's folder stays (the browser profile is there)."""
        for name in (ICON_COPY, DESKTOP_LINK, PROGRAMS_LINK, RECORD):
            self.assertFalse(os.path.lexists(self.local(name)), name)
        self.assertTrue(self.local(LOCAL + "\\vitrall").is_dir())


class WslTest(WindowsCase):
    def test_wslg(self):
        code, machine = self.wsl()
        self.assertEqual(code, 0)
        commands = [command for command, _ in machine.run.calls]
        self.assertEqual(commands[0][0], shortcut.WSL_POWERSHELL)  # none on PATH: Windows' own
        self.assertEqual([command for command in commands if command[0] == "wslpath"],
                         [["wslpath", "-u", LOCAL], ["wslpath", "-u", DESKTOP], ["wslpath", "-u", PROGRAMS]])
        self.assertEqual(commands[-1][0], shortcut.WSL_POWERSHELL)
        self.assertEqual(machine.run.calls[-1][1]["cwd"], "/mnt/c")
        where, links = machine.run.scripts()
        self.assertEqual(where, shortcut.where_script())
        self.assertEqual(LINK_LINE.findall(links), [DESKTOP_LINK, PROGRAMS_LINK])
        self.assertIn("$shell = New-Object -ComObject WScript.Shell\n", links)
        self.assertEqual(links.count("$link.TargetPath = 'C:\\Program Files\\WSL\\wslg.exe'\n"), 2)
        self.assertEqual(links.count("$link.Arguments = '-d Ubuntu --cd ~ -- \"/home/José Ruiz/vitrall/.venv/bin/"
                                     "python\" -m vitrall.cli'\n"), 2)
        self.assertEqual(links.count(f"$link.IconLocation = '{ICON_COPY},0'\n"), 2)
        self.assertEqual(links.count("$link.Description = 'Vitrall: molecular viewer'\n"), 2)
        self.assertEqual(links.count("$link.WindowStyle = 1\n"), 2)
        self.assertEqual(links.count("$link.Save()\n"), 2)
        for script in (where, links):
            self.assertNotIn("Delete", script)
            self.assertNotIn("Remove-Item", script)
        self.assert_made()
        self.assertEqual(machine.out.getvalue().splitlines(), [
            f"icon: {ICON_COPY}", f"launcher: {DESKTOP_LINK}", f"launcher: {PROGRAMS_LINK}"])
        self.assertEqual(machine.err.getvalue(), "")

    def test_wsl_exe_minimized_without_wslg(self):
        code, machine = self.wsl(files=())
        self.assertEqual(code, 0)
        links = machine.run.scripts()[-1]
        self.assertEqual(links.count("$link.TargetPath = 'C:\\Windows\\System32\\wsl.exe'\n"), 2)
        self.assertIn("$link.Arguments = '-d Ubuntu --cd ~ -- \"/home/José Ruiz/vitrall/.venv/bin/python\" "
                      "-m vitrall.cli'\n", links)
        self.assertEqual(links.count("$link.WindowStyle = 7\n"), 2)

    def test_the_powershell_on_path(self):
        with Machine("linux", wsl=True, files=(), env={"WSL_DISTRO_NAME": "Ubuntu"}, drive=self.drive) as machine:
            shortcut.shutil.which = lambda name: {"powershell.exe": "/mnt/c/WINDOWS/System32/powershell.exe"}.get(name)
            self.assertEqual(machine.main(), 0)
        self.assertEqual(machine.run.calls[-1][0][0], "/mnt/c/WINDOWS/System32/powershell.exe")

    def test_a_quote_in_a_path(self):
        code, machine = self.wsl(python="/home/o'brien/py")
        self.assertEqual(code, 0)
        self.assertIn("$link.Arguments = '-d Ubuntu --cd ~ -- /home/o''brien/py -m vitrall.cli'\n",
                      machine.run.scripts()[-1])

    def test_without_the_distribution_name(self):
        code, machine = self.wsl(env={})
        self.assertEqual(code, 1)
        self.assertEqual(machine.run.calls, [])
        self.assertIn("WSL_DISTRO_NAME", machine.err.getvalue())

    def test_made_again_replaces_its_own(self):
        self.assertEqual(self.wsl(files=())[0], 0)
        code, machine = self.wsl()
        self.assertEqual(code, 0)
        self.assertEqual(machine.err.getvalue(), "")
        self.assertIn(b"wslg.exe", self.local(DESKTOP_LINK).read_bytes())
        self.assert_made()

    def test_remove(self):
        self.assertEqual(self.wsl()[0], 0)
        code, machine = self.wsl(remove=True, env={})
        self.assertEqual(code, 0)
        self.assertEqual(machine.out.getvalue().splitlines(), [
            f"removed {DESKTOP_LINK}", f"removed {PROGRAMS_LINK}", f"removed {ICON_COPY}"])
        self.assertEqual(machine.run.scripts(), [shortcut.where_script()])  # no PowerShell deletes anything
        self.assert_removed()
        code, machine = self.wsl(remove=True)
        self.assertEqual(code, 0)
        self.assertEqual(machine.out.getvalue(), shortcut.NOTHING + "\n")

    def test_from_wsl_and_from_windows(self):
        # one record for both: each replaces and removes the other's launchers
        self.assertEqual(self.wsl()[0], 0)
        self.assertIn(b"wslg.exe", self.local(DESKTOP_LINK).read_bytes())
        code, machine = self.windows()
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertIn(b"pythonw.exe", self.local(DESKTOP_LINK).read_bytes())
        self.assert_made()
        code, machine = self.wsl()
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertIn(b"wslg.exe", self.local(PROGRAMS_LINK).read_bytes())
        code, machine = self.windows(remove=True)
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assert_removed()
        self.assertEqual(self.windows()[0], 0)
        code, machine = self.wsl(remove=True)
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertEqual(len(machine.out.getvalue().splitlines()), 3)
        self.assert_removed()

    def test_a_hand_made_launcher_is_left(self):
        mine = (b"C:\\Windows\\System32\\wsl.exe -d Ubuntu --cd /home/user/project -- "
                b"/home/user/venv/bin/python -m vitrall.cli")
        self.local(DESKTOP_LINK).parent.mkdir(parents=True)
        self.local(DESKTOP_LINK).write_bytes(mine)
        code, machine = self.wsl()
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(),
                         f"vitrall shortcut: left {DESKTOP_LINK}: {NOT_OURS}, no launcher put there\n")
        self.assertEqual(machine.out.getvalue().splitlines(), [f"icon: {ICON_COPY}", f"launcher: {PROGRAMS_LINK}"])
        self.assertEqual(LINK_LINE.findall(machine.run.scripts()[-1]), [PROGRAMS_LINK])
        self.assertEqual(self.local(DESKTOP_LINK).read_bytes(), mine)
        self.assertEqual(set(self.recorded()), {ICON_COPY, PROGRAMS_LINK})
        code, machine = self.windows(remove=True)
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(), f"vitrall shortcut: left {DESKTOP_LINK}: {NOT_OURS}\n")
        self.assertEqual(machine.out.getvalue().splitlines(), [f"removed {PROGRAMS_LINK}", f"removed {ICON_COPY}"])
        self.assertEqual(self.local(DESKTOP_LINK).read_bytes(), mine)
        self.assertFalse(self.local(RECORD).exists())

    def test_an_edited_launcher_is_left(self):
        self.assertEqual(self.wsl()[0], 0)
        edited = self.local(PROGRAMS_LINK).read_bytes() + b"\n$link.Arguments = '--mine'"
        self.local(PROGRAMS_LINK).write_bytes(edited)
        for remove in (False, True):
            code, machine = self.wsl(remove=remove)
            self.assertEqual(code, 1)
            self.assertIn(f"vitrall shortcut: left {PROGRAMS_LINK}: {NOT_OURS}", machine.err.getvalue())
            self.assertEqual(self.local(PROGRAMS_LINK).read_bytes(), edited)
        self.assertFalse(self.local(DESKTOP_LINK).exists())
        self.assertEqual(set(self.recorded()), {PROGRAMS_LINK})  # dropped only when gone, or deleted by vitrall shortcut

    def test_a_symbolic_link_at_the_icon(self):
        self.assertEqual(self.wsl()[0], 0)
        art = self.local("C:\\Users\\José Ruiz\\Art\\mine.ico")
        art.parent.mkdir(parents=True)
        art.write_bytes(ICO)  # the same bytes as recorded: followed, the link would pass for Vitrall's
        self.local(ICON_COPY).unlink()
        symlink(self, art, self.local(ICON_COPY))
        pointed = os.readlink(self.local(ICON_COPY))  # as this system gives it (\\?\ in front on Windows)
        for remove in (False, True):
            code, machine = self.wsl(remove=remove)
            self.assertEqual(code, 1)
            self.assertIn(f"vitrall shortcut: left {ICON_COPY}: {NOT_OURS}", machine.err.getvalue())
            self.assertTrue(self.local(ICON_COPY).is_symlink())
            self.assertEqual(os.readlink(self.local(ICON_COPY)), pointed)
            self.assertEqual(art.read_bytes(), ICO)
        self.assertFalse(self.local(DESKTOP_LINK).exists())

    def test_an_unreadable_record(self):
        self.assertEqual(self.wsl()[0], 0)
        made = {name: self.local(name).read_bytes() for name in (ICON_COPY, DESKTOP_LINK, PROGRAMS_LINK)}
        self.local(RECORD).write_text("{not json", encoding="utf-8")
        for remove in (False, True):
            code, machine = self.wsl(remove=remove)
            self.assertEqual(code, 1)
            err = machine.err.getvalue()
            self.assertTrue(err.startswith(f"vitrall shortcut: {RECORD} cannot be read ("), err)
            self.assertIn("): taken as empty\n", err)
            for name, data in made.items():
                self.assertIn(f"left {name}: {NOT_OURS}", err)
                self.assertEqual(self.local(name).read_bytes(), data)
            self.assertEqual(self.local(RECORD).read_text(encoding="utf-8"), "{not json")

    def test_a_place_that_cannot_be_inspected_is_refused(self):
        # a launcher there that Linux may not look at: a doubt, never taken as free
        self.local(DESKTOP_LINK).parent.mkdir(parents=True)
        self.local(DESKTOP_LINK).write_bytes(b"someone's launcher")
        with failing(self.local(DESKTOP_LINK), "lstat", DENIED):
            code, machine = self.wsl()
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(), f"vitrall shortcut: left {DESKTOP_LINK}: cannot be checked "
                                                 "(Permission denied), no launcher put there\n")
        self.assertEqual(machine.out.getvalue().splitlines(), [f"icon: {ICON_COPY}", f"launcher: {PROGRAMS_LINK}"])
        self.assertEqual(LINK_LINE.findall(machine.run.scripts()[-1]), [PROGRAMS_LINK])
        self.assertEqual(self.local(DESKTOP_LINK).read_bytes(), b"someone's launcher")
        self.assertEqual(set(self.recorded()), {ICON_COPY, PROGRAMS_LINK})

    def test_its_own_that_cannot_be_inspected_is_left(self):
        self.assertEqual(self.wsl()[0], 0)
        made, recorded = self.local(DESKTOP_LINK).read_bytes(), self.recorded()
        with failing(self.local(DESKTOP_LINK), "lstat", DENIED):
            code, machine = self.wsl(remove=True)
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(),
                         f"vitrall shortcut: left {DESKTOP_LINK}: cannot be checked (Permission denied)\n")
        self.assertEqual(machine.out.getvalue().splitlines(), [f"removed {PROGRAMS_LINK}", f"removed {ICON_COPY}"])
        self.assertEqual(self.local(DESKTOP_LINK).read_bytes(), made)
        self.assertEqual(self.recorded(), {DESKTOP_LINK: recorded[DESKTOP_LINK]})  # kept for a later try
        code, machine = self.wsl(remove=True)
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertEqual(machine.out.getvalue(), f"removed {DESKTOP_LINK}\n")
        self.assert_removed()

    def test_its_own_that_cannot_be_read_is_left(self):
        # cloud contents unavailable for now: the file left, the error said, its record entry kept
        self.assertEqual(self.wsl()[0], 0)
        made, recorded = self.local(DESKTOP_LINK).read_bytes(), self.recorded()
        with failing(self.local(DESKTOP_LINK), "read", UNAVAILABLE):
            code, machine = self.wsl(remove=True)
            self.assertEqual(code, 1)
            self.assertEqual(machine.err.getvalue(),
                             f"vitrall shortcut: left {DESKTOP_LINK}: cannot be checked (Input/output error)\n")
            self.assertEqual(machine.out.getvalue().splitlines(), [f"removed {PROGRAMS_LINK}", f"removed {ICON_COPY}"])
            self.assertEqual(self.recorded(), {DESKTOP_LINK: recorded[DESKTOP_LINK]})
            code, machine = self.wsl()
            self.assertEqual(code, 1)
            self.assertEqual(machine.err.getvalue(), f"vitrall shortcut: left {DESKTOP_LINK}: cannot be checked "
                                                     "(Input/output error), no launcher put there\n")
            self.assertEqual(LINK_LINE.findall(machine.run.scripts()[-1]), [PROGRAMS_LINK])
        self.assertEqual(self.local(DESKTOP_LINK).read_bytes(), made)
        self.assertEqual(self.recorded()[DESKTOP_LINK], recorded[DESKTOP_LINK])
        code, machine = self.windows(remove=True)  # readable again: recognised, removed
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertIn(f"removed {DESKTOP_LINK}", machine.out.getvalue().splitlines())
        self.assert_removed()

    def test_powershell_failing(self):
        run = FakeRun(self.drive, code=1, error="Exception calling \"GetFolderPath\"")
        code, machine = self.wsl(run=run)
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(), "vitrall shortcut: powershell.exe failed (1): Exception calling "
                                                 "\"GetFolderPath\"\n")
        self.assertEqual(list(self.drive.root.iterdir()), [])


class WindowsTest(WindowsCase):
    def test_pythonw(self):
        code, machine = self.windows()
        self.assertEqual(code, 0)
        self.assertEqual([command[0] for command, _ in machine.run.calls], ["powershell.exe", "powershell.exe"])
        self.assertEqual([options["cwd"] for _, options in machine.run.calls], [None, None])
        where, links = machine.run.scripts()
        self.assertEqual(where, shortcut.where_script())
        self.assertEqual(LINK_LINE.findall(links), [DESKTOP_LINK, PROGRAMS_LINK])
        self.assertEqual(links.count(f"$link.TargetPath = '{PYTHONW}'\n"), 2)
        self.assertEqual(links.count("$link.Arguments = '-m vitrall.cli'\n"), 2)
        self.assertEqual(links.count(f"$link.IconLocation = '{ICON_COPY},0'\n"), 2)
        self.assertEqual(links.count("$link.Description = 'Vitrall: molecular viewer'\n"), 2)
        self.assertEqual(links.count("$link.WindowStyle = 1\n"), 2)
        self.assert_made()
        self.assertEqual(machine.out.getvalue().splitlines(), [
            f"icon: {ICON_COPY}", f"launcher: {DESKTOP_LINK}", f"launcher: {PROGRAMS_LINK}"])

    def test_no_pythonw(self):
        code, machine = self.windows(files=())
        self.assertEqual(code, 1)
        self.assertEqual(machine.run.calls, [])
        self.assertIn("pythonw.exe", machine.err.getvalue())

    def test_remove(self):
        self.assertEqual(self.windows()[0], 0)
        code, machine = self.windows(remove=True, files=())
        self.assertEqual(code, 0)
        self.assertEqual(machine.run.scripts(), [shortcut.where_script()])
        self.assert_removed()

    def test_a_onedrive_launcher_is_its_own(self):
        # the desktop moved to OneDrive, files on demand: the unchanged launcher carries cloud reparse data
        self.assertEqual(self.windows()[0], 0)
        lstat, cloud = os.lstat, str(self.local(DESKTOP_LINK))

        def cloud_lstat(path, *args, **kwargs):
            status = lstat(path, *args, **kwargs)
            if os.fspath(path) != cloud:
                return status
            return types.SimpleNamespace(st_mode=status.st_mode, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT
                                         | stat.FILE_ATTRIBUTE_ARCHIVE, st_reparse_tag=CLOUD)

        with mock.patch.object(os, "lstat", cloud_lstat):
            self.assertTrue(shortcut.regular(self.local(DESKTOP_LINK)))
            code, machine = self.windows()
            self.assertEqual((code, machine.err.getvalue()), (0, ""))
            self.assert_made()
            code, machine = self.windows(remove=True)
            self.assertEqual((code, machine.err.getvalue()), (0, ""))
            self.assertIn(f"removed {DESKTOP_LINK}", machine.out.getvalue().splitlines())
        self.assert_removed()


class RegularTest(unittest.TestCase):
    """What counts as a regular file, with Windows' metadata faked."""

    def regular(self, mode: int, attributes: int = 0, tag: int = 0) -> bool:
        status = types.SimpleNamespace(st_mode=mode, st_file_attributes=attributes, st_reparse_tag=tag)
        with mock.patch.object(os, "lstat", lambda path: status):
            return shortcut.regular(Path("Vitrall.lnk"))

    def test_kinds(self):
        file, reparse = stat.S_IFREG | 0o644, stat.FILE_ATTRIBUTE_REPARSE_POINT
        self.assertTrue(self.regular(file))
        self.assertTrue(self.regular(file, reparse, CLOUD))
        self.assertFalse(self.regular(stat.S_IFLNK | 0o777))
        self.assertFalse(self.regular(stat.S_IFDIR | 0o755))
        self.assertFalse(self.regular(file, reparse, 0xA000000C))  # IO_REPARSE_TAG_SYMLINK
        self.assertFalse(self.regular(file, reparse, 0xA0000003))  # IO_REPARSE_TAG_MOUNT_POINT, a junction
        self.assertFalse(self.regular(file, reparse, 0x8000001B))  # IO_REPARSE_TAG_APPEXECLINK
        self.assertFalse(self.regular(file, reparse, 0xA0000019))  # any other name surrogate
        self.assertFalse(self.regular(file, reparse, 0))  # a reparse point of no known tag

    def test_missing(self):
        self.assertFalse(shortcut.regular(temporary_folder(self) / "none"))


class RecordTest(unittest.TestCase):
    def test_saving_leaves_other_files(self):
        folder = temporary_folder(self)
        other = folder / "shortcuts.json.new"
        other.write_text("not Vitrall's\n")
        record = shortcut.Record(folder / "shortcuts.json", "shortcuts.json")
        record.files, record.changed = {"a": "b"}, True
        record.save()
        self.assertEqual(json.loads((folder / "shortcuts.json").read_text(encoding="utf-8")), {"files": {"a": "b"}})
        self.assertEqual(other.read_text(), "not Vitrall's\n")
        self.assertEqual(sorted(path.name for path in folder.iterdir()), ["shortcuts.json", "shortcuts.json.new"])


class LinuxTest(unittest.TestCase):
    PYTHON = "/home/José Ruiz/vitrall/.venv/bin/python"
    FOREIGN = "[Desktop Entry]\nType=Application\nName=Vitrall\nExec=/opt/vitrall/start --project mine\n"

    def setUp(self):
        self.data = temporary_folder(self) / "dàta home"
        self.desktop = self.data / "applications" / "vitrall.desktop"
        self.icon = self.data / "icons" / "hicolor" / "scalable" / "apps" / "vitrall.svg"
        self.record = self.data / "vitrall" / "shortcuts.json"

    def machine(self, env=None, home=None) -> Machine:
        return Machine("linux", python=self.PYTHON, home=home,
                       env={"XDG_DATA_HOME": str(self.data)} if env is None else env)

    def run_it(self, remove: bool = False) -> tuple[int, Machine]:
        with self.machine() as machine:
            code = machine.main(remove)
        return code, machine

    def entry(self, icon: Path) -> str:
        return ("[Desktop Entry]\n"
                "Type=Application\n"
                "Name=Vitrall\n"
                "Comment=Molecular viewer\n"
                'Exec="/home/José Ruiz/vitrall/.venv/bin/python" -m vitrall.cli\n'
                f"Icon={shortcut.desktop_value(str(icon))}\n"
                "Terminal=false\n"
                "Categories=Science;Chemistry;\n")

    def write(self, path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def recorded(self) -> dict:
        return json.loads(self.record.read_text(encoding="utf-8"))["files"]

    def test_the_desktop_entry(self):
        code, machine = self.run_it()
        self.assertEqual(code, 0)
        self.assertEqual(self.desktop.read_text(encoding="utf-8"), self.entry(self.icon))
        self.assertEqual(self.icon.read_bytes(), SVG)
        self.assertEqual(self.recorded(), {str(self.icon): sha256(SVG),
                                           str(self.desktop): sha256(self.entry(self.icon).encode("utf-8"))})
        self.assertEqual(machine.out.getvalue().splitlines(), [f"icon: {self.icon}", f"launcher: {self.desktop}"])
        self.assertEqual(machine.err.getvalue(), "")
        self.assertEqual(machine.run.calls, [])

    def test_made_again_replaces_its_own(self):
        self.assertEqual(self.run_it()[0], 0)
        code, machine = self.run_it()
        self.assertEqual((code, machine.err.getvalue()), (0, ""))
        self.assertEqual(self.desktop.read_text(encoding="utf-8"), self.entry(self.icon))
        self.assertEqual(self.icon.read_bytes(), SVG)
        self.assertEqual(set(self.recorded()), {str(self.icon), str(self.desktop)})

    def test_a_foreign_launcher_survives(self):
        self.write(self.desktop, self.FOREIGN)
        code, machine = self.run_it()
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(),
                         f"vitrall shortcut: left {self.desktop}: {NOT_OURS}, no launcher put there\n")
        self.assertEqual(machine.out.getvalue(), f"icon: {self.icon}\n")
        self.assertEqual(self.desktop.read_text(encoding="utf-8"), self.FOREIGN)
        code, machine = self.run_it(remove=True)
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(), f"vitrall shortcut: left {self.desktop}: {NOT_OURS}\n")
        self.assertEqual(machine.out.getvalue(), f"removed {self.icon}\n")
        self.assertEqual(self.desktop.read_text(encoding="utf-8"), self.FOREIGN)
        self.assertFalse(self.record.exists())

    def test_a_foreign_icon_survives(self):
        self.write(self.icon, "<svg>someone else's</svg>\n")
        code, machine = self.run_it()
        self.assertEqual(code, 1)
        self.assertIn(f"vitrall shortcut: left {self.icon}: {NOT_OURS}, no icon put there", machine.err.getvalue())
        self.assertTrue(self.desktop.is_file())
        code, machine = self.run_it(remove=True)
        self.assertEqual(code, 1)
        self.assertFalse(self.desktop.exists())
        self.assertEqual(self.icon.read_text(encoding="utf-8"), "<svg>someone else's</svg>\n")

    def test_an_edited_launcher_is_left(self):
        self.assertEqual(self.run_it()[0], 0)
        edited = self.entry(self.icon).replace("Name=Vitrall", "Name=My Vitrall")
        self.desktop.write_text(edited, encoding="utf-8")
        for remove in (False, True):
            code, machine = self.run_it(remove)
            self.assertEqual(code, 1)
            self.assertIn(f"left {self.desktop}: {NOT_OURS}", machine.err.getvalue())
            self.assertEqual(self.desktop.read_text(encoding="utf-8"), edited)
        self.assertFalse(self.icon.exists())

    def test_a_symbolic_link_at_the_icon(self):
        self.assertEqual(self.run_it()[0], 0)
        art = self.data.parent / "my art" / "mine.svg"
        art.parent.mkdir()
        art.write_bytes(SVG)  # the same bytes as recorded: followed, the link would pass for Vitrall's
        self.icon.unlink()
        symlink(self, art, self.icon)
        pointed = os.readlink(self.icon)  # as this system gives it (\\?\ in front on Windows)
        for remove in (False, True):
            code, machine = self.run_it(remove)
            self.assertEqual(code, 1)
            self.assertIn(f"left {self.icon}: {NOT_OURS}", machine.err.getvalue())
            self.assertTrue(self.icon.is_symlink())
            self.assertEqual(os.readlink(self.icon), pointed)
            self.assertEqual(art.read_bytes(), SVG)
        self.assertFalse(self.desktop.exists())

    def test_an_unreadable_record(self):
        self.assertEqual(self.run_it()[0], 0)
        for broken in ("[1, 2]", '{"files": {"a": 1}}', "\xff not json"):
            self.record.write_text(broken, encoding="latin-1")
            for remove in (False, True):
                code, machine = self.run_it(remove)
                self.assertEqual(code, 1)
                self.assertIn(f"vitrall shortcut: {self.record} cannot be read (", machine.err.getvalue())
                self.assertIn("taken as empty", machine.err.getvalue())
                self.assertTrue(self.desktop.is_file())
                self.assertTrue(self.icon.is_file())
                self.assertEqual(self.record.read_text(encoding="latin-1"), broken)

    def test_a_place_that_cannot_be_inspected_is_refused(self):
        with failing(self.desktop, "lstat", DENIED):
            code, machine = self.run_it()
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(), f"vitrall shortcut: left {self.desktop}: cannot be checked "
                                                 "(Permission denied), no launcher put there\n")
        self.assertEqual(machine.out.getvalue(), f"icon: {self.icon}\n")
        self.assertFalse(self.desktop.exists())
        self.assertEqual(set(self.recorded()), {str(self.icon)})

    def test_its_own_that_cannot_be_read_is_left(self):
        self.assertEqual(self.run_it()[0], 0)
        recorded = self.recorded()
        with failing(self.icon, "read", UNAVAILABLE):
            code, machine = self.run_it(remove=True)
        self.assertEqual(code, 1)
        self.assertEqual(machine.err.getvalue(),
                         f"vitrall shortcut: left {self.icon}: cannot be checked (Input/output error)\n")
        self.assertEqual(self.icon.read_bytes(), SVG)
        self.assertEqual(self.recorded(), {str(self.icon): recorded[str(self.icon)]})
        code, machine = self.run_it(remove=True)
        self.assertEqual((code, machine.out.getvalue()), (0, f"removed {self.icon}\n"))
        self.assertFalse(self.record.exists())

    def test_a_launcher_gone_is_dropped(self):
        self.assertEqual(self.run_it()[0], 0)
        self.desktop.unlink()
        code, machine = self.run_it(remove=True)
        self.assertEqual((code, machine.out.getvalue()), (0, f"removed {self.icon}\n"))
        self.assertFalse(self.record.exists())

    def test_the_home_without_xdg_data_home(self):
        home = temporary_folder(self)
        with self.machine(env={}, home=home) as machine:
            self.assertEqual(machine.main(), 0)
        share = home / ".local" / "share"
        icon = share / "icons" / "hicolor" / "scalable" / "apps" / "vitrall.svg"
        self.assertEqual((share / "applications" / "vitrall.desktop").read_text(encoding="utf-8"), self.entry(icon))
        self.assertTrue(icon.is_file())
        self.assertTrue((share / "vitrall" / "shortcuts.json").is_file())

    def test_exec_quoting(self):
        self.assertEqual(shortcut.exec_word("/usr/bin/python3"), "/usr/bin/python3")
        self.assertEqual(shortcut.exec_word("/a b/py"), '"/a b/py"')
        self.assertEqual(shortcut.exec_word('/a"$`\\b'), '"/a\\"\\$\\`\\\\b"')
        entry = shortcut.desktop_entry("/a\\b/50%/py", Path("/i/v.svg"))
        self.assertIn('Exec="/a\\\\\\\\b/50%%/py" -m vitrall.cli\n', entry)

    def test_remove_deletes_only_its_own(self):
        self.assertEqual(self.run_it()[0], 0)
        others = [self.data / "applications" / "other.desktop", self.icon.parent / "other.svg",
                  self.data / "applications" / "mimeinfo.cache", self.data / "vitrall" / "other.json"]
        for other in others:
            other.write_text("not Vitrall's\n")
        code, machine = self.run_it(remove=True)
        self.assertEqual(code, 0)
        self.assertEqual(machine.out.getvalue().splitlines(), [f"removed {self.desktop}", f"removed {self.icon}"])
        self.assertFalse(self.desktop.exists())
        self.assertFalse(self.icon.exists())
        self.assertFalse(self.record.exists())
        for other in others:
            self.assertEqual(other.read_text(), "not Vitrall's\n")
        self.assertTrue(self.icon.parent.is_dir())
        code, machine = self.run_it(remove=True)
        self.assertEqual(code, 0)
        self.assertEqual(machine.out.getvalue(), shortcut.NOTHING + "\n")


class ElsewhereTest(unittest.TestCase):
    def test_macos_refused(self):
        home = temporary_folder(self)
        for remove in (False, True):
            with Machine("darwin", env={"HOME": str(home), "XDG_DATA_HOME": str(home)}, home=home) as machine:
                self.assertEqual(machine.main(remove), 2)
            self.assertEqual(machine.err.getvalue(), "vitrall shortcut: not done yet on macOS\n")
            self.assertEqual(machine.out.getvalue(), "")
            self.assertEqual(machine.run.calls, [])
        self.assertEqual(list(home.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
