"""The gate `unseen`: the interactions of a structure without hydrogens, as crystals come: what is sure is there, and what depends on where a hydrogen
turns is only possible.

tests/data/unseen/seen_*.json.gz are proteins whose hydrogens neutrons saw (PDB entries 2ZOI and 5MOP), sent without any: `hbonds` are the hydrogen
bonds that the hydrogens seen give, between the residues of `seen`, by the same criteria. bare_*.json.gz are what is within 8 Å of a ligand or a
residue in crystals without hydrogens, some with the record that the file has of the ligand's, and what is found there. gcp.cif is what is within 8 Å
of the nucleotide of 4DST, with those records, opened in a view."""
from __future__ import annotations

import concurrent.futures
import gzip
import json
import subprocess
import time

from .common import ROOT, fail, read_png
from .engine import ask, same

DATA = ROOT / "tests" / "data" / "unseen"
SAID = " · hydrogens missing from the file placed"
SURE, MISSED, POSSIBLE = 0.97, 0.03, 0.5  # of the sure, right; of those seen, neither sure nor possible; of the possible, right
DOTS = """
import { dotsOf } from "%s/web/src/gpu/dashes.ts";
const at = (d, possible) => dotsOf({ type: "hbond", a: [0, 0, 0], b: [d, 0, 0], ...(possible && { possible }) });
console.log(JSON.stringify([2.6, 2.9, 3.4].map((d) => [at(d), at(d, true)])));
"""


def kept(which: str) -> dict:
    return {p.name[:-8]: json.loads(gzip.decompress(p.read_bytes())) for p in sorted(DATA.glob(f"{which}_*.json.gz"))}


def neutrons() -> str:
    data, right, sure, possible, likely, real, missed = kept("seen"), 0, 0, 0, 0, 0, 0
    if len(data) < 2:
        fail(f"unseen: {len(data)} proteins seen by neutrons in {DATA}")
    for (name, x), (status, answer, seconds) in zip(data.items(), ask([x["system"] for x in data.values()])["answers"], strict=True):
        if status != 200 or seconds > 6:
            fail(f"unseen: {name}: {status} after {seconds:.1f} s, {str(answer)[:300]}")
        of, there, truth = [a["residue"] for a in x["system"]["atoms"]], set(x["seen"]), {tuple(p) for p in x["hbonds"]}
        found = {flag: {p for e in answer["events"] if e["type"] == "hbond" and bool(e.get("possible")) == flag
                        for p in [tuple(sorted((e["at_a"], e["at_b"])))] if of[p[0]] in there and of[p[1]] in there} for flag in (False, True)}
        right, sure = right + len(found[False] & truth), sure + len(found[False])
        likely, possible = likely + len(found[True] & truth), possible + len(found[True])
        real, missed = real + len(truth), missed + len(truth - found[False] - found[True])
    said = f"{right} of {sure} sure hydrogen bonds are seen by neutrons, {likely} of {possible} possible ones, and {missed} of {real} are missed"
    if not sure or right / sure < SURE or missed / real > MISSED or not possible or likely / possible < POSSIBLE:
        fail(f"unseen: {said}")
    return said


def crystals() -> str:
    data = kept("bare")
    if len(data) < 9:
        fail(f"unseen: {len(data)} systems in {DATA}")
    for (name, x), (status, answer, _) in zip(data.items(), ask([x["system"] for x in data.values()])["answers"], strict=True):
        if status != 200 or answer.get("placed") != x["placed"]:
            fail(f"unseen: {name}: {status}, placed {answer.get('placed')}, not {x['placed']}: {str(answer.get('error'))[:300]}")
        same(name, x["events"], answer["events"])
    events = [e for x in data.values() for e in x["events"]]
    return f"{len(events)} interactions of {len(data)} crystals, {sum('possible' in e for e in events)} only possible, as they are"


def refused() -> str:
    x = kept("bare")["bare_4dst_gcp202"]["system"]
    bad = [{**x, "residues": [{**x["residues"][0], "hydrogens": h}, *x["residues"][1:]]} for h in ([1], {"N": -1}, {"N": 1.5}, {"N": 9})]
    got = ask(bad)["answers"]
    if [s for s, _, _ in got] != [400] * 4 or not all("hydrogens" in a["error"] for _, a, _ in got):
        fail(f"unseen: records that are none answer {[(s, str(a)[:120]) for s, a, _ in got]}")
    return "a record that is none is refused"


def dots(gates) -> str:
    done = subprocess.run([gates.node(), "--input-type=module", "-e", DOTS % ROOT.as_uri()], text=True, capture_output=True, timeout=60)
    if done.returncode or not all(p >= 3 and 1.7 <= (s - 1) / (p - 1) <= 2.7 for s, p in json.loads(done.stdout)):
        fail(f"unseen: the dots of a sure line and of a possible one: {done.stdout.strip()} {done.stderr[-400:]}")
    return "a possible one has its dots twice as far apart"


def view(gates) -> str:
    """The file of a crystal in a view: the record it has of the nucleotide is used, the possible ones are listed so, hidden and shown."""
    want = kept("bare")["bare_4dst_gcp202"]["events"]
    count = lambda flag: sum(bool(e.get("possible")) == flag for e in want)  # noqa: E731
    with gates.served_view([("gcp", DATA / "gcp.cif")]) as (vitrall, until):
        until("the crystal open", lambda: vitrall("cmd", "objects").stdout.startswith("gcp ("), show=lambda: vitrall("cmd", "objects").stdout)
        say = lambda *lines: vitrall("cmd", stdin="\n".join(lines) + "\n").stdout.splitlines()  # noqa: E731
        said = say("interactions resn GCP")
        first = next((k for k, line in enumerate(said) if line.startswith("interactions · ") and "asking" not in line), None)
        if first is None:
            fail(f"unseen: `interactions resn GCP` answers {said}")
        rows = [line.strip() for line in said[first + 1:]]
        if not said[first].startswith(f"interactions · {count(False)} (") or f") · {count(True)} possible (" not in said[first] or not said[first].endswith(SAID):
            fail(f"unseen: the first line is {said[first]!r}: {count(False)} sure, {count(True)} possible, and the hydrogens placed, none by geometry alone")
        if len(rows) != len(want) or sum(r.endswith(" · possible") for r in rows) != count(True):
            fail(f"unseen: {len(rows)} rows, {sum(r.endswith(' · possible') for r in rows)} of them ending with ` · possible`: {rows[:6]}")
        pictures = []
        for line in (None, "interactions possible off", "interactions possible on"):
            answer = say(*([line] if line else []), "png unseen 640 480")
            if line and line.replace("interactions ", "interactions · ") not in answer:
                fail(f"unseen: `{line}` answers {answer}")
            path = next((x.split(" · saved ", 1)[1] for x in answer if " · saved " in x), None)
            if path is None:
                fail(f"unseen: `png` answers {answer}")
            pictures.append(read_png(path)[..., :3].astype(int))
    unlike = lambda a, b: int((abs(a - b).sum(-1) > 45).sum())  # noqa: E731
    if unlike(pictures[0], pictures[2]) > 30 or unlike(pictures[0], pictures[1]) < 100:
        fail(f"unseen: hiding the possible ones changes {unlike(pictures[0], pictures[1])} pixels, and showing them again leaves {unlike(pictures[0], pictures[2])}")
    return f"a crystal opened alone has them: {said[first]}"


def check(gates) -> None:
    began = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        for job in [pool.submit(neutrons), pool.submit(crystals), pool.submit(refused), pool.submit(dots, gates), pool.submit(view, gates)]:
            print(f"unseen: {job.result()}", flush=True)
    print(f"unseen: what no crystal shows is placed, or said to be possible ({time.perf_counter() - began:.0f} s)")
