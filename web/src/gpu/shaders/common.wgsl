// Shared by every render pass: the per-frame uniforms and small helpers.

struct Frame {
  view: mat4x4f,
  proj: mat4x4f,
  invProj: mat4x4f,
  viewport: vec4f,   // width, height, 1/width, 1/height (pixels)
  light: vec4f,      // view-space direction towards the key light
  ao: vec4f,         // radius (Å), intensity, bias (Å), seed
  outline: vec4f,    // width (px), strength, relative depth step, unused
  fog: vec4f,        // start, end (fractions of the depth range), amount, 0; in a look whose fog falls about the target,
                     // start and end by the distance to it (Å), amount, the target's distance (core/figure.ts's fogUniform)
  shade: vec4f,      // ambient, diffuse, specular, shininess
  shade2: vec4f,     // flatness, saturation, exposure, accumulation weight
  clip: vec4f,       // near, far (view depths), 1 when the front plane cuts at near (else 0), unused
  background: vec4f, // linear rgb, unused
  marks: vec4f,      // the selection light: inner rim, band and outer rim (px from the selection), luminance threshold
  markColor: vec4f,  // the band's linear rgb; the light's strength (0..1, fading in) when drawn, else 0
  dimming: vec4f,    // unselected atoms: toward their luminance, toward the background (0..1); 1 when dimmed, unused
  history: vec4f,    // the occlusion's history: mode (0 still, 1 moved, 2 reset), most frames kept while moving,
                     // frames since the view last started again or moved, unused
  reproject: mat4x4f, // this frame's view space -> the previous frame's clip space (identity unless moved)
  // The engraving's hatching (core/figure.ts's Hatch, `hatchUniform`; read by the composite under HATCH only):
  hatch: vec4f,       // spacing (px, scaled with the frame's height), ramp, wash, lighten
  hatchTone: vec4f,   // the three families' thresholds, 1 when the look hatches
  hatchAngle: vec4f,  // the three families' angles (radians, on the screen), a line's full width (of the spacing)
  ink: vec4f,         // the ink, linear rgb, unused
  paper: vec4f,       // the paper under the wash, linear rgb, unused
  hatchShift: vec4f,  // the three families' offsets across (fractions of the spacing), unused
};

@group(0) @binding(0) var<uniform> frame: Frame;

// The G-buffer every geometry pass writes: albedo (its alpha 1 on a selected atom, else 0), view-space normal with
// linear depth, depth.
struct GOut {
  @location(0) color: vec4f,
  @location(1) normal: vec4f,
  @builtin(frag_depth) depth: f32,
};

// Where an atom's or a bond's impostor meets a fragment's ray (spheres.wgsl's and cylinders.wgsl's `hitOf`): the
// view-space point, its normal, its depth (the depth buffer's; on a cap its power distance's, cutDepth) and linear
// depth (−z), the packed colour there, whether it is a cap on the front plane (the opaque pass marks its colour,
// `fs`: cutMark; the translucent atoms give it CAP_DEPTH: atom_glass.wgsl's glassDepth), and whether of a rod of glass.
struct Hit {
  point: vec3f,
  normal: vec3f,
  depth: f32,
  linear: f32,
  color: u32,
  capped: bool,
  rod: bool,
};

// A packed colour with this opacity (0..1) as its alpha byte, in place of the selection's.
fn withOpacity(color: u32, opacity: f32) -> u32 {
  return (color & 0x00ffffffu) | (u32(round(clamp(opacity, 0.0, 1.0) * 255.0)) << 24u);
}

const CORNERS = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0),
                                vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));

fn hidden() -> vec4f {
  return vec4f(2.0, 2.0, 2.0, 1.0); // outside the clip volume: the primitive is dropped
}

// Whether the front clipping plane is set: impostors are then cut at the near plane (view z = -near), with flat caps.
fn cutting() -> bool {
  return frame.clip.z > 0.5;
}

// The opaque atoms' faces cut by the front plane (gpu/atom_batch.ts's CUT_DEPTH, SECTION_SHADE and
// cutDepth, the same values). A cap's depth is not its point's projection, which rounds from pixel to pixel around the
// plane's depth 0, so that where caps overlap the depth test kept one or the other by turns (dots on the cut face),
// but its point's power distance to its atom or bond (spheres.wgsl's and cylinders.wgsl's `hitOf`), mapped into
// (0, CUT_DEPTH]: the depth test then keeps, at every pixel, the cap the point lies deepest in, and neighbouring
// spheres' faces meet along straight lines (their circles' radical lines), a true cross-section. CUT_DEPTH is under
// the translucent caps' CAP_DEPTH (gpu/atom_glass.ts), so an opaque cap stays in front of them.
const CUT_DEPTH: f32 = 1e-6;
// A cut face's shade: the share of the light a face toward the viewer takes (unoccluded, no specular) it is drawn in
// (composite.wgsl), a little darker than the sphere's lit front, so it reads as a section.
const SECTION_SHADE: f32 = 0.8;
// The cut face's mark (gpu/atom_batch.ts's CUT_BIT, cutMark and isCutMark, the same rule): bit 3 of the G-buffer
// colour's alpha byte. Every alpha byte a pass writes there has bit 3 equal to bit 7, the selection's (0 a mesh or an
// atom while none is selected, 16 a dash, 64 an unselected atom, 255 a selected one, 96 and 223 the ribbon's and the
// surface's: FADE_BIT); `fs` (the opaque atoms' pass only) flips it on a cap alone (8, 72, 247: the colour target is
// 8-bit, so the byte comes back exactly), which keeps it as selected, dimmed or neither as its atom. No other fragment
// can carry it, whatever its normal or depth; the normal a cap writes is the plane's, (0, 0, 1), unit as every other,
// so the occlusion and its smoothing read it as before and never the mark.
const CUT_BIT: u32 = 8u;

// A cap's depth from its point's power distance (the squared distance to the atom's centre, or a bond's axis, less
// the radius squared: under 0 inside): rising with it, from 0 deep inside to CUT_DEPTH on the cap's rim.
fn cutDepth(power: f32) -> f32 {
  return CUT_DEPTH / (1.0 - min(power, 0.0));
}

// A packed colour (RGBA8) with the cut face's mark: its alpha byte's bit 3 flipped.
fn cutMark(color: u32) -> u32 {
  return color ^ (CUT_BIT << 24u);
}

// Whether a G-buffer colour's alpha (0..1) marks a cut face: only while the front plane cuts, its byte's bit 3
// unlike its bit 7. The one predicate every reader of the mark uses (composite.wgsl).
fn isCut(mark: f32) -> bool {
  let m = u32(round(mark * 255.0));
  return cutting() && ((m ^ (m >> 4u)) & CUT_BIT) != 0u;
}

// The mark of what a fog about the target falls on, the ribbon and the surface: bit 5 of the same byte, which every
// other byte written there (0, 16, 64, 255 and the cut faces') has equal to bit 7. Their opaque fragments write it
// flipped: 96 unselected, 223 selected, read as 64 and 255 by every other test.
const FADE_BIT: u32 = 32u;

// A packed colour (RGBA8) with that mark: its alpha byte's bit 5 flipped.
fn fadeMark(color: u32) -> u32 {
  return color ^ (FADE_BIT << 24u);
}

// Whether a G-buffer colour's alpha (0..1) is the ribbon's or the surface's: its byte's bit 5 unlike its bit 7.
fn fades(mark: f32) -> bool {
  let m = u32(round(mark * 255.0));
  return ((m ^ (m >> 2u)) & FADE_BIT) != 0u;
}

// With the front plane: corner v of a quad lying just beyond the near plane that covers, seen from the eye, the
// view-space box lo..hi cut to the near plane (hi.z is taken no nearer than -near; lo.z must lie beyond it). Every
// corner of the cut box lies before the eye, so its projection onto the plane is exact, and so is the quad's cover of
// whatever the box holds there, however close to the eye it reaches and from whatever side it is seen.
fn planeProxy(lo: vec3f, hi: vec3f, v: u32) -> vec3f {
  let near = frame.clip.x;
  let zp = -near * 1.0001;
  let top = min(hi.z, -near);
  var mn = vec2f(1e30, 1e30);
  var mx = vec2f(-1e30, -1e30);
  for (var k = 0u; k < 8u; k++) {
    let c = vec3f(select(lo.x, hi.x, (k & 1u) != 0u), select(lo.y, hi.y, (k & 2u) != 0u),
                  select(lo.z, top, (k & 4u) != 0u));
    let q = c.xy * (zp / c.z);
    mn = min(mn, q);
    mx = max(mx, q);
  }
  return vec3f(mix(mn, mx, CORNERS[v] * 0.5 + 0.5), zp);
}

fn toLinear(c: vec3f) -> vec3f {
  return pow(max(c, vec3f(0.0)), vec3f(2.2));
}

fn toSrgb(c: vec3f) -> vec3f {
  return pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
}

// The view-space point at linear depth `depth` under pixel `p` (pixel coordinates).
fn viewPosition(p: vec2f, depth: f32) -> vec3f {
  let ndc = vec2f(p.x * frame.viewport.z * 2.0 - 1.0, 1.0 - p.y * frame.viewport.w * 2.0);
  let far = frame.invProj * vec4f(ndc, 1.0, 1.0);
  let dir = far.xyz / far.w;
  return dir * (depth / -dir.z);
}

// A full-screen triangle for the image passes.
@vertex
fn fullscreen(@builtin(vertex_index) v: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((v << 1u) & 2u), f32(v & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
