// An orbital's lobes in the translucent pass (gpu/translucent.ts), while their opacity is under 1: a depth pass of them
// alone writes the distance from the eye to the nearest one at each pixel into a target of their own, then, among the
// pass's other parts, only the surface at that distance is blended (gpu/shaders/lobe_glass.wgsl). While every lobe is
// solid nothing here is made or drawn: the renderer draws them in the G-buffer (reps/lobes.ts).
import type { MeshRep } from "../reps/lobes.ts";
import { glassTargets } from "./atom_glass.ts";
import commonWgsl from "./shaders/common.wgsl";
import glassWgsl from "./shaders/glass.wgsl";
import lobeGlassWgsl from "./shaders/lobe_glass.wgsl";

/**
 * The share of what is behind that a lobe of this opacity covers, as lobe_glass.wgsl's `coverage`, `facing` its normal's
 * cosine with the direction to the eye: the opacity where it faces the eye, more as it turns away.
 */
export function lobeCoverage(opacity: number, facing: number): number {
  return 1 - (1 - opacity) ** (1 / Math.max(Math.abs(facing), 0.1));
}

/** The depth pass's targets (its depth, and the nearest lobe's distance to the eye), and the group reading the latter. */
export interface LobeTarget {
  depth: GPUTexture;
  distance: GPUTexture;
  group: GPUBindGroup;
}

/** Destroy a target's textures for the lobes, if it has any. */
export function destroyLobeTarget(target: LobeTarget | null): void {
  target?.depth.destroy();
  target?.distance.destroy();
}

/** The two passes' pipelines, and the layout of the group the second reads the distances through. */
interface LobePipelines {
  nearest: GPUBindGroupLayout;
  depth: GPURenderPipeline;
  glass: GPURenderPipeline;
}

export class LobeGlass {
  private readonly device: GPUDevice;
  private readonly frameLayout: GPUBindGroupLayout;
  private readonly meshLayout: GPUBindGroupLayout;
  /** Prefixed to the shader: the weight's bounds (gpu/translucent.ts's WEIGHT_WGSL). */
  private readonly prefix: string;
  /** Made the first time a lobe is translucent. */
  private pipelines?: LobePipelines;
  /** The renderer's meshes, solid ones too, in the order added. */
  private held: MeshRep[] = [];

  /** `frameLayout` is the renderer's frame uniform's (group 0), `meshLayout` its meshes' (group 1). */
  constructor(device: GPUDevice, frameLayout: GPUBindGroupLayout, meshLayout: GPUBindGroupLayout, prefix: string) {
    this.device = device;
    this.frameLayout = frameLayout;
    this.meshLayout = meshLayout;
    this.prefix = prefix;
  }

  get meshes(): readonly MeshRep[] {
    return this.held;
  }

  /** Draw this mesh here whenever it is translucent, until the next drop(). */
  add(mesh: MeshRep): void {
    this.held.push(mesh);
  }

  /** Let every mesh go, leaving its buffers alone. */
  drop(): void {
    this.held = [];
  }

  /** Whether some mesh is translucent. */
  get active(): boolean {
    return this.held.some((mesh) => mesh.translucent);
  }

  /** The depth pass, into the target `held` (one this size is made when null): returns it, for draw(). */
  drawDepth(encoder: GPUCommandEncoder, held: LobeTarget | null, width: number, height: number,
    frameGroup: GPUBindGroup): LobeTarget {
    const target = held ?? this.target(width, height);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target.distance.createView(), clearValue: [0, 0, 0, 0], loadOp: "clear",
        storeOp: "store" }],
      depthStencilAttachment: { view: target.depth.createView(), depthClearValue: 1, depthLoadOp: "clear",
        depthStoreOp: "discard" } });
    pass.setBindGroup(0, frameGroup);
    this.drawAll(pass, this.prepared().depth);
    pass.end();
    return target;
  }

  /** In the translucent pass (its group 0 the frame's): the nearest lobe at each pixel, as drawDepth left it. */
  draw(pass: GPURenderPassEncoder, target: LobeTarget): void {
    pass.setBindGroup(2, target.group);
    this.drawAll(pass, this.prepared().glass);
  }

  private drawAll(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline): void {
    for (const mesh of this.held) if (mesh.translucent) mesh.drawWith(pass, pipeline);
  }

  private prepared(): LobePipelines {
    if (this.pipelines) return this.pipelines;
    const d = this.device;
    const module = d.createShaderModule({ code: commonWgsl + this.prefix + glassWgsl + lobeGlassWgsl });
    const nearest = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } }] });
    const make = (entryPoint: string, groups: GPUBindGroupLayout[], targets: GPUColorTargetState[],
      depthWriteEnabled: boolean) => d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, this.meshLayout, ...groups] }),
      vertex: { module, entryPoint: "vs" }, fragment: { module, entryPoint, targets },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: "depth32float", depthWriteEnabled, depthCompare: "less" } });
    this.pipelines = { nearest, depth: make("fsDepth", [], [{ format: "r32float" }], true),
      glass: make("fs", [nearest], glassTargets(), false) };
    return this.pipelines;
  }

  private target(width: number, height: number): LobeTarget {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT;
    const depth = this.device.createTexture({ size: [width, height], format: "depth32float", usage });
    const distance = this.device.createTexture({ size: [width, height], format: "r32float",
      usage: usage | GPUTextureUsage.TEXTURE_BINDING });
    const group = this.device.createBindGroup({ layout: this.prepared().nearest,
      entries: [{ binding: 0, resource: distance.createView() }] });
    return { depth, distance, group };
  }
}
