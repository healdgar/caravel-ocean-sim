// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 5: Tiled 16x16 GPU Local Lights (compute frustum/depth culling + full-res albedo-aware
// PBR diffuse/GGX shading, 4-step screen-space wall occlusion, shimmering animated water specular
// ribbons across harbors & rivers, and depth-occluded volumetric lantern flame halos).
// Zero discard, zero extra sampled textures on scene pipelines (AGENTS.md rule 2).
import { FRAME_WGSL, SANE_HDR } from './common.js';

export const LOCAL_LIGHT_TILE = 16;
export const LOCAL_LIGHTS_MAX = 256;
export const LOCAL_LIGHT_PER_TILE = 16;

const LOCAL_LIGHT_COMMON = /* wgsl */ `
const LL_NEAR_Z: f32 = 0.05;
const LL_PI: f32 = 3.14159265;
const LL_TILE_SIZE: u32 = ${LOCAL_LIGHT_TILE}u;
const LL_PER_TILE: u32 = ${LOCAL_LIGHT_PER_TILE}u;

struct LocalLight {
  posRadius: vec4f, // xyz = world position (m), w = cutoff radius (m)
  colorKind: vec4f, // rgb = linear HDR intensity, w = floor(w)=kind (0=lantern,1=torch/fire,2=flash,3=window), fract(w)=phase
};

struct LocalLightParams {
  dims: vec4u,      // width, height, tilesX, tilesY
  cfg: vec4f,       // x = lightCount, y = waterY, z = ambientEst, w = strength
};

fn llIgn(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

fn llViewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return F.camFwd.xyz + ndc.x * F.camRight.xyz + ndc.y * F.camUp.xyz;
}

fn llWorldRel(uv: vec2f, linearZ: f32) -> vec3f {
  return llViewRay(uv) * linearZ;
}

fn llDepthToLinear(d: f32) -> f32 {
  return LL_NEAR_Z / max(d, 1e-7);
}

fn llProjectUVZ(relPos: vec3f) -> vec3f {
  let vz = dot(relPos, F.camFwd.xyz);
  let vx = dot(relPos, F.camRight.xyz) / max(dot(F.camRight.xyz, F.camRight.xyz), 1e-6);
  let vy = dot(relPos, F.camUp.xyz) / max(dot(F.camUp.xyz, F.camUp.xyz), 1e-6);
  let invZ = 1.0 / max(vz, 1e-4);
  return vec3f(vx * invZ * 0.5 + 0.5, 0.5 - vy * invZ * 0.5, vz);
}

fn llFlicker(kind: u32, phase: f32, t: f32) -> f32 {
  let p = t + phase * 37.13;
  if (kind == 1u) {
    return 0.84 + 0.10 * sin(p * 11.7) + 0.06 * cos(p * 19.3 + phase * 6.283) + 0.04 * sin(p * 31.1);
  }
  if (kind == 0u) {
    return 0.94 + 0.04 * sin(p * 5.3) + 0.02 * cos(p * 9.7 + phase * 6.283);
  }
  return 1.0;
}
`;

function depthLoaderWGSL(samples) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const fnCode = sampleCount === 1
    ? `fn llLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(llDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}
fn llLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(llDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}
fn llSampleCoverage(px: vec2i, dims: vec2i, d0: f32) -> f32 {
  return select(0.0, 1.0, d0 > 1e-6);
}`
    : `fn llLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  var d = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    d = max(d, textureLoad(llDepth, c, s));
  }
  return d;
}
fn llLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(llDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}
fn llSampleCoverage(px: vec2i, dims: vec2i, d0: f32) -> f32 {
  if (d0 <= 1e-6) { return 0.0; }
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  let tol = max(d0 * 0.08, 1e-5);
  var hits = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    let sd = textureLoad(llDepth, c, s);
    if (sd > 1e-6 && abs(sd - d0) <= tol) { hits += 1.0; }
  }
  return hits / ${sampleCount}.0;
}`;
  return { depthType, fnCode };
}

export function createLocalLightsCullWGSL({ samples = 4 } = {}) {
  const { depthType, fnCode } = depthLoaderWGSL(samples);
  return FRAME_WGSL + LOCAL_LIGHT_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> LLP: LocalLightParams;
@group(0) @binding(2) var llDepth: ${depthType};
@group(0) @binding(3) var<storage, read> llLights: array<LocalLight>;
@group(0) @binding(4) var<storage, read_write> llTileCounts: array<u32>;
@group(0) @binding(5) var<storage, read_write> llTileIndices: array<u32>;

${fnCode}

@compute @workgroup_size(8, 8, 1)
fn localLightsCull(@builtin(global_invocation_id) gid: vec3u) {
  let tx = gid.x;
  let ty = gid.y;
  if (tx >= LLP.dims.z || ty >= LLP.dims.w) { return; }

  let tileId = ty * LLP.dims.z + tx;
  let lightCount = min(u32(LLP.cfg.x + 0.5), ${LOCAL_LIGHTS_MAX}u);
  if (lightCount == 0u) {
    llTileCounts[tileId] = 0u;
    return;
  }

  let dims = vec2i(i32(LLP.dims.x), i32(LLP.dims.y));
  let fDims = vec2f(f32(LLP.dims.x), f32(LLP.dims.y));
  let x0 = tx * LL_TILE_SIZE;
  let y0 = ty * LL_TILE_SIZE;
  let x1 = min(x0 + LL_TILE_SIZE, LLP.dims.x);
  let y1 = min(y0 + LL_TILE_SIZE, LLP.dims.y);

  // Sample a 4x4 strided depth grid over this 16x16 tile to compute tight Z bounds and detect water pixels.
  var minZ = 1e9;
  var maxZ = 0.0;
  var hasGeom = false;
  var hasWater = false;
  let waterY = LLP.cfg.y;
  for (var sy = 0u; sy < 4u; sy++) {
    let py = min(i32(y0 + sy * 4u + 2u), dims.y - 1);
    for (var sx = 0u; sx < 4u; sx++) {
      let px = min(i32(x0 + sx * 4u + 2u), dims.x - 1);
      let d = llLoadFrontDepth(vec2i(px, py), dims);
      if (d > 1e-6) {
        let z = llDepthToLinear(d);
        minZ = min(minZ, z);
        maxZ = max(maxZ, z);
        hasGeom = true;
        let uv = (vec2f(f32(px), f32(py)) + 0.5) / fDims;
        let wy = F.camPos.y + llWorldRel(uv, z).y;
        if (abs(wy - waterY) < 2.2) { hasWater = true; }
      }
    }
  }

  // Exact metric view-space frustum planes for this tile.
  let ndcX0 = (f32(x0) / fDims.x) * 2.0 - 1.0;
  let ndcX1 = (f32(x1) / fDims.x) * 2.0 - 1.0;
  let ndcYMax = 1.0 - (f32(y0) / fDims.y) * 2.0;
  let ndcYMin = 1.0 - (f32(y1) / fDims.y) * 2.0;

  let rightLen = max(length(F.camRight.xyz), 1e-5);
  let upLen = max(length(F.camUp.xyz), 1e-5);
  let camR = F.camRight.xyz / rightLen;
  let camU = F.camUp.xyz / upLen;
  let camF = F.camFwd.xyz;

  let nL = normalize(vec3f( 1.0,  0.0, -ndcX0 * rightLen));
  let nR = normalize(vec3f(-1.0,  0.0,  ndcX1 * rightLen));
  let nB = normalize(vec3f( 0.0,  1.0, -ndcYMin * upLen));
  let nT = normalize(vec3f( 0.0, -1.0,  ndcYMax * upLen));

  let base = tileId * LL_PER_TILE;
  var count = 0u;
  for (var i = 0u; i < lightCount; i++) {
    let L = llLights[i];
    let R = L.posRadius.w;
    if (R <= 0.05) { continue; }
    let rel = L.posRadius.xyz - F.camPos.xyz;
    let vz = dot(rel, camF);
    if (vz + R < 0.05) { continue; }
    let vp = vec3f(dot(rel, camR), dot(rel, camU), vz);
    let dL = dot(vp, nL);
    let dR = dot(vp, nR);
    let dB = dot(vp, nB);
    let dT = dot(vp, nT);

    let kind = u32(floor(L.colorKind.w + 1e-4));
    var keep = false;

    // 1. Direct surface illumination sphere vs tile frustum + depth bounds.
    if (hasGeom && vz + R >= minZ && vz - R <= maxZ && dL >= -R && dR >= -R && dB >= -R && dT >= -R) {
      keep = true;
    }

    // 2. Depth-occluded lantern/brazier/flash halo core (visible even against sky or distant background).
    if (!keep && kind != 3u && vz > 0.2 && vz < 380.0) {
      let rHalo = min(R * 0.16, select(1.8, 3.2, kind == 2u));
      if (dL >= -rHalo && dR >= -rHalo && dB >= -rHalo && dT >= -rHalo && (!hasGeom || vz - rHalo <= maxZ + 1.0)) {
        keep = true;
      }
    }

    // 3. Long-range shimmering water specular reflection ribbon column beneath elevated lanterns & ships.
    if (!keep && hasWater && kind != 3u && L.posRadius.y > waterY + 0.35 && vz > 1.0 && vz < 360.0) {
      let ribbonW = max(5.5, vz * 0.14);
      if (dL >= -ribbonW && dR >= -ribbonW && dT >= -max(R, 14.0)) {
        keep = true;
      }
    }

    if (keep) {
      if (count < LL_PER_TILE) {
        llTileIndices[base + count] = i;
        count += 1u;
      }
    }
  }
  llTileCounts[tileId] = count;
}
`;
}

export function createLocalLightsApplyWGSL({ samples = 4 } = {}) {
  const { depthType, fnCode } = depthLoaderWGSL(samples);
  return FRAME_WGSL + SANE_HDR + LOCAL_LIGHT_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> LLP: LocalLightParams;
@group(0) @binding(2) var llDepth: ${depthType};
@group(0) @binding(3) var llHdrCopy: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> llLights: array<LocalLight>;
@group(0) @binding(5) var<storage, read> llTileCounts: array<u32>;
@group(0) @binding(6) var<storage, read> llTileIndices: array<u32>;

${fnCode}

fn llReconstructNormal(px: vec2i, dims: vec2i, d0: f32, p0: vec3f) -> vec3f {
  let dC = llLoadFastDepth(px, dims);
  let useC = dC > 1e-6;
  let z0 = select(llDepthToLinear(d0), llDepthToLinear(dC), useC);
  let fDims = vec2f(dims);
  let pC = select(p0, llWorldRel((vec2f(px) + 0.5) / fDims, z0), useC);
  let dL = llLoadFastDepth(px + vec2i(-1, 0), dims);
  let dR = llLoadFastDepth(px + vec2i( 1, 0), dims);
  let dU = llLoadFastDepth(px + vec2i(0, -1), dims);
  let dD = llLoadFastDepth(px + vec2i(0,  1), dims);
  let zL = select(1e6, llDepthToLinear(dL), dL > 1e-6);
  let zR = select(1e6, llDepthToLinear(dR), dR > 1e-6);
  let zU = select(1e6, llDepthToLinear(dU), dU > 1e-6);
  let zD = select(1e6, llDepthToLinear(dD), dD > 1e-6);
  let errL = abs(zL - z0);
  let errR = abs(zR - z0);
  let errU = abs(zU - z0);
  let errD = abs(zD - z0);
  let pL = llWorldRel((vec2f(px + vec2i(-1, 0)) + 0.5) / fDims, zL);
  let pR = llWorldRel((vec2f(px + vec2i( 1, 0)) + 0.5) / fDims, zR);
  let pU = llWorldRel((vec2f(px + vec2i(0, -1)) + 0.5) / fDims, zU);
  let pD = llWorldRel((vec2f(px + vec2i(0,  1)) + 0.5) / fDims, zD);
  let maxJump = 0.06 * z0 + 0.08;
  let fbX = F.camRight.xyz * (z0 * 0.002);
  let fbY = -F.camUp.xyz * (z0 * 0.002);
  // Smooth centered derivative when both opposite neighbors lie on the same surface (eliminates flat-faceted
  // triangle seams on close-up crew & curved sails), falling back to one-sided minimum-error across silhouettes.
  let bothX = errL < maxJump && errR < maxJump;
  let bothY = errU < maxJump && errD < maxJump;
  let oneX = select(pR - pC, pC - pL, errL < errR);
  let oneY = select(pD - pC, pC - pU, errU < errD);
  let rawDx = select(oneX, (pR - pL) * 0.5, bothX);
  let rawDy = select(oneY, (pD - pU) * 0.5, bothY);
  let dx = select(fbX, rawDx, min(errL, errR) < maxJump);
  let dy = select(fbY, rawDy, min(errU, errD) < maxJump);
  let n = cross(dy, dx);
  let nLen = length(n);
  var outN = select(-normalize(p0), n / max(nLen, 1e-6), nLen > 1e-6);
  if (dot(outN, -p0) < 0.0) { outN = -outN; }
  return outN;
}

fn llGGX(N: vec3f, V: vec3f, L: vec3f, rough: f32, f0: vec3f) -> vec3f {
  let ndl = max(dot(N, L), 0.0);
  let ndv = max(dot(N, V), 1e-4);
  if (ndl <= 0.0) { return vec3f(0.0); }
  let H = normalize(V + L);
  let ndh = max(dot(N, H), 0.0);
  let vdh = max(dot(V, H), 0.0);
  let a = max(rough * rough, 0.006);
  let a2 = a * a;
  let denom = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / max(LL_PI * denom * denom, 1e-5);
  let k = (rough + 1.0) * (rough + 1.0) * 0.125;
  let gV = ndv / (ndv * (1.0 - k) + k);
  let gL = ndl / (ndl * (1.0 - k) + k);
  let f = pow(1.0 - vdh, 5.0);
  let Fterm = f0 + (vec3f(1.0) - f0) * f;
  return Fterm * (D * gV * gL / max(4.0 * ndv * ndl, 1e-4));
}

fn llWaterNormal(world: vec3f, baseN: vec3f, t: f32) -> vec3f {
  let p = world.xz;
  let wSpeed = clamp(F.windP[0].z, 1.0, 16.0);
  let wLen = length(F.windP[0].xy);
  let wDir = select(vec2f(0.7, 0.7), F.windP[0].xy / max(wLen, 1e-4), wLen > 1e-4);
  let wPerp = vec2f(-wDir.y, wDir.x);
  let u1 = dot(p, wDir) * 0.55 - t * (0.95 + wSpeed * 0.08);
  let v1 = dot(p, wPerp) * 0.42 + t * 0.35;
  let u2 = dot(p, wDir * 0.8 + wPerp * 0.6) * 1.45 - t * (1.65 + wSpeed * 0.12);
  let v2 = dot(p, -wDir * 0.55 + wPerp * 0.83) * 2.10 + t * 1.35;
  let u3 = (p.x * 3.8 + p.y * 2.9) - t * 2.4;
  let v3 = (p.x * -2.6 + p.y * 4.3) + t * 2.1;
  let amp = 0.075 + 0.008 * wSpeed;
  let sx = (cos(u1) * 0.45 + cos(u2) * 0.35 + cos(u3) * 0.22) * amp;
  let sz = (cos(v1) * 0.40 + cos(v2) * 0.32 + cos(v3) * 0.20) * amp;
  return normalize(baseN + vec3f(sx, 0.0, sz));
}

fn llLocalShadow(worldRel: vec3f, lightRel: vec3f, N: vec3f, dims: vec2i, jitter: f32) -> f32 {
  let camDist = length(worldRel);
  let start = worldRel + N * (0.10 + 0.012 * camDist);
  let ray = lightRel - start;
  let dist = length(ray);
  let maxDist = min(dist - 0.35, 16.0);
  if (maxDist <= 0.25) { return 1.0; }
  let dir = ray / max(dist, 1e-4);
  var occ = 0.0;
  for (var s = 0u; s < 4u; s++) {
    let f = (f32(s) + 0.45 + 0.20 * jitter) / 4.0;
    let p = start + dir * (maxDist * f * f);
    let proj = llProjectUVZ(p);
    if (proj.z <= 0.08 || proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998) { break; }
    let spx = vec2i(clamp(floor(proj.xy * vec2f(dims)), vec2f(0.0), vec2f(dims - vec2i(1))));
    let sd = llLoadFastDepth(spx, dims);
    if (sd > 1e-6) {
      let sz = llDepthToLinear(sd);
      let diff = proj.z - sz;
      let bias = 0.10 + 0.025 * proj.z;
      if (diff > bias && diff < 3.6) {
        let hit = smoothstep(bias, bias + 0.42, diff) * (1.0 - smoothstep(2.0, 3.6, diff));
        occ = max(occ, hit);
      }
    }
  }
  return 1.0 - occ * 0.58;
}

fn llWaterShadow(worldRel: vec3f, lightRel: vec3f, z0: f32, waterY: f32, dims: vec2i, jitter: f32) -> f32 {
  let start = worldRel + vec3f(0.0, 0.14, 0.0);
  let ray = lightRel - start;
  let dist = length(ray);
  if (dist <= 0.45) { return 1.0; }
  let vzL = dot(lightRel, F.camFwd.xyz);
  let minDepthGate = min(z0, max(vzL, 0.0)) - 14.0;
  let maxThick = clamp(dist * 0.65, 10.0, 26.0);
  var occ = 0.0;
  for (var s = 0u; s < 6u; s++) {
    let f = (f32(s) + 0.30 + 0.35 * jitter) / 6.0;
    let p = start + ray * f;
    let proj = llProjectUVZ(p);
    if (proj.z <= 0.15 || proj.x <= 0.002 || proj.x >= 0.998 || proj.y <= 0.002 || proj.y >= 0.998) { continue; }
    let spx = vec2i(clamp(floor(proj.xy * vec2f(dims)), vec2f(0.0), vec2f(dims - vec2i(1))));
    let sd = llLoadFastDepth(spx, dims);
    if (sd > 1e-6) {
      let sz = llDepthToLinear(sd);
      if (sz < minDepthGate) { continue; }
      let hitY = F.camPos.y + (llViewRay(proj.xy) * sz).y;
      if (hitY <= waterY + 0.45) { continue; }
      let diff = proj.z - sz;
      let bias = 0.12 + 0.022 * proj.z;
      if (diff > bias && diff < maxThick) {
        let hit = smoothstep(bias, bias + 0.35, diff) * (1.0 - smoothstep(maxThick * 0.72, maxThick, diff));
        occ = max(occ, hit);
        if (occ > 0.98) { return 0.0; }
      }
    }
  }
  return 1.0 - occ;
}

struct LocalLightVSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> LocalLightVSOut {
  let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[vi];
  var out: LocalLightVSOut;
  out.pos = vec4f(p, 0.0, 1.0);
  out.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

@fragment
fn fs(in: LocalLightVSOut) -> @location(0) vec4f {
  let dims = vec2i(i32(LLP.dims.x), i32(LLP.dims.y));
  let px = clamp(vec2i(floor(in.pos.xy)), vec2i(0), dims - vec2i(1));
  let tx = u32(px.x) / LL_TILE_SIZE;
  let ty = u32(px.y) / LL_TILE_SIZE;
  let tileId = ty * LLP.dims.z + tx;
  let count = min(llTileCounts[tileId], LL_PER_TILE);
  if (count == 0u) { return vec4f(0.0); }

  let d0 = llLoadFrontDepth(px, dims);
  let isSky = d0 <= 1e-6;
  let z0 = select(llDepthToLinear(d0), 60000.0, isSky);
  let rayVec = llViewRay(in.uv);
  let rayLen = max(length(rayVec), 1e-5);
  let rayDir = rayVec / rayLen;
  let rayT = select(rayLen * z0, 60000.0, isSky);

  var worldRel = vec3f(0.0);
  var world = vec3f(0.0);
  var N = vec3f(0.0, 1.0, 0.0);
  var V = -rayDir;
  var albedoEst = vec3f(0.18);
  var isWater = 0.0;
  var surfRough = 0.62;
  var surfCov = 1.0;

  if (!isSky) {
    surfCov = llSampleCoverage(px, dims, d0);
    worldRel = rayVec * z0;
    world = F.camPos.xyz + worldRel;
    N = llReconstructNormal(px, dims, d0, worldRel);
    V = normalize(-worldRel);

    let hdrPrev = max(textureLoad(llHdrCopy, px, 0).rgb, vec3f(0.0));
    let ambRef = max(LLP.cfg.z, 0.00025);
    let hdrLuma = dot(hdrPrev, vec3f(0.2126, 0.7152, 0.0722));
    let rawAlb = hdrPrev / ambRef;
    let maxC = max(rawAlb.r, max(rawAlb.g, rawAlb.b));
    let normAlb = select(rawAlb, rawAlb * (0.50 / maxC), maxC > 0.50);
    let chromaValid = smoothstep(0.00004, 0.00035, hdrLuma);
    albedoEst = clamp(mix(vec3f(0.15, 0.14, 0.125), normAlb, chromaValid), vec3f(0.035), vec3f(0.50));

    let waterY = LLP.cfg.y;
    let nearWaterY = 1.0 - smoothstep(0.55, 1.45, abs(world.y - waterY));
    let flatUp = smoothstep(0.76, 0.94, N.y);
    isWater = nearWaterY * flatUp;

    let rainWet = clamp(F.reserved.x, 0.0, 1.0);
    surfRough = mix(0.62, 0.16, rainWet * smoothstep(0.45, 0.88, N.y));
  }

  let t = F.camPos.w;
  let jitter = llIgn(in.pos.xy);
  let base = tileId * LL_PER_TILE;
  var accum = vec3f(0.0);

  for (var k = 0u; k < count; k++) {
    let idx = llTileIndices[base + k];
    let L = llLights[idx];
    let pos = L.posRadius.xyz;
    let R = L.posRadius.w;
    let kind = u32(floor(L.colorKind.w + 1e-4));
    let phase = fract(L.colorKind.w);
    let flick = llFlicker(kind, phase, t);
    let lCol = L.colorKind.rgb * flick;

    // 1. Depth-occluded incandescent lantern/brazier/muzzle-flash flame core + windowed coastal mist halo.
    // Window reaches exact 0 at rHalo (matching localLightsCull) so tile boundaries never clip.
    if (kind != 3u) {
      let toL = pos - F.camPos.xyz;
      let tProj = dot(toL, rayDir);
      if (tProj > 0.25 && tProj < rayT + 0.35) {
        let dPerp = length(toL - rayDir * tProj);
        let rHalo = min(R * 0.16, select(1.8, 3.2, kind == 2u));
        if (dPerp < rHalo) {
          let hw = clamp(1.0 - dPerp / rHalo, 0.0, 1.0);
          let hWin = hw * hw;
          let coreR = select(0.15, select(0.20, 0.34, kind == 2u), kind >= 1u);
          let haloR = select(0.62, select(0.85, 1.20, kind == 2u), kind >= 1u);
          let distFade = 1.0 - smoothstep(180.0, 360.0, tProj);
          let core = exp(-(dPerp * dPerp) / (coreR * coreR)) * select(0.095, 0.085, kind == 2u) * hWin;
          let halo = exp(-dPerp / haloR) * (0.0038 + 0.0022 * clamp(F.atmo.x * 0.25 + F.reserved.x, 0.0, 1.5)) * hWin;
          accum += lCol * (core * vec3f(1.22, 1.08, 0.88) + halo) * distFade;
        }
      }
    }

    if (!isSky) {
      let delta = pos - world;
      let d2 = dot(delta, delta);

      // 2. Solid surface tiled diffuse + GGX specular + screen-space occlusion shadows.
      if (d2 < R * R && isWater < 0.96 && surfCov > 0.01) {
        let d = sqrt(max(d2, 1e-4));
        let lDir = delta / d;
        let rawDot = dot(N, lDir);
        let ndl = max(rawDot, 0.0);
        // Soft diffused oil-lamp wrap on deck binnacles & lanterns prevents stark faceted polygons on close crew.
        let softLight = kind == 0u || kind == 3u;
        let wrapNdl = clamp((rawDot + 0.24) / 1.24, 0.0, 1.0);
        let effNdl = select(ndl, mix(ndl, wrapNdl, 0.45), softLight);
        if (effNdl > 0.001) {
          let ratio = d / max(R, 0.5);
          let r2 = ratio * ratio;
          let win = clamp(1.0 - r2 * r2, 0.0, 1.0);
          let softD2 = select(select(1.15, 0.95, kind == 1u), select(0.65, 2.45, kind == 3u), kind >= 2u);
          let atten = (win * win) / (d2 + softD2);
          var vis = 1.0;
          if (d < 22.0 && z0 < 65.0 && kind != 2u) {
            vis = llLocalShadow(worldRel, pos - F.camPos.xyz, N, dims, jitter);
          }
          let nearSpecDamp = smoothstep(1.1, 4.2, z0);
          let diff = albedoEst * (effNdl / LL_PI);
          let spec = llGGX(N, V, lDir, surfRough, vec3f(0.04)) * ndl * (0.85 * nearSpecDamp);
          var contrib = lCol * (atten * vis * (1.0 - isWater) * surfCov) * (diff + spec);
          // Chromatic soft-shoulder cap on non-flash lanterns/binnacles so close crew & sails stay warm gold, never chalk-white.
          if (kind != 2u) {
            let maxC = max(contrib.r, max(contrib.g, contrib.b));
            let limit = select(1.45, 0.72, kind == 3u);
            if (maxC > 1e-4) {
              contrib *= (limit * maxC / (limit + maxC)) / maxC;
            }
          }
          accum += contrib;
        }
      }

      // 3. Shimmering golden water specular ribbons dancing across dark harbor waves & rivers,
      //    occluded by intervening hulls, piers, cliffs, and buildings so hidden lights never bleed through.
      if (isWater > 0.01 && kind != 3u && pos.y > LLP.cfg.y + 0.35 && d2 < 129600.0) {
        let d = sqrt(max(d2, 1e-4));
        let waterVis = select(1.0, llWaterShadow(worldRel, pos - F.camPos.xyz, z0, LLP.cfg.y, dims, jitter), kind != 2u);
        if (waterVis > 0.01) {
          let lDir = delta / d;
          let nW = llWaterNormal(world, N, t);
          let ndvW = max(dot(nW, V), 0.01);
          let fres = 0.02 + 0.98 * pow(1.0 - ndvW, 5.0);
          // Stretched anisotropic wave-glint reflection column aligned along camera-to-light azimuth.
          let horizCam = normalize(vec2f(V.x, V.z) + vec2f(1e-5, 0.0));
          let horizL = normalize(vec2f(-lDir.x, -lDir.z) + vec2f(1e-5, 0.0));
          let azDiff = 1.0 - clamp(dot(horizCam, horizL), -1.0, 1.0);
          let Hw = normalize(V + lDir);
          let slopeX = dot(Hw, vec3f(-horizCam.y, 0.0, horizCam.x));
          let slopeZ = dot(Hw, vec3f(horizCam.x, 0.0, horizCam.y));
          let nSlopeX = dot(nW, vec3f(-horizCam.y, 0.0, horizCam.x));
          let nSlopeZ = dot(nW, vec3f(horizCam.x, 0.0, horizCam.y));
          let dx = (slopeX - nSlopeX) / 0.052;
          let dz = (slopeZ - nSlopeZ) / 0.22;
          let glint = exp(-0.5 * (dx * dx + dz * dz));
          let crisp = llGGX(nW, V, lDir, 0.085, vec3f(0.03)) * max(dot(nW, lDir), 0.0) * 0.30;
          let ribbonAtten = (1.0 - smoothstep(180.0, 355.0, d)) / (2.6 + 0.0042 * d2);
          let azGate = exp(-azDiff * 18.0);
          let waterCol = lCol * (ribbonAtten * fres * waterVis) * (glint * 0.11 * azGate + crisp * 0.15) * isWater;
          accum += waterCol;
        }
      }
    }
  }

  return vec4f(saneHDR(accum * LLP.cfg.w), 1.0);
}
`;
}
