"""The gate `told`: an answer says what it could not find, what it is of, and what it was asked for.

`interactions` says that the hydrogens a file lacks were placed, and for which residues by geometry alone, once as poses go on; a selection whose `and` is missing is
refused at the word, with how to write it; `rmsd` gives a part's own fit apart from where the alignment puts it, both against numpy; what
`overlaps` draws and says at each frame, pose and style is what it finds asked again there, against numpy, and a film keeps its pace;
`focus` counts nucleic acids and names the ligand beside."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png
from .driven_page import drive
from .made_trajectory import write_topology, write_trajectory
from .said import read
from .wrap import write_system

PDB = ROOT / "tests" / "data" / "pdb"
RADII = {"C": 1.70, "N": 1.55, "O": 1.52, "S": 1.80, "H": 1.10}
SIZE = "480 360"
MANY = 120_000  # atoms of a film whose overlaps are not found in the time of a frame


def turned(at: np.ndarray, angle: float, by) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    middle = at.mean(axis=0)
    return (at - middle) @ np.array([[c, -s, 0], [s, c, 0], [0, 0, 1.0]]).T + middle + np.array(by, float)


def fitted(moving: np.ndarray, onto: np.ndarray, atoms) -> np.ndarray:
    """`moving` as the best fit of its `atoms` on those of `onto` puts it."""
    a, b = moving[atoms], onto[atoms]
    u, _, vt = np.linalg.svd((a - a.mean(0)).T @ (b - b.mean(0)))
    turn = vt.T @ np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))]) @ u.T
    return (moving - a.mean(0)) @ turn.T + b.mean(0)


def apart(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.sqrt(((a - b) ** 2).sum(-1).mean()))


def pairs(ligand: np.ndarray, others: np.ndarray, elements: list[str], own: str = "") -> str:
    """The overlaps of a ligand of C and H (`own`, or all carbons) with atoms of other residues, as the first line counts them."""
    radii = np.array([RADII.get(e, 0) for e in elements])  # a metal is in none
    reach = np.array([RADII[e] for e in own or "C" * len(ligand)])[:, None] + radii[None]
    over = (reach - np.sqrt(((ligand[:, None] - others[None]) ** 2).sum(-1)))[:, radii > 0]
    n, severe = int((over >= .4).sum()), int((over >= 1).sum())
    return f"{n} pair{'' if n == 1 else 's'} ({severe} severe)" if n else "none"


# ---- what the gate makes --------------------------------------------------------------------------------------------------------

def made_run(folder: Path) -> tuple[list[np.ndarray], np.ndarray]:
    """A chain and a ligand of eight carbons: away from it in frame 1, moved and turned apart in 2, on it in 3 and 4, away in 5. The
    chain moves as one all the time."""
    k = np.arange(30)
    ca = np.stack([12 * np.cos(k / 4), 12 * np.sin(k / 4), 1.1 * k], axis=1)
    chain = np.stack([ca + [-.9, .8, -.4], ca, ca + [.7, .9, .6]], axis=1).reshape(-1, 3)
    ring = np.array([[1.4 * np.cos(np.pi * j / 3), 1.4 * np.sin(np.pi * j / 3), 0] for j in range(6)] + [[2.8, 0, 0], [3.5, 1.2, .4]])
    write_system(folder / "md.parm7", [([("N", "ALA", 7, 14.01), ("CA", "ALA", 6, 12.01), ("C", "ALA", 6, 12.01)] * 30, chain),
                                       ([(f"C{j + 1}", "LIG", 6, 12.01) for j in range(8)], ring)])
    away = ring + [0, 0, 60]
    frames = [np.concatenate([chain, ligand]) for ligand in (
        away, turned(away, 1.1, (9, -7, 4)), ring + chain[31] + [.3, 1.9, 1.2], ring + chain[61] + [1.5, 1.1, -.9], away)]
    lig = np.arange(len(frames[0])) >= len(chain)
    middle = frames[0].mean(axis=0)
    for f, at in enumerate(frames):  # the whole of it drifts and turns: only a fit on the chain says where the ligand is
        frames[f] = (turned(np.vstack([at - middle, middle - at]), .3 * f, (0, 0, 0))[:len(at)] + [2.0 * f, f, 0]).astype(np.float32)
    write_trajectory(folder / "md.nc", frames, [10.0 * f for f in range(len(frames))])
    return frames, lig


def made_docking(folder: Path):
    """Trypsin without its hydrogens, and three molecules of one name: of three carbons, of seven, and of a S and two carbons, whose S-H is told by its geometry."""
    lines = [line for line in (ROOT / "tests/data/poses/3PTB_receptor.pdbqt").read_text().splitlines()
             if line[:6] in ("ATOM  ", "HETATM") and line[77:79].strip() not in ("H", "HD", "HS")]
    (folder / "bare.pdbqt").write_text("\n".join(lines) + "\n")
    at = np.array([[float(line[k:k + 8]) for k in (30, 38, 46)] for line in lines])
    elements = [{"A": "C", "OA": "O", "NA": "N", "SA": "S"}.get(line[77:79].strip(), line[77:79].strip()) for line in lines]
    start = next(p for line, p in zip(lines, at) if line[17:26].split() == ["ASP", "A", "171"] and line[12:16].strip() == "CG")
    step = np.array([1.1, .8, .6])
    poses, text = [], ""
    for k, (carbons, hydrogens, by) in enumerate(((3, 0, 2.2), (7, 0, 1.7), (3, 0, 2.7))):
        own = np.array([start + [by, 0, 0] + step * j + [0, .5 * (j % 2), 0] for j in range(carbons)])
        light = np.array([own[j % carbons] + [0, 0, 1.0 if j < carbons else -1.0] for j in range(hydrogens)]).reshape(-1, 3)
        bonds = [(j, j + 1) for j in range(1, carbons)] + [(j % carbons + 1, carbons + j + 1) for j in range(hydrogens)]
        text += f"made {k + 1}\n  gate\n\n{carbons + hydrogens:3d}{len(bonds):3d}  0  0  0  0  0  0  0  0999 V2000\n"
        own, names = np.vstack([own, light]), "S" * (k == 2) + "C" * (carbons - (k == 2)) + "H" * hydrogens
        text += "".join(f"{x:10.4f}{y:10.4f}{z:10.4f} {e}   0  0  0  0  0  0  0  0  0  0  0  0\n" for (x, y, z), e in zip(own, names))
        text += "".join(f"{a:3d}{b:3d}  1  0\n" for a, b in bonds) + "M  END\n$$$$\n"
        poses.append((own, names))
    (folder / "made.sdf").write_text(text)
    return poses, at, elements


def made_film(folder: Path) -> None:
    """Two pairs of atoms too close, and very many far from them, none too close to another."""
    side = int(np.ceil(MANY ** (1 / 3)))
    grid = np.stack(np.meshgrid(*[np.arange(side)] * 3), axis=-1).reshape(-1, 3)[:MANY] * 3.6 + [30, 0, 0]
    first = np.vstack([[[0, 0, 0], [1.9, 0, 0], [0, 6, 0], [1.9, 6, 0]], grid]).astype(np.float32)
    write_topology(folder / "film.parm7", [("C1", 6, 12.01)] * len(first))
    write_trajectory(folder / "film.nc", [first + np.float32(.02 * k) for k in range(6)], np.arange(6))


def made_structures(folder: Path) -> tuple[float, float]:
    """`apo`, lysozyme with the hydrogens of its glycol 301 and of what is over 5 Å from it alone; `gone`, with all but the glycol's; `pair`, trypsin with another ligand beside
    benzamidine, one farther and the zinc: how far the ligand and the zinc are."""
    lines = (PDB / "2VB1.pdb").read_text().splitlines()
    atom = lambda line: line[:6] in ("ATOM  ", "HETATM")  # noqa: E731
    light = lambda line: atom(line) and line[76:78].strip() == "H"  # noqa: E731
    glycol = lambda line: line[17:20] == "EDO" and line[22:26].strip() == "301"  # noqa: E731
    keep = [line for line in lines if atom(line)]
    at = lambda line: np.array([float(line[k:k + 8]) for k in (30, 38, 46)])  # noqa: E731
    own = np.array([at(line) for line in keep if glycol(line)])
    far = {line[17:27] for line in keep} - {line[17:27] for line in keep if np.linalg.norm(own - at(line), axis=1).min() < 5.5}
    (folder / "apo.pdb").write_text("\n".join(x for x in keep if not light(x) or glycol(x) or x[17:27] in far) + "\nEND\n")
    (folder / "gone.pdb").write_text("\n".join(line for line in keep if not (light(line) and glycol(line))) + "\nEND\n")
    atoms, at = read(PDB / "3PTB.pdb")
    ben = at[[k for k, a in enumerate(atoms) if a[1] == "BEN"]]
    new = [("NAP", 301, name, at[k] + by) for k, a in enumerate(atoms) if a[1] == "BEN" and a[3] == "C4"
           for name, by in (("C4N", [2.9, 1.4, 0]), ("N1N", [4.0, 2.1, .3]), ("C2N", [5.2, 1.5, .5]))]
    new += [("FAD", 302, name, p + [14, 9, 0]) for _, _, name, p in new]
    zinc = next(at[k] for k, a in enumerate(atoms) if a[1] == "BEN" and a[3] == "N1") + [-1.0, 1.6, 1.2]
    text = [line for line in (PDB / "3PTB.pdb").read_text().splitlines() if atom(line)]
    text += [f"HETATM{9000 + k:5d}  {name:<3} {r} A {n}    {p[0]:8.3f}{p[1]:8.3f}{p[2]:8.3f}  1.00 10.00           {name[0]}"
             for k, (r, n, name, p) in enumerate(new)]
    text.append(f"HETATM 9100 ZN    ZN A 901    {zinc[0]:8.3f}{zinc[1]:8.3f}{zinc[2]:8.3f}  1.00 10.00          ZN")
    (folder / "pair.pdb").write_text("\n".join(text) + "\nEND\n")
    near = lambda p: float(np.linalg.norm(ben - np.round(p, 3), axis=1).min())  # noqa: E731
    return min(near(p) for r, _, _, p in new if r == "NAP"), near(zinc)


# ---- the rules ------------------------------------------------------------------------------------------------------------------

def check_hydrogens(say) -> None:
    """Whether hydrogens were placed, and for which residues their number is told by geometry alone."""
    cases = (("tryp", "resn BEN", {"BEN"}), ("dna", "chain A and resi 6", set()), ("lyso", "resi 52 and protein", set()),
             ("nmr", "resi 6", None), ("gone", "resn EDO and resi 301", {"EDO"}), ("apo", "resn EDO and resi 301", set()))
    said = say(*(line for name, asked, _ in cases for line in (f"open {name} fresh", f"interactions {asked}")))
    for (name, asked, told), first in zip(cases, [line for line in said if line.startswith("interactions · ")], strict=True):
        ends = re.search(r" · hydrogens missing from the file placed(?:, those of ([^·]+) by geometry alone)?$", first)
        named = set((ends and ends[1] or "").split(", "))
        if ("hydrogens" in first) != (told is not None) or told is not None and (not ends or named & {"BEN", "EDO"} != told):
            fail(f"told: `interactions {asked}` on {name}, where {'none is' if told is None else 'some are'} placed, by geometry {told or 'none'}, answers {first!r}")


def check_selections(vitrall, say) -> None:
    """A word of the language after a value is refused where it is; the good forms take what they say."""
    atoms, at = read(PDB / "3PTB.pdb")
    ben = at[[k for k, a in enumerate(atoms) if a[1] == "BEN"]]
    near = int(sum(a[3] == "CA" and np.linalg.norm(ben - p, axis=1).min() <= 5 for a, p in zip(atoms, at)))
    dry = sum(a[1] != "HOH" for a in atoms)
    def count(*texts: str) -> list[int]:
        said = say(*(f"select {text}" for text in texts))
        return [int(re.search(r"([\d,.]+) atoms|$", line)[1] or -1) for line in said if line.startswith("select")]

    say("open tryp fresh")
    good = (("name CA and within 5 of resn BEN", near), ("chain A and not water", dry), ("resn water BEN", len(ben)),
                       ("object water", 0), ("resn ALL or resn BEN", len(ben)), ("object tryp and not (water)", dry), ("resn BEN WATER*", len(ben)))
    for (text, want), got in zip(good, count(*(text for text, _ in good)), strict=True):
        if got != want:
            fail(f"told: `select {text}` takes {got} atoms, not {want}")
    for text, word, also in (("name CA within 5 of resn BEN", "within", ""), ("chain A not water", "not", ""), ("(resn SER HIS Chain B)", "Chain", ""),
                             ("object a Ligand", "Ligand", "or object Ligand"), ("resn GLC ALL", "ALL", "or resn ALL")):
        done = vitrall("cmd", f"select {text}")
        shown = done.stderr.splitlines()
        if done.returncode == 0:
            fail(f"told: `select {text}` answers {done.stdout.strip()!r}: its 'and' is missing")
        if len(shown) < 3 or shown[-1].index("^") != len("select ") + text.index(f" {word}") + 1:
            fail(f"told: `select {text}` is not refused at {word!r}: {done.stderr!r}")
        if word not in shown[0] or "'and'" not in shown[0] or also not in shown[0]:
            fail(f"told: `select {text}` does not say how to write it: {shown[0]!r}")
    if vitrall("cmd", "select resn not").returncode == 0:
        fail("told: `select resn not` is taken, without a value")
    # A session with such a line stops at it. Two objects renamed as words: what named them names them still.
    path = Path(say("session save now")[-1].split(" · saved ", 1)[1])
    path.with_name("old.vitrall").write_text(path.read_text() + "hide chain A water\n")
    done = vitrall("cmd", "session open old")
    if done.returncode == 0 or "water" not in done.stderr:
        fail(f"told: a session with `hide chain A water` is opened: {done.stdout!r} {done.stderr!r}")
    say("open tryp fresh", "add dna", "color red, object tryp dna", "rename dna, water", "rename tryp, ligand")
    text = re.search(r"colour #e0473c (.*)$", say("rules")[-1])[1]
    if (got := count(text, "all"))[0] != got[1]:
        fail(f"told: objects named as words: the rule's {text!r} takes {got[0]} atoms of {got[1]}")


def check_rmsd(say, frames, lig) -> None:
    first, second = (f.astype(float) for f in frames[:2])
    own = apart(fitted(second, first, lig)[lig], first[lig])
    there = apart(fitted(second, first, ~lig)[lig], first[lig])
    if there < 5 or own > .01:
        fail(f"told: the made ligand: {own:.2f} Å and {there:.2f} Å")
    for fit, want in ((None, [own]), ("align protein", [own, there]), ("center protein", [own])):
        said = say("open md fresh", *([fit] if fit else []), "frame 2", "rmsd resn LIG")[-1]
        numbers = [float(x) for x in re.findall(r"(\d+\.\d\d) Å", said)]
        if len(numbers) != len(want) or any(abs(a - b) > .02 for a, b in zip(numbers, want)):
            fail(f"told: with {fit or 'no fit'}, `rmsd resn LIG` answers {said!r}, not {want}")
        if " Å after its own fit" not in said or (" Å as aligned" in said) != (len(want) == 2):
            fail(f"told: with {fit or 'no fit'}, `rmsd resn LIG` does not say of which fit: {said!r}")


def check_focus(say, near: float, zinc: float) -> None:
    dna, at = read(PDB / "1BNA.pdb")
    mine = np.array([a[0] == "A" and a[2] == "6" for a in dna])
    beside = {a[:3] for a, p, own in zip(dna, at, mine) if not own and a[1] != "HOH" and np.linalg.norm(at[mine] - p, axis=1).min() <= 5}
    said = say("open dna fresh", "focus chain A and resi 6")[-1]
    if f" · {len(beside)} residues within 5 Å" not in said:
        fail(f"told: `focus` on a nucleotide with {len(beside)} beside answers {said!r}")
    if not any(re.search(r"licorice.*nucleic", rule) for rule in say("rules")):
        fail("told: `focus` on a nucleotide does not draw the nucleotides beside it")
    said = say("open pair fresh", "focus resn BEN")[-1]
    named = [(name, float(d)) for name, d in re.findall(r"([A-Z]+ \d+)[^(,]*\((\d+\.\d\d) Å\)", said)]
    if [name for name, _ in named] != ["ZN 901", "NAP 301"] or abs(named[0][1] - zinc) > .011 or abs(named[1][1] - near) > .011:
        fail(f"told: `focus` beside a zinc at {zinc:.2f} Å and a ligand at {near:.2f} Å answers {said!r}")
    said = say("focus resn NAP and name C4N")[-1]
    if "NAP" in said or "BEN 1" not in said:
        fail(f"told: `focus` on an atom of a ligand names its own residue, or not the one beside: {said!r}")


def check_drawn(say, frames, lig) -> None:
    """The lines of each frame, pose and style shown are those of the same line asked there again."""
    def picture(line: str) -> np.ndarray:
        return read_png(Path(line.split(" · saved ", 1)[1]))[..., :3].astype(int)

    def unlike(a, b) -> float:
        return float((np.abs(a - b).sum(-1) > 45).mean())

    count = lambda k: pairs(frames[k - 1][lig], frames[k - 1][~lig], list("NCC") * 30)  # noqa: E731
    say("open md fresh", "style licorice", "overlaps resn LIG", "zoom resn LIG", "align resn LIG")
    for line, want in (("frame 3", count(3)), ("frame 4", count(4)), ("hide resi 21", None), ("undo", count(4)), ("frame 5", count(5))):
        said = say(line, f"png followed {SIZE}", "overlaps resn LIG", f"png asked {SIZE}", "overlaps off", f"png none {SIZE}", "overlaps resn LIG")
        asked = next(x for x in said if x.startswith("overlaps · "))
        if want is not None and not asked.startswith(f"overlaps · {want}"):
            fail(f"told: `{line}`: `overlaps resn LIG` answers {asked!r}, not {want}")
        followed, again, none = (picture(x) for x in said if " · saved " in x)
        if (off := unlike(followed, again)) > .0005:
            fail(f"told: after `{line}`, the overlaps drawn are not those there are ({asked!r}): {off:.2%} of the picture is another")
        seen = unlike(followed, none)
        if (want == "none") != (seen < .0005):
            fail(f"told: after `{line}`, with overlaps {asked!r}, their lines are {seen:.2%} of the picture")


PAGE = r"""
const input = $("console-input"), log = $("console-log");
const lines = () => [...log.children].map((e) => e.textContent).filter((l) => !l.startsWith(">"));
const type = (line) => { input.value = line; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); };
/** Type it, and what comes of it until one of the lines said is like `what`; all of those, after a while for any other. */
const until_said = async (line, what, rest = 150) => {
  const from = lines().length;
  type(line);
  try { await until(line, () => lines().slice(from).some((l) => what.test(l)), 6); } catch { /* the gate says what is missing */ }
  await sleep(rest);
  return lines().slice(from);
};
const out = { poses: [], frames: [] };
await until("a scene", () => /atoms/.test($("status").textContent));
await until_said("open dock", /^open|dock/);
await until("the docking", () => !$("poses-panel").hidden);
await until_said("style licorice", /licorice/);
await until_said("overlaps resn LIG", /^overlaps · /);
out.first = await until_said("interactions resn LIG", /^interactions · \d/);
out.panel = $("interactions-panel").hidden ? null : $("interactions-panel").textContent;
for (const k of [2, 3]) {
  const said = await until_said(`pose ${k}`, new RegExp(`^interactions · pose ${k} `), 400);
  out.poses.push([k, said, await until_said("overlaps resn LIG", /^overlaps · /)]);
}
await until_said("interactions off", /off/);
await until_said("open md", /md/);
await until("the run", () => /^frame 1 \//.test($("frame-label").textContent));
await until_said("style licorice", /licorice/);
await until_said("overlaps resn LIG", /^overlaps · /);
for (const k of [3, 4]) out.frames.push([k, await until_said(`frame ${k}`, new RegExp(`^overlaps · .*frame ${k} `), 300)]);
await until_said("open film", /film/);
await until("the film", () => /^frame 1 \/ 6/.test($("frame-label").textContent));
await until_said("style ballstick", /ballstick/);
$("speed").value = "30";
$("speed").dispatchEvent(new Event("change"));
await until_said("zoom index 0-3", /zoom/);
/** How many frames it shows in a while, and what png says as it plays. */
const film = async (name) => {
  $("play").click();
  await sleep(400);
  let shown = 0, last = $("frame").value;
  for (const end = performance.now() + 900; performance.now() < end;) {
    await new Promise((done) => requestAnimationFrame(done));
    if ($("frame").value !== last) { shown++; last = $("frame").value; }
  }
  const png = name && await until_said(`png ${name} 480 360`, / · saved /);
  $("play").click();
  await sleep(300);
  return [shown, png];
};
out.alone = (await film())[0];
await until_said("overlaps", /^overlaps · /);
[out.with, out.playing] = await film("playing");
await sleep(500);
out.still = await until_said("png still 480 360", / · saved /);
seen(out);
"""


def check_page(gates, folder, options, poses, receptor, elements, frames, lig) -> None:
    server = gates.Server("--structure", f"tryp={PDB / '3PTB.pdb'}", *options, "--results", str(folder / "results"))
    try:
        got = drive(gates, server, PAGE, seconds=60)
        red = {}
        for name in ("playing", "still"):
            saved = next((line for line in got[name] if " · saved " in line), None)
            if saved is None:
                fail(f"told: `png {name}` says {got[name]}")
            a = read_png(Path(saved.split(" · saved ", 1)[1]))[..., :3].astype(int)
            red[name] = int(((a[..., 0] > 150) & (a[..., 1] < 110) & (a[..., 2] < 110)).sum()), saved
    finally:
        server.close()
    lacking = lambda said: " ".join(line for line in said if line.startswith("interactions")).count("hydrogens missing")  # noqa: E731
    if lacking(got["first"]) != 1 or "hydrogens missing" not in (got["panel"] or "hydrogens missing"):
        fail(f"told: at pose 1, without hydrogens, the interactions say {got['first']}, the panel {got['panel']!r}")
    for (k, said, asked), times in zip(got["poses"], (0, 1)):  # pose 3 has a S: its hydrogen is told by geometry
        if lacking(said) != times:
            fail(f"told: at pose {k} the interactions say {said}: what hydrogens were placed is said as it changes, and then alone")
        want = pairs(poses[k - 1][0], receptor, elements, poses[k - 1][1])
        if not asked[0].startswith(f"overlaps · {want}"):
            fail(f"told: at pose {k} `overlaps resn LIG` answers {asked[0]!r}, not {want}")
        if not (told := [line for line in said if line.startswith("overlaps · ")]) or not told[-1].startswith(f"overlaps · pose {k} · {want}"):
            fail(f"told: at pose {k} the console says {said}, not `overlaps · pose {k} · {want}`")
    for k, said in got["frames"]:
        want = pairs(frames[k - 1][lig], frames[k - 1][~lig], list("NCC") * 30)
        if not (told := [line for line in said if line.startswith("overlaps · ")]) or f"frame {k} · {want}" not in told[-1]:
            fail(f"told: at frame {k} the console says {said}, not `overlaps · frame {k} · {want}`")
    if red["still"][0] < 30:
        fail(f"told: once the film stops its overlaps are not drawn: {red['still'][0]} red pixels")
    if red["playing"][0] < 30 and not re.search("overlaps.* not drawn", red["playing"][1]):
        fail(f"told: as the film plays its overlaps are not drawn, and png does not say so: {red['playing'][1]!r}")
    if got["alone"] >= 10 and got["with"] < .6 * got["alone"]:
        fail(f"told: with overlaps on, a film of {MANY:,} atoms shows {got['with']} frames in the time of {got['alone']}")
    print(f"told: {got['poses'][0][1]}; a film shows {got['with']} frames with overlaps on, {got['alone']} without", flush=True)


def check(gates) -> None:
    folder = Path(tempfile.mkdtemp(prefix="vitrall-told-"))
    try:
        near, zinc = made_structures(folder)
        frames, lig = made_run(folder)
        poses, receptor, elements = made_docking(folder)
        made_film(folder)
        shown = [("tryp", PDB / "3PTB.pdb"), ("lyso", PDB / "2VB1.cif"), ("nmr", PDB / "1L2Y.pdb"), ("dna", PDB / "1BNA.pdb"),
                 ("apo", folder / "apo.pdb"), ("gone", folder / "gone.pdb"), ("pair", folder / "pair.pdb")]
        options = [word for name in ("md", "film") for word in ("--trajectory", f"{name}={folder / name}.parm7,{folder / name}.nc")]
        options += ["--poses", f"dock={folder / 'bare.pdbqt'},{folder / 'made.sdf'}"]
        with gates.served_view(shown, tuple(options)) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

            def say(*lines: str) -> list[str]:
                done = vitrall("cmd", stdin="\n".join(lines) + "\n")
                if done.returncode:
                    fail(f"told: {lines}: {done.stderr.strip()!r}")
                return done.stdout.splitlines()

            check_hydrogens(say)
            check_selections(vitrall, say)
            check_rmsd(say, frames, lig)
            check_focus(say, near, zinc)
            check_drawn(say, frames, lig)
        check_page(gates, folder, options, poses, receptor, elements, frames, lig)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print("told: what hydrogens were placed, a missing 'and', the fit of an RMSD, the overlaps of what is seen, what is beside a ligand")
