// The menus as data (session/menus.ts): the actions they name, one place each, and the rows made of what is open.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "../src/core/scene.ts";
import { defaultActions } from "../src/session/actions.ts";
import { idsOf, type Listed, MENUS, NONE_LISTED, type Row, sideRows } from "../src/session/menus.ts";
import { LEVELS } from "../src/session/pick_commands.ts";
import { chainsOf } from "../src/ui/quick_panel.ts";

const catalogue = defaultActions({ looks: ["studio"], skins: ["taller"], again: () => "open" });
const byId = new Map(catalogue.map((a) => [a.id, a]));

/** Every row, those of the menus at the side among them. */
const all = (rows: readonly Row[]): Row[] =>
  rows.flatMap((row) => [row, ...(row.kind === "side" && typeof row.rows !== "string" ? all(row.rows) : [])]);
const rows = MENUS.flatMap((menu) => all(menu.rows));

test("six menus, whose rows name actions that exist, each in one place at most", () => {
  assert.deepEqual(MENUS.map((menu) => menu.name), ["File", "Edit", "Select", "View", "Tools", "Help"]);
  const ids = MENUS.flatMap((menu) => idsOf(menu.rows));
  assert.ok(ids.length > 60, `${ids.length} ids`);
  assert.deepEqual(ids.filter((id) => !byId.has(id)), []);
  assert.deepEqual(ids.filter((id, k) => ids.indexOf(id) !== k), []);
});

test("a tick and one of several name an action that turns something on; a tick's opposite turns on nothing it is", () => {
  for (const row of rows) {
    if (row.kind !== "tick" && row.kind !== "choice") continue;
    assert.ok(byId.get(row.id)?.state !== undefined, row.id);
    if (row.kind === "tick") assert.equal(byId.get(row.off)?.state, undefined, row.off);
  }
  assert.deepEqual(rows.flatMap((row) => (row.kind === "choice" ? [row.id] : [])), LEVELS.map((level) => `level.${level}`));
});

test("the rows that end in … ask, or open something: no other does", () => {
  const words = rows.flatMap((row) => (row.kind === "action" && row.words.endsWith("…") ? [row.id] : []));
  const asking = rows.flatMap((row) => (row.kind === "action" && byId.get(row.id)?.ask !== undefined ? [row.id] : []));
  assert.deepEqual(words.filter((id) => !asking.includes(id)), ["inspector.figure", "palette.open"]);
  assert.deepEqual(asking.filter((id) => !words.includes(id)), []);
});

test("the chains, the sets and the sessions are rows with a line each; with none, a reason", () => {
  const listed: Listed = { chains: [{ name: "A", selection: "chain A" }, { name: "b*", selection: "bychain index 7" }],
    sets: ["pocket"], sessions: ["fig1", "fig2"] };
  const said = (what: keyof Listed) => sideRows(what, listed).map((row) => (row.kind === "line" ? [row.words, row.line] : row));
  assert.deepEqual(said("chains"), [["Chain A", "select chain A"], ["Chain b*", "select bychain index 7"]]);
  assert.deepEqual(said("sets"), [["pocket", "select pocket"]]);
  assert.deepEqual(said("sessions"), [["fig1", "session open fig1"], ["fig2", "session open fig2"]]);
  for (const what of ["chains", "sets", "sessions"] as const) {
    assert.deepEqual(sideRows(what, { chains: [], sets: [], sessions: [] }), []);
    assert.match(NONE_LISTED[what], /^no /);
  }
  const own: Row[] = [{ kind: "action", words: "All", id: "select.all" }];
  assert.equal(sideRows(own, listed), own);
});

test("the chains of a scene: those with atoms, each with the selection that names it", () => {
  const scene = { header: { atoms: 4, names: { chains: ["A", "empty", " ", "b*"] } }, residueIndex: Uint32Array.of(0, 0, 1, 2),
    residueChains: Uint16Array.of(0, 2, 3) } as unknown as Scene;
  assert.deepEqual(chainsOf(scene), [{ name: "A", count: 2, selection: "chain A" },
    { name: " ", count: 1, selection: "bychain index 2" }, { name: "b*", count: 1, selection: "bychain index 3" }]);
});
