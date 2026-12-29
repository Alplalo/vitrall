// Atoms as spheres and sticks, over one AtomBatch.
import type { AtomBatch } from "../gpu/atom_batch.ts";
import type { Rep } from "./rep.ts";

export class AtomsRep implements Rep {
  readonly kind = "atoms";
  readonly batch: AtomBatch;

  constructor(batch: AtomBatch) {
    this.batch = batch;
  }

  draw(pass: GPURenderPassEncoder): void {
    this.batch.draw(pass);
  }

  dispose(): void {
    this.batch.destroy();
  }
}
