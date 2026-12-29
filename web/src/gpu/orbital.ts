// Orbitals computed on the GPU: psi on a grid from the basis set, then isosurfaces.
import type { BondRuns } from "../core/bond_edits.ts";
import type { Electrons } from "../core/levels.ts";
import orbitalWgsl from "./shaders/orbital.wgsl";

/** A calculation's scene as the core sends it, without orbitals: its geometries alone. */
export interface GeometryData {
  title: string;
  /** The atoms at the geometry the scene opens at: the orbitals' own, or of geometries alone the one `steps.opens` says. */
  atoms: { positions: number[]; elements: number[]; bonds: number[] };
  /** The geometries, frames of the scene, when there are several: the energy (hartree) of each, null for one without, and,
   * when they are not the same all along, the pairs drawn. The orbitals, if any, are the last's; without them the scene
   * opens at the geometry `opens`, from 0, the first when not given. */
  steps?: { energies: (number | null)[]; bonds?: BondRuns; opens?: number };
}

/** One with orbitals. */
export interface OrbitalData extends GeometryData {
  grid: { origin: [number, number, number]; spacing: number; shape: [number, number, number] };
  orbitals: { label: string; index: number; energy: number; occupation: number; terms: number[] }[];
  /** The electrons of all the file's orbitals, not only those above. */
  electrons: Electrons;
  reference?: { orbital: number; indices: number[]; values: number[] };
}

export interface Surface {
  vertices: GPUBuffer;
  indices: GPUBuffer;
  drawArgs: GPUBuffer;
  /** vertices, indices, then the lowest and highest cell the surface crosses (8 u32). */
  counters: GPUBuffer;
}

const COUNTERS_BYTES = 32;
const NO_CELL = 0xffffffff;

const MAX_VERTICES = 1_500_000;
const MAX_INDICES = 9_000_000;

export class OrbitalBuilder {
  private device: GPUDevice;
  private layout: GPUBindGroupLayout;
  private pipelines: Record<"evaluate" | "cellVertices" | "faces" | "finish", GPUComputePipeline>;
  readonly shape: [number, number, number];
  private origin: [number, number, number];
  private spacing: number;
  readonly field: GPUBuffer;
  private cellVertex: GPUBuffer;
  private dummies: GPUBuffer[];

  constructor(device: GPUDevice, grid: OrbitalData["grid"]) {
    this.device = device;
    this.shape = grid.shape;
    this.origin = grid.origin;
    this.spacing = grid.spacing;
    const C = GPUShaderStage.COMPUTE;
    const rw = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: C, buffer: { type: "storage" } });
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, buffer: { type: "uniform" } },
      { binding: 1, visibility: C, buffer: { type: "read-only-storage" } },
      rw(2), rw(3), rw(4), rw(5), rw(6), rw(7)] });
    const module = device.createShaderModule({ code: orbitalWgsl });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    const make = (entryPoint: string) => device.createComputePipeline({ layout, compute: { module, entryPoint } });
    this.pipelines = { evaluate: make("evaluate"), cellVertices: make("cellVertices"), faces: make("faces"), finish: make("finish") };
    const [nx, ny, nz] = grid.shape;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    this.field = device.createBuffer({ size: nx * ny * nz * 4, usage: storage });
    this.cellVertex = device.createBuffer({ size: Math.max((nx - 1) * (ny - 1) * (nz - 1) * 4, 16), usage: storage });
    // Unused outputs while evaluating: one buffer each, so no writable binding aliases another.
    this.dummies = [0, 1, 2].map(() => device.createBuffer({ size: 32, usage: storage }));
  }

  private uniforms(termCount: number, iso: number, sign: number): GPUBuffer {
    const buffer = this.device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const data = new ArrayBuffer(64);
    new Float32Array(data, 0, 8).set([...this.origin, 0, this.spacing, 0, 0, 0]);
    new Uint32Array(data, 32, 4).set([...this.shape, termCount]);
    new Float32Array(data, 48, 4).set([iso, sign, 0, 0]);
    this.device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }

  private group(uniforms: GPUBuffer, terms: GPUBuffer, out: Surface | null, counters: GPUBuffer): GPUBindGroup {
    const b = (binding: number, buffer: GPUBuffer) => ({ binding, resource: { buffer } });
    return this.device.createBindGroup({ layout: this.layout, entries: [
      b(0, uniforms), b(1, terms), b(2, this.field), b(3, this.cellVertex), b(4, out?.vertices ?? this.dummies[0]),
      b(5, out?.indices ?? this.dummies[1]), b(6, counters), b(7, out?.drawArgs ?? this.dummies[2])] });
  }

  private dispatch(pass: GPUComputePassEncoder, cells: boolean): void {
    const [nx, ny, nz] = this.shape.map((n) => (cells ? n - 1 : n));
    pass.dispatchWorkgroups(Math.ceil(nx / 4), Math.ceil(ny / 4), Math.ceil(nz / 4));
  }

  /** psi of one orbital on the grid; terms are 8 floats each (see vitrall/orbitals.py). */
  evaluate(terms: number[]): void {
    const d = this.device;
    const count = terms.length / 8;
    const termBuffer = d.createBuffer({ size: Math.max(terms.length * 4, 32), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(termBuffer, 0, new Float32Array(terms));
    const uniforms = this.uniforms(count, 0, 1);
    const counters = d.createBuffer({ size: COUNTERS_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const encoder = d.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipelines.evaluate);
    pass.setBindGroup(0, this.group(uniforms, termBuffer, null, counters));
    this.dispatch(pass, false);
    pass.end();
    d.queue.submit([encoder.finish()]);
    // Freed once the submitted work is done.
    termBuffer.destroy();
    counters.destroy();
    uniforms.destroy();
  }

  /** The surface psi = sign * iso, built from the last evaluated field. */
  surface(iso: number, sign: 1 | -1): Surface {
    const d = this.device;
    const out: Surface = {
      vertices: d.createBuffer({ size: MAX_VERTICES * 32, usage: GPUBufferUsage.STORAGE }),
      indices: d.createBuffer({ size: MAX_INDICES * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX }),
      drawArgs: d.createBuffer({ size: 20, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC }),
      counters: d.createBuffer({ size: COUNTERS_BYTES, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }),
    };
    d.queue.writeBuffer(out.counters, 0, new Uint32Array([0, 0, NO_CELL, NO_CELL, NO_CELL, 0, 0, 0]));
    const terms = d.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE });
    const uniforms = this.uniforms(0, iso, sign);
    const group = this.group(uniforms, terms, out, out.counters);
    const encoder = d.createCommandEncoder();
    for (const [name, cells] of [["cellVertices", true], ["faces", false]] as const) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.pipelines[name]);
      pass.setBindGroup(0, group);
      this.dispatch(pass, cells);
      pass.end();
    }
    const finish = encoder.beginComputePass();
    finish.setPipeline(this.pipelines.finish);
    finish.setBindGroup(0, group);
    finish.dispatchWorkgroups(1);
    finish.end();
    d.queue.submit([encoder.finish()]);
    terms.destroy();
    uniforms.destroy();
    return out;
  }

  /** Destroy the buffers of a built surface that is not to be drawn. */
  discard(surface: Surface): void {
    for (const buffer of [surface.vertices, surface.indices, surface.drawArgs, surface.counters]) buffer.destroy();
  }

  /** The box (Å) around a built surface, or null when the surface is empty. */
  async bounds(surface: Surface): Promise<[[number, number, number], [number, number, number]] | null> {
    const c = new Uint32Array(await this.read(surface.counters, COUNTERS_BYTES));
    if (c[0] === 0 || c[2] === NO_CELL) return null;
    const at = (cell: number, k: number) => this.origin[k] + cell * this.spacing;
    return [[at(c[2], 0), at(c[3], 1), at(c[4], 2)], [at(c[5] + 1, 0), at(c[6] + 1, 1), at(c[7] + 1, 2)]];
  }

  /** Copy GPU buffers back, for checks against the CPU reference. */
  async read(buffer: GPUBuffer, bytes: number): Promise<ArrayBuffer> {
    const d = this.device;
    const staging = d.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = d.createCommandEncoder();
    encoder.copyBufferToBuffer(buffer, 0, staging, 0, bytes);
    d.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const copy = staging.getMappedRange().slice(0);
    staging.unmap();
    staging.destroy();
    return copy;
  }
}
