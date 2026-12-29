// The translucent pass: the ribbon and the surface where an opacity rule makes them translucent (their meshes'
// `opacities`, core/cartoon.ts), drawn by gpu/shaders/translucent.wgsl. The renderer (gpu/renderer.ts) hands each part
// here while some vertex of it is translucent, and draws it itself, as before, while it is opaque. A part held here is
// drawn twice: its opaque fragments in the G-buffer pass (drawOpaque), as the renderer would have drawn them, and the
// others after the composite (draw): weighted blended order-independent transparency into an accumulation
// (rgba16float) and a revealage (r16float) target, depth-tested against the opaque depth without writing it, then the
// resolve over the composited image. The surface is one layer (its back faces culled: it is closed and wound outward);
// the ribbon keeps its two faces, but in the looks of a picture (translucent.wgsl's `formed`). The translucent atoms (gpu/atom_glass.ts) are drawn in the same pass, into the same
// accumulation and revealage, after a depth pass of their own that keeps them one layer; so are an orbital's translucent
// lobes (gpu/lobe_glass.ts). The metals' bonds, rods of glass, are of the atoms' layer: an atom batch is translucent with
// one drawn. While no part is held and no atom or lobe is translucent, nothing of this runs: no pass, no target. In the
// view, with the selection light on, the selected translucent atoms' coverage is drawn before the light's rows
// (markSelected), which read it.
import { type CartoonMesh, SELECTED_ALPHA, selectionAlphas } from "../core/cartoon.ts";
import type { AtomBatch } from "./atom_batch.ts";
import { AtomGlass, glassTargets, NO_FRAGMENT, type NearestTarget } from "./atom_glass.ts";
import { destroyLobeTarget, LobeGlass, type LobeTarget } from "./lobe_glass.ts";
import commonWgsl from "./shaders/common.wgsl";
import glassWgsl from "./shaders/glass.wgsl";
import translucentWgsl from "./shaders/translucent.wgsl";

/**
 * At it a vertex (a fragment) is opaque, under it translucent, however little: the shader passes on the transparency,
 * 1 − opacity, which stays exactly 0 across a triangle whose vertices are all opaque.
 */
export const OPAQUE = 1;

/**
 * The bounds of a translucent fragment's depth weight: the largest keeps the accumulation (rgba16float, finite up to
 * 65504) finite for at least 256 fragments at full opacity on one pixel (256 × 200 = 51200), the smallest keeps the
 * farthest and faintest fragments above nothing.
 */
export const WEIGHT_MIN = 0.01;
export const WEIGHT_MAX = 200;

/** The bounds as the shader declares them (prefixed to gpu/shaders/translucent.wgsl, whose `weight` uses them). */
export const WEIGHT_WGSL =
  `const WEIGHT_MIN: f32 = ${WEIGHT_MIN};\nconst WEIGHT_MAX: f32 = ${WEIGHT_MAX.toFixed(1)};\n`;

/**
 * A translucent fragment's weight, as the shader's `weight` computes it: its opacity times its nearness (1 − depth,
 * the depth its fraction of the clipping range, 0 nearest) cubed and scaled to WEIGHT_MAX, clamped to the bounds.
 * Nearer weighs more; what it adds to the accumulation is its premultiplied colour and its opacity times this.
 */
export function glassWeight(opacity: number, depth: number): number {
  const d = Math.min(Math.max(depth, 0), 1);
  return opacity * Math.min(Math.max(WEIGHT_MAX * (1 - d) ** 3, WEIGHT_MIN), WEIGHT_MAX);
}

/** The meshes an opacity rule makes translucent (the atoms are an AtomBatch's: gpu/atom_glass.ts). */
export type GlassPart = "cartoon" | "surface";

/** Whether the mesh draws something translucent: a triangle, and a vertex whose opacity is under OPAQUE. */
export function isTranslucent(mesh: CartoonMesh | null): boolean {
  const opacities = mesh?.opacities;
  if (!mesh || !opacities || mesh.indices.length === 0) return false;
  for (let v = 0; v < opacities.length; v++) if (opacities[v] < OPAQUE) return true;
  return false;
}

/**
 * A target's own textures for the translucent pass, allocated the first time it draws one, and the resolve's group;
 * the translucent atoms' depth pass's targets (nearest fragments' ids), the first time it draws one of them; the
 * lobes' while one is translucent.
 */
export interface GlassTargets {
  accum: GPUTexture;
  reveal: GPUTexture;
  group: GPUBindGroup;
  nearest: NearestTarget | null;
  lobes: LobeTarget | null;
}

/** What the pass needs of the renderer's targets: their size, the opaque depth, and its own (null until drawn). */
export interface GlassHost {
  width: number;
  height: number;
  depth: GPUTexture;
  glass: GlassTargets | null;
}

/** A part's mesh on the GPU: positions, normals, colours (the selection's alpha), opacities and indices. */
class GlassMesh {
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private buffers: GPUBuffer[] = [];
  private indices?: GPUBuffer;
  private group?: GPUBindGroup;
  private vertexRoom = 0;
  private indexRoom = 0;
  /** The mesh uploaded last; how many indices it has. */
  mesh: CartoonMesh | null = null;
  count = 0;
  /** Whether some vertex is selected, and whether some is not. */
  anyOn = false;
  anyOff = false;

  constructor(device: GPUDevice, layout: GPUBindGroupLayout) {
    this.device = device;
    this.layout = layout;
  }

  /** Upload the mesh with these selection alphas (one per vertex), reusing the buffers when it fits in them. */
  upload(mesh: CartoonMesh, alphas: Uint8Array): void {
    const d = this.device, vertices = mesh.colors.length, count = mesh.indices.length;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    if (this.buffers.length === 0 || vertices > this.vertexRoom) {
      for (const b of this.buffers) b.destroy();
      const room = Math.max(vertices, 1);
      this.buffers = [16, 16, 4, 4].map((size) => d.createBuffer({ size: Math.max(room * size, 16), usage: storage }));
      this.vertexRoom = room;
      this.group = d.createBindGroup({ layout: this.layout,
        entries: this.buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    }
    if (!this.indices || count > this.indexRoom) {
      this.indices?.destroy();
      this.indexRoom = Math.max(count, 4);
      this.indices = d.createBuffer({ size: this.indexRoom * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    }
    this.mesh = mesh;
    if (vertices > 0) {
      const positions = new Float32Array(vertices * 4), normals = new Float32Array(vertices * 4);
      for (let v = 0; v < vertices; v++) {
        for (let c = 0; c < 3; c++) {
          positions[v * 4 + c] = mesh.positions[v * 3 + c];
          normals[v * 4 + c] = mesh.normals[v * 3 + c];
        }
      }
      d.queue.writeBuffer(this.buffers[0], 0, positions);
      d.queue.writeBuffer(this.buffers[1], 0, normals);
      d.queue.writeBuffer(this.buffers[3], 0, mesh.opacities ?? new Float32Array(vertices).fill(1));
    }
    this.select(alphas);
    if (count > 0) d.queue.writeBuffer(this.indices, 0, mesh.indices);
    this.count = count;
  }

  /** Give the vertices these selection alphas (one per vertex): only the colour buffer is written again. */
  select(alphas: Uint8Array): void {
    const colors = this.mesh?.colors;
    this.anyOn = this.anyOff = false;
    if (!colors || colors.length === 0 || this.buffers.length === 0) return;
    const out = new Uint32Array(colors.length);
    for (let v = 0; v < colors.length; v++) {
      if (alphas[v] === SELECTED_ALPHA) this.anyOn = true;
      else this.anyOff = true;
      out[v] = ((colors[v] & 0x00ffffff) | (alphas[v] << 24)) >>> 0;
    }
    this.device.queue.writeBuffer(this.buffers[2], 0, out);
  }

  draw(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline): void {
    if (!this.group || !this.indices || this.count === 0) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(1, this.group);
    pass.setIndexBuffer(this.indices, "uint32");
    pass.drawIndexed(this.count);
  }

  dispose(): void {
    for (const b of this.buffers) b.destroy();
    this.indices?.destroy();
    this.buffers = [];
    this.indices = this.group = undefined;
    this.mesh = null;
    this.count = this.vertexRoom = this.indexRoom = 0;
    this.anyOn = this.anyOff = false;
  }
}

export class Translucent {
  private readonly device: GPUDevice;
  private readonly frameLayout: GPUBindGroupLayout;
  /** The parts held (those translucent now), in the order first held. */
  private readonly parts = new Map<GlassPart, GlassMesh>();
  /** Created the first time a part is held, with the pipelines (per part, and the resolve's per output format). */
  private module?: GPUShaderModule;
  private meshLayout?: GPUBindGroupLayout;
  private resolveLayout?: GPUBindGroupLayout;
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  /** The translucent atoms' pipelines, which the atom batch draws with (nothing made while every atom is opaque). */
  readonly atomGlass: AtomGlass;
  /** The renderer's atom batch, once it has one: drawn here while some atom of it is translucent. */
  atoms: AtomBatch | null = null;
  /** The renderer's meshes (an orbital's lobes): those translucent are drawn here. */
  readonly lobes: LobeGlass;

  /** `frameLayout` is the renderer's frame uniform's (group 0 of every pass), `lobeLayout` its meshes' (group 1). */
  constructor(device: GPUDevice, frameLayout: GPUBindGroupLayout, lobeLayout: GPUBindGroupLayout) {
    this.device = device;
    this.frameLayout = frameLayout;
    this.atomGlass = new AtomGlass(device, frameLayout, WEIGHT_WGSL);
    this.lobes = new LobeGlass(device, frameLayout, lobeLayout, WEIGHT_WGSL);
  }

  /**
   * Hold the part's mesh while it is translucent (isTranslucent), its vertices' selection alphas from the mask (as
   * the cartoon's, core/cartoon.ts's selectionAlphas): true then, the renderer leaving it to this pass. Otherwise
   * (null, or opaque everywhere) drop what was held of it and return false: the renderer draws it.
   */
  set(part: GlassPart, mesh: CartoonMesh | null, selection: Uint8Array | null): boolean {
    if (!mesh || !isTranslucent(mesh)) {
      this.parts.get(part)?.dispose();
      this.parts.delete(part);
      return false;
    }
    let held = this.parts.get(part);
    if (!held) {
      this.prepare();
      held = new GlassMesh(this.device, this.meshLayout!);
      this.parts.set(part, held);
    }
    held.upload(mesh, selectionAlphas(mesh, selection));
    return true;
  }

  /** A new selection: the parts held take their vertices' alphas from it. */
  select(selection: Uint8Array | null): void {
    for (const held of this.parts.values()) if (held.mesh) held.select(selectionAlphas(held.mesh, selection));
  }

  /** Whether some part held draws a triangle, or some atom drawn or lobe is translucent: the pass runs then only. */
  get active(): boolean {
    for (const held of this.parts.values()) if (held.count > 0) return true;
    return this.atoms?.translucent === true || this.lobes.active;
  }

  /** Whether some vertex of a part held is selected, and whether some is not (the selection light's dimming). */
  get selected(): boolean {
    for (const held of this.parts.values()) if (held.count > 0 && held.anyOn) return true;
    return false;
  }

  get unselected(): boolean {
    for (const held of this.parts.values()) if (held.count > 0 && held.anyOff) return true;
    return false;
  }

  /** Whether some translucent atom drawn is selected: the selection light then reads their coverage (markSelected). */
  get selectedAtoms(): boolean {
    return this.atoms?.selectedGlass === true;
  }

  /**
   * In the view, with the selection light on and some translucent atom drawn selected, before the light's rows: the
   * selected translucent atoms' coverage into `marks` (atom_glass.ts's MARK_FORMAT, cleared to 0; 1 where one is
   * drawn), depth-tested against the opaque depth `depth` without writing it, so that the light goes around them as
   * around the opaque ones. Never in a figure (no light), and nothing while none is selected.
   */
  markSelected(encoder: GPUCommandEncoder, depth: GPUTexture, frameGroup: GPUBindGroup, marks: GPUTextureView): void {
    const atoms = this.atoms;
    if (!atoms?.selectedGlass) return;
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: marks, clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" }],
      depthStencilAttachment: { view: depth.createView(), depthReadOnly: true } });
    pass.setBindGroup(0, frameGroup);
    atoms.drawGlass(pass, "mark");
    pass.end();
  }

  /** The shader, its layouts: made once, the first time a part is held. */
  private prepare(): void {
    if (this.module) return;
    const d = this.device, V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT;
    this.module = d.createShaderModule({ code: commonWgsl + WEIGHT_WGSL + glassWgsl + translucentWgsl });
    this.meshLayout = d.createBindGroupLayout({ entries: [0, 1, 2, 3].map((binding) =>
      ({ binding, visibility: V, buffer: { type: "read-only-storage" as const } })) });
    this.resolveLayout = d.createBindGroupLayout({ entries: [4, 5].map((binding) =>
      ({ binding, visibility: F, texture: { sampleType: "unfilterable-float" as const } })) });
  }

  /**
   * The pipeline of `key`: `opaque PART` (the G-buffer's targets, depth written, no culling, as the renderer's
   * geometry), `glass PART` (the accumulation and the revealage, depth tested only, the surface's back faces culled)
   * or `resolve FORMAT` (a full-screen triangle blended over the image by its alpha, its colour only written).
   */
  private pipeline(key: string): GPURenderPipeline {
    let p = this.pipelines.get(key);
    if (p) return p;
    const d = this.device, module = this.module!, [kind, name] = key.split(" ");
    const constants = { SMOOTH: name === "surface" ? 1 : 0 };
    const layout = (group: GPUBindGroupLayout) => d.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, group] });
    if (kind === "resolve") {
      p = d.createRenderPipeline({ layout: layout(this.resolveLayout!),
        vertex: { module, entryPoint: "fullscreen" },
        fragment: { module, entryPoint: "resolve", targets: [{ format: name as GPUTextureFormat,
          writeMask: GPUColorWrite.RED | GPUColorWrite.GREEN | GPUColorWrite.BLUE,
          blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
            alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
        primitive: { topology: "triangle-list" } });
    } else if (kind === "opaque") {
      p = d.createRenderPipeline({ layout: layout(this.meshLayout!), vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fsOpaque", constants,
          targets: [{ format: "rgba8unorm" }, { format: "rgba16float" }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" } });
    } else {
      p = d.createRenderPipeline({ layout: layout(this.meshLayout!), vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fsGlass", constants, targets: glassTargets() },
        primitive: { topology: "triangle-list", cullMode: name === "surface" ? "back" : "none", frontFace: "ccw" },
        depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "less" } });
    }
    this.pipelines.set(key, p);
    return p;
  }

  /** In the G-buffer pass (its group 0 the frame's): the opaque fragments of the parts held. */
  drawOpaque(pass: GPURenderPassEncoder): void {
    for (const [part, held] of this.parts) if (held.count > 0) held.draw(pass, this.pipeline(`opaque ${part}`));
  }

  /**
   * After the composite drew `output` (in `format`): the translucent fragments of the parts held into the targets'
   * accumulation and revealage (allocated the first time, kept in `t.glass`), depth-tested against `t.depth`; then
   * the resolve over `output`. While some atom is translucent, first a depth pass of the translucent atoms writing
   * the id of their nearest fragment at each pixel (its targets allocated the first time, kept in `t.glass`), then the
   * atoms blended with the parts, only that fragment at each pixel; so with the lobes (gpu/lobe_glass.ts), whose
   * targets are released once none is translucent. Nothing while no part is held and no atom or lobe is translucent.
   */
  draw(encoder: GPUCommandEncoder, t: GlassHost, frameGroup: GPUBindGroup, output: GPUTextureView,
    format: GPUTextureFormat): void {
    if (!this.active) return;
    this.prepare(); // the resolve's shader and layouts, made here when only atoms are translucent
    const glass = t.glass ??= this.targets(t.width, t.height);
    const atoms = this.atoms?.translucent ? this.atoms : null;
    let nearest: NearestTarget | null = null;
    if (atoms) {
      nearest = glass.nearest ??= this.atomGlass.nearest(t.width, t.height);
      const depth = encoder.beginRenderPass({
        colorAttachments: [{ view: nearest.ids.createView(), clearValue: [NO_FRAGMENT, 0, 0, 0], loadOp: "clear",
          storeOp: "store" }],
        depthStencilAttachment: { view: nearest.depth.createView(), depthClearValue: 1, depthLoadOp: "clear",
          depthStoreOp: "discard" } });
      depth.setBindGroup(0, frameGroup);
      atoms.drawGlass(depth, "depth");
      depth.end();
    }
    if (this.lobes.active) {
      glass.lobes = this.lobes.drawDepth(encoder, glass.lobes, t.width, t.height, frameGroup);
    } else {
      destroyLobeTarget(glass.lobes);
      glass.lobes = null;
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: glass.accum.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear", storeOp: "store" },
        { view: glass.reveal.createView(), clearValue: [1, 1, 1, 1], loadOp: "clear", storeOp: "store" },
      ],
      depthStencilAttachment: { view: t.depth.createView(), depthReadOnly: true },
    });
    pass.setBindGroup(0, frameGroup);
    for (const [part, held] of this.parts) if (held.count > 0) held.draw(pass, this.pipeline(`glass ${part}`));
    if (atoms && nearest) {
      pass.setBindGroup(2, nearest.group);
      atoms.drawGlass(pass, "glass");
    }
    if (glass.lobes) this.lobes.draw(pass, glass.lobes);
    pass.end();
    const resolve = encoder.beginRenderPass({ colorAttachments: [{ view: output, loadOp: "load", storeOp: "store" }] });
    resolve.setPipeline(this.pipeline(`resolve ${format}`));
    resolve.setBindGroup(0, frameGroup);
    resolve.setBindGroup(1, glass.group);
    resolve.draw(3);
    resolve.end();
  }

  /** The accumulation and revealage of a target this size, and the resolve's group reading them. */
  private targets(width: number, height: number): GlassTargets {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const accum = this.device.createTexture({ size: [width, height], format: "rgba16float", usage });
    const reveal = this.device.createTexture({ size: [width, height], format: "r16float", usage });
    const group = this.device.createBindGroup({ layout: this.resolveLayout!, entries: [
      { binding: 4, resource: accum.createView() }, { binding: 5, resource: reveal.createView() }] });
    return { accum, reveal, group, nearest: null, lobes: null };
  }
}

/** Destroy a target's own textures for the translucent pass, if it has any (the atoms' and the lobes' depths too). */
export function destroyGlass(glass: GlassTargets | null): void {
  glass?.accum.destroy();
  glass?.reveal.destroy();
  glass?.nearest?.depth.destroy();
  glass?.nearest?.ids.destroy();
  destroyLobeTarget(glass?.lobes ?? null);
}
