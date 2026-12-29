import assert from "node:assert/strict";
import { test } from "node:test";
import type { Context } from "../src/app/arrows.ts";
import type { Loaded } from "../src/app/content.ts";
import { type Caption, CAPTION_SCALE, captionPlace, captionSphere, drawCaption, orbitalCaption }
  from "../src/app/orbital_label.ts";
import { Camera } from "../src/core/camera.ts";
import { viewProjection } from "../src/core/labels.ts";
import { LOBE_LOOK } from "../src/core/lobes.ts";
import type { Vec3 } from "../src/core/math.ts";

const WIDTH = 800, HEIGHT = 640, WIDE = 90, HIGH = 22;
const CAPTION: Caption = { text: "HOMO ↑↓", center: [1, -2, 3], radius: 2.5 };

/** A camera on the caption's centre from this far, moved by `off` and turned. */
function camera(distance: number, rotation: [number, number, number, number] = [0, 0, 0, 1], off: Vec3 = [0, 0, 0]): Camera {
  const made = new Camera();
  made.target = CAPTION.center.map((v, k) => v + off[k]) as Vec3;
  made.distance = distance;
  made.setRotation(rotation);
  return made;
}
const place = (at: Camera, caption = CAPTION) => captionPlace(caption, at, WIDTH, HEIGHT, WIDE, HIGH);

/** The lowest that the points of the caption's sphere are seen, in pixels from the top. */
function lowest(at: Camera, { center, radius }: Caption): number {
  const project = viewProjection(at.view(), at.fovY, WIDTH, HEIGHT);
  let low = -Infinity;
  for (let i = 0; i <= 180; i++) {
    for (let j = 0; j < 360; j++) {
      const a = i * Math.PI / 180, b = j * Math.PI / 180;
      low = Math.max(low, project(center[0] + radius * Math.sin(a) * Math.cos(b), center[1] + radius * Math.cos(a),
        center[2] + radius * Math.sin(a) * Math.sin(b))[1]);
    }
  }
  return low;
}

test("the sphere is about the middle of the atoms' box, 1.5 Å past the farthest atom", () => {
  const { center, radius } = captionSphere([0, 0, 0, 4, 0, 0, 1, 2, 0], [[-1, -1, -1], [4, 2, 1]]);
  assert.deepEqual(center, [2, 1, 0]);
  assert.ok(Math.abs(radius - (Math.hypot(2, 1) + 1.5)) < 1e-12);
});

test("lobes that reach past the atoms along an axis take the sphere as far", () => {
  assert.equal(captionSphere([0, 0, 0], [[-1, -1, -1], [1, 1, 1]]).radius, 1.5);
  assert.equal(captionSphere([0, 0, 0], [[-1, -4, -1], [1, 1, 1]]).radius, 4);
  assert.equal(captionSphere([0, 0, 0], [[-1, -4, -1], [1, 1, 5]]).radius, 5);
});

test("the name is centred just under the sphere, wherever the camera sees it", () => {
  for (const at of [camera(14), camera(30), camera(16, [0, 0, 0, 1], [1, -0.5, 0]), camera(16, [0, 0, 0, 1], [0, 0.7, 2])]) {
    const [x, y] = place(at), under = lowest(at, CAPTION);
    const [middle] = viewProjection(at.view(), at.fovY, WIDTH, HEIGHT)(...CAPTION.center);
    assert.ok(Math.abs(x + WIDE / 2 - middle) < 1e-9);
    assert.ok(y > under && y < under + 0.5 * HIGH, `${y} is not just under ${under}`);
  }
});

test("it stays put as the molecule turns about its middle", () => {
  const before = place(camera(14));
  for (const turn of [[0.5, 0.5, 0.5, 0.5], [0, 0.7071068, 0, 0.7071068], [0.3, -0.1, 0.8, 0.2]] as const) {
    place(camera(14, [...turn])).forEach((v, k) => assert.ok(Math.abs(v - before[k]) < 0.01, `${v}, not ${before[k]}`));
  }
});

test("it is never outside the picture: near, inside the sphere, past it, or with the molecule out of sight", () => {
  for (const at of [camera(4), camera(2.5), camera(0.5), camera(5, [0, 0, 0, 1], [0, 0, 8]), camera(14, [0, 0, 0, 1], [40, 0, 0]),
    camera(14, [0, 0, 0, 1], [-40, 30, 0]), camera(14, [0, 0, 0, 1], [0, -30, 0])]) {
    const [x, y] = place(at);
    assert.ok(x > 2 && x + WIDE < WIDTH - 2 && y > 2 && y + HIGH < HEIGHT - 2, `${x} ${y}`);
  }
  assert.ok(Math.abs(place(camera(4))[0] + WIDE / 2 - WIDTH / 2) < 1e-6);
});

/** What is loaded, of two orbitals, the first drawn. */
function source() {
  const orbitals = [{ label: "HOMO", occupation: 2, energy: -0.5 }, { label: "LUMO", occupation: 0, energy: 0.1 }];
  const loaded = { scene: { positions: new Float32Array(3) }, bounds: [[-1, -1, -1], [1, 1, 1]],
    orbital: { data: { orbitals }, current: 0 } } as unknown as Loaded;
  return { loaded: loaded as Loaded | null, lobes: { ...LOBE_LOOK, label: true }, orbitalFrame: null as number | null,
    lobesDrawn: true };
}

test("the name is of the orbital whose lobes are drawn, and the same object until they change", () => {
  const opening = source(), caption = orbitalCaption(opening), first = caption();
  assert.deepEqual([first?.text, first?.center, first?.radius], ["HOMO ↑↓", [0, 0, 0], 1.5]);
  assert.equal(caption(), first);
  opening.loaded!.orbital!.current = 1; // once its lobes are drawn (showOrbital)
  assert.equal(caption()?.text, "LUMO");
  opening.loaded!.bounds = [[-3, -1, -1], [1, 1, 1]]; // another isovalue
  assert.equal(caption()?.radius, 3);
});

test("there is no name while it is off, at another frame than the orbitals', without its lobes or without an orbital", () => {
  const opening = source(), caption = orbitalCaption(opening);
  opening.lobesDrawn = false;
  assert.equal(caption(), null);
  opening.lobesDrawn = true;
  opening.orbitalFrame = 5;
  assert.equal(caption(), null);
  opening.orbitalFrame = null;
  assert.equal(caption()?.text, "HOMO ↑↓");
  opening.lobes = LOBE_LOOK;
  assert.equal(caption(), null);
  opening.lobes = { ...LOBE_LOOK, label: true };
  delete opening.loaded!.orbital;
  assert.equal(caption(), null);
  opening.loaded = null;
  assert.equal(caption(), null);
});

/** Draw the caption on a picture of this size: each text and set of arrows, how, in what ink and at what size of font. */
function drawn(width: number, height: number, dark: boolean) {
  const done: { how: string; ink: string; font: number; x: number }[] = [];
  let x = 0;
  const size = () => Number.parseFloat(context.font);
  const note = (how: string, ink: string) => done.push({ how, ink, font: size(), x });
  const context = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, beginPath: () => undefined, closePath: () => undefined,
    lineTo: () => undefined, moveTo: (at: number) => { x = at; },
    fill: () => note("fill", context.fillStyle), stroke: () => note("stroke", context.strokeStyle),
    fillText: (_: string, at: number) => { x = at; note("fill", context.fillStyle); },
    strokeText: (_: string, at: number) => { x = at; note("stroke", context.strokeStyle); },
    measureText: (text: string) => ({ width: 0.6 * size() * text.length }) };
  drawCaption(context as unknown as Context, CAPTION, camera(14), width, height, { family: "Sans", fontPx: 10, lineWidth: 2, dark });
  return { done, lineWidth: context.lineWidth };
}

test("it is written at 2.2 times the labels' size, all its halo under all its ink, light over a dark background", () => {
  const { done, lineWidth } = drawn(WIDTH, HEIGHT, false);
  assert.deepEqual(done.map(({ how }) => how), ["stroke", "stroke", "fill", "fill"]);
  assert.ok(done.every(({ font }) => font === 10 * CAPTION_SCALE));
  assert.equal(lineWidth, 2 * CAPTION_SCALE);
  assert.deepEqual(new Set(done.map(({ ink }) => ink)), new Set(["rgba(255, 255, 255, 0.9)", "#1b1b1b"]));
  assert.deepEqual(new Set(drawn(WIDTH, HEIGHT, true).done.map(({ ink }) => ink)), new Set(["rgba(0, 0, 0, 0.85)", "#f2f2f2"]));
});

test("in a picture without room for it, it is smaller", () => {
  for (const [width, height] of [[64, 48], [16, 16], [400, 16]]) {
    const { done } = drawn(width, height, false), [{ font }] = done;
    assert.ok(font > 0 && font < 22 && font <= height && done.every(({ x }) => x >= 0 && x < width), `${width}×${height}`);
  }
});
