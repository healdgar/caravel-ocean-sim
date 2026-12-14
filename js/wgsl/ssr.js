// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 2: Shared Hierarchical-Z Screen-Space Reflections (SSR) core + synchronized
// luminance-filtered HDR radiance & conservative min-Z pyramid packed into `waterCopy` (rgba16float).
// Uses ONE texture slot (`waterCopy`: .rgb = roughness-cone HDR, .a = min linear depth) plus the existing
// `continuumHiZ` uniform so Ocean (16/16), Inland Water (12/16), and Wet Terrain (13/16) stay strictly
// within WebGPU's <= 16 sampled-texture ceiling with zero discard and zero non-uniform derivatives.
import { SANE_HDR } from './common.js';

export function createWaterFilterHiZMip0WGSL({ samples = 4 } = {}) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const loadFront = sampleCount === 1
    ? `fn waterFilterFrontDepth(p: vec2i) -> f32 {
  return textureLoad(mainDepth, p, 0);
}`
    : `fn waterFilterFrontDepth(p: vec2i) -> f32 {
  var d = 0.0;
  for (var s = 0; s < ${sampleCount}; s++) {
    d = max(d, textureLoad(mainDepth, p, s));
  }
  return d;
}`;
  return SANE_HDR + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var mainDepth: ${depthType};
@group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;

${loadFront}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let extent = vec2i(textureDimensions(src)) - 1;
  let dExtent = vec2i(textureDimensions(mainDepth)) - 1;
  let base = vec2i(id.xy) * 2;
  let p0 = min(base, extent);
  let p1 = min(base + vec2i(1, 0), extent);
  let p2 = min(base + vec2i(0, 1), extent);
  let p3 = min(base + vec2i(1, 1), extent);
  let a = min(saneHDR(textureLoad(src, p0, 0).rgb), vec3f(6.0e4));
  let b = min(saneHDR(textureLoad(src, p1, 0).rgb), vec3f(6.0e4));
  let c = min(saneHDR(textureLoad(src, p2, 0).rgb), vec3f(6.0e4));
  let d = min(saneHDR(textureLoad(src, p3, 0).rgb), vec3f(6.0e4));

  // Derive nearest reverse-Z directly from the same 2x2 MSAA footprint as reflection color
  // so thin poles, masts, yards, and rigging against sky keep solid depth hits instead of
  // collapsing to sky under the conservative farthest-depth occlusion Hi-Z pyramid.
  let d0 = waterFilterFrontDepth(min(base, dExtent));
  let d1 = waterFilterFrontDepth(min(base + vec2i(1, 0), dExtent));
  let d2 = waterFilterFrontDepth(min(base + vec2i(0, 1), dExtent));
  let d3 = waterFilterFrontDepth(min(base + vec2i(1, 1), dExtent));
  let pixRevZ = vec4f(d0, d1, d2, d3);
  let revZ = max(max(d0, d1), max(d2, d3));

  var weights = 1.0 / (vec4f(
    dot(a, vec3f(0.2126, 0.7152, 0.0722)),
    dot(b, vec3f(0.2126, 0.7152, 0.0722)),
    dot(c, vec3f(0.2126, 0.7152, 0.0722)),
    dot(d, vec3f(0.2126, 0.7152, 0.0722)),
  ) * 0.03 + 1.0);
  // Keep color consistent with the nearest surface stored in alpha when a thin silhouette shares a 2x2 cell with sky.
  if (revZ > 1e-6) {
    weights *= select(vec4f(0.18), vec4f(1.0), pixRevZ >= vec4f(revZ * 0.6));
  }
  let color = saneHDR((a * weights.x + b * weights.y + c * weights.z + d * weights.w) / dot(weights, vec4f(1.0)));

  let linZ = select(60000.0, clamp(0.05 / max(revZ, 1e-6), 0.05, 60000.0), revZ > 1e-6);
  textureStore(dst, vec2i(id.xy), vec4f(color, linZ));
}
`;
}

export const WATER_FILTER_HIZ_MIP0 = createWaterFilterHiZMip0WGSL({ samples: 4 });

export const WATER_FILTER_HIZ_MIP = SANE_HDR + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (any(id.xy >= size)) { return; }
  let extent = vec2i(textureDimensions(src)) - 1;
  let base = vec2i(id.xy) * 2;
  let ta = textureLoad(src, min(base, extent), 0);
  let tb = textureLoad(src, min(base + vec2i(1, 0), extent), 0);
  let tc = textureLoad(src, min(base + vec2i(0, 1), extent), 0);
  let td = textureLoad(src, min(base + vec2i(1, 1), extent), 0);
  let a = min(saneHDR(ta.rgb), vec3f(6.0e4));
  let b = min(saneHDR(tb.rgb), vec3f(6.0e4));
  let c = min(saneHDR(tc.rgb), vec3f(6.0e4));
  let d = min(saneHDR(td.rgb), vec3f(6.0e4));
  let weights = 1.0 / (vec4f(
    dot(a, vec3f(0.2126, 0.7152, 0.0722)),
    dot(b, vec3f(0.2126, 0.7152, 0.0722)),
    dot(c, vec3f(0.2126, 0.7152, 0.0722)),
    dot(d, vec3f(0.2126, 0.7152, 0.0722)),
  ) * 0.03 + 1.0);
  let color = saneHDR((a * weights.x + b * weights.y + c * weights.z + d * weights.w) / dot(weights, vec4f(1.0)));
  // Conservative nearest linear Z builds a true Hi-Z min-depth hierarchy inside alpha.
  let minZ = min(min(ta.a, tb.a), min(tc.a, td.a));
  let safeZ = select(60000.0, clamp(minZ, 0.05, 60000.0), minZ == minZ && minZ > 0.0);
  textureStore(dst, vec2i(id.xy), vec4f(color, safeZ));
}
`;

export const SSR_STUB_WGSL = /* wgsl */ `
fn ssrTrace(worldPos: vec3f, nrm: vec3f, V: vec3f, R: vec3f, roughness: f32, pixelPos: vec2f, maxDist: f32) -> vec4f {
  return vec4f(0.0);
}
`;

export function stripSSRWGSL(source) {
  return source.replace(/struct\s+SSRHiZ\s*\{[\s\S]*?return\s+vec4f\(safeCol\s*,\s*conf\)\s*;\s*\}/g, SSR_STUB_WGSL);
}

export function ssrBindingsWGSL(group, texBinding, uniBinding, samplerName = 'sampC', existingTexName = null) {
  const texName = existingTexName || 'ssrSceneTex';
  const texDecl = existingTexName
    ? ''
    : `@group(${group}) @binding(${texBinding}) var ssrSceneTex: texture_2d<f32>;\n`;
  return /* wgsl */ `
struct SSRHiZ {
  camPos: vec4f,   // xyz = prevCamPos, w = valid (1.0 / 0.0)
  camRight: vec4f, // xyz = unit prevRight, w = projX (1 / tanX)
  camUp: vec4f,    // xyz = unit prevUp,    w = projY (1 / tanY)
  camFwd: vec4f,   // xyz = unit prevFwd,   w = nearPlane (0.05)
};
${texDecl}@group(${group}) @binding(${uniBinding}) var<uniform> ssrHiZ: SSRHiZ;

fn ssrIgn(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

fn ssrProject(rel: vec3f) -> vec3f {
  let vz = dot(rel, ssrHiZ.camFwd.xyz);
  let vx = dot(rel, ssrHiZ.camRight.xyz);
  let vy = dot(rel, ssrHiZ.camUp.xyz);
  let invZ = 1.0 / max(vz, 1e-4);
  let ndcX = vx * ssrHiZ.camRight.w * invZ;
  let ndcY = vy * ssrHiZ.camUp.w * invZ;
  return vec3f(ndcX * 0.5 + 0.5, 0.5 - ndcY * 0.5, vz);
}

fn ssrLoadDepth(uv: vec2f, mip: i32) -> f32 {
  let dims = vec2i(textureDimensions(${texName}, mip));
  let px = clamp(vec2i(floor(uv * vec2f(dims))), vec2i(0), dims - vec2i(1));
  return textureLoad(${texName}, px, mip).a;
}

fn ssrTrace(worldPos: vec3f, nrm: vec3f, V: vec3f, R: vec3f, roughness: f32, pixelPos: vec2f, maxDist: f32) -> vec4f {
  if (ssrHiZ.camPos.w < 0.5 || R.y < -0.22 || roughness > 0.56) { return vec4f(0.0); }
  let camJump = F.camPos.xyz - ssrHiZ.camPos.xyz;
  if (dot(camJump, camJump) > 2500.0 || dot(F.camFwd.xyz, ssrHiZ.camFwd.xyz) < 0.65) { return vec4f(0.0); }
  let backFade = smoothstep(-0.72, -0.15, dot(R, F.camFwd.xyz));
  if (backFade <= 0.001) { return vec4f(0.0); }

  let rel0 = worldPos - ssrHiZ.camPos.xyz;
  let eyeDist = length(rel0);
  let nearClip = max(ssrHiZ.camFwd.w, 0.05) + 0.06;
  let p0 = rel0 + nrm * (0.04 + 0.002 * eyeDist) + R * (0.14 + 0.008 * eyeDist);
  var p1 = p0 + R * maxDist;
  let vz0 = dot(p0, ssrHiZ.camFwd.xyz);
  if (vz0 <= nearClip) { return vec4f(0.0); }
  let vz1 = dot(p1, ssrHiZ.camFwd.xyz);
  if (vz1 < nearClip) {
    let clipT = clamp((vz0 - nearClip) / max(vz0 - vz1, 1e-4), 0.0, 1.0);
    p1 = mix(p0, p1, clipT);
  }
  let s0 = ssrProject(p0);
  let s1 = ssrProject(p1);
  if (any(s0.xy <= vec2f(0.001)) || any(s0.xy >= vec2f(0.999))) { return vec4f(0.0); }

  let duv = s1.xy - s0.xy;
  var tEnd = 1.0;
  if (duv.x > 1e-5) { tEnd = min(tEnd, (0.998 - s0.x) / duv.x); }
  else if (duv.x < -1e-5) { tEnd = min(tEnd, (0.002 - s0.x) / duv.x); }
  if (duv.y > 1e-5) { tEnd = min(tEnd, (0.998 - s0.y) / duv.y); }
  else if (duv.y < -1e-5) { tEnd = min(tEnd, (0.002 - s0.y) / duv.y); }
  if (tEnd < 0.012 || length(duv * tEnd) < 0.002) { return vec4f(0.0); }

  let invZ0 = 1.0 / max(s0.z, nearClip);
  let invZ1 = 1.0 / max(s1.z, nearClip);
  let mipCount = textureNumLevels(${texName});
  let maxMip = min(2, max(i32(mipCount) - 1, 0));
  let dt0 = tEnd / 18.0;
  var mip = maxMip;
  var prevT = 0.0;
  var t = dt0 * (0.25 + 0.70 * ssrIgn(pixelPos));
  var hit = false;
  var hitT = 0.0;
  var hitUV = s0.xy;
  var hitSceneZ = 60000.0;

  for (var iter = 0; iter < 24; iter++) {
    if (t > tEnd) { break; }
    let uv = s0.xy + duv * t;
    let rayZ = 1.0 / max(mix(invZ0, invZ1, t), 1e-6);
    let cellZ = ssrLoadDepth(uv, mip);
    let margin = 0.05 + 0.009 * rayZ;
    if (cellZ < 48000.0 && rayZ >= cellZ - margin) {
      if (mip > 0) {
        mip -= 1;
        t = prevT + dt0 * select(1.0, 1.5, mip == 1) * 0.5;
        continue;
      }
      let prevRayZ = 1.0 / max(mix(invZ0, invZ1, prevT), 1e-6);
      let stepSpan = abs(rayZ - prevRayZ);
      let thickness = max(0.70, 0.075 * rayZ + 0.55 * stepSpan);
      let dz = rayZ - cellZ;
      if (dz >= -0.10 && dz <= thickness) {
        // 4-step binary bisection at mip 0 for crisp waterline/pier/mast contact.
        var lo = prevT;
        var hi = t;
        hitT = t;
        hitUV = uv;
        hitSceneZ = cellZ;
        for (var b = 0; b < 4; b++) {
          let mid = 0.5 * (lo + hi);
          let mUV = s0.xy + duv * mid;
          let mRayZ = 1.0 / max(mix(invZ0, invZ1, mid), 1e-6);
          let mSceneZ = ssrLoadDepth(mUV, 0);
          let mDz = mRayZ - mSceneZ;
          if (mSceneZ < 48000.0 && mDz >= -0.06 && mDz <= thickness) {
            hi = mid;
            hitT = mid;
            hitUV = mUV;
            hitSceneZ = mSceneZ;
          } else {
            lo = mid;
          }
        }
        hit = true;
        break;
      }
      prevT = t;
      t += dt0;
    } else {
      prevT = t;
      let stride = dt0 * select(select(1.0, 1.8, mip == 1), 3.0, mip >= 2);
      t += stride;
      if (mip < maxMip && (cellZ >= 48000.0 || rayZ < cellZ - margin * 2.5)) {
        mip += 1;
      }
    }
  }
  if (!hit || hitSceneZ >= 48000.0) { return vec4f(0.0); }

  // Reconstruct 3D hit point in previous-frame world space to reject submerged/below-plane surfaces.
  let ndcH = vec2f(hitUV.x * 2.0 - 1.0, 1.0 - hitUV.y * 2.0);
  let hitRel = (ssrHiZ.camFwd.xyz
    + (ndcH.x / max(ssrHiZ.camRight.w, 1e-4)) * ssrHiZ.camRight.xyz
    + (ndcH.y / max(ssrHiZ.camUp.w, 1e-4)) * ssrHiZ.camUp.xyz) * hitSceneZ;
  let hitWorldY = ssrHiZ.camPos.y + hitRel.y;
  if (hitWorldY < worldPos.y - 0.25) { return vec4f(0.0); }

  let hitDist = length(hitRel - rel0);
  let maxLod = f32(max(i32(mipCount) - 1, 0));
  let ssrLod = clamp(log2(max(1.0, hitDist * max(roughness, 0.010) * 22.0)), 0.0, min(maxLod, 5.0));
  let rawCol = textureSampleLevel(${texName}, ${samplerName}, hitUV, ssrLod).rgb;
  let colOk = (rawCol == rawCol) & ((bitcast<vec3u>(rawCol) & vec3u(0x7fffffffu)) < vec3u(0x7f800000u));
  let safeCol = clamp(select(vec3f(0.0), rawCol, colOk), vec3f(0.0), vec3f(36.0));

  let edgeX = smoothstep(0.0, 0.09, min(hitUV.x, 1.0 - hitUV.x));
  let edgeTop = smoothstep(0.0, 0.14, hitUV.y);
  let edgeBot = smoothstep(0.0, 0.06, 1.0 - hitUV.y);
  let distFade = 1.0 - smoothstep(maxDist * 0.62, maxDist, hitDist);
  let roughFade = 1.0 - smoothstep(0.32, 0.56, roughness);
  let conf = clamp(edgeX * edgeTop * edgeBot * distFade * backFade * roughFade, 0.0, 1.0);
  return vec4f(safeCol, conf);
}
`;
}
