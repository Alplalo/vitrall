"""The mailbox of an SSH session, on the cluster: which one is this session's, the page served on one of its ways, a
session begun from there, and what `vitrall FILE` says and does with it. No sshd here: the gate `ssh_link` has one."""
import http.client
import json
import os
import selectors
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import test_cli
from vitrall import cli, link, mailbox, server, typed
from vitrall.server import Presence

TOKEN = "abcdefghij_KLMNOP-0123456789xyzw"
LINUX = unittest.skipUnless(sys.platform == "linux", "Linux only")


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str):
        super().__init__("localhost", timeout=10)
        self.path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(10)
        self.sock.connect(self.path)


class MailboxCase(unittest.TestCase):
    """A folder in the place of /tmp, and a line of made-up ancestors that this process, which listens on the sockets,
    is one of: 900 asks, from the shell 800, a child of this one."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.asked = []
        for patch in (mock.patch.object(mailbox, "FOLDER", folder.name),
                      mock.patch.object(mailbox, "_ancestors", return_value=[900, 800, os.getpid(), 1])):
            patch.start()
            self.addCleanup(patch.stop)

    def path(self, k: int) -> str:
        return str(self.folder / f".vitrall-{k:032x}")

    def listen(self, path: str) -> socket.socket:
        """Somebody listening on a socket at path."""
        line = socket.socket(socket.AF_UNIX)
        self.addCleanup(line.close)
        line.bind(path)
        line.listen()
        return line

    def dead(self, path: str, age: float = 0) -> None:
        """A socket at path that nobody listens on."""
        with socket.socket(socket.AF_UNIX) as line:
            line.bind(path)
        os.utime(path, (time.time() - age,) * 2)

    def mailboxes(self) -> list[mailbox.Mailbox]:
        found = mailbox.mailboxes()
        for box in found:
            self.addCleanup(box.line.close)
        return found

    def answering(self, k: int, answer: bytes | None) -> socket.socket:
        """A mailbox that answers each request that; None: it closes the connection."""
        listening = self.listen(self.path(k))
        answers = self.answers = getattr(self, "answers", {})  # by mailbox, to be changed
        answers[k] = answer

        def run():
            while True:
                try:
                    line, _ = listening.accept()
                except OSError:
                    return
                with line:
                    asked = line.makefile("rb").readline()
                    if asked:
                        self.asked.append((k, json.loads(asked)))
                        if answers[k] is not None:
                            line.sendall(answers[k])

        threading.Thread(target=run, daemon=True).start()
        self.addCleanup(lambda: listening.fileno() < 0 or listening.shutdown(socket.SHUT_RDWR))
        return listening

    def ways(self) -> list[str]:
        return sorted(str(p) for p in self.folder.glob(".vitrall-*.*"))


@LINUX
class SearchTest(MailboxCase):
    def test_the_sockets_of_an_ancestor(self):
        self.assertEqual(self.mailboxes(), [])
        self.listen(self.path(1))
        for name in (".vitrall-12", f".vitrall-{1:032x}.0", f".vitrall-{1:033x}", f"vitrall-{1:032x}"):  # no mailbox's name
            self.listen(str(self.folder / name))
        Path(self.path(2)).write_text("no socket")
        os.symlink(self.path(1), self.path(3))
        box, = self.mailboxes()
        self.assertEqual((box.path, box.sshd, box.first), (self.path(1), os.getpid(), 800))
        self.assertEqual(box.line.getpeername(), self.path(1))

    def test_the_newest_first(self):
        for k, age in ((1, 20), (2, 5), (3, 10)):
            self.listen(self.path(k))
            os.utime(self.path(k), (time.time() - age,) * 2)
        self.assertEqual([box.path for box in self.mailboxes()], [self.path(k) for k in (2, 3, 1)])

    def test_the_listeners_of_others(self):
        mine = os.getuid()
        peers = {1: (800, mine), 2: (900, mine), 3: (777, mine), 4: (800, mine + 1), 5: (1, mine)}
        for k in peers:
            self.listen(self.path(k))
        with mock.patch.object(mailbox, "_peer", side_effect=lambda line: peers[int(line.getpeername()[-32:], 16)]):
            found = {box.path: (box.sshd, box.first) for box in self.mailboxes()}
        self.assertEqual(found, {self.path(1): (800, 900), self.path(5): (1, os.getpid())})  # 900 is this process itself

    def test_the_sockets_of_others_are_not_connected_to(self):
        self.listen(self.path(1))
        self.dead(self.path(2), 1000)
        with mock.patch.object(mailbox.os, "getuid", return_value=os.getuid() + 1), \
                mock.patch.object(mailbox, "_connect", side_effect=AssertionError("connected")):
            self.assertEqual(self.mailboxes(), [])
        self.assertTrue(os.path.exists(self.path(2)))

    def test_a_dead_socket_is_removed_once_old(self):
        self.dead(self.path(1), 30)
        self.dead(self.path(2), 90)
        self.listen(self.path(3))
        os.utime(self.path(3), (time.time() - 1000,) * 2)
        for k in (1, 2, 3):
            self.dead(f"{self.path(k)}.0")
            self.dead(f"{self.path(k)}.7")
        self.assertEqual([box.path for box in self.mailboxes()], [self.path(3)])
        self.assertEqual(sorted(p.name for p in self.folder.iterdir()),
                         sorted(os.path.basename(self.path(k)) + end for k in (1, 3) for end in ("", ".0", ".7")))

    def test_not_on_linux(self):
        self.listen(self.path(1))
        with mock.patch.object(mailbox.sys, "platform", "darwin"):
            self.assertEqual(mailbox.mailboxes(), [])

    def test_the_kernel_says_who_listens(self):
        """A process whose parent is this one finds the socket this one listens on; this one does not."""
        self.listen(self.path(1))
        script = ("import sys\nfrom vitrall import mailbox\nmailbox.FOLDER = sys.argv[1]\n"
                  "print(*[(b.sshd, b.first) for b in mailbox.mailboxes()], sep=';')\n")
        environment = {key: value for key, value in os.environ.items() if key != "TMUX"}
        environment["PYTHONPATH"] = str(Path(mailbox.__file__).parents[1])
        child = subprocess.Popen([sys.executable, "-c", script, str(self.folder)], env=environment, stdout=subprocess.PIPE,
                                 text=True)
        self.assertEqual(child.communicate(timeout=60)[0], f"{(os.getpid(), child.pid)}\n")
        with mock.patch.object(mailbox, "_ancestors", return_value=[os.getpid(), os.getppid()]):
            self.assertEqual(self.mailboxes(), [])


@LINUX
class AncestorsTest(unittest.TestCase):
    def ancestors(self, parents: dict, env: dict) -> list[int]:
        with mock.patch.object(mailbox, "_parent", side_effect=lambda pid: parents.get(pid, 0)), \
                mock.patch.dict(os.environ, {"TMUX": "", **env}):
            return mailbox._ancestors()

    def test_up_to_the_one_that_cannot_be_read(self):
        me = os.getpid()
        self.assertEqual(self.ancestors({me: 50, 50: 40, 40: 1}, {}), [me, 50, 40, 1])
        self.assertEqual(self.ancestors({me: 50}, {}), [me, 50])
        self.assertEqual(self.ancestors({me: 50, 50: me}, {}), [me, 50])
        self.assertEqual(mailbox._parent(me), os.getppid())
        self.assertEqual(mailbox._parent(2 ** 30), 0)

    def test_in_tmux_those_of_its_client(self):
        me = os.getpid()
        with tempfile.TemporaryDirectory() as folder:
            tmux = Path(folder, "tmux")
            for said, expected in (("echo 70", [me, 70, 60]), ("echo", [me]), ("exit 1", [me]), (None, [me])):
                with self.subTest(said=said):
                    tmux.unlink(missing_ok=True)
                    if said is not None:
                        tmux.write_text(f'#!/bin/sh\n[ "$*" = "display-message -p #{{client_pid}}" ] && {said}\n')
                        tmux.chmod(0o755)
                    env = {"TMUX": "/tmp/tmux-1/default,5,0", "PATH": folder}
                    self.assertEqual(self.ancestors({me: 50, 50: 5, 70: 60}, env), expected)


@LINUX
class OpenWindowTest(MailboxCase):
    def setUp(self):
        super().setUp()
        web = self.folder / "web"
        (web / "static").mkdir(parents=True)
        (web / "static" / "index.html").write_text("<!doctype html><title>the page</title>")
        self.server = server.start(web, server.Library(), server.Inbox(self.folder / "results"), token=TOKEN)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def open(self):
        window = mailbox.open_window(self.server.RequestHandlerClass, TOKEN)
        if isinstance(window, mailbox.Window):
            self.addCleanup(window.close)
        return window

    def get(self, path: str, at: str = "/", **headers) -> tuple[int, bytes]:
        connection = UnixConnection(path)
        try:
            connection.request("GET", at, headers=headers)
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_the_page_on_a_way(self):
        self.answering(1, b"opened\n")
        previous = os.umask(0)
        try:
            window = self.open()
        finally:
            os.umask(previous)
        self.assertIsInstance(window, mailbox.Window)
        self.assertEqual(self.asked, [(1, {"slot": 0, "token": TOKEN})])
        way = self.path(1) + ".0"
        self.assertEqual(self.ways(), [way])
        self.assertEqual(stat.S_IMODE(os.stat(way).st_mode), 0o600)
        self.assertEqual(self.get(way), (200, b"<!doctype html><title>the page</title>"))
        self.assertEqual(self.get(way, "/api/scenes")[0], 401)
        self.assertEqual(self.get(way, "/api/scenes", **{"X-Vitrall-Token": TOKEN}), (200, b"[]"))
        self.assertFalse(self.server.presence.seen)
        stream = UnixConnection(way)  # what is asked there is asked of the server: its presence tells when a window closes
        self.addCleanup(stream.close)
        stream.request("GET", "/api/events", headers={"X-Vitrall-Token": TOKEN})
        response = stream.getresponse()
        self.assertEqual(response.readline(), b": vitrall\n")
        self.assertTrue(self.server.presence.seen)
        window.close()
        self.assertEqual(self.ways(), [])
        self.assertEqual(response.read(), b"\n")  # the stream ended with the way

    def test_the_mode_comes_before_it_listens(self):
        order = []
        chmod, activate = os.chmod, mailbox._Page.server_activate
        with mock.patch.object(mailbox.os, "chmod", side_effect=lambda *a: (order.append(a), chmod(*a))), \
                mock.patch.object(mailbox._Page, "server_activate", lambda page: (order.append("listens"), activate(page))):
            mailbox._Page(self.path(1) + ".0", self.server.RequestHandlerClass).end()
        self.assertEqual(order, [(self.path(1) + ".0", 0o600), "listens"])

    def test_each_window_has_its_way(self):
        self.answering(1, b"opened\n")
        windows = [self.open() for _ in range(mailbox.SLOTS)]
        self.assertEqual([asked["slot"] for _, asked in self.asked], list(range(mailbox.SLOTS)))
        self.assertEqual(self.open(), mailbox.BUSY)
        windows[3].close()
        self.assertIsInstance(self.open(), mailbox.Window)
        self.assertEqual(self.asked[-1][1]["slot"], 3)

    def test_a_way_left_by_a_vitrall_that_was_killed(self):
        self.answering(1, b"opened\n")
        self.listen(self.path(1) + ".0")  # another vitrall's
        self.dead(self.path(1) + ".1")
        Path(self.path(1) + ".2").write_text("no socket")
        self.assertIsInstance(self.open(), mailbox.Window)
        self.assertEqual(self.asked[-1][1]["slot"], 1)
        self.assertEqual(self.get(self.path(1) + ".1")[0], 200)
        self.open()
        self.assertEqual(self.asked[-1][1]["slot"], 3)

    def test_no_window(self):
        self.assertEqual(self.open(), "")  # no mailbox: no reason
        self.answering(1, "no browser\x1b[31m é\nmore".encode())
        self.assertEqual(self.open(), "no browser?[31m é")
        self.assertEqual(self.ways(), [])

    def test_a_mailbox_that_says_nothing(self):
        self.answering(1, None)
        self.assertEqual(self.open(), mailbox.SILENT)
        self.listen(self.path(2))  # nobody takes its connections
        with mock.patch.object(mailbox, "ANSWER_SECONDS", 0.3):
            self.assertEqual(self.open(), mailbox.SILENT)
        self.assertEqual(self.ways(), [])

    def test_several_mailboxes(self):
        for k, answer, age in ((1, None, 1), (2, b"no browser\n", 2), (3, b"opened\n", 3), (4, b"opened\n", 4)):
            self.answering(k, answer)
            os.utime(self.path(k), (time.time() - age,) * 2)
        self.assertIsInstance(self.open(), mailbox.Window)
        self.assertEqual([k for k, _ in self.asked], [1, 2, 3])
        self.assertEqual(self.ways(), [self.path(3) + ".0"])

    def test_interrupted_while_it_waits(self):
        self.answering(1, b"opened\n")
        with mock.patch.object(mailbox, "_ask", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.open()
        self.assertEqual(self.ways(), [])

    def test_the_session_ends(self):
        shell = subprocess.Popen(["sleep", "60"])
        self.addCleanup(shell.wait)
        self.addCleanup(shell.kill)
        window = mailbox.Window(None, os.getpid(), shell.pid)
        self.assertFalse(window.session_ended())
        self.assertTrue(mailbox.Window(None, os.getpid() + 1, shell.pid).session_ended())
        shell.kill()
        shell.wait()
        self.assertTrue(window.session_ended())


LEFT = """\
import json, sys, time
from vitrall import link, mailbox
mailbox.FOLDER = sys.argv[1]
print(json.dumps(link.leave_helper(link._own_mailboxes())), flush=True)
time.sleep(60)
"""


@LINUX
class OnwardTest(MailboxCase):
    """A session begun from another: what answers its mailbox, on the computer between, and the ways it takes of the first
    session's mailboxes, which this process answers in the place of the person's computer."""

    def setUp(self):
        super().setUp()
        self.over = False
        patch = mock.patch.object(mailbox, "_parent", side_effect=lambda pid: 1 if self.over else os.getpid())
        patch.start()
        self.addCleanup(patch.stop)
        self.new = self.folder / "new"  # where ssh listens on the ways of the new session
        self.new.mkdir()

    def begin(self) -> link.Onward:
        """The new session begun, from one that has the mailboxes there are."""
        ready, going = selectors.DefaultSelector(), threading.Event()
        going.set()
        onward = link.Onward([box for box in self.mailboxes() if box.line.close() is None], str(self.new), ready)

        def run():
            while going.is_set():
                link.take_lines(ready, 0.02)

        loop = threading.Thread(target=run, daemon=True)
        loop.start()
        for undo in (ready.close, loop.join, going.clear, onward.end):  # the last one first
            self.addCleanup(undo)
        return onward

    @staticmethod
    def ask(onward: link.Onward, slot, token=TOKEN) -> str | None:
        return onward.answer(json.dumps({"slot": slot, "token": token}).encode())

    def through(self, way: str, slot: int) -> tuple[socket.socket, socket.socket]:
        """A browser's connection to a way of the first session, and where it comes out: on that way of the new one."""
        page = self.listen(str(self.new / str(slot)))
        near = socket.socket(socket.AF_UNIX)
        self.addCleanup(near.close)
        near.connect(way)
        near.sendall(b"GET")
        page.settimeout(10)
        far, _ = page.accept()
        self.addCleanup(far.close)
        for each in (near, far):
            each.settimeout(10)
        self.assertEqual(far.recv(10), b"GET")
        return near, far

    def test_a_way_for_each_window_and_the_same_again(self):
        self.answering(1, b"opened\n")
        self.listen(self.path(1) + ".0")  # a vitrall's, in the first session
        self.dead(self.path(1) + ".1")  # one that was killed
        onward = self.begin()
        self.assertEqual(self.ways(), [self.path(1) + end for end in (".0", ".1")])  # taken as they are asked for
        previous = os.umask(0)
        try:
            for slot, way in ((0, 1), (5, 2), (0, 1), (5, 2), (1, 3)):
                self.assertEqual(self.ask(onward, slot), "opened")
                self.assertEqual(self.asked[-1], (1, {"slot": way, "token": TOKEN}))
        finally:
            os.umask(previous)
        self.assertEqual(self.ways(), [f"{self.path(1)}.{way}" for way in range(4)])
        for way in (1, 2, 3):
            self.assertEqual(stat.S_IMODE(os.stat(f"{self.path(1)}.{way}").st_mode), 0o600)
        near, far = self.through(self.path(1) + ".2", 5)
        far.sendall(b"answer")
        far.shutdown(socket.SHUT_WR)
        self.assertEqual((near.recv(10), near.recv(10)), (b"answer", b""))

    def test_none_free(self):
        self.answering(1, b"opened\n")
        self.listen(self.path(1) + ".6")
        onward = self.begin()
        for slot in range(7):
            self.assertEqual(self.ask(onward, slot), "opened")
        self.assertEqual(self.ask(onward, 7), mailbox.BUSY)
        self.assertEqual(self.ask(onward, 3), "opened")
        self.assertEqual([asked["slot"] for _, asked in self.asked], [0, 1, 2, 3, 4, 5, 7, 3])

    def test_a_request_that_is_none(self):
        self.answering(1, b"opened\n")
        onward = self.begin()
        for slot, token in ((-1, TOKEN), (8, TOKEN), (True, TOKEN), ("0", TOKEN), (0, TOKEN + "&x=1"), (0, "a" * 19),
                            (0, "http://example.org/a/page"), (0, None)):
            with self.subTest(slot=slot, token=token):
                self.assertIsNone(self.ask(onward, slot, token))
        self.assertIsNone(onward.answer(b"open"))
        self.assertEqual((self.asked, self.ways()), ([], []))

    def test_the_answer_goes_back_as_it_came(self):
        self.answering(1, b"no browser there\n")
        onward = self.begin()
        self.assertEqual(self.ask(onward, 2), "no browser there")
        self.assertEqual(self.ways(), [])  # no window: its way is free again
        self.answers[1] = b"opened\n"
        self.assertEqual(self.ask(onward, 2), "opened")
        self.answers[1] = b"wait a little\n"
        self.assertEqual(self.ask(onward, 2), "wait a little")
        self.assertEqual(self.ways(), [self.path(1) + ".0"])  # a window was opened there

    def test_the_mailbox_gone_or_of_another(self):
        listening = self.answering(1, b"opened\n")
        onward = self.begin()
        self.assertEqual(self.ask(onward, 0), "opened")
        self.asked.clear()

        def nothing(why: str) -> None:
            with self.subTest(why):
                self.assertEqual([self.ask(onward, slot) for slot in (0, 1)], [None, None])
                self.assertEqual((self.asked, self.ways()), ([], [self.path(1) + ".0"]))

        with mock.patch.object(mailbox, "_peer", return_value=(os.getpid() + 1, os.getuid())):
            nothing("another process listens on it")
        with mock.patch.object(mailbox, "_peer", return_value=(os.getpid(), os.getuid() + 1)):
            nothing("another user does")
        self.over = True
        nothing("the session is over")
        self.over = False
        listening.shutdown(socket.SHUT_RDWR)
        listening.close()
        nothing("nobody listens on it")
        os.unlink(self.path(1))
        nothing("it is not there")

    def test_what_is_removed_at_the_end(self):
        self.answering(1, b"opened\n")
        for how in ("the new session ends", "the first one does"):
            with self.subTest(how):
                onward = self.begin()
                self.assertEqual([self.ask(onward, slot) for slot in (0, 1)], ["opened"] * 2)
                near, _ = self.through(self.path(1) + ".1", 1)
                onward.look()
                self.assertEqual(len(self.ways()), 2)
                if how == "the new session ends":
                    onward.end()
                    self.assertEqual(self.ask(onward, 2), mailbox.BUSY)  # it takes no more
                else:
                    self.over = True
                    onward.look()
                self.assertEqual(self.ways(), [])
                self.assertEqual(near.recv(10), b"")  # or its ssh would wait for it
                os.unlink(self.new / "1")

    def test_who_only_looks_whether_the_way_is_free(self):
        """It is not led on: ssh would say in the terminal that nobody serves a page there."""
        self.answering(1, b"opened\n")
        onward = self.begin()
        self.ask(onward, 0)
        with mock.patch.object(link, "relay") as relay:
            self.assertFalse(mailbox._abandoned(self.path(1) + ".0"))
            with socket.socket(socket.AF_UNIX) as line:
                line.settimeout(10)
                line.connect(self.path(1) + ".0")
                line.shutdown(socket.SHUT_WR)
                self.assertEqual(line.recv(1), b"")
        relay.assert_not_called()

    def test_several_mailboxes(self):
        """Of sessions that share a connection: the newest is another's, which ends, and nobody answers it any more."""
        for k in (1, 2):
            self.answering(k, b"opened\n")
            os.utime(self.path(k), (time.time() - 10 * k,) * 2)
        onward = self.begin()
        self.assertEqual(self.ask(onward, 0), "opened")
        self.assertEqual(self.ways(), [self.path(1) + ".0"])
        self.answers[1] = None
        self.assertEqual([self.ask(onward, slot) for slot in (0, 0, 1)], ["opened"] * 3)
        self.assertEqual([k for k, _ in self.asked], [1, 1, 2, 2, 1, 2])
        self.assertEqual(self.ways(), [self.path(2) + ".0", self.path(2) + ".1"])

    def test_the_helper_ends_with_its_ssh(self):
        """A process of its own, a child of this one, the sshd of its session: it leaves the helper and is killed."""
        self.answering(1, b"opened\n")
        environment = {key: value for key, value in os.environ.items() if key != "TMUX"}
        environment |= {"TMPDIR": str(self.new), "PYTHONPATH": str(Path(mailbox.__file__).parents[1])}
        process = subprocess.Popen([sys.executable, "-c", LEFT, str(self.folder)], env=environment, stdout=subprocess.PIPE)
        for undo in (process.stdout.close, process.wait, process.kill):
            self.addCleanup(undo)
        options = json.loads(process.stdout.readline())
        there, _, box = options[1].partition(":")
        self.assertEqual(options, link.ways(there, os.path.dirname(box)))
        self.assertRegex(os.path.basename(there), rf"^{mailbox.NAME.pattern}$")
        with socket.socket(socket.AF_UNIX) as line:
            line.settimeout(20)
            line.connect(box)
            line.sendall(json.dumps({"slot": 3, "token": TOKEN}).encode() + b"\n")
            self.assertEqual(line.recv(100), b"opened\n")
        self.assertEqual(self.asked, [(1, {"slot": 0, "token": TOKEN})])
        self.assertEqual(self.ways(), [self.path(1) + ".0"])
        process.kill()
        process.wait()
        until = time.monotonic() + 5
        while self.ways() or list(self.new.iterdir()):
            self.assertLess(time.monotonic(), until, "the helper left something")
            time.sleep(0.05)


class CommandTest(test_cli.ServeCase):
    """`vitrall FILE` typed in an SSH session, with a made-up answer of the mailbox."""

    SSH = test_cli.ViewTest.SSH
    view, fake_time = test_cli.ViewTest.view, test_cli.ViewTest.fake_time

    def setUp(self):
        super().setUp()
        self.folder = self.root / "files"
        self.folder.mkdir()
        shutil.copy(test_cli.DATA / "pdb" / "1L2Y.pdb", self.folder)
        self.window = mock.Mock(spec=mailbox.Window)
        self.window.session_ended.return_value = False
        self.answer = self.window
        for patch in (mock.patch.object(cli.browser, "find_browser", return_value=str(self.fake)),
                      mock.patch.object(cli.mailbox, "open_window", side_effect=lambda *asked: self.answer)):
            self.open_window = patch.start()
            self.addCleanup(patch.stop)

    def test_the_window_opened(self):
        lines = self.view("1L2Y.pdb", env=self.SSH)
        self.assertEqual(lines[1:], ["1L2Y (structure): 1L2Y.pdb",
                                     "opening a window on your computer, through this SSH session"])
        self.assertEqual(self.open_window.call_args.args, (self.servers[-1].RequestHandlerClass, self.tokens[-1]))
        self.window.close.assert_called_once_with()
        self.assertEqual(self.processes, [])

    def test_no_window(self):
        steps = ["to have the window open by itself on your own computer, once:",
                 "  1. there, not here, in the terminal where you type ssh, with vitrall installed: vitrall link",
                 "  2. open a new terminal there, and ssh here again",
                 "if you come through another computer, vitrall link goes on that one too, after yours"]
        for answer, last in (("", steps), ("no browser there", ["no window opened: no browser there"])):
            with self.subTest(answer=answer):
                self.answer = answer
                fake = self.fake_time({1: test_cli.open_and_close})  # a tab, through a tunnel opened by hand
                lines = self.view("1L2Y.pdb", env=self.SSH, nap=fake.sleep)
                self.assertTrue(lines[2].startswith("over SSH: ssh -N -L "), lines)
                self.assertEqual(lines[3:], last)
                self.assertEqual(set(fake.naps), {3600})

    def test_what_never_asks(self):
        for env in ({}, {"SLURM_JOB_ID": "1"}, {"PBS_JOBID": "1"}, {**self.SSH, "SLURM_JOB_ID": "1"}):
            with self.subTest(env=env):
                self.view("1L2Y.pdb", env=env)
        self.view("1L2Y.pdb", "--browser", str(self.fake), env=self.SSH)
        self.serve(env=self.SSH)
        self.open_window.assert_not_called()

    def test_it_ends_with_the_window(self):
        fake = self.fake_time({5: test_cli.open_and_close})
        lines = self.view("1L2Y.pdb", env=self.SSH, nap=fake.sleep)
        self.assertEqual(lines[-1], "the window was closed: vitrall ends (--stay keeps it running)")
        self.assertEqual(fake.naps, [1] * (5 + cli.WINDOW_SECONDS))
        self.window.close.assert_called_once_with()
        fake = self.fake_time({5: test_cli.open_and_close})
        lines = self.view("1L2Y.pdb", "--stay", env=self.SSH, nap=fake.sleep)
        self.assertEqual((lines[-1], len(fake.naps)), (cli.OPENING_THERE, 60))  # until Ctrl+C

    def test_a_window_that_is_late(self):
        fake = self.fake_time({}, naps=30)
        lines = self.view("1L2Y.pdb", env=self.SSH, nap=fake.sleep)
        self.assertEqual(lines[2], cli.OPENING_THERE)
        self.assertEqual(lines[3], "still waiting for the window: a browser can take a while to start, the first time "
                                   "above all. If none comes, use the tunnel")
        self.assertTrue(lines[4].startswith("over SSH: ssh -N -L "), lines)
        self.assertEqual(len(lines), 5)

    def test_it_ends_with_the_session(self):
        def leave(presence: Presence) -> None:
            self.window.session_ended.return_value = True

        for words in ((), ("--stay",)):
            with self.subTest(words=words):
                self.window.session_ended.return_value = False
                fake = self.fake_time({3: Presence.stream, 7: leave})
                lines = self.view("1L2Y.pdb", *words, env=self.SSH, nap=fake.sleep)
                self.assertEqual((lines[-1], fake.naps), (cli.OPENING_THERE, [1] * 7))
                self.assertEqual(list((self.state / "serve").iterdir()), [])
        self.assertEqual(self.window.close.call_count, 2)

    def test_the_commands(self):
        for name in ("link", "ssh"):
            self.assertIn(name, typed.COMMANDS)
        with mock.patch.object(cli.link, "main", return_value=3) as linked:
            self.assertEqual([cli.main(["link"]), cli.main(["link", "--remove"])], [3, 3])
        self.assertEqual([call.args for call in linked.call_args_list], [(False,), (True,)])
        with mock.patch.object(cli.link, "ssh", return_value=4) as ran:
            self.assertEqual(cli.main(["ssh", "--help", "-p", "22"]), 4)
        ran.assert_called_once_with(["--help", "-p", "22"])


if __name__ == "__main__":
    unittest.main()
