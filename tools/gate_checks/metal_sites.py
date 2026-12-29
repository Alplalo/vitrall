"""The gate `metal_sites [FILE...]`: the bonds of the metals of a structure (PDB, mmCIF).

Two metals of one residue (the irons of an Fe4S4) are not bonded. A metal is bonded to other residues as its file
declares: the PDB format's LINK records, mmCIF's _struct_conn; between atoms of one copy of the crystal and of the
alternate location read, 4 Å apart at most, never two metals. A transition metal its file declares no bond of takes the
N, O, S, Se and halogens of other residues closer than 1.15 times the sum of the covalent radii. A carbon that ends its
molecule (carbon monoxide's, cyanide's: bonded to one atom at most, hydrogens apart) it takes as near as that whatever its
file declares, which leaves such bonds out. No metal is joined by distance to the atom between two it holds nearer (a
carboxylate's carbon, a nitrate's nitrogen), in its residue or another; declared, it is. These bonds go apart
from the others (`coordination`), which stay as they were: they join no molecule (`bymol`), and an ion under cartoon is a
ball as before. Whatever list it comes from, a metal's bond is drawn as a rod of glass, what is behind seen through it,
thinner than a stick, from the metal's colour to the other atom's; every other bond is a solid stick. They are drawn too with another object, and in one made of some of the atoms.

On a site made here, written in both formats, on the entries of tests/data and on the files given."""
from __future__ import annotations

import hashlib
import json
import math
import shutil
import tempfile
from pathlib import Path

from .common import ROOT, fail, read_png
from .partial_bonds import FOV
from .pieces import Say
from .qm_bonds import CORDERO, NOT_METALS, SYMBOLS

# The site: residue name, number, then its atoms: name, element, x, y, z (Å) and alternate location.
SITE = [
    ("CYS", 10, [("N", "N", -5.4, 2.7, 0), ("CA", "C", -4.7, 1.4, 0), ("C", "C", -5.5, .1, 0), ("O", "O", -6.7, .1, 0),
                 ("CB", "C", -3.2, 1.55, 0), ("SG", "S", -2.3, 0, 0)]),
    ("SER", 13, [("N", "N", 5.9, 53.2, 0), ("CA", "C", 5.1, 52, 0), ("C", "C", 5.9, 50.7, 0), ("O", "O", 7.1, 50.7, 0),
                 ("CB", "C", 4.2, 52, 1.2), ("OG", "O", 2.8, 52, 1, "A"), ("OG", "O", 2.4, 52, -.6, "B")]),
    ("FES", 101, [("FE1", "FE", 0, 0, 0), ("FE2", "FE", 2.7, 0, 0), ("S1", "S", 1.35, 1.7371, 0),
                  ("S2", "S", 1.35, -1.7371, 0)]),
    ("MG", 102, [("MG", "MG", 0, 12, 0)]), ("MG", 103, [("MG", "MG", 0, 20, 0)]), ("ZN", 104, [("ZN", "ZN", 0, 28, 0)]),
    ("NA", 105, [("NA", "NA", 0, 36, 0)]), ("CA", 106, [("CA", "CA", 0, 44, 0)]), ("K", 107, [("K", "K", 0, 52, 0)]),
    ("HG", 108, [("HG", "HG", 0, 60, 0)]), ("HG", 109, [("HG", "HG", 2.9, 60, 0)]),
    ("LG1", 201, [("O1", "O", 4.7, 0, 0), ("C1", "C", 5.9, .7, 0), ("C2", "C", 7.2, 0, 0)]),
    ("LG2", 202, [("C1", "C", 0, 28, 2.1), ("N1", "N", 0, 28, 3.25)]),
    ("LG3", 203, [("BR", "BR", 2.45, 28, 0), ("C1", "C", 4.3, 28, 0)]),
    *((("HOH", n, [("O", "O", x, y, z)])) for n, x, y, z in (
        (301, 0, 0, 2.15), (302, 2.1, 12, 0), (303, -2.1, 12, 0), (304, 2.1, 20, 0), (305, -2.1, 28, 0), (306, 0, 30.4, 0),
        (307, 2.35, 36, 0), (308, 2.4, 44, 0), (309, 0, 12, -5.5), (310, 0, 68, -2.1), (311, -2, 68, 0))),
    # An iron whose file declares one of its two waters, and not its carbon monoxide.
    ("HEC", 110, [("FE", "FE", 0, 68, 0)]), ("CMO", 204, [("C", "C", 1.8, 68, 0), ("O", "O", 2.95, 68, 0)]),
    # Carbons a metal does not take: between two atoms, too far, near a main-group metal. And a methyl, which it does.
    ("ZN", 111, [("ZN", "ZN", 0, 76, 0)]),
    ("LG4", 205, [("C1", "C", 2.1, 76, 0), ("N2", "N", 2.75, 77.15, 0), ("N3", "N", 2.75, 74.85, 0)]),
    ("CMO", 206, [("C", "C", -2.35, 76, 0), ("O", "O", -3.5, 76, 0)]),
    ("CMO", 207, [("C", "C", 0, 20, 2.2), ("O", "O", 0, 20, 3.35)]),
    ("LG5", 210, [("C1", "C", 0, 28, -2.05), ("H1", "H", 1.03, 28, -2.4), ("H2", "H", -.51, 28.89, -2.4),
                  ("H3", "H", -.51, 27.11, -2.4)]),
    # A calcium and its acetate in one residue, a neodymium by a nitrate, a calcium whose file declares the carbon too.
    ("CAC", 112, [("CA", "CA", 0, 84, 0), ("C1", "C", 2.8, 84, 0), ("O1", "O", 2.194, 85.093, 0),
                  ("O2", "O", 2.194, 82.907, 0), ("C2", "C", 4.3, 84, 0)]),
    ("ND", 113, [("ND", "ND", 0, 92, 0)]),
    ("NO3", 208, [("N", "N", 2.95, 92, 0), ("O1", "O", 2.32, 93.09, 0), ("O2", "O", 2.32, 90.91, 0), ("O3", "O", 4.2, 92, 0)]),
    ("CA", 114, [("CA", "CA", 0, 100, 0)]),
    ("ACT", 209, [("C", "C", 2.8, 100, 0), ("O", "O", 2.194, 101.093, 0), ("OXT", "O", 2.194, 98.907, 0),
                  ("CH3", "C", 4.3, 100, 0)]),
]
# What the files declare: kind (mmCIF's), one atom, the other, and their copies of the crystal.
LINKS = [
    ("metalc", ("SG", 10), ("FE1", 101), 1, 1), ("metalc", ("MG", 102), ("O", 302), 1, 1),
    ("metalc", ("CA", 106), ("O", 308), 1, 2), ("metalc", ("OG", 13, "B"), ("K", 107), 1, 1),
    ("metalc", ("HG", 108), ("HG", 109), 1, 1), ("metalc", ("MG", 102), ("O", 309), 1, 1),
    ("covale", ("O1", 201), ("C1", 201), 1, 1), ("metalc", ("FE1", 101), ("S1", 101), 1, 1),
    ("metalc", ("FE", 110), ("O", 310), 1, 1), *(("metalc", ("CA", 114), (name, 209), 1, 1) for name in ("O", "OXT", "C")),
]
WANT = {(("SG", 10), ("FE1", 101)), (("MG", 102), ("O", 302)), (("FE2", 101), ("O1", 201)), (("ZN", 104), ("O", 305)),
        (("ZN", 104), ("BR", 203)), (("ZN", 104), ("C1", 202)), (("ZN", 104), ("C1", 210)), (("FE", 110), ("O", 310)),
        (("FE", 110), ("C", 204)), (("ND", 113), ("O1", 208)), (("ND", 113), ("O2", 208)), (("CA", 114), ("O", 209)),
        (("CA", 114), ("OXT", 209)), (("CA", 114), ("C", 209))}
INSIDE = {(("FE1", 101), ("S1", 101)), (("FE1", 101), ("S2", 101)), (("FE2", 101), ("S1", 101)), (("FE2", 101), ("S2", 101)),
          (("CA", 112), ("O1", 112)), (("CA", 112), ("O2", 112))}
COPIES = {1: ("1555", "1_555"), 2: ("2655", "2_655")}
# The bonds of these entries of tests/data/pdb, but those of metals to other residues: how many, and their digest.
ENTRIES = {
    "1BNA": (544, "3d5d10fba766c6db"), "1L2Y": (310, "1cfbdf159341ecae"),
    "2VB1": (2044, "1e9d385aaa5e9138"), "3PTB": (1675, "88a58876052d58d9"),
    "4HHB": (4716, "b92fd2427ffb9fa1"), "6LU7": (2472, "23e5d82e18b7965c"),
}


def rows() -> list[tuple]:
    """The site's atoms: name, element, x, y, z, alternate location, residue name and number."""
    return [(*(*a, "")[:6], name, number) for name, number, atoms in SITE for a in atoms]


def write_pdb(path: Path, links=LINKS) -> None:
    named = {number: name for name, number, _ in SITE}

    def end(name: str, number: int, alt: str = "") -> str:
        element = next(a[1] for a in rows() if (a[0], a[7]) == (name, number))
        return f"{name.ljust(4) if len(element) == 2 else (' ' + name).ljust(4)}{alt or ' '}{named[number]:>3} A{number:4d} "
    lines = [f"LINK        {end(*a)}               {end(*b)}  {COPIES[p][0]:>6} {COPIES[q][0]:>6}  2.00"
             for _, a, b, p, q in links]
    for k, (name, element, x, y, z, alt, _, number) in enumerate(rows(), 1):
        lines.append(f"{'ATOM  ' if number < 100 else 'HETATM'}{k:5d} {end(name, number, alt)}   {x:8.3f}{y:8.3f}{z:8.3f}"
                     f"  1.00 10.00          {element:>2}")
    path.write_text("\n".join([*lines, "END", ""]))


def write_cif(path: Path, links=LINKS) -> None:
    """The same in mmCIF, whose own (label) chains and numbers are not the authors', those the PDB format has."""
    named = {number: (name, f"L{k}") for k, (name, number, _) in enumerate(SITE)}
    atom = ("group_PDB id type_symbol label_atom_id label_alt_id label_comp_id label_asym_id label_seq_id pdbx_PDB_ins_code "
            "Cartn_x Cartn_y Cartn_z auth_seq_id auth_comp_id auth_asym_id auth_atom_id pdbx_PDB_model_num").split()
    side = "label_asym_id label_comp_id label_seq_id label_atom_id auth_asym_id auth_comp_id auth_seq_id symmetry".split()
    conn = ["id", "conn_type_id", *(f"ptnr{p}_{tag}" for p in (1, 2) for tag in side),
            *(f"pdbx_ptnr{p}_{tag}" for p in (1, 2) for tag in ("label_alt_id", "PDB_ins_code"))]
    lines = ["data_SITE", "loop_", *(f"_atom_site.{tag}" for tag in atom)]
    for k, (name, element, x, y, z, alt, residue, number) in enumerate(rows(), 1):
        seq = number - 5 if number < 100 else "."
        lines.append(f"{'ATOM' if number < 100 else 'HETATM'} {k} {element} {name} {alt or '.'} {residue} {named[number][1]} "
                     f"{seq} ? {x} {y} {z} {number} {residue} A {name} 1")
    lines += ["#", "loop_", *(f"_struct_conn.{tag}" for tag in conn)]
    for k, (kind, a, b, p, q) in enumerate([*links, ("hydrog", ("O", 303), ("MG", 102), 1, 1)], 1):
        ends = []
        for (name, number, *_), copy in ((a, p), (b, q)):
            ends += [named[number][1], named[number][0], number - 5 if number < 100 else ".", name, "A", named[number][0], number,
                     COPIES[copy][1]]
        alts = [w for e in (a, b) for w in (e[2] if len(e) > 2 else "?", "?")]
        lines.append(" ".join(map(str, [f"{kind}{k}", kind, *ends, *alts])))
    path.write_text("\n".join([*lines, "#", ""]))


def served(get, name: str) -> tuple[dict, dict]:
    from vitrall import scene
    status, body = get(f"/api/scene/{name}")
    if status != 200:
        fail(f"metal_sites: the scene {name} answers {status}: {body[:300]!r}")
    return scene.decode(body)


def pairs(header: dict, arrays: dict, which: str) -> set:
    """The pairs of that list with a metal, by their atoms' names and residue numbers and chains."""
    def label(k: int) -> tuple:
        r = arrays["residue_index"][k]
        return (header["names"]["atoms"][arrays["atom_names"][k]], int(arrays["residue_numbers"][r]),
                header["names"]["chains"][arrays["residue_chains"][r]])
    metal = [SYMBOLS[z] not in NOT_METALS for z in arrays["elements"]]
    listed = arrays[which].reshape(-1, 2).tolist() if which in arrays else []
    if which == "coordination" and any(not (i < j < len(metal)) or metal[i] == metal[j] for i, j in listed):
        fail("metal_sites: a pair of `coordination` is not of a metal and another element, the lower index first")
    return {frozenset((label(i), label(j))) for i, j in listed if metal[i] or metal[j]}


def check_site(name: str, header: dict, arrays: dict, want: set) -> None:
    for which, wanted in (("coordination", want), ("bonds", INSIDE)):
        got, wanted = pairs(header, arrays, which), {frozenset((*end, "A") for end in pair) for pair in wanted}
        if got != wanted:
            fail(f"metal_sites: {name}: in `{which}` the metals have {sorted(map(sorted, got - wanted))[:5]} too many, "
                 f"{sorted(map(sorted, wanted - got))[:5]} missing")


def by_distance(arrays: dict, said: set) -> set:
    """The pairs by distance, worked out here, of the transition metals not in `said`: indices, the metal first."""
    import numpy as np
    z, at, residue = arrays["elements"].astype(int), arrays["positions"].astype(float), arrays["residue_index"]
    radii = np.array([0, *map(float, CORDERO.split())])
    donor = np.isin(z, [SYMBOLS.index(s) for s in "N O F S Cl Se Br I".split()])
    out = set()
    for i in np.flatnonzero(np.isin(z, [*range(21, 31), *range(39, 49), *range(57, 81)])).tolist():
        if i not in said:
            d = np.linalg.norm(at - at[i], axis=1)
            limit = 1.15 * (radii[z[i]] + radii[np.minimum(z, 86)])
            out |= {(i, j) for j in np.flatnonzero(donor & (d < limit) & (residue != residue[i])).tolist()}
    return out


def digest(arrays: dict) -> tuple[int, str]:
    listed = arrays["bonds"].reshape(-1, 2)
    return len(listed), hashlib.sha256(listed.astype("<u4").tobytes()).hexdigest()[:16]


def check_view(gates, folder: Path) -> None:
    import numpy as np
    water = ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb"
    with gates.served_view([("site", folder / "site.pdb"), ("mini", water)]) as (vitrall, until):
        run, cmd, _, _ = gates.view_driver(vitrall)
        until("the site", lambda: "saved" in run("png first 640 480").stdout, show=lambda: run("objects").stderr)
        cmd("show all")  # ions and waters too
        pixels = 450 / math.tan(math.radians(FOV) / 2) / 24  # an Å, at the target's distance

        def picture(x: float, y: float):
            """The figure with that place in its middle, and what it has at another, Å from there."""
            cmd(f"view {x} {y} 0 0 0 0 1 24")
            shot = read_png(Path(cmd("png shot 1200 900 transparent").split(" · saved ", 1)[1]))
            return shot, lambda px, py: shot[int(round(450 - (py - y) * pixels)), int(round(600 + (px - x) * pixels))]

        def expect(when: str, *places) -> None:
            """Each place (x, y) has glass (True), of that colour when one is said, a solid stick ("solid") or nothing."""
            shots = {}
            for what, x, y, on, colour in places:
                centre = (1.2, 0) if y < 5 else (0, y)
                if centre not in shots:
                    shots[centre] = picture(*centre)[1]
                r, g, b, alpha = (int(v) for v in shots[centre](x, y))
                found = "solid" if alpha > 250 else 70 < alpha < 235 or (False if alpha < 10 else alpha)
                if found != on:
                    says = {True: "glass", False: "nothing", "solid": "a solid stick"}
                    fail(f"metal_sites: {when}: where {what} is there is {says.get(found, f'something of alpha {alpha}')}, not {says[on]}")
                if on and colour == "orange" and not (r - b > 50 and r - g > 25) or \
                        on and colour == "yellow" and not (g - b > 60 and abs(r - g) < 90):
                    fail(f"metal_sites: {when}: {what} has not its atom's colour: {(r, g, b)}")

        sticks = [("the cysteine's half of S-Fe", -1.6, 0, True, "yellow"), ("the iron's half of S-Fe", -.75, 0, True, "orange"),
                  ("the bond of Fe2 to the ligand's O, by distance,", 3.3, 0, True, "orange"),
                  ("the iron's bond to a sulphur of its own residue", .78, 1.0036, True, None),
                  ("a bond of the two irons", 1.35, 0, False, None), ("the declared Mg-O", 1.05, 12, True, None),
                  ("a Mg-O not declared", -1.05, 12, False, None), ("Zn-O", -1.05, 28, True, None),
                  ("Zn-Br", 1.65, 28, True, None), ("the ligand's C-O", 5.3, .35, "solid", None),
                  ("the ligand's C-C", 6.55, .35, "solid", None)]
        for style in ("ballstick", "licorice"):
            cmd(f"style {style}")
            expect(f"in {style}", *sticks)
        thick = {}
        shot, _ = picture(1.2, 0)
        solid = shot[..., 3] > 60
        for what, x in (("coordination", -.9), ("a bond", 6.6)):
            column = int(round(600 + (x - 1.2) * pixels))
            row = 450 if x < 0 else int(round(450 - .32 * pixels))
            thick[what] = int(solid[row - 40:row + 40, column].sum())
        slope = 1 / math.cos(math.atan2(.7, 1.3))
        if not .4 < thick["coordination"] / (thick["a bond"] / slope) < .8:
            fail(f"metal_sites: in licorice, a metal's bond is {thick['coordination']} pixels thick, any other "
                 f"{thick['a bond'] / slope:.0f}: a rod is clearly thinner, and seen")
        for line, count in (("resn LG1", 3), ("resn FES", 4), ("resn MG", 2), ("resi 302", 1)):
            if not cmd(f"select bymol {line}").startswith(f"select · {count} atom"):
                fail(f"metal_sites: `select bymol {line}` answers {cmd(f'select bymol {line}')!r}, not {count} atoms: a metal's "
                     "bond joins no molecules")
        cmd("select none")
        clear = lambda: int(picture(1.2, 0)[1](-1.3, 0)[3])
        whole = clear()
        cmd("opacity 40, resn FES")
        faint = clear()
        cmd("undo")
        cmd("hide resn FES")
        none = clear()
        cmd("undo")
        if not (faint < whole - 30 and faint > 10 and none == 0 and clear() == whole):
            fail(f"metal_sites: a rod's alpha is {whole}, {faint} with its metal at 40%, {none} with it hidden and {clear()} shown again")
        cmd("style cartoon")
        shot, _ = picture(0, 12)
        ball = int((shot[370:530, 600, 3] > 127).sum())
        if abs(ball - 2 * .28 * 1.73 * pixels) > 4:
            fail(f"metal_sites: under cartoon the ion Mg is {ball} pixels across, not the ball of {2 * .28 * 1.73 * pixels:.0f}")
        cmd("style licorice")
        cmd("add mini")
        until("both objects", lambda: "mini" in cmd("objects") and run("png wait 64 48").returncode == 0)
        cmd("hide object mini")
        expect("with another object", *sticks)
        cmd("object part = resn FES or resn LG1 or resn MG or resi 302")
        cmd("hide object site")
        cmd("show object part")
        expect("in an object made of some atoms", ("the cysteine's half of S-Fe", -1.6, 0, False, None), *sticks[2:6], *sticks[-2:])
    print("metal_sites: rods of glass, in their atoms' colours, alone, with another object and in a part; no molecule "
          "joined by them")


def check(gates, *files: Path) -> None:
    gates.own_import()
    folder = Path(tempfile.mkdtemp(prefix="vitrall-metals-"))
    data = ROOT / "tests" / "data" / "pdb"
    try:
        write_pdb(folder / "site.pdb")
        write_cif(folder / "sitecif.cif")
        write_pdb(folder / "bare.pdb", links=[])
        for f in ("4HHB", "3PTB"):
            text = (data / f"{f}.pdb").read_text()
            (folder / f"{f}bare.pdb").write_text("".join(x for x in text.splitlines(True) if not x.startswith("LINK")))
            shutil.copy(data / f"{f}.cif", folder / f"{f}cif.cif")
        gates.bundle()
        say = Say(gates, folder)
        entries = [data / f"{entry}.pdb" for entry in ENTRIES]
        with say.serving("site.pdb", "sitecif.cif", "bare.pdb", "4HHBbare.pdb", "3PTBbare.pdb", "4HHBcif.cif", "3PTBcif.cif",
                         *map(str, entries), *map(str, files)) as (get, _):
            for name in ("site", "sitecif"):
                check_site(name, *served(get, name), WANT)
            undeclared = {(a, b) for a, b in WANT if a not in (("MG", 102), ("CA", 114))} | \
                {(("FE1", 101), ("O", 301)), (("FE", 110), ("O", 311))}
            check_site("without its LINK records", *served(get, "bare"), undeclared)
            for entry in entries:
                header, arrays = served(get, entry.stem)
                if ENTRIES.get(entry.stem) != digest(arrays):
                    fail(f"metal_sites: the bonds of {entry.stem} are not those it had: {digest(arrays)}")
            for entry, bonds, bare in (("4HHB", 4, 4), ("3PTB", 6, 0)):
                sets = {n: pairs(*served(get, n), "coordination") for n in (entry, f"{entry}cif", f"{entry}bare")}
                if [len(s) for s in sets.values()] != [bonds, bonds, bare] or sets[entry] != sets[f"{entry}cif"]:
                    fail(f"metal_sites: {entry}: its metals have {[len(s) for s in sets.values()]} bonds to other residues as "
                         f"PDB, as mmCIF and without what it declares; {bonds}, the same {bonds} and {bare} are right")
            for f in files:
                header, arrays = served(get, f.stem)
                listed = {(i, j) for i, j in arrays.get("coordination", arrays["bonds"][:0]).reshape(-1, 2).tolist()}
                own = {tuple(sorted(p)) for p in by_distance(arrays, set())}
                print(f"metal_sites: {f.stem}: {len(listed)} bonds of metals to other residues, {len(own)} by distance alone")
        print("metal_sites: the site's bonds, declared and by distance, the same in both formats; every other bond as it was")
        check_view(gates, folder)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
