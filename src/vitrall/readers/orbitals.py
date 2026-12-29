"""Molecular orbitals from Gaussian basis sets: reading, normalising and evaluating them.

An orbital is psi(r) = sum_mu C_mu phi_mu(r). Each basis function phi_mu is a contracted
Gaussian: sum_i d_i N_i P(r - A) exp(-alpha_i |r - A|^2), with P a Cartesian monomial or a
real solid harmonic written as monomials. Every function is normalised to one, exactly,
with Gaussian moment integrals, so the result does not depend on which normalisation a
file format assumes for its primitives.

The view evaluates psi on the GPU from a flat list of terms
(centre in bohr, alpha, coefficient, lx, ly, lz); `terms` builds it and `evaluate` is
the CPU reference the GPU is checked against.

Two things that ORCA does its own way in the files it writes, a .gbw or a Molden file, are undone by the functions here:
without_norms and orca_signs.

What the view loads is made here: for_view's scene, of a calculation with its orbitals, and geometries_for_view's, of
geometries alone (xyz.py, gaussian_log.py). In both, what is drawn between the atoms is found by distance, at each
geometry.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .. import elements
from ..bonds import METALS, between_held, close_pairs

BOHR = 0.529177210903  # Å per bohr

# Cartesian components in the order the Molden format lists them.
_CARTESIAN = {
    0: [(0, 0, 0)],
    1: [(1, 0, 0), (0, 1, 0), (0, 0, 1)],
    2: [(2, 0, 0), (0, 2, 0), (0, 0, 2), (1, 1, 0), (1, 0, 1), (0, 1, 1)],
    3: [(3, 0, 0), (0, 3, 0), (0, 0, 3), (1, 2, 0), (2, 1, 0), (2, 0, 1), (1, 0, 2), (0, 1, 2), (0, 2, 1),
        (1, 1, 1)],
    4: [(4, 0, 0), (0, 4, 0), (0, 0, 4), (3, 1, 0), (3, 0, 1), (1, 3, 0), (0, 3, 1), (1, 0, 3), (0, 1, 3),
        (2, 2, 0), (2, 0, 2), (0, 2, 2), (2, 1, 1), (1, 2, 1), (1, 1, 2)],
}

# Real solid harmonics as monomials (unnormalised: each function is normalised numerically),
# in Molden order: m = 0, +1, -1, +2, -2, ...
_SPHERICAL = {
    2: [
        {(0, 0, 2): 2.0, (2, 0, 0): -1.0, (0, 2, 0): -1.0},
        {(1, 0, 1): 1.0},
        {(0, 1, 1): 1.0},
        {(2, 0, 0): 1.0, (0, 2, 0): -1.0},
        {(1, 1, 0): 1.0},
    ],
    3: [
        {(0, 0, 3): 2.0, (2, 0, 1): -3.0, (0, 2, 1): -3.0},
        {(1, 0, 2): 4.0, (3, 0, 0): -1.0, (1, 2, 0): -1.0},
        {(0, 1, 2): 4.0, (2, 1, 0): -1.0, (0, 3, 0): -1.0},
        {(2, 0, 1): 1.0, (0, 2, 1): -1.0},
        {(1, 1, 1): 1.0},
        {(3, 0, 0): 1.0, (1, 2, 0): -3.0},
        {(2, 1, 0): 3.0, (0, 3, 0): -1.0},
    ],
    4: [
        {(0, 0, 4): 8.0, (4, 0, 0): 3.0, (0, 4, 0): 3.0, (2, 2, 0): 6.0, (2, 0, 2): -24.0, (0, 2, 2): -24.0},
        {(1, 0, 3): 4.0, (3, 0, 1): -3.0, (1, 2, 1): -3.0},
        {(0, 1, 3): 4.0, (2, 1, 1): -3.0, (0, 3, 1): -3.0},
        {(2, 0, 2): 6.0, (0, 2, 2): -6.0, (4, 0, 0): -1.0, (0, 4, 0): 1.0},
        {(1, 1, 2): 6.0, (3, 1, 0): -1.0, (1, 3, 0): -1.0},
        {(3, 0, 1): 1.0, (1, 2, 1): -3.0},
        {(2, 1, 1): 3.0, (0, 3, 1): -1.0},
        {(4, 0, 0): 1.0, (2, 2, 0): -6.0, (0, 4, 0): 1.0},
        {(3, 1, 0): 1.0, (1, 3, 0): -1.0},
    ],
}

_L = {"s": 0, "p": 1, "d": 2, "f": 3, "g": 4}

# What the title of ORCA's Molden files has, in some capitals: "Molden file created by orca_2mkl for BaseName=...".
_BY_ORCA = "orca_2mkl"
# Of each l, the norm of a primitive of exponent 1 as ORCA has it: that of x, xy, xyz and xxyz times the Gaussian.
_UNIT_NORM = {l: (2 / math.pi) ** 0.75 * 2 ** l / (math.sqrt(3) if l == 4 else 1) for l in _L.values()}


def without_norms(l: int, exponents: np.ndarray, coefficients: np.ndarray) -> np.ndarray:
    """The coefficients of a shell, which carry the norm of each primitive (ORCA's do), without it; but for _UNIT_NORM, the
    same in all of them, which the norm of the contraction takes."""
    return coefficients / exponents ** ((2 * l + 3) / 4)


def orca_signs(l: int) -> list[int]:
    """The signs that ORCA's spherical functions of a shell have, in Molden's order (p: x, y, z): those of m = 3, -3, 4 and
    -4 are the other way round."""
    return [-1 if l > 2 and k > 4 else 1 for k in range(2 * l + 1)]


class OrbitalFileError(ValueError):
    """The file is not a readable orbital file."""


@dataclass
class Shell:
    center: int
    l: int
    exponents: np.ndarray
    coefficients: np.ndarray
    spherical: bool


@dataclass
class Orbital:
    label: str
    energy: float
    occupation: float
    spin: str
    coefficients: np.ndarray


@dataclass
class Steps:
    """The geometries an optimization went through, or those of a file without orbitals, in order, played as a
    trajectory's frames."""
    positions: np.ndarray      # (steps, n, 3) bohr
    energies: np.ndarray       # (steps,) hartree, NaN for a step without

    @property
    def frames(self) -> int:
        return len(self.positions)

    def block(self, start: int, count: int) -> tuple[np.ndarray, None, None]:
        """As a Trajectory's: (positions, times, cells) of the steps from start, count of them or those there are: the
        positions in Å, float32; no times and no cells."""
        if not 0 <= start < self.frames:
            raise IndexError(f"step {start} out of range 0..{self.frames - 1}")
        if count < 1:
            raise ValueError(f"count {count} is not positive")
        return (self.positions[start:start + count] * BOHR).astype(np.float32), None, None


@dataclass
class Wavefunction:
    elements: np.ndarray       # (n,) atomic numbers
    positions: np.ndarray      # (n, 3) bohr
    shells: list[Shell]
    orbitals: list[Orbital]
    title: str = ""
    functions: list = field(default_factory=list)  # (center, alpha array, coefficient array, {powers: c}) per function
    steps: Steps | None = None  # of an optimization, the last one the geometry of the orbitals

    def __post_init__(self):
        self.functions = []
        for shell in self.shells:
            components = _SPHERICAL[shell.l] if shell.spherical and shell.l >= 2 else \
                [{powers: 1.0} for powers in _CARTESIAN[shell.l]]
            for poly in components:
                self.functions.append((shell.center, *_normalise(shell.exponents, shell.coefficients, poly), poly))
        for orbital in self.orbitals:
            if orbital.coefficients.shape[0] != len(self.functions):
                raise OrbitalFileError(f"orbital {orbital.label} has {orbital.coefficients.shape[0]} coefficients, "
                                       f"the basis has {len(self.functions)} functions")

    def homo(self) -> int:
        """The occupied alpha orbital of highest energy, the last of equal ones; the beta one when no alpha is occupied."""
        occupied = [i for i, o in enumerate(self.orbitals) if o.occupation > 0.5]
        if not occupied:
            raise OrbitalFileError("no occupied orbital")
        alpha = [i for i in occupied if self.orbitals[i].spin.lower() != "beta"]
        return max(alpha or occupied, key=lambda i: (self.orbitals[i].energy, i))


def _gauss(k: int, p: float) -> float:
    """Integral of x^k exp(-p x^2) over the real line."""
    if k % 2:
        return 0.0
    double = math.prod(range(k - 1, 0, -2)) if k > 1 else 1
    return double / (2.0 * p) ** (k // 2) * math.sqrt(math.pi / p)


def _poly_overlap(poly: dict, p: float) -> float:
    total = 0.0
    for (a, b, c), ca in poly.items():
        for (d, e, f), cb in poly.items():
            total += ca * cb * _gauss(a + d, p) * _gauss(b + e, p) * _gauss(c + f, p)
    return total


def _normalise(exponents: np.ndarray, coefficients: np.ndarray, poly: dict) -> tuple[np.ndarray, np.ndarray]:
    """(exponents, coefficients) of the unit-norm function: primitives normalised, then the contraction."""
    primitive = np.array([1.0 / math.sqrt(_poly_overlap(poly, 2.0 * a)) for a in exponents])
    weights = coefficients * primitive
    norm = sum(weights[i] * weights[j] * _poly_overlap(poly, exponents[i] + exponents[j])
               for i in range(len(exponents)) for j in range(len(exponents)))
    return exponents.astype(np.float64), weights / math.sqrt(norm)


def _carry_norms(shells: list[Shell]) -> bool:
    """Whether the coefficients of a file's shells carry the norm of each primitive, and are not of normalised ones: the
    way all its contractions, written of norm one or nearly, are nearer to it."""
    def away(l: int, a: np.ndarray, d: np.ndarray) -> float:
        """How far from 1 the norm of a contraction of normalised primitives is, as a logarithm."""
        overlaps = (2 * np.sqrt(np.outer(a, a)) / np.add.outer(a, a)) ** (l + 1.5)
        return abs(math.log(max(float(d @ overlaps @ d), 1e-300)))  # a shell of zeros is as far both ways

    given = carried = 0.0
    with np.errstate(all="ignore"):  # what is no number is no nearer either way
        for shell in shells:
            l, a, d = shell.l, shell.exponents, shell.coefficients
            given += away(l, a, d)
            carried += away(l, a, without_norms(l, a, d) / _UNIT_NORM[l])
    return carried < given


def read_molden(path: str | Path) -> Wavefunction:
    """A Molden file. Its coefficients are of normalised primitives, or carry their norms (_carry_norms); the functions of
    one that says it is ORCA's have ORCA's signs, which are undone."""
    path = Path(path)
    text = path.read_text(encoding="utf-8", errors="replace")
    sections = {}
    current = None
    flags = set()
    for line in text.splitlines():
        stripped = line.strip()
        match = re.match(r"^\[([^\]]+)\](.*)$", stripped)
        if match:
            name = match.group(1).strip().lower()
            if re.fullmatch(r"\d+[dfg](\d+[dfg])*", name):
                flags.update(re.findall(r"\d+[dfg]", name))
                current = None
                continue
            current = name
            sections[current] = [match.group(2).strip()]
            continue
        if current is not None:
            sections[current].append(line)
    if "atoms" not in sections or "gto" not in sections or "mo" not in sections:
        raise OrbitalFileError(f"{path}: needs [Atoms], [GTO] and [MO] sections")
    # Flags: [5D] means spherical d and f, [5D10F] spherical d only, [7F] spherical f, [9G] spherical g.
    spherical = {2: "5d" in flags, 3: "7f" in flags or ("5d" in flags and "10f" not in flags), 4: "9g" in flags}

    unit = sections["atoms"][0].lower()
    scale = 1.0 if "au" in unit or "bohr" in unit else 1.0 / BOHR
    zs, xyz = [], []
    for line in sections["atoms"][1:]:
        parts = line.split()
        if len(parts) >= 6:
            zs.append(int(parts[2]))
            xyz.append([float(v) for v in parts[3:6]])
    positions = np.array(xyz, dtype=np.float64) * scale

    shells = []
    lines = [l for l in sections["gto"][1:]]
    i = 0
    center = None
    while i < len(lines):
        parts = lines[i].split()
        i += 1
        if not parts:
            center = None
            continue
        if center is None:
            center = int(parts[0]) - 1
            continue
        kind, count = parts[0].lower(), int(parts[1])
        rows = [lines[i + k].replace("D", "E").replace("d", "e").split() for k in range(count)]
        i += count
        exps = np.array([float(r[0]) for r in rows])
        if kind == "sp":
            shells.append(Shell(center, 0, exps, np.array([float(r[1]) for r in rows]), False))
            shells.append(Shell(center, 1, exps, np.array([float(r[2]) for r in rows]), False))
        elif kind in _L:
            l = _L[kind]
            shells.append(Shell(center, l, exps, np.array([float(r[1]) for r in rows]), spherical.get(l, False)))
        else:
            raise OrbitalFileError(f"{path}: shell type {kind!r} is not supported")
    if _carry_norms(shells):
        for shell in shells:
            shell.coefficients = without_norms(shell.l, shell.exponents, shell.coefficients)

    orbitals = []
    block: dict = {}
    coefficients: dict[int, float] = {}

    def flush():
        if coefficients:
            n = max(coefficients)
            c = np.zeros(n)
            for k, v in coefficients.items():
                c[k - 1] = v
            orbitals.append(Orbital(block.get("sym", ""), float(block.get("ene", 0.0)),
                                    float(block.get("occup", 0.0)), block.get("spin", "Alpha"), c))

    for line in sections["mo"][1:]:
        if "=" in line:
            key, value = line.split("=", 1)
            key = key.strip().lower()
            if key == "sym" and coefficients:
                flush()
                block, coefficients = {}, {}
            elif key in ("ene", "spin", "occup") and coefficients:
                flush()
                block, coefficients = {}, {}
            block[key] = value.strip()
        else:
            parts = line.split()
            if len(parts) == 2:
                coefficients[int(parts[0])] = float(parts[1].replace("D", "E"))
    flush()
    n_functions = sum(len(_SPHERICAL[s.l]) if s.spherical and s.l >= 2 else len(_CARTESIAN[s.l]) for s in shells)
    for orbital in orbitals:  # Molden may omit trailing zero coefficients
        if orbital.coefficients.shape[0] < n_functions:
            orbital.coefficients = np.pad(orbital.coefficients, (0, n_functions - orbital.coefficients.shape[0]))
    if _BY_ORCA in "\n".join(sections.get("title", [])).lower():
        signs = [sign for s in shells for sign in (orca_signs(s.l) if s.spherical else [1] * len(_CARTESIAN[s.l]))]
        for orbital in orbitals:
            orbital.coefficients[:n_functions] *= signs
    return Wavefunction(np.array(zs, dtype=np.uint8), positions, shells, orbitals, title=path.stem)


def terms(wf: Wavefunction, index: int, cutoff: float = 1e-10) -> np.ndarray:
    """(k, 8) float64: centre (bohr), alpha, coefficient, lx, ly, lz for one orbital, like terms merged."""
    merged: dict[tuple, float] = {}
    for c_mu, (center, alphas, weights, poly) in zip(wf.orbitals[index].coefficients, wf.functions):
        if abs(c_mu) < cutoff:
            continue
        for alpha, w in zip(alphas, weights):
            for powers, c in poly.items():
                key = (center, float(alpha), *powers)
                merged[key] = merged.get(key, 0.0) + c_mu * w * c
    out = np.array([[*wf.positions[k[0]], k[1], value, *k[2:]] for k, value in merged.items() if abs(value) > cutoff])
    return out.reshape(-1, 8)


def evaluate(wf: Wavefunction, index: int, points_bohr: np.ndarray) -> np.ndarray:
    """psi of one orbital at points given in bohr (the CPU reference)."""
    points = np.asarray(points_bohr, dtype=np.float64)
    psi = np.zeros(points.shape[0])
    for cx, cy, cz, alpha, coef, lx, ly, lz in terms(wf, index):
        d = points - np.array([cx, cy, cz])
        psi += coef * d[:, 0] ** int(lx) * d[:, 1] ** int(ly) * d[:, 2] ** int(lz) * np.exp(-alpha * (d * d).sum(axis=1))
    return psi


def grid_for(wf: Wavefunction, margin: float = 4.0, max_points: int = 160, finest: float = 0.08) -> dict:
    """A grid (in Å) around the molecule: origin, spacing and shape."""
    xyz = wf.positions * BOHR
    lo, hi = xyz.min(axis=0) - margin, xyz.max(axis=0) + margin
    spacing = max(float((hi - lo).max()) / (max_points - 1), finest)
    shape = [int(math.ceil((hi[k] - lo[k]) / spacing)) + 1 for k in range(3)]
    return {"origin": lo.tolist(), "spacing": spacing, "shape": shape}


def bonds_by_distance(z: np.ndarray, xyz_angstrom: np.ndarray, tolerance: float = 1.15) -> np.ndarray:
    """(m, 2) pairs closer than the sum of their covalent radii times a tolerance, but those of a metal and the atom
    between two it holds, as a carboxylate's carbon (bonds.between_held)."""
    radii = elements.COVALENT_RADII[z]
    pairs, d = close_pairs(xyz_angstrom, 2 * radii.max(initial=0) * tolerance)
    pairs = pairs[d < radii[pairs].sum(axis=1) * tolerance]
    return pairs[~between_held(xyz_angstrom, z, pairs)]


def partial_bonds(z: np.ndarray, xyz_angstrom: np.ndarray) -> np.ndarray:
    """(m, 2) pairs half made or half broken: two non-metals too far apart for bonds_by_distance, 1.15 times the sum of
    their covalent radii or more, but at less than that sum plus 0.4 Å."""
    light = np.flatnonzero(~METALS[z])
    radii = elements.COVALENT_RADII[z[light]]
    pairs, d = close_pairs(xyz_angstrom[light], 2 * radii.max(initial=0) + 0.4)
    total = radii[pairs].sum(axis=1)
    return light[pairs[(d >= total * 1.15) & (d < total + 0.4)]].astype(np.int32)


def side_by_side(z:np.ndarray, pairs: np.ndarray) -> np.ndarray:
    """(m,) bool: which of the (m, 2) pairs are of two metals, a contact that the distance alone does not make a bond."""
    return METALS[z][pairs].all(axis=1)


def bonds_for_view(z: np.ndarray, xyz: np.ndarray) -> dict:
    """What is drawn between the atoms at one geometry (Å), each list of pairs flat: `bonds`, those by distance but for
    the pairs of two metals, which are `metal_metal`, and the partial bonds, `partial`; these two only when there are
    any."""
    pairs = bonds_by_distance(z, xyz)
    metals = side_by_side(z, pairs)
    lists = {"bonds": pairs[~metals], "metal_metal": pairs[metals], "partial": partial_bonds(z, xyz)}
    return {key: own.reshape(-1).tolist() for key, own in lists.items() if key == "bonds" or len(own)}


def steps_for_view(z: np.ndarray, steps: Steps) -> dict:
    """The scene's `steps`: the energy of each geometry, None for one without; and, only when what is drawn between the
    atoms is not the same in all of them, `bonds`: [the first geometry, from 0, that has them, bonds_for_view's lists]
    for each time it changes, the first geometry's first."""
    runs: list[list] = []
    for k, positions in enumerate(steps.positions):
        lists = bonds_for_view(z, positions * BOHR)
        if not runs or lists != runs[-1][1]:
            runs.append([k, lists])
    energies = [None if math.isnan(energy) else energy for energy in steps.energies.tolist()]
    return {"energies": energies} | ({"bonds": runs} if len(runs) > 1 else {})


def _atoms_for_view(z: np.ndarray, xyz: np.ndarray) -> dict:
    """The scene's `atoms`, at that geometry (Å), with what is drawn between them."""
    lists = bonds_for_view(z, xyz)
    return {"positions": xyz.reshape(-1).tolist(), "elements": z.tolist(), "bonds": lists["bonds"],
            "radii": elements.VDW_RADII[z].tolist(),
            "names": [f"{elements.SYMBOLS[int(number)]}{i + 1}" for i, number in enumerate(z)]} | lists


def geometries_for_view(z: np.ndarray, positions: np.ndarray, energies: np.ndarray, last: bool = False) \
        -> tuple[dict, Steps | None]:
    """The JSON the view loads for geometries without orbitals (positions (geometries, n, 3) in Å, energies in hartree,
    NaN for one without), and the Steps its frames are read from: for_view's without what is of the orbitals, the atoms at
    the first geometry or, with last, at the last, whose index `steps` then has too, `opens`; for one geometry alone, no
    steps."""
    steps = Steps(positions / BOHR, energies)
    opens = steps.frames - 1 if last else 0
    # The one it opens at as its frame gives it, back from bohr: a geometry is then the same alone and among others.
    scene = {"title": "", "atoms": _atoms_for_view(z, steps.positions[opens] * BOHR)}
    if steps.frames == 1:
        return scene, None
    return scene | {"steps": steps_for_view(z, steps) | ({"opens": opens} if last else {})}, steps


def _near_gap(wf: Wavefunction, own: list[int], around: int) -> list[tuple[str, int]]:
    """The label and index of the orbitals of one spin, own (its indices, in order), next to its gap: up to around
    occupied ones, the last the HOMO, then up to around empty ones from the LUMO, each group by energy, equal energies
    in the file's order."""
    by_energy = sorted(own, key=lambda i: wf.orbitals[i].energy)
    occupied = [i for i in by_energy if wf.orbitals[i].occupation > 0.5]
    empty = [i for i in by_energy if not wf.orbitals[i].occupation > 0.5]
    near = [("HOMO", k - len(occupied) + 1, i) for k, i in enumerate(occupied)][max(0, len(occupied) - around):]
    near += [("LUMO", k, i) for k, i in enumerate(empty[:around])]
    return [(f"{name}{offset:+d}" if offset else name, i) for name, offset, i in near]


def electrons(wf: Wavefunction) -> dict:
    """The electrons of all the orbitals of the file: {"alpha": n, "beta": n}. With beta orbitals, each spin's; without
    them, an orbital with 2 has one of each and one with 1 an alpha. {"total": their sum} where an occupation tells no
    spins: over 0.001 from a whole number, below 0, or above what an orbital holds, 1 with beta orbitals and 2 without.
    core/levels.ts of the view draws each orbital's by the same rules."""
    occupations = [o.occupation for o in wf.orbitals]
    betas = [o.spin.lower() == "beta" for o in wf.orbitals]
    most = 1 if any(betas) else 2
    if any(abs(n - round(n)) > 0.001 + 1e-9 or n < 0 or n > most for n in occupations):
        return {"total": math.fsum(occupations)}
    held = [round(n) for n in occupations]
    beta = sum(n for n, own in zip(held, betas) if own) if any(betas) else held.count(2)
    return {"alpha": sum(held) - beta, "beta": beta}


def for_view(wf: Wavefunction, around: int = 3, reference_points: int = 2000, seed: int = 0) -> dict:
    """The JSON the view loads: atoms, a grid, the orbitals near the gap (of each spin, when there are beta ones) as
    terms, the electrons of all the orbitals of the file, and CPU reference values, of the orbital of wf.homo(); with
    steps, what steps_for_view says of them too. The atoms have what is drawn between them, bonds_for_view's lists."""
    homo = wf.homo()
    alpha = [i for i, o in enumerate(wf.orbitals) if o.spin.lower() != "beta"]
    beta = [i for i, o in enumerate(wf.orbitals) if o.spin.lower() == "beta"]
    chosen = _near_gap(wf, alpha, around)
    if beta:
        chosen = [(f"{spin}-{label}", i) for spin, own in (("alpha", alpha), ("beta", beta))
                  for label, i in _near_gap(wf, own, around)]
    orbitals = []
    for label, i in chosen:
        orbitals.append({"label": label, "index": i, "energy": wf.orbitals[i].energy,
                         "occupation": wf.orbitals[i].occupation,
                         "terms": np.round(terms(wf, i), 9).reshape(-1).tolist()})
    grid = grid_for(wf)
    rng = np.random.default_rng(seed)
    n = int(np.prod(grid["shape"]))
    indices = np.sort(rng.choice(n, size=min(reference_points, n), replace=False))
    nx, ny = grid["shape"][0], grid["shape"][1]
    ijk = np.stack([indices % nx, (indices // nx) % ny, indices // (nx * ny)], axis=1)
    points = (np.array(grid["origin"]) + ijk * grid["spacing"]) / BOHR
    homo_position = [o["index"] for o in orbitals].index(homo)
    # Half the reference points near the molecule, where psi is large and errors would show.
    near = np.abs(evaluate(wf, homo, points)).argsort()[::-1]
    return {
        "title": wf.title,
        "grid": grid,
        "orbitals": orbitals,
        "electrons": electrons(wf),
        "atoms": _atoms_for_view(wf.elements, wf.positions * BOHR),
        "reference": {"orbital": homo_position, "indices": indices[near].tolist(),
                      "values": evaluate(wf, homo, points[near]).tolist()},
    } | ({} if wf.steps is None else {"steps": steps_for_view(wf.elements, wf.steps)})
