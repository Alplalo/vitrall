// Molecular orbitals on the GPU: evaluate psi on a grid from the Gaussian basis, then build
// its isosurface with surface nets (one vertex per cell the surface crosses, one quad per
// grid edge it crosses).

struct Grid {
  origin: vec4f,   // Å
  spacing: vec4f,  // x: Å between grid points
  shape: vec4u,    // points along x, y, z; w: number of basis terms
  surface: vec4f,  // x: iso value, y: sign (+1 the positive lobe, -1 the negative)
};

@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<storage, read> terms: array<vec4f>;  // per term: (centre in bohr, alpha), (coefficient, lx, ly, lz)
@group(0) @binding(2) var<storage, read_write> field: array<f32>;

const BOHR_PER_ANGSTROM = 1.8897261246;

fn power(x: f32, n: u32) -> f32 {
  var p = 1.0;
  for (var i = 0u; i < n; i++) {
    p *= x;
  }
  return p;
}

fn pointIndex(p: vec3u) -> u32 {
  return p.x + grid.shape.x * (p.y + grid.shape.y * p.z);
}

@compute @workgroup_size(4, 4, 4)
fn evaluate(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= grid.shape.xyz)) {
    return;
  }
  let r = (grid.origin.xyz + vec3f(id) * grid.spacing.x) * BOHR_PER_ANGSTROM;
  var psi = 0.0;
  for (var i = 0u; i < grid.shape.w; i++) {
    let a = terms[2u * i];
    let d = r - a.xyz;
    let e = a.w * dot(d, d);
    if (e > 36.0) {
      continue; // exp(-36) ~ 2e-16: below anything drawn
    }
    let b = terms[2u * i + 1u];
    psi += b.x * power(d.x, u32(b.y)) * power(d.y, u32(b.z)) * power(d.z, u32(b.w)) * exp(-e);
  }
  field[pointIndex(id)] = psi;
}

// ---- surface nets -------------------------------------------------------------------

struct Counters {
  vertices: atomic<u32>,
  indices: atomic<u32>,
  lo: array<atomic<u32>, 3>,  // the cells the surface crosses, for framing it
  hi: array<atomic<u32>, 3>,
};

@group(0) @binding(3) var<storage, read_write> cellVertex: array<u32>;
@group(0) @binding(4) var<storage, read_write> vertices: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> indices: array<u32>;
@group(0) @binding(6) var<storage, read_write> counters: Counters;
@group(0) @binding(7) var<storage, read_write> drawArgs: array<u32, 5>;

const NONE = 0xffffffffu;
const EDGES = array<vec2u, 12>(vec2u(0u, 1u), vec2u(2u, 3u), vec2u(4u, 5u), vec2u(6u, 7u),
                               vec2u(0u, 2u), vec2u(1u, 3u), vec2u(4u, 6u), vec2u(5u, 7u),
                               vec2u(0u, 4u), vec2u(1u, 5u), vec2u(2u, 6u), vec2u(3u, 7u));

fn corner(c: u32) -> vec3f {
  return vec3f(f32(c & 1u), f32((c >> 1u) & 1u), f32((c >> 2u) & 1u));
}

// Inside the surface is positive: sign * psi above the iso value.
fn inside(p: vec3u) -> f32 {
  return grid.surface.y * field[pointIndex(p)] - grid.surface.x;
}

fn insideAt(p: vec3i) -> f32 {
  return inside(vec3u(clamp(p, vec3i(0), vec3i(grid.shape.xyz) - vec3i(1))));
}

// Central-difference gradient at a grid point: interpolated between points it gives normals
// that vary smoothly across cells, so highlights do not show the grid.
fn gradientAt(p: vec3u) -> vec3f {
  let i = vec3i(p);
  return vec3f(insideAt(i + vec3i(1, 0, 0)) - insideAt(i - vec3i(1, 0, 0)),
               insideAt(i + vec3i(0, 1, 0)) - insideAt(i - vec3i(0, 1, 0)),
               insideAt(i + vec3i(0, 0, 1)) - insideAt(i - vec3i(0, 0, 1)));
}

fn cellIndex(c: vec3u) -> u32 {
  let cells = grid.shape.xyz - vec3u(1u);
  return c.x + cells.x * (c.y + cells.y * c.z);
}

@compute @workgroup_size(4, 4, 4)
fn cellVertices(@builtin(global_invocation_id) id: vec3u) {
  let cells = grid.shape.xyz - vec3u(1u);
  if (any(id >= cells)) {
    return;
  }
  var v: array<f32, 8>;
  var mask = 0u;
  for (var c = 0u; c < 8u; c++) {
    v[c] = inside(id + vec3u(c & 1u, (c >> 1u) & 1u, (c >> 2u) & 1u));
    if (v[c] > 0.0) {
      mask |= 1u << c;
    }
  }
  let cell = cellIndex(id);
  if (mask == 0u || mask == 255u) {
    cellVertex[cell] = NONE;
    return;
  }
  var sum = vec3f(0.0);
  var count = 0.0;
  for (var e = 0u; e < 12u; e++) {
    let a = EDGES[e].x;
    let b = EDGES[e].y;
    if (((mask >> a) & 1u) != ((mask >> b) & 1u)) {
      sum += mix(corner(a), corner(b), v[a] / (v[a] - v[b]));
      count += 1.0;
    }
  }
  let q = sum / count;
  // Gradient at q, interpolated from the grid points around the cell; the outward normal points down it.
  var grad = vec3f(0.0);
  for (var c = 0u; c < 8u; c++) {
    let o = corner(c);
    let w = select(vec3f(1.0) - q, q, o > vec3f(0.5));
    grad += w.x * w.y * w.z * gradientAt(id + vec3u(o));
  }
  let index = atomicAdd(&counters.vertices, 1u);
  if (2u * index + 1u >= arrayLength(&vertices)) {
    cellVertex[cell] = NONE;
    return;
  }
  cellVertex[cell] = index;
  for (var k = 0u; k < 3u; k++) {
    atomicMin(&counters.lo[k], id[k]);
    atomicMax(&counters.hi[k], id[k]);
  }
  vertices[2u * index] = vec4f(grid.origin.xyz + (vec3f(id) + q) * grid.spacing.x, 1.0);
  vertices[2u * index + 1u] = vec4f(-normalize(grad + vec3f(1e-12)), 0.0);
}

fn quadCell(base: vec3u, du: vec3u, dv: vec3u, i: u32) -> u32 {
  var offsets = array<vec2u, 4>(vec2u(1u, 1u), vec2u(0u, 1u), vec2u(0u, 0u), vec2u(1u, 0u));
  let o = offsets[i];
  return cellVertex[cellIndex(base - du * o.x - dv * o.y)];
}

@compute @workgroup_size(4, 4, 4)
fn faces(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= grid.shape.xyz)) {
    return;
  }
  let here = inside(id) > 0.0;
  var axes = array<vec3u, 3>(vec3u(1u, 0u, 0u), vec3u(0u, 1u, 0u), vec3u(0u, 0u, 1u));
  for (var k = 0u; k < 3u; k++) {
    let ek = axes[k];
    let du = axes[(k + 1u) % 3u];
    let dv = axes[(k + 2u) % 3u];
    let next = id + ek;
    // The four cells around this edge must exist.
    if (any(next >= grid.shape.xyz) || dot(id, du) == 0u || dot(id, dv) == 0u ||
        dot(id, du) >= dot(grid.shape.xyz, du) - 1u || dot(id, dv) >= dot(grid.shape.xyz, dv) - 1u) {
      continue;
    }
    if (here == (inside(next) > 0.0)) {
      continue;
    }
    let a = quadCell(id, du, dv, 0u);
    let b = quadCell(id, du, dv, 1u);
    let c = quadCell(id, du, dv, 2u);
    let d = quadCell(id, du, dv, 3u);
    if (a == NONE || b == NONE || c == NONE || d == NONE) {
      continue;
    }
    let at = atomicAdd(&counters.indices, 6u);
    if (at + 6u > arrayLength(&indices)) {
      continue;
    }
    indices[at] = a;
    indices[at + 1u] = b;
    indices[at + 2u] = c;
    indices[at + 3u] = a;
    indices[at + 4u] = c;
    indices[at + 5u] = d;
  }
}

@compute @workgroup_size(1)
fn finish() {
  let count = min(atomicLoad(&counters.indices), arrayLength(&indices));
  drawArgs[0] = count - count % 3u;
  drawArgs[1] = 1u;
  drawArgs[2] = 0u;
  drawArgs[3] = 0u;
  drawArgs[4] = 0u;
}
