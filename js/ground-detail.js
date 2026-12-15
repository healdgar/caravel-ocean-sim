// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes the land's detail texture once, on the GPU, when the first land loads. Nothing here runs per frame.
import { GROUND_DETAIL_BAKE, GROUND_DETAIL_MEAN, GROUND_DETAIL_SIZE } from './wgsl/ground-detail.js';
import { isContinuumDeviceMobile } from './continuum-scene.js';

export const ARCH_MATERIAL_SIZE = 256;
export const ARCH_MATERIAL_LAYERS = 18;
export const ARCH_MIPS = 9; // Full 256 -> 128 -> 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1 mip chain (zero 8x8 distant roof/wall aliasing)
export const ARCH_LAYER_STRIDE = 87381; // sum_{k=0..8} (256 >> k)^2 = 87360 + 16 + 4 + 1
const ARCH_SRGB_TO_LIN = Float32Array.from({ length: 256 }, (_, i) => Math.pow(i / 255, 2.2));

// Quoted verbatim so build.mjs discovers, hashes, and publishes Nano Banana 3 2K coastal bedrock PBR atlases.
export const COASTAL_ROCK_ASSETS = Object.freeze({
  'coastal-rock-albedo.webp': 'assets/coastal-rock/coastal-rock-albedo.webp',
  'coastal-rock-detail.webp': 'assets/coastal-rock/coastal-rock-detail.webp',
});
export const COASTAL_ROCK_SIZE = 512;
export const COASTAL_ROCK_LAYERS = 8; // 4 geological rock families x (even=sRGB albedo+roughness, odd=OpenGL normal+AO)
export const COASTAL_ROCK_MIPS = 10;  // 512 -> 256 -> 128 -> 64 -> 32 -> 16 -> 8 -> 4 -> 2 -> 1

// 100% GPU WebKit/iOS-safe 2x2 coastal rock PBR slicer (unpacks [128..255] safe-alpha roughness & AO cleanly).
// Resolution-agnostic mapping across each quadrant [0..tile-1] -> [0..sz-1] so 1024/2048/4096 atlases never smear edges.
const COASTAL_ROCK_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var rockRawAlb: texture_2d<f32>;
@group(0) @binding(1) var rockRawDet: texture_2d<f32>;
@group(0) @binding(2) var rockOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(3) var<uniform> rockParams: vec4u;
fn unpackSafeA(a: f32) -> f32 { return clamp((a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0); }
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let sz = textureDimensions(rockOut);
  if (any(id.xy >= sz) || id.z >= 8u) { return; }
  let rockIdx = i32(id.z >> 1u);
  let isNormal = (id.z & 1u) == 1u;
  let tile = max(i32(rockParams.x), 1);
  let szI = max(vec2i(sz), vec2i(1));
  let origin = vec2i((rockIdx & 1) * tile, (rockIdx >> 1) * tile);
  let p0 = (vec2i(id.xy) * tile) / szI;
  let p1 = min(max(((vec2i(id.xy) + vec2i(1)) * tile) / szI, p0 + vec2i(1)), vec2i(tile));
  let hi = origin + vec2i(tile - 1);
  if (isNormal) {
    var nSum = vec3f(0.0);
    var aoSum = 0.0;
    var count = 0.0;
    for (var y = p0.y; y < p1.y; y++) {
      for (var x = p0.x; x < p1.x; x++) {
        let d = textureLoad(rockRawDet, min(origin + vec2i(x, y), hi), 0);
        nSum += normalize(d.xyz * 2.0 - 1.0);
        aoSum += unpackSafeA(d.a);
        count += 1.0;
      }
    }
    let inv = 1.0 / max(count, 1.0);
    let nAvg = normalize(nSum + vec3f(0.0, 0.0, 1e-4));
    textureStore(rockOut, vec2i(id.xy), i32(id.z), vec4f(nAvg * 0.5 + 0.5, aoSum * inv));
  } else {
    var linSum = vec3f(0.0);
    var rghSum = 0.0;
    var count = 0.0;
    for (var y = p0.y; y < p1.y; y++) {
      for (var x = p0.x; x < p1.x; x++) {
        let c = textureLoad(rockRawAlb, min(origin + vec2i(x, y), hi), 0);
        linSum += pow(max(c.rgb, vec3f(0.0)), vec3f(2.2));
        rghSum += unpackSafeA(c.a);
        count += 1.0;
      }
    }
    let inv = 1.0 / max(count, 1.0);
    let srgb = pow(clamp(linSum * inv, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
    textureStore(rockOut, vec2i(id.xy), i32(id.z), vec4f(srgb, rghSum * inv));
  }
}
`;

// Energy-preserving linear-light mipmap generator for even albedo layers + renormalized normals for odd layers.
const COASTAL_ROCK_MIPS_WGSL = /* wgsl */ `
@group(0) @binding(0) var rockMipSrc: texture_2d_array<f32>;
@group(0) @binding(1) var rockMipDst: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let sz = textureDimensions(rockMipDst);
  if (any(id.xy >= sz) || id.z >= 8u) { return; }
  let edge = vec2i(textureDimensions(rockMipSrc)) - 1;
  let p = vec2i(id.xy) * 2;
  let layer = i32(id.z);
  let isNormal = (id.z & 1u) == 1u;
  if (isNormal) {
    var nSum = vec3f(0.0);
    var aSum = 0.0;
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        let d = textureLoad(rockMipSrc, min(p + vec2i(x, y), edge), layer, 0);
        nSum += d.xyz * 2.0 - 1.0;
        aSum += d.a;
      }
    }
    let nAvg = normalize(nSum + vec3f(0.0, 0.0, 1e-4));
    textureStore(rockMipDst, vec2i(id.xy), layer, vec4f(nAvg * 0.5 + 0.5, aSum * 0.25));
  } else {
    var lSum = vec3f(0.0);
    var aSum = 0.0;
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        let c = textureLoad(rockMipSrc, min(p + vec2i(x, y), edge), layer, 0);
        lSum += pow(max(c.rgb, vec3f(0.0)), vec3f(2.2));
        aSum += c.a;
      }
    }
    let srgb = pow(clamp(lSum * 0.25, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
    textureStore(rockMipDst, vec2i(id.xy), layer, vec4f(srgb, aSum * 0.25));
  }
}
`;

// Nothing in the bake depends on the port, so every terrain on a device takes the same one: a second
// landfall fetches, decodes, mips and bakes nothing. A terrain's dispose() leaves it standing for the
// next, and it goes with the device. flatten() therefore flattens it for every terrain that follows.
const groundDetailByDevice = new WeakMap();
export function sharedGroundDetail(options) {
  const { device } = options;
  let shared = groundDetailByDevice.get(device);
  if (!shared) {
    shared = createGroundDetail(options).then((detail) => ({ ...detail, dispose() {} }));
    groundDetailByDevice.set(device, shared);
    // A bake that failed must not be handed to the next terrain as well.
    shared.catch(() => { if (groundDetailByDevice.get(device) === shared) groundDetailByDevice.delete(device); });
  }
  return shared;
}

export async function createGroundDetail({ device, computePipe, mipPipe }) {
  const isMobile = isContinuumDeviceMobile(device);
  const detailSize = isMobile ? Math.max(256, GROUND_DETAIL_SIZE >> 1) : GROUND_DETAIL_SIZE;
  const mips = 1 + Math.log2(detailSize);
  const texture = device.createTexture({ label: 'ground detail', size: [detailSize, detailSize], format: 'rgba8unorm', mipLevelCount: mips, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
  const bake = await computePipe(GROUND_DETAIL_BAKE, 'ground detail bake');
  const encoder = device.createCommandEncoder({ label: 'ground detail bake' }), pass = encoder.beginComputePass();
  pass.setPipeline(bake);
  pass.setBindGroup(0, device.createBindGroup({ layout: bake.getBindGroupLayout(0), entries: [{ binding: 0, resource: texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }) }] }));
  pass.dispatchWorkgroups(detailSize / 8, detailSize / 8);
  pass.setPipeline(mipPipe);
  for (let m = 1; m < mips; m++) {
    pass.setBindGroup(0, device.createBindGroup({ layout: mipPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView({ baseMipLevel: m - 1, mipLevelCount: 1 }) },
      { binding: 1, resource: texture.createView({ baseMipLevel: m, mipLevelCount: 1 }) },
    ] }));
    pass.dispatchWorkgroups(Math.ceil((detailSize >> m) / 8), Math.ceil((detailSize >> m) / 8));
  }
  pass.end();
  device.queue.submit([encoder.finish()]);

  // MaterialCraft-cooked 18 layers and their mips, staged here as words for the texture array below
  // (Kind 10..18: even = BaseColor+Roughness, odd = Normal+AO).
  const totalWords = ARCH_MATERIAL_LAYERS * ARCH_LAYER_STRIDE;
  const archWords = new Uint32Array(totalWords);
  for (let layer = 0; layer < ARCH_MATERIAL_LAYERS; layer++) {
    const fillWord = (layer & 1) === 0 ? 0xc08ea2b0 : 0xebff8080;
    archWords.fill(fillWord, layer * ARCH_LAYER_STRIDE, (layer + 1) * ARCH_LAYER_STRIDE);
  }

  if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
    try {
      const assetPath = 'assets/ports/1550/land-materials-pbr.png';
      const url = typeof location !== 'undefined' ? assetPath : new URL('../' + assetPath, import.meta.url).href;
      const res = await fetch(url);
      if (res.ok) {
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
        const totalH = ARCH_MATERIAL_SIZE * ARCH_MATERIAL_LAYERS;
        if (bmp.width === ARCH_MATERIAL_SIZE && bmp.height === totalH) {
          const canvas = typeof OffscreenCanvas === 'function'
            ? new OffscreenCanvas(ARCH_MATERIAL_SIZE, totalH)
            : Object.assign(document.createElement('canvas'), { width: ARCH_MATERIAL_SIZE, height: totalH });
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(bmp, 0, 0);
          const rgba = ctx.getImageData(0, 0, ARCH_MATERIAL_SIZE, totalH).data;
          const srcWords = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength >> 2);
          for (let layer = 0; layer < ARCH_MATERIAL_LAYERS; layer++) {
            const baseWordOff = layer * ARCH_LAYER_STRIDE;
            const srcLayerOff = layer * ARCH_MATERIAL_SIZE * ARCH_MATERIAL_SIZE;
            archWords.set(srcWords.subarray(srcLayerOff, srcLayerOff + ARCH_MATERIAL_SIZE * ARCH_MATERIAL_SIZE), baseWordOff);
            let prevOff = baseWordOff;
            let prevSize = ARCH_MATERIAL_SIZE;
            let dstOff = baseWordOff + ARCH_MATERIAL_SIZE * ARCH_MATERIAL_SIZE;
            const isNormalLayer = (layer & 1) === 1;
            for (let m = 1; m < ARCH_MIPS; m++) {
              const nextSize = prevSize >> 1;
              for (let y = 0; y < nextSize; y++) {
                const y0 = (y * 2) * prevSize;
                const y1 = (y * 2 + 1) * prevSize;
                for (let x = 0; x < nextSize; x++) {
                  const x0 = x * 2;
                  const w00 = archWords[prevOff + y0 + x0];
                  const w10 = archWords[prevOff + y0 + x0 + 1];
                  const w01 = archWords[prevOff + y1 + x0];
                  const w11 = archWords[prevOff + y1 + x0 + 1];
                  const a = (((w00 >>> 24) & 255) + ((w10 >>> 24) & 255) + ((w01 >>> 24) & 255) + ((w11 >>> 24) & 255) + 2) >> 2;
                  let r, g, b;
                  if (isNormalLayer) {
                    r = ((w00 & 255) + (w10 & 255) + (w01 & 255) + (w11 & 255) + 2) >> 2;
                    g = (((w00 >>> 8) & 255) + ((w10 >>> 8) & 255) + ((w01 >>> 8) & 255) + ((w11 >>> 8) & 255) + 2) >> 2;
                    b = (((w00 >>> 16) & 255) + ((w10 >>> 16) & 255) + ((w01 >>> 16) & 255) + ((w11 >>> 16) & 255) + 2) >> 2;
                    let nx = (r / 255) * 2 - 1;
                    let ny = (g / 255) * 2 - 1;
                    let nz = (b / 255) * 2 - 1;
                    const len = Math.hypot(nx, ny, nz) || 1;
                    r = Math.round(((nx / len) * 0.5 + 0.5) * 255);
                    g = Math.round(((ny / len) * 0.5 + 0.5) * 255);
                    b = Math.round(((nz / len) * 0.5 + 0.5) * 255);
                  } else {
                    // Downsample sRGB albedo channels in linear light so distant roofs and facades keep true energy without grain.
                    const lr = 0.25 * (ARCH_SRGB_TO_LIN[w00 & 255] + ARCH_SRGB_TO_LIN[w10 & 255] + ARCH_SRGB_TO_LIN[w01 & 255] + ARCH_SRGB_TO_LIN[w11 & 255]);
                    const lg = 0.25 * (ARCH_SRGB_TO_LIN[(w00 >>> 8) & 255] + ARCH_SRGB_TO_LIN[(w10 >>> 8) & 255] + ARCH_SRGB_TO_LIN[(w01 >>> 8) & 255] + ARCH_SRGB_TO_LIN[(w11 >>> 8) & 255]);
                    const lb = 0.25 * (ARCH_SRGB_TO_LIN[(w00 >>> 16) & 255] + ARCH_SRGB_TO_LIN[(w10 >>> 16) & 255] + ARCH_SRGB_TO_LIN[(w01 >>> 16) & 255] + ARCH_SRGB_TO_LIN[(w11 >>> 16) & 255]);
                    r = Math.min(255, Math.round(Math.pow(lr, 1 / 2.2) * 255));
                    g = Math.min(255, Math.round(Math.pow(lg, 1 / 2.2) * 255));
                    b = Math.min(255, Math.round(Math.pow(lb, 1 / 2.2) * 255));
                  }
                  archWords[dstOff + y * nextSize + x] = (r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | ((a & 255) << 24);
                }
              }
              prevOff = dstOff;
              prevSize = nextSize;
              dstOff += nextSize * nextSize;
            }
          }
        }
        bmp.close?.();
      }
    } catch {
      // Keep fallback words when asset route is unavailable in isolated unit tests
    }
  }

  // Hardware 2D-array texture of those 18 layers x 9 mip levels (256..1): city/architectural shading samples it with
  // hardware trilinear + anisotropic filtering (js/wgsl/terrain.js archMaterialTex, binding 18). The land does not bind it.
  const archTexture = device.createTexture({
    label: 'MaterialCraft architectural PBR texture array',
    size: [ARCH_MATERIAL_SIZE, ARCH_MATERIAL_SIZE, ARCH_MATERIAL_LAYERS],
    format: 'rgba8unorm',
    mipLevelCount: ARCH_MIPS,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const archBytes = new Uint8Array(archWords.buffer, archWords.byteOffset, archWords.byteLength);
  for (let layer = 0; layer < ARCH_MATERIAL_LAYERS; layer++) {
    let wordOff = layer * ARCH_LAYER_STRIDE;
    for (let m = 0; m < ARCH_MIPS; m++) {
      const sz = ARCH_MATERIAL_SIZE >> m;
      const byteOff = wordOff * 4;
      const byteLen = sz * sz * 4;
      device.queue.writeTexture(
        { texture: archTexture, mipLevel: m, origin: [0, 0, layer] },
        archBytes.subarray(byteOff, byteOff + byteLen),
        { bytesPerRow: sz * 4, rowsPerImage: sz },
        [sz, sz, 1]
      );
      wordOff += sz * sz;
    }
  }
  const archTextureView = archTexture.createView({ dimension: '2d-array' });

  // Nano Banana 3 2K Coastal Bedrock PBR texture array (4 geological families x Albedo+Roughness & OpenGL Normal+AO).
  const rockSize = isMobile ? 256 : COASTAL_ROCK_SIZE;
  const rockMips = 1 + Math.floor(Math.log2(rockSize));
  const coastalRockTexture = device.createTexture({
    label: 'Nano Banana 3 coastal bedrock PBR array',
    size: [rockSize, rockSize, COASTAL_ROCK_LAYERS],
    format: 'rgba8unorm',
    mipLevelCount: rockMips,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST,
  });
  let coastalRockLoaded = false;
  if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
    try {
      const resolveUrl = (p) => (typeof location !== 'undefined' ? p : new URL('../' + p, import.meta.url).href);
      const decodeRockBmp = async (p) => {
        const r = await fetch(resolveUrl(p));
        if (!r.ok) return null;
        const blob = await r.blob();
        const opts = isMobile
          ? { premultiplyAlpha: 'none', colorSpaceConversion: 'none', resizeWidth: rockSize * 2, resizeHeight: rockSize * 2 }
          : { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
        try { return await createImageBitmap(blob, opts); }
        catch {
          try { return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); }
          catch { return await createImageBitmap(blob); }
        }
      };
      const [albBmp, detBmp] = await Promise.all([
        decodeRockBmp(COASTAL_ROCK_ASSETS['coastal-rock-albedo.webp']),
        decodeRockBmp(COASTAL_ROCK_ASSETS['coastal-rock-detail.webp']),
      ]);
      if (albBmp && detBmp && albBmp.width >= 512 && detBmp.width >= 512) {
        const [rockInitPipe, rockMipPipe] = await Promise.all([
          computePipe(COASTAL_ROCK_INIT_WGSL, 'coastal rock init'),
          computePipe(COASTAL_ROCK_MIPS_WGSL, 'coastal rock mips'),
        ]);
        const T = GPUTextureUsage;
        const rawAlb = device.createTexture({ label: 'coastal rock raw alb', size: [albBmp.width, albBmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
        const rawDet = device.createTexture({ label: 'coastal rock raw det', size: [detBmp.width, detBmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
        device.queue.copyExternalImageToTexture({ source: albBmp }, { texture: rawAlb }, [albBmp.width, albBmp.height]);
        device.queue.copyExternalImageToTexture({ source: detBmp }, { texture: rawDet }, [detBmp.width, detBmp.height]);
        const tile = Math.floor(albBmp.width / 2);
        const step = Math.max(1, Math.floor(tile / rockSize));
        const paramsBuf = device.createBuffer({ label: 'coastal rock params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(paramsBuf, 0, new Uint32Array([tile, step, 0, 0]));
        const rMipView = (level) => coastalRockTexture.createView({ dimension: '2d-array', baseMipLevel: level, mipLevelCount: 1 });
        const rEnc = device.createCommandEncoder({ label: 'coastal rock pbr mips' });
        const rPass = rEnc.beginComputePass();
        rPass.setPipeline(rockInitPipe);
        rPass.setBindGroup(0, device.createBindGroup({
          layout: rockInitPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: rawAlb.createView() },
            { binding: 1, resource: rawDet.createView() },
            { binding: 2, resource: rMipView(0) },
            { binding: 3, resource: { buffer: paramsBuf } },
          ],
        }));
        rPass.dispatchWorkgroups(Math.ceil(rockSize / 8), Math.ceil(rockSize / 8), COASTAL_ROCK_LAYERS);
        rPass.setPipeline(rockMipPipe);
        for (let m = 1; m < rockMips; m++) {
          rPass.setBindGroup(0, device.createBindGroup({
            layout: rockMipPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: rMipView(m - 1) },
              { binding: 1, resource: rMipView(m) },
            ],
          }));
          const sz = Math.max(1, rockSize >> m);
          rPass.dispatchWorkgroups(Math.ceil(sz / 8), Math.ceil(sz / 8), COASTAL_ROCK_LAYERS);
        }
        rPass.end();
        device.queue.submit([rEnc.finish()]);
        device.queue.onSubmittedWorkDone().finally(() => { rawAlb.destroy(); rawDet.destroy(); paramsBuf.destroy(); });
        coastalRockLoaded = true;
      }
      albBmp?.close?.();
      detBmp?.close?.();
    } catch {
      // Keep neutral fallback in isolated headless unit tests without asset routes
    }
  }
  if (!coastalRockLoaded) {
    const neutralAlb = new Uint8Array([102, 100, 96, 208]);
    const neutralNrm = new Uint8Array([128, 128, 255, 232]);
    for (let layer = 0; layer < COASTAL_ROCK_LAYERS; layer++) {
      const px = (layer & 1) === 0 ? neutralAlb : neutralNrm;
      for (let m = 0; m < rockMips; m++) {
        const sz = rockSize >> m;
        const fill = new Uint8Array(sz * sz * 4);
        for (let i = 0; i < fill.length; i += 4) { fill[i] = px[0]; fill[i + 1] = px[1]; fill[i + 2] = px[2]; fill[i + 3] = px[3]; }
        device.queue.writeTexture({ texture: coastalRockTexture, mipLevel: m, origin: [0, 0, layer] }, fill, { bytesPerRow: sz * 4, rowsPerImage: sz }, [sz, sz, 1]);
      }
    }
  }
  const coastalRockTextureView = coastalRockTexture.createView({ dimension: '2d-array' });

  const sampler = device.createSampler({ label: 'ground detail', minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });
  return {
    texture, archTexture, archTextureView, coastalRockTexture, coastalRockTextureView,
    resources: [[10, coastalRockTextureView], [16, texture.createView()], [17, sampler], [18, archTextureView]],
    // What the land looks like with none of this. For tests and for looking into what went wrong.
    flatten() {
      const texel = GROUND_DETAIL_MEAN.map((v) => Math.round(v * 255));
      for (let m = 0; m < mips; m++) {
        const size = detailSize >> m;
        device.queue.writeTexture({ texture, mipLevel: m }, new Uint8Array(size * size * 4).map((_, i) => texel[i & 3]), { bytesPerRow: size * 4 }, [size, size]);
      }
    },
    dispose() { texture.destroy(); archTexture.destroy(); coastalRockTexture.destroy(); },
  };
}
