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
import {
  FOREST_FALL_HEIGHT_STEPS,
  FOREST_FALL_BEARINGS,
  FOREST_FALL_REST_MIN_DEG,
  FOREST_WOUND_BEARINGS,
  FOREST_FALL_SECONDS,
  FOREST_LONG_FALLEN,
  TREE_STRIKE_REACH_M,
  forestStrikeKey,
  forestStrikesToSave,
  forestStrikesFromSave,
} from './forest-trunks.js';
import { createTaskYieldBudget } from './task-yield.js';
import { climateDayTempC } from './weather-state.js';
import { vineyardWindComputeWGSL } from './wgsl/vineyard-continuum.js';

export const VINEYARD_CONTINUUM_FORMAT = 'waterworld.vineyard-continuum';
export const VINEYARD_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
export const VINEYARD_ROW_SPACING_M = 2.35;
export const VINEYARD_BAY_LENGTH_M = 3.60;
export const VINEYARD_HEADLAND_M = 2.40;
export const VINEYARD_OLIVE_SPACING_M = 10.2;
export const VINEYARD_MAX_INSTANCES = 96000;
export const VINEYARD_MOBILE_MAX_INSTANCES = 20000;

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

// Texture array dimensions matching scripts/pack-vineyard-textures.py (2D tile grids <= 2048 px on every axis).
export const VINEYARD_BARK_LAYERS = 10; // 0..5 barks (vine, stake, cane, apple, olive, fig), 6..9 fruits (grape, apple, olive, fig)
export const VINEYARD_BARK_GRID = Object.freeze([4, 3]); // 4x3 grid of 512x512 tiles = 2048x1536
export const VINEYARD_LEAF_LAYERS = 4;  // 0..3 anatomical leaf cutouts (vine, apple, olive, fig)
export const VINEYARD_LEAF_GRID = Object.freeze([2, 2]); // 2x2 grid of 256x256 tiles = 512x512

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
// Compact mobile continuum pack (scripts/prepare-mobile-continuum.mjs): same 9 physical prototypes, UV/WIND streams,
// and far-body morphs with sub-centimetre finest levels pruned to fit cleanly inside iOS Safari's Jetsam ceiling.
export const VINEYARD_CONTINUUM_MOBILE_ASSETS = Object.freeze({
  'manifest.json': 'assets/mobile-continuum/vineyard/manifest.json',
  'atlas.bin.gz': 'assets/mobile-continuum/vineyard/atlas.bin.gz',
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

export function loadVineyardContinuum({ fetchAsset = fetch, mobile = false } = {}) {
  const assets = mobile ? VINEYARD_CONTINUUM_MOBILE_ASSETS : VINEYARD_CONTINUUM_ASSETS;
  return loadContinuumAtlas({ assets, validate: validateVineyardContinuumManifest, label: mobile ? 'vineyard mobile' : 'vineyard', fetchAsset });
}

export function requestVineyardContinuumAtlas(device, opts = {}) {
  const fetchAsset = typeof opts === 'function' ? opts : (opts?.fetchAsset ?? fetch);
  const mobile = Boolean(typeof opts === 'object' && opts?.mobile);
  return requestContinuumAtlas(device, mobile ? 'vineyard mobile' : 'vineyard', () => loadVineyardContinuum({ fetchAsset, mobile }));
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
  focus = null,
  bounds = null,
} = {}) {
  if (!board?.figures || !board?.uses || tropical) {
    const empty = [];
    empty.clipped = false;
    return empty;
  }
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

  // 64 m spatial hash buckets for O(1) built-area exclusion tests (waySegs, squares, OBBs) so large cities
  // like 1550 Lisbon never perform O(N_orchards * N_buildings) linear scans during startup or streaming.
  const EX_CELL = 64;
  const exKey = (cx, cz) => `${cx},${cz}`;
  const segGrid = new Map(), sqGrid = new Map(), obbGrid = new Map();
  const insertBox = (grid, minX, maxX, minZ, maxZ, item) => {
    const c0 = Math.floor(minX / EX_CELL), c1 = Math.floor(maxX / EX_CELL);
    const r0 = Math.floor(minZ / EX_CELL), r1 = Math.floor(maxZ / EX_CELL);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const k = exKey(c, r);
      let bucket = grid.get(k);
      if (!bucket) { bucket = []; grid.set(k, bucket); }
      bucket.push(item);
    }
  };
  for (let i = 0; i < waySegs.length; i++) {
    const s = waySegs[i], pad = s[4];
    insertBox(segGrid, Math.min(s[0], s[2]) - pad, Math.max(s[0], s[2]) + pad, Math.min(s[1], s[3]) - pad, Math.max(s[1], s[3]) + pad, s);
  }
  for (let i = 0; i < squares.length; i++) {
    const sq = squares[i], r = sq[2];
    insertBox(sqGrid, sq[0] - r, sq[0] + r, sq[1] - r, sq[1] + r, sq);
  }
  for (let i = 0; i < obbs.length; i++) {
    const b = obbs[i], r = b[6];
    insertBox(obbGrid, b[0] - r, b[0] + r, b[1] - r, b[1] + r, b);
  }

  const blockedByBuilt = (x, z, localSegs = null, localSquares = null, localOBBs = null) => {
    if (hasCityGround) {
      const cg = city.groundAt(x, z);
      if (cg === CITY_GROUND.STREET || cg === CITY_GROUND.SQUARE || cg === CITY_GROUND.HOUSE || cg === CITY_GROUND.CASTLE) return true;
    }
    const useGrid = localSegs === null && localSquares === null && localOBBs === null;
    const cellKey = useGrid ? exKey(Math.floor(x / EX_CELL), Math.floor(z / EX_CELL)) : null;
    const segs = useGrid ? segGrid.get(cellKey) : localSegs;
    if (segs) {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (vineyardDistSqToSegment2D(x, z, s[0], s[1], s[2], s[3]) < s[4] * s[4]) return true;
      }
    }
    const sqs = useGrid ? sqGrid.get(cellKey) : localSquares;
    if (sqs) {
      for (let i = 0; i < sqs.length; i++) {
        const sq = sqs[i];
        const dx = x - sq[0], dz = z - sq[1];
        if (dx * dx + dz * dz < sq[3]) return true;
      }
    }
    const boxes = useGrid ? obbGrid.get(cellKey) : localOBBs;
    if (boxes) {
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        const dx = x - b[0], dz = z - b[1];
        if (Math.abs(dx) > b[6] || Math.abs(dz) > b[6]) continue;
        const lx = dx * b[2] + dz * b[3];
        const lz = -dx * b[3] + dz * b[2];
        if (Math.abs(lx) < b[4] && Math.abs(lz) < b[5]) return true;
      }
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
  let clipped = false;
  const headlandSq = VINEYARD_HEADLAND_M * VINEYARD_HEADLAND_M;
  const regHalf = region?.span ? region.span * 0.495 : Infinity;
  const regX = region?.x ?? 0, regZ = region?.z ?? 0;
  const minBoundX = Number.isFinite(bounds?.minX) ? bounds.minX : (regX - regHalf);
  const maxBoundX = Number.isFinite(bounds?.maxX) ? bounds.maxX : (regX + regHalf);
  const minBoundZ = Number.isFinite(bounds?.minZ) ? bounds.minZ : (regZ - regHalf);
  const maxBoundZ = Number.isFinite(bounds?.maxZ) ? bounds.maxZ : (regZ + regHalf);
  const insideBounds = (x, z) => x >= minBoundX && x <= maxBoundX && z >= minBoundZ && z <= maxBoundZ;
  const focusX = Number.isFinite(focus?.x) ? focus.x : (Number.isFinite(port?.x) ? port.x : regX);
  const focusZ = Number.isFinite(focus?.z) ? focus.z : (Number.isFinite(port?.z) ? port.z : regZ);
  const prioritizeByFocus = maxInstances < VINEYARD_MAX_INSTANCES || Boolean(focus && Number.isFinite(focus.x) && Number.isFinite(focus.z));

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
  //    can never starve domestic orchards out of the instance cap on giant maps like Lisbon. When capped or focused,
  //    sort trees nearest `focus` (camera/port) and reserve at least half the cap for nearby vineyards too.
  const treePointsRaw = Array.isArray(orchardPoints)
    ? orchardPoints
    : typeof orchardGridFn === 'function'
      ? orchardGridFn(board, {
        isBlocked: (x, z) => blockedByBuilt(x, z),
        heightAt: groundAt,
        tropical,
        region: bounds ? null : region,
        maxPoints: Math.max(maxInstances, VINEYARD_MAX_INSTANCES),
      })
      : [];

  let treePoints = treePointsRaw;
  if (prioritizeByFocus && treePointsRaw.length > 1) {
    treePoints = treePointsRaw
      .map((pt, idx) => ({ pt, idx, d2: pt && Number.isFinite(pt.x) && Number.isFinite(pt.z) ? (pt.x - focusX) ** 2 + (pt.z - focusZ) ** 2 : Infinity }))
      .sort((a, b) => a.d2 - b.d2)
      .map((entry) => entry.pt);
  }
  const treeBudget = maxInstances < VINEYARD_MAX_INSTANCES ? Math.max(256, Math.floor(maxInstances * 0.55)) : maxInstances;

  const orchardPointsPreChecked = !Array.isArray(orchardPoints) && typeof orchardGridFn === 'function';
  for (let i = 0; i < treePoints.length; i++) {
    const pt = treePoints[i];
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) continue;
    const candidates = VINEYARD_SPECIES_TYPES[pt.species];
    if (!candidates || !candidates.length || pt.species === 'grapevine' || pt.species === 'vine') continue;
    if (!insideBounds(pt.x, pt.z)) continue;
    if (instances.length >= treeBudget) { clipped = true; break; }
    if (!orchardPointsPreChecked && blockedByBuilt(pt.x, pt.z)) continue;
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
  //    When capped or focused, sort furlongs nearest `focus` (camera/port) so nearby hillsides always populate first.
  const furlongIds = [];
  for (let id = 0; id < board.uses.length; id++) {
    const use = board.uses[id];
    const fig = board.figures[id];
    if (!use || use.wild || !fig || fig.length < 6) continue;
    const isVines = use.kind === OLD_WORLD_LAND.VINES;
    const isGardenVineClose = Boolean((vineCloseFilterFn || (subplotAtFn && vineCloseKind !== null)) && use.kind === OLD_WORLD_LAND.GARDEN);
    const isFallbackOlive = !hasOrchardSource && use.kind === OLD_WORLD_LAND.OLIVES;
    if (!isVines && !isGardenVineClose && !isFallbackOlive) continue;
    if (prioritizeByFocus) {
      let sx = 0, sz = 0;
      const m = fig.length >> 1;
      for (let k = 0; k < m; k++) { sx += fig[2 * k]; sz += fig[2 * k + 1]; }
      const dx = sx / m - focusX, dz = sz / m - focusZ;
      furlongIds.push({ id, d2: dx * dx + dz * dz });
    } else {
      furlongIds.push({ id, d2: 0 });
    }
  }
  if (prioritizeByFocus && furlongIds.length > 1) {
    furlongIds.sort((a, b) => a.d2 - b.d2);
  }
  for (let fi = 0; fi < furlongIds.length; fi++) {
    if (instances.length >= maxInstances) { clipped = true; break; }
    const id = furlongIds[fi].id;
    const use = board.uses[id];
    const fig = board.figures[id];
    const isVines = use.kind === OLD_WORLD_LAND.VINES;
    const isGardenVineClose = Boolean((vineCloseFilterFn || (subplotAtFn && vineCloseKind !== null)) && use.kind === OLD_WORLD_LAND.GARDEN);
    const isFallbackOlive = !hasOrchardSource && use.kind === OLD_WORLD_LAND.OLIVES;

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
            if (!insideBounds(cx, cz)) continue;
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
          if (instances.length >= maxInstances) { clipped = true; break; }
          const uMid = u0 + (bi + 0.5) * bayStep;
          const cx = alongX * uMid + acrossX * v;
          const cz = alongZ * uMid + acrossZ * v;
          if (!insideBounds(cx, cz)) continue;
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

  instances.clipped = clipped;
  return instances;
}

// Populates cultivated botanicals across the active coastal region plus any streamed neighbor sections carrying boards,
// expanding placement bounds across all loaded sections and prioritizing instances nearest `focus` under mobile caps.
export function buildVineyardInstancesFromSections({
  sections = [],
  groundAt = () => 0,
  tropical = false,
  maxInstances = VINEYARD_MAX_INSTANCES,
  focus = null,
  bounds = null,
  croftLayout = null,
} = {}) {
  const valid = (sections ?? []).filter((s) => s?.board?.figures && s?.board?.uses);
  if (!valid.length || tropical) {
    const empty = [];
    empty.clipped = false;
    return empty;
  }
  if (valid.length === 1) {
    const s = valid[0];
    return buildVineyardInstancesFromBoard({
      board: s.board,
      region: s.region ?? null,
      city: s.city ?? null,
      port: s.port ?? null,
      groundAt,
      tropical,
      maxInstances,
      focus,
      bounds,
      croftLayout,
    });
  }
  const fx = Number.isFinite(focus?.x) ? focus.x : (valid[0].port?.x ?? valid[0].region?.x ?? 0);
  const fz = Number.isFinite(focus?.z) ? focus.z : (valid[0].port?.z ?? valid[0].region?.z ?? 0);
  const ordered = [...valid].sort((a, b) => {
    const ax = (a.region?.x ?? a.board.origin?.x ?? 0) - fx;
    const az = (a.region?.z ?? a.board.origin?.z ?? 0) - fz;
    const bx = (b.region?.x ?? b.board.origin?.x ?? 0) - fx;
    const bz = (b.region?.z ?? b.board.origin?.z ?? 0) - fz;
    return (ax * ax + az * az) - (bx * bx + bz * bz);
  });
  const out = [];
  const seen = new Set();
  let clipped = false;
  for (const s of ordered) {
    const rem = maxInstances - out.length;
    if (rem <= 0) { clipped = true; break; }
    const part = buildVineyardInstancesFromBoard({
      board: s.board,
      region: s.region ?? null,
      city: s.city ?? null,
      port: s.port ?? null,
      groundAt,
      tropical,
      maxInstances: rem,
      focus: { x: fx, z: fz },
      bounds: bounds ?? null,
      croftLayout,
    });
    if (part.clipped) clipped = true;
    for (const inst of part) {
      const k = forestStrikeKey(inst.position[0], inst.position[2]);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(inst);
      if (out.length >= maxInstances) { clipped = true; break; }
    }
  }
  out.clipped = clipped;
  return out;
}

// GPU 2D-grid slicer + coverage-weighted linear mipmap generator for cultivated botanical texture arrays
// (matching FOREST_SURFACE_MIPS_WGSL in js/forest-scenery.js): slices <=2048 px 2D tile grids with a single
// zero-origin copyExternalImageToTexture upload (WebKit/iOS-safe), converts sRGB albedo to sqrt-encoded linear
// premultiplied RGB*alpha in rgba8unorm (halving VRAM with zero dark-tone banding) and packs coverage-weighted
// normals + roughness into rgba8unorm, downsampling bark to 128px on mobile to stay well inside iOS Jetsam limits.
const VINEYARD_SURFACE_INIT_WGSL = /* wgsl */`
@group(0) @binding(0) var vineInitAlbedo:texture_2d<f32>;
@group(0) @binding(1) var vineInitDetail:texture_2d<f32>;
@group(0) @binding(2) var vineInitColourOut:texture_storage_2d_array<rgba8unorm,write>;
@group(0) @binding(3) var vineInitDetailOut:texture_storage_2d_array<rgba8unorm,write>;
@group(0) @binding(4) var<uniform> vineInitParams:vec4u;
fn vineMipLinear(c:vec3f)->vec3f {
  return select(pow((c+vec3f(0.055))/1.055,vec3f(2.4)),c/12.92,c<=vec3f(0.04045));
}
@compute @workgroup_size(8,8,1) fn vineSurfaceInit(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(vineInitColourOut);
  if(any(id.xy>=size)||id.z>=vineInitParams.w){return;}
  let cols=max(vineInitParams.x,1u);
  let tile=i32(vineInitParams.y);
  let step=max(i32(vineInitParams.z),1);
  let layer=i32(id.z);
  let origin=vec2i((layer%i32(cols))*tile,(layer/i32(cols))*tile);
  let base=origin+vec2i(id.xy)*step;
  let hi=origin+vec2i(tile-1);
  var colSum=vec4f(0.0);
  var detSum=vec4f(0.0);
  for(var dy=0;dy<step;dy++){
    for(var dx=0;dx<step;dx++){
      let q=min(base+vec2i(dx,dy),hi);
      let c=textureLoad(vineInitAlbedo,q,0);
      let d=textureLoad(vineInitDetail,q,0);
      let n=normalize(d.xyz*2.0-1.0);
      colSum+=vec4f(vineMipLinear(c.rgb)*c.a,c.a);
      detSum+=vec4f((n*c.a*127.0+vec3f(128.0))/255.0,d.a*c.a);
    }
  }
  let inv=1.0/f32(step*step);
  let avg=colSum*inv;
  textureStore(vineInitColourOut,vec2i(id.xy),layer,vec4f(sqrt(clamp(avg.rgb,vec3f(0.0),vec3f(1.0))),clamp(avg.a,0.0,1.0)));
  textureStore(vineInitDetailOut,vec2i(id.xy),layer,detSum*inv);
}
`;

const VINEYARD_SURFACE_MIPS_WGSL = /* wgsl */`
@group(0) @binding(0) var vineMipAlbedo:texture_2d_array<f32>;
@group(0) @binding(1) var vineMipDetail:texture_2d_array<f32>;
@group(0) @binding(2) var vineMipColourOut:texture_storage_2d_array<rgba8unorm,write>;
@group(0) @binding(3) var vineMipDetailOut:texture_storage_2d_array<rgba8unorm,write>;
@compute @workgroup_size(8,8,1) fn vineSurfaceMips(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(vineMipColourOut);
  if(any(id.xy>=size)||id.z>=textureNumLayers(vineMipColourOut)){return;}
  let edge=vec2i(textureDimensions(vineMipAlbedo))-1;
  let p=vec2i(id.xy)*2;let layer=i32(id.z);
  var col=vec4f(0.0);var det=vec4f(0.0);
  for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let q=min(p+vec2i(x,y),edge);
    let c=textureLoad(vineMipAlbedo,q,layer,0);
    col+=vec4f(c.rgb*c.rgb,c.a);
    det+=textureLoad(vineMipDetail,q,layer,0);
  }}
  let avg=col*0.25;
  textureStore(vineMipColourOut,vec2i(id.xy),layer,vec4f(sqrt(clamp(avg.rgb,vec3f(0.0),vec3f(1.0))),clamp(avg.a,0.0,1.0)));
  textureStore(vineMipDetailOut,vec2i(id.xy),layer,det*0.25);
}
`;

// Decodes and uploads the 4 MaterialCraft cultivated botanical 2D tile-grid atlases (6 barks + 4 fruits + 4 anatomical
// whole-leaf cutouts) sequentially one pair at a time with GPU coverage-weighted linear mipmaps, cached once per GPUDevice.
// On mobile (isMobile=true), resizes bark to 128px tiles (1.67 MiB vs 10 MiB) and frees each pair's staging bitmaps
// and textures before decoding the next pair so peak memory stays well below iOS Safari's Jetsam ceiling.
export function requestVineyardSurfaces({ device, shader, isMobile = false, fetchAsset = fetch }) {
  return requestOnce(device, isMobile ? 'vineyard surfaces mobile' : 'vineyard surfaces', async () => {
    const owned = [];
    const decodeBitmap = async (blob, resizeW = 0, resizeH = 0) => {
      const opts = (resizeW > 0 && resizeH > 0)
        ? { premultiplyAlpha: 'none', colorSpaceConversion: 'none', resizeWidth: resizeW, resizeHeight: resizeH }
        : { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
      try {
        return await createImageBitmap(blob, opts);
      } catch {
        try { return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); }
        catch { return await createImageBitmap(blob); }
      }
    };
    const fetchBlob = async (key) => {
      const url = VINEYARD_CONTINUUM_ASSETS[key];
      const res = await fetchAsset(url);
      if (!res.ok) throw Error(`Failed to fetch vineyard surface ${url}: ${res.status}`);
      return res.blob();
    };
    try {
      const [initPipe, mipPipe] = await Promise.all([
        shader(VINEYARD_SURFACE_INIT_WGSL, 'vineyard botanical surface init').then((module) => (
          device.createComputePipelineAsync({ label: 'vineyard surface init', layout: 'auto', compute: { module, entryPoint: 'vineSurfaceInit' } })
        )),
        shader(VINEYARD_SURFACE_MIPS_WGSL, 'vineyard botanical surface mipmaps').then((module) => (
          device.createComputePipelineAsync({ label: 'vineyard surface mips', layout: 'auto', compute: { module, entryPoint: 'vineSurfaceMips' } })
        )),
      ]);
      const T = GPUTextureUsage;
      const B = GPUBufferUsage;
      const mipView = (tex, level) => tex.createView({ dimension: '2d-array', baseMipLevel: level, mipLevelCount: 1 });

      const buildPair = async (label, albKey, detKey, expectedLayers, grid, mobileTileCap = 0) => {
        const [cols, rows] = grid;
        const [albBlob, detBlob] = await Promise.all([fetchBlob(albKey), fetchBlob(detKey)]);
        let albBmp = null, detBmp = null;
        let rawAlb = null, rawDet = null, paramsBuf = null;
        let submitted = false;
        try {
          const rw = (isMobile && mobileTileCap > 0) ? cols * mobileTileCap : 0;
          const rh = (isMobile && mobileTileCap > 0) ? rows * mobileTileCap : 0;
          [albBmp, detBmp] = await Promise.all([decodeBitmap(albBlob, rw, rh), decodeBitmap(detBlob, rw, rh)]);
          const tileSize = Math.floor(albBmp.width / cols);
          if (tileSize < 16 || (tileSize & (tileSize - 1)) !== 0
              || albBmp.width !== cols * tileSize || albBmp.height !== rows * tileSize
              || detBmp.width !== albBmp.width || detBmp.height !== albBmp.height) {
            throw Error(`Invalid vineyard surface grid ${label}: ${albBmp.width}x${albBmp.height} (expected ${cols}x${rows} square tiles)`);
          }
          const targetOut = (isMobile && mobileTileCap > 0) ? Math.min(tileSize, mobileTileCap) : (isMobile && tileSize >= 256 ? tileSize >> 1 : tileSize);
          const step = Math.max(1, Math.floor(tileSize / targetOut));
          const outSize = tileSize / step;
          const levels = 1 + Math.floor(Math.log2(outSize));
          rawAlb = device.createTexture({ label: `${label} raw albedo`, size: [albBmp.width, albBmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
          rawDet = device.createTexture({ label: `${label} raw detail`, size: [detBmp.width, detBmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
          device.queue.copyExternalImageToTexture({ source: albBmp }, { texture: rawAlb }, [albBmp.width, albBmp.height]);
          device.queue.copyExternalImageToTexture({ source: detBmp }, { texture: rawDet }, [detBmp.width, detBmp.height]);
          albBmp.close(); albBmp = null;
          detBmp.close(); detBmp = null;

          paramsBuf = device.createBuffer({ label: `${label} init params`, size: 16, usage: B.UNIFORM | B.COPY_DST });
          device.queue.writeBuffer(paramsBuf, 0, new Uint32Array([cols, tileSize, step, expectedLayers]));

          const outAlb = device.createTexture({ label: `${label} albedo`, size: [outSize, outSize, expectedLayers], format: 'rgba8unorm', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
          const outDet = device.createTexture({ label: `${label} detail`, size: [outSize, outSize, expectedLayers], format: 'rgba8unorm', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
          owned.push(outAlb, outDet);

          const encoder = device.createCommandEncoder({ label: `${label} surface mips` });
          const pass = encoder.beginComputePass();
          pass.setPipeline(initPipe);
          pass.setBindGroup(0, device.createBindGroup({
            layout: initPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: rawAlb.createView() },
              { binding: 1, resource: rawDet.createView() },
              { binding: 2, resource: mipView(outAlb, 0) },
              { binding: 3, resource: mipView(outDet, 0) },
              { binding: 4, resource: { buffer: paramsBuf } },
            ],
          }));
          pass.dispatchWorkgroups(Math.ceil(outSize / 8), Math.ceil(outSize / 8), expectedLayers);

          pass.setPipeline(mipPipe);
          for (let level = 1; level < levels; level++) {
            pass.setBindGroup(0, device.createBindGroup({
              layout: mipPipe.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: mipView(outAlb, level - 1) },
                { binding: 1, resource: mipView(outDet, level - 1) },
                { binding: 2, resource: mipView(outAlb, level) },
                { binding: 3, resource: mipView(outDet, level) },
              ],
            }));
            const w = Math.max(1, outSize >> level);
            pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(w / 8), expectedLayers);
          }
          pass.end();
          device.queue.submit([encoder.finish()]);
          submitted = true;
          const cleanup = () => { rawAlb?.destroy(); rawDet?.destroy(); paramsBuf?.destroy(); rawAlb = rawDet = paramsBuf = null; };
          if (typeof device.queue.onSubmittedWorkDone === 'function') {
            await device.queue.onSubmittedWorkDone();
            cleanup();
          } else {
            cleanup();
          }
          return {
            albedoView: outAlb.createView({ dimension: '2d-array' }),
            detailView: outDet.createView({ dimension: '2d-array' }),
          };
        } finally {
          albBmp?.close();
          detBmp?.close();
          if (!submitted) { rawAlb?.destroy(); rawDet?.destroy(); paramsBuf?.destroy(); }
        }
      };

      // Upload one pair at a time (bark/fruit first, free temp RAM/VRAM, then leaf cutouts) to avoid mobile peak spikes.
      const bark = await buildPair('vineyard bark/fruit', 'bark-albedo.webp', 'bark-detail.webp', VINEYARD_BARK_LAYERS, VINEYARD_BARK_GRID, 128);
      const leaf = await buildPair('vineyard leaf cutouts', 'leaf-albedo.png', 'leaf-detail.png', VINEYARD_LEAF_LAYERS, VINEYARD_LEAF_GRID, 0);

      const repeatSampler = device.createSampler({
        label: 'vineyard bark repeat sampler',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 8,
      });
      const clampSampler = device.createSampler({
        label: 'vineyard leaf cutout sampler',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 8,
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
      throw error;
    }
  });
}

// ----------------------------------------------------------------------------- PHYSICAL WOOD BALLISTICS & FELLING
// Every cultivated botanical carries exact wood-only collision capsules derived directly from its rendered prototype
// geometry (split-chestnut trellis stakes, diagonal end-braces, gnarled vine trunks, and 32-bone orchard tree trunks &
// primary scaffold boughs — leaves and shoots thinner than a ball pass shot cleanly through, AGENTS.md rule 1).
const VINE_TRUNK_CELL_M = 16;
const VINE_TRUNK_BOX_LEAF = 4;
const VINE_TRUNK_INST_FLOATS = 11; // x, y, z, scale, qx, qy, qz, qw, reach, minY, maxY
const VINE_TRUNK_STEP_BATCH = 2048;
const VINE_TRUNK_BREAK_J_PER_M2 = 8000000;
const VINE_STRIKE_LIMB_SHARE = 0.25;
const VINE_STRIKE_BLAST_DAMAGE = 1 / 3;
const VINE_STRIKE_CHAR = 0.6;
const VINE_STRIKE_MATCH_M = 0.04;

const VINE_ORCHARD_RADII = Object.freeze({
  apple: Object.freeze({ baseR: 0.16, topR: 0.08, boughR: 0.062, boughLen: 1.35, trunkRadius: 0.145 }),
  olive: Object.freeze({ baseR: 0.22, topR: 0.11, boughR: 0.078, boughLen: 1.45, trunkRadius: 0.195 }),
  fig: Object.freeze({ baseR: 0.18, topR: 0.09, boughR: 0.068, boughLen: 1.30, trunkRadius: 0.155 }),
});

function vineTrunkBoxOf(capsules, order, first, count) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = first; i < first + count; i++) {
    const at = order[i] * 8;
    for (let end = 0; end < 2; end++) {
      const r = capsules[at + end * 4 + 3];
      for (let k = 0; k < 3; k++) {
        const v = capsules[at + end * 4 + k];
        if (v - r < box[k]) box[k] = v - r;
        if (v + r > box[k + 3]) box[k + 3] = v + r;
      }
    }
  }
  return box;
}

function compileVineyardTrunkShape(species, rawCapsules, rawOnTrunk, trunkRadius) {
  const count = rawOnTrunk.length;
  const source = Float32Array.from(rawCapsules);
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[i] = i;
  const nodes = [];
  const build = (first, n) => {
    const box = vineTrunkBoxOf(source, order, first, n);
    const at = nodes.length;
    nodes.push(...box, first, n);
    if (n <= VINE_TRUNK_BOX_LEAF) return;
    const sx = box[3] - box[0], sy = box[4] - box[1], sz = box[5] - box[2];
    const axis = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2;
    const mid = (idx) => source[idx * 8 + axis] + source[idx * 8 + 4 + axis];
    order.set(Array.from(order.subarray(first, first + n)).sort((a, b) => mid(a) - mid(b)), first);
    build(first, n >> 1);
    build(first + (n >> 1), n - (n >> 1));
    nodes[at + 6] = nodes.length / 8;
    nodes[at + 7] = 0;
  };
  if (count) build(0, count);
  const capsules = new Float32Array(count * 8);
  const onTrunk = new Uint8Array(count);
  let reach = 0, top = -Infinity, bottom = Infinity, trunkTop = 0;
  for (let i = 0; i < count; i++) {
    const from = order[i];
    capsules.set(source.subarray(from * 8, from * 8 + 8), i * 8);
    onTrunk[i] = rawOnTrunk[from] ? 1 : 0;
    for (let end = 0; end < 2; end++) {
      const x = source[from * 8 + end * 4];
      const y = source[from * 8 + end * 4 + 1];
      const z = source[from * 8 + end * 4 + 2];
      const r = source[from * 8 + end * 4 + 3];
      reach = Math.max(reach, Math.hypot(x, y, z) + r);
      top = Math.max(top, y + r);
      bottom = Math.min(bottom, y - r);
      if (onTrunk[i]) trunkTop = Math.max(trunkTop, y);
    }
  }
  return {
    species,
    capsules,
    onTrunk,
    nodes: Float32Array.from(nodes),
    count,
    reach: Math.max(reach, 0.5),
    top: Number.isFinite(top) ? top : 1.5,
    bottom: Number.isFinite(bottom) ? bottom : -0.2,
    trunkTop: trunkTop || 1.2,
    trunkRadius,
  };
}

// Builds exact per-prototype wood collision BVHs from the baked manifest (stakes + gnarled vine trunks for bays 0..2;
// exact 32-bone trunk + primary scaffold bough chains for apple/olive/fig orchard trees 3..8).
export function buildVineyardTrunkShapes(manifest = null) {
  const manifestTypes = manifest?.types ?? [];
  const shapes = [];
  for (let id = 0; id < VINEYARD_TYPES.length; id++) {
    const species = VINEYARD_TYPE_SPECIES[id] ?? 'grapevine';
    const caps = [];
    const onTrunk = [];
    const pushCap = (ax, ay, az, ar, bx, by, bz, br, trunk) => {
      caps.push(ax, ay, az, ar, bx, by, bz, br);
      onTrunk.push(trunk ? 1 : 0);
    };
    if (species === 'grapevine') {
      if (id === 2) {
        // vine-end: braced end-post stake at x=+1.78, diagonal raking brace, 3 gnarled vine trunks, and cordon wood.
        pushCap(1.78, -0.20, 0.0, 0.058, 1.78, 1.46, 0.0, 0.052, true);
        pushCap(0.90, -0.10, 0.0, 0.046, 1.76, 1.12, 0.0, 0.042, true);
        for (const vx of [-1.05, 0.0, 1.05]) pushCap(vx, 0.0, 0.0, 0.050, vx, 0.66, 0.0, 0.042, true);
        pushCap(-1.50, 0.58, 0.0, 0.036, 1.50, 0.58, 0.0, 0.036, false);
      } else {
        // vine-a / vine-b: vertical split-chestnut trellis stake at x=-1.76, 3 gnarled vine trunks, and cordon wood.
        pushCap(-1.76, -0.15, 0.0, 0.052, -1.76, 1.36, 0.0, 0.046, true);
        for (const vx of [-1.15, 0.0, 1.15]) pushCap(vx, 0.0, 0.0, 0.052, vx, 0.66, 0.0, 0.044, true);
        pushCap(-1.65, 0.58, 0.0, 0.036, 1.65, 0.58, 0.0, 0.036, false);
      }
      shapes.push(compileVineyardTrunkShape(species, caps, onTrunk, 0.068));
      continue;
    }

    const spec = VINE_ORCHARD_RADII[species] ?? VINE_ORCHARD_RADII.apple;
    const bones = manifestTypes[id]?.wind?.bones;
    if (Array.isArray(bones) && bones.length === CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS) {
      const active = [];
      for (let b = 0; b < CONTINUUM_WIND_BONES; b++) {
        const o = b * VINEYARD_WIND_BONE_FLOATS;
        const flags = Math.round(bones[o + 3]);
        if (!((flags >> 8) & 1)) continue;
        active.push({
          b,
          parent: (flags & 63) - 1,
          grp: (flags >> 6) & 3,
          px: bones[o], py: bones[o + 1], pz: bones[o + 2],
          ax: bones[o + 4], ay: bones[o + 5], az: bones[o + 6],
          along: bones[o + 7],
        });
      }
      const byIdx = new Map(active.map((x) => [x.b, x]));
      const trunkBones = active.filter((x) => x.grp === 0);
      for (let i = 0; i < trunkBones.length; i++) {
        const cur = trunkBones[i];
        const par = cur.parent >= 0 ? byIdx.get(cur.parent) : null;
        if (par) {
          const r0 = spec.baseR + (spec.topR - spec.baseR) * Math.min(1, par.along);
          const r1 = spec.baseR + (spec.topR - spec.baseR) * Math.min(1, cur.along);
          pushCap(par.px, par.py, par.pz, r0, cur.px, cur.py, cur.pz, r1, true);
        }
        if (i === trunkBones.length - 1) {
          const len = 0.72;
          pushCap(cur.px, cur.py, cur.pz, spec.topR, cur.px + cur.ax * len, cur.py + cur.ay * len, cur.pz + cur.az * len, spec.topR * 0.65, true);
        }
      }
      for (const limb of active) {
        if (limb.grp !== 1) continue;
        const len = spec.boughLen;
        pushCap(limb.px, limb.py, limb.pz, spec.boughR, limb.px + limb.ax * len, limb.py + limb.ay * len, limb.pz + limb.az * len, spec.boughR * 0.55, false);
      }
    }
    if (!caps.length) {
      pushCap(0, 0, 0, spec.baseR, 0, 2.8, 0, spec.topR, true);
    }
    shapes.push(compileVineyardTrunkShape(species, caps, onTrunk, spec.trunkRadius));
  }
  return shapes;
}

const vineTrunkHash = (cx, cz, mask) => (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & mask;

function vineSphereEntry(ox, oy, oz, dx, dy, dz, dd, rr) {
  const b = dx * ox + dy * oy + dz * oz;
  const c = ox * ox + oy * oy + oz * oz - rr;
  const h = b * b - dd * c;
  if (h < 0 || dd <= 0) return -1;
  const root = Math.sqrt(h);
  const t = (-b - root) / dd;
  if (t > 1) return -1;
  if (t >= 0) return t;
  return (-b + root) / dd >= 0 ? 0 : -1;
}

function vineCapsuleEntry(ox, oy, oz, dx, dy, dz, dd, ax, ay, az, bx, by, bz, r) {
  const bax = bx - ax, bay = by - ay, baz = bz - az;
  const oax = ox - ax, oay = oy - ay, oaz = oz - az;
  const baba = bax * bax + bay * bay + baz * baz;
  const bard = bax * dx + bay * dy + baz * dz;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const rdoa = dx * oax + dy * oay + dz * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  const rr = r * r;
  const a = baba * dd - bard * bard;
  const b = baba * rdoa - baoa * bard;
  const c = baba * oaoa - baoa * baoa - rr * baba;
  if (a > 1e-12) {
    const h = b * b - a * c;
    if (h < 0) return -1;
    const root = Math.sqrt(h);
    const t = (-b - root) / a;
    if (t > 1) return -1;
    const along = baoa + t * bard;
    if (along > 0 && along < baba) {
      if (t >= 0) return t;
      return (-b + root) / a >= 0 ? 0 : -1;
    }
  }
  const toA = vineSphereEntry(oax, oay, oaz, dx, dy, dz, dd, rr);
  const toB = vineSphereEntry(ox - bx, oy - by, oz - bz, dx, dy, dz, dd, rr);
  if (toA < 0) return toB;
  if (toB < 0) return toA;
  return Math.min(toA, toB);
}

export function* prepareVineyardTrunkGridSteps(instances, shapes, damageData = null) {
  const count = Array.isArray(instances) ? instances.length : 0;
  const instArr = new Float32Array(count * VINE_TRUNK_INST_FLOATS);
  const instOf = new Uint32Array(count);
  const shapeOf = new Uint8Array(count);
  const cells = new Int32Array(count * 2);
  let n = 0, minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, widest = 0;
  for (let i = 0; i < count; i++) {
    const inst = instances[i];
    const scale = inst?.scale ?? 0;
    const typeId = inst?.type | 0;
    const shape = shapes[typeId];
    if (!(scale > 0) || !shape) continue;
    const x = inst.position[0], y = inst.position[1], z = inst.position[2];
    const turn = inst.turn ?? [0, 0, 0, 1];
    const reach = shape.reach * scale;
    const t = n * VINE_TRUNK_INST_FLOATS;
    instArr[t] = x; instArr[t + 1] = y; instArr[t + 2] = z; instArr[t + 3] = scale;
    instArr[t + 4] = turn[0]; instArr[t + 5] = turn[1]; instArr[t + 6] = turn[2]; instArr[t + 7] = turn[3];
    instArr[t + 8] = reach;
    instArr[t + 9] = y - reach;
    instArr[t + 10] = y + reach;
    instOf[n] = i;
    shapeOf[n] = typeId;
    cells[n * 2] = Math.floor(x / VINE_TRUNK_CELL_M);
    cells[n * 2 + 1] = Math.floor(z / VINE_TRUNK_CELL_M);
    if (instArr[t + 9] < minY) minY = instArr[t + 9];
    if (instArr[t + 10] > maxY) maxY = instArr[t + 10];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (reach > widest) widest = reach;
    n++;
    if ((i & (VINE_TRUNK_STEP_BATCH - 1)) === 0) yield;
  }
  let size = 64;
  while (size < n * 2) size *= 2;
  const mask = size - 1;
  const keyX = new Int32Array(size), keyZ = new Int32Array(size), filled = new Uint8Array(size), counts = new Uint32Array(size);
  const slotOf = (cx, cz) => {
    let h = vineTrunkHash(cx, cz, mask);
    while (filled[h] && (keyX[h] !== cx || keyZ[h] !== cz)) h = (h + 1) & mask;
    return h;
  };
  for (let i = 0; i < n; i++) {
    const h = slotOf(cells[i * 2], cells[i * 2 + 1]);
    filled[h] = 1; keyX[h] = cells[i * 2]; keyZ[h] = cells[i * 2 + 1]; counts[h]++;
    if ((i & (VINE_TRUNK_STEP_BATCH - 1)) === 0) yield;
  }
  const starts = new Uint32Array(size);
  for (let h = 0, total = 0; h < size; h++) { starts[h] = total; total += counts[h]; }
  yield;
  const placed = new Uint32Array(size);
  const sorted = new Float32Array(n * VINE_TRUNK_INST_FLOATS);
  const sortedInst = new Uint32Array(n);
  const sortedShape = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const h = slotOf(cells[i * 2], cells[i * 2 + 1]);
    const to = starts[h] + placed[h]++;
    sorted.set(instArr.subarray(i * VINE_TRUNK_INST_FLOATS, (i + 1) * VINE_TRUNK_INST_FLOATS), to * VINE_TRUNK_INST_FLOATS);
    sortedInst[to] = instOf[i];
    sortedShape[to] = shapeOf[i];
    if ((i & (VINE_TRUNK_STEP_BATCH - 1)) === 0) yield;
  }
  return {
    trees: n,
    shapes,
    damageData,
    tree: sorted,
    instOf: sortedInst,
    shapeOf: sortedShape,
    mask,
    keyX,
    keyZ,
    filled,
    counts,
    starts,
    widest,
    minX,
    maxX,
    minZ,
    maxZ,
    minY,
    maxY,
  };
}

export function buildVineyardTrunkGrid(instances, shapes, damageData = null) {
  const steps = prepareVineyardTrunkGridSteps(instances, shapes, damageData);
  let next;
  do { next = steps.next(); } while (!next.done);
  return next.value;
}

export async function buildVineyardTrunkGridAsync(instances, shapes, damageData = null, { isCancelled = () => false } = {}) {
  const steps = prepareVineyardTrunkGridSteps(instances, shapes, damageData);
  const pause = createTaskYieldBudget();
  for (;;) {
    if (isCancelled()) return null;
    const next = steps.next();
    if (next.done) return next.value;
    const waiting = pause();
    if (waiting) await waiting;
  }
}

// Sweeps a cannonball segment [from -> to] with ball radius against pitched 3D vineyard stakes & orchard trunks
// using exact unit-quaternion inverse rotation into prototype local space (zero allocations on miss).
export function sweepVineyardTrunks(grid, from, to, radius = 0.08) {
  if (!grid?.trees) return null;
  const ax = from[0], ay = from[1], az = from[2], bx = to[0], by = to[1], bz = to[2];
  const lowY = (ay < by ? ay : by) - radius, highY = (ay > by ? ay : by) + radius;
  if (highY < grid.minY || lowY > grid.maxY) return null;
  const lowX = (ax < bx ? ax : bx) - radius, highX = (ax > bx ? ax : bx) + radius;
  const lowZ = (az < bz ? az : bz) - radius, highZ = (az > bz ? az : bz) + radius;
  const widest = grid.widest;
  if (highX + widest < grid.minX || lowX - widest > grid.maxX || highZ + widest < grid.minZ || lowZ - widest > grid.maxZ) return null;
  const { tree, instOf, shapeOf, shapes, mask, keyX, keyZ, filled, counts, starts, damageData } = grid;
  const cx0 = Math.floor((lowX - widest) / VINE_TRUNK_CELL_M), cx1 = Math.floor((highX + widest) / VINE_TRUNK_CELL_M);
  const cz0 = Math.floor((lowZ - widest) / VINE_TRUNK_CELL_M), cz1 = Math.floor((highZ + widest) / VINE_TRUNK_CELL_M);
  const lineX = bx - ax, lineY = by - ay, lineZ = bz - az;
  let best = 1.0000001, bestIdx = -1, bestSection = -1;
  for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
    let h = vineTrunkHash(cx, cz, mask);
    while (filled[h] && (keyX[h] !== cx || keyZ[h] !== cz)) h = (h + 1) & mask;
    if (!filled[h]) continue;
    const start = starts[h], end = start + counts[h];
    for (let i = start; i < end; i++) {
      const t = i * VINE_TRUNK_INST_FLOATS;
      const x = tree[t], y = tree[t + 1], z = tree[t + 2], reach = tree[t + 8] + radius;
      if (x + reach < lowX || x - reach > highX || z + reach < lowZ || z - reach > highZ || tree[t + 10] < lowY || tree[t + 9] > highY) continue;
      const instIndex = instOf[i];
      const stump = damageData && damageData[instIndex * 4] < 0
        ? ((damageData[instIndex * 4 + 1] | 0) & 2047) / FOREST_FALL_HEIGHT_STEPS
        : Infinity;
      if (stump <= 0) continue;
      const scale = tree[t + 3], invScale = 1 / scale;
      // Inverse quaternion (-qx, -qy, -qz, qw) rotates world ray into exact pitched prototype space.
      const iqx = -tree[t + 4], iqy = -tree[t + 5], iqz = -tree[t + 6], iqw = tree[t + 7];
      const fx = ax - x, fy = ay - y, fz = az - z;
      const t0x = 2 * (iqy * fz - iqz * fy), t0y = 2 * (iqz * fx - iqx * fz), t0z = 2 * (iqx * fy - iqy * fx);
      const ox = (fx + iqw * t0x + (iqy * t0z - iqz * t0y)) * invScale;
      const oy = (fy + iqw * t0y + (iqz * t0x - iqx * t0z)) * invScale;
      const oz = (fz + iqw * t0z + (iqx * t0y - iqy * t0x)) * invScale;
      const t1x = 2 * (iqy * lineZ - iqz * lineY), t1y = 2 * (iqz * lineX - iqx * lineZ), t1z = 2 * (iqx * lineY - iqy * lineX);
      const dx = (lineX + iqw * t1x + (iqy * t1z - iqz * t1y)) * invScale;
      const dy = (lineY + iqw * t1y + (iqz * t1x - iqx * t1z)) * invScale;
      const dz = (lineZ + iqw * t1z + (iqx * t1y - iqy * t1x)) * invScale;
      const dd = dx * dx + dy * dy + dz * dz;
      const ballR = radius * invScale;
      const shape = shapes[shapeOf[i]], nodes = shape.nodes, capsules = shape.capsules;
      const ex = ox + dx, ey = oy + dy, ez = oz + dz;
      const boxLowX = (ox < ex ? ox : ex) - ballR, boxHighX = (ox > ex ? ox : ex) + ballR;
      const boxLowY = (oy < ey ? oy : ey) - ballR, boxHighY = (oy > ey ? oy : ey) + ballR;
      const boxLowZ = (oz < ez ? oz : ez) - ballR, boxHighZ = (oz > ez ? oz : ez) + ballR;
      for (let n = 0, total = nodes.length; n < total;) {
        const holds = nodes[n + 7];
        if (nodes[n] > boxHighX || nodes[n + 1] > boxHighY || nodes[n + 2] > boxHighZ
            || nodes[n + 3] < boxLowX || nodes[n + 4] < boxLowY || nodes[n + 5] < boxLowZ || nodes[n + 1] > stump) {
          n = holds > 0 ? n + 8 : nodes[n + 6] * 8;
          continue;
        }
        if (holds > 0) {
          const first = nodes[n + 6], last = first + holds;
          for (let k = first; k < last; k++) {
            const at = k * 8;
            let cax = capsules[at], cay = capsules[at + 1], caz = capsules[at + 2], ra = capsules[at + 3];
            let cbx = capsules[at + 4], cby = capsules[at + 5], cbz = capsules[at + 6], rb = capsules[at + 7];
            if (cay > stump && cby > stump) continue;
            if (stump < Infinity) {
              if (cby > stump && cby > cay) {
                const f = (stump - cay) / (cby - cay);
                cbx = cax + (cbx - cax) * f; cby = stump; cbz = caz + (cbz - caz) * f;
                rb = ra + (rb - ra) * f;
              } else if (cay > stump && cay > cby) {
                const f = (stump - cby) / (cay - cby);
                cax = cbx + (cax - cbx) * f; cay = stump; caz = cbz + (caz - cbz) * f;
                ra = rb + (ra - rb) * f;
              }
            }
            const entry = vineCapsuleEntry(
              ox, oy, oz, dx, dy, dz, dd,
              cax, cay, caz,
              cbx, cby, cbz,
              (ra > rb ? ra : rb) + ballR,
            );
            if (entry >= 0 && entry < best) { best = entry; bestIdx = i; bestSection = k; }
          }
        }
        n += 8;
      }
    }
  }
  if (bestIdx < 0) return null;
  const t = bestIdx * VINE_TRUNK_INST_FLOATS;
  const x = tree[t], y = tree[t + 1], z = tree[t + 2], scale = tree[t + 3], invScale = 1 / scale;
  const qx = tree[t + 4], qy = tree[t + 5], qz = tree[t + 6], qw = tree[t + 7];
  const hx = ax + lineX * best, hy = ay + lineY * best, hz = az + lineZ * best;
  const fx = hx - x, fy = hy - y, fz = hz - z;
  const iqx = -qx, iqy = -qy, iqz = -qz;
  const t0x = 2 * (iqy * fz - iqz * fy), t0y = 2 * (iqz * fx - iqx * fz), t0z = 2 * (iqx * fy - iqy * fx);
  const px = (fx + qw * t0x + (iqy * t0z - iqz * t0y)) * invScale;
  const py = (fy + qw * t0y + (iqz * t0x - iqx * t0z)) * invScale;
  const pz = (fz + qw * t0z + (iqx * t0y - iqy * t0x)) * invScale;
  const shape = shapes[shapeOf[bestIdx]], cap = shape.capsules, at = bestSection * 8;
  const cax = cap[at], cay = cap[at + 1], caz = cap[at + 2];
  const bax = cap[at + 4] - cax, bay = cap[at + 5] - cay, baz = cap[at + 6] - caz;
  const len2 = bax * bax + bay * bay + baz * baz || 1;
  const along = Math.max(0, Math.min(1, ((px - cax) * bax + (py - cay) * bay + (pz - caz) * baz) / len2));
  const lnx = px - cax - bax * along, lny = py - cay - bay * along, lnz = pz - caz - baz * along;
  const ln = Math.hypot(lnx, lny, lnz) || 1;
  const ux = lnx / ln, uy = lny / ln, uz = lnz / ln;
  const wtx = 2 * (qy * uz - qz * uy), wty = 2 * (qz * ux - qx * uz), wtz = 2 * (qx * uy - qy * ux);
  const wnx = ux + qw * wtx + (qy * wtz - qz * wty);
  const wny = uy + qw * wty + (qz * wtx - qx * wtz);
  const wnz = uz + qw * wtz + (qx * wty - qy * wtx);
  const instIndex = instOf[bestIdx];
  return {
    fraction: best,
    kind: 'scenery',
    sceneryType: shape.species === 'grapevine' ? 'vineyard' : 'orchard',
    treeIndex: instIndex,
    sceneryPos: [x, y, z],
    normal: [wnx, wny, wnz],
    vineyardTree: {
      grid,
      instIndex,
      x,
      z,
      species: shape.species,
      onTrunk: shape.onTrunk[bestSection] === 1,
      height: Math.max(0.12, cay + bay * along),
    },
  };
}

const encodeVineyardFall = (height, bearing, restDegrees) => {
  const turn = ((bearing / (Math.PI * 2)) % 1 + 1) % 1;
  return (Math.max(0, Math.min(2047, Math.round(height * FOREST_FALL_HEIGHT_STEPS))))
    | ((Math.round(turn * FOREST_FALL_BEARINGS) % FOREST_FALL_BEARINGS) << 11)
    | (Math.max(0, Math.min(63, Math.round(restDegrees - FOREST_FALL_REST_MIN_DEG))) << 18);
};
const encodeVineyardWound = (height, bearing, severity) => {
  const turn = ((bearing / (Math.PI * 2)) % 1 + 1) % 1;
  return Math.max(1, Math.min(2047, Math.round(height * FOREST_FALL_HEIGHT_STEPS)))
    | ((Math.round(turn * FOREST_WOUND_BEARINGS) % FOREST_WOUND_BEARINGS) << 11)
    | (Math.max(0, Math.min(127, Math.round(severity * 127))) << 17);
};

const vineyardHingeCap = (species) => (
  species === 'grapevine' ? 0 : species === 'fig' ? 0.60 : species === 'olive' ? 1.15 : 1.15
);

function vineyardRestingDegrees(inst, record, shape, groundAt) {
  if (!groundAt || !shape) return 90;
  const scale = inst.scale || 1;
  let probeX = Math.cos(record.bearing);
  let probeZ = Math.sin(record.bearing);
  if (shape.species === 'grapevine') {
    // Match GPU sideways tip-over (local ±Z across the 3.6 m trellis row) into the adjacent alley.
    const turn = inst.turn ?? [0, 0, 0, 1];
    const qx = turn[0], qy = turn[1], qz = turn[2], qw = turn[3];
    // World-space local +Z axis = quat * (0, 0, 1).
    const zx = 2 * (qx * qz + qw * qy);
    const zz = 1 - 2 * (qx * qx + qy * qy);
    const zLen = Math.hypot(zx, zz) || 1;
    const nx = zx / zLen, nz = zz / zLen;
    const sign = (probeX * nx + probeZ * nz) < 0 ? -1 : 1;
    probeX = nx * sign;
    probeZ = nz * sign;
  }
  const hinge = inst.position[1] + record.height * scale;
  const reach = Math.max(0.55, (shape.top - record.height) * scale);
  const ground = groundAt(inst.position[0] + probeX * reach, inst.position[2] + probeZ * reach);
  if (!Number.isFinite(ground)) return 90;
  const raw = 90 + Math.atan2(hinge - ground, reach) * 180 / Math.PI;
  return shape.species === 'grapevine'
    ? Math.max(78, Math.min(108, raw))
    : Math.max(60, Math.min(120, raw));
}

function writeVineyardDamageSlot(damageData, index, inst, shape, record, { falling = false, now = 0 } = {}) {
  const o = index * 4;
  const charGain = Math.pow(VINE_STRIKE_CHAR, record.chars || 0);
  const reachM = (shape?.reach ?? 2.5) * (inst?.scale ?? 1) * 1.25;
  if (record.damage >= 1) {
    damageData[o] = falling ? -Math.max(now, 1e-3) : FOREST_LONG_FALLEN;
    damageData[o + 1] = encodeVineyardFall(record.height, record.bearing, record.rest ?? 90);
    damageData[o + 2] = charGain;
    damageData[o + 3] = reachM;
  } else if (record.wounded) {
    damageData[o] = encodeVineyardWound(record.height, record.bearing, Math.min(1, record.damage + 0.25));
    damageData[o + 1] = 0;
    damageData[o + 2] = charGain;
    damageData[o + 3] = 0;
  } else {
    damageData[o] = 0;
    damageData[o + 1] = 0;
    damageData[o + 2] = charGain;
    damageData[o + 3] = 0;
  }
}

function ensureVineyardStrikeRecord(strikes, x, z) {
  const key = forestStrikeKey(x, z);
  let record = strikes.get(key);
  if (!record) {
    record = { x, z, hits: 0, damage: 0, height: 0.45, bearing: 0, wounded: false, rest: 90, chars: 0 };
    strikes.set(key, record);
  }
  return record;
}

// Applies a direct cannonball strike to one vineyard bay or orchard tree (matches js/forest-trunks.js physics).
export function strikeVineyardInstance(instances, damageData, index, shape, { energy, bearing, height, onTrunk = true, hot = false, now = 0, groundAt = null }, strikes) {
  const inst = instances[index];
  if (!inst || damageData[index * 4] < 0) return null;
  const x = inst.position[0], z = inst.position[2], scale = inst.scale || 1;
  const record = ensureVineyardStrikeRecord(strikes, x, z);
  const radius = Math.min(0.42, (shape?.trunkRadius || 0.12) * scale);
  const resisted = VINE_TRUNK_BREAK_J_PER_M2 * Math.PI * radius * radius;
  record.hits++;
  record.damage = Math.min(1, record.damage + (energy / resisted) * (onTrunk ? 1 : VINE_STRIKE_LIMB_SHARE));
  if (onTrunk || !record.wounded) {
    record.height = onTrunk ? Math.max(0.12, height) : Math.max(0.25, Math.min(height, (shape?.trunkTop ?? 1.2) * 0.5));
    record.bearing = bearing;
    record.wounded = true;
  }
  if (hot) record.chars++;
  const felled = record.damage >= 1;
  if (felled) {
    const cap = vineyardHingeCap(shape?.species);
    record.height = cap <= 0 ? 0 : Math.min(record.height, cap);
    record.rest = vineyardRestingDegrees(inst, record, shape, groundAt);
  }
  writeVineyardDamageSlot(damageData, index, inst, shape, record, { falling: felled, now });
  return { record, felled };
}

// Applies blast damage to the nearest standing vineyard bay or orchard tree within TREE_STRIKE_REACH_M.
export function blastVineyardInstance(instances, damageData, index, shape, x, z, strikes, { now = 0, groundAt = null } = {}) {
  const inst = instances[index];
  if (!inst || damageData[index * 4] < 0) return null;
  const record = ensureVineyardStrikeRecord(strikes, inst.position[0], inst.position[2]);
  record.hits++;
  record.chars++;
  // Slender vine stakes snap on a close blast faster than stout orchard trunks.
  const blastStep = shape?.species === 'grapevine' ? 0.55 : VINE_STRIKE_BLAST_DAMAGE;
  record.damage = Math.min(1, record.damage + blastStep + 1e-9);
  const felled = record.damage >= 1;
  if (felled) {
    const cap = vineyardHingeCap(shape?.species);
    if (!record.wounded) {
      record.height = cap <= 0 ? 0 : Math.min(0.65, cap);
      record.bearing = Math.atan2(inst.position[2] - z, inst.position[0] - x);
    } else {
      record.height = cap <= 0 ? 0 : Math.min(record.height, cap);
    }
    record.rest = vineyardRestingDegrees(inst, record, shape, groundAt);
  }
  writeVineyardDamageSlot(damageData, index, inst, shape, record, { falling: felled, now });
  return { record, felled };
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
        { binding: 6, visibility: C, buffer: { type: 'read-only-storage' } },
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
// exact wood-only cannonball collision + GPU wounding/felling (AGENTS.md rules 1-3), shadow-cast into landShadows with
// seasonal fruit hiding, and 1-triangle relightable octahedral G-buffer cards.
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
  clouds = null,
  capacity = VINEYARD_MAX_INSTANCES,
  samples = 4,
  savedStrikes = null,
  strikeOrigin = { x: 0, z: 0 },
  onStrikesChanged = null,
}) {
  const typeCount = atlas.types.length;
  const skeletons = vineyardWindSkeletons(typeCount);
  const poseHead = skeletons * CONTINUUM_WIND_SKELETON;
  const poseRoom = poseHead + Math.max(1, capacity) * CONTINUUM_WIND_POSE;
  const trunkShapes = buildVineyardTrunkShapes(atlas.manifest);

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

  const damageData = new Float32Array(Math.max(1, capacity) * 4);
  const damageBuf = device.createBuffer({
    label: 'vineyard damage state',
    size: Math.max(64, damageData.byteLength),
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
        { binding: 6, resource: { buffer: damageBuf } },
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

  let fallbackCloudBuf = null;
  let fallbackCloudTex = null;
  const cloudEntries = clouds
    ? [
      { binding: 7, resource: { buffer: clouds.uniform } },
      { binding: 8, resource: clouds.shadowMap.createView() },
      { binding: 9, resource: clouds.shadowSampler },
    ]
    : (() => {
      fallbackCloudBuf = device.createBuffer({ label: 'vineyard cloud fallback', size: 128, usage: B.UNIFORM });
      fallbackCloudTex = device.createTexture({ label: 'vineyard cloud shadow fallback', size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      device.queue.writeTexture({ texture: fallbackCloudTex }, new Uint8Array([255, 0, 0, 255]), { bytesPerRow: 4 }, [1, 1]);
      return [
        { binding: 7, resource: { buffer: fallbackCloudBuf } },
        { binding: 8, resource: fallbackCloudTex.createView() },
        { binding: 9, resource: device.createSampler({ minFilter: 'linear', magFilter: 'linear' }) },
      ];
    })();

  const group1 = device.createBindGroup({
    label: 'vineyard botanical surfaces group',
    layout: view.pipeline.getBindGroupLayout(1),
    entries: [
      ...(surfaces ? surfaces.viewEntries(seasonBuffer) : [{ binding: 0, resource: { buffer: seasonBuffer } }]),
      ...cloudEntries,
    ],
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
  let activeInstances = [];
  let trunkGrid = null;
  let gridEpoch = 0;
  let destroyed = false;
  const strikes = forestStrikesFromSave(savedStrikes, strikeOrigin);
  const falling = [];

  const saveStrikes = () => { onStrikesChanged?.(forestStrikesToSave(strikes, strikeOrigin)); };

  const placeInstance = (i, inst, charGain = 1.0) => {
    const baseTint = inst.tint ?? [1, 1, 1];
    const tint = charGain < 0.999 ? [baseTint[0] * charGain, baseTint[1] * charGain, baseTint[2] * charGain] : baseTint;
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
      spareWords: [packVineyardTint(tint), 0, 0, 0],
    });
  };

  const writeDamageIndex = (i) => {
    device.queue.writeBuffer(damageBuf, i * 16, damageData.subarray(i * 4, i * 4 + 4));
  };

  const reapplyStrikesToActive = (n) => {
    if (!strikes.size || n <= 0) return;
    const cellKey = (x, z) => Math.floor(x) * 1e6 + Math.floor(z);
    const cells = new Map();
    for (const record of strikes.values()) {
      for (const dx of [-VINE_STRIKE_MATCH_M, VINE_STRIKE_MATCH_M]) {
        for (const dz of [-VINE_STRIKE_MATCH_M, VINE_STRIKE_MATCH_M]) {
          const k = cellKey(record.x + dx, record.z + dz);
          let list = cells.get(k);
          if (!list) cells.set(k, list = []);
          if (!list.includes(record)) list.push(record);
        }
      }
    }
    for (let i = 0; i < n; i++) {
      const inst = activeInstances[i];
      const x = inst.position[0], z = inst.position[2];
      const list = cells.get(cellKey(x, z));
      if (!list) continue;
      const record = list.find((r) => Math.abs(r.x - x) <= VINE_STRIKE_MATCH_M && Math.abs(r.z - z) <= VINE_STRIKE_MATCH_M);
      if (!record) continue;
      strikes.delete(forestStrikeKey(record.x, record.z));
      record.x = x;
      record.z = z;
      strikes.set(forestStrikeKey(x, z), record);
      const shape = trunkShapes[inst.type | 0];
      writeVineyardDamageSlot(damageData, i, inst, shape, record);
      if (record.chars > 0) placeInstance(i, inst, Math.pow(VINE_STRIKE_CHAR, record.chars));
    }
  };

  const resolveLiveIndex = (hit) => {
    if (hit && Number.isInteger(hit.instIndex) && hit.instIndex >= 0 && hit.instIndex < activeCount) {
      const cand = activeInstances[hit.instIndex];
      if (cand && Math.abs(cand.position[0] - hit.x) <= VINE_STRIKE_MATCH_M && Math.abs(cand.position[2] - hit.z) <= VINE_STRIKE_MATCH_M) {
        return hit.instIndex;
      }
    }
    for (let i = 0; i < activeCount; i++) {
      const p = activeInstances[i].position;
      if (Math.abs(p[0] - hit.x) <= VINE_STRIKE_MATCH_M && Math.abs(p[2] - hit.z) <= VINE_STRIKE_MATCH_M) return i;
    }
    return -1;
  };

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
    get trunks() { return trunkGrid; },
    get trunkShapes() { return trunkShapes; },
    get strikeCount() { return strikes.size; },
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
      activeInstances = n > 0 ? instances.slice(0, n) : [];
      damageData.fill(0, 0, Math.max(n, activeCount) * 4);
      for (let i = 0; i < n; i++) {
        placeInstance(i, activeInstances[i], 1.0);
      }
      reapplyStrikesToActive(n);
      activeCount = n;
      windUniformDirty = true;
      if (n > 0) {
        scene.send(0, n);
        device.queue.writeBuffer(damageBuf, 0, damageData.subarray(0, n * 4));
      }
      scene.setCount(n);
      const epoch = ++gridEpoch;
      if (n === 0) {
        trunkGrid = null;
      } else {
        buildVineyardTrunkGridAsync(activeInstances, trunkShapes, damageData, { isCancelled: () => destroyed || epoch !== gridEpoch })
          .then((built) => { if (!destroyed && epoch === gridEpoch) trunkGrid = built; })
          .catch(() => {});
      }
    },
    // Direct cannonball impact on a stake or orchard trunk/bough.
    strikeTree(hit, impact, now = 0, groundAt = null) {
      if (destroyed || !hit) return null;
      const idx = resolveLiveIndex(hit);
      if (idx < 0) return null;
      const inst = activeInstances[idx];
      const shape = trunkShapes[inst.type | 0];
      const result = strikeVineyardInstance(
        activeInstances, damageData, idx, shape,
        { ...impact, height: hit.height, onTrunk: hit.onTrunk, now, groundAt },
        strikes,
      );
      if (!result) return null;
      writeDamageIndex(idx);
      if (impact?.hot) {
        placeInstance(idx, inst, Math.pow(VINE_STRIKE_CHAR, result.record.chars));
        scene.send(idx, 1);
      }
      if (result.felled) {
        falling.push({ index: idx, x: inst.position[0], z: inst.position[2], now });
      }
      saveStrikes();
      return result;
    },
    // Nearby blast (crater / shell detonation): chars & fells standing vine bays or orchard trees within TREE_STRIKE_REACH_M.
    strike(x, z, now = 0, groundAt = null) {
      if (destroyed || activeCount <= 0) return -1;
      let best = -1, bestDist = TREE_STRIKE_REACH_M;
      for (let i = 0; i < activeCount; i++) {
        if (damageData[i * 4] < 0) continue;
        const p = activeInstances[i].position;
        const d = Math.hypot(p[0] - x, p[2] - z);
        if (d < bestDist) { bestDist = d; best = i; }
      }
      if (best < 0) return -1;
      const inst = activeInstances[best];
      const shape = trunkShapes[inst.type | 0];
      const result = blastVineyardInstance(activeInstances, damageData, best, shape, x, z, strikes, { now, groundAt });
      if (!result) return -1;
      writeDamageIndex(best);
      placeInstance(best, inst, Math.pow(VINE_STRIKE_CHAR, result.record.chars));
      scene.send(best, 1);
      if (result.felled) {
        falling.push({ index: best, x: inst.position[0], z: inst.position[2], now });
      }
      saveStrikes();
      return best;
    },
    // Settles completed falls onto FOREST_LONG_FALLEN so clock wraps never re-animate fallen trees/stakes.
    settleFalls(now) {
      if (destroyed || !falling.length) return;
      for (let f = falling.length - 1; f >= 0; f--) {
        const item = falling[f];
        const age = now - item.now;
        if (age >= 0 && age < FOREST_FALL_SECONDS + 0.1) continue;
        falling.splice(f, 1);
        const idx = item.index;
        if (idx >= activeCount) continue;
        const p = activeInstances[idx].position;
        if (Math.abs(p[0] - item.x) > VINE_STRIKE_MATCH_M || Math.abs(p[2] - item.z) > VINE_STRIKE_MATCH_M) continue;
        damageData[idx * 4] = FOREST_LONG_FALLEN;
        writeDamageIndex(idx);
      }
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
      gridEpoch++;
      trunkGrid = null;
      activeInstances = [];
      seasonBuffer.destroy();
      fallbackCloudBuf?.destroy();
      fallbackCloudTex?.destroy();
      windRestBuf.destroy();
      windStateBuf.destroy();
      damageBuf.destroy();
      windUniform.destroy();
      scene.destroy();
    },
  };
}
