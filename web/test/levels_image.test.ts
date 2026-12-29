import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { levelsImage } from "../src/app/levels_image.ts";
import { levelColumns } from "../src/core/levels.ts";

/** For the test's length, canvases that keep what is written and filled on them, in the panel's pixels. */
function canvases(t: TestContext) {
  const made: Canvas[] = [];
  class Canvas {
    width: number;
    height: number;
    scale = 1;
    readonly texts: { text: string; x: number; y: number }[] = [];
    readonly boxes: { color: string; x: number; y: number; width: number; height: number }[] = [];
    readonly arrows: { tip: [number, number]; up: boolean; left: number; right: number }[] = [];
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      made.push(this);
    }
    getContext() {
      let path: [number, number][][] = [];
      const context = { font: "", fillStyle: "",
        scale: (by: number) => { this.scale = by; },
        beginPath: () => { path = []; },
        moveTo: (x: number, y: number) => { path.push([[x, y]]); },
        lineTo: (x: number, y: number) => { path.at(-1)!.push([x, y]); },
        closePath: () => undefined,
        fill: () => {
          this.arrows.push(...path.map((p) => ({ tip: p[0], up: p[0][1] < p[1][1],
            left: Math.min(...p.map(([x]) => x)), right: Math.max(...p.map(([x]) => x)) })));
        },
        fillText: (text: string, x: number, y: number) => { this.texts.push({ text, x, y }); },
        fillRect: (x: number, y: number, width: number, height: number) => {
          this.boxes.push({ color: context.fillStyle, x, y, width, height });
        },
        measureText: (text: string) => ({ width: 7 * text.length }) };
      return context;
    }
    async convertToBlob({ type }: { type: string }) { return new Blob(["image"], { type }); }
  }
  Object.defineProperty(globalThis, "OffscreenCanvas", { value: Canvas, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, "OffscreenCanvas"); });
  return made;
}

const menu = (rows: [string, number, number][]) =>
  levelColumns(rows.map(([label, occupation, energy]) => ({ label, occupation, energy })));

test("the image is on white, 3 pixels for each of the panel's, with the count, the unit once and the level shown marked", async (t) => {
  const made = canvases(t);
  const blob = await levelsImage(menu([["HOMO-1", 2, -0.7], ["HOMO", 2, -0.5], ["LUMO", 0, 0.1]]), { alpha: 2, beta: 2 }, 1, "Sans");
  assert.equal(blob.type, "image/png");
  const [canvas] = made, { width, height, scale, boxes, texts, arrows } = canvas;
  assert.equal(scale, 3);
  assert.ok(width >= 700 && Number.isInteger(width) && Number.isInteger(height));
  assert.deepEqual(boxes[0], { color: "#ffffff", x: 0, y: 0, width, height });
  const y = (text: string) => texts.find((one) => one.text === text)!.y;
  assert.deepEqual(texts.filter(({ text }) => /^(HOMO|LUMO)/.test(text)).map(({ text }) => text), ["LUMO", "HOMO", "HOMO-1"]);
  assert.ok(y("0.100") === y("LUMO") && y("LUMO") < y("HOMO") && y("HOMO") < y("HOMO-1"));
  assert.ok(y("HOMO") - y("LUMO") > y("HOMO-1") - y("HOMO")); // the gap between the empty and the filled
  assert.equal(texts.filter(({ text }) => text.includes("Eh")).length, 1);
  assert.equal(texts[0].text, "4 electrons: 2 ");
  // The count's arrows, then those of the two filled levels.
  assert.deepEqual(arrows.map(({ up }) => up), [true, false, true, false, true, false]);
  const marks = boxes.slice(1).filter(({ color }) => color !== boxes.at(-1)!.color);
  assert.equal(marks.length, 1);
  assert.ok(marks[0].y < y("HOMO") && y("HOMO") < marks[0].y + marks[0].height);
  assert.ok(marks[0].x >= 0 && marks[0].x + marks[0].width <= width / scale);
});

test("two spins are side by side under their heads, and all of it is within the image", async (t) => {
  const made = canvases(t);
  await levelsImage(menu([["alpha-HOMO", 1, -0.5], ["alpha-LUMO", 0, 0.1], ["beta-HOMO", 1, -0.4], ["beta-LUMO", 0, 0.2]]),
    { alpha: 1, beta: 1 }, 0, "Sans");
  const [{ width, height, scale, texts, arrows }] = made;
  const of = (name: string) => texts.filter(({ text }) => text === name);
  for (const name of ["LUMO", "HOMO"]) {
    const [alpha, beta] = of(name);
    assert.equal(alpha.y, beta.y);
    assert.ok(beta.x - alpha.x > width / scale / 3);
  }
  assert.ok(of("alpha ")[0].x < of("beta ")[0].x);
  const [, , , alpha, , beta] = arrows; // after the count's two, each head's and then its level's
  assert.equal(arrows.length, 6);
  assert.deepEqual([alpha.up, beta.up], [true, false]);
  assert.ok(beta.tip[0] - alpha.tip[0] > width / scale / 4);
  for (const { text, x, y } of texts) {
    assert.ok(x >= 0 && x + 7 * text.length <= width / scale && y > 0 && y < height / scale, text);
  }
});

test("a count wider than its one column is whole within the image's margins, to its last arrow", async (t) => {
  const made = canvases(t);
  await levelsImage(menu([["HOMO", 1, -0.5]]), { alpha: 151, beta: 150 }, 0, "Sans");
  const [{ width, scale, texts, arrows }] = made;
  assert.equal(texts[0].text, "301 electrons: 151 ");
  const [, , last, level] = arrows; // the count's three, then the level's
  assert.deepEqual([arrows.length, last.up, level.up], [4, true, true]);
  assert.ok(last.left > level.right, "the count is not wider than the level");
  assert.ok(texts[0].x >= 16 && last.right <= width / scale - 15, `${texts[0].x} to ${last.right} of ${width / scale}`);
});

test("an occupation that is no whole number is written on its level, and a long count widens the image", async (t) => {
  const made = canvases(t);
  await levelsImage(menu([["HOMO", 1.37, -0.5]]), { total: 9.5 }, 0, "Sans");
  assert.ok(made[0].texts.some(({ text }) => text === "1.37 e") && made[0].arrows.length === 0);
  await levelsImage(menu([["HOMO", 1, -0.5]]), { alpha: 1000001, beta: 1000000 }, 0, "Sans");
  assert.ok(made[1].width > made[0].width);
});
