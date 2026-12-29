"""The registry of file readers in vitrall.readers: Reader, register, find, suffixes."""
import argparse
import shutil
import tempfile
import unittest
from pathlib import Path

from vitrall import cli, formats, readers, scene, typed
from vitrall.readers import Reader, find, mmcif, pdb, poses, register, suffixes

DATA = Path(__file__).resolve().parent / "data"
POSES = DATA / "poses"

STRUCTURES = [("PDB", (".pdb", ".ent"), pdb.read_pdb), ("mmCIF", (".cif", ".mmcif"), mmcif.read_mmcif),
              ("SDF", (".sdf", ".mol"), readers.first_pose), ("MOL2", (".mol2",), readers.first_pose),
              ("PDBQT", (".pdbqt",), readers.first_pose)]
POSE_FILES = [("SDF", (".sdf", ".mol"), poses.read_sdf), ("MOL2", (".mol2",), poses.read_mol2),
              ("PDBQT", (".pdbqt",), poses.read_pdbqt)]


class TodayTest(unittest.TestCase):
    def check(self, kind, table):
        for name, extensions, load in table:
            for suffix in extensions:
                for spelled in (suffix, suffix.upper(), suffix[:2].upper() + suffix[2:]):
                    with self.subTest(kind=kind, suffix=spelled):
                        found = find(kind, f"some/dir/file{spelled}")
                        self.assertIsInstance(found, Reader)
                        self.assertEqual((found.name, found.suffixes, found.kind), (name, extensions, kind))
                        self.assertIs(found.load, load)

    def test_structures(self):
        self.check("structure", STRUCTURES)
        self.assertEqual(suffixes("structure"), [".pdb", ".ent", ".cif", ".mmcif", ".sdf", ".mol", ".mol2", ".pdbqt"])

    def test_poses(self):
        self.check("poses", POSE_FILES)
        self.assertEqual(suffixes("poses"), [".sdf", ".mol", ".mol2", ".pdbqt"])

    def test_formats_takes_the_same_readers(self):
        self.assertIs(formats.reader("a.PDB"), pdb.read_pdb)
        self.assertIs(formats.reader("a.mmcif"), mmcif.read_mmcif)
        self.assertIs(formats.reader("a.sdf"), formats.first_pose)
        self.assertIs(formats.first_pose, readers.first_pose)

    def test_reader_is_frozen(self):
        found = find("structure", "a.pdb")
        with self.assertRaises(AttributeError):
            found.name = "other"

    def test_error_text(self):
        structure = ".pdb, .ent, .cif, .mmcif, .sdf, .mol, .mol2, .pdbqt"
        for kind, path, message in (
                ("structure", "a/b.xyz", f"a/b.xyz: unsupported extension '.xyz'; supported: {structure}"),
                ("structure", "noext", f"noext: unsupported extension '(none)'; supported: {structure}"),
                ("poses", "c.PDB", "c.PDB: unsupported extension '.pdb'; supported: .sdf, .mol, .mol2, .pdbqt"),
                ("poses", Path("d.sdf.gz"), "d.sdf.gz: unsupported extension '.gz'; supported: .sdf, .mol, .mol2, .pdbqt")):
            with self.subTest(kind=kind, path=path), self.assertRaises(ValueError) as caught:
                find(kind, path)
            self.assertEqual(str(caught.exception), message)
        with self.assertRaises(ValueError) as caught:
            poses.read_poses("e.cif")
        self.assertEqual(str(caught.exception),
                         "e.cif: unsupported extension '.cif'; supported: .sdf, .mol, .mol2, .pdbqt")
        with self.assertRaises(ValueError) as caught:
            formats.load("f.txt")
        self.assertEqual(str(caught.exception), f"f.txt: unsupported extension '.txt'; supported: {structure}")


class RegisteringTest(unittest.TestCase):
    def setUp(self):
        saved = {kind: dict(table) for kind, table in readers._REGISTRY.items()}

        def restore():
            readers._REGISTRY.clear()
            readers._REGISTRY.update(saved)
        self.addCleanup(restore)
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

    def test_duplicate_suffix_refused(self):
        before = suffixes("structure")
        for clash in ((".pdb",), (".new", ".ent")):
            with self.subTest(clash=clash), self.assertRaises(ValueError):
                register(Reader("Other", clash, "structure", pdb.read_pdb))
        # A refused reader adds none of its suffixes.
        self.assertEqual(suffixes("structure"), before)
        with self.assertRaises(ValueError):
            find("structure", "a.new")
        with self.assertRaises(ValueError):
            register(Reader("Again", (".mol2",), "poses", poses.read_mol2))
        # The same suffix under another kind is not a clash.
        register(Reader("Elsewhere", (".pdb",), "poses", poses.read_sdf))
        self.assertEqual(find("poses", "a.pdb").name, "Elsewhere")

    def test_new_format_for_both_kinds(self):
        register(Reader("Test", (".vtst",), "poses", poses.read_sdf))
        register(Reader("Test", (".vtst",), "structure", readers.first_pose))
        self.assertEqual(suffixes("poses")[-1], ".vtst")
        self.assertEqual(suffixes("structure")[-1], ".vtst")
        path = self.dir / "ligands.VTST"
        shutil.copy(POSES / "benzamidine_poses_v2000.sdf", path)
        expected = poses.read_poses(POSES / "benzamidine_poses_v2000.sdf")

        got = poses.read_poses(path)
        self.assertEqual([p.title for p in got], [p.title for p in expected])
        self.assertEqual(readers.first_pose(path).atom_count, expected[0].structure.atom_count)
        self.assertEqual(formats.load(path).atom_count, expected[0].structure.atom_count)

        parser = argparse.ArgumentParser()
        cli._common(parser)
        library = typed.library_from(parser.parse_args([
            "--structure", f"one={path}", "--poses", f"lib={path}", "--poses", f"dock={path},{path}"]))
        self.assertEqual(library.names(), [{"name": "one", "kind": "structure"}, {"name": "lib", "kind": "poses"},
                                           {"name": "dock", "kind": "poses"}])
        self.assertEqual(scene.decode(library.get("one")[1])[0]["atoms"], expected[0].structure.atom_count)
        header = scene.decode(library.get("lib")[1])[0]
        self.assertEqual(header["poses"], {"count": len(expected), "receptor": False})
        header = scene.decode(library.get("dock")[1])[0]
        self.assertEqual(header["poses"], {"count": len(expected), "receptor": True})

    def test_no_molecule_still_checked(self):
        register(Reader("Test", (".vtst",), "poses", lambda path: []))
        with self.assertRaises(ValueError) as caught:
            poses.read_poses(self.dir / "empty.vtst")
        self.assertEqual(str(caught.exception), f"{self.dir / 'empty.vtst'}: no molecule")


class RegistryLeftAsItWasTest(unittest.TestCase):
    def test_no_test_format_left(self):
        result = unittest.TestResult()
        RegisteringTest("test_new_format_for_both_kinds").run(result)
        self.assertTrue(result.wasSuccessful(), result.failures + result.errors)
        self.assertNotIn(".vtst", suffixes("poses"))
        self.assertNotIn(".vtst", suffixes("structure"))
        with self.assertRaises(ValueError):
            poses.read_poses("x.vtst")


if __name__ == "__main__":
    unittest.main()
