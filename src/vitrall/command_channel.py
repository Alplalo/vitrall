"""The channel of commands between the shell and the views: POST /api/command sends a command line to every view and waits
for the first answer, which a view gives through POST /api/command/ID. How long it waits when no timeout is given is
command_seconds(line), which `vitrall cmd` asks too."""
from __future__ import annotations

import json
import threading
import time
import uuid
from http import HTTPStatus

from .events import Events, Subscription

COMMAND_SECONDS = 30  # how long a view's answer to a command is waited for, unless a timeout is given
MAX_COMMAND_SECONDS = 300  # the longest wait that may be asked for, and that of a line that opens or adds a scene


def command_seconds(line: str) -> int:
    """How long the answer to a command line is waited for when no timeout is given: a scene that `open` or `add` (the
    line's first word, in any case) loads may take long, and is answered once it is there."""
    words = line.split(maxsplit=1)
    return MAX_COMMAND_SECONDS if words and words[0].lower() in ("open", "add") else COMMAND_SECONDS


class _Pending:
    """A command waiting for its answer until deadline (time.monotonic()): done is set by the first answer, which
    answer holds."""

    def __init__(self, deadline: float):
        self.deadline = deadline
        self.done = threading.Event()
        self.answer: dict | None = None


class Commands:
    """The commands sent to the views and waiting for an answer, by id. Thread-safe: a command is opened, waited
    for and closed by the request that sent it, and answered by the views' requests meanwhile. An answer counts
    only before the command's deadline, checked under the same lock that takes it: one that comes later finds no
    such command, even while the command is not yet closed."""

    def __init__(self):
        self._lock = threading.Lock()
        self._pending: dict[str, _Pending] = {}

    def open(self, timeout: float) -> str:
        """A new command waiting for its answer for timeout seconds from now: its id (uuid4 hex)."""
        key = uuid.uuid4().hex
        with self._lock:
            self._pending[key] = _Pending(time.monotonic() + timeout)
        return key

    def wait(self, key: str) -> None:
        """Until the command opened as key is answered, or its deadline: a wait may end before (a clock being set)."""
        with self._lock:
            pending = self._pending.get(key)
        if pending is not None:
            while not pending.done.is_set() and (left := pending.deadline - time.monotonic()) > 0:
                pending.done.wait(left)

    def close(self, key: str) -> dict | None:
        """Drop the command opened as key: its answer, None when none came."""
        with self._lock:
            pending = self._pending.pop(key, None)
        return None if pending is None else pending.answer

    def answer(self, key: str, answer: dict) -> tuple[int, dict]:
        """Give the command waiting as key its answer: the status and JSON answer of POST /api/command/ID."""
        with self._lock:
            pending = self._pending.get(key)
            if pending is None or time.monotonic() >= pending.deadline:  # never given, or its wait has ended
                return HTTPStatus.NOT_FOUND, {"error": "no such command"}
            if pending.answer is not None:
                return HTTPStatus.CONFLICT, {"error": "already answered"}
            pending.answer = answer
            pending.done.set()
        return HTTPStatus.OK, {}

    def count(self) -> int:
        """The commands waiting for an answer."""
        with self._lock:
            return len(self._pending)


def _not_json(constant: str):
    """NaN, Infinity and -Infinity, which Python's decoder accepts but JSON does not define."""
    raise ValueError(f"{constant} is not JSON")


def json_body(body: bytes):
    """The body as JSON (NaN and the infinities refused), or None when it is not."""
    try:
        return json.loads(body, parse_constant=_not_json)
    except (ValueError, RecursionError):
        return None


def _number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def run_command(commands: Commands, events: Events, body: bytes) -> tuple[int, dict]:
    """POST /api/command: the status and JSON answer for a body {"line": a non-empty string without line breaks,
    "timeout": optional seconds in (0, MAX_COMMAND_SECONDS], command_seconds(line) by default}: what ask_views gives."""
    request = json_body(body)
    line = request.get("line") if isinstance(request, dict) else None
    if not (isinstance(line, str) and line and line.splitlines() == [line]):  # no line break of any kind
        return HTTPStatus.BAD_REQUEST, {"error": 'give a JSON object {"line": one command line, "timeout": seconds}'}
    timeout = request.get("timeout", command_seconds(line))
    if not (_number(timeout) and 0 < timeout <= MAX_COMMAND_SECONDS):
        return HTTPStatus.BAD_REQUEST, {"error": f"timeout must be a number of seconds in (0, {MAX_COMMAND_SECONDS}]"}
    return ask_views(commands, events, line, timeout)


def ask_views(commands: Commands, events: Events, line: str, timeout: float,
              only: Subscription | None = None) -> tuple[int, dict]:
    """Send a command line, without line breaks, to the views, or to `only` alone, and wait timeout seconds at most: the
    event 'command' {"id", "line"} goes to them, and the first answer they give to that id, which no other view knows, is
    the answer, with status 200; {"error": why} with 409 when no such event stream is open, with 504 when no answer came.
    The command is dropped once its wait ends."""
    if events.count() == 0:
        return HTTPStatus.CONFLICT, {"error": "no view is connected"}
    key = commands.open(timeout)
    try:
        views = events.publish("command", {"id": key, "line": line}, only)
        if views:
            commands.wait(key)
    finally:
        answer = commands.close(key)
    if not views:  # the last stream ended since it was counted
        return HTTPStatus.CONFLICT, {"error": "no view is connected"}
    if answer is None:
        return HTTPStatus.GATEWAY_TIMEOUT, {"error": f"no view answered within {timeout} s"}
    return HTTPStatus.OK, answer


def _answer(value) -> dict | None:
    """A view's answer to a command, {"ok": true, "text"} or {"ok": false, "position", "message"}, with only those
    fields; None when value is neither."""
    if not isinstance(value, dict):
        return None
    ok = value.get("ok")
    if ok is True and isinstance(value.get("text"), str):
        return {"ok": True, "text": value["text"]}
    position, message = value.get("position"), value.get("message")
    if ok is False and isinstance(position, int) and not isinstance(position, bool) and position >= 0 \
            and isinstance(message, str):
        return {"ok": False, "position": position, "message": message}
    return None


def answer_command(commands: Commands, key: str, body: bytes) -> tuple[int, dict]:
    """POST /api/command/ID: the status and JSON answer for a view's answer to the command waiting as ID."""
    answer = _answer(json_body(body))
    if answer is None:
        return HTTPStatus.BAD_REQUEST, {"error": 'give a JSON object {"ok": true, "text": string} or '
                                                 '{"ok": false, "position": integer, "message": string}'}
    return commands.answer(key, answer)
