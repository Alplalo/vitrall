"""The headless browser: the arguments it is started with, and that nothing of it is left however its process ends, a
script in its place. And the signals that end `vitrall FILE`, serve, check and bench, with what each then cleans up."""
import contextlib
import gc
import io
import itertools
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import unittest
import uuid
import warnings
from pathlib import Path
from unittest import mock

from test_cli import ServeCase, temporary_folder
from vitrall import browser as browsers
from vitrall import cli, headless

# A browser with a process of its own, both writing in the profile while they live: one removed too early comes back.
# As a snap, all but the snap's folder in the user's home is another folder for it.
STAND_IN = f"""#!{sys.executable}
import signal, subprocess, sys, time
from pathlib import Path
option = next(word for word in sys.argv if word.startswith("--user-data-dir="))
profile = Path(option.partition("=")[2])
if "/snap/bin/" in __file__ and "/snap/chromium/common/" not in str(profile):
    profile = Path(__file__).with_name("private") / profile.name
if "stubborn" in sys.argv:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if "child" not in sys.argv:
    subprocess.Popen([sys.executable, __file__, "child", option], start_new_session=True)
else:
    Path(__file__).with_name("profile").write_text(str(profile))
while True:
    profile.mkdir(parents=True, exist_ok=True)
    (profile / "held").write_text("")
    time.sleep(0.01)
"""
# powershell.exe through a terminal's link, which is gone once it has started: it starts no more.
LINKED = f"""#!{sys.executable}
import sys
from pathlib import Path
Path(__file__).unlink()
print("ready", flush=True)
Path(__file__).with_name("told").write_text(repr(sys.stdin.read()))
"""
# Windows' list of processes failing as it does, with an error that ends nothing by itself.
NO_LIST = """\
function Get-CimInstance { [CmdletBinding()] param($Class, $Filter) Write-Error 'no list' }
"""


class Inbox:
    """The server's inbox, as run waits on it: the report comes at once, or what wait is given happens."""

    def __init__(self, wait=lambda: True):
        self._wait = wait

    def wait(self, report, timeout):
        return self._wait()


class ArgumentsTest(unittest.TestCase):
    def started_with(self, browser: str) -> list[str]:
        """The arguments run starts browser with, the process, its guard and the commands it runs mocked."""
        temp = subprocess.CompletedProcess([], 0, stdout=b"C:\\Temp\r\n", stderr=b"")
        with mock.patch.object(headless.subprocess, "Popen") as popen, \
                mock.patch.object(headless.subprocess, "run", return_value=temp), \
                mock.patch.object(headless, "guarded") as guarded:
            self.assertTrue(headless.run(browser, "http://127.0.0.1:8000/?check=check", Inbox(), "check"))
        popen.assert_called_once()
        args = popen.call_args.args[0]
        given, tag, profile = guarded.call_args.args
        self.assertEqual(given, browser)
        self.assertIn(f"--user-data-dir={profile}", args)
        self.assertTrue(profile.endswith(tag))
        return args

    @unittest.skipIf(os.name == "nt", "every browser is Windows' there")
    def test_linux(self):
        args = self.started_with("/usr/bin/chromium")
        self.assertEqual(args[0], "/usr/bin/chromium")
        self.assertEqual(args[-1], "http://127.0.0.1:8000/?check=check")
        for flag in ("--headless=new", "--enable-unsafe-webgpu", "--window-size=1600,900",
                     "--auto-accept-this-tab-capture", "--enable-features=Vulkan"):
            self.assertIn(flag, args)
        self.assertTrue(any(a.startswith("--user-data-dir=/tmp/vitrall-") for a in args))

    def test_windows(self):
        args = self.started_with("/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
        self.assertEqual(args[-1], "http://127.0.0.1:8000/?check=check")
        for flag in ("--headless=new", "--enable-unsafe-webgpu", "--window-size=1600,900",
                     "--auto-accept-this-tab-capture"):
            self.assertIn(flag, args)
        self.assertNotIn("--enable-features=Vulkan", args)
        self.assertTrue(any(a.startswith("--user-data-dir=C:\\Temp\\vitrall-") for a in args))

    def test_no_system_asks_for_a_password_and_what_is_added_changes_neither_its_profile_nor_that_it_is_unseen(self):
        with mock.patch.object(headless.subprocess, "Popen") as popen, mock.patch.object(headless, "guarded") as guarded, \
                headless.opened("/usr/bin/chromium", "url", ["--user-data-dir=/mine", "--headless=old"]) as process:
            self.assertIs(process, popen.return_value)
        args, profile = popen.call_args.args[0], guarded.call_args.args[2]
        for flag in ("--use-mock-keychain", "--password-store=basic"):
            self.assertIn(flag, args)
        self.assertEqual([a for a in args if a.startswith("--user-data-dir")][-1], f"--user-data-dir={profile}")  # the last holds
        self.assertEqual([a for a in args if a.startswith("--headless")][-1], "--headless=new")
        self.assertEqual(args[-1], "url")

    def test_the_processes_of_a_profile(self):
        for profile in ("/tmp/vitrall-0123456789ab", "C:\\Users\\O'Hara (x)\\vitrall-0123456789ab"):
            mark, slash = re.compile(headless._mark(profile)), "\\" if "\\" in profile else "/"
            for its in (f"chrome --headless=new --user-data-dir={profile} url", f"chrome\0--user-data-dir={profile}\0url",
                        f'chrome.exe "--user-data-dir={profile}" url', f'chrome.exe --user-data-dir="{profile}" url',
                        f"chrome --user-data-dir={profile}", f"handler --database={profile}{slash}Crash Reports"):
                self.assertRegex(its, mark)
            for other in (f"chrome --user-data-dir={profile}-copy", f"tool --output={profile}.log",
                          f"tool --output={profile}", f"chrome --user-data-dir={profile}{slash}inner",
                          f"python -m vitrall.headless chrome vitrall-0123456789ab {profile}",
                          f"handler --database={profile}-copy{slash}Crash Reports"):
                self.assertNotRegex(other, mark)

    @unittest.skipIf(os.name == "nt", "every browser is Windows' there")
    def test_a_confined_browser_has_its_profile_where_both_see_it(self):
        folder = temporary_folder(self)
        (folder / "wrapper").write_text('#!/bin/sh\nexec /snap/bin/chromium "$@"\n')
        (folder / "link").symlink_to("/snap/bin/chromium")
        (folder / "plain").write_text("#!/bin/sh\nexec /opt/chrome\n")
        snap = Path.home() / "snap" / "chromium" / "common"
        flatpak = Path.home() / ".var" / "app" / "org.chromium.Chromium" / "cache"
        for browser, where in (("/snap/bin/chromium", snap), (folder / "wrapper", snap), (folder / "link", snap),
                               ("/var/lib/flatpak/exports/bin/org.chromium.Chromium", flatpak),
                               (folder / "plain", Path("/tmp")), (folder / "none", Path("/tmp"))):
            with self.subTest(browser=browser):
                self.assertEqual(headless._posix_temp(str(browser)), where)


@unittest.skipIf(os.name == "nt", "the stand-in browser is a script")
class GuardTest(unittest.TestCase):
    def setUp(self):
        self.folder = temporary_folder(self)
        self.browser = str(self.folder / "browser")
        Path(self.browser).write_text(STAND_IN)
        os.chmod(self.browser, 0o755)
        self.told = self.folder / "profile"  # where the stand-in says its profile
        self.tag = "vitrall-0123456789ab"
        self.profile = str(self.folder / self.tag)

    def until(self, test) -> None:
        deadline = time.monotonic() + 30
        while not test():
            self.assertLess(time.monotonic(), deadline, "not within 30 s")
            time.sleep(0.02)

    def start(self, profile: str, *words: str) -> None:
        """The stand-in started with that profile, both its processes; killed at the end of the test if still there."""
        process = subprocess.Popen([self.browser, *words, f"--user-data-dir={profile}"])

        def kill():
            for pid in headless._running(profile):
                os.kill(pid, signal.SIGKILL)
            process.wait(timeout=30)

        self.addCleanup(kill)
        self.until(lambda: len(headless._running(profile)) == 2 and Path(profile, "held").exists())

    def guard(self) -> subprocess.Popen:
        guard = headless._start_guard(self.browser, self.tag, self.profile)
        self.addCleanup(guard.stdout.close)
        return guard

    def left(self) -> tuple[str, bool]:
        """What there is with the profile of the last stand-in: processes, the guard among them, and the profile."""
        profile = self.told.read_text()
        named = subprocess.run(["pgrep", "-f", os.path.basename(profile)], capture_output=True, text=True).stdout
        return named, os.path.lexists(profile)

    def test_told_of_an_ordinary_end_it_stops_nothing(self):
        self.start(self.profile)
        guard = self.guard()
        guard.communicate(b"done", timeout=30)
        self.assertEqual(guard.returncode, 0)
        self.assertEqual(len(headless._running(self.profile)), 2)
        self.assertTrue(Path(self.profile, "held").exists())

    def test_its_input_closed_it_stops_that_browser_alone(self):
        other = str(self.folder / "vitrall-other")
        self.start(self.profile)
        self.start(other)
        guard = self.guard()
        guard.stdin.close()
        self.assertEqual(guard.wait(timeout=60), 0)
        self.assertEqual(headless._running(self.profile), [])
        self.assertFalse(os.path.lexists(self.profile))
        self.assertEqual(len(headless._running(other)), 2)
        self.assertTrue(Path(other, "held").exists())

    def test_run_leaves_nothing(self):
        def interrupted():
            self.until(self.told.exists)
            raise KeyboardInterrupt

        for wait in (True, False, interrupted):  # a report, the time limit, Ctrl+C
            self.told.unlink(missing_ok=True)
            with self.subTest(wait=wait):
                if wait is interrupted:
                    with self.assertRaises(KeyboardInterrupt):
                        headless.run(self.browser, "url", Inbox(interrupted), "check")
                else:
                    inbox = Inbox(lambda: self.until(self.told.exists) or wait)
                    self.assertIs(headless.run(self.browser, "url", inbox, "check"), wait)
                self.assertEqual(self.left(), ("", False))

    def test_run_killed_leaves_nothing(self):
        script = (f"import time\nfrom vitrall import headless\n"
                  f"class Inbox:\n    def wait(self, *args): time.sleep(99)\n"
                  f"headless.run({self.browser!r}, 'url', Inbox(), 'check')")
        process = subprocess.Popen([sys.executable, "-c", script], cwd=Path(headless.__file__).parents[1])
        self.until(self.told.exists)
        process.kill()
        process.wait(timeout=30)
        self.until(lambda: self.left() == ("", False))

    def test_what_run_could_not_stop_its_guard_does(self):
        def failing(browser, profile):
            raise OSError("no more processes")

        for how in ({"return_value": False}, {"side_effect": failing}):
            self.told.unlink(missing_ok=True)
            inbox = Inbox(lambda: self.until(self.told.exists) or True)
            # Nothing of the browser or the guard is left open or unreaped in this process either.
            with self.subTest(how=how), warnings.catch_warnings(record=True) as warned:
                warnings.simplefilter("always")
                with mock.patch.object(headless, "stop", **how), \
                        self.assertRaises(OSError) if "side_effect" in how else contextlib.nullcontext():
                    self.assertTrue(headless.run(self.browser, "url", inbox, "check"))
                self.until(lambda: self.left() == ("", False))
                gc.collect()
                self.assertEqual([str(each.message) for each in warned], [])

    def test_a_snap_leaves_nothing(self):
        self.browser = str(self.folder / "snap" / "bin" / "chromium")
        Path(self.browser).parent.mkdir(parents=True)
        Path(self.browser).write_text(STAND_IN)
        os.chmod(self.browser, 0o755)
        self.told = Path(self.browser).with_name("profile")
        with mock.patch.dict(os.environ, {"HOME": str(self.folder)}):
            self.assertTrue(headless.run(self.browser, "url", Inbox(lambda: self.until(self.told.exists) or True), "check"))
        self.assertEqual(Path(self.told.read_text()).parent, self.folder / "snap" / "chromium" / "common")
        self.assertEqual(self.left(), ("", False))
        self.assertFalse(Path(self.browser).with_name("private").exists())

    def test_without_its_guard_no_browser_is_opened(self):
        real = subprocess.Popen
        for case, python in (("not there", str(self.folder / "none")), ("ends at once", shutil.which("false"))):
            with self.subTest(case), mock.patch.object(headless.sys, "executable", python), \
                    mock.patch.object(headless.subprocess, "Popen", side_effect=real) as started, \
                    self.assertRaisesRegex(SystemExit, "^vitrall: the browser's guard did not start: "):
                headless.run(self.browser, "url", Inbox(), "check")
            self.assertEqual([call.args[0][0] for call in started.call_args_list], [python])

    def test_a_browser_that_does_not_start(self):
        with self.assertRaisesRegex(SystemExit, "^vitrall: the browser did not start: .*none: No such file"):
            headless.run(str(self.folder / "none"), "url", Inbox(), "check")

    def test_one_that_does_not_end_is_killed(self):
        self.start(self.profile, "stubborn")
        self.assertTrue(headless.stop(self.browser, self.profile))
        self.assertEqual(headless._running(self.profile), [])
        self.assertFalse(os.path.lexists(self.profile))

    def test_the_profile_goes_after_the_processes(self):
        Path(self.profile).mkdir()
        real, done = shutil.rmtree, []

        def remove(path, **options):
            done.append("remove")
            if done.count("remove") == 3:  # a file of it is held until then
                real(path, **options)

        def stopped(running) -> bool:
            done.clear()
            with mock.patch.object(headless, "_running", side_effect=running), \
                    mock.patch.object(headless.os, "kill", side_effect=lambda pid, number: done.append(number)), \
                    mock.patch.object(headless.time, "sleep"), \
                    mock.patch.object(headless.time, "monotonic", side_effect=itertools.count()), \
                    mock.patch.object(headless.shutil, "rmtree", side_effect=remove):
                return headless.stop(self.browser, self.profile)

        self.assertFalse(stopped(itertools.repeat([7])))
        self.assertEqual(set(done), {signal.SIGTERM, signal.SIGKILL})  # and nothing removed
        self.assertFalse(stopped(itertools.repeat(None)))  # the processes not known
        self.assertEqual(done, [])
        self.assertTrue(stopped([[7], None, []]))
        self.assertEqual(done, [signal.SIGTERM] + ["remove"] * 3)
        self.assertFalse(os.path.lexists(self.profile))

    def test_the_guard_goes_on_while_something_is_left(self):
        with mock.patch.object(headless, "stop", side_effect=[False, False, True]) as stop, \
                mock.patch.object(headless.time, "sleep"), mock.patch.object(sys, "stdin", io.StringIO()), \
                contextlib.redirect_stdout(io.StringIO()):
            headless.guard_browser(self.browser, self.tag, self.profile)
        self.assertEqual(stop.call_count, 3)

    @unittest.skipUnless(shutil.which("ps"), "no ps")
    def test_the_processes_without_proc(self):  # macOS
        self.start(self.profile)
        with mock.patch.object(headless, "PROCESSES", self.folder / "none"):
            self.assertEqual(len(headless._running(self.profile)), 2)
            self.assertEqual(headless._running(self.profile + "-other"), [])
            self.assertEqual(headless._running(self.profile[:-1]), [])

    def test_a_list_of_processes_that_fails_is_not_an_empty_one(self):
        cut = subprocess.CompletedProcess([], -signal.SIGINT, stdout=b"")
        for how in ({"return_value": cut}, {"side_effect": OSError}):
            with self.subTest(how=how), mock.patch.object(headless, "PROCESSES", self.folder / "none"), \
                    mock.patch.object(headless.subprocess, "run", **how) as run:
                self.assertIsNone(headless._running(self.profile))
                self.assertTrue(run.call_args.kwargs["start_new_session"])  # Ctrl+C does not reach it


class WindowsTest(unittest.TestCase):
    def stop(self, **how) -> tuple[bool, str]:
        """Whether stop says that all is gone, PowerShell ending so, and the script it was given."""
        with mock.patch.object(headless.subprocess, "run", **how) as run:
            gone = headless.stop("/mnt/c/a folder/Brave.exe", "C:\\O'Hara\\vitrall-1")
        (command,), _ = run.call_args
        self.assertEqual(command[:3], ["powershell.exe", "-NoProfile", "-Command"])
        return gone, command[3]

    def test_the_profile_goes_after_the_processes(self):
        gone, script = self.stop(return_value=subprocess.CompletedProcess([], 0))
        self.assertTrue(gone)
        self.assertIn("\"Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe'\" -ErrorAction Stop", script)
        self.assertIn(headless.ps_quote(headless._mark("C:\\O'Hara\\vitrall-1")), script)
        self.assertIn("Remove-Item -LiteralPath 'C:\\O''Hara\\vitrall-1' ", script)
        self.assertLess(script.index("Stop-Process"), script.index("if (-not $gone) { return $false }"))
        self.assertLess(script.index("if (-not $gone) { return $false }"), script.index("Remove-Item"))

    def test_something_left(self):
        for how in ({"return_value": subprocess.CompletedProcess([], 1)}, {"side_effect": OSError},
                    {"side_effect": subprocess.TimeoutExpired("powershell.exe", 60)}):
            with self.subTest(how=how):
                self.assertFalse(self.stop(**how)[0])

    @unittest.skipIf(os.name == "nt", "the guard stops the browser itself there")
    def test_from_wsl_the_guard_needs_no_other_powershell(self):
        folder = temporary_folder(self)
        powershell = folder / "powershell.exe"
        for said in ("done", ""):
            powershell.write_text(LINKED)
            powershell.chmod(0o755)
            with self.subTest(said=said), mock.patch.object(headless, "WINDOWS_FOLDER", str(folder)), \
                    mock.patch.dict(os.environ, {"PATH": str(folder)}), \
                    mock.patch.object(sys, "stdin", io.StringIO(said)), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                headless.guard_browser("/mnt/c/msedge.exe", "vitrall-1", "C:\\vitrall-1")
                self.assertEqual(out.getvalue(), "ready\n")
                self.assertEqual((folder / "told").read_text(), repr(said))
        with mock.patch.object(headless, "WINDOWS_FOLDER", str(folder)), \
                mock.patch.dict(os.environ, {"PATH": str(folder)}), \
                contextlib.redirect_stdout(io.StringIO()) as out, self.assertRaises(OSError):
            headless.guard_browser("/mnt/c/msedge.exe", "vitrall-1", "C:\\vitrall-1")
        self.assertEqual(out.getvalue(), "")  # not ready: no browser is opened


@unittest.skipUnless(browsers.is_wsl() and shutil.which("cmd.exe") and shutil.which("powershell.exe"), "not in WSL")
class FromWslTest(unittest.TestCase):
    """Windows' own PowerShell, and its cmd.exe in the browser's place: it waits for its input to end."""

    def setUp(self):
        self.browser, self.tag = shutil.which("cmd.exe"), f"vitrall-{uuid.uuid4().hex[:12]}"
        temp = headless._windows_temp()
        self.profile = f"{temp}\\{self.tag}"
        there = subprocess.run(["wslpath", "-u", temp], capture_output=True, text=True, check=True).stdout.strip()
        self.folder = Path(there) / self.tag
        self.folder.mkdir()
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        (self.folder / "held").write_text("")
        self.its, self.other = self.start(self.profile), self.start(f"{self.profile}-copy")

    def start(self, profile: str) -> subprocess.Popen:
        process = subprocess.Popen([self.browser, "/k", "rem", f"--user-data-dir={profile}"], stdin=subprocess.PIPE,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=headless.WINDOWS_FOLDER)
        self.addCleanup(process.communicate, timeout=60)
        return process

    def test_without_its_terminal_windows_stops_that_browser_alone(self):
        guard = headless._start_guard(self.browser, self.tag, self.profile)
        os.killpg(guard.pid, signal.SIGKILL)  # and in its group what links it to Windows: WSL has no part in the rest
        guard.communicate(timeout=30)
        self.its.wait(timeout=60)
        deadline = time.monotonic() + 30
        while self.folder.exists():
            self.assertLess(time.monotonic(), deadline, "the profile stays")
            time.sleep(0.2)
        self.assertIsNone(self.other.poll())

    def test_told_of_an_ordinary_end_it_stops_nothing(self):
        guard = headless._start_guard(self.browser, self.tag, self.profile)
        guard.communicate(headless.DONE, timeout=60)
        self.assertEqual(guard.returncode, 0)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.its.wait(timeout=8)
        self.assertTrue((self.folder / "held").exists())

    def test_a_list_of_processes_that_fails_is_not_an_empty_one(self):
        with mock.patch.object(headless, "STOP", NO_LIST + headless.STOP):
            self.assertFalse(headless.stop(self.browser, self.profile))
        self.assertIsNone(self.its.poll())
        self.assertTrue((self.folder / "held").exists())
        self.assertTrue(headless.stop(self.browser, self.profile))
        self.assertFalse(self.folder.exists())
        self.assertIsNone(self.other.poll())


@unittest.skipIf(os.name == "nt", "Windows has no such signals")
class EndingsTest(ServeCase):
    COMMANDS = ["--stay", "serve", "check", "bench"]  # the first is `vitrall` with no file

    def run_each(self, held) -> None:
        """Run the four commands, held(command) in the place of what each waits in: it ends them as Ctrl+C does."""
        plan = self.root / "plan.json"
        plan.write_text("[]")
        more = {"check": ["--browser", "edge"], "bench": ["--browser", "edge", "--plan", str(plan)]}
        for command in self.COMMANDS:
            wait = mock.Mock(side_effect=lambda *args: held(command))
            with self.subTest(command=command), mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state)}), \
                    mock.patch.object(cli, "_opener", return_value=None), \
                    mock.patch.object(cli.time, "sleep", wait), mock.patch.object(cli.headless, "run", wait), \
                    contextlib.redirect_stdout(io.StringIO()), \
                    self.assertRaises(KeyboardInterrupt) if command in more else contextlib.nullcontext():
                self.assertEqual(cli.main([command, *more.get(command, [])]), 0)

    def test_each_signal_ends_them_and_a_second_cuts_no_cleaning(self):
        numbers = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
        before = [signal.getsignal(number) for number in numbers]
        kept, close = self.temporary(), cli.Drops.close
        for number in numbers:
            cleaned = []

            def held(command):
                if command != "bench":  # it takes no drops
                    self.drop_trajectory()
                    self.assertEqual(len(list(kept.iterdir())), 1)
                self.assertEqual(self.record().is_file(), command in ("--stay", "serve"))
                try:
                    signal.raise_signal(number)
                finally:
                    signal.raise_signal(number)
                    cleaned.append(command)

            def closing(drops):
                signal.raise_signal(number)
                close(drops)

            with self.subTest(number=number), mock.patch.object(cli.Drops, "close", closing):
                self.run_each(held)
                self.assertEqual(cleaned, self.COMMANDS)
                self.assertEqual([*kept.iterdir(), *(self.state / "serve").iterdir()], [])
                self.assertEqual([signal.getsignal(each) for each in numbers], before)

    def test_one_as_they_end_by_themselves_cuts_no_cleaning(self):
        done = []

        def clean():
            signal.raise_signal(signal.SIGHUP)
            done.append("clean")

        self.assertEqual(cli.until_ended(lambda: 5, clean), 5)
        self.assertEqual(done, ["clean"])

    def test_one_ignored_as_they_start_stays_ignored(self):  # nohup
        self.addCleanup(signal.signal, signal.SIGHUP, signal.signal(signal.SIGHUP, signal.SIG_IGN))
        went_on = []

        def held(command):
            signal.raise_signal(signal.SIGHUP)
            went_on.append(command)
            signal.raise_signal(signal.SIGTERM)

        self.run_each(held)
        self.assertEqual(went_on, self.COMMANDS)
        self.assertIs(signal.getsignal(signal.SIGHUP), signal.SIG_IGN)

    def test_the_window_of_vitrall_link_is_closed(self):
        window = mock.Mock(**{"session_ended.return_value": False})
        with mock.patch.object(cli, "_opener", return_value=None), \
                mock.patch.object(cli, "ssh_line", return_value="over SSH"), \
                mock.patch.object(cli, "in_batch_job", return_value=False), \
                mock.patch.object(cli.mailbox, "open_window", return_value=window), \
                mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state)}), \
                mock.patch.object(cli.time, "sleep", side_effect=lambda _: signal.raise_signal(signal.SIGHUP)), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(cli.main([]), 0)
        window.close.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
