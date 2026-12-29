"""Amber NetCDF trajectories, in one file or in the pieces of a run, on files written by the tests themselves."""
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_netcdf, write_parm7, write_trajectory
from vitrall import entries, scene, trajectory
from vitrall.library import Library
from vitrall.readers import amber, netcdf
from vitrall.readers.netcdf import NetCDF, NetCDFError
from vitrall.server import Inbox, start
from vitrall.trajectory import Trajectory, encode_scene, open_trajectory

FRAMES = 5


def frames(count: int = FRAMES) -> np.ndarray:
    """Frame k is XYZ moved by k / 2 Å along x."""
    return np.stack([XYZ + [k * 0.5, 0.0, 0.0] for k in range(count)]).astype(np.float32)


def boxes(count: int = FRAMES) -> np.ndarray:
    return np.array([[40.0 + k, 41.0, 42.0, 90.0, 90.0, 109.47] for k in range(count)])


class TrajectoryTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def test_time_and_cell_in_both_versions(self):
        times = np.array([2.0, 4.0, 6.0, 8.0, 10.0])
        for version in (1, 2):
            path = self.dir / f"md{version}.nc"
            write_trajectory(path, frames(), times=times, box=boxes(), version=version)
            t = Trajectory(path, len(ATOMS))
            self.assertEqual(t.frames, FRAMES)
            self.assertEqual(t.times(0, FRAMES).dtype, np.float64)
            np.testing.assert_array_equal(t.times(0, FRAMES), times)
            np.testing.assert_array_equal(t.box(3), boxes()[3])
            positions = t.positions(1, 3)
            self.assertEqual(positions.dtype, np.float32)
            self.assertEqual(positions.shape, (3, len(ATOMS), 3))
            np.testing.assert_array_equal(positions, frames()[1:4])

    def test_without_time_or_cell(self):
        path = self.dir / "bare.nc"
        write_trajectory(path, frames())  # a single record variable: records are not padded
        t = Trajectory(path, len(ATOMS))
        self.assertIsNone(t.times(0, FRAMES))
        self.assertIsNone(t.box(0))
        np.testing.assert_array_equal(t.positions(0, FRAMES), frames())

    def test_ranges_at_the_end(self):
        path = self.dir / "md.nc"
        write_trajectory(path, frames(), times=np.arange(FRAMES) * 1.5, box=boxes())
        t = Trajectory(path, len(ATOMS))
        np.testing.assert_array_equal(t.positions(3, 10), frames()[3:])
        np.testing.assert_array_equal(t.positions(4, 1), frames()[4:])
        np.testing.assert_array_equal(t.positions(0, 64), frames())
        for start, count in ((FRAMES, 1), (-1, 1), (0, 0)):
            with self.assertRaises((IndexError, ValueError)):
                t.positions(start, count)

    def test_wrong_atom_count(self):
        path = self.dir / "md.nc"
        write_trajectory(path, frames())
        with self.assertRaises(amber.TopologyError) as caught:
            Trajectory(path, 7)
        self.assertIn("6 atoms", str(caught.exception))
        self.assertIn("has 7", str(caught.exception))

    def test_not_a_classic_netcdf_trajectory(self):
        hdf5 = self.dir / "md4.nc"
        hdf5.write_bytes(b"\x89HDF\r\n\x1a\n" + b"\0" * 64)
        with self.assertRaises(NetCDFError):
            Trajectory(hdf5, len(ATOMS))
        restart = self.dir / "one.ncrst"
        write_netcdf(restart, {"atom": 6, "spatial": 3},
                     {"coordinates": (["atom", "spatial"], XYZ.astype(">f8"), {})})
        with self.assertRaises(NetCDFError):
            Trajectory(restart, len(ATOMS))

    def test_scene_of_frame_zero(self):
        parm, path = self.dir / "t.parm7", self.dir / "md.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        shifted = (frames() + [0.0, 0.0, 1.0]).astype(np.float32)
        write_trajectory(path, shifted, times=[0.5, 1.0, 1.5, 2.0, 2.5], box=boxes())
        structure, t = open_trajectory(parm, path)
        header, arrays = scene.decode(encode_scene(structure, t))
        self.assertEqual(header["trajectory"], {"frames": FRAMES, "time": 0.5})
        self.assertEqual(header["box"], boxes()[0].tolist())
        np.testing.assert_array_equal(arrays["positions"], shifted[0])
        self.assertEqual(t.frames, FRAMES)
        self.assertFalse(structure.positions.any())  # the topology itself is left as read

    def test_empty_and_frameless_files(self):
        empty = self.dir / "empty.nc"
        empty.write_bytes(b"")
        with self.assertRaises(NetCDFError):
            Trajectory(empty, len(ATOMS))
        truncated = self.dir / "cut.nc"
        write_trajectory(truncated, frames())
        truncated.write_bytes(truncated.read_bytes()[:20])
        with self.assertRaises(NetCDFError):
            Trajectory(truncated, len(ATOMS))
        parm, path = self.dir / "t.parm7", self.dir / "none.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        write_trajectory(path, frames(1), times=[0.0])
        data = bytearray(path.read_bytes())
        data[4:8] = (0).to_bytes(4, "big")  # no record written yet, as before a first snapshot
        path.write_bytes(bytes(data))
        structure, t = open_trajectory(parm, path)
        self.assertEqual(t.frames, 0)
        with self.assertRaises(IndexError):
            t.times(0, 1)
        with self.assertRaises(NetCDFError):
            encode_scene(structure, t)


class BlownUpTest(unittest.TestCase):
    """The run of a system that blew up: from some frame on, atoms without position."""

    def library(self, written: np.ndarray) -> Library:
        self.dir = Path(tempfile.mkdtemp())
        parm, path = self.dir / "t.parm7", self.dir / "run.nc"
        write_parm7(parm, ATOMS, RESIDUES, BONDS_H, BONDS)
        write_trajectory(path, written, times=np.arange(len(written)))
        library = Library()
        entries.add_entry(library, "trajectory", "run", [str(parm), str(path)])
        return library

    def test_refused_when_atoms_of_its_first_frame_have_no_position(self):
        written = frames()
        written[0, 2:4] = np.nan
        with self.assertRaises(ValueError) as refused:
            self.library(written).get("run")
        self.assertEqual(str(refused.exception), "no position for 2 of its 6 atoms: the run that wrote it blew up")

    def test_opened_when_those_of_a_later_one_have_none_its_block_served_as_it_is(self):
        written = frames()
        written[2] = np.nan
        written[3, 1, 0] = np.inf
        library = self.library(written)
        header, arrays = scene.decode(library.get("run")[1])
        self.assertEqual(header["trajectory"], {"frames": FRAMES, "time": 0.0})
        np.testing.assert_array_equal(arrays["positions"], written[0])
        server = start(self.dir, library, Inbox(self.dir / "results"))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        url = f"http://127.0.0.1:{server.server_address[1]}/api/frames/run?start=0&count=64"
        with urllib.request.urlopen(url) as answer:
            self.assertEqual(answer.headers["X-Vitrall-Frames"], str(FRAMES))
            np.testing.assert_array_equal(np.frombuffer(answer.read(), "<f4").reshape(written.shape), written)


class PiecesTest(unittest.TestCase):
    """A run in several files against the same frames in one."""

    SIZES = (3, 1, 0, 4, 2)  # one of a single frame, one without frames yet
    TOTAL = sum(SIZES)
    TIMES = np.array([1000.5, 1001.0, 1003.0, 1003.5, 1010.0, 1010.5, 1011.0, 1020.0, 1020.5, 1030.0])

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.parm = self.dir / "t.parm7"
        write_parm7(self.parm, ATOMS, RESIDUES, BONDS_H, BONDS)

    def write(self, name: str, start: int, stop: int, times=None, box: bool = True, atoms: int = len(ATOMS)) -> Path:
        """Frames start .. stop-1 of the run, in the file name; with none, the header alone, counting none."""
        path, k = self.dir / name, slice(start, max(stop, start + 1))
        write_trajectory(path, frames(self.TOTAL + 1)[k, :atoms], times=None if times is None else times[k],
                         box=boxes(self.TOTAL + 1)[k] if box else None)
        if stop == start:
            raw = path.read_bytes()
            size = 4 * (times is not None) + 12 * atoms + 48 * box
            path.write_bytes(raw[:4] + (0).to_bytes(4, "big") + raw[8:-size])
        return path

    def run_files(self, times=None, box: bool = True) -> tuple[Path, list[Path]]:
        """The run in one file, and in pieces of SIZES frames."""
        whole, at, paths = self.write("whole.nc", 0, self.TOTAL, times, box), 0, []
        for k, size in enumerate(self.SIZES, 1):
            paths.append(self.write(f"md{k}.x", at, at + size, times, box))
            at += size
        return whole, paths

    def open(self, *paths):
        return open_trajectory(self.parm, *paths)[1]

    def refused(self, *paths) -> str:
        with self.assertRaises(NetCDFError) as refused:
            self.open(*paths)
        return str(refused.exception)

    def assertSameArray(self, got: np.ndarray, want: np.ndarray):
        self.assertEqual((got.dtype, got.shape, got.tobytes()), (want.dtype, want.shape, want.tobytes()))

    def test_as_in_one_file(self):
        for times, box in ((self.TIMES, True), (self.TIMES, False), (None, True), (None, False)):
            with self.subTest(times=times is not None, box=box):
                one, paths = self.run_files(times, box)
                whole, pieces = self.open(one), self.open(*paths)
                self.assertEqual((pieces.path, pieces.natom, pieces.frames), (paths[0], len(ATOMS), self.TOTAL))
                if times is None:
                    self.assertEqual((pieces.times(0, self.TOTAL), whole.times(0, self.TOTAL)), (None, None))
                else:
                    self.assertSameArray(pieces.times(0, self.TOTAL), whole.times(0, self.TOTAL))
                if box:
                    self.assertSameArray(pieces.block(0, self.TOTAL)[2], whole.block(0, self.TOTAL)[2])
                    for k in range(self.TOTAL):
                        self.assertSameArray(pieces.box(k), whole.box(k))
                else:
                    self.assertIsNone(pieces.block(0, self.TOTAL)[2])
                    self.assertIsNone(pieces.box(0))
                for start in range(self.TOTAL):
                    for count in (1, 2, 5, self.TOTAL, 64):
                        self.assertSameArray(pieces.positions(start, count), whole.positions(start, count))
                structure = amber.read_parm7(self.parm)
                self.assertEqual(encode_scene(structure, pieces), encode_scene(structure, whole))

    def test_errors_as_in_one_file(self):
        one, paths = self.run_files(self.TIMES)
        whole, pieces = self.open(one), self.open(*paths)
        for ask in (lambda t: t.positions(self.TOTAL, 1), lambda t: t.positions(-1, 1), lambda t: t.positions(0, 0),
                    lambda t: t.positions(self.TOTAL, 0), lambda t: t.box(-1), lambda t: t.box(self.TOTAL)):
            with self.assertRaises((IndexError, ValueError)) as expected:
                ask(whole)
            with self.assertRaises(type(expected.exception)) as raised:
                ask(pieces)
            self.assertEqual(str(raised.exception), str(expected.exception).replace(str(one), str(paths[0])))

    def test_only_the_frames_asked_for_are_read(self):
        pieces, read, real = self.open(*self.run_files(self.TIMES)[1]), [], NetCDF.read_records

        def spy(file, name, start, count):
            read.append((file.path.name, name, start, count))
            return real(file, name, start, count)

        with mock.patch.object(NetCDF, "read_records", spy):
            pieces.positions(2, 4)
        self.assertEqual(read, [("md1.x", "coordinates", 2, 1), ("md2.x", "coordinates", 0, 1),
                                ("md4.x", "coordinates", 0, 2)])

    def test_the_times_of_the_frames_asked_for(self):
        written = (np.arange(1, self.TOTAL + 1) * 0.1).astype(np.float32)  # few of them short in decimals
        one, paths = self.run_files(written)
        for t in (self.open(one), self.open(*paths)):
            self.assertEqual(t.times(0, 1).tolist(), [0.10000000149011612])
            for start in range(self.TOTAL):
                for count in (1, 2, 5, self.TOTAL, 64):
                    self.assertSameArray(t.times(start, count), written[start:start + count].astype(np.float64))
            for start, count in ((self.TOTAL, 1), (-1, 1), (0, 0), (self.TOTAL, 0)):
                with self.assertRaises((IndexError, ValueError)) as expected:
                    t.positions(start, count)
                with self.assertRaises(type(expected.exception)) as raised:
                    t.times(start, count)
                self.assertEqual(str(raised.exception), str(expected.exception))

    def test_a_long_run_opens_with_the_reads_of_a_short_one(self):
        def reads(*paths) -> list[tuple[str, int]]:
            """What opening these files reads: each header read and each read of a variable, with its bytes."""
            found, header, fromfile = [], netcdf._Header, np.fromfile

            def headed(data, path):
                found.append(("header", len(data)))
                return header(data, path)

            def taken(handle, dtype, count):
                found.append(("values", np.dtype(dtype).itemsize * count))
                return fromfile(handle, dtype=dtype, count=count)

            with mock.patch.object(netcdf, "_Header", headed), mock.patch.object(np, "fromfile", taken):
                self.open(*paths)
            return sorted(found)

        def run(name: str, count: int) -> list[Path]:
            """Two files of count frames, one after the other."""
            paths = [self.dir / f"{name}{k}.x" for k in range(2)]
            for k, path in enumerate(paths):
                write_trajectory(path, frames(count), times=np.arange(count) + 1.0 + k * count, box=boxes(count))
            return paths

        short, long = run("short", 600), run("long", 3000)  # each longer than the first read of a header
        one = [("header", netcdf.HEADER_READ), ("values", 4), ("values", 4)]  # its first and last time
        self.assertEqual((reads(short[0]), reads(long[0])), (one, one))
        self.assertEqual((reads(*short), reads(*long)), (sorted(one * 2), sorted(one * 2)))

    def test_eight_files_opened_at_a_time(self):
        paths = [self.dir / f"p{k}.x" for k in range(20)]
        for k, path in enumerate(paths):
            write_trajectory(path, frames(1), times=[k + 1.0])
        lock, now, most = threading.Lock(), 0, 0

        def slow(path, natom):
            nonlocal now, most
            with lock:
                now += 1
                most = max(most, now)
            time.sleep(0.02)
            try:
                return Trajectory(path, natom)
            finally:
                with lock:
                    now -= 1

        with mock.patch.object(trajectory, "Trajectory", slow):
            t = self.open(*paths)
        self.assertEqual(t.times(0, 20).tolist(), [k + 1.0 for k in range(20)])
        self.assertTrue(1 < most <= 8, most)

    def test_the_first_refusal_in_the_order_of_the_files(self):
        a, again = self.write("a.x", 0, 3, self.TIMES), self.write("again.x", 0, 2, self.TIMES)
        missing = self.dir / "missing.x"

        def late(path, natom):  # the refusal of the file that comes first is had last
            time.sleep(0.1 if path == again else 0)
            return Trajectory(path, natom)

        with mock.patch.object(trajectory, "Trajectory", late):
            self.assertTrue(self.refused(a, again, missing).startswith(f"{again}: starts at 1000.5 ps"))
            with self.assertRaises(FileNotFoundError):
                self.open(a, missing, again)

    def test_a_file_cut_short_names_the_first_time_missing(self):
        a, cut = self.write("a.x", 0, 2, self.TIMES), self.write("cut.x", 2, 7, self.TIMES)
        cut.write_bytes(cut.read_bytes()[:-2 * (4 + 12 * len(ATOMS) + 48)])  # its last two frames
        for paths in ((cut,), (a, cut)):
            self.assertEqual(self.refused(*paths), f"{cut}: record 3 of 'time' is truncated")

    def test_times_that_do_not_go_on(self):
        a = self.write("a.x", 0, 3, self.TIMES)
        again = self.write("again.x", 0, 2, self.TIMES)
        joint = self.write("joint.x", 2, 5, self.TIMES)
        empty = self.write("empty.x", 3, 3, self.TIMES)
        after = self.write("after.x", 3, 5, self.TIMES)
        message = "{}: starts at {} ps, {} ends at {} ps: not the next piece of a run"
        self.assertEqual(self.refused(a, again), message.format(again, "1000.5", "a.x", "1003"))
        self.assertEqual(self.refused(a, joint), message.format(joint, "1003", "a.x", "1003"))
        self.assertEqual(self.refused(a, empty, again), message.format(again, "1000.5", "a.x", "1003"))
        self.assertEqual(self.refused(a, after, a), message.format(a, "1000.5", "after.x", "1010"))
        self.assertEqual(self.open(a, after).frames, 5)

    def test_a_cell_or_times_in_one_only(self):
        full = self.write("full.x", 0, 2, self.TIMES)
        no_cell = self.write("no_cell.x", 2, 4, self.TIMES, box=False)
        no_times = self.write("no_times.x", 2, 4)
        after = self.write("after.x", 4, 6, self.TIMES)
        self.assertEqual(self.refused(full, no_cell), f"{no_cell}: has no cell, full.x has one")
        self.assertEqual(self.refused(no_cell, after), f"{after}: has a cell, no_cell.x has none")
        self.assertEqual(self.refused(full, no_times), f"{no_times}: has no times, full.x has them")
        self.assertEqual(self.refused(no_times, after), f"{after}: has times, no_times.x has none")

    def test_another_number_of_atoms(self):
        full = self.write("full.x", 0, 2, self.TIMES)
        for other in (self.write("other.x", 2, 4, self.TIMES, atoms=4),
                      self.write("empty.x", 2, 2, self.TIMES, atoms=4)):
            for paths in ((full, other), (other, full)):
                with self.subTest(paths=paths), self.assertRaises(amber.TopologyError) as refused:
                    self.open(*paths)
                self.assertEqual(str(refused.exception), f"{other}: 4 atoms, the topology has 6")

    def test_a_file_without_frames_is_passed_over(self):
        full = self.write("full.x", 0, 2, self.TIMES)
        bare = self.write("bare.x", 2, 2, box=False)  # neither a cell nor times
        for paths in ((full, bare), (bare, full)):
            t = self.open(*paths)
            self.assertEqual((t.path, t.frames), (paths[0], 2))
            self.assertSameArray(t.times(0, 2), self.TIMES[:2])
            self.assertSameArray(t.block(0, 2)[2], boxes(2))

    def test_no_frames_at_all(self):
        paths = [self.write(f"none{k}.x", 0, 0, self.TIMES) for k in (1, 2)]
        structure, t = open_trajectory(self.parm, *paths)
        self.assertEqual(t.frames, 0)
        for ask in (t.positions, t.times, t.block):
            with self.assertRaises(IndexError):
                ask(0, 1)
        with self.assertRaises(NetCDFError) as refused:
            encode_scene(structure, t)
        self.assertEqual(str(refused.exception), f"{paths[0]}: the trajectory has no frames")

    def test_an_entry_of_the_library(self):
        a, b = self.write("run2.x", 0, 3, self.TIMES), self.write("run1.nc", 3, 5, self.TIMES)  # of any suffix
        library = Library()
        entries.add_entry(library, "trajectory", "run", [str(self.parm), str(a), str(b)])
        self.assertEqual(library.names(), [{"name": "run", "kind": "trajectory"}])
        header = scene.decode(library.get("run")[1])[0]
        self.assertEqual(header["trajectory"], {"frames": 5, "time": self.TIMES[0]})
        self.assertSameArray(library.trajectory("run").positions(1, 64), frames()[1:])
        entries.add_entry(library, "trajectory", "as_given", [str(self.parm), str(b), str(a)])
        with self.assertRaises(NetCDFError) as refused:  # in the order given
            library.get("as_given")
        self.assertTrue(str(refused.exception).startswith(f"{a}: starts at 1000.5 ps, run1.nc ends at 1010 ps"))


class BlockTest(unittest.TestCase):
    """The positions, the times and the cells of the same frames, had at once, against the values written."""

    COUNT = 70
    SIZES = (30, 1, 39)
    NAMES = ("coordinates", "time", "cell_lengths", "cell_angles")

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        rng = np.random.default_rng(3)
        self.xyz = rng.uniform(-30, 30, (self.COUNT, len(ATOMS), 3)).astype(np.float32)
        self.clock = (np.arange(1, self.COUNT + 1) * 0.1).astype(np.float32)  # few of them short in decimals
        self.cells = rng.uniform(70, 110, (self.COUNT, 6))

    def write(self, name: str, frames=slice(None), times: bool = True, cell: bool = True, more=()) -> Path:
        """These frames in the file name; more names what else it holds of each atom, as large as the coordinates."""
        path, xyz = self.dir / name, self.xyz[frames].astype(">f4")
        dims = {"frame": 0, "spatial": 3, "atom": len(ATOMS), "cell_spatial": 3, "cell_angular": 3}
        variables = {"time": (["frame"], self.clock[frames].astype(">f4"), {})} if times else {}
        variables["coordinates"] = (["frame", "atom", "spatial"], xyz, {})
        if cell:
            variables["cell_lengths"] = (["frame", "cell_spatial"], self.cells[frames, :3].astype(">f8"), {})
            variables["cell_angles"] = (["frame", "cell_angular"], self.cells[frames, 3:].astype(">f8"), {})
        variables |= {other: (["frame", "atom", "spatial"], (-xyz).astype(">f4"), {}) for other in more}
        write_netcdf(path, dims, variables, records=len(xyz))
        return path

    def pieces(self, **what) -> trajectory.Pieces:
        paths, at = [], 0
        for k, size in enumerate(self.SIZES):
            paths.append(self.write(f"md{k}.x", slice(at, at + size), **what))
            at += size
        return trajectory.Pieces(paths, len(ATOMS))

    def one(self, name: str = "one.nc", **what) -> Trajectory:
        return Trajectory(self.write(name, **what), len(ATOMS))

    def reads(self, ask) -> list[tuple[str, int]]:
        """What ask() reads: the file and the bytes of each read."""
        found, fromfile = [], np.fromfile

        def taken(handle, dtype, count):
            found.append((Path(handle.name).name, np.dtype(dtype).itemsize * count))
            return fromfile(handle, dtype=dtype, count=count)

        with mock.patch.object(np, "fromfile", taken):
            ask()
        return found

    def assertSame(self, got, want):
        if want is None:
            return self.assertIsNone(got)
        self.assertEqual((got.dtype, got.shape, got.tobytes()), (want.dtype, want.shape, want.tobytes()))

    def test_every_block_is_what_was_written(self):
        for what in ({}, {"times": False}, {"cell": False}, {"times": False, "cell": False},
                     {"more": ("velocities",)}, {"more": ("velocities", "forces")}):
            for t in (self.one(**what), self.pieces(**what)):
                for start in (0, 1, 28, 29, 30, 31, 69):
                    for count in (1, 2, 5, 64, 100):
                        with self.subTest(what=what, of=type(t).__name__, start=start, count=count):
                            some = slice(start, start + count)
                            positions, times, cells = t.block(start, count)
                            self.assertSame(positions, self.xyz[some])
                            self.assertSame(times, self.clock[some].astype(np.float64) if what.get("times", True)
                                            else None)
                            self.assertSame(cells, self.cells[some] if what.get("cell", True) else None)
                            self.assertSame(positions, t.positions(start, count))
                            self.assertSame(times, t.times(start, count))

    def test_a_block_refuses_what_positions_refuses(self):
        for t in (self.one(), self.pieces()):
            for start, count in ((self.COUNT, 1), (-1, 1), (0, 0), (0, -2), (self.COUNT, 0)):
                with self.assertRaises((IndexError, ValueError)) as expected:
                    t.positions(start, count)
                with self.assertRaises(type(expected.exception)) as raised:
                    t.block(start, count)
                self.assertEqual(str(raised.exception), str(expected.exception))

    def test_a_block_is_one_read_of_each_file(self):
        record = 4 + 12 * len(ATOMS) + 48
        one, pieces = self.one(), self.pieces()
        self.assertEqual(self.reads(lambda: one.block(3, 1)), [("one.nc", record)])
        self.assertEqual(self.reads(lambda: one.block(3, 64)), [("one.nc", 64 * record)])
        self.assertEqual(self.reads(lambda: pieces.block(3, 1)), [("md0.x", record)])
        self.assertEqual(self.reads(lambda: pieces.block(3, 64)),
                         [("md0.x", 27 * record), ("md1.x", record), ("md2.x", 36 * record)])

    def test_what_is_not_wanted_is_read_only_when_it_is_the_lesser_part(self):
        wanted, other = 4 + 12 * len(ATOMS) + 48, 12 * len(ATOMS)
        # The velocities of the last frame come after the last byte wanted.
        half = self.one("half.nc", more=("velocities",))
        self.assertEqual(self.reads(lambda: half.block(3, 64)), [("half.nc", 64 * wanted + 63 * other)])
        most = self.one("most.nc", more=("velocities", "forces"))
        for count in (1, 64):
            found = self.reads(lambda: most.block(3, count))
            self.assertEqual((len(found), sum(size for _, size in found)), (4 * count, wanted * count))

    def test_a_file_cut_short_is_refused_as_its_variables_are(self):
        # Cut in the last frame: its angles only, then its coordinates too (its time is there: it is read at opening).
        for cut, name in ((5, "cell_angles"), (30, "cell_lengths"), (60, "coordinates")):
            path = self.write("cut.nc")
            path.write_bytes(path.read_bytes()[:-cut])
            t, last = Trajectory(path, len(ATOMS)), self.COUNT - 1
            for start, count in ((last, 1), (last - 3, 64)):
                with self.subTest(cut=cut, start=start), self.assertRaises(NetCDFError) as refused:
                    t.block(start, count)
                self.assertEqual(str(refused.exception), f"{path}: record {last} of '{name}' is truncated")
            self.assertSame(t.block(0, last)[2], self.cells[:last])  # the frames before it are whole
        bare = self.write("bare.nc", times=False, cell=False)  # a single variable, its records back to back
        bare.write_bytes(bare.read_bytes()[:-5])
        t = Trajectory(bare, len(ATOMS))
        with self.assertRaises(NetCDFError) as expected:
            t.positions(60, 64)
        with self.assertRaises(NetCDFError) as refused:
            t.block(60, 64)
        self.assertEqual(str(refused.exception), str(expected.exception))

    def test_one_cell_for_the_whole_file_is_each_frames(self):
        path = self.dir / "fixed.nc"
        write_netcdf(path, {"frame": 0, "spatial": 3, "atom": len(ATOMS), "cell_spatial": 3, "cell_angular": 3},
                     {"coordinates": (["frame", "atom", "spatial"], self.xyz.astype(">f4"), {}),
                      "cell_lengths": (["cell_spatial"], self.cells[0, :3].astype(">f8"), {}),
                      "cell_angles": (["cell_angular"], self.cells[0, 3:].astype(">f8"), {})}, records=self.COUNT)
        positions, times, cells = Trajectory(path, len(ATOMS)).block(2, 3)
        self.assertSame(positions, self.xyz[2:5])
        self.assertIsNone(times)
        self.assertSame(cells, self.cells[[0, 0, 0]])

    def test_variables_read_together_are_those_read_one_by_one(self):
        for more in ((), ("velocities", "forces")):
            file = NetCDF.open(self.write("some.nc", more=more))
            for names in (self.NAMES, self.NAMES[::-1], ("cell_angles",), ("cell_lengths", "coordinates")):
                for start, count in ((0, 1), (2, 7), (0, self.COUNT), (5, 0)):
                    with self.subTest(more=more, names=names, start=start, count=count):
                        together = file.read_together(list(names), start, count)
                        self.assertEqual(len(together), len(names))
                        for name, got in zip(names, together):
                            self.assertSame(got, file.read_records(name, start, count))
            for name, start, count, error in (("nothing", 0, 1, KeyError), ("time", self.COUNT, 1, IndexError)):
                with self.assertRaises(error):
                    file.read_together(["coordinates", name], start, count)


class PiecesByNameTest(unittest.TestCase):
    """What entries.py makes of the names of a run's files: none need exist."""

    def test_add_entry_refuses_an_empty_path(self):
        for paths in ([], ["", "a.x"], ["t.parm7", "", "b.x"]):
            with self.subTest(paths=paths), self.assertRaises(entries.EntryError) as refused:
                entries.add_entry(Library(), "trajectory", "bad", paths)
            self.assertEqual(str(refused.exception), "give TOPOLOGY,TRAJECTORY")

    def test_group(self):
        for paths, expected in (
                (["t.top", "md1.x"], [["t.top", "md1.x"]]),
                (["t.top", "md1.x", "md10.x", "md2.x"], [["t.top", "md1.x", "md2.x", "md10.x"]]),
                (["md10.x", "a.pdb", "md2.X", "t.top"], [["t.top", "md2.X", "md10.x"], ["a.pdb"]]),
                (["t.top", "a.nc", "md2.x", "b.x", "md1.x"], [["t.top", "a.nc"], ["t.top", "md1.x", "md2.x"],
                                                             ["t.top", "b.x"]]),
                # Equal numbers, in the order given.
                (["t.top", "md2.x", "md01.x", "md1.x"], [["t.top", "md01.x", "md1.x", "md2.x"]]),
                (["t.top", "md2.x", "md1.x", "md01.x"], [["t.top", "md1.x", "md01.x", "md2.x"]]),
                # The last number only, and what is after it.
                (["t.top", "a_step3_part2.x", "a_step4_part1.x", "a_step3_part1.x"],
                 [["t.top", "a_step3_part1.x", "a_step3_part2.x"], ["t.top", "a_step4_part1.x"]]),
                (["t.top", "md1_a.x", "md2_b.x", "md3_a.x"], [["t.top", "md1_a.x", "md3_a.x"], ["t.top", "md2_b.x"]]),
                (["t.top", "md.1.x", "md.2.x"], [["t.top", "md.1.x", "md.2.x"]]),
                (["t.top", "heat.x", "press.x"], [["t.top", "heat.x"], ["t.top", "press.x"]]),
                (["t.top", "md².x", "md³.x"], [["t.top", "md².x"], ["t.top", "md³.x"]]),  # the digits 0-9
                # Other suffixes are never pieces.
                (["t.top", "md1.nc", "md2.nc", "md3.ncdf", "md4"],
                 [["t.top", "md1.nc"], ["t.top", "md2.nc"], ["t.top", "md3.ncdf"], ["t.top", "md4"]]),
                # One folder, as typed.
                (["t.top", "r1/md1.x", "r2/md2.x", "r1/md2.x"],
                 [["t.top", "r1/md1.x", "r1/md2.x"], ["t.top", "r2/md2.x"]]),
                # One topology.
                (["t.top", "md1.x", "u.top", "md2.x", "md3.x"], [["t.top", "md1.x"], ["u.top", "md2.x", "md3.x"]])):
            with self.subTest(paths=paths), mock.patch("builtins.open", side_effect=AssertionError("opened")):
                self.assertEqual(entries.group(paths), expected)
        with self.assertRaises(entries.EntryError) as refused:
            entries.group(["md1.x", "md2.x"])
        self.assertEqual(str(refused.exception), "md1.x: give its topology too (.parm7, .prmtop or .top)")

    def test_infer_kind(self):
        for paths in (["/a/t.parm7", "/a/md1.x"], ["/a/t.parm7", "/a/md1.X"], ["/a/t.parm7", "/a/md1.x", "/a/md2.x"],
                      ["/a/t.parm7", "/a/a.nc", "/a/b.sdf"], ["/a/t.parm7", "/a/1", "/a/2", "/a/3"]):
            with self.subTest(paths=paths):
                self.assertEqual(entries.infer_kind(paths), "trajectory")

    def test_default_name(self):
        for files, taken, name in ((["run_md1.x"], set(), "run_md1"),  # a piece alone
                                   (["run_md1.x", "run_md2.x", "run_md10.x"], set(), "run_md"),
                                   (["run_md10.x", "run_md11.x"], set(), "run_md"),
                                   (["run_md1.x", "run_md2.x"], {"run_md"}, "run_md_2"),
                                   (["a_part1.x", "a_part2.x"], set(), "a_part"),
                                   (["md_-1.x", "md_-2.x"], set(), "md"),
                                   (["md300_1.x", "md300_2.x"], set(), "md300"),
                                   (["md.1.x", "md.2.x"], set(), "md"),
                                   (["my run 1.x", "my run 2.x"], set(), "my_run_"),
                                   (["1.x", "2.x"], set(), "2"),
                                   (["_1.x", "_2.x"], set(), "_2"),
                                   (["heat.nc", "press.nc"], set(), "press"),
                                   (["b" * 100 + "1.x", "b" * 100 + "2.x"], set(), "b" * 80)):
            with self.subTest(files=files, taken=taken):
                self.assertEqual(entries.default_name(["/a/t.parm7", *(f"/a/{f}" for f in files)], taken), name)


if __name__ == "__main__":
    unittest.main()
