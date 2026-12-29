// An orbital's translucent lobes (gpu/lobe_glass.ts), as one sheet: at each pixel only the nearest lobe's surface is
// drawn, so the two signs never mix and no back face shows. `fsDepth` first writes, at each pixel, the distance from
// the eye to the nearest one (depth-tested in a depth target of their own); `fs` then leaves out what is farther, and
// draws the rest into the translucent pass's accumulation and revealage, depth-tested against the opaque depth, lit and
// weighted as its other parts (glass.wgsl's `lit` and `weight`). The triangles of orbital.wgsl are not all wound
// outward: neither pass culls any, and the normal is turned toward the viewer.

@group(1) @binding(0) var<storage, read> vertices: array<vec4f>;  // per vertex: position, normal
@group(1) @binding(1) var<uniform> material: vec4f;                // sRGB colour, opacity
@group(2) @binding(0) var nearestLobe: texture_2d<f32>;            // the nearest surface's distance to the eye, Å

// Surfaces this near each other (Å) are the same one: the two passes' values differ in their last bits.
const SAME: f32 = 1e-3;

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) viewNormal: vec3f,
};

@vertex
fn vs(@builtin(vertex_index) v: u32) -> VOut {
  var out: VOut;
  let view = frame.view * vec4f(vertices[2u * v].xyz, 1.0);
  out.position = frame.proj * view;
  out.viewPos = view.xyz;
  out.viewNormal = (frame.view * vec4f(vertices[2u * v + 1u].xyz, 0.0)).xyz;
  return out;
}

@fragment
fn fsDepth(in: VOut) -> @location(0) f32 {
  return length(in.viewPos);
}

// The share of what is behind that a surface of this opacity covers, `facing` its normal's cosine with the direction to
// the eye (gpu/lobe_glass.ts's lobeCoverage): the opacity where it faces the eye, more as it turns away, as a skin seen
// aslant is thicker.
fn coverage(opacity: f32, facing: f32) -> f32 {
  return 1.0 - pow(1.0 - opacity, 1.0 / max(abs(facing), 0.1));
}

@fragment
fn fs(in: VOut) -> Glass {
  if (length(in.viewPos) - textureLoad(nearestLobe, vec2i(in.position.xy), 0).r > SAME) {
    discard;
  }
  var n = normalize(in.viewNormal);
  let facing = dot(n, normalize(-in.viewPos));
  if (facing < 0.0) {
    n = -n;
  }
  let a = coverage(material.a, facing);
  let color = fogged(lit(toLinear(material.rgb), n, in.viewPos), in.viewPos, false);
  let span = max(frame.clip.y - frame.clip.x, 1e-3);
  let d = clamp((-in.viewPos.z - frame.clip.x) / span, 0.0, 1.0);
  let w = weight(a, d);
  var out: Glass;
  out.accum = vec4f(color * a, a) * w;
  out.reveal = vec4f(a);
  return out;
}
