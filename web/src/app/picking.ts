// What a click takes, decided here alone: what is seen where it is. The nearest along its ray of all that is drawn, the
// atoms' spheres, the sticks, the ribbon and the surface, between the near and the far planes; and only when nothing at
// all is there, the nearest thing drawn within MARGIN pixels. It holds no state: what is drawn is asked of the host.
import type { Camera } from "../core/camera.ts";
import { type CartoonMesh, pickCartoon } from "../core/cartoon.ts";
import { atomEntry, pickAtom, pickRay, viewDirection } from "../core/pick.ts";
import { pickNear } from "../core/pick_near.ts";
import { before, type Hit, pickStick } from "../core/pick_sticks.ts";
import type { Scene } from "../core/scene.ts";
import type { Renderer } from "../gpu/renderer.ts";
import type { Session } from "../session/session.ts";
import { ribbonAnchors } from "./framing.ts";

/** How far from its edge, in CSS pixels, a thing drawn is still picked by a click on nothing. */
const MARGIN = 6;

/** What picking asks of the view: the camera, the installed scene and what is drawn. */
export interface PickingHost {
  readonly camera: Camera;
  /** The installed scene: what a click picks on. */
  readonly session: Pick<Session, "installed">;
  /** The render targets' width over their height: what a click's ray is cast with. */
  targetAspect(): number;
  /** The atoms of the scene as drawn now, x, y, z, radius each (Atoms.drawnAtoms). */
  drawnAtoms(scene: Scene): Float32Array;
  /** The atoms' opacities as uploaded last, or null when all are opaque (Atoms.drawnOpacities). */
  drawnOpacities(scene: Scene): Float32Array | null;
  /** What holds the stick radii uploaded, the ribbon's mesh and the surface's. */
  readonly renderer: Pick<Renderer, "uploaded" | "cartoon" | "surface">;
}

export interface Picking {
  /**
   * The atom a click at (x, y) picks, CSS pixels from the top-left of the canvas, of CSS size width × height, or null:
   * an atom's by its sphere or its half of a stick; of the ribbon and the surface, their residue's anchor (its CA, a
   * nucleotide's guide atom), else its first atom.
   */
  pickAt(x: number, y: number, width: number, height: number): number | null;
}

/** The atom that stands for residue r of the scene: its ribbon's anchor, else its first; null for none. */
function atomFor(scene: Scene, r: number): number | null {
  if (r >= scene.header.residues) return null;
  const anchor = ribbonAnchors(scene)[r], atom = anchor >= 0 ? anchor : scene.residueIndex.indexOf(r);
  return atom >= 0 ? atom : null;
}

/** Create the picking of what is drawn. */
export function createPicking(host: PickingHost): Picking {
  const { camera, session, renderer } = host;
  const pickAt = (x: number, y: number, width: number, height: number): number | null => {
    const scene = session.installed;
    if (!scene) return null;
    const [near, far] = camera.clip(), cut = camera.front !== null;
    // A front plane at or beyond the far one leaves nothing drawn, so nothing to pick.
    if (near >= far) return null;
    const aspect = host.targetAspect(), ray = pickRay(camera, x, y, width, height, aspect), forward = viewDirection(camera);
    const [dx, dy, dz] = ray.direction, along = dx * forward[0] + dy * forward[1] + dz * forward[2];
    if (!(along > 0)) return null;
    /** The ray meets the near plane here: a depth along forward of near. */
    const plane = near / along;
    const atoms = host.drawnAtoms(scene), opacities = host.drawnOpacities(scene);
    const radii = renderer.uploaded()?.sticks, sticks = radii?.length === scene.header.atoms ? radii : null;
    const meshes = [renderer.cartoon, renderer.surface].filter((mesh): mesh is CartoonMesh => mesh !== null);

    let first: Hit | null = null;
    // In the order drawn: on a tie the first asked stays.
    const take = (hit: Hit | null) => { if (hit && (!first || before(hit, first))) first = hit; };
    take(sphereHit(scene, atoms, opacities));
    if (sticks) take(pickStick(ray, scene, atoms, sticks, { near, forward, cut }, opacities));
    for (const mesh of meshes) {
      const hit = pickCartoon(mesh, ray.origin, ray.direction, plane), atom = hit && atomFor(scene, hit.residue);
      if (hit && atom !== null) take({ atom, distance: hit.distance, cap: false, power: 0, glass: false });
    }
    const nearest = first as Hit | null; // set in `take`
    // The nearest beyond the far plane is clipped away, and so is every other: nothing is drawn there.
    if (nearest && nearest.distance * along <= far) return nearest.atom;

    const beside = pickNear(camera, { x, y, width, height, aspect }, { scene, atoms, sticks, meshes }, MARGIN);
    return beside && (beside.kind === "atom" ? beside.index : atomFor(scene, beside.index));

    /** The atom whose sphere is met first, with where: with the front plane, one it cuts by its cap, on the plane. */
    function sphereHit(scene: Scene, atoms: Float32Array, opacities: Float32Array | null): Hit | null {
      const atom = pickAtom(ray, scene.positions, atoms, near, forward, cut, opacities);
      if (atom === null) return null;
      const entry = atomEntry(ray, scene.positions, atoms, atom), cap = entry * along < near;
      const distance = cap ? plane : entry;
      let power = -(atoms[atom * 4 + 3] ** 2);
      for (let k = 0; k < 3; k++) {
        power += (ray.origin[k] + distance * ray.direction[k] - scene.positions[atom * 3 + k]) ** 2;
      }
      const glass = opacities?.length === scene.header.atoms && opacities[atom] < 1;
      return { atom, distance, cap, power, glass };
    }
  };
  return { pickAt };
}
