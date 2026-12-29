"""The gate `topology`: Amber topologies with %COMMENT lines, as tleap writes them for ff19SB (a comment between a
CMAP flag and its %FORMAT). What is read from one is what ParmEd reads from it, and, bit for bit, what is read from the
same file without its comments; a flag that has no %FORMAT is still refused, comments or not.

With the path of a real topology, the same comparison on it."""
from __future__ import annotations

import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

from .common import ROOT, fail

FIXTURE = ROOT / "tests" / "data" / "amber" / "ff19sb.parm7"
ARRAYS = ("names", "elements", "residue_index", "residue_names", "residue_numbers", "chains", "positions", "bonds",
          "charges")
NOTE = "%COMMENT  written by the gate"
USED = ("TITLE", "POINTERS", "ATOM_NAME", "CHARGE", "ATOMIC_NUMBER", "MASS", "RESIDUE_LABEL", "RESIDUE_POINTER",
        "BONDS_INC_HYDROGEN", "BONDS_WITHOUT_HYDROGEN")  # the flags the reader uses


def same(what: str, got, want) -> None:
    import numpy as np

    if got.title != want.title:
        fail(f"topology: {what}: title {got.title!r}, not {want.title!r}")
    for key in ARRAYS:
        a, b = np.asarray(getattr(got, key)), np.asarray(getattr(want, key))
        if a.dtype != b.dtype or a.shape != b.shape or a.tobytes() != b.tobytes():
            fail(f"topology: {what}: {key} differ: {a.dtype}{a.shape} {a.reshape(-1)[:4]}, "
                 f"not {b.dtype}{b.shape} {b.reshape(-1)[:4]}")


def after_flags(text: str, lines: list[str], flags=None) -> str:
    """The text with lines put after each %FLAG line (or after those of `flags`)."""
    out = []
    for line in text.split("\n"):
        out.append(line)
        if line.startswith("%FLAG ") and (flags is None or line[6:].strip() in flags):
            out += lines
    return "\n".join(out)


def without_format(text: str, flag: str, lines: list[str]) -> str:
    """The text with the %FORMAT line of `flag` replaced by lines."""
    out, n = re.subn(rf"(%FLAG {flag} *\n)((?:%COMMENT.*\n)*)%FORMAT.*\n",
                     lambda m: m[1] + m[2] + "".join(line + "\n" for line in lines), text)
    if n != 1:
        fail(f"topology: the gate's own text has {n} flags {flag} with a %FORMAT")
    return out


def check(_gates, *files: Path) -> None:
    sys.path.insert(0, str(ROOT / "src"))
    from vitrall.readers import amber

    folder = Path(tempfile.mkdtemp(prefix="vitrall-gate-"))

    def read(text: str, newline: str = "\n", name: str = "case.parm7"):
        path = folder / name  # the title of a file without one
        path.write_bytes(text.replace("\n", newline).encode("ascii"))
        return amber.read_parm7(path)

    def opened(what: str, path_or_text, newline: str = "\n"):
        try:
            return (amber.read_parm7(path_or_text) if isinstance(path_or_text, Path) else read(path_or_text, newline))
        except Exception as e:  # noqa: BLE001 - whatever it is, a good topology was not read
            fail(f"topology: {what}: not read: {type(e).__name__}: {e}")

    def refused(what: str, text: str, flag: str) -> None:
        try:
            read(text)
        except amber.TopologyError as e:
            if f"flag {flag} has no %FORMAT line" not in str(e):
                fail(f"topology: {what}: refused, but not as 'flag {flag} has no %FORMAT line': {e}")
        except Exception as e:  # noqa: BLE001 - any other error is not the reader's refusal
            fail(f"topology: {what}: {type(e).__name__}: {e}, not a TopologyError")
        else:
            fail(f"topology: {what}: read as if nothing were missing")

    try:
        text = FIXTURE.read_text(encoding="ascii")
        plain = "\n".join(line for line in text.split("\n") if not line.startswith("%COMMENT"))
        comments = text.count("\n%COMMENT")
        want = read(plain)
        real = opened(f"ff19SB as tleap writes it, {comments} flags with a comment before %FORMAT", FIXTURE)
        reference = json.loads(FIXTURE.with_name("ff19sb.reference.json").read_text())
        found = {"title": real.title, "names": real.names.tolist(), "elements": real.elements.tolist(),
                 "residue_index": real.residue_index.tolist(), "residue_names": real.residue_names.tolist(),
                 "bonds": sorted(real.bonds.tolist())}
        for key, value in found.items():
            if value != reference[key]:
                fail(f"topology: ff19SB: {key} differ from ParmEd's")
        if (off := max(abs(a - b) for a, b in zip(real.charges.tolist(), reference["charges"], strict=True))) > 1e-6:
            fail(f"topology: ff19SB: charges differ from ParmEd's by up to {off}")
        same("ff19SB with its comments and without", real, want)

        for what, changed in (
                ("a comment before every %FORMAT", after_flags(plain, [NOTE])),
                ("two comments before every %FORMAT", after_flags(plain, [NOTE, "%COMMENT"])),
                ("a comment that speaks of a %FORMAT(3I5)", after_flags(plain, ["%COMMENT was %FORMAT(3I5)"])),
                ("a comment after every %FORMAT", re.sub(r"(\n%FORMAT.*)", rf"\1\n{NOTE}", plain))):
            for ending, newline in (("", "\n"), (", lines ending in CR LF", "\r\n")):
                same(what + ending, opened(what + ending, changed, newline), want)

        for flag in (*USED, "IPOL"):  # one the reader never uses too
            refused(f"{flag} without %FORMAT", without_format(plain, flag, []), flag)
            refused(f"{flag} with a comment and no %FORMAT", without_format(plain, flag, [NOTE]), flag)
        refused("data between the flag and its %FORMAT", after_flags(plain, [NOTE, "       1"], ["ATOM_NAME"]),
                "ATOM_NAME")
        for end in ("", "\n", f"\n{NOTE}", f"\n{NOTE}\n"):  # with a line's end after its last line and without
            refused(f"a file that ends in a flag{' and a comment' * (len(end) > 1)}",
                    plain.rstrip("\n") + "\n%FLAG LAST" + end, "LAST")
        print(f"topology: ff19SB ({real.atom_count} atoms, {comments} comments) as ParmEd reads it; comments in 8 "
              f"other places change nothing; {2 * (len(USED) + 1) + 5} topologies without a %FORMAT refused")

        for path in files:
            whole = path.read_text(encoding="ascii")
            comments = whole.count("\n%COMMENT")
            if not comments:
                fail(f"topology: {path} has no %COMMENT line: it says nothing here")
            got = opened(str(path), path)
            same(str(path), got, read("\n".join(x for x in whole.split("\n") if not x.startswith("%COMMENT")),
                                      name=path.name))
            print(f"topology: {path.name}: {got.atom_count:,} atoms, {len(got.bonds):,} bonds, {comments} comments: "
                  "the same without them")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
