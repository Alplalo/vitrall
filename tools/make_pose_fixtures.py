"""Make the docking fixtures in tests/data/poses: a real AutoDock Vina run, exported as each format.

Benzamidine is docked into trypsin (PDB 3PTB, the protein without water or calcium) in a box
around the crystal ligand. The poses are then written as Vina's own PDBQT, as SDF (V2000 and V3000)
by RDKit through Meeko, and as MOL2 by Open Babel.

Needs rdkit, meeko, vina and openbabel-wheel (pip). Vina and Open Babel clash when loaded in one
process, so each step runs in its own process:

    python tools/make_pose_fixtures.py            # all steps, writing tests/data/poses/
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "data" / "poses"
ENTRY = ROOT / "tests" / "data" / "pdb" / "3PTB.pdb"
SMILES = "NC(=[NH2+])c1ccccc1"  # benzamidinium, as it binds Asp189
SEED = 20261207
POSES = 9


def step_receptor() -> None:
    """3PTB without water and calcium, hydrogens added at pH 7, as PDBQT (Open Babel)."""
    from openbabel import pybel

    lines = [l for l in ENTRY.read_text().splitlines()
             if l.startswith("ATOM  ") or l.startswith("TER") or l.startswith("END")]
    protein = pybel.readstring("pdb", "\n".join(lines) + "\n")
    protein.OBMol.AddHydrogens(False, True, 7.0)
    protein.write("pdbqt", str(OUT / "3PTB_receptor.pdbqt"), overwrite=True, opt={"r": None})
    # The crystal ligand's centre: the docking box goes there.
    ben = [l for l in ENTRY.read_text().splitlines() if l.startswith("HETATM") and l[17:20] == "BEN"]
    centre = [sum(float(l[30 + 8 * k:38 + 8 * k]) for l in ben) / len(ben) for k in range(3)]
    (OUT / "box.json").write_text(json.dumps({"center": [round(c, 3) for c in centre], "size": [18.0, 18.0, 18.0]}))


def step_dock() -> None:
    """Prepare benzamidinium with Meeko and dock it with Vina: tests/data/poses/benzamidine_vina_out.pdbqt."""
    from meeko import MoleculePreparation, PDBQTWriterLegacy
    from rdkit import Chem
    from rdkit.Chem import AllChem
    from vina import Vina

    mol = Chem.AddHs(Chem.MolFromSmiles(SMILES))
    AllChem.EmbedMolecule(mol, randomSeed=SEED)
    AllChem.MMFFOptimizeMolecule(mol)
    setup = MoleculePreparation().prepare(mol)[0]
    ligand, ok, error = PDBQTWriterLegacy.write_string(setup)
    if not ok:
        raise SystemExit(error)
    box = json.loads((OUT / "box.json").read_text())
    v = Vina(sf_name="vina", seed=SEED, verbosity=0)
    v.set_receptor(str(OUT / "3PTB_receptor.pdbqt"))
    v.set_ligand_from_string(ligand)
    v.compute_vina_maps(center=box["center"], box_size=box["size"])
    v.dock(exhaustiveness=8, n_poses=POSES)
    v.write_poses(str(OUT / "benzamidine_vina_out.pdbqt"), n_poses=POSES, overwrite=True)


def step_sdf() -> None:
    """The Vina poses as SDF, V2000 and V3000, with Vina's score as minimizedAffinity (RDKit through Meeko)."""
    from meeko import PDBQTMolecule, RDKitMolCreate
    from rdkit import Chem

    pdbqt = PDBQTMolecule.from_file(str(OUT / "benzamidine_vina_out.pdbqt"), skip_typing=True)
    mols = RDKitMolCreate.from_pdbqt_mol(pdbqt)
    mol = mols[0]
    scores = [pose.score for pose in pdbqt]
    for version, name in ((False, "benzamidine_poses_v2000.sdf"), (True, "benzamidine_poses_v3000.sdf")):
        writer = Chem.SDWriter(str(OUT / name))
        writer.SetForceV3000(version)
        for k, conformer in enumerate(mol.GetConformers()):
            pose = Chem.Mol(mol, confId=conformer.GetId())
            pose.SetProp("_Name", f"benzamidine pose {k + 1}")
            pose.SetProp("minimizedAffinity", f"{scores[k]:.3f}")
            pose.SetProp("pose", str(k + 1))
            writer.write(pose, confId=conformer.GetId())
        writer.close()


def step_mol2() -> None:
    """The V2000 SDF poses as MOL2 (Open Babel), one molecule per pose."""
    from openbabel import pybel

    out = pybel.Outputfile("mol2", str(OUT / "benzamidine_poses.mol2"), overwrite=True)
    for mol in pybel.readfile("sdf", str(OUT / "benzamidine_poses_v2000.sdf")):
        out.write(mol)
    out.close()


STEPS = {"receptor": step_receptor, "dock": step_dock, "sdf": step_sdf, "mol2": step_mol2}

if __name__ == "__main__":
    if len(sys.argv) > 1:
        STEPS[sys.argv[1]]()
    else:
        OUT.mkdir(parents=True, exist_ok=True)
        for name in STEPS:
            subprocess.run([sys.executable, __file__, name], check=True)
        for path in sorted(OUT.iterdir()):
            print(f"{path.relative_to(ROOT)}: {path.stat().st_size:,} bytes")
