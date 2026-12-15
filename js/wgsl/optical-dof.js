// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 7: Optical Depth-of-Field compute pass (16-tap Vogel golden-angle bokeh disc in
// Karis-weighted HDR space with foreground-edge bleed protection) active smoothly ONLY during
// spyglass zoom or close NPC dialogue (0.00 ms during normal sailing & walking).
import { SANE_HDR } from './common.js';

export function createOpticalDoFWGSL({ samples = 4 } = {}) {
  const sampleCount = Math.max(1, Math.floor(samples));
  const depthType = sampleCount === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const loadDepth = sampleCount === 1
    ? `fn dofLoadDepth(px: vec2i, dims: vec2i) -> f32 {
  return textureLoad(dofDepth, clamp(px, vec2i(0), dims - vec2i(1)), 0);
}`
    : `fn dofLoadDepth(px: vec2i, dims: vec2i) -> f32 {
  let c = clamp(px, vec2i(0), dims - vec2i(1));
  return textureLoad(dofDepth, c, 0);
}`;

  return SANE_HDR + /* wgsl */ `
const DOF_NEAR_Z: f32 = 0.05;
const DOF_GOLDEN_ANGLE: f32 = 2.39996323;

struct DoFParams {
  dims: vec4f, // x = width, y = height, z = 1/width, w = 1/height
  lens: vec4f, // x = focusDist (<=0 auto-focus center), y = apertureScale, z = maxRadiusPx, w = strength (0..1)
  mode: vec4f, // x = mode (0=dialogue, 1=spyglass), y = nearBoost, z = farBoost, w = edgeSoften
};

@group(0) @binding(0) var<uniform> DP: DoFParams;
@group(0) @binding(1) var dofSrc: texture_2d<f32>;
@group(0) @binding(2) var dofDepth: ${depthType};
@group(0) @binding(3) var dofOut: texture_storage_2d<rgba16float, write>;

${loadDepth}

fn dofLuma(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn dofToWeight(c: vec3f) -> vec3f {
  let s = saneHDR(c);
  return s / (1.0 + dofLuma(s) * 0.35);
}

fn dofFromWeight(c: vec3f) -> vec3f {
  let clamped = max(c, vec3f(0.0));
  return saneHDR(clamped / max(1.0 - dofLuma(clamped) * 0.35, 1e-4));
}

fn dofLinearZ(d: f32) -> f32 {
  return select(2500.0, DOF_NEAR_Z / max(d, 1e-7), d > 1e-6);
}

fn dofAutoFocusZ(dims: vec2i) -> f32 {
  let c = dims / vec2i(2);
  let r = max(2, min(dims.x, dims.y) / 90);
  var dBest = dofLoadDepth(c, dims);
  dBest = max(dBest, dofLoadDepth(c + vec2i(r, 0), dims));
  dBest = max(dBest, dofLoadDepth(c - vec2i(r, 0), dims));
  dBest = max(dBest, dofLoadDepth(c + vec2i(0, r), dims));
  dBest = max(dBest, dofLoadDepth(c - vec2i(0, r), dims));
  return clamp(dofLinearZ(dBest), 12.0, 1800.0);
}

fn dofAutoFocusDialogue(dims: vec2i, hintZ: f32) -> f32 {
  // Sample the actual rendered depth buffer around the spoken NPC's expected distance (hintZ),
  // explicitly ignoring closer foreground geometry (like the captain's own shoulder/back in
  // 3rd-person ashore camera) so foreground never steals focus and blurs the speaker.
  let cx = dims.x / 2;
  let cy = dims.y / 2;
  let rx = max(8, dims.x / 10);
  let ry = max(8, dims.y / 10);
  let minAllowed = max(0.7, hintZ * 0.78);
  let maxAllowed = max(hintZ + 2.5, 6.0);
  var bestZ = hintZ;
  var bestErr = 1e9;
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let d = dofLoadDepth(vec2i(cx + ox * rx, cy + oy * ry), dims);
      let z = dofLinearZ(d);
      if (z >= minAllowed && z <= maxAllowed) {
        let err = abs(z - hintZ);
        if (err < bestErr) {
          bestErr = err;
          bestZ = z;
        }
      }
    }
  }
  return clamp(max(bestZ, hintZ * 0.85), 0.7, 36.0);
}

fn dofSignedCoC(z: f32, focusZ: f32, uv: vec2f) -> f32 {
  let maxR = DP.lens.z;
  let ap = DP.lens.y;
  if (DP.mode.x > 0.5) {
    // Spyglass mode: keep distant target razor-sharp while softening close foreground rails/masts & lens rim.
    let nearFrac = clamp((focusZ * 0.55 - z) / max(z + 0.6, 0.6), 0.0, 1.0);
    let fgCoc = -nearFrac * ap * DP.mode.y;
    let rad = length((uv - vec2f(0.5)) * vec2f(DP.dims.x / max(DP.dims.y, 1.0), 1.0));
    let rimBlur = smoothstep(0.32, 0.52, rad) * DP.mode.w;
    return clamp(select(rimBlur, fgCoc, abs(fgCoc) > rimBlur), -maxR, maxR);
  }
  // Dialogue portrait mode: keep foreground, captain, speaker, and immediate square tack-sharp
  // while letting only the far town backdrop soften gently.
  let deadZone = max(2.8, focusZ * 0.55);
  let delta = z - focusZ;
  if (delta <= deadZone) { return 0.0; }
  let signedDelta = delta - deadZone;
  let coc = (signedDelta / max(z, 0.35)) * ap * DP.mode.z;
  return clamp(coc, 0.0, maxR);
}

@compute @workgroup_size(8, 8, 1)
fn opticalDoF(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(i32(DP.dims.x), i32(DP.dims.y));
  if (i32(gid.x) >= dims.x || i32(gid.y) >= dims.y) { return; }
  let px = vec2i(gid.xy);
  let centerRaw = saneHDR(textureLoad(dofSrc, px, 0).rgb);

  let strength = clamp(DP.lens.w, 0.0, 1.0);
  if (strength <= 0.001) {
    textureStore(dofOut, px, vec4f(centerRaw, 1.0));
    return;
  }

  let uv = (vec2f(px) + 0.5) * DP.dims.zw;
  let focusZ = select(
    select(dofAutoFocusDialogue(dims, DP.lens.x), DP.lens.x, DP.mode.x > 0.5),
    dofAutoFocusZ(dims),
    DP.lens.x <= 0.0
  );
  let z0 = dofLinearZ(dofLoadDepth(px, dims));
  let coc0 = dofSignedCoC(z0, focusZ, uv) * strength;
  let absCoc0 = abs(coc0);

  if (absCoc0 < 0.35) {
    textureStore(dofOut, px, vec4f(centerRaw, 1.0));
    return;
  }

  // Per-pixel spiral phase rotation breaks radial banding into smooth optical bokeh.
  let phase = fract(52.9829189 * fract(dot(vec2f(px), vec2f(0.06711056, 0.00583715)))) * 6.2831853;
  var accum = dofToWeight(centerRaw);
  var wSum = 1.0;

  let TAPS = 16u;
  for (var i = 0u; i < TAPS; i++) {
    let rFrac = sqrt((f32(i) + 0.5) / f32(TAPS));
    let ang = f32(i) * DOF_GOLDEN_ANGLE + phase;
    let ofs = vec2f(cos(ang), sin(ang)) * (rFrac * absCoc0);
    let spx = clamp(px + vec2i(round(ofs)), vec2i(0), dims - vec2i(1));
    let sUV = (vec2f(spx) + 0.5) * DP.dims.zw;
    let sZ = dofLinearZ(dofLoadDepth(spx, dims));
    let sCoc = dofSignedCoC(sZ, focusZ, sUV) * strength;
    let sAbs = abs(sCoc);

    // Foreground-edge bleed protection: blurry background cannot bleed over a sharp foreground subject,
    // while blurry foreground naturally softens across background edges.
    var w = 1.0;
    if (sZ > z0 + 0.25) {
      w = clamp(sAbs / max(absCoc0, 0.5), 0.0, 1.0) * smoothstep(0.35, 1.4, absCoc0);
    } else if (sZ < z0 - 0.25) {
      w = smoothstep(0.25, 1.2, sAbs);
    }
    if (w > 0.001) {
      let sCol = saneHDR(textureLoad(dofSrc, spx, 0).rgb);
      // Slight bokeh highlight energy preservation for bright sky/lantern specular discs.
      let hlBoost = 1.0 + clamp(dofLuma(sCol) * 0.12, 0.0, 0.6);
      let ww = w * hlBoost;
      accum += dofToWeight(sCol) * ww;
      wSum += ww;
    }
  }

  let bokehHDR = dofFromWeight(accum / max(wSum, 1e-4));
  let blendT = smoothstep(0.35, 1.25, absCoc0);
  textureStore(dofOut, px, vec4f(mix(centerRaw, bokehHDR, blendT), 1.0));
}
`;
}
