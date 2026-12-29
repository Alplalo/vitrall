import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { type Vec3, transformPoint } from "../src/core/math.ts";
import { Commands } from "../src/session/commands.ts";
import { boundsReach, drawnAtomBounds, pointsReach, registerViewLine, viewAnswer, viewSessionLines }
  from "../src/session/view_line.ts";

/** A Commands with only `view`, over a camera of its own; `reach` how far what is drawn reaches from a point. */
function viewCommand(camera = new Camera(), reach: (target: Vec3) => number = () => 0) {
  const commands = new Commands();
  registerViewLine(commands, { camera, reach });
  return { camera, run: (line: string) => commands.dispatch(line, "console") };
}

/** The numbers of an answer, in order. */
const numbers = (text: string) => (text.match(/-?\d+\.\d+/g) ?? []).map(Number);

test("view alone answers the target, the rotation normalised with w non-negative, and the distance", () => {
  const { camera, run } = viewCommand();
  camera.target = [1.23456, -2, 30.0004];
  camera.rotation = [0, 0, -2, -2]; // not normalised, w negative
  camera.distance = 47.125;
  assert.deepEqual(run("view"), { ok: true, text: "view · 1.235 -2.000 30.000 · 0.00000 0.00000 0.70711 0.70711 · 47.13" });
  assert.match(viewAnswer(new Camera()), /^view · 0\.000 0\.000 0\.000 · 0\.00000 0\.00000 0\.00000 1\.00000 · 50\.00$/);
  // A tiny negative is never written as -0.
  camera.target = [-0.0001, 0, 0];
  camera.rotation = [-0.000001, 0, 0, 1];
  assert.equal(viewAnswer(camera), "view · 0.000 0.000 0.000 · 0.00000 0.00000 0.00000 1.00000 · 47.13");
});

test("view with eight numbers sets target, rotation (normalised) and distance exactly, and answers the camera", () => {
  const { camera, run } = viewCommand();
  const version = camera.version;
  const result = run("view 1.5 -2.25 3 0 0 0 2 12.5");
  assert.deepEqual(result, { ok: true, text: "view · 1.500 -2.250 3.000 · 0.00000 0.00000 0.00000 1.00000 · 12.50" });
  assert.deepEqual(camera.target, [1.5, -2.25, 3]);
  assert.deepEqual(camera.rotation, [0, 0, 0, 1]);
  assert.equal(camera.distance, 12.5);
  assert.ok(camera.version > version, "the camera's version is bumped, so the view is drawn again");
});

test("the answer pasted back sets the same camera, and answers the same numbers", () => {
  const { camera, run } = viewCommand();
  camera.target = [12.3456, -7.891, 0.5];
  camera.orbit(130, -45, 600);
  camera.roll(2.1);
  camera.distance = 83.4567;
  const said = run("view");
  assert.ok(said?.ok);
  const other = viewCommand();
  other.camera.orbit(-300, 20, 600);
  const again = other.run(said.text);
  assert.ok(again?.ok);
  const [given, got] = [numbers(said.text), numbers(again.text)];
  assert.equal(got.length, 8);
  const tolerance = [0.0015, 0.0015, 0.0015, 0.00003, 0.00003, 0.00003, 0.00003, 0.015];
  given.forEach((g, k) => assert.ok(Math.abs(g - got[k]) <= tolerance[k], `${said.text} → ${again.text}`));
  // And it holds: asked again, it answers what it was set to.
  assert.deepEqual(other.run("view"), again);
});

test("a session's view line, written then dispatched, answers exactly as the camera saved", () => {
  // Non-trivial rotations (each component in play), targets and distances, w negative among them.
  const cases: [Vec3, number, number, number, number][] = [
    [[12.3456789, -7.891234, 0.5000004], 130, -45, 2.1, 83.4567891],
    [[-0.0123456, 1234.5678912, -98.7654321], -300, 20, -0.7, 7.0000049],
    [[3.14159265, 2.71828182, -1.41421356], 47, 311, 3.9, 0.12345678],
  ];
  for (const [target, dx, dy, roll, distance] of cases) {
    const { camera, run } = viewCommand();
    camera.target = target;
    camera.orbit(dx, dy, 600);
    camera.roll(roll);
    camera.distance = distance;
    const said = run("view");
    assert.ok(said?.ok);
    const lines = viewSessionLines(camera);
    assert.equal(lines.length, 1);
    // The line: eight numbers at full precision, no exponent, no separators.
    assert.match(lines[0], /^view( -?\d+(\.\d+)?){7} \d+(\.\d+)?$/);
    const written = lines[0].split(" ").slice(1).map(Number);
    const [x, y, z, w] = camera.rotation;
    const length = Math.hypot(x, y, z, w), sign = w < 0 ? -1 : 1;
    assert.deepEqual(written, [...camera.target, ...[x, y, z, w].map((c) => (sign * c) / length), camera.distance]);
    const other = viewCommand();
    other.camera.orbit(-30, 70, 600);
    assert.deepEqual(other.run(lines[0]), said, lines[0]);
    assert.deepEqual(other.run("view"), said); // and it holds
  }
  // Normalised, w made non-negative, no negative zero, no exponent; a positive distance never written below 0.01.
  const camera = new Camera();
  camera.target = [-0.0000001, 1.5e-7, 2];
  camera.rotation = [-0, 0, -2, -2];
  camera.distance = 0.001;
  const half = String(2 / Math.hypot(2, 2));
  assert.deepEqual(viewSessionLines(camera), [`view -0.0000001 0.00000015 2 0 0 ${half} ${half} 0.01`]);
  camera.target = [1.25e-12, -3e21, 123456.789];
  assert.equal(viewSessionLines(camera)[0].split(" ").slice(1, 4).join(" "),
    `0.00000000000125 -3${"0".repeat(21)} 123456.789`);
});

test("a session's view line at full precision: orbit(6, 109, 600) replayed answers the same", () => {
  // The case review found: a line at fixed decimals (six and eight) could answer otherwise when replayed.
  const { camera, run } = viewCommand();
  camera.orbit(6, 109, 600);
  const said = run("view");
  assert.ok(said?.ok);
  const [line] = viewSessionLines(camera);
  const other = viewCommand();
  assert.deepEqual(other.run(line), said, line);
  assert.deepEqual(other.run("view"), said);
});

test("the separators are skipped: the answer is a line view takes", () => {
  const { camera, run } = viewCommand();
  assert.deepEqual(run("view · 1 2 3 · 0 0 0 1 · 20"), run("view 1 2 3 0 0 0 1 20"));
  assert.deepEqual(camera.target, [1, 2, 3]);
  assert.equal(camera.distance, 20);
  assert.deepEqual(run("  view   1 2 3  ·  0.0 0 0 1 · · 20  "), { ok: true, text: "view · 1.000 2.000 3.000 · 0.00000 0.00000 0.00000 1.00000 · 20.00" });
});

test("refusals: a wrong count, a zero rotation, a distance not above 0, values out of range, at the number", () => {
  const { camera, run } = viewCommand();
  const count = "'view' takes X Y Z QX QY QZ QW D, or nothing";
  const range = "out of range: at most 1000000 Å";
  assert.deepEqual(run("view 1 2 3"), { ok: false, position: 10, message: count });
  assert.deepEqual(run("view 1 2 3 0 0 0 1 5 9"), { ok: false, position: 21, message: count });
  assert.deepEqual(run("view 1 2 3 0 0 0 one 5"), { ok: false, position: 17, message: count });
  assert.deepEqual(run("view 0 0 0 0 0 0 0 50"), { ok: false, position: 11, message: "a rotation of zero length" });
  assert.deepEqual(run("view 0 0 0 0 0 0 1 -5"), { ok: false, position: 19, message: "the distance must be above 0" });
  assert.deepEqual(run("view 0 0 0 0 0 0 1 0"), { ok: false, position: 19, message: "the distance must be above 0" });
  assert.deepEqual(run("view 1000001 0 0 0 0 0 1 5"), { ok: false, position: 5, message: range });
  assert.deepEqual(run("view 0 -2000000 0 0 0 0 1 5"), { ok: false, position: 7, message: range });
  assert.deepEqual(run("view 0 0 1000000.5 0 0 0 1 5"), { ok: false, position: 9, message: range });
  assert.deepEqual(run("view 0 0 0 0 0 0 1 1000001"), { ok: false, position: 19, message: range });
  // Nothing refused changed the camera.
  assert.deepEqual([camera.target, camera.rotation, camera.distance], [[0, 0, 0], [0, 0, 0, 1], 50]);
  // At most 1 000 000 Å is taken, and answered without an exponent.
  assert.deepEqual(run("view -1000000 0 0 0 0 0 1 1000000"),
    { ok: true, text: "view · -1000000.000 0.000 0.000 · 0.00000 0.00000 0.00000 1.00000 · 1000000.00" });
});

test("view keeps the front clipping plane as it is", () => {
  const { camera, run } = viewCommand();
  camera.setFront(4.5);
  assert.ok(run("view 1 2 3 0.5 0.5 0.5 0.5 30")?.ok);
  assert.equal(camera.front, 4.5);
  camera.setFront(null);
  assert.ok(run("view 1 2 3 0 0 0 1 30")?.ok);
  assert.equal(camera.front, null);
  assert.ok(run("view")?.ok);
  assert.equal(camera.front, null);
});

test("the reach: the farthest corner of bounds, or point, from the target; empty bounds reach nothing", () => {
  assert.equal(boundsReach([0, 0, 0], [[-3, -4, 0], [3, 4, 0]]), 5);
  assert.equal(boundsReach([3, 4, 0], [[-3, -4, 0], [3, 4, 0]]), 10);
  assert.equal(boundsReach([0, 0, 0], [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]), 0);
  assert.equal(pointsReach([1, 0, 0], new Float32Array([1, 0, 0, 1, 2, 0, -2, 0, 4])), 5);
  assert.equal(pointsReach([0, 0, 0], []), 0);
});

test("set from a line, the clipping extent is computed afresh from the new target: the same line, the same planes", () => {
  // An elongated molecule along z, its bounds what is drawn.
  const bounds: [Vec3, Vec3] = [[-10, -10, -20], [10, 10, 20]];
  const camera = new Camera();
  const asked: Vec3[] = [];
  const { run } = viewCommand(camera, (target) => { asked.push([...target]); return boundsReach(target, bounds); });
  const depth = (p: Vec3) => -transformPoint(camera.view(), p)[2];
  const saved = "view 0 0 0 0 1 0 0 65";
  assert.ok(run(saved)?.ok);
  assert.deepEqual(asked, [[0, 0, 0]], "reach is asked from the new target once the line sets the camera");
  const planes = camera.clip();
  assert.equal(camera.extent, Math.hypot(10, 10, 20));
  assert.ok(run("view")?.ok);
  assert.equal(asked.length, 1, "view alone asks nothing");
  // To one end and back: the extent, and so the planes, are those of the first time.
  assert.ok(run("view 0 0 20 0 1 0 0 65")?.ok);
  assert.equal(camera.extent, Math.hypot(10, 10, 40));
  assert.ok(run(saved)?.ok);
  assert.equal(camera.extent, Math.hypot(10, 10, 20));
  assert.deepEqual(camera.clip(), planes);
  // Whatever framing came before, a larger one included, and nothing drawn is cut.
  camera.frame([-500, -500, -500], [500, 500, 500], 1);
  assert.ok(run(saved)?.ok);
  assert.deepEqual(camera.clip(), planes);
  for (let i = 0; i < 8; i++) {
    const corner: Vec3 = [i & 1 ? 10 : -10, i & 2 ? 10 : -10, i & 4 ? 20 : -20];
    const d = depth(corner);
    assert.ok(d > planes[0] && d < planes[1], `corner ${corner} inside the planes`);
  }
  // Nothing drawn: the smallest extent, whatever the extent before, so the same line gives the same planes.
  const empty = viewCommand(new Camera(), () => 0);
  empty.camera.extent = 7;
  assert.ok(empty.run(saved)?.ok);
  const emptyPlanes = empty.camera.clip();
  assert.equal(empty.camera.extent, 1);
  empty.camera.extent = 25;
  assert.ok(empty.run(saved)?.ok);
  assert.equal(empty.camera.extent, 1);
  assert.deepEqual(empty.camera.clip(), emptyPlanes);
});

test("the atoms' bounds take in the atoms drawn only: a hidden one, far off, widens nothing", () => {
  // A ligand near the origin, drawn; an atom at x = 100 Å, hidden (radius 0).
  const positions = new Float32Array([1, 0, 0, -1, 0, 0, 0, 2, 0, 100, 0, 0]);
  const radii = new Float32Array([0, 0, 0, 1.5, 0, 0, 0, 1.5, 0, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(drawnAtomBounds(positions, radii), [[-2.5, -1.5, -1.5], [2.5, 3, 1.5]]);
  assert.ok(boundsReach([0, 0, 0], drawnAtomBounds(positions, radii)) < 5);
  // Nothing drawn: empty bounds, which reach nothing.
  assert.equal(boundsReach([0, 0, 0], drawnAtomBounds(positions, new Float32Array(16))), 0);
  // Through view: the extent is the ligand's, not the hidden atom's.
  const { camera, run } = viewCommand(new Camera(), (target) => boundsReach(target, drawnAtomBounds(positions, radii)));
  assert.ok(run("view 0 0 0 0 0 0 1 65")?.ok);
  assert.ok(camera.extent < 5, `extent ${camera.extent}`);
});

test("a rotation of huge (or tiny) finite components is normalised, and its answer is a line view takes", () => {
  const { camera, run } = viewCommand();
  const huge = `17${"0".repeat(307)}`;
  const said = run(`view 0 0 0 ${huge} ${huge} 0 0 50`);
  assert.deepEqual(said, { ok: true, text: "view · 0.000 0.000 0.000 · 0.70711 0.70711 0.00000 0.00000 · 50.00" });
  assert.ok(said?.ok && run(said.text)?.ok);
  assert.ok(Math.abs(Math.hypot(...camera.rotation) - 1) < 1e-12);
  assert.deepEqual(run("view 0 0 0 0 0 1e-200 0 50"),
    { ok: false, position: 15, message: "'view' takes X Y Z QX QY QZ QW D, or nothing" });
  assert.deepEqual(run(`view 0 0 0 0 0 0.${"0".repeat(200)}1 0 50`),
    { ok: true, text: "view · 0.000 0.000 0.000 · 0.00000 0.00000 1.00000 0.00000 · 50.00" });
});

test("a distance above 0 is never answered 0.00, so the answer is always a line view takes", () => {
  const { camera, run } = viewCommand();
  const said = run("view 0 0 0 0 0 0 1 0.004");
  assert.deepEqual(said, { ok: true, text: "view · 0.000 0.000 0.000 · 0.00000 0.00000 0.00000 1.00000 · 0.01" });
  assert.equal(camera.distance, 0.004, "the distance given is kept exactly");
  assert.ok(said?.ok && run(said.text)?.ok);
  assert.equal(camera.distance, 0.01);
});
