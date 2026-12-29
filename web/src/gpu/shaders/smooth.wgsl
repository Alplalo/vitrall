// The last pass: smooths the stair-steps along the image's edges. Where a pixel and its four neighbours span a
// luminance step, it averages the image along the edge, never across it, so silhouettes, outlines and colour
// boundaries lose their jagged pixels and keep their contrast; elsewhere a pixel passes through unchanged. The edge
// runs perpendicular to the main axis of the luminance's structure tensor over the 3×3 around the pixel (that axis is
// the gradient's), so a line one pixel wide (an outline) is followed along its length rather than blurred across it.
// A pixel the selection light drew (the composite's alpha 0) passes through unchanged, so the light's band and rims
// stay crisp.

@group(1) @binding(0) var image: texture_2d<f32>;

// A pixel is on an edge when it and its four neighbours span at least this much luminance (sRGB, 0 to 1), or this
// fraction of the brightest of them, whichever is larger.
const EDGE_MIN = 0.05;
const EDGE_RELATIVE = 0.1;
// How far along the edge (pixels) the inner and the outer pair of samples lie.
const INNER = 0.33;
const OUTER = 1.0;

fn pixel(p: vec2i, size: vec2i) -> vec3f {
  return textureLoad(image, clamp(p, vec2i(0), size - vec2i(1)), 0).rgb;
}

fn luma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.299, 0.587, 0.114));
}

// The image at p (pixels; a pixel's centre at k + 0.5), interpolated bilinearly between the four nearest pixels.
fn between(p: vec2f, size: vec2i) -> vec3f {
  let s = p - vec2f(0.5);
  let b = vec2i(floor(s));
  let f = s - floor(s);
  let top = mix(pixel(b, size), pixel(b + vec2i(1, 0), size), f.x);
  let bottom = mix(pixel(b + vec2i(0, 1), size), pixel(b + vec2i(1, 1), size), f.x);
  return mix(top, bottom, f.y);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let size = vec2i(textureDimensions(image));
  let here = textureLoad(image, px, 0);
  let c = here.rgb;
  if (here.a < 0.5) {
    return vec4f(c, 1.0); // the selection light's band or rim
  }
  let m = luma(c);
  let north = luma(pixel(px + vec2i(0, -1), size));
  let south = luma(pixel(px + vec2i(0, 1), size));
  let west = luma(pixel(px + vec2i(-1, 0), size));
  let east = luma(pixel(px + vec2i(1, 0), size));
  let lo = min(m, min(min(north, south), min(west, east)));
  let hi = max(m, max(max(north, south), max(west, east)));
  if (hi - lo < max(EDGE_MIN, EDGE_RELATIVE * hi)) {
    return vec4f(c, 1.0);
  }
  // The luminance over the 5×5 around px: the 3×3's central differences reach one pixel further.
  var l: array<f32, 25>;
  for (var j = 0; j < 5; j++) {
    for (var i = 0; i < 5; i++) {
      l[j * 5 + i] = luma(pixel(px + vec2i(i - 2, j - 2), size));
    }
  }
  // The structure tensor over the 3×3: its main axis is the gradient's; the edge runs across it.
  var jxx = 0.0;
  var jyy = 0.0;
  var jxy = 0.0;
  for (var j = 1; j <= 3; j++) {
    for (var i = 1; i <= 3; i++) {
      let gx = (l[j * 5 + i + 1] - l[j * 5 + i - 1]) * 0.5;
      let gy = (l[(j + 1) * 5 + i] - l[(j - 1) * 5 + i]) * 0.5;
      jxx += gx * gx;
      jyy += gy * gy;
      jxy += gx * gy;
    }
  }
  let a = jxx - jyy;
  let b = 2.0 * jxy;
  if (a * a + b * b < 1e-12) {
    return vec4f(c, 1.0); // no direction: a lone dot, or a cross
  }
  let theta = 0.5 * atan2(b, a);
  let along = vec2f(-sin(theta), cos(theta));
  let inner = (between(pos.xy + along * INNER, size) + between(pos.xy - along * INNER, size)) * 0.5;
  let outer = (between(pos.xy + along * OUTER, size) + between(pos.xy - along * OUTER, size)) * 0.5;
  // The outer pair counts while the result stays within the neighbourhood's luminance; beyond, it reached past the
  // edge's end into something else, and the inner pair alone is taken.
  let wide = (inner + outer) * 0.5;
  let lw = luma(wide);
  return vec4f(select(wide, inner, lw < lo || lw > hi), 1.0);
}
