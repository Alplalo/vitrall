// Framing the atoms as drawn (app/atoms.ts): what Zoom takes in and frames, the bounds of what is drawn, and what
// `orient` looks past. It holds no state: the radii, the ribbons, the cartoon drawn now and what was uploaded last are
// asked of the atoms. What a click takes is app/picking.ts's.
import type { Camera } from "../core/camera.ts";
import { nucleotideAtoms } from "../core/cartoon.ts";
import { CARTOON_PAD } from "../core/palette.ts";
import type { Scene } from "../core/scene.ts";
import { reachBounds } from "../session/pose_browser.ts";
import type { Loaded } from "./content.ts";

/** What `zoom SEL` keeps about each atom in the picture, and `zoom` alone about the box of them, in Å; the first keeps that
 * box between the clipping planes. */
const ATOM_ROOM = 1.7, BOX_ROOM = 4;

/** What framing needs of the atoms as drawn and of the view. */
export interface FramingHost {
  readonly camera: Camera;
  /** The aspect ratio of the canvas, as shown: what Zoom frames for. */
  aspect(): number;
  /** What the latest opening loaded, or null: Zoom keeps an orbital's lobes inside the clipping planes. */
  loaded(): Loaded | null;
  /** The radii of the scene as drawn now (Atoms.drawnAtoms). */
  drawnAtoms(scene: Scene): Float32Array;
  /** The residues of the scene drawn as ribbons now (Atoms.drawnRibbons). */
  drawnRibbons(scene: Scene): Uint8Array | null;
  /** The cartoon drawn now on the scene, or null: the residues it gave geometry. */
  cartoon(scene: Scene): { drawn: Uint8Array } | null;
  /** What was uploaded last, or null when it was not this scene's: its atoms (x, y, z, radius each). */
  uploaded(scene: Scene): { atoms: Float32Array } | null;
}

/** Framing: the part of Atoms (app/atoms.ts) that reads what is drawn and changes none of it. */
export interface Framing {
  /**
   * What Zoom takes as drawn (its radii read as visible when positive): drawnAtoms(), but each anchor (ribbonAnchors:
   * its CA, a nucleotide's guide atom) of a residue drawn as cartoon given CARTOON_PAD when its atom is hidden or drawn
   * smaller. Picking keeps drawnAtoms().
   */
  zoomAtoms(scene: Scene): Float32Array;
  /**
   * What `orient` looks past: the points drawn now that are not in the mask, x, y, z each, at the scene's positions
   * now: the atoms whose radius uploaded last (by any upload or update of the scene) is above 0 and the anchor (its
   * CA, a nucleotide's guide atom) of every residue the cartoon set now draws. Nothing is built: the radii and the
   * ribbons are those the renderer holds.
   */
  occluders(scene: Scene, mask: Uint8Array): Float32Array;
  /**
   * Frame the atoms of the mask (at least one, on the installed scene) from the current direction, clipping nothing drawn:
   * what `zoom SEL` does, each atom with ATOM_ROOM Å about it (Camera.frameSpheres). An atom of a residue drawn as cartoon
   * is framed by its residue's anchor (its CA, a nucleotide's guide atom), with palette's CARTOON_PAD about it, and, when
   * any of the mask's in that residue is drawn over the ribbon, as itself too. With `box`, as `zoom` alone does with what
   * is drawn: the box that holds them, the atoms grown by 4 Å.
   */
  zoomTo(scene: Scene, mask: Uint8Array, box?: boolean): void;
  /**
   * The bounds of the scene as drawn now: its current positions (the frame shown), each grown by its drawn radius, and
   * the anchor (its CA, a nucleotide's guide atom) of each residue drawn as cartoon grown by palette's CARTOON_PAD.
   */
  drawnBounds(scene: Scene): Scene["header"]["bounds"];
}

/**
 * Each scene's ribbon anchor per residue: the atom that stands for its ribbon, picked, kept, framed and looked past.
 * Its CA (its first atom named CA), else, for a nucleotide, its guide atom (its P, else its C4': core/cartoon.ts
 * nucleotideAtoms), else −1. Cached per scene.
 */
const ANCHORS = new WeakMap<Scene, Int32Array>();
export function ribbonAnchors(scene: Scene): Int32Array {
  let anchor = ANCHORS.get(scene);
  if (anchor) return anchor;
  const R = scene.header.residues, id = scene.header.names.atoms.indexOf("CA");
  anchor = new Int32Array(R).fill(-1);
  if (id >= 0) {
    for (let i = 0; i < scene.header.atoms; i++) {
      const r = scene.residueIndex[i];
      if (r < R && anchor[r] < 0 && scene.atomNames[i] === id) anchor[r] = i;
    }
  }
  const guide = nucleotideAtoms(scene).guide;
  for (let r = 0; r < R; r++) if (anchor[r] < 0) anchor[r] = guide[r];
  ANCHORS.set(scene, anchor);
  return anchor;
}

/** Create the framing of the atoms as drawn. */
export function createFraming(host: FramingHost): Framing {
  const { camera, drawnAtoms, drawnRibbons } = host;
  const zoomAtoms = (scene: Scene): Float32Array => {
    const radii = drawnAtoms(scene), ribbons = drawnRibbons(scene);
    if (!ribbons) return radii;
    const out = radii.slice(), anchor = ribbonAnchors(scene);
    for (let r = 0; r < ribbons.length; r++) {
      const a = anchor[r];
      if (ribbons[r] && a >= 0 && out[a * 4 + 3] < CARTOON_PAD) out[a * 4 + 3] = CARTOON_PAD;
    }
    return out;
  };
  const occluders = (scene: Scene, mask: Uint8Array): Float32Array => {
    const p = scene.positions, n = scene.header.atoms;
    // The radii uploaded and the ribbons set now; only a scene never uploaded falls back on zoomAtoms().
    const uploaded = host.uploaded(scene);
    const radii = uploaded?.atoms ?? zoomAtoms(scene), ribbons = uploaded ? host.cartoon(scene)?.drawn : null;
    const anchor = ribbons ? ribbonAnchors(scene) : null;
    const isDrawn = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (radii[i * 4 + 3] > 0) isDrawn[i] = 1;
    if (ribbons && anchor) {
      for (let r = 0; r < ribbons.length && r < anchor.length; r++) {
        if (ribbons[r] && anchor[r] >= 0) isDrawn[anchor[r]] = 1;
      }
    }
    let count = 0;
    for (let i = 0; i < n; i++) if (!mask[i] && isDrawn[i]) count++;
    const out = new Float32Array(count * 3);
    for (let i = 0, k = 0; i < n; i++) {
      if (mask[i] || !isDrawn[i]) continue;
      out[k++] = p[i * 3];
      out[k++] = p[i * 3 + 1];
      out[k++] = p[i * 3 + 2];
    }
    return out;
  };

  const zoomTo = (scene: Scene, mask: Uint8Array, box = false) => {
    const p = scene.positions, n = scene.header.atoms, room = box ? BOX_ROOM : ATOM_ROOM;
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const spheres: number[] = [];
    const grow = (i: number, pad: number) => {
      if (!box) spheres.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], pad);
      const about = box ? pad : BOX_ROOM;
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[i * 3 + k] - about);
        hi[k] = Math.max(hi[k], p[i * 3 + k] + about);
      }
    };
    // An atom of a residue drawn as a ribbon is framed by the residue's anchor (its CA, a nucleotide's guide atom), as
    // palette's bounds frame it; one drawn over the ribbon (a side chain, its CA; a base) is framed as itself too.
    const ribbons = drawnRibbons(scene), anchor = ribbons ? ribbonAnchors(scene) : null;
    const R = scene.header.residues, framed = ribbons ? new Uint8Array(R) : null;
    const radii = ribbons ? drawnAtoms(scene) : null;
    // `zoom SEL` frames all its atoms of a residue with any drawn so: drawing more of it, or otherwise, moves nothing.
    const over = radii && !box ? new Uint8Array(R) : null;
    if (over && radii) for (let i = 0; i < n; i++) if (mask[i] && radii[i * 4 + 3] > 0) over[scene.residueIndex[i]] = 1;
    for (let i = 0; i < n; i++) {
      if (!mask[i]) continue;
      const r = scene.residueIndex[i];
      if (ribbons && anchor && framed && r < R && ribbons[r] && anchor[r] >= 0) {
        if (!framed[r]) grow(anchor[r], CARTOON_PAD);
        framed[r] = 1;
        if (over?.[r] || (radii && radii[i * 4 + 3] > 0)) grow(i, room);
        continue;
      }
      grow(i, room);
    }
    if (box) camera.frame(lo, hi, host.aspect());
    else {
      camera.frameSpheres(spheres, host.aspect());
      // Room for the next pose too: were the planes moved for it, the first one shown again would be another picture.
      reachBounds(camera, [lo, hi]);
    }
    reachBounds(camera, drawnBounds(scene));
    // An orbital's lobes reach beyond its atoms: keep them (and its grid) inside the clipping planes too.
    const loaded = host.loaded();
    if (loaded && loaded.scene === scene && loaded.orbital) {
      reachBounds(camera, loaded.bounds);
      camera.extent = Math.max(camera.extent, loaded.reach);
    }
    camera.version++;
  };
  const drawnBounds = (scene: Scene): Scene["header"]["bounds"] => {
    const p = scene.positions, radii = drawnAtoms(scene), n = scene.header.atoms;
    const lo: [number, number, number] = [Infinity, Infinity, Infinity];
    const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const r = radii[i * 4 + 3];
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[i * 3 + k] - r);
        hi[k] = Math.max(hi[k], p[i * 3 + k] + r);
      }
    }
    // A residue drawn as a ribbon: its anchor (its CA, a nucleotide's guide atom), grown as palette's bounds grow it
    // (its atoms drawn over it are in already).
    const ribbons = drawnRibbons(scene);
    if (ribbons) {
      const anchor = ribbonAnchors(scene);
      for (let r = 0; r < ribbons.length; r++) {
        const a = anchor[r];
        if (!ribbons[r] || a < 0) continue;
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], p[a * 3 + k] - CARTOON_PAD);
          hi[k] = Math.max(hi[k], p[a * 3 + k] + CARTOON_PAD);
        }
      }
    }
    return lo[0] <= hi[0] ? [lo, hi] : scene.header.bounds;
  };

  return { zoomAtoms, occluders, zoomTo, drawnBounds };
}
