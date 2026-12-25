// Cairn Declarative JSON Primitive & Voxel Language for Waterworld
// Ported from contextflow/src/lib/cairn (types.ts, brushes.ts, damage.ts, primitives-renderer.ts).
// Compiles declarative Cairn JSON scenes (shapes dictionary, groups, stacks, walls with openings,
// arches, domes, roofs, stairs, cylinders, voxel runs, and CSG/voxel damage impactors) directly
// into Waterworld's 8-float unshared-face port vertex buffer for 3D Voronoi block-cell detachment.

export function isFraction(value) {
  if (typeof value !== 'string') return false;
  const match = value.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (!match) return false;
  return parseFloat(match[2]) !== 0;
}

export function parseFraction(fraction) {
  if (typeof fraction !== 'string') return NaN;
  const match = fraction.match(/^(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)$/);
  if (!match) return NaN;
  const num = parseFloat(match[1]);
  const den = parseFloat(match[2]);
  return den === 0 ? NaN : num / den;
}

export function resolveNumeric(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    if (isFraction(value)) return parseFraction(value);
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

export function resolvePosition(pos, fallback = [0, 0, 0]) {
  if (!Array.isArray(pos) || pos.length < 3) return [...fallback];
  return [
    resolveNumeric(pos[0], fallback[0]),
    resolveNumeric(pos[1], fallback[1]),
    resolveNumeric(pos[2], fallback[2]),
  ];
}

export function toFraction(value, maxDenominator = 1000) {
  const common = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 16];
  const tol = 1e-9;
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  for (const d of common) {
    const n = Math.round(value * d);
    if (Math.abs(n / d - value) < tol) {
      const div = gcd(Math.abs(n), d);
      return `${n / div}/${d / div}`;
    }
  }
  for (let d = 2; d <= maxDenominator; d++) {
    const n = Math.round(value * d);
    if (Math.abs(n / d - value) < tol) {
      const div = gcd(Math.abs(n), d);
      return `${n / div}/${d / div}`;
    }
  }
  return undefined;
}

// Map Cairn material names (or numeric kind IDs) to Waterworld [kind, shade] pairs
export const CAIRN_MATERIAL_TO_KIND = Object.freeze({
  timber: { kind: 10, shade: 0.78 },
  wood: { kind: 10, shade: 0.80 },
  oak: { kind: 10, shade: 0.74 },
  dark_wood: { kind: 10, shade: 0.62 },
  beam: { kind: 10, shade: 0.70 },
  stone: { kind: 11, shade: 0.86 },
  ashlar: { kind: 11, shade: 0.90 },
  limestone: { kind: 11, shade: 0.92 },
  gray_stone: { kind: 11, shade: 0.82 },
  light_gray_stone: { kind: 11, shade: 0.91 },
  dark_stone: { kind: 11, shade: 0.72 },
  quoin: { kind: 11, shade: 0.85 },
  lead_dome: { kind: 11, shade: 1.78 },
  iznik_tile: { kind: 11, shade: 2.88 },
  istrian_marble: { kind: 11, shade: 3.92 },
  ishigaki_stone: { kind: 11, shade: 4.74 },
  stucco: { kind: 12, shade: 0.92 },
  whitewash: { kind: 12, shade: 0.96 },
  plaster: { kind: 12, shade: 0.90 },
  cream_stucco: { kind: 12, shade: 0.94 },
  ochre_stucco: { kind: 12, shade: 0.86 },
  venetian_plaster: { kind: 12, shade: 1.88 },
  namako_kabe: { kind: 12, shade: 2.86 },
  white_plastic: { kind: 12, shade: 0.95 },
  terracotta: { kind: 13, shade: 0.90 },
  tile: { kind: 13, shade: 0.92 },
  roof_tile: { kind: 13, shade: 0.91 },
  kawara_tile: { kind: 13, shade: 1.72 },
  brick: { kind: 13, shade: 0.82 },
  red_brick: { kind: 13, shade: 0.80 },
  recess: { kind: 14, shade: 0.22 },
  opening: { kind: 14, shade: 0.20 },
  window: { kind: 14, shade: 0.68 },
  iron: { kind: 18, shade: 0.80 },
  cast_iron: { kind: 18, shade: 0.80 },
  ordnance: { kind: 18, shade: 0.80 },
  bronze: { kind: 18, shade: 0.76 },
  gilded_bronze: { kind: 18, shade: 1.86 },
  thatch: { kind: 15, shade: 0.88 },
  reed: { kind: 15, shade: 0.90 },
  palm_thatch: { kind: 15, shade: 0.88 },
  cobble: { kind: 16, shade: 0.84 },
  pavement: { kind: 16, shade: 0.86 },
  earth: { kind: 16, shade: 0.78 },
  bark: { kind: 17, shade: 0.86 },
  birchbark: { kind: 17, shade: 0.90 },
});
const CAIRN_MATERIAL_MAP = CAIRN_MATERIAL_TO_KIND;

export function resolveCairnMaterial(material, fallbackKind = 11, fallbackShade = 0.88) {
  if (typeof material === 'number' && Number.isFinite(material)) {
    return { kind: material, shade: fallbackShade };
  }
  if (typeof material === 'string') {
    const key = material.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (CAIRN_MATERIAL_MAP[key]) {
      return { ...CAIRN_MATERIAL_MAP[key] };
    }
  }
  if (material && typeof material === 'object' && Number.isFinite(material.kind)) {
    return {
      kind: material.kind,
      shade: Number.isFinite(material.shade) ? material.shade : fallbackShade,
    };
  }
  return { kind: fallbackKind, shade: fallbackShade };
}

export function isShapeReference(prim) {
  return Boolean(prim && typeof prim === 'object' && typeof prim.shape === 'string' && !prim.primitive);
}

function clonePrimitive(prim) {
  return JSON.parse(JSON.stringify(prim));
}

function applyMaterialToChildren(prim, material) {
  if (!prim || typeof prim !== 'object') return;
  if (!prim.material) prim.material = material;
  if (Array.isArray(prim.children)) {
    for (const child of prim.children) applyMaterialToChildren(child, material);
  }
}

export function resolveShapeReference(ref, shapes = {}, grid = null) {
  if (!ref || !shapes || !shapes[ref.shape]) return null;
  const resolved = clonePrimitive(shapes[ref.shape]);
  if (ref.name) resolved.name = ref.name;
  if (ref.partGroup) resolved.partGroup = ref.partGroup;
  const mat = ref.material ?? resolved.material;
  if (mat) applyMaterialToChildren(resolved, mat);

  let offset = [0, 0, 0];
  if (ref.position !== undefined) {
    offset = resolvePosition(ref.position);
  } else if (Array.isArray(ref.cell)) {
    const cellSize = resolveNumeric(grid?.cellSize, 1);
    const origin = resolvePosition(grid?.origin, [0, 0, 0]);
    const c = resolvePosition(ref.cell);
    offset = [origin[0] + c[0] * cellSize, origin[1] + c[1] * cellSize, origin[2] + c[2] * cellSize];
  }

  const pType = resolved.primitive ?? resolved.brush ?? resolved.type;
  if (pType === 'group' || pType === 'stack') {
    const basePos = resolvePosition(resolved.position, [0, 0, 0]);
    resolved.position = [basePos[0] + offset[0], basePos[1] + offset[1], basePos[2] + offset[2]];
  } else if (pType === 'cylinder' || pType === 'cone' || pType === 'dome' || pType === 'voxel-column') {
    const base = resolvePosition(resolved.base ?? resolved.position, [0, 0, 0]);
    resolved.base = [base[0] + offset[0], base[1] + offset[1], base[2] + offset[2]];
  } else if (pType === 'sphere') {
    const center = resolvePosition(resolved.center ?? resolved.position, [0, 0, 0]);
    resolved.center = [center[0] + offset[0], center[1] + offset[1], center[2] + offset[2]];
  } else if (resolved.from !== undefined && resolved.to !== undefined) {
    const f = resolvePosition(resolved.from);
    const t = resolvePosition(resolved.to);
    resolved.from = [f[0] + offset[0], f[1] + offset[1], f[2] + offset[2]];
    resolved.to = [t[0] + offset[0], t[1] + offset[1], t[2] + offset[2]];
  } else if (resolved.pos !== undefined) {
    const p = resolvePosition(resolved.pos);
    resolved.pos = [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]];
  } else {
    const p = resolvePosition(resolved.position, [0, 0, 0]);
    resolved.position = [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]];
  }

  if (ref.rotation !== undefined) resolved.rotation = ref.rotation;
  if (ref.scale !== undefined) resolved.scale = ref.scale;
  return resolved;
}

// Test whether a 3D point [x, y, z] lies inside a Cairn CSG / Impactor brush
function pointInsideImpactor(pt, impactor) {
  if (!impactor || typeof impactor !== 'object') return false;
  const [x, y, z] = pt;
  const type = impactor.type ?? impactor.shape ?? 'sphere';
  if (type === 'sphere') {
    const c = resolvePosition(impactor.center ?? impactor.position, [0, 0, 0]);
    const r = resolveNumeric(impactor.radius, 1);
    const vel = impactor.velocity ? resolvePosition(impactor.velocity, [0, 0, 0]) : null;
    if (vel && Math.hypot(vel[0], vel[1], vel[2]) > 1e-4) {
      // Swept sphere (capsule wound channel)
      const vx = vel[0], vy = vel[1], vz = vel[2];
      const vLen2 = vx * vx + vy * vy + vz * vz;
      const t = Math.max(-0.5, Math.min(1.0, ((x - c[0]) * vx + (y - c[1]) * vy + (z - c[2]) * vz) / vLen2));
      const px = c[0] + vx * t, py = c[1] + vy * t, pz = c[2] + vz * t;
      return (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2 <= r * r;
    }
    return (x - c[0]) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2 <= r * r;
  }
  if (type === 'box') {
    const mn = resolvePosition(impactor.min ?? impactor.from, [-1, -1, -1]);
    const mx = resolvePosition(impactor.max ?? impactor.to, [1, 1, 1]);
    return (
      x >= Math.min(mn[0], mx[0]) && x <= Math.max(mn[0], mx[0]) &&
      y >= Math.min(mn[1], mx[1]) && y <= Math.max(mn[1], mx[1]) &&
      z >= Math.min(mn[2], mx[2]) && z <= Math.max(mn[2], mx[2])
    );
  }
  if (type === 'cylinder') {
    const base = resolvePosition(impactor.base ?? [0, 0, 0]);
    const r = resolveNumeric(impactor.radius, 1);
    const h = resolveNumeric(impactor.height, 2);
    return y >= base[1] && y <= base[1] + h && (x - base[0]) ** 2 + (z - base[2]) ** 2 <= r * r;
  }
  return false;
}

// Expand a Cairn voxel primitive (block, blocks, box, wall, stairs, arch, dome, frame, voxel-column, voxel-line)
// into an array of { pos: [x, y, z], size: [sx, sy, sz], material } blocks.
export function expandCairnVoxelPrimitive(prim) {
  if (!prim || typeof prim !== 'object') return [];
  const pType = prim.primitive ?? prim.brush ?? prim.type;
  const mat = prim.material ?? 'stone';
  const blocks = [];

  if (pType === 'block') {
    blocks.push({ pos: resolvePosition(prim.pos ?? prim.position), material: mat });
    return blocks;
  }

  if (pType === 'blocks' || pType === 'box') {
    if (Array.isArray(prim.runs)) {
      for (const run of prim.runs) {
        const rx = Array.isArray(run.x) ? [resolveNumeric(run.x[0], 0), resolveNumeric(run.x[1], 0)] : [resolveNumeric(run.x, 0), resolveNumeric(run.x, 0)];
        const ry = Array.isArray(run.y) ? [resolveNumeric(run.y[0], 0), resolveNumeric(run.y[1], 0)] : [resolveNumeric(run.y, 0), resolveNumeric(run.y, 0)];
        const rz = Array.isArray(run.z) ? [resolveNumeric(run.z[0], 0), resolveNumeric(run.z[1], 0)] : [resolveNumeric(run.z, 0), resolveNumeric(run.z, 0)];
        const x0 = Math.floor(Math.min(rx[0], rx[1])), x1 = Math.floor(Math.max(rx[0], rx[1]));
        const y0 = Math.floor(Math.min(ry[0], ry[1])), y1 = Math.floor(Math.max(ry[0], ry[1]));
        const z0 = Math.floor(Math.min(rz[0], rz[1])), z1 = Math.floor(Math.max(rz[0], rz[1]));
        const step = Math.max(1, Math.round(resolveNumeric(run.step, 1)));
        const stepX = x1 > x0 ? step : 1;
        const stepZ = z1 > z0 ? step : 1;
        const rMat = run.material ?? mat;
        for (let x = x0; x <= x1; x += stepX) {
          for (let y = y0; y <= y1; y++) {
            for (let z = z0; z <= z1; z += stepZ) {
              blocks.push({ pos: [x, y, z], material: rMat });
            }
          }
        }
      }
      return blocks;
    }
    const f = resolvePosition(prim.from);
    const t = resolvePosition(prim.to);
    const x0 = Math.floor(Math.min(f[0], t[0])), x1 = Math.ceil(Math.max(f[0], t[0]));
    const y0 = Math.floor(Math.min(f[1], t[1])), y1 = Math.ceil(Math.max(f[1], t[1]));
    const z0 = Math.floor(Math.min(f[2], t[2])), z1 = Math.ceil(Math.max(f[2], t[2]));
    const hollow = Boolean(prim.hollow);
    const thick = Math.max(1, Math.round(resolveNumeric(prim.thickness, 1)));
    for (let x = x0; x < x1; x++) {
      for (let y = y0; y < y1; y++) {
        for (let z = z0; z < z1; z++) {
          if (
            hollow &&
            x >= x0 + thick && x < x1 - thick &&
            y >= y0 + thick && y < y1 - thick &&
            z >= z0 + thick && z < z1 - thick
          ) {
            continue;
          }
          blocks.push({ pos: [x, y, z], material: mat });
        }
      }
    }
    return blocks;
  }

  if (pType === 'voxel-line' || pType === 'line') {
    const f = resolvePosition(prim.from);
    const t = resolvePosition(prim.to);
    const steps = Math.max(1, Math.round(Math.max(Math.abs(t[0] - f[0]), Math.abs(t[1] - f[1]), Math.abs(t[2] - f[2]))));
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      blocks.push({
        pos: [Math.round(f[0] + (t[0] - f[0]) * u), Math.round(f[1] + (t[1] - f[1]) * u), Math.round(f[2] + (t[2] - f[2]) * u)],
        material: mat,
      });
    }
    return blocks;
  }

  if (pType === 'voxel-column' || pType === 'column') {
    const base = resolvePosition(prim.base ?? prim.from, [0, 0, 0]);
    const h = Math.max(1, Math.round(resolveNumeric(prim.height, 4)));
    for (let dy = 0; dy < h; dy++) {
      blocks.push({ pos: [Math.round(base[0]), Math.round(base[1]) + dy, Math.round(base[2])], material: mat });
    }
    return blocks;
  }

  return blocks;
}

// Render a set of voxel blocks with interior hidden-face culling (SurfaceVoxel bitmask from Cairn damage.ts)
// while emitting every exposed face as an unshared 4-vertex Voronoi-detachable quad.
export function emitCairnVoxelGrid(blocks, { toWorld, pushQuad, damageRegions = [], gridSize = 1.0, origin = [0, 0, 0] }) {
  if (!Array.isArray(blocks) || blocks.length === 0) return 0;
  const grid = new Map();
  const keyOf = (x, y, z) => `${x},${y},${z}`;
  const cellSize = Math.max(0.1, resolveNumeric(gridSize, 1.0));
  const [ox, oy, oz] = resolvePosition(origin, [0, 0, 0]);

  for (const b of blocks) {
    if (!b?.pos) continue;
    const x = Math.round(b.pos[0]);
    const y = Math.round(b.pos[1]);
    const z = Math.round(b.pos[2]);
    let carved = false;
    if (Array.isArray(damageRegions) && damageRegions.length > 0) {
      const center = [ox + x * cellSize, oy + (y + 0.5) * cellSize, oz + z * cellSize];
      for (const reg of damageRegions) {
        if (pointInsideImpactor(center, reg?.impactor ?? reg?.brush ?? reg)) {
          carved = true;
          break;
        }
      }
    }
    if (!carved) {
      grid.set(keyOf(x, y, z), { x, y, z, material: b.material });
    }
  }

  let emittedFaces = 0;
  const subMul = (s, m) => {
    const sub = Math.floor(s);
    if (sub <= 0) return Math.min(1, Math.max(0.05, s * m));
    return sub + Math.min(0.98, Math.max(0.15, (s - sub) * m));
  };
  for (const vox of grid.values()) {
    const { x, y, z, material } = vox;
    const { kind, shade } = resolveCairnMaterial(material);
    const x0 = ox + (x - 0.5) * cellSize, x1 = ox + (x + 0.5) * cellSize;
    const y0 = oy + y * cellSize, y1 = oy + (y + 1) * cellSize;
    const z0 = oz + (z - 0.5) * cellSize, z1 = oz + (z + 0.5) * cellSize;
    // -Z face
    if (!grid.has(keyOf(x, y, z - 1))) {
      pushQuad(toWorld(x0, y0, z0), toWorld(x1, y0, z0), toWorld(x1, y1, z0), toWorld(x0, y1, z0), kind, subMul(shade, 0.94));
      emittedFaces++;
    }
    // +Z face
    if (!grid.has(keyOf(x, y, z + 1))) {
      pushQuad(toWorld(x1, y0, z1), toWorld(x0, y0, z1), toWorld(x0, y1, z1), toWorld(x1, y1, z1), kind, subMul(shade, 0.96));
      emittedFaces++;
    }
    // -X face
    if (!grid.has(keyOf(x - 1, y, z))) {
      pushQuad(toWorld(x0, y0, z1), toWorld(x0, y0, z0), toWorld(x0, y1, z0), toWorld(x0, y1, z1), kind, subMul(shade, 0.88));
      emittedFaces++;
    }
    // +X face
    if (!grid.has(keyOf(x + 1, y, z))) {
      pushQuad(toWorld(x1, y0, z0), toWorld(x1, y0, z1), toWorld(x1, y1, z1), toWorld(x1, y1, z0), kind, shade);
      emittedFaces++;
    }
    // +Y top face
    if (!grid.has(keyOf(x, y + 1, z))) {
      pushQuad(toWorld(x0, y1, z0), toWorld(x1, y1, z0), toWorld(x1, y1, z1), toWorld(x0, y1, z1), kind, subMul(shade, 1.06));
      emittedFaces++;
    }
    // -Y bottom face
    if (!grid.has(keyOf(x, y - 1, z))) {
      pushQuad(toWorld(x0, y0, z1), toWorld(x1, y0, z1), toWorld(x1, y0, z0), toWorld(x0, y0, z0), kind, subMul(shade, 0.72));
      emittedFaces++;
    }
  }
  return emittedFaces;
}

// Compute the vertical span of a Cairn primitive (used by `stack` primitive)
function computePrimitiveHeight(prim, shapes = {}) {
  if (!prim) return 0;
  if (isShapeReference(prim)) {
    const resolved = resolveShapeReference(prim, shapes);
    return computePrimitiveHeight(resolved, shapes);
  }
  const sy = Array.isArray(prim.scale) ? resolveNumeric(prim.scale[1], 1) : resolveNumeric(prim.scale, 1);
  if (prim.height !== undefined) return resolveNumeric(prim.height, 0) * sy;
  if (prim.from && prim.to) {
    const f = resolvePosition(prim.from);
    const t = resolvePosition(prim.to);
    return Math.max(Math.abs(t[1] - f[1]), Math.max(f[1], t[1])) * sy;
  }
  if (prim.primitive === 'dome' || prim.primitive === 'sphere') {
    return resolveNumeric(prim.height ?? prim.radius, 2) * sy;
  }
  if (prim.primitive === 'group' && Array.isArray(prim.children)) {
    let maxH = 0;
    for (const c of prim.children) maxH = Math.max(maxH, computePrimitiveHeight(c, shapes));
    return maxH * sy;
  }
  return 0;
}

// Compile & emit a Cairn JSON primitive list into Waterworld's port geometry builder
// The triangles that close an outline with holes in it: `outer` counter-clockwise, each of `holes` clockwise, every
// point [a, b]. Each hole is joined to the outline by a cut from its point farthest along a to the nearest point of
// the outline it can see (crossing no edge of either), the outermost hole first, so that the outline and its holes
// are one ring; that ring is then cut ear by ear. A ring's cut points come twice, and an ear is never refused for
// holding a point it shares. Each triangle is three points, counter-clockwise.
export function cairnOutlineTriangles(outer, holes = []) {
  const same = (p, q) => p[0] === q[0] && p[1] === q[1];
  const turn = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  // Whether segments pq and rs meet anywhere (touching counts), save at a point they share.
  const meet = (p, q, r, s) => {
    if (same(p, r) || same(p, s) || same(q, r) || same(q, s)) return false;
    const d1 = turn(r, s, p), d2 = turn(r, s, q), d3 = turn(p, q, r), d4 = turn(p, q, s);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    const on = (a, b, c, d) => d === 0 && Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
    return on(r, s, p, d1) || on(r, s, q, d2) || on(p, q, r, d3) || on(p, q, s, d4);
  };
  let ring = outer.slice();
  const left = holes.filter((h) => h.length >= 3).map((h) => {
    let m = 0;
    h.forEach((p, k) => { if (p[0] > h[m][0]) m = k; });
    return { h, m };
  }).sort((x, y) => y.h[y.m][0] - x.h[x.m][0]);
  while (left.length) {
    const { h, m } = left.shift(), M = h[m];
    const blocked = (V) => {
      for (let i = 0; i < ring.length; i++) if (meet(M, V, ring[i], ring[(i + 1) % ring.length])) return true;
      for (const other of [h, ...left.map((o) => o.h)]) for (let i = 0; i < other.length; i++) if (meet(M, V, other[i], other[(i + 1) % other.length])) return true;
      return false;
    };
    const order = ring.map((V, i) => [i, (V[0] - M[0]) ** 2 + (V[1] - M[1]) ** 2]).sort((x, y) => x[1] - y[1]);
    const at = (order.find(([i]) => !blocked(ring[i])) ?? order[0])[0];
    ring = [...ring.slice(0, at + 1), ...h.slice(m), ...h.slice(0, m), M, ring[at], ...ring.slice(at + 1)];
  }
  const tris = [], live = ring.slice();
  const holds = (a, b, c, j) => turn(a, b, j) >= 0 && turn(b, c, j) >= 0 && turn(c, a, j) >= 0;
  const isEar = (k) => {
    const n = live.length, a = live[(k + n - 1) % n], b = live[k], c = live[(k + 1) % n];
    if (turn(a, b, c) <= 0) return false;
    return !live.some((j) => !same(j, a) && !same(j, b) && !same(j, c) && holds(a, b, c, j));
  };
  let k = 0, tried = 0;
  while (live.length > 3) {
    const n = live.length;
    k %= n;
    if (isEar(k)) {
      tris.push([live[(k + n - 1) % n], live[k], live[(k + 1) % n]]);
      live.splice(k, 1); k = Math.max(0, k - 1); tried = 0; continue;
    }
    if (++tried < n) { k++; continue; }
    // No ear left: a point on a straight run goes without a triangle, failing that the first convex point is cut.
    let drop = live.findIndex((b, i) => turn(live[(i + n - 1) % n], b, live[(i + 1) % n]) === 0);
    if (drop < 0) {
      drop = live.findIndex((b, i) => turn(live[(i + n - 1) % n], b, live[(i + 1) % n]) > 0);
      if (drop < 0) break;
      tris.push([live[(drop + n - 1) % n], live[drop], live[(drop + 1) % n]]);
    }
    live.splice(drop, 1); k = 0; tried = 0;
  }
  if (live.length === 3 && turn(live[0], live[1], live[2]) > 0) tris.push(live.slice());
  return tris;
}

export function emitCairnScene(sceneSpec, helpers) {
  if (!sceneSpec || !helpers) return;
  const {
    toWorld: rootToWorld,
    emitBox,
    emitCylinder,
    emitRoof,
    pushQuad,
    pushTri,
    withPartGroup = (_name, fn) => fn(),
  } = helpers;

  const shapes = sceneSpec.shapes ?? sceneSpec.world?.shapes ?? {};
  const grid = sceneSpec.grid ?? sceneSpec.world?.grid ?? null;
  const primitives = sceneSpec.primitives ?? sceneSpec.items ?? sceneSpec.world?.primitives ?? [];
  const damageRegions = sceneSpec.damageRegions ?? sceneSpec.damage ?? sceneSpec.impactors ?? [];

  const composeToWorld = (parentToWorld, pos = [0, 0, 0], rotDeg = [0, 0, 0], scale = [1, 1, 1]) => {
    const [tx, ty, tz] = resolvePosition(pos, [0, 0, 0]);
    const ry = ((Array.isArray(rotDeg) ? resolveNumeric(rotDeg[1], 0) : resolveNumeric(rotDeg, 0)) * Math.PI) / 180;
    const cy = Math.cos(ry), sy = Math.sin(ry);
    // Tilt, where it is asked: about x, then about z, before the turn about the vertical. A brace, a lean-to.
    const tiltX = Array.isArray(rotDeg) ? (resolveNumeric(rotDeg[0], 0) * Math.PI) / 180 : 0;
    const tiltZ = Array.isArray(rotDeg) ? (resolveNumeric(rotDeg[2], 0) * Math.PI) / 180 : 0;
    const tilted = tiltX !== 0 || tiltZ !== 0, cx = Math.cos(tiltX), sx_ = Math.sin(tiltX), cz = Math.cos(tiltZ), sz_ = Math.sin(tiltZ);
    const sx = Array.isArray(scale) ? resolveNumeric(scale[0], 1) : resolveNumeric(scale, 1);
    const syScale = Array.isArray(scale) ? resolveNumeric(scale[1], 1) : resolveNumeric(scale, 1);
    const sz = Array.isArray(scale) ? resolveNumeric(scale[2], 1) : resolveNumeric(scale, 1);
    return (lx, ly, lz) => {
      let x1 = lx * sx;
      let y1 = ly * syScale;
      let z1 = lz * sz;
      if (tilted) {
        const yx = y1 * cx - z1 * sx_, zx = y1 * sx_ + z1 * cx;
        const xz = x1 * cz - yx * sz_, yz = x1 * sz_ + yx * cz;
        x1 = xz; y1 = yz; z1 = zx;
      }
      const rx = x1 * cy + z1 * sy + tx;
      const ryWorld = y1 + ty;
      const rz = -x1 * sy + z1 * cy + tz;
      return parentToWorld(rx, ryWorld, rz);
    };
  };

  const emitSinglePrimitive = (rawPrim, localToWorld) => {
    if (!rawPrim) return;
    const prim = isShapeReference(rawPrim) ? resolveShapeReference(rawPrim, shapes, grid) : rawPrim;
    if (!prim) return;

    const groupName = prim.partGroup ?? prim.name ? String(prim.partGroup ?? prim.name) : null;
    const run = () => {
      const pType = prim.primitive ?? prim.brush ?? prim.type;
      const { kind, shade } = resolveCairnMaterial(prim.material, 11, 0.88);
      const primToWorld = (prim.rotation || prim.scale)
        ? composeToWorld(localToWorld, [0, 0, 0], prim.rotation ?? [0, 0, 0], prim.scale ?? [1, 1, 1])
        : localToWorld;

      if (pType === 'group') {
        const gToWorld = composeToWorld(localToWorld, prim.position ?? [0, 0, 0], prim.rotation ?? [0, 0, 0], prim.scale ?? [1, 1, 1]);
        for (const child of prim.children ?? prim.items ?? []) {
          emitSinglePrimitive(child, gToWorld);
        }
        return;
      }

      if (pType === 'stack') {
        const basePos = resolvePosition(prim.position, [0, 0, 0]);
        let curY = basePos[1];
        for (const level of prim.children ?? prim.levels ?? prim.items ?? []) {
          const levelToWorld = composeToWorld(localToWorld, [basePos[0], curY, basePos[2]], prim.rotation ?? [0, 0, 0], prim.scale ?? [1, 1, 1]);
          emitSinglePrimitive(level, levelToWorld);
          curY += computePrimitiveHeight(level, shapes) + resolveNumeric(prim.gap, 0);
        }
        return;
      }

      if (pType === 'repeat') {
        const count = Math.max(1, Math.min(64, Math.round(resolveNumeric(prim.count, 1))));
        const step = resolvePosition(prim.step ?? [0, 0, 0], [0, 0, 0]);
        const itemSpec = prim.of ?? prim.template ?? prim.child ?? prim.item;
        if (itemSpec) {
          for (let i = 0; i < count; i++) {
            const stepToWorld = composeToWorld(primToWorld, [step[0] * i, step[1] * i, step[2] * i]);
            emitSinglePrimitive(itemSpec, stepToWorld);
          }
        }
        return;
      }

      if (pType === 'block' || pType === 'blocks' || pType === 'voxel-line' || pType === 'voxel-column') {
        const vox = expandCairnVoxelPrimitive(prim);
        emitCairnVoxelGrid(vox, {
          toWorld: primToWorld,
          pushQuad,
          damageRegions: prim.damage ?? damageRegions,
          gridSize: prim.gridSize ?? prim.voxelSize ?? grid?.cellSize ?? 1.0,
          origin: prim.origin ?? grid?.origin ?? [0, 0, 0],
        });
        return;
      }

      if (pType === 'box') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const x0 = Math.min(f[0], t[0]), x1 = Math.max(f[0], t[0]);
        const y0 = Math.min(f[1], t[1]), y1 = Math.max(f[1], t[1]);
        const z0 = Math.min(f[2], t[2]), z1 = Math.max(f[2], t[2]);
        const topInset = resolveNumeric(prim.topInset, 0);
        if (prim.hollow) {
          const th = Math.max(0.25, resolveNumeric(prim.thickness, 0.6));
          emitBox(primToWorld, x0, x1, y0, y1, z0, z0 + th, kind, shade);
          emitBox(primToWorld, x0, x1, y0, y1, z1 - th, z1, kind, shade);
          emitBox(primToWorld, x0, x0 + th, y0, y1, z0 + th, z1 - th, kind, shade * 0.94);
          emitBox(primToWorld, x1 - th, x1, y0, y1, z0 + th, z1 - th, kind, shade * 0.94);
        } else {
          emitBox(primToWorld, x0, x1, y0, y1, z0, z1, kind, shade, prim.includeBottom !== false, topInset);
          const spanX = x1 - x0, spanY = y1 - y0, spanZ = z1 - z0;
          const shouldArticulate =
            prim.plain !== true &&
            topInset <= 0.05 &&
            y0 >= 0.4 &&
            spanY >= 3.0 &&
            spanX >= 3.2 &&
            spanZ >= 2.6 &&
            (kind === 12 || prim.articulateFacade === true);
          if (shouldArticulate) {
            // Corner ashlar pilasters / quoins & stone eave cornice
            const pilW = 0.28, pilOut = 0.05;
            emitBox(primToWorld, x0 - pilOut, x0 + pilW, y0, y1, z0 - pilOut, z0 + pilW, 11, 0.88);
            emitBox(primToWorld, x1 - pilW, x1 + pilOut, y0, y1, z0 - pilOut, z0 + pilW, 11, 0.88);
            emitBox(primToWorld, x0 - pilOut, x0 + pilW, y0, y1, z1 - pilW, z1 + pilOut, 11, 0.88);
            emitBox(primToWorld, x1 - pilW, x1 + pilOut, y0, y1, z1 - pilW, z1 + pilOut, 11, 0.88);
            emitBox(primToWorld, x0 - 0.08, x1 + 0.08, y1 - 0.24, y1 + 0.02, z0 - 0.08, z1 + 0.08, 11, 0.92, true);
            if (spanY >= 6.8) {
              const yBelt = y0 + spanY * 0.52;
              emitBox(primToWorld, x0 - 0.06, x1 + 0.06, yBelt - 0.12, yBelt + 0.12, z0 - 0.06, z1 + 0.06, 11, 0.90, true);
            }
            // Framed leaded-glass casement windows with Pedra Lioz stone surrounds
            const winRows = [];
            if (spanY >= 6.8) {
              winRows.push([y1 - 2.85, y1 - 0.85, true]);
              if (y0 < 2.2) winRows.push([y0 + 1.35, y0 + 3.25, false]);
            } else if (spanY >= 3.2) {
              winRows.push([y0 + Math.max(0.75, spanY * 0.24), y1 - Math.max(0.65, spanY * 0.20), y0 >= 5.0]);
            }
            const winW = 0.52;
            for (const [wy0, wy1, isUpper] of winRows) {
              if (wy1 - wy0 < 0.85) continue;
              if (spanX >= 5.6) {
                const nWx = Math.max(2, Math.min(7, Math.floor((spanX - 2.2) / 3.8)));
                const stepX = (spanX - 2.4) / nWx;
                for (let i = 0; i < nWx; i++) {
                  const wx = x0 + 1.2 + (i + 0.5) * stepX;
                  if (!isUpper && Math.abs(wx) < 3.6) continue;
                  emitBox(primToWorld, wx - winW, wx + winW, wy0, wy1, z0 - 0.04, z1 + 0.04, 14, 0.44);
                  emitBox(primToWorld, wx - winW - 0.14, wx + winW + 0.14, wy1, wy1 + 0.20, z0 - 0.09, z1 + 0.09, 11, 0.90, true);
                  emitBox(primToWorld, wx - winW - 0.12, wx + winW + 0.12, wy0 - 0.14, wy0, z0 - 0.09, z1 + 0.09, 11, 0.88, true);
                }
              }
              if (spanZ >= 5.6) {
                const nWz = Math.max(2, Math.min(7, Math.floor((spanZ - 2.2) / 3.8)));
                const stepZ = (spanZ - 2.4) / nWz;
                for (let i = 0; i < nWz; i++) {
                  const wz = z0 + 1.2 + (i + 0.5) * stepZ;
                  if (!isUpper && Math.abs(wz) < 3.2) continue;
                  emitBox(primToWorld, x0 - 0.04, x1 + 0.04, wy0, wy1, wz - winW, wz + winW, 14, 0.44);
                  emitBox(primToWorld, x0 - 0.09, x1 + 0.09, wy1, wy1 + 0.20, wz - winW - 0.14, wz + winW + 0.14, 11, 0.90, true);
                  emitBox(primToWorld, x0 - 0.09, x1 + 0.09, wy0 - 0.14, wy0, wz - winW - 0.12, wz + winW + 0.12, 11, 0.88, true);
                }
              }
            }
          }
        }
        return;
      }

      if (pType === 'wall') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const h = Math.max(0.5, resolveNumeric(prim.height, Math.max(2.5, Math.abs(t[1] - f[1]))));
        const th = Math.max(0.25, resolveNumeric(prim.thickness, 0.65));
        const y0 = Math.min(f[1], t[1]);
        const y1 = y0 + h;
        const dx = t[0] - f[0], dz = t[2] - f[2];
        const len = Math.hypot(dx, dz) || 1;
        const ux = dx / len, uz = dz / len;
        const nx = -uz, nz = ux;
        const wallToWorld = (sAlong, yLocal, nAcross) =>
          primToWorld(f[0] + ux * sAlong + nx * nAcross, yLocal, f[2] + uz * sAlong + nz * nAcross);

        // What the openings are framed in: dressed stone, unless the wall says otherwise (a timber front's are oak).
        const surround = prim.surround ? resolveCairnMaterial(prim.surround, 11, 0.88) : { kind: 11, shade: 0.88 };
        const openings = Array.isArray(prim.openings) ? [...prim.openings] : [];
        openings.sort((a, b) => resolveNumeric(a.offset ?? a.at, 0) - resolveNumeric(b.offset ?? b.at, 0));

        let curS = 0;
        for (const op of openings) {
          const opCenter = resolveNumeric(op.offset ?? op.at, len * 0.5);
          const opW = Math.max(0.5, resolveNumeric(op.width, 1.4));
          const opH = Math.max(0.6, resolveNumeric(op.height, 2.2));
          const sill = Math.max(0, resolveNumeric(op.sillHeight ?? op.sill, 0));
          const s0 = Math.max(curS, opCenter - opW * 0.5);
          const s1 = Math.min(len, opCenter + opW * 0.5);
          if (s0 > curS + 0.08) {
            emitBox(wallToWorld, curS, s0, y0, y1, -th * 0.5, th * 0.5, kind, shade);
          }
          if (s1 > s0 + 0.1) {
            if (sill > 0.08) {
              emitBox(wallToWorld, s0, s1, y0, y0 + sill, -th * 0.5, th * 0.5, kind, shade * 0.95);
            }
            const topOpenY = Math.min(y1 - 0.15, y0 + sill + opH);
            if (y1 > topOpenY + 0.08) {
              emitBox(wallToWorld, s0, s1, topOpenY, y1, -th * 0.5, th * 0.5, kind, shade * 0.96);
            }
            // Dark recessed interior opening & stone surround jambs. An opening marked as a
            // door is hung with a plank leaf rather than glazed.
            if (op.door) emitBox(wallToWorld, s0 + 0.06, s1 - 0.06, y0 + sill, topOpenY, -th * 0.3, th * 0.3, 10, 0.5);
            else emitBox(wallToWorld, s0 + 0.06, s1 - 0.06, y0 + sill, topOpenY, -th * 0.36, th * 0.36, 14, 0.52);
            emitBox(wallToWorld, s0 - 0.12, s0 + 0.08, y0 + sill, topOpenY, -th * 0.56, th * 0.56, surround.kind, surround.shade);
            emitBox(wallToWorld, s1 - 0.08, s1 + 0.12, y0 + sill, topOpenY, -th * 0.56, th * 0.56, surround.kind, surround.shade);
            emitBox(wallToWorld, s0 - 0.16, s1 + 0.16, topOpenY - 0.05, topOpenY + 0.22, -th * 0.58, th * 0.58, surround.kind, Math.min(1, surround.shade * 0.9 / 0.88));
          }
          curS = Math.max(curS, s1);
        }
        if (curS < len - 0.05) {
          emitBox(wallToWorld, curS, len, y0, y1, -th * 0.5, th * 0.5, kind, shade);
        }

        if (prim.crenellated) {
          const merlonW = resolveNumeric(prim.merlonWidth, 1.15);
          const merlonGap = resolveNumeric(prim.merlonGap, 0.85);
          const merlonH = resolveNumeric(prim.merlonHeight, 0.78);
          const step = merlonW + merlonGap;
          for (let s = 0; s + merlonW <= len + 0.05; s += step) {
            emitBox(wallToWorld, s, Math.min(len, s + merlonW), y1, y1 + merlonH, -th * 0.52, th * 0.52, 11, shade * 0.96, true, 0.04);
          }
        }
        return;
      }

      if (pType === 'arch') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const h = Math.max(1.8, resolveNumeric(prim.height, 3.6));
        const th = Math.max(0.35, resolveNumeric(prim.thickness, 0.75));
        const y0 = Math.min(f[1], t[1]);
        const dx = t[0] - f[0], dz = t[2] - f[2];
        const span = Math.hypot(dx, dz) || 3.0;
        const ux = dx / span, uz = dz / span;
        const nx = -uz, nz = ux;
        const archToWorld = (sAlong, yLocal, nAcross) =>
          primToWorld(f[0] + ux * sAlong + nx * nAcross, yLocal, f[2] + uz * sAlong + nz * nAcross);

        const pierW = Math.max(0.45, resolveNumeric(prim.pierWidth, span * 0.18));
        const radius = Math.max(0.4, (span - pierW * 2) * 0.5);
        const rOuter = Math.max(radius + 0.14, Math.min(radius + 0.34, (span - 0.16) * 0.5));
        const ySpring = Math.max(y0 + 0.65, Math.min(y0 + h - rOuter - 0.24, y0 + h - radius - 0.35));
        const sMid = span * 0.5;
        const yCrownTop = Math.max(ySpring + rOuter + 0.08, y0 + h - 0.18);
        const yArchTop = Math.max(yCrownTop + 0.18, y0 + h);
        const outerCheekW = Math.max(0.08, sMid - rOuter);
        // Side piers up to the arch springline
        emitBox(archToWorld, 0, pierW, y0, ySpring, -th * 0.5, th * 0.5, kind, shade);
        emitBox(archToWorld, span - pierW, span, y0, ySpring, -th * 0.5, th * 0.5, kind, shade);
        // Upper outer cheek piers outside the voussoir extrados (non-overlapping with spandrels)
        if (outerCheekW > 0.06) {
          emitBox(archToWorld, 0, outerCheekW, ySpring, yCrownTop, -th * 0.5, th * 0.5, kind, shade);
          emitBox(archToWorld, span - outerCheekW, span, ySpring, yCrownTop, -th * 0.5, th * 0.5, kind, shade);
        }
        const subShade = (sh, mul) => {
          const sub = Math.floor(sh);
          if (sub <= 0) return Math.min(1, Math.max(0.05, sh * mul));
          return sub + Math.min(0.98, Math.max(0.15, (sh - sub) * mul));
        };
        // Top cornice lintel above the arch extrados
        emitBox(archToWorld, 0, span, yCrownTop, yArchTop, -th * 0.52, th * 0.52, kind, subShade(shade, 0.96));
        // Dark barrel-vaulted portal recess (kind 14) when arch is a doorway/window portal rather than an open-through arcade
        if (!prim.openThrough) {
          emitBox(
            archToWorld,
            pierW * 0.85,
            span - pierW * 0.85,
            y0,
            ySpring + radius * 0.92,
            -th * 0.38,
            th * 0.38,
            14,
            0.28
          );
        }
        // Solid stone spandrels + radial stone voussoirs
        const segs = Math.max(5, Math.round(resolveNumeric(prim.voussoirs, 7)));
        const voussoirMat = prim.voussoirMaterial ? resolveCairnMaterial(prim.voussoirMaterial, 11, 0.90) : null;
        const vKind = voussoirMat ? voussoirMat.kind : (kind === 11 ? kind : 11);
        const vBaseShade = voussoirMat ? voussoirMat.shade : (kind === 11 ? shade : 0.90);
        for (let i = 0; i < segs; i++) {
          const a0 = (i / segs) * Math.PI;
          const a1 = ((i + 1) / segs) * Math.PI;
          const xIn0 = sMid - Math.cos(a0) * radius, yIn0 = ySpring + Math.sin(a0) * radius;
          const xIn1 = sMid - Math.cos(a1) * radius, yIn1 = ySpring + Math.sin(a1) * radius;
          const xOut0 = sMid - Math.cos(a0) * rOuter, yOut0 = ySpring + Math.sin(a0) * rOuter;
          const xOut1 = sMid - Math.cos(a1) * rOuter, yOut1 = ySpring + Math.sin(a1) * rOuter;
          const vShade = i === Math.floor(segs / 2) ? subShade(vBaseShade, 1.05) : subShade(vBaseShade, i % 2 === 0 ? 0.95 : 0.86);
          const spShade = subShade(shade, 0.93);
          // Solid spandrel quad between outer voussoir curve and top lintel (eliminates triangular holes above arch curve)
          pushQuad(
            archToWorld(xOut0, yOut0, -th * 0.5),
            archToWorld(xOut1, yOut1, -th * 0.5),
            archToWorld(xOut1, yCrownTop, -th * 0.5),
            archToWorld(xOut0, yCrownTop, -th * 0.5),
            kind,
            spShade
          );
          pushQuad(
            archToWorld(xOut1, yOut1, th * 0.5),
            archToWorld(xOut0, yOut0, th * 0.5),
            archToWorld(xOut0, yCrownTop, th * 0.5),
            archToWorld(xOut1, yCrownTop, th * 0.5),
            kind,
            spShade
          );
          // Front, back, soffit, and extrados voussoir faces
          pushQuad(
            archToWorld(xIn0, yIn0, -th * 0.54),
            archToWorld(xIn1, yIn1, -th * 0.54),
            archToWorld(xOut1, yOut1, -th * 0.54),
            archToWorld(xOut0, yOut0, -th * 0.54),
            vKind,
            vShade
          );
          pushQuad(
            archToWorld(xIn1, yIn1, th * 0.54),
            archToWorld(xIn0, yIn0, th * 0.54),
            archToWorld(xOut0, yOut0, th * 0.54),
            archToWorld(xOut1, yOut1, th * 0.54),
            vKind,
            vShade
          );
          pushQuad(
            archToWorld(xIn0, yIn0, th * 0.54),
            archToWorld(xIn1, yIn1, th * 0.54),
            archToWorld(xIn1, yIn1, -th * 0.54),
            archToWorld(xIn0, yIn0, -th * 0.54),
            vKind,
            subShade(vShade, 0.78)
          );
          pushQuad(
            archToWorld(xOut1, yOut1, th * 0.54),
            archToWorld(xOut0, yOut0, th * 0.54),
            archToWorld(xOut0, yOut0, -th * 0.54),
            archToWorld(xOut1, yOut1, -th * 0.54),
            vKind,
            subShade(vShade, 0.98)
          );
        }
        return;
      }

      if (pType === 'roof' || pType === 'pyramid') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const x0 = Math.min(f[0], t[0]), x1 = Math.max(f[0], t[0]);
        const z0 = Math.min(f[2], t[2]), z1 = Math.max(f[2], t[2]);
        const yEave = Math.min(f[1], t[1]);
        const h = Math.max(0.6, resolveNumeric(prim.height, Math.max(1.6, Math.abs(t[1] - f[1]))));
        const overhang = resolveNumeric(prim.overhang, pType === 'pyramid' ? 0.18 : 0.38);
        const hipRatio = pType === 'pyramid' ? 0.49 : prim.style === 'gable' ? 0 : resolveNumeric(prim.hipRatio, 0.25);
        const wallKind = resolveCairnMaterial(prim.wallMaterial ?? 'stucco', 12, 0.90).kind;
        emitRoof(primToWorld, x0, x1, yEave, yEave + h, z0, z1, overhang, hipRatio, wallKind, kind, shade);
        return;
      }

      if (pType === 'dome') {
        const domeSubShade = (sh, mul) => {
          const sub = Math.floor(sh);
          if (sub <= 0) return Math.min(1, Math.max(0.05, sh * mul));
          return sub + Math.min(0.98, Math.max(0.15, (sh - sub) * mul));
        };
        const base = resolvePosition(prim.base ?? prim.position ?? prim.center, [0, 0, 0]);
        const r = Math.max(0.8, resolveNumeric(prim.radius, 3.0));
        const h = Math.max(0.8, resolveNumeric(prim.height, r * 0.95));
        const rings = Math.max(4, Math.min(8, Math.round(resolveNumeric(prim.rings, 5))));
        const segs = Math.max(8, Math.min(18, Math.round(resolveNumeric(prim.segments, 12))));
        const drumMat = prim.drumMaterial ? resolveCairnMaterial(prim.drumMaterial, 11, 0.86) : { kind: 11, shade: 0.86 };
        const ribMat = prim.ribMaterial ? resolveCairnMaterial(prim.ribMaterial, 11, 0.90) : (Math.floor(shade) === 1 && kind === 11 ? { kind: 11, shade: 1.92 } : { kind: 11, shade: 0.90 });
        // Octagonal / cylindrical drum plinth with base & top cornices and arched drum windows
        const drumH = resolveNumeric(prim.drumHeight, 0);
        let yStart = base[1];
        if (drumH > 0.1) {
          emitCylinder(primToWorld, base[0], base[2], yStart, yStart + 0.24, r * 1.07, r * 1.05, segs, 11, 0.90, true);
          emitCylinder(primToWorld, base[0], base[2], yStart, yStart + drumH, r * 1.02, r, segs, drumMat.kind, drumMat.shade, true);
          emitCylinder(primToWorld, base[0], base[2], yStart + drumH - 0.22, yStart + drumH + 0.04, r * 1.05, r * 1.06, segs, 11, 0.92, true);
          if (drumH >= 1.2 && r >= 1.6) {
            const wy0 = yStart + 0.34;
            const wy1 = yStart + drumH - 0.32;
            const winHalfW = Math.min(0.42, (r * Math.PI) / (segs * 2.6));
            for (let s = 0; s < segs; s++) {
              const aMid = ((s + 0.5) / segs) * Math.PI * 2;
              const deg = (aMid * 180) / Math.PI;
              const facetWorld = composeToWorld(primToWorld, [base[0], 0, base[2]], [0, deg, 0], [1, 1, 1]);
              const rFace = r * Math.cos(Math.PI / segs);
              emitBox(facetWorld, -winHalfW, winHalfW, wy0, wy1, rFace - 0.06, rFace + 0.05, 14, 0.68);
              emitBox(facetWorld, -winHalfW - 0.10, winHalfW + 0.10, wy1, wy1 + 0.14, rFace - 0.06, rFace + 0.09, 11, 0.92, true);
            }
          }
          yStart += drumH;
        } else if (r >= 1.6) {
          emitCylinder(primToWorld, base[0], base[2], yStart - 0.12, yStart + 0.12, r * 1.05, r * 1.04, segs, 11, 0.90, true);
        }
        for (let ring = 0; ring < rings; ring++) {
          const t0 = (ring / rings) * (Math.PI * 0.5);
          const t1 = ((ring + 1) / rings) * (Math.PI * 0.5);
          const r0 = Math.cos(t0) * r;
          const r1 = Math.max(0.08, Math.cos(t1) * r);
          const y0 = yStart + Math.sin(t0) * h;
          const y1 = yStart + Math.sin(t1) * h;
          emitCylinder(primToWorld, base[0], base[2], y0, y1, r0, r1, segs, kind, domeSubShade(shade, 0.94 + 0.06 * (ring / rings)), ring === rings - 1, ring === 0);
          // Raised stone / standing-seam lead meridian ribs along each dome gore
          if (r >= 1.5 && typeof pushQuad === 'function') {
            const ribOut = Math.min(0.11, r * 0.028);
            const ribW = Math.min(0.10, r * 0.026);
            for (let s = 0; s < segs; s++) {
              const a = (s / segs) * Math.PI * 2;
              const ca = Math.cos(a), sa = Math.sin(a);
              const tx = -sa * ribW, tz = ca * ribW;
              const rr0 = r0 + ribOut, rr1 = r1 + ribOut * 0.65;
              const p0L = primToWorld(base[0] + ca * rr0 - tx, y0, base[2] + sa * rr0 - tz);
              const p0R = primToWorld(base[0] + ca * rr0 + tx, y0, base[2] + sa * rr0 + tz);
              const p1R = primToWorld(base[0] + ca * rr1 + tx * 0.7, y1, base[2] + sa * rr1 + tz * 0.7);
              const p1L = primToWorld(base[0] + ca * rr1 - tx * 0.7, y1, base[2] + sa * rr1 - tz * 0.7);
              pushQuad(p0L, p0R, p1R, p1L, ribMat.kind, ribMat.shade);
            }
          }
        }
        if (prim.lantern) {
          const lR = r * 0.25;
          const lH = h * 0.40;
          const lSegs = Math.max(8, Math.min(12, segs));
          emitCylinder(primToWorld, base[0], base[2], yStart + h - 0.1, yStart + h + lH, lR, lR * 0.92, lSegs, 11, 0.90, true);
          emitCylinder(primToWorld, base[0], base[2], yStart + h + lH - 0.08, yStart + h + lH + 0.08, lR * 1.06, lR * 1.06, lSegs, 11, 0.92, true);
          emitCylinder(primToWorld, base[0], base[2], yStart + h + lH, yStart + h + lH * 1.55, lR * 1.04, 0.08, lSegs, 13, 0.90, true);
          emitCylinder(primToWorld, base[0], base[2], yStart + h + lH * 1.55, yStart + h + lH * 1.88, 0.06, 0.03, 6, 18, 0.68, true);
        }
        return;
      }

      if (pType === 'cylinder' || pType === 'cone') {
        const base = resolvePosition(prim.base ?? prim.position ?? prim.center, [0, 0, 0]);
        const h = Math.max(0.2, resolveNumeric(prim.height, 3.0));
        const rBottom = Math.max(0.08, resolveNumeric(prim.radiusBottom ?? prim.radius, 1.0));
        const rTop = pType === 'cone' ? Math.max(0.04, resolveNumeric(prim.radiusTop, 0.05)) : Math.max(0.04, resolveNumeric(prim.radiusTop ?? prim.radius, rBottom));
        const segs = Math.max(6, Math.min(18, Math.round(resolveNumeric(prim.radialSegments ?? prim.segments, 12))));
        emitCylinder(primToWorld, base[0], base[2], base[1], base[1] + h, rBottom, rTop, segs, kind, shade, prim.openEnded !== true, prim.openEnded !== true);
        return;
      }

      // A building type carries no guns of its own: a work's guns are its GUN types, stood at its embrasures with the
      // work (js/old-world-buildings.js gunSpec), and are aimed, fired and silenced as the work's.
      if (pType === 'cannon') return;

      if (pType === 'stairs' || pType === 'ramp') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const w = Math.max(0.8, resolveNumeric(prim.width, 2.4));
        const y0 = Math.min(f[1], t[1]);
        const y1 = Math.max(f[1], t[1]);
        const dx = t[0] - f[0], dz = t[2] - f[2];
        const runLen = Math.hypot(dx, dz) || 2.0;
        const ux = dx / runLen, uz = dz / runLen;
        const nx = -uz, nz = ux;
        const stairToWorld = (sAlong, yLocal, nAcross) =>
          primToWorld(f[0] + ux * sAlong + nx * nAcross, yLocal, f[2] + uz * sAlong + nz * nAcross);
        const nSteps = Math.max(3, Math.min(18, Math.round((y1 - y0) / 0.28)));
        const stepH = (y1 - y0) / nSteps;
        for (let s = 0; s < nSteps; s++) {
          const s0 = (s / nSteps) * runLen;
          const s1 = ((s + 1) / nSteps) * runLen;
          const sy0 = s === 0 ? y0 : y0 + s * stepH - 0.04;
          const sy1 = y0 + (s + 1) * stepH;
          emitBox(stairToWorld, s0, s1, sy0, sy1, -w * 0.5 + 0.02, w * 0.5 - 0.02, kind, shade * (s % 2 === 0 ? 0.94 : 0.88));
        }
        if (prim.parapet !== false) {
          emitBox(stairToWorld, 0, runLen, y0, y1 + 0.55, -w * 0.5 - 0.26, -w * 0.5 - 0.02, 11, 0.88);
          emitBox(stairToWorld, 0, runLen, y0, y1 + 0.55, w * 0.5 + 0.02, w * 0.5 + 0.26, 11, 0.88);
        }
        return;
      }

      // An upright solid on a plan of any outline: `points` ([x, z] each, round it either way, convex or not), from
      // height `from` up to `to`, with `holes` through it (outlines as its own) if it has any. Its sides are cut into
      // panels of about a box's own size (so a shot breaks it as it breaks a box), its top is closed unless asked not
      // to be (`includeTop: false`) and so is its foot (`includeBottom: false`). A bastion's head, a tower's salient:
      // what no box can be without a stretch or a seam. Laid on its side (`axis: 'x'`), its points are [z, y] and it
      // rises along x from `from` to `to`: a figure cut from a board and fixed to a face of another.
      if (pType === 'prism') {
        const place = prim.axis === 'x' ? (a, h, b) => primToWorld(h, b, a) : (a, h, b) => primToWorld(a, h, b);
        const ringOf = (points, ccw) => {
          let P = (points ?? []).map((p) => [resolveNumeric(p[0], 0), resolveNumeric(p[1], 0)]);
          if (P.length < 3) return null;
          let area = 0;
          for (let i = 0; i < P.length; i++) { const [ax, az] = P[i], [bx, bz] = P[(i + 1) % P.length]; area += ax * bz - bx * az; }
          if (Math.abs(area) < 1e-12) return null;
          return (area > 0) === ccw ? P : P.reverse();
        };
        const outer = ringOf(prim.points, true);
        if (!outer) return;
        const holes = (prim.holes ?? []).map((points) => ringOf(points, false)).filter(Boolean);
        const y0 = resolveNumeric(prim.from, 0), y1 = resolveNumeric(prim.to, y0 + 1);
        const ny = y1 - y0 >= 1.8 ? Math.min(8, Math.max(2, Math.round((y1 - y0) / 1.45))) : 1;
        for (const P of [outer, ...holes]) {
          for (let i = 0; i < P.length; i++) {
            const [ax, az] = P[i], [bx, bz] = P[(i + 1) % P.length], len = Math.hypot(bx - ax, bz - az);
            if (len < 1e-6) continue;
            const nu = len >= 2.2 ? Math.min(12, Math.max(2, Math.round(len / 1.75))) : 1;
            for (let v = 0; v < ny; v++) {
              const ya = y0 + (y1 - y0) * v / ny, yb = y0 + (y1 - y0) * (v + 1) / ny;
              for (let u = 0; u < nu; u++) {
                const xa = ax + (bx - ax) * u / nu, za = az + (bz - az) * u / nu, xb = ax + (bx - ax) * (u + 1) / nu, zb = az + (bz - az) * (u + 1) / nu;
                pushQuad(place(xa, ya, za), place(xb, ya, zb), place(xb, yb, zb), place(xa, yb, za), kind, shade * 0.94);
              }
            }
          }
        }
        // The top and the foot, cut into triangles ear by ear.
        for (const [a, b, c] of cairnOutlineTriangles(outer, holes)) {
          if (prim.includeTop !== false) pushTri(place(a[0], y1, a[1]), place(b[0], y1, b[1]), place(c[0], y1, c[1]), kind, shade);
          if (prim.includeBottom !== false) pushTri(place(a[0], y0, a[1]), place(c[0], y0, c[1]), place(b[0], y0, b[1]), kind, shade * 0.8);
        }
        return;
      }

      if (pType === 'frame') {
        const f = resolvePosition(prim.from);
        const t = resolvePosition(prim.to);
        const x0 = Math.min(f[0], t[0]), x1 = Math.max(f[0], t[0]);
        const y0 = Math.min(f[1], t[1]), y1 = Math.max(f[1], t[1]);
        const z0 = Math.min(f[2], t[2]), z1 = Math.max(f[2], t[2]);
        const th = Math.max(0.18, resolveNumeric(prim.thickness, 0.32));
        // 4 corner posts + 4 top ring beams
        emitBox(primToWorld, x0, x0 + th, y0, y1, z0, z0 + th, kind, shade);
        emitBox(primToWorld, x1 - th, x1, y0, y1, z0, z0 + th, kind, shade);
        emitBox(primToWorld, x0, x0 + th, y0, y1, z1 - th, z1, kind, shade);
        emitBox(primToWorld, x1 - th, x1, y0, y1, z1 - th, z1, kind, shade);
        emitBox(primToWorld, x0, x1, y1 - th, y1, z0, z0 + th, kind, shade * 0.95);
        emitBox(primToWorld, x0, x1, y1 - th, y1, z1 - th, z1, kind, shade * 0.95);
        emitBox(primToWorld, x0, x0 + th, y1 - th, y1, z0 + th, z1 - th, kind, shade * 0.92);
        emitBox(primToWorld, x1 - th, x1, y1 - th, y1, z0 + th, z1 - th, kind, shade * 0.92);
      }
    };

    if (groupName) {
      withPartGroup(groupName, run);
    } else {
      run();
    }
  };

  for (const prim of primitives) {
    emitSinglePrimitive(prim, rootToWorld);
  }
}

// Declarative Cairn JSON architectural templates for colonial & fortified port landmarks.
// Demonstrates how complex multi-tower cathedrals, arched loggias, and stepped plazas
// are authored in compact Cairn JSON (`shapes` + `primitives`) rather than hundreds of lines of imperative code.
export const CAIRN_ARCHITECTURAL_TEMPLATES = {
  catedral_basilica: {
    schemaVersion: '0.4',
    name: 'Catedral Basílica Metropolitana',
    width: 24,
    length: 34,
    height: 18,
    foundationDepth: 4.0,
    materialKind: 11,
    roofPitch: 3.5,
    waterfront: false,
    shapes: {
      bell_tower_tier: {
        primitive: 'group',
        children: [
          {
            primitive: 'box',
            from: [-2.4, 0, -2.4],
            to: [2.4, 5.2, 2.4],
            material: 'ashlar',
            topInset: 0.08,
          },
          {
            primitive: 'box',
            from: [-2.65, 4.85, -2.65],
            to: [2.65, 5.35, 2.65],
            material: 'limestone',
          },
        ],
      },
      belfry_stage: {
        primitive: 'group',
        children: [
          {
            primitive: 'wall',
            from: [-2.1, 0, -2.1],
            to: [2.1, 0, -2.1],
            height: 4.2,
            thickness: 0.55,
            material: 'limestone',
            openings: [
              { offset: '4/3', width: 0.95, height: 2.6, sillHeight: 0.65 },
              { offset: '8/3', width: 0.95, height: 2.6, sillHeight: 0.65 },
            ],
          },
          {
            primitive: 'wall',
            from: [-2.1, 0, 2.1],
            to: [2.1, 0, 2.1],
            height: 4.2,
            thickness: 0.55,
            material: 'limestone',
            openings: [
              { offset: '4/3', width: 0.95, height: 2.6, sillHeight: 0.65 },
              { offset: '8/3', width: 0.95, height: 2.6, sillHeight: 0.65 },
            ],
          },
          {
            primitive: 'wall',
            from: [-2.1, 0, -1.55],
            to: [-2.1, 0, 1.55],
            height: 4.2,
            thickness: 0.55,
            material: 'limestone',
            openings: [{ offset: 1.55, width: 1.0, height: 2.6, sillHeight: 0.65 }],
          },
          {
            primitive: 'wall',
            from: [2.1, 0, -1.55],
            to: [2.1, 0, 1.55],
            height: 4.2,
            thickness: 0.55,
            material: 'limestone',
            openings: [{ offset: 1.55, width: 1.0, height: 2.6, sillHeight: 0.65 }],
          },
          {
            primitive: 'box',
            from: [-2.05, 2.72, -0.18],
            to: [2.05, 3.04, 0.18],
            material: 'timber',
          },
          {
            primitive: 'cylinder',
            base: [0, 1.88, 0],
            height: 0.86,
            radius: 0.52,
            topRadius: 0.34,
            segments: 8,
            material: 'iron',
          },
          {
            primitive: 'cylinder',
            base: [0, 1.54, 0],
            height: 0.36,
            radius: 0.72,
            topRadius: 0.52,
            segments: 8,
            material: 'iron',
          },
          {
            primitive: 'box',
            from: [-2.4, 4.2, -2.4],
            to: [2.4, 4.55, 2.4],
            material: 'limestone',
          },
          {
            primitive: 'dome',
            base: [0, 4.55, 0],
            radius: 2.15,
            height: 2.4,
            segments: 8,
            material: 'terracotta',
            lantern: true,
          },
        ],
      },
      nave_buttress: {
        primitive: 'box',
        from: [-0.45, 0, -0.55],
        to: [0.45, 8.8, 0.55],
        topInset: 0.12,
        material: 'ashlar',
      },
    },
    primitives: [
      // Stepped stone atrium parvis platform
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-11.5, -3.5, -15.5],
        to: [11.5, 0.65, 15.5],
        material: 'ashlar',
      },
      {
        primitive: 'stairs',
        partGroup: 'atrium_steps',
        from: [0, 0.0, -17.8],
        to: [0, 0.65, -15.5],
        width: 8.5,
        material: 'limestone',
      },
      // Three-aisle basilica body & clerestory nave (non-overlapping tiers)
      {
        primitive: 'box',
        partGroup: 'side_aisles',
        from: [-10.2, 0.65, -9.8],
        to: [10.2, 7.2, 11.5],
        material: 'cream_stucco',
      },
      {
        primitive: 'box',
        partGroup: 'central_nave',
        from: [-5.6, 0.65, -13.2],
        to: [5.6, 11.2, -9.8],
        material: 'whitewash',
      },
      {
        primitive: 'box',
        partGroup: 'central_nave',
        from: [-5.6, 7.2, -9.8],
        to: [5.6, 11.2, 12.2],
        material: 'whitewash',
      },
      // Transept projecting wings
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [-12.4, 0.65, 1.2],
        to: [-10.2, 9.6, 7.6],
        material: 'cream_stucco',
      },
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [10.2, 0.65, 1.2],
        to: [12.4, 9.6, 7.6],
        material: 'cream_stucco',
      },
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [-10.2, 7.2, 1.2],
        to: [10.2, 9.6, 7.6],
        material: 'cream_stucco',
      },
      // Grand west facade portal with triple arches
      {
        primitive: 'arch',
        partGroup: 'west_portal_arch',
        from: [-3.2, 0.65, -13.7],
        to: [3.2, 0.65, -13.7],
        height: 5.8,
        thickness: 0.95,
        voussoirs: 9,
        material: 'ashlar',
      },
      // Nave & aisle pitched terracotta roofs
      {
        primitive: 'roof',
        partGroup: 'nave_roof',
        from: [-5.6, 11.2, -13.0],
        to: [5.6, 14.2, 12.0],
        height: 3.0,
        style: 'gable',
        material: 'terracotta',
        wallMaterial: 'whitewash',
      },
      {
        primitive: 'roof',
        partGroup: 'transept_roof',
        from: [-12.4, 9.6, 1.2],
        to: [-5.6, 11.2, 7.6],
        height: 1.6,
        hipRatio: 0.25,
        material: 'terracotta',
      },
      {
        primitive: 'roof',
        partGroup: 'transept_roof',
        from: [5.6, 9.6, 1.2],
        to: [12.4, 11.2, 7.6],
        height: 1.6,
        hipRatio: 0.25,
        material: 'terracotta',
      },
      // Crossing drum, ribbed cupola dome & lantern
      {
        primitive: 'dome',
        partGroup: 'crossing_cupola_dome',
        base: [0, 12.6, 4.4],
        drumHeight: 2.6,
        radius: 4.6,
        height: 4.2,
        segments: 12,
        rings: 5,
        lantern: true,
        material: 'terracotta',
      },
      // Twin west facade bell towers flanking the west portal bay
      {
        primitive: 'stack',
        partGroup: 'north_bell_tower',
        position: [-8.2, 0.65, -12.4],
        children: [
          { shape: 'bell_tower_tier' },
          { shape: 'bell_tower_tier', scale: [0.92, 0.95, 0.92] },
          { shape: 'belfry_stage' },
        ],
      },
      {
        primitive: 'stack',
        partGroup: 'south_bell_tower',
        position: [8.2, 0.65, -12.4],
        children: [
          { shape: 'bell_tower_tier' },
          { shape: 'bell_tower_tier', scale: [0.92, 0.95, 0.92] },
          { shape: 'belfry_stage' },
        ],
      },
      // Side ashlar buttresses along the nave
      { shape: 'nave_buttress', partGroup: 'nave_buttresses', position: [-10.65, 0.65, -7.2] },
      { shape: 'nave_buttress', partGroup: 'nave_buttresses', position: [-10.65, 0.65, -2.6] },
      { shape: 'nave_buttress', partGroup: 'nave_buttresses', position: [10.65, 0.65, -7.2] },
      { shape: 'nave_buttress', partGroup: 'nave_buttresses', position: [10.65, 0.65, -2.6] },
    ],
  },

  // 1519 Lisboa · Torre de Belém (Baluarte de São Vicente a par de Belém)
  // Designed by Francisco de Arruda in pedra lioz limestone: polygonal seaward casemate bastion
  // with 6 cylindrical Manueline bartizan sentry turrets (garitas) topped by ribbed melon cupolas,
  // voxel-crenellated Order of Christ shield merlons, and a 4-story square Torre de Menagem keep
  // with south-facing 7-arch Renaissance loggia and overhanging machicolation gallery.
  torre_de_belem_manuelina: {
    schemaVersion: '0.4',
    name: 'Torre de Belém · Baluarte de São Vicente',
    width: 18,
    length: 28,
    height: 22.5,
    foundationDepth: 9.5,
    materialKind: 11,
    roofPitch: 2.2,
    waterfront: true,
    shapes: {
      manueline_garita: {
        primitive: 'group',
        children: [
          // Tapered corbel base
          {
            primitive: 'cone',
            base: [0, -1.35, 0],
            height: 1.35,
            radiusBottom: 0.22,
            radiusTop: 1.05,
            segments: 8,
            material: 'limestone',
          },
          // Cylindrical watch turret body
          {
            primitive: 'cylinder',
            base: [0, 0, 0],
            height: 2.45,
            radius: 0.98,
            segments: 8,
            material: 'limestone',
          },
          // Ribbed Moorish-Manueline melon cupola & finial
          {
            primitive: 'dome',
            base: [0, 2.45, 0],
            radius: 1.02,
            height: 1.45,
            segments: 8,
            rings: 4,
            lantern: true,
            material: 'limestone',
          },
        ],
      },
      keep_corner_turret: {
        primitive: 'group',
        children: [
          {
            primitive: 'cylinder',
            base: [0, 0, 0],
            height: 2.8,
            radius: 0.78,
            segments: 8,
            material: 'limestone',
          },
          {
            primitive: 'dome',
            base: [0, 2.8, 0],
            radius: 0.82,
            height: 1.25,
            segments: 8,
            rings: 4,
            lantern: true,
            material: 'limestone',
          },
        ],
      },
    },
    primitives: [
      // Submerged & intertidal pedra lioz cutwater plinth in the Tagus shallows
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-8.6, -8.5, -13.8],
        to: [8.6, 0.85, 12.2],
        topInset: 0.35,
        material: 'ashlar',
      },
      // Seaward polygonal casemate bastion (Baluarte) projecting into the Tagus
      {
        primitive: 'box',
        partGroup: 'bastion_casemate_walls',
        from: [-7.8, 0.85, -9.6],
        to: [7.8, 5.8, 2.0],
        topInset: 0.32,
        material: 'limestone',
      },
      // Beveled seaward prow of the polygonal bastion (flush against z = -9.6)
      {
        primitive: 'box',
        partGroup: 'bastion_seaward_prow',
        from: [-5.2, 0.85, -13.0],
        to: [5.2, 5.8, -9.6],
        topInset: 0.24,
        material: 'limestone',
      },
      // Bastion upper esplanade deck sitting flush on top of the casemate & seaward prow (y = 5.8..6.4)
      {
        primitive: 'box',
        partGroup: 'bastion_terreplein_deck',
        from: [-7.4, 5.8, -9.6],
        to: [7.4, 6.4, 2.0],
        material: 'cobble',
      },
      {
        primitive: 'box',
        partGroup: 'bastion_terreplein_deck',
        from: [-4.9, 5.8, -12.7],
        to: [4.9, 6.4, -9.6],
        material: 'cobble',
      },
      // Voxel-crenellated bastion parapet merlons (sitting flush at y = 6.4)
      {
        primitive: 'blocks',
        partGroup: 'bastion_parapet_merlons',
        gridSize: 1.0,
        origin: [0, 6.4, 0],
        material: 'limestone',
        runs: [
          { x: [-6, -2], y: 0, z: -9, step: 2 },
          { x: [2, 6], y: 0, z: -9, step: 2 },
          { x: [-4, 4], y: 0, z: -12, step: 2 },
          { x: -7, y: 0, z: [-7, 1], step: 2 },
          { x: 7, y: 0, z: [-7, 1], step: 2 },
        ],
      },
      // Six iconic cylindrical Manueline bartizan sentry turrets (Garitas) on the bastion corners
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [-7.5, 5.4, -9.4] },
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [7.5, 5.4, -9.4] },
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [-4.9, 5.4, -12.7] },
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [4.9, 5.4, -12.7] },
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [-7.5, 5.4, 1.8] },
      { shape: 'manueline_garita', partGroup: 'bastion_garitas', position: [7.5, 5.4, 1.8] },
      // 4-story square Torre de Menagem keep rising on the north end of the bastion
      {
        primitive: 'box',
        partGroup: 'keep_lower_tiers',
        from: [-5.4, 0.85, 2.0],
        to: [5.4, 13.8, 11.4],
        topInset: 0.18,
        material: 'limestone',
      },
      {
        primitive: 'box',
        partGroup: 'keep_upper_tiers',
        from: [-5.1, 13.8, 2.3],
        to: [5.1, 19.8, 11.1],
        material: 'whitewash',
      },
      // Recessed Manueline royal windows & stone surrounds on the Keep upper stories
      {
        primitive: 'arch',
        partGroup: 'keep_upper_tiers',
        from: [-3.4, 14.8, 2.15],
        to: [-0.8, 14.8, 2.15],
        height: 3.2,
        thickness: 0.45,
        voussoirs: 7,
        material: 'limestone',
      },
      {
        primitive: 'arch',
        partGroup: 'keep_upper_tiers',
        from: [0.8, 14.8, 2.15],
        to: [3.4, 14.8, 2.15],
        height: 3.2,
        thickness: 0.45,
        voussoirs: 7,
        material: 'limestone',
      },
      // South-facing 2nd-story Manueline arched loggia (Varanda do Renascimento) overlooking the bastion
      {
        primitive: 'box',
        partGroup: 'manueline_loggia_deck',
        from: [-4.8, 7.2, 0.1],
        to: [4.8, 7.85, 2.0],
        material: 'limestone',
      },
      {
        primitive: 'wall',
        partGroup: 'manueline_loggia_arcade',
        from: [-4.6, 7.85, 0.35],
        to: [4.6, 7.85, 0.35],
        height: 3.3,
        thickness: 0.48,
        material: 'limestone',
        openings: [
          { offset: 1.15, width: 0.92, height: 2.3, sillHeight: 0.45 },
          { offset: 2.75, width: 0.92, height: 2.3, sillHeight: 0.45 },
          { offset: 4.6, width: 1.05, height: 2.4, sillHeight: 0.45 },
          { offset: 6.45, width: 0.92, height: 2.3, sillHeight: 0.45 },
          { offset: 8.05, width: 0.92, height: 2.3, sillHeight: 0.45 },
        ],
      },
      {
        primitive: 'roof',
        partGroup: 'manueline_loggia_canopy',
        from: [-4.8, 11.15, 0.1],
        to: [4.8, 12.15, 2.0],
        height: 1.0,
        hipRatio: 0.25,
        material: 'terracotta',
      },
      // Overhanging corbeled machicolation gallery & rooftop battlement parapet on the Keep
      {
        primitive: 'box',
        partGroup: 'keep_machicolation_cornice',
        from: [-5.55, 19.8, 1.85],
        to: [5.55, 21.0, 11.55],
        material: 'limestone',
      },
      {
        primitive: 'blocks',
        partGroup: 'keep_crown_merlons',
        gridSize: 1.0,
        origin: [0, 20.95, 0],
        material: 'limestone',
        runs: [
          { x: [-4, 4], y: 0, z: 3, step: 2 },
          { x: [-4, 4], y: 0, z: 11, step: 2 },
          { x: -5, y: 0, z: [5, 9], step: 2 },
          { x: 5, y: 0, z: [5, 9], step: 2 },
        ],
      },
      // Four upper corner watch turrets crowning the Torre de Menagem
      { shape: 'keep_corner_turret', partGroup: 'keep_corner_turrets', position: [-5.3, 19.6, 2.0] },
      { shape: 'keep_corner_turret', partGroup: 'keep_corner_turrets', position: [5.3, 19.6, 2.0] },
      { shape: 'keep_corner_turret', partGroup: 'keep_corner_turrets', position: [-5.3, 19.6, 11.3] },
      { shape: 'keep_corner_turret', partGroup: 'keep_corner_turrets', position: [5.3, 19.6, 11.3] },
    ],
  },

  // 1550 Lisboa · Mosteiro dos Jerónimos (Real Mosteiro de Santa Maria de Belém)
  // Built in golden-white pedra lioz limestone by Diogo de Boitaca & João de Castilho:
  // long hall-church nave with carved Manueline buttresses, ornate Portal Sul, twin octagonal
  // western bell towers with ribbed cupolas, and an adjoining two-story arcaded royal cloister.
  mosteiro_dos_jeronimos: {
    schemaVersion: '0.4',
    name: 'Mosteiro dos Jerónimos · Santa Maria de Belém',
    width: 38,
    length: 34,
    height: 19.5,
    foundationDepth: 4.5,
    materialKind: 12,
    roofPitch: 3.4,
    waterfront: false,
    shapes: {
      manueline_buttress: {
        primitive: 'group',
        children: [
          {
            primitive: 'box',
            from: [-0.48, 0, -0.65],
            to: [0.48, 12.2, 0.65],
            topInset: 0.1,
            material: 'limestone',
          },
          // Carved pinnacle finial above the cornice
          {
            primitive: 'cone',
            base: [0, 12.2, 0],
            height: 2.1,
            radiusBottom: 0.42,
            radiusTop: 0.05,
            segments: 6,
            material: 'limestone',
          },
        ],
      },
      jeronimos_bell_tower: {
        primitive: 'group',
        children: [
          {
            primitive: 'box',
            from: [-2.8, 0, -2.8],
            to: [2.8, 12.8, 2.8],
            topInset: 0.12,
            material: 'limestone',
          },
          {
            primitive: 'cylinder',
            base: [0, 12.8, 0],
            height: 3.6,
            radius: 2.35,
            segments: 8,
            material: 'limestone',
          },
          {
            primitive: 'dome',
            base: [0, 16.4, 0],
            radius: 2.4,
            height: 2.8,
            segments: 8,
            rings: 4,
            lantern: true,
            material: 'terracotta',
          },
        ],
      },
    },
    primitives: [
      // Raised pedra lioz parvis terrace & steps facing the Tagus
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-18.5, -3.8, -14.5],
        to: [18.5, 0.75, 16.5],
        material: 'ashlar',
      },
      {
        primitive: 'stairs',
        partGroup: 'south_portal_steps',
        from: [0, 0.0, -16.8],
        to: [0, 0.75, -14.5],
        width: 9.5,
        material: 'limestone',
      },
      // Hall-church body (spanning cleanly between the twin west bell towers at x=-12.4 and transept at x=8.5)
      {
        primitive: 'box',
        partGroup: 'church_hall_nave',
        from: [-12.4, 0.75, -11.5],
        to: [8.5, 12.6, 1.5],
        material: 'whitewash',
      },
      // Western narthex bay between the twin bell towers
      {
        primitive: 'box',
        partGroup: 'church_hall_nave',
        from: [-18.0, 0.75, -7.0],
        to: [-12.4, 12.2, -3.0],
        material: 'whitewash',
      },
      // North transept & high altar chancel (Capela-Mor)
      {
        primitive: 'box',
        partGroup: 'transept_and_chancel',
        from: [8.5, 0.75, -12.8],
        to: [18.2, 13.4, 4.2],
        material: 'limestone',
        articulateFacade: true,
      },
      {
        primitive: 'roof',
        partGroup: 'transept_and_chancel',
        from: [8.5, 13.4, -12.8],
        to: [18.2, 15.6, 4.2],
        height: 2.2,
        hipRatio: 0.24,
        material: 'terracotta',
      },
      // Ornate Portal Sul (South Portal by João de Castilho) with carved archivolts & gable tabernacle
      {
        primitive: 'box',
        partGroup: 'portal_sul_frontispiece',
        from: [-3.8, 0.75, -12.55],
        to: [3.8, 12.2, -11.5],
        material: 'limestone',
      },
      {
        primitive: 'arch',
        partGroup: 'portal_sul_arch',
        from: [-2.4, 0.75, -12.95],
        to: [2.4, 0.75, -12.95],
        height: 5.4,
        thickness: 0.85,
        voussoirs: 9,
        material: 'ashlar',
      },
      {
        primitive: 'cone',
        partGroup: 'portal_sul_pinnacle',
        base: [0, 12.2, -12.0],
        height: 3.2,
        radiusBottom: 0.85,
        radiusTop: 0.06,
        segments: 6,
        material: 'limestone',
      },
      // Iterated Manueline buttresses & pinnacles along the south facade (flanking Portal Sul cleanly)
      { shape: 'manueline_buttress', partGroup: 'south_facade_buttresses', position: [-10.5, 0.75, -12.1] },
      { shape: 'manueline_buttress', partGroup: 'south_facade_buttresses', position: [-6.2, 0.75, -12.1] },
      { shape: 'manueline_buttress', partGroup: 'south_facade_buttresses', position: [4.2, 0.75, -12.1] },
      { shape: 'manueline_buttress', partGroup: 'south_facade_buttresses', position: [7.8, 0.75, -12.1] },
      // Twin western bell towers with octagonal belfries & ribbed cupolas (flanking the west narthex)
      { shape: 'jeronimos_bell_tower', partGroup: 'west_bell_towers', position: [-15.2, 0.75, -9.8] },
      { shape: 'jeronimos_bell_tower', partGroup: 'west_bell_towers', position: [-15.2, 0.75, -0.2] },
      // Pitched terracotta roofs over the hall-church & transept (non-overlapping with towers)
      {
        primitive: 'roof',
        partGroup: 'church_nave_roof',
        from: [-12.4, 12.6, -11.5],
        to: [8.5, 16.0, 1.5],
        height: 3.4,
        hipRatio: 0.18,
        material: 'terracotta',
      },
      {
        primitive: 'dome',
        partGroup: 'crossing_lantern_dome',
        base: [13.2, 14.8, -4.2],
        drumHeight: 2.2,
        radius: 3.8,
        height: 3.4,
        segments: 8,
        lantern: true,
        material: 'terracotta',
      },
      // Adjoining Two-Story Manueline Royal Cloister (Claustro Real) on the north side
      {
        primitive: 'box',
        partGroup: 'cloister_courtyard_paving',
        from: [-11.6, 0.75, 1.5],
        to: [6.6, 0.95, 12.2],
        material: 'cobble',
      },
      // Octagonal renaissance fountain in the center of the Claustro Real
      {
        primitive: 'cylinder',
        partGroup: 'cloister_fountain',
        base: [-2.5, 0.95, 6.8],
        height: 1.65,
        radius: 1.55,
        segments: 8,
        material: 'limestone',
      },
      // West, North, and East two-story cloister wings enclosing the courtyard (non-overlapping corners)
      {
        primitive: 'box',
        partGroup: 'cloister_west_wing',
        from: [-15.8, 0.75, 2.6],
        to: [-11.6, 8.6, 12.2],
        material: 'cream_stucco',
      },
      {
        primitive: 'box',
        partGroup: 'cloister_north_wing',
        from: [-15.8, 0.75, 12.2],
        to: [10.8, 8.6, 16.2],
        material: 'cream_stucco',
      },
      {
        primitive: 'box',
        partGroup: 'cloister_east_wing',
        from: [6.6, 0.75, 4.2],
        to: [10.8, 8.6, 12.2],
        material: 'cream_stucco',
      },
      // Cloister inner arcaded wall with round-headed Manueline openings
      {
        primitive: 'wall',
        partGroup: 'cloister_inner_arcade',
        from: [-11.4, 0.95, 11.8],
        to: [6.4, 0.95, 11.8],
        height: 7.4,
        thickness: 0.55,
        material: 'limestone',
        openings: [
          { offset: 3.0, width: 1.8, height: 3.2, sillHeight: 0.2 },
          { offset: 6.8, width: 1.8, height: 3.2, sillHeight: 0.2 },
          { offset: 10.6, width: 1.8, height: 3.2, sillHeight: 0.2 },
          { offset: 14.4, width: 1.8, height: 3.2, sillHeight: 0.2 },
        ],
      },
      // Terracotta hipped roofs over the three cloister ranges (cleanly abutted)
      {
        primitive: 'roof',
        partGroup: 'cloister_north_roof',
        from: [-15.8, 8.6, 12.2],
        to: [10.8, 10.8, 16.2],
        height: 2.2,
        hipRatio: 0.22,
        material: 'terracotta',
      },
      {
        primitive: 'roof',
        partGroup: 'cloister_west_roof',
        from: [-15.8, 8.6, 2.6],
        to: [-11.6, 10.6, 12.0],
        height: 2.0,
        hipRatio: 0.22,
        material: 'terracotta',
      },
      {
        primitive: 'roof',
        partGroup: 'cloister_east_roof',
        from: [6.6, 8.6, 4.2],
        to: [10.8, 10.6, 12.0],
        height: 2.0,
        hipRatio: 0.22,
        material: 'terracotta',
      },
    ],
  },

  // 1550 Lisboa · Sé Patriarcal de Lisboa (Santa Maria Maior)
  // Romanesque-Gothic fortress-cathedral founded 1147 above Alfama: twin square crenellated
  // western bell towers with voxel battlements, deep recessed Romanesque portal, rose oculus,
  // battlemented nave aisles, and octagonal crossing lantern tower (zimbório).
  se_patriarcal_de_lisboa: {
    schemaVersion: '0.4',
    name: 'Sé Patriarcal de Lisboa (Cathedral)',
    width: 24,
    length: 34,
    height: 19.0,
    foundationDepth: 5.5,
    materialKind: 11,
    roofPitch: 3.0,
    waterfront: false,
    shapes: {
      romanesque_bell_tower: {
        primitive: 'group',
        children: [
          // Lower Romanesque ashlar shaft
          {
            primitive: 'box',
            from: [-3.1, 0, -3.1],
            to: [3.1, 10.4, 3.1],
            topInset: 0.14,
            material: 'ashlar',
          },
          // Mid-tower Romanesque stringcourse belt (covers the 10.4m transition cleanly)
          {
            primitive: 'box',
            from: [-3.18, 10.35, -3.18],
            to: [3.18, 10.8, 3.18],
            material: 'limestone',
          },
          // Upper belfry stage with paired arched bell openings
          {
            primitive: 'box',
            from: [-2.95, 10.8, -2.95],
            to: [2.95, 16.8, 2.95],
            material: 'limestone',
          },
          {
            primitive: 'arch',
            from: [-2.1, 11.6, -2.85],
            to: [2.1, 11.6, -2.85],
            height: 4.2,
            thickness: 0.55,
            voussoirs: 7,
            material: 'ashlar',
          },
          {
            primitive: 'arch',
            from: [-2.1, 11.6, 2.85],
            to: [2.1, 11.6, 2.85],
            height: 4.2,
            thickness: 0.55,
            voussoirs: 7,
            material: 'ashlar',
          },
          // Projecting corbel cornice
          {
            primitive: 'box',
            from: [-3.35, 16.8, -3.35],
            to: [3.35, 17.5, 3.35],
            material: 'ashlar',
          },
          // Iconic flat crenellated fortress battlements (sitting flush at y = 17.45)
          {
            primitive: 'blocks',
            gridSize: 0.92,
            origin: [0, 17.45, 0],
            material: 'ashlar',
            runs: [
              { x: [-3, 3], y: 0, z: -3, step: 2 },
              { x: [-3, 3], y: 0, z: 3, step: 2 },
              { x: -3, y: 0, z: [-1, 1], step: 2 },
              { x: 3, y: 0, z: [-1, 1], step: 2 },
            ],
          },
        ],
      },
    },
    primitives: [
      // Stepped Alfama hillside stone terrace plinth
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-11.8, -5.0, -16.2],
        to: [11.8, 0.8, 16.2],
        material: 'ashlar',
      },
      {
        primitive: 'stairs',
        partGroup: 'west_parvis_steps',
        from: [0, 0.0, -18.5],
        to: [0, 0.8, -16.2],
        width: 8.2,
        material: 'ashlar',
      },
      // Fortress-like side aisles & central Romanesque clerestory nave (non-overlapping with west towers)
      {
        primitive: 'box',
        partGroup: 'side_aisles',
        from: [-9.8, 0.8, -9.4],
        to: [9.8, 7.8, 10.5],
        material: 'limestone',
        articulateFacade: true,
      },
      {
        primitive: 'box',
        partGroup: 'central_nave',
        from: [-4.4, 0.8, -13.0],
        to: [4.4, 12.2, -9.4],
        material: 'limestone',
      },
      {
        primitive: 'box',
        partGroup: 'central_nave',
        from: [-5.2, 7.8, -9.4],
        to: [5.2, 12.2, 10.5],
        material: 'limestone',
        articulateFacade: true,
      },
      // Projecting Romanesque transept & Gothic ambulatory apse
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [-11.8, 0.8, 1.5],
        to: [-9.8, 10.8, 7.8],
        material: 'limestone',
        articulateFacade: true,
      },
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [9.8, 0.8, 1.5],
        to: [11.8, 10.8, 7.8],
        material: 'limestone',
        articulateFacade: true,
      },
      {
        primitive: 'box',
        partGroup: 'transept_arms',
        from: [-9.8, 7.8, 1.5],
        to: [9.8, 10.8, 7.8],
        material: 'limestone',
      },
      {
        primitive: 'cylinder',
        partGroup: 'gothic_ambulatory_apse',
        base: [0, 0.8, 11.8],
        height: 9.6,
        radius: 5.2,
        segments: 8,
        material: 'limestone',
      },
      {
        primitive: 'cylinder',
        partGroup: 'gothic_ambulatory_apse',
        base: [0, 10.1, 11.8],
        height: 0.35,
        radius: 5.45,
        segments: 8,
        material: 'ashlar',
      },
      {
        primitive: 'cone',
        partGroup: 'gothic_ambulatory_apse',
        base: [0, 10.45, 11.8],
        height: 2.35,
        radiusBottom: 5.5,
        radiusTop: 0.25,
        segments: 8,
        material: 'terracotta',
      },
      // Deep stepped Romanesque West Portal & Rose Window frontispiece between the twin towers
      {
        primitive: 'arch',
        partGroup: 'west_romanesque_portal',
        from: [-2.8, 0.8, -13.6],
        to: [2.8, 0.8, -13.6],
        height: 5.2,
        thickness: 1.0,
        voussoirs: 9,
        material: 'ashlar',
      },
      // Recessed Rose Window (Rosácea) frame above the portal
      {
        primitive: 'arch',
        partGroup: 'west_rose_window',
        from: [-2.4, 7.2, -13.35],
        to: [2.4, 7.2, -13.35],
        height: 3.4,
        thickness: 0.65,
        voussoirs: 9,
        material: 'ashlar',
      },
      // Twin Crenellated Western Bell Towers
      { shape: 'romanesque_bell_tower', partGroup: 'north_west_tower', position: [-7.6, 0.8, -12.6] },
      { shape: 'romanesque_bell_tower', partGroup: 'south_west_tower', position: [7.6, 0.8, -12.6] },
      // Octagonal crossing lantern tower (Zimbório) with crenellated parapet & pyramidal tile roof
      {
        primitive: 'cylinder',
        partGroup: 'crossing_zimborio_tower',
        base: [0, 14.8, 4.6],
        height: 3.2,
        radius: 4.0,
        segments: 8,
        material: 'ashlar',
      },
      {
        primitive: 'cone',
        partGroup: 'crossing_zimborio_roof',
        base: [0, 18.0, 4.6],
        height: 2.4,
        radiusBottom: 4.15,
        radiusTop: 0.25,
        segments: 8,
        material: 'terracotta',
      },
      // Pitched terracotta roofs over nave and transept
      {
        primitive: 'roof',
        partGroup: 'nave_roof',
        from: [-5.2, 12.2, -9.4],
        to: [5.2, 14.8, 10.5],
        height: 2.6,
        style: 'gable',
        material: 'terracotta',
        wallMaterial: 'limestone',
      },
      {
        primitive: 'roof',
        partGroup: 'transept_roof',
        from: [-11.8, 10.8, 1.5],
        to: [-5.2, 12.4, 7.8],
        height: 1.6,
        hipRatio: 0.22,
        material: 'terracotta',
      },
      {
        primitive: 'roof',
        partGroup: 'transept_roof',
        from: [5.2, 10.8, 1.5],
        to: [11.8, 12.4, 7.8],
        height: 1.6,
        hipRatio: 0.22,
        material: 'terracotta',
      },
    ],
  },

  // 1550–1585 Lisboa · Torreão do Paço da Ribeira & Galeria das Damas
  // Royal waterfront palace turret jutting directly over the Tagus quay between Terreiro do Paço
  // and Ribeira das Naus: battered river bastion plinth with water stairs, 3-story rusticated
  // ashlar turret with artillery casemates & royal library windows, monumental octagonal dome
  // with lantern, and adjoining two-story arcaded Galeria das Damas.
  paco_da_ribeira_torreao: {
    schemaVersion: '0.4',
    name: 'Torreão do Paço da Ribeira (Waterfront Palace Turret)',
    width: 18,
    length: 22,
    height: 20.5,
    foundationDepth: 9.5,
    materialKind: 11,
    roofPitch: 3.2,
    waterfront: true,
    shapes: {
      corner_obelisk_finial: {
        primitive: 'cone',
        base: [0, 0, 0],
        height: 2.1,
        radiusBottom: 0.42,
        radiusTop: 0.06,
        segments: 6,
        material: 'limestone',
      },
    },
    primitives: [
      // Battered stone river bastion plinth rising out of the Tagus channel
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-8.4, -8.5, -10.6],
        to: [8.4, 1.4, 10.6],
        topInset: 0.45,
        material: 'ashlar',
      },
      // Royal river embarkation steps descending to the Tagus waterline
      {
        primitive: 'stairs',
        partGroup: 'royal_water_stairs',
        from: [-11.2, -0.4, -4.5],
        to: [-8.42, 1.4, -4.5],
        width: 3.6,
        material: 'limestone',
      },
      // Lower rusticated artillery & treasury casemate tier
      {
        primitive: 'box',
        partGroup: 'torreao_lower_casemate',
        from: [-7.4, 1.4, -9.4],
        to: [7.4, 6.9, 5.0],
        topInset: 0.22,
        material: 'ashlar',
      },
      // Projecting stone stringcourse belt
      {
        primitive: 'box',
        partGroup: 'torreao_belt_cornice',
        from: [-7.65, 6.9, -9.65],
        to: [7.65, 7.55, 5.2],
        material: 'limestone',
      },
      // Upper two noble stories (Sala da Índia & Royal Library / Map Room)
      {
        primitive: 'box',
        partGroup: 'torreao_noble_stories',
        from: [-7.0, 7.55, -9.0],
        to: [7.0, 14.8, 5.0],
        material: 'whitewash',
      },
      // Seaward Tagus loggia arch & royal balcony on the south face
      {
        primitive: 'box',
        partGroup: 'seaward_royal_balcony',
        from: [-4.2, 7.3, -10.35],
        to: [4.2, 7.9, -9.0],
        material: 'limestone',
      },
      {
        primitive: 'arch',
        partGroup: 'seaward_royal_portal',
        from: [-2.4, 7.9, -9.45],
        to: [2.4, 7.9, -9.45],
        height: 4.4,
        thickness: 0.65,
        voussoirs: 7,
        material: 'limestone',
      },
      // Crowning balustrade cornice & 4 corner Herrerian/Manueline obelisk finials
      {
        primitive: 'box',
        partGroup: 'torreao_crown_cornice',
        from: [-7.45, 14.8, -9.45],
        to: [7.45, 15.65, 5.45],
        material: 'limestone',
      },
      { shape: 'corner_obelisk_finial', partGroup: 'corner_finials', position: [-6.9, 15.65, -8.9] },
      { shape: 'corner_obelisk_finial', partGroup: 'corner_finials', position: [6.9, 15.65, -8.9] },
      { shape: 'corner_obelisk_finial', partGroup: 'corner_finials', position: [-6.9, 15.65, 4.9] },
      { shape: 'corner_obelisk_finial', partGroup: 'corner_finials', position: [6.9, 15.65, 4.9] },
      // Monumental octagonal palace dome & lantern crowning the Torreão
      {
        primitive: 'dome',
        partGroup: 'torreao_imperial_dome',
        base: [0, 15.65, -2.0],
        drumHeight: 2.2,
        radius: 5.6,
        height: 4.8,
        segments: 8,
        rings: 5,
        lantern: true,
        material: 'terracotta',
      },
      // Adjoining landward Galeria das Damas wing with ground-floor stone arch loggia (flush at z = 5.0)
      {
        primitive: 'box',
        partGroup: 'galeria_das_damas_wing',
        from: [-6.2, 1.4, 5.0],
        to: [6.2, 12.2, 10.2],
        material: 'cream_stucco',
      },
      {
        primitive: 'arch',
        partGroup: 'galeria_arcade',
        from: [-4.2, 1.4, 10.55],
        to: [4.2, 1.4, 10.55],
        height: 4.2,
        thickness: 0.70,
        voussoirs: 7,
        material: 'limestone',
      },
      {
        primitive: 'roof',
        partGroup: 'galeria_roof',
        from: [-6.2, 12.2, 5.0],
        to: [6.2, 14.6, 10.2],
        height: 2.4,
        hipRatio: 0.25,
        material: 'terracotta',
      },
    ],
  },

  // 1550–1650 Spanish Main & Iberian Viceregal Port Landmark · Palacio de los Capitanes Generales
  // Two-story governor's palace facing the Plaza de Armas with 5-bay ground-floor radial stone
  // voussoir arcade (soportal), upper noble gallery, corner ashlar mirador towers, and central
  // royal coat-of-arms clock/bell turret.
  palacio_del_gobernador: {
    schemaVersion: '0.4',
    name: 'Palacio de los Capitanes Generales (Governor Palace)',
    width: 28,
    length: 20,
    height: 14.5,
    foundationDepth: 3.8,
    materialKind: 12,
    roofPitch: 2.8,
    waterfront: false,
    shapes: {
      arcade_arch_bay: {
        primitive: 'arch',
        from: [-1.65, 0, 0],
        to: [1.65, 0, 0],
        height: 4.45,
        thickness: 0.68,
        voussoirs: 7,
        openThrough: true,
        material: 'ashlar',
      },
      corner_mirador_tower: {
        primitive: 'group',
        children: [
          {
            primitive: 'box',
            from: [-2.6, 0, -2.6],
            to: [2.6, 12.6, 2.6],
            material: 'limestone',
          },
          {
            primitive: 'roof',
            from: [-2.75, 12.6, -2.75],
            to: [2.75, 14.8, 2.75],
            height: 2.2,
            hipRatio: 0.48,
            material: 'terracotta',
          },
        ],
      },
    },
    primitives: [
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-13.8, -3.5, -9.8],
        to: [13.8, 0.65, 9.8],
        material: 'ashlar',
      },
      // Main two-story palace block set behind the ground-floor vaulted portico (between the corner towers x=-8.4..8.4)
      {
        primitive: 'box',
        partGroup: 'palace_main_hall',
        from: [-8.4, 0.65, -6.2],
        to: [8.4, 9.8, 8.8],
        material: 'whitewash',
      },
      // Upper floor gallery projecting over the ground-floor arcade (between the corner towers)
      {
        primitive: 'box',
        partGroup: 'upper_noble_gallery',
        from: [-8.4, 5.1, -9.0],
        to: [8.4, 9.8, -6.2],
        material: 'cream_stucco',
      },
      // 4-bay ground-floor stone arch soportal along the plaza facade
      {
        primitive: 'repeat',
        partGroup: 'plaza_soportal_arcade',
        count: 4,
        step: [3.8, 0, 0],
        of: {
          shape: 'arcade_arch_bay',
          position: [-5.7, 0.65, -8.8],
        },
      },
      // Twin corner ashlar mirador towers (Torreones Esquineros) flanking the main hall cleanly
      { shape: 'corner_mirador_tower', partGroup: 'west_mirador_tower', position: [-11.0, 0.65, -6.4] },
      { shape: 'corner_mirador_tower', partGroup: 'east_mirador_tower', position: [11.0, 0.65, -6.4] },
      // Central royal heraldic frontispiece & domed clock/bell turret rising above the roof ridge
      {
        primitive: 'box',
        partGroup: 'central_heraldic_tower',
        from: [-2.4, 12.2, -5.8],
        to: [2.4, 14.6, -1.8],
        material: 'limestone',
      },
      {
        primitive: 'dome',
        partGroup: 'central_turret_dome',
        base: [0, 14.6, -3.8],
        radius: 2.0,
        height: 2.1,
        segments: 8,
        lantern: true,
        material: 'terracotta',
      },
      // Hipped terracotta roof over the main palace range (between the corner towers)
      {
        primitive: 'roof',
        partGroup: 'palace_main_roof',
        from: [-8.4, 9.8, -9.0],
        to: [8.4, 12.4, 8.8],
        height: 2.6,
        hipRatio: 0.24,
        material: 'terracotta',
      },
    ],
  },

  // 1550–1650 Acueducto Real de Sillería (Two-Tier Ashlar Stone Arch Aqueduct & Cistern Arcade)
  // Combines voxel-built stepped cutwater piers with repeated lower & upper radial stone voussoir
  // arches and a top stone water channel (specus).
  acueducto_de_piedra: {
    schemaVersion: '0.4',
    name: 'Acueducto Real de Sillería (Royal Stone Aqueduct)',
    width: 32,
    length: 6.5,
    height: 13.2,
    foundationDepth: 4.5,
    materialKind: 11,
    roofPitch: 0.8,
    waterfront: false,
    shapes: {
      lower_aqueduct_arch: {
        primitive: 'arch',
        from: [-2.8, 0, 0],
        to: [2.8, 0, 0],
        height: 6.8,
        thickness: 1.65,
        voussoirs: 9,
        openThrough: true,
        material: 'ashlar',
      },
      upper_aqueduct_arch: {
        primitive: 'arch',
        from: [-2.6, 0, 0],
        to: [2.6, 0, 0],
        height: 4.2,
        thickness: 1.35,
        voussoirs: 7,
        openThrough: true,
        material: 'limestone',
      },
    },
    primitives: [
      {
        primitive: 'box',
        partGroup: 'foundation_plinth',
        from: [-15.8, -4.0, -2.6],
        to: [15.8, 0.5, 2.6],
        material: 'ashlar',
      },
      // Voxel-built stepped cutwater buttresses at each pier base
      {
        primitive: 'blocks',
        partGroup: 'aqueduct_cutwater_piers',
        gridSize: 1.0,
        origin: [0, 0.5, 0],
        material: 'ashlar',
        runs: [
          { x: -14, y: [0, 2], z: [-2, 2] },
          { x: -8, y: [0, 2], z: [-2, 2] },
          { x: -3, y: [0, 2], z: [-2, 2] },
          { x: 3, y: [0, 2], z: [-2, 2] },
          { x: 8, y: [0, 2], z: [-2, 2] },
          { x: 14, y: [0, 2], z: [-2, 2] },
        ],
      },
      // 5 lower monumental stone arches
      {
        primitive: 'repeat',
        partGroup: 'lower_arch_tier',
        count: 5,
        step: [5.6, 0, 0],
        of: {
          shape: 'lower_aqueduct_arch',
          position: [-11.2, 0.5, 0],
        },
      },
      // Mid-tier stone stringcourse belt
      {
        primitive: 'box',
        partGroup: 'mid_tier_cornice',
        from: [-15.4, 7.3, -1.15],
        to: [15.4, 7.95, 1.15],
        material: 'limestone',
      },
      // 5 upper water-carrier arches
      {
        primitive: 'repeat',
        partGroup: 'upper_arch_tier',
        count: 5,
        step: [5.6, 0, 0],
        of: {
          shape: 'upper_aqueduct_arch',
          position: [-11.2, 7.95, 0],
        },
      },
      // Top stone water specus channel & side parapets
      {
        primitive: 'box',
        partGroup: 'aqueduct_water_channel',
        from: [-15.6, 12.15, -1.25],
        to: [15.6, 13.1, 1.25],
        material: 'ashlar',
      },
    ],
  },
  // Ottoman / Maghrebi / Swahili domed Friday mosque with Iznik tile frieze, marble-columned revak portico,
  // clerestory-windowed pewter-lead main dome, 4 corner domes, gilded alem finials & fluted pencil minaret
  ottoman_domed_mosque: {
    schemaVersion: '0.4',
    name: 'Ottoman & Swahili Domed Mosque with Minaret',
    width: 22,
    length: 24,
    height: 28,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-11.2, -4.0, -12.2], to: [11.2, 0.55, 12.2], material: 'ashlar' },
      { primitive: 'stairs', partGroup: 'portico_steps', from: [0, 0.0, -11.9], to: [0, 0.55, -9.9], width: 6.8, parapet: false, material: 'istrian_marble' },
      // Prayer hall cube in sunlit limestone stucco with corner quoins, Iznik glazed tile frieze & carved cornices
      { primitive: 'box', partGroup: 'prayer_hall_walls', from: [-8.6, 0.55, -4.5], to: [8.6, 9.5, 10.2], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'hall_plinth_band', from: [-8.82, 0.55, -4.72], to: [8.82, 1.35, 10.42], material: 'ashlar' },
      { primitive: 'box', partGroup: 'hall_stringcourse', from: [-8.82, 5.15, -4.72], to: [8.82, 5.58, 10.42], material: 'istrian_marble' },
      // Luminous turquoise-cobalt Iznik glazed ceramic tile frieze wrapping the upper prayer hall entablature
      { primitive: 'box', partGroup: 'hall_iznik_frieze', from: [-8.68, 8.35, -4.58], to: [8.68, 9.35, 10.28], material: 'iznik_tile' },
      { primitive: 'box', partGroup: 'hall_cornice', from: [-9.02, 9.35, -4.92], to: [9.02, 10.15, 10.62], material: 'istrian_marble' },
      // Mihrab apse projection with glazed side lancets & fluted leaded semi-dome
      { primitive: 'box', partGroup: 'mihrab_apse', from: [-3.2, 0.55, 10.1], to: [3.2, 7.6, 11.5], material: 'limestone' },
      { primitive: 'box', partGroup: 'mihrab_iznik', from: [-2.6, 6.4, 10.1], to: [2.6, 7.4, 11.58], material: 'iznik_tile' },
      { primitive: 'box', partGroup: 'mihrab_win_l', from: [-2.0, 2.2, 11.46], to: [-0.8, 4.6, 11.60], material: 'window' },
      { primitive: 'box', partGroup: 'mihrab_win_r', from: [0.8, 2.2, 11.46], to: [2.0, 4.6, 11.60], material: 'window' },
      { primitive: 'dome', partGroup: 'mihrab_semidome', base: [0, 7.6, 9.8], radius: 2.15, height: 1.9, rings: 5, segments: 12, material: 'lead_dome' },
      // Real glazed arched prayer-hall casement windows with Istrian stone hoods & sills (west, east & south facades)
      { primitive: 'box', partGroup: 'hall_win_w1', from: [-8.70, 2.1, -1.6], to: [-8.54, 4.45, 0.2], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_w1', from: [-8.84, 4.45, -1.78], to: [-8.54, 4.72, 0.38], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_win_w2', from: [-8.70, 2.1, 2.2], to: [-8.54, 4.45, 4.0], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_w2', from: [-8.84, 4.45, 2.02], to: [-8.54, 4.72, 4.18], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_win_w3', from: [-8.70, 2.1, 6.0], to: [-8.54, 4.45, 7.8], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_w3', from: [-8.84, 4.45, 5.82], to: [-8.54, 4.72, 7.98], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_win_e1', from: [8.54, 2.1, -1.6], to: [8.70, 4.45, 0.2], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_e1', from: [8.54, 4.45, -1.78], to: [8.84, 4.72, 0.38], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_win_e2', from: [8.54, 2.1, 2.2], to: [8.70, 4.45, 4.0], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_e2', from: [8.54, 4.45, 2.02], to: [8.84, 4.72, 4.18], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_win_e3', from: [8.54, 2.1, 6.0], to: [8.70, 4.45, 7.8], material: 'window' },
      { primitive: 'box', partGroup: 'hall_hood_e3', from: [8.54, 4.45, 5.82], to: [8.84, 4.72, 7.98], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'hall_upper_w1', from: [-8.70, 6.05, -0.8], to: [-8.54, 7.85, 0.8], material: 'window' },
      { primitive: 'box', partGroup: 'hall_upper_w2', from: [-8.70, 6.05, 2.4], to: [-8.54, 7.85, 4.0], material: 'window' },
      { primitive: 'box', partGroup: 'hall_upper_w3', from: [-8.70, 6.05, 5.6], to: [-8.54, 7.85, 7.2], material: 'window' },
      { primitive: 'box', partGroup: 'hall_upper_e1', from: [8.54, 6.05, -0.8], to: [8.70, 7.85, 0.8], material: 'window' },
      { primitive: 'box', partGroup: 'hall_upper_e2', from: [8.54, 6.05, 2.4], to: [8.70, 7.85, 4.0], material: 'window' },
      { primitive: 'box', partGroup: 'hall_upper_e3', from: [8.54, 6.05, 5.6], to: [8.70, 7.85, 7.2], material: 'window' },
      // Central fluted pewter-lead hemispherical dome over pierced clerestory drum + 4 corner domes + gilded bronze alem
      { primitive: 'dome', partGroup: 'central_dome', base: [0, 10.1, 3.1], radius: 6.25, height: 5.5, drumHeight: 2.6, rings: 8, segments: 18, material: 'lead_dome', drumMaterial: 'istrian_marble', lantern: false },
      { primitive: 'cylinder', partGroup: 'dome_alem_orb1', base: [0, 18.0, 3.1], radiusBottom: 0.36, radiusTop: 0.36, height: 0.42, segments: 10, material: 'gilded_bronze' },
      { primitive: 'cone', partGroup: 'dome_finial', base: [0, 18.4, 3.1], radiusBottom: 0.22, radiusTop: 0.04, height: 1.85, segments: 8, material: 'gilded_bronze' },
      { primitive: 'dome', partGroup: 'corner_dome_nw', base: [-5.8, 10.1, -2.0], radius: 2.15, height: 1.85, drumHeight: 0.55, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'dome', partGroup: 'corner_dome_ne', base: [5.8, 10.1, -2.0], radius: 2.15, height: 1.85, drumHeight: 0.55, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'dome', partGroup: 'corner_dome_sw', base: [-5.8, 10.1, 8.2], radius: 2.15, height: 1.85, drumHeight: 0.55, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'dome', partGroup: 'corner_dome_se', base: [5.8, 10.1, 8.2], radius: 2.15, height: 1.85, drumHeight: 0.55, rings: 5, segments: 12, material: 'lead_dome' },
      // Triple-arched entrance revak portico with slender Istrian marble columns, Iznik-framed portal & 3 leaded domes
      { primitive: 'arch', partGroup: 'portico_arch_l', from: [-8.4, 0.55, -9.2], to: [-2.8, 0.55, -9.2], height: 5.3, thickness: 0.78, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'portico_arch_c', from: [-2.8, 0.55, -9.2], to: [2.8, 0.55, -9.2], height: 5.7, thickness: 0.78, voussoirs: 11, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'portico_arch_r', from: [2.8, 0.55, -9.2], to: [8.4, 0.55, -9.2], height: 5.3, thickness: 0.78, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      // Portico flanking marble columns & Iznik-tiled muqarnas main portal surround with studded cedar doors
      { primitive: 'cylinder', partGroup: 'portico_col_1', base: [-2.8, 0.55, -9.2], radiusBottom: 0.36, radiusTop: 0.32, height: 3.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'portico_col_2', base: [2.8, 0.55, -9.2], radiusBottom: 0.36, radiusTop: 0.32, height: 3.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'main_portal_surround', from: [-2.35, 0.55, -4.78], to: [2.35, 5.1, -4.44], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'main_portal_iznik', from: [-2.05, 3.8, -4.84], to: [2.05, 4.82, -4.55], material: 'iznik_tile' },
      { primitive: 'box', partGroup: 'main_portal_doors', from: [-1.45, 0.55, -4.85], to: [1.45, 3.85, -4.50], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'portico_win_l', from: [-6.4, 1.9, -4.64], to: [-4.6, 4.1, -4.46], material: 'window' },
      { primitive: 'box', partGroup: 'portico_win_r', from: [4.6, 1.9, -4.64], to: [6.4, 4.1, -4.46], material: 'window' },
      { primitive: 'box', partGroup: 'portico_deck', from: [-8.65, 5.75, -9.72], to: [8.65, 6.38, -4.4], material: 'istrian_marble' },
      { primitive: 'dome', partGroup: 'portico_dome_l', base: [-5.6, 6.35, -7.0], radius: 2.05, height: 1.55, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'dome', partGroup: 'portico_dome_c', base: [0, 6.35, -7.0], radius: 2.25, height: 1.75, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'dome', partGroup: 'portico_dome_r', base: [5.6, 6.35, -7.0], radius: 2.05, height: 1.55, rings: 5, segments: 12, material: 'lead_dome' },
      { primitive: 'cone', partGroup: 'portico_alem_c', base: [0, 8.05, -7.0], radiusBottom: 0.12, radiusTop: 0.03, height: 0.78, segments: 6, material: 'gilded_bronze' },
      // Slender 12-sided Ottoman pencil minaret with chamfered transition, Iznik tile collar, carved şerefe & tall lead spire
      { primitive: 'box', partGroup: 'minaret_base', from: [8.2, 0.55, -6.2], to: [11.0, 6.4, -3.4], material: 'ashlar' },
      { primitive: 'box', partGroup: 'minaret_transition', from: [8.35, 6.4, -6.05], to: [10.85, 7.6, -3.55], material: 'istrian_marble', topInset: 0.25 },
      { primitive: 'cylinder', partGroup: 'minaret_shaft', base: [9.6, 7.55, -4.8], radiusBottom: 1.15, radiusTop: 0.90, height: 13.6, segments: 14, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'minaret_iznik_band', base: [9.6, 11.4, -4.8], radiusBottom: 1.13, radiusTop: 1.11, height: 0.72, segments: 14, material: 'iznik_tile' },
      { primitive: 'cylinder', partGroup: 'minaret_serefe_corbel', base: [9.6, 17.4, -4.8], radiusBottom: 0.98, radiusTop: 1.56, height: 0.95, segments: 14, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'minaret_parapet', base: [9.6, 18.35, -4.8], radiusBottom: 1.58, radiusTop: 1.58, height: 0.98, segments: 14, material: 'iznik_tile' },
      { primitive: 'cylinder', partGroup: 'minaret_parapet_cap', base: [9.6, 19.33, -4.8], radiusBottom: 1.62, radiusTop: 1.62, height: 0.18, segments: 14, material: 'istrian_marble' },
      { primitive: 'cone', partGroup: 'minaret_spire', base: [9.6, 21.1, -4.8], radiusBottom: 0.94, radiusTop: 0.05, height: 6.4, segments: 14, material: 'lead_dome' },
      { primitive: 'cylinder', partGroup: 'minaret_alem_orb', base: [9.6, 27.35, -4.8], radiusBottom: 0.20, radiusTop: 0.20, height: 0.24, segments: 8, material: 'gilded_bronze' },
      { primitive: 'cone', partGroup: 'minaret_alem', base: [9.6, 27.55, -4.8], radiusBottom: 0.14, radiusTop: 0.03, height: 1.05, segments: 8, material: 'gilded_bronze' },
    ],
  },
  // Fortified Mediterranean / Hormuzi / Swahili arched courtyard caravanserai & merchant han with Iznik pishtaq,
  // two-storey courtyard cloister arcades, domed shadirvan fountain pavilion & physical merchant bazaar goods
  med_oriental_caravanserai: {
    schemaVersion: '0.4',
    name: 'Courtyard Caravanserai & Coral-Rag Fondaco',
    width: 24,
    length: 24,
    height: 10.5,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-12.2, -4.0, -12.2], to: [12.2, 0.45, 12.2], material: 'ashlar' },
      // Courtyard cobble paving & central octagonal shadirvan fountain with turquoise-tiled water basin & domed canopy
      { primitive: 'box', partGroup: 'courtyard_floor', from: [-7.6, 0.45, -7.6], to: [7.6, 0.65, 7.6], material: 'cobble' },
      { primitive: 'cylinder', partGroup: 'court_fountain_basin', base: [0, 0.65, 0], radiusBottom: 2.2, radiusTop: 2.3, height: 0.92, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'court_fountain_water', base: [0, 1.48, 0], radiusBottom: 1.85, radiusTop: 1.85, height: 0.12, segments: 8, material: 'iznik_tile' },
      { primitive: 'cylinder', partGroup: 'court_fountain_pedestal', base: [0, 1.55, 0], radiusBottom: 0.48, radiusTop: 0.34, height: 1.35, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'fountain_col_1', base: [-1.85, 0.65, -1.85], radiusBottom: 0.16, radiusTop: 0.14, height: 3.1, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'fountain_col_2', base: [1.85, 0.65, -1.85], radiusBottom: 0.16, radiusTop: 0.14, height: 3.1, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'fountain_col_3', base: [-1.85, 0.65, 1.85], radiusBottom: 0.16, radiusTop: 0.14, height: 3.1, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'fountain_col_4', base: [1.85, 0.65, 1.85], radiusBottom: 0.16, radiusTop: 0.14, height: 3.1, segments: 8, material: 'istrian_marble' },
      { primitive: 'dome', partGroup: 'fountain_canopy', base: [0, 3.72, 0], radius: 2.65, height: 1.45, rings: 5, segments: 10, material: 'lead_dome' },
      { primitive: 'cone', partGroup: 'fountain_finial', base: [0, 5.15, 0], radiusBottom: 0.12, radiusTop: 0.03, height: 0.68, segments: 6, material: 'gilded_bronze' },
      // Physical furnished merchant goods inside the open courtyard (spice crates, terracotta amphorae, rolled carpets & benches)
      { primitive: 'box', partGroup: 'court_crates_w1', from: [-6.4, 0.65, -2.8], to: [-5.1, 1.65, -1.6], material: 'oak' },
      { primitive: 'box', partGroup: 'court_crates_w2', from: [-6.3, 1.65, -2.6], to: [-5.3, 2.42, -1.8], material: 'timber' },
      { primitive: 'box', partGroup: 'court_carpets_w', from: [-6.4, 0.65, 1.4], to: [-5.0, 1.38, 3.4], material: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'court_amphora_e1', base: [5.7, 0.65, -2.4], radiusBottom: 0.28, radiusTop: 0.34, height: 0.95, segments: 8, material: 'terracotta' },
      { primitive: 'cylinder', partGroup: 'court_amphora_e2', base: [6.3, 0.65, -1.7], radiusBottom: 0.26, radiusTop: 0.32, height: 0.88, segments: 8, material: 'terracotta' },
      { primitive: 'box', partGroup: 'court_crates_e', from: [5.1, 0.65, 1.6], to: [6.4, 1.55, 3.1], material: 'oak' },
      { primitive: 'box', partGroup: 'court_bench_s1', from: [-3.8, 0.65, 5.6], to: [-1.4, 1.22, 6.3], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'court_bench_s2', from: [1.4, 0.65, 5.6], to: [3.8, 1.22, 6.3], material: 'istrian_marble' },
      // Four perimeter two-storey limestone/coral-rag wings enclosing the open merchant court
      { primitive: 'box', partGroup: 'wing_north_l', from: [-11.8, 0.45, -11.8], to: [-2.8, 8.2, -7.4], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'wing_north_r', from: [2.8, 0.45, -11.8], to: [11.8, 8.2, -7.4], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'wing_south', from: [-11.8, 0.45, 7.4], to: [11.8, 8.2, 11.8], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'wing_west', from: [-11.8, 0.45, -7.4], to: [-7.4, 8.2, 7.4], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'wing_east', from: [7.4, 0.45, -7.4], to: [11.8, 8.2, 7.4], material: 'cream_stucco' },
      // Inner courtyard ground-floor arched merchant cloister arcades & upper cedar veranda galleries
      { primitive: 'arch', partGroup: 'court_arch_s1', from: [-7.2, 0.65, 7.15], to: [-2.4, 0.65, 7.15], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_s2', from: [-2.4, 0.65, 7.15], to: [2.4, 0.65, 7.15], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_s3', from: [2.4, 0.65, 7.15], to: [7.2, 0.65, 7.15], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_w1', from: [-7.15, 0.65, -6.8], to: [-7.15, 0.65, -2.2], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_w2', from: [-7.15, 0.65, -2.2], to: [-7.15, 0.65, 2.4], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_w3', from: [-7.15, 0.65, 2.4], to: [-7.15, 0.65, 7.0], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_e1', from: [7.15, 0.65, 7.0], to: [7.15, 0.65, 2.4], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_e2', from: [7.15, 0.65, 2.4], to: [7.15, 0.65, -2.2], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'court_arch_e3', from: [7.15, 0.65, -2.2], to: [7.15, 0.65, -6.8], height: 3.6, thickness: 0.65, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'box', partGroup: 'gallery_band_s', from: [-7.5, 4.2, 6.55], to: [7.5, 4.58, 7.45], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_rail_s', from: [-7.4, 5.2, 6.58], to: [7.4, 5.42, 6.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_s1', from: [-6.76, 4.55, 6.58], to: [-6.58, 5.38, 6.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_s2', from: [-2.48, 4.55, 6.58], to: [-2.30, 5.38, 6.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_s3', from: [2.30, 4.55, 6.58], to: [2.48, 5.38, 6.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_s4', from: [6.58, 4.55, 6.58], to: [6.76, 5.38, 6.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_band_w', from: [-7.45, 4.2, -7.4], to: [-6.55, 4.58, 7.4], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_rail_w', from: [-6.76, 5.2, -7.4], to: [-6.58, 5.42, 7.2], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_w1', from: [-6.76, 4.55, -6.9], to: [-6.58, 5.38, -6.72], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_w2', from: [-6.76, 4.55, -2.3], to: [-6.58, 5.38, -2.12], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_w3', from: [-6.76, 4.55, 2.3], to: [-6.58, 5.38, 2.48], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_band_e', from: [6.55, 4.2, -7.4], to: [7.45, 4.58, 7.4], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_rail_e', from: [6.58, 5.2, -7.4], to: [6.76, 5.42, 7.2], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_e1', from: [6.58, 4.55, -6.9], to: [6.76, 5.38, -6.72], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_e2', from: [6.58, 4.55, -2.3], to: [6.76, 5.38, -2.12], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'gallery_post_e3', from: [6.58, 4.55, 2.3], to: [6.76, 5.38, 2.48], material: 'dark_wood' },
      // Inner upper-storey glazed merchant lodging windows around courtyard
      { primitive: 'box', partGroup: 'court_win_s1', from: [-5.6, 5.2, 7.34], to: [-4.0, 6.9, 7.50], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_s2', from: [-0.8, 5.2, 7.34], to: [0.8, 6.9, 7.50], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_s3', from: [4.0, 5.2, 7.34], to: [5.6, 6.9, 7.50], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_w1', from: [-7.50, 5.2, -4.6], to: [-7.34, 6.9, -3.0], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_w2', from: [-7.50, 5.2, 0.2], to: [-7.34, 6.9, 1.8], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_e1', from: [7.34, 5.2, -4.6], to: [7.50, 6.9, -3.0], material: 'window' },
      { primitive: 'box', partGroup: 'court_win_e2', from: [7.34, 5.2, 0.2], to: [7.50, 6.9, 1.8], material: 'window' },
      // Outer upper-floor glazed merchant windows along the waterfront facade + split ashlar belt course (keeps iwan arch open!)
      { primitive: 'box', partGroup: 'outer_belt_nl', from: [-12.0, 4.35, -11.96], to: [-2.8, 4.72, -11.6], material: 'limestone' },
      { primitive: 'box', partGroup: 'outer_belt_nr', from: [2.8, 4.35, -11.96], to: [12.0, 4.72, -11.6], material: 'limestone' },
      { primitive: 'box', partGroup: 'outer_win_l1', from: [-9.2, 5.2, -11.83], to: [-7.6, 6.95, -11.75], material: 'window' },
      { primitive: 'box', partGroup: 'outer_win_l2', from: [-6.0, 5.2, -11.83], to: [-4.4, 6.95, -11.75], material: 'window' },
      { primitive: 'box', partGroup: 'outer_win_r1', from: [4.4, 5.2, -11.83], to: [6.0, 6.95, -11.75], material: 'window' },
      { primitive: 'box', partGroup: 'outer_win_r2', from: [7.6, 5.2, -11.83], to: [9.2, 6.95, -11.75], material: 'window' },
      // Monumental central vaulted iwan / pishtaq gateway with turquoise Iznik tile frieze & open cedar gate leaves
      { primitive: 'arch', partGroup: 'iwan_portal', from: [-2.8, 0.45, -9.6], to: [2.8, 0.45, -9.6], height: 7.4, thickness: 4.4, voussoirs: 11, openThrough: true, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'iwan_gate_leaf_l', from: [-2.72, 0.45, -11.2], to: [-2.42, 4.4, -9.4], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'iwan_gate_leaf_r', from: [2.42, 0.45, -11.2], to: [2.72, 4.4, -9.4], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'iwan_iznik_frieze', from: [-3.30, 7.85, -12.18], to: [3.30, 9.15, -7.2], material: 'iznik_tile' },
      { primitive: 'box', partGroup: 'iwan_crown', from: [-3.48, 9.15, -12.30], to: [3.48, 10.65, -7.1], material: 'istrian_marble' },
      // Crenellated flat Mediterranean/Swahili roof parapets along all four facades
      { primitive: 'wall', partGroup: 'parapet_n', from: [-11.8, 8.2, -11.55], to: [11.8, 8.2, -11.55], height: 0.75, thickness: 0.5, material: 'limestone', crenellated: true, merlonWidth: 0.9, merlonGap: 0.7, merlonHeight: 0.65 },
      { primitive: 'wall', partGroup: 'parapet_s', from: [11.8, 8.2, 11.55], to: [-11.8, 8.2, 11.55], height: 0.75, thickness: 0.5, material: 'limestone', crenellated: true, merlonWidth: 0.9, merlonGap: 0.7, merlonHeight: 0.65 },
      { primitive: 'wall', partGroup: 'parapet_w', from: [-11.55, 8.2, 11.8], to: [-11.55, 8.2, -11.8], height: 0.75, thickness: 0.5, material: 'limestone', crenellated: true, merlonWidth: 0.9, merlonGap: 0.7, merlonHeight: 0.65 },
      { primitive: 'wall', partGroup: 'parapet_e', from: [11.55, 8.2, -11.8], to: [11.55, 8.2, 11.8], height: 0.75, thickness: 0.5, material: 'limestone', crenellated: true, merlonWidth: 0.9, merlonGap: 0.7, merlonHeight: 0.65 },
      // Four octagonal fortified corner coral-stone towers with upper stone stringcourses & leaded turret caps
      { primitive: 'cylinder', partGroup: 'turret_nw', base: [-10.95, 0.45, -10.95], radiusBottom: 1.65, radiusTop: 1.55, height: 9.8, segments: 8, material: 'ashlar' },
      { primitive: 'cylinder', partGroup: 'turret_nw_cap', base: [-10.95, 10.2, -10.95], radiusBottom: 1.68, radiusTop: 1.68, height: 0.42, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'turret_ne', base: [10.95, 0.45, -10.95], radiusBottom: 1.65, radiusTop: 1.55, height: 9.8, segments: 8, material: 'ashlar' },
      { primitive: 'cylinder', partGroup: 'turret_ne_cap', base: [10.95, 10.2, -10.95], radiusBottom: 1.68, radiusTop: 1.68, height: 0.42, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'turret_sw', base: [-10.95, 0.45, 10.95], radiusBottom: 1.65, radiusTop: 1.55, height: 9.8, segments: 8, material: 'ashlar' },
      { primitive: 'cylinder', partGroup: 'turret_sw_cap', base: [-10.95, 10.2, 10.95], radiusBottom: 1.68, radiusTop: 1.68, height: 0.42, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'turret_se', base: [10.95, 0.45, 10.95], radiusBottom: 1.65, radiusTop: 1.55, height: 9.8, segments: 8, material: 'ashlar' },
      { primitive: 'cylinder', partGroup: 'turret_se_cap', base: [10.95, 10.2, 10.95], radiusBottom: 1.68, radiusTop: 1.68, height: 0.42, segments: 8, material: 'istrian_marble' },
    ],
  },
  // Venetian Gothic / Renaissance waterfront palazzo with Istrian marble water-gate arcade, striped mooring pali,
  // 5-bay pentafora loggia, individually balustered marble balcony, Venetian coral-ochre intonaco & bell chimneys
  venetian_palazzo_loggia: {
    schemaVersion: '0.4',
    name: 'Palazzo Veneziano (Venetian Waterfront Loggia)',
    width: 20,
    length: 16,
    height: 15.5,
    foundationDepth: 4.5,
    materialKind: 12,
    roofPitch: 2.2,
    waterfront: true,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-10.2, -4.5, -8.2], to: [10.2, 0.55, 8.2], material: 'istrian_marble' },
      // Canal water-gate landing steps & flanking painted Venetian mooring poles (pali da casada)
      { primitive: 'box', partGroup: 'water_step1', from: [-3.2, -0.35, -8.62], to: [3.2, 0.18, -8.1], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'water_step2', from: [-3.2, 0.18, -8.40], to: [3.2, 0.55, -8.1], material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'palo_l1', base: [-4.6, -2.5, -8.48], radiusBottom: 0.16, radiusTop: 0.14, height: 5.4, segments: 8, material: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'palo_l1_cap', base: [-4.6, 2.85, -8.48], radiusBottom: 0.18, radiusTop: 0.12, height: 0.35, segments: 8, material: 'gilded_bronze' },
      { primitive: 'cylinder', partGroup: 'palo_r1', base: [4.6, -2.5, -8.48], radiusBottom: 0.16, radiusTop: 0.14, height: 5.4, segments: 8, material: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'palo_r1_cap', base: [4.6, 2.85, -8.48], radiusBottom: 0.18, radiusTop: 0.12, height: 0.35, segments: 8, material: 'gilded_bronze' },
      // Ground-floor Istrian marble water-gate arcade (porte d'acqua) with recessed oak studded double doors
      { primitive: 'box', partGroup: 'ground_core', from: [-9.8, 0.55, -5.6], to: [9.8, 4.6, 7.8], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'water_gate_door', from: [-1.85, 0.55, -5.75], to: [1.85, 3.85, -5.45], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'ground_win_l', from: [-7.4, 1.5, -5.74], to: [-5.8, 3.5, -5.56], material: 'window' },
      { primitive: 'box', partGroup: 'ground_win_r', from: [5.8, 1.5, -5.74], to: [7.4, 3.5, -5.56], material: 'window' },
      { primitive: 'arch', partGroup: 'water_gate_l', from: [-8.4, 0.55, -7.6], to: [-2.8, 0.55, -7.6], height: 4.05, thickness: 0.88, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'water_gate_c', from: [-2.8, 0.55, -7.6], to: [2.8, 0.55, -7.6], height: 4.05, thickness: 0.88, voussoirs: 11, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'water_gate_r', from: [2.8, 0.55, -7.6], to: [8.4, 0.55, -7.6], height: 4.05, thickness: 0.88, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      // Piano nobile in aged Venetian coral-ochre intonaco plaster with Istrian marble corner quoins & 5-bay pentafora loggia
      { primitive: 'box', partGroup: 'piano_nobile_l', from: [-9.8, 4.6, -7.8], to: [-5.2, 9.6, 7.8], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'piano_nobile_r', from: [5.2, 4.6, -7.8], to: [9.8, 9.6, 7.8], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'piano_nobile_back', from: [-5.2, 4.6, -5.4], to: [5.2, 9.6, 7.8], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'quoin_nw', from: [-9.96, 4.6, -7.96], to: [-9.15, 13.0, -7.15], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'quoin_ne', from: [9.15, 4.6, -7.96], to: [9.96, 13.0, -7.15], material: 'istrian_marble' },
      // Recessed glazed salon casement bays visible inside the open piano-nobile loggia
      { primitive: 'box', partGroup: 'loggia_salon_win1', from: [-3.8, 5.2, -5.54], to: [-1.8, 8.7, -5.36], material: 'window' },
      { primitive: 'box', partGroup: 'loggia_salon_win2', from: [-1.0, 5.2, -5.54], to: [1.0, 8.8, -5.36], material: 'window' },
      { primitive: 'box', partGroup: 'loggia_salon_win3', from: [1.8, 5.2, -5.54], to: [3.8, 8.7, -5.36], material: 'window' },
      // Projecting Istrian marble balcony with individual turned stone balusters & top rail (zero solid block wall!)
      { primitive: 'box', partGroup: 'loggia_balcony_slab', from: [-5.5, 4.48, -8.58], to: [5.5, 4.86, -7.55], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'loggia_balcony_rail', from: [-5.5, 5.65, -8.56], to: [5.5, 5.88, -8.28], material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_1', base: [-5.2, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_2', base: [-4.0, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_3', base: [-2.8, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_4', base: [-1.6, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_5', base: [-0.4, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_6', base: [0.4, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_7', base: [1.6, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_8', base: [2.8, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_9', base: [4.0, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_10', base: [5.2, 4.86, -8.42], radiusBottom: 0.11, radiusTop: 0.09, height: 0.80, segments: 8, material: 'istrian_marble' },
      // 4-bay Istrian marble Venetian Gothic loggia arcade on slender marble shafts
      { primitive: 'arch', partGroup: 'loggia_1', from: [-5.2, 4.6, -7.45], to: [-2.6, 4.6, -7.45], height: 4.85, thickness: 0.60, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'loggia_2', from: [-2.6, 4.6, -7.45], to: [0.0, 4.6, -7.45], height: 4.85, thickness: 0.60, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'loggia_3', from: [0.0, 4.6, -7.45], to: [2.6, 4.6, -7.45], height: 4.85, thickness: 0.60, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'loggia_4', from: [2.6, 4.6, -7.45], to: [5.2, 4.6, -7.45], height: 4.85, thickness: 0.60, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      // Flanking tall glazed Venetian windows with Istrian marble cornices & sills
      { primitive: 'box', partGroup: 'pn_win_l', from: [-8.1, 5.65, -7.92], to: [-6.3, 8.55, -7.74], material: 'window' },
      { primitive: 'box', partGroup: 'pn_hood_l', from: [-8.35, 8.55, -8.12], to: [-6.05, 8.88, -7.74], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pn_sill_l', from: [-8.30, 5.42, -8.08], to: [-6.10, 5.65, -7.74], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pn_win_r', from: [6.3, 5.65, -7.92], to: [8.1, 8.55, -7.74], material: 'window' },
      { primitive: 'box', partGroup: 'pn_hood_r', from: [6.05, 8.55, -8.12], to: [8.35, 8.88, -7.74], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pn_sill_r', from: [6.10, 5.42, -8.08], to: [8.30, 5.65, -7.74], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'mid_stringcourse', from: [-10.08, 9.45, -8.08], to: [10.08, 9.88, 8.08], material: 'istrian_marble' },
      // Upper storey in Venetian coral-ochre plaster with central marble-divided trifora & flanking glazed windows
      { primitive: 'box', partGroup: 'upper_storey', from: [-9.8, 9.85, -7.8], to: [9.8, 13.0, 7.8], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'up_win_1', from: [-8.0, 10.35, -7.92], to: [-6.4, 12.25, -7.74], material: 'window' },
      { primitive: 'box', partGroup: 'up_win_2', from: [-3.0, 10.35, -7.92], to: [-1.5, 12.25, -7.74], material: 'window' },
      { primitive: 'cylinder', partGroup: 'trifora_col_l', base: [-1.1, 10.35, -7.88], radiusBottom: 0.14, radiusTop: 0.13, height: 1.92, segments: 8, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'up_win_3', from: [-0.75, 10.35, -7.92], to: [0.75, 12.35, -7.74], material: 'window' },
      { primitive: 'cylinder', partGroup: 'trifora_col_r', base: [1.1, 10.35, -7.88], radiusBottom: 0.14, radiusTop: 0.13, height: 1.92, segments: 8, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'up_win_4', from: [1.5, 10.35, -7.92], to: [3.0, 12.25, -7.74], material: 'window' },
      { primitive: 'box', partGroup: 'up_win_5', from: [6.4, 10.35, -7.92], to: [8.0, 12.25, -7.74], material: 'window' },
      { primitive: 'box', partGroup: 'cornice_band', from: [-10.22, 12.82, -8.22], to: [10.22, 13.38, 8.22], material: 'istrian_marble' },
      { primitive: 'roof', partGroup: 'palazzo_roof', from: [-9.8, 13.35, -7.8], to: [9.8, 13.35, 7.8], height: 2.15, overhang: 0.38, hipRatio: 0.35, material: 'terracotta', wallMaterial: 'venetian_plaster' },
      // Signature flared Venetian bell-top funnel chimneys
      { primitive: 'cylinder', partGroup: 'chimney_l_shaft', base: [-6.8, 13.4, 2.2], radiusBottom: 0.44, radiusTop: 0.42, height: 1.35, segments: 8, material: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'chimney_l_bell', base: [-6.8, 14.7, 2.2], radiusBottom: 0.42, radiusTop: 0.88, height: 1.15, segments: 10, material: 'terracotta' },
      { primitive: 'cylinder', partGroup: 'chimney_r_shaft', base: [6.8, 13.4, 2.2], radiusBottom: 0.44, radiusTop: 0.42, height: 1.35, segments: 8, material: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'chimney_r_bell', base: [6.8, 14.7, 2.2], radiusBottom: 0.42, radiusTop: 0.88, height: 1.15, segments: 10, material: 'terracotta' },
    ],
  },
  // Indo-Portuguese Jesuit Baroque basilica (Velha Goa · Malaca · Macau) with paired Corinthian pilasters,
  // scrollwork volute pediment, circular rose-window oculus, open-arched bell towers with hanging bronze bells & cloisters
  indo_portuguese_basilica: {
    schemaVersion: '0.4',
    name: 'Basílica Indo-Portuguesa (Goa · Malaca · Macau)',
    width: 22,
    length: 30,
    height: 18.5,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 3.0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-11.2, -4.0, -15.2], to: [11.2, 0.55, 15.2], material: 'ashlar' },
      { primitive: 'stairs', partGroup: 'basilica_steps', from: [0, 0.0, -15.4], to: [0, 0.55, -13.9], width: 9.6, parapet: false, material: 'istrian_marble' },
      // Broad limewashed nave with rhythm of glazed clerestory windows & terracotta pitched roof
      { primitive: 'box', partGroup: 'nave_body', from: [-7.6, 0.55, -10.5], to: [7.6, 11.4, 14.2], material: 'whitewash' },
      { primitive: 'box', partGroup: 'nave_win_w1', from: [-7.72, 6.8, -6.4], to: [-7.54, 9.6, -4.6], material: 'window' },
      { primitive: 'box', partGroup: 'nave_win_w2', from: [-7.72, 6.8, -0.8], to: [-7.54, 9.6, 1.0], material: 'window' },
      { primitive: 'box', partGroup: 'nave_win_w3', from: [-7.72, 6.8, 4.8], to: [-7.54, 9.6, 6.6], material: 'window' },
      { primitive: 'box', partGroup: 'nave_win_e1', from: [7.54, 6.8, -6.4], to: [7.72, 9.6, -4.6], material: 'window' },
      { primitive: 'box', partGroup: 'nave_win_e2', from: [7.54, 6.8, -0.8], to: [7.72, 9.6, 1.0], material: 'window' },
      { primitive: 'box', partGroup: 'nave_win_e3', from: [7.54, 6.8, 4.8], to: [7.72, 9.6, 6.6], material: 'window' },
      { primitive: 'roof', partGroup: 'nave_roof', from: [-7.8, 11.4, -10.6], to: [7.8, 11.4, 14.4], height: 3.4, overhang: 0.55, hipRatio: 0.15, material: 'terracotta', wallMaterial: 'whitewash' },
      // Triple-arched shaded monsoon narthex porch with carved teak triple cathedral portals inside
      { primitive: 'arch', partGroup: 'narthex_l', from: [-7.5, 0.55, -13.8], to: [-2.5, 0.55, -13.8], height: 5.15, thickness: 0.95, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'narthex_c', from: [-2.5, 0.55, -13.8], to: [2.5, 0.55, -13.8], height: 5.75, thickness: 0.95, voussoirs: 11, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'narthex_r', from: [2.5, 0.55, -13.8], to: [7.5, 0.55, -13.8], height: 5.15, thickness: 0.95, voussoirs: 9, openThrough: true, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'portal_door_c', from: [-1.55, 0.55, -10.72], to: [1.55, 4.65, -10.40], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'portal_door_l', from: [-5.65, 0.55, -10.72], to: [-3.95, 3.85, -10.40], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'portal_door_r', from: [3.95, 0.55, -10.72], to: [5.65, 3.85, -10.40], material: 'dark_wood' },
      // Grand 3-tier Jesuit Baroque facade with paired Corinthian pilasters, entablatures & glazed choir windows
      { primitive: 'box', partGroup: 'facade_upper', from: [-7.8, 5.65, -14.2], to: [7.8, 12.6, -10.4], material: 'whitewash' },
      { primitive: 'box', partGroup: 'facade_cornice1', from: [-8.25, 5.55, -14.58], to: [8.25, 6.08, -13.8], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'facade_cornice2', from: [-8.25, 12.2, -14.58], to: [8.25, 12.78, -13.8], material: 'istrian_marble' },
      // Paired Corinthian pilasters with plinth bases & capitals
      { primitive: 'box', partGroup: 'pilaster_1a', from: [-7.1, 6.08, -14.48], to: [-6.55, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_1b', from: [-6.35, 6.08, -14.48], to: [-5.80, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_2a', from: [-3.05, 6.08, -14.48], to: [-2.50, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_2b', from: [-2.30, 6.08, -14.48], to: [-1.75, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_3a', from: [1.75, 6.08, -14.48], to: [2.30, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_3b', from: [2.50, 6.08, -14.48], to: [3.05, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_4a', from: [5.80, 6.08, -14.48], to: [6.35, 12.2, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pilaster_4b', from: [6.55, 6.08, -14.48], to: [7.10, 12.2, -14.12], material: 'istrian_marble' },
      // Real glazed facade choir windows with projecting carved triangular stone hoods
      { primitive: 'box', partGroup: 'facade_win_l', from: [-5.25, 7.35, -14.35], to: [-3.65, 10.55, -14.12], material: 'window' },
      { primitive: 'box', partGroup: 'facade_hood_l', from: [-5.48, 10.55, -14.58], to: [-3.42, 10.92, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'facade_win_c', from: [-1.15, 7.55, -14.35], to: [1.15, 10.95, -14.12], material: 'window' },
      { primitive: 'box', partGroup: 'facade_hood_c', from: [-1.42, 10.95, -14.60], to: [1.42, 11.35, -14.12], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'facade_win_r', from: [3.65, 7.35, -14.35], to: [5.25, 10.55, -14.12], material: 'window' },
      { primitive: 'box', partGroup: 'facade_hood_r', from: [3.42, 10.55, -14.58], to: [5.48, 10.92, -14.12], material: 'istrian_marble' },
      // Stepped Indo-Portuguese Baroque scrollwork volute pediment with circular stone-ring rose window & gilded cross
      { primitive: 'box', partGroup: 'pediment_tier1', from: [-6.0, 12.75, -14.15], to: [6.0, 15.1, -12.6], material: 'whitewash' },
      { primitive: 'box', partGroup: 'volute_l1', from: [-7.35, 12.75, -14.35], to: [-5.95, 14.0, -13.1], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'volute_r1', from: [5.95, 12.75, -14.35], to: [7.35, 14.0, -13.1], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pediment_oculus_frame', from: [-1.35, 13.05, -14.34], to: [1.35, 14.85, -14.04], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pediment_oculus', from: [-1.05, 13.28, -14.40], to: [1.05, 14.62, -14.06], material: 'window' },
      { primitive: 'box', partGroup: 'pediment_tier2', from: [-3.4, 15.1, -14.05], to: [3.4, 17.25, -12.8], material: 'whitewash' },
      { primitive: 'box', partGroup: 'volute_l2', from: [-4.6, 15.1, -14.25], to: [-3.35, 16.25, -13.1], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'volute_r2', from: [3.35, 15.1, -14.25], to: [4.6, 16.25, -13.1], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pediment_cap', from: [-3.7, 17.15, -14.30], to: [3.7, 17.52, -12.7], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pediment_cross_v', from: [-0.20, 17.5, -13.62], to: [0.20, 19.3, -13.22], material: 'gilded_bronze' },
      { primitive: 'box', partGroup: 'pediment_cross_h', from: [-0.72, 18.45, -13.60], to: [0.72, 18.78, -13.24], material: 'gilded_bronze' },
      // Paired flanking multi-tiered bell towers with open through-arched belfries, suspended gilded-bronze bells & cupolas
      { primitive: 'box', partGroup: 'turret_l_low', from: [-10.8, 0.55, -14.2], to: [-7.6, 10.6, -10.6], material: 'whitewash' },
      { primitive: 'box', partGroup: 'turret_l_belt', from: [-11.0, 10.45, -14.4], to: [-7.4, 10.85, -10.4], material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_l_n', from: [-10.7, 10.8, -13.95], to: [-7.7, 10.8, -13.95], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_l_s', from: [-7.7, 10.8, -10.85], to: [-10.7, 10.8, -10.85], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_l_w', from: [-10.55, 10.8, -10.8], to: [-10.55, 10.8, -14.0], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_l_e', from: [-7.85, 10.8, -14.0], to: [-7.85, 10.8, -10.8], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'bell_beam_l', from: [-10.65, 12.55, -12.56], to: [-7.75, 12.82, -12.24], material: 'dark_wood' },
      { primitive: 'cone', partGroup: 'bell_l', base: [-9.2, 11.48, -12.4], radiusBottom: 0.62, radiusTop: 0.24, height: 1.18, segments: 10, material: 'gilded_bronze' },
      { primitive: 'box', partGroup: 'turret_l_top', from: [-11.0, 13.75, -14.4], to: [-7.4, 14.15, -10.4], material: 'istrian_marble' },
      { primitive: 'dome', partGroup: 'turret_dome_l', base: [-9.2, 14.1, -12.4], radius: 1.58, height: 2.35, drumHeight: 0.65, rings: 6, segments: 12, material: 'terracotta', drumMaterial: 'istrian_marble' },
      { primitive: 'cone', partGroup: 'turret_finial_l', base: [-9.2, 17.05, -12.4], radiusBottom: 0.14, radiusTop: 0.03, height: 1.05, segments: 6, material: 'gilded_bronze' },
      { primitive: 'box', partGroup: 'turret_r_low', from: [7.6, 0.55, -14.2], to: [10.8, 10.6, -10.6], material: 'whitewash' },
      { primitive: 'box', partGroup: 'turret_r_belt', from: [7.4, 10.45, -14.4], to: [11.0, 10.85, -10.4], material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_r_n', from: [7.7, 10.8, -13.95], to: [10.7, 10.8, -13.95], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_r_s', from: [10.7, 10.8, -10.85], to: [7.7, 10.8, -10.85], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_r_w', from: [7.85, 10.8, -10.8], to: [7.85, 10.8, -14.0], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'arch', partGroup: 'belfry_r_e', from: [10.55, 10.8, -14.0], to: [10.55, 10.8, -10.8], height: 3.1, thickness: 0.58, voussoirs: 7, openThrough: true, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'bell_beam_r', from: [7.75, 12.55, -12.56], to: [10.65, 12.82, -12.24], material: 'dark_wood' },
      { primitive: 'cone', partGroup: 'bell_r', base: [9.2, 11.48, -12.4], radiusBottom: 0.62, radiusTop: 0.24, height: 1.18, segments: 10, material: 'gilded_bronze' },
      { primitive: 'box', partGroup: 'turret_r_top', from: [7.4, 13.75, -14.4], to: [11.0, 14.15, -10.4], material: 'istrian_marble' },
      { primitive: 'dome', partGroup: 'turret_dome_r', base: [9.2, 14.1, -12.4], radius: 1.58, height: 2.35, drumHeight: 0.65, rings: 6, segments: 12, material: 'terracotta', drumMaterial: 'istrian_marble' },
      { primitive: 'cone', partGroup: 'turret_finial_r', base: [9.2, 17.05, -12.4], radiusBottom: 0.14, radiusTop: 0.03, height: 1.05, segments: 6, material: 'gilded_bronze' },
      // Side open-arched monsoon cloister colonnades & shaded terracotta veranda roofs
      { primitive: 'arch', partGroup: 'cloister_w1', from: [-10.2, 0.55, -9.8], to: [-10.2, 0.55, -4.2], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_w2', from: [-10.2, 0.55, -4.2], to: [-10.2, 0.55, 1.4], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_w3', from: [-10.2, 0.55, 1.4], to: [-10.2, 0.55, 7.0], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_w4', from: [-10.2, 0.55, 7.0], to: [-10.2, 0.55, 13.4], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_e1', from: [10.2, 0.55, 13.4], to: [10.2, 0.55, 7.0], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_e2', from: [10.2, 0.55, 7.0], to: [10.2, 0.55, 1.4], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_e3', from: [10.2, 0.55, 1.4], to: [10.2, 0.55, -4.2], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'arch', partGroup: 'cloister_e4', from: [10.2, 0.55, -4.2], to: [10.2, 0.55, -9.8], height: 3.75, thickness: 0.65, voussoirs: 7, openThrough: true, material: 'whitewash' },
      { primitive: 'roof', partGroup: 'veranda_w', from: [-10.6, 4.25, -10.2], to: [-7.6, 4.25, 13.8], height: 1.65, overhang: 0.45, hipRatio: 0.1, material: 'terracotta', wallMaterial: 'whitewash' },
      { primitive: 'roof', partGroup: 'veranda_e', from: [7.6, 4.25, -10.2], to: [10.6, 4.25, 13.8], height: 1.65, overhang: 0.45, hipRatio: 0.1, material: 'terracotta', wallMaterial: 'whitewash' },
    ],
  },
  // East Asian / Japanese 3-tier Tenshu keep (Nagasaki) with battered dark volcanic ishigaki stone fortress base,
  // namako-kabe diamond-tile wainscots, chidori-hafu gable dormers, smoked-charcoal kawara ceramic roofs & gilded shachihoko
  japanese_tenshu_machiya: {
    schemaVersion: '0.4',
    name: 'Japanese Tenshu & Machiya Pavilion (Nagasaki)',
    width: 18,
    length: 18,
    height: 17.5,
    foundationDepth: 4.0,
    materialKind: 10,
    roofPitch: 2.4,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-9.2, -4.0, -9.2], to: [9.2, 0.45, 9.2], material: 'ishigaki_stone' },
      // Battered dark volcanic basalt ishigaki stone fortress foundation with recessed fortified timber yagura-mon gate
      { primitive: 'box', partGroup: 'ishigaki_base', from: [-8.7, 0.45, -8.7], to: [8.7, 4.35, 8.7], material: 'ishigaki_stone', topInset: 0.88 },
      { primitive: 'box', partGroup: 'ishigaki_gate_frame', from: [-2.25, 0.45, -8.75], to: [2.25, 3.65, -7.85], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'ishigaki_gate_recess', from: [-1.65, 0.45, -8.80], to: [1.65, 3.15, -7.90], material: 'recess' },
      // Tier 1: white shikkui plaster over namako-kabe black-and-white diamond tile wainscot, glazed renji-mado windows & kawara roof
      { primitive: 'box', partGroup: 'tier1_namako', from: [-7.0, 4.3, -7.0], to: [7.0, 5.75, 7.0], material: 'namako_kabe' },
      { primitive: 'box', partGroup: 'tier1_hall', from: [-6.9, 5.75, -6.9], to: [6.9, 7.9, 6.9], material: 'whitewash' },
      { primitive: 'box', partGroup: 'tier1_belt', from: [-7.08, 5.62, -7.08], to: [7.08, 5.86, 7.08], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier1_win_n1', from: [-4.6, 6.05, -7.02], to: [-1.8, 7.35, -6.84], material: 'window' },
      { primitive: 'box', partGroup: 'tier1_win_n2', from: [1.8, 6.05, -7.02], to: [4.6, 7.35, -6.84], material: 'window' },
      { primitive: 'box', partGroup: 'tier1_win_s1', from: [-4.6, 6.05, 6.84], to: [-1.8, 7.35, 7.02], material: 'window' },
      { primitive: 'box', partGroup: 'tier1_win_s2', from: [1.8, 6.05, 6.84], to: [4.6, 7.35, 7.02], material: 'window' },
      { primitive: 'box', partGroup: 'tier1_win_w', from: [-7.02, 6.05, -2.4], to: [-6.84, 7.35, 2.4], material: 'window' },
      { primitive: 'box', partGroup: 'tier1_win_e', from: [6.84, 6.05, -2.4], to: [7.02, 7.35, 2.4], material: 'window' },
      { primitive: 'roof', partGroup: 'tier1_eaves', from: [-7.0, 7.75, -7.0], to: [7.0, 7.75, 7.0], height: 2.15, overhang: 1.45, hipRatio: 0.35, material: 'kawara_tile', wallMaterial: 'whitewash' },
      // Projecting triangular chidori-hafu decorative gable dormer on Tier 1 front roof
      { primitive: 'roof', partGroup: 'tier1_chidori_n', from: [-2.4, 8.2, -8.1], to: [2.4, 8.2, -5.2], height: 1.85, overhang: 0.45, style: 'gable', material: 'kawara_tile', wallMaterial: 'whitewash' },
      // Tier 2: inset shikkui & namako-kabe gallery with glazed windows, sweeping smoked-charcoal kawara eaves & chidori-hafu
      { primitive: 'box', partGroup: 'tier2_namako', from: [-5.1, 9.0, -5.1], to: [5.1, 10.15, 5.1], material: 'namako_kabe' },
      { primitive: 'box', partGroup: 'tier2_hall', from: [-5.0, 10.15, -5.0], to: [5.0, 12.25, 5.0], material: 'whitewash' },
      { primitive: 'box', partGroup: 'tier2_belt', from: [-5.18, 10.02, -5.18], to: [5.18, 10.24, 5.18], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier2_win_n', from: [-2.6, 10.45, -5.12], to: [2.6, 11.65, -4.92], material: 'window' },
      { primitive: 'box', partGroup: 'tier2_win_s', from: [-2.6, 10.45, 4.92], to: [2.6, 11.65, 5.12], material: 'window' },
      { primitive: 'box', partGroup: 'tier2_win_w', from: [-5.12, 10.45, -2.2], to: [-4.92, 11.65, 2.2], material: 'window' },
      { primitive: 'box', partGroup: 'tier2_win_e', from: [4.92, 10.45, -2.2], to: [5.12, 11.65, 2.2], material: 'window' },
      { primitive: 'roof', partGroup: 'tier2_eaves', from: [-5.15, 12.05, -5.15], to: [5.15, 12.05, 5.15], height: 1.95, overhang: 1.25, hipRatio: 0.35, material: 'kawara_tile', wallMaterial: 'whitewash' },
      { primitive: 'roof', partGroup: 'tier2_chidori_n', from: [-1.85, 12.35, -6.1], to: [1.85, 12.35, -3.7], height: 1.55, overhang: 0.38, style: 'gable', material: 'kawara_tile', wallMaterial: 'whitewash' },
      // Tier 3: crowning watch pavilion with wrap-around dark-cedar balcony balustrade, glazed shoji windows & gilded shachihoko
      { primitive: 'box', partGroup: 'tier3_deck', from: [-3.95, 13.05, -3.95], to: [3.95, 13.32, 3.95], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_rail_n', from: [-3.92, 13.92, -3.92], to: [3.92, 14.08, -3.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_rail_s', from: [-3.92, 13.92, 3.76], to: [3.92, 14.08, 3.92], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_rail_w', from: [-3.92, 13.92, -3.8], to: [-3.76, 14.08, 3.8], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_rail_e', from: [3.76, 13.92, -3.8], to: [3.92, 14.08, 3.8], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_nw', from: [-3.92, 13.30, -3.92], to: [-3.76, 14.02, -3.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_ne', from: [3.76, 13.30, -3.92], to: [3.92, 14.02, -3.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_sw', from: [-3.92, 13.30, 3.76], to: [-3.76, 14.02, 3.92], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_se', from: [3.76, 13.30, 3.76], to: [3.92, 14.02, 3.92], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_n', from: [-0.08, 13.30, -3.92], to: [0.08, 14.02, -3.76], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_s', from: [-0.08, 13.30, 3.76], to: [0.08, 14.02, 3.92], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_w', from: [-3.92, 13.30, -0.08], to: [-3.76, 14.02, 0.08], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_post_e', from: [3.76, 13.30, -0.08], to: [3.92, 14.02, 0.08], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'tier3_pavilion', from: [-3.15, 13.3, -3.15], to: [3.15, 15.65, 3.15], material: 'whitewash' },
      { primitive: 'box', partGroup: 'tier3_win_n', from: [-2.1, 13.8, -3.26], to: [2.1, 15.1, -3.08], material: 'window' },
      { primitive: 'box', partGroup: 'tier3_win_s', from: [-2.1, 13.8, 3.08], to: [2.1, 15.1, 3.26], material: 'window' },
      { primitive: 'box', partGroup: 'tier3_win_w', from: [-3.26, 13.8, -2.0], to: [-3.08, 15.1, 2.0], material: 'window' },
      { primitive: 'box', partGroup: 'tier3_win_e', from: [3.08, 13.8, -2.0], to: [3.26, 15.1, 2.0], material: 'window' },
      { primitive: 'roof', partGroup: 'tier3_roof', from: [-3.4, 15.5, -3.4], to: [3.4, 15.5, 3.4], height: 2.35, overhang: 1.05, style: 'gable', material: 'kawara_tile', wallMaterial: 'whitewash' },
      // Sculpted gilded-bronze shachihoko carp finials crowning both gable ridge ends
      { primitive: 'cylinder', partGroup: 'shachi_base_n', base: [0, 17.55, -3.15], radiusBottom: 0.28, radiusTop: 0.22, height: 0.42, segments: 8, material: 'gilded_bronze' },
      { primitive: 'cone', partGroup: 'ridge_finial_n', base: [0, 17.95, -3.22], radiusBottom: 0.24, radiusTop: 0.05, height: 1.05, segments: 8, material: 'gilded_bronze' },
      { primitive: 'cylinder', partGroup: 'shachi_base_s', base: [0, 17.55, 3.15], radiusBottom: 0.28, radiusTop: 0.22, height: 0.42, segments: 8, material: 'gilded_bronze' },
      { primitive: 'cone', partGroup: 'ridge_finial_s', base: [0, 17.95, 3.22], radiusBottom: 0.24, radiusTop: 0.05, height: 1.05, segments: 8, material: 'gilded_bronze' },
    ],
  },
  // ---- Regional Vernacular Residential Townhouses (complete streetscapes for global non-Iberian ports) ----
  // Whitewashed limestone & coral-rag flat-parapet courtyard house with Iznik lintel, glazed casements & cedar mashrabiya
  islamic_courtyard_house: {
    schemaVersion: '0.4',
    name: 'Dar / Coral-Rag Courtyard House (Maghreb · Ottoman · Swahili)',
    width: 10,
    length: 10,
    height: 8.2,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-5.1, -4.0, -5.1], to: [5.1, 0.35, 5.1], material: 'ashlar' },
      { primitive: 'box', partGroup: 'house_body', from: [-4.8, 0.35, -4.8], to: [4.8, 7.2, 4.8], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'door_surround', from: [-1.32, 0.35, -4.92], to: [1.32, 3.15, -4.72], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'door_recess', from: [-0.98, 0.35, -4.96], to: [0.98, 2.75, -4.72], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'door_iznik_lintel', from: [-1.15, 2.78, -4.97], to: [1.15, 3.10, -4.72], material: 'iznik_tile' },
      // Projecting upper-storey carved cedar mashrabiya bay window with glazed lattice
      { primitive: 'box', partGroup: 'mashrabiya_bay', from: [-1.95, 3.7, -5.44], to: [1.95, 6.28, -4.75], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'mashrabiya_glass', from: [-1.62, 4.08, -5.50], to: [1.62, 5.95, -5.30], material: 'window' },
      { primitive: 'box', partGroup: 'mashrabiya_hood', from: [-2.18, 6.28, -5.64], to: [2.18, 6.58, -4.75], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'side_win_l', from: [-3.9, 4.3, -4.90], to: [-2.6, 5.8, -4.72], material: 'window' },
      { primitive: 'box', partGroup: 'side_win_r', from: [2.6, 4.3, -4.90], to: [3.9, 5.8, -4.72], material: 'window' },
      // Crenellated flat Mediterranean / Swahili roof terrace parapet & stair bulkhead
      { primitive: 'wall', partGroup: 'parapet_n', from: [-4.8, 7.2, -4.65], to: [4.8, 7.2, -4.65], height: 0.65, thickness: 0.32, material: 'limestone', crenellated: true, merlonWidth: 0.75, merlonGap: 0.55, merlonHeight: 0.45 },
      { primitive: 'wall', partGroup: 'parapet_s', from: [4.8, 7.2, 4.65], to: [-4.8, 7.2, 4.65], height: 0.65, thickness: 0.32, material: 'limestone', crenellated: true, merlonWidth: 0.75, merlonGap: 0.55, merlonHeight: 0.45 },
      { primitive: 'box', partGroup: 'roof_bulkhead', from: [1.5, 7.2, 1.5], to: [4.2, 8.6, 4.2], material: 'cream_stucco' },
    ],
  },
  // Arabian Sea / Hormuz / Alexandria coral-stone merchant house with glazed casements & multi-flue badgir wind-catcher
  islamic_badgir_house: {
    schemaVersion: '0.4',
    name: 'Badgir Wind-Catcher Merchant House (Hormuz · Alexandria · Swahili)',
    width: 10,
    length: 10,
    height: 11.4,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-5.1, -4.0, -5.1], to: [5.1, 0.35, 5.1], material: 'ashlar' },
      { primitive: 'box', partGroup: 'house_body', from: [-4.8, 0.35, -4.8], to: [4.8, 7.4, 4.8], material: 'cream_stucco' },
      { primitive: 'arch', partGroup: 'front_arcade_l', from: [-4.4, 0.35, -4.82], to: [0, 0.35, -4.82], height: 3.1, thickness: 0.45, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'arch', partGroup: 'front_arcade_r', from: [0, 0.35, -4.82], to: [4.4, 0.35, -4.82], height: 3.1, thickness: 0.45, voussoirs: 7, openThrough: false, material: 'limestone' },
      { primitive: 'box', partGroup: 'upper_win_l', from: [-3.3, 4.35, -4.92], to: [-1.5, 6.2, -4.72], material: 'window' },
      { primitive: 'box', partGroup: 'upper_win_r', from: [1.5, 4.35, -4.92], to: [3.3, 6.2, -4.72], material: 'window' },
      { primitive: 'box', partGroup: 'parapet_trim', from: [-4.95, 7.4, -4.95], to: [4.95, 8.15, 4.95], material: 'limestone' },
      // Tall square Persian/Hormuzi badgir wind-catcher shaft with recessed wind scoops & projecting teak pole tips
      { primitive: 'box', partGroup: 'badgir_shaft', from: [-1.62, 8.1, -1.62], to: [1.62, 11.15, 1.62], material: 'cream_stucco' },
      { primitive: 'box', partGroup: 'badgir_vents_ns', from: [-1.15, 9.1, -1.70], to: [1.15, 10.65, 1.70], material: 'recess' },
      { primitive: 'box', partGroup: 'badgir_vents_ew', from: [-1.70, 9.1, -1.15], to: [1.70, 10.65, 1.15], material: 'recess' },
      { primitive: 'box', partGroup: 'badgir_flue_div', from: [-0.14, 9.0, -1.74], to: [0.14, 10.72, 1.74], material: 'limestone' },
      { primitive: 'box', partGroup: 'badgir_poles', from: [-2.15, 8.85, -0.10], to: [2.15, 9.02, 0.10], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'badgir_cap', from: [-1.82, 11.1, -1.82], to: [1.82, 11.52, 1.82], material: 'istrian_marble' },
    ],
  },
  // Venetian coral-ochre intonaco 3-storey townhouse with Istrian water-door, glazed trifora & flared bell chimney
  venetian_townhouse: {
    schemaVersion: '0.4',
    name: 'Casa Veneziana (Venetian Ochre Townhouse)',
    width: 9,
    length: 11,
    height: 12.6,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 1.8,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-4.6, -4.0, -5.6], to: [4.6, 0.4, 5.6], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'ground_stone', from: [-4.4, 0.4, -5.4], to: [4.4, 3.6, 5.4], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'water_door', from: [-1.15, 0.4, -5.52], to: [1.15, 3.05, -5.32], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'upper_stucco', from: [-4.4, 3.6, -5.4], to: [4.4, 10.4, 5.4], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'balcony_ledge', from: [-2.75, 3.55, -6.05], to: [2.75, 3.88, -5.35], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'balcony_rail', from: [-2.72, 4.42, -6.02], to: [2.72, 4.58, -5.84], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'balcony_rail_l', from: [-2.72, 4.42, -6.02], to: [-2.54, 4.58, -5.35], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'balcony_rail_r', from: [2.54, 4.42, -6.02], to: [2.72, 4.58, -5.35], material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_t1', base: [-2.58, 3.86, -5.93], radiusBottom: 0.09, radiusTop: 0.08, height: 0.60, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_t2', base: [-1.29, 3.86, -5.93], radiusBottom: 0.09, radiusTop: 0.08, height: 0.60, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_t3', base: [0.0, 3.86, -5.93], radiusBottom: 0.09, radiusTop: 0.08, height: 0.60, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_t4', base: [1.29, 3.86, -5.93], radiusBottom: 0.09, radiusTop: 0.08, height: 0.60, segments: 8, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'bal_t5', base: [2.58, 3.86, -5.93], radiusBottom: 0.09, radiusTop: 0.08, height: 0.60, segments: 8, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'trifora_l', from: [-2.45, 4.4, -5.52], to: [-1.15, 6.65, -5.32], material: 'window' },
      { primitive: 'box', partGroup: 'trifora_c', from: [-0.68, 4.4, -5.52], to: [0.68, 6.75, -5.32], material: 'window' },
      { primitive: 'box', partGroup: 'trifora_r', from: [1.15, 4.4, -5.52], to: [2.45, 6.65, -5.32], material: 'window' },
      { primitive: 'box', partGroup: 'top_win_l', from: [-2.6, 7.8, -5.52], to: [-1.3, 9.55, -5.32], material: 'window' },
      { primitive: 'box', partGroup: 'top_win_r', from: [1.3, 7.8, -5.52], to: [2.6, 9.55, -5.32], material: 'window' },
      { primitive: 'box', partGroup: 'ven_cornice', from: [-4.6, 10.18, -5.6], to: [4.6, 10.48, 5.6], material: 'istrian_marble' },
      { primitive: 'roof', partGroup: 'ven_roof', from: [-4.5, 10.45, -5.5], to: [4.5, 10.45, 5.5], height: 1.9, overhang: 0.4, hipRatio: 0.25, material: 'terracotta', wallMaterial: 'venetian_plaster' },
      { primitive: 'cylinder', partGroup: 'ven_chimney', base: [2.6, 10.8, 1.8], radiusBottom: 0.34, radiusTop: 0.66, height: 2.0, segments: 8, material: 'terracotta' },
    ],
  },
  // Indo-Portuguese / Malabar / Malacca / Macau whitewashed townhouse with shaded monsoon veranda, glazed oyster-shell windows & wide eaves
  monsoon_veranda_house: {
    schemaVersion: '0.4',
    name: 'Sobrado de Varanda (Goa · Calicut · Malaca · Macau)',
    width: 11.2,
    length: 12.0,
    height: 8.6,
    foundationDepth: 4.0,
    materialKind: 12,
    roofPitch: 2.2,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-5.1, -4.0, -5.6], to: [5.1, 0.45, 5.6], material: 'ashlar' },
      { primitive: 'box', partGroup: 'core_house', from: [-4.8, 0.45, -3.4], to: [4.8, 6.4, 5.2], material: 'whitewash' },
      { primitive: 'box', partGroup: 'porch_door', from: [-1.1, 0.45, -3.54], to: [1.1, 2.85, -3.32], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'porch_win_l', from: [-3.6, 1.2, -3.54], to: [-2.1, 2.75, -3.34], material: 'window' },
      { primitive: 'box', partGroup: 'porch_win_r', from: [2.1, 1.2, -3.54], to: [3.6, 2.75, -3.34], material: 'window' },
      // Shaded ground monsoon porch turned teak columns & overhanging upper veranda balustrade
      { primitive: 'cylinder', partGroup: 'porch_post_l', base: [-4.45, 0.45, -5.05], radiusBottom: 0.22, radiusTop: 0.18, height: 2.95, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'porch_post_cl', base: [-1.45, 0.45, -5.05], radiusBottom: 0.22, radiusTop: 0.18, height: 2.95, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'porch_post_cr', base: [1.45, 0.45, -5.05], radiusBottom: 0.22, radiusTop: 0.18, height: 2.95, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'porch_post_r', base: [4.45, 0.45, -5.05], radiusBottom: 0.22, radiusTop: 0.18, height: 2.95, segments: 8, material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_deck', from: [-4.95, 3.3, -5.48], to: [4.95, 3.65, -3.35], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_rail', from: [-4.90, 4.30, -5.45], to: [4.90, 4.48, -5.24], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_rail_l', from: [-4.90, 4.30, -5.45], to: [-4.72, 4.48, -3.35], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_rail_r', from: [4.72, 4.30, -5.45], to: [4.90, 4.48, -3.35], material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'veranda_post_l', base: [-4.45, 3.62, -5.34], radiusBottom: 0.16, radiusTop: 0.14, height: 2.82, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'veranda_post_cl', base: [-1.45, 3.62, -5.34], radiusBottom: 0.16, radiusTop: 0.14, height: 2.82, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'veranda_post_cr', base: [1.45, 3.62, -5.34], radiusBottom: 0.16, radiusTop: 0.14, height: 2.82, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'veranda_post_r', base: [4.45, 3.62, -5.34], radiusBottom: 0.16, radiusTop: 0.14, height: 2.82, segments: 8, material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_picket_1', from: [-3.02, 3.62, -5.41], to: [-2.88, 4.36, -5.28], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_picket_2', from: [-0.07, 3.62, -5.41], to: [0.07, 4.36, -5.28], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'veranda_picket_3', from: [2.88, 3.62, -5.41], to: [3.02, 4.36, -5.28], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'upper_win_l', from: [-3.5, 4.1, -3.54], to: [-1.7, 5.85, -3.34], material: 'window' },
      { primitive: 'box', partGroup: 'upper_win_c', from: [-0.95, 4.1, -3.54], to: [0.95, 5.85, -3.34], material: 'window' },
      { primitive: 'box', partGroup: 'upper_win_r', from: [1.7, 4.1, -3.54], to: [3.5, 5.85, -3.34], material: 'window' },
      // Wide monsoon terracotta hipped roof sheltering both core house & front veranda
      { primitive: 'roof', partGroup: 'monsoon_roof', from: [-5.0, 6.35, -5.55], to: [5.0, 6.35, 5.35], height: 2.35, overhang: 0.78, hipRatio: 0.4, material: 'terracotta', wallMaterial: 'whitewash' },
    ],
  },
  // Japanese / East Asian 2-storey machiya merchant townhouse with ishigaki footing, namako-kabe & smoked-charcoal kawara roofs
  machiya_townhouse: {
    schemaVersion: '0.4',
    name: 'Machiya Townhouse (Nagasaki · East Asia)',
    width: 9.6,
    length: 11.4,
    height: 8.4,
    foundationDepth: 4.0,
    materialKind: 10,
    roofPitch: 2.1,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-4.35, -4.0, -5.6], to: [4.35, 0.35, 5.6], material: 'ishigaki_stone' },
      // Ground-floor dark cedar timber facade, glazed shoji shopfront behind kōshi wooden lattice & kawara hisashi eave
      { primitive: 'box', partGroup: 'ground_timber', from: [-4.15, 0.35, -5.2], to: [4.15, 3.25, 5.2], material: 'dark_wood' },
      { primitive: 'box', partGroup: 'koshi_shoji', from: [-3.55, 0.75, -5.32], to: [1.55, 2.75, -5.14], material: 'window' },
      { primitive: 'box', partGroup: 'shop_noren', from: [2.05, 0.35, -5.30], to: [3.65, 2.55, -5.14], material: 'recess' },
      { primitive: 'roof', partGroup: 'hisashi_eave', from: [-4.25, 3.2, -5.92], to: [4.25, 3.2, -4.95], height: 0.68, overhang: 0.38, hipRatio: 0.1, material: 'kawara_tile', wallMaterial: 'dark_wood' },
      // Upper whitewashed shikkui plaster floor over namako-kabe base with glazed mushikomado merchant windows
      { primitive: 'box', partGroup: 'upper_namako', from: [-4.20, 3.25, -5.15], to: [4.20, 4.15, 5.20], material: 'namako_kabe' },
      { primitive: 'box', partGroup: 'upper_shikkui', from: [-4.15, 4.15, -5.1], to: [4.15, 6.1, 5.2], material: 'whitewash' },
      { primitive: 'box', partGroup: 'mushikomado_l', from: [-2.8, 4.3, -5.24], to: [-0.8, 5.35, -5.04], material: 'window' },
      { primitive: 'box', partGroup: 'mushikomado_r', from: [0.8, 4.3, -5.24], to: [2.8, 5.35, -5.04], material: 'window' },
      // Deep overhanging smoked-charcoal kawara ceramic pantile gable roof
      { primitive: 'roof', partGroup: 'machiya_roof', from: [-4.25, 6.05, -5.25], to: [4.25, 6.05, 5.35], height: 2.35, overhang: 0.88, style: 'gable', material: 'kawara_tile', wallMaterial: 'whitewash' },
    ],
  },
  // Ancient Egyptian monumental Pylon & Valley Temple (Old Kingdom Giza · 2550 BCE):
  // Battered twin limestone pylon towers, flared cavetto cornice, gilded winged-sun portal lintel,
  // open lotus-columned hypostyle court, and broad ceremonial stone steps toward the Nile Harbor.
  egyptian_valley_temple: {
    schemaVersion: '0.4',
    name: 'Egyptian Pylon & Valley Temple (Giza · 2550 BCE)',
    width: 44.0,
    length: 36.0,
    height: 16.0,
    foundationDepth: 6.5,
    materialKind: 11,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-22.4, -6.5, -18.4], to: [22.4, 0.9, 18.4], material: 'ashlar' },
      // Broad ceremonial Nile-facing limestone approach stairs & quay landing terrace
      { primitive: 'stairs', partGroup: 'temple_approach_steps', from: [0, 0.0, -18.4], to: [0, 0.9, -14.2], width: 14.0, parapet: false, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'forecourt_pavement', from: [-21.6, 0.9, -14.2], to: [21.6, 1.15, 17.6], material: 'istrian_marble' },
      // Monumental battered twin Egyptian Pylon towers flanking the central portal
      { primitive: 'box', partGroup: 'pylon_left_body', from: [-21.0, 1.15, -13.6], to: [-4.2, 15.1, -6.8], topInset: 1.65, material: 'limestone' },
      { primitive: 'box', partGroup: 'pylon_left_cornice', from: [-19.65, 15.05, -12.35], to: [-5.55, 16.05, -8.05], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pylon_left_niche1', from: [-15.8, 1.15, -13.78], to: [-14.5, 13.6, -12.8], material: 'recess' },
      { primitive: 'box', partGroup: 'pylon_left_niche2', from: [-9.8, 1.15, -13.78], to: [-8.5, 13.6, -12.8], material: 'recess' },
      { primitive: 'cylinder', partGroup: 'pylon_left_mast1', base: [-15.15, 1.15, -13.55], radiusBottom: 0.24, radiusTop: 0.16, height: 16.8, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'pylon_left_mast2', base: [-9.15, 1.15, -13.55], radiusBottom: 0.24, radiusTop: 0.16, height: 16.8, segments: 8, material: 'dark_wood' },
      { primitive: 'box', partGroup: 'pylon_right_body', from: [4.2, 1.15, -13.6], to: [21.0, 15.1, -6.8], topInset: 1.65, material: 'limestone' },
      { primitive: 'box', partGroup: 'pylon_right_cornice', from: [5.55, 15.05, -12.35], to: [19.65, 16.05, -8.05], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'pylon_right_niche1', from: [8.5, 1.15, -13.78], to: [9.8, 13.6, -12.8], material: 'recess' },
      { primitive: 'box', partGroup: 'pylon_right_niche2', from: [14.5, 1.15, -13.78], to: [15.8, 13.6, -12.8], material: 'recess' },
      { primitive: 'cylinder', partGroup: 'pylon_right_mast1', base: [9.15, 1.15, -13.55], radiusBottom: 0.24, radiusTop: 0.16, height: 16.8, segments: 8, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'pylon_right_mast2', base: [15.15, 1.15, -13.55], radiusBottom: 0.24, radiusTop: 0.16, height: 16.8, segments: 8, material: 'dark_wood' },
      // Central monumental red-granite portal lintel with gilded winged solar disk
      { primitive: 'box', partGroup: 'portal_jamb_l', from: [-4.4, 1.15, -12.8], to: [-2.8, 10.6, -7.4], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'portal_jamb_r', from: [2.8, 1.15, -12.8], to: [4.4, 10.6, -7.4], material: 'venetian_plaster' },
      { primitive: 'box', partGroup: 'portal_lintel', from: [-4.9, 10.4, -13.2], to: [4.9, 12.6, -7.2], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'portal_winged_disk', from: [-3.4, 11.1, -13.42], to: [3.4, 11.95, -13.05], material: 'gilded_bronze' },
      { primitive: 'box', partGroup: 'portal_recess', from: [-2.8, 1.15, -10.8], to: [2.8, 10.4, -9.6], material: 'recess' },
      // Battered limestone precinct enclosure walls framing the open hypostyle court
      { primitive: 'box', partGroup: 'enclosure_w', from: [-19.6, 1.15, -6.8], to: [-17.2, 8.8, 17.2], topInset: 0.45, material: 'limestone' },
      { primitive: 'box', partGroup: 'enclosure_e', from: [17.2, 1.15, -6.8], to: [19.6, 8.8, 17.2], topInset: 0.45, material: 'limestone' },
      // Open-air lotus & papyrus-bud limestone colonnade flanking the sacred court
      { primitive: 'cylinder', partGroup: 'col_w1', base: [-12.2, 1.15, -2.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'col_w2', base: [-12.2, 1.15, 2.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'col_w3', base: [-12.2, 1.15, 7.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'col_e1', base: [12.2, 1.15, -2.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'col_e2', base: [12.2, 1.15, 2.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'cylinder', partGroup: 'col_e3', base: [12.2, 1.15, 7.5], radiusBottom: 0.95, radiusTop: 0.80, height: 7.4, segments: 12, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'architrave_w', from: [-19.4, 8.55, -6.8], to: [-10.8, 9.6, 10.6], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'architrave_e', from: [10.8, 8.55, -6.8], to: [19.4, 9.6, 10.6], material: 'istrian_marble' },
      // Inner sanctuary hall (Naos) with battered limestone walls & gilded cornice
      { primitive: 'box', partGroup: 'sanctuary_hall', from: [-17.4, 1.15, 10.2], to: [17.4, 10.6, 17.2], topInset: 0.65, material: 'limestone' },
      { primitive: 'box', partGroup: 'sanctuary_cornice', from: [-17.2, 10.55, 10.0], to: [17.2, 11.4, 17.0], material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'sanctuary_door', from: [-2.4, 1.15, 10.0], to: [2.4, 7.6, 10.8], material: 'recess' },
      { primitive: 'box', partGroup: 'sanctuary_gold_lintel', from: [-3.2, 7.6, 9.88], to: [3.2, 8.35, 10.55], material: 'gilded_bronze' },
    ],
  },
  // Monolithic Aswan rose-granite Egyptian Obelisk crowned with blazing electrum/gold pyramidion
  egyptian_obelisk: {
    schemaVersion: '0.4',
    name: 'Egyptian Granite Obelisk with Electrum Tip',
    width: 4.4,
    length: 4.4,
    height: 22.0,
    foundationDepth: 6.5,
    materialKind: 11,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-2.4, -6.5, -2.4], to: [2.4, 0.85, 2.4], material: 'ashlar' },
      { primitive: 'box', partGroup: 'obelisk_pedestal', from: [-1.85, 0.85, -1.85], to: [1.85, 3.2, 1.85], topInset: 0.18, material: 'istrian_marble' },
      { primitive: 'box', partGroup: 'obelisk_shaft', from: [-1.15, 3.2, -1.15], to: [1.15, 19.6, 1.15], topInset: 0.36, material: 'venetian_plaster' },
      { primitive: 'pyramid', partGroup: 'obelisk_pyramidion', from: [-0.79, 19.6, -0.79], to: [0.79, 19.6, 0.79], height: 2.55, overhang: 0.0, material: 'gilded_bronze' },
    ],
  },
  // Authentic Old Kingdom / Ancient Nile sun-dried ochre mudbrick courtyard dwelling with timber & palm-reed rooftop loggia
  egyptian_mudbrick_house: {
    schemaVersion: '0.4',
    name: 'Ancient Egyptian Nile Mudbrick Courtyard House',
    width: 10.0,
    length: 10.0,
    height: 6.2,
    foundationDepth: 6.5,
    materialKind: 12,
    roofPitch: 0,
    waterfront: false,
    primitives: [
      { primitive: 'box', partGroup: 'foundation_plinth', from: [-5.1, -6.5, -5.1], to: [5.1, 0.35, 5.1], material: 'ashlar' },
      // Battered sun-baked Nile mudbrick body
      { primitive: 'box', partGroup: 'mudbrick_body', from: [-4.8, 0.35, -4.8], to: [4.8, 4.15, 4.8], topInset: 0.22, material: 'ochre_stucco' },
      { primitive: 'box', partGroup: 'door_recess', from: [-0.95, 0.35, -4.85], to: [0.95, 2.45, -4.55], material: 'recess' },
      { primitive: 'box', partGroup: 'door_lintel', from: [-1.25, 2.45, -4.92], to: [1.25, 2.78, -4.55], material: 'dark_wood' },
      // Small high ventilation clerestory slits (cool interior shade against Egyptian sun)
      { primitive: 'box', partGroup: 'vent_l', from: [-3.5, 2.95, -4.78], to: [-2.3, 3.55, -4.58], material: 'recess' },
      { primitive: 'box', partGroup: 'vent_r', from: [2.3, 2.95, -4.78], to: [3.5, 3.55, -4.58], material: 'recess' },
      { primitive: 'box', partGroup: 'vent_w', from: [-4.78, 2.95, -1.2], to: [-4.58, 3.55, 1.2], material: 'recess' },
      { primitive: 'box', partGroup: 'vent_e', from: [4.58, 2.95, -1.2], to: [4.78, 3.55, 1.2], material: 'recess' },
      // Roof parapet terrace walls
      { primitive: 'box', partGroup: 'parapet_n', from: [-4.58, 4.15, -4.58], to: [4.58, 4.88, -4.15], material: 'ochre_stucco' },
      { primitive: 'box', partGroup: 'parapet_s', from: [-4.58, 4.15, 4.15], to: [4.58, 4.88, 4.58], material: 'ochre_stucco' },
      { primitive: 'box', partGroup: 'parapet_w', from: [-4.58, 4.15, -4.15], to: [-4.15, 4.88, 4.15], material: 'ochre_stucco' },
      { primitive: 'box', partGroup: 'parapet_e', from: [4.15, 4.15, -4.15], to: [4.58, 4.88, 4.15], material: 'ochre_stucco' },
      // Rooftop palm-log shaded reed-mat sleeping pergola (classic Ancient Egyptian roof terrace)
      { primitive: 'cylinder', partGroup: 'pergola_p1', base: [-3.4, 4.15, -0.4], radiusBottom: 0.14, radiusTop: 0.12, height: 2.05, segments: 6, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'pergola_p2', base: [3.4, 4.15, -0.4], radiusBottom: 0.14, radiusTop: 0.12, height: 2.05, segments: 6, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'pergola_p3', base: [-3.4, 4.15, 3.6], radiusBottom: 0.14, radiusTop: 0.12, height: 2.05, segments: 6, material: 'dark_wood' },
      { primitive: 'cylinder', partGroup: 'pergola_p4', base: [3.4, 4.15, 3.6], radiusBottom: 0.14, radiusTop: 0.12, height: 2.05, segments: 6, material: 'dark_wood' },
      { primitive: 'box', partGroup: 'pergola_thatch_shade', from: [-3.75, 6.08, -0.65], to: [3.75, 6.32, 3.85], material: 'palm_thatch' },
    ],
  },
};
