"""The gate `steps [FCHK...]`: an optimization is seen frame by frame, its orbitals at their own geometry alone.

A Gaussian checkpoint keeps the geometries an optimization went through, the last the orbitals' own. The scene names
their energies and /api/frames gives their positions, the file's, as a trajectory's; also of a scan's points, one after
another. A single point has neither; nor a file whose last geometry is not the orbitals'.

In the page the optimization opens at its last frame with its orbital, `frame N` and Play show the others with their
energy, and no picture ever drawn has an orbital over another geometry than its own. Back at the last frame the orbital
is there again, the one chosen meanwhile, also in a figure asked for at once. The orbital's menu is the first thing in
the panel."""
from __future__ import annotations

import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .fchk import values_of
from .pieces import Say

WATER = ROOT / "tests" / "data" / "water_631gd.fchk"
BOHR = 0.529177210903
SCALES = (1.5, 1.35, 1.2, 1.1, 1.0)  # of each geometry made here over water's own, the last
ENERGIES = (-75.81234, -75.90001, -75.98765, -76.00012, -76.01051)

# Every picture drawn, with the frame the label names then and how much of it is a lobe's blue (HOMO-1 has it behind).
PAGE = """
const label = $("frame-label"), pictures = [], small = document.createElement("canvas");
small.width = 160; small.height = 120;
const pen = small.getContext("2d", { willReadFrequently: true });
const blue = () => {
  pen.fillStyle = "white";
  pen.fillRect(0, 0, 160, 120);
  pen.drawImage($("view"), 0, 0, 160, 120);
  const p = pen.getImageData(0, 0, 160, 120).data;
  let n = 0;
  for (let i = 0; i < p.length; i += 4) if (p[i + 2] - p[i] > 60) n++;
  return n / (p.length / 4);
};
onDrawing(() => pictures.push([label.textContent, blue()]));
const last = () => pictures[pictures.length - 1] ?? ["", 0];
const type = (line) => {
  const input = $("console-input"), log = $("console-log");
  input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  return log.lastElementChild ? log.lastElementChild.textContent : "";
};
await until("optimization", () => /atoms/.test($("status").textContent) && shows("play"));
await until("lobes", () => last()[1] > 0.01);
const menu = $("orbital").getBoundingClientRect(), panel = $("inspector-item").getBoundingClientRect();
const above = [...$("inspector-item").querySelectorAll("section")].filter((box) => box.getClientRects().length > 0)
  .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0].id;
const reached = above === "orbital-panel" && menu.height > 0 && menu.top >= panel.top && menu.bottom <= panel.bottom;
const opened = label.textContent, sliderAt = $("frame").value, said = [];
for (const k of [2, 4, 1]) {
  type(`frame ${k}`);
  await until(`frame ${k}`, () => last()[0].startsWith(`frame ${k} /`));
}
said.push(type("orbital homo-2"), type("align all"));
await sleep(400);
type("frame 5");
await until("lobes again", () => last()[0].startsWith("frame 5 /") && last()[1] > 0.01);
said.push(type("orbital homo"));
await sleep(400);
type("frame 1");
await until("frame 1", () => last()[0].startsWith("frame 1 /"));
$("play").click();
await sleep(1800);
if ($("play").textContent === "Pause") $("play").click();
// An orbital asked for and the frame left in the same turn: its lobes come once the frame is another.
type("frame 5");
await until("frame 5", () => last()[0].startsWith("frame 5 /"));
type("orbital lumo"); type("frame 3");
await until("frame 3", () => last()[0].startsWith("frame 3 /"));
await sleep(700);
seen({ opened, sliderAt, above, reached, said, pictures, labels: [...new Set(pictures.map((p) => p[0]))] });
"""

SINGLE = """
await until("orbital", () => /atoms/.test($("status").textContent));
await sleep(500);
seen({ bar: shows("play") });
"""


def field(name: str, values, kind: str = "R") -> str:
    """A field as Gaussian writes it."""
    if isinstance(values, int):
        return f"{name:<40}   I     {values:12d}\n"
    per, form = (6, "{:12d}") if kind == "I" else (5, "{:16.8E}")
    rows = ["".join(form.format(v) for v in values[k:k + per]) + "\n" for k in range(0, len(values), per)]
    return f"{name:<40}   {kind}   N={len(values):12d}\n" + "".join(rows)


def optimization(points: list[tuple[list[float], list[float]]]) -> str:
    """Water's checkpoint with an optimization of these points: of each, its energies and its scales over water."""
    here = values_of(WATER, "Current cartesian coordinates")
    text = field("Optimization Num results per geometry", 2)
    for k, (energies, scales) in enumerate(points, 1):
        text += field(f"Opt point {k:7d} Results for each geome", [x for e in energies for x in (e, 0.0)])
        text += field(f"Opt point {k:7d} Geometries", [x * s for s in scales for x in here])
    text += field("Optimization Number of geometries", [len(e) for e, _ in points], "I")
    return WATER.read_text() + text


def check_served(get, name: str, energies, geometries) -> None:
    """The scene's energies and the frames' positions (given in bohr) are these; none for None."""
    import numpy as np
    status, body = get(f"/api/scene/{name}")
    if status != 200:
        fail(f"steps: {name}: the scene answers {status}: {body[:300]!r}")
    scene = json.loads(body)
    status, frames = get(f"/api/frames/{name}?start=0&count=64")
    if energies is None:
        if "steps" in scene or status != 404:
            fail(f"steps: {name}: it has steps, {str(scene.get('steps'))[:200]}, or frames ({status}), and is no "
                 "optimization that ends at its orbitals")
        return
    if scene.get("steps", {}).get("energies") != list(energies):
        fail(f"steps: {name}: the energies are {str(scene.get('steps'))[:300]}, not {list(energies)[:6]}…")
    if status != 200:
        fail(f"steps: {name}: its frames answer {status}: {frames[:300]!r}")
    for start in range(64, len(energies), 64):  # the most a request gives
        frames += get(f"/api/frames/{name}?start={start}&count=64")[1]
    got, want = np.frombuffer(frames, "<f4"), np.array(geometries).ravel() * BOHR
    if got.shape != want.shape or np.abs(got - want).max() > 1e-5:
        fail(f"steps: {name}: the frames' positions are not the file's ({got.size} numbers of {want.size})")
    if np.abs(got[-len(scene["atoms"]["positions"]):] - scene["atoms"]["positions"]).max() > 1e-5:
        fail(f"steps: {name}: the last frame is not the scene's geometry")
    n = len(energies)
    if get(f"/api/frames/{name}?start={n}&count=1")[0] != 400 or \
            get(f"/api/frames/{name}?start={n - 1}&count=1")[1] != frames[-len(frames) // n:]:
        fail(f"steps: {name}: a window at the end is not the last frame, or one past it is not refused")


def check_page(gates, say: Say) -> None:
    with say.serving("opt.fchk"):
        got = drive(gates, say.at, PAGE)
    n, names = len(SCALES), [f"frame {k + 1} / {len(SCALES)} · {e:.5f} Eh" for k, e in enumerate(ENERGIES)]
    if got["opened"] != names[-1] or got["sliderAt"] != str(n - 1):
        fail(f"steps: it opens at {got['opened']!r} (the slider at {got['sliderAt']}), not at {names[-1]!r}")
    if not got["reached"]:
        fail(f"steps: the orbital's menu is not at the top of the panel, in sight: {got['above']!r} is")
    if missing := [name for name in names if name not in got["labels"]]:
        fail(f"steps: frames never shown: {missing}; the labels were {got['labels']}")
    wrong = [p for p in got["pictures"] if p[0] != names[-1] and p[0] in names and p[1] > 0.002]
    if wrong:
        fail(f"steps: {len(wrong)} of {len(got['pictures'])} pictures have an orbital over another geometry: "
             f"{wrong[:3]}")
    if not ("HOMO-2" in got["said"][0] and "frame 5" in got["said"][0]):
        fail(f"steps: at frame 1 `orbital homo-2` says {got['said'][0]!r}, not that it is drawn at frame 5")
    if "align needs a trajectory" not in got["said"][1] or "frame" in got["said"][2]:
        fail(f"steps: `align all`, then `orbital homo` at the last frame, say {got['said'][1:]}")
    print(f"steps: {len(got['pictures'])} pictures, each with its orbital only at its own geometry")
    with say.serving("plain.fchk"):
        if drive(gates, say.at, SINGLE)["bar"]:
            fail("steps: a single point shows the playback bar")


def check(gates, *files: Path) -> None:
    import numpy as np

    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-steps-"))
    try:
        here = np.array(values_of(WATER, "Current cartesian coordinates"))
        made = {
            "opt": ([(ENERGIES, SCALES)], ENERGIES, SCALES),
            "scan": ([(ENERGIES[:2], SCALES[:2]), (ENERGIES[2:], SCALES[2:])], ENERGIES, SCALES),
            "one": ([(ENERGIES[-1:], SCALES[-1:])], None, None),
            "elsewhere": ([(ENERGIES[:4], SCALES[:4])], None, None),
        }
        for name, (points, _, _) in made.items():
            (folder / f"{name}.fchk").write_text(optimization(points))
        shutil.copy(WATER, folder / "plain.fchk")
        whole = optimization([(ENERGIES, SCALES)])
        (folder / "cut.fchk").write_text(re.sub(r"(Geometries.*N= *)45\n", r"\g<1>50\n", whole))
        gates.bundle()
        say = Say(gates, folder)
        with say.serving(*(f"{name}.fchk" for name in made), "plain.fchk", *map(str, files)) as (get, _):
            for name, (_, energies, scales) in made.items():
                check_served(get, name, energies, None if scales is None else [here * s for s in scales])
            check_served(get, "plain", None, None)
            done = say.run("open", "cut.fchk")
            if done.returncode == 0 or not re.search(r"cut\.fchk: Opt point +1 Geometries", done.stderr):
                fail(f"steps: `vitrall open` of a file whose geometries are cut: {done.returncode}, {done.stderr!r}")
            for path in files:
                points = sorted({int(p) for p in re.findall(r"^Opt point +(\d+) Geometries", path.read_text("latin-1"),
                                                            re.MULTILINE)})
                energies = [e for k in points for e in values_of(path, f"Opt point {k:7d} Results for each geome")[::2]]
                places = [x for k in points for x in values_of(path, f"Opt point {k:7d} Geometries")]
                check_served(get, path.stem, energies if len(energies) > 1 else None, places)
                print(f"steps: {path.name}: {len(energies)} geometries" + ("" if len(energies) > 1 else ": no frames"))
        print("steps: the energies and positions served are the files', and a single point has none")
        check_page(gates, say)

        with gates.served_view([], ("--orbital", f"water={folder / 'opt.fchk'}")) as (vitrall, until):
            run, cmd, _, _ = gates.view_driver(vitrall)
            until("the orbital", lambda: "saved" in run("png first 480 360").stdout,
                  show=lambda: run("png first 480 360").stderr)

            def picture(name: str):
                shot = read_png(Path(cmd(f"png {name} 480 360").split(" · saved ", 1)[1]))[..., :3].astype(int)
                return shot, float((shot[..., 2] - shot[..., 0] > 60).mean())

            shots = {}
            for k in (5, 1, 2, 5):
                cmd(f"frame {k}")
                shot, blue = picture(f"at{k}")
                if (blue > 0.01) != (k == 5):
                    fail(f"steps: a figure at frame {k} is {blue:.1%} blue")
                if k == 5 and 5 in shots and np.abs(shot - shots[5]).mean() > 0.5:
                    fail("steps: back at the last frame, the figure is not the one it opened with")
                shots[k] = shot
            if np.abs(shots[1] - shots[2]).mean() < 0.5:
                fail("steps: the atoms do not move from frame 1 to frame 2")
        print("steps: figures at each frame, the orbital back at the last at once")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
