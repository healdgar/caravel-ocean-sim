// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical 3D cultivated botanicals (trellised vineyards, orchard apples, gnarled Mediterranean olives, and village
// courtyard figs) in the One Continuum WIND pipeline (AGENTS.md rules 1-3).
// Every prototype is grown from real botanical genomes in forestmodeler (scripts/bake-cultivated-botanicals.py),
// baked with a real 32-bone damped-spring skeleton (scripts/prepare-vineyard-continuum.mjs) into one WIND Continuum
// atlas, stepped on the GPU across 8 wind bearings x 2 phases (js/wgsl/vineyard-continuum.js), shaded with per-leaf
// continuumLeafSeason phenology + seasonal 3D fruiting, shadow-cast into landShadows, and rendered at distance via
// 1-triangle relightable depth-aware octahedral G-buffer cards with bare deciduous winter tiles.
import { OLD_WORLD_LAND } from './old-world.js';
import { CITY_BLOCK_FLOATS, CITY_GROUND } from './old-world-city.js';
import { CROFT_SUBPLOT, croftSubplotAt, croftVineCloseFilter, croftOrchardGridPoints } from './croft-layout.js';
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER, CONTINUUM_HEADER_WORDS, CONTINUUM_KIND, CONTINUUM_NEVER, CONTINUUM_TYPE,
  continuumFloatWord, continuumRoom, loadContinuumAtlas, packContinuumBody, packContinuumUV,
} from './continuum-format.js';
import { createContinuumScene, requestContinuumAtlas } from './continuum-scene.js';
import { CONTINUUM_GROUNDED } from './continuum-ground.js';
import { CONTINUUM_WIND_BONES, CONTINUUM_WIND_POSE, CONTINUUM_WIND_SKELETON } from './wgsl/continuum-wind.js';
import { requestOnce } from './gpu-program-cache.js';
import { meadowGrowthDay } from './meadow-crops.js';
import { forestYearPhase, forestHemisphereDays } from './forest-phenology.js';
import { climateDayTempC } from './weather-state.js';
import { vineyardWindComputeWGSL } from './wgsl/vineyard-continuum.js';

export const VINEYARD_CONTINUUM_FORMAT = 'waterworld.vineyard-continuum';
export const VINEYARD_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
export const VINEYARD_ROW_SPACING_M = 2.35;
export const VINEYARD_BAY_LENGTH_M = 3.60;
export const VINEYARD_HEADLAND_M = 2.40;
export const VINEYARD_OLIVE_SPACING_M = 10.2;
export const VINEYARD_MAX_INSTANCES = 96000;

export const VINEYARD_TYPES = Object.freeze([
  'vine-a', 'vine-b', 'vine-end',
  'apple-a', 'apple-b',
  'olive-a', 'olive-b',
  'fig-a', 'fig-b',
]);

export const VINEYARD_SPECIES = Object.freeze({
  GRAPEVINE: 0,
  APPLE: 1,
  OLIVE: 2,
  FIG: 3,
});

export const VINEYARD_TYPE_SPECIES = Object.freeze([
  'grapevine', 'grapevine', 'grapevine',
  'apple', 'apple',
  'olive', 'olive',
  'fig', 'fig',
]);

export const VINEYARD_TYPE_SPECIES_ID = Object.freeze([
  VINEYARD_SPECIES.GRAPEVINE, VINEYARD_SPECIES.GRAPEVINE, VINEYARD_SPECIES.GRAPEVINE,
  VINEYARD_SPECIES.APPLE, VINEYARD_SPECIES.APPLE,
  VINEYARD_SPECIES.OLIVE, VINEYARD_SPECIES.OLIVE,
  VINEYARD_SPECIES.FIG, VINEYARD_SPECIES.FIG,
]);

export const VINEYARD_SPECIES_TYPES = Object.freeze({
  grapevine: Object.freeze([0, 1, 2]),
  vine: Object.freeze([0, 1, 2]),
  apple: Object.freeze([3, 4]),
  olive: Object.freeze([5, 6]),
  fig: Object.freeze([7, 8]),
});

// Deciduous prototype IDs that also bake bare winter octahedral cards (evergreen olives 5..6 stay in silvery leaf).
export const VINEYARD_BARE_TYPE_IDS = Object.freeze([0, 1, 2, 3, 4, 7, 8]);

// Material slots packed into byte 0 of each continuum vertex word.
export const VINEYARD_MAT = Object.freeze({
  BARK: 0,
  STAKE: 1,
  CANE: 2,
  BARK_APPLE: 3,
  BARK_OLIVE: 4,
  BARK_FIG: 5,
  LEAF_VINE: 6,
  LEAF_APPLE: 7,
  LEAF_OLIVE: 8,
  LEAF_FIG: 9,
  GRAPE: 10,
  APPLE: 11,
  OLIVE: 12,
  FIG: 13,
});

// GPU wind lane layout (matches js/wgsl/forest-continuum.js damped-spring bone rest layout).
export const VINEYARD_WIND_BEARINGS = 8;
export const VINEYARD_WIND_LANES = VINEYARD_WIND_BEARINGS * 2;
export const VINEYARD_WIND_BONE_FLOATS = 16;
export const VINEYARD_WIND_MAX_TYPES = 16;
export const VINEYARD_WIND_SEASON_ROWS = 3;
export const VINEYARD_WIND_UNIFORM_BYTES = 32 + VINEYARD_WIND_MAX_TYPES * VINEYARD_WIND_SEASON_ROWS * 16;
export const vineyardWindSkeletons = (types) => types * VINEYARD_WIND_LANES;
export const vineyardWindStateBytes = (types) => (2 + vineyardWindSkeletons(types) * CONTINUUM_WIND_BONES * 2) * 16;

// Type material block (CONTINUUM_TYPE.material, 6 words):
//   +0 variant tag (f32), +1 packed splat look (leafMat | ao<<8 | tone<<16 | species<<24),
//   +2..+3 uvLow (vec2f), +4..+5 uvScale (vec2f) matching js/forest-continuum.js.
export const VINEYARD_CONTINUUM_MATERIAL = Object.freeze({
  variant: CONTINUUM_TYPE.material,
  splat: CONTINUUM_TYPE.material + 1,
  uvLow: CONTINUUM_TYPE.material + 2,
  uvScale: CONTINUUM_TYPE.material + 4,
});

// Texture array dimensions matching scripts/pack-vineyard-textures.py.
export const VINEYARD_BARK_LAYERS = 10; // 0..5 barks (vine, stake, cane, apple, olive, fig), 6..9 fruits (grape, apple, olive, fig)
export const VINEYARD_LEAF_LAYERS = 4;  // 0..3 anatomical leaf cutouts (vine, apple, olive, fig)

// Land resources read by the vineyard fragment shader (exact slice of terrain.js nearResources statically used).
export const VINEYARD_CONTINUUM_BINDINGS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 19, 20, 21, 24]);

// Quoted verbatim so build.mjs discovers, versions, and publishes all files automatically.
export const VINEYARD_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/vineyard-continuum/manifest.json',
  'atlas.bin.gz': 'assets/vineyard-continuum/atlas.bin.gz',
  'bark-albedo.webp': 'assets/vineyard-continuum/bark-albedo.webp',
  'bark-detail.webp': 'assets/vineyard-continuum/bark-detail.webp',
  'leaf-albedo.png': 'assets/vineyard-continuum/leaf-albedo.png',
  'leaf-detail.png': 'assets/vineyard-continuum/leaf-detail.png',
});

// Cultivated species leaf + fruit calendars calibrated to the Harvard Forest (42.5°N) reference in js/forest-phenology.js
// so climate-warmth shifting lands authentic Mediterranean budburst (mid-late March / early April in Lisbon, leaving
// March 4 cleanly bare/dormant) and inverts 182 days in the Southern Hemisphere. Olive stays 100% evergreen year-round.
export const VINEYARD_PHENOLOGY = Object.freeze({
  grapevine: Object.freeze({
    days: Object.freeze([134, 162, 286, 320]),
    floor: 0,
    autumn: Object.freeze([[0.34, 0.20, 0.024], [0.22, 0.048, 0.018]]),
    fruit: Object.freeze({ set: 160, ripe: 245, drop: 295 }),
    leafMat: VINEYARD_MAT.LEAF_VINE,
  }),
  apple: Object.freeze({
    days: Object.freeze([128, 156, 278, 312]),
    floor: 0,
    autumn: Object.freeze([[0.36, 0.24, 0.032], [0.26, 0.12, 0.024]]),
    fruit: Object.freeze({ set: 145, ripe: 255, drop: 305 }),
    leafMat: VINEYARD_MAT.LEAF_APPLE,
  }),
  olive: Object.freeze({
    days: null,
    floor: 1,
    autumn: null,
    fruit: Object.freeze({ set: 165, ripe: 295, drop: 355 }),
    leafMat: VINEYARD_MAT.LEAF_OLIVE,
  }),
  fig: Object.freeze({
    days: Object.freeze([140, 168, 276, 310]),
    floor: 0,
    autumn: Object.freeze([[0.38, 0.28, 0.036], [0.28, 0.16, 0.026]]),
    fruit: Object.freeze({ set: 155, ripe: 235, drop: 285 }),
    leafMat: VINEYARD_MAT.LEAF_FIG,
  }),
});

const VINEYARD_REF_CLIMATE = Object.freeze({
  monthlyTempC: [-5.8, -4.3, 0.0, 6.6, 12.8, 17.4, 20.0, 19.2, 15.0, 8.8, 3.2, -2.6],
  latitude: 42.5,
});

function vineyardHash2i(a, b) {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) ^ 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const vineyardNorm = (x, y, z) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

const vineyardCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const vineyardSmooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / Math.max(1e-4, b - a)));
  return t * t * (3 - 2 * t);
};

// Packs per-instance botanical colour tint [r, g, b] around 1.0 (0..2 range) into record.spare.x
// matching CONTINUUM_CARD_TINT_FOREST (`unpack4x8unorm(spare.x).rgb * 2.0`, neutral = 0x00808080).
export function packVineyardTint(tint = [1, 1, 1]) {
  const byte = (v) => Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(2, v)) * 0.5 * 255)));
  return (byte(tint[0]) | (byte(tint[1]) << 8) | (byte(tint[2]) << 16)) >>> 0;
}

// Packs vertex `high` (16 bits: species | isLeaf<<4 | isFruit<<5 | exposure8<<6) and `word` (32 bits: mat | ao<<8 | tone<<16 | flex<<24).
export function packVineyardVertex({ mat, ao = 0.75, tone = 0.5, flex = 0, species = 0, isLeaf = false, isFruit = false, exposure = 0.5 }) {
  const u8 = (v) => Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, v)) * 255)));
  const m = Math.max(0, Math.min(255, Math.round(mat)));
  const sp = Math.max(0, Math.min(15, species | 0));
  const high = (sp | (isLeaf ? 16 : 0) | (isFruit ? 32 : 0) | (u8(exposure) << 6)) >>> 0;
  const word = (m | (u8(ao) << 8) | (u8(tone) << 16) | (u8(flex) << 24)) >>> 0;
  return { high, word };
}

export function packVineyardSplatWord(speciesName) {
  const spId = speciesName === 'apple' ? VINEYARD_SPECIES.APPLE
    : speciesName === 'olive' ? VINEYARD_SPECIES.OLIVE
      : speciesName === 'fig' ? VINEYARD_SPECIES.FIG
        : VINEYARD_SPECIES.GRAPEVINE;
  const leafMat = VINEYARD_PHENOLOGY[speciesName]?.leafMat ?? VINEYARD_MAT.LEAF_VINE;
  return (leafMat | (180 << 8) | (145 << 16) | (spId << 24)) >>> 0;
}

// Packs one baked cultivated botanical prototype into the canonical WIND + UV Continuum body layout.
export function packVineyardContinuumBody({
  triangles, variant, speciesName, vertex, farWord, uv = () => [0, 0], uvRange = [0, 0, 1, 1], wind, farWind,
}, baked) {
  const [lowU, lowV, rawSpanU, rawSpanV] = uvRange;
  const spanU = Math.max(rawSpanU, 1e-3);
  const spanV = Math.max(rawSpanV, 1e-3);
  return packContinuumBody({
    triangles,
    material: [
      continuumFloatWord((variant + 0.5) / VINEYARD_TYPES.length),
      packVineyardSplatWord(speciesName),
      continuumFloatWord(lowU),
      continuumFloatWord(lowV),
      continuumFloatWord(spanU),
      continuumFloatWord(spanV),
    ],
    vertex,
    farWord,
    streams: {
      uv: (v) => {
        const [u, w] = uv(v);
        return [packContinuumUV([Math.max(0, Math.min(1, (u - lowU) / spanU)), Math.max(0, Math.min(1, (w - lowV) / spanV))])];
      },
      wind: (v) => [wind(v)],
    },
    farStreams: { wind: (i) => [farWind(i)] },
  }, baked);
}

export function validateVineyardContinuumManifest(manifest) {
  if (manifest?.format !== VINEYARD_CONTINUUM_FORMAT || manifest.version !== VINEYARD_CONTINUUM_VERSION) {
    throw Error('Invalid vineyard continuum manifest: rebake it');
  }
  const { types, atlas, layout } = manifest;
  if (!Array.isArray(types) || types.length !== VINEYARD_TYPES.length) {
    throw Error(`The vineyard continuum holds ${types?.length ?? 0} types, expected ${VINEYARD_TYPES.length}`);
  }
  if (!((layout?.streams ?? 0) & 2)) {
    throw Error('The vineyard continuum atlas is missing the UV side stream: rebake it');
  }
  if (!((layout?.streams ?? 0) & 8)) {
    throw Error('The vineyard continuum atlas is missing the WIND side stream: rebake it');
  }
  types.forEach((type, id) => {
    if (type.id !== id || type.name !== VINEYARD_TYPES[id] || !/^[0-9a-f]{64}$/.test(type.fingerprint ?? '')) {
      throw Error(`Vineyard continuum type ${id} is malformed`);
    }
    if (!(type.clusters?.count > 0) || !(type.chain?.baseTriangles >= 4) || !(type.chain.steps >= 1 && type.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Vineyard continuum type ${id} is incomplete`);
    }
    const bones = type.wind?.bones;
    if (!Array.isArray(bones) || bones.length !== CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS || !bones.every(Number.isFinite) || !((Math.round(bones[3]) >> 8) & 1)) {
      throw Error(`Vineyard continuum type ${id} (${type.name}) has no valid WIND skeleton: rebake it`);
    }
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('The vineyard continuum atlas is malformed');
  }
  return manifest;
}

export function loadVineyardContinuum({ fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets: VINEYARD_CONTINUUM_ASSETS, validate: validateVineyardContinuumManifest, label: 'vineyard', fetchAsset });
}

export function requestVineyardContinuumAtlas(device, fetchAsset = fetch) {
  return requestContinuumAtlas(device, 'vineyard', () => loadVineyardContinuum({ fetchAsset }));
}

// Shared climate-warmth shift against the Harvard Forest reference (matching js/forest-phenology.js).
function vineyardWarmthShift(climate, latitude, refDay, scale, lo, hi) {
  if (!climate) {
    return Math.max(-18, Math.min(18, (43 - Math.abs(latitude ?? 39)) * 2.0)) * (scale < 0 ? -1 : 1);
  }
  const south = forestHemisphereDays(latitude);
  const dayDate = (d) => Date.UTC(1551, 0, 1) + (((d % 365) + 365) % 365) * 86400000;
  let sum = 0;
  for (let k = 0; k < 60; k += 5) {
    sum += climateDayTempC(climate, dayDate(refDay + south - k), latitude)
      - climateDayTempC(VINEYARD_REF_CLIMATE, dayDate(refDay - k), VINEYARD_REF_CLIMATE.latitude);
  }
  return Math.max(lo, Math.min(hi, scale * (sum / 12)));
}

// Per-species seasonal state for VineyardSeason uniform (16 floats: grape, apple, olive, fig x [fruitSize, ripeness, leafiness, autumnTurn]).
export function vineyardSpeciesSeason(species, day, latitude = 39, climate = null) {
  const spec = VINEYARD_PHENOLOGY[species] ?? VINEYARD_PHENOLOGY.grapevine;
  // Warmer Mediterranean latitudes (< 42 deg) advance fruit set ~10-20 days earlier than cool northern valleys.
  const warmShift = Math.max(-10, Math.min(20, (43 - Math.abs(latitude ?? 39)) * 2.2));
  const fSet = spec.fruit.set - warmShift * 0.65;
  const fRipe = spec.fruit.ripe - warmShift * 0.55;
  const fDrop = spec.fruit.drop - warmShift * 0.30;
  const fruitSwelling = vineyardSmooth(fSet, fSet + 42, day);
  const fruitKept = 1 - vineyardSmooth(fDrop - 10, fDrop + 10, day);
  const fruitSize = Math.max(0, Math.min(1, fruitSwelling * fruitKept));
  const ripeness = vineyardSmooth(fRipe - 42, fRipe + 4, day);

  if (!spec.days || spec.floor >= 1) {
    return [fruitSize, ripeness, 1.0, 0.0];
  }
  const [budStart, budFull, fallStart, bareDay] = spec.days;
  const springShift = climate
    ? vineyardWarmthShift(climate, latitude, budStart, -4.0, -75, 45)
    : -warmShift;
  const autumnShift = climate
    ? vineyardWarmthShift(climate, latitude, fallStart, 4.0, -40, 60)
    : 0;
  const b = budStart + springShift;
  const f = budFull + springShift;
  const s = Math.max(fallStart + autumnShift, f + 45);
  const e = s + (bareDay - fallStart);
  const leaf = vineyardSmooth(b, f, day) * (1 - vineyardSmooth(s + 8, e + 12, day));
  const autumn = vineyardSmooth(s - 12, e - 4, day);
  return [fruitSize, ripeness, leaf, autumn];
}

// Returns Float32Array(16) packing [grape(4), apple(4), olive(4), fig(4)] for the GPU VineyardSeason uniform.
export function vineyardSeasonParams(dateMs = null, latitude = 39, climate = null) {
  const day = meadowGrowthDay(dateMs, latitude) ?? 180;
  return new Float32Array([
    ...vineyardSpeciesSeason('grapevine', day, latitude, climate),
    ...vineyardSpeciesSeason('apple', day, latitude, climate),
    ...vineyardSpeciesSeason('olive', day, latitude, climate),
    ...vineyardSpeciesSeason('fig', day, latitude, climate),
  ]);
}

// Builds the 3-vec4f-per-type seasonal leaf table read by vineyardPoseSync (identical layout to forestSeasonTable in
// js/forest-phenology.js so continuumLeafSeason and continuumCardVS evaluate identically across forest & orchards).
export function vineyardSeasonTable(climate = null, latitude = climate?.latitude ?? 39) {
  const table = new Float32Array(VINEYARD_WIND_MAX_TYPES * VINEYARD_WIND_SEASON_ROWS * 4);
  const year = 365;
  const south = forestHemisphereDays(latitude);
  let coldest = Infinity;
  if (climate) {
    for (let m = 0; m < 12; m++) {
      coldest = Math.min(coldest, climateDayTempC(climate, Date.UTC(1551, 0, 1) + Math.round(15 + m * 30.4) * 86400000, latitude));
    }
  }
  VINEYARD_TYPE_SPECIES.forEach((species, id) => {
    const spec = VINEYARD_PHENOLOGY[species];
    if (!spec?.days || spec.floor >= 1) return; // Evergreen olive -> all-zero row -> spare.y == 0u!
    const [budburst, leafFull, leafFall, leafBare] = spec.days;
    const springShift = vineyardWarmthShift(climate, latitude, budburst, -4.0, -75, 45);
    const autumnShift = vineyardWarmthShift(climate, latitude, leafFall, 4.0, -40, 60);
    let floor = spec.floor;
    if (Number.isFinite(coldest)) {
      floor = Math.max(floor, Math.max(0, Math.min(1, (coldest - 15) / 8)));
    }
    if (floor >= 1) return;
    const b = budburst + springShift;
    const f = leafFull + springShift;
    const s = Math.max(leafFall + autumnShift, f + 45);
    const e = s + (leafBare - leafFall);
    const mid = (e + (b + year)) / 2 + south;
    const from = (d) => ((((d + south - mid) % year) + year) % year) / year;
    const at = id * VINEYARD_WIND_SEASON_ROWS * 4;
    table.set([((((mid % year) + year) % year) / year), from(b), (f - b) / year, from(s)], at);
    table.set([...spec.autumn[0], (e - s) / year], at + 4);
    table.set([...spec.autumn[1], floor], at + 8);
  });
  return table;
}

// Orthonormal right-handed basis quaternion aligning local +X along the pitched vineyard row tangent and +Y nearly
// vertical so all three trunks and the trellis stake seat cleanly on hillside slopes without floating.
function vineyardRowTurn(alongX, alongZ, slopeAlong, slopeAcross) {
  const ax = vineyardNorm(alongX, Math.max(-0.52, Math.min(0.52, slopeAlong)), alongZ);
  const acrossX = -alongZ, acrossZ = alongX;
  const upHint = vineyardNorm(-alongX * slopeAlong * 0.25 - acrossX * slopeAcross * 0.22, 1.0, -alongZ * slopeAlong * 0.25 - acrossZ * slopeAcross * 0.22);
  const az = vineyardNorm(...vineyardCross(ax, upHint));
  const ay = vineyardNorm(...vineyardCross(az, ax));
  const trace = ax[0] + ay[1] + az[2];
  let q;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(ay[2] - az[1]) / s, (az[0] - ax[2]) / s, (ax[1] - ay[0]) / s, s / 4];
  } else if (ax[0] > ay[1] && ax[0] > az[2]) {
    const s = Math.sqrt(1 + ax[0] - ay[1] - az[2]) * 2;
    q = [s / 4, (ay[0] + ax[1]) / s, (az[0] + ax[2]) / s, (ay[2] - az[1]) / s];
  } else if (ay[1] > az[2]) {
    const s = Math.sqrt(1 + ay[1] - ax[0] - az[2]) * 2;
    q = [(ay[0] + ax[1]) / s, s / 4, (az[1] + ay[2]) / s, (az[0] - ax[2]) / s];
  } else {
    const s = Math.sqrt(1 + az[2] - ax[0] - ay[1]) * 2;
    q = [(az[0] + ax[2]) / s, (az[1] + ay[2]) / s, s / 4, (ax[1] - ay[0]) / s];
  }
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

// Upright yaw quaternion matching forestStandRoots: local +X -> (cos(yaw), 0, sin(yaw)).
function vineyardYawTurn(yaw) {
  const half = yaw * 0.5;
  return [0, -Math.sin(half), 0, Math.cos(half)];
}

function vineyardInsidePolygon2D(fig, x, z) {
  let inside = false;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    if ((bz > z) !== (az > z) && x < ax + ((bx - ax) * (z - az)) / (bz - az)) inside = !inside;
  }
  return inside;
}

function vineyardMinEdgeDistSq2D(fig, x, z) {
  let best = Infinity;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const ex = x - (ax + dx * t), ez = z - (az + dz * t);
    const d2 = ex * ex + ez * ez;
    if (d2 < best) best = d2;
  }
  return best;
}

function vineyardDistSqToSegment2D(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const ex = px - (ax + dx * t), ez = pz - (az + dz * t);
  return ex * ex + ez * ez;
}

// Scans a board's OLD_WORLD_LAND.VINES furlongs, OLD_WORLD_LAND.GARDEN croft subplots (when croftLayout is provided),
// and OLD_WORLD_LAND.OLIVES groves, emitting deterministic physical 3D WIND instances for trellised grapevines,
// heritage orchard apples, gnarled Mediterranean olives, and village courtyard figs.
export function buildVineyardInstancesFromBoard({
  board,
  region,
  city = null,
  port = null,
  groundAt = () => 0,
  tropical = false,
  maxInstances = VINEYARD_MAX_INSTANCES,
  croftLayout = null,
  orchardPoints = null,
} = {}) {
  if (!board?.figures || !board?.uses || tropical) return [];
  const ox = board.origin?.x ?? region?.x ?? 0;
  const oz = board.origin?.z ?? region?.z ?? 0;
  const bSize = board.size || 0;
  const bIndex = board.index || null;
  const bSpan = board.span ?? region?.span ?? 8192;
  const bx0 = ox - bSpan * 0.5, bz0 = oz - bSpan * 0.5;
  const bCell = bSize > 0 ? bSpan / bSize : 1;

  // Build compact road/lane/street/bridge/river exclusion segments and building/square OBBs so cultivated rows &
  // orchard trees never intrude onto paths, streams, plazas, quays, or house plots anywhere in the world.
  const waySegs = [];
  if (Array.isArray(board.roads)) {
    for (const road of board.roads) {
      for (let i = 1; i < road.length; i++) {
        const a = road[i - 1], b = road[i];
        waySegs.push([a[0], a[1], b[0], b[1], 5.6]);
      }
    }
  }
  if (board.lanes && board.lanes.length >= 4) {
    for (let i = 0; i + 3 < board.lanes.length; i += 4) {
      waySegs.push([ox + board.lanes[i], oz + board.lanes[i + 1], ox + board.lanes[i + 2], oz + board.lanes[i + 3], 3.6]);
    }
  }
  if (Array.isArray(board.streets)) {
    for (const st of board.streets) {
      const pts = st?.pts;
      if (!pts || pts.length < 2) continue;
      const hw = (st.kind === 'road' ? Math.max(st.hw || 3.2, 3.2) : st.kind === 'quay' ? Math.max(st.hw || 3.4, 3.4) : (st.hw || 2.2)) + 2.4;
      for (let i = 1; i < pts.length; i++) {
        waySegs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], hw]);
      }
    }
  }
  const bridges = board.bridges ?? port?.country?.bridges ?? [];
  for (const br of bridges) {
    const hl = Math.max(4, (br.length || 10) * 0.5 + 2.0);
    const hw = Math.max(br.halfWidth || 2.8, 2.8) + 2.6;
    waySegs.push([br.x - br.ux * hl, br.z - br.uz * hl, br.x + br.ux * hl, br.z + br.uz * hl, hw]);
  }
  if (Array.isArray(board.rivers)) {
    for (const river of board.rivers) {
      for (let k = 12; k < river.length; k += 12) {
        const a = k - 12;
        const half = Math.max(3.0, (river[a + 2] + river[k + 2]) * 0.5 + 4.2);
        waySegs.push([ox + river[a], oz + river[a + 1], ox + river[k], oz + river[k + 1], half]);
      }
    }
  }

  const squares = [];
  for (const sq of board.squares ?? []) {
    const r = (sq.mean || 6) + 3.0;
    squares.push([sq.x, sq.z, r, r * r]);
  }
  const obbs = [];
  const pushOBB = (x, z, c, s, hw, hd) => {
    obbs.push([x, z, c, s, hw, hd, Math.hypot(hw, hd)]);
  };
  for (const lot of board.lots ?? []) {
    pushOBB(lot.x, lot.z, lot.c ?? 1, lot.s ?? 0, (lot.w || 6) * 0.5 + 2.4, (lot.d || 6) * 0.5 + 2.4);
  }
  const blocks = city?.blocks;
  if (blocks?.length >= CITY_BLOCK_FLOATS) {
    for (let o = 0; o + CITY_BLOCK_FLOATS <= blocks.length; o += CITY_BLOCK_FLOATS) {
      const bx = blocks[o], bz = blocks[o + 2], yaw = blocks[o + 3], w = blocks[o + 4], d = blocks[o + 5];
      if (!(w > 0 && d > 0)) continue;
      pushOBB(bx, bz, Math.cos(yaw), Math.sin(yaw), w * 0.5 + 2.4, d * 0.5 + 2.4);
    }
  }
  for (const inst of port?.instances ?? []) {
    if (!Number.isFinite(inst?.x) || !Number.isFinite(inst?.z)) continue;
    const yaw = inst.yaw || 0;
    pushOBB(inst.x, inst.z, Math.cos(yaw), Math.sin(yaw), (inst.width || 8) * 0.5 + 2.4, (inst.length || 8) * 0.5 + 2.4);
  }
  const hasCityGround = typeof city?.groundAt === 'function';

  const blockedByBuilt = (x, z, localSegs = waySegs, localSquares = squares, localOBBs = obbs) => {
    if (hasCityGround) {
      const cg = city.groundAt(x, z);
      if (cg === CITY_GROUND.STREET || cg === CITY_GROUND.SQUARE || cg === CITY_GROUND.HOUSE || cg === CITY_GROUND.CASTLE) return true;
    }
    for (let i = 0; i < localSegs.length; i++) {
      const s = localSegs[i];
      if (vineyardDistSqToSegment2D(x, z, s[0], s[1], s[2], s[3]) < s[4] * s[4]) return true;
    }
    for (let i = 0; i < localSquares.length; i++) {
      const sq = localSquares[i];
      const dx = x - sq[0], dz = z - sq[1];
      if (dx * dx + dz * dz < sq[3]) return true;
    }
    for (let i = 0; i < localOBBs.length; i++) {
      const b = localOBBs[i];
      const dx = x - b[0], dz = z - b[1];
      if (Math.abs(dx) > b[6] || Math.abs(dz) > b[6]) continue;
      const lx = dx * b[2] + dz * b[3];
      const lz = -dx * b[3] + dz * b[2];
      if (Math.abs(lx) < b[4] && Math.abs(lz) < b[5]) return true;
    }
    return false;
  };

  const clearedWoodAt = (fig, x, z) => {
    if (!bIndex || bSize <= 0) return false;
    const ci = Math.floor((x - bx0) / bCell);
    const cj = Math.floor((z - bz0) / bCell);
    if (ci < 0 || cj < 0 || ci >= bSize || cj >= bSize) return false;
    if (bIndex[cj * bSize + ci] !== 0) return false;
    return vineyardInsidePolygon2D(fig, bx0 + (ci + 0.5) * bCell, bz0 + (cj + 0.5) * bCell);
  };

  const instances = [];
  const headlandSq = VINEYARD_HEADLAND_M * VINEYARD_HEADLAND_M;
  const regHalf = region?.span ? region.span * 0.495 : Infinity;
  const regX = region?.x ?? 0, regZ = region?.z ?? 0;

  const filterLocalExclusions = (minX, maxX, minZ, maxZ) => {
    const pad = 12;
    return {
      localSegs: waySegs.filter((s) => (
        Math.max(s[0], s[2]) >= minX - pad && Math.min(s[0], s[2]) <= maxX + pad
        && Math.max(s[1], s[3]) >= minZ - pad && Math.min(s[1], s[3]) <= maxZ + pad
      )),
      localSquares: squares.filter((sq) => (
        sq[0] + sq[2] >= minX - 2 && sq[0] - sq[2] <= maxX + 2
        && sq[1] + sq[2] >= minZ - 2 && sq[1] - sq[2] <= maxZ + 2
      )),
      localOBBs: obbs.filter((b) => (
        b[0] + b[6] >= minX - 2 && b[0] - b[6] <= maxX + 2
        && b[1] + b[6] >= minZ - 2 && b[1] - b[6] <= maxZ + 2
      )),
    };
  };

  const emitVineBay = (cx, cz, alongX, alongZ, acrossX, acrossZ, bayStep, isStart, isEndBay, h0, h1, h2) => {
    const gy = groundAt(cx, cz);
    if (!Number.isFinite(gy) || gy < 0.85) return;
    const halfProbe = bayStep * 0.45;
    const yPrev = groundAt(cx - alongX * halfProbe, cz - alongZ * halfProbe);
    const yNext = groundAt(cx + alongX * halfProbe, cz + alongZ * halfProbe);
    const yLeft = groundAt(cx - acrossX * 0.65, cz - acrossZ * 0.65);
    const yRight = groundAt(cx + acrossX * 0.65, cz + acrossZ * 0.65);
    if (!Number.isFinite(yPrev) || !Number.isFinite(yNext) || yPrev < 0.55 || yNext < 0.55) return;
    const slopeAlong = (yNext - yPrev) / (2 * halfProbe);
    const slopeAcross = (Number.isFinite(yRight) && Number.isFinite(yLeft)) ? (yRight - yLeft) / 1.30 : 0;
    if (Math.hypot(slopeAlong, slopeAcross) > 0.52) return;

    const scaleX = Math.max(0.84, Math.min(1.14, bayStep / VINEYARD_BAY_LENGTH_M));
    const flip = isStart || (!isEndBay && h1 > 0.5);
    const dirX = flip ? -alongX : alongX;
    const dirZ = flip ? -alongZ : alongZ;
    const dirSlopeAlong = flip ? -slopeAlong : slopeAlong;
    const dirSlopeAcross = flip ? -slopeAcross : slopeAcross;
    // Types 0..1 are interior 3-vine trellised bays (`vine-a`, `vine-b`); type 2 is braced end-post bay (`vine-end`).
    const type = (isStart || isEndBay) ? 2 : (h0 > 0.5 ? 1 : 0);
    const scale = scaleX * (0.94 + 0.12 * h1);

    instances.push({
      position: [cx, gy, cz],
      turn: vineyardRowTurn(dirX, dirZ, dirSlopeAlong, dirSlopeAcross),
      scale,
      type,
      species: 'grapevine',
      seed: Math.floor(h0 * 0xffffffff) >>> 0,
      tint: [0.92 + 0.16 * h2, 0.94 + 0.12 * h1, 0.90 + 0.16 * h0],
    });
  };

  const subplotAtFn = croftLayout === false ? null : (croftLayout?.croftSubplotAt ?? croftSubplotAt);
  const vineCloseFilterFn = croftLayout === false ? null : (croftLayout?.croftVineCloseFilter ?? croftVineCloseFilter);
  const orchardGridFn = croftLayout === false ? null : (croftLayout?.croftOrchardGridPoints ?? croftOrchardGridPoints);
  const vineCloseKind = croftLayout === false ? null : (croftLayout?.CROFT_SUBPLOT?.VINE_CLOSE ?? CROFT_SUBPLOT.VINE_CLOSE);
  const hasOrchardSource = Boolean(Array.isArray(orchardPoints) || typeof orchardGridFn === 'function');

  // 1. Place village croft orchards (apple, fig, olive) & Mediterranean olive groves FIRST so large hillside vineyards
  //    can never starve domestic orchards out of the instance cap on giant maps like Lisbon.
  const treePoints = Array.isArray(orchardPoints)
    ? orchardPoints
    : typeof orchardGridFn === 'function'
      ? orchardGridFn(board, {
        isBlocked: (x, z) => blockedByBuilt(x, z),
        heightAt: groundAt,
        tropical,
        region,
        maxPoints: maxInstances,
      })
      : [];

  for (let i = 0; i < treePoints.length; i++) {
    if (instances.length >= maxInstances) break;
    const pt = treePoints[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) continue;
    const candidates = VINEYARD_SPECIES_TYPES[pt.species];
    if (!candidates || !candidates.length || pt.species === 'grapevine' || pt.species === 'vine') continue;
    if (Math.abs(pt.x - regX) > regHalf || Math.abs(pt.z - regZ) > regHalf) continue;
    if (blockedByBuilt(pt.x, pt.z)) continue;
    const gy = groundAt(pt.x, pt.z);
    if (!Number.isFinite(gy) || gy < 0.85) continue;
    const sx = (groundAt(pt.x + 1, pt.z) - groundAt(pt.x - 1, pt.z)) * 0.5;
    const sz = (groundAt(pt.x, pt.z + 1) - groundAt(pt.x, pt.z - 1)) * 0.5;
    const slope = Math.hypot(sx, sz);
    if (!Number.isFinite(slope) || slope > 0.55) continue;

    const rawSeed = Number.isFinite(pt.seed) ? (pt.seed >>> 0) : ((Math.imul(i + 1, 2654435761) ^ Math.imul(Math.round(pt.x * 10), 1597334677)) >>> 0);
    const h0 = vineyardHash2i(rawSeed, i * 17 + 3);
    const h1 = vineyardHash2i(rawSeed ^ 0x5bd1e995, i * 29 + 11);
    const h2 = vineyardHash2i(i * 43 + 7, rawSeed ^ 0x27d4eb2d);
    const type = candidates[Math.min(candidates.length - 1, Math.floor(h0 * candidates.length))];
    const yaw = Number.isFinite(pt.heading) ? pt.heading + (h2 - 0.5) * 0.85 : h2 * Math.PI * 2;
    const scale = Number.isFinite(pt.scale) && pt.scale > 0 ? pt.scale : (0.86 + 0.28 * h1);
    const sink = 0.04 + slope * 0.15;

    instances.push({
      position: [pt.x, gy - sink, pt.z],
      turn: vineyardYawTurn(yaw),
      scale,
      type,
      species: pt.species,
      seed: rawSeed,
      tint: [0.92 + 0.16 * h2, 0.94 + 0.12 * h0, 0.91 + 0.16 * h1],
    });
  }

  // 2. Trellised vineyard rows on OLD_WORLD_LAND.VINES furlongs + domestic VINE_CLOSE garden subplots via croft-layout.js.
  for (let id = 0; id < board.uses.length; id++) {
    if (instances.length >= maxInstances) break;
    const use = board.uses[id];
    const fig = board.figures[id];
    if (!use || use.wild || !fig || fig.length < 6) continue;
    const isVines = use.kind === OLD_WORLD_LAND.VINES;
    const isGardenVineClose = Boolean((vineCloseFilterFn || (subplotAtFn && vineCloseKind !== null)) && use.kind === OLD_WORLD_LAND.GARDEN);
    const isFallbackOlive = !hasOrchardSource && use.kind === OLD_WORLD_LAND.OLIVES;
    if (!isVines && !isGardenVineClose && !isFallbackOlive) continue;

    // Match the exact quantized heading written into meadowGround (js/meadow-crops.js) so 3D rows align
    // to the centimetre with the bare sandy soil bands between grassy vineyard alleys.
    const lie = ((((use.heading || 0) % Math.PI) + Math.PI) % Math.PI) / Math.PI;
    const heading = (Math.min(255, Math.round(lie * 255)) / 255) * Math.PI;
    const alongX = Math.cos(heading), alongZ = Math.sin(heading);
    const acrossX = -alongZ, acrossZ = alongX;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let minV = Infinity, maxV = -Infinity;
    const m = fig.length >> 1;
    const polyUV = new Float64Array(m * 2);
    for (let k = 0; k < m; k++) {
      const px = fig[2 * k], pz = fig[2 * k + 1];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      const u = px * alongX + pz * alongZ;
      const v = px * acrossX + pz * acrossZ;
      polyUV[2 * k] = u;
      polyUV[2 * k + 1] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    const { localSegs, localSquares, localOBBs } = filterLocalExclusions(minX, maxX, minZ, maxZ);

    // Fallback olive grove grid when croft-layout.js is not supplied (replaced seamlessly by croftOrchardGridPoints).
    if (isFallbackOlive) {
      const oliveHeadland = 4.2;
      const oliveHeadlandSq = oliveHeadland * oliveHeadland;
      const spacing = VINEYARD_OLIVE_SPACING_M;
      const kStart = Math.ceil((minV + oliveHeadland) / spacing);
      const kEnd = Math.floor((maxV - oliveHeadland) / spacing);
      const hits = [];
      for (let rowK = kStart; rowK <= kEnd; rowK++) {
        if (instances.length >= maxInstances) break;
        const v = rowK * spacing;
        hits.length = 0;
        for (let k = 0, l = m - 1; k < m; l = k++) {
          const u0 = polyUV[2 * l], v0 = polyUV[2 * l + 1];
          const u1 = polyUV[2 * k], v1 = polyUV[2 * k + 1];
          if ((v0 <= v && v1 > v) || (v1 <= v && v0 > v)) {
            hits.push(u0 + ((v - v0) * (u1 - u0)) / (v1 - v0));
          }
        }
        if (hits.length < 2) continue;
        hits.sort((a, b) => a - b);
        for (let hi = 0; hi + 1 < hits.length; hi += 2) {
          const u0 = hits[hi] + oliveHeadland;
          const u1 = hits[hi + 1] - oliveHeadland;
          if (u1 - u0 < 1.0) continue;
          const colStart = Math.ceil(u0 / spacing);
          const colEnd = Math.floor(u1 / spacing);
          for (let col = colStart; col <= colEnd; col++) {
            if (instances.length >= maxInstances) break;
            const h0 = vineyardHash2i(rowK * 59 + id * 173, col * 31 + 13);
            const h1 = vineyardHash2i(col * 71 + id * 23, rowK * 41 + 19);
            const h2 = vineyardHash2i(rowK * 17 + col * 89, id * 53 + 3);
            const uJit = col * spacing + (h0 - 0.5) * 2.2;
            const vJit = v + (h1 - 0.5) * 2.2;
            const cx = alongX * uJit + acrossX * vJit;
            const cz = alongZ * uJit + acrossZ * vJit;
            if (Math.abs(cx - regX) > regHalf || Math.abs(cz - regZ) > regHalf) continue;
            if (!vineyardInsidePolygon2D(fig, cx, cz)) continue;
            if (vineyardMinEdgeDistSq2D(fig, cx, cz) < oliveHeadlandSq * 0.6) continue;
            if (clearedWoodAt(fig, cx, cz) || blockedByBuilt(cx, cz, localSegs, localSquares, localOBBs)) continue;
            const gy = groundAt(cx, cz);
            if (!Number.isFinite(gy) || gy < 0.85) continue;
            const sx = (groundAt(cx + 1, cz) - groundAt(cx - 1, cz)) * 0.5;
            const sz = (groundAt(cx, cz + 1) - groundAt(cx, cz - 1)) * 0.5;
            const slope = Math.hypot(sx, sz);
            if (!Number.isFinite(slope) || slope > 0.55) continue;
            const sink = 0.04 + slope * 0.15;
            instances.push({
              position: [cx, gy - sink, cz],
              turn: vineyardYawTurn(h2 * Math.PI * 2),
              scale: 0.86 + 0.28 * h1,
              type: h0 > 0.5 ? 6 : 5,
              species: 'olive',
              seed: Math.floor(h0 * 0xffffffff) >>> 0,
              tint: [0.93 + 0.14 * h2, 0.94 + 0.12 * h0, 0.92 + 0.14 * h1],
            });
          }
        }
      }
      continue;
    }

    const kStart = Math.ceil((minV + VINEYARD_HEADLAND_M) / VINEYARD_ROW_SPACING_M);
    const kEnd = Math.floor((maxV - VINEYARD_HEADLAND_M) / VINEYARD_ROW_SPACING_M);
    const hits = [];

    for (let rowK = kStart; rowK <= kEnd; rowK++) {
      if (instances.length >= maxInstances) break;
      const v = rowK * VINEYARD_ROW_SPACING_M;
      hits.length = 0;
      for (let k = 0, l = m - 1; k < m; l = k++) {
        const u0 = polyUV[2 * l], v0 = polyUV[2 * l + 1];
        const u1 = polyUV[2 * k], v1 = polyUV[2 * k + 1];
        if ((v0 <= v && v1 > v) || (v1 <= v && v0 > v)) {
          hits.push(u0 + ((v - v0) * (u1 - u0)) / (v1 - v0));
        }
      }
      if (hits.length < 2) continue;
      hits.sort((a, b) => a - b);

      for (let hi = 0; hi + 1 < hits.length; hi += 2) {
        const u0 = hits[hi] + VINEYARD_HEADLAND_M;
        const u1 = hits[hi + 1] - VINEYARD_HEADLAND_M;
        const segLen = u1 - u0;
        if (segLen < VINEYARD_BAY_LENGTH_M * 0.72) continue;

        const bayCount = Math.max(1, Math.round(segLen / VINEYARD_BAY_LENGTH_M));
        const bayStep = segLen / bayCount;

        for (let bi = 0; bi < bayCount; bi++) {
          if (instances.length >= maxInstances) break;
          const uMid = u0 + (bi + 0.5) * bayStep;
          const cx = alongX * uMid + acrossX * v;
          const cz = alongZ * uMid + acrossZ * v;
          if (Math.abs(cx - regX) > regHalf || Math.abs(cz - regZ) > regHalf) continue;
          if (!vineyardInsidePolygon2D(fig, cx, cz)) continue;
          if (vineyardMinEdgeDistSq2D(fig, cx, cz) < headlandSq * 0.55) continue;
          if (clearedWoodAt(fig, cx, cz) || blockedByBuilt(cx, cz, localSegs, localSquares, localOBBs)) continue;

          if (isGardenVineClose) {
            if (vineCloseFilterFn) {
              if (!vineCloseFilterFn(id, use.heading || 0, cx, cz, { margin: 1.4, tropical })) continue;
            } else {
              const sub = subplotAtFn(id, use.heading || 0, cx, cz, tropical);
              if (!sub || sub.kind !== vineCloseKind || sub.onPath || (sub.pathDist != null && sub.pathDist < 2.2)) continue;
            }
          }

          const h0 = vineyardHash2i(rowK * 37 + id * 131, bi * 19 + 7);
          const h1 = vineyardHash2i(bi * 53 + id * 17, rowK * 29 + 11);
          const h2 = vineyardHash2i(id * 61 + bi * 13, rowK * 43 + 5);
          const isStart = bi === 0;
          const isEndBay = bi === bayCount - 1 && bayCount > 1;
          emitVineBay(cx, cz, alongX, alongZ, acrossX, acrossZ, bayStep, isStart, isEndBay, h0, h1, h2);
        }
      }
    }
  }

  return instances;
}

// GPU coverage-weighted linear mipmap generator for cultivated botanical texture arrays (matching FOREST_SURFACE_MIPS_WGSL
// in js/forest-scenery.js): converts sRGB albedo to linear premultiplied RGB*alpha and packs signed normals + roughness
// weighted by alpha coverage so subpixel leaf cutouts stay lush with zero dark edge halos across every mip level.
const VINEYARD_SURFACE_MIPS_WGSL = /* wgsl */`
@group(0) @binding(0) var vineMipAlbedo:texture_2d_array<f32>;
@group(0) @binding(1) var vineMipDetail:texture_2d_array<f32>;
@group(0) @binding(2) var vineMipColourOut:texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(3) var vineMipDetailOut:texture_storage_2d_array<rgba16float,write>;
fn vineMipLinear(c:vec3f)->vec3f {
  return select(pow((c+vec3f(0.055))/1.055,vec3f(2.4)),c/12.92,c<=vec3f(0.04045));
}
@compute @workgroup_size(8,8,1) fn vineSurfaceInit(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(vineMipColourOut);
  if(any(id.xy>=size)||id.z>=textureNumLayers(vineMipColourOut)){return;}
  let p=vec2i(id.xy);let layer=i32(id.z);
  let c=textureLoad(vineMipAlbedo,p,layer,0);
  let d=textureLoad(vineMipDetail,p,layer,0);
  let n=normalize(d.xyz*2.0-1.0);
  textureStore(vineMipColourOut,p,layer,vec4f(vineMipLinear(c.rgb)*c.a,c.a));
  textureStore(vineMipDetailOut,p,layer,vec4f((n*c.a*127.0+vec3f(128.0))/255.0,d.a*c.a));
}
@compute @workgroup_size(8,8,1) fn vineSurfaceMips(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(vineMipColourOut);
  if(any(id.xy>=size)||id.z>=textureNumLayers(vineMipColourOut)){return;}
  let edge=vec2i(textureDimensions(vineMipAlbedo))-1;
  let p=vec2i(id.xy)*2;let layer=i32(id.z);
  var col=vec4f(0.0);var det=vec4f(0.0);
  for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let q=min(p+vec2i(x,y),edge);
    col+=textureLoad(vineMipAlbedo,q,layer,0);
    det+=textureLoad(vineMipDetail,q,layer,0);
  }}
  textureStore(vineMipColourOut,vec2i(id.xy),layer,col*0.25);
  textureStore(vineMipDetailOut,vec2i(id.xy),layer,det*0.25);
}
`;

// Decodes and uploads the 4 MaterialCraft cultivated botanical texture-array strips (6 barks + 4 fruits + 4 anatomical
// whole-leaf cutouts) with GPU coverage-weighted linear mipmaps, cached once per GPUDevice.
export function requestVineyardSurfaces({ device, shader, fetchAsset = fetch }) {
  return requestOnce(device, 'vineyard surfaces', async () => {
    const keys = ['bark-albedo.webp', 'bark-detail.webp', 'leaf-albedo.png', 'leaf-detail.png'];
    const bitmaps = [];
    const temporary = [];
    const owned = [];
    let submitted = false;
    try {
      const [pipelines, blobs] = await Promise.all([
        shader(VINEYARD_SURFACE_MIPS_WGSL, 'vineyard botanical surface mipmaps').then((module) => Promise.all([
          device.createComputePipelineAsync({ label: 'vineyard surface init', layout: 'auto', compute: { module, entryPoint: 'vineSurfaceInit' } }),
          device.createComputePipelineAsync({ label: 'vineyard surface mips', layout: 'auto', compute: { module, entryPoint: 'vineSurfaceMips' } }),
        ])),
        Promise.all(keys.map(async (k) => {
          const url = VINEYARD_CONTINUUM_ASSETS[k];
          const res = await fetchAsset(url);
          if (!res.ok) throw Error(`Failed to fetch vineyard surface ${url}: ${res.status}`);
          return res.blob();
        })),
      ]);
      const decoded = await Promise.all(blobs.map(async (blob) => {
        const img = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        bitmaps.push(img);
        return img;
      }));
      const [barkAlbBmp, barkDetBmp, leafAlbBmp, leafDetBmp] = decoded;
      const [initPipe, mipPipe] = pipelines;
      const T = GPUTextureUsage;
      const encoder = device.createCommandEncoder({ label: 'vineyard botanical surface mips' });
      const pass = encoder.beginComputePass();
      const mipView = (tex, level) => tex.createView({ dimension: '2d-array', baseMipLevel: level, mipLevelCount: 1 });

      const buildPair = (label, albBmp, detBmp, expectedLayers) => {
        const size = albBmp.width;
        if (size < 16 || (size & (size - 1)) !== 0 || albBmp.height !== size * expectedLayers
            || detBmp.width !== size || detBmp.height !== albBmp.height) {
          throw Error(`Invalid vineyard surface strip ${label}: ${albBmp.width}x${albBmp.height} (expected ${expectedLayers} square layers)`);
        }
        const levels = 1 + Math.floor(Math.log2(size));
        const rawAlb = device.createTexture({ label: `${label} raw albedo`, size: [size, size, expectedLayers], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
        const rawDet = device.createTexture({ label: `${label} raw detail`, size: [size, size, expectedLayers], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
        temporary.push(rawAlb, rawDet);
        for (let layer = 0; layer < expectedLayers; layer++) {
          device.queue.copyExternalImageToTexture({ source: albBmp, origin: [0, layer * size] }, { texture: rawAlb, origin: [0, 0, layer] }, [size, size]);
          device.queue.copyExternalImageToTexture({ source: detBmp, origin: [0, layer * size] }, { texture: rawDet, origin: [0, 0, layer] }, [size, size]);
        }
        const outAlb = device.createTexture({ label: `${label} albedo`, size: [size, size, expectedLayers], format: 'rgba16float', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
        const outDet = device.createTexture({ label: `${label} detail`, size: [size, size, expectedLayers], format: 'rgba16float', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
        owned.push(outAlb, outDet);
        for (let level = 0; level < levels; level++) {
          const pipe = level ? mipPipe : initPipe;
          pass.setPipeline(pipe);
          pass.setBindGroup(0, device.createBindGroup({
            layout: pipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: level ? mipView(outAlb, level - 1) : mipView(rawAlb, 0) },
              { binding: 1, resource: level ? mipView(outDet, level - 1) : mipView(rawDet, 0) },
              { binding: 2, resource: mipView(outAlb, level) },
              { binding: 3, resource: mipView(outDet, level) },
            ],
          }));
          const w = Math.max(1, size >> level);
          pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(w / 8), expectedLayers);
        }
        return {
          albedoView: outAlb.createView({ dimension: '2d-array' }),
          detailView: outDet.createView({ dimension: '2d-array' }),
        };
      };

      const bark = buildPair('vineyard bark/fruit', barkAlbBmp, barkDetBmp, VINEYARD_BARK_LAYERS);
      const leaf = buildPair('vineyard leaf cutouts', leafAlbBmp, leafDetBmp, VINEYARD_LEAF_LAYERS);
      pass.end();
      device.queue.submit([encoder.finish()]);
      submitted = true;
      const cleanup = () => { for (const t of temporary) t.destroy(); };
      device.queue.onSubmittedWorkDone().then(cleanup, cleanup);

      const repeatSampler = device.createSampler({
        label: 'vineyard bark repeat sampler',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 4,
      });
      const clampSampler = device.createSampler({
        label: 'vineyard leaf cutout sampler',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 4,
      });

      return {
        barkAlbedoView: bark.albedoView,
        barkDetailView: bark.detailView,
        leafAlbedoView: leaf.albedoView,
        leafDetailView: leaf.detailView,
        repeatSampler,
        clampSampler,
        viewEntries(seasonBuffer) {
          return [
            { binding: 0, resource: { buffer: seasonBuffer } },
            { binding: 1, resource: bark.albedoView },
            { binding: 2, resource: bark.detailView },
            { binding: 3, resource: leaf.albedoView },
            { binding: 4, resource: leaf.detailView },
            { binding: 5, resource: repeatSampler },
            { binding: 6, resource: clampSampler },
          ];
        },
        shadowEntries(seasonBuffer) {
          return [
            { binding: 0, resource: { buffer: seasonBuffer } },
            { binding: 1, resource: leaf.albedoView },
            { binding: 2, resource: clampSampler },
          ];
        },
        cardBakeEntries() {
          return [
            { binding: 0, resource: bark.albedoView },
            { binding: 1, resource: bark.detailView },
            { binding: 2, resource: leaf.albedoView },
            { binding: 3, resource: leaf.detailView },
            { binding: 4, resource: repeatSampler },
            { binding: 5, resource: clampSampler },
          ];
        },
        destroy() { for (const t of owned) t.destroy(); },
      };
    } catch (error) {
      for (const t of owned) t.destroy();
      if (!submitted) for (const t of temporary) t.destroy();
      throw error;
    } finally {
      for (const img of bitmaps) img.close();
    }
  });
}

// Compiled GPU wind compute pipelines (cached once per device) for vineyardWindHead, vineyardWindLanes, vineyardPoseSync.
export function requestVineyardWindPrograms({ device, shader }) {
  return requestOnce(device, 'vineyard wind compute', async () => {
    const module = await shader(vineyardWindComputeWGSL(), 'vineyard wind');
    const C = GPUShaderStage.COMPUTE;
    const layout = device.createBindGroupLayout({
      label: 'vineyard wind',
      entries: [
        { binding: 0, visibility: C, buffer: { type: 'uniform' } },
        { binding: 1, visibility: C, buffer: { type: 'uniform' } },
        { binding: 2, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: C, buffer: { type: 'storage' } },
        { binding: 4, visibility: C, buffer: { type: 'storage' } },
        { binding: 5, visibility: C, buffer: { type: 'storage' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ label: 'vineyard wind', bindGroupLayouts: [layout] });
    const [head, lanes, sync] = await Promise.all([
      device.createComputePipelineAsync({ label: 'vineyard wind head', layout: pipelineLayout, compute: { module, entryPoint: 'vineyardWindHead' } }),
      device.createComputePipelineAsync({ label: 'vineyard wind lanes', layout: pipelineLayout, compute: { module, entryPoint: 'vineyardWindLanes' } }),
      device.createComputePipelineAsync({ label: 'vineyard pose sync', layout: pipelineLayout, compute: { module, entryPoint: 'vineyardPoseSync' } }),
    ]);
    return { layout, head, lanes, sync };
  });
}

// GPU Continuum WIND scene for cultivated botanicals (vineyards, apple orchards, olive groves, courtyard figs):
// real damped-spring skeletons stepped on the GPU, leaf flutter + per-leaf seasonal phenology via CONTINUUM_KIND.WIND,
// shadow-cast into landShadows with seasonal fruit hiding, and 1-triangle relightable octahedral G-buffer cards.
export function createVineyardContinuum({
  device,
  atlas,
  programs,
  view,
  windPrograms,
  surfaces,
  frame,
  shadowUniform,
  resources,
  capacity = VINEYARD_MAX_INSTANCES,
  samples = 4,
}) {
  const typeCount = atlas.types.length;
  const skeletons = vineyardWindSkeletons(typeCount);
  const poseHead = skeletons * CONTINUUM_WIND_SKELETON;
  const poseRoom = poseHead + Math.max(1, capacity) * CONTINUUM_WIND_POSE;

  const heaviest = {
    clusters: Math.max(...atlas.types.map((t) => t.clusters)),
    farChunks: Math.max(...atlas.types.map((t) => t.farChunks)),
  };
  const { room } = continuumRoom([heaviest], [Math.max(1, capacity)]);
  const scene = createContinuumScene({
    device,
    atlas,
    programs,
    capacity: Math.max(1, capacity),
    room,
    view,
    poseRoom,
    frame,
    shadowUniform,
    samples,
    label: 'vineyard',
    profile: 'vineyard',
  });

  // Initialize lane skeletons to identity quaternions so pose reads are valid even before the first wind tick.
  const initSkels = new Float32Array(poseHead * 4);
  for (let s = 0; s < skeletons; s++) {
    const base = s * CONTINUUM_WIND_SKELETON * 4;
    for (let b = 0; b < CONTINUUM_WIND_BONES; b++) {
      initSkels[base + (1 + b * 2) * 4 + 3] = 1.0;
    }
  }
  scene.writePoses(0, initSkels);

  // Upload baked 32-bone damped-spring rest skeletons from manifest.json.
  const restData = new Float32Array(typeCount * CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS);
  const manifestTypes = atlas.manifest?.types ?? [];
  for (let id = 0; id < typeCount; id++) {
    const bones = manifestTypes[id]?.wind?.bones;
    if (bones?.length === CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS) {
      restData.set(bones, id * CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS);
    } else {
      // Safe fallback rigid root bone if called with a synthetic test atlas without manifest bones.
      restData[id * CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS + 3] = 1 << 8;
    }
  }
  const B = GPUBufferUsage;
  const windRestBuf = device.createBuffer({
    label: 'vineyard wind rest',
    size: Math.max(64, restData.byteLength),
    usage: B.STORAGE | B.COPY_DST,
  });
  device.queue.writeBuffer(windRestBuf, 0, restData);

  const windStateBuf = device.createBuffer({
    label: 'vineyard wind state',
    size: Math.max(64, vineyardWindStateBytes(typeCount)),
    usage: B.STORAGE | B.COPY_DST,
  });

  const windUniformBuf = new ArrayBuffer(VINEYARD_WIND_UNIFORM_BYTES);
  const windUniformU32 = new Uint32Array(windUniformBuf);
  const windUniformF32 = new Float32Array(windUniformBuf);
  const windUniform = device.createBuffer({
    label: 'vineyard wind uniform',
    size: VINEYARD_WIND_UNIFORM_BYTES,
    usage: B.UNIFORM | B.COPY_DST,
  });

  let yearPhase = 0.5;
  let climateKey = null;
  let seasonTable = vineyardSeasonTable(null, 39);
  let windUniformDirty = true;

  const windGroup = windPrograms
    ? device.createBindGroup({
      label: 'vineyard wind group',
      layout: windPrograms.layout,
      entries: [
        { binding: 0, resource: { buffer: frame } },
        { binding: 1, resource: { buffer: windUniform } },
        { binding: 2, resource: { buffer: windRestBuf } },
        { binding: 3, resource: { buffer: windStateBuf } },
        { binding: 4, resource: { buffer: scene.poses } },
        { binding: 5, resource: { buffer: scene.records } },
      ],
    })
    : null;

  const seasonData = vineyardSeasonParams(null, 39);
  const seasonBuffer = device.createBuffer({
    label: 'vineyard season',
    size: 64,
    usage: B.UNIFORM | B.COPY_DST,
  });
  device.queue.writeBuffer(seasonBuffer, 0, seasonData);

  const shadowOwn = surfaces
    ? surfaces.shadowEntries(seasonBuffer)
    : [{ binding: 0, resource: { buffer: seasonBuffer } }];

  const group1 = device.createBindGroup({
    label: 'vineyard botanical surfaces group',
    layout: view.pipeline.getBindGroupLayout(1),
    entries: surfaces
      ? surfaces.viewEntries(seasonBuffer)
      : [{ binding: 0, resource: { buffer: seasonBuffer } }],
  });
  let group0 = null;
  const rebind = (next) => {
    group0 = device.createBindGroup({
      label: 'vineyard land',
      layout: view.pipeline.getBindGroupLayout(0),
      entries: next
        .filter(([binding]) => VINEYARD_CONTINUUM_BINDINGS.includes(binding))
        .map(([binding, resource]) => ({ binding, resource })),
    });
  };
  rebind(resources);

  let activeCount = 0;
  let destroyed = false;

  const writeWindUniform = () => {
    if (!windUniformDirty) return;
    windUniformU32.set([activeCount, typeCount, poseHead, 0], 0);
    windUniformF32.set([1.0, yearPhase, 0, 0], 4);
    windUniformF32.set(seasonTable, 8);
    device.queue.writeBuffer(windUniform, 0, windUniformBuf);
    windUniformDirty = false;
  };

  const encodeWind = (pass) => {
    if (destroyed || activeCount <= 0 || !windGroup || !windPrograms) return;
    writeWindUniform();
    pass.setBindGroup(0, windGroup);
    pass.setPipeline(windPrograms.head);
    pass.dispatchWorkgroups(1);
    pass.setPipeline(windPrograms.lanes);
    pass.dispatchWorkgroups(Math.ceil((typeCount * VINEYARD_WIND_LANES) / 64));
    pass.setPipeline(windPrograms.sync);
    pass.dispatchWorkgroups(Math.ceil(activeCount / 64));
  };

  return {
    capacity,
    get activeCount() { return activeCount; },
    rebind,
    setCalendar(dateMs, latitude = 39, climate = null) {
      if (destroyed) return;
      const next = vineyardSeasonParams(dateMs, latitude, climate);
      let fruitChanged = false;
      for (let k = 0; k < 16; k++) {
        if (Math.abs(next[k] - seasonData[k]) >= 1e-4) { fruitChanged = true; break; }
      }
      if (fruitChanged) {
        seasonData.set(next);
        device.queue.writeBuffer(seasonBuffer, 0, seasonData);
      }
      const nextKey = climate
        ? `${latitude.toFixed(2)}|${(climate.monthlyTempC ?? [climate.meanAnnualTempC, climate.coldestMonthTempC, climate.warmestMonthTempC]).join(',')}`
        : `lat:${(latitude ?? 39).toFixed(2)}`;
      if (nextKey !== climateKey) {
        climateKey = nextKey;
        seasonTable = vineyardSeasonTable(climate, latitude);
        windUniformDirty = true;
      }
      const nextPhase = Number.isFinite(dateMs) ? forestYearPhase(dateMs) : 0.5;
      if (Math.abs(nextPhase - yearPhase) > 1e-5) {
        yearPhase = nextPhase;
        windUniformDirty = true;
      }
    },
    setInstances(instances) {
      if (destroyed) return;
      const n = Math.min(capacity, Array.isArray(instances) ? instances.length : 0);
      for (let i = 0; i < n; i++) {
        const inst = instances[i];
        scene.place(i, {
          position: inst.position,
          turn: inst.turn,
          scale: inst.scale,
          type: inst.type,
          kind: CONTINUUM_KIND.WIND,
          flags: CONTINUUM_GROUNDED,
          pose: poseHead + i * CONTINUUM_WIND_POSE,
          seed: inst.seed,
          reach: 0,
          spareWords: [packVineyardTint(inst.tint ?? [1, 1, 1]), 0, 0, 0],
        });
      }
      activeCount = n;
      windUniformDirty = true;
      if (n > 0) scene.send(0, n);
      scene.setCount(n);
    },
    setWorldOffset(x = 0, z = 0) { scene.setWorldOffset(Number.isFinite(x) ? x : 0, Number.isFinite(z) ? z : 0); },
    setAim(fall) { scene.setAim(fall); },
    get hasCards() { return scene.hasCards; },
    setCards(cardAtlas, cardRenderer, cardBindings) { scene.setCards(cardAtlas, cardRenderer, cardBindings); },
    encodeWind,
    encode(pass, { skipWind = false } = {}) {
      if (destroyed || activeCount <= 0) return;
      if (!skipWind) encodeWind(pass);
      scene.encode(pass);
    },
    draw(pass) { if (!destroyed && activeCount > 0) scene.draw(pass, group0, group1); },
    drawShadow(pass) { if (!destroyed && activeCount > 0) scene.drawShadow(pass, { own: shadowOwn }); },
    continuumDraws() { return (!destroyed && activeCount > 0) ? scene.continuumDraws() : []; },
    destroy() {
      destroyed = true;
      seasonBuffer.destroy();
      windRestBuf.destroy();
      windStateBuf.destroy();
      windUniform.destroy();
      scene.destroy();
    },
  };
}
