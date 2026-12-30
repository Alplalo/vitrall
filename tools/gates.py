"""Vitrall's gates: each subcommand passes (exit 0) or fails with a reason.

Run from the root of a checkout:

    python tools/gates.py unit       Python tests, importing this checkout's src/
    python tools/gates.py web        type check, view tests and bundle
    python tools/gates.py traj-api   the trajectory API, checked against a synthetic trajectory
    python tools/gates.py formats    PDB and mmCIF readers, against the Amber topology and real entries
    python tools/gates.py poses      docking poses (Vina PDBQT, SDF V2000/V3000, MOL2) from a real Vina run
    python tools/gates.py poses-api  poses served by `vitrall serve --poses`, checked against the readers
    python tools/gates.py names      atom, residue and chain names in the scenes served, against the readers
    python tools/gates.py gpu        `vitrall check` in a headless browser on the GPU
    python tools/gates.py open       `vitrall serve --open`, with the GPU and without it
    python tools/gates.py files      `vitrall FILE...` from any folder: names, pairs, refusals, its window
    python tools/gates.py welcome    the window with nothing open, and files dropped as the page starts
    python tools/gates.py window     `vitrall FILE` ends when its window is closed
    python tools/gates.py leftovers  however vitrall ends, no browser, profile or serve file stays
    python tools/gates.py together   `vitrall FILE FILE...` shows its files together
    python tools/gates.py drop       POST /api/drop takes files as a browser sends them
    python tools/gates.py remote     the remote channel end to end: a view, `vitrall open`, `vitrall cmd`, `vitrall url`
    python tools/gates.py objects    several objects in the real view, through `vitrall cmd`: add, select, hide, close
    python tools/gates.py rename     objects renamed, and opened with a name of one's own
    python tools/gates.py move       atoms moved to an object of their own, and taken away
    python tools/gates.py report R   the gpu gate's report checks on a saved report R, without a browser

The gpu gate's report checks live in tools/gate_checks/, one module per feature of the report.

The interpreter is the main checkout's .venv (numpy). Node packages come from the main
checkout's web/node_modules, linked into the worktree when missing. Real data comes from
~/amber (a CHARMM-GUI membrane of mine, not in the repository: the gates that ask for it
run only where it is).
"""
from __future__ import annotations

import argparse
import contextlib
import atexit
import glob
import json
import os
import re
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # tools/: the report checks, one module per feature
import gate_checks  # noqa: E402
from gate_checks import browsers  # noqa: E402
from gate_checks.common import (AMBER, FRAMES, HOME, SHIFT, POSE_FIXTURES, RESTART, ROOT, TOPOLOGY,  # noqa: E402,F401
                                GateFailure, fail)
from gate_checks.compare import report_differences  # noqa: E402
from gate_checks.made_trajectory import write_trajectory  # noqa: E402

EDGE = "/mnt/c/Program Files (x86)/Microsoft/EdgeCore/*/msedge.exe"

MEMBRANE_PDB = AMBER / "membrana_prot.pdb"  # cpptraj's PDB of the same system
PDB_ENTRIES = Path("tests") / "data" / "pdb"
# Public entries in both formats, with what the first model holds once the first alternate location is kept.
ENTRIES = {"1BNA": (566, 104), "1L2Y": (304, 20), "2VB1": (2203, 312), "3PTB": (1701, 287), "4HHB": (4779, 801),
           "6LU7": (2500, 396)}

VINA_SCORES = [-6.100, -4.892, -4.876, -4.825, -4.189, -4.030, -3.950, -3.895, -3.597]

# The synthetic trajectory: frame k (FRAMES of them) is the restart moved by k * SHIFT along x, at k * STEP_PS.
STEP_PS = 10.0


STATE = tempfile.mkdtemp(prefix="vitrall-state-")
atexit.register(shutil.rmtree, STATE, True)


def environment() -> dict:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ROOT / "src")
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["VITRALL_STATE"] = STATE  # serve's files (its port and token) go here, not in the real home
    return env


def run(argv: list, cwd: Path = ROOT, timeout: float = 900) -> None:
    print("$", " ".join(str(a) for a in argv), flush=True)
    result = subprocess.run([str(a) for a in argv], cwd=cwd, env=environment(), timeout=timeout)
    if result.returncode != 0:
        fail(f"{argv[0]} ... exited with {result.returncode}")


def own_import() -> None:
    """The code under test is this checkout's, not the main checkout's editable install."""
    out = subprocess.run([sys.executable, "-B", "-c", "import vitrall; print(vitrall.__file__)"],
                         cwd=ROOT / "tests", env=environment(), capture_output=True, text=True)
    if not out.stdout.strip().startswith(str(ROOT / "src")):
        fail(f"vitrall imports from {out.stdout.strip() or out.stderr.strip()}, not from {ROOT / 'src'}")


def main_checkout() -> Path:
    out = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=ROOT,
                         capture_output=True, text=True, check=True)
    return Path(out.stdout.strip()).parent


def node_modules() -> None:
    here = ROOT / "web" / "node_modules"
    if here.exists():
        return
    # A clone of its own has no main checkout: then that of the interpreter's .venv.
    shared = main_checkout() / "web" / "node_modules"
    if not shared.is_dir() and not (shared := Path(sys.prefix).parent / "web" / "node_modules").is_dir():
        fail(f"no node packages: run `npm install` in {shared.parent}")
    here.symlink_to(shared, target_is_directory=True)


def node() -> str:
    found = shutil.which("node") or str(HOME / ".local" / "bin" / "node")
    if not Path(found).exists():
        fail("node is not installed")
    return found


def gate_unit(_args) -> None:
    own_import()
    # The library's servers look every 0.5 s whether to stop, and some 230 tests stop one: here, every 0.01 s.
    quick = ("import socketserver, unittest; socketserver.BaseServer.serve_forever.__defaults__ = (0.01,); "
             "unittest.main(module=None)")
    run([sys.executable, "-B", "-c", quick, "discover", "-s", ".", "-t", ".", "-v"], cwd=ROOT / "tests")


def build_web() -> None:
    node_modules()
    bin_ = ROOT / "web" / "node_modules" / ".bin"
    run([node(), bin_ / "tsc", "-p", "."], cwd=ROOT / "web")
    run([node(), "--test", "test/"], cwd=ROOT / "web")
    bundle()


def bundle() -> None:
    """web/dist/app.js, which `vitrall serve` needs before it starts."""
    node_modules()
    bin_ = ROOT / "web" / "node_modules" / ".bin"
    run([bin_ / "esbuild", "src/main.ts", "--bundle", "--format=esm", "--target=es2022",
         "--outfile=dist/app.js", "--sourcemap", "--loader:.wgsl=text", "--log-level=warning"], cwd=ROOT / "web")


def gate_web(args) -> None:
    build_web()


# ---- the synthetic trajectory -------------------------------------------------------------

def frame_positions(base, k: int):
    import numpy as np

    return (base + np.array([k * SHIFT, 0.0, 0.0], dtype=np.float32)).astype(np.float32)


def synthetic_trajectory(folder: Path, frames: int = FRAMES):
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall.readers import amber

    base, box = amber.read_restart(RESTART)
    path = folder / "membrane_md.nc"
    write_trajectory(path, (frame_positions(base, k) for k in range(frames)), [k * STEP_PS for k in range(frames)],
                     box if box is not None else [100.0, 100.0, 100.0, 90.0, 90.0, 90.0])
    return path, base


class Server:
    """`vitrall serve` from this checkout, on a free port."""

    def __init__(self, *options: str):
        self.process = subprocess.Popen([sys.executable, "-B", "-m", "vitrall.cli", "serve", *options], cwd=ROOT,
                                        env=environment(), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                        text=True)
        line = self.process.stdout.readline()
        if " at http://" not in line:
            self.process.kill()
            fail(f"vitrall serve did not start: {line.strip()} {self.process.stdout.read()[-2000:]}")
        address = line.split(" at ", 1)[1].split()[0]
        address, _, fragment = address.partition("#")
        self.url = address.rstrip("/")
        self.token = urllib.parse.parse_qs(fragment).get("token", [""])[0]  # serve's token, once it gives one

    def get(self, path: str):
        request = urllib.request.Request(self.url + path,
                                         headers={"X-Vitrall-Token": self.token} if self.token else {})
        try:
            with urllib.request.urlopen(request, timeout=300) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read()

    def close(self) -> None:
        self.process.terminate()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()


HYDROGEN_RUNS = """\
ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N
ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00  0.00           C
ATOM      3  C   ALA A   1       2.009   1.420   0.000  1.00  0.00           C
ATOM      4  O   ALA A   1       1.251   2.390   0.000  1.00  0.00           O
ATOM      5  N   GLY A   2       3.332   1.536   0.000  1.00  0.00           N
ATOM      6  CA  GLY A   2       3.970   2.845   0.000  1.00  0.00           C
HETATM    7  O   HOH W   1      10.000  10.000  10.000  1.00  0.00           O
HETATM    8  H1  HOH W   1      10.957  10.000  10.000  1.00  0.00           H
ATOM      9  H   ALA A   1      -0.500  -0.866   0.000  1.00  0.00           H
ATOM     10  HA  ALA A   1       1.820  -0.520   0.890  1.00  0.00           H
ATOM     11  H   GLY A   2       3.850   0.680   0.000  1.00  0.00           H
HETATM   12  O   HOH W   1      20.000  20.000  20.000  1.00  0.00           O
HETATM   13  H1  HOH W   1      20.957  20.000  20.000  1.00  0.00           H
ATOM     14  HA2 GLY A   2       4.600   3.000   0.890  1.00  0.00           H
ATOM     15  CB  GLY A   2       5.000   5.000   5.000  1.00  0.00           C
END
"""


def gate_hydrogens(_args) -> None:
    """Hydrogens written after their residues, as Open Babel writes a receptor's (the docking fixture's PDBQT puts all
    376 at the end): a run of hydrogens only that reopens an earlier residue (same chain, number, insertion code and
    name) belongs to it, in file order; a run with any other atom, such as a second water numbered alike (numbers wrap
    in large systems), stays a residue of its own. The view of the docking counts the receptor's residues right."""
    import tempfile

    import numpy as np
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    receptor = POSE_FIXTURES / "3PTB_receptor.pdbqt"
    s = formats.load(receptor)
    lines = [line for line in receptor.read_text().splitlines() if line.startswith(("ATOM", "HETATM"))]
    xyz = np.array([(float(x[30:38]), float(x[38:46]), float(x[46:54])) for x in lines])
    if len(s.names) != len(lines) or np.abs(s.positions - xyz).max() > 1e-3:
        fail("the receptor's atoms are not read in file order")
    heavy = s.elements != 1
    keys = {(x[21], x[22:27], x[17:21].strip()) for x, h in zip(lines, heavy) if h}
    if len(s.residue_names) != len(keys):
        fail(f"the receptor reads as {len(s.residue_names)} residues; its heavy atoms make {len(keys)}")
    stray = [(int(a), int(b)) for a, b in s.bonds.tolist()
             if (s.elements[a] == 1) != (s.elements[b] == 1) and s.residue_index[a] != s.residue_index[b]]
    if stray:
        fail(f"{len(stray)} hydrogens are bonded to an atom of another residue, such as atoms {stray[0]}")
    degree = np.bincount(s.bonds.ravel(), minlength=len(lines))
    if (degree[~heavy] != 1).any():
        fail(f"{int((degree[~heavy] != 1).sum())} hydrogens do not have exactly one bond")
    print(f"hydrogens: the receptor: {len(lines)} atoms in file order, {len(keys)} residues, every H in its atom's")

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "runs.pdb"
        path.write_text(HYDROGEN_RUNS)
        t = formats.load(path)
        got = [int(r) for r in t.residue_index]
        # ALA 1, GLY 2, the first water; H and HA join ALA 1, H joins GLY 2; the second water stays apart; HA2 and CB
        # (a run with a carbon) are a residue of their own, as before.
        want = [0, 0, 0, 0, 1, 1, 2, 2, 0, 0, 1, 3, 3, 4, 4]
        if got != want:
            fail(f"the runs' residues are {got}, expected {want}")
        if [str(x) for x in t.names] != ["N", "CA", "C", "O", "N", "CA", "O", "H1", "H", "HA", "H", "O", "H1", "HA2", "CB"]:
            fail(f"the runs' atoms are not in file order: {[str(x) for x in t.names]}")
    print("hydrogens: a run of hydrogens joins its residue; a water numbered alike, or a run with a carbon, does not")

    with served_view([], ("--poses", f"dock={receptor},{POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")) as (
            vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        said = cmd("select protein")
        if said != f"select · {len(lines)} atoms · {len(keys)} residues":
            fail(f"`select protein` said {said!r}; expected {len(lines):,} atoms in {len(keys)} residues")
    print("hydrogens: the docking's receptor counts its residues once")


def gate_formats(_args) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats, scene
    from vitrall.readers import amber

    def bond_set(s) -> set:
        return {(int(a), int(b)) for a, b in np.sort(np.asarray(s.bonds).reshape(-1, 2), axis=1)}

    def per_atom_residues(s):
        return (s.residue_names.astype(str)[s.residue_index], s.residue_numbers[s.residue_index],
                s.chains.astype(str)[s.residue_index])

    # 1. The membrane as cpptraj wrote it (four-letter residue names, hybrid-36 serials and residue numbers)
    #    against the Amber topology of the same system: same atoms, residues and elements, and the bonds of the
    #    topology found from the coordinates alone.
    started = time.perf_counter()
    s = formats.load(MEMBRANE_PDB)
    seconds = time.perf_counter() - started
    print(f"membrane PDB: {s.atom_count:,} atoms, {len(s.bonds):,} bonds in {seconds:.1f} s")
    if seconds > 60:
        fail(f"reading the membrane PDB took {seconds:.0f} s (limit 60)")
    top = amber.read_parm7(TOPOLOGY)
    if s.atom_count != top.atom_count:
        fail(f"the membrane PDB has {s.atom_count} atoms, the topology {top.atom_count}")
    for what, got, want in (("atom names", s.names.astype(str), top.names.astype(str)),
                            ("elements", s.elements, top.elements),
                            ("residue names", s.residue_names.astype(str)[s.residue_index],
                             top.residue_names.astype(str)[top.residue_index]),
                            ("residue boundaries", s.residue_index, top.residue_index)):
        bad = np.nonzero(np.asarray(got) != np.asarray(want))[0]
        if bad.size:
            i = int(bad[0])
            fail(f"membrane PDB: {bad.size} atoms differ from the topology in {what}; atom {i}: {got[i]!r} vs {want[i]!r}")
    if s.box is None or not np.allclose(s.box, [150.840, 150.840, 211.893, 90, 90, 90], atol=1e-3):
        fail(f"membrane PDB: box {s.box}, expected CRYST1 150.840 150.840 211.893 90 90 90")
    el = top.elements
    reference = {b for b in bond_set(top) if not (el[b[0]] == 1 and el[b[1]] == 1)}  # not water's H-H (SHAKE)
    found = bond_set(s)
    common = len(found & reference)
    recall, precision = common / len(reference), common / max(len(found), 1)
    print(f"membrane bonds: {len(found):,} found, {len(reference):,} in the topology; recall {recall:.6f}, "
          f"precision {precision:.6f}")
    if recall < 0.9999 or precision < 0.9999:
        fail(f"membrane bonds: recall {recall:.6f}, precision {precision:.6f} against the topology (need 0.9999)")

    # 2. Real entries, each in PDB and mmCIF: the two readers must agree, and hold what the first model holds.
    for entry, (atoms, residues) in ENTRIES.items():
        p = formats.load(PDB_ENTRIES / f"{entry}.pdb")
        c = formats.load(PDB_ENTRIES / f"{entry}.cif")
        for kind, t in (("pdb", p), ("cif", c)):
            t.check()
            if (t.atom_count, len(t.residue_names)) != (atoms, residues):
                fail(f"{entry}.{kind}: {t.atom_count} atoms in {len(t.residue_names)} residues, "
                     f"expected {atoms} in {residues}")
            if not t.title.strip():
                fail(f"{entry}.{kind}: no title")
        for what, a, b in (("atom names", p.names.astype(str), c.names.astype(str)),
                           ("elements", p.elements, c.elements),
                           ("residue boundaries", p.residue_index, c.residue_index),
                           *[(w, x, y) for w, x, y in zip(("residue names", "residue numbers", "chains"),
                                                          per_atom_residues(p), per_atom_residues(c))]):
            bad = np.nonzero(np.asarray(a) != np.asarray(b))[0]
            if bad.size:
                i = int(bad[0])
                fail(f"{entry}: PDB and mmCIF differ in {what} for {bad.size} atoms; atom {i}: {a[i]!r} vs {b[i]!r}")
        if (p.elements == 0).any():
            fail(f"{entry}: {int((p.elements == 0).sum())} atoms without an element")
        if np.abs(p.positions - c.positions).max() > 1e-3:
            fail(f"{entry}: PDB and mmCIF positions differ by up to {np.abs(p.positions - c.positions).max():.4f} Å")
        if (p.box is None) != (c.box is None) or (p.box is not None and not np.allclose(p.box, c.box, atol=1e-3)):
            fail(f"{entry}: box {p.box} from PDB, {c.box} from mmCIF")
        if bond_set(p) != bond_set(c):
            fail(f"{entry}: PDB and mmCIF bonds differ: {len(bond_set(p) ^ bond_set(c))} not in both")
        print(f"{entry}: {atoms} atoms, {residues} residues, {len(p.bonds)} bonds, box {p.box}: PDB and mmCIF agree")
    # 3. Standard residues are whole: in every entry, the heavy atoms of each standard amino acid and nucleotide
    #    form one connected piece through its own bonds, however poor the deposited geometry (4HHB's lysines have
    #    CE-NZ at 2.7 Å). Hydrogens and the residue's links to its neighbours are not looked at here.
    standard = {"ALA", "ARG", "ASN", "ASP", "CYS", "GLN", "GLU", "GLY", "HIS", "ILE", "LEU", "LYS", "MET", "PHE",
                "PRO", "SER", "THR", "TRP", "TYR", "VAL", "DA", "DC", "DG", "DT", "A", "C", "G", "U"}
    for entry in ENTRIES:
        t = formats.load(PDB_ENTRIES / f"{entry}.pdb")
        rnames = t.residue_names.astype(str)
        parent = np.arange(t.atom_count)

        def root(i: int) -> int:
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for a, b in np.asarray(t.bonds).reshape(-1, 2):
            if t.residue_index[a] == t.residue_index[b]:
                parent[root(int(a))] = root(int(b))
        broken = []
        for r in range(len(rnames)):
            if rnames[r].strip() not in standard:
                continue
            heavy = np.flatnonzero((t.residue_index == r) & (t.elements > 1))
            if heavy.size > 1 and len({root(int(i)) for i in heavy}) > 1:
                broken.append(f"{t.chains.astype(str)[r]}:{rnames[r]} {t.residue_numbers[r]}")
        if broken:
            fail(f"{entry}: {len(broken)} standard residues fall apart into pieces, e.g. {', '.join(broken[:4])}")
        print(f"{entry}: every standard residue is one connected piece")
    one = formats.load(PDB_ENTRIES / "1L2Y.pdb")
    if one.box is not None:
        fail(f"1L2Y: an NMR entry's 1 Å CRYST1 is not a box, got {one.box}")
    m = formats.load(PDB_ENTRIES / "6LU7.cif")
    names, numbers, chains = per_atom_residues(m)

    def atom(chain, number, name):
        hit = np.nonzero((chains == chain) & (numbers == number) & (m.names.astype(str) == name))[0]
        if hit.size != 1:
            fail(f"6LU7: atom {name} of residue {chain} {number} found {hit.size} times")
        return int(hit[0])

    link = tuple(sorted((atom("A", 145, "SG"), atom("C", 5, "C20"))))
    if link not in bond_set(m):
        fail("6LU7: the covalent bond from Cys145 SG to the inhibitor's C20 is missing")
    t = formats.load(PDB_ENTRIES / "3PTB.pdb")
    calcium = np.nonzero(t.residue_names.astype(str)[t.residue_index] == "CA")[0]
    if calcium.size != 1 or np.isin(t.bonds, calcium).any():
        fail("3PTB: the calcium ion must be one atom with no bonds")

    # 3. The CLI serves a single-file structure.
    bundle()
    server = Server("--structure", f"lyso={PDB_ENTRIES / '2VB1.cif'}", "--structure", f"dna={PDB_ENTRIES / '1BNA.pdb'}")
    try:
        status, _, body = server.get("/api/scenes")
        listed = json.loads(body)
        for name in ("lyso", "dna"):
            if {"name": name, "kind": "structure"} not in listed:
                fail(f"/api/scenes does not list {name} as a structure: {listed}")
        status, _, body = server.get("/api/scene/lyso")
        header, arrays = scene.decode(body)
        if status != 200 or header["atoms"] != ENTRIES["2VB1"][0]:
            fail(f"/api/scene/lyso: status {status}, {header.get('atoms')} atoms")
    finally:
        server.close()


def gate_poses(_args) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats
    from vitrall.readers.poses import read_poses

    def bond_set(s) -> set:
        return {(int(a), int(b)) for a, b in np.sort(np.asarray(s.bonds).reshape(-1, 2), axis=1)}

    def counts(s) -> dict:
        values, n = np.unique(s.elements, return_counts=True)
        return {int(v): int(c) for v, c in zip(values, n)}

    def poses(name: str, n: int, atoms: int, elements: dict):
        got = read_poses(POSE_FIXTURES / name)
        if len(got) != n:
            fail(f"{name}: {len(got)} poses, expected {n}")
        for k, pose in enumerate(got):
            pose.structure.check()
            if pose.structure.atom_count != atoms or counts(pose.structure) != elements:
                fail(f"{name} pose {k + 1}: {pose.structure.atom_count} atoms {counts(pose.structure)}, "
                     f"expected {atoms} {elements}")
        return got

    # Vina's own output: 9 models with their scores; polar hydrogens only.
    vina = poses("benzamidine_vina_out.pdbqt", 9, 13, {1: 4, 6: 7, 7: 2})
    scores = [p.score for p in vina]
    if any(s is None for s in scores) or not np.allclose(scores, VINA_SCORES, atol=1e-6):
        fail(f"Vina scores {scores}, expected {VINA_SCORES}")
    charges = vina[0].structure.charges
    if charges is None or abs(float(charges[0]) + 0.287) > 1e-6:
        fail(f"Vina pose 1: partial charges {charges}, expected -0.287 first")

    # The same poses as SDF (V2000 and V3000, all hydrogens) and MOL2.
    v2000 = poses("benzamidine_poses_v2000.sdf", 9, 18, {1: 9, 6: 7, 7: 2})
    v3000 = poses("benzamidine_poses_v3000.sdf", 9, 18, {1: 9, 6: 7, 7: 2})
    mol2 = poses("benzamidine_poses.mol2", 9, 18, {1: 9, 6: 7, 7: 2})
    for k in range(9):
        a, b, m = v2000[k], v3000[k], mol2[k]
        title = f"benzamidine pose {k + 1}"
        for kind, pose in (("V2000", a), ("V3000", b), ("MOL2", m)):
            if pose.title != title:
                fail(f"{kind} pose {k + 1}: title {pose.title!r}, expected {title!r}")
            if len(pose.structure.bonds) != 18:
                fail(f"{kind} pose {k + 1}: {len(pose.structure.bonds)} bonds, expected 18")
        for kind, pose in (("V2000", a), ("V3000", b)):
            props = pose.properties
            if props.get("minimizedAffinity") != f"{VINA_SCORES[k]:.3f}" or props.get("pose") != str(k + 1):
                fail(f"{kind} pose {k + 1}: properties {props}")
            if pose.score is None or abs(pose.score - VINA_SCORES[k]) > 1e-6:
                fail(f"{kind} pose {k + 1}: score {pose.score}, expected {VINA_SCORES[k]}")
        if m.score is not None or m.structure.charges is None or len(m.structure.charges) != 18:
            fail(f"MOL2 pose {k + 1}: score {m.score} (expected none), charges {m.structure.charges}")
        for kind, other in (("V3000", b), ("MOL2", m)):
            if not np.array_equal(a.structure.elements, other.structure.elements):
                fail(f"pose {k + 1}: V2000 and {kind} elements differ")
            if np.abs(a.structure.positions - other.structure.positions).max() > 1e-4:
                fail(f"pose {k + 1}: V2000 and {kind} positions differ")
            if bond_set(a.structure) != bond_set(other.structure):
                fail(f"pose {k + 1}: V2000 and {kind} bonds differ")

        # Vina's atoms are the SDF's heavy atoms and polar hydrogens, at the same places; the bonds Vina's
        # file leaves to be found from distances are the SDF's bonds between them.
        q, s = vina[k].structure, a.structure
        mapping = []
        for i in range(q.atom_count):
            d = np.linalg.norm(s.positions - q.positions[i], axis=1)
            j = int(np.argmin(d))
            if d[j] > 2e-3 or s.elements[j] != q.elements[i]:
                fail(f"pose {k + 1}: Vina atom {i + 1} has no SDF counterpart ({d[j]:.4f} Å away)")
            mapping.append(j)
        if len(set(mapping)) != len(mapping):
            fail(f"pose {k + 1}: two Vina atoms map to one SDF atom")
        index = {j: i for i, j in enumerate(mapping)}
        expected = {tuple(sorted((index[x], index[y]))) for x, y in bond_set(s) if x in index and y in index}
        if bond_set(q) != expected:
            fail(f"pose {k + 1}: Vina bonds found from distances {sorted(bond_set(q))} differ from the SDF's "
                 f"{sorted(expected)}")

    # One structure per file through formats.load: the first pose, and the receptor.
    for name, atoms in (("benzamidine_vina_out.pdbqt", 13), ("benzamidine_poses_v2000.sdf", 18),
                        ("benzamidine_poses_v3000.sdf", 18), ("benzamidine_poses.mol2", 18)):
        s = formats.load(POSE_FIXTURES / name)
        if s.atom_count != atoms:
            fail(f"formats.load({name}): {s.atom_count} atoms, expected {atoms}")
    receptor = formats.load(POSE_FIXTURES / "3PTB_receptor.pdbqt")
    receptor.check()
    if receptor.atom_count != 2005 or (receptor.elements == 0).any():
        fail(f"3PTB receptor PDBQT: {receptor.atom_count} atoms (expected 2005), "
             f"{int((receptor.elements == 0).sum())} without an element")
    lonely = np.setdiff1d(np.arange(receptor.atom_count), np.asarray(receptor.bonds).reshape(-1))
    if lonely.size:
        fail(f"3PTB receptor PDBQT: {lonely.size} atoms without a bond, first {int(lonely[0])}")
    print(f"poses: 9 Vina poses, scores {scores[0]} .. {scores[-1]}; SDF V2000/V3000 and MOL2 agree; "
          f"receptor {receptor.atom_count} atoms, {len(receptor.bonds)} bonds")


def _scene_names(body: bytes, where: str):
    """A scene's names, decoded here without vitrall.scene: per atom, and per residue (names, numbers, chains)."""
    import numpy as np

    if body[:4] != b"VTRL":
        fail(f"{where}: not a vitrall scene")
    version, size = struct.unpack("<II", body[4:12])
    header = json.loads(body[12:12 + size])
    if version != 2 or header.get("version") != 2:
        fail(f"{where}: scene version {version} (header {header.get('version')}), expected 2")
    tables = header.get("names")
    if not isinstance(tables, dict) or set(tables) != {"atoms", "residues", "chains"}:
        fail(f"{where}: header names is {str(tables)[:200]}, expected the tables atoms, residues and chains")

    def array(name: str, dtype: str):
        spec = header["arrays"].get(name)
        if spec is None:
            fail(f"{where}: the scene has no array {name}")
        if spec["dtype"] != dtype or spec["offset"] % 16:
            fail(f"{where}: array {name} is {spec['dtype']} at offset {spec['offset']}, expected {dtype}, 16-aligned")
        return np.frombuffer(body, dtype="<" + dtype, count=int(np.prod(spec["shape"])), offset=spec["offset"])

    def index_type(table: str) -> str:
        return "u2" if len(tables[table]) <= 65535 else "u4"

    atoms = [tables["atoms"][k] for k in array("atom_names", index_type("atoms"))]
    residues = [tables["residues"][k] for k in array("residue_names", index_type("residues"))]
    numbers = array("residue_numbers", "i4").tolist()
    chains = [tables["chains"][k] for k in array("residue_chains", index_type("chains"))]
    for table, values in (("atoms", atoms), ("residues", residues), ("chains", chains)):
        if tables[table] != list(dict.fromkeys(values)):
            fail(f"{where}: the {table} table is not its names in order of first appearance, each once")
    return header, atoms, residues, numbers, chains


def gate_names(_args) -> None:
    """Every scene carries its atom, residue and chain names, as the readers give them."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats
    from vitrall.readers import amber
    from vitrall.readers.poses import read_poses

    bundle()
    receptor, vina = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    sdf = POSE_FIXTURES / "benzamidine_poses_v3000.sdf"
    vina_poses, sdf_poses = read_poses(vina), read_poses(sdf)
    expected = {
        "/api/scene/membrane": amber.load(TOPOLOGY, RESTART),
        "/api/scene/cov": formats.load(PDB_ENTRIES / "6LU7.cif"),
        "/api/scene/dna": formats.load(PDB_ENTRIES / "1BNA.pdb"),
        "/api/scene/dock": formats.load(receptor),
        "/api/pose/dock/2": vina_poses[2].structure,
        "/api/scene/lib": sdf_poses[0].structure,
        "/api/pose/lib/8": sdf_poses[8].structure,
    }
    server = Server("--structure", f"membrane={TOPOLOGY},{RESTART}", "--structure", f"cov={PDB_ENTRIES / '6LU7.cif'}",
                    "--structure", f"dna={PDB_ENTRIES / '1BNA.pdb'}", "--poses", f"dock={receptor},{vina}",
                    "--poses", f"lib={sdf}")
    try:
        for path, s in expected.items():
            status, headers, body = server.get(path)
            if status != 200:
                fail(f"{path}: status {status}")
            header, atoms, residues, numbers, chains = _scene_names(body, path)
            if header["atoms"] != s.atom_count or header["residues"] != len(s.residue_names):
                fail(f"{path}: {header['atoms']} atoms and {header['residues']} residues, expected "
                     f"{s.atom_count} and {len(s.residue_names)}")
            for what, got, want in (("atom names", atoms, s.names.tolist()),
                                    ("residue names", residues, s.residue_names.tolist()),
                                    ("residue numbers", numbers, s.residue_numbers.tolist()),
                                    ("chains", chains, s.chains.tolist())):
                if got != want:
                    k = next(i for i, (a, b) in enumerate(zip(got + [None], want + [None])) if a != b)
                    fail(f"{path}: {what} differ from the reader's first at {k}: "
                         f"{got[k] if k < len(got) else None!r} vs {want[k] if k < len(want) else None!r}")
        print(f"names: {len(expected)} scenes carry the readers' atom, residue and chain names")
    finally:
        server.close()


def gate_poses_api(_args) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import scene
    from vitrall.readers.poses import read_poses

    vina_file, receptor = POSE_FIXTURES / "benzamidine_vina_out.pdbqt", POSE_FIXTURES / "3PTB_receptor.pdbqt"
    sdf_file = POSE_FIXTURES / "benzamidine_poses_v3000.sdf"
    expected = {"dock": read_poses(vina_file), "lib": read_poses(sdf_file)}

    # Wrong --poses values are refused before anything is served (serve needs the bundle before it looks).
    bundle()
    for value in ("bad=a.pdb,b.sdf,c.sdf", "bad=poses.xyz", "bad=", "bad=receptor.xyz,poses.sdf"):
        done = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", "serve", "--poses", value], cwd=ROOT,
                              env=environment(), capture_output=True, text=True, timeout=60)
        if done.returncode == 0 or "--poses bad" not in done.stdout + done.stderr:
            fail(f"--poses {value} was not refused with a message naming it (exit {done.returncode}): "
                 f"{(done.stdout + done.stderr)[-300:]}")

    server = Server("--poses", f"dock={receptor},{vina_file}", "--poses", f"lib={sdf_file}",
                    "--structure", f"still={PDB_ENTRIES / '3PTB.pdb'}")
    try:
        status, headers, body = server.get("/api/scenes")
        listed = json.loads(body)
        for item in ({"name": "dock", "kind": "poses"}, {"name": "lib", "kind": "poses"},
                     {"name": "still", "kind": "structure"}):
            if item not in listed:
                fail(f"/api/scenes does not list {item}: {listed}")

        # The scene: the receptor, or the first pose when there is none; its header counts the poses.
        for name, atoms, has_receptor in (("dock", 2005, True), ("lib", 18, False)):
            status, headers, body = server.get(f"/api/scene/{name}")
            if status != 200 or headers.get("Content-Type") != "application/octet-stream":
                fail(f"/api/scene/{name}: status {status}, {headers.get('Content-Type')}")
            header, _ = scene.decode(body)
            if header["atoms"] != atoms or header.get("poses") != {"count": 9, "receptor": has_receptor}:
                fail(f"/api/scene/{name}: {header['atoms']} atoms, poses {header.get('poses')}; "
                     f"expected {atoms} and {{'count': 9, 'receptor': {has_receptor}}}")

        # The list, then every pose as a small scene, against what the readers give.
        for name, poses in expected.items():
            status, headers, body = server.get(f"/api/poses/{name}")
            if status != 200 or headers.get("Content-Type") != "application/json":
                fail(f"/api/poses/{name}: status {status}, {headers.get('Content-Type')}")
            listing = json.loads(body)
            want = {"name": name, "count": len(poses), "receptor": name == "dock",
                    "poses": [{"index": k, "title": p.title, "score": p.score, "atoms": p.structure.atom_count,
                               "properties": p.properties} for k, p in enumerate(poses)]}
            if listing != want:
                fail(f"/api/poses/{name} is {json.dumps(listing)[:600]}, expected {json.dumps(want)[:600]}")
            for k, pose in enumerate(poses):
                status, headers, body = server.get(f"/api/pose/{name}/{k}")
                if status != 200 or headers.get("Content-Type") != "application/octet-stream":
                    fail(f"/api/pose/{name}/{k}: status {status}, {headers.get('Content-Type')}")
                header, arrays = scene.decode(body)
                info = {"index": k, "title": pose.title, "score": pose.score, "properties": pose.properties}
                if header.get("pose") != info:
                    fail(f"/api/pose/{name}/{k}: header pose {header.get('pose')}, expected {info}")
                s = pose.structure
                if not np.array_equal(arrays["positions"], s.positions.astype(np.float32)):
                    fail(f"/api/pose/{name}/{k}: positions differ from the reader's")
                if not np.array_equal(arrays["elements"], s.elements) or \
                        not np.array_equal(arrays["bonds"].astype(np.int64), s.bonds.astype(np.int64)):
                    fail(f"/api/pose/{name}/{k}: elements or bonds differ from the reader's")

        for path, code in (("/api/pose/dock/9", 400), ("/api/pose/dock/-1", 400), ("/api/pose/dock/x", 400),
                           ("/api/pose/dock/", 400), ("/api/pose/dock/1.0", 400), ("/api/pose/nothing/0", 404),
                           ("/api/pose/still/0", 404), ("/api/poses/still", 404), ("/api/poses/nothing", 404)):
            status, headers, body = server.get(path)
            if status != code or headers.get("Content-Type") != "application/json" or "error" not in json.loads(body):
                fail(f"{path}: status {status} ({headers.get('Content-Type')}), expected {code} with a JSON error")
        print("poses-api: dock (receptor + 9 Vina poses) and lib (9 SDF poses) served as the readers give them")
    finally:
        server.close()


def gate_traj_api(_args) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import scene

    bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-gate-"))
    try:
        path, base = synthetic_trajectory(folder)
        n = base.shape[0]
        server = Server("--trajectory", f"md={TOPOLOGY},{path}", "--structure", f"still={TOPOLOGY},{RESTART}")
        try:
            status, _, body = server.get("/api/scenes")
            listed = json.loads(body)
            if {"name": "md", "kind": "trajectory"} not in listed:
                fail(f"/api/scenes does not list md as a trajectory: {listed}")
            status, _, body = server.get("/api/scene/md")
            if status != 200:
                fail(f"/api/scene/md answered {status}")
            header, arrays = scene.decode(body)
            info = header.get("trajectory")
            if not isinstance(info, dict) or info.get("frames") != FRAMES:
                fail(f"the scene header's trajectory is {info!r}, expected {FRAMES} frames")
            if info.get("time") != 0.0 or "times" in info:
                fail(f"the scene header's trajectory is {info!r}, expected the time of its first frame, 0.0, alone")
            if not np.array_equal(arrays["positions"], frame_positions(base, 0)):
                fail("the scene's positions are not frame 0")
            if arrays["positions"].shape[0] != n:
                fail("the scene's atom count is not the topology's")

            for start, count, expected in ((0, 1, 1), (3, 4, 4), (10, 8, 2), (0, 64, FRAMES)):
                status, headers, body = server.get(f"/api/frames/md?start={start}&count={count}")
                if status != 200:
                    fail(f"frames start={start} count={count} answered {status}")
                if headers.get("Content-Type", "").split(";")[0] != "application/octet-stream":
                    fail(f"frames come as {headers.get('Content-Type')}")
                if headers.get("X-Vitrall-Frames") != str(expected):
                    fail(f"start={start} count={count}: X-Vitrall-Frames {headers.get('X-Vitrall-Frames')}, "
                         f"expected {expected}")
                if headers.get("X-Vitrall-Times") != ",".join(repr((start + j) * STEP_PS) for j in range(expected)):
                    fail(f"start={start} count={count}: X-Vitrall-Times {headers.get('X-Vitrall-Times')}")
                frames = np.frombuffer(body, dtype="<f4")
                if frames.size != expected * n * 3:
                    fail(f"start={start} count={count}: {frames.size} floats, expected {expected * n * 3}")
                frames = frames.reshape(expected, n, 3)
                for j in range(expected):
                    if not np.array_equal(frames[j], frame_positions(base, start + j)):
                        fail(f"frame {start + j} does not hold the file's positions")
            for query in ("start=-1&count=1", "start=0&count=0", "start=0&count=65", "start=abc&count=1",
                          f"start={FRAMES}&count=1", "count=1", "start=0"):
                status, _, _ = server.get(f"/api/frames/md?{query}")
                if status != 400:
                    fail(f"/api/frames/md?{query} answered {status}, expected 400")
            for name in ("nothing", "still"):
                status, _, _ = server.get(f"/api/frames/{name}?start=0&count=1")
                if status != 404:
                    fail(f"/api/frames/{name} answered {status}, expected 404")
            started = time.time()
            server.get(f"/api/frames/md?start=0&count={FRAMES}")
            print(f"{FRAMES} frames of {n:,} atoms in {time.time() - started:.2f} s")
        finally:
            server.close()
    finally:
        shutil.rmtree(folder, ignore_errors=True)


# ---- the view on the GPU ------------------------------------------------------------------

def browser() -> str:
    found = sorted(glob.glob(EDGE))
    for candidate in [*found[::-1], shutil.which("google-chrome") or "", shutil.which("chromium") or ""]:
        if candidate and Path(candidate).exists():
            return candidate
    fail("no Chromium-based browser found")


def gate_open(_args) -> None:
    """`vitrall serve --open` opens the view in its own browser window with Vitrall's profile. With the GPU the
    view finds an adapter; with the GPU off (as when graphics acceleration is off) it shows what to do. Either
    way the view reports to serve, which prints a line. The browser runs headless here, through the variables
    VITRALL_BROWSER_ARGS and VITRALL_BROWSER_PROFILE, so no window opens and the real profile is left alone."""

    bundle()
    exe = browser()
    for case, extra in (("gpu", "--headless=new"), ("no-gpu", "--headless=new --disable-gpu")):
        tag, profile = browsers.own_profile(exe, "open")
        results = Path(tempfile.mkdtemp(prefix="vitrall-open-"))
        env = environment() | {"VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": extra}
        process = subprocess.Popen([sys.executable, "-B", "-m", "vitrall.cli", "serve", "--open", "--browser", exe,
                                    "--structure", f"lyso={PDB_ENTRIES / '2VB1.cif'}", "--results", str(results)],
                                   cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        report_path = results / "view.json"
        try:
            deadline = time.time() + 180
            while time.time() < deadline and process.poll() is None:
                if report_path.is_file():
                    time.sleep(2)  # serve prints its line as the report arrives
                    break
                time.sleep(0.5)
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                output = process.communicate(timeout=30)[0]
            except subprocess.TimeoutExpired:
                process.kill()
                output = process.communicate()[0]
            started = browsers.stop(exe, tag, profile)
        try:
            print(f"--- serve --open ({case}) said:\n{output}", flush=True)
            if not report_path.is_file():
                fail(f"{case}: the view opened by --open posted no report to /api/report/view within 180 s")
            report = json.loads(report_path.read_text())
        finally:
            shutil.rmtree(results, ignore_errors=True)
        if started < 1:
            fail(f"{case}: no browser process was running with the profile {profile}")
        if profile not in output:
            fail(f"{case}: serve did not print the profile it opened the browser with ({profile})")
        lines = output.splitlines()
        if case == "gpu":
            if report.get("webgpu") is not True or not report.get("adapter") or report.get("error") is not None:
                fail(f"gpu: the view reported {report}; expected WebGPU with an adapter and no error")
            if not any(l.startswith("view: WebGPU on ") for l in lines):
                fail("gpu: serve printed no line starting 'view: WebGPU on '")
        else:
            if report.get("adapter") is not None or report.get("error") != "no WebGPU adapter":
                fail(f"no-gpu: the view reported {report}; expected no adapter and the error 'no WebGPU adapter'")
            if report.get("message_shown") is not True:
                fail(f"no-gpu: the view did not report its message as shown: {report}")
            if not any(l.startswith("view: no WebGPU adapter") for l in lines):
                fail("no-gpu: serve printed no line starting 'view: no WebGPU adapter'")
    print("open: --open finds the GPU in Vitrall's own profile, and without it the view and serve say what to do")


SIDECHAIN_BACK = 0.005  # the CAs (licorice, 0.24 Å) barely leave the ribbon (0.225 Å half-thick); a cut ribbon: 3.1%


def gate_sidechains(_args) -> None:
    """Side chains over the ribbon, through `png` figures of trypsin under `style cartoon`: drawing the pocket's
    residues as licorice adds their side chains and keeps the ribbon whole, so that with those side chains hidden
    again (their CAs kept) the figure is the ribbon's alone, but for the CAs."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        def figure(name: str):
            said = cmd(f"png {name} 800 450")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def changed(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 30).mean())

        until("the trypsin open", lambda: cmd("objects").startswith("tryp (structure"), show=lambda: cmd("objects"))
        cmd("style cartoon")
        pocket = "byres within 5 of resn BEN"
        cmd(f"zoom {pocket}")  # the pocket fills the figure (zoom moves the camera at once)
        ribbon = figure("ribbon")
        cmd(f"draw licorice, {pocket}")
        with_sides = figure("sidechains")
        cmd(f"hide ({pocket}) and not name CA and not resn BEN")
        without = figure("hidden")
        added, back = changed(ribbon, with_sides), changed(ribbon, without)
        print(f"sidechains: drawing the pocket as licorice changes {added:.2%} of the image; hiding its side chains "
              f"again leaves {back:.2%} changed (the CAs)")
        if added < 0.01:
            fail(f"drawing the pocket as licorice under cartoon changed only {added:.2%} of the image: no side chains")
        if back > SIDECHAIN_BACK:
            fail(f"with the pocket's side chains hidden again, {back:.2%} of the image differs from the ribbon alone "
                 f"(at most {SIDECHAIN_BACK:.2%}): the ribbon was cut where the side chains were drawn")
    print("sidechains: side chains drawn over the ribbon, which stays whole")


def gate_cartoon(_args) -> None:
    """The cartoon in the real view, through `png` figures of haemoglobin read back with numpy: it draws the protein
    thinner than spacefill, follows colour rules, leaves the haems as licorice, and nothing is drawn once hidden."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np
    from vitrall import formats

    from gate_checks.common import read_png

    atoms = formats.load(PDB_ENTRIES / "4HHB.pdb").atom_count
    with served_view([("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def figure(name: str):
            said = cmd(f"png {name} 800 450")
            rgb = read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)
            return rgb

        until("the haemoglobin open", lambda: cmd("objects") == f"hb (structure, {atoms} atoms)",
              show=lambda: cmd("objects"))
        cmd("hide all")
        background = figure("background")  # per pixel: the looks' backgrounds may be gradients
        cmd("reset")
        cmd("style spacefill")
        plain = figure("spacefill")

        def drawn(rgb) -> float:
            return float((np.abs(rgb - background).sum(-1) > 30).mean())

        f0 = drawn(plain)
        cmd("style cartoon")
        cartoon = figure("cartoon")
        f1 = drawn(cartoon)
        print(f"cartoon: {f1:.1%} of the pixels drawn, spacefill {f0:.1%}")
        if not 0.03 < f1 < 0.8 * f0:
            fail(f"the cartoon covers {f1:.1%} of the image, spacefill {f0:.1%}: expected a thinner drawing")
        cmd("color red, chain A")
        red = figure("red")
        def redness(rgb) -> float:
            r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
            return float(((r > 90) & (r > 2 * g) & (r > 2 * b)).mean())

        reds, before = redness(red), redness(cartoon)
        print(f"cartoon: red pixels {before:.2%} -> {reds:.2%} after `color red, chain A`")
        if reds < before + 0.005:
            fail(f"`color red, chain A` on the cartoon: red pixels {before:.2%} -> {reds:.2%}")
        cmd("reset")
        cmd("style cartoon")
        cmd("hide not resn HEM")
        haems = drawn(figure("haems"))
        if not 0.002 < haems < 0.5 * f1:
            fail(f"with only the haems shown under style cartoon, {haems:.2%} of the pixels are drawn: expected the "
                 f"haems as licorice")
        cmd("style cartoon")
        cmd("hide all")
        empty = drawn(figure("empty"))
        if empty > 0.001:
            fail(f"with everything hidden, {empty:.2%} of the pixels still differ from the background")
    print("cartoon: thinner than spacefill, coloured by the rules, haems as licorice, nothing when hidden")


FOCUS_LINES = (  # what `focus resn BEN` must run, in order
    "style cartoon",
    "draw licorice, byres within 5 of (resn BEN) and protein and not (resn BEN)",
    "color #8d99a8, byres within 5 of (resn BEN) and protein and not (resn BEN) and elem C, atoms",
    "draw licorice, resn BEN",
    "color #12b5a5, (resn BEN) and elem C, atoms",
    "hide (water or ion) and not within 5 of (resn BEN)",
    "orient resn BEN",
    "zoom byres within 5 of (resn BEN)",
    "clip byres within 5 of (resn BEN)",
    "select resn BEN",
)
POCKET_LINES = (  # a pocket framed around a ligand told by its orange, for the plane to cut
    "style cartoon",
    "draw licorice, byres within 5 of (resn BEN) and protein and not (resn BEN)",
    "color green, byres within 5 of (resn BEN) and protein and not (resn BEN) and elem C and not name CA",
    "draw ballstick, resn BEN",
    "color orange, (resn BEN) and elem C",
    "hide (water or ion) and not within 5 of (resn BEN)",
    "zoom byres within 5 of (resn BEN)",
)


CLIP_VISIBLE = 0.85  # of the benzamidine's orange pixels, against the ligand drawn alone (unclipped focus: 0.40)


def gate_clip(_args) -> None:
    """The front clipping plane, through `png` figures of trypsin's pocket: `clip resn BEN` cuts what lies in front of
    the benzamidine so that it shows almost whole, `clip off` and a new `zoom` give back the unclipped view exactly,
    `clip 0` cuts at the centre, and bad lines are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def figure(name: str):
            said = cmd(f"png {name} 800 450")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def orange(rgb) -> int:  # the ligand's carbons (#f0962c, G/R 0.62), lit and shaded; not an oxygen's red (G/R
            # 0.32) nor a sulphur's yellow (0.84)
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            return int(((r > 120) & (g > 0.45 * r) & (g < 0.78 * r) & (b < 0.35 * r)).sum())

        def changed(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 30).mean())

        until("the trypsin open", lambda: cmd("objects").startswith("tryp (structure"), show=lambda: cmd("objects"))
        cmd("scheme element")  # the ligand told by its colour: no scheme colour near it
        for line in POCKET_LINES:  # the pocket view, framed, without the plane
            cmd(line)
        unclipped = figure("unclipped")
        said = cmd("clip resn BEN")
        if not re.fullmatch(r"clip · -?\d+(\.\d)? Å in front of the centre", said):
            fail(f"`clip resn BEN` said {said!r}, expected 'clip · D Å in front of the centre'")
        clipped = figure("clipped")
        said = cmd("clip off")
        if said != "clip · off":
            fail(f"`clip off` said {said!r}")
        if changed(figure("off"), unclipped) > 0:
            fail("after `clip off` the figure is not the unclipped one")
        cmd("clip resn BEN")
        if changed(figure("again"), clipped) > 0:
            fail("`clip resn BEN` a second time does not give the same figure")
        cmd("zoom byres within 5 of (resn BEN)")
        if changed(figure("zoomed"), unclipped) > 0:
            fail("a new `zoom` does not clear the clipping plane")
        cmd("clip 0")
        half = figure("half")
        cmd("hide all")
        empty = figure("empty")
        cmd("clip off")
        cmd("show resn BEN")
        alone = orange(figure("alone"))
        seen, before = orange(clipped) / alone, orange(unclipped) / alone
        drawn, cut = changed(unclipped, empty), changed(half, empty)
        print(f"clip: the benzamidine shows {seen:.0%} clipped, {before:.0%} unclipped; `clip 0` leaves {cut:.0%} of "
              f"the figure drawn, against {drawn:.0%}")
        if seen < CLIP_VISIBLE:
            fail(f"with `clip resn BEN` only {seen:.0%} of the benzamidine shows (at least {CLIP_VISIBLE:.0%})")
        if seen < before + 0.05:
            fail(f"`clip resn BEN` does not uncover the benzamidine: {before:.0%} -> {seen:.0%}")
        if not cut < 0.9 * drawn:
            fail(f"`clip 0` leaves {cut:.0%} of the figure drawn, against {drawn:.0%} unclipped: nothing was cut")
        for bad in ("clip resn XYZ", "clip (", "clip 5x", "clip 200", "clip -200"):
            cmd(bad, ok=False)
        # `clip` alone changes nothing and answers the plane as it is, here none after `clip off`.
        cmd("clip off")
        if cmd("clip") != "clip · off":
            fail(f"`clip` alone said {cmd('clip')!r}, expected 'clip · off'")
    print("clip: the plane uncovers the ligand, clears with off and zoom, and refuses bad lines")


def gate_focus(_args) -> None:
    """`focus SEL` in the real view, on trypsin's benzamidine: it answers with what it took, its figure is the one of
    its lines typed by hand (renders are deterministic), the pocket fills that figure, and bad lines are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def figure(name: str):
            said = cmd(f"png {name} 800 450")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def changed(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 30).mean())

        until("the trypsin open", lambda: cmd("objects").startswith("tryp (structure"), show=lambda: cmd("objects"))
        pocket = cmd("select byres within 5 of (resn BEN) and protein and not (resn BEN)")
        ligand = cmd("select resn BEN")
        atoms = re.search(r"(\d+) atoms", ligand).group(1)
        residues = re.search(r"(\d+) residues", pocket).group(1)
        cmd("select back")
        said = cmd("focus resn BEN")
        expected = f"focus · {atoms} atoms · {residues} residues within 5 Å"
        if said != expected and not said.startswith(f"{expected} · "):
            fail(f"`focus resn BEN` said {said!r}, expected {expected!r}")
        focused = figure("focus")
        cmd("reset")
        cmd("style spacefill")
        cmd("zoom all")
        for line in FOCUS_LINES:
            cmd(line)
        typed = figure("typed")
        differ = changed(focused, typed)
        cmd("hide all")
        empty = figure("empty")
        filled = changed(focused, empty)
        print(f"focus: {said}; its figure differs from the typed lines' in {differ:.3%} of the pixels; the pocket "
              f"covers {filled:.0%} of it")
        if differ > 0.001:
            fail(f"the figure after `focus resn BEN` differs from the one of its lines typed by hand in {differ:.2%} "
                 f"of the pixels: {FOCUS_LINES}")
        if filled < 0.1:  # the clipping plane cuts the pocket's wall in front of the ligand: 15% left
            fail(f"after `focus resn BEN` the drawing covers {filled:.0%} of the figure: the pocket is not framed")
        cmd("focus", ok=False)
        cmd("focus resn XYZ", ok=False)
        cmd("focus (", ok=False)
    print("focus: one line builds the pocket view, the same as its lines typed by hand")


# What is known of the docking fixture's poses 1 and 2: (type, the receptor residue's name, its number).
DOCKED = ({("hbond", "ASP", 171), ("hbond", "GLY", 196), ("hydrophobic", "GLN", 174), ("hydrophobic", "VAL", 191), ("salt_bridge", "ASP", 171)},
          {("hbond", "SER", 192), ("hydrophobic", "VAL", 191)})


def gate_interactions(_args) -> None:
    """`interactions SEL` in the real view, on the docking fixture (trypsin and benzamidine's poses): its lines name what is
    known of poses 1 and 2 (DOCKED), one for each."""
    receptor, poses = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    line = re.compile(r"(\w+) · \S+ \S+ \S+ → (?:\w:)?(\w+) (-?\d+) \S+ · \d+\.\d\d Å( · \d+°)?( · in the salt bridge)?")
    options = ("--poses", f"dock={receptor},{poses}")
    with served_view([], options) as (vitrall, until):
        def cmd(text: str, ok: bool = True) -> str:
            done = vitrall("cmd", text)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {text}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        for k in (0, 1):
            cmd(f"pose {k + 1}")
            until(f"pose {k + 1} shown", lambda: f"pose {k + 1} / " in cmd("objects"), show=lambda: cmd("objects"))
            said = cmd("interactions resn UNL").splitlines()
            head, rows = said[0], said[1:]
            seen = set()
            for row in rows:
                m = line.fullmatch(row.strip())
                if not m:
                    fail(f"pose {k + 1}: the line {row!r} is not 'TYPE · RES NUM ATOMS → RES NUM ATOMS · D Å[ · A°]'")
                seen.add((m.group(1), m.group(2), int(m.group(3))))
            expected = DOCKED[k]
            if seen != expected:
                fail(f"pose {k + 1}: Vitrall names {sorted(seen)}, not {sorted(expected)}")
            if not head.startswith(f"interactions · {len(rows)} "):
                fail(f"pose {k + 1}: the first line {head!r} does not count its {len(rows)} lines")
            print(f"interactions: pose {k + 1}: {head}; the {len(expected)} residue contacts known")
        cmd("interactions resn XYZ", ok=False)
        cmd("interactions", ok=False)
    print("interactions: the interactions known of each pose")


def gate_dashes(_args) -> None:
    """`interactions SEL` draws what the engine finds, in `png` figures of the docking fixture's first pose in focus: dashed
    lines in the type's colour (hydrogen bonds teal, salt bridges magenta) that are not in the figure without them;
    `interactions off` gives that figure back exactly; on another pose, the lines follow it."""
    import numpy as np

    from gate_checks.common import read_png
    from gate_checks.spin import components

    receptor, poses = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    options = ("--poses", f"dock={receptor},{poses}")
    with served_view([], options) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def figure(name: str):
            said = cmd(f"png {name} 1600 900")  # the dashes are thin
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def teal(rgb):  # a hydrogen bond's dashes (#2bb3c0), lit and shaded; not water's light blue, nitrogen's blue,
            # the ribbon's grey-blue nor chlorine's green
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            return (r < 0.45 * g) & (b > 0.8 * g) & (g > 0.75 * b) & (b > 60)

        def magenta(rgb):  # a salt bridge's dashes (#d63fb0), lit and shaded (to about #702860); not oxygen's red
            # (blue under 0.3 of red) nor the pink of other elements (green over 0.6 of red)
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            return (r > 70) & (g < 0.5 * r) & (b > 0.6 * r)

        def pieces(mask) -> int:  # separate blobs of at least 4 pixels: a dashed line gives several
            return sum(int(m.sum()) >= 4 for _top, _left, m in components(mask, corners=False))

        def changed(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 30).mean())

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("pose 1")
        until("pose 1 shown", lambda: "pose 1 / " in cmd("objects"), show=lambda: cmd("objects"))
        cmd("scheme element")  # no scheme colour near the lines' teal and magenta (helices are pink)
        cmd("focus resn UNL")  # the pocket view: the ribbon, the pocket's side chains, the ligand, the plane in front
        cmd("color #e0a030, resn UNL and elem C, atoms")  # focus gives it a teal, near a hydrogen bond's
        plain = figure("plain")
        if teal(plain).sum() > 20 or magenta(plain).sum() > 20:
            fail(f"before any interaction, the figure already has {teal(plain).sum()} teal and {magenta(plain).sum()} "
                 f"magenta pixels: the colour tests no longer tell the lines apart")
        cmd("interactions resn UNL")
        drawn = figure("drawn")
        hb, sb = teal(drawn) & ~teal(plain), magenta(drawn) & ~magenta(plain)
        print(f"dashes: pose 1: {int(hb.sum())} teal pixels in {pieces(hb)} pieces, {int(sb.sum())} magenta in "
              f"{pieces(sb)}; {changed(drawn, plain):.2%} of the figure changed")
        if pieces(hb) < 6:
            fail(f"the hydrogen bonds draw {pieces(hb)} teal pieces: expected dashed lines (3 bonds, several dashes each)")
        if pieces(sb) < 2:
            fail(f"the salt bridge draws {pieces(sb)} magenta pieces: expected a dashed line")
        if changed(drawn, plain) > 0.05:
            fail(f"the lines changed {changed(drawn, plain):.1%} of the figure: they should be thin")
        said = cmd("interactions off")
        if said != "interactions · off":
            fail(f"`interactions off` said {said!r}")
        if changed(figure("off"), plain) > 0:
            fail("after `interactions off` the figure is not the one without lines")
        cmd("interactions resn UNL")
        if changed(figure("again"), drawn) > 0:
            fail("`interactions resn UNL` a second time does not draw the same figure")
        # The lines follow the pose: drawn on pose 1 and kept through `pose 2`, they become pose 2's own, those typed
        # on pose 2 itself.
        cmd("interactions off")
        cmd("pose 2")
        until("pose 2 shown", lambda: "pose 2 / " in cmd("objects"), show=lambda: cmd("objects"))
        cmd("interactions resn UNL")
        fresh = figure("fresh")
        cmd("pose 1")
        until("pose 1 shown again", lambda: "pose 1 / " in cmd("objects"), show=lambda: cmd("objects"))
        until("the lines back on pose 1", lambda: changed(figure("back"), drawn) == 0,
              show=lambda: f"{changed(figure('back'), drawn):.2%} of the figure differs from pose 1's lines")
        cmd("pose 2")
        until("pose 2 shown again", lambda: "pose 2 / " in cmd("objects"), show=lambda: cmd("objects"))
        until("the lines following pose 2", lambda: changed(figure("followed"), fresh) == 0,
              show=lambda: f"{changed(figure('followed'), fresh):.2%} of the figure differs from pose 2's own lines")
        cmd("interactions", ok=False)
        cmd("interactions offf", ok=False)
    print("dashes: the engine's interactions drawn as dashed lines in their colours, removed exactly, following the pose")


def gate_empty(_args) -> None:
    """A selection that selects no atoms changes nothing: show, hide, draw and color on it add no rule and say so, the
    figure stays as it was; draw on atoms that are all hidden adds its rule and says they are hidden."""
    import numpy as np

    from gate_checks.common import read_png

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def figure(name: str):
            said = cmd(f"png {name} 800 450")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("the trypsin open", lambda: cmd("objects").startswith("tryp (structure"), show=lambda: cmd("objects"))
        plain = figure("plain")
        said = cmd("select chain B")
        if not said.startswith("select · 0 atoms"):
            fail(f"`select chain B` on trypsin said {said!r}, expected 0 atoms")
        for line, want in (("hide selected", "hide · no atoms"), ("show selected", "show · no atoms"),
                           ("color #ff0000, selected", "colour #ff0000 · no atoms"),
                           ("draw licorice, chain B", "licorice · no atoms")):
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")
        if np.abs(figure("after") - plain).sum(-1).max() > 0:
            fail("lines on a selection of no atoms changed the figure")
        said = cmd("remove 1", ok=False)
        if "there is no rule 1" not in said:
            fail(f"after lines on no atoms, `remove 1` said {said!r}: a rule was added")
        said = cmd("draw licorice, water")
        if said != "licorice · 62 atoms · none drawn: 62 with water off":
            fail(f"`draw licorice, water` (water off) said {said!r}, expected 'licorice · 62 atoms · none drawn: 62 with water off'")
        said = cmd("remove 1")
        if said != "removed rule 1":
            fail(f"the rule on hidden waters was not added: `remove 1` said {said!r}")
    print("empty: lines on no atoms add no rule and leave the figure; draw on hidden atoms says so")


def gate_molecules(_args) -> None:
    """The atoms of one residue are one molecule, and a bond between a polymer residue (protein, nucleic) and another
    kind draws but does not join molecules: in
    haemoglobin, bymol of a haem is the haem (its Fe is bonded to a histidine of the globin), a click on the haem picks
    the haem, and bymol of the globin stays the globin; Mpro's covalent inhibitor (bonded to Cys145) is its own
    molecule, and a click on it picks it."""
    with served_view([("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        until("the haemoglobin open", lambda: cmd("objects").startswith("hb (structure"), show=lambda: cmd("objects"))
        for line, atoms in (("select bymol (resn HEM and chain A)", 43), ("select bymol (chain A and resi 87)", 1069),
                            ("select bymol index 4426", 43)):
            said = cmd(line)
            if not said.startswith(f"select · {atoms} atoms"):
                fail(f"`{line}` said {said!r}, expected {atoms} atoms")
        cmd("level auto")
        said = cmd("pick 4426")  # chain A's haem iron
        if " · select · 43 atoms" not in said:
            fail(f"a click on chain A's haem iron (`pick 4426`) said {said!r}: expected its haem, 43 atoms")
        said = cmd("pick 4400")  # another atom of the same haem
        if " · select · 43 atoms" not in said:
            fail(f"a click on chain A's haem (`pick 4400`) said {said!r}: expected its haem, 43 atoms")
    with served_view([("mpro", PDB_ENTRIES / "6LU7.pdb")]) as (vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        until("Mpro open", lambda: cmd("objects").startswith("mpro (structure"), show=lambda: cmd("objects"))
        said = cmd("select bymol (chain C and resn PJE)")
        if not said.startswith("select · 49 atoms · 6 residues"):
            fail(f"`select bymol (chain C and resn PJE)` said {said!r}: Mpro's inhibitor (bonded to Cys145) should be "
                 f"its own molecule, 49 atoms in 6 residues")
        cmd("level auto")
        said = cmd("pick 2396")  # C20 of the inhibitor's PJE, the atom bonded to Cys145's SG
        if " · select · 49 atoms" not in said:
            fail(f"a click on Mpro's inhibitor (`pick 2396`) said {said!r}: expected the inhibitor, 49 atoms")
    print("molecules: a haem is its own molecule, and so is Mpro's covalent inhibitor; clicks pick them; the globin "
          "stays the globin")


def gate_peptides(_args) -> None:
    """A short chain that holds a residue the tables call a ligand is a ligand, all of it: Mpro's inhibitor N3 (6LU7
    chain C: 02J ALA VAL LEU PJE 010) is one ligand of 49 atoms, not three ligand residues and three of protein; the
    protein chains stay protein."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    s = formats.load(PDB_ENTRIES / "6LU7.pdb")
    categories = s.categories()
    chain = s.chains[s.residue_index]
    inhibitor = chain == "C"
    if int(inhibitor.sum()) != 49:
        fail(f"6LU7's chain C has {int(inhibitor.sum())} atoms, expected 49")
    kinds = set(categories[inhibitor].tolist())
    ligand = int(categories[(s.residue_names[s.residue_index] == "02J")][0])
    if kinds != {ligand}:
        fail(f"6LU7's chain C atoms have categories {sorted(kinds)}: expected all the ligand's ({ligand})")
    protein = int(categories[(chain == "A") & (s.residue_names[s.residue_index] == "ALA")][0])
    if protein == ligand:
        fail("chain A's alanines are ligand: only short chains with a ligand residue may change")
    with served_view([("mpro", PDB_ENTRIES / "6LU7.pdb")]) as (vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        until("Mpro open", lambda: cmd("objects").startswith("mpro (structure"), show=lambda: cmd("objects"))
        for line, want in (("select ligand", "select · 49 atoms · 6 residues"),
                           ("select chain C and protein", "select · 0 atoms · 0 residues")):
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")
    print("peptides: Mpro's peptide inhibitor is one ligand of 49 atoms; the protein stays protein")


def gate_ink(_args) -> None:
    """The interactions' dashes keep their colours in every look: in Illustration, whose ink outline is wide enough to
    cover a thin dash whole, the docking's hydrogen bonds stay teal and its salt bridge magenta, as in Studio."""
    import numpy as np

    from gate_checks.common import read_png
    from gate_checks.spin import components

    receptor, poses = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    with served_view([], ("--poses", f"dock={receptor},{poses}")) as (vitrall, until):
        def cmd(line: str) -> str:
            done = vitrall("cmd", line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        def figure(name: str):
            said = cmd(f"png {name} 1600 900")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def teal(rgb):  # as in the dashes gate
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            return (r < 0.45 * g) & (b > 0.8 * g) & (g > 0.75 * b) & (b > 60)

        def magenta(rgb):
            r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
            return (r > 70) & (g < 0.5 * r) & (b > 0.6 * r)

        def pieces(mask) -> int:
            return sum(int(m.sum()) >= 4 for _top, _left, m in components(mask, corners=False))

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("pose 1")
        until("pose 1 shown", lambda: "pose 1 / " in cmd("objects"), show=lambda: cmd("objects"))
        cmd("focus resn UNL")
        counts = {}
        for look in ("studio", "illustration"):
            cmd(f"look {look}")
            cmd("interactions off")
            plain = figure(f"{look}-plain")
            cmd("interactions resn UNL")
            drawn = figure(f"{look}-drawn")
            hb, sb = teal(drawn) & ~teal(plain), magenta(drawn) & ~magenta(plain)
            counts[look] = (pieces(hb), pieces(sb), int(hb.sum()), int(sb.sum()))
        print(f"ink: (teal pieces, magenta pieces, teal px, magenta px) by look: {counts}")
        for look, (h, s, _, _) in counts.items():
            if h < 6 or s < 2:
                fail(f"in {look}, the dashes show {h} teal pieces and {s} magenta (at least 6 and 2): their colours are "
                     f"lost")
        if counts["illustration"][2] < 0.4 * counts["studio"][2]:
            fail(f"Illustration shows {counts['illustration'][2]} teal pixels against Studio's {counts['studio'][2]}: "
                 f"the ink still covers most of the dashes")
    print("ink: the dashes keep their colours in Studio and Illustration")


def gate_answers(_args) -> None:
    """Commands say what they do: `orbital` takes the menu's labels (homo, lumo, homo-1, lumo+1) as well as numbers,
    `iso` refuses an isovalue outside 0.001–1, and `style cartoon` on a scene without protein says that it draws none."""
    options = ("--orbital", f"benzene={ROOT / 'tests' / 'data' / 'benzene_def2svp.molden'}")
    with served_view([("dna", PDB_ENTRIES / "1BNA.pdb"), ("tryp", PDB_ENTRIES / "3PTB.pdb")], options) as (vitrall, until):
        def run(line: str):
            return vitrall("cmd", line)

        def cmd(line: str) -> str:
            done = run(line)
            if done.returncode != 0:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip()

        def refused(line: str, words: str) -> None:
            done = run(line)
            if done.returncode == 0 or words not in done.stderr:
                fail(f"`{line}` should be refused saying {words!r}: gave {done.returncode}, {done.stdout!r} "
                     f"{done.stderr!r}")

        until("the first scene open", lambda: cmd("objects").startswith("dna ("), show=lambda: cmd("objects"))
        cmd("open benzene")
        until("benzene open", lambda: cmd("objects").startswith("benzene ("), show=lambda: cmd("objects"))
        for line, want in (("orbital homo", "· HOMO"), ("orbital LUMO", "· LUMO"), ("orbital homo-1", "· HOMO-1"),
                           ("orbital lumo+1", "· LUMO+1")):
            said = cmd(line)
            if not (said.startswith("orbital ") and said.endswith(want)):
                fail(f"`{line}` said {said!r}, expected 'orbital N {want}'")
        number = cmd("orbital homo").split()[1]
        if cmd(f"orbital {number}") != cmd("orbital homo"):
            fail(f"`orbital {number}` and `orbital homo` answer differently")
        refused("orbital homo-99", "homo-99")
        refused("orbital sigma", "sigma")
        refused("iso 5", "0.001")
        refused("iso 0.0001", "0.001")
        if cmd("iso 0.05") != "iso 0.05":
            fail("`iso 0.05` is not accepted as before")
        # A molecule with no chain to draw: the cartoon falls back to sticks, and says so.
        said = cmd("style cartoon")
        if said != "style · cartoon · no protein here: drawn as sticks":
            fail(f"`style cartoon` on benzene said {said!r}, expected 'style · cartoon · no protein here: drawn as sticks'")
        cmd("style licorice")
        # DNA has its own cartoon (gate nucleic): nothing to say.
        cmd("open dna")
        until("the DNA open", lambda: cmd("objects").startswith("dna ("), show=lambda: cmd("objects"))
        said = cmd("style cartoon")
        if said != "style · cartoon":
            fail(f"`style cartoon` on DNA said {said!r}, expected 'style · cartoon'")
        cmd("style licorice")
        cmd("open tryp")
        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        said = cmd("style cartoon")
        if said != "style · cartoon":
            fail(f"`style cartoon` on trypsin said {said!r}, expected 'style · cartoon'")
        cmd("style licorice")
    print("answers: orbital takes the menu's labels, iso refuses values out of range, cartoon on DNA says so")


def view_driver(vitrall):
    """The helpers a gate driving the view by `vitrall cmd` uses: run(line) (the process), cmd(line) (its answer, the
    gate failing if it is refused), refused(line, words) (the gate failing unless it is refused saying words) and
    rules() (how many style rules there are, read from the refusal of `remove 99`)."""
    def run(line: str):
        return vitrall("cmd", line)

    def cmd(line: str) -> str:
        done = run(line)
        if done.returncode != 0:
            fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
        return done.stdout.strip()

    def refused(line: str, words: str) -> str:
        done = run(line)
        if done.returncode == 0 or words not in done.stderr:
            fail(f"`{line}` should be refused saying {words!r}: gave {done.returncode}, {done.stdout!r} "
                 f"{done.stderr!r}")
        return done.stderr.strip()

    def rules() -> int:
        said = refused("remove 99", "there is no rule 99")
        match = re.search(r"there is no rule 99: (\d+) rules?", said)
        if not match:
            fail(f"`remove 99` said {said!r}: no rule count in it")
        return int(match.group(1))

    return run, cmd, refused, rules


def gate_undo(_args) -> None:
    """Undo and redo, in the real view driven by `vitrall cmd` on trypsin: each line that changes the
    style, the look, the rules or the clipping plane is one step (`focus` too, with all its lines); `undo` and `redo`
    answer the line they undo or redo, refuse when there is nothing, and a new change drops what could be redone; a
    selection is not a step."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, want: str) -> None:
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")

        def count(want: int, after: str) -> None:
            have = rules()
            if have != want:
                fail(f"after {after}: {have} style rules, expected {want}")

        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        refused("undo", "nothing to undo")
        refused("redo", "nothing to redo")
        cmd("color teal, ligand")
        count(1, "`color teal, ligand`")
        expect("undo", "undo · color teal, ligand")
        count(0, "undoing the colour")
        expect("redo", "redo · color teal, ligand")
        count(1, "redoing the colour")
        refused("redo", "nothing to redo")
        cmd("remove 1")
        expect("undo", "undo · remove 1")
        count(1, "undoing `remove 1`")
        cmd("reset")
        count(0, "`reset`")
        expect("undo", "undo · reset")
        count(1, "undoing `reset`")
        cmd("focus ligand")
        focused = rules()
        if focused <= 1:
            fail(f"`focus ligand` left {focused} rules: it should add its own")
        expect("undo", "undo · focus ligand")
        count(1, "undoing `focus ligand` (one step, all its lines)")
        cmd("select ligand")
        cmd("select protein")
        expect("undo", "undo · color teal, ligand")
        count(0, "undoing past two selections (not steps) to the colour")
        cmd("color orange, ligand")
        refused("redo", "nothing to redo")
        cmd("style cartoon")
        expect("undo", "undo · style cartoon")
        expect("redo", "redo · style cartoon")
        cmd("style spacefill")
        cmd("clip 4")
        expect("undo", "undo · clip 4")
    print("undo: each change is one step, focus too; undo and redo answer their line; selections are not steps")


def gate_reset(_args) -> None:
    """Focus again and reset, in the real view driven by `vitrall cmd` on trypsin: `style` and `clip`
    alone answer the base representation and the plane; a second `focus` replaces the rules the last one added, keeping
    the person's own; `reset` puts back the rules, the base style and the clipping plane."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, want: str) -> None:
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")

        def count(want: int, after: str) -> None:
            have = rules()
            if have != want:
                fail(f"after {after}: {have} style rules, expected {want}")

        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        expect("style", "style · cartoon")  # the default
        expect("clip", "clip · off")
        cmd("style spacefill")  # so that focus's change to cartoon is seen
        cmd("focus ligand")
        focused = rules()
        if focused < 2:
            fail(f"`focus ligand` left {focused} rules")
        expect("style", "style · cartoon")
        if cmd("clip") == "clip · off":
            fail("after `focus ligand`, `clip` says 'clip · off': focus sets the plane")
        cmd("focus ligand")
        count(focused, "a second `focus ligand` (it replaces the first's rules)")
        cmd("focus resn SER and resi 195")
        count(focused, "`focus resn SER and resi 195` after `focus ligand`")
        cmd("color teal, protein")
        cmd("focus ligand")
        count(focused + 1, "`color teal, protein` then `focus ligand` (the person's rule stays)")
        said = cmd("reset")
        if not said.startswith("reset"):
            fail(f"`reset` said {said!r}")
        count(0, "`reset`")
        expect("style", "style · cartoon")
        expect("clip", "clip · off")
        cmd("style licorice")
        cmd("reset")
        expect("style", "style · cartoon")
    print("reset: style and clip answer their state; focus again replaces its rules; reset puts everything back")


def gate_ribbon(_args) -> None:
    """The ribbon taken away by selection, in the real view driven by `vitrall cmd` on trypsin: `style
    cartoon` with `hide cartoon` draws what `style licorice` draws (the same figure, at one size and camera), and both
    differ from the cartoon; `hide cartoon, SEL` and `show cartoon, SEL` answer as rules do."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str) -> "np.ndarray":
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style cartoon")
        ribbon = figure("ribbon")
        said = cmd("hide cartoon")
        if not re.fullmatch(r"hide cartoon · [\d,]+ atoms · [\d,]+ drawn in its place", said):
            fail(f"`hide cartoon` said {said!r}, expected 'hide cartoon · N atoms · M drawn in its place'")
        if rules() != 1:
            fail("`hide cartoon` should add one rule")
        unribboned = figure("unribboned")
        cmd("reset")
        cmd("style licorice")
        sticks = figure("sticks")
        same = float(np.abs(unribboned - sticks).mean())
        apart = float(np.abs(ribbon - sticks).mean())
        if same > 1.0:
            fail(f"`style cartoon` + `hide cartoon` differs from `style licorice` by {same:.2f} per channel")
        if apart < 4 * max(same, 0.5):
            fail(f"the cartoon figure differs from the licorice one by only {apart:.2f} per channel")
        cmd("reset")
        cmd("style cartoon")
        said = cmd("hide cartoon, resi 40-60")
        if not said.startswith("hide cartoon · "):
            fail(f"`hide cartoon, resi 40-60` said {said!r}")
        said = cmd("show cartoon, resi 50")
        if not said.startswith("show cartoon · "):
            fail(f"`show cartoon, resi 50` said {said!r}")
        if rules() != 2:
            fail("`hide cartoon, SEL` and `show cartoon, SEL` should add a rule each")
        said = cmd("hide resi 70")
        if not said.startswith("hide · "):
            fail(f"`hide resi 70` said {said!r}: plain hide must be unchanged")
    print("ribbon: hide cartoon draws licorice where the ribbon was; show/hide cartoon, SEL are rules")


def gate_scenes(_args) -> None:
    """Each scene keeps its own styling, in the real view driven by `vitrall cmd` on trypsin and
    haemoglobin: a scene opened for the first time starts at the default style with no rules and no plane; one opened
    again gets back its base style, rules, selection and plane."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, want: str) -> None:
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")

        def opened(name: str) -> None:
            cmd(f"open {name}")
            until(f"{name} open", lambda: cmd("objects").startswith(f"{name} ("), show=lambda: cmd("objects"))

        until("the first scene open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        cmd("color teal, ligand")
        cmd("select ligand")
        selected = cmd("zoom selected")
        said = cmd("clip 4")
        opened("hb")
        expect("style", "style · cartoon")  # the default
        if rules() != 0:
            fail("haemoglobin, opened for the first time, has rules from trypsin")
        expect("clip", "clip · off")
        refused("zoom selected", "")
        cmd("style ballstick")
        opened("tryp")
        expect("style", "style · licorice")
        if rules() != 1:
            fail("trypsin, opened again, lost its rule")
        expect("clip", said)
        expect("zoom selected", selected)
        opened("hb")
        expect("style", "style · ballstick")
    print("scenes: each scene keeps its style, rules, selection and plane; a new one starts at the default")


def gate_picktext(_args) -> None:
    """Selections made by a click read as a chemist writes them, in the real view driven by `vitrall cmd`
    on trypsin: `pick N` at each level saves a legible expression ('chain A and resn HIS and resi 57'), not
    'byres index N', and `selection` answers the saved text and its counts."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np
    from vitrall import formats

    tryp = formats.load(PDB_ENTRIES / "3PTB.pdb")
    res = tryp.residue_index.astype(np.int64)
    resn = np.asarray(tryp.residue_names)[res]
    resi = np.asarray(tryp.residue_numbers)[res]
    chain = np.asarray(tryp.chains)[res]
    names = np.asarray(tryp.names)

    def atom(rn: str, ri: int, name: str) -> int:
        found = np.flatnonzero((resn == rn) & (resi == ri) & (names == name))
        if len(found) != 1:
            fail(f"3PTB: {len(found)} atoms {rn} {ri} {name}")
        return int(found[0])

    his = atom("HIS", 57, "CA")
    ser = atom("SER", 195, "OG")
    ligand = int(np.flatnonzero(resn == "BEN")[0])
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def saved(after: str, want: str) -> None:
            said = cmd("selection")
            if not said.startswith(f"selection · {want} · "):
                fail(f"after {after}, `selection` said {said!r}, expected 'selection · {want} · N atoms · R residues'")

        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("pick none")  # served_view's readiness probe ran `select all`
        said = cmd("selection")
        if said != "selection · none":
            fail(f"`selection` with nothing selected said {said!r}, expected 'selection · none'")
        cmd(f"pick {his}")
        saved("a pick on HIS 57's CA", "chain A and resn HIS and resi 57")
        cmd(f"pick {ser} toggle")
        saved("a Shift-pick on SER 195", "(chain A and resn HIS and resi 57) or chain A and resn SER and resi 195")
        cmd("level atom")
        cmd(f"pick {his}")
        saved("an atom-level pick", "chain A and resn HIS and resi 57 and name CA")
        cmd("level chain")
        cmd(f"pick {his}")
        saved("a chain-level pick", "chain A")
        cmd("level auto")
        cmd(f"pick {ligand}")
        lchain = str(chain[ligand]).strip()
        want = (f"chain {lchain} and " if lchain else "") + f"resn BEN and resi {int(resi[ligand])}"
        saved("a pick on the benzamidine", want)
        cmd("select protein")
        saved("`select protein`", "protein")
        cmd("pick none")
        if cmd("selection") != "selection · none":
            fail("after `pick none`, `selection` should say 'selection · none'")
    print("picktext: picks save legible selections; `selection` answers the saved text")


def gate_posesel(_args) -> None:
    """The selection kept across poses, and focus kept to ligand-sized selections, in the real view driven
    by `vitrall cmd`: on the docking, a selection made on one pose is re-evaluated by its text on the next; `focus` on
    more than 300 atoms is refused and changes nothing."""
    pose_files = (f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                  f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")], ("--poses", pose_files)) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def saved(after: str, text: str) -> str:
            said = cmd("selection")
            if not said.startswith(f"selection · {text} · "):
                fail(f"after {after}, `selection` said {said!r}, expected 'selection · {text} · …'")
            return said

        until("the first scene open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        before = rules()
        refused("focus protein", "300")
        if rules() != before:
            fail("a refused `focus protein` changed the rules")
        cmd("open dock")
        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("select byres within 4 of ligand")
        first = saved("`select byres within 4 of ligand`", "byres within 4 of ligand")
        cmd("color teal, selected")
        cmd("pose 6")
        until("pose 6 shown", lambda: "pose 6 /" in cmd("objects"), show=lambda: cmd("objects"))
        later = saved("`pose 6`", "byres within 4 of ligand")
        if rules() != 1:
            fail("the rule did not survive the pose change")
        cmd("select byres within 4 of ligand")
        fresh = saved("`select byres within 4 of ligand` again on pose 6", "byres within 4 of ligand")
        if fresh != later:
            fail(f"on pose 6 the kept selection says {later!r}, the same text entered again {fresh!r}: it was not "
                 "re-evaluated on the new pose")
        print(f"posesel: pose 1 {first!r}; pose 6 {later!r}")
        cmd("select ligand")
        cmd("pose 2")
        until("pose 2 shown", lambda: "pose 2 /" in cmd("objects"), show=lambda: cmd("objects"))
        saved("`select ligand` then `pose 2`", "ligand")
    print("posesel: the selection follows the poses by its text; focus refuses a selection too large")


def gate_fixed(_args) -> None:
    """A selection fixed in time says so, in the real view driven by `vitrall cmd` on the synthetic
    membrane trajectory: a `within` selection entered at frame 3 answers 'fixed at frame 3', still at frame 5; one
    that does not depend on positions does not."""
    folder = Path(tempfile.mkdtemp(prefix="vitrall-fixed-"))
    trajectory, _base = synthetic_trajectory(folder)
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        vitrall, until = cleanup.enter_context(served_view(
            [("cage", PDB_ENTRIES / "1L2Y.pdb")], ("--trajectory", f"md={TOPOLOGY},{trajectory}")))
        run, cmd, refused, rules = view_driver(vitrall)
        until("the first scene open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("open md")
        until("the trajectory open", lambda: cmd("objects").startswith("md ("), show=lambda: cmd("objects"),
              seconds=300)
        said = cmd("frame 3")
        if not said.startswith("frame 3 /"):
            fail(f"`frame 3` said {said!r}")
        cmd("select byres within 3 of index 0")
        said = cmd("selection")
        if not said.endswith(" · fixed at frame 3"):
            fail(f"a `within` selection at frame 3: `selection` said {said!r}, expected '… · fixed at frame 3'")
        cmd("frame 5")
        said = cmd("selection")
        if not said.endswith(" · fixed at frame 3"):
            fail(f"at frame 5, `selection` said {said!r}, expected it still '… · fixed at frame 3'")
        cmd("select index 0-10")
        said = cmd("selection")
        if "fixed" in said:
            fail(f"`select index 0-10` does not depend on positions, yet `selection` said {said!r}")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("select within 3 of resi 1")
        if "fixed" in cmd("selection"):
            fail("a `within` selection on a scene without frames is said to be fixed")
    print("fixed: within selections on a trajectory say the frame they were chosen at")


def gate_partners(_args) -> None:
    """The interactions' partners shown, in the real view driven by `vitrall cmd` on the docking:
    with the receptor as cartoon, `interactions resn UNL` draws the residues it names as
    sticks (the figure changes beyond the dashes), `interactions partners off` takes them away again (the figure as
    with the dashes alone), and `interactions off` clears both."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    receptor, poses = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    options = ("--poses", f"dock={receptor},{poses}")
    with served_view([], options) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 640 480")
            if " · saved " not in said:
                fail(f"`png {name} 640 480` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def apart(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 60).mean())

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("style cartoon")
        cmd("orient resn UNL")  # from its clearest side, no ribbon before it, with what is around it
        cmd("zoom within 6 of resn UNL")
        run("interactions distances off")  # the distances' text is not what this gate measures
        plain = figure("plain")
        said = cmd("interactions resn UNL")
        if not said.startswith("interactions · "):
            fail(f"`interactions resn UNL` said {said.splitlines()[0]!r}")
        shown = figure("partners")
        said = cmd("interactions partners off")
        if said != "interactions · partners off":
            fail(f"`interactions partners off` said {said!r}, expected 'interactions · partners off'")
        dashes = figure("dashes")
        said = cmd("interactions partners on")
        if said != "interactions · partners on":
            fail(f"`interactions partners on` said {said!r}, expected 'interactions · partners on'")
        again = figure("again")
        if apart(again, shown) > 0.002:
            fail(f"partners on again differs from the first figure with partners in {apart(again, shown):.2%}")
        if apart(shown, dashes) < 3 * max(apart(dashes, plain), 0.001):
            fail(f"the partners as sticks change the figure in {apart(shown, dashes):.2%} of its pixels, no more than "
                 f"the dashes alone ({apart(dashes, plain):.2%}): they are not drawn")
        if rules() != 0:
            fail("showing the partners added style rules: they are not rules")
        cmd("interactions off")
        off = figure("off")
        if apart(off, plain) > 0.002:
            fail(f"after `interactions off` the figure differs from the plain one in {apart(off, plain):.2%}")
    print("partners: the interactions' residues show as sticks over the cartoon, and go with partners off")


def gate_orient(_args) -> None:
    """`orient SEL`, in the real view driven by `vitrall cmd`: the ligand, coloured orange with the protein
    as cartoon, is seen from its clearest side. Its visible share (its orange pixels with everything drawn, over those
    with the ligand alone, at the same camera) after `orient` and `zoom` is at least 0.6, and 0.15 more than before
    (on main, unoriented: 0.23 and 0.19), for trypsin's benzamidine and haemoglobin's chain A haem; `focus` orients too; an empty selection is
    refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    def orange(image) -> int:
        r, g, b = image[:, :, 0], image[:, :, 1], image[:, :, 2]
        return int(((r > 170) & (g > 70) & (g < 190) & (b < 90) & (r - b > 110)).sum())

    def case(name: str, path: Path, ligand: str, least: float) -> tuple[float, float, float]:
        with served_view([(name, path)]) as (vitrall, until):
            run, cmd, refused, rules = view_driver(vitrall)

            def figure(tag: str):
                said = cmd(f"png {name}-{tag} 640 480")
                if " · saved " not in said:
                    fail(f"`png {name}-{tag} 640 480` said {said!r}")
                return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

            def share(tag: str) -> float:
                seen = orange(figure(tag))
                cmd(f"hide not ({ligand})")
                alone = orange(figure(f"{tag}-alone"))
                cmd("undo")
                if alone < 200:
                    fail(f"{name}: the ligand alone shows {alone} orange pixels at {tag}: too few to measure")
                return seen / alone

            until(f"{name} open", lambda: cmd("objects").startswith(f"{name} ("), show=lambda: cmd("objects"))
            cmd("scheme element")  # the ligand told by its orange: no scheme colour near it (sheets are amber)
            cmd("style cartoon")
            cmd(f"draw licorice, {ligand}")
            cmd(f"color orange, {ligand}")
            cmd(f"zoom {ligand}")
            before = share("before")
            said = cmd(f"orient {ligand}")
            if not re.fullmatch(r"orient · \d+ atoms · \d+ in front", said):
                fail(f"`orient {ligand}` said {said!r}, expected 'orient · A atoms · B in front'")
            cmd(f"zoom {ligand}")
            after = share("oriented")
            if after < least or after < before + 0.1:
                fail(f"{name}: after `orient`, {after:.0%} of {ligand} shows (before {before:.0%}); at least "
                     f"{least:.0%}, and 10 points more than before, expected")
            cmd("reset")
            cmd("scheme element")  # reset gives back the opening's scheme
            cmd(f"draw licorice, {ligand}")
            cmd(f"color orange, {ligand}")
            cmd(f"focus {ligand}")
            cmd(f"color orange, {ligand}")
            focused = share("focused")
            if focused < least - 0.05:  # focus also draws the pocket's side chains
                fail(f"{name}: after `focus`, {focused:.0%} of {ligand} shows; at least {least - 0.05:.0%} expected")
            refused("orient resn XYZ", "")
            return before, after, focused

    tryp = case("tryp", PDB_ENTRIES / "3PTB.pdb", "resn BEN", 0.6)
    hb = case("hb", PDB_ENTRIES / "4HHB.pdb", "resn HEM and chain A", 0.6)
    print(f"orient: benzamidine {tryp[0]:.0%} → {tryp[1]:.0%} (focus {tryp[2]:.0%}); haem {hb[0]:.0%} → {hb[1]:.0%} "
          f"(focus {hb[2]:.0%})")


def gate_labels(_args) -> None:
    """Residue labels, in the real view driven by `vitrall cmd` on trypsin and haemoglobin: `label
    SEL` adds one label per residue, `label` alone counts them, `label off` removes them, opening another scene clears
    them, and a `png` figure carries them (it differs from one without in a small part, with dark text there)."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, want: str) -> None:
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}, expected {want!r}")

        until("the trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        expect("label", "label · none")
        expect("label resn HIS", "label · 3 residues")
        expect("label", "label · 3 labels")
        cmd("select resn SER and resi 195")
        expect("label selected", "label · 1 residue")
        expect("label", "label · 4 labels")
        expect("label off", "label · off")
        expect("label", "label · none")
        refused("label resn", "resn")
        cmd("label resn HIS")
        cmd("open hb")
        until("haemoglobin open", lambda: cmd("objects").startswith("hb ("), show=lambda: cmd("objects"))
        expect("label", "label · none")
        # Figures carry the labels: a png with labels differs from one without, and only in part.
        sys.path.insert(0, str(ROOT / "src"))
        import numpy as np

        from gate_checks.common import read_png
        cmd("open tryp")
        until("trypsin open again", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))

        def figure(name: str):
            said = cmd(f"png {name} 640 480")
            if " · saved " not in said:
                fail(f"`png {name} 640 480` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        cmd("label off")
        plain = figure("plain")
        cmd("label resn HIS")
        labelled = figure("labelled")
        changed = np.abs(plain - labelled).sum(-1) > 60
        share = float(changed.mean())
        if not 0.0005 < share < 0.08:
            fail(f"a figure with 3 residue labels differs from one without in {share:.2%} of its pixels; expected a "
                 "small part (the labels' text)")
        dark = (labelled.sum(-1) < 330) & changed  # in its carbons' colour, darkened
        if dark.sum() < 30:
            fail(f"the labelled figure has {int(dark.sum())} dark text pixels where it differs; expected the labels' text")
    print("labels: label SEL adds residue labels, label off removes them, a new scene starts with none; figures carry "
          "them")


def gate_distances(_args) -> None:
    """The interactions' distances written on their lines, in the real view driven by `vitrall cmd` on the
    docking: after `focus` and `interactions` on the ligand, a figure carries the
    distances (it differs from one with `interactions distances off` in a small part, with dark text there); on
    again gives the first figure back; `label off` leaves them; `interactions off` takes them away."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    receptor, poses = POSE_FIXTURES / "3PTB_receptor.pdbqt", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    options = ("--poses", f"dock={receptor},{poses}")
    with served_view([], options) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 800 600")
            if " · saved " not in said:
                fail(f"`png {name} 800 600` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def answer(line: str, expected: str) -> None:
            said = cmd(line)
            if said != expected:
                fail(f"`{line}` said {said!r}, expected {expected!r}")

        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("focus resn UNL")
        cmd("pick none")
        said = cmd("interactions resn UNL")
        if not said.startswith("interactions · "):
            fail(f"`interactions resn UNL` said {said.splitlines()[0]!r}")
        shown = figure("distances")
        answer("interactions distances off", "interactions · distances off")
        bare = figure("bare")
        changed = np.abs(shown - bare).sum(-1) > 60
        share = float(changed.mean())
        if not 0.0003 < share < 0.06:
            fail(f"the distances change {share:.2%} of the figure; expected a small part (their text)")
        dark = (shown.sum(-1) < 330) & changed  # a dark grey
        if dark.sum() < 30:
            fail(f"where the distances are drawn, {int(dark.sum())} dark text pixels; expected their text")
        answer("interactions distances on", "interactions · distances on")
        if float((np.abs(figure("again") - shown).sum(-1) > 60).mean()) > 0.002:
            fail("distances on again does not give the first figure back")
        cmd("label off")
        if float((np.abs(figure("labels-off") - shown).sum(-1) > 60).mean()) > 0.002:
            fail("`label off` took the interactions' distances away: they are not residue labels")
        cmd("interactions off")
        cmd("interactions distances on")
        cleared = figure("cleared")
        if float((np.abs(cleared - bare).sum(-1) > 60).mean()) < 0.0003:
            fail("after `interactions off` the figure still looks like one with the dashes")
    print(f"distances: the interactions' distances are written on their lines ({share:.2%} of the figure)")


def gate_schemes(_args) -> None:
    """The colour schemes by chain, secondary structure and sequence, in the real view driven by `vitrall
    cmd` on haemoglobin (4HHB, four chains) as cartoon: each scheme answers `scheme · NAME`, and the figure's coloured
    pixels fall in more hues than with the element scheme (whose ribbon is one colour): at least four with `scheme
    chain`, two with `scheme ss`, five with `scheme rainbow`; the same scheme twice gives the same figure, and
    `scheme element` gives back the first one."""
    sys.path.insert(0, str(ROOT / "src"))
    import colorsys

    import numpy as np

    from gate_checks.common import read_png
    with served_view([("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def hues(image) -> int:
            """The 20° hue bins holding at least 2% of the figure's coloured pixels (saturation and value over 0.25)."""
            pixels = image.reshape(-1, 3) / 255.0
            bins = []
            for r, g, b in pixels[::7]:
                h, s, v = colorsys.rgb_to_hsv(r, g, b)
                if s > 0.25 and v > 0.25:
                    bins.append(int(h * 18) % 18)
            if not bins:
                return 0
            counts = np.bincount(np.array(bins), minlength=18)
            return int((counts >= 0.02 * len(bins)).sum())

        def apart(a, b) -> float:
            return float((np.abs(a - b).sum(-1) > 60).mean())

        until("haemoglobin open", lambda: cmd("objects").startswith("hb ("), show=lambda: cmd("objects"))
        cmd("scheme element")  # a structure opens coloured by chain or ss: the element scheme is the baseline
        cmd("style cartoon")
        element = figure("element")
        base = hues(element)
        seen = {}
        for name, most in (("chain", 4), ("ss", 2), ("rainbow", 5)):
            said = cmd(f"scheme {name}")
            if said != f"scheme · {name}":
                fail(f"`scheme {name}` said {said!r}, expected 'scheme · {name}'")
            shown = figure(name)
            count = hues(shown)
            if count < max(most, base + 1):
                fail(f"`scheme {name}`: the figure's colours fall in {count} hues (the element scheme's in {base}); "
                     f"at least {max(most, base + 1)} expected")
            again = figure(f"{name}-again")
            if apart(again, shown) > 0.002:
                fail(f"`scheme {name}` twice gives figures {apart(again, shown):.2%} apart")
            seen[name] = shown
        if apart(seen["chain"], seen["rainbow"]) < 0.05:
            fail("`scheme chain` and `scheme rainbow` give nearly the same figure")
        if rules() != 0:
            fail("a scheme added style rules")
        cmd("scheme element")
        if apart(figure("element-again"), element) > 0.002:
            fail("`scheme element` does not give back the element figure")
        refused("scheme rainbows", "unknown scheme")
    print(f"schemes: chain, ss and rainbow colour haemoglobin's cartoon in more hues than element ({base})")


def gate_thickness(_args) -> None:
    """Stick thickness, in the real view driven by `vitrall cmd` on trypsin as licorice: `thickness 2`
    answers `thickness · 2` and draws thicker sticks (the figure covers more of its background), `thickness` alone
    answers the value, `undo` gives the first figure back, out-of-range and unknown values are refused, and no rule is
    added."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def covered(image) -> float:
            """The share of pixels unlike the corner's (the background's)."""
            return float((np.abs(image - image[0, 0]).sum(-1) > 30).mean())

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        said = cmd("thickness")
        if said != "thickness · 1":
            fail(f"`thickness` alone said {said!r}, expected 'thickness · 1'")
        thin = figure("thin")
        said = cmd("thickness 2")
        if said != "thickness · 2":
            fail(f"`thickness 2` said {said!r}, expected 'thickness · 2'")
        if cmd("thickness") != "thickness · 2":
            fail(f"`thickness` alone after `thickness 2` said {cmd('thickness')!r}")
        thick = figure("thick")
        if covered(thick) < covered(thin) * 1.15:
            fail(f"`thickness 2` covers {covered(thick):.1%} of the figure, `thickness 1` {covered(thin):.1%}: the "
                 "sticks are not thicker")
        if rules() != 0:
            fail("`thickness 2` added a style rule")
        cmd("undo")
        if cmd("thickness") != "thickness · 1":
            fail(f"after `undo` `thickness` said {cmd('thickness')!r}")
        if float(np.abs(figure("undone") - thin).mean()) > 1.0:
            fail("after `undo` the figure is not the thin one")
        refused("thickness 9", "0.5")
        refused("thickness thick", "0.5")
        cmd("thickness 0.5")
    print(f"thickness: sticks at 2 cover {covered(thick):.1%} of the figure, at 1 {covered(thin):.1%}")


def gate_modifiers(_args) -> None:
    """The figure's modifiers over the looks, in the real view driven by `vitrall cmd` on trypsin in the
    studio look: `background` takes a named or #hex colour (the figure's corner is that colour) and `look` (the look's
    own again); `outline off` takes the outlines away (the edges no longer darkened); `shadows off` takes the occlusion away (the molecule
    lighter); the modifiers stay across a change of look; `undo` steps back over them; no rule is added."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def answer(line: str, expected: str) -> None:
            said = cmd(line)
            if said != expected:
                fail(f"`{line}` said {said!r}, expected {expected!r}")

        def corner(image) -> list[int]:
            return [int(v) for v in image[2, 2]]

        def near(a, b, tolerance: int = 4) -> bool:
            return all(abs(x - y) <= tolerance for x, y in zip(a, b))

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("look studio")
        answer("background", "background · look")
        plain = figure("plain")
        if not near(corner(plain), [255, 255, 255]):
            fail(f"studio's background is {corner(plain)}, not white")
        answer("background black", "background · black")
        if not near(corner(figure("black")), [0, 0, 0]):
            fail("`background black`: the figure's corner is not black")
        answer("background #336699", "background · #336699")
        if not near(corner(figure("hex")), [0x33, 0x66, 0x99]):
            fail("`background #336699`: the figure's corner is not #336699")
        cmd("undo")
        if cmd("background") != "background · black":
            fail(f"after `undo`, `background` said {cmd('background')!r}, expected the black before")
        answer("background look", "background · look")
        if not near(corner(figure("own")), [255, 255, 255]):
            fail("`background look` does not give the look's white back")

        def lightness(image) -> float:
            shown = np.abs(image - image[2, 2]).sum(-1) > 30
            return float(image[shown].mean()) if shown.any() else 0.0

        answer("outline off", "outline · off")
        unlined = figure("unlined")
        # The outlines darken the edges (studio's are not black): with them, a share of the pixels is darker than
        # without, and none lighter (measured on trypsin: 3.7% darker by more than 30, none lighter).
        step = plain.sum(-1) - unlined.sum(-1)
        if float((step < -30).mean()) < 0.005 or float((step > 30).mean()) > 0.002:
            fail(f"`outline off`: {float((step < -30).mean()):.2%} of the pixels were darker with the outlines and "
                 f"{float((step > 30).mean()):.2%} lighter; the outlines should darken edges only")
        answer("outline on", "outline · on")
        answer("shadows off", "shadows · off")
        flat = figure("flat")
        if lightness(flat) < lightness(plain) + 4:
            fail(f"`shadows off`: the molecule's mean value {lightness(flat):.1f}, with shadows {lightness(plain):.1f}")
        cmd("look illustration")
        answer("shadows", "shadows · off")
        cmd("shadows on")
        cmd("look studio")
        if float(np.abs(figure("back") - plain).mean()) > 1.0:
            fail("with every modifier back on and the look studio again, the figure is not the first one")
        refused("background mauve-ish", "background")
        refused("outline maybe", "outline")
        if rules() != 0:
            fail("a modifier added a style rule")
    print("modifiers: background, outline and shadows change the figure over the look, and come back")


def gate_illustration(_args) -> None:
    """The Illustration look without ink stains, in the real view driven by `vitrall cmd` on trypsin and
    haemoglobin as cartoon: at 960×540, the ink in blobs (dark pixels whose 7×7 neighbourhood is at least 70% dark:
    wider than an outline, even where two lines meet between close ribbons) is at most a quarter of what it was (on
    main before the change: 1.6% and 2.0% of the figure), while the outlines stay (dark pixels at least 30% of what they
    were: 5.3% and 8.2%)."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    before = {"tryp": (0.0530, 0.0161), "hb": (0.0820, 0.0197)}

    def ink(image) -> tuple[float, float]:
        dark = (image.sum(-1) < 150).astype(float)
        h, w = dark.shape
        pad = np.pad(dark, 3)
        around = sum(pad[dy:dy + h, dx:dx + w] for dy in range(7) for dx in range(7)) / 49.0
        return float(dark.mean()), float(((around >= 0.7) & (dark > 0)).mean())

    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        seen = {}
        for name in ("tryp", "hb"):
            if name == "hb":
                cmd("open hb")
                until("haemoglobin open", lambda: cmd("objects").startswith("hb ("), show=lambda: cmd("objects"))
            cmd("style cartoon")
            cmd("look illustration")
            said = cmd(f"png illustration-{name} 960 540")
            if " · saved " not in said:
                fail(f"`png illustration-{name} 960 540` said {said!r}")
            dark, blobs = ink(read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int))
            was_dark, was_blobs = before[name]
            if blobs > 0.25 * was_blobs:
                fail(f"{name}: ink in blobs covers {blobs:.2%} of the Illustration figure (before the change "
                     f"{was_blobs:.2%}); at most a quarter expected")
            if dark < 0.3 * was_dark:
                fail(f"{name}: dark pixels cover {dark:.2%} (before {was_dark:.2%}): the outlines are gone")
            seen[name] = (dark, blobs)
    print("illustration: " + "; ".join(f"{n} ink {d:.2%}, in blobs {b:.2%}" for n, (d, b) in seen.items()))


def gate_help(_args) -> None:
    """`help`, in the real view driven by `vitrall cmd` on trypsin: `help` lists every command registered,
    one line each, as its usage; `help NAME` answers that command's usage and what it does; an unknown name is
    refused; an unknown command's refusal points at `help`."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        listed = cmd("help").splitlines()
        if len(listed) < 30:
            fail(f"`help` lists {len(listed)} lines; every command (over 30) expected")
        words = {line.split()[0] for line in listed if line.strip()}
        for name in ("open", "select", "zoom", "focus", "clip", "png", "style", "scheme", "look", "undo", "reset",
                     "interactions", "help"):
            if name not in words:
                fail(f"`help` does not list {name}: {sorted(words)}")
        said = cmd("help png")
        if not said.startswith("png NAME"):
            fail(f"`help png` said {said!r}; expected the usage 'png NAME …' first")
        if len(said.splitlines()) < 2 or len(said.splitlines()[1].split()) < 4:
            fail(f"`help png` said {said!r}; expected a second line saying what it does")
        said = cmd("help FOCUS")
        if not said.startswith("focus SEL"):
            fail(f"`help FOCUS` said {said!r}; names are read in any case")
        refused("help nothing", "unknown command 'nothing'")
        said = refused("frobnicate", "unknown command 'frobnicate'")
        if "help" not in said:
            fail(f"an unknown command's refusal does not point at help: {said!r}")
    print(f"help: {len(listed)} commands listed, each with its usage")


def gate_measures(_args) -> None:
    """Distances and angles, in the real view driven by `vitrall cmd` on trypsin: `distance` and `angle`
    answer what numpy computes from the file (±0.01 Å, ±0.1°) and draw dashes (the figure changes); `measures`
    lists them; `measures off` takes them away (the figure as before); no rule is added; empty selections are
    refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    from vitrall import formats
    s = formats.load(PDB_ENTRIES / "3PTB.pdb")
    names = [str(n).strip() for n in s.names]

    def atom(resi: int, name: str) -> np.ndarray:
        for i in range(s.atom_count):
            if int(s.residue_numbers[s.residue_index[i]]) == resi and names[i] == name:
                return np.asarray(s.positions[i], dtype=float)
        fail(f"3PTB.pdb has no atom {name} in residue {resi}")

    his, ser, asp = atom(57, "NE2"), atom(195, "OG"), atom(102, "OD1")
    distance = float(np.linalg.norm(his - ser))
    u, v = ser - his, asp - his
    angle = float(np.degrees(np.arccos(np.dot(u, v) / np.linalg.norm(u) / np.linalg.norm(v))))
    a, b, c = "resi 195 and name OG", "resi 57 and name NE2", "resi 102 and name OD1"
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        cmd("zoom resi 57 or resi 102 or resi 195")
        plain = figure("plain")
        said = cmd(f"distance {b}, {a}")
        m = re.fullmatch(r"distance · (\d+\.\d\d) Å", said)
        if not m or abs(float(m.group(1)) - distance) > 0.01:
            fail(f"`distance` said {said!r}; numpy gives {distance:.2f} Å")
        said = cmd(f"angle {a}, {b}, {c}")
        m = re.fullmatch(r"angle · (\d+\.\d)°", said)
        if not m or abs(float(m.group(1)) - angle) > 0.1:
            fail(f"`angle` said {said!r}; numpy gives {angle:.1f}°")
        listed = cmd("measures").splitlines()
        if len(listed) != 2 or not listed[0].startswith("1 · distance") or not listed[1].startswith("2 · angle"):
            fail(f"`measures` said {listed!r}; expected '1 · distance …' and '2 · angle …'")
        drawn = figure("measured")
        if float((np.abs(drawn - plain).sum(-1) > 60).mean()) < 0.001:
            fail("the measures drew nothing on the figure")
        if rules() != 0:
            fail("a measure added a style rule")
        said = cmd("measures off")
        if said != "measures · off":
            fail(f"`measures off` said {said!r}, expected 'measures · off'")
        if float(np.abs(figure("cleared") - plain).mean()) > 1.0:
            fail("after `measures off` the figure is not the plain one")
        if cmd("measures") != "no measures":
            fail(f"`measures` after off said {cmd('measures')!r}, expected 'no measures'")
        refused("distance resn XYZ, resi 57", "")
        refused(f"angle {a}, {b}", "")
    print(f"measures: distance {distance:.2f} Å and angle {angle:.1f}° as numpy has them, drawn and cleared")


def gate_align(_args) -> None:
    """Alignment and RMSD on a trajectory, in the real view driven by `vitrall cmd` on the synthetic
    membrane trajectory (each frame the first one moved along x): unaligned, frame 5's figure differs from frame 1's;
    after `align protein` at frame 1, frame 5's figure is frame 1's (the motion fitted away); `rmsd protein` answers
    0.00 Å for a rigid motion; `align off` gives the motion back."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    folder = Path(tempfile.mkdtemp(prefix="vitrall-align-"))
    trajectory, _base = synthetic_trajectory(folder)
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        vitrall, until = cleanup.enter_context(served_view(
            [("cage", PDB_ENTRIES / "1L2Y.pdb")], ("--trajectory", f"md={TOPOLOGY},{trajectory}")))
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def at(k: int) -> None:
            said = cmd(f"frame {k}")
            if not said.startswith(f"frame {k} /"):
                fail(f"`frame {k}` said {said!r}")

        until("the first scene open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("open md")
        until("the trajectory open", lambda: cmd("objects").startswith("md ("), show=lambda: cmd("objects"),
              seconds=300)
        cmd("style cartoon")
        at(1)
        first = figure("frame1")
        at(5)
        moved = figure("frame5")
        if float(np.abs(moved - first).mean()) < 2.0:
            fail("unaligned, frame 5 looks like frame 1: the synthetic motion is not visible")
        at(1)
        said = cmd("align protein")
        if not said.startswith("align · protein · on frame 1"):
            fail(f"`align protein` said {said!r}, expected 'align · protein · on frame 1 …'")
        at(5)
        fitted = figure("aligned5")
        if float(np.abs(fitted - first).mean()) > 1.0:
            fail(f"aligned, frame 5 differs from frame 1 by {float(np.abs(fitted - first).mean()):.2f}")
        said = cmd("rmsd protein")
        m = re.fullmatch(r"rmsd · protein · frame 5 against frame 1 · (\d+\.\d\d) Å( after its own fit · 0\.00 Å as aligned)?", said)
        if not m or float(m.group(1)) > 0.01:
            fail(f"`rmsd protein` said {said!r}; a rigid motion gives 0.00 Å")
        if cmd("align") != "align · protein · on frame 1":
            fail(f"`align` alone said {cmd('align')!r}")
        said = cmd("align off")
        if said != "align · off":
            fail(f"`align off` said {said!r}, expected 'align · off'")
        if float(np.abs(figure("unaligned5") - moved).mean()) > 1.0:
            fail("after `align off`, frame 5 is not where it was before the alignment")
        refused("align resn XYZ", "")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        refused("align protein", "trajectory")
    print("align: frame 5 fitted onto frame 1 on the protein, RMSD 0.00 Å for a rigid motion, and off again")


def gate_overlay(_args) -> None:
    """Poses compared superimposed, in the real view driven by `vitrall cmd` on the docking: `pose add N`
    adds pose N's atoms (not the receptor) as an object of their own, `dock-N`, with one rule colouring its carbons;
    it stays while other poses are shown and is drawn in figures; `close dock-N` takes it away (the figure as
    before); a pose added twice, a number out of range and a scene without poses are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    pose_files = (f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                  f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")], ("--poses", pose_files)) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("the first scene open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        refused("pose add 2", "no poses are open")
        cmd("open dock")
        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("zoom ligand")
        plain = figure("plain")
        before = rules()
        said = cmd("pose add 2")
        m = re.fullmatch(r"pose add · dock-2 · (\d+) atoms", said)
        if not m:
            fail(f"`pose add 2` said {said!r}, expected 'pose add · dock-2 · N atoms'")
        atoms = int(m.group(1))
        until("pose 2 added", lambda: "dock-2" in cmd("objects"), show=lambda: cmd("objects"))
        if rules() != before + 1:
            fail(f"`pose add 2` should add one rule (its carbons' colour): {rules() - before} added")
        said = cmd("select object dock-2")
        if not said.startswith(f"select · {atoms} atoms"):
            fail(f"`select object dock-2` said {said!r}; expected the pose's {atoms} atoms")
        cmd("pick none")
        added = figure("added")
        if float((np.abs(added - plain).sum(-1) > 60).mean()) < 0.0005:
            fail("the added pose is not drawn in the figure")
        cmd("pose 5")
        until("pose 5 shown", lambda: "pose 5 /" in cmd("objects"), show=lambda: cmd("objects"))
        if "dock-2" not in cmd("objects"):
            fail(f"the added pose went when pose 5 was shown: {cmd('objects')!r}")
        refused("pose add 2", "already")
        refused("pose add 99", "")
        cmd("pose 1")
        until("pose 1 shown", lambda: "pose 1 /" in cmd("objects"), show=lambda: cmd("objects"))
        cmd("close dock-2")
        until("pose 2 closed", lambda: "dock-2" not in cmd("objects"), show=lambda: cmd("objects"))
        back = figure("closed")
        if float(np.abs(back - plain).mean()) > 1.0:
            fail(f"after `close dock-2` the figure differs from before by {float(np.abs(back - plain).mean()):.2f}")
    print(f"overlay: pose 2 ({atoms} atoms) added as dock-2, kept across poses, drawn, and closed again")


def gate_box(_args) -> None:
    """The periodic box and centring, in the real view driven by `vitrall cmd`: on the synthetic membrane
    trajectory (each frame the first one moved along x) `box on` answers the restart's cell and draws it (the figure
    changes), `box off` takes it away; on trypsin it is the crystal's cell (CRYST1); a scene without a cell is
    refused. `center protein` at frame 1 keeps the protein's centre still: frame 5's figure is frame 1's but for the
    box's edges, which move with the fit (the molecule drifts inside a fixed cell); `center off` gives the motion back."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    folder = Path(tempfile.mkdtemp(prefix="vitrall-box-"))
    trajectory, _base = synthetic_trajectory(folder)
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        vitrall, until = cleanup.enter_context(served_view(
            [("cage", PDB_ENTRIES / "1L2Y.pdb"), ("tryp", PDB_ENTRIES / "3PTB.pdb")],
            ("--trajectory", f"md={TOPOLOGY},{trajectory}")))
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def at(k: int) -> None:
            said = cmd(f"frame {k}")
            if not said.startswith(f"frame {k} /"):
                fail(f"`frame {k}` said {said!r}")

        def differ(a, b) -> float:
            return float(np.abs(a - b).mean())

        until("the first scene open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        refused("box on", "no periodic box")
        cmd("open tryp")
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        said = cmd("box on")
        if said != "box · on · 54.9 × 58.5 × 67.6 Å":
            fail(f"`box on` on trypsin said {said!r}, expected its crystal cell 'box · on · 54.9 × 58.5 × 67.6 Å'")
        cmd("box off")
        cmd("open md")
        until("the trajectory open", lambda: cmd("objects").startswith("md ("), show=lambda: cmd("objects"),
              seconds=300)
        cmd("style cartoon")
        at(1)
        plain = figure("plain1")
        said = cmd("box on")
        if said != "box · on · 150.2 × 150.2 × 213.3 Å":
            fail(f"`box on` said {said!r}, expected the restart's cell 'box · on · 150.2 × 150.2 × 213.3 Å'")
        boxed1 = figure("boxed1")
        if float((np.abs(boxed1 - plain).sum(-1) > 60).mean()) < 0.0005:
            fail("`box on` drew nothing on the figure")
        if cmd("box") != "box · on · 150.2 × 150.2 × 213.3 Å":
            fail(f"`box` alone said {cmd('box')!r}")
        at(5)
        moved = figure("boxed5")
        if differ(moved, boxed1) < 2.0:
            fail("unaligned, frame 5 looks like frame 1: the synthetic motion is not visible")
        at(1)
        said = cmd("center protein")
        if not said.startswith("center · protein · on frame 1"):
            fail(f"`center protein` said {said!r}, expected 'center · protein · on frame 1 …'")
        at(5)
        centred = figure("centred5")
        # The molecule moves inside a fixed cell, so centring it moves the cell the other way (by 4 × SHIFT Å, about
        # 2 px here): only the box's edges may differ from frame 1's figure, and they must.
        edges = np.abs(boxed1 - plain).sum(-1) > 60
        near = edges.copy()
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                near |= np.roll(np.roll(edges, dy, 0), dx, 1)
        changed = np.abs(centred - boxed1).sum(-1) > 60
        if float(changed.mean()) < 0.0005:
            fail("centred, frame 5's box did not move: the cell's corners should go through the fit")
        # Rounding alone changes a pixel here and there of so many thin sticks (0.1% on a Mac, none on the protein's
        # ribbon); a centring 0.001 Å off changes 3.7% of them.
        if float((changed & ~near).mean()) > 0.002:
            fail(f"centred, frame 5 differs from frame 1 away from the box's edges ({float((changed & ~near).mean()):.2%} "
                 "of the figure): the molecule is not held still")
        if cmd("center") != "center · protein · on frame 1":
            fail(f"`center` alone said {cmd('center')!r}")
        if cmd("center off") != "center · off":
            fail("`center off` did not answer 'center · off'")
        if differ(figure("uncentred5"), moved) > 1.0:
            fail("after `center off`, frame 5 is not where it was")
        if cmd("box off") != "box · off":
            fail("`box off` did not answer 'box · off'")
        at(1)
        if differ(figure("unboxed1"), plain) > 1.0:
            fail("after `box off`, the figure is not the plain one")
        refused("center resn XYZ", "")
    print("box: the crystal's and the restart's cells drawn and answered; center keeps the protein still, the box moving with the fit")


def gate_view(_args) -> None:
    """The camera as a line, in the real view driven by `vitrall cmd` on trypsin: `view` answers the
    camera as `view · X Y Z · QX QY QZ QW · D`; that text, pasted back after the camera moved, gives the same figure;
    a wrong count of numbers, a zero rotation and a negative distance are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("orient resn BEN")
        cmd("zoom resn BEN or resi 189")
        said = cmd("view")
        number = r"-?\d+\.\d+"
        if not re.fullmatch(rf"view · {number} {number} {number} · {number} {number} {number} {number} · {number}", said):
            fail(f"`view` said {said!r}, expected 'view · X Y Z · QX QY QZ QW · D'")
        first = figure("first")
        cmd("orient protein")
        cmd("zoom protein")
        moved = figure("moved")
        if float(np.abs(moved - first).mean()) < 2.0:
            fail("the camera did not move between the two views")
        again = cmd(said)
        given = [float(x) for x in re.findall(number, said)]
        got = [float(x) for x in re.findall(number, again)]
        tolerance = [0.0015] * 3 + [0.00003] * 4 + [0.015]
        if len(got) != 8 or any(abs(a - b) > t for a, b, t in zip(given, got, tolerance)):
            fail(f"`{said}` answered {again!r}; it should answer the camera it set (the same numbers, to their last "
                 f"digit)")
        back = figure("back")
        if float(np.abs(back - first).mean()) > 1.0:
            fail(f"the view pasted back differs from the first by {float(np.abs(back - first).mean()):.2f}")
        refused("view 1 2 3", "")
        refused("view 0 0 0 0 0 0 0 50", "")
        refused("view 0 0 0 0 0 0 1 -5", "")
    print("view: the camera answered as a line, pasted back to the same figure; wrong lines refused")


def gate_session(_args) -> None:
    """Sessions, in the real view driven by `vitrall cmd`: on trypsin styled, labelled, measured, selected
    and turned, `session save s1` writes the command lines that rebuild it (a text file next to the figures, one
    command per line); after another scene is opened, `session open s1` gives the same figure, rules, selection,
    measures and camera. On the docking, the pose shown and a kept pose come back too. An unknown session and a bad
    name are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    pose_files = (f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                  f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("cage", PDB_ENTRIES / "1L2Y.pdb")],
                     ("--poses", pose_files)) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def state() -> dict:
            return {line: cmd(line) for line in ("selection", "measures", "label", "view", "objects")}

        def saved(line: str) -> Path:
            said = cmd(line)
            m = re.fullmatch(r"session save · (\S+)\.vitrall · (\d+) lines · saved (.+)", said)
            if not m:
                fail(f"`{line}` said {said!r}, expected 'session save · NAME.vitrall · N lines · saved PATH'")
            path = Path(m.group(3))
            if not path.is_file() or len(path.read_text().splitlines()) != int(m.group(2)):
                fail(f"`{line}`: {path} is not a file of {m.group(2)} lines")
            return path

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        cmd("color teal, resn BEN")
        cmd("hide water")
        cmd("look illustration")
        cmd("background black")
        cmd("label resi 189 or resi 195")
        cmd("distance resi 57 and name NE2, resi 195 and name OG")
        cmd("orient resn BEN")
        cmd("zoom resn BEN or resi 189")
        cmd("clip resn BEN")
        cmd("select resi 189")
        before, count, plain = state(), rules(), figure("before")
        path = saved("session save s1")
        text = path.read_text()
        for word in ("open tryp", "look illustration", "distance ", "view ", "select "):
            if word not in text:
                fail(f"the session file has no line with {word.strip()!r}:\n{text}")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        said = cmd("session open s1")
        if not re.fullmatch(r"session open · s1 · \d+ lines", said):
            fail(f"`session open s1` said {said!r}, expected 'session open · s1 · N lines'")
        until("trypsin back", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        after = state()
        for key, value in before.items():
            if key == "view":
                a = [float(x) for x in re.findall(r"-?\d+\.\d+", value)]
                b = [float(x) for x in re.findall(r"-?\d+\.\d+", after[key])]
                if len(a) != len(b) or any(abs(x - y) > 0.002 for x, y in zip(a, b)):
                    fail(f"the camera came back as {after[key]!r}, it was {value!r}")
            elif after[key] != value:
                fail(f"after `session open s1`, `{key}` says {after[key]!r}; it said {value!r}")
        if rules() != count:
            fail(f"after `session open s1`, {rules()} rules; there were {count}")
        if float(np.abs(figure("after") - plain).mean()) > 1.0:
            fail("after `session open s1` the figure differs from the one saved")
        cmd("open dock")
        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("pose 3")
        until("pose 3 shown", lambda: "pose 3 /" in cmd("objects"), show=lambda: cmd("objects"))
        cmd("pose add 5")
        until("pose 5 kept", lambda: "dock-5" in cmd("objects"), show=lambda: cmd("objects"))
        docked, docked_rules = cmd("objects"), rules()
        saved("session save s2")
        cmd("open tryp")
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("session open s2")
        until("the docking back", lambda: cmd("objects") == docked, show=lambda: cmd("objects"))
        if rules() != docked_rules:
            fail(f"after `session open s2`, {rules()} rules; there were {docked_rules} (a kept pose's rule twice?)")
        refused("session open nothing", "no session 'nothing'")
        refused("session save bad name", "")
    print("session: trypsin's styling, labels, measure, selection and camera, and the docking's poses, saved and opened")



def gate_sets(_args) -> None:
    """Named sets, in the real view driven by `vitrall cmd` on trypsin: `define NAME = SEL` names the atoms
    SEL selects now, as `select` saves a selection; the name then works wherever a selection does, in any case, a text
    kept with it holding the set's own text instead; `sets` lists them in the order defined; `undefine NAME` removes
    one; bad names, a set of no atoms and unknown names are refused. A set is its atoms, not its words: redefining one
    leaves the sets defined through it as they were. Sets stay with their scene (another scene opened, then this one
    again) and come back with a saved session."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("cage", PDB_ENTRIES / "1L2Y.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, pattern: str) -> re.Match:
            said = cmd(line)
            m = re.fullmatch(pattern, said)
            if not m:
                fail(f"`{line}` said {said!r}, expected {pattern!r}")
            return m

        def counted(line: str) -> tuple[int, int]:
            cmd(line)
            m = expect("selection", r"selection · .+ · (\d+) atoms · (\d+) residues")
            return int(m.group(1)), int(m.group(2))

        def opened(name: str) -> None:
            until(f"{name} open", lambda: cmd("objects").startswith(f"{name} ("), show=lambda: cmd("objects"))

        opened("tryp")
        expect("sets", r"sets · none")
        atoms, residues = counted("select byres within 5 of resn BEN")
        ben, _ = counted("select resn BEN")
        if not 0 < ben < atoms:
            fail(f"benzamidine has {ben} atoms and its pocket {atoms}: expected a few, and fewer than the pocket")
        expect("define pocket = byres within 5 of resn BEN", rf"define pocket · {atoms} atoms · {residues} residues")
        cmd("select none")
        cmd("select pocket")
        expect("selection", rf"selection · byres within 5 of resn BEN · {atoms} atoms · {residues} residues")
        cmd("select none")
        cmd("select POCKET")
        expect("selection", rf"selection · byres within 5 of resn BEN · {atoms} atoms · {residues} residues")
        cmd("select protein and pocket")
        expect("selection", r"selection · protein and \(byres within 5 of resn BEN\) · \d+ atoms · \d+ residues")
        before = rules()
        expect("color red, pocket", rf"colou?r[^·]* · {atoms} atoms")
        if rules() != before + 1:
            fail(f"`color red, pocket` left {rules()} rules; {before + 1} expected")
        cmd("select resn BEN")
        expect("define lig = selected", rf"define lig · {ben} atoms · 1 residues")
        expect("define shell = pocket and not lig", rf"define shell · {atoms - ben} atoms · \d+ residues")
        expect("sets", rf"sets · pocket {atoms} · lig {ben} · shell {atoms - ben}")
        expect("define Pocket = resn CA", r"define Pocket · 1 atoms · 1 residues")
        expect("sets", rf"sets · Pocket 1 · lig {ben} · shell {atoms - ben}")
        refused("define and = protein", "cannot name a set")
        refused("define resn = protein", "cannot name a set")
        refused("define 3x = protein", "cannot name a set")
        refused("define empty = resn ZZZ", "selects no atoms")
        refused("define nothing", "NAME = SEL")
        refused("undefine nowhere", "there is no set 'nowhere'")
        refused("select nowhere", "unknown word 'nowhere'")
        refused("sets now", "")
        expect("undefine LIG", r"undefine lig")
        expect("sets", rf"sets · Pocket 1 · shell {atoms - ben}")
        cmd("open cage")
        opened("cage")
        expect("sets", r"sets · none")
        refused("select shell", "unknown word 'shell'")
        cmd("open tryp")
        opened("tryp")
        expect("sets", rf"sets · Pocket 1 · shell {atoms - ben}")
        said = cmd("session save sets1")
        m = re.fullmatch(r"session save · sets1\.vitrall · \d+ lines · saved (.+)", said)
        if not m:
            fail(f"`session save sets1` said {said!r}")
        text = Path(m.group(1)).read_text()
        for word in ("define Pocket = ", "define shell = "):
            if word not in text:
                fail(f"the session file has no line starting {word!r}:\n{text}")
        cmd("open cage")
        opened("cage")
        cmd("session open sets1")
        opened("tryp")
        until("the sets back", lambda: cmd("sets") == f"sets · Pocket 1 · shell {atoms - ben}", show=lambda: cmd("sets"))
    print(f"sets: pocket of {atoms} atoms named, used, listed, redefined and removed; kept with its scene and session")



def gate_colorparts(_args) -> None:
    """A colour rule on one part, in the real view driven by `vitrall cmd` on trypsin, comparing PNG figures
    at one size and camera: `color COLOUR, SEL, cartoon` colours only the ribbon, `…, atoms` only the atoms and
    `…, surface` only the surface; the three together give the figure the rule without a part gives. A part is named in
    the answer, the rules list, `rule N = …` and a session's lines; an unknown part is refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def differ(a, b) -> float:
            return float(np.abs(a - b).mean())

        def magenta(a) -> int:
            return int(((a[:, :, 0] > 170) & (a[:, :, 2] > 170) & (a[:, :, 1] < 110)).sum())

        def expect(line: str, pattern: str) -> str:
            said = cmd(line)
            if not re.fullmatch(pattern, said):
                fail(f"`{line}` said {said!r}, expected {pattern!r}")
            return said

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        cmd("show cartoon, protein")
        plain = figure("plain")
        if magenta(plain):
            fail(f"the plain figure already has {magenta(plain)} magenta pixels: nothing to count")
        # The ribbon alone.
        expect("color #ff00ff, protein, cartoon", r"cartoon colour #ff00ff · \d+ atoms")
        ribbon = figure("ribbon")
        if differ(plain, ribbon) < 2.0 or magenta(ribbon) < 2000:
            fail(f"`color #ff00ff, protein, cartoon` did not colour the ribbon: differ {differ(plain, ribbon):.2f}, "
                 f"{magenta(ribbon)} magenta pixels")
        # The atoms alone, put in the rule's place.
        expect("rule last = color #ff00ff, protein, atoms", r"rule 2 · atoms colour #ff00ff · \d+ atoms")
        sticks = figure("sticks")
        if differ(plain, sticks) < 2.0 or magenta(sticks) < 2000:
            fail(f"`…, atoms` did not colour the atoms: differ {differ(plain, sticks):.2f}, {magenta(sticks)} magenta")
        if differ(ribbon, sticks) < 2.0:
            fail("the ribbon's colour rule and the atoms' give the same figure: one part coloured the other")
        # Both parts: the figure the rule without a part gives.
        expect("color #ff00ff, protein, cartoon", r"cartoon colour #ff00ff · \d+ atoms")
        expect("rules", r"rules · 1 cartoon on protein · 2 atoms colour #ff00ff protein · 3 cartoon colour #ff00ff protein")
        both = figure("both")
        expect("remove 3", r"removed rule 3.*")
        expect("rule 2 = color #ff00ff, protein", r"rule 2 · colour #ff00ff · \d+ atoms")
        whole = figure("whole")
        if differ(both, whole) > 0.5:
            fail(f"the atoms' and the ribbon's rules together differ from the rule without a part: "
                 f"{differ(both, whole):.2f}")
        # The surface: only its own part colours it.
        expect("reset", r"reset · .*")
        expect("surface protein", r"surface · protein · \d+ vertices")
        bare = figure("surface")
        for part in ("cartoon", "atoms"):
            expect(f"color #ff00ff, protein, {part}", rf"{part} colour #ff00ff · \d+ atoms")
            if differ(bare, figure(f"surface-{part}")) > 0.3:
                fail(f"`color #ff00ff, protein, {part}` changed the surface")
        expect("color #ff00ff, protein, surface", r"surface colour #ff00ff · \d+ atoms")
        coloured = figure("surface-surface")
        if differ(bare, coloured) < 5.0 or magenta(coloured) < 10000:
            fail(f"`…, surface` did not colour the surface: differ {differ(bare, coloured):.2f}, "
                 f"{magenta(coloured)} magenta pixels")
        # A scheme on one part, and the refusals.
        expect("color element, resn BEN, atoms", r"atoms colour element · \d+ atoms")
        refused("color red, protein, ribbon", "'ribbon' is not a part: atoms, cartoon or surface")
        refused("color red, protein, cartoon, atoms", "'cartoon, atoms' is not a part: atoms, cartoon or surface")
        refused("color red, cartoon", "needs a selection before the part 'cartoon'")
        # A session keeps each rule's part.
        listed = expect("rules", r"rules · 1 cartoon colour #ff00ff protein · 2 atoms colour #ff00ff protein · "
                                 r"3 surface colour #ff00ff protein · 4 atoms colour element resn BEN")
        said = cmd("session save parts1")
        m = re.fullmatch(r"session save · parts1\.vitrall · \d+ lines · saved (.+)", said)
        if not m:
            fail(f"`session save parts1` said {said!r}")
        lines = Path(m.group(1)).read_text().splitlines()
        for line in ("color #ff00ff, protein, cartoon", "color #ff00ff, protein, atoms",
                     "color #ff00ff, protein, surface", "color element, resn BEN, atoms"):
            if line not in lines:
                fail(f"the session file has no line `{line}`:\n" + "\n".join(lines))
        cmd("reset")
        expect("rules", r"rules · none")
        cmd("session open parts1")
        until("the rules back", lambda: cmd("rules") == listed, show=lambda: cmd("rules"))
        until("the surface back", lambda: cmd("surface").startswith("surface · protein"), show=lambda: cmd("surface"))
        reopened = figure("reopened")
        if differ(reopened, coloured) > 1.0:
            fail(f"the session reopened differs from the figure saved: {differ(reopened, coloured):.2f}")
    print("colorparts: the ribbon, the atoms and the surface each coloured alone, the three together as without a part, "
          "each part kept by a session")


def gate_copies(_args) -> None:
    """Objects copied from a selection, in the real view driven by `vitrall cmd`. On trypsin: `object lig =
    resn BEN` copies the ligand's atoms, at the positions shown, into an object of their own, adding no rule; the copy
    is drawn as its atoms were (it takes their rules' bits), so the figure stays the same, and alone it shows the
    ligand's colour; a session writes it as its line, in its place among the objects, and opens it again; one made
    while an object since closed was open is refused by `session save`. On the membrane trajectory: a copy keeps the
    frame it was made at, as fitted then, and a session makes it again at that frame and fit. On the docking: a copy
    keeps the pose it was made at, and a session makes it again from that pose. Bad lines are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png

    def driver(vitrall):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def saved(line: str) -> list[str]:
            said = cmd(line)
            m = re.fullmatch(r"session save · (\S+)\.vitrall · (\d+) lines · saved (.+)", said)
            if not m:
                fail(f"`{line}` said {said!r}, expected 'session save · NAME.vitrall · N lines · saved PATH'")
            return Path(m.group(3)).read_text().splitlines()

        def in_order(lines: list[str], wanted: list[str], what: str) -> None:
            at = -1
            for line in wanted:
                if line not in lines[at + 1:]:
                    fail(f"{what}: the session has no line {line!r} after line {at + 1}:\n" + "\n".join(lines))
                at = lines.index(line, at + 1)

        def selected(line: str) -> int:
            said = cmd(line)
            m = re.match(r"select · (\d+) atoms", said)
            if not m:
                fail(f"`{line}` said {said!r}, expected 'select · N atoms …'")
            return int(m.group(1))

        def distance(line: str) -> float:
            said = cmd(line)
            m = re.match(r"distance · (\d+\.\d\d) Å(?: between centres|$)", said)
            if not m:
                fail(f"`{line}` said {said!r}, expected 'distance · D Å'")
            return float(m.group(1))

        def made(line: str, name: str, source: str) -> int:
            said = cmd(line)
            m = re.fullmatch(rf"object {re.escape(name)} · (\d+) atoms copied from {re.escape(source)}", said)
            if not m:
                fail(f"`{line}` said {said!r}, expected 'object {name} · N atoms copied from {source}'")
            return int(m.group(1))

        return run, cmd, refused, rules, figure, saved, in_order, selected, distance, made

    # 1. Trypsin: a copy, drawn as its atoms were; refusals; a session.
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb"), ("cage", PDB_ENTRIES / "1L2Y.pdb")]) as (vitrall, until):
        run, cmd, refused, rules, figure, saved, in_order, selected, distance, made = driver(vitrall)
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style licorice")
        cmd("color #ff00ff, resn BEN")
        cmd("zoom resn BEN")
        ben = selected("select resn BEN")
        cmd("pick none")
        count, plain = rules(), figure("plain")
        atoms = made("object lig = resn BEN", "lig", "tryp")
        if atoms != ben:
            fail(f"`object lig = resn BEN` copied {atoms} atoms; `select resn BEN` selected {ben}")
        listed = cmd("objects")
        if not re.fullmatch(rf"tryp \(structure, \d+ atoms\), lig \(structure, {ben} atoms\)", listed):
            fail(f"`objects` said {listed!r}, expected 'tryp (structure, N atoms), lig (structure, {ben} atoms)'")
        if rules() != count:
            fail(f"`object lig = resn BEN` changed the rules: {count} before, {rules()} after")
        if selected("select object lig") != ben or selected("select resn BEN") != 2 * ben:
            fail("the copy's atoms are not lig's, or `resn BEN` does not select both ligands")
        cmd("pick none")
        both = figure("copied")
        if float(np.abs(both - plain).mean()) > 1.0:
            fail(f"with the copy on its atoms the figure differs by {float(np.abs(both - plain).mean()):.2f}")
        if cmd("object tryp off") != "tryp hidden":
            fail("`object tryp off` did not hide trypsin")
        alone = figure("alone")
        magenta = int(((alone[:, :, 0] > 150) & (alone[:, :, 2] > 150) & (alone[:, :, 1] < 110)).sum())
        if magenta < 700:  # some 1,150 as the page is: a view between two panels zooms less
            fail(f"the copy alone shows {magenta} magenta pixels: it did not keep its atoms' colour rule")
        cmd("object tryp on")
        refused("object tryp = resn BEN", "'tryp' is already open")
        refused("object none = resn XYZ", "selects no atoms")
        refused("object a(b = resn BEN", "cannot name an object")
        refused("object = resn BEN", "needs a name")
        refused("object empty =", "needs a selection")
        if "lig" in cmd("objects").split("), ", 1)[0]:
            fail("a refused line changed the objects")
        # A copy of the selection: its line holds the selection's own text.
        cmd("select resn BEN and object tryp")
        made("object lig2 = selected", "lig2", "tryp")
        cmd("pick none")
        objects, count, kept = cmd("objects"), rules(), figure("kept")
        lines = saved("session save copies1")
        in_order(lines, ["open tryp", "object lig = resn BEN", "object lig2 = resn BEN and object tryp",
                         "style licorice"], "trypsin's copies")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        said = cmd("session open copies1")
        if not re.fullmatch(r"session open · copies1 · \d+ lines", said):
            fail(f"`session open copies1` said {said!r}")
        until("trypsin back", lambda: cmd("objects") == objects, show=lambda: cmd("objects"))
        if rules() != count:
            fail(f"after `session open copies1`, {rules()} rules; there were {count}")
        cmd("pick none")
        if float(np.abs(figure("reopened") - kept).mean()) > 1.0:
            fail("after `session open copies1` the figure differs from the one saved")
        # lig2 was made beside lig: closed, the session makes it again, and closes it after.
        cmd("close lig")
        objects, kept = cmd("objects"), figure("lig-closed")
        in_order(saved("session save copies2"), ["open tryp", "object lig = resn BEN",
                 "object lig2 = resn BEN and object tryp", "close lig", "style licorice"], "a copy closed")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("session open copies2")
        until("trypsin back without lig", lambda: cmd("objects") == objects, show=lambda: cmd("objects"))
        cmd("pick none")
        if float(np.abs(figure("lig-closed-again") - kept).mean()) > 1.0:
            fail("after `session open copies2` the figure differs from the one saved")

    # 2. The membrane trajectory: a copy keeps its frame, as fitted when it was made.
    folder = Path(tempfile.mkdtemp(prefix="vitrall-copies-"))
    trajectory, _base = synthetic_trajectory(folder)
    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        vitrall, until = cleanup.enter_context(served_view(
            [("cage", PDB_ENTRIES / "1L2Y.pdb")], ("--trajectory", f"md={TOPOLOGY},{trajectory}")))
        run, cmd, refused, rules, figure, saved, in_order, selected, distance, made = driver(vitrall)

        def at(k: int) -> None:
            said = cmd(f"frame {k}")
            if not said.startswith(f"frame {k} /"):
                fail(f"`frame {k}` said {said!r}")
            until(f"frame {k} shown", lambda: f"frame {k} /" in cmd("objects"), show=lambda: cmd("objects"))

        until("the first scene open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("open md")
        until("the trajectory open", lambda: cmd("objects").startswith("md ("), show=lambda: cmd("objects"),
              seconds=300)
        at(1)
        cmd("align protein")
        at(5)
        protein = selected("select object md and protein")
        cmd("pick none")
        if made("object snap = object md and protein", "snap", "md") != protein:
            fail("`object snap = object md and protein` did not copy the protein's atoms")
        apart = "distance object snap, object md and protein"
        if distance(apart) > 0.01:
            fail(f"aligned, the copy made at frame 5 is {distance(apart):.2f} Å from the protein shown")
        cmd("align off")
        shift = 4 * SHIFT
        if abs(distance(apart) - shift) > 0.02:
            fail(f"unaligned at frame 5, the copy is {distance(apart):.2f} Å from the protein; {shift:.2f} expected")
        at(1)
        if distance(apart) > 0.01:
            fail(f"at frame 1 the copy (frame 5 as fitted on frame 1) is {distance(apart):.2f} Å away")
        at(5)
        objects = cmd("objects")
        lines = saved("session save copies3")
        in_order(lines, ["open md", "frame 1", "align protein", "frame 5", "object snap = object md and protein",
                         "align off", "frame 5"], "the trajectory's copy")
        cmd("open cage")
        until("the cage open", lambda: cmd("objects").startswith("cage ("), show=lambda: cmd("objects"))
        cmd("session open copies3")
        until("the trajectory back", lambda: cmd("objects") == objects, show=lambda: cmd("objects"), seconds=300)
        if abs(distance(apart) - shift) > 0.02:
            fail(f"after `session open copies3` the copy is {distance(apart):.2f} Å from the protein; {shift:.2f} "
                 "expected (made again at frame 5 as fitted on frame 1)")

    # 3. The docking: a copy keeps the pose it was made at.
    pose_files = (f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                  f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")], ("--poses", pose_files)) as (vitrall, until):
        run, cmd, refused, rules, figure, saved, in_order, selected, distance, made = driver(vitrall)
        until("the first scene open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("open dock")
        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("pose 3")
        until("pose 3 shown", lambda: "pose 3 /" in cmd("objects"), show=lambda: cmd("objects"))
        made("object p3 = object dock and ligand", "p3", "dock")
        apart = "distance object p3, object dock and ligand"
        if distance(apart) > 0.01:
            fail(f"the copy of pose 3 is {distance(apart):.2f} Å from pose 3")
        cmd("pose 5")
        until("pose 5 shown", lambda: "pose 5 /" in cmd("objects"), show=lambda: cmd("objects"))
        away = distance(apart)
        if away < 0.1:
            fail(f"with pose 5 shown the copy of pose 3 is {away:.2f} Å away: it followed the pose")
        objects = cmd("objects")
        lines = saved("session save copies4")
        in_order(lines, ["open dock", "pose 3", "object p3 = object dock and ligand", "pose 5"], "the docking's copy")
        cmd("open tryp")
        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("session open copies4")
        until("the docking back", lambda: cmd("objects") == objects, show=lambda: cmd("objects"))
        if abs(distance(apart) - away) > 0.01:
            fail(f"after `session open copies4` the copy is {distance(apart):.2f} Å from pose 5; it was {away:.2f}")
    print(f"copies: trypsin's ligand ({ben} atoms) copied, drawn as it was and saved; a frame and a pose kept")


def gate_rules(_args) -> None:
    """Editable style rules, in the real view driven by `vitrall cmd` on trypsin: `rules` lists the rules in
    order, numbered, an off one marked; `rule N off` keeps a rule listed but no longer applied (the atoms drawn, counted
    by `zoom`, come back) and `rule N on` applies it again; `rule N up`, `down` and `to M` move it; `rule N = LINE`
    puts the rule LINE adds in its place; `last` names the last rule. Each change is one undo step, a change that
    changes nothing none. A session keeps an off rule off."""
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def expect(line: str, pattern: str) -> re.Match:
            said = cmd(line)
            m = re.fullmatch(pattern, said)
            if not m:
                fail(f"`{line}` said {said!r}, expected {pattern!r}")
            return m

        def drawn() -> int:
            return int(expect("zoom", r"zoom · (\d+) atoms").group(1))

        until("tryp open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        expect("rules", r"rules · none")
        everything = drawn()
        cmd("hide protein")
        cmd("color red, resn BEN")
        cmd("draw licorice, resn BEN")
        hidden = drawn()
        if not 0 < hidden < everything:
            fail(f"`hide protein` left {hidden} of {everything} atoms drawn: expected fewer, and some (benzamidine)")
        colour = r"colour #[0-9a-f]{6}"
        expect("rules", rf"rules · 1 hide protein · 2 {colour} resn BEN · 3 licorice resn BEN")

        expect("rule 1 off", r"rule 1 · off")
        if drawn() != everything:
            fail(f"with `hide protein` off, {drawn()} atoms are drawn; {everything} expected, as with no rule")
        expect("rules", rf"rules · 1 hide protein \(off\) · 2 {colour} resn BEN · 3 licorice resn BEN")
        expect("rule 1 off", r"rule 1 · off")  # already off: no change, no step
        expect("undo", r"undo · rule 1 off")
        if drawn() != hidden:
            fail(f"after undo, {drawn()} atoms are drawn; {hidden} expected, `hide protein` applied again")
        expect("redo", r"redo · rule 1 off")
        if drawn() != everything:
            fail(f"after redo, {drawn()} atoms are drawn; {everything} expected")
        expect("rule 1 on", r"rule 1 · on")
        if drawn() != hidden:
            fail(f"with `hide protein` on again, {drawn()} atoms are drawn; {hidden} expected")

        expect("rule 3 up", r"rule 3 → 2")
        expect("rules", rf"rules · 1 hide protein · 2 licorice resn BEN · 3 {colour} resn BEN")
        expect("rule 1 to 3", r"rule 1 → 3")
        expect("rules", rf"rules · 1 licorice resn BEN · 2 {colour} resn BEN · 3 hide protein")
        expect("rule 1 down", r"rule 1 → 2")
        expect("rules", rf"rules · 1 {colour} resn BEN · 2 licorice resn BEN · 3 hide protein")
        expect("rule last off", r"rule 3 · off")
        if drawn() != everything:
            fail(f"with the last rule (`hide protein`) off, {drawn()} atoms are drawn; {everything} expected")
        m = expect("rule 1 = color blue, resn BEN and elem C", rf"rule 1 · {colour} · (\d+) atoms")
        if not 0 < int(m.group(1)):
            fail("`rule 1 = color blue, resn BEN and elem C` reached no atoms")
        if rules() != 3:
            fail(f"`rule 1 = …` left {rules()} rules; 3 expected (replaced in place)")
        expect("rules", rf"rules · 1 {colour} resn BEN and elem C · 2 licorice resn BEN · 3 hide protein \(off\)")

        refused("rule 9 off", "there is no rule 9: 3 rules")
        refused("rule 1 up", "rule 1 is first")
        refused("rule 3 down", "rule 3 is last")
        refused("rule 1 to 7", "there is no place 7: 3 rules")
        refused("rule 1 sideways", "takes off, on, up, down, to M or = LINE")
        refused("rule 1 = select protein", "needs a line that adds a rule")
        refused("rule 1 = color red, resn ZZZ", "selects no atoms")
        refused("rule", "needs a rule number")
        refused("rules now", "")

        said = cmd("session save rules1")
        m = re.fullmatch(r"session save · rules1\.vitrall · \d+ lines · saved (.+)", said)
        if not m:
            fail(f"`session save rules1` said {said!r}")
        lines = Path(m.group(1)).read_text().splitlines()
        if "hide protein" not in lines or lines.index("hide protein") + 1 >= len(lines) \
                or lines[lines.index("hide protein") + 1] != "rule last off":
            fail("the session file must write `rule last off` right after the off rule's `hide protein`:\n"
                 + "\n".join(lines))
        listed = cmd("rules")
        cmd("reset")
        expect("rules", r"rules · none")
        cmd("session open rules1")
        until("the rules back", lambda: cmd("rules") == listed, show=lambda: cmd("rules"))
        if drawn() != everything:
            fail(f"after the session opened, {drawn()} atoms are drawn; {everything} expected (`hide protein` off)")
    print(f"rules: turned off and on ({hidden} of {everything} atoms drawn with the protein hidden), moved, replaced, "
          "undone, and kept off in a session")


def gate_nucleic(_args) -> None:
    """The cartoon of nucleic acids, in the real view driven by `vitrall cmd` on the B-DNA dodecamer
    1BNA: `style cartoon` draws it (no 'no protein here'); with only the phosphorus atoms visible the backbone's tube
    covers far more of the figure than those atoms drawn as licorice; with every atom visible the bases are drawn too
    (more than the tube alone); a colour on residue 5 reaches its stretch of the tube, and only that stretch (a figure
    never shows the selection light, so residue ownership is checked by colour)."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("dna", PDB_ENTRIES / "1BNA.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def covered(image) -> float:
            return float((np.abs(image - image[2, 2]).sum(-1) > 30).mean())

        until("the DNA open", lambda: cmd("objects").startswith("dna ("), show=lambda: cmd("objects"))
        cmd("hide water")
        cmd("zoom all")
        cmd("style licorice")
        cmd("hide not name P")
        atoms_only = covered(figure("p-licorice"))
        cmd("reset")
        cmd("hide water")
        said = cmd("style cartoon")
        if said != "style · cartoon":
            fail(f"`style cartoon` on DNA said {said!r}, expected 'style · cartoon'")
        cmd("hide not name P")
        tube = covered(figure("p-cartoon"))
        if tube < 3 * atoms_only:
            fail(f"with only P visible the cartoon covers {tube:.2%} of the figure, the P atoms as licorice "
                 f"{atoms_only:.2%}: no backbone tube drawn")
        cmd("show all")
        cmd("hide water")
        whole = figure("cartoon")
        if covered(whole) < 1.3 * tube:
            fail(f"with every atom visible the cartoon covers {covered(whole):.2%}, the tube alone {tube:.2%}: "
                 "the bases are not drawn")
        cmd("hide not name P")
        cmd("color #ff00ff, resi 5")
        coloured = figure("coloured")
        rgb = coloured.astype(int)
        magenta = (rgb[:, :, 0] - rgb[:, :, 1] > 80) & (rgb[:, :, 2] - rgb[:, :, 1] > 80)
        share = float(magenta.mean())
        if share < 0.002 or share > 0.25 * tube:
            fail(f"`color #ff00ff, resi 5` with only P visible made {share:.2%} of the figure magenta (the tube "
                 f"{tube:.2%}): the tube does not carry its residues' colours")
    print(f"nucleic: the DNA drawn as a tube ({tube:.1%} of the figure, P alone {atoms_only:.1%}) with its bases")


def gate_surface(_args) -> None:
    """Molecular surfaces, in the real view driven by `vitrall cmd` on trypsin: `surface protein` answers
    its vertices and draws a surface (much of the figure changes); its colour follows the rules (a colour rule on the
    protein turns the surface's pixels); `surface` alone answers it; `surface off` gives the plain figure back; a
    selection of no atoms is refused; on the docking, the receptor's surface stays across a pose change."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    pose_files = (f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                  f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")], ("--poses", pose_files)) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        cmd("style cartoon")
        plain = figure("plain")
        said = cmd("surface protein")
        m = re.fullmatch(r"surface · protein · (\d+) vertices", said)
        if not m or int(m.group(1)) < 5000:
            fail(f"`surface protein` said {said!r}, expected 'surface · protein · N vertices' with N in the thousands")
        surfaced = figure("surface")
        changed = np.abs(surfaced - plain).sum(-1) > 60
        if float(changed.mean()) < 0.05:
            fail(f"`surface protein` changed {float(changed.mean()):.2%} of the figure: no surface drawn")
        if cmd("surface") != said:
            fail(f"`surface` alone said {cmd('surface')!r}, expected {said!r}")
        cmd("color #d03030, protein")
        red = figure("red")
        before, after = surfaced[changed].mean(0), red[changed].mean(0)
        if not (after[0] - after[1] > before[0] - before[1] + 30):
            fail(f"a red colour rule on the protein did not turn its surface red: mean {before.round()} → {after.round()}")
        cmd("remove 1")
        if cmd("surface off") != "surface · off":
            fail("`surface off` did not answer 'surface · off'")
        if float(np.abs(figure("off") - plain).mean()) > 1.0:
            fail("after `surface off` the figure is not the plain one")
        refused("surface resn XYZ", "selects no atoms")
        cmd("open dock")
        until("the docking open", lambda: cmd("objects").startswith("dock ("), show=lambda: cmd("objects"))
        cmd("surface protein")
        first = figure("dock-surface")
        cmd("pose 4")
        until("pose 4 shown", lambda: "pose 4 /" in cmd("objects"), show=lambda: cmd("objects"))
        if not cmd("surface").startswith("surface · protein · "):
            fail(f"after a pose change `surface` said {cmd('surface')!r}: the receptor's surface went")
        if float(np.abs(figure("dock-surface-4") - first).mean()) > 6.0:
            fail("after a pose change the receptor's surface is not drawn as before")
    print(f"surface: trypsin's protein surface ({m.group(1)} vertices) drawn, coloured by the rules and taken away; "
          "the receptor's kept across poses")


def gate_surfacecolor(_args) -> None:
    """The surface coloured by a property, in the real view driven by `vitrall cmd` on trypsin: by charge
    and by electrostatic potential the protein's surface shows both red and blue regions; by hydrophobicity both its
    ochre and its teal; `surface color atoms` gives the atoms' surface back; refusals; a session saved with the
    potential colouring opens with it."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def share(mask) -> float:
            return float(mask.mean())

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        refused("surface color charge", "no surface")
        said = cmd("surface protein")
        if not said.startswith("surface · protein · "):
            fail(f"`surface protein` said {said!r}")
        cmd("surface color atoms")  # the default is chain
        atoms = figure("atoms")
        found = {}
        for mode, prefix in (("charge", "surface · color charge · "), ("potential", "surface · color potential · ")):
            said = cmd(f"surface color {mode}")
            if not said.startswith(prefix):
                fail(f"`surface color {mode}` said {said!r}, expected it to start {prefix!r}")
            img = figure(mode)
            r, g, b = img[:, :, 0], img[:, :, 1], img[:, :, 2]
            red, blue = share((r - b > 60) & (r - g > 60)), share((b - r > 60) & (b - g > 20))
            if red < 0.003 or blue < 0.003:
                fail(f"by {mode} the surface shows {red:.2%} red and {blue:.2%} blue: expected both")
            found[mode] = (red, blue)
        said = cmd("surface color hydrophobicity")
        if not said.startswith("surface · color hydrophobicity"):
            fail(f"`surface color hydrophobicity` said {said!r}")
        img = figure("hydrophobicity")
        r, g, b = img[:, :, 0], img[:, :, 1], img[:, :, 2]
        ochre, teal = share((r - b > 60) & (g - b > 25) & (r > g)), share((g - r > 30) & (b - r > 30))
        if ochre < 0.003 or teal < 0.003:
            fail(f"by hydrophobicity the surface shows {ochre:.2%} ochre and {teal:.2%} teal: expected both")
        if cmd("surface color atoms") != "surface · color atoms":
            fail("`surface color atoms` did not answer 'surface · color atoms'")
        if float(np.abs(figure("atoms-again") - atoms).mean()) > 1.0:
            fail("after `surface color atoms` the surface is not coloured as the atoms again")
        refused("surface color plaid", "is not a colouring")
        refused("surface color potential -3", "")
        cmd("surface color potential 8")
        if not cmd("surface").endswith(" · color potential"):
            fail(f"`surface` alone said {cmd('surface')!r}, expected it to end ' · color potential'")
        said = cmd("session save surfcol")
        if " · saved " not in said:
            fail(f"`session save surfcol` said {said!r}")
        cmd("surface off")
        said = cmd("session open surfcol")
        until("the session opened", lambda: cmd("surface").endswith(" · color potential"),
              show=lambda: cmd("surface"))
    print(f"surfacecolor: charge red/blue {found['charge'][0]:.1%}/{found['charge'][1]:.1%}, potential "
          f"{found['potential'][0]:.1%}/{found['potential'][1]:.1%}, hydrophobicity ochre/teal {ochre:.1%}/{teal:.1%};"
          " back to the atoms; kept by a session")


def gate_schemerule(_args) -> None:
    """A colour scheme as a rule on a selection, in the real view driven by `vitrall cmd` on trypsin,
    comparing PNG figures at one size and camera: `color chain, all` answers `colour chain · N atoms` and gives the
    figure `scheme chain` gives; after an orange rule on everything, `color element, all` gives the element figure
    back; `color element, resn BEN` reaches only the ligand; the name is read in any case, an unknown one is refused;
    `remove` takes the rule away; a session keeps the rules."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np

    from gate_checks.common import read_png
    with served_view([("tryp", PDB_ENTRIES / "3PTB.pdb")]) as (vitrall, until):
        run, cmd, refused, rules = view_driver(vitrall)

        def figure(name: str):
            said = cmd(f"png {name} 480 360")
            if " · saved " not in said:
                fail(f"`png {name} 480 360` said {said!r}")
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def differ(a, b) -> float:
            return float(np.abs(a - b).mean())

        def expect(line: str, start: str) -> str:
            said = cmd(line)
            if not said.startswith(start):
                fail(f"`{line}` said {said!r}, expected it to start {start!r}")
            return said

        until("trypsin open", lambda: cmd("objects").startswith("tryp ("), show=lambda: cmd("objects"))
        expect("scheme chain", "scheme · chain")
        by_chain = figure("by-chain")
        expect("scheme element", "scheme · element")
        element = figure("element")
        if differ(by_chain, element) < 2.0:
            fail("`scheme chain` and `scheme element` give the same figure: nothing to compare against")
        expect("color chain, all", "colour chain · ")
        if rules() != 1:
            fail(f"`color chain, all` left {rules()} rules, expected 1")
        if differ(figure("chain-rule"), by_chain) > 1.0:
            fail("`color chain, all` does not give the figure `scheme chain` gives")
        expect("color orange, all", "colour #f0962c · ")
        orange = figure("orange")
        if differ(orange, element) < 2.0:
            fail("an orange rule on everything did not change the figure")
        expect("color Element, all", "colour element · ")
        if differ(figure("element-rule"), element) > 1.0:
            fail("`color element, all` after an orange rule does not give the element figure back")
        expect("remove 3", "removed rule 3")
        expect("remove 2", "removed rule 2")
        if differ(figure("chain-again"), by_chain) > 1.0:
            fail("removing the rules after `color chain, all` does not give its figure back")
        expect("reset", "reset · ")
        expect("color orange, all", "colour #f0962c · ")
        said = expect("color element, resn BEN", "colour element · ")
        match = re.search(r" · (\d+) atoms", said)
        if not match or not 0 < int(match.group(1)) < 30:
            fail(f"`color element, resn BEN` said {said!r}: expected the ligand's few atoms")
        ligand = figure("ligand-element")
        if differ(ligand, orange) > 1.0:
            fail("`color element, resn BEN` changed more of the figure than the ligand could")
        refused("color plaid, all", "unknown colour 'plaid'")
        said = cmd("session save schemerule")
        if " · saved " not in said:
            fail(f"`session save schemerule` said {said!r}")
        cmd("reset")
        cmd("session open schemerule")
        until("the session opened with its two rules", lambda: rules() == 2, show=lambda: str(rules()))
        if differ(figure("reopened"), ligand) > 1.0:
            fail("the session reopened does not give the figure saved")
    print("schemerule: chain and element as rules give the schemes' figures; on the ligand only; kept by a session")


def gate_files(_args) -> None:
    """`vitrall FILE...` typed in any folder: the scenes are named from their files, a topology goes with its
    coordinates and a receptor with its poses, what cannot be opened is refused before anything starts, and nothing is
    written where it was typed until a figure is saved. No window ever opens: the browser is headless, or the command
    runs as over SSH, where none is launched."""

    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    own_import()
    bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-files-"))
    base = {key: value for key, value in environment().items()
            if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")}
    over_ssh = base | {"SSH_CONNECTION": "10.0.0.1 50000 10.0.0.2 22"}
    command = [sys.executable, "-B", "-m", "vitrall.cli"]

    def refused(words: list[str], *wants: str) -> None:
        done = subprocess.run([*command, *words], cwd=folder, env=over_ssh, capture_output=True, text=True, timeout=120)
        if done.returncode == 0 or "Traceback" in done.stderr or "is serving" in done.stdout:
            fail(f"`vitrall {' '.join(words)}` gave {done.returncode}: {done.stdout!r} {done.stderr[-800:]!r}; "
                 "expected a refusal before serving")
        for want in wants:
            if want not in done.stderr:
                fail(f"`vitrall {' '.join(words)}` said {done.stderr[-800:]!r}; expected {want!r} in it")

    def listed(*words: str) -> list[tuple[str, str]]:
        """The scenes `vitrall WORDS` serves, (name, kind) in order; it launches no browser, as over SSH."""
        process = subprocess.Popen([*command, *words], cwd=folder, env=over_ssh, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True)
        try:
            line = process.stdout.readline()
            if " at http://" not in line:
                process.kill()
                fail(f"`vitrall {' '.join(words)}` did not serve: {line.strip()} {process.stdout.read()[-1500:]}")
            url, _, fragment = line.split(" at ", 1)[1].split()[0].partition("#")
            request = urllib.request.Request(url.rstrip("/") + "/api/scenes", headers={
                "X-Vitrall-Token": urllib.parse.parse_qs(fragment)["token"][0]})
            with urllib.request.urlopen(request, timeout=60) as response:
                scenes = json.loads(response.read())
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                said = process.communicate(timeout=30)[0]
            except subprocess.TimeoutExpired:
                process.kill()
                said = process.communicate()[0]
        if "with the profile" in said:
            fail(f"`vitrall {' '.join(words)}` launched a browser over SSH: {said!r}")
        if (folder / "results").exists():
            fail(f"`vitrall {' '.join(words)}` made a results folder where it was typed")
        return [(s["name"], s["kind"]) for s in scenes]

    def expect(words: list[str], scenes: list[tuple[str, str]]) -> None:
        got = listed(*words)
        if got != scenes:
            fail(f"`vitrall {' '.join(words)}` serves {got}; expected {scenes}")

    try:
        for source in (PDB_ENTRIES / "3PTB.pdb", PDB_ENTRIES / "1L2Y.pdb", PDB_ENTRIES / "2VB1.pdb",
                       PDB_ENTRIES / "2VB1.cif", POSE_FIXTURES / "3PTB_receptor.pdbqt",
                       POSE_FIXTURES / "benzamidine_vina_out.pdbqt", POSE_FIXTURES / "benzamidine_poses_v2000.sdf"):
            shutil.copy(source, folder / source.name)
        vina = (folder / "benzamidine_vina_out.pdbqt").read_text()
        (folder / "one.pdbqt").write_text(vina[:vina.index("ENDMDL")] + "ENDMDL\n")
        (folder / "broken.pdb").write_text("no atoms here\n")
        (folder / "notes.txt").write_text("a note\n")
        (folder / "runs").mkdir()
        trajectory, _ = synthetic_trajectory(folder)
        top, restart, md = str(TOPOLOGY.resolve()), str(RESTART.resolve()), trajectory.name
        rec, out = "3PTB_receptor.pdbqt", "benzamidine_vina_out.pdbqt"
        stem = lambda path: Path(path).name.split(".", 1)[0]

        refused(["nothing.pdb"], "vitrall: nothing.pdb: no such file")
        refused(["1L2Y.pdb", "nothing.pdb"], "vitrall: nothing.pdb: no such file")
        refused(["serv"], "vitrall: serv: no such file", "'serve'")
        refused(["runs"], "vitrall: runs: ", "folder")
        refused(["notes.txt"], "vitrall: notes.txt: unsupported extension '.txt'")
        refused(["broken.pdb"], "vitrall: broken.pdb: ")
        refused([top], f"vitrall: {top}: ", "topology")
        refused([md], f"vitrall: {md}: ", "topology")
        refused(["2VB1"], "vitrall: 2VB1: ", "2VB1.pdb", "2VB1.cif")

        expect([], [])
        expect(["3PTB.pdb", "./3PTB.pdb"], [("3PTB", "structure"), ("3PTB_2", "structure")])
        expect(["1L2Y"], [("1L2Y", "structure")])
        expect(["--port", "0", "1L2Y.pdb"], [("1L2Y", "structure")])
        expect(["1L2Y.pdb", top, md], [("1L2Y", "structure"), (stem(md), "trajectory")])
        expect([md, top], [(stem(md), "trajectory")])
        expect([top, restart], [(stem(restart), "structure")])
        expect([rec, out], [(stem(out), "poses")])
        expect([out, rec], [(stem(out), "poses")])
        expect(["3PTB.pdb", "benzamidine_poses_v2000.sdf"], [("benzamidine_poses_v2000", "poses")])
        expect(["one.pdbqt", rec, "1L2Y.pdb"],
               [("one", "structure"), (stem(rec), "structure"), ("1L2Y", "structure")])
        expect([out], [(stem(out), "poses")])
        # A name given is kept; the names taken from files go round it. The files come first: the first one opens.
        expect(["3PTB.pdb", "--structure", "1L2Y.pdb", "--structure", "3PTB=2VB1.pdb"],
               [("3PTB_2", "structure"), ("1L2Y", "structure"), ("3PTB", "structure")])
        expect(["serve", "--structure", "3PTB.pdb", "--poses", f"{rec},{out}", "--structure", "lyso=2VB1.pdb",
                "--results", str(folder / "kept")],
               [("3PTB", "structure"), ("lyso", "structure"), (stem(out), "poses")])

        exe = browser()
        tag, profile = browsers.own_profile(exe, "files")
        env = base | {"VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": "--headless=new"}
        process = subprocess.Popen([*command, "3PTB.pdb", "--browser", exe], cwd=folder, env=env,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        atoms = formats.load(folder / "3PTB.pdb").atom_count

        def cmd(line: str) -> str:
            return subprocess.run([*command, "cmd", line], cwd=folder, env=env, capture_output=True, text=True,
                                  timeout=120).stdout.strip()

        try:
            want, got, deadline = f"3PTB (structure, {atoms} atoms)", "", time.time() + 180
            while time.time() < deadline and process.poll() is None:
                got = cmd("objects")
                if got == want:
                    break
                time.sleep(1)
            if got != want:
                fail(f"the window of `vitrall 3PTB.pdb` answered {got!r} to `objects`; expected {want!r}")
            if (folder / "results").exists():
                fail("`vitrall 3PTB.pdb` made a results folder before anything was saved: "
                     f"{[p.name for p in (folder / 'results').iterdir()]}")
            cmd("png shot 320 200")
            if sorted(p.name for p in (folder / "results").iterdir()) != ["shot.png"]:
                fail("`png shot` did not save results/shot.png alone, in the folder where vitrall was typed")
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                said = process.communicate(timeout=30)[0]
            except subprocess.TimeoutExpired:
                process.kill()
                said = process.communicate()[0]
            started = browsers.stop(exe, tag, profile)
        print(f"--- vitrall 3PTB.pdb said:\n{said}", flush=True)
        if started < 1 or profile not in said:
            fail(f"`vitrall 3PTB.pdb` opened no window with the profile {profile}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print("files: `vitrall FILE...` names, pairs, refuses and opens files from any folder, and leaves no results folder")


def gate_of_module(args) -> None:
    """A gate that is a module of its own, named as the gate: gate_checks/NAME.py, its check(gates)."""
    import importlib

    own_import()
    bundle()
    importlib.import_module(f"gate_checks.{args.gate}").check(sys.modules[__name__], *getattr(args, "files", ()))


def gate_window(_args) -> None:
    """`vitrall FILE` ends by itself about ten seconds after its window is closed, leaving no serve file behind; with
    --stay it goes on. The window is a headless browser in a profile of its own, stopped as a person would close it."""

    own_import()
    bundle()
    exe = browser()
    base = {key: value for key, value in environment().items()
            if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")}
    command = [sys.executable, "-B", "-m", "vitrall.cli"]
    folder = Path(tempfile.mkdtemp(prefix="vitrall-window-"))
    shutil.copy(PDB_ENTRIES / "1L2Y.pdb", folder / "cage.pdb")
    line = "the window was closed: vitrall ends (--stay keeps it running)"
    try:
        for words, ends in ((["cage.pdb"], True), (["cage.pdb", "--stay"], False)):
            typed = f"`vitrall {' '.join(words)}`"
            tag, profile = browsers.own_profile(exe, "window")
            state = Path(tempfile.mkdtemp(prefix="state-", dir=folder))
            env = base | {"VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": "--headless=new",
                          "VITRALL_STATE": str(state)}
            output = folder / "said.txt"
            with output.open("w") as out:
                process = subprocess.Popen([*command, *words, "--browser", exe], cwd=folder, env=env, stdout=out,
                                           stderr=subprocess.STDOUT)
            closed = False
            try:
                got, deadline = "", time.time() + 180
                while time.time() < deadline and process.poll() is None and not got.startswith("cage (structure"):
                    time.sleep(1)
                    got = subprocess.run([*command, "cmd", "objects"], cwd=folder, env=env, capture_output=True,
                                         text=True, timeout=120).stdout.strip()
                if not got.startswith("cage (structure"):
                    fail(f"the window of {typed} answered {got!r} to `objects`; it said {output.read_text()[-1500:]}")
                time.sleep(15)  # longer than the wait after a window closes: an open one keeps it going
                if process.poll() is not None:
                    fail(f"{typed} ended with its window open: {output.read_text()[-1500:]}")
                before = time.time()
                if browsers.stop(exe, tag, profile) < 1:
                    fail(f"{typed} had no browser process with the profile {profile}")
                closed = True
                try:
                    code = process.wait(timeout=45)
                except subprocess.TimeoutExpired:
                    code = None
                took = time.time() - before
                said = output.read_text()
                print(f"--- {typed} said:\n{said}", flush=True)
                if ends:
                    if code != 0 or said.splitlines()[-1] != line:
                        fail(f"{typed}: {took:.0f} s after its window was closed, exit code {code}; expected 0 and the "
                             f"last line {line!r}")
                    if took < 9:
                        fail(f"{typed} ended {took:.0f} s after its window was closed: a page reloaded needs longer")
                    left = [str(p.relative_to(state)) for p in state.rglob("*") if p.is_file()]
                    if left:
                        fail(f"{typed} left {left} behind when it ended")
                    print(f"window: {typed} ended {took:.0f} s after its window was closed")
                elif code is not None or line in said:
                    fail(f"{typed} ended, with code {code}, when its window was closed")
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=30)
                    except subprocess.TimeoutExpired:
                        process.kill()
                if not closed:
                    browsers.stop(exe, tag, profile)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print("window: `vitrall FILE` ends with its window, and --stay keeps it running")


@contextlib.contextmanager
def file_window(words: list[str], folder: Path):
    """The window of `vitrall WORDS`, typed in folder, headless and in a profile of its own; yields `cmd(line)` (the
    answer of `vitrall cmd LINE`, '' while no view listens) and `said()` (what vitrall printed so far). It ends with
    the process and its browser stopped."""

    exe = browser()
    tag, profile = browsers.own_profile(exe, "window")
    state = Path(tempfile.mkdtemp(prefix="vitrall-window-state-"))
    env = {key: value for key, value in environment().items()
           if key not in ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID", "VITRALL_INTERACTIONS")}
    env |= {"VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": "--headless=new", "VITRALL_STATE": str(state)}
    command = [sys.executable, "-B", "-m", "vitrall.cli"]
    output = state / "said.txt"
    with output.open("w") as out:
        process = subprocess.Popen([*command, *words, "--browser", exe], cwd=folder, env=env, stdout=out,
                                   stderr=subprocess.STDOUT)

    def cmd(line: str) -> str:
        if process.poll() is not None:
            fail(f"`vitrall {' '.join(words)}` ended: {output.read_text()[-2000:]}")
        return subprocess.run([*command, "cmd", line], cwd=folder, env=env, capture_output=True, text=True,
                              timeout=180).stdout.strip()

    try:
        yield cmd, output.read_text
    finally:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            process.kill()
        browsers.stop(exe, tag, profile)
        shutil.rmtree(state, ignore_errors=True)


def shown(objects: str) -> str:
    """The answer to `objects` without what it says of a file's atoms and models not shown, which the gate `reading` checks."""
    return re.sub(r", (?:[\d,]+ more at other locations|model 1 / \d+)", "", objects)


def gate_together(_args) -> None:
    """`vitrall FILE FILE...` shows its files together: the first opened, each other one that can stand beside it added
    as an object, everything framed; what cannot be added waits in the scene list. `vitrall serve` with the same files
    shows the first alone, as ever."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    own_import()
    bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-together-"))
    try:
        for source in (PDB_ENTRIES / "1L2Y.pdb", PDB_ENTRIES / "3PTB.pdb", POSE_FIXTURES / "benzamidine_vina_out.pdbqt"):
            shutil.copy(source, folder / source.name)
        cage, tryp = (formats.load(folder / name).atom_count for name in ("1L2Y.pdb", "3PTB.pdb"))
        trajectory, base = synthetic_trajectory(folder)
        cases = [
            (["1L2Y.pdb", "3PTB.pdb", "./1L2Y.pdb"],
             f"1L2Y (structure, {cage} atoms), 3PTB (structure, {tryp} atoms), 1L2Y_2 (structure, {cage} atoms)", True),
            # Nine poses cannot stand beside a structure: they wait in the list, and what follows them is still added.
            (["1L2Y.pdb", "benzamidine_vina_out.pdbqt", "3PTB.pdb"],
             f"1L2Y (structure, {cage} atoms), 3PTB (structure, {tryp} atoms)", True),
            ([str(TOPOLOGY.resolve()), trajectory.name, "1L2Y.pdb"],
             f"membrane_md (trajectory, {len(base)} atoms, frame 1 / {FRAMES}), 1L2Y (structure, {cage} atoms)", True),
            (["serve", "--open", "--structure", "1L2Y.pdb", "--structure", "3PTB.pdb"],
             f"1L2Y (structure, {cage} atoms)", False),
        ]
        for words, want, together in cases:
            typed = f"`vitrall {' '.join(Path(w).name for w in words)}`"
            with file_window(words, folder) as (cmd, said):
                got, deadline = "", time.time() + 240
                while time.time() < deadline and got != want:
                    time.sleep(1)
                    got = shown(cmd("objects"))
                time.sleep(4)  # nothing more is added, and the camera has framed what is there
                got = shown(cmd("objects"))
                if got != want:
                    fail(f"the window of {typed} shows {got!r}; expected {want!r}; it said {said()[-1500:]}")
                before = cmd("view")
                cmd("zoom")
                after = cmd("view")
                if not before.startswith("view "):
                    fail(f"`view` answered {before!r}")
                if together and before != after:
                    fail(f"the window of {typed} does not frame everything: {before!r}, and {after!r} after `zoom`")
                if words[1] == "benzamidine_vina_out.pdbqt":
                    said_open = cmd("open benzamidine_vina_out")
                    if not said_open.startswith("open"):
                        fail(f"the poses that wait in the list do not open: {said_open!r}")
            print(f"together: {typed} shows {want}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print("together: the files given together are shown together and framed; `serve` shows its first scene alone")


def gate_drop(_args) -> None:
    """POST /api/drop, as a browser sends files dropped on the window: the entries they make, equal to those of the
    same files opened by path; a trajectory read from the copy kept; refusals that name the file, never the server's
    folder, and leave nothing; no copy left once `vitrall serve` ends."""
    import http.client

    bundle()  # serve asks for the view, whoever asks for it
    folder = Path(tempfile.mkdtemp(prefix="vitrall-drop-gate-"))
    kept = folder / "tmp"
    kept.mkdir()
    before = os.environ.get("TMPDIR")
    os.environ["TMPDIR"] = str(kept)  # where the server keeps what is dropped
    server = None
    try:
        trajectory, base = synthetic_trajectory(folder)
        server = Server("--structure", f"tryp={PDB_ENTRIES / '3PTB.pdb'}")
        host = urllib.parse.urlsplit(server.url).netloc

        def drop(*files: tuple[str, bytes], token: str | None = None) -> tuple[int, dict]:
            query = urllib.parse.urlencode([pair for name, data in files for pair in (("name", name),
                                                                                      ("size", len(data)))])
            connection = http.client.HTTPConnection(host, timeout=300)
            try:
                connection.request("POST", f"/api/drop?{query}", body=b"".join(data for _, data in files),
                                   headers={"X-Vitrall-Token": server.token if token is None else token})
                response = connection.getresponse()
                return response.status, json.loads(response.read())
            finally:
                connection.close()

        def scenes() -> list:
            return json.loads(server.get("/api/scenes")[2])

        def on_disk() -> list[str]:
            return sorted(p.name for p in kept.rglob("*") if p.is_file())

        def expect(got: tuple[int, dict], entries: list[tuple[str, str]]) -> None:
            want = (200, {"entries": [{"name": name, "kind": kind} for name, kind in entries]})
            if got != want:
                fail(f"the drop answered {got}; expected {want}")

        pdb, topology = (PDB_ENTRIES / "3PTB.pdb").read_bytes(), TOPOLOGY.read_bytes()
        expect(drop(("3PTB.pdb", pdb)), [("3PTB", "structure")])
        if server.get("/api/scene/3PTB")[2] != server.get("/api/scene/tryp")[2]:
            fail("3PTB.pdb dropped gives another scene than the same file opened by its path")
        expect(drop(("3PTB.pdb", pdb), ("1L2Y.pdb", (PDB_ENTRIES / "1L2Y.pdb").read_bytes())),
               [("3PTB_2", "structure"), ("1L2Y", "structure")])
        if on_disk():
            fail(f"a structure leaves its copy once it is read: {on_disk()}")
        print("drop: structures dropped are those opened by path, named from their files, and leave no copy")

        # The coordinates first, as a browser may give them.
        expect(drop((trajectory.name, trajectory.read_bytes()), (TOPOLOGY.name, topology)),
               [("membrane_md", "trajectory")])
        status, _, frames = server.get("/api/frames/membrane_md?start=0&count=1")
        if status != 200 or len(frames) < len(base) * 12:
            fail(f"the first frame of the trajectory dropped: {status}, {len(frames)} bytes")
        if trajectory.name not in on_disk():
            fail(f"the trajectory dropped is not kept: {on_disk()}")
        print("drop: a topology and its trajectory, in either order, make one entry whose frames are read")

        listed, files = scenes(), on_disk()
        refused = [
            (drop(("3PTB.pdb", pdb), ("notes.txt", b"hello")), 400, "notes.txt"),
            (drop(("broken.pdb", b"nothing of a structure\n")), 400, "broken.pdb"),
            # 200 MB refused for their names alone: the answer still arrives, as a browser needs.
            (drop(("a.parm7", topology), ("b.parm7", topology)), 400, "one topology"),
            (drop(("empty.pdb", b"")), 400, "empty.pdb"),
            (drop(("one.pdb", b"END\n"), token="wrong"), 401, ""),
        ]
        for (status, answer), want, text in refused:
            said = str(answer.get("error"))
            if status != want or text not in said:
                fail(f"a drop to refuse answered {status} {answer}; expected {want} and {text!r}")
            if str(kept) in said or "vitrall-drop-" in said:
                fail(f"a refusal shows the server's folder: {said!r}")
        if scenes() != listed or on_disk() != files:
            fail(f"a refused drop left something: {scenes()}, {on_disk()}")
        print("drop: refusals name the file, not the server's folder, and leave nothing")

        server.close()
        if list(kept.iterdir()):
            fail(f"serve ended and left {[str(p) for p in kept.iterdir()]}")
        print("drop: nothing dropped is left once serve ends")
    finally:
        if before is None:
            os.environ.pop("TMPDIR", None)
        else:
            os.environ["TMPDIR"] = before
        if server is not None and server.process.poll() is None:
            server.process.kill()
        shutil.rmtree(folder, ignore_errors=True)


def gate_png(_args) -> None:
    """`png NAME [W H]` in the real view, driven by `vitrall cmd` on haemoglobin: the figure is saved where the
    answer says, a PNG of that size with the molecule in it; bad names and sizes are refused."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np
    from vitrall import formats

    from gate_checks.common import read_png

    atoms = formats.load(PDB_ENTRIES / "4HHB.pdb").atom_count
    with served_view([("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        until("the haemoglobin open", lambda: cmd("objects") == f"hb (structure, {atoms} atoms)",
              show=lambda: cmd("objects"))
        said = cmd("png figure 640 360")
        if not said.startswith("png figure.png · 640×360 · saved "):
            fail(f"`png figure 640 360` said {said!r}")
        path = Path(said.split(" · saved ", 1)[1])
        image = read_png(path)
        if image.shape[:2] != (360, 640):
            fail(f"{path}: {image.shape[1]}×{image.shape[0]}, expected 640×360")
        rgb = image[:, :, :3].astype(int)
        background = np.median(np.concatenate([rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]]), axis=0)
        drawn = float((np.abs(rgb - background).sum(-1) > 30).mean())
        if not 0.05 < drawn < 0.95:
            fail(f"{path}: {drawn:.0%} of the pixels differ from the background; expected the molecule")
        said = cmd("png default")
        image = read_png(Path(said.split(" · saved ", 1)[1]))
        if image.shape[:2] != (900, 1600):
            fail(f"`png default` saved {image.shape[1]}×{image.shape[0]}, expected the default 1600×900")
        for bad in ("png ../escape", "png fig 8 8", "png fig 640", "png fig 20000 100"):
            cmd(bad, ok=False)
    print("png: figures saved at the size asked, with the molecule; bad names and sizes refused")


def gate_ss(_args) -> None:
    """Secondary structure in the real view, driven by `vitrall cmd`: `select helix`, `select sheet` and
    `select coil` on four public entries, compared residue by residue with the authors' HELIX and SHEET records.
    A DSSP (helix: alpha, 3-10 and pi; sheet: ladders) agrees with these records at about helix recall 0.85 and
    precision 0.92, sheet recall 0.90 and precision 0.98 pooled; the gate asks a margin below that."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    entries = {"hb": "4HHB", "tryp": "3PTB", "mpro": "6LU7", "lyso": "2VB1"}

    def author(path: Path, record: str) -> list[tuple[str, int, int]]:
        out = []
        for line in path.read_text().splitlines():
            if record == "HELIX" and line.startswith("HELIX"):
                out.append((line[19], int(line[21:25]), int(line[33:37])))
            if record == "SHEET" and line.startswith("SHEET"):
                out.append((line[21], int(line[22:26]), int(line[33:37])))
        return out

    def residues(said: str, line: str) -> int:
        if " residues" not in said:
            fail(f"`{line}` said {said!r}; expected a residue count")
        return int(said.split(" residues")[0].replace(",", "").split()[-1])

    pooled = {"helix": [0, 0, 0], "sheet": [0, 0, 0]}  # matched, the view's, the authors'
    with served_view([(name, PDB_ENTRIES / f"{entry}.pdb") for name, entry in entries.items()]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        until("the view answering", lambda: shown(cmd("objects")) != "", show=lambda: shown(cmd("objects")))
        for name, entry in entries.items():
            path = PDB_ENTRIES / f"{entry}.pdb"
            atoms = formats.load(path).atom_count
            cmd(f"open {name}")
            until(f"{name} open", lambda: shown(cmd("objects")) == f"{name} (structure, {atoms} atoms)",
                  show=lambda: shown(cmd("objects")))
            protein = residues(cmd("select protein"), "select protein")
            parts = {kind: residues(cmd(f"select {kind}"), f"select {kind}") for kind in ("helix", "sheet", "coil")}
            if sum(parts.values()) != protein:
                fail(f"{entry}: helix {parts['helix']} + sheet {parts['sheet']} + coil {parts['coil']} residues "
                     f"are not the {protein} protein residues")
            if residues(cmd("select helix and sheet"), "select helix and sheet") != 0:
                fail(f"{entry}: some residues are both helix and sheet")
            for kind, record in (("helix", "HELIX"), ("sheet", "SHEET")):
                ranges = author(path, record)
                if not ranges:
                    continue
                expression = " or ".join(f"(chain {c} and resi {a}-{b})" for c, a, b in ranges)
                theirs = residues(cmd(f"select protein and ({expression})"), f"{entry} {record} records")
                both = residues(cmd(f"select {kind} and ({expression})"), f"{entry} {kind} and the records")
                mine = parts[kind]
                print(f"{entry} {kind}: view {mine}, authors {theirs}, both {both}")
                for k, v in zip(range(3), (both, mine, theirs)):
                    pooled[kind][k] += v
                if mine >= 10 and both / mine < 0.75:
                    fail(f"{entry}: only {both} of the view's {mine} {kind} residues are in the authors' {record}")
    floors = {"helix": (0.78, 0.85), "sheet": (0.80, 0.90)}  # recall, precision
    for kind, (both, mine, theirs) in pooled.items():
        recall, precision = both / max(theirs, 1), both / max(mine, 1)
        print(f"{kind} pooled: recall {recall:.2f}, precision {precision:.2f}")
        if recall < floors[kind][0] or precision < floors[kind][1]:
            fail(f"{kind}: recall {recall:.2f} and precision {precision:.2f} against the authors' records; need "
                 f"{floors[kind][0]} and {floors[kind][1]}")


@contextlib.contextmanager
def served_view(structures: list[tuple[str, Path]], options: tuple[str, ...] = (), state: Path | None = None):
    """`vitrall serve --open` on these structures (and the other serve options given), its view headless in a profile of its own, once the view is up
    and answers commands; yields `vitrall(*words, stdin=None)` (a vitrall subcommand, run on the same state) and
    `until(what, test, seconds=120)` (test's first true value, or the gate fails naming `what` and serve's output).
    Views open at once need a `state` folder each: a command goes to the server its folder names."""
    import threading

    bundle()
    exe = browser()
    tag, profile = browsers.own_profile(exe, "remote")
    results = Path(tempfile.mkdtemp(prefix="vitrall-remote-"))
    env = environment() | {"VITRALL_BROWSER_PROFILE": profile, "VITRALL_BROWSER_ARGS": "--headless=new --window-size=1474,807"} | (
        {"VITRALL_STATE": str(state)} if state else {})
    options = [*(word for name, path in structures for word in ("--structure", f"{name}={path}")), *options]
    process = subprocess.Popen([sys.executable, "-B", "-m", "vitrall.cli", "serve", "--open", "--browser", exe,
                                *options, "--results", str(results)],
                               cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    said: list[str] = []
    threading.Thread(target=lambda: said.extend(iter(process.stdout.readline, "")), daemon=True).start()

    def vitrall(*words: str, stdin: str | None = None) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", *words], cwd=ROOT, env=env, input=stdin,
                              capture_output=True, text=True, timeout=120)

    def until(what: str, test, seconds: float = 120, show=None):
        """test()'s first true value; else the gate fails, with show() (what to look at, such as the view's last
        answer) when given."""
        deadline = time.time() + seconds
        while time.time() < deadline:
            if process.poll() is not None:
                fail(f"vitrall serve ended while waiting for {what}: {''.join(said)[-2000:]}")
            got = test()
            if got:
                return got
            time.sleep(1)
        seen = f"; at the end: {show()!r}" if show else ""
        fail(f"no {what} within {seconds:.0f} s{seen}; serve said: {''.join(said)[-2000:]}")

    try:
        until("view report", lambda: any(line.startswith("view: WebGPU on ") for line in said))
        # The view listens once its first scene is open: until then a command finds no view.
        until("answer from the view to `select all`", lambda: vitrall("cmd", "select", "all").returncode == 0)
        yield vitrall, until
    finally:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            process.kill()
        browsers.stop(exe, tag, profile)
        shutil.rmtree(results, ignore_errors=True)


def gate_remote(_args) -> None:
    """The remote channel end to end, as on a cluster node: `vitrall serve` with a view open on it (headless, in
    its own profile), then, from the shell, `vitrall cmd` runs lines in the view and prints their answers, `vitrall
    open` adds a file that the view opens, and `vitrall url` gives the address with its token."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    first, added = PDB_ENTRIES / "2VB1.cif", PDB_ENTRIES / "1L2Y.pdb"
    atoms = {name: formats.load(path).atom_count for name, path in (("lyso", first), ("cage", added))}
    with served_view([("lyso", first)]) as (vitrall, until):
        done = vitrall("cmd", "select", "all")
        if f"{atoms['lyso']} atoms" not in done.stdout:
            fail(f"`vitrall cmd select all` on lyso said {done.stdout!r}; expected {atoms['lyso']} atoms")
        opened = vitrall("open", str(added), "--name", "cage")
        if opened.returncode != 0 or opened.stdout.strip() != "opened cage (structure) in 1 view(s)":
            fail(f"`vitrall open` gave {opened.returncode}: {opened.stdout!r} {opened.stderr!r}")
        until("the view showing cage",
              lambda: f"{atoms['cage']} atoms" in vitrall("cmd", "select", "all").stdout)
        script = vitrall("cmd", stdin="# a script\n\nselect all\nzoom all\n")
        if script.returncode != 0 or f"{atoms['cage']} atoms" not in script.stdout:
            fail(f"`vitrall cmd` from stdin gave {script.returncode}: {script.stdout!r} {script.stderr!r}")
        wrong = vitrall("cmd", "frobnicate", "all")
        lines = wrong.stderr.splitlines()
        if wrong.returncode != 1 or len(lines) < 3 \
                or not lines[0].startswith("vitrall cmd: ") or lines[1:3] != ["frobnicate all", "^"]:
            fail(f"`vitrall cmd frobnicate all` gave {wrong.returncode}: {wrong.stderr!r}")
        url = vitrall("url")
        if url.returncode != 0 or "#token=" not in url.stdout:
            fail(f"`vitrall url` gave {url.returncode}: {url.stdout!r}")
        beside = vitrall("open", str(added), "--name", "cage2", "--add")
        if beside.returncode != 0 or beside.stdout.strip() != "added cage2 (structure) to 1 view(s)":
            fail(f"`vitrall open --add` gave {beside.returncode}: {beside.stdout!r} {beside.stderr!r}")
        both = f"cage (structure, {atoms['cage']} atoms), cage2 (structure, {atoms['cage']} atoms)"
        until("cage2 beside cage", lambda: shown(vitrall("cmd", "objects").stdout.strip()) == both,
              show=lambda: shown(vitrall("cmd", "objects").stdout.strip()))
    print("remote: a view on serve opens what `vitrall open` adds (or adds it beside what it shows, with --add), and "
          "`vitrall cmd` runs lines in it")


def gate_objects(_args) -> None:
    """Several objects in the real view, driven by `vitrall cmd`: add one to the scene open, select across and
    within objects, hide one, refuse what is not allowed, close one; then a trajectory among structures (the
    synthetic membrane trajectory), played to a frame while another object is added after it; then a structure
    beside a docking, kept through pose changes."""
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats

    paths = {"lyso": PDB_ENTRIES / "2VB1.cif", "cage": PDB_ENTRIES / "1L2Y.pdb"}
    atoms = {name: formats.load(path).atom_count for name, path in paths.items()}
    folder = Path(tempfile.mkdtemp(prefix="vitrall-objects-"))
    trajectory, base = synthetic_trajectory(folder)
    md = len(base)
    from vitrall.readers.poses import read_poses
    receptor = formats.load(ROOT / POSE_FIXTURES / "3PTB_receptor.pdbqt").atom_count
    poses = [p.structure.atom_count for p in read_poses(ROOT / POSE_FIXTURES / "benzamidine_vina_out.pdbqt")]

    with contextlib.ExitStack() as cleanup:
        cleanup.callback(shutil.rmtree, folder, ignore_errors=True)
        vitrall, until = cleanup.enter_context(
            served_view(list(paths.items()), ("--trajectory", f"md={TOPOLOGY},{trajectory}", "--poses",
                                               f"dock={ROOT / POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                                               f"{ROOT / POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}")))
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        def selects(line: str, n: int) -> None:
            said = cmd(line)
            if f" {n} atoms" not in f" {said}":
                fail(f"`{line}` said {said!r}; expected {n} atoms")

        lyso, cage = atoms["lyso"], atoms["cage"]
        if shown(cmd("objects")) != f"lyso (structure, {lyso} atoms)":
            fail(f"`objects` on lyso said {shown(cmd('objects'))!r}")
        if cmd("add cage") != "adding cage":
            fail("`add cage` did not answer `adding cage`")
        until("cage added",
              lambda: shown(cmd("objects")) == f"lyso (structure, {lyso} atoms), cage (structure, {cage} atoms)",
              show=lambda: shown(cmd("objects")))
        selects("select all", lyso + cage)
        selects("select object cage", cage)
        selects("select object ly*", lyso)
        selects("select object cage and elem C", sum(1 for z in formats.load(paths["cage"]).elements if z == 6))
        if cmd("object cage off") != "cage hidden":
            fail("`object cage off` did not answer `cage hidden`")
        if "cage (structure, " not in shown(cmd("objects")) or not shown(cmd("objects")).endswith("hidden)"):
            fail(f"`objects` after hiding cage said {shown(cmd('objects'))!r}")
        selects("select all", lyso + cage)  # a hidden object is still there, and selectable
        if cmd("object cage on") != "cage shown":
            fail("`object cage on` did not answer `cage shown`")
        if "'cage' is already open" not in cmd("add cage", ok=False):
            fail("a second `add cage` was not refused")
        if cmd("close cage") != "closed cage":
            fail("`close cage` did not answer `closed cage`")
        until("cage closed", lambda: shown(cmd("objects")) == f"lyso (structure, {lyso} atoms)",
              show=lambda: shown(cmd("objects")))
        selects("select all", lyso)
        if "'lyso' is the only object" not in cmd("close lyso", ok=False):
            fail("closing the only object was not refused")

        # A trajectory added to a structure, played to a frame; a structure added after it; the trajectory closed.
        listed = f"lyso (structure, {lyso} atoms), md (trajectory, {md} atoms, frame "
        if cmd("add md") != "adding md":
            fail("`add md` did not answer `adding md`")
        until("md added", lambda: shown(cmd("objects")) == f"{listed}1 / {FRAMES})", seconds=300,
              show=lambda: shown(cmd("objects")))
        if cmd("frame 6") != f"frame 6 / {FRAMES}":
            fail("`frame 6` did not answer")
        until("frame 6 shown", lambda: shown(cmd("objects")) == f"{listed}6 / {FRAMES})",
              show=lambda: shown(cmd("objects")))
        if cmd("add cage") != "adding cage":
            fail("`add cage` onto the trajectory did not answer `adding cage`")
        until("cage added after md", lambda: shown(cmd("objects")).endswith(f"cage (structure, {cage} atoms)"),
              show=lambda: shown(cmd("objects")))
        if cmd("frame 3") != f"frame 3 / {FRAMES}":
            fail("`frame 3` did not answer")
        until("frame 3 shown with cage after md",
              lambda: shown(cmd("objects")) == f"{listed}3 / {FRAMES}), cage (structure, {cage} atoms)",
              show=lambda: shown(cmd("objects")))
        selects("select object md", md)
        selects("select all", lyso + md + cage)
        if cmd("close md") != "closed md":
            fail("`close md` did not answer `closed md`")
        until("md closed",
              lambda: shown(cmd("objects")) == f"lyso (structure, {lyso} atoms), cage (structure, {cage} atoms)",
              show=lambda: shown(cmd("objects")))
        if "no trajectory is open" not in cmd("frame 2", ok=False):
            fail("`frame 2` after closing the trajectory was not refused")

        # A structure beside a docking: kept through pose changes, closed, and the poses still browse.
        def dock(k: int) -> str:
            return f"dock (poses, {receptor + poses[k - 1]} atoms, pose {k} / {len(poses)})"
        if cmd("open dock") != "opening dock":
            fail("`open dock` did not answer `opening dock`")
        until("dock open", lambda: shown(cmd("objects")) == dock(1), show=lambda: shown(cmd("objects")))
        if cmd("add cage") != "adding cage":
            fail("`add cage` beside the docking did not answer `adding cage`")
        until("cage beside dock", lambda: shown(cmd("objects")) == f"{dock(1)}, cage (structure, {cage} atoms)",
              show=lambda: shown(cmd("objects")))
        if cmd("pose 2") != "pose 2":
            fail("`pose 2` did not answer `pose 2`")
        until("pose 2 beside cage", lambda: shown(cmd("objects")) == f"{dock(2)}, cage (structure, {cage} atoms)",
              show=lambda: shown(cmd("objects")))
        selects("select object cage", cage)
        selects("select resn UNL", poses[1])
        selects("select all", receptor + poses[1] + cage)
        if cmd("close cage") != "closed cage":
            fail("`close cage` beside the docking did not answer `closed cage`")
        until("dock alone again", lambda: shown(cmd("objects")) == dock(2), show=lambda: shown(cmd("objects")))
        if cmd("pose 3") != "pose 3":
            fail("`pose 3` did not answer `pose 3`")
        until("pose 3 alone", lambda: shown(cmd("objects")) == dock(3), show=lambda: shown(cmd("objects")))
    print("objects: add, select across objects, hide, show and close work in the real view, with a trajectory and "
          "beside a docking")


def gate_select(_args) -> None:
    """The selection language in the real view, driven by `vitrall cmd` on haemoglobin (4HHB: four chains, haems,
    waters): `selected` combined in expressions, and bychain, bymol and byobject, each count recomputed here with
    numpy from the file (bonds included, for the molecules)."""
    sys.path.insert(0, str(ROOT / "src"))
    import numpy as np
    from vitrall import formats

    hb = formats.load(PDB_ENTRIES / "4HHB.pdb")
    n = hb.atom_count
    res = hb.residue_index.astype(np.int64)
    resn = np.asarray(hb.residue_names)[res]
    chain = np.asarray(hb.chains)[res]
    xyz = hb.positions.astype(np.float64)
    # Molecules (union-find): the atoms of one residue are one molecule, and bonds join molecules, except a bond
    # between a polymer atom (protein, nucleic) and an atom of any other kind (a haem's Fe to its histidine).
    from vitrall.model import NUCLEIC, PROTEIN
    polymer = np.isin(hb.categories(), (PROTEIN, NUCLEIC))
    parent = np.arange(n)
    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    def join(a, b):
        ra, rb = root(int(a)), root(int(b))
        if ra != rb:
            parent[ra] = rb
    for a, b in hb.bonds:
        if polymer[a] == polymer[b]:
            join(a, b)
    first = {}
    for i in range(n):
        join(first.setdefault(int(res[i]), i), i)
    mol = np.array([root(i) for i in range(n)])

    def byres(m):
        return np.isin(res, np.unique(res[m]))
    def bychain(m):
        return np.isin(chain, np.unique(chain[m]))
    def bymol(m):
        return np.isin(mol, np.unique(mol[m]))
    def within(m, d):
        src = xyz[m]
        out = np.zeros(n, bool)
        for k in range(0, n, 512):
            block = xyz[k:k + 512]
            d2 = ((block[:, None, :] - src[None, :, :]) ** 2).sum(-1)
            out[k:k + 512] = (d2 <= d * d).any(1)
        return out

    hem = resn == "HEM"
    a = chain == "A"
    carbon = np.asarray(hb.elements) == 6
    steps = [  # (line, expected mask); each `select` replaces the selection the next line may use
        ("select resn HEM", hem),
        ("select selected or chain A", hem | a),
        ("select byres within 5 of selected", byres(within(hem | a, 5.0))),
        ("select resn HEM and chain A", hem & a),
        ("select bymol selected", bymol(hem & a)),
        ("select bychain selected", bychain(bymol(hem & a))),
        ("select (selected and elem C) or resn HEM", (bychain(bymol(hem & a)) & carbon) | hem),
        ("select byobject resn HEM", np.ones(n, bool)),
        ("select not selected", np.zeros(n, bool)),
    ]
    with served_view([("hb", PDB_ENTRIES / "4HHB.pdb")]) as (vitrall, until):
        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr
        until("the haemoglobin open", lambda: cmd("objects") == f"hb (structure, {n} atoms)", show=lambda: cmd("objects"))
        for line, mask in steps:
            said = cmd(line)
            got = said.split(" atoms")[0].replace(",", "").split()[-1] if " atoms" in said else said
            if got != str(int(mask.sum())):
                fail(f"`{line}` said {said!r}; expected {int(mask.sum())} atoms")
        cmd("select resn HEM")
        said = cmd("hide not selected")
        if f"{n - int(hem.sum()):,}".replace(",", "") not in said.replace(",", ""):
            fail(f"`hide not selected` said {said!r}; expected it to reach {n - int(hem.sum())} atoms")
        cmd("reset")
        # Picking at a level (S2): `pick N [toggle]` does what a click on atom N does; `widen` and `select back`.
        def count(line: str) -> int:
            said = cmd(line)
            if " atoms" not in said:
                fail(f"`{line}` said {said!r}; expected an atom count")
            return int(said.split(" atoms")[0].replace(",", "").split()[-1])
        if cmd("level") != "level auto":
            fail(f"`level` said {cmd('level')!r}; expected 'level auto'")
        first_hem = int(np.flatnonzero(hem & a)[0])
        one = np.zeros(n, bool)
        one[0] = True
        h1 = np.zeros(n, bool)
        h1[first_hem] = True
        for line, want in (("pick 0", byres(one)), ("pick 0 toggle", np.zeros(n, bool)), (f"pick {first_hem}", bymol(h1))):
            if count(line) != int(want.sum()):
                fail(f"`{line}` at level auto selected {count(line)} atoms; expected {int(want.sum())}")
        if cmd("level chain") != "level chain" or count("pick 0") != int(bychain(one).sum()):
            fail(f"`pick 0` at level chain did not select chain A ({int(bychain(one).sum())} atoms)")
        cmd("level atom")
        if count(f"pick {first_hem}") != 1:
            fail(f"`pick {first_hem}` at level atom did not select one atom")
        history, current = [], h1
        for _ in range(3):
            for widen in (byres, bymol, bychain, byobject_all := (lambda m: np.ones(n, bool) if m.any() else m)):
                grown = widen(current)
                if grown.sum() > current.sum():
                    break
            history.append(current)
            current = grown
            if count("widen") != int(current.sum()):
                fail(f"`widen` selected a different count than {int(current.sum())} atoms")
        if count("select back") != int(history[-1].sum()):
            fail(f"`select back` did not return to {int(history[-1].sum())} atoms")
        cmd("level auto")
        if cmd("pick none") != "pick cleared":
            fail(f"`pick none` said {cmd('pick none')!r}; expected 'pick cleared'")
        cmd(f"pick {n}", ok=False)
        refused = cmd("select bymol", ok=False)
        if "error" not in refused and "needs" not in refused and "expected" not in refused:
            fail(f"`select bymol` with nothing after it said {refused!r}; expected an error")
    print(f"select: {len(steps)} selections with `selected` combined and bychain, bymol, byobject match numpy on 4HHB; picking at a level, widen and back too")

def gate_skins(_args) -> None:
    """Skins in the real view, driven by `vitrall cmd`: the skins known, the one loaded (its tokens' --skin-name
    read back from the page), switching to a skin, and an unknown one refused."""
    with contextlib.ExitStack() as cleanup:
        vitrall, until = cleanup.enter_context(served_view([("cage", PDB_ENTRIES / "1L2Y.pdb")]))

        def cmd(line: str, ok: bool = True) -> str:
            done = vitrall("cmd", line)
            if (done.returncode == 0) != ok:
                fail(f"`vitrall cmd {line}` gave {done.returncode}: {done.stdout!r} {done.stderr!r}")
            return done.stdout.strip() if ok else done.stderr

        # One skin, taller: listed alone, loaded by default, chosen again, and the old ones refused.
        if cmd("ui skins") != "taller (current)":
            fail(f"`ui skins` said {cmd('ui skins')!r}; expected 'taller (current)'")
        until("the taller skin loaded", lambda: cmd("ui skin") == "skin taller (loaded)", show=lambda: cmd("ui skin"))
        if cmd("ui skin taller") != "skin taller":
            fail(f"`ui skin taller` said {cmd('ui skin taller')!r}")
        for old in ("vitrall", "classic", "nope"):
            refused = cmd(f"ui skin {old}", ok=False)
            if f"unknown skin '{old}'" not in refused or "taller" not in refused:
                fail(f"`ui skin {old}` said {refused!r}; expected it refused, naming taller")
        if cmd("ui skin") != "skin taller (loaded)":
            fail(f"`ui skin` said {cmd('ui skin')!r} after the refusals; expected 'skin taller (loaded)'")
        if "draw licorice, selected" not in cmd("actions licorice"):
            fail(f"`actions licorice` said {cmd('actions licorice')!r}; expected the line 'draw licorice, selected'")
        found = cmd("ui palette licorice")
        if not re.fullmatch(r"palette: [1-9][0-9]* commands, first: Draw the selection as licorice", found):
            fail(f"`ui palette licorice` said {found!r}")
        if cmd("ui palette close") != "palette closed":
            fail(f"`ui palette close` said {cmd('ui palette close')!r}")
        if cmd("ui palette zzzz") != "palette: no command matches 'zzzz'":
            fail(f"`ui palette zzzz` said {cmd('ui palette zzzz')!r}")
        cmd("ui palette close")
        # One theme, paper: no `ui theme`, no theme action in the palette, no theme on the root element.
        cmd("ui theme", ok=False)
        cmd("ui theme lead", ok=False)
        themes = vitrall("cmd", "actions theme")
        if "ui theme" in themes.stdout or "Theme:" in themes.stdout:
            fail(f"`actions theme` still lists a theme action: {themes.stdout!r}")
        for line, want in (("ui inspector", "inspector docked, item"), ("ui inspector figure", "inspector docked, figure"),
                           ("ui inspector close", "inspector rail, closed"), ("ui inspector", "inspector rail, closed"),
                           ("ui inspector item", "inspector docked, item")):
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}; expected {want!r}")
        cmd("ui inspector nope", ok=False)
        for line, want in (("ui dock", "dock closed"), ("ui dock console", "dock console"), ("ui dock close", "dock closed"),
                           ("ui layout clear", "layout clear"), ("ui layout default", "layout default")):
            said = cmd(line)
            if said != want:
                fail(f"`{line}` said {said!r}; expected {want!r}")
    print("skins: taller alone, listed, loaded and the old ones refused in the real view; actions found, the palette lists them, no theme to switch, the inspector, dock and layout switch")


def gate_gpu(args) -> None:
    build_web()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-gate-"))
    try:
        # cage, a small structure listed after the membrane (which the view opens first), is what the check's
        # objects step opens before adding the membrane to it.
        options = ["--structure", f"membrane={TOPOLOGY},{RESTART}",
                   "--structure", f"cage={ROOT / PDB_ENTRIES / '1L2Y.pdb'}",
                   "--orbital", f"benzene={ROOT / 'tests' / 'data' / 'benzene_def2svp.molden'}"]
        if args.trajectory:
            path, _ = synthetic_trajectory(folder)
            options += ["--trajectory", f"membrane_md={TOPOLOGY},{path}"]
        if args.poses:
            options += ["--poses", f"dock={POSE_FIXTURES / '3PTB_receptor.pdbqt'},"
                                   f"{POSE_FIXTURES / 'benzamidine_vina_out.pdbqt'}"]
        results = folder / "results"
        for attempt in range(args.retries + 1):
            try:
                run([sys.executable, "-B", "-m", "vitrall.cli", "check", "--browser", browser(), "--results", results,
                     "--name", "check", "--timeout", "600", *options], timeout=900)
                break
            except GateFailure:
                # Only a connection lost between the browser (Windows, on the host) and the server (in WSL) is tried
                # again: the view's report then holds that error alone, raised by fetch before any check ran.
                lost = results / "check.json"
                error = json.loads(lost.read_text()).get("error", "") if lost.is_file() else ""
                if attempt == args.retries or not error.startswith("Failed to fetch"):
                    raise
                print(f"gpu: the browser lost its connection to the server ({error.splitlines()[0]}); "
                      f"running the check again ({attempt + 1} of {args.retries})", flush=True)
                lost.unlink()
        report = json.loads((results / "check.json").read_text())
        # The report goes to a file, not to the output: printed whole (some 70,000 lines), it buried the failure.
        shown = Path(tempfile.gettempdir()) / f"vitrall-check-report-{os.getpid()}.json"
        shown.write_text(json.dumps(report, indent=1))
        print(f"gpu: the view's report: {shown}")
        flags = frozenset(f for f, on in (("trajectory", args.trajectory), ("poses", args.poses)) if on)
        print("report checks:", ", ".join(gate_checks.check_report(report, flags, frozenset(args.pending))))
        if args.save_report:
            Path(args.save_report).write_text(json.dumps(report))
        if args.same_as:
            differences = report_differences(json.loads(Path(args.same_as).read_text()), report, args.ignore)
            if differences:
                fail(f"the report differs from {args.same_as} in {len(differences)} places (timings aside); first: "
                     + "; ".join(differences[:5]))
        from gate_checks.check_images import keep_check_images
        keep_check_images(results, os.environ.get("VITRALL_GATE_ARTIFACTS"),
                          "poses" if args.poses else "trajectory" if args.trajectory else "check")
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def gate_report(args) -> None:
    """The report checks (and --same-as) on a saved report, without a browser: to try a gate change quickly."""
    report = json.loads(Path(args.path).read_text())
    flags = frozenset(f for f, on in (("trajectory", args.trajectory), ("poses", args.poses)) if on)
    print("report checks:", ", ".join(gate_checks.check_report(report, flags, frozenset(args.pending))))
    if args.same_as:
        differences = report_differences(json.loads(Path(args.same_as).read_text()), report, args.ignore)
        if differences:
            fail(f"the report differs from {args.same_as} in {len(differences)} places (timings aside); first: "
                 + "; ".join(differences[:5]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="gate", required=True)
    commands.add_parser("unit").set_defaults(run=gate_unit)
    commands.add_parser("web").set_defaults(run=gate_web)
    commands.add_parser("traj-api").set_defaults(run=gate_traj_api)
    commands.add_parser("formats").set_defaults(run=gate_formats)
    commands.add_parser("poses").set_defaults(run=gate_poses)
    commands.add_parser("poses-api").set_defaults(run=gate_poses_api)
    commands.add_parser("open").set_defaults(run=gate_open)
    commands.add_parser("files").set_defaults(run=gate_files)
    commands.add_parser("welcome").set_defaults(run=gate_of_module)
    commands.add_parser("rename").set_defaults(run=gate_of_module)
    commands.add_parser("move").set_defaults(run=gate_of_module)
    for name in ("print", "surfacelook", "opacity", "engraving", "plate", "cutfaces", "playback", "topology", "pieces",
                 "long_runs", "unplaced", "scripts", "reading", "said", "leftout", "inserted", "kinds", "rough", "near", "clicked", "sequence", "numbers", "polished", "engine", "unseen", "card", "told", "kept", "focused", "drawn", "truthful", "repaint", "undone", "labelled", "atmosphere", "pictured", "foreign", "lines", "shot", "installed", "scene_back", "added", "frames_back", "place", "superpose", "drawer", "ruler", "actions", "menus", "target", "left", "leftovers", "ssh_link", "lobes", "lobe_pairs", "qm_bonds", "partial_bonds", "metal_sites", "cartoon_shape", "spin", "xyz", "slider", "wrap", "bar_fits", "box_shape", "parts",
                 "cells", "fchk", "gbw", "gaussian_log", "steps",
                 "orca_steps"):  # gates that are modules of their own (gate_checks/NAME.py)
        commands.add_parser(name).set_defaults(run=gate_of_module)
    for name in ("topology", "pieces", "fchk", "gbw", "gaussian_log", "steps", "orca_steps", "qm_bonds", "partial_bonds",
                 "metal_sites", "cartoon_shape", "spin", "xyz", "slider", "wrap", "parts"):
        commands.choices[name].add_argument("files", nargs="*", type=Path)
    commands.add_parser("window").set_defaults(run=gate_window)
    commands.add_parser("together").set_defaults(run=gate_together)
    commands.add_parser("drop").set_defaults(run=gate_drop)
    commands.add_parser("names").set_defaults(run=gate_names)
    commands.add_parser("remote").set_defaults(run=gate_remote)
    commands.add_parser("objects").set_defaults(run=gate_objects)
    commands.add_parser("skins").set_defaults(run=gate_skins)
    commands.add_parser("select").set_defaults(run=gate_select)
    commands.add_parser("ss").set_defaults(run=gate_ss)
    commands.add_parser("png").set_defaults(run=gate_png)
    commands.add_parser("interactions").set_defaults(run=gate_interactions)
    commands.add_parser("dashes").set_defaults(run=gate_dashes)
    commands.add_parser("hydrogens").set_defaults(run=gate_hydrogens)
    commands.add_parser("empty").set_defaults(run=gate_empty)
    commands.add_parser("molecules").set_defaults(run=gate_molecules)
    commands.add_parser("peptides").set_defaults(run=gate_peptides)
    commands.add_parser("ink").set_defaults(run=gate_ink)
    commands.add_parser("answers").set_defaults(run=gate_answers)
    commands.add_parser("undo").set_defaults(run=gate_undo)
    commands.add_parser("reset").set_defaults(run=gate_reset)
    commands.add_parser("ribbon").set_defaults(run=gate_ribbon)
    commands.add_parser("scenes").set_defaults(run=gate_scenes)
    commands.add_parser("picktext").set_defaults(run=gate_picktext)
    commands.add_parser("posesel").set_defaults(run=gate_posesel)
    commands.add_parser("fixed").set_defaults(run=gate_fixed)
    commands.add_parser("partners").set_defaults(run=gate_partners)
    commands.add_parser("orient").set_defaults(run=gate_orient)
    commands.add_parser("labels").set_defaults(run=gate_labels)
    commands.add_parser("distances").set_defaults(run=gate_distances)
    commands.add_parser("schemes").set_defaults(run=gate_schemes)
    commands.add_parser("thickness").set_defaults(run=gate_thickness)
    commands.add_parser("modifiers").set_defaults(run=gate_modifiers)
    commands.add_parser("illustration").set_defaults(run=gate_illustration)
    commands.add_parser("help").set_defaults(run=gate_help)
    commands.add_parser("measures").set_defaults(run=gate_measures)
    commands.add_parser("align").set_defaults(run=gate_align)
    commands.add_parser("overlay").set_defaults(run=gate_overlay)
    commands.add_parser("box").set_defaults(run=gate_box)
    commands.add_parser("view").set_defaults(run=gate_view)
    commands.add_parser("session").set_defaults(run=gate_session)
    commands.add_parser("sets").set_defaults(run=gate_sets)
    commands.add_parser("rules").set_defaults(run=gate_rules)
    commands.add_parser("colorparts").set_defaults(run=gate_colorparts)
    commands.add_parser("copies").set_defaults(run=gate_copies)
    commands.add_parser("nucleic").set_defaults(run=gate_nucleic)
    commands.add_parser("surface").set_defaults(run=gate_surface)
    commands.add_parser("surfacecolor").set_defaults(run=gate_surfacecolor)
    commands.add_parser("schemerule").set_defaults(run=gate_schemerule)
    commands.add_parser("focus").set_defaults(run=gate_focus)
    commands.add_parser("clip").set_defaults(run=gate_clip)
    commands.add_parser("cartoon").set_defaults(run=gate_cartoon)
    commands.add_parser("sidechains").set_defaults(run=gate_sidechains)
    gpu = commands.add_parser("gpu")
    gpu.add_argument("--trajectory", action="store_true", help="also play a synthetic trajectory")
    gpu.add_argument("--poses", action="store_true", help="also browse the poses of the Vina run")
    gpu.add_argument("--save-report", metavar="PATH", help="write the check's report there")
    gpu.add_argument("--same-as", metavar="PATH", help="fail unless the report equals that saved one, timings aside")
    gpu.add_argument("--pending", metavar="CHECK", action="append", default=[],
                     help="a report check (tools/gate_checks module) still to come: run, printed, not required")
    gpu.add_argument("--ignore", metavar="KEY", action="append", default=[],
                     help="a top-level report key --same-as leaves out (a key added or changed on purpose)")
    gpu.add_argument("--retries", type=int, default=0, metavar="N",
                     help="run the check again, up to N times, if the browser loses its connection to the server")
    gpu.set_defaults(run=gate_gpu)
    saved = commands.add_parser("report", help="check a saved `vitrall check` report, without a browser")
    saved.add_argument("path")
    saved.add_argument("--trajectory", action="store_true")
    saved.add_argument("--poses", action="store_true")
    saved.add_argument("--same-as", metavar="PATH")
    saved.add_argument("--pending", metavar="CHECK", action="append", default=[])
    saved.add_argument("--ignore", metavar="KEY", action="append", default=[])
    saved.set_defaults(run=gate_report)
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))  # a time limit: what each gate opened is closed all the same
    try:
        args.run(args)
    except GateFailure as e:
        print(f"GATE FAILED: {e}", file=sys.stderr)
        return 1
    print(f"gate {args.gate}: passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
