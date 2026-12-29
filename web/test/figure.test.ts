import assert from "node:assert/strict";
import { test } from "node:test";
import { applyModifiers, backgroundName, BACKGROUNDS, figureSamples, hexOf, LOOKS, type ModifiableLook, type Modifiers,
  NO_MODIFIERS, outlineOn, renamedLook, rgbOf, shadowsOn, smoothing, unlistedBackground } from "../src/core/figure.ts";

/** A look with more than the modifiers read, as the renderer's. */
interface TestLook extends ModifiableLook {
  label: string;
  exposure: number;
}

/** Looks shaped as the renderer's (its studio's outline and occlusion; one with neither, as its swift). */
const STUDIO: TestLook = { label: "Studio", background: [1, 1, 1], ao: { radius: 6, intensity: 1.7, bias: 0.25 },
  outline: { width: 1.2, strength: 0.75, step: 0.012 }, exposure: 1 };
const SWIFT: TestLook = { label: "Swift", background: [1, 1, 1], ao: { radius: 0, intensity: 0, bias: 0 },
  outline: { width: 1.0, strength: 0.0, step: 0.01 }, exposure: 1 };

const modifiers = (m: Partial<Modifiers>): Modifiers => ({ ...NO_MODIFIERS, ...m });

test("the old looks' names open the looks they became: gloss Studio, basic Swift, in any case", () => {
  assert.equal(renamedLook("gloss"), "studio");
  assert.equal(renamedLook("BASIC"), "swift");
  for (const name of ["studio", "swift", "illustration", "shiny", "constructor", ""]) {
    assert.equal(renamedLook(name), null);
  }
});

test("a Swift capture is smoothed: a figure always is, only the view leaves Swift's smoothing out", () => {
  assert.equal(LOOKS.swift.smooth, false);
  assert.equal(smoothing(LOOKS.swift, true), true);
  assert.equal(smoothing(LOOKS.swift, false), false);
  for (const name of ["studio", "illustration"]) {
    assert.equal(smoothing(LOOKS[name], true), true);
    assert.equal(smoothing(LOOKS[name], false), true);
  }
});

test("a figure takes the samples asked for wherever more than one improves it (occlusion), else one", () => {
  assert.equal(figureSamples(LOOKS.studio, 16), 16);
  assert.equal(figureSamples(LOOKS.illustration, 16), 16);
  assert.equal(figureSamples(LOOKS.swift, 16), 1);
  assert.equal(figureSamples(applyModifiers(LOOKS.swift, modifiers({ shadows: true }), LOOKS.studio), 16), 16);
  assert.equal(figureSamples(applyModifiers(LOOKS.studio, modifiers({ shadows: false }), LOOKS.studio), 16), 1);
});

test("with no modifier, the look's own values, in a new look", () => {
  for (const look of [STUDIO, SWIFT]) {
    const drawn = applyModifiers(look, NO_MODIFIERS, STUDIO);
    assert.notEqual(drawn, look);
    assert.deepEqual(drawn, look);
    assert.equal(outlineOn(look, NO_MODIFIERS), look === STUDIO);
    assert.equal(shadowsOn(look, NO_MODIFIERS), look === STUDIO);
  }
  // The look given is never changed.
  applyModifiers(STUDIO, modifiers({ background: [0, 0, 0], outline: false, shadows: false }), STUDIO);
  assert.deepEqual(STUDIO.background, [1, 1, 1]);
  assert.equal(STUDIO.outline.strength, 0.75);
  assert.equal(STUDIO.ao.intensity, 1.7);
});

test("a background replaces the look's, the rest kept", () => {
  const drawn = applyModifiers(STUDIO, modifiers({ background: [0.2, 0.4, 0.6] }), STUDIO);
  assert.deepEqual(drawn.background, [0.2, 0.4, 0.6]);
  assert.deepEqual(drawn.outline, STUDIO.outline);
  assert.deepEqual(drawn.ao, STUDIO.ao);
  assert.equal(drawn.label, "Studio");
});

test("outline off sets its strength to 0; on keeps the look's, or gives one without the studio's", () => {
  const off = applyModifiers(STUDIO, modifiers({ outline: false }), STUDIO);
  assert.deepEqual(off.outline, { width: 1.2, strength: 0, step: 0.012 });
  assert.deepEqual(off.ao, STUDIO.ao);
  assert.equal(outlineOn(STUDIO, modifiers({ outline: false })), false);
  assert.deepEqual(applyModifiers(STUDIO, modifiers({ outline: true }), STUDIO).outline, STUDIO.outline);
  const lined = { ...STUDIO, outline: { width: 2, strength: 0.4, step: 0.02 } };
  assert.deepEqual(applyModifiers(lined, modifiers({ outline: true }), STUDIO).outline, lined.outline);
  const on = applyModifiers(SWIFT, modifiers({ outline: true }), STUDIO);
  assert.deepEqual(on.outline, STUDIO.outline);
  assert.deepEqual(on.ao, SWIFT.ao);
  assert.equal(outlineOn(SWIFT, modifiers({ outline: true })), true);
});

test("shadows off sets the occlusion's intensity to 0; on keeps the look's, or gives one without the studio's", () => {
  const off = applyModifiers(STUDIO, modifiers({ shadows: false }), STUDIO);
  assert.deepEqual(off.ao, { radius: 6, intensity: 0, bias: 0.25 });
  assert.deepEqual(off.outline, STUDIO.outline);
  assert.equal(shadowsOn(STUDIO, modifiers({ shadows: false })), false);
  assert.deepEqual(applyModifiers(STUDIO, modifiers({ shadows: true }), STUDIO).ao, STUDIO.ao);
  const on = applyModifiers(SWIFT, modifiers({ shadows: true }), STUDIO);
  assert.deepEqual(on.ao, STUDIO.ao);
  assert.deepEqual(on.outline, SWIFT.outline);
  assert.equal(shadowsOn(SWIFT, modifiers({ shadows: true })), true);
});

test("backgrounds by name and as #rrggbb", () => {
  assert.deepEqual(Object.keys(BACKGROUNDS), ["white", "black", "grey"]);
  assert.equal(hexOf(BACKGROUNDS.grey), "#808080");
  assert.deepEqual(rgbOf("#336699"), [0x33 / 255, 0x66 / 255, 0x99 / 255]);
  assert.deepEqual(rgbOf("#FFFFFF"), [1, 1, 1]);
  assert.equal(rgbOf("#12345"), null);
  assert.equal(rgbOf("336699"), null);
  assert.equal(rgbOf("#33669g"), null);
  assert.equal(backgroundName(null), "look");
  assert.equal(backgroundName([0, 0, 0]), "black");
  assert.equal(backgroundName(rgbOf("#808080")), "grey");
  assert.equal(backgroundName(rgbOf("#336699")), "#336699");
});

test("the panel's own option: only for a background it does not list, as its #rrggbb", () => {
  assert.equal(unlistedBackground(rgbOf("#336699")), "#336699");
  assert.equal(unlistedBackground(rgbOf("#3366AA")), "#3366aa");
  assert.equal(unlistedBackground(null), null);
  assert.equal(unlistedBackground(rgbOf("#FFFFFF")), null);
  for (const rgb of Object.values(BACKGROUNDS)) assert.equal(unlistedBackground(rgb), null);
});
