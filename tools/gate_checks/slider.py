"""The gate `slider`: the slider of a trajectory over a slow network, as a person drags it. The gate slows the answers with
frames down (RATE bytes a second, all together) and keeps what is asked and how much of it is sent; the trajectory is the
one of `playback`, its atom telling the frame in the pixels, with a frame as heavy as one of a real system.

Dragged, the slider shows on its way the frames that come in time, in the order it passes them; let go, the frame it is
let go at is there in little more than one frame weighs, however many were passed. It stays where it is held. Each is asked for on its own, one at a
time; over a network where one takes long, what is overtaken is let go. Staying in a block brings the whole of it,
so the frames beside come at once and Play goes on without waiting for each; leaving it stops it, but not one Play waits
for. Each frame is drawn where the file has it, under its own time and with its own box. Nothing is said to have failed,
and nothing is asked for twice once it is there."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import fail
from .driven_page import Slow, drive
from .playback import FRAMES, LOOK, look, make

MORE = 20_000  # atoms: 240 kB a frame
RATE = 5e6  # bytes a second: a frame in 0.05 s, a block of 64 in 3 s
CRAWLING = 0.5e6  # and a network where a frame takes 0.5 s
LATE = 0.03  # s, for a question to go and its answer to come
BLOCK = 64
SOON = 0.6  # s from the slider's last move to its frame drawn, on a busy machine
DRAG = [*range(3, 148, 5), 100]  # let go in the second block
FAR = 140  # then to the third, the second still on its way
NEAR = [149, 128, 133]  # in the block that came while it stayed there
CRAWL = range(5, 45)  # slowly, inside the first block
AGAIN = 101  # back to the second, and Play at once
PLAYED = 15
ON_ITS_WAY = {"drag": 4, "crawl": 6}  # frames seen, at least, while the slider moves

OPEN = """
const label = () => $("frame-label").textContent;
const input = $("console-input"), log = $("console-log");
const type = (line) => { input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return log.lastElementChild?.textContent ?? ""; };
const go = (k) => { $("frame").value = k; $("frame").dispatchEvent(new Event("input")); return performance.now(); };
const there = (k) => until(`frame ${k + 1}`, () => label().startsWith(`frame ${k + 1} /`), 12);
const seeks = [], boxes = [];
const seek = async (k) => { seeks.push([k, go(k)]); await there(k); boxes.push([k, type("box on")]); type("box off"); };
await until("trajectory", () => /atoms/.test($("status").textContent) && shows("play"));
$("color").value = "element"; $("color").dispatchEvent(new Event("change"));
$("representation-spacefill").click();
await until("refined view", () => $("fps").textContent === "refined");
const status = $("status").textContent;
const moves = {}, jumps = [];
const move = async (name, frames, pause) => {
  moves[name] = [performance.now()];
  for (const k of frames.slice(0, -1)) {
    go(k);
    await sleep(pause);
    if ($("frame").value !== String(k)) jumps.push([k, $("frame").value]);
  }
  moves[name].push(performance.now());
  await seek(frames.at(-1));
};
"""

HEAVY = OPEN + """
await move("heavy", DRAG, 40);
seen({ seeks, drawings, moves, jumps, status: [status, $("status").textContent] });
"""

PAGE = OPEN + """
await move("drag", DRAG, 20);
await sleep(500);
await seek(FAR);
await sleep(1800);
for (const k of NEAR) await seek(k);
await move("crawl", CRAWL, 50);
await sleep(3300);
await seek(2);
await seek(AGAIN);
const from = drawings.length;
$("speed").value = "30";
$("speed").dispatchEvent(new Event("change"));
$("play").click();
await until("Play", () => new Set(drawings.slice(from).map((d) => d[1])).size > PLAYED, 12);
$("play").click();
seen({ seeks, boxes, drawings, from, moves, jumps, status: [status, $("status").textContent],
  log: Array.from(log.children, (line) => line.textContent) });
"""


def box(k: int) -> list[float]:
    return [80 + k / 10, 81.0, 82.0, 90.0, 90.0, 90.0]


def waited(name: str, got: dict, soon: float) -> tuple[list, dict]:
    """The frames drawn, each where the file has it, and how long each one sought took (s), none more than `soon`."""
    shown = [(at, look(name, said, found)) for at, said, found in got["drawings"]]
    waits = {k: (next(at for at, drawn in shown if at >= asked and drawn == k) - asked) / 1000 for k, asked in got["seeks"]}
    for k, wait in waits.items():
        if wait > soon:
            fail(f"{name}: frame {k + 1} is drawn {wait:.2f} s after the slider stops there, more than {soon:.2f}")
    if got["jumps"]:
        fail(f"{name}: held at frame {got['jumps'][0][0] + 1}, the slider jumps to {int(got['jumps'][0][1]) + 1}, "
             f"{len(got['jumps'])} times")
    if got["status"][0] != got["status"][1]:
        fail(f"{name}: the status line goes from {got['status'][0]!r} to {got['status'][1]!r}")
    return shown, waits


def seen_between(shown: list, since: float, until: float) -> list[int]:
    """The frames drawn in that time, once each; the first of them may be the one there already."""
    on = [k for at, k in shown if since < at < until]
    on = [k for i, k in enumerate(on) if i == 0 or on[i - 1] != k]
    before = [k for at, k in shown if at <= since]
    return on[1:] if on and before and on[0] == before[-1] else on


def ordered(shown: list[int], passed: list[int]) -> bool:
    """Whether the frames shown are some of those passed, in their order."""
    left = iter(passed)
    return all(k in left for k in shown)


def check_heavy(got: dict, slow: Slow) -> None:
    """Where one frame takes long, the one overtaken is let go, and nothing of a whole block is waited for."""
    weigh = MORE * 12 / CRAWLING + LATE
    _, waits = waited("slider, a slower network", got, weigh + SOON)
    if (cut := sum(not e["whole"] for e in slow.asked)) < 3:
        fail(f"slider: where a frame takes {weigh:.2f} s, only {cut} of the {len(slow.asked)} asked for were let go")
    print(f"slider: where a frame takes {weigh:.2f} s, the last is there in {waits[DRAG[-1]]:.2f}; {cut} let go", flush=True)


def check(gates) -> None:
    import numpy as np

    folder = Path(tempfile.mkdtemp(prefix="vitrall-slider-"))
    slow, heavy = (Slow("/api/frames/grid", rate) for rate in (RATE, CRAWLING))
    try:
        top, path = make(folder, MORE, np.array([box(k) for k in range(FRAMES)]))
        server = gates.Server("--trajectory", f"grid={top},{path}")
        try:
            given = {"DRAG": DRAG, "FAR": FAR, "NEAR": NEAR, "CRAWL": list(CRAWL), "AGAIN": AGAIN, "PLAYED": PLAYED}
            script = "".join(f"const {name} = {json.dumps(value)};\n" for name, value in given.items())
            with ThreadPoolExecutor(1) as pool:
                other = pool.submit(drive, gates, server, script + LOOK + HEAVY, {slow.path: LATE}, seconds=50, slow=heavy)
                got = drive(gates, server, script + LOOK + PAGE, late={slow.path: LATE}, seconds=75, slow=slow)
                dragged = other.result()
        finally:
            server.close()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    check_heavy(dragged, heavy)
    shown, waits = waited("slider", got, SOON)
    for name, passed in (("drag", DRAG), ("crawl", list(CRAWL))):
        on = seen_between(shown, *got["moves"][name])
        if len(on) < ON_ITS_WAY[name] or not ordered(on, passed):
            fail(f"slider: while it moves over the frames {passed[0] + 1}..{passed[-2] + 1} the view shows {[k + 1 for k in on]}")
        print(f"slider: {len(on)} frames shown while it moves over {len(passed)}", flush=True)
    for k, said in got["boxes"]:
        if not re.search(rf"\b{box(k)[0]:.1f} × 81\.0 × 82\.0", said):
            fail(f"slider: at frame {k + 1} the box is {said!r}, not {box(k)[:3]}")
    if any(re.search("fail|error|abort|let go", line) for line in got["log"]):
        fail(f"slider: something is said to have failed: {got['log'][-5:]}")
    # What went over the network.
    asked = [(int(q["start"][0]), int(q["count"][0]), e) for e in slow.asked for q in [urllib.parse.parse_qs(e["query"])]]
    alone = [(start, e) for start, count, e in asked if count == 1]
    first = {b: [e for start, count, e in asked if count > 1 and start == b * BLOCK] for b in range(3)}
    print("slider: " + ", ".join(f"frame {k + 1} in {s:.2f} s" for k, s in waits.items()), flush=True)
    print(f"slider: {len(alone)} frames asked for on their own, {sum(e['whole'] for _, e in alone)} of them sent whole; the blocks "
          + ", ".join(f"{b + 1}: " + " ".join("whole" if e["whole"] else f"cut at {e['sent'] / 1e6:.1f} MB" for e in es)
                      for b, es in first.items()), flush=True)
    if len(alone) > 0.7 * (len(DRAG) + len(CRAWL)):
        fail(f"slider: {len(alone)} frames asked for on their own: not one at a time")
    for b, es in first.items():
        if [e["whole"] for e in es if e["whole"]] != [True]:
            fail(f"slider: block {b + 1} comes whole {sum(e['whole'] for e in es)} times, not once")
    if not any(not e["whole"] and e["sent"] < 0.8 * BLOCK * MORE * 12 for e in first[1]):
        fail("slider: a block left before it came was sent all the same")
    for b, es in first.items():
        came = next(e["end"] for e in es if e["whole"])
        if late := [start + 1 for start, count, e in asked if start // BLOCK == b and e["at"] > came + 0.3]:
            fail(f"slider: frames {late} were asked for again, their block there")
    played = [k for i, (_, k) in enumerate(shown[got["from"]:]) if i == 0 or shown[got["from"] + i - 1][1] != k]
    if played != list(range(AGAIN, AGAIN + len(played))) or len(played) <= PLAYED:
        fail(f"slider: played from frame {AGAIN + 1}, it showed {[k + 1 for k in played]}")
