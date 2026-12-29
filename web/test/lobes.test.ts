import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultColors, LOBE_LOOK, lobeKind, percentOf, rgbOf, TRANSLUCENT } from "../src/core/lobes.ts";

test("the lobes start solid and without a name, the occupied in the colours they always had, to the byte the G-buffer keeps", () => {
  assert.deepEqual(LOBE_LOOK, { occupied: { positive: "#e36b4f", negative: "#4f87e3" },
    empty: { positive: "#e0a030", negative: "#2a9d8f" }, opacity: 1, label: false });
  const bytes = (rgb: number[]) => rgb.map((c) => Math.round(c * 255));
  assert.deepEqual(bytes(rgbOf(LOBE_LOOK.occupied.positive)), bytes([0.89, 0.42, 0.31]));
  assert.deepEqual(bytes(rgbOf(LOBE_LOOK.occupied.negative)), bytes([0.31, 0.53, 0.89]));
  assert.equal(percentOf(TRANSLUCENT), 65);
});

test("a colour as the renderer takes it: its components from 0 to 1", () => {
  assert.deepEqual(rgbOf("#ff0033"), [1, 0, 0.2]);
});

test("an orbital is occupied over half an electron", () => {
  assert.deepEqual([0, 0.5, 0.6, 1, 2].map(lobeKind), ["empty", "empty", "occupied", "occupied", "occupied"]);
});

test("the colours are the ones they start with whatever the opacity, and only all four of them", () => {
  assert.ok(defaultColors({ ...LOBE_LOOK, opacity: 0.4 }));
  for (const kind of ["occupied", "empty"] as const) {
    for (const sign of ["positive", "negative"] as const) {
      assert.ok(!defaultColors({ ...LOBE_LOOK, [kind]: { ...LOBE_LOOK[kind], [sign]: "#112233" } }), `${kind}, ${sign}`);
    }
  }
});
