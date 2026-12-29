// Several scenes as named objects of one scene: composing them (laid out as core/layout.ts says), finding an atom's
// object, taking some atoms of a scene as a scene of their own, and the colour of an object added beside others. Where
// atoms go from one composition to another is core/carry.ts's.
import { coordinationOf } from "./coordination.ts";
import { type FirstIn, type Layout, layoutOf, NONE } from "./layout.ts";
import type { Vec3 } from "./math.ts";
import { type Place, placed, placedBounds } from "./place.ts";
import { type Block, componentsOf, indexArray, insertionsOf, type Scene } from "./scene.ts";
import type { RuleSetting } from "./style.ts";

// Defined in core/scene.ts, whose atomLabel needs it (scene.ts does not import this module); exported here too.
export { objectAtoms, objectOf, objectResidues } from "./scene.ts";

/** Each block's index on its own atoms and residues: per atom and per residue, an index into the k blocks given. */
function ownersOfBlocks(blocks: readonly Block[], atoms: number, residues: number):
  { atomOwners: Uint16Array | Uint32Array; residueOwners: Uint16Array | Uint32Array } {
  const atomOwners = indexArray(blocks.length, atoms), residueOwners = indexArray(blocks.length, residues);
  blocks.forEach((b, k) => {
    atomOwners.fill(k, b.start, b.start + b.atoms);
    residueOwners.fill(k, b.residueStart, b.residueStart + b.residues);
  });
  return { atomOwners, residueOwners };
}

/**
 * The colours of the carbons of what is added beside another object (`add NAME`, `pose add N`), in the order they are
 * given (addedColor): told apart, with normal vision and with each colour blindness, from one another and from the
 * colours a structure has alone (helices, sheets, coils, a protein's carbons).
 */
export const ADDED_COLORS: readonly string[] = ["#238c8c", "#604dbf", "#8c8c38", "#36d9a3", "#8c4d4d"];

/** The colour of what is added now, given the rules: the first of ADDED_COLORS that no colour rule in force (not off)
 * sets, or, when all are set, the first of those the fewest set. */
export function addedColor(rules: readonly (RuleSetting & { readonly off?: true })[]): string {
  const set = rules.flatMap((rule) => (rule.kind === "color" && !rule.off
    ? [`#${rule.value.map((v) => v.toString(16).padStart(2, "0")).join("")}`] : []));
  const times = ADDED_COLORS.map((colour) => set.filter((c) => c === colour).length);
  return ADDED_COLORS[times.indexOf(Math.min(...times))];
}

/** A scene to compose, the name of its object, its id and where its atoms were first (core/layout.ts), if known, and its
 * place (core/place.ts), if it has one. */
interface ScenePart {
  name: string;
  scene: Scene;
  id?: number;
  firstIn?: FirstIn;
  place?: Place;
}

/** Throws unless the name is a valid object name: not empty, no whitespace, '(' or ')'. */
function checkName(name: string): void {
  if (name === "") throw new Error("an object needs a name");
  if (/[\s()]/.test(name)) throw new Error(`the object name '${name}' has whitespace, '(' or ')'`);
}

/** Throws unless every name is a valid object name (not empty, no whitespace, '(' or ')') given once. */
function checkNames(parts: readonly ScenePart[]): void {
  const seen = new Set<string>();
  for (const { name } of parts) {
    checkName(name);
    if (seen.has(name)) throw new Error(`the object name '${name}' is given twice`);
    seen.add(name);
  }
}

/**
 * Make the scene one object of that name, in place: its header.objects that name alone, its header.blocks the one
 * block of all its atoms and residues, each of them owned by it; returns the same scene. Throws for a name
 * composeScenes refuses (empty, whitespace, '(' or ')').
 */
export function nameObject(scene: Scene, name: string): Scene {
  checkName(name);
  const { atoms, residues } = scene.header;
  const blocks = [{ start: 0, atoms, residueStart: 0, residues }];
  scene.header.objects = [name];
  scene.header.blocks = blocks;
  Object.assign(scene, ownersOfBlocks(blocks, atoms, residues));
  return scene;
}

/**
 * Give the scene's object `name` the name `to`, in place: the scene stays the very one, its header.objects a new array,
 * its blocks and owners the same; nothing when it has no object of that name. Throws for a name composeScenes refuses.
 */
export function renameObject(scene: Scene, name: string, to: string): void {
  checkName(to);
  const { objects } = scene.header;
  if (!objects?.includes(name)) return;
  scene.header.objects = objects.map((o) => (o === name ? to : o));
}

/** The first table followed by each later table's entries it lacks, in order, and where each table's entries went. */
function mergeTables(tables: readonly (readonly string[])[]): { names: string[]; remaps: number[][] } {
  const names = [...tables[0]];
  const at = new Map<string, number>();
  names.forEach((name, k) => {
    if (!at.has(name)) at.set(name, k);
  });
  const remaps = [tables[0].map((_, k) => k)];
  for (const table of tables.slice(1)) {
    remaps.push(table.map((name) => {
      let k = at.get(name);
      if (k === undefined) {
        k = names.length;
        at.set(name, k);
        names.push(name);
      }
      return k;
    }));
  }
  return { names, remaps };
}

/** Each part's indices remapped into the merged table, one after the other, in an array sized for that table. */
function concatIndices(table: { names: string[]; remaps: number[][] },
                       parts: readonly (Uint16Array | Uint32Array)[]): Uint16Array | Uint32Array {
  const out = indexArray(table.names.length, parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  parts.forEach((p, j) => {
    const remap = table.remaps[j];
    for (let i = 0; i < p.length; i++) out[offset + i] = remap[p[i]];
    offset += p.length;
  });
  return out;
}

/**
 * The parts as one scene, each a named object, laid out as core/layout.ts says: one block per id atoms were first in
 * (header.blocks, each with that id when the parts have ids), its atoms in their first order whoever holds them, each
 * owned by the object holding it (atomOwners, residueOwners). Parts that all hold their own atoms (no firstIn) are
 * concatenated: each part's atoms, residues and bonds follow the previous part's, block k part k's. With one part laid
 * out as its own scene, the scene's own arrays (not copied), new owners and a copy of its header; a part's own
 * objects, blocks and owners are ignored. Each part's positions, and its bounds, are where its place puts them, in arrays
 * of their own. Throws for no parts, an empty name, a name with whitespace, '(' or ')', a name given twice, or what
 * layoutOf refuses (an id given twice, two atoms first at one place).
 */
export function composeScenes(parts: readonly ScenePart[]): Scene {
  if (parts.length === 0) throw new Error("no scenes to compose");
  checkNames(parts);
  // A part of no id is laid out under one of its own, below any id given, and its block says none.
  const unknown = (k: number) => -1 - k;
  const layout = layoutOf(parts.map((p, k) => ({ id: p.id ?? unknown(k), scene: p.scene,
    ...(p.firstIn ? { firstIn: p.firstIn } : {}) })));
  const objects = parts.map((p) => p.name);
  const unknowns = new Set<number>();
  parts.forEach((p, k) => { if (p.id === undefined) unknowns.add(unknown(k)); });
  const blocks: Block[] = layout.blocks.map(({ id, ...block }) => (unknowns.has(id) ? block : { ...block, id }));
  const { atoms, residues } = layout;
  const owners = { atomOwners: layout.atomOwners, residueOwners: layout.residueOwners };
  const bonds = parts.reduce((sum, p) => sum + p.scene.header.bonds, 0);
  const own = layout.places[0];
  if (parts.length === 1 && !own.atomAt && own.atomStart === 0 && !own.residueAt && own.residueStart === 0
      && residues === parts[0].scene.header.residues) {
    const { scene, place } = parts[0];
    return { ...scene, header: { ...scene.header, ...(place ? { bounds: placedBounds(parts) } : {}), objects, blocks },
      positions: placed(scene.positions, place), ...owners };
  }
  if (parts.some((p) => p.firstIn)) return composeLaidOut(parts, layout, objects, blocks, owners, bonds);

  const positions = new Float32Array(atoms * 3);
  const elements = new Uint8Array(atoms);
  const radii = new Float32Array(atoms);
  const residueIndex = new Uint32Array(atoms);
  const bondArray = new Uint32Array(bonds * 2);
  const residueNumbers = new Int32Array(residues);
  let b = 0;
  parts.forEach(({ scene, place }, j) => {
    const { start: a, atoms: n, residueStart: r, residues: m } = blocks[j];
    positions.set(placed(scene.positions.subarray(0, n * 3), place), a * 3);
    elements.set(scene.elements.subarray(0, n), a);
    radii.set(scene.radii.subarray(0, n), a);
    for (let i = 0; i < n; i++) residueIndex[a + i] = scene.residueIndex[i] + r;
    const c = scene.header.bonds * 2;
    for (let i = 0; i < c; i++) bondArray[b + i] = scene.bonds[i] + a;
    b += c;
    residueNumbers.set(scene.residueNumbers.subarray(0, m), r);
  });

  // Names and categories: each table is the first part's, then each later part's entries it lacks.
  const atomTable = mergeTables(parts.map((p) => p.scene.header.names.atoms));
  const residueTable = mergeTables(parts.map((p) => p.scene.header.names.residues));
  const chainTable = mergeTables(parts.map((p) => p.scene.header.names.chains));
  const categoryTable = mergeTables(parts.map((p) => p.scene.header.categories));
  const atomNames = concatIndices(atomTable, parts.map((p, j) => p.scene.atomNames.subarray(0, blocks[j].atoms)));
  const residueNames = concatIndices(residueTable,
    parts.map((p, j) => p.scene.residueNames.subarray(0, blocks[j].residues)));
  const residueChains = concatIndices(chainTable,
    parts.map((p, j) => p.scene.residueChains.subarray(0, blocks[j].residues)));
  const categories = new Uint8Array(atoms);
  parts.forEach(({ scene }, j) => {
    const { start: a, atoms: n } = blocks[j], remap = categoryTable.remaps[j];
    for (let i = 0; i < n; i++) categories[a + i] = remap[scene.categories[i]];
  });

  return {
    header: { ...parts[0].scene.header, atoms, bonds, residues, bounds: placedBounds(parts),
      names: { atoms: atomTable.names, residues: residueTable.names, chains: chainTable.names },
      categories: categoryTable.names, objects, blocks, ...componentsOf(parts.map((p) => p.scene)) },
    positions, elements, categories, radii, residueIndex, bonds: bondArray, atomNames, residueNames, residueChains,
    residueNumbers, ...owners, ...coordinationOf(parts.map((p) => p.scene), (k, i) => blocks[k].start + i),
    ...insertionsOf(parts.map((p) => p.scene), residues, (k, r) => blocks[k].residueStart + r),
  };
}

/**
 * The parts as one scene in the layout given, some holding atoms first in another (composeScenes): each atom where the
 * layout places it, its residue where its residue is, each part's bonds after the previous part's; the tables merged as
 * the concatenation merges them.
 */
function composeLaidOut(parts: readonly ScenePart[], layout: Layout, objects: string[], blocks: Block[],
                        owners: { atomOwners: Uint16Array | Uint32Array; residueOwners: Uint16Array | Uint32Array },
                        bonds: number): Scene {
  const { atoms, residues } = layout;
  const atomTable = mergeTables(parts.map((p) => p.scene.header.names.atoms));
  const residueTable = mergeTables(parts.map((p) => p.scene.header.names.residues));
  const chainTable = mergeTables(parts.map((p) => p.scene.header.names.chains));
  const categoryTable = mergeTables(parts.map((p) => p.scene.header.categories));
  const positions = new Float32Array(atoms * 3);
  const elements = new Uint8Array(atoms);
  const categories = new Uint8Array(atoms);
  const radii = new Float32Array(atoms);
  const residueIndex = new Uint32Array(atoms);
  const atomNames = indexArray(atomTable.names.length, atoms);
  const residueNames = indexArray(residueTable.names.length, residues);
  const residueChains = indexArray(chainTable.names.length, residues);
  const residueNumbers = new Int32Array(residues);
  const bondArray = new Uint32Array(bonds * 2);
  let b = 0;
  parts.forEach(({ scene, place }, k) => {
    const h = scene.header, at = placed(scene.positions, place);
    for (let i = 0; i < h.atoms; i++) {
      const c = layout.atomOf(k, i);
      positions.set(at.subarray(i * 3, i * 3 + 3), c * 3);
      elements[c] = scene.elements[i];
      categories[c] = categoryTable.remaps[k][scene.categories[i]];
      radii[c] = scene.radii[i];
      residueIndex[c] = layout.residueOf(k, scene.residueIndex[i]);
      atomNames[c] = atomTable.remaps[k][scene.atomNames[i]];
    }
    for (let r = 0; r < h.residues; r++) {
      const c = layout.residueOf(k, r);
      if (c === NONE) continue;
      residueNames[c] = residueTable.remaps[k][scene.residueNames[r]];
      residueChains[c] = chainTable.remaps[k][scene.residueChains[r]];
      residueNumbers[c] = scene.residueNumbers[r];
    }
    for (let i = 0; i < h.bonds * 2; i++) bondArray[b++] = layout.atomOf(k, scene.bonds[i]);
  });
  return {
    header: { ...parts[0].scene.header, atoms, bonds, residues, bounds: placedBounds(parts),
      names: { atoms: atomTable.names, residues: residueTable.names, chains: chainTable.names },
      categories: categoryTable.names, objects, blocks, ...componentsOf(parts.map((p) => p.scene)) },
    positions, elements, categories, radii, residueIndex, bonds: bondArray, atomNames, residueNames, residueChains,
    residueNumbers, ...owners, ...coordinationOf(parts.map((p) => p.scene), (k, i) => layout.atomOf(k, i)),
    ...insertionsOf(parts.map((p) => p.scene), residues, (k, r) => layout.residueOf(k, r)),
  };
}

/**
 * The atoms of the mask as a scene of their own, at the positions the scene has now, every array and table new: the
 * atoms in order; the residues holding at least one of them, in order, renumbered from 0; the bonds, the metals' to
 * other residues too, with both atoms kept (one with an end left out is dropped). The name and category tables are whole, so the indices into them do not
 * change. The header is a copy with its counts and bounds (the kept positions') set, no trajectory, poses, pose,
 * objects nor blocks, and no box; the scene has no owners (nameObject gives it them). Throws when the mask is not one
 * entry per atom of the scene, or holds no atom.
 */
export function subScene(scene: Scene, mask: Uint8Array): Scene {
  const h = scene.header;
  if (mask.length !== h.atoms) throw new Error(`the mask has ${mask.length} atoms, the scene ${h.atoms}`);
  // Where each atom and residue goes: its new index, or -1 when it is left out.
  const atomAt = new Int32Array(h.atoms).fill(-1), residueAt = new Int32Array(h.residues).fill(-1);
  let atoms = 0, residues = 0, bonds = 0;
  for (let i = 0; i < h.atoms; i++) {
    if (!mask[i]) continue;
    atomAt[i] = atoms++;
    residueAt[scene.residueIndex[i]] = 0;
  }
  if (atoms === 0) throw new Error("no atoms to copy");
  for (let r = 0; r < h.residues; r++) if (residueAt[r] === 0) residueAt[r] = residues++;
  const kept = (b: number) => atomAt[scene.bonds[b * 2]] >= 0 && atomAt[scene.bonds[b * 2 + 1]] >= 0;
  for (let b = 0; b < h.bonds; b++) if (kept(b)) bonds++;

  const positions = new Float32Array(atoms * 3);
  const elements = new Uint8Array(atoms);
  const categories = new Uint8Array(atoms);
  const radii = new Float32Array(atoms);
  const residueIndex = new Uint32Array(atoms);
  const atomNames = indexArray(h.names.atoms.length, atoms);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < h.atoms; i++) {
    const a = atomAt[i];
    if (a < 0) continue;
    for (let k = 0; k < 3; k++) {
      const x = scene.positions[i * 3 + k];
      positions[a * 3 + k] = x;
      lo[k] = Math.min(lo[k], x);
      hi[k] = Math.max(hi[k], x);
    }
    elements[a] = scene.elements[i];
    categories[a] = scene.categories[i];
    radii[a] = scene.radii[i];
    residueIndex[a] = residueAt[scene.residueIndex[i]];
    atomNames[a] = scene.atomNames[i];
  }
  const residueNames = indexArray(h.names.residues.length, residues);
  const residueChains = indexArray(h.names.chains.length, residues);
  const residueNumbers = new Int32Array(residues);
  for (let r = 0; r < h.residues; r++) {
    const s = residueAt[r];
    if (s < 0) continue;
    residueNames[s] = scene.residueNames[r];
    residueChains[s] = scene.residueChains[r];
    residueNumbers[s] = scene.residueNumbers[r];
  }
  const bondArray = new Uint32Array(bonds * 2);
  for (let b = 0, k = 0; b < h.bonds; b++) {
    if (!kept(b)) continue;
    bondArray[k++] = atomAt[scene.bonds[b * 2]];
    bondArray[k++] = atomAt[scene.bonds[b * 2 + 1]];
  }

  const { trajectory: _trajectory, poses: _poses, pose: _pose, objects: _objects, blocks: _blocks, ...rest } = h;
  return {
    header: { ...structuredClone(rest), atoms, bonds, residues, bounds: [lo, hi], box: null },
    positions, elements, categories, radii, residueIndex, bonds: bondArray, atomNames, residueNames, residueChains,
    residueNumbers, ...coordinationOf([scene], (_, i) => atomAt[i]),
    ...insertionsOf([scene], residues, (_, r) => residueAt[r]),
  };
}
