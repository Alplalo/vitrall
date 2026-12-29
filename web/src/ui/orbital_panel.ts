// The Orbital section's controls of the lobes' look, under the isovalue: a colour for each sign, in a row for the occupied
// orbitals and one for the empty, Default (those the view starts with), the Translucent box and, while it is ticked, the
// opacity, its percent beside it; then the box of the orbital's name, with its electrons, under the molecule. Each sends
// a `lobes` line as the panel's (session/lobe_commands.ts), and all show the look held after any change, whoever asked
// for it. And the section itself, which on a calculation without orbitals has none of these.
import { defaultColors, type LobeKind, type LobeLook, percentOf, TRANSLUCENT } from "../core/lobes.ts";
import { type BondPairOptions, selectedPair } from "./bond_pair.ts";
import { $ } from "./dom.ts";

export interface OrbitalSectionOptions {
  /** The scene shown, its selection and its bonds. */
  readonly host: BondPairOptions["host"];
  /** Whether that scene is a calculation without orbitals. */
  readonly withoutOrbitals: () => boolean;
}

/** Wire the section, found by its DOM ids: Molecule on a calculation without orbitals, with the bond of two atoms
 * (ui/bond_pair.ts) and the metals' box (ui/metal_pairs.ts) alone, hidden while it has neither; Orbital on one with them,
 * whose opening shows it. It follows the selection; returns what shows it as it is now, to be called after each change of
 * the bonds, frame and scene. */
export function mountOrbitalSection({ host, withoutOrbitals }: OrbitalSectionOptions): () => void {
  const section = $("orbital-panel"), heading = $("orbital-heading"), controls = $("orbital-controls");
  const show = () => {
    const alone = withoutOrbitals(), { bonds } = host;
    heading.textContent = alone ? "Molecule" : "Orbital";
    controls.hidden = alone;
    if (alone || !bonds) section.hidden = !bonds?.pairs && selectedPair(host) === null;
  };
  host.session.on("selection", show);
  show();
  return show;
}

export interface OrbitalPanelOptions {
  /** The look held. */
  readonly look: () => LobeLook;
  /** Run a line as the panel's. */
  readonly dispatch: (line: string) => unknown;
}

/** The line the Translucent box sends as it is ticked or unticked. */
export function translucentLine(ticked: boolean): string {
  return `lobes opacity ${ticked ? percentOf(TRANSLUCENT) : 100}`;
}

/** The box's title: what a click on it does now, and the line it sends. */
export function translucentTitle(ticked: boolean): string {
  return `${ticked ? "Draw the lobes solid" : "See what is behind the lobes through them"} · ${translucentLine(!ticked)}`;
}

/** The line the box of the orbital's name sends as it is ticked or unticked. */
export function labelLine(ticked: boolean): string {
  return `lobes label ${ticked ? "on" : "off"}`;
}

/** That box's title: what a click on it does now, and the line it sends. */
export function labelTitle(ticked: boolean): string {
  return `${ticked ? "Leave the orbital without its name" : "Name the orbital, with its electrons, under the molecule"} · `
    + labelLine(!ticked);
}

/** Wire the controls, found by their DOM ids; returns what shows the look held, to be called after each change. */
export function mountOrbitalPanel({ look, dispatch }: OrbitalPanelOptions): () => void {
  const rows = (["occupied", "empty"] satisfies LobeKind[]).map((kind) => ({ kind,
    positive: $<HTMLInputElement>(`${kind}-positive`), negative: $<HTMLInputElement>(`${kind}-negative`) }));
  const reset = $<HTMLButtonElement>("lobes-default");
  const translucent = $<HTMLInputElement>("lobes-translucent");
  const translucentLabel = translucent.parentElement!;
  const opacity = $<HTMLInputElement>("lobes-opacity");
  const opacityRow = $("lobes-opacity-row");
  const opacityValue = $("lobes-opacity-value");
  const named = $<HTMLInputElement>("lobes-label");
  const show = () => {
    const now = look();
    for (const { kind, positive, negative } of rows) {
      positive.value = now[kind].positive;
      negative.value = now[kind].negative;
    }
    reset.disabled = defaultColors(now);
    translucent.checked = now.opacity < 1;
    translucentLabel.title = translucent.title = translucentTitle(translucent.checked);
    if (translucent.checked) opacity.value = String(percentOf(now.opacity));
    opacityValue.textContent = `${percentOf(now.opacity)}%`; // exact, where the range shows its nearest step
    opacityRow.hidden = !translucent.checked;
    named.checked = now.label;
    named.parentElement!.title = named.title = labelTitle(now.label);
  };
  const send = (line: string) => {
    try {
      dispatch(line);
    } finally {
      show(); // a line refused leaves the look held
    }
  };
  for (const { kind, positive, negative } of rows) {
    const sendColors = () => send(`lobes color ${kind} ${positive.value} ${negative.value}`);
    positive.addEventListener("change", sendColors);
    negative.addEventListener("change", sendColors);
  }
  reset.addEventListener("click", () => send("lobes color default"));
  translucent.addEventListener("change", () => send(translucentLine(translucent.checked)));
  opacity.addEventListener("input", () => { opacityValue.textContent = `${opacity.value}%`; }); // following a drag
  opacity.addEventListener("change", () => send(`lobes opacity ${opacity.value}`)); // once, as a drag ends
  named.addEventListener("change", () => send(labelLine(named.checked)));
  show();
  return show;
}
