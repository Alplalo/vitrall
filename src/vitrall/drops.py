"""The files dropped on a window: POST /api/drop.

A browser gives a page the name and the bytes of a dropped file, never its path, so they travel to the server, which
may be on another machine. drop_files writes them to a temporary folder as they come, opens them as `vitrall FILE...`
opens its own, all or none, and removes them; only a trajectory's stay, since its frames are read from its file for as
long as the server runs. Drops is that folder, removed when the server ends. No message shows it: a person knows the
files by the names they came with."""
from __future__ import annotations

import errno
import os
import re
import shutil
import tempfile
import threading
import time
import urllib.parse
from http import HTTPStatus
from pathlib import Path
from typing import BinaryIO

from . import entries
from . import server  # which imports this module: its names are used only once both are loaded
from .events import Events
from .library import Library

__all__ = ["Body", "Drops", "drop_files", "file_name"]

PREFIX = "vitrall-drop-"
MAX_FILES = 16  # in one drop
MAX_NAME = 200  # bytes of a file's name in UTF-8; file systems take 255
SHOWN_NAME = 40  # characters said of a name that is too long
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
WINDOWS = os.name == "nt"
# What Windows takes for something else than a file of that name: a drive or a stream (':'), a pattern, a name whose
# last dots and spaces it drops, a device whatever its extension.
NOT_ON_WINDOWS = re.compile(r'.*[<>:"/\\|?*].*|.*[. ]|(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)[1-9¹²³]) *(\..*)?',
                            re.IGNORECASE | re.DOTALL)
REMOVE_AGAIN = (0.1, 0.4, 1.5)  # seconds close waits before each new try at a folder it could not remove


class Closed(Exception):
    """The Drops takes no more files: the server is ending."""


def _path_in(folder: Path, name: str) -> Path:
    """The path of the file of that name in folder. OSError (EINVAL) when the system would not take it for an ordinary
    file there: on Windows, 'C:a.pdb' is a file of the drive C:, and 'a.pdb:b' a stream of a.pdb."""
    path = folder / name
    try:
        os.fsencode(name)
        ordinary = path.parent == folder and path.name == name and "\0" not in name
    except UnicodeEncodeError:  # a character the file system's encoding has not
        ordinary = False
    if not ordinary or (WINDOWS and NOT_ON_WINDOWS.fullmatch(name)):
        raise OSError(errno.EINVAL, os.strerror(errno.EINVAL))
    return path


class Drops:
    """The files dropped, kept in a temporary folder of the server while it needs them: a folder per drop, and in it
    one per file, so that two files of one name never meet. Thread-safe: once closed, nothing is made or written in
    the folder any more, so close removes all of it whatever drops are in progress."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._folder: Path | None = None  # made at the first drop, and known until it is removed
        self._made = 0  # the drops' folders made so far
        self._writing: set[BinaryIO] = set()  # the files open for writing
        self._closed = False

    @property
    def closed(self) -> bool:
        with self._lock:
            return self._closed

    def new(self) -> Path:
        """A new drop's own folder. Closed after close()."""
        with self._lock:
            if self._closed:
                raise Closed
            if self._folder is None:
                self._folder = Path(tempfile.mkdtemp(prefix=PREFIX))  # mode 0700
            self._made += 1
            drop = self._folder / str(self._made)
            drop.mkdir()
            return drop

    def create(self, drop: Path, k: int, name: str) -> BinaryIO:
        """The drop's file k, new and open for writing (write, then done), under its name in a folder of its own.
        OSError when the system has no such file name; Closed after close()."""
        with self._lock:
            if self._closed:
                raise Closed
            folder = drop / str(k)
            path = _path_in(folder, name)
            folder.mkdir()
            file = open(path, "xb")
            self._writing.add(file)
            return file

    def write(self, file: BinaryIO, chunk: bytes) -> None:
        """Write to a file that create gave. Closed after close(), which has closed it."""
        with self._lock:
            if self._closed:
                raise Closed
            file.write(chunk)

    def done(self, file: BinaryIO) -> None:
        """Close a file that create gave."""
        with self._lock:
            self._writing.discard(file)
            file.close()

    def close(self) -> None:
        """Remove the folder with all it holds, and take no more drops. The files being written are closed first:
        Windows removes no open file. One that a reader has open there is tried again for a moment; what is left then,
        a later close removes (drop_files calls it as a drop in progress ends), or the system, which cleans its
        temporary folder: the end of the server waits for no reader."""
        with self._lock:
            self._closed = True
            while self._writing:
                try:
                    self._writing.pop().close()
                except OSError:  # its last bytes could not be written; it is closed all the same
                    pass
            folder = self._folder
        if folder is None:
            return
        shutil.rmtree(folder, ignore_errors=True)
        for seconds in REMOVE_AGAIN:
            if not folder.exists():
                break
            time.sleep(seconds)
            shutil.rmtree(folder, ignore_errors=True)
        if not folder.exists():
            with self._lock:
                self._folder = None


class Body:
    """A request's body, read in blocks of server.WRITE_BLOCK at most. left is how much of it has not been read."""

    def __init__(self, stream: BinaryIO, length: int) -> None:
        self._stream = stream
        self.left = length

    def read(self, size: int) -> bytes:
        """The next bytes, up to size (1 or more). Refused when the body ends early, or stops for the socket's
        timeout."""
        try:
            chunk = self._stream.read(min(size, self.left, server.WRITE_BLOCK))
        except OSError:  # a timeout, or the connection was reset
            chunk = b""
        if not chunk:
            raise server.Refused(HTTPStatus.BAD_REQUEST, "incomplete body")
        self.left -= len(chunk)
        return chunk

    def discard(self) -> None:
        """Read what is left and throw it away: a browser answered while it still sends loses the answer, since the
        connection is reset. Refused as read is."""
        while self.left:
            self.read(self.left)


def file_name(given: str) -> str:
    """The plain file name a dropped file is kept under: what follows the last '/' or '\\' of the name it came with,
    control characters replaced by '_', 'file' when that names none."""
    name = CONTROL.sub("_", re.split(r"[/\\]", given)[-1])
    return "file" if name in ("", ".", "..") else name


def _files(query: str, length: int) -> list[tuple[str, int]]:
    """The name and the size of each file that the query of a drop announces, for a body of that length. Refused when
    they cannot be a drop, whatever the files hold."""
    def refuse(why: str) -> server.Refused:
        return server.Refused(HTTPStatus.BAD_REQUEST, why)

    given: dict[str, list[str]] = {"name": [], "size": []}
    valid = True
    for key, value in urllib.parse.parse_qsl(query, keep_blank_values=True):
        if key in given:
            given[key].append(value)
        else:
            valid = False
    names = [file_name(name) for name in given["name"]]
    sizes = [server._decimal(size) for size in given["size"]]
    if not (valid and 1 <= len(names) <= MAX_FILES and len(names) == len(sizes) and None not in sizes):
        raise refuse(f"give name and size for each of 1 to {MAX_FILES} files")
    too_long = [len(name.encode("utf-8", "surrogatepass")) > MAX_NAME for name in names]
    shown = [f"{name[:SHOWN_NAME]}…" if long else name for name, long in zip(names, too_long)]
    for name, size in zip(shown, sizes):
        if size == 0:
            raise refuse(f"{name}: empty")
    for name, long in zip(shown, too_long):
        if long:
            raise refuse(f"{name}: the name is too long")
    if sum(sizes) != length:
        raise refuse("the sizes do not add up to the body")
    # A browser gives the files in no order a person chose, so it cannot say which coordinates go with which.
    if sum(Path(name).suffix.lower() in entries.TOPOLOGY_SUFFIXES for name in names) > 1:
        raise refuse("drop one topology at a time, with its restarts or trajectories")
    return list(zip(names, sizes))


def _not_kept(name: str, error: OSError) -> server.Refused:
    """Why a file could not be written. The system's words for the error's number, never the error's own, which may
    show a folder."""
    if error.errno in (errno.ENOSPC, errno.EDQUOT):
        return server.Refused(HTTPStatus.INSUFFICIENT_STORAGE, f"no space left for {name} where Vitrall runs")
    why = type(error).__name__ if error.errno is None else os.strerror(error.errno)
    return server.Refused(HTTPStatus.INTERNAL_SERVER_ERROR, f"{name} could not be kept: {why}")


def _write(drops: Drops, drop: Path, k: int, name: str, size: int, body: Body) -> str:
    """The path of the drop's file k, written with the next size bytes of the body as they come."""
    try:
        file = drops.create(drop, k, name)
        try:
            while size:
                chunk = body.read(size)  # its own failures are no OSError
                drops.write(file, chunk)
                size -= len(chunk)
        finally:
            drops.done(file)
        return str(file.name)
    except OSError as e:
        raise _not_kept(name, e) from None


def _without_folders(message: str, paths: list[str]) -> str:
    """The message with each of the paths in it as its file's name."""
    for path in paths:
        message = message.replace(f"{Path(path).parent}{os.sep}", "")
    return message


def _why(error: Exception, paths: list[str]) -> str:
    """What a reader said of the files at paths, without their folders, nor the name it often begins with."""
    if isinstance(error, OSError) and error.strerror:
        return error.strerror  # its whole text gives the path again
    message = str(error)
    if isinstance(error, KeyError) and error.args and any(path in str(error.args[0]) for path in paths):
        message = str(error.args[0])  # a KeyError's text is its message in quotes
    for path in paths:
        message = message.removeprefix(f"{path}: ")
    return _without_folders(message, paths) or type(error).__name__


def _add(library: Library, paths: list[str], adding: threading.Lock, events: Events) -> list[dict]:
    """Add the entries the files at paths make, all in one step, and announce them: their names and kinds, in order.
    Refused when one of them cannot be opened."""
    for path in paths:  # a saved session: beside a topology, entries.group would take it for a restart
        if Path(path).suffix.lower() == server.SESSION_SUFFIX:
            raise server.Refused(HTTPStatus.BAD_REQUEST, str(entries._without_topology(Path(path).name)))
    try:
        groups = entries.group(paths)
    except entries.EntryError as e:  # it begins with the path of the file it is about
        raise server.Refused(HTTPStatus.BAD_REQUEST, _without_folders(str(e), paths)) from None

    def build(staged: Library, taken: set[str]) -> None:
        for group in groups:
            name = entries.default_name(group, taken | {entry["name"] for entry in staged.names()})
            try:
                entries.add_files(staged, name, group)
            except Exception as e:  # whatever a reader raises on a file it cannot parse
                names = " + ".join(Path(path).name for path in group)
                raise server.Refused(HTTPStatus.BAD_REQUEST, f"{names}: {_why(e, group)}") from None

    # show false: the views list the entry without opening it; the window that sent it shows it by the answer.
    return server.add_built(library, adding, events, build, {"add": False, "show": False})[0]


def drop_files(drops: Drops | None, library: Library, query: str, body: Body, adding: threading.Lock,
               events: Events) -> tuple[int, dict]:
    """POST /api/drop?name=NAME&size=BYTES&…, the files' bytes one after another as its body: the status and JSON
    answer, {"entries": [{"name", "kind"}, …]} with the entries the files make, in the order entries.group gives them.
    All the files are added, or none, and then nothing of them is left. The body is read whole before any answer, even
    a refusal, but for 503: no Drops, or one closed; one that does not come whole is refused as incomplete, whatever
    else was wrong. body.left says what was not read."""
    closed = HTTPStatus.SERVICE_UNAVAILABLE, {"error": "this vitrall takes no dropped files"}
    if drops is None or drops.closed:
        return closed
    drop, needed = None, False
    try:
        files = _files(query, body.left)
        try:
            drop = drops.new()
        except OSError as e:
            raise _not_kept(files[0][0], e) from None
        paths = [_write(drops, drop, k, name, size, body) for k, (name, size) in enumerate(files)]
        added = _add(library, paths, adding, events)
        needed = any(entry["kind"] == "trajectory" for entry in added)  # its frames are read from its file
        return HTTPStatus.OK, {"entries": added}
    except Closed:
        return closed
    except server.Refused as e:
        refused = e
        try:
            body.discard()
        except server.Refused as incomplete:
            refused = incomplete
        return refused.status, {"error": str(refused)}
    finally:
        if drop is not None:
            if not needed:
                shutil.rmtree(drop, ignore_errors=True)
            if drops.closed:  # meanwhile, perhaps with a file of this drop open: nothing holds the folder now
                drops.close()
