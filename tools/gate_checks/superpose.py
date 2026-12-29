"""The gate `superpose`: one structure laid on another by its chains.

The structures are made here from entries of the repository, so the answer is known: a haemoglobin moved by a rigid motion, its
chains renamed and listed in another order, some of its residues mutated, taken away and renamed as Amber does, its letters taken
away. Laid on the one it came from, every residue left must be back where it was: the arithmetic is done here, on the places the
view says, with numpy. Then what is of the other one is left out of the interactions and the overlaps; undo; a session; the
refusals; and in the page, the button of the object's row."""
from __future__ import annotations

import json
import re
import shutil
import tempfile
from pathlib import Path

from .common import fail
from .driven_page import drive
from .place import _turned

SHIFT, TURN = (41.0, -17.5, 12.25), (0.1, -0.7, 0.1, 0.7)
AMBER = {"HIS": "HIE", "CYS": "CYX", "ASP": "ASH"}
MUTATED = {"ALA": "GLY", "LYS": "ARG"}


def _atoms(path: Path) -> list[str]:
    return [line for line in path.read_text().splitlines() if line.startswith("ATOM")]


def _made(lines: list[str], order: str, letters: dict[str, str], away=(), amber=False, mutate=0) -> list[str]:
    """The lines' chains in that order under those letters, moved; residues numbered `away` left out; every `mutate`-th of the residues
    MUTATED names another one, its side chain gone; Amber's names; its numbers on from one chain to the next without letters."""
    import numpy as np
    out, number, last = [], 0, None
    for chain in order:
        for line in (x for x in lines if x[21] == chain):
            here = int(line[22:26])
            if here in away:
                continue
            if (chain, here) != last:
                number, last = number + 1, (chain, here)
            name = line[17:20]
            if mutate and here % mutate == 0 and name in MUTATED:
                if line[12:16].strip() not in ("N", "CA", "C", "O"):
                    continue
                name = MUTATED[name]
            name = AMBER.get(name, name) if amber else name
            x, y, z = _turned(TURN, np.array([[float(line[k:k + 8]) for k in (30, 38, 46)]]))[0] + SHIFT
            letter = letters.get(chain, " ")
            out.append(f"{line[:17]}{name} {letter}{number if letter == ' ' else here:4d}{line[26:30]}{x:8.3f}{y:8.3f}{z:8.3f}{line[54:]}")
    return out


def check(gates) -> None:
    import numpy as np
    entries, folder = gates.PDB_ENTRIES, Path(tempfile.mkdtemp(prefix="vitrall-superpose-"))
    try:
        whole = _atoms(entries / "4HHB.pdb")
        chains = "".join(dict.fromkeys(x[21] for x in whole))
        made = {
            # What is made of 4HHB, and the pairing that is right (its chain, the one it was).
            "swapped": (_made(whole, "CBDA", {"A": "Z", "B": "A", "C": "B", "D": "C"}, away=range(40, 47), mutate=5), {"Z": "A", "A": "B", "B": "C", "C": "D"}),
            "amber": (_made(whole, "ABCD", {}, amber=True), {"1": "A", "2": "B", "3": "C", "4": "D"}),
            "one": (_made(whole, "B", {"B": "Q"}, away=range(1, 30)), None),
        }
        files = [("hb", entries / "4HHB.pdb")]
        for name, (lines, _) in made.items():
            (folder / f"{name}.pdb").write_text("\n".join([*lines, "END", ""]))
            files.append((name, folder / f"{name}.pdb"))
        files += [("tryp", entries / "3PTB.pdb"), ("dna", entries / "1BNA.pdb")]
        options = ("--orbital", f"benzene={gates.ROOT / 'tests' / 'data' / 'benzene_def2svp.molden'}")
        gates.own_import()
        from vitrall import formats
        at = {n: formats.load(p) for n, p in files}

        with gates.served_view(files, options, folder / "state") as (vitrall, _):
            def answer(line: str) -> tuple[int, str]:
                done = vitrall("cmd", *line.split(" "))
                return done.returncode, (done.stdout + done.stderr).strip()

            def cmd(line: str) -> str:
                code, said = answer(line)
                if code:
                    fail(f"superpose: `{line}` was refused: {said!r}")
                return said

            def place(name: str):
                w = Path(cmd("session save now").split(" · saved ", 1)[1]).read_text()
                m = re.search(rf"^place {name} ((?:\S+ ){{6}}\S+)", w, re.M)
                if not m:
                    fail(f"superpose: the session says no place of {name}: {w!r}")
                n = [float(x) for x in m[1].split()]
                return lambda p: _turned(n[3:], p) + n[:3]

            def back(name: str, what: str) -> float:
                """How far, at most, the atoms of the one made are from where they were made from."""
                put, moved = place(name), at[name].positions.astype(float)
                x, y, z, w = TURN
                size = x * x + y * y + z * z + w * w
                was = _turned((-x / size ** .5, -y / size ** .5, -z / size ** .5, w / size ** .5), moved - SHIFT)
                worst = float(np.linalg.norm(put(moved) - was, axis=1).max())
                if worst > 0.02:
                    fail(f"superpose: {what}: an atom is {worst:.3f} Å from where it was made from")
                return worst

            cmd("open hb")
            for name in ("swapped", "amber"):
                cmd(f"add {name}")
                view = cmd("view")
                said = cmd(f"superpose {name} on hb")
                pairs = dict(re.findall(r"(\w+) on (\w+)(?=[,\s])", said.split(" · ")[2] + " "))
                if pairs != made[name][1]:
                    fail(f"superpose: `superpose {name} on hb` pairs {pairs}, not {made[name][1]}: {said!r}")
                n = len({(x[21], x[22:27]) for x in made[name][0]})
                if f"· 0.00 Å over {n} CA, {'100' if name == 'amber' else '9'}" not in said or f"{n} within 2 Å" not in said:
                    fail(f"superpose: `superpose {name} on hb` of {n} residues answers {said!r}")
                if cmd("view") != view:
                    fail("superpose: the camera moved")
                back(name, f"{name} on hb")
                cmd("undo")
                if "where its file has it" not in cmd(f"place {name}"):
                    fail("superpose: `undo` does not take it back")
                cmd("redo")
                back(name, "`redo`")
                cmd(f"close {name}")
            print("superpose: chains swapped, mutated, cut, without letters: each on its own, back where it was made from", flush=True)

            # One chain on four: the pairing named by hand, by a selection, and by itself the one that fits best.
            cmd("add one")
            said = cmd("superpose one on hb")
            if not re.search(r" · Q on [BD] · ", said) or ", 100 % identical" not in said:
                fail(f"superpose: a chain alone on four: {said!r}")
            for line in ("superpose one on hb, Q=B", "superpose one on object hb and chain B", "superpose object one and resi 40-120 on object hb and chain B, core"):
                said = cmd(line)
                back("one", f"`{line}`")
                if ("core" in line) != (" · core 0.00 Å over " in said):
                    fail(f"superpose: `{line}` answers {said!r}")

            # On one another they do not touch: what is of the other one is left out, unless both are asked for.
            alone = cmd("interactions object one and resi 63").splitlines()
            if " · hb left out, superposed" not in alone[0]:
                fail(f"superpose: `interactions` of the one laid says {alone[0]!r}")
            both = cmd("interactions object one and resi 63 or object hb and chain B and resi 63").splitlines()
            if "left out" in both[0] or len(both) <= len(alone):
                fail(f"superpose: `interactions` of atoms of both says {both[0]!r}, of one alone {alone[0]!r}")
            for line, out in (("overlaps", True), ("overlaps object one", True), ("overlaps chain B or chain Q", False)):
                said = cmd(line)
                # Every pair counts, those with an atom not drawn too: laid on one another, each atom is on its equal.
                pairs = sum(int(n) for found in re.findall(r"overlaps · (\d+) pair|· (\d+) more with hidden", said.splitlines()[0]) for n in found if n)
                if ("left out, superposed" in said) != out or (pairs > 200 if out else pairs < 1000):
                    fail(f"superpose: `{line}` of two laid on one another says {said.splitlines()[0]!r}")
            told = cmd("overlaps object one")
            saved = Path(cmd("session save laid").split(" · saved ", 1)[1]).read_text()
            if not re.search(r"^# superpose · one on hb .*\nplace one .* on hb$", saved, re.M):
                fail(f"superpose: the session does not say what was laid on what: {saved!r}")
            cmd("session open laid")
            if cmd("overlaps object one") != told:
                fail("superpose: a session opened again answers `overlaps object one` otherwise")
            cmd("place one 1 0 0 0 0 0 1")
            if "left out" in cmd("overlaps object one") or "# superpose" in Path(cmd("session save laid").split(" · saved ", 1)[1]).read_text():
                fail("superpose: moved since, one is still said to be laid on hb")

            cmd("add tryp")
            cmd("add dna")
            for line, words in (("superpose tryp on hb", "no chain alike"), ("superpose tryp on dna", "no chain alike"), ("superpose tryp", "A on B"),
                                ("superpose tryp on tryp", "both are of tryp"), ("superpose resi 5 on hb", "has atoms of"), ("superpose tryp on hb, X=A", "no chain X"),
                                ("superpose object tryp and resn BEN on hb", "protein or nucleic"), ("superpose nobody on hb", "nobody"), ("align tryp, hb", "superpose tryp on hb")):
                code, said = answer(line)
                if code == 0 or words not in said:
                    fail(f"superpose: `{line}` should be refused with {words!r}: {said!r}")
            if "where its file has it" not in cmd("place tryp"):
                fail("superpose: refused, it moved tryp")
            cmd("superpose object tryp and resi 50-90 on object hb and chain A and resi 10-50")
        print("superpose: by hand, the interactions and overlaps of one alone, sessions and refusals as they should be", flush=True)

        server = gates.Server(*(w for n, p in files for w in ("--structure", f"{n}={p}")), *options)
        try:
            seen = drive(gates, server, PAGE)
        finally:
            server.close()
        want = {"rows": [["Superpose on another", True], ["Superpose on hb", False], ["Superpose on hb", True]], "said": True}
        if seen != want:
            fail(f"superpose: in the page: {json.dumps(seen, ensure_ascii=False)}, not {want}")
        print("superpose: in the page, an object's menu lays it on the first, greyed where it cannot", flush=True)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


PAGE = r"""
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
await until("the first scene", () => $("status").textContent.includes("atoms"));
type("add swapped");
await until("two rows", () => document.querySelectorAll("#objects li").length === 2);
type("add dna");
await until("three rows", () => document.querySelectorAll("#objects li").length === 3);
const row = async (k) => {
  document.querySelectorAll("#objects li .object-more")[k].click();
  await sleep(60);
  return [...document.querySelectorAll("[role=menu] [role=menuitem]")].find((i) => i.getBoundingClientRect().width > 0 && i.textContent.startsWith("Superpose"));
};
const rows = [];
for (let k = 0; k < 3; k++) {
  const found = await row(k);
  rows.push([found.firstElementChild.textContent, found.getAttribute("aria-disabled") === "true"]);
  found.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}
(await row(1)).click();
await sleep(1500);
seen({ rows, said: document.body.textContent.includes("superpose · swapped on hb · ") });
"""
