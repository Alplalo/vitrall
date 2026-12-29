// A mesh drawn in one colour (an orbital lobe), from buffers a compute pass filled: solid in the G-buffer, or, under
// opacity 1, by the translucent pass (gpu/lobe_glass.ts).
import type { Rep } from "./rep.ts";

export interface Mesh {
  vertices: GPUBuffer; // per vertex: position, normal (vec4f each)
  indices: GPUBuffer;
  drawArgs: GPUBuffer; // drawIndexedIndirect arguments
  material: GPUBuffer; // sRGB colour, opacity
  group: GPUBindGroup;
}

export class MeshRep implements Rep {
  readonly kind = "mesh";
  readonly mesh: Mesh;
  private readonly device: GPUDevice;
  private readonly pipeline: GPURenderPipeline;
  private opacity = 1;

  /** A mesh drawn in an sRGB colour (0 to 1) at an opacity; `layout` and `pipeline` are the renderer's for meshes. */
  constructor(device: GPUDevice, layout: GPUBindGroupLayout, pipeline: GPURenderPipeline, vertices: GPUBuffer,
              indices: GPUBuffer, drawArgs: GPUBuffer, color: readonly [number, number, number], opacity: number) {
    this.device = device;
    this.pipeline = pipeline;
    const material = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const group = device.createBindGroup({ layout, entries: [
      { binding: 0, resource: { buffer: vertices } }, { binding: 1, resource: { buffer: material } }] });
    this.mesh = { vertices, indices, drawArgs, material, group };
    this.paint(color, opacity);
  }

  /** Draw it from now on in this sRGB colour (0 to 1) at this opacity (1 solid): only its material is written. */
  paint(color: readonly [number, number, number], opacity: number): void {
    this.opacity = opacity;
    this.device.queue.writeBuffer(this.mesh.material, 0, new Float32Array([...color, opacity]));
  }

  /** Whether the translucent pass draws it, and the G-buffer pass does not. */
  get translucent(): boolean {
    return this.opacity < 1;
  }

  /** In the G-buffer pass: nothing while it is translucent. */
  draw(pass: GPURenderPassEncoder): void {
    if (!this.translucent) this.drawWith(pass, this.pipeline);
  }

  /** Draw its triangles with a pipeline whose group 1 has the renderer's layout for meshes. */
  drawWith(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline): void {
    pass.setPipeline(pipeline);
    pass.setBindGroup(1, this.mesh.group);
    pass.setIndexBuffer(this.mesh.indices, "uint32");
    pass.drawIndexedIndirect(this.mesh.drawArgs, 0);
  }

  /** Destroy the vertices, indices, draw arguments and material. */
  dispose(): void {
    this.mesh.vertices.destroy();
    this.mesh.indices.destroy();
    this.mesh.drawArgs.destroy();
    this.mesh.material.destroy();
  }
}
