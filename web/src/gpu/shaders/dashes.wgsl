// The engine's interactions, the measures and the overlaps as rows of small balls, and the periodic box's edges as dashed
// cylinders, ray-traced like the atoms and the bonds: each segment in its type's colour, its balls or its dashes placed
// along it from its A end (so they keep their place as the camera moves).
// Written into the G-buffer as the bonds are, lit, with a colour alpha of their own, DASH_MARK (16/255): never selected
// (the selection light tests alpha > 0.5), never dimmed (the dimming tests alpha in (0.125, 0.5]), and told apart by
// the composite, whose depth outline puts no ink on a dash. The colour alpha's meanings: 0 a mesh, 16/255 a dash,
// 64/255 an unselected atom, 1 a selected atom. With the front plane set, whatever lies before the near plane is cut
// away, with no cap.

struct Dash {
  a: vec3f,
  color: u32,   // sRGB bytes: red, green, blue
  b: vec3f,
  dots: u32,    // its balls, one at each end and the others evenly between; 0: dashes
};

@group(1) @binding(0) var<storage, read> dashes: array<Dash>;

const DOT_RADIUS = 0.055; // Å
const DASH_RADIUS = 0.07; // Å
const DASH_ON = 0.25;     // Å of each dash
const DASH_PERIOD = 0.43; // Å: a dash and its gap (0.18)
// The dashes' colour alpha: the same value as composite.wgsl's DASH_MARK.
const DASH_MARK = 16.0 / 255.0;

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) @interpolate(flat) start: vec3f,
  @location(2) @interpolate(flat) axis: vec4f,   // unit axis, length
  @location(3) @interpolate(flat) color: u32,
  @location(4) @interpolate(flat) dots: u32,
};

// The corner v of a quad that covers the row of balls from a to b, seen from any side, end-on too: the two ends as seen,
// at the depth of its middle, with the nearer's ball about each.
fn rowProxy(a: vec3f, b: vec3f, v: u32) -> vec3f {
  let depth = -(a.z + b.z) * 0.5;
  let pa = a.xy * (depth / -a.z);
  let pb = b.xy * (depth / -b.z);
  let apart = length(pb - pa);
  var along = vec2f(1.0, 0.0);
  if (apart > 1e-5) {
    along = (pb - pa) / apart;
  }
  let r = DOT_RADIUS * 1.5 * depth / min(-a.z, -b.z);
  let corner = CORNERS[v];
  let end = select(pa, pb, corner.y > 0.0);
  return vec3f(end + along * (corner.y * r) + vec2f(-along.y, along.x) * (corner.x * r), -depth);
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  var out: VOut;
  let dash = dashes[i];
  let r = select(DASH_RADIUS, DOT_RADIUS, dash.dots > 0u);
  let a = (frame.view * vec4f(dash.a, 1.0)).xyz;
  let b = (frame.view * vec4f(dash.b, 1.0)).xyz;
  let len = length(b - a);
  let near = frame.clip.x;
  let cut = cutting();
  // Without the plane, a segment with an end before the near plane is dropped; with it, only one wholly before it.
  let before = select(max(a.z, b.z) > -near, min(a.z, b.z) - r > -near, cut);
  if (len < 1e-4 || before) {
    out.position = hidden();
    return out;
  }
  let u = (b - a) / len;
  var p: vec3f;
  if (cut) {
    // The quad covers the segment's box cut to the near plane, as the bonds' does.
    p = planeProxy(min(a, b) - vec3f(r), max(a, b) + vec3f(r), v);
  } else if (dash.dots > 0u) {
    p = rowProxy(a, b, v);
  } else {
    let mid = (a + b) * 0.5;
    let toCam = normalize(-mid);
    var side = cross(u, toCam);
    if (length(side) < 1e-4) {
      side = cross(u, vec3f(0.0, 1.0, 0.0));
    }
    side = normalize(side);
    let corner = CORNERS[v];
    p = mid + u * (corner.y * (len * 0.5 + r)) + side * (corner.x * r * 1.5) + toCam * r;
  }
  out.position = frame.proj * vec4f(p, 1.0);
  out.viewPos = p;
  out.start = a;
  out.axis = vec4f(u, len);
  out.color = dash.color;
  out.dots = dash.dots;
  return out;
}

// Where the ray along d first meets the row's balls: how far along it, and the ball's place on the axis; below 0 for none.
fn dotHit(d: vec3f, start: vec3f, axis: vec4f, dots: u32) -> vec2f {
  let u = axis.xyz;
  let last = f32(dots - 1u);
  let gap = axis.w / last;
  let along = dot(d, u);
  let back = dot(start, u);
  // The piece of the ray within a ball's radius of the axis's line, as places along the axis: all of it for a ray along it.
  let dd = d - along * u;
  let oo = back * u - start;
  let qa = dot(dd, dd);
  var lo = 0.0;
  var hi = axis.w;
  if (qa > 1e-8) {
    let middle = -dot(dd, oo) / qa;
    let off = oo + dd * middle;
    let h = DOT_RADIUS * DOT_RADIUS - dot(off, off);
    if (h < 0.0) {
      return vec2f(-1.0, 0.0);
    }
    let half = abs(along) * sqrt(h / qa) + DOT_RADIUS;
    lo = middle * along - back - half;
    hi = middle * along - back + half;
  }
  let first = clamp(ceil(lo / gap), 0.0, last + 1.0);
  let end = clamp(floor(hi / gap), -1.0, last);
  let count = i32(end - first) + 1;
  for (var k = 0; k < count; k++) {
    // The nearest first: the balls are apart, in the ray's order along the axis.
    let s = select(end - f32(k), first + f32(k), along > 0.0) * gap;
    let center = start + s * u;
    let mid = dot(d, center);
    let off = center - mid * d;
    let h = DOT_RADIUS * DOT_RADIUS - dot(off, off);
    if (h < 0.0) {
      continue;
    }
    let t = mid - sqrt(h);
    // With the plane, what lies before it is cut away: the next ball is seen.
    if (t <= 0.0 || (cutting() && t * d.z > -frame.clip.x)) {
      continue;
    }
    return vec2f(t, s);
  }
  return vec2f(-1.0, 0.0);
}

@fragment
fn fs(in: VOut) -> GOut {
  let d = normalize(in.viewPos);
  let u = in.axis.xyz;
  let r = DASH_RADIUS;
  var out: GOut;
  var t: f32;
  var s: f32;
  if (in.dots > 1u) {
    let found = dotHit(d, in.start, in.axis, in.dots);
    if (found.x < 0.0) {
      discard;
    }
    t = found.x;
    s = found.y;
  } else {
    let oc = -in.start;
    let dd = d - dot(d, u) * u;
    let oo = oc - dot(oc, u) * u;
    let qa = dot(dd, dd);
    let qb = 2.0 * dot(dd, oo);
    let qc = dot(oo, oo) - r * r;
    let h = qb * qb - 4.0 * qa * qc;
    if (h < 0.0 || qa < 1e-8) {
      discard;
    }
    t = (-qb - sqrt(h)) / (2.0 * qa);
    // With the plane, what lies before it is cut away: no cap.
    if (cutting() && t * d.z > -frame.clip.x) {
      discard;
    }
    s = dot(d * t - in.start, u);
    if (s < 0.0 || s > in.axis.w) {
      discard;
    }
    // The gaps: past each dash's 0.25 Å, counted from the A end.
    if (s - floor(s / DASH_PERIOD) * DASH_PERIOD > DASH_ON) {
      discard;
    }
  }
  let hit = d * t;
  let clip = frame.proj * vec4f(hit, 1.0);
  out.depth = clip.z / clip.w;
  if (out.depth < 0.0) {
    discard;
  }
  out.color = vec4f(unpack4x8unorm(in.color).rgb, DASH_MARK); // alpha: a dash's, never selected nor dimmed
  out.normal = vec4f(normalize((hit - in.start) - s * u), -hit.z);
  return out;
}
