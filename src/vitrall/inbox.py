"""The inbox of what the view posts back: reports, images and sessions, kept on disk, with a way to wait for one."""
from __future__ import annotations

import json
import threading
import uuid
from pathlib import Path
from typing import Callable


class Inbox:
    """Reports, images and sessions posted by the view, kept on disk, with a way to wait for one, read one
    back and list them. Their folder is made, with its parents, when the first is written. An optional listener is
    called with the name and the parsed JSON after each .json report is stored. A .json report under one of the
    names in unsaved is not written: it is only announced to who waits for it and to the listener."""

    def __init__(self, directory: Path, listener: Callable[[str, object], None] | None = None,
                 unsaved: frozenset[str] = frozenset()) -> None:
        self.directory = directory
        self.listener = listener
        self.unsaved = unsaved
        self._arrived: dict[str, threading.Event] = {}
        self._lock = threading.Lock()

    def _event(self, name: str) -> threading.Event:
        with self._lock:
            return self._arrived.setdefault(name, threading.Event())

    def put(self, name: str, suffix: str, payload: bytes) -> Path | None:
        """Store the payload as name with this suffix: where it is, or None for a report that is not saved."""
        path = None if suffix == ".json" and name in self.unsaved else self._write(name, suffix, payload)
        self._event(name).set()
        if self.listener is not None and suffix == ".json":
            self.listener(name, json.loads(payload))
        return path

    def _write(self, name: str, suffix: str, payload: bytes) -> Path:
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / f"{name}{suffix}"
        # Each put writes a temporary file of its own, so simultaneous ones do not collide, be they of this process
        # or of another window's serve in the same folder. Not mkstemp: the file keeps the mode the umask gives.
        temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.part")
        file = temporary.open("xb")
        try:
            with file:
                file.write(payload)
            with self._lock:
                temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)  # still there only when something failed
        return path

    def wait(self, name: str, timeout: float) -> bool:
        return self._event(name).wait(timeout)

    def read(self, name: str, suffix: str) -> bytes | None:
        """What was put as name with this suffix, or None when there is none."""
        path = self.directory / f"{name}{suffix}"
        try:
            return path.read_bytes()
        except (FileNotFoundError, IsADirectoryError, NotADirectoryError):
            return None

    def names(self, suffix: str) -> list[str]:
        """The names put with this suffix, sorted; none while the folder does not exist."""
        try:
            return sorted(path.name[:-len(suffix)] for path in self.directory.iterdir()
                          if path.name.endswith(suffix) and len(path.name) > len(suffix) and path.is_file())
        except (FileNotFoundError, NotADirectoryError):
            return []
