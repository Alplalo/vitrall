"""The gate `unplaced`: what a run that blew up left is told, never drawn as nothing.

A run that blows up writes positions that are no numbers (NaN, infinite, asterisks for one too large). A structure with one
is refused as it is opened, from `vitrall FILES`, `vitrall open` and the view, naming its files and saying how many atoms
have no position; the scene there was stays. Of a PDB file, whose lines are read one by one, the atoms lost are left out,
and it says how many (`rough` has the rest). A trajectory opens, and its frames are drawn up to the last whole one: one
sought by hand that is not whole leaves the frame, the picture and the camera as they are, and the status line says why;
Play stops before it, saying the same."""
from __future__ import annotations

import re
import shutil
import tempfile
import time
from pathlib import Path

from .common import fail, read_png
from .driven_page import drive
from .made_trajectory import write_trajectory
from .pieces import Say
from .wrap import molecules, write_system

FRAMES, WHOLE = 12, 8  # the frames after these are not whole
SIZE = "400 300"
MANY, SOON = 40_000, 20  # the atoms of a large file with one lost, and the seconds it may take to open

PAGE = """
const type = (line) => { const input = $("console-input"); input.value = line;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };
const said = () => $("status").textContent, label = () => $("frame-label").textContent, got = {};
await until("the run", () => /atoms/.test(said()) && shows("play") && /^frame 1 /.test(label()));
await sleep(300);
$("play").click();
await until("Play to stop before the first frame that is not whole", () => /no position/.test(said()) && /^Play/.test($("play").textContent), 30);
await sleep(300);
got.played = [said(), label(), Number($("frame").value)];
type("frame 3");
await until("frame 3", () => /^frame 3 /.test(label()));
const drag = async (k) => { $("frame").value = k; $("frame").dispatchEvent(new Event("input"));
  await until(`frame ${k + 1} told`, () => said().includes(`frame ${k + 1}:`), 10); await sleep(200);
  return [said(), label(), Number($("frame").value)]; };
got.dragged = await drag(10);
got.one = await drag(11);
type("frame 5");
await until("frame 5", () => /^frame 5 /.test(label()));
seen(got);
"""


def text_restart(path: Path, places, lost: str, cell: str = "") -> None:
    """A restart of text, 12.7f, six a line; a number that is none written as `lost`. `cell` is its last line, if any."""
    import numpy as np
    fields = [f"{x:12.7f}" if np.isfinite(x) else lost.rjust(12) for x in places.ravel()]
    path.write_text(f"blown up\n{len(places):6d}\n" + "".join("".join(fields[i:i + 6]) + "\n" for i in range(0, len(fields), 6)) + cell)


def check_large(say: Say) -> None:
    """A large PDB file with one atom lost opens with the rest and says so, without comparing every atom with every other."""
    from vitrall import scene
    lines = [f"ATOM  {k % 100000:5d}  C   LIG A{k // 10 % 10000:4d}    {k % 40 * 3.:8.3f}{k // 40 % 40 * 3.:8.3f}{k // 1600 * 3.:8.3f}  1.00  0.00           C"
             for k in range(MANY)]
    lines[MANY // 2] = lines[MANY // 2][:30] + "     nan" * 3 + lines[MANY // 2][54:]
    (say.folder / "large.pdb").write_text("\n".join(lines) + "\nEND\n")
    began = time.monotonic()
    with say.serving("large.pdb") as (get, said):
        status, body = get("/api/scene/large")
        took, told = time.monotonic() - began, f"large: 1 atom not read, the first at line {MANY // 2 + 1}"
        if status != 200 or (atoms := scene.decode(body)[0]["atoms"]) != MANY - 1:
            fail(f"unplaced: a file of {MANY} atoms with one lost: {status}, {body[:200] if status != 200 else atoms!r} atoms, not {MANY - 1}")
        if told not in said():
            fail(f"unplaced: a file of {MANY} atoms with one lost says {said()[-300:]!r}, not {told!r}")
        if took > SOON:
            fail(f"unplaced: a file of {MANY} atoms with one lost takes {took:.0f} s to open, not {SOON}")


def check(gates) -> None:
    import numpy as np
    gates.own_import()
    gates.bundle()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-unplaced-"))
    try:
        made = [(atoms, at) for atoms, at in molecules()][:4]
        write_system(folder / "sys.parm7", made)
        here = np.concatenate([at for _, at in made]).astype(np.float32)
        count, gone = len(here), np.full_like(here, np.nan)
        some, last = here.copy(), here.copy()
        some[[0, 7, 9]] = np.nan
        last[5, 1] = np.inf
        frames = [here + np.float32(.8 * k) * np.sin(np.arange(count) + k)[:, None].astype(np.float32) for k in range(WHOLE)]
        write_trajectory(folder / "run.nc", frames + [gone] * (FRAMES - WHOLE - 1) + [last], np.arange(FRAMES))
        write_trajectory(folder / "never.nc", [gone, gone], [0, 1])
        text_restart(folder / "all.rst7", gone, "NaN")
        text_restart(folder / "stars.rst7", gone, "*" * 12)
        text_restart(folder / "some.rst7", some, "NaN")
        text_restart(folder / "good.rst7", here, "NaN", "*" * 36 + "  90.0000000" * 3 + "\n")
        bad = {("sys.parm7", "all.rst7"): (count, count), ("sys.parm7", "stars.rst7"): (count, count),
               ("sys.parm7", "some.rst7"): (3, count), ("sys.parm7", "never.nc"): (count, count)}

        def told(what: str, text: str, names, lost: int, of: int) -> None:
            if f"no position for {lost} of its {of} atoms: the run that wrote it blew up" not in text:
                fail(f"unplaced: {what} says {text[-400:]!r}, not that {lost} of its {of} atoms have no position")
            if not all(name in text for name in names):
                fail(f"unplaced: {what} does not name its files: {text[-400:]!r}")

        dock = (gates.ROOT / "tests" / "data" / "poses")
        receptor, poses = dock / "3PTB_receptor.pdbqt", (dock / "benzamidine_vina_out.pdbqt").read_text().split("MODEL 2")
        first = [line[:30] + "     nan" * 3 + line[54:] if line.startswith(("ATOM", "HETATM")) else line for line in poses[0].splitlines()]
        shutil.copy(receptor, folder / "receptor.pdbqt")
        (folder / "poses.pdbqt").write_text("\n".join(first) + "\nMODEL 2" + "MODEL 2".join(poses[1:]))
        size = sum(line.startswith(("ATOM", "HETATM")) for line in first)
        bad["receptor.pdbqt", "poses.pdbqt"] = size, size

        say = Say(gates, folder)
        check_large(say)
        for names, (lost, of) in bad.items():
            if names[1] in ("stars.rst7", "never.nc"):
                done = say.run(*names)
                if done.returncode == 0:
                    fail(f"unplaced: `vitrall {' '.join(names)}` ends with 0")
                told(f"`vitrall {' '.join(names)}`", done.stderr, names, lost, of)

        given = ("--trajectory", f"run={folder / 'sys.parm7'},{folder / 'run.nc'}", "--trajectory", f"late={folder / 'sys.parm7'},{folder / 'never.nc'}")
        with gates.served_view([], given, folder / "state") as (vitrall, until):
            run, cmd, refused, _ = gates.view_driver(vitrall)
            until("the run", lambda: "saved" in run(f"png first {SIZE}").stdout, show=lambda: run("objects").stderr)

            def picture(tag: str):
                return read_png(Path(cmd(f"png {tag} {SIZE}").split(" · saved ", 1)[1]))[..., :3].astype(int)

            cmd("style spacefill")
            for names, (lost, of) in bad.items():
                done = vitrall("open", *(str(folder / name) for name in names), "--name", "bad")
                if done.returncode == 0:
                    fail(f"unplaced: `vitrall open {' '.join(names)}` ends with 0: {done.stdout!r}")
                told(f"`vitrall open {' '.join(names)}`", done.stderr, names, lost, of)
            refused("open late", f"no position for {count} of its {count} atoms")
            cmd("frame 3")
            until("frame 3", lambda: "frame 3 /" in cmd("objects"), show=lambda: cmd("objects"))
            before = picture("three")
            if (before.sum(-1) < 700).mean() < .01:
                fail("unplaced: the run is not drawn")
            for k in (WHOLE + 1, FRAMES):
                run(f"frame {k}")
                if np.abs(picture(f"after{k}") - before).max() > 0 or "frame 3 /" not in cmd("objects"):
                    fail(f"unplaced: after `frame {k}`, which is not whole, the view is not as it was at frame 3: {cmd('objects')!r}")
            cmd("zoom all")
            if not all(np.isfinite(float(x)) for x in re.findall(r"-?\d+\.\d+|nan|inf", cmd("view").lower())):
                fail(f"unplaced: the camera is lost: {cmd('view')!r}")
            if (picture("zoomed").sum(-1) < 700).mean() < .01:
                fail("unplaced: after a frame that is not whole, `zoom all` shows nothing")
            done = vitrall("open", str(folder / "sys.parm7"), str(folder / "good.rst7"), "--name", "good")
            if done.returncode or run("open good").returncode or "good (structure" not in cmd("objects"):
                fail(f"unplaced: whole atoms whose cell alone is lost do not open: {done.stderr!r}, {cmd('objects')!r}")
        server = gates.Server("--trajectory", f"run={folder / 'sys.parm7'},{folder / 'run.nc'}")
        try:
            got = drive(gates, server, PAGE, seconds=70)
        finally:
            server.close()
        for what, k, shown, lost in (("played", WHOLE + 1, WHOLE, count), ("dragged", 11, 3, count), ("one", FRAMES, 3, 1)):
            said, label, slider = got[what]
            if f"frame {k}: no position for {lost} of its {count} atoms: the run blew up" not in said:
                fail(f"unplaced: {what} to frame {k}, the status line says {said!r}")
            if not label.startswith(f"frame {shown} /") or slider != shown - 1:
                fail(f"unplaced: {what} to frame {k}, the frame shown is {label!r} and the slider at {slider}, not frame {shown}")
        print(f"unplaced: {len(bad)} files of runs that blew up refused saying how many atoms have no position; a run "
              f"played and sought up to its last whole frame, its picture and camera kept")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
