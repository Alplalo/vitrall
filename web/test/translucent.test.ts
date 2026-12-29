// The renderer's choice of passes, on a recording stub of the GPU: while everything drawn is opaque, the frame is the
// one it was (no translucent pass, no target of its own); a translucent ribbon or surface adds its pass and its resolve.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import type { CartoonMesh } from "../src/core/cartoon.ts";
import { LOOKS } from "../src/core/figure.ts";

// The renderer imports its shaders' text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});
const { Renderer } = await import("../src/gpu/renderer.ts");
const { glassWeight, isTranslucent, OPAQUE, WEIGHT_MAX, WEIGHT_MIN, WEIGHT_WGSL } =
  await import("../src/gpu/translucent.ts");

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

/**
 * A device that records the render passes begun and the textures made and destroyed (their formats); the rest is
 * inert.
 */
function recording(): {
  device: GPUDevice; passes: GPURenderPassDescriptor[]; textures: string[]; destroyed: string[];
} {
  const passes: GPURenderPassDescriptor[] = [], textures: string[] = [], destroyed: string[] = [];
  const encoder = new Proxy({}, { get: (_target, key) => key === "beginRenderPass"
    ? (descriptor: GPURenderPassDescriptor) => {
      passes.push(descriptor);
      return inert();
    }
    : key === "then" ? undefined : inert() });
  const device = new Proxy({}, { get: (_target, key) => {
    if (key === "createCommandEncoder") return () => encoder;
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
  return { device: device as GPUDevice, passes, textures, destroyed };
}

/** A mesh of one triangle, its vertices' opacities these (none when not given). */
function triangle(opacities?: number[]): CartoonMesh {
  const mesh: CartoonMesh = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    colors: new Uint32Array(3).fill(0xff808080), residues: new Uint32Array(3), indices: Uint32Array.from([0, 1, 2]),
    drawn: Uint8Array.from([1]), atomResidues: new Uint32Array(1),
  };
  return opacities ? { ...mesh, opacities: Float32Array.from(opacities) } : mesh;
}

/** Draw one frame under Studio; the passes it began, and the textures it made. */
function frame(renderer: InstanceType<typeof Renderer>, gpu: ReturnType<typeof recording>,
  t: ReturnType<InstanceType<typeof Renderer>["targets"]>) {
  const passes = gpu.passes.length, textures = gpu.textures.length;
  renderer.render(t, new Camera(), LOOKS.studio, inert() as GPUTextureView);
  return { passes: gpu.passes.slice(passes), textures: gpu.textures.slice(textures) };
}

/** Whether a pass is the translucent one: two targets, the opaque depth read only. */
const isGlass = (pass: GPURenderPassDescriptor) =>
  (pass.depthStencilAttachment as GPURenderPassDepthStencilAttachment | undefined)?.depthReadOnly === true;

test("a mesh is translucent when it draws a triangle and some vertex's opacity is under OPAQUE", () => {
  assert.equal(isTranslucent(null), false);
  assert.equal(isTranslucent(triangle()), false);
  assert.equal(isTranslucent(triangle([1, 1, 1])), false);
  assert.equal(OPAQUE, 1);
  assert.equal(isTranslucent(triangle([1, OPAQUE, 1])), false);
  assert.equal(isTranslucent(triangle([1, 0.4, 1])), true);
  // However little under 1: a surface blending a 99% atom with opaque ones is translucent there.
  assert.equal(isTranslucent(triangle([1, 0.9995, 1])), true);
  assert.equal(isTranslucent(triangle([0.99999, 0.99901, 0.9995])), true);
  assert.equal(isTranslucent({ ...triangle([0.4, 0.4, 0.4]), indices: new Uint32Array(0) }), false);
});

test("while all is opaque no translucent pass runs and no target of its own is made; a translucent part adds both",
  (t) => {
    gpuConstants(t);
    const gpu = recording();
    const renderer = new Renderer(gpu.device);
    const targets = renderer.targets(64, 48, "rgba8unorm");
    renderer.setCartoon(triangle());
    const opaque = frame(renderer, gpu, targets);
    assert.ok(opaque.passes.length >= 3);
    assert.equal(opaque.passes.filter(isGlass).length, 0);
    assert.deepEqual(opaque.textures, []);
    // Opacities all 1 (a rule at 100%): the same frame.
    renderer.setCartoon(triangle([1, 1, 1]));
    renderer.setSurface(triangle([1, 1, 1]));
    const full = frame(renderer, gpu, targets);
    assert.equal(full.passes.length, opaque.passes.length);
    assert.equal(full.passes.filter(isGlass).length, 0);
    assert.deepEqual(full.textures, []);
    // The surface at 40%: its pass (accumulation and revealage over the opaque depth) and the resolve, once each; its
    // two targets made on first use, then kept.
    renderer.setSurface(triangle([0.4, 0.4, 0.4]));
    const glass = frame(renderer, gpu, targets);
    assert.equal(glass.passes.length, opaque.passes.length + 2);
    const passes = glass.passes.filter(isGlass);
    assert.equal(passes.length, 1);
    assert.equal(Array.from(passes[0].colorAttachments).length, 2);
    assert.deepEqual(glass.textures.sort(), ["r16float", "rgba16float"]);
    const after = glass.passes[glass.passes.indexOf(passes[0]) + 1];
    assert.equal(Array.from(after.colorAttachments)[0]?.loadOp, "load");
    const again = frame(renderer, gpu, targets);
    assert.equal(again.passes.length, opaque.passes.length + 2);
    assert.deepEqual(again.textures, []);
    // The ribbon translucent too: still one pass. Both opaque again, or removed: the frame as it was, the two
    // targets released by it (none destroyed before).
    renderer.setCartoon(triangle([0.5, 1, 1]));
    assert.equal(frame(renderer, gpu, targets).passes.filter(isGlass).length, 1);
    assert.deepEqual(gpu.destroyed, []);
    renderer.setCartoon(triangle());
    renderer.setSurface(null);
    const back = frame(renderer, gpu, targets);
    assert.equal(back.passes.length, opaque.passes.length);
    assert.equal(back.passes.filter(isGlass).length, 0);
    assert.deepEqual(gpu.destroyed.sort(), ["r16float", "rgba16float"]);
    assert.equal(targets.glass, null);
    // Translucent again (a surface at 99.95% here and there): its targets made anew, released again once opaque.
    renderer.setSurface(triangle([1, 0.9995, 1]));
    const anew = frame(renderer, gpu, targets);
    assert.equal(anew.passes.filter(isGlass).length, 1);
    assert.deepEqual(anew.textures.sort(), ["r16float", "rgba16float"]);
    renderer.setSurface(triangle([1, 1, 1]));
    assert.equal(frame(renderer, gpu, targets).passes.filter(isGlass).length, 0);
    assert.equal(gpu.destroyed.length, 4);
    renderer.destroyTargets(targets);
  });

/** x as a float16 target stores it: rounded to the nearest (ties to even), ±Infinity past its range. */
function half(x: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const m = Math.abs(x);
  if (m >= 65520) return Math.sign(x) * Infinity;
  const ulp = 2 ** (Math.max(Math.floor(Math.log2(m)), -14) - 10);
  const q = m / ulp;
  let r = Math.round(q);
  if (q - Math.floor(q) === 0.5 && r % 2 === 1) r -= 1;
  return Math.sign(x) * r * ulp;
}

/**
 * The accumulation of these fragments (opacity, depth fraction, linear colour) as the translucent pass adds them,
 * fsGlass's way (its premultiplied colour and opacity times the weight), each sum stored as float16.
 */
function accumulate(fragments: { a: number; d: number; color: number[] }[]): number[] {
  const sum = [0, 0, 0, 0];
  for (const { a, d, color } of fragments) {
    const w = glassWeight(a, d);
    const add = [color[0] * a * w, color[1] * a * w, color[2] * a * w, a * w];
    for (let c = 0; c < 4; c++) sum[c] = half(sum[c] + add[c]);
  }
  return sum;
}

test("the translucent weight is the shader's, bounded, nearer weighing more", () => {
  // The shader computes it as glassWeight does, with these bounds.
  // (glass.wgsl's `weight`, shared by the meshes' fsGlass and the atoms').
  const shader = (name: string) => readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");
  assert.ok(shader("glass").includes("return a * clamp(WEIGHT_MAX * pow(1.0 - d, 3.0), WEIGHT_MIN, WEIGHT_MAX);"));
  for (const name of ["translucent", "atom_glass"]) assert.ok(shader(name).includes("let w = weight(a, d);"), name);
  assert.equal(WEIGHT_WGSL, "const WEIGHT_MIN: f32 = 0.01;\nconst WEIGHT_MAX: f32 = 200.0;\n");
  assert.equal(WEIGHT_MIN, 0.01);
  assert.equal(WEIGHT_MAX, 200);
  // Bounded: the nearest at full opacity weighs WEIGHT_MAX, the farthest WEIGHT_MIN, the depth clamped to the range.
  assert.equal(glassWeight(1, 0), WEIGHT_MAX);
  assert.equal(glassWeight(1, 1), WEIGHT_MIN);
  assert.equal(glassWeight(1, -0.5), WEIGHT_MAX);
  assert.equal(glassWeight(1, 2), WEIGHT_MIN);
  assert.equal(glassWeight(0.5, 0.5), 0.5 * 200 * 0.125);
  // The depth ordering: nearer weighs more across the range, down to the bound.
  let last = Infinity;
  for (let d = 0; d <= 0.95; d += 0.05) {
    const w = glassWeight(1, d);
    assert.ok(w < last, `weight at ${d}`);
    last = w;
  }
  // Two halves at 50%, a red one nearer than a blue one: the average leans red.
  const [r, , b, a] = accumulate([{ a: 0.5, d: 0.2, color: [1, 0, 0] }, { a: 0.5, d: 0.6, color: [0, 0, 1] }]);
  assert.ok(r / a > 0.8 && b / a < 0.2);
  // Low opacities keep their precision: 1% over the nearer half of the range adds a normal float16 (≥ 2^-14).
  for (const d of [0, 0.25, 0.5]) assert.ok(half(0.01 * glassWeight(0.01, d)) >= 2 ** -14, `1% at ${d}`);
});

test("densely overlapping translucent layers keep the accumulation finite", () => {
  // 256 white fragments at full opacity, each at the largest weight, on one pixel.
  const dense = accumulate(Array.from({ length: 256 }, () => ({ a: 1, d: 0, color: [1, 1, 1] })));
  for (const c of dense) assert.ok(Number.isFinite(c) && c <= 65504, `${c}`);
  assert.ok(Math.abs(dense[3] - 256 * WEIGHT_MAX) <= 256 * 16, `${dense[3]}`); // float16's rounding, up to half a step
  // The same pixel's resolve: white, and its colour stays within [0, 1].
  for (let c = 0; c < 3; c++) assert.equal(dense[c] / dense[3], 1);
  // 162 superposed ribbons at 75% at depths across the range (the ensemble's worst pixel): finite, average kept.
  const ensemble = accumulate(Array.from({ length: 162 }, (_, i) =>
    ({ a: 0.75, d: (i % 81) / 160, color: [0.12, 0.12, 0.12] })));
  for (const c of ensemble) assert.ok(Number.isFinite(c), `${c}`);
  assert.ok(Math.abs(ensemble[0] / ensemble[3] - 0.12) < 1e-2);
});
