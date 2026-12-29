"""The gate `installed`: vitrall as whoever installs it has it, not as the checkout does.

The source archive and the wheel are built as for a release, and the wheel is put in an environment of its own, with numpy
and nothing else: no Node, no compiler, no network, an empty home. There it says its version, serves its whole page and
goes on serving that one while it is updated, starts without asking the network for its name, makes the launcher and
`vitrall link`, and says what to do when its page is gone. Neither archive is ever made without the page, nor with one older than its source.

It builds with hatchling, installed once in the main checkout's .venv: `.venv/bin/pip install hatchling`. No browser."""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

from .common import ROOT, fail

HELD = re.compile(r"vitrall/(web/dist/app\.js|web/static/.+|([a-z0-9_]+/)*[a-z0-9_]+\.py)|vitrall-[^/]+\.dist-info/.+")  # nothing else is in the wheel
MOST = 1_500_000  # bytes of the wheel: 0.84 MB on 2026-12-28; the bundle's source map alone would add 0.8
SOURCE = ("src/vitrall", "web/static", "web/src", "web/package.json", "web/package-lock.json", "web/tsconfig.json", "web/dist/app.js",
          "pyproject.toml", "hatch_build.py", "README.md", "LICENSE")

# Run by the installed vitrall's Python, away from the checkout: the page over HTTP, and an update under the server.
USE = r"""
import json, re, socket, sys, urllib.error, urllib.request
from pathlib import Path, PurePosixPath
asked = []
socket.getfqdn = lambda *each: asked.append(each) or "localhost"  # what it is called by the network, which may take long to say
from vitrall import cli, page, server, shortcut
from vitrall.inbox import Inbox
from vitrall.library import Library
running = server.start(cli.WEB, Library(), Inbox(Path("results")), token="t")
named = len(asked)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def get(path, token=None):
    wants = urllib.request.Request(f"http://127.0.0.1:{running.server_address[1]}{path}", headers={"X-Vitrall-Token": token} if token else {})
    try:
        with opener.open(wants, timeout=10) as answer:
            return answer.status, answer.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
status, html = get("/")
wanted, got = {"/app.js"} | {"/" + each.lstrip("./") for each in re.findall(r'(?:src|href)="([^"#:]+)"', html.decode())}, {"/": status}
app = get("/app.js")[1]
while left := sorted(wanted - set(got)):
    status, body = get(left[0])
    got[left[0]] = status if body else "empty"
    if left[0].endswith(".css"):
        for each in re.findall(r"url\(['\"]?([^)'\"]+)", body.decode()):
            if not each.startswith(("data:", "#")):
                wanted.add(each if each.startswith("/") else str(PurePosixPath(left[0]).parent / each))
api = [get("/api/scenes")[0], get("/api/scenes", "t")[0]]
file = Path(cli.WEB) / "dist" / "app.js"
file.write_bytes(b"// a newer one")
kept = get("/app.js")[1] == app
file.write_bytes(app)
print(json.dumps({"from": str(Path(page.__file__).parent), "web": str(cli.WEB), "got": got, "api": api, "app": len(app), "kept": kept, "named": named,
                  "ico": len((shortcut.STATIC / shortcut.ICO).read_bytes()), "launcher": shortcut._linux(False)}))
"""

SHORTCUT = "import sys; from vitrall import browser, cli; browser.is_wsl = lambda: False; sys.platform = 'linux'; sys.exit(cli.main(['shortcut']))"


def _build(folder: Path, out: Path, target: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "hatchling", "build", "-t", target, "-d", str(out)], cwd=folder, capture_output=True, text=True, timeout=120)


def _built(folder: Path, out: Path, target: str) -> Path:
    done = _build(folder, out, target)
    if done.returncode != 0:
        fail(f"installed: the {target} is not built from {folder}: {done.stderr.strip()[-600:]}")
    return next(out.glob("*.tar.gz" if target == "sdist" else "*.whl"))


def _holds(wheel: Path) -> str:
    """What is in the wheel; its version."""
    if wheel.stat().st_size > MOST:
        fail(f"installed: the wheel has {wheel.stat().st_size} bytes, more than {MOST}")
    with zipfile.ZipFile(wheel) as held:
        names = held.namelist()
        if strange := [name for name in names if not HELD.fullmatch(name)]:
            fail(f"installed: the wheel holds what is not the program: {strange[:8]}")
        for name, there in (("vitrall/web/dist/app.js", ROOT / "web/dist/app.js"), *((f"vitrall/{each.relative_to(ROOT).as_posix()}", each)
                                                                                     for each in (ROOT / "web/static").rglob("*") if each.is_file())):
            if name not in names or held.read(name) != there.read_bytes():
                fail(f"installed: {name} is not in the wheel as it is in the checkout")
        said, _, front = held.read(next(name for name in names if name.endswith("/METADATA"))).decode().partition("\n\n")
    if '"readme"' in (ROOT / "pyproject.toml").read_text(encoding="utf-8") and (
            "Description-Content-Type: text/markdown" not in said or len(front) < 1000 or re.search(r'(\]\(|src=")(?!https?:|#)', front)):
        fail(f"installed: the wheel's front page, which PyPI shows, is missing or has links that lead nowhere there: {front[:300]!r}")
    needs = [line for line in re.findall(r"^Requires-Dist: (.+)$", said, re.M) if "extra ==" not in line]
    if [re.match(r"[\w-]+", each)[0] for each in needs] != ["numpy"]:
        fail(f"installed: the wheel needs {needs}, not numpy alone")
    return re.search(r"^Version: (.+)$", said, re.M)[1]


def _refusals(folder: Path) -> None:
    """No archive without the page, nor with an old one in a git checkout; and what the person reads then."""
    tree = folder / "tree"
    for each in SOURCE:
        if (ROOT / each).exists():
            (tree / each).parent.mkdir(parents=True, exist_ok=True)
            (shutil.copytree if (ROOT / each).is_dir() else shutil.copy2)(ROOT / each, tree / each)
    app = tree / "web/dist/app.js"
    (tree / ".git").mkdir()
    os.utime(app, (1e9, 1e9))
    for state, word in (("a page older than its source", "older"), ("no page", "not built")):
        for target in ("wheel", "sdist"):
            done = _build(tree, folder / "none", target)
            if done.returncode == 0 or word not in done.stderr or "npm run build" not in done.stderr or "Traceback" in done.stderr:
                fail(f"installed: a {target} with {state}: exit {done.returncode}, {done.stderr.strip()[-400:]!r}; expected a refusal that says {word!r} and `npm run build`")
        app.unlink(missing_ok=True)


def check(gates) -> None:
    if importlib.util.find_spec("hatchling") is None:
        fail(f"installed: no hatchling to build with: {sys.executable} -m pip install hatchling, once")
    folder = Path(tempfile.mkdtemp(prefix="vitrall-installed-")).resolve()  # a Mac's is a link
    try:
        with tarfile.open(_built(ROOT, folder / "out", "sdist")) as held:  # the wheel of a release, and conda-forge's, is made from it
            if strange := [name for name in held.getnames() if name.split("/")[1:2] and name.split("/")[1] in ("tests", "tools", "docs", "results")]:
                fail(f"installed: the source archive holds what no build needs: {strange[:4]}")
            held.extractall(folder / "sdist", filter="data")
        wheel = _built(next((folder / "sdist").iterdir()), folder / "out", "wheel")
        version = _holds(wheel)
        _holds(_built(ROOT, folder / "direct", "wheel"))  # and one made straight from the checkout is no other
        _refusals(folder)

        cache, home, tools = folder / "cache", folder / "home", folder / "bin"
        place = cache / "place"
        subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(place)], check=True)
        python = place / "bin" / "python"
        done = subprocess.run([sys.executable, "-m", "pip", "-q", "--python", str(python), "install", "--no-index", "--no-deps", str(wheel)], capture_output=True, text=True)
        if done.returncode != 0:
            fail(f"installed: pip does not install the wheel: {done.stderr.strip()[-400:]}")
        packages = next(place.glob("lib/python*/site-packages"))
        numpy = Path(importlib.util.find_spec("numpy").origin).parents[1]
        for each in ("numpy", "numpy.libs"):  # the interpreter's own: no network
            if (numpy / each).is_dir():
                (packages / each).symlink_to(numpy / each)
        home.mkdir(), tools.mkdir()
        (tools / "bash").symlink_to(shutil.which("bash"))
        (tools / "ssh").write_text('#!/bin/sh\necho "ssh was given: $*"\n')
        (tools / "ssh").chmod(0o755)
        env = {"HOME": str(home), "PATH": str(tools), "SHELL": "/bin/bash", "PYTHONDONTWRITEBYTECODE": "1", "XDG_DATA_HOME": str(home / "share")}

        def run(*words: str) -> subprocess.CompletedProcess:
            return subprocess.run([str(each) for each in words], cwd=home, env=env, capture_output=True, text=True, timeout=60)

        vitrall = place / "bin" / "vitrall"
        said = run(vitrall, "--version").stdout
        if not re.fullmatch(rf"vitrall {re.escape(version)} \(.+\)\n", said) or str(packages) not in said:
            fail(f"installed: `vitrall --version` says {said!r}; expected one line, `vitrall {version} (...)`, with the place it is in")
        if "--version" not in run(vitrall, "--help").stdout:
            fail("installed: `vitrall --help` does not list --version")

        done = run(python, "-I", "-c", USE)
        if done.returncode != 0:
            fail(f"installed: the package cannot be used: {done.stderr.strip()[-600:]}")
        used = json.loads(done.stdout.splitlines()[-1])
        if not used["from"].startswith(str(packages)) or not used["web"].startswith(str(packages)):
            fail(f"installed: it serves {used['web']}, from {used['from']}, not what was installed")
        if wrong := {path: status for path, status in used["got"].items() if status != 200}:
            fail(f"installed: the page asks for what is not there: {wrong}")
        if len(used["got"]) < 15 or used["app"] < 100_000 or used["api"] != [401, 200]:
            fail(f"installed: {len(used['got'])} files, an app.js of {used['app']} bytes, /api/scenes {used['api']} (without its token, and with it)")
        if used["named"]:
            fail("installed: its server asks the network what this computer is called before it serves: 35 s at each start with Homebrew's Python on a Mac")
        if not used["kept"]:
            fail("installed: updated while it runs, a vitrall serves the newer page: its server is of the version before")
        if used["launcher"] != 0 or str(python) not in (home / "share/applications/vitrall.desktop").read_text() or not used["ico"]:
            fail("installed: `vitrall shortcut` does not make its launcher and icon from the package")

        startup = home / ".bashrc"
        done = run(vitrall, "link")
        if done.returncode != 0 or str(python) not in startup.read_text():
            fail(f"installed: `vitrall link`: exit {done.returncode}, {done.stderr!r}")
        through = run(tools / "bash", "-c", f". {startup}; ssh -p 22 there ls")
        if through.stdout != "ssh was given: -p 22 there ls\n" or through.stderr:
            fail(f"installed: the ssh of `vitrall link` gives {through.stdout!r}, {through.stderr!r}")
        run(vitrall, "link", "--remove")
        (cache / "CACHEDIR.TAG").write_text("Signature: 8a477f597d28d172789f06886806bc55\n")  # as uvx keeps it
        # `vitrall shortcut` itself would reach the person's own Windows desktop from WSL, were it not to refuse.
        for word, line in (("link", (vitrall, "link")), ("shortcut", (python, "-I", "-c", SHORTCUT))):
            done = run(*line)
            if done.returncode != 1 or "cache" not in done.stderr or startup.exists():
                fail(f"installed: `uvx vitrall {word}` leaves behind what stops working with uv's cache: exit {done.returncode}, {done.stderr!r}")

        (packages / "vitrall/web/dist/app.js").unlink()
        done = run(vitrall, "serve")
        if done.returncode != 1 or "npm" in done.stderr or "install" not in done.stderr:
            fail(f"installed: without its page it says {done.stderr!r}; expected how to install it again, and nothing of npm")
        print(f"installed: {wheel.name}, {wheel.stat().st_size / 1e6:.2f} MB; {len(used['got'])} files of its page served, no Node, no network")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
