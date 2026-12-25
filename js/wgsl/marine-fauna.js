// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shallow-Water Marine Fauna Continuum (AGENTS.md rules 1-3: fish, crustaceans, mollusks across all biomes):
//   stand     100% GPU compute pass scanning a world-locked shallow-water coastal grid around the eye, reading
//             live bathymetry (LAND_SAMPLING + continuumGroundLift), live FFT ocean wave heights, live tide state,
//             coastal wave shelter, rockyShoreTex, regional water clarity, and sea-surface temperature (biome) to
//             populate cohesive swimming fish schools, sideways-scuttling crabs, patrolling lobsters, and tide-aware
//             benthic/intertidal mollusks with zero CPU per-frame loops.
//   material  One-Continuum material (`capture: true`, group 3 free for waterCaptureWGSL) sampling 12-species
//             Nano Banana 3 2D-array PBR scale/chitin/shell albedo, OpenGL tangent normals, roughness, and
//             organ-aware fish guanine iridescence, fin translucency, glossy corneas, and clam mantle biophotonics.
import { FRAME_WGSL, ATMO_CORE_WGSL, CASCADES } from './common.js';
import { TIDE_STATE_STUB } from './celestial.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { LAND_SAMPLING, COASTAL_FIELD_SPAN_M } from './terrain.js';
import { CONTINUUM_CORE_WGSL } from '../continuum-core.js';
import { continuumGroundWGSL, CONTINUUM_GROUNDED } from '../continuum-ground.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_WIND_FORM, CONTINUUM_WIND_SWIM_POSE } from './continuum-wind.js';
import { CONTINUUM_IMPORTANT_FLAG, CONTINUUM_KIND, CONTINUUM_KIND_SHIFT, CONTINUUM_STRETCHED, CONTINUUM_TYPE } from '../continuum-format.js';

// Pose vec4f per instance: 1 stretch vec4f (CONTINUUM_STRETCHED) + 2 SWIM vec4f = 3 vec4f.
export const MARINE_FAUNA_POSE = 1 + CONTINUUM_WIND_SWIM_POSE;
// Stand uniform bytes: grid(16) + counts(16) + region(16) + biome(16) + heights[3](48) + spans[3](48) = 160 bytes.
export const MARINE_FAUNA_CFG_BYTES = 160;
// Stood indirect buffer: 4 words ([gx, 1, 1, count], read by continuumBatchArgs via word 3).
export const MARINE_FAUNA_STOOD_BYTES = 16;
// Material data group (group 0 land+PBR, group 1 clouds, group 2 continuum scene, group 3 FREE for waterCaptureWGSL!).
export const MARINE_FAUNA_DATA = Object.freeze({ group: 2, binding: 0 });
// Type material block (6 words in CONTINUUM_TYPE.material):
//   +0 meta (layer | animMode<<8 | iridU8<<16)
//   +1 meanCol (sqrt linear RGB + alpha=255 for far body/splat)
//   +2..+3 uvLow (vec2f), +4..+5 uvScale (vec2f)
export const MARINE_FAUNA_MATERIAL = Object.freeze({
  meta: CONTINUUM_TYPE.material,
  meanCol: CONTINUUM_TYPE.material + 1,
  uvLow: CONTINUUM_TYPE.material + 2,
  uvScale: CONTINUUM_TYPE.material + 4,
});
// Land resources bound in group 0 of marine fauna draw & capture shader (<= 16 textures, <= 8 storage buffers).
export const MARINE_FAUNA_LAND_BINDINGS = Object.freeze([0, 1, 2, 3, 4, 19, 20, 21, 24]);

// ------------------------------------------------------------------------------------------------- stand compute
export function marineFaunaStandWGSL() {
  return FRAME_WGSL + TIDE_STATE_STUB + CONTINUUM_CORE_WGSL + CONTINUUM_RECORD_WGSL + continuumGroundWGSL(0, 7) + LAND_SAMPLING + /* wgsl */ `
struct MarineFaunaCfg {
  grid: vec4f,       // x=benthicCellM, y=halfCells, z=maxDist, w=fadeStart
  counts: vec4u,     // x=capacity, y=gridSide, z=hasCoast, w=flags (bit0=seaDisp, bit1=rockyMask)
  region: vec4f,     // x=coastalCenterX, y=coastalCenterZ, z=coastalHalfSpan, w=clarity (1=tropical clear, 0=temperate/cold)
  biome: vec4f,      // x=waterTempNorm (0=cold Downeast/Scotland .. 0.45=temperate/Lisbon .. 1=tropical Caribbean), y=fishCellM, z=absLatDeg, w=reserved
  heights: array<vec4f, 3>,
  spans: array<vec4f, 3>,
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> LAND: Land;
@group(0) @binding(2) var elevation: texture_2d<f32>;
@group(0) @binding(3) var<uniform> nearTerrain: NearLand;
@group(0) @binding(4) var<storage, read> nearElevation: array<f32>;
@group(0) @binding(5) var coastalShelter: texture_2d<f32>;
@group(0) @binding(6) var coastalSamp: sampler;
@group(0) @binding(8) var<uniform> faunaCfg: MarineFaunaCfg;
@group(0) @binding(9) var<storage, read_write> faunaRecords: array<ContinuumRecord>;
@group(0) @binding(10) var<storage, read_write> faunaPoses: array<vec4f>;
@group(0) @binding(11) var<storage, read_write> faunaStood: array<atomic<u32>>;
@group(0) @binding(12) var seaDispTex: texture_2d_array<f32>;
@group(0) @binding(13) var seaSamp: sampler;
@group(0) @binding(14) var rockyShoreTex: texture_2d<f32>;

fn faunaWaveDisp(worldXZ: vec2f, transmit: f32) -> vec3f {
  if ((faunaCfg.counts.w & 1u) == 0u) { return vec3f(0.0); }
  var d = vec3f(0.0);
  let atten = clamp(0.30 + 0.70 * transmit, 0.25, 1.0);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    let invL = F.cascInvL[c >> 2u][c & 3u];
    if (invL <= 1e-6) { continue; }
    let w = select(0.55 * atten, atten, c <= 1u);
    d += textureSampleLevel(seaDispTex, seaSamp, worldXZ * invL, i32(c), 0.0).xyz * w;
  }
  return d;
}

fn faunaUnit(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
fn faunaShift() -> vec3f { return vec3f(nearTerrain.grid.y, 0.0, nearTerrain.grid.z); }
fn faunaLattice(c: vec2i) -> f32 {
  return faunaUnit(continuumHash((bitcast<u32>(c.x) * 0x27d4eb2du) ^ continuumHash(bitcast<u32>(c.y) * 0x165667b1u + 0x9e3779b9u)));
}
fn faunaNoise(q: vec2f) -> f32 {
  let c = vec2i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(faunaLattice(c), faunaLattice(c + vec2i(1, 0)), u.x);
  let b = mix(faunaLattice(c + vec2i(0, 1)), faunaLattice(c + vec2i(1, 1)), u.x);
  return mix(a, b, u.y);
}
fn faunaInView(centre: vec3f, radius: f32) -> bool {
  let z = dot(centre, F.camFwd.xyz);
  if (z < -radius) { return false; }
  let tx = length(F.camRight.xyz);
  let ty = length(F.camUp.xyz);
  let x = dot(centre, F.camRight.xyz) / max(tx, 1e-6);
  let y = dot(centre, F.camUp.xyz) / max(ty, 1e-6);
  if (abs(x) > z * tx + radius * sqrt(1.0 + tx * tx)) { return false; }
  return abs(y) <= z * ty + radius * sqrt(1.0 + ty * ty);
}
fn faunaQuatMul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  );
}
// Shortest-arc quaternion aligning local +Y to terrain normal n (for crabs, lobsters & mollusks climbing sloped rock).
fn faunaTiltQuat(n: vec3f) -> vec4f {
  let ny = clamp(n.y, -0.95, 1.0);
  return normalize(vec4f(n.z, 0.0, -n.x, 1.0 + ny));
}
fn faunaFishQuat(yaw: f32, pitch: f32) -> vec4f {
  let qY = vec4f(0.0, sin(yaw * 0.5), 0.0, cos(yaw * 0.5));
  let qP = vec4f(sin(-pitch * 0.5), 0.0, 0.0, cos(-pitch * 0.5));
  return faunaQuatMul(qY, qP);
}
fn faunaRockyAt(at: vec2f) -> f32 {
  if ((faunaCfg.counts.w & 2u) == 0u) { return 0.0; }
  let landUV = (at - LAND.domain.xy) / max(LAND.domain.z, 1.0) + 0.5;
  if (any(landUV < vec2f(0.0)) || any(landUV > vec2f(1.0))) { return 0.0; }
  return textureSampleLevel(rockyShoreTex, coastalSamp, landUV, 0.0).r;
}
fn faunaTransmitAt(at: vec2f, worldXZ: vec2f) -> f32 {
  if (faunaCfg.counts.z == 0u) { return 0.65; }
  let sh = textureSampleLevel(coastalShelter, coastalSamp, at / ${COASTAL_FIELD_SPAN_M}.0, 0.0);
  let offC = abs(worldXZ - faunaCfg.region.xy);
  let inC = 1.0 - smoothstep(faunaCfg.region.z - 600.0, faunaCfg.region.z - 80.0, max(offC.x, offC.y));
  return mix(0.65, sh.x, inC);
}
fn faunaReefField(at: vec2f, slopeMag: f32) -> f32 {
  // Identical spatial reef spur field as marine-flora.js so reef fish, giant clams & spiny lobsters
  // naturally cluster over coral bommies while conchs & blue crabs inhabit the sandy channels between them!
  let warp = vec2f(faunaNoise(at * 0.042 + vec2f(5.1, -11.4)), faunaNoise(at * 0.042 + vec2f(-14.2, 8.7))) - vec2f(0.5);
  let qAt = at + warp * 8.5;
  let reefMacro = faunaNoise(qAt * 0.068 + vec2f(13.7, -9.2));
  let reefMid = faunaNoise(qAt * 0.165 + vec2f(-5.4, 21.1));
  return reefMacro * 0.66 + reefMid * 0.34 + smoothstep(0.07, 0.24, slopeMag) * 0.20;
}
// Smooth organic figure-8 reef/kelp patrol trajectory for cohesive schooling fish.
fn faunaSchoolPos(center: vec2f, rX: f32, rZ: f32, ca: f32, sa: f32, u: f32, ph2: f32) -> vec2f {
  let lx = rX * sin(u) + rX * 0.22 * sin(u * 2.0 + ph2);
  let lz = rZ * sin(u * 0.5 + ph2) * cos(u * 0.5) * 1.45 + rZ * 0.32 * cos(u * 1.5 - ph2);
  return center + vec2f(lx * ca - lz * sa, lx * sa + lz * ca);
}

fn faunaEmit(
  typeId: u32,
  pos: vec3f,
  turn: vec4f,
  scaleXYZ: vec3f,
  swimA: vec4f,
  swimB: vec4f,
  grounded: bool,
  important: bool,
  fade: f32,
  depthM: f32,
  tint: f32,
  seed: u32,
) {
  let slot = atomicAdd(&faunaStood[3], 1u);
  if (slot >= faunaCfg.counts.x) { return; }
  let poseAt = slot * ${MARINE_FAUNA_POSE}u;
  faunaPoses[poseAt] = vec4f(scaleXYZ, 0.0);
  faunaPoses[poseAt + 1u] = swimA;
  faunaPoses[poseAt + 2u] = swimB;

  let fadeU = u32(clamp(fade, 0.0, 1.0) * 255.0);
  let depthU = u32(clamp(max(depthM, 0.0) / 20.0, 0.0, 1.0) * 255.0);
  let tintU = u32(clamp(tint, 0.0, 1.0) * 255.0);
  var rec: ContinuumRecord;
  rec.place = vec4f(pos, 1.0);
  rec.turn = turn;
  let gFlag = select(0u, ${CONTINUUM_GROUNDED}u, grounded) | select(0u, ${CONTINUUM_IMPORTANT_FLAG >>> 0}u, important);
  rec.tag = vec4u((typeId & 0xffffu) | (${CONTINUUM_KIND.WIND}u << ${CONTINUUM_KIND_SHIFT}u) | ${CONTINUUM_STRETCHED}u | gFlag, poseAt, seed, 0u);
  rec.spare = vec4u(fadeU | (depthU << 8u) | (tintU << 16u), 0u, 0u, 0u);
  faunaRecords[slot] = rec;
}

@compute @workgroup_size(1) fn marineFaunaReset() {
  atomicStore(&faunaStood[0], 0u);
  atomicStore(&faunaStood[1], 1u);
  atomicStore(&faunaStood[2], 1u);
  atomicStore(&faunaStood[3], 0u);
}

@compute @workgroup_size(8, 8, 1) fn marineFaunaStand(@builtin(global_invocation_id) id: vec3u) {
  let side = faunaCfg.counts.y;
  if (id.x >= side || id.y >= side || id.z >= 2u) { return; }
  let isBenthic = id.z == 1u;
  let cellM = select(faunaCfg.biome.y, faunaCfg.grid.x, isBenthic);
  let halfCells = faunaCfg.grid.y;
  let maxDist = select(faunaCfg.grid.z, faunaCfg.grid.z * 0.88, isBenthic);
  let fadeStart = select(faunaCfg.grid.w, faunaCfg.grid.w * 0.84, isBenthic);

  let shift = faunaShift();
  let eyeLocal = F.camPos.xyz - shift;
  let firstCell = vec2i(floor(eyeLocal.xz / cellM)) - vec2i(i32(halfCells));
  let cell = firstCell + vec2i(i32(id.x), i32(id.y));

  var h = continuumHash((bitcast<u32>(cell.x) * 0x517cc1b7u) ^ continuumHash(bitcast<u32>(cell.y) * 0x9e3779b9u + 0x27d4eb2du) ^ select(0x13579bdfu, 0x7f4a7c15u, isBenthic));
  let seed = h;
  h = continuumHash(h + 0x68e31da4u); let jx = 0.10 + 0.80 * faunaUnit(h);
  h = continuumHash(h + 0xb5297a4du); let jz = 0.10 + 0.80 * faunaUnit(h);
  let at = (vec2f(cell) + vec2f(jx, jz)) * cellM;

  let horizDist = length(at - eyeLocal.xz);
  if (horizDist > maxDist + 4.5) { return; }
  let halfDom = LAND.domain.z * 0.495;
  if (abs(at.x - LAND.domain.x) > halfDom || abs(at.y - LAND.domain.y) > halfDom) { return; }

  let clarity = clamp(faunaCfg.region.w, 0.0, 1.0);
  let waterTemp = clamp(faunaCfg.biome.x, 0.0, 1.0);
  let basin = u32(faunaCfg.biome.w + 0.5);
  let isIndoPacific = basin == 1u;
  let isTropical = (waterTemp >= 0.66) || (clarity > 0.42);
  let isCold = (waterTemp < 0.28) && (clarity <= 0.42);

  let tide = tideState();
  let tideY = tide.x;
  let rawHi = max(tide.z, 0.0);
  let rawLo = min(tide.w, 0.0);
  let rockweedHi = clamp(max(rawHi, 0.92), 0.92, 7.2);
  let rockweedLo = clamp(min(rawLo, -1.25), -7.2, -0.5);

  let bedY = landHeight(at);
  let maxBedY = select(rawLo - 0.55, select(rockweedHi + 0.18, rawLo - 0.35, isTropical), isBenthic);
  if (bedY > maxBedY || bedY < -20.0) { return; }

  let worldBase = vec3f(at.x, bedY, at.y) + shift;
  let transmit = faunaTransmitAt(at, worldBase.xz);
  let wave0 = faunaWaveDisp(worldBase.xz, transmit);
  let liveSeaY = tideY + wave0.y;
  let waterDepth = max(0.0, liveSeaY - bedY);
  let staticDepth = max(0.0, -bedY);

  // Coarse frustum check (generous radius for orbiting schools)
  let relCell = vec3f(worldBase.x, bedY + clamp(waterDepth * 0.45, 0.0, 2.5), worldBase.z) - F.camPos.xyz;
  let cellDist = length(relCell);
  if (cellDist > maxDist + 5.0) { return; }
  if (!faunaInView(earthCurve(relCell, F.camPos.y), select(5.8, 2.4, isBenthic)) && cellDist > 6.0) { return; }

  let hE = landHeight(at + vec2f(0.75, 0.0));
  let hW = landHeight(at - vec2f(0.75, 0.0));
  let hN = landHeight(at + vec2f(0.0, 0.75));
  let hS = landHeight(at - vec2f(0.0, 0.75));
  let rise = vec2f(hE - hW, hN - hS) / 1.50;
  let slopeMag = length(rise);
  let bedN = normalize(vec3f(-rise.x, 1.0, -rise.y));
  let rockyMask = faunaRockyAt(at);
  let rockHold = max(smoothstep(0.18, 0.36, slopeMag), smoothstep(0.22, 0.55, rockyMask));
  let reefField = faunaReefField(at, slopeMag);

  h = continuumHash(h + 0x1b56c4e9u); let uKeep = faunaUnit(h);
  h = continuumHash(h + 0x2f1c3a7bu); let uSp = faunaUnit(h);
  let t = F.camPos.w;

  // ============================================================================================
  // GUILD 0: COHESIVE SHALLOW-WATER FISH SCHOOLS (id.z == 0)
  // ============================================================================================
  if (!isBenthic) {
    if (waterDepth < 0.85 || slopeMag > 0.65) { return; }
    // Richer school density in tropical reefs & sheltered coves, still lively in temperate & cold kelp shelves!
    let reefBoost = select(1.0, 1.45, isTropical && reefField > 0.48);
    let shelterBoost = 0.72 + 0.45 * (1.0 - clamp(transmit, 0.0, 1.0));
    let schoolChance = clamp(select(0.24, 0.34, isTropical) * reefBoost * shelterBoost, 0.14, 0.58);
    if (uKeep > schoolChance) { return; }

    var fishType = 3u; // sea_bream
    var schoolN = 5u;
    var baseSpd = 0.78;
    var scaleLo = 0.85;
    var scaleHi = 1.25;

    if (isTropical) {
      if (reefField > 0.46) {
        if (uSp < 0.42) {
          fishType = 0u; schoolN = 6u; baseSpd = 0.84; scaleLo = 0.86; scaleHi = 1.26; // Atlantic Blue Tang
        } else if (uSp < 0.76) {
          fishType = 2u; schoolN = 7u; baseSpd = 0.76; scaleLo = 0.88; scaleHi = 1.28; // Sergeant Major Damselfish
        } else {
          fishType = 1u; schoolN = 3u; baseSpd = 0.68; scaleLo = 0.84; scaleHi = 1.22; // Stoplight Parrotfish
        }
      } else {
        if (uSp < 0.62) {
          fishType = 2u; schoolN = 6u; baseSpd = 0.74; scaleLo = 0.86; scaleHi = 1.24; // Sergeant Major over seagrass/sand
        } else {
          fishType = 1u; schoolN = 3u; baseSpd = 0.70; scaleLo = 0.86; scaleHi = 1.24; // Grazing Parrotfish
        }
      }
    } else if (isCold) {
      // Cold Downeast Maine / Bay of Fundy / Scotland kelp & rocky shelves
      if (uSp < 0.82 || staticDepth > 3.2) {
        fishType = 4u; schoolN = 5u; baseSpd = 0.92; scaleLo = 0.78; scaleHi = 1.24; // Atlantic Pollock
      } else {
        fishType = 3u; schoolN = 5u; baseSpd = 0.80; scaleLo = 0.82; scaleHi = 1.20; // Coastal Sea Bream overlap
      }
    } else {
      // Temperate / Mediterranean / Iberian rocky coves & eelgrass (Lisbon, Tagus, Azores)
      if (uSp < 0.78 || staticDepth < 4.5) {
        fishType = 3u; schoolN = 6u; baseSpd = 0.82; scaleLo = 0.84; scaleHi = 1.26; // White Sea Bream
      } else {
        fishType = 4u; schoolN = 4u; baseSpd = 0.90; scaleLo = 0.78; scaleHi = 1.18; // Deeper Atlantic Pollock
      }
    }

    // Reduce distant school member count smoothly to keep budget lean near the horizon
    if (cellDist > fadeStart * 0.75) { schoolN = min(schoolN, 3u); }

    h = continuumHash(h + 0x5e0f6a21u); let angS = faunaUnit(h) * 6.2831853;
    h = continuumHash(h + 0xa7c34d09u); let rX = 1.45 + 1.85 * faunaUnit(h);
    h = continuumHash(h + 0x3c6ef372u); let rZ = 1.25 + 1.65 * faunaUnit(h);
    h = continuumHash(h + 0x94d049bbu); let ph0 = faunaUnit(h) * 6.2831853;
    h = continuumHash(h + 0x6a09e667u); let ph2 = faunaUnit(h) * 6.2831853;
    let ca = cos(angS); let sa = sin(angS);
    let angRate = baseSpd / max(0.5 * (rX + rZ), 1.0);
    let uNow = t * angRate + ph0;
    let dtS = 0.14;
    let pPrev = faunaSchoolPos(at, rX, rZ, ca, sa, uNow - dtS * angRate, ph2);
    let pLead = faunaSchoolPos(at, rX, rZ, ca, sa, uNow, ph2);
    let pNext = faunaSchoolPos(at, rX, rZ, ca, sa, uNow + dtS * angRate, ph2);
    let velLead = (pNext - pPrev) / (2.0 * dtS);
    let spdLead = max(length(velLead), 0.12);
    let fwdLead = velLead / spdLead;
    let rightLead = vec2f(fwdLead.y, -fwdLead.x);
    let accLead = (pNext - 2.0 * pLead + pPrev) / (dtS * dtS);
    let latAcc = dot(accLead, rightLead);
    let turnCurv = clamp(latAcc / max(spdLead * spdLead, 0.35), -1.35, 1.35);

    // Preferred cruising altitude above seabed (reef fish hover ~0.5..2.2 m above coral heads; pollock cruise mid-kelp)
    let prefHover = select(0.55 + 0.55 * faunaUnit(continuumHash(h + 17u)), 0.75 + 1.35 * faunaUnit(continuumHash(h + 17u)), fishType == 4u);
    let camSub = F.camPos.y < liveSeaY + 0.15;

    for (var m = 0u; m < schoolN; m++) {
      let mh = continuumHash(seed ^ (m * 0x9e3779b9u + 0x517cc1b7u));
      let u1 = faunaUnit(mh);
      let u2 = faunaUnit(continuumHash(mh + 0x68e31da4u));
      let u3 = faunaUnit(continuumHash(mh + 0xb5297a4du));
      let u4 = faunaUnit(continuumHash(mh + 0x1b56c4e9u));
      let mf = f32(m);
      let row = floor((mf + 1.0) * 0.5);
      let sideS = select(1.0, -1.0, (m & 1u) == 1u);
      // Natural loose 3D shoal spacing (never rigid military grid)
      let trailOff = -row * (0.42 + 0.24 * u1) + sin(t * 1.15 + mf * 1.9) * 0.14;
      let latOff = select(0.0, sideS * (0.28 + 0.36 * row) * (0.75 + 0.50 * u2), m > 0u) + cos(t * 1.35 + mf * 2.7) * 0.15;
      let vertOff = (u3 - 0.45) * 0.52 + sin(t * 0.95 + mf * 2.3) * 0.12;

      var fXZ = pLead + fwdLead * trailOff + rightLead * latOff;
      let fBed = landHeight(fXZ);
      if (fBed > rawLo - 0.42 || fBed < -21.0) { continue; }
      let fSurf = tideY + faunaWaveDisp(fXZ + shift.xz, transmit).y;
      // Lift tropical reef fish cleanly ABOVE solid interlocking coral reef domes (marine-flora.js packs coral heads
      // up to ~1.3..1.9 m tall wherever reefField > 0.50 && troughClear > 0.35) so schools glide over the reef canopy!
      var canopyFloor = 0.28;
      if (isTropical) {
        let swellHsF = select(0.85, F.cascL[1].z, F.cascL[1].w > 1.0);
        let fTroughClear = (rawLo - fBed) - (0.55 + swellHsF * 0.44);
        if (fTroughClear > 0.30) {
          let fReef = faunaReefField(fXZ, slopeMag);
          if (fReef > 0.48) {
            canopyFloor = mix(1.15, 1.95, smoothstep(0.48, 0.66, fReef));
          }
        }
      }
      let minFishY = fBed + canopyFloor;
      let maxFishY = fSurf - 0.34;
      if (maxFishY <= minFishY + 0.08) { continue; }
      var fY = clamp(fBed + max(prefHover, canopyFloor + 0.18) + vertOff, minFishY, maxFishY);

      // Gentle diver-avoidance parting when underwater camera swims right into a school!
      let fWorld = vec3f(fXZ.x, fY, fXZ.y) + shift;
      let fromCam = fWorld - F.camPos.xyz;
      let distCam = length(fromCam);
      var evadeBoost = 0.0;
      var moveDir = fwdLead;
      if (camSub && distCam < 4.5 && distCam > 0.15) {
        let evade = smoothstep(4.5, 1.1, distCam);
        let awayXZ = normalize(fromCam.xz + vec2f(1e-4, 0.0));
        fXZ += awayXZ * (evade * 1.35);
        fY = clamp(fY + clamp(fromCam.y / max(distCam, 0.4), -0.5, 0.5) * evade * 0.45, minFishY, maxFishY);
        moveDir = normalize(mix(fwdLead, awayXZ, evade * 0.65));
        evadeBoost = evade;
      }

      let finalRel = vec3f(fXZ.x, fY, fXZ.y) + shift - F.camPos.xyz;
      let finalDist = length(finalRel);
      let fade = 1.0 - smoothstep(fadeStart, maxDist, finalDist);
      if (fade <= 0.01) { continue; }
      if (!faunaInView(earthCurve(finalRel, F.camPos.y), 0.75) && finalDist > 3.5) { continue; }

      let yaw = atan2(moveDir.x, moveDir.y) + sin(t * 1.7 + mf * 2.1) * 0.06;
      let pitch = clamp(cos(t * 0.95 + mf * 2.3) * 0.09, -0.28, 0.28);
      let bank = clamp(-turnCurv * 0.22, -0.32, 0.32);
      let sc = mix(scaleLo, scaleHi, u4);
      let fishLen = max(faunaCfg.spans[fishType >> 2u][fishType & 3u], 0.16);
      let tailRate = (5.8 + spdLead * 4.8) * (1.0 + evadeBoost * 0.85) / max(sc, 0.7);
      let swimPhase = t * tailRate + mf * 1.73 + ph0;
      // Scale carangiform tail beat (~7..10% of body length) and turning arc (~12% of body length max) strictly
      // to each species' metric body length so 0.18..0.25 m reef fish glide organically without sharp kinks!
      let swimAmp = fishLen * (0.068 + 0.028 * clamp(spdLead, 0.0, 1.4)) * (1.0 + evadeBoost * 0.35);
      let turnBendM = clamp(turnCurv, -1.0, 1.0) * fishLen * 0.13;
      let swimA = vec4f(swimPhase, swimAmp, 5.2, f32(${CONTINUUM_WIND_FORM.SWIM}u));
      let swimB = vec4f(turnBendM, bank, 0.0, fishLen * 0.32 * sc);

      faunaEmit(
        fishType,
        vec3f(fXZ.x, fY, fXZ.y),
        faunaFishQuat(yaw, pitch),
        vec3f(sc, sc, sc),
        swimA,
        swimB,
        false,
        camSub && finalDist < 6.5,
        fade,
        max(0.0, fSurf - fY),
        0.30 + 0.40 * u2,
        mh,
      );
    }
    return;
  }

  // ============================================================================================
  // GUILD 1: BENTHIC & INTERTIDAL CRUSTACEANS + MOLLUSKS (id.z == 1)
  // ============================================================================================
  let isIntertidal = (!isTropical) && (bedY >= rockweedLo - 0.35) && (bedY <= rockweedHi + 0.16);
  let maxBenchSlope = select(0.58, 1.15, isIntertidal);
  if (slopeMag > maxBenchSlope) { return; }

  var benType = 7u;
  var benChance = 0.0;
  var isCrustacean = false;
  var isSideways = false;
  var isMussel = false;
  var isClam = false;
  var scLo = 0.85;
  var scHi = 1.25;

  if (isTropical) {
    if (bedY > rawLo - 0.38 || staticDepth > 18.0) { return; }
    // Avoid burying benthic fauna underneath dense interlocking coral reef domes (marine-flora.js packs solid
    // 1.2..2.0 m coral heads wherever reefField > 0.50 && troughClear > 0.35); seat Giant Clams & Spiny Lobsters
    // right on the sunlit coral reef apron, shallow ledges & sandy reef crevices, and seat Queen Conchs & Blue Crabs
    // in open white-sand lagoon channels & seagrass margins!
    let swellHsB = select(0.85, F.cascL[1].z, F.cascL[1].w > 1.0);
    let troughClearB = (rawLo - bedY) - (0.55 + swellHsB * 0.44);
    let underCoralDome = (reefField > 0.49) && (troughClearB > 0.32) && (staticDepth <= 21.0);
    if (underCoralDome) { return; }
    let reefApron = (reefField >= 0.32) || (slopeMag > 0.12);
    if (reefApron) {
      // Sunlit reef apron & shallow rubble ledges: Fluted Giant Clams (Tridacna) in Indo-Pacific reefs,
      // Caribbean Spiny Lobsters & Queen Conchs in Atlantic/Caribbean reefs!
      benChance = 0.42;
      if (isIndoPacific && uSp < 0.62 && staticDepth < 11.5) {
        benType = 10u; isClam = true; scLo = 0.85; scHi = 1.35;             // Indo-Pacific Fluted Giant Clam
      } else if (!isIndoPacific && uSp < 0.34 && staticDepth < 11.5) {
        benType = 9u; scLo = 0.88; scHi = 1.28;                             // Caribbean Queen Conch on reef apron
      } else {
        benType = 5u; isCrustacean = true; scLo = 0.90; scHi = 1.25;        // Spiny Lobster
      }
    } else if (staticDepth <= 11.5) {
      // Bright sandy lagoons & seagrass clearings: Queen Conchs & scuttling Atlantic Blue Crabs (prefer open sand!)
      let grassField = faunaNoise(at * 0.085 + vec2f(-19.3, 7.6)) * 0.65 + faunaNoise((at) * 0.165 + vec2f(-5.4, 21.1)) * 0.35;
      let sandOpen = 1.0 - smoothstep(0.42, 0.58, grassField);
      benChance = mix(0.08, 0.38, sandOpen);
      if (uSp < 0.54) {
        benType = 9u; scLo = 0.88; scHi = 1.28;                             // Queen Conch
      } else {
        benType = 8u; isCrustacean = true; isSideways = true; scLo = 0.88; scHi = 1.28; // Atlantic Blue Crab
      }
    }
  } else if (isIntertidal && rockHold > 0.14) {
    // Temperate & Cold Downeast Maine / Bay of Fundy / Lisbon rocky intertidal ledges:
    // Dense Blue Mussel beds clinging to granite alongside rockweed + sideways-scuttling Rock Shore Crabs!
    benChance = clamp(rockHold * 0.68, 0.18, 0.62);
    if (uSp < 0.72) {
      benType = 11u; isMussel = true; scLo = 0.88; scHi = 1.42;             // Blue Mussel Cluster
    } else if (bedY <= tideY + 0.25) {
      benType = 7u; isCrustacean = true; isSideways = true; scLo = 0.84; scHi = 1.28; // Rock Shore Crab
    }
  } else if (bedY < rawLo - 0.35 && staticDepth <= 16.5) {
    // Subtidal temperate & cold shelves
    if (isCold) {
      if (rockHold > 0.14 || slopeMag > 0.12 || reefField > 0.50) {
        benChance = 0.34;
        if (uSp < 0.44 && staticDepth >= 1.1) {
          benType = 6u; isCrustacean = true; scLo = 0.86; scHi = 1.25;      // Downeast Atlantic Clawed Lobster
        } else if (uSp < 0.76) {
          benType = 7u; isCrustacean = true; isSideways = true; scLo = 0.84; scHi = 1.26; // Rock Shore Crab
        } else if (staticDepth < 5.0) {
          benType = 11u; isMussel = true; scLo = 0.88; scHi = 1.35;         // Subtidal Blue Mussel Cluster
        }
      } else {
        benChance = 0.18;
        benType = 7u; isCrustacean = true; isSideways = true; scLo = 0.82; scHi = 1.22;
      }
    } else {
      // Temperate / Mediterranean rocky coves & sandy flats (Lisbon, Iberian & European coasts)
      if (rockHold > 0.14 || slopeMag > 0.12) {
        benChance = 0.32;
        if (uSp < 0.45) {
          benType = 7u; isCrustacean = true; isSideways = true; scLo = 0.84; scHi = 1.26; // Shore Crab
        } else if (uSp < 0.78 && staticDepth < 4.5) {
          benType = 11u; isMussel = true; scLo = 0.86; scHi = 1.34;         // Blue Mussel Cluster
        } else {
          benType = 6u; isCrustacean = true; scLo = 0.84; scHi = 1.18;      // European/Atlantic Lobster
        }
      } else if (staticDepth <= 9.5) {
        benChance = 0.24;
        if (uSp < 0.68) {
          benType = 8u; isCrustacean = true; isSideways = true; scLo = 0.85; scHi = 1.24; // Blue / Swimming Crab
        } else {
          benType = 7u; isCrustacean = true; isSideways = true; scLo = 0.82; scHi = 1.20;
        }
      }
    }
  }

  if (benChance <= 0.02 || uKeep > benChance) { return; }

  h = continuumHash(h + 0x5e0f6a21u); let uYaw = faunaUnit(h);
  h = continuumHash(h + 0xa7c34d09u); let uSc = faunaUnit(h);
  h = continuumHash(h + 0x3c6ef372u); let uPh = faunaUnit(h);
  let sc = mix(scLo, scHi, uSc);

  var placeXZ = at;
  var placeY = bedY;
  var placeN = bedN;
  var yaw = uYaw * 6.2831853;
  var swimA = vec4f(0.0, 0.0, 0.0, f32(${CONTINUUM_WIND_FORM.SWIM}u));
  var swimB = vec4f(0.0, 0.0, 2.0, 0.08 * sc);

  if (isCrustacean) {
    // Closed curved benthic foraging loop on seabed/rocks: crabs scuttle sideways, lobsters walk forward!
    let loopR = select(0.55 + 0.55 * uPh, 0.42 + 0.48 * uPh, isSideways);
    let angR = select(0.22, 0.36, isSideways) / max(loopR, 0.35);
    let uL = t * angR + uPh * 6.2831853;
    // Brief natural foraging pauses where the crab/lobster halts and waves claws/antennae
    let walkGate = smoothstep(-0.15, 0.25, sin(t * 0.42 + uPh * 11.3));
    let effU = uL - 0.18 * cos(t * 0.42 + uPh * 11.3);
    let dtC = 0.16;
    let p0 = at + vec2f(loopR * cos(effU), loopR * 0.72 * sin(effU * 1.0 + uYaw));
    let p1 = at + vec2f(loopR * cos(effU + dtC * angR), loopR * 0.72 * sin((effU + dtC * angR) + uYaw));
    let moveV = (p1 - p0) / dtC;
    let mBed = landHeight(p0);
    // Only commit moved position if it stays submerged (or wet intertidal for shore crabs)
    let moveOk = (mBed <= maxBedY) && (mBed >= -20.0);
    placeXZ = select(at, p0, moveOk);
    placeY = select(bedY, mBed, moveOk);
    let mE = landHeight(placeXZ + vec2f(0.45, 0.0));
    let mW = landHeight(placeXZ - vec2f(0.45, 0.0));
    let mN = landHeight(placeXZ + vec2f(0.0, 0.45));
    let mS = landHeight(placeXZ - vec2f(0.0, 0.45));
    placeN = normalize(vec3f(-(mE - mW) / 0.90, 1.0, -(mN - mS) / 0.90));
    let moveYaw = atan2(moveV.x, moveV.y);
    // Crabs face perpendicular to travel direction so they genuinely scuttle sideways!
    yaw = select(moveYaw, moveYaw + 1.5707963 * select(1.0, -1.0, (seed & 4u) != 0u), isSideways);
    let gaitSpeed = select(4.8, 7.2, isSideways);
    let gaitAmp = select(0.15, 1.0, moveOk) * (0.18 + 0.82 * walkGate);
    swimA = vec4f(t * gaitSpeed + uPh * 6.2831853, gaitAmp, t * 1.9 + uPh * 9.0, f32(${CONTINUUM_WIND_FORM.SWIM}u));
    swimB = vec4f(select(0.0, 1.0, isSideways), 0.0, 1.0, 0.12 * sc);
  } else {
    // Mollusks: Giant Clams gently breathe/pulse sunlit mantle; Intertidal Mussels shut tight when exposed!
    let wetSub = smoothstep(-0.04, 0.18, liveSeaY - placeY);
    var gape = 0.0;
    if (isClam) {
      gape = (0.032 + 0.022 * sin(t * 0.55 + uPh * 6.2831853)) * wetSub;
    } else if (isMussel) {
      gape = (0.045 + 0.018 * sin(t * 0.72 + uPh * 6.2831853)) * wetSub;
    }
    swimA = vec4f(t * 1.65 + uPh * 6.2831853, 1.0, gape, f32(${CONTINUUM_WIND_FORM.SWIM}u));
    swimB = vec4f(0.0, 0.0, 2.0, 0.09 * sc);
  }

  let finalWorld = vec3f(placeXZ.x, placeY, placeXZ.y) + shift;
  let finalDist = length(finalWorld - F.camPos.xyz);
  let fade = 1.0 - smoothstep(fadeStart, maxDist, finalDist);
  if (fade <= 0.01) { return; }
  if (!faunaInView(earthCurve(finalWorld - F.camPos.xyz, F.camPos.y), 0.75 * sc) && finalDist > 3.0) { return; }

  let qYaw = vec4f(0.0, sin(yaw * 0.5), 0.0, cos(yaw * 0.5));
  let qTilt = faunaTiltQuat(placeN);
  let qFinal = faunaQuatMul(qTilt, qYaw);
  let seatSink = select(0.010, 0.004, isCrustacean);

  faunaEmit(
    benType,
    vec3f(placeXZ.x, placeY - seatSink, placeXZ.y),
    qFinal,
    vec3f(sc, sc, sc),
    swimA,
    swimB,
    true,
    finalDist < 6.5,
    fade,
    max(0.0, liveSeaY - placeY),
    0.25 + 0.50 * uPh,
    seed,
  );
}
`;
}

// ------------------------------------------------------------------------------------------------- view + capture material
function marineFaunaPreludeWGSL() {
  return FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(10) var faunaAlbedoTex: texture_2d_array<f32>;
@group(0) @binding(11) var faunaDetailTex: texture_2d_array<f32>;
@group(0) @binding(12) var faunaRepeatSamp: sampler;
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
` + LAND_CLOTH_SHADOW;
}

function marineFaunaMaterialWGSL() {
  const M = MARINE_FAUNA_MATERIAL;
  return /* wgsl */ `
fn marineFaunaShadowVis(world: vec3f, normal: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + normal * 0.04 + landSH.sun.xyz * 0.03, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let refZ = min(p.z - 0.06 / max(landSH.sun.w, 1.0), 0.99999);
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv, refZ);
  return mix(vec3f(1.0), s * landClothShadow(uv, refZ), fade);
}

fn marineFaunaMappedNormal(geometric: vec3f, detail: vec3f, dx: vec3f, dy: vec3f, ux: vec2f, uy: vec2f) -> vec3f {
  let det = ux.x * uy.y - ux.y * uy.x;
  let dir = select(-1.0, 1.0, det >= 0.0);
  let tangent = dx * uy.y - dy * ux.y;
  let bitangent = dy * ux.x - dx * uy.x;
  var n = geometric;
  if (abs(det) > 1e-12 && dot(tangent, tangent) > 1e-16 && dot(bitangent, bitangent) > 1e-16 && dot(detail, detail) > 1e-16) {
    let tRaw = tangent - geometric * dot(tangent, geometric);
    let bRaw = bitangent - geometric * dot(bitangent, geometric);
    if (dot(tRaw, tRaw) > 1e-16 && dot(bRaw, bRaw) > 1e-16) {
      let t = normalize(tRaw) * dir;
      let b = normalize(bRaw) * dir;
      let s = normalize(vec3f(detail.xy, max(detail.z, 0.35)));
      n = normalize(t * s.x - b * s.y + geometric * s.z);
    }
  }
  return n;
}

fn marineFaunaVarying(s: ContinuumSurface, v: ptr<function, ContinuumVarying>) {
  let metaWord = continuumType(s.model, ${M.meta}u);
  let layer = metaWord & 15u;
  let animMode = (metaWord >> 8u) & 3u;
  let typeIrid = f32((metaWord >> 16u) & 255u) / 255.0;

  let spareX = s.record.spare.x;
  let fade = f32(spareX & 255u) / 255.0;
  let instTint = 0.86 + 0.28 * (f32((spareX >> 16u) & 255u) / 255.0);

  let meanColP = unpack4x8unorm(continuumType(s.model, ${M.meanCol}u));
  let meanLin = meanColP.rgb * meanColP.rgb;
  let isCluster = s.what == CONTINUUM_CLUSTER_ENTRY;
  let packedCol = unpack4x8unorm(select(continuumType(s.model, ${M.meanCol}u), s.word, isCluster));
  let ownCol = packedCol.rgb * packedCol.rgb;
  let along = select(0.5, f32(s.high & 255u) / 255.0, isCluster);
  let organ = select(0u, (s.high >> 8u) & 7u, isCluster);

  var uv = vec2f(0.5);
  if (isCluster) {
    let uvLow = vec2f(continuumTypeF(s.model, ${M.uvLow}u), continuumTypeF(s.model, ${M.uvLow + 1}u));
    let uvScale = vec2f(continuumTypeF(s.model, ${M.uvScale}u), continuumTypeF(s.model, ${M.uvScale + 1}u));
    uv = uvLow + continuumUV(s.vertex) * uvScale;
  }

  (*v).uv = uv;
  (*v).colour = select(meanLin, ownCol, isCluster);
  (*v).faunaA = vec4f(f32(layer), along, typeIrid, f32(animMode));
  (*v).faunaB = vec4f(fade, instTint, f32(organ), select(0.0, 1.0, isCluster));
}

fn marineFaunaCoverage(v: ContinuumVarying, front: bool) -> u32 {
  let share = clamp(v.faunaB.x, 0.0, 1.0);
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

fn marineFaunaShade(v: ContinuumVarying, front: bool) -> vec4f {
  let world = v.world + continuumShift();
  let toEye = F.camPos.xyz - world;
  let dist = length(toEye);
  let view = toEye / max(dist, 1e-4);

  let layer = i32(round(v.faunaA.x));
  let along = clamp(v.faunaA.y, 0.0, 1.0);
  let typeIrid = clamp(v.faunaA.z, 0.0, 1.0);
  let animMode = u32(round(v.faunaA.w));
  let instTint = v.faunaB.y;
  let organ = u32(round(v.faunaB.z));
  let isCluster = v.faunaB.w > 0.5;
  let isFish = (animMode == 0u);
  let isEye = (organ == 4u);
  let isFin = isFish && (organ == 1u || organ == 2u || organ == 3u);
  let isClamMantle = (layer == 10 && organ == 5u);
  let isConchLip = (layer == 9 && organ == 5u);

  // Exact 1:1 native Tripo HD v3.1 UV coordinates (per-species 1K PBR albedo, OpenGL tangent normal & roughness)
  let uvSample = clamp(v.uv, vec2f(0.001), vec2f(0.999));

  // Screen-space derivatives strictly in uniform control flow (TBDR rule)
  let ux = dpdx(uvSample);
  let uy = dpdy(uvSample);
  let dx = dpdx(v.world);
  let dy = dpdy(v.world);
  let texAlb = textureSampleGrad(faunaAlbedoTex, faunaRepeatSamp, uvSample, layer, ux, uy);
  let texDet = textureSampleGrad(faunaDetailTex, faunaRepeatSamp, uvSample, layer, ux, uy);

  var geomN = normalize(v.normal + vec3f(0.0, 1e-5, 0.0));
  if (!front) { geomN = -geomN; }
  let detRaw = texDet.xyz * (255.0 / 127.0) - vec3f(128.0 / 127.0);
  let detSigned = vec3f(detRaw.xy * 0.92, detRaw.z);
  let n = select(geomN, marineFaunaMappedNormal(geomN, detSigned, dx, dy, ux, uy), isCluster && dist < 24.0);

  var roughness = clamp(select(0.42, texDet.a, isCluster) * select(0.92, 0.78, isFish), 0.12, 0.88);
  if (isClamMantle) { roughness = clamp(roughness * 0.82, 0.22, 0.55); }

  // Native UV-mapped Tripo HD v3.1 linear PBR albedo (decoded from sqrt-encoded rgba8unorm) on near/mid clusters;
  // seamlessly hands off to Tripo-sampled per-vertex linear colour (v.colour) on far morphs & horizon splats!
  let baseAlb = select(v.colour, texAlb.rgb * texAlb.rgb, isCluster) * instTint;

  let seaY = seaLevel();
  let subDepth = max(0.0, seaY - world.y);
  let subMask = smoothstep(0.0, 0.18, subDepth);
  let exposedWet = smoothstep(-0.04, 0.12, world.y - seaY);
  let camSub = smoothstep(0.04, -0.18, F.camPos.y - seaY);
  let subTone = mix(select(vec3f(0.76, 0.78, 0.74), vec3f(0.84, 0.86, 0.84), isFish), vec3f(0.96, 0.98, 0.96), camSub);
  let albedo = clamp(baseAlb * mix(vec3f(0.88), subTone, subMask), vec3f(0.004), vec3f(0.95));

  // Snell-refracted underwater sunlight + land & cloud shadows
  let sunAir = F.sunDir.xyz;
  let L = normalize(vec3f(sunAir.x * 0.75, max(sunAir.y, 0.18), sunAir.z * 0.75));
  var castShadow = vec3f(1.0);
  if (dist < 100.0) { castShadow = marineFaunaShadowVis(v.world, n); }
  let cloudVis = solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, sunAir))).x;
  let direct = sunIlluminance() * step(0.0, sunAir.y) * cloudVis * solarShadowVisibility(castShadow);
  let moonSeen = lunarShadowVisibility(castShadow);

  // Snell's 48.6-deg critical-cone underwater ambient skylight + turquoise seabed bounce
  let nDotL = dot(n, L);
  let diffuse = max(nDotL, 0.0) * 0.88 + max(nDotL * 0.5 + 0.5, 0.0) * 0.12;
  let skyLight = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x * 0.35, max(n.y, 0.30), n.z * 0.35)), 4.5).rgb;
  let uwZenith = pow(clamp(n.y * 0.5 + 0.5, 0.0, 1.0), 1.35);
  let uwSkyFactor = mix(mix(0.14, 0.44, uwZenith), mix(0.28, 0.62, uwZenith), camSub);
  let airSkyFactor = mix(0.46, 0.94, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  let skyFactor = mix(airSkyFactor, uwSkyFactor, subMask);
  let sandBounce = vec3f(0.05, 0.085, 0.08) * (1.0 - max(n.y, 0.0)) * subMask;
  let ambient = skyLight * skyFactor + sandBounce;

  // Organ-aware specular, fish guanine iridescence flash, fin translucency, and clam mantle biophotonic sheen!
  let ndv = max(dot(n, view), 0.0);
  let fresnel = pow(1.0 - ndv, 4.0);
  let halfway = normalize(view + L);
  let ndh = max(dot(n, halfway), 0.0);
  let specPow = mix(140.0, 18.0, roughness);
  let iridMap = select(0.5, texAlb.a, isCluster) * typeIrid;
  let specGain = (1.0 - roughness) * (1.0 - roughness) * select(mix(0.18, 0.42, exposedWet), 0.48 + 0.45 * iridMap, isFish || isEye || isConchLip);
  let iridShift = mix(vec3f(1.0), vec3f(0.72, 1.08, 1.18), fresnel * select(0.0, 0.75, isFish || isClamMantle));
  let spec = direct * pow(ndh, specPow) * specGain * iridShift / PI;

  // Backlit translucent glow through thin fish fins
  let finTrans = select(0.0, 0.42 * along, isFin);
  let forward = pow(max(dot(-view, L), 0.0), 2.6);
  let finGlow = albedo * direct * (max(-nDotL, 0.0) * 0.4 + forward * 0.75) * finTrans / PI;

  // Iridescent grazing-angle guanine shimmer on turning fish & sunlit Tridacna giant clam mantles
  let reflDir = reflect(-view, n);
  let envGlint = min(textureSampleLevel(envCube, sampC, vec3f(reflDir.x, max(reflDir.y, 0.06), reflDir.z), 3.0).rgb, vec3f(2.0));
  let sheenAmt = select(
    exposedWet * (0.025 + 0.095 * fresnel) + select(0.0, 0.24 * (0.35 + 0.65 * fresnel), isClamMantle),
    (0.04 + 0.22 * fresnel) * iridMap,
    isFish,
  );
  let sheen = envGlint * sheenAmt * mix(vec3f(1.0), albedo * 2.2 + vec3f(0.25), select(0.35, 0.85, isClamMantle));

  var col = albedo * (direct * diffuse / PI + ambient) + spec + finGlow + sheen;
  col += lunarSurface(n, view, albedo, roughness, vec3f(0.03), moonSeen);
  let aired = continuumAir(col, world);
  return vec4f(select(col, aired, F.camPos.y >= seaY), 1.0);
}
`;
}

export const MARINE_FAUNA_SPEC = Object.freeze({
  name: 'marineFauna',
  prelude: marineFaunaPreludeWGSL,
  core: false,
  data: MARINE_FAUNA_DATA,
  varyings: [
    ['uv', 'vec2f'],
    ['colour', 'vec3f'],
    ['faunaA', 'vec4f'],
    ['faunaB', 'vec4f'],
  ],
  wgsl: marineFaunaMaterialWGSL,
  salt: 23,
  cullMode: 'none',
  air: true,
  capture: true,
  coverage: true,
});
