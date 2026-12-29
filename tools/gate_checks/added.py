"""What `add` brings beside a structure, in the real view. A PDB code typed in one window is added there alone, though
two are open on the same server, and to the scene it was typed on alone, though it takes long to come. Each structure
added has a colour of its own, by one rule that is listed, saved and removed as any other; the first one keeps its
own. The camera stays when what comes is in the picture, else moves back, without turning, until all of it is; a
session's lines bring neither. The PDB is a stand-in of the gate's own: nothing is downloaded from the network."""
from __future__ import annotations

import http.server
import json
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path

from .common import fail
from .driven_page import drive

COLOUR = re.compile(r"colour (#[0-9a-f]{6}) object (\S+) and elem C")

# What a structure is drawn with when it is alone.
ALONE = {"helices": "#d9508c", "sheets": "#e8b23a", "coils": "#5fa8c8", "a protein's carbons": "#86a6c9"}


class _Pdb(http.server.BaseHTTPRequestHandler):
    """Entries by code, each after the seconds the gate gives it."""

    def log_message(self, *_args):
        pass

    def do_GET(self):
        body = self.server.entries.get(self.path)
        time.sleep(self.server.late.get(self.path, 0))
        self.send_response(200 if body else 404)
        self.send_header("Content-Length", str(len(body or b"")))
        self.end_headers()
        self.wfile.write(body or b"")


def _moved(path: Path, by: float, to: Path) -> Path:
    """The PDB file with every atom moved along x."""
    to.write_text("".join(f"{line[:30]}{float(line[30:38]) + by:8.3f}{line[38:]}" if line.startswith(("ATOM", "HETATM"))
                          else line for line in path.read_text().splitlines(keepends=True)))
    return to


def check(gates) -> None:
    entries = gates.PDB_ENTRIES
    folder = Path(tempfile.mkdtemp(prefix="vitrall-added-"))
    pdb = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Pdb)
    pdb.daemon_threads = True
    pdb.entries = {"/1L2Y.cif": (entries / "1L2Y.cif").read_bytes(), "/2VB1.cif": (entries / "2VB1.cif").read_bytes()}
    pdb.late = {"/2VB1.cif": 4}
    threading.Thread(target=pdb.serve_forever, daemon=True).start()
    os.environ["VITRALL_PDB_URL"] = f"http://127.0.0.1:{pdb.server_address[1]}"
    try:
        _windows(gates, folder)
        _beside(gates, folder)
    finally:
        del os.environ["VITRALL_PDB_URL"]
        pdb.shutdown()
        pdb.server_close()
        shutil.rmtree(folder, ignore_errors=True)


def _windows(gates, folder: Path) -> None:
    """Two windows on one server: the line typed in one."""
    entries = gates.PDB_ENTRIES
    shutil.rmtree(Path(gates.STATE) / "pdb", ignore_errors=True)
    server = gates.Server("--structure", f"dna={entries / '1BNA.cif'}", "--structure", f"tryp={entries / '3PTB.cif'}")
    seen: dict[str, dict] = {}
    try:
        def window(name: str, script: str) -> None:
            try:
                seen[name] = drive(gates, server, script)
            except SystemExit as e:
                seen[name] = {"failed": str(e)}
        other = threading.Thread(target=window, args=("other", OTHER))
        other.start()
        window("typed", TYPED)
        other.join()
    finally:
        server.close()
    print(f"added: two windows: {json.dumps(seen, ensure_ascii=False)}", flush=True)
    for name, got in seen.items():
        if "failed" in got:
            fail(f"added: the window '{name}': {got['failed']}")
    typed, other = seen["typed"], seen["other"]
    if typed["added"] != ["dna", "1L2Y"]:
        fail(f"added: `add 1l2y` typed on dna: the objects are {typed['added']}")
    if other["objects"] != ["dna"] or not other["listed"]:
        fail(f"added: `add 1l2y` typed in one window: the other shows {other['objects']}, its menu lists it: {other['listed']}")
    if typed["late"] != ["tryp"]:
        fail(f"added: `add 2vb1` typed on dna, tryp opened before it came: tryp's scene holds {typed['late']}")
    if "add 2VB1" not in typed["said"]:
        fail(f"added: `add 2vb1`, come once another scene is shown: the status line says {typed['said']!r}, not the line that adds it")
    if typed["back"] != ["dna", "1L2Y"]:
        fail(f"added: back on dna, its scene holds {typed['back']}")


def _beside(gates, folder: Path) -> None:
    """Colours and camera, by `vitrall cmd`."""
    entries = gates.PDB_ENTRIES
    lyso = entries / "2VB1.cif"
    cage = entries / "1L2Y.pdb"
    far = _moved(cage, 150, folder / "far.pdb")
    scenes = [("lyso", lyso), ("same", lyso), ("far", far), ("cage", cage), ("dna", entries / "1BNA.cif"),
              ("tryp", entries / "3PTB.cif")]
    with gates.served_view(scenes, (), folder / "state") as (vitrall, _):
        def cmd(line: str) -> str:
            done = vitrall("cmd", *line.split(" "))
            if done.returncode != 0:
                fail(f"added: `{line}` was refused: {done.stderr.strip()!r}")
            return done.stdout.strip()

        def camera() -> tuple[list[float], list[float]]:
            """Its turn, and its target and distance."""
            numbers = [float(x) for x in cmd("view").replace("·", " ").split()[1:]]
            return numbers[3:7], [*numbers[:3], numbers[7]]

        def colours() -> dict[str, str]:
            return {name: colour for colour, name in COLOUR.findall(cmd("rules"))}

        # The camera: what comes in the same place is in the picture, or lies about the part looked at.
        framed = camera()
        cmd("add same")
        if camera() != framed:
            fail(f"added: `add same`, in the picture as it was: the camera went from {framed} to {camera()}")
        cmd("close same")
        cmd("orient all")
        cmd("zoom resi 35")
        close = camera()
        cmd("add same")
        if camera() != close:
            fail(f"added: `add same`, about the residue looked at: the camera went from {close} to {camera()}")
        cmd("close same")
        # Seen from the front, what lies to the side is out of the picture; along the line of sight it would be in it.
        cmd(f"view {' '.join(map(str, close[1][:3]))} 0 0 0 1 {close[1][3]}")
        close = camera()
        cmd("add far")
        turn, place = camera()
        if turn != close[0]:
            fail(f"added: `add far` turned the camera: {close[0]} to {turn}")
        cmd("zoom")
        if camera()[1] != place:
            fail(f"added: `add far`, 150 Å away: the camera is at {place}, not where `zoom` has everything in the picture: {camera()[1]}")

        # The colours: one rule each, told apart; the first structure's own left as it is.
        if set(colours()) != {"far"}:
            fail(f"added: the rules after `add far`: {cmd('rules')!r}")
        for name in ("same", "cage", "dna", "tryp"):
            cmd(f"add {name}")
        own = colours()
        if list(own) != ["far", "same", "cage", "dna", "tryp"] or len(set(own.values())) != 5:
            fail(f"added: five structures beside lyso have the colours {own}")
        for i, (one, a) in enumerate(own.items()):
            for two, b in list(own.items())[i + 1:]:
                for sight, apart in _apart(a, b).items():
                    if apart < 15:
                        fail(f"added: with {sight} vision, {one}'s {a} and {two}'s {b} are {apart:.1f} apart, under 15")
            for part, colour in ALONE.items():
                if (apart := _apart(a, colour)["normal"]) < 12:
                    fail(f"added: {one}'s {a} is {apart:.1f} from the colour {part} have, under 12")
        cmd("close same")
        cmd("add same")
        if colours()["same"] != own["same"]:
            fail(f"added: `same`, closed and added again, takes {colours()['same']}, though {own['same']} is free")

        # A session's lines bring neither: the file says them.
        cmd("remove 1")
        cmd("zoom object cage")
        lines = _saved(cmd, "work")
        cmd("session open work")
        again = _saved(cmd, "again")
        if again != lines:
            fail(f"added: the session opened is not the one saved: it lacks {[x for x in lines if x not in again]}, "
                 f"and has {[x for x in again if x not in lines]}")
    print("added: colours, camera and sessions as they should be", flush=True)


def _saved(cmd, name: str) -> list[str]:
    """The lines of the session saved under this name."""
    said = cmd(f"session save {name}")
    if " · saved " not in said:
        fail(f"added: `session save {name}` said {said!r}")
    lines = Path(said.split(" · saved ", 1)[1]).read_text().splitlines()
    # The camera's turn is made a unit one as it is read: its last digit may change.
    return [" ".join(["view", *(f"{float(x):.6f}" for x in line.split()[1:])]) if line.startswith("view ") else line
            for line in lines if line and not line.startswith("#")]


# What people with normal vision and with each colour blindness see of a colour, on linear RGB (Machado, Oliveira and
# Fernandes 2009, whole severity).
_SIGHTS = {
    "normal": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "protan": ((.152286, 1.052583, -.204868), (.114503, .786281, .099216), (-.003882, -.048116, 1.051998)),
    "deutan": ((.367322, .860646, -.227968), (.280085, .672501, .047413), (-.011820, .042940, .968881)),
    "tritan": ((1.255528, -.076749, -.178779), (-.078411, .930809, .147602), (.004733, .691367, .303900)),
}


def _lab(colour: str, sight) -> tuple[float, float, float]:
    c = [int(colour[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    c = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in c]
    r, g, b = (min(1, max(0, sum(m * v for m, v in zip(row, c)))) for row in sight)
    x, y, z = ((v ** (1 / 3) if v > .008856 else 7.787 * v + 16 / 116) for v in (
        (.4124 * r + .3576 * g + .1805 * b) / .95047, .2126 * r + .7152 * g + .0722 * b,
        (.0193 * r + .1192 * g + .9505 * b) / 1.08883))
    return 116 * y - 16, 500 * (x - y), 200 * (y - z)


def _apart(a: str, b: str) -> dict[str, float]:
    """How far apart the two colours are (CIE94), per sight."""
    out = {}
    for name, sight in _SIGHTS.items():
        (l1, a1, b1), (l2, a2, b2) = _lab(a, sight), _lab(b, sight)
        c1, c2 = (a1 ** 2 + b1 ** 2) ** .5, (a2 ** 2 + b2 ** 2) ** .5
        hue = max(0, (a1 - a2) ** 2 + (b1 - b2) ** 2 - (c1 - c2) ** 2)
        mean = (c1 * c2) ** .5
        out[name] = ((l1 - l2) ** 2 + ((c1 - c2) / (1 + .045 * mean)) ** 2 + hue / (1 + .015 * mean) ** 2) ** .5
    return out


_COMMON = r"""
const type = (line) => {
  const field = $("console-input");
  field.value = line;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
};
const listed = (name) => { $("scene").click(); const rows = [...document.querySelectorAll(".menu.hung .menu-row")].map((r) => r.children[0].textContent); $("scene").click(); return rows.some((t) => t.split(/ [+] |: /)[0] === name); };
const objects = () => Array.from(document.querySelectorAll("#objects [data-object]"), (row) => row.dataset.object);
const says = (what, text) => until(what, () => $("status").textContent.includes(text));
await says("first scene", "atoms");
"""
TYPED = _COMMON + r"""
await sleep(6000); // the other window is up
const out = {};
type("add 1l2y");
await says("1L2Y added", "in 2 objects");
out.added = objects();
type("add 2vb1");
type("open tryp");
await until("2VB1 listed", () => listed("2VB1"));
await sleep(1500);
out.late = objects();
out.said = $("status").textContent;
type("open dna");
await until("dna back", () => objects()[0] === "dna");
await sleep(500);
out.back = objects();
seen(out);
"""
OTHER = _COMMON + r"""
await until("1L2Y listed", () => listed("1L2Y"), 60);
await sleep(3000);
seen({ objects: objects(), listed: listed("1L2Y") });
"""
