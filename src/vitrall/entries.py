"""The entries of the library, one per file, pair of files, or topology with the pieces of a run: what a --structure,
--trajectory, --orbital or --poses option adds (typed.library_from), what POST /api/library adds to a running server, and
what the files of `vitrall FILE...` make.

add_entry checks the paths' count and suffixes with the reader registry, as each option does, and adds the entry;
nothing is read until the entry is first built (Library.get). group says which entries several files make together,
and add_files adds one of them and builds it at once."""
from __future__ import annotations

import json
import os
import re
import sys
from functools import partial
from pathlib import Path
from typing import Callable

from . import scene, trajectory
from .library import Library
from .model import Structure
from .readers import amber, fchk, find, gbw, orbitals, poses, suffixes
from .readers.gaussian_log import read_log
from .readers.xyz import read_xyz

KINDS = ("structure", "trajectory", "orbital", "poses")
TOPOLOGY_SUFFIXES = (".parm7", ".prmtop", ".top")
COORDINATE_SUFFIXES = (".rst7", ".rst", ".restrt", ".inpcrd", ".crd", ".ncrst")
PIECE_SUFFIX = ".x"  # the trajectories the jobs of a long run leave, a piece each: run_md1.x, run_md2.x...
TRAJECTORY_SUFFIXES = (".nc", ".ncdf", PIECE_SUFFIX)
LAST_NUMBER = re.compile(r"(.*?)([0-9]+)([^0-9]*)", re.DOTALL)  # of a whole name: before, the number, after
ORBITAL_READERS = {".molden": orbitals.read_molden, ".fchk": fchk.read_fchk, ".fch": fchk.read_fchk,
                   ".gbw": gbw.read_gbw}
ORBITAL_SUFFIXES = tuple(ORBITAL_READERS)
# Of an optimization of ORCA: its orbitals, and its geometries; an .xyz alone is geometries without orbitals.
GBW_SUFFIX, STEPS_SUFFIX = ".gbw", ".xyz"
STEPS_END = f"_trj{STEPS_SUFFIX}"  # how ORCA ends the name of the latter
OUTPUT_SUFFIXES = (".log", ".out")  # of Gaussian: geometries without orbitals too, opened at the last
WITHOUT_GBW = "give the .gbw of its optimization too"
RECEPTOR_SUFFIXES = (".pdb", ".ent", ".cif", ".mmcif")  # and a .pdbqt that holds no poses (_role)
UNSAFE = re.compile(r"[^A-Za-z0-9_.-]")


class EntryError(ValueError):
    """Why add_entry refuses an entry: the option's message, without its `--OPTION NAME: ` prefix. Also why group
    and add_files refuse files."""


def _suffix(path: str) -> str:
    return Path(path).suffix.lower()


def optimization(paths: list[str]) -> tuple[str, str] | None:
    """The .gbw and the .xyz of an optimization of ORCA when the paths are those two, in either order, else None."""
    found = {_suffix(path): path for path in paths}
    return (found[GBW_SUFFIX], found[STEPS_SUFFIX]) if len(paths) == 2 and found.keys() == {GBW_SUFFIX, STEPS_SUFFIX} \
        else None


def _refuse_steps(paths: list[str]) -> None:
    """EntryError when one of the files given with a topology, and no .gbw, is a NAME_trj.xyz: it is ORCA's, never an
    Amber restart."""
    for path in paths:
        if Path(path).name.lower().endswith(STEPS_END):
            raise EntryError(f"{path}: {WITHOUT_GBW}")


def _as_read(structure: Structure) -> Structure:
    return structure


def _with_atoms(structure: Structure) -> Structure:
    """The structure, refused when it has no atoms: scene.encode fails on one, with numpy's words."""
    if structure.atom_count == 0:
        raise EntryError("no atoms")
    return structure


def add_entry(library: Library, kind: str, name: str, paths: list[str], tile: int = 0) -> None:
    """Add the entry NAME of that kind over its paths: one path, or two (TOPOLOGY,COORDINATES for a structure,
    TOPOLOGY,TRAJECTORY for a trajectory, RECEPTOR,POSES for docking poses, a .gbw and the .xyz of its optimization, in
    either order, for an orbital, which an .xyz alone and an output of Gaussian are too, without orbitals), or more for a
    trajectory in pieces, the files after the topology in the order they are to be read. With tile > 1, a structure also
    gets its tiled copy NAME_xTILE. EntryError (a ValueError) when the paths do not fit the kind."""
    _add(library, kind, name, list(paths), tile, _as_read)


def _add(library: Library, kind: str, name: str, paths: list[str], tile: int,
         check: Callable[[Structure], Structure]) -> None:
    """add_entry, with the structure the entry's scene shows passed through check once read."""
    if kind in ("structure", "trajectory") and len(paths) > 1:
        _refuse_steps(paths)
    if kind == "structure":
        _structure(library, name, paths, tile, check)
    elif kind == "trajectory":
        _trajectory(library, name, paths, check)
    elif kind == "orbital":
        _orbital(library, name, paths)
    elif kind == "poses":
        _poses(library, name, paths, check)
    else:
        raise EntryError(f"unknown kind {kind!r}; give {', '.join(KINDS)}")


def _told(name: str, structure: Structure) -> Structure:
    """The structure of that entry, as it is loaded: when atoms of its file cannot be read, a line in the terminal says
    how many (on stderr: `vitrall bench` prints its report on the other)."""
    if unread := structure.extra.get("unread"):
        count, line = unread
        print(f"{name}: {count} {'atom' if count == 1 else 'atoms'} not read, the first at line {line}", file=sys.stderr, flush=True)
    return structure


def _add_structure(library: Library, name: str, load: Callable[[], Structure], tile: int) -> None:
    library.add(name, "structure", lambda: scene.encode(_told(name, load())))
    if tile and tile > 1:
        copies = f"{name}_x{tile}"
        library.add(copies, "structure", lambda: scene.encode(scene.tile(_told(copies, load()), tile, 1)))


def _structure(library: Library, name: str, paths: list[str], tile: int,
               check: Callable[[Structure], Structure]) -> None:
    if len(paths) == 2:
        topology, coordinates = paths
        if not coordinates:
            raise EntryError("give TOPOLOGY,COORDINATES")
        load = partial(amber.load, topology, coordinates)
    elif len(paths) == 1:
        try:
            found = find("structure", paths[0])
        except ValueError as e:
            raise EntryError(f"give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES; {e}") from None
        load = partial(found.load, paths[0])
    else:
        raise EntryError("give FILE (PDB or mmCIF) or TOPOLOGY,COORDINATES")
    _add_structure(library, name, lambda: check(load()), tile)


def _trajectory(library: Library, name: str, paths: list[str], check: Callable[[Structure], Structure]) -> None:
    if len(paths) < 2 or not all(paths):
        raise EntryError("give TOPOLOGY,TRAJECTORY")

    def opener():
        structure, frames = trajectory.open_trajectory(*paths)
        return check(structure), frames

    library.add_trajectory(name, opener)


def _orbital(library: Library, name: str, paths: list[str]) -> None:
    """A file by its suffix; one of a suffix not in ORBITAL_READERS is read as Molden, but for an .xyz and an output of
    Gaussian (OUTPUT_SUFFIXES), whose geometries have no orbitals. It is read once, for its scene and for the steps of
    its optimization, if any: a .gbw's are in the .xyz given with it, else in the one beside it."""
    pair = optimization(paths)
    if pair is None and len(paths) != 1:
        raise EntryError("give MOLDEN, FCHK or GBW")
    path, geometries = pair or (paths[0], None)
    read = ORBITAL_READERS.get(_suffix(path), orbitals.read_molden)

    def opener():
        if _suffix(path) == STEPS_SUFFIX:
            found, steps = orbitals.geometries_for_view(*read_xyz(path))
            return json.dumps(found).encode(), steps
        if _suffix(path) in OUTPUT_SUFFIXES:  # an optimization is opened for where it ends
            found, steps = orbitals.geometries_for_view(*read_log(path), last=True)
            return json.dumps(found).encode(), steps
        wave = read(path)
        if geometries is not None:
            wave.steps = gbw.steps_of(wave, geometries)
        elif _suffix(path) == GBW_SUFFIX:
            wave.steps = _steps_beside(wave, path)
        return json.dumps(orbitals.for_view(wave)).encode(), wave.steps

    library.add_orbital(name, opener)


def _steps_beside(wave: orbitals.Wavefunction, path: str) -> orbitals.Steps | None:
    """The steps in the NAME_trj.xyz of the folder of NAME.gbw; None without one, and for one that cannot be read, is
    cut or is of another run: nobody gave it."""
    beside = Path(path).with_name(f"{Path(path).stem}{STEPS_END}")
    try:
        return gbw.steps_of(wave, beside, given=False) if beside.is_file() else None
    except (OSError, ValueError):  # an OrbitalFileError is a ValueError
        return None


def _poses(library: Library, name: str, paths: list[str], check: Callable[[Structure], Structure]) -> None:
    if not 1 <= len(paths) <= 2:
        raise EntryError(f"give POSES or RECEPTOR,POSES, not {len(paths)} paths")
    receptor, path = paths if len(paths) == 2 else (None, paths[0])
    if receptor == "" or path == "":
        raise EntryError("give POSES or RECEPTOR,POSES; a path is empty")
    try:
        find("poses", path)
    except ValueError:
        suffix = _suffix(path)
        raise EntryError(f"{path}: unsupported extension {suffix or '(none)'!r} for poses; "
                         f"supported: {', '.join(suffixes('poses'))}") from None
    if receptor is None:
        def reader():  # the scene shows the first pose
            found = poses.read_poses(path)
            check(found[0].structure)
            return found

        library.add_poses(name, reader)
        return
    try:
        found = find("structure", receptor)
    except ValueError as e:
        raise EntryError(f"the receptor: {e}") from None
    library.add_poses(name, partial(poses.read_poses, path), lambda: _told(name, check(found.load(receptor))))


def infer_kind(paths: list[str]) -> str:
    """The kind of entry the paths make, by their suffixes (in any case). More than two paths: a trajectory. Two: an
    orbital when they are a .gbw and an .xyz, a trajectory when the second is .nc, .ncdf or .x, docking poses over a
    receptor when the second is a poses file, else a structure (Amber topology and coordinates). One path: docking poses
    when it is a poses file, an orbital when it is .molden, .fchk, .fch, .gbw or, of geometries without orbitals, .xyz,
    .log or .out, else a structure."""
    if len(paths) > 2:
        return "trajectory"
    if optimization(paths) is not None:
        return "orbital"
    last = _suffix(paths[-1])
    if len(paths) == 2:
        if last in TRAJECTORY_SUFFIXES:
            return "trajectory"
        return "poses" if last in suffixes("poses") else "structure"
    if last in suffixes("poses"):
        return "poses"
    return "orbital" if last in (*ORBITAL_SUFFIXES, STEPS_SUFFIX, *OUTPUT_SUFFIXES) else "structure"


def default_name(paths: list[str], taken) -> str:
    """The stem of the last path (the part of its name before its first '.'), of the .gbw for an optimization of ORCA
    or, for the pieces of a run (more than two paths), what the stems of all of them begin with, without the digits and
    then the '_' and '-' at its end, when that leaves something. Every character outside [A-Za-z0-9_.-] is replaced by
    '_', 'scene' when empty; then '_2', '_3'... appended until the name is not in taken, the stem cut so that the whole
    name (with its suffix) has at most 80 characters."""
    paths = (optimization(paths) or ())[:1] or paths
    stems = [Path(path).name.split(".", 1)[0] for path in paths[1:] or paths]
    shared = os.path.commonprefix(stems).rstrip("0123456789").rstrip("_-") if len(paths) > 2 else ""
    stem = UNSAFE.sub("_", shared or stems[-1]) or "scene"
    name, k = stem[:80], 1
    while name in taken:
        k += 1
        suffix = f"_{k}"
        name = stem[:80 - len(suffix)] + suffix
    return name


def _role(path: str) -> str | None:
    """What a file can be in a docking, 'receptor' or 'poses', or None. A .pdbqt is read: Vina's output has MODEL
    lines and a prepared ligand ROOT ones, a rigid receptor neither."""
    suffix = _suffix(path)
    if suffix in RECEPTOR_SUFFIXES:
        return "receptor"
    if suffix == ".pdbqt":
        try:
            with open(path, encoding="ascii", errors="replace") as lines:
                return "poses" if any(line.startswith(("ROOT", "MODEL")) for line in lines) else "receptor"
        except OSError as e:
            raise EntryError(f"{path}: {e.strerror or e}") from None
    return "poses" if suffix in suffixes("poses") else None


def _without_topology(path: str) -> EntryError:
    """Why a path that could only be an Amber restart or trajectory is refused when no topology is given."""
    suffix = _suffix(path)
    if suffix in TRAJECTORY_SUFFIXES or suffix in COORDINATE_SUFFIXES:
        return EntryError(f"{path}: give its topology too (.parm7, .prmtop or .top)")
    supported = list(dict.fromkeys([*suffixes("structure"), *suffixes("poses"), STEPS_SUFFIX, *OUTPUT_SUFFIXES,
                                    *ORBITAL_SUFFIXES]))
    return EntryError(f"{path}: unsupported extension {suffix or '(none)'!r}; supported: {', '.join(supported)}, "
                      f"or a topology ({', '.join(TOPOLOGY_SUFFIXES)}) with its restart or trajectory")


def _piece(path: str) -> tuple[tuple[str, ...], int] | None:
    """What the pieces of one run share (their folder as typed, and their name around its last number), and the number
    of this one; None for a file that is no piece: not a .x, or without a number."""
    if _suffix(path) != PIECE_SUFFIX or (found := LAST_NUMBER.fullmatch(Path(path).stem)) is None:
        return None
    before, number, after = found.groups()
    return (str(Path(path).parent), before, after), int(number)


def _steps_files(paths: list[str]) -> dict[int, int]:
    """Of files given together, the place of the .xyz that goes with each .gbw, by the place of the .gbw: an .xyz goes
    with the one it is named after (NAME_trj.xyz with NAME.gbw), else with the only one there is. EntryError for an .xyz
    left without one, or that could go with several."""
    wholes = [k for k, path in enumerate(paths) if _suffix(path) == GBW_SUFFIX]
    named = {k: [whole for whole in wholes if Path(path).stem == f"{Path(paths[whole]).stem}_trj"]
             for k, path in enumerate(paths) if _suffix(path) == STEPS_SUFFIX}
    found: dict[int, int] = {}
    for k in sorted(named, key=lambda k: not named[k]):  # those named after one choose first
        own = named[k] or wholes
        if len(own) != 1 or own[0] in found:
            raise EntryError(f"{paths[k]}: {WITHOUT_GBW}")
        found[own[0]] = k
    return found


def group(paths: list[str]) -> list[list[str]]:
    """The entries that files given together make, each a list of paths as add_entry takes them, in the order of the
    paths. With a .gbw among them, an .xyz is the geometries of an optimization of ORCA and goes with its .gbw
    (_steps_files), the pair standing where the .gbw stands. A file with a suffix no reader knows is an Amber restart or
    trajectory (a restart may be called anything, .xyz too when there is a topology and no .gbw, but NAME_trj.xyz,
    ORCA's, is refused then): it goes with the one topology given or, among several, with the latest before it, and the
    pair stands where it stands. The .x files of a topology in one folder whose names differ in their last number only
    are the pieces of a run: one entry, in the order of that number, standing where the first of them given stands. Two
    files, a receptor and docking poses in either order, are one docking. Every other file is an entry of its own, an
    output of Gaussian beside a topology too, never a restart, and an .xyz without a .gbw and a topology. EntryError when
    a topology or its coordinates are missing, or when the .gbw an .xyz goes with is not among those given, or cannot be
    told."""
    paths = list(paths)
    known = {*suffixes("structure"), *suffixes("poses"), *ORBITAL_SUFFIXES, *OUTPUT_SUFFIXES}
    topologies = [k for k, path in enumerate(paths) if _suffix(path) in TOPOLOGY_SUFFIXES]
    steps: dict[int, int] = {}
    if any(_suffix(path) == GBW_SUFFIX for path in paths):
        steps = _steps_files(paths)
    elif topologies:  # an .xyz is a restart then
        _refuse_steps(paths)
    else:
        known.add(STEPS_SUFFIX)
    found: list[list[str]] = []
    owner = topologies[0] if len(topologies) == 1 else None  # the topology the next coordinates go with
    paired = set()
    runs: dict[tuple, list[str]] = {}  # the entry of each run in pieces, by its topology and what its pieces share
    for k, path in enumerate(paths):
        if k in topologies:
            owner = k
        elif k in steps.values():
            continue  # it stands with its .gbw
        elif _suffix(path) in known:
            found.append([path, paths[steps[k]]] if k in steps else [path])
        elif not topologies:
            raise _without_topology(path)
        elif owner is None:
            raise EntryError(f"{path}: give its topology before it")
        else:
            paired.add(owner)
            piece = _piece(path)
            run = None if piece is None else (paths[owner], piece[0])
            if run in runs:
                runs[run].append(path)
                continue
            found.append([paths[owner], path])
            if run is not None:
                runs[run] = found[-1]
    for entry in runs.values():
        entry[1:] = sorted(entry[1:], key=lambda path: _piece(path)[1])
    for k in topologies:
        if k not in paired:
            raise EntryError(f"{paths[k]}: a topology needs its coordinates or trajectory too")
    if len(paths) == 2 and not topologies:
        roles = {_role(path): path for path in paths}
        if set(roles) == {"receptor", "poses"}:
            return [[roles["receptor"], roles["poses"]]]
    return found


def add_files(library: Library, name: str, paths: list[str], tile: int = 0) -> str:
    """Add the entry NAME for one group of files and build it at once, so that a file that does not parse fails
    here: its kind, infer_kind's, but a structure for a single file of docking poses that holds one pose (a ligand,
    or a receptor PDBQT: a structure can stand beside others, a docking cannot). EntryError("no atoms") for a scene
    without atoms. When anything raises, the library is left without the entry."""
    paths = list(paths)
    kind = infer_kind(paths)
    try:
        _add(library, kind, name, paths, tile, _with_atoms)
        if kind == "poses" and len(paths) == 1:
            found, _ = library.poses(name)
            if len(found) == 1:
                only = found[0].structure
                library.remove(name)
                _add_structure(library, name, lambda: only, tile)
                kind = "structure"
        library.get(name)
    except BaseException:
        library.remove(name)
        if tile > 1:
            library.remove(f"{name}_x{tile}")
        raise
    return kind
