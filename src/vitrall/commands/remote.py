"""What a running serve is asked from a shell: `vitrall open` opens files in it, `vitrall url` gives its address and
`vitrall cmd` runs command lines in its views."""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from ..command_channel import MAX_COMMAND_SECONDS, command_seconds
from ..drive import failure
from ..entries import OUTPUT_SUFFIXES, STEPS_SUFFIX, EntryError, group
from ..remote import RemoteError, call, find_server
from ..typed import word_file


def open_files(args) -> int:
    """`vitrall open`: add the files to this user's serve on this node, through POST /api/library; with --add, the
    views add them beside what they show instead of opening them. A single PATH is resolved as `vitrall FILE...`
    resolves a word (word_file), and sent as typed when it names nothing: the serve says why. More than two, or an .xyz
    or an output of Gaussian among them, must make one scene, a topology with the pieces of a run, a .gbw with the
    geometries of its optimization, or an .xyz or an output alone, sent in the order entries.group gives them."""
    paths = [args.path, *args.others]
    if len(paths) == 1:
        paths = [word_file(paths[0]) or paths[0]]
    if len(paths) > 2 or any(Path(path).suffix.lower() in (STEPS_SUFFIX, *OUTPUT_SUFFIXES) for path in paths):
        try:
            groups = group(paths)
        except EntryError as e:
            print(f"vitrall open: {e}", file=sys.stderr)
            return 1
        if len(groups) != 1:
            print(f"vitrall open: these files make {len(groups)} scenes: open them one at a time", file=sys.stderr)
            return 1
        paths = groups[0]
    payload = {"paths": [os.path.abspath(path) for path in paths]}
    if args.kind is not None:
        payload["kind"] = args.kind
    if args.name is not None:
        payload["name"] = args.name
    if args.add:
        payload["add"] = True
    try:
        record = find_server(args.port)
        status, answer = call(record, "POST", "/api/library", payload)
    except RemoteError as e:
        print(f"vitrall open: {e}", file=sys.stderr)
        return 1
    if status != 200:
        print(f"vitrall open: {answer.get('error')}", file=sys.stderr)
        return 1
    done, into = ("added", "to") if args.add else ("opened", "in")
    if answer["views"]:
        print(f"{done} {answer['name']} ({answer['kind']}) {into} {answer['views']} view(s)")
    else:
        print(f"{done} {answer['name']} ({answer['kind']}); no view is connected: open {record['url']}")
    return 0


def print_url(args) -> int:
    """`vitrall url`: the address, with its token, of this user's serve on this node."""
    try:
        record = find_server(args.port)
    except RemoteError as e:
        print(f"vitrall url: {e}", file=sys.stderr)
        return 1
    print(record["url"])
    return 0


CALL_MARGIN = 5  # seconds the call to the serve waits beyond the command's own timeout


def seconds(text: str) -> int | float:
    """--timeout's value: a number of seconds in (0, MAX_COMMAND_SECONDS], an int when written as one."""
    try:
        value = int(text)
    except ValueError:
        try:
            value = float(text)
        except ValueError:
            raise argparse.ArgumentTypeError(f"not a number of seconds: {text!r}") from None
    if not 0 < value <= MAX_COMMAND_SECONDS:
        raise argparse.ArgumentTypeError(f"seconds must be in (0, {MAX_COMMAND_SECONDS}]")
    return value


def _command_lines(words: list[str]):
    """The words joined with single spaces into one line; with none, the lines of standard input, without their line
    endings nor the byte order mark some editors begin a file with, skipping blank lines and lines starting with '#'."""
    if words:
        yield " ".join(words)
        return
    for k, raw in enumerate(sys.stdin):
        line = raw.rstrip("\r\n")
        if k == 0:
            line = line.removeprefix(chr(0xFEFF))
        if line.strip() and not line.startswith("#"):
            yield line


def run_commands(args) -> int:
    """`vitrall cmd`: run command lines in the views connected to this user's serve on this node, through POST
    /api/command, one after another, printing their answers; stop at the first that fails."""
    payload_timeout = {} if args.timeout is None else {"timeout": args.timeout}
    try:
        record = None  # found at the first line to run: no lines to run need no serve
        for line in _command_lines(args.line):
            if record is None:
                record = find_server(args.port)
            wait = command_seconds(line) if args.timeout is None else args.timeout
            status, answer = call(record, "POST", "/api/command", {"line": line, **payload_timeout},
                                  timeout=wait + CALL_MARGIN)
            if status != 200:
                print(f"vitrall cmd: {answer.get('error')}", file=sys.stderr)
                return 1
            if not answer["ok"]:
                print(failure(f"vitrall cmd: {answer['message']}", line, answer["position"]), file=sys.stderr)
                return 1
            if answer["text"]:
                print(answer["text"], flush=True)
    except RemoteError as e:
        print(f"vitrall cmd: {e}", file=sys.stderr)
        return 1
    return 0
