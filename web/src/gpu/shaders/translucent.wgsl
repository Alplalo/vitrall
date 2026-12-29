// The translucent ribbon and surface (gpu/translucent.ts): a mesh in the cartoon's format with an opacity per vertex,
// drawn twice. In the G-buffer pass (`fsOpaque`) only its opaque fragments (opacity 1, OPAQUE), written as
// cartoon.wgsl or surface.wgsl writes them, so they occlude, are outlined and carry the selection; then, after the
// composite, in a pass of its own (`fsGlass`) only the others: weighted blended order-independent transparency (into an
// accumulation and a revealage target), depth-tested against the opaque depth without writing it, lit forward as the
// composite lights (its shading, the look's and the modifiers', and fog; no occlusion and no outline); `resolve`
// lays the average colour over the composited image by the coverage left (the translucent atoms' too:
// atom_glass.wgsl). The lighting (`lit`), the fog (`fogged`) and the weight (`weight`) are glass.wgsl's, shared with the
// atoms.

@group(1) @binding(0) var<storage, read> positions: array<vec4f>; // per vertex: x, y, z, unused
@group(1) @binding(1) var<storage, read> normals: array<vec4f>;   // per vertex: the unit normal, unused
@group(1) @binding(2) var<storage, read> colors: array<u32>;      // per vertex: packed RGBA8, the selection's alpha
@group(1) @binding(3) var<storage, read> opacities: array<f32>;   // per vertex: 0..1

// The resolve's inputs: the translucent pass's accumulation (premultiplied colour and coverage, weighted) and
// revealage (the product of 1 − opacity of the fragments drawn).
@group(1) @binding(4) var glassAccum: texture_2d<f32>;
@group(1) @binding(5) var glassReveal: texture_2d<f32>;

// The surface's (true): colour and opacity interpolated across each triangle, the selection's alpha flat, as
// surface.wgsl; the ribbon's (false): all flat, the provoking vertex's, as cartoon.wgsl.
override SMOOTH: bool = true;

// A fragment is opaque at opacity 1 (gpu/translucent.ts's OPAQUE), translucent under it however little. What is
// passed on is the transparency, 1 − opacity: exactly 0 across a triangle whose vertices are all opaque (an
// interpolated opacity of 1 might round under it), above 0 wherever a vertex is translucent.

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) viewNormal: vec3f,
  @location(2) color: vec3f,
  @location(3) @interpolate(flat) flatColor: vec4f,
  @location(4) transparency: f32,
  @location(5) @interpolate(flat) flatTransparency: f32,
};

@vertex
fn vs(@builtin(vertex_index) v: u32) -> VOut {
  var out: VOut;
  let view = frame.view * vec4f(positions[v].xyz, 1.0);
  out.position = frame.proj * view;
  out.viewPos = view.xyz;
  out.viewNormal = (frame.view * vec4f(normals[v].xyz, 0.0)).xyz;
  let color = unpack4x8unorm(fadeMark(colors[v]));
  out.color = color.rgb;
  out.flatColor = color;
  out.transparency = 1.0 - opacities[v];
  out.flatTransparency = out.transparency;
  return out;
}

// The fragment's colour (its alpha the selection's), interpolated or flat as SMOOTH says.
fn colorOf(color: vec3f, flatColor: vec4f) -> vec4f {
  if (SMOOTH) {
    return vec4f(color, flatColor.a);
  }
  return flatColor;
}

// The fragment's transparency, 1 − opacity: 0 where opaque.
fn transparencyOf(transparency: f32, flatTransparency: f32) -> f32 {
  if (SMOOTH) {
    return max(transparency, 0.0);
  }
  return max(flatTransparency, 0.0);
}

// The normal turned toward the viewer.
fn facing(viewNormal: vec3f, viewPos: vec3f) -> vec3f {
  var n = normalize(viewNormal);
  if (dot(n, -viewPos) < 0.0) {
    n = -n;
  }
  return n;
}

// The opaque fragments, into the G-buffer; the others are left out (they occlude nothing).
@fragment
fn fsOpaque(in: VOut) -> GOut {
  if (transparencyOf(in.transparency, in.flatTransparency) > 0.0) {
    discard;
  }
  var out: GOut;
  out.depth = in.position.z;
  out.color = colorOf(in.color, in.flatColor); // alpha 96/255 (64 with fadeMark): lit, dimmed as an unselected atom
  out.normal = vec4f(facing(in.viewNormal, in.viewPos), -in.viewPos.z);
  return out;
}

// The ribbon's weight in a look whose fog falls about the target: it falls so steeply with the depth d that the nearest
// layer's colour rules. Never under 0.02: less leaves black specks, the accumulation being half precision.
fn nearestRules(a: f32, d: f32) -> f32 {
  return a * clamp(WEIGHT_MAX * exp(-16.0 * d), 0.02, WEIGHT_MAX);
}

// The translucent fragments: their lit colour, premultiplied and weighted (nearer weighs more, by the depth across
// the clipping range), and their opacity, which the revealage multiplies out. In a look whose fog falls about the
// target (fog.w above 0) the ribbon, never the surface, keeps its form: its far face is not painted, so its opacity
// counts once, and as it turns from the eye (e, 0 facing it, 1 at the silhouette) it is denser, up to 1.35 times, and
// darker, down to half.
@fragment
fn fsGlass(in: VOut) -> Glass {
  let transparency = transparencyOf(in.transparency, in.flatTransparency);
  if (transparency <= 0.0) {
    discard;
  }
  let formed = !SMOOTH && frame.fog.w > 0.0;
  if (formed && dot(in.viewNormal, -in.viewPos) < 0.0) {
    discard;
  }
  let n = facing(in.viewNormal, in.viewPos);
  let turned = 1.0 - min(abs(dot(n, normalize(-in.viewPos))), 1.0);
  let e = select(0.0, turned * turned, formed);
  let opacity = 1.0 - transparency;
  let a = select(opacity, mix(opacity, min(1.35 * opacity, 1.0), e), formed);
  let shown = lit(toLinear(colorOf(in.color, in.flatColor).rgb), n, in.viewPos) * mix(1.0, 0.5, e);
  let color = fogged(shown, in.viewPos, true);
  let span = max(frame.clip.y - frame.clip.x, 1e-3);
  let d = clamp((-in.viewPos.z - frame.clip.x) / span, 0.0, 1.0);
  let w = weight(a, d);
  var out: Glass;
  out.accum = vec4f(color * a, a) * select(w, nearestRules(a, d), formed);
  out.reveal = vec4f(a);
  return out;
}

// The translucent layers over the composited image: their weighted average colour (to sRGB, as the composite writes),
// blended in by the coverage, 1 − revealage. A pixel no translucent fragment reached is left as it is.
@fragment
fn resolve(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let accum = textureLoad(glassAccum, px, 0);
  if (accum.a <= 0.0) {
    discard;
  }
  let reveal = textureLoad(glassReveal, px, 0).r;
  return vec4f(toSrgb(accum.rgb / accum.a), 1.0 - reveal);
}
