"""The gate `foreign`: files as other programs write them, read for what they hold. All are made here, but for public entries.

MOL2: the elements of the types of SYBYL and of force fields, and a residue's number in its substructure's name; an mmCIF of several
data blocks, one structure, and another state of it a model; the points of a force field that are no atom, without an element, drawn
nowhere and near nothing, and each water with its two bonds; ORCA's Molden files, against the functions computed here and PySCF's."""
from __future__ import annotations

import json
import math
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail
from .said import read

PDB = ROOT / "tests" / "data" / "pdb"
NUMBER = {"X": 0, "H": 1, "C": 6, "N": 7, "O": 8, "F": 9, "Na": 11, "P": 15, "S": 16, "Cl": 17, "Ca": 20, "Fe": 26, "Co": 27, "Zn": 30,
          "Br": 35, "Cd": 48, "I": 53, "Os": 76}

# Molecules of one MOL2: residues of atoms, each its name, its type and what it is.
TYPES = {
    "GAFF": {"LIG": "C1 c3 C,C2 ca C,C3 cd C,C4 ce C,C5 cs C,C6 cu C,H1 ho H,H2 hc H,H3 hn H,H4 hs H,N1 na N,N2 nb N,N3 nd N,N4 ni N,N5 no N,"
                    "O1 os O,O2 oh O,P1 pb P,S1 ss S,CLAA cl Cl,BRAB br Br,F1 f F,I1 i I,X9 ca C,X8 os O"},
    "SYBYL": {"LIG": "C1 C.3 C,N1 N.pl3 N,O1 O.co2 O,H1 H H,CL1 Cl Cl,S1 S.o2 S,D1 Du X,L1 LP X,CL2 CL Cl", "CA": "CA Ca Ca", "OS": "M1 Os Os", "B12": "CO Co.oh Co"},
    "symbols": {"LIG": "X1 Cd Cd,X2 Cl Cl,X3 O O,X4 C C,X5 H H"},
    "Amber": {"GLU": "N N N,CA XC C,HA H1 H,CB 2C C,CD CO C,OE1 O2 O,H H H", "HID": "ND1 NA N,NE2 NB N,CE1 CR C,CD2 CV C,CG CC C,HB2 HC H",
              "ASN": "CB 6N C,CA TA C", "HEM": "FE FE Fe,NA NP N,CHA CD C", "MET": "SD S S", "Na+": "Na+ Na+ Na", "Cl-": "Cl- Cl- Cl",
              "ZN": "ZN Zn2+ Zn", "CA": "CA C0 Ca", "WAT": "O OW O,H1 HW H,H2 HW H,EPW EP X", "SOD": "SOD IP Na"},
    "lipids": {"PC": "N31 nA N,P31 pA P,O31 oS O,C1 cA C,H1A hA H", "DOPC": "C21 CL C,O22 OBL O,C22 CTL2 C,H2R HAL2 H"},
    "GLYCAM": {"4GB": "C1 Cg C,O5 Os O,O6 Oh O,H6O Ho H,H1 H1 H,S6 Sm S,N2 Ng N"},
    "OPLS": {"CYS": "N opls_238 N,CA opls_224 C,HA opls_140 H,SG opls_200 S,O opls_236 O"},
}


def mol2(name: str, residues, bonds=()) -> str:
    """A molecule: residues, (id, substructure's name, [(atom's name, its type, x, y, z)])."""
    atoms = [(number, called, *atom) for number, called, own in residues for atom in own]
    out = ["@<TRIPOS>MOLECULE", name, f"{len(atoms)} {len(bonds)} {len(residues)}", "SMALL", "USER_CHARGES", "", "@<TRIPOS>ATOM"]
    out += [f"{k} {atom} {x:.4f} {y:.4f} {z:.4f} {kind} {number} {called} 0.0000" for k, (number, called, atom, kind, x, y, z) in enumerate(atoms, 1)]
    return "\n".join([*out, "@<TRIPOS>BOND", *(f"{k} {i + 1} {j + 1} 1" for k, (i, j) in enumerate(bonds, 1))]) + "\n"


def elements(folder: Path) -> None:
    from vitrall.readers import poses
    text, want = "", {}
    for title, residues in TYPES.items():
        own = [(name, [spec.split() for spec in specs.split(",")]) for name, specs in residues.items()]
        text += mol2(title, [(k, name, [(a, kind, 3.0 * i, 3.0 * k, 0) for i, (a, kind, _) in enumerate(atoms)]) for k, (name, atoms) in enumerate(own, 1)])
        want[title] = [(name, *atom) for name, atoms in own for atom in atoms]
    (folder / "types.mol2").write_text(text)
    for pose in poses.read_poses(folder / "types.mol2"):
        for z, (residue, atom, kind, element) in zip(pose.structure.elements.tolist(), want[pose.title], strict=True):
            if z != NUMBER[element]:
                fail(f"foreign: in a MOL2 of {pose.title} types, atom {atom} of {residue}, of type {kind}, is element {z}, not {element}")


def names(folder: Path) -> None:
    from vitrall import formats
    path = folder / "names.mol2"

    def told(residues, bonds=()) -> tuple[list[tuple[str, int, str]], np.ndarray, np.ndarray]:
        path.write_text(mol2("made", residues, bonds))
        s = formats.load(path)
        codes = s.insertions.tolist() if s.insertions is not None else [""] * len(s.residue_names)
        return list(zip(s.residue_names.tolist(), s.residue_numbers.tolist(), codes, strict=True)), s.categories(), s.residue_index

    def made(called: str, atoms: str):
        return called, [(atom, atom[0], 4.0 * k, 0, 0) for k, atom in enumerate(atoms.split())]

    for entry in ("3PTB", "1BNA"):  # as Open Babel and PyMOL write them: ILE16, GLY184A, DC3, HOH401
        atoms, at = read(PDB / f"{entry}.pdb")
        true = formats.load(PDB / f"{entry}.pdb")
        residues, want, previous = [], [], None
        for (_, residue, number, name), (x, y, z) in zip(atoms, at.tolist()):
            if (residue, number) != previous:
                previous = residue, number
                residues.append((len(residues) + 1, residue + number, []))
                code = number.lstrip("-0123456789")
                want.append((residue + number, len(residues), "") if residue == "BEN" else (residue, int(number.removesuffix(code)), code))
            residues[-1][2].append((name, "C.3" if name[0] == "C" and residue != "CA" else {"CA": "Ca"}.get(residue, name[0]), x, y, z))
        got, kinds, _ = told(residues, true.bonds.tolist())
        if wrong := [(g, w) for g, w in zip(got, want, strict=True) if g != w]:
            fail(f"foreign: a residue of {entry} in a MOL2 is {wrong[0][0]}, not {wrong[0][1]}")
        if (kinds != true.categories()).any():
            k = int(np.flatnonzero(kinds != true.categories())[0])
            fail(f"foreign: atom {atoms[k]} of {entry} is of kind {kinds[k]} in a MOL2, {true.categories()[k]} in its PDB")

    sugar = "P C1' C3' C4' O3'"
    whole = [made(*r) for r in (("DA5", sugar), ("DA", sugar), ("DC3", sugar), ("TIP3", "OH2 H1 H2"), ("NH2", "N"), ("LIG1", "C1 C2"), ("UNL1", "C1 N1"),
                                ("B12", "C1 N1"), ("A23", sugar), ("CO3", "C O1 O2 O3"), ("G39", "C1 O1"), ("ALA", "N CA C O"))]
    got, *_ = told([(k + 5, *r) for k, r in enumerate(whole)])
    if got != [(name, k + 5, "") for k, (name, _) in enumerate(whole)]:
        fail(f"foreign: names that hold no number are {got}")
    mixed = [made(*r) for r in (("ALA7", "N CA C O"), ("GLY-1", "N CA C O"), ("UNL1", "C1 N1"), ("B12", "C1 N1"), ("CO3901", "C O1 O2 O3"), ("RG108", "C1 N1"),
                                ("A23902", sugar), ("TIP3401", "OH2 H1 H2"), ("Cl-402", "Cl-"), ("DA5", sugar))]
    got, *_ = told([(k + 50, *r) for k, r in enumerate(mixed)])
    want = [("ALA", 7, ""), ("GLY", -1, ""), *((mixed[k][0], k + 50, "") for k in range(2, 7)), ("TIP3", 401, ""), ("Cl-", 402, ""), ("DA", 5, "")]
    if wrong := [(g, w) for g, w in zip(got, want, strict=True) if g != w]:
        fail(f"foreign: beside a residue called ALA7, one is {wrong[0][0]}, not {wrong[0][1]}")


class Cif:
    """An entry's mmCIF: the tags and rows of its _atom_site, and the text of another category."""

    def __init__(self, entry: str) -> None:
        self.text = (PDB / f"{entry}.cif").read_text()
        body = self.text[self.text.index("_atom_site.group_PDB"):].split("\n#", 1)[0].splitlines()
        self.tags = [line.strip() for line in body if line.startswith("_atom_site.")]
        self.rows = [line.split() for line in body[len(self.tags):] if line.strip()]
        self.at = {tag.removeprefix("_atom_site."): k for k, tag in enumerate(self.tags)}

    def of(self, row: list[str], tag: str) -> str:
        return row[self.at[tag]]

    def category(self, name: str) -> str:
        return next(part for part in self.text.split("\n#") if f"\n_{name}." in part).strip()

    def block(self, name: str, rows, *more: str) -> str:
        return "\n#\n".join([f"data_{name}", *more, "\n".join(["loop_", *self.tags, *(" ".join(row) for row in rows)])]) + "\n#\n"


def key(place) -> tuple:
    return tuple(round(float(x), 2) for x in place)


def blocks(folder: Path) -> None:
    from vitrall import formats
    path = folder / "blocks.cif"

    def load(what: str, text: str, atoms: int, models: int = 1, unread=None):
        path.write_text(text)
        try:
            s = formats.load(path)
        except Exception as error:  # noqa: BLE001
            fail(f"foreign: an mmCIF of {what}: {type(error).__name__}: {error}")
        if (s.atom_count, s.extra.get("models", 1), s.extra.get("unread")) != (atoms, models, unread):
            fail(f"foreign: an mmCIF of {what}: {s.atom_count} atoms, {s.extra.get('models')} models, unread {s.extra.get('unread')}, not {atoms}, {models}, {unread}")
        return s

    def pairs(s, which: str) -> set:
        own = getattr(s, which)
        return {frozenset((key(s.positions[i]), key(s.positions[j]))) for i, j in (own if own is not None else ())}

    def cell(a: float) -> str:
        return "\n".join(f"_cell.{tag} {v}" for tag, v in zip(("length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"), (a, 50, 60, 90, 90, 90)))

    tryp = Cif("3PTB")
    ligand = [row for row in tryp.rows if tryp.of(row, "auth_comp_id") == "BEN"]
    receptor = [row for row in tryp.rows if row not in ligand]
    n = len(tryp.rows)
    first, second = tryp.block("rec", receptor, cell(41), "_struct.title 'the receptor'", tryp.category("struct_conn")), tryp.block("lig", ligand, cell(42), "_struct.title 'the ligand'")
    true = formats.load(PDB / "3PTB.cif")
    for what, text in (("a ligand and its receptor", second + first), ("a receptor and its ligand", first + second)):
        s = load(f"{what} in two blocks", text, n)
        # The bonds of its calcium are those that its block declares.
        if {key(p) for p in s.positions} != {key(p) for p in true.positions} or any(pairs(s, own) != pairs(true, own) for own in ("bonds", "coordination")):
            fail(f"foreign: {what} in two blocks have other atoms or bonds than in one")
    if s.title != "the receptor" or s.box is None or round(float(s.box[0])) != 41:
        fail(f"foreign: two blocks have the title {s.title!r} and the cell {s.box}, not the first's")
    s = load("a block without atoms before those that have", "data_about\n_struct.title 'no atoms here'\n#\n" + first + second, n)
    if s.title != "the receptor":
        fail(f"foreign: the title of an mmCIF whose first block has no atoms is {s.title!r}, not that of the first that has them")

    moved = [[f"{float(v) + 1:.3f}" if k == tryp.at["Cartn_x"] else v for k, v in enumerate(row)] for row in ligand]
    s = load("a receptor, its ligand and the ligand elsewhere", first + second + tryp.block("lig2", moved), n, models=2)
    if {key(p) for p in s.positions} != {key(p) for p in true.positions}:
        fail("foreign: of two states of a ligand, the first is not the one read")
    load("the other state of a part, first", tryp.block("lig2", moved) + first + second, n, models=2)
    trp = Cif("1L2Y")
    one = sum(trp.of(row, "pdbx_PDB_model_num") == trp.of(trp.rows[0], "pdbx_PDB_model_num") for row in trp.rows)
    many = len({trp.of(row, "pdbx_PDB_model_num") for row in trp.rows})
    load(f"a receptor and a peptide of {many} models", first + trp.block("pep", trp.rows), len(receptor) + one, models=many)
    load("a peptide's models, a block each", "".join(trp.block(f"m{m}", trp.rows[one * m:one * (m + 1)]) for m in range(4)), one, models=4)

    spoilt = [[("?" if k == tryp.at["Cartn_x"] and j == 2 else v) for k, v in enumerate(row)] for j, row in enumerate(ligand)]
    text = first + tryp.block("lig", spoilt)
    load("two blocks, an atom of the second without its x", text, n - 1, unread=[1, text[:text.index("data_lig")].count("\n") + 3 + len(tryp.tags) + 3])
    crambin = Cif("1CBN")  # with its alternate locations, as alone
    alone = formats.load(PDB / "1CBN.cif")
    both = load("a ligand and a protein with alternate locations", second + crambin.block("pro", crambin.rows), len(ligand) + alone.atom_count)
    if both.extra["elsewhere"] != len(crambin.rows) - alone.atom_count or not {key(p) for p in alone.positions} <= {key(p) for p in both.positions}:
        fail("foreign: a protein in a second block is not read at the locations it is alone")


def parm7(atoms, residues, bonds, missing: int | None) -> str:
    """A topology: atoms, (name, atomic number, mass); residues, (name, first atom); missing: what stands for the number 0, None for a
    file without numbers."""
    def section(flag: str, form: str, width: int, a_line: int, values) -> str:
        texts = [f"{v:<{width}}" if form == "20a4" else f"{v:>{width}}" if form == "10I8" else f"{v:{width}.8E}" for v in values]
        return "\n".join([f"%FLAG {flag}", f"%FORMAT({form})", *("".join(texts[k:k + a_line]) for k in range(0, max(1, len(texts)), a_line))])

    def ints(flag: str, values) -> str:
        return section(flag, "10I8", 8, 10, values)

    light = [atoms[i][0][0] == "H" or atoms[j][0][0] == "H" for i, j in bonds]
    with_h, without = ([(i, j) for (i, j), own in zip(bonds, light) if own is kind] for kind in (True, False))
    pointers = [len(atoms), 1, len(with_h), len(without), *[0] * 7, len(residues), *[0] * 19]
    parts = ["%VERSION  VERSION_STAMP = V0001.000  DATE = 01/01/27  00:00:00", section("TITLE", "20a4", 4, 20, ["made"]), ints("POINTERS", pointers),
             section("ATOM_NAME", "20a4", 4, 20, [a[0] for a in atoms]), section("CHARGE", "5E16.8", 16, 5, [0.0] * len(atoms))]
    if missing is not None:
        parts.append(ints("ATOMIC_NUMBER", [a[1] or missing for a in atoms]))
    parts += [section("MASS", "5E16.8", 16, 5, [a[2] for a in atoms]), section("RESIDUE_LABEL", "20a4", 4, 20, [r[0] for r in residues]),
              ints("RESIDUE_POINTER", [r[1] + 1 for r in residues])]
    for flag, own in (("BONDS_INC_HYDROGEN", with_h), ("BONDS_WITHOUT_HYDROGEN", without)):
        parts.append(ints(flag, [v for i, j in own for v in (3 * i, 3 * j, 1)]))
    return "\n".join(parts) + "\n"


VIEW = """
import { readFileSync } from "node:fs";
const from = (file) => import(process.argv[1] + "/web/src/core/" + file + ".ts");
const { decodeScene } = await from("scene"), { nearResidues } = await from("near"), { moleculesOf } = await from("wrap");
const { build, hiddenAtoms, DEFAULT_STYLE } = await from("palette"), { surfaceMesh } = await from("surface");
const out = JSON.parse(readFileSync(0, "utf8")).map((path) => {
  const file = readFileSync(path), scene = decodeScene(file.buffer.slice(file.byteOffset, file.byteOffset + file.length)), n = scene.header.atoms;
  const all = new Uint8Array(n).fill(1), style = { ...DEFAULT_STYLE, showWater: true, showIons: true, showHydrogens: true };
  const show = { kind: "show", value: true, text: "all", mask: all }, drawn = {};
  for (const representation of ["spacefill", "licorice", "ballstick", "cartoon"]) {
    for (const [how, rules, partners] of [["", [], null], [", shown", [show], null], [", a partner", [], all]]) {
      const { atoms } = build(scene, { ...style, representation }, rules, partners);
      drawn[representation + how] = Array.from({ length: n }, (_, i) => atoms[4 * i + 3]);
    }
  }
  const mask = Uint8Array.from(scene.residueIndex, (r) => (r === 0 ? 1 : 0)), { count, atoms, starts } = moleculesOf(scene);
  const surfaces = [all, Uint8Array.from(scene.radii, (r) => (r === 0 ? 0 : 1))].map((of) => Array.from(surfaceMesh(scene, scene.positions, of, new Uint32Array(n)).positions));
  return { drawn, hidden: hiddenAtoms(scene, style, [], null), surface: JSON.stringify(surfaces[0]) === JSON.stringify(surfaces[1]), near: [false, true].map((hydrogens) => nearResidues(scene, mask, 20, { hydrogens })),
    molecules: Array.from({ length: count }, (_, m) => Array.from(atoms.subarray(starts[m], starts[m + 1])).sort((a, b) => a - b)) };
});
console.log(JSON.stringify(out));
"""


def points(folder: Path, node: str) -> None:
    from vitrall import formats, scene
    from vitrall.readers import amber
    four = [("O", 8, 16.0, (0, 0, 0)), ("H1", 1, 3.024, (.8724, 0, 0)), ("H2", 1, 3.024, (-.2043, .8481, 0)), ("EPW", 0, 0.0, (.0977, .1254, 0))]
    five = [("O", 8, 16.0, (0, 0, 0)), ("H1", 1, 1.008, (.9572, 0, 0)), ("H2", 1, 1.008, (-.24, .9266, 0)),
            ("LP1", 0, 0.0, (-.2559, -.3303, .5662)), ("LP2", 0, 0.0, (-.2559, -.3303, -.5662))]
    ligand = [("C1", 6, 12.01, (-1.74, 0, 0)), ("CL1", 17, 35.45, (0, 0, 0)), ("LP1", 0, 0.0, (1.64, 0, 0)), ("H1", 1, 3.024, (-2.2, .95, 0))]
    system = [("LIG", ligand, (0, 0, 0), [(0, 1), (1, 2), (0, 3)]), ("WAT", four, (4.4, 0, 0), [(0, 1), (0, 2), (1, 2), (0, 3)]),
              ("WAT", four, (4.4, 5, 0), [(0, 1), (0, 2), (1, 2), (0, 3)]), ("HYD", [("H1", 1, 1.008, (0, 0, 0)), ("H2", 1, 1.008, (.74, 0, 0))], (0, 9, 0), [(0, 1)]),
              ("SOL", five, (4.4, 0, 5), [(0, 1), (0, 2), (1, 2), (0, 3), (0, 4)])]
    atoms, residues, bonds, at = [], [], [], []
    for name, own, (x, y, z), joined in system:
        residues.append((name, len(atoms)))
        bonds += [(i + len(atoms), j + len(atoms)) for i, j in joined]
        at += [(a + x, b + y, c + z) for *_, (a, b, c) in own]
        atoms += [atom[:3] for atom in own]
    of = np.repeat(np.arange(len(system)), [len(own) for _, own, _, _ in system])
    numbers, places = np.array([z for _, z, _ in atoms]), np.array(at)
    true = {(i, j) for i, j in bonds if not (atoms[i][0][0] == atoms[j][0][0] == "H" and system[of[i]][0] in ("WAT", "SOL"))}
    kinds = [{0: "EP", 1: "HW", 8: "OW"}.get(z, n[0].lower()) for n, z, _ in atoms]
    kinds = ["cl" if n == "CL1" else "LP" if n == "LP1" and of[k] == 0 else kind for k, (kind, (n, *_)) in enumerate(zip(kinds, atoms))]

    def expect(what: str, s, waters_alone: bool = False) -> bytes:
        made = scene.encode(s)
        _, got = scene.decode(made)
        mine = np.isin(of, (1, 2, 4)) if waters_alone else np.ones(len(of), bool)
        for i in np.flatnonzero(mine):
            if got["elements"][i] != numbers[i]:
                fail(f"foreign: in {what}, {atoms[i][0]} of {system[of[i]][0]} is element {got['elements'][i]}, not {numbers[i]}")
            if (got["radii"][i] == 0) != (numbers[i] == 0):
                fail(f"foreign: in {what}, {atoms[i][0]} of {system[of[i]][0]} has the radius {got['radii'][i]:.2f}: 0 for a point alone")
        found = {tuple(sorted(pair)) for pair in got["bonds"].tolist() if mine[pair[0]]}
        if found != (want := {pair for pair in true if mine[pair[0]]}):
            named = [f"{system[of[i]][0]} {of[i] + 1} {atoms[i][0]}-{atoms[j][0]}" for i, j in sorted(found ^ want)]
            fail(f"foreign: in {what}, bonds that are not, or are not there: {', '.join(named)}")
        return made

    (folder / "x.rst7").write_text("made\n" + f"{len(at):5d}\n" + "\n".join("".join(f"{v:12.7f}" for v in places.reshape(-1)[k:k + 6]) for k in range(0, 3 * len(at), 6)) + "\n")
    files = [folder / "topology.vtrl", folder / "pdb.vtrl"]
    for missing in (0, -1, None):
        (folder / "x.parm7").write_text(parm7(atoms, residues, bonds, missing))
        s = amber.load(folder / "x.parm7", folder / "x.rst7")
        files[0].write_bytes(expect({None: "a topology without atomic numbers"}.get(missing, f"a topology that writes {missing} for no element"), s))
    twice = scene.decode(scene.encode(scene.tile(s, 2, 1)))[1]["radii"]
    if (twice.reshape(2, -1) != scene.decode(files[0].read_bytes())[1]["radii"]).any():
        fail("foreign: the copies of a system have other radii than it")
    lines = [f"ATOM  {k + 1:5d}  {atoms[k][0]:<4}{system[r][0]:>3}  {r + 1:4d}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00{'':10}{'' if not numbers[k] else 'CL' if numbers[k] == 17 else atoms[k][0][0]:>2}"
             for k, (r, (x, y, z)) in enumerate(zip(of, at))]
    lines += [f"HETATM{90 + k:5d}  {n:<4}{r:>3}  {90 + k:4d}    {40 + 9 * k:8.3f}{0:8.3f}{0:8.3f}  1.00  0.00{'':10} X" for k, (n, r) in enumerate((("UNK", "UNX"), ("X1", "HOH")))]
    (folder / "x.pdb").write_text("\n".join([*lines, "END"]) + "\n")
    files[1].write_bytes(made := expect("a PDB", formats.load(folder / "x.pdb"), waters_alone=True))
    if not (scene.decode(made)[1]["radii"][-2:] > 0).all():
        fail("foreign: an unknown atom of its own, or one alone in a water, is taken for a point")
    (folder / "x.mol2").write_text(mol2("made", [(r + 1, name, [(n, kinds[k], *at[k]) for k, (n, *_) in enumerate(atoms) if of[k] == r]) for r, (name, *_) in enumerate(system)], bonds))
    expect("a MOL2", formats.load(folder / "x.mol2"))

    done = subprocess.run([node, "--input-type=module", "-e", VIEW, str(ROOT)], input=json.dumps([str(f) for f in files]), capture_output=True, text=True, timeout=60)
    if done.returncode:
        fail(f"foreign: node: {done.stderr.strip()[-600:]}")
    for what, seen in zip(("a topology", "a PDB"), json.loads(done.stdout)):
        # The ligand's point is one in the topology, that says so; in the PDB, no matter.
        point = np.flatnonzero((numbers == 0) & (np.isin(of, (1, 2, 4)) | (what == "a topology")))
        for how, radii in seen["drawn"].items():
            if any(radii[i] for i in point) or not all(r > 0 for i, r in enumerate(radii) if i >= len(numbers) or numbers[i]):
                fail(f"foreign: {what} as {how}: what is drawn is not its atoms alone: the points have {[round(radii[i], 2) for i in point]}")
        if not seen["surface"]:
            fail(f"foreign: {what}: its surface is another with the points than of its atoms alone")
        if seen["hidden"]:
            fail(f"foreign: {what} with everything shown has {seen['hidden']} atoms hidden")
        waters = [[int(i) for i in np.flatnonzero(of == r)] for r in (1, 2, 4)]
        if any(w not in seen["molecules"] for w in waters):
            fail(f"foreign: {what}: the waters {waters} are not whole molecules: {seen['molecules']}")
    for near, light in zip(json.loads(done.stdout)[0]["near"], (False, True)):  # of the ligand's atoms, in the topology
        use = (numbers > 1) | (light & (numbers == 1))
        apart = np.linalg.norm(places[:, None] - places[None], axis=-1)
        want = {r: float(apart[np.ix_(use & (of == 0), use & (of == r))].min()) for r in set(of[use].tolist()) - {0}}
        got = {one["residue"]: one["distance"] for one in near}
        if got.keys() != want.keys() or any(abs(got[r] - want[r]) > 1e-3 for r in want):
            fail(f"foreign: what is near a ligand with a point, {'hydrogens too' if light else 'by heavy atoms'}, is at {got}, not {want}")


LETTERS = "spdfg"
EXPONENTS = {0: ([40.0, 7.0, 1.3], [.2, .5, .5]), 1: ([9.0, 2.0, .5], [.2, .5, .5]), 2: ([3.0, .7], [.5, .7]), 3: ([2.5, .6], [.4, .8]), 4: ([2.0, .9], [.6, .5])}


def radial(l: int, a: np.ndarray, d: np.ndarray, r: np.ndarray) -> np.ndarray:
    """The radial part of the contraction d of normalised primitives, over r^l, made of norm one."""
    own = d @ (2 * np.sqrt(np.outer(a, a)) / np.add.outer(a, a)) ** (l + 1.5) @ d
    return (d / math.sqrt(own) * np.sqrt(2 * (2 * a) ** (l + 1.5) / math.gamma(l + 1.5))) @ np.exp(-np.outer(a, r * r))


def harmonic(l: int, m: int, x, y, z) -> np.ndarray:
    """r^l times the real spherical harmonic, of norm one: cosines for m above 0, sines below."""
    k, rr = abs(m), x * x + y * y + z * z
    along = sum((-1) ** j * math.comb(l, j) * math.comb(2 * l - 2 * j, l) * math.perm(l - 2 * j, k) * rr ** j * z ** (l - 2 * j - k) for j in range((l - k) // 2 + 1)) / 2 ** l
    turn = (x + 1j * y) ** k
    return math.sqrt((2 if k else 1) * (2 * l + 1) / (4 * math.pi) * math.factorial(l - k) / math.factorial(l + k)) * along * (turn.imag if m < 0 else turn.real)


def written(text: str, title: str, norms: bool, signs: bool) -> str:
    """A Molden file of spherical functions as ORCA writes it: under that title; each coefficient times its primitive's norm (of x, xy, xyz,
    xxyz times the Gaussian); the functions f and g of |m| = 3 and 4 with the other sign."""
    out, section, flip, l, left = [], "", [], 0, 0
    for line in text.splitlines():
        parts = line.split()
        if line.startswith("["):
            section = line[1:].split("]")[0].lower()
        elif section == "gto" and len(parts) in (2, 3) and parts[0].lower() in LETTERS:
            l, left = LETTERS.index(parts[0].lower()), int(parts[1])
            flip += [l > 2 and k > 4 for k in range(2 * l + 1)]
        elif section == "gto" and left:
            left -= 1
            a, c = (float(p.replace("D", "E")) for p in parts)
            line = line if not norms else f" {a:.12e} {c * (2 * a / math.pi) ** .75 * (4 * a) ** (l / 2) / (math.sqrt(3) if l == 4 else 1):.14e}"
        elif section == "mo" and len(parts) == 2 and "=" not in line and signs and flip[int(parts[0]) - 1]:
            line = f" {parts[0]} {-float(parts[1])}"
        out.append(line)
        if section == "molden format" and line.startswith("["):
            out += ["[Title]", f" {title}", ""]
    return "\n".join(out) + "\n"


def orca(folder: Path) -> None:
    from vitrall.readers import orbitals
    order = [(l, m) for l in EXPONENTS for m in ((1, -1, 0) if l == 1 else [0, *(s * k for k in range(1, l + 1) for s in (1, -1))])]
    rng = np.random.default_rng(5)
    at = rng.normal(0, 1.2, (300, 3))
    x, y, z = at.T
    # A shell of no norm one, which alone would be taken for one that carries the norms.
    loose = {**EXPONENTS, 0: ([3.0, 1.9], [.544, .643])}

    def molden(shells) -> str:
        gto = [line for l, (a, d) in shells.items() for line in (f" {LETTERS[l]} {len(a)} 1.0", *(f" {e:.10f} {c:.10f}" for e, c in zip(a, d)))]
        mo = [f"Sym= {k}\nEne= {k}.0\nSpin= Alpha\nOccup= {2.0 if k < 3 else 0.0}\n {k + 1} 1.0" for k in range(len(order))]
        return "\n".join(["[Molden Format]", "[Atoms] AU", "Ar 1 18 0.0 0.0 0.0", "[GTO]", "1 0", *gto, "", "[5D7F]", "[9G]", "[MO]", *mo]) + "\n"

    normal = {}
    for l, (a, d) in EXPONENTS.items():  # each contraction of norm one, as a program writes it
        a, d = np.array(a), np.array(d)
        normal[l] = (a, d / math.sqrt(d @ (2 * np.sqrt(np.outer(a, a)) / np.add.outer(a, a)) ** (l + 1.5) @ d))
    by = "Molden file created by orca_2mkl for BaseName=made"
    for what, shells, args in (("as Molden says", normal, ("made", False, False)), ("of orca_2mkl", normal, (by, True, True)),
                               ("whose coefficients carry the norms, of another program", normal, ("made", True, False)),
                               ("of orca_2mkl whose coefficients do not carry the norms", normal, (by, False, True)),
                               ("with a contraction of no norm one", {**normal, 0: loose[0]}, ("made", False, False))):
        (folder / "made.molden").write_text(written(molden(shells), *args))
        wave = orbitals.read_molden(folder / "made.molden")
        for k, (l, m) in enumerate(order):
            true = radial(l, *map(np.array, shells[l]), np.linalg.norm(at, axis=1)) * harmonic(l, m, x, y, z)
            got = orbitals.evaluate(wave, k, at)
            if abs(got - true).max() > 1e-5 * abs(true).max():
                fail(f"foreign: a Molden file {what}: its {LETTERS[l]} function of m = {m} is up to {abs(got - true).max() / abs(true).max():.0%} away from what it is")
    reference = np.load(ROOT / "tests" / "data" / "water_ccpvtz.reference.npz")
    (folder / "water.molden").write_text(written((ROOT / "tests" / "data" / "water_ccpvtz.molden").read_text(), by, True, True))
    wave = orbitals.read_molden(folder / "water.molden")
    for column, index in enumerate(reference["orbitals"].tolist()):
        true = reference["values"][:, column]
        if (away := abs(orbitals.evaluate(wave, index, reference["points"]) - true).max() / abs(true).max()) > 1e-5:
            fail(f"foreign: orbital {index + 1} of water, as orca_2mkl writes it, is up to {away:.2%} away from PySCF's")


def check(gates) -> None:
    with tempfile.TemporaryDirectory(prefix="vitrall-gate-foreign-") as home:
        folder = Path(home)
        elements(folder)
        names(folder)
        blocks(folder)
        points(folder, gates.node())
        orca(folder)
    print("foreign: MOL2 types and names, mmCIF blocks, points that are no atom and ORCA's Molden files are read for what they hold")
