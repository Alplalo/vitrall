import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { REPRESENTATIONS } from "../src/core/palette.ts";
import { initialSkin, SKINS, skinHrefs } from "../src/ui/skins.ts";

/** A stylesheet of the skin `skin`, its comments removed. */
function sheet(skin: string, file: string): string {
  const text = readFileSync(new URL(`../static/skins/${skin}/${file}`, import.meta.url), "utf8");
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The declarations of a stylesheet without nesting: each property, its value and the selector of its rule. */
function declarations(css: string): { selector: string; property: string; value: string }[] {
  const found: { selector: string; property: string; value: string }[] = [];
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    for (const declaration of body.split(";")) {
      if (!declaration.trim()) continue;
      const colon = declaration.indexOf(":");
      assert.ok(colon > 0, `'${declaration.trim()}' in '${selector.trim()}' is not a declaration`);
      found.push({ selector: selector.trim(), property: declaration.slice(0, colon).trim(),
        value: declaration.slice(colon + 1).trim() });
    }
  }
  return found;
}

/** The @font-face rules of a stylesheet without nesting, each as its properties and values. */
function fontFaces(css: string): Map<string, string>[] {
  const faces: Map<string, string>[] = [];
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (selector.trim() !== "@font-face") continue;
    faces.push(new Map(declarations(`x{${body}}`).map((d) => [d.property, d.value])));
  }
  return faces;
}

/** A value with its var(...) references removed. */
function withoutVars(value: string): string {
  for (let next = value.replace(/var\([^()]*\)/g, " "); next !== value; next = value.replace(/var\([^()]*\)/g, " ")) {
    value = next;
  }
  return value;
}

const GENERIC_FAMILIES = /(^|[\s,])(-apple-system|system-ui|ui-monospace|ui-sans-serif|ui-serif|ui-rounded|sans-serif|serif|monospace|cursive|fantasy|emoji|math|fangsong)(?=$|[\s,;])/i;

/** The properties an @font-face rule of a tokens.css may declare. */
const FONT_FACE_PROPERTIES = new Set(["font-family", "src", "font-weight", "font-style", "font-display", "unicode-range"]);

test("taller is the one skin known, and its stylesheets are in its folder", () => {
  assert.deepEqual(SKINS, [{ name: "taller", title: "Taller" }]);
  assert.deepEqual(skinHrefs("taller"), { tokens: "/skins/taller/tokens.css", skin: "/skins/taller/skin.css" });
  assert.deepEqual(skinHrefs("night"), { tokens: "/skins/night/tokens.css", skin: "/skins/night/skin.css" });
});

test("the initial skin is the URL's, else the stored one, else taller; names no longer skins are skipped", () => {
  assert.equal(initialSkin("", null), "taller");
  assert.equal(initialSkin("?skin=taller", "nope"), "taller");
  assert.equal(initialSkin("?check=1&skin=taller", null), "taller");
  assert.equal(initialSkin("", "taller"), "taller");
  assert.equal(initialSkin("?skin=nope", "taller"), "taller");
  assert.equal(initialSkin("?skin=nope", "other"), "taller");
  assert.equal(initialSkin("?skin=", ""), "taller");
  // A name asked for, or stored from an earlier visit, that is not a skin (any more) gives taller.
  assert.equal(initialSkin("?skin=old", "old"), "taller");
  assert.equal(initialSkin("", "old"), "taller");
});

test("the page links the taller skin by default, and its title bar shows the app's logo", () => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  assert.match(html, /<link id="skin-tokens" rel="stylesheet" href="\/skins\/taller\/tokens\.css">/);
  assert.match(html, /<link id="skin" rel="stylesheet" href="\/skins\/taller\/skin\.css">/);
  assert.match(html, /<img id="logo" src="\/logo\.svg"/);
  // No other skin's folder is named by the page.
  assert.deepEqual([...html.matchAll(/\/skins\/([\w-]+)\//g)].map((m) => m[1]), ["taller", "taller"]);
});

for (const { name } of SKINS) {
  test(`${name}: skin.css takes its colours and fonts from tokens: no hex, rgb, hsl or font family name in it`, () => {
    const css = sheet(name, "skin.css");
    const found = declarations(css);
    assert.ok(found.length > 100, `only ${found.length} declarations read`);
    for (const { selector, property, value } of found) {
      const where = `${selector} { ${property}: ${value} }`;
      assert.doesNotMatch(value, /#[0-9a-f]{3,8}\b/i, `a hex colour in ${where}`);
      assert.doesNotMatch(value, /\b(rgba?|hsla?)\(/i, `a colour function in ${where}`);
      const rest = withoutVars(value);
      assert.doesNotMatch(rest, /["']/, `a quoted name in ${where}`);
      assert.doesNotMatch(rest, GENERIC_FAMILIES, `a font family in ${where}`);
      if (property === "font-family") assert.match(rest, /^\s*(inherit)?\s*$/, `a font family in ${where}`);
      if (property === "font") {
        assert.match(rest, /^[\s\d./]*(inherit)?[\s\d./]*$/, `a font family in ${where}`);
      }
      // Every asset is a token: no url() in skin.css.
      assert.doesNotMatch(value, /url\(/i, `a url in ${where}`);
    }
    // Nothing outside the rules either (no @font-face, no @import).
    assert.doesNotMatch(css.replace(/[^{}]*\{[^{}]*\}/g, ""), /\S/);
  });

  test(`${name}: the error of the field shows only while there is one`, () => {
    const hidden = declarations(sheet(name, "skin.css"))
      .filter((d) => d.selector === "#select-error[hidden]" && d.property === "display");
    assert.deepEqual(hidden.map((d) => d.value), ["none"]);
  });

  test(`${name}: tokens.css declares only custom properties on :root, --skin-name first, and @font-face rules`, () => {
    const css = sheet(name, "tokens.css");
    const found = declarations(css);
    assert.ok(found.length > 1);
    for (const { selector, property } of found) {
      if (selector === "@font-face") {
        assert.ok(FONT_FACE_PROPERTIES.has(property), `${property} in an @font-face rule`);
        continue;
      }
      assert.equal(selector, ":root", `the rule '${selector}' in tokens.css`);
      assert.match(property, /^--[\w-]+$/, `${property} is not a custom property`);
    }
    assert.deepEqual(found[0], { selector: ":root", property: "--skin-name", value: `"${name}"` });
    // Nothing outside the rules either (no @import, no @media).
    assert.doesNotMatch(css.replace(/[^{}]*\{[^{}]*\}/g, ""), /\S/);
  });
}

/** The WCAG 2 relative luminance of a colour #RRGGBB. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two colours #RRGGBB, from 1 to 21. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The tokens of the skin `skin`: its :root's (Paper, the one theme). */
function tokensOf(skin: string): Map<string, string> {
  const found = declarations(sheet(skin, "tokens.css"));
  return new Map(found.filter((d) => d.selector === ":root").map((d) => [d.property, d.value]));
}

/** The colour `name` of the skin `skin`, following var(--other) references to a #RRGGBB value. */
function colour(skin: string, name: string): string {
  const tokens = tokensOf(skin);
  let value = tokens.get(name);
  for (let hops = 0; value !== undefined && hops < 10; hops++) {
    const reference = value.match(/^var\((--[\w-]+)\)$/);
    if (!reference) break;
    value = tokens.get(reference[1]);
  }
  assert.ok(value !== undefined, `${name} is not a ${skin} token`);
  assert.match(value, /^#[0-9a-f]{6}$/i, `${name} is not a #RRGGBB colour`);
  return value;
}

/** The token a skin's rules give a selector's background (its last `background` or `background-color` of one token). */
function backgroundToken(skin: string, selector: string): string {
  const token = declarations(sheet(skin, "skin.css"))
    .filter((d) => d.selector === selector && (d.property === "background" || d.property === "background-color"))
    .map((d) => d.value.match(/^var\((--[\w-]+)\)$/)?.[1]).filter((t): t is string => t !== undefined).pop();
  assert.ok(token, `${skin}: ${selector} has no background token`);
  return token;
}

for (const { name } of SKINS) {
  test(`${name}: the left column is light`, () => {
    // The left column (#scenes) as the gpu gate's skin_regions reads it: above 0.6.
    const left = backgroundToken(name, "#scenes");
    assert.ok(luminance(colour(name, left)) > 0.6, `the left column's ${left} is dark`);
  });

  test(`${name}: the dock is as tall as what it holds: the run's bar, the strip, the log, which gives way, the field`, () => {
    const found = declarations(sheet(name, "skin.css"));
    const value = (selector: string, property: string) =>
      found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value).pop();
    const expected: [string, string, string | undefined][] = [
      ["#playback", "overflow", undefined], ["#playback", "overflow-x", undefined], ["#frame-rail", "min-width", "200px"],
      ["body", "grid-template-rows", "36px minmax(0, 1fr) auto"],
      ["#playback", "height", "38px"], ["#playback", "margin-bottom", "var(--gutter)"],
      ["#playback[hidden]", "display", "none"], ["#console-strip", "height", "28px"],
      ["#console[hidden]", "display", "none"], ["#console-line", "height", "36px"],
      ["#console-log", "height", "clamp(44px, calc(100vh - 588px), 131px)"], ["#console-log", "overflow-y", "auto"],
    ];
    for (const [selector, property, wanted] of expected) {
      assert.equal(value(selector, property), wanted, `${selector} { ${property} }`);
    }
    // Nothing takes what the dock holds out of it, and no layout hides it.
    const held = /^(#dock|#playback|#console|#console-strip|#console-toggle|#console-log|#console-line)$/;
    for (const { selector, property, value: v } of found) {
      const parts = selector.split(",").map((part) => part.trim().split(/\s+|>/).filter(Boolean).pop() ?? "");
      if (!parts.some((last) => held.test(last))) continue;
      const where = `${selector} { ${property}: ${v} } takes it out of the dock`;
      if (property === "position") assert.match(v, /^(static|relative)$/, where);
      assert.ok(!/^(top|bottom|left|right|inset|max-height)$/.test(property), where);
      if (property === "display") assert.notEqual(v, "none", where);
    }
  });
}

test("taller: no region numbers, and the style rules show theirs (the N of `remove N`)", () => {
  const found = declarations(sheet("taller", "skin.css"));
  // Generated content is only the drawings' empty string, none, or the target's count: the title bar's logo is the
  // page's own img, never replaced.
  for (const { selector, property, value } of found) {
    if (property !== "content") continue;
    assert.match(value, /^(var\(--empty\)|none|attr\(data-chip\))(\s*!important)?$/,
      `generated text in ${selector} { content: ${value} }`);
  }
  assert.ok(![...tokensOf("taller").keys()].some((t) => /^--piece-/.test(t)), "a region number token");
  // The rules' list keeps its numbers: decimal markers outside the rows, which never clip them.
  for (const { selector, property, value } of found) {
    if (!/(^|,\s*)#style-rules( li)?$/.test(selector)) continue;
    if (/^list-style/.test(property)) assert.doesNotMatch(value, /none|inside/, `${selector} { ${property}: ${value} }`);
    if (selector.endsWith("li") && /^overflow/.test(property)) {
      assert.equal(value, "visible", `the rows clip their numbers: ${selector} { ${property}: ${value} }`);
    }
  }
});

/** Whether the last compound of a selector (one of a list's parts) is a button or a select: a button or select (a tab, a
 * row, the primary, a group's control), a swatch, a section's arrow, the target's ×, the figure's size, the orbital menu,
 * + Add, the poses' order, an object's name and its menu, a rule's ×, the notice's Copy. */
const CONTROL = /^(button|select)\b|^\.swatch|^\.fold-button|^#select-clear|^\.remove-rule|^\.object-(name|more)|^#add-object|^#pose-order|^#export-size\b|^#orbital\b|^#copy-settings/;

test("taller: one kit: every button and select in the UI font, at one radius and one of two heights, 24 and 28 px", () => {
  const tokens = tokensOf("taller");
  assert.equal(tokens.get("--h-ctl"), "28px");
  assert.equal(tokens.get("--h-sm"), "24px");
  assert.equal(tokens.get("--row-h"), "28px");
  assert.equal(tokens.get("--r-ctl"), "0px");
  let controls = 0;
  for (const { selector, property, value } of declarations(sheet("taller", "skin.css"))) {
    // The control's own box: the hand's drawings (its ::before and ::after) are not.
    const control = (part: string) => {
      const last = part.trim().split(/\s+/).pop() ?? "";
      return CONTROL.test(last) && !last.includes("::");
    };
    if (!selector.split(",").some(control)) continue;
    controls++;
    const where = `${selector} { ${property}: ${value} }`;
    if (property === "border-radius") assert.equal(value, "var(--r-ctl)", `another radius in ${where}`);
    // The menus' names and the notice's Copy (outside the regions) size to the bar or to their text.
    if (property === "height") assert.match(value, /^(var\(--(h-ctl|h-sm|row-h)\)|auto)$/, `another height in ${where}`);
    // Buttons and selects set their own (the UI font), as the page's root does: never another.
    if (property === "font-family") assert.equal(value, "var(--font-ui)", `another font family in ${where}`);
  }
  assert.ok(controls > 40, `only ${controls} declarations on buttons and selects read`);
});

test("taller: the levels' buttons are at the small height, a level without a pencil frame, and hidden with their body", () => {
  const found = declarations(sheet("taller", "skin.css"));
  const has = (selector: string, property: string, value: string) => found.some((d) => d.property === property
    && d.value === value && d.selector.split(",").some((part) => part.trim() === selector));
  for (const button of ["#levels-toggle", "#levels-save", "#levels-columns button"]) {
    assert.ok(has(button, "height", "var(--h-sm)"), button);
  }
  assert.ok(has("#levels-columns button::before", "content", "none"));
  assert.ok(has("#levels-body[hidden]", "display", "none"));
});

test("taller: the target's parts have fixed heights over the sections, which scroll; lit, it is amber as far as the image", () => {
  const found = declarations(sheet("taller", "skin.css"));
  const value = (selector: string, property: string) =>
    found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value).pop();
  assert.deepEqual([value("#target", "height"), value("#select-input", "height"), value(".selbar-group", "height")],
    ["30px", "46px", "var(--h-ctl)"]);
  assert.deepEqual([value("#selbar", "flex"), value("#item-sections", "flex"), value("#item-sections, #inspector-figure", "overflow-y")],
    ["none", "1", "auto"]);
  // The name is cut, the count never.
  assert.deepEqual([value("#select-target", "text-overflow"), value("#select-target", "min-width"), value("#select-result", "flex"),
    value("#select-result", "overflow")], ["ellipsis", "0", "none", undefined]);
  assert.deepEqual([value("#target", "background"), value("#target.lit", "background")], ["var(--sunk)", "var(--sel)"]);
  assert.equal(value("#target.lit", "margin-left"), "calc(0px - var(--gutter) - var(--bw))");
  // What is wrong hangs over what is under the field, and moves nothing.
  assert.equal(value("#select-error", "position"), "absolute");
  assert.equal(value("#rules-note", "min-height"), "16px");
});

test("taller: the selection's amber is on what says the atoms selected, not on the level drawn", () => {
  const amber = declarations(sheet("taller", "skin.css")).filter((d) => /^background/.test(d.property) && d.value === "var(--sel)");
  assert.deepEqual(amber.map((d) => d.selector), ["#target.lit", ".object-selected", ".seq-cell.lit", "#strip-target"]);
});

/** The three labels that keep their ellipsis by design: an object's name, cut only once what the object is has given it all
 * its room (its whole name in its tooltip), a pose's title in the poses list, in its two parts (read whole in #pose-label,
 * the pose shown's label under the list: the title has no title attribute, and `pose N` does not answer it), and the words
 * of the scenes' button (whole in its tooltip). An opacity rule's row label is not one: it wraps whole, its percent never hidden. */
const ELLIPSIS_BY_DESIGN = ["#objects .object-name", "#pose-list .pose-alike", "#pose-list .pose-own", "#scene .scene-words"];
/** A compound of a selector that is, or lies inside, a button: a control (above), a pose's row (a button), a rule row's
 * label. */
const IN_BUTTON = /^(button|select)\b|^\.swatch|^#quick-chips\b|^#quick-chains\b|^\.part-|^\.remove-rule|^\.object-(name|more)|^#export-size\b|^#orbital\b|^#copy-settings|^#pose-list\b|^\.pose-|(^|\.)rule-label\b|\bbutton\b/;
/** The buttons' ids and classes: those of index.html's buttons, the style panel's (`#representation-KEY`, `#look-KEY`:
 * ui/style_panel.ts), those the lists give the buttons they make, and `on`, set at
 * run time on the representation lit and the pose rows. */
const BUTTON_NAMES = (() => {
  const html = readFileSync(new URL("../static/index.html", import.meta.url), "utf8");
  const ids = new Set<string>(), classes = new Set(["swatch", "part", "chain", "remove-rule", "object-name", "object-more", "on"]);
  for (const [, attributes] of html.matchAll(/<button\b([^>]*)>/g)) {
    for (const [, id] of attributes.matchAll(/\bid="([^"]+)"/g)) ids.add(id);
    for (const [, names] of attributes.matchAll(/\bclass="([^"]+)"/g)) for (const c of names.split(/\s+/)) classes.add(c);
  }
  for (const r of REPRESENTATIONS) ids.add(`representation-${r}`);  return { ids, classes };
})();
/** Whether a compound names a button by its id or one of its classes (the look buttons by their ids' `look-`). */
function namesButton(compound: string): boolean {
  for (const [, mark, name] of compound.matchAll(/([#.])([\w-]+)/g)) {
    if (mark === "#" ? BUTTON_NAMES.ids.has(name) || name.startsWith("look-") : BUTTON_NAMES.classes.has(name)) return true;
  }
  return false;
}

test("taller: the buttons are known by their ids and classes, the style panel's and the lists' among them", () => {
  for (const id of ["select-clear", "representation-cartoon", "look-studio", "interactions-run", "pose-keep", "add-object",
    "select-zoom", "copy-settings"]) {
    assert.ok(namesButton(`#${id}`), id);
  }
  for (const c of ["remove-rule", "object-name", "object-more", "part", "chain", "swatch", "primary", "on"]) {
    assert.ok(namesButton(`.${c}`), c);
  }
  for (const other of ["#color", "#rules-note", "#select-target", "#status", "#echo", "#pose-label",
    "#objects", ".object-info"]) {
    assert.ok(!namesButton(other), other);
  }
});

test("taller: no button's text or style rule row's label is cut with an ellipsis, but for the three by design", () => {
  const found = declarations(sheet("taller", "skin.css"));
  const compounds = (part: string) => part.trim().split(/\s+|>|\+|~/).filter(Boolean);
  let exceptions = 0;
  for (const { selector, property, value } of found) {
    if (property !== "text-overflow" || !/ellipsis/.test(value)) continue;
    for (const part of selector.split(",").map((p) => p.trim())) {
      if (ELLIPSIS_BY_DESIGN.includes(part)) {
        exceptions++;
        continue;
      }
      // Every compound, not only the last: a label inside a button is cut as the button's own text would be.
      assert.ok(!compounds(part).some((c) => IN_BUTTON.test(c) || namesButton(c)),
        `${selector} { ${property}: ${value} } cuts a button's or a rule row label's text`);
    }
  }
  assert.equal(exceptions, ELLIPSIS_BY_DESIGN.length, "the labels by design: an object's name, a pose's title, the scenes' button");
  // A group's buttons flow, each as wide as its whole label: never a grid of columns that cuts them.
  const value = (selector: string, property: string) =>
    found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value).pop();
  assert.equal(value(".buttons", "display"), "flex");
  assert.equal(value(".buttons", "flex-wrap"), "wrap");
  assert.equal(value(".buttons button", "flex"), "1 0 auto");
  assert.ok(!found.some((d) => d.selector.split(",").some((p) => /^\.buttons\b|#interactions-/.test(p.trim()))
    && /^grid/.test(d.property)), "a group of buttons laid out as a grid");
  // The Interactions group: its two buttons side by side on one row.
  assert.equal(value("#interactions-panel .buttons", "flex-wrap"), "nowrap");
  // A rule row's label wraps onto as many lines as it needs; the row grows from its 28px.
  assert.equal(value("#style-rules .rule-label", "white-space"), "normal");
  assert.equal(value("#style-rules .rule-label", "overflow"), undefined);
  // An opacity rule's too, as the others' (no rule of its own for its label), beside a range of at least 40px that
  // keeps its width.
  assert.ok(!found.some((d) => d.selector.split(",").some((p) => /rule-opacity\b.*rule-label\b/.test(p))),
    "an opacity rule's label laid out apart from the other rows' labels");
  assert.equal(value("#style-rules .rule-row > *", "flex"), "none");
  assert.ok(Number.parseFloat(value("#style-rules .rule-opacity", "width") ?? "0") >= 40, "the rule's range is usable");
  assert.equal(value("#style-rules li", "min-height"), "var(--row-h)");
  assert.equal(value("#style-rules li", "height"), undefined);
  assert.equal(value("#style-rules li", "white-space"), undefined);
});

test("taller: the strip is a button but for the status and the render state, the status giving way before the echo", () => {
  const found = declarations(sheet("taller", "skin.css"));
  assert.deepEqual(found.filter((d) => /^background/.test(d.property) && /#(echo|status|fps|gpu)\b/.test(d.selector)), [],
    "an item of the strip has a box");
  const value = (selector: string, property: string) =>
    found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value).pop();
  assert.deepEqual(found.filter((d) => d.property === "display" && /#gpu\b/.test(d.selector)).map((d) => d.value), ["none"]);
  // The button takes the room left; the items after it each draw the rule before them, and an empty one takes no room.
  assert.deepEqual([value("#console-toggle", "flex"), value("#console-toggle", "min-width")], ["1 1 auto", "0"]);
  assert.equal(value("#status, #fps", "border-left"), "var(--bw) solid var(--console-line)");
  assert.equal(value("#status:empty, #fps:empty", "display"), "none");
  // Both cut at their end, never their start, and only where there is no room; the status first.
  for (const id of ["#echo", "#status"]) {
    assert.equal(value(id, "text-overflow"), "ellipsis", id);
    assert.equal(value(id, "min-width"), "0", id);
    assert.equal(value(id, "direction"), undefined, id);
    assert.ok(!found.some((d) => /^max-(width|inline-size)$/.test(d.property)
      && d.selector.split(",").some((p) => p.trim().endsWith(id))), `${id} capped`);
  }
  assert.ok(Number(value("#status", "flex")?.split(" ")[1]) >= 1000, "the status does not give way first");
  // Open, the echo does not show; a refusal is in the error's colour.
  assert.equal(value("body[data-dock=console] #echo", "display"), "none");
  assert.equal(value("#echo.echo-error", "color"), "var(--console-error)");
});

test("taller: the console's field is light on the dark, 14px mono at 4.5:1 or more, outlined while it has the focus", () => {
  const found = declarations(sheet("taller", "skin.css"));
  const value = (selector: string, property: string) =>
    found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value).pop();
  const token = (selector: string, property: string) => value(selector, property)?.match(/^var\((--[\w-]+)\)$/)?.[1] ?? "";
  assert.deepEqual(["#console", "#console-input", "#console-line"].map((s) => backgroundToken("taller", s)),
    ["--console", "--raised", "--sunk"]);
  assert.equal(token("#console-input", "font-family"), "--font-mono");
  assert.equal(tokensOf("taller").get(token("#console-input", "font-size")), "14px");
  for (const [text, on] of [[token("#console-input", "color"), "--raised"], [token("#console-line", "color"), "--sunk"],
    [token("::placeholder", "color"), "--raised"]]) {
    const ratio = contrast(colour("taller", text), colour("taller", on));
    assert.ok(ratio >= 4.5, `${text} on ${on} is ${ratio.toFixed(2)}:1`);
  }
  assert.equal(value("#console-line:focus-within", "outline"), "var(--bw-float) solid var(--focus-dark)");
});

test("taller: a disabled button reads as a button: its edge, fill and drawing kept, its label dimmed, no hand", () => {
  const found = declarations(sheet("taller", "skin.css"));
  let dimmed = false;
  for (const { selector, property, value } of found) {
    const parts = selector.split(",").map((p) => p.trim());
    if (!parts.some((p) => /^button:disabled(:hover|:active)?(::before|::after)?$/.test(p))) continue;
    const where = `${selector} { ${property}: ${value} }`;
    assert.doesNotMatch(property, /^(border|background|box-shadow|content|mask|outline)/, `it loses its edge: ${where}`);
    if (property === "color") {
      assert.equal(value, "var(--text-off) !important", where);
      dimmed = true;
    }
    if (property === "cursor") assert.equal(value, "default !important", where);
  }
  assert.ok(dimmed, "a disabled button's label is not dimmed");
  // No rule of a region or a group takes a disabled button's edge either (the quiet groups' buttons keep their
  // hairline; a swatch keeps its rim, in --hairline).
  for (const { selector, property, value } of found) {
    if (!/^(border|box-shadow)/.test(property)) continue;
    for (const part of selector.split(",").map((p) => p.trim())) {
      if (!/button:disabled/.test(part)) continue;
      assert.fail(`a disabled button loses its edge: ${selector} { ${property}: ${value} }`);
    }
  }
});

test("taller: the title bar's buttons read as buttons, the tabs are alike, the console's scrollbars are dark", () => {
  const found = declarations(sheet("taller", "skin.css"));
  const value = (selector: string, property: string) =>
    found.filter((d) => d.selector === selector && d.property === property).map((d) => d.value);
  // The title bar's buttons: edged in --frame-line (3.2:1 on the frame, below).
  assert.deepEqual(value("#titlebar button", "border-color"), ["var(--frame-line)"]);
  // The right panel's tab: one rule, and one for the selected tab.
  const tab = "#inspector-tabs button";
  for (const property of ["height", "padding", "border", "border-bottom", "border-radius", "background", "color"]) {
    assert.equal(value(tab, property).length, 1, `${tab} { ${property} }`);
  }
  const selected = found.filter((d) => d.property === "background" && d.value === "var(--raised)"
    && d.selector.includes("#inspector-tabs button[aria-selected=true]"));
  assert.equal(selected.length, 1);
  // Nothing else sets a tab's padding, edge or fill.
  for (const { selector, property } of found) {
    if (selector === tab || !/^(padding|border|background|box-shadow)/.test(property)) continue;
    for (const part of selector.split(",").map((p) => p.trim())) {
      if (!/^#inspector-tabs button(\[aria-selected=true\])?$/.test(part)) continue;
      assert.ok(selected[0].selector.includes(part) && property === "background", `${selector} { ${property} }`);
    }
  }
  for (const selector of ["#console", "#console-log"]) {
    assert.deepEqual(value(selector, "scrollbar-color"), ["var(--console-thumb) var(--console)"], selector);
  }
  // One panel surface, the grained pane: the scene list and the right panel.
  for (const selector of ["#scenes", "#inspector"]) {
    assert.deepEqual(value(selector, "background-color"), ["var(--pane)"], selector);
    assert.deepEqual(value(selector, "background-image"), ["var(--tex-grain)"], selector);
    assert.deepEqual(value(selector, "background"), [], selector);
  }
});

test("the WCAG 2 contrast ratio runs from 1 to 21", () => {
  assert.ok(Math.abs(contrast("#000000", "#FFFFFF") - 21) < 1e-9);
  assert.ok(Math.abs(contrast("#FFFFFF", "#000000") - 21) < 1e-9);
  assert.ok(Math.abs(contrast("#777777", "#777777") - 1) < 1e-9);
  assert.ok(Math.abs(contrast("#777777", "#FFFFFF") - 4.48) < 0.01);
});

test("taller: the text pairs hold 4.8:1 and its edge pairs 3.2:1", () => {
  const pairs: [string, string, number][] = [];
  for (const background of ["--pane", "--raised", "--sunk"]) {
    for (const text of ["--text", "--text-2", "--pencil", "--sel-text", "--danger"]) pairs.push([text, background, 4.8]);
    for (const edge of ["--focus", "--line", "--came", "--text-off"]) pairs.push([edge, background, 3.2]);
  }
  pairs.push(
    ["--frame-text", "--frame", 4.8], ["--frame-text", "--frame-sunk", 4.8],
    ["--frame-text-2", "--frame", 4.8], ["--frame-text-2", "--frame-sunk", 4.8],
    ["--frame-line", "--frame", 3.2],
    ["--focus-dark", "--frame", 3.2], ["--focus-dark", "--frame-sunk", 3.2], ["--focus-dark", "--console", 3.2],
    ["--sel-on", "--sel", 4.8],
    ["--primary-text", "--primary-fill", 4.8], ["--primary-fill", "--pane", 3.2],
    ["--pick-text", "--pick-fill", 4.8],
    ["--console-text", "--console", 4.8], ["--console-text-2", "--console", 4.8],
    ["--console-error", "--console", 4.8], ["--tag", "--console", 4.8], ["--tag-click", "--console", 4.8],
    ["--console-text", "--console-field", 4.8], ["--console-text-2", "--console-field", 4.8],
    ["--console-line", "--console", 3.2],
  );
  for (const [fore, back, least] of pairs) {
    const ratio = contrast(colour("taller", fore), colour("taller", back));
    assert.ok(ratio >= least, `${fore} on ${back} is ${ratio.toFixed(2)}:1, under ${least}:1`);
  }
});

/** The forbidden properties of the taller skin.css: no filters, blending, clipping, borders from images, transforms. */
const TALLER_FORBIDDEN = new Set([
  "filter", "backdrop-filter", "mix-blend-mode", "clip-path", "border-image", "transform", "rotate", "will-change",
]);

test("taller: skin.css has no filter, blend, clip, border image, transform, motion, dashes or dots, and masks only pseudo-elements", () => {
  for (const { selector, property, value } of declarations(sheet("taller", "skin.css"))) {
    const where = `${selector} { ${property}: ${value} }`;
    assert.ok(!TALLER_FORBIDDEN.has(property), `a forbidden property in ${where}`);
    assert.doesNotMatch(property, /^(animation|transition)/, `motion in ${where}`);
    assert.doesNotMatch(value, /dashed|dotted/i, `a dashed or dotted line in ${where}`);
    if (property === "mask" || property === "-webkit-mask") {
      for (const part of selector.split(",")) {
        assert.match(part.trim(), /::(before|after)$/, `a mask outside a pseudo-element in ${where}`);
      }
    }
  }
});

test("taller: its textures are its own small files, its SVGs hold no script, image, filter or colour, and its logo is the app's", () => {
  const folder = new URL("../static/skins/taller/", import.meta.url);
  const tokens = tokensOf("taller");
  // The logo (the no-WebGPU notice's) is the app's own, the coloured window the title bar shows.
  assert.equal(tokens.get("--logo"), "url(/logo.svg)");
  assert.ok(existsSync(new URL("../static/logo.svg", import.meta.url)), "logo.svg does not exist");
  const assets = [...tokens].filter(([property]) => /^--tex-/.test(property));
  assert.ok(assets.length > 0);
  const files = new Set<string>();
  for (const [property, value] of assets) {
    const file = value.match(/^url\(\/skins\/taller\/([\w.-]+)\)$/)?.[1];
    assert.ok(file, `${property}: ${value} is not a file of the taller skin`);
    assert.ok(existsSync(new URL(file, folder)), `${property}: ${file} does not exist`);
    files.add(file);
  }
  let total = 0;
  for (const file of readdirSync(folder)) {
    if (!/\.(svg|png)$/.test(file) || !files.has(file)) continue;
    const size = statSync(new URL(file, folder)).size;
    total += size;
    if (!file.endsWith(".svg")) continue;
    assert.ok(size <= 3072, `${file} is ${size} B, over 3,072 B`);
    const svg = readFileSync(new URL(file, folder), "utf8");
    for (const forbidden of ["<script", "<image", "<filter", "href=\"http"]) {
      assert.ok(!svg.includes(forbidden), `${file} contains ${forbidden}`);
    }
    assert.doesNotMatch(svg, /#[0-9a-f]{3,8}\b/i, `${file} has a hex colour`);
    assert.ok(!svg.includes("fill="), `${file} has a fill`);
    assert.ok(!svg.includes("stroke"), `${file} has a stroke`);
  }
  assert.ok(total <= 30720, `the taller assets are ${total} B, over 30,720 B`);
});

test("taller: over the view the pointer is the skin's arrow, its tip where it picks; a closed hand only while it is turning", () => {
  assert.match(tokensOf("taller").get("--pointer") ?? "", /^url\(\/skins\/taller\/pointer\.svg\) 3 3, default$/);
  const svg = readFileSync(new URL("../static/skins/taller/pointer.svg", import.meta.url), "utf8");
  assert.match(svg, /^<svg [^>]*width="24" height="24" viewBox="-3 -3 24 24"><path d="M0 0 /); // the tip, 3 pixels in
  const cursors = declarations(sheet("taller", "skin.css")).filter((d) => d.property === "cursor" && /canvas/.test(d.selector));
  assert.deepEqual(cursors.map((d) => [d.selector, d.value]), [["canvas", "var(--pointer)"], ["canvas.turning", "grabbing"]]);
});

test("taller: tokens.css declares the bundled fonts, each swapped in when loaded, IBM Plex Mono the mono", () => {
  const faces = fontFaces(sheet("taller", "tokens.css")).map((face) => {
    assert.equal(face.get("font-display"), "swap");
    const file = face.get("src")?.match(/^url\("\/fonts\/([\w.-]+\.woff2)"\) format\("woff2"\)$/)?.[1];
    assert.ok(file, `the src of ${face.get("font-family")} is not a bundled woff2`);
    assert.ok(existsSync(new URL(`../static/fonts/${file}`, import.meta.url)), `${file} is not bundled`);
    return [face.get("font-family")?.replace(/^"(.*)"$/, "$1"), face.get("font-weight"), file];
  });
  assert.deepEqual(faces, [
    ["Fraunces", "100 900", "fraunces.woff2"],
    ["Recursive", "300 1000", "recursive.woff2"],
    ["IBM Plex Mono", "400", "ibm-plex-mono-400.woff2"],
    ["IBM Plex Mono", "500", "ibm-plex-mono-500.woff2"],
  ]);
  const tokens = tokensOf("taller");
  assert.equal(tokens.get("--font-mono"), "\"IBM Plex Mono\", ui-monospace, Consolas, monospace");
  assert.equal(tokens.get("--font-ui"), "\"Recursive\", system-ui, sans-serif");
  assert.equal(tokens.get("--font-display"), "\"Fraunces\", Georgia, serif");
});

/** The texels of an 8-bit grey + alpha PNG (colour type 4, not interlaced, every row filter 0), as [grey, alpha]. */
function greyAlphaTexels(png: Buffer): [number, number][] {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "not a PNG");
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const chunk = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      assert.equal(chunk[8], 8, "the bit depth is not 8");
      assert.equal(chunk[9], 4, "the colour type is not grey + alpha (4)");
      assert.equal(chunk[12], 0, "the PNG is interlaced");
    }
    if (type === "IDAT") data.push(chunk);
    at += 12 + length;
  }
  assert.ok(width > 0 && height > 0, "no IHDR");
  const raw = inflateSync(Buffer.concat(data));
  const stride = 1 + 2 * width;
  assert.equal(raw.length, stride * height, "the image data is not width × height");
  const texels: [number, number][] = [];
  for (let row = 0; row < height; row++) {
    assert.equal(raw[row * stride], 0, `row ${row} is not filter 0`);
    for (let x = 0; x < width; x++) texels.push([raw[row * stride + 1 + 2 * x], raw[row * stride + 2 + 2 * x]]);
  }
  return texels;
}

/** The grey `grey` at alpha `alpha` (0–255) over the colour #RRGGBB, as #RRGGBB. */
function over(grey: number, alpha: number, back: string): string {
  const a = alpha / 255;
  return "#" + [1, 3, 5].map((i) => {
    const channel = Math.round(grey * a + parseInt(back.slice(i, i + 2), 16) * (1 - a));
    return channel.toString(16).padStart(2, "0");
  }).join("");
}

test("taller: the grain is faint, and text and edges hold 4.5:1 and 3:1 on its strongest texel over the pane", () => {
  const texels = greyAlphaTexels(readFileSync(new URL("../static/skins/taller/grain.png", import.meta.url)));
  const largest = texels.reduce((most, [, alpha]) => Math.max(most, alpha), 0);
  assert.ok(largest <= 13, `the grain's largest alpha is ${largest}/255, over 13/255`);
  const greys = new Set(texels.filter(([, alpha]) => alpha === largest).map(([grey]) => grey));
  for (const grey of greys) {
    const texel = over(grey, largest, colour("taller", "--pane"));
    const pairs: [string, number][] = [
      ["--text", 4.5], ["--text-2", 4.5], ["--pencil", 4.5], ["--sel-text", 4.5], ["--danger", 4.5],
      ["--line", 3], ["--came", 3], ["--focus", 3],
    ];
    for (const [fore, least] of pairs) {
      const ratio = contrast(colour("taller", fore), texel);
      assert.ok(ratio >= least, `${fore} on the grain (${texel}) is ${ratio.toFixed(2)}:1, under ${least}:1`);
    }
  }
});

/** The OKLCH chroma and hue (degrees, 0–360) of a colour #RRGGBB. */
function oklch(hex: string): { chroma: number; hue: number } {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { chroma: Math.hypot(A, B), hue: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

test("OKLCH: grey has no chroma, and pure red is the known chroma and hue", () => {
  assert.ok(oklch("#808080").chroma < 1e-4);
  const red = oklch("#FF0000");
  assert.ok(Math.abs(red.chroma - 0.2577) < 0.001 && Math.abs(red.hue - 29.23) < 0.1, `${red.chroma} ${red.hue}`);
});

test("taller: only the selection is amber; the surfaces are near grey", () => {
  assert.equal(tokensOf("taller").get("--sel"), "#F2B640");
  const exempt = new Set(["--sel", "--sel-text", "--danger", "--console-error"]);
  for (const { selector, property, value } of declarations(sheet("taller", "tokens.css"))) {
    if (exempt.has(property)) continue;
    for (const [hex] of value.matchAll(/#[0-9a-f]{6}\b/gi)) {
      const { chroma, hue } = oklch(hex);
      if (hue >= 25 && hue <= 75) {
        assert.ok(chroma <= 0.06, `${property} (${selector}) is ${hex}: hue ${hue.toFixed(1)}, chroma ${chroma.toFixed(3)}`);
      }
    }
  }
  for (const surface of ["--pane", "--raised", "--sunk"]) {
    const { chroma } = oklch(colour("taller", surface));
    assert.ok(chroma <= 0.02, `${surface} has chroma ${chroma.toFixed(3)}`);
  }
});

test("taller: no motion", () => {
  const tokens = tokensOf("taller");
  assert.equal(tokens.get("--dur-fast"), "0ms");
  assert.equal(tokens.get("--dur-slow"), "0ms");
});
