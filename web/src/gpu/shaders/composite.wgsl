// Turns the G-buffer and the accumulated occlusion into the final image: soft key and fill
// light, an illustration blend (colour shaded by occlusion only), under Engraving the hatching (`engrave`), depth fog
// and outlines; then,
// in the view only, the selection light around the selected atoms' silhouette, with the other atoms dimmed.
// The alpha marks the pixels the selection light drew (its inner rim, band or outer rim, at any strength) with 0, and
// every other pixel with 1: the last pass (smooth.wgsl) leaves the light's pixels as they are. The alpha is written
// only into the image that pass reads; drawn straight into an output (smoothing off), the composite writes colour only
// (gpu/renderer.ts's `composite(format, marked)`), so the output stays opaque. The canvas is opaque, so the alpha never
// shows.

@group(1) @binding(0) var gColor: texture_2d<f32>;
@group(1) @binding(1) var gNormal: texture_2d<f32>;
@group(1) @binding(2) var aoTex: texture_2d<f32>;
// The selection light's horizontal pass (written by `rows`): per pixel, the distance along its row to the nearest
// selected pixel within the light's reach, or FAR.
@group(1) @binding(3) var gRows: texture_2d<f32>;
// The selected translucent atoms' coverage (atom_glass.wgsl's `fsMark`: 1 where one is drawn in front of the opaque
// depth), read by `rowsMarked` only, the horizontal pass while some translucent atom drawn is selected.
@group(1) @binding(4) var gMarked: texture_2d<f32>;

// The pipeline's constants (gpu/renderer.ts's `composite`): whether the occlusion is read (off: none was drawn, every
// pixel is unoccluded and aoTex is never read) and whether the depth outline is sampled (off: never, whatever the
// frame's outline strength). Both on draw as before.
override OCCLUSION: bool = true;
override OUTLINE: bool = true;
// Whether the look hatches (Engraving: its `hatch`, `engrave` below); off for every other look, which then draws
// exactly as without it.
override HATCH: bool = false;

const NEIGHBOURS = array<vec2f, 8>(vec2f(1.0, 0.0), vec2f(-1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, -1.0),
                                   vec2f(0.7071, 0.7071), vec2f(-0.7071, 0.7071), vec2f(0.7071, -0.7071),
                                   vec2f(-0.7071, -0.7071));

// The outlines' ink (linear): the depth outline's colour, and the selection light's rims.
const INK = vec3f(0.015, 0.015, 0.02);

// The selection light's distance is exact over the whole disc, in two separable passes: `rows` finds the nearest
// selected pixel along each row, then the composite combines the rows above and below (d² = dx² + dy²).
const FAR = 10000.0;

// The G-buffer colour's alpha marks what a pixel shows: 0 a mesh, 16/255 a dash (DASH_MARK, the same value as
// dashes.wgsl's), 64/255 an unselected atom, 1 a selected atom; an opaque atom's cut face, while the front plane cuts,
// its atom's byte with bit 3 flipped (common.wgsl's isCut: 8, 72 or 247/255), and the ribbon and the surface an atom's
// with bit 5 flipped (its fades: 96 or 223/255), each read as an atom's by every other test here.
const DASH_MARK = 16.0 / 255.0;

// Whether a colour alpha is a dash's (the colour target is 8-bit, so the value comes back exactly).
fn isDash(mark: f32) -> bool {
  return abs(mark - DASH_MARK) < 0.5 / 255.0;
}

// Linear up to 0.75, then a smooth roll-off towards 1: light colours keep their shading instead of clipping.
fn shoulder(c: vec3f) -> vec3f {
  let a = 0.75;
  let over = max(c - vec3f(a), vec3f(0.0));
  return min(c, vec3f(a)) + (1.0 - a) * (vec3f(1.0) - exp(-over / (1.0 - a)));
}

// The engraving at pixel centre p (px) for a tone (the lit luminance of a white surface, 0 dark to about 1 lit) and
// the pixel's colour (linear): the paper washed by the colour (lightened toward white by `lighten`, the paper mixed
// toward it by `wash`), under three families of parallel ink lines fixed on the screen, `spacing` px apart, each at its
// angle and shifted across by its offset (Engraving's third lies between the first's lines: denser). A family's
// lines appear where the tone falls under its threshold and widen linearly to their full width over `ramp`; each line
// is anti-aliased (the share of the pixel's square across it that it covers), and the families cross, each covering
// what the others leave of the paper.
fn engrave(p: vec2f, tone: f32, albedo: vec3f) -> vec3f {
  let spacing = frame.hatch.x;
  let wash = mix(frame.paper.rgb, mix(albedo, vec3f(1.0), frame.hatch.w), frame.hatch.z);
  var bare = 1.0;
  for (var i = 0; i < 3; i++) {
    let width = frame.hatchAngle.w * spacing * clamp((frame.hatchTone[i] - tone) / frame.hatch.y, 0.0, 1.0);
    let a = frame.hatchAngle[i];
    let across = dot(p, vec2f(-sin(a), cos(a))) / spacing - frame.hatchShift[i];
    let d = abs(across - round(across)) * spacing;
    let cover = max(0.0, min(d + 0.5, 0.5 * width) - max(d - 0.5, -0.5 * width));
    bare *= 1.0 - cover;
  }
  return mix(frame.ink.rgb, wash, bare);
}

fn depthAt(p: vec2i, size: vec2i) -> f32 {
  let d = textureLoad(gNormal, clamp(p, vec2i(0), size - vec2i(1)), 0).w;
  return select(1e9, d, d > 0.0);
}

// Whether pixel p (inside the image) shows a selected atom: the G-buffer colour's alpha is its selection bit.
fn selectedAt(p: vec2i, size: vec2i) -> bool {
  return all(p >= vec2i(0)) && all(p < size) && textureLoad(gColor, p, 0).a > 0.5;
}

// The selection light's horizontal pass: the distance (px) along the row to the nearest selected pixel within the
// outer rim's reach, or FAR when there is none.
@fragment
fn rows(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let size = vec2i(textureDimensions(gColor));
  let reach = i32(floor(frame.marks.z));
  var best = FAR;
  for (var d = 0; d <= reach; d++) {
    if (selectedAt(px + vec2i(d, 0), size) || selectedAt(px - vec2i(d, 0), size)) {
      best = f32(d);
      break;
    }
  }
  return vec4f(best, 0.0, 0.0, 1.0);
}

// Whether pixel p (inside the image) shows a selected atom, opaque (its colour's selection bit) or translucent (its
// coverage in gMarked).
fn markedAt(p: vec2i, size: vec2i) -> bool {
  return selectedAt(p, size) || (all(p >= vec2i(0)) && all(p < size) && textureLoad(gMarked, p, 0).r > 0.5);
}

// `rows` with the selected translucent atoms too: the light goes around them as around the opaque ones.
@fragment
fn rowsMarked(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let size = vec2i(textureDimensions(gColor));
  let reach = i32(floor(frame.marks.z));
  var best = FAR;
  for (var d = 0; d <= reach; d++) {
    if (markedAt(px + vec2i(d, 0), size) || markedAt(px - vec2i(d, 0), size)) {
      best = f32(d);
      break;
    }
  }
  return vec4f(best, 0.0, 0.0, 1.0);
}

// The row distance the horizontal pass found at pixel p, or FAR outside the image.
fn rowAt(p: vec2i, size: vec2i) -> f32 {
  if (p.y < 0 || p.y >= size.y) {
    return FAR;
  }
  return textureLoad(gRows, p, 0).r;
}

// The distance (px) from pixel p to the nearest selected pixel within `reach`, or more than reach when none is:
// every pixel of the disc counts, the rows above and below p searched outward until they cannot come nearer.
fn nearestSelected(p: vec2i, size: vec2i, reach: f32) -> f32 {
  let n = i32(floor(reach));
  var best = FAR * FAR;
  for (var d = 0; d <= n; d++) {
    let dy = f32(d);
    if (dy * dy >= best) {
      break;
    }
    let dx = min(rowAt(p + vec2i(0, d), size), rowAt(p - vec2i(0, d), size));
    best = min(best, dx * dx + dy * dy);
  }
  return sqrt(best);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let px = vec2i(pos.xy);
  let size = vec2i(textureDimensions(gNormal));
  let g = textureLoad(gNormal, px, 0);
  var color = frame.background.rgb;
  if (g.w > 0.0) {
    let albedo = toLinear(textureLoad(gColor, px, 0).rgb);
    let n = normalize(g.xyz);
    let P = viewPosition(pos.xy, g.w);
    let V = normalize(-P);
    let L = normalize(frame.light.xyz);
    var ao = 1.0;
    if (OCCLUSION) {
      ao = textureLoad(aoTex, px, 0).r;
    }
    let wrap = max((dot(n, L) + 0.35) / 1.35, 0.0);
    let fill = max(dot(n, normalize(vec3f(-0.6, -0.25, 0.75))), 0.0) * 0.3;
    let H = normalize(L + V);
    let spec = pow(max(dot(n, H), 0.0), frame.shade.w) * frame.shade.z;
    // Occlusion darkens the ambient light fully and the key light mostly: crevices read as deep.
    let lit = albedo * (frame.shade.x * ao + frame.shade.y * (wrap + fill) * mix(1.0, ao, 0.8)) + vec3f(spec * ao);
    let flat = albedo * mix(0.45, 1.08, ao);
    color = shoulder(mix(lit, flat, frame.shade2.x) * frame.shade2.z);
    // A cut face (an opaque cap on the front plane, its colour's alpha marked: isCut, read only while the plane cuts):
    // flat in the atom's colour, unoccluded and without specular, SECTION_SHADE of the light its face toward the
    // viewer takes, so it reads as a section.
    let cut = isCut(textureLoad(gColor, px, 0).a);
    let section = mix(frame.shade.x + frame.shade.y * (wrap + fill), 1.08, frame.shade2.x) * SECTION_SHADE;
    if (cut) {
      color = shoulder(albedo * section * frame.shade2.z);
    }
    let luma = dot(color, vec3f(0.2126, 0.7152, 0.0722));
    color = mix(vec3f(luma), color, frame.shade2.y);
    // The engraving: the tone the same light gives a white surface sets the ink, the colour goes to the wash; a
    // dash keeps its colour. The fog and the selection's dimming then fall on the plate as on any look.
    if (HATCH && !isDash(textureLoad(gColor, px, 0).a)) {
      let light = frame.shade.x * ao + frame.shade.y * (wrap + fill) * mix(1.0, ao, 0.8) + spec * ao;
      var tone = shoulder(vec3f(mix(light, mix(0.45, 1.08, ao), frame.shade2.x) * frame.shade2.z)).x;
      if (cut) {
        tone = shoulder(vec3f(section * frame.shade2.z)).x;
      }
      color = engrave(pos.xy, tone, albedo);
    }
    // The fog, by the depth; in a look whose fog falls about the target (fog.w its distance, 0 in the others) by the
    // distance to it, on the ribbon and the surface only (fades): an atom, a dash or a lobe keeps its colour.
    let mark = textureLoad(gColor, px, 0).a;
    let span = max(frame.clip.y - frame.clip.x, 1e-3);
    let away = select(0.0, length(P + vec3f(0.0, 0.0, frame.fog.w)), fades(mark));
    let along = select((g.w - frame.clip.x) / span, away, frame.fog.w > 0.0);
    color = mix(color, frame.background.rgb, smoothstep(frame.fog.x, frame.fog.y, along) * frame.fog.z);
    // The selection light's dimming, after the lighting and before the rims: an unselected atom loses saturation
    // (mixed toward its luminance), then is mixed toward the background. Off unless some drawn atom is not selected.
    // Only what is unselected carries an alpha in between (a mesh's is 0, a dash's 16/255, a selected atom's 1).
    if (frame.dimming.z > 0.0 && mark > 0.125 && mark <= 0.5) {
      let grey = dot(color, vec3f(0.2126, 0.7152, 0.0722));
      color = mix(color, vec3f(grey), frame.dimming.x);
      color = mix(color, frame.background.rgb, frame.dimming.y);
    }
  }
  // A dash's pixel (its colour alpha DASH_MARK) gets no depth outline, so the interactions keep their colours;
  // geometry behind a dash keeps its own outline, and every other pixel is outlined as before. Without OUTLINE nothing
  // of it is sampled.
  if (OUTLINE) {
    let dash = g.w > 0.0 && isDash(textureLoad(gColor, px, 0).a);
    if (frame.outline.y > 0.0 && !dash) {
      // The outline falls on the far side of a depth break: a pixel is inked when a neighbour q lies in front of it
      // by more than the threshold plus the surface's own slope through it (depth(q') − depth, q' the opposite
      // neighbour), so a surface seen edge-on does not ink itself and a thin ribbon keeps its colour. Background
      // (depth 1e9) next to geometry is inked, so silhouettes keep their line just outside; a dash neighbour is not
      // counted, so dashes get no halo.
      let depth = select(1e9, g.w, g.w > 0.0);
      var edge = 0.0;
      for (var i = 0u; i < 8u; i++) {
        let offset = vec2i(round(NEIGHBOURS[i] * frame.outline.x));
        let q = clamp(px + offset, vec2i(0), size - vec2i(1));
        let dq = depthAt(q, size);
        let slope = max(0.0, depthAt(px - offset, size) - depth);
        let qDash = dq < 1e9 && isDash(textureLoad(gColor, q, 0).a);
        if (!qDash && depth - dq > frame.outline.z * dq + slope) {
          edge = 1.0;
        }
      }
      color = mix(color, INK, edge * frame.outline.y);
    }
  }
  // The selection light, outward from the selected silhouette: an ink rim, the band, and on a light background an
  // outer ink rim. Selected pixels keep their own shading; nothing is searched while the light is off. While it fades
  // in, the rims and band are mixed over the pixel by the light's strength. A pixel it draws gets the alpha 0. A
  // selected pixel is one the horizontal pass found at distance 0 (`rows` or `rowsMarked`: a selected translucent
  // atom's too, left for the translucent pass to draw over).
  var alpha = 1.0;
  if (frame.markColor.w > 0.0 && rowAt(px, size) > 0.0) {
    let lightBackground = dot(frame.background.rgb, vec3f(0.2126, 0.7152, 0.0722)) > frame.marks.w;
    let r = nearestSelected(px, size, select(frame.marks.y, frame.marks.z, lightBackground));
    let strength = frame.markColor.w;
    if (r <= frame.marks.x) {
      color = select(mix(color, INK, strength), INK, strength >= 1.0);
      alpha = 0.0;
    } else if (r <= frame.marks.y) {
      color = select(mix(color, frame.markColor.rgb, strength), frame.markColor.rgb, strength >= 1.0);
      alpha = 0.0;
    } else if (r <= frame.marks.z && lightBackground) {
      color = select(mix(color, INK, strength), INK, strength >= 1.0);
      alpha = 0.0;
    }
  }
  return vec4f(toSrgb(color), alpha);
}
