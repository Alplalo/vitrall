// Triangle meshes made on the GPU (orbital isosurfaces), lit from both sides: the solid ones (lobe_glass.wgsl draws the
// translucent).

@group(1) @binding(0) var<storage, read> vertices: array<vec4f>;  // per vertex: position, normal
@group(1) @binding(1) var<uniform> material: vec4f;                // sRGB colour, opacity (1 here)

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) viewNormal: vec3f,
};

@vertex
fn vs(@builtin(vertex_index) v: u32) -> VOut {
  var out: VOut;
  let p = vertices[2u * v].xyz;
  let n = vertices[2u * v + 1u].xyz;
  let view = frame.view * vec4f(p, 1.0);
  out.position = frame.proj * view;
  out.viewPos = view.xyz;
  out.viewNormal = (frame.view * vec4f(n, 0.0)).xyz;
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
  out.color = vec4f(material.rgb, 0.0); // alpha: never selected
  out.normal = vec4f(n, -in.viewPos.z);
  return out;
}
