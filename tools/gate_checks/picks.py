"""Report key: picks. Each click picked the atom the gate's own ray cast finds, on its sphere or on its half of a stick, labelled
it, and Escape cleared it: on the membrane as it opens and, with poses, on the docking after the pose browsing. A click on nothing,
but within a few pixels of something, may pick it: the gate `clicked` says when."""
from __future__ import annotations

from .common import fail
from .fixtures import dock_structure, drawn_radii, label, membrane, receptor

NEEDS: frozenset[str] = frozenset()


# The radius of the sticks by representation (Å), and how near a click on nothing may still be on something, CSS pixels.
STICK = {"licorice": 0.24, "ballstick": 0.16}
BESIDE = 8


def expected_pick(session: dict, x: float, y: float, positions, radii, bonds):
    """The atom a click at (x, y) CSS pixels must pick, ray-cast here from the camera the view reported: the
    nearest sphere hit in front of the near plane (lower index on a tie), or the nearer atom of a stick hit before it;
    None for nothing hit, and "beside" when something drawn is within BESIDE pixels then."""
    import numpy as np

    cam = session["camera"]
    qx, qy, qz, qw = cam["rotation"]
    r = np.array([[1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw)],
                  [2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw)],
                  [2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)]])
    eye = np.asarray(cam["target"], dtype=np.float64) + r.T @ np.array([0.0, 0.0, cam["distance"]])
    width, height = session["css"]
    tan = np.tan(cam["fovY"] / 2)
    local = np.array([(2 * x / width - 1) * tan * session["aspect"], (1 - 2 * y / height) * tan, -1.0])
    d = r.T @ local
    d /= np.linalg.norm(d)
    forward = r.T @ np.array([0.0, 0.0, -1.0])
    oc = eye[None, :] - positions
    b = oc @ d
    c = np.einsum("ij,ij->i", oc, oc) - radii * radii
    h = b * b - c
    t = -b - np.sqrt(np.maximum(h, 0))
    hit = (radii > 0) & (h >= 0) & (t * (d @ forward) >= cam["near"])
    at = np.where(hit, t, np.inf)
    first = int(np.argmin(at)) if hit.any() else None
    stick = STICK.get(session["style"]["representation"], 0.0)
    pairs = bonds[(radii[bonds] > 0).all(1)] if stick else bonds[:0]
    a, axis = positions[pairs[:, 0]], positions[pairs[:, 1]] - positions[pairs[:, 0]]
    long = np.linalg.norm(axis, axis=1)
    pairs, a, axis, long = (v[(long > 1e-4) & (long <= 6)] for v in (pairs, a, axis, long))
    axis = axis / long[:, None]
    o = eye[None, :] - a
    du, ou = axis @ d, np.einsum("ij,ij->i", o, axis)
    A, B = 1 - du * du, o @ d - ou * du
    C = np.einsum("ij,ij->i", o, o) - ou * ou - stick * stick
    h2 = B * B - A * C
    tube = (-B - np.sqrt(np.maximum(h2, 0))) / np.maximum(A, 1e-12)
    s = ou + tube * du
    on = (A > 1e-9) & (h2 >= 0) & (s >= 0) & (s <= long) & (tube * (d @ forward) >= cam["near"])
    if on.any() and (first is None or np.where(on, tube, np.inf).min() < at[first]):
        k = int(np.argmin(np.where(on, tube, np.inf)))
        first = int(pairs[k][0] if s[k] < long[k] / 2 else pairs[k][1])
    if first is not None:
        return first
    # Nothing is hit: how far, in pixels, the nearest sphere's or stick's edge is where it is drawn.
    scale = height / 2 / tan

    def flat(points):
        depth = (points - eye) @ forward
        across = (points - eye) @ r.T
        return np.stack([across[:, 0], -across[:, 1]], 1) * (scale / np.maximum(depth, 1e-6))[:, None], depth

    here = np.array([(x - width / 2) * session["aspect"] * height / width, y - height / 2])
    where, depth = flat(positions)
    seen = (radii > 0) & (depth >= cam["near"])
    gaps = [np.linalg.norm(where - here, axis=1)[seen] - (radii * scale / np.maximum(depth, 1e-6))[seen]]
    if len(pairs):
        p, q = where[pairs[:, 0]], where[pairs[:, 1]]
        along = np.clip(np.einsum("ij,ij->i", here - p, q - p) / np.maximum(((q - p) ** 2).sum(1), 1e-9), 0, 1)
        gaps.append((np.linalg.norm(p + along[:, None] * (q - p) - here, axis=1)
                     - stick * scale / np.maximum(depth[pairs[:, 0]], 1e-6))[seen[pairs].all(1)])
    return "beside" if min((g.min() for g in gaps if len(g)), default=np.inf) <= BESIDE else None


def check_picks(session: dict, structure, name: str) -> None:
    import numpy as np

    if session.get("scene") != name:
        fail(f"the picks were made on {session.get('scene')!r}, expected {name!r}")
    positions = structure.positions.astype(np.float64)
    radii = drawn_radii(structure, session["style"])
    hits = 0
    for click in session["clicks"]:
        want = expected_pick(session, click["x"], click["y"], positions, radii, structure.bonds.astype(np.int64))
        if want == "beside":
            continue
        if click["atom"] != want:
            fail(f"{name}: a click at ({click['x']:.1f}, {click['y']:.1f}) picked {click['atom']}, the ray hits {want}")
        want_label = label(structure, want) if want is not None else None
        if click["label"] != want_label or click["tag"] != want_label:
            fail(f"{name}: the click on atom {want} shows label {click['label']!r} and tag {click['tag']!r}, "
                 f"expected {want_label!r} for both")
        if want is not None and want_label not in (click.get("panel") or ""):
            fail(f"{name}: the panel reads {click.get('panel')!r} after picking {want_label!r}")
        hits += want is not None
    if hits < 3:
        fail(f"{name}: only {hits} clicks hit an atom; the check must click where atoms are")
    if session.get("cleared") is not True:
        fail(f"{name}: Escape did not clear the pick: {session.get('cleared')!r}")


def check(report: dict, flags: frozenset[str]) -> None:
    picks = {s.get("scene"): s for s in report.get("picks") or []}
    check_picks(picks.get("membrane") or {"scene": None}, membrane(), "membrane")
    if "poses" in flags:
        session = picks.get("dock") or {"scene": None}
        check_picks(session, dock_structure(0), "dock")
        if not any(c["atom"] is not None and c["atom"] >= receptor().atom_count for c in session["clicks"]):
            fail("dock: no click picked an atom of the pose")
