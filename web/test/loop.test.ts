// What app/loop.ts draws over the picture, on the view's overlay and into figures: the labels, and the orbital's name. And the
// canvas of `vitrall shot`'s page.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createCanvasView, createLabelOverlay, figureLabelOverlay, type PictureSize, pictureSize } from "../src/app/loop.ts";
import type { Caption } from "../src/app/orbital_label.ts";
import { Camera } from "../src/core/camera.ts";
import type { Renderer } from "../src/gpu/renderer.ts";
import { figureHeight, parseFigure } from "../src/session/figure_commands.ts";

const CAPTION: Caption = { text: "HOMO ↑↓", center: [0, 0, 0], radius: 2 };
const LABELS = [[{ anchor: 0, text: "HIS 57" }], []];
const POSITIONS = new Float32Array(3);
const WHITE = [1, 1, 1] as const, BLACK = [0, 0, 0] as const;

/** A canvas whose context keeps the texts filled, with their font and ink, since it was last cleared. */
class Canvas {
  id = "";
  style = {};
  width = 0;
  height = 0;
  offsetLeft = 0;
  offsetTop = 0;
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 800;
  clientHeight = 600;
  cleared = 0;
  texts: string[] = [];
  readonly context = { font: "", fillStyle: "",
    fillText: (text: string) => { this.texts.push(`${text}|${this.context.font}|${this.context.fillStyle}`); },
    clearRect: () => {
      this.cleared++;
      this.texts = [];
    },
    measureText: (text: string) => ({ width: 8 * text.length }),
    ...Object.fromEntries(["strokeText", "beginPath", "moveTo", "lineTo", "closePath", "fill", "stroke", "setTransform"]
      .map((name) => [name, () => undefined])) };
  setAttribute() { /* aria-hidden */ }
  after() { /* placed in the page */ }
  getContext() { return this.context; }
}

/** For the test's length, a page whose fonts are the skin's, and the overlay's canvas it makes. */
function page(t: TestContext): Canvas {
  const canvas = new Canvas();
  const globals = { document: { createElement: () => canvas }, window: { devicePixelRatio: 1 },
    getComputedStyle: () => ({ getPropertyValue: () => " Sans " }) };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => { for (const name of Object.keys(globals)) Reflect.deleteProperty(globalThis, name); });
  return canvas;
}

test("the page of `vitrall shot` has a canvas of the picture's proportions, whatever the window's; any other fills its place", (t) => {
  assert.deepEqual(pictureSize(new URLSearchParams("?shot=600x1200")), { width: 600, height: 1200 });
  for (const other of ["", "?shot", "?shot=600", "?check=check"]) assert.equal(pictureSize(new URLSearchParams(other)), null);
  const globals = { navigator: { gpu: { getPreferredCanvasFormat: () => "rgba8unorm" } }, window: { devicePixelRatio: 1 },
    ResizeObserver: class { observe(): void { /* the size stays */ } } };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const renderer = { device: {}, targets: (width: number, height: number) => ({ width, height }), destroyTargets: () => undefined };
  const sized = (picture: PictureSize | null) => {
    const canvas = { style: {}, clientWidth: 900, clientHeight: 600, getContext: () => ({ configure: () => undefined }) };
    const view = createCanvasView(renderer as unknown as Renderer, canvas as unknown as HTMLCanvasElement, picture);
    return [canvas.style, view.aspect()] as const;
  };
  const auto = { right: "auto", bottom: "auto" };
  assert.deepEqual(sized(null), [{}, 1.5]);
  assert.deepEqual(sized({ width: 600, height: 1200 }), [{ ...auto, width: "500px", height: "1000px" }, 0.5]);
  assert.deepEqual(sized({ width: 64, height: 16 }), [{ ...auto, width: "64px", height: "16px" }, 4]);
  assert.equal(sized({ width: 16, height: 8192 })[1], 16 / 8192); // not that of the pixels its sides are rounded to
  const aspect = () => sized({ width: 1600, height: 900 })[1]; // that of a figure there too (FigureHost.aspect)
  assert.equal(figureHeight(parseFigure("png print 6in dpi 600"), { aspect }), 2025);
});

test("a figure without labels and without the name has nothing drawn over it", (t) => {
  const element = page(t) as unknown as Element, camera = new Camera();
  assert.equal(figureLabelOverlay([[], []], POSITIONS, camera, WHITE, element, null), undefined);
  assert.equal(figureLabelOverlay(LABELS, null, camera, WHITE, element, null), undefined);
});

test("a figure has the name with the labels or alone, in the labels' font at 2.2 times their size and in their ink", (t) => {
  const element = page(t) as unknown as Element, camera = new Camera();
  const over = (lists: typeof LABELS, background: readonly [number, number, number], caption: Caption | null) => {
    const canvas = new Canvas();
    figureLabelOverlay(lists, POSITIONS, camera, background, element, caption)!(
      canvas.context as unknown as OffscreenCanvasRenderingContext2D, 1600, 1800);
    return canvas.texts;
  };
  const label = "HIS 57|26px Sans|#1b1b1b", name = `HOMO |${26 * 2.2}px Sans|#1b1b1b`;
  assert.deepEqual(over(LABELS, WHITE, null), [label]);
  assert.deepEqual(over(LABELS, WHITE, CAPTION), [label, name]);
  assert.deepEqual(over([[], []], WHITE, CAPTION), [name]);
  assert.deepEqual(over([[], []], BLACK, CAPTION), [name.replace("#1b1b1b", "#f2f2f2")]);
});

test("a figure tells the residue labels it found no place for, as laid out at its own size and through its camera", (t) => {
  const element = page(t) as unknown as Element, camera = new Camera();
  const residues = [..."ABCDE"].map((chain) => ({ anchor: 0, text: `${chain}:HIS 57` }));
  const lists = [[...residues, { anchor: 1, text: "ILE 73" }], [{ anchor: 0, text: "2.90 Å" }]];
  const told: string[][][] = [];
  const overlay = figureLabelOverlay(lists, new Float32Array([0, 0, 0, 0, 12, 0]), camera, WHITE, element, null,
    ({ room, view }) => told.push([room, view].map((labels) => labels.map((l) => l.text))))!;
  const draw = (width: number, height: number) => {
    const canvas = new Canvas();
    overlay(canvas.context as unknown as OffscreenCanvasRenderingContext2D, width, height);
    return canvas.texts.map((text) => text.split("|")[0]);
  };
  assert.deepEqual(draw(800, 600), ["A:HIS 57", "B:HIS 57", "C:HIS 57", "D:HIS 57", "ILE 73"]);
  camera.front = -1; // the atoms are at the target, 1 Å before the plane
  assert.deepEqual(draw(800, 600), []);
  camera.front = null;
  assert.deepEqual(draw(60, 60), []); // no room for any: the caller's own size counts
  assert.deepEqual(told, [[["E:HIS 57"], []], [[], lists[0].map((l) => l.text)], [lists[0].map((l) => l.text), []]]);
});

test("the view's overlay draws the name again as it or the camera changes, and takes it away", (t) => {
  const canvas = page(t), camera = new Camera();
  const overlay = createLabelOverlay(new Canvas() as unknown as HTMLCanvasElement);
  const none: typeof LABELS = [[], []]; // the same lists each time, as the app gives them
  const draw = (caption: Caption | null, lists = none) => {
    overlay.draw(lists, POSITIONS, camera, WHITE, caption);
    return [canvas.cleared, canvas.texts.map((text) => text.split("|")[0])];
  };
  assert.deepEqual(draw(null), [0, []]);
  assert.deepEqual(draw(CAPTION), [1, ["HOMO "]]);
  assert.deepEqual(draw(CAPTION), [1, ["HOMO "]]);
  camera.zoom(1.1);
  assert.deepEqual(draw(CAPTION), [2, ["HOMO "]]);
  assert.deepEqual(draw({ ...CAPTION, text: "LUMO" }), [3, ["LUMO"]]);
  assert.deepEqual(draw(CAPTION, LABELS), [4, ["HIS 57", "HOMO "]]);
  assert.deepEqual(draw(null), [5, []]);
  assert.deepEqual(draw(null), [5, []]);
});
