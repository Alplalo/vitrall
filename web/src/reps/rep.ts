// A representation: something the renderer draws in its geometry pass, in the order of its list.

export interface Rep {
  kind: string;
  /** Draw into the G-buffer pass, whose group 0 is already the frame's. */
  draw(pass: GPURenderPassEncoder): void;
  /** Release what the representation owns on the GPU. */
  dispose(): void;
}
