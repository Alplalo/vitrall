"""The local server between the Python core and the GPU view.

It serves the web view, the scenes as compact binary buffers, and receives what the view reports back: benchmark
results and exported images. It listens on 127.0.0.1 only; a browser on the same machine (or on Windows, for a server
inside WSL) reaches it on localhost. Since 127.0.0.1 is shared by every user of a cluster node, the server can be given
a token: every /api request must then carry it in the X-Vitrall-Token header. A POST that carries an Origin header must
come from the page itself. POST /api/library adds an entry to the running server, from files it can read by their
paths, or from a PDB code whose entry it downloads (pdb_download.py); POST /api/drop (drops.py) adds those of the files
whose bytes it is sent. GET /api/events is a stream of server-sent events telling the views what happens: 'library'
when an entry is added, 'command' when POST /api/command sends them a command line, whose answer a view gives through
POST /api/command/ID (command_channel.py). POST /api/interactions finds the non-covalent interactions of a
small system the view sends (interactions.py). Presence knows whether any request is being served, the event streams
included: `vitrall FILE` ends when its window, the only one asking, is closed.
"""
from __future__ import annotations

import hmac
import json
import math
import os
import re
import socket
import socketserver
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable

from . import drops as drops_api  # which imports this module: used only once both are loaded
from . import entries, interactions, page, pdb_download, scene
from .command_channel import Commands, answer_command, json_body, run_command
from .events import Events
from .inbox import Inbox
from .library import NAME, SESSION_SUFFIX, Library, session_name
from .ports import on_port

__all__ = ["Inbox", "Library", "Presence", "make_handler", "start"]

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png",
         ".map": "application/json", ".wgsl": "text/plain; charset=utf-8",
         ".svg": "image/svg+xml", ".woff2": "font/woff2"}
MAX_UPLOAD = 512 * 1024 * 1024
MAX_FRAMES = 64  # frames per /api/frames request
IDLE_SECONDS = 120  # a connection left idle this long closes (the Handler's timeout)
WRITE_BLOCK = 1024 * 1024  # bodies are sent in blocks: each has IDLE_SECONDS to go, not the whole body
DIGITS = re.compile(r"[0-9]+")
TOKEN_HEADER = "X-Vitrall-Token"
PING_SECONDS = 15  # an event stream without events writes a ping this often
GONE_SECONDS = 1  # and looks this often whether its client has closed the connection
SESSION_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")  # a session's name: png's rule
DOWNLOAD_STATUS = {pdb_download.NOT_A_CODE: 400, pdb_download.NO_SUCH_ENTRY: 404, pdb_download.NOT_REACHED: 502}


def _score(value: float | None) -> float | None:
    """A pose's score as JSON can carry it: None when there is none or it is not finite (strict JSON has no NaN)."""
    return value if value is not None and math.isfinite(value) else None


def _decimal(text: str) -> int | None:
    """A plain decimal integer (ASCII digits only), or None. Values too long to matter come
    back as 10**18, beyond any frame range, so they are refused by the range checks."""
    if not DIGITS.fullmatch(text):
        return None
    digits = text.lstrip("0") or "0"
    return int(digits) if len(digits) <= 18 else 10 ** 18


def _is_file(path: str) -> bool:
    try:
        return Path(path).is_file()
    except (OSError, ValueError):  # a path the system cannot represent names no file
        return False


class Refused(Exception):
    """Why a request is refused: the status and the error message of its answer."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def add_built(library: Library, adding: threading.Lock, events: Events, build: Callable[[Library, set[str]], None],
              told: dict) -> tuple[list[dict], int]:
    """Add entries to a running server's library. build(staged, taken) adds and builds them in staged, a library of
    their own, under names that are not among taken; they are then taken into the server's in one step: no other
    request sees any of them before all are built, and when build raises, the library is left as it was. Then an event
    'library' {"name", "kind"} and what told holds is published for each. Returns the entries' names and kinds, in the
    order they were added, and how many event streams the last event went to. One call at a time, under adding."""
    with adding:
        staged = Library()
        build(staged, {entry["name"] for entry in library.names()})
        library.take(staged)
        added, views = staged.names(), 0
        for entry in added:  # in the order the entries are added
            views = events.publish("library", {**entry, **told})
    return added, views


def add_to_library(library: Library, body: bytes, adding: threading.Lock, events: Events) -> tuple[int, dict]:
    """POST /api/library: the status and JSON answer for a body {"paths": [one or more absolute paths, in the order they
    are to be taken], "kind": optional, "name": optional, "add": optional boolean}. The entry is added
    (entries.add_entry) and built at once (add_built): files that do not parse are refused, leaving nothing. Then event
    'library' {"name", "kind", "add"} is published ("add" false when not given: the views open the entry, or with true
    add it beside what they show), and the answer {"name", "kind", "views", "add"} counts the open event streams in
    "views". {"code": a PDB code} in place of "paths": once "kind", "add" and "name" are checked, the file of
    pdb_download.download(CODE), had before `adding` (a download holds up no other addition); a DownloadError answers
    400, 404 or 502. Its event says "show": false: the views list the entry, and the one that asked for it shows it by
    the answer. Without "name", a code whose upper case is listed, before or after the download, answers that entry,
    "views" 0, adding nothing and publishing no event (each view a command reached asks for the code)."""
    request = json_body(body)
    code = request.get("code") if isinstance(request, dict) else None
    named = isinstance(request, dict) and "name" in request
    if isinstance(request, dict) and "code" in request:
        if "paths" in request or not isinstance(code, str):
            return HTTPStatus.BAD_REQUEST, {"error": 'give a JSON object {"code": a PDB code} or {"paths": [...]}'}
        if (refusal := _refusal(request)) is not None:
            return HTTPStatus.BAD_REQUEST, {"error": refusal}
        if not named and pdb_download.is_pdb_code(code) and (listed := _listed(library, code.upper())) is not None:
            return HTTPStatus.OK, {**listed, "views": 0, "add": request.get("add", False)}
        try:
            request = {**request, "paths": [os.path.abspath(pdb_download.download(code))]}
        except pdb_download.DownloadError as e:
            return DOWNLOAD_STATUS[e.problem], {"error": str(e)}
    paths = request.get("paths") if isinstance(request, dict) else None
    if not (isinstance(paths, list) and paths and all(isinstance(p, str) for p in paths)):
        return HTTPStatus.BAD_REQUEST, {"error": 'give a JSON object {"paths": [one or more paths, in order]}'}
    for path in paths:
        if not os.path.isabs(path):
            return HTTPStatus.BAD_REQUEST, {"error": f"{path}: not an absolute path"}
        if not _is_file(path):
            return HTTPStatus.BAD_REQUEST, {"error": f"{path}: no such file"}
    if (refusal := _refusal(request)) is not None:
        return HTTPStatus.BAD_REQUEST, {"error": refusal}
    kind, add = request["kind"] if "kind" in request else entries.infer_kind(paths), request.get("add", False)

    def build(staged: Library, taken: set[str]) -> None:
        if code is not None and not named and code.upper() in taken:  # listed while it downloaded: nothing added
            return
        name = request["name"] if named else entries.default_name(paths, taken)
        if named and name in taken:
            raise Refused(HTTPStatus.CONFLICT, f"a scene named {name} exists")
        try:
            entries.add_entry(staged, kind, name, paths)
        except ValueError as e:
            raise Refused(HTTPStatus.BAD_REQUEST, str(e)) from None
        try:
            staged.get(name)
        except Exception as e:  # whatever a reader raises on a file it cannot parse
            raise Refused(HTTPStatus.BAD_REQUEST, f"{','.join(paths)}: {e}") from None

    try:
        added, views = add_built(library, adding, events, build, {"add": add} | ({"show": False} if code else {}))
    except Refused as e:
        return e.status, {"error": str(e)}
    entry = added[0] if added else _listed(library, code.upper()) or {"name": code.upper(), "kind": kind}
    return HTTPStatus.OK, {**entry, "views": views, "add": add}


def _refusal(request: dict) -> str | None:
    """Why POST /api/library refuses a body's "kind", "add" or "name"; None when each is absent or as it must be."""
    if "kind" in request and request["kind"] not in entries.KINDS:
        return f"kind must be one of {', '.join(entries.KINDS)}"
    if not isinstance(request.get("add", False), bool):
        return "add must be true or false"
    if "name" in request and not (isinstance(request["name"], str) and NAME.fullmatch(request["name"])):
        return "invalid name"
    return session_name(request["name"]) if "name" in request else None


def _listed(library: Library, name: str) -> dict | None:
    """The library's entry named name ({"name", "kind"}), or None."""
    return next((entry for entry in library.names() if entry["name"] == name), None)


class Presence:
    """Which requests are in progress, so that `vitrall FILE` knows when nobody is there any more: a view keeps its
    event stream, a request in progress, open all its life. Thread-safe: the server has a thread per connection."""

    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self._lock = threading.Lock()
        self._clock = clock
        self._serving = 0
        self._ended = clock()  # when the last request in progress ended; before any has, when the server started
        self._seen = False

    def begin(self) -> None:
        """A request is being served, until its end()."""
        with self._lock:
            self._serving += 1

    def end(self) -> None:
        with self._lock:
            self._serving -= 1
            self._ended = self._clock()

    def stream(self) -> None:
        """An event stream was opened: a view has been there."""
        with self._lock:
            self._seen = True

    @property
    def seen(self) -> bool:
        """Whether an event stream was ever opened."""
        with self._lock:
            return self._seen

    def idle(self) -> float:
        """The seconds since the last request in progress ended; 0.0 while one is in progress."""
        with self._lock:
            return 0.0 if self._serving else self._clock() - self._ended


def save_session(inbox: Inbox, name: str, body: bytes) -> tuple[int, dict]:
    """POST /api/session/NAME: the status and JSON answer for a session's text (UTF-8), saved as NAME.vitrall in the
    inbox, where the figures go: {"saved": PATH}. NAME is letters, digits, - and _ (png's rule)."""
    if not SESSION_NAME.fullmatch(name):
        return HTTPStatus.BAD_REQUEST, {"error": "invalid name"}
    try:
        body.decode("utf-8")
    except UnicodeDecodeError:
        return HTTPStatus.BAD_REQUEST, {"error": "not UTF-8 text"}
    return HTTPStatus.OK, {"saved": str(inbox.put(name, SESSION_SUFFIX, body))}


def make_handler(web: Path, library: Library, inbox: Inbox, token: str | None = None, events: Events | None = None,
                 commands: Commands | None = None, presence: Presence | None = None,
                 beside: frozenset[str] = frozenset(), drops: drops_api.Drops | None = None):
    """The request handler. With a token, every request whose path starts with /api/ must carry it in the
    X-Vitrall-Token header (the page and its static files need none); without one, no token is checked.
    GET /api/events streams what is published on events (a new Events when none is given); the commands sent
    through POST /api/command wait in commands (a new Commands when none is given). presence (a new Presence
    when none is given) is told when each request begins and ends, and of each event stream. beside names the library's
    entries that a view adds beside the first as it starts: GET /api/scenes gives them, and no other, "beside": true.
    POST /api/drop keeps the files it is sent in drops, when one is given and not closed (503 otherwise). The page's
    files are read here, once: a vitrall updated while it runs goes on with the page it began with, whose requests it
    knows."""
    events = Events() if events is None else events
    commands = Commands() if commands is None else commands
    presence = Presence() if presence is None else presence
    static = page.files(web)
    adding = threading.Lock()  # one POST /api/library or /api/drop adds at a time: a name is checked and taken at once

    class Handler(BaseHTTPRequestHandler):
        """HTTP/1.1: a client keeps its connection for several requests (unless it sends Connection: close).
        A response sent without reading the whole request body closes its connection, so that the unread
        body is never read as the next request; a connection left idle IDLE_SECONDS closes."""
        server_version = "vitrall"
        protocol_version = "HTTP/1.1"
        timeout = IDLE_SECONDS
        disable_nagle_algorithm = True  # an answer is sent as it is written, without waiting to fill a packet
        unread = False  # the request's body is left unread: the response closes the connection

        def log_message(self, format, *args):  # quiet by default; errors still reach the client
            pass

        def _send(self, status: int, body: bytes, kind: str, cache: bool = False,
                  headers: dict | None = None) -> None:
            self.send_response(status)
            self.send_header("Content-Type", kind)
            for key, value in (headers or {}).items():
                self.send_header(key, value)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "max-age=3600" if cache else "no-store")
            if self.unread:
                self.send_header("Connection", "close")  # also sets self.close_connection
            self.end_headers()
            view = memoryview(body)
            for at in range(0, len(view), WRITE_BLOCK):
                self.wfile.write(view[at:at + WRITE_BLOCK])

        def _json(self, status: int, value) -> None:
            self._send(status, json.dumps(value).encode(), "application/json")

        def _length(self) -> int | None:
            """The request's Content-Length: 0 when there is none, None when it is not one
            non-negative decimal integer."""
            given = self.headers.get_all("Content-Length") or []
            if not given:
                return 0
            return _decimal(given[0].strip(" \t")) if len(given) == 1 else None

        def _refusal(self) -> tuple[int, str] | None:
            """Why the request is refused before it is routed, or None: an /api request without the token
            (when there is one), or a POST whose Origin is not the page's own."""
            if token is not None and self.path.split("?", 1)[0].startswith("/api/"):
                given = self.headers.get(TOKEN_HEADER)
                if given is None or not hmac.compare_digest(given.encode("utf-8", "surrogateescape"),
                                                            token.encode("utf-8")):
                    return HTTPStatus.UNAUTHORIZED, "token required"
            if self.command == "POST":
                origin, host = self.headers.get("Origin"), self.headers.get("Host")
                if origin is not None and (host is None or origin != "http://" + host):
                    return HTTPStatus.FORBIDDEN, "cross-origin request"
            return None

        def handle_one_request(self) -> None:
            """One request, in progress for presence from its first byte until it is answered, or given up. Waiting
            for that byte, on a new connection or a kept one, is no request in progress."""
            try:
                first = self.rfile.peek(1)  # left there to be read; none when the client closed the connection
            except (TimeoutError, ConnectionError):  # idle for IDLE_SECONDS, or reset by a client that let an answer go
                first = b""
            if not first:
                self.close_connection = True
                return
            presence.begin()
            try:
                super().handle_one_request()
            except ConnectionError:  # the client let the request go, as the view does with a frame no longer sought
                self.close_connection = True
            finally:
                presence.end()

        def parse_request(self) -> bool:
            """The request line and headers, then the token and Origin checks, whatever the method. A refused
            request's body is left unread, so its response closes the connection."""
            if not super().parse_request():
                return False
            refused = self._refusal()
            if refused is None:
                return True
            self.unread = True
            self._json(refused[0], {"error": refused[1]})
            return False

        def do_GET(self):
            # A GET's body is never read: one announced (or of unknown length) closes the connection.
            self.unread = self._length() != 0 or "Transfer-Encoding" in self.headers
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                return self._static("index.html")
            if path == "/api/scenes":
                return self._json(HTTPStatus.OK, [entry | {"beside": True} if entry["name"] in beside else entry
                                                  for entry in library.names()])
            if path == "/api/events":
                return self._events()
            if path.startswith("/api/scene/"):
                name = path[len("/api/scene/"):]
                try:
                    found = library.get(name)
                except Exception as e:  # whatever a reader raises on a file it cannot parse, or that is gone
                    return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {"error": f"{name}: {e}"})
                if found is None:
                    return self._json(HTTPStatus.NOT_FOUND, {"error": "no such scene"})
                kind, body = found
                return self._send(HTTPStatus.OK, body,
                                  "application/json" if kind == "orbital" else "application/octet-stream")
            if path.startswith("/api/frames/"):
                return self._frames(path[len("/api/frames/"):], self.path.partition("?")[2])
            if path.startswith("/api/poses/"):
                return self._pose_list(path[len("/api/poses/"):])
            if path.startswith("/api/pose/"):
                return self._pose(*path[len("/api/pose/"):].partition("/")[::2])
            if path == "/api/sessions":
                return self._json(HTTPStatus.OK, [n for n in inbox.names(SESSION_SUFFIX) if SESSION_NAME.fullmatch(n)])
            if path.startswith("/api/session/"):
                return self._session(path[len("/api/session/"):])
            return self._static(path.lstrip("/"))

        def _events(self):
            """Server-sent events until the client goes away (it closed the connection, looked at every GONE_SECONDS
            without events, or a write fails) or events is closed: a first comment at once, then each event as
            'event: KIND' and 'data: JSON' (one line), and a ping comment after PING_SECONDS without events. The
            stream ends with its connection, so it has no Content-Length. Only writes wait on the socket meanwhile,
            each within the socket's timeout, so a stream that is still writing is not ended by IDLE_SECONDS."""
            subscription = events.subscribe()  # before the first comment: what follows it reaches the stream
            presence.stream()
            try:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")  # also sets self.close_connection
                self.end_headers()
                self._stream(b": vitrall\n\n")
                written = time.monotonic()
                while True:
                    until_ping = written + PING_SECONDS - time.monotonic()
                    item = subscription.get(max(0.0, min(GONE_SECONDS, until_ping)))
                    if item is not None:
                        kind, data = item
                        self._stream(f"event: {kind}\ndata: {json.dumps(data)}\n\n".encode())
                        written = time.monotonic()
                        continue
                    if subscription.closed:
                        return
                    self._check_client()
                    if time.monotonic() - written >= PING_SECONDS:
                        self._stream(b": ping\n\n")
                        written = time.monotonic()
            except OSError:  # the client went away (it closed, a broken pipe, a reset or a write timed out)
                self.close_connection = True
            finally:
                subscription.close()

        def _check_client(self) -> None:
            """OSError when the client has closed the connection, or it broke; without blocking. What the client may
            have sent is left there, unread."""
            timeout = self.connection.gettimeout()
            self.connection.settimeout(0)
            try:
                if not self.connection.recv(1, socket.MSG_PEEK):
                    raise ConnectionAbortedError("the client closed the connection")
            except BlockingIOError:  # nothing to read: the client is there
                pass
            finally:
                self.connection.settimeout(timeout)

        def _stream(self, chunk: bytes) -> None:
            self.wfile.write(chunk)
            self.wfile.flush()

        def _frames(self, name: str, query: str):
            """Frames start .. start+m-1 of a trajectory, or of a calculation's geometries: m * natom * 3 float32,
            little-endian, back to back; with atoms=dry, of the atoms that are no water (Library.dry). Their times (ps) go
            in X-Vitrall-Times, and their cells in X-Vitrall-Cells, six numbers a frame (a, b, c in Å, alpha, beta, gamma
            in degrees), joined by commas, to the last digit; not sent when the file has none."""
            if not library.is_trajectory(name) and library.frames(name) is None:  # no trajectory is opened yet
                return self._json(HTTPStatus.NOT_FOUND, {"error": "no such trajectory"})
            values = urllib.parse.parse_qs(query, keep_blank_values=True)
            numbers = {}
            for key in ("start", "count"):
                given = values.get(key, [])
                number = _decimal(given[0]) if len(given) == 1 else None
                if number is None:
                    return self._json(HTTPStatus.BAD_REQUEST, {"error": f"{key} must be a decimal integer"})
                numbers[key] = number
            start, count = numbers["start"], numbers["count"]
            if (atoms := values.get("atoms", ["all"])) not in (["all"], ["dry"]):
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "atoms must be all or dry"})
            if not 1 <= count <= MAX_FRAMES:
                return self._json(HTTPStatus.BAD_REQUEST, {"error": f"count must be 1..{MAX_FRAMES}"})
            trajectory = library.frames(name)
            if not 0 <= start < trajectory.frames:
                return self._json(HTTPStatus.BAD_REQUEST, {"error": f"start must be 0..{trajectory.frames - 1}"})
            positions, times, cells = trajectory.block(start, count)
            if atoms == ["dry"]:
                positions = positions[:, library.dry(name)]
            headers = {"X-Vitrall-Frames": str(positions.shape[0])}
            for header, found in (("X-Vitrall-Times", times), ("X-Vitrall-Cells", cells)):
                if found is not None:
                    headers[header] = ",".join(map(repr, found.ravel().tolist()))
            self._send(HTTPStatus.OK, positions.astype("<f4", copy=False).tobytes(), "application/octet-stream",
                       headers=headers)

        def _pose_list(self, name: str):
            """The poses of a poses entry, in file order: index, title, score, atom count and properties. 422 when they
            cannot be read, as its scene: a view asks for both at once, and says what the first to fail answers."""
            try:
                found = library.poses(name)
            except Exception as e:  # as GET /api/scene/NAME
                return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {"error": f"{name}: {e}"})
            if found is None:
                return self._json(HTTPStatus.NOT_FOUND, {"error": "no such poses"})
            poses, receptor = found
            self._json(HTTPStatus.OK, {"name": name, "count": len(poses), "receptor": receptor,
                                       "poses": [{"index": k, "title": pose.title, "score": _score(pose.score),
                                                  "atoms": pose.structure.atom_count, "properties": pose.properties}
                                                 for k, pose in enumerate(poses)]})

        def _pose(self, name: str, index: str):
            """Pose k of a poses entry as a scene, its header naming the pose; 422 when atoms of it have no position."""
            if not library.is_poses(name):
                return self._json(HTTPStatus.NOT_FOUND, {"error": "no such poses"})
            k = _decimal(index)
            if k is None:
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "the pose index must be a decimal integer"})
            poses = library.poses(name)[0]
            if not 0 <= k < len(poses):
                return self._json(HTTPStatus.BAD_REQUEST,
                                  {"error": f"the pose index must be a decimal integer 0..{len(poses) - 1}"})
            pose = poses[k]
            if lost := scene.unplaced(pose.structure.positions):
                return self._json(HTTPStatus.UNPROCESSABLE_ENTITY, {
                    "error": f"no position for {lost} of the {pose.structure.atom_count} atoms of pose {k + 1}"})
            info = {"index": k, "title": pose.title, "score": _score(pose.score), "properties": pose.properties}
            self._send(HTTPStatus.OK, scene.encode(pose.structure, {"pose": info}), "application/octet-stream")

        def _session(self, name: str):
            """A session saved, NAME.vitrall, as text; 404 when there is none of that name."""
            if not SESSION_NAME.fullmatch(name):
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "invalid name"})
            text = inbox.read(name, SESSION_SUFFIX)
            if text is None:
                return self._json(HTTPStatus.NOT_FOUND, {"error": f"no session '{name}'"})
            self._send(HTTPStatus.OK, text, "text/plain; charset=utf-8")

        def _static(self, name: str):
            """A file of the page, as it was when the server started."""
            if name not in static:
                return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            self._send(HTTPStatus.OK, static[name], TYPES.get(Path(name).suffix, "application/octet-stream"))

        def _drop(self, query: str, length: int):
            """Files dropped on a window. The connection closes when part of the body was not read: it ended early, or
            no file is taken (503)."""
            body = drops_api.Body(self.rfile, length)
            status, answer = drops_api.drop_files(drops, library, query, body, adding, events)
            if body.left or status == HTTPStatus.SERVICE_UNAVAILABLE:
                self.unread = True
            self._json(status, answer)

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            # Only Content-Length frames a body read here; one in another framing is left unread.
            self.unread = "Transfer-Encoding" in self.headers
            length = self._length()
            if length is None:
                self.unread = True
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "invalid Content-Length"})
            if length > MAX_UPLOAD:
                self.unread = True
                return self._json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "too large"})
            if path == "/api/drop":  # its body is written to disk as it comes, never whole in memory
                return self._drop(self.path.partition("?")[2], length)
            # In full: a read may return fewer bytes than asked, so read until all have come or the stream ends.
            chunks, got = [], 0
            while got < length:
                chunk = self.rfile.read(length - got)
                if not chunk:
                    break
                chunks.append(chunk)
                got += len(chunk)
            body = b"".join(chunks)
            if got < length:
                # A body shorter than its Content-Length (the client stopped sending) is refused before any
                # endpoint acts on it: no session, image, report or entry is written from part of one.
                self.unread = True
                return self._json(HTTPStatus.BAD_REQUEST, {"error": "incomplete body"})
            if path == "/api/library":
                return self._json(*add_to_library(library, body, adding, events))
            if path == "/api/command":
                return self._json(*run_command(commands, events, body))
            if path.startswith("/api/command/"):
                return self._json(*answer_command(commands, path[len("/api/command/"):], body))
            if path == "/api/interactions":
                return self._json(*interactions.answer(body))
            if path.startswith("/api/session/"):
                return self._json(*save_session(inbox, path[len("/api/session/"):], body))
            for prefix, suffix in (("/api/report/", ".json"), ("/api/image/", ".png")):
                if path.startswith(prefix):
                    name = path[len(prefix):]
                    if not NAME.match(name):
                        return self._json(HTTPStatus.BAD_REQUEST, {"error": "invalid name"})
                    if suffix == ".json":
                        try:
                            json.loads(body)
                        except ValueError:
                            return self._json(HTTPStatus.BAD_REQUEST, {"error": "not JSON"})
                    try:
                        saved = inbox.put(name, suffix, body)
                    except Refused as e:  # the inbox of `vitrall shot` keeps one name for itself
                        return self._json(e.status, {"error": str(e)})
                    return self._json(HTTPStatus.OK, {"saved": None if saved is None else str(saved)})
            return self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    return Handler


class _Server(ThreadingHTTPServer):
    def server_bind(self) -> None:
        """As any TCP server. HTTPServer's then asks the network what this computer is called, for names nothing here uses:
        with Homebrew's Python on a Mac, each start waits 35 s for that."""
        socketserver.TCPServer.server_bind(self)


def start(web: Path, library: Library, inbox: Inbox, port: int = 0, token: str | None = None,
          events: Events | None = None, beside: frozenset[str] = frozenset(),
          drops: drops_api.Drops | None = None) -> ThreadingHTTPServer:
    """Start serving in a background thread; port 0 draws a free one from 32768 to 49151 (ports.py; why: link.md),
    which server.server_address[1] gives.
    With a token, every /api request must carry it in the X-Vitrall-Token header. The server's Events (a new one when
    none is given) is its `events` attribute: closing it ends the event streams. Its `commands` attribute holds the
    commands waiting for a view's answer, its `presence` attribute (a Presence) the requests in progress. beside
    names the entries a view adds beside the first (make_handler). With drops, POST /api/drop takes files; the caller
    closes it when the server ends, which removes those kept."""
    events = Events() if events is None else events
    commands, presence = Commands(), Presence()
    handler = make_handler(web, library, inbox, token, events, commands, presence, beside, drops)
    server = on_port(lambda each: _Server(("127.0.0.1", each), handler), port)
    server.events, server.commands, server.presence = events, commands, presence
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server
