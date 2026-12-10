// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Tier 3 GPU physical 3D breaking-wave curling lips, rock/cliff/seawall crashing sheets,
// and volumetric 3D sunlit mist ellipsoids + ballistic droplet arcs driven directly by 2D SWE
// emitters (zero CPU per-frame loop, zero flat billboard cards).
import { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { SPINDRIFT_VOLUME } from './spindrift.js';
import { SHALLOW_WATER_LIMITS } from './shallow-water.js';

export const SURF_SPRAY_COUNT = SHALLOW_WATER_LIMITS.sprayParticles;
export const SURF_SPRAY_STRIDE = 64; // 4 x vec4f per particle
export const SURF_CURL_COUNT = SHALLOW_WATER_LIMITS.curlSheets;
export const SURF_CURL_STRIDE = 64; // 4 x vec4f per 3D curling breaker / rock-crash sheet
export const SURF_CURL_SEGS_U = 12;
export const SURF_CURL_SEGS_Q = 10;
export const SURF_CURL_VERTS = SURF_CURL_SEGS_U * SURF_CURL_SEGS_Q * 6;

const SURF_SPAWN_STRUCT = /* wgsl */ `
struct SprayControl {
  step: vec4f, // dt, reset, frameCounter, active
};
struct SweSpraySpawn {
  posEnergy: vec4f, // wx, wy, wz, energy
  velKind: vec4f,   // u, v, upSpeed, kind (1=beach plunging curl, 2=rock/cliff/seawall crash)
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
  extra: vec4f,     // isDrop (0=volumetric 3D mist, 1=ballistic droplet), dirX, dirZ, spread
};
`;

// ---- 1. Physical 3D Curling Wave Lips & Rock-Crash Plume Sheets (Compute Update) ----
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
      // Stagger spawns smoothly across the pool so individual peeling curls & rock bursts stay distinct
      if (curlRand(baseSeed) < 0.075) {
        let sIdx = pcgHash(baseSeed + 11u) % nSpawns;
        let sp = spawns[sIdx];
        let kind = sp.velKind.w;
        if (kind > 0.5 && sp.posEnergy.w > 0.32) {
          let r1 = curlRand(baseSeed + 19u);
          let r2 = curlRand(baseSeed + 31u);
          let r3 = curlRand(baseSeed + 47u);
          let isRock = kind > 1.5;
          let dir2 = normalize(sp.dirScale.xy + vec2f(1e-5, 0.0));
          let tang = vec2f(-dir2.y, dir2.x);
          let jitterAlong = (r1 - 0.5) * sp.dirScale.w * 0.45;
          let origin = vec3f(
            sp.posEnergy.x + tang.x * jitterAlong,
            sp.posEnergy.y - select(0.10, 0.22, isRock),
            sp.posEnergy.z + tang.y * jitterAlong
          );
          let life = select(mix(0.85, 1.45, r2), mix(0.72, 1.28, r2), isRock);
          let ampM = sp.dirScale.z * mix(0.80, 1.15, r3);
          let widthM = sp.dirScale.w * mix(0.75, 1.15, r1);
          let peelBias = (r2 - 0.5) * 0.48;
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

// ---- 2. Physical 3D Curling Wave Lips & Rock-Crash Plume Sheets (3D Parametric Mesh Render) ----
export const SURF_CURL_RENDER_WGSL = FRAME_WGSL + ATMO_CORE_WGSL + SURF_SPAWN_STRUCT + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(5) var<storage, read> curls: array<SurfCurl>;
` + SKY_RENDER_FUNCS + /* wgsl */ `

struct CurlVSOut {
  @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,       // u in [0,1] along crest, q in [0,1] base to plunging tip
  @location(3) params: vec4f,   // lifeFrac, energy, seed, kind
};

fn surfCurlPoint(c: SurfCurl, uSigned: f32, q: f32) -> vec3f {
  let age = c.originAge.w;
  let life = max(c.velLife.w, 0.01);
  let tNorm = clamp(age / life, 0.0, 1.0);
  let shore = normalize(c.dirAmp.xy + vec2f(1e-5, 0.0));
  let tang = vec2f(-shore.y, shore.x);
  let amp = c.dirAmp.z;
  let halfW = c.dirAmp.w * 0.5;
  let isRock = c.params.z > 1.5;
  let archProfile = max(0.0, 1.0 - uSigned * uSigned);
  let edgeArch = pow(archProfile, 0.58);
  let ripple = 0.08 * sin(uSigned * 7.5 + c.params.y + q * 4.0) * amp;

  if (!isRock) {
    // Physical 3D plunging beach barrel:
    // Advances shoreward at phase speed while curling over through a hollow 175 deg cylindrical arch and plunging down!
    let peelT = clamp(tNorm + uSigned * c.params.w * 0.45, 0.0, 1.0);
    let advDist = length(c.velLife.xz) * age * 0.72;
    let baseCenter = c.originAge.xyz + vec3f(shore.x, 0.0, shore.y) * advDist;
    // Radius grows as crest peaks, then collapses as the barrel plunges into the bore
    let R = amp * (0.48 + 0.52 * sin(peelT * 2.35)) * (0.45 + 0.55 * edgeArch);
    // Total curl angle increases smoothly from rising lip (95 deg) -> full hollow barrel (195 deg) -> plunging impact (230 deg)
    let curlAngle = mix(1.55, 3.85, smoothstep(0.0, 0.85, peelT));
    let phi = q * curlAngle;
    // Hollow tube cross-section: starts embedded behind crest (-shore), rises up (+Y), pitches forward (+shore), hooks down!
    let fwd = (1.0 - cos(phi)) * R * 1.18 + q * peelT * amp * 0.55;
    let up = sin(phi) * R * 1.02 + (1.0 - q) * amp * 0.16 - q * q * peelT * peelT * amp * 0.85;
    // Slight natural seaward bow at ends of the peeling crest
    let bow = -uSigned * uSigned * halfW * 0.14;
    let along = uSigned * halfW * (0.92 + 0.24 * peelT);
    let windDrift = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * (F.windP[0].z * 0.045 * age * q * q);
    return baseCenter
      + vec3f(tang.x * along + shore.x * (fwd + bow), up + ripple * q, tang.y * along + shore.y * (fwd + bow))
      + windDrift;
  } else {
    // Physical 3D steep rock / cliff / seawall crashing splash crown:
    // Organic domed & feathered splash fan shooting upward from impact, arching seaward under gravity, and shattering!
    let finger = 0.72 + 0.28 * sin(uSigned * 11.0 + c.params.y * 1.7) * cos(uSigned * 5.0 - c.params.y);
    let tFlight = age * (0.28 + 0.72 * q) * (0.90 + 0.16 * finger);
    // Taper fan smoothly into an arched dome/crown (never a rectangular column!)
    let crownTaper = sin(clamp(q * 0.92 + 0.08, 0.0, 1.0) * 3.14159);
    let spreadFan = uSigned * halfW * (0.28 + 0.58 * crownTaper + 0.24 * tNorm);
    let outFlare = (0.35 + 1.15 * q) * (0.35 + 0.65 * edgeArch);
    // Launch velocity: tapered strongly at sides so outer tendrils stay low while center plume spikes upward
    let vy0 = c.velLife.y * (0.35 + 0.75 * edgeArch * finger);
    let vx0 = c.velLife.x * outFlare + tang.x * uSigned * (0.8 + c.params.x * 0.75);
    let vz0 = c.velLife.z * outFlare + tang.y * uSigned * (0.8 + c.params.x * 0.75);
    let windPush = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * (F.windP[0].z * 0.14 * tFlight * tFlight * q);
    let ballPos = c.originAge.xyz
      + vec3f(vx0 * tFlight, vy0 * tFlight - 4.85 * tFlight * tFlight, vz0 * tFlight)
      + vec3f(tang.x * spreadFan, ripple * (0.4 + 0.6 * q), tang.y * spreadFan)
      + windPush;
    // Arch upper splash lip seaward into an overturning falling curtain
    let crownCurl = sin(q * 3.14159) * edgeArch * amp * 0.55;
    return ballPos - vec3f(shore.x, 0.0, shore.y) * crownCurl;
  }
}

@vertex
fn curlVS(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> CurlVSOut {
  var o: CurlVSOut;
  let c = curls[ii];
  if (c.velLife.w <= 0.0 || c.originAge.w >= c.velLife.w) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.rel = vec3f(0.0);
    o.normal = vec3f(0.0, 1.0, 0.0);
    o.uv = vec2f(0.0);
    o.params = vec4f(0.0);
    return o;
  }

  let corners = array<vec2u, 6>(
    vec2u(0u, 0u), vec2u(1u, 0u), vec2u(1u, 1u),
    vec2u(0u, 0u), vec2u(1u, 1u), vec2u(0u, 1u)
  );
  let cell = vi / 6u;
  let corner = corners[vi % 6u];
  let iu = cell / ${SURF_CURL_SEGS_Q}u;
  let iq = cell % ${SURF_CURL_SEGS_Q}u;
  let u01 = f32(iu + corner.x) / f32(${SURF_CURL_SEGS_U}u);
  let uSigned = u01 * 2.0 - 1.0;
  let q = f32(iq + corner.y) / f32(${SURF_CURL_SEGS_Q}u);

  let p = surfCurlPoint(c, uSigned, q);
  let du = surfCurlPoint(c, uSigned + 0.02, q) - surfCurlPoint(c, uSigned - 0.02, q);
  let dq = surfCurlPoint(c, uSigned, q + 0.02) - surfCurlPoint(c, uSigned, q - 0.02);
  let rawN = cross(du, dq);
  let nrm = rawN / max(length(rawN), 1e-4);

  let rel = p - F.camPos.xyz;
  let curved = earthCurve(rel, F.camPos.y);
  o.pos = F.viewProj * vec4f(curved, 1.0);
  o.rel = rel;
  o.normal = nrm;
  o.uv = vec2f(u01, q);
  o.params = vec4f(clamp(c.originAge.w / max(c.velLife.w, 0.01), 0.0, 1.0), c.params.x, c.params.y, c.params.z);
  return o;
}

@fragment
fn curlFS(in: CurlVSOut) -> @location(0) vec4f {
  let lifeFrac = in.params.x;
  let energy = in.params.y;
  let seed = in.params.z;
  let isRock = in.params.w > 1.5;
  let dist = length(in.rel);
  if (energy <= 0.02 || dist > 300.0) { return vec4f(0.0); }

  let V = normalize(-in.rel);
  var N = normalize(in.normal + vec3f(0.0, 1e-4, 0.0));
  if (dot(N, V) < 0.0) { N = -N; }
  let Ld = F.sunDir.xyz;

  // Multi-scale turbulent aerated water & breaking-lip breakup noise
  let flowUV = in.uv * vec2f(8.5, 5.5) + vec2f(seed * 0.37, -lifeFrac * 2.6);
  let n1 = 0.5 + 0.5 * gnoise(flowUV);
  let n2 = 0.5 + 0.5 * gnoise(flowUV * 2.4 + vec2f(4.3, -1.9));
  let turb = clamp(n1 * 0.65 + n2 * 0.35, 0.0, 1.0);

  // Sun, moon, and hemisphere sky lighting matching ocean optics
  let sunE = sunIlluminance() * sunVis[0] * step(0.0, Ld.y);
  let moonE = lunarIlluminance() * sunVis[1] * step(0.0, lunarDirection().y);
  let skyUp = skyAtmo(vec3f(0.0, 1.0, 0.0));
  let R = reflect(-V, N);
  let refl = skyAtmo(normalize(vec3f(R.x, max(R.y, 0.03), R.z)));
  let NdV = clamp(dot(N, V), 0.0, 1.0);
  let Fr = 0.03 + 0.90 * pow(1.0 - NdV, 4.5);

  // Backlit emerald-jade subsurface glow through the thin curving liquid wall
  let toSun = pow(clamp(dot(-V, Ld), 0.0, 1.0), 3.0);
  let thinWall = (1.0 - smoothstep(0.65, 1.0, in.uv.y)) * (0.45 + 0.55 * sin(in.uv.y * 3.14159));
  let bodyCol = mix(vec3f(0.015, 0.14, 0.18), vec3f(0.055, 0.38, 0.34), thinWall * (0.45 + 0.55 * toSun))
    * (skyUp * 1.45 + sunE * (0.35 + 0.95 * toSun) + moonE * 0.45);
  let liquidCol = bodyCol * (1.0 - Fr) + refl * Fr;

  // Dense sunlit aerated whitewater foam on the plunging curling lip (q > 0.56) while keeping
  // the rising hollow curve (q < 0.52) sleek translucent sea-emerald glass!
  let lipStart = select(0.54, 0.32, isRock);
  let lipFoam = smoothstep(lipStart, 0.92, in.uv.y + (turb - 0.5) * 0.36 + lifeFrac * 0.22);
  let foamAlb = vec3f(0.84, 0.89, 0.93) * (0.76 + 0.32 * n2);
  let NdL = max(dot(N, Ld), 0.0);
  let foamLit = foamAlb * ((sunE * (0.24 + 0.48 * NdL + 0.40 * toSun) + moonE * 0.32) * 0.38 + skyUp * 1.25);
  let surfaceCol = mix(liquidCol, foamLit, clamp(lipFoam * select(0.92, 0.95, isRock), 0.0, 0.95));

  // Smooth organic feathered edges & shredded water tendrils (zero rectangular curtain edges!)
  let uEdge = smoothstep(0.0, 0.28, in.uv.x) * (1.0 - smoothstep(0.72, 1.0, in.uv.x));
  let ends = pow(uEdge, select(1.4, 1.8, isRock));
  let baseFade = smoothstep(0.0, 0.16, in.uv.y);
  let tipTear = 1.0 - smoothstep(select(0.62, 0.45, isRock) + turb * 0.34, 0.98, in.uv.y);
  let rockTendrils = select(1.0, smoothstep(0.28, 0.72, turb * 0.75 + (1.0 - in.uv.y) * 0.35), isRock);
  let shatter = mix(1.0, smoothstep(0.26, 0.70, turb), smoothstep(0.28, 0.90, lifeFrac) * smoothstep(0.18, 0.88, in.uv.y));
  let lifeEnv = smoothstep(0.0, 0.15, lifeFrac) * (1.0 - smoothstep(0.55, 1.0, lifeFrac));
  let distFade = 1.0 - smoothstep(160.0, 270.0, dist);
  let density = select(mix(0.46, 0.78, lipFoam), mix(0.22, 0.62, lipFoam), isRock);
  let alpha = clamp(ends * baseFade * tipTear * rockTendrils * shatter * lifeEnv * distFade * density * clamp(energy * 0.85, 0.30, 0.90), 0.0, 0.82);
  if (alpha <= 0.003) { return vec4f(0.0); }

  let col = surfaceAir(surfaceCol, in.rel + F.camPos.xyz);
  return vec4f(col * alpha, alpha);
}
`;

// ---- 3. Volumetric 3D Sunlit Mist Ellipsoids & Ballistic Droplet Arcs (Compute Update) ----
export const SURF_SPRAY_UPDATE_WGSL = FRAME_WGSL + NOISE_WGSL + SURF_SPAWN_STRUCT + /* wgsl */ `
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
    if (age >= p.velLife.w || p.posAge.y < -2.5) {
      p.velLife.w = 0.0;
    } else {
      let isDrop = p.extra.x > 0.5;
      let wind = vec3f(F.windP[0].x, 0.0, F.windP[0].y) * F.windP[0].z * select(0.58, 0.25, isDrop);
      let drag = select(1.85, 0.45, isDrop);
      var vel = p.velLife.xyz;
      vel.x += (wind.x - vel.x) * min(1.0, drag * dt);
      vel.z += (wind.z - vel.z) * min(1.0, drag * dt);
      // Mist plumes loft and settle softly; heavy water droplets follow true ballistic gravity
      vel.y -= select(4.2, 9.6, isDrop) * dt;
      p.posAge = vec4f(p.posAge.xyz + vel * dt, age);
      p.velLife = vec4f(vel, p.velLife.w);
    }
  }

  // Respawn vacant particles directly from GPU-emitted beach curling lips & explosive rock crashes
  if (p.velLife.w <= 0.0) {
    let nSpawns = min(spawnCount[0], ${SHALLOW_WATER_LIMITS.spraySpawns}u);
    if (nSpawns > 0u) {
      let baseSeed = (idx * 1664525u) ^ (frame * 1013904223u);
      let chance = spRand(baseSeed);
      if (chance < 0.14) {
        let sIdx = pcgHash(baseSeed + 7u) % nSpawns;
        let sp = spawns[sIdx];
        let r1 = spRand(baseSeed + 19u) - 0.5;
        let r2 = spRand(baseSeed + 31u) - 0.5;
        let r3 = spRand(baseSeed + 47u);
        let r4 = spRand(baseSeed + 61u);
        let r5 = spRand(baseSeed + 79u);
        let isRock = sp.velKind.w > 1.5;
        // 50% crisp glittering arcing ballistic water droplets, 50% delicate wispy translucent sea-mist ellipsoids
        let isDrop = select(0.0, 1.0, (idx & 1u) == 0u);
        let dir2 = normalize(sp.dirScale.xy + vec2f(1e-5, 0.0));
        let tang = vec2f(-dir2.y, dir2.x);
        let alongOff = r1 * sp.dirScale.w * 0.55;
        let crossOff = r2 * select(0.75, 1.05, isRock);
        let pos = vec3f(
          sp.posEnergy.x + tang.x * alongOff + dir2.x * crossOff,
          sp.posEnergy.y + 0.10 + r3 * select(0.32, 0.65, isRock),
          sp.posEnergy.z + tang.y * alongOff + dir2.y * crossOff
        );
        let spreadFan = (r5 - 0.5) * select(1.5, 3.0, isRock);
        let vx = sp.velKind.x * mix(0.55, 1.20, r4) + tang.x * spreadFan + dir2.x * (r2 * 1.2);
        let vz = sp.velKind.y * mix(0.55, 1.20, r4) + tang.y * spreadFan + dir2.y * (r2 * 1.2);
        let vy = sp.velKind.z * mix(0.42, 1.12, r4) * select(1.0, 1.18, isDrop > 0.5);
        let life = select(
          select(mix(0.65, 1.25, r3), mix(0.85, 1.65, r3), isRock),
          select(mix(0.45, 0.95, r3), mix(0.65, 1.35, r3), isRock),
          isDrop > 0.5
        );
        let size = select(
          select(mix(0.18, 0.44, r4), mix(0.28, 0.72, r4), isRock),
          select(mix(0.022, 0.052, r4), mix(0.032, 0.072, r4), isRock),
          isDrop > 0.5
        ) * clamp(sp.posEnergy.w * 0.75, 0.50, 1.15);
        p = SprayParticle(
          vec4f(pos, 0.0),
          vec4f(vx, vy, vz, life),
          vec4f(size, sp.posEnergy.w, r3 * 83.0, sp.velKind.w),
          vec4f(isDrop, dir2.x, dir2.y, sp.dirScale.w)
        );
      }
    }
  }

  particles[idx] = p;
}
`;

// ---- 4. Volumetric 3D Ray-Marched Mist Ellipsoids + Ballistic Droplet Streaks (Render) ----
export const SURF_SPRAY_RENDER_WGSL = FRAME_WGSL + ATMO_CORE_WGSL + SPINDRIFT_VOLUME + SURF_SPAWN_STRUCT + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(5) var<storage, read> particles: array<SprayParticle>;
` + SKY_RENDER_FUNCS + /* wgsl */ `

struct SprayVSOut {
  @builtin(position) pos: vec4f,
  @location(0) ray: vec3f,
  @location(1) @interpolate(flat) center: vec3f,
  @location(2) @interpolate(flat) radii: vec3f,
  @location(3) uv: vec2f,
  @location(4) @interpolate(flat) params: vec4f, // alpha, seed, ageFrac, isDrop
  @location(5) @interpolate(flat) light: vec3f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> SprayVSOut {
  var o: SprayVSOut;
  let p = particles[ii];
  let life = p.velLife.w;
  if (life <= 0.0 || p.posAge.w >= life) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.ray = vec3f(0.0); o.center = vec3f(0.0); o.radii = vec3f(1.0);
    o.uv = vec2f(0.0); o.params = vec4f(0.0); o.light = vec3f(0.0);
    return o;
  }

  let u = clamp(p.posAge.w / life, 0.0, 1.0);
  let isDrop = p.extra.x > 0.5;
  let isRock = p.info.w > 1.5;
  let rel = p.posAge.xyz - F.camPos.xyz;
  let dist = length(rel);
  if (dist > 310.0 || dist < 0.30) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
    o.ray = vec3f(0.0); o.center = vec3f(0.0); o.radii = vec3f(1.0);
    o.uv = vec2f(0.0); o.params = vec4f(0.0); o.light = vec3f(0.0);
    return o;
  }

  let corners = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0)
  );
  let c = corners[vi];
  let right = normalize(F.camRight.xyz);
  let up = normalize(F.camUp.xyz);
  let fwd = normalize(F.camFwd.xyz);

  let fadeIn = smoothstep(0.0, 0.12, u);
  let fadeOut = 1.0 - smoothstep(0.36, 1.0, u);
  let distFade = 1.0 - smoothstep(180.0, 295.0, dist);
  let curvedCenter = earthCurve(rel, F.camPos.y);

  // Sun/moon Mie forward scattering + cool sky dome ambient
  let V = normalize(-rel);
  let Ld = F.sunDir.xyz;
  let sunE = sunIlluminance() * sunVis[0] * step(0.0, Ld.y);
  let moonE = lunarIlluminance() * sunVis[1] * step(0.0, lunarDirection().y);
  let skyCol = skyAtmo(vec3f(0.0, 0.72, 0.68));
  let mie = phaseMie(dot(-V, Ld), 0.52);
  let moonMie = phaseMie(dot(-V, lunarDirection()), 0.52);
  let rawLit = (sunE * (0.24 + 0.72 * mie) + moonE * (0.24 + 0.72 * moonMie) + skyCol * 1.18) * vec3f(0.90, 0.94, 0.97);
  o.light = surfaceAir(rawLit, p.posAge.xyz);

  if (isDrop) {
    // Crisp velocity-stretched ballistic water droplet streaks arcing off breaking lips & crashing rocks
    let size = p.info.x * mix(1.15, 0.70, u);
    let projV = vec2f(dot(p.velLife.xyz, right), dot(p.velLife.xyz, up));
    let vLen = length(projV);
    let dir2 = select(vec2f(0.0, 1.0), projV / vLen, vLen > 0.05);
    let stretch = clamp(1.4 + vLen * 0.22, 1.4, 4.2);
    let off = dir2 * (c.y * stretch) + vec2f(dir2.y, -dir2.x) * c.x;
    let worldPos = curvedCenter + (right * off.x + up * off.y) * size;
    o.pos = F.viewProj * vec4f(worldPos, 1.0);
    o.ray = worldPos;
    o.center = curvedCenter;
    o.radii = vec3f(size);
    o.uv = c;
    let alpha = fadeIn * fadeOut * distFade * clamp(p.info.y * 0.55, 0.25, 0.78);
    o.params = vec4f(alpha, p.info.z, u, 1.0);
  } else {
    // True 3D ray-marched airy sea-mist ellipsoid aligned strictly to viewDir = normalize(curvedCenter)
    // so wide-FOV screen-edge ellipsoids NEVER clip against their bounding quad!
    let grow = 0.65 + 1.35 * sqrt(u);
    let rHoriz = p.info.x * grow * select(1.45, 1.55, isRock);
    let rVert = p.info.x * grow * select(0.85, 1.20, isRock);
    let radii = vec3f(rHoriz, rVert, rHoriz);
    let maxR = max(rHoriz, rVert);
    let vDir = normalize(curvedCenter);
    let qRight = normalize(cross(vDir, vec3f(0.0, 1.0, 0.0)) + vec3f(1e-5, 0.0, 0.0));
    let qUp = cross(qRight, vDir);
    let pad = (dist / max(dist - maxR, 0.25)) * 1.25;
    let ray = curvedCenter + qRight * (c.x * maxR * pad) + qUp * (c.y * maxR * pad) - vDir * maxR;
    o.pos = F.viewProj * vec4f(ray, 1.0);
    o.ray = ray;
    o.center = curvedCenter;
    o.radii = radii;
    o.uv = c;
    let alpha = fadeIn * fadeOut * distFade * clamp(p.info.y * select(0.11, 0.14, isRock), 0.035, 0.16);
    o.params = vec4f(alpha, p.info.z, u, 0.0);
  }
  return o;
}

@fragment
fn fs(in: SprayVSOut) -> @location(0) vec4f {
  let alphaIn = in.params.x;
  if (alphaIn <= 0.002) { return vec4f(0.0); }

  if (in.params.w > 0.5) {
    // Ballistic droplet streak
    let r2 = dot(in.uv, in.uv);
    if (r2 >= 1.0) { return vec4f(0.0); }
    let core = exp(-r2 * 3.8) * (1.0 - smoothstep(0.65, 1.0, r2));
    let a = clamp(core * alphaIn, 0.0, 0.82);
    return vec4f(in.light * a, a);
  }

  // 3D ray-marched feathery sea-mist ellipsoid (isotropic turbulent breakup, zero stripes, zero quad clipping)
  let rayDir = normalize(in.ray);
  let invR = 1.0 / max(in.radii, vec3f(0.02));
  let oLocal = -in.center * invR;
  let dLocal = rayDir * invR;
  let span = mistInterval(oLocal, dLocal);
  if (span.y <= span.x + 1e-4) { return vec4f(0.0); }
  let stepLen = (span.y - span.x) / 3.0;
  var density = 0.0;
  let seed = in.params.y;
  let age = in.params.z * 2.4;
  for (var i = 0u; i < 3u; i++) {
    let sp = oLocal + dLocal * (span.x + (f32(i) + 0.5) * stepLen);
    let radial = max(0.0, 1.0 - dot(sp, sp));
    let nA = gnoise(vec2f(sp.x * 1.9 + sp.z * 1.1, sp.y * 1.9 - sp.z * 0.9 - age * 0.45) + seed);
    let nB = gnoise(vec2f(sp.z * 2.8 - sp.x * 1.4, sp.y * 2.5 + age * 0.35) + seed * 1.7);
    let wisp = smoothstep(-0.35, 0.55, nA * 0.65 + nB * 0.35);
    density += radial * radial * radial * (0.25 + 0.75 * wisp);
  }
  let a = clamp((1.0 - exp(-density * stepLen * 1.45)) * alphaIn, 0.0, 0.42);
  if (a <= 0.002) { return vec4f(0.0); }
  return vec4f(in.light * a, a);
}
`;
