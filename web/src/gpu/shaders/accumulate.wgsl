// Smooths this frame's occlusion across neighbours on the same surface (depth-aware), then blends it into each
// pixel's history: the running average of the frames it has seen since it last started again. While the camera is
// still that is the same pixel's; when only the camera moved since the previous frame, each pixel takes its history
// from where its surface point lay in the previous frame, kept only where the depth there agrees, and counts at most
// `frame.history.y` frames of it, so the shading follows the new view without its noise. A history texel holds the
// occlusion, the view depth and the frames averaged (0 on the background).

@group(1) @binding(0) var aoRaw: texture_2d<f32>;
@group(1) @binding(1) var gNormal: texture_2d<f32>;
@group(1) @binding(2) var previous: texture_2d<f32>;

// How far apart two view depths (Å) may lie and still be the same surface.
fn tolerance(depth: f32) -> f32 {
  return 0.02 * depth + 0.1;
}

// This frame's occlusion at px, averaged over its 5×5 neighbours on the same surface.
fn smoothed(px: vec2i, size: vec2i, g: vec4f) -> f32 {
  var sum = 0.0;
  var weight = 0.0;
  for (var y = -2; y <= 2; y++) {
    for (var x = -2; x <= 2; x++) {
      let q = clamp(px + vec2i(x, y), vec2i(0), size - vec2i(1));
      let h = textureLoad(gNormal, q, 0);
      if (h.w <= 0.0) {
        continue;
      }
      let w = exp(-abs(h.w - g.w) / tolerance(g.w)) * max(dot(h.xyz, g.xyz), 0.0);
      sum += textureLoad(aoRaw, q, 0).r * w;
      weight += w;
    }
  }
  return select(textureLoad(aoRaw, px, 0).r, sum / weight, weight > 1e-4);
}

// The history where this frame's view-space point P lay in the previous frame: (occlusion, frames), bilinear over
// the four texels around it, each counted only where its stored depth agrees with P's depth then; the frames are the
// fewest among the texels counted. (1, 0) when P was off screen or hidden there: the pixel starts again.
fn reprojected(P: vec3f, size: vec2i) -> vec2f {
  let clip = frame.reproject * vec4f(P, 1.0);
  if (clip.w <= 0.0) {
    return vec2f(1.0, 0.0);
  }
  let ndc = clip.xy / clip.w;
  let s = vec2f((ndc.x * 0.5 + 0.5) * frame.viewport.x, (0.5 - ndc.y * 0.5) * frame.viewport.y) - vec2f(0.5);
  let base = vec2i(floor(s));
  let f = s - floor(s);
  let depth = clip.w; // a perspective projection's w is the view depth
  var sum = 0.0;
  var weight = 0.0;
  var frames = 1e9;
  for (var k = 0; k < 4; k++) {
    let o = vec2i(k & 1, k >> 1u);
    let w = select(1.0 - f.x, f.x, o.x == 1) * select(1.0 - f.y, f.y, o.y == 1);
    let q = base + o;
    if (w <= 0.0 || any(q < vec2i(0)) || any(q >= size)) {
      continue;
    }
    let h = textureLoad(previous, q, 0);
    if (h.b <= 0.0 || abs(h.g - depth) > tolerance(depth)) {
      continue;
    }
    sum += h.r * w;
    weight += w;
    frames = min(frames, h.b);
  }
  if (weight < 1e-3) {
    return vec2f(1.0, 0.0);
  }
  return vec2f(sum / weight, frames);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let size = vec2i(textureDimensions(aoRaw));
  let g = textureLoad(gNormal, px, 0);
  if (g.w <= 0.0) {
    return vec4f(1.0, 0.0, 0.0, 1.0); // the background: unoccluded, no history
  }
  let value = smoothed(px, size, g);
  // frame.history.x: 0 still (this pixel's own history), 1 moved (reprojected), 2 started again (none).
  var history = vec2f(1.0, 0.0);
  if (frame.history.x > 1.5) {
    history = vec2f(1.0, 0.0);
  } else if (frame.history.x > 0.5) {
    history = reprojected(viewPosition(pos.xy, g.w), size);
    history.y = min(history.y, frame.history.y);
  } else {
    let h = textureLoad(previous, px, 0);
    history = vec2f(h.r, h.b);
  }
  // A pixel that has seen every frame since the view last started again takes the frame's weight, 1 / (frames + 1),
  // so a view that never moved accumulates exactly as before (its stored count stops at 1024, the frame's does not:
  // a still pixel at the cap with the frame past it is still one that has seen every frame); any other pixel weighs
  // by its own count.
  let seenAll = history.y == frame.history.z
    || (frame.history.x < 0.5 && history.y >= 1024.0 && frame.history.z >= 1024.0);
  let w = select(1.0 / (history.y + 1.0), frame.shade2.w, seenAll);
  return vec4f(mix(history.x, value, w), g.w, min(history.y + 1.0, 1024.0), 1.0);
}
