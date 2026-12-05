// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 6: Motion-Vector Temporal Anti-Aliasing (TAA / TSR) with 8-sample Halton(2,3) jitter,
// 5-tap Catmull-Rom bicubic history sampling, Karis-weighted YCoCg 3x3 variance clipping,
// closest-depth silhouette reprojection, and FidelityFX RCAS contrast-adaptive sharpening.
import { FRAME_WGSL, SANE_HDR } from './common.js';

const TAA_COMMON = /* wgsl */ `
const TAA_NEAR_Z: f32 = 0.05;

struct TAAParams {
  prevViewProj: mat4x4f, // unjittered previous-frame viewProj relative to prevCamPos
  prevCamPos: vec4f,     // xyz = previous camera world pos, w = historyValid (0 or 1)
  dims: vec4f,           // x = width, y = height, z = 1/width, w = 1/height
  tuning: vec4f,         // x = staticAlpha, y = motionAlpha, z = rcasSharpness, w = enabled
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
    ? `fn taaLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(taaDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}
fn taaLoadFastDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(taaDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`
    : `fn taaLoadFrontDepth(px: vec2i, dims: vec2i) -> f32 {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  var d = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    d = max(d, textureLoad(taaDepth, c, s));
  }
  return d;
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

${loadDepth}

fn taaViewRay(uv: vec2f) -> vec3f {
  let ndc = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return F.camFwd.xyz + ndc.x * F.camRight.xyz + ndc.y * F.camUp.xyz;
}

// 5-tap Catmull-Rom bicubic history lookup (Jimenez / Filmic SMAA): razor sharp during slow camera motion.
fn taaSampleHistory(uv: vec2f) -> vec3f {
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

  let s0 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc0.y), 0.0).rgb * (w12.x * w0.y);
  let s1 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc0.x, tc12.y), 0.0).rgb * (w0.x * w12.y);
  let s2 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc12.y), 0.0).rgb * (w12.x * w12.y);
  let s3 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc3.x, tc12.y), 0.0).rgb * (w3.x * w12.y);
  let s4 = textureSampleLevel(taaPrev, taaSamp, vec2f(tc12.x, tc3.y), 0.0).rgb * (w12.x * w3.y);
  let wSum = (w12.x * w0.y) + (w0.x * w12.y) + (w12.x * w12.y) + (w3.x * w12.y) + (w12.x * w3.y);
  return max(saneHDR((s0 + s1 + s2 + s3 + s4) / max(wSum, 1e-4)), vec3f(0.0));
}

@compute @workgroup_size(8, 8, 1)
fn taaResolve(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(i32(TP.dims.x), i32(TP.dims.y));
  if (i32(gid.x) >= dims.x || i32(gid.y) >= dims.y) { return; }
  let px = vec2i(gid.xy);
  let currRaw = saneHDR(textureLoad(taaCurr, px, 0).rgb);

  if (TP.prevCamPos.w < 0.5 || TP.tuning.w < 0.5) {
    textureStore(taaOut, px, vec4f(currRaw, 1.0));
    return;
  }

  // Closest-depth 3x3 dilation so moving foreground edges (shrouds, masts, crew) carry crisp velocity.
  var bestD = taaLoadFrontDepth(px, dims);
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
  if (bestD > 1e-6) {
    let linearZ = TAA_NEAR_Z / bestD;
    let worldPos = F.camPos.xyz + taaViewRay(bestUV) * linearZ;
    prevClip = TP.prevViewProj * vec4f(worldPos - TP.prevCamPos.xyz, 1.0);
  } else {
    prevClip = TP.prevViewProj * vec4f(normalize(taaViewRay(bestUV)), 0.0);
  }

  if (prevClip.w <= 1e-4) {
    textureStore(taaOut, px, vec4f(currRaw, 1.0));
    return;
  }

  let prevBestUV = vec2f(prevClip.x / prevClip.w * 0.5 + 0.5, 0.5 - prevClip.y / prevClip.w * 0.5);
  let velocity = prevBestUV - bestUV;
  let prevUV = uv + velocity;

  if (prevUV.x < 0.0 || prevUV.x > 1.0 || prevUV.y < 0.0 || prevUV.y > 1.0) {
    textureStore(taaOut, px, vec4f(currRaw, 1.0));
    return;
  }

  // Gather 3x3 current neighborhood statistics in Karis-weighted YCoCg space.
  let currTM = taaTonemap(currRaw);
  let currYCC = taaRgbToYCoCg(currTM);
  var m1 = vec3f(0.0);
  var m2 = vec3f(0.0);
  var minYCC = currYCC;
  var maxYCC = currYCC;
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let q = clamp(px + vec2i(ox, oy), vec2i(0), dims - vec2i(1));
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

  let velPx = length(velocity * TP.dims.xy);
  // Tighter variance box during motion prevents ghosting trails on moving waves, ships, and crew.
  let gamma = mix(1.12, 0.72, smoothstep(0.35, 4.5, velPx));
  let boxMin = max(minYCC, m1 - gamma * sigma);
  let boxMax = min(maxYCC, m1 + gamma * sigma);

  let histRaw = taaSampleHistory(prevUV);
  let histTM = taaTonemap(histRaw);
  let histYCC = taaRgbToYCoCg(histTM);
  let clippedYCC = taaClipAABB(boxMin, boxMax, currYCC, histYCC);
  let clippedTM = max(taaYCoCgToRgb(clippedYCC), vec3f(0.0));

  let lumaDiff = abs(currYCC.x - clippedYCC.x) / max(max(currYCC.x, clippedYCC.x), 0.12);
  let motionT = clamp(smoothstep(0.25, 6.0, velPx) + lumaDiff * 0.35, 0.0, 1.0);
  let alpha = clamp(mix(TP.tuning.x, TP.tuning.y, motionT), 0.05, 0.95);

  let resolvedTM = mix(clippedTM, currTM, alpha);
  let resolvedHDR = taaInvTonemap(resolvedTM);
  textureStore(taaOut, px, vec4f(resolvedHDR, 1.0));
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
