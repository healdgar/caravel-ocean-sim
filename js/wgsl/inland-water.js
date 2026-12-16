// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Ocean-grade fluvial renderer for rivers, mill-leats, canals, estate ponds, and estuary-to-sea convergence.
// Features dual-phase Lagrangian flow advection, swirling shear & cutwater eddies, thalweg upwelling boils,
// standing riffle V-chevrons, Snell refraction with advected caustics, Beer-Lambert absorption, LEAN specular
// slope statistics, and physical wave-current coupling into coastal ocean swells.
import { FRAME_WGSL, ATMO_CORE_WGSL, ENV_MIPS, ENV_SIZE, N, CASCADES, FOAM_MODEL } from './common.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { COASTAL_WATER } from './terrain.js';
import { surfaceWaveSource } from './surface-coupling.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { ssrBindingsWGSL } from './ssr.js';
import { GEOLOGY_UNPACK_WGSL } from '../geology.js';

export const INLAND_WATER_FLOATS = 12;

export const INLAND_WATER_WGSL = FOAM_MODEL + FRAME_WGSL + ATMO_CORE_WGSL + RAIN_SURFACE_WGSL + GEOLOGY_UNPACK_WGSL + /* wgsl */ `
struct InlandNearDomain {
  domain: vec4f,
  grid: vec4f,
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(5) var dispTex: texture_2d_array<f32>;
@group(0) @binding(6) var derivTex: texture_2d_array<f32>;
@group(0) @binding(7) var momTex: texture_2d_array<f32>;
@group(0) @binding(8) var foamTex: texture_2d<f32>;
@group(0) @binding(9) var sampR: sampler;
@group(0) @binding(10) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(12) var<uniform> nearTerrain: InlandNearDomain;
` + surfaceWaveSource(0, 14, 15, 'sampC') + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + COASTAL_WATER + /* wgsl */ `
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
` + LAND_CLOTH_SHADOW + ssrBindingsWGSL(0, 27, 28, 'sampC') + /* wgsl */ `
const ENV_MAXMIP: f32 = ${ENV_MIPS - 1}.0;
const ENV_TEXELS_PER_RAD: f32 = ${ENV_SIZE}.0 / 1.5708;
const TEX_N: f32 = ${N}.0;

struct InlandWaterOut {
  @invariant @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) rawXZ: vec2f,
  @location(2) flow: vec2f,
  @location(3) coordThal: vec4f,  // alongS, hwMean, thalwegB, kind
  @location(4) hydroVars: vec4f,  // localDepth, bankB, eddy, riffle
  @location(5) xzOcean: vec2f,    // shifted Lagrangian XZ for ocean sample continuity
  @location(6) rel: vec3f,        // camera-relative displaced position
};

// What the live wave fields (js/surface-waves.js, js/shallow-water.js) raise a river by, and how the raising dies at
// a bank. The fragment tilts the surface by the slope of this same height: one gain a field, read by both stages.
const INLAND_WAVE_GAIN: f32 = 1.15;
const INLAND_SHALLOW_GAIN: f32 = 1.35;
fn inlandSplashMask(bankAbs: f32, estuaryT: f32) -> f32 { return mix(1.0 - 0.72 * smoothstep(0.78, 1.0, bankAbs), 1.0, smoothstep(0.32, 0.56, estuaryT)); }
fn inlandShadowVis(world: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + vec3f(0.0, 0.04, 0.0) + landSH.sun.xyz * 0.03, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let refZ = min(p.z - 0.08 / max(landSH.sun.w, 1.0), 0.99999);
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv, refZ);
  return mix(vec3f(1.0), s * landClothShadow(uv, refZ), fade);
}

fn inlandCloudShadow(world: vec3f) -> f32 {
  return solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, F.sunDir.xyz))).x;
}

fn fresnelWater(c: f32) -> f32 {
  let x = 1.0 - clamp(c, 0.0, 1.0);
  let x2 = x * x;
  return 0.02 + 0.98 * x2 * x2 * x;
}

fn lambdaSmith(w: vec3f, cov: vec3f) -> f32 {
  let xz2 = max(dot(w.xz, w.xz), 1e-8);
  let il = inverseSqrt(xz2);
  let az = w.xz * il;
  let sig2 = az.x * az.x * cov.x + az.y * az.y * cov.y + 2.0 * az.x * az.y * cov.z;
  let cotT = w.y * il;
  let a = max(cotT, 1e-3) / sqrt(2.0 * max(sig2, 1e-7));
  if (a >= 1.6) { return 0.0; }
  return (1.0 - 1.259 * a + 0.396 * a * a) / (3.535 * a + 2.181 * a * a);
}

// Standing/slow-propagating wave-current steepening on the river-mouth bar where outflow opposes coastal swells.
// Phase is evaluated in intrinsic curvilinear channel coordinates (alongS, acrossS) so |worldXZ| (~6 km from origin)
// never multiplies spatially rotating shoreDir/flowDir gradients into sub-metre moiré zebra stripes.
fn riverBarWave(p: vec2f, chCoord: vec2f, flowDir: vec2f, shoreDir: vec2f, speed: f32, t: f32) -> vec3f {
  let kAxis = normalize(shoreDir - flowDir * 0.85 + vec2f(1e-4, 0.0));
  let kSide = vec2f(kAxis.x * 0.82 - kAxis.y * 0.57, kAxis.x * 0.57 + kAxis.y * 0.82);
  let k1 = 0.55;
  let k2 = 0.92;
  let ph1 = -chCoord.x * k1 - t * (1.35 - min(speed, 1.8) * 0.28) + gnoise(p * 0.045) * 2.2;
  let ph2 = (-chCoord.x * 0.82 + chCoord.y * 0.57) * k2 - t * 1.90 + gnoise(p * 0.09 + vec2f(4.3, 9.1)) * 2.1;
  let env = 0.52 + 0.48 * gnoise(p * 0.032 - flowDir * t * 0.12);
  let a1 = 0.068 * env;
  let a2 = 0.032 * env;
  let h = a1 * (sin(ph1) + 0.20 * cos(2.0 * ph1)) + a2 * sin(ph2);
  let s1 = a1 * k1 * (cos(ph1) - 0.40 * sin(2.0 * ph1));
  let s2 = a2 * k2 * cos(ph2);
  let sl = kAxis * s1 + kSide * s2;
  return vec3f(h, sl.x, sl.y);
}

fn noiseGrad(p: vec2f, eps: f32) -> vec2f {
  let gx = gnoise(p + vec2f(eps, 0.0)) - gnoise(p - vec2f(eps, 0.0));
  let gz = gnoise(p + vec2f(0.0, eps)) - gnoise(p - vec2f(0.0, eps));
  return vec2f(gx, gz) / (2.0 * eps);
}

// Spiral vortex wavelet gradient + dimple strength in shear margins and inner-bend eddies.
fn eddyVortex(p: vec2f, t: f32, spinSign: f32, scale: f32) -> vec3f {
  let sp = p / scale;
  let cell = floor(sp);
  let f = fract(sp) - 0.5;
  let hx = bitcast<u32>(i32(cell.x));
  let hy = bitcast<u32>(i32(cell.y));
  let h1 = f32(pcgHash((hx * 73856093u) ^ (hy * 19349663u)) & 65535u) / 65535.0;
  let h2 = f32(pcgHash((hx * 83492791u) ^ (hy * 2971215073u)) & 65535u) / 65535.0;
  let center = vec2f(h1 - 0.5, h2 - 0.5) * 0.42;
  let d = (f - center) * scale;
  let r = length(d) + 1e-4;
  let radDir = d / r;
  let tangDir = vec2f(-radDir.y, radDir.x) * spinSign;
  let coreEnv = exp(-r * r / (0.14 * scale * scale));
  let angle = select(0.0, atan2(d.y, d.x), dot(d, d) > 1e-8) * spinSign;
  let spiral = 2.0 * angle - r * (4.2 / scale) + t * (2.6 + h1 * 1.4);
  let dSlope = (radDir * (-4.2 / scale * sin(spiral)) + tangDir * (2.0 * sin(spiral) / max(r, 0.15))) * coreEnv * 0.065;
  return vec3f(dSlope.x, dSlope.y, coreEnv);
}

// Upwelling boil ("kolk") over deep fast thalwegs: smooth center slick ringed by diverging wavelets.
fn thalwegBoil(p: vec2f, t: f32, scale: f32) -> vec3f {
  let sp = p / scale;
  let cell = floor(sp);
  let f = fract(sp) - 0.5;
  let h = f32(pcgHash((bitcast<u32>(i32(cell.x)) * 49979687u) ^ (bitcast<u32>(i32(cell.y)) * 15485863u)) & 65535u) / 65535.0;
  let phase = fract(t * (0.28 + 0.16 * h) + h);
  let center = vec2f(cos(h * 6.283), sin(h * 11.4)) * 0.25;
  let d = (f - center) * scale;
  let r = length(d) + 1e-4;
  let radDir = d / r;
  let ringR = phase * scale * 0.44;
  let ringDist = r - ringR;
  let ringBand = exp(-ringDist * ringDist * 16.0) * sin(phase * PI);
  let slick = exp(-r * r / max(0.06, ringR * ringR + 0.04)) * sin(phase * PI);
  let sl = radDir * (-ringDist * 8.0 * ringBand * 0.045);
  return vec3f(sl.x, sl.y, clamp(slick, 0.0, 1.0));
}

@vertex fn inlandWaterVS(
  @location(0) posKind: vec4f,
  @location(1) flowCoord: vec4f,
  @location(2) hydro: vec4f,
) -> InlandWaterOut {
  var o: InlandWaterOut;
  let kind = posKind.w;
  let isPond = kind > 1.5;
  let isCanal = abs(kind - 1.0) < 0.03;
  let estuaryT = select(0.0, clamp(kind / 0.95, 0.0, 1.0), !isPond && !isCanal);
  let bankAbs = clamp(abs(hydro.y), 0.0, 1.0);
  let seaOpen = smoothstep(0.36, 0.54, estuaryT);
  let oceanConv = clamp(max(estuaryT, seaOpen * smoothstep(0.60, 1.0, bankAbs)), 0.0, 1.0);

  let packedInt = floor(hydro.w + 1e-4);
  let vEddy = clamp(packedInt / 255.0, 0.0, 1.0);
  let vRiffle = clamp(max(0.0, hydro.w - packedInt) * 1.5, 0.0, 1.5);

  let xzBase = posKind.xz + vec2f(nearTerrain.grid.y, nearTerrain.grid.z);
  let speed = length(flowCoord.xy);
  let flowDir = select(normalize(F.windP[0].xy + vec2f(1e-4, 0.0)), flowCoord.xy / max(speed, 1e-4), speed > 1e-3);
  let bankMask = mix(1.0 - 0.85 * smoothstep(0.68, 1.0, bankAbs), 1.0, seaOpen);
  let t = F.camPos.w;
  let sweV = shallowWaterAt(xzBase);
  let sweSpdV = length(sweV.yz);
  let liveFlowV = select(flowCoord.xy, mix(flowCoord.xy, sweV.yz, clamp(sweSpdV * 0.85, 0.0, 0.78)), !isPond && sweSpdV > 0.05);

  // True 3D Fluvial Surface Displacement:
  //   1. Dual-phase Lagrangian flow-advected 3D FFT gravity/capillary wave displacement (cascades 2..4)
  //      so the river mesh physically undulates in 3D as water streams down-channel (never a flat plane!).
  //   2. Live 2D-SWE GPU CFD free-surface elevation (stagnation bow pillows at piers, Venturi drawdown,
  //      Kármán vortex troughs, and 3D Kelvin ship/barge wake crests & troughs).
  //   3. Outer-bend superelevation & gentle shear eddy dimples, strictly tapered to 0 at bank edges.
  let omenV = simOmenState();
  let droughtV = clamp(omenV.z, 0.0, 1.0);
  let floodV = clamp(omenV.w, 0.0, 1.0);
  let flowStageV = 1.0 + 0.72 * floodV - 0.25 * droughtV;
  let advPeriodV = select(2.4, 3.6, isPond);
  let phVA = fract(t / advPeriodV);
  let phVB = fract(t / advPeriodV + 0.5);
  let wVB = 0.5 + 0.5 * cos(2.0 * PI * phVA);
  let advVelV = select(liveFlowV * (0.85 * flowStageV), vec2f(0.05, 0.035), isPond);
  let advPosA = xzBase - advVelV * (phVA - 0.5) * advPeriodV;
  let advPosB = xzBase - advVelV * (phVB - 0.5) * advPeriodV;
  let fluvialWeightV = (1.0 - smoothstep(0.45, 0.88, oceanConv)) * bankMask;
  var fluvialDisp = vec3f(0.0);
  if (fluvialWeightV > 0.002) {
    let riverWaveScale = select(clamp((0.28 + speed * 0.24 + vRiffle * 0.22 + vEddy * 0.14) * (1.0 + 0.65 * floodV - 0.20 * droughtV), 0.22, 1.45), 0.16, isPond || isCanal);
    for (var c = 2u; c < min(${CASCADES}u, 5u); c++) {
      let invL = F.cascInvL[c >> 2u][c & 3u];
      let dA = textureSampleLevel(dispTex, sampR, advPosA * invL, c, 0.5).xyz;
      let dB = textureSampleLevel(dispTex, sampR, advPosB * invL + vec2f(0.37, 0.61), c, 0.5).xyz;
      let wC = select(0.55, 0.85, c == 2u);
      fluvialDisp += mix(dA, dB, wVB) * (wC * riverWaveScale);
    }
  }
  let superElev = select(0.0, 0.032 * hydro.z * (1.0 - bankAbs * bankAbs) * smoothstep(0.35, 2.0, speed), !isPond && !isCanal);
  let eddyDepress = -0.024 * vEddy * (0.5 + 0.5 * sin(flowCoord.z * 0.42 - t * 1.65 + hydro.y * 2.7));
  let fluvialY = (fluvialDisp.y + superElev + eddyDepress) * fluvialWeightV;
  let fluvialXZ = fluvialDisp.xz * (0.65 * fluvialWeightV);

  // Sea-mouth swell coupling: sample exact 6 ocean FFT cascades & coastal shoaling so surface matches coastalOcean.
  var oceanDisp = vec3f(0.0);
  var barY = 0.0;
  var cwsBedV = 1.0;
  if (estuaryT > 0.001) {
    let cws = coastalWaveState(xzBase);
    cwsBedV = cws.bed;
    let distApprox = distance(vec3f(xzBase.x, seaLevel(), xzBase.y), F.camPos.xyz);
    for (var c = 0u; c < ${CASCADES}u; c++) {
      let texel = F.cascL[c >> 2u][c & 3u] / TEX_N;
      let eff = max(1.6, distApprox * 0.003);
      let lod = log2(max(eff / texel, 1.0)) + 0.5;
      if (lod < 8.0) {
        let cw = select(cws.chopScale, cws.swellScale, c <= 1u);
        var d = textureSampleLevel(dispTex, sampR, xzBase * F.cascInvL[c >> 2u][c & 3u], c, lod).xyz * cw;
        if (c <= 1u) { d = coastalRefractDisp(d, cws); }
        oceanDisp += d;
      }
    }
    oceanDisp += cws.dispOffset;
    let barEnv = 4.0 * estuaryT * (1.0 - estuaryT) * (1.0 - smoothstep(0.72, 0.89, oceanConv)) * bankMask;
    let opposing = clamp(-dot(flowDir, cws.shoreDir) * 0.65 + 0.45, 0.0, 1.15);
    let swellHsV = select(1.2, F.cascL[1].z, F.cascL[1].w > 1.0);
    let seaEnergyV = clamp(cws.swellScale * (swellHsV + F.windP[0].z * 0.05) / 1.45, 0.0, 1.0);
    let chCoordV = vec2f(flowCoord.z, hydro.y * flowCoord.w);
    barY = riverBarWave(xzBase, chCoordV, flowDir, cws.shoreDir, speed, t).x * barEnv * opposing * (0.30 + 0.70 * seaEnergyV);
  }

  let seaBlendV = smoothstep(0.24, 0.46, estuaryT);
  let tideVert = smoothstep(0.04, 0.40, estuaryT);
  let horzW = smoothstep(0.22, 0.46, estuaryT);
  let vertW = mix(tideVert * bankMask * 0.55, 1.0, seaBlendV);
  let displacedXZ = xzBase + oceanDisp.xz * horzW + fluvialXZ;
  let sweV2 = shallowWaterAt(displacedXZ);
  let swV = surfaceWaveAt(displacedXZ);
  let splashY = (swV.x * INLAND_WAVE_GAIN + sweV2.x * INLAND_SHALLOW_GAIN) * inlandSplashMask(bankAbs, estuaryT);
  let seaY = seaLevel();
  // Tidal elevation tracks 100% of seaLevel() smoothly right into the shoreline so low/high tides never leave a floating ramp!
  let tideEst = seaY * smoothstep(0.02, 0.38, estuaryT);
  // Simulation river flood stage (W.flooding) lifts fluvial water up to +1.35 m; regional drought draws down up to -0.22 m (clamped safely above bed).
  let fluvialStageMask = (1.0 - smoothstep(0.28, 0.68, estuaryT)) * select(1.0, 0.45, isPond);
  let stageDeltaRaw = (1.35 * floodV - 0.22 * droughtV * (1.0 - floodV)) * fluvialStageMask;
  let stageDelta = max(stageDeltaRaw, -max(0.0, hydro.x - 0.14));
  let rawRelY = posKind.y + tideEst + stageDelta + fluvialY + barY;
  // Over open ocean, sit flush on live ocean waves (+1.4..2.4 cm reverse-Z bias only — never an elevated floating slab!).
  let seaBias = mix(0.024, 0.014, smoothstep(0.38, 0.96, estuaryT));
  let plumeRelY = max(rawRelY, seaY) + seaBias;
  let relToOceanY = mix(rawRelY, plumeRelY, seaBlendV);
  // Smooth clearance floor over submerged seabed (no discontinuous posKind.y < 0.35 step!).
  let nearSeaMask = smoothstep(0.02, 0.24, estuaryT) * smoothstep(0.55, 0.06, posKind.y);
  let seaClearance = mix(0.012, 0.024, smoothstep(0.08, 0.40, estuaryT)) * smoothstep(-0.04, -0.45, cwsBedV);
  let tidalOceanFloor = seaY + oceanDisp.y + max(splashY, 0.0) + seaClearance;
  let baseSurfaceY = oceanDisp.y * vertW + splashY + relToOceanY;
  let finalSurfaceY = mix(baseSurfaceY, max(baseSurfaceY, tidalOceanFloor), nearSeaMask);
  let shifted = vec3f(
    displacedXZ.x,
    finalSurfaceY,
    displacedXZ.y
  );

  o.world = shifted;
  o.rawXZ = posKind.xz;
  o.flow = flowCoord.xy;
  o.coordThal = vec4f(flowCoord.z, flowCoord.w, hydro.z, kind);
  o.hydroVars = vec4f(hydro.x, hydro.y, vEddy, vRiffle);
  o.xzOcean = xzBase;
  o.rel = shifted - F.camPos.xyz;
  let curved = mix(earthCurve(o.rel, F.camPos.y), o.rel, smoothstep(0.04, 0.36, estuaryT));
  o.pos = F.viewProj * vec4f(curved, 1.0);
  return o;
}

@fragment fn inlandWaterFS(in: InlandWaterOut) -> @location(0) vec4f {
  // Uniform control flow: compute footprints & filtered foam textures before any branches.
  let rawDx = dpdx(in.rawXZ);
  let rawDy = dpdy(in.rawXZ);
  let footprint = sqrt(dot(rawDx, rawDx) + dot(rawDy, rawDy));
  let dist = max(length(in.rel), 0.1);
  let xz = in.xzOcean;
  let t = F.camPos.w;

  let kind = in.coordThal.w;
  let isPond = kind > 1.5;
  let isCanal = abs(kind - 1.0) < 0.03;
  let estuaryT = select(0.0, clamp(kind / 0.95, 0.0, 1.0), !isPond && !isCanal);
  let bankAbs = clamp(abs(in.hydroVars.y), 0.0, 1.0);
  let seaOpen = smoothstep(0.36, 0.54, estuaryT);
  let oceanConv = clamp(max(estuaryT, seaOpen * smoothstep(0.60, 1.0, bankAbs)), 0.0, 1.0);
  let oceanBlend = smoothstep(0.16, 0.78, oceanConv);
  let fluvialW = 1.0 - smoothstep(0.45, 0.90, oceanConv);

  let speed = length(in.flow);
  let dir = select(normalize(F.windP[0].xy + vec2f(1e-4, 0.0)), in.flow / max(speed, 1e-4), speed > 1e-3);
  let across = vec2f(-dir.y, dir.x);

  // Staggered dual-phase Lagrangian advection along world current vector (steered by live 2D SWE around piers & eddies).
  let sweC = shallowWaterAt(xz);
  let sweFlowSpd = length(sweC.yz);
  let liveFlow = select(in.flow, mix(in.flow, sweC.yz, clamp(sweFlowSpd * 0.85, 0.0, 0.78)), !isPond && sweFlowSpd > 0.05);
  let omenF = simOmenState();
  let droughtF = clamp(omenF.z, 0.0, 1.0);
  let floodF = clamp(omenF.w, 0.0, 1.0);
  let flowStageF = 1.0 + 0.72 * floodF - 0.25 * droughtF;
  let advPeriod = select(1.85, 3.2, isPond);
  let phA = fract(t / advPeriod);
  let phB = fract(t / advPeriod + 0.5);
  let wA = 0.5 - 0.5 * cos(2.0 * PI * phA);
  let wB = 1.0 - wA;
  let advVel = select(liveFlow * (0.72 * flowStageF), vec2f(0.05, 0.035), isPond);
  let posA = in.rawXZ - advVel * (phA - 0.5) * advPeriod;
  let posB = in.rawXZ - advVel * (phB - 0.5) * advPeriod;

  // Flow-aligned anisotropic foam sampling in intrinsic curvilinear channel coordinates (acrossS, alongS)
  // so world coordinates (~6 km from origin) never amplify gentle river-bend rotation into moiré stripes.
  let acrossS = in.hydroVars.y * in.coordThal.y;
  let alongS = in.coordThal.x;
  let chanFlowSpd = length(liveFlow) * (0.72 * flowStageF);
  let chanPosA = vec2f(acrossS, alongS - chanFlowSpd * (phA - 0.5) * advPeriod);
  let chanPosB = vec2f(acrossS, alongS - chanFlowSpd * (phB - 0.5) * advPeriod);
  let flowUvA = select(vec2f(chanPosA.x * 0.52, chanPosA.y * 0.13), posA * 0.28, isPond);
  let flowUvB = select(vec2f(chanPosB.x * 0.52 + 0.37, chanPosB.y * 0.13 + 0.71), posB * 0.28 + vec2f(0.37, 0.71), isPond);
  let foamA = textureSample(foamTex, sampR, flowUvA);
  let foamB = textureSample(foamTex, sampR, flowUvB);
  let foamFineA = textureSample(foamTex, sampR, flowUvA * vec2f(2.1, 1.6) + vec2f(0.19, 0.43));
  let foamFineB = textureSample(foamTex, sampR, flowUvB * vec2f(2.1, 1.6) + vec2f(0.61, 0.17));
  let gustN = textureSample(foamTex, sampR, xz * 0.011 + F.windP[0].xy * (t * 0.0004)).b;
  let ws = vec2f(dot(xz, F.windP[0].xy), dot(xz, vec2f(-F.windP[0].y, F.windP[0].x)));
  let streak = textureSample(foamTex, sampR, ws * vec2f(0.035, 0.11)).a;
  let flowStreak = mix(foamA.a, foamB.a, wB);
  let bub = textureSample(foamTex, sampR, xz * 1.9 + vec2f(0.21, 0.53)).g;

  let patFluvialRaw = mix(foamA.r * 0.62 + foamFineA.g * 0.38, foamB.r * 0.62 + foamFineB.g * 0.38, wB);
  let patFluvial = patFluvialRaw * (0.55 + 0.45 * flowStreak);
  let patOcean = textureSample(foamTex, sampR, xz * 0.23 + vec2f(0.013, 0.0) * t).r * 0.78 + bub * 0.22;
  let pat = mix(patFluvial, patOcean, oceanBlend);
  let fw = fwidth(pat) + 0.03;

  // ---- Fluvial surface mechanics (advected current trains, swirling eddies, boils, standing riffles) ----
  // Distance-gate sub-metre procedural gnoise normal finite-differences strictly within 220 m (< 0.5 px beyond 220 m),
  // transferring unresolved slope energy smoothly into LEAN microfacet covariance unresFluvial.
  let distFade1 = 1.0 - smoothstep(140.0, 220.0, dist);
  let distFade2 = 1.0 - smoothstep(80.0, 145.0, dist);
  let detail1 = (1.0 - smoothstep(0.18, 0.75, footprint * 1.15)) * distFade1;
  let detail2 = (1.0 - smoothstep(0.16, 0.65, footprint * 2.45)) * distFade2;
  let eddyAmt = clamp(in.hydroVars.z, 0.0, 1.0);
  let riffleAmt = clamp(in.hydroVars.w, 0.0, 1.5);
  let thalDist = in.hydroVars.y - in.coordThal.z;
  let coreWeight = exp(-2.2 * thalDist * thalDist);
  let gust = mix(0.35, 1.2, smoothstep(0.3, 0.72, gustN));

  var fluvialSl = vec2f(0.0);
  var fluvialCov = vec3f(0.0);
  var boilSlick = 0.0;
  var eddyDimple = 0.0;
  let spinSign = select(-1.0, 1.0, thalDist >= 0.0);

  if (fluvialW > 0.001) {
    // Mip-filtered dual-phase Lagrangian flow-advected FFT river wave spectra (cascades 2..5):
    // Produces crisp, glossy, flowing 3D river ripples and microfacet LEAN highlights with ZERO zebra banding and ZERO sandpaper grain!
    let advPeriodF = select(2.4, 3.6, isPond);
    let phFA = fract(t / advPeriodF);
    let phFB = fract(t / advPeriodF + 0.5);
    let wFB = 0.5 + 0.5 * cos(2.0 * PI * phFA);
    let advVelF = select(liveFlow * (0.85 * flowStageF), vec2f(0.05, 0.035), isPond);
    let fPosA = xz - advVelF * (phFA - 0.5) * advPeriodF;
    let fPosB = xz - advVelF * (phFB - 0.5) * advPeriodF;
    let riverWaveScale = select(clamp((0.32 + speed * 0.24 + riffleAmt * 0.20 + eddyAmt * 0.12) * (1.0 + 0.65 * floodF - 0.20 * droughtF), 0.24, 1.45), 0.20, isPond || isCanal);
    for (var c = 2u; c < ${CASCADES}u; c++) {
      let invL = F.cascInvL[c >> 2u][c & 3u];
      let mipLod = max(0.0, log2(max(footprint * invL * TEX_N, 1.0)));
      if (c >= 4u && mipLod >= 7.0) { continue; }
      let uvA = fPosA * invL;
      let uvB = fPosB * invL + vec2f(0.37, 0.61);
      let wC = select(select(0.45, 0.68, c == 3u), 0.82, c == 2u) * riverWaveScale;
      let dvA = textureSampleLevel(derivTex, sampR, uvA, c, mipLod) * wC;
      let dvB = textureSampleLevel(derivTex, sampR, uvB, c, mipLod) * wC;
      let dv = mix(dvA, dvB, wFB);
      let mA = textureSampleLevel(momTex, sampR, uvA, c, mipLod).xyz * (wC * wC);
      let mB = textureSampleLevel(momTex, sampR, uvB, c, mipLod).xyz * (wC * wC);
      let mv = mix(mA, mB, wFB);
      fluvialSl += dv.xy;
      fluvialCov += vec3f(max(mv.x - dv.x * dv.x, 0.0), max(mv.y - dv.y * dv.y, 0.0), mv.z - dv.x * dv.y);
    }
    // Gentle macro river undulations (broad 3..8 m flowing current swells, never high-frequency stipple or bend moiré)
    if (detail1 > 0.0) {
      let g1A = noiseGrad(select(vec2f(chanPosA.x * 0.55, chanPosA.y * 0.30), posA * 0.38, isPond), 0.24);
      let g1B = noiseGrad(select(vec2f(chanPosB.x * 0.55 + 7.1, chanPosB.y * 0.30 + 3.9), posB * 0.38 + vec2f(7.1, 3.9), isPond), 0.24);
      let g1 = mix(g1A, g1B, wB);
      fluvialSl += (across * g1.x * 0.55 + dir * g1.y * 0.30) * (0.048 * detail1);
    }
    // Swirling eddies in lateral shear layers, inner point bars & bridge wakes.
    if (eddyAmt > 0.08 && detail1 > 0.0 && !isPond) {
      let vScale = clamp(in.coordThal.y * 0.58, 2.4, 7.2);
      let ev = mix(eddyVortex(posA, t, spinSign, vScale), eddyVortex(posB, t, spinSign, vScale), wB);
      fluvialSl += ev.xy * (eddyAmt * detail1 * (0.48 + 0.38 * speed));
      eddyDimple = ev.z * eddyAmt;
    }
    // Upwelling boils ("kolks") in the deep fast thalweg.
    if (coreWeight > 0.18 && speed > 0.55 && !isCanal && !isPond && detail1 > 0.0) {
      let bk = mix(thalwegBoil(posA, t, 4.2), thalwegBoil(posB, t, 4.2), wB);
      boilSlick = bk.z * coreWeight * smoothstep(0.55, 1.6, speed) * 0.55;
      fluvialSl = mix(fluvialSl, fluvialSl * (1.0 - boilSlick) + bk.xy * coreWeight * 0.65, detail1);
    }
  }

  // Dynamic 3D splash, boat Kelvin V-wake & 2D SWE CFD bridge-pier/obstacle wave slope + whitewater foam.
  var splashSl = vec2f(0.0);
  var splashFoam = 0.0;
  if (SW.step.w > 0.5) {
    let dxW = max(SW.nearDomain.w * 1.5, 0.55);
    let swC = surfaceWaveAt(xz);
    let swX = surfaceWaveAt(xz + vec2f(dxW, 0.0)).x - surfaceWaveAt(xz - vec2f(dxW, 0.0)).x;
    let swZ = surfaceWaveAt(xz + vec2f(0.0, dxW)).x - surfaceWaveAt(xz - vec2f(0.0, dxW)).x;
    splashSl = vec2f(swX, swZ) / (2.0 * dxW) * INLAND_WAVE_GAIN;
    splashFoam = clamp(swC.z * 0.82 + swC.w * 0.42, 0.0, 1.0);
    if (SW.step.w > 1.5) {
      let sweX = shallowWaterAt(xz + vec2f(dxW, 0.0)).x - shallowWaterAt(xz - vec2f(dxW, 0.0)).x;
      let sweZ = shallowWaterAt(xz + vec2f(0.0, dxW)).x - shallowWaterAt(xz - vec2f(0.0, dxW)).x;
      splashSl += (vec2f(sweX, sweZ) / (2.0 * dxW)) * INLAND_SHALLOW_GAIN;
      splashFoam = max(splashFoam, clamp(sweC.w * 0.78, 0.0, 1.0));
    }
    splashSl *= inlandSplashMask(bankAbs, estuaryT);
  }

  // ---- Estuary-to-ocean wave-current convergence (derivTex / momTex / coastalWaveState) ----
  var oceanSl = vec2f(0.0);
  var oceanCov = vec3f(0.0);
  var jxx = 0.0;
  var jzz = 0.0;
  var jxz = 0.0;
  var barSl = vec2f(0.0);
  var barFoam = 0.0;
  var shoreBreak = 0.0;
  var cwsBed = -3.0;
  var cwsSwashH = in.world.y - seaLevel();

  if (estuaryT > 0.001) {
    let cws = coastalWaveState(xz);
    cwsBed = cws.bed;
    var s = vec2f(0.0);
    for (var c = 0u; c < ${CASCADES}u; c++) {
      let invL = F.cascInvL[c >> 2u][c & 3u];
      let mipLod = max(0.0, log2(max(footprint * invL * TEX_N, 1.0)));
      if (c >= 3u && mipLod >= 7.5) { continue; }
      let uv = xz * invL;
      let cw = select(cws.chopScale, cws.swellScale, c <= 1u);
      let gk = mix(1.0, gust, select(0.0, select(0.5, 1.0, c >= 4u), c >= 3u)) * cw;
      let dv = textureSampleLevel(derivTex, sampR, uv, c, mipLod) * gk;
      let moments = textureSampleLevel(momTex, sampR, uv, c, mipLod);
      let mv = moments.xyz * (gk * gk);
      s += dv.xy;
      jxx += dv.z;
      jzz += dv.w;
      jxz += moments.w * gk;
      oceanCov += vec3f(max(mv.x - dv.x * dv.x, 0.0), max(mv.y - dv.y * dv.y, 0.0), mv.z - dv.x * dv.y);
    }
    let jx = max(1.0 + jxx, 0.15);
    let jz = max(1.0 + jzz, 0.15);
    oceanSl = coastalRefractSlope(xz, vec2f(s.x / jx, s.y / jz), cws) + cws.extraSlope;

    let bankMask = mix(1.0 - 0.85 * smoothstep(0.68, 1.0, bankAbs), 1.0, seaOpen);
    let barEnv = 4.0 * estuaryT * (1.0 - estuaryT) * (1.0 - smoothstep(0.72, 0.89, oceanConv)) * bankMask;
    if (barEnv > 0.002) {
      let opposing = clamp(-dot(dir, cws.shoreDir) * 0.65 + 0.45, 0.0, 1.15);
      let swellHsBar = select(1.2, F.cascL[1].z, F.cascL[1].w > 1.0);
      let seaEnergy = clamp(cws.swellScale * (swellHsBar + F.windP[0].z * 0.05) / 1.45, 0.0, 1.0);
      let bw = riverBarWave(xz, vec2f(alongS, acrossS), dir, cws.shoreDir, speed, t);
      let barScale = barEnv * opposing * (0.30 + 0.70 * seaEnergy) * (0.42 + 0.42 * min(speed, 2.0));
      barSl = bw.yz * barScale;
      let crestLine = smoothstep(0.052, 0.105, bw.x + (pat - 0.5) * 0.032);
      barFoam = clamp(barEnv * opposing * seaEnergy * crestLine * (0.30 + 0.42 * min(speed, 2.0) * 0.5), 0.0, 0.65);
    }
    shoreBreak = coastalBreakerFoam(xz, cwsSwashH, oceanSl + barSl, cws);
  }

  // Rain on the water: the rings of its drops where a pixel resolves them, the pitting it leaves in the slope variance
  // beyond (the sea's share rides F.waterCol.w).
  let rainFalls = rainWeather().z;
  let rainSl = rainRings(in.rawXZ, rainFalls, F.reserved.w, footprint);
  let sl = fluvialSl * fluvialW + oceanSl * oceanBlend + barSl + splashSl + rainSl;
  let nrm = normalize(vec3f(-sl.x, 1.0, -sl.y));

  // LEAN anisotropic covariance: merges real mip-filtered FFT fluvial slope variance cleanly into oceanCov.
  let fluvialBaseVar = select(0.0010 + speed * 0.0012 + riffleAmt * 0.0018, 0.0006, isPond || isCanal);
  let unresFluvial = (fluvialBaseVar * (1.0 - boilSlick * 0.68) + 0.0036 * rainFalls) * fluvialW * fluvialW;
  let unresOcean = F.waterCol.w + 0.0035 * smoothstep(30.0, 500.0, dist);
  var cov = fluvialCov * (fluvialW * fluvialW) + oceanCov * (oceanBlend * oceanBlend) + vec3f(unresOcean * oceanBlend + unresFluvial + length(barSl) * 0.015, unresOcean * oceanBlend + unresFluvial + length(barSl) * 0.015, 0.0);
  cov.x = max(cov.x, 1e-4);
  cov.y = max(cov.y, 1e-4);

  let V = normalize(F.camPos.xyz - in.world);
  let Ld = F.sunDir.xyz;
  let shadow = inlandShadowVis(in.world) * inlandCloudShadow(in.world);
  let sunVisNorm = solarShadowVisibility(shadow);
  let sunlight = sunIlluminance() * sunVis[0];
  let sunE = sunlight * sunVisNorm;
  let waterSun = sunE;
  let moonE = lunarIlluminance() * sunVis[1] * lunarShadowVisibility(shadow);

  let skyUp = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), ENV_MAXMIP).rgb;
  let skyHemi = skyUp * 0.4 + 0.15 * (
      textureSampleLevel(envCube, sampC, vec3f(0.94, 0.34, 0.0), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(-0.94, 0.34, 0.0), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(0.0, 0.34, 0.94), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(0.0, 0.34, -0.94), ENV_MAXMIP - 1.0).rgb);

  // ---- Sun & Moon glitter: exact anisotropic Gaussian LEAN microfacet BRDF matching ocean.js ----
  let hvRaw = V + Ld;
  let Hv = select(vec3f(0.0, 1.0, 0.0), normalize(hvRaw), length(hvRaw) > 1e-5);
  let hs = -Hv.xz / max(Hv.y, 1e-3);
  let dsl = hs - sl;
  let det = max(cov.x * cov.y - cov.z * cov.z, 1e-10);
  let e = (dsl.x * dsl.x * cov.y + dsl.y * dsl.y * cov.x - 2.0 * dsl.x * dsl.y * cov.z) / det;
  let pdf = exp(-0.5 * e) / (2.0 * PI * sqrt(det));
  let hy2 = Hv.y * Hv.y;
  let Dm = pdf / max(hy2 * hy2, 1e-6);
  let G = 1.0 / (1.0 + lambdaSmith(V, cov) + lambdaSmith(Ld, cov));
  let Fh = fresnelWater(dot(V, Hv));
  let spec = sunE * (Fh * Dm * G / (4.0 * max(V.y, 0.02))) * step(0.0, Ld.y);

  var moonSpec = vec3f(0.0);
  if (lunarIrradiance() > 0.0) {
    let mhRaw = V + lunarDirection();
    let mh = select(vec3f(0.0, 1.0, 0.0), normalize(mhRaw), length(mhRaw) > 1e-5);
    let ms = -mh.xz / max(mh.y, 1e-3) - sl;
    let me = (ms.x * ms.x * cov.y + ms.y * ms.y * cov.x - 2.0 * ms.x * ms.y * cov.z) / det;
    let mhy2 = mh.y * mh.y;
    let md = exp(-0.5 * me) / (2.0 * PI * sqrt(det) * max(mhy2 * mhy2, 1e-6));
    let mg = 1.0 / (1.0 + lambdaSmith(V, cov) + lambdaSmith(lunarDirection(), cov));
    moonSpec = moonE * fresnelWater(dot(V, mh)) * md * mg / (4.0 * max(V.y, 0.02));
  }

  // ---- Grazing facet-tilted sky reflection (exact match to ocean.js) ----
  let sig = sqrt(max(cov.x + cov.y, 1e-6) * 0.5);
  let vh = normalize(vec3f(V.x, 0.0, V.z) + vec3f(1e-5, 0.0, 0.0));
  let sigV = sqrt(max(vh.x * vh.x * cov.x + vh.z * vh.z * cov.y + 2.0 * vh.x * vh.z * cov.z, 1e-6));
  let aV = max(V.y, 1e-3) / max(sqrt(max(1.0 - V.y * V.y, 0.0)), 1e-3) / (1.4142 * sigV);
  let tilt = 0.32 * sigV * (1.0 - smoothstep(0.0, 2.5, aV));
  let nV = normalize(nrm + vh * tilt);
  var R = reflect(-V, nV);
  R.y = abs(R.y) * 0.4 + max(R.y, 0.0) * 0.6;
  R = normalize(R);
  let envLod = clamp(log2(max(2.0 * sig * ENV_TEXELS_PER_RAD, 1.0)), 0.0, ENV_MAXMIP);
  let reflRaw = textureSampleLevel(envCube, sampC, R, envLod).rgb;
  // River banks/valley walls subtly darken grazing sky reflection so river water reads deep & glossy, not pale chalky grey
  let bankShade = mix(0.62, 0.92, smoothstep(0.05, 0.45, R.y));
  var refl = reflRaw * mix(bankShade, 1.0, oceanBlend);
  if (dist < 320.0) {
    let ssrHit = ssrTrace(in.world, nV, V, R, sig, in.pos.xy, clamp(180.0 + dist * 0.5, 110.0, 320.0));
    refl = mix(refl, ssrHit.rgb, ssrHit.a * 0.94);
  }
  let nF = normalize(mix(nrm, vec3f(0.0, 1.0, 0.0), mix(0.25, 0.45, oceanBlend)));
  let Fr = fresnelWater(max(dot(nF, V), 0.0)) * mix(0.84, 1.0, oceanBlend);

  // ---- Refracted riverbed + advected solar caustics + Beer-Lambert freshwater-to-ocean convergence ----
  let depth = max(0.08, in.hydroVars.x * (1.0 - 0.55 * bankAbs * bankAbs * (1.0 - seaOpen)));
  let refr = refract(-V, nrm, 1.0 / 1.333);
  let rayStep = depth / max(-refr.y, 0.25);
  let bedXZ = in.rawXZ + refr.xz * clamp(rayStep, 0.0, 4.5);
  var pebble = 0.0;
  if (detail2 > 0.0) {
    pebble = gnoise(bedXZ * 3.4) * (1.0 - smoothstep(0.12, 0.55, footprint * 3.4)) * detail2;
  }
  let bankAO = mix(1.0, 0.72, smoothstep(0.58, 0.96, bankAbs) * (1.0 - seaOpen));
  let bedShallow = vec3f(0.118, 0.100, 0.075) * (1.0 + 0.20 * pebble);
  let bedDeep = select(vec3f(0.032, 0.046, 0.036), vec3f(0.025, 0.042, 0.039), isPond);
  let bedAlbedo = mix(bedShallow, bedDeep, smoothstep(0.20, 1.55, depth));

  // ---- Variable per-river watershed silt load, humic tannins & suspended sediment clouding ----
  // Suspended sediment is a watershed-conserved property (smooth along any single river — NEVER toggling on local
  // riffle steps or spiking on estuary flare!) while varying realistically from clear brooks to silty alluvial rivers,
  // and diluting smoothly into clear saltwater at the river mouth.
  let rw = rainWeather();
  let geo = unpackGeologyCode(nearTerrain.grid.w);
  let coastCdom = clamp(rw.w, 0.0, 1.4);
  let rainRunoff = clamp(rw.x * 0.45 + rw.y * 0.40 + rw.z * 0.75, 0.0, 1.0);
  let basinRaw = gnoise(xz * 0.00055 + vec2f(11.3, -6.7)) * 0.76 + gnoise(xz * 0.0014 + vec2f(-4.9, 8.2)) * 0.24;
  let basinSilt = smoothstep(-0.38, 0.38, basinRaw);
  let hwMean = in.coordThal.y;
  let riverHw = hwMean * mix(1.0, 0.40, seaOpen);
  let widthSilt = smoothstep(4.8, 22.0, riverHw) * 0.24;
  let narrowBrookClear = smoothstep(6.2, 2.2, riverHw) * 0.22;
  let canalSilt = select(0.0, 0.20, isCanal);
  let pondClear = select(0.0, 0.22, isPond);
  let seaDilute = 1.0 - smoothstep(0.24, 0.88, estuaryT) * 0.72;
  let siltLoad = clamp(
    (0.04 + basinSilt * 0.56 + widthSilt + canalSilt + geo.siltBias + rainRunoff * 0.26 + floodF * 0.58 - droughtF * 0.08 - narrowBrookClear - pondClear) * seaDilute,
    0.02, 0.95
  );
  let humicTannin = clamp(coastCdom * 0.78, 0.0, 0.95) * (1.0 - siltLoad * 0.55);
  let siltSwirl = 0.5 + 0.5 * mix(gnoise(posA * 0.24 + vec2f(2.1, -3.4)), gnoise(posB * 0.24 + vec2f(-5.7, 4.3)), wB);
  let fineCloud = 0.5 + 0.5 * mix(gnoise(posA * 0.68 - vec2f(1.3, 6.2)), gnoise(posB * 0.68 + vec2f(4.8, -2.9)), wB);
  let siltPlumeMod = 0.84 + 0.32 * (siltSwirl * 0.68 + fineCloud * 0.32);
  let effSilt = clamp(siltLoad * (0.90 + 0.20 * siltSwirl), 0.02, 0.95);

  // Current-advected underwater solar caustics along shallow gravel/sand beds (damped out in silty/humic rivers).
  var caustic = 1.0;
  let causticClarity = (1.0 - smoothstep(0.16, 0.55, effSilt)) * (1.0 - humicTannin * 0.48);
  let sunUpOr = max(Ld.y, 0.0);
  if (sunUpOr > 0.03 && detail1 > 0.0 && fluvialW > 0.02 && causticClarity > 0.02) {
    let caA = abs(gnoise(posA * 2.1 + vec2f(3.2, -1.7)));
    let caB = abs(gnoise(posB * 2.1 + vec2f(-4.6, 5.1)));
    let netA = pow(clamp(1.0 - caA * 3.2, 0.0, 1.0), 2.4);
    let netB = pow(clamp(1.0 - caB * 3.2, 0.0, 1.0), 2.4);
    caustic = 1.0 + mix(netA, netB, wB) * 1.45 * causticClarity * smoothstep(0.06, 0.55, depth) * exp(-depth * (0.65 + effSilt * 1.6)) * detail1;
  }

  let directBed = sunE * max(Ld.y, 0.0) * caustic + moonE * max(lunarDirection().y, 0.0);
  let bedLit = bedAlbedo * (directBed * bankAO / PI + skyHemi * 0.55 * bankAO);

  // Spectral Beer-Lambert extinction: clear cobble stream -> humic peat-tea -> opaque suspended-silt river.
  let siltCurve = effSilt * (0.45 + 0.55 * effSilt);
  let riverExt = mix(vec3f(0.46, 0.20, 0.18), vec3f(2.15, 2.75, 4.30), siltCurve) + humicTannin * vec3f(0.32, 0.44, 1.32);
  let absorb = exp(-min(rayStep, 5.5) * riverExt);

  // Backscatter volume albedo: clear emerald-teal, northern humic amber-olive, or warm clay / glacial khaki silt clouds.
  let clearRiverCol = select(vec3f(0.011, 0.044, 0.036), vec3f(0.010, 0.038, 0.036), isPond);
  let humicRiverCol = vec3f(0.020, 0.028, 0.011);
  let baseClearCol = mix(clearRiverCol, humicRiverCol, humicTannin * 0.78);
  let glacialMix = clamp(max(smoothstep(0.45, 0.95, coastCdom) * 0.65, geo.glaciated * 0.75) + (0.5 + 0.5 * gnoise(xz * 0.0005 - vec2f(7.4, 3.1))) * 0.35, 0.0, 1.0);
  let ochreSiltCol = vec3f(0.046, 0.035, 0.019);
  let glacialSiltCol = vec3f(0.034, 0.037, 0.027);
  var geoSiltCol = mix(ochreSiltCol, glacialSiltCol, glacialMix);
  if (geo.enabled > 0.5 && geo.style == 4u) {
    geoSiltCol = vec3f(0.072, 0.094, 0.082); // Chalk stream milky aqua-white sediment
  } else if (geo.enabled > 0.5 && geo.style == 6u) {
    geoSiltCol = vec3f(0.064, 0.033, 0.016); // Red sandstone / Fundy terracotta silt
  }
  let siltCol = geoSiltCol * siltPlumeMod;
  let riverTint = mix(baseClearCol, siltCol, smoothstep(0.08, 0.88, effSilt));
  let riverScatter = riverTint * (skyHemi * 1.35 * bankAO + sunE * max(Ld.y, 0.0) * (0.62 + 0.20 * effSilt) * bankAO + moonE * max(lunarDirection().y, 0.0) * 0.62) * (1.0 - absorb);
  var riverBody = bedLit * absorb + riverScatter;

  var body = riverBody;
  if (estuaryT > 0.001) {
    var oceanBody = F.waterCol.rgb * (skyHemi * 1.6 + waterSun * max(Ld.y, 0.0) * 0.8 + moonE * max(lunarDirection().y, 0.0) * 0.8);
    let crest = clamp((in.world.y - seaLevel() - 0.05) / 0.9, 0.0, 1.0);
    let toSun = max(dot(Ld, -V), 0.0);
    let thin = pow(clamp(0.5 - 0.5 * dot(Ld, nrm), 0.0, 1.0), 3.0);
    let k1 = F.sssCol.w * crest * crest * pow(toSun, 4.0) * thin * exp(-dist / 600.0);
    oceanBody += F.sssCol.rgb * mix(waterSun, sunE, 0.65) * k1;
    oceanBody = coastalBody(oceanBody, cwsBed);
    // Turbulent brackish outflow plume carries a gentle, naturally dispersing freshwater tint into the ocean waves.
    let plumeTurb = gnoise(xz * 0.075 - dir * t * 0.22) * 0.65 + gnoise(xz * 0.19 + vec2f(5.3, -2.9) - dir * t * 0.38) * 0.35;
    let plumeLat = exp(-bankAbs * bankAbs * mix(3.2, 2.4, effSilt));
    let jetPlume = clamp(plumeLat * (1.0 + plumeTurb * 0.35), 0.0, 1.0) * (1.0 - smoothstep(0.30, 0.82, estuaryT));
    let plumeCol = mix(vec3f(0.012, 0.034, 0.028), siltCol * 0.86, smoothstep(0.14, 0.80, effSilt));
    let plumeBody = mix(riverScatter + bedLit * absorb * 0.28, plumeCol * (skyHemi * 1.38 + waterSun * max(Ld.y, 0.0) * 0.68), 0.52 * (1.0 - absorb.r));
    let seaMix = smoothstep(0.16, 0.72, oceanConv - jetPlume * effSilt * 0.22);
    body = mix(mix(riverBody, plumeBody, clamp(estuaryT * 1.15 * jetPlume, 0.0, 1.0)), oceanBody, seaMix);
  }

  // ---- Foam: clear glossy river flow with delicate flow-aligned whitewater ONLY at pier cutwaters, steep riffles & bars ----
  let riffleBase = smoothstep(0.68, 1.40, riffleAmt);
  var riffleMod = patFluvial;
  if (riffleBase > 0.0 && distFade1 > 0.0) {
    riffleMod = mix(patFluvial, clamp(0.45 + 0.65 * gnoise(flowUvA * 2.2), 0.0, 1.0), distFade1);
  }
  let riffleCover = riffleBase * (0.28 + 0.55 * riffleMod);
  let eddyCover = smoothstep(0.68, 0.98, eddyAmt) * smoothstep(1.15, 2.6, speed * flowStageF) * (0.25 + 0.45 * eddyDimple) * (0.22 + 0.26 * floodF);
  let bankLace = smoothstep(0.92 - 0.08 * floodF, 0.995, bankAbs) * (1.0 - seaOpen) * smoothstep(1.25 - 0.45 * floodF, 2.4, speed * flowStageF) * (0.14 + 0.24 * floodF);
  let freshOcean = select(0.0, breakingCompression(jxx, jzz, jxz, F.foamP.x), estuaryT > 0.001);
  // Pier/wake foam from 2D SWE stays tightly sculpted into slender flow-stretched lacy ribbons right off cutwaters & moving bows
  let pierLace = smoothstep(0.18, 0.72, splashFoam) * (0.42 + 0.58 * smoothstep(0.28, 0.80, flowStreak));
  let bgFluvial = clamp(riffleCover * 0.24 + eddyCover * 0.65 + bankLace, 0.0, 0.45) * mix(0.25, 1.0, smoothstep(0.36, 0.84, flowStreak));
  let fluvialFoam = clamp(max(bgFluvial, pierLace * 0.74), 0.0, 0.72);
  var cover = mix(fluvialFoam, max(max(freshOcean * 0.82 * F.foamP.z, shoreBreak * 0.92), barFoam), oceanBlend);
  cover = max(cover, barFoam);
  let dirStreak = mix(1.0, smoothstep(0.25, 0.75, streak), oceanBlend);
  cover *= mix(mix(0.35, 1.0, dirStreak), 1.0, clamp(barFoam + freshOcean + pierLace, 0.0, 1.0));

  let soft = 0.03 + 0.12 * (1.0 - clamp(cover, 0.0, 1.0));
  let patUse = mix(pat, patFluvialRaw, clamp(pierLace * (1.0 - oceanBlend), 0.0, 1.0));
  let fm = smoothstep(1.0 - cover - fw - soft, 1.0 - cover + fw + soft, patUse);
  var foamMask = clamp(fm * smoothstep(0.08, 0.48, cover), 0.0, 1.0) * (0.55 + 0.45 * smoothstep(0.35, 0.88, cover));
  foamMask = max(foamMask, pierLace * (1.0 - oceanBlend) * smoothstep(0.42, 0.80, patFluvialRaw) * 0.56);
  foamMask = max(foamMask, max(freshOcean, barFoam) * smoothstep(0.26, 0.68, pat) * 0.82);
  foamMask = max(foamMask, shoreBreak * (0.58 + 0.42 * smoothstep(0.22, 0.78, pat)));
  foamMask = max(foamMask, cover * 0.18 * oceanBlend * smoothstep(0.35, 0.78, pat));

  let foamTintBase = mix(vec3f(0.84, 0.89, 0.93), vec3f(0.76, 0.71, 0.62), effSilt * 0.52 * (1.0 - oceanBlend));
  let foamAlb = foamTintBase * (0.80 + 0.26 * bub);
  let foamAmb = skyHemi * 1.0;
  let foamAmbN = mix(foamAmb, vec3f(dot(foamAmb, vec3f(0.2126, 0.7152, 0.0722))), 0.85);
  let foamLit = foamAlb * ((sunE * max(dot(nrm, Ld), 0.0) + moonE * max(dot(nrm, lunarDirection()), 0.0)) * 0.318 * 0.5 + foamAmbN * 1.48);

  let effectiveFr = Fr * (1.0 - foamMask * 0.72);
  var col = body * (1.0 - effectiveFr) + refl * effectiveFr + spec + moonSpec;
  col = mix(col, foamLit, foamMask * 0.88);

  let surfaceAlbedo = mix(mix(riverTint, F.waterCol.rgb, oceanBlend), foamAlb, foamMask);
  col += lightningSurface(nrm, V, surfaceAlbedo, 0.23)
    + worldFireSurface(in.world, nrm, V, surfaceAlbedo, mix(0.14, 0.42, foamMask))
    + lightningCloud(reflect(-V, nrm)) * effectiveFr;

  if (estuaryT > 0.001) {
    let swashCol = coastalSwash(col, xz, cwsBed, cwsSwashH, foamLit);
    col = mix(col, swashCol, oceanBlend);
  }
  col = surfaceAir(col, in.world);
  let overSea = smoothstep(-0.08, -0.55, cwsBed) * smoothstep(0.04, 0.22, estuaryT);
  let seaWing = max(smoothstep(0.28, 0.48, estuaryT), overSea);
  let edgeTurb = (gnoise(xz * 0.085 - dir * t * 0.20) * 0.62 + gnoise(xz * 0.23 + vec2f(3.7, -6.1) - dir * t * 0.36) * 0.38) * 0.14;
  // Smooth Gaussian lateral dissolution over open ocean (zero straight ruler-edged highway slab!)
  let latBell = exp(-bankAbs * bankAbs * 3.6) * (1.0 - smoothstep(0.72, 0.99, bankAbs));
  let lateralFade = mix(1.0, clamp(latBell + edgeTurb * latBell * 1.6, 0.0, 1.0), seaWing);
  let axialFade = 1.0 - smoothstep(0.30, 0.82, estuaryT + edgeTurb * 0.65);
  let rippleHold = clamp(length(barSl) * 1.1 + barFoam * 0.55, 0.0, 0.18)
    * (1.0 - smoothstep(0.55, 0.84, estuaryT)) * lateralFade;
  let outAlpha = select(1.0, clamp(axialFade * lateralFade + rippleHold, 0.0, 1.0), estuaryT > 0.02);
  return vec4f(col, outAlpha);
}
`;
