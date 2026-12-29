// How the taller skin draws the menus, the scenes' button, the page with nothing open and the left panel, what the panels
// hidden leave, and how the sections of Style and Figure are laid out (skins.test.ts has the rest of the skin).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = (path: string) => readFileSync(new URL(`../static/${path}`, import.meta.url), "utf8");
const css = source("skins/taller/skin.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** The value a selector's rules give a property last, the selector alone or in a list. */
function value(selector: string, property: string): string | undefined {
  let found: string | undefined;
  for (const [, selectors, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((part) => part.trim() === selector)) continue;
    for (const declaration of body.split(";")) {
      const colon = declaration.indexOf(":");
      if (declaration.slice(0, colon).trim() === property) found = declaration.slice(colon + 1).trim();
    }
  }
  return found;
}

test("the title bar holds the menus, then at its right the scenes' button and Find a command", () => {
  const bar = source("index.html").match(/<header id="titlebar">([\s\S]*?)<\/header>/)?.[1] ?? "";
  assert.deepEqual([...bar.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]), ["logo", "menubar", "scene", "open-palette"]);
  assert.match(bar, /<div id="menubar" role="menubar" aria-label="[^"]+"><\/div>/);
  assert.match(bar, /<button id="scene" hidden><\/button>\s*<button id="open-palette"[^>]*>Find a command <kbd>/);
});

test("the scenes' button is at most 320 px wide, cut at its end, in the font of every button; its rows have the ticks' room", () => {
  const button = "#titlebar #scene", words = "#scene .scene-words";
  assert.deepEqual([value(button, "max-width"), value(button, "min-width"), value(button, "font-family"),
    value(`${button}[hidden]`, "display")], ["320px", "0", undefined, "none"]);
  assert.deepEqual([value(words, "text-overflow"), value(words, "overflow"), value(words, "font-family")],
    ["ellipsis", "hidden", undefined]);
  assert.equal(value(".hung .menu-row[role=menuitemradio]", "padding-left"), value(".menu-row", "padding")?.split(" ").at(-1));
});

test("the page with nothing open fills the view, in its white, and leaves the mouse to it but on its words and controls", () => {
  const notice = "#empty-notice";
  assert.deepEqual([value(notice, "position"), value(notice, "inset"), value(notice, "background"), value(notice, "pointer-events"),
    value(notice, "z-index"), value(`${notice}[hidden]`, "display")], ["absolute", "0", "var(--view)", "none", undefined, "none"]);
  assert.match(source("skins/taller/tokens.css"), /--view: #FFFFFF;/);
  for (const part of ["h2", "p", "form > *"]) assert.equal(value(`.empty-words ${part}`, "pointer-events"), "auto", part);
});

test("the empty page's window is 136 px wide, its lines 2 px at least; the hatch is under it, past its right edge, none behind", () => {
  const drawn = /<div class="empty-window" aria-hidden="true">\s*<svg viewBox="3 0 (\d+) 32">([\s\S]*?)<\/svg>\s*<div class="empty-hatch"><\/div>\s*<\/div>/
    .exec(source("index.html"));
  assert.ok(drawn, "the hatch is not right after the drawing");
  assert.deepEqual([value(".empty-window", "flex"), value(".empty-window", "min-width"), value(".empty-window svg", "width")],
    ["0 1 136px", "96px", "100%"]);
  // The window's own lines, at the least width; the two faint ones of its light are finer.
  const width = Number(/<g [^>]*stroke-width="([.\d]+)"/.exec(drawn[2])?.[1]);
  assert.ok(width * 96 / Number(drawn[1]) >= 2, `${width} of ${drawn[1]}`);
  for (const part of ["::before", "::after"]) assert.equal(value(`.empty-window${part}`, "content"), undefined, part);
  assert.deepEqual([value(".empty-hatch", "position"), value(".empty-hatch", "height"), value(".empty-hatch", "margin")],
    ["relative", "30px", "0 -16px 0 20px"]);
  assert.deepEqual([value(".empty-hatch::before", "inset"), value(".empty-hatch::before", "background-color")], ["0", "var(--hatch)"]);
  assert.match(value(".empty-hatch::before", "mask") ?? "", /^var\(--tex-hatch\)/);
});

test("the pointer over a control moves nothing: Open file… keeps its size and its place, as Save PNG its panel's width", () => {
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!selector.includes(":hover")) continue;
    assert.doesNotMatch(body, /(^|[;\s])((min-|max-)?(width|height)|margin|padding|border|flex|inset|position|display|font-size)[\w-]*:/,
      selector.trim());
  }
  assert.deepEqual([value("button.primary", "width"), value("button.primary", "margin-top"), value("#export", "width"),
    value("#export", "margin-top"), value(".empty-words form .primary", "margin-right")], [undefined, undefined, "100%", "8px", "8px"]);
  assert.equal(value("button.primary:enabled:hover", "background"), value("button.primary", "background"));
});

test("disabled, the swatches fade", () => {
  for (const colour of ["#select-swatches .swatch:disabled", "#select-color:disabled"]) {
    assert.ok(Number(value(colour, "opacity")) < 0.5, colour);
  }
});

test("disabled, a select or a field keeps its edge and its fill, its words dimmed as a button's, and so those of a range", () => {
  for (const field of ["select:disabled", "input:disabled"]) {
    assert.deepEqual(["color", "opacity", "border-color", "background", "background-color"].map((property) => value(field, property)),
      ["var(--text-off)", "1", undefined, undefined, undefined], field);
  }
  for (const words of [".range:has(input:disabled)", ".range:has(input:disabled) .range-value"]) {
    assert.equal(value(words, "color"), "var(--text-off)", words);
  }
  // The stroke of what is on, however it says it is.
  for (const on of [".on", "[aria-pressed=true]", "[aria-checked=true]", "[aria-current]:not([aria-current=false])"]) {
    assert.ok(value(`button${on}::after`, "mask"), on);
    assert.equal(value(`button${on}:disabled::after`, "background-color"), "var(--text-off)", on);
  }
});

test("a colour of one's own is a field: square, its edge and its fill, and 2 px inside it the colour, in either browser", () => {
  const field = "input[type=color]", of = (property: string) => value(field, property);
  assert.deepEqual(["appearance", "border", "border-radius", "background", "padding", "width", "height"].map(of),
    ["none", "var(--bw) solid var(--line)", "var(--r-ctl)", "var(--raised)", "2px", "28px", "var(--h-sm)"]);
  assert.equal(value(`${field}::-webkit-color-swatch-wrapper`, "padding"), "0");
  for (const inside of ["::-webkit-color-swatch", "::-moz-color-swatch"]) {
    assert.deepEqual([value(field + inside, "border"), value(field + inside, "border-radius")], ["0", "0"], inside);
  }
  // All of them: none has a size, an edge or a fill of its own.
  for (const one of ["#select-color", "#style-rules .rule-color", ".lobe-colors input"]) {
    for (const property of ["width", "height", "padding", "border", "background"]) assert.equal(value(one, property), undefined, one);
  }
});

test("Play and the steps are buttons as every other; the frame's readout is plain", () => {
  for (const one of ["#playback button", "#play", "#step-back", "#step-forward"]) {
    assert.deepEqual([value(one, "background"), value(one, "border-color"), value(`${one}::before`, "content")],
      [undefined, undefined, undefined], one);
  }
  assert.deepEqual([value("#frame-go", "background"), value("#frame-go::before", "content")], ["transparent", "none"]);
});

test("the poses are nine rows and a half at most; of a title, what the others begin with too gives way first", () => {
  assert.equal(value("#pose-list", "max-height"), "calc(9.5 * var(--row-h) + var(--bw))");
  const [alike, own] = ["#pose-list .pose-alike", "#pose-list .pose-own"];
  assert.deepEqual([value(alike, "flex"), value(alike, "min-width"), value(own, "flex"), value(own, "max-width")],
    ["0 1 auto", "0", "none", "100%"]);
  for (const part of [alike, own]) { // the space the second begins with is kept
    assert.deepEqual([value(part, "text-overflow"), value(part, "white-space")], ["ellipsis", "pre"], part);
  }
});

test("a status with no room is not seen, nor the rule before it, and keeps its place", () => {
  assert.deepEqual([value("#status.no-room", "visibility"), value("#status.no-room", "display")], ["hidden", undefined]);
});

test("Figure's rows: the word at one width, the field the rest; the looks two by two", () => {
  assert.deepEqual([value(".field > :first-child", "flex"), value(".field > :last-child", "flex"), value(".field[hidden]", "display")],
    ["0 0 84px", "1", "none"]);
  assert.equal(value(".export-custom", "margin"), "8px 0 0 84px");
  assert.deepEqual([value("#look button", "flex"), value("#representation button", "flex")], ["1 0 40%", "1 0 40%"]);
});

test("Select's parts are a group of buttons, one under another; Chain is at the left of its line, the letters at the right", () => {
  assert.match(source("index.html"), /<div id="quick-chips" class="buttons"/);
  for (const property of ["background", "border", "box-shadow"]) assert.equal(value("#quick-chips button", property), undefined, property);
  assert.deepEqual([value("#quick-chains", "justify-content"), value(".chain-word", "margin-right"), value(".chain-word", "font-family")],
    ["flex-end", "auto", undefined]);
});

test("a menu's name is as high as the bar, with no border; the open one is on --raised, as its menu", () => {
  assert.deepEqual([value("#menubar", "align-self"), value("#titlebar .menu-name", "height"),
    value("#titlebar .menu-name", "border")], ["stretch", "auto", "0"]);
  assert.equal(value("#titlebar .menu-name[aria-expanded=true]", "background"), "var(--raised)");
  assert.equal(value(".menu", "background"), "var(--raised)");
});

test("a menu has lead on its three free sides and the hard shadow, over everything but the veil; its rows are 28 px", () => {
  assert.equal(value(".menu", "border"), "var(--bw-float) solid var(--overlay-edge)");
  assert.equal(value(".menu", "border-top"), "0");
  assert.equal(value(".menu", "box-shadow"), "var(--shadow-float)");
  const over = [...css.matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1])).sort((a, b) => b - a);
  assert.deepEqual(over.slice(0, 2), [Number(value("#drop-veil", "z-index")), Number(value(".menu", "z-index"))]);
  assert.equal(value(".menu-row", "min-height"), "var(--row-h)");
  assert.equal(value(".menu-line", "font-family"), "var(--font-mono)");
  assert.equal(value(".menu-line", "color"), "var(--text-2)");
  assert.equal(value(".menu-row[aria-disabled=true] .menu-words", "color"), "var(--text-off)");
});

test("a menu hung from a button is placed in the window, leaded all round, and scrolls when it is long", () => {
  assert.deepEqual([value(".menu.hung", "position"), value(".menu.hung", "border-top"), value(".menu.hung", "max-height"),
    value(".menu.hung", "overflow-y"), value(".hung .menu-row", "padding-left")],
    ["fixed", "var(--bw-float) solid var(--overlay-edge)", "calc(100vh - 16px)", "auto", "12px"]);
  assert.equal(value(".hung .menu-row:focus-visible", "outline"), "var(--bw-float) solid var(--focus)");
});

test("the left panel: from 192 to 204 px, nothing in it moved sideways, its scrollbars thin", () => {
  assert.equal(value("body", "--left"), "calc(clamp(192px, 40vw - 320px, 204px) + var(--gutter))");
  for (const scrolled of ["#scenes", "#pose-list"]) {
    assert.deepEqual([value(scrolled, "overflow-y"), value(scrolled, "scrollbar-width")], ["auto", "thin"], scrolled);
  }
  assert.equal(value("#quick-chains", "flex-wrap"), "wrap");
  assert.equal(value("#quick-chips", "flex-direction"), "column");
});

test("a heading's control is at its right end, on the line of its words; the pencil's mark is under them", () => {
  assert.deepEqual([value(".end-heading", "display"), value(".end-heading", "grid-template-columns"),
    value(".end-heading::after", "grid-column")], ["grid", "max-content 1fr", "1 / 2"]);
  for (const id of ["#add-object", "#pose-order"]) assert.equal(value(id, "margin"), "-4px 0 -4px auto", id);
  const html = source("index.html");
  assert.match(html, /<h2 class="end-heading">Objects<button id="add-object"[^>]*>\+ Add<\/button><\/h2>/);
  assert.match(html, /<h2 class="end-heading">Poses<select id="pose-order"/);
});

test("the stroke under a heading is as long as its words and 4 px more, the three drags stretched to it, in the room kept", () => {
  assert.deepEqual([value("h2", "position"), value("h2", "width"), value("h2", "padding-bottom")],
    ["relative", "fit-content", "calc(var(--rule-h) + 1px)"]);
  assert.deepEqual(["position", "left", "right", "bottom", "height"].map((property) => value("h2::after", property)),
    ["absolute", "0", "-4px", "0", "var(--rule-h)"]);
  for (const [drag, heading] of [["a", "h2"], ["b", "section:nth-of-type(3n+2) h2"], ["c", "section:nth-of-type(3n) h2"]]) {
    assert.equal(value(`${heading}::after`, "mask"), `var(--tex-rule-${drag}) 0 0 / 100% 100% no-repeat`);
    assert.match(source(`skins/taller/rule-${drag}.svg`), /^<svg [^>]*preserveAspectRatio="none">/);
  }
  assert.doesNotMatch(source("skins/taller/tokens.css"), /--rule-[abc]-w/);
  // A folding section's: its words are the second column, after the arrow.
  assert.deepEqual([value(".fold-heading", "grid-template-columns"), value(".fold-heading::after", "grid-column")],
    ["max-content max-content 1fr", "2 / 3"]);
});

test("in an object's row, what it is gives way first, then the name; the count of its atoms selected never", () => {
  assert.deepEqual([value(".object-info", "flex"), value(".object-info", "text-overflow")], ["1 1 0", "ellipsis"]);
  assert.deepEqual([value("#objects .object-name", "flex"), value("#objects .object-name", "min-width")], ["0 1 auto", "0"]);
  assert.deepEqual([value(".object-selected", "flex"), value(".object-selected", "overflow")], ["none", undefined]);
  assert.deepEqual([value(".object-glass", "flex"), value("#objects .object-more", "flex")], ["none", "none"]);
});

test("nothing in the menus is cut or amber", () => {
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (!/\.menu|#menubar/.test(selector)) continue;
    assert.doesNotMatch(body, /ellipsis|overflow:\s*hidden|--sel\b/, selector.trim());
  }
});

test("a panel hidden leaves its column to the view, and what is selected is then said under it", () => {
  assert.equal(value("body", "grid-template-columns"), "var(--left) minmax(0, 1fr) var(--right)");
  assert.deepEqual([value("body[data-left=off]", "--left"), value("body[data-right=off]", "--right")], ["0px", "0px"]);
  assert.deepEqual(["body[data-left=off] #scenes", "body[data-right=off] #inspector", "body:not([data-right=off]) #strip-target",
    "#strip-target[hidden]", "body[data-layout=clear] #titlebar"].map((selector) => value(selector, "display")),
    ["none", "none", "none", "none", undefined]);
  assert.equal(value("#strip-target", "background"), "var(--sel)");
  // No rail, no drawer, no bar over the view.
  assert.doesNotMatch(css, /data-inspector|data-drawer|data-layout/);
});

test("the strip's target keeps its room whatever the console's last line is, which gives way; its name alone is cut", () => {
  assert.deepEqual([value("#console-toggle", "flex"), value("#console-toggle", "min-width"), value("#echo", "text-overflow"),
    value("#strip-target", "flex"), value("#strip-target", "max-width")], ["1 1 auto", "0", "ellipsis", "none", undefined]);
  const [name, count] = ["#strip-target > :first-child", "#strip-target > :last-child"];
  assert.deepEqual([value(name, "max-width"), value(name, "text-overflow"), value(count, "flex"), value(count, "overflow")],
    ["32ch", "ellipsis", "none", undefined]);
});

test("the sections are as wide as the field over them, the room of their thin scrollbar always kept at their right", () => {
  assert.deepEqual([value("#item-sections", "scrollbar-width"), value("#item-sections", "scrollbar-gutter"),
    value("#item-sections", "scrollbar-color")?.split(" ")[1], value("#item-sections", "padding-right")],
    ["thin", "stable", "var(--pane)", "0"]);
  assert.deepEqual([value("#item-sections > section", "width"), value("#select-input", "width"), value("#select-input", "margin")],
    ["calc(300px - var(--bw) - 28px)", "calc(100% - 28px)", "10px 14px 8px"]);
});

test("the swatches, the colour of one's own and Default are on one row, and a section's arrow has no edge and no fill", () => {
  const row = source("index.html").match(/<div class="colours">([\s\S]*?)<\/button>\s*<\/div>/)?.[1] ?? "";
  assert.deepEqual([...row.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]), ["select-swatches", "select-color", "color-default"]);
  assert.deepEqual([value("#select-swatches .swatch", "width"), value("input[type=color]", "width"), value(".colours > *", "flex"),
    value(".colours", "flex-wrap"), value("button", "white-space")], ["22px", "28px", "none", undefined, "nowrap"]);
  assert.equal(value("#color-default", "height"), value("#select-swatches .swatch", "height"));
  // The five parts too, a group of the kit; nothing is left of what they took the place of.
  assert.deepEqual([value("#part", "flex-wrap"), value(".buttons button", "flex")], ["nowrap", "1 0 auto"]);
  assert.doesNotMatch(css, /opacity-of|opacity-part|select-carbons|\.colours \.check/);
  const [arrow, pointed] = [".fold-button", ".fold-button:enabled:hover"];
  assert.deepEqual([value(arrow, "width"), value(arrow, "border"), value(arrow, "background"), value(pointed, "background"),
    value(`${arrow}::before`, "content")], ["20px", "0", "transparent", "transparent", "none"]);
  // With the focus, the kit's ring, as any button.
  assert.equal(value("button:focus-visible", "outline"), "var(--bw-float) solid var(--focus)");
  assert.equal(value(`${arrow}:focus-visible`, "outline"), undefined);
});
