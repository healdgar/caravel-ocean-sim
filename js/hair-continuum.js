// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Algorithmic strand hair and beards in the one continuum (AGENTS.md rule 3).
// Built offline by scripts/prepare-hair-continuum.mjs as multi-segment 3D V-arched hair locks and fine flyaway fibers
// rooted onto the fitted crew skulls and jaws, carrying both the skin stream (following head, neck, spine and jaw
// joints) and the wind stream (along-strand cantilever flex + per-lock curl phase) so strands bend dynamically with
// live wind, gusts, curl flutter, and walking/turning motion on the GPU, cut by the one select under the 'hair'
// continuum profile and shaded with anisotropic dual-lobe fiber highlights.
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_CLUSTER_WORDS, CONTINUUM_HEADER, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER,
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

// Fourteen physical 3D strand grooms:
//   0..4   male scalp grooms
//   5..8   female scalp grooms
//   9..11  male facial hair grooms (moustache, Iberian barba, full mariner sea-beard)
//   12..13 physical 3D curved eyelashes + layered directional 3D eyebrows (male & female)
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
  { index: 12, id: 'lashes-brows-m', sex: 'male', slot: 'lashbrow' },
  { index: 13, id: 'lashes-brows-f', sex: 'female', slot: 'lashbrow' },
].map(Object.freeze));

// Measured cranial (crownY, skullMidZ) and oral (lipY, lipZ) bind-space landmarks across all twelve fitted crew bodies
// relative to sailor-male (male reference) and villager-female (female reference), so one 12-type strand atlas seats
// flush on every body's skull and upper lip/jaw in every pose.
export const HAIR_REF_ANCHORS = Object.freeze({
  male: Object.freeze({ crownY: 1.7721, midZ: -0.0046, lipY: 1.5789, lipZ: 0.0976 }),
  female: Object.freeze({ crownY: 1.6898, midZ: -0.0002, lipY: 1.5108, lipZ: 0.0912 }),
});

export const HAIR_BODY_ANCHORS = Object.freeze({
  'sailor-male': Object.freeze({ sex: 'male', scalp: [0, 0, 0], beard: [0, 0, 0] }),
  'villager-female': Object.freeze({ sex: 'female', scalp: [0, 0, 0], beard: [0, 0, 0] }),
  // Hyper3D 1550s Master Navigator bound to canonical 206-bone skeleton (scripts/bind-body-to-skeleton-206.py):
  // scalpFit = [scaleX, scaleZ, foreheadPushZ_m], beardFit = [jawScaleX, chinShearZ_m, beardScaleY].
  'captain': Object.freeze({
    sex: 'male',
    scalp: [0, -0.0144, 0.0057],
    beard: [0, 0.0038, 0.0059],
    scalpFit: [0.02, 0.01, 0.004],
    beardFit: [0.18, 0.002, -0.10],
  }),
  // Measured against villager-female reference skull (+4.1 mm crown, wider/deeper cranium, flush anterior hairline).
  'captain-female': Object.freeze({
    sex: 'female',
    scalp: [0, 0.0041, -0.0055],
    beard: [0, 0, 0],
    scalpFit: [0.07, 0.08, 0.006],
  }),
  'soldier': Object.freeze({ sex: 'male', scalp: [0, -0.0003, -0.0022], beard: [0, -0.0039, -0.0040] }),
  'algonquian-male': Object.freeze({ sex: 'male', scalp: [0, -0.0117, 0.0039], beard: [0, 0.0010, 0.0007] }),
  'algonquian-female': Object.freeze({ sex: 'female', scalp: [0, -0.0009, 0.0011], beard: [0, 0, 0] }),
  'caribbean-male': Object.freeze({ sex: 'male', scalp: [0, 0.0044, 0.0018], beard: [0, 0.0029, -0.0030] }),
  'caribbean-female': Object.freeze({ sex: 'female', scalp: [0, 0.0150, -0.0039], beard: [0, 0, 0] }),
  'maya-male': Object.freeze({ sex: 'male', scalp: [0, 0.0028, 0.0014], beard: [0, -0.0028, 0.0010] }),
  'maya-female': Object.freeze({ sex: 'female', scalp: [0, 0.0063, -0.0113], beard: [0, 0, 0] }),
  'andean-male': Object.freeze({ sex: 'male', scalp: [0, -0.0041, -0.0013], beard: [0, -0.0057, 0.0009] }),
  'andean-female': Object.freeze({ sex: 'female', scalp: [0, -0.0030, -0.0137], beard: [0, 0, 0] }),
  'egyptian-male': Object.freeze({ sex: 'male', scalp: [0, -0.0045, 0.0145], beard: [0, -0.0061, 0.0150], scalpFit: [0.02, 0.03, 0.008] }),
  'egyptian-female': Object.freeze({ sex: 'female', scalp: [0, 0.0165, 0.0220], beard: [0, 0, 0], scalpFit: [0.02, 0.03, 0.006] }),
});

// Packs optional per-body bind-space cranial/jaw fit into a single u32 carried in ContinuumRecord.spare.y
// (bit 31 = active, bit 30 = isBeard, bytes 0..2 = signed 8-bit parameters around 128). Zero when identity.
export function packHairContinuumFit(fit, isBeard = false) {
  if (!fit || (!fit[0] && !fit[1] && !fit[2])) return 0;
  const enc = (val, scale) => Math.max(1, Math.min(255, Math.round(val * scale) + 128)) & 255;
  const b0 = enc(fit[0] || 0, 250);
  const b1 = enc(fit[1] || 0, isBeard ? 2000 : 250);
  const b2 = enc(fit[2] || 0, isBeard ? 250 : 2000);
  return ((0x80000000 | (isBeard ? 0x40000000 : 0) | b0 | (b1 << 8) | (b2 << 16)) >>> 0);
}

export function hairContinuumFitWordsFor(bodyId) {
  const entry = HAIR_BODY_ANCHORS[bodyId];
  return [
    packHairContinuumFit(entry?.scalpFit, false),
    packHairContinuumFit(entry?.beardFit, true),
  ];
}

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

// Re-anchor hair cluster errors & far-shell step errors idempotently and reset farFirst = 0 (full 952-tri desktop /
// 480-tri mobile sculpted scalp shell — never jumping to a 70-tri cap or 6-tri octahedron chin blob):
//   - Scalp clusters scale up to rootError >= 0.0185 m and hand off smoothly at HAIR_FAR_HANDOFF_SCALP_M (0.0110 m,
//     ~6-9 m away) while clusters still hold ~2,300-6,800 triangles of full 3D locks, seamlessly MSAA-crossfading into
//     the full sculpted scalp shell (which then morphs continuously down to 6 tris past 60 m).
//   - Beard/moustache clusters scale up to rootError >= 0.0260 m so 3D facial hair stays dense (~500-1,360+ tris,
//     never dropping to 1-42 tri spikes) out to HAIR_FAR_HANDOFF_BEARD_M (0.0145 m, ~8.5-12.5 m) and dissolves cleanly
//     via MSAA sample_mask with ZERO ellipsoid chin blobs (suppressed in hairContinuumCoverage).
export const HAIR_FAR_HANDOFF_SCALP_M = 0.0110;
export const HAIR_FAR_HANDOFF_BEARD_M = 0.0145;
export const HAIR_FAR_HANDOFF_LASH_M = 0.0024;
export const HAIR_CLUSTER_ROOT_MIN_SCALP_M = 0.0185;
export const HAIR_CLUSTER_ROOT_MIN_BEARD_M = 0.0260;
export const HAIR_CLUSTER_ROOT_MIN_LASH_M = 0.0040;

export function reanchorHairContinuumFarSteps(words) {
  if (!(words instanceof Uint32Array) || words.length <= CONTINUUM_HEADER_WORDS) return words;
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length);
  const typesAt = words[CONTINUUM_HEADER.typesAt];
  const clustersAt = words[CONTINUUM_HEADER.clustersAt];
  const typeCount = Math.min(words[CONTINUUM_HEADER.typeCount], HAIR_CONTINUUM_TYPES.length);
  for (let ti = 0; ti < typeCount; ti++) {
    const to = typesAt + ti * CONTINUUM_TYPE_WORDS;
    const slot = HAIR_CONTINUUM_TYPES[ti].slot;
    const isBeard = slot === 'beard';
    const isLash = slot === 'lashbrow';

    // Target-anchored (idempotent) cluster DAG error scaling: preserves strict descending parentError prefix ordering
    // while keeping full 3D strand density all the way into the MSAA handoff band across every scalp & beard style.
    const cFirst = words[to + CONTINUUM_TYPE.clusterFirst];
    const cCount = words[to + CONTINUUM_TYPE.clusterCount];
    if (cCount > 0 && clustersAt + (cFirst + cCount) * CONTINUUM_CLUSTER_WORDS <= words.length) {
      let maxRootErr = 0;
      for (let k = 0; k < cCount; k++) {
        const co = clustersAt + (cFirst + k) * CONTINUUM_CLUSTER_WORDS;
        const perr = f32[co + 13];
        if (perr >= 1e20) {
          const err = f32[co + 12];
          if (Number.isFinite(err) && err > maxRootErr) maxRootErr = err;
        }
      }
      const targetRoot = isLash ? HAIR_CLUSTER_ROOT_MIN_LASH_M : (isBeard ? HAIR_CLUSTER_ROOT_MIN_BEARD_M : HAIR_CLUSTER_ROOT_MIN_SCALP_M);
      if (maxRootErr > 1e-6 && maxRootErr < targetRoot * (1 - 1e-5)) {
        const errScale = targetRoot / maxRootErr;
        for (let k = 0; k < cCount; k++) {
          const co = clustersAt + (cFirst + k) * CONTINUUM_CLUSTER_WORDS;
          const ownErr = f32[co + 12];
          const nextOwn = Number.isFinite(ownErr) ? ownErr * errScale : ownErr;
          f32[co + 12] = nextOwn;
          const parErr = f32[co + 13];
          if (Number.isFinite(parErr) && parErr < 1e20) {
            f32[co + 13] = Math.max(parErr * errScale, nextOwn);
          }
        }
      }
    }

    const stepsAt = words[to + CONTINUUM_TYPE.steps];
    const stepCount = words[to + CONTINUUM_TYPE.stepCount];
    const prevFarFirst = words[to + CONTINUUM_TYPE.farFirst];
    // Start the progressive far shell at step 0 (full sculpted shell) rather than a coarse root-matched cap/blob.
    words[to + CONTINUUM_TYPE.farFirst] = 0;
    const farFirst = 0;
    const n = stepCount - farFirst + 1;
    if (!(n > 0) || stepsAt + (stepCount + 1) * CONTINUUM_STEP_WORDS > words.length) continue;
    const eLo = isLash ? HAIR_FAR_HANDOFF_LASH_M : (isBeard ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M);
    const origLo = f32[stepsAt + farFirst * CONTINUUM_STEP_WORDS + 1];
    const origHi = f32[stepsAt + stepCount * CONTINUUM_STEP_WORDS + 1];
    const eHi = Math.max(0.20, Number.isFinite(origHi) ? origHi : 0.20);
    if (prevFarFirst === 0 && Math.abs(origLo - eLo) <= 1e-6 && Math.abs(origHi - eHi) <= 1e-6) continue;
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
