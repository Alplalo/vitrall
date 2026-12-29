"""The steps of an optimization in a Gaussian checkpoint: read, in the JSON of the scene, and served as frames."""
import json
import unittest
import urllib.error
import urllib.request
from unittest import mock

import numpy as np

from test_fchk import WATER, CheckpointCase, field
from vitrall import entries
from vitrall.readers import orbitals
from vitrall.readers.fchk import read_fchk
from vitrall.server import Inbox, Library, start

HERE = read_fchk(WATER).positions
SCALES = [1.3, 1.2, 1.1, 1.05, 1.0]  # of each geometry over water's own, the last
ENERGIES = [-75.81234, -75.90001, -75.98765, -76.00012, -76.01051]
# Its bonds are half made in the first geometry alone (an O-H bond is one under 1.1155 Å).
STEPS = {"energies": ENERGIES, "bonds": [[0, {"bonds": [], "partial": [0, 1, 0, 2]}], [1, {"bonds": [0, 1, 0, 2]}]]}
FIRST = f"Opt point {1:7d} "
PER = "Optimization Num results per geometry"


def optimization(*points: tuple[list[float], list[float]], each: int = 2) -> str:
    """Water's checkpoint with an optimization of these points, each its energies and its scales over water; `each`
    results of a geometry, the energy first."""
    text = WATER.read_text() + field(PER, each)
    for k, (energies, scales) in enumerate(points, 1):
        results = [x for energy in energies for x in [energy, *[0.5] * (each - 1)]]
        text += field(f"Opt point {k:7d} Results for each geome", results)
        text += field(f"Opt point {k:7d} Geometries", [x * s for s in scales for x in HERE.ravel().tolist()])
    return text


class ReadStepsTest(CheckpointCase):
    def assertSteps(self, text: str):
        wave = self.read(text)
        self.assertEqual(wave.steps.frames, len(SCALES))
        self.assertEqual(wave.steps.energies.tolist(), ENERGIES)
        np.testing.assert_allclose(wave.steps.positions, [HERE * s for s in SCALES], atol=1e-7)
        np.testing.assert_allclose(wave.steps.positions[-1], wave.positions, atol=1e-7)

    def test_one_point_or_several(self):
        self.assertSteps(optimization((ENERGIES, SCALES)))
        self.assertSteps(optimization((ENERGIES[:2], SCALES[:2]), (ENERGIES[2:], SCALES[2:])))  # a relaxed scan
        self.assertSteps(optimization((ENERGIES[:4], SCALES[:4]), (ENERGIES[4:], SCALES[4:]), each=3))

    def test_none(self):
        for name, text in (("single point", WATER.read_text()),
                           ("no geometries", WATER.read_text() + field(PER, 0)),
                           ("one geometry", optimization((ENERGIES[-1:], SCALES[-1:]))),
                           ("ends elsewhere", optimization((ENERGIES[:4], SCALES[:4]))),
                           ("ends beside it", optimization((ENERGIES, SCALES[:4] + [1.0002]))),
                           ("an IRC", optimization((ENERGIES, SCALES)).replace("Opt point", "IRC point"))):
            with self.subTest(name):
                self.assertIsNone(self.read(text).steps)

    def test_the_last_geometry_within_its_tolerance(self):
        self.assertEqual(self.read(optimization((ENERGIES, SCALES[:4] + [1.00001]))).steps.frames, 5)

    def test_cut(self):
        text = optimization((ENERGIES, SCALES))
        values = text.index("\n", text.index(FIRST + "Geometries")) + 1
        for end in (values, values + 40, len(text) - 20):
            self.assertRefused(text[:end], f": {FIRST}Geometries: ", "cut or damaged")
        self.assertRefused(text[:text.index(FIRST + "Geometries")], f": {FIRST}Geometries: missing")
        results = text.index("\n", text.index(FIRST + "Results")) + 1
        for end in (results, results + 30):
            self.assertRefused(text[:end], f": {FIRST}Results for each geome: ", "cut or damaged")
        per = text.index(PER)
        for end in (per + 44, per + 50, text.index("\n", per) - 1):  # after its type, and before its number
            self.assertRefused(text[:end], f": {PER}: ", "cut or damaged")
        lines = text[results:].splitlines(keepends=True)
        self.assertRefused(text[:results] + "".join(lines[1:]), f": {FIRST}Results for each geome: ", "cut or damaged")

    def test_fields_that_do_not_agree(self):
        text = optimization((ENERGIES, SCALES))
        head = text[:text.index("Optimization Num")]
        per, places = PER, [x for s in SCALES for x in (HERE * s).ravel().tolist()]
        for name, each, results, geometries in (
                (FIRST + "Geometries", 2, [0.5] * 10, places[:-1]),
                (FIRST + "Results for each geome", 2, [0.5] * 8, places),
                (FIRST + "Results for each geome", 3, [0.5] * 10, places),
                (per, 0, [0.5] * 10, places),
                (per, None, [0.5] * 10, places)):
            with self.subTest(name=name, each=each):
                self.assertRefused(head + ("" if each is None else field(per, each))
                                   + field(FIRST + "Results for each geome", results)
                                   + field(FIRST + "Geometries", geometries), f": {name}: ", "cut or damaged")


class StepsTest(CheckpointCase):
    def test_block_answers_as_a_trajectory(self):
        steps = orbitals.Steps(np.arange(18.0).reshape(3, 2, 3), np.array([-1.0, -2.0, -3.0]))
        self.assertEqual(steps.frames, 3)
        for first, count, there in ((0, 1, 1), (0, 3, 3), (1, 64, 2), (2, 1, 1)):
            positions, times, cells = steps.block(first, count)
            self.assertEqual((positions.dtype, times, cells), (np.float32, None, None))
            np.testing.assert_array_equal(
                positions, (steps.positions[first:first + there] * orbitals.BOHR).astype(np.float32))
        for first in (-1, 3):
            with self.assertRaises(IndexError):
                steps.block(first, 1)
        with self.assertRaises(ValueError):
            steps.block(0, 0)

    def test_the_json_of_the_scene(self):
        plain = orbitals.for_view(self.read(WATER.read_text()))
        self.assertEqual(list(plain), ["title", "grid", "orbitals", "electrons", "atoms", "reference"])
        stepped = orbitals.for_view(self.read(optimization((ENERGIES, SCALES))))
        self.assertEqual(json.loads(json.dumps(stepped)).pop("steps"), STEPS)
        self.assertEqual(json.dumps({k: v for k, v in stepped.items() if k != "steps"}), json.dumps(plain))
        # Its bonds the same all along, they are not said again.
        still = orbitals.for_view(self.read(optimization((ENERGIES[2:], SCALES[2:]))))
        self.assertEqual(json.dumps(still["steps"]), json.dumps({"energies": ENERGIES[2:]}))


class ServedStepsTest(CheckpointCase):
    def setUp(self):
        super().setUp()
        self.reads = []

        def read(path):
            self.reads.append(path)
            return read_fchk(path)

        patched = mock.patch.dict(entries.ORBITAL_READERS, {".fchk": read})
        patched.start()
        self.addCleanup(patched.stop)
        self.library = Library()
        self.library.add("still", "structure", lambda: b"VTRL...")
        for name, text in (("opt", optimization((ENERGIES, SCALES))), ("plain", WATER.read_text())):
            entries.add_entry(self.library, "orbital", name, [str(self.file(text, f"{name}.fchk"))])
        server = start(self.folder, self.library, Inbox(self.folder / "results"))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.base = f"http://127.0.0.1:{server.server_address[1]}"

    def get(self, path: str):
        try:
            with urllib.request.urlopen(self.base + path) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()

    def test_frames(self):
        for first, count, there in ((0, 64, 5), (3, 1, 1), (4, 64, 1)):
            status, headers, body = self.get(f"/api/frames/opt?start={first}&count={count}")
            self.assertEqual((status, headers["Content-Type"], headers["X-Vitrall-Frames"]),
                             (200, "application/octet-stream", str(there)))
            self.assertEqual((headers["X-Vitrall-Times"], headers["X-Vitrall-Cells"]), (None, None))
            want = np.array([HERE * s for s in SCALES[first:first + there]]) * orbitals.BOHR
            np.testing.assert_allclose(np.frombuffer(body, "<f4").reshape(want.shape), want, atol=1e-6)
        scene = json.loads(self.get("/api/scene/opt")[2])
        self.assertEqual(scene["steps"], STEPS)
        self.assertEqual(np.float32(scene["atoms"]["positions"]).tolist(), np.frombuffer(body, "<f4").tolist())
        self.assertEqual(len(self.reads), 1)  # for the scene and every frame

    def test_bad_requests(self):
        for query in ("start=5&count=1", "start=0&count=65", "start=0&count=0", "start=-1&count=1", ""):
            self.assertEqual(self.get(f"/api/frames/opt?{query}")[0], 400, query)
        for name in ("plain", "still", "nothing"):
            status, _, body = self.get(f"/api/frames/{name}?start=0&count=1")
            self.assertEqual((status, json.loads(body)), (404, {"error": "no such trajectory"}), name)
        self.assertNotIn("steps", json.loads(self.get("/api/scene/plain")[2]))

    def test_the_library(self):
        self.assertEqual(self.library.frames("opt").frames, 5)
        self.assertFalse(self.library.is_trajectory("opt"))
        for name in ("plain", "still", "nothing"):
            self.assertIsNone(self.library.frames(name))
        self.assertIsNone(self.library.trajectory("opt"))
        run = object()
        self.library.add_trajectory("run", lambda: (None, run))
        self.assertIs(self.library.frames("run"), run)
        served = Library()
        served.take(self.library)  # what was read goes with it
        self.assertEqual(served.frames("opt").frames, 5)
        self.assertEqual(len(self.reads), 2)
        served.remove("opt")
        self.assertIsNone(served.frames("opt"))

    def test_an_entry_taken_before_it_is_read_is_read_once(self):
        for first, second in (("get", "frames"), ("frames", "get")):
            with self.subTest(first):
                staged, served = Library(), Library()
                entries.add_entry(staged, "orbital", "opt", [str(self.folder / "opt.fchk")])
                served.take(staged)
                self.reads.clear()
                getattr(served, first)("opt")
                getattr(served, second)("opt")
                self.assertEqual(len(self.reads), 1)
                self.assertEqual(json.loads(served.get("opt")[1])["steps"], STEPS)
                self.assertEqual(served.frames("opt").frames, 5)


if __name__ == "__main__":
    unittest.main()
