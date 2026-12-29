import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCount, sentenceCase, shortCount } from "../src/core/format.ts";

test("a count is written in plain digits, with no thousands separator", () => {
  for (const [count, written] of [[0, "0"], [7, "7"], [999, "999"], [1000, "1000"], [1629, "1629"], [13284, "13284"],
    [494769, "494769"], [1234567, "1234567"], [123456789, "123456789"]] as [number, string][]) {
    assert.equal(formatCount(count), written, String(count));
  }
});

test("a count is written alike whatever the locale would write", () => {
  for (const count of [1629, 494769, 1234567]) {
    const written = formatCount(count);
    assert.match(written, /^\d+$/);
    assert.notEqual(written, count.toLocaleString("en-US"));
    assert.equal(Number(written), count);
  }
});

test("the texts written with it read as the examples", () => {
  assert.equal(`${formatCount(494769)} atoms`, "494769 atoms");
  assert.equal(`protein ${formatCount(13284)}`, "protein 13284");
});

test("with little room a count is whole under 10000, and in thousands from there", () => {
  assert.deepEqual([0, 62, 9999, 10000, 10499, 10500, 494769, 999600].map(shortCount),
    ["0", "62", "9999", "10k", "10k", "11k", "495k", "1000k"]);
});

test("a title all in capitals is written in sentence case: its first letter capital and nothing else", () => {
  assert.equal(sentenceCase("THE GEOMETRY OF THE REACTIVE SITE AND OF THE PEPTIDE GROUPS IN TRYPSIN, TRYPSINOGEN"),
    "The geometry of the reactive site and of the peptide groups in trypsin, trypsinogen");
  assert.equal(sentenceCase("LYSOZYME"), "Lysozyme");
  // The first letter, past what is not one; digits and signs kept.
  assert.equal(sentenceCase("2-OXOGLUTARATE DEHYDROGENASE E1"), "2-Oxoglutarate dehydrogenase e1");
  assert.equal(sentenceCase("(R)-WARFARIN COMPLEX"), "(R)-warfarin complex");
});

test("a title in mixed case, or with no capital, is left as it is", () => {
  for (const title of ["The geometry of trypsin", "Structure of HIV-1 protease", "cage", "tryp x2", "mol2 pose 3"]) {
    assert.equal(sentenceCase(title), title);
  }
});

test("an empty title, or one with no letter, stays as it is", () => {
  assert.equal(sentenceCase(""), "");
  assert.equal(sentenceCase("1234 - 5"), "1234 - 5");
});
