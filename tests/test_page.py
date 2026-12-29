"""The page (page.py): where it is, installed and in a checkout, what is said without it or with an old one, that it is
served as it was at the start, which vitrall this is, and what goes in the archives (hatch_build.py). Each in a folder made
up here; the archives themselves are the gate `installed`'s."""
import contextlib
import importlib.util
import io
import os
import re
import socket
import sys
import tempfile
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from vitrall import __version__, cli, page, server, shortcut
from vitrall.commands import shot

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "tests" / "data" / "pdb" / "1L2Y.pdb"


class PageCase(unittest.TestCase):
    """A checkout, `self.root`, and a vitrall installed, `self.installed`, both with their page and nothing else."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name).resolve()
        self.root = self.folder / "checkout"
        self.package = self.root / "src" / "vitrall"
        self.installed = self.folder / "lib" / "site-packages" / "vitrall"
        self.package.mkdir(parents=True)
        (self.root / "pyproject.toml").write_text("")
        self.web = self.root / "web"
        for web in (self.web, self.installed / "web"):
            self.write(web / "static" / "index.html", "<!doctype html><title>t</title>")
            self.write(web / "static" / "fonts" / "a.woff2", "a font")
            self.write(web / "dist" / "app.js", "export {};", 2000)
        self.write(self.web / "src" / "core" / "a.ts", "", 1000)

    def write(self, path: Path, text: str, when: float | None = None) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        if when is not None:
            os.utime(path, (when, when))

    def age(self) -> None:
        """A source newer than the page."""
        self.write(self.web / "src" / "core" / "b.ts", "", 3000)

    def checked(self, web: Path, package: Path) -> tuple[str | None, str]:
        """What check() ends with, None when it goes on, and what it says on stderr."""
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            try:
                page.check(web, package)
            except SystemExit as e:
                return e.code, err.getvalue()
        return None, err.getvalue()


class WhereTest(PageCase):
    def test_in_a_checkout_and_installed(self):
        self.assertEqual((page.checkout(self.package), page.folder(self.package)), (self.root, self.web))
        self.assertEqual((page.checkout(self.installed), page.folder(self.installed)), (None, self.installed / "web"))
        (self.root / "pyproject.toml").unlink()  # a folder that happens to be called src
        self.assertEqual(page.folder(self.package), self.package / "web")

    def test_this_one(self):
        self.assertEqual(page.WEB, ROOT / "web")
        self.assertEqual((cli.WEB, shortcut.STATIC), (page.WEB, page.WEB / "static"))

    def test_the_version(self):
        python = ".".join(map(str, sys.version_info[:3]))
        self.assertEqual(page.version(self.installed), f"vitrall {__version__} (Python {python}, installed in {self.installed.parent})")
        self.assertEqual(page.version(self.package), f"vitrall {__version__} (Python {python}, the checkout {self.root})")

    def test_the_version_from_the_command_line(self):
        for columns in ("40", "200"):  # one line, however narrow the terminal
            for word, wanted in (("--version", f"{page.version()}\n"), ("--help", None)):
                out = io.StringIO()
                with self.subTest(columns=columns, word=word), mock.patch.dict(os.environ, {"COLUMNS": columns}), \
                        contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as ended:
                    cli.main([word])
                self.assertEqual(ended.exception.code, 0)
                self.assertIn("--version", out.getvalue()) if wanted is None else self.assertEqual(out.getvalue(), wanted)


class CheckTest(PageCase):
    def test_a_page_as_it_should_be(self):
        (self.root / ".git").mkdir()
        self.assertEqual(self.checked(self.web, self.package), (None, ""))
        self.assertEqual(self.checked(self.installed / "web", self.installed), (None, ""))

    def test_no_page_in_a_checkout(self):
        for lost in ("dist/app.js", "static/index.html"):
            with self.subTest(lost=lost):
                kept = (self.web / lost).read_text()
                (self.web / lost).unlink()
                self.assertEqual(self.checked(self.web, self.package), (
                    f"vitrall: the page is not built, {self.web / lost} is not there. In {self.web}: npm ci && npm run build "
                    f"(the wheel of a release has its page, and needs no Node)", ""))
                self.write(self.web / lost, kept)

    def test_no_page_installed(self):
        for lost in ("dist/app.js", "static/index.html"):
            with self.subTest(lost=lost):
                file = self.installed / "web" / lost
                kept = file.read_text()
                file.unlink()
                said, err = self.checked(self.installed / "web", self.installed)
                self.assertTrue(said.startswith(f"vitrall: its page is gone, {file} is not there. Install vitrall again, "
                                                f"from the wheel of a release: "), said)
                self.assertEqual((said.count("\n"), said.count("npm"), err), (0, 0, ""))
                self.assertEqual(re.findall(r"install [^,]*?(\S+)(?:,|$)", said), [page.WHEEL, page.WHEEL])  # the file, always
                self.write(file, kept)

    def test_a_page_older_than_its_source(self):
        self.age()
        self.assertEqual(self.checked(self.web, self.package), (None, ""))  # no .git: its dates say nothing
        self.assertIsNone(page.unfit(self.web))
        old = (f"vitrall: the page is older than its source, {self.web / 'src' / 'core' / 'b.ts'}. "
               f"In {self.web}: npm ci && npm run build")
        self.write(self.root / ".git", "gitdir: elsewhere")  # a worktree's
        self.assertEqual(self.checked(self.web, self.package), (None, f"{old}\n"))
        self.assertEqual(page.unfit(self.web), old)

    def test_whatever_would_serve_it(self):
        (self.web / "dist" / "app.js").unlink()
        browser = ["--browser", str(self.folder / "browser")]
        served = mock.Mock(side_effect=AssertionError("served"))
        with mock.patch.multiple(cli, WEB=self.web, start=served), mock.patch.object(shot, "start", served):
            for words in ([], [str(MODEL)], ["serve"], ["shot", str(MODEL), "-o", str(self.folder / "a.png")],
                          ["check", *browser], ["bench", *browser, "--plan", str(self.folder / "plan.json")]):
                with self.subTest(words=words), self.assertRaises(SystemExit) as ended:
                    cli.main(words)
                self.assertIn(f"In {self.web}: npm ci && npm run build", ended.exception.code)

    def test_an_old_one_is_served(self):
        (self.root / ".git").mkdir()
        self.age()
        err = io.StringIO()
        with mock.patch.object(cli, "WEB", self.web), mock.patch.object(cli, "serve_view", return_value=0) as served, \
                contextlib.redirect_stderr(err):
            self.assertEqual(cli.main(["serve"]), 0)
        served.assert_called_once()
        self.assertEqual((err.getvalue().count("\n"), "older than its source" in err.getvalue()), (1, True))


class ServedTest(PageCase):
    def start(self):
        served = server.start(self.web, server.Library(), server.Inbox(self.folder / "results"))
        self.addCleanup(served.server_close)
        self.addCleanup(served.shutdown)
        return served

    def get(self, served, path: str) -> tuple[int, bytes]:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{served.server_address[1]}{path}", timeout=10) as answer:
                return answer.status, answer.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.read()

    def test_the_page_it_began_with(self):
        self.write(self.folder / "secret.txt", "not the page's")
        with contextlib.suppress(OSError, NotImplementedError):  # Windows may make no links
            (self.web / "static" / "out.txt").symlink_to(self.folder / "secret.txt")
        served = self.start()
        self.write(self.web / "dist" / "app.js", "a newer one")
        self.write(self.web / "static" / "new.css", "")
        (self.web / "static" / "fonts" / "a.woff2").unlink()
        (self.web / "static" / "index.html").unlink()
        for path, body in (("/app.js", b"export {};"), ("/fonts/a.woff2", b"a font"), ("/", b"<!doctype html><title>t</title>"),
                           ("/index.html", b"<!doctype html><title>t</title>")):
            self.assertEqual(self.get(served, path), (200, body), path)
        for path in ("/new.css", "/out.txt", "/fonts", "/static/index.html", "/dist/app.js", "/../secret.txt"):
            self.assertEqual(self.get(served, path), (404, b'{"error": "not found"}'), path)

    def test_the_network_is_not_asked_for_a_name(self):
        with mock.patch.object(socket, "getfqdn", side_effect=AssertionError("asked")) as asked:
            self.assertEqual(self.get(self.start(), "/app.js")[0], 200)
        asked.assert_not_called()


class CacheTest(PageCase):
    """`uvx`'s vitrall: its Python is in a cache."""

    def setUp(self):
        super().setUp()
        self.place = self.folder / "cache" / "archive" / "a1"
        self.place.mkdir(parents=True)
        self.write(self.folder / "cache" / "CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55\n")
        self.home = self.folder / "home"
        self.home.mkdir()

    def run_it(self, *words: str, prefix: Path) -> tuple[int, str]:
        """The exit code of `vitrall WORDS` with that sys.prefix, on Linux, in a home of its own, and its stderr."""
        env = {"HOME": str(self.home), "XDG_DATA_HOME": str(self.home / "share"), "SHELL": "/bin/bash", "SSH_CONNECTION": ""}
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env), mock.patch.object(sys, "prefix", str(prefix)), \
                mock.patch.object(shortcut.browser, "is_wsl", lambda: False), mock.patch.object(sys, "platform", "linux"), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            return cli.main(list(words)), err.getvalue()

    def test_which_is_a_cache(self):
        self.assertEqual(page.cache(str(self.place)), self.folder / "cache")
        marked = self.folder / "tools" / "vitrall"  # as uv marks each environment, one that stays too
        self.write(marked / "CACHEDIR.TAG", "")
        self.assertIsNone(page.cache(str(marked)))

    @unittest.skipUnless(os.name == "posix", "POSIX only")
    def test_nothing_is_written_from_one(self):
        for word in ("link", "shortcut"):
            with self.subTest(word=word):
                self.assertEqual(self.run_it(word, prefix=self.place), (1, (
                    f"vitrall {word}: this vitrall runs from a cache, {self.folder / 'cache'}, and stops working when that is "
                    f"emptied. Install it first, from the wheel of a release: uv tool install vitrall-VERSION-py3-none-any.whl\n")))
                self.assertEqual(list(self.home.iterdir()), [])

    @unittest.skipUnless(os.name == "posix", "POSIX only")
    def test_what_was_written_is_taken_away_from_one(self):
        written = {"link": self.home / ".bashrc", "shortcut": self.home / "share" / "applications" / "vitrall.desktop"}
        for word, file in written.items():
            with self.subTest(word=word):
                self.assertEqual(self.run_it(word, prefix=self.folder / "tools"), (0, ""))
                self.assertTrue(file.exists())
                self.assertEqual(self.run_it(word, "--remove", prefix=self.place), (0, ""))
                self.assertFalse(file.exists())


class HookTest(PageCase):
    """hatch_build.py, with classes in the place of hatchling's, which only who makes a release has."""

    def setUp(self):
        super().setUp()

        class BuildHookInterface:
            def __init__(self, root: Path, target_name: str):
                self.root, self.target_name = str(root), target_name

        class MetadataHookInterface:
            def __init__(self, root: Path, config: dict):
                self.root, self.config = str(root), config

        modules = {}
        for path, each in (("hatchling.builders.hooks.plugin.interface", BuildHookInterface), ("hatchling.metadata.plugin.interface", MetadataHookInterface)):
            names = path.split(".")
            for k in range(len(names)):
                modules.setdefault(".".join(names[:k + 1]), types.ModuleType(names[k]))
            setattr(modules[path], each.__name__, each)
        spec = importlib.util.spec_from_file_location("hatch_build", ROOT / "hatch_build.py")
        self.hook = importlib.util.module_from_spec(spec)
        with mock.patch.dict(sys.modules, modules), mock.patch.object(sys, "path", list(sys.path)):
            spec.loader.exec_module(self.hook)

    def included(self, target: str, version: str = "standard") -> dict:
        data = {"force_include": {}}
        self.hook.PageHook(self.root, target).initialize(version, data)
        return data["force_include"]

    def test_the_page_goes_in_both(self):
        script = str(self.web / "dist" / "app.js")
        self.assertEqual(self.included("sdist"), {script: "web/dist/app.js"})
        self.assertEqual(self.included("wheel"), {str(self.web / "static"): "vitrall/web/static", script: "vitrall/web/dist/app.js"})

    def test_none_is_made_without_it_nor_with_an_old_one(self):
        (self.root / ".git").mkdir()
        self.age()
        for word in ("older", "not built"):
            for target in ("sdist", "wheel"):
                with self.subTest(word=word, target=target), self.assertRaises(SystemExit) as ended:
                    self.included(target)
                self.assertIn(word, ended.exception.code)
                self.assertIn(f"In {self.web}: npm ci && npm run build", ended.exception.code)
                self.assertNotIn("\n", ended.exception.code)
                self.assertEqual(self.included(target, "editable"), {})  # pip install -e .
            (self.web / "dist" / "app.js").unlink(missing_ok=True)

    def test_the_front_page_leads_somewhere_away_from_the_repository(self):
        (self.root / "README.md").write_text('<img src="web/logo.svg">\n![DNA](docs/dna.png) [manual](docs/manual.md#runs) [uv](https://astral.sh) [up](#top)\n'
                                             "Take the file.\n", encoding="utf-8")
        given = {"urls": {"Source": "https://host/vitrall"}, "version": "1.2"}
        self.hook.FrontPageHook(self.root, {"instead": [["Take the file", "Take the name"]]}).update(given)
        at = "https://host/vitrall"
        self.assertEqual(given["readme"], {"content-type": "text/markdown", "text": (
            f'<img src="{at}/raw/v1.2/web/logo.svg">\n![DNA]({at}/raw/v1.2/docs/dna.png) [manual]({at}/blob/v1.2/docs/manual.md#runs) '
            "[uv](https://astral.sh) [up](#top)\nTake the name.\n")})
        with self.assertRaises(SystemExit) as ended:
            self.hook.FrontPageHook(self.root, {"instead": [["Take nothing", ""]]}).update(given)
        self.assertIn("0 times", ended.exception.code)


if __name__ == "__main__":
    unittest.main()
