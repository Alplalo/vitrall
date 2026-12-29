// The colours of an object's pane of glass (session/glass.ts), from those of its atoms in the buffer drawn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { glassColours } from "../src/session/glass.ts";

const RED = 0xff0000cc, GREEN = 0xff00cc00, BLUE = 0xffcc0000, WHITE = 0xffffffff;
const [red, green, blue] = ["rgb(204, 0, 0)", "rgb(0, 204, 0)", "rgb(0, 0, 204)"];

/** The panes of objects whose atoms have these colours, each [colour, how many], all carbons. */
function panes(...objects: [number, number][][]): string[][] {
  const colors: number[] = [], owners: number[] = [];
  objects.forEach((parts, k) => parts.forEach(([colour, n]) => {
    for (let i = 0; i < n; i++) {
      colors.push(colour);
      owners.push(k);
    }
  }));
  return glassColours(Uint32Array.from(colors), Uint16Array.from(owners), new Uint8Array(colors.length).fill(6), objects.length);
}

test("one colour, or up to three, the commonest first", () => {
  assert.deepEqual(panes([[RED, 5]]), [[red]]);
  assert.deepEqual(panes([[RED, 20], [GREEN, 50], [BLUE, 30]]), [[green, blue, red]]);
  assert.deepEqual(panes([[RED, 30], [GREEN, 40], [BLUE, 20], [WHITE, 10]]), [[green, red, blue]]);
  // Counted wherever the atoms are, not by runs.
  assert.deepEqual(panes([[RED, 3], [GREEN, 4], [RED, 3]]), [[red, green]]);
});

test("a colour of less than 4% of the object's atoms is left out, one of 4% is not", () => {
  assert.deepEqual(panes([[RED, 97], [GREEN, 3]]), [[red]]);
  assert.deepEqual(panes([[RED, 96], [GREEN, 4]]), [[red, green]]);
});

test("each object has its own, of its own atoms, wherever they are among the others'", () => {
  assert.deepEqual(panes([[RED, 10]], [[GREEN, 1]]), [[red], [green]]);
  assert.deepEqual(glassColours([RED, GREEN, RED, GREEN], [0, 1, 0, 1], [6, 6, 6, 6], 3), [[red], [green], []]);
});

test("the selection's bit, in the high byte, is no colour", () => {
  assert.deepEqual(panes([[RED, 5], [(RED & 0xffffff) | 0x40000000, 5]]), [[red]]);
});

test("of more than twelve colours, five are taken along the object's atoms, its carbons when it has any", () => {
  const steps = (n: number) => Array.from({ length: n }, (_, k): [number, number] => [0xff000000 + k + 1, 1]);
  const said = (...reds: number[]) => reds.map((r) => `rgb(${r}, 0, 0)`);
  assert.deepEqual(panes(steps(12))[0].length, 3);
  assert.deepEqual(panes(steps(20)), [said(3, 7, 11, 15, 19)]);
  // An oxygen after each carbon, in its own colour: a rainbow's carbons say it.
  const colors = steps(20).flatMap(([c]) => [c, BLUE]), elements = colors.map((_, i) => (i % 2 ? 8 : 6));
  assert.deepEqual(glassColours(colors, colors.map(() => 0), elements, 1), [said(3, 7, 11, 15, 19)]);
});

test("no colour is made up: none for a buffer of other atoms", () => {
  assert.deepEqual(glassColours([RED, RED], [0, 0, 0], [6, 6, 6], 1), [[]]);
});
