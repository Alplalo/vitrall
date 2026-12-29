"""Entries added by option, from files or at runtime: entries.add_entry, infer_kind, default_name, group and
add_files, Library.remove, and POST /api/library on a server started with a token."""
import http.client
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_parm7, write_rst7, write_trajectory
from vitrall import cli, entries, readers, scene, typed
from vitrall.readers.orbitals import Steps
from vitrall.server import Inbox, Library, start

DATA = Path(__file__).parent / "data"
PDB = DATA / "pdb"
POSES = DATA / "poses"
MOLDEN = DATA / "water_631gss_cart.molden"
TOKEN = "library-token_0123456789abcdef"


def amber_files(folder: Path) -> tuple[Path, Path, Path]:
    """A topology, its restart and a three-frame NetCDF trajectory, written in folder."""
    write_parm7(folder / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
    write_rst7(folder / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
    frames = np.stack([XYZ + [k, 0.0, 0.0] for k in range(3)]).astype(np.float32)
    write_trajectory(folder / "t.nc", frames, times=[1.0, 2.0, 3.0])
    return folder / "t.parm7", folder / "t.rst7", folder / "t.nc"


def run_pieces(folder: Path) -> list[str]:
    """A run of four frames at 1, 2, 3 and 4 ps in run_md1.x (two), run_md2.x and run_md10.x, written in folder: their
    paths in the order of a shell's `*`."""
    frames = np.stack([XYZ + [k, 0.0, 0.0] for k in range(4)]).astype(np.float32)
    for number, k in ((1, slice(0, 2)), (2, slice(2, 3)), (10, slice(3, 4))):
        write_trajectory(folder / f"run_md{number}.x", frames[k], times=np.array([1.0, 2.0, 3.0, 4.0])[k])
    return [str(folder / f"run_md{number}.x") for number in (1, 10, 2)]


def temporary_folder(test: unittest.TestCase) -> Path:
    folder = tempfile.TemporaryDirectory()
    test.addCleanup(folder.cleanup)
    return Path(folder.name)


class AddEntryTest(unittest.TestCase):
    def setUp(self):
        self.folder = temporary_folder(self)
        self.topology, self.restart, self.netcdf = amber_files(self.folder)

    def test_structure_from_one_file(self):
        library = Library()
        entries.add_entry(library, "structure", "cage", [str(PDB / "1L2Y.pdb")])
        self.assertEqual(library.names(), [{"name": "cage", "kind": "structure"}])
        self.assertEqual(scene.decode(library.get("cage")[1])[0]["atoms"], 304)

    def test_structure_tiled(self):
        library = Library()
        entries.add_entry(library, "structure", "cage", [str(PDB / "1L2Y.pdb")], tile=2)
        self.assertEqual(library.names(), [{"name": "cage", "kind": "structure"},
                                           {"name": "cage_x2", "kind": "structure"}])
        self.assertEqual(scene.decode(library.get("cage_x2")[1])[0]["atoms"], 2 * 304)
        for tile in (0, 1):
            library = Library()
            entries.add_entry(library, "structure", "cage", [str(PDB / "1L2Y.cif")], tile=tile)
            self.assertEqual(library.names(), [{"name": "cage", "kind": "structure"}])

    def test_structure_from_amber_files(self):
        library = Library()
        entries.add_entry(library, "structure", "tiny", [str(self.topology), str(self.restart)], tile=2)
        self.assertEqual([e["name"] for e in library.names()], ["tiny", "tiny_x2"])
        self.assertEqual(scene.decode(library.get("tiny")[1])[0]["atoms"], 6)
        self.assertEqual(scene.decode(library.get("tiny_x2")[1])[0]["atoms"], 12)

    def test_trajectory(self):
        library = Library()
        entries.add_entry(library, "trajectory", "run", [str(self.topology), str(self.netcdf)], tile=2)
        self.assertEqual(library.names(), [{"name": "run", "kind": "trajectory"}])
        header = scene.decode(library.get("run")[1])[0]
        self.assertEqual(header["trajectory"], {"frames": 3, "time": 1.0})
        self.assertEqual(library.trajectory("run").frames, 3)

    def test_orbital(self):
        library = Library()
        entries.add_entry(library, "orbital", "water", [str(MOLDEN)], tile=2)
        self.assertEqual(library.names(), [{"name": "water", "kind": "orbital"}])
        self.assertIn("HOMO", [o["label"] for o in json.loads(library.get("water")[1])["orbitals"]])

    def test_poses(self):
        library = Library()
        entries.add_entry(library, "poses", "dock",
                          [str(POSES / "3PTB_receptor.pdbqt"), str(POSES / "benzamidine_vina_out.pdbqt")])
        entries.add_entry(library, "poses", "lib", [str(POSES / "benzamidine_poses_v2000.sdf")])
        self.assertEqual(library.names(), [{"name": "dock", "kind": "poses"}, {"name": "lib", "kind": "poses"}])
        header = scene.decode(library.get("dock")[1])[0]
        self.assertEqual((header["atoms"], header["poses"]), (2005, {"count": 9, "receptor": True}))
        header = scene.decode(library.get("lib")[1])[0]
        self.assertEqual((header["atoms"], header["poses"]), (18, {"count": 9, "receptor": False}))

    def test_errors(self):
        structures = ", ".join(readers.suffixes("structure"))
        poses = ", ".join(readers.suffixes("poses"))
        cases = [
            ("structure", ["a-file.xyz"], f"give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES; a-file.xyz: "
                                          f"unsupported extension '.xyz'; supported: {structures}"),
            ("structure", ["noext"], f"give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES; noext: "
                                     f"unsupported extension '(none)'; supported: {structures}"),
            ("structure", ["t.parm7", ""], "give TOPOLOGY,COORDINATES"),
            ("structure", [], "give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES"),
            ("structure", ["a", "b", "c"], "give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES"),
            ("trajectory", ["t.parm7"], "give TOPOLOGY,TRAJECTORY"),
            ("trajectory", ["t.parm7", ""], "give TOPOLOGY,TRAJECTORY"),
            ("trajectory", ["t.parm7", "a.x", ""], "give TOPOLOGY,TRAJECTORY"),
            ("orbital", ["a.molden", "b.molden"], "give MOLDEN, FCHK or GBW"),
            ("orbital", [], "give MOLDEN, FCHK or GBW"),
            ("poses", ["a.pdb", "b.sdf", "c.sdf"], "give POSES or RECEPTOR,POSES, not 3 paths"),
            ("poses", [], "give POSES or RECEPTOR,POSES, not 0 paths"),
            ("poses", [""], "give POSES or RECEPTOR,POSES; a path is empty"),
            ("poses", ["", "poses.sdf"], "give POSES or RECEPTOR,POSES; a path is empty"),
            ("poses", ["receptor.pdb", ""], "give POSES or RECEPTOR,POSES; a path is empty"),
            ("poses", ["poses.xyz"], f"poses.xyz: unsupported extension '.xyz' for poses; supported: {poses}"),
            ("poses", ["poses"], f"poses: unsupported extension '(none)' for poses; supported: {poses}"),
            ("poses", ["poses.pdb"], f"poses.pdb: unsupported extension '.pdb' for poses; supported: {poses}"),
            ("poses", ["receptor.pdb", "poses.cif"],
             f"poses.cif: unsupported extension '.cif' for poses; supported: {poses}"),
            ("poses", ["receptor.xyz", "poses.sdf"],
             f"the receptor: receptor.xyz: unsupported extension '.xyz'; supported: {structures}"),
            ("poses", ["receptor", "poses.sdf"],
             f"the receptor: receptor: unsupported extension '(none)'; supported: {structures}"),
        ]
        for kind, paths, message in cases:
            with self.subTest(kind=kind, paths=paths):
                library = Library()
                with self.assertRaises(ValueError) as refused:
                    entries.add_entry(library, kind, "bad", paths)
                self.assertEqual(str(refused.exception), message)
                self.assertEqual(library.names(), [])
        with self.assertRaises(ValueError):
            entries.add_entry(Library(), "plan", "bad", ["a.json"])

    def test_cli_messages_are_the_entry_messages_with_the_option(self):
        parser = cli.argparse.ArgumentParser()
        cli._common(parser)
        for option, value, paths in (("structure", "a-file.xyz", ["a-file.xyz"]),
                                     ("structure", "t.parm7,", ["t.parm7", ""]),
                                     ("trajectory", "t.parm7", ["t.parm7"]),
                                     ("poses", "a.pdb,b.sdf,c.sdf", ["a.pdb", "b.sdf", "c.sdf"]),
                                     ("poses", "receptor.xyz,poses.sdf", ["receptor.xyz", "poses.sdf"])):
            with self.subTest(option=option, value=value):
                with self.assertRaises(ValueError) as expected:
                    entries.add_entry(Library(), option, "bad", paths)
                with self.assertRaises(SystemExit) as refused:
                    typed.library_from(parser.parse_args([f"--{option}", f"bad={value}"]))
                self.assertEqual(refused.exception.code, f"--{option} bad: {expected.exception}")

    def test_cli_invalid_scene_name(self):
        parser = cli.argparse.ArgumentParser()
        cli._common(parser)
        for name, why in (("run 1", "invalid scene name 'run 1'"),
                          ("fig.Vitrall", "a scene cannot be called fig.Vitrall: a session's scene is")):
            with self.subTest(name=name), self.assertRaises(SystemExit) as refused:
                typed.library_from(parser.parse_args(["--structure", f"{name}={PDB / '1L2Y.pdb'}"]))
            self.assertEqual(refused.exception.code, f"--structure {name}: {why}")


class InferAndNameTest(unittest.TestCase):
    def test_infer_kind(self):
        for paths, kind in ((["/a/t.parm7", "/a/run.nc"], "trajectory"),
                            (["/a/t.parm7", "/a/run.NCDF"], "trajectory"),
                            (["/a/t.parm7", "/a/run.ncdf"], "trajectory"),
                            (["/a/receptor.pdbqt", "/a/out.pdbqt"], "poses"),
                            (["/a/receptor.pdb", "/a/out.SDF"], "poses"),
                            (["/a/receptor.pdb", "/a/out.mol2"], "poses"),
                            (["/a/receptor.pdb", "/a/out.mol"], "poses"),
                            (["/a/t.parm7", "/a/t.rst7"], "structure"),
                            (["/a/t.prmtop", "/a/t.inpcrd"], "structure"),
                            (["/a/t.parm7", "/a/t"], "structure"),
                            (["/a/out.sdf"], "poses"),
                            (["/a/out.PDBQT"], "poses"),
                            (["/a/out.mol2"], "poses"),
                            (["/a/water.molden"], "orbital"),
                            (["/a/water.MOLDEN"], "orbital"),
                            (["/a/1L2Y.pdb"], "structure"),
                            (["/a/1L2Y.cif"], "structure"),
                            (["/a/run.nc"], "structure"),
                            (["/a/noext"], "structure")):
            with self.subTest(paths=paths):
                self.assertEqual(entries.infer_kind(paths), kind)

    def test_default_name(self):
        for paths, taken, name in ((["/a/1L2Y.pdb"], set(), "1L2Y"),
                                   (["/a/t.parm7", "/b/run.part1.nc"], set(), "run"),
                                   (["/a/my file (2).pdb"], set(), "my_file__2_"),
                                   (["/a/café.pdb"], set(), "caf_"),
                                   (["/a/x-y_z.pdb"], set(), "x-y_z"),
                                   (["/a/.hidden"], set(), "scene"),
                                   (["/a/.pdb"], {"scene"}, "scene_2"),
                                   (["/a/1L2Y.pdb"], {"1L2Y"}, "1L2Y_2"),
                                   (["/a/1L2Y.pdb"], {"1L2Y", "1L2Y_2", "1L2Y_3"}, "1L2Y_4"),
                                   (["/a/1L2Y.pdb"], {"1L2Y_2"}, "1L2Y"),
                                   (["/a/" + "b" * 100 + ".pdb"], set(), "b" * 80),
                                   (["/a/" + "b" * 80 + ".pdb"], {"b" * 80}, "b" * 78 + "_2"),
                                   (["/a/" + "b" * 80 + ".pdb"], {"b" * 80, "b" * 78 + "_2"}, "b" * 78 + "_3"),
                                   (["/a/" + "b" * 80 + ".pdb"], {"b" * 80} | {"b" * 78 + f"_{k}" for k in range(2, 10)},
                                    "b" * 77 + "_10")):
            with self.subTest(paths=paths, taken=taken):
                self.assertEqual(entries.default_name(paths, taken), name)


RECEPTOR = str(POSES / "3PTB_receptor.pdbqt")
VINA = str(POSES / "benzamidine_vina_out.pdbqt")


class GroupTest(unittest.TestCase):
    """entries.group: only a .pdbqt is read, so the other paths need not exist."""

    def test_entries(self):
        ligand = temporary_folder(self) / "ligand.pdbqt"  # as Meeko writes a ligand to dock
        ligand.write_text("REMARK SMILES C\nROOT\nENDROOT\nTORSDOF 0\n")
        for paths, expected in (
                ([], []),
                # An entry each.
                (["a.pdb"], [["a.pdb"]]),
                (["a.pdb", "b.cif"], [["a.pdb"], ["b.cif"]]),
                (["a.pdb", "./a.pdb"], [["a.pdb"], ["./a.pdb"]]),
                (["a.pdb", "w.MOLDEN"], [["a.pdb"], ["w.MOLDEN"]]),
                (["w.molden", "b.sdf"], [["w.molden"], ["b.sdf"]]),
                (["a.sdf", "b.mol2"], [["a.sdf"], ["b.mol2"]]),
                ([RECEPTOR], [[RECEPTOR]]),
                # A topology with its coordinates, wherever it stands; the pair stands where the coordinates do.
                (["t.parm7", "t.rst7"], [["t.parm7", "t.rst7"]]),
                (["t.rst7", "t.parm7"], [["t.parm7", "t.rst7"]]),
                (["T.PRMTOP", "MD.NC"], [["T.PRMTOP", "MD.NC"]]),
                (["t.top", "restart"], [["t.top", "restart"]]),
                (["t.parm7", "step7.800"], [["t.parm7", "step7.800"]]),
                (["t.parm7", "a.nc", "b.nc"], [["t.parm7", "a.nc"], ["t.parm7", "b.nc"]]),
                (["a.nc", "x.pdb", "b.nc", "t.parm7"], [["t.parm7", "a.nc"], ["x.pdb"], ["t.parm7", "b.nc"]]),
                (["t.parm7", "x.pdb", "a.nc"], [["x.pdb"], ["t.parm7", "a.nc"]]),
                (["t.parm7", "t.rst7", "u.parm7", "u.rst7", "u.nc"],
                 [["t.parm7", "t.rst7"], ["u.parm7", "u.rst7"], ["u.parm7", "u.nc"]]),
                # A receptor and docking poses, the two files given.
                (["r.pdb", "p.sdf"], [["r.pdb", "p.sdf"]]),
                (["p.SDF", "r.PDB"], [["r.PDB", "p.SDF"]]),
                (["p.mol2", "r.mmcif"], [["r.mmcif", "p.mol2"]]),
                ([RECEPTOR, VINA], [[RECEPTOR, VINA]]),
                ([VINA, RECEPTOR], [[RECEPTOR, VINA]]),
                (["r.ent", VINA], [["r.ent", VINA]]),
                ([RECEPTOR, "p.sdf"], [[RECEPTOR, "p.sdf"]]),
                ([RECEPTOR, str(ligand)], [[RECEPTOR, str(ligand)]]),
                ([RECEPTOR, "r.pdb"], [[RECEPTOR], ["r.pdb"]]),
                ([RECEPTOR, RECEPTOR], [[RECEPTOR], [RECEPTOR]]),
                ([VINA, "p.sdf"], [[VINA], ["p.sdf"]]),
                (["r.pdb", "p.sdf", "q.sdf"], [["r.pdb"], ["p.sdf"], ["q.sdf"]])):
            with self.subTest(paths=paths):
                self.assertEqual(entries.group(paths), expected)

    def test_refusals(self):
        supported = (".pdb, .ent, .cif, .mmcif, .sdf, .mol, .mol2, .pdbqt, .xyz, .log, .out, .molden, .fchk, .fch, "
                     ".gbw, or a topology (.parm7, .prmtop, .top) with its restart or trajectory")
        for paths, message in (
                (["md.nc"], "md.nc: give its topology too (.parm7, .prmtop or .top)"),
                (["a.pdb", "T.RST7"], "T.RST7: give its topology too (.parm7, .prmtop or .top)"),
                (["a/notes.TXT"], f"a/notes.TXT: unsupported extension '.txt'; supported: {supported}"),
                (["restart", "md.nc"], f"restart: unsupported extension '(none)'; supported: {supported}"),
                (["md.nc", "t.parm7", "u.parm7"], "md.nc: give its topology before it"),
                (["t.parm7"], "t.parm7: a topology needs its coordinates or trajectory too"),
                (["t.parm7", "a.pdb"], "t.parm7: a topology needs its coordinates or trajectory too"),
                (["t.parm7", "u.parm7", "u.nc", "v.top"],
                 "t.parm7: a topology needs its coordinates or trajectory too")):
            with self.subTest(paths=paths):
                with self.assertRaises(entries.EntryError) as refused:
                    entries.group(paths)
                self.assertEqual(str(refused.exception), message)

    def test_each_suffix_of_coordinates(self):
        for suffix in (".rst7", ".rst", ".restrt", ".inpcrd", ".crd", ".ncrst", ".nc", ".ncdf"):
            with self.subTest(suffix=suffix), self.assertRaises(entries.EntryError) as refused:
                entries.group([f"x{suffix}"])
            self.assertIn("give its topology too", str(refused.exception))


class AddFilesTest(unittest.TestCase):
    def setUp(self):
        self.folder = temporary_folder(self)
        self.library = Library()

    def file(self, name: str, text: str) -> str:
        (self.folder / name).write_text(text)
        return str(self.folder / name)

    def header(self, name: str) -> dict:
        return scene.decode(self.library.get(name)[1])[0]

    def test_each_kind_is_built(self):
        topology, restart, netcdf = map(str, amber_files(self.folder))
        for name, paths, kind in (("cage", [str(PDB / "1L2Y.pdb")], "structure"),
                                  ("tiny", [topology, restart], "structure"),
                                  ("run", [topology, netcdf], "trajectory"),
                                  ("water", [str(MOLDEN)], "orbital"),
                                  ("dock", [RECEPTOR, VINA], "poses"),
                                  ("lib", [VINA], "poses")):
            with self.subTest(name=name):
                self.assertEqual(entries.add_files(self.library, name, paths), kind)
                self.assertEqual(self.library.names()[-1], {"name": name, "kind": kind})
                self.assertIn(name, self.library._built)
        self.assertEqual(self.header("dock")["poses"], {"count": 9, "receptor": True})
        self.assertEqual(self.header("lib")["poses"], {"count": 9, "receptor": False})
        self.assertEqual(self.header("run")["trajectory"]["frames"], 3)

    def test_one_pose_is_a_structure(self):
        vina = Path(VINA).read_text()
        sdf = (POSES / "benzamidine_poses_v2000.sdf").read_text()
        mol2 = (POSES / "benzamidine_poses.mol2").read_text()
        marker = "@<TRIPOS>MOLECULE"
        for name, path, atoms in (
                ("vina", self.file("one.pdbqt", vina[:vina.index("ENDMDL")] + "ENDMDL\n"), None),
                ("receptor", RECEPTOR, 2005),
                ("sdf", self.file("one.sdf", sdf[:sdf.index("$$$$")] + "$$$$\n"), 18),
                ("mol2", self.file("one.mol2", marker + mol2.split(marker)[1]), 18)):
            with self.subTest(name=name), \
                    mock.patch.object(entries.poses, "read_poses", side_effect=entries.poses.read_poses) as read:
                self.assertEqual(entries.add_files(self.library, name, [path], tile=2), "structure")
                self.assertEqual(self.library.names()[-2:], [{"name": name, "kind": "structure"},
                                                             {"name": f"{name}_x2", "kind": "structure"}])
                header = self.header(name)
                self.assertNotIn("poses", header)
                if atoms is not None:
                    self.assertEqual(header["atoms"], atoms)
                self.assertEqual(self.header(f"{name}_x2")["atoms"], 2 * header["atoms"])
                self.assertEqual(read.call_count, 1)  # the file is read once
                self.assertIsNone(self.library.poses(name))

    def test_one_pose_over_a_receptor_stays_a_docking(self):
        sdf = (POSES / "benzamidine_poses_v2000.sdf").read_text()
        one = self.file("one.sdf", sdf[:sdf.index("$$$$")] + "$$$$\n")
        self.assertEqual(entries.add_files(self.library, "dock", [str(PDB / "3PTB.pdb"), one]), "poses")
        self.assertEqual(self.header("dock")["poses"], {"count": 1, "receptor": True})

    def test_refused_files_leave_nothing(self):
        sdf = (POSES / "benzamidine_poses_v2000.sdf").read_text()
        empty = self.file("empty.pdb", "no atoms here\n")
        for paths, message in (([empty], "no atoms"),
                               ([self.file("empty.cif", "data_x\n_cell.length_a 10\n")], "no atoms"),
                               ([empty, VINA], "no atoms"),
                               ([self.file("first.sdf", "none\n\n\n  0  0  0  0  0\nM  END\n$$$$\n" + sdf)], "no atoms"),
                               ([self.file("broken.sdf", "a molecule\n")], None),
                               ([self.file("broken.molden", "not Molden\n")], None),
                               ([str(self.folder / "missing.pdb")], None)):
            with self.subTest(paths=paths):
                with self.assertRaises(Exception) as refused:
                    entries.add_files(self.library, "bad", paths, tile=2)
                if message is not None:
                    self.assertIsInstance(refused.exception, entries.EntryError)
                    self.assertEqual(str(refused.exception), message)
                self.assertEqual(self.library.names(), [])
                for table in (self.library._built, self.library._pose_sources, self.library._poses_read):
                    self.assertEqual(table, {})


class RemoveTest(unittest.TestCase):
    def test_remove_drops_the_entry_and_what_was_built(self):
        folder = temporary_folder(self)
        topology, _, netcdf = amber_files(folder)
        library = Library()
        entries.add_entry(library, "structure", "cage", [str(PDB / "1L2Y.pdb")])
        entries.add_entry(library, "trajectory", "run", [str(topology), str(netcdf)])
        entries.add_entry(library, "poses", "lib", [str(POSES / "benzamidine_poses.mol2")])
        for name in ("cage", "run", "lib"):
            library.get(name)
        library.trajectory("run")
        self.assertEqual(library.dry("run").tolist(), [3, 4, 5])  # the first residue is water
        self.assertIs(library.dry("run"), library.dry("run"))
        steps = Steps(np.zeros((2, 5, 3)), np.zeros(2))
        library.add_orbital("opt", lambda: (b"{}", steps))
        self.assertEqual(library.dry("opt").tolist(), [0, 1, 2, 3, 4])  # a calculation's scene has no categories
        library.remove("opt")
        library.poses("lib")
        library.remove("run")
        library.remove("lib")
        library.remove("nothing")
        self.assertEqual(library.names(), [{"name": "cage", "kind": "structure"}])
        self.assertIsNone(library.get("run"))
        self.assertIsNone(library.trajectory("run"))
        self.assertFalse(library.is_trajectory("run"))
        self.assertIsNone(library.poses("lib"))
        self.assertFalse(library.is_poses("lib"))
        for table in (library._built, library._openers, library._opened, library._dry, library._pose_sources,
                      library._poses_read):
            self.assertNotIn("run", table)
            self.assertNotIn("lib", table)
        # The name can be given again, to another file.
        entries.add_entry(library, "orbital", "run", [str(MOLDEN)])
        self.assertEqual(library.get("run")[0], "orbital")


class LibraryApiTest(unittest.TestCase):
    def setUp(self):
        self.root = temporary_folder(self)
        web = self.root / "web"
        (web / "static").mkdir(parents=True)
        (web / "dist").mkdir()
        (web / "static" / "index.html").write_text("<!doctype html><title>t</title>")
        (web / "dist" / "app.js").write_text("export {};")
        self.library = Library()
        self.library.add("membrane", "structure", lambda: b"VTRL...")
        self.served = start(web, self.library, Inbox(self.root / "results"), token=TOKEN)
        self.addCleanup(self.served.server_close)
        self.addCleanup(self.served.shutdown)
        self.port = self.served.server_address[1]
        self.files = self.root / "files"
        self.files.mkdir()
        self.topology, self.restart, self.netcdf = amber_files(self.files)

    def ask(self, method: str, path: str, body: bytes | None = None, token: str | None = TOKEN):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        self.addCleanup(conn.close)
        conn.request(method, path, body=body, headers={"X-Vitrall-Token": token} if token is not None else {})
        response = conn.getresponse()
        return response.status, response.getheader("Content-Type"), response.read()

    def post(self, request) -> tuple[int, dict]:
        body = request if isinstance(request, bytes) else json.dumps(request).encode()
        status, kind, answer = self.ask("POST", "/api/library", body)
        self.assertEqual(kind, "application/json")
        return status, json.loads(answer)

    def scenes(self) -> list[dict]:
        status, _, body = self.ask("GET", "/api/scenes")
        self.assertEqual(status, 200)
        return json.loads(body)

    def scene_header(self, name: str) -> dict:
        status, _, body = self.ask("GET", f"/api/scene/{name}")
        self.assertEqual(status, 200)
        return scene.decode(body)[0]

    def assertUnchanged(self):
        self.assertEqual(self.scenes(), [{"name": "membrane", "kind": "structure"}])

    def test_needs_the_token(self):
        for token in (None, "wrong"):
            status, _, body = self.ask("POST", "/api/library", json.dumps({"paths": [str(MOLDEN)]}).encode(), token)
            self.assertEqual((status, json.loads(body)), (401, {"error": "token required"}))
        self.assertUnchanged()

    def test_structure_with_its_default_name(self):
        path = str(PDB / "1L2Y.pdb")
        self.assertEqual(self.post({"paths": [path]}),
                         (200, {"name": "1L2Y", "kind": "structure", "views": 0, "add": False}))
        self.assertEqual(self.post({"paths": [str(PDB / "1L2Y.cif")]}),
                         (200, {"name": "1L2Y_2", "kind": "structure", "views": 0, "add": False}))
        self.assertEqual(self.scenes(), [{"name": "membrane", "kind": "structure"},
                                         {"name": "1L2Y", "kind": "structure"},
                                         {"name": "1L2Y_2", "kind": "structure"}])
        self.assertEqual(self.scene_header("1L2Y")["atoms"], 304)
        self.assertGreater(self.scene_header("1L2Y_2")["atoms"], 0)

    def test_each_kind_inferred(self):
        cases = (([str(PDB / "3PTB.cif")], "3PTB", "structure"),
                 ([str(self.topology), str(self.restart)], "t", "structure"),
                 ([str(self.topology), str(self.netcdf)], "t_2", "trajectory"),
                 ([str(MOLDEN)], "water_631gss_cart", "orbital"),
                 ([str(POSES / "benzamidine_poses_v3000.sdf")], "benzamidine_poses_v3000", "poses"),
                 ([str(POSES / "3PTB_receptor.pdbqt"), str(POSES / "benzamidine_vina_out.pdbqt")],
                  "benzamidine_vina_out", "poses"))
        for paths, name, kind in cases:
            with self.subTest(paths=paths):
                self.assertEqual(self.post({"paths": paths}),
                                 (200, {"name": name, "kind": kind, "views": 0, "add": False}))
        self.assertEqual(self.scenes(), [{"name": "membrane", "kind": "structure"}]
                         + [{"name": name, "kind": kind} for _, name, kind in cases])
        self.assertEqual(self.scene_header("t")["atoms"], 6)
        self.assertEqual(self.scene_header("t_2")["trajectory"], {"frames": 3, "time": 1.0})
        status, _, body = self.ask("GET", "/api/frames/t_2?start=1&count=2")
        self.assertEqual(status, 200)
        self.assertEqual(len(body), 2 * 6 * 3 * 4)
        status, kind, body = self.ask("GET", "/api/scene/water_631gss_cart")
        self.assertEqual((status, kind), (200, "application/json"))
        self.assertIn("HOMO", [o["label"] for o in json.loads(body)["orbitals"]])
        self.assertEqual(self.scene_header("benzamidine_poses_v3000")["poses"], {"count": 9, "receptor": False})
        self.assertEqual(self.scene_header("benzamidine_vina_out")["poses"], {"count": 9, "receptor": True})
        status, _, body = self.ask("GET", "/api/poses/benzamidine_vina_out")
        self.assertEqual((status, json.loads(body)["count"]), (200, 9))

    def test_a_run_in_pieces(self):
        first, last, second = run_pieces(self.files)
        topology = str(self.topology)
        self.assertEqual(self.post({"paths": [topology, first, second, last]}),
                         (200, {"name": "run_md", "kind": "trajectory", "views": 0, "add": False}))
        self.assertEqual(self.scene_header("run_md")["trajectory"], {"frames": 4, "time": 1.0})
        status, _, body = self.ask("GET", "/api/frames/run_md?start=1&count=64")
        self.assertEqual(status, 200)
        np.testing.assert_array_equal(np.frombuffer(body, "<f4").reshape(3, 6, 3)[:, 0, 0], [1.0, 2.0, 3.0])
        listed = self.scenes()
        # In the order they are given, not that of their numbers.
        status, answer = self.post({"paths": [topology, first, last, second]})
        self.assertEqual(status, 400)
        self.assertTrue(answer["error"].endswith(f": {second}: starts at 3 ps, run_md10.x ends at 4 ps: not the next "
                                                 "piece of a run"), answer)
        self.assertEqual(self.post({"paths": [topology, first, second], "kind": "orbital"}),
                         (400, {"error": "give MOLDEN, FCHK or GBW"}))
        self.assertEqual(self.post({"paths": [topology, first, "run_md2.x"]}),
                         (400, {"error": "run_md2.x: not an absolute path"}))
        self.assertEqual(self.post({"paths": []}),
                         (400, {"error": 'give a JSON object {"paths": [one or more paths, in order]}'}))
        self.assertEqual(self.scenes(), listed)

    def test_kind_and_name_given(self):
        self.assertEqual(self.post({"paths": [str(PDB / "1L2Y.pdb")], "name": "cage", "kind": "structure"}),
                         (200, {"name": "cage", "kind": "structure", "views": 0, "add": False}))
        # A receptor PDBQT read as a structure, not as poses.
        self.assertEqual(self.post({"paths": [str(POSES / "benzamidine_vina_out.pdbqt")], "kind": "structure"}),
                         (200, {"name": "benzamidine_vina_out", "kind": "structure", "views": 0, "add": False}))
        self.assertEqual(self.post({"paths": [str(MOLDEN)], "name": "water.1"}),
                         (200, {"name": "water.1", "kind": "orbital", "views": 0, "add": False}))
        self.assertEqual([e["name"] for e in self.scenes()], ["membrane", "cage", "benzamidine_vina_out", "water.1"])
        self.assertEqual(self.scene_header("cage")["atoms"], 304)
        self.assertNotIn("poses", self.scene_header("benzamidine_vina_out"))

    def test_add_given(self):
        path = str(PDB / "1L2Y.pdb")
        self.assertEqual(self.post({"paths": [path], "name": "cage", "add": True}),
                         (200, {"name": "cage", "kind": "structure", "views": 0, "add": True}))
        self.assertEqual(self.post({"paths": [path], "name": "cage2", "add": False}),
                         (200, {"name": "cage2", "kind": "structure", "views": 0, "add": False}))
        self.assertEqual([e["name"] for e in self.scenes()], ["membrane", "cage", "cage2"])

    def test_invalid_adds(self):
        for add in (None, 0, 1, "true", "", [True], {}, 1.0):
            with self.subTest(add=add):
                self.assertEqual(self.post({"paths": [str(PDB / "1L2Y.pdb")], "add": add}),
                                 (400, {"error": "add must be true or false"}))
        self.assertUnchanged()

    def test_add_in_the_event(self):
        stream = self.library_events()
        path = str(PDB / "1L2Y.pdb")
        self.assertEqual(self.post({"paths": [path], "name": "opened"})[0], 200)
        self.assertEqual(self.post({"paths": [path], "name": "added", "add": True})[0], 200)
        self.assertEqual(self.post({"paths": [path], "name": "kept", "add": False})[0], 200)
        self.assertEqual(self.post({"paths": [path], "add": "yes"})[0], 400)  # a refused body publishes nothing
        self.assertEqual([stream.get(timeout=10) for _ in range(3)],
                         [("library", {"name": "opened", "kind": "structure", "add": False}),
                          ("library", {"name": "added", "kind": "structure", "add": True}),
                          ("library", {"name": "kept", "kind": "structure", "add": False})])

    def library_events(self):
        """A subscription to the server's events, closed at cleanup."""
        stream = self.served.events.subscribe()
        self.addCleanup(stream.close)
        return stream

    def test_taken_names(self):
        path = str(PDB / "1L2Y.pdb")
        self.assertEqual(self.post({"paths": [path], "name": "cage"})[0], 200)
        for name in ("cage", "membrane"):
            with self.subTest(name=name):
                self.assertEqual(self.post({"paths": [path], "name": name}),
                                 (409, {"error": f"a scene named {name} exists"}))
        self.assertEqual([e["name"] for e in self.scenes()], ["membrane", "cage"])

    def test_invalid_names(self):
        for name in ("", "a b", "a/b", "x" * 81, "café", "cage\n", 5, None, ["cage"], "fig.vitrall", "FIG.VITRALL"):
            with self.subTest(name=name):
                status, answer = self.post({"paths": [str(PDB / "1L2Y.pdb")], "name": name})
                self.assertEqual((status, "error" in answer), (400, True))
        self.assertUnchanged()

    def test_invalid_kinds(self):
        for kind in ("plan", "Structure", "", None, 1, ["structure"]):
            with self.subTest(kind=kind):
                status, answer = self.post({"paths": [str(PDB / "1L2Y.pdb")], "kind": kind})
                self.assertEqual(status, 400)
                self.assertIn("error", answer)
        self.assertUnchanged()

    def test_paths_must_be_absolute_and_exist(self):
        missing = str(self.files / "missing.pdb")
        relative = os.path.relpath(PDB / "1L2Y.pdb")
        for paths, error in (([relative], f"{relative}: not an absolute path"),
                             (["1L2Y.pdb"], "1L2Y.pdb: not an absolute path"),
                             ([""], ": not an absolute path"),
                             ([str(self.topology), "t.rst7"], "t.rst7: not an absolute path"),
                             ([missing], f"{missing}: no such file"),
                             ([str(self.files)], f"{self.files}: no such file"),
                             ([str(self.topology), missing], f"{missing}: no such file"),
                             ([missing, "t.rst7"], f"{missing}: no such file"),
                             ([str(self.files / "a\u0000b.pdb")], f"{self.files / 'a'}\u0000b.pdb: no such file")):
            with self.subTest(paths=paths):
                self.assertEqual(self.post({"paths": paths}), (400, {"error": error}))
        self.assertUnchanged()

    def test_add_entry_refusals(self):
        structures = ", ".join(readers.suffixes("structure"))
        for request, error in (({"paths": [str(MOLDEN)], "kind": "structure"},
                                f"give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES; {MOLDEN}: unsupported extension "
                                f"'.molden'; supported: {structures}"),
                               ({"paths": [str(MOLDEN), str(MOLDEN)], "kind": "orbital"}, "give MOLDEN, FCHK or GBW"),
                               ({"paths": [str(self.topology)], "kind": "trajectory"}, "give TOPOLOGY,TRAJECTORY"),
                               ({"paths": [str(self.topology), str(POSES / "benzamidine_poses.mol2")]},
                                f"the receptor: {self.topology}: unsupported extension '.parm7'; "
                                f"supported: {structures}")):
            with self.subTest(request=request):
                self.assertEqual(self.post(request), (400, {"error": error}))
        self.assertUnchanged()

    def test_files_that_do_not_parse_leave_nothing(self):
        garbage = self.files / "broken.molden"
        garbage.write_text("not a Molden file\n")
        bad_topology = self.files / "broken.parm7"
        bad_topology.write_text("not a topology\n")
        bad_netcdf = self.files / "broken.nc"
        bad_netcdf.write_bytes(b"not NetCDF")
        short = self.files / "short.nc"
        write_trajectory(short, np.zeros((2, 3, 3), dtype=np.float32))  # 3 atoms, the topology has 6
        lost = self.files / "lost.nc"  # of a run that blew up
        write_trajectory(lost, np.full((2, 6, 3), np.nan, dtype=np.float32))
        for paths, kind in (([str(garbage)], "orbital"),
                            ([str(bad_topology), str(self.restart)], "structure"),
                            ([str(self.topology), str(bad_netcdf)], "trajectory"),
                            ([str(self.topology), str(lost)], "trajectory"),
                            ([str(self.topology), str(short)], "trajectory")):
            with self.subTest(paths=paths):
                status, answer = self.post({"paths": paths})
                self.assertEqual(status, 400)
                self.assertTrue(answer["error"].startswith(",".join(paths) + ": "), answer)
                self.assertGreater(len(answer["error"]), len(",".join(paths) + ": "))
                self.assertUnchanged()
        status, answer = self.post({"paths": [str(garbage)], "name": "broken"})
        self.assertEqual(status, 400)
        status, _, body = self.ask("GET", "/api/scene/broken")
        self.assertEqual((status, json.loads(body)), (404, {"error": "no such scene"}))
        status, _, body = self.ask("GET", "/api/frames/short?start=0&count=1")
        self.assertEqual(status, 404)
        self.assertEqual(self.library.names(), [{"name": "membrane", "kind": "structure"}])
        for table in (self.library._built, self.library._openers, self.library._opened):
            self.assertEqual(set(table) - {"membrane"}, set())
        # The names are free again.
        self.assertEqual(self.post({"paths": [str(MOLDEN)], "name": "broken"}),
                         (200, {"name": "broken", "kind": "orbital", "views": 0, "add": False}))
        self.assertEqual(self.post({"paths": [str(self.topology), str(self.netcdf)], "name": "short"}),
                         (200, {"name": "short", "kind": "trajectory", "views": 0, "add": False}))

    def test_a_pending_build_is_not_seen(self):
        started, release = threading.Event(), threading.Event()

        def paused(*args, **kwargs):
            started.set()
            self.assertTrue(release.wait(30))
            raise ValueError("refused while paused")

        answers = []
        path = str(PDB / "1L2Y.pdb")
        with mock.patch.object(scene, "encode", paused):
            poster = threading.Thread(target=lambda: answers.append(self.post({"paths": [path], "name": "pending"})))
            poster.start()
            try:
                self.assertTrue(started.wait(30))
                for _ in range(3):
                    self.assertUnchanged()
                    status, _, body = self.ask("GET", "/api/scene/pending")
                    self.assertEqual((status, json.loads(body)), (404, {"error": "no such scene"}))
            finally:
                release.set()
                poster.join(30)
        self.assertEqual(answers, [(400, {"error": f"{path}: refused while paused"})])
        self.assertUnchanged()
        self.assertEqual(self.library.names(), [{"name": "membrane", "kind": "structure"}])

    def test_bad_bodies(self):
        path = str(PDB / "1L2Y.pdb")
        for body in (b"", b"not json", b"\xff\xfe", b"[]", b"null", b'"paths"', json.dumps([path]).encode(),
                     json.dumps({}).encode(), json.dumps({"path": [path]}).encode(),
                     json.dumps({"paths": path}).encode(), json.dumps({"paths": []}).encode(),
                     json.dumps({"paths": [path, path, path]}).encode(), json.dumps({"paths": [1]}).encode(),
                     json.dumps({"paths": [path, None]}).encode(), json.dumps({"paths": {"0": path}}).encode(),
                     b"[" * 100000, f'{{"paths": ["{path}"], "score": NaN}}'.encode(),
                     f'{{"paths": ["{path}"], "score": Infinity}}'.encode(),
                     f'{{"paths": ["{path}"], "score": -Infinity}}'.encode()):
            with self.subTest(body=body[:40]):
                status, answer = self.post(body)
                self.assertEqual(status, 400)
                self.assertIn("error", answer)
        self.assertUnchanged()

    def test_other_routes_unchanged(self):
        status, _, body = self.ask("GET", "/api/library")
        self.assertEqual((status, json.loads(body)), (404, {"error": "not found"}))
        status, _, body = self.ask("POST", "/api/library/x", b"{}")
        self.assertEqual((status, json.loads(body)), (404, {"error": "not found"}))
        status, _, body = self.ask("POST", "/api/report/r", b'{"ok": true}')
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()
