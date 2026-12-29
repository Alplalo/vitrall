"""The lines given with the files (`vitrall FILE... -c LINE...`), run in a view made up here: what drive.py does with them,
and what the command line makes of -c."""
import contextlib
import io
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import test_cli
from vitrall import cli, drive
from vitrall.command_channel import Commands
from vitrall.drive import Lines, Refused, failure, lines_of, skipped
from vitrall.events import Events

BLIND = {"webgpu": True, "adapter": None, "error": "no WebGPU adapter"}


def answer(line: str) -> dict:
    """What the view made up answers: `frobnicate` is no command of its, and `quiet` says nothing."""
    if "frobnicate" in line:
        return {"ok": False, "position": line.index("frobnicate"), "message": "unknown command"}
    return {"ok": True, "text": "" if line == "quiet" else f"did {line}"}


class View(threading.Thread):
    """A view that follows events and answers each command by respond(line), or never when that is None. lines: those that
    came."""

    def __init__(self, events: Events, commands: Commands, respond=answer):
        super().__init__(daemon=True)
        self.commands, self.respond = commands, respond
        self.lines: list[str] = []
        self.ids: list[str] = []
        self.subscription = events.subscribe()
        self.start()

    def run(self) -> None:
        while (item := self.subscription.get()) is not None:
            data = item[1]
            self.ids.append(data["id"])
            self.lines.append(data["line"])
            said = self.respond(data["line"])
            if said is not None:
                self.commands.answer(data["id"], said)


def until(test, seconds: float = 10) -> bool:
    """Whether test() comes to hold. Not by time.sleep, which the tests of the command line replace."""
    end = time.monotonic() + seconds
    while not test() and time.monotonic() < end:
        threading.Event().wait(0.005)
    return test()


HERE = Path(__file__).resolve().parent
# `vitrall FILE -c LINE...` in a process of its own, HOW WEB BROWSER: no window opens, the view is made up, and what it
# answers is far more than a pipe holds. Once the lines have run (or 15 s after) it says how many on stderr, and with
# HOW `closed` its window is closed.
FULL = """
import sys, time
from pathlib import Path
from test_drive import View
from vitrall import cli

how, web, browser = sys.argv[1:]
real, views, until = cli.start, [], time.monotonic() + 15

def start(*args, **kwargs):
    server = real(*args, **kwargs)
    views.append(View(server.events, server.commands, lambda line: {"ok": True, "text": "atom " * 4000}))
    return server

def closed(presence):
    global until
    if until and (len(views[0].lines) == 24 or time.monotonic() > until):
        until = 0
        print(len(views[0].lines), "lines run", file=sys.stderr, flush=True)
    return not until and how == "closed"

cli.WEB, cli.start, cli.window_closed, cli.browser.launch = Path(web), start, closed, lambda command: None
sys.exit(cli.main(["1L2Y.pdb", "--browser", browser, *["-c", "list protein"] * 24]))
"""


class WordsTest(unittest.TestCase):
    def test_a_value_with_line_breaks_is_several_lines(self):
        self.assertEqual(lines_of(["objects", "", "a\nb\r\n\nc\n", "\n"]), ["objects", "", "a", "b", "", "c", ""])
        self.assertEqual(lines_of([]), [])

    def test_a_byte_order_mark_is_no_part_of_a_script(self):
        mark = chr(0xFEFF)
        self.assertEqual(lines_of([f"{mark}# set up\nobjects", "zoom", f"{mark}\nobjects", mark]),
                         ["# set up", "objects", "zoom", "", "objects", ""])

    def test_blank_lines_and_comments_are_skipped(self):
        for line, skips in (("", True), (" \t", True), ("# a", True), ("  #a", True), ("color #ff0000, all", False)):
            with self.subTest(line=line):
                self.assertIs(skipped(line), skips)

    def test_the_caret_is_under_where_it_went_wrong(self):
        self.assertEqual(failure("vitrall: line 3: no colour", "color purple, all", 6),
                         "vitrall: line 3: no colour\ncolor purple, all\n      ^")
        for line, position, caret in (("\tfrobnicate", 1, "\t^"), ("color\tpurple", 6, "     \t^"), ("open", 6, "      ^")):
            with self.subTest(line=line):  # a tab above is a tab below
                self.assertEqual(failure("why", line, position), f"why\n{line}\n{caret}")


class LinesTest(unittest.TestCase):
    def setUp(self):
        self.events, self.commands = Events(), Commands()
        self.addCleanup(self.events.close)
        self.out, self.err = io.StringIO(), io.StringIO()
        for redirect in (contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.err)):
            redirect.__enter__()
            self.addCleanup(redirect.__exit__, None, None, None)

    def lines(self, *given: str) -> Lines:
        lines = Lines(list(given))
        self.addCleanup(lines.end)
        return lines

    def test_each_is_said_as_it_ends_and_the_first_that_fails_ends_them(self):
        asked = []

        def ask(line):
            asked.append((line, self.out.getvalue()))
            return answer(line)

        refused = self.lines("one", "# a note", "", "quiet", "a frobnicate", "two").run(ask)
        self.assertEqual(refused, Refused(5, 2, "unknown command"))
        self.assertEqual(asked, [("one", ""), ("quiet", "> one\ndid one\n"),
                                 ("a frobnicate", "> one\ndid one\n> quiet\n")])
        self.assertEqual((self.out.getvalue(), self.err.getvalue()), ("> one\ndid one\n> quiet\n", ""))
        self.assertIsNone(self.lines("one").run(ask))

    def test_they_wait_for_the_view_and_say_where_one_failed(self):
        self.lines("one", "", "a frobnicate", "two").start(self.events, self.commands)
        threading.Event().wait(2 * drive.LOOK_SECONDS)
        self.assertEqual(self.commands.count(), 0)
        view = View(self.events, self.commands)
        self.assertTrue(until(lambda: self.err.getvalue()))
        self.assertEqual(self.err.getvalue(), "vitrall: line 3: unknown command\na frobnicate\n  ^\n")
        self.assertEqual(self.out.getvalue(), "> one\ndid one\n")
        self.assertEqual(view.lines, ["one", "a frobnicate"])

    def test_a_view_that_comes_later_takes_no_part(self):
        asked, go = threading.Event(), threading.Event()

        def slow(line):
            asked.set()
            go.wait(10)
            return answer(line)

        first = View(self.events, self.commands, slow)
        self.lines("one", "a frobnicate", "two").start(self.events, self.commands)
        self.assertTrue(asked.wait(10))
        second = View(self.events, self.commands, lambda line: {"ok": True, "text": "done elsewhere"})
        go.set()
        self.assertTrue(until(lambda: self.err.getvalue()))
        self.assertEqual(self.err.getvalue(), "vitrall: line 2: unknown command\na frobnicate\n  ^\n")
        self.assertEqual(self.out.getvalue(), "> one\ndid one\n")
        self.assertEqual((first.lines, second.lines), (["one", "a frobnicate"], []))

    def test_no_other_view_goes_on_once_theirs_is_gone(self):
        def last(line):
            first.subscription.close()
            return answer(line)

        first = View(self.events, self.commands, last)
        second = View(self.events, self.commands)
        self.lines("one", "two").start(self.events, self.commands)
        self.assertTrue(until(lambda: self.err.getvalue()))
        self.assertEqual(self.err.getvalue(), "vitrall: line 2: the view they ran in is gone\ntwo\n^\n")
        self.assertEqual((first.lines, second.lines), (["one"], []))

    def test_a_line_no_view_answers_fails(self):
        with mock.patch.object(drive, "MAX_COMMAND_SECONDS", 0.1):
            view = View(self.events, self.commands, lambda line: None)
            self.lines("one", "two").start(self.events, self.commands)
            self.assertTrue(until(lambda: self.err.getvalue()))
        self.assertEqual(self.err.getvalue(), "vitrall: line 1: no view answered within 0.1 s\none\n^\n")
        self.assertEqual(view.lines, ["one"])

    def test_each_line_has_the_longest_wait(self):
        View(self.events, self.commands)
        with mock.patch.object(self.commands, "open", wraps=self.commands.open) as opened:
            self.lines("one", "open 3PTB").start(self.events, self.commands)
            self.assertTrue(until(lambda: "did open" in self.out.getvalue()))
        self.assertEqual([call.args for call in opened.call_args_list], [(300,), (300,)])

    def test_a_page_that_cannot_draw_is_said_once(self):
        lines = self.lines("one", "two")
        lines.start(self.events, self.commands)
        for _ in range(2):  # reloaded
            lines.reported(BLIND)
        self.assertTrue(until(lambda: self.err.getvalue()))
        threading.Event().wait(2 * drive.LOOK_SECONDS)
        self.assertEqual(self.err.getvalue(),
                         "vitrall: the lines were not run: the page cannot draw: no WebGPU adapter\n")

    def test_a_page_that_draws_is_waited_for(self):
        lines = self.lines("one")
        lines.reported(BLIND)
        lines.reported({"webgpu": True, "adapter": {"vendor": "apple"}, "error": None})  # another browser
        lines.start(self.events, self.commands)
        threading.Event().wait(2 * drive.LOOK_SECONDS)
        View(self.events, self.commands)
        self.assertTrue(until(lambda: self.out.getvalue() == "> one\ndid one\n"))
        self.assertEqual(self.err.getvalue(), "")

    def test_no_view_comes(self):
        with mock.patch.object(drive, "VIEW_SECONDS", 0):
            self.lines("one").start(self.events, self.commands)
            self.assertTrue(until(lambda: self.err.getvalue()))
        self.assertEqual(self.err.getvalue(), "vitrall: the lines were not run: no view opened within 0 s\n")

    def test_no_line_to_run_waits_for_nothing(self):
        with mock.patch.object(drive.threading, "Thread") as thread:
            for given in ((), ("", "# a note")):
                self.lines(*given).start(self.events, self.commands)
        thread.assert_not_called()

    def test_the_end_waits_for_no_line(self):
        waiting = self.lines("one")
        waiting.start(self.events, self.commands)  # no view yet
        waiting.end()
        view = View(self.events, self.commands, lambda line: None)
        lines = self.lines("two", "three")
        lines.start(self.events, self.commands)
        self.assertTrue(until(lambda: view.lines == ["two"]))
        started = time.monotonic()
        lines.end()
        self.assertLess(time.monotonic() - started, 1)
        self.commands.answer(view.ids[0], answer("two"))  # answered too late to be said, and nothing follows it
        self.assertTrue(until(lambda: self.commands.count() == 0))
        threading.Event().wait(2 * drive.LOOK_SECONDS)
        self.assertEqual((view.lines, self.out.getvalue(), self.err.getvalue()), (["two"], "", ""))

    def test_a_terminal_that_cannot_write_it_stops_nothing(self):
        raw = io.BytesIO()
        with contextlib.redirect_stdout(io.TextIOWrapper(raw, encoding="ascii")):
            self.assertIsNone(self.lines("one").run(lambda line: {"ok": True, "text": "2.87 Å"}))
            self.assertEqual(raw.getvalue().split(), [b">", b"one", b"2.87", b"?"])
        reading, writing = os.pipe()
        os.close(reading)
        for gone in (open(writing, "w", encoding="utf-8"), None):  # nobody reads it any more; Python without a terminal
            asked = []
            with self.subTest(gone=gone), gone or contextlib.nullcontext(), contextlib.redirect_stdout(gone):
                self.assertIsNone(self.lines("one", "two").run(lambda line: asked.append(line) or answer(line)))
            self.assertEqual(asked, ["one", "two"])


class OptionTest(test_cli.ServeCase):
    """`vitrall FILE... -c LINE...`, the view made up following the server it starts."""

    view = test_cli.ViewTest.view

    def setUp(self):
        super().setUp()
        self.folder = self.root / "files"
        self.folder.mkdir()
        for name in ("1L2Y.pdb", "3PTB.pdb"):
            shutil.copy(test_cli.DATA / "pdb" / name, self.folder)
        patch = mock.patch.object(cli.browser, "find_browser", return_value=str(self.fake))
        patch.start()
        self.addCleanup(patch.stop)

    def test_among_the_files_and_options_in_any_order(self):
        for words in (("1L2Y.pdb", "3PTB.pdb", "-c", "one", "-c", "# a\ntwo", "--stay"),
                      ("-c", "one", "1L2Y.pdb", "-c", "# a\ntwo", "--stay", "3PTB.pdb")):
            with self.subTest(words=words):
                views = []

                def look():
                    server = self.servers[-1]
                    views.append(View(server.events, server.commands))
                    until(lambda: len(views[0].lines) == 2 and server.commands.count() == 0)
                    threading.Event().wait(0.1)  # its answer is said once the command is dropped

                said = self.view(*words, sleep=look)
                self.assertEqual(said[1:3], ["1L2Y (structure): 1L2Y.pdb", "3PTB (structure): 3PTB.pdb"])
                self.assertEqual(said[-4:], ["> one", "did one", "> two", "did two"])
                self.assertEqual(views[0].lines, ["one", "two"])

    def test_vitrall_ends_while_they_wait(self):
        started = time.monotonic()
        with contextlib.redirect_stderr(io.StringIO()) as err:
            said = self.view("1L2Y.pdb", "-c", "one")  # until Ctrl+C, no view there
        self.assertLess(time.monotonic() - started, 20)
        self.assertNotIn("> one", said)
        self.assertEqual(err.getvalue(), "")

    def test_a_terminal_that_takes_no_more_does_not_hold_up_the_end(self):
        for how in ("closed", "told"):
            if how == "told" and os.name == "nt":  # SIGTERM cannot be caught there
                continue
            environment = {key: value for key, value in os.environ.items() if key not in test_cli.REMOTE}
            environment |= {"VITRALL_STATE": str(self.state), "VITRALL_BROWSER_PROFILE": self.profile,
                            "PYTHONPATH": os.pathsep.join(map(str, (HERE, HERE.parent / "src")))}
            with self.subTest(how=how), subprocess.Popen(
                    [sys.executable, "-B", "-c", FULL, how, str(self.root / "web"), str(self.fake)], cwd=self.folder,
                    env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as vitrall:
                try:
                    self.assertEqual(vitrall.stderr.readline(), "24 lines run\n")  # their answers fill stdout, unread
                    if how == "told":
                        vitrall.send_signal(signal.SIGTERM)
                    self.assertEqual(vitrall.wait(timeout=20), 0)
                    self.assertEqual(vitrall.stderr.read(), "")
                    self.assertEqual(list(self.state.rglob("*.json")), [])
                finally:
                    vitrall.kill()

    def test_the_other_commands_take_none(self):
        for command in ("serve", "url"):
            with self.subTest(command=command), contextlib.redirect_stderr(io.StringIO()), \
                    self.assertRaises(SystemExit) as refused:
                cli.main([command, "-c", "one"])
            self.assertEqual(refused.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
