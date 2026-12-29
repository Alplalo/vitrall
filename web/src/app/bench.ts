// Headless measurements: load scenes, time interactive and refining frames, check orbitals
// against the CPU reference, export images, and post everything back to the server.
import { Camera } from "../core/camera.ts";
import { checkOrbital, frame, type Loaded, loadOrbital, loadStructure, showOrbital } from "./content.ts";
import { quatAxisAngle, quatMultiply, quatNormalize } from "../core/math.ts";
import { renamedLook } from "../core/figure.ts";
import { DEFAULT_STYLE, type Style } from "../core/style.ts";
import { type Look, LOOKS, type Renderer } from "../gpu/renderer.ts";
import { api } from "../net/api.ts";

interface View { turns?: [number, number, number, number][]; zoom?: number }

interface Case {
  scene: string;
  kind: "structure" | "orbital";
  style?: Partial<Style>;
  look?: string;
  /** The edge smoothing on or off in place of the look's own (Swift leaves it out). */
  smooth?: boolean;
  size?: [number, number];
  frames?: number;
  view?: View;
  orbital?: number;
  iso?: number;
  image?: { name: string; size: [number, number]; samples: number };
}

/** Turn the camera as the case says, frame what was loaded for this aspect, then zoom. */
function place(camera: Camera, loaded: Loaded, view: View | undefined, size: [number, number]): void {
  for (const [x, y, z, degrees] of view?.turns ?? []) {
    camera.rotation = quatNormalize(quatMultiply(quatAxisAngle([x, y, z], (degrees * Math.PI) / 180), camera.rotation));
  }
  frame(camera, loaded, size[0] / size[1]);
  if (view?.zoom) camera.distance *= view.zoom;
  camera.version++;
}

/**
 * The case's look: by its name (an old one, gloss or basic, as the look it became: core/figure.ts's renamedLook),
 * studio when none is given; with the case's `smooth`, when given, in place of the look's own edge smoothing (to time
 * what the smoothing costs).
 */
function caseLook(c: Case): Look {
  const name = c.look ?? "studio";
  const key = Object.hasOwn(LOOKS, name) ? name : renamedLook(name);
  if (key === null || !Object.hasOwn(LOOKS, key)) throw new Error(`unknown look '${name}'`);
  return c.smooth === undefined ? LOOKS[key] : { ...LOOKS[key], smooth: c.smooth };
}

async function timeFrames(renderer: Renderer, camera: Camera, c: Case, moving: boolean): Promise<number> {
  const [w, h] = c.size ?? [1920, 1080];
  const look = caseLook(c);
  const t = renderer.targets(w, h, "rgba8unorm");
  const output = renderer.device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT });
  const view = output.createView();
  for (let i = 0; i < 5; i++) renderer.render(t, camera, look, view); // warm-up
  await renderer.device.queue.onSubmittedWorkDone();
  const frames = c.frames ?? 60;
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    if (moving) camera.orbit(4, 1, h);
    renderer.render(t, camera, look, view);
    if (i % 10 === 9) await renderer.device.queue.onSubmittedWorkDone();
  }
  await renderer.device.queue.onSubmittedWorkDone();
  const ms = (performance.now() - start) / frames;
  output.destroy();
  renderer.destroyTargets(t);
  return ms;
}

async function post(path: string, body: BodyInit): Promise<void> {
  const r = await api(path, { method: "POST", body });
  if (!r.ok) throw new Error(`POST ${path}: ${r.status}`);
}

export async function runBench(renderer: Renderer, adapter: GPUAdapter, params: URLSearchParams,
                               gpuErrors: string[]): Promise<void> {
  const name = params.get("bench") ?? "bench";
  const status = document.getElementById("status");
  const report: Record<string, unknown> = {
    userAgent: navigator.userAgent,
    adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description },
    cases: [] as unknown[],
  };
  try {
    const plan = (await (await api(`/api/scene/${params.get("plan") ?? "plan"}`)).json()) as { cases: Case[] };
    for (const c of plan.cases) {
      if (status) status.textContent = `measuring ${c.scene}`;
      const camera = new Camera();
      // A case's own style over the default style as spacefill: bench draws no cartoon mesh, so its cases keep the
      // base they were measured on (the default is cartoon), and their plans and numbers stay as they are.
      const style: Style = { ...DEFAULT_STYLE, representation: "spacefill", ...(c.style ?? {}) };
      const result: Record<string, unknown> = { ...c };
      let loaded: Loaded;
      if (c.kind === "orbital") {
        loaded = await loadOrbital(renderer, camera, c.scene, style, c.orbital ?? -1, c.iso ?? 0.03);
        result.load = loaded.timings;
        const own = loaded.orbital;
        if (own) { // geometries alone have none
          // Time evaluation and meshing again once everything is compiled and warm.
          result.orbital = await showOrbital(renderer, loaded, own.current, c.iso ?? 0.03);
          result.check = await checkOrbital(loaded);
          result.terms = own.data.orbitals[own.current].terms.length / 8;
          result.grid = own.data.grid.shape;
        }
      } else {
        loaded = await loadStructure(renderer, camera, c.scene, style);
        result.load = loaded.timings;
        result.atoms = loaded.scene.header.atoms;
      }
      place(camera, loaded, c.view, c.size ?? [1920, 1080]);
      result.moving_ms = await timeFrames(renderer, camera, c, true);
      camera.version++;
      result.refining_ms = await timeFrames(renderer, camera, c, false);
      if (c.image) {
        const fresh = new Camera();
        place(fresh, loaded, c.view, c.image.size);
        const started = performance.now();
        const png = await renderer.capture(fresh, caseLook(c), c.image.size[0], c.image.size[1], c.image.samples);
        result.image_ms = performance.now() - started;
        result.image_bytes = png.size;
        await post(`/api/image/${c.image.name}`, png);
      }
      (report.cases as unknown[]).push(result);
    }
  } catch (e) {
    report.error = e instanceof Error ? `${e.message}\n${e.stack}` : String(e);
  }
  report.gpu_errors = gpuErrors;
  await post(`/api/report/${name}`, JSON.stringify(report));
  if (status) status.textContent = "done";
}
