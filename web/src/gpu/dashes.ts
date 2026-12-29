// The engine's interactions on the GPU, moved out of the renderer (gpu/renderer.ts), which installs and draws them.
import { BOX, colourBytes, INTERACTION_COLOURS, type InteractionSegment } from "../core/interaction_lines.ts";
import type { Rep } from "../reps/rep.ts";

/** The bytes of one segment in the dashes' storage buffer: a (x, y, z), its colour, b (x, y, z), its balls (0: dashes). */
const DASH_BYTES = 32;

/** From one ball of a row to the next, or so, in Å. */
const DOT_GAP = 0.24;
/** The same in the row of an interaction that is only possible. */
const POSSIBLE_GAP = 0.52;

/** The balls a segment is drawn with, one at each end and the others evenly between; 0 for the periodic box's, dashed. */
export function dotsOf({ type, a, b, possible }: InteractionSegment): number {
  const gap = possible ? POSSIBLE_GAP : DOT_GAP;
  return type === BOX ? 0 : Math.max(Math.round(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / gap), 1) + 1;
}

/**
 * The engine's interactions (core/interaction_lines.ts's segments) on the GPU: one storage buffer, each segment drawn
 * as a row of balls in its type's colour, the periodic box's as a dashed cylinder (gpu/shaders/dashes.wgsl), never picked.
 */
export class DashesRep implements Rep {
  readonly kind = "dashes";
  private readonly device: GPUDevice;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPURenderPipeline;
  private buffer?: GPUBuffer;
  private group?: GPUBindGroup;
  /** How many segments the buffer holds room for, and how many were uploaded last. */
  private room = 0;
  private count = 0;

  constructor(device: GPUDevice, layout: GPUBindGroupLayout, pipeline: GPURenderPipeline) {
    this.device = device;
    this.layout = layout;
    this.pipeline = pipeline;
  }

  /** Upload the segments (those of a type without a colour are left out), reusing the buffer when they fit. */
  upload(segments: readonly InteractionSegment[]): void {
    const drawn = segments.filter((s) => s.type in INTERACTION_COLOURS);
    const n = drawn.length;
    if (!this.buffer || n > this.room) {
      this.buffer?.destroy();
      this.room = Math.max(n, 1);
      this.buffer = this.device.createBuffer({ size: this.room * DASH_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.group = this.device.createBindGroup({ layout: this.layout,
        entries: [{ binding: 0, resource: { buffer: this.buffer } }] });
    }
    const data = new ArrayBuffer(Math.max(n, 1) * DASH_BYTES);
    const floats = new Float32Array(data), words = new Uint32Array(data);
    drawn.forEach((s, k) => {
      const [r, g, b] = colourBytes(INTERACTION_COLOURS[s.type]);
      floats.set(s.a, k * 8);
      words[k * 8 + 3] = (r | (g << 8) | (b << 16)) >>> 0;
      floats.set(s.b, k * 8 + 4);
      words[k * 8 + 7] = dotsOf(s);
    });
    this.device.queue.writeBuffer(this.buffer, 0, data);
    this.count = n;
  }

  draw(pass: GPURenderPassEncoder): void {
    if (!this.group || this.count === 0) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.group);
    pass.draw(6, this.count);
  }

  /** Destroy the buffer; nothing is drawn until segments are uploaded again. */
  dispose(): void {
    this.buffer?.destroy();
    this.buffer = undefined;
    this.group = undefined;
    this.room = this.count = 0;
  }
}
