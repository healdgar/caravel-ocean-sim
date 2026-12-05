// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Algorithmic strand hair and beards in the one continuum (AGENTS.md rule 3).
// Built offline by scripts/prepare-hair-continuum.mjs as multi-segment 3D V-arched hair locks and fine flyaway fibers
// rooted onto the fitted crew skulls and jaws, carrying both the skin stream (following head, neck, spine and jaw
// joints) and the wind stream (along-strand cantilever flex + per-lock curl phase) so strands bend dynamically with
// live wind, gusts, curl flutter, and walking/turning motion on the GPU, cut by the one select under the 'hair'
// continuum profile and shaded with anisotropic dual-lobe fiber highlights.
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER,
  CONTINUUM_TYPE, CONTINUUM_TYPE_WORDS, continuumAtlasMetaWords, loadContinuumAtlas,
} from './continuum-format.js';
import { CONTINUUM_STEP_WORDS } from './continuum-core.js';
import { continuumShouldProgressiveUpgrade, isContinuumDeviceMobile, uploadContinuumAtlas } from './continuum-scene.js';

export const HAIR_CONTINUUM_FORMAT = 'waterworld.hair-continuum';
export const HAIR_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;

// Spelled out literally so build.mjs discovers, versions, and publishes both files.
export const HAIR_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/crew/hair-continuum/manifest.json',
  'atlas.bin.gz': 'assets/crew/hair-continuum/atlas.bin.gz',
});

// Compact mobile hair pack (scripts/prepare-mobile-continuum.mjs): all 12 3D strand & beard grooms with skin+wind
// streams and far shells (~3.7 MB vs 37.9 MB) for mobile & Jetsam-constrained GPUs.
export const HAIR_CONTINUUM_MOBILE_ASSETS = Object.freeze({
  'manifest.json': 'assets/mobile-continuum/hair/manifest.json',
  'atlas.bin.gz': 'assets/mobile-continuum/hair/atlas.bin.gz',
});

// Twelve physical 3D strand grooms:
//   0..4   male scalp grooms
//   5..8   female scalp grooms
//   9..11  male facial hair grooms (moustache, Iberian barba, full mariner sea-beard)
export const HAIR_CONTINUUM_TYPES = Object.freeze([
  { index: 0, id: 'cropped-curls', sex: 'male', slot: 'scalp' },
  { index: 1, id: 'parted-locks', sex: 'male', slot: 'scalp' },
  { index: 2, id: 'mariner-queue', sex: 'male', slot: 'scalp' },
  { index: 3, id: 'indigenous-long', sex: 'male', slot: 'scalp' },
  { index: 4, id: 'tonsure-fringe', sex: 'male', slot: 'scalp' },
  { index: 5, id: 'parted-waves', sex: 'female', slot: 'scalp' },
  { index: 6, id: 'nape-chignon', sex: 'female', slot: 'scalp' },
  { index: 7, id: 'crown-braids', sex: 'female', slot: 'scalp' },
  { index: 8, id: 'indigenous-long-f', sex: 'female', slot: 'scalp' },
  { index: 9, id: 'moustache', sex: 'male', slot: 'beard' },
  { index: 10, id: 'iberian-barba', sex: 'male', slot: 'beard' },
  { index: 11, id: 'sea-beard', sex: 'male', slot: 'beard' },
].map(Object.freeze));

// Measured cranial (crownY, skullMidZ) and oral (lipY, lipZ) bind-space landmarks across all twelve fitted crew bodies
// relative to sailor-male (male reference) and villager-female (female reference), so one 12-type strand atlas seats
// flush on every body's skull and upper lip/jaw in every pose.
export const HAIR_REF_ANCHORS = Object.freeze({
  male: Object.freeze({ crownY: 1.7714, midZ: 0.0328, lipY: 1.5927, lipZ: 0.1507 }),
  female: Object.freeze({ crownY: 1.7018, midZ: -0.0250, lipY: 1.5375, lipZ: 0.0812 }),
});

export const HAIR_BODY_ANCHORS = Object.freeze({
  'sailor-male': Object.freeze({ sex: 'male', scalp: [0, 0, 0], beard: [0, 0, 0] }),
  'villager-female': Object.freeze({ sex: 'female', scalp: [0, 0, 0], beard: [0, 0, 0] }),
  'captain': Object.freeze({ sex: 'male', scalp: [0, -0.0059, -0.0160], beard: [0, -0.0001, -0.0193] }),
  'soldier': Object.freeze({ sex: 'male', scalp: [0, -0.0064, -0.0185], beard: [0, -0.0052, -0.0138] }),
  'algonquian-male': Object.freeze({ sex: 'male', scalp: [0, -0.0102, -0.0619], beard: [0, 0.0055, -0.0668] }),
  'algonquian-female': Object.freeze({ sex: 'female', scalp: [-0.0066, -0.0033, -0.0067], beard: [0, 0, 0] }),
  'caribbean-male': Object.freeze({ sex: 'male', scalp: [0, -0.0010, -0.0320], beard: [0, 0.0021, -0.0298] }),
  'caribbean-female': Object.freeze({ sex: 'female', scalp: [0, 0.0045, -0.0116], beard: [0, 0, 0] }),
  'maya-male': Object.freeze({ sex: 'male', scalp: [0, -0.0025, -0.0637], beard: [0, -0.0190, -0.0654] }),
  'maya-female': Object.freeze({ sex: 'female', scalp: [0, 0.0062, 0.0135], beard: [0, 0, 0] }),
  'andean-male': Object.freeze({ sex: 'male', scalp: [-0.0069, 0.0056, -0.0686], beard: [-0.0069, 0.0030, -0.0650] }),
  'andean-female': Object.freeze({ sex: 'female', scalp: [-0.0067, 0.0113, -0.0057], beard: [0, 0, 0] }),
});

export function hairContinuumShiftsFor(bodyId, defaultFemale = false) {
  const entry = HAIR_BODY_ANCHORS[bodyId];
  const female = entry ? entry.sex === 'female' : Boolean(defaultFemale);
  const scalp = entry?.scalp ?? [0, 0, 0];
  const beard = entry?.beard ?? [0, 0, 0];
  return new Float32Array([
    scalp[0], scalp[1], scalp[2], female ? 1 : 0,
    beard[0], beard[1], beard[2], 0,
  ]);
}

export function validateHairContinuumManifest(manifest) {
  if (manifest?.format !== HAIR_CONTINUUM_FORMAT || manifest.version !== HAIR_CONTINUUM_VERSION) {
    throw Error('Invalid hair continuum manifest: rebake with `node scripts/prepare-hair-continuum.mjs`');
  }
  const { atlas, types } = manifest;
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4) {
    throw Error('Hair continuum atlas header is malformed');
  }
  if (!Array.isArray(types) || types.length !== HAIR_CONTINUUM_TYPES.length) {
    throw Error(`Hair continuum manifest expected ${HAIR_CONTINUUM_TYPES.length} types`);
  }
  types.forEach((t, i) => {
    if (t.id !== HAIR_CONTINUUM_TYPES[i].id) throw Error(`Hair continuum type ${i} mismatch: ${t.id}`);
    if (!(t.clusters?.count > 0) || !(t.chain?.baseTriangles >= 4) || !(t.chain?.steps >= 0 && t.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Hair continuum type ${t.id} is incomplete`);
    }
  });
  return manifest;
}

// Re-anchor hair far-shell step errors so crisp 3D strand clusters stay active out to ~2.5-3.8 m while the
// anatomically sculpted far hair shell takes over via MSAA sample-mask right before short-hair clusters drop below
// ~2,000 triangles (never letting thin 6-10 mm ribbons erode to 70 sparse slivers at 4-8 m).
export const HAIR_FAR_HANDOFF_SCALP_M = 0.0054;
export const HAIR_FAR_HANDOFF_BEARD_M = 0.0042;

export function reanchorHairContinuumFarSteps(words) {
  if (!(words instanceof Uint32Array) || words.length <= CONTINUUM_HEADER_WORDS) return words;
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length);
  const typesAt = words[CONTINUUM_HEADER.typesAt];
  const typeCount = Math.min(words[CONTINUUM_HEADER.typeCount], HAIR_CONTINUUM_TYPES.length);
  for (let ti = 0; ti < typeCount; ti++) {
    const to = typesAt + ti * CONTINUUM_TYPE_WORDS;
    const stepsAt = words[to + CONTINUUM_TYPE.steps];
    const stepCount = words[to + CONTINUUM_TYPE.stepCount];
    const farFirst = words[to + CONTINUUM_TYPE.farFirst];
    const n = stepCount - farFirst + 1;
    if (!(n > 0) || stepsAt + (stepCount + 1) * CONTINUUM_STEP_WORDS > words.length) continue;
    const eLo = HAIR_CONTINUUM_TYPES[ti].slot === 'beard' ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M;
    const origLo = f32[stepsAt + farFirst * CONTINUUM_STEP_WORDS + 1];
    const origHi = f32[stepsAt + stepCount * CONTINUUM_STEP_WORDS + 1];
    const eHi = Math.max(0.18, Number.isFinite(origHi) ? origHi : 0.18);
    const origSpan = Math.max((Number.isFinite(origHi) ? origHi : eHi) - (Number.isFinite(origLo) ? origLo : eLo), 1e-6);
    for (let k = 0; k < n; k++) {
      const s = farFirst + k;
      const idx = stepsAt + s * CONTINUUM_STEP_WORDS;
      const curErr = f32[idx + 1];
      const u = n > 1 ? Math.max(k / (n - 1), Math.max(0, Math.min(1, (curErr - origLo) / origSpan))) : 0;
      let nextErr = eLo + (eHi - eLo) * (u * u);
      if (k > 0) {
        const prevErr = f32[stepsAt + (s - 1) * CONTINUUM_STEP_WORDS + 1];
        nextErr = Math.max(nextErr, prevErr * (1 + 4e-6) + 1e-7);
      }
      f32[idx + 1] = nextErr;
      f32[idx + 2] = 0;
    }
  }
  return words;
}

const hairContinuumCache = new WeakMap();

export function loadHairContinuum(device, { fetchAsset = fetch, verifySha256, mobile, progressive = true } = {}) {
  const progressiveHair = mobile === undefined && progressive && !isContinuumDeviceMobile(device)
    && continuumShouldProgressiveUpgrade(device, HAIR_CONTINUUM_ASSETS['atlas.bin.gz']);
  const useMobile = progressiveHair ? true : (mobile ?? isContinuumDeviceMobile(device));
  let byMode = hairContinuumCache.get(device);
  if (!byMode) hairContinuumCache.set(device, (byMode = new Map()));
  const key = useMobile ? 'm' : 'd';
  let pending = byMode.get(key);
  if (!pending) {
    const wantVerify = verifySha256 !== false
      && !useMobile
      && !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('verifyAssets') === '0')
      && Boolean(globalThis.crypto?.subtle?.digest);
    const label = useMobile ? 'hair continuum mobile' : 'hair continuum';
    pending = loadContinuumAtlas({
      assets: useMobile ? HAIR_CONTINUUM_MOBILE_ASSETS : HAIR_CONTINUUM_ASSETS,
      validate: validateHairContinuumManifest,
      label,
      fetchAsset,
      verifySha256: wantVerify,
    }).then(({ manifest, words }) => {
      // Past its strands a groom wears its baked far shell, down the one chain to the splat.
      reanchorHairContinuumFarSteps(words);
      const atlas = uploadContinuumAtlas(device, words, label);
      return { manifest, words: continuumAtlasMetaWords(words), types: atlas.types, atlas, mobile: useMobile };
    }).catch((err) => {
      if (byMode.get(key) === pending) byMode.delete(key);
      throw err;
    });
    byMode.set(key, pending);
  }
  if (!progressiveHair) return pending;
  return pending.then((hair) => ({
    ...hair,
    upgradeFull: () => loadHairContinuum(device, { fetchAsset, verifySha256, mobile: false, progressive: false }),
  }));
}
