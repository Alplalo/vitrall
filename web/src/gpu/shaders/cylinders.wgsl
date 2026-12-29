// Bonds as exact cylinders, each half in the colour of its atom; ray-traced like the spheres.
// A bond's radius is the smaller stick radius of its two atoms; it is not drawn when that is 0 or either atom is hidden.
// With the front plane set, a cylinder is cut at the near plane as the spheres are: a flat cap on the plane, facing
// the viewer, where the plane passes through the solid bond; nothing where all of it lies before the plane.
// `vs` and `fs` draw every bond into the G-buffer. While some atom is translucent (gpu/atom_glass.ts), each half takes
// its own atom's opacity, as its colour: `vsSolid` with `fs` draws the opaque halves only, and `vsGlass` the
// translucent ones for gpu/shaders/atom_glass.wgsl (each colour's alpha its atom's opacity), both reading the atoms'
// opacities, which `vs` and `fs` never read.
// A partial bond is drawn dashed: each of its dashes is an entry of its own among the bonds (gpu/partial_bonds.ts), a
// closed cylinder as thick as a whole bond there, wholly of the atom of the half it lies on.
// A metal's bond (ROD) is a rod of glass: thinner, never opaque (`opacitiesOf`), so the translucent pass alone draws it,
// whole, its colour going from one atom's to the other's (`colorAt`).

@group(1) @binding(0) var<storage, read> atoms: array<vec4f>;
@group(1) @binding(1) var<storage, read> colors: array<u32>;
@group(1) @binding(2) var<storage, read> bonds: array<vec2u>; // two atoms, with DASH_BITS and ASKED_BIT above them
@group(1) @binding(3) var<storage, read> sticks: array<f32>; // the stick radius of each atom (Å); 0 when it has none
@group(1) @binding(4) var<storage, read> opacities: array<f32>; // per atom, 0..1 (1 opaque): the variants' only

// Å: more than the longest pair the rule of distance can give (two caesiums, 1.15 × 4.88 = 5.61 Å), so that every pair
// `bonds` counts is drawn. Longer ones are not: bonds torn across a periodic box, as long as the box, or broken data.
// Those the person put by hand (ASKED_BIT) are, however long.
const LONGEST_BOND = 6.0;

// A partial bond's dashes and the gaps between them (Å), and how many lie on each half (gpu/partial_bonds.ts's DASHES
// is both halves').
const DASH: f32 = 0.15;
const DASH_GAP: f32 = 0.12;
const DASHES_A_HALF: f32 = 7.0;
const DASH_BITS: u32 = 28u; // an entry's dash number, 0 for a whole bond, lies above its first atom's index
const ASKED_BIT: u32 = 31u; // set above its second atom's index when the person put the bond by hand

// A rod of glass (gpu/partial_bonds.ts's ROD, the others gpu/atom_glass.ts's): its number where a dash has its own, its
// radius and its opacity for a stick's and its atoms', and the share of its length at each end in that atom's colour.
const ROD: u32 = 15u;
const ROD_RADIUS: f32 = 0.6;
const ROD_OPACITY: f32 = 0.45;
const ROD_END: f32 = 0.25;

struct VOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) @interpolate(flat) start: vec3f,
  @location(2) @interpolate(flat) axis: vec4f,   // unit axis, length
  @location(3) @interpolate(flat) colors: vec2u,
  @location(4) @interpolate(flat) radius: f32,
  @location(5) @interpolate(flat) number: u32,   // 0 for a whole bond, ROD, or a dash's, whose flat ends are drawn
};

// The two atoms of entry i.
fn atomsOf(i: u32) -> vec2u {
  return bonds[i] & vec2u((1u << DASH_BITS) - 1u, (1u << ASKED_BIT) - 1u);
}

// Whether an entry of this number is a dash: neither a whole stick nor a rod.
fn isDash(number: u32) -> bool {
  return number != 0u && number != ROD;
}

// The atoms that own the first and the second half of entry i: a whole bond's two; for a dash, twice the one whose half
// it lies on, the first atom's dashes having the odd numbers.
fn halvesOf(i: u32) -> vec2u {
  let pair = atomsOf(i);
  let dash = bonds[i].x >> DASH_BITS;
  if (!isDash(dash)) {
    return pair;
  }
  return vec2u(select(pair.y, pair.x, (dash & 1u) == 1u));
}

// How far from the middle of a partial bond its dash of this number starts and ends (Å), towards its atom, `reach` away:
// a gap lies in the middle. A dash is cut at the atom, and one that would start beyond it has no length; when all seven
// end short of the atom, they and the gaps are stretched alike to reach it.
fn dashSpan(dash: u32, reach: f32) -> vec2f {
  let start = 0.5 * DASH_GAP + f32((dash - 1u) / 2u) * (DASH + DASH_GAP);
  let stretch = max(1.0, reach / (DASHES_A_HALF * (DASH + DASH_GAP) - 0.5 * DASH_GAP));
  return min(vec2f(start, start + DASH) * stretch, vec2f(reach));
}

// The opacities of the halves of entry i: each its own atom's; of a rod, both ROD_OPACITY times the lesser of its atoms'.
fn opacitiesOf(i: u32) -> vec2f {
  let pair = halvesOf(i);
  let own = vec2f(opacities[pair.x], opacities[pair.y]);
  return select(own, vec2f(ROD_OPACITY * min(own.x, own.y)), (bonds[i].x >> DASH_BITS) == ROD);
}

// Corner v of entry i's quad (a whole bond's, a dash's or a rod's), or a hidden one where it is not drawn.
fn bondVertex(v: u32, i: u32) -> VOut {
  var out: VOut;
  let pair = atomsOf(i);
  let dash = bonds[i].x >> DASH_BITS;
  let asked = (bonds[i].y >> ASKED_BIT) == 1u;
  let A = atoms[pair.x];
  let B = atoms[pair.y];
  // The thinner of its two atoms' sticks.
  let r = min(sticks[pair.x], sticks[pair.y]) * select(1.0, ROD_RADIUS, dash == ROD);
  var a = (frame.view * vec4f(A.xyz, 1.0)).xyz;
  var b = (frame.view * vec4f(B.xyz, 1.0)).xyz;
  var len = length(b - a);
  if (A.w <= 0.0 || B.w <= 0.0 || r <= 0.0 || len < 1e-4 || (len > LONGEST_BOND && !asked)) {
    out.position = hidden();
    return out;
  }
  let u = (b - a) / len;
  if (isDash(dash)) {
    let span = dashSpan(dash, len * 0.5);
    if (span.x >= span.y) {
      out.position = hidden();
      return out;
    }
    let middle = (a + b) * 0.5;
    let first = (dash & 1u) == 1u;
    a = middle + u * select(span.x, -span.y, first);
    b = middle + u * select(span.y, -span.x, first);
    len = span.y - span.x;
  }
  let near = frame.clip.x;
  let cut = cutting();
  // Without the plane, a bond with an end before the near plane is dropped; with it, only one wholly before it.
  if (select(max(a.z, b.z) > -near, min(a.z, b.z) - r > -near, cut)) {
    out.position = hidden();
    return out;
  }
  var p: vec3f;
  if (cut || dash != 0u || asked) {
    // The quad covers the bond's box cut to the near plane: seen end-on, a cut bond's cap is covered too. Without the
    // plane, so are a dash, a rod and a bond put by hand, however long, wherever in the picture and from whatever side.
    p = planeProxy(min(a, b) - vec3f(r), max(a, b) + vec3f(r), v);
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
  let own = halvesOf(i);
  out.colors = vec2u(colors[own.x], colors[own.y]);
  out.radius = r;
  out.number = dash;
  return out;
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  return bondVertex(v, i);
}

// The bond's packed colour this far along it (Å): that of the half there; a rod's goes from one end's to the other's.
fn colorAt(in: VOut, along: f32) -> u32 {
  if (in.number == ROD) {
    let far = smoothstep(ROD_END, 1.0 - ROD_END, along / in.axis.w);
    return pack4x8unorm(mix(unpack4x8unorm(in.colors.x), unpack4x8unorm(in.colors.y), far));
  }
  return select(in.colors.y, in.colors.x, along < in.axis.w * 0.5);
}

// Where the fragment's ray meets the bond (or its cap on the near plane), in the colour of the bond there (`colorAt`);
// discarded where it does not.
fn hitOf(in: VOut) -> Hit {
  let d = normalize(in.viewPos);
  let u = in.axis.xyz;
  let r = in.radius;
  var out: Hit;
  out.rod = in.number == ROD;
  let near = frame.clip.x;
  if (cutting()) {
    // Where the ray meets the plane inside the solid bond, all before is cut away: the cap, on the plane. This holds
    // for a ray along the axis as for any other.
    let onPlane = d * (-near / d.z);
    let along = dot(onPlane - in.start, u);
    let across = (onPlane - in.start) - along * u;
    if (along >= 0.0 && along <= in.axis.w && dot(across, across) <= r * r) {
      // A cut face's depth: its point's power distance to the bond's axis (common.wgsl's cutDepth).
      out.depth = cutDepth(dot(across, across) - r * r);
      out.color = colorAt(in, along);
      out.point = onPlane;
      out.normal = vec3f(0.0, 0.0, 1.0);
      out.linear = near;
      out.capped = true;
      return out;
    }
  }
  if (isDash(in.number)) {
    // The flat end turned to the eye: a ray that crosses it within the radius enters the dash there, not by its side.
    let along = dot(d, u);
    let end = select(in.axis.w, 0.0, along > 0.0);
    let face = d * ((end + dot(in.start, u)) / select(along, 1.0, abs(along) < 1e-6));
    let off = face - in.start - end * u;
    if (abs(along) >= 1e-6 && dot(off, off) <= r * r) {
      if (face.z > -near) {
        discard; // before the plane, and the ray does not meet the plane inside the dash
      }
      let there = frame.proj * vec4f(face, 1.0);
      out.depth = there.z / there.w;
      out.color = in.colors.x;
      out.point = face;
      out.normal = select(u, -u, along > 0.0);
      out.linear = -face.z;
      out.capped = false;
      return out;
    }
  }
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
  let t = (-qb - sqrt(h)) / (2.0 * qa);
  let hit = d * t;
  // With the plane, a front before it whose ray does not meet the plane inside the bond shows nothing: what lies
  // beyond, the open end, is the atom's sphere's to draw.
  if (cutting() && hit.z > -near) {
    discard;
  }
  let s = dot(hit - in.start, u);
  if (s < 0.0 || s > in.axis.w) {
    discard;
  }
  let clip = frame.proj * vec4f(hit, 1.0);
  out.depth = clip.z / clip.w;
  if (out.depth < 0.0) {
    discard;
  }
  out.color = colorAt(in, s);
  out.point = hit;
  out.normal = normalize((hit - in.start) - s * u);
  out.linear = -hit.z;
  out.capped = false;
  return out;
}

@fragment
fn fs(in: VOut) -> GOut {
  let hit = hitOf(in);
  var out: GOut;
  out.depth = hit.depth;
  out.color = unpack4x8unorm(hit.color); // alpha: the selection bit of the half's atom
  out.normal = vec4f(hit.normal, hit.linear);
  if (hit.capped) {
    // A cut face: its colour marked (common.wgsl's cutMark) for the composite's section shade, its normal the
    // plane's, at the plane's own linear depth.
    out.color = unpack4x8unorm(cutMark(hit.color));
    out.normal = vec4f(hit.normal, frame.clip.x);
  }
  return out;
}

// The bond cut to the halves kept (the first, at `start`, and the second): both, the bond as it is; one, the bond
// from its end to the middle in that half's colour; none, hidden. `fs` and `hitOf` then draw exactly that half.
fn halves(bond: VOut, first: bool, second: bool) -> VOut {
  var out = bond;
  if (!first && !second) {
    out.position = hidden();
  } else if (!second) {
    out.axis = vec4f(bond.axis.xyz, bond.axis.w * 0.5);
    out.colors = vec2u(bond.colors.x, bond.colors.x);
  } else if (!first) {
    out.start = bond.start + bond.axis.xyz * bond.axis.w;
    out.axis = vec4f(-bond.axis.xyz, bond.axis.w * 0.5);
    out.colors = vec2u(bond.colors.y, bond.colors.y);
  }
  return out;
}

// The halves of opaque atoms only (opacity 1), as `vs` draws them; never a rod.
@vertex
fn vsSolid(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  let own = opacitiesOf(i);
  return halves(bondVertex(v, i), own.x >= 1.0, own.y >= 1.0);
}

// The translucent halves (opacity under 1; a rod's always) of selected atoms only (the selection's alpha 255), their
// colours as they are: their coverage for the selection light (atom_glass.wgsl's `fsMark`).
@vertex
fn vsMark(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VOut {
  let pair = halvesOf(i);
  let own = opacitiesOf(i);
  let a = own.x < 1.0 && (colors[pair.x] >> 24u) >= 128u;
  let b = own.y < 1.0 && (colors[pair.y] >> 24u) >= 128u;
  return halves(bondVertex(v, i), a, b);
}

// `vsGlass`'s output: VOut's, and the bond's fragment id (gpu/atom_glass.ts's fragmentId) at a location VOut leaves
// free, which atom_glass.wgsl reads beside VOut.
struct GlassVOut {
  @builtin(position) position: vec4f,
  @location(0) viewPos: vec3f,
  @location(1) @interpolate(flat) start: vec3f,
  @location(2) @interpolate(flat) axis: vec4f,
  @location(3) @interpolate(flat) colors: vec2u,
  @location(4) @interpolate(flat) radius: f32,
  @location(5) @interpolate(flat) number: u32,
  @location(7) @interpolate(flat) id: u32,
};

// The translucent halves only (opacity under 1), and the rods, each colour's alpha its half's opacity; bond i's id 2i + 2.
@vertex
fn vsGlass(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> GlassVOut {
  let own = opacitiesOf(i);
  var bond = bondVertex(v, i);
  bond.colors = vec2u(withOpacity(bond.colors.x, own.x), withOpacity(bond.colors.y, own.y));
  let out = halves(bond, own.x < 1.0, own.y < 1.0);
  return GlassVOut(out.position, out.viewPos, out.start, out.axis, out.colors, out.radius, out.number,
    i * 2u + 2u);
}
