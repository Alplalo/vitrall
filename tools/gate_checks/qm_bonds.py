"""The gate `qm_bonds [FILE...]`: the bonds drawn in a QM calculation, which are found by distance.

Two atoms are bonded when closer than 1.15 times the sum of their covalent radii, Cordero's of 2008 for every element up
to radon. Two metals side by side are a contact: listed apart, not drawn as a bond, and said (at opening in the Console,
beside the box of the Orbital section, by `bonds`, with a figure saved). `bonds metal-metal on` draws them, off leaves
them out again, giving the very picture back, also at another step of an optimization; the choice holds in the scenes
opened next. A bond of a metal to any other element stays a bond, but to the atom between two it holds, neither carbons nor
hydrogens, of another element than that atom and nearer: a carboxylate's carbon, a nitrate's nitrogen. `bonds caption` gives a sentence for the caption, true
of what is drawn. A calculation without two metals together has none of this, and its scene is what it was.

On molecules made here and on the files given, whose pairs are worked out here too."""
from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .driven_page import drive
from .gbw import orca_file
from .orca_steps import geometries
from .pieces import Say

BOHR = 0.529177210903
# H to Rn, Å: Cordero et al., Dalton Trans. 2008, 2832 (sp3 carbon; Mn, Fe and Co of low spin).
CORDERO = """0.31 0.28 1.28 0.96 0.84 0.76 0.71 0.66 0.57 0.58 1.66 1.41 1.21 1.11 1.07 1.05 1.02 1.06 2.03 1.76 1.70
1.60 1.53 1.39 1.39 1.32 1.26 1.24 1.32 1.22 1.22 1.20 1.19 1.20 1.20 1.16 2.20 1.95 1.90 1.75 1.64 1.54 1.47 1.46
1.42 1.39 1.45 1.44 1.42 1.39 1.39 1.38 1.39 1.40 2.44 2.15 2.07 2.04 2.03 2.01 1.99 1.98 1.98 1.96 1.94 1.92
1.92 1.89 1.90 1.87 1.87 1.75 1.70 1.62 1.51 1.44 1.41 1.36 1.36 1.32 1.45 1.46 1.48 1.40 1.50 1.50"""
SYMBOLS = ("X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr "
           "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu "
           "Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn").split()
NOT_METALS = {*"H He B C N O F Ne Si P S Cl Ar Ge As Se Br Kr Sb Te I Xe At Rn".split()}
S = 1.7371  # Å: a sulfur 2.2 Å from each of two irons 2.7 Å apart
# Name: the atoms (Å), the bonds, the metal pairs, what is said of them.
MADE = {
    "iron": ([("Fe", 1.35, 0, 0), ("Fe", -1.35, 0, 0), ("S", 0, S, 0), ("S", 0, -S, 0), ("O", 2.84, 0, 1.49),
              ("H", 3.74, 0, 1.81)], [(0, 2), (0, 3), (0, 4), (1, 2), (1, 3), (4, 5)], [(0, 1)],
             "1 Fe-Fe contact", "2.70 Å"),
    "mixed": ([("Fe", 0, 0, 1.35), ("Mo", 0, 0, -1.35), ("Fe", 0, 2.60, 2.08), ("S", S, 0, 0)],
              [(0, 3), (1, 3)], [(0, 1), (0, 2)], "2 metal-metal contacts", "2.70 Å"),
    "heavy": ([("La", 0, 0, 0), ("O", 0, 0, 2.90), ("Pt", 9, 0, 0), ("O", 9, 0, 2.40), ("Cs", 0, 9, 0),
               ("Cl", 0, 9, 3.6)], [(0, 1), (4, 5)], [], None, None),
    # A calcium's acetate and a lanthanum's nitrate, held by their oxygens alone.
    "between": ([("Ca", 0, 0, 0), ("O", 2.194, 1.093, 0), ("O", 2.194, -1.093, 0), ("C", 2.8, 0, 0), ("C", 4.3, 0, 0),
                 ("La", 0, 12, 0), ("O", 2.37, 13.09, 0), ("O", 2.37, 10.91, 0), ("N", 3, 12, 0), ("O", 4.25, 12, 0)],
                [(0, 1), (0, 2), (1, 3), (2, 3), (3, 4), (5, 6), (5, 7), (6, 8), (7, 8), (8, 9)], [], None, None),
    # What stays: an allyl's middle carbon, a carbon nearer than the nitrogens beside it, a nitrogen between nitrogens, a
    # thiophene's sulfur between its carbons, a borohydride's boron between its hydrogens.
    "beside": ([("Pd", 0, 0, 0), ("C", 1.75, 1.2, 0), ("C", 2.3, 0, .6), ("C", 1.75, -1.2, 0),
                ("La", 0, 12, 0), ("C", 2.2, 12, 0), ("N", 2.88, 13.13, 0), ("N", 2.88, 10.87, 0),
                ("La", 0, 24, 0), ("N", 2.37, 25.09, 0), ("N", 3, 24, 0), ("N", 2.37, 22.91, 0),
                ("Pd", 0, 36, 0), ("C", 1.75, 37.2, 0), ("S", 2.3, 36, .9), ("C", 1.75, 34.8, 0),
                ("Zr", 0, 48, 0), ("H", 1.75, 49, 0), ("B", 2.35, 48, 0), ("H", 1.75, 47, 0)],
               [(0, 1), (0, 2), (0, 3), (1, 2), (2, 3), (4, 5), (4, 6), (4, 7), (5, 6), (5, 7), (8, 9), (8, 10), (8, 11),
                (9, 10), (10, 11), (12, 13), (12, 14), (12, 15), (13, 14), (14, 15), (16, 17), (16, 18), (16, 19), (17, 18),
                (18, 19)], [], None, None),
}

PANEL = """
const row = $("metal-metal-row"), box = $("metal-metal"), states = [];
const state = () => [shows("metal-metal-row"), box.checked, row.textContent.trim().replace(/\\s+/g, " ")];
const lines = () => [...$("console-log").children].map((c) => c.textContent);
await until("the orbital", () => /atoms|orbital/.test($("status").textContent) && shows("orbital"));
await sleep(300);
states.push(state());
if (shows("metal-metal-row")) {
  box.click();
  states.push(state());
  box.click();
  states.push(state());
}
/** Whether a key pressed there is left to the control, instead of being one of the view's own keys. */
const left = (el, key) => {
  el.focus();
  return el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};
const said = lines(), keys = {}, percents = [];
if (shows("playback")) {
  const box = $("lobes-translucent"), slider = $("lobes-opacity");
  const percent = () => percents.push($("lobes-opacity-row").textContent.match(/\\d+%/)?.[0] ?? null);
  if (!box.checked) box.click();
  percent();
  slider.value = "80";
  slider.dispatchEvent(new Event("input", { bubbles: true }));
  slider.dispatchEvent(new Event("change", { bubbles: true }));
  percent();
  keys.boxes = [left(box, " "), left($("metal-metal"), " ")];
  keys.slider = [left(slider, "ArrowLeft"), left(slider, "ArrowRight")];
  keys.frame = [left($("frame"), "ArrowLeft"), left($("play"), "ArrowRight"), left(box, "ArrowLeft")];
}
seen({ states, lines: said, keys, percents });
"""


def molden(atoms: list[tuple]) -> str:
    """A Molden file of these atoms, an s function on each: an orbital apiece, half of them full."""
    n = len(atoms)
    lines = ["[Molden Format]", "[Title]", " made", "[Atoms] Angs"]
    lines += [f"{s} {k} {SYMBOLS.index(s)} {x:.6f} {y:.6f} {z:.6f}" for k, (s, x, y, z) in enumerate(atoms, 1)]
    lines += ["[GTO]"]
    for k in range(1, n + 1):
        lines += [f"{k} 0", "s 1 1.0", " 0.4 1.0", ""]
    lines += ["[MO]"]
    for k in range(n):
        lines += [f"Sym= {k + 1}a", f"Ene= {k - n / 2:.3f}", "Spin= Alpha", f"Occup= {2.0 if k < n // 2 else 0.0}"]
        lines += [f"{j + 1} {1.0 if j == k else 0.0}" for j in range(n)]
    return "\n".join(lines) + "\n"


def pairs_of(numbers, positions) -> tuple[set, set]:
    """The bonds and the metal pairs of these atoms (positions in Å), worked out here."""
    import numpy as np
    radii = np.array([0, *map(float, CORDERO.split())])[numbers]
    metal = [SYMBOLS[z] not in NOT_METALS for z in numbers]
    bonds, metals = set(), set()
    for i in range(len(numbers)):
        d = np.linalg.norm(positions[i + 1:] - positions[i], axis=1)
        for j in np.flatnonzero(d < 1.15 * (radii[i] + radii[i + 1:])) + i + 1:
            (metals if metal[i] and metal[j] else bonds).add((i, int(j)))
    joined = {i: {j for pair in bonds if i in pair for j in pair if j != i} for i in range(len(numbers))}

    def between(m: int, x: int) -> bool:
        """Whether x lies between two atoms that the metal m holds nearer."""
        away = float(np.linalg.norm(positions[x] - positions[m]))
        return metal[m] and 1 < sum(
            not metal[y] and SYMBOLS[numbers[y]] not in ("C", "H", SYMBOLS[numbers[x]])
            and float(np.linalg.norm(positions[y] - positions[m])) < away for y in joined[m] & joined[x])
    return {(i, j) for i, j in bonds if not between(i, j) and not between(j, i)}, metals


def check_served(get, name: str) -> tuple[int, int]:
    """The scene's bonds and metal pairs are those worked out here from its atoms: how many of each."""
    import numpy as np
    atoms = json.loads(get(f"/api/scene/{name}")[1])["atoms"]
    want = pairs_of(atoms["elements"], np.array(atoms["positions"]).reshape(-1, 3))
    got = [{tuple(p) for p in np.array(atoms.get(key, []), int).reshape(-1, 2).tolist()}
           for key in ("bonds", "metal_metal")]
    for what, a, b in zip(("bonds", "metal pairs"), got, want):
        if a != b:
            fail(f"qm_bonds: {name}: the {what} are not those of its distances: {sorted(a - b)[:6]} too many, "
                 f"{sorted(b - a)[:6]} missing")
    if ("metal_metal" in atoms) != bool(want[1]):
        fail(f"qm_bonds: {name}: a scene without metal pairs names them")
    return len(want[0]), len(want[1])


def check_view(gates, folder: Path) -> None:
    import numpy as np

    def orange(shot) -> float:
        """How much of the picture has the irons' colour, seen through a rod of glass or solid."""
        r, g, b = (shot[..., k].astype(int) for k in range(3))
        return float(((r - b > 40) & (r - g > 20)).mean())

    flags = [w for n in ("opt", "mixed", "between", "water") for w in ("--orbital", f"{n}={folder / n}" + (
        ".gbw" if n == "opt" else ".molden"))]
    with gates.served_view([], tuple(flags)) as (vitrall, until):
        run, cmd, refused, _ = gates.view_driver(vitrall)
        until("the orbital", lambda: "saved" in run("png first 640 480").stdout, show=lambda: run("bonds").stderr)

        cmd("iso 0.3")  # lobes smaller than the atoms, which would hide the bond

        def picture(name: str, note: str | None):
            said = cmd(f"png {name} 640 480")
            before, path = said.split(" · saved ", 1)
            if (note or "contact") not in before + ("" if note else " contact") or (not note and "contact" in before):
                fail(f"qm_bonds: the answer of a figure is {said!r}; it leaves out {note or 'nothing'}")
            return read_png(Path(path))[..., :3]

        left, drawn = "bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn", \
            "bonds · 7 drawn, 1 Fe-Fe contact (2.70 Å) among them"
        for frame in (2, 1):
            cmd(f"frame {frame}")
            until("the frame", lambda: run("png wait 64 48").returncode == 0, show=lambda: run("bonds").stderr)
            if (said := cmd("bonds")) != left:
                fail(f"qm_bonds: `bonds` says {said!r}, not {left!r}")
            without = picture(f"off{frame}", "1 Fe-Fe contact not drawn")
            if (said := cmd("bonds metal-metal on")) != drawn:
                fail(f"qm_bonds: `bonds metal-metal on` says {said!r}, not {drawn!r}")
            caption = cmd("bonds caption")
            having = picture(f"on{frame}", None)
            moved = float((np.abs(having.astype(int) - without).max(-1) > 40).mean())
            if not (0.002 < moved < 0.12 and orange(having) > orange(without) + 0.002):
                fail(f"qm_bonds: frame {frame}: with the irons' bond {moved:.2%} of the figure changes, and "
                     f"{orange(having) - orange(without):.2%} more has their colour")
            if cmd("bonds metal-metal off") != left:
                fail(f"qm_bonds: `bonds metal-metal off` says {cmd('bonds')!r}, not {left!r}")
            if np.abs(picture(f"back{frame}", "1 Fe-Fe contact not drawn").astype(int) - without).max() > 0:
                fail(f"qm_bonds: frame {frame}: without the irons' bond again, the figure is not the one it was")
        words = ("1.15", "a metal is not joined to the atom between two it holds", "covalent radii", "Cordero", "2008", "low-spin Fe", "Fe-Fe", "2.70 Å")
        for said, last in ((caption, "drawn too"), (cmd("bonds caption"), "not drawn")):
            if any(w not in said for w in (*words, last)) or not said.endswith("."):
                fail(f"qm_bonds: `bonds caption` says {said!r}, without one of {(*words, last)}")
        for line, why in (("bonds metal-metal", "metal-metal on"), ("bonds metal-metal yes", "metal-metal on"),
                          ("bonds Fe", "caption"), ("bonds caption now", "caption")):
            refused(line, why)
        cmd("bonds metal-metal on")
        # The middle of a bond, and whether it is glass: two metals', a calcium's to an oxygen; two carbons'.
        for name, said, middles in (
                ("mixed", "bonds · 4 drawn, 2 metal-metal contacts (2.70 Å) among them", {(0, 1.3, 1.715): True}),
                ("between", "bonds · 10 drawn", {(1.097, .5465, 0): True, (3.55, 0, 0): False}),
                ("water", "bonds · 2 drawn", {})):
            cmd(f"open {name}")
            until(name, lambda: name in cmd("objects") and run("png wait 64 48").returncode == 0,
                  show=lambda: cmd("objects"))
            if cmd("bonds") != said:
                fail(f"qm_bonds: {name}, opened with metal pairs drawn: `bonds` says {cmd('bonds')!r}, not {said!r}")
            for (x, y, z), glass in middles.items():
                cmd("iso 0.3")  # its own, as the first's
                cmd(f"view {x} {y} {z} 0 0 0 1 20")
                shot = read_png(Path(cmd(f"png glass-{name} 800 600 transparent").split(" · saved ", 1)[1]))
                alpha = int(shot[300, 400, 3])
                if not (70 < alpha < 235 if glass else alpha > 250):
                    fail(f"qm_bonds: {name}: the bond whose middle is at {(x, y, z)} is of alpha {alpha} there: a metal's is a rod "
                         "of glass, any other a solid stick")
        if "metal" in cmd("bonds caption") or "contact" in cmd("bonds caption"):
            fail(f"qm_bonds: water's caption speaks of metals: {cmd('bonds caption')!r}")
    print("qm_bonds: the irons' bond drawn and left out, at both steps of an optimization, the picture back as it was; a "
          "metal's bond is glass, a carbon's solid; "
          "figures say what they leave out")


def check(gates, *files: Path) -> None:
    import sys

    import numpy as np
    sys.path.insert(0, str(ROOT / "src"))
    gates.own_import()
    from vitrall.elements import COVALENT_RADII
    from vitrall.readers import orbitals

    want = np.array([*map(float, CORDERO.split())])
    if wrong := [SYMBOLS[z] for z in range(1, 87) if abs(COVALENT_RADII[z] - want[z - 1]) > 1e-9]:
        fail(f"qm_bonds: the covalent radii of {len(wrong)} elements are not Cordero's: {' '.join(wrong[:20])}")
    folder = Path(tempfile.mkdtemp(prefix="vitrall-qm-bonds-"))
    try:
        for name, (atoms, bonds, pairs, _, _) in MADE.items():
            (folder / f"{name}.molden").write_text(molden(atoms))
            here = pairs_of([SYMBOLS.index(a[0]) for a in atoms], np.array([a[1:] for a in atoms], float))
            if here != (set(bonds), set(pairs)):
                fail(f"qm_bonds: this gate's own rule gives {here} for {name}")
        shutil.copy(ROOT / "tests" / "data" / "water_ccpvtz.molden", folder / "water.molden")
        wave = orbitals.read_molden(folder / "iron.molden")
        (folder / "opt.gbw").write_bytes(orca_file(wave, [wave.orbitals]))
        here, symbols = np.array(wave.positions) * BOHR, [a[0] for a in MADE["iron"][0]]
        turned = here @ np.array([[0.8, 0.6, 0], [-0.6, 0.8, 0], [0, 0, 1]])  # another place, the same bonds
        (folder / "opt_trj.xyz").write_text(geometries(symbols, [turned, here], (-2.5, -2.6)))
        gates.bundle()
        say = Say(gates, folder)
        with say.serving(*(f"{n}.molden" for n in (*MADE, "water")), "opt.gbw", *map(str, files)) as (get, _):
            for name in (*MADE, "water", "opt", *(f.stem for f in files)):
                bonds, pairs = check_served(get, name)
                print(f"qm_bonds: {name}: {bonds} bonds" + (f", {pairs} metal-metal apart" if pairs else ""))
        for name, texts in (("opt.gbw", ("1 Fe-Fe contact", "2.70 Å")), ("water.molden", None)):
            with say.serving(name):
                got = drive(gates, say.at, PANEL)
            states, log = got["states"], " | ".join(got["lines"])
            if texts is None:
                if states[0][0] or "contact" in log:
                    fail(f"qm_bonds: {name} speaks of metal contacts: {states}, {log[-300:]!r}")
                continue
            if [s[:2] for s in states] != [[True, False], [True, True], [True, False]] or \
                    ["1 not drawn" in s[2] for s in states] != [True, False, True] or "1 drawn" not in states[1][2]:
                fail(f"qm_bonds: the box of the metal pairs shows {states} as it opens and is ticked twice")
            first = got["lines"][0] if got["lines"] else ""
            if not first.startswith(f"{texts[0]} not drawn") or any(t not in first for t in (
                    texts[1], "bonds metal-metal on")):
                fail(f"qm_bonds: at opening the Console says {got['lines'][:3]}, not first what is left out")
            if "bonds metal-metal on" not in " | ".join(got["lines"][1:]):
                fail(f"qm_bonds: the box sends no `bonds metal-metal on`: {log[-300:]!r}")
            if got["keys"] != {"boxes": [True] * 2, "slider": [True] * 2, "frame": [False] * 3}:
                fail("qm_bonds: with an optimization open, Space belongs to a box in focus and the arrows to a slider "
                     f"other than the frames': left to them {got['keys']}")
            if got["percents"] != ["65%", "80%"]:
                fail(f"qm_bonds: beside the lobes' opacity the panel says {got['percents']}, not 65% then 80%")
        print("qm_bonds: said at opening, and by the box of the Orbital section, only where metals are side by side")
        check_view(gates, folder)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
