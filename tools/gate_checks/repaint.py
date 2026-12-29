"""The gate `repaint`: a colour goes on, comes off, and stays where it was put.

Colour rules at random on trypsin, a DNA and a peptide, and the view's own colours held against laws: `color default` gives back every
part as with no rule; a surface coloured by chain, structure or place has one colour a residue, and by chain is as it opens. In the
view: `color default` of a part gives that part back alone, and what it gave follows the base; two objects whose chains share a name
have two colours. In the panel: colours tried one after another on the same atoms leave one rule, each click undone by itself; the part
Carbons leaves the ribbon. The words the program uses for a colour can be typed, and its refusal and its help list them."""
from __future__ import annotations

import colorsys
import json
import subprocess
import tempfile
from pathlib import Path

import numpy as np

from .common import ROOT, fail, read_png
from .driven_page import drive

PDB = ROOT / "tests" / "data" / "pdb"
NAMES = "red orange yellow green cyan blue purple magenta pink white grey black teal".split()
SCHEMES = "element category chain ss rainbow".split()
LAWS = """
import { readFileSync } from "node:fs";
const from = (file) => import(process.argv[1] + "/web/src/core/" + file + ".ts");
const { decodeScene } = await from("scene"), { build, surfaceChainColors } = await from("palette"), { openingStyle, COLOR_MODES, COLOR_PARTS } = await from("style");
let seed = 5; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
const wrong = {}, same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]); let tried = 0;
for (const path of JSON.parse(readFileSync(0, "utf8"))) {
  const file = readFileSync(path), s = decodeScene(file.buffer.slice(file.byteOffset, file.byteOffset + file.length)), n = s.header.atoms;
  const every = new Uint8Array(n).fill(1), some = () => { const a = rnd(n), k = 1 + rnd(n); return every.map((_, i) => (i >= a && i < a + k ? 1 : 0)); };
  const colour = (value, mask, part) => ({ kind: Array.isArray(value) ? "color" : "scheme", value, ...(part ? { part } : {}), text: "x", mask });
  const law = (what, held) => { tried++; if (!held) wrong[what] = (wrong[what] ?? 0) + 1; };
  const seen = (style, rules) => { const b = build(s, style, rules); return { atoms: b.colors, cartoon: b.cartoonColors, surface: b.surfaceColors, own: surfaceChainColors(s, rules) }; };
  for (let k = 0; k < 40; k++) {
    const style = { ...openingStyle(s), color: COLOR_MODES[rnd(5)] }, rules = [];
    for (let j = 0; j < 4; j++) rules.push(colour(rnd(2) ? [9, 9, rnd(256)] : [...COLOR_MODES, "default"][rnd(6)], some(), [undefined, ...COLOR_PARTS][rnd(4)]));
    const bare = seen(style, []), before = seen(style, rules), back = seen(style, [...rules, colour("default", every)]);
    law("`color default, all` does not give back what there is with no colour rule", Object.keys(bare).every((part) => same(bare[part], back[part])));
    for (const part of COLOR_PARTS) {
      const one = seen(style, [...rules, colour("default", every, part)]);
      law(`\\`color default, all, ${part}\\` does not give the ${part} back alone`, COLOR_PARTS.every((p) => same(one[p], (p === part ? bare : before)[p])));
    }
  }
  for (const mode of ["element", "category"]) {
    law(`a surface under \\`color ${mode}, all\\` has not the atoms' colours`, same(surfaceChainColors(s, [colour(mode, every)]), build(s, { ...openingStyle(s), color: mode }, []).colors));
  }
  for (const mode of ["chain", "ss", "rainbow"]) {
    const c = surfaceChainColors(s, [colour(mode, every)]), first = new Map();
    law(`a surface under \\`color ${mode}, all\\` has residues of several colours`, c.every((v, i) => { const r = s.residueIndex[i]; if (!first.has(r)) first.set(r, v); return first.get(r) === v; }));
    if (mode === "chain") law("`color chain, all` changes a surface coloured by chain", same(c, surfaceChainColors(s, [])));
  }
}
console.log(JSON.stringify({ wrong, tried }));
"""
PANEL = r"""
const wrong = [], must = (what, ok, got) => { if (!ok) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const command = $("console-input"), log = $("console-log");
const settle = async (n) => { for (let k = 0; k < 200; k++) { await sleep(20); const last = log.lastElementChild; if (log.childElementCount > n && last && !last.className.includes("console-command") && !last.className.includes("console-panel")) return last.textContent; } return "no answer"; };
const enter = async (line) => { const n = log.childElementCount; command.value = line; command.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return settle(n); };
const swatch = (k) => document.querySelectorAll("#select-swatches button")[k], hex = (k) => getComputedStyle(swatch(k)).getPropertyValue("--swatch").trim();
const click = async (k) => { const n = log.childElementCount; swatch(k).click(); return settle(n); }, rules = () => enter("rules"), of = (text) => (text.match(/ · \d+ /g) ?? []).length;
await until("the view", () => $("fps").textContent === "refined"); await sleep(300);
await enter("select resi 57"); for (const k of [0, 1, 2, 3]) await click(k);
let said = await rules(); must("four colours tried on the same atoms do not leave one rule, the last", of(said) === 1 && said.includes(hex(3)), said);
await enter("undo"); said = await rules(); must("undo does not go back to the colour tried before", of(said) === 1 && said.includes(hex(2)), said);
await click(1); await enter("select resi 102"); await click(1); await click(2); said = await rules(); must("a colour on other atoms takes the place of the first's", said.includes(`colour ${hex(1)} resi 57`) && said.includes(`colour ${hex(2)} resi 102`) && !said.includes(`colour ${hex(1)} resi 102`), said);
await enter("reset"); await enter("select resi 57"); await click(0); await enter(`color ${hex(4)}, resi 57`); await click(1); said = await rules(); must("a colour tried rewrites a rule that was typed", of(said) === 3 && said.includes(hex(4)), said);
await enter("reset"); await enter("select resi 57"); await click(0); $("part-carbons").click(); await click(1); said = await rules(); must("the part Carbons rewrites the colour of all the atoms, or is not of the atoms alone", of(said) === 2 && said.includes(hex(0)) && said.includes(`atoms colour ${hex(1)}`), said);
await click(2); said = await rules(); must("colours tried on the carbons do not leave one rule", of(said) === 2 && said.includes(hex(2)) && !said.includes(hex(1)), said);
seen({ wrong });
"""


def hue(picture: np.ndarray) -> float:
    """The hue, in degrees, most of the coloured points of a picture have."""
    points = picture.reshape(-1, 3) / 255
    coloured = points[(points.max(1) - points.min(1)) > 0.25]
    if len(coloured) < 200:
        fail(f"repaint: only {len(coloured)} coloured points in a picture of an object")
    count = np.bincount([int(colorsys.rgb_to_hsv(*p)[0] * 36) for p in coloured], minlength=36)
    return float(count.argmax() * 10)


def check(gates) -> None:
    from vitrall import formats, scene
    with tempfile.TemporaryDirectory() as folder:
        files = []
        for name in ("3PTB", "1BNA", "1L2Y"):
            path = Path(folder) / f"{name}.vtrl"
            path.write_bytes(scene.encode(formats.load(PDB / f"{name}.pdb")))
            files.append(str(path))
        done = subprocess.run([gates.node(), "--input-type=module", "-e", LAWS, str(ROOT)], input=json.dumps(files), capture_output=True, text=True)
    if done.returncode:
        fail(f"repaint: the view's colours: {done.stderr.strip()[-600:]}")
    laws = json.loads(done.stdout)
    if laws["wrong"]:
        fail("repaint: " + "; ".join(f"{what} ({n} times)" for what, n in laws["wrong"].items()))

    with gates.served_view([("tryp", PDB / "3PTB.pdb"), ("egg", PDB / "2VB1.pdb")]) as (vitrall, until):
        until("the view", lambda: vitrall("cmd", "objects").returncode == 0)

        def say(*lines: str) -> list[str]:
            done = vitrall("cmd", stdin="\n".join(lines) + "\n")
            if done.returncode:
                fail(f"repaint: {lines}: {done.stderr.strip()!r}")
            return done.stdout.splitlines()

        def picture(*lines: str, name: str = "tryp") -> np.ndarray:
            return read_png(Path(say(f"open {name} fresh", *lines, "png repaint 480 360")[-1].split(" · saved ", 1)[1]))[:, :, :3].astype(int)

        some, S = "resi 40-60", ("draw licorice, resi 40-60", "surface protein", "opacity 60, protein, surface")
        for said, one, other in (
                ("`color default` does not give the colours back", (*S, f"color red, {some}", f"color default, {some}"), S),
                ("`color default` of the ribbon does not give it back alone", (*S, f"color red, {some}", f"color default, {some}, cartoon"), (*S, f"color red, {some}, atoms", f"color red, {some}, surface")),
                ("what `color default` gave does not follow the base", ("color red, all", "color default, all", "scheme rainbow"), ("scheme rainbow",)),
                ("`color chain, all, surface` changes a surface that is by chain", ("surface protein", "color chain, all, surface"), ("surface protein",)),
                ("a colour of the carbons alone, of the atoms, reaches the ribbon", ("color red, protein and elem C, atoms",), ())):
            if (picture(*one) != picture(*other)).any():
                fail(f"repaint: {said}: {'; '.join(one)}")
        if (picture(*S, f"color red, {some}") == picture(*S)).all():
            fail("repaint: a colour changes nothing: the pictures compared say nothing")

        two = [hue(picture("add egg", "reset", f"hide object {away}", "zoom all")) for away in ("egg", "tryp")]
        if min(abs(two[0] - two[1]), 360 - abs(two[0] - two[1])) < 30:
            fail(f"repaint: after `reset` the chains A of two objects have one colour (hues {two})")
        if abs(two[0] - 215) > 15:
            fail(f"repaint: the first object's chain A is no longer the first chain colour's blue (hue {two[0]})")
        session = picture("color default, resi 40-60, cartoon", "color chain, resi 70-80")
        lines = say("rules")[-1]
        if "default" not in lines or (session == picture()).all():
            fail(f"repaint: `rules` does not name a `default` rule: {lines!r}")

        for line in ("color molecule type, resi 40-60", "color Secondary structure, all, cartoon", "color category, all"):
            say(line)
        refused = vitrall("cmd", "color", "salmon,", "all")
        told = say("help color")[-1] if refused.returncode else ""
        for what, text in (("the refusal of `color salmon, all`", refused.stderr + refused.stdout), ("`help color`", "\n".join(say("help color")))):
            missing = [word for word in (*NAMES, *SCHEMES, "default") if word not in text]
            if missing:
                fail(f"repaint: {what} does not name {', '.join(missing)}: {text.strip()[:300]!r}")
        if not told:
            fail("repaint: `color salmon, all` is not refused")

    gates.bundle()
    server = gates.Server("--structure", f"s={PDB / '3PTB.pdb'}")
    try:
        got = drive(gates, server, PANEL, seconds=60, width=1500, height=900)
    finally:
        server.close()
    if got["wrong"]:
        fail("repaint: the panel: " + "\n  ".join(got["wrong"]))
    print(f"repaint: {laws['tried']} laws hold; `color default` gives each part back, two objects' chains have two colours, and colours tried leave one rule")
