import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_STYLE } from "../src/core/palette.ts";
import { type CommandResult, Commands } from "../src/session/commands.ts";
import { crc32 } from "../src/core/print.ts";
import { captureFigure, CUSTOM_LENGTH, CUSTOM_SIZE, DEFAULT_DPI, exportLine, type ExportLine, fieldName,
  type FigureHost, figureName, figureOf, figureSays, type FigureView, lengthPixels, NAME_MESSAGE, OrbitalRefreshes, parseFigure,
  printWidth, registerFigureCommands, savedPath, VIEW_CHANGED } from "../src/session/figure_commands.ts";
import { CommandError } from "../src/session/grammar.ts";
import { Session } from "../src/session/session.ts";
import { Stage } from "../src/session/stage.ts";
import { registerViewCommands } from "../src/session/view_commands.ts";

/** A host whose capture and post record their calls (the capture's options when it has any); the post answers
 * `answer` (or fails, or the capture does). The view's aspect is `aspect` (16/9). The capture gives `png` (four bytes
 * by default), the bodies posted are kept. */
function fakeHost(options: { answer?: unknown; captureFails?: boolean; postFails?: boolean; aspect?: number;
  png?: Uint8Array<ArrayBuffer> } = {}) {
  const calls: unknown[][] = [];
  const bodies: Blob[] = [];
  const host: FigureHost = {
    capture: (width, height, samples, figure) => {
      const pixels = typeof height === "number" ? height : height();
      calls.push(["capture", width, pixels, samples, ...(Object.keys(figure).length ? [figure] : [])]);
      if (options.captureFails) return Promise.reject(new Error("device lost"));
      return Promise.resolve(new Blob([options.png ?? new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
    },
    post: (path, body) => {
      calls.push(["post", path, body.size]);
      bodies.push(body);
      if (options.postFails) return Promise.reject(new Error(`POST ${path}: 400`));
      return Promise.resolve("answer" in options ? options.answer : { saved: `/inbox/${path.split("/").pop()}.png` });
    },
    aspect: () => options.aspect ?? 16 / 9,
  };
  const commands = new Commands();
  registerFigureCommands(commands, host);
  return { commands, calls, bodies };
}

/** dispatch(line) fails at position with message, and nothing was captured. */
function refused(line: string, position: number, message: string): void {
  const { commands, calls } = fakeHost();
  assert.deepEqual(commands.dispatch(line, "console"), { ok: false, position, message }, line);
  assert.deepEqual(calls, [], line);
}

test("png is registered alone", () => {
  assert.deepEqual(fakeHost().commands.names(), ["png"]);
});

test("png reads a name and an optional size, 1600×900 by default", () => {
  assert.deepEqual(parseFigure("png figure 640 360"), { name: "figure", width: 640, height: 360 });
  assert.deepEqual(parseFigure("png default"), { name: "default", width: 1600, height: 900 });
  assert.deepEqual(parseFigure("  PNG   A-b_9  16\t8192 "), { name: "A-b_9", width: 16, height: 8192 });
  assert.deepEqual(parseFigure(`png ${"x".repeat(64)}`), { name: "x".repeat(64), width: 1600, height: 900 });
});

test("png takes 1200x900 as 1200 900, each number refused at its own place", () => {
  assert.deepEqual(parseFigure("png fig 1200x900"), { name: "fig", width: 1200, height: 900 });
  assert.deepEqual(parseFigure("png 4x4 640x360 dpi 300 card"), { name: "4x4", width: 640, height: 360, dpi: 300, card: 24 });
  refused("png fig 1200x9", 13, "a size is 16 to 8192");
  refused("png fig 9000x900", 8, "a size is at most 8192 px, not 9000");
  refused("png fig 1200x900 2", 17, "unknown word '2': after the sizes png takes dpi N, transparent and card");
  refused("png fig 1200x", 8, "a size is 16 to 8192 px, or a length: 85mm, 8.5cm, 3.35in");
});

test("png refuses a missing name, a bad name, a bad or half size and more words, at the word", () => {
  refused("png", 3, "'png' takes NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]");
  refused("png   ", 6, "'png' takes NAME [WIDTH [HEIGHT]] [dpi N] [transparent] [card]");
  refused("png ../escape", 4, "a name is letters, digits, - and _: png fig 1200 900");
  refused("png figure.png", 4, "a name is letters, digits, - and _: png fig 1200 900");
  refused("png fig.ure 640 360", 4, "a name is letters, digits, - and _: png fig 1200 900");
  refused(`png ${"x".repeat(65)}`, 4, "a name is letters, digits, - and _: png fig 1200 900");
  refused("png fig 8 8", 8, "a size is 16 to 8192");
  refused("png fig 640 15", 12, "a size is 16 to 8192");
  refused("png fig 20000 100", 8, "a size is at most 8192 px, not 20000");
  refused("png fig 640 8193", 12, "a size is at most 8192 px, not 8193");
  refused("png fig 64.5 100", 8, "a size is 16 to 8192 px, or a length: 85mm, 8.5cm, 3.35in");
  refused("png fig +640 360", 8, "a size is 16 to 8192 px, or a length: 85mm, 8.5cm, 3.35in");
  refused("png fig 640", 11, "a width in pixels needs its height");
  refused("png fig 640 transparent", 12, "a width in pixels needs its height");
  refused("png fig 640 360 2", 16, "unknown word '2': after the sizes png takes dpi N, transparent and card");
  assert.throws(() => parseFigure("png"), CommandError);
});

test("png reads lengths at a dpi, 300 by default, the height left out to follow", () => {
  assert.deepEqual(parseFigure("png a 85mm"), { name: "a", width: 1004, height: null, dpi: 300, at: 6 });
  assert.deepEqual(parseFigure("png a 85mm 60mm dpi 600"), { name: "a", width: 2008, height: 1417, dpi: 600 });
  assert.deepEqual(parseFigure("png a 8.5cm 6cm DPI 600"), { name: "a", width: 2008, height: 1417, dpi: 600 });
  assert.deepEqual(parseFigure("png a 3.35in 2.5IN"), { name: "a", width: 1005, height: 750, dpi: 300 });
  assert.deepEqual(parseFigure("png a 85.mm .5in dpi 72"), { name: "a", width: 241, height: 36, dpi: 72 });
  assert.equal(lengthPixels(85, "mm", 300), 1004);
  assert.equal(lengthPixels(178, "mm", 600), 4205);
  assert.equal(DEFAULT_DPI, 300);
});

test("equal lengths in any unit come to the same pixels, even on a half pixel", () => {
  // 3.035 in and 77.089 mm are both 910.5 px at 300 dpi: rounded up alike, where floats split them 911 and 910.
  assert.equal(lengthPixels("3.035", "in", 300), 911);
  assert.equal(lengthPixels("77.089", "mm", 300), 911);
  assert.equal(lengthPixels("7.7089", "cm", 300), 911);
  assert.equal(lengthPixels(3.035, "in", 300), 911);
  assert.deepEqual(parseFigure("png a 3.035in 77.089mm"), { name: "a", width: 911, height: 911, dpi: 300 });
  assert.deepEqual(parseFigure("png a 85mm 8.5CM"), { name: "a", width: 1004, height: 1004, dpi: 300 });
});

test("an unknown word right after NAME is named, a number following it or not", () => {
  refused("png fig tranparent", 8, "unknown word 'tranparent': after the sizes png takes dpi N, transparent and card");
  refused("png fig transparent tranparent", 20,
    "unknown word 'tranparent': after the sizes png takes dpi N, transparent and card");
  refused("png fig wide", 8, "unknown word 'wide': after the sizes png takes dpi N, transparent and card");
  refused("png fig wide 360", 8, "unknown word 'wide': after the sizes png takes dpi N, transparent and card");
  refused("png fig dppi 300", 8, "unknown word 'dppi': after the sizes png takes dpi N, transparent and card");
  refused("png fig dppi 300 transparent", 8, "unknown word 'dppi': after the sizes png takes dpi N, transparent and card");
  refused("png fig mm", 8, "a size is 16 to 8192 px, or a length: 85mm, 8.5cm, 3.35in");
});

test("fit is gone: refused as an unknown word, named, wherever it stands", () => {
  refused("png fig fit", 8, "unknown word 'fit': after the sizes png takes dpi N, transparent and card");
  refused("png fig 85mm fit", 13, "unknown word 'fit': after the sizes png takes dpi N, transparent and card");
  refused("png fig 800 600 FIT", 16, "unknown word 'FIT': after the sizes png takes dpi N, transparent and card");
  refused("png fig 85mm transparent fit", 25, "unknown word 'fit': after the sizes png takes dpi N, transparent and card");
});

test("png's words after the sizes: dpi N and transparent, in any order, each optional", () => {
  assert.deepEqual(parseFigure("png a 1200 900 dpi 300"), { name: "a", width: 1200, height: 900, dpi: 300 });
  assert.deepEqual(parseFigure("png a 800 600 transparent"), { name: "a", width: 800, height: 600, transparent: true });
  assert.deepEqual(parseFigure("png a TRANSPARENT"), { name: "a", width: 1600, height: 900, transparent: true });
  assert.deepEqual(parseFigure("png a dpi 2400"), { name: "a", width: 1600, height: 900, dpi: 2400 });
  assert.deepEqual(parseFigure("png a 85mm transparent dpi 600"),
    { name: "a", width: 2008, height: null, dpi: 600, transparent: true, at: 6 });
});

test("card goes after the sizes, in any order with dpi N and transparent, read as the place where it is", () => {
  assert.deepEqual(parseFigure("png a card"), { name: "a", width: 1600, height: 900, card: 6 });
  assert.deepEqual(parseFigure("png a 800 600 CARD dpi 300"), { name: "a", width: 800, height: 600, dpi: 300, card: 14 });
  assert.deepEqual(parseFigure("png a 800 600 dpi 300 transparent card"),
    { name: "a", width: 800, height: 600, dpi: 300, transparent: true, card: 34 });
  assert.deepEqual(parseFigure("png a 85mm card transparent"),
    { name: "a", width: 1004, height: null, dpi: 300, transparent: true, card: 11, at: 6 });
  assert.deepEqual(parseFigure("png card"), { name: "card", width: 1600, height: 900 }); // a name
  refused("png a card 800 600", 11, "unknown word '800': after the sizes png takes dpi N, transparent and card");
});

test("a card without a selection is refused at its word, nothing captured", () => {
  refused("png fig 800 600 card", 16, "a card needs a selection: what the picture is of");
  refused("png fig transparent card dpi 300", 20, "a card needs a selection: what the picture is of");
});

test("with card, png's final answer is its line, then the card's; without it, its line alone", async () => {
  const asked: unknown[] = [], commands = new Commands(), pictures: Blob[] = [];
  registerFigureCommands(commands, { aspect: () => 1, post: async () => ({ saved: "/r/fig.png" }), selected: () => true,
    capture: async (_width, _height, _samples, options) => {
      asked.push(options);
      return pictures[pictures.push(new Blob([onePixelPng()])) - 1];
    },
    of: () => "pose 4", card: (png) => (png === pictures.at(-1) ? ["of · A:HEM 142 · 43 atoms", "seen · 83% · 212 × 160 px"] : null) });
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok && result.later);
    const final = await result.later;
    assert.ok(final.ok);
    return [result.text, final.text];
  };
  const [first, last] = ["png fig.png · 640×480 · saving…", "png fig.png · 640×480 · pose 4 · saved /r/fig.png"];
  assert.deepEqual(await run("png fig 640 480 card"), [first, `${last}\nof · A:HEM 142 · 43 atoms\nseen · 83% · 212 × 160 px`]);
  assert.deepEqual(await run("png fig 640 480"), [first, last]);
  await run("png fig transparent card");
  assert.deepEqual(asked, [{ card: true }, {}, { transparent: true, card: true }]);
});

test("png refuses past 8192 px saying the pixels, a dpi out of range, mixed sizes and unknown words", () => {
  refused("png x 300mm dpi 1200", 6, "a size is at most 8192 px: 300mm at 1200 dpi is 14173 px");
  refused("png x 85mm 700mm", 11, "a size is at most 8192 px: 700mm at 300 dpi is 8268 px");
  refused("png x 1mm", 6, "a size is 16 to 8192: 1mm at 300 dpi is 12 px");
  refused("png x 85mm dpi 10", 15, "dpi is 72 to 2400");
  refused("png x 85mm dpi 2401", 15, "dpi is 72 to 2400");
  refused("png x 85mm dpi", 14, "dpi is 72 to 2400");
  refused("png x 85mm dpi 300.5", 15, "dpi is 72 to 2400");
  refused("png x mm", 6, "a size is 16 to 8192 px, or a length: 85mm, 8.5cm, 3.35in");
  refused("png x 85 mm", 9, "unknown word 'mm': after the sizes png takes dpi N, transparent and card");
  refused("png x 85mm sparkle", 11, "unknown word 'sparkle': after the sizes png takes dpi N, transparent and card");
  refused("png x 85mm 600", 11, "the two sizes are both pixels or both lengths");
  refused("png x 800 60mm", 10, "the two sizes are both pixels or both lengths");
});

/** A PNG of one white pixel, made by hand: the signature, IHDR, IDAT (zlib, stored) and IEND, their CRCs right. */
function onePixelPng(): Uint8Array<ArrayBuffer> {
  const chunk = (type: string, data: number[]) => {
    const body = new Uint8Array([...type].map((c) => c.charCodeAt(0)).concat(data));
    const crc = crc32(body);
    const length = data.length;
    return [length >>> 24, (length >>> 16) & 255, (length >>> 8) & 255, length & 255, ...body,
      crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
  };
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    ...chunk("IDAT", [120, 1, 1, 4, 0, 251, 255, 0, 255, 255, 255, 5, 254, 2, 254]),
    ...chunk("IEND", [])]);
}

/** The pHYs of a PNG's bytes, as [x, y, unit], or null. */
function physOf(bytes: Uint8Array): number[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "pHYs") {
      return [view.getUint32(at + 8), view.getUint32(at + 12), bytes[at + 16]];
    }
  }
  return null;
}

test("png in lengths: the height follows the view's aspect; the PNG carries its dpi", async () => {
  const { commands, calls, bodies } = fakeHost({ aspect: 2, png: onePixelPng() });
  const result = commands.dispatch("png a 85mm", "console");
  assert.ok(result?.ok && result.later);
  assert.equal(result.text, "png a.png · 1004×502 · 300 dpi · saving…");
  assert.deepEqual(await result.later, { ok: true, text: "png a.png · 1004×502 · 300 dpi · saved /inbox/a.png" });
  assert.deepEqual(physOf(new Uint8Array(await bodies[0].arrayBuffer())), [11811, 11811, 1]);
  const clear = commands.dispatch("png b 85mm dpi 600 transparent", "console");
  assert.ok(clear?.ok && clear.later);
  assert.equal(clear.text, "png b.png · 2008×1004 · 600 dpi · saving…");
  await clear.later;
  assert.deepEqual(physOf(new Uint8Array(await bodies[1].arrayBuffer())), [23622, 23622, 1]);
  assert.deepEqual(calls.filter((c) => c[0] === "capture"),
    [["capture", 1004, 502, 32], ["capture", 2008, 1004, 32, { transparent: true }]]);
  // A height past 8192 is refused at the width, saying the pixels.
  const tall = fakeHost({ aspect: 0.1 }).commands.dispatch("png d 85mm", "console");
  assert.deepEqual(tall, { ok: false, position: 6, message: "a size is at most 8192 px: the height is 10040 px" });
});

test("a figure in pixels carries a pHYs only with dpi; without the new words it is as before", async () => {
  const { commands, calls, bodies } = fakeHost({ png: onePixelPng() });
  const plain = commands.dispatch("png a 800 600", "console");
  assert.ok(plain?.ok && plain.later);
  assert.equal(plain.text, "png a.png · 800×600 · saving…");
  await plain.later;
  assert.equal(physOf(new Uint8Array(await bodies[0].arrayBuffer())), null);
  assert.deepEqual(new Uint8Array(await bodies[0].arrayBuffer()), onePixelPng());
  const dpi = commands.dispatch("png b 1200 900 dpi 300", "console");
  assert.ok(dpi?.ok && dpi.later);
  assert.deepEqual(await dpi.later, { ok: true, text: "png b.png · 1200×900 · 300 dpi · saved /inbox/b.png" });
  assert.deepEqual(physOf(new Uint8Array(await bodies[1].arrayBuffer())), [11811, 11811, 1]);
  assert.deepEqual(calls.filter((c) => c[0] === "capture"), [["capture", 800, 600, 32], ["capture", 1200, 900, 32]]);
});

test("png answers 'saving…' at once, then where the server saved it", async () => {
  const { commands, calls } = fakeHost();
  const result = commands.dispatch("png figure 640 360", "remote");
  assert.ok(result?.ok);
  assert.equal(result.text, "png figure.png · 640×360 · saving…");
  assert.ok(result.later instanceof Promise);
  assert.deepEqual(await result.later, { ok: true, text: "png figure.png · 640×360 · saved /inbox/figure.png" });
  assert.deepEqual(calls, [["capture", 640, 360, 32], ["post", "/api/image/figure", 4]]);
});

test("png says with the file saved what the figure captured leaves out, if anything", async () => {
  let left: string | null = null;
  const commands = new Commands();
  registerFigureCommands(commands, { aspect: () => 1, leftOut: () => left,
    capture: async () => {
      left = "1 Fe-Fe contact not drawn";
      return new Blob([onePixelPng()], { type: "image/png" });
    },
    post: async () => {
      left = null; // another figure, captured while this one is posted
      return { saved: "/r/fig.png" };
    } });
  const run = async (line: string) => {
    const result = commands.dispatch(line, "console");
    assert.ok(result?.ok && result.later);
    const final = await result.later;
    assert.ok(final.ok);
    return [result.text, final.text, savedPath(final)];
  };
  assert.deepEqual(await run("png fig 640 480"), ["png fig.png · 640×480 · saving…",
    "png fig.png · 640×480 · 1 Fe-Fe contact not drawn · saved /r/fig.png",
    "1 Fe-Fe contact not drawn · saved /r/fig.png"]);
  assert.equal((await run("png fig 1in dpi 72"))[1],
    "png fig.png · 72×72 · 72 dpi · 1 Fe-Fe contact not drawn · saved /r/fig.png");
});

test("png's final answer says what that figure is of, then what it leaves out; the Figure tab only what it did", async () => {
  const said = async (of: string | null, left: string | null = null) => {
    const commands = new Commands(), pictures: Blob[] = [];
    registerFigureCommands(commands, { aspect: () => 1, post: async () => ({ saved: "/r/fig.png" }),
      capture: async () => pictures[pictures.push(new Blob([onePixelPng()])) - 1],
      of: (png) => (png === pictures[0] ? of : "another's"), leftOut: () => left });
    const result = commands.dispatch("png fig", "console");
    assert.ok(result?.ok && result.later);
    assert.equal(result.text, "png fig.png · 1600×900 · saving…");
    const final = await result.later;
    assert.ok(final.ok);
    return [final.text, savedPath(final)];
  };
  const pose = figureOf({ pose: 4 }), frame = figureOf({ frame: [200, 1000] }), orbital = figureOf({ orbital: [21, "HOMO"] });
  assert.deepEqual(await said(pose), ["png fig.png · 1600×900 · pose 4 · saved /r/fig.png", "saved /r/fig.png"]);
  assert.deepEqual(await said(frame), ["png fig.png · 1600×900 · frame 200 / 1000 · saved /r/fig.png", "saved /r/fig.png"]);
  assert.deepEqual(await said(orbital), ["png fig.png · 1600×900 · orbital 21 · HOMO · saved /r/fig.png", "saved /r/fig.png"]);
  assert.deepEqual(await said(figureOf({ frame: [3, 3], pose: 4, orbital: [2, "beta-LUMO+1"] }), "1 Fe-Fe contact not drawn"),
    ["png fig.png · 1600×900 · frame 3 / 3 · pose 4 · orbital 2 · beta-LUMO+1 · 1 Fe-Fe contact not drawn · saved /r/fig.png",
      "1 Fe-Fe contact not drawn · saved /r/fig.png"]);
  // The contacts, the atoms the plane cuts and the labels, any of them, in this order.
  const contact = "1 Fe-Fe contact not drawn", cut = "clip cuts 3 of the 9 atoms selected";
  const labels = "labels not drawn: 2 without room (A:ASP 189, SER 190), 1 of hidden atoms (HIS 57)";
  for (const left of [[cut], [labels], [cut, labels], [contact, labels], [contact, cut, labels], ["clip cuts 1 of the 1 atom selected"]]) {
    const text = left.join(" · ");
    assert.deepEqual(await said(pose, text), [`png fig.png · 1600×900 · pose 4 · ${text} · saved /r/fig.png`,
      `${text} · saved /r/fig.png`]);
  }
  assert.equal(figureOf({}), null);
  assert.deepEqual(await said(null), ["png fig.png · 1600×900 · saved /r/fig.png", "saved /r/fig.png"]);
});

test("png at the default size captures 1600×900 with 32 samples", async () => {
  const { commands, calls } = fakeHost({ answer: { saved: "/home/me/results/default.png" } });
  const result = commands.dispatch("png default", "console");
  assert.ok(result?.ok);
  assert.equal(result.text, "png default.png · 1600×900 · saving…");
  assert.deepEqual(await result.later,
    { ok: true, text: "png default.png · 1600×900 · saved /home/me/results/default.png" });
  assert.deepEqual(calls, [["capture", 1600, 900, 32], ["post", "/api/image/default", 4]]);
});

test("png's final answer is an error when the capture or the post fails, or the server says no path", async () => {
  const cases: [Parameters<typeof fakeHost>[0], string][] = [
    [{ captureFails: true }, "figure.png not saved: device lost"],
    [{ postFails: true }, "figure.png not saved: POST /api/image/figure: 400"],
    [{ answer: { error: "invalid name" } }, "figure.png not saved: the server did not say where it saved the image"],
    [{ answer: null }, "figure.png not saved: the server did not say where it saved the image"],
  ];
  for (const [options, message] of cases) {
    const { commands } = fakeHost(options);
    const result = commands.dispatch("png figure", "console");
    assert.ok(result?.ok && result.later);
    const final: CommandResult = await result.later;
    assert.deepEqual(final, { ok: false, position: 0, message });
  }
});

/** exportLine's line; fails if it refused. */
function lineOf(out: ExportLine): string {
  assert.ok("line" in out, JSON.stringify(out));
  return out.line;
}

test("Save PNG's line: a preset's size, Custom's fields, the default name SCENE-LOOK", () => {
  assert.deepEqual(exportLine("figure", "3840x2160", "1600", "900"), { line: "png figure 3840 2160" });
  assert.deepEqual(exportLine(" figure ", "1920x1080", "", ""), { line: "png figure 1920 1080" });
  assert.deepEqual(exportLine("figure", CUSTOM_SIZE, "800", "600"), { line: "png figure 800 600" });
  assert.deepEqual(exportLine("figure", CUSTOM_SIZE, 1200, 675), { line: "png figure 1200 675" });
  assert.equal(CUSTOM_SIZE, "custom");
  assert.equal(figureName("3ptb", "studio"), "3ptb-studio");
  assert.equal(figureName("", "swift"), "swift");
  assert.deepEqual(exportLine(figureName("trp-cage", "illustration"), "7680x4320", "1600", "900"),
    { line: "png trp-cage-illustration 7680 4320" });
  // Each line is png's own: parsed as typed, refused where typed it would be.
  assert.deepEqual(parseFigure(lineOf(exportLine("figure", CUSTOM_SIZE, "800", "600"))),
    { name: "figure", width: 800, height: 600 });
  const { commands } = fakeHost();
  assert.deepEqual(commands.dispatch(lineOf(exportLine("figure", CUSTOM_SIZE, "", "600")), "panel"),
    { ok: false, position: 11, message: "a size is 16 to 8192" });
});

test("Save PNG's line with a print width, the dpi menu and Transparent; each off, the line as before", () => {
  // The controls at their start: the line Save PNG always sent.
  assert.deepEqual(exportLine("figure", "3840x2160", "1600", "900", { dpi: "300", length: "85",
    transparent: false }), { line: "png figure 3840 2160" });
  assert.deepEqual(exportLine("figure", "85mm", "", "", { dpi: "300" }), { line: "png figure 85mm dpi 300" });
  assert.deepEqual(exportLine("figure", "114mm", "", "", { dpi: "600" }), { line: "png figure 114mm dpi 600" });
  assert.deepEqual(exportLine("figure", "178mm", "", ""), { line: "png figure 178mm dpi 300" });
  assert.deepEqual(exportLine("figure", CUSTOM_LENGTH, "", "", { dpi: "600", length: " 120.5 " }),
    { line: "png figure 120.5mm dpi 600" });
  assert.deepEqual(exportLine("figure", CUSTOM_LENGTH, "", "", { length: "" }), { line: "png figure 0mm dpi 300" });
  assert.deepEqual(exportLine("figure", "1920x1080", "", "", { dpi: "600" }), { line: "png figure 1920 1080" });
  assert.deepEqual(exportLine("figure", CUSTOM_SIZE, "800", "600", { transparent: true }),
    { line: "png figure 800 600 transparent" });
  assert.deepEqual(exportLine("figure", "85mm", "", "", { dpi: "300", transparent: true }),
    { line: "png figure 85mm dpi 300 transparent" });
  assert.deepEqual(exportLine("bad name", "85mm", "", "", { transparent: true }), { refused: NAME_MESSAGE });
  assert.equal(printWidth("85mm"), true);
  assert.equal(printWidth(CUSTOM_LENGTH), true);
  assert.equal(printWidth("3840x2160"), false);
  assert.equal(printWidth(CUSTOM_SIZE), false);
  // Each line is png's own.
  assert.deepEqual(parseFigure(lineOf(exportLine("figure", "85mm", "", "", { dpi: "600", transparent: true }))),
    { name: "figure", width: 2008, height: null, dpi: 600, transparent: true, at: 11 });
  const { commands } = fakeHost();
  assert.deepEqual(commands.dispatch(lineOf(exportLine("figure", CUSTOM_LENGTH, "", "", { length: "" })), "panel"),
    { ok: false, position: 11, message: "a size is 16 to 8192: 0mm at 300 dpi is 0 px" });
});

test("Save PNG sends no line for a name png refuses, but png's message for a bad name", () => {
  assert.equal(NAME_MESSAGE, "a name is letters, digits, - and _");
  // A space inside the name: png would read its second word as the width.
  assert.deepEqual(exportLine("bad name!", "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("my figure", "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("my figure", CUSTOM_SIZE, "640", "360"), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("3ptb.pdb-studio", "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("../escape", "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("", "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("   ", CUSTOM_SIZE, "640", "360"), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("x".repeat(65), "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine("x".repeat(64), "1920x1080", "", ""), { line: `png ${"x".repeat(64)} 1920 1080` });
  // png refuses those names with the same message, typed, and a line written well after it.
  refused("png 3ptb.pdb-studio 1920 1080", 4, `${NAME_MESSAGE}: png fig 1200 900`);
});

test("Save PNG's name: the placeholder only for an empty field; a field of spaces is refused, not the placeholder", () => {
  assert.equal(fieldName("", "tryp-studio"), "tryp-studio");
  assert.equal(fieldName("figure", "tryp-studio"), "figure");
  assert.equal(fieldName(" ", "tryp-studio"), " ");
  assert.deepEqual(exportLine(fieldName("", "tryp-studio"), "1920x1080", "", ""),
    { line: "png tryp-studio 1920 1080" });
  assert.deepEqual(exportLine(fieldName(" ", "tryp-studio"), "1920x1080", "", ""), { refused: NAME_MESSAGE });
  assert.deepEqual(exportLine(fieldName("   ", "tryp-studio"), CUSTOM_SIZE, "640", "360"), { refused: NAME_MESSAGE });
});

test("what the picture will measure, for each kind of size; nothing for one png refuses", () => {
  const says = (size: string, width = "", height = "", options = {}, aspect = 1.274) =>
    figureSays(exportLine("figure", size, width, height, options), aspect);
  assert.equal(says("1920x1080"), "1920 × 1080 pixels");
  assert.equal(says("7680x4320", "", "", { dpi: "600", transparent: true }), "7680 × 4320 pixels");
  assert.equal(says(CUSTOM_SIZE, "800", "600"), "800 × 600 pixels");
  assert.equal(says("85mm", "", "", { dpi: "600" }), "85 × 67 mm · 2008 × 1576 pixels");
  assert.equal(says("85mm", "", "", { dpi: "300" }), "85 × 67 mm · 1004 × 788 pixels");
  assert.equal(says("178mm", "", "", { dpi: "300" }, 2), "178 × 89 mm · 2102 × 1051 pixels");
  assert.equal(says(CUSTOM_LENGTH, "", "", { dpi: "300", length: "120.4" }, 1), "120 × 120 mm · 1422 × 1422 pixels");
  // A size out of range, a field empty or no number, a height the view makes too small or too tall, a name refused.
  for (const [width, height] of [["", "600"], ["8", "600"], ["800", "9000"], ["12.5", "600"]]) {
    assert.equal(says(CUSTOM_SIZE, width, height), "", `${width} ${height}`);
  }
  for (const length of ["", "0", "1", "900"]) assert.equal(says(CUSTOM_LENGTH, "", "", { length }), "", length);
  for (const aspect of [0.1, 100]) assert.equal(says("85mm", "", "", {}, aspect), "", String(aspect));
  assert.equal(figureSays({ refused: NAME_MESSAGE }, 1), "");
});

test("the line under Save PNG: saving, then the path saved, or the error", async () => {
  assert.equal(savedPath(null), "");
  assert.equal(savedPath({ ok: true, text: "png figure.png · 640×360 · saving…" }), "saving figure.png…");
  assert.equal(savedPath({ ok: true, text: "png figure.png · 640×360 · saved /home/me/results/figure.png" }),
    "saved /home/me/results/figure.png");
  assert.equal(savedPath({ ok: true, text: "png a.png · 16×16 · saved C:\\results\\a · b.png" }),
    "saved C:\\results\\a · b.png");
  assert.equal(savedPath({ ok: true, text: "png a.png · 1004×502 · 300 dpi · saving…" }), "saving a.png…");
  assert.equal(savedPath({ ok: true, text: "png a.png · 1004×502 · 300 dpi · saved /r/a.png" }), "saved /r/a.png");
  assert.equal(savedPath({ ok: false, position: 0, message: VIEW_CHANGED }), `error at 0: ${VIEW_CHANGED}`);
  assert.equal(savedPath({ ok: false, position: 11, message: "a size is 16 to 8192" }),
    "error at 11: a size is 16 to 8192");
  // From png's own answers, first and final.
  const { commands } = fakeHost({ answer: { saved: "/home/me/results/figure.png" } });
  const result = commands.dispatch(lineOf(exportLine("figure", CUSTOM_SIZE, "640", "360")), "panel");
  assert.equal(savedPath(result), "saving figure.png…");
  assert.ok(result?.ok && result.later);
  assert.equal(savedPath(await result.later), "saved /home/me/results/figure.png");
  const failed = fakeHost({ postFails: true }).commands.dispatch(lineOf(exportLine("figure", "1920x1080", "", "")),
    "panel");
  assert.ok(failed?.ok && failed.later);
  assert.equal(savedPath(await failed.later), "error at 0: figure.png not saved: POST /api/image/figure: 400");
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * The app's figure host, as index.ts builds it: the production captureFigure on a real Stage, with the atoms' redraw
 * count (the style command redraws them) and the orbital refreshes asked for. The render is held as the export in
 * progress; it reads the mesh drawn as it starts and again when released (its last samples), and records both.
 * askRefresh(value) asks for an orbital refresh as the scene commands do: tracked at once, it waits its turn as
 * opening.refreshOrbital does (not for an export), then is held as the refresh in progress until its job is released,
 * which draws the mesh `value`.
 */
function figureApp() {
  const stage = new Stage({ redraw: () => undefined });
  const refreshes = new OrbitalRefreshes();
  const session = new Session({ ...DEFAULT_STYLE }, "studio");
  const state = { redraws: 0, mesh: 0, started: 0, aspect: 16 / 9 };
  const renders: number[][] = [];
  const sizes: number[][] = [];
  let releaseRender: () => void = () => {};
  const view: FigureView = {
    stage,
    redraws: () => state.redraws,
    refreshes,
    render: (width, height) => stage.capture((async () => {
      sizes.push([width, height]);
      state.started++;
      const seen = [state.mesh];
      await new Promise<void>((resolve) => { releaseRender = resolve; });
      seen.push(state.mesh);
      renders.push(seen);
      return new Blob([onePixelPng()], { type: "image/png" });
    })()),
  };
  const posts: string[] = [];
  const commands = new Commands();
  registerViewCommands(commands, { session, changeStyle: (next) => {
    state.redraws++;
    session.setStyle(next);
  }, changeLook: () => undefined, looks: ["studio"] });
  registerFigureCommands(commands, {
    capture: (width, height, samples, options) => captureFigure(view, width, height, samples, options),
    post: (path) => {
      posts.push(path);
      return Promise.resolve({ saved: "/inbox/figure.png" });
    },
    aspect: () => state.aspect,
  });
  const askRefresh = (value: number) => {
    let release: () => void = () => {};
    const job = new Promise<void>((resolve) => { release = resolve; });
    refreshes.track((async () => {
      while (stage.refreshing) await stage.refreshing.catch(() => undefined); // one at a time
      await stage.refresh(job.then(() => { state.mesh = value; }));
    })());
    return release;
  };
  return { commands, state, renders, sizes, posts, askRefresh, releaseRender: () => releaseRender() };
}

test("a following height is worked out as the capture starts: one queued behind another export takes the view then",
  async () => {
    const app = figureApp();
    const first = app.commands.dispatch("png first 640 360", "console");
    assert.ok(first?.ok && first.later);
    await tick();
    assert.equal(app.state.started, 1); // the first export is rendering
    app.state.aspect = 2; // the view, wide as the second figure is asked for
    const queued = app.commands.dispatch("png second 85mm", "console");
    assert.ok(queued?.ok && queued.later);
    assert.equal(queued.text, "png second.png · 1004×502 · 300 dpi · saving…");
    app.state.aspect = 0.5; // resized before the second capture starts: tall now
    app.releaseRender();
    await first.later;
    await tick();
    assert.equal(app.state.started, 2);
    app.releaseRender();
    assert.deepEqual(await queued.later,
      { ok: true, text: "png second.png · 1004×2008 · 300 dpi · saved /inbox/figure.png" });
    assert.deepEqual(app.sizes, [[640, 360], [1004, 2008]]);
    // Resized so that the height would pass 8192 by then: refused as the capture starts, nothing posted.
    const late = app.commands.dispatch("png third 85mm", "console");
    assert.ok(late?.ok && late.later);
    app.state.aspect = 0.1;
    assert.deepEqual(await late.later, { ok: false, position: 0,
      message: "third.png not saved: a size is at most 8192 px: the height is 10040 px" });
    assert.deepEqual(app.posts, ["/api/image/first", "/api/image/second"]);
  });

test("a representation change while the capture is pending posts no image and answers that the view changed",
  async () => {
    const app = figureApp();
    const changed = app.commands.dispatch("png figure 640 360", "console");
    assert.ok(changed?.ok && changed.later);
    assert.equal(changed.text, "png figure.png · 640×360 · saving…");
    await tick();
    assert.equal(app.state.started, 1); // the capture is rendering
    assert.deepEqual(app.commands.dispatch("style licorice", "console")?.ok, true);
    app.releaseRender();
    assert.deepEqual(await changed.later, { ok: false, position: 0, message: VIEW_CHANGED });
    assert.equal(VIEW_CHANGED, "the view changed while saving; run png again");
    assert.deepEqual(app.posts, []);

    // Left alone, the same capture is posted.
    const kept = app.commands.dispatch("png figure 640 360", "console");
    assert.ok(kept?.ok && kept.later);
    await tick();
    assert.equal(app.state.started, 2);
    app.releaseRender();
    assert.deepEqual(await kept.later, { ok: true, text: "png figure.png · 640×360 · saved /inbox/figure.png" });
    assert.deepEqual(app.posts, ["/api/image/figure"]);
  });

test("png asked between two orbital refreshes starts only once both have ended, and draws the last one alone",
  async () => {
    const app = figureApp();
    const first = app.askRefresh(1);
    const result = app.commands.dispatch("png figure 640 360", "console");
    assert.ok(result?.ok && result.later);
    const second = app.askRefresh(2);
    await tick();
    assert.equal(app.state.started, 0); // the first refresh is in progress
    first();
    await tick();
    await tick();
    assert.equal(app.state.started, 0); // the second refresh, queued before the capture could start, is in progress
    second();
    await tick();
    assert.equal(app.state.started, 1);
    app.releaseRender();
    assert.deepEqual(await result.later, { ok: true, text: "png figure.png · 640×360 · saved /inbox/figure.png" });
    assert.deepEqual(app.renders, [[2, 2]]);
    assert.deepEqual(app.posts, ["/api/image/figure"]);
  });

test("an orbital refresh asked for while the capture renders posts no image and answers that the view changed",
  async () => {
    const app = figureApp();
    const result = app.commands.dispatch("png figure", "console");
    assert.ok(result?.ok && result.later);
    await tick();
    assert.equal(app.state.started, 1);
    const refresh = app.askRefresh(3);
    await tick();
    refresh(); // it draws while the capture renders: its last samples see the new mesh
    await tick();
    app.releaseRender();
    assert.deepEqual(await result.later, { ok: false, position: 0, message: VIEW_CHANGED });
    assert.deepEqual(app.renders, [[0, 3]]);
    assert.deepEqual(app.posts, []);
  });
