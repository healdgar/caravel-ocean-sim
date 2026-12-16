// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Live 3D GPU-driven field armies, standing royal/noble household hosts, siege lines, and marching columns
// from Castle & Commons (`W.armies`, exposed via `boardLife.armies()`). Every rendered commander and soldier
// is drawn through the One Continuum on the GPU with zero fake scenery units: only hosts actually living in `W.armies`
// exist here, carrying real named Castle & Commons souls clickable in `folkCard`. A host is drawn as the people it is
// raised from: a town's host in the `soldier` & `captain` bodies and its house's heraldic livery (`sigilHue`); the host
// of an earthen town of the land's own peoples in their body, dress, skin and hair (js/indigenous-dress.js), unbearded.
import { CREW_ACTOR_FLOATS, indigenousArchetypeForCulture } from './crew.js';
import { CREW_JOINT_COUNT } from './crew-skeleton.js';
import { createCrewClipPipeline, createCrewClipBatch } from './crew-clip-pose.js';
import { packCrewFaceW } from './crew-components.js';
import { DRESS_MASK_SCALE, indigenousDress } from './indigenous-dress.js';
import {
  CREW_CONTINUUM_ORDER_IMPORTANT, createCrewContinuumBatch, loadCrewContinuumBodies, requestCrewContinuumPipelines,
} from './crew-continuum-draw.js';
import { CREW_CONTINUUM_IDENTITY_SHIFT, CREW_CONTINUUM_AGE_SHIFT } from './wgsl/crew-continuum.js';

const MAX_ARMY_SOLDIERS = 256;
const MAX_ARMY_COMMANDERS = 24;
const MAX_SOLDIERS_PER_HOST = 36;
const MAX_GARRISON_SOLDIERS_PER_HOST = 14;
const BOARD_ARMY_SEED_FLOATS = 12;

// GPU compute pass advancing marching formation stride, garrison watch patrols, grounded narrow-stance contrapposto
// idle weight-shifts, subtle look-around yaw sway, sloped ground footing, and clip frames directly in GPU storage
// buffers with zero per-frame JS soldier loops (AGENTS.md rule 2).
const BOARD_ARMY_STEP_WGSL = /* wgsl */`
struct BoardArmySeed {
  basePosYaw: vec4f, // x: baseX, y: baseY, z: baseZ, w: baseYaw
  motion: vec4f,     // x: scale, y: mode (0=stand watch, 0.5=garrison patrol, 1=march), z: timeOffset, w: walkOffset
  slope: vec4f,      // x: dydx, y: dydz, z: walkWeight, w: patrolAmp (or contrapposto stance phase 0 / 0.49)
};
@group(0) @binding(0) var<uniform> armyCfg: vec4f;     // x: simTime, y: idleRate, z: walkRate, w: count
@group(0) @binding(1) var<uniform> armyClipDur: vec4f; // x: idleFrames, y: walkFrames, z: 0, w: 0
@group(0) @binding(2) var<storage, read> armySeeds: array<BoardArmySeed>;
@group(0) @binding(3) var<storage, read_write> armyActors: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> armyClipStates: array<vec4f>;

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let count = u32(armyCfg.w);
  if (i >= count || i >= arrayLength(&armySeeds)) { return; }
  let s = armySeeds[i];
  let t = armyCfg.x + s.motion.z;
  let mode = s.motion.y;
  let baseYaw = s.basePosYaw.w;
  let scale = s.motion.x;
  let idleFrames = max(armyClipDur.x, 1.0);
  let walkFrames = max(armyClipDur.y, 1.0);

  var yaw = baseYaw;
  var dx = 0.0;
  var dz = 0.0;
  var walkW = s.slope.z;
  var walkF = 0.0;

  if (mode > 0.75) {
    // Active field march: continuous stride along facing axis.
    let cy = cos(baseYaw);
    let sy = sin(baseYaw);
    let stepOff = sin(t * 0.15) * 1.5;
    dx = sy * stepOff;
    dz = cy * stepOff;
    let walkT = armyCfg.x * walkW + s.motion.w;
    walkF = fract(walkT * armyCfg.z / walkFrames) * walkFrames;
  } else if (mode > 0.25) {
    // Garrison sentry on a slow guard beat: paces smoothly back and forth along their post and pauses briefly at turns.
    let amp = max(s.slope.w, 1.4);
    let beatPhase = t * 0.22;
    let beatPos = sin(beatPhase);
    let beatVel = cos(beatPhase);
    let cy0 = cos(baseYaw);
    let sy0 = sin(baseYaw);
    dx = sy0 * (beatPos * amp);
    dz = cy0 * (beatPos * amp);
    let speedNorm = smoothstep(0.10, 0.42, abs(beatVel));
    let turnFlip = select(3.14159265, 0.0, beatVel >= 0.0);
    let lookSway = sin(t * 0.31 + s.motion.w * 6.2831853) * 0.08;
    yaw = baseYaw + turnFlip * smoothstep(0.06, 0.28, abs(beatVel)) + lookSway * (1.0 - speedNorm);
    walkW = mix(0.46, 0.96, speedNorm);
    let walkT = t * 0.78 + s.motion.w;
    let standFrame = select(0.0, walkFrames * 0.49, s.motion.w > 0.5);
    let paceFrame = fract(walkT * armyCfg.z / walkFrames) * walkFrames;
    walkF = mix(standFrame, paceFrame, speedNorm);
  } else {
    // Stationary watch guard: grounded narrow-stance contrapposto blend (eliminates wide-legged shipboard brace
    // A-pose) with gentle breathing, weight shift, and slow alert look-around sway.
    let lookSway = sin(t * 0.29 + s.motion.w * 6.2831853) * 0.11 + cos(t * 0.17 + s.motion.z * 0.7) * 0.05;
    yaw = baseYaw + lookSway;
    let shift = 0.045 * sin(t * 0.62 + s.motion.z);
    walkW = clamp(0.48 + shift, 0.40, 0.56);
    walkF = clamp(s.slope.w * walkFrames + sin(t * 0.48 + s.motion.z) * 0.55, 0.0, walkFrames - 0.01);
  }

  let cy = cos(yaw);
  let sy = sin(yaw);
  let px = s.basePosYaw.x + dx;
  let pz = s.basePosYaw.z + dz;
  let py = s.basePosYaw.y + dx * s.slope.x + dz * s.slope.y;
  let aBase = i * 9u;
  armyActors[aBase + 0u] = vec4f(cy * scale, 0.0, -sy * scale, 0.0);
  armyActors[aBase + 1u] = vec4f(0.0, scale, 0.0, 0.0);
  armyActors[aBase + 2u] = vec4f(sy * scale, 0.0, cy * scale, 0.0);
  armyActors[aBase + 3u] = vec4f(px, py, pz, 1.0);
  let idleF = fract(t * armyCfg.y / idleFrames) * idleFrames;
  armyClipStates[i] = vec4f(idleF, walkF, walkW, 1.0);
}
`;

const BOARD_ARMY_SKIN_TONES = Object.freeze([
  [0.76, 0.45, 0.29], [0.68, 0.38, 0.22], [0.58, 0.30, 0.16], [0.42, 0.19, 0.10], [0.72, 0.41, 0.25],
]);
const BOARD_ARMY_HAIR_TONES = Object.freeze([
  [0.048, 0.025, 0.015], [0.015, 0.012, 0.010], [0.095, 0.048, 0.020], [0.16, 0.085, 0.032], [0.024, 0.018, 0.014],
]);
const BOARD_ARMY_FALLBACK_LIVERY = Object.freeze([
  [0.24, 0.068, 0.056], // Muted madder crimson wool
  [0.075, 0.115, 0.195], // Woad navy doublet
  [0.095, 0.150, 0.082], // Dark Lincoln wool green
  [0.235, 0.175, 0.068], // Aged buff / ochre wool
  [0.155, 0.088, 0.165], // Murrey plum broadcloth
  [0.195, 0.118, 0.072], // Russet leather/umber
]);
const BOARD_ARMY_WOOL_TROUSERS = Object.freeze([
  [0.056, 0.052, 0.048], // Charcoal broadcloth
  [0.076, 0.058, 0.042], // Weathered umber wool
  [0.048, 0.058, 0.072], // Slate iron hose
  [0.068, 0.062, 0.050], // Dark taupe wool
  [0.086, 0.056, 0.040], // Russet homespun
]);

function boardArmyHashU32(a, b = 0) {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

function boardArmyHexToLinearRGB(hex) {
  if (typeof hex !== 'number' || !Number.isFinite(hex)) return null;
  const r = ((hex >>> 16) & 255) / 255;
  const g = ((hex >>> 8) & 255) / 255;
  const b = (hex & 255) / 255;
  const toLin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return [
    Math.max(0.025, Math.min(0.65, toLin(r))),
    Math.max(0.025, Math.min(0.65, toLin(g))),
    Math.max(0.025, Math.min(0.65, toLin(b))),
  ];
}

// Mutes raw heraldic house sigil colors into historically grounded 1550s dyed broadcloth & iron/leather wool,
// preventing glowing neon banana-yellow or oversaturated uniform clones across standing garrisons.
function boardArmyMuteCloth(rgb, woolBase, woolBlend, desat, maxCh) {
  const luma = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114;
  return [0, 1, 2].map((k) => {
    const soft = rgb[k] * (1 - desat) + luma * desat;
    const dyed = soft * (1 - woolBlend) + woolBase[k] * woolBlend;
    return Number(Math.max(0.024, Math.min(maxCh, dyed)).toFixed(4));
  });
}

export function boardArmyLiveryForHost(host) {
  const hues = Array.isArray(host?.sigilHue) ? host.sigilHue : null;
  const rawPrimary = boardArmyHexToLinearRGB(hues?.[0]) ?? BOARD_ARMY_FALLBACK_LIVERY[Math.abs(host?.house | 0) % BOARD_ARMY_FALLBACK_LIVERY.length];
  const rawSecondary = boardArmyHexToLinearRGB(hues?.[1]) ?? [rawPrimary[0] * 0.45, rawPrimary[1] * 0.45, rawPrimary[2] * 0.45];
  const shirt = boardArmyMuteCloth(rawPrimary, [0.078, 0.066, 0.056], 0.34, 0.30, 0.30);
  const trousers = boardArmyMuteCloth(rawSecondary, [0.062, 0.056, 0.049], 0.72, 0.42, 0.16);
  return { shirt, trousers };
}

export function boardArmySoldierAttire(livery, seed, isCommander = false) {
  const h = boardArmyHashU32(seed, isCommander ? 73 : 41);
  const shade = isCommander ? 1.06 : (0.80 + ((h & 63) / 63) * 0.34);
  const warm = (((h >>> 6) & 31) / 31 - 0.5) * 0.030;
  const wool = BOARD_ARMY_WOOL_TROUSERS[(h >>> 11) % BOARD_ARMY_WOOL_TROUSERS.length];
  const hoseMix = isCommander ? 0.35 : (0.45 + (((h >>> 14) & 15) / 15) * 0.40);
  const shirt = [
    Math.max(0.024, Math.min(0.32, livery.shirt[0] * shade + warm)),
    Math.max(0.024, Math.min(0.30, livery.shirt[1] * shade)),
    Math.max(0.022, Math.min(0.28, livery.shirt[2] * shade - warm * 0.7)),
  ];
  const trousers = [
    Math.max(0.022, Math.min(0.17, (livery.trousers[0] * (1 - hoseMix) + wool[0] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
    Math.max(0.022, Math.min(0.16, (livery.trousers[1] * (1 - hoseMix) + wool[1] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
    Math.max(0.020, Math.min(0.15, (livery.trousers[2] * (1 - hoseMix) + wool[2] * hoseMix) * (0.86 + (((h >>> 18) & 15) / 15) * 0.28))),
  ];
  // Varied 1550s hair (1..4) and beard (0..3, with explicit clean-shaven bit 8 = 256) so guards are individuals.
  const hairCode = 1 + ((h >>> 22) % 4);
  const beardRoll = (h >>> 25) & 7;
  const beardCode = isCommander ? (1 + (beardRoll % 3)) : (beardRoll < 3 ? 0 : beardRoll < 5 ? 1 : beardRoll < 7 ? 2 : 3);
  const compMask = hairCode | (beardCode << 6) | 256;
  return { shirt, trousers, compMask };
}

// Relocates idle garrisoned standing hosts clear of the central civic market plaza onto an outer citadel,
// rampart green, or gatehouse muster yard (>= 38 m from plaza center, favoring elevated defensible ground).
export function selectGarrisonMusterSite({
  cx, cz, px, pz, placeRadius = 55, hostSeed = 1, sampleGround, clearOfObstacles,
}) {
  const minPlazaClear = Math.max(38, (placeRadius || 55) * 0.52);
  if (Math.hypot(cx - px, cz - pz) >= minPlazaClear && clearOfObstacles(cx, cz, 8.5)) {
    return { x: cx, z: cz, relocated: false };
  }
  const baseAng = (boardArmyHashU32(hostSeed, 19) % 360) * (Math.PI / 180);
  const r = Math.max(48, placeRadius || 55);
  const radii = [
    Math.max(44, r * 0.68),
    Math.max(58, r * 0.88),
    Math.max(76, r * 1.10),
    Math.max(98, r * 1.32),
  ];
  let best = null;
  for (const rad of radii) {
    for (let tryK = 0; tryK < 16; tryK++) {
      const ta = baseAng + tryK * (Math.PI / 8);
      const tx = px + Math.cos(ta) * rad;
      const tz = pz + Math.sin(ta) * rad;
      const gy = sampleGround(tx, tz);
      if (!(gy > 1.4)) continue;
      if (!clearOfObstacles(tx, tz, 6.2)) continue;
      // Favor elevated citadel / uphill rampart muster yards at natural town perimeter distance.
      const score = gy * 1.35 - Math.abs(rad - Math.max(54, r * 0.78)) * 0.14;
      if (!best || score > best.score) best = { x: tx, z: tz, score };
    }
    if (best) return { x: best.x, z: best.z, relocated: true };
  }
  // Last-resort outer perimeter ring clear of the market monument.
  for (let tryK = 0; tryK < 16; tryK++) {
    const ta = baseAng + tryK * (Math.PI / 8);
    const tx = px + Math.cos(ta) * Math.max(44, minPlazaClear + 6);
    const tz = pz + Math.sin(ta) * Math.max(44, minPlazaClear + 6);
    if (sampleGround(tx, tz) > 1.0 && clearOfObstacles(tx, tz, 3.0)) {
      return { x: tx, z: tz, relocated: true };
    }
  }
  return { x: cx, z: cz, relocated: false };
}

function boardArmyWriteTransform(out, offset, x, y, z, yaw, scale = 1) {
  const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
  out[offset] = c; out[offset + 1] = 0; out[offset + 2] = -s; out[offset + 3] = 0;
  out[offset + 4] = 0; out[offset + 5] = scale; out[offset + 6] = 0; out[offset + 7] = 0;
  out[offset + 8] = s; out[offset + 9] = 0; out[offset + 10] = c; out[offset + 11] = 0;
  out[offset + 12] = x; out[offset + 13] = y; out[offset + 14] = z; out[offset + 15] = 1;
}

function boardArmyPlaceholderCaptainTex(device) {
  const tex = device.createTexture({
    label: 'board armies placeholder captain tex',
    size: [1, 1],
    format: 'rgba8unorm-srgb',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, new Uint8Array([128, 128, 128, 255]), { bytesPerRow: 4 }, [1, 1]);
  return tex;
}

export async function createBoardArmies({
  device,
  frameUBO,
  transView,
  skyView,
  sampClamp,
  envCubeView,
  sunVisBuf,
  shadows,
  shader,
  format = 'rgba16float',
  samples = 4,
  shared = null,
  waterOptics = null,
}) {
  const B = GPUBufferUsage;
  const mkBuf = (label, data, usage) => {
    const b = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };

  const [bodies, pipelines] = await Promise.all([
    loadCrewContinuumBodies(device, ['soldier', 'captain']),
    requestCrewContinuumPipelines({ device, shader, format, samples, waterOptics }),
  ]);
  const [soldierBody, captainBody] = bodies;
  const captainTexture = shared?.captainTexture ?? boardArmyPlaceholderCaptainTex(device);
  const captainTexView = shared?.captainTexView ?? captainTexture.createView();
  const captainSampler = shared?.captainSampler ?? device.createSampler({
    label: 'board armies captain sampler',
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8,
  });

  const hullData = new Float32Array(52);
  hullData.set([1, 0, 0, 1], 0);
  hullData.set([0, 1, 0, 0], 4);
  hullData.set([0, 0, -1, 0], 8);
  hullData.set([3.6, 12, 1, 1], 12);
  const hullUBO = mkBuf('board armies world hull', hullData, B.UNIFORM);
  const dryMoisture = mkBuf('board armies dry moisture', new Float32Array(16), B.STORAGE);
  const [clipPipeline, stepPipeline] = await Promise.all([
    shared?.clipPipeline ?? createCrewClipPipeline(device, shader),
    shader(BOARD_ARMY_STEP_WGSL, 'board armies gpu step').then((module) => device.createComputePipelineAsync({
      label: 'board armies gpu step', layout: 'auto', compute: { module, entryPoint: 'main' },
    })),
  ]);

  const makeBatch = (label, body, capacity) => {
    const poses = new Float32Array(capacity * CREW_JOINT_COUNT * 16);
    const actors = new Float32Array(capacity * CREW_ACTOR_FLOATS);
    const seeds = new Float32Array(capacity * BOARD_ARMY_SEED_FLOATS);
    const orderWords = new Uint32Array(Math.max(4, capacity));
    const bones = mkBuf(`${label} joints`, poses, B.STORAGE);
    const actor = mkBuf(`${label} actors`, actors, B.STORAGE);
    const seedBuf = mkBuf(`${label} seeds`, seeds, B.STORAGE);
    const countedBuf = mkBuf(`${label} counted`, new Uint32Array([0, 1, 1, 0]), B.STORAGE | B.INDIRECT);
    const stepCfgBuf = mkBuf(`${label} step cfg`, new Float32Array(4), B.UNIFORM);
    const clip = createCrewClipBatch(device, clipPipeline, body.standIn, bones, capacity, true, true);
    const idleClip = clip.clips[0], walkClip = clip.clips[1];
    const idleRate = idleClip.frames / Math.max(idleClip.duration, 1e-3);
    const walkRate = walkClip.frames / Math.max(walkClip.duration, 1e-3);
    const clipDurBuf = mkBuf(`${label} clip dur`, new Float32Array([idleClip.frames, walkClip.frames, 0, 0]), B.UNIFORM);
    const main = [
      { buffer: frameUBO }, { buffer: hullUBO }, { buffer: bones }, { buffer: actor },
      transView, sampClamp, envCubeView, { buffer: sunVisBuf }, { buffer: dryMoisture }, skyView,
      { binding: 13, resource: captainTexView }, { binding: 14, resource: captainSampler },
    ];
    const cut = createCrewContinuumBatch({
      device, pipelines, body, capacity, samples, frame: frameUBO, hull: hullUBO, bones, actor, main, shadows,
      counted: { buffer: countedBuf, offset: 0 }, ground: true,
    });
    const stepGroup = device.createBindGroup({
      label: `${label} step`,
      layout: stepPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: stepCfgBuf } },
        { binding: 1, resource: { buffer: clipDurBuf } },
        { binding: 2, resource: { buffer: seedBuf } },
        { binding: 3, resource: { buffer: actor } },
        { binding: 4, resource: { buffer: clip.stateBuffer } },
      ],
    });
    return {
      body, capacity, actors, seeds, orderWords, bones, actor, seedBuf, countedBuf, stepCfgBuf, clipDurBuf,
      stepGroup, stepCfg: new Float32Array(4), idleRate, walkRate, clip, cut, people: [], activeCount: 0, dirty: false,
    };
  };

  const soldierBatch = makeBatch('board armies soldiers', soldierBody, MAX_ARMY_SOLDIERS);
  const captainBatch = makeBatch('board armies commanders', captainBody, MAX_ARMY_COMMANDERS);
  // The hosts of the land's own peoples, a batch to each body (`${archetype}-male`), fetched when one is first raised;
  // its men wait in `waiting` until it comes. A body that cannot be fetched leaves its hosts undrawn, and says so.
  const nativeBatches = new Map();
  const nativeBatchFor = (archetype) => {
    let entry = nativeBatches.get(archetype);
    if (!entry) {
      entry = { batch: null, waiting: [], error: null };
      nativeBatches.set(archetype, entry);
      loadCrewContinuumBodies(device, [`${archetype}-male`]).then(([body]) => {
        if (destroyed) return;
        entry.batch = makeBatch(`board armies ${archetype} host`, body, MAX_ARMY_SOLDIERS + MAX_ARMY_COMMANDERS);
        entry.batch.people = entry.waiting;
        entry.batch.dirty = true;
      }).catch((error) => { entry.error = error; console.error(`Board armies: the ${archetype} hosts cannot be drawn.`, error); });
    }
    return entry;
  };
  const batches = () => {
    const out = [soldierBatch, captainBatch];
    for (const { batch } of nativeBatches.values()) if (batch) out.push(batch);
    return out;
  };

  let hostRecords = [];
  let summary = { day: 0, war: false, armiesCount: 0, totalStrength: 0, hosts: [] };
  let simOrigin = { x: 0, z: 0 };
  let worldOffsetX = 0, worldOffsetZ = 0;
  let simTime = 0;
  let groundSampler = null;
  let drawEnabled = false;
  let destroyed = false;

  function sampleGround(wx, wz) {
    if (typeof groundSampler === 'function') {
      const y = groundSampler(wx, wz);
      if (Number.isFinite(y)) return y;
    }
    return 0;
  }

  function buildFormations(snapshot, { origin = null, groundAt = null, places = null, furniture = null, solids = null, indigenousCulture = null } = {}) {
    if (origin) simOrigin = { x: origin.x ?? 0, z: origin.z ?? 0 };
    if (typeof groundAt === 'function') groundSampler = groundAt;
    const obstacles = Array.isArray(furniture) ? furniture : [];
    const hitSolid = (x, z, pad = 1.2) => {
      if (!solids) return false;
      if (typeof solids === 'function' && solids(x, z, pad)) return true;
      if (typeof solids.near !== 'function') return false;
      const near = solids.near(x, z, pad + 6);
      for (let i = 0; i < near.length; i++) {
        const b = near[i];
        const dx = x - b.x, dz = z - b.z;
        const c = b.c ?? 1, s = b.s ?? 0;
        const lx = Math.abs(dx * c - dz * s);
        const lz = Math.abs(dx * s + dz * c);
        if (lx < b.hx + pad && lz < b.hz + pad) return true;
      }
      return false;
    };
    const clearOfObstacles = (x, z, pad = 2.0) => {
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.z)) continue;
        const r = Math.max(o.radius ?? 0, (o.w ?? 2.4) * 0.5, (o.d ?? 2.4) * 0.5) + pad;
        if (Math.hypot(x - o.x, z - o.z) < r) return false;
      }
      return !hitSolid(x, z, pad);
    };
    const pushClearOfObstacles = (x, z, pad = 2.2) => {
      let rx = x, rz = z;
      for (let pass = 0; pass < 4; pass++) {
        let hit = false;
        for (let i = 0; i < obstacles.length; i++) {
          const o = obstacles[i];
          if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.z)) continue;
          const r = Math.max(o.radius ?? 0, (o.w ?? 2.4) * 0.5, (o.d ?? 2.4) * 0.5) + pad;
          const dx = rx - o.x, dz = rz - o.z;
          const d = Math.hypot(dx, dz);
          if (d < r) {
            const nx = d > 1e-3 ? dx / d : 1, nz = d > 1e-3 ? dz / d : 0;
            rx = o.x + nx * (r + 0.5);
            rz = o.z + nz * (r + 0.5);
            hit = true;
          }
        }
        if (solids && typeof solids.hitAt === 'function') {
          const sh = solids.hitAt(rx, rz, pad);
          if (sh) {
            rx += sh.nx * (sh.pen + 0.45);
            rz += sh.nz * (sh.pen + 0.45);
            hit = true;
          }
        } else if (solids && typeof solids.near === 'function') {
          const near = solids.near(rx, rz, pad + 6);
          for (let i = 0; i < near.length; i++) {
            const b = near[i];
            const dx = rx - b.x, dz = rz - b.z;
            const c = b.c ?? 1, s = b.s ?? 0;
            const lx = dx * c - dz * s, lz = dx * s + dz * c;
            const penX = (b.hx + pad) - Math.abs(lx), penZ = (b.hz + pad) - Math.abs(lz);
            if (penX > 0 && penZ > 0) {
              let nlx = lx, nlz = lz;
              if (penX < penZ) nlx = (lx >= 0 ? 1 : -1) * (b.hx + pad + 0.4);
              else nlz = (lz >= 0 ? 1 : -1) * (b.hz + pad + 0.4);
              rx = b.x + nlx * c + nlz * s;
              rz = b.z - nlx * s + nlz * c;
              hit = true;
            }
          }
        }
        if (!hit) break;
      }
      return [rx, rz];
    };
    const rawArmies = Array.isArray(snapshot?.armies) ? snapshot.armies : [];
    const ox = simOrigin.x, oz = simOrigin.z;

    const soldiers = [];
    const commanders = [];
    // The men of the land's own peoples' hosts, by the body they are drawn in.
    const natives = new Map();
    let drawnSoldiers = 0, drawnCommanders = 0;
    const hosts = [];
    let totalStrength = 0;
    // The people a host is raised from: its home's, an earthen town's being the land's own (the region's people's
    // dress, `indigenousCulture`).
    const peopleOf = (a) => {
      const home = Array.isArray(places) && a.at != null ? places[a.at] : null;
      if (!home?.earthen) return null;
      return { cultureId: indigenousCulture, archetype: indigenousArchetypeForCulture(indigenousCulture) };
    };
    // How a man of a host looks: in subdued individual military broadcloth/livery, or in his people's own dress, skin and hair.
    const lookOf = (people, livery, seed, elite, colonial) => {
      if (!people) {
        const attire = boardArmySoldierAttire(livery, seed, elite);
        return { ...colonial, shirt: attire.shirt, trousers: attire.trousers, mask: 0, compMask: attire.compMask, indigenous: false };
      }
      const d = indigenousDress(people.cultureId, 'male', seed % 997, { elite });
      return { shirt: d.shirt, trousers: d.trousers, skin: d.skin, hair: d.hair, face: d.face, mask: d.mask, compMask: 0, indigenous: true };
    };
    const enlist = (people, person, commander) => {
      if (!people) { (commander ? commanders : soldiers).push(person); return; }
      if (!natives.has(people.archetype)) natives.set(people.archetype, []);
      natives.get(people.archetype).push(person);
    };

    // Sort strongest / active field hosts first so they get full rank allocation.
    const sorted = rawArmies
      .filter((a) => {
        if (!a || a.sea) return false;
        const ax = a.pos?.x ?? a.x, az = a.pos?.z ?? a.z;
        return Number.isFinite(ax) && Number.isFinite(az) && (a.strength > 0 || a.men?.length > 0);
      })
      .sort((a, b) => {
        const aField = a.state === 'march' || a.state === 'battle' || a.state === 'siege' ? 1 : 0;
        const bField = b.state === 'march' || b.state === 'battle' || b.state === 'siege' ? 1 : 0;
        return (bField - aField) || ((b.strength || 0) - (a.strength || 0)) || ((a.id || 0) - (b.id || 0));
      });

    for (let hi = 0; hi < sorted.length; hi++) {
      const a = sorted[hi];
      const ax = a.pos?.x ?? a.x, az = a.pos?.z ?? a.z;
      const strength = Math.max(1, Math.round(a.strength || a.men?.length || 0));
      totalStrength += strength;
      const livery = boardArmyLiveryForHost(a), people = peopleOf(a);
      const isMarching = a.state === 'march' || a.state === 'rout';
      const isCombat = a.state === 'battle' || a.state === 'siege';

      let cx = ox + ax;
      let cz = oz + az;
      // When a standing host is garrisoned at its home settlement (idle), muster on an outer citadel, rampart green,
      // or gatehouse muster yard well clear of the central civic market plaza so townsfolk and the player have the square.
      if (!isMarching && !isCombat && Array.isArray(places) && a.at != null && places[a.at]) {
        const pl = places[a.at];
        const px = ox + (pl.x ?? 0), pz = oz + (pl.z ?? 0);
        const site = selectGarrisonMusterSite({
          cx, cz, px, pz, placeRadius: pl.radius || 55, hostSeed: a.id || hi, sampleGround, clearOfObstacles,
        });
        cx = site.x;
        cz = site.z;
      }

      const rawTx = a.target?.tx ?? a.tx, rawTz = a.target?.tz ?? a.tz;
      const tx = Number.isFinite(rawTx) ? (ox + rawTx) : cx;
      const tz = Number.isFinite(rawTz) ? (oz + rawTz) : (cz + 10);
      const hdx = tx - cx, hdz = tz - cz;
      const yaw = Math.hypot(hdx, hdz) > 0.5
        ? Math.atan2(hdx, hdz)
        : ((boardArmyHashU32(a.id || hi, 7) % 360) * (Math.PI / 180));
      const fwdX = Math.sin(yaw), fwdZ = Math.cos(yaw);
      const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);

      // Idle town garrisons show a natural realistic watch contingent (<= 14 guards); active field/combat hosts muster full ranks.
      const roomLeft = MAX_ARMY_SOLDIERS - drawnSoldiers;
      const hostCap = (isMarching || isCombat) ? MAX_SOLDIERS_PER_HOST : MAX_GARRISON_SOLDIERS_PER_HOST;
      const desiredCount = Math.min(hostCap, Math.max(4, Math.round(strength / (isMarching || isCombat ? 4 : 6))));
      const rankCount = Math.min(roomLeft, desiredCount);

      // Commander in front of the formation
      const [cmdX, cmdZ] = pushClearOfObstacles(cx + fwdX * 2.6, cz + fwdZ * 2.6, 1.4);
      const cmdY = sampleGround(cmdX, cmdZ);
      if (drawnCommanders < MAX_ARMY_COMMANDERS && cmdY > 0.35) {
        drawnCommanders++;
        const cSeed = boardArmyHashU32(a.commander?.id ?? (a.id * 97 + 1), 31);
        const cmdSoul = a.commander ? {
          id: a.commander.id,
          name: a.commander.name,
          age: a.commander.age ?? 36,
          sex: 'm',
          role: a.commander.role || 'commander',
          host: a.name,
          houseName: a.houseName || '',
          state: a.state,
        } : null;
        const cmdLook = lookOf(people, livery, cSeed, true, {
          skin: BOARD_ARMY_SKIN_TONES[cSeed % BOARD_ARMY_SKIN_TONES.length],
          hair: BOARD_ARMY_HAIR_TONES[(cSeed >>> 4) % BOARD_ARMY_HAIR_TONES.length],
          face: [1.0, 1.0, 0.002, 1.0],
        });
        enlist(people, {
          hostId: a.id,
          hostName: a.name,
          houseName: a.houseName || '',
          state: a.state,
          x: cmdX, y: cmdY, z: cmdZ, yaw,
          baseX: cmdX, baseZ: cmdZ,
          isMarching,
          motionMode: isMarching ? 1.0 : 0.0,
          patrolOrStance: (cSeed & 1) ? 0.49 : 0.0,
          walk: isMarching ? 1.0 : 0.48,
          walkSpeed: isMarching ? 1.38 : 0.0,
          time: (cSeed % 1000) * 0.017,
          walkTime: (cSeed % 1000) * 0.001,
          identity: (a.commander?.id ?? (a.id * 97 + 1)) & 0x3fff,
          age: Math.max(20, Math.min(65, Math.round(a.commander?.age ?? 38))),
          ...cmdLook,
          scale: 1.03,
          soul: cmdSoul,
          position: [cmdX, cmdY, cmdZ],
          visible: true,
          name: cmdSoul?.name || `Commander of ${a.name}`,
          sex: 'm',
        }, true);
      }

      // Rank-and-file soldiers: tight files while marching/in battle, relaxed organic watch knots when garrisoned.
      const cols = isMarching ? 4 : isCombat ? Math.min(12, Math.max(6, Math.ceil(rankCount / 2))) : Math.min(5, Math.max(3, Math.ceil(Math.sqrt(rankCount * 1.1))));
      const colSpacing = isMarching ? 1.35 : isCombat ? 1.45 : 2.05;
      const rowSpacing = isMarching ? 1.55 : isCombat ? 1.70 : 2.25;
      const posJitter = (isMarching || isCombat) ? 0.24 : 0.72;
      const namedMen = Array.isArray(a.men) ? a.men : [];

      for (let si = 0; si < rankCount; si++) {
        const col = si % cols;
        const row = Math.floor(si / cols);
        const lateral = (col - (cols - 1) * 0.5) * colSpacing;
        const back = -row * rowSpacing;
        const sSeed = boardArmyHashU32(a.id * 1009 + si, 53);
        const jitterX = (((sSeed & 255) / 255) - 0.5) * posJitter;
        const jitterZ = ((((sSeed >>> 8) & 255) / 255) - 0.5) * posJitter;
        const rawSx = cx + rightX * (lateral + jitterX) + fwdX * (back + jitterZ);
        const rawSz = cz + rightZ * (lateral + jitterX) + fwdZ * (back + jitterZ);
        const [sx, sz] = pushClearOfObstacles(rawSx, rawSz, 2.0);
        const sy = sampleGround(sx, sz);
        if (sy <= 0.35) continue;

        const mRec = namedMen[si] || null;
        const personId = mRec?.id ?? ((a.id || 1) * 1000 + si + 1);
        const age = Math.max(17, Math.min(55, Math.round(mRec?.age ?? (21 + (sSeed % 22)))));
        const soul = mRec ? {
          id: mRec.id,
          name: mRec.name,
          age,
          sex: 'm',
          role: mRec.merc ? 'mercenary' : (mRec.role || 'soldier'),
          host: a.name,
          houseName: a.houseName || '',
          state: a.state,
        } : null;

        drawnSoldiers++;
        const look = lookOf(people, livery, sSeed, false, {
          skin: BOARD_ARMY_SKIN_TONES[(sSeed >>> 3) % BOARD_ARMY_SKIN_TONES.length],
          hair: BOARD_ARMY_HAIR_TONES[(sSeed >>> 7) % BOARD_ARMY_HAIR_TONES.length],
          face: [0.98 + ((sSeed & 15) / 15) * 0.06, 0.98 + (((sSeed >>> 4) & 15) / 15) * 0.06, 0.001, 0.98],
        });
        // Organic per-soldier heading variation & ~30% slow garrison sentries pacing short beats so no clone grid freezes.
        const yawJitter = (isMarching || isCombat)
          ? ((((sSeed >>> 20) & 31) / 31) - 0.5) * 0.14
          : ((((sSeed >>> 20) & 63) / 63) - 0.5) * 0.58;
        const isPatrolSentry = !isMarching && !isCombat && ((sSeed >>> 17) % 3 === 0)
          && clearOfObstacles(sx + fwdX * 2.4, sz + fwdZ * 2.4, 1.4)
          && clearOfObstacles(sx - fwdX * 2.4, sz - fwdZ * 2.4, 1.4);
        const patrolAmp = isPatrolSentry ? (1.6 + (((sSeed >>> 10) & 15) / 15) * 1.4) : ((sSeed & 1) ? 0.49 : 0.0);
        const soldierYaw = yaw + yawJitter;
        enlist(people, {
          hostId: a.id,
          hostName: a.name,
          houseName: a.houseName || '',
          state: a.state,
          x: sx, y: sy, z: sz, yaw: soldierYaw,
          baseX: sx, baseZ: sz,
          isMarching,
          motionMode: isMarching ? 1.0 : (isPatrolSentry ? 0.5 : 0.0),
          patrolOrStance: patrolAmp,
          walk: isMarching ? 1.0 : 0.48,
          walkSpeed: isMarching ? 1.38 : 0.0,
          time: (sSeed % 1000) * 0.023,
          walkTime: isMarching ? ((row * 0.14) + ((sSeed >>> 16) % 100) * 0.002) : (((sSeed >>> 16) & 255) / 255),
          identity: personId & 0x3fff,
          age,
          ...look,
          scale: 0.96 + (((sSeed >>> 12) & 31) / 31) * 0.08,
          soul,
          position: [sx, sy, sz],
          visible: true,
          name: soul?.name || `Soldier of ${a.name}`,
          sex: 'm',
        }, false);
      }

      hosts.push({
        id: a.id,
        name: a.name,
        house: a.house,
        houseName: a.houseName || '',
        state: a.state,
        standing: Boolean(a.standing),
        strength,
        horses: a.horses || 0,
        supply: a.supply || 0,
        x: cx, y: sampleGround(cx, cz), z: cz,
        yaw,
        drawnMen: rankCount,
        commander: a.commander?.name || null,
      });
    }

    soldierBatch.people = soldiers;
    captainBatch.people = commanders;
    soldierBatch.dirty = true;
    captainBatch.dirty = true;
    for (const archetype of nativeBatches.keys()) if (!natives.has(archetype)) natives.set(archetype, []);
    for (const [archetype, men] of natives) {
      const entry = nativeBatchFor(archetype);
      entry.waiting = men;
      if (entry.batch) { entry.batch.people = men; entry.batch.dirty = true; }
    }
    hostRecords = hosts;
    summary = {
      day: snapshot?.day ?? 0,
      war: Boolean(snapshot?.war),
      feuds: Array.isArray(snapshot?.feuds) ? snapshot.feuds.length : 0,
      armiesCount: hosts.length,
      totalStrength,
      drawnSoldiers,
      drawnCommanders,
      hosts,
    };
  }

  function uploadActors(batch) {
    const n = batch.people.length;
    for (let i = 0; i < n; i++) {
      const p = batch.people[i];
      const off = i * CREW_ACTOR_FLOATS;
      boardArmyWriteTransform(batch.actors, off, p.x, p.y, p.z, p.yaw, p.scale);
      batch.actors[off + 16] = p.shirt[0];
      batch.actors[off + 17] = p.shirt[1];
      batch.actors[off + 18] = p.shirt[2];
      batch.actors[off + 19] = 0; // visible, unwounded
      batch.actors[off + 20] = p.trousers[0];
      batch.actors[off + 21] = p.trousers[1];
      batch.actors[off + 22] = p.trousers[2];
      batch.actors[off + 23] = 1;
      batch.actors[off + 24] = p.skin[0];
      batch.actors[off + 25] = p.skin[1];
      batch.actors[off + 26] = p.skin[2];
      batch.actors[off + 27] = 0; // male body
      batch.actors[off + 28] = p.hair[0];
      batch.actors[off + 29] = p.hair[1];
      batch.actors[off + 30] = p.hair[2];
      batch.actors[off + 31] = (p.mask ?? 0) / DRESS_MASK_SCALE;
      batch.actors[off + 32] = p.face[0];
      batch.actors[off + 33] = p.face[1];
      batch.actors[off + 34] = p.face[2];
      batch.actors[off + 35] = packCrewFaceW(p.face[3], p.compMask ?? 0, Boolean(p.indigenous));

      // Upload immutable GPU seed record once per formation rebuild (slope pre-sampled for exact stride/patrol footing).
      const sOff = i * BOARD_ARMY_SEED_FLOATS;
      const moves = p.isMarching || (p.motionMode ?? 0) > 0.25;
      const dydx = moves ? (sampleGround(p.baseX + 1.0, p.baseZ) - sampleGround(p.baseX - 1.0, p.baseZ)) * 0.5 : 0;
      const dydz = moves ? (sampleGround(p.baseX, p.baseZ + 1.0) - sampleGround(p.baseX, p.baseZ - 1.0)) * 0.5 : 0;
      batch.seeds[sOff + 0] = p.baseX;
      batch.seeds[sOff + 1] = p.y;
      batch.seeds[sOff + 2] = p.baseZ;
      batch.seeds[sOff + 3] = p.yaw;
      batch.seeds[sOff + 4] = p.scale;
      batch.seeds[sOff + 5] = p.motionMode ?? (p.isMarching ? 1 : 0);
      batch.seeds[sOff + 6] = p.time;
      batch.seeds[sOff + 7] = p.walkTime;
      batch.seeds[sOff + 8] = dydx;
      batch.seeds[sOff + 9] = dydz;
      batch.seeds[sOff + 10] = p.walk;
      batch.seeds[sOff + 11] = p.patrolOrStance ?? 0;
      batch.orderWords[i] = (((p.identity + 1) << CREW_CONTINUUM_IDENTITY_SHIFT)
        | ((p.age & 127) << CREW_CONTINUUM_AGE_SHIFT)
        | (p.hostId === 0 ? CREW_CONTINUUM_ORDER_IMPORTANT : 0)) >>> 0;
    }
    if (n > 0) {
      device.queue.writeBuffer(batch.actor, 0, batch.actors, 0, n * CREW_ACTOR_FLOATS);
      device.queue.writeBuffer(batch.seedBuf, 0, batch.seeds, 0, n * BOARD_ARMY_SEED_FLOATS);
      device.queue.writeBuffer(batch.cut.orders, 0, batch.orderWords, 0, Math.max(4, n));
    }
    device.queue.writeBuffer(batch.countedBuf, 0, new Uint32Array([n, 1, 1, 0]));
    batch.dirty = false;
  }

  // No range switch: a host however far is posed and offered to the one cut, which thins it below a pixel.
  function stepBatch(batch) {
    const n = batch.people.length;
    if (!n) {
      batch.activeCount = 0;
      batch.clip.setGpuDriven(0);
      batch.cut.update(0, undefined, false);
      return false;
    }
    if (batch.dirty) uploadActors(batch);
    batch.activeCount = n;
    batch.stepCfg[0] = simTime;
    batch.stepCfg[1] = batch.idleRate;
    batch.stepCfg[2] = batch.walkRate;
    batch.stepCfg[3] = n;
    device.queue.writeBuffer(batch.stepCfgBuf, 0, batch.stepCfg);
    batch.clip.setGpuDriven(n);
    batch.cut.update(n, undefined, true);
    return true;
  }

  return {
    get state() { return summary; },
    get hosts() { return hostRecords; },
    setArmies(snapshot, opts = {}) {
      if (destroyed) return;
      buildFormations(snapshot, opts);
    },
    update(dt, camera = null, worldOffset = null) {
      if (destroyed) return;
      if (Number.isFinite(dt) && dt > 0) simTime += dt;
      if (worldOffset) {
        const nx = worldOffset.x ?? 0, nz = worldOffset.z ?? 0;
        if (nx !== worldOffsetX || nz !== worldOffsetZ) {
          worldOffsetX = nx; worldOffsetZ = nz;
          hullData[16] = nx; hullData[17] = 0; hullData[18] = nz;
          device.queue.writeBuffer(hullUBO, 0, hullData);
        }
      }
      let any = false;
      for (const batch of batches()) any = stepBatch(batch) || any;
      drawEnabled = any;
    },
    encodePose(pass) {
      if (destroyed || !drawEnabled) return;
      pass.setPipeline(stepPipeline);
      const all = batches();
      for (const batch of all) {
        if (!batch.activeCount) continue;
        pass.setBindGroup(0, batch.stepGroup);
        pass.dispatchWorkgroups(Math.ceil(batch.activeCount / 64));
      }
      for (const batch of all) if (batch.activeCount) batch.clip.encode(pass);
      for (const batch of all) batch.cut.encodeSelect(pass);
    },
    draw(pass) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawOpaque(pass);
    },
    drawShadow(pass) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawShadow(pass);
    },
    drawSubmerged(pass, above = false) {
      if (destroyed || !drawEnabled) return;
      for (const batch of batches()) batch.cut.drawSubmerged(pass, above);
    },
    continuumDraws() {
      if (destroyed || !drawEnabled) return [];
      return batches().flatMap((batch) => batch.cut.continuumDraws());
    },
    locate() {
      const liveOf = (p) => {
        if (!p.isMarching) return p;
        const stepOff = Math.sin((simTime + p.time) * 0.15) * 1.5;
        const x = p.baseX + Math.sin(p.yaw) * stepOff;
        const z = p.baseZ + Math.cos(p.yaw) * stepOff;
        const y = sampleGround(x, z);
        p.x = x; p.y = y; p.z = z;
        p.position[0] = x; p.position[1] = y; p.position[2] = z;
        return p;
      };
      return [captainBatch, soldierBatch, ...batches().slice(2)].flatMap((batch) => batch.people.map(liveOf));
    },
    destroy() {
      destroyed = true;
      drawEnabled = false;
      hullUBO.destroy();
      dryMoisture.destroy();
      if (!shared?.captainTexture) captainTexture.destroy();
      for (const b of batches()) {
        b.clip.destroy();
        b.cut.destroy();
        b.bones.destroy();
        b.actor.destroy();
        b.seedBuf.destroy();
        b.countedBuf.destroy();
        b.stepCfgBuf.destroy();
        b.clipDurBuf.destroy();
      }
    },
  };
}
