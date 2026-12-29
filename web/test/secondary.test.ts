import assert from "node:assert/strict";
import { test } from "node:test";
import { ownBlock } from "../src/core/layout.ts";
import { composeScenes, nameObject, subScene } from "../src/core/objects.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { KeptStructure, secondaryStructure } from "../src/core/secondary.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { MadeFrom } from "../src/session/origin.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];
const ELEMENTS: Record<string, number> = { H: 1, C: 6, N: 7, O: 8 };

type Vec = [number, number, number];

interface ResidueSpec {
  resn: string;
  resi: number;
  chain: string;
  category: string;
  atoms: { name: string; at: Vec }[];
}

/** A scene of these residues, in order; an atom's element is its name's first letter. */
function sceneOf(residues: ResidueSpec[]): Scene {
  const atoms = residues.flatMap((r, k) => r.atoms.map((a) => ({ ...a, residue: k, category: r.category })));
  const n = atoms.length;
  const table = (values: string[]) => [...new Set(values)];
  const atomTable = table(atoms.map((a) => a.name));
  const residueTable = table(residues.map((r) => r.resn));
  const chainTable = table(residues.map((r) => r.chain));
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [0, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a.at)),
    elements: new Uint8Array(atoms.map((a) => ELEMENTS[a.name[0]] ?? 0)),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a.category))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex: new Uint32Array(atoms.map((a) => a.residue)),
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a.name))),
    residueNames: new Uint16Array(residues.map((r) => residueTable.indexOf(r.resn))),
    residueChains: new Uint16Array(residues.map((r) => chainTable.indexOf(r.chain))),
    residueNumbers: new Int32Array(residues.map((r) => r.resi)),
  };
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec): Vec => {
  const l = norm(a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const deg = Math.PI / 180;

/** The atom D from internal coordinates: |CD| = bond, angle BCD, dihedral ABCD (degrees). */
function place(a: Vec, b: Vec, c: Vec, bond: number, angle: number, dihedral: number): Vec {
  const bc = unit(sub(c, b)), nrm = unit(cross(sub(b, a), bc)), m = cross(nrm, bc);
  const d0 = -bond * Math.cos(angle * deg);
  const d1 = bond * Math.sin(angle * deg) * Math.cos(dihedral * deg);
  const d2 = bond * Math.sin(angle * deg) * Math.sin(dihedral * deg);
  return [0, 1, 2].map((k) => c[k] + d0 * bc[k] + d1 * m[k] + d2 * nrm[k]) as Vec;
}

/**
 * A chain of alanines' backbones (N, CA, C, O) from standard geometry: bonds N–CA 1.458, CA–C 1.525, C–N 1.329,
 * C=O 1.231 Å; angles N–CA–C 111.2°, CA–C–N 116.2°, C–N–CA 121.7°, CA–C=O 120.5°; trans peptides; these φ and ψ.
 */
function backbone(count: number, phi: number, psi: number, chain = "A"): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  let n: Vec = [0, 0, 0], ca: Vec = [1.458, 0, 0];
  let c: Vec = [1.458 - 1.525 * Math.cos(111.2 * deg), 1.525 * Math.sin(111.2 * deg), 0];
  for (let k = 0; k < count; k++) {
    if (k > 0) {
      const next = place(n, ca, c, 1.329, 116.2, psi);
      const nextCa = place(ca, c, next, 1.458, 121.7, 180);
      const nextC = place(c, next, nextCa, 1.525, 111.2, phi);
      [n, ca, c] = [next, nextCa, nextC];
    }
    const o = place(n, ca, c, 1.231, 120.5, psi + 180);
    out.push({ resn: "ALA", resi: k + 1, chain, category: "protein",
      atoms: [{ name: "N", at: n }, { name: "CA", at: ca }, { name: "C", at: c }, { name: "O", at: o }] });
  }
  return out;
}

/** An ideal α-helix of 12 alanines (φ −57°, ψ −47°): 3.6 residues a turn, a rise of 1.5 Å per residue. */
const helix = () => backbone(12, -57, -47);

/**
 * Two antiparallel strands of six residues, A (along +x) and B (along −x), 4.8 Å apart in y. Each residue's C=O and
 * N–H point the same way, alternately towards the other strand and away from it; residue k of A faces residue 5 − k of
 * B, the even ones of A with their C=O and N–H towards it.
 */
function strands(): ResidueSpec[] {
  const out: ResidueSpec[] = [];
  const facing = (k: number) => (k % 2 === 0 ? 1 : -1);
  for (let k = 0; k < 6; k++) {
    const x = 3.4 * k, s = facing(k);
    out.push({ resn: "ALA", resi: k + 1, chain: "A", category: "protein", atoms: [
      { name: "N", at: [x, 0, 0] }, { name: "CA", at: [x + 1.05, 0, 0.5 * s] }, { name: "C", at: [x + 2.1, 0, 0] },
      { name: "O", at: [x + 2.1, 1.23 * s, 0] }] });
  }
  for (let m = 0; m < 6; m++) {
    const k = 5 - m, x = 3.4 * k, t = -facing(k);
    out.push({ resn: "ALA", resi: m + 1, chain: "B", category: "protein", atoms: [
      { name: "N", at: [x + 2.1, 4.8, 0] }, { name: "CA", at: [x + 1.05, 4.8, 0.5 * t] }, { name: "C", at: [x, 4.8, 0] },
      { name: "O", at: [x, 4.8 + 1.23 * t, 0] }] });
  }
  return out;
}

const water = (at: Vec): ResidueSpec => ({ resn: "WAT", resi: 1, chain: "", category: "water", atoms: [
  { name: "O", at }, { name: "H1", at: [at[0] + 0.96, at[1], at[2]] }, { name: "H2", at: [at[0] - 0.24, at[1] + 0.93, at[2]] }] });

const caOf = (r: ResidueSpec) => r.atoms.find((a) => a.name === "CA")!.at;

test("the ideal helix has the α-helix's rise and twist", () => {
  const residues = helix();
  // CA i to i+1 3.8 Å; i to i+3 about 5.0 Å and i to i+4 about 6.2 Å, as a rise of 1.5 Å and 100° per residue give.
  for (let i = 0; i + 4 < residues.length; i++) {
    const a = caOf(residues[i]);
    assert.ok(Math.abs(norm(sub(caOf(residues[i + 1]), a)) - 3.8) < 0.05, `CA ${i}-${i + 1}`);
    assert.ok(Math.abs(norm(sub(caOf(residues[i + 3]), a)) - 5.0) < 0.3, `CA ${i}-${i + 3}`);
    assert.ok(Math.abs(norm(sub(caOf(residues[i + 4]), a)) - 6.2) < 0.3, `CA ${i}-${i + 4}`);
  }
});

test("an ideal α-helix of 12 alanines: its interior is helix, its two ends coil", () => {
  const codes = secondaryStructure(sceneOf(helix()));
  assert.deepEqual(Array.from(codes), [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3]);
});

test("two antiparallel strands 4.8 Å apart: the paired residues are sheet, the ends coil", () => {
  const codes = secondaryStructure(sceneOf(strands()));
  assert.deepEqual(Array.from(codes), [3, 2, 2, 2, 2, 3, 3, 2, 2, 2, 2, 3]);
});

test("one strand alone, or the strands too far apart, make no sheet", () => {
  assert.deepEqual(Array.from(secondaryStructure(sceneOf(strands().slice(0, 6)))), [3, 3, 3, 3, 3, 3]);
  const apart = strands().map((r) => r.chain === "B"
    ? { ...r, atoms: r.atoms.map((a) => ({ ...a, at: [a.at[0], a.at[1] + 3, a.at[2]] as Vec })) } : r);
  assert.deepEqual(Array.from(secondaryStructure(sceneOf(apart))), Array(12).fill(3));
});

test("a protein residue without O, and a residue that is not protein, are code 0", () => {
  const residues = helix();
  residues[5] = { ...residues[5], atoms: residues[5].atoms.filter((a) => a.name !== "O") };
  const codes = secondaryStructure(sceneOf([...residues, water([0, 0, 30])]));
  assert.equal(codes[5], 0);
  assert.equal(codes[12], 0);
  for (const r of [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11]) assert.ok(codes[r] === 1 || codes[r] === 3, `residue ${r}`);
  // Residue 5 is no link: the turns across it are gone, the helix after it stays.
  assert.deepEqual(Array.from(codes.slice(7, 11)), [1, 1, 1, 1]);
  assert.deepEqual(Array.from(codes.slice(0, 5)), [3, 3, 3, 3, 3]);
});

test("residues farther apart than a link (C–N 2.5 Å) are not linked: no turn crosses the gap", () => {
  const residues = helix();
  const shift = unit(sub(residues[6].atoms[0].at, residues[5].atoms[2].at)).map((v) => v * 1.2);
  const moved = residues.map((r, k) => k < 6 ? r
    : { ...r, atoms: r.atoms.map((a) => ({ ...a, at: [0, 1, 2].map((i) => a.at[i] + shift[i]) as Vec })) });
  // C(5)–N(6) is now 1.329 + 1.2 = 2.53 Å.
  assert.ok(norm(sub(moved[6].atoms[0].at, moved[5].atoms[2].at)) > 2.5);
  assert.deepEqual(Array.from(secondaryStructure(sceneOf(moved))), [3, 1, 1, 1, 1, 3, 3, 1, 1, 1, 1, 3]);
});

test("backbone atoms are the first of each name, and atoms that are not finite take no part", () => {
  const residues = helix();
  // A second N in residue 3, far away: the first is the backbone's.
  residues[3] = { ...residues[3], atoms: [...residues[3].atoms, { name: "N", at: [100, 100, 100] }] };
  assert.deepEqual(Array.from(secondaryStructure(sceneOf(residues))), [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3]);
  const scene = sceneOf(helix());
  scene.positions.fill(NaN, 0, 4 * 3); // residue 0's backbone
  const codes = secondaryStructure(scene);
  assert.equal(codes[0], 0);
  assert.ok(codes.slice(1).every((c) => c === 1 || c === 3));
});

test("a residue with one backbone atom not finite has no backbone: code 0, and no link either side", () => {
  const scene = sceneOf(strands());
  scene.positions[(2 * 4 + 1) * 3] = NaN; // A3's CA, x
  // A3 neither donates nor accepts, and is no neighbour: A5–B2 alone is a bridge, an isolated one.
  assert.deepEqual(Array.from(secondaryStructure(scene)), [3, 3, 0, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
});

test("bridges and ladders do not cross breaks in the chains", () => {
  // A4–A6 and B1–B2 moved 100 Å away: breaks between A3 and A4, and between B2 and B3. A2–B5 and A3–B4 stay a ladder
  // (one fragment); A4–B3 would need bonds from both fragments; A5–B2 is an isolated bridge.
  const moved = strands().map((r, k) => (k >= 3 && k <= 7)
    ? { ...r, atoms: r.atoms.map((a) => ({ ...a, at: [a.at[0], a.at[1], a.at[2] + 100] as Vec })) } : r);
  assert.deepEqual(Array.from(secondaryStructure(sceneOf(moved))), [3, 2, 2, 3, 3, 3, 3, 3, 3, 2, 2, 3]);
});

test("the codes are computed once per scene", () => {
  const scene = sceneOf(helix());
  const codes = secondaryStructure(scene);
  assert.equal(secondaryStructure(scene), codes);
  assert.notEqual(secondaryStructure(sceneOf(helix())), codes);
});

test("helix, sheet and coil select every atom of their residues", () => {
  const scene = sceneOf([...helix(), water([0, 0, 30])]);
  const picked = (text: string) => Array.from(selectAtoms(scene, text).entries()).filter(([, v]) => v).map(([i]) => i);
  assert.deepEqual(picked("helix"), [...Array(40).keys()].map((i) => i + 4));
  assert.deepEqual(picked("coil"), [0, 1, 2, 3, 44, 45, 46, 47]);
  assert.deepEqual(picked("sheet"), []);
  assert.deepEqual(picked("not (helix or sheet or coil)"), [48, 49, 50]);
});

test("residues of two objects are never linked or bonded: each object's structure is its own", () => {
  // The two strands as two objects: no ladder between them, so no sheet.
  const both = strands();
  const two = composeScenes([{ name: "a", scene: sceneOf(both.slice(0, 6)) }, { name: "b", scene: sceneOf(both.slice(6)) }]);
  assert.deepEqual(Array.from(secondaryStructure(two)), Array(12).fill(3));
  // A copy laid over its source (`object NAME = SEL`): each keeps the codes it has alone.
  const alone = Array.from(secondaryStructure(sceneOf(strands())));
  const over = composeScenes([{ name: "src", scene: sceneOf(strands()) }, { name: "copy", scene: sceneOf(strands()) }]);
  assert.deepEqual(Array.from(secondaryStructure(over)), [...alone, ...alone]);
  const helices = composeScenes([{ name: "src", scene: sceneOf(helix()) }, { name: "copy", scene: sceneOf(helix()) }]);
  assert.deepEqual(Array.from(secondaryStructure(helices)), [...Array.from(secondaryStructure(sceneOf(helix()))),
    ...Array.from(secondaryStructure(sceneOf(helix())))]);
});

test("a copy made at a later frame changes no code of its source: the copy's are its own positions'", () => {
  // A trajectory of two frames: a helix on frame 1, where its codes are computed, and an extended chain on frame 2.
  const folded = [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3], extended = Array(12).fill(3);
  const md = nameObject(sceneOf(helix()), "md");
  md.header.trajectory = { frames: 2, time: 0 };
  const helical = md.positions.slice(), unfolded = sceneOf(backbone(12, -120, 130)).positions;
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(md, [], [{ name: "md", kind: "trajectory", scene: md }]);
  assert.deepEqual(Array.from(secondaryStructure(md)), folded);
  md.positions.set(unfolded);
  const all = () => new Uint8Array(session.installed!.header.atoms).fill(1, 0, md.header.atoms);
  const made: MadeFrom = { text: "protein", before: [{ id: 1, name: "md" }], context: ["align off", "frame 2"] };
  const helixOf = (name: string) => selectAtoms(session.installed!, `object ${name} and helix`).reduce((n, v) => n + v, 0);
  assert.equal(helixOf("md"), 40);
  // The codes are there as the scene is announced: the cartoon is drawn from them then.
  const announced: number[][] = [];
  session.on("scene", () => announced.push(Array.from(secondaryStructure(session.installed!))));
  session.copy("snap", all(), made);
  assert.deepEqual(announced, [[...folded, ...extended]]);
  assert.deepEqual([helixOf("md"), helixOf("snap")], [40, 0]);
  // Atoms taken on frame 1, the copy made once frame 2 is shown: its codes are frame 1's, the others' unchanged.
  const mask = all();
  session.installed!.positions.set(helical);
  const taken = subScene(session.installed!, mask);
  session.installed!.positions.set(unfolded);
  session.copy("early", mask, made, taken);
  assert.deepEqual(announced[1], [...folded, ...extended, ...folded]);
  // No codes read before the copy: computed when first read, as any scene's.
  const still = new Session({ ...DEFAULT_STYLE }, "studio");
  still.install(nameObject(sceneOf(helix()), "a"));
  still.copy("b", new Uint8Array(48).fill(1), made);
  assert.deepEqual(Array.from(secondaryStructure(still.installed!)), [...folded, ...folded]);
});

const FOLDED = [3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3], EXTENDED = Array(12).fill(3);
const SHEET = [3, 2, 2, 2, 2, 3, 3, 2, 2, 2, 2, 3];
/** The codes of the installed scene's block of the object of that name. */
const codesOf = (session: Session, name: string): number[] => {
  const scene = session.installed!, b = ownBlock(scene, session.objects.find((o) => o.name === name)!.id)!;
  return Array.from(secondaryStructure(scene).subarray(b.residueStart, b.residueStart + b.residues));
};

test("the helix's codes follow its residues through an add, a close, a copy and a pose replaced beside it", () => {
  const md = nameObject(sceneOf(helix()), "md");
  md.header.trajectory = { frames: 2, time: 0 };
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(md, [], [{ name: "md", kind: "trajectory", scene: md }]);
  assert.deepEqual(Array.from(secondaryStructure(md)), FOLDED); // read at frame 1, as the installation reads them
  md.positions.set(sceneOf(backbone(12, -120, 130)).positions); // frame 2 shown: no helix at its positions
  const mask = () => new Uint8Array(session.installed!.header.atoms).fill(1, 0, md.header.atoms);
  assert.deepEqual(Array.from(secondaryStructure(subScene(session.installed!, mask()))), EXTENDED);
  session.add({ name: "other", kind: "structure", scene: sceneOf(strands()) });
  assert.deepEqual([codesOf(session, "md"), codesOf(session, "other")], [FOLDED, SHEET]);
  session.remove("other");
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), FOLDED);
  const made: MadeFrom = { text: "object md", before: [{ id: 1, name: "md" }], context: ["frame 2"] };
  session.copy("snap", mask(), made); // the copy's own, from its positions: frame 2's
  assert.deepEqual([codesOf(session, "md"), codesOf(session, "snap")], [FOLDED, EXTENDED]);
  session.add({ name: "pose", kind: "pose", scene: nameObject(sceneOf(strands()), "pose") });
  assert.deepEqual(codesOf(session, "pose"), SHEET);
  // The rules re-evaluated by their texts (`helix`) read the codes before the new scene is installed: those kept.
  session.replace("pose", nameObject(sceneOf(strands().slice(0, 6)), "pose"),
    (installed) => (secondaryStructure(installed), []));
  assert.deepEqual([codesOf(session, "md"), codesOf(session, "snap"), codesOf(session, "pose")],
    [FOLDED, EXTENDED, [3, 3, 3, 3, 3, 3]]);
});

test("a block whose object's scene was replaced has its codes computed again, on its new scene", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(nameObject(sceneOf(helix()), "a"));
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), FOLDED);
  session.add({ name: "b", kind: "structure", scene: sceneOf(strands()) });
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), [...FOLDED, ...SHEET]);
  session.replace("a", nameObject(sceneOf(backbone(12, -120, 130)), "a"), () => []);
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), [...EXTENDED, ...SHEET]);
  session.remove("b"); // the codes of its new scene kept
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), EXTENDED);
  session.replace("a", nameObject(sceneOf(helix()), "a"), () => []); // alone: the scene given installed
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), FOLDED);
});

test("a composition whose objects all hold their own atoms, first read, has the codes computed as any scene's", () => {
  const parts = () => [{ name: "a", scene: sceneOf(helix()) }, { name: "b", scene: sceneOf(strands()) },
    { name: "c", scene: sceneOf(strands().slice(0, 6)) }];
  const today = Array.from(secondaryStructure(composeScenes(parts())));
  assert.deepEqual(today, [...FOLDED, ...SHEET, 3, 3, 3, 3, 3, 3]);
  const opened = new Session({ ...DEFAULT_STYLE }, "studio"), given = parts();
  opened.install(composeScenes(given), [], given.map((p) => ({ ...p, kind: "structure" })));
  assert.deepEqual(Array.from(secondaryStructure(opened.installed!)), today);
  const added = new Session({ ...DEFAULT_STYLE }, "studio"), [first, ...rest] = parts();
  added.install(nameObject(first.scene, "a"));
  for (const p of rest) added.add({ ...p, kind: "structure" });
  assert.deepEqual(Array.from(secondaryStructure(added.installed!)), today);
});

test("a composition computes only its blocks of no codes kept, reading no position of the others", () => {
  const md = nameObject(sceneOf(helix()), "md");
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(md);
  assert.deepEqual(Array.from(secondaryStructure(md)), FOLDED);
  session.add({ name: "other", kind: "structure", scene: sceneOf(strands()) });
  const scene = session.installed!, own = md.header.atoms * 3;
  let reads = 0;
  scene.positions = new Proxy(scene.positions, {
    get: (target, key) => {
      if (typeof key === "string" && Number(key) < own) reads++;
      return Reflect.get(target, key);
    },
  });
  assert.deepEqual(Array.from(secondaryStructure(scene)), [...FOLDED, ...SHEET]);
  assert.equal(reads, 0);
});

test("a single object's scene of no blocks, installed as it is, keeps its codes into a copy made at a later frame", () => {
  const md = sceneOf(helix());
  md.header.trajectory = { frames: 2, time: 0 };
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(md, [], [{ name: "md", kind: "trajectory", scene: md }]);
  assert.deepEqual(Array.from(secondaryStructure(md)), FOLDED);
  md.positions.set(sceneOf(backbone(12, -120, 130)).positions);
  const made: MadeFrom = { text: "object md", before: [{ id: 1, name: "md" }], context: ["frame 2"] };
  session.copy("snap", new Uint8Array(md.header.atoms).fill(1), made);
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), [...FOLDED, ...EXTENDED]);
});

test("a block a move shortened keeps the codes its residues had, by where they were first", () => {
  const whole = sceneOf(helix()), kept = new KeptStructure();
  const first = composeScenes([{ name: "a", scene: whole, id: 1 }]);
  kept.take(first, [{ id: 1, scene: whole }]);
  assert.deepEqual(Array.from(secondaryStructure(first)), FOLDED);
  // The last six residues held by object 2, their atoms first in object 1; object 1, holding the others, closed.
  const mask = Uint8Array.from(whole.residueIndex, (r) => (r >= 6 ? 1 : 0));
  const atoms = [...mask.keys()].filter((i) => mask[i] === 1);
  const firstIn = { ids: new Uint32Array(atoms.length).fill(1), indices: Uint32Array.from(atoms),
    residues: { ids: new Uint32Array(6).fill(1), indices: Uint32Array.from([6, 7, 8, 9, 10, 11]) } };
  const held = { id: 2, scene: subScene(whole, mask), firstIn };
  const later = composeScenes([{ name: "b", ...held }]);
  assert.deepEqual(later.header.blocks?.map((b) => [b.id, b.residues]), [[1, 6]]);
  kept.take(later, [held]);
  assert.deepEqual(Array.from(secondaryStructure(later)), FOLDED.slice(6));
  assert.notDeepEqual(Array.from(secondaryStructure(subScene(whole, mask))), FOLDED.slice(6)); // were they computed
});

test("a helix split by residues by a move keeps its codes, read late: the move read them on the whole of it", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(nameObject(sceneOf(helix()), "a"));
  const back = Uint8Array.from(session.installed!.residueIndex, (r) => (r >= 6 ? 1 : 0));
  session.move("b", back, { text: "resi 7-12", before: [{ id: 1, name: "a" }], context: [] });
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), FOLDED);
  session.remove("b"); // what is left of the helix: its first six residues, never computed alone
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), FOLDED.slice(0, 6));
  const front = Uint8Array.from(back, (v) => 1 - v);
  assert.notDeepEqual(Array.from(secondaryStructure(subScene(sceneOf(helix()), front))), FOLDED.slice(0, 6));
});

test("an object's own scene read before gives its block's codes, read late, whatever its positions since", () => {
  const x = sceneOf(helix());
  assert.deepEqual(Array.from(secondaryStructure(x)), FOLDED);
  x.positions.set(sceneOf(backbone(12, -120, 130)).positions);
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(nameObject(sceneOf(strands()), "s"));
  session.add({ name: "x", kind: "structure", scene: x });
  assert.deepEqual([codesOf(session, "s"), codesOf(session, "x")], [SHEET, FOLDED]);
});

test("a scene installed as it came, of several blocks, keeps its codes under its object's id, read late", () => {
  const halves = () => composeScenes([{ name: "p", scene: sceneOf(helix().slice(0, 6)) },
    { name: "q", scene: sceneOf(helix().slice(6)) }]);
  const own = Array.from(secondaryStructure(halves())); // no link nor bond between its two blocks
  assert.notDeepEqual(own, FOLDED);
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(halves());
  session.add({ name: "o", kind: "structure", scene: sceneOf(strands()) });
  assert.deepEqual([codesOf(session, "scene"), codesOf(session, "o")], [own, SHEET]);
});

test("a scene taken before a pose replaced its object keeps the codes of its own time, read late", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  session.install(nameObject(sceneOf(helix()), "a"));
  session.add({ name: "p", kind: "pose", scene: nameObject(sceneOf(strands()), "p") });
  const before = session.installed!;
  session.replace("p", nameObject(sceneOf(strands().slice(0, 6)), "p"), () => []);
  assert.deepEqual(Array.from(secondaryStructure(session.installed!)), [...FOLDED, 3, 3, 3, 3, 3, 3]);
  assert.deepEqual(Array.from(secondaryStructure(before)), [...FOLDED, ...SHEET]);
});
