"""The gate `welcome`: the window with nothing open, files dropped while the page starts, and an opening that fails."""
from __future__ import annotations

import json

from .common import fail
from .driven_page import drive

NOTICE = ["Nothing is open yet", "Drop a file anywhere on this page", "a PDB code", "Open file…"]
PAGE = """
const rows = () => { if (!shows("scene")) return []; $("scene").click(); const got = [...document.querySelectorAll(".menu.hung .menu-row")]; $("scene").click(); return got.map((r) => r.children[0].textContent); };
const state = () => ({ notice: shows("empty-notice"), status: $("status").textContent, menu: $("scene").dataset.scene ?? "",
  button: shows("scene") ? $("scene").textContent : null, listed: rows(), none: shows("objects-none") });
"""

EMPTY = PAGE + """
await until("notice of an empty window", () => shows("empty-notice"));
const start = { ...state(), text: $("empty-notice").innerText };
const { x, y, width, height } = $("empty-notice").getBoundingClientRect();
const main = document.querySelector("main").getBoundingClientRect();
start.off = [x + width / 2 - main.x - main.width / 2, y + height / 2 - main.y - main.height / 2];
start.beside = [document.elementFromPoint(x + 30, y + height / 2)?.id, document.elementFromPoint(x + width / 2, y + 30)?.id];
const words = $("empty-notice").querySelector("h2").getBoundingClientRect(), panel = $("scenes").getBoundingClientRect();
start.whole = words.left > panel.right && words.width > 100;
// A code typed and Open, or Enter: the line is the one a person types; one that is none is refused, and said.
const code = $("empty-code"), sent = () => [...$("console-log").children].filter((l) => l.className.includes("console-panel")).map((l) => l.textContent.replace(/^> /, ""));
code.value = " nosuch "; $("empty-notice").querySelector("form button:last-of-type").click();
await until("the refusal of a name that is no scene", () => /nosuch/.test($("status").textContent));
start.typed = { sent: sent(), said: $("status").textContent, notice: shows("empty-notice") };
code.value = ""; $("empty-notice").querySelector("form").requestSubmit(); await sleep(100);
const greyed = [...document.querySelectorAll("#representation button, #part button, #select-swatches button"), ...["select-zoom", "selbar-focus", "select-show", "select-hide", "select-hide-others", "color", "opacity", "color-default", "select-color"].map((id) => $(id))];
start.panel = { able: greyed.filter((b) => !b.disabled).map((b) => b.id || b.title), lit: [...document.querySelectorAll("#representation .on")].map((b) => b.textContent), mixed: $("color").value === "", bright: Number(getComputedStyle($("select-swatches").querySelector("button")).opacity) === 1 };
start.look = { behind: getComputedStyle($("empty-notice")).backgroundColor, none: $("objects-panel").innerText.includes("None open"), code: code.placeholder };
const glassless = document.querySelector("#empty-notice svg"), hatch = document.querySelector("#empty-notice .empty-hatch"), at = (el) => el.getBoundingClientRect();
start.drawing = { under: !!hatch && at(hatch).top >= at(glassless).bottom - 1 && at(hatch).top <= at(glassless).bottom + 12 && at(hatch).height >= 16 && at(hatch).height <= 48,
  behind: ["::before", "::after"].map((p) => getComputedStyle(glassless.parentElement, p).content).filter((c) => c !== "none"),
  thick: Math.max(...[...glassless.querySelectorAll("path")].map((p) => parseFloat(getComputedStyle(p).strokeWidth) * p.getScreenCTM().a)) >= 2 };
start.blank = [sent().length, document.activeElement === code];
// Its button opens the one file chooser of the page, which a click of a script's cannot open for real.
let chooser = 0;
$("open-file-input").addEventListener("click", (e) => { chooser++; e.preventDefault(); });
$("empty-notice").querySelector("button").click();
const file = fileDrag("cage.pdb", CAGE);
drag("dragenter", file);
$("drop-veil").style.pointerEvents = "auto"; // it lets the mouse through: not while its place is asked
const veil = { shows: shows("drop-veil"), text: $("drop-veil").textContent,
  over: $("drop-veil").contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
$("drop-veil").style.pointerEvents = "";
drag("drop", file);
// The first opening of cage is refused by the gate, so the window is empty again.
await until("error of the refused opening", () => /500/.test($("status").textContent));
await until("notice after the refused opening", () => shows("empty-notice"));
const failed = state();
await sleep(1500);
const later = state();
drag("drop", fileDrag("other.pdb", CAGE));
await until("other open", () => /atoms/.test($("status").textContent) && !shows("empty-notice"));
seen({ start, chooser, inputs: document.querySelectorAll("input[type=file]").length, veil, failed, later, open: state() });
"""

FAILING = PAGE + """
await until("first scene", () => /atoms/.test($("status").textContent));
const noticed = shows("empty-notice");
const choose = (name) => { $("scene").click(); [...document.querySelectorAll(".menu.hung .menu-row")].find((r) => r.children[0].textContent === name).click(); };
choose("bad");
const asked = state();
await until("error of the refused opening", () => /500/.test($("status").textContent));
await sleep(500);
const failed = state();
choose("bad");
choose("second"); // asked for before bad fails: the menu is its own
await until("second open", () => /atoms/.test($("status").textContent));
await sleep(500);
seen({ noticed, asked, failed, after: state() });
"""

MANY = PAGE + """
await until("a scene open", () => /atoms/.test($("status").textContent));
const at = (el) => el.getBoundingClientRect(), menu = () => document.querySelector(".menu.hung");
const key = (k) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
/** The menu that a button opens: clear of it, inside the window, as high as the room there is, its last row reached with End, closed by a second press. */
const hangs = async (button) => {
  button.click(); await sleep(60);
  const m = at(menu()), b = at(button), clear = m.top >= b.bottom - 1 || m.bottom <= b.top + 1, rows = [...menu().querySelectorAll(".menu-row")];
  const got = { clear, inside: m.top >= 0 && m.bottom <= innerHeight && m.right <= innerWidth, rows: rows.length,
    room: m.height >= Math.max(b.top, innerHeight - b.bottom) - 16 };
  key("End"); await sleep(60); const last = at(rows.at(-1)); got.last = document.activeElement === rows.at(-1) && last.top >= m.top - 1 && last.bottom <= m.bottom + 1;
  const over = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); got.pressed = button.contains(over); over.click(); await sleep(60); got.closed = !menu();
  return got;
};
const scenes = await hangs($("scene"));
const low = $("add-object"); low.style.cssText = "position: fixed; left: 20px; bottom: 60px;";
seen({ scenes, low: await hangs(low) });
"""

EARLY = PAGE + """
const file = fileDrag("early.pdb", CAGE);
await until("the view's code to run", () => drag("dragenter", file)); // it waits for the list of scenes, which the gate holds back
const before = state();
const taken = [drag("dragenter", file), drag("dragover", file)];
const veil = { shows: shows("drop-veil"), text: $("drop-veil").textContent };
taken.push(drag("drop", file));
const text = new DataTransfer();
text.setData("text/plain", "not a file");
const words = drag("dragover", text);
await until("both open", () => / in 2 objects/.test($("status").textContent));
seen({ before, taken, veil, words, after: state() });
"""


def check(gates) -> None:
    pdb = gates.PDB_ENTRIES / "1L2Y.pdb"
    cage = "const CAGE = " + json.dumps(pdb.read_text()).replace("</", "<\\/") + ";\n"

    def run(label: str, script: str, *scenes: str, **how) -> dict:
        server = gates.Server(*(word for name in scenes for word in ("--structure", f"{name}={pdb}")))
        try:
            got = drive(gates, server, cage + script, **how)
        finally:
            server.close()
        print(f"welcome: {label}: {json.dumps(got, ensure_ascii=False)}", flush=True)
        return got

    def want(label: str, got, expected) -> None:
        if got != expected:
            fail(f"welcome: {label}: {got!r}; expected {expected!r}")

    got = run("nothing open", EMPTY, refused=("/api/scene/cage",))
    start = got["start"]
    for part in NOTICE:
        if part not in start["text"]:
            fail(f"welcome: the notice says {start['text']!r}, without {part!r}")
    want("the status line with nothing open", start["status"], "nothing is open")
    if max(map(abs, start["off"])) > 2:
        fail(f"welcome: the notice's centre is {start['off']} px off the view's")
    want("what takes the mouse beside the notice", start["beside"], ["view", "view"])
    want("the notice's words whole in the view", start["whole"], True)
    want("the scenes' button with none listed", start["button"], None)
    want("a code typed in the notice", [start["typed"]["sent"], start["typed"]["notice"]], [["open nosuch"], True])
    want("the right panel with nothing open: what is not greyed, what is lit", start["panel"], {"able": [], "lit": [], "mixed": False, "bright": False})
    want("the notice, on the view's white, and the list of the objects, empty", start["look"], {"behind": "rgb(255, 255, 255)", "none": True, "code": "PDB code"})
    want("the window drawn, its hatch under it and nothing behind it, in lines of 2 px at least", start["drawing"], {"under": True, "behind": [], "thick": True})
    want("an empty code: nothing sent, the focus in its field", start["blank"], [1, True])
    want("the file choosers its button opened, of those in the page", [got["chooser"], got["inputs"]], [1, 1])
    want("the veil over the notice", got["veil"], {"shows": True, "text": "Drop to open", "over": True})
    for when in ("failed", "later"):  # the notice comes back, and the error stays on the status line
        want(f"the menu and the notice after a refused opening ({when})", [got[when]["menu"], got[when]["notice"]],
             ["", True])
        want(f"the status line after a refused opening ({when})", "500" in got[when]["status"], True)
    want("the menu once other is open", [got["open"]["menu"], got["open"]["button"], got["open"]["none"]], ["other", "other▾", False])

    got = run("an opening that fails", FAILING, "first", "bad", "second", refused=("/api/scene/bad",))
    want("the notice with a scene open", got["noticed"], False)
    want("the menu as the opening is asked for", got["asked"]["menu"], "bad")
    want("the menu once it failed", got["failed"]["menu"], "first")
    want("the menu when second was asked for before bad failed", got["after"]["menu"], "second")

    names = [f"scene{k:02d}" for k in range(30)]
    got = run("many scenes in a low window", MANY, *names, width=1296, height=733)
    good = {"clear": True, "inside": True, "room": True, "last": True, "pressed": True, "closed": True}
    want("the menu of the scenes, 30 of them", got["scenes"], good | {"rows": 30})
    want("the menu of a button near the window's lower edge", got["low"], good | {"rows": 31})

    got = run("dropped while the page starts", EARLY, "first", late={"/api/scenes": 4})
    want("the menu while the gate holds the list back", got["before"]["listed"], [])
    want("the early drag's events taken by the view", got["taken"], [True, True, True])
    want("the veil of the early drag", got["veil"], {"shows": True, "text": "Drop to open"})
    want("a drag of text taken by the view", got["words"], False)
    want("the scenes listed once the early file is in", got["after"]["listed"], ["first + early", "early"])
