// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 206-Bone BodyParts3D v4.0 Human Osteology in the One Continuum (AGENTS.md rules 1-3).
// Built offline by scripts/build-human-skeleton-206.py + scripts/prepare-skeleton-continuum.mjs from CC BY 4.0
// BodyParts3D v4.0 MRI reconstructions and Nano Banana 3 cortical-bone PBR maps. Every person (crew & townsfolk)
// carries this full 202-macroscopic-bone (+ 6 middle-ear ossicles = 206 classical bones) internal skeleton sharing
// their live GPU kinematic driver + diploid genome phenotype, with zero-cost compute culling (0 triangles drawn
// when occluded outside near-clip / anatomy inspection / Día de los Muertos / battle wound reveal).
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, continuumAtlasMetaWords, loadContinuumAtlas,
} from './continuum-format.js';
import { CONTINUUM_NEVER } from './continuum-format.js';
import { isContinuumDeviceMobile, uploadContinuumAtlas } from './continuum-scene.js';
import {
  HUMAN_BONE_COUNT, HUMAN_MACROSCOPIC_BONE_COUNT, HUMAN_PERMANENT_TEETH_COUNT, HUMAN_SKELETON_CLASSICAL_BONES,
} from './human-skeleton-206.js';

export const SKELETON_CONTINUUM_FORMAT = 'waterworld.human-skeleton-206';
export const SKELETON_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;

// Spelled out literally so build.mjs discovers, hashes, and publishes every skeleton asset to docs/.
export const SKELETON_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/crew/skeleton-continuum/manifest.json',
  'atlas.bin.gz': 'assets/crew/skeleton-continuum/atlas.bin.gz',
  'bone-albedo.jpg': 'assets/crew/skeleton-continuum/bone-albedo.jpg',
  'bone-detail.webp': 'assets/crew/skeleton-continuum/bone-detail.webp',
});

// Per-bone GPU metadata layout: 3 vec4f per bone = 48 bytes/bone * 202 bones = 9,696 bytes (~9.5 KB) read-only storage buffer:
//   [b*3 + 0]: (pivotX, pivotY, pivotZ, radius)
//   [b*3 + 1]: (centerX, centerY, centerZ, param)
//   [b*3 + 2]: bitcast<f32>(u32): (parentPlus1, driverSlot, motionClass, sideEncoded | (pieceIndex << 8))
export const SKELETON_RIG_VEC4S_PER_BONE = 3;
export const SKELETON_RIG_VEC4S = 1 + HUMAN_BONE_COUNT * SKELETON_RIG_VEC4S_PER_BONE;

export function validateSkeletonContinuumManifest(manifest) {
  if (manifest?.format !== SKELETON_CONTINUUM_FORMAT || manifest.version !== SKELETON_CONTINUUM_VERSION) {
    throw Error('Invalid skeleton continuum manifest: rebake with `node scripts/prepare-skeleton-continuum.mjs`');
  }
  const { atlas, types, rig } = manifest;
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4) {
    throw Error('Skeleton continuum atlas header is malformed');
  }
  if (!Array.isArray(types) || types.length !== 1) {
    throw Error('Skeleton continuum manifest expected 1 canonical 206-bone type');
  }
  const t = types[0];
  if (!(t.clusters?.count > 0) || !(t.chain?.baseTriangles >= 4) || !(t.chain?.steps >= 0 && t.chain.steps < CONTINUUM_NEVER)) {
    throw Error('Skeleton continuum type is incomplete');
  }
  if (
    rig?.classicalBones !== HUMAN_SKELETON_CLASSICAL_BONES
    || rig?.macroscopicBones !== HUMAN_MACROSCOPIC_BONE_COUNT
    || rig?.permanentTeeth !== HUMAN_PERMANENT_TEETH_COUNT
    || rig?.bones?.length !== HUMAN_BONE_COUNT
  ) {
    throw Error(`Skeleton continuum rig mismatch: expected ${HUMAN_MACROSCOPIC_BONE_COUNT} bones + ${HUMAN_PERMANENT_TEETH_COUNT} teeth (${HUMAN_BONE_COUNT} total joints)`);
  }
  return manifest;
}

export function packSkeletonRigTable(rig) {
  const words = new ArrayBuffer(SKELETON_RIG_VEC4S * 16);
  const f = new Float32Array(words);
  const u = new Uint32Array(words);
  f[0] = HUMAN_BONE_COUNT;
  f[1] = rig.slack ?? 0.04;
  f[2] = 0;
  f[3] = 0;
  for (let i = 0; i < HUMAN_BONE_COUNT; i++) {
    const b = rig.bones[i];
    const base = (1 + i * SKELETON_RIG_VEC4S_PER_BONE) * 4;
    f[base + 0] = b.pivot[0];
    f[base + 1] = b.pivot[1];
    f[base + 2] = b.pivot[2];
    f[base + 3] = b.radius;
    f[base + 4] = b.center[0];
    f[base + 5] = b.center[1];
    f[base + 6] = b.center[2];
    f[base + 7] = b.param ?? 0;
    u[base + 8] = (b.parent + 1) >>> 0; // 0 = root (sacrum), >0 => parent = val - 1
    u[base + 9] = b.driver >>> 0;
    u[base + 10] = b.motionClass >>> 0;
    const sideEnc = b.side > 0 ? 1 : (b.side < 0 ? 2 : 0);
    u[base + 11] = (sideEnc | ((b.pieceIndex & 255) << 8)) >>> 0;
  }
  return new Uint8Array(words);
}

const SKEL_SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});
function skelLinearToSrgbByte(lin) {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * (c ** (1 / 2.4)) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

function skelWriteAlignedMip(device, texture, mipLevel, width, height, rgba) {
  const unaligned = width * 4;
  const bytesPerRow = (unaligned + 255) & ~255;
  let src = rgba;
  if (bytesPerRow !== unaligned) {
    src = new Uint8Array(bytesPerRow * height);
    for (let y = 0; y < height; y++) {
      src.set(rgba.subarray(y * unaligned, y * unaligned + unaligned), y * bytesPerRow);
    }
  }
  device.queue.writeTexture({ texture, mipLevel }, src, { bytesPerRow, rowsPerImage: height }, [width, height, 1]);
}

async function decodeImageTexture(device, url, format, label, fetchAsset, mobileCap = 0) {
  const res = await fetchAsset(url);
  if (!res.ok) throw Error(`Failed to fetch ${label} (${url}): HTTP ${res.status}`);
  const blob = await res.blob();
  const opts = mobileCap > 0
    ? { colorSpaceConversion: 'none', resizeWidth: mobileCap, resizeHeight: mobileCap }
    : { colorSpaceConversion: 'none' };
  let bmp;
  try {
    bmp = await createImageBitmap(blob, opts);
  } catch {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  }
  const w0 = bmp.width, h0 = bmp.height;
  // Build complete hardware mipmap pyramid (linear sRGB box filter for albedo, Toksvig variance-preserving filter for detail!)
  const isSrgb = format.includes('srgb');
  let pixels = null;
  try {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(w0, h0)
      : (typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: w0, height: h0 }) : null);
    const ctx = canvas?.getContext?.('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(bmp, 0, 0, w0, h0);
      const id = ctx.getImageData(0, 0, w0, h0).data;
      pixels = new Uint8Array(id.buffer, id.byteOffset, id.byteLength);
    }
  } catch { pixels = null; }
  const mipLevelCount = pixels ? (Math.floor(Math.log2(Math.max(w0, h0))) + 1) : 1;
  const tex = device.createTexture({
    label,
    size: [w0, h0, 1],
    mipLevelCount,
    format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  if (!pixels) {
    device.queue.copyExternalImageToTexture({ source: bmp }, { texture: tex }, [w0, h0]);
    bmp.close?.();
    return tex;
  }
  bmp.close?.();
  let cur = pixels, w = w0, h = h0;
  skelWriteAlignedMip(device, tex, 0, w, h, cur);
  for (let mip = 1; mip < mipLevelCount; mip++) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(h - 1, y * 2), sy1 = Math.min(h - 1, sy0 + 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = Math.min(w - 1, x * 2), sx1 = Math.min(w - 1, sx0 + 1);
        const i00 = (sy0 * w + sx0) * 4, i10 = (sy0 * w + sx1) * 4;
        const i01 = (sy1 * w + sx0) * 4, i11 = (sy1 * w + sx1) * 4;
        const p = (y * nw + x) * 4;
        if (isSrgb) {
          next[p] = skelLinearToSrgbByte(0.25 * (SKEL_SRGB_TO_LINEAR[cur[i00]] + SKEL_SRGB_TO_LINEAR[cur[i10]] + SKEL_SRGB_TO_LINEAR[cur[i01]] + SKEL_SRGB_TO_LINEAR[cur[i11]]));
          next[p + 1] = skelLinearToSrgbByte(0.25 * (SKEL_SRGB_TO_LINEAR[cur[i00 + 1]] + SKEL_SRGB_TO_LINEAR[cur[i10 + 1]] + SKEL_SRGB_TO_LINEAR[cur[i01 + 1]] + SKEL_SRGB_TO_LINEAR[cur[i11 + 1]]));
          next[p + 2] = skelLinearToSrgbByte(0.25 * (SKEL_SRGB_TO_LINEAR[cur[i00 + 2]] + SKEL_SRGB_TO_LINEAR[cur[i10 + 2]] + SKEL_SRGB_TO_LINEAR[cur[i01 + 2]] + SKEL_SRGB_TO_LINEAR[cur[i11 + 2]]));
          next[p + 3] = 255;
        } else {
          // Normal (RGB) + roughness (A) with Toksvig normal-variance roughness preservation!
          let mx = 0, my = 0, mz = 0, mr = 0;
          for (const idx of [i00, i10, i01, i11]) {
            mx += (cur[idx] / 255) * 2 - 1;
            my += (cur[idx + 1] / 255) * 2 - 1;
            mz += Math.max(0.05, (cur[idx + 2] / 255) * 2 - 1);
            mr += cur[idx + 3] / 255;
          }
          mx *= 0.25; my *= 0.25; mz *= 0.25; mr *= 0.25;
          const mLen = Math.hypot(mx, my, mz);
          const invL = mLen > 1e-4 ? 1 / mLen : 1;
          const varR = Math.max(0, Math.min(0.24, (1 - Math.min(1, mLen)) * 1.8));
          const rOut = Math.min(1, Math.sqrt(mr * mr + varR));
          next[p] = Math.max(0, Math.min(255, Math.round((mx * invL * 0.5 + 0.5) * 255)));
          next[p + 1] = Math.max(0, Math.min(255, Math.round((my * invL * 0.5 + 0.5) * 255)));
          next[p + 2] = Math.max(0, Math.min(255, Math.round((mz * invL * 0.5 + 0.5) * 255)));
          next[p + 3] = Math.max(0, Math.min(255, Math.round(rOut * 255)));
        }
      }
    }
    skelWriteAlignedMip(device, tex, mip, nw, nh, next);
    cur = next; w = nw; h = nh;
  }
  return tex;
}

function makeFallbackTexture(device, rgba, format, label) {
  const tex = device.createTexture({
    label,
    size: [1, 1, 1],
    format,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1, 1]);
  return tex;
}

const skeletonContinuumCache = new WeakMap();

export function loadSkeletonContinuum(device, { fetchAsset = fetch, verifySha256 } = {}) {
  let pending = skeletonContinuumCache.get(device);
  if (!pending) {
    const wantVerify = verifySha256 !== false
      && !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('verifyAssets') === '0')
      && Boolean(globalThis.crypto?.subtle?.digest);
    pending = loadContinuumAtlas({
      assets: SKELETON_CONTINUUM_ASSETS,
      validate: validateSkeletonContinuumManifest,
      label: 'human skeleton 206 continuum',
      fetchAsset,
      verifySha256: wantVerify,
    }).then(async ({ manifest, words }) => {
      const atlas = uploadContinuumAtlas(device, words, 'human skeleton 206 continuum');
      const rigBytes = packSkeletonRigTable(manifest.rig);
      const rigBuffer = device.createBuffer({
        label: 'human skeleton 206 rig',
        size: rigBytes.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(rigBuffer, 0, rigBytes);

      let albedoTex, detailTex;
      const mobileCap = isContinuumDeviceMobile(device) ? 512 : 0;
      try {
        // Sequential decode/upload avoids holding two decoded bone textures simultaneously on mobile.
        albedoTex = await decodeImageTexture(device, SKELETON_CONTINUUM_ASSETS['bone-albedo.jpg'], 'rgba8unorm-srgb', 'cortical bone albedo', fetchAsset, mobileCap);
        detailTex = await decodeImageTexture(device, SKELETON_CONTINUUM_ASSETS['bone-detail.webp'], 'rgba8unorm', 'cortical bone detail', fetchAsset, mobileCap);
      } catch {
        albedoTex?.destroy?.();
        detailTex?.destroy?.();
        albedoTex = makeFallbackTexture(device, [224, 212, 186, 255], 'rgba8unorm-srgb', 'cortical bone albedo fallback');
        detailTex = makeFallbackTexture(device, [128, 128, 255, 168], 'rgba8unorm', 'cortical bone detail fallback');
      }
      const sampler = device.createSampler({
        label: 'cortical bone sampler',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        maxAnisotropy: 4,
      });
      return {
        manifest,
        words: continuumAtlasMetaWords(words),
        types: atlas.types,
        atlas,
        rig: rigBuffer,
        albedo: albedoTex.createView(),
        detail: detailTex.createView(),
        albedoTex,
        detailTex,
        sampler,
      };
    }).catch((err) => {
      if (skeletonContinuumCache.get(device) === pending) skeletonContinuumCache.delete(device);
      throw err;
    });
    skeletonContinuumCache.set(device, pending);
  }
  return pending;
}
