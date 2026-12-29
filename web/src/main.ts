// The WebGPU probe, the error reporting and the mode switch: the bench, or the interactive view (app/), which
// `vitrall check` drives. The renderer and the bench read WebGPU globals (GPUBufferUsage...) as they load: they are
// imported only once the browser has WebGPU, so that without it the view can still say what is wrong.
import { startApp } from "./app/index.ts";
import type { Renderer } from "./gpu/renderer.ts";
import { api } from "./net/api.ts";
import { $ } from "./ui/dom.ts";
import { sayKeys } from "./ui/keys_said.ts";
import { applySkin, initialSkin, storedSkin } from "./ui/skins.ts";

/** GPU validation errors, kept for the reports of `vitrall bench` and `vitrall check`. */
const gpuErrors: string[] = [];

const NO_ADAPTER = "no WebGPU adapter";

/** What the view reports to `vitrall serve` about WebGPU, in interactive mode. */
interface ViewReport {
  webgpu: boolean;
  adapter: { vendor: string; architecture: string } | null;
  error: string | null;
  message_shown: boolean;
  user_agent: string;
}

function reportView(report: ViewReport): Promise<unknown> {
  return api("/api/report/view", { method: "POST", body: JSON.stringify(report) }).catch(() => undefined);
}

/** Show over the canvas why WebGPU cannot start and how to fix it; whether the message is visible. */
function showNoWebGPU(error: string): boolean {
  const edge = navigator.userAgent.includes("Edg/");
  const scheme = edge ? "edge" : "chrome";
  $("no-webgpu-cause").textContent = error === NO_ADAPTER
    ? "The browser offers WebGPU but no GPU adapter: graphics acceleration is probably off."
    : !navigator.gpu ? "This browser has no WebGPU: use a recent Chrome or Edge." : error;
  const address = $("settings-address");
  address.textContent = `${scheme}://settings/system`;
  $("gpu-address").textContent = `${scheme}://gpu`;
  $("copy-settings").onclick = async () => {
    try {
      await navigator.clipboard.writeText(address.textContent ?? "");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(address);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  };
  const box = $("no-webgpu");
  box.hidden = false;
  return !box.hidden && box.getClientRects().length > 0;
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const status = $("status");
  const viewing = !params.has("bench") && !params.has("check");
  // The look first, before the GPU is asked for, so that a page whose GPU cannot start shows its notice in it too: the
  // skin (the URL's ?skin=, else the one stored, else taller). startApp starts from it.
  const skin = initialSkin(location.search, storedSkin());
  applySkin(skin);
  sayKeys();
  let requested = false;
  try {
    // As Renderer.request() would say: without navigator.gpu, the renderer's module cannot even load.
    if (!navigator.gpu) throw new Error("this browser has no WebGPU");
    const rendering = await import("./gpu/renderer.ts");
    const { adapter, device } = await rendering.Renderer.request();
    requested = true;
    if (viewing) {
      reportView({ webgpu: true, adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
        error: null, message_shown: false, user_agent: navigator.userAgent });
    }
    device.lost.then((info) => (status.textContent = `GPU device lost: ${info.message}`));
    device.addEventListener("uncapturederror", (e) => {
      const message = (e as GPUUncapturedErrorEvent).error.message;
      console.error(message);
      if (gpuErrors.length < 20) gpuErrors.push(message);
    });
    const renderer: Renderer = new rendering.Renderer(device);
    if (params.has("bench")) await (await import("./app/bench.ts")).runBench(renderer, adapter, params, gpuErrors);
    else await startApp(renderer, adapter, params, gpuErrors, rendering.LOOKS, skin);
  } catch (e) {
    status.textContent = String(e);
    const report = params.get("bench") ?? params.get("check");
    if (report) {
      const error = e instanceof Error ? `${e.message}\n${e.stack}` : String(e);
      await api(`/api/report/${report}`, { method: "POST", body: JSON.stringify({ error, gpu_errors: gpuErrors }) });
    } else if (viewing && (!requested || params.has("shot"))) {
      // `vitrall shot` is told of what else keeps the page from showing its first scene too: nobody reads its status line.
      const error = e instanceof Error ? e.message : String(e);
      const shown = !requested && showNoWebGPU(error);
      await reportView({ webgpu: !!navigator.gpu, adapter: null, error, message_shown: shown,
        user_agent: navigator.userAgent });
    }
  }
}

main();
