import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERACTION_COLOURS } from "../src/core/interaction_lines.ts";
import type { Scene } from "../src/core/scene.ts";
import { selectAtoms } from "../src/core/select.ts";
import type { EngineEvent } from "../src/net/api.ts";
import { parseInteractions } from "../src/session/interaction_commands.ts";
import { eventLine, inScene, systemAround, TYPE_ORDER } from "../src/session/interaction_texts.ts";
import { cappedRows, distancesLine, distancesTitle, drawnInteractions, legendItems, legendText, moreText,
  partnersLine, partnersTitle, residueExpression, ROW_CAP, ROW_TITLE, rowText, selectable, selectLine, TYPE_NAMES, typeName }
  from "../src/ui/interactions_panel.ts";

test("the partners checkbox sends the line for the other state, and its title says what it does and that line", () => {
  assert.equal(partnersLine(true), "interactions partners off");
  assert.equal(partnersLine(false), "interactions partners on");
  for (const on of [true, false]) {
    const title = partnersTitle(on);
    assert.ok(title.endsWith(` · ${partnersLine(on)}`), title);
    assert.deepEqual(parseInteractions(partnersLine(on)), { word: 0, off: false, partners: !on });
  }
  assert.ok(partnersTitle(true).startsWith("Stop drawing"));
});

test("the distances checkbox sends the line for the other state, and its title says what it does and that line", () => {
  assert.equal(distancesLine(true), "interactions distances off");
  assert.equal(distancesLine(false), "interactions distances on");
  for (const on of [true, false]) {
    const title = distancesTitle(on);
    assert.ok(title.endsWith(` · ${distancesLine(on)}`), title);
    assert.deepEqual(parseInteractions(distancesLine(on)), { word: 0, off: false, distances: !on });
  }
  assert.ok(distancesTitle(true).startsWith("Stop writing"));
});

const CATEGORIES = ["other", "protein", "nucleic", "lipid", "water", "ion", "ligand"];

/** 0-1: A:ASP 189 (N, OD1); 2-3: BEN 1 without a chain, the ligand (N1, C1); 4: A:SER 190 (OG). */
function sample(): Scene {
  const atoms: [string, string, number, number, string, string][] = [
    ["N", "ASP", 189, 7, "protein", "A"],
    ["OD1", "ASP", 189, 8, "protein", "A"],
    ["N1", "BEN", 1, 7, "ligand", ""],
    ["C1", "BEN", 1, 6, "ligand", ""],
    ["OG", "SER", 190, 8, "protein", "A"],
  ];
  const n = atoms.length;
  const atomTable = [...new Set(atoms.map((a) => a[0]))];
  const residueTable = [...new Set(atoms.map((a) => a[1]))];
  const chainTable = [...new Set(atoms.map((a) => a[5]))];
  const residues: number[] = [];
  const firsts: number[] = [];
  const residueIndex = new Uint32Array(n);
  atoms.forEach((a, i) => {
    if (residues[residues.length - 1] !== a[2]) {
      residues.push(a[2]);
      firsts.push(i);
    }
    residueIndex[i] = residues.length - 1;
  });
  return {
    header: {
      format: "vitrall-scene", version: 2, title: "test", atoms: n, bonds: 1, residues: residues.length,
      bounds: [[0, 0, 0], [4, 0, 0]], box: null, categories: CATEGORIES,
      names: { atoms: atomTable, residues: residueTable, chains: chainTable }, arrays: {},
    },
    positions: new Float32Array(atoms.flatMap((_, i) => [i, 0, 0])),
    elements: new Uint8Array(atoms.map((a) => a[3])),
    categories: new Uint8Array(atoms.map((a) => CATEGORIES.indexOf(a[4]))),
    radii: new Float32Array(n).fill(1.5),
    residueIndex,
    bonds: new Uint32Array([2, 3]),
    atomNames: new Uint16Array(atoms.map((a) => atomTable.indexOf(a[0]))),
    residueNames: new Uint16Array(firsts.map((i) => residueTable.indexOf(atoms[i][1]))),
    residueChains: new Uint16Array(firsts.map((i) => chainTable.indexOf(atoms[i][5]))),
    residueNumbers: new Int32Array(residues),
  };
}

/** An event with the scene's indices. */
function event(type: string, ra: number, rb: number, at_a: number | null, at_b: number | null, d: number | null,
  atoms_a: string[], atoms_b: string[]): EngineEvent {
  return { type, sense: "", cumple: 1, d, d2: null, ang: null, ang2: null, at_a, at_b, agua: null, agua2: null,
    atoms_a, atoms_b, ra, rb };
}

test("every type has a readable name, and a colour, in TYPE_ORDER", () => {
  assert.deepEqual(TYPE_ORDER.map(typeName), ["H-bond", "salt bridge", "salt bridge via water", "hydrophobic",
    "π-stacking", "T-shaped π", "cation–π", "halogen bond", "metal", "water bridge", "two-water bridge", "contact"]);
  assert.deepEqual(Object.keys(TYPE_NAMES).sort(), [...TYPE_ORDER].sort());
  for (const type of TYPE_ORDER) assert.match(INTERACTION_COLOURS[type], /^#[0-9a-f]{6}$/, type);
  assert.equal(typeName("other_type"), "other_type");
});

test("a row: its type's name, both residues and atoms, the distance to 0.1 Å", () => {
  const scene = sample();
  assert.equal(rowText(scene, event("hbond", 0, 1, 1, 2, 2.94, ["OD1"], ["N1"])),
    "H-bond · ASP 189 OD1 → BEN 1 N1 · 2.9 Å");
  // The engine's atoms joined by '/', else the atom given; a missing distance or residue as '?'.
  assert.equal(rowText(scene, event("pi_t", 1, 2, 2, 4, 5.04, ["N1", "C1"], [])),
    "T-shaped π · BEN 1 N1/C1 → SER 190 OG · 5.0 Å");
  assert.equal(rowText(scene, event("contact", 1, 7, 2, null, null, [], [])), "contact · BEN 1 N1 → ? ? · ? Å");
});

test("what is part of a salt bridge says so at the end of its line and of its row, and nothing else does", () => {
  const scene = sample();
  const system = systemAround(scene, new Uint8Array([0, 0, 1, 1, 0])); // all of it: the same indices
  const [bond, bridge, other] = inScene([{ ...event("hbond", 1, 0, 2, 1, 2.94, ["N1"], ["OD1"]), ang: 162.3, salt: true },
    { ...event("water_bridge", 1, 0, 2, 1, 2.8, ["N1"], ["OD1"]), agua: 4, salt: true },
    event("salt_bridge", 1, 0, 2, 1, 2.94, ["N1"], ["OD1"])], system);
  assert.equal(eventLine(scene, bond), "hbond · BEN 1 N1 → A:ASP 189 OD1 · 2.94 Å · 162° · in the salt bridge");
  assert.equal(rowText(scene, bond), "H-bond · BEN 1 N1 → ASP 189 OD1 · 2.9 Å · in the salt bridge");
  assert.equal(eventLine(scene, bridge), "water_bridge · BEN 1 N1 → A:ASP 189 OD1 · 2.80 Å · in the salt bridge");
  assert.equal(rowText(scene, bridge), "water bridge · BEN 1 N1 → ASP 189 OD1 · 2.8 Å · in the salt bridge");
  assert.equal(eventLine(scene, other), "salt_bridge · BEN 1 N1 → A:ASP 189 OD1 · 2.94 Å");
  assert.equal(rowText(scene, other), "salt bridge · BEN 1 N1 → ASP 189 OD1 · 2.9 Å");
});

test("a row's click selects both residues, by their legible expressions", () => {
  const scene = sample();
  assert.equal(residueExpression(scene, 0), "chain A and resn ASP and resi 189");
  assert.equal(residueExpression(scene, 1), "resn BEN and resi 1");
  assert.equal(residueExpression(scene, 9), null);
  const line = selectLine(scene, event("hbond", 0, 1, 1, 2, 2.9, ["OD1"], ["N1"]));
  assert.equal(line, "select (chain A and resn ASP and resi 189) or (resn BEN and resi 1)");
  // The line selects exactly both residues.
  const mask = selectAtoms(scene, line!.slice("select ".length));
  assert.deepEqual([...mask], [1, 1, 1, 1, 0]);
  // One residue alone when both sides are the same or one is missing; none when neither is there.
  assert.equal(selectLine(scene, event("contact", 1, 1, 2, 3, 3, [], [])), "select resn BEN and resi 1");
  assert.equal(selectLine(scene, event("contact", 1, 8, 2, null, 3, [], [])), "select resn BEN and resi 1");
  assert.equal(selectLine(scene, event("contact", -1, 8, null, null, 3, [], [])), null);
  // A row is clickable exactly when its line is not null, told without building the line.
  for (const [ra, rb] of [[0, 1], [1, 1], [1, 8], [-1, 2], [-1, 8], [9, 9]]) {
    const e = event("contact", ra, rb, null, null, 3, [], []);
    assert.equal(selectable(scene, e), selectLine(scene, e) !== null, `${ra}, ${rb}`);
  }
  assert.equal(ROW_TITLE, "Select both residues");
});

test("the legend: one item per type present, in TYPE_ORDER, with its colour and count", () => {
  const events = [
    event("contact", 1, 0, 2, 0, 4, [], []),
    event("water_bridge", 1, 0, 2, 0, 3, [], []),
    event("hbond", 1, 0, 2, 1, 2.9, [], []),
    event("hydrophobic", 1, 2, 3, 4, 3.8, [], []),
    event("hbond", 1, 2, 2, 4, 3.1, [], []),
    event("unknown", 1, 2, 2, 4, 3.1, [], []),
  ];
  const items = legendItems(events);
  assert.deepEqual(items.map((i) => [i.type, i.name, i.count]), [
    ["hbond", "H-bond", 2], ["hydrophobic", "hydrophobic", 1], ["water_bridge", "water bridge", 1],
    ["contact", "contact", 1], ["unknown", "unknown", 1]]);
  assert.deepEqual(items.map((i) => i.colour), [INTERACTION_COLOURS.hbond, INTERACTION_COLOURS.hydrophobic,
    INTERACTION_COLOURS.water_bridge, INTERACTION_COLOURS.contact, null]);
  assert.equal(legendText(items[0]), "H-bond 2");
  assert.deepEqual(legendItems([]), []);
});

test("the list is capped at 200 rows, then says how many more there are", () => {
  assert.equal(ROW_CAP, 200);
  const many = Array.from({ length: 237 }, (_, k) => k);
  const capped = cappedRows(many);
  assert.equal(capped.rows.length, 200);
  assert.deepEqual(capped.rows.slice(0, 3), [0, 1, 2], "in the console's order");
  assert.equal(capped.more, 37);
  assert.equal(moreText(capped.more), "37 more not listed");
  assert.deepEqual(cappedRows(many.slice(0, 200)), { rows: many.slice(0, 200), more: 0 });
  assert.deepEqual(cappedRows([]), { rows: [], more: 0 });
});

test("drawn only with at least one interaction", () => {
  const scene = sample();
  assert.equal(drawnInteractions(undefined), false);
  assert.equal(drawnInteractions({ scene, text: "resn BEN", events: [] }), false);
  assert.equal(drawnInteractions({ scene, text: "resn BEN",
    events: [event("hbond", 0, 1, 1, 2, 2.9, [], [])] }), true);
  // An event of incomplete geometry draws no line: none drawn, Off stays disabled.
  assert.equal(drawnInteractions({ scene, text: "resn BEN",
    events: [event("hbond", 0, 1, 1, null, 2.9, [], []), event("contact", 0, 1, 1, 99, 3, [], [])] }), false);
  assert.equal(drawnInteractions({ scene, text: "resn BEN",
    events: [event("hbond", 0, 1, 1, null, 2.9, [], []), event("contact", 0, 1, 1, 2, 3, [], [])] }), true);});
