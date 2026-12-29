import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseCommand } from "../src/session/grammar.ts";
import { mountPart, type Part, PARTS, partSaid, partWords, rulePart } from "../src/ui/part.ts";
import { fakePage } from "./fake_page.ts";

test("the parts, in the order of their buttons, and the part a rule on each holds", () => {
  assert.deepEqual(PARTS, ["all", "atoms", "carbons", "cartoon", "surface"]);
  assert.deepEqual(PARTS.map(rulePart), [null, "atoms", "atoms", "cartoon", "surface"]);
});

test("partWords: what a line says of each part, of the selection and of everything", () => {
  const words = (selection: boolean) => PARTS.map((part) => partWords(selection, part));
  assert.deepEqual(words(true),
    ["selected", "selected, atoms", "selected and elem C, atoms", "selected, cartoon", "selected, surface"]);
  assert.deepEqual(words(false), ["all", "all, atoms", "elem C, atoms", "all, cartoon", "all, surface"]);
  // A colour, a scheme, `default` and an opacity take them, each on the part its rule holds.
  for (const said of [...words(true), ...words(false)]) {
    for (const line of [`color #3fa7a0, ${said}`, `color chain, ${said}`, `color default, ${said}`, `opacity 40, ${said}`]) {
      const command = parseCommand(line);
      assert.ok(command && (command.kind === "color" || command.kind === "opacity"), line);
      assert.equal(command.part, said.split(", ")[1], line);
    }
  }
});

test("partSaid: what a title says of each part, of the selection and of everything", () => {
  const says = (selection: boolean) => PARTS.map((part) => partSaid(selection, part));
  assert.deepEqual(says(true), ["the selection", "the selection's atoms", "the selection's carbons", "the selection's cartoon",
    "the selection's surface"]);
  assert.deepEqual(says(false), ["everything", "all the atoms", "all the carbons", "the cartoon", "the surface"]);
});

test("mounted, All is chosen at first; one pressed is the one lit, and those that follow are told once", (t) => {
  const page = fakePage(t, ["part"]), part = mountPart(), buttons = page.element("part").children;
  assert.deepEqual(buttons.map((b) => [b.id, b.textContent]), [["part-all", "All"], ["part-atoms", "Atoms"],
    ["part-carbons", "Carbons"], ["part-cartoon", "Cartoon"], ["part-surface", "Surface"]]);
  assert.ok(buttons.every((b) => b.title !== ""));
  assert.equal(new Set(buttons.map((b) => b.title)).size, 5);
  const lit = () => [buttons.filter((b) => b.className === "on"), buttons.filter((b) => b.getAttribute("aria-pressed") === "true")]
    .map((on) => on.map((b) => b.id).join());
  assert.deepEqual([part.now(), lit()], ["all", ["part-all", "part-all"]]);
  // None can be chosen before a scene is open: they start disabled.
  assert.ok(buttons.every((b) => b.disabled));
  part.enable(true);
  assert.ok(buttons.every((b) => !b.disabled));
  const told: Part[] = [];
  part.follow(() => told.push(part.now()));
  part.follow(() => told.push(part.now()));
  page.click(buttons[3]);
  assert.deepEqual([part.now(), lit(), told], ["cartoon", ["part-cartoon", "part-cartoon"], ["cartoon", "cartoon"]]);
  page.click(buttons[3]); // it is already
  assert.deepEqual([part.now(), told.length], ["cartoon", 2]);
  // With nothing open none can be chosen, and the one chosen stays.
  part.enable(false);
  assert.deepEqual([buttons.every((b) => b.disabled), part.now()], [true, "cartoon"]);
  part.enable(true);
  assert.ok(buttons.every((b) => !b.disabled));
});

test("index.html: under Draw as its buttons alone; under Colour and opacity the part, the colours, then the opacity", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const ids = (heading: string) => {
    const section = new RegExp(`<h2>${heading}</h2>([\\s\\S]*?)</section>`).exec(html);
    assert.ok(section, heading);
    return [...section[1].matchAll(/\bid="([\w-]+)"/g)].map((id) => id[1]);
  };
  assert.deepEqual(ids("Draw as"), ["representation"]);
  assert.deepEqual(ids("Colour and opacity"), ["part", "color", "select-swatches", "select-color", "color-default", "opacity",
    "opacity-value", "rules-note"]);
  assert.match(html, /<div class="buttons" id="part" role="group" aria-label="[^"]+"><\/div>/);
  for (const id of ["opacity-part", "select-carbons"]) assert.ok(!html.includes(`id="${id}"`), id);
});
