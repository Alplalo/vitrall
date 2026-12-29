"""The gate `rough`: files as programs leave them, and not as the format says.

A line that cannot be read, a file cut short and a category of an mmCIF that nobody reads leave the rest readable, and what was not read is
said, in the terminal's words and in the view; frames one after another with END or without ENDMDL are frames, not a heap; the same atoms
only, or two files put together stay together; residues numbered with five digits, chains of two letters, waters numbered twice."""
from __future__ import annotations

import tempfile
from pathlib import Path

from .common import ROOT, fail

PDB = ROOT / "tests" / "data" / "pdb"


def put(line: str, at: int, text: str) -> str:
    return line[:at] + text + line[at + len(text):]


def check(gates) -> None:
    from vitrall import formats
    atoms = [line for line in (PDB / "3PTB.pdb").read_text().splitlines() if line.startswith("ATOM") and int(line[22:26]) < 60]
    n = len(atoms)

    with tempfile.TemporaryDirectory(prefix="vitrall-gate-rough-") as home:
        folder = Path(home)

        def load(lines: list[str] | str, name: str = "x.pdb"):
            (folder / name).write_text(lines if isinstance(lines, str) else "\n".join(lines) + "\n")
            return formats.load(folder / name)

        def expect(what: str, lines: list[str] | str, count: int, name: str = "x.pdb", models: int = 1):
            try:
                got = load(lines, name)
            except Exception as error:  # noqa: BLE001
                fail(f"rough: {what}: {type(error).__name__}: {error}")
            if got.atom_count != count or got.extra.get("models", 1) != models:
                fail(f"rough: {what}: {got.atom_count} atoms, {got.extra.get('models', 1)} models, not {count}, {models}")
            return got

        # Lines that cannot be read.
        stars = [*atoms[:5], put(atoms[5], 30, "********"), *atoms[6:]]
        expect("a coordinate written as asterisks", stars, n - 1)
        expect("a file cut in the middle of a line", [*atoms[:-1], atoms[-1][:41]], n - 1)
        expect("a residue number of question marks", [*atoms[:3], put(atoms[3], 22, "????"), *atoms[4:]], n - 1)
        try:
            load([put(line, 30, "********") for line in atoms[:20]] + atoms[20:25])
            fail("rough: a file most of whose atoms cannot be read opens")
        except ValueError as error:
            if "line 1" not in str(error):
                fail(f"rough: a file most of whose atoms cannot be read says {str(error)!r}, not which line")
        cif = (PDB / "3PTB.cif").read_text()
        whole = formats.load(PDB / "3PTB.cif").atom_count
        start = cif.index("_atom_site.group_PDB")
        rows = cif[start:cif.index("\n#", start)].splitlines()
        expect("an mmCIF cut in the middle of an atom", cif[:start] + "\n".join(rows[:-1]) + "\n" + rows[-1][:40] + "\n", whole - 1, "x.cif")
        middle = len(rows) // 2
        expect("an mmCIF with a row without its end", cif[:start] + "\n".join([*rows[:middle], rows[middle][:40], *rows[middle + 1:]]) + "\n#\n", whole - 1, "x.cif")
        expect("an mmCIF with another category broken", cif.replace("loop_\n_atom_site.", "loop_\n_odd.a\n_odd.b\n1 2 3\n#\nloop_\n_atom_site.", 1), whole, "x.cif")

        # Frames.
        moved = [put(line, 30, f"{float(line[30:38]) + 1:8.3f}") for line in atoms]
        expect("two frames with END between them", [*atoms, "END", *moved, "END"], n, models=2)
        expect("two models without ENDMDL", ["MODEL        1", *atoms, "MODEL        2", *moved], n, models=2)
        other = [put(line, 21, "B") for line in atoms[:40]]
        expect("two molecules with END between them", [*atoms, "END", *other, "END"], n + 40)

        # Numbers and chains.
        def numbered(line: str) -> str:
            return line[:22] + f"{int(line[22:26]) + 12340:5d}" + line[27:]
        five = expect("residues numbered with five digits", [numbered(line) for line in atoms], n)
        true = load(atoms)
        if five.residue_numbers.tolist() != [r + 12340 for r in true.residue_numbers.tolist()] or len(five.bonds) != len(true.bonds):
            fail(f"rough: residues numbered with five digits are {five.residue_numbers[:4].tolist()}...")
        two = expect("a chain of two letters", [put(line, 20, "AB") for line in atoms], n)
        if set(two.chains.tolist()) != {"AB"} or two.residue_names.tolist() != true.residue_names.tolist():
            fail(f"rough: a chain of two letters is {set(two.chains.tolist())}, its residues {two.residue_names[:4].tolist()}")
        alone = [put(line, 17, "CYSP") for line in atoms if line[17:20] == "CYS" and int(line[22:26]) == 42]
        if set((got := expect("a residue of a four-letter name", alone, len(alone))).residue_names.tolist()) != {"CYSP"} or set(got.chains.tolist()) != {"A"}:
            fail(f"rough: a residue of a four-letter name is {got.residue_names.tolist()} of chain {got.chains.tolist()}")
        water = "HETATM    1  O  {}HOH A{:4}    {:8.3f}   0.000   0.000  {}  0.00           O"
        waters = [water.format("A", 1, 0, "0.50"), water.format(" ", 2, 5, "1.00"), water.format(" ", 1, 10, "1.00")]
        if len(expect("two waters of one number, one at a location", waters, 3).residue_names) != 3:
            fail("rough: two waters of one number are one")

        # The cobalt of a B12 in a file without the column of the element.
        for name, residue, number in (("CO  ", "B12", 27), ("CO1 ", "LIG", 6), ("CU  ", "LIG", 29)):
            got = int(load([f"HETATM    1 {name} {residue:>3} A   1       1.000   1.000   1.000  1.00  0.00"]).elements[0])
            if got != number:
                fail(f"rough: without its column, {name.strip()} of {residue} is element {got}, not {number}")

        # Said, where it can be read.
        load(stars, "stars.pdb")
        with gates.served_view([("stars", folder / "stars.pdb")]) as (vitrall, _):
            said = vitrall("cmd", "objects").stdout.strip()
        if said != f"stars (structure, {n - 1} atoms, 1 not read, the first at line 6)":
            fail(f"rough: `objects` of a file with a line that cannot be read answers {said!r}")
    print("rough: what cannot be read is left out and said, frames are frames, and long numbers and names are whole")
