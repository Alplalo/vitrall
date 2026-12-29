"""What the words of a shell line become (typed.py): the library of the options, and a command mistyped."""
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from helpers import ATOMS, BONDS, BONDS_H, RESIDUES, XYZ, write_parm7, write_rst7, write_trajectory
from test_cli import temporary_folder
from vitrall import cli, scene, typed

DATA = Path(__file__).parent / "data"


class LibraryTest(unittest.TestCase):
    def parse(self, *args):
        parser = cli.argparse.ArgumentParser()
        cli._common(parser)
        return parser.parse_args(list(args))

    def test_structures_orbitals_and_tiles(self):
        folder = Path(tempfile.mkdtemp())
        write_parm7(folder / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        write_rst7(folder / "t.rst7", XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        library = typed.library_from(self.parse("--structure", f"tiny={folder / 't.parm7'},{folder / 't.rst7'}",
                                                "--orbital", f"water={DATA / 'water_631gss_cart.molden'}", "--tile", "2"))
        self.assertEqual(library.names(), [{"name": "tiny", "kind": "structure"},
                                           {"name": "tiny_x2", "kind": "structure"},
                                           {"name": "water", "kind": "orbital"}])
        self.assertEqual(scene.decode(library.get("tiny_x2")[1])[0]["atoms"], 12)
        self.assertIn("HOMO", [o["label"] for o in json.loads(library.get("water")[1])["orbitals"]])

    def test_single_file_structures(self):
        entries = DATA / "pdb"
        library = typed.library_from(self.parse("--structure", f"lyso={entries / '2VB1.cif'}",
                                                "--structure", f"cage={entries / '1L2Y.pdb'}", "--tile", "2"))
        self.assertEqual(library.names(), [{"name": "lyso", "kind": "structure"},
                                           {"name": "lyso_x2", "kind": "structure"},
                                           {"name": "cage", "kind": "structure"},
                                           {"name": "cage_x2", "kind": "structure"}])
        header, arrays = scene.decode(library.get("lyso")[1])
        self.assertEqual(header["atoms"], 2203)
        self.assertGreater(header["bonds"], 2000)
        self.assertEqual(scene.decode(library.get("cage_x2")[1])[0]["atoms"], 2 * 304)
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--structure", "name=a-file.xyz"))

    def test_trajectories(self):
        folder = Path(tempfile.mkdtemp())
        write_parm7(folder / "t.parm7", ATOMS, RESIDUES, BONDS_H, BONDS)
        frames = np.stack([XYZ + [k, 0.0, 0.0] for k in range(3)]).astype(np.float32)
        write_trajectory(folder / "a.nc", frames, times=[1.0, 2.0, 3.0])
        write_trajectory(folder / "b.nc", frames[:2])
        library = typed.library_from(self.parse("--trajectory", f"a={folder / 't.parm7'},{folder / 'a.nc'}",
                                                "--trajectory", f"b={folder / 't.parm7'},{folder / 'b.nc'}"))
        self.assertEqual(library.names(), [{"name": "a", "kind": "trajectory"}, {"name": "b", "kind": "trajectory"}])
        header, arrays = scene.decode(library.get("a")[1])
        self.assertEqual(header["trajectory"], {"frames": 3, "time": 1.0})
        np.testing.assert_array_equal(arrays["positions"], frames[0])
        self.assertEqual(library.trajectory("b").frames, 2)
        np.testing.assert_array_equal(library.trajectory("b").positions(1, 1), frames[1:2])

    def test_poses(self):
        folder = DATA / "poses"
        library = typed.library_from(self.parse(
            "--poses", f"dock={folder / '3PTB_receptor.pdbqt'},{folder / 'benzamidine_vina_out.pdbqt'}",
            "--poses", f"lib={folder / 'benzamidine_poses_v3000.sdf'}",
            "--poses", f"mol={folder / 'benzamidine_poses.mol2'}"))
        self.assertEqual(library.names(), [{"name": "dock", "kind": "poses"}, {"name": "lib", "kind": "poses"},
                                           {"name": "mol", "kind": "poses"}])
        header = scene.decode(library.get("dock")[1])[0]
        self.assertEqual((header["atoms"], header["poses"]), (2005, {"count": 9, "receptor": True}))
        header = scene.decode(library.get("lib")[1])[0]
        self.assertEqual((header["atoms"], header["poses"]), (18, {"count": 9, "receptor": False}))
        found, receptor = library.poses("dock")
        self.assertTrue(receptor)
        self.assertEqual([pose.title for pose in found], [f"benzamidine_vina_out model {k}" for k in range(1, 10)])
        found, receptor = library.poses("mol")
        self.assertFalse(receptor)
        self.assertEqual([pose.structure.atom_count for pose in found], [18] * 9)
        self.assertIsNone(library.poses("nothing"))

    def test_bad_poses(self):
        for value in ("bad=a.pdb,b.sdf,c.sdf", "bad=a.pdb,b.sdf,", "bad=", "bad=,poses.sdf", "bad=receptor.pdb,",
                      "bad=poses.xyz", "bad=poses", "bad=poses.pdb", "bad=receptor.xyz,poses.sdf",
                      "bad=receptor,poses.sdf", "bad=receptor.pdb,poses.cif"):
            with self.assertRaises(SystemExit, msg=value) as refused:
                typed.library_from(self.parse("--poses", value))
            self.assertTrue(str(refused.exception.code).startswith("--poses bad: "), refused.exception.code)
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--poses", "no-equals-sign"))

    def test_bad_arguments(self):
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--structure", "no-equals-sign"))
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--structure", "name=only-a-topology.parm7"))
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--trajectory", "no-equals-sign"))
        with self.assertRaises(SystemExit):
            typed.library_from(self.parse("--trajectory", "name=only-a-topology.parm7"))

    def test_names_from_the_files(self):
        folder = temporary_folder(self)
        topology, restart, netcdf = folder / "t.parm7", folder / "start.rst7", folder / "md.part1.nc"
        write_parm7(topology, ATOMS, RESIDUES, BONDS_H, BONDS)
        write_rst7(restart, XYZ, [30.0, 30.0, 30.0, 90.0, 90.0, 90.0])
        write_trajectory(netcdf, np.stack([XYZ, XYZ]).astype(np.float32))
        poses = DATA / "poses"
        library = typed.library_from(self.parse(
            "--poses", f"{poses / '3PTB_receptor.pdbqt'},{poses / 'benzamidine_vina_out.pdbqt'}",
            "--poses", str(poses / "benzamidine_poses.mol2"),
            "--orbital", str(DATA / "water_631gss_cart.molden"),
            "--trajectory", f"{topology},{netcdf}",
            "--structure", f"{topology},{restart}", "--structure", str(DATA / "pdb" / "1L2Y.pdb")))
        self.assertEqual([(e["name"], e["kind"]) for e in library.names()],
                         [("start", "structure"), ("1L2Y", "structure"), ("md", "trajectory"),
                          ("water_631gss_cart", "orbital"), ("benzamidine_vina_out", "poses"),
                          ("benzamidine_poses", "poses")])
        self.assertEqual(library._built, {})  # an option's entry is built when first asked for
        for entry in library.names():
            library.get(entry["name"])

    def test_names_given_are_reserved_first(self):
        folder = temporary_folder(self)
        pdb =(DATA / "pdb" / "1L2Y.pdb").read_bytes()
        for name in ("a.pdb", "x_x2.pdb", "b=c.pdb"):
            (folder / name).write_bytes(pdb)
        a = folder / "a.pdb"

        def names(*args):
            return [entry["name"] for entry in typed.library_from(self.parse(*args)).names()]

        self.assertEqual(names("--structure", str(a), "--structure", str(a), "--structure", f"a={a}"),
                         ["a_2", "a_3", "a"])
        self.assertEqual(names("--structure", str(a), "--poses", "a=poses.sdf"), ["a_2", "a"])  # whatever the option
        self.assertEqual(names("--structure", f"x={a}", "--structure", str(folder / "x_x2.pdb"), "--tile", "2"),
                         ["x", "x_x2", "x_x2_2", "x_x2_2_x2"])
        self.assertEqual(names("--structure", f"x={a}", "--structure", str(folder / "x_x2.pdb")), ["x", "x_x2"])
        self.assertEqual(names("--structure", f"x={a}", "--structure", f"x={folder / 'x_x2.pdb'}"), ["x"])
        self.assertEqual(names("--structure", f"eq={folder / 'b=c.pdb'}"), ["eq"])  # split at the first '='

    def test_errors_of_options_without_a_name(self):
        for option, value, start in (("structure", "a/one.xyz", "--structure one: give FILE"),
                                     ("trajectory", "t.parm7", "--trajectory t: give TOPOLOGY,TRAJECTORY"),
                                     ("poses", "r.pdb,p.cif", "--poses p: p.cif: unsupported extension '.cif'"),
                                     ("structure", "=a.pdb", "--structure : invalid scene name ''")):
            with self.subTest(value=value), self.assertRaises(SystemExit) as refused:
                typed.library_from(self.parse(f"--{option}", value))
            self.assertTrue(refused.exception.code.startswith(start), refused.exception.code)


class FindFilesTest(unittest.TestCase):
    def test_a_mistyped_shortcut(self):
        with self.assertRaises(SystemExit) as ended:
            typed.find_files(["shortcu"], "shortcu")
        self.assertEqual(ended.exception.code, "vitrall: shortcu: no such file (did you mean the command 'shortcut'?)")


if __name__ == "__main__":
    unittest.main()
