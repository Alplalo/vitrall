"""The gate `long_runs`: a trajectory opens at the cost of its first frame, however long it is. The gate counts what the
server reads from its files (the calls and the bytes, `reads.py`), not seconds: a run of
30,000 frames against the same system's of 300, in one file and in twenty.

What was read then comes with the frames: each answer of /api/frames gives their times, the file's to the last digit,
and the view writes under each frame its own time, also while other frames are late. A file without times has none: the
view says the frame's number alone, never the number as a time."""
from __future__ import annotations

import re
import shutil
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive
from .made_trajectory import write_topology, write_trajectory
from .pieces import Say, written
from .reads import counted, watched

ATOMS = 40
SHORT, LONG, FILES = 300, 30_000, 20
MORE_CALLS, MORE_BYTES = 40, 64 * 1024  # what a long run may cost over a short one, the bytes for each file: a short
#                                         file may be smaller than the first read of its header
FILE_BYTES = 128 * 1024  # what opening may read of one file of a run: its header and a few numbers
LATE = 0.4  # seconds each answer of frames is held back while the page is watched

# Every label the bar shows, as it changes; then what a person does: steps, the slider to blocks not there yet, Play.
PAGE = """
const said = [];
const note = () => {
  const now = $("frame-label").textContent;
  if (shows("playback") && said.at(-1) !== now) said.push(now);
};
new MutationObserver(note).observe($("frame-label"), { childList: true, characterData: true, subtree: true });
await until("trajectory", () => /atoms|added/.test($("status").textContent) && shows("play"));
await sleep(300);
note();
const first = $("frame-label").textContent;
const at = (k) => until(`frame ${k}`, () => $("frame-label").textContent.startsWith(`frame ${k} /`));
$("step-forward").click();
await at(2);
for (const k of FRAMES) {
  $("frame").value = k;
  $("frame").dispatchEvent(new Event("input"));
  await at(k + 1);
}
$("play").click();
await sleep(900);
$("play").click();
await sleep(LATE * 1000 + 300);
seen({ first, said, last: $("frame-label").textContent });
"""


def check(gates) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    gates.bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-long-"))
    say = watched(Say(gates, folder))
    rng = np.random.default_rng(11)
    first = rng.uniform(-20, 20, (ATOMS, 3)).astype(np.float32)
    # Uneven, and few of them short in decimals: 0.1 as a float32 is 0.10000000149011612.
    times = np.cumsum(rng.integers(1, 60, LONG) * 0.1).astype(np.float32) + np.float32(7.3)

    def write(path: Path, start: int, stop: int, **more) -> None:
        path.parent.mkdir(exist_ok=True)
        write_trajectory(path, (first + np.float32(k % 50) * 0.1 for k in range(start, stop)), times[start:stop],
                         [80.0, 81.0, 82.0, 90.0, 90.0, 90.0], **more)

    try:
        write_topology(folder / "sys.parm7", [(f"C{k % 9}", 6, 12.01) for k in range(ATOMS)])
        write(folder / "short.nc", 0, SHORT)
        write(folder / "long.nc", 0, LONG)
        for name, frames in (("s", SHORT), ("l", LONG)):
            each = frames // FILES
            for k in range(FILES):
                write(folder / name / f"{name}un_md{k + 1}.x", k * each, (k + 1) * each)
        write(folder / "timeless.nc", 0, SHORT, clock="step")
        shutil.copy(ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb", folder)

        # 1. What opening reads, and what the scene says, whatever the length.
        with say.serving("serve", "--structure", "1L2Y.pdb") as (get, said):
            def opening(name: str, *files: str) -> tuple[int, int, bytes]:
                calls, size = counted(say)
                done = say.run("open", "sys.parm7", *files, "--name", name)
                if done.returncode:
                    fail(f"long_runs: `vitrall open` of {name}: {done.stderr[-500:]!r}")
                status, body = get(f"/api/scene/{name}")
                if status != 200:
                    fail(f"long_runs: the scene {name} answers {status}: {body[:300]!r}")
                after = counted(say)
                return after[0] - calls, after[1] - size, body

            opening("warm", "short.nc")  # what the server imports and keeps at the first one
            pieces = lambda name: [f"{name}/{name}un_md{k + 1}.x" for k in range(FILES)]  # noqa: E731
            topology = (folder / "sys.parm7").stat().st_size
            for what, few, many, files in (("one file", ["short.nc"], ["long.nc"], 1),
                                           (f"{FILES} files", pieces("s"), pieces("l"), FILES)):
                short, long = opening(f"short{files}", *few), opening(f"long{files}", *many)
                print(f"long_runs: {what}: {SHORT} frames, {short[0]} reads, {short[1]:,} bytes, a scene of "
                      f"{len(short[2]):,}; {LONG:,} frames, {long[0]} reads, {long[1]:,} bytes, a scene of "
                      f"{len(long[2]):,}", flush=True)
                if long[0] - short[0] > MORE_CALLS or long[1] - short[1] > MORE_BYTES * files:
                    fail(f"long_runs: {what}: opening {LONG:,} frames takes {long[0]} reads and {long[1]:,} bytes, "
                         f"{SHORT} frames {short[0]} and {short[1]:,}: it reads something of each frame")
                if abs(len(long[2]) - len(short[2])) > 64:
                    fail(f"long_runs: {what}: the scene of {LONG:,} frames has {len(long[2]):,} bytes, that of {SHORT} "
                         f"{len(short[2]):,}: it says something of each frame")
                if long[1] > files * FILE_BYTES + 2 * topology + 64 * 1024:
                    fail(f"long_runs: {what}: {long[1]:,} bytes read, more than {FILE_BYTES:,} a file")

            # 2. The times come with their frames, to the last digit.
            from vitrall import scene
            for name in (f"long{1}", f"long{FILES}"):
                info = scene.decode(get(f"/api/scene/{name}")[1])[0].get("trajectory")
                if info != {"frames": LONG, "time": float(times[0])}:
                    fail(f"long_runs: the scene of {name} says {str(info)[:300]}")
                for start, count in ((0, 1), (0, 64), (1470, 64), (14_990, 33), (LONG - 5, 64), (LONG - 1, 1)):
                    status, _ = get(f"/api/frames/{name}?start={start}&count={count}")
                    want = times[start:start + count]
                    if status != 200 or say.frames != (str(len(want)), written(want)):
                        fail(f"long_runs: {name}: frames {start}..{start + count - 1}: {status}, times "
                             f"{str(say.frames)[:200]}, not {written(want)[:200]}")
            opening("timeless", "timeless.nc")
            info = scene.decode(get("/api/scene/timeless")[1])[0].get("trajectory")
            get("/api/frames/timeless?start=0&count=3")
            if info != {"frames": SHORT, "time": None} or say.frames != ("3", None):
                fail(f"long_runs: a file without times: the scene says {info}, the frames {say.frames}")

        # 3. The page: each frame under its own time, alone or beside a structure; no time where the file has none.
        for words, name, clock in ((["sys.parm7", "short.nc"], "a trajectory", True),
                                   (["1L2Y.pdb", "sys.parm7", "short.nc"], "one beside a structure", True),
                                   (["sys.parm7", "timeless.nc"], "one without times", False)):
            with say.serving(*words) as (get, _):
                got = drive(gates, say.at, f"const FRAMES = [250, 70, {SHORT - 1}, 130], LATE = {LATE};\n" + PAGE,
                            late={f"/api/frames/{stem}": LATE for stem in ("short", "timeless")})
            ps = [f" · {float(t):.1f} ps" if clock else "" for t in times[:SHORT]]
            want = [f"frame {k + 1} / {SHORT}{ps[k]}" for k in range(SHORT)]
            if got["first"] != want[0]:
                fail(f"long_runs: {name}: opened, the label says {got['first']!r}, not {want[0]!r}")
            for label in got["said"]:
                k = int(m[1]) - 1 if (m := re.match(r"frame (\d+) / ", label)) else -1
                if not 0 <= k < SHORT or label != want[k]:
                    fail(f"long_runs: {name}: the label says {label!r}, not "
                         f"{want[k] if 0 <= k < SHORT else 'a frame'!r}")
            if len(got["said"]) < 7:
                fail(f"long_runs: {name}: the label changed {len(got['said'])} times: {got['said']}")
            print(f"long_runs: {name}: {len(got['said'])} labels, each its frame's: {', '.join(got['said'][:3])}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
