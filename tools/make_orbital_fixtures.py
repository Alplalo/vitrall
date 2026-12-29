"""Make the orbital test fixtures with PySCF (a development tool; PySCF is not a dependency).

For each molecule: a Molden file, and PySCF's own values of a few orbitals at random
points (its basis evaluation is independent of Vitrall's), saved next to it.
"""
import sys
from pathlib import Path

import numpy as np
from pyscf import gto, scf
from pyscf.tools import molden

OUT = Path(__file__).resolve().parents[1] / "tests" / "data"

BENZENE = """C 0.0000 1.3970 0.0000; C 1.2098 0.6985 0.0000; C 1.2098 -0.6985 0.0000; C 0.0000 -1.3970 0.0000;
C -1.2098 -0.6985 0.0000; C -1.2098 0.6985 0.0000; H 0.0000 2.4810 0.0000; H 2.1486 1.2405 0.0000;
H 2.1486 -1.2405 0.0000; H 0.0000 -2.4810 0.0000; H -2.1486 -1.2405 0.0000; H -2.1486 1.2405 0.0000"""
WATER = "O 0.0000 0.0000 0.1173; H 0.0000 0.7572 -0.4692; H 0.0000 -0.7572 -0.4692"

CASES = {
    "benzene_def2svp": dict(atom=BENZENE, basis="def2-svp", cart=False),
    "water_ccpvtz": dict(atom=WATER, basis="cc-pvtz", cart=False),        # s p d f, spherical
    "water_631gss_cart": dict(atom=WATER, basis="6-31g**", cart=True),    # Cartesian d
}

for name, spec in CASES.items():
    mol = gto.M(atom=spec["atom"], basis=spec["basis"], cart=spec["cart"], unit="Angstrom", verbose=0)
    mf = scf.RHF(mol).run()
    path = OUT / f"{name}.molden"
    molden.from_scf(mf, str(path))
    rng = np.random.default_rng(1)
    lo, hi = mol.atom_coords().min(axis=0) - 3.0, mol.atom_coords().max(axis=0) + 3.0
    points = rng.uniform(lo, hi, size=(400, 3))  # bohr
    ao = mol.eval_gto("GTOval_cart" if spec["cart"] else "GTOval_sph", points)
    homo = int(np.flatnonzero(mf.mo_occ > 0)[-1])
    picks = [0, homo - 1, homo, homo + 1, homo + 2]
    np.savez_compressed(OUT / f"{name}.reference.npz", points=points, orbitals=np.array(picks),
                        values=ao @ mf.mo_coeff[:, picks], energy=mf.e_tot)
    print(name, mol.nao, "functions, HOMO", homo, "E", round(mf.e_tot, 6), file=sys.stderr)
