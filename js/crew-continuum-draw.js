// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// People drawn through the one continuum (AGENTS.md rule 3). js/crew-continuum.js holds the baked format and
// js/wgsl/crew-continuum.js the GPU side; this fetches bodies, and keeps each batch's scene of the one cut.
//
// A body is fetched once a device, whole: its atlas (one type of the one format), its picture in the codec the device
// reads, its rig and the light mesh the pose code measures footing from. Nothing is drawn until all of it is on the GPU.
// A batch of people who share a body and a joint buffer is one scene of the one cut: each frame its stand writes every
// person's record and joints from the crew's own, then the one select cuts them, and the one view, shadow and capture
// draw them. The CPU writes only each person's orders and the batch's few words.
import { loadCrewGLB } from './gltf.js';
import { requestOnce } from './gpu-program-cache.js';
import { continuumAtlasMetaWords, continuumAtlasTypes, continuumRoom, loadContinuumAtlas } from './continuum-format.js';
import { continuumShouldProgressiveUpgrade, isContinuumDeviceMobile, requestContinuumPrograms, requestContinuumView, requestContinuumCapture, continuumCaptureDraw, uploadContinuumAtlas, createContinuumScene } from './continuum-scene.js';
import { continuumGroundView } from './continuum-ground.js';
import { transcodeBC7Texture } from './bc7-transcode.js';
import { getSkinDetailTexture } from './skin-detail-texture.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import {
  CREW_CONTINUUM_ASSETS, CREW_CONTINUUM_BODIES, CREW_CONTINUUM_GARMENTS, CREW_CONTINUUM_GARMENT_ASSETS, CREW_CONTINUUM_MOBILE_ASSETS,
  crewContinuumGarmentFor, crewContinuumGarmentShare, crewContinuumMeasureEyeCenters, crewContinuumMissingMessage, crewContinuumRig,
  crewContinuumWear, validateCrewContinuumManifest,
} from './crew-continuum.js';
import { HAIR_BODY_ANCHORS, HAIR_REF_ANCHORS, hairContinuumFitWordsFor, hairContinuumShiftsFor, loadHairContinuum } from './hair-continuum.js';
import { loadSkeletonContinuum } from './skeleton-continuum.js';
import {
  CREW_CONTINUUM_MATERIAL, CREW_CONTINUUM_POSE_VEC4S, CREW_FACE_SPEAKER_MATE_ID, CREW_FACE_UNIFORM_FLOATS, CREW_STAND_FLAG_CLOTHED, HAIR_CONTINUUM_MATERIAL,
  crewContinuumGarmentStandWGSL, crewContinuumHairStandWGSL, crewContinuumPoseWGSL, crewContinuumStandWGSL,
} from './wgsl/crew-continuum.js';
import {
  HUMAN_SKELETON_MODE, HUMAN_SKELETON_POSE_VEC4S, SKELETON_CONTINUUM_MATERIAL, humanSkeleton206StandWGSL,
} from './wgsl/human-skeleton-206.js';
import { CREW_JOINT_COUNT, CREW_REST_MALE_PLACES, CREW_SLOT } from './crew-skeleton.js';
import { HUMAN_GENOME_WORDS } from './human-genome.js';

// What the GPU is told of a person, beside their joints and actor record (the batch's orders).
export { CREW_CONTINUUM_AGE_SHIFT, CREW_CONTINUUM_IDENTITY_SHIFT, CREW_CONTINUUM_ORDER_IMPORTANT, CREW_FACE_SPEAKER_MATE_ID } from './wgsl/crew-continuum.js';
export { HUMAN_SKELETON_MODE } from './wgsl/human-skeleton-206.js';

// Global 206-bone skeleton visualization mode:
//   0 = Internal (0 GPU triangles drawn when occluded; auto-reveals when peering inside a person or on battle wounds)
//   1 = Anatomy / X-Ray (suppresses living skin/hair/garments; renders full medical 206-bone cortical ivory skeleton)
//   2 = Día de los Muertos (every person across ships & towns walks as an animated 206-bone festive calavera skeleton)
let crewSkeletonMode = HUMAN_SKELETON_MODE.INTERNAL;
const crewFaceDevices = new Set();
const crewSkeletonWatchers = new Set();
export function parseCrewSkeletonMode(mode) {
  if (typeof mode === 'number' && Number.isFinite(mode)) return Math.max(0, Math.min(2, Math.round(mode)));
  const s = String(mode || '').trim().toLowerCase();
  if (s === '1' || s === 'anatomy' || s === 'xray' || s === 'x-ray' || s === 'bones' || s === 'skeleton') return HUMAN_SKELETON_MODE.ANATOMY;
  if (s === '2' || s === 'muertos' || s === 'dia' || s === 'calavera' || s === 'dia-de-los-muertos') return HUMAN_SKELETON_MODE.DIA_DE_LOS_MUERTOS;
  return HUMAN_SKELETON_MODE.INTERNAL;
}
export function getCrewSkeletonMode() { return crewSkeletonMode; }
export function setCrewSkeletonMode(mode) {
  const next = parseCrewSkeletonMode(mode);
  crewSkeletonMode = next;
  crewFaceF32[7] = next;
  for (const dev of crewFaceDevices) {
    const buf = crewFaceUniforms.get(dev);
    if (buf) dev.queue.writeBuffer(buf, 28, crewFaceF32, 7, 1);
  }
  if (next > 0) {
    for (const wake of crewSkeletonWatchers) wake();
  }
  return next;
}

// Shared per-device uniform buffer driving live facial expressions, blinking, gaze, squint & lip-sync across ALL humans.
const crewFaceUniforms = new WeakMap();
const crewFaceScratch = new ArrayBuffer(CREW_FACE_UNIFORM_FLOATS * 4);
const crewFaceF32 = new Float32Array(crewFaceScratch);
const crewFaceU32 = new Uint32Array(crewFaceScratch);
export function crewFaceUniform(device) {
  let buf = crewFaceUniforms.get(device);
  if (!buf) {
    buf = device.createBuffer({ label: 'crew continuum face uniform', size: CREW_FACE_UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const init = new Float32Array(CREW_FACE_UNIFORM_FLOATS);
    init[7] = crewSkeletonMode;
    device.queue.writeBuffer(buf, 0, init);
    crewFaceUniforms.set(device, buf);
    crewFaceDevices.add(device);
  }
  return buf;
}
export function setCrewFaceState(device, state = null) {
  if (!device) return;
  const buf = crewFaceUniform(device);
  crewFaceF32.fill(0);
  crewFaceF32[7] = crewSkeletonMode;
  if (state) {
    const cam = state.cam;
    if (cam) {
      crewFaceF32[0] = cam[0] ?? 0; crewFaceF32[1] = cam[1] ?? 0; crewFaceF32[2] = cam[2] ?? 0;
    }
    crewFaceF32[3] = Number.isFinite(state.time) ? state.time : 0;
    crewFaceF32[4] = Number.isFinite(state.moodBias) ? state.moodBias : 0;
    crewFaceF32[5] = Number.isFinite(state.windSquint) ? state.windSquint : 0;
    crewFaceF32[6] = Number.isFinite(state.battleGrit) ? state.battleGrit : 0;
    if (state.skeletonMode !== undefined) {
      const m = parseCrewSkeletonMode(state.skeletonMode);
      crewFaceF32[7] = m;
      if (m > 0) for (const wake of crewSkeletonWatchers) wake();
    }
    const writeSpeaker = (spk, baseU32, slotIdx) => {
      if (!spk || !spk.active) return;
      crewFaceU32[baseU32] = (spk.identity >>> 0);
      crewFaceU32[baseU32 + 1] = spk.active >>> 0;
      const v = spk.viseme ?? {};
      crewFaceF32[baseU32 + 4] = v.jawOpen ?? 0;
      crewFaceF32[baseU32 + 5] = v.lipRound ?? 0;
      crewFaceF32[baseU32 + 6] = v.lipSpread ?? 0;
      crewFaceF32[baseU32 + 7] = v.lipPress ?? 0;
      const e = spk.expr ?? {};
      crewFaceF32[baseU32 + 8] = e.smile ?? 0;
      crewFaceF32[baseU32 + 9] = e.frown ?? 0;
      crewFaceF32[baseU32 + 10] = e.browRaise ?? 0;
      crewFaceF32[baseU32 + 11] = e.browFurrow ?? 0;
      crewFaceF32[32 + slotIdx] = spk.nod ?? 0;
      crewFaceF32[34 + slotIdx] = spk.gazeWeight ?? 1.0;
      crewFaceF32[36 + slotIdx] = spk.squint ?? 0;
      crewFaceF32[38 + slotIdx] = spk.tilt ?? 0;
      crewFaceF32[40 + slotIdx * 2] = spk.gazeOffX ?? 0;
      crewFaceF32[41 + slotIdx * 2] = spk.gazeOffY ?? 0;
      if (slotIdx === 0) {
        const fa = spk.faceAsym ?? {};
        crewFaceF32[44] = fa.browAsym ?? 0;
        crewFaceF32[45] = fa.smirkAsym ?? 0;
        crewFaceF32[46] = fa.noseFlare ?? 0;
        crewFaceF32[47] = fa.lidWiden ?? 0;
        const g = spk.gesture ?? {};
        crewFaceF32[48] = g.id ?? 0;
        crewFaceF32[49] = g.intensity ?? 0;
        crewFaceF32[50] = g.phase ?? 0;
        crewFaceF32[51] = g.handedness ?? 1;
        crewFaceF32[52] = g.handL ?? 0;
        crewFaceF32[53] = g.handR ?? 0;
        crewFaceF32[54] = g.torsoLean ?? 0;
        crewFaceF32[55] = g.shrug ?? 0;
        const aim = g.aimDir;
        crewFaceF32[56] = aim?.[0] ?? 0;
        crewFaceF32[57] = aim?.[1] ?? 0;
        crewFaceF32[58] = aim?.[2] ?? 0;
        crewFaceF32[59] = g.aimWeight ?? 0;
        crewFaceF32[63] = g.breathPrep ?? 0;
      } else {
        const fa1 = spk.faceAsym ?? {};
        const g1 = spk.gesture ?? {};
        crewFaceF32[60] = fa1.browAsym ?? 0;
        crewFaceF32[61] = g1.torsoLean ?? 0;
        crewFaceF32[62] = g1.shrug ?? 0;
      }
    };
    writeSpeaker(state.speaker0, 8, 0);
    writeSpeaker(state.speaker1, 20, 1);
    const emotes = state.emotes;
    if (Array.isArray(emotes) && emotes.length) {
      const limit = Math.min(emotes.length, 4);
      for (let k = 0; k < limit; k++) {
        const em = emotes[k];
        if (!em) continue;
        const emoteId = Math.max(0, Math.min(10, (em.emoteId ?? em.id ?? 0) >>> 0));
        const intensity = Number.isFinite(em.intensity) ? Math.max(0, Math.min(1, em.intensity)) : 0;
        if (!emoteId || intensity <= 0.001) continue;
        const uBase = 64 + k * 4;
        const fBase = 80 + k * 4;
        crewFaceU32[uBase] = (em.identity >>> 0);
        crewFaceU32[uBase + 1] = emoteId;
        crewFaceU32[uBase + 2] = (em.flags >>> 0);
        crewFaceU32[uBase + 3] = 1;
        crewFaceF32[fBase] = intensity;
        crewFaceF32[fBase + 1] = Number.isFinite(em.phase) ? Math.max(0, Math.min(1, em.phase)) : 0;
        crewFaceF32[fBase + 2] = Number.isFinite(em.elapsed) ? Math.max(0, em.elapsed) : 0;
        crewFaceF32[fBase + 3] = 0;
      }
    }
  }
  device.queue.writeBuffer(buf, 0, crewFaceScratch);
}

// Which body each person wears (the owner's choice of 2026-11-17): hands by sex, captains, soldiers, and each
// indigenous culture its own pair. Afloat non-indigenous deckhands wear 1550 mariner kit (`sailor-male`, paired
// with sex-matched 3D hair and clean female face when `sex === 'female'`) instead of medieval village skirts.
export function crewContinuumBodyFor({ sex = 'male', role = 'hand', culture = null, afloat = false } = {}) {
  const female = sex === 'female';
  if (culture) return `${culture}-${female ? 'female' : 'male'}`;
  if (role === 'captain') {
    if (female) return CREW_CONTINUUM_BODIES.some((b) => b.id === 'captain-female') ? 'captain-female' : 'villager-female';
    return 'captain';
  }
  if (role === 'soldier') return female ? 'villager-female' : 'soldier';
  if (afloat) return 'sailor-male';
  return female ? 'villager-female' : 'sailor-male';
}

// The day's mean air where people are (°C), by which they put on their garments (crewContinuumGarmentShare). js/main.js
// follows it with the weather; until it does, it is mild and no one is wrapped up.
let crewContinuumAirC = 15;
export function setCrewContinuumAir(celsius) { if (Number.isFinite(celsius)) crewContinuumAirC = celsius; }
export const crewContinuumAir = () => crewContinuumAirC;

// The picture in the first codec the device reads; a device that reads neither has the BC7 picture decoded on the GPU
// at load into rgba8 (js/bc7-transcode.js), the same texels, so every device draws a person's own picture.
const crewContinuumCodecs = Object.freeze([
  Object.freeze({ feature: 'texture-compression-bc', format: 'bc7-rgba-unorm-srgb', stream: 'albedo.bc7.bin' }),
  Object.freeze({ feature: 'texture-compression-astc', format: 'astc-4x4-unorm-srgb', stream: 'albedo.astc.bin' }),
  Object.freeze({ feature: null, format: 'rgba8unorm-srgb', stream: 'albedo.bc7.bin', transcode: true }),
]);

function crewContinuumVerifyEnabled(verifySha256) {
  if (verifySha256 === false) return false;
  if (verifySha256 === true) return true;
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('verifyAssets') === '0') return false;
  return true;
}

const CREW_CONTINUUM_FULL_PACK_BYTES = 128 * 1024 * 1024;
function crewContinuumIsMobile(device, mobile) {
  if (typeof mobile === 'boolean') return mobile;
  const mobileUA = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  // A body's full atlas is under 100 MiB, so a device that binds WebGPU's least storage buffer (128 MiB) holds it: only
  // one that binds less (a compatibility adapter) takes the compact pack for want of room.
  const lowBind = (device?.limits?.maxStorageBufferBindingSize ?? Infinity) < CREW_CONTINUUM_FULL_PACK_BYTES;
  const lowBuf = (device?.limits?.maxBufferSize ?? Infinity) < CREW_CONTINUUM_FULL_PACK_BYTES;
  return mobileUA || lowBind || lowBuf;
}

async function crewContinuumFetch(path, fetchAsset) {
  const response = await fetchAsset(path);
  if (!response.ok) throw Error(`Crew continuum unavailable (${response.status}): ${path}`);
  return response;
}
// One stream, unpacked and checked against its receipt (SHA-256 verified by default; opt out via ?verifyAssets=0 or false).
async function crewContinuumStream(manifest, name, fetchAsset, paths = CREW_CONTINUUM_ASSETS[manifest.id], verifySha256 = undefined) {
  const receipt = manifest.files[name], streamUrl = paths[receipt.gzip.file], response = await crewContinuumFetch(streamUrl, fetchAsset);
  const bytes = new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  if (bytes.byteLength !== receipt.bytes) throw Error(`Crew continuum stream has the wrong size: ${manifest.id} ${name}`);
  const storedCache = fetchAsset === fetch ? globalThis.__WATERWORLD_ASSET_CACHE__ : null;
  const verifyParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('verifyAssets') : null;
  const cacheHit = (response.headers?.get?.('X-Waterworld-Cache') || '').endsWith('-hit');
  const alreadyVerified = verifyParam !== '1' && cacheHit && Boolean(storedCache?.isVerified?.(streamUrl, receipt.sha256));
  if (!alreadyVerified && crewContinuumVerifyEnabled(verifySha256) && globalThis.crypto?.subtle?.digest) {
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('') !== receipt.sha256) throw Error(`Crew continuum stream failed verification: ${manifest.id} ${name}`);
    storedCache?.markVerified?.(streamUrl, receipt.sha256);
  }
  return bytes;
}

// A load that found bodies unbaked: the message names every missing file and how it is made; `missing` lists them.
const crewContinuumMissingError = (missing, cause) => Object.assign(Error(crewContinuumMissingMessage(missing), cause ? { cause } : undefined), { missing });
// Which of the files a body is drawn from are not there: its manifest, atlas, light mesh (a garment has none) and the
// picture this device reads. Asked beside the load, so a body missing any of them fails at load, naming every one.
function crewContinuumAbsent(paths, codec, fetchAsset) {
  const wanted = ['manifest.json', ...(paths['body.glb'] ? ['body.glb'] : []), 'atlas.bin.gz', ...(codec ? [`${codec.stream}.gz`] : [])].map((name) => paths[name]);
  return Promise.all(wanted.map((path) => Promise.resolve().then(() => fetchAsset(path, { method: 'HEAD' })).then((r) => r.ok, () => false)))
    .then((present) => wanted.filter((_, i) => !present[i]));
}

// A body, or a garment (CREW_CONTINUUM_GARMENTS), which is loaded as a body is less the light mesh: it is posed by its
// wearer's joints.
async function openCrewContinuumBody(device, id, fetchAsset, { mobile, verifySha256 } = {}) {
  const garment = CREW_CONTINUUM_GARMENTS.some((g) => g.id === id);
  if (!garment && !CREW_CONTINUUM_BODIES.some((b) => b.id === id)) throw Error(`Unknown crew continuum body: ${id}`);
  const useMobile = crewContinuumIsMobile(device, mobile);
  let paths = garment ? CREW_CONTINUUM_GARMENT_ASSETS[id] : CREW_CONTINUUM_ASSETS[id];
  if (useMobile && CREW_CONTINUUM_MOBILE_ASSETS[id]) {
    const mobilePaths = CREW_CONTINUUM_MOBILE_ASSETS[id];
    const cachedMobile = fetchAsset === fetch && Boolean(globalThis.__WATERWORLD_ASSET_CACHE__?.hasCached?.(mobilePaths['manifest.json']));
    const hasMobile = cachedMobile || await Promise.resolve()
      .then(() => fetchAsset(mobilePaths['manifest.json'], { method: 'HEAD' }))
      .then((r) => r.ok, () => false);
    if (hasMobile) {
      paths = mobilePaths;
    } else {
      console.warn(`[crew-continuum] Compact mobile pack unavailable for ${id}; falling back to desktop pack`);
    }
  }
  const verify = Boolean(crewContinuumVerifyEnabled(verifySha256) && globalThis.crypto?.subtle?.digest);
  const codec = crewContinuumCodecs.find((c) => !c.feature || device.features.has(c.feature));
  let atlas, picture, standIn;
  try {
    atlas = await loadContinuumAtlas({ assets: paths, validate: validateCrewContinuumManifest, label: `crew ${id}`, fetchAsset, verifySha256: verify });
    [picture, standIn] = await Promise.all([
      crewContinuumStream(atlas.manifest, codec.stream, fetchAsset, paths, verify),
      garment ? null : crewContinuumFetch(paths['body.glb'], fetchAsset).then((r) => r.arrayBuffer()).then(loadCrewGLB),
    ]);
  } catch (error) {
    const missing = await crewContinuumAbsent(paths, codec, fetchAsset);
    throw missing.length ? crewContinuumMissingError(missing, error) : error;
  }
  const { manifest, words } = atlas, B = GPUBufferUsage;
  const uniform = (label, data) => {
    const buffer = device.createBuffer({ label, size: data.byteLength, usage: B.UNIFORM | B.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  const { width, height, levels } = manifest.texture;
  const label = `crew continuum ${id} picture`;
  const isMobileCrew = useMobile;
  const dropTopMip = isMobileCrew && !codec.transcode && levels.length > 1 && width >= 2048 && height >= 2048;
  const texLevels = dropTopMip ? levels.slice(1) : levels;
  const texW = texLevels[0].width, texH = texLevels[0].height;
  const texture = codec.transcode
    ? await transcodeBC7Texture(device, { bytes: picture, width, height, levels, format: codec.format, label })
    : device.createTexture({ label, size: [texW, texH], mipLevelCount: texLevels.length, format: codec.format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  if (!codec.transcode) {
    texLevels.forEach((level, mipLevel) => {
      const across = Math.ceil(level.width / 4), down = Math.ceil(level.height / 4);
      device.queue.writeTexture({ texture, mipLevel }, picture, { offset: level.offset, bytesPerRow: across * 16, rowsPerImage: down }, [across * 4, down * 4]);
    });
  }
  // Past the handoff a person wears the far body: a closed skin, each triangle its region's dye.
  const uploadedAtlas = uploadContinuumAtlas(device, words, `crew ${id}`);
  const hAnc = HAIR_BODY_ANCHORS[id];
  const hRef = hAnc ? HAIR_REF_ANCHORS[hAnc.sex] : null;
  const headMetrics = hRef ? { crownY: hRef.crownY + hAnc.scalp[1], midZ: hRef.midZ + hAnc.scalp[2] } : null;
  const restPlaces = standIn?.animator ? crewContinuumRestPlaces(standIn.animator) : null;
  const eyeCenters = !garment && manifest.has3DEyeballs ? crewContinuumMeasureEyeCenters(words, manifest) : null;
  const restPlacesData = restPlaces
    ? new Float32Array(restPlaces)
    : Float32Array.from(CREW_REST_MALE_PLACES.flatMap(([x, y, z]) => [x, y, z, 1]));
  if (eyeCenters) {
    restPlacesData.set([eyeCenters.left[0], eyeCenters.left[1], eyeCenters.left[2], 1], CREW_SLOT.FACIAL_L_Eye * 4);
    restPlacesData.set([eyeCenters.right[0], eyeCenters.right[1], eyeCenters.right[2], 1], CREW_SLOT.FACIAL_R_Eye * 4);
  }
  return {
    id, manifest, standIn, words: continuumAtlasMetaWords(words), types: uploadedAtlas.types, atlas: uploadedAtlas,
    rig: uniform(`crew continuum ${id} rig`, crewContinuumRig(manifest, restPlacesData, eyeCenters)), wear: uniform(`crew continuum ${id} wear`, crewContinuumWear(manifest, headMetrics)),
    restPlacesBuf: uniform(`crew continuum ${id} restPlaces`, restPlacesData),
    texture, albedo: texture.createView(),
    sampler: device.createSampler({ label: `crew continuum ${id} picture`, magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', maxAnisotropy: 8 }),
    triangles: manifest.source.triangles,
    mobile: paths === CREW_CONTINUUM_MOBILE_ASSETS[id],
  };
}

const crewContinuumBodyCache = new WeakMap();
// A body on this device, fetched once. Resolves when it is wholly on the GPU. A body that is not baked rejects, naming
// its missing files: nothing stands in for it.
export function loadCrewContinuumBody(device, id, { fetchAsset = fetch, mobile, verifySha256, progressive = true } = {}) {
  let bodies = crewContinuumBodyCache.get(device);
  if (!bodies) crewContinuumBodyCache.set(device, (bodies = new Map()));
  const fullPath = CREW_CONTINUUM_ASSETS[id]?.['atlas.bin.gz'];
  const progressiveBody = mobile === undefined && progressive && !crewContinuumIsMobile(device)
    && Boolean(CREW_CONTINUUM_MOBILE_ASSETS[id]) && continuumShouldProgressiveUpgrade(device, fullPath);
  const useMobile = progressiveBody ? true : crewContinuumIsMobile(device, mobile);
  const key = `${id}:${useMobile ? 'm' : 'd'}`;
  if (!bodies.has(key)) {
    const pending = openCrewContinuumBody(device, id, fetchAsset, { mobile: useMobile, verifySha256 });
    pending.catch(() => { if (bodies.get(key) === pending) bodies.delete(key); });
    bodies.set(key, pending);
  }
  const result = bodies.get(key);
  if (!progressiveBody) return result;
  return result.then((body) => ({
    ...body,
    upgradeFull: () => loadCrewContinuumBody(device, id, { fetchAsset, mobile: false, verifySha256, progressive: false }),
  }));
}
// Several bodies on this device. Those not baked fail the load together, in one error that names every missing file.
export async function loadCrewContinuumBodies(device, ids, options) {
  const settled = await Promise.allSettled(ids.map((id) => loadCrewContinuumBody(device, id, options)));
  const failed = settled.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (!failed.length) return settled.map((r) => r.value);
  const other = failed.find((error) => !error?.missing);
  if (other) throw other;
  throw crewContinuumMissingError([...new Set(failed.flatMap((error) => error.missing))]);
}

function crewContinuumRecordAssetError(asset, error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[crew-continuum] Failed to load ${asset}: ${message}`, error);
  if (typeof globalThis !== 'undefined') {
    (globalThis.__waterworldAssetErrors ??= []).push({ asset, message, error });
  }
  return { value: null, error };
}

// Every program people are stood, cut and drawn with, once a device and target: the one cut's programs, the crew's
// view of them, the stand afloat and ashore, and (by whoever has the water's optics) the capture under water.
export function requestCrewContinuumPipelines({ device, shader, format = 'rgba16float', samples = 4, waterOptics = null, fetchAsset = typeof fetch === 'function' ? fetch : null }) {
  const stand = (ground) => requestOnce(device, `crew continuum stand${ground ? ' ashore' : ''}`, async () => device.createComputePipelineAsync({
    label: `crew continuum stand${ground ? ' ashore' : ''}`, layout: 'auto',
    compute: { module: await shader(crewContinuumStandWGSL(ground), `crew continuum stand${ground ? ' ashore' : ''}`), entryPoint: 'crewContinuumStand' },
  }));
  const hairStand = requestOnce(device, 'crew continuum hair stand', async () => device.createComputePipelineAsync({
    label: 'crew continuum hair stand', layout: 'auto',
    compute: { module: await shader(crewContinuumHairStandWGSL(), 'crew continuum hair stand'), entryPoint: 'crewContinuumHairStand' },
  }));
  const garmentStand = requestOnce(device, 'crew continuum garment stand', async () => device.createComputePipelineAsync({
    label: 'crew continuum garment stand', layout: 'auto',
    compute: { module: await shader(crewContinuumGarmentStandWGSL(), 'crew continuum garment stand'), entryPoint: 'crewContinuumGarmentStand' },
  }));
  const skeletonStand = requestOnce(device, 'human skeleton 206 stand', async () => device.createComputePipelineAsync({
    label: 'human skeleton 206 stand', layout: 'auto',
    compute: { module: await shader(humanSkeleton206StandWGSL(), 'human skeleton 206 stand'), entryPoint: 'humanSkeleton206Stand' },
  }));
  const mobileDeferredSkeleton = isContinuumDeviceMobile(device) && crewSkeletonMode === HUMAN_SKELETON_MODE.INTERNAL;
  const loadAux = (asset, promise) => promise
    .then((value) => ({ value, error: null }))
    .catch((error) => crewContinuumRecordAssetError(asset, error));
  return Promise.all([
    requestContinuumPrograms({ device, shader, shadowFormat: LAND_SHADOW_FORMAT }),
    requestContinuumView({ device, shader, material: CREW_CONTINUUM_MATERIAL, format, samples }),
    waterOptics ? requestOnce(device, `crew continuum capture ${format} ${samples}`, () => requestContinuumCapture(waterOptics, CREW_CONTINUUM_MATERIAL)) : null,
    stand(false), stand(true),
    requestContinuumView({ device, shader, material: HAIR_CONTINUUM_MATERIAL, format, samples }),
    waterOptics ? requestOnce(device, `hair continuum capture ${format} ${samples}`, () => requestContinuumCapture(waterOptics, HAIR_CONTINUUM_MATERIAL)) : null,
    hairStand,
    fetchAsset ? loadAux('hair continuum', loadHairContinuum(device, { fetchAsset })) : { value: null, error: null },
    garmentStand,
    requestContinuumView({ device, shader, material: SKELETON_CONTINUUM_MATERIAL, format, samples }),
    waterOptics ? requestOnce(device, `skeleton continuum capture ${format} ${samples}`, () => requestContinuumCapture(waterOptics, SKELETON_CONTINUUM_MATERIAL)) : null,
    skeletonStand,
    (fetchAsset && !mobileDeferredSkeleton)
      ? loadAux('human skeleton 206 continuum', loadSkeletonContinuum(device, { fetchAsset }))
      : { value: null, error: null },
  ]).then(([
    programs, view, capture, afloat, ashore, hairView, hairCapture, hairStandPipe, hairRes, garmentStandPipe,
    skeletonView, skeletonCapture, skeletonStandPipe, skelRes,
  ]) => {
    const out = {
      programs, view, capture, stand: { afloat, ashore },
      hair: hairRes.value, hairError: hairRes.error, hairView, hairCapture, hairStand: hairStandPipe,
      // Garments are fetched by each batch when the cold first dresses its people (createCrewContinuumBatch).
      garmentStand: garmentStandPipe,
      // Full 206-bone BodyParts3D medical skeleton continuum attached inside every living person (zero GPU triangles
      // when occluded; lazily fetched on mobile when Anatomy / Día de los Muertos is toggled to preserve Jetsam headroom).
      skeleton: skelRes.value, skeletonError: skelRes.error, skeletonView, skeletonCapture, skeletonStand: skeletonStandPipe,
      fetchAsset,
      ensureSkeleton() {
        if (out.skeleton) return Promise.resolve(out.skeleton);
        if (!fetchAsset) return Promise.resolve(null);
        return loadAux('human skeleton 206 continuum', loadSkeletonContinuum(device, { fetchAsset })).then((res) => {
          out.skeleton = res.value;
          out.skeletonError = res.error;
          return res.value;
        });
      },
    };
    return out;
  });
}

// The pass that poses people placed on the GPU (crewContinuumPoseWGSL), once a device.
export function requestCrewContinuumPose({ device, shader }) {
  return requestOnce(device, 'crew continuum pose', async () => device.createComputePipelineAsync({
    label: 'crew continuum pose', layout: 'auto', compute: { module: await shader(crewContinuumPoseWGSL(), 'crew continuum pose'), entryPoint: 'crewContinuumPose' },
  }));
}
// Where each joint of a rig stands at rest, in its bind space: what each inverse bind matrix undoes (vec4 a joint).
// The pose pass blends each joint about its own, and draws a parted limb in to its stump there.
export function crewContinuumRestPlaces(animator) {
  const places = new Float32Array(CREW_JOINT_COUNT * 4);
  for (let j = 0; j < CREW_JOINT_COUNT; j++) {
    const m = animator.inverseBinds.subarray(j * 16, j * 16 + 16);
    const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C || 1;
    const inverse = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
    const t = [-m[12], -m[13], -m[14]];
    for (let r = 0; r < 3; r++) places[j * 4 + r] = inverse[r * 3] * t[0] + inverse[r * 3 + 1] * t[1] + inverse[r * 3 + 2] * t[2];
    places[j * 4 + 3] = 1;
  }
  return places;
}
// The frame people a GPU pass places in the world are drawn in. The shaders they share with sailors place a body in a
// ship's frame and look it up for gun flashes; for these that frame is the world's own, and no gun flashes.
export function createCrewContinuumWorldHull(device, label = 'crew continuum world frame') {
  const data = new Float32Array(52);
  data.set([1, 0, 0, 1], 0); data.set([0, 1, 0, 0], 4); data.set([0, 0, -1, 0], 8); data.set([3.6, 12, 1, 1], 12);
  const hull = device.createBuffer({ label, size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(hull, 0, data);
  return hull;
}
// One run of placed people posed into a joint and actor buffer from `first` on, each with their batch's orders.
//   placed    the CrewPlaced records, indexed by slot as the joints are
//   palettes  the clips' skin matrices, CREW_JOINT_COUNT a frame; looks the CrewLook table; rest a body's rest places
//   counted   { buffer, offset } of the indirect dispatch (count, 1, 1) the placing pass wrote
export function createCrewContinuumPoser({ device, pipeline, placed, palettes, looks, rest, joints, actors, orders, first = 0, counted }) {
  const run = device.createBuffer({ label: 'crew continuum pose run', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(run, 0, new Uint32Array([first, 0, 0, 0]));
  const group = device.createBindGroup({
    label: 'crew continuum pose', layout: pipeline.getBindGroupLayout(0),
    entries: [placed, palettes, looks, rest, joints, actors, orders, run].map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  return {
    // In a compute pass, after the placing pass and before the batch's stand.
    encode(pass) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroupsIndirect(counted.buffer, counted.offset);
    },
    destroy() { run.destroy(); },
  };
}

// Default 1-record zeroed genome buffer (meta.x == 0 -> crewContinuumStand falls back to humanGenomeSynthesize).
const crewDefaultGenomes = new WeakMap();
function crewDefaultGenomesBuffer(device) {
  let buf = crewDefaultGenomes.get(device);
  if (!buf) {
    buf = device.createBuffer({ label: 'crew continuum default genomes', size: HUMAN_GENOME_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, new Uint32Array(HUMAN_GENOME_WORDS));
    crewDefaultGenomes.set(device, buf);
  }
  return buf;
}

// One batch: people `first`..`first + capacity` of a joint and actor buffer, all wearing `body`, one scene of the cut.
//   frame, hull, bones, actor   the crew's own buffers (the stand's, and the material's group 0)
//   main                        the crew's group-0 resources for drawing, in binding order (bindings 13 and 14 as entries)
//   shadows                     the shadow set: its `uniform` and `bind(pipeline)` for the lighting group
//   counted                     for people a GPU pass keeps: { buffer, offset } of the indirect dispatch (count, 1, 1)
//                               that says how many there are; the orders are then the pose pass's to write
//   ground                      they stand on the land, on the ground the land draws; else `sea`: they are afloat
//   genomes                     optional storage buffer of 64-byte HumanGenomePacked records indexed by identity/slot
//   sex                         optional 'male' | 'female' override for hair/beard grooming when wearing a shared body
export function createCrewContinuumBatch({ device, pipelines: P, body, capacity, first = 0, samples = 4, frame, hull, bones, actor, main, shadows, counted = null, ground = false, sea = !ground, genomes = null, sex = null }) {
  const B = GPUBufferUsage;
  const retireLater = (resource) => {
    if (!resource) return;
    if (typeof device.queue?.onSubmittedWorkDone === 'function') device.queue.onSubmittedWorkDone().then(() => resource.destroy(), () => {});
    else resource.destroy();
  };
  let activeBody = body;
  let scene = createContinuumScene({
    device, atlas: activeBody.atlas, programs: P.programs, capacity, room: continuumRoom(activeBody.types, [capacity]).room, view: P.view, poseRoom: capacity * CREW_CONTINUUM_POSE_VEC4S,
    frame, shadowUniform: shadows.uniform, samples, label: `crew ${activeBody.id}`, profile: 'people',
  });
  const orders = device.createBuffer({ label: `crew continuum ${activeBody.id} orders`, size: Math.max(16, capacity * 4), usage: B.STORAGE | B.COPY_DST });
  device.queue.writeBuffer(orders, 0, new Uint32Array(Math.max(4, capacity)));
  const run = device.createBuffer({ label: `crew continuum ${activeBody.id} stand`, size: 16, usage: B.UNIFORM | B.COPY_DST });
  const orderWords = new Uint32Array(Math.max(4, capacity)), runWords = new Uint32Array(4);
  let activeGenomes = genomes ?? crewDefaultGenomesBuffer(device);
  const stand = ground ? P.stand.ashore : P.stand.afloat;
  const buildStandGroup = (b, s) => device.createBindGroup({
    label: `crew continuum ${b.id} stand`, layout: stand.getBindGroupLayout(0),
    entries: [
      // Afloat, the stand reads nothing of the frame: the eye's place never decides who is drawn.
      ...[frame, hull, bones, actor, orders, run, s.records, s.poses, b.rig, counted?.buffer ?? orders].map((buffer, binding) => ({ binding, resource: { buffer } }))
        .filter(({ binding }) => ground || binding > 0),
      ...(ground ? [{ binding: 10, resource: continuumGroundView(device) }] : []),
      { binding: 11, resource: { buffer: crewFaceUniform(device) } },
      { binding: 12, resource: { buffer: activeGenomes } },
    ],
  });
  let standGroup = buildStandGroup(activeBody, scene);
  const skinDetail = getSkinDetailTexture(device);
  // The material's group 0: the crew's own, then the body's picture, its sampler, wear, and dermal pore detail map.
  const bodyEntries = (b) => [...main, { binding: 15, resource: b.albedo }, { binding: 16, resource: b.sampler }, { binding: 17, resource: { buffer: b.wear } }, { binding: 18, resource: skinDetail.view }, { binding: 19, resource: skinDetail.sampler }]
    .map((resource, binding) => (resource?.resource !== undefined && resource?.binding !== undefined ? resource : { binding, resource }));
  const hairEntries = main.map((resource, binding) => (resource?.resource !== undefined && resource?.binding !== undefined ? resource : { binding, resource }));
  let view = null, under;
  const viewGroups = () => (view ??= [device.createBindGroup({ label: `crew continuum ${activeBody.id}`, layout: P.view.pipeline.getBindGroupLayout(0), entries: bodyEntries(activeBody) }), shadows.bind(P.view.pipeline)]);
  const capture = () => (under === undefined ? (under = continuumCaptureDraw(P.capture, bodyEntries(activeBody), shadows)) : under);

  let count = 0, armed = false, destroyed = false, batchCanSubmerge = true, batchSkeletonActive = false;
  let bodyUpgradeTimer = null, hairUpgradeTimer = null;

  // Paired algorithmic strand hair & beard scene sharing `scene.poses`.
  let activeHair = P.hair ?? null;
  let hairScene = null, hairInfo = null, hairStandGroup = null, hairView = null, hairUnder;
  const hairInfoWords = new Uint32Array(12), hairInfoFloats = new Float32Array(hairInfoWords.buffer);
  const attachHairScene = (hairPack) => {
    if (!hairPack || !P.hairView || !P.hairStand) return;
    if (hairPack.atlas.pages.length !== P.programs.paging.pages) return;
    const hairCapacity = Math.max(3, capacity * 3);
    const perType = Math.max(1, Math.ceil(capacity * 0.35));
    const hairRoom = continuumRoom(hairPack.types, Array(hairPack.types.length).fill(perType)).room;
    const nextHair = createContinuumScene({
      device, atlas: hairPack.atlas, programs: P.programs, capacity: hairCapacity, room: hairRoom, view: P.hairView,
      poses: scene.poses, frame, shadowUniform: shadows.uniform, samples, label: `hair ${activeBody.id}`, profile: 'hair',
    });
    if (!hairInfo) {
      const bodyIsFemale = HAIR_BODY_ANCHORS[activeBody.id]
        ? HAIR_BODY_ANCHORS[activeBody.id].sex === 'female'
        : activeBody.manifest?.sex === 'female';
      const hairShifts = hairContinuumShiftsFor(activeBody.id, bodyIsFemale);
      // Preserve physical body mesh sex in beardShift.w (+1 female, -1 male) so crewContinuumHairStand
      // distinguishes batch grooming sex (scalpShift.w) from the physical skull height for cross-sex lift/drop.
      hairShifts[7] = bodyIsFemale ? 1 : -1;
      if (sex === 'female') hairShifts[3] = 1;
      else if (sex === 'male') hairShifts[3] = 0;
      hairInfoFloats.set(hairShifts, 0);
      const [scalpFitWord, beardFitWord] = hairContinuumFitWordsFor(activeBody.id);
      hairInfoWords[9] = scalpFitWord >>> 0;
      hairInfoWords[10] = beardFitWord >>> 0;
      hairInfo = device.createBuffer({ label: `hair continuum ${activeBody.id} info`, size: 48, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(hairInfo, 0, hairInfoWords);
    }
    if (count > 0) {
      hairInfoWords[8] = count >>> 0;
      device.queue.writeBuffer(hairInfo, 32, hairInfoWords, 8, 4);
      nextHair.setCount(count * 3);
    }
    const prevHair = hairScene;
    activeHair = hairPack;
    hairScene = nextHair;
    hairStandGroup = device.createBindGroup({
      label: `hair continuum ${activeBody.id} stand`,
      layout: P.hairStand.getBindGroupLayout(0),
      entries: [scene.records, scene.poses, actor, hairInfo, hairScene.records].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    if (prevHair) retireLater(prevHair);
  };
  if (activeHair && P.hairView && P.hairStand) attachHairScene(activeHair);
  const hairViewGroups = () => (hairView ??= [
    device.createBindGroup({ label: `hair continuum ${body.id}`, layout: P.hairView.pipeline.getBindGroupLayout(0), entries: hairEntries }),
    shadows.bind(P.hairView.pipeline),
  ]);
  const hairCapture = () => (hairUnder === undefined ? (hairUnder = continuumCaptureDraw(P.hairCapture, hairEntries, shadows)) : hairUnder);

  // The garment this body's people put on in the cold, a scene of its own posed by their joints (crewContinuumGarmentStand).
  // It is fetched the first time the cold dresses anyone here, and drawn from the frame it is wholly on the GPU.
  const wardrobe = crewContinuumGarmentFor(body.id);
  const garmentRunWords = new Uint32Array(4), garmentRunFloats = new Float32Array(garmentRunWords.buffer);
  const garmentSeed = wardrobe ? [...wardrobe.id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 2166136261) : 0;
  let garment = null, garmentScene = null, garmentRun = null, garmentStandGroup = null, garmentView = null, garmentUnder, garmentAsked = false, garmentCount = 0;
  const attachGarment = (worn) => {
    if (destroyed) return;
    garment = worn;
    garmentScene = createContinuumScene({
      device, atlas: worn.atlas, programs: P.programs, capacity, room: continuumRoom(worn.types, [capacity]).room, view: P.view,
      poseRoom: capacity * CREW_CONTINUUM_POSE_VEC4S, frame, shadowUniform: shadows.uniform, samples, label: `garment ${worn.id}`, profile: 'people',
    });
    garmentRun = device.createBuffer({ label: `crew continuum ${worn.id} run`, size: 16, usage: B.UNIFORM | B.COPY_DST });
    garmentStandGroup = device.createBindGroup({
      label: `crew continuum ${worn.id} stand`, layout: P.garmentStand.getBindGroupLayout(0),
      entries: [scene.records, scene.poses, garmentScene.poses, worn.rig, garmentRun, garmentScene.records, activeBody.rig].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  };
  const garmentEntries = () => [...main, { binding: 15, resource: garment.albedo }, { binding: 16, resource: garment.sampler }, { binding: 17, resource: { buffer: garment.wear } }, { binding: 18, resource: skinDetail.view }, { binding: 19, resource: skinDetail.sampler }]
    .map((resource, binding) => (resource?.resource !== undefined && resource?.binding !== undefined ? resource : { binding, resource }));
  const garmentViewGroups = () => (garmentView ??= [device.createBindGroup({ label: `crew continuum ${garment.id}`, layout: P.view.pipeline.getBindGroupLayout(0), entries: garmentEntries() }), shadows.bind(P.view.pipeline)]);
  const garmentCapture = () => (garmentUnder === undefined ? (garmentUnder = continuumCaptureDraw(P.capture, garmentEntries(), shadows)) : garmentUnder);

  // Paired 206-bone BodyParts3D medical skeleton continuum nested inside every person (0 draw triangles when occluded;
  // lazily loaded & attached on mobile when Anatomy / Día de los Muertos mode is enabled).
  let activeSkeleton = P.skeleton ?? null;
  let skeletonScene = null, skeletonRun = null, skeletonStandGroup = null, skeletonView = null, skeletonUnder, skeletonAsked = false;
  const skeletonRunWords = new Uint32Array(4);
  const bindSkeletonStand = (srcScene, srcBody = activeBody) => {
    if (!activeSkeleton || !skeletonScene || !P.skeletonStand) return;
    skeletonStandGroup = device.createBindGroup({
      label: `human skeleton 206 ${srcBody.id} stand`,
      layout: P.skeletonStand.getBindGroupLayout(0),
      entries: [
        frame, srcScene.records, srcScene.poses, activeSkeleton.rig,
        skeletonRun, crewFaceUniform(device), skeletonScene.records, skeletonScene.poses,
        srcBody.restPlacesBuf,
      ].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  };
  const attachSkeleton = (skelPack) => {
    if (destroyed || skeletonScene || !skelPack || !P.skeletonView || !P.skeletonStand) return;
    if (skelPack.atlas.pages.length !== P.programs.paging.pages) return;
    activeSkeleton = skelPack;
    skeletonScene = createContinuumScene({
      device, atlas: activeSkeleton.atlas, programs: P.programs, capacity,
      room: continuumRoom(activeSkeleton.types, [capacity]).room, view: P.skeletonView,
      poseRoom: capacity * HUMAN_SKELETON_POSE_VEC4S, frame, shadowUniform: shadows.uniform, samples,
      label: `skeleton206 ${activeBody.id}`, profile: 'people',
    });
    skeletonRun = device.createBuffer({ label: `skeleton206 ${activeBody.id} run`, size: 16, usage: B.UNIFORM | B.COPY_DST });
    bindSkeletonStand(scene);
    if (count > 0) {
      skeletonRunWords[0] = count >>> 0;
      skeletonRunWords[1] = (sea ? 2 : 0) >>> 0;
      device.queue.writeBuffer(skeletonRun, 0, skeletonRunWords);
      skeletonScene.setCount(count);
    }
  };
  const wakeSkeleton = () => {
    if (destroyed || skeletonScene || skeletonAsked) return;
    if (P.skeleton) { attachSkeleton(P.skeleton); return; }
    if (typeof P.ensureSkeleton === 'function') {
      skeletonAsked = true;
      P.ensureSkeleton().then((skel) => { if (skel) attachSkeleton(skel); }).catch(() => { skeletonAsked = false; });
    }
  };
  if (activeSkeleton) {
    attachSkeleton(activeSkeleton);
  } else if (crewSkeletonMode > HUMAN_SKELETON_MODE.INTERNAL) {
    wakeSkeleton();
  } else if (typeof P.ensureSkeleton === 'function') {
    crewSkeletonWatchers.add(wakeSkeleton);
  }
  const skeletonEntries = () => [...main, { binding: 15, resource: activeSkeleton.albedo }, { binding: 16, resource: activeSkeleton.sampler }, { binding: 17, resource: activeSkeleton.detail }]
    .map((resource, binding) => (resource?.resource !== undefined && resource?.binding !== undefined ? resource : { binding, resource }));
  const skeletonViewGroups = () => (skeletonView ??= [device.createBindGroup({ label: `skeleton206 ${activeBody.id}`, layout: P.skeletonView.pipeline.getBindGroupLayout(0), entries: skeletonEntries() }), shadows.bind(P.skeletonView.pipeline)]);
  const skeletonCapture = () => (skeletonUnder === undefined ? (skeletonUnder = continuumCaptureDraw(P.skeletonCapture, skeletonEntries(), shadows)) : skeletonUnder);

  if (activeBody.mobile && typeof activeBody.upgradeFull === 'function') {
    bodyUpgradeTimer = setTimeout(() => {
      bodyUpgradeTimer = null;
      if (destroyed) return;
      activeBody.upgradeFull().then((fullBody) => {
        if (destroyed || !fullBody || fullBody.atlas.pages.length !== P.programs.paging.pages) return;
        const nextScene = createContinuumScene({
          device, atlas: fullBody.atlas, programs: P.programs, capacity, room: continuumRoom(fullBody.types, [capacity]).room, view: P.view, poseRoom: capacity * CREW_CONTINUUM_POSE_VEC4S,
          frame, shadowUniform: shadows.uniform, samples, label: `crew ${fullBody.id}`, profile: 'people',
        });
        nextScene.setCount(count);
        const prevScene = scene;
        activeBody = fullBody;
        scene = nextScene;
        standGroup = buildStandGroup(fullBody, nextScene);
        view = null;
        under = undefined;
        if (activeHair && P.hairView && P.hairStand) attachHairScene(activeHair);
        if (garment && garmentScene && P.garmentStand) {
          garmentStandGroup = device.createBindGroup({
            label: `crew continuum ${garment.id} stand`, layout: P.garmentStand.getBindGroupLayout(0),
            entries: [scene.records, scene.poses, garmentScene.poses, garment.rig, garmentRun, garmentScene.records, activeBody.rig].map((buffer, binding) => ({ binding, resource: { buffer } })),
          });
        }
        if (skeletonScene) bindSkeletonStand(nextScene, fullBody);
        retireLater(prevScene);
      }).catch(() => {});
    }, 1500);
  }
  if (activeHair?.mobile && typeof activeHair.upgradeFull === 'function') {
    hairUpgradeTimer = setTimeout(() => {
      hairUpgradeTimer = null;
      if (destroyed) return;
      activeHair.upgradeFull().then((fullHair) => {
        if (destroyed || !fullHair) return;
        attachHairScene(fullHair);
      }).catch(() => {});
    }, 1800);
  }
  return {
    get body() { return activeBody; },
    get scene() { return scene; },
    get hairScene() { return hairScene; },
    get skeletonScene() { return skeletonScene; },
    orders,
    get count() { return count; },
    setGenomes(nextGenomes = null) {
      const target = nextGenomes ?? crewDefaultGenomesBuffer(device);
      if (target === activeGenomes) return;
      activeGenomes = target;
      standGroup = buildStandGroup(activeBody, scene);
    },
    // Before the frame's passes: who is drawn, with what orders. `at` moves the batch's first slot, where a garrison's
    // captains follow however many soldiers a port has. A counted batch is given how many it may hold (a number), and
    // the GPU says how many there are.
    update(people, orderOf = () => 0, castShadows = true, at = first) {
      count = Math.min(typeof people === 'number' ? people : people.length, capacity);
      let anySubmerge = !Array.isArray(people);
      let anySevered = false;
      if (!counted) {
        for (let i = 0; i < count; i++) {
          const p = people[i];
          orderWords[i] = orderOf(p, i) >>> 0;
          if (!anySubmerge && (!p || typeof p !== 'object' || p.overboard || p.aloftFall || (!p.transform && !p.position))) {
            anySubmerge = true;
          }
          if (!anySevered && p && typeof p === 'object' && (p.severed || p.dismembered || p.severedLimb || p.amputated || (p.wounds && p.wounds.length > 0))) {
            anySevered = true;
          }
        }
      }
      batchCanSubmerge = sea && anySubmerge;
      batchSkeletonActive = Boolean(skeletonScene) && (crewSkeletonMode > HUMAN_SKELETON_MODE.INTERNAL || anySevered);
      const share = wardrobe ? crewContinuumGarmentShare(wardrobe.kind, crewContinuumAirC) : 0;
      if (share > 0 && !garmentAsked && P.garmentStand) {
        garmentAsked = true;
        loadCrewContinuumBody(device, wardrobe.id, { fetchAsset: P.fetchAsset ?? fetch }).then(attachGarment, (error) => crewContinuumRecordAssetError(`crew garment ${wardrobe.id}`, error));
      }
      garmentCount = garmentScene && share > 0 ? count : 0;
      // Enable smooth watertight GPU under-cloth body inset whenever an outer cold-weather garment wraps the whole batch.
      const clothedFlag = (garmentCount > 0 && share >= 0.92) ? CREW_STAND_FLAG_CLOTHED : 0;
      if (count && !counted) device.queue.writeBuffer(orders, 0, orderWords, 0, Math.max(4, count));
      runWords.set([at, count, counted ? counted.offset / 4 : 0, (counted ? 1 : 0) | (sea ? 2 : 0) | clothedFlag]);
      device.queue.writeBuffer(run, 0, runWords);
      scene.setCount(count);
      scene.setShadows(castShadows);
      if (hairScene) {
        hairInfoWords[8] = count >>> 0;
        device.queue.writeBuffer(hairInfo, 32, hairInfoWords, 8, 4);
        hairScene.setCount(count * 3);
        hairScene.setShadows(castShadows);
      }
      if (garmentScene) {
        garmentRunWords[0] = garmentCount; garmentRunFloats[1] = share; garmentRunWords[2] = garmentSeed;
        device.queue.writeBuffer(garmentRun, 0, garmentRunWords);
        garmentScene.setCount(garmentCount);
        // The opaque wearer body underneath already casts the full human silhouette into the shadow map;
        // skipping redundant outer-cloak shadow casting avoids doubling skinned shadow triangles in cold climates.
        garmentScene.setShadows(false);
      }
      if (batchSkeletonActive) {
        skeletonRunWords[0] = count >>> 0;
        skeletonRunWords[1] = (sea ? 2 : 0) >>> 0;
        device.queue.writeBuffer(skeletonRun, 0, skeletonRunWords);
        skeletonScene.setCount(count);
        skeletonScene.setShadows(castShadows);
      }
      armed = true;
    },
    // In a compute pass, after every joint of the batch is final for the frame: each person stood, then the one cut.
    encodeSelect(pass) {
      if (!armed) return;
      armed = false;
      if (count) {
        pass.setPipeline(stand);
        pass.setBindGroup(0, standGroup);
        pass.dispatchWorkgroups(count);
        if (hairScene) {
          pass.setPipeline(P.hairStand);
          pass.setBindGroup(0, hairStandGroup);
          pass.dispatchWorkgroups(Math.ceil(count / 64));
        }
        if (garmentCount) {
          pass.setPipeline(P.garmentStand);
          pass.setBindGroup(0, garmentStandGroup);
          pass.dispatchWorkgroups(garmentCount);
        }
        if (batchSkeletonActive && skeletonStandGroup) {
          pass.setPipeline(P.skeletonStand);
          pass.setBindGroup(0, skeletonStandGroup);
          pass.dispatchWorkgroups(count);
        }
      }
      scene.encode(pass);
      if (hairScene) hairScene.encode(pass);
      if (garmentScene) garmentScene.encode(pass);
      if (batchSkeletonActive) skeletonScene.encode(pass);
    },
    drawOpaque(pass) {
      if (!count) return;
      scene.draw(pass, ...viewGroups());
      if (hairScene) hairScene.draw(pass, ...hairViewGroups());
      if (garmentCount) garmentScene.draw(pass, ...garmentViewGroups());
      if (batchSkeletonActive) skeletonScene.draw(pass, ...skeletonViewGroups());
    },
    drawShadow(pass) {
      if (!count) return;
      scene.drawShadow(pass);
      if (hairScene) hairScene.drawShadow(pass);
      if (batchSkeletonActive) skeletonScene.drawShadow(pass);
    },
    // Under water, single-sampled, through the water's own capture.
    // Dry-deck crews (none overboard/aloftFall) and ashore batches (!sea) stand clear of submerged refraction (!above),
    // saving 340k+ skinned triangles & ~95M per-vertex 93-joint loop iterations/frame in Submerged geometry while still
    // capturing overboard swimmers, sinking/awash hands, and above-water Snell's-window silhouettes (`above = true`).
    drawSubmerged(pass, above = false) {
      if (!count) return;
      if (!above && !batchCanSubmerge) return;
      capture()?.draw(pass, [scene], above);
      if (skeletonScene && crewSkeletonMode > HUMAN_SKELETON_MODE.INTERNAL) {
        skeletonCapture()?.draw(pass, [skeletonScene], above);
      }
    },
    // For the continuum census: the one cut's triangle counts, with how many people the batch stands (for a counted
    // batch, how many it may hold).
    continuumDraws() {
      if (!count) return [];
      const bodyDraws = scene.continuumDraws().map((draw) => ({ ...draw, people: count }));
      const strandDraws = hairScene ? hairScene.continuumDraws().map((draw) => ({ ...draw, hair: true, people: count })) : [];
      const garmentDraws = garmentCount ? garmentScene.continuumDraws().map((draw) => ({ ...draw, garment: garment.id, people: count })) : [];
      const skelDraws = skeletonScene ? skeletonScene.continuumDraws().map((draw) => ({ ...draw, skeleton: true, people: count })) : [];
      return [...bodyDraws, ...strandDraws, ...garmentDraws, ...skelDraws];
    },
    // The garment this batch's people put on in the cold, and how many may wear it this frame (for tests and the census).
    get garment() { return garment; },
    get garmentCount() { return garmentCount; },
    destroy() {
      destroyed = true;
      crewSkeletonWatchers.delete(wakeSkeleton);
      if (bodyUpgradeTimer !== null) { clearTimeout(bodyUpgradeTimer); bodyUpgradeTimer = null; }
      if (hairUpgradeTimer !== null) { clearTimeout(hairUpgradeTimer); hairUpgradeTimer = null; }
      for (const resource of [orders, run, hairInfo, garmentRun, skeletonRun]) resource?.destroy();
      scene.destroy();
      hairScene?.destroy();
      garmentScene?.destroy();
      skeletonScene?.destroy();
    },
  };
}
