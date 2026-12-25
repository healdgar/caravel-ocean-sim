// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Every animal family's way into the one cut (js/continuum-scene.js): the animal atlas with its rigs, and a scene of
// it. The herds (js/herds.js) and the sea's animals (js/dolphins.js, js/marine-life.js) each stand their records and
// write their joints in a compute pass of their own; the select, the shadow and the view are the one cut's.
import { requestOnce } from './gpu-program-cache.js';
import { ANIMAL_POSE_VEC4S, LIVESTOCK_DETAIL_ASSETS, LIVESTOCK_TEXTURE_ASSETS, SEA_TEXTURE_ASSETS, animalRigTable, loadAnimalContinuum } from './animal-continuum.js';
import { continuumRoom } from './continuum-format.js';
import { requestContinuumAtlas, createContinuumScene } from './continuum-scene.js';

// Exact IEC 61966-2-1 sRGB <-> linear helpers for gamma-correct, browser-independent CPU mip pyramids.
const SRGB_TO_LINEAR_LUT = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
function linearToSrgbByte(x) {
  const c = x <= 0 ? 0 : x >= 1 ? 1 : x;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * (c ** (1 / 2.4)) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

// GPU compute downsampler for packed RGBA detail maps (RGB = OpenGL tangent normal, A = linear roughness).
// Reads zero-origin copyExternalImageToTexture staging bitmaps (zero Canvas 2D premultiplied-alpha loss,
// iOS Safari / WebKit safe) and renormalizes tangent-space normal vectors at every mip level.
const ANIMAL_DETAIL_MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var animalDetSrc: texture_2d<f32>;
@group(0) @binding(1) var animalDetDst: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(8, 8)
fn animalDetailDownsample(@builtin(global_invocation_id) id: vec3u) {
  let dstSize = textureDimensions(animalDetDst);
  if (any(id.xy >= dstSize)) { return; }
  let srcSize = textureDimensions(animalDetSrc);
  let step = max(srcSize / dstSize, vec2u(1u));
  let base = vec2i((id.xy * srcSize) / dstSize);
  let hi = vec2i(srcSize) - vec2i(1);
  var nSum = vec3f(0.0);
  var rSum = 0.0;
  var count = 0.0;
  for (var dy = 0u; dy < step.y; dy++) {
    for (var dx = 0u; dx < step.x; dx++) {
      let q = min(base + vec2i(i32(dx), i32(dy)), hi);
      let d = textureLoad(animalDetSrc, q, 0);
      nSum += d.xyz * 2.0 - 1.0;
      rSum += d.a;
      count += 1.0;
    }
  }
  let n = select(vec3f(0.0, 0.0, 1.0), normalize(nSum), dot(nSum, nSum) > 1e-8);
  let r = clamp(rSum / max(count, 1.0), 0.0, 1.0);
  textureStore(animalDetDst, vec2i(id.xy), vec4f(n * 0.5 + 0.5, r));
}
`;

function animalIsMobileDevice(isMobile) {
  return Boolean(isMobile) || (typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)));
}

function animalWriteAlignedMip(device, texture, layer, mip, w, h, rgba) {
  const rowBytes = w * 4;
  const bpr = (rowBytes + 255) & ~255;
  const dst = layer === null ? { texture, mipLevel: mip } : { texture, mipLevel: mip, origin: [0, 0, layer] };
  const extent = layer === null ? [w, h] : [w, h, 1];
  if (bpr === rowBytes) {
    device.queue.writeTexture(dst, rgba, { bytesPerRow: bpr, rowsPerImage: h }, extent);
  } else {
    const padded = new Uint8Array(bpr * h);
    for (let y = 0; y < h; y++) padded.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), y * bpr);
    device.queue.writeTexture(dst, padded, { bytesPerRow: bpr, rowsPerImage: h }, extent);
  }
}

function animalUploadSolidMips(device, texture, layer, size, mipLevelCount, rgbaPixel) {
  for (let mip = 0, w = size, h = size; mip < mipLevelCount; mip++, w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
    const buf = new Uint8Array(w * h * 4);
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = rgbaPixel[0];
      buf[i + 1] = rgbaPixel[1];
      buf[i + 2] = rgbaPixel[2];
      buf[i + 3] = rgbaPixel[3];
    }
    animalWriteAlignedMip(device, texture, layer, mip, w, h, buf);
  }
}

async function animalDecodeBitmap(url) {
  if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function') return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    try {
      return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch {
      return await createImageBitmap(blob);
    }
  } catch {
    return null;
  }
}

function requestAnimalDetailMipper(device) {
  if (typeof device.createShaderModule !== 'function' || typeof device.createComputePipelineAsync !== 'function') return null;
  return requestOnce(device, 'animal detail mipmap compute', async () => {
    const module = device.createShaderModule({ label: 'animal detail mipmap', code: ANIMAL_DETAIL_MIP_WGSL });
    return device.createComputePipelineAsync({
      label: 'animal detail mipmap',
      layout: 'auto',
      compute: { module, entryPoint: 'animalDetailDownsample' },
    });
  });
}

async function animalUploadAlbedoWithMips(device, texture, layer, size, mipLevelCount, url, ctx, fallbackRgba = [255, 255, 255, 255]) {
  const bmp = await animalDecodeBitmap(url);
  if (!bmp || !ctx) {
    bmp?.close?.();
    animalUploadSolidMips(device, texture, layer, size, mipLevelCount, fallbackRgba);
    return;
  }
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(bmp, 0, 0, size, size);
  bmp.close?.();
  const topDown = ctx.getImageData(0, 0, size, size).data;
  let cur = new Uint8Array(topDown.buffer, topDown.byteOffset, topDown.byteLength);
  animalWriteAlignedMip(device, texture, layer, 0, size, size, cur);

  let w = size, h = size;
  for (let mip = 1; mip < mipLevelCount; mip++) {
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
    const next = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(h - 1, y * 2), sy1 = Math.min(h - 1, sy0 + 1);
      for (let x = 0; x < nw; x++) {
        const sx0 = Math.min(w - 1, x * 2), sx1 = Math.min(w - 1, sx0 + 1);
        const i00 = (sy0 * w + sx0) * 4, i10 = (sy0 * w + sx1) * 4;
        const i01 = (sy1 * w + sx0) * 4, i11 = (sy1 * w + sx1) * 4;
        const r = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00]] + SRGB_TO_LINEAR_LUT[cur[i10]] + SRGB_TO_LINEAR_LUT[cur[i01]] + SRGB_TO_LINEAR_LUT[cur[i11]]);
        const g = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00 + 1]] + SRGB_TO_LINEAR_LUT[cur[i10 + 1]] + SRGB_TO_LINEAR_LUT[cur[i01 + 1]] + SRGB_TO_LINEAR_LUT[cur[i11 + 1]]);
        const b = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00 + 2]] + SRGB_TO_LINEAR_LUT[cur[i10 + 2]] + SRGB_TO_LINEAR_LUT[cur[i01 + 2]] + SRGB_TO_LINEAR_LUT[cur[i11 + 2]]);
        const p = (y * nw + x) * 4;
        next[p] = linearToSrgbByte(r);
        next[p + 1] = linearToSrgbByte(g);
        next[p + 2] = linearToSrgbByte(b);
        next[p + 3] = 255;
      }
    }
    animalWriteAlignedMip(device, texture, layer, mip, nw, nh, next);
    cur = next;
    w = nw;
    h = nh;
  }
}

async function animalUploadDetailWithMips(device, texture, layer, size, mipLevelCount, url, mipPipe, fallbackRgba = [128, 128, 255, 168], batch = null) {
  const bmp = await animalDecodeBitmap(url);
  if (!bmp || !mipPipe || typeof device.queue?.copyExternalImageToTexture !== 'function') {
    bmp?.close?.();
    animalUploadSolidMips(device, texture, layer, size, mipLevelCount, fallbackRgba);
    return;
  }
  const T = GPUTextureUsage;
  const staging = device.createTexture({
    label: 'animal detail staging',
    size: [bmp.width, bmp.height],
    format: 'rgba8unorm',
    usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT,
  });
  let ownBatch = !batch;
  try {
    try {
      device.queue.copyExternalImageToTexture({ source: bmp }, { texture: staging }, [bmp.width, bmp.height]);
    } finally {
      bmp.close?.();
    }
    const sliceView = (mip) => texture.createView(
      layer === null
        ? { dimension: '2d', baseMipLevel: mip, mipLevelCount: 1 }
        : { dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 }
    );
    const layout = mipPipe.getBindGroupLayout(0);
    const encoder = batch ? batch.encoder : device.createCommandEncoder({ label: 'animal detail mip pyramid' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(mipPipe);
    pass.setBindGroup(0, device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: staging.createView() }, { binding: 1, resource: sliceView(0) }],
    }));
    pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8));
    for (let mip = 1, w = size >> 1, h = size >> 1; mip < mipLevelCount; mip++, w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
      pass.setBindGroup(0, device.createBindGroup({
        layout,
        entries: [{ binding: 0, resource: sliceView(mip - 1) }, { binding: 1, resource: sliceView(mip) }],
      }));
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    }
    pass.end();
    if (batch) {
      batch.stagings.push(staging);
    } else {
      device.queue.submit([encoder.finish()]);
      const release = () => staging.destroy();
      if (typeof device.queue?.onSubmittedWorkDone === 'function') device.queue.onSubmittedWorkDone().then(release, release);
      else release();
    }
  } catch (err) {
    if (ownBatch) staging.destroy();
    throw err;
  }
}

// Loads all 13 Nano Banana 3 livestock + wildlife + tack + plow + regional fauna de-lit basecolor textures AND packed
// tangent-normal/roughness detail maps into two mipmapped texture_2d_arrays (512^2 desktop = 34.6 MiB vs 138.6 MiB,
// single batched GPU submit with zero per-layer pipeline flushes).
const LIVESTOCK_FALLBACK_ROUGH = [245, 224, 230, 206, 222, 240, 224, 226, 150, 210, 230, 218, 224];
export function requestLivestockTextures(device, { isMobile = false } = {}) {
  const mobile = animalIsMobileDevice(isMobile);
  return requestOnce(device, `livestock pbr texture arrays ${mobile ? 256 : 512}`, async () => {
    const size = mobile ? 256 : 512;
    const mipLevelCount = Math.floor(Math.log2(size)) + 1;
    const layers = LIVESTOCK_TEXTURE_ASSETS.length;
    const T = GPUTextureUsage;
    const texture = device.createTexture({
      label: 'livestock albedo array',
      size: [size, size, layers],
      mipLevelCount,
      format: 'rgba8unorm-srgb',
      usage: T.TEXTURE_BINDING | T.COPY_DST,
    });
    const detailTexture = device.createTexture({
      label: 'livestock detail array',
      size: [size, size, layers],
      mipLevelCount,
      format: 'rgba8unorm',
      usage: T.TEXTURE_BINDING | T.STORAGE_BINDING | T.COPY_DST,
    });
    const mipPipe = await (requestAnimalDetailMipper(device) ?? Promise.resolve(null));
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : null);
    if (canvas) {
      canvas.width = size;
      canvas.height = size;
    }
    const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;
    const batch = mipPipe ? { encoder: device.createCommandEncoder({ label: 'livestock detail mips' }), stagings: [] } : null;
    const yieldSlot = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      // Prefetch all compressed PNGs concurrently while staging CPU mip builds one layer per frame slice
      // so cold-starting coastal seabirds/livestock never freezes the main thread for multi-second stalls.
      const preAlb = LIVESTOCK_TEXTURE_ASSETS.map((url) => animalDecodeBitmap(url));
      const preDet = LIVESTOCK_DETAIL_ASSETS.map((url) => animalDecodeBitmap(url));
      for (let layer = 0; layer < layers; layer++) {
        const [albBmp, detBmp] = await Promise.all([preAlb[layer], preDet[layer]]);
        if (albBmp && ctx) {
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(albBmp, 0, 0, size, size);
          albBmp.close?.();
          const topDown = ctx.getImageData(0, 0, size, size).data;
          let cur = new Uint8Array(topDown.buffer, topDown.byteOffset, topDown.byteLength);
          animalWriteAlignedMip(device, texture, layer, 0, size, size, cur);
          let w = size, h = size;
          for (let mip = 1; mip < mipLevelCount; mip++) {
            const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
            const next = new Uint8Array(nw * nh * 4);
            for (let y = 0; y < nh; y++) {
              const sy0 = Math.min(h - 1, y * 2), sy1 = Math.min(h - 1, sy0 + 1);
              for (let x = 0; x < nw; x++) {
                const sx0 = Math.min(w - 1, x * 2), sx1 = Math.min(w - 1, sx0 + 1);
                const i00 = (sy0 * w + sx0) * 4, i10 = (sy0 * w + sx1) * 4;
                const i01 = (sy1 * w + sx0) * 4, i11 = (sy1 * w + sx1) * 4;
                const r = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00]] + SRGB_TO_LINEAR_LUT[cur[i10]] + SRGB_TO_LINEAR_LUT[cur[i01]] + SRGB_TO_LINEAR_LUT[cur[i11]]);
                const g = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00 + 1]] + SRGB_TO_LINEAR_LUT[cur[i10 + 1]] + SRGB_TO_LINEAR_LUT[cur[i01 + 1]] + SRGB_TO_LINEAR_LUT[cur[i11 + 1]]);
                const b = 0.25 * (SRGB_TO_LINEAR_LUT[cur[i00 + 2]] + SRGB_TO_LINEAR_LUT[cur[i10 + 2]] + SRGB_TO_LINEAR_LUT[cur[i01 + 2]] + SRGB_TO_LINEAR_LUT[cur[i11 + 2]]);
                const p = (y * nw + x) * 4;
                next[p] = linearToSrgbByte(r);
                next[p + 1] = linearToSrgbByte(g);
                next[p + 2] = linearToSrgbByte(b);
                next[p + 3] = 255;
              }
            }
            animalWriteAlignedMip(device, texture, layer, mip, nw, nh, next);
            cur = next; w = nw; h = nh;
          }
        } else {
          albBmp?.close?.();
          animalUploadSolidMips(device, texture, layer, size, mipLevelCount, [175, 165, 148, 255]);
        }
        if (detBmp && mipPipe && typeof device.queue?.copyExternalImageToTexture === 'function') {
          const staging = device.createTexture({
            label: 'animal detail staging',
            size: [detBmp.width, detBmp.height],
            format: 'rgba8unorm',
            usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT,
          });
          try {
            device.queue.copyExternalImageToTexture({ source: detBmp }, { texture: staging }, [detBmp.width, detBmp.height]);
          } finally {
            detBmp.close?.();
          }
          const sliceView = (mip) => detailTexture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 });
          const layout = mipPipe.getBindGroupLayout(0);
          const pass = batch.encoder.beginComputePass();
          pass.setPipeline(mipPipe);
          pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: staging.createView() }, { binding: 1, resource: sliceView(0) }] }));
          pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8));
          for (let mip = 1, w = size >> 1, h = size >> 1; mip < mipLevelCount; mip++, w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
            pass.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: sliceView(mip - 1) }, { binding: 1, resource: sliceView(mip) }] }));
            pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
          }
          pass.end();
          batch.stagings.push(staging);
        } else {
          detBmp?.close?.();
          animalUploadSolidMips(device, detailTexture, layer, size, mipLevelCount, [128, 128, 255, LIVESTOCK_FALLBACK_ROUGH[layer] ?? 168]);
        }
        if (layer < layers - 1) await yieldSlot();
      }
      if (batch) {
        device.queue.submit([batch.encoder.finish()]);
        const release = () => { for (const s of batch.stagings) s.destroy(); batch.stagings.length = 0; };
        if (typeof device.queue?.onSubmittedWorkDone === 'function') device.queue.onSubmittedWorkDone().then(release, release);
        else release();
      }
    } catch (err) {
      if (batch) for (const s of batch.stagings) s.destroy();
      throw err;
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    const view = texture.createView({ dimension: '2d-array' });
    const detailView = detailTexture.createView({ dimension: '2d-array' });
    const sampler = device.createSampler({
      label: 'livestock pbr sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      maxAnisotropy: mobile ? 4 : 8,
    });
    return { texture, view, detailTexture, detailView, sampler };
  });
}

// Loads a sea animal's Nano Banana 3 de-lit albedo + packed tangent-normal/roughness detail maps
// (`species`: 'dolphin' or 'shark'), cached once per device with iOS/WebKit-safe mip pyramids.
export function requestSeaSkinTextures(device, species, { isMobile = false } = {}) {
  const mobile = animalIsMobileDevice(isMobile);
  const albedoUrl = species === 'dolphin' ? SEA_TEXTURE_ASSETS.dolphinAlbedo : SEA_TEXTURE_ASSETS.sharkAlbedo;
  const detailUrl = species === 'dolphin' ? SEA_TEXTURE_ASSETS.dolphinDetail : SEA_TEXTURE_ASSETS.sharkDetail;
  const fallbackAlbedo = species === 'dolphin' ? [112, 128, 138, 255] : [102, 118, 126, 255];
  const fallbackDetail = species === 'dolphin' ? [128, 128, 255, 86] : [128, 128, 255, 138];
  return requestOnce(device, `sea skin pbr ${species} ${mobile ? 512 : 1024}`, async () => {
    const size = mobile ? 512 : 1024;
    const mipLevelCount = Math.floor(Math.log2(size)) + 1;
    const T = GPUTextureUsage;
    const albedoTexture = device.createTexture({
      label: `${species} skin albedo`,
      size: [size, size],
      mipLevelCount,
      format: 'rgba8unorm-srgb',
      usage: T.TEXTURE_BINDING | T.COPY_DST,
    });
    const detailTexture = device.createTexture({
      label: `${species} skin detail`,
      size: [size, size],
      mipLevelCount,
      format: 'rgba8unorm',
      usage: T.TEXTURE_BINDING | T.STORAGE_BINDING | T.COPY_DST,
    });
    const mipPipe = await (requestAnimalDetailMipper(device) ?? Promise.resolve(null));
    const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : null);
    if (canvas) {
      canvas.width = size;
      canvas.height = size;
    }
    const ctx = canvas ? canvas.getContext('2d', { willReadFrequently: true }) : null;
    try {
      await animalUploadAlbedoWithMips(device, albedoTexture, null, size, mipLevelCount, albedoUrl, ctx, fallbackAlbedo);
      await animalUploadDetailWithMips(device, detailTexture, null, size, mipLevelCount, detailUrl, mipPipe, fallbackDetail);
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
    const albedoView = albedoTexture.createView();
    const detailView = detailTexture.createView();
    const sampler = device.createSampler({
      label: `${species} skin sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      maxAnisotropy: mobile ? 4 : 8,
    });
    return { albedoTexture, albedoView, detailTexture, detailView, sampler };
  });
}

// The animal atlas, once a device, with every type's rig (js/animal-continuum.js animalRigTable) in a uniform buffer for
// the passes that write their joints.
export function requestAnimalContinuumAtlas(device) {
  return requestOnce(device, 'animal continuum atlas and rigs', async () => {
    const atlas = await requestContinuumAtlas(device, 'animal', () => loadAnimalContinuum());
    const table = animalRigTable(atlas.manifest);
    const rig = device.createBuffer({ label: 'animal rigs', size: table.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(rig, 0, table);
    return { ...atlas, rig };
  });
}

// A scene of the one cut for `count` animals, each of any of `types`: its lists have the room the heaviest of them
// would take were all of that type; its joints lie in a pose buffer of its own, which its family's pass writes
// (ANIMAL_POSE_VEC4S an instance).
export function createAnimalScene({ device, atlas, programs, view, count, types, frame, shadowUniform, samples, label, profile = null }) {
  const room = types.map((t) => continuumRoom(atlas.types, atlas.types.map((_, u) => (u === t ? count : 0))).room).reduce((a, b) => a.map((n, i) => Math.max(n, b[i])));
  return createContinuumScene({ device, atlas, programs, capacity: count, room, view, poseRoom: count * ANIMAL_POSE_VEC4S, frame, shadowUniform, samples, label, profile });
}
