// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical GPU One-Continuum Sea Ice & Antarctic Icebergs (AGENTS.md Rules 1, 2 & 3).
// Every sea-ice floe, pressure-ridged pack floe, pancake cake, bergy bit, tabular Antarctic iceberg, and pinnacle
// berg is a closed, watertight physical 3D manifold with real freeboard and submerged glacial keel baked into one
// Continuum atlas (scripts/prepare-sea-ice-continuum.mjs -> assets/sea-ice-continuum/).
// At runtime a GPU @compute stand samples live ocean wave displacement cascades (dispTex) to heave, pitch, roll,
// drift, and deflect floes around the hull, while an O(1) deterministic spatial-hash hull solver provides physical
// bow-contact resistance and glancing deflection in pack ice.
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE,
  continuumFloatWord, continuumRoom, loadContinuumAtlas, packContinuumBody,
} from './continuum-format.js';
import { createContinuumScene, requestContinuumAtlas, requestContinuumPrograms, requestContinuumView, requestContinuumCapture, continuumCaptureDraw } from './continuum-scene.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import { SEA_ICE_STAND_WGSL, SEA_ICE_CONTINUUM_MATERIAL_SPEC, SEA_ICE_SEED_FLOATS } from './wgsl/sea-ice-continuum.js';

export const SEA_ICE_CONTINUUM_FORMAT = 'waterworld.sea-ice-continuum';
export const SEA_ICE_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
export const SEA_ICE_CONTINUUM_TYPES = Object.freeze([
  'floe-slab',
  'floe-hummock',
  'pancake-floe',
  'growler-bergy',
  'tabular-berg',
  'pinnacle-berg',
]);
export const SEA_ICE_ARCHETYPES = SEA_ICE_CONTINUUM_TYPES.length;
export const SEA_ICE_CONTINUUM_MATERIAL = Object.freeze({ archetype: CONTINUUM_TYPE.material });
export const SEA_ICE_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/sea-ice-continuum/manifest.json',
  'atlas.bin.gz': 'assets/sea-ice-continuum/atlas.bin.gz',
});
export const SEA_ICE_MAX_INSTANCES = 1440;

const iceNorm3 = (x, y, z) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
const iceHash = (n) => {
  let x = (n | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
};

// Build a watertight, outward-wound stacked-ring 3D manifold with faceted/sculpted radial profile, snow/glacial
// surface tag (kind0 in [0..1]: 1 = snow-capped upper shelf, 0.45 = fractured glacial cliff, 0.12 = submerged keel),
// and archetype tag (kind1 = (archetype + 0.5) / SEA_ICE_ARCHETYPES).
function buildStackedIceManifold({ archetype, rings, sides, profileFn, topCenterY, botCenterY, ridgeFn = null }) {
  const tag = (archetype + 0.5) / SEA_ICE_ARCHETYPES;
  const ringPts = [];
  for (let r = 0; r < rings.length; r++) {
    const pts = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const p = profileFn(r, s, a, rings[r]);
      pts.push(p);
    }
    ringPts.push(pts);
  }
  const verts = [];
  const pushTri = (a, b, c, shadeA, shadeB, shadeC) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-8)) return;
    const inv = 1 / len;
    const nnx = nx * inv, nny = ny * inv, nnz = nz * inv;
    verts.push(
      a[0], a[1], a[2], nnx, nny, nnz, shadeA, tag,
      b[0], b[1], b[2], nnx, nny, nnz, shadeB, tag,
      c[0], c[1], c[2], nnx, nny, nnz, shadeC, tag,
    );
  };
  const topPole = [0, topCenterY, 0];
  const botPole = [0, botCenterY, 0];
  // Upper cap (outward normal +Y: CCW viewed from +Y => pole, next, curr in right-handed XZ where x=cos, z=sin)
  const topRing = ringPts[0];
  const topMidRing = [];
  for (let s = 0; s < sides; s++) {
    const p = topRing[s];
    const a = (s / sides) * Math.PI * 2;
    const midY = (topCenterY + p[1]) * 0.5 + (ridgeFn ? ridgeFn(0.5, a) : 0);
    topMidRing.push([p[0] * 0.52, midY, p[2] * 0.52]);
  }
  for (let s = 0; s < sides; s++) {
    const n = (s + 1) % sides;
    pushTri(topPole, topMidRing[n], topMidRing[s], 0.96, 0.94, 0.94);
    pushTri(topMidRing[s], topMidRing[n], topRing[n], 0.94, 0.94, 0.86);
    pushTri(topMidRing[s], topRing[n], topRing[s], 0.94, 0.86, 0.86);
  }
  // Side bands from top ring down to keel ring (outward radial normal)
  for (let r = 0; r < rings.length - 1; r++) {
    const hi = ringPts[r], lo = ringPts[r + 1];
    const shHi = rings[r].shade, shLo = rings[r + 1].shade;
    for (let s = 0; s < sides; s++) {
      const n = (s + 1) % sides;
      pushTri(hi[s], hi[n], lo[n], shHi, shHi, shLo);
      pushTri(hi[s], lo[n], lo[s], shHi, shLo, shLo);
    }
  }
  // Submerged keel bottom cap (outward normal -Y)
  const botRing = ringPts[rings.length - 1];
  for (let s = 0; s < sides; s++) {
    const n = (s + 1) % sides;
    pushTri(botPole, botRing[s], botRing[n], 0.08, 0.14, 0.14);
  }
  return new Float32Array(verts);
}

// Generate closed watertight 3D manifold mesh for each of the 6 physical sea-ice archetypes.
export function buildSeaIceArchetypeMesh(archetype) {
  const seedBase = (archetype + 1) * 1319;
  const angularOutline = (sides, jitter, lobes, phase) =>
    Array.from({ length: sides }, (_, s) => {
      const a = (s / sides) * Math.PI * 2;
      const harmonic = 1 + 0.16 * Math.cos(a * lobes + phase) + 0.09 * Math.sin(a * (lobes + 2) - phase * 0.7);
      const cleave = 1 + (iceHash(seedBase + s * 17) - 0.5) * jitter;
      return harmonic * cleave;
    });

  if (archetype === 0) {
    // 0: floe-slab — fractured polygonal first-year sea-ice floe with upturned pressure lip & submerged keel.
    const sides = 16;
    const rads = angularOutline(sides, 0.24, 3, 0.4);
    const rings = [
      { y: 0.24, r: 0.94, shade: 0.94 }, // snow-crusted outer lip
      { y: 0.18, r: 1.00, shade: 0.76 }, // crisp sheared upper edge
      { y: 0.02, r: 1.01, shade: 0.46 }, // wet waterline collar
      { y: -0.22, r: 0.96, shade: 0.24 }, // submerged vertical slab skirt
      { y: -0.78, r: 0.62, shade: 0.12 }, // tapered blue glacial keel
    ];
    return buildStackedIceManifold({
      archetype, sides, rings, topCenterY: 0.20, botCenterY: -1.0,
      profileFn: (ri, s, a, ring) => {
        const crag = 1 + (iceHash(seedBase + ri * 97 + s * 31) - 0.5) * (ri === 0 ? 0.04 : 0.09);
        const rad = rads[s] * ring.r * crag;
        const dy = (iceHash(seedBase + ri * 53 + s * 13) - 0.5) * (ri === 0 ? 0.035 : 0.045);
        return [Math.cos(a) * rad, ring.y + dy, Math.sin(a) * rad];
      },
    });
  }
  if (archetype === 1) {
    // 1: floe-hummock — multi-year rafted Weddell pack floe with jagged snow-drifted pressure ridge spine.
    const sides = 18;
    const rads = angularOutline(sides, 0.26, 2, 1.1);
    const rings = [
      { y: 0.34, r: 0.86, shade: 0.92 },
      { y: 0.22, r: 1.00, shade: 0.74 },
      { y: 0.02, r: 1.04, shade: 0.44 },
      { y: -0.32, r: 0.94, shade: 0.22 },
      { y: -0.82, r: 0.58, shade: 0.12 },
    ];
    return buildStackedIceManifold({
      archetype, sides, rings, topCenterY: 0.88, botCenterY: -1.0,
      ridgeFn: (_frac, a) => 0.34 * Math.pow(Math.max(0, Math.abs(Math.cos(a - 0.55))), 2.2),
      profileFn: (ri, s, a, ring) => {
        const ridgeLift = ri === 0 ? 0.28 * Math.pow(Math.max(0, Math.abs(Math.cos(a - 0.55))), 2.6) : 0;
        const crag = 1 + (iceHash(seedBase + ri * 89 + s * 29) - 0.5) * 0.12;
        const rad = rads[s] * ring.r * crag;
        return [Math.cos(a) * rad, ring.y + ridgeLift + (iceHash(seedBase + ri * 41 + s * 19) - 0.5) * 0.06, Math.sin(a) * rad];
      },
    });
  }
  if (archetype === 2) {
    // 2: pancake-floe — wave-rubbed circular pancake ice cake with characteristic raised slush rim.
    const sides = 16;
    const rads = angularOutline(sides, 0.12, 3, 2.2);
    const rings = [
      { y: 0.28, r: 0.92, shade: 0.95 }, // raised freeze-slush rim
      { y: 0.16, r: 1.02, shade: 0.72 },
      { y: 0.00, r: 1.00, shade: 0.42 },
      { y: -0.26, r: 0.84, shade: 0.20 },
      { y: -0.68, r: 0.45, shade: 0.10 },
    ];
    return buildStackedIceManifold({
      archetype, sides, rings, topCenterY: 0.14, botCenterY: -0.85,
      profileFn: (ri, s, a, ring) => {
        const rad = rads[s] * ring.r;
        const dy = (iceHash(seedBase + ri * 61 + s * 23) - 0.5) * 0.025;
        return [Math.cos(a) * rad, ring.y + dy, Math.sin(a) * rad];
      },
    });
  }
  if (archetype === 3) {
    // 3: growler-bergy — wave-carved crystalline glacial bergy bit with deep undercut waterline notch.
    const sides = 16;
    const rads = angularOutline(sides, 0.28, 3, 0.85);
    const rings = [
      { y: 0.68, r: 0.54, shade: 0.82 },
      { y: 0.40, r: 0.84, shade: 0.56 },
      { y: 0.10, r: 0.92, shade: 0.44 },
      { y: -0.04, r: 0.80, shade: 0.32 }, // waterline wave-cut notch
      { y: -0.34, r: 1.04, shade: 0.22 }, // submerged ram shelf
      { y: -0.84, r: 0.58, shade: 0.10 },
    ];
    return buildStackedIceManifold({
      archetype, sides, rings, topCenterY: 0.96, botCenterY: -1.0,
      ridgeFn: (_frac, a) => 0.16 * Math.sin(a * 2 + 0.4),
      profileFn: (ri, s, a, ring) => {
        const crag = 1 + (iceHash(seedBase + ri * 73 + s * 37) - 0.5) * 0.16;
        const rad = rads[s] * ring.r * crag;
        const dy = (iceHash(seedBase + ri * 31 + s * 17) - 0.5) * 0.08;
        return [Math.cos(a) * rad, ring.y + dy, Math.sin(a) * rad];
      },
    });
  }
  if (archetype === 4) {
    // 4: tabular-berg — colossal flat-topped Antarctic tabular iceberg with sheer stratified calving cliffs & blue foot.
    const sides = 22;
    const rads = angularOutline(sides, 0.22, 2, 0.25).map((r, s) => {
      const a = (s / sides) * Math.PI * 2;
      // Elongated rectangular-polygonal ice-shelf calving silhouette
      return r * (0.86 + 0.24 * Math.abs(Math.cos(a)));
    });
    const rings = [
      { y: 0.96, r: 0.94, shade: 0.96 }, // crisp snow plateau rim
      { y: 0.88, r: 0.98, shade: 0.68 }, // upper calving cornice
      { y: 0.50, r: 0.96, shade: 0.52 }, // sheer stratified blue-white cliff face
      { y: 0.12, r: 0.92, shade: 0.40 }, // wave-undercut cliff base
      { y: -0.04, r: 1.06, shade: 0.28 }, // submerged turquoise wave-cut foot ram!
      { y: -0.45, r: 1.02, shade: 0.18 },
      { y: -0.88, r: 0.72, shade: 0.10 },
    ];
    return buildStackedIceManifold({
      archetype, sides, rings, topCenterY: 0.99, botCenterY: -1.0,
      profileFn: (ri, s, a, ring) => {
        const alcove = ri >= 1 && ri <= 3 ? (1 + (iceHash(seedBase + ri * 101 + s * 41) - 0.5) * 0.14) : 1;
        const rad = rads[s] * ring.r * alcove;
        const dy = ri === 0 ? (iceHash(seedBase + s * 11) - 0.5) * 0.03 : (iceHash(seedBase + ri * 29 + s * 13) - 0.5) * 0.05;
        return [Math.cos(a) * rad, ring.y + dy, Math.sin(a) * rad];
      },
    });
  }
  // 5: pinnacle-berg — dramatic sculpted Weddell Sea cathedral/pinnacle iceberg with twin angular glacial spires.
  const sides = 20;
  const rads = angularOutline(sides, 0.26, 3, 1.4);
  const rings = [
    { y: 0.72, r: 0.34, shade: 0.78 },
    { y: 0.46, r: 0.66, shade: 0.58 },
    { y: 0.20, r: 0.92, shade: 0.46 },
    { y: -0.02, r: 0.86, shade: 0.34 }, // wave-cut notch
    { y: -0.28, r: 1.08, shade: 0.22 }, // broad submerged turquoise ram
    { y: -0.82, r: 0.64, shade: 0.10 },
  ];
  return buildStackedIceManifold({
    archetype, sides, rings, topCenterY: 1.0, botCenterY: -1.0,
    ridgeFn: (_frac, a) => 0.26 * Math.cos(a * 2 - 0.6) + 0.12 * Math.sin(a * 3 + 0.9),
    profileFn: (ri, s, a, ring) => {
      const spireLift = ri <= 1 ? (0.22 * Math.pow(Math.max(0, Math.cos(a - 0.3)), 2) + 0.16 * Math.pow(Math.max(0, -Math.cos(a - 0.3)), 2)) : 0;
      const crag = 1 + (iceHash(seedBase + ri * 83 + s * 31) - 0.5) * 0.18;
      const rad = rads[s] * ring.r * crag;
      return [Math.cos(a) * rad, ring.y + spireLift + (iceHash(seedBase + ri * 37 + s * 19) - 0.5) * 0.06, Math.sin(a) * rad];
    },
  });
}

export function seaIceContinuumSource(archetype) {
  const vertices = buildSeaIceArchetypeMesh(archetype);
  const triangles = vertices.length / 24;
  return { name: SEA_ICE_CONTINUUM_TYPES[archetype], vertices, triangles, parts: new Uint32Array(triangles), closed: true };
}

export function packSeaIceContinuumBody({ triangles, archetype }, baked) {
  const { welded, far } = baked;
  return packContinuumBody({
    triangles,
    material: [continuumFloatWord((archetype + 0.5) / SEA_ICE_ARCHETYPES)],
    vertex: (v) => ({ word: continuumFloatWord(welded.kind[v * 2]) }),
    farWord: (t) => continuumFloatWord(far.kinds[t * 2]),
  }, baked);
}

export function validateSeaIceContinuumManifest(manifest) {
  if (manifest?.format !== SEA_ICE_CONTINUUM_FORMAT || manifest.version !== SEA_ICE_CONTINUUM_VERSION) {
    throw Error('Invalid sea-ice continuum manifest: rebake it');
  }
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== SEA_ICE_CONTINUUM_TYPES.length) {
    throw Error('The sea-ice continuum holds the wrong types');
  }
  types.forEach((type, id) => {
    if (type.id !== id || type.name !== SEA_ICE_CONTINUUM_TYPES[id] || !/^[0-9a-f]{64}$/.test(type.fingerprint ?? '')) {
      throw Error(`Sea-ice continuum type ${id} is malformed`);
    }
    if (!(type.clusters?.count > 0) || !(type.chain?.baseTriangles >= 4) || !(type.chain.steps >= 1 && type.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Sea-ice continuum type ${id} is incomplete`);
    }
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('The sea-ice continuum atlas is malformed');
  }
  return manifest;
}

export function loadSeaIceContinuum({ fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets: SEA_ICE_CONTINUUM_ASSETS, validate: validateSeaIceContinuumManifest, label: 'sea-ice', fetchAsset });
}

export function requestSeaIceContinuumAtlas(device, fetchAsset = fetch) {
  return requestContinuumAtlas(device, 'sea-ice', () => loadSeaIceContinuum({ fetchAsset }));
}

// Deterministic polar sea-ice field layout anchored around the ship's sailing lead (open polynya channel + dense
// flanking Weddell pack floes, pancake brash, growlers, and monumental horizon/midground Antarctic tabular & pinnacle icebergs).
export function buildSeaIceFieldSeeds({
  centerX = 0,
  centerZ = 0,
  headingDeg = 0,
  density = 0.72,
  tabularBergs = 14,
  pinnacleBergs = 10,
  seed = 1915,
  groundAt = null,
} = {}) {
  const countTarget = Math.min(SEA_ICE_MAX_INSTANCES, Math.round(320 + Math.max(0, Math.min(1, density)) * 980));
  const hRad = ((headingDeg ?? 0) * Math.PI) / 180;
  // Ship forward vector in world XZ: (-sin h, -cos h) or (+sin h, -cos h) — keep clear navigable lead along both axes around start.
  const fwdX = Math.sin(hRad), fwdZ = -Math.cos(hRad);
  const rightX = -fwdZ, rightZ = fwdX;
  const seeds = [];
  const bergs = [];
  const pushSeed = (x, z, rx, ry, rz, yaw, archetype, freeboardLift, waveCoupling, massKg) => {
    if (seeds.length >= SEA_ICE_MAX_INSTANCES) return false;
    if (groundAt) {
      const h = groundAt(x, z);
      // Keep ice floes and deep-keel icebergs strictly in open water clear of coastal cliffs/beaches.
      if (Number.isFinite(h) && h > -(archetype >= 4 ? 14.0 : 2.2)) return false;
    }
    const rad = Math.max(rx, rz);
    if (archetype >= 4) {
      for (let i = 0; i < bergs.length; i++) {
        const b = bergs[i];
        const minGap = (rad + b.rad) * 1.24 + 18;
        if (Math.hypot(x - b.x, z - b.z) < minGap) return false;
      }
    } else {
      for (let i = 0; i < bergs.length; i++) {
        const b = bergs[i];
        if (Math.hypot(x - b.x, z - b.z) < rad + b.rad * 1.05 + 4) return false;
      }
    }
    const rec = { x, z, rx, ry, rz, yaw, archetype, freeboardLift, waveCoupling, massKg, seed: iceHash(seed + seeds.length * 97 + 13) };
    seeds.push(rec);
    if (archetype >= 4) bergs.push({ x, z, rad });
    return true;
  };

  // 1. Monumental Antarctic Tabular Icebergs (archetype 4) framing mid-distance & horizon (150 m .. 2400 m)
  // Place hero tabular bergs framing the forward port & starboard bows so Antarctic sea-ice scale reads immediately.
  for (let i = 0; i < tabularBergs; i++) {
    const u0 = iceHash(seed + i * 71 + 101);
    const u1 = iceHash(seed + i * 137 + 211);
    const u2 = iceHash(seed + i * 193 + 307);
    let x, z;
    if (i < 2) {
      const side = i === 0 ? -1 : 1;
      const ahead = 225 + i * 95 + u1 * 45;
      const lat = side * (95 + u0 * 55);
      x = centerX + fwdX * ahead + rightX * lat;
      z = centerZ + fwdZ * ahead + rightZ * lat;
    } else {
      const ang = (i / Math.max(1, tabularBergs)) * Math.PI * 2 + (u0 - 0.5) * 0.42;
      const dist = i < 5 ? (195 + u1 * 165) : (360 + u1 * 1850);
      x = centerX + Math.cos(ang) * dist;
      z = centerZ + Math.sin(ang) * dist;
    }
    const rx = 24 + u2 * 56;
    const rz = rx * (0.58 + iceHash(seed + i * 251) * 0.42);
    const ry = 12 + u2 * 24; // 12 m .. 36 m sheer Antarctic tabular wall height!
    pushSeed(x, z, rx, ry, rz, u0 * Math.PI * 2, 4, 0.0, 0.10, rx * rz * ry * 917);
  }

  // 2. Sculpted Cathedral / Pinnacle Icebergs (archetype 5) at 135 m .. 1600 m
  for (let i = 0; i < pinnacleBergs; i++) {
    const u0 = iceHash(seed + i * 83 + 503);
    const u1 = iceHash(seed + i * 149 + 607);
    const u2 = iceHash(seed + i * 227 + 709);
    let x, z;
    if (i === 0) {
      x = centerX + fwdX * 168 + rightX * 72;
      z = centerZ + fwdZ * 168 + rightZ * 72;
    } else if (i === 1) {
      x = centerX + fwdX * 320 - rightX * 118;
      z = centerZ + fwdZ * 320 - rightZ * 118;
    } else {
      const ang = ((i + 0.5) / Math.max(1, pinnacleBergs)) * Math.PI * 2 + (u0 - 0.5) * 0.45;
      const dist = i < 4 ? (145 + u1 * 140) : (300 + u1 * 1350);
      x = centerX + Math.cos(ang) * dist;
      z = centerZ + Math.sin(ang) * dist;
    }
    const rx = 14 + u2 * 26;
    const rz = rx * (0.72 + iceHash(seed + i * 263) * 0.35);
    const ry = 13 + u2 * 25;
    pushSeed(x, z, rx, ry, rz, u0 * Math.PI * 2, 5, 0.0, 0.16, rx * rz * ry * 650);
  }

  // 3. Dense Pack-Ice Field (floe-slab 0, floe-hummock 1, pancake-floe 2, growler-bergy 3) with a realistic
  // winding navigable polynya lead passing through the ship's immediate bow/stern corridor.
  let attempt = 0;
  while (seeds.length < countTarget && attempt < countTarget * 4) {
    const k = attempt++;
    const uR = iceHash(seed + k * 43 + 1009);
    const uA = iceHash(seed + k * 67 + 2017);
    const uT = iceHash(seed + k * 97 + 3011);
    const uS = iceHash(seed + k * 131 + 4003);
    const uY = iceHash(seed + k * 173 + 5009);
    // Concentrate dense visible pack-ice floes within 32..680 m and spread field out to 1900 m.
    const dist = 26 + Math.pow(uR, 1.48) * 1850;
    const ang = uA * Math.PI * 2;
    const x = centerX + Math.cos(ang) * dist;
    const z = centerZ + Math.sin(ang) * dist;
    const relX = x - centerX, relZ = z - centerZ;
    const along = relX * fwdX + relZ * fwdZ;
    const across = relX * rightX + relZ * rightZ;
    // Gentle winding navigable lead (~32 m half-width near the ship) so the player spawns in open lead water
    // framed immediately on both beams by fractured pack floes without spawning impaled inside a berg!
    const leadSway = Math.sin(along * 0.0085) * 34;
    const distFromLead = Math.abs(across - leadSway);
    if (dist < 46) continue;
    if (Math.abs(along) < 160 && distFromLead < 26) continue;

    let archetype = 0;
    let rx = 4.2 + uS * 11.5;
    let ry = 1.6 + uS * 1.4;
    let waveCoupling = 0.85;
    if (uT < 0.44) {
      archetype = 0; // first-year polygonal slab floe
      rx = 4.5 + uS * 14.0;
      ry = 1.4 + uS * 1.2;
      waveCoupling = Math.max(0.42, 0.92 - rx * 0.024);
    } else if (uT < 0.68) {
      archetype = 1; // multi-year pressure-ridged hummock floe
      rx = 6.5 + uS * 15.0;
      ry = 2.4 + uS * 2.2;
      waveCoupling = Math.max(0.34, 0.82 - rx * 0.022);
    } else if (uT < 0.90) {
      archetype = 2; // smaller pancake / brash floes clustering near lead edges
      rx = 1.8 + uS * 4.4;
      ry = 0.9 + uS * 0.8;
      waveCoupling = 0.96;
    } else {
      archetype = 3; // sculptural glacial growler / bergy bit
      rx = 3.2 + uS * 6.5;
      ry = 3.0 + uS * 4.8;
      waveCoupling = 0.52;
    }
    const rz = rx * (0.72 + iceHash(seed + k * 199 + 6007) * 0.48);
    // Keep very large floes clear of immediate collision corridor
    if (Math.hypot(relX, relZ) < rx + 28) continue;
    pushSeed(x, z, rx, ry, rz, uY * Math.PI * 2, archetype, 0.0, waveCoupling, rx * rz * ry * 420);
  }
  return seeds;
}

// Pack deterministic sea-ice field into GPU storage buffer (12 floats = 3 vec4f per floe/berg).
export function packSeaIceSeeds(seeds) {
  const n = Math.min(seeds.length, SEA_ICE_MAX_INSTANCES);
  const data = new Float32Array(Math.max(1, n) * SEA_ICE_SEED_FLOATS);
  for (let i = 0; i < n; i++) {
    const s = seeds[i], o = i * SEA_ICE_SEED_FLOATS;
    data[o] = s.x;
    data[o + 1] = s.freeboardLift ?? 0;
    data[o + 2] = s.z;
    data[o + 3] = s.yaw;
    data[o + 4] = s.rx;
    data[o + 5] = s.ry;
    data[o + 6] = s.rz;
    data[o + 7] = s.waveCoupling ?? 0.7;
    data[o + 8] = s.archetype;
    data[o + 9] = s.seed ?? 0.5;
    data[o + 10] = Math.max(s.rx, s.rz);
    data[o + 11] = s.massKg ?? 50000;
  }
  return { data, count: n };
}

// O(1) Spatial-Hash Physical Hull-vs-Sea-Ice Contact & Hydrodynamic Pack-Ice Drag Solver.
export function createSeaIcePhysicsField(seeds = []) {
  const CELL = 48;
  const buckets = new Map();
  const keyOf = (cx, cz) => `${cx},${cz}`;
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    const rad = Math.max(s.rx, s.rz);
    const x0 = Math.floor((s.x - rad) / CELL), x1 = Math.floor((s.x + rad) / CELL);
    const z0 = Math.floor((s.z - rad) / CELL), z1 = Math.floor((s.z + rad) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const k = keyOf(cx, cz);
      let list = buckets.get(k);
      if (!list) buckets.set(k, (list = []));
      list.push(s);
    }
  }
  return {
    count: seeds.length,
    resolveHull(boat, dt, offsetX = 0, offsetZ = 0) {
      if (!boat || !seeds.length || !(dt > 0)) return { contact: 0, bergHit: false };
      const bx = (boat.x ?? 0) - offsetX, bz = (boat.z ?? 0) - offsetZ;
      const hullR = Math.max(4.5, (boat.beam ?? 9) * 0.65);
      const cx0 = Math.floor((bx - hullR - 18) / CELL), cx1 = Math.floor((bx + hullR + 18) / CELL);
      const cz0 = Math.floor((bz - hullR - 18) / CELL), cz1 = Math.floor((bz + hullR + 18) / CELL);
      let maxContact = 0, bergHit = false;
      const seen = new Set();
      for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
        const list = buckets.get(keyOf(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const floe = list[i];
          if (seen.has(floe)) continue;
          seen.add(floe);
          const floeR = (floe.rx + floe.rz) * 0.48;
          const dx = bx - floe.x, dz = bz - floe.z;
          const d = Math.hypot(dx, dz);
          const minDist = hullR + floeR;
          if (d >= minDist || d < 1e-4) continue;
          const pen = minDist - d;
          const nx = dx / d, nz = dz / d;
          const isBerg = floe.archetype >= 4;
          const frac = Math.min(1, pen / Math.max(2.0, hullR));
          maxContact = Math.max(maxContact, frac);
          if (isBerg) {
            // Massive tabular/pinnacle iceberg acts as immovable physical barrier: deflect hull cleanly outward.
            bergHit = true;
            boat.x += nx * pen * 0.88;
            boat.z += nz * pen * 0.88;
            if (Number.isFinite(boat.speed)) boat.speed *= Math.max(0.25, 1 - dt * 2.2);
          } else {
            // Pack-ice floe yields under the reinforced polar bow while imparting real hydrodynamic ice-grinding drag.
            const yieldPush = Math.min(pen * 0.22, 1.2 * dt);
            boat.x += nx * yieldPush;
            boat.z += nz * yieldPush;
            if (Number.isFinite(boat.speed)) {
              const drag = 1 - Math.min(0.45, dt * (0.28 + 0.42 * frac));
              boat.speed *= drag;
            }
          }
        }
      }
      return { contact: maxContact, bergHit };
    },
  };
}

// GPU One-Continuum Sea Ice Controller: loads the baked sea-ice atlas, runs the wave-coupled GPU compute stand
// each frame, and draws through the shared One Continuum view, shadow map, and underwater waterOptics capture.
export async function createSeaIceContinuum({
  device, frameUBO, transView, skyView, sampler, envView, sunVis, seaView, seaSampler,
  shadows, shader, format = 'rgba16float', samples = 4, waterOptics = null, clouds = null,
}) {
  const B = GPUBufferUsage;
  const [atlas, programs, view, submerged, standMod] = await Promise.all([
    requestSeaIceContinuumAtlas(device),
    requestContinuumPrograms({ device, shader, shadowFormat: LAND_SHADOW_FORMAT }),
    requestContinuumView({ device, shader, material: SEA_ICE_CONTINUUM_MATERIAL_SPEC, format, samples }),
    waterOptics ? requestContinuumCapture(waterOptics, SEA_ICE_CONTINUUM_MATERIAL_SPEC) : Promise.resolve(null),
    shader(SEA_ICE_STAND_WGSL, 'sea ice stand'),
  ]);
  const standPipe = await device.createComputePipelineAsync({
    label: 'sea ice stand',
    layout: 'auto',
    compute: { module: standMod, entryPoint: 'seaIceStandCS' },
  });
  const heaviest = {
    clusters: Math.max(...atlas.types.map((t) => t.clusters)),
    farChunks: Math.max(...atlas.types.map((t) => t.farChunks)),
  };
  const { room } = continuumRoom([heaviest], [SEA_ICE_MAX_INSTANCES]);
  const scene = createContinuumScene({
    device, atlas, programs, capacity: SEA_ICE_MAX_INSTANCES, room, view,
    poseRoom: SEA_ICE_MAX_INSTANCES, frame: frameUBO, shadowUniform: shadows.uniform,
    samples, label: 'sea ice', profile: 'boulders', written: true,
  });

  const seedBuf = device.createBuffer({
    label: 'sea ice seeds',
    size: SEA_ICE_MAX_INSTANCES * SEA_ICE_SEED_FLOATS * 4,
    usage: B.STORAGE | B.COPY_DST,
  });
  const paramsData = new Float32Array(8); // hullPos(xyz, beam), meta(count, shiftX, shiftZ, enabled)
  const paramsU32 = new Uint32Array(paramsData.buffer);
  const paramsBuf = device.createBuffer({ label: 'sea ice params', size: paramsData.byteLength, usage: B.UNIFORM | B.COPY_DST });

  const standGroup = device.createBindGroup({
    label: 'sea ice stand',
    layout: standPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameUBO } },
      { binding: 1, resource: { buffer: seedBuf } },
      { binding: 2, resource: { buffer: scene.records } },
      { binding: 3, resource: { buffer: scene.poses } },
      { binding: 4, resource: { buffer: paramsBuf } },
      { binding: 5, resource: seaView },
      { binding: 6, resource: seaSampler },
    ],
  });

  const mainEntries = [
    { binding: 0, resource: { buffer: frameUBO } },
    { binding: 1, resource: transView },
    { binding: 2, resource: skyView },
    { binding: 3, resource: sampler },
    { binding: 4, resource: envView },
    { binding: 5, resource: { buffer: sunVis } },
  ];
  const group0 = device.createBindGroup({
    label: 'sea ice material',
    layout: view.pipeline.getBindGroupLayout(0),
    entries: mainEntries,
  });
  const lighting = shadows.bind(view.pipeline);
  const under = continuumCaptureDraw(submerged, mainEntries, shadows);

  let activeCount = 0;
  let physicsField = createSeaIcePhysicsField([]);
  let worldOffsetX = 0, worldOffsetZ = 0;

  return {
    get activeCount() { return activeCount; },
    get active() { return activeCount > 0; },
    configure(options = null) {
      if (!options || !(options.density > 0 || options.tabularBergs > 0 || options.pinnacleBergs > 0)) {
        activeCount = 0;
        physicsField = createSeaIcePhysicsField([]);
        scene.setCount(0);
        return 0;
      }
      const seeds = buildSeaIceFieldSeeds(options);
      const { data, count } = packSeaIceSeeds(seeds);
      activeCount = count;
      physicsField = createSeaIcePhysicsField(seeds);
      if (count > 0) device.queue.writeBuffer(seedBuf, 0, data, 0, count * SEA_ICE_SEED_FLOATS);
      scene.setCount(count);
      return count;
    },
    setWorldOffset(x = 0, z = 0) {
      worldOffsetX = Number.isFinite(x) ? x : 0;
      worldOffsetZ = Number.isFinite(z) ? z : 0;
      scene.setWorldOffset(worldOffsetX, worldOffsetZ);
    },
    update(dt, boat) {
      if (!activeCount) return { contact: 0, bergHit: false };
      const res = physicsField.resolveHull(boat, dt, worldOffsetX, worldOffsetZ);
      paramsData[0] = (boat?.x ?? 0) - worldOffsetX;
      paramsData[1] = boat?.heave ?? 0;
      paramsData[2] = (boat?.z ?? 0) - worldOffsetZ;
      paramsData[3] = Math.max(4.5, (boat?.beam ?? 9) * 0.65);
      paramsU32[4] = activeCount >>> 0;
      paramsData[5] = worldOffsetX;
      paramsData[6] = worldOffsetZ;
      paramsData[7] = 1.0;
      device.queue.writeBuffer(paramsBuf, 0, paramsData);
      return res;
    },
    encode(pass) {
      if (!activeCount) return;
      pass.setPipeline(standPipe);
      pass.setBindGroup(0, standGroup);
      pass.dispatchWorkgroups(Math.ceil(activeCount / 64));
      scene.encode(pass);
    },
    draw(pass) {
      if (!activeCount) return;
      scene.draw(pass, group0, lighting);
    },
    drawSubmerged(pass, above = false) {
      if (!activeCount) return;
      under?.draw(pass, [scene], above);
    },
    drawShadow(pass) {
      if (!activeCount) return;
      scene.drawShadow(pass);
    },
    continuumDraws() { return activeCount ? scene.continuumDraws() : null; },
    destroy() {
      scene.destroy();
      seedBuf.destroy();
      paramsBuf.destroy();
    },
  };
}
