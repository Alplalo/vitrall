// The three looks of a picture, clear, warm and night: their values, the frame's fog about the camera's target, the mark
// of what it falls on (the ribbon and the surface), what a frame of them costs, their plate's ink and their session.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test, type TestContext } from "node:test";
import { Camera } from "../src/core/camera.ts";
import type { CartoonMesh } from "../src/core/cartoon.ts";
import { applyModifiers, fogUniform, HATCH_FLOATS, LOOKS, NO_MODIFIERS, outlineOn, smoothing } from "../src/core/figure.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { PLATE_INK, plateInk } from "../src/core/plate.ts";
import { clipSessionLines } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";
import { type SessionState, sessionLines } from "../src/session/session_commands.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

// The renderer imports its shaders' text, which the bundle inlines: read here as text too, before its import.
registerHooks({
  load: (url, context, nextLoad) => url.endsWith(".wgsl")
    ? { format: "module", shortCircuit: true,
      source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};` }
    : nextLoad(url, context),
});
const { Renderer } = await import("../src/gpu/renderer.ts");

const PICTURE = ["clear", "warm", "night"];
const OTHERS = ["studio", "illustration", "swift", "engraving"];
const shader = (name: string): string =>
  readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");

test("the three come after the four, in order, each with its values", () => {
  assert.deepEqual(Object.keys(LOOKS), [...OTHERS, ...PICTURE]);
  const values = PICTURE.map((name) => {
    const { background, ao, fog, shade, flatness } = LOOKS[name];
    return [background, [ao.radius, ao.intensity, ao.bias], fog.amount,
      [shade.ambient, shade.diffuse, shade.specular, shade.shininess], flatness];
  });
  assert.deepEqual(values, [
    [[1, 1, 1], [6, 1.5, 0.25], 0.92, [0.62, 0.55, 0.10, 40], 0.15],
    [[0.98, 0.965, 0.935], [6, 1.4, 0.25], 0.95, [0.64, 0.52, 0.05, 30], 0.35],
    [[0.055, 0.075, 0.115], [6, 1.6, 0.25], 0.95, [0.42, 0.75, 0.25, 50], 0],
  ]);
  for (const name of PICTURE) {
    const look = LOOKS[name];
    assert.deepEqual(look.outline, { width: 1.2, strength: 0, step: 0.012 }, name);
    assert.deepEqual([look.exposure, look.saturation, look.hatch], [1, 1, undefined], name);
    assert.ok("around" in look.fog, name);
    assert.deepEqual(look.fog.around, [0.65, 1.95], name);
    assert.equal(outlineOn(look, NO_MODIFIERS), false);
    assert.equal(smoothing(look, false), true); // Swift's rule is not theirs
    assert.ok(look.title?.startsWith(`${look.label}: `), name);
  }
  for (const name of OTHERS) assert.ok(!("around" in LOOKS[name].fog), name);
});

test("the frame's fog: by the depth, its fourth number 0; about the target, in Å there, its distance the fourth", () => {
  const camera = { distance: 60, fovY: Math.PI / 6 };
  assert.deepEqual(fogUniform(LOOKS.studio, camera), [0.55, 1, 0.3, 0]);
  const half = 60 * Math.tan(Math.PI / 12); // half the picture's height at the target
  assert.deepEqual(fogUniform(LOOKS.clear, camera), [0.65 * half, 1.95 * half, 0.92, 60]);
  // The modifiers keep it.
  const modified = applyModifiers(LOOKS.night, { ...NO_MODIFIERS, background: [1, 1, 1], outline: true }, LOOKS.studio);
  assert.deepEqual(modified.fog, LOOKS.night.fog);
});

test("the ribbon and the surface write a mark of their own, read as an atom's by every other test", () => {
  const common = shader("common");
  const bit = Number(/const FADE_BIT: u32 = (\d+)u;/.exec(common)?.[1]);
  assert.equal(bit, 32);
  assert.ok(common.includes("return color ^ (FADE_BIT << 24u);"));
  assert.ok(common.includes("return ((m ^ (m >> 2u)) & FADE_BIT) != 0u;"));
  const fades = (byte: number) => ((byte ^ (byte >> 2)) & bit) !== 0;
  const cut = (byte: number) => ((byte ^ (byte >> 4)) & 8) !== 0;
  assert.deepEqual([64 ^ bit, 255 ^ bit], [96, 223]);
  // What else is written there: a lobe or an atom while none is selected, a dash, an atom unselected or selected, and
  // the cut faces of those.
  for (const byte of [0, 16, 64, 255, 8, 72, 247]) assert.equal(fades(byte), false, `${byte}`);
  for (const [byte, atom] of [[96, 64], [223, 255]]) {
    const a = byte / 255, as = atom / 255;
    assert.equal(fades(byte), true);
    assert.equal(cut(byte), false);
    assert.equal(a > 0.5, as > 0.5); // the selection light
    assert.equal(a > 0.125 && a <= 0.5, as > 0.125 && as <= 0.5); // the dimming
    assert.ok(Math.abs(a - 16 / 255) > 0.5 / 255); // never a dash
  }
  for (const name of ["cartoon", "surface", "translucent"]) {
    assert.equal(shader(name).split("fadeMark(colors[v])").length, 2, name);
  }
  for (const name of ["spheres", "cylinders", "dashes", "mesh", "atom_glass", "lobe_glass"]) {
    assert.doesNotMatch(shader(name), /fadeMark/, name);
  }
  // Translucent, the meshes alone fade about the target.
  assert.match(shader("translucent"), /fogged\(shown, in\.viewPos, true\)/);
  assert.match(shader("atom_glass"), /hit\.point, false\);/);
  assert.match(shader("lobe_glass"), /in\.viewPos, false\);/);
});

test("the ribbon's glass, not the surface's, keeps its form, in these looks only", () => {
  const glass = shader("translucent");
  assert.ok(glass.includes("let formed = !SMOOTH && frame.fog.w > 0.0;"));
  assert.match(glass, /if \(formed && dot\(in\.viewNormal, -in\.viewPos\) < 0\.0\) \{\n\s*discard;/);
  assert.ok(glass.includes("let e = select(0.0, turned * turned, formed);"));
  assert.ok(glass.includes("select(opacity, mix(opacity, min(1.35 * opacity, 1.0), e), formed)"));
  assert.ok(glass.includes("* mix(1.0, 0.5, e);"));
  assert.ok(glass.includes("return a * clamp(WEIGHT_MAX * exp(-16.0 * d), 0.02, WEIGHT_MAX);"));
  assert.ok(glass.includes("select(w, nearestRules(a, d), formed)"));
});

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

/** One frame in the look, a ribbon at 50 % and an opaque surface drawn: its fog and what it made and ran. */
function frame(look: string): { fog: number[]; made: Record<string, number> } {
  const made: Record<string, number> = { beginRenderPass: 0, createTexture: 0, createRenderPipeline: 0 };
  const counted = (key: string) => (): unknown => {
    made[key]++;
    return inert();
  };
  let fog: number[] = [];
  const encoder = new Proxy({}, { get: (_target, key) =>
    key === "beginRenderPass" ? counted(key) : key === "then" ? undefined : inert() });
  const queue = new Proxy({}, { get: (_target, key) => key === "writeBuffer"
    ? (_buffer: unknown, _offset: number, data: ArrayLike<number>) => {
      if (data.length === 116 + HATCH_FLOATS) fog = Array.from(data).slice(64, 68);
    }
    : inert() });
  const device = new Proxy({}, { get: (_target, key) => key === "queue" ? queue
    : key === "createCommandEncoder" ? () => encoder
      : typeof key === "string" && key in made ? counted(key) : key === "then" ? undefined : inert() });
  const renderer = new Renderer(device as GPUDevice);
  const mesh: CartoonMesh = {
    positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    colors: new Uint32Array(3).fill(0xff808080), residues: new Uint32Array(3), indices: Uint32Array.from([0, 1, 2]),
    drawn: Uint8Array.from([1]), atomResidues: new Uint32Array(1),
  };
  renderer.setCartoon({ ...mesh, opacities: new Float32Array(3).fill(0.5) });
  renderer.setSurface(mesh);
  renderer.render(renderer.targets(64, 48, "rgba8unorm"), new Camera(), LOOKS[look], inert() as GPUTextureView);
  return { fog, made };
}

test("the renderer gives the shaders that fog, and a frame costs what it costs in studio", (t) => {
  gpuConstants(t);
  const studio = frame("studio"), camera = new Camera();
  assert.equal(studio.fog[3], 0);
  for (const name of PICTURE) {
    const { fog, made } = frame(name);
    assert.deepEqual(fog, fogUniform(LOOKS[name], camera).map(Math.fround), name);
    assert.equal(fog[3], camera.distance);
    assert.deepEqual(made, studio.made, name); // the passes run, the textures and the pipelines made
  }
});

test("the plate's ink reads on night's ground too, and is as ever in every other look", () => {
  for (const name of ["studio", "illustration", "swift", "clear", "warm"]) {
    assert.deepEqual(plateInk(LOOKS[name]), PLATE_INK, name);
  }
  assert.ok(Math.min(...plateInk(LOOKS.night)) > 0.5);
  const black = applyModifiers(LOOKS.studio, { ...NO_MODIFIERS, background: [0, 0, 0] }, LOOKS.studio);
  assert.deepEqual(plateInk(black), PLATE_INK);
});

test("`look NAME` opens each, and a session saves it", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio"), commands = new Commands();
  registerViewCommands(commands, { session, changeStyle: () => undefined, looks: Object.keys(LOOKS),
    changeLook: (name) => session.setLook(name) });
  const none = () => [];
  for (const look of PICTURE) {
    assert.deepEqual(commands.dispatch(`look ${look}`, "console"), { ok: true, text: `look · ${look}` });
    assert.equal(session.look, look);
    const state: SessionState = { objects: [{ id: 1, name: "trypsin", visible: true, origin: { kind: "entry", entry:
      "trypsin" } }], style: DEFAULT_STYLE, rules: [], look, modifiers: NO_MODIFIERS, selection: null, sets: [],
    poseRuleOf: () => null };
    const lines = sessionLines({ session: state, docking: () => null, scenes: () => [],
      lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
        clip: () => clipSessionLines(null) } });
    const line = lines.find((l) => l.startsWith("look "));
    assert.equal(line, `look ${look}`);
    session.setLook("studio");
    assert.equal(commands.dispatch(line!, "console")?.ok, true); // the line replayed
    assert.equal(session.look, look);
  }
});
