"""The gate `playback`: Play as a person sees it. A script of the gate's inside the page looks at every drawing of the
view: the frame its label says and, in the pixels, where a red atom stands, which tells the frame on its own (the gate
makes the trajectory: the atom visits the cells of a grid, one a frame, at uneven times). Nothing is asked of the
view's code, and its own counts are not believed.

While it plays, the frames follow one another by one, and frame 0 follows the last; each is drawn where the file has
it, under its own number and time; and each stays on for the time the speed menu says. Paused, it stays; played again,
it goes on from there. The first time it plays, the server answers late: the view waits for the frames, and leaves out
none. Leaving out frames to keep the pace would fail this gate: that is a decision to take, and to write here, not a
side effect."""
from __future__ import annotations

import json
import re
import shutil
import statistics
import tempfile
from pathlib import Path

from .common import fail
from .driven_page import drive
from .made_trajectory import write_topology, write_trajectory

COLUMNS, ROWS, CELL = 15, 10, 4.0  # the grid, Å from a cell to the next
FRAMES = COLUMNS * ROWS  # more than two of the server's blocks of 64
TIMES = [2.5 + 3 * k + 0.5 * (k * k % 7) for k in range(FRAMES)]  # ps: never the frame's number, never even
CORNERS = [0, COLUMNS - 1, FRAMES - COLUMNS, FRAMES - 1]  # frames whose cells are the grid's corners
# Atoms that never move, each of a colour of its own: where they are drawn says where each cell is.
MARKS = {"blue": ("N", 7, 14.01, (-CELL, -CELL)), "yellow": ("S", 16, 32.06, (COLUMNS * CELL, -CELL)),
         "green": ("CL", 17, 35.45, (-CELL, ROWS * CELL))}
LATE = 0.8  # s, each answer with frames: the first block, asked for as Play is pressed, is not there in time
# Frames per second, frames to see; each time from where it was paused, the first from frame 0, none of its frames in
# the view yet. Together, more than once round: every frame after the one before it.
RUNS = ((30, 118), (10, 45), (30, 30))
LONG, HICCUPS = 1.7, 0.06  # a frame on for so many medians is a long one; the share of them a busy machine explains

LOOK = """
const drawings = [];
const small = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
/** What the view has just drawn: when, what the label says, and, in the pixels, the centre and size of each
 * colour, in widths of the view. */
onDrawing((at) => {
  const view = $("view"), w = Math.round(view.width / 3), h = Math.round(view.height / 3);
  if (small.canvas.width !== w || small.canvas.height !== h) Object.assign(small.canvas, { width: w, height: h });
  small.drawImage(view, 0, 0, w, h);
  const { data } = small.getImageData(0, 0, w, h);
  const found = { red: [0, 0, 0], yellow: [0, 0, 0], green: [0, 0, 0], blue: [0, 0, 0] };
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const spot = r > g + 70 && r > b + 70 ? found.red : r > b + 70 && g > b + 70 ? found.yellow
      : g > r + 50 && g > b + 50 ? found.green : b > r + 50 && b > g + 30 ? found.blue : null;
    if (spot) { spot[0] += (i / 4) % w; spot[1] += Math.floor(i / 4 / w); spot[2]++; }
  }
  for (const spot of Object.values(found)) if (spot[2]) { spot[0] /= spot[2] * w; spot[1] /= spot[2] * w; }
  drawings.push([at, $("frame-label").textContent, found]);
});
"""

PAGE = """
const settled = () => until("refined view", () => $("fps").textContent === "refined");
const seek = async (k) => {
  $("frame").value = k;
  $("frame").dispatchEvent(new Event("input"));
  await until(`frame ${k + 1}`, () => $("frame-label").textContent.startsWith(`frame ${k + 1} /`));
  await settled();
  return drawings.at(-1);
};
const shownFrames = (from) => { // how many times the label changed since that drawing
  let changes = 0;
  for (let i = from + 1; i < drawings.length; i++) if (drawings[i][1] !== drawings[i - 1][1]) changes++;
  return changes;
};
await until("trajectory", () => /atoms/.test($("status").textContent) && shows("play"));
$("color").value = "element"; $("color").dispatchEvent(new Event("change"));
$("representation-spacefill").click();
await settled();
const runs = [], corners = [];
for (const [fps, frames] of RUNS) {
  $("speed").value = String(fps);
  $("speed").dispatchEvent(new Event("change"));
  const from = drawings.length - 1, limit = performance.now() + 4000 * frames / fps + 5000;
  $("play").click();
  const pressed = $("play").textContent;
  while (shownFrames(from) < frames && performance.now() < limit) await sleep(20);
  $("play").click();
  const paused = drawings.length, label = $("frame-label").textContent;
  await sleep(700);
  runs.push({ fps, frames, pressed, released: $("play").textContent, drawings: drawings.slice(from, paused),
    after: drawings.slice(paused), label, later: $("frame-label").textContent });
}
for (const k of CORNERS) corners.push(await seek(k));
seen({ options: Array.from($("speed").options, (o) => o.value), corners, runs });
"""


def cell(k: int) -> tuple[float, float]:
    return (k % COLUMNS * CELL, k // COLUMNS * CELL)


def make(folder: Path, more: int = 0, box=None) -> tuple[Path, Path]:
    """The topology and the trajectory: the marks, and the oxygen that moves; `more` atoms lie on the first mark, and give
    a frame its weight."""
    import numpy as np

    top, path = folder / "grid.parm7", folder / "grid.nc"
    # The chlorine, the last mark, is in one residue with the oxygen: alone it is an ion, and the view frames no ions.
    n = len(MARKS)
    write_topology(top, [mark[:3] for mark in MARKS.values()] + [("O", 8, 16.0)] + [MARKS["blue"][:3]] * more,
                   starts=[*range(1, n + 1), *range(n + 2, n + 2 + more)])
    still = [mark[3] for mark in MARKS.values()]
    rest = np.tile(np.array([*still[0], 0], dtype=np.float32), (more, 1))
    write_trajectory(path, (np.vstack([np.array([(*at, 0.0) for at in (*still, cell(k))], dtype=np.float32), rest])
                            for k in range(FRAMES)), TIMES, box)
    return top, path


def frame_drawn(found: dict) -> int | None:
    """The frame whose cell the red atom stands on, from where the marks are in the same drawing; None if on none."""
    import numpy as np

    if any(spot[2] < 4 for spot in found.values()):
        return None
    at = np.array([[*mark[3], 1] for mark in MARKS.values()], dtype=float)
    place = np.linalg.solve(at, np.array([found[colour][:2] for colour in MARKS]))  # Å -> widths of the view
    x, y = np.linalg.solve(place[:2].T, np.array(found["red"][:2]) - place[2]) / CELL
    column, row = round(x), round(y)
    if max(abs(x - column), abs(y - row)) > 0.3 or not (0 <= column < COLUMNS and 0 <= row < ROWS):
        return None
    return row * COLUMNS + column


def label(k: int) -> str:
    return f"frame {k + 1} / {FRAMES} · {TIMES[k]:.1f} ps"


def look(name: str, said: str, found: dict) -> int:
    """The frame of a drawing, by its label; the gate fails unless the picture is of the same."""
    number = re.match(r"frame (\d+) / ", said)
    k = int(number[1]) - 1 if number else -1
    if not 0 <= k < FRAMES or said != label(k):
        fail(f"{name}: the label says {said!r}" + (f"; expected {label(k)!r}" if 0 <= k < FRAMES else ""))
    if (drawn := frame_drawn(found)) != k:
        fail(f"{name}: under {said!r} the view draws " + (f"frame {drawn + 1}" if drawn is not None else f"none: {found}"))
    return k


def judge(run: dict, start: int) -> tuple[int, float]:
    """One time of Play, from `start`: the frame it was paused at and how long a frame stayed on (ms, the median)."""
    fps, name = run["fps"], f"playback at {run['fps']} fps"
    if [run["pressed"], run["released"]] != ["Pause", "Play"]:
        fail(f"{name}: the button says {run['pressed']!r} while it plays and {run['released']!r} once paused")
    shown: list[int] = []
    since: list[float] = []
    for at, said, found in run["drawings"]:
        if not shown or shown[-1] != look(name, said, found):
            shown.append(look(name, said, found))
            since.append(at)
    due = [(start + i) % FRAMES for i in range(len(shown))]
    if shown != due:
        i = next(i for i, (a, b) in enumerate(zip(shown, due)) if a != b)
        fail(f"{name}: after frames {[k + 1 for k in shown[max(0, i - 3):i]]} it shows {shown[i] + 1}, "
             f"not {due[i] + 1}")
    if len(shown) <= run["frames"]:
        fail(f"{name}: {len(shown) - 1} frames followed frame {start + 1}, expected {run['frames']}")
    # The first frame's wait counts from the click, which the drawings do not tell.
    stays = [b - a for a, b in zip(since[1:], since[2:])]
    median = statistics.median(stays)
    long = sum(stay > LONG * median for stay in stays)
    print(f"{name}: frames {start + 1}..{shown[-1] + 1}, {len(shown) - 1} shown one by one; each on for {median:.1f} ms "
          f"(median), {max(stays):.1f} at most, {long} of them long; {1000 / fps:.1f} due", flush=True)
    if long > HICCUPS * len(stays):
        fail(f"{name}: {long} of {len(stays)} frames stay on for more than {LONG} times the others: shown again?")
    if median < 700 / fps:
        fail(f"{name}: a frame stays on for {median:.1f} ms (median), {1000 / fps:.1f} due")
    if run["later"] != run["label"] or any(d[1] != run["label"] for d in run["after"]):
        fail(f"{name}: paused at {run['label']!r}, it went on to {run['later']!r}")
    if run["label"] != label(shown[-1]):
        fail(f"{name}: paused at {run['label']!r}, with {label(shown[-1])!r} the last drawn")
    return shown[-1], median


def check(gates) -> None:
    folder = Path(tempfile.mkdtemp(prefix="vitrall-gate-"))
    try:
        top, path = make(folder)
        server = gates.Server("--trajectory", f"grid={top},{path}")
        try:
            page = f"const CORNERS = {CORNERS}, RUNS = {json.dumps(RUNS)};\n"
            got = drive(gates, server, page + LOOK + PAGE, late={"/api/frames/grid": LATE}, seconds=150)
        finally:
            server.close()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    if missing := [str(fps) for fps, _ in RUNS if str(fps) not in got["options"]]:
        fail(f"playback: the speed menu has {got['options']}, without {missing}")
    at, stay = 0, {}
    for run in got["runs"]:
        at, stay[run["fps"]] = judge(run, at)
    for k, (_, said, found) in zip(CORNERS, got["corners"], strict=True):
        if look("playback: the slider", said, found) != k:
            fail(f"playback: the slider asked for frame {k + 1}, and the view shows {said!r}")
    # Any machine draws these four atoms ten times a second; thirty is asked only to be quicker than ten.
    if stay[10] > 150 or stay[30] > 0.8 * stay[10]:
        fail(f"playback: a frame stays on for {stay[10]:.1f} ms at 10 fps and {stay[30]:.1f} at 30: the speed is not "
             "the menu's")
