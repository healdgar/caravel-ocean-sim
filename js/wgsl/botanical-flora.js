// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Per-species 3D Botanical Flora Continuum (AGENTS.md rules 1-3):
//   stand     GPU compute pass over a world-locked jittered grid about the eye (no 4 m tiles, no grain pop-ins).
//             Reads the meadow cover map (noise-warped), worked-furlong ground map, continuum ground lift, wind field,
//             snow depth, cannon craters and ballistic wakes, and writes standard One-Continuum WIND/DRAPED records
//             for the 16 native botanical prototypes (Estremadura Portugal + Caribbean Tropical).
//   material  One-Continuum view material with live semantic seasonal organ transformation:
//               - culms & seed panicles (wild oat, brome, cocksfoot, ryegrass, ribwort, broomsedge, paspalum, sedge)
//                 emerge late spring -> summer and collapse cleanly to CONTINUUM_HIDDEN in winter (zero discard!);
//               - 3D multi-petal wildflowers (ox-eye daisy, scarlet poppy, clover, thyme) bloom in seasonal drifts;
//               - folded V-midrib leaves shift smoothly across Spring / Summer drought / Autumn / Winter dormancy
//                 and dissolve cleanly via aperiodic hash MSAA sample_mask into the continuous seasonal GPU sward.
import { FRAME_WGSL, ATMO_CORE_WGSL } from './common.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { CONTINUUM_CORE_WGSL } from '../continuum-core.js';
import { continuumGroundWGSL } from '../continuum-ground.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_WIND_FORM, CONTINUUM_WIND_DRAPED_POSE } from './continuum-wind.js';
import { CONTINUUM_KIND, CONTINUUM_KIND_SHIFT, CONTINUUM_STRETCHED, CONTINUUM_TYPE } from '../continuum-format.js';
import { MEADOW_COMMON_WGSL, MEADOW_GUST_WAVE } from './meadow-continuum.js';
import { MEADOW_GROUND_EDGE_STEP } from '../meadow-crops.js';
import { BOTANICAL_ORGAN, BOTANICAL_FLORA_TYPES, BOTANICAL_FLORA_PORTUGAL_COUNT } from '../meadow-phenology.js';

// Pose vec4f per instance: 1 stretch vec4f (CONTINUUM_STRETCHED) + 4 DRAPED wind pose vec4f = 5 vec4f.
export const BOTANICAL_FLORA_POSE = 1 + CONTINUUM_WIND_DRAPED_POSE;
// Stand uniform bytes: grid(16) + counts(16) + sways[4](64) + heights[4](64) + spans[4](64) = 224 bytes.
export const BOTANICAL_FLORA_CFG_BYTES = 224;
// Stood indirect buffer: 4 words ([gx, 1, 1, count], read by continuumBatchArgs via word 3).
export const BOTANICAL_FLORA_STOOD_BYTES = 16;
// Material data group (standard One-Continuum layout: group 0 land+flora, group 1 clouds, group 2 continuum scene).
export const BOTANICAL_FLORA_DATA = Object.freeze({ group: 2, binding: 0 });
// Material type block offset for sway amplitude.
export const BOTANICAL_FLORA_MATERIAL = Object.freeze({
  sway: CONTINUUM_TYPE.material,
  role: CONTINUUM_TYPE.material + 1,
  topColour: CONTINUUM_TYPE.material + 2,
  headColour: CONTINUUM_TYPE.material + 3,
});
// Land resources bound in group 0 of the botanical flora draw shader.
export const BOTANICAL_FLORA_LAND_BINDINGS = Object.freeze([0, 1, 2, 3, 4, 5, 19, 20, 21, 24]);

const BOTANICAL_FLORA_SEASON_WGSL = /* wgsl */ `
struct BotanicalRoleSeason {
  leafFoot: vec4f, // rgb linear, w = heightScale
  leafTip: vec4f,  // rgb linear, w = dryness [0..1]
  dryFoot: vec4f,  // rgb linear, w = culmShow [0..1]
  dryTip: vec4f    // rgb linear, w = flowerShow [0..1]
};
struct BotanicalFloraSeason {
  roles: array<BotanicalRoleSeason, 3>,
  head: vec4f,    // rgb linear head tint, w = senescence
  flower: vec4f,  // rgb linear daisy/clover white-cream, w = dormancy
  poppy: vec4f,   // rgb linear scarlet poppy, w = isTropical (0 or 1)
  thatch: vec4f   // rgb linear lowland thatch, w = droopAdd
};
`;

// ------------------------------------------------------------------------------------------------- stand compute
export function botanicalFloraStandWGSL() {
  return FRAME_WGSL + RAIN_SURFACE_WGSL + CONTINUUM_CORE_WGSL + CONTINUUM_RECORD_WGSL + continuumGroundWGSL(0, 7) + MEADOW_COMMON_WGSL + BOTANICAL_FLORA_SEASON_WGSL + /* wgsl */ `
struct BotanicalFloraCfg {
  grid: vec4f,       // x=cellM, y=halfCells, z=maxDist, w=fadeStart
  counts: vec4u,     // x=capacity, y=isTropical, z=gridSide, w=0
  sways: array<vec4f, 4>,
  heights: array<vec4f, 4>,
  spans: array<vec4f, 4>
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> cfg: MeadowCfg;
@group(0) @binding(2) var<uniform> nearTerrain: MeadowNearDomain;
@group(0) @binding(3) var elevation: texture_2d<f32>;
@group(0) @binding(4) var meadowCover: texture_2d<f32>;
@group(0) @binding(5) var meadowGround: texture_2d<f32>;
@group(0) @binding(6) var landSampler: sampler;
@group(0) @binding(8) var<uniform> wakes: MeadowWakeFrame;
@group(0) @binding(9) var landCraterLookup: texture_2d<i32>;
@group(0) @binding(10) var landCraterField: texture_2d_array<f32>;
@group(0) @binding(11) var<uniform> floraCfg: BotanicalFloraCfg;
@group(0) @binding(12) var<uniform> floraSeason: BotanicalFloraSeason;
@group(0) @binding(13) var<storage, read_write> floraRecords: array<ContinuumRecord>;
@group(0) @binding(14) var<storage, read_write> floraPoses: array<vec4f>;
@group(0) @binding(15) var<storage, read_write> floraStood: array<atomic<u32>>;

fn floraUnit(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
fn floraShift() -> vec3f { return vec3f(nearTerrain.grid.y, 0.0, nearTerrain.grid.z); }
fn floraDrawnGround(localXZ: vec2f) -> f32 {
  return meadowGroundY(localXZ, cfg.domain, elevation) + continuumGroundLift(localXZ + floraShift().xz);
}
fn floraLattice(c: vec2i) -> f32 {
  return floraUnit(continuumHash((bitcast<u32>(c.x) * 0x27d4eb2du) ^ continuumHash(bitcast<u32>(c.y) * 0x165667b1u + 0x9e3779b9u)));
}
fn floraNoise(q: vec2f) -> f32 {
  let c = vec2i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(floraLattice(c), floraLattice(c + vec2i(1, 0)), u.x);
  let b = mix(floraLattice(c + vec2i(0, 1)), floraLattice(c + vec2i(1, 1)), u.x);
  return mix(a, b, u.y);
}
// Matches js/wgsl/meadow-blades.js meadowBladeWarp & meadowBladeDrift identically so flora & blades agree on edges and flower drifts.
fn floraWarp(p: vec2f) -> vec2f {
  let coarse = vec2f(floraNoise(p * (1.0 / 3.5)), floraNoise(p * (1.0 / 3.5) + vec2f(31.7, 11.3))) - 0.5;
  let fine = vec2f(floraNoise(p * (1.0 / 1.1) + vec2f(7.1, 53.9)), floraNoise(p * (1.0 / 1.1) + vec2f(91.3, 2.7))) - 0.5;
  return coarse * 4.6 + fine * 1.3;
}
fn floraDrift(p: vec2f) -> f32 {
  let sum = floraNoise(p * (1.0 / 11.0)) * 0.65 + floraNoise(p * (2.7 / 11.0) + vec2f(17.3, 5.1)) * 0.35;
  return smoothstep(0.56, 0.84, sum);
}
fn floraInView(centre: vec3f, radius: f32) -> bool {
  let z = dot(centre, F.camFwd.xyz);
  if (z < -radius) { return false; }
  let tx = length(F.camRight.xyz);
  let ty = length(F.camUp.xyz);
  let x = dot(centre, F.camRight.xyz) / max(tx, 1e-6);
  let y = dot(centre, F.camUp.xyz) / max(ty, 1e-6);
  if (abs(x) > z * tx + radius * sqrt(1.0 + tx * tx)) { return false; }
  return abs(y) <= z * ty + radius * sqrt(1.0 + ty * ty);
}
fn floraTypeSway(t: u32) -> f32 { return floraCfg.sways[t >> 2u][t & 3u]; }
fn floraTypeHeight(t: u32) -> f32 { return floraCfg.heights[t >> 2u][t & 3u]; }
fn floraTypeSpan(t: u32) -> f32 { return floraCfg.spans[t >> 2u][t & 3u]; }

@compute @workgroup_size(1) fn botanicalFloraReset() {
  atomicStore(&floraStood[0], 0u);
  atomicStore(&floraStood[1], 1u);
  atomicStore(&floraStood[2], 1u);
  atomicStore(&floraStood[3], 0u);
}

@compute @workgroup_size(8, 8) fn botanicalFloraStand(@builtin(global_invocation_id) id: vec3u) {
  let side = floraCfg.counts.z;
  if (id.x >= side || id.y >= side) { return; }
  let cellM = floraCfg.grid.x;
  let shift = floraShift();
  let eyeLocal = F.camPos.xyz - shift;
  let firstCell = vec2i(floor(eyeLocal.xz / cellM)) - vec2i(i32(floraCfg.grid.y));
  let cell = firstCell + vec2i(i32(id.x), i32(id.y));

  var h = continuumHash((bitcast<u32>(cell.x) * 0x8da6b343u) ^ continuumHash(bitcast<u32>(cell.y) * 0xd8163841u + 0x5bd1e995u));
  let seed = h;
  h = continuumHash(h + 0x68e31da4u); let jx = 0.08 + 0.84 * floraUnit(h);
  h = continuumHash(h + 0xb5297a4du); let jz = 0.08 + 0.84 * floraUnit(h);
  let at = (vec2f(cell) + vec2f(jx, jz)) * cellM;

  let uv = (at - cfg.domain.xy) / cfg.domain.z + 0.5;
  if (any(uv < vec2f(0.001)) || any(uv > vec2f(0.999))) { return; }

  let maxDist = floraCfg.grid.z;
  let dxEye = at - eyeLocal.xz;
  if (dot(dxEye, dxEye) > maxDist * maxDist) { return; }

  let groundY = floraDrawnGround(at);
  if (groundY < cfg.domain.w) { return; }

  let worldPos = vec3f(at.x, groundY, at.y) + shift;
  let rel = worldPos + vec3f(0.0, 0.35, 0.0) - F.camPos.xyz;
  let dist = length(rel);
  if (dist > maxDist) { return; }
  // Keep plants strictly in camera frustum (small 3.5 m margin for wide-arching blades at edges).
  if (!floraInView(earthCurve(rel, F.camPos.y), 1.35) && dist > 3.5) { return; }

  // Skip worked furlong crops & dense dark forest litter (those grow their own crops/litter).
  let gSize = textureDimensions(meadowGround);
  let gUV = meadowDomainUV(at);
  let gNearest = textureLoad(meadowGround, min(vec2u(gUV * vec2f(gSize)), gSize - 1u), 0);
  let gSoft = textureSampleLevel(meadowGround, landSampler, gUV, 0.0);
  let gCode = u32(round(gNearest.r * 255.0)) & 15u;
  let gEdge = gSoft.g * 255.0 * ${MEADOW_GROUND_EDGE_STEP.toFixed(4)};
  let texelM = cfg.domain.z / f32(gSize.x);
  if (gCode != 0u && gEdge >= 0.71 * texelM + 0.6) { return; }
  let litter = gSoft.a;
  if (litter > 0.90) { return; }

  let cover = meadowCoverAt(at + floraWarp(at));
  // Allow shade-tolerant woodland floor tufts & ferns to grow under dappled forest canopy instead of bare dirt!
  let amount = smoothstep(0.08, 0.56, cover.r) * (1.0 - 0.52 * litter);
  if (amount <= 0.05) { return; }

  h = continuumHash(h + 0x1b56c4e9u);
  let uKeep = floraUnit(h);
  // Thin hero botanicals naturally toward sparse margins so sparse edges reveal bare ground cleanly.
  if (uKeep > amount * 0.94) { return; }

  let weights = meadowMixWeights(cover.g, at);
  h = continuumHash(h + 0x2f1c3a7bu); let pickRole = floraUnit(h);
  let role = select(select(2u, 1u, pickRole < weights.x + weights.y), 0u, pickRole < weights.x);
  let rSeason = floraSeason.roles[role];
  let drift = floraDrift(at);

  // Pick native botanical archetype by climate pack, role & wildflower drift.
  h = continuumHash(h + 0x7a2e91c5u); let uSp = floraUnit(h);
  var typeId = 0u;
  if (floraCfg.counts.y != 0u) {
    // Tropical Caribbean archetypes (10..15): broomsedge-a/b, sourPaspalum, nutSedge, carpet-tuft, strand-sandbur.
    if (role == 0u) {
      typeId = select(select(13u, 12u, uSp < 0.74), 14u, uSp < 0.42);
    } else if (role == 1u) {
      typeId = select(select(select(13u, 12u, uSp < 0.80), 11u, uSp < 0.48), 10u, uSp < 0.24);
    } else {
      typeId = select(14u, 15u, uSp < 0.78);
    }
  } else {
    // Portugal / Temperate archetypes (0..9):
    // 0:wildOat-a 1:wildOat-b 2:brome-a 3:cocksfoot-a 4:cocksfoot-b 5:ribwort-a 6:ryegrass-clump 7:clover-daisy 8:field-poppy 9:upland-thyme-fescue
    if (role == 0u) {
      if (drift > 0.20 && uSp < 0.36 * drift + 0.14) {
        typeId = 7u; // clover & ox-eye daisy drift
      } else if (uSp < 0.26) {
        typeId = 6u; // ryegrass + bent flowering tuft
      } else if (uSp < 0.50) {
        typeId = select(4u, 3u, (seed & 1u) == 0u); // cocksfoot tussock
      } else if (uSp < 0.72) {
        typeId = 5u; // ribwort plantain rosette + ovoid heads
      } else if (uSp < 0.90) {
        typeId = select(1u, 0u, (seed & 2u) == 0u); // wild oat nodding panicle
      } else {
        typeId = 2u; // ripgut brome
      }
    } else if (role == 1u) {
      if (uSp < 0.38) {
        typeId = 9u; // upland red-fescue & Mediterranean thyme tussock
      } else if (uSp < 0.62) {
        typeId = 2u; // ripgut brome
      } else if (uSp < 0.80) {
        typeId = select(1u, 0u, (seed & 1u) == 0u); // wild oat
      } else if (uSp < 0.92) {
        typeId = 3u; // cocksfoot
      } else {
        typeId = 5u; // ribwort
      }
    } else {
      if (drift > 0.18 && uSp < 0.38 * drift + 0.14) {
        typeId = 8u; // scarlet field poppy & oat margin
      } else if (uSp < 0.42) {
        typeId = select(1u, 0u, (seed & 1u) == 0u); // tall wild oat
      } else if (uSp < 0.68) {
        typeId = 2u; // ripgut brome
      } else if (uSp < 0.86) {
        typeId = select(4u, 3u, (seed & 2u) == 0u); // cocksfoot
      } else {
        typeId = 5u; // ribwort
      }
    }
  }

  let baseH = floraTypeHeight(typeId);
  let billow = meadowWorldBillow(at);
  let lush = (0.72 + 0.46 * cover.b) * billow.x;
  let effH = baseH * lush * rSeason.leafFoot.w;
  if (snowGroundDepth(worldPos) > max(0.75 * effH, 0.08)) { return; }

  let shot = meadowEvalBallistics(at, groundY, seed);
  if (shot.buryDepth > 0.78) { return; }

  let slot = atomicAdd(&floraStood[3], 1u);
  if (slot >= floraCfg.counts.x) { return; }

  h = continuumHash(h + 0x5e0f6a21u); let yaw = floraUnit(h) * 6.2831853;
  h = continuumHash(h + 0xa7c34d09u); let scaleXZ = (0.82 + 0.38 * floraUnit(h)) * (0.85 + 0.22 * cover.b);
  let scaleY = scaleXZ * lush * rSeason.leafFoot.w * (1.0 - 0.65 * shot.buryDepth) * (1.0 - 0.45 * shot.pressDown);

  let wind = meadowWindField(at, F.camPos.w, F.windP[0]);
  let speed = max(F.windP[0].z, 0.0);
  let gustStrength = floraTypeSway(typeId) * (0.12 + 0.68 * wind.x * smoothstep(0.35, 9.5, speed));

  let rise = meadowGroundSlope(at, cfg.domain, elevation);
  let cy = cos(yaw); let sy = sin(yaw);
  let halfFoot = 0.5 * floraTypeSpan(typeId) * scaleXZ;
  // Terrain slope draped across the prototype's centered [-span/2..+span/2] quantization frame.
  let slopeLocal = vec2f(rise.x * cy + rise.y * sy, -rise.x * sy + rise.y * cy) * (halfFoot / max(scaleY, 0.15));
  let dh = vec4f(-slopeLocal.x - slopeLocal.y, slopeLocal.x - slopeLocal.y, -slopeLocal.x + slopeLocal.y, slopeLocal.x + slopeLocal.y);
  let pushWorld = shot.pushXZ * (0.45 * effH);
  let pushLocal = vec2f(pushWorld.x * cy + pushWorld.y * sy, -pushWorld.x * sy + pushWorld.y * cy) / max(scaleXZ, 0.15);

  let poseAt = slot * ${BOTANICAL_FLORA_POSE}u;
  // CONTINUUM_STRETCHED: pose[0] = (scaleX, scaleY, scaleZ, 0) applied before record.place.w (= 1.0).
  floraPoses[poseAt] = vec4f(scaleXZ, max(scaleY, 0.18), scaleXZ, 0.0);
  floraPoses[poseAt + 1u] = vec4f(wind.y, gustStrength, wind.x, f32(${CONTINUUM_WIND_FORM.DRAPED}u));
  floraPoses[poseAt + 2u] = dh;
  floraPoses[poseAt + 3u] = vec4f(pushLocal.x, 0.0, pushLocal.y, ${MEADOW_GUST_WAVE.toFixed(6)});
  // Keep stand=1.0 because scaleY already encodes exact seasonal height & lushness (continuumWindLean mixes 0.4..1.0).
  floraPoses[poseAt + 4u] = vec4f(1.0);

  let fade = 1.0 - smoothstep(floraCfg.grid.w, maxDist, dist);
  let driftU = u32(clamp(drift, 0.0, 1.0) * 255.0);
  let fadeU = u32(clamp(fade, 0.0, 1.0) * 255.0);
  let singeU = u32(clamp(shot.hotSinge, 0.0, 1.0) * 255.0);
  let spareX = (role & 3u) | (driftU << 8u) | (fadeU << 16u) | (singeU << 24u);
  let spareY = pack2x16float(vec2f(wind.x, clamp(wind.y * 0.5 + 0.5, 0.0, 1.0)));
  let spareZ = pack2x16float(vec2f(amount, clamp(effH, 0.05, 2.0)));

  var rec: ContinuumRecord;
  rec.place = vec4f(at.x, groundY, at.y, 1.0);
  rec.turn = vec4f(0.0, sin(yaw * 0.5), 0.0, cos(yaw * 0.5));
  rec.tag = vec4u((typeId & 0xffffu) | (${CONTINUUM_KIND.WIND}u << ${CONTINUUM_KIND_SHIFT}u) | ${CONTINUUM_STRETCHED}u, poseAt, seed, 0u);
  rec.spare = vec4u(spareX, spareY, spareZ, 0u);
  floraRecords[slot] = rec;
}
`;
}

// ------------------------------------------------------------------------------------------------- view material
function botanicalFloraPreludeWGSL() {
  return FRAME_WGSL + ATMO_CORE_WGSL + RAIN_SURFACE_WGSL + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + BOTANICAL_FLORA_SEASON_WGSL + /* wgsl */ `
struct BotanicalFloraLandCfg {
  domain: vec4f,
  params: vec4u,
  crater: vec4f,
  blocks: vec4i,
  scene: vec4f,
  more: vec4u,
  mixes: array<vec4f, 3>
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(5) var landLight: texture_2d<f32>;
@group(0) @binding(10) var<uniform> cfg: BotanicalFloraLandCfg;
@group(0) @binding(11) var<uniform> floraSeason: BotanicalFloraSeason;
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
` + LAND_CLOTH_SHADOW;
}

function botanicalFloraMaterialWGSL() {
  const O = BOTANICAL_ORGAN;
  return /* wgsl */ `
fn botanicalFloraShadowVis(world: vec3f, normal: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + normal * 0.04 + landSH.sun.xyz * 0.03, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let refZ = min(p.z - 0.08 / max(landSH.sun.w, 1.0), 0.99999);
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv, refZ);
  return mix(vec3f(1.0), s * landClothShadow(uv, refZ), fade);
}

fn botanicalFloraVarying(s: ContinuumSurface, v: ptr<function, ContinuumVarying>) {
  // Open botanical tufts (thin folded blades, panicles & petals) never collapse onto a solid convex dome or coarse splat:
  // beyond real 3D cluster resolution, the continuous seasonal GPU sward + woven thatch IS the seamless mid/far field.
  if (s.what != CONTINUUM_CLUSTER_ENTRY) {
    (*v).position = CONTINUUM_HIDDEN;
    return;
  }
  let spareX = s.record.spare.x;
  let role = min(spareX & 3u, 2u);
  let drift = f32((spareX >> 8u) & 255u) / 255.0;
  let fade = f32((spareX >> 16u) & 255u) / 255.0;
  let singe = f32((spareX >> 24u) & 255u) / 255.0;
  let windPack = unpack2x16float(s.record.spare.y);
  let metaPack = unpack2x16float(s.record.spare.z);
  let rSeason = floraSeason.roles[role];

  let along = f32(s.high & 255u) / 255.0;
  let organ = (s.high >> 8u) & 7u;
  let organSeed = f32((s.high >> 11u) & 31u) / 31.0;

  // Semantic seasonal visibility: hide out-of-season culms/seed-heads & wildflowers cleanly in vertex stage (zero fragment kill).
  let isCulm = (organ == ${O.CULM}u) || (organ == ${O.HEAD}u);
  let isFlower = (organ == ${O.PETAL}u) || (organ == ${O.DISK}u);
  if (isCulm && rSeason.dryFoot.w <= 0.04) {
    (*v).position = CONTINUUM_HIDDEN;
    return;
  }
  if (isFlower && rSeason.dryTip.w <= 0.05) {
    (*v).position = CONTINUUM_HIDDEN;
    return;
  }
  // Smoothly emerge culms & flowers vertically as their seasonal window ramps from 0.05 -> 1.0.
  if (isCulm && rSeason.dryFoot.w < 0.98) {
    let lift = rSeason.dryFoot.w;
    (*v).world.y = s.record.place.y + ((*v).world.y - s.record.place.y) * mix(0.28, 1.0, lift);
    (*v).position = continuumClipPulled((*v).world, 0.0);
  } else if (isFlower && rSeason.dryTip.w < 0.98) {
    let lift = rSeason.dryTip.w;
    (*v).world.y = s.record.place.y + ((*v).world.y - s.record.place.y) * mix(0.35, 1.0, lift);
    (*v).position = continuumClipPulled((*v).world, 0.0);
  }

  let packedCol = unpack4x8unorm(s.word);
  let ownCol = packedCol.rgb * packedCol.rgb;
  let acrossFold = packedCol.a;

  (*v).colour = ownCol;
  (*v).blade = vec4f(along, acrossFold, organSeed, f32(organ));
  (*v).floraMeta = vec4f(fade, singe, windPack.x, f32(role));
  (*v).aux = vec4f(drift, metaPack.x, max((*v).world.y - s.record.place.y, 0.0), windPack.y);
}

// Aperiodic spatial hash MSAA coverage (zero periodic IGN polka-dot lattice!) for smooth distance fade into the GPU sward.
fn botanicalFloraCoverage(v: ContinuumVarying, front: bool) -> u32 {
  let share = clamp(v.floraMeta.x, 0.0, 1.0);
  if (share >= 0.995) { return 0xffffffffu; }
  let n = clamp(v.coverage.w, 1u, 8u);
  if (n == 1u) { return select(0u, 1u, share >= 0.5); }
  let p = vec2u(v.position.xy);
  let h = continuumHash((p.x * 0x27d4eb2du) ^ continuumHash(p.y * 0x165667b1u + 0x9e3779b9u) ^ (v.coverage.z * 0x85ebca6bu));
  let jit = f32(h & 65535u) * (1.0 / 65536.0);
  let count = min(n, u32(floor(share * f32(n) + jit)));
  if (count == 0u) { return 0u; }
  let bits = (1u << count) - 1u;
  let rot = (h >> 16u) % n;
  return ((bits << rot) | (bits >> (n - rot))) & ((1u << n) - 1u);
}

fn botanicalFloraShade(v: ContinuumVarying, front: bool) -> vec4f {
  let world = v.world + continuumShift();
  let toEye = F.camPos.xyz - world;
  let dist = length(toEye);
  let view = toEye / max(dist, 1e-4);

  let along = clamp(v.blade.x, 0.0, 1.0);
  let acrossFold = clamp(v.blade.y, 0.0, 1.0);
  let organSeed = clamp(v.blade.z, 0.0, 1.0);
  let organ = u32(round(v.blade.w));
  let role = min(u32(round(v.floraMeta.w)), 2u);
  let rSeason = floraSeason.roles[role];
  let gust = clamp(v.floraMeta.z, 0.0, 1.0);
  let singe = clamp(v.floraMeta.y, 0.0, 1.0);
  let standH = max(v.aux.z, 0.0);

  // Per-organ live seasonal albedo synced identically with js/meadow-phenology.js & js/wgsl/meadow-blades.js.
  let vary = 0.84 + 0.32 * organSeed;
  let seasonalBlade = mix(rSeason.leafFoot.rgb, rSeason.leafTip.rgb, smoothstep(0.05, 0.95, along));
  let strawBlade = mix(rSeason.dryFoot.rgb, rSeason.dryTip.rgb, smoothstep(0.05, 0.95, along));
  let cured = snowCured(world);
  let baseDry = rSeason.leafTip.w;
  var dryShare = clamp(max(baseDry, cured), 0.0, 1.0);

  var albedo = mix(v.colour, seasonalBlade, 0.62) * vary;
  var isDry = 0.0;
  var translucency = 1.0;

  if (organ == ${O.BASAL}u) {
    // Prostrate lax basal leaves cure slightly earlier and sit deeper in canopy shade.
    let laxDry = smoothstep(organSeed - 0.14, organSeed + 0.14, clamp(dryShare * 1.35 + 0.12, 0.0, 1.0));
    albedo = mix(albedo * 0.88, strawBlade * vary, laxDry * 0.88);
    isDry = laxDry;
  } else if (organ == ${O.DRY}u) {
    albedo = mix(strawBlade * vary, v.colour * 1.1, 0.25);
    isDry = 1.0;
    translucency = 0.35;
  } else if (organ == ${O.LIVE}u) {
    // Individual blades transition cleanly to straw by organSeed as summer drought or winter curing advances.
    let bladeDry = smoothstep(organSeed - 0.12, organSeed + 0.12, dryShare);
    // Subtle sun-scorched tip on mature leaves, matching scripts/prepare-sward.mjs leafColour.
    let tipDry = smoothstep(0.58, 0.95, along) * clamp(dryShare * 0.85, 0.0, 0.7);
    albedo = mix(albedo, strawBlade * vary, max(bladeDry * 0.88, tipDry));
    isDry = max(bladeDry, tipDry * 0.6);
    // Pale central midrib vein along V-folded grass leaf (acrossFold near 0 = midrib crease).
    let midrib = (1.0 - smoothstep(0.0, 0.22, acrossFold)) * (1.0 - isDry * 0.5);
    albedo *= mix(1.0, 1.16, midrib);
  } else if (organ == ${O.CULM}u) {
    // Flowering stalks turn straw-gold faster as seed heads ripen.
    let culmDry = clamp(0.28 + 0.72 * max(dryShare, rSeason.dryFoot.w * 0.55), 0.0, 1.0);
    albedo = mix(albedo, strawBlade * vary, culmDry * 0.82);
    isDry = culmDry;
  } else if (organ == ${O.HEAD}u) {
    // Ripe spikelets, nodding oat panicles, cocksfoot lumps & brome plumes warm toward golden harvest.
    let headWarm = mix(v.colour, floraSeason.head.rgb * vary, 0.55);
    albedo = mix(headWarm, strawBlade * 1.12 * vary, max(dryShare * 0.65, cured * 0.85));
    isDry = 0.65;
    translucency = 0.55;
  } else if (organ == ${O.PETAL}u) {
    // Wildflower petals keep true botanical hue (ivory ox-eye daisy, scarlet poppy, violet thyme); stems stay crisp green.
    let petalMix = select(0.0, 0.12, along > 0.90);
    albedo = mix(v.colour * (0.94 + 0.14 * organSeed), floraSeason.flower.rgb, petalMix);
    translucency = select(0.65, 0.90, along > 0.90);
  } else {
    // Wildflower center disk (warm golden pollen or dark poppy stamen).
    albedo = v.colour * (0.92 + 0.16 * organSeed);
    translucency = 0.30;
  }

  // Wind-gust flattening highlight + ballistic scorch.
  let crest = smoothstep(0.08, 0.42, gust);
  albedo *= mix(0.88, 1.14, crest);
  if (singe > 0.001) {
    albedo = mix(albedo, mix(vec3f(0.022, 0.016, 0.011), vec3f(0.11, 0.048, 0.014), smoothstep(0.65, 0.98, along)), singe * 0.88);
  }

  var n = normalize(v.normal + vec3f(0.0, 1e-5, 0.0));
  if (!front || dot(n, view) < 0.0) { n = -n; }

  let rained = rainWetStanding(albedo, 0.58, n, world, rainPixelFoot(world), 0.15, 1.0, 0.0, 0.0, standH, 0.3);
  albedo = rained.albedo;

  let L = F.sunDir.xyz;
  let landUV = (v.world.xz - cfg.domain.xy) / cfg.domain.z + 0.5;
  let edge = min(min(landUV.x, 1.0 - landUV.x), min(landUV.y, 1.0 - landUV.y));
  let inDomain = select(0.0, smoothstep(0.0, 0.08, edge), cfg.more.z != 0u);
  let baked = textureSampleLevel(landLight, sampC, clamp(landUV, vec2f(0.0), vec2f(1.0)), 0.0);
  let valleyAO = clamp(1.0 + baked.b * inDomain * 0.52, 0.66, 1.15);
  let skyHorizonAO = mix(1.0, clamp(baked.a, 0.30, 1.0), inDomain);
  let topoAmb = valleyAO * skyHorizonAO;
  var castShadow = vec3f(1.0);
  let shFade = 1.0 - smoothstep(160.0, 210.0, dist);
  if (shFade > 0.001) { castShadow = mix(vec3f(1.0), botanicalFloraShadowVis(v.world, n), shFade); }
  let sunSeen = mix(1.0, baked.r, inDomain) * solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, L))).x;
  let direct = sunIlluminance() * sunSeen * solarShadowVisibility(castShadow);
  let moonSeen = vec3f(mix(1.0, baked.g, inDomain)) * lunarShadowVisibility(castShadow);

  // Canopy self-occlusion & green bounce matching js/wgsl/meadow-blades.js meadowBladeShade/Canopy seamlessly!
  let shade = mix(0.24, 1.0, pow(along, 0.80));
  let sunDeep = mix(shade, 1.0, 0.18);
  let nDotL = dot(n, L);
  let diffuse = max(nDotL, 0.0) * 0.86 + max(nDotL * 0.5 + 0.5, 0.0) * 0.14;
  let forward = pow(max(dot(-view, L), 0.0), 3.0);
  let through = (max(-nDotL, 0.0) * 0.55 + forward * 0.9) * sunDeep * translucency;
  let throughTint = mix(vec3f(1.25, 1.45, 0.55), vec3f(1.2), isDry);
  let halfway = normalize(view + L);
  let gloss = pow(max(dot(n, halfway), 0.0), 24.0) * (0.014 + 0.03 * pow(1.0 - max(dot(n, view), 0.0), 4.0));
  let skyLight = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x * 0.6, max(n.y, 0.15), n.z * 0.6)), 6.0).rgb;
  let canopyTint = mix(vec3f(1.0), vec3f(0.72, 1.0, 0.52), (0.28 + 0.45 * (1.0 - along)) * (1.0 - isDry * 0.7));
  let ambient = skyLight * canopyTint * mix(0.55, 1.0, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * shade * topoAmb;
  let sheen = skyLight * (crest * 0.045 * pow(1.0 - max(dot(n, view), 0.0), 2.0) + crest * 0.010) * shade * topoAmb;

  var col = albedo * (direct * diffuse * sunDeep / PI + ambient)
          + albedo * throughTint * direct * through * 0.34 / PI
          + direct * gloss * sunDeep / PI
          + sheen;
  col += lunarSurface(n, view, albedo, 0.76, vec3f(0.034), moonSeen);
  if (rained.wet > 0.001) {
    col += (textureSampleLevel(envCube, sampC, reflect(-view, n), 3.0).rgb * rainFilmMirror(n, view, rained.wet)
          + direct * pow(max(dot(n, halfway), 0.0), 48.0) * 0.35 * rained.wet / PI) * shade;
  }
  let valleyConcavity = clamp(-baked.b * inDomain * 1.85, 0.0, 1.0);
  return vec4f(surfaceAirValleys(col, world, valleyConcavity), 1.0);
}
`;
}

export const BOTANICAL_FLORA_SPEC = Object.freeze({
  name: 'botanicalFlora',
  prelude: botanicalFloraPreludeWGSL,
  core: false,
  data: BOTANICAL_FLORA_DATA,
  varyings: [
    ['colour', 'vec3f'],
    ['blade', 'vec4f'],
    ['floraMeta', 'vec4f'],
    ['aux', 'vec4f'],
  ],
  wgsl: botanicalFloraMaterialWGSL,
  salt: 13,
  cullMode: 'none',
  air: true,
  capture: false,
  coverage: true,
});
