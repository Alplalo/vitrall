"""The geometries of an output of Gaussian (readers/gaussian_log.py), each with its energy, and the scenes they make:
opened by their path, given to the command line, or dropped."""
import contextlib
import errno
import io
import json
import math
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from vitrall import cli, entries, typed
from vitrall.commands import remote as remote_commands
from vitrall.drops import Body, Drops, drop_files
from vitrall.events import Events
from vitrall.inbox import Inbox
from vitrall.library import Library
from vitrall.readers import orbitals
from vitrall.readers.gaussian_log import _moves, laid_over, read_log
from vitrall.server import start

ATOMS = [6, 9, 17, 35, 1]  # CHFClBr: its mirror image is another molecule
START = np.array([(0, 0, 0), (0.76, 0.76, 0.86), (-1.01, -1.02, 1.03), (-1.12, 1.11, -1.1), (0.63, -0.62, -0.64)])
STEPS = [START * scale for scale in (1.3, 1.1, 1.0)]
ENERGIES = [-3210.123456789, -3210.2, -3210.25]
QUARTER = np.array([(0, -1, 0), (1, 0, 0), (0, 0, 1)])  # a quarter of a turn
RULE = " " + "-" * 69
ENTERING, INTERNAL = " Entering Link 1 = /g16/l1.exe PID=  9.\n", " Link1:  Proceeding to internal job step number  2.\n"
END = " Normal termination of Gaussian 16.\n"
FREQ = "#P Geom=AllCheck Guess=TCheck GenChk RB3LYP/6-31G(d) Freq"


def table(places, title: str = "Input", atoms: list[int] = ATOMS) -> str:
    rows = "".join(f"{k + 1:7d}{z:11d}{0:12d}    {x:12.6f}{y:12.6f}{w:12.6f}\n"
                   for k, (z, (x, y, w)) in enumerate(zip(atoms, places)))
    return (f"{' ' * 26}{title} orientation:{' ' * 26}\n{RULE}\n Center     Atomic      Atomic             Coordinates\n"
            f" Number     Number       Type             X           Y           Z\n{RULE}\n{rows}{RULE}\n")


def scf(energy: float) -> str:
    return f" SCF Done:  E(RB3LYP) =  {energy:.9f}     A.U. after   12 cycles\n            NFock= 12  Conv=0.32D-08\n"


def job(route: str, *body: str, begins: str = ENTERING) -> str:
    lines = "\n".join(" " + route[k:k + 70] for k in range(0, len(route), 70))
    return f"{begins} %chk=a.chk\n {'-' * 70}\n{lines}\n {'-' * 70}\n Charge =  0 Multiplicity = 1\n{''.join(body)}"


def output(*jobs: str) -> str:
    return " Entering Gaussian System, Link 0=g16\n" + "".join(jobs)


def steps(places=STEPS, energies=ENERGIES, title: str = "Input") -> str:
    return "".join(table(p, title) + scf(e) for p, e in zip(places, energies))


OPTIMIZED = job("#p B3LYP/6-31G(d) Opt Freq", steps(), table(STEPS[-1]), END)


class LogCase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def file(self, text: str, name: str = "one.log") -> Path:
        path = self.folder / name
        path.write_bytes(text.encode("latin-1"))
        return path


class ReadTest(LogCase):
    def assertSteps(self, text: str, places, energies: list[float | None]):
        numbers, positions, found = read_log(self.file(text))
        self.assertEqual((numbers.dtype, numbers.tolist()), (np.uint8, ATOMS))
        self.assertEqual([None if math.isnan(energy) else energy for energy in found], energies)
        self.assertEqual(positions.shape, (len(energies), len(ATOMS), 3))
        np.testing.assert_allclose(positions, np.array(places), atol=1.1e-6)

    def assertRefused(self, text: str, why: str):
        path = self.file(text)
        with self.assertRaises(orbitals.OrbitalFileError) as refused:
            read_log(path)
        self.assertEqual(str(refused.exception), f"{path}: {why}")

    def test_an_optimization_and_its_frequencies(self):
        text = output(OPTIMIZED, job(FREQ, table(STEPS[-1]), scf(ENERGIES[-1]), END, begins=INTERNAL))
        for name, each in (("as it is", text), ("of Windows", text.replace("\n", "\r\n")),
                           ("latin-1", text.replace("%chk=a", "%chk=\xe9\xff"))):
            with self.subTest(name):
                self.assertSteps(each, STEPS, ENERGIES)

    def test_tables_of_one_geometry(self):
        turned = [p @ QUARTER for p in STEPS]
        for title in ("Input", "Z-Matrix"):
            both = [table(p, title) + table(q, "Standard") + scf(e) for p, q, e in zip(STEPS, turned, ENERGIES)]
            self.assertSteps(output(job("# Opt", *both)), STEPS, ENERGIES)
            back = [table(q, "Standard") + table(p, title) + scf(e) for p, q, e in zip(STEPS, turned, ENERGIES)]
            self.assertSteps(output(job("# Opt", *back)), STEPS, ENERGIES)
        # Of the same title, or after an energy, they are two.
        self.assertSteps(output(job("# Opt", table(STEPS[0]), table(STEPS[1]), scf(-2))), STEPS[:2], [None, -2])
        self.assertSteps(output(job("# Opt", table(STEPS[0]), scf(-1), table(STEPS[1], "Z-Matrix"), scf(-2))),
                         STEPS[:2], [-1, -2])

    def test_ghosts_and_dummies(self):
        more = [table([*p, (9, 9, 9), (8, 0, 0), (0, 0, 7)], atoms=[*ATOMS, 0, -1, -2]) + scf(e)
                for p, e in zip(STEPS, ENERGIES)]
        self.assertSteps(output(job("# Opt", *more)), STEPS, ENERGIES)

    def test_numbers_that_touch(self):
        far = np.array([(0, 0, 0), (-1000.5, -1000.25, -1000.125), *START[2:]])
        self.assertSteps(output(job("# HF", table(far), scf(-1))), [far], [-1])

    def test_cut_in_a_table(self):
        text = output(job("# Opt", table(STEPS[0]), scf(-1), table(STEPS[1])))
        last = text.rindex("Input")
        for end in range(last, len(text) + 1):
            with self.subTest(end=end):
                self.assertEqual(len(read_log(self.file(text[:end]))[1]), 1 if end < len(text) - 1 else 2)
        # The table of the same geometry in another orientation, cut.
        both = text + table(STEPS[1], "Standard")[:-90]
        self.assertSteps(both, STEPS[:2], [-1, None])

    def test_cut_in_an_energy(self):
        for line in (" SCF Done:  E(RHF) =  -76.123456789", " E2 =   -0.4D+00 EUMP2 =   -0.76123456789D+02",
                     " ONIOM: extrapolated energy =   -76.123456789"):
            text = output(job("# Opt", table(START), line))
            for end in range(len(text) - 6, len(text) + 1):
                self.assertSteps(text[:end], [START], [None])
            self.assertSteps(text + "\n", [START], [-76.123456789])

    def test_cut_anywhere_in_the_last_step(self):
        mp2, oniom = " E2 =   -0.4D+00 EUMP2 =   ", " ONIOM: extrapolated energy =   "
        for name, words, first, last in (
                ("scf", " SCF Done:  E(RHF) =  ", -76.5, -76.25), ("mp2", scf(-1.5) + mp2, -76.5, -76.25),
                ("a double hybrid", scf(-1.5) + " E2(B2PLYPD3) =   -0.4D+00 E(B2PLYPD3) =   ", -76.5, -76.25),
                ("oniom", scf(-1.5) + mp2 + "-0.2D+01\n" + scf(-2.5) + oniom, -76.5, -76.25),
                ("not read", scf(-1.5) + " Total Energy, E(TD-HF/TD-DFT) =  ", None, None)):
            text = output(job("# Opt", table(STEPS[0]), words, "-76.5\n", table(STEPS[1]), words, "-76.25"))
            for end in range(text.rindex(words), len(text) + 1):
                with self.subTest(name, cut=text[max(0, end - 30):end]):
                    self.assertSteps(text[:end], STEPS[:2], [first, None])
            for after in (" ", "     A.U. aft", "\n", "\r\n"):  # the number is whole
                with self.subTest(name, after=after):
                    self.assertSteps(text + after, STEPS[:2], [first, last])

    def test_a_step_not_finished_near_the_last(self):
        near = STEPS[0] + np.eye(5, 3) * 0.6e-4  # as the last ones of a tight optimization
        whole = " E2 =   -0.4D+00 EUMP2 =   -0.761D+02"
        before = table(STEPS[0]) + scf(-1) + whole + "\n" + table(near)
        for cut in ("", " E2 =   -0.4D+00 EUMP2 =", whole):
            with self.subTest(cut):
                self.assertSteps(output(job("# MP2 Opt=Tight", before, scf(-1.5), cut)), [STEPS[0], near], [-76.1, None])
                # Without an energy, it is the table that repeats the last step.
                self.assertSteps(output(job("# MP2 Opt=Tight", before, cut)), STEPS[:1], [-76.1])

    def test_the_kind_of_an_energy_is_compared_inside_a_job(self):
        mp2, other = scf(-1) + " E2 =   -0.4D+00 EUMP2 =   -0.761D+02\n", scf(-1) + " Total Energy, E(CIS) =  -1.2\n"
        first = job("# MP2 Opt", table(STEPS[0]), mp2)
        self.assertSteps(output(first, job("# HF Opt", steps(STEPS[1:], [-2, -3]))), STEPS, [-76.1, -2, -3])
        # The last step again, as a job begins, is no step, but says of which kind the energies of the job are.
        again = job("# CIS Opt", table(STEPS[0]), other, table(STEPS[1]), scf(-2))
        self.assertSteps(output(first, again), STEPS[:2], [-76.1, None])

    def test_a_file_that_cannot_be_read(self):
        for path in (self.folder / "none.log", self.folder):
            with self.assertRaises(OSError) as system:  # its reason for a folder is another in each system
                open(path)
            with self.subTest(path=path), self.assertRaises(orbitals.OrbitalFileError) as refused:
                read_log(path)
            self.assertEqual(str(refused.exception), f"{path}: {system.exception.strerror}")
        path = self.file(output(OPTIMIZED))
        for error, why in ((OSError(errno.EIO, "Input/output error"), "Input/output error"), (OSError("gone"), "gone")):
            with self.subTest(why), mock.patch("builtins.open", mock.mock_open()) as opened:
                opened.return_value.read.side_effect = ["Entering Gaussian System", error]  # once it is open
                with self.assertRaises(orbitals.OrbitalFileError) as refused:
                    read_log(path)
                self.assertEqual(str(refused.exception), f"{path}: {why}")

    def test_another_run_after_one_cut_in_a_table(self):
        cut = output(job("# Opt", table(STEPS[0]), scf(-1), table(STEPS[1])[:500], "\n"))
        self.assertSteps(cut + output(job("# Opt", table(STEPS[2]), scf(-3))), [STEPS[0], STEPS[2]], [-1, -3])

    def test_standard_orientations(self):
        # Turned and moved another way at each step, never mirrored.
        turns = [np.linalg.matrix_power(QUARTER, k) @ np.roll(QUARTER, k, axis=0) for k in range(3)]
        same = [START @ turn + (0.3 * k, -0.2, 0.1) for k, turn in enumerate(turns)]
        text = output(job("# Opt", steps(same, title="Standard"), table(same[-1], "Standard")),
                      job(FREQ, table(same[1], "Standard"), scf(-9), begins=INTERNAL))
        self.assertSteps(text, [same[0]] * 3, ENERGIES)
        path = [p @ turn + (0, 0, k) for k, (p, turn) in enumerate(zip(STEPS, turns))]
        for first in ("Standard", "Input"):  # one input orientation is not one for every geometry
            _, positions, energies = read_log(self.file(output(job(
                "# Opt", table(path[0], first), scf(-1), steps(path[1:], ENERGIES[1:], "Standard")))))
            self.assertEqual(energies.tolist(), [-1, *ENERGIES[1:]])
            np.testing.assert_allclose(positions[0], path[0], atol=1e-6)
            for k in (1, 2):
                np.testing.assert_allclose(positions[k], laid_over(STEPS[k], positions[k - 1]), atol=1e-5)

    def test_laid_over(self):
        there = START @ QUARTER + (1, 2, 3)
        np.testing.assert_allclose(laid_over(START, there), there, atol=1e-12)
        mirrored = START * (1, 1, -1)
        found = laid_over(mirrored, there)
        distances = [np.linalg.norm(p[:, None] - p[None], axis=-1) for p in (found, there)]
        np.testing.assert_allclose(*distances, atol=1e-12)
        volumes = [np.linalg.det((p - p[0])[1:4]) for p in (found, mirrored, there)]
        self.assertAlmostEqual(volumes[0], volumes[1])
        self.assertAlmostEqual(volumes[0], -volumes[2])
        flat = np.array([(0, 0, 0), (1, 0, 0), (0, 2, 0.0)])
        for few in (flat, flat[:2], flat[:1]):  # with several turns as good, one of them
            np.testing.assert_allclose(laid_over(few @ QUARTER.T + 5, few), few, atol=1e-12)

    def test_the_energy(self):
        mp2 = " E2 =    -0.4100000000D+00 EUMP2 =    -0.32105000000000D+04\n"
        double = " E2(B2PLYPD3) =    -0.1D+00 E(B2PLYPD3) =    -0.32106000000000D+04\n"
        oniom = " ONIOM: extrapolated energy =   -3210.750000000000\n"
        for name, lines, energy in (
                ("scf", scf(-1.5), -1.5), ("the last", scf(-1.5) + scf(-2.5), -2.5), ("mp2", scf(-1.5) + mp2, -3210.5),
                ("a double hybrid", scf(-1.5) + double, -3210.6),
                ("oniom", scf(-1.5) + mp2 + scf(-2.5) + oniom, -3210.75), ("none", " E(RB3LYP) = -1.5\n", None),
                ("no number", scf(-1.5) + scf(math.nan), None), ("stars", " SCF Done:  E(RHF) =  *******  A.U.\n", None),
                ("said again after another's", scf(-1.5) + " E(CIS) =  -1.2\n" + scf(-2.5), -2.5),
                *((other, scf(-1.5) + mp2 + f" {other} -1.2\n", None) for other in (
                    "Total Energy, E(TD-HF/TD-DFT) = ", "Total Energy, E(CIS/TDA) =", "E(CIS)=", "E(CISD)=",
                    "DE(Corr)= -0.2 E(CORR)=", "E(CORR)=", "DE(CI)= -0.2 E(CI)=", "CCSD(T)="))):
            with self.subTest(name):
                self.assertSteps(output(job("# Opt", scf(-9), table(STEPS[0]), lines), job("# Opt", table(STEPS[1]), scf(-3))),
                                 STEPS[:2], [energy, -3])

    def test_the_route(self):
        for route in ("# Opt", "#p opt b3lyp/6-31g(d)", "#OPT HF", "# HF/3-21G,FOpt", "#p hf popt", "# Scan AM1", "# IRC=(CalcFC)",
                      "# ircmax(maxpoints=5) hf", "# BOMD HF", "# ADMP=(a,b) HF", "# Stable=Opt Opt", "# SCF=(Tight) Opt",
                      "# HF/6-31G(d) Opt=(CalcFC,ModRedundant,IOp(3/4=5))", "# SCF = Tight Opt = Tight", "# oniom(hf/a(d):uff) opt"):
            self.assertTrue(_moves(route), route)
        for route in ("", "#p", "# HF Freq", "# Stable=Opt", "# HF Stable=(RRHF,Opt)", "# stable(opt) hf", "# Stable = Opt HF",
                      "# HF Optical", "# Geom=(Check,Scan) HF", "# HF Test=(A(Opt),Opt)"):
            self.assertFalse(_moves(route), route)

    def test_a_route_of_several_lines(self):
        for word, count in (("Opt", 3), ("Stable=Opt", 1)):
            for at in range(60, 72):  # cut before the word, inside it and after it
                route = f"{'#p B3LYP/6-31G(d) SCF=(XQC,Tight) Integral=UltraFine NoSymm':<{at}}{word} Pop=None Test"
                with self.subTest(word=word, at=at):
                    self.assertSteps(output(job(route, steps())), STEPS[:count], ENERGIES[:count])
        # A line of another job, or after the dashes, is not of the route.
        self.assertSteps(output(job("# HF", " # Opt\n", steps())), STEPS[:1], ENERGIES[:1])
        self.assertSteps(output(ENTERING, steps()), STEPS[:1], ENERGIES[:1])

    def test_jobs_that_move_nothing(self):
        numeric = job("#p B3LYP/6-31G(d) Freq=Numer", table(STEPS[-1]), scf(-5),
                      *(table(STEPS[-1] + d) + scf(-6) for d in np.eye(15).reshape(15, 5, 3) * 0.01))
        self.assertSteps(output(OPTIMIZED, numeric), STEPS, ENERGIES)
        self.assertSteps(output(numeric), STEPS[-1:], [-5])
        # At another geometry it is a step, and an optimization after another goes on.
        self.assertSteps(output(OPTIMIZED, job("# HF", table(STEPS[0]), scf(-7))), [*STEPS, STEPS[0]], [*ENERGIES, -7])
        self.assertSteps(output(OPTIMIZED, job("# HF Opt", steps(STEPS[-1:], [-8]))), [*STEPS, STEPS[-1]], [*ENERGIES, -8])
        # The energy of a job without tables is of none.
        self.assertSteps(output(OPTIMIZED, job("# HF", scf(-9))), STEPS, ENERGIES)

    def test_the_last_step_again(self):
        for off, count in ((0.9e-4, 3), (1.1e-4, 4)):
            moved = STEPS[-1] + np.eye(5, 3) * off
            for name, body in (("no energy", table(moved)), ("another job", job("# HF", table(moved), scf(-1)))):
                with self.subTest(name, off=off):
                    self.assertEqual(len(read_log(self.file(output(job("# Opt", steps()), body)))[1]), count)
        # One with an energy is a step wherever it is, and so is one elsewhere without.
        self.assertSteps(output(job("# Opt", steps(), table(STEPS[-1]), scf(-1))), [*STEPS, STEPS[-1]], [*ENERGIES, -1])
        self.assertSteps(output(job("# Opt", steps(), table(START * 0.9))), [*STEPS, START * 0.9], [*ENERGIES, None])

    def test_a_hundred_megabytes_take_seconds(self):
        orbitals_said = "   1 1   C  1S          0.00000   0.99282  -0.21840   0.00010   0.00000\n" * 14_000  # 1 MB
        path = self.file(output(job("#p HF Opt", *(table(START * (1 + 0.01 * k)) + scf(-k) + orbitals_said for k in range(100)))))
        began = time.perf_counter()
        _, positions, energies = read_log(path)
        self.assertLess(time.perf_counter() - began, 5)
        self.assertEqual((len(positions), energies[-1]), (100, -99))

    def test_refused(self):
        neither = "not an output of Gaussian"
        orca = "an output of ORCA: open its .gbw, or the _trj.xyz of its geometries"
        banner = "\n      *****************\n      * O   R   C   A *\n"
        none = "no geometry: the calculation ended before its first one"
        for text, why in (
                ("", neither), ("| Amber 24 PMEMD\n NSTEP = 1000\n", neither), (" " * 4096 + output(OPTIMIZED), neither),
                (banner, orca), (" " * 4096 + banner, neither), (output(), none), (output(job("# Opt", scf(-1))), none),
                (output(job("# Opt", table(START)[:-80])), none), (output(job("# Opt", table(START, atoms=[0] * 5))), none),
                (output(OPTIMIZED, job("# Opt", table(START[:4]))), "its geometries are not all of the same atoms"),
                (output(OPTIMIZED, job("# Opt", table(START, atoms=ATOMS[::-1]))),
                 "its geometries are not all of the same atoms"),
                (output(job("# Opt", table(START, atoms=[92, 9, 17, 35, 1]))),
                 "an atom of atomic number 92: elements past radon (86) are not supported")):
            with self.subTest(why=why, text=text.strip()[:30]):
                self.assertRefused(text, why)


class OpenedTest(LogCase):
    def setUp(self):
        super().setUp()
        self.log = self.file(output(OPTIMIZED), "a.log")
        self.out = self.file(output(job("# HF", table(START), scf(-1))), "b.OUT")

    def library(self, *words) -> Library:
        return typed.library_from(cli._view_parser().parse_args([str(word) for word in words]))

    def assertOptimization(self, library: Library, name: str):
        kind, body = library.get(name)
        scene = json.loads(body)
        self.assertEqual((kind, scene.keys(), scene["title"]), ("orbital", {"title", "atoms", "steps"}, ""))
        self.assertEqual((scene["steps"]["energies"], scene["steps"]["opens"]), (ENERGIES, 2))
        self.assertEqual(scene["atoms"]["names"], ["C1", "F2", "Cl3", "Br4", "H5"])
        frames = library.frames(name).block(0, 64)[0]
        np.testing.assert_allclose(frames, STEPS, atol=1e-6)
        self.assertEqual(np.float32(scene["atoms"]["positions"]).tolist(), frames[-1].ravel().tolist())
        lists = [orbitals.bonds_for_view(np.array(ATOMS), places) for places in STEPS]
        self.assertNotEqual(lists[0], lists[-1])
        self.assertEqual({key: scene["atoms"][key] for key in lists[-1]}, lists[-1])
        self.assertEqual(scene["steps"]["bonds"][0], [0, lists[0]])

    def test_which_geometry_the_scene_is_at(self):
        given = np.array(ATOMS, dtype=np.uint8), np.array(STEPS), np.array([-1, math.nan, -3])
        (first, _), (named, _), (last, steps_) = (orbitals.geometries_for_view(*given, **more)
                                                 for more in ({}, {"last": False}, {"last": True}))
        self.assertEqual(json.dumps(first), json.dumps(named))
        self.assertEqual((list(first["steps"]), first["steps"]["energies"]), (["energies", "bonds"], [-1, None, -3]))
        self.assertEqual(last["steps"], first["steps"] | {"opens": 2})
        for scene, places in ((first, STEPS[0]), (last, STEPS[2])):
            np.testing.assert_allclose(scene["atoms"]["positions"], places.ravel(), atol=1e-12)
        self.assertEqual(steps_.frames, 3)
        one = [orbitals.geometries_for_view(given[0], given[1][:1], given[2][:1], last=last) for last in (False, True)]
        self.assertEqual(one[0], one[1])
        self.assertEqual((list(one[1][0]), one[1][1]), (["title", "atoms"], None))

    def test_an_entry_each(self):
        for paths, expected in (
                (["a.log"], [["a.log"]]), (["a.LOG", "b.out"], [["a.LOG"], ["b.out"]]),
                (["r.pdb", "a.log"], [["r.pdb"], ["a.log"]]), (["o.gbw", "a.out", "o_trj.xyz"], [["o.gbw", "o_trj.xyz"], ["a.out"]]),
                # Beside a topology it is no restart.
                (["t.parm7", "a.log", "t.rst7", "b.out"], [["a.log"], ["t.parm7", "t.rst7"], ["b.out"]])):
            with self.subTest(paths=paths):
                self.assertEqual(entries.group(paths), expected)
        with self.assertRaises(entries.EntryError) as refused:
            entries.group(["t.parm7", "a.log"])
        self.assertEqual(str(refused.exception), "t.parm7: a topology needs its coordinates or trajectory too")
        for path in ("/a/b.log", "/a/b.out", "/a/b.LOG", "/a/b.Out"):
            self.assertEqual(entries.infer_kind([path]), "orbital")
        self.assertEqual(entries.default_name(["/a/job.log"], {"job"}), "job_2")

    def test_the_command_line(self):
        library = self.library(self.log, self.out, "--orbital", self.log, "--orbital", f"named={self.log}")
        self.assertEqual(library.names(), [{"name": name, "kind": "orbital"} for name in ("a", "b", "a_2", "named")])
        for name in ("a", "a_2", "named"):
            self.assertOptimization(library, name)
        alone = json.loads(library.get("b")[1])
        self.assertEqual((alone.keys(), library.frames("b")), ({"title", "atoms"}, None))
        self.log.write_text("nothing\n")
        with self.assertRaises(SystemExit) as refused:
            self.library(self.log)
        self.assertEqual(refused.exception.code, f"vitrall: {self.log}: {self.log}: not an output of Gaussian")

    def test_open(self):
        library = Library()
        server = start(self.folder, library, Inbox(self.folder / "results"), token="token")
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        record = {"port": server.server_address[1], "token": "token", "url": "URL"}

        def opened(*words) -> tuple[int, str, str]:
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                    mock.patch.object(remote_commands, "find_server", return_value=record):
                code = cli.main(["open", *map(str, words)])
            return code, out.getvalue(), err.getvalue()

        code, out, err = opened(self.log)
        self.assertEqual((code, err, out.startswith("opened a (orbital); ")), (0, "", True), out)
        self.assertOptimization(library, "a")
        self.assertEqual(opened(self.log, self.out),
                         (1, "", "vitrall open: these files make 2 scenes: open them one at a time\n"))
        self.assertEqual(opened("t.parm7", self.log),
                         (1, "", "vitrall open: t.parm7: a topology needs its coordinates or trajectory too\n"))
        self.out.write_text("nothing\n")
        code, out, err = opened(self.out)
        self.assertEqual((code, out), (1, ""))
        self.assertIn(f"{self.out}: not an output of Gaussian", err)
        self.assertEqual(len(library.names()), 1)

    def test_dropped(self):
        drops, library = Drops(), Library()
        self.addCleanup(drops.close)

        def dropped(*files: tuple[str, bytes]) -> tuple[int, dict]:
            body = b"".join(data for _, data in files)
            query = "&".join(f"name={name}&size={len(data)}" for name, data in files)
            return drop_files(drops, library, query, Body(io.BytesIO(body), len(body)), mock.MagicMock(), Events())

        self.assertEqual(dropped(("a.log", self.log.read_bytes()), ("b.OUT", self.out.read_bytes())),
                         (200, {"entries": [{"name": "a", "kind": "orbital"}, {"name": "b", "kind": "orbital"}]}))
        self.assertOptimization(library, "a")
        self.assertEqual(dropped(("a.log", b"nothing\n")), (400, {"error": "a.log: not an output of Gaussian"}))


if __name__ == "__main__":
    unittest.main()
