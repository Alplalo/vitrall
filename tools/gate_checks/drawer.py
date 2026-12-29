"""The gate `drawer`: the console as a person meets it, in the page, in a window of 1500 x 900 and in one that holds a page of
about 1280 x 640 (a laptop of 1280 x 720). Closed, one strip under the view, a button wherever it is pressed, which says the last line run and its
answer; there is no other place to type a command. Open, the line to type on is at the lower edge of the window, light on the
dark, with the focus; Escape or the strip closes it, and what was half typed, the log and its scroll are as they were. The
camera never moves, and the view keeps its size when it closes. What the panel and `vitrall cmd` run is logged and said on the
strip too, and never opens the console nor takes the focus. The run's bar is there whenever there are frames, with the
console and without it, and nowhere else; with both, the view keeps 380 px of height."""
from __future__ import annotations

import json
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .common import fail
from .driven_page import drive
from .made_trajectory import write_topology, write_trajectory

FRAMES = 30
WINDOWS = ((1500, 900), (1296, 733))  # the browser's own bars take some of it

PAGE = r"""
const wrong = [], must = (what, ok, got) => { if (!ok) wrong.push(`${what}: ${JSON.stringify(got ?? null)}`); };
const field = $("console-input"), log = $("console-log"), view = $("view");
const box = (el) => el.getBoundingClientRect();
const seenOn = (el) => { const b = box(el); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
const press = (el, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const enter = async (line) => { field.value = line; press(field, "Enter"); await sleep(350); return log.lastElementChild.textContent; };
const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
const remote = async (line) => (await (await fetch("/api/command", { method: "POST", body: JSON.stringify({ line }),
  headers: { "X-Vitrall-Token": token } })).json());
const camera = async () => (await remote("view")).text;
const light = (el) => { const [r, g, b] = getComputedStyle(el).backgroundColor.match(/[\d.]+/g).map(Number); return (r + g + b) / 765; };
/** A click where a person's pointer is: on what is there. */
const click = (x, y) => { const at = document.elementFromPoint(x, y); at?.focus?.(); at?.click(); return at; };
if (!$("console-toggle") || !$("console")) return seen({ wrong: ["there is no strip that opens the console (#console-toggle, #console)"], window: [innerWidth, innerHeight] });
const strip = () => document.querySelector("[aria-controls][aria-expanded][id=console-toggle]");
const said = () => $("echo").textContent, isOpen = () => seenOn(field);
const pressStrip = async (at = 0.5) => { const b = box(strip()); click(b.left + b.width * at, b.top + b.height / 2); await sleep(500); };
const height = () => Math.round(box(view).height);
const typing = () => [...document.querySelectorAll("input[type=text]")].filter((i) => seenOn(i) && /command/i.test(i.getAttribute("aria-label") ?? ""));

await until("the structure", () => /atoms/.test($("status").textContent) && $("fps").textContent === "refined");
// 1. Closed, as the page opens.
must("the console opens by itself", !isOpen() && !seenOn(log), "open");
must("another place to type a command", typing().length === 0, typing().map((i) => i.id));
must("the strip is not a button", strip()?.tagName === "BUTTON" && strip().getAttribute("aria-expanded") === "false", strip()?.outerHTML?.slice(0, 200));
must("before any line the strip says nothing", said().trim().length > 10 && seenOn($("echo")), said());
must("the strip is not under the view", box(strip()).top >= box(view).bottom - 1 && box(strip()).height <= 34 && box(strip()).width > box(view).width / 2, box(strip()));
must("the run's bar shows without frames", !seenOn($("playback")), "shown");
const tall = height(), from = await camera();
// 2. Open: the line to type on.
await pressStrip(0.9);
must("a click on the strip's far end does not open the console", isOpen() && seenOn(log), document.activeElement?.id);
must("open, the focus is not in the field", document.activeElement === field, document.activeElement?.id);
must("aria-expanded", strip().getAttribute("aria-expanded") === "true", strip().getAttribute("aria-expanded"));
must("the field is not at the window's lower edge", innerHeight - box(field).bottom < 16 && box(field).top >= box(log).bottom - 1, [box(field), innerHeight]);
must("the field is not the log's width", box(field).width > 0.8 * box(log).width, [box(field).width, box(log).width]);
const paper = [field, field.parentElement].map((el) => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)" ? 0 : light(el));
must("the field is not light on the dark", Math.max(...paper) > 0.8 && light($("dock")) < 0.3, [paper, light($("dock"))]);
must("open, the view does not give way", height() < tall, [height(), tall]);
must("opening it moved the camera", (await camera()) === from, await camera());
// 3. Lines, a refusal, and what is half typed.
for (let k = 0; k < 14; k++) await enter(k % 2 ? "water off" : "water on");
const answer = await enter("select protein");
must("the answer is not at the log's end", log.scrollTop + log.clientHeight >= log.scrollHeight - 1, [log.scrollTop, log.clientHeight, log.scrollHeight]);
log.scrollTop = 20; await sleep(200);
const kept = Math.round(log.scrollTop);
field.value = "color re"; field.focus();
press(field, "Escape"); await sleep(500);
must("Escape does not close it", !isOpen(), "open");
must("closed, the focus is not on the strip", document.activeElement === strip(), document.activeElement?.id);
must("closed, the strip does not say the last line and its answer", said().includes("select protein") && said().includes(answer) && seenOn($("echo")), said());
must("closed, the view is not as tall as it was", height() === tall, [height(), tall]);
await pressStrip(0.05);
must("the word does not open it", isOpen(), "closed");
must("what was half typed is lost", field.value === "color re", field.value);
must("the log's scroll is lost", Math.abs(log.scrollTop - kept) <= 1, [log.scrollTop, kept]);
await pressStrip(0.3);
must("another click on the strip does not close it", !isOpen(), "open");
await pressStrip();
const refusal = await enter("hide potato");
await pressStrip();
const plain = getComputedStyle(log.querySelector(".console-command")).color;
must("a refusal is not on the strip in the error's colour", said().includes(refusal) && getComputedStyle($("echo")).color === getComputedStyle(log.querySelector(".console-error")).color
  && getComputedStyle($("echo")).color !== plain, [said(), refusal]);
must("all that moved the camera", (await camera()) === from, await camera());
// 4. The panel's lines and those of `vitrall cmd`.
document.activeElement?.blur?.();
$("representation-licorice").click(); await sleep(400);
must("a button's line is not on the strip", /^> (style|draw) licorice.* · .*atoms/.test(said()) && !$("echo").classList.contains("echo-error"), said());
const told = await remote("hide water"); await sleep(400);
must("the shell's line is not on the strip", told.ok && said() === `> hide water · ${told.text}`, [said(), told]);
must("the shell's line is not in the log", [...log.children].some((c) => c.textContent === "> hide water"), log.lastElementChild.textContent);
const no = await remote("hide nobody"); await sleep(400);
must("the shell's refusal is not on the strip", no.ok === false && said().includes(no.message), [said(), no]);
must("the shell's line opened the console", !isOpen() && document.activeElement !== field, document.activeElement?.id);
must("`ui dock timeline` without frames", (await remote("ui dock timeline")).ok === false, "taken");
must("`ui dock console`", (await remote("ui dock console")).text === "dock console" && isOpen(), isOpen());
must("`ui dock console` took the focus", document.activeElement !== field, document.activeElement?.id);
must("`ui dock close`", (await remote("ui dock close")).text === "dock closed" && !isOpen(), isOpen());
// 5. A run.
await remote("open md");
await until("the run's bar", () => seenOn($("playback")) && $("frame-label").textContent.startsWith("frame 1 /"));
await sleep(800);
must("the run opened the console", !isOpen(), "open");
must("the run's bar is not between the view and the strip", box($("playback")).top >= box(view).bottom - 1 && box($("playback")).bottom <= box(strip()).top + 1, [box(view), box($("playback")), box(strip())]);
const run = height();
strip().focus(); press(strip(), " "); await sleep(300);
must("Space on the strip plays", $("play").textContent === "Play", $("play").textContent);
await pressStrip();
must("the console takes the run's bar away", isOpen() && seenOn($("playback")) && seenOn($("play")) && seenOn($("frame")), "gone");
must("with both the view has under 380 px", height() >= 380, [height(), innerHeight]);
must("with both the log shows under two lines", log.clientHeight >= 32, log.clientHeight);
must("the field is not at the window's lower edge, with a run", innerHeight - box(field).bottom < 16, [box(field), innerHeight]);
await enter("frame 7");
await until("frame 7", () => $("frame-label").textContent.startsWith("frame 7 /"));
$("step-forward").click();
await until("frame 8", () => $("frame-label").textContent.startsWith("frame 8 /"));
must("`ui dock timeline` with frames", (await remote("ui dock timeline")).ok && isOpen() && seenOn($("playback")), isOpen());
await pressStrip();
must("closed, with a run, the view is not as tall as it was", height() === run, [height(), run]);
// 6. The layouts: something to click is always there.
await remote("ui layout clear"); await sleep(400);
must("`ui layout clear` leaves no strip", seenOn(strip()) && seenOn($("playback")), "gone");
await pressStrip();
must("in `ui layout clear` the console does not open", isOpen() && document.activeElement === field, document.activeElement?.id);
await enter("ui layout default"); await pressStrip();
must("`ui layout default`", seenOn($("titlebar")) && !isOpen(), document.body.dataset.layout);
await remote("open cage");
await until("no run", () => !seenOn($("playback")));
await sleep(500);
must("the run gone, the view is not as tall as at first", height() === tall, [height(), tall]);
seen({ wrong, window: [innerWidth, innerHeight], heights: [tall, run] });
"""


def check(gates) -> None:
    folder = Path(tempfile.mkdtemp(prefix="vitrall-drawer-"))
    try:
        atoms = [("C", 6, 12.01)] * 40
        write_topology(folder / "md.parm7", atoms)
        write_trajectory(folder / "md.nc", [[(3.0 * (i % 8), 3.0 * (i // 8), 0.2 * k * (i % 2)) for i in range(40)] for k in range(FRAMES)],
                         [10.0 * k for k in range(FRAMES)])

        def one(size: tuple[int, int]) -> dict:
            server = gates.Server("--structure", f"cage={gates.PDB_ENTRIES / '1L2Y.pdb'}", "--trajectory", f"md={folder / 'md.parm7'},{folder / 'md.nc'}")
            try:
                return drive(gates, server, PAGE, seconds=80, width=size[0], height=size[1])
            finally:
                server.close()

        with ThreadPoolExecutor(2) as pool:
            got = list(pool.map(one, WINDOWS))
        for size, each in zip(WINDOWS, got):
            if each["wrong"]:
                fail(f"drawer: in a window of {size[0]} x {size[1]} (a page of {each['window']}), {len(each['wrong'])} things are not as they should be:\n  "
                     + "\n  ".join(each["wrong"]))
        print(f"drawer: the console opens and closes under the view, in pages of {json.dumps([g['window'] for g in got])}, "
              f"with a run and without, typed on, from the panel and from the shell")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
