"""The gate `clicked`: what is seen in the picture is what a click takes. On trypsin (3PTB) as sticks, thinner sticks, balls and
sticks, a metal's rods of glass, ribbon, sticks before the ribbon, cut by the front plane and under a surface, the picture itself is
read: a click anywhere on what is drawn picks something, on an atom's colour an atom of that colour; a few pixels off it, still
something; farther, nothing. And over the view the pointer is an arrow of the page's own, its tip where it picks, that turns into
a closed hand only while a drag turns the view."""
from __future__ import annotations

import json

from .common import ROOT, fail
from .driven_page import drive

HUES = ("#ff2020", "#e8e800", "#10d010", "#00d8e8", "#3030ff", "#f020f0")
SHOWN = "resn BEN or resi 189 or resi 190 or resi 215 or resi 228"
CALCIUM = "resn CA or resi 70 or resi 72 or resi 75 or resi 80"

PAGE = r"""
const wrong = [], said = [], must = (what, ok, got) => { if (!ok && wrong.length < 14) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const view = $("view"), command = $("console-input"), log = $("console-log"), lines = [];
new MutationObserver((all) => { for (const { addedNodes } of all) lines.push(...addedNodes); }).observe(log, { childList: true });
const enter = async (line) => {
  const n = lines.length; command.value = line; command.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let k = 0; k < 400; k++) { await sleep(15); const last = lines.at(-1); if (lines.length > n && !last.className.includes("console-command") && !/waiting for|…$/.test(last.textContent)) break; }
  if (lines.at(-1)?.className.includes("error")) throw new Error(`${line}: ${lines.at(-1).textContent}`);
};
await until("the view", () => $("fps").textContent === "refined");

// 1. The pointer.
const style = () => getComputedStyle(view).cursor, press = (type, x, y, more = {}) => { const b = view.getBoundingClientRect(); view.dispatchEvent(new PointerEvent(type, { button: 0, pointerId: 1, bubbles: true, clientX: b.left + x, clientY: b.top + y, ...more })); };
const [, url, hx, hy, rest] = style().match(/^url\("?([^")]+)"?\) (\d+) (\d+), (.+)$/) ?? [];
must("over the view the pointer is no picture with a tip, then the arrow of always", url && new URL(url).origin === location.origin && rest === "default", style());
if (url) {
  const image = new Image(); image.src = url; await image.decode();
  const w = image.naturalWidth, h = image.naturalHeight, paper = document.createElement("canvas"); paper.width = w; paper.height = h;
  must("the pointer is not between 16 and 32 pixels", w >= 16 && w <= 32 && h >= 16 && h <= 32, [w, h]);
  const pen = paper.getContext("2d"); pen.drawImage(image, 0, 0); const p = pen.getImageData(0, 0, w, h).data, on = [];
  for (let k = 0; k < w * h; k++) if (p[k * 4 + 3] > 128) on.push([k % w, Math.floor(k / w), p[k * 4], p[k * 4 + 1], p[k * 4 + 2]]);
  const tip = on.reduce((a, b) => (b[0] + b[1] < a[0] + a[1] ? b : a), on[0] ?? [99, 99]);
  must("the pointer's tip is not where it picks", Math.hypot(tip[0] - hx, tip[1] - hy) <= 2.9 && on.every(([x, y]) => x >= hx - 3 && y >= hy - 3), [tip, hx, hy]);
  const some = (test) => on.filter(([, , r, g, b]) => test(r, g, b)).length;
  must("the pointer has not the ink, the cream and the selection's amber", some((r, g, b) => r + g + b < 160) > 20 && some((r, g, b) => Math.min(r, g, b) > 200) > 20 && some((r, g, b) => r > 220 && g > 150 && g < 200 && b < 110) > 10, on.length);
}
const still = style(); press("pointerdown", 300, 300); press("pointermove", 301, 301); must("a press alone changes the pointer", style() === still, style());
press("pointermove", 340, 330); must("while a drag turns the view the pointer is no closed hand", style() === "grabbing", style());
press("pointerup", 340, 330); must("the drag over, the pointer does not come back", style() === still, style());
press("pointerdown", 300, 300, { button: 2 }); press("pointermove", 340, 330, { button: 2 }); must("while a drag moves the view aside the pointer is no closed hand", style() === "grabbing", style()); press("pointercancel", 340, 330); must("a drag cut short leaves the hand", style() === still, style());

// 2. The clicks: the picture is read at the canvas's size in the page, and each pixel says what is there.
const W = Math.round(view.clientWidth), H = Math.round(view.clientHeight), paper = document.createElement("canvas"); paper.width = W; paper.height = H;
const pen = paper.getContext("2d", { willReadFrequently: true }); let drawings = 0;
onDrawing(() => { pen.drawImage(view, 0, 0, W, H); drawings++; });
const picture = async () => { const n = drawings; await enter("pick none"); await until("a drawing at rest", () => $("fps").textContent === "refined" && (drawings > n || n > 0)); await sleep(250); return pen.getImageData(0, 0, W, H).data; };
const hueOf = (r, g, b) => { const hi = Math.max(r, g, b), d = hi - Math.min(r, g, b); if (hi < 60 || d < 0.6 * hi) return -1; const h = hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4, k = Math.round(h) % 6; return Math.abs(h - Math.round(h)) < 0.3 ? k : -1; };
const click = async (x, y) => { const n = lines.length; press("pointerdown", x + 0.5, y + 0.5); press("pointerup", x + 0.5, y + 0.5);
  for (let k = 0; k < 60; k++) { await sleep(0); const sent = lines.slice(n).map((l) => /^> pick (\d+|none)$/.exec(l.textContent)).find(Boolean); if (sent) return sent[1] === "none" ? null : Number(sent[1]); } return undefined; };
for (const [name, prepare, coloured, far] of VIEWS) {
  for (const line of prepare) await enter(line);
  const p = await picture(), ground = [p[0], p[1], p[2]], kind = new Int8Array(W * H); // 0 ground, 1 drawn, 2 + hue
  for (let k = 0; k < W * H; k++) {
    const r = p[k * 4], g = p[k * 4 + 1], b = p[k * 4 + 2], h = coloured ? hueOf(r, g, b) : -1;
    if (Math.max(Math.abs(r - ground[0]), Math.abs(g - ground[1]), Math.abs(b - ground[2])) > 10) kind[k] = h < 0 ? 1 : 2 + h;
  }
  const inside = [], near = [], away = [], M = 14, around = (x, y, d) => { for (let j = -d; j <= d; j++) for (let i = -d; i <= d; i++) if (i * i + j * j <= d * d && kind[(y + j) * W + x + i]) return true; return false; };
  for (let y = M; y < H - M; y += 1) for (let x = M; x < W - M; x += 1) {
    if ((x * 7 + y * 13) % 29) continue; const k = kind[y * W + x];
    if (k) { let same = true; for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (kind[(y + j) * W + x + i] !== k) same = false; if (same) inside.push([x, y, k]); }
    else if (around(x, y, 3) && !around(x, y, 1)) near.push([x, y, 0]); else if (!around(x, y, 13)) away.push([x, y, 0]);
  }
  const some = (list, n) => { const out = []; for (let k = 0; k < Math.min(n, list.length); k++) out.push(list[Math.floor(k * list.length / Math.min(n, list.length))]); return out; };
  const count = { on: 0, hue: 0, near: 0, away: 0 }, bad = { on: [], hue: [], near: [], away: [] };
  for (const [x, y, k] of [...some(inside.filter(([, , k]) => k > 1), 90), ...some(inside.filter(([, , k]) => k === 1), coloured ? 30 : 120)]) { const atom = await click(x, y); count.on++; if (atom === null || atom === undefined) bad.on.push([x, y]); else if (k >= 2) { count.hue++; if (WITH.hue[atom] !== k - 2) bad.hue.push([x, y, k - 2, atom]); } }
  for (const [x, y] of some(near, 60)) { count.near++; if (typeof await click(x, y) !== "number") bad.near.push([x, y]); }
  for (const [x, y] of some(away, 25)) { count.away++; if (await click(x, y) !== null) bad.away.push([x, y]); }
  must(`${name}: too little to click in the picture`, count.on >= 60 && count.near >= 25 && count.away >= (far ? 10 : 0) && (!coloured || count.hue >= 60), count);
  must(`${name}: of ${count.on} clicks on what is drawn, those that picked nothing`, bad.on.length === 0, bad.on.length + " " + JSON.stringify(bad.on.slice(0, 4)));
  must(`${name}: of ${count.hue} on an atom's colour, those that picked an atom of another`, bad.hue.length <= count.hue * 0.02, bad.hue.length + " " + JSON.stringify(bad.hue.slice(0, 4)));
  must(`${name}: of ${count.near} two or three pixels off it, those that picked nothing`, bad.near.length === 0, bad.near.length + " " + JSON.stringify(bad.near.slice(0, 4)));
  must(`${name}: of ${count.away} far from it, those that picked something`, bad.away.length === 0, bad.away.length + " " + JSON.stringify(bad.away.slice(0, 4)));
  said.push(`${name}: ${count.on} on it (${count.hue} by colour), ${count.near} beside it, ${count.away} away`);
}
seen({ wrong, said });
"""


def hues(structure) -> list[int]:
    """A hue of HUES for each atom, no two bonded atoms the same."""
    out, beside = [-1] * structure.atom_count, [[] for _ in range(structure.atom_count)]
    for i, j in structure.bonds.tolist():
        beside[i].append(j)
        beside[j].append(i)
    for i in range(structure.atom_count):
        taken = {out[j] for j in beside[i]} | {out[k] for j in beside[i] for k in beside[j]}
        out[i] = next((h for h in ((i + k) % 6 for k in range(6)) if h not in taken), i % 6)
    return out


def check(gates) -> None:
    from vitrall import formats

    pdb = ROOT / "tests" / "data" / "pdb" / "3PTB.pdb"
    hue = hues(formats.load(pdb))
    paint = [f"color {code}, index {' '.join(str(i) for i, h in enumerate(hue) if h == k)}, atoms" for k, code in enumerate(HUES)]
    alone = lambda what, how: ["reset", "background white", "ions on", f"style {how}", *paint, f"show only {what}", f"zoom {what}"]
    ribbon = ["reset", "background white", "style cartoon"]
    views = [("sticks", alone(SHOWN, "licorice"), True, True), ("thin sticks", [*alone(SHOWN, "licorice"), "thickness 0.5"], True, True),
             ("balls and sticks", ["thickness 1", *alone(SHOWN, "ballstick")], True, True),
             ("a metal's rods", alone(CALCIUM, "licorice"), False, True), ("a ribbon", [*ribbon, "zoom protein"], False, True),
             ("sticks before a ribbon", [*ribbon, "color #909090, protein", f"draw licorice, {SHOWN}", *paint, f"zoom {SHOWN}"], True, False),
             ("cut by the front plane", [*alone(SHOWN, "licorice"), "clip resn BEN"], True, True),
             ("a surface", ["clip off", *ribbon, f"surface {SHOWN}", f"show only {SHOWN}", f"zoom {SHOWN}"], False, True)]
    gates.bundle()
    server = gates.Server("--structure", f"s={pdb}")
    try:
        got = drive(gates, server, f"const WITH = {json.dumps({'hue': hue})}, VIEWS = {json.dumps(views)};\n{PAGE}", seconds=170)
    finally:
        server.close()
    for line in got["said"]:
        print(f"clicked: {line}", flush=True)
    if got["wrong"]:
        fail("clicked: " + "\n  ".join(got["wrong"]))
