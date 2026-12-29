"""The gate `pieces`: a run written in several `.x` files, as the jobs of a long simulation leave it (run_md1.x,
run_md2.x...), is one trajectory. What the server answers for it (its times, the first picture, the cells, any frames,
those of two pieces and of five in one request) is, byte for byte, what it answers for the same run in one file, which
the gate writes from the same arrays. The pieces are given as a shell's `*` gives them, md10 before md2: their numbers
say the order. Files that are no pieces of one run stay apart, and pieces that do not go on from each other are refused
before anything is served, by the name of the file.

With a real topology and its pieces, in order: the same against each piece read alone."""
from __future__ import annotations

import contextlib
import json
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from .common import ROOT, fail
from .made_trajectory import write_topology, write_trajectory

ATOMS = [("C1", 6, 12.01), ("O1", 8, 16.0), ("H1", 1, 1.008), ("H2", 1, 1.008), ("N1", 7, 14.01)]
# The run: the frames of each piece by its number; one has a single frame, one none yet (a job that has just begun).
PIECES = {1: 5, 2: 1, 3: 0, 4: 7, 9: 3, 10: 4, 11: 6}
FRAMES = sum(PIECES.values())
MAX_ERROR = 600  # characters of a refusal, whatever the number of files


class Say:
    """The words of the gate's own `vitrall` commands, in a folder of its own, as over SSH: no browser starts."""

    def __init__(self, gates, folder: Path) -> None:
        self.folder = folder
        self.env = {k: v for k, v in gates.environment().items() if k not in ("SLURM_JOB_ID", "PBS_JOBID")}
        self.env |= {"SSH_CONNECTION": "10.0.0.1 50000 10.0.0.2 22", "VITRALL_STATE": str(folder / "state")}
        self.command = [sys.executable, "-B", "-m", "vitrall.cli"]

    def run(self, *words) -> subprocess.CompletedProcess:
        """A command that ends by itself; one that serves instead does not, and is stopped."""
        try:
            return subprocess.run([*self.command, *map(str, words)], cwd=self.folder, env=self.env, capture_output=True,
                                  text=True, timeout=30)
        except subprocess.TimeoutExpired as e:
            fail(f"pieces: `vitrall {short(words)}` did not end in 30 s: {(e.stdout or b'').decode()[-500:]!r}")

    @contextlib.contextmanager
    def serving(self, *words):
        """get(path) of the server that `vitrall WORDS` starts: the status and the body, `frames` after a request of
        some: how many and their times, as its headers say; and the lines it said. `at` is its address and token, `pid`
        its process."""
        said = self.folder / "said.txt"
        with said.open("w") as out:
            process = subprocess.Popen([*self.command, *map(str, words)], cwd=self.folder, env=self.env, stdout=out,
                                       stderr=subprocess.STDOUT, text=True)
        try:
            address = None
            for _ in range(600):
                line = next((x for x in said.read_text().splitlines() if " at http://" in x), None)
                if line is not None:
                    address = line.split(" at ", 1)[1].split()[0]
                    break
                if process.poll() is not None:
                    break
                with contextlib.suppress(subprocess.TimeoutExpired):
                    process.wait(timeout=0.1)
            if address is None:
                fail(f"pieces: `vitrall {short(words)}` does not serve: {said.read_text()[-900:].strip()}")
            url, _, fragment = address.partition("#")
            token = urllib.parse.parse_qs(fragment)["token"][0]
            self.pid, self.at = process.pid, SimpleNamespace(url=url.rstrip("/"), token=token)

            def get(path: str) -> tuple[int, bytes]:
                request = urllib.request.Request(url.rstrip("/") + path, headers={"X-Vitrall-Token": token})
                try:
                    with urllib.request.urlopen(request, timeout=300) as r:
                        self.frames = (r.headers.get("X-Vitrall-Frames"), r.headers.get("X-Vitrall-Times"))
                        self.cells = r.headers.get("X-Vitrall-Cells")
                        return r.status, r.read()
                except urllib.error.HTTPError as e:
                    return e.code, e.read()

            yield get, lambda: said.read_text()
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()


def short(words) -> str:
    text = " ".join(map(str, words))
    return text if len(text) < 300 else text[:200] + " ... " + text[-80:]


def scenes(get) -> list[tuple[str, str]]:
    return [(s["name"], s["kind"]) for s in json.loads(get("/api/scenes")[1])]


def answers(say: Say, get, name: str, windows) -> dict:
    """What the view asks of a trajectory. The scene comes without its title, which may tell the file's name."""
    from vitrall import scene

    status, body = get(f"/api/scene/{name}")
    if status != 200:
        fail(f"pieces: the scene {name} answers {status}: {body[:300]!r}")
    header, arrays = scene.decode(body)
    out = {"the header's trajectory": header.get("trajectory"), "the scene's cell": header.get("box")}
    out |= {f"the scene's {key}": (a.dtype.str, a.shape, a.tobytes()) for key, a in arrays.items()}
    for start, count in windows:
        out[f"frames {start}..{start + count - 1}"] = get(f"/api/frames/{name}?start={start}&count={count}")
        out[f"times {start}..{start + count - 1}"] = say.frames
        out[f"cells {start}..{start + count - 1}"] = say.cells
    return out


def written(times) -> str:
    """The times (ps) as the header X-Vitrall-Times has them: each to its last digit."""
    return ",".join(repr(float(t)) for t in times)


def same(what: str, got: dict, want: dict) -> None:
    for key in want:
        if got.get(key) != want[key]:
            shown = [str(x if not isinstance(x, tuple) else (x[0], len(x[-1]))) for x in (got.get(key), want[key])]
            fail(f"pieces: {what}: {key} are not those of the run in one file: {shown[0][:260]}, not {shown[1][:260]}")


def check(gates, *files: Path) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-pieces-"))
    say = Say(gates, folder)
    rng = np.random.default_rng(7)
    frames = rng.uniform(-40, 40, (FRAMES, len(ATOMS), 3)).astype(np.float32)
    times = 1000.0 + np.cumsum(rng.integers(1, 9, FRAMES) * 0.5)  # uneven, exact in float32
    cells = np.concatenate([rng.uniform(80, 90, (FRAMES, 3)), rng.uniform(80, 100, (FRAMES, 3))], axis=1)

    def write(path: Path, span: slice, shift: float = 0.0, cell: bool = True, atoms: int = len(ATOMS)) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        some = span if span.stop > span.start else slice(0, 1)
        write_trajectory(path, frames[some, :atoms], times[some] + shift, cells[some] if cell else None)
        if span.stop == span.start:  # no frame written yet: the header alone, counting none
            raw = path.read_bytes()
            size = len(raw) - (4 + atoms * 12 + 48 * cell)
            path.write_bytes(raw[:4] + b"\0\0\0\0" + raw[8:size])

    def refused(what: str, words: list, *wants: str) -> None:
        done = say.run(*words)
        if done.returncode == 0 or "Traceback" in done.stderr or " at http://" in done.stdout:
            fail(f"pieces: {what}: not refused before serving: {done.returncode} {done.stdout[-300:]!r} "
                 f"{done.stderr[-500:]!r}")
        for want in wants:
            if want not in done.stderr:
                fail(f"pieces: {what}: said {done.stderr[-700:]!r}; expected {want!r} in it")
        if len(done.stderr) > MAX_ERROR:
            fail(f"pieces: {what}: a refusal of {len(done.stderr)} characters: {done.stderr[:200]!r}...")

    try:
        write_topology(folder / "sys.parm7", ATOMS)
        write(folder / "whole.nc", slice(0, FRAMES))
        at, spans = 0, {}
        for number, count in PIECES.items():
            spans[number] = slice(at, at + count)
            write(folder / f"run_md{number}.x", spans[number])
            at += count
        shell = sorted(p.name for p in folder.glob("run_md*.x"))
        if shell[1] != "run_md10.x":
            fail("pieces: the gate's own files are not in a shell's order")
        windows = [(s, c) for s in range(FRAMES) for c in (1, 2, 7, 13, 64)]

        # 1. `vitrall TOPOLOGY PIECE...`: one trajectory, like the run in one file, which stands on its own.
        with say.serving("sys.parm7", "whole.nc", *shell) as (get, said):
            if (got := scenes(get)) != [("whole", "trajectory"), ("run_md", "trajectory")]:
                fail(f"pieces: the pieces of a run beside whole.nc are served as {got}")
            whole = answers(say, get, "whole", windows)
            if whole["the header's trajectory"] != {"frames": FRAMES, "time": times[0]} \
                    or whole["times 0..63"] != (str(FRAMES), written(times)):
                fail("pieces: the run in one file does not give its own times: the gate's file, or the reader")
            if whole["frames 0..63"][1] != frames.astype("<f4").tobytes():
                fail("pieces: the run in one file does not give its own frames: the gate's file, or the reader")
            same("the pieces in the shell's order", answers(say, get, "run_md", windows), whole)
            status, body = get(f"/api/frames/run_md?start={FRAMES}&count=1")
            if status != 400:
                fail(f"pieces: a frame after the last answers {status}")

        # 2. `vitrall open TOPOLOGY PIECE...`, on a serve that runs; the files it cannot make one scene of, refused.
        with say.serving("serve", "--trajectory", "whole=sys.parm7,whole.nc") as (get, said):
            done = say.run("open", "sys.parm7", *shell)
            if done.returncode or not done.stdout.startswith("opened run_md (trajectory)"):
                fail(f"pieces: `vitrall open` of the pieces: {done.returncode} {done.stdout!r} {done.stderr[-500:]!r}")
            same("opened in a serve", answers(say, get, "run_md", windows), whole)
            done = say.run("open", "sys.parm7", "run_md1.x", "--name", "one")
            if done.returncode or scenes(get)[-1] != ("one", "trajectory"):
                fail(f"pieces: `vitrall open` of one piece: {done.stdout!r} {done.stderr[-500:]!r}, {scenes(get)}")
            before = scenes(get)
            done = say.run("open", "sys.parm7", "run_md1.x", "whole.nc")
            if done.returncode == 0 or scenes(get) != before or "Traceback" in done.stderr:
                fail(f"pieces: `vitrall open` of files that make two scenes: {done.returncode} {done.stdout!r} "
                     f"{done.stderr[-500:]!r}")

        # 3. What is no run in pieces stays apart, each with its topology: a .nc (whole trajectories, replicas), another
        #    folder, another number in the name than the last, a name without a number.
        for name in ("rep1.nc", "rep2.nc", "r1/run_md1.x", "a1_part1.x", "a2_part1.x", "heat.x", "press.x"):
            write(folder / name, spans[1])
        write(folder / "r1/run_md2.x", spans[2])
        write(folder / "b1_part2.X", spans[2])
        write(folder / "b1_part1.x", spans[1])
        for words, want in ((["sys.parm7", "rep1.nc", "rep2.nc"], ["rep1", "rep2"]),
                            (["sys.parm7", "run_md1.x", "r1/run_md2.x"], ["run_md1", "run_md2"]),
                            (["r1/run_md2.x", "run_md2.x", "sys.parm7", "r1/run_md1.x", "run_md1.x"],
                             ["run_md", "run_md_2"]),
                            (["sys.parm7", "a1_part1.x", "a2_part1.x"], ["a1_part1", "a2_part1"]),
                            (["sys.parm7", "heat.x", "press.x"], ["heat", "press"]),
                            (["sys.parm7", "b1_part2.X", "heat.x", "b1_part1.x"], ["b1_part", "heat"])):
            with say.serving(*words) as (get, said):
                if (got := scenes(get)) != [(name, "trajectory") for name in want]:
                    fail(f"pieces: `vitrall {short(words)}` serves {got}, expected {want}")

        # 4. Pieces that do not go on from each other, refused by the name of the file.
        write(folder / "again/s1.x", spans[1])
        write(folder / "again/s2.x", spans[1])  # a second replica, or a run begun again
        refused("times that begin again", ["sys.parm7", "again/s1.x", "again/s2.x"], "again/s2.x", "ps")
        write(folder / "touch/s1.x", slice(0, 5))
        write(folder / "touch/s2.x", slice(4, 8))
        refused("a frame in two pieces", ["sys.parm7", "touch/s1.x", "touch/s2.x"], "touch/s2.x", "ps")
        write(folder / "gap/s1.x", spans[1])
        write(folder / "gap/s2.x", slice(5, 5))
        write(folder / "gap/s3.x", spans[1])
        refused("times that begin again after a piece without frames",
                ["sys.parm7", "gap/s1.x", "gap/s2.x", "gap/s3.x"], "gap/s3.x", "ps")
        write(folder / "cell/s1.x", spans[1])
        write(folder / "cell/s2.x", spans[2], cell=False)
        refused("a piece without a cell", ["sys.parm7", "cell/s1.x", "cell/s2.x"], "cell/s2.x", "cell")
        write(folder / "atoms/s1.x", spans[1])
        write(folder / "atoms/s2.x", spans[2], atoms=4)
        refused("a piece of other atoms", ["sys.parm7", "atoms/s1.x", "atoms/s2.x"], "atoms/s2.x", "4 atoms")
        write(folder / "none/s1.x", slice(0, 0))
        write(folder / "none/s2.x", slice(0, 0))
        refused("pieces without a frame", ["sys.parm7", "none/s1.x", "none/s2.x"], "no frames")
        refused("a piece without its topology", ["run_md1.x"], "run_md1.x: give its topology too")
        for k in range(1, 161):
            write(folder / f"long/a_name_of_some_length_md{k}.x", slice(k % 2, k % 2 + 1))
        many = sorted(f"long/{p.name}" for p in (folder / "long").iterdir())
        refused("a hundred and sixty pieces", ["sys.parm7", *many], "long/a_name_of_some_length_md2.x")
        print(f"pieces: a run of {FRAMES} frames in {len(PIECES)} files, given out of order, answers as in one file "
              f"({len(windows)} requests of frames), from `vitrall` and `vitrall open`; 6 sets of files kept apart or "
              "in order; 8 refused by name")

        if files:
            real(say, *files)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def real(say: Say, topology: Path, *pieces: Path) -> None:
    """A real run: the pieces, given backwards, answer as each read alone (Trajectory of one file)."""
    import numpy as np
    from vitrall.trajectory import Trajectory, open_trajectory

    alone = [open_trajectory(topology, pieces[0])[1]]
    alone += [Trajectory(p, alone[0].natom) for p in pieces[1:]]
    of = [(piece, k) for piece in alone for k in range(piece.frames)]
    with say.serving(topology, *reversed(pieces)) as (get, said):
        if len(found := scenes(get)) != 1 or found[0][1] != "trajectory":
            fail(f"pieces: {short([p.name for p in pieces])} are served as {found}")
        name = found[0][0]
        seams = np.cumsum([piece.frames for piece in alone])[:-1]
        windows = [(max(0, int(s) - 2), 4) for s in seams] + [(0, 1), (len(of) - 1, 1)]
        got = answers(say, get, name, windows)
        info = got["the header's trajectory"]
        times = [float(t) for piece in alone for t in piece.times(0, piece.frames)]
        if info != {"frames": len(of), "time": times[0]}:
            fail(f"pieces: {name}: {info}, not the {len(of)} frames of its files, from {times[0]} ps")
        if any(b <= a for a, b in zip(times, times[1:])):
            fail(f"pieces: {name}: its times do not go on")
        for start, count in windows:
            want = b"".join(piece.positions(k, 1).astype("<f4").tobytes() for piece, k in of[start:start + count])
            if got[f"frames {start}..{start + count - 1}"] != (200, want):
                fail(f"pieces: {name}: frames {start}..{start + count - 1} are not those of its files")
            if got[f"times {start}..{start + count - 1}"][1] != written(times[start:start + count]):
                fail(f"pieces: {name}: the times of frames {start}..{start + count - 1} are not those of its files")
            cells = [piece.box(k) for piece, k in of[start:start + count]]
            want = None if cells[0] is None else written(v for cell in cells for v in cell)
            if got[f"cells {start}..{start + count - 1}"] != want:
                fail(f"pieces: {name}: the cells of frames {start}..{start + count - 1} are not those of its files")
    print(f"pieces: {name}: {len(pieces)} files, {alone[0].natom:,} atoms, {len(of)} frames, "
          f"{times[0]:.10g} to {times[-1]:.10g} ps: each frame, time and cell is its file's")
