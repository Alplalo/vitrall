"""The `vitrall` command: its parsers and main(); open files in a window of their own (`vitrall FILE...`), serve the
view, or measure it headless. What the words of a line become is in typed.py, the other subcommands in commands/."""
from __future__ import annotations

import argparse
import getpass
import json
import os
import secrets
import signal
import socket
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from . import browser, drive, headless, link, mailbox, page, shortcut
from .command_channel import COMMAND_SECONDS, MAX_COMMAND_SECONDS
from .commands import shot
from .commands.remote import open_files, print_url, run_commands, seconds
from .drops import Drops
from .entries import KINDS
from .inbox import Inbox
from .remote import serve_host, serve_paths, state_dir  # noqa: F401 (state_dir)
from .server import Presence, start
from .typed import COMMANDS, FileEntry, files_text, find_files, library_from

WEB = page.WEB  # the page served: tests and tools put theirs here


REMOTE_VARIABLES = ("SSH_CONNECTION", "SLURM_JOB_ID", "PBS_JOBID")
BATCH_VARIABLES = ("SLURM_JOB_ID", "PBS_JOBID")


def in_batch_job() -> bool:
    """Whether serve runs in a batch job: SLURM_JOB_ID or PBS_JOBID set and not empty."""
    return any(os.environ.get(name) for name in BATCH_VARIABLES)


def is_remote() -> bool:
    """Whether serve runs in an SSH session or a batch job: one of REMOTE_VARIABLES set and not empty."""
    return any(os.environ.get(name) for name in REMOTE_VARIABLES)


def _make_dirs(folder: Path) -> None:
    """Create folder and its missing parents, each with mode 0700; existing ones are left as they are."""
    missing = []
    while not folder.is_dir():
        missing.append(folder)
        if folder.parent == folder:
            break
        folder = folder.parent
    for each in reversed(missing):
        try:
            os.mkdir(each, 0o700)
        except FileExistsError:
            if not each.is_dir():
                raise


def write_serve_file(path: Path, temporary: Path, content: dict) -> None:
    """Write content to temporary, created with mode 0600 from the start, then rename it to path (replacing a file
    left there by a serve that ended without cleaning up): a reader never sees half a file. The caller removes both
    names when serve ends, whatever happened here."""
    _make_dirs(path.parent)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as file:
        json.dump(content, file)
    os.replace(temporary, path)


def ssh_line(port: int) -> str | None:
    """The tunnel to open, when serve runs in an SSH session or a batch job; None otherwise. In a batch job the
    address to open is the one vitrall url gives, since serve does not print its token there."""
    if not is_remote():
        return None
    user = getpass.getuser()
    then = "then open the address vitrall url gives" if in_batch_job() else "then open the address above"
    return (f"over SSH: ssh -N -L {port}:127.0.0.1:{port} {user}@{socket.getfqdn()} "
            f"(add -J {user}@LOGIN for a node behind a login node), {then}")


OPENING_THERE = "opening a window on your computer, through this SSH session"  # in the place of ssh_line
TO_LINK = """\
to have the window open by itself on your own computer, once:
  1. there, not here, in the terminal where you type ssh, with vitrall installed: vitrall link
  2. open a new terminal there, and ssh here again
if you come through another computer, vitrall link goes on that one too, after yours"""


def serving_line(scenes: int, url: str, address: str) -> str:
    """serve's first line: the address with its token; in a batch job, whose output file may be readable by
    others, the address without it."""
    if in_batch_job():
        return (f"Vitrall is serving {scenes} scene(s) at {url}  "
                f"(Ctrl+C to stop; vitrall url on this node gives the address with its token)")
    return f"Vitrall is serving {scenes} scene(s) at {address}  (Ctrl+C to stop)"


ENDINGS = ("SIGTERM", "SIGHUP")  # the signals that end vitrall as Ctrl+C does, where the system has them


def until_ended(work: Callable[[], int], clean: Callable[[], None]) -> int:
    """work(), which Ctrl+C and each of ENDINGS end alike, with a KeyboardInterrupt, and then clean(). Only the first
    signal does anything: another cuts no cleaning short, work's own or clean. One ignored as vitrall starts (nohup)
    stays ignored, and the handlers there were come back at the end."""
    ending, before = False, {}

    def end(signum, frame):
        nonlocal ending
        if not ending:
            ending = True
            raise KeyboardInterrupt

    try:
        try:
            for number in (getattr(signal, name) for name in ("SIGINT", *ENDINGS) if hasattr(signal, name)):
                handler = signal.getsignal(number)
                if handler not in (signal.SIG_IGN, None):  # None: not one of Python's, which could not come back
                    before[number] = handler
                    signal.signal(number, end)
            return work()
        finally:
            ending = True
    finally:
        try:
            clean()
        finally:
            for number, handler in before.items():
                signal.signal(number, handler)


WINDOW_SECONDS = 10  # nothing served for this long, once a view has been there: its window was closed


def window_closed(presence: Presence) -> bool:
    """Whether the window of `vitrall FILE...` was closed: a view has opened its event stream, and no request has been
    in progress for WINDOW_SECONDS. A page reloaded asks for its files again well within that."""
    return presence.seen and presence.idle() >= WINDOW_SECONDS


def _common(parser: argparse.ArgumentParser) -> None:
    _sources(parser)
    parser.add_argument("--port", type=int, default=0, help="port on 127.0.0.1 (default: any free one)")


def _sources(parser: argparse.ArgumentParser) -> None:
    """The options that say what is served, and where what it saves goes."""
    parser.add_argument("--structure", action="append", metavar="[NAME=]FILE|[NAME=]TOPOLOGY,COORDINATES",
                        help="a PDB or mmCIF file, or an Amber topology and restart (repeatable). Here and in "
                             "--trajectory, --orbital and --poses, the name is taken from the file's when NAME= is "
                             "not given")
    parser.add_argument("--trajectory", action="append", metavar="[NAME=]TOPOLOGY,TRAJECTORY",
                        help="an Amber topology and NetCDF trajectory, served frame by frame (repeatable)")
    parser.add_argument("--orbital", action="append",
                        metavar="[NAME=]MOLDEN|[NAME=]FCHK|[NAME=]GBW[,XYZ]|[NAME=]XYZ|[NAME=]LOG",
                        help="a Molden file, a Gaussian formatted checkpoint (.fchk, .fch), an ORCA 6 .gbw, with the "
                             "_trj.xyz of its optimization when it is not found beside it, or, their geometries "
                             "without orbitals, an .xyz alone or a Gaussian output (.log, .out) (repeatable)")
    parser.add_argument("--poses", action="append", metavar="[NAME=]POSES|[NAME=]RECEPTOR,POSES",
                        help="docking poses (Vina PDBQT, SDF or MOL2), over a receptor when given (repeatable)")
    parser.add_argument("--tile", type=int, default=0, help="also offer each structure tiled N times (benchmarks)")
    parser.add_argument("--results", type=Path, default=Path("results"),
                        help="where figures, sessions and reports go (default: results, made when the first is saved)")


VIEW_HELP = """\
examples:
  vitrall 3PTB.pdb                     one file, in a window of its own
  vitrall 3PTB.pdb 1L2Y.cif            several, shown together; one that cannot be added (docking
                                       poses, an orbital, a second trajectory) waits in the scene list
  vitrall system.parm7 prod.nc         an Amber topology with its restart or trajectory
  vitrall system.top run_md*.x         a run written in pieces (run_md1.x, run_md2.x...), one trajectory
  vitrall receptor.pdbqt poses.pdbqt   a receptor with its docking poses
  vitrall job.gbw job_trj.xyz          an ORCA optimization, step by step; the .gbw alone finds a
                                       job_trj.xyz beside it
  vitrall path.xyz                     the geometries of an .xyz without orbitals, one or many
  vitrall job.log                      a Gaussian output (.log, .out): the steps of its optimization, scan or
                                       path, at the last; its orbitals are in the .fchk (formchk job.chk)
  vitrall 3PTB.pdb -c "figure resn BEN"
                                       a view already prepared: lines of its console, run in order once
                                       the files are shown together, up to the first that fails
  vitrall                           a window with nothing in it

vitrall FILE ends about 10 seconds after its window is closed; --stay keeps it running.

A file named like a command (%s) is given as ./serve.""" % ", ".join(COMMANDS)


def _view_parser() -> argparse.ArgumentParser:
    """The parser of `vitrall [FILE ...]`, a line whose first word is no command."""
    parser = argparse.ArgumentParser(
        prog="vitrall", formatter_class=argparse.RawDescriptionHelpFormatter, epilog=VIEW_HELP,
        description="Open files in a window of their own. `vitrall --help` lists the commands.")
    _files_and_lines(parser)
    _common(parser)
    parser.add_argument("--browser", metavar="PATH",
                        help="Chromium-based browser executable for the window (default: the first Chrome, Edge or "
                             "Chromium found; none over SSH or in a batch job)")
    parser.add_argument("--stay", action="store_true",
                        help="keep running after the window is closed, until Ctrl+C")
    return parser


def _files_and_lines(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("files", metavar="FILE", nargs="*",
                        help="a structure, docking poses, orbitals (a Molden file, a Gaussian .fchk or .fch, "
                             "or an ORCA 6 .gbw) or geometries (an .xyz, or a Gaussian output, .log or .out), named "
                             "from the file's name; an Amber "
                             "topology goes with its restart or trajectory, a receptor with its poses, and a .gbw "
                             "with the _trj.xyz of its optimization")
    parser.add_argument("-c", dest="lines", metavar="LINE", action="append", default=[],
                        help="a line of the view's console, run in it once the files are shown together; it is "
                             "answered here, and the first that fails ends them (repeatable; blank lines and those "
                             "starting with '#' are skipped)")


def _shot_parser() -> argparse.ArgumentParser:
    """The parser of what follows `vitrall shot`: files and options in any order, as in `vitrall FILE...`."""
    parser = shot.Parser(prog="vitrall shot", formatter_class=argparse.RawDescriptionHelpFormatter, epilog=shot.HELP,
                         allow_abbrev=False, usage="vitrall shot FILE... [-c LINE]... -o PICTURE.png [options]",
                         description="A picture of files and what it shows, in words, without a window.")
    _files_and_lines(parser)
    parser.add_argument("-o", dest="picture", metavar="PICTURE.png", type=shot.picture, help="where the picture goes")
    parser.add_argument("--size", type=shot.size, default=shot.SIZE, metavar="WIDTHxHEIGHT",
                        help=f"the picture's, in pixels, {shot.LEAST} to {shot.MOST} each (default: 1600x900)")
    parser.add_argument("--timeout", type=shot.seconds, default=shot.SECONDS, metavar="SECONDS",
                        help=f"how long all of it may take (default: {shot.SECONDS})")
    parser.add_argument("--browser", metavar="PATH", help="Chromium-based browser executable to draw it, unseen (default: "
                                                          "the first Chrome, Edge or Chromium found, over SSH too)")
    _sources(parser)
    return parser


def _parser() -> argparse.ArgumentParser:
    """The parser of a line whose first word is one of COMMANDS, or asks for help or for the version."""
    parser = argparse.ArgumentParser(
        prog="vitrall", formatter_class=argparse.RawDescriptionHelpFormatter, epilog=VIEW_HELP,
        description="Molecular viewer rendered on the GPU. `vitrall [FILE ...]` opens files in a window of its own "
                    "(its\noptions: `vitrall FILE --help`); the commands do the rest.")
    parser.add_argument("--version", action="version", version=page.version(),
                        help="say which vitrall this is, its Python and where it is, and exit")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="serve the view for a browser")
    _common(serve)
    serve.add_argument("--open", action="store_true",
                       help="open the view in the browser's own app window, with a browser profile of Vitrall's")
    serve.add_argument("--browser", metavar="PATH",
                       help="Chromium-based browser executable for --open (default: the first Chrome, Edge or "
                            "Chromium found)")
    bench = commands.add_parser("bench", help="measure the view in a headless browser")
    check = commands.add_parser("check", help="use the panel in a headless browser and report errors")
    for headless_command in (bench, check):
        _common(headless_command)
        headless_command.add_argument("--browser", required=True,
                                      help="Chromium-based browser executable (a Windows .exe from WSL works)")
        headless_command.add_argument("--name", default=headless_command.prog.split()[-1], help="report name")
        headless_command.add_argument("--timeout", type=float, default=900.0)
    bench.add_argument("--plan", type=Path, required=True, help="JSON plan of the cases to measure")
    commands.add_parser("shot", add_help=False, help="save a picture of files, and say what it shows, without a window")
    opening = commands.add_parser("open", help="add files to the vitrall serve running for you on this node")
    # Two arguments, not one of nargs="+": argparse then takes an option between the first PATH and the others.
    opening.add_argument("path", metavar="PATH", help="a file, or the first of several (a topology, a receptor)")
    opening.add_argument("others", metavar="PATH", nargs="*", default=[],
                         help="its coordinates or poses, the .x files of a run written in pieces, in any order, or the "
                              "_trj.xyz of a .gbw")
    opening.add_argument("--name", help="the scene's name (default: from the file's name)")
    opening.add_argument("--as", dest="kind", choices=KINDS, help="what the files hold (default: from their names)")
    opening.add_argument("--port", type=int, help="the port of the serve (default: the newest serve)")
    opening.add_argument("--add", action="store_true",
                         help="add the scene beside what the views show, instead of opening it in its place")
    address = commands.add_parser("url", help="print the address, with its token, of your vitrall serve here")
    address.add_argument("--port", type=int, help="the port of the serve (default: the newest serve)")
    command = commands.add_parser("cmd", help="run a command line in the views of your vitrall serve here")
    command.add_argument("line", metavar="WORD", nargs="*",
                         help="the command line, its words joined with spaces (default: the lines of standard input, "
                              "but blank lines and lines starting with '#')")
    command.add_argument("--port", type=int, help="the port of the serve (default: the newest serve)")
    command.add_argument("--timeout", type=seconds, metavar="SECONDS",
                         help="how long to wait for a view's answer to each line (default: "
                              f"{MAX_COMMAND_SECONDS} for open and add, {COMMAND_SECONDS} for any other)")
    launcher = commands.add_parser("shortcut", help="put a Vitrall launcher on the desktop and in the apps menu")
    launcher.add_argument("--remove", action="store_true", help="take away what vitrall shortcut made, nothing else")
    linking = commands.add_parser("link", help="once, on your own computer: vitrall FILE typed in an ssh session opens "
                                               "its window here; then on each one you go through with ssh")
    linking.add_argument("--remove", action="store_true", help="take what vitrall link wrote out of the shell's "
                                                               "startup file")
    commands.add_parser("ssh", add_help=False, help="ssh, as vitrall link has your shell run it; its arguments are ssh's")
    return parser


def _opener(args) -> str | None:
    """The browser to launch on the view, or None. serve: with --open only, where one must be found. `vitrall
    FILE...`: --browser's, else the one found, not looked for over SSH or in a batch job."""
    if args.command == "view":
        return args.browser or (None if is_remote() else browser.find_browser())
    if not args.open:
        return None
    opener = args.browser or browser.find_browser()
    if opener is None:
        raise SystemExit("--open: no Chrome, Edge or Chromium found; give --browser PATH")
    return opener


def serve_view(args) -> int:
    """`vitrall serve` and `vitrall FILE...`: serve the view until Ctrl+C or one of ENDINGS. A `vitrall FILE...` that
    launched its window also ends when that window is closed, unless --stay; one whose window opened on the computer the
    SSH session comes from (mailbox.py), when the session ends too. A window whose page has not come in
    browser.SLOW_SECONDS is said to be late, once. Its view shows the files together: the server marks the entries of every
    file but the first, which opens, as beside it. The lines given with them (-c) run in it meanwhile, in a thread of their
    own (drive.py), and once they have started all that is said goes by lines.say, which never waits for the terminal."""
    view, window = args.command == "view", None
    opener = _opener(args)
    ends_with_window = view and opener is not None and not args.stay
    opened: list[FileEntry] = []  # none for serve
    library = library_from(args, opened)
    lines = drive.Lines(drive.lines_of(args.lines) if view else [])
    arrived = False  # whether a page has reported its WebGPU

    def reported(name: str, report) -> None:
        nonlocal arrived
        if name == "view":
            arrived = True
            lines.reported(report)
            lines.say(browser.view_line(report))

    # The view reports on itself each time a window opens: `vitrall FILE` leaves no results folder for that.
    inbox = Inbox(args.results, reported, unsaved=frozenset({"view"}) if view else frozenset())
    token = secrets.token_urlsafe(24)
    drops = Drops()  # its folder is made at the first drop, and removed below
    server = start(WEB, library, inbox, args.port, token=token,
                   beside=frozenset(entry.name for entry in opened[1:]), drops=drops)
    port = server.server_address[1]
    url = f"http://localhost:{port}/"
    address = f"{url}#token={token}"
    host = serve_host()
    path, temporary = serve_paths(host, port)
    content = {"host": host, "port": port, "token": token, "pid": os.getpid(), "url": address,
               "started": datetime.now(timezone.utc).isoformat(timespec="seconds")}

    def work() -> int:
        nonlocal window, ends_with_window
        write_serve_file(path, temporary, content)
        print(serving_line(len(library.names()), url, address), flush=True)
        for entry in opened:
            print(f"{entry.name} ({entry.kind}): {files_text(entry.paths)}", flush=True)
        if view and not library.names():
            print("nothing is open yet: drop files on the window, or vitrall open FILE adds them", flush=True)
        tunnel, why = ssh_line(port), None
        if view and opener is None and tunnel is not None and not in_batch_job():
            asked = mailbox.open_window(server.RequestHandlerClass, token)
            if isinstance(asked, str):
                why = f"no window opened: {asked}" if asked else TO_LINK
            else:
                window, tunnel, ends_with_window = asked, OPENING_THERE, not args.stay
        if tunnel is not None:
            print(tunnel, flush=True)
        if opener is not None:
            profile = browser.profile_dir(opener)
            print(f"opening a window: {opener} with the profile {profile}", flush=True)
            browser.launch(browser.open_command(opener, address, profile, browser.extra_args()))
        elif view and not is_remote():
            print("no Chrome, Edge or Chromium found: open the address above in one, or give --browser PATH",
                  flush=True)
        if why is not None:  # why there is no window comes last
            print(why, flush=True)
        lines.start(server.events, server.commands)
        left = browser.SLOW_SECONDS if opener is not None or window is not None else None  # until the window is late
        while window is None or not window.session_ended():  # once it has, its terminal is gone: nothing is said
            if ends_with_window and window_closed(server.presence):
                lines.say("the window was closed: vitrall ends (--stay keeps it running)")
                break
            if arrived or server.presence.seen:
                left = None
            elif left is not None:
                if left == 0:
                    lines.say(browser.slow_window(ssh_line(port) if window is not None else None))
                left = left - 1 if left else None
            time.sleep(1 if ends_with_window or window is not None or left is not None else 3600)
        return 0

    def clean() -> None:
        try:
            lines.end()
            temporary.unlink(missing_ok=True)
            path.unlink(missing_ok=True)
        finally:
            try:
                drops.close()
            finally:
                if window is not None:
                    window.close()

    try:
        return until_ended(work, clean)
    except KeyboardInterrupt:
        return 0


def check_results(folder: Path) -> None:
    """SystemExit when folder could not be made, or used, because it or one of its parents exists and is no folder.
    For bench, check and shot: the folder is made when the report arrives, and a report that cannot be written would only
    show as a browser that never answered."""
    for each in (folder, *folder.parents):
        if os.path.lexists(each):
            if not each.is_dir():
                raise SystemExit(f"--results {folder}: {each} is not a folder")
            return


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else list(argv)
    if argv[:1] == ["ssh"]:
        return link.ssh(argv[1:])
    if argv[:1] == ["shot"]:
        args = _shot_parser().parse_intermixed_args(argv[1:])
        args.command = "shot"
    elif argv and argv[0] in (*COMMANDS, "-h", "--help", "--version"):
        args = _parser().parse_args(argv)
    else:
        args = _view_parser().parse_intermixed_args(argv)  # files and options in any order
        args.command = "view"
        args.files = find_files(args.files or [], argv[0] if argv else None)

    if args.command == "open":
        return open_files(args)
    if args.command == "url":
        return print_url(args)
    if args.command == "cmd":
        return run_commands(args)
    if args.command == "shortcut":
        return shortcut.main(args.remove)
    if args.command == "link":
        return link.main(args.remove)
    page.check(WEB)
    if args.command in ("serve", "view"):
        return serve_view(args)
    if args.command == "shot":
        try:
            return until_ended(lambda: shot.take(args, WEB, check_results), lambda: None)
        except KeyboardInterrupt:
            return 130
    drops = Drops()
    return until_ended(lambda: run_headless(args, drops if args.command == "check" else None), drops.close)


def run_headless(args, drops: Drops | None) -> int:
    """`vitrall bench` and `vitrall check`: run the view in a headless browser and print its report. With drops, its
    server takes dropped files; the caller closes it."""
    library = library_from(args)
    check_results(args.results)
    inbox = Inbox(args.results)
    if args.command == "bench":
        plan = args.plan.read_bytes()
        json.loads(plan)
        library.add("plan", "plan", lambda: plan)
    token = secrets.token_urlsafe(24)
    server = start(WEB, library, inbox, args.port, token=token, drops=drops)
    url = f"http://localhost:{server.server_address[1]}/"
    started = time.time()
    query = f"bench={args.name}&plan=plan" if args.command == "bench" else f"check={args.name}"
    ok = headless.run(args.browser, f"{url}?{query}#token={token}", inbox, args.name, args.timeout)
    server.shutdown()
    if not ok:
        print(f"no report from the browser within {args.timeout:.0f} s", file=sys.stderr)
        return 1
    report = json.loads((args.results / f"{args.name}.json").read_text())
    print(json.dumps(report, indent=1))
    print(f"total {time.time() - started:.1f} s", file=sys.stderr)
    return 0 if "error" not in report and not report.get("gpu_errors") else 2


if __name__ == "__main__":
    sys.exit(main())
