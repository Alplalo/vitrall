"""The gate `kinds`: what each residue and atom is, by what it is made of and bonded to, whatever its name.

On public entries: the hydroxyprolines of a collagen (1CAG) are protein, the fourteen modified nucleotides of a tRNA (1TRA) nucleic, the
iron of a rubredoxin (8RXN) an ion. On files made here: any name in a chain, a lone molecule named as a water or as a part of a lipid,
the metals, heavy water, the elements of a file without their column, and those of an Amber topology whose hydrogens took mass from the
atoms they are on and whose waters have a point without number."""
from __future__ import annotations

import collections
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail

PDB = ROOT / "tests" / "data" / "pdb"
ENTRIES = {  # atoms of each kind, and the ligands
    "1CAG": ({"protein": 565, "ligand": 24, "water": 85}, {"ACY": 6}),
    "1TRA": ({"nucleic": 1652, "ion": 5, "water": 110}, {}),
    "8RXN": ({"protein": 389, "ion": 1, "ligand": 5, "water": 102}, {"SO4": 1})}
# Modified residues and the names other programs give the usual ones; NLX and NUX are none of any list.
AMINO = "HYP KCX CSO MLY LLP PCA CME M3L CSD OCS TYS FME SEC PYL UNK ARN TYM LYH DAL NLE ORN CYF NLX".split()
NUCLEOTIDES = "DU DI I DN A5 A3 C5 G3 U5 ADE GUA CYT THY URA PSU 5MC OMC 7MG BRU NUX".split()
IONS = {"FE": "FE", "FE2": "FE", "SR": "SR", "BA": "BA", "HG": "HG", "AL": "AL", "AG": "AG", "CR": "CR", "PD": "PD", "PT": "PT", "PB": "PB",
        "MN3": "MN", "3CO": "CO", "YB": "YB", "GD": "GD", "LIT": "LI", "RUB": "RB", "BAR": "BA", "ZN1": "ZN", "IOD": "I"}
# Of files without the column of the element: the atom's four columns, its residue, its atomic number.
ELEMENTS = [("CL1 ", "LIG", 17), (" CL1", "LIG", 17), ("BR1 ", "LIG", 35), ("BR  ", "LIG", 35), (" FE1", "SF4", 26), ("FE  ", "HEM", 26), (" SOD", "SOD", 11),
            (" POT", "POT", 19), (" CLA", "CLA", 17), (" CAL", "CAL", 20), (" CS ", " CS", 55), ("ZN  ", " ZN", 30), ("CA  ", " CA", 20),
            (" CA ", "ALA", 6), (" NA ", "HEM", 7), ("CD1 ", "LEU", 6), ("CE1 ", "HIS", 6), ("NE2 ", "HIS", 7), (" CB1", "LIG", 6), ("CO1 ", "LIG", 6),
            ("HG11", "VAL", 1), ("HG  ", "SER", 1), ("1HB ", "ALA", 1), (" D  ", "ALA", 1), ("DD21", "ASN", 1), ("SE  ", "MSE", 34), ("MG  ", "CLA", 12)]
RING = (("C1", 0, 0), ("C2", 1.4, 0), ("C3", 2.1, 1.2), ("C4", 1.4, 2.4), ("C5", 0, 2.4), ("O1", -.7, 1.2))


def line(name: str, residue: str, number: int, x: float, y: float, z: float, element: str = "") -> str:
    return f"HETATM    1 {name:<4} {residue:>3}{'' if len(residue) > 3 else ' '}A{number:>4}    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00          {element:>2}\n"


def amber(folder: Path) -> tuple[Path, np.ndarray]:
    """The dipeptides' topology with 3.024 u hydrogens, the mass taken from the atoms they are on, and its last atom without a number;
    and the numbers it had."""
    from vitrall.readers import amber as reader
    source = ROOT / "tests" / "data" / "amber" / "ff19sb.parm7"
    true = reader.read_parm7(source)
    mass = np.array([1.008 if z == 1 else {6: 12.01, 7: 14.01, 8: 16.0, 16: 32.06}[int(z)] for z in true.elements])
    for a, b in true.bonds.tolist():
        for h, heavy in ((a, b), (b, a)):
            if true.elements[h] == 1:
                mass[h] += 2.016
                mass[heavy] -= 2.016
    numbers = true.elements.astype(int).copy()
    numbers[-1] = -1
    out, flag = [], ""
    for text in source.read_text().splitlines():
        if text.startswith("%FLAG"):
            flag = text.split()[1]
        elif not text.startswith("%") and flag in ("MASS", "ATOMIC_NUMBER"):
            continue
        out.append(text)
        if text.startswith("%FORMAT") and flag == "MASS":
            out += ["".join(f"{v:16.8E}" for v in mass[k:k + 5]) for k in range(0, mass.size, 5)]
        elif text.startswith("%FORMAT") and flag == "ATOMIC_NUMBER":
            out += ["".join(f"{v:8d}" for v in numbers[k:k + 10]) for k in range(0, numbers.size, 10)]
    path = folder / "hmr.parm7"
    path.write_text("\n".join(out) + "\n")
    return path, true.elements


def check(gates) -> None:
    from vitrall import formats
    from vitrall.model import CATEGORY_NAMES
    from vitrall.elements import NUMBER

    def kinds(structure) -> list[tuple[str, int, str]]:
        """Each residue's name, number and kind."""
        of, first = structure.categories(), np.unique(structure.residue_index, return_index=True)[1]
        return [(str(name), int(number), CATEGORY_NAMES[of[k]]) for name, number, k in zip(structure.residue_names, structure.residue_numbers, first)]

    for entry, (atoms, ligands) in ENTRIES.items():
        structure = formats.load(PDB / f"{entry}.pdb")
        got = collections.Counter(CATEGORY_NAMES[c] for c in structure.categories())
        named = collections.Counter(name for name, _, kind in kinds(structure) if kind == "ligand")
        if dict(got) != atoms or dict(named) != ligands:
            fail(f"kinds: {entry} is {dict(got)}, its ligands {dict(named)}, not {atoms}, {ligands}")

    with tempfile.TemporaryDirectory(prefix="vitrall-gate-kinds-") as home:
        folder = Path(home)

        def load(text: str):
            (folder / "x.pdb").write_text(text)
            return formats.load(folder / "x.pdb")

        # Any name, in the middle of a chain; the same residue alone is a ligand.
        for entry, names, number, kind in (("3PTB", AMINO, 30, "protein"), ("1BNA", NUCLEOTIDES, 5, "nucleic")):
            chain = [text for text in (PDB / f"{entry}.pdb").read_text().splitlines() if text.startswith("ATOM") and text[21] == "A" and int(text[22:26]) < 45]
            for name in names:
                own = ["HETATM" + text[6:17] + f"{name:>3}" + text[20:] if int(text[22:26]) == number else text for text in chain]
                got = {n: k for _, n, k in kinds(load("\n".join(own) + "\n"))}
                alone = kinds(load("\n".join(text for text in own if text[17:20].strip() == name and text.startswith("HETATM")) + "\n"))
                if set(got.values()) != {kind} or [k for *_, k in alone] != ["ligand"] and name not in ("I", "DU", "DI", "DN"):
                    fail(f"kinds: {name} in a chain of {entry} is {got[number]}, alone {alone}")
        # A single atom of a metal or a halide; a water, heavy or of five points; the molecules that share a name with one.
        for name, symbol in IONS.items():
            got = load(line(symbol, name, 1, 0, 0, 0, symbol))
            if kinds(got)[0][2] != "ion" or int(got.elements[0]) != NUMBER[symbol]:
                fail(f"kinds: {name}, one atom of {symbol}, is {kinds(got)[0][2]}")
        for name in ("HOH", "DOD", "TIP3", "TIP4", "TIP5", "SPCE", "OPC", "SOL", "SPC"):
            if (got := kinds(load(line("O", name, 1, 0, 0, 0, "O"))))[0][2] != "water":
                fail(f"kinds: {name} is {got}, not water")
        for name in ("SPC", "OPC", "T3P", "SOL", "SPM", "DHA", "CHL", "PC", "LA"):
            if (got := kinds(load("".join(line(a, name, 1, x, y, 0, a[0]) for a, x, y in RING))))[0][2] != "ligand":
                fail(f"kinds: a lone molecule of six atoms named {name} is {got}, not a ligand")
        # A lipid in parts, as Amber writes it, stays a lipid, one alone too: its head and tails are bonded.
        lipid = [line(f"C{k}", "PA", 1, 1.5 * k, 0, 0, "C") for k in range(1, 10)] + [line("C31", "PC", 2, 15.0, 0, 0, "C"), line("P31", "PC", 2, 16.8, 0, 0, "P")]
        if {k for *_, k in kinds(load("".join(lipid)))} != {"lipid"}:
            fail(f"kinds: a lipid's head and tail are {kinds(load(''.join(lipid)))}")
        wrong = []
        for name, residue, number in ELEMENTS:
            text = f"HETATM    1 {name} {residue:>3} A   1       1.000   1.000   1.000  1.00  0.00\n"
            if (got := int(load(text).elements[0])) != number:
                wrong.append((name, residue, got, number))
        if wrong:
            fail(f"kinds: without their column, (atom, residue, element read, element) {wrong}")

        from vitrall.readers import amber as reader
        path, true = amber(folder)
        got = reader.read_parm7(path).elements
        if (got[:-1] != true[:-1]).any():
            fail(f"kinds: of a topology with repartitioned masses and an atom without number, {int((got[:-1] != true[:-1]).sum())} other atoms are of another element")
    print("kinds: links of a chain, ions, waters, lipids and elements, by what they are and not by a list of names")
