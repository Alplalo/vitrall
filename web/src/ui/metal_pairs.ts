// The box at the end of the Orbital section that draws a calculation's pairs of metals as bonds, shown only while the
// scene has any: `Fe-Fe contacts (6 not drawn)`. It sends a `bonds` line as the panel's (session/bond_commands.ts), and
// shows what holds after any change, whoever asked for it.
import type { MetalPairs } from "../core/metal_pairs.ts";
import type { BondHost } from "../session/bond_commands.ts";
import { $ } from "./dom.ts";

export interface MetalPairsOptions {
  /** The bonds of the scene shown, and the choice held. */
  readonly host: Pick<BondHost, "bonds" | "metalMetal">;
  /** Run a line as the panel's. */
  readonly dispatch: (line: string) => unknown;
}

/** The line the box sends as it is ticked or unticked. */
export function pairsLine(ticked: boolean): string {
  return `bonds metal-metal ${ticked ? "on" : "off"}`;
}

/** What the box reads: the pairs, and whether they are drawn. */
export function pairsLabel({ count, of }: MetalPairs, drawn: boolean): string {
  return `${of} contacts (${count} ${drawn ? "drawn" : "not drawn"})`;
}

/** The box's title: what a click on it does now, and the line it sends. */
export function pairsTitle({ of }: MetalPairs, drawn: boolean): string {
  return `${drawn ? `Leave the ${of} contacts out` : `Draw the ${of} contacts as bonds`} · ${pairsLine(!drawn)}`;
}

/** Wire the box, found by its DOM ids; returns what shows what holds, to be called after each change and scene. */
export function mountMetalPairs({ host, dispatch }: MetalPairsOptions): () => void {
  const row = $("metal-metal-row");
  const box = $<HTMLInputElement>("metal-metal");
  const label = $("metal-metal-label");
  const show = () => {
    const pairs = host.bonds?.pairs, drawn = host.metalMetal;
    row.hidden = !pairs;
    box.checked = drawn;
    if (!pairs) return;
    label.textContent = pairsLabel(pairs, drawn);
    row.title = box.title = pairsTitle(pairs, drawn);
  };
  box.addEventListener("change", () => {
    try {
      dispatch(pairsLine(box.checked));
    } finally {
      show(); // a line refused leaves what held
    }
  });
  show();
  return show;
}
