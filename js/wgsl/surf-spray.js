// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Tier 3 GPU volumetric ray-marched 3D chunky translucent breaking-wave crests, rocky cliff / seawall crashes,
// and crisp glittering ballistic droplet arcs driven directly by 2D SWE emitters (zero CPU per-frame loop,
// zero paper ribbons, zero polygonal ice facets, zero round smoke puffs).
import { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';
import { TIDE_STATE_STUB } from './celestial.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { SHALLOW_WATER_LIMITS } from './shallow-water.js';
import { LIQUID_CHUNK_VERTS, LIQUID_CHUNK_WGSL } from './liquid-chunks.js';

export const SURF_SPRAY_COUNT = SHALLOW_WATER_LIMITS.sprayParticles;
export const SURF_SPRAY_STRIDE = 64; // 4 x vec4f per particle
export const SURF_CURL_COUNT = SHALLOW_WATER_LIMITS.curlSheets;
export const SURF_CURL_STRIDE = 64; // 4 x vec4f per 3D volumetric breaking-crest / rock-crash cluster
export const SURF_CURL_CHUNKS = 8;
export const SURF_CURL_VERTS = SURF_CURL_CHUNKS * LIQUID_CHUNK_VERTS;

const SURF_SPAWN_STRUCT = /* wgsl */ `
struct SprayControl {
  step: vec4f, // dt, reset, frameCounter, active
};
struct SweSpraySpawn {
  posEnergy: vec4f, // wx, wy, wz, energy
  velKind: vec4f,   // u, v, upSpeed, kind (1=beach plunging crest, 2=rock/cliff/seawall crash)
  dirScale: vec4f,  // shoreDirX, shoreDirZ, ampM, widthM
};
struct SurfCurl {
  originAge: vec4f, // wx, wy, wz, age
  velLife: vec4f,   // vx, vy, vz, life (<= 0 means vacant)
  dirAmp: vec4f,    // shoreDirX, shoreDirZ, ampM, widthM
  params: vec4f,    // energy, seed, kind, peelBias
};
struct SprayParticle {
  posAge: vec4f,    // x, y, z, age
  velLife: vec4f,   // vx, vy, vz, life (<= 0 means vacant)
  info: vec4f,      // size, energy, seed, kind
  extra: vec4f,     // isDrop (1=ballistic droplet), dirX, dirZ, spread
};
`;

// ---- 1. Physical 3D Breaking-Crest & Rock-Crash Volumetric Liquid-Chunk Pool (Compute Update) ----
export const SURF_CURL_UPDATE_WGSL = FRAME_WGSL + NOISE_WGSL + SURF_SPAWN_STRUCT + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> C: SprayControl;
@group(0) @binding(2) var<storage, read> spawnCount: array<u32, 1>;
@group(0) @binding(3) var<storage, read> spawns: array<SweSpraySpawn>;
@group(0) @binding(4) var<storage, read_write> curls: array<SurfCurl>;

fn curlRand(seed: u32) -> f32 {
  return f32(pcgHash(seed)) / 4294967296.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  if (idx >= ${SURF_CURL_COUNT}u) { return; }

  let dt = clamp(C.step.x, 0.0, 0.05);
  let doReset = C.step.y > 0.5 || C.step.w < 0.5;
  var c = curls[idx];

  if (doReset) {
    curls[idx] = SurfCurl(vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
    return;
  }

  let frame = u32(max(0.0, C.step.z) + 0.5);
  if (c.velLife.w > 0.0) {
    let age = c.originAge.w + dt;
    let dist = length(c.originAge.xyz - F.camPos.xyz);
    if (age >= c.velLife.w || dist > 320.0) {
      c.velLife.w = 0.0;
    } else {
      c.originAge.w = age;
    }
  }

  if (c.velLife.w <= 0.0) {
    let nSpawns = min(spawnCount[0], ${SHALLOW_WATER_LIMITS.spraySpawns}u);
    if (nSpawns > 0u) {
      let baseSeed = (idx * 2654435761u) ^ (frame * 1597334677u);
      // Generous staggered spawn rate so breaking wave lines & rock crashes knit into lush chunky crests!
      if (curlRand(baseSeed) < 0.22) {
        let sIdx = pcgHash(baseSeed + 11u) % nSpawns;
        let sp = spawns[sIdx];
        let kind = sp.velKind.w;
        if (kind > 0.5 && sp.posEnergy.w > 0.30) {
          let r1 = curlRand(baseSeed + 19u);
          let r2 = curlRand(baseSeed + 31u);
          let r3 = curlRand(baseSeed + 47u);
          let isRock = kind > 1.5;
          let dir2 = normalize(sp.dirScale.xy + vec2f(1e-5, 0.0));
          let tang = vec2f(-dir2.y, dir2.x);
          let jitterAlong = (r1 - 0.5) * sp.dirScale.w * 0.50;
          let origin = vec3f(
            sp.posEnergy.x + tang.x * jitterAlong,
            sp.posEnergy.y - select(0.12, 0.24, isRock),
            sp.posEnergy.z + tang.y * jitterAlong
          );
          let life = select(mix(0.85, 1.42, r2), mix(0.48, 0.88, r2), isRock);
          let ampM = sp.dirScale.z * mix(0.82, 1.18, r3);
          let widthM = sp.dirScale.w * mix(0.78, 1.18, r1);
          let peelBias = (r2 - 0.5) * 0.45;
          c = SurfCurl(
            vec4f(origin, 0.001),
            vec4f(sp.velKind.x, sp.velKind.z, sp.velKind.y, life),
            vec4f(dir2.x, dir2.y, ampM, widthM),
            vec4f(sp.posEnergy.w, r3 * 97.0, kind, peelBias)
          );
        }
      }
    }
  }

  curls[idx] = c;
}
`;

// ---- 2. Volumetric 3D Ray-Marched Chunky Translucent Breaking Crests & Rock Crashes (Render) ----
export const SURF_CURL_RENDER_WGSL = FRAME_WGSL + ATMO_CORE_WGSL + SURF_SPAWN_STRUCT + LIQUID_CHUNK_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(5) var<storage, read> curls: array<SurfCurl>;
` + SKY_RENDER_FUNCS + /* wgsl */ `

struct CurlVSOut {
  @builtin(position) pos: vec4f,
  @location(0) localPos: vec3f,
  @location(1) @interpolate(flat) camLocal: vec3f,
  @location(2) @interpolate(flat) center: vec3f,
  @location(3) @interpolate(flat) axes: vec3f,
  @location(4) @interpolate(flat) dirFoam: vec4f, // shore.x, shore.z, foamBias, boil
  @location(5) @interpolate(flat) params: vec4f,  // lifeFrac, energy, seed, tear
};

@vertex
fn curlVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> CurlVSOut {
  var o: CurlVSOut;
  let c = curls[ii];
  if (c.velLife.w <= 0.0 || c.originAge.w >= c.velLife.w) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.localPos = vec3f(0.0); o.camLocal = vec3f(0.0); o.center = vec3f(0.0);
    o.axes = vec3f(1.0); o.dirFoam = vec4f(0.0); o.params = vec4f(0.0);
    return o;
  }

  let chunkIdx = vi / ${LIQUID_CHUNK_VERTS}u;
  let localVi = vi % ${LIQUID_CHUNK_VERTS}u;
  let cSeedU = ii * 43u + chunkIdx * 157u + u32(c.params.y * 13.0);
  let h0 = liquidChunkHash(cSeedU);
  let h1 = liquidChunkHash(cSeedU + 1u);
  let h2 = liquidChunkHash(cSeedU + 2u);
  let h3 = liquidChunkHash(cSeedU + 3u);
  let h4 = liquidChunkHash(cSeedU + 4u);

  let age = c.originAge.w;
  let life = max(c.velLife.w, 0.01);
  let tNorm = clamp(age / life, 0.0, 1.0);
  let shore2 = normalize(c.dirAmp.xy + vec2f(1e-5, 0.0));
  // Guaranteed right-handed orthonormal frame: cross(tang3, up3) == +shore3!
  let up3 = vec3f(0.0, 1.0, 0.0);
  let shore3 = vec3f(shore2.x, 0.0, shore2.y);
  let tang3 = vec3f(shore2.y, 0.0, -shore2.x);
  let amp = clamp(c.dirAmp.z, 0.22, 1.25);
  let halfW = c.dirAmp.w * 0.5;
  let kind = c.params.z;
  let isParting = kind > 2.5;
  let isRockShoot = kind > 1.5 && !isParting;
  // Overlapping multi-scale chunk hierarchy: heavy inner tumbling cores + flanking lobes + bursting crest chunks
  let sizeTier = select(select(1.12, 0.82, chunkIdx >= 3u), 0.56, chunkIdx >= 6u);

  var center = vec3f(0.0);
  var axes = vec3f(0.45);
  var foamBias = 0.5;
  var effLife = tNorm;
  var boil = 0.0;
  var tear = 0.35;

  if (!isRockShoot && !isParting) {
    // Kind 1: Beach breaking wave crest — smooth glassy rolling arch transitioning into chunky frothy plunging lip!
    let alongFrac = (f32(chunkIdx) / 7.0 - 0.5) * 1.80 + (h0 - 0.5) * 0.36;
    let peelT = clamp(tNorm + alongFrac * c.params.w * 0.30 + (h1 - 0.5) * 0.12, 0.0, 1.0);
    effLife = peelT;
    let advDist = length(c.velLife.xz) * age * 0.72;
    let curlAngle = mix(0.55, 3.05, smoothstep(0.0, 0.92, peelT));
    let R = amp * (0.55 + 0.50 * sin(peelT * 2.40));
    let fwd = (1.0 - cos(curlAngle)) * R * (0.95 + 0.30 * h2) + peelT * amp * 0.52;
    let up = sin(curlAngle) * R * (0.78 + 0.24 * h3) - peelT * peelT * amp * 0.65 - 0.08;
    let along = alongFrac * halfW * (0.88 + 0.20 * peelT);
    let windDrift = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * (F.windP[0].z * 0.028 * age * peelT);
    center = c.originAge.xyz + shore3 * (advDist + fwd) + tang3 * along + vec3f(0.0, up, 0.0) + windDrift;
    let env = smoothstep(0.0, 0.16, peelT) * (1.0 - smoothstep(0.68, 1.0, peelT));
    let baseR = clamp(amp * 0.85 * sizeTier * (0.82 + 0.38 * h4), 0.22, 0.95) * (0.68 + 0.32 * env);
    axes = vec3f(baseR * (1.52 + 0.32 * h0), baseR * (0.74 + 0.24 * h3), baseR * (1.02 + 0.28 * h2));
    // Smooth glassy rolling crest arch on rise (peelT < 0.35), fracturing into frothy chunky water on plunge!
    let breakStage = smoothstep(0.28, 0.78, peelT + select(0.0, 0.18, chunkIdx >= 6u));
    foamBias = clamp(0.08 + breakStage * 0.84, 0.0, 0.95);
    boil = peelT * 3.4 + h1 * 4.0;
    tear = clamp(0.10 + breakStage * 0.80, 0.10, 0.92);
  } else if (isRockShoot) {
    // Kind 2: Flat-on / angled cliff impact base sheet! Compact, thin, porous tearing water tongues hugging the
    // rock waterline and rapidly atomizing upward into the tall explosive droplet spray curtain (NEVER 5 m meringue blobs!).
    let tFlight = age * mix(0.72, 1.04, h0);
    let alongSpread = ((f32(chunkIdx) / 7.0 - 0.5) * 1.40 + (h1 - 0.5) * 0.42) * halfW * (0.38 + 0.42 * tNorm);
    let centerArch = 1.0 - clamp(abs(f32(chunkIdx) / 7.0 - 0.5) * 1.35, 0.0, 0.72);
    // Coherent liquid base climbs moderately along the rock face; tall 4..8 m skyward plume is carried by ballistic spray streaks!
    let vy0 = min(c.velLife.y * 0.52, 3.8) * (0.45 + 0.65 * centerArch) * mix(0.76, 1.18, h2);
    let vx0 = c.velLife.x * mix(0.45, 0.90, h3) + tang3.x * ((h1 - 0.5) * 0.90);
    let vz0 = c.velLife.z * mix(0.45, 0.90, h3) + tang3.z * ((h1 - 0.5) * 0.90);
    let windPush = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * (F.windP[0].z * 0.05 * tFlight * tFlight);
    center = c.originAge.xyz
      + vec3f(vx0 * tFlight, vy0 * tFlight - 4.905 * tFlight * tFlight, vz0 * tFlight)
      + tang3 * alongSpread + shore3 * (0.14 - 0.24 * tNorm * h4) + windPush;
    let env = smoothstep(0.0, 0.14, tNorm) * (1.0 - smoothstep(0.48, 1.0, tNorm));
    let baseR = clamp(amp * 0.58 * sizeTier * (0.72 + 0.42 * h4), 0.14, 0.52) * (0.64 + 0.36 * env);
    // Thin ragged splash sheet hugging the rock wall (narrow in shore3 depth, stretched gently along wall & upward)
    axes = vec3f(baseR * (1.05 + 0.32 * h0), baseR * (1.12 + 0.36 * h2), baseR * (0.54 + 0.22 * h3));
    let shatterStage = smoothstep(0.08, 0.58, tNorm + select(0.0, 0.16, chunkIdx >= 6u));
    // Translucent seawater tearing into lacy foam streaks (never opaque solid white snow lumps!)
    foamBias = clamp(0.18 + shatterStage * 0.54, 0.0, 0.76);
    boil = tFlight * 5.2 + h2 * 4.0;
    tear = clamp(0.42 + shatterStage * 0.56, 0.42, 0.98);
    // Dissolve coherent base rapidly as it shatters into ballistic spray droplets above!
    effLife = clamp(tNorm * 1.18, 0.0, 1.0);
  } else {
    // Kind 3: Oblique rock-prow / flank bow-parting wave (EXACT same physics as a ship bow parting a wave!):
    // Sleek, low, glassy-rolling shoulder streaming tangentially past the exact 0.5 m rock contour!
    let tFlight = age * mix(0.76, 1.05, h0);
    let alongFrac = (f32(chunkIdx) / 7.0 - 0.5) * 1.70 + (h0 - 0.5) * 0.34;
    let sweep = shore3 * (length(c.velLife.xz) * tFlight * 0.85 + alongFrac * halfW * 0.45);
    let sideRoll = tang3 * ((h1 - 0.5) * halfW * 0.35 + tNorm * amp * 0.42);
    let upArc = sin(clamp(tNorm * 1.15, 0.0, 1.0) * 3.14159) * amp * (0.62 + 0.32 * h2) - tNorm * tNorm * amp * 0.38 - 0.06;
    center = c.originAge.xyz + sweep + sideRoll + vec3f(0.0, upArc, 0.0);
    let env = smoothstep(0.0, 0.14, tNorm) * (1.0 - smoothstep(0.66, 1.0, tNorm));
    let baseR = clamp(amp * 0.82 * sizeTier * (0.80 + 0.38 * h4), 0.18, 0.84) * (0.66 + 0.34 * env);
    // Elongated along tangential parting flow (shore3 carries flowDir for kind=3!)
    axes = vec3f(baseR * (0.94 + 0.26 * h2), baseR * (0.68 + 0.22 * h3), baseR * (1.58 + 0.36 * h0));
    let breakStage = smoothstep(0.36, 0.86, tNorm + select(0.0, 0.16, chunkIdx >= 6u));
    foamBias = clamp(0.06 + breakStage * 0.62, 0.0, 0.78);
    boil = tFlight * 2.8 + h1 * 4.0;
    tear = clamp(0.09 + breakStage * 0.58, 0.09, 0.72);
  }

  let cubePos = liquidChunkCubePos(localVi);
  let worldPos = center + tang3 * (cubePos.x * axes.x) + up3 * (cubePos.y * axes.y) + shore3 * (cubePos.z * axes.z);
  let camRel = F.camPos.xyz - center;
  let camLocal = vec3f(dot(camRel, tang3), dot(camRel, up3), dot(camRel, shore3)) / max(axes, vec3f(0.02));

  let rel = worldPos - F.camPos.xyz;
  let curved = earthCurve(rel, F.camPos.y);
  o.pos = F.viewProj * vec4f(curved, 1.0);
  o.localPos = cubePos;
  o.camLocal = camLocal;
  o.center = center;
  o.axes = axes;
  o.dirFoam = vec4f(shore2.x, shore2.y, foamBias, boil);
  o.params = vec4f(effLife, c.params.x, f32(cSeedU % 997u) * 0.13, tear);
  return o;
}

@fragment
fn curlFS(in: CurlVSOut) -> @location(0) vec4f {
  let lifeFrac = in.params.x;
  let energy = in.params.y;
  let seed = in.params.z;
  let tear = in.params.w;
  let dist = distance(in.center, F.camPos.xyz);
  if (energy <= 0.02 || dist > 300.0 || dist < 0.25) { return vec4f(0.0); }

  // Ray-march 3D smooth-metaball + 3-octave gyroid liquid volume in local [-1, 1]^3 space!
  let rdLocal = normalize(in.localPos - in.camLocal);
  let hit = liquidChunkRaymarch(in.camLocal, rdLocal, seed, tear, in.dirFoam.w);
  if (hit.cov <= 0.005) { return vec4f(0.0); }

  let shore3 = vec3f(in.dirFoam.x, 0.0, in.dirFoam.y);
  let up3 = vec3f(0.0, 1.0, 0.0);
  let tang3 = vec3f(in.dirFoam.y, 0.0, -in.dirFoam.x);
  let hitWorld = in.center + tang3 * (hit.localPos.x * in.axes.x) + up3 * (hit.localPos.y * in.axes.y) + shore3 * (hit.localPos.z * in.axes.z);
  let nScaled = hit.localNrm / max(in.axes, vec3f(0.02));
  var N = normalize(tang3 * nScaled.x + up3 * nScaled.y + shore3 * nScaled.z);
  let V = normalize(F.camPos.xyz - hitWorld);
  if (dot(N, V) < 0.0) { N = -N; }
  let NdV = clamp(dot(N, V), 0.0, 1.0);
  let Ld = F.sunDir.xyz;

  // Exact ocean-matched sunset/noon sky hemisphere, Fresnel reflection, and crisp wet sun specular glints!
  let sunE = sunIlluminance() * sunVis[0] * step(0.0, Ld.y);
  let moonE = lunarIlluminance() * sunVis[1] * step(0.0, lunarDirection().y);
  let skyUp = skyAtmo(vec3f(0.0, 1.0, 0.0));
  let skyHemi = skyUp * 0.40 + 0.15 * (
    skyAtmo(vec3f(0.94, 0.34, 0.0)) + skyAtmo(vec3f(-0.94, 0.34, 0.0)) +
    skyAtmo(vec3f(0.0, 0.34, 0.94)) + skyAtmo(vec3f(0.0, 0.34, -0.94)));

  var R = reflect(-V, N);
  R.y = abs(R.y) * 0.4 + max(R.y, 0.0) * 0.6;
  R = normalize(R);
  let refl = skyAtmo(R);
  let xF = 1.0 - NdV;
  let Fr = 0.02 + 0.98 * (xF * xF * xF * xF * xF);

  let hvRaw = V + Ld;
  let Hv = select(vec3f(0.0, 1.0, 0.0), normalize(hvRaw), length(hvRaw) > 1e-5);
  let NdH = max(dot(N, Hv), 0.0);
  let Fh = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, Hv), 0.0, 1.0), 5.0);
  let spec = sunE * (Fh * pow(NdH, 120.0) * 1.85) * step(0.0, Ld.y);

  // Match local coastal water optics (tropical aqua vs cold Maine bottle-green vs estuarine olive-slate)
  let toSun = pow(clamp(dot(-V, Ld), 0.0, 1.0), 3.2);
  let thinEdge = 1.0 - hit.thickness * 0.65;
  let coastWaterCol = mix(F.waterCol.rgb * 1.45, F.sssCol.rgb * 1.25, 0.48);
  let sssTint = F.sssCol.rgb * 1.45;
  var body = coastWaterCol * (skyHemi * 1.58 + sunE * max(Ld.y, 0.0) * 0.82 + moonE * max(lunarDirection().y, 0.0) * 0.75);
  let sssWeight = clamp(F.sssCol.w, 0.05, 0.35) * (0.18 + 0.78 * toSun) * (0.35 + 0.65 * thinEdge);
  body += sssTint * sunE * sssWeight;
  let liquidCol = body * (1.0 - Fr) + refl * Fr + spec;

  // True glassy-rolling to frothy-chunk mixture: low foamBias renders crystal-clear coastal aqua glassy water;
  // high foamBias marbles crisply with sunlit whitewater foam on breaking crests and exploding rock plumes!
  let aeration = clamp(in.dirFoam.z, 0.0, 1.0);
  let ridgeFoam = clamp(aeration * 0.80 + max(N.y, 0.0) * 0.18 * aeration + hit.turb * mix(0.14, 0.72, aeration), 0.0, 1.0);
  let foamMask = smoothstep(0.34, 0.74, ridgeFoam) * smoothstep(0.08, 0.30, aeration);
  let foamAlb = vec3f(0.84, 0.88, 0.92) * (0.72 + 0.34 * clamp(hit.turb * 0.75 + 0.5, 0.0, 1.0));
  let foamAmb = skyHemi * 1.0 + skyUp * 0.3;
  let foamAmbN = mix(foamAmb, vec3f(dot(foamAmb, vec3f(0.2126, 0.7152, 0.0722))), 0.82);
  let NdL = max(dot(N, Ld), 0.0);
  let foamLit = foamAlb * ((sunE * (0.12 + 0.42 * NdL + 0.18 * toSun) + moonE * 0.28) * 0.32 + foamAmbN * 1.48);
  let surfaceCol = mix(liquidCol, foamLit, foamMask * 0.94);

  let lifeEnv = smoothstep(0.0, 0.14, lifeFrac) * (1.0 - smoothstep(0.56, 1.0, lifeFrac));
  let distFade = 1.0 - smoothstep(170.0, 285.0, dist);
  // Soft silhouette + base water-surface melt prevents both bubble outlines AND sharp flat cut-offs on the water plane!
  let rimMelt = smoothstep(0.0, 0.38, NdV + foamMask * 0.36);
  let baseMelt = smoothstep(-0.96, -0.32, hit.localPos.y);
  let beerAlpha = 1.0 - exp(-mix(0.38, 1.95, hit.thickness) * mix(0.68, 1.48, foamMask));
  let optDens = clamp(max(beerAlpha, Fr * mix(0.34, 0.56, foamMask) + foamMask * 0.64), 0.16, 0.86);
  let alpha = clamp(hit.cov * rimMelt * baseMelt * optDens * lifeEnv * distFade * clamp(energy * 0.95, 0.42, 1.0), 0.0, 0.86);
  if (alpha <= 0.004) { return vec4f(0.0); }

  let col = surfaceAir(surfaceCol, hitWorld);
  return vec4f(col * alpha, alpha);
}
`;

// ---- 3. 100% Crisp Glittering Ballistic Water Droplet Arcs (Zero Round Smoke/Mist Pancakes!) ----
export const SURF_SPRAY_UPDATE_WGSL = FRAME_WGSL + TIDE_STATE_STUB + NOISE_WGSL + SURF_SPAWN_STRUCT + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> C: SprayControl;
@group(0) @binding(2) var<storage, read> spawnCount: array<u32, 1>;
@group(0) @binding(3) var<storage, read> spawns: array<SweSpraySpawn>;
@group(0) @binding(4) var<storage, read_write> particles: array<SprayParticle>;

fn spRand(seed: u32) -> f32 {
  return f32(pcgHash(seed)) / 4294967296.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  if (idx >= ${SURF_SPRAY_COUNT}u) { return; }

  let dt = clamp(C.step.x, 0.0, 0.05);
  let doReset = C.step.y > 0.5 || C.step.w < 0.5;
  var p = particles[idx];

  if (doReset) {
    particles[idx] = SprayParticle(vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
    return;
  }

  let frame = u32(max(0.0, C.step.z) + 0.5);
  if (p.velLife.w > 0.0) {
    let age = p.posAge.w + dt;
    if (age >= p.velLife.w || p.posAge.y < seaLevel() - 2.5) {
      p.velLife.w = 0.0;
    } else {
      let wind = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * F.windP[0].z * 0.26;
      var vel = p.velLife.xyz;
      vel.x += (wind.x - vel.x) * min(1.0, 0.42 * dt);
      vel.z += (wind.z - vel.z) * min(1.0, 0.42 * dt);
      vel.y -= 9.6 * dt;
      p.posAge = vec4f(p.posAge.xyz + vel * dt, age);
      p.velLife = vec4f(vel, p.velLife.w);
    }
  }

  if (p.velLife.w <= 0.0) {
    let nSpawns = min(spawnCount[0], ${SHALLOW_WATER_LIMITS.spraySpawns}u);
    if (nSpawns > 0u) {
      let baseSeed = (idx * 1664525u) ^ (frame * 1013904223u);
      let chance = spRand(baseSeed);
      let sIdx = pcgHash(baseSeed + 7u) % nSpawns;
      let sp = spawns[sIdx];
      let isRockShoot = sp.velKind.w > 1.5 && sp.velKind.w < 2.5;
      let isRockPart = sp.velKind.w > 2.5;
      // Rich layered cliff-impact spray curtains (feathery translucent plumes + sparkling droplets); subtle lip spindrift on steep beach crests!
      let emitProb = select(select(0.07, 0.08, isRockPart), 0.56, isRockShoot);
      if (chance < emitProb) {
        let r1 = spRand(baseSeed + 19u) - 0.5;
        let r2 = spRand(baseSeed + 31u) - 0.5;
        let r3 = spRand(baseSeed + 47u);
        let r4 = spRand(baseSeed + 61u);
        let r5 = spRand(baseSeed + 79u);
        let r6 = spRand(baseSeed + 97u);
        let dir2 = normalize(sp.dirScale.xy + vec2f(1e-5, 0.0));
        let tang = vec2f(-dir2.y, dir2.x);
        let alongOff = r1 * sp.dirScale.w * 0.58;
        let crossOff = r2 * select(0.32, 0.45, isRockShoot);
        let pos = vec3f(
          sp.posEnergy.x + tang.x * alongOff + dir2.x * crossOff,
          sp.posEnergy.y + 0.02 + r3 * select(0.12, 0.36, isRockShoot),
          sp.posEnergy.z + tang.y * alongOff + dir2.y * crossOff
        );
        // For rock shoots: 42% feathered translucent upward spray-curtain wisps, 58% crisp glittering ballistic droplets!
        let isCurtain = isRockShoot && r6 > 0.58;
        let spreadFan = (r5 - 0.5) * select(1.0, select(2.6, 1.85, isCurtain), isRockShoot);
        let vx = sp.velKind.x * mix(0.35, 1.15, r4) + tang.x * spreadFan + dir2.x * (r2 * 0.65);
        let vz = sp.velKind.y * mix(0.35, 1.15, r4) + tang.y * spreadFan + dir2.y * (r2 * 0.65);
        let vy = sp.velKind.z * select(mix(0.42, 1.00, r4), mix(0.45, 1.42, r4), isRockShoot) * select(1.0, 0.88, isCurtain);
        let life = select(mix(0.28, 0.58, r3), select(mix(0.65, 1.40, r3), mix(0.75, 1.55, r3), isCurtain), isRockShoot);
        let size = select(
          select(mix(0.010, 0.022, r4), mix(0.018, 0.044, r4), isRockShoot),
          mix(0.18, 0.44, r4),
          isCurtain
        ) * clamp(sp.posEnergy.w * 0.85, 0.50, 1.25);
        p = SprayParticle(
          vec4f(pos, 0.0),
          vec4f(vx, vy, vz, life),
          vec4f(size, sp.posEnergy.w, r3 * 97.0 + r5 * 31.0, sp.velKind.w),
          vec4f(select(1.0, 2.0, isCurtain), dir2.x, dir2.y, sp.dirScale.w)
        );
      }
    }
  }

  particles[idx] = p;
}
`;

// ---- 4. Feathered Translucent Cliff Spray Curtains & Crisp Ballistic Droplet Arcs (Render) ----
export const SURF_SPRAY_RENDER_WGSL = FRAME_WGSL + ATMO_CORE_WGSL + SURF_SPAWN_STRUCT + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(5) var<storage, read> particles: array<SprayParticle>;
` + SKY_RENDER_FUNCS + /* wgsl */ `

struct SprayVSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) spParams: vec4f, // alpha, isCurtain, seed, ageFrac
  @location(2) @interpolate(flat) light: vec3f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> SprayVSOut {
  var o: SprayVSOut;
  let p = particles[ii];
  let life = p.velLife.w;
  if (life <= 0.0 || p.posAge.w >= life) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.uv = vec2f(0.0); o.spParams = vec4f(0.0); o.light = vec3f(0.0);
    return o;
  }

  let u = clamp(p.posAge.w / life, 0.0, 1.0);
  let rel = p.posAge.xyz - F.camPos.xyz;
  let dist = length(rel);
  if (dist > 310.0 || dist < 0.30) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.uv = vec2f(0.0); o.spParams = vec4f(0.0); o.light = vec3f(0.0);
    return o;
  }

  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0)
  );
  let c = corners[vi];
  let right = normalize(F.camRight.xyz);
  let up = normalize(F.camUp.xyz);

  let isCurtain = p.extra.x > 1.5;
  let isRockDrop = p.info.w > 1.5 && p.info.w < 2.5;
  let fadeIn = smoothstep(0.0, select(0.10, 0.14, isCurtain), u);
  let fadeOut = 1.0 - smoothstep(select(0.38, 0.30, isCurtain), 1.0, u);
  let distFade = 1.0 - smoothstep(180.0, 295.0, dist);
  let curvedCenter = earthCurve(rel, F.camPos.y);

  let V = normalize(-rel);
  let Ld = F.sunDir.xyz;
  let sunE = sunIlluminance() * sunVis[0] * step(0.0, Ld.y);
  let moonE = lunarIlluminance() * sunVis[1] * step(0.0, lunarDirection().y);
  let skyCol = skyAtmo(vec3f(0.0, 0.72, 0.68));
  let mie = phaseMie(dot(-V, Ld), select(0.60, 0.45, isCurtain));
  let moonMie = phaseMie(dot(-V, lunarDirection()), 0.55);
  let rawLit = (sunE * (0.28 + 0.88 * mie) + moonE * (0.24 + 0.70 * moonMie) + skyCol * 1.18) * vec3f(0.90, 0.94, 0.97);
  o.light = surfaceAir(rawLit, p.posAge.xyz);

  // Curtains expand smoothly as they billow upward & shatter; droplets stay crisp with natural short motion streaks (no needles!)
  let size = p.info.x * select(mix(1.10, 0.62, u), mix(0.85, 2.35, sqrt(u)), isCurtain);
  let projV = vec2f(dot(p.velLife.xyz, right), dot(p.velLife.xyz, up));
  let vLen = length(projV);
  let dir2 = select(vec2f(0.0, 1.0), projV / vLen, vLen > 0.05);
  let stretch = select(clamp(1.25 + vLen * 0.16, 1.25, 2.65), clamp(1.35 + vLen * 0.16, 1.35, 2.40), isCurtain);
  let off = dir2 * (c.y * stretch) + vec2f(dir2.y, -dir2.x) * (c.x * select(0.95, 0.88, isCurtain));
  let worldPos = curvedCenter + (right * off.x + up * off.y) * size;
  o.pos = F.viewProj * vec4f(worldPos, 1.0);
  o.uv = c;
  let baseAlpha = select(0.42, select(0.76, 0.34, isCurtain), isRockDrop);
  let a = fadeIn * fadeOut * distFade * clamp(p.info.y * baseAlpha, 0.14, select(0.48, select(0.82, 0.40, isCurtain), isRockDrop));
  o.spParams = vec4f(a, select(0.0, 1.0, isCurtain), p.info.z, u);
  return o;
}

@fragment
fn fs(in: SprayVSOut) -> @location(0) vec4f {
  let baseA = in.spParams.x;
  if (baseA <= 0.002) { return vec4f(0.0); }
  let r2 = dot(in.uv, in.uv);
  if (r2 >= 1.0) { return vec4f(0.0); }
  if (in.spParams.y > 0.5) {
    // Torn feathery water-spray curtain: multi-octave anisotropic upward wisps & open gaps (zero smooth ovals, zero solid blobs!)
    let seed = in.spParams.z;
    let u = in.spParams.w;
    let p = vec2f(in.uv.x * 3.1 + seed * 0.73, in.uv.y * 1.85 - u * 2.4 + seed * 1.19);
    let n1 = 0.5 + 0.5 * gnoise(p);
    let n2 = 0.5 + 0.5 * gnoise(p * 2.35 + vec2f(n1 * 1.4, -n1 * 1.1));
    let n3 = 0.5 + 0.5 * gnoise(p * 5.2 + vec2f(-2.1, 3.7));
    let wisp = smoothstep(0.32 + u * 0.14, 0.84, n1 * 0.48 + n2 * 0.34 + n3 * 0.18);
    let radEnv = (1.0 - smoothstep(0.18, 1.0, r2));
    // Subtle sunlit top vs cool shadowed base inside the spray fan
    let shade = mix(0.84, 1.06, clamp(in.uv.y * 0.45 + 0.55 + n2 * 0.25, 0.0, 1.0));
    let a = clamp(wisp * radEnv * baseA, 0.0, 0.46);
    if (a <= 0.004) { return vec4f(0.0); }
    return vec4f(in.light * shade * a, a);
  }
  let core = exp(-r2 * 4.4) * (1.0 - smoothstep(0.58, 1.0, r2));
  let a = clamp(core * baseA, 0.0, 0.84);
  return vec4f(in.light * a, a);
}
`;
