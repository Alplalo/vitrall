// The translucent atoms' pipelines, beside gpu/atom_batch.ts: spheres and sticks whose atoms' opacities (from the
// opacity rules, `Built.atomOpacities`) are under 1. While some atom drawn is, its batch draws the opaque atoms and the
// opaque halves of bonds in the G-buffer pass with the `solid` pipelines (spheres.wgsl's and cylinders.wgsl's
// `vsSolid`), and the translucent pass (gpu/translucent.ts) the others, as one layer: a depth pass (`depth`,
// atom_glass.wgsl's `fsDepth`) writes the id of the nearest translucent atom fragment at each pixel (fragmentId;
// nearestId) into a target of their own, then the blended pass (`glass`, `fsGlass`) keeps only the fragment of that id
// (onLayer), so that where a sphere and its sticks, or neighbouring atoms, overlap, even at the same depth, the pixel is
// blended once. Both passes give a fragment the same depth (glassDepth: every cap on the front plane CAP_DEPTH), and the
// blended one its opacity with a rim (rimOpacity), denser toward the silhouette, so a translucent atom keeps its volume.
// The metals' bonds, rods of glass (gpu/partial_bonds.ts's ROD), are of that layer whatever their atoms' opacities.
// While every atom is opaque and no rod drawn, nothing here is made or drawn: the batch draws as before.
import atomGlassWgsl from "./shaders/atom_glass.wgsl";
import commonWgsl from "./shaders/common.wgsl";
import cylindersWgsl from "./shaders/cylinders.wgsl";
import glassWgsl from "./shaders/glass.wgsl";
import spheresWgsl from "./shaders/spheres.wgsl";

/** The id target's value where no translucent atom fragment is (its clear value): no fragment has it. */
export const NO_FRAGMENT = 0;

/**
 * The id of the fragments of atom i's sphere or bond i's cylinder (its half or halves) in the translucent pass, as
 * spheres.wgsl's and cylinders.wgsl's `vsGlass` give it: 2i + 1 and 2i + 2, distinct and never NO_FRAGMENT. Each
 * is one quad, covering a pixel once.
 */
export function fragmentId(shape: AtomShape, i: number): number {
  return shape === "spheres" ? i * 2 + 1 : i * 2 + 2;
}

/** A translucent atom fragment at a pixel: its id (fragmentId) and its depth (the depth buffer's). */
export interface AtomFragment {
  id: number;
  depth: number;
}

/**
 * The id the depth pass leaves at a pixel, its fragments in the order drawn: the nearest's (the depth test "less",
 * cleared to 1), the first drawn among equally near ones; NO_FRAGMENT without one.
 */
export function nearestId(fragments: Iterable<AtomFragment>): number {
  let depth = 1, id = NO_FRAGMENT;
  for (const f of fragments) {
    if (f.depth < depth) {
      depth = f.depth;
      id = f.id;
    }
  }
  return id;
}

/**
 * Whether a translucent atom fragment of id `id` is blended, the depth pass having left `nearest` at its pixel: as the
 * shader's `kept`, when they are the same; so one fragment per pixel at most.
 */
export function onLayer(id: number, nearest: number): boolean {
  return id === nearest;
}

/**
 * How fast a translucent atom's opacity rises toward 1 as its surface turns away from the viewer: the power of
 * 1 − |n·v| in rimOpacity. Under 1, the rise is quickest near the centre and gentlest at the silhouette: the rim
 * spreads over the whole disc, so a sphere's edges are drawn denser than its centre and it reads as a ball, not a flat
 * disc, with no thin ring at the silhouette. A power of 1 or more puts most of the rise at the silhouette, where
 * 1 − |n·v| grows fastest across the image, so each atom gets a thin dark ring one or two pixels wide, read as dots
 * (the gate opacity, on trypsin in spacefill at 35%: powers 2, 1, 0.5 left 1.11%, 0.60%, 0.44% of the pixels standing
 * out without clipping). At 0.5 an atom at 35% is at 59% where its surface is 30° off the view and at 81% at 60°.
 */
export const RIM_POWER = 0.5;

/**
 * A metal's bond, a rod of glass, against the stick it is drawn in place of: the share of its radius, and that of the
 * lesser of its atoms' opacities, its own where it faces the viewer (cylinders.wgsl's ROD_RADIUS and ROD_OPACITY).
 */
export const ROD_RADIUS = 0.6;
export const ROD_OPACITY = 0.45;

/** The share of a rod's length at each end in that atom's colour; between, a smoothstep from one to the other. */
export const ROD_END = 0.25;

/**
 * The power of a rod's rim, where an atom's is RIM_POWER, and how much its colour is darkened at the silhouette: over 1,
 * so the rise is at its sides, two fine dark lines that edge it on white too, its middle seen through.
 */
export const ROD_RIM_POWER = 1.2;
export const ROD_SHADE = 0.45;

/**
 * The opacity of a translucent atom fragment whose atom's opacity (the rule's; a rod's own) is `opacity`, the cosine of
 * its normal with the direction to the eye (n·v) being `facing`, as atom_glass.wgsl's rimOpacity: that where the surface
 * faces the viewer (|n·v| 1), rising toward 1 as it turns away, 1 at the silhouette (n·v 0):
 * opacity + (1 − opacity) × (1 − |n·v|)^power.
 */
export function rimOpacity(opacity: number, facing: number, power: number): number {
  const turned = Math.min(Math.max(1 - Math.abs(facing), 0), 1);
  return opacity + (1 - opacity) * turned ** power;
}

/**
 * The depth both translucent atom passes give a cap cut by the front plane (the projection maps the plane to depth 0):
 * one constant for every cap, where the projection of the cap's point rounds differently from pixel to pixel (by a few
 * 1e-7), which let the depth pass keep a different cap from pixel to pixel where caps overlap (dots on the cut face).
 * Above the opaque caps' depths (at most CUT_DEPTH, gpu/atom_batch.ts's cutDepth), so an opaque cap on the plane stays
 * in front of the translucent ones at every pixel; yet, the depth's slope at the plane being at least 1 / near per Å,
 * within a hundredth of an ångström of the plane while the near plane lies within a thousand Å of the eye, so nothing
 * else comes between.
 */
export const CAP_DEPTH = 1e-5;

/**
 * The depth both passes give a translucent atom fragment (atom_glass.wgsl's glassDepth): CAP_DEPTH on a cap, else
 * its own.
 */
export function glassDepth(capped: boolean, depth: number): number {
  return capped ? CAP_DEPTH : depth;
}

/** These as the shader declares them (prefixed to atom_glass.wgsl, with the weight's bounds). */
export const ATOM_GLASS_WGSL =
  `const RIM_POWER: f32 = ${RIM_POWER.toFixed(1)};\nconst CAP_DEPTH: f32 = ${CAP_DEPTH.toExponential()};\n` +
  `const ROD_RIM_POWER: f32 = ${ROD_RIM_POWER};\nconst ROD_SHADE: f32 = ${ROD_SHADE};\n`;

/** An atom (a fragment) is opaque at this opacity, translucent under it (gpu/translucent.ts's OPAQUE). */
const OPAQUE = 1;

/**
 * Among the atoms drawn (x, y, z, radius each; radius over 0), whether some are opaque and whether some are translucent
 * (their opacity under 1; none without opacities, or with opacities not one per atom). A bond joins two atoms drawn,
 * so its halves are of those.
 */
export function atomLayers(atoms: Float32Array, opacities: ArrayLike<number> | null):
  { opaque: boolean; translucent: boolean } {
  const n = atoms.length / 4;
  const fit = opacities && opacities.length === n ? opacities : null;
  let opaque = false, translucent = false;
  for (let i = 0; i < n && !(opaque && translucent); i++) {
    if (!(atoms[i * 4 + 3] > 0)) continue;
    if (fit && fit[i] < OPAQUE) translucent = true;
    else opaque = true;
  }
  return { opaque, translucent };
}

/**
 * The pairs of `bonds` (flat) drawn as rods of glass, flat: those of `glass` (a byte a pair, null for none) whose atoms
 * are both drawn (radius over 0) with sticks.
 */
export function rodsDrawn(bonds: Uint32Array, glass: Uint8Array | null, atoms: Float32Array,
  sticks: ArrayLike<number>): number[] {
  const rods: number[] = [], shown = (i: number) => atoms[i * 4 + 3] > 0 && sticks[i] > 0;
  for (let k = 0; glass && k < glass.length; k++) {
    if (glass[k] && shown(bonds[k * 2]) && shown(bonds[k * 2 + 1])) rods.push(bonds[k * 2], bonds[k * 2 + 1]);
  }
  return rods;
}

/**
 * Whether some atom drawn (radius over 0) is both selected (its byte in `mask` non-zero) and translucent (its opacity
 * under 1), or holds one of the `rods` drawn (rodsDrawn): the selection light then reads the coverage of the selected
 * translucent atoms and halves of rods (the `mark` pass). False without a mask, or with one not one per atom; without
 * opacities, or with them not one per atom, every atom is opaque.
 */
export function selectedGlass(atoms: Float32Array, opacities: ArrayLike<number> | null,
  mask: Uint8Array | null, rods: readonly number[] = []): boolean {
  const n = atoms.length / 4;
  if (!mask || mask.length !== n) return false;
  if (rods.some((i) => mask[i] !== 0)) return true;
  if (!opacities || opacities.length !== n) return false;
  for (let i = 0; i < n; i++) if (mask[i] !== 0 && atoms[i * 4 + 3] > 0 && opacities[i] < OPAQUE) return true;
  return false;
}

/** The selected translucent atoms' coverage, as the `mark` pass writes it (1 where one is drawn, else 0). */
export const MARK_FORMAT: GPUTextureFormat = "r8unorm";

/** The translucent pass's targets as its blended pipelines write them: accumulation added, revealage multiplied. */
export function glassTargets(): GPUColorTargetState[] {
  const add: GPUBlendComponent = { srcFactor: "one", dstFactor: "one" };
  const keep: GPUBlendComponent = { srcFactor: "zero", dstFactor: "one-minus-src" };
  return [{ format: "rgba16float", blend: { color: add, alpha: add } },
    { format: "r16float", blend: { color: keep, alpha: keep } }];
}

/** The shapes an atom batch draws, and the passes the translucent atoms take. */
export type AtomShape = "spheres" | "cylinders";
export type AtomPass = "solid" | "depth" | "glass" | "mark";

/**
 * A target's nearest translucent atom fragment: the depth pass's depth (its own) and ids (r32uint), and the group the
 * blended pass reads the ids through.
 */
export interface NearestTarget {
  depth: GPUTexture;
  ids: GPUTexture;
  group: GPUBindGroup;
}

export class AtomGlass {
  private readonly device: GPUDevice;
  private readonly frameLayout: GPUBindGroupLayout;
  /** Prefixed to the shaders: the weight's bounds (gpu/translucent.ts's WEIGHT_WGSL). */
  private readonly prefix: string;
  private atomsLayout?: GPUBindGroupLayout;
  private nearestLayout?: GPUBindGroupLayout;
  private readonly modules = new Map<AtomShape, GPUShaderModule>();
  private readonly pipelines = new Map<string, GPURenderPipeline>();

  /** `frameLayout` is the renderer's frame uniform's (group 0); `prefix` the weight's bounds' declarations. */
  constructor(device: GPUDevice, frameLayout: GPUBindGroupLayout, prefix: string) {
    this.device = device;
    this.frameLayout = frameLayout;
    this.prefix = prefix;
  }

  /**
   * Group 1 of every pipeline here: the batch's atoms, colours, bonds, stick radii and opacities (bindings 0 to 4),
   * made the first time it is asked for.
   */
  get layout(): GPUBindGroupLayout {
    return this.atomsLayout ??= this.device.createBindGroupLayout({ entries: [0, 1, 2, 3, 4].map((binding) =>
      ({ binding, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" as const } })) });
  }

  /** Group 2 of the blended pass: the nearest translucent atom fragment's id per pixel. */
  private get nearestGroupLayout(): GPUBindGroupLayout {
    return this.nearestLayout ??= this.device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "uint" } }] });
  }

  /**
   * The pipeline drawing `shape` in `pass`: `solid` the opaque atoms and halves into the G-buffer (as the renderer's
   * own pipelines), `depth` the translucent ones' depth and ids, `glass` the translucent ones blended into the
   * accumulation and the revealage, depth-tested against the opaque depth without writing it, `mark` the selected
   * translucent ones' coverage (MARK_FORMAT, `vsMark` and `fsMark`), depth-tested likewise, for the selection light.
   */
  pipeline(shape: AtomShape, pass: AtomPass): GPURenderPipeline {
    const key = `${shape} ${pass}`;
    let p = this.pipelines.get(key);
    if (p) return p;
    const d = this.device;
    let module = this.modules.get(shape);
    if (!module) {
      const code = shape === "spheres" ? spheresWgsl : cylindersWgsl;
      module = d.createShaderModule({
        code: commonWgsl + this.prefix + ATOM_GLASS_WGSL + glassWgsl + code + atomGlassWgsl });
      this.modules.set(shape, module);
    }
    const groups = pass === "glass" ? [this.frameLayout, this.layout, this.nearestGroupLayout]
      : [this.frameLayout, this.layout];
    const layout = d.createPipelineLayout({ bindGroupLayouts: groups });
    const primitive: GPUPrimitiveState = { topology: "triangle-list", cullMode: "none" };
    if (pass === "solid") {
      p = d.createRenderPipeline({ layout, primitive, vertex: { module, entryPoint: "vsSolid" },
        fragment: { module, entryPoint: "fs", targets: [{ format: "rgba8unorm" }, { format: "rgba16float" }] },
        depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" } });
    } else if (pass === "depth") {
      p = d.createRenderPipeline({ layout, primitive, vertex: { module, entryPoint: "vsGlass" },
        fragment: { module, entryPoint: "fsDepth", targets: [{ format: "r32uint" }] },
        depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" } });
    } else if (pass === "mark") {
      p = d.createRenderPipeline({ layout, primitive, vertex: { module, entryPoint: "vsMark" },
        fragment: { module, entryPoint: "fsMark", targets: [{ format: MARK_FORMAT }] },
        depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "less" } });
    } else {
      p = d.createRenderPipeline({ layout, primitive, vertex: { module, entryPoint: "vsGlass" },
        fragment: { module, entryPoint: "fsGlass", targets: glassTargets() },
        depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "less" } });
    }
    this.pipelines.set(key, p);
    return p;
  }

  /** The depth pass's targets this size (a depth and the ids), and the blended pass's group reading the ids. */
  nearest(width: number, height: number): NearestTarget {
    const depth = this.device.createTexture({ size: [width, height], format: "depth32float",
      usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const ids = this.device.createTexture({ size: [width, height], format: "r32uint",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const group = this.device.createBindGroup({ layout: this.nearestGroupLayout,
      entries: [{ binding: 0, resource: ids.createView() }] });
    return { depth, ids, group };
  }
}
