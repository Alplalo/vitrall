import assert from "node:assert/strict";
import { test } from "node:test";
import { AMINO_LETTERS, nucleotideLetter, parentAminoAcid } from "../src/core/residues.ts";

test("the letter of an amino acid is its parent's, Amber's names and its ends among them", () => {
  const letters = (...names: string[]) => names.map((name) => AMINO_LETTERS.get(parentAminoAcid(name)) ?? "-").join("");
  assert.equal(new Set(AMINO_LETTERS.values()).size, 20);
  assert.equal(letters("HIS", "HIE", "HID", "HIP", "CYX", "ASH", "GLH", "LYN", "MSE"), "HHHHCDEKM");
  assert.equal(letters("NALA", "CLYS", "NHIE", "CCYX"), "AKHC");
  assert.equal(letters("ACE", "NME", "LIG", "NXYZ"), "----");
});

test("the base of a nucleotide, of DNA or RNA, Amber's ends among them", () => {
  assert.equal(["DA", "DC5", "DG3", "DT", "A", "U", "RA3", "RU5"].map(nucleotideLetter).join(""), "ACGTAUAU");
  for (const other of ["ALA", "DX", "RA4", "ATP", ""]) assert.equal(nucleotideLetter(other), undefined, other);
});
