// The molecular surface: core/surface.ts's indexed triangle mesh, drawn as the cartoon is (gpu/shaders/cartoon.wgsl:
// lit and outlined like the atoms, no back-face culling, each normal turned toward the viewer) but for its colour: the
// vertices' blended colours are interpolated across each triangle, so the surface shows no patches. The alpha (the
// selection's: 255 a selected residue, 64 not) stays flat, the provoking vertex's, as the cartoon's.

@group(1) @binding(0) var<storage, read> positions: array<vec4f>; // per vertex: x, y, z, unused
@group(1) @binding(1) var<storage, read> normals: array<vec4f>;   // per vertex: the unit normal, unused
@group(1) @binding(2) var<storage, read> colors: array<u32>;      // per vertex: packed RGBA8, alpha 64 (an unselected atom)

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) viewNormal: vec3f,
  @location(2) color: vec3f,
  @location(3) @interpolate(flat) alpha: f32,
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
  out.alpha = color.a;
  return out;
}

@fragment
fn fs(in: VOut) -> GOut {
  var n = normalize(in.viewNormal);
  if (dot(n, -in.viewPos) < 0.0) {
    n = -n;
  }
  var out: GOut;
  out.depth = in.position.z;
  out.color = vec4f(in.color, in.alpha); // alpha 96/255 (64 with fadeMark): lit and dimmed as an unselected atom
  out.normal = vec4f(n, -in.viewPos.z);
  return out;
}
