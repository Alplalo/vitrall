import assert from "node:assert/strict";
import { test } from "node:test";
import { BOX, colourBytes, INTERACTION_COLOURS, type InteractionEnds, interactionSegments, MEASURE, OVERLAP,
  OVERLAP_SEVERE } from "../src/core/interaction_lines.ts";

/** Six atoms: 0 at (0,0,0), 1 at (2,0,0), 2 at (0,2,0), 3 at (0,0,2), 4 at (4,4,4), 5 at (6,0,0). */
const POSITIONS = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2, 4, 4, 4, 6, 0, 0]);
const ATOMS = 6;

/** An event with the scene's indices: only what the segments read. */
function ends(type: string, at_a: number | null, at_b: number | null, more: Partial<InteractionEnds> = {}):
  InteractionEnds {
  return { type, at_a, at_b, agua: null, agua2: null, ...more };
}

test("the palette: one colour per type, as given", () => {
  assert.deepEqual(INTERACTION_COLOURS, {
    hbond: "#2bb3c0", salt_bridge: "#d63fb0", salt_bridge_water: "#e08cc8", hydrophobic: "#b0a060",
    pi_stacking: "#3e9e6a", pi_t: "#3e9e6a", cation_pi: "#c2703d", halogen: "#8fbf3f", metal: "#8a5cc2",
    water_bridge: "#6fa9d6", water_bridge2: "#6fa9d6", contact: "#9a9a9a", measure: "#6b6f78", box: "#8a8f98",
    overlap: "#f28c00", overlap_severe: "#e0202a",
  });
  assert.deepEqual(colourBytes("#2bb3c0"), [0x2b, 0xb3, 0xc0]);
  assert.deepEqual(colourBytes("#d63fb0"), [0xd6, 0x3f, 0xb0]);
});

test("the box's type: a neutral grey of its own, and no engine event draws in it", () => {
  assert.equal(BOX, "box");
  const [r, g, b] = colourBytes(INTERACTION_COLOURS[BOX]);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 16);
  const others = Object.entries(INTERACTION_COLOURS).filter(([type]) => type !== BOX).map(([, hex]) => hex);
  assert.ok(!others.includes(INTERACTION_COLOURS[BOX]));
  assert.deepEqual(interactionSegments([ends(BOX, 0, 1)], POSITIONS, ATOMS), []);
});

test("the overlaps' types: an orange and a red of their own, and no engine event draws in them", () => {
  assert.equal(OVERLAP, "overlap");
  assert.equal(OVERLAP_SEVERE, "overlap_severe");
  for (const [type, hue] of [[OVERLAP, [20, 45]], [OVERLAP_SEVERE, [-10, 10]]] as const) {
    const [r, g, b] = colourBytes(INTERACTION_COLOURS[type]).map((v) => v / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    // A saturated hue, red the strongest: orange between red and yellow, red near 0°.
    assert.ok(max === r && max - min > 0.6, type);
    const h = 60 * (g - b) / (max - min);
    assert.ok(h >= hue[0] && h <= hue[1], `${type}: hue ${h}`);
    // Neither too light for white nor too dark for black.
    assert.ok(max > 0.8 && 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.6, type);
    const others = Object.entries(INTERACTION_COLOURS).filter(([t]) => t !== type).map(([, hex]) => hex);
    assert.ok(!others.includes(INTERACTION_COLOURS[type]), type);
    assert.deepEqual(interactionSegments([ends(type, 0, 1)], POSITIONS, ATOMS), []);
  }
});

test("the measures' type: a neutral dark grey of its own, and no engine event draws in it", () => {
  assert.equal(MEASURE, "measure");
  const [r, g, b] = colourBytes(INTERACTION_COLOURS[MEASURE]);
  // Grey (no channel far from the others), dark enough to read on white, light enough to read on black.
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 16);
  assert.ok(Math.max(r, g, b) < 0x90 && Math.min(r, g, b) > 0x50);
  const others = Object.entries(INTERACTION_COLOURS).filter(([type]) => type !== MEASURE).map(([, hex]) => hex);
  assert.ok(!others.includes(INTERACTION_COLOURS[MEASURE]));
  assert.deepEqual(interactionSegments([ends(MEASURE, 0, 1)], POSITIONS, ATOMS), []);
});

test("hbond, hydrophobic, halogen, metal and contact: from at_a to at_b", () => {
  for (const type of ["hbond", "hydrophobic", "halogen", "metal", "contact"]) {
    assert.deepEqual(interactionSegments([ends(type, 0, 1)], POSITIONS, ATOMS), [{ type, a: [0, 0, 0], b: [2, 0, 0] }],
      type);
  }
});

test("salt bridges and rings: from centre to centre, or from the atom on a side without its centre", () => {
  for (const type of ["salt_bridge", "pi_stacking", "pi_t", "cation_pi"]) {
    assert.deepEqual(interactionSegments([ends(type, 0, 4, { centre_a: [0, 1, 2], centre_b: [4, 5] })], POSITIONS,
      ATOMS), [{ type, a: [2 / 3, 2 / 3, 0], b: [5, 2, 2] }], type);
  }
  // A cation (one atom) against a ring: the atom, then the ring's centre.
  assert.deepEqual(interactionSegments([ends("cation_pi", 3, 0, { centre_b: [1, 2] })], POSITIONS, ATOMS),
    [{ type: "cation_pi", a: [0, 0, 2], b: [1, 1, 0] }]);
  // Without centres: at_a to at_b.
  assert.deepEqual(interactionSegments([ends("salt_bridge", 1, 3)], POSITIONS, ATOMS),
    [{ type: "salt_bridge", a: [2, 0, 0], b: [0, 0, 2] }]);
});

test("water bridges: through the water, or both waters", () => {
  for (const type of ["water_bridge", "salt_bridge_water"]) {
    assert.deepEqual(interactionSegments([ends(type, 0, 1, { agua: 2 })], POSITIONS, ATOMS), [
      { type, a: [0, 0, 0], b: [0, 2, 0] }, { type, a: [0, 2, 0], b: [2, 0, 0] }], type);
  }
  assert.deepEqual(interactionSegments([ends("water_bridge2", 0, 1, { agua: 2, agua2: 3 })], POSITIONS, ATOMS), [
    { type: "water_bridge2", a: [0, 0, 0], b: [0, 2, 0] }, { type: "water_bridge2", a: [0, 2, 0], b: [0, 0, 2] },
    { type: "water_bridge2", a: [0, 0, 2], b: [2, 0, 0] }]);
});

test("an event whose atoms are missing draws nothing; the others are drawn in order", () => {
  const events = [
    ends("hbond", null, 1),
    ends("hbond", 0, 6), // not in the scene
    ends("hbond", 0, -1),
    ends("water_bridge", 0, 1), // its water missing
    ends("water_bridge2", 0, 1, { agua: 2 }), // its second water missing
    ends("salt_bridge", 0, 1, { centre_a: [0, 9] }), // a centre's atom not in the scene
    ends("pi_stacking", 0, null, { centre_a: [0, 1] }), // no centre and no atom on B
    ends("unknown", 0, 1), // a type without a colour
    ends("metal", 5, 4),
    ends("contact", 1, 2),
  ];
  assert.deepEqual(interactionSegments(events, POSITIONS, ATOMS), [
    { type: "metal", a: [6, 0, 0], b: [4, 4, 4] }, { type: "contact", a: [2, 0, 0], b: [0, 2, 0] }]);
  assert.deepEqual(interactionSegments([], POSITIONS, ATOMS), []);
});
