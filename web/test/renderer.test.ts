// The G-buffer colour alpha's meanings, shared by the shaders' text: the dashes' mark (gpu/shaders/dashes.wgsl) is the
// composite's (gpu/shaders/composite.wgsl), apart from every other meaning, never selected and never dimmed.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const shader = (name: string): string =>
  readFileSync(new URL(`../src/gpu/shaders/${name}.wgsl`, import.meta.url), "utf8");

/** The value of a shader's `const DASH_MARK = N.0 / 255.0;`, as the byte N. */
function dashMark(text: string): number {
  const m = /const DASH_MARK = (\d+)\.0 \/ 255\.0;/.exec(text);
  assert.ok(m, "DASH_MARK is declared as a byte over 255");
  return Number(m[1]);
}

test("the dashes and the composite share one mark", () => {
  assert.equal(dashMark(shader("dashes")), dashMark(shader("composite")));
});

test("the dashes write their mark as their colour alpha", () => {
  assert.match(shader("dashes"), /out\.color = vec4f\(unpack4x8unorm\(in\.color\)\.rgb, DASH_MARK\);/);
});

test("a dash's mark is no other meaning, never selected and never dimmed", () => {
  const byte = dashMark(shader("dashes"));
  const mark = byte / 255;
  assert.ok(Number.isInteger(byte) && byte > 0 && byte < 255);
  for (const other of [0, 64, 255]) assert.notEqual(byte, other); // a mesh, an unselected atom, a selected atom
  const composite = shader("composite");
  // The selection light's test and the dimming's, as the composite writes them.
  assert.match(composite, /textureLoad\(gColor, p, 0\)\.a > 0\.5/);
  assert.match(composite, /mark > 0\.125 && mark <= 0\.5/);
  assert.ok(!(mark > 0.5), "not selected");
  assert.ok(!(mark > 0.125 && mark <= 0.5), "not dimmed");
  // The composite's test (within half a byte) tells it from its neighbours' meanings.
  assert.match(composite, /abs\(mark - DASH_MARK\) < 0\.5 \/ 255\.0/);
  for (const other of [0, 64, 255]) assert.ok(Math.abs(other / 255 - mark) >= 0.5 / 255);
});

test("the depth outline puts no ink on a dash", () => {
  assert.match(shader("composite"), /if \(frame\.outline\.y > 0\.0 && !dash\)/);
});

test("the renderer smooths every figure, Swift's too, and leaves the smoothing out of Swift's view only", () => {
  const renderer = readFileSync(new URL("../src/gpu/renderer.ts", import.meta.url), "utf8");
  assert.match(renderer, /carry = true, smooth = smoothing\(look, false\)\): void \{/);
  assert.match(renderer, /\{ marks = false, smooth = smoothing\(look, true\) \}/);
  assert.match(renderer, /const drawn = figureSamples\(look, samples\);/);
  assert.match(renderer, /this\.renderPixels\(camera, look, width, height, samples, \{ marks: false \}\)/);
  assert.doesNotMatch(renderer, /look\.smooth/);
});

test("the composite's constants leave out the occlusion's read and the outline's sampling (Swift), on by default", () => {
  const composite = shader("composite");
  assert.match(composite, /override OCCLUSION: bool = true;/);
  assert.match(composite, /override OUTLINE: bool = true;/);
  assert.match(composite, /var ao = 1\.0;\n\s*if \(OCCLUSION\) \{\n\s*ao = textureLoad\(aoTex, px, 0\)\.r;/);
  assert.match(composite, /if \(OUTLINE\) \{\n\s*let dash = /);
  assert.equal(composite.match(/textureLoad\(aoTex/g)?.length, 1);
});

test("the composite hatches only under a look with `hatch` (Engraving): off by default, one call, no pass of its own", () => {
  const composite = shader("composite");
  assert.match(composite, /override HATCH: bool = false;/);
  assert.equal(composite.match(/engrave\(pos\.xy, tone, albedo\)/g)?.length, 1);
  assert.match(composite, /if \(HATCH && !isDash\(/);
  const renderer = readFileSync(new URL("../src/gpu/renderer.ts", import.meta.url), "utf8");
  assert.match(renderer, /HATCH: hatch \? 1 : 0/);
  assert.match(renderer, /this\.composite\([^)]*, !!look\.hatch\)\)/);
  assert.match(renderer, /data\.set\(hatchUniform\(look, t\.height\), 116\);/);
  // The frame uniform: the hatching's vec4s after the reprojection, as hatchUniform lays them out.
  const common = shader("common");
  const at = ["reproject: mat4x4f,", "hatch: vec4f,", "hatchTone: vec4f,", "hatchAngle: vec4f,", "ink: vec4f,",
    "paper: vec4f,", "hatchShift: vec4f,", "};"].map((field) => common.indexOf(field));
  assert.ok(at.every((p, i) => p >= 0 && (i === 0 || p > at[i - 1])), `the frame's fields in order: ${at}`);
});
