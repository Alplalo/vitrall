// One set of atom buffers on the GPU: positions and radii, colours, bonds and stick radii, drawn as
// exact spheres and, when any atom has sticks, cylinders. While some atom drawn is translucent (its opacity under 1),
// an opacity buffer joins them: the G-buffer pass draws the opaque atoms and halves of bonds only, and the translucent
// pass the others (gpu/atom_glass.ts), with the metals' bonds, rods of glass whatever their atoms are; while there is
// neither, the batch draws as it always did.
import { type AtomGlass, atomLayers, type AtomPass, rodsDrawn, selectedGlass } from "./atom_glass.ts";
import { bondEntries } from "./partial_bonds.ts";

export interface AtomLayouts {
  atoms: GPUBindGroupLayout;
  bonds: GPUBindGroupLayout;
}

export interface AtomPipelines {
  spheres: GPURenderPipeline;
  cylinders: GPURenderPipeline;
}

/**
 * The alpha byte of an unselected atom's colour while some atom is selected (64/255, below the selection's 0.5): the
 * composite dims only pixels of this alpha, never a mesh's (0) or a selected atom's (255).
 */
const UNSELECTED = 0x40000000;

/**
 * The depth range of the opaque atoms' faces cut by the front plane (common.wgsl's CUT_DEPTH, declared there
 * with this value): each cap's depth is cutDepth of its point's power distance, within (0, CUT_DEPTH]. The projection
 * maps the plane to depth 0, so a cap lies in front of everything beyond the plane but what lies within
 * CUT_DEPTH × near Å of it; and under the translucent caps' CAP_DEPTH (gpu/atom_glass.ts), so it stays in front of them.
 */
export const CUT_DEPTH = 1e-6;

/**
 * A cut face's shade (common.wgsl's SECTION_SHADE): the share of the light a face toward the viewer takes, unoccluded
 * and without specular, it is drawn in, in its atom's colour: a little darker than the sphere's lit front, a section.
 */
export const SECTION_SHADE = 0.8;

/**
 * An opaque cap's depth from its point's power distance (common.wgsl's cutDepth): the squared distance from the point
 * on the plane to the atom's centre (a bond's cap: to its axis) less the radius squared, under 0 inside. It rises with
 * the power, from 0 deep inside to CUT_DEPTH on the rim (a power over 0, the rim's rounding, counts as 0), so the depth
 * test keeps, at every pixel, the cap whose atom or bond the point lies deepest in: two spheres' faces meet along their
 * circles' radical line, a straight one through both circles' crossings, the same at every pixel.
 */
export function cutDepth(power: number): number {
  return CUT_DEPTH / (1 - Math.min(power, 0));
}

/**
 * The cut face's mark (common.wgsl's CUT_BIT): bit 3 of the G-buffer colour's alpha byte, which every byte a pass
 * writes there (0, 16, 64, 255) has equal to bit 7, the selection's; the opaque atoms' pass flips it on a cap alone.
 */
export const CUT_BIT = 8;

/** A packed colour (RGBA8) with the cut face's mark (common.wgsl's cutMark): its alpha byte's bit 3 flipped. */
export function cutMark(color: number): number {
  return (color ^ (CUT_BIT << 24)) >>> 0;
}

/**
 * Whether a G-buffer colour's alpha byte marks a cut face (common.wgsl's isCut): only while the front plane cuts, its
 * bit 3 unlike its bit 7.
 */
export function isCutMark(alpha: number, cutting: boolean): boolean {
  return cutting && ((alpha ^ (alpha >> 4)) & CUT_BIT) !== 0;
}

export class AtomBatch {
  private readonly device: GPUDevice;
  private readonly layouts: AtomLayouts;
  private readonly pipelines: AtomPipelines;
  private atoms?: GPUBuffer;
  /** What `atoms` holds (x, y, z, radius per atom), so positions can be replaced alone. */
  private atomData?: Float32Array;
  private colors?: GPUBuffer;
  /** The colours and stick radii last passed (set, update). */
  private colorData?: Uint32Array;
  private stickData?: Float32Array;
  private bonds?: GPUBuffer;
  private sticks?: GPUBuffer;
  private atomGroup?: GPUBindGroup;
  private bondGroup?: GPUBindGroup;
  private atomCount = 0;
  private bondCount = 0;
  /** Whether any atom has sticks: the bonds pass is skipped when none has. */
  private anySticks = false;
  /** The selection (one byte per atom, non-zero selected) whose bits the colours carry, or null. */
  private selection: Uint8Array | null = null;
  /** Whether the colours uploaded carry any selected atom. */
  private anySelected = false;
  /**
   * Whether the atoms drawn (radius over 0) are split by the selection, some selected and some not, with the colours
   * uploaded: the selection light dims the unselected ones only then.
   */
  private split = false;
  /** The translucent atoms' pipelines, if given: without, every atom is drawn opaque. */
  private readonly glass: AtomGlass | null;
  /** While something drawn is translucent: the opacities' buffer, and the group the translucent atoms' pipelines read. */
  private opacities?: GPUBuffer;
  private glassGroup?: GPUBindGroup;
  /** Whether some atom drawn (radius over 0) is opaque, and whether some is translucent. */
  private layers = { opaque: false, translucent: false };
  /** The whole bonds last set, which of them are rods of glass (a byte each, or null), and those drawn (rodsDrawn). */
  private whole: Uint32Array = new Uint32Array(0);
  private rodMask: Uint8Array | null = null;
  private rods: readonly number[] = [];
  /** The opacities uploaded while something drawn is translucent (else null), and whether some of it is selected. */
  private opacityData: Float32Array | null = null;
  private glassSelected = false;

  constructor(device: GPUDevice, layouts: AtomLayouts, pipelines: AtomPipelines, glass: AtomGlass | null = null) {
    this.device = device;
    this.layouts = layouts;
    this.pipelines = pipelines;
    this.glass = glass;
  }

  /** Whether some atom drawn is translucent, or some bond a rod: the translucent pass draws them (drawGlass), the
   * G-buffer pass the others. */
  get translucent(): boolean {
    return this.layers.translucent || this.rods.length > 0;
  }

  /**
   * Whether some atom drawn is both translucent, or an end of a rod, and selected (atom_glass.ts's selectedGlass): the
   * selection light then reads their coverage (drawGlass `mark`) beside the colours' selection bits.
   */
  get selectedGlass(): boolean {
    return this.glassSelected;
  }

  /** Whether any atom uploaded is selected: the selection light is drawn only then. */
  get selected(): boolean {
    return this.anySelected;
  }

  /**
   * Whether the selection is a strict subset of the atoms drawn (radius over 0): some drawn atom selected and some
   * not. A selection of hidden atoms only splits nothing, so nothing is dimmed; its bits are kept all the same, and
   * mark the atoms again once they are shown.
   */
  get unselected(): boolean {
    return this.split;
  }

  /**
   * Mark the atoms of the mask (one byte per atom, non-zero selected; null for none) as selected: only the colours'
   * alpha changes (255 selected; UNSELECTED for the others while some are selected, so the composite tells them from
   * meshes, whose alpha is 0; 0 with none selected), in a copy of the colours last passed, which are kept as they
   * were. A mask whose length is not the number of atoms selects none; it is kept, and applies to atoms set or
   * updated later.
   */
  select(mask: Uint8Array | null): void {
    this.selection = mask;
    this.writeColors();
    this.markGlass();
  }

  /** Whether some translucent atom drawn, or an end of a rod, is selected, with the atoms, opacities and selection now. */
  private markGlass(): void {
    const atoms = this.atomData;
    this.glassSelected = atoms !== undefined && selectedGlass(atoms, this.opacityData, this.selection, this.rods);
  }

  /** Upload the colours last passed with the selection's bits in their alpha byte. */
  private writeColors(): void {
    const colors = this.colorData;
    if (!this.colors || !colors) {
      this.anySelected = this.split = false;
      return;
    }
    const mask = this.selection && this.selection.length === colors.length ? this.selection : null;
    const radii = this.atomData;
    let any = false, drawnOn = false, drawnOff = false;
    for (let i = 0; i < colors.length; i++) {
      const on = mask !== null && mask[i] !== 0;
      any ||= on;
      if (radii !== undefined && radii[i * 4 + 3] > 0) {
        if (on) drawnOn = true;
        else drawnOff = true;
      }
    }
    const off = any ? UNSELECTED : 0;
    const marked = new Uint32Array(colors.length);
    for (let i = 0; i < colors.length; i++) {
      const on = mask !== null && mask[i] !== 0;
      marked[i] = ((colors[i] & 0x00ffffff) | (on ? 0xff000000 : off)) >>> 0;
    }
    this.anySelected = any;
    this.split = drawnOn && drawnOff;
    this.device.queue.writeBuffer(this.colors, 0, marked);
  }

  /**
   * Upload atoms (x, y, z, radius), colours, stick radii and opacities (null: all opaque), one per atom; bonds as index
   * pairs, and the partial ones, drawn dashed (gpu/partial_bonds.ts), as others; `asked`, those of both put by hand,
   * drawn however long; `glass`, a byte for each of `bonds`, those drawn as rods of glass.
   */
  set(atoms: Float32Array, colors: Uint32Array, whole: Uint32Array, sticks: Float32Array,
    opacities: Float32Array | null = null, partial: Uint32Array | null = null, asked: Uint32Array | null = null,
    glass: Uint8Array | null = null): void {
    const d = this.device;
    const bonds = bondEntries(whole, partial, asked, glass);
    this.whole = whole;
    this.rodMask = glass;
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    for (const b of [this.atoms, this.colors, this.bonds, this.sticks]) b?.destroy();
    this.atomCount = colors.length;
    this.bondCount = bonds.length / 2;
    this.atoms = d.createBuffer({ size: Math.max(atoms.byteLength, 16), usage });
    this.colors = d.createBuffer({ size: Math.max(colors.byteLength, 16), usage });
    this.bonds = d.createBuffer({ size: Math.max(bonds.byteLength, 16), usage });
    this.sticks = d.createBuffer({ size: Math.max(sticks.byteLength, 16), usage });
    d.queue.writeBuffer(this.atoms, 0, atoms);
    this.atomData = atoms;
    this.colorData = colors;
    this.writeColors();
    if (bonds.byteLength) d.queue.writeBuffer(this.bonds, 0, bonds);
    this.writeSticks(sticks);
    this.atomGroup = d.createBindGroup({ layout: this.layouts.atoms, entries: [
      { binding: 0, resource: { buffer: this.atoms } }, { binding: 1, resource: { buffer: this.colors } }] });
    this.bondGroup = d.createBindGroup({ layout: this.layouts.bonds, entries: [
      { binding: 0, resource: { buffer: this.atoms } }, { binding: 1, resource: { buffer: this.colors } },
      { binding: 2, resource: { buffer: this.bonds } }, { binding: 3, resource: { buffer: this.sticks } }] });
    this.writeOpacities(opacities);
  }

  /** Change radii, colours, stick radii and opacities (null: all opaque) of the atoms already uploaded (a new style). */
  update(atoms: Float32Array, colors: Uint32Array, sticks: Float32Array, opacities: Float32Array | null = null): void {
    if (!this.atoms || !this.colors || !this.sticks) throw new Error("no atoms uploaded");
    this.device.queue.writeBuffer(this.atoms, 0, atoms);
    this.atomData = atoms;
    this.colorData = colors;
    this.writeColors();
    this.writeSticks(sticks);
    this.writeOpacities(opacities);
  }

  /**
   * Keep the opacities and tell the layers drawn (atomLayers) and the rods (rodsDrawn). While some atom drawn is
   * translucent or some rod drawn, upload them, all 1 when only rods are (into a buffer reused while it fits), and make
   * the group the translucent atoms' pipelines read; otherwise release both.
   */
  private writeOpacities(given: Float32Array | null): void {
    const atoms = this.atomData, sticks = this.stickData, glass = this.glass;
    this.layers = atoms && glass ? atomLayers(atoms, given) : { opaque: true, translucent: false };
    this.rods = atoms && sticks && glass ? rodsDrawn(this.whole, this.rodMask, atoms, sticks) : [];
    if (!this.translucent || !glass || !this.atoms || !this.colors || !this.bonds || !this.sticks) {
      this.opacities?.destroy();
      this.opacities = this.glassGroup = undefined;
      this.opacityData = null;
      this.markGlass();
      return;
    }
    const opacities = this.layers.translucent && given ? given : new Float32Array(this.atomCount).fill(1);
    this.opacityData = opacities;
    this.markGlass();
    if (!this.opacities || this.opacities.size < opacities.byteLength) {
      this.opacities?.destroy();
      this.opacities = this.device.createBuffer({ size: Math.max(opacities.byteLength, 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(this.opacities, 0, opacities);
    this.glassGroup = this.device.createBindGroup({ layout: glass.layout, entries: [this.atoms, this.colors, this.bonds,
      this.sticks, this.opacities].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  }

  private writeSticks(sticks: Float32Array): void {
    if (!this.sticks) throw new Error("no atoms uploaded");
    if (sticks.byteLength) this.device.queue.writeBuffer(this.sticks, 0, sticks);
    this.stickData = sticks;
    this.anySticks = sticks.some((s) => s > 0);
  }

  /** The atoms (x, y, z, radius: positions as setPositions last moved them), colours and sticks last passed, if any. */
  uploaded(): { atoms: Float32Array; colors: Uint32Array; sticks: Float32Array } | null {
    const atoms = this.atomData, colors = this.colorData, sticks = this.stickData;
    return atoms && colors && sticks ? { atoms, colors, sticks } : null;
  }

  /** Move the atoms already uploaded (a trajectory frame: x, y, z per atom); radii, colours and bonds stay. */
  setPositions(positions: Float32Array): void {
    const data = this.atomData;
    if (!this.atoms || !data) throw new Error("no atoms uploaded");
    const n = this.atomCount;
    if (positions.length !== n * 3) throw new Error(`${positions.length / 3} positions for ${n} atoms`);
    for (let i = 0; i < n; i++) {
      data[i * 4] = positions[i * 3];
      data[i * 4 + 1] = positions[i * 3 + 1];
      data[i * 4 + 2] = positions[i * 3 + 2];
    }
    this.device.queue.writeBuffer(this.atoms, 0, data);
  }

  /**
   * Draw the spheres, then the cylinders if any atom has sticks, in a pass whose group 0 is the frame's. While some
   * atom drawn is translucent, or some bond a rod, the opaque atoms and halves of bonds only (none when no atom drawn is
   * opaque).
   */
  draw(pass: GPURenderPassEncoder): void {
    if (this.translucent) {
      if (this.layers.opaque) this.drawWith(pass, "solid");
      return;
    }
    if (this.atomGroup && this.atomCount) {
      pass.setPipeline(this.pipelines.spheres);
      pass.setBindGroup(1, this.atomGroup);
      pass.draw(6, this.atomCount);
    }
    if (this.bondGroup && this.bondCount && this.anySticks) {
      pass.setPipeline(this.pipelines.cylinders);
      pass.setBindGroup(1, this.bondGroup);
      pass.draw(6, this.bondCount);
    }
  }

  /**
   * In the translucent pass (gpu/translucent.ts; group 0 the frame's, and for `glass` group 2 the nearest fragments'
   * ids): the translucent atoms and halves of bonds and the rods, their depth and ids (`depth`) or blended (`glass`).
   * Nothing while there are none.
   */
  drawGlass(pass: GPURenderPassEncoder, kind: Exclude<AtomPass, "solid">): void {
    if (this.translucent) this.drawWith(pass, kind);
  }

  /** The spheres, if any is of that kind, then the cylinders if any atom has sticks, with the translucent atoms'
   * pipelines for `kind`. */
  private drawWith(pass: GPURenderPassEncoder, kind: AtomPass): void {
    const glass = this.glass, group = this.glassGroup;
    if (!glass || !group) return;
    if (this.atomCount && (kind === "solid" || this.layers.translucent)) {
      pass.setPipeline(glass.pipeline("spheres", kind));
      pass.setBindGroup(1, group);
      pass.draw(6, this.atomCount);
    }
    if (this.bondCount && this.anySticks) {
      pass.setPipeline(glass.pipeline("cylinders", kind));
      pass.setBindGroup(1, group);
      pass.draw(6, this.bondCount);
    }
  }

  /** Destroy the buffers; the batch draws nothing until set again. */
  destroy(): void {
    for (const b of [this.atoms, this.colors, this.bonds, this.sticks, this.opacities]) b?.destroy();
    this.atoms = this.colors = this.bonds = this.sticks = this.opacities = undefined;
    this.atomData = this.colorData = undefined;
    this.stickData = undefined;
    this.atomGroup = this.bondGroup = this.glassGroup = undefined;
    this.atomCount = this.bondCount = 0;
    this.anySticks = this.anySelected = this.split = this.glassSelected = false;
    this.layers = { opaque: false, translucent: false };
    this.whole = new Uint32Array(0);
    this.rodMask = this.opacityData = null;
    this.rods = [];
  }
}
