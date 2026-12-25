// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical, closed-manifold, skinned 16th-century wild game & coastal bird meshes:
//   0 = deer    (European red deer stag/doe, rigged to the 13-joint quadruped herd rig ANIMAL_JOINT)
//   1 = rabbit  (European wild rabbit, crouched/bounding quadruped rig on ANIMAL_JOINT)
//   2 = pigeon  (Rock dove / dovecote pigeon, 7-joint articulated flight wing & tail rig)
//   3 = gull    (Coastal harbor seagull, 7-joint articulated soaring/flapping wing & tail rig)
//   4 = camel   (Arabian dromedary camel, 13-joint quadruped herd rig ANIMAL_JOINT)
//   5 = parrot  (Tropical Scarlet Macaw parrot, 7-joint articulated flight wing & tail rig)
//   6 = pelican (Coastal brown pelican, 7-joint articulated soaring/flapping wing & tail rig)
//
// Baked offline by scripts/bake-wildlife-game-meshes.py into assets/wildlife/game-1550.bin
// with 2K->1K Nano Banana 3 de-lit albedo & OpenGL tangent-normal + roughness detail textures
// under assets/wildlife/game/. Vertex layout matches js/models/livestock-meshes.js (8 floats =
// 32 bytes: [px, py, pz, nx, ny, nz, part, coat]) plus a Float32Array(vc * 2) UV stream.

export const WILDLIFE_GAME_SPECIES_COUNT = 7;
export const WILDLIFE_GAME_VERTEX_FLOATS = 8;
export const WILDLIFE_GAME_MAGIC = 0x4d414757; // 'WGAM' little-endian
export const WILDLIFE_GAME_VERSION = 1;
export const WILDLIFE_GAME_POS_SCALE = 0.00025; // 0.25 mm quantization (range ±8.19 m)

export const WILDLIFE_GAME_NAMES = Object.freeze(['deer', 'rabbit', 'pigeon', 'gull', 'camel', 'parrot', 'pelican']);
export const WILDLIFE_GAME_SPECIES = Object.freeze({ deer: 0, rabbit: 1, pigeon: 2, gull: 3, camel: 4, parrot: 5, pelican: 6 });

// Rig families:
//   quadruped (0): matches ANIMAL_JOINT (13 joints: body, neck, 4 legs, 4 feet, tail, + 2 unused tack slots)
//   bird      (1): 7-joint articulated wing/tail/head flight rig (fits inside ANIMAL_POSE_JOINTS = 32)
export const WILDLIFE_RIG_KIND = Object.freeze({ quadruped: 0, bird: 1 });
export const WILDLIFE_BIRD_JOINT = Object.freeze({
  body: 0,
  head: 1,
  leftWingInner: 2,
  leftWingOuter: 3,
  rightWingInner: 4,
  rightWingOuter: 5,
  tail: 6,
});
export const WILDLIFE_BIRD_JOINTS = 7;

// Maximum downward grazing neck pitch (radians) for quadruped wild game (0 for birds).
export const WILDLIFE_GAME_GRAZE_PITCH = Object.freeze([0.56, 0.32, 0.0, 0.0, 0.46, 0.0, 0.0]);

// Authoritative metric bounds & expected rig metadata per species (Waterworld meters).
export const WILDLIFE_GAME_SPECS = Object.freeze({
  deer: Object.freeze({
    index: 0,
    rigKind: WILDLIFE_RIG_KIND.quadruped,
    heightM: 1.62,
    wingSpanM: 0,
    grazePitch: 0.56,
  }),
  rabbit: Object.freeze({
    index: 1,
    rigKind: WILDLIFE_RIG_KIND.quadruped,
    heightM: 0.34,
    wingSpanM: 0,
    grazePitch: 0.32,
  }),
  pigeon: Object.freeze({
    index: 2,
    rigKind: WILDLIFE_RIG_KIND.bird,
    heightM: 0.16,
    wingSpanM: 0.66,
    grazePitch: 0,
  }),
  gull: Object.freeze({
    index: 3,
    rigKind: WILDLIFE_RIG_KIND.bird,
    heightM: 0.24,
    wingSpanM: 1.38,
    grazePitch: 0,
  }),
  camel: Object.freeze({
    index: 4,
    rigKind: WILDLIFE_RIG_KIND.quadruped,
    heightM: 2.12,
    wingSpanM: 0,
    grazePitch: 0.46,
  }),
  parrot: Object.freeze({
    index: 5,
    rigKind: WILDLIFE_RIG_KIND.bird,
    heightM: 0.22,
    wingSpanM: 0.94,
    grazePitch: 0,
  }),
  pelican: Object.freeze({
    index: 6,
    rigKind: WILDLIFE_RIG_KIND.bird,
    heightM: 0.34,
    wingSpanM: 2.08,
    grazePitch: 0,
  }),
});

// Literal asset paths so build.mjs publishes and content-hashes every texture & pack file.
export const WILDLIFE_GAME_PACK_ASSET = 'assets/wildlife/game-1550.bin';
export const WILDLIFE_GAME_ALBEDO_ASSETS = Object.freeze([
  'assets/wildlife/game/wildlife-deer.jpg',
  'assets/wildlife/game/wildlife-rabbit.jpg',
  'assets/wildlife/game/wildlife-pigeon.jpg',
  'assets/wildlife/game/wildlife-gull.jpg',
  'assets/wildlife/game/wildlife-camel.jpg',
  'assets/wildlife/game/wildlife-parrot.jpg',
  'assets/wildlife/game/wildlife-pelican.jpg',
]);
export const WILDLIFE_GAME_DETAIL_ASSETS = Object.freeze([
  'assets/wildlife/game/wildlife-deer-detail.webp',
  'assets/wildlife/game/wildlife-rabbit-detail.webp',
  'assets/wildlife/game/wildlife-pigeon-detail.webp',
  'assets/wildlife/game/wildlife-gull-detail.webp',
  'assets/wildlife/game/wildlife-camel-detail.webp',
  'assets/wildlife/game/wildlife-parrot-detail.webp',
  'assets/wildlife/game/wildlife-pelican-detail.webp',
]);

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth01 = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

// Maps a bird vertex's part float (`verts[v * 8 + 6]`) to its GPU continuum piece id (0..6).
// Keeps shoulder, wrist, neck, and tail joints cleanly partitioned during cluster simplification.
export function birdSegment(part) {
  if (part < 1.0) return WILDLIFE_BIRD_JOINT.body;
  if (part < 2.0) return WILDLIFE_BIRD_JOINT.head;
  if (part < 3.0) return WILDLIFE_BIRD_JOINT.leftWingInner;
  if (part < 4.0) return WILDLIFE_BIRD_JOINT.leftWingOuter;
  if (part < 5.0) return WILDLIFE_BIRD_JOINT.rightWingInner;
  if (part < 6.0) return WILDLIFE_BIRD_JOINT.rightWingOuter;
  return WILDLIFE_BIRD_JOINT.tail;
}

// Smooth skinning weights for a bird vertex on the 7-joint WILDLIFE_BIRD_JOINT rig.
// Each joint boundary transitions smoothly across [k, k+1) so flapping wings and flexing
// primaries never tear or pinch triangles on the GPU.
export function birdSkin(part) {
  const J = WILDLIFE_BIRD_JOINT;
  if (part < 1.0) return [[J.body, 1]];
  if (part < 2.0) {
    const w = smooth01(part - 1.0);
    return w >= 0.999 ? [[J.head, 1]] : [[J.body, 1 - w], [J.head, w]];
  }
  if (part < 3.0) {
    const w = smooth01(part - 2.0);
    return w >= 0.999 ? [[J.leftWingInner, 1]] : [[J.body, 1 - w], [J.leftWingInner, w]];
  }
  if (part < 4.0) {
    const w = smooth01(part - 3.0);
    return w >= 0.999 ? [[J.leftWingOuter, 1]] : [[J.leftWingInner, 1 - w], [J.leftWingOuter, w]];
  }
  if (part < 5.0) {
    const w = smooth01(part - 4.0);
    return w >= 0.999 ? [[J.rightWingInner, 1]] : [[J.body, 1 - w], [J.rightWingInner, w]];
  }
  if (part < 6.0) {
    const w = smooth01(part - 5.0);
    return w >= 0.999 ? [[J.rightWingOuter, 1]] : [[J.rightWingInner, 1 - w], [J.rightWingOuter, w]];
  }
  const w = smooth01(part - 6.0);
  return w >= 0.999 ? [[J.tail, 1]] : [[J.body, 1 - w], [J.tail, w]];
}

/**
 * Decodes `assets/wildlife/game-1550.bin` produced by `scripts/bake-wildlife-game-meshes.py`.
 * Returns a frozen array of 4 mesh objects (`deer`, `rabbit`, `pigeon`, `gull`) matching
 * `decodeLivestockPack` conventions plus bird wing-rig pivot metadata (`wingSpan`, `wingRootX`,
 * `wingWristX`, `tailY`, `bodyLength`, `rigKind`, `birdRig`).
 */
export function decodeWildlifeGamePack(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  if (dv.byteLength < 16 || dv.getUint32(0, true) !== WILDLIFE_GAME_MAGIC) {
    throw new Error('Invalid wildlife game binary pack header');
  }
  const version = dv.getUint32(4, true);
  if (version !== WILDLIFE_GAME_VERSION) {
    throw new Error(`Unsupported wildlife game binary pack version ${version}`);
  }
  const speciesCount = dv.getUint32(8, true);
  const posScaleBits = dv.getFloat32(12, true);
  const posScale = posScaleBits > 0 && Number.isFinite(posScaleBits) ? posScaleBits : WILDLIFE_GAME_POS_SCALE;

  let off = 16;
  const out = [];
  for (let s = 0; s < speciesCount; s++) {
    if (off + 64 > dv.byteLength) {
      throw new Error(`Truncated wildlife game species header at index ${s}`);
    }
    const neckX = dv.getFloat32(off + 0, true);
    const neckY = dv.getFloat32(off + 4, true);
    const neckZ = dv.getFloat32(off + 8, true);
    const legY = dv.getFloat32(off + 12, true);
    const frontZ = dv.getFloat32(off + 16, true);
    const backZ = dv.getFloat32(off + 20, true);
    const height = dv.getFloat32(off + 24, true);
    const wingSpan = dv.getFloat32(off + 28, true);
    const wingRootX = dv.getFloat32(off + 32, true);
    const wingWristX = dv.getFloat32(off + 36, true);
    const tailY = dv.getFloat32(off + 40, true);
    const bodyLength = dv.getFloat32(off + 44, true);
    const vc = dv.getUint32(off + 48, true);
    const ic = dv.getUint32(off + 52, true);
    const rigKind = dv.getUint32(off + 56, true);
    const idxFlags = dv.getUint32(off + 60, true);
    off += 64;

    const vStride = 20;
    const verts = new Float32Array(vc * 8);
    const uvs = new Float32Array(vc * 2);
    for (let i = 0; i < vc; i++) {
      const vo = off + i * vStride;
      const w = i * 8;
      verts[w + 0] = dv.getInt16(vo + 0, true) * posScale;
      verts[w + 1] = dv.getInt16(vo + 2, true) * posScale;
      verts[w + 2] = dv.getInt16(vo + 4, true) * posScale;
      const nx = dv.getInt16(vo + 6, true) / 16384;
      const ny = dv.getInt16(vo + 8, true) / 16384;
      const nz = dv.getInt16(vo + 10, true) / 16384;
      const nl = Math.hypot(nx, ny, nz) || 1;
      verts[w + 3] = nx / nl;
      verts[w + 4] = ny / nl;
      verts[w + 5] = nz / nl;
      verts[w + 6] = dv.getInt16(vo + 12, true) * 0.001;
      const ctRaw = dv.getInt16(vo + 14, true);
      verts[w + 7] = ctRaw < 0 ? (-ctRaw) * 0.001 : (ctRaw > 0 ? 16.0 + ctRaw : 0.0);
      uvs[i * 2 + 0] = dv.getUint16(vo + 16, true) / 65535;
      uvs[i * 2 + 1] = dv.getUint16(vo + 18, true) / 65535;
    }
    off += vc * vStride;

    const indices = new Uint32Array(ic);
    if (idxFlags & 1) {
      for (let k = 0; k < ic; k++) indices[k] = dv.getUint32(off + k * 4, true);
      off += ic * 4;
    } else {
      for (let k = 0; k < ic; k++) indices[k] = dv.getUint16(off + k * 2, true);
      off += ic * 2 + ((ic * 2) % 4);
    }

    const name = WILDLIFE_GAME_NAMES[s] ?? `wildlife_${s}`;
    const isBird = rigKind === WILDLIFE_RIG_KIND.bird;
    const birdRig = isBird
      ? Object.freeze({
          headPivot: Object.freeze([neckX, neckY, neckZ]),
          leftWingPivot: Object.freeze([-wingRootX, legY, frontZ]),
          leftWristPivot: Object.freeze([-wingWristX, legY, frontZ]),
          rightWingPivot: Object.freeze([wingRootX, legY, frontZ]),
          rightWristPivot: Object.freeze([wingWristX, legY, frontZ]),
          tailPivot: Object.freeze([0, tailY, backZ]),
          wingSpan,
          wingRootX,
          wingWristX,
          bodyLength,
        })
      : null;

    out.push(Object.freeze({
      name,
      rigKind,
      neckPivot: Object.freeze([neckX, neckY, neckZ]),
      legY,
      frontZ,
      backZ,
      height,
      wingSpan,
      wingRootX,
      wingWristX,
      tailY,
      bodyLength,
      grazePitch: WILDLIFE_GAME_GRAZE_PITCH[s] ?? 0,
      birdRig,
      albedoAsset: WILDLIFE_GAME_ALBEDO_ASSETS[s] ?? null,
      detailAsset: WILDLIFE_GAME_DETAIL_ASSETS[s] ?? null,
      vertices: verts,
      uvs,
      indices,
      indexCount: ic,
    }));
  }
  return Object.freeze(out);
}

let cachedWildlifeGameMeshes = null;

/**
 * Loads `assets/wildlife/game-1550.bin` synchronously under Node (used by the offline
 * animal continuum baker and asset verification tests).
 */
export function getWildlifeGameMeshes({ reload = false } = {}) {
  if (cachedWildlifeGameMeshes && !reload) return cachedWildlifeGameMeshes;
  if (typeof process !== 'undefined' && process.versions?.node && typeof process.getBuiltinModule === 'function') {
    const fsSync = process.getBuiltinModule('node:fs');
    const pathMod = process.getBuiltinModule('node:path');
    const urlMod = process.getBuiltinModule('node:url');
    const dir = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
    const buf = fsSync.readFileSync(pathMod.resolve(dir, '../../assets/wildlife/game-1550.bin'));
    cachedWildlifeGameMeshes = decodeWildlifeGamePack(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    return cachedWildlifeGameMeshes;
  }
  throw new Error('The wildlife game pack is a bake source, read under node');
}
