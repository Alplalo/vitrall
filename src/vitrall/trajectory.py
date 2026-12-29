"""Amber NetCDF trajectories (.nc, .x), read a few frames at a time.

pmemd and cpptraj write them as classic NetCDF (CDF-1 or the 64-bit offset CDF-2): the
record variable coordinates (frame, atom, spatial) in Å, and optionally time (frame) in
ps and cell_lengths / cell_angles (frame, 3). Only the frames asked for are read, a block
of them with its times and cells in one read of the file, so a trajectory of many
gigabytes never has to fit in memory, and opening one costs the same
however long it is: of each file its header, and its first and last time. A run written in
several files, one after another, is read as one trajectory (Pieces).
"""
from __future__ import annotations

from bisect import bisect_right
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Iterator

import numpy as np

from . import scene
from .readers import amber
from .model import Structure
from .readers.netcdf import NetCDF, NetCDFError

OPEN_AT_ONCE = 8  # files of a run opened at a time: on a network disk each waits for its answer


class Trajectory:
    """The frames of one trajectory of a system of natom atoms."""

    def __init__(self, path: str | Path, natom: int) -> None:
        self.path = Path(path)
        self._file = NetCDF.open(self.path)
        coordinates = self._file.variables.get("coordinates")
        if coordinates is None or not coordinates.is_record or len(coordinates.shape) != 2 \
                or coordinates.shape[1] != 3:
            raise NetCDFError(f"{self.path}: not an Amber trajectory (no coordinates per frame)")
        if coordinates.shape[0] != natom:
            raise amber.TopologyError(f"{self.path}: {coordinates.shape[0]} atoms, the topology has {natom}")
        self.natom = natom
        self.frames = self._file.records
        time = self._file.variables.get("time")
        self._timed = time is not None and time.is_record and time.shape == ()
        self._ends = self._first_and_last() if self._timed and self.frames else None
        self._cell = "cell_lengths" in self._file.variables and "cell_angles" in self._file.variables

    def _first_and_last(self) -> np.ndarray:
        """The times of the first and the last frame; NetCDFError, naming the first time missing, when the file ends
        before its last one."""
        try:
            return np.concatenate([self._file.read_records("time", k, 1)
                                   for k in (0, self.frames - 1)]).astype(np.float64)
        except NetCDFError:
            missing = self._file.whole_records("time")
            raise NetCDFError(f"{self.path}: record {missing} of 'time' is truncated") from None

    def times(self, start: int, count: int) -> np.ndarray | None:
        """(m,) float64: the times (ps) of the frames positions(start, count) gives, each exactly the file's value;
        None when the file has no times."""
        if not self._timed:
            return None
        return self._file.read_records("time", start, _given(self, start, count)).astype(np.float64)

    def box(self, k: int) -> np.ndarray | None:
        """The cell of frame k: a, b, c (Å), alpha, beta, gamma (degrees); None without a cell."""
        if not self._cell:
            return None
        if not 0 <= k < self.frames:
            raise IndexError(f"{self.path}: frame {k} out of range 0..{self.frames - 1}")
        return np.concatenate([self._file.read("cell_lengths", k).reshape(-1),
                               self._file.read("cell_angles", k).reshape(-1)]).astype(np.float64)

    def positions(self, start: int, count: int) -> np.ndarray:
        """(m, natom, 3) float32: frames start .. start+m-1, where m = min(count, frames - start)."""
        m = _given(self, start, count)
        return self._file.read_records("coordinates", start, m).astype(np.float32, copy=False)

    def block(self, start: int, count: int) -> tuple[np.ndarray, np.ndarray | None, np.ndarray | None]:
        """(positions, times, cells) of the same frames, had with one read of the file (NetCDF.read_together): what
        positions(start, count) and times(start, count) give, and (m, 6) float64, each frame's cell: a, b, c (Å),
        alpha, beta, gamma (degrees), exactly the file's values. Times and cells are None for a file without them."""
        m = _given(self, start, count)
        cell = ["cell_lengths", "cell_angles"] if self._cell else []
        of_frames = all(self._file.variables[name].is_record for name in cell)
        names = ["coordinates", *(["time"] if self._timed else []), *(cell if of_frames else [])]
        found = dict(zip(names, self._file.read_together(names, start, m)))
        times = found["time"].astype(np.float64) if self._timed else None
        if not self._cell:
            cells = None
        elif of_frames:
            cells = np.concatenate([found[name].reshape(m, -1) for name in cell], axis=1).astype(np.float64)
        else:  # one cell for the whole file
            cells = np.stack([self.box(k) for k in range(start, start + m)])
        return found["coordinates"].astype(np.float32, copy=False), times, cells


class Pieces:
    """The frames of a run written in several files, one after another, as if they were in one: what a Trajectory
    gives, with the frames numbered through all the files. path is the first file's. A file without frames yet adds
    none, and only its atoms are checked. The files are opened OPEN_AT_ONCE at a time, and checked in their order."""

    def __init__(self, paths: list[str | Path], natom: int) -> None:
        self.path = Path(paths[0])
        self.natom = natom
        self._pieces: list[Trajectory] = []  # those with frames
        self._starts: list[int] = []  # the number, in the whole, of the first frame of each
        self.frames = 0
        with ThreadPoolExecutor(OPEN_AT_ONCE) as pool:
            # map gives them, or raises what opening one raised, in the order of the paths; the first refusal leaves
            # the loop, which cancels the files not begun.
            for piece in pool.map(lambda path: Trajectory(path, natom), paths):
                if piece.frames == 0:
                    empty = piece
                    continue
                if self._pieces:
                    _check_next(self._pieces[-1], piece)
                self._pieces.append(piece)
                self._starts.append(self.frames)
                self.frames += piece.frames
        if not self._pieces:  # no frames at all: what a file without frames gives
            self._pieces, self._starts = [empty], [0]

    def _at(self, k: int) -> tuple[Trajectory, int]:
        """The file that holds frame k of the whole, and the frame's number in it."""
        i = bisect_right(self._starts, k) - 1
        return self._pieces[i], k - self._starts[i]

    def _parts(self, start: int, m: int) -> Iterator[tuple[Trajectory, int, int]]:
        """Where frames start .. start+m-1 are, all of them in the run: each file, its first frame and how many."""
        stop = start + m
        while start < stop:
            piece, own = self._at(start)
            some = min(piece.frames - own, stop - start)
            yield piece, own, some
            start += some

    def times(self, start: int, count: int) -> np.ndarray | None:
        """As Trajectory.times, across as many files as the frames asked for are in."""
        if not self._pieces[0]._timed:
            return None
        return np.concatenate([piece.times(own, some)
                               for piece, own, some in self._parts(start, _given(self, start, count))])

    def box(self, k: int) -> np.ndarray | None:
        """As Trajectory.box."""
        if not self._pieces[0]._cell:
            return None
        if not 0 <= k < self.frames:
            raise IndexError(f"{self.path}: frame {k} out of range 0..{self.frames - 1}")
        piece, own = self._at(k)
        return piece.box(own)

    def positions(self, start: int, count: int) -> np.ndarray:
        """As Trajectory.positions, across as many files as the frames asked for are in."""
        out = np.empty((_given(self, start, count), self.natom, 3), dtype=np.float32)
        done = 0
        for piece, own, some in self._parts(start, len(out)):
            out[done:done + some] = piece.positions(own, some)
            done += some
        return out

    def block(self, start: int, count: int) -> tuple[np.ndarray, np.ndarray | None, np.ndarray | None]:
        """As Trajectory.block, with one read of each file the frames asked for are in."""
        m = _given(self, start, count)
        first = self._pieces[0]
        out = (np.empty((m, self.natom, 3), dtype=np.float32), np.empty(m) if first._timed else None,
               np.empty((m, 6)) if first._cell else None)
        done = 0
        for piece, own, some in self._parts(start, m):
            for whole, part in zip(out, piece.block(own, some)):
                if whole is not None:
                    whole[done:done + some] = part
            done += some
        return out


def _given(trajectory: Trajectory | Pieces, start: int, count: int) -> int:
    """How many frames count from start gives, fewer at the end; IndexError or ValueError when there are none."""
    if not 0 <= start < trajectory.frames:
        raise IndexError(f"{trajectory.path}: frame {start} out of range 0..{trajectory.frames - 1}")
    if count < 1:
        raise ValueError(f"{trajectory.path}: count {count} is not positive")
    return min(count, trajectory.frames - start)


def _check_next(before: Trajectory, piece: Trajectory) -> None:
    """NetCDFError when piece does not go on from before, both with frames: its first time is not after the last one
    of before, or only one of the two has a cell, or times."""
    name = before.path.name
    if before._timed and piece._timed and not piece._ends[0] > before._ends[1]:
        raise NetCDFError(f"{piece.path}: starts at {piece._ends[0]:.10g} ps, {name} ends at "
                          f"{before._ends[1]:.10g} ps: not the next piece of a run")
    if piece._cell != before._cell:
        why = f"has a cell, {name} has none" if piece._cell else f"has no cell, {name} has one"
        raise NetCDFError(f"{piece.path}: {why}")
    if piece._timed != before._timed:
        why = f"has times, {name} has none" if piece._timed else f"has no times, {name} has them"
        raise NetCDFError(f"{piece.path}: {why}")


def open_trajectory(topology: str | Path, *paths: str | Path) -> tuple[Structure, Trajectory | Pieces]:
    """(the topology, its trajectory: one file, or the files of a run in the order given); no frame is read yet."""
    structure = amber.read_parm7(topology)
    if len(paths) == 1:
        return structure, Trajectory(paths[0], structure.atom_count)
    return structure, Pieces(list(paths), structure.atom_count)


def encode_scene(structure: Structure, trajectory: Trajectory) -> bytes:
    """The binary scene of the topology at frame 0, with the header field trajectory: the count of frames, and the
    time (ps) of frame 0, null when the file has no times."""
    if trajectory.frames == 0:
        raise NetCDFError(f"{trajectory.path}: the trajectory has no frames")
    first = replace(structure, positions=trajectory.positions(0, 1)[0], box=trajectory.box(0))
    times = trajectory.times(0, 1)
    info = {"frames": trajectory.frames, "time": None if times is None else float(times[0])}
    return scene.encode(first, {"trajectory": info})
