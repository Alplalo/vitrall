import assert from "node:assert/strict";
import { test } from "node:test";
import { arrowsPath, arrowsWidth, type Context, drawWords } from "../src/app/arrows.ts";

/** A context that keeps the paths' points, and what is written, filled and stroked, in order; each character is 5 wide. */
function recorder() {
  let path: [number, number][][] = [];
  const done: [string, ...unknown[]][] = [];
  const context = {
    beginPath: () => { path = []; },
    moveTo: (x: number, y: number) => { path.push([[x, y]]); },
    lineTo: (x: number, y: number) => { path.at(-1)!.push([x, y]); },
    closePath: () => undefined,
    fill: () => { done.push(["fill", path.length]); },
    stroke: () => { done.push(["stroke", path.length]); },
    fillText: (text: string, x: number, y: number) => { done.push(["fillText", text, x, y]); },
    strokeText: (text: string, x: number, y: number) => { done.push(["strokeText", text, x, y]); },
    measureText: (text: string) => ({ width: 5 * text.length }),
  } as unknown as Context;
  return { context, done, path: () => path };
}

const range = (values: number[]) => [Math.min(...values), Math.max(...values)];
const near = (a: number[], b: number[]) => a.forEach((v, k) => assert.ok(Math.abs(v - b[k]) < 1e-9, `${a} is not ${b}`));

test("each arrow is as high as asked, centred, with its head's point up or down, apart from the next", () => {
  const { context, path } = recorder();
  arrowsPath(context, "↑↓", 10, 50, 20);
  assert.equal(path().length, 2);
  for (const arrow of path()) near(range(arrow.map(([, y]) => y)), [40, 60]);
  const [up, down] = path().map((arrow) => arrow[0]); // the point, first
  assert.deepEqual([up[1], down[1]], [40, 60]);
  const sides = path().map((arrow) => range(arrow.map(([x]) => x)));
  near([sides[0][0], sides[1][1]], [10, 10 + arrowsWidth("↑↓", 20)]);
  assert.ok(sides[0][1] < sides[1][0]);
  near(sides.map(([a, b]) => (a + b) / 2), [up[0], down[0]]); // each the same on its left and its right
});

test("one arrow is the first of two, and none is nothing", () => {
  const { context, path } = recorder();
  arrowsPath(context, "↓", 0, 0, 10);
  assert.equal(path().length, 1);
  arrowsPath(context, "", 0, 0, 10);
  assert.equal(path().length, 0);
  assert.equal(arrowsWidth("", 10), 0);
  assert.ok(arrowsWidth("↑", 10) < arrowsWidth("↑↓", 10));
});

test("words with arrows among them are written one after another, the arrows as shapes", () => {
  const { context, done } = recorder(), size = { font: 10, arrow: 10 }, two = arrowsWidth("↑↓", 10);
  assert.equal(drawWords(context, "HOMO ↑↓ x", 3, 40, size, "fill"), 25 + two + 10);
  assert.deepEqual(done, [["fillText", "HOMO ", 3, 40], ["fill", 2], ["fillText", " x", 28 + two, 40]]);
  done.length = 0;
  drawWords(context, "a ↑", 0, 0, size, "stroke");
  assert.deepEqual(done, [["strokeText", "a ", 0, 0], ["stroke", 1]]);
  done.length = 0;
  assert.equal(drawWords(context, "a ↑", 7, 0, size, null), 10 + arrowsWidth("↑", 10));
  assert.deepEqual(done, []);
});
