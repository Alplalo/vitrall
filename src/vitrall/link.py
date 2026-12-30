"""The user's computer's end of `vitrall link`: from then on, `vitrall FILE` typed in an SSH session has its window here.

`vitrall link` gives the shell a function `ssh` that runs `ssh` below, which becomes the same ssh. When it is a session
typed in a terminal, it gains a mailbox (mailbox.py, the other end): a socket on the other computer that leads back here,
and eight ways from ports of this computer to sockets there, where `vitrall FILE` serves its page. A helper, left beside
ssh and ending with it, answers the mailbox: it opens the browser on the port of a way.

In an SSH session that has a mailbox, `ssh` does the same for the session it begins, but no browser is opened there: the
helper has that mailbox open the window (Onward), on a way of it that it leads to the new session's. In one that has none,
`ssh` is the ssh typed: nobody would see a window opened there.

The other computer is not trusted: all it can say is which way, and a token. It never names an address, a command or a
file. POSIX only."""
from __future__ import annotations

import json
import os
import re
import secrets
import selectors
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from . import browser, mailbox
from .mailbox import OPENED, SLOTS, Mailbox
from .ports import on_port

# --- vitrall link: the shell's startup file --------------------------------------------------------------------------

BEGIN = "# >>> vitrall link >>>"
END = "# <<< vitrall link <<<"
_BEGIN, _END = re.escape(BEGIN.encode()), re.escape(END.encode())
# Whole lines, from a beginning to the first end after it: a beginning that lost its end is no block.
BLOCK = re.compile(rb"^" + _BEGIN + rb"\n(?:(?!" + _BEGIN + rb"\n).*\n)*?" + _END + rb"(?:\n|\Z)", re.MULTILINE)


def _own_folder() -> list[str]:
    """Where the function's Python is to look first: the folder vitrall is imported from, unless it is installed among
    the packages. Nothing of PYTHONPATH: any of its folders may be the one the user is in when they type ssh."""
    own = str(Path(__file__).resolve().parents[1])
    return [own] if os.path.basename(own) not in ("site-packages", "dist-packages") else []


# What the function runs by Python, after a line `own = [...]`, _own_folder's. `-c` puts the folder the user is in first
# among those Python imports from, as "": it is taken out before anything is imported. Whatever is wrong with vitrall,
# uninstalled, older or broken, ssh runs: a line says why it does without it, on stderr if there is one. The signals are
# ignored by Python, and so would be by what it becomes.
RUN = r'''import sys
sys.path[:] = [each for each in sys.path if each]
import os, signal
try:
    sys.path[:0] = own
    from vitrall.link import ssh
    sys.exit(ssh(sys.argv[1:]))
except Exception as why:
    try:
        said = " ".join(f"{type(why).__name__}: {why}".splitlines())
        os.write(2, f"vitrall link: ssh runs without it: {said}\n".encode(errors="replace"))
    except Exception:
        pass
    for ignored in (signal.SIGPIPE, signal.SIGXFSZ):
        signal.signal(ignored, signal.SIG_DFL)
    os.execvp("ssh", ["ssh", *sys.argv[1:]])
'''


def block() -> bytes:
    """The lines that make the function. `function ssh`, as `ssh ()` would be broken by an alias named ssh. `-E`: no
    PYTHONPATH."""
    python = shlex.quote(sys.executable)
    run = shlex.quote(f"own = {_own_folder()!r}\n{RUN}")
    lines = [BEGIN,
             "# ssh typed in a terminal, with a way back for the windows of `vitrall FILE`. To undo: vitrall link --remove",
             "function ssh {",
             f"    if [ -x {python} ]; then",
             f"        {python} -E -c {run} \"$@\"",
             "    else",
             "        command ssh \"$@\"",
             "    fi",
             "}",
             END]
    return os.fsencode("\n".join(lines) + "\n")


def with_block(text: bytes | None, new: bytes) -> bytes:
    """The startup file's text with that block: in the place of the one it has, else at its end, after a newline of the
    block's own, which without_block takes away. None is a file that does not exist: the block alone."""
    if text is None:
        return new
    found = BLOCK.search(text)
    if found is None:
        return text + b"\n" + new
    return text[:found.start()] + new + BLOCK.sub(b"", text[found.end():])


def without_block(text: bytes) -> bytes:
    """The startup file's text as it was without the block, to the byte; what was written after it stays, on a line of
    its own."""
    while (found := BLOCK.search(text)) is not None:
        before, after = text[:found.start()], text[found.end():]
        first = before.removesuffix(b"\n")
        joined = after and first and not first.endswith(b"\n")
        text = (before if joined else first) + after
    return text


def _replace(path: str, text: bytes) -> None:
    """Write a file whole, in the place of the one there, with its mode."""
    try:
        mode = stat.S_IMODE(os.stat(path).st_mode)
    except FileNotFoundError:
        mode = 0o644
    fd, temporary = tempfile.mkstemp(prefix=".vitrall-link-", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(text)
            file.flush()
            os.fsync(file.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    except BaseException:
        os.unlink(temporary)
        raise


def _own_mailboxes() -> list[Mailbox]:
    """The mailboxes of the SSH session this is typed in, their connections closed."""
    boxes = mailbox.mailboxes()
    for box in boxes:
        box.line.close()
    return boxes


def _startup_file(remove: bool) -> Path | str:
    """The startup file of the user's shell, or why there is none to write in, and what to do."""
    if os.name != "posix":
        return "not on Windows itself: run it in WSL, in the terminal where you type ssh"
    if os.environ.get("SSH_CONNECTION") and not remove and not _own_mailboxes():
        return ("not here: this SSH session has no way back for windows. Run vitrall link on your own computer, in the "
                "terminal where you type ssh, then open a new terminal there and ssh here again. Here it is only needed to "
                "go on to another computer with ssh")
    shell = os.path.basename(os.environ.get("SHELL") or "")
    if shell == "bash":
        return Path.home() / ".bashrc"
    if shell == "zsh":
        return Path(os.environ.get("ZDOTDIR") or Path.home()) / ".zshrc"
    return (f"for bash and zsh only, and your shell ($SHELL) is {shell or 'not set'}: if you type ssh in one of them, "
            f"run SHELL=bash vitrall link, or SHELL=zsh")


def main(remove: bool = False) -> int:
    """`vitrall link [--remove]`: put the function in the shell's startup file, or take it out."""
    from . import page  # here alone: an ssh typed does without it

    if not remove and page.passing("vitrall link"):
        return 1
    file = _startup_file(remove)
    if isinstance(file, str):
        print(f"vitrall link: {file}", file=sys.stderr)
        return 1
    there = os.path.realpath(file)  # the file itself, when the startup file is a symbolic link
    try:
        try:
            with open(there, "rb") as opened:
                text = opened.read()
        except FileNotFoundError:
            text = None
        if not remove:
            _replace(there, with_block(text, block()))
            where = "on your own computer" if os.environ.get("SSH_CONNECTION") else "here"
            print(f"{file}: ssh now opens {where} the windows of `vitrall FILE` typed in its sessions.\n"
                  f"Open a new terminal, then type ssh as always (vitrall link --remove undoes this)")
            return 0
        if text is None or BLOCK.search(text) is None:
            print(f"{file}: nothing of vitrall link there")
            return 0
        left = without_block(text)
        if not left and text.startswith(BEGIN.encode()):  # with_block made the file, and nobody wrote in it since
            os.unlink(there)
        else:
            _replace(there, left)
        print(f"{file}: as it was before vitrall link; the terminals open now keep it until they are closed")
        return 0
    except OSError as e:
        print(f"vitrall link: {file}: {e.strerror or e}", file=sys.stderr)
        return 1


# --- vitrall ssh: the arguments --------------------------------------------------------------------------------------

VALUED = frozenset("BbcDEeFIiJLlmOoPpQRSWw")  # ssh's options that take a value, in their word or in the next
OTHERWISE = frozenset("fGnNOQsTVW")  # with one of these it is no session typed in, or no session at all


def session(args: list[str]) -> bool:
    """Whether ssh, given those arguments, opens a shell to type in: a destination, options before or after it, and no
    command. They are read as ssh reads them: `-tp 22` is -t and -p 22, and `--` ends the options, but those after the
    destination."""
    destinations, options, k = 0, True, 0
    while k < len(args):
        word, k = args[k], k + 1
        if options and word == "--":
            options = False
            continue
        if not options or len(word) < 2 or word[0] != "-":
            destinations, options = destinations + 1, True
            if destinations > 1:  # a command
                return False
            continue
        for at, letter in enumerate(word[1:], 2):
            if letter in OTHERWISE:
                return False
            if letter in VALUED:
                if at == len(word):  # its value is the next word
                    if k == len(args):
                        return False
                    k += 1
                break
    return destinations == 1


def plain(args: list[str]) -> bool:
    """Whether ssh must run as it is: its configuration, which ssh itself is asked for (-G), says a command, another
    type of session, no forwardings, or to end when one of them fails; or it cannot be asked."""
    try:
        done = subprocess.run(["ssh", "-G", *args], stdin=subprocess.DEVNULL, capture_output=True)
    except (OSError, ValueError):
        return True
    if done.returncode != 0:
        return True
    said = {}
    for line in done.stdout.decode("utf-8", "replace").split("\n"):
        key, _, value = line.partition(" ")
        said[key.lower()] = value.strip()
    return (said.get("remotecommand", "none") != "none" or said.get("sessiontype", "default") != "default"
            or said.get("exitonforwardfailure") == "yes" or said.get("clearallforwardings") == "yes")


def ways(name: str, folder: str) -> list[str]:
    """The options that give ssh the mailbox `name` there, leading to folder/box here, and the ways from folder/N here
    to name.N there."""
    options = ["-R", f"{name}:{folder}/box"]
    for slot in range(SLOTS):
        options += ["-L", f"{folder}/{slot}:{name}.{slot}"]
    return options


def ssh(args: list[str]) -> int:
    """`vitrall ssh ARGS`: become ssh with ARGS, and before them, in a session typed in a terminal, the mailbox's
    options, but in an SSH session that has no mailbox itself. Returns only when there is no ssh."""
    if os.name != "posix":
        print("vitrall ssh: not on Windows itself: type ssh, or run it in WSL", file=sys.stderr)
        return 1
    added = []
    if session(args) and os.isatty(0) and os.isatty(1) and not plain(args):
        try:
            if not os.environ.get("SSH_CONNECTION"):
                added = leave_helper()
            elif boxes := _own_mailboxes():
                added = leave_helper(boxes)
        except OSError as e:
            print(f"vitrall ssh: no windows from this session: {e.strerror or e}", file=sys.stderr, flush=True)
    for ignored in (signal.SIGPIPE, signal.SIGXFSZ):  # by Python, and so by what it becomes
        signal.signal(ignored, signal.SIG_DFL)
    try:
        os.execvp("ssh", ["ssh", *added, *args])
    except OSError as e:
        print(f"vitrall ssh: ssh: {e.strerror or e}", file=sys.stderr)
        return 127


# --- the helper ------------------------------------------------------------------------------------------------------

TOKEN = re.compile(r"[A-Za-z0-9_-]{20,100}")
MAX_ASKED = 1000  # bytes of a request to the mailbox
ASK_SECONDS = 60  # a connection to the mailbox that asks nothing for this long is closed: ssh would wait for it
MOST, PER_SECONDS = 10, 60  # no more windows than MOST in PER_SECONDS
WATCH_SECONDS = 0.5  # how often the helper looks whether ssh is still there
READY = b"ready"  # the helper's word to the process that leaves it
NO_BROWSER = "no Chrome, Edge or Chromium found on your computer"
TOO_MANY = f"{MOST} windows were opened on your computer in the last {PER_SECONDS} s: wait a little"


class Box:
    """What answers the mailbox: ports are the ways' own here, in order. Thread-safe."""

    def __init__(self, ports: list[int]):
        self.ports = ports
        self._lock = threading.Lock()
        self._opened: list[float] = []  # when each of the last windows was
        self._browsers: list[subprocess.Popen] = []  # those running, so that one that ended is waited for

    def answer(self, asked: bytes) -> str | None:
        """Open the window a line asks for, {"slot": N, "token": TEXT}, and say so, or why not; None, and nothing done,
        for anything else."""
        try:
            request = json.loads(asked)
        except (ValueError, RecursionError):
            return None
        if type(request) is not dict or set(request) != {"slot", "token"} or type(request["token"]) is not str:
            return None
        slot, token = request["slot"], request["token"]
        if type(slot) is not int or not 0 <= slot < SLOTS or not TOKEN.fullmatch(token):
            return None
        return self._open(slot, token) or None

    def _open(self, slot: int, token: str) -> str:
        """Open a window on the page of that way, and say so, or why not; "" to say nothing."""
        address = f"http://localhost:{self.ports[slot]}/#token={token}"
        with self._lock:
            now = time.monotonic()
            self._opened = [when for when in self._opened if now - when < PER_SECONDS]
            if len(self._opened) >= MOST:
                return TOO_MANY
            found = browser.find_browser()
            if found is None:
                return NO_BROWSER
            self._browsers = [each for each in self._browsers if each.poll() is None]
            try:
                self._browsers.append(browser.launch(browser.open_command(
                    found, address, browser.profile_dir(found), browser.extra_args())))
            except (OSError, ValueError, subprocess.SubprocessError) as e:
                return f"the browser of your computer did not start: {type(e).__name__}"
            self._opened.append(now)
            return OPENED

    def take(self, line: socket.socket) -> None:
        """One connection to the mailbox: a line, its answer when it has one, and it is closed."""
        with line:
            try:
                line.settimeout(ASK_SECONDS)
                asked = b""
                while b"\n" not in asked and len(asked) <= MAX_ASKED:
                    got = line.recv(MAX_ASKED)
                    if not got:
                        return
                    asked += got
                asked, end, _ = asked.partition(b"\n")
                answer = self.answer(asked) if end and len(asked) <= MAX_ASKED else None
                if answer is not None:
                    line.sendall(answer.encode() + b"\n")
            except OSError:  # it went away, or said nothing in time
                pass
            finally:
                _shut(line)


def _shut(*lines: socket.socket) -> None:
    """Shut sockets down whole, both ways: whoever waits on one, here or at its other end, is told."""
    for line in lines:
        try:
            line.shutdown(socket.SHUT_RDWR)
        except OSError:  # not connected any more
            pass


def relay(near: socket.socket, way: str) -> None:
    """Carry a browser's connection, or what brings it from the computer before, to the socket at way, both ways, until
    the other end has said all: then both are shut down whole, whatever the browser does. ssh does not end while a
    connection it carries is half open, and under WSL a browser's never closes."""
    with near, socket.socket(socket.AF_UNIX) as far:
        try:
            if near.family != socket.AF_UNIX:
                near.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)  # sent as it comes
            far.connect(way)
        except OSError:
            return

        def ask() -> None:
            try:
                while data := near.recv(1 << 16):
                    far.sendall(data)
                far.shutdown(socket.SHUT_WR)  # the browser has said all; the answer may still be coming
            except OSError:
                _shut(near, far)

        asking = threading.Thread(target=ask, daemon=True)
        asking.start()
        try:
            while data := far.recv(1 << 16):
                near.sendall(data)
        except OSError:
            pass
        _shut(near, far)
        asking.join()


class Led:
    """A way of a mailbox of the session `ssh` was typed in, taken: what connects there is carried to the socket at `to`,
    which leads to the session begun, until end(). The loop of the selector ready takes the connections."""

    def __init__(self, box: Mailbox, slot: int, to: str, ready: selectors.BaseSelector):
        self.box, self.slot, self.to = box, slot, to
        self._ready = ready
        self._lock = threading.Lock()
        self._ended = False
        self._lines: set[socket.socket] = set()
        self._listening = mailbox.listen_at(box.way(slot))
        self._listening.setblocking(False)
        ready.register(self._listening, selectors.EVENT_READ, (self.carry, ()))

    def carry(self, line: socket.socket) -> None:
        """One connection. One that ends without a word leads nowhere: it is a vitrall that looks whether the way is
        free, and ssh would complain in the terminal that nobody serves a page at the other end."""
        with line:
            self._lines.add(line)
            try:
                if not self._ended and line.recv(1, socket.MSG_PEEK):
                    relay(line, self.to)
            except OSError:  # it went away
                pass
            finally:
                self._lines.discard(line)

    def end(self) -> None:
        """No more connections, nor those in progress; the socket is removed."""
        with self._lock:
            if self._ended:
                return
            self._ended = True
            mailbox.remove(self.box.way(self.slot))
            self._ready.unregister(self._listening)
            self._listening.close()
            _shut(*list(self._lines))


class Onward(Box):
    """What answers the mailbox of a session begun from another SSH session: it opens no browser, but has a mailbox of
    that other session, one of boxes, open the window on a way of its own, which leads to folder/N, the new session's way
    N. The mailboxes are those found as `ssh` was typed: none is looked for later. Thread-safe."""

    def __init__(self, boxes: list[Mailbox], folder: str, ready: selectors.BaseSelector):
        super().__init__([])
        self.boxes, self.folder, self._ready = boxes, folder, ready
        self._asking = threading.Lock()  # one request at a time, as at home
        self._led: dict[int, Led] = {}  # by the new session's way
        self._over = False

    def _open(self, slot: int, token: str) -> str:
        with self._asking:
            led, boxes = self._led.get(slot), self.boxes
            if led is not None:
                said = mailbox.ask(led.box, led.slot, token)
                boxes = [each for each in boxes if each.path != led.box.path]
                if said or not boxes:
                    return said
                led.end()  # whoever answered that mailbox is gone: another session, on the connection of this one
            there = [box for box in map(mailbox.reach, boxes) if box is not None]
            opened = mailbox.open_on(there, lambda box, way: self._lead(box, way, slot), token)
            if isinstance(opened, str):
                self._led.pop(slot, None)
                return opened
            return OPENED

    def _lead(self, box: Mailbox, way: int, slot: int) -> Led:
        """That way of box, taken for the new session's way slot. OSError when it cannot be had."""
        with self._lock:
            if self._over:
                raise OSError("the session has ended")
            led = self._led[slot] = Led(box, way, f"{self.folder}/{slot}", self._ready)
            return led

    def look(self) -> None:
        """End the ways of a session that is over, and what goes through them, which would keep its ssh from ending."""
        for slot, led in list(self._led.items()):
            if mailbox.session_over(led.box.sshd, led.box.first):
                led.end()
                self._led.pop(slot, None)

    def end(self) -> None:
        """End every way taken, and take no more."""
        with self._lock:
            self._over = True
            for led in list(self._led.values()):
                led.end()


def _way(port: int) -> socket.socket:
    """This computer's end of a way: a socket that holds that port of 127.0.0.1."""
    way = socket.socket()
    try:
        way.bind(("127.0.0.1", port))
    except BaseException:
        way.close()
        raise
    return way


def leave_helper(boxes: list[Mailbox] | None = None) -> list[str]:
    """Leave the helper beside this process, which is about to become ssh, and give the options that lead ssh to it.
    What it listens on is ready before ssh starts, and the helper itself has said so. With boxes, the mailboxes of the
    SSH session this is typed in, one of them opens the windows: no port is needed here. OSError, and nothing left,
    when it cannot be made."""
    folder = tempfile.mkdtemp(prefix="vitrall-ssh-")
    listening: list[socket.socket] = []
    pipe: list[int] = []  # what the helper says of its start: the end to read, and the helper's
    try:
        if set(folder) & set(":%$\\"):  # ssh would read them as its own
            raise OSError(f"the temporary folder {folder} has a character that ssh does not take in a path")
        listening.append(socket.socket(socket.AF_UNIX))
        listening[0].bind(f"{folder}/box")
        for _ in range(0 if boxes else SLOTS):
            listening.append(on_port(_way))
        for each in listening:
            each.listen(128)
            each.setblocking(False)
        pipe += os.pipe()
        left_by = os.getpid()
        child = os.fork()
        if child == 0:
            _help(folder, listening, left_by, pipe[1], *([boxes] if boxes else []))  # never returns
        os.close(pipe.pop())  # the helper's alone now: should it end without a word, the read ends too
        said = os.read(pipe[0], 1000)
        if said != READY:
            os.waitpid(child, 0)
            raise OSError(said.decode("utf-8", "replace") or "the helper ended as it started")
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    finally:
        for each in listening:
            each.close()
        for end in pipe:
            os.close(end)
    return ways(f"{mailbox.FOLDER}/{mailbox.PREFIX}{secrets.token_hex(16)}", folder)


def take_lines(ready: selectors.BaseSelector, seconds: float) -> None:
    """Take the connections of the next seconds, or of the first moment there is one, each in a thread of its own."""
    for key, _ in ready.select(seconds):
        try:
            line, _ = key.fileobj.accept()
            line.setblocking(True)
            take, more = key.data
            threading.Thread(target=take, args=(line, *more), daemon=True).start()
        except (OSError, RuntimeError):  # it went away already; or too many at once, some end soon
            time.sleep(0.05)


def _help(folder: str, listening: list[socket.socket], left_by: int, tell: int,
          boxes: list[Mailbox] | None = None) -> None:
    """The helper, a process of its own: it says on the pipe `tell` that it is READY, or why it cannot be, then answers
    the mailbox and relays the ways while the process that left it is there, removes its folder, and the ways it took
    of boxes, and ends."""
    onward = None
    try:
        try:
            os.setsid()  # Ctrl+C is ssh's
            null = os.open(os.devnull, os.O_RDWR)
            for stream in range(3):
                os.dup2(null, stream)
            box, *ports = listening
            ready = selectors.DefaultSelector()
            if boxes:
                onward = Onward(boxes, folder, ready)
            answering = onward or Box([each.getsockname()[1] for each in ports])
            ready.register(box, selectors.EVENT_READ, (answering.take, ()))
            for slot, each in enumerate(ports):
                ready.register(each, selectors.EVENT_READ, (relay, (f"{folder}/{slot}",)))
        except Exception as e:
            os.write(tell, f"the helper did not start: {getattr(e, 'strerror', None) or e}".encode())
            return  # to the end of the process, below
        os.write(tell, READY)
        os.close(tell)
        while os.getppid() == left_by:
            take_lines(ready, WATCH_SECONDS)
            if onward is not None:
                onward.look()
    finally:
        try:
            if onward is not None:
                onward.end()
            shutil.rmtree(folder, ignore_errors=True)
        finally:
            os._exit(0)
