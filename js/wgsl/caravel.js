import { FRAME_WGSL, ATMO_CORE_WGSL, ENV_MIPS, HULL_HOLE_LIMIT, HULL_CRATER_LIMIT, SANE_HDR } from './common.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { DECK_PROFILE, DECK_SAMPLING } from './deck.js';
import { VESSEL_RIG, VESSEL_LIGHTING, CANVAS_OPTICS } from './vessel.js';
import { SHADOW_SAMPLE } from './shadows.js';
import { ADDITIONAL_DESIGNS } from '../models/additional.js';
import { LATER_SAIL_DESIGNS } from '../models/later-sail.js';
import { vesselDeck } from '../hull.js';
import { VESSEL_COLOURS_WGSL, VESSEL_COLOURS_MATERIAL, VESSEL_COLOURS_PENNANT } from './ship-colours.js';

// Rules that decide which finish a fragment of a vessel receives, kept as functions of plain
// values so a test can ask them questions without drawing a ship.
export const VESSEL_FINISH_RULES = /* wgsl */ `
// The later sailing ships (js/later-sail-ships.js) build their masts as general trim.
fn laterSailModel(model:f32)->bool {return ${Object.values(LATER_SAIL_DESIGNS).map(d=>`abs(model-${d.modelCode}.0)<.5`).join(' || ')};}
// The Niña's bowsprit as js/caravel.js builds it: a tapering spar from the forecastle to its tip.
fn ninaBowspritTimber(p:vec3f)->bool {
  let a=vec3f(0.0,${(vesselDeck(-4.8)+0.12).toFixed(5)},-4.8);let ab=vec3f(0.0,2.05,-8.4)-a;
  let t=clamp(dot(p-a,ab)/dot(ab,ab),0.0,1.0);
  return distance(p,a+ab*t)<mix(0.145,0.045,t)+0.012;
}
// Masts and spars carry material 10. General trim (material 1) near the centreline is not a
// mast: binnacles, bitts, stair rails and deck beams keep their own look. Two ships whose
// meshes still build spars as trim are recognised by narrow tests until those meshes say so
// themselves: the later sailing ships, and the Niña's bowsprit by its own volume.
fn vesselMastSpar(material:u32,model:f32,p:vec3f)->bool {
  return material==10u || (material==1u && ((laterSailModel(model) && abs(p.x)<0.24 && p.y>0.65) || (model<.5 && ninaBowspritTimber(p))));
}
// Painted iron hoops survive only on the later ships' trim-built masts, which have none
// modelled; every other mast carries its hoops and wooldings as geometry. The band edge is
// filtered to its footprint (the change of height*1.35 across a pixel) so it fades at range
// and does not crawl.
fn mastHoopBand(material:u32,model:f32,height:f32,footprint:f32)->f32 {
  if(!(laterSailModel(model) && material==1u && height>0.85 && height<6.4)){return 0.0;}
  let offBand=abs(fract(height*1.35)-0.5);
  return (1.0-smoothstep(0.036-footprint,0.036+footprint,offBand))*(1.0-smoothstep(0.25,0.5,footprint));
}
// The sea touches the outside of the hull only: planking that faces outboard, and the end
// faces of bow and stern. Decks, thwarts and the inner face of the planking stay dry.
fn hullExteriorFace(p:vec3f,normal:vec3f)->bool {
  return abs(p.x)>0.18 && normal.y<0.5 && (normal.x*sign(p.x)>0.12 || (normal.z*sign(p.z)>0.6 && abs(p.z)>4.6));
}
// Ten cloths across a sail. The seam distance is nil on the stitching; each cloth bellies
// between two seams, so the pillow is greatest midway and nil on the stitching.
fn sailClothSeam(u:f32)->f32 {return abs(fract(u*10.0)-0.5);}
fn sailPanelPillow(u:f32)->f32 {return sin(fract(u*10.0+0.5)*3.14159265);}
`;

// Exact marker recognized by createSubmergedShader. Both hull and rudder retain
// their authored material IDs/finishes; only the surrounding optical medium
// changes in the capture variant. No new resource or vertex-layout contract.
// The continuum's under-water capture composes the medium with `capture` true from the first.
const vesselMaterialMedium=(capture=false)=>/* wgsl */ `
const vesselWaterCapture=${capture};
fn vesselWoodDielectricF0()->f32 {
  let medium=select(1.0,1.333,vesselWaterCapture);
  let ratio=(1.5-medium)/(1.5+medium);return select(0.04,ratio*ratio,vesselWaterCapture);
}
fn vesselAirFilm(film:f32)->f32 {return select(film,0.0,vesselWaterCapture);}
fn vesselWoodMaterial(material:u32,paintedWood:bool)->bool {
  return paintedWood || material==0u || material==1u || material==5u || material==6u || material==7u || material==10u ||
    material==14u || material==15u || material==16u || material==17u || material==18u;
}
fn vesselWoodOptics(rough:f32,absorbed:f32,film:f32,relief:f32,grain:f32)->vec4f {
  let darkening=mix(1.0,0.58,absorbed);
  let intrinsic=mix(rough,max(0.62,rough-0.15),absorbed);
  // Once immersed there is no outer water/air boundary atop a wet board. Keep
  // absorption and grain, but do not varnish the submerged surface with that
  // air-side film lobe. This helper is shared by every timber material.
  let surfaceFilm=vesselAirFilm(film)*(0.35+0.65*(1.0-smoothstep(0.12,0.65,relief+grain*0.25)));
  return vec4f(darkening,mix(intrinsic,0.27+grain*0.09,surfaceFilm),vesselWoodDielectricF0(),surfaceFilm);
}
`;
export const VESSEL_MATERIAL_MEDIUM=vesselMaterialMedium(false);

// Authored aged/cast-iron finish, not a measured Victory conservation recipe.
// Oxide is a dark dielectric; exposed iron is a separate area fraction. A dark
// diffuse colour must not also stand in for the conductor's F0. Approximate
// linear bare-iron reflectance follows Filament's common-metal reference:
// https://google.github.io/filament/main/materials.html#materialmodels/litmodel/basecolor
// Water's IOR=1.33 gives about 2% normal-incidence reflectance. Its surface film
// is a second lobe, not absorbed timber moisture or a smoother metal substrate.
export const IRON_SURFACE = /* wgsl */ `
const vesselIronWaterF0=0.020059312;
struct VesselIronSurface {
  albedo:vec3f,f0:vec3f,rough:f32,bare:f32,relief:f32,film:f32,filmRough:f32,
};
fn vesselIronNoise(p:vec3f,frequency:f32)->f32 {
  return (gnoise(p.xy*frequency)+gnoise(p.yz*frequency+vec2f(7.1,3.9))+
    gnoise(p.zx*frequency+vec2f(13.7,19.3)))/3.0;
}
fn vesselIronSurface(p:vec3f,footprint:f32,film:f32)->VesselIronSurface {
  // Metres in the undeformed object frame keep the finish fixed to the gun.
  // Remove unresolved surface frequencies from colour, roughness AND relief.
  let coarse=vesselIronNoise(p,8.0)*(1.0-smoothstep(0.025,0.10,footprint));
  let pits=vesselIronNoise(p,85.0)*(1.0-smoothstep(0.002,0.008,footprint));
  var surface:VesselIronSurface;
  surface.bare=clamp(0.06+coarse*0.16,0.02,0.14);
  surface.albedo=vec3f(0.020,0.019,0.017)*(0.94+coarse*0.22);
  surface.f0=mix(vec3f(0.04),vec3f(0.55,0.57,0.57),surface.bare);
  surface.rough=clamp(0.73+coarse*0.16+pits*0.12,0.62,0.86);
  surface.relief=coarse*0.0007+pits*0.00016;
  surface.film=clamp(film,0.0,1.0);surface.filmRough=0.23+coarse*0.06;
  return surface;
}
fn vesselIronTransmission(film:f32,nv:f32,nl:f32)->f32 {
  let fv=vesselFresnel(vec3f(vesselIronWaterF0),nv).x;
  let fl=vesselFresnel(vec3f(vesselIronWaterF0),nl).x;
  return mix(1.0,(1.0-fv)*(1.0-fl),film);
}
`;
// A vessel's shading in three parts: its prelude (what it reads, group 0, and the vertex it is handed), its vertex
// stage from her posed assembly, and vesselShade, which wears and lights one fragment. A damaged ship's variant also
// reads her damage record (group 0, binding 15) and asks vesselSurvives what shot and tearing have taken away; the
// continuum's vessel material (js/vessel-continuum.js) wears that variant on every ship, whose record is empty until
// she is struck. `capture` composes the medium for the water's own capture.
function vesselPrelude(damaged,capture=false) { return FRAME_WGSL + ATMO_CORE_WGSL + DECK_PROFILE + VESSEL_RIG + VESSEL_LIGHTING + CANVAS_OPTICS + SHADOW_SAMPLE + vesselMaterialMedium(capture) + IRON_SURFACE + VESSEL_FINISH_RULES + VESSEL_COLOURS_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(5) var<storage, read> sunVis: array<f32, 4>;
@group(0) @binding(6) var<uniform> hull: Hull;
@group(0) @binding(7) var waterScene: texture_2d<f32>;
@group(0) @binding(8) var dispTex: texture_2d_array<f32>;
@group(0) @binding(9) var repeatSamp: sampler;
@group(0) @binding(10) var oakAlbedo: texture_2d<f32>;
@group(0) @binding(11) var oakSampler: sampler;
@group(0) @binding(12) var deckWater: texture_2d<f32>;
@group(0) @binding(13) var<storage,read> moisture:array<vec2f>;
@group(0) @binding(14) var<storage,read> wetLookup:array<u32>;
${damaged?`// Holes in local metres with their radius, then craters in design coordinates. See hull-flood.js.
struct HullCrater { at:vec3f, packed:u32 };
struct HullDamage { scale:vec4f, level:vec4f, holes:array<vec4f,${HULL_HOLE_LIMIT}>, flows:array<vec4f,${HULL_HOLE_LIMIT}>, craters:array<HullCrater,${HULL_CRATER_LIMIT}> };
@group(0) @binding(15) var<uniform> hullDamage:HullDamage;
`:''}` + SKY_RENDER_FUNCS + DECK_SAMPLING + /* wgsl */ `
struct BoatVertex {
  ${damaged?'@invariant ':''}@builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) local: vec3f,
  @location(3) @interpolate(flat) material: u32,
  @location(4) normalLocal: vec3f,
  @location(5) uv: vec2f,
  @location(6) wet:vec2f,
  ${damaged?'@location(7) damage: f32,':''}
};
`; }
function vesselVertexWGSL() { return /* wgsl */ `
@vertex fn vs(@location(0) position: vec3f, @location(1) normal: vec3f, @location(2) material: f32, @location(3) uv: vec2f,@builtin(vertex_index) index:u32) -> BoatVertex {
  let inputNormLen=length(normal);
  let unitInputNormal=select(normal,normal/max(inputNormLen,0.0001),inputNormLen>1.002);
  let rig=rigVertex(position,normal,material,uv);
  let rawRigLen=length(rig.normal);
  let unitRigNormal=select(rig.normal,rig.normal/max(rawRigLen,0.0001),rawRigLen>1.002);
  let relative = rotateHull(rig.position * rig.scale) + hull.origin.xyz - F.camPos.xyz;
  var o: BoatVertex;
  o.pos = F.viewProj * vec4f(relative, 1.0);
  o.world = relative + F.camPos.xyz;
  o.normal = normalize(rotateHull(unitRigNormal / rig.scale));
  o.local = position;
  o.material = u32(material); o.normalLocal = unitInputNormal; o.uv=uv;o.wet=moisture[wetLookup[index]];
  return o;
}
`; }
function vesselShadeWGSL(damaged, variant = 'full') {
  const isSolidOnly = variant === 'solid' && !damaged;
  return /* wgsl */ `
fn oceanHeight(p: vec2f) -> f32 {
  var h = 0.0;
  for (var c = 0u; c < 3u; c++) {
    h += textureSampleLevel(dispTex, repeatSamp, p * F.cascInvL[c >> 2u][c & 3u], c, 1.0).y;
  }
  return h;
}
// Roughness-filtered ocean radiance, with continuous screen-edge confidence.
// waterY is the sea surface height under the fragment, sampled once by the caller.
fn waterLight(world: vec3f, direction: vec3f, roughness: f32, waterY: f32) -> vec3f {
  let env = textureSampleLevel(envCube, sampC, direction, roughness * 8.0).rgb;
  if (direction.y >= -0.025) { return env; }
  let dy = min(direction.y, -0.03);
  let t = clamp((waterY - world.y) / dy, 0.0, 100.0);
  let clip = F.viewProj * vec4f(world + direction * t - F.camPos.xyz, 1.0);
  let uv = clip.xy / max(clip.w, 0.0001) * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let confidence = smoothstep(0.015,0.14,edge) * smoothstep(0.0,0.5,clip.w)
      * smoothstep(0.025,0.16,-direction.y) * smoothstep(0.0,0.3,t);
  let lod = 0.5 + roughness * 5.0;
  let ocean = textureSampleLevel(waterScene, sampC, clamp(uv,vec2f(0.001),vec2f(0.999)), lod).rgb;
  // A rough timber reflection integrates light over a broad lobe. Individual
  // HDR sun glitter pixels must not behave as point emitters on the wood.
  let limit=env*4.0 + sunIlluminance()*sunVis[0]*0.08 + vec3f(0.02);
  let filteredOcean=min(ocean,limit);
  return mix(env,filteredOcean,confidence*0.55);
}
fn vesselPainted(material:u32)->bool {return material==20u || material==21u || material==23u || material==24u || material==26u;}
fn vesselClothEdge(uv:vec2f,material:u32)->f32 {
  let squareEdge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let triangleEdge=min(min(uv.x,uv.y),(1.0-uv.x-uv.y)*0.70710678);
  return select(squareEdge,triangleEdge,material==13u);
}
${damaged?`// A ball leaves a ragged opening, torn further along the run of the planks. How far into its
// splintered margin this point lies, or below zero inside the hole itself.
fn hullHoleRim(p:vec3f)->f32 {
  let count=min(u32(hullDamage.scale.w),${HULL_HOLE_LIMIT}u);
  if(count==0u){return 0.0;}
  var rim=0.0;
  let metres=p*hullDamage.scale.xyz;
  for(var i=0u;i<count;i++){
    let hole=hullDamage.holes[i];
    // Measured across her side only: the planks around a hole have been stove in well inboard of it.
    let d=metres-hole.xyz;
    if(abs(d.x)>1.2){continue;}
    let distance=length(d.yz*vec2f(1.0,.82));
    if(distance>hole.w*1.8+.08){continue;}
    let around=d.yz/max(length(d.yz),.0001);
    let ragged=.84+.55*gnoise(around*1.7+hole.xz*9.0)+.2*gnoise(vec2f(metres.z*22.0,metres.y*48.0));
    let edge=hole.w*ragged;
    if(distance<edge){return -1.0;}
    rim=max(rim,1.0-smoothstep(edge,edge*1.3+.035,distance));
  }
  return rim;
}
fn ropeFray(p:vec3f)->f32 {return gnoise(vec2f((p.x+p.z)*32.0,p.y*48.0));}
fn ropeParted(p:vec3f,damage:f32)->bool {return damage>0.58 && ropeFray(p)>1.18-damage*0.65;}
// Anisotropic linen tear field: canvas rips preferentially along vertical warp strips
// and seams, with ragged shot holes and frayed cross-weft threads around the tear rim.
struct CanvasTear {value:f32,threshold:f32,fray:f32};
fn canvasTear(uv:vec2f,p:vec3f,material:u32,damage:f32)->CanvasTear {
  let warpTear=gnoise(vec2f(uv.x*42.0+floor(uv.x*10.0)*3.7,uv.y*8.5));
  let shotTear=gnoise(vec2f(uv.x*16.0+p.x*2.1,uv.y*16.0+p.y*1.9));
  let threadFray=gnoise(vec2f(uv.x*170.0,uv.y*55.0));
  let seamWeakness=(1.0-smoothstep(0.0,0.14,abs(fract(uv.x*10.0)-0.5)))*0.18;
  let keepRim=(1.0-smoothstep(0.0,0.035,vesselClothEdge(uv,material)))*0.35;
  return CanvasTear(warpTear*0.48+shotTear*0.34+threadFray*0.18+seamWeakness-keepRim,clamp(0.96-damage*0.56,0.24,0.92),threadFray);
}
// What of a damaged ship survives: false where a hole, parted rope or torn canvas has taken her surface away, which
// is then never drawn: masked out of the view's samples, and left out of the water's single-sampled capture.
fn vesselSurvives(in:BoatVertex)->bool {
  if(u32(hullDamage.scale.w)>0u && vesselWoodMaterial(in.material,vesselPainted(in.material)) && hullHoleRim(in.local)<0.0){return false;}
  if((in.material==2u || in.material==12u || in.material==19u) && ropeParted(in.local,in.damage)){return false;}
  if((in.material==9u || in.material==13u) && in.damage>0.04){
    let tear=canvasTear(in.uv,in.local,in.material,in.damage);
    if(tear.value>tear.threshold){return false;}
  }
  return true;
}
struct VesselCraterHit { albedo:vec3f, rough:f32, metal:f32, normal:vec3f, lightMul:f32, maxRim:f32 };
fn vesselApplyCraterDamage(p:vec3f, normalLocal:vec3f, material:u32, isWood:bool, paintedWood:bool, damage:f32, timber:vec3f, albedoIn:vec3f, roughIn:f32, metalIn:f32, nIn:vec3f) -> VesselCraterHit {
  var albedo = albedoIn;
  var rough = roughIn;
  var metal = metalIn;
  var n = nIn;
  var craterLightMul = 1.0;
  var maxRim = 0.0;
  let craterCount = min(u32(hullDamage.level.w), ${HULL_CRATER_LIMIT}u);
  let isSternSurface = p.z > 4.2 && (isWood || paintedWood || material == 11u || material == 25u);
  let isSuperstructureWall = p.y > 0.45 && (isWood || paintedWood || material == 11u) && abs(normalLocal.y) < 0.68;
  let canCrater = ((isWood || paintedWood || material == 22u) && abs(p.x) > 0.22 && abs(normalLocal.x) > 0.16) || isSternSurface || isSuperstructureWall;
  if (craterCount > 0u && canCrater) {
    let strakeH = 0.054;
    let strakeRow = floor(p.y / strakeH);
    let strakeFract = fract(p.y / strakeH);
    let strakeSeamDist = abs(strakeFract - 0.5);
    var noiseReady = false;
    var splFine = 0.0;
    var splMed = 0.0;
    var toothWave = 0.0;
    var splinterJag = 0.0;
    var maxPocket = 0.0;
    var maxBreach = 0.0;
    var bestDy = 0.0;
    var bestDz = 0.0;
    var bestCr = 0.068;
    var bestHits = 1.0;
    var bestDepth = 0.18;

    for (var ci = 0u; ci < craterCount; ci++) {
      let crater = hullDamage.craters[ci];
      let cx = crater.at.x;
      let cy = crater.at.y;
      let dy = p.y - cy;
      if (abs(dy) > 0.32) { continue; }
      let cz = crater.at.z;
      let isSternCrater = cz > 4.2 && p.z > 4.2;
      let isTransverseWall = abs(normalLocal.z) > 0.45 && abs(p.z - cz) < 0.34;
      let isCenterSuperstructure = p.y > 0.45 && abs(cx) < 0.75 && abs(p.x - cx) < 0.45;
      if (!isSternCrater && !isTransverseWall && !isCenterSuperstructure && cx * p.x <= 0.0) { continue; }
      if ((isSternCrater || isTransverseWall) && abs(p.x - cx) > 0.45) { continue; }
      let dz = select(p.z - cz, p.x - cx, (isSternCrater || isTransverseWall) && abs(normalLocal.z) > 0.45);
      if (abs(dz) > 0.46) { continue; }
      if (!noiseReady) {
        splFine = gnoise(vec2f(p.z * 44.0, p.y * 240.0));
        splMed = gnoise(vec2f(p.z * 18.0 + strakeRow * 4.3, p.y * 92.0));
        toothWave = gnoise(vec2f(strakeRow * 19.3 + floor(p.z * 8.0) * 7.1, p.y * 360.0));
        splinterJag = (splFine - 0.48) * 0.46 + (toothWave - 0.48) * 0.42;
        noiseReady = true;
      }

      let w3 = crater.packed;
      let cr = max(0.052, f32(w3 & 0xFFFu) / 4000.0);
      let cDepth = f32((w3 >> 12u) & 0xFFFu) / 1000.0;
      let cHits = f32(max(1u, (w3 >> 24u) & 0xFFu));

      let crRowHash = fract(sin(strakeRow * 73.1 + floor(cz * 11.0) * 19.7) * 15731.3) - 0.5;
      let rowCenterY = (strakeRow + 0.5) * strakeH;
      let ayRaw = abs(dy) / (cr * 0.88);
      let ayQuant = abs(rowCenterY - cy) / (cr * 0.88);
      let ayStepped = mix(ayRaw, ayQuant, 0.52);
      let azRaw = abs(dz - crRowHash * cr * 0.44) / (cr * (1.22 + abs(crRowHash) * 0.42));
      let azJagged = max(0.0, azRaw - splinterJag * 0.48);
      let dPlank = max(ayStepped * 0.96, azJagged * 0.88 + ayStepped * 0.24);

      let seamReach = 1.45 + min(0.75, (cHits - 1.0) * 0.25);
      let seamSplit = smoothstep(0.37, 0.48, strakeSeamDist) * (1.0 - smoothstep(0.50, seamReach, azRaw)) * (1.0 - smoothstep(0.28, 0.96, ayRaw));
      let rimW = max(seamSplit * 0.90, 1.0 - smoothstep(0.66, 1.18, dPlank));
      if (rimW > maxRim) {
        maxRim = rimW;
        bestDy = dy;
        bestDz = dz;
        bestCr = cr;
        bestHits = max(bestHits, cHits);
        bestDepth = max(bestDepth, cDepth);
      }
      let pocketW = 1.0 - smoothstep(0.56, 0.74, dPlank);
      if (pocketW > maxPocket) {
        maxPocket = pocketW;
        bestDy = dy;
        bestDz = dz;
        bestCr = cr;
        bestHits = max(bestHits, cHits);
        bestDepth = max(bestDepth, cDepth);
      }
      let penetrated = cDepth >= 0.22 || cHits >= 1.5;
      let coreOpen = select(0.16, min(0.64, 0.38 + (cHits - 1.0) * 0.09), penetrated);
      let breachW = 1.0 - smoothstep(coreOpen - 0.12, coreOpen + 0.08, dPlank + (splFine - 0.5) * 0.18);
      if (breachW > maxBreach) {
        maxBreach = breachW;
        bestHits = max(bestHits, cHits);
        bestDepth = max(bestDepth, cDepth);
      }
    }

    if (maxRim > 0.01 && material != 11u) {
      let seamDark = smoothstep(0.38, 0.49, strakeSeamDist);
      let grainTone = clamp(0.44 + 0.82 * splFine + 0.36 * (splMed - 0.5), 0.18, 1.38);
      let freshOak = mix(vec3f(0.26, 0.15, 0.065), vec3f(0.76, 0.52, 0.25), clamp(grainTone * 0.78, 0.0, 1.0)) * (1.0 - 0.62 * seamDark);
      let stripPaint = smoothstep(0.08, 0.34, maxRim);
      albedo = mix(albedo, freshOak, stripPaint);
      rough = clamp(rough + stripPaint * 0.15, 0.04, 0.98);
      metal *= 1.0 - stripPaint * 0.92;

      let bevelBand = stripPaint * (1.0 - maxPocket * 0.80);
      let dyNorm = clamp(bestDy / max(bestCr, 0.05), -1.25, 1.25);
      let dzNorm = clamp(bestDz / max(bestCr, 0.05), -1.25, 1.25);
      var localDeltaN = vec3f(
        -sign(p.x) * 0.35 * bevelBand,
        (-dyNorm * 0.95 + (splFine - 0.5) * 0.55) * bevelBand,
        (-dzNorm * 0.82 + (toothWave - 0.5) * 0.45) * bevelBand
      );

      if (maxPocket > 0.01) {
        let ribCoord = (p.z + 0.025) / 0.132;
        let ribFract = fract(ribCoord);
        let ribSigned = (ribFract - 0.5) * 2.0;
        let isRib = 1.0 - smoothstep(0.56, 0.68, abs(ribSigned));
        let ribEdgeShadow = smoothstep(0.45, 0.68, abs(ribSigned)) * isRib;
        let ribGrain = gnoise(vec2f(p.z * 230.0, p.y * 32.0));
        let futtockOak = mix(vec3f(0.24, 0.14, 0.06), vec3f(0.54, 0.35, 0.16), clamp(0.36 + 0.78 * ribGrain, 0.0, 1.0)) * (1.0 - 0.35 * ribEdgeShadow);
        let ceilingSeam = smoothstep(0.38, 0.49, abs(fract(p.y / 0.068) - 0.5));
        let backingCeiling = mix(vec3f(0.14, 0.082, 0.036), vec3f(0.32, 0.19, 0.085), clamp(0.35 + 0.65 * splFine, 0.0, 1.0)) * (1.0 - 0.55 * ceilingSeam);
        let lipShadow = clamp(smoothstep(-0.18, 0.48, dyNorm) * 0.42 + smoothstep(0.38, 0.82, abs(dzNorm)) * 0.20, 0.0, 0.54);
        let frameTimber = mix(backingCeiling, futtockOak, isRib) * (1.0 - lipShadow);

        let ribStumpJag = (ribGrain - 0.45) * 0.28 + (toothWave - 0.5) * 0.22;
        let isPenetrated = bestDepth >= 0.22 || bestHits >= 1.5;
        let ribFractured = select(
          (1.0 - isRib) * 0.45,
          smoothstep(0.14, 0.46, maxBreach - isRib * 0.12 + ribStumpJag),
          isPenetrated
        );
        let cavityMask = clamp(maxBreach * ribFractured, 0.0, 1.0);
        let innerKnee = gnoise(vec2f((p.z + p.y) * 28.0, (p.y - p.z) * 28.0));
        let innerStructure = mix(vec3f(0.042, 0.026, 0.012), vec3f(0.16, 0.095, 0.042), clamp(0.25 + 0.75 * innerKnee, 0.0, 1.0));
        let deepCavity = mix(innerStructure, vec3f(0.018, 0.012, 0.006), clamp((bestDepth - 0.20) * 1.4 + (bestHits - 1.0) * 0.24, 0.0, 0.78));
        let pocketColor = mix(frameTimber, deepCavity, cavityMask);

        albedo = mix(albedo, pocketColor, maxPocket);
        rough = mix(rough, 0.94, maxPocket);
        craterLightMul = mix(1.0, mix(0.76, 0.24, cavityMask), maxPocket);

        let ribBevelZ = -ribSigned * isRib * (1.0 - cavityMask * 0.7) * 0.75;
        let stumpBevelY = -dyNorm * (0.45 + 0.40 * cavityMask);
        localDeltaN += vec3f(-sign(p.x) * 0.42 * maxPocket, stumpBevelY * maxPocket, ribBevelZ * maxPocket);
      }
      n = normalize(n + rotateHull(localDeltaN));
    }
  } else {
    let dmg = clamp(damage, 0.0, 1.5);
    if (dmg > 0.01 && material != 11u) {
      let splNoise = gnoise(vec2f(p.z * 22.0 + p.y * 7.0, p.y * 54.0 - p.x * 19.0));
      let splFine = gnoise(vec2f(p.z * 95.0, p.y * 185.0 + splNoise * 4.5));
      let strakeSplit = smoothstep(0.32, 0.48, abs(fract(p.y * 14.0 + splNoise * 0.25) - 0.5));
      let rawOak = mix(timber * vec3f(1.38, 0.98, 0.56), vec3f(0.68, 0.48, 0.23), 0.45) * (0.72 + 0.52 * splFine) * (1.0 - 0.45 * strakeSplit);
      let stripPaint = smoothstep(0.08, 0.34, dmg + splNoise * 0.12);
      if (isWood || paintedWood) {
        albedo = mix(albedo, rawOak, stripPaint);
      }
      let rimScorch = smoothstep(0.06, 0.22, dmg) * (1.0 - smoothstep(0.28, 0.55, dmg));
      albedo *= mix(1.0, 0.52, rimScorch);
      let deepCavity = smoothstep(0.55, 1.35, dmg + splNoise * 0.10);
      let charredInterior = rawOak * 0.18 + vec3f(0.028, 0.020, 0.014);
      albedo = mix(albedo, charredInterior, deepCavity * 0.88);
      rough = clamp(rough + stripPaint * 0.18, 0.04, 0.99);
      metal *= 1.0 - stripPaint * 0.85;
    }
  }
  return VesselCraterHit(albedo, rough, metal, n, craterLightMul, maxRim);
}
struct VesselWindowShatter { albedo:vec3f, rough:f32, metal:f32, normal:vec3f, lightMul:f32, holeMask:f32, shardRim:f32 };
fn vesselApplyWindowShatter(p:vec3f, normalLocal:vec3f, winDmg:f32, windowPaneMask:f32, albedoIn:vec3f, roughIn:f32, metalIn:f32, nIn:vec3f, lightMulIn:f32) -> VesselWindowShatter {
  let sashU = select(p.z * 34.0, p.x * 36.0, abs(normalLocal.z) > 0.45);
  let sashV = p.y * 28.0;
  let paneCoord = vec2f(sashU, sashV);
  let paneId = floor(paneCoord);
  let paneUV = fract(paneCoord) - vec2f(0.5);
  let paneHash = fract(sin(dot(paneId, vec2f(127.1, 311.7))) * 43758.5453);
  let angle = select(0.0, atan2(paneUV.y, paneUV.x), dot(paneUV, paneUV) > 1e-8);
  let shardRay = sin(angle * 7.0 + paneHash * 18.0) * 0.55 + cos(angle * 13.0 - paneHash * 29.0) * 0.45;
  let radialDist = length(paneUV * vec2f(1.08, 0.94));
  let paneBreakSeverity = winDmg + (paneHash - 0.38) * 0.42;
  let holeRadius = clamp((paneBreakSeverity - 0.18) * 0.62, 0.0, 0.52);
  let jaggedBoundary = holeRadius * (0.72 + 0.34 * shardRay);
  let windowHoleMask = windowPaneMask * (1.0 - smoothstep(jaggedBoundary - 0.045, jaggedBoundary + 0.035, radialDist));
  let radialCrack = 1.0 - smoothstep(0.0, 0.085, abs(sin(angle * 6.0 + paneHash * 12.0 + radialDist * 4.5)));
  let ringCrack = 1.0 - smoothstep(0.0, 0.06, abs(fract(radialDist * 5.5 + shardRay * 0.22) - 0.5));
  let shardRimBand = windowPaneMask * (1.0 - windowHoleMask) * smoothstep(0.04, 0.45, paneBreakSeverity);
  let crackTrace = clamp((radialCrack * 0.72 + ringCrack * 0.48) * shardRimBand, 0.0, 1.0);
  let edgeBevel = windowPaneMask * (1.0 - windowHoleMask) * (1.0 - smoothstep(jaggedBoundary, jaggedBoundary + 0.14, radialDist)) * step(0.04, holeRadius);
  let windowShardRim = clamp(edgeBevel + crackTrace * 0.75, 0.0, 1.0);
  let frostedShard = mix(vec3f(0.58, 0.68, 0.72), vec3f(0.92, 0.96, 0.98), clamp(edgeBevel * 1.2 + shardRay * 0.3, 0.0, 1.0));
  let darkCabinVoid = vec3f(0.008, 0.006, 0.005);
  let albedo = mix(mix(albedoIn, frostedShard, windowShardRim * 0.88), darkCabinVoid, windowHoleMask);
  let rough = mix(mix(roughIn, 0.18, windowShardRim), 0.98, windowHoleMask);
  let metal = mix(metalIn, 0.0, max(windowHoleMask, windowShardRim * 0.5));
  let lightMul = mix(lightMulIn, 0.12, windowHoleMask);
  let shardTilt = vec3f(
    cos(angle * 5.0 + paneHash * 9.0) * 0.48 * windowShardRim,
    sin(angle * 5.0 - paneHash * 7.0) * 0.48 * windowShardRim,
    0.22 * windowShardRim
  );
  let n = normalize(nIn + rotateHull(shardTilt));
  return VesselWindowShatter(albedo, rough, metal, n, lightMul, windowHoleMask, windowShardRim);
}
`:''}fn vesselShade(in: BoatVertex, front: bool) -> vec4f {
  let p = in.local;
  var wet=clamp(in.wet,vec2f(0),vec2f(1));
  if(in.material==0u && abs(p.y-deckFloor(p.z))<0.08){wet.x=max(wet.x,sampleDeck(deckUV(p)).z);}
  var n = normalize(in.normal) * select(-1.0,1.0,front);
  let grainUV = in.uv;
  let materialPoint = p * vec3f(hull.size.x / 3.6, hull.right.w, hull.size.y / 12.0);
  let materialFootprint = max(length(dpdx(materialPoint)), length(dpdy(materialPoint)));
  let uvFw = fwidth(in.uv);
  let paintedWood = vesselPainted(in.material);
  let isProceduralFleet=hull.rig.w<.5 && abs(hull.size.y-20.0)>.2;
  let isVictory = abs(hull.rig.w - 1.0) < 0.5;
  let isRowingShip = hull.rig.w > 3.5 && hull.rig.w < 6.5;
  let isDugoutCanoe = abs(hull.rig.w - 6.0) < 0.5;
  let isFlyingCloud = abs(hull.rig.w - 7.0) < 0.5;
  let isGipsyMoth = abs(hull.rig.w - 8.0) < 0.5;
  let isCopper=in.material==22u || (in.material==20u && (isProceduralFleet || isFlyingCloud) && p.y < -0.05);
  let isGilt=in.material==25u || (in.material==20u && (isProceduralFleet || isFlyingCloud) && abs(p.y - 0.53) < 0.018 && abs(in.normalLocal.x) > 0.35);
  let isMastSpar=vesselMastSpar(in.material,hull.rig.w,p);
  let hoopFootprint=max(fwidth(p.y*1.35),0.0005);
  let course=select(p.y*hull.right.w/(.16*20.0/12.0),in.uv.x*18.0,in.material==15u);
  let board=floor(course);
  let deckCourse=select(
    (p.x+1.8)/.145,
    select(
      select((p.x+1.8)/0.054, (p.x+1.8)/(3.6/44.0), laterSailModel(hull.rig.w)),
      materialPoint.x / 0.17,
      isRowingShip && !isDugoutCanoe
    ),
    isVictory || laterSailModel(hull.rig.w) || (isRowingShip && !isDugoutCanoe)
  );
  let deckPlankId=floor(deckCourse);
  let isWood=vesselWoodMaterial(in.material,paintedWood) && !isCopper && !isGilt;
  let isIron=in.material==3u || in.material==8u;
  let isAdditionalIberian=hull.rig.w>1.5 && hull.rig.w<3.5;
  let dx = dpdx(in.world); let dy = dpdy(in.world);
  let triangleNormal=cross(dx,dy);
  let shadowNormal=triangleNormal/max(length(triangleNormal),.000000000001);
  let courseFw = max(fwidth(course), .001);
  let deckCourseFw = max(fwidth(deckCourse), .002);
  let along=select(p.z,p.x,abs(in.normalLocal.z)>.75 && in.material!=15u);
  let buttCoord=(along+fract(sin(board*73.17)*4321.1)*2.6)/2.6;
  let buttFw = max(fwidth(buttCoord), .0003);
  let deckButtSpan=select(2.3, 3.6, isVictory || laterSailModel(hull.rig.w));
  let deckAlongZ=select(p.z, materialPoint.z, isVictory || laterSailModel(hull.rig.w) || isRowingShip);
  let deckButtCoord=(deckAlongZ+fract(deckPlankId*0.413)*2.0)/deckButtSpan;
  let deckButtFw = max(fwidth(deckButtCoord), .001);
  var oakUV = grainUV;
  if (isVictory && isWood) {
    if (isMastSpar) {
      let upSpar = abs(in.normalLocal.y) < 0.55;
      oakUV = select(
        vec2f(materialPoint.y * 0.96, (materialPoint.x + materialPoint.z) * 0.42),
        vec2f(atan2(in.normalLocal.x, in.normalLocal.z) * 0.35, materialPoint.y * 0.45),
        upSpar
      );
    } else if (abs(in.normalLocal.y) > 0.65) {
      oakUV = vec2f(materialPoint.x * 0.96, materialPoint.z * 0.33);
    } else if (abs(in.normalLocal.z) > 0.72) {
      oakUV = vec2f(materialPoint.y * 0.96, materialPoint.x * 0.33);
    } else {
      oakUV = vec2f(materialPoint.y * 0.96, materialPoint.z * 0.33);
    }
  } else if (in.material == 15u && hull.rig.w > 1.5) {
    oakUV = select(
      vec2f(course * 0.24 + board * 0.37, materialPoint.z * 0.36 + fract(sin(board * 17.1) * 437.5)),
      vec2f((materialPoint.y + abs(materialPoint.x) * 0.6) * 0.96, materialPoint.z * 0.36),
      isDugoutCanoe
    );
  } else if (isRowingShip && in.material == 1u && abs(in.normalLocal.y) > 0.65) {
    oakUV = vec2f(materialPoint.z * 0.96, materialPoint.x * 0.36);
  } else if (laterSailModel(hull.rig.w) && (in.material == 20u || in.material == 23u)) {
    oakUV = vec2f(materialPoint.y * 0.96, select(materialPoint.z, materialPoint.x, abs(in.normalLocal.z) > 0.72) * 0.36);
  }
  let oakDx = dpdx(oakUV); let oakDy = dpdy(oakUV);
  var timber = vec3f(0.18, 0.13, 0.08);
  var relief = 0.2;
  var grain = 0.5;
  var surfRelief = 0.0;
  var join = 0.0;
  var deckCaulk = 0.0;
  var castleMoulding = 0.0;
  var castleFuttock = 0.0;
  let isGunwaleRail = isRowingShip && in.material == 15u && abs(in.normalLocal.y) > 0.58;
  let plankedWall = !isDugoutCanoe && !isGunwaleRail && (in.material==15u || (paintedWood && !isCopper && !isGilt && abs(in.normalLocal.y)<.5) || (in.material==1u && !isMastSpar && abs(in.normalLocal.y)<.35));
  let hasGaplessDeck=((isProceduralFleet || isAdditionalIberian) && in.material==0u) || ((isVictory || (isRowingShip && !isDugoutCanoe) || laterSailModel(hull.rig.w)) && in.material==0u);
  if (isWood || in.material == 15u || in.material == 16u || in.material == 17u || paintedWood) {
    timber = pow(textureSampleGrad(oakAlbedo, oakSampler, oakUV, oakDx, oakDy).rgb, vec3f(2.2));
    relief = dot(timber, vec3f(0.2126,0.7152,0.0722));
    if (!vesselWaterCapture) {
      let footprint = max(length(oakDx), length(oakDy));
      let grainFade=1.0-smoothstep(.0004,.0018,footprint);
      if (grainFade > 0.01) {
        let broad = gnoise(vec2f(oakUV.x * 18.0, oakUV.y * 0.7));
        grain = mix(0.5, gnoise(vec2f(oakUV.x * 180.0 + broad*3.0, oakUV.y * 5.0)), grainFade);
      }
      if (plankedWall) {
        let edge=min(fract(course),1.0-fract(course));
        let seam=1.0-smoothstep(.008,.035+courseFw,edge);
        let butt=min(fract(buttCoord),1.0-fract(buttCoord));
        let buttSeam=1.0-smoothstep(.0008,.003+buttFw,butt);
        join=max(seam,buttSeam*.8);
      } else if (hasGaplessDeck) {
        let deckEdge=min(fract(deckCourse),1.0-fract(deckCourse));
        let deckSeam=1.0-smoothstep(.014,.038+deckCourseFw,deckEdge);
        let deckButtEdge=min(fract(deckButtCoord),1.0-fract(deckButtCoord));
        let deckButtSeam=1.0-smoothstep(.001,.004+deckButtFw,deckButtEdge);
        deckCaulk=max(deckSeam,deckButtSeam*.85);
        join=deckCaulk*.85;
      }
      var castleRelief = 0.0;
      if (isAdditionalIberian && in.material == 15u && p.y > .60) {
        let castleFore=select(${ADDITIONAL_DESIGNS['santa-maria'].deckZones.find(zone=>zone.id==='forecastle').bounds[1]},${ADDITIONAL_DESIGNS.pinta.deckZones.find(zone=>zone.id==='forecastle').bounds[1]},hull.rig.w<2.5);
        let castleAft=select(${ADDITIONAL_DESIGNS['santa-maria'].deckZones.find(zone=>zone.id==='quarter').bounds[0]},${ADDITIONAL_DESIGNS.pinta.deckZones.find(zone=>zone.id==='quarter').bounds[0]},hull.rig.w<2.5);
        if (p.z > castleAft || p.z < castleFore) {
          castleMoulding=1.0-smoothstep(.14,.22,abs(fract(course*.3333)-.5)*3.0);
          castleFuttock=select(0.0,1.0-smoothstep(.038,.062,abs(fract(p.z/.62)-.5)),hull.rig.w>2.5 && castleMoulding<.5);
          castleRelief=(castleMoulding*.0024 + castleFuttock*.0018);
        }
      }
      surfRelief=relief*.00045*(1.0-smoothstep(.0015,.006,footprint)) - join*.0014 + castleRelief;
      ${damaged?'if(in.damage>0.05){surfRelief+=smoothstep(0.05,0.45,clamp(in.damage,0.0,1.5))*gnoise(vec2f(p.z*28.0,p.y*165.0))*.016*(1.0-smoothstep(.002,.015,footprint));}':''}
    }
  }
  ${damaged?`// Timber stands raw and splintered around a hole, and whatever is seen through it lies in the dark of the hold.
  let holedTimber=u32(hullDamage.scale.w)>0u && vesselWoodMaterial(in.material,paintedWood);
  var holeRim=0.0;
  if(holedTimber){holeRim=max(hullHoleRim(p),0.0);}
`:''}  var iron:VesselIronSurface;
  if(isIron){
    iron=vesselIronSurface(materialPoint,materialFootprint,vesselAirFilm(wet.y));
    surfRelief=iron.relief;
  }
  // Unified single-derivative relief gradient for both timber and cast iron (uniform control flow, half live registers).
  let reliefDx = dpdx(surfRelief);
  let reliefDy = dpdy(surfRelief);
  if (isWood || isIron) {
    let sx = cross(dy,n); let sy = cross(n,dx);
    let det = dot(dx,sx);
    let triArea=length(triangleNormal);
    let bumpConf=smoothstep(0.08,0.25,abs(det)/max(triArea,1e-12));
    let safeInvDet=sign(det)/max(abs(det),max(triArea*0.08,0.000001));
    let gradient = (reliefDx*sx + reliefDy*sy) * safeInvDet;
    let lim = select(0.14, 0.16, isIron);
    n = normalize(n - clamp(gradient,vec3f(-lim),vec3f(lim))*bumpConf);
  }
  var albedo = timber * vec3f(1.02,.98,.88);
  var rough = clamp(.64 + (.2-relief)*.14 + (grain-.5)*.06,.54,.78); var metal = 0.0;
  var canvasDepth = 1.0;
  let plank=select(deckPlankId,board,plankedWall);
  albedo *= .88 + .16 * select(fract(sin(plank*74.17)*4321.1), 0.5, isDugoutCanoe);
  albedo *= 1.0-join*.58;
  // Fine end-grain joints, splits, and oxidised grain.
  let joint = abs(fract(deckButtCoord)-0.5);
  let jointAA = deckButtFw;
  if(in.material==0u) {
    if (!isDugoutCanoe) {
      albedo *= mix(0.3,1.0,smoothstep(0.001,0.004+jointAA,joint));
    }
    if(isProceduralFleet || isAdditionalIberian || hasGaplessDeck) {
      albedo = mix(albedo, vec3f(0.015,0.011,0.008), deckCaulk * 0.86);
      rough = mix(rough, 0.94, deckCaulk);
    }
  }
  if(in.material == 1u || in.material == 5u || in.material == 6u || in.material == 10u) {
    if(in.material != 10u) { albedo *= .87; }
    if(isMastSpar) {
      // Turned cylindrical spar: longitudinal pine/spruce grain, radial weather-checking, and iron mast hoops (wooldings)
      let sparAngle = atan2(in.normalLocal.x, in.normalLocal.z);
      let sparGrain = 0.92 + 0.08 * sin(sparAngle * 24.0 + gnoise(vec2f(p.y * 6.0, p.z * 6.0)) * 4.0);
      let checkCrack = smoothstep(0.86, 0.95, sin(sparAngle * 11.0 + p.y * 2.5));
      albedo = timber * vec3f(1.08, 0.92, 0.68) * sparGrain * (1.0 - checkCrack * 0.28);
      rough = clamp(0.56 + (1.0 - sparGrain) * 0.10 + checkCrack * 0.10, 0.48, 0.74);
      let mastHoop = select(0.0, mastHoopBand(in.material, hull.rig.w, p.y, hoopFootprint), abs(p.z) < 4.6);
      albedo = mix(albedo, vec3f(0.032, 0.031, 0.029), mastHoop);
      rough = mix(rough, 0.58, mastHoop);
      metal = mix(metal, 0.45, mastHoop);
    } else if(((isProceduralFleet || isAdditionalIberian) && in.material == 1u) || (((isRowingShip && !isDugoutCanoe) || laterSailModel(hull.rig.w)) && in.material == 1u)) {
      let isKeelOrPost = (abs(p.x) < 0.068 && p.y < -0.46) || (abs(p.x) < 0.055 && p.z > 5.25 && p.y < 1.05);
      let isCapRail = p.y > 0.58 && in.normalLocal.y > 0.52 && abs(p.x) > 0.32;
      if(isKeelOrPost) {
        albedo = timber * vec3f(.20,.18,.15);
        rough = .76;
        if(abs(p.x) < 0.055 && p.z > 5.25 && abs(fract((p.y + 0.85) / 0.42) - 0.5) < 0.085) {
          albedo = vec3f(0.045, 0.042, 0.040);
          rough = 0.56;
          metal = 0.62;
        }
      } else if(isCapRail) {
        albedo = timber * vec3f(1.10,1.0,.80);
        rough = clamp(rough - 0.06, 0.48, 0.72);
      }
    }
  }
  if(in.material==20u){
    // Satin-pitched & painted black maritime oak (Flying Cloud clipper hull, Victory black wales & bulwarks):
    // catches cold storm sky & raking sun across every horizontal plank strake with subtle sea-salt weathering.
    let plankTone20=0.86+0.24*fract(sin(board*74.17)*4321.1);
    let saltSpray20=smoothstep(-0.15,0.22,p.y)*(1.0-smoothstep(0.45,1.15,p.y))*clamp(0.45+0.55*gnoise(vec2f(materialPoint.z*2.4,materialPoint.y*6.5)),0.0,1.0)*step(0.35,abs(in.normalLocal.x));
    albedo=mix(vec3f(0.017,0.016,0.015)*plankTone20,vec3f(0.055,0.058,0.062),saltSpray20*0.24);
    rough=clamp(0.48+(0.22-relief)*0.18+(grain-0.5)*0.08+join*0.32+saltSpray20*0.18,0.36,0.88);
    if(isGilt) {
      albedo = vec3f(.48,.28,.055);
      rough = .42; metal = .68;
    }
  }
  if(in.material==21u){albedo=vec3f(.46,.255,.072);rough=clamp(.54+(0.2-relief)*.14+join*.28,.44,.84);}
  if(isCopper){
    // Staggered 18th/19th-century Muntz-metal / copper hull sheathing plates with overlapped seams,
    // embossed tack rows, rolled-metal tone variation, and sea-salt verdigris patina near the waterline.
    let cuRow=floor(materialPoint.y*3.2);
    let cuCol=floor(materialPoint.z*0.95+fract(cuRow*0.5)*0.5);
    let cuUV=vec2f(fract(materialPoint.z*0.95+fract(cuRow*0.5)*0.5),fract(materialPoint.y*3.2));
    let cuHash=fract(sin(cuRow*127.1+cuCol*311.7)*43758.5453);
    let cuEdge=min(min(cuUV.x,1.0-cuUV.x),min(cuUV.y,1.0-cuUV.y));
    let cuSeam=1.0-smoothstep(0.015,0.055,cuEdge);
    let cuNailCoord=vec2f(fract(cuUV.x*8.0)-0.5,fract(cuUV.y*4.0)-0.5);
    let cuNailRing=cuEdge<0.14 && cuEdge>0.025;
    let cuNail=select(0.0,1.0-smoothstep(0.12,0.28,length(cuNailCoord)),cuNailRing)*(1.0-smoothstep(0.01,0.05,materialFootprint));
    let plateTone = 0.90 + 0.18 * cuHash;
    let rolledStreak = 0.96 + 0.04 * sin(materialPoint.z * 48.0 + cuRow * 5.1);
    let cuBase = vec3f(0.33, 0.135, 0.065) * plateTone * rolledStreak * (1.0 - cuSeam * 0.28 + cuNail * 0.14);
    let waterlineBand = smoothstep(-0.75, -0.02, p.y) * (1.0 - smoothstep(-0.02, 0.12, p.y));
    let verdigrisNoise = clamp(gnoise(vec2f(materialPoint.z * 3.5 + cuRow * 1.7, materialPoint.y * 8.0)) * 0.85 + cuSeam * 0.45, 0.0, 1.0);
    let verdigrisMask = clamp(waterlineBand * verdigrisNoise * 0.52 + cuSeam * 0.16, 0.0, 0.65);
    let verdigrisColor = vec3f(0.11, 0.29, 0.22);
    albedo = mix(cuBase, verdigrisColor, verdigrisMask);
    rough = mix(0.46 + (1.0 - plateTone) * 0.12, 0.82, verdigrisMask);
    metal = mix(0.72, 0.08, verdigrisMask);
    let cuFade = 1.0 - smoothstep(0.02, 0.09, materialFootprint);
    let cuTilt = rotateHull(vec3f(0.0, (0.04 - cuSeam * 0.14) * cuFade, (cuUV.x - 0.5) * cuSeam * 0.10 * cuFade));
    n = normalize(n + cuTilt);
  }
  if(in.material==23u){
    albedo=vec3f(.68,.65,.55);rough=.86;
    if(((isProceduralFleet && hull.size.y < 20.0) || isGipsyMoth) && abs(in.normalLocal.x) > 0.25) {
      if(p.y < -0.03) {
        albedo = vec3f(.26,.028,.018); rough = .82;
      } else if(abs(p.y - 0.34) < 0.018) {
        albedo = vec3f(.015,.035,.09); rough = .84;
      }
    }
  }
  if(in.material==24u){albedo=vec3f(.25,.028,.018);rough=clamp(.58+(0.2-relief)*.14+join*.25,.48,.86);}
  if(in.material==25u){albedo=vec3f(.48,.28,.055);rough=.42;metal=.68;}
  if(in.material==26u){albedo=vec3f(.016,.038,.095);rough=clamp(.56+(0.2-relief)*.14+join*.26,.46,.86);}
  if(paintedWood && metal < 0.1){
    albedo*=mix(.86,1.06,relief)*(1.0-join*.54);
    if(plankedWall){
      let strakeSlope=(fract(course)-0.5)*2.0*(1.0-smoothstep(0.004,0.025,materialFootprint));
      n=normalize(n+rotateHull(vec3f(0.0,strakeSlope*0.048,0.0)));
    }
  }
  let ropeAA = max(materialFootprint, uvFw.y * (hull.size.y * 0.12));
  if(in.material == 2u || in.material == 12u || in.material==19u) {
    // MaterialCraft 3D Helical 3-Strand Laid Hemp Hawser (Z-twist lay + S-twist spun-yarn plies):
    // True cylindrical strand cross-section with recessed V-grooves, yarn-to-yarn bast fibre variation,
    // Stockholm pine-tar resin optics on standing rigging (2u), golden hackled hemp on running rigging (12u),
    // and marline-hitched sail bolt-ropes (19u), with exact Nyquist derivative band-limiting.
    let rLocal = normalize(in.normalLocal);
    let isDynLine = in.uv.x >= 99.5;
    let isBoltRope = in.material == 19u;
    let ropeMeters = select(
      select(in.uv.y * (hull.size.y / 9.0), in.uv.y * (hull.size.y * 0.65), isDynLine),
      (in.uv.x + in.uv.y) * (hull.size.y * 0.48),
      isBoltRope
    );
    let azFromNormal = select(atan2(rLocal.x, rLocal.z), atan2(rLocal.y, rLocal.x + rLocal.z * 0.7), abs(rLocal.y) > 0.76 && abs(rLocal.x) < 0.45);
    let ropeAz = select(in.uv.x * (6.2831853 / 0.7), azFromNormal, isDynLine || isBoltRope || in.uv.y == 0.0);
    let layPhase = ropeMeters * 52.0 + ropeAz * 3.0;
    let layFootprint = ropeAA * 52.0;
    let ropeLayFade = 1.0 - smoothstep(0.55, 2.6, layFootprint);
    let ropeYarnFade = 1.0 - smoothstep(0.18, 0.95, layFootprint);

    // Cylindrical 3-strand profile: u in [-0.5, 0.5] across each strand lobe
    let strandU = fract(layPhase * 0.15915494) - 0.5;
    let strandId = floor(layPhase * 0.15915494);
    let strandCrown = sqrt(max(0.06, 1.0 - 3.55 * strandU * strandU));
    let strandValleyAO = (1.0 - smoothstep(0.18, 0.48, abs(strandU)));

    // Counter-twisted (S-twist) spun-yarn plies & individual hemp bast fibre hash
    let yarnCoord = ropeMeters * 240.0 - ropeAz * 9.0 + strandId * 2.1;
    let yarnId = floor(yarnCoord * 0.15915494);
    let yarnHash = fract(sin(yarnId * 127.1 + strandId * 311.7) * 43758.5453);
    let yarnTwist = sin(yarnCoord) * ropeYarnFade;
    let microFibre = sin(ropeMeters * 680.0 - ropeAz * 21.0 + yarnHash * 6.28) * (1.0 - smoothstep(0.06, 0.32, layFootprint));

    // Marline serving hitches on bolt-ropes (19u) every ~4.5 cm
    let hitchPhase = fract(ropeMeters * 22.0);
    let marlineHitch = select(0.0, 1.0 - smoothstep(0.06, 0.15, abs(hitchPhase - 0.5)), isBoltRope);
    let marlineShadow = select(0.0, (1.0 - smoothstep(0.12, 0.26, abs(hitchPhase - 0.5))) * (1.0 - marlineHitch), isBoltRope);

    let crownHemp = select(
      select(vec3f(0.43, 0.315, 0.175), vec3f(0.088, 0.058, 0.035), in.material == 2u),
      vec3f(0.31, 0.22, 0.118),
      isBoltRope
    );
    let valleyHemp = select(
      select(vec3f(0.145, 0.095, 0.048), vec3f(0.024, 0.016, 0.010), in.material == 2u),
      vec3f(0.11, 0.072, 0.036),
      isBoltRope
    );
    let yarnTone = 0.92 + 0.16 * (yarnHash - 0.5) * ropeYarnFade + 0.08 * yarnTwist + 0.04 * microFibre;
    let laidColor = mix(valleyHemp, crownHemp * yarnTone, (0.22 + 0.78 * strandCrown * strandValleyAO));
    let avgRopeColor = mix(valleyHemp, crownHemp, 0.68);
    var ropeAlbedo = mix(avgRopeColor, laidColor, ropeLayFade) * (1.0 - 0.24 * marlineShadow * ropeLayFade);
    albedo = mix(ropeAlbedo, vec3f(0.058, 0.038, 0.022) * (0.85 + 0.15 * strandCrown), marlineHitch * 0.86 * ropeLayFade);

    // Tarred standing rigging (2u) has a resinous pine-tar sheen on the strand crowns; running hemp (12u) is fibrous matte
    let baseRough = select(0.86, 0.64, in.material == 2u);
    rough = clamp(baseRough - 0.08 * strandCrown * ropeLayFade + 0.06 * (1.0 - strandValleyAO) * ropeLayFade - 0.04 * yarnTwist, 0.48, 0.95);

    // True cylindrical tangent & bitangent normal perturbation from the circular strand slope (-d/du of strandCrown) + yarn twist
    let ropeTang = normalize(cross(n, vec3f(0.35, 0.86, 0.35)) + vec3f(0.001, 0.0, 0.0));
    let ropeBitang = cross(n, ropeTang);
    let dStrand = clamp(-2.85 * strandU, -1.0, 1.0) * ropeLayFade + 0.24 * cos(yarnCoord) * ropeYarnFade;
    let dHitch = select(0.0, clamp((0.5 - hitchPhase) * 14.0, -1.0, 1.0) * marlineHitch * ropeLayFade, isBoltRope);
    n = normalize(n + ropeTang * (dStrand * 0.34 + dHitch * 0.28) + ropeBitang * (dStrand * 0.24));
    ${damaged?`if(in.damage>0.25){
      albedo*=mix(1.0,0.45+0.35*ropeFray(p),clamp(in.damage,0.0,1.0));
      rough=0.96;
    }`:''}
  }
  if(in.material == 4u) { albedo=vec3f(0.012,0.009,0.006); rough=0.92; }
  if(isIron){albedo=iron.albedo;rough=iron.rough;metal=iron.bare;}
  ${isSolidOnly ? '' : `if(in.material == 9u || in.material == 13u) {
    let clothSeam = sailClothSeam(in.uv.x);
    let clothAA = max(uvFw.x * 10.0, 0.001);
    let weaveAA = max(uvFw.x + uvFw.y, 0.001);
    let clothEdge = vesselClothEdge(in.uv, in.material);
    let edgeAA = max(max(uvFw.x, uvFw.y), 0.0005);
    let reefDist = min(abs(in.uv.y - 0.26), abs(in.uv.y - 0.52));
    let reefBand = select(0.0, 1.0 - smoothstep(0.007, 0.014 + max(uvFw.y, 0.0005), reefDist), in.material == 9u);
    let reefGrommet = select(0.0, 1.0 - smoothstep(0.003, 0.007, length(vec2f((fract(in.uv.x * 20.0) - 0.5) * 0.05, reefDist))), in.material == 9u && reefDist < 0.012);
    let cornerDist = min(min(length(in.uv), length(in.uv - vec2f(1.0, 0.0))), min(length(in.uv - vec2f(0.0, 1.0)), length(in.uv - vec2f(1.0, 1.0))));
    let cornerPatch = 1.0 - smoothstep(0.055, 0.085, cornerDist);
    let weave=sin(in.uv.x*1400.0)*sin(in.uv.y*1800.0)*(1.0-smoothstep(0.0004,0.003,weaveAA));
    let aged=0.94+0.045*gnoise(in.uv*vec2f(21.0,16.0));
    let panelTone=0.985+0.03*fract(sin(floor(in.uv.x*10.0)*91.7)*43758.5);
    let seam=1.0-smoothstep(0.004,0.013+clothAA,clothSeam);
    let hem=1.0-smoothstep(0.006,0.014+edgeAA,clothEdge);
    // Optical depth: overlapped stitching, reef bands, corner tabling patches and doubled edge cloth
    // block more light, while analytic cloth-panel slope gives each cloth panel 3D pillowing.
    let stitchShade=1.0 - 0.17*seam - 0.12*hem - 0.10*reefBand - 0.08*cornerPatch - 0.24*reefGrommet;
    if (!vesselWaterCapture) {
      let fold=pow(0.5+0.5*cos(in.uv.x*62.83185+sin(in.uv.y*9.0)*0.35),8.0);
      canvasDepth=(1.0+0.95*seam+0.85*hem+0.65*reefBand+0.55*cornerPatch+0.20*fold+0.035*weave)*canvasWetDepth(wet.x);
    } else {
      canvasDepth=canvasWetDepth(wet.x);
    }
    let footSprayDamp=smoothstep(0.76,0.99,in.uv.y)*clamp((F.windP[0].z-6.0)*0.06,0.0,0.42);
    albedo=vec3f(0.56,0.525,0.45)*aged*panelTone*stitchShade*(1.0+0.028*weave)*(1.0-footSprayDamp*0.24);
    // East Asian Ming junk (modelCode 11): sun-tanned russet-ochre bamboo-matting & battened lugsail cloth
    let isJunkCanvas = abs(hull.rig.w - 11.0) < 0.5 && in.material == 9u;
    if (isJunkCanvas) {
      let battenShadow = 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.08, abs(fract(in.uv.y * 6.0) - 0.5)));
      let matWeave = 0.96 + 0.04 * sin(in.uv.y * 260.0) * (1.0 - smoothstep(0.002, 0.015, weaveAA));
      albedo = vec3f(0.54, 0.39, 0.22) * aged * panelTone * stitchShade * battenShadow * matWeave;
    }
    let baseClothN=normalize(in.normal)*select(-1.0,1.0,front);
    let pillowSlope = cos(fract(in.uv.x * 10.0 + 0.5) * 3.14159265) * (1.0 - smoothstep(0.004, 0.025, weaveAA));
    let clothTang = normalize(cross(vec3f(0.0, 1.0, 0.0), baseClothN) + vec3f(0.001, 0.0, 0.0));
    n=normalize(baseClothN + clothTang * (pillowSlope * 0.11));
    rough=0.93;
    ${damaged?`if(in.damage>0.04){
      let tear=canvasTear(in.uv,p,in.material,in.damage);
      let rimBand=smoothstep(tear.threshold-0.16,tear.threshold,tear.value);
      if(rimBand>0.01){
        let frayWave=sin(in.uv.x*520.0+tear.fray*12.0)*0.5+0.5;
        let scorchMix=clamp(in.damage*0.55,0.15,0.72);
        let frayedColor=mix(vec3f(0.66,0.62,0.53),vec3f(0.14,0.11,0.08),scorchMix*(1.0-frayWave*0.45));
        albedo=mix(albedo,frayedColor,rimBand*0.88);
        let ripTang=normalize(cross(n,vec3f(0.0,1.0,0.0))+vec3f(0.001,0.0,0.0));
        n=normalize(n+ripTang*(tear.fray-0.5)*rimBand*0.65);
        rough=0.99;
      }
    }`:''}
  }
  // A ship's colours: her ensign's and pennant's bunting, woven in the pattern of the colours she wears (the hull
  // program's material is her colours' material plus their 6-bit code, plus VESSEL_COLOURS_PENNANT on the pennant; js/vessel-continuum.js).
  if(in.material >= ${VESSEL_COLOURS_MATERIAL}u) {
    let flagWeave=1.0-smoothstep(0.35,1.2,max(uvFw.x*140.0,uvFw.y*95.0));
    let colours = in.material - ${VESSEL_COLOURS_MATERIAL}u;
    albedo = vesselColoursPattern(clamp(in.uv.x,0.0,1.0), clamp(in.uv.y,0.0,1.0), i32(colours % ${VESSEL_COLOURS_PENNANT}u), colours >= ${VESSEL_COLOURS_PENNANT}u, flagWeave, uvFw);
    n = normalize(in.normal)*select(-1.0,1.0,front);
    rough = 0.86; metal = 0.0;
  }`}
  var windowPaneMask = 1.0;
  var windowHoleMask = 0.0;
  var windowShardRim = 0.0;
  if(in.material == 11u) {
    // Georgian stern/quarter-gallery sash muntin grid (individual crown-glass panes)
    let isTransomWin = abs(in.normalLocal.z) > 0.45;
    let sashU = select(p.z * 34.0, p.x * 36.0, isTransomWin);
    let sashV = p.y * 28.0;
    let paneCoord = vec2f(sashU, sashV);
    let paneId = floor(paneCoord);
    let paneUV = fract(paneCoord) - vec2f(0.5);
    let paneEdge = min(0.5 - abs(paneUV.x), 0.5 - abs(paneUV.y));
    let muntinAA = clamp(ropeAA * 12.0, 0.015, 0.14);
    // Fine painted wood glazing bars (muntins) between crown-glass panes; fade muntin contrast gently
    // at range so distant stern galleries stay gleaming dark glass rather than collapsing to opaque paint.
    let muntinDistFade = 1.0 - smoothstep(0.06, 0.24, ropeAA * 12.0);
    windowPaneMask = mix(0.82, smoothstep(0.036, 0.064 + muntinAA, paneEdge), muntinDistFade);
    let paneHash = fract(sin(dot(paneId, vec2f(127.1, 311.7))) * 43758.5453);
    let paneHash2 = fract(sin(dot(paneId, vec2f(269.5, 183.3))) * 43758.5453);
    // Hand-blown 18th-century crown glass has a slight bullseye meniscus curvature per pane
    // aligned to the window's horizontal tangent (X on stern transom, Z on quarter galleries).
    let rippleH = (paneUV.x * 0.11 + (paneHash - 0.5) * 0.06) * windowPaneMask;
    let rippleV = (paneUV.y * 0.11 + (paneHash2 - 0.5) * 0.06) * windowPaneMask;
    let crownRipple = select(vec3f(0.0, rippleV, rippleH), vec3f(rippleH, rippleV, 0.0), isTransomWin);
    n = normalize(n + rotateHull(crownRipple));
    let muntinColor = vec3f(0.42, 0.24, 0.055);
    let glassBase = vec3f(0.014, 0.028, 0.032);
    albedo = mix(muntinColor, glassBase, windowPaneMask);
    rough = mix(0.52, 0.065, windowPaneMask);
    metal = mix(0.35, 0.18, windowPaneMask);
  }
  if(in.material == 14u) { albedo*=0.6; }
  if(in.material == 15u) {
    if (isDugoutCanoe) {
      albedo = timber * vec3f(1.06, 0.82, 0.62);
      rough = clamp(rough - 0.03, 0.72, 0.90);
    } else {
      albedo*=.93;
      let tar=select((1.0-smoothstep(-0.75,-0.2,p.y)), 0.0, isGunwaleRail);
      albedo=mix(albedo,vec3f(0.025,0.022,0.018),tar*0.9);
      if(isAdditionalIberian) {
        let frameWeight = clamp(castleMoulding + castleFuttock * 0.88, 0.0, 1.0);
        if(frameWeight > 0.01) {
          albedo = mix(albedo, timber * vec3f(0.20, 0.18, 0.15), frameWeight);
          rough = mix(rough, 0.90, frameWeight);
        }
      }
    }
  }
  if(in.material == 16u) { albedo=timber*vec3f(.20,.18,.15); }
  if(in.material == 17u) { albedo=timber*vec3f(1.10,1.0,.80); }
  // Dynamic waterline wave-lap capillary meniscus on exterior hull planking and sheathing
  // The sea surface under this fragment: three cascade samples, taken once and shared by the
  // waterline, the caustics and every water reflection below. The underwater capture uses none.
  var oceanY = 0.0;
  if((!vesselWaterCapture && in.world.y < 2.5) || F.screen.x < 0.0) { oceanY = oceanHeight(in.world.xz); }
  let waterSurfY = select(0.0, oceanY, !vesselWaterCapture && in.world.y < 2.2);
  let hullExterior = hullExteriorFace(p, in.normalLocal);
  let waveMeniscus = select(0.0, (1.0 - smoothstep(0.0, 0.28, abs(in.world.y - waterSurfY))) * step(waterSurfY - 0.06, in.world.y), !vesselWaterCapture && in.world.y < 2.2 && hullExterior);
  wet = max(wet, vec2f(waveMeniscus * 0.65, waveMeniscus * 0.82));
  if(in.material==2u || in.material==12u || in.material==19u){
    albedo*=mix(1.0,.58,wet.x);rough=mix(rough,.65,wet.x);
  }else if(in.material==9u || in.material==13u){
    albedo*=mix(1.0,.72,wet.x);rough=mix(.93,.82,wet.x);
  }else if(in.material>=${VESSEL_COLOURS_MATERIAL}u){
    albedo*=mix(1.0,.72,wet.x);rough=mix(.86,.82,wet.x);
  }else if(in.material!=3u && in.material!=4u && in.material!=8u && in.material!=11u && !isCopper && !isGilt){
    // Absorbed moisture darkens coarse timber without varnishing it. Only the
    // transient surface film glints; grain valleys retain more water than ridges.
    let timberMoisture=vesselWoodOptics(rough,wet.x,wet.y,relief,grain);
    albedo*=timberMoisture.x;rough=timberMoisture.y;
  }
  var craterLightMul = 1.0;
  ${damaged?`
  var maxRim = 0.0;
  if (u32(hullDamage.level.w) > 0u || in.damage > 0.01) {
    let craterHit = vesselApplyCraterDamage(p, in.normalLocal, in.material, isWood, paintedWood, in.damage, timber, albedo, rough, metal, n);
    albedo = craterHit.albedo;
    rough = craterHit.rough;
    metal = craterHit.metal;
    n = craterHit.normal;
    craterLightMul = craterHit.lightMul;
    maxRim = craterHit.maxRim;
  }
  // Unified stern & quarter-gallery window glass shattering (driven by both vertex damage and hull craters)
  if (in.material == 11u) {
    let winDmg = max(clamp(in.damage, 0.0, 1.5), maxRim * 1.35);
    if (winDmg > 0.04) {
      let ws = vesselApplyWindowShatter(p, in.normalLocal, winDmg, windowPaneMask, albedo, rough, metal, n, craterLightMul);
      albedo = ws.albedo;
      rough = ws.rough;
      metal = ws.metal;
      n = ws.normal;
      craterLightMul = ws.lightMul;
      windowHoleMask = ws.holeMask;
      windowShardRim = ws.shardRim;
    }
  }
  `:''}
  let v=normalize(F.camPos.xyz-in.world); let l=F.sunDir.xyz;
  let nl=clamp(dot(n,l),0.0,1.0);
  ${damaged?`if(holeRim>0.0){
    albedo=mix(albedo,vec3f(.46,.33,.2)*(.55+.9*gnoise(vec2f(p.z*90.0,p.y*140.0))),holeRim);
    rough=max(rough,.92);
  }`:''}
  var f0=mix(vec3f(0.04),albedo,metal);
  if(isWood && metal<0.1){f0=vec3f(vesselWoodDielectricF0());}
  if(in.material==11u){f0=max(f0,vec3f(0.045));}
  if(isIron){
    f0=iron.f0;
    // The oxide's dielectric boundary changes medium too. Bare-metal F0 stays
    // the bounded authored conductor approximation; complex-IOR recalibration
    // and underwater multiple scattering are not provided by this material.
    if(vesselWaterCapture){f0=mix(vec3f(vesselWoodDielectricF0()),vec3f(0.55,0.57,0.57),iron.bare);}
  }
  ${isSolidOnly ? `let isRopeMatShadow = in.material == 2u || in.material == 12u || in.material == 19u;
  var shadowSample = vec3f(1.0);
  let needSunShadow = (sunVis[0] > 0.001 && l.y > 0.0) && (nl > 0.0001 || isRopeMatShadow);
  if (needSunShadow || sunVis[1] > 0.001) {
    shadowSample=vesselShadow(in.world,shadowNormal);
  }` : `let isBuntingMat = in.material >= ${VESSEL_COLOURS_MATERIAL}u;
  let isCanvasMat = in.material == 9u || in.material == 13u;
  let isRopeMatShadow = in.material == 2u || in.material == 12u || in.material == 19u;
  var shadowSample = vec3f(1.0);
  let needSunShadow = (sunVis[0] > 0.001 && l.y > 0.0) && (nl > 0.0001 || isCanvasMat || isBuntingMat || isRopeMatShadow);
  if (needSunShadow || sunVis[1] > 0.001) {
    if(isCanvasMat || isBuntingMat){
      shadowSample=vesselClothShadow(in.world,shadowNormal,select(0.45,0.65,isBuntingMat));
    }else{
      shadowSample=vesselShadow(in.world,shadowNormal);
    }
  }`}
  let direct=sunIlluminance()*sunVis[0]*step(0.0,l.y)*solarShadowVisibility(shadowSample);
  // The last cube mip is a face average, not diffuse irradiance. Sampling it
  // along a vertical timber normal mixes in the sea, then counts that green
  // light again below. Use separate sky/sea hemispheres and their projected
  // visibility instead; keep directional ocean reflections in the specular term.
  var sky:vec3f;var reflected:vec3f;var bounce:vec3f;
  if(vesselWaterCapture&&F.screen.x>=0.0){
    // Low-frequency transmitted-ambient proxy, subsequently attenuated on the
    // light/view water legs by the common optics passes. It intentionally has
    // no directionally reflected image of the AIR sky or ocean. Snell-window
    // IBL and offscreen underwater transport require a separate renderer.
    sky=skyAtmo(vec3f(0,1,0));bounce=sky*0.08;
    reflected=vesselAmbient(n,sky,bounce);
  }else{
    // The invalid-dimensions fallback keeps the original resources reachable
    // to automatic layout reflection, matching the capture fog bypass pattern.
    sky=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),${ENV_MIPS - 1}.0).rgb;
    let reflDir=reflect(-v,n);
    if(rough>=0.85&&F.screen.x>=0.0){
      reflected=textureSampleLevel(envCube,sampC,reflDir,rough*8.0).rgb;
    }else{
      reflected=waterLight(in.world,reflDir,rough,oceanY);
    }
    bounce=textureSampleLevel(envCube,sampC,normalize(vec3f(n.x,-0.65,n.z)),7.2).rgb;
  }
  let skyVisibility=0.5+0.5*n.y;
  let ambient=vesselAmbient(n,sky,bounce);
  let ao=mix(0.65,1.0,smoothstep(0.72,1.5,p.y));
  let spec=vesselSpecular(n,v,l,rough,f0);
  var diffuse=albedo*(1.0-metal);
  var diffuseAmbient=diffuse;
  var directTransmission=craterLightMul;var environmentTransmission=craterLightMul;
  if(isIron){
    let halfVector=(v+l)/max(length(v+l),0.00001);
    let oxideF0=vesselWoodDielectricF0();
    diffuse*=vec3f(1)-vesselFresnel(vec3f(oxideF0),max(dot(v,halfVector),0.0));
    diffuseAmbient*=1.0-oxideF0;
    directTransmission=vesselIronTransmission(iron.film,max(dot(n,v),0.0),nl);
    // The host's environment mip chain is not GGX-convolved. This remains a
    // bounded two-pass attenuation approximation, not a split-sum IBL integral.
    environmentTransmission=vesselIronTransmission(iron.film,max(dot(n,v),0.0),max(dot(n,v),0.0));
  }
  // Below the deck and facing inboard is the hold, and it is dark.
  ${damaged?'if(holedTimber && p.y<deckFloor(p.z)+.06 && (!front || in.normalLocal.x*sign(p.x)< -.2)){directTransmission*=.04;environmentTransmission*=.1;}':''}
  var col=(diffuse/PI+spec)*direct*nl*directTransmission;
  col+=(diffuseAmbient*ambient*ao + reflected*F.windP[1].w*vesselEnvironment(n,v,rough,f0))*environmentTransmission;
  // Grazing-angle flax & hemp micro-fibre fuzz rim sheen on sails and ropes
  if(!vesselWaterCapture && (in.material==2u || in.material==12u || in.material==19u || in.material==9u || in.material==13u || in.material>=${VESSEL_COLOURS_MATERIAL}u)){
    let grazing=1.0-clamp(dot(n,v),0.0,1.0);
    let g2=grazing*grazing;
    let isRopeMat = in.material==2u || in.material==12u || in.material==19u;
    let rimBacklight = select(nl, max(nl, 0.28 + 0.72 * clamp(dot(-v, l), 0.0, 1.0)), isRopeMat);
    let sheenTint = select(albedo, mix(albedo, vec3f(0.62, 0.48, 0.28), select(0.35, 0.14, in.material==2u)), isRopeMat);
    let fiberSheen=g2*g2*(1.0-wet.x*0.65)*select(0.038, 0.115, isRopeMat);
    col+=(direct*rimBacklight + ambient*0.42)*sheenTint*fiberSheen*directTransmission;
    if(in.material>=${VESSEL_COLOURS_MATERIAL}u){
      // Physical thin-linen backlit subsurface transmittance so sunlit ship flags & pennants glow like woven cloth.
      let backSun=max(-dot(n,l),0.0);
      let fwdScatter=pow(clamp(dot(-v,l),0.0,1.0),2.4);
      col+=direct*albedo*(0.24*backSun+0.30*fwdScatter)*(1.0-wet.x*0.45)*directTransmission;
    }
  }
  // Upward-reflected solar water-caustic shimmer on lower hull planks & overhanging stern counters
  if(!vesselWaterCapture && l.y>0.02 && in.world.y>waterSurfY-0.05 && in.world.y<waterSurfY+3.2 && n.y<0.35 && hullExterior){
    let hAbove=max(0.0,in.world.y-waterSurfY);
    let cFade=(1.0-smoothstep(0.0,3.2,hAbove))*clamp(0.42-n.y,0.0,1.0)*step(0.0,dot(vec3f(l.x,0.0,l.z),vec3f(n.x,0.0,n.z))+0.35);
    if(cFade>0.005){
      let ct=hull.origin.w*1.65;
      let cw1=sin(in.world.x*3.4+in.world.z*2.7+ct)+cos(in.world.z*4.1-in.world.x*2.3-ct*1.2);
      let cw2=sin(in.world.x*6.2-in.world.z*5.1+ct*1.7)*cos(in.world.z*5.8+in.world.x*4.9-ct*1.4);
      let causticNet=smoothstep(0.45,1.65,cw1*0.6+cw2*0.85);
      col+=sunIlluminance()*sunVis[0]*l.y*diffuse*(causticNet*cFade*0.095*directTransmission);
    }
  }
  if(!vesselWaterCapture&&isIron&&iron.film>0.0001){
    let filmF0=vec3f(vesselIronWaterF0);
    col+=iron.film*vesselSpecular(n,v,l,iron.filmRough,filmF0)*direct*nl;
    let filmReflection=waterLight(in.world,reflect(-v,n),iron.filmRough,oceanY);
    col+=iron.film*filmReflection*F.windP[1].w*vesselEnvironment(n,v,iron.filmRough,filmF0);
  }
  ${isSolidOnly ? `if (sunVis[1] > 0.001) {
    let moonVisibility=sunVis[1]*lunarShadowVisibility(shadowSample);
    col+=lunarSurface(n,v,diffuse,rough,f0,moonVisibility);
  }
  col+=lightningSurface(n,v,albedo,rough)+gunFlashSurface(in.world,n,v,albedo,rough)+worldFireSurface(in.world,n,v,albedo,rough);` : `if(in.material == 9u || in.material == 13u) {
    let through=max(dot(-n,l),0.0);
    // Thin canvas transmits light without revealing the background. Beer
    // attenuation makes grazing rays and doubled cloth denser; blue absorption
    // gives unbleached canvas a warm glow. These are authored, not measured,
    // fabric coefficients. The view-facing normal makes both sides equivalent.
    let opticalDepth=vec3f(0.90,1.15,1.60)*canvasDepth;
    let transmitted=canvasTransmission(canvasDepth,through);
    let alignment=max(dot(-v,l),0.0);
    // A diffuse lobe plus a broad, normalized forward lobe around the sun.
    let scatter=0.70/PI+0.30*(34.0/(2.0*PI))*pow(alignment,32.0);
    col+=direct*transmitted*through*scatter;
    let behind=sky*(1.0-skyVisibility)+bounce*0.22*skyVisibility;
    col+=behind*exp(-opticalDepth)*0.7;
  }
  if(isBuntingMat) {
    // Wool bunting transmits warm coloured light when backlit by sun, matching trade vessels.
    let backSun=max(dot(-n,l),0.0);
    let buntAlignment=max(dot(-v,l),0.0);
    let buntScatter=0.72/PI+0.28*(24.0/(2.0*PI))*pow(buntAlignment,22.0);
    let buntTrans=exp(-vec3f(0.42,0.48,0.56)*(0.95/max(backSun,0.22)));
    col+=albedo*direct*buntTrans*backSun*buntScatter*0.95;
    let behind=sky*(1.0-skyVisibility)+bounce*0.22*skyVisibility;
    col+=albedo*behind*0.18;
  }
  if (sunVis[1] > 0.001) {
    let moonVisibility=sunVis[1]*lunarShadowVisibility(shadowSample);
    col+=lunarSurface(n,v,diffuse,rough,f0,moonVisibility);
    if(in.material==9u||in.material==13u){
      let ml=lunarDirection();let throughMoon=max(dot(-n,ml),0.0);
      let moonScatter=.70/PI+.30*(34.0/(2.0*PI))*pow(max(dot(-v,ml),0.0),32.0);
      col+=lunarIlluminance()*moonVisibility*canvasTransmission(canvasDepth,throughMoon)*throughMoon*moonScatter;
    } else if(isBuntingMat) {
      let ml=lunarDirection();
      col+=albedo*lunarIlluminance()*moonVisibility*max(dot(-n,ml),0.0)*0.28;
    }
  }
  col+=lightningSurface(n,v,albedo,rough)+gunFlashSurface(in.world,n,v,albedo,rough)+worldFireSurface(in.world,n,v,albedo,rough);
  if(in.material==9u || in.material==13u || isBuntingMat){col+=lightningLight()*albedo*max(dot(-n,lightningDirection()),0.0)*.12;}`}
  // Captain's & Admiral's cabin candle lanterns glowing through stern and quarter-gallery windows,
  // plus physical 3D brass & crown-glass poop stern lanterns perched on the taffrail.
  // Synchronized with localLightsDuskFactor(sunElev) and exposure-compensated to avoid bloom glare.
  if(!vesselWaterCapture){
    let darkEnv=1.0-smoothstep(-0.02,0.16,F.sunDir.y);
    let deepNight=smoothstep(-0.12,-0.45,F.sunDir.y)*(1.0-smoothstep(-0.05,0.20,F.sunDir.x)*0.55);
    let candleSchedule=darkEnv*mix(1.0,0.52,deepNight);
    if(candleSchedule>0.001){
      let candleExposure=1.0/pow(max(F.post.x,1.0),0.78);
      if(in.material==11u){
        let t=hull.origin.w;
        // Physical 3D hexagonal stern poop lanterns on Victory (triple taffrail lanterns, p.y > 2.18)
        // and Pinta / Santa Maria (stern.lantern on iron crane, p.z > 6.04, p.y > 1.85).
        let isPoopLantern=(p.z>6.04 && p.y>1.85) || (hull.rig.w>0.5 && hull.rig.w<1.5 && p.z>5.90 && p.y>2.18);
        if(isPoopLantern){
          let lSeed=fract(sin(floor((p.x+2.0)*3.0)*41.3+17.9)*43758.5453);
          let lFlicker=0.88+0.07*sin(t*7.1+lSeed*19.3)+0.05*cos(t*16.3-lSeed*27.1);
          let viewGlow=0.68+0.32*abs(dot(n,v));
          let lanternEmit=vec3f(2.45,1.22,0.30)*(candleSchedule*lFlicker*viewGlow*candleExposure);
          col+=lanternEmit;
        }else{
          let bayX=select(floor(p.z*5.2),floor((p.x+1.0)*4.5),abs(in.normalLocal.z)>0.45);
          let bayY=floor((p.y-0.65)/0.50);
          let baySeed=fract(sin(bayX*37.1+bayY*91.7)*43758.5453);
          // Individual cabin bays have hanging gimbaled beeswax candle lanterns with gentle flicker
          let flicker=0.84+0.10*sin(t*6.2+baySeed*19.3)+0.06*sin(t*14.7-baySeed*31.1)+0.04*cos(t*22.9+baySeed*7.3);
          let localU=select(fract(p.z*5.2),fract((p.x+1.0)*4.5),abs(in.normalLocal.z)>0.45)-0.5;
          let tierCenter=0.89+clamp(bayY,0.0,2.0)*0.51;
          let localV=(p.y-tierCenter)/0.24;
          // View-dependent interior parallax shifts the hanging candle flame inside the cabin
          let viewLocal=vec3f(dot(v,hull.right.xyz),dot(v,hull.up.xyz),dot(v,-hull.forward.xyz));
          let parallax=clamp(viewLocal.xy/max(abs(dot(n,v)),0.28),vec2f(-0.45),vec2f(0.45))*0.14;
          let flamePos=vec2f((baySeed-0.5)*0.22-parallax.x,-0.08-parallax.y*0.6);
          let dFlame=length((vec2f(localU,localV)-flamePos)*vec2f(1.15,1.35));
          let flameCore=exp(-dFlame*dFlame*18.0);
          let lanternHalo=exp(-dFlame*dFlame*3.4);
          let ceilingWarmth=smoothstep(-0.45,0.45,localV)*0.38+0.42;
          let candleColor=vec3f(0.55,0.25,0.06)*flameCore+vec3f(0.24,0.105,0.024)*lanternHalo+vec3f(0.085,0.034,0.008)*ceilingWarmth;
          // Intact crown-glass panes attenuate and softly diffuse the candle; shattered holes expose the raw flame
          let transmission=mix(windowPaneMask*0.78,1.15,windowHoleMask)+windowShardRim*0.65;
          col+=candleColor*(candleSchedule*flicker*transmission*candleExposure);
        }
      }else if(hull.rig.w>.5 && p.z>5.15 && p.y>0.72 && (in.material==25u || in.material==21u || in.material==20u)){
        // Warm candlelight spill onto the gilded stern mullions, balusters, and window frames
        let spillFlicker=0.88+0.08*sin(hull.origin.w*6.8+p.x*5.0+p.y*7.0);
        let mullionWeight=select(0.028,0.062,in.material==25u);
        let facingUpOrIn=clamp(0.55-0.35*in.normalLocal.y,0.15,0.85);
        col+=vec3f(0.45,0.19,0.04)*(candleSchedule*spillFlicker*mullionWeight*facingUpOrIn*candleExposure);
      }
    }
  }
  col=vesselAir(col,in.world);
  return vec4f(col,1.0);
}
`; }
// Specialized low-register shading pass for pure intact sail-canvas clusters (mat 9u/13u):
// preserves exact sail weave, panel seams/hems/reefs/grommets, linen Neural PBR, cloth shadows,
// wetness, Beer-Lambert backlit transmission, grazing flax fuzz, and shared group-0 layout while
// stripping all wood, metal, rope, window, candle, waterLight, and solid-shadow register pressure.
function vesselCanvasShadeWGSL() { return /* wgsl */ `
fn vesselClothEdge(uv:vec2f,material:u32)->f32 {
  let squareEdge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let triangleEdge=min(min(uv.x,uv.y),(1.0-uv.x-uv.y)*0.70710678);
  return select(squareEdge,triangleEdge,material==13u);
}
fn vesselShade(in: BoatVertex, front: bool) -> vec4f {
  let p = in.local;
  let wet = clamp(in.wet, vec2f(0.0), vec2f(1.0));
  let dx = dpdx(in.world); let dy = dpdy(in.world);
  let triangleNormal = cross(dx, dy);
  let shadowNormal = triangleNormal / max(length(triangleNormal), 1e-12);
  let uvFw = fwidth(in.uv);
  let clothSeam = sailClothSeam(in.uv.x);
  let clothAA = max(uvFw.x * 10.0, 0.001);
  let weaveAA = max(uvFw.x + uvFw.y, 0.001);
  let clothEdge = vesselClothEdge(in.uv, in.material);
  let edgeAA = max(max(uvFw.x, uvFw.y), 0.0005);
  let reefDist = min(abs(in.uv.y - 0.26), abs(in.uv.y - 0.52));
  let reefBand = select(0.0, 1.0 - smoothstep(0.007, 0.014 + max(uvFw.y, 0.0005), reefDist), in.material == 9u);
  let reefGrommet = select(0.0, 1.0 - smoothstep(0.003, 0.007, length(vec2f((fract(in.uv.x * 20.0) - 0.5) * 0.05, reefDist))), in.material == 9u && reefDist < 0.012);
  let cornerDist = min(min(length(in.uv), length(in.uv - vec2f(1.0, 0.0))), min(length(in.uv - vec2f(0.0, 1.0)), length(in.uv - vec2f(1.0, 1.0))));
  let cornerPatch = 1.0 - smoothstep(0.055, 0.085, cornerDist);
  let weave = sin(in.uv.x * 1400.0) * sin(in.uv.y * 1800.0) * (1.0 - smoothstep(0.0004, 0.003, weaveAA));
  let aged = 0.94 + 0.045 * gnoise(in.uv * vec2f(21.0, 16.0));
  let panelTone = 0.985 + 0.03 * fract(sin(floor(in.uv.x * 10.0) * 91.7) * 43758.5);
  let seam = 1.0 - smoothstep(0.004, 0.013 + clothAA, clothSeam);
  let hem = 1.0 - smoothstep(0.006, 0.014 + edgeAA, clothEdge);
  let stitchShade = 1.0 - 0.13 * seam - 0.09 * hem - 0.08 * reefBand - 0.06 * cornerPatch - 0.22 * reefGrommet;
  let fold = pow(0.5 + 0.5 * cos(in.uv.x * 62.83185 + sin(in.uv.y * 9.0) * 0.35), 8.0);
  let canvasDepth = (1.0 + 0.95 * seam + 0.85 * hem + 0.65 * reefBand + 0.55 * cornerPatch + 0.18 * fold + 0.035 * weave) * canvasWetDepth(wet.x);
  var albedo = vec3f(0.58, 0.55, 0.48) * aged * panelTone * stitchShade * (1.0 + 0.025 * weave);
  // East Asian Ming junk (modelCode 11): sun-tanned russet-ochre bamboo-matting & battened lugsail cloth
  if (abs(hull.rig.w - 11.0) < 0.5 && in.material == 9u) {
    let battenShadow = 1.0 - 0.16 * (1.0 - smoothstep(0.0, 0.08, abs(fract(in.uv.y * 6.0) - 0.5)));
    let matWeave = 0.96 + 0.04 * sin(in.uv.y * 260.0) * (1.0 - smoothstep(0.002, 0.015, weaveAA));
    albedo = vec3f(0.54, 0.38, 0.21) * aged * panelTone * stitchShade * battenShadow * matWeave;
  }
  let baseClothN = normalize(in.normal) * select(-1.0, 1.0, front);
  let pillowSlope = cos(fract(in.uv.x * 10.0 + 0.5) * 3.14159265) * (1.0 - smoothstep(0.004, 0.025, weaveAA));
  let clothTang = normalize(cross(vec3f(0.0, 1.0, 0.0), baseClothN) + vec3f(0.001, 0.0, 0.0));
  var n = normalize(baseClothN + clothTang * (pillowSlope * 0.075));
  albedo *= mix(1.0, 0.72, wet.x);
  var rough = mix(0.93, 0.82, wet.x);
  let v=normalize(F.camPos.xyz-in.world); let l=F.sunDir.xyz;
  let nl = clamp(dot(n, l), 0.0, 1.0);
  let f0 = vec3f(0.04);
  var shadowSample = vec3f(1.0);
  if ((sunVis[0] > 0.001 && l.y > 0.0) || sunVis[1] > 0.001) {
    shadowSample = vesselClothShadow(in.world, shadowNormal, 0.45);
  }
  let direct = sunIlluminance() * sunVis[0] * step(0.0, l.y) * solarShadowVisibility(shadowSample);
  let sky = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), ${ENV_MIPS - 1}.0).rgb;
  let reflected = textureSampleLevel(envCube, sampC, reflect(-v, n), rough * 8.0).rgb;
  let bounce = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x, -0.65, n.z)), 7.2).rgb;
  let skyVisibility = 0.5 + 0.5 * n.y;
  let ambient = vesselAmbient(n, sky, bounce);
  let ao=mix(0.65,1.0,smoothstep(0.72,1.5,p.y));
  let spec=vesselSpecular(n,v,l,rough,f0);
  var col = (albedo / PI + spec) * direct * nl + albedo * ambient * ao + reflected * F.windP[1].w * vesselEnvironment(n, v, rough, f0);
  let grazing = 1.0 - clamp(dot(n, v), 0.0, 1.0);
  let g2 = grazing * grazing;
  col += (direct * nl + ambient * 0.42) * albedo * (g2 * g2 * (1.0 - wet.x * 0.65) * 0.038);
  let through = max(dot(-n, l), 0.0);
  let opticalDepth = vec3f(0.90, 1.15, 1.60) * canvasDepth;
  let transmitted = canvasTransmission(canvasDepth, through);
  let alignment = max(dot(-v, l), 0.0);
  let scatter = 0.70 / PI + 0.30 * (34.0 / (2.0 * PI)) * pow(alignment, 32.0);
  col += direct * transmitted * through * scatter;
  let behind = sky * (1.0 - skyVisibility) + bounce * 0.22 * skyVisibility;
  col += behind * exp(-opticalDepth) * 0.7;
  if (sunVis[1] > 0.001) {
    let moonVisibility = sunVis[1] * lunarShadowVisibility(shadowSample);
    col += lunarSurface(n, v, albedo, rough, f0, moonVisibility);
    let ml = lunarDirection(); let throughMoon = max(dot(-n, ml), 0.0);
    let moonScatter = 0.70 / PI + 0.30 * (34.0 / (2.0 * PI)) * pow(max(dot(-v, ml), 0.0), 32.0);
    col += lunarIlluminance() * moonVisibility * canvasTransmission(canvasDepth, throughMoon) * throughMoon * moonScatter;
  }
  col += lightningSurface(n, v, albedo, rough) + gunFlashSurface(in.world, n, v, albedo, rough) + worldFireSurface(in.world, n, v, albedo, rough);
  col += lightningLight() * albedo * max(dot(-n, lightningDirection()), 0.0) * 0.12;
  if (F.screen.x < -1.0) {
    col += textureSampleLevel(waterScene, sampC, vec2f(0.0), 0.0).rgb
      + textureSampleLevel(dispTex, repeatSamp, vec2f(0.0), 0, 0.0).rgb
      + textureSampleLevel(oakAlbedo, oakSampler, vec2f(0.0), 0.0).rgb
      + textureLoad(deckWater, vec2i(0), 0).rgb
      + hullDamage.scale.xyz;
  }
  col = vesselAir(col, in.world);
  return vec4f(col, 1.0);
}
`; }
// The vessel shading the continuum's vessel material wears (js/vessel-continuum.js): supports `'full'` (all materials),
// `'solid'` (intact hull/deck/spars/ropes/metal without canvas/cloth-shadow weight), and `'canvas'` (ultra-lean pure
// sail clusters with exact weave, linen Neural PBR, cloth shadows, and backlit transmission).
export const vesselShadingWGSL=(capture=false,damaged=true,variant='full')=>variant==='canvas'&&!capture&&!damaged
  ? vesselPrelude(true,false)+vesselCanvasShadeWGSL()
  : vesselPrelude(true,capture)+vesselShadeWGSL(damaged,variant);
// Lean 5-binding prelude for far-body and splat ship draws (no hull textures, no Neural PBR, no rigging).
export const vesselFarPreludeWGSL=()=>FRAME_WGSL+ATMO_CORE_WGSL+VESSEL_LIGHTING+SHADOW_SAMPLE+/* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(5) var<storage, read> sunVis: array<f32, 4>;
`+SKY_RENDER_FUNCS;
// A whole vessel's shading as one program over her assembly as a vertex buffer: no ship is drawn so, but the tests put
// her finish rules and her medium's capture marker to it (tests/vessel-finish-gpu.test.mjs and others).
export const CARAVEL = vesselPrelude(false)+vesselVertexWGSL()+vesselShadeWGSL(false)+/* wgsl */ `
fn vesselAir(colour:vec3f,world:vec3f)->vec3f { return surfaceAir(colour,world); }
@fragment fn fs(in: BoatVertex, @builtin(front_facing) front: bool) -> @location(0) vec4f { return vesselShade(in,front); }
`;

// HDR mip chain suppresses raw single-pixel sun glints in rough timber reflections.
export const WATER_FILTER = SANE_HDR + /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size=textureDimensions(dst); if(any(id.xy>=size)){return;}
  let extent=vec2i(textureDimensions(src))-1;
  let base=vec2i(id.xy)*2;
  let a=min(saneHDR(textureLoad(src,min(base,extent),0).rgb),vec3f(6.0e4));
  let b=min(saneHDR(textureLoad(src,min(base+vec2i(1,0),extent),0).rgb),vec3f(6.0e4));
  let c=min(saneHDR(textureLoad(src,min(base+vec2i(0,1),extent),0).rgb),vec3f(6.0e4));
  let d=min(saneHDR(textureLoad(src,min(base+vec2i(1,1),extent),0).rgb),vec3f(6.0e4));
  let weights=1.0/(vec4f(dot(a,vec3f(0.2126,0.7152,0.0722)),dot(b,vec3f(0.2126,0.7152,0.0722)),dot(c,vec3f(0.2126,0.7152,0.0722)),dot(d,vec3f(0.2126,0.7152,0.0722)))*0.03+1.0);
  // Infinity weighs nothing here, and nothing times infinity is NaN: one bad pixel must not reach a hull.
  let color=saneHDR((a*weights.x+b*weights.y+c*weights.z+d*weights.w)/dot(weights,vec4f(1.0)));
  textureStore(dst,vec2i(id.xy),vec4f(color,1.0));
}
`;
