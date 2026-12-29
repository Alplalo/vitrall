"""The view's page: where it is, its files, what is said when it is not there or is old; and which vitrall this is.

Installed, the page is in the package, vitrall/web, where hatch_build.py puts it as the wheel is made. In a checkout it is
the folder web, whose script npm bundles. No other file works out which. hatch_build.py asks here too, as the archives are
made: only the standard library is imported."""
from __future__ import annotations

import sys
from pathlib import Path

from . import __version__

PACKAGE = Path(__file__).resolve().parent
BUILD = "npm ci && npm run build"
WHEEL = "vitrall-VERSION-py3-none-any.whl"  # the file of a release: the name alone, anywhere, may be somebody else's


def checkout(package: Path = PACKAGE) -> Path | None:
    """The checkout, or the unpacked source archive, that this vitrall runs from; None for an installed one."""
    root = package.parent.parent
    return root if package.parent.name == "src" and (root / "pyproject.toml").is_file() else None


def folder(package: Path = PACKAGE) -> Path:
    """The page's folder: static/ in it, and dist/app.js."""
    root = checkout(package)
    return (package if root is None else root) / "web"


WEB = folder()


def version(package: Path = PACKAGE) -> str:
    """What `vitrall --version` says."""
    root = checkout(package)
    where = f"installed in {package.parent}" if root is None else f"the checkout {root}"
    return f"vitrall {__version__} (Python {'.'.join(map(str, sys.version_info[:3]))}, {where})"


def missing(web: Path) -> Path | None:
    """The file without which there is no page, when it is not there."""
    return next((each for each in (web / "dist" / "app.js", web / "static" / "index.html") if not each.is_file()), None)


def older(web: Path) -> Path | None:
    """In a git checkout, a file of the page's source written after its script was bundled. None when there is none, and
    anywhere else: the dates of an unpacked archive say nothing."""
    if not (web.parent / ".git").exists():  # a file, in a worktree
        return None
    bundled = (web / "dist" / "app.js").stat().st_mtime_ns
    return next((each for each in sorted((web / "src").rglob("*"))
                 if each.is_file() and each.stat().st_mtime_ns > bundled), None)


def unfit(web: Path) -> str | None:
    """Why no archive is made with that page, and what to run; None when it can go in one."""
    if (lost := missing(web)) is not None:
        return f"vitrall: the page is not built, {lost} is not there. In {web}: {BUILD}"
    if (newer := older(web)) is not None:
        return f"vitrall: the page is older than its source, {newer}. In {web}: {BUILD}"
    return None


def check(web: Path, package: Path = PACKAGE) -> None:
    """Before the page is served: SystemExit when there is none, saying what to do; a line on stderr when it is old."""
    why = unfit(web)
    if why is None:
        return
    if (lost := missing(web)) is None:
        print(why, file=sys.stderr, flush=True)
    elif checkout(package) is None:
        raise SystemExit(f"vitrall: its page is gone, {lost} is not there. Install vitrall again, from the wheel of a release: "
                         f"uv tool install --reinstall {WHEEL}, or pip install --force-reinstall --no-deps {WHEEL}")
    else:
        raise SystemExit(f"{why} (the wheel of a release has its page, and needs no Node)")


def files(web: Path) -> dict[str, bytes]:
    """The page's files, each by the path it is asked for, without its first slash: those of dist/ and of static/, dist's
    where both have one. A link that leads out of its folder is none of them."""
    found = {}
    for root in (web / "static", web / "dist"):
        inside = root.resolve()
        for each in root.rglob("*"):
            if each.is_file() and inside in each.resolve().parents:
                found[each.relative_to(root).as_posix()] = each.read_bytes()
    return found


def cache(prefix: str | None = None) -> Path | None:
    """The cache that this Python's environment is in, as that of `uvx` is; None for one that stays. The environment's own
    folder does not count: uv marks each one it makes."""
    above = Path(sys.prefix if prefix is None else prefix).resolve().parents
    return next((each for each in above if (each / "CACHEDIR.TAG").is_file()), None)


def passing(command: str) -> bool:
    """Whether command, which writes down this Python's path, is not to: the path is in a cache, and goes when that is
    emptied. It is said, with what to do."""
    found = cache()
    if found is None:
        return False
    print(f"{command}: this vitrall runs from a cache, {found}, and stops working when that is emptied. Install it first, from "
          f"the wheel of a release: uv tool install {WHEEL}", file=sys.stderr)
    return True
