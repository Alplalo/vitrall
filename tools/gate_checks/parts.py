"""The gate `parts [TOPOLOGY TRAJECTORY]`: a run is played without the water nobody sees, and nothing is ever said or drawn
without it.

`/api/frames/NAME?...&atoms=dry` gives what the scene does not call water, in the file's order, with the same times and
cells. In the page, over a slow network where the water comes late, the lines that read positions are typed at once on a
frame just shown, at rest and while it plays, and give the very answers they give with the water always drawn, when all of
it is asked for; so do two typed together, and the frame they speak of is the one that was shown. Played, only the dry part
is asked for, and the water of one frame once it stops. With water drawn, measured or in a surface, frames come whole.
Pictures of frames whose water comes after are those of a view that always had it.

The made run has water before, between and after the rest, and some beside the ligand."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import fail, read_png
from .driven_page import Slow, drive
from .made_trajectory import write_trajectory
from .wrap import molecules, write_system

FRAMES, FAR, MORE = 200, 150, 9000  # FAR: in a block that nothing else reads; waters more than wrap's, for a frame of some weight
CELL = (120.0, 120.0, 120.0, 90.0, 90.0, 90.0)
RATE, LATE = 8e6, .12  # bytes a second; s, for a question to go and its answer to come

PAGE = """
const label = () => $("frame-label").textContent, input = $("console-input"), log = $("console-log");
const type = (line) => { input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };
const lines = () => [...log.children].map((e) => e.textContent);
/** Type these lines at once; what each came to, once all have, and the label as they were typed. */
const ask = async (...asked) => {
  const from = log.children.length, at = label();
  asked.forEach(type);
  const open = () => lines().slice(from).filter((l) => /…$/.test(l)).length;
  await sleep(40);
  await until(asked.join(), () => !open(), 15);
  return [at, ...lines().slice(from).filter((l) => !l.startsWith(">"))];
};
const show = async (k) => { $("frame").value = k; $("frame").dispatchEvent(new Event("input"));
  while (!label().startsWith(`frame ${k + 1} /`)) await new Promise((done) => requestAnimationFrame(done)); };
const mark = (name) => fetch(`/api/frames/run?mark=${name}`).catch(() => {});
await until("the run", () => /atoms/.test($("status").textContent) && shows("play"));
await sleep(300);
const got = {};
for (const water of ["off", "on"]) { // first without: nothing whole is there yet
  type(`water ${water}`);
  await mark(`rest-${water}`);
  await sleep(500);
  const here = got[water] = { rest: [], playing: [] };
  let k = 3;
  for (const line of LINES) {
    k = (k + 7) % 40;
    await show(k);
    here.rest.push(await ask(line));
    type("select none"); type("measures off"); type("overlaps off");
    if (/^(show|color)/.test(line)) type("undo");
  }
  await show(11);
  here.two = await ask(PAIR[0], PAIR[1]);
  type("select none"); type("measures off");
  await sleep(700);
  await mark(`play-${water}`);
  $("speed").value = "10";
  $("speed").dispatchEvent(new Event("change"));
  $("play").click();
  for (let n = 0; n < 3; n++) { await sleep(450); here.playing.push(await ask(PLAYED)); type("select none"); }
  const before = label();
  await sleep(600);
  here.goes = [before, label()];
  await mark(`steady-${water}`);
  await sleep(1200);
  await mark(`stop-${water}`);
  $("play").click();
  await sleep(900);
  await mark(`rested-${water}`);
  if (water === "on") {
    await show(FAR);
    await sleep(700);
    await mark("end");
    break;
  }
  type(MEASURED); // what needs the water has it, frame after frame, though none is drawn
  await show(30);
  await sleep(700);
  await show(5);
  type("measures off");
}
seen(got);
"""


def made_run(folder: Path):
    """The system with its water before, between and after the rest, and its frames; the atoms that are no water."""
    import numpy as np
    rng = np.random.default_rng(21)
    base = molecules()
    solute, water = [m for m in base if m[0][0][1] != "WAT"], [m for m in base if m[0][0][1] == "WAT"]
    ligand = solute[2][1].mean(axis=0)
    shape = water[0][1] - water[0][1][0]
    water += [(water[0][0], shape + at) for at in rng.uniform(-58, 58, (MORE, 3))]
    water += [(water[0][0], shape + ligand + 4.2 * v / np.linalg.norm(v)) for v in rng.normal(size=(12, 3))]
    third = len(water) // 3
    made = water[:third] + solute[:2] + water[third:2 * third] + solute[2:] + water[2 * third:]
    write_system(folder / "sys.parm7", made)
    first = np.concatenate([at for _, at in made])
    dry = np.concatenate([np.full(len(atoms), atoms[0][1] != "WAT") for atoms, _ in made])
    of = np.concatenate([np.full(len(atoms), k) for k, (atoms, _) in enumerate(made)])
    frames = []
    for k in range(FRAMES):
        moves = rng.normal(0, .5 + .02 * k, (len(made), 3))
        moves[[i for i, (a, _) in enumerate(made) if a[0][1] == "ALA"]] *= .1
        frames.append((first + 60 + moves[of]).astype(np.float32))
    write_trajectory(folder / "run.nc", frames, np.arange(FRAMES) * 2.0, CELL)
    write_trajectory(folder / "bare.nc", frames[:3], np.arange(3), None, clock="ticks")
    return frames, dry, made


def check_served(server, name: str, frames, dry, count: int) -> None:
    import numpy as np
    for start, many in ((0, 1), (5, 9), (count - 2, 64)):
        ask = f"/api/frames/{name}?start={start}&count={many}"
        (_, said, whole), (status, dried, body) = server.get(ask), server.get(ask + "&atoms=dry")
        if status != 200:
            fail(f"parts: {name}: atoms=dry answers {status}: {body[:200]!r}")
        whole = np.frombuffer(whole, "<f4").reshape(-1, len(dry), 3)
        if body != whole[:, dry].tobytes():
            fail(f"parts: {name}: frames {start}..: atoms=dry gives {len(body):,} bytes that are not those of the atoms that are no water")
        for header in ("X-Vitrall-Frames", "X-Vitrall-Times", "X-Vitrall-Cells"):
            if said.get(header) != dried.get(header):
                fail(f"parts: {name}: {header} is {dried.get(header)!r} without water, {said.get(header)!r} with it")
        if frames is not None and whole.tobytes() != np.stack(frames[start:start + many]).astype("<f4").tobytes():
            fail(f"parts: {name}: whole frames are not the file's")
    for wrong in ("wet", "", "dry&atoms=dry"):
        status, _, body = server.get(f"/api/frames/{name}?start=0&count=1&atoms={wrong}")
        if status != 400 or b"atoms" not in body:
            fail(f"parts: atoms={wrong} answers {status}: {body[:200]!r}")


def between(slow: Slow, a: str, b: str) -> list[tuple[int, int, bool, dict]]:
    """What was asked for between two marks: the first frame, how many, whether dry."""
    asked = [(urllib.parse.parse_qs(e["query"]), e) for e in slow.asked]
    names = [q.get("mark", [None])[0] for q, _ in asked]
    return [(int(q["start"][0]), int(q["count"][0]), q.get("atoms") == ["dry"], e)
            for q, e in asked[names.index(a) + 1:names.index(b)] if "start" in q]


def check_page(gates, server, ligand: str, water: int) -> None:
    near = f"select water and within 4 of {ligand}"
    lines = [f"distance index {water}, {ligand}", near, f"show water and within 5 of {ligand}", f"overlaps {ligand}",
             f"zoom water and within 6 of {ligand}", f"color red, within 4 of {ligand}", f"angle index {water}, {ligand}, protein",
             f"rmsd water and within 9 of {ligand}"]
    slow = Slow("/api/frames/run", RATE)
    given = {"LINES": lines, "PAIR": [near, f"distance index {water}, {ligand}"], "PLAYED": near, "FAR": FAR,
             "MEASURED": f"distance index {water}, {ligand}"}
    got = drive(gates, server, "".join(f"const {k} = {json.dumps(v)};\n" for k, v in given.items()) + PAGE,
                late={slow.path: LATE}, seconds=80, slow=slow)
    on, off = got["on"], got["off"]
    for line, a, b in zip([*lines, " and ".join(given["PAIR"])], [*on["rest"], on["two"]], [*off["rest"], off["two"]]):
        if line.startswith("overlaps"):  # those of hidden atoms are counted apart
            a, b = ([x[0], re.search(r"(\d+) (?:pairs|more with hidden)", x[1])[1]] for x in (a, b))
        if a != b:
            fail(f"parts: `{line}` just as a frame is shown says {b}, not {a} as with its water there")
        if any("waiting" in x or "NaN" in x for x in b):
            fail(f"parts: `{line}` says {b}")
    for at, *said in off["playing"]:
        if not said or not re.search(r"\d+ atoms", said[0]):
            fail(f"parts: `{near}` while it plays says {said}")
    whole = {}  # the answers of each frame, from the file
    for at, *said in on["playing"] + off["playing"]:
        frame = int(re.match(r"frame (\d+)", at)[1]) - 1
        whole.setdefault(frame, set()).add(said[0])
    truth = expected(server, ligand, whole)
    for frame, said in whole.items():
        if said != {truth[frame]}:
            fail(f"parts: `{near}` typed at frame {frame + 1} while it plays says {said}, not {truth[frame]!r}")
    for name, here in got.items():
        if name in ("on", "off") and here["goes"][0] == here["goes"][1]:
            fail(f"parts: after the lines typed while it played, water {name}, it stays at {here['goes'][0]!r}")
    dry = between(slow, "rest-off", "stop-off")
    drawn, measured = between(slow, "rest-on", "end"), between(slow, "rested-off", "rest-on")
    for what, asked in (("water drawn", drawn), ("a distance to a water kept", measured)):
        if any(d for *_, d, _ in asked) or not any(c > 1 for _, c, *_ in asked):
            fail(f"parts: with {what}, what is asked for is {[('dry' if d else 'whole', s, c) for s, c, d, _ in asked][:6]}, not whole blocks")
    if many := [(s, c) for s, c, d, _ in dry if not d and c > 1]:
        fail(f"parts: with water hidden, whole blocks are asked for: {many[:5]}")
    if not any(d and c > 1 for _, c, d, _ in dry):
        fail("parts: with water hidden, no block without it is asked for")
    if late := [(s, c) for s, c, d, _ in between(slow, "steady-off", "stop-off") if not d]:
        fail(f"parts: while it plays and nothing is typed, the water of {late} is asked for")
    if [(c, d) for _, c, d, _ in between(slow, "stop-off", "rested-off") if not d] != [(1, False)]:
        fail(f"parts: once it stops, not the water of the one frame is asked for: {[x[:3] for x in between(slow, 'stop-off', 'rested-off')]}")
    sent = sum(e["sent"] for *_, e in dry) / 1e6
    print(f"parts: {len(lines) + 1} lines on frames just shown and {len(off['playing'])} while it plays answer as with the water there; "
          f"{sent:.1f} MB asked for, {sum(e['sent'] for *_, e in drawn) / 1e6:.1f} with it", flush=True)


def expected(server, ligand: str, frames) -> dict[int, str]:
    """`select water and within 4 of LIGAND` on each frame, worked out here."""
    import numpy as np
    from vitrall import scene
    header, arrays = scene.decode(server.get("/api/scene/run")[2])
    kinds, residue = np.asarray(arrays["categories"]), np.asarray(arrays["residueIndex" if "residueIndex" in arrays else "residue_index"])
    names = header["names"]["residues"]
    own = np.asarray(arrays["residueNames" if "residueNames" in arrays else "residue_names"])[residue] == names.index(ligand.split()[1])
    water = kinds == header["categories"].index("water")
    out = {}
    for k in frames:
        at = np.frombuffer(server.get(f"/api/frames/run?start={k}&count=1")[2], "<f4").reshape(-1, 3).astype(float)
        near = np.sqrt(((at[water][:, None] - at[own][None]) ** 2).sum(-1).min(axis=1)) <= 4
        n, r = int(near.sum()), len(set(residue[water][near].tolist()))
        out[k] = f"select · {n} atoms · {r} residues"
    return out


def check_pictures(gates, folder: Path, ligand: str) -> None:
    import numpy as np
    run_of = f"={folder / 'sys.parm7'},{folder / 'run.nc'}"
    shots = {}
    with gates.served_view([], ("--trajectory", "a" + run_of, "--trajectory", "b" + run_of), folder / "state") as (vitrall, until):
        run, cmd, _, _ = gates.view_driver(vitrall)
        until("the run", lambda: "saved" in run("png first 64 48").stdout, show=lambda: run("objects").stderr)
        for name, always in (("a", True), ("b", False)):
            cmd(f"open {name}")
            until(name, lambda: name in cmd("objects") and run("png wait 64 48").returncode == 0, show=lambda: cmd("objects"))
            cmd("style licorice")
            cmd("water on" if always else "water off")
            for n, k in enumerate((9, 27)):
                cmd("water on" if always else "water off")
                cmd(f"frame {k}")
                cmd("water on")
                if n:
                    cmd(f"hide water and not within 9 of {ligand}")
                cmd("view 60 60 60 0 0 0 1 150")
                shots[name, k] = read_png(Path(cmd(f"png {name}{k} 480 360").split(" · saved ", 1)[1])).astype(int)
    for k in (9, 27):
        if (off := (np.abs(shots["a", k] - shots["b", k]).max(-1) > 0).sum()):
            fail(f"parts: frame {k}, its water drawn after, is not the picture of a view that always had it: {off} pixels")
    print("parts: water drawn on frames that came without it is where the file has it", flush=True)


def check(gates, *files: Path) -> None:
    import numpy as np
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-parts-"))
    try:
        frames, dry, made = made_run(folder)
        gates.bundle()
        given = [w for n, name in enumerate(("run", "bare")) for w in ("--trajectory", f"{name}={folder / 'sys.parm7'},{folder / name}.nc")]
        if files:
            given += ["--trajectory", f"given={files[0].resolve()},{files[1].resolve()}"]
        server = gates.Server(*given)
        try:
            check_served(server, "run", frames, dry, FRAMES)
            if files:
                from vitrall import scene
                header, arrays = scene.decode(server.get("/api/scene/given")[2])
                check_served(server, "given", None, np.asarray(arrays["categories"]) != header["categories"].index("water"),
                             header["trajectory"]["frames"])
            print(f"parts: {int(dry.sum()):,} of {len(dry):,} atoms are served without the water", flush=True)
            with ThreadPoolExecutor(1) as pool:
                pictures = pool.submit(check_pictures, gates, folder, "resn LIG")
                check_page(gates, server, "resn LIG", 30)
                pictures.result()
        finally:
            server.close()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
