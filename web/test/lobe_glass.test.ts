// An orbital's lobes in the renderer, on a recording stub of the GPU: solid, the frame is the one it was (nothing of
// gpu/lobe_glass.ts made or used); translucent, a lobe leaves the G-buffer for the translucent pass, after a depth pass
// of the translucent lobes alone.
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
const { lobeCoverage } = await import("../src/gpu/lobe_glass.ts");

const shader = (name: string): string =>
  readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");

/** Anything a GPU object is asked for: callable, each property another such (never a promise). */
function inert(own: Record<string, unknown> = {}): unknown {
  return new Proxy(() => inert(), { get: (_target, key) => (key === "then" ? undefined
    : typeof key === "string" && key in own ? own[key] : inert()) });
}

/** A pass begun: its descriptor, and the pipelines it drew with ('mesh fs', 'lobe_glass fsDepth', …). */
interface Pass {
  descriptor: GPURenderPassDescriptor;
  pipelines: string[];
}

/** The renderer on a device that records, with targets of its own; `frame()` draws one and gives what it recorded. */
function rendering(t: TestContext) {
  const names = ["GPUBufferUsage", "GPUShaderStage", "GPUTextureUsage", "GPUColorWrite", "GPUMapMode"];
  for (const name of names) {
    Object.defineProperty(globalThis, name, { value: new Proxy({}, { get: () => 1 }), configurable: true });
  }
  t.after(() => { for (const name of names) Reflect.deleteProperty(globalThis, name); });
  const made: string[] = [], passes: Pass[] = [], textures: string[] = [], destroyed: string[] = [];
  const written: ArrayBufferView[] = [];
  const device = inert({
    createCommandEncoder: () => inert({ beginRenderPass: (descriptor: GPURenderPassDescriptor) => {
      const pass: Pass = { descriptor, pipelines: [] };
      passes.push(pass);
      return inert({ setPipeline: (p: { label: string }) => { pass.pipelines.push(p.label); } });
    } }),
    createShaderModule: ({ code }: GPUShaderModuleDescriptor) => ({ code }),
    createRenderPipeline: ({ vertex, fragment }: GPURenderPipelineDescriptor) => {
      const { code } = vertex.module as unknown as { code: string };
      const file = ["mesh", "lobe_glass"].find((name) => code.endsWith(shader(name))) ?? "other";
      const label = `${file} ${fragment?.entryPoint}`;
      made.push(label);
      return { label };
    },
    createTexture: ({ format }: GPUTextureDescriptor) => {
      textures.push(format);
      return inert({ destroy: () => { destroyed.push(format); } });
    },
    queue: inert({ writeBuffer: (_buffer: GPUBuffer, _at: number, data: ArrayBufferView) => { written.push(data); } }),
  }) as GPUDevice;
  const renderer = new Renderer(device);
  const targets = renderer.targets(64, 48, "rgba8unorm");
  const frame = () => {
    const from = [passes.length, textures.length, destroyed.length];
    renderer.render(targets, new Camera(), LOOKS.studio, inert() as GPUTextureView);
    return { passes: passes.slice(from[0]), textures: textures.slice(from[1]).sort(),
      destroyed: destroyed.slice(from[2]).sort() };
  };
  const buffer = () => inert() as GPUBuffer;
  const add = (opacity?: number) => renderer.addMesh(buffer(), buffer(), buffer(), [0.5, 0.25, 1], opacity);
  return { renderer, targets, frame, add, made, written };
}

const drawn = (passes: Pass[]) => passes.map((p) => p.pipelines.filter((name) => !name.startsWith("other")));
const TARGETS = ["depth32float", "r16float", "r32float", "rgba16float"];

test("solid lobes are drawn in the G-buffer, and nothing of the translucent pass is made", (t) => {
  const { renderer, targets, frame, add, made } = rendering(t);
  const without = frame();
  add();
  add(1);
  renderer.lobes[1].paint([1, 0, 0], 1);
  const solid = frame();
  assert.equal(solid.passes.length, without.passes.length);
  assert.deepEqual(drawn(solid.passes)[0], ["mesh fs", "mesh fs"]);
  assert.ok(drawn(solid.passes).slice(1).every((names) => names.length === 0));
  assert.deepEqual([solid.textures, targets.glass], [[], null]);
  assert.ok(!made.some((name) => name.startsWith("lobe_glass")));
});

test("a translucent lobe leaves the G-buffer for a depth pass and the translucent pass, and comes back", (t) => {
  const { renderer, targets, frame, add, written } = rendering(t);
  add();
  add();
  const solid = frame();
  const [plus, minus] = renderer.lobes;
  plus.paint([1, 0, 0], 0.65);
  assert.deepEqual(written.at(-1), new Float32Array([1, 0, 0, 0.65])); // its material alone
  const one = frame();
  // Three passes more: the depth pass, the translucent pass, its resolve.
  assert.equal(one.passes.length, solid.passes.length + 3);
  assert.deepEqual(one.textures, TARGETS);
  assert.deepEqual(drawn(one.passes)[0], ["mesh fs"]);
  const at = one.passes.findIndex((p) => p.pipelines.includes("lobe_glass fsDepth"));
  const [depth, glass] = one.passes.slice(at);
  assert.deepEqual(depth.pipelines, ["lobe_glass fsDepth"]);
  assert.equal(depth.descriptor.depthStencilAttachment?.depthLoadOp, "clear");
  assert.deepEqual(glass.pipelines, ["lobe_glass fs"]);
  assert.equal(glass.descriptor.depthStencilAttachment?.depthReadOnly, true);
  // Both translucent, the targets kept; then solid again: the frame it was, and they are released.
  minus.paint([0, 0, 1], 0.3);
  const both = frame();
  assert.deepEqual(both.textures, []);
  assert.deepEqual(drawn(both.passes)[0], []);
  assert.deepEqual(both.passes[at].pipelines, ["lobe_glass fsDepth", "lobe_glass fsDepth"]);
  for (const lobe of renderer.lobes) lobe.paint([1, 0, 0], 1);
  const back = frame();
  assert.deepEqual(drawn(back.passes), drawn(solid.passes));
  assert.deepEqual([back.destroyed, targets.glass], [TARGETS, null]);
});

test("the meshes removed or dropped leave none in the translucent pass", (t) => {
  const { renderer, frame, add } = rendering(t);
  const empty = frame();
  for (const leave of ["removeMeshes", "dropMeshes"] as const) {
    add(0.5);
    add(0.5);
    assert.equal(frame().passes.length, empty.passes.length + 3);
    renderer[leave]();
    assert.deepEqual(renderer.lobes, []);
    const after = frame();
    assert.equal(after.passes.length, empty.passes.length, leave);
    assert.deepEqual(after.destroyed, TARGETS, leave);
  }
});

test("beside a translucent surface, the lobes' targets go with them, and the surface's stay", (t) => {
  const { renderer, targets, frame, add } = rendering(t);
  const surface: CartoonMesh = {
    positions: new Float32Array(9), normals: new Float32Array(9), colors: new Uint32Array(3),
    residues: new Uint32Array(3), indices: Uint32Array.from([0, 1, 2]), drawn: Uint8Array.from([1]),
    atomResidues: new Uint32Array(1), opacities: new Float32Array(3).fill(0.4),
  };
  renderer.setSurface(surface);
  assert.deepEqual(frame().textures, ["r16float", "rgba16float"]);
  add(0.5);
  assert.deepEqual(frame().textures, ["depth32float", "r32float"]);
  renderer.lobes[0].paint([1, 1, 1], 1);
  assert.deepEqual(frame().destroyed, ["depth32float", "r32float"]);
  assert.ok(targets.glass);
});

test("a lobe covers its opacity where it faces the eye, and more as it turns away, as the shader computes it", () => {
  assert.ok(shader("lobe_glass").includes("return 1.0 - pow(1.0 - opacity, 1.0 / max(abs(facing), 0.1));"));
  for (const opacity of [0.1, 0.65, 0.95]) {
    assert.ok(Math.abs(lobeCoverage(opacity, 1) - opacity) < 1e-12);
    assert.equal(lobeCoverage(opacity, -0.5), lobeCoverage(opacity, 0.5));
    assert.ok(Math.abs(lobeCoverage(opacity, 0.5) - (1 - (1 - opacity) ** 2)) < 1e-12);
    assert.equal(lobeCoverage(opacity, 0), lobeCoverage(opacity, 0.1));
    let last = 0;
    for (let facing = 1; facing >= 0.1; facing -= 0.1) {
      const a = lobeCoverage(opacity, facing);
      assert.ok(a > last && a < 1);
      last = a;
    }
  }
});
