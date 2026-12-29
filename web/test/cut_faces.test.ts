// The opaque atoms' faces cut by the front plane: each cap's depth is its point's power distance mapped
// into (0, CUT_DEPTH] (gpu/atom_batch.ts's cutDepth, common.wgsl's), so where caps overlap the depth test keeps, at
// every pixel, the one the point lies deepest in, and the faces meet along one straight line; drawn flat in a section
// shade (composite.wgsl).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

// atom_batch.ts imports the translucent atoms' shaders' text, which the bundle inlines: read here as text too.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});
const { CUT_BIT, CUT_DEPTH, cutDepth, cutMark, isCutMark, SECTION_SHADE } = await import("../src/gpu/atom_batch.ts");
const { CAP_DEPTH } = await import("../src/gpu/atom_glass.ts");
const { Camera } = await import("../src/core/camera.ts");
const { pickAtom, pickRay, viewDirection } = await import("../src/core/pick.ts");

const shader = (name: string): string =>
  readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");

type Vec = [number, number, number];
const f = Math.fround;
const sub = (a: Vec, b: Vec): Vec => [f(a[0] - b[0]), f(a[1] - b[1]), f(a[2] - b[2])];
const dot = (a: Vec, b: Vec): number => f(f(f(a[0] * b[0]) + f(a[1] * b[1])) + f(a[2] * b[2]));

/** A sphere's power distance at p: |p − c|² − r², in f32 as the shader computes it. */
function spherePower(p: Vec, c: Vec, r: number): number {
  const off = sub(p, c);
  return f(dot(off, off) - f(r * r));
}

/** A bond's power distance at p (from `start` along the unit axis u): its squared distance to the axis − r². */
function stickPower(p: Vec, start: Vec, u: Vec, r: number): number {
  const rel = sub(p, start), along = dot(rel, u);
  const across: Vec = [f(rel[0] - f(along * u[0])), f(rel[1] - f(along * u[1])), f(rel[2] - f(along * u[2]))];
  return f(dot(across, across) - f(r * r));
}

/**
 * The point on the plane (view z = −near) a pixel's ray meets, as a cap's `hitOf` finds it in f32 from its own quad's
 * interpolated ray: `jitter` nudges the ray by about an f32 step, as two atoms' quads interpolate it differently.
 */
function onPlane(x: number, y: number, near: number, jitter: number): Vec {
  const len = Math.hypot(x, y, near);
  const d: Vec = [f(x / len * (1 + jitter * 2 ** -23)), f(y / len * (1 - jitter * 2 ** -23)), f(-near / len)];
  const t = f(-near / d[2]);
  return [f(d[0] * t), f(d[1] * t), f(d[2] * t)];
}

test("the shaders declare the cut faces' constants and depth as atom_batch.ts does", () => {
  const common = shader("common");
  assert.ok(common.includes(`const CUT_DEPTH: f32 = ${CUT_DEPTH.toExponential()};`));
  assert.ok(common.includes(`const SECTION_SHADE: f32 = ${SECTION_SHADE.toFixed(1)};`));
  assert.ok(common.includes("return CUT_DEPTH / (1.0 - min(power, 0.0));"));
  // Each cap's depth, a sphere's and a bond's, is its point's power distance; never its projection.
  const spheres = shader("spheres"), cylinders = shader("cylinders");
  assert.ok(spheres.includes("out.depth = cutDepth(dot(off, off) - in.radius * in.radius);"));
  assert.ok(cylinders.includes("out.depth = cutDepth(dot(across, across) - r * r);"));
  assert.doesNotMatch(spheres + cylinders, /max\(clip\.z \/ clip\.w, 0\.0\)|max\(out\.depth, 0\.0\)/);
  // The opaque pass marks a cut face's colour, keeps its normal (the plane's, unit) and gives it the plane's linear
  // depth; the translucent passes' depth stays glassDepth (CAP_DEPTH on every cap), their lighting hitOf's normal.
  for (const code of [spheres, cylinders]) {
    assert.match(code, new RegExp(String.raw`if \(hit\.capped\) \{\n(\s*//[^\n]*\n)*` +
      String.raw`\s*out\.color = unpack4x8unorm\(cutMark\(hit\.color\)\);\n` +
      String.raw`\s*out\.normal = vec4f\(hit\.normal, frame\.clip\.x\);\n\s*\}`));
    assert.equal(code.split("cutMark(").length, 2); // in fs alone: the translucent passes never mark
  }
  assert.ok(shader("atom_glass").includes("return select(hit.depth, CAP_DEPTH, hit.capped);"));
});

test("a cap's depth rises with its power distance, within (0, CUT_DEPTH], under the translucent caps'", () => {
  assert.ok(CUT_DEPTH > 0 && CUT_DEPTH <= CAP_DEPTH / 4);
  assert.equal(cutDepth(0), CUT_DEPTH);
  assert.equal(cutDepth(0.25), CUT_DEPTH); // the rim's rounding over 0 counts as 0
  assert.equal(cutDepth(-1), CUT_DEPTH / 2);
  let last = 0;
  for (let k = 4000; k >= 0; k--) {
    const power = -k * 0.005, depth = f(cutDepth(power));
    assert.ok(depth > 0 && depth <= f(CUT_DEPTH), `${power}`);
    assert.ok(depth > last, `${power}`); // strictly rising in f32 too, step by step of 0.005 Å² up to 20 Å² deep
    last = depth;
  }
});

test("where two spheres' caps overlap, the one kept at every pixel draws one straight boundary, their radical line", () => {
  const near = 40;
  const a: Vec = [0, 0, -40.6], ra = 1.7;
  const b: Vec = [2.3, 0.4, -40.25], rb = 1.5;
  // The radical line: where both powers are equal (|p − a|² − ra² = |p − b|² − rb², linear in p on the plane).
  const exact = (p: Vec, c: Vec, r: number) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2 - r * r;
  let both = 0;
  for (let j = -50; j <= 50; j++) {
    const y = j * 0.0293;
    let kept: string[] = [];
    for (let i = -80; i <= 160; i++) {
      const x = i * 0.0271;
      const pa = onPlane(x, y, near, 1), pb = onPlane(x, y, near, -1);
      const powA = spherePower(pa, a, ra), powB = spherePower(pb, b, rb);
      if (powA > 0 || powB > 0) continue;
      both++;
      // The depth test ("less"): A drawn first, kept on a tie.
      const which = f(cutDepth(powB)) < f(cutDepth(powA)) ? "b" : "a";
      kept.push(which);
      const p: Vec = [x, y, -near], gap = exact(p, a, ra) - exact(p, b, rb);
      if (Math.abs(gap) > 1e-3) assert.equal(which, gap > 0 ? "b" : "a", `${x} ${y}`);
    }
    kept = kept.filter((k, n) => n === 0 || k !== kept[n - 1]);
    assert.ok(kept.length <= 2, `row ${y}: ${kept.join("")}`); // one boundary at most, never by turns
  }
  assert.ok(both > 1000);
});

test("a sphere's cap and its own stick's cap: the deeper kept by one rule at every pixel", () => {
  // Licorice: the stick as wide as the sphere, along the plane from the sphere's centre. Inside the stick's cap the
  // stick's power is never above the sphere's (|p − c|² = across² + along²): the stick kept, the sphere beyond its end.
  const c: Vec = [0, 0, -30], r = 0.25, u: Vec = [1, 0, 0];
  for (let i = 0; i <= 40; i++) {
    for (let j = -10; j <= 10; j++) {
      const p: Vec = [f(i * 0.006), f(j * 0.024), -30];
      const sphere = spherePower(p, c, r), stick = stickPower(p, c, u, r);
      if (sphere > 0 || stick > 0) continue;
      assert.ok(f(cutDepth(stick)) <= f(cutDepth(sphere)), `${p}`);
    }
  }
});

test("a cut face is drawn flat in a section shade, unoccluded and without specular", () => {
  assert.ok(SECTION_SHADE > 0.5 && SECTION_SHADE < 1);
  const composite = shader("composite");
  assert.ok(composite.includes(
    "let section = mix(frame.shade.x + frame.shade.y * (wrap + fill), 1.08, frame.shade2.x) * SECTION_SHADE;"));
  assert.match(composite, /if \(cut\) \{\n\s*color = shoulder\(albedo \* section \* frame\.shade2\.z\);/);
  assert.match(composite, /if \(cut\) \{\n\s*tone = shoulder\(vec3f\(section \* frame\.shade2\.z\)\)\.x;/);
});

/** The G-buffer alpha byte a packed colour leaves (unpack4x8unorm, then the 8-bit target: the byte back exactly). */
const alphaOf = (color: number): number => color >>> 24;

test("the cut face's mark is one bit of the colour's alpha, read by one predicate only while the plane cuts", () => {
  // The shaders' rule is atom_batch.ts's.
  const common = shader("common");
  assert.ok(common.includes(`const CUT_BIT: u32 = ${CUT_BIT}u;`));
  assert.ok(common.includes("return color ^ (CUT_BIT << 24u);"));
  assert.ok(common.includes("let m = u32(round(mark * 255.0));\n  return cutting() && ((m ^ (m >> 4u)) & CUT_BIT) != 0u;"));
  // The composite alone reads the mark, through isCut; the normal is no mark: the occlusion and its smoothing read
  // the normals as they always did.
  const composite = shader("composite");
  assert.ok(composite.includes("let cut = isCut(textureLoad(gColor, px, 0).a);"));
  for (const name of ["ao", "accumulate", "composite", "spheres", "cylinders", "common", "atom_glass"]) {
    assert.doesNotMatch(shader(name), /CUT_NORMAL|unmarked\(|dot\(n, n\) > 2\.0/, name);
  }
  assert.ok(shader("accumulate").includes("* max(dot(h.xyz, g.xyz), 0.0);"));
  assert.ok(shader("ao").includes("let n = normalize(g.xyz);"));
  // Every alpha byte a pass writes into the G-buffer: an atom's while none is selected (and a mesh's), a dash's, an
  // unselected atom's (cartoon and surface too), a selected one's. None is a cut face's, with the plane or without.
  const written = [0, 16, 64, 255];
  for (const byte of written) {
    assert.equal(isCutMark(byte, true), false, `${byte}`);
    assert.equal(isCutMark(byte, false), false, `${byte}`);
  }
  // An atom's cap: its byte with the mark, a cut face only while the plane cuts, never any byte written otherwise,
  // and read as its atom's by every other test of the composite: selected (over 0.5), dimmed (over 0.125, at most
  // 0.5) or neither, never a dash.
  for (const byte of [0, 64, 255]) {
    const marked = alphaOf(cutMark(((byte << 24) | 0x336699) >>> 0));
    assert.equal(cutMark(((byte << 24) | 0x336699) >>> 0) & 0xffffff, 0x336699); // the colour untouched
    assert.ok(!written.includes(marked), `${marked}`);
    assert.equal(isCutMark(marked, true), true, `${marked}`);
    assert.equal(isCutMark(marked, false), false, `${marked}`);
    const a = byte / 255, m = marked / 255;
    assert.equal(m > 0.5, a > 0.5);
    assert.equal(m > 0.125 && m <= 0.5, a > 0.125 && a <= 0.5);
    assert.ok(Math.abs(m - 16 / 255) >= 0.5 / 255);
  }
});

test("a distant uncut licorice sphere, its normal far from unit in f32, is never read as a cut face", () => {
  // Licorice at thickness 0.75: radius 0.18 Å; the sphere 768 Å away, a little off the central ray, which spheres.wgsl's
  // hitOf meets in f32: h rounds to 0.0625, the normal comes out (−0.778, 0, 1.389), its squared length 2.534. The
  // normal's length marked a cut face before (`dot(n, n) > 2.0`): this sphere was drawn as one.
  const r = f(0.18), c: Vec = [f(0.14), 0, f(-768)], d: Vec = [0, 0, -1];
  const b = dot(d, c);
  const h = f(f(b * b) - f(dot(c, c) - f(r * r)));
  assert.equal(h, 0.0625);
  const t = f(b - f(Math.sqrt(h)));
  const hit: Vec = [f(d[0] * t), f(d[1] * t), f(d[2] * t)];
  const off = sub(hit, c);
  const normal: Vec = [f(off[0] / r), f(off[1] / r), f(off[2] / r)];
  assert.ok(Math.abs(dot(normal, normal) - 2.534) < 1e-3, `${dot(normal, normal)}`);
  assert.ok(dot(normal, normal) > 2);
  // Not capped, with or without a plane (its front lies beyond any near plane before it): fs writes its atom's colour
  // as it is, and no atom's byte, selected, unselected or with none selected, is read as a cut face.
  for (const byte of [0, 64, 255]) {
    const color = ((byte << 24) | 0x808080) >>> 0;
    for (const cutting of [false, true]) assert.equal(isCutMark(alphaOf(color), cutting), false, `${byte} ${cutting}`);
  }
});

/** 3PTB's atoms (the first model, water left out) in spacefill: positions, x, y, z, radius each, and their names. */
function trypsin(): { positions: Float32Array; atoms: Float32Array; names: string[] } {
  const vdw: Record<string, number> = { C: 1.7, N: 1.55, O: 1.52, S: 1.8 }; // src/vitrall/elements.py's
  const positions: number[] = [], atoms: number[] = [], names: string[] = [];
  const text = readFileSync(new URL("../../tests/data/pdb/3PTB.pdb", import.meta.url), "utf8");
  for (const line of text.split("\n")) {
    if (line.startsWith("ENDMDL")) break;
    if (!/^(ATOM  |HETATM)/.test(line) || line.slice(17, 20) === "HOH") continue;
    const radius = vdw[line.slice(76, 78).trim()];
    if (radius === undefined) continue;
    const p = [30, 38, 46].map((k) => Number(line.slice(k, k + 8)));
    positions.push(...p);
    atoms.push(...p, radius);
    names.push(`${line.slice(17, 20)} ${Number(line.slice(22, 26))} ${line.slice(12, 16).trim()}`);
  }
  return { positions: new Float32Array(positions), atoms: new Float32Array(atoms), names };
}

/**
 * The opaque atom drawn where a pixel's view-space ray (d, unit) first meets the scene with the front plane at
 * view z = −near, when that is a cap: the depth test's choice among the caps (spheres.wgsl's hitOf in f32: the least
 * cutDepth of the cap point's power distance, the first drawn, the lower index, on a tie), with every cap's power
 * there, least first; null where no cap is. `keep` restricts it to some atoms (one layer: the opaque ones).
 */
function drawnCap(d: Vec, centres: Vec[], radii: number[], near: number, keep: (i: number) => boolean = () => true) {
  let owner = -1, least = Infinity;
  const caps: { i: number; power: number }[] = [];
  const hit: Vec = [f(d[0] * f(-near / d[2])), f(d[1] * f(-near / d[2])), f(d[2] * f(-near / d[2]))];
  for (let i = 0; i < centres.length; i++) {
    if (!keep(i)) continue;
    const c = centres[i], r = radii[i];
    const b = d[0] * c[0] + d[1] * c[1] + d[2] * c[2];
    const h = b * b - (c[0] ** 2 + c[1] ** 2 + c[2] ** 2 - r * r);
    if (h < 0) continue;
    // A cap where the front lies before the plane and the back beyond it.
    if (!(d[2] * (b - Math.sqrt(h)) > -near) || d[2] * (b + Math.sqrt(h)) > -near) continue;
    const power = spherePower(hit, c, r), depth = f(cutDepth(power));
    caps.push({ i, power });
    if (depth < least) {
      least = depth;
      owner = i;
    }
  }
  caps.sort((p, q) => p.power - q.power);
  return owner < 0 ? null : { owner, caps };
}

/**
 * Whether the point on the plane a pixel's ray (d) meets lies within f32's rounding of some sphere's rim (its power
 * distance about 0): whether that atom has a cap there is then f32's call, the GPU's and picking's apart.
 */
function nearRim(d: Vec, centres: Vec[], radii: number[], near: number): boolean {
  const hit: Vec = [f(d[0] * f(-near / d[2])), f(d[1] * f(-near / d[2])), f(d[2] * f(-near / d[2]))];
  return centres.some((c, i) => Math.abs(spherePower(hit, c, radii[i])) < 1e-3);
}

/**
 * 3PTB in spacefill, `view -9.182 9.279 17.028 0 0 0 1 40`, then `clip 0`: the plane through the target. Its atoms in
 * view space as the GPU has them, a pixel's view-space ray on a 200 × 200 canvas, and what pickAtom picks there.
 */
function trypsinCut() {
  const { positions, atoms, names } = trypsin();
  const camera = new Camera();
  camera.target = [-9.182, 9.279, 17.028];
  camera.rotation = [0, 0, 0, 1];
  camera.distance = 40;
  camera.extent = 30;
  camera.setFront(0);
  const near = camera.clip()[0], forward = viewDirection(camera);
  assert.equal(near, 40);
  // View space as the GPU has it (f32): the rotation is the identity, the eye 40 Å before the target.
  const centres: Vec[] = [], radii: number[] = [];
  for (let i = 0; i < names.length; i++) {
    centres.push([f(positions[i * 3] - f(camera.target[0])), f(positions[i * 3 + 1] - f(camera.target[1])),
      f(f(positions[i * 3 + 2] - f(camera.target[2])) - 40)]);
    radii.push(atoms[i * 4 + 3]);
  }
  const width = 200, height = 200, tan = Math.tan(camera.fovY / 2);
  const viewRay = (x: number, y: number): Vec => {
    const v = [(2 * x / width - 1) * tan, (1 - 2 * y / height) * tan, -1], l = Math.hypot(v[0], v[1], v[2]);
    return [f(v[0] / l), f(v[1] / l), f(v[2] / l)];
  };
  const picked = (x: number, y: number, opacities: Float32Array | null = null) =>
    pickAtom(pickRay(camera, x, y, width, height, 1), positions, atoms, near, forward, true, opacities);
  return { names, near, centres, radii, width, height, viewRay, picked };
}

test("a click on overlapping cut faces picks the atom drawn there: the least power distance, as the depth test", () => {
  const { names, near, centres, radii, width, height, viewRay, picked } = trypsinCut();
  // The canvas centre: VAL 17 N's cap is drawn (the point is its centre), over ILE 16 C's, which comes first in the
  // file: the lower index, which every cap's equal entry used to pick.
  const centre = drawnCap(viewRay(100, 100), centres, radii, near);
  assert.ok(centre);
  assert.equal(names[centre.owner], "VAL 17 N");
  const ile = names.indexOf("ILE 16 C");
  assert.ok(ile >= 0 && ile < centre.owner && centre.caps.some((cap) => cap.i === ile));
  assert.equal(picked(100, 100), centre.owner);
  // Across the canvas, wherever caps overlap and the deepest is clear of the next by more than f32's rounding, the
  // atom picked is the atom drawn.
  let overlapping = 0, notLowest = 0;
  for (let y = 1; y < height; y += 4) {
    for (let x = 1; x < width; x += 4) {
      const drawn = drawnCap(viewRay(x, y), centres, radii, near);
      if (!drawn || drawn.caps.length < 2 || drawn.caps[1].power - drawn.caps[0].power < 1e-3) continue;
      overlapping++;
      if (drawn.owner !== Math.min(...drawn.caps.map((cap) => cap.i))) notLowest++;
      assert.equal(picked(x, y), drawn.owner, `(${x}, ${y}): ${names[drawn.owner]} drawn`);
    }
  }
  assert.ok(overlapping > 300, `${overlapping}`);
  assert.ok(notLowest > 50, `${notLowest}`);
  // Opacities all 1, or not one per atom, are no translucent atom: the same picks.
  const ones = new Float32Array(names.length).fill(1), short = new Float32Array(3).fill(0.4);
  assert.equal(picked(100, 100, ones), centre.owner);
  assert.equal(picked(100, 100, short), centre.owner);
});

test("overlapping opaque and translucent cut faces: the opaque cap drawn in front is picked, as the layers draw", () => {
  // `opacity 40, resi 17, atoms`: VAL 17 translucent, the rest opaque.
  const { names, near, centres, radii, width, height, viewRay, picked } = trypsinCut();
  const opacities = new Float32Array(names.length).fill(1);
  for (let i = 0; i < names.length; i++) if (names[i].split(" ")[1] === "17") opacities[i] = 0.4;
  const opaque = (i: number) => opacities[i] === 1, glass = (i: number) => opacities[i] < 1;
  // The canvas centre: VAL 17 N lies deeper, but translucent, its cap at CAP_DEPTH behind ILE 16 C's (at most
  // CUT_DEPTH): ILE 16 C is drawn there, and picked.
  const ile = names.indexOf("ILE 16 C"), val = names.indexOf("VAL 17 N");
  const all = drawnCap(viewRay(100, 100), centres, radii, near);
  assert.ok(all && all.owner === val);
  const front = drawnCap(viewRay(100, 100), centres, radii, near, opaque);
  assert.ok(front && front.owner === ile);
  assert.equal(picked(100, 100, opacities), ile);
  // Across the canvas: where opaque caps hold the point, the opaque one drawn (clear of the next by more than f32's
  // rounding), whatever translucent caps lie deeper; where only translucent ones do, the first drawn, the lowest index.
  let behind = 0, glassOnly = 0;
  for (let y = 1; y < height; y += 2) {
    for (let x = 1; x < width; x += 2) {
      const d = viewRay(x, y);
      if (nearRim(d, centres, radii, near)) continue;
      const drawn = drawnCap(d, centres, radii, near, opaque);
      if (drawn) {
        if (drawn.caps.length > 1 && drawn.caps[1].power - drawn.caps[0].power < 1e-3) continue;
        const under = drawnCap(d, centres, radii, near, glass);
        if (under && under.caps[0].power < drawn.caps[0].power) behind++;
        assert.equal(picked(x, y, opacities), drawn.owner, `(${x}, ${y}): ${names[drawn.owner]} drawn`);
        continue;
      }
      const under = drawnCap(d, centres, radii, near, glass);
      if (!under) continue;
      glassOnly++;
      const first = Math.min(...under.caps.map((cap) => cap.i));
      assert.equal(picked(x, y, opacities), first, `(${x}, ${y}): ${names[first]} drawn`);
    }
  }
  assert.ok(behind > 20, `${behind}`); // a translucent cap deeper than the opaque one drawn: never picked
  assert.ok(glassOnly > 20, `${glassOnly}`);
});

test("overlapping translucent cut faces only: the first drawn is picked, the lowest index, as the translucent passes", () => {
  // `opacity 40, all, atoms`: every cap at CAP_DEPTH, the first drawn kept.
  const { names, near, centres, radii, width, height, viewRay, picked } = trypsinCut();
  const opacities = new Float32Array(names.length).fill(0.4);
  // The canvas centre: VAL 17 N lies deepest, ILE 16 C is drawn first (the lower index), and picked.
  const centre = drawnCap(viewRay(100, 100), centres, radii, near);
  assert.ok(centre && names[centre.owner] === "VAL 17 N");
  const first = Math.min(...centre.caps.map((cap) => cap.i));
  assert.equal(names[first], "ILE 16 C");
  assert.equal(picked(100, 100, opacities), first);
  let overlapping = 0, notDeepest = 0;
  for (let y = 1; y < height; y += 4) {
    for (let x = 1; x < width; x += 4) {
      const d = viewRay(x, y), drawn = drawnCap(d, centres, radii, near);
      if (!drawn || nearRim(d, centres, radii, near)) continue;
      const lowest = Math.min(...drawn.caps.map((cap) => cap.i));
      if (drawn.caps.length > 1) overlapping++;
      if (lowest !== drawn.owner) notDeepest++;
      assert.equal(picked(x, y, opacities), lowest, `(${x}, ${y}): ${names[lowest]} drawn`);
    }
  }
  assert.ok(overlapping > 300, `${overlapping}`);
  assert.ok(notDeepest > 50, `${notDeepest}`);
});

test("pickAtom on cut faces: the least power distance at the plane's point, equal powers keeping the lower index", () => {
  const ray = { origin: [0, 0, 10] as Vec, direction: [0, 0, -1] as Vec };
  const forward: Vec = [0, 0, -1];
  // The plane at z 0 (near 10): atom 0 (r 1.5, centre 0.5 Å beyond: power −2) and atom 1 (r 2, centre 1 Å before:
  // power −3) both hold the point; atom 1 lies deeper. A third, uncut (entered at z −1), lies behind both.
  const positions = new Float32Array([0, 0, -0.5, 0, 0, 1, 0, 0, -2]);
  const atoms = new Float32Array([0, 0, -0.5, 1.5, 0, 0, 1, 2, 0, 0, -2, 1]);
  assert.equal(pickAtom(ray, positions, atoms, 10, forward, true), 1);
  // Swapped, the deeper still wins; without the plane, the sphere entered first (atom 1, at z 3).
  const swapped = new Float32Array([0, 0, 1, 2, 0, 0, -0.5, 1.5, 0, 0, -2, 1]);
  assert.equal(pickAtom(ray, new Float32Array([0, 0, 1, 0, 0, -0.5, 0, 0, -2]), swapped, 10, forward, true), 0);
  assert.equal(pickAtom(ray, positions, atoms, 0.1, forward, false), 1);
  // With opacities: an opaque cap before a translucent one, however deep; translucent ones only, the lower index
  // (the uncut atom behind, opaque or not, never: the caps are entered first).
  const pickWith = (o: number[]) => pickAtom(ray, positions, atoms, 10, forward, true, new Float32Array(o));
  assert.equal(pickWith([1, 0.4, 1]), 0);
  assert.equal(pickWith([0.4, 1, 0.4]), 1);
  assert.equal(pickWith([1, 1, 1]), 1);
  assert.equal(pickWith([0.4, 0.4, 1]), 0);
  assert.equal(pickWith([0.4, 0.4, 0.4]), 0);
  assert.equal(pickAtom(ray, positions, atoms, 10, forward, true, new Float32Array([1, 0.4])), 1); // not one per atom
  // Equal powers (two spheres, one centre): the lower index.
  const same = new Float32Array([0, 0, 0.5, 1, 0, 0, 0.5, 1]);
  assert.equal(pickAtom(ray, new Float32Array([0, 0, 0.5, 0, 0, 0.5]), same, 10, forward, true), 0);
});
