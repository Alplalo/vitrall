"""The gate `ruler`: the run's bar as a person reads it, in the page and in its pixels. Under the slider the numbers of round
frames, none over another, each where the slider's mark stands at that frame, the view narrowed or not, and those of a
short run opened after a long one. The label says the
frame and its time, in ps and from a nanosecond on in ns; pressed, the frame is typed in its place: Enter goes there, a
number that is no frame is refused on the strip, Escape leaves all as it was. Nothing of the bar is cut in a narrow window.
And of the console: the strip is a button as far as the status, and its log stays at its end when it narrows."""
from __future__ import annotations

import json
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import driven_page
from .common import fail
from .made_trajectory import write_topology, write_trajectory

FRAMES, STEP = 1500, 2.0  # ps: the last at 2.998 ns
WINDOWS = ((1500, 900), (1296, 733))

PAGE = r"""
const wrong = [], must = (what, ok, got) => { if (!ok) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const field = $("console-input"), log = $("console-log"), slider = $("frame"), bar = $("playback");
const box = (el) => el.getBoundingClientRect();
const press = (el, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const enter = async (line) => { field.value = line; press(field, "Enter"); await sleep(300); return log.lastElementChild.textContent; };
const label = () => $("frame-label").textContent;
await until("the run", () => label().startsWith("frame 1 /") && $("fps").textContent === "refined");
if (!$("frame-ticks")) return seen({ wrong: ["there are no numbers under the slider (#frame-ticks)"], window: [innerWidth, innerHeight] });
await document.fonts.ready;
const go = async (k) => { slider.value = k - 1; slider.dispatchEvent(new Event("input")); await until(`frame ${k}`, () => label().startsWith(`frame ${k} /`)); };
const numbers = () => [...$("frame-ticks").children].map((el) => {
  const range = document.createRange(); range.selectNodeContents(el); const b = range.getBoundingClientRect();
  return { k: Number(el.textContent), left: b.left, right: b.right, x: (b.left + b.right) / 2, bottom: b.bottom };
});
/** The page as it is seen, and in it the middle of the slider's mark: the dark columns at a third of its height, where the
 * slider's own line does not pass. */
const mark = async () => {
  await sleep(250);
  const stream = await navigator.mediaDevices.getDisplayMedia({ preferCurrentTab: true, video: { width: { ideal: innerWidth }, height: { ideal: innerHeight } } });
  const film = document.createElement("video"); film.muted = true; film.srcObject = stream; await film.play(); await sleep(700);
  const paper = document.createElement("canvas"); paper.width = film.videoWidth; paper.height = film.videoHeight;
  const pen = paper.getContext("2d"); pen.drawImage(film, 0, 0); for (const t of stream.getTracks()) t.stop();
  const b = box(slider), scale = paper.width / innerWidth, dark = [];
  const row = pen.getImageData(0, Math.round((b.top + 4) * scale), paper.width, 1).data;
  for (let x = Math.floor(b.left * scale); x < b.right * scale; x++) if (row[4 * x] + row[4 * x + 1] + row[4 * x + 2] < 240) dark.push(x / scale);
  return dark.length ? { x: (dark[0] + dark.at(-1)) / 2, wide: dark.length / scale } : null;
};
const ruled = async (when) => {
  const all = numbers(), long = box(slider).width;
  must(`${when}: under four numbers, or not round`, all.length >= 4 && all[0].k === 1 && all.slice(1).every(({ k }) => k % 50 === 0 && k <= 1500), all.map((n) => n.k));
  if (all.length < 3) return;
  must(`${when}: numbers over one another`, all.every((n, i) => !i || n.left > all[i - 1].right + 4), all.map((n) => [n.left, n.right]));
  must(`${when}: numbers cut`, all.every((n) => n.left >= box(bar).left && n.right <= box(bar).right && n.bottom <= box(bar).bottom + 0.5), all.at(-1));
  for (const { k } of [all[1], all.at(-2)]) {
    await go(k);
    must(`${when}: at frame ${k} the slider is not as long as it was`, Math.abs(box(slider).width - long) < 1, [box(slider).width, long]);
    const at = await mark(), n = numbers().find((one) => one.k === k) ?? { k, x: NaN };
    must(`${when}: at frame ${n.k} the mark is not over its number`, at && Math.abs(at.x - n.x) <= 2 && at.wide < 24, [at, n]);
  }
};
await ruled("as it opens");
must("a time in ps", (await go(5), label()) === "frame 5 / 1500 · 8.0 ps", label());
must("a time in ns", (await go(1401), label()) === "frame 1401 / 1500 · 2.800 ns", label());
// The frame typed.
const placed = box(slider).width;
box($("frame-label")); document.elementFromPoint(box($("frame-label")).left + 20, box($("frame-label")).top + 5).click(); await sleep(200);
const typed = document.activeElement;
must("the label does not turn into a field", typed.tagName === "INPUT" && typed !== slider && bar.contains(typed) && typed.value === "1401", typed.outerHTML.slice(0, 200));
must("the number is not chosen whole, to be typed over", typed.selectionStart === 0 && typed.selectionEnd === 4, [typed.selectionStart, typed.selectionEnd]);
must("the slider moves as the field opens", Math.abs(box(slider).width - placed) < 1, [box(slider).width, placed]);
typed.value = "900"; press(typed, "Enter");
await until("frame 900", () => label().startsWith("frame 900 /"));
must("typed, the line is not in the log", [...log.children].some((c) => c.textContent === "> frame 900"), log.lastElementChild?.textContent);
must("the field stays", typed.getClientRects().length === 0 && $("frame-label").getClientRects().length > 0, "shown");
$("frame-label").click(); await sleep(150); typed.value = "77"; press(typed, "Escape"); await sleep(400);
must("Escape goes to a frame", label().startsWith("frame 900 /") && typed.getClientRects().length === 0, label());
$("frame-label").click(); await sleep(150); typed.value = "1501"; press(typed, "Enter"); await sleep(400);
must("a frame that is not there is not refused on the strip", label().startsWith("frame 900 /") && $("echo").classList.contains("echo-error") && $("echo").textContent.includes("> frame 1501 "), $("echo").textContent);
// Narrower: the console opened, and what is in it.
must("the bar is cut", bar.scrollWidth <= bar.clientWidth && box(slider).width >= 200, [bar.scrollWidth, bar.clientWidth, box(slider).width]);
$("console-toggle").click(); await sleep(300);
await enter("ui layout clear"); await sleep(400);
await ruled("in a wider view");
for (let k = 0; k < 6; k++) await enter("ui dock");
await enter("help ui");
must("the log is not at its end", log.scrollTop + log.clientHeight >= log.scrollHeight - 1, [log.scrollTop, log.clientHeight, log.scrollHeight]);
const wide = log.clientWidth;
await fetch("/api/command", { method: "POST", body: JSON.stringify({ line: "ui layout default" }), headers: { "X-Vitrall-Token": new URLSearchParams(location.hash.slice(1)).get("token") ?? "" } });
await sleep(700);
must("narrowed, the log is not at its end", log.clientWidth < wide && log.scrollTop + log.clientHeight >= log.scrollHeight - 1, [wide, log.clientWidth, log.scrollTop, log.clientHeight, log.scrollHeight]);
for (let k = 0; k < 6; k++) await enter("ui dock");
await enter("ui layout clear"); await sleep(400);
for (let k = 0; k < 2; k++) await enter("ui dock");
await enter("help ui"); $("console-toggle").click(); await sleep(400);
const status = box($("status"));
for (const left of [2, 8, 14]) must(`${left} px before the status the strip is no button`, document.elementFromPoint(status.left - left, status.top + 4)?.closest("button") === $("console-toggle"), left);
// A short run opened after it: its own numbers, and there a frame is far from the next.
await enter("open few"); await until("the short run", () => label().startsWith("frame 1 / 12") && $("fps").textContent === "refined");
const its = () => { const all = numbers(); return all.length >= 3 && all[0].k === 1 && all.every(({ k }) => k <= 12) ? all[1] : null; };
for (let k = 0; k < 60 && !its(); k++) await sleep(50);
if (its()) {
  await go(its().k);
  const there = await mark();
  must(`a short run: at frame ${its().k} the mark is not over its number`, there && Math.abs(there.x - its().x) <= 2, [there, its()]);
} else must("a short run has not its own numbers", false, numbers().map((n) => n.k));
seen({ wrong, window: [innerWidth, innerHeight] });
"""


def check(gates) -> None:
    folder = Path(tempfile.mkdtemp(prefix="vitrall-ruler-"))
    headless = driven_page.headless
    try:
        write_topology(folder / "md.parm7", [("C", 6, 12.01)] * 40)
        write_trajectory(folder / "md.nc", [[(3.0 * (i % 8), 3.0 * (i // 8), 0.01 * k * (i % 2)) for i in range(40)] for k in range(FRAMES)],
                         [STEP * k for k in range(FRAMES)])
        write_trajectory(folder / "few.nc", [[(3.0 * (i % 8), 3.0 * (i // 8), 0.1 * k) for i in range(40)] for k in range(12)],
                         [STEP * k for k in range(12)])

        def one(size: tuple[int, int]) -> dict:
            server = gates.Server("--trajectory", f"md={folder / 'md.parm7'},{folder / 'md.nc'}",
                                   "--trajectory", f"few={folder / 'md.parm7'},{folder / 'few.nc'}")
            try:
                return driven_page.drive(gates, server, PAGE, seconds=80, width=size[0], height=size[1])
            finally:
                server.close()

        # The page takes a picture of itself without a person's leave.
        driven_page.headless = lambda g, url, flags=(): headless(g, url, (*flags, "--auto-accept-this-tab-capture"))
        with ThreadPoolExecutor(2) as pool:
            got = list(pool.map(one, WINDOWS))
        for size, each in zip(WINDOWS, got):
            if each["wrong"]:
                fail(f"ruler: in a window of {size[0]} x {size[1]} (a page of {each['window']}), {len(each['wrong'])} things are not as they should be:\n  "
                     + "\n  ".join(each["wrong"]))
        print(f"ruler: the numbers of the frames stand under the mark, and a frame is typed in the label's place, in pages of {json.dumps([g['window'] for g in got])}")
    finally:
        driven_page.headless = headless
        shutil.rmtree(folder, ignore_errors=True)
