// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Underwater Marine Flora Continuum (corals, kelps, seaweeds, seagrasses — AGENTS.md rules 1-3):
//   - 18 Forestmodeler-grown physical 3D prototypes (9 species x 2 genetic seeds: staghorn coral, table coral,
//     brain coral, gorgonian sea fan, giant kelp, bull oarweed, bladderwrack, turtle seagrass, knotted wrack)
//     baked into one CONTINUUM_ATLAS_VERSION=3 atlas with Nano Banana 3 2K PBR albedo/normal/roughness/translucency.
//   - 100% GPU seabed placement & Airy wave-orbital surge motion, rendered into BOTH submergedPass (visible through
//     refracted crystal-clear ocean with caustics from above water!) AND mainPass after ocean.depthPipe (full-res
//     4x MSAA underwater camera, zero above-water fragment cost via hardware Early-Z!).
import { requestOnce } from './gpu-program-cache.js';
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER,
  continuumFloatWord, continuumRoom, loadContinuumAtlas, packContinuumBody, packContinuumUV,
} from './continuum-format.js';
import {
  createContinuumScene, requestContinuumAtlas, requestContinuumPrograms, requestContinuumView,
  requestContinuumCapture, continuumCaptureDraw,
} from './continuum-scene.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import { continuumGroundView } from './continuum-ground.js';
import { CASCADES } from './wgsl/common.js';
import {
  MARINE_FLORA_POSE, MARINE_FLORA_CFG_BYTES, MARINE_FLORA_STOOD_BYTES,
  MARINE_FLORA_LAND_BINDINGS, MARINE_FLORA_SPEC, marineFloraStandWGSL,
} from './wgsl/marine-flora.js';

export const MARINE_FLORA_FORMAT = 'waterworld.marine-flora';
export const MARINE_FLORA_VERSION = CONTINUUM_ATLAS_VERSION;

export const MARINE_FLORA_TYPES = Object.freeze([
  'staghorn-a', 'staghorn-b',
  'table-a', 'table-b',
  'brain-a', 'brain-b',
  'seafan-a', 'seafan-b',
  'kelp-a', 'kelp-b',
  'oarweed-a', 'oarweed-b',
  'wrack-a', 'wrack-b',
  'seagrass-a', 'seagrass-b',
  'knotted-a', 'knotted-b',
]);

export const MARINE_FLORA_LAYERS = 9;
export const MARINE_FLORA_GRID = Object.freeze([3, 3]); // 3x3 grid of 512x512 tiles = 1536x1536

// Quoted verbatim so build.mjs discovers, hashes, and publishes all files automatically.
export const MARINE_FLORA_ASSETS = Object.freeze({
  'manifest.json': 'assets/marine-flora/manifest.json',
  'atlas.bin.gz': 'assets/marine-flora/atlas.bin.gz',
  'marine-albedo.webp': 'assets/marine-flora/marine-albedo.webp',
  'marine-detail.webp': 'assets/marine-flora/marine-detail.webp',
});

const MARINE_FLORA_DESKTOP = Object.freeze({
  gridSide: 88, cellM: 0.72, maxDist: 50.0, fadeStart: 36.0,
  farCellM: 3.55, farMaxDist: 195.0, farFadeStart: 135.0,
  capacity: 7168,
});
const MARINE_FLORA_MOBILE = Object.freeze({
  gridSide: 58, cellM: 0.88, maxDist: 38.0, fadeStart: 27.0,
  farCellM: 3.40, farMaxDist: 130.0, farFadeStart: 92.0,
  capacity: 2560,
});

const marineUnit = (v, bits) => Math.max(0, Math.min((1 << bits) - 1, Math.round(Math.max(0, Math.min(1, v)) * ((1 << bits) - 1))));

export function packMarineFloraColour(colour, alpha = 1) {
  const root = colour.map((c) => Math.sqrt(Math.max(0, c)));
  return (marineUnit(root[0], 8) | (marineUnit(root[1], 8) << 8) | (marineUnit(root[2], 8) << 16) | (marineUnit(alpha, 8) << 24)) >>> 0;
}

export function packMarineFloraVertex({ colour, along, organ = 3 }) {
  const high = (marineUnit(along, 8) | ((organ & 7) << 8)) >>> 0;
  const word = packMarineFloraColour(colour, 1);
  return { high, word };
}

export function packMarineFloraBody({ triangles, high, word, uv, wind, farWind, uvLow, uvScale, layer, isRigid, translucency, meanColour }, baked) {
  const corner = baked.welded.corner;
  const metaWord = ((layer & 15) | ((isRigid ? 1 : 0) << 8) | (marineUnit(translucency, 8) << 16)) >>> 0;
  const normUV = (src) => [
    Math.max(0, Math.min(1, (uv[src * 2] - uvLow[0]) / Math.max(uvScale[0], 1e-4))),
    Math.max(0, Math.min(1, (uv[src * 2 + 1] - uvLow[1]) / Math.max(uvScale[1], 1e-4))),
  ];
  return packContinuumBody({
    triangles,
    material: [
      metaWord,
      packMarineFloraColour(meanColour, 1),
      continuumFloatWord(uvLow[0]),
      continuumFloatWord(uvLow[1]),
      continuumFloatWord(uvScale[0]),
      continuumFloatWord(uvScale[1]),
    ],
    vertex: (v) => {
      const src = corner ? corner[v] : v;
      return { high: high[src], word: word[src] };
    },
    streams: {
      uv: (v) => [packContinuumUV(normUV(corner ? corner[v] : v))],
      wind: (v) => [wind[corner ? corner[v] : v]],
    },
    farStreams: {
      wind: (i) => [farWind[i]],
    },
  }, baked);
}

export function validateMarineFlora(manifest) {
  if (manifest?.format !== MARINE_FLORA_FORMAT || manifest.version !== MARINE_FLORA_VERSION) {
    throw Error('Invalid marine flora manifest: rebake with scripts/prepare-marine-flora.mjs');
  }
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== MARINE_FLORA_TYPES.length) {
    throw Error(`Marine flora needs ${MARINE_FLORA_TYPES.length} prototypes, got ${types?.length}`);
  }
  types.forEach((t, id) => {
    if (t.id !== id || t.name !== MARINE_FLORA_TYPES[id]) throw Error(`Marine flora prototype ${id} mismatch`);
    if (!(t.clusters > 0) || !(t.chain?.baseTriangles >= 4) || !(t.chain.steps >= 1 && t.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Marine flora prototype ${t.name} is incomplete`);
    }
    if (!(t.height > 0) || !(t.span > 0)) throw Error(`Marine flora prototype ${t.name} missing height/span`);
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('Marine flora atlas metadata is malformed');
  }
  return manifest;
}

export function loadMarineFlora({ assets = MARINE_FLORA_ASSETS, fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets, validate: validateMarineFlora, label: 'marine flora', fetchAsset });
}

export function requestMarineFloraAtlas(device) {
  return requestContinuumAtlas(device, 'marine flora', () => loadMarineFlora());
}

// 100% GPU WebKit/iOS-safe 3x3 tile-grid slicer & linear-space mipmap generator (zero Canvas2D premultiplication!).
// Sequential albedo + detail passes with sqrt-encoded rgba8unorm albedo halve VRAM and raw staging peak on mobile.
const MARINE_ALBEDO_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var marineInitAlbedo: texture_2d<f32>;
@group(0) @binding(1) var marineInitColourOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> marineInitParams: vec4u;
fn marineSrgbToLin(c: vec3f) -> vec3f {
  return select(pow((c + vec3f(0.055)) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn marineUnpackSafeAlpha(a: f32) -> f32 {
  return clamp((a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0);
}
@compute @workgroup_size(8, 8, 1) fn marineAlbedoInit(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(marineInitColourOut);
  if (any(id.xy >= size) || id.z >= marineInitParams.w) { return; }
  let cols = max(marineInitParams.x, 1u);
  let tile = i32(marineInitParams.y);
  let step = max(i32(marineInitParams.z), 1);
  let layer = i32(id.z);
  let origin = vec2i((layer % i32(cols)) * tile, (layer / i32(cols)) * tile);
  let base = origin + vec2i(id.xy) * step;
  let hi = origin + vec2i(tile - 1);
  var colSum = vec4f(0.0);
  for (var dy = 0; dy < step; dy++) {
    for (var dx = 0; dx < step; dx++) {
      let q = min(base + vec2i(dx, dy), hi);
      let c = textureLoad(marineInitAlbedo, q, 0);
      colSum += vec4f(marineSrgbToLin(c.rgb), marineUnpackSafeAlpha(c.a));
    }
  }
  let inv = 1.0 / f32(step * step);
  let avg = colSum * inv;
  textureStore(marineInitColourOut, vec2i(id.xy), layer, vec4f(sqrt(clamp(avg.rgb, vec3f(0.0), vec3f(1.0))), clamp(avg.a, 0.0, 1.0)));
}
`;

const MARINE_DETAIL_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var marineInitDetail: texture_2d<f32>;
@group(0) @binding(1) var marineInitDetailOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> marineInitParams: vec4u;
fn marineUnpackSafeAlpha(a: f32) -> f32 {
  return clamp((a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0);
}
@compute @workgroup_size(8, 8, 1) fn marineDetailInit(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(marineInitDetailOut);
  if (any(id.xy >= size) || id.z >= marineInitParams.w) { return; }
  let cols = max(marineInitParams.x, 1u);
  let tile = i32(marineInitParams.y);
  let step = max(i32(marineInitParams.z), 1);
  let layer = i32(id.z);
  let origin = vec2i((layer % i32(cols)) * tile, (layer / i32(cols)) * tile);
  let base = origin + vec2i(id.xy) * step;
  let hi = origin + vec2i(tile - 1);
  var nrmSum = vec3f(0.0);
  var rghSum = 0.0;
  for (var dy = 0; dy < step; dy++) {
    for (var dx = 0; dx < step; dx++) {
      let q = min(base + vec2i(dx, dy), hi);
      let d = textureLoad(marineInitDetail, q, 0);
      nrmSum += normalize(d.xyz * 2.0 - 1.0);
      rghSum += marineUnpackSafeAlpha(d.a);
    }
  }
  let inv = 1.0 / f32(step * step);
  let nAvg = normalize(nrmSum + vec3f(0.0, 0.0, 1e-4));
  textureStore(marineInitDetailOut, vec2i(id.xy), layer, vec4f((nAvg * 127.0 + vec3f(128.0)) / 255.0, rghSum * inv));
}
`;

const MARINE_ALBEDO_MIPS_WGSL = /* wgsl */ `
@group(0) @binding(0) var marineMipAlbedo: texture_2d_array<f32>;
@group(0) @binding(1) var marineMipColourOut: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(8, 8, 1) fn marineAlbedoMips(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(marineMipColourOut);
  if (any(id.xy >= size) || id.z >= textureNumLayers(marineMipColourOut)) { return; }
  let edge = vec2i(textureDimensions(marineMipAlbedo)) - 1;
  let p = vec2i(id.xy) * 2;
  let layer = i32(id.z);
  var col = vec4f(0.0);
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let c = textureLoad(marineMipAlbedo, min(p + vec2i(x, y), edge), layer, 0);
      col += vec4f(c.rgb * c.rgb, c.a);
    }
  }
  let avg = col * 0.25;
  textureStore(marineMipColourOut, vec2i(id.xy), layer, vec4f(sqrt(clamp(avg.rgb, vec3f(0.0), vec3f(1.0))), clamp(avg.a, 0.0, 1.0)));
}
`;

const MARINE_DETAIL_MIPS_WGSL = /* wgsl */ `
@group(0) @binding(0) var marineMipDetail: texture_2d_array<f32>;
@group(0) @binding(1) var marineMipDetailOut: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(8, 8, 1) fn marineDetailMips(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(marineMipDetailOut);
  if (any(id.xy >= size) || id.z >= textureNumLayers(marineMipDetailOut)) { return; }
  let edge = vec2i(textureDimensions(marineMipDetail)) - 1;
  let p = vec2i(id.xy) * 2;
  let layer = i32(id.z);
  var nrm = vec3f(0.0);
  var rgh = 0.0;
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let d = textureLoad(marineMipDetail, min(p + vec2i(x, y), edge), layer, 0);
      nrm += d.xyz * (255.0 / 127.0) - vec3f(128.0 / 127.0);
      rgh += d.a;
    }
  }
  let nAvg = normalize(nrm + vec3f(0.0, 0.0, 1e-4));
  textureStore(marineMipDetailOut, vec2i(id.xy), layer, vec4f((nAvg * 127.0 + vec3f(128.0)) / 255.0, rgh * 0.25));
}
`;

export function requestMarineFloraTextures(device, shader, isMobile = false) {
  return requestOnce(device, isMobile ? 'marine flora PBR textures mobile' : 'marine flora PBR textures', async () => {
    const [cols, rows] = MARINE_FLORA_GRID;
    const mobileTargetTile = 128;
    const decodeBitmap = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw Error(`Failed to fetch ${url} (${res.status})`);
      const blob = await res.blob();
      const opts = isMobile
        ? { premultiplyAlpha: 'none', colorSpaceConversion: 'none', resizeWidth: cols * mobileTargetTile, resizeHeight: rows * mobileTargetTile }
        : { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
      try {
        return await createImageBitmap(blob, opts);
      } catch {
        try { return await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); }
        catch { return await createImageBitmap(blob); }
      }
    };
    const [albInitPipe, detInitPipe, albMipPipe, detMipPipe] = await Promise.all([
      shader(MARINE_ALBEDO_INIT_WGSL, 'marine flora albedo init').then((module) => (
        device.createComputePipelineAsync({ label: 'marine albedo init', layout: 'auto', compute: { module, entryPoint: 'marineAlbedoInit' } })
      )),
      shader(MARINE_DETAIL_INIT_WGSL, 'marine flora detail init').then((module) => (
        device.createComputePipelineAsync({ label: 'marine detail init', layout: 'auto', compute: { module, entryPoint: 'marineDetailInit' } })
      )),
      shader(MARINE_ALBEDO_MIPS_WGSL, 'marine flora albedo mips').then((module) => (
        device.createComputePipelineAsync({ label: 'marine albedo mips', layout: 'auto', compute: { module, entryPoint: 'marineAlbedoMips' } })
      )),
      shader(MARINE_DETAIL_MIPS_WGSL, 'marine flora detail mips').then((module) => (
        device.createComputePipelineAsync({ label: 'marine detail mips', layout: 'auto', compute: { module, entryPoint: 'marineDetailMips' } })
      )),
    ]);

    const T = GPUTextureUsage;
    const B = GPUBufferUsage;
    const mipView = (tex, level) => tex.createView({ dimension: '2d-array', baseMipLevel: level, mipLevelCount: 1 });

    const uploadChannel = async (url, label, initPipe, mipPipe) => {
      const bmp = await decodeBitmap(url);
      const tileSize = Math.floor(bmp.width / cols);
      const targetOut = isMobile ? Math.min(tileSize, mobileTargetTile) : tileSize;
      const step = Math.max(1, Math.floor(tileSize / targetOut));
      const outSize = Math.floor(tileSize / step);
      const levels = 1 + Math.floor(Math.log2(outSize));
      const raw = device.createTexture({ label: `marine raw ${label}`, size: [bmp.width, bmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
      const paramsBuf = device.createBuffer({ label: `marine ${label} params`, size: 16, usage: B.UNIFORM | B.COPY_DST });
      try {
        device.queue.copyExternalImageToTexture({ source: bmp }, { texture: raw }, [bmp.width, bmp.height]);
      } finally {
        bmp.close?.();
      }
      device.queue.writeBuffer(paramsBuf, 0, new Uint32Array([cols, tileSize, step, MARINE_FLORA_LAYERS]));
      const dst = device.createTexture({ label: `marine flora ${label}`, size: [outSize, outSize, MARINE_FLORA_LAYERS], format: 'rgba8unorm', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
      try {
        const encoder = device.createCommandEncoder({ label: `marine flora ${label} mips` });
        const pass = encoder.beginComputePass();
        pass.setPipeline(initPipe);
        pass.setBindGroup(0, device.createBindGroup({
          layout: initPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: raw.createView() },
            { binding: 1, resource: mipView(dst, 0) },
            { binding: 2, resource: { buffer: paramsBuf } },
          ],
        }));
        pass.dispatchWorkgroups(Math.ceil(outSize / 8), Math.ceil(outSize / 8), MARINE_FLORA_LAYERS);
        pass.setPipeline(mipPipe);
        for (let level = 1; level < levels; level++) {
          pass.setBindGroup(0, device.createBindGroup({
            layout: mipPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: mipView(dst, level - 1) },
              { binding: 1, resource: mipView(dst, level) },
            ],
          }));
          const w = Math.max(1, outSize >> level);
          pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(w / 8), MARINE_FLORA_LAYERS);
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
        if (typeof device.queue.onSubmittedWorkDone === 'function') {
          await device.queue.onSubmittedWorkDone();
        }
      } finally {
        raw.destroy();
        paramsBuf.destroy();
      }
      return dst;
    };

    const albedoTex = await uploadChannel(MARINE_FLORA_ASSETS['marine-albedo.webp'], 'albedo', albInitPipe, albMipPipe);
    const detailTex = await uploadChannel(MARINE_FLORA_ASSETS['marine-detail.webp'], 'detail', detInitPipe, detMipPipe);

    const repeatSampler = device.createSampler({
      label: 'marine flora repeat sampler',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 4,
    });
    return {
      albedoTex,
      detailTex,
      albedoView: albedoTex.createView({ dimension: '2d-array' }),
      detailView: detailTex.createView({ dimension: '2d-array' }),
      repeatSampler,
    };
  });
}

export function requestMarineFloraStandPrograms(device, shader) {
  return requestOnce(device, 'marine flora stand', async () => {
    const C = GPUShaderStage.COMPUTE;
    const buf = (binding, type) => ({ binding, visibility: C, buffer: { type } });
    const tex = (binding, sampleType, viewDimension = '2d') => ({ binding, visibility: C, texture: { sampleType, viewDimension } });
    const samp = (binding, type = 'filtering') => ({ binding, visibility: C, sampler: { type } });
    const resetLayout = device.createBindGroupLayout({
      label: 'marine flora reset',
      entries: [buf(11, 'storage')],
    });
    const standLayout = device.createBindGroupLayout({
      label: 'marine flora stand',
      entries: [
        buf(0, 'uniform'), buf(1, 'uniform'), tex(2, 'unfilterable-float'),
        buf(3, 'uniform'), buf(4, 'read-only-storage'),
        tex(5, 'float'), samp(6), tex(7, 'unfilterable-float', '2d-array'),
        buf(8, 'uniform'), buf(9, 'storage'), buf(10, 'storage'), buf(11, 'storage'),
        tex(12, 'float', '2d-array'), samp(13), tex(14, 'float'),
      ],
    });
    const module = await shader(marineFloraStandWGSL(), 'marine flora stand');
    const reset = await device.createComputePipelineAsync({
      label: 'marine flora reset',
      layout: device.createPipelineLayout({ label: 'marine flora reset', bindGroupLayouts: [resetLayout] }),
      compute: { module, entryPoint: 'marineFloraReset' },
    });
    const stand = await device.createComputePipelineAsync({
      label: 'marine flora stand',
      layout: device.createPipelineLayout({ label: 'marine flora stand', bindGroupLayouts: [standLayout] }),
      compute: { module, entryPoint: 'marineFloraStand' },
    });
    return { resetLayout, standLayout, reset, stand };
  });
}

// Ocean-basin biogeography tag for marine flora/fauna (0=Atlantic/Caribbean, 1=Indo-Pacific, 2=Eastern Pacific, 3=Mediterranean).
export function marineFloraBasinCode(region = null, climateProfile = null) {
  const lat = Number(climateProfile?.latitude ?? region?.latitude);
  const lon = Number(climateProfile?.longitude ?? region?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  if (lat >= 30 && lat <= 46 && lon >= -5.5 && lon <= 38) return 3; // Mediterranean
  if (lon >= 30 && lon <= 155 && lat >= -45 && lat <= 42) return 1; // Indo-Pacific / Indian Ocean / East Asia
  if (lon <= -102 || (lon <= -70 && lat <= 18 && lat >= -56 && !(lat >= 8 && lon >= -85))) return 2; // Eastern Pacific
  return 0; // Atlantic / Caribbean
}

function marineFloraFallbackClarity(climateProfile = null, region = null) {
  const zone = String(climateProfile?.climateZone ?? region?.climate ?? '').toLowerCase();
  if (zone === 'tropical') return 0.82;
  if (zone === 'subtropical') return 0.56;
  if (zone === 'boreal' || zone === 'subpolar') return 0.16;
  const lat = Math.abs(Number(climateProfile?.latitude ?? region?.latitude));
  if (Number.isFinite(lat)) return lat < 24 ? 0.80 : lat < 30 ? 0.50 : 0.22;
  return 0.24;
}

// Runtime GPU underwater marine flora continuum manager owned by terrain.js.
export async function createMarineFlora({
  device,
  shader,
  landUBO,
  elevationView,
  nearDomain,
  nearElevation,
  coastalField = null,
  oceanBridge = null,
  rockyShoreMask = null,
  rockyShoreSize = 0,
  climateProfile = null,
  region = null,
  resources,
  clouds,
  waterOptics = null,
  format = 'rgba16float',
  samples = 4,
  shadowFormat = LAND_SHADOW_FORMAT,
  shadowUniform: casterShadowUniform = null,
  isMobile = false,
}) {
  const [atlas, textures] = await Promise.all([
    requestMarineFloraAtlas(device),
    requestMarineFloraTextures(device, shader, isMobile),
  ]);
  const pages = atlas.pages.length;
  const resolvedWO = await Promise.resolve(waterOptics).catch(() => null);
  const [programs, view, standPrograms, capture] = await Promise.all([
    requestContinuumPrograms({ device, shader, shadowFormat, pages }),
    requestContinuumView({ device, shader, material: MARINE_FLORA_SPEC, format, samples, shadowFormat, pages }),
    requestMarineFloraStandPrograms(device, shader),
    resolvedWO?.captureComposed ? requestContinuumCapture(resolvedWO, MARINE_FLORA_SPEC, pages).catch((e) => { console.error('marine flora capture', e); return null; }) : Promise.resolve(null),
  ]);

  const preset = isMobile ? MARINE_FLORA_MOBILE : MARINE_FLORA_DESKTOP;
  const { capacity, gridSide, cellM, maxDist, fadeStart, farCellM, farMaxDist, farFadeStart } = preset;
  const typeCounts = Array.from({ length: atlas.types.length }, () => Math.ceil(capacity / atlas.types.length));
  const { room } = continuumRoom(atlas.types, typeCounts);

  const land0 = new Map(resources);
  const frame = land0.get(0)?.buffer;
  const shadowUniform = casterShadowUniform ?? land0.get(19)?.buffer;
  if (!frame || !shadowUniform) throw Error('Marine flora requires frame & landShadow uniforms');

  const B = GPUBufferUsage;
  const mkBuf = (label, size, usage, data = null) => {
    const b = device.createBuffer({ label, size: Math.max(16, size), usage });
    if (data?.byteLength) device.queue.writeBuffer(b, 0, data);
    return b;
  };

  // 1x1 fallback shelter, sea displacement & rockyShoreMask textures if not attached yet
  const fbShelter = device.createTexture({ label: 'marine flora fallback shelter', size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const fbShelterView = fbShelter.createView();
  const fbSeaDisp = device.createTexture({ label: 'marine flora fallback sea disp', size: [1, 1, CASCADES], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const fbSeaDispView = fbSeaDisp.createView({ dimension: '2d-array' });
  const fbRocky = device.createTexture({ label: 'marine flora fallback rocky shore', size: [1, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: fbRocky }, new Uint8Array([0]), { bytesPerRow: 1 }, [1, 1]);
  const fbRockyView = fbRocky.createView();
  const fbSamp = device.createSampler({ label: 'marine flora fallback samp', magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
  let destroyed = false;
  let rockyTex = null;
  let rockyView = fbRockyView;
  let hasRockyMask = false;
  function uploadRockyShore(mask, side) {
    if (destroyed) return;
    if (mask?.byteLength && side > 0 && mask.byteLength >= side * side) {
      if (!rockyTex || rockyTex.width !== side || rockyTex.height !== side) {
        rockyTex?.destroy();
        rockyTex = device.createTexture({ label: 'marine flora rocky shore mask', size: [side, side], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
        rockyView = rockyTex.createView();
      }
      device.queue.writeTexture({ texture: rockyTex }, mask, { bytesPerRow: side }, [side, side]);
      hasRockyMask = true;
    } else {
      rockyView = fbRockyView;
      hasRockyMask = false;
    }
  }
  uploadRockyShore(rockyShoreMask, rockyShoreSize);

  const scene = createContinuumScene({
    device,
    atlas,
    programs,
    capacity,
    room,
    view,
    poseRoom: capacity * MARINE_FLORA_POSE,
    frame,
    shadowUniform,
    samples,
    label: 'marine flora',
    written: true,
    profile: 'marineFlora',
  });
  scene.setCount(capacity);
  scene.setShadows(false);

  let basinCode = marineFloraBasinCode(region, climateProfile);
  let fallbackClarity = marineFloraFallbackClarity(climateProfile, region);
  const stoodBuf = mkBuf('marine flora stood', MARINE_FLORA_STOOD_BYTES, B.STORAGE | B.COPY_SRC | B.INDIRECT);
  const cfgData = new ArrayBuffer(MARINE_FLORA_CFG_BYTES);
  const cfgF = new Float32Array(cfgData), cfgU = new Uint32Array(cfgData);
  const countsFlags = () => (oceanBridge?.dispView ? 1 : 0) | (hasRockyMask ? 2 : 0) | ((basinCode & 3) << 2);
  cfgF.set([cellM, gridSide * 0.5, maxDist, fadeStart], 0);
  cfgF.set([farCellM, gridSide * 0.5, farMaxDist, farFadeStart], 4);
  cfgU.set([capacity, gridSide, coastalField ? 1 : 0, countsFlags()], 8);
  const win = coastalField?.window ?? [0, 0, 6144, fallbackClarity];
  cfgF.set([win[0], win[1], win[2], win[3]], 12);
  for (let i = 0; i < Math.min(20, atlas.manifest.types.length); i++) {
    cfgF[16 + i] = atlas.manifest.types[i].height ?? 0.5;
    cfgF[36 + i] = atlas.manifest.types[i].span ?? 0.8;
    cfgF[56 + i] = atlas.manifest.types[i].swayScale ?? 0.0;
  }
  const cfgBuf = mkBuf('marine flora cfg', MARINE_FLORA_CFG_BYTES, B.UNIFORM | B.COPY_DST, new Uint8Array(cfgData));

  const resetGroup = device.createBindGroup({
    label: 'marine flora reset',
    layout: standPrograms.resetLayout,
    entries: [{ binding: 11, resource: { buffer: stoodBuf } }],
  });

  const cloudGroup = clouds.bindVolume(view.pipeline, 'shadow');
  const cloudBinder = { bind: (pipeline) => clouds.bindVolume(pipeline, 'shadow') };

  let curResources = resources;
  let curLandUBO = landUBO;
  let curElevationView = elevationView;
  let curNearDomain = nearDomain;
  let curNearElevation = nearElevation;
  let curCoastal = coastalField;
  let standGroup = null;
  let sceneGroup = null;
  let underDraw = null;

  function buildGroups() {
    if (destroyed || !curElevationView || !curLandUBO) return;
    const land = new Map(curResources);
    standGroup = device.createBindGroup({
      label: 'marine flora stand',
      layout: standPrograms.standLayout,
      entries: [
        { binding: 0, resource: land.get(0) },
        { binding: 1, resource: { buffer: curLandUBO } },
        { binding: 2, resource: curElevationView },
        { binding: 3, resource: { buffer: curNearDomain } },
        { binding: 4, resource: { buffer: curNearElevation } },
        { binding: 5, resource: curCoastal?.shelterView ?? fbShelterView },
        { binding: 6, resource: curCoastal?.sampler ?? fbSamp },
        { binding: 7, resource: continuumGroundView(device) },
        { binding: 8, resource: { buffer: cfgBuf } },
        { binding: 9, resource: { buffer: scene.records } },
        { binding: 10, resource: { buffer: scene.poses } },
        { binding: 11, resource: { buffer: stoodBuf } },
        { binding: 12, resource: oceanBridge?.dispView ?? fbSeaDispView },
        { binding: 13, resource: oceanBridge?.simSampler ?? fbSamp },
        { binding: 14, resource: rockyView },
      ],
    });

    const ownView = new Map([
      [10, textures.albedoView],
      [11, textures.detailView],
      [12, textures.repeatSampler],
    ]);
    const viewEntries = [...MARINE_FLORA_LAND_BINDINGS, 10, 11, 12].map((b) => ({
      binding: b,
      resource: ownView.get(b) ?? land.get(b),
    }));
    sceneGroup = device.createBindGroup({
      label: 'marine flora view',
      layout: view.pipeline.getBindGroupLayout(0),
      entries: viewEntries,
    });
    underDraw = capture ? continuumCaptureDraw(capture, viewEntries, cloudBinder) : null;
  }
  buildGroups();

  const gx = Math.ceil(gridSide / 8), gy = Math.ceil(gridSide / 8);

  return {
    atlas,
    scene,
    stats: {
      prototypes: atlas.manifest.types.length,
      atlasBytes: atlas.atlasBytes,
      capacity,
      gridSide,
      maxDist: farMaxDist,
    },
    rebind({ resources: nextRes, landUBO: nextLand, elevationView: nextElev, nearDomain: nextND, nearElevation: nextNE, coastalField: nextCoast } = {}) {
      if (nextRes) curResources = nextRes;
      if (nextLand) curLandUBO = nextLand;
      if (nextElev) curElevationView = nextElev;
      if (nextND) curNearDomain = nextND;
      if (nextNE) curNearElevation = nextNE;
      if (nextCoast !== undefined) curCoastal = nextCoast;
      buildGroups();
    },
    setBiome(nextClimate = null, nextRegion = null) {
      if (destroyed) return;
      basinCode = marineFloraBasinCode(nextRegion, nextClimate);
      fallbackClarity = marineFloraFallbackClarity(nextClimate, nextRegion);
      cfgU[11] = countsFlags();
      if (!curCoastal?.window) cfgF[15] = fallbackClarity;
      device.queue.writeBuffer(cfgBuf, 32, cfgData, 32, 32);
    },
    setRockyShore(mask, side) {
      uploadRockyShore(mask, side);
      cfgU[11] = countsFlags();
      device.queue.writeBuffer(cfgBuf, 32, cfgData, 32, 16);
      buildGroups();
    },
    setWorldOffset(x, z) { scene.setWorldOffset(x, z); },
    setAim(fall) { scene.setAim(fall); },
    encode(pass) {
      if (destroyed || !standGroup) return;
      if (curCoastal?.window) {
        const w = curCoastal.window;
        if (cfgF[12] !== w[0] || cfgF[13] !== w[1] || cfgF[14] !== w[2] || cfgF[15] !== w[3] || cfgU[10] !== 1) {
          cfgU[10] = 1;
          cfgF.set([w[0], w[1], w[2], w[3]], 12);
          device.queue.writeBuffer(cfgBuf, 32, cfgData, 32, 32);
        }
      }
      pass.setPipeline(standPrograms.reset);
      pass.setBindGroup(0, resetGroup);
      pass.dispatchWorkgroups(1);
      pass.setPipeline(standPrograms.stand);
      pass.setBindGroup(0, standGroup);
      pass.dispatchWorkgroups(gx, gy, 2);
      scene.encode(pass, { buffer: stoodBuf });
    },
    draw(pass) {
      if (destroyed || !sceneGroup) return;
      scene.draw(pass, sceneGroup, cloudGroup);
    },
    drawSubmerged(pass, above = false) {
      // Strictly submerged benthic flora: skip above-water Snell window pass cleanly!
      if (destroyed || above || !underDraw) return;
      underDraw.draw(pass, [scene], false);
    },
    continuumDraws() { return destroyed ? [] : scene.continuumDraws(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      scene.destroy();
      fbShelter.destroy();
      fbSeaDisp.destroy();
      fbRocky.destroy();
      rockyTex?.destroy();
      for (const b of [stoodBuf, cfgBuf]) b.destroy();
    },
  };
}
