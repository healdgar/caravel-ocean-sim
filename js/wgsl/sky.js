import { CELESTIAL_LIGHT_STUB, CELESTIAL_STAR_STUB, CELESTIAL_SOLAR_STUB, TIDE_STATE_STUB, SIM_OMEN_STUB } from './celestial.js';
import { CLOUD_SAMPLE } from './clouds.js';
// Hillaire atmosphere + Joshbrew volumetric clouds.
import { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL, SKY_W, SKY_H, ENV_SIZE } from './common.js';

const ATMO_UNIFORM = /* wgsl */ `
struct AtmoP { haze: vec4f };   // x = mie multiplier
@group(0) @binding(0) var<uniform> A: AtmoP;
`;

export const TRANS_LUT = ATMO_CORE_WGSL + ATMO_UNIFORM + /* wgsl */ `
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= TRANS_W || f32(id.y) >= TRANS_H) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(TRANS_W, TRANS_H);
  let rm = transUVToRMu(uv);
  let ro = vec3f(0.0, rm.x, 0.0);
  let rd = vec3f(sqrt(max(0.0, 1.0 - rm.y * rm.y)), rm.y, 0.0);
  let tMax = raySphere(ro, rd, RT).y;
  var od = vec3f(0.0);
  let STEPS = 64u;
  let dt = tMax / f32(STEPS);
  for (var i = 0u; i < STEPS; i++) {
    let p = ro + rd * ((f32(i) + 0.5) * dt);
    od += medium(length(p) - RG, A.haze.x).ext * dt;
  }
  textureStore(dst, id.xy, vec4f(exp(-od), 1.0));
}
`;

export const MS_LUT = ATMO_CORE_WGSL + ATMO_UNIFORM + /* wgsl */ `
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var sampC: sampler;
@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;

fn sampleTrans(r: f32, mu: f32) -> vec3f {
  return textureSampleLevel(transLUT, sampC, transRMuToUV(r, mu), 0.0).rgb;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= MS_SIZE || f32(id.y) >= MS_SIZE) { return; }
  var uv = (vec2f(id.xy) + 0.5) / MS_SIZE;
  uv = vec2f(fromSubUvsToUnit(uv.x, MS_SIZE), fromSubUvsToUnit(uv.y, MS_SIZE));
  let cosSun = uv.x * 2.0 - 1.0;
  let h = max(uv.y * (RT - RG), 0.01);
  let r = RG + h;
  let ro = vec3f(0.0, r, 0.0);
  let sun = vec3f(sqrt(max(0.0, 1.0 - cosSun * cosSun)), cosSun, 0.0);
  var Lsum = vec3f(0.0);
  var Fsum = vec3f(0.0);
  let SQ = 8u;
  let STEPS = 20u;
  for (var a = 0u; a < SQ; a++) {
    for (var b = 0u; b < SQ; b++) {
      let th = acos(1.0 - 2.0 * (f32(b) + 0.5) / f32(SQ));
      let ph = 2.0 * PI * (f32(a) + 0.5) / f32(SQ);
      let rd = vec3f(sin(th) * cos(ph), cos(th), sin(th) * sin(ph));
      let tTop = raySphere(ro, rd, RT);
      let tGr = raySphere(ro, rd, RG);
      var tMax = tTop.y;
      let hitG = tGr.x > 0.0;
      if (hitG) { tMax = tGr.x; }
      let dt = tMax / f32(STEPS);
      var T = vec3f(1.0);
      var L = vec3f(0.0);
      var Fms = vec3f(0.0);
      for (var s = 0u; s < STEPS; s++) {
        let p = ro + rd * ((f32(s) + 0.5) * dt);
        let pr = length(p);
        let m = medium(pr - RG, A.haze.x);
        let scat = m.rayS + vec3f(m.mieS);
        let Ts = exp(-m.ext * dt);
        let smu = dot(p, sun) / pr;
        var sunT = sampleTrans(pr, smu);
        if (sunBelowHorizon(pr, smu)) { sunT = vec3f(0.0); }
        let ext = max(m.ext, vec3f(1e-9));
        let S = scat * sunT / (4.0 * PI);
        L += T * (S - S * Ts) / ext;
        Fms += T * (scat - scat * Ts) / ext;
        T *= Ts;
      }
      if (hitG) {
        let pg = ro + rd * tMax;
        let ng = normalize(pg);
        let smu = dot(ng, sun);
        L += T * sampleTrans(RG, smu) * max(smu, 0.0) * 0.06 / PI;
      }
      Lsum += L;
      Fsum += Fms;
    }
  }
  let invN = 1.0 / f32(SQ * SQ);
  let L2 = Lsum * invN;
  let fms = Fsum * invN;
  textureStore(dst, id.xy, vec4f(L2 / (1.0 - fms), 1.0));
}
`;

// Sky-view LUT, recomputed when sun elevation, haze or camera altitude changes.
export const SKYVIEW_LUT = FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var msLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var dst: texture_storage_2d<rgba16float, write>;
const SKY_W: f32 = ${SKY_W}.0;
const SKY_H: f32 = ${SKY_H}.0;

fn sampleTrans(r: f32, mu: f32) -> vec3f {
  return textureSampleLevel(transLUT, sampC, transRMuToUV(r, mu), 0.0).rgb;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= SKY_W || f32(id.y) >= SKY_H) { return; }
  var uv = (vec2f(id.xy) + 0.5) / vec2f(SKY_W, SKY_H);
  uv = vec2f(fromSubUvsToUnit(uv.x, SKY_W), fromSubUvsToUnit(uv.y, SKY_H));
  let haze = F.atmo.x;
  let r = RG + F.atmo.y;
  let vHorizon = rhoOf(r);
  let cosBeta = vHorizon / r;
  let beta = acos(clamp(cosBeta, -1.0, 1.0));
  let zha = PI - beta;
  var vza: f32;
  if (uv.y < 0.5) {
    var coord = 2.0 * uv.y;
    coord = 1.0 - coord;
    coord *= coord;
    coord = 1.0 - coord;
    vza = zha * coord;
  } else {
    var coord = uv.y * 2.0 - 1.0;
    coord *= coord;
    vza = zha + beta * coord;
  }
  let vzc = cos(vza);
  let vzs = sin(vza);
  let cx = uv.x * uv.x;
  let lvc = -(cx * 2.0 - 1.0);
  let lvs = sqrt(max(0.0, 1.0 - lvc * lvc));
  let rd = vec3f(vzs * lvc, vzc, vzs * lvs);
  let smu = F.sunDir.y;
  let sun = vec3f(sqrt(max(0.0, 1.0 - smu * smu)), smu, 0.0);
  let ro = vec3f(0.0, r, 0.0);

  let tTop = raySphere(ro, rd, RT);
  let tGr = raySphere(ro, rd, RG);
  var tMax = tTop.y;
  if (tGr.x > 0.0) { tMax = tGr.x; }
  let cosT = dot(rd, sun);
  let pR = phaseRayleigh(cosT);
  let pM = phaseMie(cosT, 0.84);
  var L = vec3f(0.0);
  var T = vec3f(1.0);
  let STEPS = 48u;
  var tPrev = 0.0;
  for (var i = 0u; i < STEPS; i++) {
    let fa = (f32(i) + 1.0) / f32(STEPS);
    let tn = tMax * fa * fa;
    let dt = tn - tPrev;
    let t = tPrev + dt * 0.3;
    tPrev = tn;
    let p = ro + rd * t;
    let pr = length(p);
    let h = pr - RG;
    let m = medium(h, haze);
    let pmu = dot(p, sun) / pr;
    var sunT = sampleTrans(pr, pmu);
    if (sunBelowHorizon(pr, pmu)) { sunT = vec3f(0.0); }
    let msuv = vec2f(fromUnitToSubUvs(pmu * 0.5 + 0.5, MS_SIZE), fromUnitToSubUvs(clamp(h / (RT - RG), 0.0, 1.0), MS_SIZE));
    let ms = textureSampleLevel(msLUT, sampC, msuv, 0.0).rgb;
    let S = sunT * (m.rayS * pR + vec3f(m.mieS * pM)) + ms * (m.rayS + vec3f(m.mieS));
    let Ts = exp(-m.ext * dt);
    let ext = max(m.ext, vec3f(1e-9));
    L += T * (S - S * Ts) / ext;
    T *= Ts;
  }
  textureStore(dst, id.xy, vec4f(L, 1.0));
}
`;

// Functions for rendering the sky (background, env cube, ocean fog).
// Requires: F (Frame), transLUT, skyLUT, sampC declared by the including module.
export const SKY_RENDER_FUNCS = NOISE_WGSL + CELESTIAL_LIGHT_STUB + CELESTIAL_SOLAR_STUB + TIDE_STATE_STUB + SIM_OMEN_STUB + /* wgsl */ `
const SKY_W: f32 = ${SKY_W}.0;
const SKY_H: f32 = ${SKY_H}.0;

fn camR() -> f32 { return RG + F.atmo.y; }

fn sampleTrans(r: f32, mu: f32) -> vec3f {
  return textureSampleLevel(transLUT, sampC, transRMuToUV(r, mu), 0.0).rgb;
}

fn sunIlluminance() -> vec3f {
  // The transmittance LUT alone clamps rays which cross the solid planet.
  // High night exposure otherwise turns its residual into orange glowing foam.
  // Keep scattered twilight in skyAtmo; direct rays obey the visible solar cap.
  return sampleTrans(camR(), F.sunDir.y) * F.sunDir.w * celestialSolarVisibility();
}

// Broad light from the discharging cloud. Evaluate at draw time so a brief
// flash cannot remain baked into the amortized reflection cube or cloud history.
fn lightningDirection()->vec3f {return normalize(vec3f(F.atmo.z,0.8,F.atmo.w));}
fn lightningLight()->vec3f {return vec3f(0.65,0.78,1.0)*F.reserved.z*5.0*min(1.0,1.35/max(F.post.x,1e-3));}
fn lightningSurface(n:vec3f,v:vec3f,albedo:vec3f,rough:f32)->vec3f {
  if(F.reserved.z<.0001){return vec3f(0);}
  let l=lightningDirection();let nl=max(dot(n,l),0.0);
  let halfVector=normalize(l+v+vec3f(.00001));
  let exponent=mix(120.0,4.0,rough);
  let spec=pow(max(dot(n,halfVector),0.0),exponent)*(exponent+2.0)*.003;
  return lightningLight()*(albedo*(.06+.32*nl)+spec*nl);
}
fn evalOneFireLight(world:vec3f,n:vec3f,v:vec3f,albedo:vec3f,rough:f32,light:vec4f,seed:f32)->vec3f {
  if(light.w<=1e-6){return vec3f(0.0);}
  let t=F.camPos.w+seed;
  let wobble=vec3f(sin(t*7.3)*0.28,1.85+0.26*sin(t*11.1),cos(t*6.7)*0.28);
  let delta=(light.xyz+wobble)-world;
  let d2=dot(delta,delta);
  if(d2>6400.0){return vec3f(0.0);}
  let d=max(0.65,sqrt(d2));
  let l=delta/d;
  let flicker=0.84+0.12*sin(t*14.3)+0.08*cos(t*23.7)+0.05*sin(t*39.1);
  let edgeFade=1.0-smoothstep(4200.0,6400.0,d2);
  let atten=edgeFade/(1.4+0.048*d2+0.00018*d2*d2);
  let nl=max(dot(n,l),0.0)*0.86+0.14;
  let h=normalize(l+v+vec3f(1e-5));
  let expVal=mix(88.0,6.0,rough);
  let spec=pow(max(dot(n,h),0.0),expVal)*(expVal+2.0)*0.0034;
  let warmTint=mix(vec3f(1.0,0.46,0.11),vec3f(1.0,0.28,0.03),clamp(d/48.0,0.0,1.0));
  return warmTint*(light.w*flicker*18.5*atten)*(albedo*0.38*nl+spec*max(dot(n,l),0.10));
}
fn worldFireSurface(world:vec3f,n:vec3f,v:vec3f,albedo:vec3f,rough:f32)->vec3f {
  let f0=vec4f(F.camRight.w,F.camUp.w,F.camFwd.w,F.cascInvL[1].z);
  let f1=vec4f(F.cascInvL[1].w,F.windP[1].y,F.windP[1].z,F.foamP.w);
  return evalOneFireLight(world,n,v,albedo,rough,f0,0.0)+evalOneFireLight(world,n,v,albedo,rough,f1,2.17);
}
fn lightningCloud(dir:vec3f)->vec3f {
  if(F.reserved.z<.0001){return vec3f(0);}
  return lightningLight()*(.06+.5*pow(max(dot(dir,lightningDirection()),0.0),6.0));
}

// Cloud-occluded overcast zenith for rain veil, rain streaks, and wet fog.
// Clear skyAtmo(0,1,0) is saturated Rayleigh blue; storm decks scatter neutral
// cool-slate cloud light at lower luminance (bit-for-bit identical at rain == 0).
fn overcastZenith(rain:f32)->vec3f {
  let clearZ=skyAtmo(vec3f(0,1,0));
  let luma=dot(clearZ,vec3f(0.2126,0.7152,0.0722));
  let slate=vec3f(luma)*vec3f(0.88,0.93,1.00)*mix(0.65,0.42,clamp(rain,0.0,1.0));
  return mix(clearZ,slate,smoothstep(0.02,0.55,rain));
}

// One surface atmosphere for sea, timber and terrain. Uses exact analytical exponential
// height-fog integration along the sightline: a primary marine boundary layer (210 m) plus
// a low-lying coastal sea-mist & river-valley haze layer (24 m) beyond 140 m that stacks
// distant harbors, estuaries, and coastal ridges into layered aerial perspective while keeping
// close-ups (< 140 m) and high mountain crests crystal clear.
fn surfaceAirCore(color:vec3f,world:vec3f,valleyConcavity:f32)->vec3f {
  let seaY=seaLevel();
  // When the camera is submerged, underwaterMedium handles all water-column extinction and scattering once:
  // skip atmospheric air haze here so main-pass seabed/terrain/flora are never double-filtered.
  if(F.camPos.y<seaY-0.005){return color;}
  let delta=world-F.camPos.xyz;let d=length(delta);
  let y0=max(0.0,F.camPos.y-seaY);
  let y1=max(0.0,world.y-seaY);
  let dyM=(y1-y0)/210.0;
  let marineInt=select(exp(-y0/210.0)*(1.0-exp(-dyM))/dyM,exp(-y0/210.0),abs(dyM)<1e-3);
  let dyV=(y1-y0)/24.0;
  let valleyInt=select(exp(-y0/24.0)*(1.0-exp(-dyV))/dyV,exp(-y0/24.0),abs(dyV)<1e-3);
  let hazeNorm=clamp(F.atmo.x/3.0,0.2,3.0);
  let mistGate=smoothstep(320.0,1400.0,d);
  let nearRidgeGate=smoothstep(160.0,1050.0,d);
  let rain=clamp(F.reserved.x,0.0,1.0);
  // Physically additive multi-layer aerial perspective:
  //  1) Altitude-decayed marine boundary aerosol (210 m scale height) with cool Rayleigh blue depth tilt
  //  2) Low coastal sea-mist & estuary layer (24 m scale height)
  //  3) Inland concave-valley mist pooling driven by terrain cavity AO so stacked mountain ridges separate cleanly at any elevation.
  let valleyMist=(0.00011+0.00024*rain)*hazeNorm*valleyInt*mistGate;
  let ravineMist=clamp(valleyConcavity,0.0,1.0)*(0.00014+0.00018*rain)*hazeNorm*nearRidgeGate;
  let marine=(F.fogExt.w*1.65*hazeNorm*marineInt+valleyMist+ravineMist);
  let rayleighDepth=F.fogExt.rgb*mix(vec3f(0.92,0.98,1.12),vec3f(1.0),rain);
  let marineSpec=marine*mix(vec3f(0.84,0.95,1.14),vec3f(1.0),rain);
  let direction=delta/max(d,1e-6);
  // Gentle maritime horizon mist along long grazing sea sightlines (> 8 km, near eye-level)
  // softens the far sea-to-sky transition without hazing close/mid-range harbors or cliffs.
  let horizonGraze=smoothstep(8000.0,32000.0,d)*(1.0-smoothstep(0.0,0.038,abs(direction.y)));
  let horizonExt=horizonGraze*(0.000048+0.000038*hazeNorm);
  // Nonlinear rainfall visibility: light squalls/sleet (rain ~0.25-0.35) preserve crisp 3-5 km mountain & cliff silhouettes,
  // while heavy tropical downpours (rain ~0.85-1.0) still close in dramatic rain curtains around 550 m.
  let rainExt=rain*0.00032+rain*rain*0.00140;
  let extinction=rayleighDepth+marineSpec+vec3f(horizonExt+rainExt);
  let transmission=exp(-extinction*d);
  let zenith=overcastZenith(rain);
  let cosine=clamp(dot(direction,F.sunDir.xyz),-1.0,1.0);
  let sunLow=smoothstep(-0.04,0.06,F.sunDir.y)*(1.0-smoothstep(0.18,0.42,F.sunDir.y));
  let warmFarFade=1.0-smoothstep(8000.0,28000.0,d);
  let mistWarm=mix(vec3f(1.0),vec3f(1.14,0.97,0.80),sunLow*warmFarFade*(mistGate*valleyInt*0.72+nearRidgeGate*clamp(valleyConcavity,0.0,1.0)*0.45));
  let localSun=sunIlluminance()*step(0.0,F.sunDir.y)*phaseHG(cosine,.8)*.065*mix(1.0,.15,rain);
  let localMoon=lunarIlluminance()*phaseHG(dot(direction,lunarDirection()),.8)*.06*mix(1.0,.15,rain);
  let localAir=zenith*mix(.46,.34,rain)+localSun+localMoon;
  let airDir=skyHorizonDir(direction);
  let distantAir=mix(skyAtmo(airDir),zenith*.65,rain*.68)*mistWarm;
  let air=mix(localAir,distantAir,smoothstep(280.0,1750.0,d))+lightningCloud(direction);
  return color*transmission+air*(1.0-transmission);
}
fn surfaceAir(color:vec3f,world:vec3f)->vec3f {
  return surfaceAirCore(color,world,0.0);
}
fn surfaceAirValleys(color:vec3f,world:vec3f,valleyConcavity:f32)->vec3f {
  return surfaceAirCore(color,world,valleyConcavity);
}

fn skyViewUV(dir: vec3f) -> vec2f {
  let r = camR();
  let vHorizon = rhoOf(r);
  let cosBeta = vHorizon / r;
  let beta = acos(clamp(cosBeta, -1.0, 1.0));
  let zha = PI - beta;
  let vzc = clamp(dir.y, -1.0, 1.0);
  var uv: vec2f;
  if (vzc >= -cosBeta) {
    var coord = acos(vzc) / zha;
    coord = 1.0 - coord;
    coord = sqrt(max(coord, 0.0));
    coord = 1.0 - coord;
    uv.y = coord * 0.5;
  } else {
    var coord = (acos(vzc) - zha) / beta;
    coord = sqrt(max(coord, 0.0));
    uv.y = coord * 0.5 + 0.5;
  }
  let dl = length(dir.xz);
  let sl = length(F.sunDir.xz);
  var lvc = 1.0;
  if (dl > 1e-6 && sl > 1e-6) { lvc = clamp(dot(dir.xz, F.sunDir.xz) / (dl * sl), -1.0, 1.0); }
  uv.x = sqrt(max(-lvc * 0.5 + 0.5, 0.0));
  return vec2f(fromUnitToSubUvs(uv.x, SKY_W), fromUnitToSubUvs(uv.y, SKY_H));
}

// Smooth C-infinity elevation mapping keeping skyLUT lookups strictly inside the sky
// hemisphere above the spherical planet-horizon split (vzc = -cosBeta / uv.y = 0.5).
// Shared by SKY_BG, skyRadiance, marchCloudsTo, and surfaceAirCore so mountains, forests,
// clouds, and the distant sea converge to one continuous horizon radiance with zero seam.
fn skyHorizonDir(dir: vec3f) -> vec3f {
  let y = 0.5 * (dir.y + sqrt(dir.y * dir.y + 0.000484)) + 0.004;
  return normalize(vec3f(dir.x, y, dir.z));
}

fn skyAtmo(dir: vec3f) -> vec3f {
  var col = textureSampleLevel(skyLUT, sampC, skyViewUV(dir), 0.0).rgb * F.sunDir.w + lunarSky(dir);
  // Total solar eclipse: 360-degree amber-rose horizon twilight band beneath the deep indigo umbral sky.
  let eclipse = clamp(simOmenState().x, 0.0, 1.0);
  if (eclipse > 0.05 && F.sunDir.y > 0.0) {
    let band = exp(-max(dir.y, 0.0) * 14.0) * smoothstep(-0.04, 0.01, dir.y);
    let twilight = vec3f(0.55, 0.22, 0.09) * band * eclipse * eclipse * 0.28 * smoothstep(0.0, 0.14, F.sunDir.y);
    let umbraTint = mix(vec3f(1.0), vec3f(0.76, 0.84, 1.15), eclipse * 0.65);
    col = col * umbraTint + twilight;
  }
  return col;
}
`;

// Solar disc + subtle Mie atmospheric aureole + physical total solar eclipse corona & Great Comet sky omen.
export const SUN_DISK = /* wgsl */ `
fn sunDisk(dir: vec3f) -> vec3f {
  let sunVisDisk = celestialSolarVisibility();
  if (sunVisDisk <= 0.0001) { return vec3f(0.0); }
  let c = dot(dir, F.sunDir.xyz);
  if (c < 0.96) { return vec3f(0.0); }
  let ang = sqrt(max(2.0 * (1.0 - c), 0.0));
  let trans = sampleTrans(camR(), max(dir.y, -0.01));
  let pix = F.screen.w * 2.0 * length(F.camUp.xyz) * 0.75;
  let edge = 1.0 - smoothstep(SUN_ANG_R - pix, SUN_ANG_R + pix, ang);
  let eclipse = clamp(simOmenState().x, 0.0, 1.0);
  // Lunar silhouette sliding over the solar photosphere during a simulation solar eclipse.
  let refUp = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(F.sunDir.y) > 0.98);
  let sunTx = normalize(cross(refUp, F.sunDir.xyz));
  let sunTy = cross(F.sunDir.xyz, sunTx);
  var moonOcc = 0.0;
  var moonAng = ang;
  if (eclipse > 0.01) {
    let offset = (1.0 - eclipse) * SUN_ANG_R * 2.15;
    let occDir = normalize(F.sunDir.xyz + sunTx * offset);
    moonAng = sqrt(max(2.0 * (1.0 - dot(dir, occDir)), 0.0));
    moonOcc = (1.0 - smoothstep(SUN_ANG_R * 1.018 - pix, SUN_ANG_R * 1.018 + pix, moonAng)) * smoothstep(0.01, 0.12, eclipse);
  }
  var out = vec3f(0.0);
  let photVis = 1.0 - moonOcc;
  if (edge > 0.0 && photVis > 0.001) {
    let x = min(ang / SUN_ANG_R, 1.0);
    let mu = sqrt(max(1.0 - x * x, 0.0));
    // Eddington chromatic limb darkening (warm amber solar rim, blazing white photosphere core).
    let eddington = pow(max(mu, 1e-4), 0.55);
    let limb = mix(vec3f(1.0) - vec3f(0.397, 0.503, 0.652) * (1.0 - eddington), vec3f(1.0), 0.15 * eddington);
    let rad = F.sunDir.w / (PI * SUN_ANG_R * SUN_ANG_R);
    out += rad * limb * edge * photVis;
  }
  // Subtle physical Mie solar aureole / forward-scatter corona outside the photosphere edge,
  // smoothly windowed to zero well before the c < 0.96 cutoff so no hard semicircle ring can ever appear.
  let aureoleWin = smoothstep(0.96, 0.992, c);
  let aureole = (exp(-ang / (SUN_ANG_R * 4.5)) * 0.32 + exp(-ang / (SUN_ANG_R * 16.0)) * 0.045) * aureoleWin;
  let lowSun = 0.65 + 0.85 * (1.0 - smoothstep(0.04, 0.42, F.sunDir.y));
  out += F.sunDir.w * (0.045 + 0.022 * F.atmo.x) * lowSun * aureole * (1.0 - edge * 0.85) * (1.0 - eclipse * 0.82);
  // Pearly solar corona + sweeping equatorial helmet streamers + ruby chromospheric rim during totality.
  if (eclipse > 0.45) {
    let coronaVis = smoothstep(0.45, 0.96, eclipse);
    let outerMask = smoothstep(SUN_ANG_R * 0.98, SUN_ANG_R * 1.08, moonAng);
    let phi = atan2(dot(dir, sunTy), dot(dir, sunTx));
    let rSun = max(ang / SUN_ANG_R, 1.0);
    let eqAxis = abs(cos(phi - 0.28));
    let streamers = 0.68 + 0.95 * pow(eqAxis, 2.2) + 0.26 * sin(phi * 5.0 + 1.1) + 0.16 * cos(phi * 11.0 - 0.7) + 0.08 * sin(phi * 19.0 + 2.3);
    let innerCorona = exp(-(rSun - 1.0) * 2.4) * 1.45 + exp(-(rSun - 1.0) * 0.68) * 0.42 + exp(-(rSun - 1.0) * 0.28) * 0.10 * pow(eqAxis, 1.6);
    let chromoRing = exp(-pow((rSun - 1.015) * 18.0, 2.0)) * vec3f(1.45, 0.22, 0.34) * 1.15;
    out += (vec3f(0.90, 0.95, 1.12) * innerCorona * streamers + chromoRing) * outerMask * coronaVis * aureoleWin * 6.8;
  }
  return out * trans * sunVisDisk;
}

// Great Comet omen (W.comet / comet.teeth): delicate anti-solar cyan ion tail (splitting into fanged twin rays
// when omen.y > 1.05), softly curved warm-ivory dust fan, and condensed starry coma nucleus.
fn cometSky(dir: vec3f) -> vec3f {
  let cometRaw = simOmenState().y;
  if (cometRaw <= 0.01 || dir.y <= -0.02) { return vec3f(0.0); }
  let strength = clamp(cometRaw, 0.0, 1.0);
  let fanged = smoothstep(1.05, 1.35, cometRaw);
  // Prominent upper-sky celestial bearing (clearly separated from low afternoon/morning sun).
  let headDir = normalize(vec3f(-0.22, 0.43, -0.875));
  let cosA = dot(dir, headDir);
  if (cosA < 0.78) { return vec3f(0.0); }
  // Physical anti-solar tail axis pointing away from the Sun (with graceful upward arc).
  let antiRaw = headDir - F.sunDir.xyz * dot(headDir, F.sunDir.xyz) + vec3f(0.0, 0.42, 0.0);
  let tailAxis = normalize(antiRaw - headDir * dot(antiRaw, headDir));
  let sideAxis = normalize(cross(headDir, tailAxis));
  let rel = dir - headDir * cosA;
  let s = dot(rel, tailAxis);
  let p = dot(rel, sideAxis);
  let r2 = s * s + p * p;
  let r = sqrt(max(r2, 1e-8));
  let nucleus = exp(-r2 / (0.0028 * 0.0028)) * 5.8 + exp(-r / 0.012) * 0.62 + exp(-r / 0.032) * 0.14;
  let alongMask = smoothstep(-0.004, 0.014, s) * smoothstep(0.36, 0.03, s);
  let sPos = max(s, 0.0);
  let filNoise = 0.78 + 0.22 * gnoise(vec2f(sPos * 28.0, p * 95.0));
  // Soft broad curved warm-ivory dust fan (subtler & more organic than a spotlight cone).
  let pDust = p - 0.28 * sPos * sPos;
  let wDust = 0.0065 + 0.115 * sPos;
  let dustTail = exp(-0.5 * (pDust * pDust) / (wDust * wDust)) * exp(-sPos * 6.2) * alongMask * filNoise;
  // Delicate luminous pale-cyan ion streamer, forking into fine fanged twin filaments when W.comet.teeth is active.
  let wIon = 0.0026 + 0.016 * sPos;
  let singleIon = exp(-0.5 * (p * p) / (wIon * wIon));
  let fangOff = 0.0065 + 0.052 * sPos;
  let twinIon = (exp(-0.5 * pow((p - fangOff) / (wIon * 0.85), 2.0)) + exp(-0.5 * pow((p + fangOff) / (wIon * 0.85), 2.0)) * 0.72) * 0.75;
  let ionTail = mix(singleIon, twinIon, fanged) * exp(-sPos * 4.8) * alongMask * (0.85 + 0.15 * filNoise);
  let eclipse = clamp(simOmenState().x, 0.0, 1.0);
  let dayDim = mix(1.0, 0.28, smoothstep(0.02, 0.34, F.sunDir.y) * (1.0 - eclipse));
  let horizonExt = smoothstep(-0.02, 0.08, dir.y);
  let col = vec3f(1.0, 0.97, 0.91) * nucleus + vec3f(1.0, 0.86, 0.64) * dustTail * 0.44 + vec3f(0.46, 0.78, 1.0) * ionTail * (0.48 + 0.24 * fanged);
  return col * strength * dayDim * horizonExt * 1.15;
}
`;

// Clouds + full sky radiance (needs the same bindings as SKY_RENDER_FUNCS).
export const SKY_CLOUD_FUNCS = CLOUD_SAMPLE + SUN_DISK + /* wgsl */ `

fn skyRadiance(dirIn: vec3f, withSun: bool) -> vec3f {
  let dir = skyHorizonDir(dirIn);
  var L = skyAtmo(dir);
  let volume = marchClouds(F.camPos.xyz * 0.001, dir, 32u, 0.5, sunIlluminance(), skyAtmo(vec3f(0,1,0)));
  L = L * (1.0 - volume.color.a) + volume.color.rgb;
  if (withSun) {
    L += sunDisk(dir) * volumeSunVisibility(F.camPos.xyz * 0.001, dir);
    L += lunarDisk(dirIn)*volumeSunVisibility(F.camPos.xyz*.001,dirIn);
    L += cometSky(dirIn) * (1.0 - volume.color.a);
  }
  return L;
}
`;

export const ENV_CUBE = FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var dst: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(5) var<storage, read> sunVis: array<f32, 4>;
` + SKY_RENDER_FUNCS + SKY_CLOUD_FUNCS + CELESTIAL_STAR_STUB + /* wgsl */ `
const ENV: f32 = ${ENV_SIZE}.0;
fn faceDir(face: u32, uv: vec2f) -> vec3f {
  let u = uv.x * 2.0 - 1.0;
  let v = uv.y * 2.0 - 1.0;
  switch (face) {
    case 0u: { return vec3f(1.0, -v, -u); }
    case 1u: { return vec3f(-1.0, -v, u); }
    case 2u: { return vec3f(u, 1.0, v); }
    case 3u: { return vec3f(u, -1.0, -v); }
    case 4u: { return vec3f(u, -v, 1.0); }
    default: { return vec3f(-u, -v, -1.0); }
  }
}
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= ENV || f32(id.y) >= ENV) { return; }
  // faces are refreshed round-robin: face = (frame + z) % 6
  let face = (u32(F.post.z) + id.z) % 6u;
  let dir = normalize(faceDir(face, (vec2f(id.xy) + 0.5) / ENV));
  var L: vec3f;
  if (dir.y >= 0.0) {
    L = skyRadiance(dir, false)+celestialStarBackground(dir)*volumeSunVisibility(F.camPos.xyz*.001,dir);
  } else {
    // below the horizon: continuous horizon reflection fading smoothly into far ocean upwelling
    let hz = skyRadiance(skyHorizonDir(vec3f(dir.x, 0.0, dir.z)), false);
    // Match the sea's cloud-shadowed upwelling light. An unshadowed fallback
    // makes the shaded hull receive bright teal light from an otherwise dark sea.
    let body = F.waterCol.rgb * (sunIlluminance() * sunVis[0] * max(F.sunDir.y, 0.0) * 0.8 + lunarIlluminance()*sunVis[1]*max(lunarDirection().y,0.0)*.8 + skyAtmo(vec3f(0.0, 1.0, 0.0)) * 1.6);
    L = mix(hz, body, smoothstep(0.02, 0.28, -dir.y));
  }
  textureStore(dst, id.xy, face, vec4f(L, 1.0));
}
`;

export const CUBE_MIPS = FRAME_WGSL + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d_array<f32>;
@group(0) @binding(1) var dst: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var<uniform> F: Frame;
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(dst);
  if (id.x >= size.x || id.y >= size.y) { return; }
  let srcSize = vec2i(textureDimensions(src));
  let p = vec2i(id.xy) * 2;
  // Match ENV_CUBE: untouched faces keep their existing mip chains.
  let face = (u32(F.post.z) + id.z) % 6u;
  // 4x4 tent-ish filter for smoother roughness blur
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var j = -1; j <= 2; j++) {
    for (var i = -1; i <= 2; i++) {
      let q = clamp(p + vec2i(i, j), vec2i(0), srcSize - 1);
      let w = select(1.0, 3.0, i == 0 || i == 1) * select(1.0, 3.0, j == 0 || j == 1);
      acc += textureLoad(src, q, face, 0) * w;
      wsum += w;
    }
  }
  textureStore(dst, id.xy, face, acc / wsum);
}
`;

// Cloud transmittance towards the sun (averaged over the solar disc), used to dim
// direct sunlight on the water when the sun is behind clouds.
export const SUN_VIS = FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var<storage, read_write> sunVis: array<f32, 4>;
` + SKY_RENDER_FUNCS + SKY_CLOUD_FUNCS + /* wgsl */ `
var<workgroup> part: array<f32, 8>;
// one ray per thread (7 rays across the disc), then a tiny reduction
@compute @workgroup_size(8)
fn main(@builtin(local_invocation_index) k: u32) {
  let sd = F.sunDir.xyz;
  let axis = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(sd.y) > .99);
  let tx = normalize(cross(sd, axis));
  let ty = cross(tx, sd);
  var t = 1.0;
  if (k < 7u) {
    let a = f32(k) * 0.8975979;
    let o = select(vec2f(cos(a), sin(a)) * 0.65, vec2f(0.0), k == 0u);
    let dir = normalize(sd + (tx * o.x + ty * o.y) * SUN_ANG_R);
    t = volumeSunVisibility(F.camPos.xyz * 0.001, dir);
  }
  part[k] = t;
  workgroupBarrier();
  if (k == 0u) {
    var acc = 0.0;
    for (var i = 0u; i < 7u; i++) { acc += part[i]; }
    sunVis[0] = acc / 7.0;
    sunVis[1]=select(1.0,volumeSunVisibility(F.camPos.xyz*.001,lunarDirection()),lunarIrradiance()>0.0);
  }
}
`;
