// The translucent atoms (gpu/atom_glass.ts), on a recording stub of the GPU: while every atom drawn is opaque, the
// frame is the one it was (no pipeline of theirs made or used, no pass, no target); a translucent atom moves to the
// translucent pass, its depth-only pass first, the opaque ones staying in the G-buffer; so does a metal's bond, a rod of
// glass, whatever its atoms; and the one-layer rule.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { LOOKS } from "../src/core/figure.ts";

// The renderer imports its shaders' text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});
const { Renderer } = await import("../src/gpu/renderer.ts");
const { ATOM_GLASS_WGSL, atomLayers, CAP_DEPTH, fragmentId, glassDepth, nearestId, NO_FRAGMENT, onLayer, RIM_POWER,
  rimOpacity, ROD_END, ROD_OPACITY, ROD_RADIUS, ROD_RIM_POWER, ROD_SHADE, rodsDrawn, selectedGlass } =
  await import("../src/gpu/atom_glass.ts");
const { CUT_DEPTH, cutDepth } = await import("../src/gpu/atom_batch.ts");

const shader = (name: string): string =>
  readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");

/** Anything a GPU object is asked for: callable, each property another such (never a promise). */
function inert(): unknown {
  return new Proxy(() => inert(), { get: (_target, key) => (key === "then" ? undefined : inert()) });
}

/** For the test's length: the GPU's flag constants, as numbers. */
function gpuConstants(t: TestContext): void {
  const names = ["GPUBufferUsage", "GPUShaderStage", "GPUTextureUsage", "GPUColorWrite", "GPUMapMode"];
  for (const name of names) {
    Object.defineProperty(globalThis, name, { value: new Proxy({}, { get: () => 1 }), configurable: true });
  }
  t.after(() => { for (const name of names) Reflect.deleteProperty(globalThis, name); });
}

/** A pass begun: its descriptor, and the pipelines it drew with ('spheres vsGlass fsDepth', …). */
interface Pass {
  descriptor: GPURenderPassDescriptor;
  pipelines: string[];
}

/**
 * A device that records the pipelines made (their shape, vertex and fragment entry points), the passes begun and the
 * pipelines each drew with, the textures made and destroyed (their formats) and the data written to buffers.
 */
function recording() {
  const made: string[] = [], passes: Pass[] = [], textures: string[] = [], destroyed: string[] = [];
  const written: ArrayBufferView[] = [];
  const shape = (code: string) => code.includes("fn bondVertex") ? "cylinders"
    : code.includes("fn sphereVertex") ? "spheres" : "other";
  const encoder = new Proxy({}, { get: (_target, key) => key === "beginRenderPass"
    ? (descriptor: GPURenderPassDescriptor) => {
      const pass: Pass = { descriptor, pipelines: [] };
      passes.push(pass);
      return new Proxy({}, { get: (_t, name) => name === "setPipeline"
        ? (p: { label: string }) => { pass.pipelines.push(p.label); }
        : name === "then" ? undefined : inert() });
    }
    : key === "then" ? undefined : inert() });
  const device = new Proxy({}, { get: (_target, key) => {
    if (key === "createCommandEncoder") return () => encoder;
    if (key === "createShaderModule") return (d: GPUShaderModuleDescriptor) => ({ code: d.code });
    if (key === "createRenderPipeline") {
      return (d: GPURenderPipelineDescriptor) => {
        const label = `${shape((d.vertex.module as unknown as { code: string }).code)} ${d.vertex.entryPoint} ` +
          `${d.fragment?.entryPoint}`;
        made.push(label);
        return { label };
      };
    }
    if (key === "createBuffer") {
      return (d: GPUBufferDescriptor) => new Proxy({ size: d.size }, { get: (b, name) => name === "size" ? b.size
        : name === "then" ? undefined : inert() });
    }
    if (key === "queue") {
      return new Proxy({}, { get: (_t, name) => name === "writeBuffer"
        ? (_b: GPUBuffer, _o: number, data: ArrayBufferView) => { written.push(data); }
        : name === "then" ? undefined : inert() });
    }
    if (key === "createTexture") {
      return (descriptor: GPUTextureDescriptor) => {
        const format = String(descriptor.format);
        textures.push(format);
        return new Proxy({}, { get: (_target, name) => name === "destroy"
          ? () => { destroyed.push(format); }
          : name === "then" ? undefined : inert() });
      };
    }
    return key === "then" ? undefined : inert();
  } });
  return { device: device as GPUDevice, made, passes, textures, destroyed, written };
}

/** Draw one frame under Studio; the passes it began, and the textures it made. */
function frame(renderer: InstanceType<typeof Renderer>, gpu: ReturnType<typeof recording>,
  t: ReturnType<InstanceType<typeof Renderer>["targets"]>) {
  const passes = gpu.passes.length, textures = gpu.textures.length;
  renderer.render(t, new Camera(), LOOKS.studio, inert() as GPUTextureView);
  return { passes: gpu.passes.slice(passes), textures: gpu.textures.slice(textures) };
}

/** Whether a pipeline is one of the translucent atoms' (their opaque ones' too). */
const atomGlass = (label: string) => / vs(Solid|Glass) /.test(label);

// Three atoms: 0 and 1 bonded with sticks, 2 hidden.
const ATOMS = Float32Array.from([0, 0, 0, 0.24, 1.4, 0, 0, 0.24, 0, 0, 5, 0]);
const COLORS = Uint32Array.from([0xff808080, 0xff0000ff, 0xff00ff00]);
const BONDS = Uint32Array.from([0, 1]);
const STICKS = Float32Array.from([0.24, 0.24, 0]);

test("the partial bonds' dashes are uploaded after the bonds; without any, the bonds as they are", (t) => {
  gpuConstants(t);
  const gpu = recording(), renderer = new Renderer(gpu.device);
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS);
  assert.ok(gpu.written.includes(BONDS));
  const before = gpu.written.length;
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS, null, Uint32Array.of(1, 2));
  const written = gpu.written.slice(before).filter((data) => data instanceof Uint32Array && data.length === 2 + 28);
  assert.deepEqual(written.map((data) => Array.from((data as Uint32Array).subarray(0, 4))), [[0, 1, 0x10000001, 2]]);
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS, null, null, BONDS); // put by hand: marked
  assert.ok(gpu.written.some((data) => data instanceof Uint32Array && data.length === 2 && data[1] === 0x80000001));
});

test("while every atom drawn is opaque, no translucent atom pipeline is made or used, no pass, no target", (t) => {
  gpuConstants(t);
  const gpu = recording();
  const renderer = new Renderer(gpu.device);
  const targets = renderer.targets(64, 48, "rgba8unorm");
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS);
  const opaque = frame(renderer, gpu, targets);
  assert.deepEqual(opaque.passes[0].pipelines, ["spheres vs fs", "cylinders vs fs"]);
  // At 100% (the rule's opacities all 1), or translucent where hidden only: the same frame.
  for (const opacities of [[1, 1, 1], [1, 1, 0.4]]) {
    renderer.updateAtoms(ATOMS, COLORS, STICKS, Float32Array.from(opacities));
    const same = frame(renderer, gpu, targets);
    assert.equal(same.passes.length, opaque.passes.length, `${opacities}`);
    assert.deepEqual(same.passes.map((p) => p.pipelines), opaque.passes.map((p) => p.pipelines));
    assert.deepEqual(same.textures, []);
  }
  assert.equal(gpu.made.filter(atomGlass).length, 0);
  assert.equal(gpu.written.filter((d) => d instanceof Float32Array && d.length === 3 && d[0] === 1).length, 0);
  renderer.destroyTargets(targets);
});

test("a translucent atom: the opaque ones in the G-buffer, it after a depth pass of its own, blended", (t) => {
  gpuConstants(t);
  const gpu = recording();
  const renderer = new Renderer(gpu.device);
  const targets = renderer.targets(64, 48, "rgba8unorm");
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS);
  const opaque = frame(renderer, gpu, targets);
  // Atom 1 at 40%: its opacities reach the GPU, one per atom (the bond's halves read their own atom's).
  const opacities = Float32Array.from([1, 0.4, 1]);
  renderer.updateAtoms(ATOMS, COLORS, STICKS, opacities);
  assert.ok(gpu.written.includes(opacities));
  const glass = frame(renderer, gpu, targets);
  // Three passes more: the depth pass (the ids' target, cleared to none, and a depth of its own), the blended pass,
  // the resolve.
  assert.equal(glass.passes.length, opaque.passes.length + 3);
  assert.deepEqual(glass.textures.sort(), ["depth32float", "r16float", "r32uint", "rgba16float"]);
  assert.deepEqual(glass.passes[0].pipelines, ["spheres vsSolid fs", "cylinders vsSolid fs"]);
  const depth = glass.passes.find((p) => p.pipelines.some((name) => name.endsWith(" fsDepth")));
  assert.ok(depth);
  assert.deepEqual(depth.pipelines, ["spheres vsGlass fsDepth", "cylinders vsGlass fsDepth"]);
  const ids = Array.from(depth.descriptor.colorAttachments);
  assert.equal(ids.length, 1);
  assert.deepEqual(ids[0]?.clearValue, [NO_FRAGMENT, 0, 0, 0]);
  assert.equal(ids[0]?.loadOp, "clear");
  assert.ok(depth.descriptor.depthStencilAttachment);
  const blended = glass.passes[glass.passes.indexOf(depth) + 1];
  assert.equal((blended.descriptor.depthStencilAttachment as GPURenderPassDepthStencilAttachment).depthReadOnly, true);
  assert.deepEqual(blended.pipelines, ["spheres vsGlass fsGlass", "cylinders vsGlass fsGlass"]);
  // Every atom translucent: none in the G-buffer.
  renderer.updateAtoms(ATOMS, COLORS, STICKS, Float32Array.from([0.4, 0.4, 1]));
  const all = frame(renderer, gpu, targets);
  assert.deepEqual(all.passes[0].pipelines, []);
  assert.deepEqual(all.textures, []);
  // Opaque again (no rule): the frame as it was, its targets released by it.
  renderer.updateAtoms(ATOMS, COLORS, STICKS, null);
  const back = frame(renderer, gpu, targets);
  assert.deepEqual(back.passes.map((p) => p.pipelines), opaque.passes.map((p) => p.pipelines));
  assert.deepEqual(gpu.destroyed.sort(), ["depth32float", "r16float", "r32uint", "rgba16float"]);
  assert.equal(targets.glass, null);
  renderer.destroyTargets(targets);
});

test("a rod of glass among opaque atoms: they stay in the G-buffer, it alone is of the translucent layer", (t) => {
  gpuConstants(t);
  const gpu = recording(), renderer = new Renderer(gpu.device), targets = renderer.targets(64, 48, "rgba8unorm");
  const names = ({ passes }: { passes: Pass[] }) => passes.map((p) => p.pipelines);
  const hidden = ATOMS.slice(), spacefill = new Float32Array(3), rod = Uint8Array.of(1);
  hidden[1 * 4 + 3] = 0;
  // What is drawn of these atoms and sticks without a rod.
  const [opaque, ...without] = [[ATOMS, STICKS], [hidden, STICKS], [ATOMS, spacefill]].map(([atoms, sticks]) => {
    renderer.setAtoms(atoms, COLORS, BONDS, sticks);
    return { atoms, sticks, ...frame(renderer, gpu, targets) };
  });
  const made = gpu.made.length;
  /** The frame is that one, nothing of the translucent atoms' used, their targets released if there were any. */
  const drawnAs = (before: { passes: Pass[] }) => {
    const now = frame(renderer, gpu, targets);
    assert.deepEqual([names(now), now.textures, targets.glass], [names(before), [], null]);
  };
  // Hidden, or without sticks (spacefill), from its upload: nothing is made.
  for (const before of without) {
    renderer.setAtoms(before.atoms, COLORS, BONDS, before.sticks, null, null, null, rod);
    drawnAs(before);
  }
  assert.equal(gpu.made.length, made);
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS, null, null, null, rod);
  const last = (is: (data: ArrayBufferView) => boolean) => gpu.written.filter(is).at(-1) as Uint32Array | Float32Array;
  assert.deepEqual([...last((d) => d instanceof Uint32Array && d.length === 2)], [0xf0000000, 1]);
  assert.deepEqual([...last((d) => d instanceof Float32Array && d.length === 3)], [1, 1, 1]); // its atoms' opacities
  const glass = frame(renderer, gpu, targets);
  assert.deepEqual(glass.passes[0].pipelines, ["spheres vsSolid fs", "cylinders vsSolid fs"]);
  assert.equal(glass.passes.length, opaque.passes.length + 3); // the ids', the blended one, the resolve
  assert.deepEqual(names(glass).filter((p) => p.some((name) => name.includes(" vsGlass "))),
    [["cylinders vsGlass fsDepth"], ["cylinders vsGlass fsGlass"]]);
  assert.deepEqual(glass.textures.sort(), ["depth32float", "r16float", "r32uint", "rgba16float"]);
  // A new style that hides it or takes its stick, then back.
  for (const before of without) {
    renderer.updateAtoms(before.atoms, COLORS, before.sticks);
    drawnAs(before);
    renderer.updateAtoms(ATOMS, COLORS, STICKS);
    assert.deepEqual(names(frame(renderer, gpu, targets)), names(glass));
  }
  // With a translucent atom, one layer of both: the spheres too.
  renderer.updateAtoms(ATOMS, COLORS, STICKS, Float32Array.of(1, 0.4, 1));
  assert.deepEqual(names(frame(renderer, gpu, targets)).filter((p) => p.some((name) => name.endsWith(" fsDepth"))),
    [["spheres vsGlass fsDepth", "cylinders vsGlass fsDepth"]]);
  // Other bonds, none a rod: as before.
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS);
  drawnAs(opaque);
  renderer.destroyTargets(targets);
});

test("the selection light goes around a selected atom's half of a rod, the atom opaque", (t) => {
  gpuConstants(t);
  const gpu = recording(), renderer = new Renderer(gpu.device), targets = renderer.targets(64, 48, "rgba8unorm");
  renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS, null, null, null, Uint8Array.of(1));
  const marked = (mask: number[]) => {
    const from = gpu.passes.length;
    renderer.setSelected(Uint8Array.from(mask));
    renderer.render(targets, new Camera(), LOOKS.studio, inert() as GPUTextureView, true);
    return gpu.passes.slice(from).map((p) => p.pipelines).filter((p) => p.some((name) => name.endsWith(" fsMark")));
  };
  assert.deepEqual(marked([0, 1, 0]), [["cylinders vsMark fsMark"]]);
  assert.deepEqual(marked([0, 0, 1]), []); // an atom without a rod
  renderer.destroyTargets(targets);
});

test("the rods drawn: those marked whose two atoms are drawn with sticks", () => {
  const bonds = Uint32Array.of(0, 1, 1, 2, 0, 3), atoms = new Float32Array(16).fill(1), sticks = [0.2, 0.2, 0.2, 0.2];
  const glass = Uint8Array.of(1, 0, 1);
  assert.deepEqual(rodsDrawn(bonds, null, atoms, sticks), []);
  assert.deepEqual(rodsDrawn(bonds, glass, atoms, sticks), [0, 1, 0, 3]);
  assert.deepEqual(rodsDrawn(bonds, glass, atoms, [0.2, 0, 0.2, 0.2]), [0, 3]);
  atoms[3 * 4 + 3] = 0;
  assert.deepEqual(rodsDrawn(bonds, glass, atoms, sticks), [0, 1]);
  // Selected at either end, whatever the opacities; one mark an atom.
  assert.equal(selectedGlass(atoms, null, Uint8Array.of(0, 1, 0, 0), [0, 1]), true);
  assert.equal(selectedGlass(atoms, null, Uint8Array.of(0, 0, 1, 1), [0, 1]), false);
  assert.equal(selectedGlass(atoms, null, Uint8Array.of(0, 1), [0, 1]), false);
});

test("a rod in the shaders: the same numbers, never solid, whole, its colour from one atom's to the other's", () => {
  const cylinders = shader("cylinders"), glass = shader("atom_glass");
  assert.deepEqual([ROD_RADIUS, ROD_OPACITY, ROD_END, ROD_RIM_POWER, ROD_SHADE], [0.6, 0.45, 0.25, 1.2, 0.45]);
  for (const [name, value] of Object.entries({ ROD_RADIUS, ROD_OPACITY, ROD_END })) {
    assert.ok(cylinders.includes(`const ${name}: f32 = ${value};`), name);
  }
  for (const [name, value] of Object.entries({ ROD_RIM_POWER, ROD_SHADE })) {
    assert.ok(ATOM_GLASS_WGSL.includes(`const ${name}: f32 = ${value};`), name);
  }
  assert.ok(cylinders.includes("* select(1.0, ROD_RADIUS, dash == ROD);"));
  // Under 1 whatever its atoms' are: vsSolid leaves both its halves out, vsGlass keeps both.
  assert.ok(ROD_OPACITY < 1);
  assert.ok(cylinders.includes(
    "return select(own, vec2f(ROD_OPACITY * min(own.x, own.y)), (bonds[i].x >> DASH_BITS) == ROD);"));
  assert.ok(cylinders.includes("smoothstep(ROD_END, 1.0 - ROD_END, along / in.axis.w)"));
  assert.equal(cylinders.match(/out\.color = colorAt\(in, (along|s)\);/g)?.length, 2); // its cap's and its side's
  assert.ok(cylinders.includes("out.rod = in.number == ROD;"));
  assert.ok(glass.includes("select(1.0, 1.0 - ROD_SHADE * rim(facing, ROD_RIM_POWER), hit.rod)"));
  // Its rim: its own opacity where it faces the viewer, 1 at the silhouette, and thinner than an atom's.
  assert.deepEqual([1, 0].map((facing) => rimOpacity(ROD_OPACITY, facing, ROD_RIM_POWER)), [ROD_OPACITY, 1]);
  assert.ok(rimOpacity(ROD_OPACITY, 0.5, ROD_RIM_POWER) < rimOpacity(ROD_OPACITY, 0.5, RIM_POWER));
});

test("the layers drawn: opaque and translucent among the atoms drawn, by their opacities", () => {
  assert.deepEqual(atomLayers(ATOMS, null), { opaque: true, translucent: false });
  assert.deepEqual(atomLayers(ATOMS, Float32Array.from([1, 1, 1])), { opaque: true, translucent: false });
  assert.deepEqual(atomLayers(ATOMS, Float32Array.from([1, 1, 0.4])), { opaque: true, translucent: false });
  assert.deepEqual(atomLayers(ATOMS, Float32Array.from([1, 0.4, 1])), { opaque: true, translucent: true });
  assert.deepEqual(atomLayers(ATOMS, Float32Array.from([0.4, 0.99, 1])), { opaque: false, translucent: true });
  // Not one per atom: all opaque.
  assert.deepEqual(atomLayers(ATOMS, Float32Array.from([0.4, 0.4])), { opaque: true, translucent: false });
  assert.deepEqual(atomLayers(new Float32Array(0), null), { opaque: false, translucent: false });
});

test("a selected translucent atom: some atom drawn both selected and under 1, one per atom", () => {
  const on = Uint8Array.from([0, 1, 0]), hidden = Uint8Array.from([0, 0, 1]);
  assert.equal(selectedGlass(ATOMS, Float32Array.from([1, 0.4, 1]), on), true);
  assert.equal(selectedGlass(ATOMS, Float32Array.from([0.4, 1, 1]), on), false, "the translucent one not selected");
  assert.equal(selectedGlass(ATOMS, Float32Array.from([1, 1, 0.4]), hidden), false, "selected and translucent, hidden");
  assert.equal(selectedGlass(ATOMS, null, on), false);
  assert.equal(selectedGlass(ATOMS, Float32Array.from([1, 0.4, 1]), null), false);
  assert.equal(selectedGlass(ATOMS, Float32Array.from([1, 0.4]), on), false, "not one opacity per atom");
  assert.equal(selectedGlass(ATOMS, Float32Array.from([1, 0.4, 1]), Uint8Array.from([0, 1])), false);
});

test("the selection light goes around a selected translucent atom: its coverage, read by the rows, in the view only",
  (t) => {
    gpuConstants(t);
    const gpu = recording();
    const renderer = new Renderer(gpu.device);
    const targets = renderer.targets(64, 48, "rgba8unorm");
    renderer.setAtoms(ATOMS, COLORS, BONDS, STICKS);
    renderer.setSelected(Uint8Array.from([0, 1, 0]));
    const lit = (marks: boolean) => {
      const passes = gpu.passes.length, textures = gpu.textures.length;
      renderer.render(targets, new Camera(), LOOKS.studio, inert() as GPUTextureView, marks);
      return { passes: gpu.passes.slice(passes), textures: gpu.textures.slice(textures) };
    };
    const rowsOf = (passes: Pass[]) => passes.flatMap((p) => p.pipelines).filter((n) => / rows/.test(n));
    const markOf = (passes: Pass[]) => passes.filter((p) => p.pipelines.some((n) => n.endsWith(" fsMark")));
    // Opaque, selected: the rows read the colours' bits alone, as before; no coverage.
    const opaque = lit(true);
    assert.deepEqual(rowsOf(opaque.passes), ["other fullscreen rows"]);
    assert.equal(markOf(opaque.passes).length, 0);
    assert.ok(!opaque.textures.includes("r8unorm"));
    // The selected atom at 40%: its coverage (spheres and its sticks' halves), depth-tested read only against the
    // opaque depth, then the rows reading it.
    renderer.updateAtoms(ATOMS, COLORS, STICKS, Float32Array.from([1, 0.4, 1]));
    const glass = lit(true);
    const [mark] = markOf(glass.passes);
    assert.ok(mark);
    assert.deepEqual(mark.pipelines, ["spheres vsMark fsMark", "cylinders vsMark fsMark"]);
    assert.equal((mark.descriptor.depthStencilAttachment as GPURenderPassDepthStencilAttachment).depthReadOnly, true);
    assert.deepEqual(Array.from(mark.descriptor.colorAttachments)[0]?.clearValue, [0, 0, 0, 0]);
    assert.deepEqual(rowsOf(glass.passes), ["other fullscreen rowsMarked"]);
    assert.ok(glass.passes.indexOf(mark) < glass.passes.findIndex((p) => rowsOf([p]).length > 0));
    assert.ok(glass.textures.includes("r8unorm"));
    // A figure (no light): no coverage, no rows.
    const figure = lit(false);
    assert.equal(markOf(figure.passes).length, 0);
    assert.deepEqual(rowsOf(figure.passes), []);
    // The translucent atom not selected (another, opaque, is): the rows as before, the coverage released.
    renderer.setSelected(Uint8Array.from([1, 0, 0]));
    const other = lit(true);
    assert.equal(markOf(other.passes).length, 0);
    assert.deepEqual(rowsOf(other.passes), ["other fullscreen rows"]);
    assert.ok(gpu.destroyed.includes("r8unorm"));
    renderer.destroyTargets(targets);
  });

test("the coverage draws the selected translucent atoms and halves only, at the depth the other passes give them",
  () => {
    const spheres = shader("spheres"), cylinders = shader("cylinders"), glass = shader("atom_glass");
    assert.ok(spheres.includes("if (opacities[i] >= 1.0 || (colors[i] >> 24u) < 128u) {"));
    assert.ok(cylinders.includes("let a = own.x < 1.0 && (colors[pair.x] >> 24u) >= 128u;"));
    assert.ok(cylinders.includes("return halves(bondVertex(v, i), a, b);"));
    assert.match(glass, /fn fsMark\(in: VOut\) -> AtomMarkOut \{\n\s*var out: AtomMarkOut;\n\s*out\.depth = glassDepth/);
    // The composite's rows: a translucent selected pixel counts as selected; the light skips every pixel at distance 0.
    const composite = shader("composite");
    assert.ok(composite.includes("textureLoad(gMarked, p, 0).r > 0.5"));
    assert.ok(composite.includes("if (frame.markColor.w > 0.0 && rowAt(px, size) > 0.0) {"));
  });

/**
 * The revealage a pixel is left with, its translucent atom fragments (id, depth, opacity) drawn in this order: the
 * depth pass's id (nearestId), then the blended pass multiplying (1 − opacity) for each fragment kept (onLayer).
 */
function revealage(fragments: { id: number; depth: number; opacity: number }[]): number {
  const nearest = nearestId(fragments);
  let reveal = 1;
  for (const f of fragments) if (onLayer(f.id, nearest)) reveal *= 1 - f.opacity;
  return reveal;
}

test("one layer: only the nearest translucent atom fragment at a pixel is blended, as the shader keeps it", () => {
  // The shader's test is onLayer's, on the id the depth pass wrote.
  const glass = shader("atom_glass");
  assert.ok(glass.includes("fn kept(id: u32, nearest: u32) -> bool {\n  return id == nearest;"));
  assert.ok(glass.includes("if (!kept(id, textureLoad(nearestIds, vec2i(in.position.xy), 0).r)) {\n    discard;"));
  assert.ok(glass.includes("out.id = id;"));
  // The ids, as the vertex shaders give them: distinct, never none.
  assert.ok(shader("spheres").includes("i * 2u + 1u);"));
  assert.ok(shader("cylinders").includes("i * 2u + 2u);"));
  const seen = new Set<number>();
  for (let i = 0; i < 100; i++) {
    for (const s of ["spheres", "cylinders"] as const) seen.add(fragmentId(s, i));
  }
  assert.equal(seen.size, 200);
  assert.ok(!seen.has(NO_FRAGMENT));
  const sphere = fragmentId("spheres", 0), stick = fragmentId("cylinders", 0), neighbour = fragmentId("spheres", 1);
  // A licorice joint (0.24 Å, at 50 Å): the stick at 49.76 Å, the sphere 0.002 Å behind it. The stick alone kept, in
  // whichever order drawn: 40% stays 40%.
  const joint = [{ id: sphere, depth: 0.9952376, opacity: 0.4 }, { id: stick, depth: 0.9952, opacity: 0.4 }];
  assert.equal(nearestId(joint), stick);
  assert.ok(Math.abs(revealage(joint) - 0.6) < 1e-12);
  assert.ok(Math.abs(revealage(joint.slice().reverse()) - 0.6) < 1e-12);
  // Caps cut by the front plane through a joint: at exactly the same depth, the first drawn alone kept.
  const caps = [{ id: sphere, depth: 0, opacity: 0.4 }, { id: stick, depth: 0, opacity: 0.4 },
    { id: neighbour, depth: 0, opacity: 0.4 }];
  assert.equal(nearestId(caps), sphere);
  assert.ok(Math.abs(revealage(caps) - 0.6) < 1e-12);
  // A neighbour behind, however close, left out; one fragment alone kept; no fragment, nothing.
  assert.equal(onLayer(neighbour, nearestId([{ id: sphere, depth: 0.5 }, { id: neighbour, depth: 0.5000001 }])),
    false);
  assert.ok(Math.abs(revealage([{ id: neighbour, depth: 0.7, opacity: 0.4 }]) - 0.6) < 1e-12);
  assert.equal(nearestId([]), NO_FRAGMENT);
  // Beyond the cleared depth (1): never written.
  assert.equal(nearestId([{ id: sphere, depth: 1 }]), NO_FRAGMENT);
});

test("the opaque draws read no opacity; the variants read each atom's, a bond's half its own atom's", () => {
  for (const name of ["spheres", "cylinders"]) {
    const text = shader(name);
    // `vs` and `fs` read no opacity: the opaque draw is as it was.
    const vs = /fn vs\([^)]*\)[^{]*\{([^}]*)\}/.exec(text)?.[1] ?? "";
    assert.doesNotMatch(vs, /opacities/, name);
    assert.match(text, /@fragment\nfn fs\(in: VOut\) -> GOut \{\n\s*let hit = hitOf\(in\);/, name);
  }
  const cylinders = shader("cylinders");
  assert.ok(cylinders.includes("let own = vec2f(opacities[pair.x], opacities[pair.y]);"));
  assert.equal(cylinders.match(/let own = opacitiesOf\(i\);/g)?.length, 3); // each variant takes them from there
  assert.ok(cylinders.includes("return halves(bondVertex(v, i), own.x >= 1.0, own.y >= 1.0);"));
  assert.ok(cylinders.includes("withOpacity(bond.colors.x, own.x), withOpacity(bond.colors.y, own.y)"));
  assert.ok(cylinders.includes("let out = halves(bond, own.x < 1.0, own.y < 1.0);"));
  // A sphere's opacity is its atom's.
  assert.ok(shader("spheres").includes("let opacity = opacities[i];"));
});

test("the rim: the rule's opacity where the surface faces the viewer, 1 at the silhouette, rising between", () => {
  const rimmed = (opacity: number, facing: number) => rimOpacity(opacity, facing, RIM_POWER);
  for (const opacity of [0.01, 0.35, 0.4, 0.99]) {
    assert.ok(Math.abs(rimmed(opacity, 1) - opacity) < 1e-12, `${opacity}`);
    assert.ok(Math.abs(rimmed(opacity, -1) - opacity) < 1e-12, `${opacity}`);
    assert.equal(rimmed(opacity, 0), 1);
    // From facing the viewer to the silhouette, |n·v| from 1 to 0: rising, either side of the surface alike.
    let last = rimmed(opacity, 1);
    for (let k = 1; k <= 100; k++) {
      const facing = 1 - k / 100, now = rimmed(opacity, facing);
      assert.ok(now > last, `${opacity} at ${facing}`);
      assert.ok(now <= 1);
      assert.equal(rimmed(opacity, -facing), now);
      last = now;
    }
  }
  // An opaque atom stays opaque.
  assert.equal(rimmed(1, 0.5), 1);
  // The shader's: the same term, its power declared from RIM_POWER.
  const glass = shader("atom_glass");
  assert.ok(glass.includes("let turned = clamp(1.0 - abs(facing), 0.0, 1.0);\n  return pow(turned, power);"));
  assert.ok(glass.includes("return opacity + (1.0 - opacity) * rim(facing, power);"));
  assert.ok(glass.includes("let facing = dot(hit.normal, normalize(-hit.point));\n" +
    "  let a = rimOpacity(c.a, facing, select(RIM_POWER, ROD_RIM_POWER, hit.rod));"));
  assert.ok(ATOM_GLASS_WGSL.includes(`const RIM_POWER: f32 = ${RIM_POWER.toFixed(1)};`));
});

test("both passes give a cap on the front plane one depth, which an opaque cap's depth stays under", () => {
  // The depth pass and the blended pass give every fragment the same depth: glassDepth, the cap's CAP_DEPTH.
  const glass = shader("atom_glass");
  assert.ok(glass.includes("return select(hit.depth, CAP_DEPTH, hit.capped);"));
  assert.ok(glass.includes("out.depth = glassDepth(hitOf(in));"));
  assert.ok(glass.includes("out.depth = glassDepth(hit);"));
  assert.ok(ATOM_GLASS_WGSL.includes(`const CAP_DEPTH: f32 = ${CAP_DEPTH.toExponential()};`));
  assert.ok(shader("spheres").includes("out.capped = capped;"));
  assert.ok(shader("cylinders").includes("out.capped = true;"));
  assert.ok(shader("cylinders").includes("out.capped = false;"));
  assert.equal(glassDepth(true, 0.3), CAP_DEPTH);
  assert.equal(glassDepth(false, 0.3), 0.3);
  // Overlapping caps of a sphere, its stick and a neighbour: equally near, the first drawn kept at every pixel.
  const sphere = fragmentId("spheres", 0), stick = fragmentId("cylinders", 0), neighbour = fragmentId("spheres", 1);
  assert.equal(nearestId([sphere, stick, neighbour].map((id) => ({ id, depth: glassDepth(true, 0) }))), sphere);
  // An opaque cap's depth (cutDepth of its point's power distance) lies within (0, CUT_DEPTH], well under
  // CAP_DEPTH, so the opaque cap stays in front of the translucent ones at every pixel.
  assert.ok(CUT_DEPTH <= CAP_DEPTH / 4);
  for (const power of [-1e4, -4, -1, -0.01, 0, 1e-6, 3]) {
    const depth = Math.fround(cutDepth(power));
    assert.ok(depth > 0 && depth <= Math.fround(CUT_DEPTH) && depth < CAP_DEPTH / 4, `${power}`);
  }
  // A point beyond the plane by over CAP_DEPTH × near lies beyond CAP_DEPTH (depth K·δ / (near + δ), K ≥ 1).
  for (const [near, far] of [[0.05, 40], [42, 101], [1000, 1e6]]) {
    const z = near * (1 + CAP_DEPTH * 1.01), depth = (far / (far - near)) * (z - near) / z;
    assert.ok(depth > CAP_DEPTH, `${near} ${far}`);
  }
});
