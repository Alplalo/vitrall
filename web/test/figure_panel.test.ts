// The Figure tab's Save figure (ui/figure_panel.ts) on a stand-in for the page: what is there for each size, what it says the
// picture will measure as the controls and the view change, and the line it sends.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { Session } from "../src/session/session.ts";
import { mountFigurePanel } from "../src/ui/figure_panel.ts";
import { fakePage } from "./fake_page.ts";

const FIELDS = { "export-name": "", "export-size": "3840x2160", "export-width": "1600", "export-height": "900",
  "export-length": "85", "export-dpi": "300", "export-plate-text": "" };

function mounted(t: TestContext) {
  const page = fakePage(t, [...Object.keys(FIELDS), "view", "export", "export-custom", "export-custom-length", "export-dpi-row",
    "export-transparent", "export-plate", "export-pixels", "export-saved"]);
  for (const [id, value] of Object.entries(FIELDS)) page.element(id).value = value;
  const view = { aspect: 2 }, lines: string[] = [];
  mountFigurePanel({ stage: { presented: "tryp", exportable: true, on: () => () => undefined },
    session: new Session({ ...DEFAULT_STYLE }, "studio"), aspect: () => view.aspect, dispatch: (line) => {
      lines.push(line);
      return null;
    } });
  /** Give a control a value, as a person does. */
  const set = (id: keyof typeof FIELDS, value: string) => {
    page.element(id).value = value;
    for (const type of ["input", "change"]) page.element(id).tell(type);
  };
  const says = () => page.element("export-pixels").textContent;
  /** Which of the rows that a size brings are there. */
  const there = () => ["export-custom", "export-custom-length", "export-dpi-row"].filter((id) => !page.element(id).hidden);
  return { ...page, view, lines, set, says, there };
}

test("it says what the picture will measure as the size, its fields, the resolution or the view change", (t) => {
  const { set, says, there, view, resized } = mounted(t);
  assert.deepEqual([says(), there()], ["3840 × 2160 pixels", []]);
  set("export-size", "custom");
  assert.deepEqual([says(), there()], ["1600 × 900 pixels", ["export-custom"]]);
  set("export-width", "800");
  set("export-height", "600");
  assert.equal(says(), "800 × 600 pixels");
  set("export-height", "9");
  assert.equal(says(), "");
  set("export-size", "85mm");
  assert.deepEqual([says(), there()], ["85 × 43 mm · 1004 × 502 pixels", ["export-dpi-row"]]);
  set("export-dpi", "600");
  assert.equal(says(), "85 × 43 mm · 2008 × 1004 pixels");
  view.aspect = 1;
  resized();
  assert.equal(says(), "85 × 85 mm · 2008 × 2008 pixels");
  set("export-size", "custom-mm");
  set("export-length", "50");
  assert.deepEqual([says(), there()], ["50 × 50 mm · 1181 × 1181 pixels", ["export-custom-length", "export-dpi-row"]]);
});

test("the size is said whatever the name is; Save PNG sends the line of both, or says why it does not", (t) => {
  const { set, says, element, click, lines } = mounted(t);
  click(element("export"));
  set("export-size", "85mm");
  set("export-name", "fig 1");
  click(element("export"));
  assert.deepEqual([says(), element("export-saved").textContent], ["85 × 43 mm · 1004 × 502 pixels", "a name is letters, digits, - and _"]);
  set("export-name", "fig1");
  element("export-transparent").checked = true;
  click(element("export"));
  assert.deepEqual(lines, ["png tryp-studio 3840 2160", "png fig1 85mm dpi 300 transparent"]);
});

test("index.html: Look has the background and the two boxes; Save figure its rows, then what the picture will measure", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const figure = /id="inspector-figure"[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1] ?? "";
  const sections = [...figure.matchAll(/<section>\s*<h2>([^<]+)<\/h2>([\s\S]*?)<\/section>/g)];
  const ids = (text: string) => [...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sections.map(([, heading, body]) => [heading, ids(body)]), [["Look", ["look", "background", "outline", "shadows"]],
    ["Save figure", ["export-name", "export-size", "export-custom", "export-width", "export-height", "export-custom-length",
      "export-length", "export-dpi-row", "export-dpi", "export-pixels", "export-transparent", "export-plate", "export-plate-text",
      "export", "export-saved"]]]);
  assert.deepEqual([...figure.matchAll(/<label class="field"[^>]*><span>([^<]+)<\/span>\s*<(?:input|select) id="([^"]+)"/g)]
    .map((m) => [m[1], m[2]]), [["Background", "background"], ["Name", "export-name"], ["Size", "export-size"],
    ["Resolution", "export-dpi"]]);
  assert.deepEqual([...figure.matchAll(/<option value="[\w-]*mm">([^<]+)</g)].map((m) => m[1]),
    ["85 mm, one column", "114 mm, one and a half", "178 mm, two columns", "Another width in mm"]);
  assert.match(figure, /id="export-plate"[^>]*> Frame it as a plate, with a caption<\/label>/);
});
