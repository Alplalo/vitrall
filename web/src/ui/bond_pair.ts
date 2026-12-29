// The row of the Orbital section that puts or takes a bond between the two atoms selected, `H2-C3` and three buttons:
// Bond, Partial and None. Shown only while exactly two atoms of a calculation are selected, it sends the lines `bond
// selected`, `bond partial selected` and `unbond selected` as the panel's (session/bond_edit_commands.ts).
import { pairName } from "../core/bond_edits.ts";
import { atomsOf, type BondEditHost } from "../session/bond_edit_commands.ts";
import { $ } from "./dom.ts";

export interface BondPairOptions {
  /** The scene shown, its selection and whether it is a calculation's. */
  readonly host: Pick<BondEditHost, "session" | "bonds">;
  /** Run a line as the panel's. */
  readonly dispatch: (line: string) => unknown;
}

/** The line each button sends. */
const LINES = { "bond-whole": "bond selected", "bond-partial": "bond partial selected", "bond-none": "unbond selected" };

/** What the row reads: the names of the two atoms selected, null unless they are two atoms of a calculation. */
export function selectedPair({ session, bonds }: BondPairOptions["host"]): string | null {
  const { installed: scene, selection } = session;
  if (!bonds || !scene || selection?.scene !== scene || selection.atoms !== 2) return null;
  const [i, j] = atomsOf(selection.mask);
  return pairName(scene, i, j);
}

/** Wire the row, found by its DOM ids: it follows the selection and the scene. */
export function mountBondPair({ host, dispatch }: BondPairOptions): void {
  const row = $("bond-pair"), names = $("bond-pair-atoms");
  const show = () => {
    const pair = selectedPair(host);
    row.hidden = pair === null;
    names.textContent = pair ?? "";
  };
  for (const [id, line] of Object.entries(LINES)) $(id).addEventListener("click", () => dispatch(line));
  host.session.on("selection", show);
  host.session.on("scene", show);
  show();
}
