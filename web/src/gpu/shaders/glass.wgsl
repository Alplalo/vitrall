// What the translucent pass (gpu/translucent.ts) shares between the meshes (translucent.wgsl) and the atoms
// (atom_glass.wgsl): the forward lighting of a translucent fragment, as the composite lights, and its weight in the
// accumulation. WEIGHT_MIN and WEIGHT_MAX are declared by gpu/translucent.ts and prefixed to the shader.

// As composite.wgsl's: linear up to 0.75, then a smooth roll-off towards 1.
fn shoulder(c: vec3f) -> vec3f {
  let a = 0.75;
  let over = max(c - vec3f(a), vec3f(0.0));
  return min(c, vec3f(a)) + (1.0 - a) * (vec3f(1.0) - exp(-over / (1.0 - a)));
}

// The composite's lighting of a point (view space) of normal n and linear albedo, unoccluded.
fn lit(albedo: vec3f, n: vec3f, P: vec3f) -> vec3f {
  let V = normalize(-P);
  let L = normalize(frame.light.xyz);
  let wrap = max((dot(n, L) + 0.35) / 1.35, 0.0);
  let fill = max(dot(n, normalize(vec3f(-0.6, -0.25, 0.75))), 0.0) * 0.3;
  let H = normalize(L + V);
  let spec = pow(max(dot(n, H), 0.0), frame.shade.w) * frame.shade.z;
  let shaded = albedo * (frame.shade.x + frame.shade.y * (wrap + fill)) + vec3f(spec);
  let flat = albedo * 1.08;
  var color = shoulder(mix(shaded, flat, frame.shade2.x) * frame.shade2.z);
  let luma = dot(color, vec3f(0.2126, 0.7152, 0.0722));
  return mix(vec3f(luma), color, frame.shade2.y);
}

// The composite's fog over a lit colour at P: by the depth or, in a look whose fog falls about the target (fog.w above
// 0), by the distance to it, and then only on what is `melting`: the ribbon and the surface, never an atom or a lobe.
fn fogged(color: vec3f, P: vec3f, melting: bool) -> vec3f {
  let span = max(frame.clip.y - frame.clip.x, 1e-3);
  let away = select(0.0, length(P + vec3f(0.0, 0.0, frame.fog.w)), melting);
  let along = select((-P.z - frame.clip.x) / span, away, frame.fog.w > 0.0);
  return mix(color, frame.background.rgb, smoothstep(frame.fog.x, frame.fog.y, along) * frame.fog.z);
}

struct Glass {
  @location(0) accum: vec4f,
  @location(1) reveal: vec4f,
};

// A translucent fragment's weight, as gpu/translucent.ts's glassWeight: its opacity a times its nearness (1 − d, d the
// depth's fraction of the clipping range) cubed and scaled, bounded by WEIGHT_MIN and WEIGHT_MAX (declared there and
// prefixed to this shader) so that 256 fragments at full opacity on one pixel stay within rgba16float.
fn weight(a: f32, d: f32) -> f32 {
  return a * clamp(WEIGHT_MAX * pow(1.0 - d, 3.0), WEIGHT_MIN, WEIGHT_MAX);
}
