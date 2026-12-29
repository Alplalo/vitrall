"""Report key: motion_ao. The shading stays steady while the camera turns: the ambient occlusion a turning view draws
is close to the one it settles to once still, instead of a single frame's noisy estimate. Checked here with numpy on
the three crops the check posts, all at the same final camera on the membrane: the last frame of a turn drawn with
the occlusion's history carried along (moving), the same turn drawn as the view drew it before the history was
carried, each frame starting again (reset), and a still render settled from scratch (still)."""
from __future__ import annotations

import base64

from .common import fail

NEEDS: frozenset[str] = frozenset()

SIZE = 256  # the crops' side
STEPS = 24  # the turn's frames after the first
DRAG = 6  # pixels of horizontal drag per frame, on the render's height
NOTICED = 8  # a pixel differs: some channel off by more than this (0-255)
STRONG = 20  # a pixel differs strongly
FLOOR = 0.02  # the reset turn must differ from the still render on at least this share of pixels: the probe sees it
GAIN = 2.5  # the moving turn differs on at most this many times fewer pixels than the reset one
STRONG_GAIN = 4.0  # and strongly on this many times fewer
STRONG_ALLOWED = 0.0005  # (or on at most this share, when the reset turn's strong share is already that small)


def _pixels(text: str):
    import numpy as np

    raw = np.frombuffer(base64.b64decode(text), dtype=np.uint8)
    if raw.size != SIZE * SIZE * 4:
        fail(f"motion_ao: a crop has {raw.size} bytes, expected {SIZE * SIZE * 4}")
    return raw.reshape(SIZE, SIZE, 4)[:, :, :3].astype(np.int32)


def _shares(a, b) -> tuple[float, float]:
    import numpy as np

    d = np.abs(a - b).max(axis=2)
    return float((d > NOTICED).mean()), float((d > STRONG).mean())


def check(report: dict, flags: frozenset[str]) -> None:
    motion = report.get("motion_ao")
    if not isinstance(motion, dict):
        fail(f"no motion_ao in the report: {motion!r}")
    if motion.get("size") != SIZE or motion.get("steps") != STEPS or motion.get("drag") != DRAG:
        fail(f"motion_ao: size {motion.get('size')}, steps {motion.get('steps')}, drag {motion.get('drag')}; "
             f"expected {SIZE}, {STEPS}, {DRAG}")
    cap = motion.get("cap")
    if not isinstance(cap, int) or not 1 <= cap <= 64:
        fail(f"motion_ao: the history cap {cap!r} is not a whole number from 1 to 64")
    for key in ("moving", "reset", "still", "again"):
        if not isinstance(motion.get(key), str):
            fail(f"motion_ao: no {key} crop")
    if motion["again"] != motion["moving"]:
        fail("motion_ao: the moving turn drawn twice gave different bytes (renders must be reproducible)")
    moving, reset, still = (_pixels(motion[k]) for k in ("moving", "reset", "still"))
    m8, m20 = _shares(moving, still)
    r8, r20 = _shares(reset, still)
    print(f"motion_ao: cap {cap}; differing from the still render (>{NOTICED} / >{STRONG}): "
          f"reset {r8:.2%} / {r20:.2%}, moving {m8:.2%} / {m20:.2%}", flush=True)
    if r8 < FLOOR:
        fail(f"motion_ao: the reset turn differs from the still render on only {r8:.2%} of pixels "
             f"(at least {FLOOR:.0%} expected): the probe does not show the unsteady shading")
    if m8 > r8 / GAIN:
        fail(f"motion_ao: the moving turn differs on {m8:.2%} of pixels, the reset one on {r8:.2%}: "
             f"at most {r8 / GAIN:.2%} expected")
    if m20 > max(r20 / STRONG_GAIN, STRONG_ALLOWED):
        fail(f"motion_ao: the moving turn differs strongly on {m20:.2%} of pixels, the reset one on {r20:.2%}: "
             f"at most {max(r20 / STRONG_GAIN, STRONG_ALLOWED):.2%} expected")
