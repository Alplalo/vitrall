// The translucent atoms (gpu/atom_glass.ts): appended to spheres.wgsl or cylinders.wgsl, whose `vsGlass` draws the
// translucent atoms and halves of bonds only, each colour's alpha its atom's opacity, with each atom's or bond's
// fragment id (location 7; sphere i 2i + 1, bond i 2i + 2, 0 none), and whose `hitOf` ray-casts the impostor (its own
// geometry and depth); glass.wgsl gives the lighting and the weight. They are one layer: `fsDepth` first writes, at
// each pixel, the id of the nearest translucent atom fragment into a target of their own (depth-tested in a depth
// target of their own: the nearest wins, at equal depths the first drawn), and `fsGlass` then blends only the fragment
// of that id (`kept`): one per pixel, so where a sphere and its sticks, or neighbouring atoms, overlap (even at the
// same depth, as caps cut by the front plane) the pixel is blended once. It is lit and weighted as the meshes'
// (translucent.wgsl's fsGlass), into the same accumulation and revealage, depth-tested against the opaque depth; its
// opacity rises toward 1 toward the silhouette (`rimOpacity`), so the atom keeps its volume. Both passes give a
// fragment the same depth (`glassDepth`), its cap's on the front plane one for all. The metals' bonds are of the same
// layer, rods of glass with a rim of their own. RIM_POWER, CAP_DEPTH, ROD_RIM_POWER and ROD_SHADE are declared by
// gpu/atom_glass.ts and prefixed to the shader.

@group(2) @binding(0) var nearestIds: texture_2d<u32>; // the nearest translucent atom fragment's id per pixel

// Whether a fragment of id `id` is blended, the depth pass's id at its pixel being `nearest`: when they are the same
// (gpu/atom_glass.ts's onLayer).
fn kept(id: u32, nearest: u32) -> bool {
  return id == nearest;
}

// The depth both passes give a translucent atom fragment (gpu/atom_glass.ts's glassDepth): its own, but on a cap cut
// by the front plane CAP_DEPTH, one constant for every cap, not the projection of its point, whose rounding differs
// from pixel to pixel: overlapping caps are then equally near (the first drawn kept everywhere on the cut face), and
// an opaque cap on the plane, at most CUT_DEPTH (common.wgsl's cutDepth), stays in front of them.
fn glassDepth(hit: Hit) -> f32 {
  return select(hit.depth, CAP_DEPTH, hit.capped);
}

// How far a surface has turned from the viewer, its normal's cosine with the direction to the eye being `facing`
// (gpu/atom_glass.ts's rim): (1 − |facing|) to the power, 0 where it faces the viewer, 1 at the silhouette.
fn rim(facing: f32, power: f32) -> f32 {
  let turned = clamp(1.0 - abs(facing), 0.0, 1.0);
  return pow(turned, power);
}

// The opacity of a translucent atom fragment whose atom (a rod's own) has `opacity` (gpu/atom_glass.ts's rimOpacity):
// that where the surface faces the viewer, rising toward 1 as it turns away, 1 at the silhouette. A cap on the front
// plane faces the viewer: it keeps the atom's opacity (but for the perspective's slight turn off the axis).
fn rimOpacity(opacity: f32, facing: f32, power: f32) -> f32 {
  return opacity + (1.0 - opacity) * rim(facing, power);
}

struct AtomDepthOut {
  @location(0) id: u32,
  @builtin(frag_depth) depth: f32,
};

// The depth pass: the translucent atoms' depth and their fragment's id, the nearest kept by the depth test.
@fragment
fn fsDepth(in: VOut, @location(7) @interpolate(flat) id: u32) -> AtomDepthOut {
  var out: AtomDepthOut;
  out.depth = glassDepth(hitOf(in));
  out.id = id;
  return out;
}

struct AtomMarkOut {
  @location(0) mark: vec4f,
  @builtin(frag_depth) depth: f32,
};

// The selection light's coverage of the selected translucent atoms (`vsMark` draws only those): 1 wherever one is
// drawn, at the depth the other passes give it, depth-tested against the opaque depth (gpu/translucent.ts's
// markSelected). Only in the view, with the light on.
@fragment
fn fsMark(in: VOut) -> AtomMarkOut {
  var out: AtomMarkOut;
  out.depth = glassDepth(hitOf(in));
  out.mark = vec4f(1.0);
  return out;
}

struct AtomGlassOut {
  @location(0) accum: vec4f,
  @location(1) reveal: vec4f,
  @builtin(frag_depth) depth: f32,
};

// The nearest translucent atom fragment at each pixel: its lit colour, premultiplied and weighted, and its opacity
// with the rim, as the meshes' translucent fragments; every other translucent atom fragment there is left out. A rod's
// colour is darkened with its rim, by ROD_SHADE at the silhouette: two fine lines edge it, on white too.
@fragment
fn fsGlass(in: VOut, @location(7) @interpolate(flat) id: u32) -> AtomGlassOut {
  if (!kept(id, textureLoad(nearestIds, vec2i(in.position.xy), 0).r)) {
    discard;
  }
  let hit = hitOf(in);
  let c = unpack4x8unorm(hit.color);
  let facing = dot(hit.normal, normalize(-hit.point));
  let a = rimOpacity(c.a, facing, select(RIM_POWER, ROD_RIM_POWER, hit.rod));
  let shade = select(1.0, 1.0 - ROD_SHADE * rim(facing, ROD_RIM_POWER), hit.rod);
  let color = fogged(lit(toLinear(c.rgb * shade), hit.normal, hit.point), hit.point, false);
  let span = max(frame.clip.y - frame.clip.x, 1e-3);
  let d = clamp((hit.linear - frame.clip.x) / span, 0.0, 1.0);
  let w = weight(a, d);
  var out: AtomGlassOut;
  out.accum = vec4f(color * a, a) * w;
  out.reveal = vec4f(a);
  out.depth = glassDepth(hit);
  return out;
}
