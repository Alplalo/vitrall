"""Report key: poses. Every pose clicked in the list's order, then the best again, then ArrowDown and ArrowUp;
the label, the representation, and the camera framed on the first pose without clipping the scene."""
from __future__ import annotations

from .common import fail
from .fixtures import pose, receptor

NEEDS = frozenset({"poses"})


def check(report: dict, flags: frozenset[str]) -> None:
    import numpy as np

    # Vina lists its poses best first, so score order is file order.
    info = report.get("poses") or {}
    want = list(range(9)) + [0, 1, 0]
    if info.get("scene") != "dock" or info.get("count") != 9 or info.get("shown") != want:
        fail(f"the check's poses report is {info!r}; expected scene dock, count 9, shown {want}")
    if info.get("atoms") != 2005 + 13:
        fail(f"{info.get('atoms')} atoms drawn with a pose, expected the receptor's 2005 and the pose's 13")
    if not isinstance(info.get("max_pose_ms"), (int, float)) or info["max_pose_ms"] > 3000:
        fail(f"a pose took {info.get('max_pose_ms')} ms to show")
    expected = "pose 1 / 9 · benzamidine_vina_out model 1 · -6.10"
    if info.get("label") != expected:
        fail(f"the pose label reads {info.get('label')!r}, expected {expected!r}")
    if info.get("representation") != "licorice":
        fail(f"the representation with the poses is {info.get('representation')!r}, expected 'licorice'")
    # The camera looks at the first pose (opened with it, and kept since), and clips nothing of the scene.
    first = pose(0).positions.astype(np.float64)
    centre = (first.min(axis=0) + first.max(axis=0)) / 2
    target = np.asarray(info.get("target", [np.nan] * 3), dtype=np.float64)
    if not np.all(np.abs(target - centre) < 0.01):
        fail(f"the camera looks at {target.tolist()}, expected the first pose's centre {centre.round(3).tolist()}")
    both = np.vstack([receptor().positions.astype(np.float64), first])
    lo, hi = both.min(axis=0), both.max(axis=0)
    corners = np.array([[(hi if i & (1 << k) else lo)[k] for k in range(3)] for i in range(8)])
    reach = float(np.linalg.norm(corners - target, axis=1).max())
    if not isinstance(info.get("extent"), (int, float)) or info["extent"] < reach - 0.01:
        fail(f"the camera's extent {info.get('extent')} clips the scene: it must be at least {reach:.2f} Å")
    # Framed on the pose's box grown by 8 Å, from whatever direction: frame() never stands farther than
    # r + r * margin / tan(fov / 2), r the box's half-diagonal (fov 30°, margin 1.06). Framing the whole
    # receptor needs more than that from any direction.
    r = float(np.linalg.norm((first.max(axis=0) + 8) - (first.min(axis=0) - 8)) / 2)
    farthest = r + r * 1.06 / np.tan(np.radians(15)) + 0.5
    if not isinstance(info.get("distance"), (int, float)) or info["distance"] > farthest:
        fail(f"the camera stands {info.get('distance')} Å from the pose, more than the {farthest:.1f} Å "
             f"its box grown by 8 Å needs: it is not framed on the pose")
