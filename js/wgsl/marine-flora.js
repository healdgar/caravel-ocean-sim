// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Underwater Marine Flora Continuum (AGENTS.md rules 1-3: corals, kelps, seaweeds, seagrasses):
//   stand     GPU compute pass scanning a world-locked seabed grid around the eye, reading exact sub-meter
//             bathymetry (LAND_SAMPLING + continuumGroundLift), seabed slope, coastal shelter, and regional
//             water clarity to place Forestmodeler-grown corals on tropical rocky reefs, seagrass on sunlit
//             sandy flats, and depth-clamped buoyant giant kelp / oarweed / bladderwrack on temperate & cold
//             rocky shelves with live Airy wave-orbital surge motion (zero CPU per-frame loops).
//   material  One-Continuum material (`capture: true`, group 3 free for waterCaptureWGSL) sampling 2K Nano
//             Banana 3 2D-array PBR albedo, OpenGL tangent-space normals, roughness, and backlit translucency.
import { FRAME_WGSL, ATMO_CORE_WGSL, CASCADES } from './common.js';
import { TIDE_STATE_STUB } from './celestial.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { LAND_SAMPLING, COASTAL_FIELD_SPAN_M } from './terrain.js';
import { CONTINUUM_CORE_WGSL } from '../continuum-core.js';
import { continuumGroundWGSL, CONTINUUM_GROUNDED } from '../continuum-ground.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_WIND_FORM, CONTINUUM_WIND_DRAPED_POSE } from './continuum-wind.js';
import { CONTINUUM_KIND, CONTINUUM_KIND_SHIFT, CONTINUUM_STRETCHED, CONTINUUM_TYPE } from '../continuum-format.js';

// Pose vec4f per instance: 1 stretch vec4f (CONTINUUM_STRETCHED) + 4 DRAPED hydrodynamic surge pose vec4f = 5 vec4f.
export const MARINE_FLORA_POSE = 1 + CONTINUUM_WIND_DRAPED_POSE;
// Stand uniform bytes: grid(16) + farGrid(16) + counts(16) + region(16) + heights[5](80) + spans[5](80) + sways[5](80) = 304 bytes.
export const MARINE_FLORA_CFG_BYTES = 304;
// Stood indirect buffer: 4 words ([gx, 1, 1, count], read by continuumBatchArgs via word 3).
export const MARINE_FLORA_STOOD_BYTES = 16;
// Material data group (group 0 land+PBR, group 1 clouds, group 2 continuum scene, group 3 FREE for waterCaptureWGSL!).
export const MARINE_FLORA_DATA = Object.freeze({ group: 2, binding: 0 });
// Type material block (6 words in CONTINUUM_TYPE.material):
//   +0 meta (layer | isRigid<<8 | transU8<<16)
//   +1 meanCol (sqrt linear RGB + alpha=255 for far body/splat)
//   +2..+3 uvLow (vec2f), +4..+5 uvScale (vec2f)
export const MARINE_FLORA_MATERIAL = Object.freeze({
  meta: CONTINUUM_TYPE.material,
  meanCol: CONTINUUM_TYPE.material + 1,
  uvLow: CONTINUUM_TYPE.material + 2,
  uvScale: CONTINUUM_TYPE.material + 4,
});
// Land resources bound in group 0 of the marine flora draw & capture shader (<= 16 textures, <= 8 storage buffers).
export const MARINE_FLORA_LAND_BINDINGS = Object.freeze([0, 1, 2, 3, 4, 19, 20, 21, 24]);

// ------------------------------------------------------------------------------------------------- stand compute
export function marineFloraStandWGSL() {
  return FRAME_WGSL + TIDE_STATE_STUB + CONTINUUM_CORE_WGSL + CONTINUUM_RECORD_WGSL + continuumGroundWGSL(0, 7) + LAND_SAMPLING + /* wgsl */ `
struct MarineFloraCfg {
  grid: vec4f,       // x=nearCellM, y=halfCells, z=nearMaxDist, w=nearFadeStart
  farGrid: vec4f,    // x=farCellM, y=halfCells, z=farMaxDist, w=farFadeStart
  counts: vec4u,     // x=capacity, y=gridSide, z=hasCoast, w=hasSeaDisp
  region: vec4f,     // x=coastalCenterX, y=coastalCenterZ, z=coastalHalfSpan, w=clarity (1=tropical clear, 0=temperate/murky)
  heights: array<vec4f, 5>,
  spans: array<vec4f, 5>,
  sways: array<vec4f, 5>,
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> LAND: Land;
@group(0) @binding(2) var elevation: texture_2d<f32>;
@group(0) @binding(3) var<uniform> nearTerrain: NearLand;
@group(0) @binding(4) var<storage, read> nearElevation: array<f32>;
@group(0) @binding(5) var coastalShelter: texture_2d<f32>;
@group(0) @binding(6) var coastalSamp: sampler;
@group(0) @binding(8) var<uniform> marineCfg: MarineFloraCfg;
@group(0) @binding(9) var<storage, read_write> marineRecords: array<ContinuumRecord>;
@group(0) @binding(10) var<storage, read_write> marinePoses: array<vec4f>;
@group(0) @binding(11) var<storage, read_write> marineStood: array<atomic<u32>>;
@group(0) @binding(12) var seaDispTex: texture_2d_array<f32>;
@group(0) @binding(13) var seaSamp: sampler;
@group(0) @binding(14) var rockyShoreTex: texture_2d<f32>;

// Sample exact live multi-cascade FFT ocean wave displacement at world XZ (scaled by coastal wave transmission)
// so buoyant giant kelp & gas-bladdered seaweed physically float and lay flat on moving waves!
fn marineWaveDisp(worldXZ: vec2f, transmit: f32) -> vec3f {
  if ((marineCfg.counts.w & 1u) == 0u) { return vec3f(0.0); }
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

fn marineUnit(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
fn marineShift() -> vec3f { return vec3f(nearTerrain.grid.y, 0.0, nearTerrain.grid.z); }
fn marineLattice(c: vec2i) -> f32 {
  return marineUnit(continuumHash((bitcast<u32>(c.x) * 0x27d4eb2du) ^ continuumHash(bitcast<u32>(c.y) * 0x165667b1u + 0x9e3779b9u)));
}
fn marineNoise(q: vec2f) -> f32 {
  let c = vec2i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(marineLattice(c), marineLattice(c + vec2i(1, 0)), u.x);
  let b = mix(marineLattice(c + vec2i(0, 1)), marineLattice(c + vec2i(1, 1)), u.x);
  return mix(a, b, u.y);
}
fn marineInView(centre: vec3f, radius: f32) -> bool {
  let z = dot(centre, F.camFwd.xyz);
  if (z < -radius) { return false; }
  let tx = length(F.camRight.xyz);
  let ty = length(F.camUp.xyz);
  let x = dot(centre, F.camRight.xyz) / max(tx, 1e-6);
  let y = dot(centre, F.camUp.xyz) / max(ty, 1e-6);
  if (abs(x) > z * tx + radius * sqrt(1.0 + tx * tx)) { return false; }
  return abs(y) <= z * ty + radius * sqrt(1.0 + ty * ty);
}
fn marineTypeHeight(t: u32) -> f32 { return marineCfg.heights[t >> 2u][t & 3u]; }
fn marineTypeSpan(t: u32) -> f32 { return marineCfg.spans[t >> 2u][t & 3u]; }
fn marineTypeSway(t: u32) -> f32 { return marineCfg.sways[t >> 2u][t & 3u]; }

@compute @workgroup_size(1) fn marineFloraReset() {
  atomicStore(&marineStood[0], 0u);
  atomicStore(&marineStood[1], 1u);
  atomicStore(&marineStood[2], 1u);
  atomicStore(&marineStood[3], 0u);
}

@compute @workgroup_size(8, 8, 1) fn marineFloraStand(@builtin(global_invocation_id) id: vec3u) {
  let side = marineCfg.counts.y;
  if (id.x >= side || id.y >= side || id.z >= 2u) { return; }
  let isFarRing = id.z == 1u;
  let cellM = select(marineCfg.grid.x, marineCfg.farGrid.x, isFarRing);
  let halfCells = select(marineCfg.grid.y, marineCfg.farGrid.y, isFarRing);
  let nearMaxDist = marineCfg.grid.z;
  let nearFadeStart = marineCfg.grid.w;
  let farMaxDist = marineCfg.farGrid.z;
  let farFadeStart = marineCfg.farGrid.w;
  let maxDist = select(nearMaxDist, farMaxDist, isFarRing);
  let shift = marineShift();
  let eyeLocal = F.camPos.xyz - shift;
  let firstCell = vec2i(floor(eyeLocal.xz / cellM)) - vec2i(i32(halfCells));
  let cell = firstCell + vec2i(i32(id.x), i32(id.y));

  var h = continuumHash((bitcast<u32>(cell.x) * 0x517cc1b7u) ^ continuumHash(bitcast<u32>(cell.y) * 0x9e3779b9u + 0x27d4eb2du) ^ select(0u, 0x6a09e667u, isFarRing));
  let seed = h;
  h = continuumHash(h + 0x68e31da4u); let jx = 0.08 + 0.84 * marineUnit(h);
  h = continuumHash(h + 0xb5297a4du); let jz = 0.08 + 0.84 * marineUnit(h);
  let at = (vec2f(cell) + vec2f(jx, jz)) * cellM;

  // Domain-warped organic distance boundary eliminates any circular ring artifact at BOTH ring handoff and far horizon,
  // while leaving close-in intertidal rockweed & nearshore reefs (< 24 m) 100% undisturbed!
  let dxEye = at - eyeLocal.xz;
  let horizDist = length(dxEye);
  let warpGate = select(smoothstep(24.0, 38.0, horizDist), 1.0, isFarRing);
  let edgeWarp = (marineNoise(at * 0.014 + vec2f(9.3, -17.1)) - 0.5) * select(12.0, 44.0, isFarRing) * warpGate;
  let effHoriz = horizDist + edgeWarp;
  if (effHoriz > maxDist) { return; }
  if (isFarRing && effHoriz < nearFadeStart - 6.0) { return; }
  // Stay strictly inside the authored terrain domain (never spawn on clamped-edge heights outside LAND.domain!)
  let halfDom = LAND.domain.z * 0.495;
  if (abs(at.x - LAND.domain.x) > halfDom || abs(at.y - LAND.domain.y) > halfDom) { return; }

  // Seabed & intertidal rocky waterline elevation:
  //   - Tropical clear reefs stay strictly submerged (bedY < -0.38 m)
  //   - Temperate & northern Downeast Maine / Bay of Fundy rocky coasts extend up to +1.35 m for draped
  //     intertidal knotted wrack (Ascophyllum nodosum) and bladderwrack clinging to wet waterline granite!
  //   - On murky/cold northern coasts (clarity <= 0.35), underwater visibility is only a few metres, so skip
  //     the 195 m far continuum ring (Ring 0 already covers 0..50 m rockweed & shallow kelp at full fidelity).
  let clarity = clamp(marineCfg.region.w, 0.0, 1.0);
  if (isFarRing && clarity <= 0.35) { return; }
  let tide = tideState();
  let tideY = tide.x;
  let rawHi = max(tide.z, 0.0);
  let rawLo = min(tide.w, 0.0);
  let rockweedHi = clamp(max(rawHi, 0.92), 0.92, 7.2);
  let rockweedLo = clamp(min(rawLo, -1.25), -7.2, -0.5);
  let bedY = landHeight(at);
  let maxBedY = select(rockweedHi + 0.43, rawLo - 0.38, clarity > 0.35);
  if (bedY > maxBedY || bedY < -24.0) { return; }
  let staticDepth = -bedY;
  let depth = max(0.0, tideY - bedY);

  let worldPos = vec3f(at.x, bedY, at.y) + shift;
  let rel = worldPos + vec3f(0.0, clamp(depth * 0.45, 0.0, 2.2), 0.0) - F.camPos.xyz;
  let dist = length(rel);
  let effDist = dist + edgeWarp;
  if (effDist > maxDist) { return; }
  if (isFarRing && effDist < nearFadeStart - 6.0) { return; }
  // Generous frustum radius so tall floating kelp canopies, draped rockweed curtains & reefs never pop at edges
  if (!marineInView(earthCurve(rel, F.camPos.y), select(5.5, 11.0, isFarRing)) && dist > 6.0) { return; }

  // Local & macro seabed/rock slope: subtidal reefs sit on natural shelves (<= 0.46); Downeast Maine / Bay of Fundy
  // intertidal rockweed clings right onto steep wet coastal granite ledges & cliff feet (up to slope 1.25)!
  // The macro 3.5 m gradient also captures the seaward receding-tide drainage direction across flat boulder tops.
  let hE = landHeight(at + vec2f(0.85, 0.0));
  let hW = landHeight(at - vec2f(0.85, 0.0));
  let hN = landHeight(at + vec2f(0.0, 0.85));
  let hS = landHeight(at - vec2f(0.0, 0.85));
  let rise = vec2f(hE - hW, hN - hS) / 1.70;
  let slopeMag = length(rise);
  let isIntertidalBand = (clarity <= 0.35) && (bedY >= rockweedLo - 0.25) && (bedY <= rockweedHi + 0.43);
  let maxSlope = select(0.46, 1.25, isIntertidalBand);
  if (slopeMag > maxSlope) { return; }
  var drainRise = rise;
  if (isIntertidalBand) {
    let mE = landHeight(at + vec2f(3.5, 0.0));
    let mW = landHeight(at - vec2f(3.5, 0.0));
    let mN = landHeight(at + vec2f(0.0, 3.5));
    let mS = landHeight(at - vec2f(0.0, 3.5));
    drainRise = vec2f(mE - mW, mN - mS) / 7.0;
  }

  // Sample coastal wave exposure (shelter.x)
  var rawTransmit = 0.65;
  if (marineCfg.counts.z != 0u) {
    let sh = textureSampleLevel(coastalShelter, coastalSamp, at / ${COASTAL_FIELD_SPAN_M}.0, 0.0);
    let offC = abs(worldPos.xz - marineCfg.region.xy);
    let inC = 1.0 - smoothstep(marineCfg.region.z - 600.0, marineCfg.region.z - 80.0, max(offC.x, offC.y));
    rawTransmit = mix(0.65, sh.x, inC);
  }

  // Sample exact live moving wave surface & slope at worldPos.xz from the FFT ocean displacement field!
  let swellHs = select(0.85, F.cascL[1].z, F.cascL[1].w > 1.0);
  let wave0 = marineWaveDisp(worldPos.xz, rawTransmit);
  let waveX = marineWaveDisp(worldPos.xz + vec2f(1.4, 0.0), rawTransmit);
  let waveZ = marineWaveDisp(worldPos.xz + vec2f(0.0, 1.4), rawTransmit);
  let liveSeaY = tideY + wave0.y;
  let waveSlopeW = clamp(vec2f(waveX.y - wave0.y, waveZ.y - wave0.y) / 1.4, vec2f(-0.42), vec2f(0.42));

  // Domain-warped benthic reef spurs, solid coral bommies, and rocky intertidal rockweed architecture!
  let warp = vec2f(marineNoise(at * 0.042 + vec2f(5.1, -11.4)), marineNoise(at * 0.042 + vec2f(-14.2, 8.7))) - vec2f(0.5);
  let qAt = at + warp * 8.5;
  let reefMacro = marineNoise(qAt * 0.068 + vec2f(13.7, -9.2));
  let reefMid = marineNoise(qAt * 0.165 + vec2f(-5.4, 21.1));
  let reefField = reefMacro * 0.66 + reefMid * 0.34 + smoothstep(0.07, 0.24, slopeMag) * 0.20;
  let bedPatch = reefMacro * 0.55 + reefMid * 0.45;

  h = continuumHash(h + 0x1b56c4e9u); let uKeep = marineUnit(h);
  h = continuumHash(h + 0x2f1c3a7bu); let uSp = marineUnit(h);
  let variant = (seed >> 3u) & 1u;
  let basin = (marineCfg.counts.w >> 2u) & 3u;
  let isIndoPacific = basin == 1u;
  let isPacific = basin == 2u;
  var typeId = 0u;
  var density = 0.0;
  var inSolidReef = false;
  var isRockweed = false;

  if (clarity > 0.35) {
    // Clear tropical / subtropical reefs: basin-aware coral species mix (Indo-Pacific Acropora table reefs vs
    // Atlantic/Caribbean staghorn, brain coral & gorgonian sea fans), plus Turtle Seagrass lagoon meadows!
    let troughClear = (rawLo - bedY) - (0.55 + swellHs * 0.44);
    if (reefField > 0.50 && troughClear > 0.35 && staticDepth <= 21.0) {
      inSolidReef = true;
      let core = smoothstep(0.50, 0.62, reefField);
      // 90..100% solid overlapping packing inside each reef spur/bommie, separated by clean sandy reef channels!
      density = mix(0.88, 1.0, core);
      if (core < 0.42) {
        if (isIndoPacific) {
          if (uSp < 0.46) { typeId = 4u | variant; }
          else if (uSp < 0.84) { typeId = 2u | variant; }  // Indo-Pacific Acropora table shelf
          else { typeId = 0u | variant; }
        } else {
          // Atlantic / Caribbean reef perimeter: massive boulder brain coral + staghorn spurs + sea fans
          if (uSp < 0.58) { typeId = 4u | variant; }
          else if (uSp < 0.88) { typeId = 0u | variant; }
          else { typeId = 6u | variant; }
        }
      } else if (staticDepth < 12.5) {
        if (isIndoPacific) {
          if (uSp < 0.40) { typeId = 2u | variant; }       // Indo-Pacific table coral canopy
          else if (uSp < 0.68) { typeId = 0u | variant; }
          else if (uSp < 0.90) { typeId = 4u | variant; }
          else { typeId = 6u | variant; }
        } else {
          // Atlantic / Caribbean reef crown: staghorn thickets, grooved brain coral & purple gorgonian sea fans
          if (uSp < 0.44) { typeId = 0u | variant; }
          else if (uSp < 0.78) { typeId = 4u | variant; }
          else { typeId = 6u | variant; }
        }
      } else {
        if (isIndoPacific) {
          if (uSp < 0.44) { typeId = 2u | variant; }
          else if (uSp < 0.72) { typeId = 6u | variant; }
          else { typeId = 4u | variant; }
        } else {
          if (uSp < 0.42) { typeId = 6u | variant; }
          else if (uSp < 0.80) { typeId = 4u | variant; }
          else { typeId = 0u | variant; }
        }
      }
    } else if ((rawLo - bedY) >= 0.55 && staticDepth <= 11.0) {
      // Sunlit sandy back-reef lagoon & reef channels: lush Turtle Seagrass meadows with crisp sand clearings
      let grassField = marineNoise(at * 0.085 + vec2f(-19.3, 7.6)) * 0.65 + reefMid * 0.35;
      density = smoothstep(0.32, 0.58, grassField) * 0.88;
      typeId = 14u | variant;                            // turtle seagrass
    }
  } else {
    // Temperate & Downeast Maine / Bay of Fundy / Northern Atlantic rocky coasts:
    //   1) Intertidal rocky granite waterline (-1.35 m .. +1.25 m), guided by BOTH DEM slope AND
    //      satellite/geomorphic rockyShoreTex (so glaciated Downeast granite headlands & boulder ledges
    //      grow dense draped Ascophyllum nodosum & Fucus vesiculosus rockweed even on smooth 16-30m DEM,
    //      while real sandy pocket beaches stay clean!):
    //   2) Subtidal rocky reefs (-1.4 m .. -22 m): Bull Oarweed & towering Giant Kelp floating canopy beds!
    var rockyMask = 0.0;
    if ((marineCfg.counts.w & 2u) != 0u) {
      let landUV = (at - LAND.domain.xy) / max(LAND.domain.z, 1.0) + 0.5;
      if (all(landUV >= vec2f(0.0)) && all(landUV <= vec2f(1.0))) {
        rockyMask = textureSampleLevel(rockyShoreTex, coastalSamp, landUV, 0.0).r;
      }
    }
    let tideNoise = (marineNoise(at * 0.18 + vec2f(4.3, -12.7)) - 0.5) * 0.30;
    let tideTop = rockweedHi + clamp(swellHs * 0.16, 0.0, 0.28) + tideNoise;
    let rockHold = max(smoothstep(0.24, 0.38, slopeMag), smoothstep(0.24, 0.58, rockyMask));
    if (isIntertidalBand && rockHold > 0.05 && bedY <= tideTop) {
      isRockweed = true;
      let topFade = 1.0 - smoothstep(tideTop - 0.30, tideTop, bedY);
      let clumpPatch = smoothstep(0.06, 0.34, bedPatch + 0.24);
      // Thick continuous olive-bronze intertidal rockweed blanket clinging across rocky granite ledges & boulders!
      density = rockHold * topFade * mix(0.86, 1.0, clumpPatch);
      if (uSp < 0.74) { typeId = 16u | variant; }        // knotted wrack (Ascophyllum nodosum — beaded egg wrack!)
      else { typeId = 12u | variant; }                   // bladderwrack (Fucus vesiculosus — paired gas vesicles!)
    } else if (bedY < rawLo - 0.42) {
      let subtidalDepth = rawLo - bedY;
      let kelpPatch = marineNoise((at + warp * 6.5) * 0.075 + vec2f(-8.2, 14.5)) * 0.65 + reefMid * 0.35;
      let isRocky = (slopeMag > 0.10) || (rockyMask > 0.30) || (kelpPatch > 0.58 && subtidalDepth > 2.4);
      if (isRocky && kelpPatch > 0.44) {
        density = smoothstep(0.44, 0.66, kelpPatch) * 0.72;
        if (subtidalDepth < 2.6) {
          if (uSp < 0.50) { typeId = 12u | variant; }    // bladderwrack
          else if (uSp < 0.75) { typeId = 16u | variant; } // knotted wrack
          else { typeId = 10u | variant; }               // bull oarweed
        } else if (subtidalDepth < 4.8) {
          if (isPacific && uSp < 0.52) { typeId = 8u | variant; } // Pacific Macrocystis giant kelp
          else if (uSp < 0.78) { typeId = 10u | variant; }        // Atlantic / European bull oarweed Laminaria
          else { typeId = 12u | variant; }                        // bladderwrack
        } else {
          if (isPacific) {
            if (uSp < 0.72) { typeId = 8u | variant; }            // Pacific giant kelp floating canopy forest
            else { typeId = 10u | variant; }
          } else {
            // North Atlantic / Iberian / Mediterranean rocky subtidal: Laminaria oarweed + occasional drift kelp
            if (uSp < 0.82) { typeId = 10u | variant; }
            else { typeId = 8u | variant; }
          }
        }
      } else if (subtidalDepth >= 0.75 && subtidalDepth <= 7.5) {
        density = smoothstep(0.46, 0.72, bedPatch) * 0.60;
        typeId = 14u | variant;                          // temperate eelgrass / seagrass bed
      }
    }
  }

  if (density <= 0.04 || uKeep > density) { return; }
  // Far One-Continuum ring (50..195 m on clear tropical reefs) keeps ONLY dense interlocking coral reef cores
  // (preventing isolated dots on sand or budget inflation from distant thin fronds/seagrass).
  if (isFarRing) {
    if (!inSolidReef || reefField <= 0.56) { return; }
    // Use solid interlocking brain & table coral heads in the far ring so distant reefs coalesce into continuous spurs.
    typeId = select(4u | variant, 2u | variant, uSp < 0.52);
  }

  let isRigid = typeId < 6u;
  let isSeaFan = (typeId == 6u || typeId == 7u);
  let baseH = max(marineTypeHeight(typeId), 0.12);
  let baseSpan = max(marineTypeSpan(typeId), 0.25);

  // Receding-tide drainage vector (world XZ) for intertidal rockweed: receding water combs anchored fronds
  // coherently downslope toward the sea across neighboring ledges rather than scattering them randomly 360 deg!
  let windP = normalize(F.windP[0].xy + vec2f(1e-5, 0.0));
  let swellDir = select(windP, vec2f(cos(F.windP[0].w), sin(F.windP[0].w)), abs(F.windP[0].w) > 0.1);
  let rawDrain = -rise - drainRise * 0.85;
  let drainLen = length(rawDrain);
  let baseDrainDir = select(-swellDir, rawDrain / max(drainLen, 1e-4), drainLen > 0.015);
  let drainMeander = (marineNoise(at * 0.14 + vec2f(3.7, -8.1)) - 0.5) * 0.32;
  let cm = cos(drainMeander); let sm = sin(drainMeander);
  let recedeW = normalize(vec2f(baseDrainDir.x * cm - baseDrainDir.y * sm, baseDrainDir.x * sm + baseDrainDir.y * cm));

  h = continuumHash(h + 0x5e0f6a21u);
  let uYaw = marineUnit(h);
  // Quaternion (0, sin(yaw/2), 0, cos(yaw/2)) maps local +X to world (cos(yaw), -sin(yaw)),
  // so yaw = atan2(-recedeW.y, recedeW.x) aligns rockweed holdfasts & sprig sweep cleanly downslope!
  let yaw = select(uYaw * 6.2831853, atan2(-recedeW.y, recedeW.x) + (uYaw - 0.5) * 0.36, isRockweed);
  h = continuumHash(h + 0xa7c34d09u);
  // Generous overlapping footprints inside solid coral reef spurs & intertidal rockweed mats!
  var scaleXZ = select(
    select(
      (0.78 + 0.46 * marineUnit(h)) * (0.90 + 0.20 * bedPatch),
      (1.08 + 0.58 * marineUnit(h)) * (0.90 + 0.22 * bedPatch),
      isRockweed,
    ),
    (1.16 + 0.66 * marineUnit(h)) * mix(0.88, 1.18, smoothstep(0.50, 0.68, reefField)),
    inSolidReef,
  );
  if (isSeaFan) { scaleXZ *= 0.66; }
  if (isFarRing) {
    // Far One-Continuum ring coalesces overlapping coral heads into broad continuous reef spurs
    scaleXZ *= 1.85;
  }
  var scaleY = scaleXZ * (0.90 + 0.26 * marineUnit(continuumHash(h + 0x3c6ef372u)));
  if (isFarRing) { scaleY *= 0.68; }

  // Rigid calcified corals CANNOT bend — strictly keep them submerged beneath the deepest wave trough!
  // Intertidal rockweed clings wet & draped straight downhill on exposed granite ledges and lifts when flooded!
  // Subtidal buoyant kelp/seaweed/seagrass lay flat just beneath the live moving wave skin (liveSeaY - margin).
  let surfMargin = 0.16 + swellHs * 0.14;
  if (isRigid) {
    let minWaveSurf = min(liveSeaY, rawLo - swellHs * 0.45);
    let maxRigidH = (minWaveSurf - 0.36) - bedY;
    if (maxRigidH < baseH * 0.32) { return; }
    if (baseH * scaleY > maxRigidH) {
      scaleY = maxRigidH / baseH;
      scaleXZ = min(scaleXZ, scaleY * 1.35);
    }
  } else if (!isRockweed) {
    let waterCol = (liveSeaY - surfMargin) - bedY;
    if (waterCol < 0.24) { return; }
    let maxFloatingLen = max(0.95, waterCol * 1.95 + 0.65);
    if (baseH * scaleY > maxFloatingLen) {
      scaleY = max(0.30, maxFloatingLen / baseH);
    }
  }

  // Smooth MSAA sample-mask crossfade between Ring 0 (near dense) and Ring 1 (mid/far One-Continuum) with warped boundary.
  // Compute & reject zero-coverage fade strictly BEFORE atomicAdd so marineRecords never has unpopulated holes!
  let fade = select(
    1.0 - smoothstep(nearFadeStart, nearMaxDist, effDist),
    smoothstep(nearFadeStart - 6.0, nearMaxDist, effDist) * (1.0 - smoothstep(farFadeStart, farMaxDist, effDist)),
    isFarRing,
  );
  if (fade <= 0.01) { return; }

  // Keep Ring 0 (near dense corals & intertidal rockweed) guaranteed priority over Ring 1 far continuum slots!
  if (isFarRing && atomicLoad(&marineStood[3]) >= (marineCfg.counts.x * 2u) / 3u) { return; }
  let slot = atomicAdd(&marineStood[3], 1u);
  if (slot >= marineCfg.counts.x) { return; }

  let cy = cos(yaw); let sy = sin(yaw);
  let poseAt = slot * ${MARINE_FLORA_POSE}u;
  // CONTINUUM_STRETCHED: pose[0] = (scaleX, scaleY, scaleZ, 0) applied before record.place.w (= 1.0).
  marinePoses[poseAt] = vec4f(scaleXZ, scaleY, scaleXZ, 0.0);

  // Embed holdfast / reef skeleton firmly into sloped seabed; seat intertidal rockweed holdfasts flush on wet granite!
  let placeY = select(
    bedY - (select(0.03, 0.07, isRigid) + slopeMag * baseSpan * scaleXZ * 0.26),
    bedY + 0.015,
    isRockweed,
  );

  // Live Airy + FFT wave-orbital underwater surge & horizontal surface-streaming direction!
  // Exact inverse of rec.turn = (0, sin(yaw/2), 0, cos(yaw/2)) maps world XZ -> local XZ via:
  //   localX = worldX * cos(yaw) - worldZ * sin(yaw),  localZ = worldX * sin(yaw) + worldZ * cos(yaw).
  let swellLen = clamp(select(85.0, F.cascL[1].w, F.cascL[1].w > 1.0), 30.0, 260.0);
  let k0 = 6.2831853 / swellLen;
  let omega = clamp(sqrt(9.81 * k0) * 1.15, 0.85, 1.85);
  let orbDecay = exp(-k0 * max(depth, 0.0) * 0.65);
  let orbAmp = marineTypeSway(typeId) * clamp(swellHs * 0.52 + 0.20, 0.18, 1.35) * orbDecay * (0.34 + 0.66 * rawTransmit);
  let plantPhase = max(0.01, f32(seed & 1023u) * 0.0061359);
  let wavePhase = dot(at, swellDir) * k0 - F.camPos.w * omega + plantPhase * 0.45;
  let perpDir = vec2f(-swellDir.y, swellDir.x);
  let fftHoriz = vec2f(wave0.x, wave0.z) * (0.55 * marineTypeSway(typeId));
  let surgeWorld = swellDir * (sin(wavePhase) * orbAmp) + perpDir * (cos(wavePhase * 0.68 + plantPhase) * orbAmp * 0.28) + fftHoriz;
  let surgeLocal = vec2f(surgeWorld.x * cy - surgeWorld.y * sy, surgeWorld.x * sy + surgeWorld.y * cy) / max(scaleXZ, 0.25);

  // Surface streaming vector (for subtidal floating kelp) OR receding-water downslope vector (for stranded rockweed!)
  let floatStreamW = normalize(swellDir * 0.78 + perpDir * (sin(plantPhase * 3.1) * 0.45) + fftHoriz * 0.55 + vec2f(1e-4, 0.0));
  let streamW = select(floatStreamW, recedeW, isRockweed);
  let streamLocal = normalize(vec2f(streamW.x * cy - streamW.y * sy, streamW.x * sy + streamW.y * cy));

  // Local live wave ceiling & slope for CONTINUUM_WIND_FORM.BUOYANT
  let ceilMargin = select(surfMargin, 0.06, isRockweed);
  let waterCeilingLocal = ((liveSeaY - ceilMargin) - placeY) / max(scaleY, 0.12);
  let slopeRatio = scaleXZ / max(scaleY, 0.12);
  let waveSlopeLocal = vec2f(waveSlopeW.x * cy - waveSlopeW.y * sy, waveSlopeW.x * sy + waveSlopeW.y * cy) * slopeRatio;
  let excessLocal = max(0.0, baseH - waterCeilingLocal);
  let yToXZ = scaleY / max(scaleXZ, 0.20);
  let canopySlack = select(excessLocal * yToXZ + 0.35, baseH * yToXZ + 0.55, isRockweed);

  let halfFoot = 0.5 * baseSpan * scaleXZ;
  let slopeLocal = vec2f(rise.x * cy - rise.y * sy, rise.x * sy + rise.y * cy) * (halfFoot / max(scaleY, 0.20));
  let dh = vec4f(-slopeLocal.x - slopeLocal.y, slopeLocal.x - slopeLocal.y, -slopeLocal.x + slopeLocal.y, slopeLocal.x + slopeLocal.y);

  marinePoses[poseAt + 1u] = vec4f(waterCeilingLocal, waveSlopeLocal.x, waveSlopeLocal.y, f32(${CONTINUUM_WIND_FORM.BUOYANT}u));
  marinePoses[poseAt + 2u] = dh;
  // Negative push.w activates intertidal granite gravity-drape when exposed above the wave!
  marinePoses[poseAt + 3u] = vec4f(surgeLocal.x, 0.0, surgeLocal.y, select(plantPhase, -plantPhase, isRockweed));
  marinePoses[poseAt + 4u] = vec4f(streamLocal.x, streamLocal.y, yToXZ, canopySlack);

  let fadeU = u32(clamp(fade, 0.0, 1.0) * 255.0);
  let depthU = u32(clamp(max(depth, 0.0) / 24.0, 0.0, 1.0) * 255.0);
  let tintU = u32(clamp(0.75 + 0.50 * marineUnit(continuumHash(h + 0x7f4a7c15u)), 0.0, 1.0) * 255.0);
  let spareX = fadeU | (depthU << 8u) | (tintU << 16u);

  var rec: ContinuumRecord;
  rec.place = vec4f(at.x, placeY, at.y, 1.0);
  rec.turn = vec4f(0.0, sin(yaw * 0.5), 0.0, cos(yaw * 0.5));
  let poseKind = select(${CONTINUUM_KIND.WIND}u, ${CONTINUUM_KIND.RIGID}u, isRigid);
  rec.tag = vec4u((typeId & 0xffffu) | (poseKind << ${CONTINUUM_KIND_SHIFT}u) | ${CONTINUUM_STRETCHED}u | ${CONTINUUM_GROUNDED}u, poseAt, seed, 0u);
  rec.spare = vec4u(spareX, 0u, 0u, 0u);
  marineRecords[slot] = rec;
}
`;
}

// ------------------------------------------------------------------------------------------------- view + capture material
function marineFloraPreludeWGSL() {
  return FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(10) var marineAlbedoTex: texture_2d_array<f32>;
@group(0) @binding(11) var marineDetailTex: texture_2d_array<f32>;
@group(0) @binding(12) var marineRepeatSamp: sampler;
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
` + LAND_CLOTH_SHADOW;
}

function marineFloraMaterialWGSL() {
  const M = MARINE_FLORA_MATERIAL;
  return /* wgsl */ `
fn marineFloraShadowVis(world: vec3f, normal: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + normal * 0.05 + landSH.sun.xyz * 0.04, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let refZ = min(p.z - 0.08 / max(landSH.sun.w, 1.0), 0.99999);
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv, refZ);
  return mix(vec3f(1.0), s * landClothShadow(uv, refZ), fade);
}

fn marineFloraMappedNormal(geometric: vec3f, detail: vec3f, dx: vec3f, dy: vec3f, ux: vec2f, uy: vec2f) -> vec3f {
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
      let s = normalize(vec3f(detail.xy, max(detail.z, 0.30)));
      n = normalize(t * s.x - b * s.y + geometric * s.z);
    }
  }
  return n;
}

fn marineFloraVarying(s: ContinuumSurface, v: ptr<function, ContinuumVarying>) {
  let metaWord = continuumType(s.model, ${M.meta}u);
  let layer = metaWord & 15u;
  let isRigid = ((metaWord >> 8u) & 1u) != 0u;
  let typeTrans = f32((metaWord >> 16u) & 255u) / 255.0;

  let spareX = s.record.spare.x;
  let fade = f32(spareX & 255u) / 255.0;
  let instTint = 0.78 + 0.44 * (f32((spareX >> 16u) & 255u) / 255.0);

  let meanColP = unpack4x8unorm(continuumType(s.model, ${M.meanCol}u));
  let meanLin = meanColP.rgb * meanColP.rgb;
  let isCluster = s.what == CONTINUUM_CLUSTER_ENTRY;
  let packedCol = unpack4x8unorm(select(continuumType(s.model, ${M.meanCol}u), s.word, isCluster));
  let ownCol = packedCol.rgb * packedCol.rgb;
  // Normalize Forestmodeler per-vertex tip/valley pigment against species mean so Nano Banana 3 albedo never double-darkens!
  let relTint = clamp(ownCol / max(meanLin, vec3f(0.04)), vec3f(0.45), vec3f(2.25));
  let along = select(0.55, f32(s.high & 255u) / 255.0, isCluster);
  let organ = select(3u, (s.high >> 8u) & 7u, isCluster);

  var uv = vec2f(0.5);
  if (isCluster) {
    let uvLow = vec2f(continuumTypeF(s.model, ${M.uvLow}u), continuumTypeF(s.model, ${M.uvLow + 1}u));
    let uvScale = vec2f(continuumTypeF(s.model, ${M.uvScale}u), continuumTypeF(s.model, ${M.uvScale + 1}u));
    uv = uvLow + continuumUV(s.vertex) * uvScale;
  }

  (*v).uv = uv;
  (*v).colour = select(meanLin, relTint, isCluster);
  (*v).marineA = vec4f(f32(layer), along, typeTrans, select(0.0, 1.0, isRigid));
  (*v).marineB = vec4f(fade, instTint, f32(organ), select(0.0, 1.0, isCluster));
}

fn marineFloraCoverage(v: ContinuumVarying, front: bool) -> u32 {
  let share = clamp(v.marineB.x, 0.0, 1.0);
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

fn marineFloraShade(v: ContinuumVarying, front: bool) -> vec4f {
  let world = v.world + continuumShift();
  let toEye = F.camPos.xyz - world;
  let dist = length(toEye);
  let view = toEye / max(dist, 1e-4);

  let layer = i32(round(v.marineA.x));
  let along = clamp(v.marineA.y, 0.0, 1.0);
  let typeTrans = clamp(v.marineA.z, 0.0, 1.0);
  let isRigid = v.marineA.w > 0.5;
  let instTint = v.marineB.y;
  let organ = u32(round(v.marineB.z));
  let isVesicle = (organ == 2u);
  let isHoldfast = (organ == 0u);
  let isCluster = v.marineB.w > 0.5;
  let isWrack = (layer == 6 || layer == 8);

  // Calibrate metric UV scale per organ so tiny 2-3 cm gas bladders (organ==2) and narrow rockweed straps
  // show true 1:1 smooth cellular epidermis rather than compressed high-frequency tiling.
  var uvScaleOrgan = vec2f(1.0);
  if (isVesicle) {
    uvScaleOrgan = vec2f(0.38, 0.38);
  } else if (isWrack) {
    uvScaleOrgan = vec2f(0.42, 0.78);
  }
  let uvSample = v.uv * uvScaleOrgan;

  // Always compute screen-space derivatives in uniform control flow (TBDR rule)
  let ux = dpdx(uvSample);
  let uy = dpdy(uvSample);
  let dx = dpdx(v.world);
  let dy = dpdy(v.world);
  let texAlb = textureSampleGrad(marineAlbedoTex, marineRepeatSamp, uvSample, layer, ux, uy);
  let texDet = textureSampleGrad(marineDetailTex, marineRepeatSamp, uvSample, layer, ux, uy);

  var geomN = normalize(v.normal + vec3f(0.0, 1e-5, 0.0));
  if (!front && !isRigid) { geomN = -geomN; }
  let detRaw = texDet.xyz * (255.0 / 127.0) - vec3f(128.0 / 127.0);
  // Pressurized gas bladders have smooth taut walls (gentler micro-normal relief than leathery straps).
  let detXYScale = select(1.0, 0.32, isVesicle);
  let detSigned = vec3f(detRaw.xy * detXYScale, detRaw.z);
  let n = select(geomN, marineFloraMappedNormal(geomN, detSigned, dx, dy, ux, uy), isCluster && dist < 44.0);
  var roughness = clamp(select(0.62, texDet.a, isCluster), 0.16, 0.96);
  if (isVesicle) { roughness = clamp(roughness * 0.58, 0.14, 0.34); }
  else if (isHoldfast) { roughness = max(roughness, 0.66); }

  // Combine Nano Banana 3 macro PBR albedo with normalized Forestmodeler tip/valley pigment variation.
  // Real living reef corals & submerged marine macroalgae have much lower macroscopic reflectance (~0.05..0.14 linear)
  // than bright carbonate reef sand (~0.50..0.65) due to dense branching/polyp self-shadowing and zooxanthellae absorption,
  // so reefs and underwater beds read richly darker and shadowed against turquoise sand from above water!
  let texLin = texAlb.rgb * texAlb.rgb;
  let seaY = seaLevel();
  let subDepth = max(0.0, seaY - world.y);
  let subMask = smoothstep(0.0, 0.22, subDepth);
  let exposedWet = smoothstep(-0.08, 0.14, world.y - seaY) * select(1.0, 0.0, isRigid);
  let camSub = smoothstep(0.04, -0.18, F.camPos.y - seaY);
  let subToneAbove = select(vec3f(0.56, 0.60, 0.44), vec3f(0.46, 0.43, 0.38), isRigid);
  // Above water, reefs read richly darker against pale turquoise sand; once the camera dives underwater,
  // underwaterMedium already applies spectral attenuation & volume scatter, so avoid double-darkening flora.
  let subTone = mix(subToneAbove, select(vec3f(0.84, 0.86, 0.72), vec3f(0.78, 0.76, 0.72), isRigid), camSub);
  let wetTone = mix(subTone, vec3f(0.36, 0.40, 0.22), exposedWet);
  // Distinct botanical organ pigmentation: taut gas bladders read softly warmer translucent olive-gold than
  // darker olive-bronze fronds, knotted wrack stays rich Downeast olive-green, and holdfasts stay dark umber.
  let speciesTone = select(vec3f(1.0), vec3f(0.68, 0.80, 0.50), layer == 8);
  let organTint = select(select(vec3f(1.0), vec3f(1.06, 1.12, 0.72), isVesicle), vec3f(0.68, 0.66, 0.58), isHoldfast);
  let baseAlb = select(v.colour, mix(texLin, texLin * v.colour, 0.52), isCluster) * instTint * wetTone * speciesTone * organTint;
  // Deep canopy/branch & coral-crevice self-shadowing AO (roots, underside plates & inner branches hold rich dark shadow)
  let ao = mix(0.20, 0.94, smoothstep(0.0, 0.78, along));
  let albedo = clamp(baseAlb * (0.76 + 0.24 * ao), vec3f(0.006), vec3f(0.85));
  let vesTransBoost = select(1.0, 1.55, isVesicle);
  let translucency = clamp(typeTrans * select(0.5, texAlb.a, isCluster) * vesTransBoost * (1.0 - exposedWet * 0.70), 0.0, 1.0);

  // Refracted sunlight direction underwater (Snell's law into n=1.333 water column)
  let sunAir = F.sunDir.xyz;
  let L = normalize(vec3f(sunAir.x * 0.75, max(sunAir.y, 0.18), sunAir.z * 0.75));
  var castShadow = vec3f(1.0);
  if (dist < 140.0) { castShadow = marineFloraShadowVis(v.world, n); }
  let cloudVis = solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, sunAir))).x;
  let direct = sunIlluminance() * step(0.0, sunAir.y) * cloudVis * solarShadowVisibility(castShadow);
  let moonSeen = lunarShadowVisibility(castShadow);

  // Physically based underwater lighting:
  //   - Two-way Beer-Lambert extinction (downwelling + upwelling) is applied ONCE in ocean.pipe (above water)
  //     and ONCE in underwaterMedium (underwater camera), avoiding double-attenuation!
  //   - Underwater ambient sky arrives ONLY inside Snell's 48.6-deg critical cone (~34% solid angle, concentrated
  //     overhead in n.y), so vertical coral flanks, branch undersides, and seagrass beds fall naturally into deep shadow!
  let nDotL = dot(n, L);
  let diffuse = max(nDotL, 0.0) * 0.92 + max(nDotL * 0.5 + 0.5, 0.0) * 0.08;
  let skyLight = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x * 0.35, max(n.y, 0.32), n.z * 0.35)), 5.0).rgb;
  let airSkyFactor = mix(0.45, 0.96, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  let uwZenith = pow(clamp(n.y, 0.0, 1.0), 1.45);
  let uwSkyFactor = mix(mix(0.07, 0.38, uwZenith), mix(0.22, 0.56, uwZenith), camSub);
  let skyFactor = mix(airSkyFactor, uwSkyFactor, subMask);
  let cavityBounce = vec3f(0.035, 0.055, 0.052) * (1.0 - max(n.y, 0.0)) * subMask;
  let ambient = (skyLight * skyFactor + cavityBounce) * ao;

  // Backlit translucent glow through thin kelp/seaweed/seagrass lamina
  let forward = pow(max(dot(-view, L), 0.0), 2.8);
  let through = (max(-nDotL, 0.0) * 0.45 + forward * 0.72) * translucency * ao;
  let throughTint = vec3f(1.18, 1.24, 0.52);

  // Subtle physical wet mucilage dielectric specular (strongest on exposed wet intertidal rockweed; muted underwater)
  let wetRough = mix(roughness, min(roughness, 0.28), exposedWet * 0.60);
  let halfway = normalize(view + L);
  let specPow = mix(96.0, 14.0, wetRough);
  let specGain = (1.0 - wetRough) * (1.0 - wetRough) * mix(0.12, 0.34, exposedWet);
  let spec = direct * pow(max(dot(n, halfway), 0.0), specPow) * specGain * ao / PI;
  let ndv = max(dot(n, view), 0.0);
  let wetFresnel = exposedWet * (0.018 + 0.085 * pow(1.0 - ndv, 5.0));
  let reflDir = reflect(-view, n);
  let wetSkyGlint = min(textureSampleLevel(envCube, sampC, vec3f(reflDir.x, max(reflDir.y, 0.05), reflDir.z), 3.5).rgb, vec3f(1.8)) * wetFresnel * ao;

  var col = albedo * (direct * diffuse * ao / PI + ambient)
          + albedo * throughTint * direct * through * 0.34 / PI
          + spec + wetSkyGlint;
  col += lunarSurface(n, view, albedo, roughness, vec3f(0.03), moonSeen);
  let aired = continuumAir(col, world);
  return vec4f(select(col, aired, F.camPos.y >= seaY), 1.0);
}
`;
}

export const MARINE_FLORA_SPEC = Object.freeze({
  name: 'marineFlora',
  prelude: marineFloraPreludeWGSL,
  core: false,
  data: MARINE_FLORA_DATA,
  varyings: [
    ['uv', 'vec2f'],
    ['colour', 'vec3f'],
    ['marineA', 'vec4f'],
    ['marineB', 'vec4f'],
  ],
  wgsl: marineFloraMaterialWGSL,
  salt: 17,
  cullMode: 'none',
  air: true,
  capture: true,
  coverage: true,
});
