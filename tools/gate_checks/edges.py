"""Report key: edges. The image's edges are smoothed: drawn with the last pass that smooths stair-steps along edges,
the view comes closer to a render at twice the resolution averaged down (2×2 pixels into one), on the pixels of its
edges, and comes no further from it elsewhere. Checked here with numpy on the crops the check posts, all of
the zoomed membrane at one camera: drawn without the pass (plain), with it (smooth, and again), and the reference at
twice the size without it."""
from __future__ import annotations

import base64

from .common import fail

NEEDS: frozenset[str] = frozenset()

SIZE = 256  # the crops' side; the reference's is twice it
EDGE = 40  # a reference pixel is on an edge when its 3×3 spans more than this (mean of the channels, 0-255)
OFF = 24  # a pixel is off the reference: some channel by more than this
FAR = 48  # far off
FLOOR = 0.05  # the plain image must be off on at least this share of the edge pixels: the probe sees stair-steps
GAIN = 1.6  # the smoothed image is off on at least this many times fewer edge pixels
FAR_GAIN = 2.0  # and far off on this many times fewer (or on at most FAR_ALLOWED)
FAR_ALLOWED = 0.002
KEPT = 8  # off the edges, a pixel is off the reference by more than this
KEPT_ALLOWED = 0.01  # off the edges, the smoothed image may be off on at most this share more than the plain one


def _pixels(text: str, side: int):
    import numpy as np

    raw = np.frombuffer(base64.b64decode(text), dtype=np.uint8)
    if raw.size != side * side * 4:
        fail(f"edges: a crop has {raw.size} bytes, expected {side * side * 4}")
    return raw.reshape(side, side, 4)[:, :, :3].astype(np.float64)


def check(report: dict, flags: frozenset[str]) -> None:
    import numpy as np

    edges = report.get("edges")
    if not isinstance(edges, dict):
        fail(f"no edges in the report: {edges!r}")
    if edges.get("size") != SIZE:
        fail(f"edges: crop size {edges.get('size')!r}, expected {SIZE}")
    for key in ("plain", "smooth", "again", "reference"):
        if not isinstance(edges.get(key), str):
            fail(f"edges: no {key} crop")
    if edges["again"] != edges["smooth"]:
        fail("edges: the smoothed render drawn twice gave different bytes (renders must be reproducible)")
    plain, smooth = _pixels(edges["plain"], SIZE), _pixels(edges["smooth"], SIZE)
    reference = _pixels(edges["reference"], 2 * SIZE).reshape(SIZE, 2, SIZE, 2, 3).mean(axis=(1, 3))
    mean = np.pad(reference.mean(axis=2), 1, mode="edge")
    window = np.stack([mean[y:y + SIZE, x:x + SIZE] for y in range(3) for x in range(3)])
    on_edge = (window.max(0) - window.min(0)) > EDGE
    if int(on_edge.sum()) < 500:
        fail(f"edges: only {int(on_edge.sum())} edge pixels in the crop to measure on")

    def shares(image) -> tuple[float, float]:
        d = np.abs(image - reference).max(axis=2)[on_edge]
        return float((d > OFF).mean()), float((d > FAR).mean())

    p_off, p_far = shares(plain)
    s_off, s_far = shares(smooth)
    def elsewhere(image) -> float:
        return float((np.abs(image - reference).max(axis=2)[~on_edge] > KEPT).mean())

    p_else, s_else = elsewhere(plain), elsewhere(smooth)
    print(f"edges: {int(on_edge.sum())} edge pixels; off the reference (>{OFF} / >{FAR}): plain {p_off:.2%} / "
          f"{p_far:.2%}, smooth {s_off:.2%} / {s_far:.2%}; off the edges (>{KEPT}): plain {p_else:.2%}, "
          f"smooth {s_else:.2%}", flush=True)
    if p_off < FLOOR:
        fail(f"edges: the plain image is off the reference on only {p_off:.2%} of the edge pixels "
             f"(at least {FLOOR:.0%} expected): the probe shows no stair-steps")
    if s_off > p_off / GAIN:
        fail(f"edges: the smoothed image is off on {s_off:.2%} of the edge pixels, the plain one on {p_off:.2%}: "
             f"at most {p_off / GAIN:.2%} expected")
    if s_far > max(p_far / FAR_GAIN, FAR_ALLOWED):
        fail(f"edges: the smoothed image is far off on {s_far:.2%} of the edge pixels, the plain one on {p_far:.2%}: "
             f"at most {max(p_far / FAR_GAIN, FAR_ALLOWED):.2%} expected")
    if s_else > p_else + KEPT_ALLOWED:
        fail(f"edges: off the edges the smoothed image is off the reference on {s_else:.2%} of the pixels, the plain "
             f"one on {p_else:.2%}: at most {p_else + KEPT_ALLOWED:.2%} expected")
