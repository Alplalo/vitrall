// The WebGPU renderer: a G-buffer of exact spheres, cylinders and meshes, then ambient
// occlusion accumulated while the camera is still (and carried along while only the camera moves), then the final look.
// A look without occlusion or outline (Swift) leaves their passes out. A translucent ribbon, surface, atom or lobe is
// left out of the G-buffer and drawn after the composite, by gpu/translucent.ts (the atoms through gpu/atom_glass.ts,
// the lobes gpu/lobe_glass.ts); the interactions' dashes are gpu/dashes.ts's.
import type { Camera } from "../core/camera.ts";
import { AtomBatch } from "./atom_batch.ts";
import { MARK_FORMAT } from "./atom_glass.ts";
import { DashesRep } from "./dashes.ts";
import { destroyGlass, type GlassTargets, Translucent } from "./translucent.ts";
import { figureSamples, fogUniform, HATCH_FLOATS, hatchUniform, type Look, LOOKS, occludes,
  smoothing } from "../core/figure.ts";
import { LIGHT, srgb } from "../core/light.ts";
import { identity, invert, type Mat4, multiply } from "../core/math.ts";
import { type FrameKey, historyStep, MOTION_HISTORY } from "../core/motion.ts";
import { type CartoonMesh, selectionAlphas } from "../core/cartoon.ts";
import type { InteractionSegment } from "../core/interaction_lines.ts";
import { AtomsRep } from "../reps/atoms.ts";
import { CartoonRep } from "../reps/cartoon.ts";
import { MeshRep, type Mesh } from "../reps/lobes.ts";
import type { Rep } from "../reps/rep.ts";
import accumulateWgsl from "./shaders/accumulate.wgsl";
import aoWgsl from "./shaders/ao.wgsl";
import cartoonWgsl from "./shaders/cartoon.wgsl";
import commonWgsl from "./shaders/common.wgsl";
import compositeWgsl from "./shaders/composite.wgsl";
import cylindersWgsl from "./shaders/cylinders.wgsl";
import dashesWgsl from "./shaders/dashes.wgsl";
import meshWgsl from "./shaders/mesh.wgsl";
import smoothWgsl from "./shaders/smooth.wgsl";
import spheresWgsl from "./shaders/spheres.wgsl";
import surfaceWgsl from "./shaders/surface.wgsl";

/** Draws over a captured image's pixels (width × height) on the 2D context that encodes it, before encoding. */
export type CaptureOverlay = (context: OffscreenCanvasRenderingContext2D, width: number, height: number) => void;

/** The looks (core/figure.ts holds them, pure; the renderer draws them, leaving out what a look does not draw). */
export { type Look, LOOKS };

export type { Mesh };

/**
 * The most frames of history a pixel keeps while the camera moves (defined in core/motion.ts, where the check reads it
 * without loading the renderer).
 */
export { MOTION_HISTORY };

interface Targets {
  width: number;
  height: number;
  format: GPUTextureFormat;
  color: GPUTexture;
  normal: GPUTexture;
  depth: GPUTexture;
  aoRaw: GPUTexture;
  /** Each pixel's occlusion history (rgba16float): the occlusion, the view depth, the frames averaged. */
  accum: [GPUTexture, GPUTexture];
  /**
   * The selection light's first, horizontal pass: per pixel, how far along its row the nearest selected pixel is.
   * Allocated with its bind groups the first time the light is drawn (a figure, never lit, never allocates it).
   */
  rows: GPUTexture | null;
  /**
   * The selected translucent atoms' coverage (MARK_FORMAT) and the group its rows' pass reads it through beside the
   * colours: allocated the first time the light is drawn with some translucent atom drawn selected.
   */
  marked: GPUTexture | null;
  markedGroup: GPUBindGroup | null;
  aoGroup: GPUBindGroup;
  accumulateGroups: [GPUBindGroup, GPUBindGroup]; // reading accum[0] or accum[1] as the previous frame
  rowsGroup: GPUBindGroup | null; // reading the colours' selection bits, once the rows are allocated
  // Reading accum[0] or accum[1], and the rows (a 1×1 stand-in, never read, until they are allocated).
  compositeGroups: [GPUBindGroup, GPUBindGroup];
  /**
   * The composite's image (rgba8unorm) when the frame is smoothed: the last pass (gpu/shaders/smooth.wgsl) reads it,
   * through smoothGroup, and draws the output.
   */
  image: GPUTexture;
  smoothGroup: GPUBindGroup;
  current: number; // which accum holds the latest result
  samples: number; // frames accumulated since the view last started again or moved
  /**
   * Whether the last frame drawn refines over frames (its look draws occlusion): without, its first frame is final.
   * True until a frame is drawn.
   */
  refines: boolean;
  cameraVersion: number;
  /** What the previous frame was drawn with (null until one is): core/motion.ts's historyStep compares it. */
  last: FrameKey | null;
  /** The previous frame's view and projection: a camera-only move reprojects the history through them. */
  lastView: Mat4;
  lastProjection: Mat4;
  /** The translucent pass's accumulation and revealage: allocated the first time it runs (gpu/translucent.ts). */
  glass: GlassTargets | null;
}

const FRAME_FLOATS = 116 + HATCH_FLOATS;

/** The frame uniform's history mode for each step (common.wgsl's `history.x`). */
const HISTORY_MODE = { still: 0, moved: 1, reset: 2 } as const;

/** The selection light's band colour, linear (converted as the composite converts colours back to sRGB). */
const BAND = srgb(LIGHT.colour).map((c) => c ** 2.2);

/**
 * Whether two selection masks (one byte per atom, non-zero selected; null for none) select the same atoms: masks
 * selecting none are all the same; otherwise the lengths and every atom's bit agree.
 */
function sameSelection(a: Uint8Array | null, b: Uint8Array | null): boolean {
  const none = (m: Uint8Array | null): boolean => m === null || m.every((v) => v === 0);
  if (none(a) || none(b)) return none(a) && none(b);
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) return false;
  return true;
}

function kernel(): Float32Array {
  // 32 directions in the +z hemisphere, denser near the centre; a fixed seed keeps frames reproducible.
  let s = 12345;
  const random = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const out = new Float32Array(32 * 4);
  for (let i = 0; i < 32; i++) {
    let x = 0, y = 0, z = 0, l = 0;
    do {
      x = random() * 2 - 1;
      y = random() * 2 - 1;
      z = random();
      l = Math.hypot(x, y, z);
    } while (l > 1 || l < 0.1 || z < 0.15);
    const scale = 0.15 + 0.85 * ((i + 1) / 32) ** 2;
    out.set([(x / l) * scale, (y / l) * scale, (z / l) * scale, 0], i * 4);
  }
  return out;
}

export class Renderer {
  readonly device: GPUDevice;
  private frame: GPUBuffer;
  private kernel: GPUBuffer;
  private frameGroup: GPUBindGroup;
  private layouts: Record<string, GPUBindGroupLayout>;
  private spheres: GPURenderPipeline;
  private cylinders: GPURenderPipeline;
  private meshPipeline: GPURenderPipeline;
  /** The cartoon's pipeline, created the first time a cartoon is set. */
  private cartoonPipeline?: GPURenderPipeline;
  /** The surface's pipeline (the cartoon's layout, its colours interpolated), created the first time one is set. */
  private surfacePipeline?: GPURenderPipeline;
  private aoPipeline: GPURenderPipeline;
  private accumulatePipeline: GPURenderPipeline;
  private rowsPipeline: GPURenderPipeline;
  /** The rows' pass reading the selected translucent atoms' coverage too (`rowsMarked`), made the first time needed. */
  private markedRowsPipeline?: GPURenderPipeline;
  /** The composite's pipelines, keyed by the output format plus whether the alpha is written. */
  private composites = new Map<string, GPURenderPipeline>();
  /** The smoothing pass's pipelines (gpu/shaders/smooth.wgsl), one per output format. */
  private smooths = new Map<GPUTextureFormat, GPURenderPipeline>();
  /** The composite's rows binding while a target has no rows of its own (the light off): 1×1, never read then. */
  private noRows?: GPUTexture;
  /** The atoms setAtoms installed (first in `reps` once created), drawn before every other representation. */
  private atomsRep?: AtomsRep;
  /** The cartoon setCartoon installed, drawn right after the atoms. */
  private cartoonRep?: CartoonRep;
  /** The mesh setCartoon set last, or null: its vertices' alphas follow the selection. */
  private cartoonMesh: CartoonMesh | null = null;
  /** The molecular surface setSurface installed (a second CartoonRep, opaque), drawn right after the cartoon. */
  private surfaceRep?: CartoonRep;
  /** The mesh setSurface set last, or null: its vertices' alphas follow the selection, as the cartoon's do. */
  private surfaceMesh: CartoonMesh | null = null;
  /** The dashes' bind group layout and pipeline, created the first time interactions are set. */
  private dashesLayout?: GPUBindGroupLayout;
  private dashesPipeline?: GPURenderPipeline;
  /** The interactions setInteractions installed, drawn after every other representation; absent when none are. */
  private dashesRep?: DashesRep;
  /** What the geometry pass draws, in order: the atoms, the cartoon, the surface, then the meshes in the order added. */
  private reps: Rep[] = [];
  /** The ribbon and the surface while translucent, drawn there in place of cartoonRep and surfaceRep. */
  private readonly translucent: Translucent;
  /** The selection whose bits the atoms' colours carry (one byte per atom), or null: kept for atoms set later. */
  private selection: Uint8Array | null = null;
  /** The atoms (x, y, z, radius) last set or updated: whose radii tell the atoms drawn. */
  private atomData?: Float32Array;
  /**
   * Whether some atom drawn (radius over 0) is selected, and whether some is not: with the cartoon's vertices (selected
   * when their residue is), what the selection light dims is drawn when something drawn is selected and something not.
   */
  private selectedDrawn = false;
  private unselectedDrawn = false;
  frames = 0;
  /** How many times setSelected has marked a selection (or none): the view redraws when it changes. */
  selections = 0;
  /**
   * How many times setSelected has changed which atoms are selected (the same selection marked again counts not):
   * the selection light fades in again when it changes.
   */
  selectionChanges = 0;
  /** A copy of the mask setSelected last marked, to tell a new selection from the same one marked again. */
  private selectedLast: Uint8Array | null = null;
  /** The selection light's dimming D of the unselected atoms, 0 to 1 (0 none): `marks dim D` sets it. */
  dim: number = LIGHT.dim;

  static async request(): Promise<{ adapter: GPUAdapter; device: GPUDevice }> {
    if (!navigator.gpu) throw new Error("this browser has no WebGPU");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("no WebGPU adapter");
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxBufferSize: adapter.limits.maxBufferSize,
      },
    });
    return { adapter, device };
  }

  constructor(device: GPUDevice) {
    this.device = device;
    const d = device;
    const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT;
    const storage = (binding: number, visibility: number): GPUBindGroupLayoutEntry =>
      ({ binding, visibility, buffer: { type: "read-only-storage" } });
    const texture = (binding: number): GPUBindGroupLayoutEntry =>
      ({ binding, visibility: F, texture: { sampleType: "unfilterable-float" } });
    this.layouts = {
      frame: d.createBindGroupLayout({ entries: [{ binding: 0, visibility: V | F, buffer: { type: "uniform" } }] }),
      atoms: d.createBindGroupLayout({ entries: [storage(0, V), storage(1, V)] }),
      bonds: d.createBindGroupLayout({ entries: [storage(0, V), storage(1, V), storage(2, V), storage(3, V)] }),
      mesh: d.createBindGroupLayout({ entries: [storage(0, V), { binding: 1, visibility: F, buffer: { type: "uniform" } }] }),
      cartoon: d.createBindGroupLayout({ entries: [storage(0, V), storage(1, V), storage(2, V)] }),
      ao: d.createBindGroupLayout({ entries: [texture(0), { binding: 1, visibility: F, buffer: { type: "uniform" } }] }),
      three: d.createBindGroupLayout({ entries: [texture(0), texture(1), texture(2)] }),
      one: d.createBindGroupLayout({ entries: [texture(0)] }),
      four: d.createBindGroupLayout({ entries: [texture(0), texture(1), texture(2), texture(3)] }),
      marked: d.createBindGroupLayout({ entries: [texture(0), texture(4)] }),
    };
    this.frame = d.createBuffer({ size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.kernel = d.createBuffer({ size: 32 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(this.kernel, 0, kernel());
    this.frameGroup = d.createBindGroup({ layout: this.layouts.frame, entries: [{ binding: 0, resource: { buffer: this.frame } }] });

    this.spheres = this.geometry(spheresWgsl, this.layouts.atoms);
    this.cylinders = this.geometry(cylindersWgsl, this.layouts.bonds);
    this.meshPipeline = this.geometry(meshWgsl, this.layouts.mesh);
    this.aoPipeline = this.imagePass(aoWgsl, this.layouts.ao, "r16float");
    this.accumulatePipeline = this.imagePass(accumulateWgsl, this.layouts.three, "rgba16float");
    this.rowsPipeline = this.imagePass(compositeWgsl, this.layouts.one, "r16float", "rows");
    this.translucent = new Translucent(d, this.layouts.frame, this.layouts.mesh);
  }

  /** A pipeline writing the G-buffer (colour, view-space normal with depth, depth), without back-face culling. */
  private geometry(code: string, layout: GPUBindGroupLayout): GPURenderPipeline {
    const d = this.device;
    const module = d.createShaderModule({ code: commonWgsl + code });
    return d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.layouts.frame, layout] }),
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }, { format: "rgba16float" }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
    });
  }

  /**
   * Whether some atom drawn (radius over 0, in the atoms last set or updated) is selected now, and whether some is not
   * (a mask whose length is not the atoms' count selects none).
   */
  private markSelectedDrawn(): void {
    const atoms = this.atomData, mask = this.selection;
    let on = false, off = false;
    if (atoms) {
      const fit = mask && mask.length * 4 === atoms.length ? mask : null;
      for (let i = 0; i * 4 < atoms.length && !(on && off); i++) {
        if (!(atoms[i * 4 + 3] > 0)) continue;
        if (fit && fit[i] !== 0) on = true;
        else off = true;
      }
    }
    this.selectedDrawn = on;
    this.unselectedDrawn = off;
  }

  /** The cartoon's mesh set last (core/cartoon.ts's), or null when none is drawn. */
  get cartoon(): CartoonMesh | null {
    return this.cartoonMesh;
  }

  /** The surface's mesh set last (core/surface.ts's), or null when none is drawn. */
  get surface(): CartoonMesh | null {
    return this.surfaceMesh;
  }

  /** A copy of the mask setSelected marked last, or null when none is selected. */
  get selected(): Uint8Array | null {
    return this.selectedLast ? this.selectedLast.slice() : null;
  }

  private imagePass(
    code: string,
    layout: GPUBindGroupLayout,
    format: GPUTextureFormat,
    entryPoint = "fs",
    writeMask: GPUColorWriteFlags = GPUColorWrite.ALL,
    constants?: Record<string, number>,
  ): GPURenderPipeline {
    const module = this.device.createShaderModule({ code: commonWgsl + code });
    return this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layouts.frame, layout] }),
      vertex: { module, entryPoint: "fullscreen" },
      fragment: { module, entryPoint, targets: [{ format, writeMask }], ...(constants ? { constants } : {}) },
      primitive: { topology: "triangle-list" },
    });
  }

  /**
   * The composite pass, drawing in `format`. With `marked`, it writes its alpha too, the selection light's mark, into
   * `t.image` for the smoothing pass; without it, it writes colour only, and the output keeps the opaque alpha its
   * pass clears to. Without `occlusion` it never reads the occlusion (every pixel unoccluded: no occlusion was drawn),
   * without `outline` it never samples the depth outline; with `hatch` (Engraving) it hatches (composite.wgsl's
   * OCCLUSION, OUTLINE and HATCH).
   */
  private composite(format: GPUTextureFormat, marked = false, occlusion = true, outline = true,
    hatch = false): GPURenderPipeline {
    const key = `${format}${marked ? "+alpha" : ""}${occlusion ? "" : " no-occlusion"}${outline ? "" : " no-outline"}`
      + (hatch ? " hatch" : "");
    let p = this.composites.get(key);
    if (!p) {
      const writeMask = marked ? GPUColorWrite.ALL : GPUColorWrite.RED | GPUColorWrite.GREEN | GPUColorWrite.BLUE;
      p = this.imagePass(compositeWgsl, this.layouts.four, format, "fs", writeMask,
        { OCCLUSION: occlusion ? 1 : 0, OUTLINE: outline ? 1 : 0, HATCH: hatch ? 1 : 0 });
      this.composites.set(key, p);
    }
    return p;
  }

  /** The last pass, smoothing the stair-steps along the image's edges, drawing in `format`. */
  private smoothing(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.smooths.get(format);
    if (!p) {
      p = this.imagePass(smoothWgsl, this.layouts.one, format);
      this.smooths.set(format, p);
    }
    return p;
  }

  /**
   * Upload atoms (x, y, z, radius), colours, stick radii and opacities (null: all opaque; those under 1 drawn in the
   * translucent pass), one per atom; bonds as index pairs, and the partial ones, drawn dashed, as others; `asked`, those
   * of both put by hand, drawn however long; `glass`, a byte for each of `bonds`, those drawn as rods of glass (not 0).
   */
  setAtoms(atoms: Float32Array, colors: Uint32Array, bonds: Uint32Array, sticks: Float32Array,
    opacities: Float32Array | null = null, partial: Uint32Array | null = null, asked: Uint32Array | null = null,
    glass: Uint8Array | null = null): void {
    if (!this.atomsRep) {
      const batch = new AtomBatch(this.device, { atoms: this.layouts.atoms, bonds: this.layouts.bonds },
        { spheres: this.spheres, cylinders: this.cylinders }, this.translucent.atomGlass);
      batch.select(this.selection);
      this.atomsRep = new AtomsRep(batch);
      this.reps.unshift(this.atomsRep);
      this.translucent.atoms = batch;
    }
    this.atomsRep.batch.set(atoms, colors, bonds, sticks, opacities, partial, asked, glass);
    this.atomData = atoms;
    this.markSelectedDrawn();
  }

  /**
   * Mark the atoms of the mask (one byte per atom, non-zero selected) as selected, or none with null: only the
   * colours' selection bits are uploaded again. A mask whose length is not the atoms' count marks none. When the
   * selection changes, the cartoon's and the surface's vertices get their residues' (alpha 255 when any atom of the
   * residue is selected, 64 otherwise): only their colour buffers are written again, the meshes are not rebuilt.
   */
  setSelected(mask: Uint8Array | null): void {
    this.selection = mask;
    this.atomsRep?.batch.select(mask);
    this.markSelectedDrawn();
    this.selections++;
    if (!sameSelection(this.selectedLast, mask)) {
      this.selectionChanges++;
      if (this.cartoonRep && this.cartoonMesh) this.cartoonRep.select(selectionAlphas(this.cartoonMesh, mask));
      if (this.surfaceRep && this.surfaceMesh) this.surfaceRep.select(selectionAlphas(this.surfaceMesh, mask));
      this.translucent.select(mask);
    }
    this.selectedLast = mask ? mask.slice() : null;
  }

  /** Change radii, colours, stick radii and opacities (null: all opaque) of the atoms already uploaded (a new style). */
  updateAtoms(atoms: Float32Array, colors: Uint32Array, sticks: Float32Array,
    opacities: Float32Array | null = null): void {
    if (!this.atomsRep) throw new Error("no atoms uploaded");
    this.atomsRep.batch.update(atoms, colors, sticks, opacities);
    this.atomData = atoms;
    this.markSelectedDrawn();
  }

  /** The atoms (x, y, z, radius: positions as setPositions last moved them), colours and sticks last passed, if any. */
  uploaded(): { atoms: Float32Array; colors: Uint32Array; sticks: Float32Array } | null {
    return this.atomsRep ? this.atomsRep.batch.uploaded() : null;
  }

  /** Move the atoms already uploaded (a trajectory frame: x, y, z per atom); radii, colours and bonds stay. */
  setPositions(positions: Float32Array): void {
    if (!this.atomsRep) throw new Error("no atoms uploaded");
    this.atomsRep.batch.setPositions(positions);
  }

  /**
   * Draw this cartoon (core/cartoon.ts's mesh) right after the atoms, in place of the one set before (its buffers
   * reused when the mesh fits in them), its vertices' alphas given by the selection marked; null removes it and
   * destroys its buffers. While some vertex is translucent (its `opacities`) the translucent pass draws it instead.
   */
  setCartoon(mesh: CartoonMesh | null): void {
    this.cartoonMesh = mesh;
    if (this.translucent.set("cartoon", mesh, this.selection) || !mesh) {
      const rep = this.cartoonRep;
      if (!rep) return;
      rep.dispose();
      this.reps = this.reps.filter((r) => r !== rep);
      this.cartoonRep = undefined;
      return;
    }
    if (!this.cartoonRep) {
      this.cartoonPipeline ??= this.geometry(cartoonWgsl, this.layouts.cartoon);
      this.cartoonRep = new CartoonRep(this.device, this.layouts.cartoon, this.cartoonPipeline);
      const at = this.atomsRep ? this.reps.indexOf(this.atomsRep) + 1 : 0;
      this.reps.splice(at, 0, this.cartoonRep);
    }
    this.cartoonRep.upload(mesh, selectionAlphas(mesh, this.selection));
  }

  /**
   * Draw this molecular surface (core/surface.ts's mesh, the cartoon's format) right after the cartoon, opaque, with
   * the surface's pipeline (gpu/shaders/surface.wgsl: the cartoon's, its colours interpolated across each triangle),
   * in place of the one set before (its buffers reused when the mesh fits in them), its vertices' alphas given by the
   * selection marked as the cartoon's are; null removes it and destroys its buffers. While some vertex is translucent
   * (its `opacities`) the translucent pass draws it instead.
   */
  setSurface(mesh: CartoonMesh | null): void {
    this.surfaceMesh = mesh;
    if (this.translucent.set("surface", mesh, this.selection) || !mesh) {
      const rep = this.surfaceRep;
      if (!rep) return;
      rep.dispose();
      this.reps = this.reps.filter((r) => r !== rep);
      this.surfaceRep = undefined;
      return;
    }
    if (!this.surfaceRep) {
      this.surfacePipeline ??= this.geometry(surfaceWgsl, this.layouts.cartoon);
      this.surfaceRep = new CartoonRep(this.device, this.layouts.cartoon, this.surfacePipeline);
      const after = this.cartoonRep ?? this.atomsRep;
      const at = after ? this.reps.indexOf(after) + 1 : 0;
      this.reps.splice(at, 0, this.surfaceRep);
    }
    this.surfaceRep.upload(mesh, selectionAlphas(mesh, this.selection));
  }

  /**
   * Draw these interactions (core/interaction_lines.ts's segments) as rows of dots in their types' colours, in place
   * of those set before; null (or none) removes them and destroys their buffer, so nothing drawn changes.
   */
  setInteractions(segments: readonly InteractionSegment[] | null): void {
    if (!segments || segments.length === 0) {
      const rep = this.dashesRep;
      if (!rep) return;
      rep.dispose();
      this.reps = this.reps.filter((r) => r !== rep);
      this.dashesRep = undefined;
      return;
    }
    if (!this.dashesRep) {
      this.dashesLayout ??= this.device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }] });
      this.dashesPipeline ??= this.geometry(dashesWgsl, this.dashesLayout);
      this.dashesRep = new DashesRep(this.device, this.dashesLayout, this.dashesPipeline);
      this.reps.push(this.dashesRep);
    }
    this.dashesRep.upload(segments);
  }

  /** A mesh drawn in an sRGB colour at an opacity (1 solid), from buffers a compute pass filled; drawn after those
   * added before. */
  addMesh(vertices: GPUBuffer, indices: GPUBuffer, drawArgs: GPUBuffer, color: readonly [number, number, number],
    opacity = 1): Mesh {
    const rep = new MeshRep(this.device, this.layouts.mesh, this.meshPipeline, vertices, indices, drawArgs, color, opacity);
    this.reps.push(rep);
    this.translucent.lobes.add(rep);
    return rep.mesh;
  }

  /** The meshes drawn, in the order added: each one's paint() changes its colour and opacity. */
  get lobes(): readonly MeshRep[] {
    return this.translucent.lobes.meshes;
  }

  /** Stop drawing every mesh, leaving its buffers alone. */
  dropMeshes(): void {
    this.reps = this.reps.filter((rep) => !(rep instanceof MeshRep));
    this.translucent.lobes.drop();
  }

  /** Destroy every mesh's buffers (vertices, indices, draw arguments, material) and stop drawing it. */
  removeMeshes(): void {
    for (const rep of this.reps) if (rep instanceof MeshRep) rep.dispose();
    this.dropMeshes();
  }

  targets(width: number, height: number, format: GPUTextureFormat): Targets {
    const d = this.device;
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const make = (f: GPUTextureFormat) => d.createTexture({ size: [width, height], format: f, usage });
    const color = make("rgba8unorm"), normal = make("rgba16float"), depth = make("depth32float");
    const aoRaw = make("r16float");
    const accum: [GPUTexture, GPUTexture] = [make("rgba16float"), make("rgba16float")];
    const image = make("rgba8unorm");
    const three = (a: GPUTexture, b: GPUTexture, c: GPUTexture) => this.group(this.layouts.three, a, b, c);
    this.noRows ??= d.createTexture({ size: [1, 1], format: "r16float", usage: GPUTextureUsage.TEXTURE_BINDING });
    return {
      width, height, format, color, normal, depth, aoRaw, accum, rows: null, marked: null, markedGroup: null,
      image, smoothGroup: this.group(this.layouts.one, image),
      aoGroup: d.createBindGroup({ layout: this.layouts.ao, entries: [
        { binding: 0, resource: normal.createView() }, { binding: 1, resource: { buffer: this.kernel } }] }),
      accumulateGroups: [three(aoRaw, normal, accum[0]), three(aoRaw, normal, accum[1])],
      rowsGroup: null,
      compositeGroups: this.compositeGroups(color, normal, accum, this.noRows),
      current: 0, samples: 0, refines: true, cameraVersion: -1, last: null, lastView: identity(),
      lastProjection: identity(), glass: null,
    };
  }

  private group(layout: GPUBindGroupLayout, ...textures: GPUTexture[]): GPUBindGroup {
    return this.device.createBindGroup({ layout,
      entries: textures.map((t, binding) => ({ binding, resource: t.createView() })) });
  }

  private compositeGroups(color: GPUTexture, normal: GPUTexture, accum: [GPUTexture, GPUTexture],
    rows: GPUTexture): [GPUBindGroup, GPUBindGroup] {
    return [this.group(this.layouts.four, color, normal, accum[0], rows),
      this.group(this.layouts.four, color, normal, accum[1], rows)];
  }

  /**
   * The target's rows for the selection light, allocated (with the groups that read them) on first use, the pass that
   * writes them and its group; with `glass` (some translucent atom drawn selected) the coverage of those it reads too
   * (`t.marked`, allocated on first use, as its pass, `rowsMarked`), returned as `marked`.
   */
  private rowsOf(t: Targets, glass: boolean): { rows: GPUTexture; rowsGroup: GPUBindGroup;
    pipeline: GPURenderPipeline; marked: GPUTexture | null } {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    if (!t.rows || !t.rowsGroup) {
      t.rows = this.device.createTexture({ size: [t.width, t.height], format: "r16float", usage });
      t.rowsGroup = this.group(this.layouts.one, t.color);
      t.compositeGroups = this.compositeGroups(t.color, t.normal, t.accum, t.rows);
    }
    if (!glass) {
      t.marked?.destroy(); // none selected any more: released (made again when one is)
      t.marked = t.markedGroup = null;
      return { rows: t.rows, rowsGroup: t.rowsGroup, pipeline: this.rowsPipeline, marked: null };
    }
    if (!t.marked || !t.markedGroup) {
      t.marked = this.device.createTexture({ size: [t.width, t.height], format: MARK_FORMAT, usage });
      t.markedGroup = this.device.createBindGroup({ layout: this.layouts.marked, entries: [
        { binding: 0, resource: t.color.createView() }, { binding: 4, resource: t.marked.createView() }] });
    }
    this.markedRowsPipeline ??= this.imagePass(compositeWgsl, this.layouts.marked, "r16float", "rowsMarked");
    return { rows: t.rows, rowsGroup: t.markedGroup, pipeline: this.markedRowsPipeline, marked: t.marked };
  }

  destroyTargets(t: Targets): void {
    for (const tex of [t.color, t.normal, t.depth, t.aoRaw, ...t.accum, t.image]) tex.destroy();
    t.rows?.destroy();
    t.marked?.destroy();
    destroyGlass(t.glass);
  }

  /**
   * Write the frame's uniforms; whether the selection light is drawn (marks on, some atom selected, its strength over
   * 0: 1 is full, less while it fades in). `mode` is how the occlusion takes its history (HISTORY_MODE's), `reproject`
   * this frame's view space to the previous frame's clip space (read when moved).
   */
  private writeFrame(t: Targets, camera: Camera, look: Look, weight: number, marks: boolean, strength: number,
    mode: number, reproject: Mat4): boolean {
    const aspect = t.width / t.height;
    const view = camera.view();
    const proj = camera.projection(aspect);
    const [near, far] = camera.clip();
    const scale = Math.max(1, t.height / 1080);
    const bg = look.background.map((c) => c ** 2.2);
    const data = new Float32Array(FRAME_FLOATS);
    data.set(view, 0);
    data.set(proj, 16);
    data.set(invert(proj as Mat4), 32);
    data.set([t.width, t.height, 1 / t.width, 1 / t.height], 48);
    const l = Math.hypot(-0.35, 0.55, 0.75);
    data.set([-0.35 / l, 0.55 / l, 0.75 / l, 0], 52);
    data.set([Math.min(look.ao.radius, camera.extent * 0.25), look.ao.intensity, look.ao.bias, this.frames % 1024], 56);
    data.set([look.outline.width * scale, look.outline.strength, look.outline.step, 0], 60);
    data.set(fogUniform(look, camera), 64);
    data.set([look.shade.ambient, look.shade.diffuse, look.shade.specular, look.shade.shininess], 68);
    data.set([look.flatness, look.saturation, look.exposure, weight], 72);
    // The front plane, when set, cuts the impostors at near (the bonds' radii are the sticks of their atoms now).
    data.set([near, far, camera.front !== null ? 1 : 0, 0], 76);
    data.set([bg[0], bg[1], bg[2], 1], 80);
    // The selection light: drawn only with the marks on and some atom selected (the composite skips it otherwise).
    // Its widths scale with the render height over 1080 lines, smaller below as larger above.
    const s = Math.min(Math.max(strength, 0), 1);
    const light = marks && this.atomsRep?.batch.selected === true && s > 0;
    const lightScale = t.height / 1080;
    data.set([LIGHT.inner * lightScale, LIGHT.band * lightScale, LIGHT.outer * lightScale, LIGHT.luminance], 84);
    data.set([BAND[0], BAND[1], BAND[2], light ? s : 0], 88);
    // The dimming of the unselected atoms: only while the light is drawn and what is drawn is split by the selection,
    // something selected (an atom, or a vertex of the cartoon's or the surface's triangles) and something not.
    const rep = this.cartoonRep, surface = this.surfaceRep, glass = this.translucent;
    const on = this.selectedDrawn || rep?.selected === true || surface?.selected === true || glass.selected;
    const off = this.unselectedDrawn || rep?.unselected === true || surface?.unselected === true || glass.unselected;
    const unselected = on && off;
    const dim = light && unselected ? Math.min(Math.max(this.dim, 0), 1) * s : 0;
    data.set([LIGHT.desaturate * dim, LIGHT.toBackground * dim, dim > 0 ? 1 : 0, 0], 92);
    // The occlusion's history: how it is taken, the most frames kept while moving, the frames since the view last
    // started again or moved; then the reprojection into the previous frame.
    data.set([mode, MOTION_HISTORY, t.samples, 0], 96);
    data.set(reproject, 100);
    // The engraving's hatching, its spacing scaled with the frame's height (all 0 under the other looks, never read).
    data.set(hatchUniform(look, t.height), 116);
    this.device.queue.writeBuffer(this.frame, 0, data);
    return light;
  }

  /**
   * Draw one frame into `output` (a view of a texture in `t.format`). While the camera does not
   * change, successive calls refine the occlusion; `t.samples` says how many frames it has since the view last started
   * again or moved. When only the camera moved since the previous frame (its `moves` stepped as its `version` did) and
   * `carry` (on by default), each pixel carries its occlusion history along from where its surface point lay then
   * (core/motion.ts's historyStep decides); any other change starts it again.
   * With `marks`, the selection light is drawn around the selected atoms (the interactive view); never in a figure.
   * `strength` (0 to 1, full by default) is how far the light has faded in.
   * With `smooth` (by default as the view is drawn under the look: on, but off under Swift, whose `smooth` is false;
   * core/figure.ts's `smoothing`), the composite draws into `t.image` and a last pass (gpu/shaders/smooth.wgsl) draws
   * it into `output`, smoothing the stair-steps along its edges and leaving the selection light's pixels (the
   * composite's alpha 0) as they are; off, the composite draws into `output` directly.
   * What the look does not draw is not run: without occlusion (its intensity 0) no occlusion pass and no accumulation,
   * the composite reading every pixel as unoccluded, so the first frame is final (`t.refines` false); without an
   * outline (its strength 0) the composite never samples it.
   */
  render(t: Targets, camera: Camera, look: Look, output: GPUTextureView, marks = false, strength = 1,
    carry = true, smooth = smoothing(look, false)): void {
    const occlusion = occludes(look), outline = look.outline.strength > 0;
    const now: FrameKey = { version: camera.version, moves: camera.moves,
      occlusion: [Math.min(look.ao.radius, camera.extent * 0.25), look.ao.intensity, look.ao.bias] };
    const step = historyStep(t.last, now, carry);
    if (step !== "still") t.samples = 0;
    const view = camera.view();
    const projection = camera.projection(t.width / t.height);
    const reproject = step === "moved" ? multiply(multiply(t.lastProjection, t.lastView), invert(view)) : identity();
    t.last = now;
    t.lastView = view;
    t.lastProjection = projection;
    t.cameraVersion = camera.version;
    const light = this.writeFrame(t, camera, look, 1 / (t.samples + 1), marks, strength, HISTORY_MODE[step],
      reproject);
    const encoder = this.device.createCommandEncoder();
    const g = encoder.beginRenderPass({
      colorAttachments: [
        { view: t.color.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" },
        { view: t.normal.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
    });
    g.setBindGroup(0, this.frameGroup);
    for (const rep of this.reps) rep.draw(g);
    this.translucent.drawOpaque(g);
    g.end();

    // The occlusion and its accumulation, only when the look draws occlusion; without, the history is left as it is
    // (its parameters changed, so the next frame with occlusion starts it again) and the composite never reads it.
    const previous = t.current, next = occlusion ? 1 - t.current : t.current;
    if (occlusion) {
      const ao = encoder.beginRenderPass({ colorAttachments: [
        { view: t.aoRaw.createView(), clearValue: [1, 1, 1, 1], loadOp: "clear", storeOp: "store" }] });
      ao.setPipeline(this.aoPipeline);
      ao.setBindGroup(0, this.frameGroup);
      ao.setBindGroup(1, t.aoGroup);
      ao.draw(3);
      ao.end();

      const acc = encoder.beginRenderPass({ colorAttachments: [
        { view: t.accum[next].createView(), clearValue: [1, 1, 1, 1], loadOp: "clear", storeOp: "store" }] });
      acc.setPipeline(this.accumulatePipeline);
      acc.setBindGroup(0, this.frameGroup);
      acc.setBindGroup(1, t.accumulateGroups[previous]);
      acc.draw(3);
      acc.end();
    }

    if (light) {
      // The selection light's horizontal pass; the composite finishes the distance down the columns. With some
      // translucent atom drawn selected, their coverage first, which the pass reads beside the colours' bits.
      const { rows: rowsTexture, rowsGroup, pipeline, marked } = this.rowsOf(t, this.translucent.selectedAtoms);
      if (marked) this.translucent.markSelected(encoder, t.depth, this.frameGroup, marked.createView());
      const rows = encoder.beginRenderPass({ colorAttachments: [
        { view: rowsTexture.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }] });
      rows.setPipeline(pipeline);
      rows.setBindGroup(0, this.frameGroup);
      rows.setBindGroup(1, rowsGroup);
      rows.draw(3);
      rows.end();
    }

    const out = encoder.beginRenderPass({ colorAttachments: [
      { view: smooth ? t.image.createView() : output, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }] });
    out.setPipeline(this.composite(smooth ? "rgba8unorm" : t.format, smooth, occlusion, outline, !!look.hatch));
    out.setBindGroup(0, this.frameGroup);
    out.setBindGroup(1, t.compositeGroups[next]);
    out.draw(3);
    out.end();
    // The translucent ribbon, surface, atoms and lobes over the composited image, while there are any.
    if (this.translucent.active) {
      this.translucent.draw(encoder, t, this.frameGroup, smooth ? t.image.createView() : output,
        smooth ? "rgba8unorm" : t.format);
    } else if (t.glass) {
      // Nothing translucent any more: its two targets released (made again if a part turns translucent).
      destroyGlass(t.glass);
      t.glass = null;
    }

    if (smooth) {
      // The last pass: the stair-steps along the edges smoothed, the selection light's pixels left as they are.
      const last = encoder.beginRenderPass({ colorAttachments: [
        { view: output, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }] });
      last.setPipeline(this.smoothing(t.format));
      last.setBindGroup(0, this.frameGroup);
      last.setBindGroup(1, t.smoothGroup);
      last.draw(3);
      last.end();
    }
    this.device.queue.submit([encoder.finish()]);
    t.current = next;
    t.samples++;
    t.refines = occlusion;
    this.frames++;
  }

  /**
   * Render `samples` refined frames offscreen at any size and return the image as RGBA bytes, row by row from the
   * top; with `marks` (off by default) the selection light is drawn at full strength, as in the interactive view;
   * with `smooth` (on by default, under every look: a figure is never drawn the cheap way, Swift's too; core/figure.ts's
   * `smoothing`) the stair-steps along the edges are smoothed.
   * Reproducible: the occlusion noise is seeded as if from frame 0 (sample i as frame i), so the same inputs give the
   * same bytes. Each sample sets the frame count and puts the interactive one back before anything else can run, so
   * the view drawing while this waits on the GPU neither shifts the seeds nor loses its own count.
   * A look without occlusion has nothing to refine: one frame is drawn, the same image every sample would give
   * (core/figure.ts's `figureSamples`).
   */
  async renderPixels(camera: Camera, look: Look, width: number, height: number, samples: number,
    { marks = false, smooth = smoothing(look, true) }: { marks?: boolean; smooth?: boolean } = {}):
    Promise<Uint8ClampedArray<ArrayBuffer>> {
    const d = this.device;
    const t = this.targets(width, height, "rgba8unorm");
    const image = d.createTexture({ size: [width, height], format: "rgba8unorm",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const view = image.createView();
    const drawn = figureSamples(look, samples);
    for (let i = 0; i < drawn; i++) {
      const frames = this.frames;
      this.frames = i;
      try {
        this.render(t, camera, look, view, marks, 1, true, smooth);
      } finally {
        this.frames = frames;
      }
      if (i % 8 === 7) await d.queue.onSubmittedWorkDone(); // keep the queue short on big images
    }
    return this.readImage(image, t);
  }

  /**
   * Render a turn offscreen and return its last frame as RGBA bytes, row by row from the top, without the selection
   * light. On targets of its own it draws frame 0 at `camera`, then `steps` times turns it (`turn(camera)`: the camera
   * passed is turned) and draws one frame, with `carry` (on by default: the occlusion's history is carried along
   * while only the camera moves; off, each frame starts again, as the view drew a turn before it was carried) and
   * `smooth` (on by default: the stair-steps along the edges are smoothed, as render smooths them).
   * Reproducible: frame i is seeded as renderPixels seeds sample i, and the interactive frame count is put back as it is
   * there.
   */
  async renderMotion(camera: Camera, look: Look, width: number, height: number, steps: number,
    turn: (c: Camera) => void, { carry = true, smooth = true }: { carry?: boolean; smooth?: boolean } = {}):
    Promise<Uint8ClampedArray<ArrayBuffer>> {
    const d = this.device;
    const t = this.targets(width, height, "rgba8unorm");
    const image = d.createTexture({ size: [width, height], format: "rgba8unorm",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const view = image.createView();
    for (let i = 0; i <= steps; i++) {
      if (i > 0) turn(camera);
      const frames = this.frames;
      this.frames = i;
      try {
        this.render(t, camera, look, view, false, 1, carry, smooth);
      } finally {
        this.frames = frames;
      }
      if (i % 8 === 7) await d.queue.onSubmittedWorkDone(); // keep the queue short on big images
    }
    return this.readImage(image, t);
  }

  /**
   * Read an offscreen image (rgba8unorm, the targets' size) back as RGBA bytes, row by row from the top, then destroy
   * it and the targets it was drawn with.
   */
  private async readImage(image: GPUTexture, t: Targets): Promise<Uint8ClampedArray<ArrayBuffer>> {
    const d = this.device;
    const { width, height } = t;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const readback = d.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = d.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: image }, { buffer: readback, bytesPerRow }, [width, height]);
    d.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const rows = new Uint8Array(readback.getMappedRange());
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) pixels.set(rows.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
    readback.unmap();
    readback.destroy();
    image.destroy();
    this.destroyTargets(t);
    return pixels;
  }

  /**
   * Render `samples` refined frames at any size and return the image as PNG bytes: a figure, never with the light.
   * `overlay`, when given, draws over the pixels on the 2D context that encodes them (width × height), before encoding.
   */
  async capture(camera: Camera, look: Look, width: number, height: number, samples: number,
                overlay?: CaptureOverlay): Promise<Blob> {
    const { canvas } = await this.captureImage(camera, look, width, height, samples, overlay);
    return canvas.convertToBlob({ type: "image/png" });
  }

  /** What capture encodes: the 2D canvas holding the figure's pixels, `overlay` drawn over them, and its context. */
  async captureImage(camera: Camera, look: Look, width: number, height: number, samples: number,
    overlay?: CaptureOverlay): Promise<{ canvas: OffscreenCanvas; context: OffscreenCanvasRenderingContext2D }> {
    const pixels = await this.renderPixels(camera, look, width, height, samples, { marks: false });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas to encode the image");
    context.putImageData(new ImageData(pixels, width, height), 0, 0);
    overlay?.(context, width, height);
    return { canvas, context };
  }
}
