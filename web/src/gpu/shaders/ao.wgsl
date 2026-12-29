// Ambient occlusion from the G-buffer: how much of the hemisphere above each surface point
// nearby geometry hides. Each frame uses a different rotation of the sample kernel, so
// frames accumulated while the camera is still converge to a noise-free result.

@group(1) @binding(0) var gNormal: texture_2d<f32>;
@group(1) @binding(1) var<uniform> kernel: array<vec4f, 32>;

const SAMPLES = 16u;

fn hash(p: vec2u, seed: u32) -> f32 {
  var h = p.x * 1973u + p.y * 9277u + seed * 26699u;
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967295.0;
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let g = textureLoad(gNormal, px, 0);
  if (g.w <= 0.0) {
    return vec4f(1.0);
  }
  let size = vec2i(textureDimensions(gNormal));
  let P = viewPosition(pos.xy, g.w);
  let n = normalize(g.xyz);
  let seed = u32(frame.ao.w);
  let angle = hash(vec2u(px), seed) * 6.2831853;
  var rv = vec3f(cos(angle), sin(angle), 0.0);
  if (abs(dot(rv, n)) > 0.95) {
    rv = vec3f(0.0, cos(angle), sin(angle));
  }
  let t = normalize(rv - n * dot(rv, n));
  let bt = cross(n, t);
  let radius = frame.ao.x;
  let offset = (seed * SAMPLES) % 32u;
  var occlusion = 0.0;
  for (var i = 0u; i < SAMPLES; i++) {
    let k = kernel[(i + offset) % 32u].xyz;
    let s = P + (t * k.x + bt * k.y + n * k.z) * radius;
    let clip = frame.proj * vec4f(s, 1.0);
    if (clip.w <= 0.0) {
      continue;
    }
    let uv = clip.xy / clip.w;
    let sp = vec2i(vec2f((uv.x * 0.5 + 0.5) * frame.viewport.x, (0.5 - uv.y * 0.5) * frame.viewport.y));
    if (any(sp < vec2i(0)) || any(sp >= size)) {
      continue;
    }
    let sd = textureLoad(gNormal, sp, 0).w;
    if (sd <= 0.0) {
      continue; // the background hides nothing
    }
    if (-s.z - sd > frame.ao.z) {
      // Geometry in front of the sample point: it occludes, less so the farther it is from P.
      occlusion += smoothstep(0.0, 1.0, radius / max(abs(g.w - sd), 1e-3));
    }
  }
  return vec4f(clamp(1.0 - occlusion / f32(SAMPLES) * frame.ao.y, 0.0, 1.0));
}
