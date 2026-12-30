"""The command line: what it offers the view, and how it refuses bad arguments."""
import contextlib
import datetime
import inspect
import io
import json
import os
import shutil
import signal
import socket
import stat
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_parm7, write_rst7, write_trajectory
from vitrall import cli, server, typed
from vitrall.server import Presence

DATA = Path(__file__).parent / "data"
REMOTE = ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def api_status(port: int, path: str, token: str | None) -> int:
    """The status of GET /api/... on the server, with the token in its header when given."""
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}",
                                     headers={"X-Vitrall-Token": token} if token is not None else {})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as e:
        e.close()
        return e.code


def free_port() -> int:
    """A port on 127.0.0.1 that nothing listens on now."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def temporary_folder(test: unittest.TestCase) -> Path:
    """A folder of the test's own, removed after its tearDown."""
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    return Path(folder.name)


class ServeCase(unittest.TestCase):
    """serve run in this process until it sleeps, with a fake browser: a script that writes its arguments to a
    file."""

    def setUp(self):
        self.root = temporary_folder(self)
        web = self.root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (web / "dist" / "app.js").write_text("export {};")
        self.arguments = self.root / "arguments.json"
        self.fake = self.root / "fake browser"
        self.fake.write_text(f"#!{sys.executable}\nimport json, os, sys\n"
                             f"with open({str(self.arguments) + '.part'!r}, 'w') as f:\n"
                             f"    json.dump(sys.argv[1:], f)\n"
                             f"os.replace({str(self.arguments) + '.part'!r}, {str(self.arguments)!r})\n")
        self.fake.chmod(0o755)
        self.profile = str(self.root / "a profile")
        self.state = self.root / "state"
        self.servers = []
        self.tokens = []
        self.processes = []
        real_start, real_launch = cli.start, cli.browser.launch

        self.beside = []
        self.drops = []

        def start(*args, **kwargs):
            bound = inspect.signature(real_start).bind(*args, **kwargs).arguments
            self.tokens.append(bound.get("token"))
            self.beside.append(bound.get("beside", frozenset()))
            self.drops.append(bound.get("drops"))
            self.servers.append(real_start(*args, **kwargs))
            return self.servers[-1]

        def launch(command):  # the real launch, kept to be waited for
            if os.name == "nt":  # Windows runs no shebang script: the fake browser goes through Python
                command = [sys.executable, *command]
            self.processes.append(real_launch(command))
            return self.processes[-1]

        for patch in (mock.patch.multiple(cli, WEB=web, start=start), mock.patch.object(cli.browser, "launch", launch),
                      mock.patch.object(cli.mailbox, "open_window", return_value="")):  # no mailbox, even in a linked session
            patch.start()
            self.addCleanup(patch.stop)

    def tearDown(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()
        for process in self.processes:
            process.wait(timeout=30)

    def serve(self, *options, env=None, sleep=None, nap=None):
        """Run serve until it sleeps (then stop it as Ctrl+C would, after calling sleep() when given), or with nap
        in the place of time.sleep; what it printed, kept capturing. Its files go under self.state, and it runs
        outside any SSH session or job."""
        def interrupt(seconds):
            if sleep is not None:
                sleep()
            raise KeyboardInterrupt

        out = io.StringIO()
        environment = {"VITRALL_STATE": str(self.state)} if self.state is not None else {}
        environment.update(env or {})
        with mock.patch.dict(os.environ, environment), \
                mock.patch.object(cli.time, "sleep", side_effect=nap or interrupt), contextlib.redirect_stdout(out):
            for name in (*REMOTE, "VITRALL_STATE"):
                if name not in environment:
                    os.environ.pop(name, None)
            code = cli.main(["serve", "--results", str(self.root / "results"), *options])
        self.assertEqual(code, 0)
        return out

    def port(self) -> int:
        return self.servers[-1].server_address[1]

    def url(self) -> str:
        """The address serve gives: with its token as the fragment."""
        return f"http://localhost:{self.port()}/#token={self.tokens[-1]}"

    def record(self, port: int | None = None, host: str | None = None) -> Path:
        """The serve file of this host (or the one given) and the last server's port (or the one given)."""
        return self.state / "serve" / f"{host or cli.serve_host()}-{port or self.port()}.json"

    def temporary(self) -> Path:
        """An empty folder where the files dropped are kept for the rest of the test."""
        folder = Path(tempfile.mkdtemp(dir=self.root))
        patch = mock.patch.object(tempfile, "tempdir", str(folder))
        patch.start()
        self.addCleanup(patch.stop)
        return folder

    def drop_trajectory(self) -> None:
        """Drop a topology and its trajectory on the last server, which keeps them."""
        write_parm7(self.root / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        write_trajectory(self.root / "md.nc", np.stack([XYZ, XYZ]).astype(np.float32))
        files = [(name, (self.root / name).read_bytes()) for name in ("t.parm7", "md.nc")]
        query = urllib.parse.urlencode([pair for name, data in files for pair in (("name", name), ("size", len(data)))])
        request = urllib.request.Request(f"http://127.0.0.1:{self.port()}/api/drop?{query}",
                                         data=b"".join(data for _, data in files),
                                         headers={"X-Vitrall-Token": self.tokens[-1]})
        with urllib.request.urlopen(request, timeout=10) as response:
            self.assertEqual(json.loads(response.read()), {"entries": [{"name": "md", "kind": "trajectory"}]})

    def launched(self) -> list:
        deadline = time.time() + 30
        while not self.arguments.is_file() and time.time() < deadline:
            time.sleep(0.05)
        return json.loads(self.arguments.read_text())


class ServeOpenTest(ServeCase):
    """`vitrall serve`, with and without --open."""

    def test_no_option_gives_an_engine(self):
        for words in (["serve"], ["check", "--browser", "none"], []):  # vitrall finds the interactions by itself
            with self.subTest(words=words), contextlib.redirect_stderr(io.StringIO()) as err, \
                    self.assertRaises(SystemExit) as refused:
                cli.main([*words, "--interactions", str(self.root)])
            self.assertEqual(refused.exception.code, 2)
            self.assertIn("unrecognized arguments: --interactions", err.getvalue())
        self.assertEqual(self.servers, [])

    def test_open_with_the_browser_given(self):
        out = self.serve("--open", "--browser", str(self.fake),
                         env={"VITRALL_BROWSER_PROFILE": self.profile,
                              "VITRALL_BROWSER_ARGS": "--headless=new --disable-gpu"})
        self.assertEqual(self.launched(), ["--app=" + self.url(), "--user-data-dir=" + self.profile, "--no-first-run",
                                           "--no-default-browser-check", "--force-high-performance-gpu",
                                           "--headless=new", "--disable-gpu"])
        lines = out.getvalue().splitlines()
        self.assertEqual(lines[0], f"Vitrall is serving 0 scene(s) at {self.url()}  (Ctrl+C to stop)")
        self.assertEqual(lines[1:], [f"opening a window: {self.fake} with the profile {self.profile}"])

    def test_open_with_the_browser_found(self):
        environment = {key: value for key, value in os.environ.items() if key != "VITRALL_BROWSER_ARGS"}
        environment["VITRALL_BROWSER_PROFILE"] = self.profile
        with mock.patch.dict(os.environ, environment, clear=True), \
                mock.patch.object(cli.browser, "find_browser", return_value=str(self.fake)):
            out = self.serve("--open")
        self.assertEqual(self.launched(), ["--app=" + self.url(), "--user-data-dir=" + self.profile, "--no-first-run",
                                           "--no-default-browser-check", "--force-high-performance-gpu"])
        self.assertEqual(out.getvalue().splitlines()[1:], [f"opening a window: {self.fake} with the profile {self.profile}"])

    def test_refused_without_a_browser(self):
        with mock.patch.object(cli.browser, "find_browser", return_value=None), \
                mock.patch.object(cli.browser, "launch", side_effect=AssertionError("launched")), \
                mock.patch.object(cli, "start", side_effect=AssertionError("served")):
            with self.assertRaises(SystemExit) as refused:
                cli.main(["serve", "--open", "--results", str(self.root / "results")])
        self.assertTrue(str(refused.exception.code).startswith("--open:"), refused.exception.code)
        self.assertIn("--browser PATH", str(refused.exception.code))

    def test_without_open_nothing_is_opened(self):
        with mock.patch.object(cli.browser, "launch", side_effect=AssertionError("launched")), \
                mock.patch.object(cli.browser, "find_browser", side_effect=AssertionError("looked for a browser")):
            out = self.serve("--browser", str(self.fake))
        self.assertEqual(len(out.getvalue().splitlines()), 1)
        self.assertFalse(self.arguments.exists())

    def test_view_reports_are_printed(self):
        out = self.serve()

        def post(name, report):
            request = urllib.request.Request(f"http://127.0.0.1:{self.port()}/api/report/{name}",
                                             data=json.dumps(report).encode(), method="POST",
                                             headers={"X-Vitrall-Token": self.tokens[-1]})
            with contextlib.redirect_stdout(out), urllib.request.urlopen(request) as response:
                self.assertEqual(response.status, 200)

        post("view", {"webgpu": True, "adapter": {"vendor": "nvidia", "architecture": "ampere"}, "error": None,
                      "message_shown": False, "user_agent": "test"})
        post("other", {"adapter": None, "error": "no WebGPU adapter"})
        post("view", {"webgpu": True, "adapter": None, "error": "no WebGPU adapter", "message_shown": True,
                      "user_agent": "test"})
        self.assertEqual(out.getvalue().splitlines()[1:], [
            "view: WebGPU on nvidia ampere",
            "view: no WebGPU adapter - turn on graphics acceleration (chrome://settings/system or "
            "edge://settings/system) and relaunch the browser, or run vitrall serve --open"])

    def test_the_server_gets_the_token_of_the_address(self):
        out = self.serve()
        token = self.tokens[-1]
        self.assertIsInstance(token, str)
        self.assertGreaterEqual(len(token), 32)  # secrets.token_urlsafe(24): 24 bytes, 32 characters
        self.assertEqual(urllib.parse.parse_qs(out.getvalue().splitlines()[0].split()[6].partition("#")[2]),
                         {"token": [token]})
        self.assertEqual(api_status(self.port(), "/api/scenes", token), 200)
        self.assertEqual(api_status(self.port(), "/api/scenes", None), 401)
        self.assertEqual(api_status(self.port(), "/api/scenes", token[:-1]), 401)
        self.serve()
        self.assertNotEqual(self.tokens[-1], token)  # a new token for each serve

    def test_the_serve_file(self):
        self.state = self.root / "missing" / "state"
        seen = {}

        def look():
            path = self.record()
            seen["modes"] = [mode(self.state.parent), mode(self.state), mode(self.state / "serve"), mode(path)]
            seen["files"] = sorted(p.name for p in (self.state / "serve").iterdir())
            seen["content"] = json.loads(path.read_text())

        previous = os.umask(0o022)
        try:
            out = self.serve(sleep=look)
        finally:
            os.umask(previous)
        self.assertEqual(seen["modes"], [0o700, 0o700, 0o700, 0o600])
        self.assertEqual(seen["files"], [f"{cli.serve_host()}-{self.port()}.json"])
        content = seen["content"]
        self.assertEqual(sorted(content), ["host", "pid", "port", "started", "token", "url"])
        self.assertEqual(content["host"], cli.serve_host())
        self.assertEqual(content["port"], self.port())
        self.assertEqual(content["token"], self.tokens[-1])
        self.assertEqual(content["pid"], os.getpid())
        self.assertEqual(content["url"], self.url())
        self.assertIn(self.url(), out.getvalue().splitlines()[0])
        started = datetime.datetime.fromisoformat(content["started"])
        self.assertEqual(started.utcoffset(), datetime.timedelta(0))
        self.assertLess(abs(datetime.datetime.now(datetime.timezone.utc) - started), datetime.timedelta(minutes=5))
        self.assertEqual(list((self.state / "serve").iterdir()), [])  # removed after Ctrl+C

    def test_the_serve_file_names_its_host(self):
        port = free_port()
        other = self.record(port, "node-b")
        other.parent.mkdir(parents=True)
        other.write_text('{"host": "node-b"}')  # a serve on another node sharing the home, on the same port
        seen = {}

        def look():
            seen["files"] = sorted(p.name for p in (self.state / "serve").iterdir())
            seen["host"] = json.loads(self.record(host="node_a_1_x").read_text())["host"]

        with mock.patch.object(cli.socket, "gethostname", return_value="node a/1:x"):
            self.assertEqual(cli.serve_host(), "node_a_1_x")
            self.serve("--port", str(port), sleep=look)
        self.assertEqual(self.port(), port)
        self.assertEqual(seen, {"files": [f"node-b-{port}.json", f"node_a_1_x-{port}.json"], "host": "node_a_1_x"})
        self.assertEqual(sorted(p.name for p in (self.state / "serve").iterdir()), [f"node-b-{port}.json"])
        self.assertEqual(other.read_text(), '{"host": "node-b"}')  # the other node's file is left alone

    def test_a_stale_serve_file_is_replaced_whole(self):
        port = free_port()
        stale = self.record(port)
        stale.parent.mkdir(parents=True)
        stale.write_text('{"stale": true}')
        real_dump = json.dump
        seen = {}

        def dump(content, file):
            others = [p for p in (self.state / "serve").iterdir() if p != stale]
            seen["while writing"] = (stale.read_text(), [mode(p) for p in others])
            real_dump(content, file)

        def look():
            seen["files"] = sorted(p.name for p in (self.state / "serve").iterdir())
            seen["content"] = json.loads(stale.read_text())

        with mock.patch.object(cli.json, "dump", side_effect=dump):
            self.serve("--port", str(port), sleep=look)
        self.assertEqual(seen["while writing"], ('{"stale": true}', [0o600]))  # intact; the new one at another name
        self.assertEqual(seen["files"], [stale.name])
        self.assertEqual(seen["content"]["token"], self.tokens[-1])
        self.assertEqual(seen["content"]["url"], self.url())
        self.assertEqual(list((self.state / "serve").iterdir()), [])

    def test_the_serve_file_removed_after_an_interruption_while_writing_it(self):
        (self.state / "serve").mkdir(parents=True)
        for error in (KeyboardInterrupt(), OSError(28, "No space left on device")):
            port = free_port()
            self.record(port).write_text('{"stale": true}')

            def dump(content, file):
                file.write('{"host": ')
                file.flush()
                self.assertEqual(len(list((self.state / "serve").iterdir())), 2)  # the stale file and ours
                raise error

            with self.subTest(error=error), mock.patch.object(cli.json, "dump", side_effect=dump):
                if isinstance(error, KeyboardInterrupt):
                    self.assertEqual(self.serve("--port", str(port)).getvalue(), "")  # ended before printing
                else:
                    with self.assertRaises(OSError):
                        self.serve("--port", str(port))
                self.assertEqual(list((self.state / "serve").iterdir()), [])

    def test_the_serve_file_in_an_existing_state(self):
        self.state.mkdir(mode=0o755)
        os.chmod(self.state, 0o755)
        seen = {}

        def look():
            seen["modes"] = [mode(self.state), mode(self.state / "serve"), mode(self.record())]

        self.serve(sleep=look)
        self.assertEqual(seen["modes"], [0o755, 0o700, 0o600])  # an existing directory is left as it is
        self.assertEqual(list((self.state / "serve").iterdir()), [])

    def test_the_serve_file_defaults_to_the_home(self):
        home = self.root / "home"
        home.mkdir()
        seen = {}

        def look():
            seen["files"] = sorted(p.name for p in (home / ".vitrall" / "serve").iterdir())
            seen["mode"] = mode(home / ".vitrall")

        self.state = None  # VITRALL_STATE unset
        with mock.patch.object(cli.Path, "home", return_value=home):
            self.serve(sleep=look)
        self.assertEqual(seen, {"files": [f"{cli.serve_host()}-{self.port()}.json"], "mode": 0o700})
        self.assertEqual(list((home / ".vitrall" / "serve").iterdir()), [])

    @unittest.skipIf(os.name == "nt", "SIGTERM cannot be caught on Windows")
    def test_sigterm_ends_serve_as_ctrl_c(self):
        before = signal.getsignal(signal.SIGTERM)
        seen = {}

        def terminate():
            seen["file"] = self.record().is_file()
            os.kill(os.getpid(), signal.SIGTERM)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                pass
            raise AssertionError("SIGTERM did not end serve")

        self.serve(sleep=terminate)
        self.assertTrue(seen["file"])
        self.assertEqual(list((self.state / "serve").iterdir()), [])  # removed, as after Ctrl+C
        self.assertEqual(signal.getsignal(signal.SIGTERM), before)

    def test_ssh_line(self):
        expected = (f"over SSH: ssh -N -L {{port}}:127.0.0.1:{{port}} alice@node7.cluster.example "
                    f"(add -J alice@LOGIN for a node behind a login node), then open the address {{then}}")
        for name, value in (("SSH_CONNECTION", "10.0.0.1 51234 10.0.0.7 22"), ("SLURM_JOB_ID", "123456"),
                            ("PBS_JOBID", "789.server")):
            with self.subTest(name=name), mock.patch.object(cli.getpass, "getuser", return_value="alice"), \
                    mock.patch.object(cli.socket, "getfqdn", return_value="node7.cluster.example"):
                lines = self.serve(env={name: value}).getvalue().splitlines()
                if name == "SSH_CONNECTION":
                    self.assertEqual(lines, [f"Vitrall is serving 0 scene(s) at {self.url()}  (Ctrl+C to stop)",
                                             expected.format(port=self.port(), then="above")])
                else:  # a batch job: no token in its output
                    self.assertEqual(lines, [f"Vitrall is serving 0 scene(s) at http://localhost:{self.port()}/  "
                                             f"(Ctrl+C to stop; vitrall url on this node gives the address with its "
                                             f"token)",
                                             expected.format(port=self.port(), then="vitrall url gives")])

    def test_ssh_line_comes_before_any_other(self):
        with mock.patch.object(cli.getpass, "getuser", return_value="alice"), \
                mock.patch.object(cli.socket, "getfqdn", return_value="node7"):
            out = self.serve("--open", "--browser", str(self.fake),
                             env={"SSH_CONNECTION": "10.0.0.1 51234 10.0.0.7 22",
                                  "VITRALL_BROWSER_PROFILE": self.profile, "VITRALL_BROWSER_ARGS": ""})
        self.assertEqual(self.launched()[0], "--app=" + self.url())
        lines = out.getvalue().splitlines()
        self.assertEqual(len(lines), 3, lines)
        self.assertTrue(lines[1].startswith(f"over SSH: ssh -N -L {self.port()}:127.0.0.1:{self.port()} alice@node7 "),
                        lines)
        self.assertEqual(lines[2], f"opening a window: {self.fake} with the profile {self.profile}")

    def test_no_ssh_line_outside_ssh_and_jobs(self):
        with mock.patch.object(cli.getpass, "getuser", side_effect=AssertionError("asked for the user")):
            lines = self.serve(env={"SSH_CONNECTION": "", "SLURM_JOB_ID": "", "PBS_JOBID": ""}).getvalue().splitlines()
            self.assertEqual(lines, [f"Vitrall is serving 0 scene(s) at {self.url()}  (Ctrl+C to stop)"])
            lines = self.serve().getvalue().splitlines()
            self.assertEqual(lines, [f"Vitrall is serving 0 scene(s) at {self.url()}  (Ctrl+C to stop)"])

    def test_the_files_dropped_go_when_serve_ends(self):
        kept = self.temporary()
        seen = []

        def drop():
            self.drop_trajectory()
            seen.append(sorted(p.name for p in kept.rglob("*") if p.is_file()))

        def drop_and_fail():
            drop()
            raise OSError("serve fails")

        def drop_and_terminate():
            drop()
            signal.raise_signal(signal.SIGTERM)

        self.serve(sleep=drop)
        self.serve(sleep=drop_and_terminate)
        with self.assertRaisesRegex(OSError, "serve fails"):
            self.serve(sleep=drop_and_fail)
        self.assertEqual(seen, [["md.nc", "t.parm7"]] * 3)
        self.assertEqual([drops.closed for drops in self.drops], [True] * 3)
        self.assertEqual(list(kept.iterdir()), [])

    def test_the_files_dropped_go_when_check_ends(self):
        kept = self.temporary()
        before = signal.getsignal(signal.SIGTERM)
        seen = []

        def drop():
            self.drop_trajectory()
            seen.append(sorted(p.name for p in kept.rglob("*") if p.is_file()))

        self.headless("check", during=drop)
        self.assertEqual(list(kept.iterdir()), [])

        def fail(*args):
            drop()
            raise OSError("no browser")

        def terminate(*args):
            drop()
            signal.raise_signal(signal.SIGTERM)

        for run, error in ((fail, OSError), (terminate, KeyboardInterrupt)):
            with self.subTest(error=error), mock.patch.object(cli.headless, "run", side_effect=run), \
                    self.assertRaises(error):
                cli.main(["check", "--browser", "edge", "--results", str(self.root / "results")])
            self.assertEqual(list(kept.iterdir()), [])
        self.assertEqual(seen, [["md.nc", "t.parm7"]] * 3)
        self.assertEqual([drops.closed for drops in self.drops], [True] * 3)
        self.assertEqual(signal.getsignal(signal.SIGTERM), before)

    def test_bench_takes_no_drops(self):
        plan = self.root / "plan.json"
        plan.write_text('{"cases": []}')
        self.headless("bench", "--plan", str(plan))
        self.assertEqual(self.drops, [None])

    def headless(self, command, *options, during=None):
        """Run check or bench with a fake headless browser, which calls during() when given; the address it was
        given, and what the server answered the token of that address."""
        given = {}

        def run(browser, url, inbox, name, timeout):
            given["url"] = url
            token = urllib.parse.parse_qs(urllib.parse.urlsplit(url).fragment)["token"][0]
            port = urllib.parse.urlsplit(url).port
            given["statuses"] = [api_status(port, "/api/scenes", token), api_status(port, "/api/scenes", None)]
            if during is not None:
                during()
            inbox.put(name, ".json", b"{}")
            return True

        out = io.StringIO()
        with mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state)}), \
                mock.patch.object(cli.headless, "run", side_effect=run), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
            code = cli.main([command, "--browser", "edge", "--results", str(self.root / "results"), *options])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out.getvalue()), {})
        self.assertEqual(given["statuses"], [200, 401])
        self.assertFalse(self.state.exists())  # check and bench write no serve file
        return given["url"]

    def test_check_address(self):
        url = self.headless("check", "--name", "mine")
        self.assertEqual(url, f"http://localhost:{self.port()}/?check=mine#token={self.tokens[-1]}")

    def test_bench_address(self):
        plan = self.root / "plan.json"
        plan.write_text('{"cases": []}')
        url = self.headless("bench", "--plan", str(plan), "--name", "figures")
        self.assertEqual(url, f"http://localhost:{self.port()}/?bench=figures&plan=plan#token={self.tokens[-1]}")

    def test_headless_results_that_cannot_be_a_folder(self):
        taken, plan = self.root / "taken", self.root / "plan.json"
        taken.write_text("a file")
        plan.write_text('{"cases": []}')
        for command in (["check"], ["bench", "--plan", str(plan)]):
            for results in (taken, taken / "deep" / "er"):
                with self.subTest(command=command[0], results=results), \
                        mock.patch.object(cli.headless, "run", side_effect=AssertionError("launched")), \
                        self.assertRaises(SystemExit) as refused:
                    cli.main([*command, "--browser", "edge", "--results", str(results)])
                self.assertEqual(refused.exception.code, f"--results {results}: {taken} is not a folder")
        self.assertEqual(self.servers, [])
        cli.check_results(self.root / "missing" / "deep")  # made later, when the report arrives
        self.assertFalse((self.root / "missing").exists())


class ViewTest(ServeCase):
    """`vitrall [FILE ...]`, typed in a folder of files. find_browser gives the fake browser, so that no window ever
    opens; a test that runs without one says so."""

    NO_BROWSER = "no Chrome, Edge or Chromium found: open the address above in one, or give --browser PATH"
    SSH = {"SSH_CONNECTION": "10.0.0.1 51234 10.0.0.7 22"}

    def setUp(self):
        super().setUp()
        self.folder = self.root / "files"
        self.folder.mkdir()
        pdb, poses = DATA / "pdb", DATA / "poses"
        for source in (pdb / "1L2Y.pdb", pdb / "3PTB.pdb", poses / "3PTB_receptor.pdbqt",
                       poses / "benzamidine_vina_out.pdbqt"):
            shutil.copy(source, self.folder / source.name)
        write_parm7(self.folder / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        write_rst7(self.folder / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        patch = mock.patch.object(cli.browser, "find_browser", return_value=str(self.fake))
        self.find_browser = patch.start()
        self.addCleanup(patch.stop)

    def view(self, *words, env=None, sleep=None, nap=None) -> list[str]:
        """The lines `vitrall WORDS` printed until it slept (after calling sleep() when given), or until it ended
        with nap in the place of time.sleep, run in self.folder outside any SSH session or job unless env says so."""
        def interrupt(seconds):
            if sleep is not None:
                sleep()
            raise KeyboardInterrupt

        environment = {"VITRALL_STATE": str(self.state), "VITRALL_BROWSER_PROFILE": self.profile,
                       "VITRALL_BROWSER_ARGS": "", **(env or {})}
        out, previous = io.StringIO(), os.getcwd()
        os.chdir(self.folder)
        try:
            with mock.patch.dict(os.environ, environment), \
                    mock.patch.object(cli.time, "sleep", side_effect=nap or interrupt), \
                    contextlib.redirect_stdout(out):
                for name in REMOTE:
                    if name not in environment:
                        os.environ.pop(name, None)
                self.assertEqual(cli.main(list(words)), 0)
        finally:
            os.chdir(previous)
        return out.getvalue().splitlines()

    def refused(self, *words, env=None) -> str:
        """Why `vitrall WORDS` ends before serving anything: no server, no window, no results folder."""
        before = len(self.servers), len(self.processes)
        with self.assertRaises(SystemExit, msg=words) as refused:
            self.view(*words, env=env)
        self.assertEqual((len(self.servers), len(self.processes)), before)
        self.assertFalse((self.folder / "results").exists())
        self.assertIsInstance(refused.exception.code, str)  # printed on standard error, with exit code 1
        return refused.exception.code

    def serving(self, scenes: int) -> str:
        return f"Vitrall is serving {scenes} scene(s) at {self.url()}  (Ctrl+C to stop)"

    def opened(self) -> str:
        return f"opening a window: {self.fake} with the profile {self.profile}"

    def ask(self, path: str, body: bytes | None = None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.port()}{path}", data=body,
                                         headers={"X-Vitrall-Token": self.tokens[-1]})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.loads(response.read())

    def test_one_file(self):
        seen = {}

        def look():
            seen["scenes"] = self.ask("/api/scenes")
            seen["record"] = self.record().is_file()

        self.assertEqual(self.view("3PTB.pdb", sleep=look),
                         [self.serving(1), "3PTB (structure): 3PTB.pdb", self.opened()])
        self.assertEqual(seen, {"scenes": [{"name": "3PTB", "kind": "structure"}], "record": True})
        self.assertFalse(self.record().exists())
        self.assertEqual(self.launched()[:2], ["--app=" + self.url(), "--user-data-dir=" + self.profile])

    def test_files_and_options_in_any_order(self):
        lines = self.view("--port", "0", "1L2Y.pdb", "--structure", "1L2Y=3PTB.pdb", "t.parm7", "--poses",
                          "benzamidine_vina_out.pdbqt", "./1L2Y.pdb", "t.rst7")
        self.assertEqual(lines, [self.serving(5), "1L2Y_2 (structure): 1L2Y.pdb", "1L2Y_3 (structure): ./1L2Y.pdb",
                                 "t (structure): t.parm7 + t.rst7", self.opened()])

    def test_the_files_shown_beside_the_first(self):
        for words, beside in (([], set()),
                              (["1L2Y.pdb"], set()),
                              (["3PTB_receptor.pdbqt", "benzamidine_vina_out.pdbqt"], set()),  # one docking
                              (["1L2Y.pdb", "benzamidine_vina_out.pdbqt", "./1L2Y.pdb", "t.parm7", "t.rst7"],
                               {"benzamidine_vina_out", "1L2Y_2", "t"}),
                              (["1L2Y.pdb", "3PTB.pdb", "--tile", "2"], {"3PTB"}),
                              (["--structure", "a=1L2Y.pdb", "--structure", "b=3PTB.pdb"], set()),
                              (["1L2Y.pdb", "--structure", "a=3PTB.pdb"], set()),
                              (["--structure", "3PTB=1L2Y.pdb", "1L2Y.pdb", "3PTB.pdb"], {"3PTB_2"})):
            with self.subTest(words=words):
                self.view(*words)
                self.assertEqual(self.beside[-1], beside)
        seen = []
        self.view("1L2Y.pdb", "3PTB.pdb", "--structure", "a=1L2Y.pdb", sleep=lambda: seen.extend(self.ask("/api/scenes")))
        self.assertEqual(seen, [{"name": "1L2Y", "kind": "structure"},
                                {"name": "3PTB", "kind": "structure", "beside": True},
                                {"name": "a", "kind": "structure"}])

    def test_serve_shows_its_first_scene_alone(self):
        self.serve("--structure", f"a={self.folder / '1L2Y.pdb'}", "--structure", f"b={self.folder / '3PTB.pdb'}")
        self.assertEqual(self.beside, [frozenset()])

    def test_a_docking(self):
        for words in (("3PTB_receptor.pdbqt", "benzamidine_vina_out.pdbqt"),
                      ("benzamidine_vina_out.pdbqt", "3PTB_receptor.pdbqt")):
            with self.subTest(words=words):
                self.assertEqual(self.view(*words)[1], "benzamidine_vina_out (poses): "
                                                       "3PTB_receptor.pdbqt + benzamidine_vina_out.pdbqt")

    def test_no_file(self):
        self.assertEqual(self.view(), [self.serving(0), "nothing is open yet: drop files on the window, or vitrall "
                                                        "open FILE adds them", self.opened()])
        self.assertEqual(self.view("--structure", "a=1L2Y.pdb"), [self.serving(1), self.opened()])

    def test_the_command_lines_own_words(self):
        with mock.patch.object(sys, "argv", ["vitrall", "nothing.pdb"]), self.assertRaises(SystemExit) as refused:
            cli.main()
        self.assertEqual(refused.exception.code, "vitrall: nothing.pdb: no such file")

    def test_a_word_without_its_extension(self):
        self.assertEqual(self.view("1L2Y")[1], "1L2Y (structure): 1L2Y.pdb")
        (self.folder / "1L2Y.cif").write_text("")
        self.assertEqual(self.refused("1L2Y"), "vitrall: 1L2Y: which one? 1L2Y.pdb, 1L2Y.cif")
        shutil.copy(self.folder / "t.rst7", self.folder / "restart")  # a file as it is typed needs no extension
        self.assertEqual(self.view("t.parm7", "restart")[1], "restart (structure): t.parm7 + restart")

    def test_refused_files(self):
        (self.folder / "runs").mkdir()
        (self.folder / "notes.txt").write_text("a note\n")
        (self.folder / "broken.pdb").write_text("no atoms here\n")
        (self.folder / "broken.sdf").write_text("a molecule\n")
        for words, message in ((["nothing.pdb"], "vitrall: nothing.pdb: no such file"),
                               (["nothing"], "vitrall: nothing: no such file"),
                               (["1L2Y.pdb", "nothing.pdb", "runs"], "vitrall: nothing.pdb: no such file"),
                               (["runs"], "vitrall: runs: a folder, not a file"),
                               (["broken.pdb"], "vitrall: broken.pdb: no atoms"),
                               (["1L2Y.pdb", "broken.sdf", "3PTB.pdb"],
                                "vitrall: broken.sdf: broken.sdf: record 1 ends before its counts line"),
                               (["t.parm7"], "vitrall: t.parm7: a topology needs its coordinates or trajectory too"),
                               (["t.rst7"], "vitrall: t.rst7: give its topology too (.parm7, .prmtop or .top)")):
            with self.subTest(words=words):
                self.assertEqual(self.refused(*words), message)
        self.assertTrue(self.refused("notes.txt").startswith("vitrall: notes.txt: unsupported extension '.txt'; "))
        (self.folder / "bad.rst7").write_text("too short\n")
        self.assertTrue(self.refused("t.parm7", "bad.rst7").startswith("vitrall: t.parm7 + bad.rst7: "))
        with mock.patch.object(typed, "add_files", side_effect=KeyError("CA")):  # not a ValueError
            self.assertEqual(self.refused("1L2Y.pdb"), "vitrall: 1L2Y.pdb: 'CA'")

    def test_a_mistyped_command(self):
        self.assertEqual(self.refused("serv"), "vitrall: serv: no such file (did you mean the command 'serve'?)")
        self.assertEqual(self.refused("chekc", "1L2Y.pdb"),
                         "vitrall: chekc: no such file (did you mean the command 'check'?)")
        for words in (["./serv"], ["serv.pdb"], ["1L2Y.pdb", "serv"], ["--port", "0", "serv"]):
            with self.subTest(words=words):
                self.assertTrue(self.refused(*words).endswith(": no such file"))

    def test_a_file_named_as_a_command(self):
        shutil.copy(self.folder / "t.rst7", self.folder / "serve")
        self.assertEqual(self.view("./serve", "t.parm7")[1], "serve (structure): t.parm7 + ./serve")

    def test_the_browser_found_or_given(self):
        self.view("1L2Y.pdb")
        self.assertEqual(self.find_browser.call_count, 1)
        self.find_browser.side_effect = AssertionError("looked for a browser")
        self.assertEqual(self.view("1L2Y.pdb", "--browser", str(self.fake))[-1], self.opened())
        self.assertEqual(len(self.processes), 2)

    def test_no_browser_found(self):
        self.find_browser.return_value = None
        self.assertEqual(self.view("1L2Y.pdb"), [self.serving(1), "1L2Y (structure): 1L2Y.pdb", self.NO_BROWSER])
        self.assertEqual(self.processes, [])

    def test_over_ssh_and_in_jobs_no_browser_is_looked_for(self):
        self.find_browser.side_effect = AssertionError("looked for a browser")
        for name in REMOTE:
            with self.subTest(name=name):
                lines = self.view("1L2Y.pdb", env={name: "1"})
                self.assertEqual(lines[3:], cli.TO_LINK.splitlines() if name == "SSH_CONNECTION" else [], lines)
                self.assertEqual(lines[1], "1L2Y (structure): 1L2Y.pdb")
                self.assertTrue(lines[2].startswith("over SSH: ssh -N -L "), lines)
        self.assertEqual(self.processes, [])
        lines = self.view("1L2Y.pdb", "--browser", str(self.fake), env=self.SSH)  # asked for: launched
        self.assertTrue(lines[2].startswith("over SSH: "), lines)
        self.assertEqual(lines[3:], [self.opened()])

    WINDOW_CLOSED = "the window was closed: vitrall ends (--stay keeps it running)"

    def fake_time(self, steps: dict, naps: int = 60) -> "FakeTime":
        """A fake time for the main loop and the server's Presence, with what happens after each nap (by its number)
        to that Presence. Ctrl+C comes at the last of naps."""
        fake = FakeTime(self, steps, naps)
        patch = mock.patch.object(server, "Presence", lambda: Presence(lambda: fake.now))
        patch.start()
        self.addCleanup(patch.stop)
        return fake

    def test_the_window_closed_ends_it(self):
        before = signal.getsignal(signal.SIGTERM)
        seen = {}

        def opened(presence):
            seen["record"] = self.record().is_file()
            presence.begin()
            presence.stream()

        # Open from the 3rd nap to the 30th, reloaded (9 s without a request) and closed at the 45th.
        fake = self.fake_time({3: opened, 30: Presence.end, 39: opened, 45: Presence.end})
        lines = self.view("1L2Y.pdb", nap=fake.sleep)
        self.assertEqual(lines, [self.serving(1), "1L2Y (structure): 1L2Y.pdb", self.opened(), self.WINDOW_CLOSED])
        self.assertEqual(fake.naps, [1] * (45 + cli.WINDOW_SECONDS))
        self.assertTrue(seen["record"])
        self.assertEqual(list((self.state / "serve").iterdir()), [])
        self.assertEqual(signal.getsignal(signal.SIGTERM), before)

    def test_the_files_dropped_go_when_it_ends(self):
        kept = self.temporary()
        seen = []

        def drop(presence=None):
            self.drop_trajectory()
            # The server's thread ends the request a moment after its answer is here, and the fake time does not wait.
            for _ in range(5000):
                if presence is None or not presence._serving:
                    break
                threading.Event().wait(0.002)
            seen.append(sorted(p.name for p in kept.rglob("*") if p.is_file()))

        self.view("1L2Y.pdb", sleep=drop)  # until Ctrl+C
        self.assertEqual(list(kept.iterdir()), [])
        fake = self.fake_time({1: open_and_close, 2: drop})
        self.assertEqual(self.view("1L2Y.pdb", nap=fake.sleep)[-1], self.WINDOW_CLOSED)
        self.assertEqual(list(kept.iterdir()), [])
        self.assertEqual(seen, [["md.nc", "t.parm7"]] * 2)
        self.assertEqual([drops.closed for drops in self.drops], [True] * 2)

    def test_a_request_starts_the_wait_again(self):
        def request(presence):  # `vitrall cmd`, say
            presence.begin()
            presence.end()

        fake = self.fake_time({1: open_and_close, 8: request})
        self.assertEqual(self.view(nap=fake.sleep)[-1], self.WINDOW_CLOSED)  # `vitrall` alone
        self.assertEqual(len(fake.naps), 8 + cli.WINDOW_SECONDS)

    def test_what_does_not_end_with_its_window(self):
        def runs(run, steps):
            fake = self.fake_time(steps)
            lines = run(fake.sleep)
            self.assertEqual(len(fake.naps), 60)  # until Ctrl+C
            self.assertNotIn(self.WINDOW_CLOSED, lines)
            return lines

        closed = {1: open_and_close}
        with self.subTest("--stay"):
            self.assertEqual(runs(lambda nap: self.view("--stay", "1L2Y.pdb", nap=nap), closed)[-1], self.opened())
        with self.subTest("a page that never opened its event stream"):
            runs(lambda nap: self.view("1L2Y.pdb", nap=nap), {1: Presence.begin, 2: Presence.end})
        with self.subTest("serve --open"):
            lines = runs(lambda nap: self.serve("--open", "--browser", str(self.fake), nap=nap, env={
                "VITRALL_BROWSER_PROFILE": self.profile, "VITRALL_BROWSER_ARGS": ""}).getvalue().splitlines(), closed)
            self.assertEqual(lines[-1], self.opened())
        with self.subTest("serve"):
            runs(lambda nap: self.serve(nap=nap).getvalue().splitlines(), closed)
        launched = len(self.processes)
        with self.subTest("over SSH"):
            runs(lambda nap: self.view("1L2Y.pdb", env=self.SSH, nap=nap), closed)
        with self.subTest("no browser found"):
            self.find_browser.return_value = None
            self.assertEqual(runs(lambda nap: self.view("1L2Y.pdb", nap=nap), closed)[-1], self.NO_BROWSER)
        self.assertEqual(len(self.processes), launched)

    def test_a_window_that_is_late(self):
        def naps(run, steps) -> list:
            fake = self.fake_time(steps, naps=30)
            lines = run(fake.sleep)
            late = [line for line in lines if line.startswith("still waiting for the window")]
            self.assertEqual(late, lines[-1:] if late else [], lines)  # once, and nothing after it
            return [len(late), *fake.naps]

        def serve(nap):
            return self.serve("--open", "--browser", str(self.fake), nap=nap, env={
                "VITRALL_BROWSER_PROFILE": self.profile, "VITRALL_BROWSER_ARGS": ""}).getvalue().splitlines()

        def report(presence):
            self.ask("/api/report/view", b'{"adapter": null, "error": "x"}')

        def view(nap):
            return self.view("1L2Y.pdb", nap=nap)

        self.assertEqual(naps(view, {}), [1] + [1] * 30)
        self.assertEqual(naps(serve, {}), [1] + [1] * cli.browser.SLOW_SECONDS + [3600] * (30 - cli.browser.SLOW_SECONDS))
        for what, step in (("a view", Presence.stream), ("a page that cannot draw", report)):
            with self.subTest(what):
                self.assertEqual(naps(view, {cli.browser.SLOW_SECONDS: step})[0], 0)
                self.assertEqual(naps(serve, {4: step}), [0] + [1] * 4 + [3600] * 26)
        with self.subTest("no window asked for"):
            self.assertEqual(naps(lambda nap: self.serve(nap=nap).getvalue().splitlines(), {}), [0] + [3600] * 30)

    def test_stay_is_not_an_option_of_serve(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as refused:
            cli.main(["serve", "--stay"])
        self.assertEqual(refused.exception.code, 2)

    def test_results_made_by_the_first_figure(self):
        seen = {}

        def post():
            report = json.dumps({"adapter": {"vendor": "nvidia"}}).encode()
            seen["report"] = self.ask("/api/report/view", report)
            seen["sessions"] = self.ask("/api/sessions")
            seen["before"] = (self.folder / "results").exists()
            seen["figure"] = self.ask("/api/image/shot", b"\x89PNG")

        lines = self.view("1L2Y.pdb", sleep=post)
        self.assertEqual(lines[-1], "view: WebGPU on nvidia")  # the view's line, as serve prints it
        self.assertEqual(seen, {"report": {"saved": None}, "sessions": [], "before": False,
                                "figure": {"saved": str(Path("results") / "shot.png")}})
        self.assertEqual([p.name for p in (self.folder / "results").iterdir()], ["shot.png"])

    def test_serve_keeps_the_views_report(self):
        self.serve(sleep=lambda: self.ask("/api/report/view", b'{"adapter": null, "error": "x"}'))
        self.assertEqual([p.name for p in (self.root / "results").iterdir()], ["view.json"])

    def test_help(self):
        def text(*words):
            out = io.StringIO()
            with contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as ended:
                cli.main(list(words))
            self.assertEqual(ended.exception.code, 0)
            return out.getvalue()

        for columns in ("60", "200"):
            with self.subTest(columns=columns), mock.patch.dict(os.environ, {"COLUMNS": columns}):
                for words in (["-h"], ["--help"]):
                    for wanted in ("vitrall [FILE ...]", 'vitrall 3PTB.pdb -c "figure resn BEN"\n', "./serve", "bench"):
                        self.assertIn(wanted, text(*words))
                for words in (["1L2Y.pdb", "-h"], ["--port", "0", "--help"], ["serve", "-h"], ["check", "-h"]):
                    self.assertIn("[NAME=]TOPOLOGY,TRAJECTORY", text(*words))
                self.assertIn("./serve", text("1L2Y.pdb", "--help"))
                self.assertIn("ends about 10 seconds after its window is closed; --stay", text("1L2Y.pdb", "--help"))


def open_and_close(presence: Presence) -> None:
    """A window that opened its event stream and was closed."""
    presence.begin()
    presence.stream()
    presence.end()


class FakeTime:
    """time.sleep without waiting: each nap moves now on by its seconds, then does the step of its number to the
    Presence of the test's last server. Ctrl+C comes at the last nap."""

    def __init__(self, test: ServeCase, steps: dict, last: int):
        self.test, self.steps, self.last = test, steps, last
        self.now = 1000.0
        self.naps = []

    def sleep(self, seconds) -> None:
        self.naps.append(seconds)
        self.now += seconds
        step = self.steps.get(len(self.naps))
        if step is not None:
            step(self.test.servers[-1].presence)
        if len(self.naps) >= self.last:
            raise KeyboardInterrupt


class WindowClosedTest(unittest.TestCase):
    def test_window_closed(self):
        now = [0.0]
        presence = Presence(lambda: now[0])
        now[0] = 100.0
        self.assertFalse(cli.window_closed(presence))  # nobody has been there yet
        presence.begin()
        presence.stream()
        now[0] = 200.0
        self.assertFalse(cli.window_closed(presence))  # its stream is open
        presence.end()
        now[0] = 200.0 + cli.WINDOW_SECONDS - 0.5
        self.assertFalse(cli.window_closed(presence))
        now[0] = 200.0 + cli.WINDOW_SECONDS
        self.assertTrue(cli.window_closed(presence))
        presence.begin()
        self.assertFalse(cli.window_closed(presence))


class ShortcutCommandTest(unittest.TestCase):
    def test_shortcut_and_remove(self):
        # shortcut.py makes the launcher (tests/test_shortcut.py); the command line only hands it --remove, and needs
        # no view built for it.
        self.assertIn("shortcut", typed.COMMANDS)
        with mock.patch.object(cli.shortcut, "main", return_value=2) as made, \
                mock.patch.object(cli, "WEB", Path("/nonexistent/web")):
            self.assertEqual(cli.main(["shortcut"]), 2)
            self.assertEqual(cli.main(["shortcut", "--remove"]), 2)
        self.assertEqual([call.args for call in made.call_args_list], [(False,), (True,)])


if __name__ == "__main__":
    unittest.main()
