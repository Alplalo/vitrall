"""What the gates and their report checks share: the failure, the checkout's paths and the fixtures' sizes."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path.cwd()  # the gates run from the root of a checkout
HOME = Path(os.environ.get("HOME", str(Path.home())))
AMBER = HOME / "amber"
TOPOLOGY = AMBER / "step5_input.parm7"
RESTART = AMBER / "step7_800.rst7"
POSE_FIXTURES = Path("tests") / "data" / "poses"  # tools/make_pose_fixtures.py: benzamidine docked into 3PTB
BENZENE = ROOT / "tests" / "data" / "benzene_def2svp.molden"
FRAMES = 12  # frames of the synthetic trajectory the gpu gate plays
SHIFT = 0.25  # Å along x from one of its frames to the next


class GateFailure(Exception):
    pass


def fail(message: str) -> None:
    raise GateFailure(message)


def use_checkout() -> None:
    """Import vitrall from this checkout's src/, not from an installed copy."""
    src = str(ROOT / "src")
    if sys.path[:1] != [src]:
        sys.path.insert(0, src)


def read_png(path) -> "np.ndarray":
    """An 8-bit, non-interlaced RGB or RGBA PNG as a (height, width, channels) uint8 array (stdlib zlib, numpy)."""
    import struct
    import zlib

    import numpy as np

    data = Path(path).read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        fail(f"{path} is not a PNG")
    at, idat, width = 8, bytearray(), 0
    while at < len(data):
        length, kind = struct.unpack(">I4s", data[at:at + 8])
        chunk = data[at + 8:at + 8 + length]
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
            if depth != 8 or color not in (2, 6) or interlace:
                fail(f"{path}: PNG depth {depth}, colour type {color}, interlace {interlace}: only 8-bit RGB(A)")
            channels = 3 if color == 2 else 4
        elif kind == b"IDAT":
            idat += chunk
        at += 12 + length
    raw = np.frombuffer(zlib.decompress(bytes(idat)), dtype=np.uint8)
    stride = width * channels
    rows = raw.reshape(height, stride + 1)
    out = np.zeros((height, stride), dtype=np.int32)
    previous = np.zeros(stride, dtype=np.int32)
    for y in range(height):
        kind, line = rows[y, 0], rows[y, 1:].astype(np.int32)
        if kind == 0:
            cur = line
        elif kind == 2:
            cur = (line + previous) & 255
        else:  # 1 sub, 3 average, 4 paeth: sequential along the row
            cur = np.zeros(stride, dtype=np.int32)
            for x in range(stride):
                left = cur[x - channels] if x >= channels else 0
                up = previous[x]
                if kind == 1:
                    predictor = left
                elif kind == 3:
                    predictor = (left + up) >> 1
                else:
                    corner = previous[x - channels] if x >= channels else 0
                    p = left + up - corner
                    pa, pb, pc = abs(p - left), abs(p - up), abs(p - corner)
                    predictor = left if pa <= pb and pa <= pc else (up if pb <= pc else corner)
                cur[x] = (line[x] + predictor) & 255
        out[y] = cur
        previous = cur
    return out.astype(np.uint8).reshape(height, width, channels)
