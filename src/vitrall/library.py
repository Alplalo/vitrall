"""The library of what the server hands out by name: scenes, orbitals, trajectories and docking poses, each built
once, on its first request."""
from __future__ import annotations

import re
import threading
from functools import cache
from typing import Callable

import numpy as np

from . import scene
from .model import WATER
from .trajectory import encode_scene

NAME = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")
SESSION_SUFFIX = ".vitrall"  # a session's file, NAME.vitrall, and the name of the scene it opens in the view


def session_name(name: str) -> str | None:
    """Why an entry cannot have that name, a session's scene's (NAME.vitrall, in any case), or None when it is none."""
    if not name.lower().endswith(SESSION_SUFFIX):
        return None
    return f"a scene cannot be called {name}: a session's scene is"


class Library:
    """What the server can hand out: scenes, orbitals, trajectories and docking poses by name, each built once
    on first request."""

    def __init__(self) -> None:
        self._builders: dict[str, tuple[str, Callable[[], bytes]]] = {}
        self._built: dict[str, bytes] = {}
        self._openers: dict[str, Callable[[], tuple]] = {}
        self._opened: dict[str, tuple] = {}
        self._dry: dict[str, np.ndarray] = {}
        self._pose_sources: dict[str, tuple[Callable[[], list], Callable[[], object] | None]] = {}
        self._poses_read: dict[str, list] = {}
        self._lock = threading.RLock()  # a trajectory's scene builder opens it under the same lock

    def add(self, name: str, kind: str, builder: Callable[[], bytes]) -> None:
        if not NAME.match(name):
            raise ValueError(f"invalid scene name {name!r}")
        if (refusal := session_name(name)) is not None:
            raise ValueError(refusal)
        self._builders[name] = (kind, builder)

    def names(self) -> list[dict]:
        # A copy first: the server may add an entry while another request lists them.
        return [{"name": name, "kind": kind} for name, (kind, _) in tuple(self._builders.items())]

    def get(self, name: str) -> tuple[str, bytes] | None:
        if name not in self._builders:
            return None
        with self._lock:
            entry = self._builders.get(name)  # None when removed meanwhile
            if entry is None:
                return None
            kind, builder = entry
            if name not in self._built:
                self._built[name] = builder()
            return kind, self._built[name]

    def remove(self, name: str) -> None:
        """Drop the entry of that name and anything built, opened or read for it; nothing when there is none."""
        with self._lock:
            for table in (self._builders, self._built, self._openers, self._opened, self._dry, self._pose_sources,
                          self._poses_read):
                table.pop(name, None)

    def take(self, other: Library) -> None:
        """Add every entry of other, with whatever was built, opened or read for it, in one step: a request sees
        all of an entry or none of it (its name is published last)."""
        with self._lock, other._lock:
            for mine, theirs in ((self._built, other._built), (self._openers, other._openers),
                                 (self._opened, other._opened), (self._dry, other._dry),
                                 (self._pose_sources, other._pose_sources), (self._poses_read, other._poses_read)):
                mine.update(theirs)
            self._builders.update(other._builders)

    def add_trajectory(self, name: str, opener: Callable[[], tuple]) -> None:
        """A trajectory scene. opener() -> (the topology, its Trajectory); it runs once, when the
        scene or frames are first asked for. Frame 0 is read and encoded only for the scene."""
        self.add(name, "trajectory", lambda: encode_scene(*self._open(name)))
        self._openers[name] = opener

    def add_orbital(self, name: str, opener: Callable[[], tuple]) -> None:
        """An orbital scene, or one of geometries alone. opener() -> (its JSON, the Steps it goes through or None); it
        runs once, when the scene or frames are first asked for, also when another library takes the entry before."""
        opener = cache(opener)  # the scene's builder opens it here, the frames in the library that took it
        self.add(name, "orbital", lambda: self._open(name)[0])
        self._openers[name] = opener

    def _open(self, name: str) -> tuple:
        with self._lock:
            if name not in self._opened:
                self._opened[name] = self._openers[name]()
            return self._opened[name]

    def is_trajectory(self, name: str) -> bool:
        return self._builders.get(name, ("",))[0] == "trajectory" and name in self._openers

    def trajectory(self, name: str):
        """The opened trajectory of that name (frames are read from it per request), or None."""
        return self._open(name)[1] if self.is_trajectory(name) else None

    def frames(self, name: str):
        """What /api/frames reads of the entry of that name: the opened trajectory, or an orbital's steps; None for an
        orbital without them and for any other entry."""
        orbital = self._builders.get(name, ("",))[0] == "orbital" and name in self._openers
        return self._open(name)[1] if orbital else self.trajectory(name)

    def dry(self, name: str) -> np.ndarray:
        """Of an entry with frames, the indices, in the file's order, of the atoms that its scene's categories do not
        call water: all of them in an orbital's steps, whose scene has no categories. Found once."""
        with self._lock:
            if name not in self._dry:
                source, frames = self._open(name)
                self._dry[name] = np.flatnonzero(source.categories() != WATER) if self.is_trajectory(name) \
                    else np.arange(frames.positions.shape[1])
            return self._dry[name]

    def add_poses(self, name: str, reader: Callable[[], list], receptor: Callable[[], object] | None = None) -> None:
        """Docking poses. reader() -> the file's poses (vitrall.readers.poses.Pose), in file order; it runs once, on
        the first request that needs them, and they are kept. receptor() -> the structure the scene shows, loaded
        once, for the scene; without one, the scene is the first pose's. Its header counts the poses. No scene when
        the first pose has atoms without position (scene.refuse_unplaced)."""
        self.add(name, "poses", lambda: self._poses_scene(name))
        self._pose_sources[name] = (reader, receptor)

    def _read_poses(self, name: str) -> list:
        with self._lock:
            if name not in self._poses_read:
                self._poses_read[name] = self._pose_sources[name][0]()
            return self._poses_read[name]

    def _poses_scene(self, name: str) -> bytes:
        found, receptor = self._read_poses(name), self._pose_sources[name][1]
        structure = receptor() if receptor is not None else found[0].structure
        scene.refuse_unplaced(found[0].structure)  # over a receptor too, whose scene does not hold it
        return scene.encode(structure, {"poses": {"count": len(found), "receptor": receptor is not None}})

    def is_poses(self, name: str) -> bool:
        return self._builders.get(name, ("",))[0] == "poses" and name in self._pose_sources

    def poses(self, name: str) -> tuple[list, bool] | None:
        """(the poses of that name, whether they have a receptor), or None when it is not a poses entry."""
        if not self.is_poses(name):
            return None
        return self._read_poses(name), self._pose_sources[name][1] is not None
