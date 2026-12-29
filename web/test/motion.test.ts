import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/core/camera.ts";
import { type FrameKey, historyStep, MOTION_HISTORY } from "../src/core/motion.ts";

const key = (version: number, moves: number, occlusion: readonly number[] = [6, 1.7, 0.25]): FrameKey =>
  ({ version, moves, occlusion });

test("new targets start again", () => {
  assert.equal(historyStep(null, key(0, 0), true), "reset");
  assert.equal(historyStep(null, key(5, 5), false), "reset");
});

test("new occlusion parameters start again, whatever the camera did", () => {
  assert.equal(historyStep(key(3, 3), key(3, 3, [5, 1.7, 0.25]), true), "reset");
  assert.equal(historyStep(key(3, 3), key(3, 3, [6, 1.1, 0.25]), true), "reset");
  assert.equal(historyStep(key(3, 3), key(3, 3, [6, 1.7, 0.35]), true), "reset");
  assert.equal(historyStep(key(3, 3), key(4, 4, [6, 1.7, 0.3]), true), "reset");
  assert.equal(historyStep(key(3, 3), key(3, 3, [6, 1.7]), true), "reset");
});

test("the same version is still, carried or not", () => {
  assert.equal(historyStep(key(3, 3), key(3, 3), true), "still");
  assert.equal(historyStep(key(3, 3), key(3, 3), false), "still");
  assert.equal(historyStep(key(7, 2), key(7, 2), true), "still");
});

test("only the camera moved: moved when carried, else reset", () => {
  assert.equal(historyStep(key(3, 3), key(4, 4), true), "moved");
  assert.equal(historyStep(key(9, 2), key(12, 5), true), "moved");
  assert.equal(historyStep(key(3, 3), key(4, 4), false), "reset");
});

test("anything besides the camera changed: reset", () => {
  assert.equal(historyStep(key(3, 3), key(4, 3), true), "reset");
  assert.equal(historyStep(key(3, 3), key(6, 4), true), "reset");
  assert.equal(historyStep(key(3, 3), key(6, 4), false), "reset");
});

test("orbit bumps version and moves together; a bare version bump only the version", () => {
  const camera = new Camera();
  const before = key(camera.version, camera.moves);
  camera.orbit(6, 0, 720);
  assert.equal(camera.version, before.version + 1);
  assert.equal(camera.moves, before.moves + 1);
  assert.equal(historyStep(before, key(camera.version, camera.moves), true), "moved");
  const turned = key(camera.version, camera.moves);
  camera.version++;
  assert.equal(camera.version, turned.version + 1);
  assert.equal(camera.moves, turned.moves);
  assert.equal(historyStep(turned, key(camera.version, camera.moves), true), "reset");
});

test("every change the camera makes itself bumps moves with the version", () => {
  const camera = new Camera();
  const changes: (() => void)[] = [
    () => camera.orbit(10, 3, 500), () => camera.roll(0.2), () => camera.zoom(0.9), () => camera.pan(3, 4, 500),
    () => camera.setRotation([0, 0, 0, 1]), () => camera.setFront(5), () => camera.fit([0, 0, 0], [10, 10, 10]),
    () => camera.frame([0, 0, 0], [10, 10, 10], 16 / 9),
  ];
  for (const change of changes) {
    const version = camera.version, moves = camera.moves;
    change();
    assert.ok(camera.version > version);
    assert.equal(camera.version - version, camera.moves - moves);
  }
});

test("a moving view keeps one frame of history", () => {
  assert.equal(MOTION_HISTORY, 1);
});
