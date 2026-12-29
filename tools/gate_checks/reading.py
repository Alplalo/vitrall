"""The gate `reading`: what a file says of its atoms is what the view has, in PDB and in mmCIF.

A place that two residues share by halves (1CBN's 22, PRO or SER) holds one, whole; of each residue at several locations, the
most occupied is read, as this gate finds it in the file by itself; and how many atoms are left out is said, as the models are. An
ion is one atom: chlorophyll a (CLA, chloride in CHARMM) is a ligand, however many there are, and so are ATP's analogues, a carotene
and a sugar; what repeats with a lipid's tails is a lipid. The view says it too: `objects`, `select ligand`, the left panel."""
from __future__ import annotations

import json
import shutil
import struct
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive

PDB = ROOT / "tests" / "data" / "pdb"
COFACTORS = Path(__file__).with_name("cofactors.pdb")  # one of each: CLA, BCR, AGS, NAG
COPIES = 12


def by_hand(path: Path) -> tuple[Counter, int]:
    """The atoms of the first model of a PDB file to be read, (chain, number, insertion code, residue, atom), and those left out: of each place, those of
    the residue and location most occupied, with those it does not have."""
    places: dict[tuple, list] = defaultdict(list)
    for line in path.read_text().splitlines():
        if line.startswith("ENDMDL"):
            break
        if line[:6] in ("ATOM  ", "HETATM"):
            places[line[21], line[22:26].strip(), line[26].strip()].append((line[16].strip(), line[17:20].strip(), line[12:16].strip(), float(line[54:60])))
    kept, out = Counter(), 0
    for place, atoms in places.items():
        shares: dict[str, list] = defaultdict(list)
        for location, _, _, share in atoms:
            if location:
                shares[location].append(share)
        order = sorted(shares, key=lambda x: (-sum(shares[x]) / len(shares[x]), x))
        names = {residue for location, residue, _, _ in atoms if not order or location == order[0]} or {atoms[0][1]}
        for residue in names if order else {a[1] for a in atoms}:
            own = [a for a in atoms if a[1] == residue]
            plain = Counter(a[2] for a in own if not a[0])  # waters numbered alike are several
            here = plain + Counter({name: 1 for name in {a[2] for a in own if a[0]} - set(plain)})
            kept.update({(*place, residue, name): n for name, n in here.items()})
        out += len(atoms) - sum(n for (c, k, i, _, _), n in kept.items() if (c, k, i) == place)
    return kept, out


def check(gates) -> None:
    import numpy as np
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall import formats, scene
    from vitrall.model import CATEGORY_NAMES
    from vitrall.readers import amber
    for entry in ("1CBN", "2VB1", "3PTB", "4HHB"):
        want, out = by_hand(PDB / f"{entry}.pdb")
        found = []
        for suffix in ("pdb", "cif"):
            s = formats.load(PDB / f"{entry}.{suffix}")
            names = [(str(s.chains[r]), str(s.residue_numbers[r]), str(s.residue_names[r]), str(a)) for a, r in zip(s.names, s.residue_index)]
            mine = Counter()
            for (chain, number, _, residue, name), n in want.items():
                mine[chain, number, residue, name] += n
            if Counter(names) != mine:
                lacks, has = mine - Counter(names), Counter(names) - mine
                fail(f"reading: {entry}.{suffix}: it lacks {list(lacks)[:6]} and has {list(has)[:6]}")
            data = bytes(scene.encode(s))
            header = json.loads(data[12:12 + struct.unpack("<I", data[8:12])[0]])
            if header.get("elsewhere", 0) != out:
                fail(f"reading: {entry}.{suffix}: {header.get('elsewhere')} atoms left out are told, not {out}")
            found.append(np.asarray(s.positions)[sorted(range(len(names)), key=lambda k: (names[k], tuple(s.positions[k])))])
        if np.abs(found[0] - found[1]).max() > 0.002:
            fail(f"reading: {entry}: the atoms of its PDB and mmCIF files are not in the same places")
    pro = formats.load(PDB / "1CBN.cif")
    shared = [str(n) for n, k in zip(pro.residue_names, pro.residue_numbers) if k in (22, 25)]
    if shared != ["PRO", "LEU"]:
        fail(f"reading: 1CBN's residues 22 and 25 are {shared}, not the most occupied, PRO and LEU")

    folder = Path(tempfile.mkdtemp(prefix="vitrall-reading-"))
    try:
        lines, one = [], [line for line in COFACTORS.read_text().splitlines() if line.startswith("HETATM")]
        for k in range(COPIES):
            for line in one:
                at = float(line[30:38]) + 60 * k
                lines.append(f"{line[:22]}{int(line[22:26]) + 10 * k:>4}{line[26:30]}{at:8.3f}{line[38:]}")
        for k in range(COPIES):  # CHARMM's chloride
            lines.append(f"HETATM{k + 1:>5}  CLA CLA I{k + 1:>4}    {60 * k:8.3f} -40.000   0.000  1.00  0.00          CL")
        (folder / "many.pdb").write_text("\n".join([*lines, "END", ""]))
        s = formats.load(folder / "many.pdb")
        kinds = defaultdict(set)
        for c, r in zip(s.categories(), s.residue_index):
            kinds[str(s.residue_names[r]), "alone" if str(s.chains[r]) == "I" else "whole"].add(CATEGORY_NAMES[c])
        want = {(name, "whole"): {"ligand"} for name in ("CLA", "BCR", "AGS", "NAG")} | {("CLA", "alone"): {"ion"}}
        if dict(kinds) != want:
            fail(f"reading: {COPIES} copies of each: {dict(kinds)}, not {want}")
        if not len(s.bonds) or not np.any(s.residue_names.astype(str)[s.residue_index][s.bonds[:, 0]] == "CLA"):
            fail("reading: chlorophyll a has no bonds")
        top = amber.read_parm7(gates.TOPOLOGY)
        lipids = {str(top.residue_names[r]) for c, r in zip(top.categories()[::7], top.residue_index[::7]) if CATEGORY_NAMES[c] == "lipid"}
        if lipids != {"PIMA", "PIMD"}:
            fail(f"reading: the lipids of the membrane are {lipids}, not PIMA and PIMD")

        shown = [("crambin", PDB / "1CBN.cif"), ("cage", PDB / "1L2Y.pdb"), ("many", folder / "many.pdb")]
        with gates.served_view(shown) as (vitrall, until):
            until("the view", lambda: vitrall("cmd", "objects").returncode == 0)
            _, out = by_hand(PDB / "1CBN.pdb")
            for name, line, said in (("crambin", "objects", f", {out} more at other locations"), ("cage", "objects", ", model 1 / "),
                                     ("many", "select ligand", f" · {4 * COPIES} residues"), ("many", "select ion", f"{COPIES} atoms")):
                done = vitrall("cmd", stdin=f"open {name}\n{line}\n")
                if said not in done.stdout:
                    fail(f"reading: {name}: `{line}` answers {done.stdout!r} {done.stderr!r}, without {said!r}")
        server = gates.Server(*(w for name, path in shown[1:2] for w in ("--structure", f"{name}={path}")))
        try:
            seen = drive(gates, server, 'await until("the row", () => document.querySelector(".object-info")); seen({ info: document.querySelector(".object-info").textContent });')
        finally:
            server.close()
        if seen.get("info") != "model 1 of 38":
            fail(f"reading: the row of an entry of 38 models says {seen.get('info')!r}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print("reading: each place its most occupied residue, whole, the same in PDB and mmCIF, and what is left out said; chlorophyll, ATP and a sugar are "
          "ligands however many, and what has a lipid's tails a lipid")
