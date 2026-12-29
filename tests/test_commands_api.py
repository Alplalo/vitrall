"""Commands sent to the views: POST /api/command and POST /api/command/ID on a server started here with a token,
answered by fake views in threads that read /api/events; and `vitrall cmd` through cli.main against that server."""
import contextlib
import errno
import http.client
import io
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

from helpers import free_port
from vitrall import cli, command_channel, remote, server
from vitrall.commands import remote as remote_commands
from vitrall.inbox import Inbox
from vitrall.library import Library
from vitrall.server import start

HOST = "node7"
TOKEN = "commands-token_0123456789abcdef"
ID = re.compile(r"[0-9a-f]{32}")


def echo(line: str) -> dict:
    return {"ok": True, "text": f"ran {line}"}


def post(port: int, path: str, value=None, raw: bytes | None = None, token: str | None = TOKEN) -> tuple[int, dict]:
    """POST value as JSON (or the raw body) to path: the status and the decoded JSON answer."""
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        connection.request("POST", path, body=raw if raw is not None else json.dumps(value).encode(),
                           headers={"X-Vitrall-Token": token} if token is not None else {})
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    finally:
        connection.close()


class View(threading.Thread):
    """A fake view: it reads the server's event stream and answers each command with respond(line) through POST
    /api/command/ID (no answer when respond gives None). It records the 'command' events received and the status
    and answer of each POST it made."""

    def __init__(self, port: int, respond=echo):
        super().__init__(daemon=True)
        self.port, self.respond = port, respond
        self.received: list[dict] = []
        self.posted: list[tuple[str, int, dict]] = []
        self.changed = threading.Condition()
        self.connection = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        self.connection.request("GET", "/api/events", headers={"X-Vitrall-Token": TOKEN})
        self.stream = self.connection.getresponse()
        if self.stream.status != 200 or self._message() != [": vitrall"]:
            raise AssertionError("the event stream did not open")
        self.start()  # subscribed since the first comment: the server counts this view

    def _message(self) -> list[str] | None:
        """The lines of the next message; None when the stream has ended."""
        lines = []
        while True:
            line = self.stream.readline()
            if not line:
                return None
            if line == b"\n":
                return lines
            lines.append(line.decode().rstrip("\n"))

    def run(self):
        try:
            while True:
                lines = self._message()
                if lines is None:
                    return
                if not lines or lines[0] != "event: command":
                    continue
                data = json.loads(lines[1][len("data: "):])
                with self.changed:
                    self.received.append(data)
                    self.changed.notify_all()
                answer = self.respond(data["line"])
                if answer is not None:
                    status, value = post(self.port, f"/api/command/{data['id']}", answer)
                    with self.changed:
                        self.posted.append((data["id"], status, value))
                        self.changed.notify_all()
        except OSError:
            return
        finally:
            self.stream.close()
            self.connection.close()

    def wait_for(self, received: int = 0, posted: int = 0, seconds: float = 10) -> None:
        with self.changed:
            if not self.changed.wait_for(lambda: len(self.received) >= received and len(self.posted) >= posted,
                                         seconds):
                raise AssertionError(f"the view got {self.received} and posted {self.posted}")

    def lines(self) -> list[str]:
        with self.changed:
            return [data["line"] for data in self.received]


class ServerTest(unittest.TestCase):
    """A server started with TOKEN, and the fake views connected to it."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.web = self.root / "web"  # no dist/app.js: `vitrall cmd` does not need the view's bundle
        (self.web / "static").mkdir(parents=True)
        self.server = start(self.web, Library(), Inbox(self.root / "results"), 0, token=TOKEN)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]
        self.views: list[View] = []
        self.addCleanup(self._stop_views)  # first among these: ends the streams, so the views' threads end

    def _stop_views(self):
        self.server.events.close()
        for view in self.views:
            view.join(10)

    def view(self, respond=echo) -> View:
        self.views.append(View(self.port, respond))
        return self.views[-1]

    def command(self, value=None, raw: bytes | None = None) -> tuple[int, dict]:
        return post(self.port, "/api/command", value, raw)

    def answer(self, key: str, value=None, raw: bytes | None = None) -> tuple[int, dict]:
        return post(self.port, f"/api/command/{key}", value, raw)

    def assertNothingPending(self):
        self.assertEqual(self.server.commands.count(), 0)


class EndsEarly(threading.Event):
    """An event whose first wait ends at once, nothing set, as every wait does when a virtual machine's clock is set."""

    waits = 0

    def wait(self, timeout=None):
        self.waits += 1
        return False if self.waits == 1 else super().wait(timeout)


class WaitTest(unittest.TestCase):
    """Commands.wait, when the wait under way ends before the deadline."""

    def opened(self, timeout: float) -> tuple[server.Commands, str, command_channel._Pending]:
        commands = server.Commands()
        key = commands.open(timeout)
        commands._pending[key].done = EndsEarly()
        return commands, key, commands._pending[key]

    def test_it_waits_again_until_the_deadline(self):
        commands, key, pending = self.opened(0.2)
        commands.wait(key)
        self.assertGreaterEqual(time.monotonic(), pending.deadline)
        self.assertGreaterEqual(pending.done.waits, 2)
        self.assertIsNone(commands.close(key))

    def test_it_waits_again_until_the_answer(self):
        commands, key, pending = self.opened(60)
        timer = threading.Timer(0.2, commands.answer, (key, echo("x")))
        timer.start()
        self.addCleanup(timer.join)
        commands.wait(key)
        self.assertLess(time.monotonic(), pending.deadline - 30)
        self.assertEqual(commands.close(key), echo("x"))


class ApiTest(ServerTest):
    def test_no_view_is_connected(self):
        started = time.monotonic()
        self.assertEqual(self.command({"line": "select all"}), (409, {"error": "no view is connected"}))
        self.assertEqual(self.command({"line": "select all", "timeout": 300}), (409, {"error": "no view is connected"}))
        self.assertLess(time.monotonic() - started, 5)  # at once, not after the timeout
        self.assertNothingPending()

    def test_a_view_answers(self):
        view = self.view()
        self.assertEqual(self.command({"line": "select all"}), (200, {"ok": True, "text": "ran select all"}))
        view.wait_for(received=1, posted=1)
        [data] = view.received
        self.assertEqual(set(data), {"id", "line"})
        self.assertRegex(data["id"], ID)
        self.assertEqual(data["line"], "select all")
        self.assertEqual(view.posted, [(data["id"], 200, {})])
        self.assertNothingPending()
        # Each command has an id of its own.
        self.assertEqual(self.command({"line": "zoom all", "timeout": 5}), (200, {"ok": True, "text": "ran zoom all"}))
        view.wait_for(received=2, posted=2)
        self.assertNotEqual(view.received[1]["id"], data["id"])
        self.assertRegex(view.received[1]["id"], ID)
        self.assertEqual(view.posted[1], (view.received[1]["id"], 200, {}))
        self.assertNothingPending()

    def test_an_error_answer(self):
        self.view(lambda line: {"ok": False, "position": line.index("purple"), "message": "no colour purple"})
        self.assertEqual(self.command({"line": "color purple all"}),
                         (200, {"ok": False, "position": 6, "message": "no colour purple"}))
        self.assertNothingPending()

    def test_malformed_commands(self):
        view = self.view()
        for raw in (b"", b"not json", b"\xff", b"[]", b'"select all"', b"{}", b'{"line": "x", "timeout": NaN}',
                    b'{"line": "x", "timeout": Infinity}', b'{"line": "x", "timeout": -Infinity}',
                    b'{"line": "x", "timeout": 1e999}'):
            with self.subTest(raw=raw):
                status, answer = self.command(raw=raw)
                self.assertEqual(status, 400)
                self.assertIsInstance(answer.get("error"), str)
        for value in ({"line": ""}, {"line": 5}, {"line": None}, {"line": ["select", "all"]}, {"timeout": 5},
                      {"line": "select\nall"}, {"line": "select all\r"}, {"line": "select all\r\n"},
                      {"line": "select all"}, {"line": "select all"}, {"line": "select\x85all"},
                      {"line": "select\x0ball"}, {"line": "select\x0call"}, {"line": "select all "},
                      {"line": "x", "timeout": 0}, {"line": "x", "timeout": -1}, {"line": "x", "timeout": 300.5},
                      {"line": "x", "timeout": 301}, {"line": "x", "timeout": "5"}, {"line": "x", "timeout": True},
                      {"line": "x", "timeout": None}, {"line": "x", "timeout": [5]}):
            with self.subTest(value=value):
                status, answer = self.command(value)
                self.assertEqual(status, 400)
                self.assertIsInstance(answer.get("error"), str)
        self.assertNothingPending()
        # None reached the view: the next command is the first it receives.
        self.assertEqual(self.command({"line": "select all"}), (200, {"ok": True, "text": "ran select all"}))
        self.assertEqual(view.lines(), ["select all"])

    def test_timeouts_accepted(self):
        self.view()
        for timeout in (300, 5, 2.5):
            with self.subTest(timeout=timeout):
                self.assertEqual(self.command({"line": "select all", "timeout": timeout}),
                                 (200, {"ok": True, "text": "ran select all"}))
        self.assertNothingPending()

    def test_a_wait_that_times_out(self):
        view = self.view(lambda line: None)  # receives, never answers
        for timeout, said in ((0.3, "0.3"), (1, "1")):
            with self.subTest(timeout=timeout):
                started = time.monotonic()
                self.assertEqual(self.command({"line": "select all", "timeout": timeout}),
                                 (504, {"error": f"no view answered within {said} s"}))
                self.assertGreaterEqual(time.monotonic() - started, timeout * 0.9)
                self.assertNothingPending()
        view.wait_for(received=2)
        # The wait has ended: an answer now finds no such command.
        for data in view.received:
            self.assertEqual(self.answer(data["id"], {"ok": True, "text": "late"}), (404, {"error": "no such command"}))
        self.assertNothingPending()

    def test_a_late_answer(self):
        def slow(line):
            time.sleep(0.8)
            return echo(line)

        view = self.view(slow)
        self.assertEqual(self.command({"line": "select all", "timeout": 0.2}),
                         (504, {"error": "no view answered within 0.2 s"}))
        view.wait_for(received=1, posted=1)
        self.assertEqual(view.posted, [(view.received[0]["id"], 404, {"error": "no such command"})])
        self.assertNothingPending()

    def test_an_answer_after_the_deadline_before_the_command_is_dropped(self):
        timed_out, release = threading.Event(), threading.Event()
        real_wait = server.Commands.wait

        def held(commands, key):  # the wait ends at the deadline, then holds before the command is dropped
            real_wait(commands, key)
            timed_out.set()
            release.wait(30)

        view = self.view(lambda line: None)
        with mock.patch.object(server.Commands, "wait", held), ThreadPoolExecutor(1) as pool:
            try:
                sent = pool.submit(self.command, {"line": "select all", "timeout": 0.2})
                view.wait_for(received=1)
                key = view.received[0]["id"]
                self.assertTrue(timed_out.wait(30))
                self.assertEqual(self.server.commands.count(), 1)  # not yet dropped
                self.assertEqual(self.answer(key, {"ok": True, "text": "late"}), (404, {"error": "no such command"}))
            finally:
                release.set()
            self.assertEqual(sent.result(30), (504, {"error": "no view answered within 0.2 s"}))
        self.assertNothingPending()

    def test_two_views_answer_and_the_first_wins(self):
        views = [self.view(lambda line, k=k: {"ok": True, "text": f"view {k}"}) for k in (1, 2)]
        status, answer = self.command({"line": "select all"})
        for view in views:
            view.wait_for(received=1, posted=1)
        self.assertEqual(views[0].received, views[1].received)  # one command, one id, to every view
        by_status = sorted((view.posted[0][1], k) for k, view in enumerate(views, 1))
        self.assertEqual(by_status[0][0], 200)
        # The second answer came while the command waited, or after its wait ended.
        self.assertIn(by_status[1][0], (404, 409))
        self.assertEqual((status, answer), (200, {"ok": True, "text": f"view {by_status[0][1]}"}))
        self.assertNothingPending()

    def test_a_later_answer_while_the_command_waits(self):
        release = threading.Event()
        real_wait = server.Commands.wait

        def held(commands, key):  # the wait ends at the answer, then holds until released
            real_wait(commands, key)
            release.wait(30)

        views = [self.view(lambda line: None) for _ in range(2)]
        with mock.patch.object(server.Commands, "wait", held), ThreadPoolExecutor(1) as pool:
            try:
                sent = pool.submit(self.command, {"line": "select all"})
                for view in views:
                    view.wait_for(received=1)
                key = views[0].received[0]["id"]
                self.assertEqual(views[1].received[0]["id"], key)
                self.assertEqual(self.server.commands.count(), 1)
                self.assertEqual(self.answer(key, {"ok": True, "text": "first"}), (200, {}))
                self.assertEqual(self.answer(key, {"ok": False, "position": 0, "message": "second"}),
                                 (409, {"error": "already answered"}))
                self.assertEqual(self.answer(key, {"ok": True, "text": "third"}), (409, {"error": "already answered"}))
            finally:
                release.set()
            self.assertEqual(sent.result(30), (200, {"ok": True, "text": "first"}))
        self.assertEqual(self.answer(key, {"ok": True, "text": "fourth"}), (404, {"error": "no such command"}))
        self.assertNothingPending()

    def test_malformed_answers(self):
        view = self.view(lambda line: None)
        with ThreadPoolExecutor(1) as pool:
            sent = pool.submit(self.command, {"line": "select all", "timeout": 30})
            view.wait_for(received=1)
            key = view.received[0]["id"]
            try:
                for raw in (b"", b"not json", b"\xff", b"[]", b"true", b"{}", b'{"ok": NaN, "text": "x"}'):
                    with self.subTest(raw=raw):
                        status, answer = self.answer(key, raw=raw)
                        self.assertEqual(status, 400)
                        self.assertIsInstance(answer.get("error"), str)
                for value in ({"ok": True}, {"ok": True, "text": 5}, {"ok": True, "text": None},
                              {"ok": 1, "text": "x"}, {"ok": "true", "text": "x"}, {"text": "x"},
                              {"ok": True, "position": 0, "message": "m"}, {"ok": False, "text": "x"},
                              {"ok": False, "position": 0}, {"ok": False, "message": "m"},
                              {"ok": False, "position": -1, "message": "m"}, {"ok": False, "position": 1.5, "message": "m"},
                              {"ok": False, "position": 1.0, "message": "m"}, {"ok": False, "position": True, "message": "m"},
                              {"ok": False, "position": "3", "message": "m"}, {"ok": False, "position": 3, "message": 5},
                              {"ok": 0, "position": 3, "message": "m"}):
                    with self.subTest(value=value):
                        status, answer = self.answer(key, value)
                        self.assertEqual(status, 400)
                        self.assertIsInstance(answer.get("error"), str)
                self.assertEqual(self.server.commands.count(), 1)  # still waiting: a malformed answer is none
                self.assertEqual(self.answer(key, {"ok": False, "position": 0, "message": "unknown command"}),
                                 (200, {}))
            finally:
                self.answer(key, {"ok": True, "text": ""})  # ends the wait, whatever failed
            self.assertEqual(sent.result(30), (200, {"ok": False, "position": 0, "message": "unknown command"}))
        self.assertNothingPending()

    def test_ids_never_given(self):
        self.view()
        for key in (uuid.uuid4().hex, "", "0" * 32, "select", "a/b"):
            with self.subTest(key=key):
                self.assertEqual(self.answer(key, {"ok": True, "text": "x"}), (404, {"error": "no such command"}))
        self.assertNothingPending()

    def test_the_token(self):
        self.view()
        for path, value in (("/api/command", {"line": "select all"}),
                            (f"/api/command/{uuid.uuid4().hex}", {"ok": True, "text": "x"})):
            for token in (None, "wrong"):
                with self.subTest(path=path, token=token):
                    self.assertEqual(post(self.port, path, value, token=token), (401, {"error": "token required"}))
        self.assertEqual(self.views[0].lines(), [])
        self.assertNothingPending()


class CmdTest(ServerTest):
    """`vitrall cmd` through cli.main, with a serve file for the server under a temporary VITRALL_STATE."""

    def setUp(self):
        super().setUp()
        self.state = self.root / "state"
        for patch in (mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state)}),
                      mock.patch.object(remote.socket, "gethostname", return_value=HOST),
                      mock.patch.object(cli, "WEB", self.web),
                      mock.patch.object(cli, "start", side_effect=AssertionError("served"))):
            patch.start()
            self.addCleanup(patch.stop)
        self.record = self.write(self.port)

    def write(self, port: int, **fields) -> dict:
        record = {"host": HOST, "port": port, "token": TOKEN, "pid": os.getpid(),
                  "url": f"http://localhost:{port}/#token={TOKEN}", "started": "2026-12-01T10:00:00+00:00"}
        record.update(fields)
        path = self.state / "serve" / f"{HOST}-{port}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record))
        return record

    def run_cli(self, *argv, stdin: str = "") -> tuple[int, str, str]:
        """cli.main(argv) with stdin as its standard input: its exit code, stdout and stderr."""
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO(stdin)), contextlib.redirect_stdout(out), \
                contextlib.redirect_stderr(err):
            code = cli.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_one_line(self):
        view = self.view()
        self.assertEqual(self.run_cli("cmd", "select all"), (0, "ran select all\n", ""))
        self.assertEqual(view.lines(), ["select all"])
        self.assertNothingPending()

    def test_words_joined(self):
        view = self.view()
        self.assertEqual(self.run_cli("cmd", "color", "red", "resname ALA", "--port", str(self.port)),
                         (0, "ran color red resname ALA\n", ""))
        self.assertEqual(view.lines(), ["color red resname ALA"])

    def test_an_empty_text_prints_nothing(self):
        self.view(lambda line: {"ok": True, "text": ""})
        self.assertEqual(self.run_cli("cmd", "zoom", "all"), (0, "", ""))

    def test_lines_from_stdin(self):
        view = self.view()
        script = "# a script\n\nselect all\n   \n#zoom all\nzoom all\r\n\ncolor red"
        self.assertEqual(self.run_cli("cmd", stdin=script),
                         (0, "ran select all\nran zoom all\nran color red\n", ""))
        self.assertEqual(view.lines(), ["select all", "zoom all", "color red"])
        self.assertEqual(self.run_cli("cmd", stdin="# nothing to run\n\n"), (0, "", ""))
        self.assertEqual(len(view.lines()), 3)
        self.assertNothingPending()

    def test_a_script_that_begins_with_a_byte_order_mark(self):
        view, bom = self.view(), chr(0xFEFF)
        self.assertEqual(self.run_cli("cmd", stdin=f"{bom}# a script\nselect all\n"), (0, "ran select all\n", ""))
        self.assertEqual(self.run_cli("cmd", stdin=f"{bom}\r\n"), (0, "", ""))
        with mock.patch.object(remote_commands, "call", side_effect=remote.call) as call:
            self.assertEqual(self.run_cli("cmd", stdin=f"{bom}open path\n"), (0, "ran open path\n", ""))
        self.assertEqual(call.call_args.kwargs["timeout"], 300 + remote_commands.CALL_MARGIN)
        self.assertEqual(view.lines(), ["select all", "open path"])
        # One mark alone, and nowhere else.
        self.assertEqual(self.run_cli("cmd", stdin=f"{bom}{bom}zoom all\n{bom}# a\n")[0], 0)
        self.assertEqual(self.run_cli("cmd", stdin=f"\n{bom}color red\n")[0], 0)
        self.assertEqual(self.run_cli("cmd", f"{bom}select", "all")[0], 0)
        self.assertEqual(view.lines()[2:], [bom + line for line in ("zoom all", "# a", "color red", "select all")])
        self.assertNothingPending()

    def test_the_stop_at_the_first_failure(self):
        def respond(line):
            if line.startswith("frobnicate"):
                return {"ok": False, "position": 0, "message": "unknown command frobnicate"}
            return echo(line)

        view = self.view(respond)
        self.assertEqual(self.run_cli("cmd", stdin="select all\nfrobnicate all\nzoom all\n"),
                         (1, "ran select all\n", "vitrall cmd: unknown command frobnicate\nfrobnicate all\n^\n"))
        self.assertEqual(view.lines(), ["select all", "frobnicate all"])  # never zoom all
        self.assertNothingPending()

    def test_the_caret_under_the_right_character(self):
        self.view(lambda line: {"ok": False, "position": line.index("purple"), "message": "no colour purple"})
        code, out, err = self.run_cli("cmd", "color", "purple", "all")
        self.assertEqual((code, out), (1, ""))
        self.assertEqual(err, "vitrall cmd: no colour purple\ncolor purple all\n      ^\n")
        line, caret = err.splitlines()[1:]
        self.assertEqual(line[caret.index("^"):], "purple all")

    def test_no_view(self):
        self.assertEqual(self.run_cli("cmd", "select", "all"), (1, "", "vitrall cmd: no view is connected\n"))
        self.assertEqual(self.run_cli("cmd", stdin="select all\nzoom all\n"),
                         (1, "", "vitrall cmd: no view is connected\n"))
        self.assertNothingPending()

    def test_the_timeout(self):
        view = self.view(lambda line: None)
        sent = []
        real_call = remote.call

        def call(record, method, path, payload=None, timeout=60):
            sent.append((method, path, payload, timeout))
            return real_call(record, method, path, payload, timeout)

        with mock.patch.object(remote_commands, "call", side_effect=call):
            started = time.monotonic()
            self.assertEqual(self.run_cli("cmd", "select", "all", "--timeout", "0.5"),
                             (1, "", "vitrall cmd: no view answered within 0.5 s\n"))
            self.assertGreaterEqual(time.monotonic() - started, 0.45)
            self.assertEqual(self.run_cli("cmd", "--timeout", "1", stdin="select all\nzoom all\n"),
                             (1, "", "vitrall cmd: no view answered within 1 s\n"))
        self.assertEqual([entry[:3] for entry in sent],
                         [("POST", "/api/command", {"line": "select all", "timeout": 0.5}),
                          ("POST", "/api/command", {"line": "select all", "timeout": 1})])
        self.assertGreater(sent[0][3], 0.5)  # the call waits a little longer than the command
        self.assertGreater(sent[1][3], 1)
        self.assertEqual(view.lines(), ["select all", "select all"])
        self.assertNothingPending()

    def test_the_default_timeout(self):
        self.view()
        sent = []
        real_call = remote.call

        def call(record, method, path, payload=None, timeout=60):
            sent.append((payload, timeout))
            return real_call(record, method, path, payload, timeout)

        with mock.patch.object(remote_commands, "call", side_effect=call):
            self.assertEqual(self.run_cli("cmd", "select", "all"), (0, "ran select all\n", ""))
            self.assertEqual(self.run_cli("cmd", stdin="open path\nframe 4\nAdd dna\nclose path\n")[0], 0)
            self.assertEqual(self.run_cli("cmd", "open", "path", "--timeout", "5")[0], 0)
        self.assertEqual(sent[0][0], {"line": "select all"})  # the server's default
        self.assertGreater(sent[0][1], command_channel.COMMAND_SECONDS)
        # Each line of a script by its own first word; --timeout counts for every line.
        self.assertEqual([seconds - remote_commands.CALL_MARGIN for _, seconds in sent], [30, 300, 30, 300, 30, 5])
        self.assertEqual([payload.get("timeout") for payload, _ in sent], [None] * 5 + [5])

    def test_the_help_says_both_defaults(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit):
            cli.main(["cmd", "--help"])
        self.assertIn("(default: 300 for open and add, 30 for any other)", " ".join(out.getvalue().split()))

    def test_a_timeout_out_of_range(self):
        for value in ("0", "-1", "301", "nan", "inf", "soon"):
            with self.subTest(value=value), self.assertRaises(SystemExit) as refused:
                self.run_cli("cmd", "select", "all", "--timeout", value)
            self.assertEqual(refused.exception.code, 2)

    def test_no_serve(self):
        shutil.rmtree(self.state)
        no_serve = f"no vitrall serve is running for you on {HOST}: start one with vitrall serve"
        self.assertEqual(self.run_cli("cmd", "select", "all"), (1, "", f"vitrall cmd: {no_serve}\n"))
        self.assertEqual(self.run_cli("cmd", stdin="select all\n"), (1, "", f"vitrall cmd: {no_serve}\n"))
        # No line to run needs no serve.
        self.assertEqual(self.run_cli("cmd", stdin=""), (0, "", ""))
        self.assertEqual(self.run_cli("cmd", stdin="# nothing to run\n\n   \n"), (0, "", ""))
        self.write(self.port)
        missing = f"no vitrall serve of yours on port 1 on {HOST}"
        self.assertEqual(self.run_cli("cmd", "select", "all", "--port", "1"), (1, "", f"vitrall cmd: {missing}\n"))

    def test_a_serve_that_does_not_answer(self):
        view = self.view()
        port = free_port(self)  # nothing answers on it
        self.write(port, started="2026-12-05T10:00:00+00:00")  # the newest
        message = f"the vitrall serve on port {port} does not answer ({os.strerror(errno.ECONNREFUSED)})"
        self.assertEqual(self.run_cli("cmd", "select", "all"), (1, "", f"vitrall cmd: {message}\n"))
        self.assertEqual(self.run_cli("cmd", "select", "all", "--port", str(self.port)), (0, "ran select all\n", ""))
        self.assertEqual(view.lines(), ["select all"])


if __name__ == "__main__":
    unittest.main()
