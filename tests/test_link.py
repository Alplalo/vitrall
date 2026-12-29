"""`vitrall link` and `vitrall ssh`, on the user's computer: the shell's startup file, ssh's arguments, and the helper
that answers the mailbox and relays the ways. No sshd here: the gate `ssh_link` has one."""
import contextlib
import io
import json
import os
import shutil
import signal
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

from vitrall import cli, link, mailbox, shortcut

TOKEN = "abcdefghij_KLMNOP-0123456789xyzw"
POSIX = unittest.skipUnless(os.name == "posix", "POSIX only")


class FolderCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def script(self, name: str, text: str) -> Path:
        """A shell script of that name in bin/, a folder to go first on PATH."""
        path = self.folder / "bin" / name
        path.parent.mkdir(exist_ok=True)
        path.write_text("#!/bin/sh\n" + text)
        path.chmod(0o755)
        return path

    def path(self) -> dict:
        return {"PATH": f"{self.folder / 'bin'}{os.pathsep}{os.environ.get('PATH', '')}"}


class SessionTest(unittest.TestCase):
    def test_sessions(self):
        for line in ("host", "me@host", "ssh://me@host:22", "-p 22 host", "-p22 host", "host -p 22", "-tt host", "-XC host",
                     "-tp 22 host", "-tp22 host", "-i key -J a,b -o User=me host", "-oUser=me host", "-l f host",
                     "-D 1080 -L 1:a:2 -R 3:b:4 host", "-F conf host -v", "-- host", "-- host -p 22", "host --",
                     "-M -S path host", "-4AaKkxYyvq host", "-iN host", "-b f -c n -e T -m s -w 1 -B x -E W -I V -P tag host"):
            with self.subTest(line=line):
                self.assertTrue(link.session(line.split()))

    def test_what_is_no_session(self):
        for line in ("", "-V", "-Q cipher", "-p 22", "host -p", "-p", "host ls", "host ls -l", "-p 22 host ls", "host -- ls",
                     "-- host ls", "host -p 22 ls", "host -- -p", "--", "-- -- host", "a b"):
            with self.subTest(line=line):
                self.assertFalse(link.session(line.split()))
        for letter in "fGnNOQsTVW":
            for line in (f"-{letter} host", f"-v{letter} host", f"host -{letter}", f"-tq{letter}p 22 host",
                         f"-p 22 -{letter} host", f"-{letter} x host"):
                with self.subTest(line=line):
                    self.assertFalse(link.session(line.split()))


@POSIX
class PlainTest(FolderCase):
    def plain(self, *said: str, code: int = 0) -> bool:
        lines = "".join(f"echo '{line}'\n" for line in ("host here", "port 22", *said))
        self.script("ssh", f"printf '%s\\n' \"$@\" > {self.folder}/asked\n{lines}exit {code}\n")
        with mock.patch.dict(os.environ, self.path()):
            return link.plain(["-p", "22", "here"])

    def test_what_the_configuration_says(self):
        for said in ((), ("remotecommand none",), ("sessiontype default",), ("exitonforwardfailure no",),
                     ("clearallforwardings no", "requesttty auto"), ("user exitonforwardfailure yes",)):
            with self.subTest(said=said):
                self.assertFalse(self.plain(*said))
        self.assertEqual((self.folder / "asked").read_text().split(), ["-G", "-p", "22", "here"])
        for said in ("remotecommand tmux attach", "sessiontype none", "sessiontype subsystem", "exitonforwardfailure yes",
                     "clearallforwardings yes", "RemoteCommand ls"):
            with self.subTest(said=said):
                self.assertTrue(self.plain(said))

    def test_an_ssh_that_does_not_say(self):
        self.assertTrue(self.plain(code=255))
        with mock.patch.dict(os.environ, {"PATH": str(self.folder / "nothing")}):
            self.assertTrue(link.plain(["here"]))


@POSIX
class SshTest(unittest.TestCase):
    """`vitrall ssh ARGS`, up to what it becomes."""

    SESSION = "10.0.0.1 1 10.0.0.2 22"

    def becomes(self, *args, terminal=(True, True), plain=False, helper=None, connection="",
                boxes=()) -> tuple[list[str], str]:
        """With connection, typed in an SSH session, which has those mailboxes."""
        class Became(Exception):
            pass

        err = io.StringIO()
        before = {each: signal.getsignal(each) for each in (signal.SIGPIPE, signal.SIGXFSZ)}
        try:
            with mock.patch.object(link.os, "isatty", side_effect=lambda fd: terminal[fd]), \
                    mock.patch.object(link, "plain", return_value=plain), \
                    mock.patch.object(link, "leave_helper", side_effect=helper, return_value=["-R", "box"]) as self.left, \
                    mock.patch.dict(os.environ, {"SSH_CONNECTION": connection}), \
                    mock.patch.object(mailbox, "mailboxes", return_value=list(boxes)), \
                    mock.patch.object(link.os, "execvp", side_effect=Became) as became, \
                    contextlib.redirect_stderr(err), self.assertRaises(Became):
                cli.main(["ssh", *args])
            self.assertEqual(signal.getsignal(signal.SIGPIPE), signal.SIG_DFL)  # as a shell starts it
        finally:
            for each, handler in before.items():
                signal.signal(each, handler)
        program, words = became.call_args.args
        self.assertEqual((program, words[0]), ("ssh", "ssh"))
        return words[1:], err.getvalue()

    def test_a_session_in_a_terminal_gains_the_mailbox(self):
        self.assertEqual(self.becomes("-p", "22", "host"), (["-R", "box", "-p", "22", "host"], ""))
        self.left.assert_called_once_with()

    def test_in_an_ssh_session(self):
        """With a mailbox, the new session gains one that leads to it; with none, ssh is the one typed, without a word."""
        box = mailbox.Mailbox("/tmp/.vitrall-ab", mock.Mock(spec=socket.socket), 1, 2)
        self.assertEqual(self.becomes("host", connection=self.SESSION, boxes=[box]), (["-R", "box", "host"], ""))
        self.left.assert_called_once_with([box])
        box.line.close.assert_called_once_with()  # ssh would not end while it is open
        self.assertEqual(self.becomes("host", connection=self.SESSION), (["host"], ""))
        self.left.assert_not_called()
        self.assertEqual(self.becomes("host", "ls", connection=self.SESSION, boxes=[box]), (["host", "ls"], ""))
        self.left.assert_not_called()

    def test_anything_else_is_ssh_as_it_was_typed(self):
        for args, more in ((["host", "ls", "--help"], {}), (["-N", "host"], {}), (["--help"], {}), ([], {}),
                           (["host"], {"terminal": (False, True)}), (["host"], {"terminal": (True, False)}),
                           (["host"], {"plain": True})):
            with self.subTest(args=args, more=more):
                self.assertEqual(self.becomes(*args, **more), (args, ""))

    def test_a_helper_that_cannot_be_made(self):
        words, said = self.becomes("host", helper=OSError(28, "No space left on device"))
        self.assertEqual(words, ["host"])
        self.assertEqual(said, "vitrall ssh: no windows from this session: No space left on device\n")

    def test_no_ssh(self):
        err = io.StringIO()
        with mock.patch.object(link.os, "execvp", side_effect=FileNotFoundError(2, "No such file or directory")), \
                mock.patch.object(link.signal, "signal"), contextlib.redirect_stderr(err):
            self.assertEqual(link.ssh(["-V"]), 127)
        self.assertEqual(err.getvalue(), "vitrall ssh: ssh: No such file or directory\n")

    def test_the_options(self):
        options = link.ways("/tmp/.vitrall-ab", "/t/f")
        self.assertEqual(options[:4], ["-R", "/tmp/.vitrall-ab:/t/f/box", "-L", "/t/f/0:/tmp/.vitrall-ab.0"])
        self.assertEqual(options[-2:], ["-L", "/t/f/7:/tmp/.vitrall-ab.7"])
        self.assertEqual(len(options), 2 + 2 * mailbox.SLOTS)


@POSIX
class LinkTest(FolderCase):
    """`vitrall link`, in a home of the test's own."""

    def setUp(self):
        super().setUp()
        self.startup = self.folder / ".bashrc"
        found = mock.patch.object(mailbox, "mailboxes", return_value=[])
        self.found = found.start()
        self.addCleanup(found.stop)

    def link(self, *words, code=0, **env) -> str:
        """What `vitrall link WORDS` says, on the stream its exit code asks for; the other stays empty."""
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {"HOME": str(self.folder), "SHELL": "/bin/bash", "SSH_CONNECTION": "", "ZDOTDIR": "",
                                          **env}), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(cli.main(["link", *words]), code, err.getvalue())
        self.assertEqual((err if code == 0 else out).getvalue(), "")
        return (out if code == 0 else err).getvalue()

    def test_written_and_removed_to_the_byte(self):
        for text in (b"", b"\n", b"a=1", b"a=1\n", b"a=1\n\n", b"# caf\xe9 \xff\r\nb=2", b"\\", link.BEGIN.encode() + b"\nlost its end\n"):
            with self.subTest(text=text):
                self.startup.write_bytes(text)
                self.assertIn(str(self.startup), self.link())
                once = self.startup.read_bytes()
                self.assertTrue(once.startswith(text + b"\n" + link.BEGIN.encode() + b"\n"))
                self.assertTrue(once.endswith(b"\n" + link.END.encode() + b"\n"))
                self.link()
                self.assertEqual(self.startup.read_bytes(), once)
                self.assertIn(str(self.startup), self.link("--remove"))
                self.assertEqual(self.startup.read_bytes(), text)
        self.assertEqual([p.name for p in self.folder.iterdir()], [".bashrc"])

    def test_no_startup_file(self):
        self.assertIn("nothing", self.link("--remove"))
        self.assertFalse(self.startup.exists())
        self.link()
        self.assertTrue(self.startup.read_bytes().startswith(link.BEGIN.encode()))
        self.link("--remove")
        self.assertFalse(self.startup.exists())

    def test_replaced_where_it_is(self):
        old = f"{link.BEGIN}\nfunction ssh {{ old; }}\n{link.END}\n"
        self.startup.write_text(f"a=1\n\n{old}b=2\n{old}c=3")
        self.link()
        text = self.startup.read_text()
        self.assertEqual(text, f"a=1\n\n{link.block().decode()}b=2\nc=3")
        self.link("--remove")
        self.assertEqual(self.startup.read_text(), "a=1\nb=2\nc=3")

    def test_what_was_written_after_it_keeps_its_line(self):
        self.startup.write_text("a=1")
        self.link()
        with self.startup.open("a") as file:
            file.write("b=2\n")
        self.link("--remove")
        self.assertEqual(self.startup.read_text(), "a=1\nb=2\n")

    def test_a_beginning_without_its_end_takes_nothing_with_it(self):
        text = f"{link.BEGIN}\nmine=1\n"
        self.startup.write_text(text)
        self.link()
        self.assertTrue(self.startup.read_text().startswith(text))
        self.link("--remove")
        self.assertEqual(self.startup.read_text(), text)

    def test_the_mode_and_a_symbolic_link(self):
        there = self.folder / "dotfiles" / "bashrc"
        there.parent.mkdir()
        there.write_text("a=1\n")
        there.chmod(0o640)
        self.startup.symlink_to(there)
        for words in ((), ("--remove",)):
            self.link(*words)
            self.assertTrue(self.startup.is_symlink())
            self.assertEqual(stat.S_IMODE(there.stat().st_mode), 0o640)
        self.assertEqual(there.read_text(), "a=1\n")
        self.assertEqual([p.name for p in there.parent.iterdir()], ["bashrc"])

    def test_zsh(self):
        zsh = self.folder / "zsh"
        zsh.mkdir()
        self.link(SHELL="/usr/bin/zsh")
        self.link(SHELL="/usr/bin/zsh", ZDOTDIR=str(zsh))
        for file in (self.folder / ".zshrc", zsh / ".zshrc"):
            self.assertEqual(file.read_bytes(), link.block())
        self.assertFalse(self.startup.exists())

    def test_refused(self):
        for env, words in (({"SHELL": "/usr/bin/fish"}, ("fish", "SHELL=bash")), ({"SHELL": ""}, ("not set",)),
                           ({"SSH_CONNECTION": "10.0.0.1 1 10.0.0.2 22"}, ("on your own computer",))):
            with self.subTest(env=env):
                said = self.link(code=1, **env)
                self.assertEqual(said.count("\n"), 1)
                for word in ("vitrall link: ", *words):
                    self.assertIn(word, said)
        with mock.patch.object(link.os, "name", "nt"):
            self.assertIn("WSL", link._startup_file(False))
        self.assertEqual(list(self.folder.iterdir()), [])
        self.link()
        self.link("--remove", SSH_CONNECTION="10.0.0.1 1 10.0.0.2 22")
        self.assertFalse(self.startup.exists())

    def test_in_an_ssh_session_that_has_its_windows(self):
        self.startup.write_text("a=1\n")
        self.found.return_value = [mailbox.Mailbox("/tmp/.vitrall-ab", mock.Mock(spec=socket.socket), 1, 2)]
        self.assertIn("ssh now opens on your own computer the windows", self.link(SSH_CONNECTION="10.0.0.1 1 10.0.0.2 22"))
        self.assertEqual(self.startup.read_bytes(), b"a=1\n\n" + link.block())
        self.found.return_value[0].line.close.assert_called_once_with()
        self.assertIn("ssh now opens here the windows", self.link())

    def test_a_folder_that_takes_no_file(self):
        self.assertIn("vitrall link: ", self.link(code=1, SHELL="zsh", ZDOTDIR=str(self.folder / "missing")))

    @unittest.skipUnless(shutil.which("bash"), "no bash")
    def test_the_function(self):
        """In bash, with an alias named ssh, from a folder whose modules would be taken for Python's, and which was in
        PYTHONPATH when `vitrall link` ran."""
        here = self.folder / "here"
        here.mkdir()
        for name in ("sys", "os", "signal", "json", "socket", "mailbox", "vitrall", "numpy", "encodings"):
            (here / f"{name}.py").write_text("raise SystemExit('imported from the folder the user is in')\n")
        self.script("ssh", "printf '<%s>' \"$@\"\nexit 7\n")
        self.startup.write_text("shopt -s expand_aliases\nalias ssh='ssh -X'")
        self.link()
        words = f". {self.startup}\nssh -o 'User=a  b' host \"it's\" ''\necho \" $?\"\n"
        for python in (sys.executable, "/nowhere/python"):
            with self.subTest(python=python):
                with mock.patch.object(link.sys, "executable", python):
                    self.link(PYTHONPATH=os.pathsep.join((str(here), os.environ.get("PYTHONPATH", ""))))
                self.assertNotIn(str(here), self.startup.read_text())
                done = subprocess.run(["bash", "--norc", "-c", words], cwd=here, capture_output=True, text=True, timeout=120,
                                      stdin=subprocess.DEVNULL, env={**os.environ, **self.path(), "PYTHONPATH": os.pathsep})
                self.assertEqual((done.stdout, done.stderr), ("<-X><-o><User=a  b><host><it's><> 7\n", ""))


@POSIX
@unittest.skipUnless(shutil.which("bash"), "no bash")
class WithoutVitrallTest(FolderCase):
    """The function, once the vitrall that wrote it is no longer what it was: there is always an ssh."""
    TYPED = "ssh -o 'User=a  b' host ''"

    def setUp(self):
        super().setUp()
        self.asked = self.folder / "asked"
        self.package = self.folder / "own" / "vitrall"
        self.package.mkdir(parents=True)
        for name in ("__init__", "link", "mailbox", "browser", "ports"):  # all that an ssh loads: cli.py is not there
            shutil.copy(Path(link.__file__).with_name(f"{name}.py"), self.package)
        self.ssh_ends("exit 7")

    def ssh_ends(self, how: str) -> None:
        self.script("ssh", f"printf '<%s>' \"$@\" >> '{self.asked}'\n{how}\n")

    def type(self, words: str = TYPED) -> tuple[int, str, str, str]:
        """Those words typed where the function is: the exit code, what is said on stdout and on stderr, and what every
        ssh that ran was given."""
        self.asked.write_text("")
        with mock.patch.object(link, "__file__", str(self.package / "link.py")):
            function = link.block().decode()
        done = subprocess.run(["bash", "--norc", "-c", f"{function}{words}\n"], capture_output=True, text=True, timeout=120,
                              stdin=subprocess.DEVNULL, env={**os.environ, **self.path(), "PYTHONDONTWRITEBYTECODE": "1"})
        return done.returncode, done.stdout, done.stderr, self.asked.read_text()

    GIVEN = "<-o><User=a  b><host><>"

    def raising(self, what: str) -> None:
        with (self.package / "link.py").open("a") as file:
            file.write(f"\n\ndef ssh(args):\n    args.clear()\n    raise {what}\n")

    def test_a_healthy_one_says_nothing(self):
        self.assertEqual(self.type(), (7, "", "", self.GIVEN))

    def test_a_broken_one_says_why_and_ssh_runs(self):
        module, package = self.package / "link.py", self.package / "__init__.py"
        for name, breaks, why in (
                ("no link.py", module.unlink, "ModuleNotFoundError: No module named 'vitrall.link'"),
                ("a syntax error", lambda: module.write_text("def ssh(:\n"), "SyntaxError: "),
                ("an older link.py", lambda: module.write_text(""), "ImportError: cannot import name 'ssh'"),
                ("ssh raises", lambda: self.raising("RuntimeError('two\\nlines')"), "RuntimeError: two lines\n"),
                ("the package raises", lambda: package.write_text("raise ValueError('half copied')\n"),
                 "ValueError: half copied\n")):
            with self.subTest(name=name):
                kept = {each: each.read_bytes() for each in (module, package)}
                breaks()
                code, out, err, given = self.type()
                self.assertEqual((code, out, given), (7, "", self.GIVEN))
                self.assertTrue(err.startswith(f"vitrall link: ssh runs without it: {why}"), err)
                self.assertEqual((err.count("\n"), err[-1:]), (1, "\n"))
                for each, text in kept.items():
                    each.write_bytes(text)

    def test_with_nowhere_to_say_it(self):
        self.raising("RuntimeError")
        self.assertEqual(self.type(f"{self.TYPED} 2>&-"), (7, "", "", self.GIVEN))

    def test_an_exit_is_not_caught(self):
        self.raising("SystemExit(3)")
        self.assertEqual(self.type(), (3, "", "", ""))

    def test_ssh_has_its_signals_as_a_shell_gives_them(self):
        self.ssh_ends("kill -PIPE $$\nexit 7")
        self.assertEqual(self.type()[0], 128 + signal.SIGPIPE)
        self.raising("RuntimeError")
        self.assertEqual(self.type()[0], 128 + signal.SIGPIPE)


class BoxTest(unittest.TestCase):
    PORTS = list(range(5000, 5000 + mailbox.SLOTS))

    def setUp(self):
        self.now = 1000.0
        self.launched = []
        for patch in (mock.patch.object(link.browser, "find_browser", return_value="/a/browser"),
                      mock.patch.object(link.browser, "profile_dir", return_value="/a/profile"),
                      mock.patch.object(link.browser, "extra_args", return_value=["--more"]),
                      mock.patch.object(link.browser, "launch", side_effect=self.launch),
                      mock.patch.object(link.time, "monotonic", side_effect=lambda: self.now)):
            patch.start()
            self.addCleanup(patch.stop)
        self.box = link.Box(self.PORTS)

    def launch(self, command):
        self.launched.append(command)
        return mock.Mock(spec=subprocess.Popen)

    def ask(self, request) -> str | None:
        return self.box.answer(json.dumps(request).encode())

    def test_a_window(self):
        for slot in (0, 3, 7):
            self.assertEqual(self.ask({"slot": slot, "token": TOKEN}), "opened")
            self.assertEqual(self.launched[-1], link.browser.open_command(
                "/a/browser", f"http://localhost:{5000 + slot}/#token={TOKEN}", "/a/profile", ["--more"]))
        for token in ("a" * 20, "a" * 100):
            self.assertEqual(self.ask({"token": token, "slot": 1}), "opened")

    def test_anything_else_does_nothing(self):
        good = {"slot": 0, "token": TOKEN}
        for asked in (*({**good, "slot": slot} for slot in (-1, 8, 99, True, False, 1.0, "1", None, [0])),
                      *({**good, "token": token} for token in ("a" * 19, "a" * 101, "", TOKEN + "&x=1", TOKEN + "\n",
                                                               TOKEN + " ", TOKEN + "é", "http://example.org/a/page", 7, None, [TOKEN])),
                      {**good, "url": "http://example.org/"}, {"slot": 0}, {"token": TOKEN}, {}, [0, TOKEN], TOKEN, 0, None):
            with self.subTest(asked=asked):
                self.assertIsNone(self.ask(asked))
        for asked in (b"", b"open", b"{", b"\xff\xfe", b"[" * 100_000, b'{"slot": 0, "token": "' + TOKEN.encode()):
            with self.subTest(asked=asked[:30]):
                self.assertIsNone(self.box.answer(asked))
        self.assertEqual(self.launched, [])

    def test_the_limit_of_windows(self):
        good = {"slot": 0, "token": TOKEN}
        for _ in range(10):
            self.assertEqual(self.ask(good), "opened")
            self.now += 1
        self.assertIn("10 windows", self.ask(good))
        self.now = 1059.9
        self.assertIn("10 windows", self.ask(good))
        self.assertEqual(len(self.launched), 10)
        self.now = 1060.0  # the first is a minute old
        self.assertEqual(self.ask(good), "opened")
        self.assertIn("10 windows", self.ask(good))

    def test_no_browser(self):
        good = {"slot": 0, "token": TOKEN}
        with mock.patch.object(link.browser, "find_browser", return_value=None):
            self.assertIn("no Chrome, Edge or Chromium", self.ask(good))
        with mock.patch.object(link.browser, "launch", side_effect=PermissionError(13, "Permission denied")):
            said = self.ask(good)
        self.assertIn("did not start", said)
        self.assertNotIn("\n", said)

    def said(self, *pieces: bytes) -> bytes:
        """What a connection to the mailbox gets, after those pieces, until it is closed."""
        ours, theirs = socket.socketpair()
        taking = threading.Thread(target=self.box.take, args=(theirs,))
        with ours:
            ours.settimeout(10)
            for piece in pieces:
                ours.sendall(piece)
            taking.start()
            if not pieces or not pieces[-1].endswith(b"\n"):
                ours.shutdown(socket.SHUT_WR)
            got = b""
            while more := ours.recv(1000):
                got += more
            taking.join(10)
            self.assertFalse(taking.is_alive())
        return got

    def test_a_connection_is_one_line(self):
        good = json.dumps({"slot": 2, "token": TOKEN}).encode()
        self.assertEqual(self.said(good[:9], good[9:], b"\n"), b"opened\n")
        self.assertEqual(len(self.launched), 1)
        for pieces in ((), (good,), (b"\n",), (b"hello\n",), (b" " * 1000 + good + b"\n",)):
            with self.subTest(pieces=pieces):
                self.assertEqual(self.said(*pieces), b"")
        self.assertEqual(len(self.launched), 1)

    def test_what_two_versions_share(self):
        """Two linked computers may have different versions: what one asks and the other answers is the same in all, byte for
        byte, and so are the names already written in people's files. This test is not to change."""
        asked = b'{"slot": 3, "token": "abcdefghij_KLMNOP-0123456789xyzw"}\n'
        self.assertEqual(self.said(asked), b"opened\n")
        ours, theirs = socket.socketpair()
        with ours, theirs:
            theirs.settimeout(10)
            theirs.sendall(b"opened\n")
            self.assertEqual(mailbox._ask(ours, 3, TOKEN), mailbox.OPENED)
            self.assertEqual(theirs.recv(1000), asked)
        self.assertEqual((mailbox.FOLDER, mailbox.PREFIX, mailbox.SLOTS), ("/tmp", ".vitrall-", 8))
        name = "/tmp/.vitrall-0123456789abcdef0123456789abcdef"
        self.assertTrue(mailbox.NAME.fullmatch(name.removeprefix("/tmp/")))
        self.assertEqual(mailbox.Mailbox(name, ours, 1, 2).way(7), f"{name}.7")
        self.assertIn("\n    from vitrall.link import ssh\n", link.RUN)
        self.assertEqual(shortcut.MODULE, ("-m", "vitrall.cli"))


@POSIX
class RelayTest(FolderCase):
    def setUp(self):
        super().setUp()
        self.way = str(self.folder / "0")
        with socket.create_server(("127.0.0.1", 0)) as listening:
            self.browser = socket.create_connection(listening.getsockname())
            self.near = listening.accept()[0]
        self.server = socket.socket(socket.AF_UNIX)
        for each in (self.browser, self.near, self.server):
            self.addCleanup(each.close)
        self.browser.settimeout(10)

    def start(self) -> socket.socket:
        """The relay running; the page's end of it."""
        self.server.bind(self.way)
        self.server.listen()
        self.relaying = threading.Thread(target=link.relay, args=(self.near, self.way), daemon=True)
        self.relaying.start()
        page = self.server.accept()[0]
        page.settimeout(10)
        self.addCleanup(page.close)
        return page

    def test_both_ways_then_shut_whole(self):
        page = self.start()
        self.browser.sendall(b"GET")
        self.assertEqual(page.recv(100), b"GET")
        body = os.urandom(3_000_000)
        sending = threading.Thread(target=lambda: (page.sendall(body), page.shutdown(socket.SHUT_WR)))
        sending.start()
        got = bytearray()
        while more := self.browser.recv(1 << 16):
            got += more
        sending.join(10)
        self.assertEqual(bytes(got), body)
        # The page has said all; the browser never closes its end, and nothing is left half open all the same.
        self.relaying.join(5)
        self.assertFalse(self.relaying.is_alive())
        self.assertEqual(page.recv(100), b"")

    def test_a_browser_that_goes_is_told_to_the_page(self):
        page = self.start()
        self.browser.sendall(b"GET")
        self.browser.shutdown(socket.SHUT_WR)
        self.assertEqual(page.recv(100), b"GET")
        self.assertEqual(page.recv(100), b"")
        page.sendall(b"answer")  # which may still be coming
        self.assertEqual(self.browser.recv(100), b"answer")
        page.close()
        self.assertEqual(self.browser.recv(100), b"")
        self.relaying.join(5)
        self.assertFalse(self.relaying.is_alive())

    def test_a_way_that_leads_nowhere(self):
        link.relay(self.near, self.way)
        self.assertEqual(self.browser.recv(100), b"")


HELPED = """\
import json, sys, time
from vitrall import link
link.browser.find_browser = lambda: sys.argv[1]
link.browser.profile_dir = lambda browser: "profile"
print(json.dumps(link.leave_helper()), flush=True)
time.sleep(60)
"""


@POSIX
class HelperTest(FolderCase):
    def test_beside_its_process_and_no_longer(self):
        browser = self.script("browser", f"echo \"$1\" > {self.folder}/part && mv {self.folder}/part {self.folder}/launched\n")
        environment = {**os.environ, "TMPDIR": str(self.folder), "PYTHONPATH": str(Path(link.__file__).parents[1])}
        process = subprocess.Popen([sys.executable, "-c", HELPED, str(browser)], env=environment, stdout=subprocess.PIPE)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        options = json.loads(process.stdout.readline())
        there, _, box = options[1].partition(":")
        self.assertRegex(there, r"^/tmp/\.vitrall-[0-9a-f]{32}$")
        folder = Path(box).parent
        self.assertEqual((folder.parent, stat.S_IMODE(folder.stat().st_mode)), (self.folder, 0o700))
        self.assertEqual(options, link.ways(there, str(folder)))

        with socket.socket(socket.AF_UNIX) as line:
            line.settimeout(20)
            line.connect(box)
            line.sendall(json.dumps({"slot": 5, "token": TOKEN}).encode() + b"\n")
            self.assertEqual(line.recv(100), b"opened\n")
        launched = self.folder / "launched"
        self.wait(launched.exists, 20)
        self.assertRegex(launched.read_text(), rf"^--app=http://localhost:[0-9]+/#token={TOKEN}\n$")
        port = int(launched.read_text().split(":")[2].split("/")[0])
        with socket.socket(socket.AF_UNIX) as page:  # as ssh listens on the way
            page.bind(str(folder / "5"))
            page.listen()
            page.settimeout(10)
            with socket.create_connection(("127.0.0.1", port), 10) as near:
                near.sendall(b"GET")
                far, _ = page.accept()
                with far:
                    self.assertEqual(far.recv(10), b"GET")

        process.kill()
        process.wait()
        self.wait(lambda: not folder.exists(), 3)

        def refused() -> bool:
            try:
                socket.create_connection(("127.0.0.1", port), 1).close()
            except OSError:
                return True
            return False
        self.wait(refused, 5)  # the helper removes its folder, and then ends

    def wait(self, what, seconds: float) -> None:
        until = time.monotonic() + seconds
        while not what():
            self.assertLess(time.monotonic(), until, "not in time")
            time.sleep(0.05)

    def test_the_ports_of_the_ways(self):
        """Each below those Windows sets aside, which WSL cannot lead here (ports.py)."""
        said, made, fork = self.folder / "ports", [], os.fork

        def helper(folder, listening, left_by, tell):  # in the process of its own
            try:
                said.write_text(json.dumps([each.getsockname() for each in listening[1:]]))
                os.write(tell, link.READY)
            finally:
                os._exit(0)

        with mock.patch.object(link, "_help", helper), mock.patch.object(tempfile, "tempdir", str(self.folder)), \
                mock.patch.object(link.os, "fork", side_effect=lambda: made.append(fork()) or made[0]):
            link.leave_helper()
        os.waitpid(made[0], 0)
        ways = json.loads(said.read_text())
        self.assertEqual({host for host, _ in ways}, {"127.0.0.1"})
        ports = [port for _, port in ways]
        self.assertEqual((len(ports), len(set(ports))), (mailbox.SLOTS, mailbox.SLOTS))
        self.assertGreaterEqual(min(ports), 32768)
        self.assertLess(max(ports), 49152)

    def test_a_folder_ssh_would_misread(self):
        for name in ("a:b", "50%", "$HOME", "x" * 120):  # the last, too long for a socket
            with self.subTest(name=name):
                odd = self.folder / name
                odd.mkdir()
                with mock.patch.object(tempfile, "tempdir", str(odd)), self.assertRaises(OSError):
                    link.leave_helper()
                self.assertEqual(list(odd.iterdir()), [])

    def test_a_helper_that_does_not_get_ready(self):
        """It fails once it is a process of its own: ssh gets no options, and nothing is left."""
        for patch, why in ((mock.patch.object(link.selectors, "DefaultSelector", side_effect=OSError(24, "Too many open files")),
                            "the helper did not start: Too many open files"),
                           (mock.patch.object(link.os, "setsid", side_effect=SystemExit), "the helper ended as it started")):
            with self.subTest(why=why):
                made = []
                fork = os.fork
                with patch, mock.patch.object(tempfile, "tempdir", str(self.folder)), \
                        mock.patch.object(link.os, "fork", side_effect=lambda: made.append(fork()) or made[0]), \
                        self.assertRaises(OSError) as raised:
                    link.leave_helper()
                self.assertEqual(str(raised.exception), why)
                self.assertEqual(list(self.folder.iterdir()), [])
                with self.assertRaises(ChildProcessError):  # it was waited for
                    os.waitpid(made[0], os.WNOHANG)


if __name__ == "__main__":
    unittest.main()
