"""`vitrall shot FILE... -c LINE... -o PICTURE.png`: a picture of files and what it shows, without a window. The files are
served to a browser of this command's own that nobody sees (headless.py), the lines run in its view (drive.py), the picture is
what `png` gives there, with its card, and all of it ends. It is done whole or not at all: whatever fails is a SystemExit that
says why, with no picture written. No serve file is written, so that `vitrall cmd`, `open` and `url` never find it."""
from __future__ import annotations

import argparse
import contextlib
import difflib
import os
import re
import secrets
import shlex
import shutil
import signal
import subprocess
import time
import uuid
from http import HTTPStatus
from pathlib import Path
from typing import Callable, NamedTuple

from .. import browser, headless, pdb_download
from ..drive import END_SECONDS, Lines, ask, failure, lines_of, skipped
from ..events import Events, Subscription
from ..inbox import Inbox
from ..library import Library
from ..server import Refused, start
from ..typed import COMMANDS, FileEntry, find_files, library_from

SIZE = (1600, 900)
LEAST, MOST = 16, 8192  # a side of the picture, as png takes it
SECONDS = 120
MOST_SECONDS = 86400
LOOK_SECONDS = 0.1  # how often the view is looked for
FINISH_SECONDS = 2  # the longest the end waits for the requests that are being served
RESULTS = Path("results")
CARD_NEEDS = "a card needs a selection"  # how png refuses `card` with nothing selected (session/figure_commands.ts)
NOTHING_OPEN = "no objects are open"  # what `objects` answers then (session/object_commands.ts)
UNSELECTED = ("seen · nothing is selected, so nothing is said of what the picture shows: "
              "end with figure SEL, focus SEL or select SEL")

HELP = """\
`figure SEL` makes the picture of a ligand and what holds it, ready for a page: it chooses the side, draws the ligand, its
contacts, its metal and what is bonded to it, names and measures them, and answers with the list. `figure SEL, night` or
`figure SEL, warm` gives it another ground, and lines after it change what you like.
The picture is of what is selected, which `figure SEL` selects by itself: end other lines with `select SEL` or `focus SEL`. The
answer says how much of it is seen, what covers it, what is beside it and not drawn, and what else is called the same.

examples, as they are typed (3PTB is a PDB code, downloaded once; a file is given by its path):
  vitrall shot 3PTB -c 'figure resn BEN' -o benzamidine.png
  vitrall shot 3PTB -c 'focus resn BEN' -c 'near resn BEN' -o pocket.png

what a LINE can be is said by the view itself:
  vitrall shot -c help                 every command, a line each
  vitrall shot -c 'help focus'         one of them
  vitrall shot -c 'help selections'    how a selection (SEL) is written

The view opens as a window of the same files does, framed for the picture's proportions: a docking (poses over their
receptor) on its pose, and all else whole. -c zoom frames the receptor too.

on stdout:
  not shown · NAME (KIND) · ...        a file that does not stand beside the others (docking poses, an orbital)
  > LINE                               each line, then its answer
  PICTURE.png · 1600×900 · pose 4      the picture saved: its size, and the frame, the pose and the orbital it is of
  of · seen · beside, not drawn · others alike
                                       its card, a line each: facts of that very picture, none a verdict
  again · vitrall FILE... -c LINE...   the line that opens the same view in a window

Without -o the lines are run and answered, and no picture is taken. What a line saves (`png`, `session save`) goes to
--results, and not under the picture's own name in its folder. It is done whole or not at all: a line that fails, a file that is not there, a browser without WebGPU or the time
over end it with exit code 1 and why on stderr, without a picture, and one that was there under that name is left as it was."""

GOOD = {"--size": "--size 1600x900", "-o": "-o figure.png", "--timeout": "--timeout 120", "-c": "-c 'figure resn BEN'",
        "--browser": "--browser /usr/bin/chromium", "--structure": "--structure protein=3PTB.pdb",
        "--trajectory": "--trajectory run=system.parm7,prod.nc", "--orbital": "--orbital job=job.fchk",
        "--poses": "--poses docking=receptor.pdbqt,poses.pdbqt", "--tile": "--tile 8",
        "--results": "--results results"}  # each option, as it is written well


class Parser(argparse.ArgumentParser):
    """argparse's, but for an option written wrong: exit code 1, as for all that fails, and one line with its good form, or
    that of the one it is nearly written as."""

    def error(self, message: str):
        option = re.match(r"argument ([^\s/:]+)", message)
        good = GOOD.get(option[1]) if option else None
        if unknown := re.match(r"unrecognized arguments: ([^\s=]+)", message):
            good = next((GOOD[near] for near in difflib.get_close_matches(unknown[1], GOOD, 1, 0.8)), None)
        self.exit(1, f"vitrall shot: {message}{f': {good}' if good else ' (vitrall shot --help lists the options)'}\n")


def size(text: str) -> tuple[int, int]:
    """--size's value, WIDTHxHEIGHT in pixels."""
    sides = re.fullmatch("([0-9]+)[x×]([0-9]+)", text)
    if sides is None or not all(len(side) < 10 and LEAST <= int(side) <= MOST for side in sides.groups()):
        raise argparse.ArgumentTypeError(f"'{text}' is not WIDTHxHEIGHT in pixels, {LEAST} to {MOST} each")
    return int(sides[1]), int(sides[2])


def seconds(text: str) -> float:
    """--timeout's value."""
    try:
        value = float(text)
    except ValueError:
        value = 0
    if not 0 < value <= MOST_SECONDS:  # nor is it NaN
        raise argparse.ArgumentTypeError(f"'{text}' is not a number of seconds above 0, {MOST_SECONDS} at most")
    return value


def picture(text: str) -> str:
    """-o's value: a .png that can be written in a folder that is there."""
    path = Path(text)
    why = ("not a .png" if path.suffix.lower() != ".png" else
           f"there is no folder {path.parent}" if not path.parent.is_dir() else
           "a folder has that name" if path.is_dir() and not path.is_symlink() else
           f"nothing can be written in {path.parent}" if not os.access(path.parent, os.W_OK) else None)
    if why is not None:
        raise argparse.ArgumentTypeError(f"'{text}': {why}")
    return text


class _Library(Library):
    """A library that takes no name twice. In a window's the last entry of a name takes the place of the others: here one
    that is not in the picture would be left out, a file that is not there among them, with nothing said."""

    def add(self, name: str, kind: str, builder: Callable[[], bytes]) -> None:
        if any(entry["name"] == name for entry in self.names()):
            raise ValueError(f"another file is given the name {name}")
        super().add(name, kind, builder)


class _Inbox(Inbox):
    """A window's inbox, but for the shot's own picture, `own`.png, which is held here until all has gone well, and for one
    that a line saves under the name of `place`, where the shot's goes: Refused, as the server then answers the line."""

    def __init__(self, results: Path, listener: Callable[[str, object], None], own: str, place: Path | None) -> None:
        super().__init__(results, listener, frozenset({"view"}))
        self.own, self.place = own, place
        self.picture: bytes | None = None

    def put(self, name: str, suffix: str, payload: bytes) -> Path | None:
        if (name, suffix) == (self.own, ".png"):
            self.picture = payload
            return Path(f"{name}.png")
        if self.place is not None and f"{name}{suffix}".casefold() == self.place.name.casefold() and self._beside(self.place):
            raise Refused(HTTPStatus.CONFLICT, f"the shot's own picture goes there, -o {self.place}: give it another name")
        return super().put(name, suffix, payload)

    def _beside(self, place: Path) -> bool:
        """Whether what is saved goes to the folder of place, by whatever way: one that is still to be made is not it,
        but `new/..`, once new is made, is."""
        try:
            return os.path.samefile(os.path.realpath(self.directory), place.parent)
        except OSError:  # not there
            return False


class Seen(NamedTuple):
    """What the view said of the picture: png's answer without the names the server gave it, its card, and the camera."""
    png: str
    card: list[str]
    view: str


def take(args, web: Path, check_results: Callable[[Path], None]) -> int:
    """`vitrall shot`, whose arguments cli.py parsed: 0, or SystemExit with 1 once stderr says why. web is the view's folder;
    check_results refuses a --results that is no folder, by a SystemExit. All is written by threads (drive.Lines), so that
    no terminal, nor a pipe that nobody reads, keeps it past its time."""
    until = time.monotonic() + args.timeout
    lines = Lines(lines_of(args.lines))
    lines.write_apart()
    try:
        words = _take(args, web, check_results, lines, until)
    except BaseException as e:
        lines.end()  # what was said comes before why it failed
        if not isinstance(e, SystemExit):
            raise
        last = Lines([])  # stdout may be what holds up the writer of the others
        last.write_apart()
        last.say(_with_good_form(str(e.code)), wrong=True)
        last.end()
        raise SystemExit(1) from None
    # It is done, and stays so: whoever reads slowly, or not at all, is waited for a while, or until Ctrl+C.
    with contextlib.suppress(KeyboardInterrupt):
        if words is not None:
            lines.say(words)
        lines.end(max(until - time.monotonic(), END_SECONDS))
    return 0


def _with_good_form(why: str) -> str:
    """Why it failed; when that is an option's value, as typed.py and cli.py say it, `--OPTION VALUE: why`, with a good one."""
    option = re.match(r"(--[a-z]+) ", why)
    return f"vitrall shot: {why}: {GOOD[option[1]]}" if option and option[1] in GOOD else why


def _take(args, web: Path, check_results: Callable[[Path], None], lines: Lines, until: float) -> str | None:
    """What take does, but for its last words: those of the picture, once it is in its place; None without -o. SystemExit
    says why when it cannot, the time over at `until` among it."""
    over = SystemExit(f"vitrall shot: not done within {args.timeout:g} s")

    def left() -> float:
        """The seconds there are still; SystemExit when there is none."""
        if (rest := until - time.monotonic()) <= 0:
            raise over
        return rest

    given, words = lines_of(args.lines), args.files
    if args.picture is None and all(map(skipped, given)):
        raise SystemExit("vitrall shot: nothing to do: give a picture to save, -o figure.png, or a line to run, -c help")

    def reported(name: str, report) -> None:
        if name == "view":
            lines.reported(report)

    place = None if args.picture is None else Path(args.picture)
    inbox, token = _Inbox(args.results, reported, f"shot-{uuid.uuid4().hex}", place), secrets.token_urlsafe(24)
    opened: list[FileEntry] = []
    with contextlib.ExitStack() as held:  # ended after the time is no longer cut short: first the browser, then the server
        with _cut_short(left(), over):
            exe, extra = _browser(args.browser)
            check_results(args.results)
            args.files = find_files(words, None)
            library = library_from(args, opened, _Library())
            _build(library)
            server = start(web, library, inbox, token=token, beside=frozenset(entry.name for entry in opened[1:]))
            held.callback(_close, server)
            url = f"http://localhost:{server.server_address[1]}/?shot={args.size[0]}x{args.size[1]}#token={token}"
            process = held.enter_context(headless.opened(exe, url, extra))
            view = _view(server.events, lines, process, left)

            def answer(line: str) -> dict:
                said = ask(server.events, server.commands, view, line, left())
                if not said["ok"]:
                    left()  # one that no view answered ends the time
                return said

            if place is not None:
                for name, kind in _not_shown(library, _said(answer, "objects")):
                    lines.say(f"not shown · {name} ({kind}) · it does not stand beside the others: -c 'open {name}' shows it alone")
            if (refused := lines.run(answer)) is not None:
                raise SystemExit(failure(f"vitrall shot: line {refused.number}: {refused.message}", given[refused.number - 1],
                                         refused.position))
            seen = None if place is None else _seen(answer, inbox.own, args.picture, args.size)._asdict()
    if seen is None:
        return None  # its last line's answer was all
    again = shlex.join([*_opening(args, words), *(word for line in given for word in ("-c", line)), "-c", _camera(seen['view'])])
    _save(place, inbox.picture, left, over)
    return "\n".join([f"{args.picture} · {seen['png']}", *seen["card"], f"again · {again}"])


def _close(server) -> None:
    """End the server, and what a line asked of it: a download is given up, its file gone, whatever its thread waits for, and
    the requests that are ending have FINISH_SECONDS, so that none leaves a file half written."""
    pdb_download.give_up()
    server.events.close()
    server.shutdown()
    until = time.monotonic() + FINISH_SECONDS
    while server.presence.idle() == 0 and time.monotonic() < until:
        pdb_download.give_up()  # one that had not begun
        time.sleep(0.02)
    server.server_close()


def _browser(asked: str | None) -> tuple[str, list[str]]:
    """The browser asked for, else the one found, and what VITRALL_BROWSER_ARGS adds to its arguments."""
    found = asked or browser.find_browser()
    if found is None:
        raise SystemExit("vitrall shot: no Chrome, Edge or Chromium found: give one, --browser PATH")
    exe = shutil.which(found)
    if exe is None:
        raise SystemExit(f"--browser {found}: no such program")
    try:
        return os.path.abspath(exe), browser.extra_args()
    except ValueError as e:  # a quote left open
        raise SystemExit(f"vitrall shot: VITRALL_BROWSER_ARGS: {e}") from None


@contextlib.contextmanager
def _cut_short(seconds: float, over: SystemExit):
    """The body, where files are read, an entry may be downloaded, and the browser starts and draws, ends with `over` once
    that long has gone by: by a timer of the system's, where it has one (Windows has none: the time is then looked at
    between one thing and the next)."""
    if not hasattr(signal, "setitimer"):
        yield
        return

    def end(signum, frame):
        raise over

    before = signal.signal(signal.SIGALRM, end)
    try:
        signal.setitimer(signal.ITIMER_REAL, seconds)
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)


def _build(library: Library) -> None:
    """Read every entry now, those of the options too, which a window reads as it shows them: none is found wrong later."""
    for entry in library.names():
        try:
            library.get(entry["name"])
        except Exception as e:  # whatever a reader raises on a file it cannot parse, or that is not there
            raise SystemExit(f"vitrall shot: {entry['name']}: {str(e) or type(e).__name__}") from None


def _view(events: Events, lines: Lines, process: subprocess.Popen, left: Callable[[], float]) -> Subscription:
    """The view, once it follows events. SystemExit as soon as its page says that it cannot draw, or its browser fails."""
    while (view := events.first()) is None:
        if lines.blind is not None:
            advice = " (it needs a GPU, and a browser with graphics acceleration on: --browser PATH gives another)"
            raise SystemExit(f"vitrall shot: the view cannot draw: {lines.blind}{advice if 'WebGPU' in lines.blind else ''}")
        if process.poll():  # one that ends with 0 may have left another in its place
            raise SystemExit(f"vitrall shot: the browser ended at once, with exit code {process.returncode}: {process.args[0]}")
        time.sleep(min(LOOK_SECONDS, left()))
    return view


def _said(answer: Callable[[str], dict], line: str) -> str:
    """What the view answers to a line of the shot's own."""
    said = answer(line)
    if not said["ok"]:
        raise SystemExit(f"vitrall shot: {line}: {said['message']}")
    return said["text"]


def _not_shown(library: Library, objects: str) -> list[tuple[str, str]]:
    """The entries, by name and kind, that are not among the objects open, as `objects` lists them: NAME (KIND, N atoms…), …"""
    shown = set(re.findall(r"(?:^|\), )([\w.-]+) \(", objects))
    return [(entry["name"], entry["kind"]) for entry in library.names() if entry["name"] not in shown]


def _seen(answer: Callable[[str], dict], own: str, path: str, size: tuple[int, int]) -> Seen:
    """Take the picture, `own`.png for the server, and ask what it shows and from where it is seen."""
    if _said(answer, "objects") == NOTHING_OPEN:
        raise SystemExit(f"vitrall shot: {path}: nothing is open to take a picture of: give a FILE")
    line = f"png {own} {size[0]} {size[1]}"
    said = answer(f"{line} card")
    bare = not said["ok"] and said["message"].startswith(CARD_NEEDS)
    if bare:
        said = answer(line)
    if not said["ok"]:
        raise SystemExit(f"vitrall shot: {path}: {said['message'].replace(f'{own}.png', 'the picture')}")
    first, *card = said["text"].split("\n")
    png = first.removeprefix(f"png {own}.png · ").removesuffix(f" · saved {own}.png")
    return Seen(png, [UNSELECTED] if bare else card, _said(answer, "view"))


def _camera(answer: str) -> str:
    """The line that gives the camera back, of what `view` answers: 'view · X Y Z · QX QY QZ QW · D' without its dots."""
    return " ".join(answer.replace("·", " ").split())


def _opening(args, words: list[str]) -> list[str]:
    """The start of the line that opens the same files in a window: they and their options, as they were written, but for a
    file that would be read there as an option, or first of all as a command, which is given as ./FILE."""
    line = ["vitrall", *(f"./{word}" if word.startswith("-") or (k == 0 and word in COMMANDS) else word
                         for k, word in enumerate(words))]
    options = [(name, value) for name in ("structure", "trajectory", "orbital", "poses") for value in getattr(args, name) or []]
    options += [("tile", args.tile)] if args.tile else []
    options += [("results", args.results)] if args.results != RESULTS else []
    for name, value in options:
        line += [f"--{name}={value}"] if str(value).startswith("-") else [f"--{name}", str(value)]
    return line


def _save(path: Path, png: bytes, left: Callable[[], float], over: SystemExit) -> None:
    """Put the picture in its place: written whole beside it, the time looked at, for the last time, and renamed, over a
    file or a link of that name. The rename is the shot's success. Whatever ends it before leaves what was there as it was."""
    part = path.with_name(f".vitrall-{uuid.uuid4().hex[:12]}.part")
    try:
        with _cut_short(left(), over), part.open("xb") as file:
            file.write(png)
        left()
        try:
            os.replace(part, path)
        except KeyboardInterrupt:  # told to end meanwhile: a rename that was made stands
            if os.path.lexists(part):
                raise
    except BaseException as e:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)
        if isinstance(e, OSError):
            raise SystemExit(f"vitrall shot: {path}: not saved: {e.strerror or e}") from None
        raise
