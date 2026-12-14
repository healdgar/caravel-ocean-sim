// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 6: Motion-Vector Temporal Anti-Aliasing (TAA / TSR) with 8-sample Halton(2,3) jitter,
// 5-tap Catmull-Rom bicubic history sampling, Karis-weighted YCoCg 3x3 variance clipping,
// closest-depth silhouette reprojection, and FidelityFX RCAS contrast-adaptive sharpening.
import { FRAME_WGSL, SANE_HDR } from './common.js';

export const TAA_MAX_VESSELS = 16;

const TAA_COMMON = /* wgsl */ `
const TAA_NEAR_Z: f32 = 0.05;

struct TAAParams {
  prevViewProj: mat4x4f, // unjittered previous-frame viewProj relative to prevCamPos
  prevCamPos: vec4f,     // xyz = previous camera world pos, w = historyValid (0 or 1)
  dims: vec4f,           // x = width, y = height, z = 1/width, w = 1/height
  tuning: vec4f,         // x = staticAlpha, y = motionAlpha, z = rcasSharpness, w = enabled
};

struct TAAVessel {
  currOrigin: vec4f, // xyz = current world origin, w = hull half-beam
  currRight: vec4f,  // xyz = current unit right,   w = hull half-length
  currUp: vec4f,     // xyz = current unit up,      w = rig top height
  currFwd: vec4f,    // xyz = current unit forward, w = deck split height
  prevOrigin: vec4f, // xyz = previous world origin, w = rig half-beam (yards)
  prevRight: vec4f,  // xyz = previous unit right,   w = rig aft reach
  prevUp: vec4f,     // xyz = previous unit up,      w = rig forward reach (bowsprit)
  prevFwd: vec4f,    // xyz = previous unit forward, w = hull draft
};

struct TAAMotion {
  counts: vec4u,
  vessels: array<TAAVessel, ${TAA_MAX_VESSELS}>,
};

fn taaLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn taaTonemap(c: vec3f) -> vec3f {
  let s = saneHDR(c);
  return s / (1.0 + taaLuma(s));
}

fn taaInvTonemap(c: vec3f) -> vec3f {
  let clamped = max(c, vec3f(0.0));
  return saneHDR(clamped / max(1.0 - taaLuma(clamped), 1e-4));
}

fn taaRgbToYCoCg(c: vec3f) -> vec3f {
  return vec3f(
    0.25 * c.r + 0.5 * c.g + 0.25 * c.b,
    0.5 * c.r - 0.5 * c.b,
    -0.25 * c.r + 0.5 * c.g - 0.25 * c.b
  );
}

fn taaYCoCgToRgb(ycc: vec3f) -> vec3f {
  let tmp = ycc.x - ycc.z;
  return vec3f(tmp + ycc.y, ycc.x + ycc.z, tmp - ycc.y);
}

// Smooth ray-to-AABB clip in YCoCg space (preserves chromaticity better than component-wise clamp).
fn taaClipAABB(aabbMin: vec3f, aabbMax: vec3f, curr: vec3f, hist: vec3f) -> vec3f {
  let center = 0.5 * (aabbMax + aabbMin);
  let extents = max(0.5 * (aabbMax - aabbMin), vec3f(1e-5));
  let offset = hist - center;
  let units = abs(offset / extents);
  let maxUnit = max(units.x, max(units.y, units.z));
  if (maxUnit > 1.0) {
    return center + offset / maxUnit;
  }
  return hist;
}
`;

export function createTAAResolveWGSL({ samples = 4 } = {}) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const loadDepth = sampleCount === 1
    ? `fn taaLoadDepthRange(px: vec2i, dims: vec2i) -> vec2f {
  let d = textureLoad(taaDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
  return vec2f(d, d);
}
fn taaLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(taaDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`
    : `fn taaLoadDepthRange(px: vec2i, dims: vec2i) -> vec2f {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  var dMax = 0.0;
  var dMin = 1.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    let ds = textureLoad(taaDepth, c, s);
    dMax = max(dMax, ds);
    dMin = min(dMin, ds);
  }
  return vec2f(dMax, dMin);
}
fn taaLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(taaDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`;

  return FRAME_WGSL + SANE_HDR + TAA_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> TP: TAAParams;
@group(0) @binding(2) var taaCurr: texture_2d<f32>;
@group(0) @binding(3) var taaPrev: texture_2d<f32>;
@group(0) @binding(4) var taaDepth: ${depthType};
@group(0) @binding(5) var taaSamp: sampler;
@group(0) @binding(6) var taaOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var taaPrevDepth: texture_2d<f32>;
@group(0) @binding(8) var taaCurrDepthOut: texture_storage_2d<r32float, write>;
@group(0) @binding(9) var<uniform> TM: TAAMotion;

${loadDepth}

fn taaViewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return F.camFwd.xyz + ndc.x * F.camRight.xyz + ndc.y * F.camUp.xyz;
}

// Reproject a current-frame world point back through the matching moving vessel's previous GPU rigid frame.
fn taaPrevWorld(worldPos: vec3f) -> vec4f {
  let count = min(TM.counts.x, ${TAA_MAX_VESSELS}u);
  for (var i = 0u; i < count; i++) {
    let v = TM.vessels[i];
    let d = worldPos - v.currOrigin.xyz;
    let lx = dot(d, v.currRight.xyz);
    let ly = dot(d, v.currUp.xyz);
    let lz = dot(d, v.currFwd.xyz);
    let inHull = abs(lx) <= v.currOrigin.w && abs(lz) <= v.currRight.w && ly >= -v.prevFwd.w && ly <= v.currFwd.w;
    let inRig = ly > max(1.6, v.currFwd.w * 0.35) && ly <= v.currUp.w && abs(lx) <= v.prevOrigin.w && lz >= -v.prevRight.w && lz <= v.prevUp.w;
    if (inHull || inRig) {
      let prevPos = v.prevOrigin.xyz + v.prevRight.xyz * lx + v.prevUp.xyz * ly + v.prevFwd.xyz * lz;
      return vec4f(prevPos, 1.0);
    }
  }
  return vec4f(worldPos, 0.0);
}

// 5-tap Catmull-Rom bicubic history lookup (Jimenez / Filmic SMAA): razor sharp during slow camera motion.
// Alpha carries previous MSAA front-to-back depth spread in [0, 1] at zero extra texture fetch cost.
fn taaSampleHistory(uv: vec2f) -> vec4f {
  let texSize = TP.dims.xy;
  let invSize = TP.dims.zw;
  let pos = uv * texSize;
  let center = floor(pos - 0.5) + 0.5;
  let f = pos - center;
  let f2 = f * f;
  let f3 = f2 * f;

  let w0 = f2 - 0.5 * (f3 + f);
  let w1 = 1.5 * f3 - 2.5 * f2 + 1.0;
  let w3 = 0.5 * (f3 - f2);
  let w2 = 1.0 - w0 - w1 - w3;

  let w12 = w1 + w2;
  let offset12 = w2 / max(w12, vec2f(1e-5));

  let tc0 = clamp((center - 1.0) * invSize, invSize * 0.5, vec2f(1.0) - invSize * 0.5);
  let tc3 = clamp((center + 2.0) * invSize, invSize * 0.5, vec2f(1.0) - invSize * 0.5);
  let tc12 = clamp((center + offset12) * invSize, invSize * 0.5, vec2f(1.0) - invSize * 0.5);

  let t0 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc0.y), 0.0);
  let t1 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc0.x, tc12.y), 0.0);
  let t2 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc12.y), 0.0);
  let t3 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc3.x, tc12.y), 0.0);
  let t4 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc3.y), 0.0);
  let s0 = t0.rgb * (w12.x * w0.y);
  let s1 = t1.rgb * (w0.x * w12.y);
  let s2 = t2.rgb * (w12.x * w12.y);
  let s3 = t3.rgb * (w3.x * w12.y);
  let s4 = t4.rgb * (w12.x * w3.y);
  let wSum = (w12.x * w0.y) + (w0.x * w12.y) + (w12.x * w12.y) + (w3.x * w12.y) + (w12.x * w3.y);
  let col = max(saneHDR((s0 + s1 + s2 + s3 + s4) / max(wSum, 1e-4)), vec3f(0.0));
  return vec4f(col, clamp(t2.a, 0.0, 1.0));
}

@compute @workgroup_size(8, 8, 1)
fn taaResolve(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(i32(TP.dims.x), i32(TP.dims.y));
  if (i32(gid.x) >= dims.x || i32(gid.y) >= dims.y) { return; }
  let px = vec2i(gid.xy);
  let currRaw = saneHDR(textureLoad(taaCurr, px, 0).rgb);
  let depthRange = taaLoadDepthRange(px, dims);
  let currFrontD = depthRange.x;
  let currSpread = select(0.0, clamp((depthRange.x - depthRange.y) / max(depthRange.x, 1e-5), 0.0, 1.0), currFrontD > 1e-6);
  // Always persist current front reverse-Z for next frame's depth-mismatch disocclusion check.
  textureStore(taaCurrDepthOut, px, vec4f(currFrontD, 0.0, 0.0, 0.0));

  if (TP.prevCamPos.w < 0.5 || TP.tuning.w < 0.5) {
    textureStore(taaOut, px, vec4f(currRaw, currSpread));
    return;
  }

  // Closest-depth 3x3 dilation so moving foreground edges (shrouds, masts, crew) carry crisp velocity.
  var bestD = currFrontD;
  var bestPx = px;
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      if (ox == 0 && oy == 0) { continue; }
      let q = clamp(px + vec2i(ox, oy), vec2i(0), dims - vec2i(1));
      let d = taaLoadFastDepth(q, dims);
      if (d > bestD) {
        bestD = d;
        bestPx = q;
      }
    }
  }

  let uv = (vec2f(px) + 0.5) * TP.dims.zw;
  let bestUV = (vec2f(bestPx) + 0.5) * TP.dims.zw;
  var prevClip: vec4f;
  var bestOnVessel = 0.0;
  if (bestD > 1e-6) {
    let linearZ = TAA_NEAR_Z / bestD;
    let worldPos = F.camPos.xyz + taaViewRay(bestUV) * linearZ;
    let mapped = taaPrevWorld(worldPos);
    bestOnVessel = mapped.w;
    prevClip = TP.prevViewProj * vec4f(mapped.xyz - TP.prevCamPos.xyz, 1.0);
  } else {
    prevClip = TP.prevViewProj * vec4f(normalize(taaViewRay(bestUV)), 0.0);
  }

  if (prevClip.w <= 1e-4) {
    textureStore(taaOut, px, vec4f(currRaw, currSpread));
    return;
  }

  let prevBestUV = vec2f(prevClip.x / prevClip.w * 0.5 + 0.5, 0.5 - prevClip.y / prevClip.w * 0.5);
  let velocity = prevBestUV - bestUV;
  let prevUV = uv + velocity;

  if (prevUV.x < 0.0 || prevUV.x > 1.0 || prevUV.y < 0.0 || prevUV.y > 1.0) {
    textureStore(taaOut, px, vec4f(currRaw, currSpread));
    return;
  }

  // Expected previous reverse-Z at px itself (not dilated bestPx) avoids false rejections on stationary silhouettes
  // while catching disocclusions behind moving ships, waving flags, swaying rigging, crew, and breaking crests.
  var expectedPrevRevZ = 0.0;
  if (bestPx.x == px.x && bestPx.y == px.y) {
    expectedPrevRevZ = select(0.0, clamp(prevClip.z / max(prevClip.w, 1e-4), 0.0, 1.0), currFrontD > 1e-6);
  } else if (currFrontD > 1e-6) {
    let selfWorld = F.camPos.xyz + taaViewRay(uv) * (TAA_NEAR_Z / currFrontD);
    let selfMapped = taaPrevWorld(selfWorld);
    let selfPrevClip = TP.prevViewProj * vec4f(selfMapped.xyz - TP.prevCamPos.xyz, 1.0);
    expectedPrevRevZ = select(0.0, clamp(selfPrevClip.z / max(selfPrevClip.w, 1e-4), 0.0, 1.0), selfPrevClip.w > 1e-4);
  }

  let velPx = length(velocity * TP.dims.xy);
  let maxPx = dims - vec2i(1);
  let pc = clamp(vec2i(floor(prevUV * TP.dims.xy)), vec2i(0), maxPx);
  let pdCenter = textureLoad(taaPrevDepth, pc, 0).r;
  let centerErr = abs(expectedPrevRevZ - pdCenter) / max(max(expectedPrevRevZ, pdCenter), 1e-5);

  let pf = prevUV * TP.dims.xy - vec2f(0.5);
  let p0 = clamp(vec2i(floor(pf)), vec2i(0), maxPx);
  let p1 = min(p0 + vec2i(1, 0), maxPx);
  let p2 = min(p0 + vec2i(0, 1), maxPx);
  let p3 = min(p0 + vec2i(1, 1), maxPx);
  let pd0 = textureLoad(taaPrevDepth, p0, 0).r;
  let pd1 = textureLoad(taaPrevDepth, p1, 0).r;
  let pd2 = textureLoad(taaPrevDepth, p2, 0).r;
  let pd3 = textureLoad(taaPrevDepth, p3, 0).r;
  let e0 = abs(expectedPrevRevZ - pd0) / max(max(expectedPrevRevZ, pd0), 1e-5);
  let e1 = abs(expectedPrevRevZ - pd1) / max(max(expectedPrevRevZ, pd1), 1e-5);
  let e2 = abs(expectedPrevRevZ - pd2) / max(max(expectedPrevRevZ, pd2), 1e-5);
  let e3 = abs(expectedPrevRevZ - pd3) / max(max(expectedPrevRevZ, pd3), 1e-5);
  let minErr4 = min(min(e0, e1), min(e2, e3));

  // Stationary silhouettes tolerate subpixel Halton jitter via 2x2 min error; vacated sky/moving pixels use center error.
  let stationaryBorder = velPx < 0.25 && bestD > 1e-6 && currFrontD <= 1e-6;
  let relDepthErr = select(centerErr, minErr4, stationaryBorder);
  let skyVacated = bestD <= 1e-6 && pdCenter > 1e-6;
  let depthReject = select(smoothstep(0.08, 0.28, relDepthErr), 1.0, skyVacated);

  // Gather 3x3 current neighborhood statistics in Karis-weighted YCoCg space.
  let currTM = taaTonemap(currRaw);
  let currYCC = taaRgbToYCoCg(currTM);
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  var minYCC = currYCC;
  var maxYCC = currYCC;
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let q = clamp(px + vec2i(ox, oy), vec2i(0), maxPx);
      let sYCC = taaRgbToYCoCg(taaTonemap(textureLoad(taaCurr, q, 0).rgb));
      m1 += sYCC;
      m2 += sYCC * sYCC;
      minYCC = min(minYCC, sYCC);
      maxYCC = max(maxYCC, sYCC);
    }
  }
  m1 /= 9.0;
  m2 /= 9.0;
  let sigma = sqrt(max(m2 - m1 * m1, vec3f(0.0)));

  let histSample = taaSampleHistory(prevUV);
  let histRaw = histSample.rgb;
  let prevSpread = histSample.a;
  let histTM = taaTonemap(histRaw);
  let histYCC = taaRgbToYCoCg(histTM);

  // Attenuate history where MSAA depth-spread (subpixel coverage) changes rapidly or edges shift.
  let spreadDelta = abs(currSpread - prevSpread);
  let rawLumaDiff = abs(currYCC.x - histYCC.x) / max(max(currYCC.x, histYCC.x), 0.08);
  let covReject = clamp(
    max(
      smoothstep(0.14, 0.55, spreadDelta) * smoothstep(0.05, 0.24, rawLumaDiff),
      smoothstep(0.25, 0.75, currSpread) * smoothstep(0.18, 0.45, rawLumaDiff)
    ),
    0.0, 1.0
  );
  let reject = clamp(max(depthReject, covReject * 0.90), 0.0, 1.0);

  // Tighter variance box during motion or depth/coverage rejection prevents ghosting trails on moving waves, ships, and crew.
  var gamma = mix(1.12, 0.68, smoothstep(0.35, 4.5, velPx));
  gamma = mix(gamma, 0.42, reject);
  let boxMin = max(minYCC, m1 - gamma * sigma);
  let boxMax = min(maxYCC, m1 + gamma * sigma);

  let clippedYCC = taaClipAABB(boxMin, boxMax, currYCC, histYCC);
  let clippedTM = max(taaYCoCgToRgb(clippedYCC), vec3f(0.0));

  let lumaDiff = abs(currYCC.x - clippedYCC.x) / max(max(currYCC.x, clippedYCC.x), 0.12);
  let motionT = clamp(smoothstep(0.25, 6.0, velPx) + lumaDiff * 0.35 + bestOnVessel * smoothstep(0.25, 2.5, velPx) * 0.12, 0.0, 1.0);
  var alpha = clamp(mix(TP.tuning.x, TP.tuning.y, motionT), 0.05, 0.95);
  alpha = clamp(mix(alpha, 0.94, reject), 0.05, 0.96);

  let resolvedTM = mix(clippedTM, currTM, alpha);
  let resolvedHDR = taaInvTonemap(resolvedTM);
  textureStore(taaOut, px, vec4f(resolvedHDR, currSpread));
}
`;
}

export function createTAASharpenWGSL() {
  return SANE_HDR + TAA_COMMON + /* wgsl */ `
@group(0) @binding(0) var<uniform> TP: TAAParams;
@group(0) @binding(1) var rcasIn: texture_2d<f32>;
@group(0) @binding(2) var rcasOut: texture_storage_2d<rgba16float, write>;

// Perceptual FidelityFX RCAS contrast-adaptive sharpening in Karis-weighted space (zero dark-halo ringing!).
@compute @workgroup_size(8, 8, 1)
fn taaSharpen(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(i32(TP.dims.x), i32(TP.dims.y));
  if (i32(gid.x) >= dims.x || i32(gid.y) >= dims.y) { return; }
  let px = vec2i(gid.xy);

  let cRaw = saneHDR(textureLoad(rcasIn, px, 0).rgb);
  let sharp = clamp(TP.tuning.z, 0.0, 1.0);
  if (sharp <= 1e-4) {
    textureStore(rcasOut, px, vec4f(cRaw, 1.0));
    return;
  }

  let nRaw = saneHDR(textureLoad(rcasIn, clamp(px + vec2i(0, -1), vec2i(0), dims - vec2i(1)), 0).rgb);
  let sRaw = saneHDR(textureLoad(rcasIn, clamp(px + vec2i(0,  1), vec2i(0), dims - vec2i(1)), 0).rgb);
  let wRaw = saneHDR(textureLoad(rcasIn, clamp(px + vec2i(-1, 0), vec2i(0), dims - vec2i(1)), 0).rgb);
  let eRaw = saneHDR(textureLoad(rcasIn, clamp(px + vec2i( 1, 0), vec2i(0), dims - vec2i(1)), 0).rgb);

  let c = taaTonemap(cRaw);
  let n = taaTonemap(nRaw);
  let s = taaTonemap(sRaw);
  let w = taaTonemap(wRaw);
  let e = taaTonemap(eRaw);

  let mn = min(min(min(n, s), min(w, e)), c);
  let mx = max(max(max(n, s), max(w, e)), c);

  let mnL = taaLuma(mn);
  let mxL = taaLuma(mx);
  // Bounded negative-lobe RCAS weight: hitMin/hitMax analytically guarantee zero overshoot past [0, 1] without
  // clipping sharpened 1-pixel peaks/troughs back to [mn, mx].
  let hitMin = -mnL / max(4.0 * mxL, 1e-4);
  let hitMax = -(1.0 - mxL) / max(4.0 * (1.0 - mnL), 1e-4);
  let lobe = max(hitMin, hitMax);
  let weight = clamp(lobe, -0.1875, 0.0) * sharp;

  let sharpened = clamp((c + (n + s + w + e) * weight) / max(1.0 + 4.0 * weight, 1e-4), vec3f(0.0), vec3f(0.9995));
  textureStore(rcasOut, px, vec4f(taaInvTonemap(sharpened), 1.0));
}
`;
}
