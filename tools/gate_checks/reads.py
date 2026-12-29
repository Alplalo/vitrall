"""What a gate's server reads from its files: the calls and the bytes. Linux says it of any process (/proc/PID/io). macOS
does not: there the server counts by itself what its open files and numpy read, with a sitecustomize of the gate's."""
from __future__ import annotations

import os
from pathlib import Path

from .pieces import Say

SYSTEM = Path("/proc/self/io").exists()
COUNTING = '''import builtins, io, os, threading
import numpy
where = os.open(os.path.join(os.environ["GATE_READS"], str(os.getpid())), os.O_RDWR | os.O_CREAT, 0o600)
lock, total, first, fromfile = threading.Lock(), [0, 0], io.open, numpy.fromfile
def count(size):
    with lock:
        total[0] += 1
        total[1] += size or 0
        os.pwrite(where, b"%20d %20d" % tuple(total), 0)
class Counted(io.FileIO):
    def readinto(self, buffer):
        size = super().readinto(buffer)
        count(size)
        return size
    def readall(self):
        data = super().readall()
        count(len(data))
        return data
def opened(file, mode="r", buffering=-1, *rest, **named):
    if mode != "rb" or buffering == 0:
        return first(file, mode, buffering, *rest, **named)
    return io.BufferedReader(Counted(file))
def counted_fromfile(*words, **named):
    data = fromfile(*words, **named)
    count(data.nbytes)
    return data
count(0)
io.open = builtins.open = opened
numpy.fromfile = counted_fromfile
'''


def watched(say: Say) -> Say:
    """The same Say, whose servers' reads can be `counted`."""
    if not SYSTEM:
        (folder := say.folder / "reads").mkdir()
        (folder / "sitecustomize.py").write_text(COUNTING)
        say.env |= {"GATE_READS": str(folder), "PYTHONPATH": os.pathsep.join([str(folder), say.env.get("PYTHONPATH", "")]).rstrip(os.pathsep)}
    return say


def counted(say: Say) -> tuple[int, int]:
    """The read calls the server has made so far, and the bytes they gave."""
    if not SYSTEM:
        calls, size = (say.folder / "reads" / str(say.pid)).read_text().split()
        return int(calls), int(size)
    found = dict(line.split(": ") for line in Path(f"/proc/{say.pid}/io").read_text().splitlines())
    return int(found["syscr"]), int(found["rchar"])
