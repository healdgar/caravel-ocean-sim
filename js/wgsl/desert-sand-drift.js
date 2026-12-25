// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU wind-driven desert sand drift: compute-simulated saltation ribbons and dune-crest streamers
// reading the live GPU terrain elevation & albedo textures directly (zero per-frame CPU particles,
// zero flat billboards, ray-marched volumetric ribbons with backlit Mie quartz scattering).
import { CELESTIAL_LIGHT_STUB, TIDE_STATE_STUB } from './celestial.js';
import { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL } from './common.js';

export const DESERT_DRIFT_COUNT = 768;
export const DESERT_DRIFT_STRIDE = 96; // 6 x vec4f per active sand-drift streamer

export const DESERT_DRIFT_STATE = /* wgsl */ `
struct SandPlume {
  origin: vec4f, // current head world position (xyz), age (w)
  launch: vec4f, // current velocity (xyz), lifetime (w; <= 0 means vacant)
  crest: vec4f,  // tangent along dune crest (xyz), initial half width (w)
  shape: vec4f,  // strength (x), seed (y), wind x/z (zw)
  tail: vec4f,   // emission tail world position (xyz), detachment age (w)
  ridge: vec4f,  // crestBias (x: 1 = smoking dune crest banner, 0 = ground saltation sheet), groundY (y), spanScale (z), reserved (w)
};
`;

export const DESERT_DRIFT_UPDATE = /* wgsl */ `
${FRAME_WGSL}
${TIDE_STATE_STUB}
${DESERT_DRIFT_STATE}
${NOISE_WGSL}

struct SandDriftControl {
  step: vec4f,   // dt, reset, aridAmount, frameIdx
  domain: vec4f, // region.x, region.z, region.span, worldOffset.x
  extra: vec4f,  // worldOffset.z, windFloor, gustScale, reserved
};

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> C: SandDriftControl;
@group(0) @binding(2) var elevationTex: texture_2d<f32>;
@group(0) @binding(3) var albedoTex: texture_2d<f32>;
@group(0) @binding(4) var landSampler: sampler;
@group(0) @binding(5) var<storage, read_write> plumes: array<SandPlume>;

fn sandRand(seed: u32) -> f32 { return f32(pcgHash(seed)) / 4294967296.0; }

fn sandWorldToUV(worldXZ: vec2f) -> vec2f {
  let localXZ = worldXZ - vec2f(C.domain.w, C.extra.x);
  return (localXZ - C.domain.xy) / max(C.domain.z, 1.0) + vec2f(0.5);
}

// Bilinear manual filter on r32float elevation texture (safe without float32-filterable feature).
fn sandSampleElevation(uv: vec2f) -> f32 {
  let dims = vec2f(textureDimensions(elevationTex));
  let c = clamp(uv, vec2f(0.001), vec2f(0.999)) * (dims - vec2f(1.0));
  let i0 = vec2i(floor(c));
  let i1 = min(i0 + vec2i(1), vec2i(dims) - vec2i(1));
  let f = fract(c);
  let h00 = textureLoad(elevationTex, i0, 0).r;
  let h10 = textureLoad(elevationTex, vec2i(i1.x, i0.y), 0).r;
  let h01 = textureLoad(elevationTex, vec2i(i0.x, i1.y), 0).r;
  let h11 = textureLoad(elevationTex, i1, 0).r;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

// Identify warm sunlit exposed desert sand from the baked land albedo (rejects green foliage, water, and grey town cobble).
fn sandDesertFactor(uv: vec2f) -> f32 {
  if (uv.x < 0.0005 || uv.x > 0.9995 || uv.y < 0.0005 || uv.y > 0.9995) { return 0.0; }
  let srgb = textureSampleLevel(albedoTex, landSampler, uv, 0.0).rgb;
  let top = max(srgb.r, max(srgb.g, srgb.b));
  let warmRG = smoothstep(0.04, 0.14, (srgb.r - srgb.g) / max(top, 0.02));
  let warmRB = smoothstep(0.18, 0.40, (srgb.r - srgb.b) / max(top, 0.02));
  let bright = smoothstep(0.36, 0.58, srgb.r);
  return warmRG * warmRB * bright;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${DESERT_DRIFT_COUNT}u) { return; }
  var p = plumes[id.x];
  if (C.step.y > 0.5 || C.step.z <= 0.01) {
    p.launch.w = 0.0;
    plumes[id.x] = p;
    return;
  }

  let dt = C.step.x;
  let rawWind = F.windP[0].xy * F.windP[0].z;
  let rawSpeed = length(rawWind);
  let windDir = select(vec2f(0.76, 0.65), rawWind / max(rawSpeed, 1e-4), rawSpeed > 0.25);
  // Desert thermal breezes sweep sand along crests even in light synoptic winds; scales strongly in Shamal/Harmattan gusts.
  let effSpeed = max(rawSpeed, C.extra.y);
  let windVec = windDir * effSpeed;

  if (p.launch.w > 0.0) {
    p.origin.w += dt;
    let age = p.origin.w;
    let gustPhase = age * 1.85 + p.shape.y * 0.37;
    let crossDir = vec2f(-windDir.y, windDir.x);
    let curl = vec2f(sin(gustPhase), cos(gustPhase * 0.83)) * (0.45 + 0.35 * p.ridge.x);
    let advectXZ = windVec * (0.58 + 0.22 * p.ridge.x) + crossDir * curl.x * 1.15;
    let nextXZ = p.origin.xz + advectXZ * dt;
    let uv = sandWorldToUV(nextXZ);
    let groundH = sandSampleElevation(uv);
    // Smoking dune crests detach horizontally over the steep leeward slip face, then gently settle;
    // low saltation ribbons hug the terrain contour closely (0.16..0.95 m above sand).
    let targetClear = mix(0.24, 1.05, p.ridge.x) * (1.0 - 0.30 * smoothstep(0.45, 1.0, age / p.launch.w))
      + 0.16 * sin(gustPhase * 1.3);
    let desiredY = groundH + max(0.14, targetClear);
    let followRate = select(5.0, 1.85, p.ridge.x > 0.45 && p.origin.y > groundH + 0.45);
    let nextY = mix(p.origin.y, desiredY, clamp(dt * followRate, 0.0, 1.0));
    p.origin = vec4f(nextXZ.x, max(groundH + 0.10, nextY), nextXZ.y, age);
    // Tail trails behind head, creating an elongated wind-swept streamer ribbon; releases from crest after tail.w seconds.
    if (age > p.tail.w) {
      let tailAdv = windVec * (0.48 + 0.20 * p.ridge.x);
      let nextTailXZ = p.tail.xz + tailAdv * dt;
      let tailGround = sandSampleElevation(sandWorldToUV(nextTailXZ));
      let nextTailY = mix(p.tail.y, tailGround + mix(0.20, 0.55, p.ridge.x), clamp(dt * 3.6, 0.0, 1.0));
      p.tail = vec4f(nextTailXZ.x, max(tailGround + 0.08, nextTailY), nextTailXZ.y, p.tail.w);
    }
    p.ridge.y = groundH;
    let distCam = distance(p.origin.xz, F.camPos.xz);
    if (age >= p.launch.w || distCam > 220.0 || groundH < 1.8) {
      p.launch.w = 0.0;
    }
    plumes[id.x] = p;
    return;
  }

  let seed = pcgHash(id.x + u32(C.step.w) * 110351u);
  let windLift = clamp(smoothstep(2.0, 10.5, effSpeed) * C.step.z, 0.25 * C.step.z, 1.0);
  if (sandRand(seed) > 1.0 - exp(-2.9 * windLift * dt)) { return; }

  // World-anchored search grid around the camera (28x28 cells at 6.6 m spacing -> ~185 m coverage across dune ridges)
  let cell = vec2f(f32(id.x % 28u) - 13.5, f32((id.x / 28u) % 28u) - 13.5);
  let worldCell = floor(F.camPos.xz / 6.6) + cell;
  let cellSeed = pcgHash(bitcast<u32>(i32(floor(worldCell.x))) ^ pcgHash(bitcast<u32>(i32(floor(worldCell.y)))) ^ u32(C.step.w / 18.0));
  let jitter = vec2f(sandRand(cellSeed), sandRand(cellSeed + 1u)) - 0.5;
  let q = (worldCell + jitter * 0.90) * 6.6;
  let distEye = distance(q, F.camPos.xz);
  if (distEye < 4.5 || distEye > 195.0) { return; }
  if (dot(vec3f(q.x, F.camPos.y, q.y) - F.camPos.xyz, F.camFwd.xyz) < -12.0) { return; }

  let uv = sandWorldToUV(q);
  let sandFactor = sandDesertFactor(uv);
  if (sandFactor < 0.24) { return; }
  let h = sandSampleElevation(uv);
  if (h < 4.2) { return; }

  // Measure dune crest prominence & windward stoss slope along prevailing wind direction
  let probeM = 14.0;
  let hUp = sandSampleElevation(sandWorldToUV(q - windDir * probeM));
  let hDn = sandSampleElevation(sandWorldToUV(q + windDir * probeM));
  let prominence = h - 0.5 * (hUp + hDn);
  let leeDrop = h - hDn;
  let stossRise = h - hUp;
  let isCrest = smoothstep(0.02, 0.34, prominence) * 0.72 + smoothstep(0.16, 0.95, leeDrop) * 0.58;
  let crestBias = clamp(isCrest, 0.0, 1.0);
  // Skip deeply sheltered lee troughs (sand settles there instead of launching!)
  if (crestBias < 0.10 && stossRise < -0.75) { return; }

  let origin = vec3f(q.x, h + mix(0.20, 0.42, crestBias), q.y);
  let crossDir = vec3f(-windDir.y, 0.0, windDir.x);
  let strength = windLift * sandFactor * mix(0.65, 1.0, crestBias) * (0.78 + 0.42 * sandRand(seed + 2u));
  let life = mix(2.6, 4.4, crestBias) + sandRand(seed + 3u) * 1.1;
  let halfW = mix(2.4, 4.2, crestBias) * (0.78 + 0.48 * sandRand(seed + 4u));

  p.origin = vec4f(origin, 0.0);
  p.launch = vec4f(windVec.x * 0.55, 0.18 + 0.32 * crestBias, windVec.y * 0.55, life);
  p.crest = vec4f(crossDir, halfW);
  p.shape = vec4f(strength, sandRand(seed + 5u) * 100.0, windVec.x, windVec.y);
  p.tail = vec4f(origin, mix(0.85, 1.45, crestBias));
  p.ridge = vec4f(crestBias, h, mix(0.85, 1.45, crestBias), 0.0);
  plumes[id.x] = p;
}
`;

export const DESERT_DRIFT_RENDER = /* wgsl */ `
${FRAME_WGSL}
${ATMO_CORE_WGSL}
${DESERT_DRIFT_STATE}
${NOISE_WGSL}
${CELESTIAL_LIGHT_STUB}

fn camR() -> f32 { return RG + F.atmo.y; }
fn sampleTrans(r: f32, mu: f32) -> vec3f { return textureSampleLevel(transmittance, lightSampler, transRMuToUV(r, mu), 0.0).rgb; }

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read> plumes: array<SandPlume>;
@group(0) @binding(2) var environment: texture_cube<f32>;
@group(0) @binding(3) var lightSampler: sampler;
@group(0) @binding(4) var transmittance: texture_2d<f32>;

fn sandInterval(origin: vec3f, direction: vec3f) -> vec2f {
  let a = dot(direction, direction);
  let middle = -dot(origin, direction) / max(a, 1e-6);
  let closest = origin + direction * middle;
  let halfSq = (1.0 - dot(closest, closest)) / max(a, 1e-6);
  if (halfSq <= 0.0) { return vec2f(0.0); }
  let halfSpan = sqrt(halfSq);
  return vec2f(max(0.0, middle - halfSpan), max(0.0, middle + halfSpan));
}

// Wind-streaked gossamer saltation filaments: long fine wind-aligned blowing sand streaks, zero blotches or hard edges.
fn sandRibbonDensity(p: vec3f, seed: f32, age: f32) -> f32 {
  let r2 = dot(p, p);
  let radial = max(0.0, 1.0 - r2);
  let rFall = radial * radial * radial;
  let streakUV = vec2f(p.z * 0.46 - age * 1.95, p.x * 6.4 + p.y * 7.2) + vec2f(seed, seed * 0.63);
  let fineUV = vec2f(p.z * 1.15 - age * 2.85, p.x * 13.5 - p.y * 9.5) + vec2f(seed * 1.7, -seed * 0.9);
  let n1 = smoothstep(-0.14, 0.48, gnoise(streakUV));
  let n2 = smoothstep(-0.20, 0.52, gnoise(fineUV));
  let wisp = n1 * (0.38 + 0.62 * n2);
  // Taper softly toward ground bottom so streamers blend smoothly into sand without harsh intersections.
  let botSoft = smoothstep(-1.0, -0.22, p.y);
  return rFall * botSoft * (0.04 + 0.96 * wisp);
}

fn sandOpticalDepth(origin: vec3f, direction: vec3f, seed: f32, age: f32) -> vec2f {
  let span = sandInterval(origin, direction);
  if (span.y <= span.x) { return vec2f(0.0); }
  // Normalize optical path by unit-sphere chord length so thin horizontal ribbons remain crisp from elevated views!
  let rayLen = max(length(direction), 1e-4);
  let step = (span.y - span.x) / 3.0;
  var density = 0.0;
  for (var i = 0u; i < 3u; i++) {
    density += sandRibbonDensity(origin + direction * (span.x + (f32(i) + 0.5) * step), seed, age);
  }
  return vec2f(density * step * rayLen, span.x);
}

struct SandVertex {
  @builtin(position) position: vec4f,
  @location(0) ray: vec3f,
  @location(1) @interpolate(flat) center: vec3f,
  @location(2) @interpolate(flat) radii: vec3f,
  @location(3) @interpolate(flat) wind: vec2f,
  @location(4) @interpolate(flat) light: vec3f,
  @location(5) @interpolate(flat) shape: vec3f,
};

@vertex fn sandDriftVS(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> SandVertex {
  let p = plumes[instance];
  var o: SandVertex;
  o.position = vec4f(2.0, 2.0, 0.0, 1.0);
  o.radii = vec3f(1.0);
  o.shape = vec3f(0.0);
  if (p.launch.w <= 0.0) { return o; }

  let parcel = f32(vertex / 6u);
  let u = (parcel + 0.5) / 4.0;
  let corner = array<vec2f, 6>(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0)
  )[vertex % 6u];

  let age = p.origin.w;
  let lifeFrac = clamp(age / max(p.launch.w, 0.1), 0.0, 1.0);
  let wind = normalize(p.shape.zw + vec2f(0.00001, 0.0));
  let along = vec3f(wind.x, 0.0, wind.y);
  let across = vec3f(-wind.y, 0.0, wind.x);

  let tailPos = p.tail.xyz;
  let headPos = p.origin.xyz;
  let spanLen = length(headPos - tailPos);
  // Graceful vertical arc as sand lifts off a sharp dune crest and streams out over the leeward slip face
  let arcLift = sin(u * 3.14159) * (0.18 + 0.78 * p.ridge.x) * (1.0 - 0.34 * lifeFrac);
  let center = mix(tailPos, headPos, u) + across * (sin(p.shape.y + parcel * 2.1) * p.crest.w * 0.14) + vec3f(0.0, arcLift, 0.0);

  let relative = center - F.camPos.xyz;
  let distToEye = length(relative);
  // Sleek, elongated wind-sheared saltation ribbons & smoking crest banners (high length-to-width ratio = zero oval blotches!)
  let rx = p.crest.w * (0.38 + 0.16 * u + 0.14 * lifeFrac);
  let ry = mix(0.20, 0.78, p.ridge.x) * (0.72 + 0.34 * u + 0.20 * lifeFrac);
  let rz = max(4.8, spanLen * 0.58 + 3.2) * (0.96 + 0.34 * p.ridge.x);
  let radii = vec3f(rx, ry, rz);

  let right = normalize(F.camRight.xyz);
  let up = normalize(F.camUp.xyz);
  let forward = normalize(F.camFwd.xyz);
  let rProj = vec3f(dot(right, across), right.y, dot(right, along)) * radii;
  let uProj = vec3f(dot(up, across), up.y, dot(up, along)) * radii;
  let dProj = vec3f(dot(forward, across), forward.y, dot(forward, along)) * radii;
  let depth = length(dProj);
  // Generous 1.55x screen-quad margin ensures elongated oblique ellipsoids NEVER clip against quad edges!
  let padding = 1.55 * distToEye / max(distToEye - depth, 0.35);
  let ray = relative + right * corner.x * length(rProj) * padding + up * corner.y * length(uProj) * padding - forward * depth;

  o.position = F.viewProj * vec4f(ray, 1.0);
  o.ray = ray;
  o.center = relative;
  o.radii = radii;
  o.wind = wind;

  // Warm golden Saharan quartz sand tint with sunlit forward Mie glow (rich ochre-gold, never milky cream!)
  let sandTint = vec3f(0.54, 0.39, 0.205);
  let view = normalize(-relative);
  let sky = textureSampleLevel(environment, lightSampler, vec3f(0.0, 1.0, 0.0), 5.0).rgb;
  let sunlight = textureSampleLevel(transmittance, lightSampler, transRMuToUV(RG + F.atmo.y, F.sunDir.y), 0.0).rgb;
  let sunFwd = phaseMie(dot(-view, F.sunDir.xyz), 0.64);
  let sunLit = sunlight * F.sunDir.w * step(0.0, F.sunDir.y) * (0.42 + 0.88 * sunFwd);
  let moonLit = lunarIlluminance() * 0.18;
  o.light = sandTint * (sky * 0.64 + sunLit + moonLit);

  let lifeFade = smoothstep(0.0, 0.16, lifeFrac) * (1.0 - smoothstep(0.54, 1.0, lifeFrac));
  let uFade = 0.55 + 0.45 * sin(u * 3.14159);
  let distFade = smoothstep(3.5, 10.0, distToEye) * (1.0 - smoothstep(145.0, 210.0, distToEye));
  let opacity = (0.30 + 0.46 * p.shape.x) * mix(0.85, 1.22, p.ridge.x) * lifeFade * uFade * distFade;
  o.shape = vec3f(opacity, p.shape.y + parcel * 6.7, age);
  return o;
}

@fragment fn sandDriftFS(o: SandVertex) -> @location(0) vec4f {
  if (o.shape.x <= 0.002) { discard; }
  let direction = normalize(o.ray);
  let across = vec3f(-o.wind.y, 0.0, o.wind.x);
  let along = vec3f(o.wind.x, 0.0, o.wind.y);
  let origin = vec3f(dot(-o.center, across), -o.center.y, dot(-o.center, along)) / o.radii;
  let ray = vec3f(dot(direction, across), direction.y, dot(direction, along)) / o.radii;
  let integrated = sandOpticalDepth(origin, ray, o.shape.y, o.shape.z);
  let fogKeep = exp(-dot(F.fogExt.rgb, vec3f(0.333333)) * integrated.y);
  let alpha = clamp((1.0 - exp(-integrated.x * o.shape.x * 1.35)) * fogKeep, 0.0, 0.29);
  if (alpha < 0.003) { discard; }
  return vec4f(o.light * alpha, alpha);
}
`;
