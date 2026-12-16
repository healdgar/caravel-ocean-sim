// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Per-species 3D Botanical Flora Continuum (AGENTS.md rules 1-3):
//   - Compact (~1 MB) baked atlas of 16 individual botanical species archetypes grown from scripts/prepare-sward.mjs
//     morphology (folded 3-column V-midrib leaves, prostrate basal rosettes, nodding wild-oat/brome/cocksfoot/ryegrass
//     /ribwort/broomsedge/paspalum/sedge/sandbur 3D panicles & multi-petal ox-eye daisies/scarlet poppies/clover/thyme).
//   - Zero 4 m square tiles, zero grain pop-ins: GPU stand compute pass places individual plants continuously about the
//     eye from world-locked hashes, cut by the shared One-Continuum pipeline (clusters -> far morph -> splat + shadows),
//     with live semantic seasonal organ morphing synced to js/meadow-phenology.js.
import { requestOnce } from './gpu-program-cache.js';
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE,
  continuumFloatWord, continuumRoom, loadContinuumAtlas, packContinuumBody,
} from './continuum-format.js';
import {
  createContinuumScene, requestContinuumAtlas, requestContinuumPrograms, requestContinuumView,
} from './continuum-scene.js';
import { CONTINUUM_WIND_DRAPED_POSE } from './wgsl/continuum-wind.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import { continuumGroundView } from './continuum-ground.js';
import {
  BOTANICAL_ORGAN, BOTANICAL_FLORA_TYPES, BOTANICAL_FLORA_SEASON_BYTES, packBotanicalFloraSeason,
} from './meadow-phenology.js';
import {
  BOTANICAL_FLORA_POSE, BOTANICAL_FLORA_CFG_BYTES, BOTANICAL_FLORA_STOOD_BYTES, BOTANICAL_FLORA_MATERIAL,
  BOTANICAL_FLORA_LAND_BINDINGS, BOTANICAL_FLORA_SPEC, botanicalFloraStandWGSL,
} from './wgsl/botanical-flora.js';

export const BOTANICAL_FLORA_FORMAT = 'waterworld.botanical-flora';
export const BOTANICAL_FLORA_VERSION = CONTINUUM_ATLAS_VERSION;
export const BOTANICAL_FLORA_ASSETS = Object.freeze({
  'manifest.json': 'assets/botanical-flora/manifest.json',
  'atlas.bin.gz': 'assets/botanical-flora/atlas.bin.gz',
});

// Stand window around the eye reaching into the baked 18-step progressive far continuum; dissolves seamlessly via MSAA into the matching GPU sward.
const BOTANICAL_FLORA_DESKTOP = Object.freeze({ gridSide: 80, cellM: 0.60, maxDist: 24.0, fadeStart: 15.5, capacity: 6144 });
const BOTANICAL_FLORA_SECONDARY = Object.freeze({ gridSide: 56, cellM: 0.66, maxDist: 18.5, fadeStart: 12.0, capacity: 2048 });
const BOTANICAL_FLORA_MOBILE = Object.freeze({ gridSide: 48, cellM: 0.68, maxDist: 16.0, fadeStart: 10.0, capacity: 1280 });

const floraUnit = (v, bits) => Math.max(0, Math.min((1 << bits) - 1, Math.round(Math.max(0, Math.min(1, v)) * ((1 << bits) - 1))));

// Packs a botanical flora vertex's material words:
//   high (16 bits): along [0..7] | organClass [8..10] | organSeed [11..15]
//   word (32 bits): sqrt-encoded linear RGB [0..23] | acrossFold [24..31] (0 at midrib crease, 255 at blade edge)
export function botanicalFloraVertex({ colour, along, organ = BOTANICAL_ORGAN.LIVE, organSeed = 0.5, acrossFold = 0.5 }) {
  const high = (floraUnit(along, 8) | ((organ & 7) << 8) | (floraUnit(organSeed, 5) << 11)) >>> 0;
  const root = colour.map((c) => Math.sqrt(Math.max(0, c)));
  const word = (floraUnit(root[0], 8) | (floraUnit(root[1], 8) << 8) | (floraUnit(root[2], 8) << 16) | (floraUnit(acrossFold, 8) << 24)) >>> 0;
  return { high, word };
}

export function packBotanicalFloraColour(colour, alpha = 1) {
  const root = colour.map((c) => Math.sqrt(Math.max(0, c)));
  return (floraUnit(root[0], 8) | (floraUnit(root[1], 8) << 8) | (floraUnit(root[2], 8) << 16) | (floraUnit(alpha, 8) << 24)) >>> 0;
}

export function packBotanicalFloraBody({ triangles, frame, high, word, wind, farWind, sway, role, topColour, headColour }, baked) {
  return packContinuumBody({
    triangles,
    frame,
    material: [
      continuumFloatWord(sway),
      role >>> 0,
      packBotanicalFloraColour(topColour),
      packBotanicalFloraColour(headColour),
    ],
    vertex: (v) => ({ high: high[v], word: word[v] }),
    streams: { wind: (v) => [wind[v]] },
    farStreams: { wind: (i) => [farWind[i]] },
  }, baked);
}

export function validateBotanicalFlora(manifest) {
  if (manifest?.format !== BOTANICAL_FLORA_FORMAT || manifest.version !== BOTANICAL_FLORA_VERSION) {
    throw Error('Invalid botanical flora manifest: rebake with scripts/prepare-botanical-flora.mjs');
  }
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== BOTANICAL_FLORA_TYPES.length) {
    throw Error(`Botanical flora needs ${BOTANICAL_FLORA_TYPES.length} archetypes, got ${types?.length}`);
  }
  types.forEach((t, id) => {
    if (t.id !== id || t.name !== BOTANICAL_FLORA_TYPES[id]) throw Error(`Botanical flora archetype ${id} mismatch`);
    if (!(t.clusters > 0) || !(t.chain?.baseTriangles >= 4) || !(t.chain.steps >= 1 && t.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Botanical flora archetype ${t.name} is incomplete`);
    }
    if (!(t.height > 0) || !(t.sway >= 0)) throw Error(`Botanical flora archetype ${t.name} missing height/sway`);
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('Botanical flora atlas metadata is malformed');
  }
  return manifest;
}

export function loadBotanicalFlora({ assets = BOTANICAL_FLORA_ASSETS, fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets, validate: validateBotanicalFlora, label: 'botanical flora', fetchAsset });
}

export function requestBotanicalFloraAtlas(device) {
  return requestContinuumAtlas(device, 'botanical flora', () => loadBotanicalFlora(), { cones: true });
}

export function requestBotanicalFloraStandPrograms(device, shader) {
  return requestOnce(device, 'botanical flora stand', async () => {
    const C = GPUShaderStage.COMPUTE;
    const buf = (binding, type) => ({ binding, visibility: C, buffer: { type } });
    const tex = (binding, sampleType, viewDimension = '2d') => ({ binding, visibility: C, texture: { sampleType, viewDimension } });
    const samp = (binding, type = 'filtering') => ({ binding, visibility: C, sampler: { type } });
    const resetLayout = device.createBindGroupLayout({
      label: 'botanical flora reset',
      entries: [buf(15, 'storage')],
    });
    const standLayout = device.createBindGroupLayout({
      label: 'botanical flora stand',
      entries: [
        buf(0, 'uniform'), buf(1, 'uniform'), buf(2, 'uniform'),
        tex(3, 'unfilterable-float'), tex(4, 'float'), tex(5, 'float'), samp(6),
        tex(7, 'unfilterable-float', '2d-array'),
        buf(8, 'uniform'), tex(9, 'sint'), tex(10, 'float', '2d-array'),
        buf(11, 'uniform'), buf(12, 'uniform'),
        buf(13, 'storage'), buf(14, 'storage'), buf(15, 'storage'),
      ],
    });
    const module = await shader(botanicalFloraStandWGSL(), 'botanical flora stand');
    const reset = await device.createComputePipelineAsync({
      label: 'botanical flora reset',
      layout: device.createPipelineLayout({ label: 'botanical flora reset', bindGroupLayouts: [resetLayout] }),
      compute: { module, entryPoint: 'botanicalFloraReset' },
    });
    const stand = await device.createComputePipelineAsync({
      label: 'botanical flora stand',
      layout: device.createPipelineLayout({ label: 'botanical flora stand', bindGroupLayouts: [standLayout] }),
      compute: { module, entryPoint: 'botanicalFloraStand' },
    });
    return { resetLayout, standLayout, reset, stand };
  });
}

// Runtime GPU botanical flora continuum manager owned alongside meadowGrass.
export async function createBotanicalFlora({
  device,
  shader,
  swardName = 'portugal',
  cfgBuf,
  nearDomain,
  elevationView,
  coverView,
  groundView,
  wakeBuf,
  craterLookupView,
  craterFieldView,
  resources,
  clouds,
  format = 'rgba16float',
  samples = 4,
  shadowFormat = LAND_SHADOW_FORMAT,
  shadowUniform: casterShadowUniform = null,
  isMobile = false,
  isSecondary = false,
  day = 90,
  climate = null,
  latitude = 39,
}) {
  const atlas = await requestBotanicalFloraAtlas(device);
  const pages = atlas.pages.length;
  const [programs, view, standPrograms] = await Promise.all([
    requestContinuumPrograms({ device, shader, shadowFormat, pages }),
    requestContinuumView({ device, shader, material: BOTANICAL_FLORA_SPEC, format, samples, shadowFormat, pages }),
    requestBotanicalFloraStandPrograms(device, shader),
  ]);

  const preset = isMobile ? BOTANICAL_FLORA_MOBILE : isSecondary ? BOTANICAL_FLORA_SECONDARY : BOTANICAL_FLORA_DESKTOP;
  const { capacity, gridSide, cellM, maxDist, fadeStart } = preset;
  const typeCounts = Array.from({ length: atlas.types.length }, () => Math.ceil(capacity / atlas.types.length));
  const { room } = continuumRoom(atlas.types, typeCounts);

  const land0 = new Map(resources);
  const frame = land0.get(0)?.buffer;
  const shadowUniform = casterShadowUniform ?? land0.get(19)?.buffer;
  if (!frame || !shadowUniform) throw Error('Botanical flora requires frame & landShadow uniforms');

  const B = GPUBufferUsage;
  const mkBuf = (label, size, usage, data = null) => {
    const b = device.createBuffer({ label, size: Math.max(16, size), usage });
    if (data?.byteLength) device.queue.writeBuffer(b, 0, data);
    return b;
  };

  const label = isSecondary ? 'botanical flora secondary' : 'botanical flora';
  const scene = createContinuumScene({
    device,
    atlas,
    programs,
    capacity,
    room,
    view,
    poseRoom: capacity * BOTANICAL_FLORA_POSE,
    frame,
    shadowUniform,
    samples,
    label,
    written: true,
    profile: 'meadow',
  });
  scene.setCount(capacity);
  // Flora receives full tree/building/ship/cloud shadows & analytic canopy self-shadowing; skip shadow-map casting so
  // sub-texel blades never cast coarse shadow-map blobs (list 4) onto the sward.
  scene.setShadows(false);

  const stoodBuf = mkBuf(`${label} stood`, BOTANICAL_FLORA_STOOD_BYTES, B.STORAGE | B.COPY_SRC | B.INDIRECT);
  const floraCfgData = new ArrayBuffer(BOTANICAL_FLORA_CFG_BYTES);
  const floraCfgF = new Float32Array(floraCfgData), floraCfgU = new Uint32Array(floraCfgData);
  floraCfgF.set([cellM, gridSide * 0.5, maxDist, fadeStart], 0);
  floraCfgU.set([capacity, swardName === 'tropical' ? 1 : 0, gridSide, 0], 4);
  for (let i = 0; i < Math.min(16, atlas.manifest.types.length); i++) {
    floraCfgF[8 + i] = atlas.manifest.types[i].sway ?? 0.35;
    floraCfgF[24 + i] = atlas.manifest.types[i].height ?? 0.5;
    floraCfgF[40 + i] = atlas.manifest.types[i].span ?? 1.0;
  }
  const floraCfgBuf = mkBuf(`${label} cfg`, BOTANICAL_FLORA_CFG_BYTES, B.UNIFORM | B.COPY_DST, new Uint8Array(floraCfgData));

  const seasonF = new Float32Array(BOTANICAL_FLORA_SEASON_BYTES / 4);
  packBotanicalFloraSeason(swardName, day, climate, latitude, seasonF);
  const seasonBuf = mkBuf(`${label} season`, BOTANICAL_FLORA_SEASON_BYTES, B.UNIFORM | B.COPY_DST, new Uint8Array(seasonF.buffer));

  const resetGroup = device.createBindGroup({
    label: `${label} reset`,
    layout: standPrograms.resetLayout,
    entries: [{ binding: 15, resource: { buffer: stoodBuf } }],
  });

  const cloudGroup = clouds.bindVolume(view.pipeline, 'shadow');
  let curResources = resources;
  let curElevationView = elevationView;
  let curCraterLookup = craterLookupView;
  let curCraterField = craterFieldView;
  let standGroup = null;
  let sceneGroup = null;
  let destroyed = false;

  function buildGroups() {
    if (destroyed || !curElevationView) return;
    const land = new Map(curResources);
    standGroup = device.createBindGroup({
      label: `${label} stand`,
      layout: standPrograms.standLayout,
      entries: [
        { binding: 0, resource: land.get(0) },
        { binding: 1, resource: { buffer: cfgBuf } },
        { binding: 2, resource: { buffer: nearDomain } },
        { binding: 3, resource: curElevationView },
        { binding: 4, resource: coverView },
        { binding: 5, resource: groundView },
        { binding: 6, resource: land.get(8) },
        { binding: 7, resource: continuumGroundView(device) },
        { binding: 8, resource: { buffer: wakeBuf } },
        { binding: 9, resource: curCraterLookup },
        { binding: 10, resource: curCraterField },
        { binding: 11, resource: { buffer: floraCfgBuf } },
        { binding: 12, resource: { buffer: seasonBuf } },
        { binding: 13, resource: { buffer: scene.records } },
        { binding: 14, resource: { buffer: scene.poses } },
        { binding: 15, resource: { buffer: stoodBuf } },
      ],
    });
    const ownView = new Map([
      [10, { buffer: cfgBuf }],
      [11, { buffer: seasonBuf }],
    ]);
    sceneGroup = device.createBindGroup({
      label: `${label} view`,
      layout: view.pipeline.getBindGroupLayout(0),
      entries: [...BOTANICAL_FLORA_LAND_BINDINGS, 10, 11].map((b) => ({ binding: b, resource: ownView.get(b) ?? land.get(b) })),
    });
  }
  buildGroups();

  const gx = Math.ceil(gridSide / 8), gy = Math.ceil(gridSide / 8);

  return {
    atlas,
    scene,
    stats: {
      archetypes: atlas.manifest.types.length,
      atlasBytes: atlas.atlasBytes,
      capacity,
      gridSide,
      maxDist,
    },
    rebind({ resources: nextRes, elevationView: nextElev, craterLookupView: nextCL, craterFieldView: nextCF } = {}) {
      if (nextRes) curResources = nextRes;
      if (nextElev) curElevationView = nextElev;
      if (nextCL) curCraterLookup = nextCL;
      if (nextCF) curCraterField = nextCF;
      buildGroups();
    },
    setSeason(nextDay, nextClimate, nextLatitude, drought = 0) {
      if (destroyed) return;
      packBotanicalFloraSeason(swardName, nextDay, nextClimate, nextLatitude, seasonF, drought);
      device.queue.writeBuffer(seasonBuf, 0, seasonF);
    },
    setWorldOffset(x, z) { scene.setWorldOffset(x, z); },
    setAim(fall) { scene.setAim(fall); },
    encode(pass) {
      if (destroyed || !standGroup) return;
      pass.setPipeline(standPrograms.reset);
      pass.setBindGroup(0, resetGroup);
      pass.dispatchWorkgroups(1);
      pass.setPipeline(standPrograms.stand);
      pass.setBindGroup(0, standGroup);
      pass.dispatchWorkgroups(gx, gy);
      scene.encode(pass, { buffer: stoodBuf });
    },
    draw(pass) {
      if (destroyed || !sceneGroup) return;
      scene.draw(pass, sceneGroup, cloudGroup);
    },
    drawShadow(pass) {
      if (destroyed || isMobile || isSecondary) return;
      scene.drawShadow(pass);
    },
    continuumDraws() { return destroyed ? [] : scene.continuumDraws(); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      scene.destroy();
      for (const b of [stoodBuf, floraCfgBuf, seasonBuf]) b.destroy();
    },
  };
}
