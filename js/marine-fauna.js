// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shallow-Water Marine Fauna Continuum (fish, crustaceans, mollusks across all coastal biomes — AGENTS.md rules 1-3):
//   - 12 articulated physical 3D prototypes baked into one CONTINUUM_ATLAS_VERSION=3 atlas with Nano Banana 3
//     2K macro PBR skins (4x3 tile grid: blue tang, parrotfish, sergeant major, sea bream, Atlantic pollock,
//     spiny lobster, Atlantic clawed lobster, shore crab, blue crab, queen conch, giant clam, blue mussel bed).
//   - 100% GPU seabed/water-column placement, schooling trajectories, sideways crab scuttling, tide-responsive
//     mollusk valve gape, and live diver avoidance — zero per-frame CPU loops.
//   - Rendered into BOTH submergedPass (visible through refracted ocean from above water!) AND mainPass (full 4x
//     MSAA underwater diving & wet intertidal low-tide mussels/crabs).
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
  MARINE_FAUNA_POSE, MARINE_FAUNA_CFG_BYTES, MARINE_FAUNA_STOOD_BYTES,
  MARINE_FAUNA_LAND_BINDINGS, MARINE_FAUNA_SPEC, marineFaunaStandWGSL,
} from './wgsl/marine-fauna.js';

export const MARINE_FAUNA_FORMAT = 'waterworld.marine-fauna';
export const MARINE_FAUNA_VERSION = CONTINUUM_ATLAS_VERSION;

export const MARINE_FAUNA_TYPES = Object.freeze([
  'blue_tang',
  'parrotfish',
  'sergeant_major',
  'sea_bream',
  'atlantic_pollock',
  'spiny_lobster',
  'atlantic_lobster',
  'shore_crab',
  'blue_crab',
  'queen_conch',
  'giant_clam',
  'blue_mussel',
]);

export const MARINE_FAUNA_LAYERS = 12;
export const MARINE_FAUNA_GRID = Object.freeze([4, 3]); // 4x3 grid of 512x512 tiles = 2048x1536

// Quoted verbatim so build.mjs discovers, content-hashes, and publishes every file automatically.
export const MARINE_FAUNA_ASSETS = Object.freeze({
  'manifest.json': 'assets/marine-fauna/manifest.json',
  'atlas.bin.gz': 'assets/marine-fauna/atlas.bin.gz',
  'fauna-albedo.webp': 'assets/marine-fauna/fauna-albedo.webp',
  'fauna-detail.webp': 'assets/marine-fauna/fauna-detail.webp',
});

const MARINE_FAUNA_DESKTOP = Object.freeze({
  gridSide: 52, benthicCellM: 2.55, fishCellM: 4.10, maxDist: 42.0, fadeStart: 30.0, capacity: 3072,
});
const MARINE_FAUNA_MOBILE = Object.freeze({
  gridSide: 34, benthicCellM: 3.10, fishCellM: 4.80, maxDist: 30.0, fadeStart: 21.0, capacity: 1024,
});

const faunaUnit = (v, bits) => Math.max(0, Math.min((1 << bits) - 1, Math.round(Math.max(0, Math.min(1, v)) * ((1 << bits) - 1))));

export function packMarineFaunaColour(colour, alpha = 1) {
  const root = colour.map((c) => Math.sqrt(Math.max(0, c)));
  return (faunaUnit(root[0], 8) | (faunaUnit(root[1], 8) << 8) | (faunaUnit(root[2], 8) << 16) | (faunaUnit(alpha, 8) << 24)) >>> 0;
}

export function packMarineFaunaVertex({ colour, along, organ = 0 }) {
  const high = (faunaUnit(along, 8) | ((organ & 7) << 8)) >>> 0;
  const word = packMarineFaunaColour(colour, 1);
  return { high, word };
}

export function packMarineFaunaBody({ triangles, high, word, uv, wind, farWind, uvLow, uvScale, layer, animMode, iridescence, meanColour }, baked) {
  const corner = baked.welded.corner;
  const metaWord = ((layer & 15) | ((animMode & 3) << 8) | (faunaUnit(iridescence, 8) << 16)) >>> 0;
  const normUV = (src) => [
    Math.max(0, Math.min(1, (uv[src * 2] - uvLow[0]) / Math.max(uvScale[0], 1e-4))),
    Math.max(0, Math.min(1, (uv[src * 2 + 1] - uvLow[1]) / Math.max(uvScale[1], 1e-4))),
  ];
  return packContinuumBody({
    triangles,
    material: [
      metaWord,
      packMarineFaunaColour(meanColour, 1),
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

export function validateMarineFauna(manifest) {
  if (manifest?.format !== MARINE_FAUNA_FORMAT || manifest.version !== MARINE_FAUNA_VERSION) {
    throw Error('Invalid marine fauna manifest: rebake with scripts/prepare-marine-fauna.mjs');
  }
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== MARINE_FAUNA_TYPES.length) {
    throw Error(`Marine fauna needs ${MARINE_FAUNA_TYPES.length} prototypes, got ${types?.length}`);
  }
  types.forEach((t, id) => {
    if (t.id !== id || t.name !== MARINE_FAUNA_TYPES[id]) throw Error(`Marine fauna prototype ${id} mismatch`);
    if (!(t.clusters > 0) || !(t.chain?.baseTriangles >= 4) || !(t.chain.steps >= 1 && t.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Marine fauna prototype ${t.name} is incomplete`);
    }
    if (!(t.height > 0) || !(t.span > 0)) throw Error(`Marine fauna prototype ${t.name} missing height/span`);
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('Marine fauna atlas metadata is malformed');
  }
  return manifest;
}

export function loadMarineFauna({ assets = MARINE_FAUNA_ASSETS, fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets, validate: validateMarineFauna, label: 'marine fauna', fetchAsset });
}

export function requestMarineFaunaAtlas(device) {
  return requestContinuumAtlas(device, 'marine fauna', () => loadMarineFauna());
}

// Compute normalized regional sea-surface temperature in [0 = cold northern Downeast/Scotland, 0.45 = temperate/Iberia, 1 = tropical Caribbean].
export function marineFaunaWaterTempNorm(climateProfile = null, region = null) {
  const meanC = Number(climateProfile?.meanAnnualTempC);
  if (Number.isFinite(meanC)) return Math.max(0, Math.min(1, (meanC - 6.5) / 20.0));
  const cz = String(climateProfile?.climate ?? region?.climate ?? '').toLowerCase();
  if (cz === 'tropical') return 0.95;
  if (cz === 'subtropical') return 0.72;
  if (cz === 'mediterranean') return 0.48;
  if (cz === 'temperate') return 0.36;
  if (cz === 'boreal' || cz === 'subpolar' || cz === 'polar') return 0.10;
  const lat = Math.abs(Number(climateProfile?.latitude ?? region?.latitude ?? 20));
  if (Number.isFinite(lat)) return Math.max(0, Math.min(1, 1 - (lat - 12) / 36));
  return 0.5;
}

// 100% GPU WebKit/iOS-safe 4x3 tile-grid slicer & linear-space mipmap generator (zero Canvas2D premultiplication!).
// Split into sequential albedo + detail compute passes so mobile never holds two 4K bitmaps or staging textures at once;
// stores sqrt-encoded linear RGB + safe-alpha in rgba8unorm (halving VRAM across desktop & mobile with zero banding).
const FAUNA_ALBEDO_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var faunaInitAlbedo: texture_2d<f32>;
@group(0) @binding(1) var faunaInitColourOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> faunaInitParams: vec4u;
fn faunaSrgbToLin(c: vec3f) -> vec3f {
  return select(pow((c + vec3f(0.055)) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn faunaUnpackSafeAlpha(a: f32) -> f32 {
  return clamp((a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0);
}
@compute @workgroup_size(8, 8, 1) fn faunaAlbedoInit(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(faunaInitColourOut);
  if (any(id.xy >= size) || id.z >= faunaInitParams.w) { return; }
  let cols = max(faunaInitParams.x, 1u);
  let tile = i32(faunaInitParams.y);
  let step = max(i32(faunaInitParams.z), 1);
  let layer = i32(id.z);
  let origin = vec2i((layer % i32(cols)) * tile, (layer / i32(cols)) * tile);
  let base = origin + vec2i(id.xy) * step;
  let hi = origin + vec2i(tile - 1);
  var colSum = vec4f(0.0);
  for (var dy = 0; dy < step; dy++) {
    for (var dx = 0; dx < step; dx++) {
      let q = min(base + vec2i(dx, dy), hi);
      let c = textureLoad(faunaInitAlbedo, q, 0);
      colSum += vec4f(faunaSrgbToLin(c.rgb), faunaUnpackSafeAlpha(c.a));
    }
  }
  let inv = 1.0 / f32(step * step);
  let avg = colSum * inv;
  textureStore(faunaInitColourOut, vec2i(id.xy), layer, vec4f(sqrt(clamp(avg.rgb, vec3f(0.0), vec3f(1.0))), clamp(avg.a, 0.0, 1.0)));
}
`;

const FAUNA_DETAIL_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var faunaInitDetail: texture_2d<f32>;
@group(0) @binding(1) var faunaInitDetailOut: texture_storage_2d_array<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> faunaInitParams: vec4u;
fn faunaUnpackSafeAlpha(a: f32) -> f32 {
  return clamp((a - 128.0 / 255.0) * (255.0 / 127.0), 0.0, 1.0);
}
@compute @workgroup_size(8, 8, 1) fn faunaDetailInit(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(faunaInitDetailOut);
  if (any(id.xy >= size) || id.z >= faunaInitParams.w) { return; }
  let cols = max(faunaInitParams.x, 1u);
  let tile = i32(faunaInitParams.y);
  let step = max(i32(faunaInitParams.z), 1);
  let layer = i32(id.z);
  let origin = vec2i((layer % i32(cols)) * tile, (layer / i32(cols)) * tile);
  let base = origin + vec2i(id.xy) * step;
  let hi = origin + vec2i(tile - 1);
  var nrmSum = vec3f(0.0);
  var rghSum = 0.0;
  for (var dy = 0; dy < step; dy++) {
    for (var dx = 0; dx < step; dx++) {
      let q = min(base + vec2i(dx, dy), hi);
      let d = textureLoad(faunaInitDetail, q, 0);
      nrmSum += normalize(d.xyz * 2.0 - 1.0);
      rghSum += faunaUnpackSafeAlpha(d.a);
    }
  }
  let inv = 1.0 / f32(step * step);
  let nAvg = normalize(nrmSum + vec3f(0.0, 0.0, 1e-4));
  textureStore(faunaInitDetailOut, vec2i(id.xy), layer, vec4f((nAvg * 127.0 + vec3f(128.0)) / 255.0, rghSum * inv));
}
`;

const FAUNA_ALBEDO_MIPS_WGSL = /* wgsl */ `
@group(0) @binding(0) var faunaMipAlbedo: texture_2d_array<f32>;
@group(0) @binding(1) var faunaMipColourOut: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(8, 8, 1) fn faunaAlbedoMips(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(faunaMipColourOut);
  if (any(id.xy >= size) || id.z >= textureNumLayers(faunaMipColourOut)) { return; }
  let edge = vec2i(textureDimensions(faunaMipAlbedo)) - 1;
  let p = vec2i(id.xy) * 2;
  let layer = i32(id.z);
  var col = vec4f(0.0);
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let c = textureLoad(faunaMipAlbedo, min(p + vec2i(x, y), edge), layer, 0);
      col += vec4f(c.rgb * c.rgb, c.a);
    }
  }
  let avg = col * 0.25;
  textureStore(faunaMipColourOut, vec2i(id.xy), layer, vec4f(sqrt(clamp(avg.rgb, vec3f(0.0), vec3f(1.0))), clamp(avg.a, 0.0, 1.0)));
}
`;

const FAUNA_DETAIL_MIPS_WGSL = /* wgsl */ `
@group(0) @binding(0) var faunaMipDetail: texture_2d_array<f32>;
@group(0) @binding(1) var faunaMipDetailOut: texture_storage_2d_array<rgba8unorm, write>;
@compute @workgroup_size(8, 8, 1) fn faunaDetailMips(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(faunaMipDetailOut);
  if (any(id.xy >= size) || id.z >= textureNumLayers(faunaMipDetailOut)) { return; }
  let edge = vec2i(textureDimensions(faunaMipDetail)) - 1;
  let p = vec2i(id.xy) * 2;
  let layer = i32(id.z);
  var nrm = vec3f(0.0);
  var rgh = 0.0;
  for (var y = 0; y < 2; y++) {
    for (var x = 0; x < 2; x++) {
      let d = textureLoad(faunaMipDetail, min(p + vec2i(x, y), edge), layer, 0);
      nrm += d.xyz * (255.0 / 127.0) - vec3f(128.0 / 127.0);
      rgh += d.a;
    }
  }
  let nAvg = normalize(nrm + vec3f(0.0, 0.0, 1e-4));
  textureStore(faunaMipDetailOut, vec2i(id.xy), layer, vec4f((nAvg * 127.0 + vec3f(128.0)) / 255.0, rgh * 0.25));
}
`;

export function requestMarineFaunaTextures(device, shader, isMobile = false) {
  return requestOnce(device, isMobile ? 'marine fauna PBR textures mobile' : 'marine fauna PBR textures', async () => {
    const [cols, rows] = MARINE_FAUNA_GRID;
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
      shader(FAUNA_ALBEDO_INIT_WGSL, 'marine fauna albedo init').then((module) => (
        device.createComputePipelineAsync({ label: 'fauna albedo init', layout: 'auto', compute: { module, entryPoint: 'faunaAlbedoInit' } })
      )),
      shader(FAUNA_DETAIL_INIT_WGSL, 'marine fauna detail init').then((module) => (
        device.createComputePipelineAsync({ label: 'fauna detail init', layout: 'auto', compute: { module, entryPoint: 'faunaDetailInit' } })
      )),
      shader(FAUNA_ALBEDO_MIPS_WGSL, 'marine fauna albedo mips').then((module) => (
        device.createComputePipelineAsync({ label: 'fauna albedo mips', layout: 'auto', compute: { module, entryPoint: 'faunaAlbedoMips' } })
      )),
      shader(FAUNA_DETAIL_MIPS_WGSL, 'marine fauna detail mips').then((module) => (
        device.createComputePipelineAsync({ label: 'fauna detail mips', layout: 'auto', compute: { module, entryPoint: 'faunaDetailMips' } })
      )),
    ]);

    const T = GPUTextureUsage;
    const B = GPUBufferUsage;
    const mipView = (tex, level) => tex.createView({ dimension: '2d-array', baseMipLevel: level, mipLevelCount: 1 });

    // Strictly sequential decode -> GPU slice+mips -> destroy staging so mobile peaks at <2 MB instead of 192 MB!
    const uploadChannel = async (url, label, initPipe, mipPipe) => {
      const bmp = await decodeBitmap(url);
      const tileSize = Math.floor(bmp.width / cols);
      const targetOut = isMobile ? Math.min(tileSize, mobileTargetTile) : Math.min(tileSize, 512);
      const step = Math.max(1, Math.floor(tileSize / targetOut));
      const outSize = Math.floor(tileSize / step);
      const levels = 1 + Math.floor(Math.log2(outSize));
      const raw = device.createTexture({ label: `fauna raw ${label}`, size: [bmp.width, bmp.height], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST | T.RENDER_ATTACHMENT });
      const paramsBuf = device.createBuffer({ label: `fauna ${label} params`, size: 16, usage: B.UNIFORM | B.COPY_DST });
      try {
        device.queue.copyExternalImageToTexture({ source: bmp }, { texture: raw }, [bmp.width, bmp.height]);
      } finally {
        bmp.close?.();
      }
      device.queue.writeBuffer(paramsBuf, 0, new Uint32Array([cols, tileSize, step, MARINE_FAUNA_LAYERS]));
      const dst = device.createTexture({ label: `marine fauna ${label}`, size: [outSize, outSize, MARINE_FAUNA_LAYERS], format: 'rgba8unorm', mipLevelCount: levels, usage: T.TEXTURE_BINDING | T.STORAGE_BINDING });
      try {
        const encoder = device.createCommandEncoder({ label: `marine fauna ${label} mips` });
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
        pass.dispatchWorkgroups(Math.ceil(outSize / 8), Math.ceil(outSize / 8), MARINE_FAUNA_LAYERS);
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
          pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(w / 8), MARINE_FAUNA_LAYERS);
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

    const albedoTex = await uploadChannel(MARINE_FAUNA_ASSETS['fauna-albedo.webp'], 'albedo', albInitPipe, albMipPipe);
    const detailTex = await uploadChannel(MARINE_FAUNA_ASSETS['fauna-detail.webp'], 'detail', detInitPipe, detMipPipe);

    const repeatSampler = device.createSampler({
      label: 'marine fauna uv sampler',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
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

export function requestMarineFaunaStandPrograms(device, shader) {
  return requestOnce(device, 'marine fauna stand', async () => {
    const C = GPUShaderStage.COMPUTE;
    const buf = (binding, type) => ({ binding, visibility: C, buffer: { type } });
    const tex = (binding, sampleType, viewDimension = '2d') => ({ binding, visibility: C, texture: { sampleType, viewDimension } });
    const samp = (binding, type = 'filtering') => ({ binding, visibility: C, sampler: { type } });
    const resetLayout = device.createBindGroupLayout({
      label: 'marine fauna reset',
      entries: [buf(11, 'storage')],
    });
    const standLayout = device.createBindGroupLayout({
      label: 'marine fauna stand',
      entries: [
        buf(0, 'uniform'), buf(1, 'uniform'), tex(2, 'unfilterable-float'),
        buf(3, 'uniform'), buf(4, 'read-only-storage'),
        tex(5, 'float'), samp(6), tex(7, 'unfilterable-float', '2d-array'),
        buf(8, 'uniform'), buf(9, 'storage'), buf(10, 'storage'), buf(11, 'storage'),
        tex(12, 'float', '2d-array'), samp(13), tex(14, 'float'),
      ],
    });
    const module = await shader(marineFaunaStandWGSL(), 'marine fauna stand');
    const reset = await device.createComputePipelineAsync({
      label: 'marine fauna reset',
      layout: device.createPipelineLayout({ label: 'marine fauna reset', bindGroupLayouts: [resetLayout] }),
      compute: { module, entryPoint: 'marineFaunaReset' },
    });
    const stand = await device.createComputePipelineAsync({
      label: 'marine fauna stand',
      layout: device.createPipelineLayout({ label: 'marine fauna stand', bindGroupLayouts: [standLayout] }),
      compute: { module, entryPoint: 'marineFaunaStand' },
    });
    return { resetLayout, standLayout, reset, stand };
  });
}

// Runtime GPU shallow-water marine fauna continuum manager owned by terrain.js.
export function marineFaunaBasinCode(region = null, climateProfile = null) {
  const lat = Number(climateProfile?.latitude ?? region?.latitude);
  const lon = Number(climateProfile?.longitude ?? region?.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  if (lat >= 30 && lat <= 46 && lon >= -5.5 && lon <= 38) return 3; // Mediterranean
  if (lon >= 30 && lon <= 155 && lat >= -45 && lat <= 42) return 1; // Indo-Pacific
  if (lon <= -102 || (lon <= -70 && lat <= 18 && lat >= -56 && !(lat >= 8 && lon >= -85))) return 2; // Eastern Pacific
  return 0; // Atlantic / Caribbean
}

export async function createMarineFauna({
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
    requestMarineFaunaAtlas(device),
    requestMarineFaunaTextures(device, shader, isMobile),
  ]);
  const pages = atlas.pages.length;
  const resolvedWO = await Promise.resolve(waterOptics).catch(() => null);
  const [programs, view, standPrograms, capture] = await Promise.all([
    requestContinuumPrograms({ device, shader, shadowFormat, pages }),
    requestContinuumView({ device, shader, material: MARINE_FAUNA_SPEC, format, samples, shadowFormat, pages }),
    requestMarineFaunaStandPrograms(device, shader),
    resolvedWO?.captureComposed ? requestContinuumCapture(resolvedWO, MARINE_FAUNA_SPEC, pages).catch((e) => { console.error('marine fauna capture', e); return null; }) : Promise.resolve(null),
  ]);

  const preset = isMobile ? MARINE_FAUNA_MOBILE : MARINE_FAUNA_DESKTOP;
  const { capacity, gridSide, benthicCellM, fishCellM, maxDist, fadeStart } = preset;
  const typeCounts = Array.from({ length: atlas.types.length }, () => Math.ceil(capacity / atlas.types.length));
  const { room } = continuumRoom(atlas.types, typeCounts);

  const land0 = new Map(resources);
  const frame = land0.get(0)?.buffer;
  const shadowUniform = casterShadowUniform ?? land0.get(19)?.buffer;
  if (!frame || !shadowUniform) throw Error('Marine fauna requires frame & landShadow uniforms');

  const B = GPUBufferUsage;
  const mkBuf = (label, size, usage, data = null) => {
    const b = device.createBuffer({ label, size: Math.max(16, size), usage });
    if (data?.byteLength) device.queue.writeBuffer(b, 0, data);
    return b;
  };

  const fbShelter = device.createTexture({ label: 'marine fauna fallback shelter', size: [1, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const fbShelterView = fbShelter.createView();
  const fbSeaDisp = device.createTexture({ label: 'marine fauna fallback sea disp', size: [1, 1, CASCADES], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  const fbSeaDispView = fbSeaDisp.createView({ dimension: '2d-array' });
  const fbRocky = device.createTexture({ label: 'marine fauna fallback rocky shore', size: [1, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: fbRocky }, new Uint8Array([0]), { bytesPerRow: 1 }, [1, 1]);
  const fbRockyView = fbRocky.createView();
  const fbSamp = device.createSampler({ label: 'marine fauna fallback samp', magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

  let destroyed = false;
  let rockyTex = null;
  let rockyView = fbRockyView;
  let hasRockyMask = false;
  function uploadRockyShore(mask, side) {
    if (destroyed) return;
    if (mask?.byteLength && side > 0 && mask.byteLength >= side * side) {
      if (!rockyTex || rockyTex.width !== side || rockyTex.height !== side) {
        rockyTex?.destroy();
        rockyTex = device.createTexture({ label: 'marine fauna rocky shore mask', size: [side, side], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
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
    poseRoom: capacity * MARINE_FAUNA_POSE,
    frame,
    shadowUniform,
    samples,
    label: 'marine fauna',
    written: true,
    profile: 'marineFauna',
  });
  scene.setCount(capacity);
  scene.setShadows(false);

  const stoodBuf = mkBuf('marine fauna stood', MARINE_FAUNA_STOOD_BYTES, B.STORAGE | B.COPY_SRC | B.INDIRECT);
  const cfgData = new ArrayBuffer(MARINE_FAUNA_CFG_BYTES);
  const cfgF = new Float32Array(cfgData), cfgU = new Uint32Array(cfgData);
  const countsFlags = () => (oceanBridge?.dispView ? 1 : 0) | (hasRockyMask ? 2 : 0);
  const tempNorm = marineFaunaWaterTempNorm(climateProfile, region);
  const absLat = Math.abs(Number(climateProfile?.latitude ?? region?.latitude ?? 20)) || 20;
  const basinCode = marineFaunaBasinCode(region, climateProfile);
  cfgF.set([benthicCellM, gridSide * 0.5, maxDist, fadeStart], 0);
  cfgU.set([capacity, gridSide, coastalField ? 1 : 0, countsFlags()], 4);
  const win = coastalField?.window ?? [0, 0, 6144, tempNorm >= 0.66 ? 0.85 : 0.20];
  cfgF.set([win[0], win[1], win[2], win[3]], 8);
  cfgF.set([tempNorm, fishCellM, absLat, basinCode], 12);
  for (let i = 0; i < Math.min(12, atlas.manifest.types.length); i++) {
    cfgF[16 + i] = atlas.manifest.types[i].height ?? 0.2;
    cfgF[28 + i] = atlas.manifest.types[i].span ?? 0.3;
  }
  const cfgBuf = mkBuf('marine fauna cfg', MARINE_FAUNA_CFG_BYTES, B.UNIFORM | B.COPY_DST, new Uint8Array(cfgData));

  const resetGroup = device.createBindGroup({
    label: 'marine fauna reset',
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
      label: 'marine fauna stand',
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
    const viewEntries = [...MARINE_FAUNA_LAND_BINDINGS, 10, 11, 12].map((b) => ({
      binding: b,
      resource: ownView.get(b) ?? land.get(b),
    }));
    sceneGroup = device.createBindGroup({
      label: 'marine fauna view',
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
    stoodBuf,
    stats: {
      prototypes: atlas.manifest.types.length,
      atlasBytes: atlas.atlasBytes,
      capacity,
      gridSide,
      maxDist,
      waterTempNorm: tempNorm,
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
      const nextT = marineFaunaWaterTempNorm(nextClimate, nextRegion);
      const nextLat = Math.abs(Number(nextClimate?.latitude ?? nextRegion?.latitude ?? 20)) || 20;
      const nextBasin = marineFaunaBasinCode(nextRegion, nextClimate);
      cfgF[12] = nextT;
      cfgF[14] = nextLat;
      cfgF[15] = nextBasin;
      device.queue.writeBuffer(cfgBuf, 48, cfgData, 48, 16);
    },
    setRockyShore(mask, side) {
      uploadRockyShore(mask, side);
      cfgU[7] = countsFlags();
      device.queue.writeBuffer(cfgBuf, 16, cfgData, 16, 16);
      buildGroups();
    },
    setWorldOffset(x, z) { scene.setWorldOffset(x, z); },
    setAim(fall) { scene.setAim(fall); },
    encode(pass) {
      if (destroyed || !standGroup) return;
      if (curCoastal?.window) {
        const w = curCoastal.window;
        if (cfgF[8] !== w[0] || cfgF[9] !== w[1] || cfgF[10] !== w[2] || cfgF[11] !== w[3] || cfgU[6] !== 1) {
          cfgU[6] = 1;
          cfgF.set([w[0], w[1], w[2], w[3]], 8);
          device.queue.writeBuffer(cfgBuf, 16, cfgData, 16, 32);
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
