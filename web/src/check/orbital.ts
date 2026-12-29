// Report keys: none of its own; it logs its steps in `steps` (basics), which tools/gate_checks does not check, so
// no tools/gate_checks module checks it.
// The orbital: opened, its labels recorded, then another orbital and another isovalue chosen in the panel.
import { $, nextFrames } from "../ui/dom.ts";
import type { CheckCtx } from "./context.ts";
import { recordLabels } from "./labels.ts";

/** Open the orbital scene, if the server lists one, and switch its orbital and its isovalue. */
export async function checkOrbital(ctx: CheckCtx): Promise<void> {
  const { app } = ctx;
  const orbitalSelect = $<HTMLSelectElement>("orbital");
  const isoInput = $<HTMLInputElement>("iso");
  const orbital = app.scenes.find((s) => s.kind === "orbital");
  if (!orbital) return;
  await app.open(orbital.name);
  recordLabels(ctx, orbital.name);
  orbitalSelect.value = String(Math.min(Number(orbitalSelect.value) + 1, orbitalSelect.options.length - 1));
  await app.refreshOrbital();
  ctx.step(`orbital ${orbitalSelect.selectedOptions[0]?.textContent}`);
  isoInput.value = "0.05";
  await app.refreshOrbital();
  ctx.step("iso 0.05");
  await nextFrames(10);
}
