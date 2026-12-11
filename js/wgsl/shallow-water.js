// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 2D GPU Shallow Water Equations (Saint-Venant) solver for river bridge piers, cutwaters,
// harbor pilings/breakwaters, exact sub-meter 3D rock/cliff diffraction & parting,
// angled flat-on vertical rock jets, beach swash, and wave-scaled breaking-surf emitters.
// Runs directly on Layer 2 of the ping-pong surfaceWaveTex array (zero extra texture bindings in water shaders).
import { LAND_SAMPLING } from './terrain.js';

export const SHALLOW_WATER_LIMITS = Object.freeze({
  obstacles: 256,
  reaches: 256,
  hulls: 24,
  spraySpawns: 256,
  sprayParticles: 6144,
  curlSheets: 256,
});

// The longest substep the solver takes: its fluxes are explicit, and at the 0.5 m cell and the 4.6 m/s it caps a wave
// at, a longer one passes its CFL bound. The caller divides a frame into substeps no longer (js/surface-waves.js), so
// the water keeps real time down to a frame of three of them; past that it runs slow sooner than unstable.
export const SHALLOW_WATER_MAX_STEP = 0.032;
export const SHALLOW_WATER_TYPES = /* wgsl */ `
struct SweUniform {
  domain: vec4f,        // cx, cz, extent (256 m), dx (0.5 m)
  prevAndCounts: vec4f, // prevCx, prevCz, counts (obs | reach<<10), flags (bit0=clear, bit1=hasCoast, bit2=hasRiver, bit3=emitSpray) | hulls<<8: each whole under 2^24, exact in an f32
  coastalWin: vec4f,    // coastalCenterX, coastalCenterZ, coastalHalfSpan, fieldSpanM
  forcing: vec4f,       // dt, time, swellDirX, swellDirZ
  seaParams: vec4f,     // swellHs, swellK0, swellOmega, windSpeed
  tide: vec4f,          // x=live sea level (m rel MSL), yz=coastal worldOffset (m), w reserved
};
struct SweObstacle {
  posDir: vec4f,        // cx, cz, ux, uz (unit orientation)
  dims: vec4f,          // halfLen (along u), halfWid (across u), kind (0=box, 1=cutwater pier, 2=cylinder), waterY
};
struct SweReach {
  seg: vec4f,           // ax, az, bx, bz
  hydro: vec4f,         // halfWidth, depth, flowU, flowV
  info: vec4f,          // waterY0, waterY1, estuaryT, pad
};
struct SweHull {
  posVel: vec4f,        // x, z, vx, vz
  dims: vec4f,          // length, beam, draft, signedDisp
};
struct SweSpraySpawn {
  posEnergy: vec4f,     // wx, wy, wz, energy
  velKind: vec4f,       // u, v, upSpeed, kind (0=pier/obstacle, 1=beach plunging curl, 2=rock/cliff/seawall crash)
  dirScale: vec4f,      // shoreDirX, shoreDirZ, ampM, widthM
};
`;

// Pass A: Rasterize exact sub-meter 3D coastal DEM rock/cliff/beach bathymetry + river reaches +
// bridge piers/cutwaters/piles + moving hulls into sweEnv (r = rest depth h0, g = u0, b = v0, a = obs mask).
export const SHALLOW_WATER_ENV_WGSL = SHALLOW_WATER_TYPES + /* wgsl */ `
@group(0) @binding(0) var<uniform> sweU: SweUniform;
@group(0) @binding(1) var coastalShelter: texture_2d<f32>;
@group(0) @binding(2) var coastalSamp: sampler;
@group(0) @binding(3) var<storage, read> sweObstacles: array<SweObstacle>;
@group(0) @binding(4) var<storage, read> sweReaches: array<SweReach>;
@group(0) @binding(5) var<storage, read> sweHulls: array<SweHull>;
@group(0) @binding(6) var sweEnvOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var sweWaterYOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var<uniform> LAND: Land;
@group(0) @binding(9) var elevation: texture_2d<f32>;
@group(0) @binding(10) var<uniform> nearTerrain: NearLand;
@group(0) @binding(11) var<storage, read> nearElevation: array<f32>;
` + LAND_SAMPLING + /* wgsl */ `

fn swePointSeg(p: vec2f, a: vec2f, b: vec2f) -> vec2f {
  let ab = b - a;
  let len2 = max(dot(ab, ab), 1e-6);
  let t = clamp(dot(p - a, ab) / len2, 0.0, 1.0);
  let q = a + ab * t;
  return vec2f(length(p - q), t);
}

fn sweCutwaterSdf(local: vec2f, halfLen: f32, halfWid: f32) -> f32 {
  // Oriented stone bridge pier with pointed triangular cutwaters along +/- local.y (across bridge, into river current).
  let ax = abs(local.x);
  let ay = abs(local.y);
  let bodyY = max(0.0, halfWid - halfLen * 1.15);
  if (ay <= bodyY) {
    return ax - halfLen;
  }
  let tipLen = max(0.25, halfWid - bodyY);
  let t = (ay - bodyY) / tipLen;
  let allowedX = halfLen * max(0.0, 1.0 - t);
  let dSide = (ax - allowedX) * 0.72;
  let dTip = ay - halfWid;
  return max(dSide, dTip);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(sweEnvOut));
  let q = vec2i(id.xy);
  if (any(q >= size)) { return; }

  let p = (vec2f(q) + 0.5 - vec2f(size) * 0.5) * sweU.domain.w + sweU.domain.xy;
  let packed = u32(max(0.0, sweU.prevAndCounts.z) + 0.5);
  let obsCount = packed & 1023u;
  let reachCount = (packed >> 10u) & 1023u;
  let flags = u32(max(0.0, sweU.prevAndCounts.w) + 0.5);
  let hullCount = (flags >> 8u) & 1023u;
  let hasCoast = (flags & 2u) != 0u;
  let hasRiver = (flags & 4u) != 0u;
  let hasDEM = (flags & 16u) != 0u;

  let tideY = sweU.tide.x;
  // 1. Exact sub-meter coastal rock/cliff/beach bathymetry (from live terrain DEM when loaded, 0.5 m resolution!)
  //    combined with long-range headland wave-sheltering rawTransmit from coastalShelter.
  var h0 = -2.0;
  var rawTransmit = 1.0;
  if (hasCoast) {
    let off = abs(p - sweU.coastalWin.xy);
    let inside = 1.0 - smoothstep(sweU.coastalWin.z - 220.0, sweU.coastalWin.z - 20.0, max(off.x, off.y));
    let uv = (p - sweU.tide.yz) / max(sweU.coastalWin.w, 1.0);
    let sh = textureSampleLevel(coastalShelter, coastalSamp, uv, 0.0);
    var bed = mix(-40.0, sh.z, inside);
    if (hasDEM && inside > 0.05) {
      let exactBed = landHeight(p - nearTerrain.grid.yz);
      bed = mix(bed, exactBed, inside);
    }
    h0 = tideY - bed;
    rawTransmit = clamp(mix(1.0, sh.x, inside), 0.0, 1.0);
  }

  // 2. River reaches: parabolic cross-section depth and ambient downstream velocity (u0, v0).
  var u0 = 0.0;
  var v0 = 0.0;
  var riverW = 0.0;
  var waterY = tideY;
  if (hasRiver && reachCount > 0u) {
    var bestDepth = -2.0;
    var bestU = 0.0;
    var bestV = 0.0;
    var bestW = 0.0;
    var bestY = 0.0;
    for (var i = 0u; i < reachCount; i++) {
      let r = sweReaches[i];
      let hw = r.hydro.x;
      let minP = min(r.seg.xy, r.seg.zw) - vec2f(hw + 3.0);
      let maxP = max(r.seg.xy, r.seg.zw) + vec2f(hw + 3.0);
      if (any(p < minP) || any(p > maxP)) { continue; }
      let st = swePointSeg(p, r.seg.xy, r.seg.zw);
      let d = st.x;
      if (d < hw + 2.0) {
        let bankFrac = clamp(d / max(hw, 0.5), 0.0, 1.25);
        // Parabolic channel depth profile tapering smoothly to shallow wet bank edge
        let chDepth = select(-0.4 * (bankFrac - 1.0), r.hydro.y * max(0.08, 1.0 - 0.72 * bankFrac * bankFrac), bankFrac < 1.0);
        let w = 1.0 - smoothstep(0.85, 1.06, bankFrac);
        if (chDepth > bestDepth) {
          bestDepth = chDepth;
          // Velocity peaks in thalweg and slows slightly along banks
          let velProf = mix(0.45, 1.12, max(0.0, 1.0 - bankFrac * bankFrac));
          bestU = r.hydro.z * velProf;
          bestV = r.hydro.w * velProf;
          bestW = w;
          bestY = mix(r.info.x, r.info.y, st.y) + tideY * smoothstep(0.05, 0.55, r.info.z);
        }
      }
    }
    if (bestDepth > h0) {
      h0 = bestDepth;
    }
    if (bestW > 0.01) {
      u0 = bestU * bestW;
      v0 = bestV * bestW;
      riverW = bestW;
      waterY = bestY;
    }
  }

  // 3. Static physical obstructions: stone bridge piers & pointed cutwaters, timber pile bents, harbor pilings.
  var obs = 0.0;
  var obsProx = 0.0;
  let cellSoft = sweU.domain.w * 0.65;
  for (var i = 0u; i < obsCount; i++) {
    let o = sweObstacles[i];
    let rel = p - o.posDir.xy;
    let bound = max(o.dims.x, o.dims.y) + cellSoft + 3.0;
    if (abs(rel.x) > bound || abs(rel.y) > bound) { continue; }
    let u = o.posDir.zw;
    let perp = vec2f(-u.y, u.x);
    let local = vec2f(dot(rel, u), dot(rel, perp));
    var sdf = 10.0;
    if (o.dims.z > 1.5) {
      // Cylinder (timber bridge pile bent, harbor piling)
      sdf = length(rel) - o.dims.x;
    } else if (o.dims.z > 0.5) {
      // Pointed stone cutwater pier
      sdf = sweCutwaterSdf(local, o.dims.x, o.dims.y);
    } else {
      // Oriented rectangular box (solid stone mole, breakwater, abutment)
      let d = abs(local) - o.dims.xy;
      sdf = length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0);
    }
    let m = 1.0 - smoothstep(-cellSoft * 0.35, cellSoft * 0.85, sdf);
    obs = max(obs, m);
    let proxRange = select(2.2, 0.85, o.dims.z > 1.5);
    obsProx = max(obsProx, 1.0 - smoothstep(0.0, proxRange, max(0.0, sdf)));
  }

  // 4. Moving ship & river-barge hulls stamped as dynamic obstacles (generates 3D bow pileup & deflected currents).
  for (var h = 0u; h < hullCount; h++) {
    let hull = sweHulls[h];
    let rel = p - hull.posVel.xy;
    let halfL = max(hull.dims.x * 0.5, 2.0);
    let halfB = max(hull.dims.y * 0.5, 0.8);
    let bound = halfL + cellSoft + 2.5;
    if (abs(rel.x) > bound || abs(rel.y) > bound) { continue; }
    let spd = length(hull.posVel.zw);
    // Only stamp moving hulls into SWE obstacles so stationary/moored craft do not build fake static foam halos
    if (spd < 0.15) { continue; }
    let fwd = hull.posVel.zw / spd;
    let right = vec2f(-fwd.y, fwd.x);
    let s = dot(rel, fwd);
    let y = abs(dot(rel, right));
    let uLong = clamp(s / halfL, -1.0, 1.0);
    let planform = halfB * clamp(1.0 - pow(abs(uLong), 2.2) * 0.85, 0.12, 1.0);
    let sdf = max(abs(s) - halfL, y - planform);
    let m = 1.0 - smoothstep(-cellSoft * 0.3, cellSoft * 0.8, sdf);
    obs = max(obs, m);
    obsProx = max(obsProx, 1.0 - smoothstep(0.0, 1.15, max(0.0, sdf)));
  }

  // Clamp dry-bank elevation to keep half-float precision high around water surface.
  h0 = clamp(h0, -6.0, 48.0);
  textureStore(sweEnvOut, q, vec4f(h0, u0, v0, obs));
  textureStore(sweWaterYOut, q, vec4f(waterY, rawTransmit, obsProx, riverW));
}
`;

// Pass B: Flux-conservative 2D Shallow Water Equations (Saint-Venant) + vorticity confinement + breaking-surf spawn emitter.
export const SHALLOW_WATER_STEP_WGSL = SHALLOW_WATER_TYPES + /* wgsl */ `
@group(0) @binding(0) var<uniform> sweU: SweUniform;
@group(0) @binding(1) var prevSurface: texture_2d_array<f32>;
@group(0) @binding(2) var nextLayer2: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var sweEnv: texture_2d<f32>;
@group(0) @binding(4) var sweWaterY: texture_2d<f32>;
@group(0) @binding(5) var<storage, read_write> sprayCount: atomic<u32>;
@group(0) @binding(6) var<storage, read_write> spraySpawns: array<SweSpraySpawn>;
@group(0) @binding(7) var coastalSlope: texture_2d<f32>;
@group(0) @binding(8) var coastalSamp: sampler;

const SWE_G: f32 = 9.81;

fn sweClean1(x: f32) -> f32 {
  let bits = bitcast<u32>(x) & 0x7fffffffu;
  if ((x != x) || !(x == x) || bits >= 0x7f800000u || abs(x) > 50.0) { return 0.0; }
  return x;
}
fn sweClean4(v: vec4f) -> vec4f {
  return vec4f(sweClean1(v.x), sweClean1(v.y), sweClean1(v.z), clamp(sweClean1(v.w), 0.0, 1.0));
}

fn loadPrev(q: vec2i, size: vec2i, doClear: bool) -> vec4f {
  if (doClear || any(q < vec2i(1)) || any(q >= size - 1)) { return vec4f(0.0); }
  return sweClean4(textureLoad(prevSurface, q, 2, 0));
}

fn loadEnv(q: vec2i, size: vec2i) -> vec4f {
  let cq = clamp(q, vec2i(0), size - 1);
  return textureLoad(sweEnv, cq, 0);
}

fn samplePrevBilinear(qf: vec2f, size: vec2i, doClear: bool) -> vec4f {
  if (doClear) { return vec4f(0.0); }
  let c = clamp(qf, vec2f(1.0), vec2f(size) - 2.001);
  let i0 = vec2i(floor(c));
  let f = c - vec2f(i0);
  let s00 = loadPrev(i0, size, false);
  let s10 = loadPrev(i0 + vec2i(1, 0), size, false);
  let s01 = loadPrev(i0 + vec2i(0, 1), size, false);
  let s11 = loadPrev(i0 + vec2i(1, 1), size, false);
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}

fn sweHash(q: vec2i, frameSeed: u32) -> f32 {
  var h = (bitcast<u32>(q.x) * 73856093u) ^ (bitcast<u32>(q.y) * 19349663u) ^ (frameSeed * 83492791u);
  h = (h ^ (h >> 16u)) * 0x45d9f3bu;
  h = h ^ (h >> 16u);
  return f32(h & 65535u) / 65535.0;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(sweEnv));
  let q = vec2i(id.xy);
  if (any(q >= size)) { return; }

  let flags = u32(max(0.0, sweU.prevAndCounts.w) + 0.5);
  let doClear = (flags & 1u) != 0u;
  let hasCoast = (flags & 2u) != 0u;
  let emitSpray = (flags & 8u) != 0u;

  let dx = max(sweU.domain.w, 0.25);
  let dt = clamp(sweU.forcing.x, 0.0, ${SHALLOW_WATER_MAX_STEP});
  let t = sweU.forcing.y;
  let shift = vec2i(round((sweU.domain.xy - sweU.prevAndCounts.xy) / dx));
  let oldQ = q + shift;

  let envC = loadEnv(q, size);
  let metaC = textureLoad(sweWaterY, q, 0);
  let h0 = envC.x;
  let uAmb = envC.yz;
  let obsC = envC.w;
  let waterY = metaC.x;
  let rawTransmit = clamp(metaC.y, 0.0, 1.0);
  let obsProx = clamp(metaC.z, 0.0, 1.0);
  let ambSpeed = length(uAmb);
  let isRiver = ambSpeed > 0.06;

  // Solid obstacle cell (bridge pier, cutwater, piling, hull): zero velocity, zero displacement.
  if (obsC > 0.72 || h0 < -1.2) {
    textureStore(nextLayer2, q, vec4f(0.0));
    return;
  }

  let envL = loadEnv(q + vec2i(-1, 0), size);
  let envR = loadEnv(q + vec2i(1, 0), size);
  let envD = loadEnv(q + vec2i(0, -1), size);
  let envU = loadEnv(q + vec2i(0, 1), size);

  let solidL = envL.w > 0.55 || envL.x < -0.55;
  let solidR = envR.w > 0.55 || envR.x < -0.55;
  let solidD = envD.w > 0.55 || envD.x < -0.55;
  let solidU = envU.w > 0.55 || envU.x < -0.55;
  let nearSolid = solidL || solidR || solidD || solidU;

  // Load current & neighbor states
  var stC = loadPrev(oldQ, size, doClear);
  // Seed river velocity smoothly from ambient channel flow on clear or freshly shifted border cells
  if (doClear || any(oldQ < vec2i(2)) || any(oldQ >= size - 2)) {
    stC = vec4f(0.0, uAmb.x, uAmb.y, 0.0);
  }

  var stL = loadPrev(oldQ + vec2i(-1, 0), size, doClear);
  var stR = loadPrev(oldQ + vec2i(1, 0), size, doClear);
  var stD = loadPrev(oldQ + vec2i(0, -1), size, doClear);
  var stU = loadPrev(oldQ + vec2i(0, 1), size, doClear);

  // Solid wall mirror state (no-penetration slip reflection for tangent/vorticity terms)
  if (solidL) { stL = vec4f(stC.x, -stC.y, stC.z * 0.88, stC.w); }
  if (solidR) { stR = vec4f(stC.x, -stC.y, stC.z * 0.88, stC.w); }
  if (solidD) { stD = vec4f(stC.x, stC.y * 0.88, -stC.z, stC.w); }
  if (solidU) { stU = vec4f(stC.x, stC.y * 0.88, -stC.z, stC.w); }

  // Effective water depths H = max(0, h0 + eta) with smooth wetting/drying for beaches.
  let hDry = 0.04;
  let HC = max(0.0, h0 + stC.x);
  let HL = max(0.0, select(envL.x, h0, solidL) + stL.x);
  let HR = max(0.0, select(envR.x, h0, solidR) + stR.x);
  let HD = max(0.0, select(envD.x, h0, solidD) + stD.x);
  let HU = max(0.0, select(envU.x, h0, solidU) + stU.x);

  // Cap wave speed for unconditional CFL stability at dx = 0.5 m (cMax = 4.6 m/s => CFL <= 0.30 at 60 FPS)
  let hEffC = min(max(HC, hDry), 2.2);
  let hEffL = min(max(HL, hDry), 2.2);
  let hEffR = min(max(HR, hDry), 2.2);
  let hEffD = min(max(HD, hDry), 2.2);
  let hEffU = min(max(HU, hDry), 2.2);

  let cC = sqrt(SWE_G * hEffC);
  let cL = sqrt(SWE_G * hEffL);
  let cR = sqrt(SWE_G * hEffR);
  let cD = sqrt(SWE_G * hEffD);
  let cU = sqrt(SWE_G * hEffU);

  // 1. True Monotone Rusanov / Local Lax-Friedrichs Finite-Volume Fluxes on Half-Cell Faces (i±1/2, j±1/2):
  //    Couples directly adjacent cells (C <-> L,R,D,U) so 2-dx Nyquist checkerboard ringing is mathematically damped!
  //    At solid faces (cutwater piers, pilings, quay walls): exact zero mass flux and acoustic wall reflection pressure.
  let aR = max(abs(stC.y) + cC, abs(stR.y) + cR);
  let aL = max(abs(stC.y) + cC, abs(stL.y) + cL);
  let aU = max(abs(stC.z) + cC, abs(stU.z) + cU);
  let aD = max(abs(stC.z) + cC, abs(stD.z) + cD);

  let fHR = select(0.5 * (hEffC * stC.y + hEffR * stR.y) - 0.5 * aR * (stR.x - stC.x), 0.0, solidR);
  let fHL = select(0.5 * (hEffL * stL.y + hEffC * stC.y) - 0.5 * aL * (stC.x - stL.x), 0.0, solidL);
  let fHU = select(0.5 * (hEffC * stC.z + hEffU * stU.z) - 0.5 * aU * (stU.x - stC.x), 0.0, solidU);
  let fHD = select(0.5 * (hEffD * stD.z + hEffC * stC.z) - 0.5 * aD * (stC.x - stD.x), 0.0, solidD);

  var etaNew = stC.x - (dt / dx) * ((fHR - fHL) + (fHU - fHD));

  // Acoustic Riemann face elevations (couples pressure gradient to immediate neighbors, zero odd-even decoupling):
  let etaFaceR = select(
    0.5 * (stC.x + stR.x) - 0.5 * (hEffR * stR.y - hEffC * stC.y) / max(aR, 0.6),
    stC.x + clamp((hEffC * stC.y) / max(cC, 0.8), -0.18, 0.22),
    solidR
  );
  let etaFaceL = select(
    0.5 * (stL.x + stC.x) - 0.5 * (hEffC * stC.y - hEffL * stL.y) / max(aL, 0.6),
    stC.x - clamp((hEffC * stC.y) / max(cC, 0.8), -0.22, 0.18),
    solidL
  );
  let etaFaceU = select(
    0.5 * (stC.x + stU.x) - 0.5 * (hEffU * stU.z - hEffC * stC.z) / max(aU, 0.6),
    stC.x + clamp((hEffC * stC.z) / max(cC, 0.8), -0.18, 0.22),
    solidU
  );
  let etaFaceD = select(
    0.5 * (stD.x + stC.x) - 0.5 * (hEffC * stC.z - hEffD * stD.z) / max(aD, 0.6),
    stC.x - clamp((hEffC * stC.z) / max(cC, 0.8), -0.22, 0.18),
    solidD
  );

  // 2. Semi-Lagrangian advection of velocity (u, v) and foam along live SWE velocity:
  let velOld = stC.yz;
  let backPos = vec2f(oldQ) - clamp(velOld * (dt / dx), vec2f(-1.5), vec2f(1.5));
  let adv = samplePrevBilinear(backPos, size, doClear);
  var uNew = adv.y;
  var vNew = adv.z;
  var foamNew = adv.w;

  // 3. Pressure gradient acceleration (-g * grad(eta)) from Riemann face states:
  let dEtaDx = (etaFaceR - etaFaceL) / dx;
  let dEtaDz = (etaFaceU - etaFaceD) / dx;
  let wetMask = smoothstep(-0.08, 0.10, max(h0 + etaNew, max(HL, max(HR, max(HD, HU)))));
  uNew -= SWE_G * dEtaDx * dt * wetMask;
  vNew -= SWE_G * dEtaDz * dt * wetMask;

  // Mild physical kinematic eddy viscosity on velocity to keep streamlines silky-smooth around piers & pilings
  let velAvg = 0.25 * (stL.yz + stR.yz + stD.yz + stU.yz);
  let viscBlend = clamp(0.18 * dt / (dx * dx), 0.0, 0.10);
  uNew = mix(uNew, velAvg.x, viscBlend);
  vNew = mix(vNew, velAvg.y, viscBlend);

  // 4. Vorticity confinement (strictly localized to shed vortex wakes behind piers — silent in laminar channel flow!):
  let omegaC = ((stR.z - stL.z) - (stU.y - stD.y)) / (2.0 * dx);
  if (isRiver && abs(omegaC) > 0.55) {
    let stLL = loadPrev(oldQ + vec2i(-2, 0), size, doClear);
    let stRR = loadPrev(oldQ + vec2i(2, 0), size, doClear);
    let stDD = loadPrev(oldQ + vec2i(0, -2), size, doClear);
    let stUU = loadPrev(oldQ + vec2i(0, 2), size, doClear);
    let omegaL = abs(((stC.z - stLL.z) - (loadPrev(oldQ + vec2i(-1, 1), size, doClear).y - loadPrev(oldQ + vec2i(-1, -1), size, doClear).y)) / (2.0 * dx));
    let omegaR = abs(((stRR.z - stC.z) - (loadPrev(oldQ + vec2i(1, 1), size, doClear).y - loadPrev(oldQ + vec2i(1, -1), size, doClear).y)) / (2.0 * dx));
    let omegaD = abs(((loadPrev(oldQ + vec2i(1, -1), size, doClear).z - loadPrev(oldQ + vec2i(-1, -1), size, doClear).z) - (stC.y - stDD.y)) / (2.0 * dx));
    let omegaU = abs(((loadPrev(oldQ + vec2i(1, 1), size, doClear).z - loadPrev(oldQ + vec2i(-1, 1), size, doClear).z) - (stUU.y - stC.y)) / (2.0 * dx));
    let gradW = vec2f(omegaR - omegaL, omegaU - omegaD) / (2.0 * dx);
    let gLen = length(gradW);
    if (gLen > 1e-3) {
      let N = gradW / gLen;
      let vortEps = 0.14 * dx * smoothstep(0.55, 1.8, abs(omegaC));
      let vortForce = vec2f(N.y * omegaC, -N.x * omegaC) * vortEps;
      uNew += clamp(vortForce.x, -1.2, 1.2) * dt;
      vNew += clamp(vortForce.y, -1.2, 1.2) * dt;
    }
  }

  // 5. Physical bottom friction (Manning/Chezy quadratic drag):
  let spdNew = length(vec2f(uNew, vNew));
  let dragCoeff = select(0.020, 0.048, HC < 0.35);
  let drag = exp(-dragCoeff * spdNew / max(HC, 0.12) * dt);
  uNew *= drag;
  vNew *= drag;

  // 6. River current maintenance & smooth aquadynamic cutwater bow cushion + parting:
  var pierBowImpact = 0.0;
  if (isRiver) {
    let restoreRate = mix(0.75, 0.12, max(obsProx, select(0.0, 1.0, nearSolid)));
    let blend = 1.0 - exp(-restoreRate * dt);
    uNew = mix(uNew, uAmb.x, blend);
    vNew = mix(vNew, uAmb.y, blend);
    if (nearSolid) {
      let wallN = normalize(vec2f(
        select(0.0, -1.0, solidR) + select(0.0, 1.0, solidL),
        select(0.0, -1.0, solidU) + select(0.0, 1.0, solidD)
      ) + vec2f(1e-5, 0.0));
      // wallN points FROM solid INTO water; upstream nose receives positive impact (-dot(uAmb, wallN) > 0), lee side drops
      let flowDot = dot(uAmb, wallN);
      let impact = max(0.0, -flowDot);
      let leeWake = max(0.0, flowDot);
      pierBowImpact = impact;
      // 3D CFD free-surface stagnation bow pillow (+v^2/2g) upstream & Bernoulli lee trough downstream of piers/pilings
      let bowHead = min(0.24, impact * impact / (2.0 * SWE_G) * 2.4);
      let leeDrop = -min(0.11, leeWake * leeWake / (2.0 * SWE_G) * 1.1);
      etaNew += ((bowHead + leeDrop) - etaNew * 0.22) * min(1.0, dt * 4.2);
      // Clean tangential parting along cutwater faces (no wall penetration)
      let vn = dot(vec2f(uNew, vNew), wallN);
      if (vn < 0.0) {
        uNew -= wallN.x * vn;
        vNew -= wallN.y * vn;
      }
    }
    // Gentle restoring damping on eta so mean river surface stays anchored while 3D diverging V-wakes travel cleanly
    etaNew *= exp(-0.28 * dt);
  } else if (hasCoast) {
    // 7. Shallow coastal ocean: real 0.5 m wave propagation around exact sub-meter rock prows, coves,
    //    cliffs, and beaches. Respects coastalShelter rawTransmit strictly so sheltered harbors stay calm!
    let exposure = smoothstep(0.30, 0.78, rawTransmit);
    let p = (vec2f(q) + 0.5 - vec2f(size) * 0.5) * dx + sweU.domain.xy;
    let swellDir = sweU.forcing.zw;
    let hs = clamp(sweU.seaParams.x, 0.0, 3.6) * exposure;
    let k0 = sweU.seaParams.y;
    let omega = sweU.seaParams.z;
    let phase = dot(p, swellDir) * k0 - t * omega;
    let targetAmp = min(0.68, hs * 0.30);
    let targetEta = targetAmp * sin(phase);
    let cOrb = sqrt(SWE_G * clamp(h0, 0.25, 8.0));
    let targetU = (SWE_G / max(cOrb, 1.0)) * targetEta * swellDir.x;
    let targetV = (SWE_G / max(cOrb, 1.0)) * targetEta * swellDir.y;
    // Drive out to h0 = 26 m so sheer volcanic cliffs (e.g. Saba, dropping straight to 15 m depth!)
    // receive full live 0.5 m SWE waves that wrap around crags, part off rock prows, and slam into flat walls!
    let driveBand = smoothstep(2.0, 6.2, h0) * (1.0 - smoothstep(18.0, 28.0, h0)) * exposure * select(1.0, 0.0, nearSolid);
    if (driveBand > 0.01 && hs > 0.08) {
      let kDrive = 1.0 - exp(-1.65 * driveBand * dt);
      etaNew = mix(etaNew, targetEta, kDrive);
      uNew = mix(uNew, targetU, kDrive);
      vNew = mix(vNew, targetV, kDrive);
    }
    // Unified bow-parting vs flat-on cliff stagnation physics directly at exact 0.5 m rock contours!
    if (nearSolid && hs > 0.12 && exposure > 0.18) {
      let wGrad = vec2f(envL.x - envR.x, envD.x - envU.x) / (2.0 * dx) + vec2f(envR.w - envL.w, envU.w - envD.w) * 1.4;
      let wSlope = length(wGrad);
      if (wSlope > 0.20) {
        let outH = -wGrad / wSlope; // exact 0.5 m outward seaward normal of the rock/wall
        let tangH = vec2f(-outH.y, outH.x);
        let incOrb = swellDir * (max(0.0, sin(phase)) * sqrt(SWE_G * clamp(hs, 0.15, 3.6)) * 0.62);
        let vWave = vec2f(uNew, vNew) * 0.65 + incOrb;
        let vNorm = max(0.0, -dot(vWave, outH));
        let vTang = dot(vWave, tangH);
        let vMag = max(length(vWave), 0.20);
        let flatness = clamp(vNorm / vMag, 0.0, 1.0);
        let parting = clamp(abs(vTang) / vMag, 0.0, 1.0);
        // Flat-on wall builds Bernoulli stagnation pileup (v_n^2 / 2g); oblique rock prow parts flow smoothly tangentially!
        let stagHead = min(0.55, (vNorm * vNorm / (2.0 * SWE_G)) * mix(1.2, 2.6, flatness * flatness));
        etaNew += (stagHead - etaNew * 0.18) * min(1.0, dt * 4.5);
        // Slip reflection + tangential bow-parting acceleration along the exact rock flank
        let vnCur = dot(vec2f(uNew, vNew), outH);
        if (vnCur < 0.0) {
          uNew -= outH.x * vnCur * (1.0 + 0.25 * flatness);
          vNew -= outH.y * vnCur * (1.0 + 0.25 * flatness);
        }
        let partPush = sign(vTang) * min(2.2, abs(vTang) * 0.35 + vNorm * 0.45) * parting;
        uNew += tangH.x * partPush * min(1.0, dt * 3.5);
        vNew += tangH.y * partPush * min(1.0, dt * 3.5);
      }
    }
    // Sheltered harbors & deep open ocean damp smoothly to zero so coastalWaveState & surfaceWaves shine cleanly
    let shelterDamp = 1.0 - exposure;
    let deepDamp = smoothstep(22.0, 34.0, h0);
    let dampRate = mix(0.18, 3.4, max(deepDamp, shelterDamp * 0.88));
    etaNew *= exp(-dampRate * dt);
    let velDamp = exp(-mix(0.12, 3.6, max(deepDamp, shelterDamp * 0.70)) * dt);
    uNew *= velDamp;
    vNew *= velDamp;
    // Never pull shallow coastal water troughs below the shallow sandy harbor floor
    if (h0 > 0.05) {
      let minEta = -min(0.42, h0 * mix(0.14, 0.44, exposure));
      etaNew = max(etaNew, minEta);
    }
  }

  // Soft sponge boundary along the 256 m scrolling window rim (prevents edge reflections)
  let edgeFrac = max(abs((vec2f(q) + 0.5) / vec2f(size) - 0.5).x, abs((vec2f(q) + 0.5) / vec2f(size) - 0.5).y);
  let sponge = smoothstep(0.41, 0.495, edgeFrac);
  if (sponge > 0.0) {
    etaNew *= (1.0 - sponge * 0.45);
    uNew = mix(uNew, uAmb.x, sponge * 0.45);
    vNew = mix(vNew, uAmb.y, sponge * 0.45);
    foamNew *= (1.0 - sponge * 0.45);
  }

  // Clamp physical bounds for guaranteed stability
  etaNew = clamp(etaNew, -0.85, 0.95);
  let velMag = length(vec2f(uNew, vNew));
  if (velMag > 5.0) {
    let sc = 5.0 / velMag;
    uNew *= sc;
    vNew *= sc;
  }
  // Dry cells above swash water level cannot hold velocity
  if (h0 + etaNew <= 0.02) {
    uNew *= 0.25;
    vNew *= 0.25;
  }

  // 8. Advected whitewater foam: strictly localized to real cutwater collars, strong pier shear wakes, and exposed surf!
  //    Zero uniform background river froth and zero fake foam lines on calm sheltered docks.
  let exposureFoam = smoothstep(0.32, 0.78, rawTransmit);
  let divU = ((stR.y - stL.y) + (stU.z - stD.z)) / (2.0 * dx);
  let conv = max(0.0, -divU);
  let slopeMag = length(vec2f(dEtaDx, dEtaDz));
  let pierCollar = select(
    0.0,
    clamp(smoothstep(0.32, 1.45, pierBowImpact) * 0.85 + smoothstep(0.45, 2.0, conv) * 0.35 + max(0.0, etaNew - 0.035) * 2.8, 0.0, 0.85),
    isRiver && nearSolid
  );
  // Slender separation ribbons peeling off cutwater shoulders ONLY in genuine high-vorticity pier shear (zero white blanket!)
  let shoulderShear = select(
    0.0,
    smoothstep(0.55, 1.9, abs(omegaC)) * smoothstep(0.55, 1.65, ambSpeed) * smoothstep(0.04, 0.72, obsProx) * 0.72,
    isRiver
  );
  // Shallow ocean wave breaking strictly on exposed shallow surf & rock contact (never whitening deep cliff water!)
  let breakRatio = select(0.0, max(0.0, etaNew) / max(h0, 0.28), !isRiver && h0 > -0.15 && h0 < 2.2);
  let surfBreak = select(
    0.0,
    (smoothstep(0.38, 0.82, breakRatio) + smoothstep(0.32, 0.74, slopeMag) * smoothstep(2.2, 0.25, h0)) * exposureFoam,
    !isRiver && h0 > -0.20 && h0 < 2.4
  );

  let foamGen = (pierCollar * 1.95 + shoulderShear * 1.45 + surfBreak * 1.65) * dt;
  let foamDecay = select(0.62, 0.46, isRiver);
  foamNew = clamp(foamNew * exp(-foamDecay * dt) + foamGen, 0.0, 1.0);
  // Calm sheltered harbors and deep open sea clear foam cleanly
  if (!isRiver && (h0 > 5.0 || exposureFoam < 0.05)) { foamNew *= exp(-3.5 * dt); }

  // 9. Tier 3 GPU Physical Breaking Wave & Exact 3D Rock-Shape Impact Emitters:
  //    Uses the EXACT 0.5 m rock surface normal (rockOutH, rockN3.y) + planform curvature (convex prow vs concave gully)
  //    to split impacts with the exact same physics as a ship bow:
  //      - kind = 1.0 : Exposed sandy beach plunging crest (glassy rolling arch -> frothy lip)
  //      - kind = 2.0 : Flat-on / angled rock face vertical shoot (scales with wave height, flatness^2, ramp angle & pocket focus!)
  //      - kind = 3.0 : Oblique rock-prow / flank bow-parting wave (sleek glassy shoulder sweeping tangentially around the rock!)
  //    Strictly gated to exposed coasts (rawTransmit > 0.36) so calm harbors and sheltered coves stay serene.
  if (emitSpray && hasCoast && !isRiver && rawTransmit > 0.36 && h0 > -1.8 && h0 < 12.5) {
    let p = (vec2f(q) + 0.5 - vec2f(size) * 0.5) * dx + sweU.domain.xy;
    let offC = abs(p - sweU.coastalWin.xy);
    let inCoast = 1.0 - smoothstep(sweU.coastalWin.z - 220.0, sweU.coastalWin.z - 20.0, max(offC.x, offC.y));
    let slSample = textureSampleLevel(coastalSlope, coastalSamp, (p - sweU.tide.yz) / max(sweU.coastalWin.w, 1.0), 0.0);
    let gxCoarse = slSample.y * inCoast;
    let gzCoarse = slSample.z * inCoast;
    let gCoarse = length(vec2f(gxCoarse, gzCoarse));
    let bedSmooth = mix(-40.0, slSample.x, inCoast);
    // Exact 0.5 m local rock/cliff/boulder/seawall gradient directly from high-res sweEnv!
    let grad05 = vec2f(envL.x - envR.x, envD.x - envU.x) / (2.0 * dx) + vec2f(envR.w - envL.w, envU.w - envD.w) * 1.4;
    let slope05 = length(grad05);
    let gFine = max(max(gCoarse, slSample.w * inCoast), slope05);
    let hsCoast = clamp(sweU.seaParams.x + sweU.seaParams.w * 0.075, 0.0, 4.4);
    if (inCoast > 0.2 && hsCoast > 0.24 && gFine > 0.015) {
      let swellDir = normalize(sweU.forcing.zw + vec2f(1e-5, 0.0));
      let coarseShore = select(swellDir, vec2f(gxCoarse, gzCoarse) / max(gCoarse, 1e-4), gCoarse > 0.0015);
      // Prefer exact 0.5 m rock normal whenever a steep rock face/outcrop/wall is present!
      let shoreDir = select(coarseShore, grad05 / max(slope05, 1e-4), slope05 > 0.14);
      let rockOutH = -shoreDir; // outward seaward horizontal normal of the rock
      let rockTang = vec2f(-rockOutH.y, rockOutH.x);
      let rockN3 = normalize(vec3f(rockOutH.x * slope05, 1.0, rockOutH.y * slope05));
      let wallSteep = sqrt(max(0.0, 1.0 - rockN3.y * rockN3.y));
      let rockMask = smoothstep(0.18, 0.34, gFine);
      let isRockOrWall = (rockMask > 0.42 || slope05 > 0.24 || (obsProx > 0.30 && rawTransmit > 0.42));
      let k0 = sweU.seaParams.y;
      let omega = sweU.seaParams.z;
      let frameSeed = u32(t * 60.0);
      let seed = sweHash(q, frameSeed);

      // Strict waterline rock-contact gate: NEVER spawn rock splashes out in open water above submerged slopes!
      // Exposed dry rock or solid obstacle MUST exist within 0.5..1.5 m directly shoreward along shoreDir.
      let envA1 = loadEnv(q + vec2i(round(shoreDir * 1.0)), size);
      let envA2 = loadEnv(q + vec2i(round(shoreDir * 2.0)), size);
      let envA3 = loadEnv(q + vec2i(round(shoreDir * 3.0)), size);
      let rockAtWall = nearSolid || envA1.x < 0.28 || envA2.x < 0.12 || envA3.x < -0.04 || envA1.w > 0.45 || envA2.w > 0.45;

      if (isRockOrWall && rockAtWall && h0 > -0.70 && h0 < 2.25) {
        // Measure local 0.5 m rock planform curvature along ±1.5 m tangent flanks:
        // concave gully (+curv) funnels waves & shoots higher; convex rock prow (-curv) parts waves like a ship bow!
        let tOff = vec2i(round(rockTang * 3.0));
        let bedC = -h0;
        let bedTL = -loadEnv(q - tOff, size).x;
        let bedTR = -loadEnv(q + tOff, size).x;
        let curv = clamp((0.5 * (bedTL + bedTR) - bedC) * 0.45, -1.0, 1.0);
        let concaveFocus = max(0.0, curv);
        let prowSharp = max(0.0, -curv);

        let kR = clamp(k0 * 1.12, 0.06, 0.115);
        let omegaR = omega * 1.05;
        let psiIn = dot(p, swellDir) * kR - t * omegaR;
        let crestWave = smoothstep(0.46, 0.98, cos(psiIn - 0.10));
        // Physical incoming wave velocity scales directly with sqrt(g * Hs) + live SWE momentum!
        let waveSpeed = sqrt(SWE_G * clamp(hsCoast, 0.15, 4.4)) * (0.45 + 0.55 * crestWave);
        let vWave = swellDir * waveSpeed * 0.72 + vec2f(uNew, vNew) * 0.55;
        let vNormal = max(0.0, -dot(vWave, rockOutH));
        let vTang = dot(vWave, rockTang);
        let vMag = max(length(vWave), 0.25);
        let flatness = clamp(vNormal / vMag, 0.0, 1.0);
        let parting = clamp(abs(vTang) / vMag, 0.0, 1.0);
        let wallZone = smoothstep(2.35, 0.20, h0) * smoothstep(-0.70, 0.04, h0);
        let waveScale = clamp(hsCoast / 1.35, 0.20, 2.20);
        let baseImpact = clamp((crestWave * 0.92 + surfBreak * 0.30 + max(0.0, etaNew) * 0.85) * rawTransmit * wallZone * waveScale, 0.0, 2.0);
        // Anchor spawn flush against the rock waterline contact rather than floating seaward in front of the cliff!
        let contactStep = clamp(max(0.0, h0) / max(slope05, 0.45), 0.0, 1.15);
        let hitP = p + shoreDir * contactStep;

        // Split by rock geometry & incidence angle:
        // (a) Flat-on / angled direct hit on steep face or concave pocket -> shoots water UP along rock face!
        // (b) Oblique grazing hit or sharp convex rock prow -> parts wave smoothly around the rock like a ship bow!
        let flatScore = flatness * (0.78 + 0.45 * concaveFocus) * (0.45 + 0.55 * wallSteep);
        let partScore = parting * (0.78 + 0.55 * prowSharp);

        if (flatScore >= partScore && flatness > 0.44 && baseImpact > 0.24 && seed > 0.945) {
          let slot = atomicAdd(&sprayCount, 1u);
          if (slot < ${SHALLOW_WATER_LIMITS.spraySpawns}u) {
            // Angled rock ramp (n_y in 0.2..0.7) launches higher than a flat terrace; scales strictly with vNormal ~ sqrt(g*Hs)!
            let rampBoost = 0.80 + 0.56 * sin(clamp(rockN3.y, 0.05, 0.92) * 3.14159);
            let upVel = clamp(vNormal * (0.70 + 1.12 * flatness * flatness) * rampBoost * (1.0 + 0.45 * concaveFocus), 0.80, 8.4);
            let ampM = clamp((0.22 + 0.22 * hsCoast) * (0.65 + 0.55 * flatness), 0.20, 0.95);
            let widthM = clamp(1.6 + hsCoast * 0.85, 1.6, 3.8);
            // Rebounds gently seaward along rockOutH + carries oblique tangential momentum along rockTang
            let vx = rockOutH.x * (0.45 + vNormal * 0.40 * wallSteep) + rockTang.x * (vTang * 0.28);
            let vz = rockOutH.y * (0.45 + vNormal * 0.40 * wallSteep) + rockTang.y * (vTang * 0.28);
            spraySpawns[slot] = SweSpraySpawn(
              vec4f(hitP.x, waterY + max(0.0, etaNew) + 0.04, hitP.y, clamp(baseImpact * (0.72 + 0.58 * flatness), 0.28, 1.9)),
              vec4f(vx, vz, upVel, 2.0),
              vec4f(shoreDir.x, shoreDir.y, ampM, widthM)
            );
          }
        } else if (parting > 0.36 && baseImpact > 0.24 && seed > 0.968) {
          // Oblique rock-prow / flank bow-parting wave (kind = 3.0): sleek glassy shoulder streaming tangentially past the rock!
          let slot = atomicAdd(&sprayCount, 1u);
          if (slot < ${SHALLOW_WATER_LIMITS.spraySpawns}u) {
            let tSign = select(-1.0, 1.0, vTang >= 0.0);
            let partSpeed = clamp(abs(vTang) * 0.85 + vNormal * 0.45, 0.8, 4.2);
            let vx = rockTang.x * tSign * partSpeed + rockOutH.x * (0.38 + vNormal * 0.38);
            let vz = rockTang.y * tSign * partSpeed + rockOutH.y * (0.38 + vNormal * 0.38);
            let upVel = clamp(0.50 + vNormal * 0.60, 0.40, 2.1);
            let ampM = clamp((0.20 + 0.16 * hsCoast) * (0.72 + 0.35 * parting), 0.18, 0.72);
            let widthM = clamp(1.8 + hsCoast * 0.95, 1.8, 4.2);
            // Encode tangential flow direction in dirScale.xy so the 3D rolling shoulder stretches along the rock flank!
            let flowDir = normalize(vec2f(vx, vz) + vec2f(1e-5, 0.0));
            spraySpawns[slot] = SweSpraySpawn(
              vec4f(hitP.x, waterY + max(0.0, etaNew), hitP.y, clamp(baseImpact * 0.85, 0.22, 1.5)),
              vec4f(vx, vz, upVel, 3.0),
              vec4f(flowDir.x, flowDir.y, ampM, widthM)
            );
          }
        }
      } else if (!isRockOrWall && h0 > 0.30 && h0 < 4.5) {
        let onshoreAlign = clamp(dot(swellDir, shoreDir) * 0.72 + 0.45, 0.0, 1.0);
        let exposure = clamp(rawTransmit * (0.25 + 0.75 * onshoreAlign), 0.0, 1.0);
        if (exposure > 0.25) {
          // Sandy / gentle beach plunging curling wave: scales physically with hsCoast!
          let hSmooth = max(0.0, sweU.tide.x - bedSmooth);
          let breakDepth = clamp(1.4 + 1.42 * hsCoast * exposure, 1.6, 6.2);
          let plungeWin = smoothstep(breakDepth * 1.38, breakDepth * 0.72, hSmooth) * smoothstep(0.28, breakDepth * 0.48, hSmooth);
          let hNorm = clamp(hSmooth / 16.0, 0.0, 1.0);
          let dragLag = 3.6 * (1.0 - rockMask) * (1.0 - sqrt(hNorm + 0.032));
          let psi = dot(p, swellDir) * k0 + dragLag - t * omega;
          let theta = psi - 0.85 * cos(psi);
          let lipHit = smoothstep(0.70, 0.98, cos(theta - 0.36));
          let curlEnergy = clamp((lipHit * plungeWin * 0.95 + surfBreak * 0.40) * exposure * clamp(hsCoast / 1.25, 0.22, 1.6), 0.0, 1.6);
          // Only emit delicate offshore wind-whipped lip spindrift on genuinely steep pitching beach crests (zero shallow confetti!)
          if (curlEnergy > 0.56 && lipHit > 0.42 && seed > 0.986) {
            let slot = atomicAdd(&sprayCount, 1u);
            if (slot < ${SHALLOW_WATER_LIMITS.spraySpawns}u) {
              let cPhase = sqrt(SWE_G * clamp(hSmooth, 0.4, 3.8));
              let vx = shoreDir.x * cPhase * 0.76 + uNew * 0.25;
              let vz = shoreDir.y * cPhase * 0.76 + vNew * 0.25;
              let upVel = clamp(0.65 + sqrt(curlEnergy) * (1.15 + 0.32 * hsCoast), 0.65, 2.8);
              let ampM = clamp(0.24 + hsCoast * 0.24 * curlEnergy, 0.24, 0.96);
              let widthM = clamp(2.8 + hsCoast * 1.35, 2.8, 5.8);
              spraySpawns[slot] = SweSpraySpawn(
                vec4f(p.x, waterY + max(0.0, etaNew) + ampM * 0.12, p.y, curlEnergy),
                vec4f(vx, vz, upVel, 1.0),
                vec4f(shoreDir.x, shoreDir.y, ampM, widthM)
              );
            }
          }
        }
      }
    }
  }

  textureStore(nextLayer2, q, vec4f(etaNew, uNew, vNew, foamNew));
}
`;
