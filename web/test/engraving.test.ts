// The Engraving look: its fields, the hatching's spacing for a frame's height and its uniform, the look
// command, help, the palette and the session line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyModifiers, HATCH_FLOATS, hatchSpacing, hatchUniform, LOOKS, NO_MODIFIERS, outlineOn,
  shadowsOn } from "../src/core/figure.ts";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { defaultActions } from "../src/session/actions.ts";
import { clipSessionLines } from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";
import { type SessionState, sessionLines } from "../src/session/session_commands.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

const ENGRAVING = LOOKS.engraving;
const HATCH = ENGRAVING.hatch!;

test("Engraving is the fourth look, after Swift, labelled and titled for its button", () => {
  assert.deepEqual(Object.keys(LOOKS).slice(0, 4), ["studio", "illustration", "swift", "engraving"]);
  assert.equal(ENGRAVING.label, "Engraving");
  assert.equal(ENGRAVING.title,
    "Engraving: ink hatching on paper, as an old scientific plate; the colours a light wash");
});

test("its paper is warm, its outline and occlusion on, and only it hatches", () => {
  const [r, g, b] = ENGRAVING.background.map((c) => c * 255);
  assert.ok(Math.abs(r - 0xf5) <= 1 && Math.abs(g - 0xf0) <= 1 && Math.abs(b - 0xe4) <= 1);
  assert.ok(r - b >= 6);
  assert.deepEqual(HATCH.paper, ENGRAVING.background);
  assert.equal(outlineOn(ENGRAVING, NO_MODIFIERS), true);
  assert.equal(shadowsOn(ENGRAVING, NO_MODIFIERS), true);
  for (const name of ["studio", "illustration", "swift"]) assert.equal(LOOKS[name].hatch, undefined);
  // The ink is near-black and warm; the thresholds fall, the first family appearing first.
  const [ir, , ib] = HATCH.ink;
  assert.ok(Math.max(...HATCH.ink) < 0.25 && ir > ib);
  assert.ok(HATCH.thresholds[0] > HATCH.thresholds[1] && HATCH.thresholds[1] > HATCH.thresholds[2]);
  assert.ok(HATCH.wash > 0 && HATCH.wash < 1 && HATCH.lighten >= 0 && HATCH.lighten < 1);
  // The modifiers keep the hatching, and the background modifier replaces the paper only around the figure.
  const white = applyModifiers(ENGRAVING, { ...NO_MODIFIERS, background: [1, 1, 1] }, LOOKS.studio);
  assert.deepEqual(white.background, [1, 1, 1]);
  assert.deepEqual(white.hatch, HATCH);
});

test("the spacing is the look's at 1080 lines, scaled with the frame's height", () => {
  assert.equal(hatchSpacing(HATCH, 1080), HATCH.spacing);
  assert.equal(hatchSpacing({ spacing: 6 }, 540), 3);
  assert.equal(hatchSpacing({ spacing: 6 }, 2160), 12);
  assert.ok(Math.abs(hatchSpacing(HATCH, 1200) / hatchSpacing(HATCH, 600) - 2) < 1e-12);
  // At 1200 × 900 the lines are a reader's, from 2.5 to 9 px apart.
  const at900 = hatchSpacing(HATCH, 900);
  assert.ok(at900 >= 2.5 && at900 <= 9);
});

test("the uniform carries the hatching, scaled, and is all 0 for the other looks", () => {
  assert.deepEqual([...hatchUniform(LOOKS.studio, 1080)], new Array(HATCH_FLOATS).fill(0));
  const u = hatchUniform(ENGRAVING, 540);
  assert.equal(u.length, HATCH_FLOATS);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  assert.ok(near(u[0], HATCH.spacing / 2));
  assert.ok(near(u[1], HATCH.ramp) && near(u[2], HATCH.wash) && near(u[3], HATCH.lighten));
  for (let i = 0; i < 3; i++) {
    assert.ok(near(u[4 + i], HATCH.thresholds[i]));
    assert.ok(near(u[8 + i], (HATCH.angles[i] * Math.PI) / 180));
    assert.ok(near(u[12 + i], HATCH.ink[i] ** 2.2));
    assert.ok(near(u[16 + i], HATCH.paper[i] ** 2.2));
    assert.ok(near(u[20 + i], HATCH.offsets[i]));
  }
  assert.equal(u[7], 1);
  assert.ok(near(u[11], HATCH.width));
});

test("`look engraving` answers `look · engraving`; help and the palette list it", () => {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const looks = Object.keys(LOOKS);
  const commands = new Commands();
  const changed: string[] = [];
  registerViewCommands(commands, { session, changeStyle: () => undefined, looks,
    changeLook: (name) => { changed.push(name); session.setLook(name); } });
  assert.deepEqual(commands.dispatch("look Engraving", "console"), { ok: true, text: "look · engraving" });
  assert.deepEqual(changed, ["engraving"]);
  assert.equal(session.look, "engraving");
  assert.equal(commands.describe("look"),
    "look studio|illustration|swift|engraving|clear|warm|night\nRenders the view with the look named.");
  const palette = defaultActions({ looks, skins: [] }).filter((a) => a.group === "Look").map((a) => a.line);
  assert.ok(palette.includes("look engraving"));
});

test("a session saves the look as `look engraving`", () => {
  const state: SessionState = { objects: [{ id: 1, name: "trypsin", visible: true, origin: { kind: "entry", entry:
    "trypsin" } }], style: DEFAULT_STYLE, rules: [], look: "engraving", modifiers: NO_MODIFIERS, selection: null,
  sets: [], poseRuleOf: () => null };
  const none = () => [];
  const lines = sessionLines({ session: state, docking: () => null, scenes: () => [],
    lines: { interactions: none, surface: none, labels: none, measures: none, fit: none, box: none, view: none,
      clip: () => clipSessionLines(null) } });
  assert.ok(lines.includes("look engraving"));
});
