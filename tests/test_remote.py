"""The client side of the remote channel: remote.servers and find_server, `vitrall open` and `vitrall url` against
a server started here, and what serve prints in a batch job. And a run in pieces given to `vitrall FILE...`, here
because test_cli.py may not grow."""
import contextlib
import errno
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

import test_cli
from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, free_port, write_parm7, write_rst7, write_trajectory
from vitrall import cli, remote
from vitrall.commands import remote as remote_commands
from vitrall.events import Events
from vitrall.inbox import Inbox
from vitrall.library import Library
from vitrall.server import start

DATA = Path(__file__).parent / "data"
HOST = "node7"
TOKEN = "remote-token_0123456789abcdefghij"
REMOTE = ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")
NOT_OURS = 4_000_001  # a pid os.kill refuses with PermissionError, as another user's process (mocked)
POSIX = os.name != "nt"  # where servers() checks the pid; on Windows every record counts


class NativeWindows:
    """os as servers() sees it on native Windows (os.name == 'nt'), with an os.kill that must never be called."""

    name = "nt"

    def __init__(self):
        self.kill = mock.Mock(side_effect=AssertionError("os.kill ends the process on Windows"))

    def __getattr__(self, attribute):
        return getattr(os, attribute)


def dead_pid() -> int:
    """The pid of a process that has ended."""
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    return process.pid


def temporary_folder(test: unittest.TestCase) -> Path:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    return Path(folder.name)


class StateTest(unittest.TestCase):
    """A temporary VITRALL_STATE, and this host named HOST."""

    def setUp(self):
        self.root = temporary_folder(self).resolve()  # as os.getcwd() gives it, for the paths made absolute
        self.state = self.root / "state"
        real_kill = os.kill

        def kill(pid, signal):
            if pid == NOT_OURS:
                raise PermissionError(1, "Operation not permitted")
            return real_kill(pid, signal)

        for patch in (mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state)}),
                      mock.patch.object(remote.socket, "gethostname", return_value=HOST),
                      mock.patch.object(remote.os, "kill", side_effect=kill)):
            patch.start()
            self.addCleanup(patch.stop)

    def write(self, number: int, host: str = HOST, name: str | None = None, **fields) -> dict:
        """A serve file for the port number (of this process, started at 2026-12-01T10:00:00+00:00 unless fields
        say otherwise), at STATE/serve/HOST-NUMBER.json or at name; its record."""
        record = {"host": host, "port": number, "token": TOKEN, "pid": os.getpid(),
                  "url": f"http://localhost:{number}/#token={TOKEN}", "started": "2026-12-01T10:00:00+00:00"}
        record.update(fields)
        path = self.state / "serve" / (name or f"{host}-{number}.json")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record))
        return record


class ServersTest(StateTest):
    def test_moved_from_cli(self):
        self.assertIs(cli.state_dir, remote.state_dir)
        self.assertIs(cli.serve_host, remote.serve_host)
        self.assertIs(cli.serve_paths, remote.serve_paths)
        self.assertEqual(remote.state_dir(), self.state)
        path, temporary = remote.serve_paths(HOST, 8123)
        self.assertEqual(path, self.state / "serve" / f"{HOST}-8123.json")
        self.assertEqual(temporary.parent, path.parent)
        self.assertTrue(temporary.name.startswith(f".{HOST}-8123.json.{os.getpid()}-"), temporary.name)
        with mock.patch.object(remote.socket, "gethostname", return_value="node a/1:x"):
            self.assertEqual(remote.serve_host(), "node_a_1_x")

    def test_no_state(self):
        self.assertEqual(remote.servers(), [])
        (self.state / "serve").mkdir(parents=True)
        self.assertEqual(remote.servers(), [])

    def test_only_this_hosts_running_serves(self):
        mine = self.write(8001)
        self.write(8002, host="node8")  # another node sharing the home
        self.write(8003, host="node7-b")  # another node whose name starts as this one's
        dead = self.write(8004, pid=dead_pid())
        other_user = self.write(8005, pid=NOT_OURS)
        self.assertEqual(remote.servers(), [mine] if POSIX else [mine, dead, other_user])  # no pid check on Windows

    def test_malformed_files_are_skipped(self):
        mine = self.write(8001)
        folder = self.state / "serve"
        (folder / f"{HOST}-8002.json").write_text('{"host": "node7", "port": 8002')  # half a file
        (folder / f"{HOST}-8003.json").write_text("[1, 2, 3]")  # not an object
        (folder / f"{HOST}-8004.json").write_bytes(b"\xff\xfe not text")
        (folder / f"{HOST}-8005.json").write_text("NaN")
        (folder / f"{HOST}-8006.json").mkdir()  # not a file
        record = self.write(8007)
        del record["started"]  # five of the six fields
        (folder / f"{HOST}-8007.json").write_text(json.dumps(record))
        self.write(8008, port="8008")
        self.write(8009, pid=str(os.getpid()))
        self.write(8012, token=None)
        self.write(8013, name=f".{HOST}-8013.json.123-abcd.tmp")  # a serve file being written
        self.assertEqual(remote.servers(), [mine])

    @unittest.skipUnless(POSIX, "the pid is checked on POSIX only")
    def test_process_group_pids_are_skipped(self):
        mine = self.write(8001)
        self.write(8010, pid=0)  # 0 and negative numbers name process groups, not a process
        self.write(8011, pid=-1)
        self.assertEqual(remote.servers(), [mine])

    def test_newest_first(self):
        middle = self.write(8001, started="2026-12-02T10:00:00+00:00")
        newest = self.write(8002, started="2026-12-03T09:00:00+00:00")
        oldest = self.write(8003, started="2026-11-30T23:59:59+00:00")
        self.assertEqual(remote.servers(), [newest, middle, oldest])
        self.assertEqual(remote.find_server(), newest)

    def test_the_port_choice(self):
        newest = self.write(8001, started="2026-12-03T10:00:00+00:00")
        older = self.write(8002, started="2026-12-02T10:00:00+00:00")
        dead = self.write(8003, pid=dead_pid())
        self.write(8004, host="node8")
        self.assertEqual(remote.find_server(), newest)
        self.assertEqual(remote.find_server(8002), older)
        self.assertEqual(remote.find_server(8001), newest)
        if not POSIX:  # the pid is not checked there
            self.assertEqual(remote.find_server(8003), dead)
        for port in (8003, 8004, 9999) if POSIX else (8004, 9999):
            with self.subTest(port=port), self.assertRaises(remote.RemoteError) as refused:
                remote.find_server(port)
            self.assertEqual(str(refused.exception), f"no vitrall serve of yours on port {port} on {HOST}")

    def test_none_running(self):
        dead = self.write(8001, pid=dead_pid())
        if not POSIX:  # the pid is not checked there: the record counts until its file is gone
            self.assertEqual(remote.find_server(), dead)
            shutil.rmtree(self.state)
        with self.assertRaises(remote.RemoteError) as refused:
            remote.find_server()
        self.assertEqual(str(refused.exception),
                         f"no vitrall serve is running for you on {HOST}: start one with vitrall serve")

    def test_windows_does_not_check_the_pid(self):
        with mock.patch.object(remote, "os", NativeWindows()) as windows:
            mine = self.write(8001)
            dead = self.write(8002, pid=dead_pid())
            other_user = self.write(8003, pid=NOT_OURS)
            self.assertEqual(remote.servers(), [mine, dead, other_user])
            self.assertEqual(remote.find_server(8002), dead)
            windows.kill.assert_not_called()
        os.kill.assert_not_called()  # StateTest's os.kill, the one POSIX's check goes through

    def test_call_to_a_serve_that_does_not_answer(self):
        port = free_port(self)
        with self.assertRaises(remote.RemoteError) as refused:
            remote.call(self.write(port), "GET", "/api/scenes")
        self.assertEqual(str(refused.exception),
                         f"the vitrall serve on port {port} does not answer ({os.strerror(errno.ECONNREFUSED)})")


class CommandsTest(StateTest):
    """`vitrall open` and `vitrall url` through cli.main, against a server started here with TOKEN."""

    def setUp(self):
        super().setUp()
        web = self.root / "web"  # no dist/app.js: open and url do not need the view
        (web / "static").mkdir(parents=True)
        self.library = Library()
        self.server = start(web, self.library, Inbox(self.root / "results"), 0, token=TOKEN, events=Events())
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]
        self.record = self.write(self.port)
        self.files = self.root / "files"
        self.files.mkdir()
        shutil.copy(DATA / "pdb" / "1L2Y.pdb", self.files / "1L2Y.pdb")
        write_parm7(self.files / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        write_rst7(self.files / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        for patch in (mock.patch.object(cli, "WEB", web),
                      mock.patch.object(cli, "start", side_effect=AssertionError("served"))):
            patch.start()
            self.addCleanup(patch.stop)

    def run_cli(self, *argv, cwd: Path | None = None) -> tuple[int, str, str]:
        """cli.main(argv) run in cwd (the files folder by default): its exit code, stdout and stderr."""
        out, err = io.StringIO(), io.StringIO()
        previous = os.getcwd()
        os.chdir(cwd or self.files)
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = cli.main(list(argv))
        finally:
            os.chdir(previous)
        return code, out.getvalue(), err.getvalue()

    def test_open_with_no_view(self):
        self.assertEqual(self.run_cli("open", "1L2Y.pdb"),
                         (0, f"opened 1L2Y (structure); no view is connected: open {self.record['url']}\n", ""))
        self.assertEqual(self.library.names(), [{"name": "1L2Y", "kind": "structure"}])

    def test_open_in_views(self):
        views = [self.server.events.subscribe() for _ in range(2)]
        try:
            self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--name", "cage"),
                             (0, "opened cage (structure) in 2 view(s)\n", ""))
            self.assertEqual(views[0].get(timeout=10), ("library", {"name": "cage", "kind": "structure", "add": False}))
        finally:
            for view in views:
                view.close()
        self.assertEqual(self.library.names(), [{"name": "cage", "kind": "structure"}])

    def test_add_with_no_view(self):
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--add"),
                         (0, f"added 1L2Y (structure); no view is connected: open {self.record['url']}\n", ""))
        self.assertEqual(self.library.names(), [{"name": "1L2Y", "kind": "structure"}])

    def test_add_to_views(self):
        views = [self.server.events.subscribe() for _ in range(2)]
        try:
            self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--name", "cage", "--add"),
                             (0, "added cage (structure) to 2 view(s)\n", ""))
            self.assertEqual(views[0].get(timeout=10), ("library", {"name": "cage", "kind": "structure", "add": True}))
        finally:
            for view in views:
                view.close()
        self.assertEqual(self.library.names(), [{"name": "cage", "kind": "structure"}])

    def test_two_paths_and_a_kind(self):
        code, out, err = self.run_cli("open", "t.parm7", "./t.rst7", "--as", "structure", "--name", "tiny")
        self.assertEqual((code, err), (0, ""))
        self.assertTrue(out.startswith("opened tiny (structure); "), out)
        code, out, err = self.run_cli("open", "../files/t.parm7", "t.rst7", "--as", "trajectory", "--name", "run")
        self.assertEqual((code, out), (1, ""))
        self.assertTrue(err.startswith("vitrall open: "), err)  # a restart is no trajectory: the server says why
        self.assertEqual(self.library.names(), [{"name": "tiny", "kind": "structure"}])

    def test_paths_made_absolute(self):
        sent = []
        real_call = remote.call

        def call(record, method, path, payload=None, timeout=60):
            sent.append((method, path, payload))
            return real_call(record, method, path, payload, timeout)

        with mock.patch.object(remote_commands, "call", side_effect=call):
            self.run_cli("open", "t.parm7", "t.rst7", "--name", "tiny")
            self.run_cli("open", "files/1L2Y.pdb", "--as", "structure", cwd=self.root)
            self.run_cli("open", "1L2Y.pdb", "--name", "cage", "--add")
        self.assertEqual(sent, [
            ("POST", "/api/library", {"paths": [os.path.abspath(self.files / "t.parm7"),
                                                os.path.abspath(self.files / "t.rst7")], "name": "tiny"}),
            ("POST", "/api/library", {"paths": [os.path.abspath(self.files / "1L2Y.pdb")], "kind": "structure"}),
            ("POST", "/api/library", {"paths": [os.path.abspath(self.files / "1L2Y.pdb")], "name": "cage",
                                      "add": True})])
        self.assertEqual(self.library.names(), [{"name": "tiny", "kind": "structure"},
                                                {"name": "1L2Y", "kind": "structure"},
                                                {"name": "cage", "kind": "structure"}])

    def test_a_run_in_pieces(self):
        for number, time in ((1, 1.0), (2, 2.0), (10, 3.0)):
            write_trajectory(self.files / f"run_md{number}.x", XYZ[None].astype(np.float32), times=[time])
        shell = ("run_md1.x", "run_md10.x", "run_md2.x")
        with mock.patch.object(remote_commands, "call", side_effect=remote.call) as call:
            code, out, err = self.run_cli("open", "t.parm7", *shell, "--add")
            self.assertEqual((code, err), (0, ""))
            self.assertTrue(out.startswith("added run_md (trajectory); "), out)
            self.assertEqual(call.call_args.args[3], {
                "paths": [str(self.files / name) for name in ("t.parm7", "run_md1.x", "run_md2.x", "run_md10.x")],
                "add": True})
            self.assertEqual(self.library.trajectory("run_md").times(0, 3).tolist(), [1.0, 2.0, 3.0])
            call.reset_mock()
            for words, why in ((["t.parm7", "run_md1.x", "t.rst7"],
                                "these files make 2 scenes: open them one at a time"),
                               (["1L2Y.pdb", "t.parm7", *shell, "t.rst7"],
                                "these files make 3 scenes: open them one at a time"),
                               (list(shell), "run_md1.x: give its topology too (.parm7, .prmtop or .top)")):
                with self.subTest(words=words):
                    self.assertEqual(self.run_cli("open", *words), (1, "", f"vitrall open: {why}\n"))
            call.assert_not_called()
        self.assertEqual(self.library.names(), [{"name": "run_md", "kind": "trajectory"}])

    def test_options_between_the_paths(self):
        for number, time in ((1, 1.0), (2, 2.0), (10, 3.0)):
            write_trajectory(self.files / f"run_md{number}.x", XYZ[None].astype(np.float32), times=[time])
        two, run = ["t.parm7", "t.rst7"], ["t.parm7", "run_md1.x", "run_md2.x", "run_md10.x"]
        with mock.patch.object(remote_commands, "call", side_effect=remote.call) as call:
            for words, paths, options in (
                    (["t.parm7", "--name", "a", "t.rst7"], two, {"name": "a"}),
                    (["t.parm7", "--add", "t.rst7"], two, {"add": True}),
                    (["--as", "structure", "t.parm7", "--name", "b", "t.rst7", "--add"], two,
                     {"kind": "structure", "name": "b", "add": True}),
                    (["t.parm7", "--name", "c", "run_md1.x"], run[:2], {"name": "c"}),
                    (["t.parm7", "--name", "d", "run_md1.x", "run_md10.x", "run_md2.x", "--add"], run,
                     {"name": "d", "add": True})):
                with self.subTest(words=words):
                    code, _, err = self.run_cli("open", *words)
                    self.assertEqual((code, err), (0, ""))
                    self.assertEqual(call.call_args.args[3],
                                     {"paths": [str(self.files / name) for name in paths], **options})

    def test_open_without_a_path(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as ended:
            cli.main(["open", "--add"])
        self.assertEqual(ended.exception.code, 2)
        self.assertTrue(err.getvalue().endswith("error: the following arguments are required: PATH\n"), err.getvalue())

    def test_error_answers(self):
        self.assertEqual(self.run_cli("open", "missing.pdb"),
                         (1, "", f"vitrall open: {self.files / 'missing.pdb'}: no such file\n"))
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--name", "cage")[0], 0)
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--name", "cage"),
                         (1, "", "vitrall open: a scene named cage exists\n"))
        self.assertEqual(self.library.names(), [{"name": "cage", "kind": "structure"}])

    def test_the_token_is_sent(self):
        self.write(self.port, token="not-the-token")
        self.assertEqual(self.run_cli("open", "1L2Y.pdb"), (1, "", "vitrall open: token required\n"))
        self.assertEqual(self.library.names(), [])

    def test_a_serve_that_does_not_answer(self):
        port = free_port(self)
        self.write(port, started="2026-12-05T10:00:00+00:00")  # the newest
        message = f"the vitrall serve on port {port} does not answer ({os.strerror(errno.ECONNREFUSED)})"
        self.assertEqual(self.run_cli("open", "1L2Y.pdb"), (1, "", f"vitrall open: {message}\n"))
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--port", str(self.port))[0], 0)
        self.assertEqual(self.library.names(), [{"name": "1L2Y", "kind": "structure"}])

    def test_a_serve_that_ended_on_windows(self):
        port = free_port(self)
        stale = self.write(port, pid=dead_pid(), started="2026-12-05T10:00:00+00:00")  # the newest, left behind
        message = f"the vitrall serve on port {port} does not answer ({os.strerror(errno.ECONNREFUSED)})"
        with mock.patch.object(remote, "os", NativeWindows()) as windows:
            self.assertEqual(remote.servers(), [stale, self.record])
            self.assertEqual(self.run_cli("open", "1L2Y.pdb"), (1, "", f"vitrall open: {message}\n"))
            self.assertEqual(self.run_cli("url"), (0, stale["url"] + "\n", ""))
            self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--port", str(self.port))[0], 0)
            windows.kill.assert_not_called()
        os.kill.assert_not_called()
        self.assertEqual(self.library.names(), [{"name": "1L2Y", "kind": "structure"}])

    def test_no_serve(self):
        shutil.rmtree(self.state)
        no_serve = f"no vitrall serve is running for you on {HOST}: start one with vitrall serve"
        self.assertEqual(self.run_cli("open", "1L2Y.pdb"), (1, "", f"vitrall open: {no_serve}\n"))
        self.assertEqual(self.run_cli("url"), (1, "", f"vitrall url: {no_serve}\n"))
        self.assertEqual(self.library.names(), [])

    def test_the_port_choice(self):
        other = free_port(self)
        self.write(other, started="2026-12-05T10:00:00+00:00")
        self.assertEqual(self.run_cli("url"), (0, f"http://localhost:{other}/#token={TOKEN}\n", ""))
        self.assertEqual(self.run_cli("url", "--port", str(self.port)), (0, self.record["url"] + "\n", ""))
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--port", str(self.port)),
                         (0, f"opened 1L2Y (structure); no view is connected: open {self.record['url']}\n", ""))
        missing = f"no vitrall serve of yours on port 1 on {HOST}"
        self.assertEqual(self.run_cli("url", "--port", "1"), (1, "", f"vitrall url: {missing}\n"))
        self.assertEqual(self.run_cli("open", "1L2Y.pdb", "--port", "1"), (1, "", f"vitrall open: {missing}\n"))

    def test_url(self):
        self.assertEqual(self.run_cli("url"), (0, self.record["url"] + "\n", ""))


class ViewPiecesTest(unittest.TestCase):
    """`vitrall TOPOLOGY PIECE...`, run by test_cli's ViewTest: its folder of files, its fake browser."""

    def setUp(self):
        self.case = test_cli.ViewTest()
        self.addCleanup(self.case.doCleanups)
        self.case.setUp()
        self.addCleanup(self.case.tearDown)
        for number, time in ((1, 1.0), (2, 2.0), (10, 3.0)):
            self.piece(number, time)

    def piece(self, number: int, time: float) -> None:
        write_trajectory(self.case.folder / f"run_md{number}.x", XYZ[None].astype(np.float32), times=[time])

    def test_a_run_in_pieces(self):
        view, seen = self.case.view, []
        self.assertEqual(view("t.parm7", "run_md1.x", "run_md10.x", "run_md2.x", "1L2Y.pdb",
                              sleep=lambda: seen.extend(self.case.ask("/api/scenes"))),
                         [self.case.serving(2), "run_md (trajectory): t.parm7 + run_md1.x ... run_md10.x (3 files)",
                          "1L2Y (structure): 1L2Y.pdb", self.case.opened()])
        self.assertEqual(seen, [{"name": "run_md", "kind": "trajectory"},
                                {"name": "1L2Y", "kind": "structure", "beside": True}])
        self.assertEqual(view("t.parm7", "run_md2.x", "run_md1.x")[1],
                         "run_md (trajectory): t.parm7 + run_md1.x + run_md2.x")
        self.assertEqual(view("t.parm7", "run_md1.x")[1], "run_md1 (trajectory): t.parm7 + run_md1.x")

    def test_refusals(self):
        self.piece(2, 1.0)
        refused = self.case.refused
        why = "run_md2.x: starts at 1 ps, run_md1.x ends at 1 ps: not the next piece of a run"
        self.assertEqual(refused("t.parm7", "run_md10.x", "run_md2.x", "run_md1.x"),
                         f"vitrall: t.parm7 + run_md1.x ... run_md10.x (3 files): {why}")
        self.assertEqual(refused("t.parm7", "run_md2.x", "run_md1.x"),
                         f"vitrall: t.parm7 + run_md1.x + run_md2.x: {why}")
        self.assertEqual(refused("run_md1.x"), "vitrall: run_md1.x: give its topology too (.parm7, .prmtop or .top)")

    def test_help(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
            cli.main(["--help"])
        self.assertIn("vitrall system.top run_md*.x", out.getvalue())


class BatchJobTest(unittest.TestCase):
    """What serve prints in a batch job, and the address vitrall url gives meanwhile."""

    def setUp(self):
        self.root = temporary_folder(self)
        web = self.root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (web / "dist" / "app.js").write_text("export {};")
        self.servers = []
        real_start = cli.start

        def started(*args, **kwargs):
            self.servers.append(real_start(*args, **kwargs))
            return self.servers[-1]

        for patch in (mock.patch.object(cli, "WEB", web), mock.patch.object(cli, "start", side_effect=started),
                      mock.patch.object(cli.getpass, "getuser", return_value="alice"),
                      mock.patch.object(cli.socket, "getfqdn", return_value="node7.cluster.example")):
            patch.start()
            self.addCleanup(patch.stop)

    def tearDown(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()

    def serve(self, env: dict) -> tuple[list[str], str]:
        """serve's lines in that environment, and what vitrall url printed while it ran."""
        seen = {}

        def interrupt(seconds):
            url = io.StringIO()
            with contextlib.redirect_stdout(url):
                seen["code"] = cli.main(["url"])
            seen["url"] = url.getvalue()
            raise KeyboardInterrupt

        out = io.StringIO()
        environment = {"VITRALL_STATE": str(self.root / "state"), **env}
        with mock.patch.dict(os.environ, environment), mock.patch.object(cli.time, "sleep", side_effect=interrupt), \
                contextlib.redirect_stdout(out):
            for name in REMOTE:
                if name not in environment:
                    os.environ.pop(name, None)
            self.assertEqual(cli.main(["serve", "--results", str(self.root / "results")]), 0)
        self.assertEqual(seen["code"], 0)
        return out.getvalue().splitlines(), seen["url"]

    def port(self) -> int:
        return self.servers[-1].server_address[1]

    def tunnel(self, then: str) -> str:
        return (f"over SSH: ssh -N -L {self.port()}:127.0.0.1:{self.port()} alice@node7.cluster.example "
                f"(add -J alice@LOGIN for a node behind a login node), then open the address {then}")

    def test_batch_jobs(self):
        for env in ({"SLURM_JOB_ID": "123456"}, {"PBS_JOBID": "789.server"},
                    {"SLURM_JOB_ID": "123456", "SSH_CONNECTION": "10.0.0.1 51234 10.0.0.7 22"},
                    {"SLURM_JOB_ID": "", "PBS_JOBID": "789.server"}):
            with self.subTest(env=env):
                lines, url = self.serve(env)
                self.assertEqual(lines, [f"Vitrall is serving 0 scene(s) at http://localhost:{self.port()}/  "
                                         f"(Ctrl+C to stop; vitrall url on this node gives the address with its token)",
                                         self.tunnel("vitrall url gives")])
                self.assertNotIn("token=", "\n".join(lines))
                self.assertRegex(url, rf"^http://localhost:{self.port()}/#token=[A-Za-z0-9_-]{{32}}\n$")

    def test_elsewhere_as_today(self):
        for env in ({}, {"SLURM_JOB_ID": "", "PBS_JOBID": ""}, {"SSH_CONNECTION": "10.0.0.1 51234 10.0.0.7 22"}):
            with self.subTest(env=env):
                lines, url = self.serve(env)
                self.assertEqual(lines[0], f"Vitrall is serving 0 scene(s) at {url.strip()}  (Ctrl+C to stop)")
                self.assertTrue(re.fullmatch(rf"http://localhost:{self.port()}/#token=[A-Za-z0-9_-]{{32}}",
                                             url.strip()), url)
                self.assertEqual(lines[1:], [self.tunnel("above")] if env.get("SSH_CONNECTION") else [])


if __name__ == "__main__":
    unittest.main()
