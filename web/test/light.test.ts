import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LIGHT, srgb } from "../src/core/light.ts";

test("the band's colour is the taller skin's --sel", () => {
  const tokens = readFileSync(new URL("../static/skins/taller/tokens.css", import.meta.url), "utf8");
  const sel = /--sel:\s*(#[0-9a-fA-F]{6})\s*;/.exec(tokens);
  assert.ok(sel, "tokens.css declares --sel");
  assert.equal(LIGHT.colour.toLowerCase(), sel[1].toLowerCase());
  assert.equal(LIGHT.colour, "#F2B640");
});

test("the light's widths, outward, and its luminance threshold", () => {
  assert.equal(LIGHT.inner, 1.25);
  assert.equal(LIGHT.band, 4.25);
  assert.equal(LIGHT.outer, 5.25);
  assert.ok(LIGHT.inner < LIGHT.band && LIGHT.band < LIGHT.outer);
  assert.equal(LIGHT.luminance, 0.5);
});

test("the dimming of unselected atoms and the fade in", () => {
  assert.equal(LIGHT.dim, 0.5);
  assert.equal(LIGHT.desaturate, 0.6);
  assert.equal(LIGHT.toBackground, 0.3);
  assert.equal(LIGHT.fade, 120);
  // At the default dimming, the saturation is multiplied by 0.7, then mixed 0.15 toward the background.
  assert.ok(Math.abs((1 - LIGHT.desaturate * LIGHT.dim) - 0.7) < 1e-12);
  assert.ok(Math.abs(LIGHT.toBackground * LIGHT.dim - 0.15) < 1e-12);
});

test("srgb reads #RRGGBB into 0..1 components", () => {
  assert.deepEqual(srgb("#F2B640"), [0xf2 / 255, 0xb6 / 255, 0x40 / 255]);
  assert.deepEqual(srgb("#000000"), [0, 0, 0]);
  assert.throws(() => srgb("F2B640"));
  assert.throws(() => srgb("#F2B64"));
});
