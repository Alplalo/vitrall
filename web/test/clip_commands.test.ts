import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { build, DEFAULT_STYLE } from "../src/core/palette.ts";
import type { Scene } from "../src/core/scene.ts";
import { parseSelection, SelectionError } from "../src/core/select.ts";
import { CLIP_LIMIT, CLIP_MARGIN, clipFront, clipSessionLines, cutText, registerClipCommands }
  from "../src/session/clip_commands.ts";
import { Commands } from "../src/session/commands.ts";
import { Session } from "../src/session/session.ts";

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: ALA 1, protein; 2: WAT 2, water (hidden in the default style); 3-4: UNL 3, the ligand (a carbon, an oxygen). */
function sample(): Scene {
  const atoms: [string, string, number, number, string, [number, number, number]][] = [
    ["N", "ALA", 1, 7, "protein", [0, 0, 0]],
    ["CA", "ALA", 1, 6, "protein", [1, 0, 0]],
    ["O", "WAT", 2, 8, "water", [0, 0, 9]],
    ["C1", "UNL", 3, 6, "ligand", [0, 3, 0]],
    ["O1", "UNL", 3, 8, "ligand", [0, 4, 2]],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const residues: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) residues.push(a[2]);
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 0, residues: residues.length,
      bounds: [[0, 0, 0], [1, 4, 9]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: ["A"] }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((a) => a[5])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array(0),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(residues.map((_, r) => residueTable.indexOf(atoms[residueIndex.indexOf(r)][1]))),
    residueChains: new Uint16Array(residues.length),
    residueNumbers: new Int32Array(residues),
  };
}

/** clip over a Session with the sample installed, drawn as build() gives it; a camera looking at (0, 1, 0). */
function setUp() {
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const scene = sample();
  session.install(scene);
  const camera = new Camera();
  camera.target = [0, 1, 0];
  const drawn = build(scene, session.style).atoms;
  const commands = new Commands();
  registerClipCommands(commands, { session, camera, drawnAtoms: () => drawn });
  return { session, scene, camera, drawn, commands, run: (line: string) => commands.dispatch(line, "console") };
}

test("clip SEL: the largest distance of its atoms from the target, plus their drawn radius, plus 1.5 Å", () => {
  const { camera, drawn, run } = setUp();
  const r3 = drawn[3 * 4 + 3], r4 = drawn[4 * 4 + 3];
  assert.ok(r3 > 0 && r4 > 0);
  // The ligand: its carbon 2 Å from the target, its oxygen √13 Å.
  const expected = Math.max(2 + r3, Math.sqrt(13) + r4) + 1.5;
  const result = run("clip resn UNL");
  assert.deepEqual(result, { ok: true, text: `clip · ${expected.toFixed(1)} Å in front of the centre` });
  assert.ok(Math.abs(camera.front! - expected) < 1e-5, `front ${camera.front}`);
  // A hidden atom (the water) counts by its distance alone.
  assert.equal(drawn[2 * 4 + 3], 0);
  run("clip water");
  assert.ok(Math.abs(camera.front! - (Math.hypot(0, 1, 9) + CLIP_MARGIN)) < 1e-5);
  // The whole selection lies within the plane's distance of the target, whichever way the camera turns.
  assert.equal(clipFront([0, 0, 0, 3, 4, 0], [0, 0, 0, 1, 3, 4, 0, 0.5], [1, 1], [0, 0, 0]), 5 + 0.5 + 1.5);
  assert.equal(clipFront([0, 0, 0, 3, 4, 0], [0, 0, 0, 1, 3, 4, 0, 0.5], [1, 0], [0, 0, 0]), 1 + 1.5);
});

test("what the plane cuts of the selection: its atoms drawn whose centres are before it, as the camera is turned", () => {
  const { session, scene, camera, drawn, run } = setUp();
  const host = { session, drawnAtoms: () => drawn };
  const select = (text: string, mask: number[]) => {
    const atoms = mask.filter((v) => v).length;
    session.setSelection({ scene, mask: new Uint8Array(mask), atoms, residues: 1, text });
  };
  run("clip 1");
  assert.equal(cutText(host, camera), null); // nothing is selected
  select("resn UNL", [0, 0, 0, 1, 1]); // at z 0 and 2, the eye looking down −z
  assert.equal(cutText(host, camera), "clip cuts 1 of the 2 atoms selected");
  run("clip 2.5"); // the oxygen's ball reaches beyond it, its centre does not
  assert.equal(cutText(host, camera), null);
  run("clip off");
  assert.equal(cutText(host, camera), null);
  run("clip 1");
  // Seen along y, from above: the ligand's atoms are 2 and 3 Å in front of the target; from behind, none is.
  camera.setRotation([Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  assert.equal(cutText(host, camera), "clip cuts 2 of the 2 atoms selected");
  camera.setRotation([0, 1, 0, 0]);
  assert.equal(cutText(host, camera), null);
  camera.setRotation([0, 0, 0, 1]);
  // The water, hidden, is selected and lacks nothing of the picture; where the atoms are now counts.
  select("all", [1, 1, 1, 1, 1]);
  assert.equal(cutText(host, camera), "clip cuts 1 of the 5 atoms selected");
  scene.positions[3 * 3 + 2] = 5;
  assert.equal(cutText(host, camera), "clip cuts 2 of the 5 atoms selected");
  select("name C1", [0, 0, 0, 1, 0]);
  assert.equal(cutText(host, camera), "clip cuts 1 of the 1 atom selected");
});

test("clip selected uses the saved selection; clip D sets the distance; clip off removes the plane", () => {
  const { session, scene, camera, run } = setUp();
  assert.deepEqual(run("clip selected"), { ok: false, position: 5, message: "there is no selection" });
  const mask = new Uint8Array([0, 0, 0, 1, 0]);
  session.setSelection({ scene, mask, atoms: 1, residues: 1, text: "name C1" });
  assert.equal(run("clip selected")?.ok, true);
  assert.ok(Math.abs(camera.front! - clipFront(scene.positions, build(scene, session.style).atoms, mask,
    camera.target)) < 1e-6);
  const version = camera.version;
  assert.deepEqual(run("clip 7.25"), { ok: true, text: "clip · 7.3 Å in front of the centre" });
  assert.equal(camera.front, 7.25);
  assert.ok(camera.version > version);
  assert.deepEqual(run("  CLIP   -100 "), { ok: true, text: "clip · -100.0 Å in front of the centre" });
  assert.equal(camera.front, -100);
  assert.deepEqual(run("clip 100"), { ok: true, text: "clip · 100.0 Å in front of the centre" });
  assert.deepEqual(run("clip 0"), { ok: true, text: "clip · 0.0 Å in front of the centre" });
  assert.equal(camera.front, 0);
  assert.deepEqual(run("clip off"), { ok: true, text: "clip · off" });
  assert.equal(camera.front, null);
  assert.deepEqual(run("clip OFF"), { ok: true, text: "clip · off" });
});

test("clip alone answers the plane, as setting it does, and changes nothing", () => {
  const { camera, run } = setUp();
  assert.deepEqual(run("clip"), { ok: true, text: "clip · off" });
  assert.deepEqual(run("  CLIP  "), { ok: true, text: "clip · off" });
  assert.equal(camera.front, null);
  run("clip 7.25");
  const version = camera.version;
  assert.deepEqual(run("clip"), { ok: true, text: "clip · 7.3 Å in front of the centre" });
  assert.equal(camera.front, 7.25);
  assert.equal(camera.version, version);
  run("clip -3");
  assert.deepEqual(run("clip"), { ok: true, text: "clip · -3.0 Å in front of the centre" });
  run("clip off");
  assert.deepEqual(run("clip"), { ok: true, text: "clip · off" });
  // With no scene shown too.
  const empty = new Commands();
  const other = new Camera();
  other.setFront(2);
  registerClipCommands(empty, { session: new Session({ ...DEFAULT_STYLE }, "studio"), camera: other,
    drawnAtoms: () => new Float32Array(0) });
  assert.deepEqual(empty.dispatch("clip", "console"), { ok: true, text: "clip · 2.0 Å in front of the centre" });
});

test("clip refuses a selection that does not parse or selects nothing, a distance out of range", () => {
  const { camera, run } = setUp();
  camera.setFront(3);
  const error = (() => {
    try {
      parseSelection("(");
    } catch (e) {
      if (e instanceof SelectionError) return e;
    }
    throw new Error("'(' parses");
  })();
  for (const [line, position, message] of [
    ["clip (", 5 + error.position, error.message],
    ["clip resn XYZ", 5, "'resn XYZ' selects no atoms"],
    ["clip 200", 5, "a distance is −100 to 100 Å"],
    ["clip -200", 5, "a distance is −100 to 100 Å"],
    ["clip  100.01", 6, "a distance is −100 to 100 Å"],
  ] as [string, number, string][]) {
    assert.deepEqual(run(line), { ok: false, position, message }, line);
  }
  assert.equal(run("clip 5x")?.ok, false);
  // Nothing refused touched the plane.
  assert.equal(camera.front, 3);
  // No scene shown.
  const empty = new Commands();
  registerClipCommands(empty, { session: new Session({ ...DEFAULT_STYLE }, "studio"), camera: new Camera(),
    drawnAtoms: () => new Float32Array(0) });
  assert.deepEqual(empty.dispatch("clip all", "console"), { ok: false, position: 0, message: "no scene is shown" });
});

test("session lines: 'clip D' to three decimals, none without a plane; beyond 100 a comment, not restored", () => {
  const { session, scene, camera, run } = setUp();
  assert.deepEqual(clipSessionLines(camera.front), []);
  // D to three decimals, trailing zeros dropped, never -0.
  for (const [front, line] of [[7.25, "clip 7.25"], [-100, "clip -100"], [100, "clip 100"], [0, "clip 0"],
    [-0.0001, "clip 0"], [12.34567, "clip 12.346"], [-3.1, "clip -3.1"]] as [number, string][]) {
    assert.deepEqual(clipSessionLines(front), [line], String(front));
  }
  run("clip 7.25");
  assert.deepEqual(clipSessionLines(camera.front), ["clip 7.25"]);
  run("clip off");
  assert.deepEqual(clipSessionLines(camera.front), []);
  // A plane set from a `selected` operand is written as its distance: the line, given again, sets the same plane
  // whatever is selected then.
  session.setSelection({ scene, mask: new Uint8Array([0, 0, 0, 1, 0]), atoms: 1, residues: 1, text: "name C1" });
  assert.equal(run("clip selected")?.ok, true);
  const near = camera.front!;
  const [line] = clipSessionLines(near);
  assert.equal(line, `clip ${Number(near.toFixed(3))}`);
  session.setSelection({ scene, mask: new Uint8Array([0, 0, 1, 0, 0]), atoms: 1, residues: 1, text: "resn WAT" });
  run("clip off");
  assert.equal(run(line)?.ok, true);
  assert.ok(Math.abs(camera.front! - near) <= 0.0005, `${camera.front} for ${near}`);
  // Beyond clip's range (|D| above 100, as `clip SEL` may set it far from the target): the comment line, which
  // `clip D` would refuse.
  assert.deepEqual(clipSessionLines(100.5), ["# clip 100.5: beyond clip's range, not restored"]);
  assert.deepEqual(clipSessionLines(-250.25), ["# clip -250.25: beyond clip's range, not restored"]);
  session.setSelection({ scene, mask: new Uint8Array([0, 0, 0, 1, 0]), atoms: 1, residues: 1, text: "name C1" });
  camera.target = [0, -200, 0];
  assert.equal(run("clip selected")?.ok, true);
  const far = camera.front!;
  assert.ok(far > CLIP_LIMIT, String(far));
  assert.deepEqual(clipSessionLines(far), [`# clip ${Number(far.toFixed(3))}: beyond clip's range, not restored`]);
  assert.deepEqual(run(`clip ${Number(far.toFixed(3))}`),
    { ok: false, position: 5, message: "a distance is −100 to 100 Å" });
});
