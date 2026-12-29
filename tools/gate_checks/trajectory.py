"""Report key: trajectory. The slider went through the synthetic trajectory's frames in order, then back to frame 0, and
Play drew frames for a second. What it drew, and in what order, is the gate `playback`'s, which looks at the pixels."""
from __future__ import annotations

from .common import FRAMES, fail

NEEDS = frozenset({"trajectory"})
PLAYED = 3  # frames drawn in a second of Play at 30 fps, at least: a slow machine passes, a Play that stops does not


def check(report: dict, flags: frozenset[str]) -> None:
    info = report.get("trajectory") or {}
    shown = info.get("shown", [])
    if info.get("frames") != FRAMES or info.get("scene") != "membrane_md":
        fail(f"the check's trajectory report is {info!r}")
    played = [f for f in shown[:-1]]
    if played != sorted(set(played)) or set(range(FRAMES)) - set(played) or shown[-1:] != [0]:
        fail(f"frames shown {shown}: expected every frame 0..{FRAMES - 1} in order, then 0")
    if not isinstance(info.get("max_frame_ms"), (int, float)) or info["max_frame_ms"] > 3000:
        fail(f"a frame took {info.get('max_frame_ms')} ms to show")
    if type(info.get("played")) is not int or info["played"] < PLAYED:
        fail(f"a second of Play at 30 fps drew {info.get('played')!r} frames, at least {PLAYED} expected")
    expected = f"frame 1 / {FRAMES} · 0.0 ps"
    if info.get("label") != expected:
        fail(f"the frame label reads {info.get('label')!r} at frame 0, expected {expected!r}")
