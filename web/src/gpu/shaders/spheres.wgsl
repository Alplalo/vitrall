// Atoms as exact spheres: one camera-facing quad per atom, ray-traced in the fragment shader.
// With the front plane set, a sphere is cut at the near plane: where its front lies before the plane and its back
// beyond it, a flat cap on the plane, facing the viewer; where all of it lies before the plane, nothing.
// `vs` and `fs` draw every atom into the G-buffer. While some atom is translucent (gpu/atom_glass.ts), `vsSolid` with
// `fs` draws the opaque ones only, and `vsGlass` the translucent ones for gpu/shaders/atom_glass.wgsl (their colour's
// alpha their opacity), both reading the atoms' opacities, which `vs` and `fs` never read.

@group(1) @binding(0) var<storage, read> atoms: array<vec4f>;   // x, y, z, radius (0 = hidden)
@group(1) @binding(1) var<storage, read> colors: array<u32>;    // packed RGBA8, alpha 255 when selected, else 0
@group(1) @binding(4) var<storage, read> opacities: array<f32>; // per atom, 0..1 (1 opaque): the variants' only

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) @interpolate(flat) center: vec3f,
  @location(2) @interpolate(flat) radius: f32,
  @location(3) @interpolate(flat) color: u32,
};

// Corner v of atom i's quad, or a hidden one where the atom is not drawn.
fn sphereVertex(v: u32, i: u32) -> VOut {
  var out: VOut;
  let a = atoms[i];
  let r = a.w;
  let c = (frame.view * vec4f(a.xyz, 1.0)).xyz;
  let near = frame.clip.x;
  // Without the plane, a sphere whose centre is before the near plane is dropped; with it, only one wholly before it.
  let cut = cutting();
  if (r <= 0.0 || select(c.z > -near, c.z - r > -near, cut)) {
    out.position = hidden();
    return out;
  }
  var p: vec3f;
  if (cut) {
    // The quad covers the sphere's box cut to the near plane, wherever the eye is (even inside the sphere).
    p = planeProxy(c - vec3f(r), c + vec3f(r), v);
  } else {
    // The quad sits on the sphere's front, along the line of sight to its centre, and is
    // widened so it covers the perspective silhouette (L / sqrt(L^2 - r^2)) with a margin.
    let l2 = dot(c, c);
    let widen = sqrt(l2 / max(l2 - r * r, 1e-4)) * 1.3;
    let zq = min(c.z + r, -near * 1.0001);
    let k = zq / c.z;
    p = c * k + vec3f(CORNERS[v] * r * widen * k, 0.0);
  }
  out.position = frame.proj * vec4f(p, 1.0);
  out.viewPos = p;
  out.center = c;
  out.radius = r;
  out.color = colors[i];
  return out;
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  return sphereVertex(v, i);
}

// Where the fragment's ray meets the sphere (or its cap on the near plane); discarded where it does not.
fn hitOf(in: VOut) -> Hit {
  let d = normalize(in.viewPos);
  let b = dot(d, in.center);
  let h = b * b - (dot(in.center, in.center) - in.radius * in.radius);
  if (h < 0.0) {
    discard;
  }
  let root = sqrt(h);
  var hit = d * (b - root);
  var normal = (hit - in.center) / in.radius;
  var capped = false;
  let near = frame.clip.x;
  if (cutting() && hit.z > -near) {
    // The front is before the plane: a cap on the plane where the back lies beyond it, else nothing.
    if ((d * (b + root)).z > -near) {
      discard;
    }
    hit = d * (-near / d.z);
    normal = vec3f(0.0, 0.0, 1.0);
    capped = true;
  }
  let clip = frame.proj * vec4f(hit, 1.0);
  var out: Hit;
  out.depth = clip.z / clip.w;
  if (capped) {
    // A cut face's depth: its point's power distance to the sphere (common.wgsl's cutDepth).
    let off = hit - in.center;
    out.depth = cutDepth(dot(off, off) - in.radius * in.radius);
  } else if (out.depth < 0.0) {
    discard;
  }
  out.point = hit;
  out.normal = normal;
  out.linear = -hit.z;
  out.color = in.color;
  out.capped = capped;
  return out;
}

@fragment
fn fs(in: VOut) -> GOut {
  let hit = hitOf(in);
  var out: GOut;
  out.depth = hit.depth;
  out.color = unpack4x8unorm(hit.color); // alpha: the selection bit (1 selected, 0 not)
  out.normal = vec4f(hit.normal, hit.linear);
  if (hit.capped) {
    // A cut face: its colour marked (common.wgsl's cutMark) for the composite's section shade, its normal the
    // plane's, at the plane's own linear depth.
    out.color = unpack4x8unorm(cutMark(hit.color));
    out.normal = vec4f(hit.normal, frame.clip.x);
  }
  return out;
}

// The opaque atoms only (opacity 1), as `vs` draws them.
@vertex
fn vsSolid(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  if (opacities[i] < 1.0) {
    var out: VOut;
    out.position = hidden();
    return out;
  }
  return sphereVertex(v, i);
}

// The selected translucent atoms only (opacity under 1, the selection's alpha 255), their colour as it is: their
// coverage for the selection light (atom_glass.wgsl's `fsMark`).
@vertex
fn vsMark(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  if (opacities[i] >= 1.0 || (colors[i] >> 24u) < 128u) {
    var out: VOut;
    out.position = hidden();
    return out;
  }
  return sphereVertex(v, i);
}

// `vsGlass`'s output: VOut's, and the atom's fragment id (gpu/atom_glass.ts's fragmentId) at a location VOut leaves
// free, which atom_glass.wgsl reads beside VOut.
struct GlassVOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) @interpolate(flat) center: vec3f,
  @location(2) @interpolate(flat) radius: f32,
  @location(3) @interpolate(flat) color: u32,
  @location(7) @interpolate(flat) id: u32,
};

// The translucent atoms only (opacity under 1), their colour's alpha their opacity; atom i's id 2i + 1.
@vertex
fn vsGlass(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> GlassVOut {
  let opacity = opacities[i];
  var out: VOut;
  if (opacity >= 1.0) {
    out.position = hidden();
  } else {
    out = sphereVertex(v, i);
    out.color = withOpacity(out.color, opacity);
  }
  return GlassVOut(out.position, out.viewPos, out.center, out.radius, out.color, i * 2u + 1u);
}
