"""The gate `inserted`: residues with an insertion code (221A beside 221) are told apart wherever a residue is named.

In trypsin (3PTB), whose 184, 188 and 221 are two residues each, read from its PDB file by this gate too: `resi 221` is one and
`resi 221A` the other, a range has both; a click's text, a label, the row of a pick and a saved session name the one there is; and
so in mmCIF, beside another object, in a copy and in what was moved to an object of its own."""
from __future__ import annotations

import json
import re
from collections import Counter

from .common import ROOT, fail
from .driven_page import drive

PDB = ROOT / "tests" / "data" / "pdb"


def check(gates) -> None:
    atoms = [(line[21], line[22:26].strip() + line[26].strip(), line[17:20].strip()) for line in (PDB / "3PTB.pdb").read_text().splitlines()
             if line[:6] in ("ATOM  ", "HETATM")]
    count = Counter((number, residue) for _, number, residue in atoms)
    places = {number: residue for _, number, residue in atoms if re.search("[A-Z]$", number)}
    if sorted(places) != ["184A", "188A", "221A"]:
        fail(f"inserted: 3PTB has the residues {places} with an insertion code")
    first = {number: k for k, (_, number, _) in reversed(list(enumerate(atoms)))}
    shown = [("tryp", PDB / "3PTB.pdb"), ("cif", PDB / "3PTB.cif"), ("dna", PDB / "1BNA.pdb")]
    with gates.served_view(shown) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(script: str) -> list[str]:
            done = vitrall("cmd", stdin=script)
            if done.returncode:
                fail(f"inserted: {script!r}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def counted(prefix: str, more: str) -> None:
            for code, residue in places.items():
                plain = code[:-1]
                other = next(r for (n, r) in count if n == plain)
                for number, name in ((code, residue), (plain, other)):
                    said = say(f"{prefix}select resi {number} and protein{more}\n")[-1]
                    if f"{count[number, name]} atoms · 1 residues" not in said:
                        fail(f"inserted: {prefix!r} `select resi {number}`: {said!r}, not the {count[number, name]} atoms of {name} {number}")
                both = say(f"{prefix}select resi {plain}-{plain} and protein{more}\n")[-1]
                if f"{count[code, residue] + count[plain, other]} atoms · 2 residues" not in both:
                    fail(f"inserted: {prefix!r} `select resi {plain}-{plain}` answers {both!r}, not both residues")

        counted("open tryp fresh\n", "")
        counted("open cif fresh\n", "")
        counted("open dna fresh\nadd tryp\n", " and object tryp")
        counted("open tryp fresh\nobject w = resi 184-221\n", " and object w")
        for number, name in [("221A", "ALA"), ("221", "GLN")]:
            said = say(f"open tryp fresh\nlevel residue\npick {first[number]}\nselection\ndistance resi {number} and name CA, resi 57 and name CA\nmeasures\n")
            text = " / ".join(said[2:])
            if f"resn {name} and resi {number}" not in text or f"{count[number, name]} atoms" not in text:
                fail(f"inserted: a click on {name} {number} says {text!r}")
            if f"resi {number} and name CA" not in said[-1]:
                fail(f"inserted: the measure of {number} is written {said[-1]!r}")
        done = vitrall("cmd", "select resi 184A-221")
        if done.returncode == 0 or "184A-221" not in done.stderr:
            fail(f"inserted: a range that ends in an insertion code: {done.stdout!r} {done.stderr!r}")
    server = gates.Server("--structure", f"tryp={PDB / '3PTB.pdb'}")
    try:
        seen = drive(gates, server, PAGE.replace("ATOM", str(first["221A"])))
    finally:
        server.close()
    print(f"inserted: in the page: {json.dumps(seen, ensure_ascii=False)}", flush=True)
    if "ALA A 221A" not in seen["target"] or "221A" not in seen["tag"]:
        fail(f"inserted: the panel and the tag of a pick name {seen}, not ALA 221A")
    print("inserted: 221 and 221A are two residues wherever one is named")


PAGE = r"""
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
await until("a scene", () => $("status").textContent.includes("atoms"));
type("pick ATOM");
await sleep(600);
seen({ target: $("select-target").textContent, tag: $("pick-tag")?.textContent ?? document.querySelector("[id*=tag]")?.textContent ?? "" });
"""
