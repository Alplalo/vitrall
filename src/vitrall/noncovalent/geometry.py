"""Points, distances, angles and planes, row by row: what the interactions are measured with."""
from __future__ import annotations

import numpy as np


def _none() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    return np.zeros(0, int), np.zeros(0, int), np.zeros(0)


def pairs(xa, xb, r: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """The pairs (i, j, d) with |xa[i] - xb[j]| <= r: the points of xb in cells of side r and, for each point of xa, the
    27 cells around it."""
    xa, xb = np.asarray(xa, dtype=float).reshape(-1, 3), np.asarray(xb, dtype=float).reshape(-1, 3)
    if not len(xa) or not len(xb):
        return _none()
    low = np.minimum(xa.min(axis=0), xb.min(axis=0))
    ca, cb = np.floor((xa - low) / r).astype(np.int64), np.floor((xb - low) / r).astype(np.int64)
    size = np.maximum(ca.max(axis=0), cb.max(axis=0)) + 3

    def key(cell):
        return ((cell[:, 0] + 1) * size[1] + (cell[:, 1] + 1)) * size[2] + (cell[:, 2] + 1)

    keys = key(cb)
    order = np.argsort(keys, kind="stable")
    keys = keys[order]
    found_i, found_j = [], []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                around = key(ca + np.array([dx, dy, dz]))
                i, at = _spread(np.searchsorted(keys, around, "left"), np.searchsorted(keys, around, "right"))
                if len(i):
                    found_i.append(i)
                    found_j.append(order[at])
    if not found_i:
        return _none()
    i, j = np.concatenate(found_i), np.concatenate(found_j)
    d = np.linalg.norm(xa[i] - xb[j], axis=1)
    near = d <= r
    return i[near], j[near], d[near]


def _spread(start, end) -> tuple[np.ndarray, np.ndarray]:
    """The rows k, each as many times as start[k]:end[k] has places, and those places."""
    count = end - start
    k = np.repeat(np.arange(len(start)), count)
    return k, np.repeat(start, count) + np.arange(len(k)) - np.repeat(np.cumsum(count) - count, count)


def joined(x, y) -> tuple[np.ndarray, np.ndarray]:
    """The pairs (i, j) with x[i] == y[j], two lists of integers, by i and, for each i, by j: a loop on y within one on x."""
    x, y = np.asarray(x, dtype=np.int64), np.asarray(y, dtype=np.int64)
    order = np.argsort(y, kind="stable")
    i, at = _spread(np.searchsorted(y[order], x, "left"), np.searchsorted(y[order], x, "right"))
    return i, order[at]


def angle(a, b, c) -> np.ndarray:
    """The angle a-b-c, in degrees."""
    u, v = a - b, c - b
    cosine = (u * v).sum(axis=1) / (np.linalg.norm(u, axis=1) * np.linalg.norm(v, axis=1) + 1e-12)
    return np.degrees(np.arccos(np.clip(cosine, -1.0, 1.0)))


def off_plane(points) -> float:
    """How far from their mean plane the farthest of these points is."""
    centred = points - points.mean(axis=0)
    return float(np.abs(centred @ np.linalg.svd(centred)[2][2]).max())


def planes(x, rings, which) -> tuple[np.ndarray, np.ndarray]:
    """The centre and the normal of each ring of `which`, those of the others left at 0."""
    centres, normals = np.zeros((len(rings), 3)), np.zeros((len(rings), 3))
    for size in (5, 6):
        k = [i for i in which if len(rings[i]) == size]
        if not k:
            continue
        points = x[np.array([rings[i] for i in k])]
        middle = points.mean(axis=1)
        centres[k] = middle
        normals[k] = np.linalg.svd(points - middle[:, None, :])[2][:, 2, :]
    return centres, normals


def off_axis(v, normal) -> np.ndarray:
    """How far v goes to the side of the axis `normal`."""
    return np.linalg.norm(v - (v * normal).sum(axis=1)[:, None] * normal, axis=1)
