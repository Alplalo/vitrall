"""A PDB entry by its code (pdb_download.py), the command line that falls back to it, and the server's POST /api/library
{"code"}, against a local server: no test reaches the internet."""
import contextlib
import errno
import http.client
import http.server
import io
import json
import os
import shutil
import socket
import stat
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from vitrall import cli, typed
from vitrall.commands import remote as remote_commands
from vitrall.pdb_download import NO_SUCH_ENTRY, NOT_A_CODE, NOT_REACHED, DownloadError, download, give_up, is_pdb_code
from vitrall.server import Inbox, Library, start

FIXTURE = Path(__file__).parent / "data" / "pdb" / "1L2Y.cif"
MAINTENANCE = b"The PDB is down for maintenance.\n"


def free_port() -> int:
    """A port on 127.0.0.1 that nothing listens on now."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Handler(http.server.BaseHTTPRequestHandler):
    """/1L2Y.cif is the fixture, any other path 404; each request counted on the server. With server.cut set, the
    fixture's whole length is announced but only its first cut bytes are sent before the connection closes. With
    server.partial set, the answer is a 206 Partial Content of the fixture's first partial bytes, its Content-Length
    theirs. With server.stall, an event, half of the fixture is sent, and nothing more while that is not set. With
    server.redirect set, /1L2Y.cif answers 302 to /maintenance, a page served with 200, or to server.location when that
    is set."""

    def do_GET(self):
        self.server.requests.append(self.path)
        if self.path == "/1L2Y.cif" and self.server.redirect:
            self.send_response(302)
            self.send_header("Location", self.server.location or "/maintenance")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/maintenance":
            body = MAINTENANCE
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/1L2Y.cif":
            body = FIXTURE.read_bytes()
            if self.server.partial is not None:
                part = body[:self.server.partial]
                self.send_response(206)
                self.send_header("Content-Range", f"bytes 0-{len(part) - 1}/{len(body)}")
                self.send_header("Content-Length", str(len(part)))
                self.end_headers()
                self.wfile.write(part)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.server.stall is not None:
                self.wfile.write(body[:len(body) // 2])
                self.wfile.flush()
                self.server.stall.wait(30)
                return
            self.wfile.write(body[:self.server.cut] if self.server.cut is not None else body)
        else:
            self.send_error(404)

    def log_message(self, *args):
        pass


class CodeTest(unittest.TestCase):
    def test_codes(self):
        for word in ("4g73", "1L2Y", "4G73", "1abc", "9999"):
            with self.subTest(word):
                self.assertTrue(is_pdb_code(word))
        for word in ("4g7", "4g73x", "abcd", "4g7_", "", "4g7.", "a4g7", " 4g7"):
            with self.subTest(word):
                self.assertFalse(is_pdb_code(word))


class FetchCase(unittest.TestCase):
    """$VITRALL_STATE a temporary folder, $VITRALL_PDB_URL a server started here; both restored afterwards."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.state = self.root / "state"
        self.pdb = self.state / "pdb"
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.requests = []
        self.server.cut = None
        self.server.partial = None
        self.server.stall = None
        self.server.redirect = False
        self.server.location = None
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        # the local server is asked directly, whatever proxy the environment names: no_proxy exempts it
        environment = mock.patch.dict(os.environ, {"VITRALL_STATE": str(self.state), "VITRALL_PDB_URL": self.url,
                                                   "no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"})
        environment.start()
        self.addCleanup(environment.stop)
        for proxy in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
            os.environ.pop(proxy, None)

    @property
    def requests(self) -> list[str]:
        return self.server.requests


class FetchTest(FetchCase):
    def test_a_download_keeps_the_entry_and_asks_once(self):
        path = download("1L2Y")
        self.assertEqual(path, self.pdb / "1L2Y.cif")
        self.assertEqual(path.read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(self.requests, ["/1L2Y.cif"])
        self.assertEqual(download("1L2Y"), path)
        self.assertEqual(self.requests, ["/1L2Y.cif"])
        self.assertEqual(sorted(self.pdb.iterdir()), [path])

    def test_a_lower_case_code_finds_the_same_file(self):
        path = download("1l2y")
        self.assertEqual(path, self.pdb / "1L2Y.cif")
        self.assertEqual(download("1L2Y"), path)
        self.assertEqual(download("1l2y"), path)
        self.assertEqual(self.requests, ["/1L2Y.cif"])

    def test_not_a_code(self):
        with self.assertRaises(DownloadError) as refused:
            download("4g7")
        self.assertEqual(str(refused.exception), "4G7: not a PDB code")
        self.assertEqual(self.requests, [])

    def test_a_word_is_judged_before_its_upper_case(self):
        with self.assertRaises(DownloadError) as refused:
            download("4ß1")  # its upper case, 4SS1, would be a code
        self.assertEqual(str(refused.exception), "4SS1: not a PDB code")
        self.assertEqual(self.requests, [])

    def test_an_answer_cut_short_is_not_kept(self):
        whole = len(FIXTURE.read_bytes())
        self.server.cut = whole // 4
        with self.assertRaises(DownloadError) as refused:
            download("1L2Y")
        self.assertIn("1L2Y: the PDB could not be reached (", str(refused.exception))
        self.assertEqual(list(self.pdb.iterdir()), [])
        self.server.cut = None
        path = download("1L2Y")  # nothing was kept, so the next download asks again
        self.assertEqual(path.read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(self.requests, ["/1L2Y.cif", "/1L2Y.cif"])

    def test_a_download_given_up_leaves_nothing_whatever_it_waits_for(self):
        self.server.stall = threading.Event()
        self.addCleanup(self.server.stall.set)
        failed = []

        def fetch():
            try:
                download("1L2Y")
            except DownloadError as e:
                failed.append(str(e))

        fetching = threading.Thread(target=fetch, daemon=True)
        fetching.start()
        end = time.monotonic() + 10
        while time.monotonic() < end and not (self.pdb.is_dir() and any(path.stat().st_size for path in self.pdb.iterdir())):
            time.sleep(0.01)
        self.assertEqual([path.suffix for path in self.pdb.iterdir()], [".part"])
        give_up()
        self.assertEqual((list(self.pdb.iterdir()), failed), ([], []))  # at once, its thread still waiting
        self.server.stall.set()
        fetching.join(10)
        self.assertEqual(len(failed), 1)
        self.assertEqual(list(self.pdb.iterdir()), [])
        self.server.stall = None
        self.assertEqual(download("1L2Y").read_bytes(), FIXTURE.read_bytes())  # those that come after are not

    def test_a_partial_answer_is_not_kept(self):
        self.server.partial = 43589
        with self.assertRaises(DownloadError) as refused:
            download("1L2Y")
        self.assertEqual(str(refused.exception), "1L2Y: the PDB could not be reached (HTTP 206 Partial Content)")
        self.assertEqual(list(self.pdb.iterdir()), [])
        self.server.partial = None
        path = download("1L2Y")  # nothing was kept, so the next download, from a good server, asks again
        self.assertEqual(path.read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(self.requests, ["/1L2Y.cif", "/1L2Y.cif"])
        self.assertEqual(sorted(self.pdb.iterdir()), [path])

    def test_a_redirect_is_not_followed(self):
        self.server.redirect = True
        with self.assertRaises(DownloadError) as refused:
            download("1L2Y")
        self.assertEqual(str(refused.exception), "1L2Y: the PDB could not be reached (HTTP Error 302: Found)")
        self.assertEqual(self.requests, ["/1L2Y.cif"])  # the maintenance page was never asked for
        self.assertEqual(list(self.pdb.iterdir()), [])
        self.server.redirect = False
        path = download("1L2Y")  # nothing was kept, so the next download, from a good server, asks again
        self.assertEqual(path.read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(self.requests, ["/1L2Y.cif", "/1L2Y.cif"])
        self.assertEqual(sorted(self.pdb.iterdir()), [path])

    def test_a_malformed_redirect_target_is_not_reached(self):
        self.server.redirect = True
        self.server.location = "http://[broken/"  # urllib's parse of it raises a ValueError
        with self.assertRaises(DownloadError) as refused:
            download("1L2Y")
        message = str(refused.exception)
        self.assertTrue(message.startswith("1L2Y: the PDB could not be reached ("), message)
        self.assertEqual(refused.exception.problem, NOT_REACHED)
        self.assertEqual(self.requests, ["/1L2Y.cif"])
        self.assertEqual(list(self.pdb.iterdir()), [])

    def test_a_kept_copy_that_cannot_be_looked_at_starts_no_download(self):
        failure = OSError(errno.EACCES, os.strerror(errno.EACCES))
        with mock.patch.object(Path, "stat", side_effect=failure) as looked:
            with self.assertRaises(DownloadError) as refused:
                download("1l2y")
        looked.assert_called_once()
        self.assertEqual(str(refused.exception),
                         f"1L2Y: its kept copy {self.pdb / '1L2Y.cif'} could not be read ({os.strerror(errno.EACCES)})")
        self.assertEqual(refused.exception.problem, NOT_REACHED)
        self.assertEqual(self.requests, [])
        self.assertFalse(self.state.exists())

    def test_an_empty_kept_copy_is_a_miss(self):
        self.pdb.mkdir(parents=True)
        (self.pdb / "1L2Y.cif").write_bytes(b"")
        self.assertEqual(download("1L2Y").read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(self.requests, ["/1L2Y.cif"])

    def test_the_problems(self):
        for code, problem in (("4g7", NOT_A_CODE), ("4g73", NO_SUCH_ENTRY)):
            with self.subTest(code):
                with self.assertRaises(DownloadError) as refused:
                    download(code)
                self.assertEqual(refused.exception.problem, problem)

    def test_a_removal_that_fails_does_not_hide_the_failure(self):
        self.server.cut = len(FIXTURE.read_bytes()) // 4
        with mock.patch.object(Path, "unlink", side_effect=OSError(errno.EIO, os.strerror(errno.EIO))) as unlink:
            with self.assertRaises(DownloadError) as refused:
                download("1L2Y")
        unlink.assert_called_once()
        message = str(refused.exception)
        self.assertTrue(message.startswith("1L2Y: the PDB could not be reached (an answer cut short: "), message)
        self.assertIn(f"could not be removed ({os.strerror(errno.EIO)})", message)
        self.assertFalse((self.pdb / "1L2Y.cif").exists())

    @unittest.skipUnless(os.name == "posix", "POSIX modes")
    def test_missing_folders_are_made_private(self):
        previous = os.umask(0o022)
        try:
            path = download("1L2Y")
        finally:
            os.umask(previous)
        self.assertEqual(path.read_bytes(), FIXTURE.read_bytes())
        self.assertEqual(stat.S_IMODE(self.state.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.pdb.stat().st_mode), 0o700)

    @unittest.skipUnless(os.name == "posix", "POSIX modes")
    def test_existing_folders_keep_their_modes(self):
        self.state.mkdir()
        os.chmod(self.state, 0o755)
        previous = os.umask(0o022)
        try:
            download("1L2Y")
        finally:
            os.umask(previous)
        self.assertEqual(stat.S_IMODE(self.state.stat().st_mode), 0o755)
        self.assertEqual(stat.S_IMODE(self.pdb.stat().st_mode), 0o700)

    def test_no_such_entry(self):
        with self.assertRaises(DownloadError) as refused:
            download("4g73")
        self.assertEqual(str(refused.exception), "4G73: no such entry in the PDB")
        self.assertEqual(self.requests, ["/4G73.cif"])
        self.assertEqual(list(self.pdb.iterdir()), [])

    def test_a_pdb_that_cannot_be_reached(self):
        with mock.patch.dict(os.environ, {"VITRALL_PDB_URL": f"http://127.0.0.1:{free_port()}"}):
            with self.assertRaises(DownloadError) as refused:
                download("1l2y")
        self.assertEqual(str(refused.exception),
                         f"1L2Y: the PDB could not be reached ({os.strerror(errno.ECONNREFUSED)})")
        self.assertIn("could not be reached", str(refused.exception))
        self.assertEqual(list(self.pdb.iterdir()), [])


class CommandLineTest(FetchCase):
    """typed.find_files and `vitrall open`, run in a working folder of their own."""

    def setUp(self):
        super().setUp()
        self.work = self.root / "work"
        self.work.mkdir()
        previous = os.getcwd()
        os.chdir(self.work)
        self.addCleanup(os.chdir, previous)

    def find(self, *words: str) -> tuple[list[str], str]:
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            found = typed.find_files(list(words), words[0])
        return found, err.getvalue()

    def test_a_code_is_downloaded_once(self):
        kept = str(self.pdb / "1L2Y.cif")
        self.assertEqual(self.find("1l2y"), ([kept], "vitrall: 1L2Y: downloading from the RCSB PDB\n"))
        self.assertEqual(self.find("1l2y"), ([kept], ""))
        self.assertEqual(self.requests, ["/1L2Y.cif"])

    def test_a_local_file_wins(self):
        shutil.copy(FIXTURE.with_suffix(".pdb"), self.work / "1l2y.pdb")
        self.assertEqual(self.find("1l2y"), (["1l2y.pdb"], ""))
        self.assertEqual(self.requests, [])

    def test_a_word_that_names_nothing(self):
        with self.assertRaises(SystemExit) as refused:
            self.find("nothing")
        self.assertEqual(refused.exception.code, "vitrall: nothing: no such file")
        self.assertEqual(self.requests, [])

    def test_a_download_that_fails(self):
        with self.assertRaises(SystemExit) as refused:
            self.find("4g73")
        self.assertEqual(refused.exception.code, "vitrall: 4G73: no such entry in the PDB")
        self.assertEqual(list(self.pdb.iterdir()), [])

    def test_open_sends_the_kept_file(self):
        sent = []

        def call(record, method, path, payload=None, timeout=60):
            sent.append((method, path, payload))
            return 200, {"name": "1L2Y", "kind": "structure", "views": 1}

        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(remote_commands, "find_server", return_value={"url": "http://localhost:1/"}), \
                mock.patch.object(remote_commands, "call", side_effect=call), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(["open", "1l2y"])
        self.assertEqual(code, 0)
        self.assertEqual(sent, [("POST", "/api/library", {"paths": [os.path.abspath(self.pdb / "1L2Y.cif")]})])
        self.assertEqual(err.getvalue(), "vitrall: 1L2Y: downloading from the RCSB PDB\n")
        self.assertEqual(out.getvalue(), "opened 1L2Y (structure) in 1 view(s)\n")

    def test_a_kept_copy_that_cannot_be_looked_at(self):
        with mock.patch.object(Path, "stat", side_effect=OSError(errno.EACCES, os.strerror(errno.EACCES))):
            with self.assertRaises(SystemExit) as refused:
                self.find("1l2y")
        self.assertEqual(refused.exception.code, f"vitrall: 1L2Y: its kept copy {self.pdb / '1L2Y.cif'} could not be "
                                                 f"read ({os.strerror(errno.EACCES)})")
        self.assertEqual(self.requests, [])


class RouteTest(FetchCase):
    """POST /api/library {"code"} on a Vitrall server of its own, the PDB the local stand-in."""

    def setUp(self):
        super().setUp()
        web = self.root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (web / "dist" / "app.js").write_text("export {};")
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.served = start(web, self.library, Inbox(self.root / "results"))
        self.addCleanup(self.served.server_close)
        self.addCleanup(self.served.shutdown)
        self.events = self.served.events.subscribe()
        self.addCleanup(self.events.close)

    def post(self, request: dict) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.served.server_address[1], timeout=30)
        self.addCleanup(conn.close)
        conn.request("POST", "/api/library", body=json.dumps(request).encode())
        response = conn.getresponse()
        return response.status, json.loads(response.read())

    def names(self) -> list[str]:
        return [entry["name"] for entry in self.library.names()]

    def test_a_code_is_downloaded_added_and_announced(self):
        self.assertEqual(self.post({"code": "1l2y"}),
                         (200, {"name": "1L2Y", "kind": "structure", "views": 1, "add": False}))
        # The views only list it: the one that asked for it shows it by the answer.
        self.assertEqual(self.events.get(timeout=5),
                         ("library", {"name": "1L2Y", "kind": "structure", "add": False, "show": False}))
        self.assertEqual(self.requests, ["/1L2Y.cif"])
        self.assertEqual(self.names(), ["membrane", "1L2Y"])
        self.assertEqual(self.library.get("1L2Y")[0], "structure")
        # Again, with "add" and named: the kept copy, no request, and listed alone too.
        self.assertEqual(self.post({"code": "1L2Y", "add": True, "name": "cage"}),
                         (200, {"name": "cage", "kind": "structure", "views": 1, "add": True}))
        self.assertEqual(self.events.get(timeout=5),
                         ("library", {"name": "cage", "kind": "structure", "add": True, "show": False}))
        self.assertEqual(self.requests, ["/1L2Y.cif"])

    def test_the_entry_of_a_path_is_shown_by_every_view(self):
        # As `vitrall open 1l2y` sends it, once it has the entry's file.
        self.assertEqual(self.post({"paths": [str(FIXTURE)]})[0], 200)
        self.assertEqual(self.events.get(timeout=5), ("library", {"name": "1L2Y", "kind": "structure", "add": False}))

    def test_a_kept_copy_makes_no_request(self):
        self.pdb.mkdir(parents=True)
        shutil.copy(FIXTURE, self.pdb / "1L2Y.cif")
        self.assertEqual(self.post({"code": "1l2y"})[0], 200)
        self.assertEqual(self.requests, [])
        self.assertEqual(self.names(), ["membrane", "1L2Y"])

    def test_a_code_listed_is_not_added_again(self):
        # A command sent to two views: each asks for the code; the second finds it listed, and adds nothing.
        self.assertEqual(self.post({"code": "1l2y"})[0], 200)
        self.assertEqual(self.events.get(timeout=5)[1]["name"], "1L2Y")
        with mock.patch("vitrall.pdb_download.download") as fetch:
            self.assertEqual(self.post({"code": "1L2Y", "add": True}),
                             (200, {"name": "1L2Y", "kind": "structure", "views": 0, "add": True}))
        fetch.assert_not_called()
        self.assertIsNone(self.events.get(timeout=0.05))
        self.assertEqual(self.names(), ["membrane", "1L2Y"])
        self.assertEqual(self.requests, ["/1L2Y.cif"])
        # Named, it is another entry, as a path named is.
        self.assertEqual(self.post({"code": "1l2y", "name": "1L2Y"}), (409, {"error": "a scene named 1L2Y exists"}))

    def test_a_code_listed_while_it_downloads_is_not_added_again(self):
        def meanwhile(code):  # the other view's request, added while this one downloads
            self.library.add("1L2Y", "trajectory", lambda: b"VTRL...")
            return real(code)

        real = download
        with mock.patch("vitrall.pdb_download.download", side_effect=meanwhile):
            self.assertEqual(self.post({"code": "1l2y"}),
                             (200, {"name": "1L2Y", "kind": "trajectory", "views": 0, "add": False}))
        self.assertIsNone(self.events.get(timeout=0.05))
        self.assertEqual(self.names(), ["membrane", "1L2Y"])

    def test_the_fields_are_checked_before_a_download(self):
        with mock.patch("vitrall.pdb_download.download") as fetch:
            self.assertRefused({"code": "1l2y", "add": "false"}, 400, "add must be true or false")
            self.assertRefused({"code": "1l2y", "name": "bad name"}, 400, "invalid name")
            self.assertRefused({"code": "1l2y", "name": "fig.vitrall"}, 400,
                               "a scene cannot be called fig.vitrall: a session's scene is")
            self.assertRefused({"code": "1l2y", "kind": "movie"}, 400,
                               "kind must be one of structure, trajectory, orbital, poses")
        fetch.assert_not_called()
        self.assertEqual(self.requests, [])

    def assertRefused(self, request: dict, status: int, message: str):
        self.assertEqual(self.post(request), (status, {"error": message}))
        self.assertEqual(self.names(), ["membrane"])
        self.assertIsNone(self.events.get(timeout=0.05))

    def test_no_such_entry(self):
        self.assertRefused({"code": "4g73"}, 404, "4G73: no such entry in the PDB")
        self.assertEqual(self.requests, ["/4G73.cif"])

    def test_a_pdb_that_cannot_be_reached(self):
        with mock.patch.dict(os.environ, {"VITRALL_PDB_URL": f"http://127.0.0.1:{free_port()}"}):
            self.assertRefused({"code": "1l2y"}, 502,
                               f"1L2Y: the PDB could not be reached ({os.strerror(errno.ECONNREFUSED)})")

    def test_not_a_code(self):
        self.assertRefused({"code": "4g7"}, 400, "4G7: not a PDB code")
        both = 'give a JSON object {"code": a PDB code} or {"paths": [...]}'
        self.assertRefused({"code": 4073}, 400, both)
        self.assertRefused({"code": "1l2y", "paths": [str(FIXTURE)]}, 400, both)
        self.assertEqual(self.requests, [])


if __name__ == "__main__":
    unittest.main()
