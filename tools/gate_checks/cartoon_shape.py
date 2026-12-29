"""The gate `cartoon_shape [FILE...]`: the shape of the ribbon, measured on its mesh (core/cartoon.ts, run by node).

On an ideal helix, an ideal strand and a loop made here: a helix is a band 2.7 Å wide and 0.5 Å thick on a true cylinder,
as far from the axis between two CAs as at them, its width regular along the turn; a strand a flat band 2.7 Å wide and 0.5
Å thick, its last residue an arrow from 4.2 Å to the loop's own tube of 0.5 Å; a loop a round tube of 0.5 Å. Where one ends
and the next begins, half way between two residues, the shape changes at once, closed by a flat wall. On proteins too: the
surface is closed, faces outward and is shaded as it lies, the band passes through the CAs of helices and loops, no band
turns over from one step to the next, and DNA's tube is the one it was."""
from __future__ import annotations

import base64
import json
import math
import shutil
import subprocess
import tempfile
from pathlib import Path

from .common import ROOT, fail

MESH = """
import { readFileSync } from "node:fs";
const { cartoonMesh } = await import(process.argv[1] + "/web/src/core/cartoon.ts");
const { decodeScene } = await import(process.argv[1] + "/web/src/core/scene.ts");
const { secondaryStructure } = await import(process.argv[1] + "/web/src/core/secondary.ts");
const out = {}, pack = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
for (const [name, path, codes] of JSON.parse(readFileSync(0, "utf8"))) {
  const file = readFileSync(path);
  const scene = decodeScene(file.buffer.slice(file.byteOffset, file.byteOffset + file.length)), R = scene.header.residues;
  const ss = codes ?? secondaryStructure(scene), one = new Uint8Array(R).fill(1), none = new Uint32Array(R);
  let mesh, best = Infinity;
  for (let k = 0; k < 8; k++) {
    const t = performance.now();
    mesh = cartoonMesh(scene, scene.positions, ss, one, none);
    best = Math.min(best, performance.now() - t);
  }
  out[name] = { ms: best, codes: Array.from(ss), positions: pack(mesh.positions), normals: pack(mesh.normals),
    indices: pack(mesh.indices), residues: pack(mesh.residues), drawn: Array.from(mesh.drawn) };
}
console.log(JSON.stringify(out));
"""
RISE, TURN, RADIUS = 1.5, math.radians(100), 2.3  # an α-helix's, a residue; its CAs' radius (Å)
WIDTH, THICK, BASE = 2.7, 0.5, 4.2


def helix(n: int):
    """The N, CA, C and O of n residues of an α-helix along z (φ −57°, ψ −47°: the atoms' cylinder coordinates)."""
    import numpy as np
    out = []
    for k in range(n):
        for r, turn, z in ((1.55, -28, -.87), (RADIUS, 0, 0), (1.66, 27, 1.11), (2.03, 20, 2.30)):
            a = k * TURN + math.radians(turn)
            out.append((r * math.cos(a), r * math.sin(a), k * RISE + z))
    return np.array(out)


def strand(n: int):
    """n residues along x, pleated in z, their C=O along y by turns."""
    import numpy as np
    out = []
    for k in range(n):
        up = .85 if k % 2 else -.85
        c = (3.3 * k + 1.2, 0, up / 3)
        out += [(3.3 * k - 1.2, 0, up / 3), (3.3 * k, 0, up), c, (c[0], 1.23 if k % 2 else -1.23, c[2])]
    return np.array(out)


def write_scene(path: Path, atoms) -> None:
    import numpy as np
    from vitrall import scene
    from vitrall.model import Structure
    r = len(atoms) // 4
    path.write_bytes(scene.encode(Structure(
        title=path.stem, names=np.array(["N", "CA", "C", "O"] * r), elements=np.array([7, 6, 6, 8] * r, np.uint8),
        residue_index=np.repeat(np.arange(r, dtype=np.int32), 4), residue_names=np.array(["ALA"] * r),
        residue_numbers=np.arange(1, r + 1, dtype=np.int32), chains=np.array(["A"] * r),
        positions=np.asarray(atoms, np.float32), bonds=np.zeros((0, 2), np.int32))))


def sampled(mesh: dict, side: int = 6):
    """Points spread over every triangle: where each lies, its shaded normal, its face's own and its residue."""
    import numpy as np
    p, n, t = mesh["positions"], mesh["normals"], mesh["indices"]
    steps = [(i / side, j / side) for i in range(side + 1) for j in range(side + 1 - i)]
    a = np.array([(1 - u - v, u, v) for u, v in steps])
    face = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    area = np.linalg.norm(face, axis=1)
    t, face = t[area > 1e-6], face[area > 1e-6] / area[area > 1e-6, None]
    points = np.einsum("sk,tkc->tsc", a, p[t])
    normals = np.einsum("sk,tkc->tsc", a, n[t])
    return points.reshape(-1, 3), normals.reshape(-1, 3), np.repeat(face, len(a), axis=0), \
        np.repeat(mesh["residues"][t[:, 0]], len(a))


def check_helix(mesh: dict) -> None:
    """18 residues of helix (2 to 19) between two of loop at each end, about the z axis."""
    import numpy as np
    p, _, face, owner = sampled(mesh)
    turned = np.arctan2(p[:, 1], p[:, 0])
    inner = (owner >= 6) & (owner <= 15)
    r = np.hypot(p[:, 0], p[:, 1])
    bins = (np.degrees(turned) % 360 // 10).astype(int)
    if len(np.unique(bins[inner])) < 36:
        fail("cartoon_shape: an ideal helix's band is missing at some angles")
    outer = np.array([r[inner & (bins == b)].max() for b in range(36)])
    within = np.array([r[inner & (bins == b)].min() for b in range(36)])
    if abs(outer - RADIUS - THICK / 2).max() > .06 or abs(within - RADIUS + THICK / 2).max() > .06:
        fail(f"cartoon_shape: an ideal helix's band lies between {within.min():.2f} and {within.max():.2f} Å from the axis on "
             f"its inner side, {outer.min():.2f} and {outer.max():.2f} Å on its outer one: a cylinder has {RADIUS - THICK / 2} and "
             f"{RADIUS + THICK / 2} all round")
    # Unrolled: the height over the helix's own line, at each angle along the chain.
    along = p[:, 2] / RISE  # which residue it is near, to tell the turns apart
    k = (np.arctan2(p[:, 1], p[:, 0]) - along * TURN) / (2 * math.pi)
    angle = np.arctan2(p[:, 1], p[:, 0]) - 2 * math.pi * np.round(k)
    height = p[:, 2] - angle / TURN * RISE
    keep = inner & (angle / TURN > 6) & (angle / TURN < 15)
    cut = (angle[keep] / TURN * 6).astype(int)
    top, low = (np.array([f(height[keep][cut == c]) for c in np.unique(cut)]) for f in (np.max, np.min))
    tall = WIDTH / math.cos(math.atan(RISE / (RADIUS * TURN)))
    if np.ptp(top) > .12 or np.ptp(low) > .12 or abs((top - low).mean() - tall) > .15:
        fail(f"cartoon_shape: along an ideal helix the band's edges wander {np.ptp(top):.2f} and {np.ptp(low):.2f} Å, and it is "
             f"{(top - low).mean():.2f} Å tall, not {tall:.2f}")
    check_ends(mesh, "helix", [(1.5, 1), (19.5, -1)], WIDTH * THICK)


def check_ends(mesh: dict, what: str, ends, area: float) -> None:
    """A flat wall at each end, facing away from the band, of the band's section but for the loop's (0.2 Å²)."""
    import numpy as np
    p, n, t = mesh["positions"], mesh["normals"], mesh["indices"]
    face = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]) / 2
    size = np.linalg.norm(face, axis=1)
    for at, sign in ends:
        half = {int(at - .5), int(at + .5)}
        near = np.isin(mesh["residues"][t[:, 0]], list(half)) & (size > 1e-7)
        a, b = mesh["cas"][int(at - .5)], mesh["cas"][int(at + .5)]
        flat = near & (np.abs(n[t[:, 0]] - n[t[:, 1]]).max(1) < 1e-4) & (np.abs(n[t[:, 0]] - n[t[:, 2]]).max(1) < 1e-4) & (
            np.abs(np.einsum("tc,tc->t", face, n[t[:, 0]]) / np.maximum(size, 1e-9) - 1) < 1e-3) & (
            -sign * (n[t[:, 0]] @ ((b - a) / np.linalg.norm(b - a))) > .6)
        got = float(size[flat].sum())
        if not .75 * (area - .2) < got < 1.1 * area:
            fail(f"cartoon_shape: the {what} has no flat wall between residues {int(at - .5) + 1} and {int(at + .5) + 1}: "
                 f"{got:.2f} Å² faces that way, not {area - .2:.2f}")


def check_strand(mesh: dict) -> None:
    """Residues 3 to 10 a strand along x, its width along y, between loops of three; residue 10 (from 0) the arrow."""
    import numpy as np
    p, n, face, owner = sampled(mesh)
    x = p[:, 0] / 3.3

    def across(lo: float, hi: float, axis: int) -> float:
        there = p[(x > lo) & (x < hi)][:, axis]
        return float(np.ptp(there)) if len(there) else 0.0
    for k in np.arange(3.6, 9.3, .3):
        if abs(across(k, k + .1, 1) - WIDTH) > .1:
            fail(f"cartoon_shape: a strand is {across(k, k + .1, 1):.2f} Å wide at residue {k:.1f}, not {WIDTH}")
    if not across(9.38, 9.46, 1) < WIDTH + .1 or not across(9.54, 9.6, 1) > BASE - .3:
        fail(f"cartoon_shape: before the arrow the strand is {across(9.38, 9.46, 1):.2f} Å wide, {WIDTH} is right; at its base "
             f"the arrow is {across(9.54, 9.6, 1):.2f} Å, {BASE} is right")
    for f in (.25, .5, .75, .97):
        want, got = BASE + (THICK - BASE) * f, across(9.5 + f - .01, 9.5 + f + .01, 1)
        if abs(got - want) > .15:
            fail(f"cartoon_shape: {f:.0%} along the arrow it is {got:.2f} Å wide, not {want:.2f}")
    edge = (x > 9.6) & (x < 10.3) & (np.abs(face[:, 1]) > .7)  # the arrow's edges look forward as they narrow
    off = np.degrees(np.arccos(np.clip(np.einsum("ij,ij->i", n[edge], face[edge]) / np.linalg.norm(n[edge], axis=1), -1, 1)))
    if not edge.any() or np.median(off) > 12:
        fail(f"cartoon_shape: the arrow's edges are shaded {np.median(off) if edge.any() else 180:.0f}° off their faces")
    # Flat: its broad faces are shaded as one plane, and as thick everywhere.
    broad = (x > 5) & (x < 8) & (np.abs(p[:, 1]) < 1.1) & (np.abs(face[:, 2]) > .9)
    off = np.degrees(np.arccos(np.clip(np.einsum("ij,ij->i", n[broad], face[broad]) / np.linalg.norm(n[broad], axis=1), -1, 1)))
    if off.max() > 6:
        fail(f"cartoon_shape: a strand's flat face is shaded up to {off.max():.0f}° off its plane")
    for k in np.arange(5, 8, .5):
        if abs(across(k, k + .03, 2) - THICK) > .12:
            fail(f"cartoon_shape: a strand is {across(k, k + .03, 2):.2f} Å thick at residue {k}, not {THICK}")
    for axis in (1, 2):
        if abs(across(12.0, 12.05, axis) - THICK) > .12:
            fail(f"cartoon_shape: a loop is {across(12.0, 12.05, axis):.2f} Å across, not {THICK}")
    check_ends(mesh, "strand", [(2.5, 1)], WIDTH * THICK)


def check_surface(name: str, mesh: dict) -> str:
    """Closed, outward, shaded as it lies, no band turned over; through the CAs of helices and loops."""
    import numpy as np
    p, n, t = mesh["positions"], mesh["normals"], mesh["indices"]
    if abs(np.linalg.norm(n, axis=1) - 1).max() > 1e-3:
        fail(f"cartoon_shape: {name}: a normal is not of length 1")
    _, place = np.unique(np.round(p, 3), axis=0, return_inverse=True)
    q = place.reshape(-1)[t]
    edges = np.concatenate([q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 0]]])
    edges = edges[edges[:, 0] != edges[:, 1]]
    low, high = edges.min(1), edges.max(1)
    keys, where = np.unique(low * (len(p) + 1) + high, return_inverse=True)
    if (open_ := int((np.bincount(where.reshape(-1), np.where(edges[:, 0] < edges[:, 1], 1, -1)) != 0).sum())) > len(keys) / 5000:
        fail(f"cartoon_shape: {name}: the surface is open along {open_} of {len(keys)} edges")
    face = np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])
    size = np.linalg.norm(face, axis=1)
    ok = size > 1e-6
    angle = np.degrees(np.arccos(np.clip(np.einsum("tkc,tc->tk", n[t[ok]], face[ok] / size[ok, None]), -1, 1))).max(1)
    order = np.argsort(angle)
    total = np.cumsum(size[ok][order]) / size[ok].sum()
    half, most = (float(angle[order][np.searchsorted(total, f)]) for f in (.5, .95))
    inward = float(size[ok][angle > 90].sum() / size[ok].sum())
    if inward > .0005 or half > 17 or most > 28:
        fail(f"cartoon_shape: {name}: {inward:.2%} of the surface faces inward, and the shading is {half:.0f}° off the faces at "
             f"the middle of it, {most:.0f}° at 95%: at most 0.05%, 17° and 28°")
    # The curve goes through the CAs: a CA is half the band's thickness from its nearest face.
    codes, worst, of = np.array(mesh["codes"]), 0.0, mesh["residues"][t[:, 0]]
    spread = np.array([(1 - (i + j) / 6, i / 6, j / 6) for i in range(7) for j in range(7 - i)])
    inside = [k for k in range(1, len(codes) - 1) if mesh["drawn"][k] and codes[k] in (1, 3) and codes[k - 1] == codes[k] == codes[k + 1]]
    for k in inside:
        points = np.einsum("sk,tkc->tsc", spread, p[t[of == k]]).reshape(-1, 3)
        worst = max(worst, float(np.linalg.norm(points - mesh["cas"][k], axis=1).min()))
    if worst > .4:
        fail(f"cartoon_shape: {name}: the ribbon passes {worst:.2f} Å away from a helix's or a loop's CA")
    return f"{name} {half:.0f}°/{most:.0f}°"


def check_dna(mesh: dict, guides) -> None:
    import numpy as np
    for k in range(2, 10):
        d = np.linalg.norm(mesh["positions"][mesh["residues"] == k] - guides[k], axis=1)
        if abs(np.sort(d)[:8].mean() - .9) > .03:
            fail(f"cartoon_shape: DNA's tube is {np.sort(d)[:8].mean():.2f} Å from a P, not 0.9")


def turn(n: int):
    """n residues of a loop on a circle of 2.9 Å, 82° apart, their C=O across it: as tight a turn as a hairpin's."""
    import numpy as np
    out = []
    for k in range(n):
        for r, off, z in ((2.9, -25, .3), (2.9, 0, 0), (2.9, 25, .3), (2.9, 25, 1.5)):
            a = math.radians(82 * k + off)
            out.append((r * math.cos(a), r * math.sin(a), z))
    return np.array(out)


def check_turn(mesh: dict) -> None:
    """The turn's tube follows its circle, between its residues as at them."""
    import numpy as np
    p, _, _, owner = sampled(mesh)
    inner = owner == 2
    angle = np.degrees(np.arctan2(p[inner, 1], p[inner, 0])) % 360 // 8
    r = np.hypot(p[inner, 0], p[inner, 1])
    outer = np.array([r[angle == a].max() for a in np.unique(angle)])
    if np.ptp(outer) > .12:
        fail(f"cartoon_shape: a loop's tight turn lies {outer.min():.2f} to {outer.max():.2f} Å from its circle's middle: not round")


def check(gates, *files: Path) -> None:
    gates.own_import()
    import numpy as np
    from vitrall import scene
    from vitrall.readers.mmcif import read_mmcif
    from vitrall.readers.pdb import read_pdb
    folder = Path(tempfile.mkdtemp(prefix="vitrall-cartoon-"))
    try:
        write_scene(folder / "helix.vtrl", helix(22))
        write_scene(folder / "strand.vtrl", strand(14))
        write_scene(folder / "turn.vtrl", turn(5))
        asked = [["helix", str(folder / "helix.vtrl"), [3, 3, *[1] * 18, 3, 3]],
                 ["strand", str(folder / "strand.vtrl"), [3] * 3 + [2] * 8 + [3] * 3], ["turn", str(folder / "turn.vtrl"), [3] * 5]]
        data = ROOT / "tests" / "data" / "pdb"
        for f in (*(data / f"{n}.pdb" for n in ("4HHB", "3PTB", "6LU7", "1BNA")), *files):
            (folder / f"{f.stem}.vtrl").write_bytes(scene.encode((read_mmcif if f.suffix == ".cif" else read_pdb)(f)))
            asked.append([f.stem, str(folder / f"{f.stem}.vtrl"), None])
        done = subprocess.run([gates.node(), "--input-type=module", "-e", MESH, str(ROOT)],
                              input=json.dumps(asked), capture_output=True, text=True, timeout=120)
        if done.returncode:
            fail(f"cartoon_shape: the mesh cannot be made: {done.stderr[-600:]}")
        meshes = json.loads(done.stdout)
        for name, mesh in meshes.items():
            for key, kind, width in (("positions", "<f4", 3), ("normals", "<f4", 3), ("indices", "<u4", 3), ("residues", "<u4", 0)):
                a = np.frombuffer(base64.b64decode(mesh[key]), kind)
                mesh[key] = a.reshape(-1, 3).astype(float if kind == "<f4" else int) if width else a
            header, arrays = scene.decode((folder / f"{name}.vtrl").read_bytes())
            table = header["names"]["atoms"]
            mesh["cas"] = np.full((header["residues"], 3), np.nan)
            for wanted in ("CA", "P"):
                if wanted in table:
                    pick = np.flatnonzero(arrays["atom_names"] == table.index(wanted))
                    mesh["cas"][arrays["residue_index"][pick]] = arrays["positions"][pick]
        check_helix(meshes["helix"])
        check_strand(meshes["strand"])
        check_turn(meshes["turn"])
        check_dna(meshes["1BNA"], meshes["1BNA"]["cas"])
        said = [check_surface(n, m) for n, m in meshes.items() if n != "1BNA"]
        print("cartoon_shape: the ideal helix on its cylinder, the strand flat with its arrow, walls at their ends; shading off "
              "the faces (middle, 95%): " + ", ".join(said))
        residues = sum(meshes["4HHB"]["drawn"])
        if (per := meshes["4HHB"]["ms"] / residues * 1000) > 80:
            fail(f"cartoon_shape: the mesh takes {per:.0f} ms for 1,000 residues: a trajectory makes it at every frame")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
