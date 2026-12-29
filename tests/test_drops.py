"""POST /api/drop: files sent to the server as a browser sends those dropped on its window, over HTTP, with TMPDIR set
to a folder of each test."""
import errno
import http.client
import io
import json
import os
import shutil
import socket
import stat
import tempfile
import threading
import unittest
import urllib.parse
from pathlib import Path, PureWindowsPath
from unittest import mock

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_netcdf, write_parm7, write_rst7, write_trajectory
from test_gbw import of_molden
from vitrall import drops, scene, server
from vitrall.drops import Body, Drops, drop_files, file_name
from vitrall.events import Events
from vitrall.server import Inbox, Library, start

DATA = Path(__file__).parent / "data"
PDB = DATA / "pdb"
POSES = DATA / "poses"
TOKEN = "drops-token_0123456789abcdef"
CAGE = (PDB / "1L2Y.pdb").read_bytes()
BAD_QUERY = "give name and size for each of 1 to 16 files"
TOPOLOGIES = "drop one topology at a time, with its restarts or trajectories"
NO_DROPS = "this vitrall takes no dropped files"


def query(*files: tuple[str, int]) -> str:
    """The query that announces files of those names and sizes."""
    return urllib.parse.urlencode([pair for name, size in files for pair in (("name", name), ("size", size))])


class DropCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.tmp = self.root / "tmp"
        self.files = self.root / "files"
        for each in (self.tmp, self.files):
            each.mkdir()
        # tempfile keeps the folder it found first: it looks again, and what it knew comes back after the test.
        for patch in (mock.patch.dict(os.environ, {"TMPDIR": str(self.tmp)}),
                      mock.patch.object(tempfile, "tempdir", None)):
            patch.start()
            self.addCleanup(patch.stop)
        self.web = self.root / "web"
        (self.web / "static").mkdir(parents=True)
        (self.web / "dist").mkdir()
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.drops = Drops()
        self.addCleanup(self.drops.close)
        self.served = self.serve(self.drops)

    def serve(self, kept: Drops | None):
        served = start(self.web, self.library, Inbox(self.root / "results"), token=TOKEN, drops=kept)
        self.addCleanup(served.server_close)
        self.addCleanup(served.shutdown)
        return served

    def connect(self, served=None) -> http.client.HTTPConnection:
        connection = http.client.HTTPConnection("127.0.0.1", (served or self.served).server_address[1], timeout=30)
        self.addCleanup(connection.close)
        return connection

    def ask(self, method: str, path: str, body: bytes | None = None, connection=None) -> tuple[int, bytes]:
        connection = connection or self.connect()
        connection.request(method, path, body=body, headers={"X-Vitrall-Token": TOKEN})
        response = connection.getresponse()
        return response.status, response.read()

    def post(self, text: str, body: bytes, connection=None) -> tuple[int, dict]:
        """POST /api/drop with that query and body."""
        status, answer = self.ask("POST", f"/api/drop?{text}", body, connection)
        return status, json.loads(answer)

    def drop(self, *files: tuple[str, bytes], connection=None) -> tuple[int, dict]:
        return self.post(query(*((name, len(data)) for name, data in files)), b"".join(data for _, data in files),
                         connection)

    def assertDropped(self, answer: tuple[int, dict], *entries: tuple[str, str]):
        self.assertEqual(answer, (200, {"entries": [{"name": name, "kind": kind} for name, kind in entries]}))

    def assertRefused(self, answer: tuple[int, dict], error: str, status: int = 400):
        self.assertEqual(answer, (status, {"error": error}))

    def scenes(self) -> list[tuple[str, str]]:
        """The entries listed, but for the one every test starts with."""
        status, body = self.ask("GET", "/api/scenes")
        self.assertEqual(status, 200)
        listed = [(entry["name"], entry["kind"]) for entry in json.loads(body)]
        self.assertEqual(listed[0], ("membrane", "structure"))
        return listed[1:]

    def scene(self, name: str) -> bytes:
        status, body = self.ask("GET", f"/api/scene/{name}")
        self.assertEqual(status, 200)
        return body

    def atoms(self, name: str) -> int:
        return scene.decode(self.scene(name))[0]["atoms"]

    def on_disk(self) -> list[str]:
        """The names of the files in the test's TMPDIR."""
        return sorted(path.name for path in self.tmp.rglob("*") if path.is_file())

    def drop_folders(self) -> list[Path]:
        return list(self.tmp.glob("vitrall-drop-*/*"))

    def raw(self, text: str, length: int, sent: bytes, served=None, headers=None) -> socket.socket:
        """A connection on which a drop that announces length bytes has sent only those."""
        connection = socket.create_connection(("127.0.0.1", (served or self.served).server_address[1]), timeout=30)
        self.addCleanup(connection.close)
        headers = {"X-Vitrall-Token": TOKEN} if headers is None else headers
        lines = [f"POST /api/drop?{text} HTTP/1.1", "Host: localhost", f"Content-Length: {length}",
                 *(f"{name}: {value}" for name, value in headers.items()), "", ""]
        connection.sendall("\r\n".join(lines).encode() + sent)
        return connection

    def reply(self, connection: socket.socket) -> tuple[int, dict]:
        """What the server answers before it closes the connection."""
        said = b""
        while chunk := connection.recv(65536):
            said += chunk
        head, _, body = said.partition(b"\r\n\r\n")
        return int(head.split()[1]), json.loads(body)

    def amber(self) -> tuple[bytes, bytes, bytes, np.ndarray]:
        """A topology, its restart and a three-frame trajectory, and those frames."""
        write_parm7(self.files / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        write_rst7(self.files / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        frames = np.stack([XYZ + [k, 0.0, 0.0] for k in range(3)]).astype(np.float32)
        write_trajectory(self.files / "md.nc", frames, times=[1.0, 2.0, 3.0])
        return (*((self.files / name).read_bytes() for name in ("t.parm7", "t.rst7", "md.nc")), frames)


class DropTest(DropCase):
    """What a drop adds."""

    def test_a_structure_is_the_one_opened_by_its_path(self):
        self.assertDropped(self.drop(("1L2Y.pdb", CAGE)), ("1L2Y", "structure"))
        status, _ = self.ask("POST", "/api/library", json.dumps({"paths": [str(PDB / "1L2Y.pdb")]}).encode())
        self.assertEqual(status, 200)
        self.assertEqual(self.scenes(), [("1L2Y", "structure"), ("1L2Y_2", "structure")])
        self.assertEqual(self.scene("1L2Y"), self.scene("1L2Y_2"))
        self.assertEqual(self.on_disk(), [])
        self.assertEqual(self.drop_folders(), [])

    def test_several_files(self):
        molden = (DATA / "water_631gss_cart.molden").read_bytes()
        topology, restart, _, _ = self.amber()
        self.assertDropped(self.drop(("3PTB.cif", (PDB / "3PTB.cif").read_bytes()), ("t.rst7", restart),
                                     ("water.molden", molden), ("1L2Y.pdb", CAGE), ("t.parm7", topology)),
                           ("3PTB", "structure"), ("t", "structure"), ("water", "orbital"), ("1L2Y", "structure"))
        self.assertEqual(self.scenes(), [("3PTB", "structure"), ("t", "structure"), ("water", "orbital"),
                                         ("1L2Y", "structure")])
        self.assertEqual((self.atoms("t"), self.atoms("1L2Y")), (6, 304))
        self.assertIn("orbitals", json.loads(self.scene("water")))
        self.assertEqual(self.on_disk(), [])

    def test_a_checkpoint(self):
        data = (DATA / "water_631gd.fchk").read_bytes()
        self.assertDropped(self.drop(("w.fchk", data), ("1L2Y.pdb", CAGE), ("W2.FCH", data)),
                           ("w", "orbital"), ("1L2Y", "structure"), ("W2", "orbital"))
        shown = [json.loads(self.scene(name))["orbitals"] for name in ("w", "W2")]
        self.assertEqual([o["label"] for o in shown[0]], ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"])
        self.assertEqual(shown[0], shown[1])
        self.assertRefused(self.drop(("runs/text.fchk", b"nothing\n")), "text.fchk: not a formatted checkpoint")
        self.assertEqual(self.on_disk(), [])

    def test_a_gbw(self):
        data = of_molden("water_ccpvtz")
        self.assertDropped(self.drop(("w.gbw", data), ("1L2Y.pdb", CAGE), ("W2.GBW", data)),
                           ("w", "orbital"), ("1L2Y", "structure"), ("W2", "orbital"))
        shown = [json.loads(self.scene(name))["orbitals"] for name in ("w", "W2")]
        self.assertEqual([o["label"] for o in shown[0]], ["HOMO-2", "HOMO-1", "HOMO", "LUMO", "LUMO+1", "LUMO+2"])
        self.assertEqual(shown[0], shown[1])
        status, answer = self.drop(("runs/text.gbw", b"nothing\n"))
        self.assertEqual(status, 400)
        self.assertTrue(answer["error"].startswith("text.gbw: not a .gbw of ORCA 6"), answer)
        self.assertEqual(self.on_disk(), [])

    def test_sixteen_files(self):
        names = [f"s{k}.pdb" for k in range(16)]
        self.assertDropped(self.drop(*((name, CAGE) for name in names)),
                           *((name[:-4], "structure") for name in names))

    def test_a_trajectory_is_read_from_the_file_kept(self):
        topology, _, netcdf, frames = self.amber()
        files = ("t.parm7", topology), ("md.nc", netcdf)
        self.assertDropped(self.drop(*files), ("md", "trajectory"))
        self.assertDropped(self.drop(*reversed(files)), ("md_2", "trajectory"))
        for name in ("md", "md_2"):
            status, body = self.ask("GET", f"/api/frames/{name}?start=1&count=2")
            self.assertEqual(status, 200)
            np.testing.assert_array_equal(np.frombuffer(body, "<f4").reshape(2, 6, 3), frames[1:])
            self.assertEqual(scene.decode(self.scene(name))[0]["trajectory"], {"frames": 3, "time": 1.0})
        self.assertDropped(self.drop(("1L2Y.pdb", CAGE)), ("1L2Y", "structure"))  # leaves the folders of the others
        self.assertEqual(self.on_disk(), ["md.nc", "md.nc", "t.parm7", "t.parm7"])
        (folder,) = self.tmp.iterdir()
        self.assertTrue(folder.name.startswith("vitrall-drop-"))
        if os.name == "posix":  # Windows keeps who may read a folder elsewhere
            self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o700)
        self.drops.close()
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_a_receptor_and_its_poses(self):
        receptor = "3PTB_receptor.pdbqt", (POSES / "3PTB_receptor.pdbqt").read_bytes()
        poses = "benzamidine_vina_out.pdbqt", (POSES / "benzamidine_vina_out.pdbqt").read_bytes()
        self.assertDropped(self.drop(receptor, poses), ("benzamidine_vina_out", "poses"))
        self.assertDropped(self.drop(poses, receptor), ("benzamidine_vina_out_2", "poses"))
        self.assertDropped(self.drop(receptor), ("3PTB_receptor", "structure"))
        self.assertEqual(self.on_disk(), [])  # the poses are read from memory
        for name in ("benzamidine_vina_out", "benzamidine_vina_out_2"):
            self.assertEqual(scene.decode(self.scene(name))[0]["poses"], {"count": 9, "receptor": True})
            status, body = self.ask("GET", f"/api/pose/{name}/8")
            self.assertEqual((status, scene.decode(body)[0]["pose"]["index"]), (200, 8))

    def test_files_of_one_name(self):
        other = (PDB / "3PTB.pdb").read_bytes()
        self.assertDropped(self.drop(("a.pdb", CAGE), ("a.pdb", other)), ("a", "structure"), ("a_2", "structure"))
        self.assertDropped(self.drop(("a.pdb", CAGE)), ("a_3", "structure"))
        self.assertEqual(self.atoms("a"), 304)
        self.assertEqual(self.scene("a"), self.scene("a_3"))
        self.assertGreater(self.atoms("a_2"), 1000)

    def test_file_names(self):
        for given, name in (("1L2Y.pdb", "1L2Y.pdb"), ("a/b/c.pdb", "c.pdb"), ("C:\\runs\\c.pdb", "c.pdb"),
                            ("a\\b/c.pdb", "c.pdb"), ("a/b\\c.pdb", "c.pdb"), ("../../c.pdb", "c.pdb"),
                            ("a\x00b\x1f\x7f\n.pdb", "a_b___.pdb"), ("cafè 100%.pdb", "cafè 100%.pdb"),
                            ("", "file"), (".", "file"), ("..", "file"), ("a/", "file"), ("a/..", "file"),
                            ("...", "..."), (".pdb", ".pdb")):
            with self.subTest(given=given):
                self.assertEqual(file_name(given), name)

    def test_names_reach_neither_the_disk_nor_the_entries_as_paths(self):
        topology, _, netcdf, _ = self.amber()
        for given, kept, name in (("../../a.nc", "a.nc", "a"), ("C:\\runs\\b.nc", "b.nc", "b"),
                                  ("c\x00\n\x7f.nc", "c___.nc", "c___"), ("my run é+100%.nc", "my run é+100%.nc",
                                                                         "my_run___100_")):
            with self.subTest(given=given):
                before = self.on_disk()
                self.assertDropped(self.drop(("t.parm7", topology), (given, netcdf)), (name, "trajectory"))
                self.assertEqual(self.on_disk(), sorted([*before, kept, "t.parm7"]))
        self.assertEqual(sorted(path.name for path in self.root.iterdir()), ["files", "tmp", "web"])
        # A query may encode a space as %20 too.
        self.assertDropped(self.post(f"name=my%20cage.pdb&size={len(CAGE)}", CAGE), ("my_cage", "structure"))

    def test_the_longest_name(self):
        self.assertDropped(self.drop(("x" * 196 + ".pdb", CAGE)), ("x" * 80, "structure"))

    def test_events(self):
        stream = self.served.events.subscribe()
        self.addCleanup(stream.close)
        topology, _, netcdf, _ = self.amber()
        self.assertEqual(self.drop(("1L2Y.pdb", CAGE), ("md.nc", netcdf), ("t.parm7", topology))[0], 200)
        self.assertEqual(self.drop(("1L2Y.pdb", CAGE), ("bad.pdb", b"END\n"))[0], 400)  # says nothing
        self.assertEqual(self.ask("POST", "/api/library",
                                  json.dumps({"paths": [str(PDB / "1L2Y.pdb")], "name": "cage"}).encode())[0], 200)
        self.assertEqual([stream.get(timeout=10) for _ in range(3)],
                         [("library", {"name": "1L2Y", "kind": "structure", "add": False, "show": False}),
                          ("library", {"name": "md", "kind": "trajectory", "add": False, "show": False}),
                          ("library", {"name": "cage", "kind": "structure", "add": False})])
        self.assertIsNone(stream.get(timeout=0))

    def test_no_request_sees_part_of_a_drop(self):
        building, go_on = threading.Event(), threading.Event()
        real, calls, answers = scene.encode, [], []

        def encode(*args, **kwargs):
            calls.append(None)
            if len(calls) == 2:
                building.set()
                self.assertTrue(go_on.wait(30))
            return real(*args, **kwargs)

        with mock.patch.object(scene, "encode", encode):
            poster = threading.Thread(target=lambda: answers.append(self.drop(("a.pdb", CAGE), ("b.pdb", CAGE))))
            poster.start()
            try:
                self.assertTrue(building.wait(30))  # a is built, b is not
                self.assertEqual(self.scenes(), [])
            finally:
                go_on.set()
                poster.join(30)
        self.assertDropped(answers[0], ("a", "structure"), ("b", "structure"))
        self.assertEqual(self.scenes(), [("a", "structure"), ("b", "structure")])

    def test_two_drops_at_once(self):
        half = len(CAGE) // 2
        first = self.raw(query(("a.pdb", len(CAGE)), ("b.pdb", len(CAGE))), 2 * len(CAGE), CAGE[:half])
        self.assertDropped(self.drop(("a.pdb", CAGE), ("b.pdb", CAGE)), ("a", "structure"), ("b", "structure"))
        first.sendall(CAGE[half:] + CAGE)
        first.shutdown(socket.SHUT_WR)
        self.assertDropped(self.reply(first), ("a_2", "structure"), ("b_2", "structure"))
        answers = []
        senders = [threading.Thread(target=lambda: answers.append(self.drop(("c.pdb", CAGE), ("d.pdb", CAGE))))
                   for _ in range(4)]
        for sender in senders:
            sender.start()
        for sender in senders:
            sender.join(60)
        self.assertEqual([status for status, _ in answers], [200] * 4)
        pairs = sorted(tuple(entry["name"] for entry in answer["entries"]) for _, answer in answers)
        self.assertEqual(pairs, [("c", "d"), ("c_2", "d_2"), ("c_3", "d_3"), ("c_4", "d_4")])
        listed = [name for name, _ in self.scenes()]
        self.assertEqual(listed, ["a", "b", "a_2", "b_2", "c", "d", "c_2", "d_2", "c_3", "d_3", "c_4", "d_4"])
        self.assertEqual(self.drop_folders(), [])


class RefusalTest(DropCase):
    """What is refused, the library and the disk left as they were."""

    def setUp(self):
        super().setUp()
        self.connection = self.connect()

    def assertNothingLeft(self):
        self.assertEqual(self.scenes(), [])
        self.assertEqual(self.drop_folders(), [])
        self.assertEqual(self.on_disk(), [])

    def test_bad_queries(self):
        size = len(CAGE)
        for text in ("", "name=a.pdb", f"size={size}", f"name=a.pdb&size={size}&name=b.pdb", "name=a.pdb&size=",
                     f"name=a.pdb&size=-{size}", f"name=a.pdb&size=%2B{size}", f"name=a.pdb&size={size}.0",
                     f"name=a.pdb&size=0x{size:x}", "name=a.pdb&size=٣", f"name=a.pdb&size={size}&add=true",
                     f"name=a.pdb&size={size}&token=", query(*(("a.pdb", 1) for _ in range(17)))):
            with self.subTest(query=text):
                # On one connection: the body was read, so the next request follows it.
                text = urllib.parse.quote(text, safe="%=&+")
                self.assertRefused(self.post(text, CAGE, self.connection), BAD_QUERY)
        self.assertEqual(list(self.tmp.iterdir()), [])
        self.assertNothingLeft()

    def test_bad_files_by_their_names_and_sizes(self):
        long = "é" * 99 + ".pdb"  # 202 bytes
        for files, error in (((("a.pdb", CAGE), ("dir/empty.pdb", b"")), "empty.pdb: empty"),
                             (((long, CAGE),), "é" * 40 + "…: the name is too long"),
                             (((long, b""),), "é" * 40 + "…: empty"),
                             ((("a.parm7", b"x"), ("a.nc", b"x"), ("b.TOP", b"x")), TOPOLOGIES),
                             ((("a.parm7", b"x"), ("a.parm7", b"x")), TOPOLOGIES)):
            with self.subTest(error=error):
                self.assertRefused(self.drop(*files, connection=self.connection), error)
        for size in (len(CAGE) - 1, len(CAGE) + 1, 10 ** 30):
            with self.subTest(size=size):
                self.assertRefused(self.post(query(("a.pdb", size)), CAGE, self.connection),
                                   "the sizes do not add up to the body")
        self.assertEqual(list(self.tmp.iterdir()), [])  # not even the folder was made
        self.assertNothingLeft()

    def test_a_refusal_reaches_a_client_that_is_still_sending(self):
        self.assertRefused(self.drop(("a.parm7", bytes(20_000_000)), ("b.parm7", bytes(20_000_000)),
                                     connection=self.connection), TOPOLOGIES)
        self.assertDropped(self.drop(("1L2Y.pdb", CAGE), connection=self.connection), ("1L2Y", "structure"))

    def test_files_that_cannot_be_opened(self):
        topology, _, netcdf, _ = self.amber()
        write_trajectory(self.files / "short.nc", np.zeros((2, 3, 3), dtype=np.float32))
        write_netcdf(self.files / "bare.ncrst", {"atom": 2}, {"x": (["atom"], np.zeros(2, dtype=">f4"), {})})
        short, bare = ((self.files / name).read_bytes() for name in ("short.nc", "bare.ncrst"))
        for files, error in (
                ((("1L2Y.pdb", CAGE), ("broken.pdb", b"no atoms here\n")), "broken.pdb: no atoms"),
                ((("runs/broken.sdf", b"a molecule\n"),), "broken.sdf: record 1 ends before its counts line"),
                ((("broken.molden", b"nothing\n"), ("1L2Y.pdb", CAGE)),
                 "broken.molden: needs [Atoms], [GTO] and [MO] sections"),
                ((("short.nc", short), ("t.parm7", topology)), "t.parm7 + short.nc: 3 atoms, the topology has 6"),
                ((("t.parm7", topology), ("md.nc", b"not NetCDF")),
                 "t.parm7 + md.nc: not a classic NetCDF file (CDF-1 or CDF-2)"),
                # A KeyError, whose text is its message in quotes.
                ((("t.parm7", topology), ("bare.ncrst", bare)), "t.parm7 + bare.ncrst: no variable 'coordinates'"),
                ((("md.nc", netcdf),), "md.nc: give its topology too (.parm7, .prmtop or .top)"),
                ((("1L2Y.pdb", CAGE), ("t.parm7", topology)),
                 "t.parm7: a topology needs its coordinates or trajectory too")):
            with self.subTest(error=error):
                self.assertRefused(self.drop(*files, connection=self.connection), error)
                self.assertNothingLeft()
        for name in ("notes.txt", "session.vitrall", "3PTB"):
            status, answer = self.drop(("1L2Y.pdb", CAGE), (name, b"hello"), connection=self.connection)
            self.assertEqual(status, 400)
            self.assertTrue(answer["error"].startswith(f"{name}: unsupported extension "), answer)
            self.assertNotIn(str(self.tmp), answer["error"])
        self.assertNothingLeft()

    def test_a_session_beside_a_simulation_is_no_restart(self):
        topology, _, netcdf, _ = self.amber()
        files = [("t.parm7", topology), ("md.nc", netcdf), ("view.VITRALL", b"a session")]
        for order in (files, files[::-1]):
            status, answer = self.drop(*order, connection=self.connection)
            self.assertEqual(status, 400)
            self.assertTrue(answer["error"].startswith("view.VITRALL: unsupported extension '.vitrall'; "), answer)
            self.assertNothingLeft()

    def test_names_windows_takes_for_something_else(self):
        # Joined to a folder of another drive, such a name discards it.
        self.assertEqual(PureWindowsPath("D:\\tmp\\vitrall-drop-x\\1\\0") / "C:a.pdb", PureWindowsPath("C:a.pdb"))
        with mock.patch.object(drops, "WINDOWS", True):
            for given, name in (("C:a.pdb", "C:a.pdb"), ("dir/C:a.pdb", "C:a.pdb"), ("a.pdb:b.pdb", "a.pdb:b.pdb"),
                                ("a?.pdb", "a?.pdb"), ("a.pdb.", "a.pdb."), ("a.pdb ", "a.pdb "), ("...", "..."),
                                ("NUL", "NUL"), ("con.pdb", "con.pdb"), ("Com1 .x.pdb", "Com1 .x.pdb")):
                with self.subTest(given=given):
                    # On one connection: the body was read, so the next request follows it.
                    self.assertRefused(self.drop(("b.pdb", CAGE), (given, CAGE), connection=self.connection),
                                       f"{name} could not be kept: {os.strerror(errno.EINVAL)}", 500)
                    self.assertNothingLeft()
            self.assertDropped(self.drop(("console.pdb", CAGE), ("COM10.pdb", CAGE), ("my è.b.pdb", CAGE)),
                               ("console", "structure"), ("COM10", "structure"), ("my__", "structure"))

    def test_what_a_reader_says_never_shows_the_folder(self):
        def fail(error):
            def add_files(library, name, paths):
                raise error(paths)
            return mock.patch.object(drops.entries, "add_files", add_files)

        for error, why in ((lambda paths: ValueError(f"{paths[0]}: read {paths[0]} twice"), "read a b.pdb twice"),
                           (lambda paths: KeyError("CA"), "'CA'"),
                           (lambda paths: KeyError(f"{paths[0]}: no CA"), "no CA"),
                           (lambda paths: ValueError(), "ValueError"),
                           (lambda paths: FileNotFoundError(errno.ENOENT, "No such file", paths[0]), "No such file"),
                           (lambda paths: MemoryError(), "MemoryError")):
            with self.subTest(why=why), fail(error):
                self.assertRefused(self.drop(("a b.pdb", CAGE)), f"a b.pdb: {why}")
        self.assertNothingLeft()

    def test_a_refused_drop_leaves_the_others(self):
        topology, _, netcdf, _ = self.amber()
        self.assertEqual(self.drop(("t.parm7", topology), ("md.nc", netcdf))[0], 200)
        folders = self.drop_folders()
        # Its trajectory is built before the file that fails.
        self.assertRefused(self.drop(("t.parm7", topology), ("md.nc", netcdf), ("bad.pdb", b"END\n")),
                           "bad.pdb: no atoms")
        self.assertEqual(self.scenes(), [("md", "trajectory")])
        self.assertEqual(self.drop_folders(), folders)
        self.assertEqual(self.ask("GET", "/api/frames/md?start=0&count=1")[0], 200)

    def test_a_body_that_ends_early(self):
        text, length = query(("a.pdb", len(CAGE)), ("b.pdb", len(CAGE))), 2 * len(CAGE)
        for sent in (b"", CAGE[:100], CAGE, CAGE + CAGE[:-1]):
            with self.subTest(sent=len(sent)):
                connection = self.raw(text, length, sent)
                connection.shutdown(socket.SHUT_WR)
                self.assertRefused(self.reply(connection), "incomplete body")
                self.assertNothingLeft()

    def test_a_body_that_stops(self):
        with mock.patch.object(server, "IDLE_SECONDS", 0.5):
            served = self.serve(self.drops)
        for text in (query(("a.pdb", len(CAGE))), "name=a.pdb"):  # and one refused whatever its body is
            with self.subTest(query=text):
                connection = self.raw(text, len(CAGE), CAGE[:100], served)
                self.assertRefused(self.reply(connection), "incomplete body")  # and the connection is closed
                self.assertNothingLeft()

    def test_a_refused_body_that_ends_early(self):
        def ended(text: str) -> tuple[int, dict]:
            connection = self.raw(text, len(CAGE), CAGE[:100])
            connection.shutdown(socket.SHUT_WR)
            return self.reply(connection)

        for text in ("", query(("a.pdb", 0)), query(("a.pdb", 1)), query(("a.parm7", 1), ("b.parm7", len(CAGE) - 1))):
            with self.subTest(query=text):
                self.assertRefused(ended(text), "incomplete body")
        with mock.patch.object(Drops, "create", side_effect=OSError(errno.ENOSPC, "full")):
            self.assertRefused(ended(query(("a.pdb", len(CAGE)))), "incomplete body")
        self.assertNothingLeft()

    def test_a_failed_write(self):
        real = Drops.create

        class Failing(io.BytesIO):
            name = "failing"

            def write(self, data):
                raise self.error

        def create(kept, drop, k, name):
            file = real(kept, drop, k, name)
            if k == 0:
                return file
            file.close()
            return Failing()

        size = 3_000_000
        full = "no space left for b.pdb where Vitrall runs"
        for number, status, error in ((errno.ENOSPC, 507, full), (errno.EDQUOT, 507, full),
                                      (errno.EIO, 500, f"b.pdb could not be kept: {os.strerror(errno.EIO)}")):
            Failing.error = OSError(number, f"failed in {self.tmp}")
            with self.subTest(status=status, number=number), mock.patch.object(Drops, "create", create):
                self.assertRefused(self.drop(("a.pdb", CAGE), ("b.pdb", bytes(size)), ("c.pdb", bytes(size)),
                                             connection=self.connection), error, status)
                self.assertNothingLeft()

    def test_no_folder_can_be_made(self):
        with mock.patch.object(tempfile, "mkdtemp", side_effect=OSError(errno.EACCES, f"no {self.tmp}", str(self.tmp))):
            self.assertRefused(self.drop(("a.pdb", CAGE), connection=self.connection),
                               f"a.pdb could not be kept: {os.strerror(errno.EACCES)}", 500)
        self.assertNothingLeft()
        self.assertDropped(self.drop(("a.pdb", CAGE), connection=self.connection), ("a", "structure"))

    def test_what_every_post_refuses(self):
        # Answered, and the connection closed, with none of the body sent.
        size, token = len(CAGE), {"X-Vitrall-Token": TOKEN}
        for length, headers, status, error in (
                (size, {}, 401, "token required"),
                (size, {"X-Vitrall-Token": "wrong"}, 401, "token required"),
                (size, {**token, "Origin": "http://elsewhere"}, 403, "cross-origin request"),
                (server.MAX_UPLOAD + 1, token, 413, "too large")):
            with self.subTest(headers=headers, length=length):
                connection = self.raw(query(("a.pdb", length)), length, b"", headers=headers)
                self.assertRefused(self.reply(connection), error, status)
        self.assertNothingLeft()
        with mock.patch.object(server, "MAX_UPLOAD", size):
            self.assertDropped(self.drop(("a.pdb", CAGE)), ("a", "structure"))

    def test_without_drops(self):
        closed = Drops()
        closed.close()
        for kept in (None, closed):
            with self.subTest(kept=kept):
                # Answered, and the connection closed, with none of the body sent.
                connection = self.raw(query(("a.pdb", 10)), 10, b"", self.serve(kept))
                self.assertRefused(self.reply(connection), NO_DROPS, 503)
        self.assertNothingLeft()


class DropsTest(DropCase):
    """Drops and drop_files by themselves."""

    def test_close(self):
        kept = Drops()
        kept.close()  # before any drop
        self.assertTrue(kept.closed)
        self.assertEqual(list(self.tmp.iterdir()), [])
        kept = Drops()
        self.assertFalse(kept.closed)
        drop = kept.new()
        file = kept.create(drop, 0, "a.pdb")
        kept.write(file, b"a")
        kept.close()  # while a file is being written
        kept.close()
        self.assertTrue(file.closed)
        self.assertEqual(list(self.tmp.iterdir()), [])
        for make in (kept.new, lambda: kept.create(drop, 1, "b.pdb"), lambda: kept.write(file, b"b")):
            with self.assertRaises(drops.Closed):
                make()
        kept.done(file)
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_names_the_system_has_not(self):
        drop = self.drops.new()
        for name in ("", "../a.pdb", "/a.pdb", "a\x00.pdb"):
            with self.subTest(name=name), self.assertRaises(OSError) as raised:
                self.drops.create(drop, 0, name)
            self.assertEqual(raised.exception.errno, errno.EINVAL)
        self.assertEqual(list(drop.iterdir()), [])

    def test_a_character_the_file_systems_encoding_has_not(self):
        """Which one that is depends on the system (Windows takes U+D800): the encoding is made to refuse it."""
        drop = self.drops.new()
        refusal = UnicodeEncodeError("ascii", "caf\xe9.pdb", 3, 4, "ordinal not in range(128)")
        with mock.patch.object(os, "fsencode", side_effect=refusal), self.assertRaises(OSError) as raised:
            self.drops.create(drop, 0, "caf\xe9.pdb")
        self.assertEqual(raised.exception.errno, errno.EINVAL)
        self.assertEqual(list(drop.iterdir()), [])

    def as_windows(self, opened: list, removed: list):
        """shutil.rmtree as on Windows, which removes nothing while one of the files opened is open. removed is told
        of each call, whether it could."""
        real = shutil.rmtree

        def rmtree(path, ignore_errors=False):
            removed.append(all(file.closed for file in opened))
            if removed[-1]:
                real(path, ignore_errors=ignore_errors)

        return mock.patch.object(drops.shutil, "rmtree", rmtree)

    def test_the_server_ends_during_an_upload(self):
        opened, removed, created, real = [], [], threading.Event(), Drops.create

        def create(*args):
            opened.append(real(*args))
            created.set()
            return opened[-1]

        with mock.patch.object(Drops, "create", create), self.as_windows(opened, removed):
            connection = self.raw(query(("md.nc", 1000)), 1000, CAGE[:500])
            self.assertTrue(created.wait(30))
            self.assertEqual(self.on_disk(), ["md.nc"])
            self.drops.close()  # the process may end now, the writer still waiting for its client
            self.assertEqual(list(self.tmp.iterdir()), [])
            connection.sendall(CAGE[500:1000])
            self.assertEqual(self.reply(connection), (503, {"error": NO_DROPS}))
        self.assertEqual(list(self.tmp.iterdir()), [])
        self.assertTrue(all(removed))

    def test_the_server_ends_while_a_file_is_read(self):
        removed, left = [], []

        def add_files(library, name, paths):
            with open(paths[0], "rb") as file, self.as_windows([file], removed):
                self.drops.close()
                left.extend(self.on_disk())
            raise ValueError("no atoms")

        with mock.patch.object(drops, "REMOVE_AGAIN", (0, 0)), mock.patch.object(drops.entries, "add_files", add_files):
            status, _ = drop_files(self.drops, self.library, query(("a.pdb", 3)), Body(io.BytesIO(b"abc"), 3),
                                   threading.Lock(), Events())
        self.assertEqual((status, removed, left), (400, [False] * 3, ["a.pdb"]))  # close could not, and tried again
        self.assertEqual(list(self.tmp.iterdir()), [])  # removed as the drop ended

    def test_close_waits_for_a_reader(self):
        file = self.drops.create(self.drops.new(), 0, "a.pdb")
        self.drops.done(file)
        removed = []
        with open(file.name, "rb") as reader, self.as_windows([reader], removed), \
                mock.patch.object(drops.time, "sleep", lambda seconds: reader.close()):
            self.drops.close()
        self.assertEqual(removed, [False, True])
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_closed_during_a_drop(self):
        kept = Drops()

        class Closing(io.BytesIO):
            def read(self, size=-1):
                kept.close()
                return super().read(size)

        status, answer = drop_files(kept, self.library, query(("a.pdb", 3), ("b.pdb", 3)), Body(Closing(b"abcdef"), 6),
                                    threading.Lock(), Events())
        self.assertEqual((status, answer), (503, {"error": NO_DROPS}))
        self.assertEqual(list(self.tmp.iterdir()), [])
        self.assertEqual(len(self.library.names()), 1)

    def test_the_body_is_read_in_blocks(self):
        asked = []

        class Counted(io.BytesIO):
            def read(self, size=-1):
                asked.append(size)
                return super().read(size)

        large = CAGE + b"REMARK\n" * 500_000  # over three blocks
        for files, expected in ((("a.pdb", len(large)), ("b.pdb", len(CAGE))), 200), \
                ((("a.parm7", len(large)), ("b.parm7", len(CAGE))), 400):
            with self.subTest(expected=expected):
                asked.clear()
                body = Body(Counted(large + CAGE), len(large) + len(CAGE))
                status, _ = drop_files(self.drops, self.library, query(*files), body, threading.Lock(), Events())
                self.assertEqual((status, body.left), (expected, 0))
                self.assertGreater(len(asked), 3)
                self.assertGreater(min(asked), 0)
                self.assertLessEqual(max(asked), server.WRITE_BLOCK)
        self.assertEqual(self.drop_folders(), [])


if __name__ == "__main__":
    unittest.main()
