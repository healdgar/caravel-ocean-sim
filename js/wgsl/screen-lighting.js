// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 1: Compute Ground-Truth Ambient Occlusion (GTAO), upward sky-visibility integration,
// and Screen-Space Sun Contact Shadows with depth-aware separable bilateral denoise and
// full-res bilateral upsample composite onto HDR (zero discard, zero extra full-res HDR target).
import { FRAME_WGSL } from './common.js';

const SCREEN_LIGHT_COMMON = /* wgsl */ `
const SL_NEAR_Z: f32 = 0.05;
const SL_PI: f32 = 3.14159265;
const SL_HALF_PI: f32 = 1.57079633;

struct ScreenLightParams {
  dims: vec4f,    // xy = full (W, H), zw = half (hW, hH)
  tuning: vec4f,  // x = aoStrength, y = contactStrength, z = skyVisStrength, w = enabled
};

fn slIgn(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

fn slViewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return F.camFwd.xyz + ndc.x * F.camRight.xyz + ndc.y * F.camUp.xyz;
}

fn slWorldRel(uv: vec2f, linearZ: f32) -> vec3f {
  return slViewRay(uv) * linearZ;
}

fn slProjectUVZ(relPos: vec3f) -> vec3f {
  let vz = dot(relPos, F.camFwd.xyz);
  let vx = dot(relPos, F.camRight.xyz) / max(dot(F.camRight.xyz, F.camRight.xyz), 1e-6);
  let vy = dot(relPos, F.camUp.xyz) / max(dot(F.camUp.xyz, F.camUp.xyz), 1e-6);
  let invZ = 1.0 / max(vz, 1e-4);
  let ndcX = vx * invZ;
  let ndcY = vy * invZ;
  return vec3f(ndcX * 0.5 + 0.5, 0.5 - ndcY * 0.5, vz);
}
`;

export function createScreenLightingComputeWGSL({ samples = 4 } = {}) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const loadFrontDepth = sampleCount === 1
    ? `fn slLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(sceneDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}
fn slLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(sceneDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`
    : `fn slLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  var d = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    d = max(d, textureLoad(sceneDepth, c, s));
  }
  return d;
}
fn slLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(sceneDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`;

  return FRAME_WGSL + SCREEN_LIGHT_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> SLP: ScreenLightParams;
@group(0) @binding(2) var sceneDepth: ${depthType};
@group(0) @binding(3) var aoOut: texture_storage_2d<rgba16float, write>;

${loadFrontDepth}

fn slDepthToLinear(d: f32) -> f32 {
  return SL_NEAR_Z / max(d, 1e-7);
}

fn slReconstructNormal(px: vec2i, dims: vec2i, d0: f32, p0: vec3f) -> vec3f {
  let dL = slLoadFastDepth(px + vec2i(-2, 0), dims);
  let dR = slLoadFastDepth(px + vec2i( 2, 0), dims);
  let dU = slLoadFastDepth(px + vec2i(0, -2), dims);
  let dD = slLoadFastDepth(px + vec2i(0,  2), dims);
  let z0 = slDepthToLinear(d0);
  let zL = select(1e6, slDepthToLinear(dL), dL > 1e-6);
  let zR = select(1e6, slDepthToLinear(dR), dR > 1e-6);
  let zU = select(1e6, slDepthToLinear(dU), dU > 1e-6);
  let zD = select(1e6, slDepthToLinear(dD), dD > 1e-6);
  let errL = abs(zL - z0);
  let errR = abs(zR - z0);
  let errU = abs(zU - z0);
  let errD = abs(zD - z0);
  let fDims = vec2f(dims);
  let pL = slWorldRel((vec2f(px + vec2i(-2, 0)) + 0.5) / fDims, zL);
  let pR = slWorldRel((vec2f(px + vec2i( 2, 0)) + 0.5) / fDims, zR);
  let pU = slWorldRel((vec2f(px + vec2i(0, -2)) + 0.5) / fDims, zU);
  let pD = slWorldRel((vec2f(px + vec2i(0,  2)) + 0.5) / fDims, zD);
  let maxJump = 0.08 * z0 + 0.10;
  let fbX = F.camRight.xyz * (z0 * 0.004);
  let fbY = -F.camUp.xyz * (z0 * 0.004);
  let rawDx = select(pR - p0, p0 - pL, errL < errR);
  let rawDy = select(pD - p0, p0 - pU, errU < errD);
  let dx = select(fbX, rawDx, min(errL, errR) < maxJump);
  let dy = select(fbY, rawDy, min(errU, errD) < maxJump);
  let n = cross(dy, dx);
  let l2 = dot(n, n);
  if (l2 < 1e-12) { return normalize(-p0); }
  var nw = n * inverseSqrt(l2);
  if (dot(nw, -p0) < 0.0) { nw = -nw; }
  return nw;
}

fn slIntegrateArc(h1: f32, h2: f32, nAng: f32) -> f32 {
  let cosN = cos(nAng);
  let sinN = sin(nAng);
  let a = -cos(2.0 * h1 - nAng) + cosN + 2.0 * h1 * sinN;
  let b = -cos(2.0 * h2 - nAng) + cosN + 2.0 * h2 * sinN;
  return 0.25 * (a + b);
}

@compute @workgroup_size(8, 8)
fn screenLightingAO(@builtin(global_invocation_id) gid: vec3u) {
  let hDims = vec2i(i32(SLP.dims.z), i32(SLP.dims.w));
  if (i32(gid.x) >= hDims.x || i32(gid.y) >= hDims.y) { return; }
  let dims = vec2i(i32(SLP.dims.x), i32(SLP.dims.y));
  let fDims = SLP.dims.xy;
  let px = clamp(vec2i(i32(gid.x) * 2 + 1, i32(gid.y) * 2 + 1), vec2i(0), dims - vec2i(1));
  let d0 = slLoadFrontDepth(px, dims);
  if (d0 <= 1e-6 || SLP.tuning.w < 0.5) {
    textureStore(aoOut, vec2i(gid.xy), vec4f(1.0, 1.0, 1.0, 1e4));
    return;
  }
  let z0 = slDepthToLinear(d0);
  if (z0 > 110.0) {
    textureStore(aoOut, vec2i(gid.xy), vec4f(1.0, 1.0, 1.0, z0));
    return;
  }
  let uv0 = (vec2f(px) + 0.5) / fDims;
  let p0 = slWorldRel(uv0, z0);
  let vDir = normalize(-p0);
  let nWorld = slReconstructNormal(px, dims, d0, p0);

  // Build view-plane tangent basis aligned with camera right/up for horizon slice integration.
  let cR = normalize(F.camRight.xyz);
  let cU = normalize(F.camUp.xyz);
  let projScale = fDims.y / max(2.0 * length(F.camUp.xyz), 1e-4);
  let worldR = mix(1.35, 2.25, smoothstep(8.0, 65.0, z0));
  let screenR = clamp((worldR * projScale) / max(z0, 0.35), 4.0, 30.0);
  let invWorldR = 1.0 / max(worldR, 0.1);
  let distFade = 1.0 - smoothstep(55.0, 105.0, z0);

  // Horizon-Based GTAO: 2 orthogonal slices x 3 steps per side, rotated with static spatial IGN (zero temporal fizz).
  let noiseA = slIgn(vec2f(gid.xy)) * SL_PI;
  let noiseStep = slIgn(vec2f(gid.xy) * 1.43 + vec2f(13.7, 29.1));
  var visSum = 0.0;
  var skySum = 0.0;
  var weightSum = 0.0;

  for (var slice = 0; slice < 2; slice++) {
    let phi = noiseA + f32(slice) * SL_HALF_PI;
    let dir2 = vec2f(cos(phi), sin(phi));
    let sliceDirW = normalize(cR * dir2.x - cU * dir2.y);
    let orthoDir = normalize(sliceDirW - vDir * dot(sliceDirW, vDir));
    let axis = cross(vDir, orthoDir);
    let projN = nWorld - axis * dot(nWorld, axis);
    let projLen = length(projN);
    if (projLen < 1e-4) { continue; }
    let cosN = clamp(dot(projN / projLen, vDir), -1.0, 1.0);
    let signN = select(-1.0, 1.0, dot(projN, orthoDir) >= 0.0);
    let nAng = signN * acos(cosN);

    var maxCos0 = -1.0;
    var maxCos1 = -1.0;
    for (var step = 0; step < 3; step++) {
      let sFrac = (f32(step) + 0.35 + 0.55 * noiseStep) / 3.0;
      let pixOff = dir2 * (sFrac * sFrac * screenR + 1.5);
      // Positive direction along slice
      let qP = px + vec2i(round(pixOff));
      if (qP.x >= 0 && qP.y >= 0 && qP.x < dims.x && qP.y < dims.y) {
        let dP = slLoadFastDepth(qP, dims);
        if (dP > 1e-6) {
          let zP = slDepthToLinear(dP);
          let pP = slWorldRel((vec2f(qP) + 0.5) / fDims, zP);
          let diff = pP - p0;
          let dLen = length(diff);
          if (dLen > 0.02) {
            let falloff = clamp(1.0 - (dLen * invWorldR) * (dLen * invWorldR), 0.0, 1.0);
            let hCos = dot(diff / dLen, vDir);
            let effCos = mix(-1.0, hCos, falloff);
            maxCos0 = max(maxCos0, effCos);
          }
        }
      }
      // Negative direction along slice
      let qN = px - vec2i(round(pixOff));
      if (qN.x >= 0 && qN.y >= 0 && qN.x < dims.x && qN.y < dims.y) {
        let dN = slLoadFastDepth(qN, dims);
        if (dN > 1e-6) {
          let zN = slDepthToLinear(dN);
          let pN = slWorldRel((vec2f(qN) + 0.5) / fDims, zN);
          let diff = pN - p0;
          let dLen = length(diff);
          if (dLen > 0.02) {
            let falloff = clamp(1.0 - (dLen * invWorldR) * (dLen * invWorldR), 0.0, 1.0);
            let hCos = dot(diff / dLen, vDir);
            let effCos = mix(-1.0, hCos, falloff);
            maxCos1 = max(maxCos1, effCos);
          }
        }
      }
    }
    let h1 = clamp(-acos(clamp(maxCos1, -1.0, 1.0)), nAng - SL_HALF_PI, 0.0);
    let h2 = clamp( acos(clamp(maxCos0, -1.0, 1.0)), 0.0, nAng + SL_HALF_PI);
    let unocc = max(slIntegrateArc(nAng - SL_HALF_PI, nAng + SL_HALF_PI, nAng), 0.25);
    visSum += projLen * clamp(slIntegrateArc(h1, h2, nAng), 0.0, unocc);
    // Track zenith sky openness along each slice (narrow alleys narrow h2 - h1 sharply).
    let openArc = clamp((h2 - h1) / SL_PI, 0.0, 1.0);
    skySum += projLen * unocc * openArc;
    weightSum += projLen * unocc;
  }

  let rawAO = select(1.0, clamp(visSum / max(weightSum, 1e-4), 0.0, 1.0), weightSum > 1e-4);
  let rawSkyVis = select(1.0, clamp(skySum / max(weightSum, 1e-4), 0.0, 1.0), weightSum > 1e-4);
  let ao = mix(1.0, rawAO, distFade);
  let skyVis = mix(1.0, rawSkyVis, distFade);

  // Screen-Space Sun Contact Shadows: 8-step reverse-Z raymarch along F.sunDir.xyz for tight sub-10 cm grounding.
  var contactVis = 1.0;
  let sunDir = F.sunDir.xyz;
  let nDotL = dot(nWorld, sunDir);
  if (sunDir.y > 0.03 && nDotL > 0.04 && z0 < 48.0 && SLP.tuning.y > 0.001) {
    let rayLen = mix(0.65, 1.35, smoothstep(4.0, 36.0, z0));
    let jitter = slIgn(vec2f(gid.xy) * 1.91 + vec2f(7.3, 41.9));
    let startPos = p0 + nWorld * (0.018 + 0.0018 * z0);
    var occluded = 0.0;
    for (var s = 0; s < 8; s++) {
      let t = ((f32(s) + 0.35 + 0.55 * jitter) / 8.0) * rayLen;
      let samplePos = startPos + sunDir * t;
      let proj = slProjectUVZ(samplePos);
      if (proj.z <= SL_NEAR_Z || any(proj.xy <= vec2f(0.002)) || any(proj.xy >= vec2f(0.998))) { break; }
      let sPx = vec2i(clamp(proj.xy * fDims, vec2f(0.0), fDims - vec2f(1.0)));
      let sDepth = slLoadFastDepth(sPx, dims);
      if (sDepth > 1e-6) {
        let sceneZ = slDepthToLinear(sDepth);
        let dz = proj.z - sceneZ;
        let thickness = 0.05 + 0.04 * t + 0.003 * z0;
        if (dz > 0.015 + 0.0012 * z0 && dz < thickness) {
          let edgeFade = 1.0 - smoothstep(thickness * 0.65, thickness, dz);
          let distAtten = 1.0 - smoothstep(rayLen * 0.6, rayLen, t);
          occluded = max(occluded, edgeFade * distAtten);
        }
      }
    }
    let contactFade = (1.0 - smoothstep(30.0, 48.0, z0)) * smoothstep(0.03, 0.14, sunDir.y) * smoothstep(0.04, 0.22, nDotL);
    contactVis = 1.0 - occluded * contactFade;
  }

  textureStore(aoOut, vec2i(gid.xy), vec4f(ao, contactVis, skyVis, z0));
}
`;
}

export const SCREEN_LIGHTING_BLUR_WGSL = /* wgsl */ `
struct BlurParams {
  dims: vec4i,    // xy = half dims, zw = axis direction (1,0) or (0,1)
};
@group(0) @binding(0) var<uniform> BP: BlurParams;
@group(0) @binding(1) var srcTex: texture_2d<f32>;
@group(0) @binding(2) var dstTex: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn screenLightingBlur(@builtin(global_invocation_id) gid: vec3u) {
  let pos = vec2i(gid.xy);
  if (pos.x >= BP.dims.x || pos.y >= BP.dims.y) { return; }
  let center = textureLoad(srcTex, pos, 0);
  let z0 = center.a;
  if (z0 > 200.0) {
    textureStore(dstTex, pos, center);
    return;
  }
  let invRange = 1.0 / (0.04 * z0 + 0.05);
  var sum = center.rgb * 0.28;
  var wSum = 0.28;
  let weights = array<f32, 3>(0.22, 0.10, 0.04);
  let stepDir = BP.dims.zw;
  for (var k = 1; k <= 3; k++) {
    let wSpatial = weights[k - 1];
    let pA = clamp(pos + stepDir * k, vec2i(0), BP.dims.xy - vec2i(1));
    let sA = textureLoad(srcTex, pA, 0);
    let wA = wSpatial * exp(-abs(sA.a - z0) * invRange);
    sum += sA.rgb * wA;
    wSum += wA;

    let pB = clamp(pos - stepDir * k, vec2i(0), BP.dims.xy - vec2i(1));
    let sB = textureLoad(srcTex, pB, 0);
    let wB = wSpatial * exp(-abs(sB.a - z0) * invRange);
    sum += sB.rgb * wB;
    wSum += wB;
  }
  textureStore(dstTex, pos, vec4f(sum / max(wSum, 1e-4), z0));
}
`;

export function createScreenLightingApplyWGSL({ samples = 4 } = {}) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const loadFrontDepth = sampleCount === 1
    ? `fn slApplyDepth(px: vec2i, dims: vec2i) -> f32 { return textureLoad(sceneDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0); }`
    : `fn slApplyDepth(px: vec2i, dims: vec2i) -> f32 {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  var d = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) { d = max(d, textureLoad(sceneDepth, c, s)); }
  return d;
}`;

  return FRAME_WGSL + SCREEN_LIGHT_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> SLP: ScreenLightParams;
@group(0) @binding(2) var sceneDepth: ${depthType};
@group(0) @binding(3) var aoBlurTex: texture_2d<f32>;

${loadFrontDepth}

struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VO;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

@fragment fn fs(in: VO) -> @location(0) vec4f {
  if (SLP.tuning.w < 0.5) { return vec4f(1.0); }
  let dims = vec2i(i32(SLP.dims.x), i32(SLP.dims.y));
  let hDims = vec2i(i32(SLP.dims.z), i32(SLP.dims.w));
  let px = vec2i(in.pos.xy);
  let d0 = slApplyDepth(px, dims);
  if (d0 <= 1e-6) { return vec4f(1.0); }
  let z0 = SL_NEAR_Z / max(d0, 1e-7);
  if (z0 > 110.0) { return vec4f(1.0); }

  // Full-resolution depth-guided 2x2 bilateral upsample prevents AO bleeding across silhouettes & ship rigging.
  let hCoord = in.uv * vec2f(hDims) - 0.5;
  let base = vec2i(floor(hCoord));
  let f = fract(hCoord);
  let invRange = 1.0 / (0.045 * z0 + 0.04);
  var accum = vec3f(0.0);
  var wTot = 0.0;
  for (var j = 0; j < 2; j++) {
    let wy = select(1.0 - f.y, f.y, j == 1);
    for (var i = 0; i < 2; i++) {
      let wx = select(1.0 - f.x, f.x, i == 1);
      let sp = clamp(base + vec2i(i, j), vec2i(0), hDims - vec2i(1));
      let tap = textureLoad(aoBlurTex, sp, 0);
      let wz = exp(-abs(tap.a - z0) * invRange);
      let w = wx * wy * wz;
      accum += tap.rgb * w;
      wTot += w;
    }
  }
  let res = select(vec3f(1.0), accum / max(wTot, 1e-5), wTot > 1e-4);
  let ao = clamp(res.x, 0.0, 1.0);
  let contactVis = clamp(res.y, 0.0, 1.0);
  let skyVis = clamp(res.z, 0.0, 1.0);

  // Multi-bounce colored AO: sunlit crevices keep warm stone/wood bounce rather than flat grey,
  // while dusk/night crevices lean subtly cooler; narrow alley sky occlusion adds depth without crushing highlights.
  let dayWarmth = smoothstep(-0.04, 0.22, F.sunDir.y);
  let aoStr = clamp(SLP.tuning.x, 0.0, 1.5);
  let aoShaped = pow(max(ao, 0.04), 1.15 * aoStr);
  let warmBounce = vec3f(
    pow(aoShaped, 0.86),
    pow(aoShaped, 0.98),
    pow(aoShaped, 1.14),
  );
  let coolBounce = vec3f(
    pow(aoShaped, 1.06),
    pow(aoShaped, 1.00),
    pow(aoShaped, 0.92),
  );
  let multiBounce = mix(coolBounce, warmBounce, dayWarmth);
  let aoMod = mix(vec3f(1.0), multiBounce, 0.72);
  // Directional bent-sky visibility: occluded narrow alleys, overhangs & deep reveals cool gently
  // against warm sunlit facades, adding crisp physical GI depth without crushing shadow detail.
  let skyVisT = smoothstep(0.12, 0.84, skyVis);
  let skyStr = clamp(SLP.tuning.z, 0.0, 1.0);
  let alleyDepth = mix(vec3f(0.82, 0.85, 0.90), vec3f(0.80, 0.83, 0.89), dayWarmth);
  let skyMod = mix(vec3f(1.0), mix(alleyDepth, vec3f(1.0), skyVisT), skyStr);
  let contactMod = mix(1.0 - 0.42 * clamp(SLP.tuning.y, 0.0, 1.0) * dayWarmth, 1.0, contactVis);
  let modRGB = clamp(aoMod * skyMod * contactMod, vec3f(0.24), vec3f(1.0));
  return vec4f(modRGB, 1.0);
}
`;
}
