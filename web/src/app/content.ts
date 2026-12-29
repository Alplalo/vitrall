// Loading what the Python core serves into the renderer: structures and calculations, with orbitals or without.
import { type BondedAtoms, type BondEdits, type BondRuns, bondsAt, drawnBonds, NO_EDITS } from "../core/bond_edits.ts";
import type { Camera } from "../core/camera.ts";
import { glassOf, sticksOf } from "../core/coordination.ts";
import { LOBE_LOOK, lobeKind, type LobeLook, type LobePair, rgbOf } from "../core/lobes.ts";
import { type Vec3 } from "../core/math.ts";
import { type GeometryData, OrbitalBuilder, type OrbitalData } from "../gpu/orbital.ts";
import { build } from "../core/palette.ts";
import type { Renderer } from "../gpu/renderer.ts";
import { decodeScene, indexArray, type Scene } from "../core/scene.ts";
import { orbitalStyle, type Style } from "../core/style.ts";
import { api, refusalOf } from "../net/api.ts";

export interface Loaded {
  scene: Scene;
  style: Style;
  /** The visible atoms, as drawn. */
  atomBounds: [Vec3, Vec3];
  /** What the camera frames: the visible atoms and the orbital lobes. */
  bounds: [Vec3, Vec3];
  /** Radius the clipping planes must keep around the centre (the orbital grid), if larger than the bounds. */
  reach: number;
  /** Of a calculation with orbitals: absent on one of geometries alone, as on a structure. */
  orbital?: { data: OrbitalData; builder: OrbitalBuilder; current: number; iso: number };
  /** The geometries of a calculation that has several, with orbitals or not. */
  steps?: GeometryData["steps"];
  timings: Record<string, number>;
}

/** The atoms of a calculation as the core sends them: with their radii and names (C1, H7), and, when there are any, the
 * pairs of metals side by side and the partial bonds, flat as the bonds, which do not have them. */
export type MoleculeAtoms = GeometryData["atoms"] & { radii: number[]; names: string[]; metal_metal?: number[];
  partial?: number[] };

/** What a calculation's scene was made from. */
export interface Molecule {
  /** The atoms as the core sent them, at the geometry the scene opens at. */
  readonly atoms: MoleculeAtoms;
  /** The pairs drawn along its geometries, when they change. */
  readonly runs?: BondRuns;
  /** The frame it opens at, from 0: the last, its orbitals'; without them, the one the core says, or the first. */
  readonly opens: number;
  /** Whether it has orbitals. */
  readonly orbitals: boolean;
}

/** Give a calculation's scene what it is drawn with (drawnBonds), from the lists of the geometry shown: its bonds and,
 * apart, its partial ones and those of both put by hand, each absent without any. What draws the scene uploads them; the
 * bonds are a new array each time, which tells that any of them changed. */
export function drawPairs(scene: Scene, atoms: BondedAtoms, metalMetal: boolean, edits: BondEdits = NO_EDITS): void {
  const { whole, partial, asked } = drawnBonds(atoms, metalMetal, edits);
  scene.bonds = new Uint32Array(whole);
  scene.header.bonds = scene.bonds.length / 2;
  if (partial.length) scene.partial = new Uint32Array(partial);
  else delete scene.partial;
  if (asked.length) scene.asked = new Uint32Array(asked);
  else delete scene.asked;
}

/** What each calculation's scene was made from. */
const MOLECULES = new WeakMap<Scene, Molecule>();

/** What this scene was made from; null when it is of no calculation. */
export function moleculeOf(scene: Scene): Molecule | null {
  return MOLECULES.get(scene) ?? null;
}

/**
 * A scene object for a calculation's molecule, given as plain arrays, at the geometry it opens at, its pairs of metals
 * drawn as bonds or not: its atoms keep their names, all in one residue MOL numbered 1, without a chain.
 */
export function moleculeScene(molecule: Molecule, title: string, metalMetal: boolean): Scene {
  const { atoms, runs, opens } = molecule;
  const n = atoms.elements.length;
  const table: string[] = [];
  const seen = new Map<string, number>();
  const ranks = atoms.names.slice(0, n).map((name) => {
    let k = seen.get(name);
    if (k === undefined) {
      k = table.length;
      seen.set(name, k);
      table.push(name);
    }
    return k;
  });
  const atomNames = indexArray(table.length, n);
  atomNames.set(ranks);
  const positions = new Float32Array(atoms.positions);
  let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], positions[i * 3 + k]);
      hi[k] = Math.max(hi[k], positions[i * 3 + k]);
    }
  }
  const scene: Scene = {
    header: { format: "vitrall-scene", version: 2, title, atoms: n, bonds: 0, residues: 1,
      bounds: [lo, hi], box: null, categories: ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"],
      names: { atoms: table, residues: ["MOL"], chains: [""] }, arrays: {} },
    positions, elements: new Uint8Array(atoms.elements), categories: new Uint8Array(n),
    radii: new Float32Array(atoms.radii), residueIndex: new Uint32Array(n), bonds: new Uint32Array(0),
    atomNames, residueNames: new Uint16Array(1), residueChains: new Uint16Array(1), residueNumbers: new Int32Array([1]),
  };
  drawPairs(scene, bondsAt(atoms, runs, opens), metalMetal);
  MOLECULES.set(scene, molecule);
  return scene;
}

/** Point the camera at what was loaded, from its current direction, for a viewport of this aspect. */
export function frame(camera: Camera, loaded: Loaded, aspect: number): void {
  camera.frame(loaded.bounds[0], loaded.bounds[1], aspect);
  camera.extent = Math.max(camera.extent, loaded.reach);
}

/**
 * Awaited once a scene is fetched and before it replaces anything in the renderer or the camera;
 * it may wait (for an export to finish) or throw (the scene was superseded) to leave them alone.
 * It may return the style to install the scene with, when the style changed while the scene was on its way.
 */
export type BeforeInstall = (scene: Scene) => Promise<Style | void>;

/**
 * Called once a scene's atoms are uploaded, with the style it was installed with and the bounds of its build: the
 * bounds of what is drawn, which the scene is framed with (the view's cartoon draws some residues as licorice).
 */
export type FramedBounds = (scene: Scene, style: Style, bounds: [Vec3, Vec3]) => [Vec3, Vec3];

export async function loadStructure(renderer: Renderer, camera: Camera, name: string, style: Style,
                                    aspect = 16 / 9, beforeInstall?: BeforeInstall,
                                    framed?: FramedBounds): Promise<Loaded> {
  const t0 = performance.now();
  const response = await api(`/api/scene/${name}`);
  if (!response.ok) throw await refusalOf(response, `scene ${name}`);
  const buffer = await response.arrayBuffer();
  const t1 = performance.now();
  const scene = decodeScene(buffer);
  const t2 = performance.now();
  const loaded = await installStructure(renderer, camera, scene, style, aspect, beforeInstall, framed);
  loaded.timings = { fetch_ms: t1 - t0, decode_ms: t2 - t1, upload_ms: loaded.timings.upload_ms, bytes: buffer.byteLength };
  return loaded;
}

/** Fetch and decode a binary scene (a structure, a poses entry's scene, one pose). */
export async function fetchScene(path: string): Promise<Scene> {
  const response = await api(path);
  if (!response.ok) throw await refusalOf(response, path);
  return decodeScene(await response.arrayBuffer());
}

/**
 * Install a scene already decoded, as loadStructure does once it has one: the atoms in the renderer, the camera
 * framing what is visible (the bounds `framed` gives, when given). Its timings hold upload_ms, from the call until the
 * GPU has the atoms.
 */
export async function installStructure(renderer: Renderer, camera: Camera, scene: Scene, style: Style,
                                       aspect = 16 / 9, beforeInstall?: BeforeInstall,
                                       framed?: FramedBounds): Promise<Loaded> {
  const t0 = performance.now();
  let { atoms, colors, sticks, bounds } = build(scene, style);
  const current = beforeInstall ? await beforeInstall(scene) : undefined;
  if (current && current !== style) {
    style = current;
    ({ atoms, colors, sticks, bounds } = build(scene, style));
  }
  renderer.dropMeshes();
  renderer.setAtoms(atoms, colors, sticksOf(scene), sticks, null, null, null, glassOf(scene));
  if (framed) bounds = framed(scene, style, bounds);
  await renderer.device.queue.onSubmittedWorkDone();
  const t1 = performance.now();
  const loaded: Loaded = { scene, style, atomBounds: bounds, bounds, reach: 0, timings: { upload_ms: t1 - t0 } };
  frame(camera, loaded, aspect);
  return loaded;
}

/** Load a calculation's scene and draw its orbital (the file's reference by default), its lobes as showOrbital does, its
 * pairs of metals drawn as bonds when `metalMetal` says so as it is installed. One of geometries alone, without a grid, is
 * its molecule: nothing is evaluated, and what is loaded has no `orbital`. */
export async function loadOrbital(renderer: Renderer, camera: Camera, name: string, style: Style,
                                  orbital = -1, iso = 0.03, aspect = 16 / 9, beforeInstall?: BeforeInstall,
                                  look: () => LobeLook = () => LOBE_LOOK,
                                  metalMetal: () => boolean = () => false): Promise<Loaded> {
  const t0 = performance.now();
  const response = await api(`/api/scene/${name}`);
  if (!response.ok) throw await refusalOf(response, `orbital ${name}`);
  const data = (await response.json()) as (GeometryData | OrbitalData) & { atoms: MoleculeAtoms };
  const t1 = performance.now();
  const own: OrbitalData | null = "grid" in data ? data : null, { steps } = data;
  const molecule: Molecule = { atoms: data.atoms, runs: steps?.bonds,
    opens: own && steps ? steps.energies.length - 1 : steps?.opens ?? 0, orbitals: own !== null };
  const paired = metalMetal();
  const scene = moleculeScene(molecule, data.title, paired);
  // Space-filling atoms would hide the lobes, and a molecule has no ribbon to draw: under spacefill or cartoon,
  // orbitals are shown with balls and sticks.
  const asked = style;
  style = orbitalStyle(style);
  let { atoms, colors, sticks, bounds } = build(scene, style);
  const current = beforeInstall ? await beforeInstall(scene) : undefined;
  const repaired = metalMetal() !== paired; // chosen while the scene was on its way, as a style may be
  if (repaired) drawPairs(scene, bondsAt(molecule.atoms, molecule.runs, molecule.opens), !paired);
  if (repaired || (current && current !== asked)) {
    style = orbitalStyle(current ?? asked);
    ({ atoms, colors, sticks, bounds } = build(scene, style));
  }
  renderer.setAtoms(atoms, colors, sticksOf(scene), sticks, null, scene.partial, scene.asked, glassOf(scene));
  const loaded: Loaded = { scene, style, atomBounds: bounds, bounds, reach: 0, ...(steps ? { steps } : {}),
    timings: { fetch_ms: t1 - t0 } };
  if (own) {
    const builder = new OrbitalBuilder(renderer.device, own.grid);
    const index = orbital >= 0 ? orbital : (own.reference?.orbital ?? 0);
    loaded.reach = (Math.hypot(...own.grid.shape) * own.grid.spacing) / 2;
    loaded.orbital = { data: own, builder, current: index, iso };
    await showOrbital(renderer, loaded, index, iso, undefined, look);
  } else {
    renderer.removeMeshes(); // the lobes of the scene shown before, if any
    await renderer.device.queue.onSubmittedWorkDone();
  }
  frame(camera, loaded, aspect);
  return loaded;
}

/** The colours a look gives the lobes of the orbital `index` (from 0): the pair of its kind. */
export function lobePair({ orbitals }: OrbitalData, index: number, look: LobeLook): LobePair {
  return look[lobeKind(orbitals[index].occupation)];
}

/** Evaluate one orbital and draw its two lobes; returns timings and triangle counts. Once they are built, `wanted` is
 * asked whether they are still to be drawn: if not, they never are, and it returns null; and `look` how they are. */
export async function showOrbital(renderer: Renderer, loaded: Loaded, index: number, iso: number,
                                  wanted: () => boolean = () => true,
                                  look: () => LobeLook = () => LOBE_LOOK): Promise<Record<string, number> | null> {
  const o = loaded.orbital;
  if (!o) throw new Error("not an orbital scene");
  const device = renderer.device;
  renderer.removeMeshes();
  const t0 = performance.now();
  o.builder.evaluate(o.data.orbitals[index].terms);
  await device.queue.onSubmittedWorkDone();
  const t1 = performance.now();
  const plus = o.builder.surface(iso, 1);
  const minus = o.builder.surface(iso, -1);
  await device.queue.onSubmittedWorkDone();
  const t2 = performance.now();
  if (!wanted()) {
    o.builder.discard(plus);
    o.builder.discard(minus);
    return null;
  }
  const now = look(), { opacity } = now, { positive, negative } = lobePair(o.data, index, now);
  renderer.addMesh(plus.vertices, plus.indices, plus.drawArgs, rgbOf(positive), opacity);
  renderer.addMesh(minus.vertices, minus.indices, minus.drawArgs, rgbOf(negative), opacity);
  o.current = index;
  o.iso = iso;
  const counts = await Promise.all([plus, minus].map(async (s) => new Uint32Array(await o.builder.read(s.drawArgs, 20))[0] / 3));
  const lo = [...loaded.atomBounds[0]] as Vec3, hi = [...loaded.atomBounds[1]] as Vec3;
  for (const surface of [plus, minus]) {
    const box = await o.builder.bounds(surface);
    surface.counters.destroy();
    for (let k = 0; box && k < 3; k++) {
      lo[k] = Math.min(lo[k], box[0][k]);
      hi[k] = Math.max(hi[k], box[1][k]);
    }
  }
  loaded.bounds = [lo, hi];
  return { evaluate_ms: t1 - t0, surfaces_ms: t2 - t1, triangles: counts[0] + counts[1] };
}

/** Give the lobes drawn, those of the current orbital of the scene loaded, this look in the pair of its kind, nothing
 * evaluated or built again; whether there are any. */
export function paintLobes(renderer: Renderer, loaded: Loaded | null, look: LobeLook): boolean {
  if (!loaded?.orbital) return false;
  const { positive, negative } = lobePair(loaded.orbital.data, loaded.orbital.current, look);
  const [plus, minus] = renderer.lobes; // as showOrbital adds them
  plus?.paint(rgbOf(positive), look.opacity);
  minus?.paint(rgbOf(negative), look.opacity);
  return plus !== undefined;
}

/** Largest error of the GPU field against the CPU reference shipped with the orbital. */
export async function checkOrbital(loaded: Loaded): Promise<Record<string, number> | null> {
  const o = loaded.orbital;
  const ref = o?.data.reference;
  if (!o || !ref || ref.orbital !== o.current) return null;
  const [nx, ny, nz] = o.builder.shape;
  const field = new Float32Array(await o.builder.read(o.builder.field, nx * ny * nz * 4));
  let maxAbs = 0, scale = 0;
  ref.indices.forEach((index, i) => {
    maxAbs = Math.max(maxAbs, Math.abs(field[index] - ref.values[i]));
    scale = Math.max(scale, Math.abs(ref.values[i]));
  });
  return { points: ref.indices.length, max_abs_error: maxAbs, max_value: scale, relative_error: maxAbs / scale };
}
