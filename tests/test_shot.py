"""`vitrall shot FILE... -c LINE... -o PICTURE.png`, its browser and its view made up here: what it says, what it saves, and how
each thing that goes wrong ends it, without a picture and with the one there before as it was."""
import argparse
import contextlib
import http.client
import http.server
import io
import json
import os
import re
import shlex
import shutil
import signal
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from test_cli import DATA, REMOTE, temporary_folder
from test_drive import View, until
from test_pdb_download import Handler
from vitrall import cli
from vitrall.commands import shot

VIEW = "view · 1.000 -2.000 3.500 · 0.00000 0.10000 0.00000 0.99499 · 50.00"
CAMERA = "view 1.000 -2.000 3.500 0.00000 0.10000 0.00000 0.99499 50.00"
CARD = "of · A:BEN 1 · 9 atoms\nseen · 83% · 212 × 160 px\nbeside, not drawn · 3 waters from 2.84 Å\nothers alike · none"
BLIND = {"webgpu": True, "adapter": None, "error": "no WebGPU adapter"}
WEB = Path(__file__).resolve().parents[1] / "web" / "src"


class Clock:
    """The time as shot.py reads it, put forward by `ahead` seconds."""
    ahead = 0.0
    sleep = staticmethod(time.sleep)

    def monotonic(self) -> float:
        return time.monotonic() + self.ahead


class ShotCase(unittest.TestCase):
    """`vitrall shot WORDS` run in a folder of files, `self.root / "files"`, its page followed by a view made up."""

    def setUp(self):
        self.root = temporary_folder(self)
        self.folder, self.state = self.root / "files", self.root / "state"
        self.folder.mkdir()
        for source in (DATA / "pdb" / "1L2Y.pdb", DATA / "pdb" / "3PTB.pdb", DATA / "poses" / "benzamidine_vina_out.pdbqt"):
            shutil.copy(source, self.folder)
        for each in ("static", "dist"):
            (self.root / "web" / each).mkdir(parents=True)
        (self.root / "web" / "dist" / "app.js").write_text("")
        (self.root / "web" / "static" / "index.html").write_text("")
        self.given = sorted(self.folder.iterdir())
        self.follows, self.selected, self.report, self.ended = True, True, None, None
        self.started: list[tuple[str, str, list[str]]] = []  # each browser: its program, its page, what is added to it
        self.closed = 0
        self.starting, self.ending = 0.0, 0.0  # the seconds that the browser takes to
        self.stdout = None  # the file it writes to, in the place of one read here
        self.of = ""  # what the picture is of, as png says it
        self.lines: list[str] = []
        real = shot.start

        def start(web, library, inbox, **more):
            self.library, self.inbox, self.beside = library, inbox, more["beside"]
            self.server = real(web, library, inbox, **more)
            return self.server

        for patch in (mock.patch.object(cli, "WEB", self.root / "web"), mock.patch.object(shot, "start", start),
                      mock.patch.object(shot.headless, "opened", self.opened),
                      mock.patch.object(shot.browser, "find_browser", return_value=sys.executable)):
            patch.start()
            self.addCleanup(patch.stop)

    @contextlib.contextmanager
    def opened(self, exe, url, extra=()):
        self.started.append((exe, url, list(extra)))
        if self.report is not None:
            self.inbox.listener("view", self.report)
        if self.follows:
            View(self.server.events, self.server.commands, self.respond)
        try:
            threading.Event().wait(self.starting)
            yield mock.Mock(args=[exe], returncode=self.ended, **{"poll.return_value": self.ended})
        finally:
            threading.Event().wait(self.ending)
            self.closed += 1

    def respond(self, line: str) -> dict | None:
        self.lines.append(line)
        word, *rest = line.split()
        if word == "frobnicate":
            return {"ok": False, "position": 0, "message": "unknown command 'frobnicate'"}
        if word == "objects":
            shown = [e["name"] for k, e in enumerate(self.library.names()) if k == 0 or (e["name"] in self.beside and e["kind"] == "structure")]
            return {"ok": True, "text": ", ".join(f"{name} (structure, 304 atoms, 12 more at other locations)" for name in shown) or "no objects are open"}
        if word == "view":
            return {"ok": True, "text": VIEW}
        if word != "png":
            return {"ok": True, "text": f"did {line}"}
        if "card" in rest and not self.selected:
            return {"ok": False, "position": line.index("card"), "message": "a card needs a selection: what the picture is of"}
        said = self.post(f"/api/image/{rest[0]}", b"a picture" if rest[0].startswith("shot-") else b"a line's")
        if "error" in said:
            return {"ok": False, "position": 0, "message": f"{rest[0]}.png not saved: {said['error']}"}
        return {"ok": True, "text": f"png {rest[0]}.png · {rest[1]}×{rest[2]}{self.of} · saved {said['saved']}" + (f"\n{CARD}" if "card" in rest else "")}

    def post(self, path: str, body: bytes) -> dict:
        """What the server answers to the page."""
        token = self.started[-1][1].partition("#token=")[2]
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=30)) as page:
            page.request("POST", path, body=body, headers={"X-Vitrall-Token": token})
            return json.loads(page.getresponse().read())

    def shot(self, *words: str, **env: str) -> tuple[int, str, str]:
        """Its exit code and what it said on stdout and on stderr."""
        out, err, before = io.StringIO(), io.StringIO(), os.getcwd()
        os.chdir(self.folder)
        try:
            with mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state), "VITRALL_BROWSER_ARGS": "", **env}), \
                    contextlib.redirect_stdout(self.stdout or out), contextlib.redirect_stderr(err):
                for name in REMOTE:
                    if name not in env:
                        os.environ.pop(name, None)
                try:
                    code = cli.main(["shot", *words])
                except SystemExit as e:  # as the interpreter ends with it
                    code = e.code
                    if isinstance(code, str):
                        print(code, file=sys.stderr)
                        code = 1
        finally:
            os.chdir(before)
        return code, out.getvalue(), err.getvalue()

    def refused(self, *words: str, **env: str) -> str:
        """Why it ends with exit code 1, nothing left in the folder; all that said it of the picture is on stderr."""
        code, out, err = self.shot(*words, **env)
        self.assertEqual(code, 1, err)
        self.assertNotIn("again", out)
        self.assertEqual(sorted(self.folder.iterdir()), self.given)
        self.assertEqual(self.closed, len(self.started))
        return err


class SaidTest(ShotCase):
    def test_a_picture_its_card_and_the_line_that_opens_the_same_view(self):
        self.of = " · pose 4 · 1 Fe-Fe contact not drawn"
        code, out, err = self.shot("3PTB.pdb", "-c", "focus resn BEN", "-c", "near resn BEN, 3", "-o", "one.png", "--size", "800x600")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out, "> focus resn BEN\ndid focus resn BEN\n> near resn BEN, 3\ndid near resn BEN, 3\n"
                              f"one.png · 800×600 · pose 4 · 1 Fe-Fe contact not drawn\n{CARD}\n"
                              f"again · vitrall 3PTB.pdb -c 'focus resn BEN' -c 'near resn BEN, 3' -c '{CAMERA}'\n")
        self.assertEqual((self.folder / "one.png").read_bytes(), b"a picture")
        self.assertEqual({path.name for path in self.folder.iterdir()} - {path.name for path in self.given}, {"one.png"})
        self.assertFalse(self.state.exists())  # no serve file: nothing finds it
        self.assertEqual(self.closed, 1)

    def test_its_page_and_its_browser(self):
        self.shot("3PTB.pdb", "-o", "one.png", VITRALL_BROWSER_ARGS="--one '--two=a b'", SSH_CONNECTION="10.0.0.1 1 10.0.0.2 22")
        self.shot("3PTB.pdb", "-o", "one.png", "--size", "500×8192", "--browser", shutil.which("sh"))
        (exe, url, extra), (other, tall, none) = self.started
        self.assertEqual((exe, extra), (os.path.abspath(sys.executable), ["--one", "--two=a b"]))
        self.assertEqual((other, none), (shutil.which("sh"), []))
        self.assertRegex(url, r"^http://localhost:\d+/\?shot=1600x900#token=.{32,}$")
        self.assertIn("/?shot=500x8192#", tall)

    def test_nothing_selected(self):
        self.selected = False
        code, out, err = self.shot("3PTB.pdb", "-o", "one.png")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out, "one.png · 1600×900\nseen · nothing is selected, so nothing is said of what the picture shows: end with "
                              f"figure SEL, focus SEL or select SEL\nagain · vitrall 3PTB.pdb -c '{CAMERA}'\n")

    def test_without_a_picture_only_the_answers(self):
        code, out, err = self.shot("3PTB.pdb", "benzamidine_vina_out.pdbqt", "1L2Y.pdb", "-c", "objects\n# a note", "-c", "png mine 64 64")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out.splitlines()[0::2], ["> objects", "> png mine 64 64"])
        self.assertEqual(out.splitlines()[-1], f"png mine.png · 64×64 · saved {Path('results', 'mine.png')}")
        self.assertEqual((self.folder / "results" / "mine.png").read_bytes(), b"a line's")
        self.assertEqual(self.lines, ["objects", "png mine 64 64"])

    def test_without_a_file_the_view_answers_its_help(self):
        self.assertEqual(self.shot("-c", "help focus"), (0, "> help focus\ndid help focus\n", ""))

    def test_a_file_that_is_not_in_the_picture_is_said(self):
        code, out, _ = self.shot("3PTB.pdb", "benzamidine_vina_out.pdbqt", "1L2Y.pdb", "-c", "one", "-o", "one.png")
        self.assertEqual(code, 0)
        self.assertEqual(out.splitlines()[:2], ["not shown · benzamidine_vina_out (poses) · it does not stand beside the others: "
                                                "-c 'open benzamidine_vina_out' shows it alone", "> one"])
        self.assertEqual(out.count("not shown"), 1)

    def test_the_line_for_the_same_view_is_as_it_was_written(self):
        for name in ("url", "-odd.pdb", "a b.pdb"):
            shutil.copy(self.folder / "1L2Y.pdb", self.folder / name)
        code, out, err = self.shot("-c", "# a note\nselect name O5'", "3PTB", "a b.pdb", "--structure", "x=1L2Y.pdb", "--results", "out",
                                   "-o", "one.png", "--timeout", "60", "--structure=-odd.pdb", "--browser", sys.executable)
        self.assertEqual((code, err), (0, ""))
        again = shlex.split(out.splitlines()[-1].removeprefix("again · "))
        self.assertEqual(again, ["vitrall", "3PTB", "a b.pdb", "--structure", "x=1L2Y.pdb", "--structure=-odd.pdb", "--results", "out",
                                 "-c", "# a note", "-c", "select name O5'", "-c", CAMERA])
        args = cli._view_parser().parse_intermixed_args(again[1:])  # a window takes it
        self.assertEqual((args.files, args.structure), (["3PTB", "a b.pdb"], ["x=1L2Y.pdb", "-odd.pdb"]))
        args = argparse.Namespace(structure=None, trajectory=None, orbital=None, poses=None, tile=0, results=shot.RESULTS)
        self.assertEqual(shot._opening(args, ["url", "url", "-odd.pdb"]), ["vitrall", "./url", "url", "./-odd.pdb"])

    def test_a_link_there_is_replaced_not_followed(self):
        other = self.root / "other.png"
        other.write_bytes(b"another's")
        (self.folder / "one.png").symlink_to(other)
        self.assertEqual(self.shot("3PTB.pdb", "-o", "one.png")[0], 0)
        self.assertFalse((self.folder / "one.png").is_symlink())
        self.assertEqual((other.read_bytes(), (self.folder / "one.png").read_bytes()), (b"another's", b"a picture"))


class RefusedTest(ShotCase):
    def test_an_option_written_wrong(self):
        (self.folder / "folder.png").mkdir()
        self.given = sorted(self.folder.iterdir())
        for words, why in ((("--size", "9x9"), "argument --size: '9x9' is not WIDTHxHEIGHT in pixels, 16 to 8192 each: --size 1600x900"),
                           (("--size", "1600"), ": --size 1600x900"), (("--size", "1600x8193"), ": --size 1600x900"), (("--size",), ": --size 1600x900"),
                           (("--timeout", "0"), "'0' is not a number of seconds above 0, 86400 at most: --timeout 120"),
                           (("--timeout", "nan"), ": --timeout 120"), (("--timeout", "soon"), ": --timeout 120"), (("--timeout", "-3"), ": --timeout 120"),
                           (("-o", "nowhere/one.png"), "argument -o: 'nowhere/one.png': there is no folder nowhere: -o figure.png"),
                           (("-o", "one.jpg"), "'one.jpg': not a .png: -o figure.png"), (("-o", "folder.png"), "a folder has that name"),
                           (("-c",), "argument -c: expected one argument: -c 'figure resn BEN'"),
                           (("--port", "80"), "unrecognized arguments: --port (vitrall shot --help lists the options)"),
                           (("--siz", "800x600"), "unrecognized arguments: --siz: --size 1600x900"),  # not taken as --size
                           (("--siz=800x600",), ": --size 1600x900"), (("--struct", "1L2Y.pdb"), ": --structure protein=3PTB.pdb"),
                           (("--tile", "many"), "argument --tile: invalid int value: 'many': --tile 8"),
                           (("--structure",), "argument --structure: expected one argument: --structure protein=3PTB.pdb"),
                           (("--structure", "a b=1L2Y.pdb", "-c", "one"),
                            "vitrall shot: --structure a b: invalid scene name 'a b': --structure protein=3PTB.pdb"),
                           (("--trajectory", "1L2Y.pdb", "-c", "one"), ": give TOPOLOGY,TRAJECTORY: --trajectory run=system.parm7,prod.nc"),
                           (("--poses", "a,b,c", "-c", "one"), ": --poses docking=receptor.pdbqt,poses.pdbqt"),
                           (("--interactions", ".", "-c", "one"), "unrecognized arguments: --interactions (vitrall shot --help lists the options)"),
                           (("--results", "3PTB.pdb", "-c", "one"), "vitrall shot: --results 3PTB.pdb: 3PTB.pdb is not a folder: --results results"),
                           (("-c", "# nothing"), "nothing to do: give a picture to save, -o figure.png, or a line to run, -c help")):
            with self.subTest(words=words):
                said = self.refused("3PTB.pdb", *words)
                self.assertIn(f"{why}\n", said if why.endswith(":") else said.replace("a folder has that name: -o figure.png", "a folder has that name"))
                self.assertEqual(said.count("\n"), 1)
        self.assertEqual(self.started, [])

    def test_what_is_not_there(self):
        self.assertEqual(self.refused("none.pdb", "-o", "one.png"), "vitrall: none.pdb: no such file\n")
        (self.folder / "bad.pdb").write_text("nothing\n")
        self.given = sorted(self.folder.iterdir())
        for words in (("--structure", "a=none.pdb"), ("3PTB.pdb", "--structure", "a=none.pdb"), ("--structure", "a=bad.pdb")):
            with self.subTest(words=words):  # one that a window reads only as it shows it
                self.assertRegex(self.refused(*words, "-o", "one.png"), "^vitrall shot: a: .+\n$")
        twice = "vitrall shot: --structure model: another file is given the name model: --structure protein=3PTB.pdb\n"
        for first in ("none.pdb", "3PTB.pdb"):  # which a window leaves out, with nothing said
            with self.subTest(first=first):
                self.assertEqual(self.refused("--structure", f"model={first}", "--structure", "model=1L2Y.pdb", "-o", "one.png"), twice)
        self.assertIn("--browser none: no such program", self.refused("3PTB.pdb", "-o", "one.png", "--browser", "none"))
        self.assertIn("VITRALL_BROWSER_ARGS: ", self.refused("3PTB.pdb", "-o", "one.png", VITRALL_BROWSER_ARGS="--a='b"))
        shot.browser.find_browser.return_value = None
        self.assertEqual(self.refused("3PTB.pdb", "-o", "one.png"),
                         "vitrall shot: no Chrome, Edge or Chromium found: give one, --browser PATH\n")
        self.assertEqual(self.started, [])

    def test_a_failure_leaves_the_picture_that_was_there(self):
        (self.folder / "one.png").write_bytes(b"before")
        self.given = sorted(self.folder.iterdir())
        said = self.refused("3PTB.pdb", "-c", "one", "-c", "\nfrobnicate now", "-c", "two", "-o", "one.png")
        self.assertEqual(said, "vitrall shot: line 3: unknown command 'frobnicate'\nfrobnicate now\n^\n")
        self.assertNotIn("two", self.lines)
        with mock.patch.object(shot.os, "replace", side_effect=OSError(28, "No space left on device")):
            self.assertEqual(self.refused("3PTB.pdb", "-o", "one.png"), "vitrall shot: one.png: not saved: No space left on device\n")
        changed = {"ok": False, "position": 0, "message": "the view changed while saving; run png again"}
        with mock.patch.object(self, "respond", lambda line, respond=self.respond: changed if line.startswith("png") else respond(line)):
            self.assertEqual(self.refused("3PTB.pdb", "-o", "one.png"), f"vitrall shot: one.png: {changed['message']}\n")
        self.assertIn("nothing is open to take a picture of", self.refused("-c", "one", "-o", "one.png"))
        self.assertEqual((self.folder / "one.png").read_bytes(), b"before")

    def test_a_line_may_not_save_under_the_name_of_the_picture(self):
        with contextlib.suppress(OSError):  # Windows may let nobody make one
            (self.folder / "link").symlink_to(self.folder, target_is_directory=True)
        ways = [(".", "one", "one.png"), (".", "ONE", "one.png"), (".", "one", "One.PNG"), (str(self.folder), "one", "one.png"),
                ("new/..", "one", "one.png")] + [("link", "one", "one.png")] * (self.folder / "link").exists()
        for there in (False, True):
            if there:
                (self.folder / "one.png").write_bytes(b"before")
            self.given = sorted(self.folder.iterdir())
            for results, name, picture in ways:
                with self.subTest(there=there, results=results, name=name, picture=picture):
                    said = self.refused("3PTB.pdb", "--results", results, "-c", "one", "-c", f"png {name} 64 64", "-o", picture)
                    self.assertEqual(said, f"vitrall shot: line 2: {name}.png not saved: the shot's own picture goes there, -o {picture}: "
                                           f"give it another name\npng {name} 64 64\n^\n")
        self.assertEqual((self.folder / "one.png").read_bytes(), b"before")
        for results, name in ((".", "two"), ("results", "one")):  # another name there, and its name elsewhere
            code, _, err = self.shot("3PTB.pdb", "--results", results, "-c", f"png {name} 64 64", "-o", "one.png")
            self.assertEqual((code, err), (0, ""))
            self.assertEqual((self.folder / results / f"{name}.png").read_bytes(), b"a line's")
            self.assertEqual((self.folder / "one.png").read_bytes(), b"a picture")

    def test_a_browser_that_cannot_draw_is_said_at_once(self):
        self.follows = False
        started = time.monotonic()
        self.report = BLIND
        self.assertRegex(self.refused("3PTB.pdb", "-o", "one.png"), r"^vitrall shot: the view cannot draw: no WebGPU adapter \(.*--browser PATH.*\)\n$")
        self.report = {**BLIND, "error": "3PTB: no position"}  # its page draws, and its first scene does not open
        self.assertEqual(self.refused("3PTB.pdb", "-o", "one.png"), "vitrall shot: the view cannot draw: 3PTB: no position\n")
        self.report, self.ended = None, 3
        self.assertIn("the browser ended at once, with exit code 3: ", self.refused("3PTB.pdb", "-o", "one.png"))
        self.assertLess(time.monotonic() - started, 30)

    def test_the_time_over(self):
        def forever(*_):
            threading.Event().wait(20)

        over = "vitrall shot: not done within 0.7 s\n"
        for case in ("no view", "no answer", "reading"):
            self.follows = case != "no view"
            with self.subTest(case=case), mock.patch.object(self, "respond", lambda line: None), \
                    mock.patch.object(shot, "find_files", forever) if case == "reading" else contextlib.nullcontext():
                if case == "reading" and not hasattr(signal, "setitimer"):
                    continue
                started = time.monotonic()
                self.assertEqual(self.refused("1L2Y.pdb", "-c", "one", "-o", "one.png", "--timeout", "0.7"), over)
                self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(len(self.started), 2)

    def test_the_time_over_as_the_browser_starts_or_ends(self):
        (self.folder / "one.png").write_bytes(b"before")
        self.given = sorted(self.folder.iterdir())
        for starting, ending in ((20, 0), (0, 1.5)):
            if starting and not hasattr(signal, "setitimer"):
                continue
            self.starting, self.ending = starting, ending
            with self.subTest(starting=starting, ending=ending):
                started = time.monotonic()
                self.assertEqual(self.refused("1L2Y.pdb", "-o", "one.png", "--timeout", "1.2"), "vitrall shot: not done within 1.2 s\n")
                self.assertLess(time.monotonic() - started, 10)
                self.assertEqual((self.folder / "one.png").read_bytes(), b"before")
        self.assertEqual(self.shot("1L2Y.pdb", "-c", "one", "--timeout", "1.2"), (0, "> one\ndid one\n", ""))  # answered in time

    def test_the_time_over_as_the_picture_is_written(self):
        (self.folder / "one.png").write_bytes(b"before")
        self.given = sorted(self.folder.iterdir())
        clock, real, held = Clock(), Path.open, 0

        def slow(path, *words, **more):
            if path.name.startswith(".vitrall-"):
                clock.ahead += 0 if held else 1000
                threading.Event().wait(held)
            return real(path, *words, **more)

        for held in (0, 20):  # the clock put forward, and a folder that answers late
            if held and not hasattr(signal, "setitimer"):
                continue
            with self.subTest(held=held), mock.patch.object(shot, "time", clock), mock.patch.object(Path, "open", slow):
                started = time.monotonic()
                self.assertEqual(self.shot("1L2Y.pdb", "-c", "one", "-o", "one.png", "--timeout", "3"),
                                 (1, "> one\ndid one\n", "vitrall shot: not done within 3 s\n"))
                self.assertLess(time.monotonic() - started, 15)
                self.assertEqual((sorted(self.folder.iterdir()), (self.folder / "one.png").read_bytes()), (self.given, b"before"))

    def test_the_rename_is_the_success(self):
        clock, real = Clock(), os.replace

        def late(*words):
            real(*words)
            clock.ahead += 1000

        def told(*words):
            real(*words)
            signal.raise_signal(signal.SIGINT)

        for after in (late, told):  # the time over just after it, and Ctrl+C
            (self.folder / "one.png").write_bytes(b"before")
            with self.subTest(after=after.__name__), mock.patch.object(shot, "time", clock), mock.patch.object(shot.os, "replace", after):
                self.assertEqual(self.shot("1L2Y.pdb", "-o", "one.png"),
                                 (0, f"one.png · 1600×900\n{CARD}\nagain · vitrall 1L2Y.pdb -c '{CAMERA}'\n", ""))
                self.assertEqual((self.folder / "one.png").read_bytes(), b"a picture")
        self.assertEqual({path.name for path in self.folder.iterdir()} - {path.name for path in self.given}, {"one.png"})

    @unittest.skipIf(os.name == "nt", "a pipe there cannot be filled so")
    def test_a_pipe_that_nobody_reads_changes_nothing(self):
        reading, writing = os.pipe()
        self.addCleanup(os.close, writing)
        self.addCleanup(os.close, reading)  # the first of the two: what still writes there then ends
        os.set_blocking(writing, False)
        with contextlib.suppress(BlockingIOError):
            while True:
                os.write(writing, b".")
        os.set_blocking(writing, True)
        self.stdout = os.fdopen(writing, "w", closefd=False)
        started = time.monotonic()
        for words in (("-c", "one"), ("-c", "one", "-o", "one.png")):
            with self.subTest(words=words):
                self.assertEqual(self.shot("1L2Y.pdb", *words, "--timeout", "3"), (0, "", ""))
        self.assertEqual((self.folder / "one.png").read_bytes(), b"a picture")
        self.given = sorted(self.folder.iterdir())
        said = self.refused("1L2Y.pdb", "-c", "one", "-c", "frobnicate", "-o", "one.png")  # why is said all the same
        self.assertEqual(said, "vitrall shot: line 2: unknown command 'frobnicate'\nfrobnicate\n^\n")
        self.assertLess(time.monotonic() - started, 25)

    @unittest.skipIf(os.name == "nt", "Windows has no such signals")
    def test_told_to_end_as_a_line_downloads(self):
        pdb = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        pdb.requests, pdb.cut, pdb.partial, pdb.redirect, pdb.stall = [], None, None, False, threading.Event()
        threading.Thread(target=pdb.serve_forever, daemon=True).start()
        for clean in (pdb.server_close, pdb.shutdown, pdb.stall.set):  # the last first
            self.addCleanup(clean)
        parts, seen = self.state / "pdb", []

        def ask():
            with contextlib.suppress(OSError, ValueError, http.client.HTTPException):
                self.post("/api/library", b'{"code": "1L2Y"}')

        def download(line, respond=self.respond):
            if line != "open 1L2Y":
                return respond(line)
            threading.Thread(target=ask, daemon=True).start()
            until(lambda: parts.is_dir() and any(path.stat().st_size for path in parts.iterdir()))
            seen.extend(path.name for path in parts.iterdir())
            os.kill(os.getpid(), signal.SIGTERM)
            return None

        with mock.patch.object(self, "respond", download):
            said = self.shot("3PTB.pdb", "-c", "open 1L2Y", "-o", "one.png", VITRALL_PDB_URL=f"http://127.0.0.1:{pdb.server_address[1]}",
                             no_proxy="127.0.0.1", NO_PROXY="127.0.0.1")
        self.assertEqual(said, (130, "", ""))
        self.assertRegex(" ".join(seen), r"^\.1L2Y\.\w+\.part$")
        self.assertEqual((list(parts.iterdir()), sorted(self.folder.iterdir())), ([], self.given))  # the PDB still sending

    @unittest.skipIf(os.name == "nt", "Windows has no such signals")
    def test_told_to_end(self):
        for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            for whose, where in ((shot, "find_files"), (shot, "ask"), (shot.os, "replace")):  # it reads, its lines run, the picture is in no place yet
                with self.subTest(number=number, where=where), \
                        mock.patch.object(whose, where, side_effect=lambda *_: signal.raise_signal(number)):
                    said = "> one\ndid one\n" if where == "replace" else ""
                    self.assertEqual(self.shot("3PTB.pdb", "-c", "one", "-o", "one.png"), (130, said, ""))
                    self.assertEqual((sorted(self.folder.iterdir()), self.closed), (self.given, len(self.started)))


class TextsTest(ShotCase):
    def test_the_help(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as ended:
            cli.main(["--help"])
        self.assertEqual(ended.exception.code, 0)
        self.assertRegex(out.getvalue(), r"(?m)^ +shot +save a picture")
        code, said, _ = self.shot("--help")
        self.assertEqual(code, 0)
        for text in ("The picture is of what is selected", "-c help ", "-c 'help focus'", "-c 'help selections'", "--size WIDTHxHEIGHT", "--results",
                     "receptor) on its pose, and all else whole. -c zoom frames the receptor too."):
            self.assertIn(text, said)
        examples = re.findall(r"^  vitrall (shot .+?)(?:   .*)?$", said, re.M)
        self.assertEqual(len(examples), 5)
        self.assertEqual(examples[:2], ["shot 3PTB -c 'figure resn BEN' -o benzamidine.png",
                                        "shot 3PTB -c 'focus resn BEN' -c 'near resn BEN' -o pocket.png"])
        self.assertTrue(shot.HELP.startswith("`figure SEL` makes the picture of a ligand"))
        for example in examples:  # each as it is typed
            with self.subTest(example=example):
                self.assertEqual(self.shot(*shlex.split(example)[1:])[0], 0)

    def test_the_words_of_the_view_that_it_reads(self):
        figures, objects = (WEB / "session" / f"{name}_commands.ts" for name in ("figure", "object"))
        self.assertIn(f'CARD_NEEDS = "{shot.CARD_NEEDS}', figures.read_text(encoding="utf-8"))
        self.assertIn(f'"{shot.NOTHING_OPEN}"', objects.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
