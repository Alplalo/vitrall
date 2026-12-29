"""The gate `cells`: each frame's cell comes with the frame, as its time does, and a block of frames is one read of the
disk. The gate counts what the server reads for an answer of /api/frames (the calls and the bytes,
`reads.py`): 64 frames cost the calls one does, and never twice the bytes they give, also in a file that
holds velocities and forces. The cells of an answer are the file's to the last digit, within a file and across pieces;
a trajectory without a cell has none.

In the page `box on` answers at once with the cell of the frame shown, and follows it frame by frame, while the view
asks the server for frames and nothing else. The label beside the slider is never cut, also with times of eleven
digits."""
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

ATOMS, FRAMES, FILES = 2000, 600, 6
MORE_CALLS = 8  # what 64 frames may cost over one: how a read falls on the buffers
MARGIN = 64 * 1024
WINDOWS = ((0, 1), (0, 64), (70, 64), (99, 2), (333, 7), (FRAMES - 5, 64), (FRAMES - 1, 1))
LATE = 0.3

# What a person does: `box on`, then other frames, near and far, each asked for its box at once; then Play. `box` is
# asked in the same turn as the label is read: both are of the frame shown.
PAGE = """
const log = $("console-log"), input = $("console-input");
const type = (line) => {
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return log.lastElementChild ? log.lastElementChild.textContent : "";
};
const look = () => [$("frame-label").textContent, type("box")];
await until("trajectory", () => /atoms|added/.test($("status").textContent) && shows("play"));
await sleep(300);
const on = type("box on");
const seenAt = [look()];
for (const k of FRAMES) {
  $("frame").value = k;
  $("frame").dispatchEvent(new Event("input"));
  seenAt.push(look());
  await until(`frame ${k + 1}`, () => $("frame-label").textContent.startsWith(`frame ${k + 1} /`));
  seenAt.push(look());
}
$("play").click();
for (let n = 0; n < 12; n++) { await sleep(70); seenAt.push(look()); }
$("play").click();
const asked = performance.getEntriesByType("resource").map((e) => new URL(e.name).pathname)
  .filter((p) => p.startsWith("/api/"));
seen({ on, seenAt, asked });
"""


# A run whose times grow long: each label seen whole, the room made for it kept.
LONG_PAGE = """
await until("trajectory", () => /atoms|added/.test($("status").textContent) && shows("play"));
const label = $("frame-label"), looks = [];
for (const k of FRAMES) {
  $("frame").value = k;
  $("frame").dispatchEvent(new Event("input"));
  await until(`frame ${k + 1}`, () => label.textContent.startsWith(`frame ${k + 1} /`));
  await sleep(60);
  looks.push([label.textContent, label.clientWidth, label.scrollWidth, label.getBoundingClientRect().width]);
}
seen(looks);
"""


def check(gates) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    gates.bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-cells-"))
    say = watched(Say(gates, folder))
    rng = np.random.default_rng(5)
    first = rng.uniform(-30, 30, (ATOMS, 3)).astype(np.float32)
    times = np.arange(FRAMES, dtype=np.float32) * 10
    # A triclinic cell that breathes, none of its numbers short in decimals.
    cells = np.column_stack([80 + rng.random((FRAMES, 3)) * 9, 70 + rng.random((FRAMES, 3)) * 40])

    def write(name: str, start: int = 0, stop: int = FRAMES, box=cells, **more) -> None:
        write_trajectory(folder / name, (first + np.float32(k % 50) * 0.1 for k in range(start, stop)),
                         times[start:stop], None if box is None else box[start:stop], **more)

    try:
        write_topology(folder / "sys.parm7", [(f"C{k % 9}", 6, 12.01) for k in range(ATOMS)])
        write("one.nc")
        write("bare.nc", box=None)
        write("full.nc", more=("velocities", "forces"))
        each = FRAMES // FILES
        for k in range(FILES):
            write(f"run_md{k + 1}.x", k * each, (k + 1) * each)
        shutil.copy(ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb", folder)
        with say.serving("serve", "--structure", "1L2Y.pdb") as (get, _):
            runs = {"one": ["one.nc"], "bare": ["bare.nc"], "full": ["full.nc"],
                    "pieces": [f"run_md{k + 1}.x" for k in range(FILES)]}
            for name, files in runs.items():
                done = say.run("open", "sys.parm7", *files, "--name", name)
                if done.returncode:
                    fail(f"cells: `vitrall open` of {name}: {done.stderr[-500:]!r}")
                get(f"/api/scene/{name}")

                def frames(start: int, count: int) -> tuple[int, int, bytes]:
                    calls, size = counted(say)
                    status, body = get(f"/api/frames/{name}?start={start}&count={count}")
                    after = counted(say)
                    if status != 200:
                        fail(f"cells: {name}: frames {start}..{start + count - 1} answer {status}: {body[:300]!r}")
                    return after[0] - calls, after[1] - size, body

                # 1. The cells, the times and the positions of every window.
                for start, count in WINDOWS:
                    body = frames(start, count)[2]
                    stop = min(start + count, FRAMES)
                    want = None if name == "bare" else written(cells[start:stop].ravel())
                    if say.cells != want:
                        fail(f"cells: {name}: frames {start}..{stop - 1}: X-Vitrall-Cells {str(say.cells)[:160]}, "
                             f"not {str(want)[:160]}")
                    if say.frames != (str(stop - start), written(times[start:stop])):
                        fail(f"cells: {name}: frames {start}..{stop - 1}: {str(say.frames)[:200]}")
                    moved = np.stack([first + np.float32(k % 50) * np.float32(0.1) for k in range(start, stop)])
                    if np.abs(np.frombuffer(body, "<f4").reshape(moved.shape) - moved).max() > 1e-4:
                        fail(f"cells: {name}: frames {start}..{stop - 1}: the positions are not the file's")

                # 2. What a block costs.
                one, block = frames(10, 1), frames(10, 64)
                print(f"cells: {name}: 1 frame, {one[0]} reads, {one[1]:,} bytes for {len(one[2]):,}; 64 frames, "
                      f"{block[0]} reads, {block[1]:,} bytes for {len(block[2]):,}", flush=True)
                if name != "full" and block[0] - one[0] > MORE_CALLS:
                    fail(f"cells: {name}: 64 frames take {block[0]} reads, one takes {one[0]}: not one read a block")
                for got in (one, block):
                    if got[1] > 2 * len(got[2]) + MARGIN:
                        fail(f"cells: {name}: {got[1]:,} bytes read to give {len(got[2]):,}")
            if get("/api/boxes/one")[0] != 404:
                fail("cells: /api/boxes still answers: every cell of a run read at once")

        # 3. The page: the box is the frame shown's, at once, and nothing else is asked of the server for it.
        lengths = [f"box · on · {a:.1f} × {b:.1f} × {c:.1f} Å" for a, b, c in cells[:, :3]]
        for words, name in ((["sys.parm7", "one.nc"], "a trajectory"),
                            (["1L2Y.pdb", "sys.parm7", "one.nc"], "one beside a structure")):
            with say.serving(*words) as (get, _):
                got = drive(gates, say.at, f"const FRAMES = [1, 450, 75, {FRAMES - 1}, 200];\n" + PAGE,
                            late={"/api/frames/one": LATE})
            if lengths[0] not in got["on"]:
                fail(f"cells: {name}: `box on` says {got['on']!r}, not {lengths[0]!r}")
            for label, box in got["seenAt"]:
                m = re.match(r"frame (\d+) / ", label)
                if not m or lengths[int(m[1]) - 1] not in box:
                    fail(f"cells: {name}: at {label!r} the box is {box!r}, not {lengths[int(m[1]) - 1] if m else ''!r}")
            shown = {label for label, _ in got["seenAt"]}
            if len(shown) < 8:
                fail(f"cells: {name}: only {len(shown)} frames were shown")
            if more := [p for p in got["asked"] if "box" in p or "cell" in p]:
                fail(f"cells: {name}: the view asks the server for {more}")
            print(f"cells: {name}: the box of {len(shown)} frames, each its own")

        # 4. The label is never cut, however long the times: its room grows with it, and does not go again.
        write_trajectory(folder / "ages.nc", (first for _ in range(300)), np.linspace(0, 1e10, 300), cells[0])
        with say.serving("sys.parm7", "ages.nc") as (get, _):
            looks = drive(gates, say.at, "const FRAMES = [1, 60, 299, 1];\n" + LONG_PAGE)
        for text, inside, needed, _ in looks:
            if needed > inside:
                fail(f"cells: the label {text!r} is cut: {needed} px of text in {inside}")
        if looks[-1][3] < looks[-2][3] - 0.5:
            fail(f"cells: the label's room goes from {looks[-2][3]} to {looks[-1][3]} px: the slider beside it moves")
        print(f"cells: {looks[2][0]!r} is seen whole, in {looks[2][1]} px; {looks[0][0]!r} before it in {looks[0][1]}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
