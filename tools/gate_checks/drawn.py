"""The gate `drawn`: what is seen of each atom is what was said of it.

Rules at random on trypsin, haemoglobin, a DNA and a peptide with its hydrogens, and what the view's own code then draws held
against laws: what is shown is seen, or its ribbon is; what is hidden is not; `hide` makes nothing appear, and `show` of the same
atoms brings back the picture there was; `show cartoon` gives the ribbon; spacefill has no holes; backbone atoms named are drawn;
an atom of no bond is a ball. Then, in the view: an object hidden takes its atoms with it, the interactions' partners among them,
and the lines that end on them, measured or found, and brings them back when shown."""
from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png

PDB = ROOT / "tests" / "data" / "pdb"
CASES = {
    "3PTB": ["protein", "resn BEN", "ion", "water", "all", "resi 30-40", "byres within 5 of resn BEN and protein", "within 5 of resn BEN",
             "resi 57 and name N", "name CB", "name CA", "resi 189"],
    "4HHB": ["protein", "resn HEM", "chain A", "all", "water", "resi 30-40", "byres within 5 of resn HEM and protein", "resi 87 and name N"],
    "1BNA": ["nucleic", "water", "all", "chain A", "resi 1-6", "resi 3 and name P"],
    "1L2Y": ["protein", "all", "elem H", "resi 5-9", "resi 6", "resi 6 and name N", "within 4 of resi 6"],
}
LAWS = """
import { readFileSync } from "node:fs";
const from = (file) => import(process.argv[1] + "/web/src/core/" + file + ".ts");
const { decodeScene } = await from("scene"), { selectAtoms } = await from("select"), { secondaryStructure } = await from("secondary");
const { build, drawAsLicorice } = await from("palette"), { REPRESENTATIONS, openingStyle } = await from("style"), { cartoonMesh, nucleotideAtoms } = await from("cartoon");
let seed = 7;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n; };
const broken = {}; let steps = 0;
const BASE = 0, SHOWN = 1, BUT_H = 2, HIDDEN = 3;
for (const [name, path, texts] of JSON.parse(readFileSync(0, "utf8"))) {
  const file = readFileSync(path), s = decodeScene(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  const n = s.header.atoms, R = s.header.residues, of = s.residueIndex, names = s.header.names.atoms, kinds = s.header.categories;
  const masks = Object.fromEntries(texts.map((t) => [t, selectAtoms(s, t)])), codes = secondaryStructure(s), { guide } = nucleotideAtoms(s);
  const kind = Array.from(s.categories, (c, i) => (kinds[c] === "water" ? 1 : kinds[c] === "ion" ? 2 : 0)), light = Array.from(s.elements, (z) => z === 1);
  const alone = new Uint8Array(n).fill(1); for (const i of s.bonds) alone[i] = 0;
  const anchor = new Int32Array(R).fill(-1);
  for (let i = 0; i < n; i++) { const r = of[i]; if (guide[r] >= 0) anchor[r] = guide[r]; else if (anchor[r] < 0 && names[s.atomNames[i]] === "CA" && codes[r] >= 1 && codes[r] <= 3) anchor[r] = i; }
  const small = Object.fromEntries(texts.map((t) => [t, masks[t].every((v, i) => !v || kind[i] || light[i])]));
  const backbone = Object.fromEntries(texts.map((t) => [t, masks[t].every((v, i) => !v || ["N", "C", "O", "P", "OP1", "OP2"].includes(names[s.atomNames[i]]))]));
  const look = ({ style, rules }) => {
    const b = build(s, style, rules, null); let ribbon = b.cartoon, none = null;
    if (ribbon.includes(1)) {
      const { drawn } = cartoonMesh(s, s.positions, codes, b.cartoon, b.cartoonColors); none = b.cartoon.map((v, r) => (v && !drawn[r] ? 1 : 0));
      if (none.includes(1)) { drawAsLicorice(s, style, rules, b, none, null); ribbon = b.cartoon.map((v, r) => (none[r] ? 0 : v)); }
    }
    return { r: Array.from({ length: n }, (_, i) => b.atoms[4 * i + 3]), ribbon, none };
  };
  const lines = [];
  for (const t of texts) {
    const rule = (kind, value) => ({ kind, value, text: t, mask: masks[t] });
    lines.push({ say: `hide ${t}`, is: "hide", t, rule: rule("show", false) }, { say: `show ${t}`, is: "show", t, rule: rule("show", true) },
      { say: `show cartoon, ${t}`, is: "ribbon", t, rule: rule("cartoon", true) }, { say: `hide cartoon, ${t}`, is: "bare", t, rule: rule("cartoon", false) });
    for (const how of REPRESENTATIONS) lines.push({ say: `draw ${how}, ${t}`, is: "draw", how, t, rule: rule("representation", how) });
  }
  for (const how of REPRESENTATIONS) lines.push({ say: `style ${how}`, style: { representation: how } });
  for (const [key, word] of [["showWater", "water"], ["showIons", "ions"], ["showHydrogens", "hydrogens"]]) for (const on of [true, false]) lines.push({ say: `${word} ${on ? "on" : "off"}`, style: { [key]: on } });
  const start = { style: openingStyle(s), rules: [], said: new Uint8Array(n), hides: [] };
  const after = (was, { rule, style, is, t }) => {
    const now = { style: { ...was.style, ...style }, rules: rule ? [...was.rules, rule] : was.rules, said: was.said, hides: was.hides };
    if (is === "hide") { now.said = was.said.map((v, i) => (masks[t][i] ? HIDDEN : v)); now.hides = [...was.hides, { t, said: was.said }]; }
    if (is === "show") {
      const undone = small[t] ? undefined : was.hides.findLast((h) => masks[h.t].every((v, i) => v === masks[t][i]));
      now.said = was.said.map((v, i) => (!masks[t][i] ? v : undone ? (undone.said[i] === HIDDEN ? BASE : undone.said[i]) : small[t] || !light[i] ? SHOWN : BUT_H));
    }
    return now;
  };
  const shown = ({ style, said }) => Array.from(said, (v, i) => v !== HIDDEN && (v === SHOWN || ((style.showHydrogens || !light[i]) && (v === BUT_H || !((kind[i] === 1 && !style.showWater) || (kind[i] === 2 && !style.showIons))))));
  for (let turn = 0; turn < 90; turn++) {
    let state = start, a = look(state); const told = [];
    for (let k = 1 + rnd(4); k > 0; k--) {
      const line = lines[rnd(lines.length)], m = line.t && masks[line.t], was = state;
      state = after(was, line); told.push(line.say); steps++;
      const b = look(state), on = shown(state), breaks = (law) => { if (!broken[law] || told.length < broken[law].length - 1) broken[law] = [name, ...told]; };
      const ribbonOf = (i) => b.ribbon[of[i]] === 1, held = (i) => anchor[of[i]] >= 0 && !on[anchor[of[i]]];
      if (b.r.some((r, i) => r > 0 && !on[i])) breaks("what is hidden, or its kind off, is drawn");
      if (b.r.some((r, i) => !r && on[i] && !ribbonOf(i) && !held(i))) breaks("what is shown is neither drawn nor in a ribbon");
      if (b.r.some((r, i) => r > 0 && alone[i] && r < .28 * s.radii[i] - 1e-3)) breaks("an atom of no bond is a dot");
      if (line.is === "hide") {
        if (anchor.some((i, r) => i >= 0 && m[i] && b.ribbon[r])) breaks("`hide` leaves the ribbon of what it hides");
        if (b.r.some((r, i) => r > 0 && !a.r[i] && !b.none?.[of[i]]) || b.ribbon.some((v, r) => v && !a.ribbon[r])) breaks("`hide` makes something appear");
        if (!was.rules.some((q) => q.kind === "show" && q.mask.some((v, i) => v && m[i])) && !small[line.t]) {
          const c = look(after(state, { is: "show", t: line.t, rule: { kind: "show", value: true, text: line.t, mask: m } }));
          if (c.r.some((r, i) => r !== a.r[i]) || c.ribbon.some((v, r) => v !== a.ribbon[r])) breaks("`show` after `hide` is not the picture there was");
        }
      }
      if (line.is === "ribbon" && anchor.some((i, r) => i >= 0 && m[i] && !b.ribbon[r] && !b.none?.[r])) breaks("`show cartoon` gives no ribbon");
      if (line.how === "spacefill" && b.r.some((r, i) => m[i] && on[i] && Math.abs(r - s.radii[i]) > 1e-3)) breaks("spacefill has holes");
      if (line.how === "licorice" && backbone[line.t] && b.r.some((r, i) => m[i] && on[i] && !r)) breaks("backbone atoms named are not drawn");
      a = b;
    }
  }
}
console.log(JSON.stringify({ steps, broken }));
"""


def laws(node: str) -> None:
    from vitrall import formats, scene
    with tempfile.TemporaryDirectory(prefix="vitrall-drawn-") as folder:
        given = []
        for name, texts in CASES.items():
            path = Path(folder) / f"{name}.vtrl"
            path.write_bytes(scene.encode(formats.load(PDB / f"{name}.pdb")))
            given.append([name, str(path), texts])
        done = subprocess.run([node, "--input-type=module", "-e", LAWS, str(ROOT)], input=json.dumps(given), capture_output=True, text=True, timeout=120)
    if done.returncode:
        fail(f"drawn: node: {done.stderr.strip()[-600:]}")
    found = json.loads(done.stdout)
    if found["broken"]:
        fail("drawn: " + "; ".join(f"{law}: {told[0]}, `{'; '.join(told[1:])}`" for law, told in found["broken"].items()))
    print(f"drawn: {found['steps']} lines at random on {', '.join(CASES)}: what is seen is what was said")


def check(gates) -> None:
    laws(gates.node())
    with gates.served_view([("tryp", PDB / "3PTB.pdb")], ()) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"drawn: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def picture(*lines: str) -> np.ndarray:
            said = say(*lines, "select none", "png drawn 640 480")[-1]
            return read_png(Path(said.split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        def differ(a: np.ndarray, b: np.ndarray) -> float:
            return float((np.abs(a - b).sum(-1) > 0).mean())

        start = ("open tryp fresh", "object lig = resn BEN, move", "orient object lig", "zoom byres within 5 of object lig")
        for what, line, off in (("the distance", "distance resi 189 and name CG, object lig", "measures off"),
                                ("the interactions and their partners", "interactions object lig", "interactions off")):
            alone = picture(*start, "object tryp off")
            whole = picture(*start, line)
            if (seen := differ(whole, picture(*start))) < .0005:
                fail(f"drawn: `{line}` draws nothing ({seen:.3%} of the picture)")
            hidden = picture(*start, line, "object tryp off")
            if differ(hidden, alone) > 0:
                fail(f"drawn: {what} to an object hidden stay in the picture: {differ(hidden, alone):.2%} of it differs from the ligand alone")
            if differ(picture("object tryp on"), whole) > 0:
                fail(f"drawn: {what} do not come back with their object")
            say(off)
        print("drawn: an object hidden takes its atoms, the partners among them, and the lines that end on them; shown, all come back")
