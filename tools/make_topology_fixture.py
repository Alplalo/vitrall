"""tests/data/amber/ff19sb.reference.json: what ParmEd, a reader that is not ours, finds in the topology beside it.

The topology is two small peptides joined by a disulfide, in the ff19SB force field, as AmberTools' tleap writes it: its
CMAP flags have a %COMMENT line before their %FORMAT. In a Python with ParmEd (AmberTools brings it):

    tleap -f - <<'IN'
    source leaprc.protein.ff19SB
    m = sequence { ACE GLY ALA SER CYX NME }
    n = sequence { ACE CYX PRO TRP NME }
    translate n { 0.0 0.0 12.0 }
    c = combine { m n }
    bond c.5.SG c.8.SG
    set c name "comments"
    saveamberparm c tests/data/amber/ff19sb.parm7 /dev/null
    quit
    IN
    python tools/make_topology_fixture.py
"""
import json
from pathlib import Path

import parmed

HERE = Path(__file__).resolve().parents[1] / "tests" / "data" / "amber"

if __name__ == "__main__":
    top = parmed.load_file(str(HERE / "ff19sb.parm7"))
    data = {"title": "".join(top.parm_data["TITLE"]).strip(), "names": [a.name for a in top.atoms], "elements": [a.atomic_number for a in top.atoms],
            "residue_index": [a.residue.idx for a in top.atoms], "residue_names": [r.name for r in top.residues],
            "charges": [round(a.charge, 8) for a in top.atoms],
            "bonds": sorted(sorted((b.atom1.idx, b.atom2.idx)) for b in top.bonds)}
    (HERE / "ff19sb.reference.json").write_text(json.dumps(data) + "\n")
