// The panel's swatches: six colours offered at a click, in the order they are drawn. Data only: the panel
// (ui/select_panel.ts) draws a button for each, its colour an inline custom property, so no skin holds a hex.
// Each is a colour the console names, with the console's value (session/grammar.ts, CONSOLE_COLOURS), so its name typed
// (`color teal, …`) gives the colour clicked; web/test/selbar.test.ts holds them to it.

/** A swatch: its name, a colour the console knows, and its colour as the colour input and the color command write it. */
export interface Swatch {
  readonly name: string;
  readonly colour: string;
}

/** The swatches, in order: orange, teal, magenta, green, yellow, grey. */
export const SWATCHES: readonly Swatch[] = [
  { name: "orange", colour: "#f0962c" },
  { name: "teal", colour: "#3fa7a0" },
  { name: "magenta", colour: "#d14fa8" },
  { name: "green", colour: "#5bb85d" },
  { name: "yellow", colour: "#e8c23c" },
  { name: "grey", colour: "#9a9ea6" },
];
