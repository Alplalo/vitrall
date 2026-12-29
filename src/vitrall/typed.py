"""What the words of a shell line become: the file a word names, a PDB entry downloaded among them; the library of the
files and of the options that name entries."""
from __future__ import annotations

import difflib
import os
import sys
from pathlib import Path
from typing import NamedTuple

from .entries import KINDS, EntryError, add_entry, add_files, default_name, group, optimization
from .library import Library
from .pdb_download import DownloadError, download, is_pdb_code, kept
from .readers import suffixes

# Any other first word is a file or an option of view's.
COMMANDS = ("serve", "bench", "check", "shot", "open", "url", "cmd", "shortcut", "link", "ssh")


def _named(values: list[str]) -> list[tuple[str | None, str]]:
    """Each option value's name and its path or paths: NAME=PATH, split at the first '=', or a PATH without a name
    (None). A path that itself holds '=' needs its NAME=."""
    out = []
    for value in values:
        name, equals, path = value.partition("=")
        out.append((name, path) if equals else (None, value))
    return out


def _option_paths(option: str, value: str) -> list[str]:
    """The paths of an option's value: an orbital file is one path, whatever it holds, unless a comma splits it into a
    .gbw and an .xyz; docking poses are split at every comma; a structure or trajectory at its first comma, when it has
    one."""
    if option == "orbital":
        pairs = ([value[:k], value[k + 1:]] for k, letter in enumerate(value) if letter == ",")
        return next((pair for pair in pairs if optimization(pair)), [value])
    if option == "poses":
        return value.split(",")
    return list(value.partition(",")[::2]) if "," in value else [value]


def word_file(word: str) -> str | None:
    """The file a word of the command line names: the word as typed; else the word plus the extension it leaves out,
    when one file only has that name and a structure's extension (SystemExit when several have); else, the word being
    a PDB code, the entry's copy that pdb_download.py keeps, downloaded first when there is none, with a line on stderr
    (SystemExit `vitrall: ` + a DownloadError's message). None for a folder, or a word that names nothing."""
    if os.path.isfile(word):
        return word
    if os.path.isdir(word):
        return None
    if word and not Path(word).suffix:
        candidates = [word + suffix for suffix in suffixes("structure") if os.path.isfile(word + suffix)]
        if len(candidates) == 1:
            return candidates[0]
        if candidates:
            raise SystemExit(f"vitrall: {word}: which one? {', '.join(candidates)}")
    if not is_pdb_code(word):
        return None
    try:
        if kept(word) is None:
            print(f"vitrall: {word.upper()}: downloading from the RCSB PDB", file=sys.stderr, flush=True)
        return str(download(word))
    except DownloadError as e:
        raise SystemExit(f"vitrall: {e}") from None


def find_files(words: list[str], first: str | None) -> list[str]:
    """The files that the words of `vitrall FILE...` name, each found by word_file: as typed, with a structure's
    extension, or as a PDB entry downloaded. SystemExit for a word that names none. first is the command line's first
    word, which may be a command mistyped."""
    found = []
    for k, word in enumerate(words):
        path = word_file(word)
        if path is not None:
            found.append(path)
            continue
        if os.path.isdir(word):
            raise SystemExit(f"vitrall: {word}: a folder, not a file")
        near = []
        if k == 0 and word == first and "." not in word and "/" not in word:
            near = difflib.get_close_matches(word, COMMANDS, 1)
        hint = f" (did you mean the command '{near[0]}'?)" if near else ""
        raise SystemExit(f"vitrall: {word}: no such file{hint}")
    return found


class FileEntry(NamedTuple):
    """An entry of the files of `vitrall FILE...`: its name in the library, its kind and its paths, as typed."""
    name: str
    kind: str
    paths: list[str]


def files_text(paths: list[str]) -> str:
    """The files of an entry in a line of the terminal: TOPOLOGY + COORDINATES; of more than three, the pieces of a long
    run, TOPOLOGY + FIRST ... LAST (N files), N without the topology."""
    if len(paths) <= 3:
        return " + ".join(paths)
    return f"{paths[0]} + {paths[1]} ... {paths[-1]} ({len(paths) - 1} files)"


def library_from(args, opened: list[FileEntry] | None = None, library: Library | None = None) -> Library:
    """The library of the files of `vitrall FILE...`, when there are any, built at once, then of the --structure,
    --trajectory, --orbital and --poses options, in that order, built when first asked for. An entry without a name
    takes its file's, round the names given and those already taken. SystemExit `vitrall: FILES: why` for files that
    cannot be opened, `--OPTION NAME: why` for an entry that entries.add_entry refuses. opened, when given, gets each
    entry of the files, in order. library: the one to fill, empty, in the place of a new one."""
    try:
        groups = group(getattr(args, "files", None) or [])
    except EntryError as e:
        raise SystemExit(f"vitrall: {e}") from None
    options = [(option, name, _option_paths(option, value))
               for option in KINDS for name, value in _named(getattr(args, option) or [])]
    reserved = {name for _, name, _ in options if name is not None}
    if args.tile > 1:
        reserved |= {f"{name}_x{args.tile}" for name in reserved}
    library = Library() if library is None else library

    def free_name(paths: list[str]) -> str:
        return default_name(paths, reserved | {entry["name"] for entry in library.names()})

    for paths in groups:
        name = free_name(paths)
        try:
            kind = add_files(library, name, paths, args.tile)
        except Exception as e:  # whatever a reader raises on a file it cannot parse
            raise SystemExit(f"vitrall: {files_text(paths)}: {str(e) or type(e).__name__}") from None
        if opened is not None:
            opened.append(FileEntry(name, kind, paths))
    for option, name, paths in options:
        if name is None:
            name = free_name(paths)
        try:
            add_entry(library, option, name, paths, args.tile)
        except ValueError as e:  # entries.EntryError, or Library.add's invalid scene name
            raise SystemExit(f"--{option} {name}: {e}") from None
    return library
