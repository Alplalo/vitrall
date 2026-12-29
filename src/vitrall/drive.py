"""The lines given with the files, `vitrall FILE... -c LINE...`: they run in one view, the first that follows the server of
this same process, through its events and its commands (command_channel.py), without HTTP. A thread of their own waits for
that view and runs them, and another writes what is said meanwhile, so that the main one goes on looking at the window, the
session and Ctrl+C, whatever the terminal takes. `vitrall shot` runs its own here too, in its main thread. How a line that
failed is written in a terminal is here too, for `vitrall cmd` as well."""
from __future__ import annotations

import contextlib
import os
import queue
import sys
import threading
import time
from http import HTTPStatus
from typing import Callable, NamedTuple, TextIO

from .browser import cannot_draw
from .command_channel import MAX_COMMAND_SECONDS, Commands, ask_views
from .events import Events, Subscription

VIEW_SECONDS = 300  # how long a view is waited for
LOOK_SECONDS = 0.2  # and how often it is looked for
END_SECONDS = 2  # the longest the end waits for what was said to be written: a terminal may take nothing more


class Refused(NamedTuple):
    """The line that ended the others: its number among those given, from 1, and where in it and why it failed."""
    number: int
    position: int
    message: str


def lines_of(words: list[str]) -> list[str]:
    """The lines that the values of -c hold, in order: one with line breaks is several, an empty one a blank line. The
    byte order mark some editors begin a file with is no part of them."""
    return [line for word in words for line in word.removeprefix(chr(0xFEFF)).splitlines() or [""]]


def skipped(line: str) -> bool:
    """Whether a line is blank or a comment, as a session skips it."""
    return line.strip() == "" or line.strip().startswith("#")


def failure(why: str, line: str, position: int) -> str:
    """What a terminal is told of a line that failed: why, the line, and a caret under where it went wrong, after the
    line's own tabs, as wide there as above."""
    before = "".join("\t" if c == "\t" else " " for c in line[:position])
    return f"{why}\n{line}\n{before.ljust(position)}^"


class Lines:
    """The lines given, counted from 1, the blank ones and the comments too, which are not run."""

    def __init__(self, lines: list[str]):
        self._lines = lines
        self.blind: str | None = None  # why the page that reported last cannot draw
        self._ended = threading.Event()
        self._said: queue.SimpleQueue[tuple[TextIO | None, str] | None] = queue.SimpleQueue()  # None: no more
        self._writer: threading.Thread | None = None

    def reported(self, report) -> None:
        """What a page reports of its WebGPU as it opens (its `view` report)."""
        self.blind = cannot_draw(report)

    def start(self, events: Events, commands: Commands) -> None:
        """Run them in a thread of their own once a view follows events, saying how each ends; nothing without lines to
        run."""
        if all(map(skipped, self._lines)):
            return
        self.write_apart()
        threading.Thread(target=self._drive, args=(events, commands), daemon=True).start()

    def write_apart(self) -> None:
        """From now on a thread writes what is said."""
        writer = threading.Thread(target=self._write_said, daemon=True)
        writer.start()
        self._writer = writer  # once it runs: end, which may come at any time, joins it

    def end(self, seconds: float = END_SECONDS) -> None:
        """vitrall ends: from now on none is begun, and nothing more is said. It does not wait for the one that runs, and
        that long at most for what was said before to be written."""
        self._ended.set()
        self._said.put(None)
        if self._writer is not None:
            self._writer.join(seconds)

    def say(self, text: str, wrong: bool = False) -> None:
        """Write text and a line break, on stderr when something went wrong. After write_apart a thread writes it,
        in its turn, unless vitrall is ending, and whoever says it waits for no terminal."""
        stream = sys.stderr if wrong else sys.stdout
        if self._writer is None:
            _write(stream, text)
        elif not self._ended.is_set():
            self._said.put((stream, text))

    def _write_said(self) -> None:
        while (item := self._said.get()) is not None:
            _write(*item)

    def _drive(self, events: Events, commands: Commands) -> None:
        view = self._view(events)
        if isinstance(view, str):
            self.say(f"vitrall: the lines were not run: {view}", wrong=True)
            return
        refused = self.run(lambda line: ask(events, commands, view, line, MAX_COMMAND_SECONDS))
        if refused is not None:
            line = self._lines[refused.number - 1]
            self.say(failure(f"vitrall: line {refused.number}: {refused.message}", line, refused.position), wrong=True)

    def _view(self, events: Events) -> Subscription | str:
        """The view they all run in, the first that follows events, waited for; else why there is none: its page cannot
        draw, or none came in VIEW_SECONDS."""
        until = time.monotonic() + VIEW_SECONDS
        while (view := events.first()) is None:
            if self.blind is not None:
                return f"the page cannot draw: {self.blind}"
            if time.monotonic() >= until:
                return f"no view opened within {VIEW_SECONDS} s"
            if self._ended.wait(LOOK_SECONDS):
                return "vitrall ended"  # which say does not say
        return view

    def run(self, ask: Callable[[str], dict]) -> Refused | None:
        """Run them one after another, each asked once the one before is answered, and say each as it ends. ask(line) is
        a view's answer, {"ok": true, "text"} or {"ok": false, "position", "message"}. The first that fails, which ends
        them; None when none does."""
        for k, line in enumerate(self._lines, 1):
            if skipped(line):
                continue
            if self._ended.is_set():
                break
            answer = ask(line)
            if not answer["ok"]:
                return Refused(k, answer["position"], answer["message"])
            self.say(f"> {line}\n{answer['text']}" if answer["text"] else f"> {line}")
        return None


def _write(stream: TextIO | None, text: str) -> None:
    """Write text and a line break on stream: what its encoding lacks is a `?` there, and one that is gone is no error.
    It goes to the file under Python's buffer: a thread kept waiting by a terminal that takes nothing more would hold that
    buffer's lock, without which the interpreter cannot end (it aborts)."""
    if stream is None:  # Python started without a terminal
        return
    encoding = getattr(stream, "encoding", None) or "utf-8"
    buffer = getattr(stream, "buffer", None)
    with contextlib.suppress(OSError):
        if buffer is None:  # text alone, as io.StringIO
            stream.write(f"{text}\n")
            stream.flush()
            return
        file = getattr(buffer, "raw", buffer)  # python -u has no buffer over it
        left = memoryview(f"{text}\n".replace("\n", os.linesep).encode(encoding, "replace"))
        while left and (written := file.write(left)):
            left = left[written:]


def ask(events: Events, commands: Commands, view: Subscription, line: str, seconds: float) -> dict:
    """The view's answer to a line, waited for that long at most; without one, that it failed, at its start."""
    status, answer = ask_views(commands, events, line, seconds, view)
    if status == HTTPStatus.OK:
        return answer
    gone = status == HTTPStatus.CONFLICT  # another view that is there does not go on with them
    return {"ok": False, "position": 0, "message": "the view they ran in is gone" if gone else answer["error"]}
