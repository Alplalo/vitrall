"""The cluster's end of `vitrall link`: `vitrall FILE`, typed in an SSH session, has its window opened on the computer the
session comes from.

`vitrall ssh` (link.py, on that computer) gives the session a mailbox: a Unix socket /tmp/.vitrall-HEX that sshd listens
on, which leads back to the computer, and SLOTS ways the other way round, from the computer to the sockets
/tmp/.vitrall-HEX.0, .1... beside it, where nobody listens until a page is served on one. Several sessions, of several
people even, may share one account: the kernel says which process listens on a mailbox (SO_PEERCRED), the sshd of its
connection, and only an ancestor of this process is this session's.

From that session another may be begun: `vitrall ssh` there takes a way here for each window of the new one, as
`vitrall FILE` does for its page (open_on), and leads it on.

Linux only: anywhere else there is no mailbox. What both ends share is here, and link.py imports it."""
from __future__ import annotations

import errno
import json
import os
import re
import socket
import stat
import struct
import subprocess
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from typing import Callable, NamedTuple, TypeVar

# The four below are the same in every version, as is what _ask sends: the two computers may have different ones (link.md).
FOLDER = "/tmp"
PREFIX = ".vitrall-"  # then 32 hexadecimal digits; a way's socket adds its number, .0 to .7
SLOTS = 8  # the ways of a mailbox: the windows a session can have open at once
OPENED = "opened"  # what the mailbox answers once it has launched the browser

NAME = re.compile(re.escape(PREFIX) + r"[0-9a-f]{32}")
CONNECT_SECONDS = 2
ANSWER_SECONDS = 20  # a browser is launched within that, from WSL too
OLD_SECONDS = 60  # a mailbox where nobody listens is removed once this old: a newer one may be sshd's, not listening yet
MAX_ANSWER = 1000  # bytes
BUSY = f"the {SLOTS} windows this SSH session can have are open: close one"
SILENT = f"your computer did not answer in {ANSWER_SECONDS} s through this SSH session"


class Mailbox(NamedTuple):
    """A mailbox of this session: its path, a connection to it (line), the sshd that listens on it, and the ancestor
    of this process just below that sshd: the session is over once it is gone."""
    path: str
    line: socket.socket
    sshd: int
    first: int

    def way(self, slot: int) -> str:
        """Where the socket of that way is, or goes."""
        return f"{self.path}.{slot}"


Listening = TypeVar("Listening")  # what listens on a way, until its end(): a page, or what leads on to another way


def _parent(pid: int) -> int:
    """The parent of a process; 0 when it has none, or cannot be read."""
    try:
        with open(f"/proc/{pid}/stat", "rb") as file:
            return int(file.read().rpartition(b")")[2].split()[1])  # after the program's name, whatever that holds
    except (OSError, ValueError, IndexError):
        return 0


def _tmux_client() -> int:
    """The process of the tmux client that shows this pane; 0 when none does."""
    try:
        said = subprocess.run(["tmux", "display-message", "-p", "#{client_pid}"], stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=5).stdout
        return int(said)
    except (OSError, ValueError, subprocess.SubprocessError):
        return 0


def _ancestors() -> list[int]:
    """This process, then its ancestors, in order. In tmux, whose panes are children of its server, those of the client
    that shows this one, itself the first of them."""
    up = [os.getpid()]
    pid = _tmux_client() if os.environ.get("TMUX") else _parent(up[0])
    while pid > 0 and pid not in up:
        up.append(pid)
        pid = _parent(pid)
    return up


def _peer(line: socket.socket) -> tuple[int, int]:
    """The process that listens at the other end of a Unix socket, and its user, as the kernel says."""
    pid, uid, _ = struct.unpack("iII", line.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("iII")))
    return pid, uid


def _own_socket(path: str) -> os.stat_result | None:
    """What is at path, when it is a socket of this user's; None otherwise."""
    try:
        found = os.lstat(path)
    except OSError:
        return None
    return found if stat.S_ISSOCK(found.st_mode) and found.st_uid == os.getuid() else None


def _connect(path: str) -> socket.socket:
    """A connection to the Unix socket at path: ConnectionRefusedError when nobody listens there."""
    line = socket.socket(socket.AF_UNIX)
    try:
        line.settimeout(CONNECT_SECONDS)
        line.connect(path)
    except BaseException:
        line.close()
        raise
    return line


def _bind(line: socket.socket, path: str) -> None:
    """Give a socket its path, the user's alone."""
    line.bind(path)
    os.chmod(path, 0o600)  # before it listens: nobody has connected yet


def listen_at(path: str) -> socket.socket:
    """A Unix socket that listens at path, the user's alone."""
    line = socket.socket(socket.AF_UNIX)
    try:
        _bind(line, path)
        line.listen(128)
    except BaseException:
        line.close()
        raise
    return line


def remove(path: str) -> None:
    """Remove a socket, if it is still there."""
    try:
        os.unlink(path)
    except OSError:  # gone already
        pass


def mailboxes() -> list[Mailbox]:
    """The mailboxes of this session, the newest first, each with its connection open: the caller closes it. Several when
    sessions share a connection (ControlMaster). One nobody listens on any more is removed, with its ways'."""
    if sys.platform != "linux":
        return []
    try:
        names = [name for name in os.listdir(FOLDER) if NAME.fullmatch(name)]
    except OSError:
        return []
    found = []
    mine, up = os.getuid(), _ancestors() if names else []
    for path in (os.path.join(FOLDER, name) for name in names):
        there = _own_socket(path)
        if there is None:
            continue
        try:
            line = _connect(path)
        except ConnectionRefusedError:
            if time.time() - there.st_mtime > OLD_SECONDS:
                for each in (path, *(f"{path}.{slot}" for slot in range(SLOTS))):
                    remove(each)
            continue
        except OSError:
            continue
        pid, uid = _peer(line)
        if uid == mine and pid in up[1:]:
            found.append((there.st_mtime, Mailbox(path, line, pid, up[up.index(pid) - 1])))
        else:
            line.close()
    return [box for _, box in sorted(found, key=lambda each: each[0], reverse=True)]


def session_over(sshd: int, first: int) -> bool:
    """Whether an SSH session is over: its first process is gone, or no longer its sshd's."""
    return _parent(first) != sshd


def reach(box: Mailbox) -> Mailbox | None:
    """A mailbox found before, with a new connection to it: None once its session is over, or when the sshd that listened
    on it no longer does, whoever does now."""
    if session_over(box.sshd, box.first) or _own_socket(box.path) is None:
        return None
    try:
        line = _connect(box.path)
    except OSError:
        return None
    if _peer(line) != (box.sshd, os.getuid()):
        line.close()
        return None
    return box._replace(line=line)


class _Page(ThreadingHTTPServer):
    """The page on a Unix socket, by the handler that serves it on a port, from a thread of its own until end()."""
    address_family = getattr(socket, "AF_UNIX", socket.AF_INET)  # Windows' Python has none, and no mailbox
    daemon_threads = True
    request_queue_size = 128  # sshd does not wait for a place in a queue that is full

    def __init__(self, path: str, handler: type):
        class Handler(handler):
            disable_nagle_algorithm = False  # an option of TCP

        self.lines: set[socket.socket] = set()
        super().__init__(path, Handler)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def server_bind(self) -> None:
        _bind(self.socket, self.server_address)

    def get_request(self):
        line, peer = super().get_request()
        self.lines.add(line)
        return line, peer

    def close_request(self, request) -> None:
        self.lines.discard(request)
        super().close_request(request)

    def end(self) -> None:
        """No more requests, nor those in progress; the socket is removed."""
        self.shutdown()
        self.server_close()
        for line in list(self.lines):
            try:
                line.shutdown(socket.SHUT_RDWR)
            except OSError:  # closed meanwhile
                pass
        remove(self.server_address)


def _abandoned(path: str) -> bool:
    """Whether the socket at path is this user's and nobody listens on it, as a vitrall that was killed leaves it. Asked
    twice: one that is starting has bound its socket a moment before it listens."""
    seen = _own_socket(path)
    if seen is None:
        return False
    for wait in (0, 0.2):
        time.sleep(wait)
        try:
            _connect(path).close()
            return False
        except ConnectionRefusedError:
            pass
        except OSError:
            return False
    now = _own_socket(path)
    return now is not None and (now.st_ino, now.st_ctime_ns) == (seen.st_ino, seen.st_ctime_ns)


def _take(box: Mailbox, listen: Callable[[Mailbox, int], Listening]) -> tuple[int, Listening] | None:
    """What listen, given a mailbox and a way, makes there: on the first way of that mailbox that is free, and which way
    it is; None when none is."""
    for slot in range(SLOTS):
        try:
            return slot, listen(box, slot)
        except OSError as e:
            if e.errno != errno.EADDRINUSE or not _abandoned(box.way(slot)):
                continue
        remove(box.way(slot))
        try:
            return slot, listen(box, slot)
        except OSError:  # another vitrall took it
            continue
    return None


class Window:
    """A window opened on the computer the session comes from, and the way its page is served on."""

    def __init__(self, page: _Page, sshd: int, first: int):
        self.page, self.sshd, self.first = page, sshd, first

    def session_ended(self) -> bool:
        """Whether the SSH session is over."""
        return session_over(self.sshd, self.first)

    def close(self) -> None:
        """End the way, and what goes through it, and remove its socket."""
        self.page.end()


def _ask(line: socket.socket, slot: int, token: str) -> str:
    """What the mailbox answers when asked for a window on the page of that way: one line, "" when it says nothing."""
    until, said = time.monotonic() + ANSWER_SECONDS, b""
    try:
        line.settimeout(ANSWER_SECONDS)
        line.sendall(json.dumps({"slot": slot, "token": token}).encode() + b"\n")
        while b"\n" not in said and len(said) < MAX_ANSWER and (left := until - time.monotonic()) > 0:
            line.settimeout(left)
            got = line.recv(MAX_ANSWER)
            if not got:
                break
            said += got
    except OSError:  # nobody there any more, or not in time
        return ""
    text = said.partition(b"\n")[0].decode("utf-8", "replace")
    return "".join(c if c.isprintable() else "?" for c in text)  # it goes to a terminal


def ask(box: Mailbox, slot: int, token: str) -> str:
    """What a mailbox found before answers when asked for a window on that way: "" when it is not there, or says nothing."""
    there = reach(box)
    if there is None:
        return ""
    with there.line:
        return _ask(there.line, slot, token)


def open_on(boxes: list[Mailbox], listen: Callable[[Mailbox, int], Listening],
            token: str) -> tuple[Mailbox, Listening] | str:
    """Have a window opened, with that token, on what listen makes on a free way of one of those mailboxes: each is tried
    until one opens it, and what listened on the others is ended. That mailbox and what listens on it, or why there is
    none: "" without mailboxes. Their connections are closed."""
    why = ""
    try:
        for box in boxes:
            taken = _take(box, listen)
            if taken is None:
                why = why or BUSY
                continue
            slot, listening = taken
            said = None
            try:
                said = _ask(box.line, slot, token)
            finally:  # Ctrl+C while it waits, too
                if said != OPENED:
                    listening.end()
            if said == OPENED:
                return box, listening
            why = said or why or SILENT
    finally:
        for box in boxes:
            box.line.close()
    return why


def open_window(handler: type, token: str) -> Window | str:
    """Serve the page with that request handler on a way of this session's mailbox, and have a window opened on it, with
    that token, on the computer the session comes from. The Window, or why there is none: "" when this session has no
    mailbox."""
    opened = open_on(mailboxes(), lambda box, slot: _Page(box.way(slot), handler), token)
    if isinstance(opened, str):
        return opened
    box, page = opened
    return Window(page, box.sshd, box.first)
