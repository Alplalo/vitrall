"""The local server the view talks to."""
import json
import os
import socket
import struct
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_parm7, write_trajectory
from vitrall import formats, scene, trajectory
from vitrall.readers import poses
from vitrall.server import Inbox, Library, start


def scene_names(header: dict, arrays: dict) -> tuple[list, list, list, list]:
    """A decoded scene's names: per atom, then per residue its name, number and chain."""
    tables = header["names"]
    return ([tables["atoms"][k] for k in arrays["atom_names"]],
            [tables["residues"][k] for k in arrays["residue_names"]],
            arrays["residue_numbers"].tolist(),
            [tables["chains"][k] for k in arrays["residue_chains"]])


def structure_names(s) -> tuple[list, list, list, list]:
    return s.names.tolist(), s.residue_names.tolist(), s.residue_numbers.tolist(), s.chains.tolist()


class ServerTest(unittest.TestCase):
    def setUp(self):
        root = Path(tempfile.mkdtemp())
        self.web = root / "web"
        (self.web / "static").mkdir(parents=True)
        (self.web / "dist").mkdir()
        (self.web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (self.web / "dist" / "app.js").write_text("export {};")
        (root / "secret.txt").write_text("not served")
        self.results = root / "results"
        self.built = 0

        def build():
            self.built += 1
            return b"VTRL..."

        library = Library()
        library.add("membrane", "structure", build)
        library.add("benzene", "orbital", lambda: b'{"orbitals": []}')
        self.inbox = Inbox(self.results)
        self.server = start(self.web, library, self.inbox)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.assertTrue(os.name == "nt" or 32768 <= self.server.server_address[1] < 49152, self.base)  # no port asked for

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path):
        with urllib.request.urlopen(self.base + path) as r:
            return r.status, r.headers["Content-Type"], r.read()

    def post(self, path, body: bytes):
        request = urllib.request.Request(self.base + path, data=body, method="POST")
        try:
            with urllib.request.urlopen(request) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def status(self, path):
        try:
            return self.get(path)[0]
        except urllib.error.HTTPError as e:
            return e.code

    def test_pages_and_scenes(self):
        self.assertIn(b"<title>t</title>", self.get("/")[2])
        self.assertTrue(self.get("/app.js")[1].startswith("text/javascript"))
        scenes = json.loads(self.get("/api/scenes")[2])
        self.assertEqual(scenes, [{"name": "membrane", "kind": "structure"}, {"name": "benzene", "kind": "orbital"}])
        self.assertEqual(self.get("/api/scene/membrane")[1:], ("application/octet-stream", b"VTRL..."))
        self.get("/api/scene/membrane")
        self.assertEqual(self.built, 1)  # built once, then cached
        self.assertEqual(self.get("/api/scene/benzene")[1], "application/json")
        self.assertEqual(self.status("/api/scene/nothing"), 404)

    def test_answers_are_sent_without_waiting_to_fill_a_packet(self):
        said = []

        def handle(handler):
            said.append(handler.connection.getsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY))

        with mock.patch.object(self.server.RequestHandlerClass, "handle", handle):
            with socket.create_connection(self.server.server_address, timeout=5) as connection:
                self.assertEqual(connection.recv(1), b"")  # handled, and closed
        self.assertNotIn(0, said)
        self.assertEqual(len(said), 1)

    def test_a_request_let_go_is_no_error(self):
        library = Library()
        library.add("heavy", "structure", lambda: bytes(64 << 20))  # more than the sockets hold: let go as it is written
        library.add("light", "structure", lambda: bytes(1 << 10))  # written whole, and let go before it is read
        server = start(self.web, library, self.inbox)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        end = server.shutdown_request
        for name in ("heavy", "light"):
            ended = threading.Event()
            with self.subTest(name), mock.patch.object(server, "handle_error") as error, \
                    mock.patch.object(server, "shutdown_request", lambda request: (end(request), ended.set())):
                with socket.create_connection(server.server_address, timeout=5) as connection:
                    connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))  # closed: a reset
                    connection.sendall(f"GET /api/scene/{name} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
                    self.assertEqual(connection.recv(9), b"HTTP/1.1 ")
                    late = time.monotonic() + 5
                    while name == "light" and not server.presence.idle() and time.monotonic() < late:
                        time.sleep(0.01)  # until the server waits for the next request
                self.assertTrue(ended.wait(10))
                error.assert_not_called()  # it would print a traceback

    def test_scenes_shown_beside_the_first(self):
        library = Library()
        for name, kind in (("cage", "structure"), ("out", "poses"), ("tryp", "structure"), ("water", "orbital")):
            library.add(name, kind, lambda: b"")
        server = start(self.web, library, self.inbox, beside=frozenset({"out", "tryp"}))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{server.server_address[1]}"
        scenes = [{"name": "cage", "kind": "structure"}, {"name": "out", "kind": "poses", "beside": True},
                  {"name": "tryp", "kind": "structure", "beside": True}, {"name": "water", "kind": "orbital"}]
        for _ in range(2):  # a page reloaded reads the same
            self.assertEqual(json.loads(self.get("/api/scenes")[2]), scenes)
        self.assertEqual(library.names()[1], {"name": "out", "kind": "poses"})

    def test_only_web_files_are_served(self):
        for path in ("/../secret.txt", "/static/../../secret.txt", "/%2e%2e/secret.txt", "/nothing.js"):
            self.assertEqual(self.status(path), 404, path)

    def test_reports_and_images(self):
        self.assertEqual(self.post("/api/report/run1", b'{"ok": true}')[0], 200)
        self.assertTrue(self.inbox.wait("run1", 1.0))
        self.assertEqual(json.loads((self.results / "run1.json").read_text()), {"ok": True})
        self.assertEqual(self.post("/api/image/fig", b"\x89PNG")[0], 200)
        self.assertEqual((self.results / "fig.png").read_bytes(), b"\x89PNG")
        self.assertEqual(self.post("/api/report/run2", b"not json")[0], 400)
        self.assertEqual(self.post("/api/report/..%2fescape", b"{}")[0], 400)
        self.assertEqual(self.post("/api/upload/x", b"{}")[0], 404)
        self.assertFalse(self.inbox.wait("never", 0.05))

    def test_inbox_listener(self):
        heard = []

        def listener(name, report):
            heard.append((name, report, (self.results / f"{name}.json").is_file()))

        self.assertIsNone(self.inbox.listener)  # none unless given
        self.assertEqual(self.post("/api/report/quiet", b'{"a": 1}')[0], 200)
        self.inbox.listener = listener
        self.assertEqual(self.post("/api/report/view", b'{"webgpu": true, "adapter": null}')[0], 200)
        self.assertEqual(self.post("/api/report/run1", b'[1, 2]')[0], 200)
        self.assertEqual(self.post("/api/image/fig", b"\x89PNG")[0], 200)
        self.assertEqual(self.post("/api/report/bad", b"not json")[0], 400)
        # Each .json report, parsed, once it is stored; not images nor refused reports.
        self.assertEqual(heard, [("view", {"webgpu": True, "adapter": None}, True), ("run1", [1, 2], True)])
        self.assertTrue(self.inbox.wait("view", 1.0))

        inbox = Inbox(self.results / "other", lambda name, report: heard.append((name, report)))
        inbox.put("direct", ".json", b'{"x": null}')
        inbox.put("picture", ".png", b"\x89PNG")
        self.assertEqual(heard[-1], ("direct", {"x": None}))
        self.assertEqual(len(heard), 3)

    def test_the_results_folder_is_made_by_the_first_file_written(self):
        folder = self.results / "deep" / "er"
        inbox = Inbox(folder)
        self.assertFalse(self.results.exists())  # neither this inbox nor the server's has written anything
        self.assertEqual(inbox.names(".vitrall"), [])
        self.assertIsNone(inbox.read("s1", ".vitrall"))
        self.assertEqual(json.loads(self.get("/api/sessions")[2]), [])
        self.assertFalse(self.results.exists())
        self.assertEqual(inbox.put("s1", ".vitrall", b"open x\n"), folder / "s1.vitrall")
        self.assertEqual(inbox.names(".vitrall"), ["s1"])
        self.assertEqual([p.name for p in folder.iterdir()], ["s1.vitrall"])

    def test_reports_not_saved(self):
        heard = []
        inbox = Inbox(self.results / "view", lambda name, report: heard.append((name, report)), frozenset({"view"}))
        server = start(self.web, Library(), inbox)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{server.server_address[1]}"
        self.assertEqual(self.post("/api/report/view", b'{"webgpu": true}'), (200, {"saved": None}))
        self.assertTrue(inbox.wait("view", 1.0))
        self.assertEqual(heard, [("view", {"webgpu": True})])
        self.assertFalse(self.results.exists())
        self.assertEqual(self.post("/api/report/view", b"not json")[0], 400)
        # Only that name's report: its figure and the other reports are saved.
        for route, name in (("image", "view.png"), ("report", "run1.json")):
            body = b"\x89PNG" if route == "image" else b"{}"
            self.assertEqual(self.post(f"/api/{route}/{name.split('.')[0]}", body),
                             (200, {"saved": str(self.results / "view" / name)}))
        self.assertEqual(sorted(p.name for p in (self.results / "view").iterdir()), ["run1.json", "view.png"])
        self.assertEqual(heard[1:], [("run1", {})])

    def test_simultaneous_reports(self):
        # Two views opened together post the same report: each is stored and heard, none fails.
        heard = []
        lock = threading.Lock()

        def listener(name, report):
            with lock:
                heard.append(report["k"])

        inbox = Inbox(self.results / "together", listener)
        errors = []

        def put(k):
            try:
                for _ in range(20):
                    inbox.put("view", ".json", json.dumps({"k": k}).encode())
            except Exception as e:  # noqa: BLE001 - kept for the assertion below
                errors.append(e)

        threads = [threading.Thread(target=put, args=(k,)) for k in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        self.assertEqual(sorted(heard), sorted(k for k in range(8) for _ in range(20)))
        self.assertIn(json.loads((self.results / "together" / "view.json").read_text())["k"], range(8))
        self.assertEqual([p.name for p in (self.results / "together").iterdir()], ["view.json"])

    def test_two_inboxes_in_one_folder(self):
        # Two windows opened in the same folder save their first figure under the same name: both are written before
        # either is renamed, and each publishes its own.
        folder = self.results / "shared"
        both_written = threading.Barrier(2)
        real_replace = Path.replace
        published, errors = {}, []

        def replace(path, target):
            both_written.wait(timeout=10)
            published[threading.current_thread().name] = path.read_bytes()
            return real_replace(path, target)

        def put():
            try:
                Inbox(folder).put("figure", ".png", threading.current_thread().name.encode())
            except Exception as e:  # noqa: BLE001 - kept for the assertion below
                errors.append(e)

        threads = [threading.Thread(target=put, name=name) for name in ("one", "two")]
        with mock.patch.object(Path, "replace", replace):
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(errors, [])
        self.assertEqual(published, {"one": b"one", "two": b"two"})
        self.assertIn((folder / "figure.png").read_bytes(), (b"one", b"two"))
        self.assertEqual([p.name for p in folder.iterdir()], ["figure.png"])

    def test_a_failed_put_leaves_the_file_before_it(self):
        self.inbox.put("figure", ".png", b"before")
        with mock.patch.object(Path, "replace", side_effect=OSError(28, "No space left on device")), \
                self.assertRaises(OSError):
            self.inbox.put("figure", ".png", b"after")
        self.assertEqual((self.results / "figure.png").read_bytes(), b"before")
        self.assertEqual([p.name for p in self.results.iterdir()], ["figure.png"])

    def test_sessions(self):
        # None saved yet: an empty list, and a 404 naming the session.
        self.assertEqual(json.loads(self.get("/api/sessions")[2]), [])
        try:
            self.get("/api/session/s1")
            self.fail("no session should be found")
        except urllib.error.HTTPError as e:
            self.assertEqual((e.code, json.loads(e.read())), (404, {"error": "no session 's1'"}))
        # Saved as NAME.vitrall where the figures go, and read back as text.
        text = "# trypsin\nopen trypsin\nselect resn BEN\n".encode()
        status, answer = self.post("/api/session/s1", text)
        self.assertEqual((status, answer), (200, {"saved": str(self.results / "s1.vitrall")}))
        self.assertEqual((self.results / "s1.vitrall").read_bytes(), text)
        self.assertEqual(self.get("/api/session/s1")[1:], ("text/plain; charset=utf-8", text))
        self.assertEqual(self.post("/api/session/s1", b"open membrane\n")[0], 200)  # saved again, replaced
        self.assertEqual(self.get("/api/session/s1")[2], b"open membrane\n")
        self.assertEqual(self.post("/api/session/a-2_b", "label · é\n".encode())[0], 200)
        self.post("/api/image/fig", b"\x89PNG")  # a figure is no session
        self.assertEqual(json.loads(self.get("/api/sessions")[2]), ["a-2_b", "s1"])
        # A name is letters, digits, - and _ (png's rule); a body that is not UTF-8 text is refused.
        for name in ("a.b", "..%2fescape", "", "x" * 65, "a%20b"):
            self.assertEqual(self.post(f"/api/session/{name}", b"open membrane\n"), (400, {"error": "invalid name"}))
            self.assertEqual(self.status(f"/api/session/{name}"), 400, name)
        self.assertEqual(self.post("/api/session/bad", b"\xff\xfe"), (400, {"error": "not UTF-8 text"}))
        self.assertFalse((self.results / "bad.vitrall").exists())

    def test_interrupted_overwrite_is_refused(self):
        # A session saved, then an overwrite that declares more bytes than it sends before the client stops:
        # refused as an incomplete body, and the session saved before survives unchanged.
        text = b"open membrane\nselect resn BEN\n"
        self.assertEqual(self.post("/api/session/s1", text)[0], 200)
        port = self.server.server_address[1]
        with socket.create_connection(("127.0.0.1", port), timeout=5) as connection:
            connection.sendall(b"POST /api/session/s1 HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                               b"Content-Type: text/plain\r\nContent-Length: 100\r\n\r\nopen trun")
            connection.shutdown(socket.SHUT_WR)  # the client stops sending: the body ends short
            reply = b""
            while chunk := connection.recv(65536):
                reply += chunk
        head, _, body = reply.partition(b"\r\n\r\n")
        self.assertTrue(head.startswith(b"HTTP/1.1 400 "), head)
        self.assertEqual(json.loads(body), {"error": "incomplete body"})
        self.assertEqual((self.results / "s1.vitrall").read_bytes(), text)
        self.assertEqual(self.get("/api/session/s1")[2], text)


class TrajectoryServerTest(unittest.TestCase):
    """A trajectory scene and its frames, from a topology and trajectory written here."""

    FRAMES = 5

    def setUp(self):
        root = Path(tempfile.mkdtemp())
        web = root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        parm, path = root / "t.parm7", root / "md.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        self.frames = np.stack([XYZ + [k * 0.5, 0.0, 0.0] for k in range(self.FRAMES)]).astype(np.float32)
        self.box = [40.0, 41.0, 42.0, 90.0, 90.0, 90.0]
        write_trajectory(path, self.frames, times=[k * 2.0 for k in range(self.FRAMES)], box=[self.box] * self.FRAMES)
        self.opened = 0
        self.reads = []  # (start, count) of every block() call

        def opener():
            self.opened += 1
            structure, t = trajectory.open_trajectory(parm, path)
            read = t.block
            t.block = lambda start, count: self.reads.append((start, count)) or read(start, count)
            return structure, t

        # The same trajectory with no record written yet (as before a first snapshot).
        empty = root / "empty.nc"
        data = bytearray(path.read_bytes())
        data[4:8] = (0).to_bytes(4, "big")
        empty.write_bytes(bytes(data))

        library = Library()
        library.add("still", "structure", lambda: b"VTRL...")
        library.add_trajectory("md", opener)
        library.add_trajectory("empty", lambda: trajectory.open_trajectory(parm, empty))
        self.server = start(web, library, Inbox(root / "results"))
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_listed_with_frame_zero_and_times(self):
        self.assertEqual(json.loads(self.get("/api/scenes")[2]),
                         [{"name": "still", "kind": "structure"}, {"name": "md", "kind": "trajectory"},
                          {"name": "empty", "kind": "trajectory"}])
        status, headers, body = self.get("/api/scene/md")
        self.assertEqual((status, headers["Content-Type"]), (200, "application/octet-stream"))
        header, arrays = scene.decode(body)
        self.assertEqual(header["trajectory"], {"frames": self.FRAMES, "time": 0.0})
        self.assertEqual(header["box"], self.box)
        np.testing.assert_array_equal(arrays["positions"], self.frames[0])
        self.assertEqual(scene_names(header, arrays), ([a[0] for a in ATOMS], [r[0] for r in RESIDUES],
                                                       [1, 2, 3], ["", "", ""]))
        self.assertEqual(self.get("/api/scene/still")[2], b"VTRL...")

    def test_frames(self):
        n = len(ATOMS)
        self.assertEqual(self.get("/api/frames/md?start=2&count=1")[0], 200)
        self.assertEqual(self.reads, [(2, 1)])  # only the requested frames: no scene of frame 0 is built
        for start, count, expected in ((0, 1, 1), (1, 3, 3), (3, 64, 2), (4, 1, 1), (0, 5, 5)):
            status, headers, body = self.get(f"/api/frames/md?start={start}&count={count}")
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], "application/octet-stream")
            self.assertEqual(headers["X-Vitrall-Frames"], str(expected))
            got = np.frombuffer(body, dtype="<f4")
            self.assertEqual(got.size, expected * n * 3)
            np.testing.assert_array_equal(got.reshape(expected, n, 3), self.frames[start:start + expected])
            self.assertEqual(self.get(f"/api/frames/md?start={start}&count={count}&atoms=all")[2], body)
            _, said, dry = self.get(f"/api/frames/md?start={start}&count={count}&atoms=dry")  # without the first residue
            self.assertEqual(dry, self.frames[start:start + expected, 3:].astype("<f4").tobytes())
            for header in ("X-Vitrall-Frames", "X-Vitrall-Times", "X-Vitrall-Cells"):
                self.assertEqual(said[header], headers[header])
        self.get("/api/scene/md")
        self.assertEqual(self.opened, 1)  # the topology is read once, then reused

    def test_bad_requests(self):
        for query in ("start=-1&count=1", "start=0&count=0", "start=0&count=65", "start=abc&count=1",
                      "start=5&count=1", "count=1", "start=0", "", "start=1.0&count=1", "start=0&count=+1",
                      "start=0&start=1&count=1", "start=0&count=1%0A", "start=0%0A&count=1",
                      "start=0&count=%EF%BC%91", "start=" + "9" * 40 + "&count=1", "start=0&count=" + "1" * 40,
                      *(f"start=0&count=1&atoms={wrong}" for wrong in ("wet", "", "DRY", "dry&atoms=dry"))):
            status, headers, body = self.get(f"/api/frames/md?{query}")
            self.assertEqual(status, 400, query)
            self.assertEqual(headers["Content-Type"], "application/json")
            self.assertIn("error", json.loads(body))
        status, headers, _ = self.get("/api/frames/md?start=" + "0" * 30 + "&count=" + "0" * 30 + "2")
        self.assertEqual((status, headers["X-Vitrall-Frames"]), (200, "2"))  # leading zeroes are still decimal
        status, headers, body = self.get("/api/frames/empty?start=0&count=1")  # no frame to start from
        self.assertEqual((status, headers["Content-Type"]), (400, "application/json"))
        self.assertIn("error", json.loads(body))
        for name in ("nothing", "still"):
            self.assertEqual(self.get(f"/api/frames/{name}?start=0&count=1")[0], 404, name)


class TimesServerTest(unittest.TestCase):
    """X-Vitrall-Times in the answers of GET /api/frames/NAME, of a file with times and of one without."""

    def test_the_times_of_the_frames_of_each_answer(self):
        root = Path(tempfile.mkdtemp())
        parm, timed, bare = root / "t.parm7", root / "timed.nc", root / "bare.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        frames = np.stack([XYZ] * 4).astype(np.float32)
        write_trajectory(timed, frames, times=[0.1, 2.0, 1234.7, 5e7])  # as float32: few are short in decimals
        write_trajectory(bare, frames)
        library = Library()
        library.add_trajectory("timed", lambda: trajectory.open_trajectory(parm, timed))
        library.add_trajectory("bare", lambda: trajectory.open_trajectory(parm, bare))
        server = start(root / "web", library, Inbox(root / "results"))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_address[1]}"
        times = ["0.10000000149011612","2.0", "1234.699951171875", "50000000.0"]
        for start_at, count in ((0, 1), (0, 4), (1, 2), (2, 64)):
            for name, want in (("timed", ",".join(times[start_at:start_at + count])), ("bare", None)):
                url = f"{base}/api/frames/{name}?start={start_at}&count={count}"
                with self.subTest(url), urllib.request.urlopen(url) as r:
                    self.assertEqual(r.headers["X-Vitrall-Times"], want)
                    self.assertEqual(r.headers["X-Vitrall-Frames"], str(min(count, 4 - start_at)))


class BoxesServerTest(unittest.TestCase):
    """X-Vitrall-Cells in the answers of GET /api/frames/NAME, of a file with a cell and of one without."""

    FRAMES = 4

    def setUp(self):
        root = Path(tempfile.mkdtemp())
        web = root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        parm, boxed, bare = root / "t.parm7", root / "boxed.nc", root / "bare.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        frames = np.stack([XYZ + [k * 0.5, 0.0, 0.0] for k in range(self.FRAMES)]).astype(np.float32)
        # The cell breathes from frame to frame, and is triclinic; some of its numbers are long in decimals.
        self.boxes = [[40.0 + k / 3, 41.0 - k * 0.5, 42.25, 90.0, 109.4712206, 90.0 + k] for k in range(self.FRAMES)]
        write_trajectory(boxed, frames, box=self.boxes)
        write_trajectory(bare, frames)
        library = Library()
        library.add("still", "structure", lambda: b"VTRL...")
        library.add_trajectory("boxed", lambda: trajectory.open_trajectory(parm, boxed))
        library.add_trajectory("bare", lambda: trajectory.open_trajectory(parm, bare))
        self.server = start(web, library, Inbox(root / "results"))
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_each_frames_cell(self):
        for start_at, count in ((0, 1), (0, 4), (1, 2), (3, 1), (2, 64)):
            with self.subTest(start=start_at, count=count):
                status, headers, body = self.get(f"/api/frames/boxed?start={start_at}&count={count}")
                some = self.boxes[start_at:start_at + count]
                self.assertEqual((status, headers["X-Vitrall-Frames"]), (200, str(len(some))))
                self.assertEqual(headers["X-Vitrall-Cells"], ",".join(repr(v) for cell in some for v in cell))
                self.assertEqual(len(body), len(some) * len(ATOMS) * 12)

    def test_no_cell(self):
        status, headers, _ = self.get("/api/frames/bare?start=0&count=4")
        self.assertEqual((status, headers["X-Vitrall-Frames"], headers["X-Vitrall-Cells"]), (200, "4", None))

    def test_the_cells_of_a_whole_run_are_not_served(self):
        for name in ("boxed", "bare", "nothing", "still"):
            status, headers, body = self.get(f"/api/boxes/{name}")
            self.assertEqual((status, headers["Content-Type"]), (404, "application/json"), name)
            self.assertEqual(json.loads(body), {"error": "not found"})


POSES =Path(__file__).parent / "data" / "poses"  # benzamidine docked into trypsin (3PTB) by Vina

# Two molecules: a water with a score and a field, and a hydrogen molecule with neither.
SDF = """water
  test

  3  2  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.1173 O   0  0  0  0  0  0  0  0  0  0  0  0
    0.0000    0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0
    0.0000   -0.7572   -0.4692 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0
  1  3  1  0
M  END
> <minimizedAffinity>
-7.25

> <source>
written by the test

$$$$

  test

  2  1  0  0  0  0  0  0  0  0999 V2000
    1.0000    2.0000    3.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    1.0000    2.0000    3.7400 H   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0
M  END
$$$$
"""


class PosesServerTest(unittest.TestCase):
    """Docking poses: the real Vina run over its receptor, and an SDF written here without one."""

    def setUp(self):
        root = Path(tempfile.mkdtemp())
        web = root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        self.sdf = root / "two.sdf"
        self.sdf.write_text(SDF)
        self.calls = {"dock": 0, "lib": 0, "receptor": 0}

        def counted(key, function, *args):
            def call():
                self.calls[key] += 1
                return function(*args)
            return call

        library = Library()
        library.add("still", "structure", lambda: b"VTRL...")
        library.add_poses("dock", counted("dock", poses.read_poses, POSES / "benzamidine_vina_out.pdbqt"),
                          counted("receptor", formats.load, POSES / "3PTB_receptor.pdbqt"))
        library.add_poses("lib", counted("lib", poses.read_poses, self.sdf))
        self.root, self.web = root, web
        self.server = start(web, library, Inbox(root / "results"))
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def get(self, path, base=None):
        try:
            with urllib.request.urlopen((base or self.base) + path) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_listed_and_read_only_when_needed(self):
        self.assertEqual(json.loads(self.get("/api/scenes")[2]),
                         [{"name": "still", "kind": "structure"}, {"name": "dock", "kind": "poses"},
                          {"name": "lib", "kind": "poses"}])
        self.assertEqual(self.calls, {"dock": 0, "lib": 0, "receptor": 0})

    def test_scene_is_the_receptor_or_the_first_pose(self):
        receptor = formats.load(POSES / "3PTB_receptor.pdbqt")
        status, headers, body = self.get("/api/scene/dock")
        self.assertEqual((status, headers["Content-Type"]), (200, "application/octet-stream"))
        header, arrays = scene.decode(body)
        self.assertEqual(header["poses"], {"count": 9, "receptor": True})
        self.assertEqual(header["atoms"], receptor.atom_count)
        np.testing.assert_array_equal(arrays["positions"], receptor.positions.astype(np.float32))
        np.testing.assert_array_equal(arrays["bonds"], receptor.bonds)
        self.assertEqual(scene_names(header, arrays), structure_names(receptor))

        status, headers, body = self.get("/api/scene/lib")
        self.assertEqual((status, headers["Content-Type"]), (200, "application/octet-stream"))
        header, arrays = scene.decode(body)
        self.assertEqual(header["poses"], {"count": 2, "receptor": False})
        self.assertEqual((header["title"], header["atoms"], header["bonds"]), ("water", 3, 2))
        np.testing.assert_array_equal(arrays["elements"], [8, 1, 1])
        self.assertEqual(scene_names(header, arrays), structure_names(poses.read_poses(self.sdf)[0].structure))

        for _ in range(2):
            self.get("/api/scene/dock")
            self.get("/api/poses/dock")
            self.get("/api/pose/dock/3")
            self.get("/api/scene/lib")
        self.assertEqual(self.calls, {"dock": 1, "lib": 1, "receptor": 1})  # each file read once, then kept

    def test_pose_list(self):
        status, headers, body = self.get("/api/poses/lib")
        self.assertEqual((status, headers["Content-Type"]), (200, "application/json"))
        self.assertEqual(json.loads(body), {"name": "lib", "count": 2, "receptor": False, "poses": [
            {"index": 0, "title": "water", "score": -7.25, "atoms": 3,
             "properties": {"minimizedAffinity": "-7.25", "source": "written by the test"}},
            {"index": 1, "title": "two 2", "score": None, "atoms": 2, "properties": {}}]})

        expected = poses.read_poses(POSES / "benzamidine_vina_out.pdbqt")
        listing = json.loads(self.get("/api/poses/dock")[2])
        self.assertEqual((listing["name"], listing["count"], listing["receptor"]), ("dock", 9, True))
        self.assertEqual(listing["poses"], [{"index": k, "title": p.title, "score": p.score,
                                             "atoms": p.structure.atom_count, "properties": p.properties}
                                            for k, p in enumerate(expected)])
        self.assertEqual(listing["poses"][0]["score"], -6.1)
        self.assertEqual(self.calls["receptor"], 0)  # the list does not need the receptor

    def test_each_pose(self):
        expected = poses.read_poses(POSES / "benzamidine_vina_out.pdbqt")
        for k, pose in enumerate(expected):
            status, headers, body = self.get(f"/api/pose/dock/{k}")
            self.assertEqual((status, headers["Content-Type"]), (200, "application/octet-stream"))
            header, arrays = scene.decode(body)
            self.assertEqual(header["pose"], {"index": k, "title": pose.title, "score": pose.score,
                                              "properties": pose.properties})
            self.assertNotIn("poses", header)
            np.testing.assert_array_equal(arrays["positions"], pose.structure.positions.astype(np.float32))
            np.testing.assert_array_equal(arrays["elements"], pose.structure.elements)
            np.testing.assert_array_equal(arrays["bonds"], pose.structure.bonds)
            self.assertEqual(scene_names(header, arrays), structure_names(pose.structure))
        header, arrays = scene.decode(self.get("/api/pose/lib/1")[2])
        self.assertEqual(header["pose"], {"index": 1, "title": "two 2", "score": None, "properties": {}})
        np.testing.assert_array_equal(arrays["positions"], np.float32([[1.0, 2.0, 3.0], [1.0, 2.0, 3.74]]))
        self.assertEqual(self.get("/api/pose/dock/" + "0" * 30 + "8")[0], 200)  # leading zeroes are still decimal

    def test_bad_requests(self):
        for path in ("/api/pose/dock/9", "/api/pose/lib/2", "/api/pose/dock/-1", "/api/pose/dock/x",
                     "/api/pose/dock/", "/api/pose/dock", "/api/pose/dock/1.0", "/api/pose/dock/+1",
                     "/api/pose/dock/%EF%BC%91", "/api/pose/dock/1%0A", "/api/pose/dock/1/0",
                     "/api/pose/dock/" + "9" * 40):
            status, headers, body = self.get(path)
            self.assertEqual((status, headers["Content-Type"]), (400, "application/json"), path)
            self.assertIn("error", json.loads(body))
        for path in ("/api/pose/nothing/0", "/api/pose/still/0", "/api/poses/nothing", "/api/poses/still",
                     "/api/poses/", "/api/pose/"):
            status, headers, body = self.get(path)
            self.assertEqual((status, headers["Content-Type"]), (404, "application/json"), path)
            self.assertIn("error", json.loads(body))
        self.assertEqual(self.get("/api/scene/still")[2], b"VTRL...")

    def test_malformed_index_reads_nothing(self):
        for path in ("/api/pose/lib/x", "/api/pose/lib/-1", "/api/pose/lib/", "/api/pose/dock/1.0"):
            self.assertEqual(self.get(path)[0], 400, path)
        self.assertEqual(self.calls, {"dock": 0, "lib": 0, "receptor": 0})  # refused before the file is read
        self.assertEqual(self.get("/api/pose/lib/2")[0], 400)  # out of range needs the count, so it reads
        self.assertEqual(self.calls, {"dock": 0, "lib": 1, "receptor": 0})

    def test_non_finite_scores_are_null(self):
        def strict(text):
            def refuse(constant):
                raise ValueError(f"not strict JSON: {constant}")
            return json.loads(text, parse_constant=refuse)

        for value in ("NaN", "inf", "-Infinity"):
            path = self.root / f"odd-{value}.sdf"
            path.write_text(SDF.replace("-7.25", value))
            library = Library()
            library.add_poses("odd", lambda path=path: poses.read_poses(path))
            server = start(self.web, library, Inbox(self.root / "odd-results"))
            try:
                base = f"http://127.0.0.1:{server.server_address[1]}"
                status, _, body = self.get("/api/poses/odd", base)
                self.assertEqual(status, 200, value)
                listing = strict(body)
                self.assertEqual([p["score"] for p in listing["poses"]], [None, None], value)
                self.assertEqual(listing["poses"][0]["properties"],
                                 {"minimizedAffinity": value, "source": "written by the test"})  # kept as written
                status, _, body = self.get("/api/pose/odd/0", base)
                self.assertEqual(status, 200, value)
                header = scene.decode(body)[0]
                self.assertIsNone(header["pose"]["score"], value)
                self.assertEqual(header["pose"]["properties"]["minimizedAffinity"], value)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
