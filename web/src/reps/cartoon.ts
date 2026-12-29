// The cartoon on the GPU: core/cartoon.ts's mesh in storage buffers (per vertex its position, normal and colour) and an
// index buffer, drawn indexed into the G-buffer as atoms are: each vertex's colour carries the selection in its alpha,
// a selected atom's (255) when its residue has any atom selected, else an unselected atom's (64).
import { type CartoonMesh, SELECTED_ALPHA, UNSELECTED_ALPHA } from "../core/cartoon.ts";
import type { Rep } from "./rep.ts";

/** The alpha of an unselected cartoon pixel's colour in the G-buffer: an unselected atom's code. */
export const CARTOON_ALPHA = UNSELECTED_ALPHA;

export class CartoonRep implements Rep {
  readonly kind = "cartoon";
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPURenderPipeline;
  private positions?: GPUBuffer;
  private normals?: GPUBuffer;
  private colors?: GPUBuffer;
  private indices?: GPUBuffer;
  private group?: GPUBindGroup;
  /** How many vertices and indices the buffers hold room for. */
  private vertexRoom = 0;
  private indexRoom = 0;
  /** How many indices the mesh uploaded last has. */
  private indexCount = 0;
  /** The colours of the mesh uploaded last (its alphas ignored): select() rewrites them with new alphas. */
  private colorData: Uint32Array | null = null;
  /** Whether some vertex uploaded is selected, and whether some is not. */
  private anyOn = false;
  private anyOff = false;

  /** `layout` and `pipeline` are the renderer's for the cartoon. */
  constructor(device: GPUDevice, layout: GPUBindGroupLayout, pipeline: GPURenderPipeline) {
    this.device = device;
    this.layout = layout;
    this.pipeline = pipeline;
  }

  /** Whether the mesh uploaded last draws nothing (no triangle), or none is uploaded. */
  get empty(): boolean {
    return this.indexCount === 0;
  }

  /** Whether some vertex of the mesh drawn is selected (alpha 255). */
  get selected(): boolean {
    return this.indexCount > 0 && this.anyOn;
  }

  /** Whether some vertex of the mesh drawn is not selected (alpha 64). */
  get unselected(): boolean {
    return this.indexCount > 0 && this.anyOff;
  }

  /**
   * Upload a mesh, reusing the buffers when it fits in them, its colours with these alphas (one per vertex; all
   * unselected when not given).
   */
  upload(mesh: CartoonMesh, alphas?: Uint8Array): void {
    const d = this.device, vertices = mesh.colors.length, count = mesh.indices.length;
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    if (!this.positions || !this.normals || !this.colors || vertices > this.vertexRoom) {
      for (const b of [this.positions, this.normals, this.colors]) b?.destroy();
      const room = Math.max(vertices, 1);
      this.positions = d.createBuffer({ size: room * 16, usage: storage });
      this.normals = d.createBuffer({ size: room * 16, usage: storage });
      this.colors = d.createBuffer({ size: Math.max(room * 4, 16), usage: storage });
      this.vertexRoom = room;
      this.group = d.createBindGroup({ layout: this.layout, entries: [
        { binding: 0, resource: { buffer: this.positions } }, { binding: 1, resource: { buffer: this.normals } },
        { binding: 2, resource: { buffer: this.colors } }] });
    }
    if (!this.indices || count > this.indexRoom) {
      this.indices?.destroy();
      const room = Math.max(count, 4);
      this.indices = d.createBuffer({ size: room * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.indexRoom = room;
    }
    this.colorData = mesh.colors;
    if (vertices > 0) {
      const positions = new Float32Array(vertices * 4), normals = new Float32Array(vertices * 4);
      for (let v = 0; v < vertices; v++) {
        for (let c = 0; c < 3; c++) {
          positions[v * 4 + c] = mesh.positions[v * 3 + c];
          normals[v * 4 + c] = mesh.normals[v * 3 + c];
        }
      }
      d.queue.writeBuffer(this.positions, 0, positions);
      d.queue.writeBuffer(this.normals, 0, normals);
    }
    this.writeColors(alphas);
    if (count > 0) d.queue.writeBuffer(this.indices, 0, mesh.indices);
    this.indexCount = count;
  }

  /** Give the vertices of the mesh uploaded these alphas (one per vertex): only the colour buffer is written again. */
  select(alphas: Uint8Array): void {
    this.writeColors(alphas);
  }

  /** Write the colours of the mesh uploaded with these alphas (all unselected without them). */
  private writeColors(alphas?: Uint8Array): void {
    const colors = this.colorData, vertices = colors ? colors.length : 0;
    this.anyOn = this.anyOff = false;
    if (!colors || !this.colors || vertices === 0) return;
    const fit = alphas !== undefined && alphas.length === vertices ? alphas : null;
    const out = new Uint32Array(vertices);
    for (let v = 0; v < vertices; v++) {
      const alpha = fit ? fit[v] : CARTOON_ALPHA;
      if (alpha === SELECTED_ALPHA) this.anyOn = true;
      else this.anyOff = true;
      out[v] = ((colors[v] & 0x00ffffff) | (alpha << 24)) >>> 0;
    }
    this.device.queue.writeBuffer(this.colors, 0, out);
  }

  draw(pass: GPURenderPassEncoder): void {
    if (!this.group || !this.indices || this.indexCount === 0) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.group);
    pass.setIndexBuffer(this.indices, "uint32");
    pass.drawIndexed(this.indexCount);
  }

  /** Destroy the four buffers; nothing is drawn until a mesh is uploaded again. */
  dispose(): void {
    for (const b of [this.positions, this.normals, this.colors, this.indices]) b?.destroy();
    this.positions = this.normals = this.colors = this.indices = undefined;
    this.group = undefined;
    this.vertexRoom = this.indexRoom = this.indexCount = 0;
    this.colorData = null;
    this.anyOn = this.anyOff = false;
  }
}
