"""The gate `sequence`: the strip of letters under the view, used as a person would, against what is read here from the files
themselves. Haemoglobin with eight residues taken out of a chain: every letter, its number's column and what is missing; a
press, with Shift, with Ctrl, dragged, on a name and on a ligand, each by the line it sends and the atoms it takes; what is
selected elsewhere, lit and brought in sight; the colours of the image. Trypsin, whose numbers jump and repeat with letters;
DNA; haemoglobin without chain letters; two objects; and the room the view keeps in a low window."""
from __future__ import annotations

import json
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import ROOT, fail
from .driven_page import drive

PDB = ROOT / "tests" / "data" / "pdb"
LETTERS = dict(zip("ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL DA DC DG DT".split(),
                   "ARNDCQEGHILKMFPSTWYVACGT"))
OUT = range(40, 48)  # the residues taken out of chain B

PAGE = r"""
const wrong = [], said = [], must = (what, ok, got) => { if (!ok && wrong.length < 16) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const command = $("console-input"), log = $("console-log"), lines = [];
new MutationObserver((all) => { for (const { addedNodes } of all) lines.push(...addedNodes); }).observe(log, { childList: true });
const rest = async () => { await sleep(60); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); };
const enter = async (line) => {
  const n = lines.length; command.value = line; command.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let k = 0; k < 400; k++) { await sleep(15); const last = lines.at(-1); if (lines.length > n && !last.className.includes("console-command") && !/waiting for|…$/.test(last.textContent)) break; }
  const last = lines.at(-1); if (last?.className.includes("error")) throw new Error(`${line}: ${last.textContent}`);
  await rest(); return last?.textContent ?? "";
};
await until("the view", () => $("fps").textContent === "refined");
const box = $("sequence"), scroller = $("sequence-scroll"), toggle = $("sequence-toggle"), view = $("view");
if (!box || !scroller || !toggle) return seen({ wrong: ["there is no sequence (#sequence, #sequence-scroll, #sequence-toggle)"], said });
const cells = () => [...box.querySelectorAll(".seq-cell")], cellOf = (title) => cells().find((c) => c.title === title);
const names = () => [...box.querySelectorAll(".seq-name")].map((n) => n.textContent);
const goTo = async (x, y = 0) => { scroller.scrollLeft = x; scroller.scrollTop = y; await rest(); };
/** Every cell there is, by scrolling over all of it: its title, letter and place in the table, whole. */
const whole = async () => {
  const all = new Map(), missing = new Set(), rows = new Map(), wide = scroller.clientWidth, high = scroller.clientHeight;
  for (let y = 0; ; y += Math.max(20, high - 80)) {
    for (let x = 0; ; x += Math.max(80, wide - 200)) {
      await goTo(x, y); const from = scroller.getBoundingClientRect(), sx = scroller.scrollLeft, sy = scroller.scrollTop;
      for (const c of box.querySelectorAll(".seq-cell, .seq-missing, .seq-name")) {
        const b = c.getBoundingClientRect(), left = Math.round(b.left - from.left + sx), top = Math.round((b.top - from.top + sy) / 4);
        if (c.className.includes("seq-missing")) missing.add(`${top} ${left}`);
        else if (c.className.includes("seq-name")) rows.set(top, c.textContent);
        else all.set(`${top} ${left} ${c.title}`, { title: c.title, letter: c.textContent, left, top });
      }
      if (sx + wide >= scroller.scrollWidth - 1) break;
    }
    if (scroller.scrollTop + high >= scroller.scrollHeight - 1) break;
  }
  await goTo(0, 0); return { cells: [...all.values()], missing: missing.size, rows: [...rows].sort((a, b) => a[0] - b[0]).map((r) => r[1]) };
};
const bring = async (title) => {
  for (let y = 0; y <= scroller.scrollHeight; y += 40) for (let x = 0; x <= scroller.scrollWidth; x += 400) {
    const c = cellOf(title); if (c) { const b = c.getBoundingClientRect(), s = scroller.getBoundingClientRect(), n = box.querySelector(".seq-name").getBoundingClientRect().right; if (b.left >= n && b.right <= s.right && b.top >= s.top + 17 && b.bottom <= s.bottom) return c; }
    await goTo(x, y);
  }
  const c = cellOf(title); if (!c) throw new Error(`no cell ${title} in the sequence`); c.scrollIntoView({ block: "center", inline: "center" }); await rest(); return cellOf(title);
};
const event = (type, target, more = {}) => { const b = target.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2; const under = document.elementFromPoint(x, y) ?? target; under.dispatchEvent(new PointerEvent(type, { button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, bubbles: true, cancelable: true, clientX: x, clientY: y, ...more })); };
/** A press on the cell of this title: the lines sent, and what is lit after. */
const press = async (title, more = {}, then = null) => {
  const start = await bring(title), n = lines.length; event("pointerdown", start, more);
  if (then) { const end = cellOf(then); if (!end) throw new Error(`${then} is not in sight with ${title}`); event("pointermove", end, more); await rest(); event("pointerup", cellOf(then) ?? end, more); }
  else event("pointerup", cellOf(title) ?? start, more);
  await rest(); return lines.slice(n).filter((l) => l.className.includes("console-command")).map((l) => l.textContent.replace(/^> /, ""));
};
const shown = (e) => e.getClientRects().length > 0;
const count = () => $("select-result").textContent, target = () => $("select-target").textContent;
const litOnes = async () => { const out = new Set(); for (let y = 0; ; y += 80) { for (let x = 0; ; x += 600) { await goTo(x, y); for (const c of cells()) if (c.className.includes("lit")) out.add(c.title); if (scroller.scrollLeft + scroller.clientWidth >= scroller.scrollWidth - 1) break; } if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) break; } return [...out].sort(); };
const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);
/** After a press: exactly these residues are lit, and the selection has their atoms. */
const took = async (what, sent, wanted) => {
  const lit = await litOnes(), titles = [...wanted].sort(), atoms = titles.reduce((sum, t) => sum + WITH.atoms[t], 0);
  must(`${what}: not one line sent, or none that selects`, sent.length === 1 && /^select /.test(sent[0]), sent);
  must(`${what}: ${sent[0]} lights others than the ${titles.length} it should`, same(lit, titles), [lit.length, lit.filter((t) => !titles.includes(t)).slice(0, 4), titles.filter((t) => !lit.includes(t)).slice(0, 4)]);
  must(`${what}: ${sent[0]} takes other atoms than those of its residues`, count().startsWith(`${atoms} atoms · ${titles.length} residues`), [count(), atoms, titles.length]);
};
const run = (chain, from, to) => WITH.titles.filter((t) => { const [, c, n] = t.split(" "); return c === chain && !/[A-Z]$/.test(n) && Number(n) >= from && Number(n) <= to && !/^(HOH|HEM|PO4)/.test(t); });
__PART__
seen({ wrong, said });
"""

HAEM = r"""
// 1. Closed at first; its button, the line and the menu's tick open it; the image gives it the room.
must("it is open before anyone asks", box.hidden && toggle.getAttribute("aria-expanded") === "false", box.hidden);
const before = view.clientHeight; toggle.click(); await rest();
must("its button does not open it", !box.hidden && toggle.getAttribute("aria-expanded") === "true" && view.clientHeight < before, [box.hidden, before, view.clientHeight]);
must("`ui sequence` does not say it is on", await enter("ui sequence") === "sequence on", lines.at(-1)?.textContent);
must("`ui sequence off` does not close it", await enter("ui sequence off") === "sequence off" && box.hidden && Math.abs(view.clientHeight - before) <= 1, [box.hidden, view.clientHeight]);
await enter("ui sequence on");
must("the view keeps too little", view.clientHeight >= 420, view.clientHeight);

// 2. The table.
const got = await whole(), column = new Map();
must("the rows are not the chains", same(got.rows, ["A", "B", "C", "D"]), got.rows);
const letters = got.cells.filter((c) => WITH.letters[c.title] !== undefined), ligands = got.cells.filter((c) => WITH.letters[c.title] === undefined);
must("not every residue is there once", same(letters.map((c) => c.title).sort(), Object.keys(WITH.letters).sort()), [letters.length, Object.keys(WITH.letters).length]);
must("a letter is not its residue's", letters.every((c) => c.letter === WITH.letters[c.title]), letters.find((c) => c.letter !== WITH.letters[c.title]));
for (const c of letters) { const n = c.title.split(" ")[2]; (column.get(n) ?? column.set(n, new Set()).get(n)).add(c.left); }
must("a number is in two columns", [...column.values()].every((s) => s.size === 1), [...column].find(([, s]) => s.size > 1)?.[0]);
must("the columns are not one after another", same([...new Set(letters.map((c) => c.left))].sort((a, b) => a - b).map((x, k, all) => x - all[0]), [...column.keys()].map((_, k) => k * ([...new Set(letters.map((c) => c.left))].sort((a, b) => a - b)[1] - [...new Set(letters.map((c) => c.left))].sort((a, b) => a - b)[0]))), column.size);
must("what the structure lacks is not eight dots", got.missing === 8, got.missing);
must("the haems are not at the end of their chains", same(ligands.map((c) => c.title).filter((t) => t.startsWith("HEM")).sort(), ["HEM A 142", "HEM B 148", "HEM C 142", "HEM D 148"]) && ligands.every((l) => letters.filter((c) => c.top === l.top || c.title.split(" ")[1] === l.title.split(" ")[1]).every((c) => c.left < l.left)), ligands.map((c) => c.title));
said.push(`${letters.length} residues in ${got.rows.length} rows, ${column.size} columns, ${got.missing} missing`);

// 3. Presses.
const one = (n, c = "A") => WITH.titles.find((t) => t.endsWith(` ${c} ${n}`));
await took("a press", await press(one(10)), [one(10)]);
let sent = await press(one(25), { shiftKey: true }); await took("a press with Shift", sent, run("A", 10, 25));
must("the line is not as a person writes it", sent[0] === "select chain A and resi 10-25", sent);
await took("with Shift again, before the first", await press(one(4), { shiftKey: true }), run("A", 4, 10));
await took("with Ctrl", await press(one(40), { ctrlKey: true }), [...run("A", 4, 10), one(40)]);
await took("with Cmd on one selected", await press(one(5), { metaKey: true }), [one(40), ...run("A", 4, 10).filter((t) => t !== one(5))]);
await took("with Ctrl and Shift", await press(one(8), { metaKey: true, shiftKey: true }), [...run("A", 4, 10), one(40)]);
await press(one(30)); await took("with Shift in another row", await press(one(36, "C"), { shiftKey: true }), ["A", "B", "C"].flatMap((c) => run(c, 30, 36)));
await press(one(60)); await took("dragged", await press(one(50), {}, one(62)), run("A", 50, 62));
await took("over what is missing", await press(one(38, "B"), {}, one(50, "B")), run("B", 38, 50));
await took("on a haem", await press("HEM C 142"), ["HEM C 142"]);
must("a press where there is nothing sends a line", await (async () => { await bring(one(39, "B")); const dot = box.querySelector(".seq-missing"), n = lines.length; event("pointerdown", dot); event("pointerup", box.querySelector(".seq-missing")); await rest(); return lines.length === n; })(), lines.at(-1)?.textContent);
{ await goTo(500, 0); const n = lines.length; [...box.querySelectorAll(".seq-name")].find((b) => b.textContent === "B").click(); await rest(); must("a chain's name does not select it", /^> select .*B/.test(lines[n]?.textContent ?? "") && (await litOnes()).filter((t) => WITH.letters[t]).every((t) => t.split(" ")[1] === "B") && Number(count().split(" ")[0]) >= WITH.chainB, [lines[n]?.textContent, count()]); }

// 4. What is selected elsewhere.
await goTo(0, 0); await enter("select chain D and resi 140"); const there = cellOf(one(140, "D")), sight = scroller.getBoundingClientRect(), b = there?.getBoundingClientRect();
must("what is selected elsewhere is not lit and in sight", there && there.className.includes("lit") && b.right <= sight.right + 1 && b.bottom <= sight.bottom + 1 && b.left >= sight.left, [there?.className, b && [b.left, b.bottom], [sight.right, sight.bottom]]);
await took("with Shift from one selected elsewhere", await press(one(135, "D"), { shiftKey: true }), run("D", 135, 140));
await enter("select protein"); const x = scroller.scrollLeft; await enter("select chain D and protein"); must("it scrolls though some of it is in sight", scroller.scrollLeft === x, [x, scroller.scrollLeft]);
await enter("pick none"); must("nothing selected, some are lit", (await litOnes()).length === 0, await litOnes());

// 5. The colours of the image, under the letters.
const under = async (title) => { const c = await bring(title); await sleep(150); return getComputedStyle(cellOf(title) ?? c).borderBottomColor.match(/\d+/g).slice(0, 3).map(Number); };
const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= 2);
await enter("color #ff2080, chain A and resi 1-5"); await until("the drawing", () => $("fps").textContent === "refined");
must("a colour given is not under its letters", near(await under(one(3)), [255, 32, 128]) && !near(await under(one(8)), [255, 32, 128]), [await under(one(3)), await under(one(8))]);
must("two chains of two colours have one", !near(await under(one(20)), await under(one(20, "B"))), [await under(one(20)), await under(one(20, "B"))]);
await enter("color #20c060, chain D, cartoon"); must("the ribbon's colour, where the atoms have another, is not under its letters", near(await under(one(20, "D")), [32, 192, 96]), await under(one(20, "D")));
await enter("draw licorice, chain C"); await enter("hide cartoon, chain C"); await enter("color #10a0f0, chain C, atoms"); must("the atoms' colour is not under the letters of sticks", near(await under(one(20, "C")), [16, 160, 240]), await under(one(20, "C")));
await enter("undo");
"""

TRYPSIN = r"""
await enter("ui sequence on"); const got = await whole(), left = new Map(got.cells.map((c) => [c.title, c.left]));
must("trypsin, whose numbers jump, is said to lack residues", got.missing === 0, got.missing);
must("not every residue of trypsin is there", same(got.cells.filter((c) => WITH.letters[c.title]).map((c) => c.title).sort(), Object.keys(WITH.letters).sort()), got.cells.length);
const order = WITH.order.map((t) => left.get(t)); must("trypsin's residues are not in the file's order, one column each", order.every((x, k) => k === 0 || x - order[k - 1] === order[1] - order[0]), order.length);
const coded = WITH.order.filter((t) => /[A-Z]$/.test(t)); must("no residue here has a letter after its number", coded.length > 2, coded);
for (const t of coded.slice(0, 2)) await took(`the residue ${t}`, await press(t), [t]);
const k = WITH.order.indexOf(coded[1]); await press(WITH.order[k - 2]); await took("a run over a number twice there", await press(WITH.order[k + 2], { shiftKey: true }), WITH.order.slice(k - 2, k + 3));
const j = WITH.order.indexOf(coded[1]); await press(coded[1]); await took("a run that ends between two of one number", await press(WITH.order[j - 1], { shiftKey: true }), WITH.order.slice(j - 1, j + 1));
said.push(`trypsin: ${order.length} residues, ${coded.length} with a letter after the number`);
"""

DNA = r"""
await enter("ui sequence on"); const got = await whole();
must("DNA's letters are not its bases", same(got.cells.map((c) => `${c.title} ${c.letter}`).sort(), Object.entries(WITH.letters).map(([t, l]) => `${t} ${l}`).sort()), got.cells.slice(0, 4));
must("DNA is not two rows", same(got.rows, ["A", "B"]) && got.missing === 0, [got.rows, got.missing]);
await press(WITH.order[2]); await took("a run of bases", await press(WITH.order[6], { shiftKey: true }), WITH.order.slice(2, 7));
"""

BARE = r"""
await enter("ui sequence on"); const got = await whole();
must("four chains without letters are not four rows", got.rows.filter((r) => /^\d+$/.test(r)).length === 4, got.rows);
const twins = got.cells.filter((c) => c.title === "LEU 14" || / 14$/.test(c.title)), row = [...new Set(twins.map((c) => c.top))];
must("the four residues 14 are not one under another", twins.length === 4 && row.length === 4 && new Set(twins.map((c) => c.left)).size === 1, twins);
await goTo(0, 0); const cell = cellOf(twins[0].title), n = lines.length; event("pointerdown", cell); event("pointerup", cellOf(twins[0].title)); await rest();
must("without letters a press takes the residues of the other chains too", / 1 residues$/.test(count()), [count(), lines[n]?.textContent]);
"""

ON = r"""
await enter("ui sequence on"); const got = await whole(), first = (t) => got.cells.find((c) => c.title === t);
const [a, b] = [WITH.order[0], WITH.order[WITH.second]]; must("a chain whose numbers go on from the last one's does not start at the left, under it", first(a).left === first(b).left && first(a).top < first(b).top, [first(a), first(b)]);
must("each has not its own ruler", [...box.querySelectorAll(".seq-ruler")].filter((r) => shown(r)).length === 2 && [...box.querySelectorAll(".seq-ruler")].some((r) => /150/.test(r.textContent)), [...box.querySelectorAll(".seq-ruler")].map((r) => r.textContent.slice(0, 40)));
must("the ligands of no chain are not in a row of their own, the last, that says so", got.rows.length === 3 && got.rows[2] === "ligands" && got.cells.filter((c) => c.title.startsWith("HEM")).length === 2, got.rows);
await took("a press there", await press(WITH.order[WITH.second + 3]), [WITH.order[WITH.second + 3]]);
await took("a run there", await press(WITH.order[WITH.second + 9], { shiftKey: true }), WITH.order.slice(WITH.second + 3, WITH.second + 10));
await took("with Shift in another band", await press(WITH.order[2], { shiftKey: true }), [WITH.order[2]]);
await took("a haem there", await press(WITH.titles.find((t) => t.startsWith("HEM"))), [WITH.titles.find((t) => t.startsWith("HEM"))]);
"""

TWO = r"""
await enter("ui sequence on"); await enter("add t"); await until("the second", () => $("fps").textContent === "refined"); const both = await whole();
must("with two objects the names do not say whose each chain is", same(both.rows.slice().sort(), ["h A", "h B", "h C", "h D", "t A"]), both.rows);
const n = lines.length; await press("ILE A 16"); must("a press on one takes residues of the other", / 1 residues$/.test(count()), [count(), lines[n]?.textContent]);
await enter("object h off"); must("a hidden object keeps its rows", same((await whole()).rows, ["A"]) || same((await whole()).rows, ["t A"]), names());
await enter("close t"); await enter("object h on"); must("the rows of one closed stay", same((await whole()).rows, ["A", "B", "C", "D"]), names());
"""

LOW = r"""
toggle.click(); await rest(); must("in a low window the view keeps too little, or the sequence shows no whole row", view.clientHeight >= 320 && scroller.clientHeight >= 57, [innerHeight, view.clientHeight, scroller.clientHeight]);
$("console-toggle").click(); await sleep(300); must("with the console open the view keeps too little", view.clientHeight >= 250, [innerHeight, view.clientHeight, scroller.clientHeight]);
const s = $("console-strip").getBoundingClientRect(); must("the strip under it is out of the window", s.bottom <= innerHeight && $("console-input").getBoundingClientRect().bottom <= innerHeight, [s.bottom, innerHeight]);
"""


def read(path: Path) -> dict:
    """What the file holds, read here: per residue as its title says it, its atoms and letter, and the order of the polymer."""
    atoms, letters, order, titles = {}, {}, [], []
    for line in path.read_text().splitlines():
        if line[:6] not in ("ATOM  ", "HETATM") or line[16] not in " A":
            continue
        name, title = line[17:20].strip(), " ".join(line[17:27].split())
        chain, number = line[21].strip(), line[22:27].strip()
        title = " ".join(part for part in (name, chain, number) if part)
        if title not in atoms:
            titles.append(title)
            if line.startswith("ATOM"):
                letters[title] = LETTERS[name]
                order.append(title)
        atoms[title] = atoms.get(title, 0) + 1
    return {"atoms": atoms, "letters": letters, "order": order, "titles": titles,
            "chainB": sum(n for t, n in atoms.items() if t.split()[1:2] == ["B"] and t in letters)}


def check(gates) -> None:
    gates.bundle()
    with tempfile.TemporaryDirectory(prefix="vitrall-sequence-") as folder:
        haem, bare = Path(folder) / "h.pdb", Path(folder) / "b.pdb"
        kept = [line for line in (PDB / "4HHB.pdb").read_text().splitlines(True)
                if line[:4] in ("ATOM", "HETA", "TER ", "END\n")
                and not (line.startswith("ATOM") and line[21] == "B" and int(line[22:26]) in OUT)]
        haem.write_text("".join(kept))
        bare.write_text("".join(line[:21] + " " + line[22:] if line[:4] in ("ATOM", "HETA") else line for line in kept
                                if not (line.startswith("HETATM"))))
        # The first two chains without letters, their numbers going on from one to the other, then their haems: as Amber has them.
        on, number, last, residues = Path(folder) / "o.pdb", 0, "", []
        for line in sorted((x for x in kept if x[:4] in ("ATOM", "HETA") and x[21] in "AB" and x[17:20] != "HOH" and x[17:20] != "PO4"),
                           key=lambda x: x[:4] != "ATOM"):
            if line[17:27] != last:
                number, last = number + 1, line[17:27]
            residues.append(f"{line[:21]} {number:4d} {line[27:]}")
        on.write_text("".join(residues) + "END\n")
        trypsin, dna = PDB / "3PTB.pdb", PDB / "1BNA.pdb"
        parts = [("haemoglobin", [("h", haem)], HAEM, 900), ("trypsin", [("t", trypsin)], TRYPSIN, 900), ("DNA", [("d", dna)], DNA, 900),
                 ("no letters", [("b", bare)], BARE, 900), ("numbers that go on", [("o", on)], ON, 900), ("two objects", [("h", haem), ("t", trypsin)], TWO, 900),
                 ("a low window", [("h", haem)], LOW, 632)]

        def part_of(asked) -> tuple[str, dict]:
            what, files, part, height = asked
            server = gates.Server(*(arg for name, path in files for arg in ("--structure", f"{name}={path}")))
            try:
                return what, drive(gates, server, f"const WITH = {json.dumps(read(files[0][1]) | {"second": 141})};\n{PAGE.replace('__PART__', part)}",
                                   seconds=120, height=height)
            except SystemExit as failed:  # the page's script stopped: what the others found is told too
                return what, {"said": [], "wrong": [str(failed)]}
            finally:
                server.close()

        with ThreadPoolExecutor(3) as pool:  # each in a server and a browser of its own
            results = list(pool.map(part_of, parts))
        wrong = []
        for what, got in results:
            for line in got["said"]:
                print(f"sequence: {line}", flush=True)
            wrong += [f"{what}: {w}" for w in got["wrong"]]
            print(f"sequence: {what}: {'as it should' if not got['wrong'] else 'WRONG'}", flush=True)
    if wrong:
        fail("sequence: " + "\n  ".join(wrong))
