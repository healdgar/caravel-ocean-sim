import { CELESTIAL_STAR_STUB, TIDE_STATE_STUB } from './celestial.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { HULL_PROFILE } from './hull.js';
import { WAKE_SAMPLE, FLEET_WAKE_SAMPLE } from './interaction.js';
import { SCENE_WAKE_SAMPLE, surfaceWaveSource } from './surface-coupling.js';
import { SCENE_SHADOW_SAMPLE } from './shadows.js';
// Ocean surface + sky background rendering.
import { FRAME_WGSL, ATMO_CORE_WGSL, ENV_MIPS, ENV_SIZE, N, CASCADES, FOAM_MODEL } from './common.js';
import { SKY_RENDER_FUNCS, SKY_CLOUD_FUNCS } from './sky.js';
import { cloudShadowGridWGSL } from './clouds.js';
import { WATER_TRANSMISSION, WATER_AIR_TRANSMISSION } from './water-optics.js';
import { ssrBindingsWGSL } from './ssr.js';
import { UNDERWATER_INTERFACE, waterCausticFunctions } from './underwater.js';

const RENDER_BINDINGS = /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
`;

// Full-resolution atmosphere with reconstructed volumetric cloud radiance.
export const SKY_BG = FRAME_WGSL + ATMO_CORE_WGSL + RENDER_BINDINGS + SKY_RENDER_FUNCS + SKY_CLOUD_FUNCS + CELESTIAL_STAR_STUB + /* wgsl */ `
@group(0) @binding(4) var<storage,read> sunVis:array<f32,4>;
@group(1) @binding(4) var cloudScreen:texture_2d<f32>;
struct VO { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VO;
  o.pos = vec4f(p, 0.0, 1.0);
  o.ndc = p;
  return o;
}
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let dir = normalize(F.camFwd.xyz + in.ndc.x * F.camRight.xyz + in.ndc.y * F.camUp.xyz);
  let d2 = skyHorizonDir(dir);
  let volume = textureSampleLevel(cloudScreen, sampC, in.pos.xy * F.screen.zw, 0.0);
  // Reconstructed rgba16 cloud alpha lacks the dynamic range to occlude the
  // HDR solar disc. Use the same full-precision solar visibility as the boat.
  let rain=clamp(F.reserved.x,0.0,1.0);
  let haze=rain*(1.0-smoothstep(-.02,.28,dir.y))*.68;
  let cloudTint=min(volume.rgb/max(volume.a,0.15),vec3f(4.0));
  let rainVeil=mix(overcastZenith(rain)*.65,cloudTint,clamp(volume.a,0.0,0.75)*0.6);
  let L = mix(skyAtmo(d2) * (1.0 - volume.a) + volume.rgb + sunDisk(dir) * sunVis[0],rainVeil,haze)
    +lightningCloud(dir)*(.4+volume.a*.6)
    +lunarDisk(dir)*sunVis[1]
    +cometSky(dir)*(1.0-volume.a)*(1.0-haze*0.85)
    +celestialStarBackground(dir)*(1.0-smoothstep(.95,.995,volume.a))*(1.0-volume.a);
  return vec4f(L, 1.0);
}
`;

function oceanHullMask(count=2){
  const blocks=Array.from({length:count},(_,vessel)=>/* wgsl */ `{
      let H=hulls[${vessel}];
      if(H.rig.z>.5){
        let relative=in.rel+F.camPos.xyz-H.origin.xyz;
        let q=vec3f(dot(relative,H.right.xyz)/(H.size.x/3.6),dot(relative,H.up.xyz)/shipY(H.right.w),-dot(relative,H.forward.xyz)/(H.size.y/12.0));
        if(modelHullExcludesOcean(q,H.rig.w)) { discard; return vec4f(0); }
      }
    }`);
  return /* wgsl */ `
  if(F.post.w <= 0.5) {
    ${blocks.join('\n')}
  }
`;
}
const OCEAN_HULL_MASK=oceanHullMask();

export function withFleetHullCount(source,count){
  if(!Number.isSafeInteger(count)||count<1||count>9)throw new RangeError('Invalid fleet hull count');
  const declaration=/hulls\s*:\s*array\s*<\s*OceanHull\s*,\s*2\s*>/g;
  if([...source.matchAll(declaration)].length!==1||!source.includes(OCEAN_HULL_MASK))throw new Error('Unrecognized fleet hull mask');
  return source.replace(declaration,'hulls:array<OceanHull,'+count+'>').replaceAll(OCEAN_HULL_MASK,oceanHullMask(count));
}

function oceanSource(coast='',surfaceWaves=false,cloudShadows=false) { return FOAM_MODEL + HULL_PROFILE + (surfaceWaves?SCENE_WAKE_SAMPLE+surfaceWaveSource(0,18,19):FLEET_WAKE_SAMPLE) + FRAME_WGSL + ATMO_CORE_WGSL + RAIN_SURFACE_WGSL + RENDER_BINDINGS + SCENE_SHADOW_SAMPLE + /* wgsl */ `
@group(0) @binding(4) var dispTex: texture_2d_array<f32>;
@group(0) @binding(5) var derivTex: texture_2d_array<f32>;
@group(0) @binding(6) var momTex: texture_2d_array<f32>;
@group(0) @binding(7) var foamTex: texture_2d<f32>;
@group(0) @binding(8) var envCube: texture_cube<f32>;
@group(0) @binding(9) var sampR: sampler;
@group(0) @binding(10) var foamWorld: texture_2d_array<f32>;
@group(0) @binding(11) var<storage, read> sunVis: array<f32, 4>;
struct OceanHull { right: vec4f, up: vec4f, forward: vec4f, size: vec4f, origin: vec4f, rig: vec4f };
@group(0) @binding(12) var<uniform> hulls: array<OceanHull,2>;
@group(0) @binding(13) var<uniform> I: Interaction;
@group(0) @binding(14) var wakeTex: texture_2d<f32>;
@group(0) @binding(15) var wakeSamp: sampler;
@group(0) @binding(16) var<uniform> I2: Interaction;
@group(0) @binding(17) var wakeTex2: texture_2d<f32>;
` + SKY_RENDER_FUNCS + coast + /* wgsl */ `
const ENV_MAXMIP: f32 = ${ENV_MIPS - 1}.0;
const ENV_TEXELS_PER_RAD: f32 = ${ENV_SIZE}.0 / 1.5708;
const TEX_N: f32 = ${N}.0;

struct VSOut {
  @invariant @builtin(position) pos: vec4f,
  @location(0) rel: vec3f,     // displaced position relative to the camera
  @location(1) xz: vec2f,      // undisplaced (lagrangian) coordinates
  @location(2) height: f32,
};

@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) inst: vec4f) -> VSOut {
  let n = u32(F.lodP.y);
  let g = vec2f(f32(vi % (n + 1u)), f32(vi / (n + 1u)));
  let spacing = inst.z / f32(n);
  var xz = inst.xy + g * spacing;
  // CDLOD morph towards the next coarser level
  let R = F.lodP.x * exp2(inst.w);
  let d = distance(vec3f(xz.x, seaLevel(), xz.y), F.camPos.xyz);
  let mk = clamp((d - 0.8 * R) / (0.2 * R), 0.0, 1.0);
  xz -= fract(g * 0.5) * 2.0 * spacing * mk;
  let eff = spacing * (1.0 + mk);
  ${coast ? 'let cws = coastalWaveState(xz);' : ''}
  var disp = vec3f(0.0);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    let texel = F.cascL[c >> 2u][c & 3u] / TEX_N;
    let lod = log2(max(eff / texel, 1.0)) + 0.5;
    if (lod < 8.0) {
      let cw = ${coast ? 'select(cws.chopScale, cws.swellScale, c <= 1u)' : '1.0'};
      var d = textureSampleLevel(dispTex, sampR, xz * F.cascInvL[c >> 2u][c & 3u], c, lod).xyz * cw;
      ${coast ? 'if (c <= 1u) { d = coastalRefractDisp(d, cws); }' : ''}
      disp += d;
    }
  }
  ${coast ? 'disp += cws.dispOffset;' : ''}
  var o: VSOut;
  let displacedXZ = xz + disp.xz;
  let wkV = wakeAt(displacedXZ);
  var bowWaveY = wkV.x;
  var bowRollXZ = vec2f(0.0);
  if (wkV.x > 0.012) {
    let wdx = max(I.domain.w, 0.45);
    let wkGx = (wakeAt(displacedXZ + vec2f(wdx, 0.0)).x - wakeAt(displacedXZ - vec2f(wdx, 0.0)).x) / (2.0 * wdx);
    let wkGz = (wakeAt(displacedXZ + vec2f(0.0, wdx)).x - wakeAt(displacedXZ - vec2f(0.0, wdx)).x) / (2.0 * wdx);
    let gMag = length(vec2f(wkGx, wkGz));
    let outDir = select(vec2f(0.0), -vec2f(wkGx, wkGz) / max(gMag, 0.04), gMag > 0.015);
    let crestGain = smoothstep(0.015, 0.36, wkV.x);
    // Actually bend the real 6.25cm CDLOD ocean surface outward and steeply upward into a solid rolling bow shoulder!
    bowRollXZ = outDir * clamp(wkV.x * 1.15 * crestGain, 0.0, 0.56);
    bowWaveY += clamp(wkV.x * wkV.x * 1.15 + wkV.w * wkV.x * 0.55, 0.0, 0.52);
  }
  var finalXZ = displacedXZ + bowRollXZ;
  ${coast && surfaceWaves ? `let sweCoastV = (1.0 - smoothstep(12.0, 26.0, max(0.0, -cws.bed))) * smoothstep(0.15, 1.10, max(0.0, -cws.bed)) * smoothstep(0.16, 0.68, cws.swellScale);
  let sweV = shallowWaterAt(finalXZ);
  var rockWaveY = sweV.x * sweCoastV;
  if (sweCoastV > 0.02 && sweV.x > 0.025) {
    let sdx = max(SW.nearDomain.w, 0.5);
    let sgx = (shallowWaterAt(finalXZ + vec2f(sdx, 0.0)).x - shallowWaterAt(finalXZ - vec2f(sdx, 0.0)).x) / (2.0 * sdx);
    let sgz = (shallowWaterAt(finalXZ + vec2f(0.0, sdx)).x - shallowWaterAt(finalXZ - vec2f(0.0, sdx)).x) / (2.0 * sdx);
    let sgMag = length(vec2f(sgx, sgz));
    let sOut = select(vec2f(0.0), -vec2f(sgx, sgz) / max(sgMag, 0.05), sgMag > 0.02);
    let sGain = smoothstep(0.025, 0.36, sweV.x) * sweCoastV;
    // Unified obstacle mesh bending: rocks, headlands & piers bend the real 6.25cm ocean mesh identically to a ship bow!
    finalXZ += sOut * clamp(sweV.x * 0.85 * sGain, 0.0, 0.42);
    rockWaveY += clamp(sweV.x * sweV.x * 0.95 * sweCoastV, 0.0, 0.42);
  }
  disp.y += bowWaveY + rockWaveY;` : 'disp.y += bowWaveY;'}
  let world = vec3f(finalXZ.x, seaLevel() + disp.y, finalXZ.y);
  o.rel = world - F.camPos.xyz;
  o.pos = F.viewProj * vec4f(o.rel, 1.0);
  o.xz = xz;
  o.height = disp.y;
  return o;
}

fn fresnelWater(c: f32) -> f32 {
  // Schlick with F0 for n = 1.333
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

fn foamPattern(xz: vec2f, t: f32) -> f32 {
  let a = textureSample(foamTex, sampR, xz * 0.23 + vec2f(0.013, 0.0) * t).r;
  let b = textureSample(foamTex, sampR, xz * 0.71 + vec2f(0.37, 0.71)).g;
  return a * 0.78 + b * 0.22;
}

@fragment fn fs(in: VSOut) -> @location(0) vec4f {
  let xz = in.xz;
  var s = vec2f(0.0);
  var jxx = 0.0;
  var jzz = 0.0;
  var jxz = 0.0;
  var cov = vec3f(0.0);
  // wind gusts ("cat's paws"): patches where the short ripples are stronger or calmer
  ${coast ? 'let cws = coastalWaveState(xz);' : ''}
  let dist = length(in.rel);
  let ddxz = dpdx(xz);
  let ddyz = dpdy(xz);
  let gustN = textureSample(foamTex, sampR, xz * 0.011 + F.windP[0].xy * (F.camPos.w * 0.0004)).b;
  let gust = mix(0.35, 1.2, smoothstep(0.3, 0.72, gustN));
  let activeCascades = select(select(${CASCADES}u, 4u, dist > 140.0), 3u, dist > 520.0);
  for (var c = 0u; c < activeCascades; c++) {
    let invL = F.cascInvL[c >> 2u][c & 3u];
    let uv = xz * invL;
    let cw = ${coast ? 'select(cws.chopScale, cws.swellScale, c <= 1u)' : '1.0'};
    let gk = mix(1.0, gust, select(0.0, select(0.5, 1.0, c >= 4u), c >= 3u)) * cw;
    let dv = textureSampleGrad(derivTex, sampR, uv, c, ddxz * invL, ddyz * invL) * gk;
    // Moments carry the same filtered jxz in alpha, saving one anisotropic
    // displacement sample per cascade. jxz scales linearly, moments quadratically.
    let moments = textureSampleGrad(momTex, sampR, uv, c, ddxz * invL, ddyz * invL);
    let mv = moments.xyz * (gk * gk);
    s += dv.xy;
    jxx += dv.z;
    jzz += dv.w;
    jxz += moments.w * gk;
    cov += vec3f(max(mv.x - dv.x * dv.x, 0.0), max(mv.y - dv.y * dv.y, 0.0), mv.z - dv.x * dv.y);
  }
  let V = -in.rel / dist;
  let Ld = F.sunDir.xyz;

  // slope statistics (LEAN): add unresolved capillary roughness + sun disk size
  // unresolved roughness; grows with distance to reach Cox-Munk-like totals in the far sheen
  let unres = F.waterCol.w + 0.0035 * smoothstep(30.0, 500.0, dist) + select(0.0, 0.0012, dist > 140.0);
  cov.x += unres;
  cov.y += unres;
  let jx = max(1.0 + jxx, 0.15);
  let jz = max(1.0 + jzz, 0.15);
  let wp = in.rel.xz + F.camPos.xz;
  let dx = max(I.domain.w, 0.25);
  var wakeSlope = vec2f(0.0);
  var wkC = vec4f(0.0);
  var sweCoastFoam = 0.0;
  var sweCoastVel = vec2f(0.0);
  var sweCoastEta = 0.0;
  if (dist < 360.0) {
    wkC = wakeAt(wp);
    let rawWakeSlope = vec2f(wakeAt(wp + vec2f(dx, 0)).x - wakeAt(wp - vec2f(dx, 0)).x, wakeAt(wp + vec2f(0, dx)).x - wakeAt(wp - vec2f(0, dx)).x) / (2.0 * dx);
    // Match the steepened curling bow shoulder slope so sunset/sky reflections and sun glitter bend naturally over the crest!
    let bowSteep = 1.0 + clamp(max(0.0, wkC.x) * 1.85 + max(0.0, wkC.w) * 0.45, 0.0, 1.45);
    wakeSlope = rawWakeSlope * bowSteep;
    ${coast && surfaceWaves ? `let sweCoastW = (1.0 - smoothstep(12.0, 26.0, max(0.0, -cws.bed))) * smoothstep(0.15, 1.10, max(0.0, -cws.bed)) * smoothstep(0.16, 0.68, cws.swellScale);
    if (sweCoastW > 0.01 && SW.step.w > 1.5) {
      let sdx = max(SW.nearDomain.w, 0.45);
      let sweC = shallowWaterAt(wp);
      let sweX = shallowWaterAt(wp + vec2f(sdx, 0.0)).x - shallowWaterAt(wp - vec2f(sdx, 0.0)).x;
      let sweZ = shallowWaterAt(wp + vec2f(0.0, sdx)).x - shallowWaterAt(wp - vec2f(0.0, sdx)).x;
      let rockSteep = 1.0 + clamp(max(0.0, sweC.x) * 1.65, 0.0, 1.20);
      wakeSlope += (vec2f(sweX, sweZ) / (2.0 * sdx)) * sweCoastW * rockSteep;
      sweCoastFoam = clamp(sweC.w * sweCoastW, 0.0, 1.0);
      sweCoastVel = sweC.yz * sweCoastW;
      sweCoastEta = max(0.0, sweC.x) * sweCoastW;
    }` : ''}
  }
  // Smooth, glassy stretched water on the rising throat of bow shoulders, concave beach walls, and oblique rock-parting waves:
  // accelerating coherent liquid damps short capillary ripple variance so sky/sunset reflections gleam like liquid glass!
  let bowGlass = smoothstep(0.03, 0.28, wkC.x) * (1.0 - smoothstep(0.28, 0.72, wkC.w));
  ${coast ? 'let coastGlass = max(smoothstep(0.10, 0.52, cws.curlPhase) * (1.0 - smoothstep(0.18, 0.52, cws.breakFoam)), smoothstep(0.04, 0.28, sweCoastEta) * (1.0 - smoothstep(0.22, 0.62, sweCoastFoam))); let glassyStretch = clamp(max(bowGlass, coastGlass), 0.0, 1.0);' : 'let glassyStretch = clamp(bowGlass, 0.0, 1.0);'}
  cov *= mix(1.0, 0.34, glassyStretch);
  // the rings of the rain's drops near the eye; beyond, its pitting rides the unresolved variance (F.waterCol.w)
  var sl = vec2f(s.x / jx, s.y / jz) + wakeSlope + rainRings(wp, rainWeather().z, F.reserved.w, length(ddxz) + length(ddyz));
  ${coast?'sl = coastalRefractSlope(xz, sl, cws) + cws.extraSlope;':''}
  var nrm = normalize(vec3f(-sl.x, 1.0, -sl.y));
  ${coast ? `// True 3D steep/curling normal on continuous plunging beach crests (tilts face toward vertical/overhanging lip!)
  let beachCurlN = cws.curlPhase * (1.0 - cws.rockFactor);
  if (beachCurlN > 0.01) {
    let forwardN = vec3f(cws.shoreDir.x, 0.14, cws.shoreDir.y);
    nrm = normalize(mix(nrm, normalize(forwardN), clamp(beachCurlN * 0.62, 0.0, 0.64)));
  }` : ''}
  // specular anti-aliasing: slope variation across the pixel widens the lobe
  let dsx = dpdx(sl);
  let dsy = dpdy(sl);
  let aa = vec3f(dsx.x * dsx.x + dsy.x * dsy.x, dsx.y * dsx.y + dsy.y * dsy.y, dsx.x * dsx.y + dsy.x * dsy.y) * 0.5;
  cov += aa * min(1.0, 0.03 / max(max(aa.x, aa.y), 1e-8));
  let J = (1.0 + jxx) * (1.0 + jzz) - jxz * jxz;

  // Finish implicit texture gradients and quad derivatives before any lane
  // exits. Remaining lighting uses explicit LODs and needs no neighbouring lane.
  let fw0 = textureSample(foamWorld, sampR, xz / F.lodP.z, 0u);
  let fw1 = textureSample(foamWorld, sampR, xz / F.lodP.w, 1u);
  let wd = F.windP[0].xy;
  let ws = vec2f(dot(xz, wd), dot(xz, vec2f(-wd.y, wd.x)));
  let wsWarp = ws + vec2f(0.0, (gustN - 0.5) * 9.5);
  let streakA = textureSample(foamTex, sampR, wsWarp * vec2f(0.017, 0.046)).a;
  let streakB = textureSample(foamTex, sampR, wsWarp * vec2f(0.0095, 0.024) + vec2f(0.37, 0.61)).a;
  let streak = streakA * 0.62 + streakB * 0.38;
  let pat = foamPattern(xz, F.camPos.w);
  let fw = fwidth(pat) + 0.03;
  let bub = textureSample(foamTex, sampR, xz * 1.9 + vec2f(0.21, 0.53)).g;

  // BEGIN HULL EARLY EXIT
  // Exclude enclosed water below the rails. Overtopping crests remain continuous
  // above open decks; retained wash takes over as they recede. Skip reflections and
  // lighting for these discarded fragments; preserve unmasked debug views.
${OCEAN_HULL_MASK}
  // END HULL EARLY EXIT

  let sunlight = sunIlluminance() * sunVis[0];
  let surfaceShadow = waterSurfaceShadow(in.rel+F.camPos.xyz);
  ${cloudShadows
    ? `let unoccludedSun = select(sunIlluminance(), sunlight / max(sunVis[0], 1e-4), sunVis[0] > 0.05);
  let localSun = unoccludedSun * solarShadowVisibility(vec3f(oceanCloudShadowAt(in.rel + F.camPos.xyz))).x;
  let sunE = localSun * solarShadowVisibility(surfaceShadow);
  let waterSun = localSun * solarShadowVisibility(waterVesselShadow(in.rel+F.camPos.xyz,nrm,V,cov.x+cov.y));`
    : `let sunE = sunlight * solarShadowVisibility(surfaceShadow);
  let waterSun = sunlight * solarShadowVisibility(waterVesselShadow(in.rel+F.camPos.xyz,nrm,V,cov.x+cov.y));`}
  let skyUp = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), ENV_MAXMIP).rgb;
  // average radiance of the whole upper hemisphere (incl. the bright horizon band)
  let skyHemi = skyUp * 0.4 + 0.15 * (
      textureSampleLevel(envCube, sampC, vec3f(0.94, 0.34, 0.0), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(-0.94, 0.34, 0.0), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(0.0, 0.34, 0.94), ENV_MAXMIP - 1.0).rgb +
      textureSampleLevel(envCube, sampC, vec3f(0.0, 0.34, -0.94), ENV_MAXMIP - 1.0).rgb);
  let skyN = textureSampleLevel(envCube, sampC, nrm, ENV_MAXMIP - 1.0).rgb;

  // ---- sun glitter: anisotropic Gaussian slope distribution ----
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

  var moonSpec=vec3f(0);let moonE=lunarIlluminance()*sunVis[1]*lunarShadowVisibility(surfaceShadow);
  if(lunarIrradiance()>0.0){
    let mhRaw=V+lunarDirection();
    let mh=select(vec3f(0.0,1.0,0.0),normalize(mhRaw),length(mhRaw)>1e-5);
    let ms=-mh.xz/max(mh.y,1e-3)-sl;
    let me=(ms.x*ms.x*cov.y+ms.y*ms.y*cov.x-2.0*ms.x*ms.y*cov.z)/det;
    let mhy2=mh.y*mh.y;
    let md=exp(-.5*me)/(2.0*PI*sqrt(det)*max(mhy2*mhy2,1e-6));
    let mg=1.0/(1.0+lambdaSmith(V,cov)+lambdaSmith(lunarDirection(),cov));
    moonSpec=moonE*fresnelWater(dot(V,mh))*md*mg/(4.0*max(V.y,.02));
  }
  // ---- sky reflection ----
  // At grazing angles the *visible* facets are biased towards the viewer (projected-area
  // weighting + masking), so the effective reflector tilts up and sees higher, greyer sky.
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
  let refl = textureSampleLevel(envCube, sampC, R, envLod).rgb;
  let NdV = max(dot(nV, V), 0.0);
  // Fresnel from a partially smoothed normal: the long-wave facet plus the grazing-angle
  // statistics of everything finer (visible facets at grazing incidence stay highly reflective)
  let nF = normalize(mix(nrm, vec3f(0.0, 1.0, 0.0), 0.45));
  let Fr = fresnelWater(max(dot(nF, V), 0.0));

  // ---- water body: upwelling scatter + backlit subsurface glow ----
  let ambient = skyUp * 1.3 + skyN * 0.5;
  let NdL = max(dot(nrm, Ld), 0.0);
  // upwelling light is diffuse: light it with smooth terms only (no per-pixel normal noise)
  var body = F.waterCol.rgb * (skyHemi * 1.6 + waterSun * max(Ld.y, 0.0) * 0.8+moonE*max(lunarDirection().y,0.0)*.8);
  // light transmitted through the thin upper part of backlit crests
  let effHeight = in.height;
  let crest = clamp((effHeight - 0.05) / 0.9, 0.0, 1.0);
  let toSun = max(dot(Ld, -V), 0.0);
  let thin = pow(clamp(0.5 - 0.5 * dot(Ld, nrm), 0.0, 1.0), 3.0);
  let k1 = F.sssCol.w * crest * crest * pow(toSun, 4.0) * thin * exp(-dist / 600.0);
  body += F.sssCol.rgb * mix(waterSun,sunE,0.65) * k1;
  if (wkC.x > 0.04) {
    let bowThin = smoothstep(0.04, 0.42, wkC.x) * (0.20 + 0.80 * pow(toSun, 2.8)) * exp(-dist / 220.0);
    body += F.sssCol.rgb * mix(waterSun, sunE, 0.65) * (F.sssCol.w * 0.48 * bowThin);
  }
  ${coast ? 'if (cws.curlPhase > 0.02) { let curlBack = (0.22 + 0.78 * pow(toSun, 2.6)) * cws.curlPhase * exp(-dist / 360.0); body += mix(F.sssCol.rgb, vec3f(0.05, 0.32, 0.28), 0.40 * coastalWindowU.bounds.w) * mix(waterSun, sunE, 0.65) * (F.sssCol.w * 0.58 * curlBack); }' : ''}

  // ---- foam ----
  // persistent foam from the world-space clipmaps (near: fine, far: coarse), plus
  // instantaneous crest foam from the per-pixel Jacobian for anything beyond them
  let dc = abs(xz - F.camPos.xz);
  let cheb = max(dc.x, dc.y);
  let w0 = 1.0 - smoothstep(0.30 * F.lodP.z, 0.45 * F.lodP.z, cheb);
  let w1 = 1.0 - smoothstep(0.30 * F.lodP.w, 0.45 * F.lodP.w, cheb);
  let swellFoamDamp = ${coast ? 'mix(0.02, 1.0, clamp(cws.swellScale, 0.0, 1.0))' : '1.0'};
  let fwl = mix(fw1, fw0, w0) * w1 * swellFoamDamp;
  let fresh = breakingCompression(jxx,jzz,jxz,F.foamP.x) * swellFoamDamp;
  // The clipmaps age white water; they must not suppress a newly breaking crest
  // inside their footprint while their temporal accumulator is still catching up.
  var cover = clamp(max(max(fwl.r*0.75,fwl.g*0.95),fresh*0.8)*F.foamP.z,0.0,0.95);
  // aged foam breaks into wind-aligned streaks; fresh crest foam stays dense
  let freshK = clamp(fwl.g * 2.0 + fresh, 0.0, 1.0);
  cover *= mix(mix(0.35,1.0,smoothstep(0.25,0.75,streak)), 1.0, freshK);
  ${coast ? 'let shoreBreak = max(coastalBreakerFoam(xz, effHeight, sl, cws), sweCoastFoam * 0.52); cover = max(cover, shoreBreak * 0.78);' : ''}
  // soft threshold: thin foam is a translucent film, dense foam is opaque white
  // dense foam has crisp edges, thin decaying foam a soft translucent margin
  let soft = 0.04 + 0.14 * (1.0 - clamp(cover, 0.0, 1.0));
  let fm = smoothstep(1.0 - cover - fw - soft, 1.0 - cover + fw + soft, pat);
  var foamMask = clamp(fm * smoothstep(0.0, 0.5, cover), 0.0, 1.0) * (0.68 + 0.32 * smoothstep(0.3, 0.9, cover));
  // freshly broken crests: dense, almost opaque core
  foamMask = max(foamMask, smoothstep(0.55,0.95,fwl.g)*smoothstep(0.35,0.75,pat)*0.85*F.foamP.z);
  foamMask = max(foamMask, fresh*smoothstep(0.28,0.68,pat)*0.8*F.foamP.z);
  foamMask = max(foamMask,cover*0.22*smoothstep(0.3,0.75,pat));
  // Keep inner rising bow shoulder glassy; break persistent turning Kelvin/stern wakes (wkC.z)
  // into wispy cellular whitewater veins over translucent emerald-turquoise aerated subsurface water
  // instead of a solid chalk-white foam carpet.
  let bowCrestCell = smoothstep(0.28, 0.78, wkC.w * 0.86 + max(0.0, wkC.x - 0.14) * 0.88) * smoothstep(0.28, 0.78, pat * 0.62 + bub * 0.38);
  let wakeTrailRaw = clamp(wkC.z * 1.05, 0.0, 1.0);
  let wakeNoiseBreak = pat * 0.54 + bub * 0.30 + streak * 0.16;
  let wakeCoreSignal = wakeTrailRaw * (0.44 + 0.92 * wakeNoiseBreak) - (1.0 - pat) * 0.18;
  let wakeTrailCell = smoothstep(0.32, 0.88, wakeCoreSignal) * smoothstep(0.34, 0.84, pat * 0.62 + bub * 0.38);
  let wakeEdgeFiligree = smoothstep(0.18, 0.68, wakeTrailRaw) * smoothstep(0.56, 0.90, pat * 0.66 + streak * 0.34) * 0.30;
  foamMask = max(foamMask, max(bowCrestCell * 0.76, max(wakeTrailCell * 0.66, wakeEdgeFiligree)));
  // Beaufort 5-9 wind-driven storm whitecaps on steep crests & meandering irregular Langmuir windrows in heavy gales.
  let windSpd = F.windP[0].z;
  let galeFrac = smoothstep(7.5, 15.5, windSpd) * swellFoamDamp * F.foamP.z;
  if (galeFrac > 0.01) {
    let slopeMag = length(sl);
    let galeCrest = galeFrac * smoothstep(0.18, 1.35, effHeight) * smoothstep(0.11, 0.34, slopeMag) * smoothstep(0.26, 0.72, pat * 0.64 + bub * 0.36);
    // Real Langmuir windrows are wide-spaced, irregular, meandering wispy ribbons riding upper slopes & breaking patches (never regular stripes in dark troughs).
    let windrowGate = clamp(cover * 1.9 + smoothstep(-0.25, 0.85, effHeight) * smoothstep(0.28, 0.76, gustN) * 0.72, 0.0, 1.0);
    let langmuir = smoothstep(9.5, 16.0, windSpd) * swellFoamDamp * F.foamP.z * windrowGate * smoothstep(0.62, 0.90, streak) * smoothstep(0.42, 0.82, pat) * 0.30;
    foamMask = max(foamMask, max(galeCrest * 0.82, langmuir));
  }
  ${coast ? 'let shoreCell = smoothstep(0.24, 0.82, pat * 0.56 + bub * 0.44); foamMask = max(foamMask, shoreBreak * shoreCell * (0.58 + 0.42 * shoreBreak));' : ''}
  // submerged bubbles brighten and tint the water just beneath foam & inside turning vessel wakes (climate-calibrated via F.sssCol)
  let wakeAerated = clamp(wakeTrailRaw * 0.85 + wkC.w * 0.55, 0.0, 1.0);
  body += F.sssCol.rgb * (waterSun * 0.06 + ambient * 0.38) * clamp(max(cover, wakeAerated * 0.82), 0.0, 1.0);
  body += F.sssCol.rgb * (2.2 * skyUp * max(fwl.g * 0.35, wakeAerated * 0.26));
  // bubbly brightness variation inside the foam
  let foamAlb = vec3f(0.82, 0.87, 0.92) * (0.78 + 0.3 * bub);
  // diffuse: albedo * (sky irradiance / pi + sun * cos / pi); sky dominates at sunset
  // foam scatters light from the whole hemisphere (incl. the cool zenith): use a less saturated ambient
  let foamAmb = skyHemi * 1.0 + skyN * 0.3;
  let foamAmbN = mix(foamAmb, vec3f(dot(foamAmb, vec3f(0.2126, 0.7152, 0.0722))), 0.85);
  // grazing sun is largely self-shadowed by the foam's lumpy micro-structure
  let foamLit = foamAlb * ((sunE * max(dot(nrm, Ld), 0.0)+moonE*max(dot(nrm,lunarDirection()),0.0)) * 0.318 * 0.5 + foamAmbN * 1.55);

  if (F.post.w > 0.5) {
    // debug: r = foam cover, g = clamp(J), b = world foam level-0 weight
    if (F.post.w < 1.5) { return vec4f(cover, clamp(J * 0.5, 0.0, 1.0), w0 * 0.3, 1.0) * 0.2; }
    if (F.post.w > 2.5 && F.post.w < 3.5) { return vec4f(refl, 1.0); }
    if (F.post.w > 3.5 && F.post.w < 4.5) { return vec4f(vec3f(Fr), 1.0) * 0.5; }
    if (F.post.w > 4.5 && F.post.w < 5.5) { return vec4f(body * (1.0 - Fr), 1.0); }
    if (F.post.w > 5.5 && F.post.w < 6.5) { return vec4f(foamLit, 1.0); }
    if (F.post.w > 6.5 && F.post.w < 7.5) { return vec4f(skyUp, 1.0); }
    return vec4f(fwl.r, fwl.g, fresh, 1.0) * 0.2;
  }
  ${coast?'body = coastalBodySurf(body, wp, cws, sweCoastVel);':''}
  var col = body * (1.0 - Fr) + refl * Fr + spec+moonSpec;
  col = mix(col, foamLit, foamMask * 0.95);
  let oceanWorld = in.rel + F.camPos.xyz;
  let oceanView = normalize(-in.rel);
  let oceanAlb = mix(F.waterCol.rgb,foamAlb,foamMask);
  col += lightningSurface(nrm,oceanView,oceanAlb,.23)
    +worldFireSurface(oceanWorld,nrm,oceanView,oceanAlb,mix(.14,.42,foamMask))
    +lightningCloud(reflect(normalize(in.rel),nrm))*Fr;
  ${coast?'col = coastalSwashRich(col, wp, cws, effHeight, foamLit, sweCoastVel);':''}

  // ---- aerial perspective ----
  // aerial perspective: atmosphere extinction plus a marine haze floor
  col = surfaceAir(col, in.rel + F.camPos.xyz);
  return vec4f(col, 1.0);
}

// Visibility only: identical vertex positions, hull cutout and MSAA coverage.
// Colour writes are disabled; no wave shading or texture derivatives run here.
@fragment fn depthOnly(in: VSOut) -> @location(0) vec4f {
${OCEAN_HULL_MASK}
  return vec4f(0);
}
`; }

export const OCEAN = oceanSource();

// Remove only the surface shader's cutout. depthOnly retains the same mask.
// This variant can reject hidden fragments before any expensive shading.
export const OCEAN_VISIBLE = OCEAN.replace(OCEAN_HULL_MASK, '');
export function createCoastalOcean(coast,depthFirst){
  const code=oceanSource(coast);return depthFirst?code.replace(OCEAN_HULL_MASK,''):code;
}

// The legacy shader remains available for isolated ocean probes. The scene
// composes every submerged solid through this shared optical path.
export function createOpticalOcean(coast='',depthFirst=true,surfaceWaves=false,cameraProbe=false,cloudShadows=false){
  const transmission=WATER_TRANSMISSION.replace('mix(body,hit.source.rgb,transmission)',
    'mix(body,hit.source.rgb*waterTransmittanceBio(max(0.0,world.y-waterSourcePosition(hit.uv,hit.source.a).y)/max(-refract(-normalize(causticSourceDirection()),vec3f(0.0,1.0,0.0),1.0/WATER_REFRACTIVE_INDEX).y,0.25),optics.x,waterBioCdom())*waterCausticFactorFiltered(waterSourcePosition(hit.uv,hit.source.a),world.y,waterCausticPixelFootprint(waterSourcePosition(hit.uv,hit.source.a))),transmission)');
  const code=oceanSource(coast,surfaceWaves,cloudShadows)+transmission+WATER_AIR_TRANSMISSION
    +waterCausticFunctions({surfaceWaves,seaShadow:true})+UNDERWATER_INTERFACE
    +(cameraProbe?'\n@group(3)@binding(3)var<storage,read>cameraSea:array<f32,16>;\n':'')
    +ssrBindingsWGSL(3,4,5,'opticsSampler','aboveWaterSource')
    +(cloudShadows?cloudShadowGridWGSL(0,20,21):'');
  const optical=code.replace(/let\s+Fr\s*=\s*fresnelWater\(/,'let Fr = waterFresnel(')
    .replace(/let\s+refl\s*=\s*textureSampleLevel\(\s*envCube\s*,\s*sampC\s*,\s*R\s*,\s*envLod\s*\)\.rgb\s*;/,
      `var refl = textureSampleLevel(envCube, sampC, R, envLod).rgb;
  if (dist < 460.0 && F.post.w <= 0.5) {
    let ssrHit = ssrTrace(in.rel + F.camPos.xyz, nV, V, R, sig, in.pos.xy, clamp(260.0 + dist * 0.65, 180.0, 480.0));
    refl = mix(refl, ssrHit.rgb, ssrHit.a * 0.96);
  }`)
    .replace(/var\s+col\s*=\s*body\s*\*\s*\(1\.0\s*-\s*Fr\)/,
      `if(${cameraProbe?'cameraSea[9]==cameraSea[9]&&F.camPos.y==F.camPos.y&&F.camPos.y<cameraSea[9]-.005':'optics.w>.5&&optics.z==optics.z&&F.camPos.y==F.camPos.y&&F.camPos.y<optics.z-.005'}){
    return vec4f(underwaterBoundary(in.rel+F.camPos.xyz,nrm,V,skyHemi,foamMask,foamLit),1);
  }
  if (dist < 560.0 && Fr < 0.95) {
    let transReach = 1.0 - smoothstep(380.0, 560.0, dist);
    let transBody = mix(body, waterTransmission(in.rel + F.camPos.xyz, nrm, body), transReach);
    ${coast ? 'body = mix(transBody, body, clamp(cws.sediment * 0.72 + cws.rockImpact * 0.45, 0.0, 0.85));' : 'body = transBody;'}
  }
  if (optics.y > 0.5 && dist < 190.0) {
    let cSrc = waterSourceSample(in.pos.xy * F.screen.zw);
    if (cSrc.a > 0.01) {
      let surfZ = dot(in.rel, normalize(F.camFwd.xyz));
      let cDepth = cSrc.a - surfZ;
      ${coast ? `let cliffPulse = cws.rockFactor * smoothstep(0.22, 0.72, cws.swellScale) * (0.28 + 0.72 * smoothstep(-0.12, 0.45, effHeight));
      let collarWave = clamp(max(cws.rockImpact * 1.35 + cws.curlPhase * 0.42 + cws.breakFoam * 0.28, cliffPulse * 0.88), 0.0, 1.0);
      let collarRange = mix(0.16, 1.45, clamp(max(cws.rockImpact * 1.15, cliffPulse), 0.0, 1.0));
      if (collarWave > 0.04 && cDepth > 0.005 && cDepth < collarRange) {
        let lap = 0.55 + 0.45 * sin(F.camPos.w * 2.5 + wp.x * 0.48 - wp.y * 0.38);
        let collar = (1.0 - smoothstep(0.03, collarRange * 0.88, cDepth)) * smoothstep(0.20, 0.74, pat * 0.60 + bub * 0.40) * (0.72 + 0.28 * lap);
        foamMask = max(foamMask, collar * collarWave * 0.92 * (1.0 - smoothstep(130.0, 190.0, dist)));
      }` : `if (cDepth > 0.005 && cDepth < 0.85) {
        let lap = 0.55 + 0.45 * sin(F.camPos.w * 2.2 + in.xz.x * 0.45 - in.xz.y * 0.35);
        let collar = (1.0 - smoothstep(0.06, 0.72, cDepth)) * (0.48 + 0.52 * smoothstep(0.24, 0.76, pat * 0.65 + bub * 0.35)) * (0.72 + 0.28 * lap);
        foamMask = max(foamMask, collar * 0.82 * (1.0 - smoothstep(130.0, 190.0, dist)));
      }`}
    }
  }
  var col = body * (1.0 - Fr)`);
  return depthFirst?optical.replace(OCEAN_HULL_MASK,''):optical;
}

// Samples the displaced surface height under the hull & camera (inverting the horizontal
// Gerstner displacement with damped fixed-point iterations matching OCEAN_VS).
function buildHeightProbeWGSL(wakeSample, extraBindings = '', coast = '', useShallow = false) {
  return wakeSample + FRAME_WGSL + (coast ? '' : TIDE_STATE_STUB) + coast + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var dispTex: texture_2d_array<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<storage, read_write> outH: array<f32, 16>;
struct ProbeBoat { config: vec4f, origin: vec4f };
@group(0) @binding(4) var<uniform> boat: ProbeBoat;
@group(0) @binding(5) var<uniform> I: Interaction;
@group(0) @binding(6) var wakeTex: texture_2d<f32>;
@group(0) @binding(7) var wakeSamp: sampler;
@group(0) @binding(8) var slopeTex: texture_2d_array<f32>;
` + extraBindings + /* wgsl */ `
var<workgroup> pressureSlopes: array<vec2f, 10>;
var<workgroup> horizDisps: array<vec2f, 10>;
var<workgroup> centerInfo: array<f32, 2>;
fn dispAt(xz: vec2f) -> vec4f {
  ${coast ? 'let cws = coastalWaveState(xz);' : ''}
  var disp = vec3f(0.0);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    let cw = ${coast ? 'select(cws.chopScale, cws.swellScale, c <= 1u)' : '1.0'};
    var d = textureSampleLevel(dispTex, samp, xz * F.cascInvL[c >> 2u][c & 3u], c, 0.0).xyz * cw;
    ${coast ? 'if (c <= 1u) { d = coastalRefractDisp(d, cws); }' : ''}
    disp += d;
  }
  ${coast ? 'disp += cws.dispOffset;' : ''}
  let sweCoastV = ${coast ? '(1.0 - smoothstep(5.0, 14.0, max(0.0, -cws.bed))) * smoothstep(0.18, 0.72, cws.swellScale)' : '0.0'};
  return vec4f(disp, sweCoastV);
}
fn pressureSlopeAt(xz: vec2f) -> vec2f {
  ${coast ? 'let cws = coastalWaveState(xz);' : ''}
  var slope = vec2f(0.0);
  // Hull-footprint filtering prevents sparse quadrature aliasing short chop.
  let footprint = max(max(boat.config.y, boat.config.z) / 3.0, 3.1);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    let invL = F.cascInvL[c >> 2u][c & 3u];
    let lod = max(0.0, log2(max(1.0, footprint * invL * f32(textureDimensions(slopeTex).x))));
    let cw = ${coast ? 'select(cws.chopScale, cws.swellScale, c <= 1u)' : '1.0'};
    var sc = textureSampleLevel(slopeTex, samp, xz * invL, c, lod).xy * cw;
    ${coast ? 'if (c <= 1u) { sc = coastalRefractSlope(xz, sc, cws); }' : ''}
    slope += sc;
  }
  ${coast ? 'slope += cws.extraSlope;' : ''}
  return slope;
}
@compute @workgroup_size(10)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let forward = vec2f(sin(boat.config.x), -cos(boat.config.x));
  let right = vec2f(cos(boat.config.x), sin(boat.config.x));
  let f = (f32(id.x / 3u) - 1.0) * boat.config.y * 0.5;
  let r = (f32(id.x % 3u) - 1.0) * boat.config.z * 0.5;
  let goal = select(boat.origin.xz + forward * f + right * r, F.camPos.xz, id.x == 9u);
  var x0 = goal;
  // Damped fixed-point Gerstner inversion converges cleanly even on steep choppy=1.6 crests.
  for (var i = 0; i < 5; i++) {
    let d = dispAt(x0);
    x0 += (goal - x0 - d.xz) * 0.62;
  }
  let finalD = dispAt(x0);
  let sweH = ${coast && useShallow ? 'select(0.0, shallowWaterAt(goal).x * finalD.w, finalD.w > 0.001)' : '0.0'};
  let rawH = seaLevel() + finalD.y + wakeAt(goal).x + sweH;
  let hOk = (rawH == rawH) && (abs(rawH) < 1e4);
  let safeH = select(seaLevel(), rawH, hOk);
  outH[id.x] = safeH;
  pressureSlopes[id.x] = vec2f(0.0);
  horizDisps[id.x] = vec2f(0.0);
  if (id.x == 4u) {
    centerInfo[0] = ${coast ? 'coastalWaveState(x0).swellScale' : '1.0'};
    centerInfo[1] = safeH;
  }
  if (id.x < 9u) {
    let wf = select(1.0, 4.0, id.x / 3u == 1u);
    let wr = select(1.0, 4.0, id.x % 3u == 1u);
    let weight = wf * wr / 36.0;
    let rawSlope = pressureSlopeAt(x0) * weight;
    let sOk = (rawSlope == rawSlope) & (abs(rawSlope) < vec2f(1e4));
    pressureSlopes[id.x] = select(vec2f(0.0), rawSlope, sOk);
    let rawDisp = finalD.xz * weight;
    let dOk = (rawDisp == rawDisp) & (abs(rawDisp) < vec2f(1e4));
    horizDisps[id.x] = select(vec2f(0.0), rawDisp, dOk);
  }
  workgroupBarrier();
  if (id.x == 0u) {
    var meanSlope = vec2f(0.0);
    var meanDisp = vec2f(0.0);
    for (var i = 0u; i < 9u; i++) {
      meanSlope += pressureSlopes[i];
      meanDisp += horizDisps[i];
    }
    let mOk = (meanSlope == meanSlope) & (abs(meanSlope) < vec2f(1e4));
    let safeSlope = select(vec2f(0.0), meanSlope, mOk);
    let hDispOk = (meanDisp == meanDisp) & (abs(meanDisp) < vec2f(1e4));
    let safeDisp = select(vec2f(0.0), meanDisp, hDispOk);
    outH[10] = safeSlope.x;
    outH[11] = safeSlope.y;
    outH[12] = safeDisp.x;
    outH[13] = safeDisp.y;
    outH[14] = centerInfo[0];
    outH[15] = centerInfo[1];
  }
}
`;
}

export const HEIGHT_PROBE = buildHeightProbeWGSL(WAKE_SAMPLE);
export const FLEET_HEIGHT_PROBE = buildHeightProbeWGSL(FLEET_WAKE_SAMPLE, /* wgsl */ `
@group(0) @binding(9) var<uniform> I2:Interaction;
@group(0) @binding(10) var wakeTex2:texture_2d<f32>;
`);
export function createSceneHeightProbe(coast = '') {
  return buildHeightProbeWGSL(
    SCENE_WAKE_SAMPLE,
    /* wgsl */ `
@group(0) @binding(9) var<uniform> I2:Interaction;
@group(0) @binding(10) var wakeTex2:texture_2d<f32>;
` + surfaceWaveSource(0, 11, 12),
    coast,
    true,
  );
}
export const SCENE_HEIGHT_PROBE = createSceneHeightProbe('');
