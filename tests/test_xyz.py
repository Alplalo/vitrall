"""The geometries of an XYZ file (readers/xyz.py), and the optimizations of ORCA they make with a .gbw: steps_of, which
files go together and under which name, and the scenes opened, dropped or found beside."""
import contextlib
import io
import json
import math
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from test_gbw import of_molden
from vitrall import cli, entries, typed
from vitrall.commands import remote as remote_commands
from vitrall.drops import Body, Drops, drop_files
from vitrall.events import Events
from vitrall.inbox import Inbox
from vitrall.library import Library
from vitrall.readers import orbitals
from vitrall.readers.gbw import read_gbw, steps_of
from vitrall.readers.xyz import read_xyz
from vitrall.server import start

WATER = of_molden("water_ccpvtz")
SYMBOLS = ["O", "H", "H"]
SCALES = [1.3, 1.15, 1.05, 1.0]  # of each geometry over water's own, the last
ENERGIES = [-76.001234567891, -76.02, -76.0265, -76.026799]
WITHOUT_GBW = "give the .gbw of its optimization too"
PLAIN = "a comment"


def geometry(positions, comment: str = PLAIN, symbols: list[str] = SYMBOLS, more: str = "") -> str:
    """A geometry (Å) as ORCA writes it."""
    return f"{len(symbols)}\n{comment}\n" + "".join(
        f"  {symbol:<3}{x:18.14f}{y:18.14f}{z:18.14f}{more}\n" for symbol, (x, y, z) in zip(symbols, positions))


def said(energy: float) -> str:
    return f"Coordinates from ORCA-job orca E {energy:.12f}"


class XyzCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.wave = read_gbw(self.file(WATER, "opt.gbw"))
        self.here = self.wave.positions * orbitals.BOHR

    def file(self, data: str | bytes, name: str = "one.xyz") -> Path:
        path = self.folder / name
        path.write_bytes(data if isinstance(data, bytes) else data.encode())
        return path

    def steps(self, count: int = 4, symbols: list[str] = SYMBOLS) -> str:
        """The first geometries of the optimization that ends at water's."""
        return "".join(geometry(self.here * scale, said(energy), symbols)
                       for scale, energy in list(zip(SCALES, ENERGIES))[:count])


class ReadTest(XyzCase):
    def assertRefused(self, text: str | bytes, *words: str):
        path = self.file(text)
        with self.assertRaises(orbitals.OrbitalFileError) as refused:
            read_xyz(path)
        self.assertTrue(str(refused.exception).startswith(f"{path}: "), refused.exception)
        for each in words:
            self.assertIn(each, str(refused.exception))

    def test_several_geometries(self):
        for end in ("", "\n", "\n  \n\n"):
            numbers, positions, energies = read_xyz(self.file(self.steps() + end))
            self.assertEqual((numbers.dtype, numbers.tolist()), (np.uint8, [8, 1, 1]))
            np.testing.assert_allclose(positions, [self.here * scale for scale in SCALES], atol=1e-13)
            self.assertEqual(energies.tolist(), ENERGIES)

    def test_one_geometry_as_anyone_writes_it(self):
        numbers, positions, energies = read_xyz(self.file("  2 \r\n\r\ncL 0 1.5 -2e-1 0.1 0.2 0.3 more\r\nFE 1 2 3"))
        self.assertEqual((numbers.tolist(), positions.tolist()), ([17, 26], [[[0, 1.5, -0.2], [1, 2, 3]]]))
        self.assertTrue(np.isnan(energies).all())

    def test_the_energy_in_the_comment(self):
        for comment, energy in ((said(-2012.989567600736), -2012.989567600736), ("Coordinates from ORCA-job a E b E  -1.5 ", -1.5),
                                ("job E 12", 12.0), ("job E -1.5e+02", -150.0), ("", None), ("E", None),
                                ("Coordinates from ORCA-job orca", None), ("job E -1.5 E", None), ("job E -1.5 more", None),
                                ("job E -.5", -0.5), ("job E .5e1", 5.0), ("job E 3.", 3.0), ("job E .", None),
                                ("job E none", None), ("jobE -1.5", None), ("energy: -1.5", None)):
            with self.subTest(comment=comment):
                found = read_xyz(self.file(geometry(self.here, comment)))[2].tolist()
                self.assertEqual([None if math.isnan(each) else each for each in found], [energy])

    def test_an_energy_that_is_no_finite_number(self):
        for energy in ("1e999", "-1e999", "nan", "-NaN", "inf", "-Infinity"):
            with self.subTest(energy=energy):
                self.assertRefused(geometry(self.here) + geometry(self.here, f"job E {energy}"),
                                   "geometry 2 is not whole: the file is cut or damaged")

    def test_the_last_number_without_a_newline(self):
        by_hand = "2\nstep 1\nH 0.0 0.0 0.0\nH 0.7 0.0 0.0\n2\nstep 2\nH 0.0 0.0 0.0\nH 0.8 0.0 0"
        self.assertEqual(read_xyz(self.file(by_hand))[1].tolist(), [[[0, 0, 0], [x, 0, 0]] for x in (0.7, 0.8)])
        for others, last, whole in (("0.50000", "0.5", True), ("0.500000", "0.50000", False), ("0.500000", "0", False),
                                    ("0.500000", "0.500000", True), ("0.500000", "0.5000000", True),
                                    ("0.5000000 0.500000", "0.5", True),
                                    # The decimals before an exponent alone.
                                    ("0.500000 5.000000E-05", "0.5", False), ("0.500000 5.000000e-05", "0.500000", True),
                                    ("0.500000", "1.0E-05", False), ("5.0E-05", "0.5", True)):
            first, second = (others.split() * 2)[:2]
            text = f"1\n\nH {first} {second} {last}"
            with self.subTest(text=text):
                if whole:
                    self.assertEqual(len(read_xyz(self.file(text))[1]), 1)
                else:
                    self.assertRefused(text, "geometry 1 is not whole: the file is cut or damaged")
                self.assertEqual(len(read_xyz(self.file(text + "\n"))[1]), 1)

    def test_no_geometries(self):
        for text in ("", "\n\n", "0\nnothing\n", "-3\n\n", "HETATM\n", "[Molden Format]\n", WATER):
            with self.subTest(text=text[:20]):
                self.assertRefused(text, "no geometries")

    def test_cut_anywhere(self):
        text = self.steps()
        fourth = text.rindex("3\nCoordinates")
        for end in range(fourth + 1, len(text) - 1):
            with self.subTest(end=end):
                self.assertRefused(text[:end], "geometry 4 is not whole: the file is cut or damaged")
        for end in (fourth, len(text) - 1):
            self.assertEqual(len(read_xyz(self.file(text[:end]))[1]), 3 if end == fourth else 4)

    def test_not_whole(self):
        whole = geometry(self.here)
        for name, text in (("no number", whole.replace("  O  ", "  O  x", 1)), ("not finite", geometry(self.here * np.nan)),
                           ("infinite", geometry(self.here * np.inf)), ("an atom less", whole.replace("3\n", "4\n", 1)),
                           ("an empty line", "\n" + whole), ("an atom more", "H 0 0 0\n" + whole)):
            with self.subTest(name):
                self.assertRefused(whole * 2 + text, "geometry 3 is not whole", "cut or damaged")

    def test_other_atoms_than_the_first(self):
        for symbols in (["O", "H", "C"], ["H", "O", "H"], ["O", "H"]):
            with self.subTest(symbols=symbols):
                self.assertRefused(geometry(self.here) + geometry(self.here, symbols=symbols), "geometry 2", "other atoms")

    def test_unknown_symbols(self):
        for symbol in ("Qq", "X", "8", "U"):
            with self.subTest(symbol=symbol):
                self.assertRefused(geometry(self.here, symbols=["O", symbol, "H"]), "geometry 1", f"unknown symbol '{symbol}'")


class StepsOfTest(XyzCase):
    def assertSteps(self, steps: orbitals.Steps, scales: list[float], energies: list[float | None]):
        np.testing.assert_allclose(steps.positions, [self.wave.positions * scale for scale in scales], atol=1e-9)
        self.assertEqual([None if math.isnan(energy) else energy for energy in steps.energies], energies)
        self.assertEqual(steps.positions[-1].tolist(), self.wave.positions.tolist())

    def test_whole(self):
        path = self.file(self.steps())
        for given in (True, False):
            self.assertSteps(steps_of(self.wave, path, given), SCALES, ENERGIES)

    def test_the_last_geometry_within_its_tolerance(self):
        for off, count in ((0.9e-4, 2), (1.1e-4, 3)):
            text = self.steps(1) + geometry(self.here + [0, off, 0], said(-1.0))
            self.assertEqual(steps_of(self.wave, self.file(text)).frames, count)

    def test_cut_short(self):
        path = self.file(self.steps(3))
        self.assertSteps(steps_of(self.wave, path), SCALES, [*ENERGIES[:3], None])
        self.assertIsNone(steps_of(self.wave, path, given=False))
        self.assertSteps(steps_of(self.wave, self.file(self.steps(1))), [SCALES[0], 1.0], [ENERGIES[0], None])

    def test_a_single_geometry(self):
        for given in (True, False):
            self.assertIsNone(steps_of(self.wave, self.file(geometry(self.here, said(-1.0))), given))

    def test_other_atoms(self):
        for symbols in (["O", "H", "C"], ["H", "O", "H"], ["O", "H"]):
            path = self.file(self.steps(symbols=symbols))
            with self.subTest(symbols=symbols):
                with self.assertRaises(orbitals.OrbitalFileError) as refused:
                    steps_of(self.wave, path)
                self.assertTrue(str(refused.exception).startswith(f"{path}: its atoms are not those of the .gbw"))
                self.assertIsNone(steps_of(self.wave, path, given=False))

    def test_no_energy_is_null_in_the_scene(self):
        self.wave.steps = steps_of(self.wave, self.file(self.steps(3)))
        text = json.dumps(orbitals.for_view(self.wave), allow_nan=False)
        self.assertIn(f'"steps": {{"energies": [{", ".join(map(repr, ENERGIES[:3]))}, null], "bonds": [[0, ', text)
        # The bonds are too long in the first geometry alone.
        self.assertEqual(json.loads(text)["steps"]["bonds"],
                         [[0, {"bonds": [], "partial": [0, 1, 0, 2]}], [1, {"bonds": [0, 1, 0, 2]}]])


class GroupTest(unittest.TestCase):
    def test_a_gbw_with_its_geometries(self):
        for paths, expected in (
                (["o.gbw", "o_trj.xyz"], [["o.gbw", "o_trj.xyz"]]),
                (["o_trj.XYZ", "o.GBW"], [["o.GBW", "o_trj.XYZ"]]),
                (["o.gbw", "path.xyz"], [["o.gbw", "path.xyz"]]),  # the only one there is
                (["b_trj.xyz", "a.gbw", "x.pdb", "b.gbw"], [["a.gbw"], ["x.pdb"], ["b.gbw", "b_trj.xyz"]]),
                (["a_trj.xyz", "b_trj.xyz", "b.gbw", "a.gbw"], [["b.gbw", "b_trj.xyz"], ["a.gbw", "a_trj.xyz"]]),
                (["t.parm7", "o_trj.xyz", "t.rst7", "o.gbw"], [["t.parm7", "t.rst7"], ["o.gbw", "o_trj.xyz"]]),
                # Without a .gbw, a restart may be called anything.
                (["t.parm7", "a.xyz"], [["t.parm7", "a.xyz"]])):
            with self.subTest(paths=paths):
                self.assertEqual(entries.group(paths), expected)

    def test_alone(self):
        for paths in (["o_trj.xyz"], ["a.XYZ", "b.xyz"], ["w.fchk", "o_trj.xyz"], ["x.pdb", "a.xyz", "p.sdf"]):
            with self.subTest(paths=paths):
                self.assertEqual(entries.group(paths), [[path] for path in paths])
        self.assertEqual(entries.infer_kind(["/a/o_trj.XYZ"]), "orbital")
        self.assertEqual(entries.default_name(["/a/o_trj.xyz"], set()), "o_trj")

    def test_without_its_gbw(self):
        for paths, at in ((["a.gbw", "b.gbw", "c_trj.xyz"], 2), (["a.gbw", "b.gbw", "a_trj.xyz", "c.xyz"], 3),
                          (["o.gbw", "other.xyz", "o_trj.xyz"], 1), (["1/o.gbw", "2/o.gbw", "o_trj.xyz"], 2),
                          # Never an Amber restart, though a topology is given.
                          (["t.parm7", "o_trj.xyz"], 1), (["a/O_TRJ.XYZ", "t.top"], 0),
                          (["t.parm7", "t.rst7", "a.xyz", "o_trj.xyz"], 3)):
            with self.subTest(paths=paths):
                with self.assertRaises(entries.EntryError) as refused:
                    entries.group(paths)
                self.assertEqual(str(refused.exception), f"{paths[at]}: {WITHOUT_GBW}")

    def test_never_a_restart_in_an_option_either(self):
        library = Library()
        for kind in ("structure", "trajectory"):
            with self.subTest(kind=kind):
                with self.assertRaises(entries.EntryError) as refused:
                    entries.add_entry(library, kind, "t", ["t.parm7", "o_Trj.xyz"])
                self.assertEqual(str(refused.exception), f"o_Trj.xyz: {WITHOUT_GBW}")
        entries.add_entry(library, "structure", "t", ["t.parm7", "o.xyz"])  # a restart may be called anything
        self.assertEqual(library.names(), [{"name": "t", "kind": "structure"}])

    def test_kind_and_name(self):
        for paths in (["/a/o.gbw", "/a/o_trj.xyz"], ["/a/path.XYZ", "/a/o.GBW"]):
            self.assertEqual(entries.infer_kind(paths), "orbital")
            self.assertEqual(entries.default_name(paths, set()), "o")
            self.assertEqual(entries.default_name(paths, {"o"}), "o_2")
        self.assertEqual(entries.infer_kind(["/a/t.parm7", "/a/o.xyz"]), "structure")

    def test_the_paths_of_the_option(self):
        for value, paths in (("o.gbw,o_trj.xyz", ["o.gbw", "o_trj.xyz"]), ("o.xyz,o.GBW", ["o.xyz", "o.GBW"]),
                             ("a,b.gbw,c,d.xyz", ["a,b.gbw", "c,d.xyz"]), ("a,b.gbw", ["a,b.gbw"]),
                             ("a.gbw,b.gbw", ["a.gbw,b.gbw"]), ("a,b.molden", ["a,b.molden"])):
            with self.subTest(value=value):
                self.assertEqual(typed._option_paths("orbital", value), paths)


class OpenedTest(XyzCase):
    def setUp(self):
        super().setUp()
        self.given = self.file(self.steps(3), "short.xyz")

    def library(self, *words: str) -> Library:
        return typed.library_from(cli._view_parser().parse_args([str(word) for word in words]))

    def assertScene(self, library: Library, name: str, energies: list[float | None] | None) -> dict:
        kind, body = library.get(name)
        shown = json.loads(body)
        self.assertEqual((kind, "steps" in shown), ("orbital", energies is not None))
        self.assertEqual(shown.get("steps", {}).get("energies"), energies)
        self.assertEqual(library.frames(name) and library.frames(name).frames, energies and len(energies))
        return shown

    def test_given_together(self):
        gbw, cut = self.folder / "opt.gbw", [*ENERGIES[:3], None]
        for files in ((gbw, self.given), (self.given, gbw)):
            library = self.library(*files, "--orbital", ",".join(map(str, files)),
                                   "--orbital", f"named={files[0]},{files[1]}")
            self.assertEqual([entry["name"] for entry in library.names()], ["opt", "opt_2", "named"])
            for name in ("opt", "opt_2", "named"):
                self.assertIn("orbitals", self.assertScene(library, name, cut))

    def test_alone(self):
        single, bare = self.file(geometry(self.here), "single.xyz"), self.file(geometry(self.here) * 2, "bare.xyz")
        library = self.library(self.given, single, bare, "--orbital", self.given)
        self.assertEqual([entry["name"] for entry in library.names()], ["short", "single", "bare", "short_2"])
        for name, energies, scale in (("short", ENERGIES[:3], SCALES[0]), ("short_2", ENERGIES[:3], SCALES[0]),
                                      ("single", None, 1), ("bare", [None, None], 1)):
            shown = self.assertScene(library, name, energies)
            self.assertEqual(shown.keys() - {"steps"}, {"title", "atoms"})
            self.assertEqual((shown["title"], shown["atoms"]["names"]), ("", ["O1", "H2", "H3"]))
            np.testing.assert_allclose(np.reshape(shown["atoms"]["positions"], (3, 3)), self.here * scale, atol=1e-12)
        self.assertNotIn("bonds", shown["steps"])
        frames = library.frames("short").block(0, 64)[0]
        np.testing.assert_allclose(frames, [self.here * scale for scale in SCALES[:3]], atol=1e-6)
        self.assertEqual(frames[0].ravel().tolist(),
                         np.float32(json.loads(library.get("short")[1])["atoms"]["positions"]).tolist())

    def test_alone_and_refused(self):
        for text, why in ((self.steps()[:-40], "geometry 4 is not whole: the file is cut or damaged"),
                          ("text\n", "no geometries: not an XYZ file")):
            self.given.write_text(text)
            with self.assertRaises(SystemExit) as refused:
                self.library(self.given)
            self.assertEqual(refused.exception.code, f"vitrall: {self.given}: {self.given}: {why}")

    def test_found_beside(self):
        gbw, beside = self.folder / "opt.gbw", self.folder / "opt_trj.xyz"
        alone = self.library(gbw).get("opt")
        self.assertScene(self.library(gbw), "opt", None)
        beside.write_text(self.steps())
        with mock.patch("vitrall.readers.gbw.read_xyz", side_effect=read_xyz) as read:
            library = self.library(gbw)
            self.assertScene(library, "opt", ENERGIES)
            self.assertEqual(read.call_count, 1)
        for name, text in (("a step behind", self.steps(3)), ("cut", self.steps()[:-40]), ("no geometries", "text\n"),
                           ("other atoms", self.steps(symbols=["O", "H", "C"])), ("one", geometry(self.here))):
            with self.subTest(name):
                beside.write_text(text)
                self.assertEqual(self.library(gbw).get("opt"), alone)
        beside.unlink()
        beside.mkdir()
        self.assertEqual(self.library(gbw).get("opt"), alone)

    def test_given_and_refused(self):
        gbw = self.folder / "opt.gbw"
        for text, why in ((self.steps()[:-40], "geometry 4 is not whole"), (self.steps(symbols=["O", "H", "C"]), "its atoms")):
            self.given.write_text(text)
            with self.assertRaises(SystemExit) as refused:
                self.library(gbw, self.given)
            self.assertTrue(refused.exception.code.startswith(f"vitrall: {gbw} + {self.given}: {self.given}: {why}"),
                            refused.exception.code)

    def test_open(self):
        library = Library()
        server = start(self.folder, library, Inbox(self.folder / "results"), token="token")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        record = {"port": server.server_address[1], "token": "token", "url": "URL"}
        gbw, given, other = str(self.folder / "opt.gbw"), str(self.given), str(self.file(WATER, "other.gbw"))

        def opened(*words: str) -> tuple[int, str, str]:
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                    mock.patch.object(remote_commands, "find_server", return_value=record):
                code = cli.main(["open", *words])
            return code, out.getvalue(), err.getvalue()

        for words, line in (((gbw, given), "opened opt (orbital); "), ((given, gbw), "opened opt_2 (orbital); "),
                            ((given, gbw, "--add"), "added opt_3 (orbital); "),
                            ((gbw, given, "--name", "mine"), "opened mine (orbital); ")):
            with self.subTest(words=words):
                code, out, err = opened(*words)
                self.assertEqual((code, err), (0, ""))
                self.assertTrue(out.startswith(line), out)
        for entry in library.names():
            self.assertScene(library, entry["name"], [*ENERGIES[:3], None])
        self.assertEqual(opened(gbw, other, given), (1, "", f"vitrall open: {given}: {WITHOUT_GBW}\n"))
        self.assertEqual(opened(given, given),
                         (1, "", "vitrall open: these files make 2 scenes: open them one at a time\n"))
        self.assertEqual(len(library.names()), 4)
        code, out, err = opened(given)
        self.assertEqual((code, err, out.startswith("opened short (orbital); ")), (0, "", True), out)
        self.assertNotIn("orbitals", self.assertScene(library, "short", ENERGIES[:3]))
        self.given.write_text(self.steps()[:-40])
        code, out, err = opened(given)
        self.assertEqual((code, out), (1, ""))
        self.assertIn("geometry 4 is not whole: the file is cut or damaged", err)

    def test_dropped(self):
        drops, library = Drops(), Library()
        self.addCleanup(drops.close)
        adding = mock.MagicMock()

        def dropped(*files: tuple[str, bytes]) -> tuple[int, dict]:
            body = b"".join(data for _, data in files)
            query = "&".join(f"name={name}&size={len(data)}" for name, data in files)
            return drop_files(drops, library, query, Body(io.BytesIO(body), len(body)), adding, Events())

        whole, cut = self.steps().encode(), self.steps()[:-40].encode()
        self.assertEqual(dropped(("opt_trj.xyz", whole), ("opt.gbw", WATER)),
                         (200, {"entries": [{"name": "opt", "kind": "orbital"}]}))
        self.assertScene(library, "opt", ENERGIES)
        self.assertEqual(dropped(("opt_trj.xyz", whole)), (200, {"entries": [{"name": "opt_trj", "kind": "orbital"}]}))
        self.assertNotIn("orbitals", self.assertScene(library, "opt_trj", ENERGIES))
        self.assertEqual(dropped(("opt_trj.xyz", cut)), (400, {
            "error": "opt_trj.xyz: geometry 4 is not whole: the file is cut or damaged"}))
        self.assertEqual(dropped(("t.parm7", b"%VERSION"), ("opt_trj.xyz", whole)),
                         (400, {"error": f"opt_trj.xyz: {WITHOUT_GBW}"}))
        self.assertEqual(dropped(("opt.gbw", WATER), ("opt_trj.xyz", cut)), (400, {
            "error": "opt.gbw + opt_trj.xyz: geometry 4 is not whole: the file is cut or damaged"}))
        self.assertEqual([len(os.listdir(folder)) for folder in Path(tempfile.gettempdir()).glob(f"{drops._folder.name}")],
                         [0])  # its frames are not read from its files


if __name__ == "__main__":
    unittest.main()
