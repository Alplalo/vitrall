"""The gate `engine`: Vitrall finds the interactions by itself, and finds what is there.

tests/data/interactions holds systems of public structures (PDB entries, their hydrogens placed by ChimeraX's addh; as deposited, 3PTB, 1HSG and
1FKG, this one with its polar hydrogens alone) as the view sends them, with the interactions of each: those the engine they come from found, and what it missed: the rings of a haem, the charge of NAD+ and of thiamine, a sodium, an O2 by the one O that the iron
holds. tests/data/ligands.json.gz holds ligands of the PDB's chemical component dictionary, with the charge it gives each: with all their hydrogens,
and, with `positions`, without those of their carbons. Then a view opened with a file alone, and nothing of what named that engine left."""
from __future__ import annotations

import concurrent.futures
import gzip
import json
import os
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

from .common import ROOT, fail

KEPT = ROOT / "tests" / "data" / "interactions"
LIGANDS = ROOT / "tests" / "data" / "ligands.json.gz"
MEASURED = ("d", "d2", "ang", "ang2")
NEAR = 2e-3  # the measures are kept with three decimals
KINDS = {"hbond", "salt_bridge", "salt_bridge_water", "hydrophobic", "pi_stacking", "pi_t", "cation_pi", "halogen", "metal", "water_bridge", "water_bridge2"}
GONE = ("VITRALL_INTERACTIONS", "--interactions")
ASK = """
import json, sys, time
from vitrall import interactions
out = []
for body in json.load(sys.stdin):
    began = time.perf_counter()
    status, answer = interactions.answer(json.dumps(body).encode())
    out.append((int(status), answer, time.perf_counter() - began))
json.dump({"answers": out, "beside": sorted(m for m in sys.modules if m.split(".")[0] in ("scipy",))}, sys.stdout, allow_nan=False)
"""

CHARGES = """
import json, sys, time
from vitrall.noncovalent.valence import formal_charges
out = []
for x in json.load(sys.stdin):
    began = time.perf_counter()
    charges, extra, unknown = formal_charges(x["elements"], [tuple(b) for b in x["bonds"]], x.get("positions"))
    out.append(([int(q) for q in charges], len(unknown), time.perf_counter() - began))
json.dump(out, sys.stdout)
"""


def ask(bodies: list, script: str = ASK):
    """What the script says of these, in a Python that has this checkout's vitrall and an empty home."""
    with tempfile.TemporaryDirectory(prefix="vitrall-engine-") as home:
        env = {k: v for k, v in os.environ.items() if not k.startswith(("VITRALL_", "PYTHON"))} | {"HOME": home, "PYTHONPATH": str(ROOT / "src")}
        done = subprocess.run([sys.executable, "-B", "-c", script], input=json.dumps(bodies), env=env, cwd=home, text=True, capture_output=True, timeout=300)
    if done.returncode:
        fail(f"engine: vitrall does not run it: {done.stderr.strip()[-1200:]}")
    return json.loads(done.stdout)


def key(event: dict) -> str:
    """What an interaction is, its measures aside."""
    said = {k: v for k, v in event.items() if k not in MEASURED and k != "cumple"}
    return json.dumps(said | {"salt": bool(event.get("salt"))}, sort_keys=True)


def same(name: str, kept: list, found: list) -> None:
    a, b = Counter(map(key, kept)), Counter(map(key, found))
    if a != b:
        fail(f"engine: {name}: {sum((a - b).values())} interactions of {len(kept)} are not found and {sum((b - a).values())} are not there; "
             f"missing {list((a - b))[:2]}, more {list((b - a))[:2]}")
    at = {key(e): e for e in kept}
    for e in found:
        for k in MEASURED:
            got, was = e.get(k), at[key(e)][k]  # none: what nobody can measure of a hydrogen that turns
            if (got is None) != (was is None) or got is not None and abs(got - was) > NEAR:
                fail(f"engine: {name}: {k} of {key(e)} is {got!r}, not {was}")
        if e.get("cumple") != 1:
            fail(f"engine: {name}: `cumple` is {e.get('cumple')!r}, not 1, in {key(e)}")


def frozen() -> str:
    files = sorted(KEPT.glob("*.json.gz"))
    kept = {p.name[:-8]: json.loads(gzip.decompress(p.read_bytes())) for p in files}
    kinds = Counter(e["type"] for x in kept.values() for e in x["events"])
    if len(files) < 25 or set(kinds) != KINDS:
        fail(f"engine: {len(files)} systems in {KEPT}, with {sorted(kinds)}")
    got = ask([x["system"] for x in kept.values()])
    if got["beside"]:
        fail(f"engine: vitrall imports {got['beside']}: numpy alone")
    for (name, x), (status, answer, seconds) in zip(kept.items(), got["answers"], strict=True):
        if status != 200 or not {"events"} <= set(answer) <= {"events", "placed"}:
            fail(f"engine: {name}: {status}, {str(answer)[:300]}")
        same(name, x["events"], answer["events"])
        if seconds > 3:
            fail(f"engine: {name}: {seconds:.1f} s for {len(x['system']['atoms'])} atoms")
    return f"{sum(kinds.values())} interactions of {len(kinds)} kinds in {len(files)} systems, as they are"


def ligands() -> str:
    """The charge of each ligand, as the dictionary gives it: from its valences, no list of groups being long enough."""
    kept = json.loads(gzip.decompress(LIGANDS.read_bytes()))
    got = ask(kept, CHARGES)
    wrong = [f"{x['id']}{' without the hydrogens of its carbons' if 'positions' in x else ''}: {sum(q)}{f', {n} atoms unknown' if n else ''}, not {x['charge']}"
             for x, (q, n, _) in zip(kept, got, strict=True) if n or sum(q) != x["charge"] or len(q) != len(x["elements"])]
    if wrong:
        fail(f"engine: {len(wrong)} of {len(kept)} ligands have another charge: {wrong[:8]}")
    if (slow := max(t for _, _, t in got)) > 0.5 or sum(t for _, _, t in got) > 10:
        fail(f"engine: a ligand's charges take {slow:.2f} s")
    return f"the charge of {len(kept)} ligands, {sum('positions' in x for x in kept)} without the hydrogens of their carbons"


def refused() -> str:
    """Bad systems, a group of water alone, and one with nothing beside it."""
    x = json.loads(gzip.decompress((KEPT / "3ptbh_ben1.json.gz").read_bytes()))["system"]
    water = next(k for k, r in enumerate(x["residues"]) if r["name"] == "HOH")
    alone = {**x, "a": list(range(len(x["residues"])))}
    got = ask([{}, {**x, "a": [water]}, {**x, "bonds": [[0, 10**6]]}, alone])["answers"]
    if [s for s, _, _ in got] != [400, 400, 400, 200] or "water" not in got[1][1]["error"] or got[3][1].get("events") != []:
        fail(f"engine: what is no system answers {[(s, str(a)[:160]) for s, a, _ in got]}")
    return "what is no system is refused"


def helps() -> str:
    env = dict(os.environ, PYTHONPATH=str(ROOT / "src"), VITRALL_INTERACTIONS="/nowhere/at/all")
    for words in (("--help",), ("serve", "--help"), ("check", "--help"), ("shot", "--help")):
        said = subprocess.run([sys.executable, "-B", "-m", "vitrall.cli", *words], env=env, text=True, capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
        if said.returncode or (named := [w for w in GONE if w in said.stdout + said.stderr]):
            fail(f"engine: `vitrall {' '.join(words)}` ends with {said.returncode} and names {named if not said.returncode else said.stderr[-300:]}")
    left = [f"{p.relative_to(ROOT)}: {w}" for folder in ("src", "web/src", "tests", "web/test") for p in sorted((ROOT / folder).rglob("*")) if p.suffix in (".py", ".ts")
            for w in (GONE[:1] if folder == "tests" else GONE) if w in p.read_text(encoding="utf-8")]  # a test may give the option, and see it refused
    left += [f"{p.name}: {w}" for p in (ROOT / "README.md", ROOT / "docs" / "manual.md") for w in GONE if w in p.read_text(encoding="utf-8")]
    if left:
        fail(f"engine: {len(left)} places still name what is gone: {left[:8]}")
    return "nothing asks for a folder"


def seen(gates) -> str:
    """The docking of trypsin opened alone: its lines, one for each line drawn, and which are of the salt bridge."""
    receptor, poses = gates.POSE_FIXTURES / "3PTB_receptor.pdbqt", gates.POSE_FIXTURES / "benzamidine_vina_out.pdbqt"
    with gates.served_view([], ("--poses", f"dock={receptor},{poses}")) as (vitrall, until):
        until("the docking open", lambda: vitrall("cmd", "objects").stdout.startswith("dock ("), show=lambda: vitrall("cmd", "objects").stdout)
        done = vitrall("cmd", stdin="pose 1\ninteractions resn UNL\n")
        said = done.stdout.splitlines()
    if done.returncode or (first := next((k for k, line in enumerate(said) if line.startswith("interactions · ")), None)) is None:
        fail(f"engine: `interactions resn UNL` with no option gives {done.returncode}: {said} {done.stderr!r}")
    rows = [line.strip() for line in said[first + 1:]]
    asp = [r for r in rows if r.startswith("hbond · ") and "ASP 171" in r]
    if "hydrogens" in said[first] or not said[first].startswith(f"interactions · {len(rows)} (") or len([r for r in rows if r.startswith("salt_bridge · ")]) != 1 or len(asp) != 2:
        fail(f"engine: pose 1 answers {said[first:]}: one salt bridge with ASP 171, and its two hydrogen bonds")
    if [r for r in rows if r.endswith(" · in the salt bridge")] != asp:
        fail(f"engine: the hydrogen bonds with ASP 171 alone end with ` · in the salt bridge`: {rows}")
    return f"a file opened alone has them: {said[first]}"


def check(gates) -> None:
    began = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        for job in [pool.submit(frozen), pool.submit(ligands), pool.submit(refused), pool.submit(helps), pool.submit(seen, gates)]:
            print(f"engine: {job.result()}", flush=True)
    print(f"engine: Vitrall finds the interactions by itself ({time.perf_counter() - began:.0f} s)")
