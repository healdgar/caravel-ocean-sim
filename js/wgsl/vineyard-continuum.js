// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Cultivated botanicals (vineyards, apple orchards, olive groves, courtyard figs) in the One Continuum WIND pipeline
// (AGENTS.md rules 1-3; js/wgsl/continuum-wind.js, js/wgsl/continuum-cut.js):
//   wind      damped-spring GPU skeleton solver (vineyardWindHead, vineyardWindLanes) stepping 8 wind bearings x 2
//             phases per prototype, plus 1-thread-per-instance vineyardPoseSync mapping live wind direction to each
//             instance's local frame (supporting pitched hillside vine bays) and writing seasonal leaf clocks.
//   material  distinct botanical PBR materials for gnarled vine/apple/olive/fig bark, split chestnut trellis stakes,
//             lignified canes, palmate/serrate/lanceolate leaves with true species undersides (silvery olive abaxial
//             shimmer, pubescent grape/fig undersides) and per-leaf continuumLeafSeason phenology, plus seasonal 3D
//             fruits (wine-grape clusters, blushed pomes, olive drupes, courtyard figs) hidden cleanly in the vertex
//             stage out of season — zero discard, TBDR compliant.
//   cards     relightable depth-aware octahedral G-buffer card bake with bare winter tiles (CONTINUUM_CARD_BARE) for
//             deciduous vines/apples/figs while evergreen olives stay in silvery leaf year-round.
import { FRAME_WGSL, ATMO_CORE_WGSL } from './common.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { cloudShadowBindingsAt } from './clouds.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_WIND_FORM, CONTINUUM_WIND_BONES, CONTINUUM_WIND_SKELETON, CONTINUUM_CROWN_BARE } from './continuum-wind.js';
import { CONTINUUM_CARD_BARE } from './continuum-cards.js';
import {
  FOREST_FALL_HEIGHT_STEPS,
  FOREST_FALL_BEARINGS,
  FOREST_FALL_REST_MIN_DEG,
  FOREST_WOUND_BEARINGS,
  FOREST_FALL_SECONDS,
} from '../forest-trunks.js';
import {
  VINEYARD_MAT,
  VINEYARD_SPECIES,
  VINEYARD_CONTINUUM_MATERIAL,
  VINEYARD_WIND_BEARINGS,
  VINEYARD_WIND_LANES,
  VINEYARD_WIND_MAX_TYPES,
  VINEYARD_WIND_SEASON_ROWS,
} from '../vineyard-continuum.js';

const VINEYARD_SEASON_STRUCT_WGSL = /* wgsl */`
// Per-species seasonal state: x=fruitSize [0..1] (0 hidden out of season), y=ripeness [0..1], z=leafiness [0..1], w=autumnTurn [0..1].
struct VineyardSeason { grape:vec4f, apple:vec4f, olive:vec4f, fig:vec4f };
`;

const vineyardSurfaceBindingsWGSL = (group, base) => /* wgsl */`
@group(${group}) @binding(${base}) var vineBarkAlbedo:texture_2d_array<f32>;
@group(${group}) @binding(${base + 1}) var vineBarkDetail:texture_2d_array<f32>;
@group(${group}) @binding(${base + 2}) var vineLeafAlbedo:texture_2d_array<f32>;
@group(${group}) @binding(${base + 3}) var vineLeafDetail:texture_2d_array<f32>;
@group(${group}) @binding(${base + 4}) var vineRepeatSampler:sampler;
@group(${group}) @binding(${base + 5}) var vineClampSampler:sampler;
`;

const vineyardContinuumPreludeWGSL = () => FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + RAIN_SURFACE_WGSL + VINEYARD_SEASON_STRUCT_WGSL + /* wgsl */`
struct VineyardLand { domain:vec4f };
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
@group(0) @binding(4) var envCube:texture_cube<f32>;
@group(0) @binding(5) var landLight:texture_2d<f32>;
@group(0) @binding(6) var<uniform> LAND:VineyardLand;
@group(0) @binding(7) var landAlbedo:texture_2d<f32>;
@group(0) @binding(8) var landSampler:sampler;
@group(0) @binding(19) var<uniform> landSH:ShadowFrame;
@group(0) @binding(20) var landSolidShadow:texture_depth_2d;
@group(0) @binding(21) var landShadowCompare:sampler_comparison;
@group(1) @binding(0) var<uniform> vineSeason:VineyardSeason;
` + vineyardSurfaceBindingsWGSL(1, 1) + cloudShadowBindingsAt(1, 7, 8, 9) + LAND_CLOTH_SHADOW + SKY_RENDER_FUNCS;

// Shared MaterialCraft PBR botanical texture sampling + normal mapping used by both live 3D clusters and octahedral
// G-buffer card baking so near 3D canopies and distant 1-triangle cards match seamlessly across all 4 cultivated species.
function vineyardBotanyWGSL() {
  const M = VINEYARD_MAT;
  const S = VINEYARD_SPECIES;
  return /* wgsl */`
const VINE_THINNEST_COV:f32=1.0/32.0;
fn vineIsLeafMat(matId:u32)->bool {
  return matId==${M.LEAF_VINE}u||matId==${M.LEAF_APPLE}u||matId==${M.LEAF_OLIVE}u||matId==${M.LEAF_FIG}u;
}
fn vineIsFruitMat(matId:u32)->bool {
  return matId==${M.GRAPE}u||matId==${M.APPLE}u||matId==${M.OLIVE}u||matId==${M.FIG}u;
}
fn vineBarkLayer(matId:u32)->i32 {
  if(matId<=${M.BARK_FIG}u){return i32(matId);}
  if(matId>=${M.GRAPE}u&&matId<=${M.FIG}u){return i32(matId-${M.GRAPE}u+6u);}
  return 0;
}
fn vineLeafLayer(matId:u32)->i32 {
  if(matId>=${M.LEAF_VINE}u&&matId<=${M.LEAF_FIG}u){return i32(matId-${M.LEAF_VINE}u);}
  return 0;
}
fn vineFruitState(matId:u32,season:VineyardSeason)->vec2f {
  if(matId==${M.APPLE}u){return season.apple.xy;}
  if(matId==${M.OLIVE}u){return season.olive.xy;}
  if(matId==${M.FIG}u){return season.fig.xy;}
  if(matId==${M.GRAPE}u){return season.grape.xy;}
  return vec2f(1.0,0.0);
}
fn vineTwigAlbedo(species:u32)->vec3f {
  if(species==${S.APPLE}u){return vec3f(0.068,0.056,0.044);}
  if(species==${S.OLIVE}u){return vec3f(0.092,0.086,0.076);}
  if(species==${S.FIG}u){return vec3f(0.110,0.105,0.096);}
  return vec3f(0.082,0.058,0.036);
}
fn vineOwnColour(pigment:vec4f)->vec3f {
  return min((pigment.rgb*pigment.rgb)/max(pigment.a,VINE_THINNEST_COV),vec3f(1.0));
}
fn vineDetailSigned(d:vec4f)->vec4f {
  return vec4f(d.xyz*(255.0/127.0)-vec3f(128.0/127.0),d.a);
}
fn vineMappedNormal(geometric:vec3f,detail:vec3f,dx:vec3f,dy:vec3f,ux:vec2f,uy:vec2f)->vec3f {
  let det=ux.x*uy.y-ux.y*uy.x;
  let dir=select(-1.0,1.0,det>=0.0);
  let tangent=dx*uy.y-dy*ux.y;
  let bitangent=dy*ux.x-dx*uy.x;
  var n=geometric;
  if(abs(det)>1e-12&&dot(tangent,tangent)>1e-16&&dot(bitangent,bitangent)>1e-16&&dot(detail,detail)>1e-16){
    let tRaw=tangent-geometric*dot(tangent,geometric);
    let bRaw=bitangent-geometric*dot(bitangent,geometric);
    if(dot(tRaw,tRaw)>1e-16&&dot(bRaw,bRaw)>1e-16){
      let t=normalize(tRaw)*dir;
      let b=normalize(bRaw)*dir;
      let s=normalize(vec3f(detail.xy,max(detail.z,0.28)));
      n=normalize(t*s.x-b*s.y+geometric*s.z);
    }
  }
  return n;
}
fn vineLeafSharpenAlpha(viewDist:f32,rawAlpha:f32,ux:vec2f,uy:vec2f)->f32 {
  let texels=max(length(ux),length(uy))*256.0;
  let near=1.0-smoothstep(5.5,18.0,viewDist);
  let mag=1.0-smoothstep(0.45,1.25,texels);
  let w=near*mag;
  let halfBand=mix(0.42,0.09,w);
  return mix(rawAlpha,smoothstep(0.5-halfBand,0.5+halfBand,rawAlpha),w);
}
struct VineyardBotany { albedo:vec3f, normal:vec3f, roughness:f32, alpha:f32, translucency:f32, matFlag:f32 };
fn vineSampleBotany(
  matId:u32,ao:f32,tone:f32,exposure:f32,uv:vec2f,ux:vec2f,uy:vec2f,dx:vec3f,dy:vec3f,
  geomN:vec3f,season:VineyardSeason,front:bool,hasCached:bool,cachedPigment:vec4f,farMean:bool
)->VineyardBotany {
  var out:VineyardBotany;
  out.normal=geomN*select(-1.0,1.0,front);
  out.roughness=0.84;out.alpha=1.0;out.translucency=0.0;out.matFlag=0.0;
  let leaf=vineIsLeafMat(matId);
  let fruit=vineIsFruitMat(matId);

  if(leaf){
    let layer=vineLeafLayer(matId);
    var pigment:vec4f;
    var detail:vec4f;
    if(farMean){
      let maxMip=f32(textureNumLevels(vineLeafAlbedo)-1u);
      pigment=textureSampleLevel(vineLeafAlbedo,vineClampSampler,vec2f(0.5),layer,maxMip);
      detail=vec4f(0.0,0.0,1.0,0.55*pigment.a);
    }else{
      if(hasCached){
        pigment=cachedPigment;
      }else{
        pigment=textureSampleGrad(vineLeafAlbedo,vineClampSampler,uv,layer,ux,uy);
      }
      detail=vineDetailSigned(textureSampleGrad(vineLeafDetail,vineClampSampler,uv,layer,ux,uy));
    }
    var own=vineOwnColour(pigment);
    let rawRough=detail.a/max(pigment.a,VINE_THINNEST_COV);
    if(!farMean){
      out.normal=vineMappedNormal(geomN,vec3f(detail.xy*0.95,max(detail.z,0.34)),dx,dy,ux,uy)*select(-1.0,1.0,front);
    }
    // Natural leaf-to-leaf tone variation while keeping MaterialCraft's photorealistic venation & chlorophyll hues.
    let toneMod=0.84+0.34*tone;
    if(matId==${M.LEAF_OLIVE}u){
      // Olea europaea: rich dusty olive-green adaxial face, iconic bright silvery-sage abaxial underside flashing in wind.
      if(front){
        own=own*vec3f(0.54,0.68,0.44)*toneMod;
      }else{
        own=own*vec3f(1.06,1.10,0.96)+vec3f(0.014,0.018,0.011);
      }
      out.roughness=clamp(select(rawRough+0.12,rawRough,front),0.34,0.88);
      out.translucency=0.18;
    }else{
      if(matId==${M.LEAF_VINE}u){
        // Deepen bright spring-cutout grape lamina slightly to match rich Mediterranean vineyard chlorophyll & cards.
        own=own*vec3f(0.74,0.80,0.68)*toneMod;
      }else{
        own=own*toneMod;
      }
      if(!front){
        own=mix(own,own*vec3f(1.12,1.15,1.02)+vec3f(0.008,0.012,0.006),0.36);
      }
      out.roughness=clamp(select(rawRough+0.12,rawRough,front),0.26,0.88);
      out.translucency=select(select(0.28,0.26,matId==${M.LEAF_FIG}u),0.30,matId==${M.LEAF_VINE}u);
    }
    out.albedo=own*(0.24+0.76*ao);
    out.alpha=pigment.a;
    out.matFlag=1.0;
    return out;
  }

  let layer=vineBarkLayer(matId);
  var pigment:vec4f;
  var detail:vec4f;
  if(farMean){
    let maxMip=f32(textureNumLevels(vineBarkAlbedo)-1u);
    pigment=textureSampleLevel(vineBarkAlbedo,vineRepeatSampler,vec2f(0.5),layer,maxMip);
    detail=vec4f(0.0,0.0,1.0,0.86);
  }else{
    pigment=textureSampleGrad(vineBarkAlbedo,vineRepeatSampler,uv,layer,ux,uy);
    detail=vineDetailSigned(textureSampleGrad(vineBarkDetail,vineRepeatSampler,uv,layer,ux,uy));
  }
  var own=vineOwnColour(pigment);
  let rawRough=detail.a/max(pigment.a,VINE_THINNEST_COV);
  if(!farMean){
    let nGain=select(0.95,0.80,fruit);
    out.normal=vineMappedNormal(geomN,vec3f(detail.xy*nGain,max(detail.z,0.34)),dx,dy,ux,uy)*select(-1.0,1.0,front);
  }

  if(fruit){
    let fState=vineFruitState(matId,season);
    let ripe=clamp(fState.y,0.0,1.0);
    let texLuma=dot(own,vec3f(0.2126,0.7152,0.0722));
    let texDetail=0.72+0.28*clamp(texLuma*3.5,0.0,1.3);
    if(matId==${M.GRAPE}u){
      // Wine-grape berry skin: unripe green -> deep violet-indigo with frosty bluish-lavender waxy bloom.
      let unripe=vec3f(0.068,0.118,0.022)*texDetail;
      let ripeCol=own*vec3f(0.58,0.50,0.72)*(0.72+0.42*exposure);
      out.albedo=mix(unripe,ripeCol,ripe)*(0.44+0.56*ao);
      out.roughness=clamp(mix(0.46,rawRough,ripe),0.26,0.72);
    }else if(matId==${M.APPLE}u){
      // Heirloom Reineta apple: crisp green -> golden-yellow & crimson-streaked skin with lenticel speckles.
      let unripe=vec3f(0.068,0.145,0.020)*texDetail;
      let sunWarm=mix(vec3f(0.86,0.98,0.78),vec3f(1.14,0.82,0.74),smoothstep(0.25,0.85,exposure*0.7+tone*0.3));
      out.albedo=mix(unripe,own*sunWarm,ripe)*(0.52+0.48*ao);
      out.roughness=clamp(mix(0.42,rawRough,ripe),0.20,0.68);
    }else if(matId==${M.OLIVE}u){
      // Mediterranean olive drupe: bright green -> ripening green/aubergine mottled lenticel skin -> dark violet-black.
      let unripe=vec3f(0.078,0.122,0.024)*texDetail;
      let ripeCol=select(mix(unripe,own,ripe*1.4),mix(own,own*vec3f(0.32,0.26,0.44),(ripe-0.7)/0.3),ripe>0.7);
      out.albedo=ripeCol*(0.46+0.54*ao);
      out.roughness=clamp(mix(0.40,rawRough,ripe),0.20,0.66);
    }else{
      // Courtyard bronze-plum fig: green -> ribbed bronze-violet & tawny-amber skin.
      let unripe=vec3f(0.068,0.132,0.022)*texDetail;
      out.albedo=mix(unripe,own*(0.88+0.26*exposure),ripe)*(0.52+0.48*ao);
      out.roughness=clamp(mix(0.52,rawRough,ripe),0.34,0.88);
    }
    return out;
  }

  // Bark, split chestnut trellis stakes, and lignified vine canes.
  if(matId==${M.CANE}u){
    // Young woody grapevine canes take a subtle living sage-green flush during active growing season.
    let summerShoot=own*vec3f(0.74,1.12,0.52);
    own=mix(own,summerShoot,clamp(season.grape.z,0.0,1.0)*0.40);
  }
  out.albedo=own*(0.84+0.32*tone)*(0.44+0.56*ao);
  out.roughness=clamp(rawRough,0.68,0.97);
  return out;
}
`;
}

function vineyardContinuumMaterialWGSL() {
  const M = VINEYARD_MAT;
  const MT = VINEYARD_CONTINUUM_MATERIAL;
  return vineyardBotanyWGSL() + /* wgsl */`
var<private> vineLastMask:u32=0xffffffffu;
var<private> vineLastHasPigment:bool=false;
var<private> vineLastPigment:vec4f=vec4f(1.0);

fn vineyardSampleMask(alpha:f32,seed:u32,pixel:vec2f,samples:u32)->u32 {
  let n=clamp(samples,1u,8u);let a=clamp(alpha,0.0,1.0);
  let ign=fract(52.9829189*fract(dot(floor(pixel),vec2f(0.06711056,0.00583715)))+f32(seed&1023u)*0.61803398875);
  if(n==1u){return select(0u,1u,a>ign);}
  let cov=a*f32(n);let whole=u32(floor(cov));
  let count=min(n,whole+select(0u,1u,fract(cov)>ign));
  let bits=(1u<<count)-1u;let rot=(seed>>10u)%n;
  return ((bits<<rot)|(bits>>(n-rot)))&((1u<<n)-1u);
}

fn vineyardContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let splatWord=continuumType(s.model,${MT.splat}u);
  let rawWord=select(s.word,splatWord,s.what==CONTINUUM_SPLAT_ENTRY);
  let packed=unpack4x8unorm(rawWord);
  let matId=u32(round(packed.x*255.0));
  let species=select(s.high&15u,(splatWord>>24u)&15u,s.what!=CONTINUUM_CLUSTER_ENTRY);
  let isLeaf=((s.high>>4u)&1u)!=0u||vineIsLeafMat(matId);
  let isFruit=((s.high>>5u)&1u)!=0u||vineIsFruitMat(matId);
  let exposure=select(f32((s.high>>6u)&255u)/255.0,clamp(s.optics.x,0.0,1.0),s.what!=CONTINUUM_CLUSTER_ENTRY);
  let ao=select(clamp(s.optics.x,0.2,1.0),packed.y,s.what==CONTINUUM_CLUSTER_ENTRY||s.what==CONTINUUM_FAR_ENTRY);
  let tone=packed.z;
  let rawTint=unpack4x8unorm(s.record.spare.x).rgb*2.0;
  let instTint=select(rawTint,vec3f(1.0),s.record.spare.x==0u);

  (*v).local=s.local;
  (*v).uv=vec2f(0.5);
  if(s.what==CONTINUUM_CLUSTER_ENTRY){
    let uvLow=vec2f(continuumTypeF(s.model,${MT.uvLow}u),continuumTypeF(s.model,${MT.uvLow + 1}u));
    let uvScale=vec2f(continuumTypeF(s.model,${MT.uvScale}u),continuumTypeF(s.model,${MT.uvScale + 1}u));
    (*v).uv=uvLow+continuumUV(s.vertex)*uvScale;
  }
  (*v).botany=vec4f(f32(matId),ao,tone,exposure);
  (*v).tint=instTint;
  (*v).seed=continuumHash(s.vertex^(s.record.tag.z*0x9e3779b9u));
  (*v).season=vec4f(0.0);

  // Hide out-of-season 3D fruits cleanly at the vertex stage (zero fragment cutouts, zero ghost silhouettes).
  if(s.what==CONTINUUM_CLUSTER_ENTRY&&isFruit){
    let fState=vineFruitState(matId,vineSeason);
    if(fState.x<=0.04){
      (*v).position=CONTINUUM_HIDDEN;
      return;
    }
  }

  // Per-leaf seasonal phenology (continuumLeafSeason: young spring green, autumn gold/russet, brown, or winter twig haze).
  if(s.what==CONTINUUM_CLUSTER_ENTRY&&isLeaf){
    if(s.thinned>0.0){
      (*v).season=vec4f(vineTwigAlbedo(species),-s.thinned);
    }else if(s.record.spare.y!=0u){
      (*v).season=continuumLeafSeasonColour(s.record,continuumLeafSeason(s.record,continuumLeafLotAt(s.record,s.vertex)));
    }
    return;
  }

  // Raw splintered heartwood gouge on struck stakes and orchard trunks (continuumWindWound).
  if(s.what==CONTINUUM_CLUSTER_ENTRY&&!isLeaf&&!isFruit&&(s.record.tag.x&CONTINUUM_STRUCK)!=0u){
    let localN=continuumQuat(vec4f(-s.record.turn.xyz,s.record.turn.w),s.normal);
    let wound=continuumWindWound(s.record.tag.y,s.local,localN);
    (*v).season=vec4f(0.0,0.0,0.0,wound);
    return;
  }

  // Far body & horizon splat: whole-crown seasonal turning and winter thinning (evergreen olives keep spare.y==0 -> crownOn==1).
  if(s.what!=CONTINUUM_CLUSTER_ENTRY&&(isLeaf||isFruit)){
    if(isFruit&&vineFruitState(matId,vineSeason).x<=0.04){
      (*v).botany.x=f32(splatWord&255u);
    }
    let on=continuumCrownOn(s.record);
    if(s.record.spare.y!=0u){
      if(on<=0.02){
        (*v).season=vec4f(vineTwigAlbedo(species),-CONTINUUM_CROWN_BARE);
      }else{
        let col=continuumLeafSeasonColour(s.record,continuumCrownSeason(s.record));
        (*v).season=vec4f(col.rgb,col.w);
      }
    }
  }
}

// Anatomical whole-leaf cutout MSAA sample-mask coverage (TBDR compliant; caches pigment for shade).
fn vineyardContinuumCoverage(v:ContinuumVarying,front:bool)->u32 {
  let ux=dpdx(v.uv);
  let uy=dpdy(v.uv);
  vineLastHasPigment=false;
  let matId=u32(round(v.botany.x));
  if(v.coverage.x!=CONTINUUM_CLUSTER_ENTRY){
    if(v.season.w<0.0){
      let m=vineyardSampleMask(-v.season.w,v.seed,v.position.xy,v.coverage.w);
      vineLastMask=m;
      return m;
    }
    vineLastMask=0xffffffffu;
    return 0xffffffffu;
  }
  if(!vineIsLeafMat(matId)){
    vineLastMask=0xffffffffu;
    return 0xffffffffu;
  }
  let viewDist=length(continuumEye()-v.world);
  let near=mix(0.85,1.0,smoothstep(10.0,32.0,viewDist));
  let layer=vineLeafLayer(matId);
  let pigment=textureSampleGrad(vineLeafAlbedo,vineClampSampler,v.uv,layer,ux*near,uy*near);
  vineLastPigment=pigment;
  vineLastHasPigment=true;
  var crisp=pigment.a;
  if(viewDist<18.0){
    crisp=vineLeafSharpenAlpha(viewDist,pigment.a,ux*near,uy*near);
  }
  let kept=select(1.0,-v.season.w,v.season.w<0.0);
  let closing=mix(1.0,1.85,smoothstep(18.0,120.0,viewDist));
  let m=vineyardSampleMask(clamp(crisp*kept*closing,0.0,1.0),v.seed,v.position.xy,v.coverage.w);
  vineLastMask=m;
  return m;
}

fn vineyardLandShadow(world:vec3f,normal:vec3f)->vec3f {
  if(landSH.origin.w<0.5){return vec3f(1.0);}
  let nl=dot(normal,landSH.sun.xyz);
  let facing=select(-1.0,1.0,nl>=0.0);
  let tex=max(landSH.texel.x,0.08);
  let sinA=sqrt(max(1.0-nl*nl,0.0));
  let offset=normal*facing*(tex*0.32+tex*0.40*sinA)+landSH.sun.xyz*(tex*0.24);
  let p=landSH.lightView*vec4f(world-landSH.origin.xyz+offset,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let fade=smoothstep(0.0,0.06,edge)*step(0.0,p.z)*step(p.z,1.0);
  if(fade<=0.0){return vec3f(1.0);}
  let refZ=min(p.z-max(0.08,tex*0.75)/max(landSH.sun.w,1.0),0.99999);
  let at=clamp(uv,vec2f(0.001),vec2f(0.999));
  let dim=vec2f(textureDimensions(landSolidShadow));
  let stepUV=0.65/max(dim,vec2f(1.0));
  var sum=0.0;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,at+vec2f(-stepUV.x,-stepUV.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,at+vec2f(stepUV.x,-stepUV.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,at+vec2f(-stepUV.x,stepUV.y),refZ)*0.25;
  sum+=textureSampleCompareLevel(landSolidShadow,landShadowCompare,at+vec2f(stepUV.x,stepUV.y),refZ)*0.25;
  return mix(vec3f(1.0),sum*landClothShadow(at,refZ),fade);
}

fn vineyardContinuumShade(v:ContinuumVarying,front:bool)->vec4f {
  let across=dpdx(v.world);
  let down=dpdy(v.world);
  let ux=dpdx(v.uv);
  let uy=dpdy(v.uv);
  // Skip all shading & shadow taps on zero-coverage cutout air pixels.
  if(vineLastMask==0u){return vec4f(0.0);}

  let eye=continuumEye();
  let world=v.world;
  let worldFoot=max(length(across),length(down));
  let matId=u32(round(v.botany.x));
  let ao=clamp(v.botany.y,0.0,1.0);
  let tone=clamp(v.botany.z,0.0,1.0);
  let exposure=clamp(v.botany.w,0.0,1.0);
  let isFar=v.coverage.x!=CONTINUUM_CLUSTER_ENTRY;
  let isSplat=v.coverage.x==CONTINUUM_SPLAT_ENTRY;
  let isLeaf=vineIsLeafMat(matId);
  let isTwigSub=v.season.w<0.0;

  let geomN=normalize(v.normal+vec3f(0.0,1e-6,0.0));
  let woodTint=vec3f(dot(v.tint,vec3f(0.2126,0.7152,0.0722)));
  var n=geomN*select(select(-1.0,1.0,front),1.0,isSplat);
  var albedo=vec3f(0.08);
  var rough=0.84;
  var translucency=0.0;

  if(isTwigSub){
    // Bare winter twig-substitute leaf (continuumCrownTwigs): warm woody twig tone, matte bark finish.
    albedo=v.season.rgb*woodTint*(0.52+0.48*ao);
    rough=0.88;
  }else{
    let bot=vineSampleBotany(
      matId,ao,tone,exposure,v.uv,ux,uy,across,down,geomN,vineSeason,front||isSplat,
      vineLastHasPigment,vineLastPigment,isFar
    );
    n=bot.normal;
    albedo=bot.albedo*select(woodTint,v.tint,isLeaf||isSplat);
    if((isLeaf||isSplat)&&v.season.w>0.0){
      albedo=continuumLeafInSeason(albedo,v.season);
    }else if(!isLeaf&&!isSplat&&!vineIsFruitMat(matId)&&v.season.w>0.02){
      // Fresh splintered heartwood exposed inside a cannonball trunk/stake gouge.
      let gash=smoothstep(0.08,0.65,v.season.w);
      let sapwood=vec3f(0.38,0.27,0.14)*(0.55+0.45*ao)*woodTint;
      albedo=mix(albedo,sapwood,gash*0.88);
      rough=mix(bot.roughness,0.94,gash);
    }
    if(!(!isLeaf&&!isSplat&&!vineIsFruitMat(matId)&&v.season.w>0.02)){
      rough=bot.roughness;
    }
    translucency=bot.translucency*(1.0-0.35*clamp(v.season.w,0.0,1.0));
  }

  let shifted=world+continuumShift();
  // Live rain film & winter snow catch on vineyard trellises, orchard boughs, and leaves (matching forest-continuum).
  let snowCatch=select(0.42,0.55,isLeaf&&!isTwigSub);
  let rained=rainWetStanding(albedo,rough,n,world,worldFoot,select(0.65,0.18,isLeaf&&!isTwigSub),ao,0.0,0.0,1e4,snowCatch);
  albedo=rained.albedo;
  rough=rained.roughness;

  let uv=clamp((world.xz-LAND.domain.xy)/LAND.domain.z+0.5,vec2f(0.0),vec2f(1.0));
  let soil=pow(max(textureSampleLevel(landAlbedo,landSampler,uv,1.0).rgb,vec3f(0.005)),vec3f(2.2));
  let sunlight=textureSampleLevel(landLight,sampC,uv,0.0);

  let sunDir=normalize(select(vec3f(0.0,1.0,0.0),F.sunDir.xyz,length(F.sunDir.xyz)>0.001));
  let viewDir=normalize(eye-world);
  let shd=vineyardLandShadow(world,n);
  let cloudSun=solarShadowVisibility(vec3f(cloudShadowAt(world*0.001,sunDir))).x;
  let sunVis=solarShadowVisibility(shd)*sunlight.r*cloudSun;
  let sunE=sunIlluminance()*sunVis;
  let nl=dot(n,sunDir);
  let nDotL=max(nl,0.0);
  // Warm backlit & view-aligned forward subsurface scattering when sunlight shines through living vine/orchard leaves.
  let fwdSSS=pow(max(dot(-viewDir,sunDir),0.0),3.0)*0.45*translucency;
  let backLit=max(-nl,0.0)*translucency+fwdSSS;
  let transCol=albedo*vec3f(1.38,1.62,0.68);
  let directGain=select(1.0,0.84,isLeaf&&!isTwigSub);
  let direct=((albedo/PI)*sunE*nDotL+transCol*(sunE/PI)*backLit)*directGain;

  let valleyAO=clamp(1.0+sunlight.b*0.50,0.68,1.15);
  let skyHorizonAO=clamp(sunlight.a,0.30,1.0);
  let skyDir=normalize(vec3f(n.x*0.65,max(n.y,0.14),n.z*0.65));
  let skyIrr=textureSampleLevel(envCube,sampC,skyDir,6.0).rgb;
  let groundBounce=soil*(0.38+0.62*max(sunDir.y,0.0))*0.24;
  let hemi=mix(groundBounce,skyIrr,clamp(0.5+0.5*n.y,0.0,1.0));
  let ambGain=select(0.42+0.58*ao,0.26+0.52*ao,isLeaf&&!isTwigSub);
  let ambient=albedo*hemi*ambGain*valleyAO*skyHorizonAO;

  // Waxy leaf & glossy fruit specular highlight catching the sun.
  var spec=vec3f(0.0);
  if(nDotL>0.0){
    let h=normalize(sunDir+viewDir);
    let nh=max(dot(n,h),0.0);
    let a2=rough*rough*rough*rough;
    let dDen=nh*nh*(a2-1.0)+1.0;
    let D=a2/(PI*max(dDen*dDen,1e-5));
    let Fspec=0.04+0.96*pow(1.0-max(dot(h,viewDir),0.0),5.0);
    spec=sunE*(D*Fspec*0.18)*nDotL;
  }
  let cloudMoon=lunarShadowVisibility(vec3f(cloudShadowAt(world*0.001,lunarDirection()))).x;
  let moonLit=lunarSurface(n,viewDir,albedo,rough,vec3f(0.04),vec3f(sunlight.g*cloudMoon)*lunarShadowVisibility(shd));
  let extra=lightningSurface(n,viewDir,albedo,rough)+worldFireSurface(shifted,n,viewDir,albedo,rough);
  let valleyConcavity=clamp(-sunlight.b*1.85,0.0,1.0);
  return vec4f(surfaceAirValleys(ambient+direct+spec+moonLit+extra,shifted,valleyConcavity),1.0);
}
`;
}

// Shadow program hook: hides out-of-season 3D fruits in continuumShadowVS (zero ghost fruit shadows in winter) and
// sample-masks real anatomical leaf cutouts, winter twig-substitute leaves, and shedding far crowns with zero discard.
const VINEYARD_CONTINUUM_SHADOW = Object.freeze({
  prelude: () => VINEYARD_SEASON_STRUCT_WGSL + /* wgsl */`
@group(2) @binding(0) var<uniform> vineSeason:VineyardSeason;
@group(2) @binding(1) var vineShadowLeafAlbedo:texture_2d_array<f32>;
@group(2) @binding(2) var vineShadowClampSampler:sampler;
`,
  own: true,
  coverage: true,
  varyings: [['uv', 'vec2f'], ['kept', 'f32'], ['leafLayer', 'u32', true], ['seed', 'u32', true]],
  wgsl: () => {
    const M = VINEYARD_MAT;
    const MT = VINEYARD_CONTINUUM_MATERIAL;
    return /* wgsl */`
fn vineyardShadowFruitSize(matId:u32)->f32 {
  if(matId==${M.APPLE}u){return vineSeason.apple.x;}
  if(matId==${M.OLIVE}u){return vineSeason.olive.x;}
  if(matId==${M.FIG}u){return vineSeason.fig.x;}
  if(matId==${M.GRAPE}u){return vineSeason.grape.x;}
  return 1.0;
}
fn vineyardShadowSampleMask(alpha:f32,seed:u32,pixel:vec2f)->u32 {
  return select(0u,1u,clamp(alpha,0.0,1.0)>=0.42);
}
fn vineyardContinuumShadowVarying(s:ContinuumSurface,v:ptr<function,ContinuumShadowVarying>) {
  (*v).seed=continuumHash(s.vertex^(s.record.tag.z*0x9e3779b9u));
  (*v).kept=select(1.0,s.thinned,s.thinned>0.0);
  (*v).uv=vec2f(0.5);
  (*v).leafLayer=0xffffffffu;
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  if(s.what==CONTINUUM_CLUSTER_ENTRY){
    let isFruit=((s.high>>5u)&1u)!=0u||matId==${M.GRAPE}u||matId==${M.APPLE}u||matId==${M.OLIVE}u||matId==${M.FIG}u;
    if(isFruit&&vineyardShadowFruitSize(matId)<=0.04){
      (*v).position=CONTINUUM_HIDDEN;
      return;
    }
    if(matId>=${M.LEAF_VINE}u&&matId<=${M.LEAF_FIG}u){
      let uvLow=vec2f(continuumTypeF(s.model,${MT.uvLow}u),continuumTypeF(s.model,${MT.uvLow + 1}u));
      let uvScale=vec2f(continuumTypeF(s.model,${MT.uvScale}u),continuumTypeF(s.model,${MT.uvScale + 1}u));
      (*v).uv=uvLow+continuumUV(s.vertex)*uvScale;
      (*v).leafLayer=matId-${M.LEAF_VINE}u;
    }
    return;
  }
  // Far crown shedding in winter casts thinned twig shadow.
  let on=continuumCrownOn(s.record);
  if(on<0.999){(*v).kept=mix(${CONTINUUM_CROWN_BARE},1.0,on);}
}
fn vineyardContinuumShadowCoverage(v:ContinuumShadowVarying)->u32 {
  let ux=dpdx(v.uv);
  let uy=dpdy(v.uv);
  if(v.leafLayer<4u){
    let alpha=textureSampleGrad(vineShadowLeafAlbedo,vineShadowClampSampler,v.uv,i32(v.leafLayer),ux,uy).a*v.kept;
    return vineyardShadowSampleMask(alpha,v.seed,continuumShadowPixel(v.shadowCell));
  }
  if(v.kept>=0.999){return 0xffffffffu;}
  return vineyardShadowSampleMask(v.kept,v.seed,continuumShadowPixel(v.shadowCell));
}
`;
  },
});

// Relightable depth-aware octahedral G-buffer card baker hook (js/continuum-cards.js).
// Samples the exact same MaterialCraft bark, fruit, and anatomical whole-leaf cutout texture arrays (@group(0) 0..5)
// for both leafy summer tiles (spare.w == 0) and bare winter tiles (spare.w == CONTINUUM_CARD_BARE)!
const VINEYARD_CONTINUUM_CARD_BAKE = Object.freeze({
  prelude: () => VINEYARD_SEASON_STRUCT_WGSL + vineyardSurfaceBindingsWGSL(0, 0) + vineyardBotanyWGSL(),
  varyings: [['uv', 'vec2f'], ['botany', 'vec4f'], ['cardFlags', 'vec2f', true]], // cardFlags: x=species, y=bareAlpha (<0 twig, >0 keep)
  wgsl: () => {
    const MT = VINEYARD_CONTINUUM_MATERIAL;
    return /* wgsl */`
fn vineyardContinuumCardBakeVarying(s:ContinuumSurface,v:ptr<function,ContinuumCardBakeVarying>) {
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  let species=s.high&15u;
  let isLeaf=((s.high>>4u)&1u)!=0u||vineIsLeafMat(matId);
  let isFruit=((s.high>>5u)&1u)!=0u||vineIsFruitMat(matId);
  let exposure=f32((s.high>>6u)&255u)/255.0;
  let bare=s.record.spare.w==${CONTINUUM_CARD_BARE}u;
  let uvLow=vec2f(continuumTypeF(s.model,${MT.uvLow}u),continuumTypeF(s.model,${MT.uvLow + 1}u));
  let uvScale=vec2f(continuumTypeF(s.model,${MT.uvScale}u),continuumTypeF(s.model,${MT.uvScale + 1}u));
  (*v).uv=uvLow+continuumUV(s.vertex)*uvScale;
  (*v).botany=vec4f(f32(matId),packed.y,packed.z,exposure);
  var alpha=1.0;
  if(bare){
    if(isFruit){
      alpha=0.0;
    }else if(isLeaf){
      // Bare vines already carry full physical stakes & canes; bare orchard trees keep a fine twig-haze share.
      alpha=select(continuumThinnedShare(s.model,${CONTINUUM_CROWN_BARE})*0.55,0.0,species==${VINEYARD_SPECIES.GRAPEVINE}u);
    }
  }
  (*v).cardFlags=vec2f(f32(species),select(alpha,-alpha,bare&&isLeaf&&alpha>0.0));
}
fn vineyardContinuumCardBake(v:ContinuumCardBakeVarying,front:bool)->ContinuumCardSample {
  let dx=dpdx(v.local);
  let dy=dpdy(v.local);
  let ux=dpdx(v.uv);
  let uy=dpdy(v.uv);
  let matId=u32(round(v.botany.x));
  let ao=clamp(v.botany.y,0.0,1.0);
  let tone=clamp(v.botany.z,0.0,1.0);
  let exposure=clamp(v.botany.w,0.0,1.0);
  let species=u32(round(v.cardFlags.x));
  let geomN=normalize(v.normal+vec3f(0.0,1e-6,0.0));
  if(v.cardFlags.y<0.0){
    // Bare orchard tree twig haze baked into bare card tile using leaf cutout footprint.
    let layer=vineLeafLayer(matId);
    let leafA=textureSampleGrad(vineLeafAlbedo,vineClampSampler,v.uv,layer,ux,uy).a;
    let alpha=clamp(leafA*2.05,0.0,1.0)*(-v.cardFlags.y);
    return ContinuumCardSample(vineTwigAlbedo(species)*(0.52+0.48*ao),alpha,geomN*select(-1.0,1.0,front),0.0);
  }
  let keepAlpha=clamp(v.cardFlags.y,0.0,1.0);
  if(keepAlpha<=0.01){
    return ContinuumCardSample(vec3f(0.0),0.0,geomN*select(-1.0,1.0,front),0.0);
  }
  // Bake summer-peak leafy cards with ripe-veraison fruit accents; runtime CONTINUUM_CARD_SEASONAL tints autumn & bare!
  let peakSeason=VineyardSeason(
    vec4f(1.0,0.72,1.0,0.0),
    vec4f(1.0,0.75,1.0,0.0),
    vec4f(1.0,0.60,1.0,0.0),
    vec4f(1.0,0.78,1.0,0.0)
  );
  let bot=vineSampleBotany(
    matId,ao,tone,exposure,v.uv,ux,uy,dx,dy,geomN,peakSeason,front,false,vec4f(1.0),false
  );
  let isLeaf=vineIsLeafMat(matId);
  let cardAlpha=select(1.0,clamp(bot.alpha*2.05,0.0,1.0),isLeaf)*keepAlpha;
  return ContinuumCardSample(bot.albedo,cardAlpha,bot.normal,bot.matFlag);
}
`;
  },
});

export const VINEYARD_CONTINUUM_MATERIAL_SPEC = Object.freeze({
  name: 'vineyardContinuum',
  prelude: vineyardContinuumPreludeWGSL,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [
    ['local', 'vec3f'],
    ['uv', 'vec2f'],
    ['botany', 'vec4f'],
    ['season', 'vec4f'],
    ['tint', 'vec3f', true],
    ['seed', 'u32', true],
  ],
  wgsl: () => vineyardContinuumMaterialWGSL(),
  salt: 13,
  // 3D botanical leaves are two-sided with distinct adaxial/abaxial undersides.
  cullMode: 'none',
  air: true,
  capture: false,
  visibility: false,
  coverage: true,
  shadow: VINEYARD_CONTINUUM_SHADOW,
  cardBake: VINEYARD_CONTINUUM_CARD_BAKE,
});

// ----------------------------------------------------------------------------------------- GPU WIND COMPUTE
// Real damped-spring GPU wind solver for cultivated botanicals (CONTINUUM_KIND.WIND, AGENTS.md rules 2-3):
//   vineyardWindHead   1 thread: smooths live F.windP[0] direction & speed and advances dt.
//   vineyardWindLanes  typeCount * 16 threads: steps each prototype's 32-bone damped-spring skeleton across
//                      8 wind bearings x 2 phases right into scene.poses (rigid-pinned bones with maxBend <= 0
//                      stay rock-solid identity so chestnut trellis stakes & anchored vine trunks never wobble!).
//   vineyardPoseSync   activeInstances threads: maps live wind direction into each instance's 3D quaternion frame
//                      to pick its exact current wind-bearing lane and writes per-instance seasonal leaf clocks
//                      (record.spare.y/z) with zero per-frame CPU loops (4 storage buffers <= 8 limit).
export function vineyardWindComputeWGSL() {
  const B = CONTINUUM_WIND_BONES;
  const S = CONTINUUM_WIND_SKELETON;
  const L = VINEYARD_WIND_LANES;
  const NB = VINEYARD_WIND_BEARINGS;
  const F = CONTINUUM_WIND_FORM;
  return FRAME_WGSL + CONTINUUM_RECORD_WGSL + /* wgsl */`
struct VineyardWindUniform {
  counts:vec4u, // x: activeCount, y: typeCount, z: poseHead, w: 0
  tuning:vec4f, // x: windGain, y: yearPhase [0..1), z: 0, w: 0
  seasons:array<vec4f,${VINEYARD_WIND_MAX_TYPES * VINEYARD_WIND_SEASON_ROWS}>
};
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var<uniform> vineyardWind:VineyardWindUniform;
@group(0) @binding(2) var<storage,read> vineyardWindRest:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> vineyardWindState:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> vineyardPoses:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> vineyardRecords:array<ContinuumRecord>;
@group(0) @binding(6) var<storage,read> vineyardDamage:array<vec4f>;

const VINEYARD_WIND_BONES:u32=${B}u;
const VINEYARD_WIND_SKELETON:u32=${S}u;
const VINEYARD_WIND_STATE_HEAD:u32=2u;

fn vineyardWindHash(value:u32)->u32 {
  var x=value;
  x=(x^(x>>16u))*0x7feb352du;
  x=(x^(x>>15u))*0x846ca68bu;
  return x^(x>>16u);
}
fn vineyardWindFinite(v:vec3f)->bool {
  return all(v==v)&&all((bitcast<vec3u>(v)&vec3u(0x7fffffffu))<vec3u(0x7f800000u))&&dot(v,v)<1e4;
}
fn vineyardWindTurn(v:vec3f)->vec4f {
  let a=length(v);
  if(a<1e-6){return vec4f(v*0.5,1.0);}
  return vec4f(v*(sin(a*0.5)/a),cos(a*0.5));
}
fn vineyardWindCompose(a:vec4f,b:vec4f)->vec4f {
  return vec4f(a.w*b.xyz+b.w*a.xyz+cross(a.xyz,b.xyz),a.w*b.w-dot(a.xyz,b.xyz));
}
fn vineyardWindRotate(q:vec4f,v:vec3f)->vec3f {
  let t=2.0*cross(q.xyz,v);
  return v+q.w*t+cross(q.xyz,t);
}

@compute @workgroup_size(1) fn vineyardWindHead() {
  let now=F.camPos.w;
  let first=vineyardWindState[1].y==0.0;
  let dt=select(clamp(now-vineyardWindState[0].x,0.0,0.05),0.016,first||now<vineyardWindState[0].x);
  let raw=F.windP[0].xy;
  let dir=select(vec2f(1.0,0.0),raw/max(length(raw),1e-5),length(raw)>1e-4);
  var was=vineyardWindState[1].zw;
  if(!vineyardWindFinite(vec3f(was,0.0))){was=vec2f(0.0);}
  var want=dir*F.windP[0].z;
  if(!vineyardWindFinite(vec3f(want,0.0))){want=vec2f(0.0);}
  let blown=mix(was,want,select(1.0-exp(-dt*2.5),1.0,first));
  let speed=length(blown);
  vineyardWindState[0]=vec4f(now,select(dir,blown/max(speed,1e-5),speed>1e-4),speed*max(vineyardWind.tuning.x,0.0));
  vineyardWindState[1]=vec4f(dt,select(2.0,1.0,first),blown);
}

fn vineyardWindStep(skeleton:u32,model:u32,toward:vec3f,speed:f32,gust:f32,phase:f32) {
  let now=vineyardWindState[0].x;
  let dt=clamp(vineyardWindState[1].x,0.0,0.05);
  let begin=vineyardWindState[1].y<1.5;
  let half=dt*0.5;
  let blown=speed*gust;
  let pressure=0.6125*blown*blown;
  let ramp=clamp((blown-3.0)/17.0,0.0,1.0);
  var turned:array<vec4f,${B}>;
  var moved:array<vec3f,${B}>;
  let out=skeleton*VINEYARD_WIND_SKELETON;
  var reach=vec3f(0.0);
  for(var b=0u;b<VINEYARD_WIND_BONES;b++){
    let rest=(model*VINEYARD_WIND_BONES+b)*4u;
    let pivot=vineyardWindRest[rest];
    let axis=vineyardWindRest[rest+1u];
    let aero=vineyardWindRest[rest+2u];
    let spring=vineyardWindRest[rest+3u];
    let bone=u32(pivot.w+0.5);
    if(((bone>>8u)&1u)==0u){
      turned[b]=vec4f(0.0,0.0,0.0,1.0);
      moved[b]=vec3f(0.0);
      vineyardPoses[out+1u+b*2u]=vec4f(0.0,0.0,0.0,1.0);
      vineyardPoses[out+2u+b*2u]=vec4f(0.0);
      continue;
    }
    let parent=i32(bone&63u)-1;
    let group=(bone>>6u)&3u;
    let at=VINEYARD_WIND_STATE_HEAD+(skeleton*VINEYARD_WIND_BONES+b)*2u;
    var angle=vec3f(0.0);
    var flutter=vec3f(0.0);
    // Rigidly pinned bone (maxBend <= 0, e.g. trellis stakes & lower vine trunks on bone 0): zero bend, inherits parent.
    if(spring.w>1e-4&&aero.w>1e-5){
      angle=vineyardWindState[at].xyz;
      var rate=vineyardWindState[at+1u].xyz;
      if(!vineyardWindFinite(angle)||!vineyardWindFinite(rate*0.01)){angle=vec3f(0.0);rate=vec3f(0.0);}
      let stiffness=max(spring.x,1.0);
      let omega=clamp(spring.y,0.8,18.0);
      let damping=clamp(spring.z+0.18*(1.0-ramp),0.16,0.92);
      let most=max(spring.w,0.02);
      let p=phase+dot(pivot.xyz,vec3f(0.32,0.21,0.29));
      let eddy=1.0+0.24*sin(now*(0.42+0.04*omega)+p)+0.12*cos(now*(0.88+0.06*omega)-p*1.3);
      let side=vec3f(-toward.z,0.08*sin(now*0.65+p),toward.x)*(0.16*sin(now*(0.58+0.05*omega)+p*1.7));
      let force=normalize(toward*eddy+side+vec3f(0.0,-0.06*blown/14.0,0.0))*(pressure*aero.w);
      let torque=cross(aero.xyz,force);
      if(begin){
        var lean=torque/stiffness;
        lean-=axis.xyz*(dot(lean,axis.xyz)*0.55);
        let l=length(lean);
        if(l>1e-5){lean*=most*tanh(l/most)/l;}
        angle=lean;
        rate=vec3f(0.0);
      }else if(half>0.0){
        for(var k=0u;k<2u;k++){
          let bent=angle+axis.xyz*dot(angle,axis.xyz)*1.2;
          rate+=(torque*(omega*omega/stiffness)-omega*omega*bent-2.0*damping*omega*rate)*half;
          angle+=rate*half;
          let l=length(angle);
          if(l>1e-5){
            let held=most*tanh(l/most);
            if(l>most*0.85){
              let d=angle/l;
              let outward=dot(rate,d);
              if(outward>0.0){rate-=d*(outward*(1.0-held/l));}
            }
            angle*=held/l;
          }
        }
      }
      if(!vineyardWindFinite(angle)||!vineyardWindFinite(rate*0.01)){angle=vec3f(0.0);rate=vec3f(0.0);}
      vineyardWindState[at]=vec4f(angle,0.0);
      vineyardWindState[at+1u]=vec4f(rate,0.0);
      // Outer slender shoots & twigs (group 2) pick up gentle elastic flex once a fresh breeze (> 5.5 m/s) builds.
      let twigWind=smoothstep(5.5,16.0,blown);
      if(group==2u&&twigWind>0.001){
        let along=axis.w;
        let f=now*omega*(0.95+0.55*along)*mix(0.45,1.0,twigWind)+p*2.3;
        let a=normalize(cross(axis.xyz,select(vec3f(0.0,1.0,0.0),vec3f(1.0,0.0,0.0),abs(axis.y)>0.9)));
        let a2=cross(axis.xyz,a);
        flutter=(a*sin(f)+a2*(0.55*cos(f*1.31+0.8)))*(twigWind*twigWind*(0.002+0.011*along*along));
      }
    }else{
      vineyardWindState[at]=vec4f(0.0);
      vineyardWindState[at+1u]=vec4f(0.0);
    }
    var q=vineyardWindTurn(angle+flutter);
    var pivoted=pivot.xyz;
    if(parent>=0){
      let up=u32(parent);
      pivoted=vineyardWindRotate(turned[up],pivot.xyz)+moved[up];
      q=normalize(vineyardWindCompose(turned[up],q));
    }
    turned[b]=q;
    moved[b]=pivoted-vineyardWindRotate(q,pivot.xyz);
    vineyardPoses[out+1u+b*2u]=q;
    vineyardPoses[out+2u+b*2u]=vec4f(moved[b],0.0);
    reach=max(reach,vec3f(distance(pivoted,pivot.xyz),2.0*length(q.xyz),length(pivot.xyz)));
  }
  vineyardPoses[out]=vec4f(reach,0.0);
}

@compute @workgroup_size(64) fn vineyardWindLanes(@builtin(global_invocation_id) id:vec3u) {
  let types=vineyardWind.counts.y;
  if(id.x>=types*${L}u){return;}
  let model=id.x/${L}u;
  let lane=id.x%${L}u;
  let angle=f32(lane/2u)/${NB}.0*6.2831853;
  let phase=f32(lane&1u)*2.4+f32(model)*0.61;
  let now=vineyardWindState[0].x;
  let gust=max(0.72+0.22*sin(now*0.62+phase)+0.12*sin(now*1.47-phase*1.3),0.15);
  vineyardWindStep(id.x,model,vec3f(cos(angle),0.0,sin(angle)),vineyardWindState[0].w,gust,phase);
}

@compute @workgroup_size(64) fn vineyardPoseSync(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x;
  if(i>=vineyardWind.counts.x){return;}
  let rec=vineyardRecords[i];
  if((rec.tag.x&CONTINUUM_GONE)!=0u){return;}
  let types=vineyardWind.counts.y;
  let model=rec.tag.x&65535u;
  if(model>=types){return;}
  let poseAt=rec.tag.y;
  let seed=rec.tag.z;
  let downwind=vineyardWindState[0].yz;
  let invTurn=vec4f(-rec.turn.xyz,rec.turn.w);
  let localWind=vineyardWindRotate(invTurn,vec3f(downwind.x,0.0,downwind.y));
  let w=localWind.xz;
  let bearing=min(u32(floor(fract(atan2(w.y,w.x)*0.15915494+${(1 + 0.5 / NB).toFixed(4)})*${NB}.0)),${NB - 1}u);
  let lane=model*${L}u+bearing*2u+(vineyardWindHash(seed^0x6c8e9cf5u)&1u);
  let skelOffset=f32(lane*VINEYARD_WIND_SKELETON);

  // Per-instance ballistic damage (js/vineyard-continuum.js): quadratic hinge fall over ${FOREST_FALL_SECONDS} s or
  // trunk/stake wound gouge, transformed cleanly into the instance's 3D quaternion local frame (AGENTS.md rule 3.6).
  let dmg=vineyardDamage[i];
  let felled=dmg.x<0.0;
  let wounded=dmg.x>0.0;
  var form=${F.STANDING}u;
  var held=vec4f(0.0);
  var activeSkel=skelOffset;
  if(felled){
    let code=u32(dmg.y);
    let rest=(${FOREST_FALL_REST_MIN_DEG}.0+f32(code>>18u))*0.01745329;
    var angle=rest;
    let age=F.camPos.w+dmg.x;
    if(dmg.x>-1e8&&age>=0.0){
      let e=min(age/${FOREST_FALL_SECONDS.toFixed(4)},1.0);
      angle=rest*e*e;
    }
    let worldB=f32((code>>11u)&${FOREST_FALL_BEARINGS - 1}u)/${FOREST_FALL_BEARINGS}.0*6.2831853;
    let localBDir=vineyardWindRotate(invTurn,vec3f(cos(worldB),0.0,sin(worldB)));
    var localB=atan2(localBDir.z,localBDir.x);
    var hingeY=f32(code&2047u)/${FOREST_FALL_HEIGHT_STEPS}.0;
    if(model<=2u){
      // 3.6 m trellis bays tip rigidly sideways across the row (local ±Z) around ground level (y=0) so low leaves/canes
      // never stretch across a mid-air hinge and the ±1.8 m row span never seesaws into the air.
      hingeY=0.0;
      localB=select(1.5707963,-1.5707963,localBDir.z<0.0);
    }else if(model>=7u){
      // Fig canopies hang down to ~0.73 m; keep hinge below the lowest leaf so foliage never straddles the snap.
      hingeY=min(hingeY,0.60);
    }else{
      hingeY=min(hingeY,1.15);
    }
    form=${F.FELLED}u;
    activeSkel=-1.0;
    held=vec4f(hingeY,localB,angle,0.0);
  }else if(wounded){
    let code=u32(dmg.x);
    let worldB=f32((code>>11u)&${FOREST_WOUND_BEARINGS - 1}u)/${FOREST_WOUND_BEARINGS}.0*6.2831853;
    let localBDir=vineyardWindRotate(invTurn,vec3f(cos(worldB),0.0,sin(worldB)));
    let localB=atan2(localBDir.z,localBDir.x);
    form=${F.WOUNDED}u;
    held=vec4f(f32(code&2047u)/${FOREST_FALL_HEIGHT_STEPS}.0,localB,f32(code>>17u)/127.0,0.0);
  }
  vineyardPoses[poseAt]=vec4f(activeSkel,-1.0,0.0,f32(form));
  vineyardPoses[poseAt+1u]=held;
  vineyardPoses[poseAt+2u]=vec4f(0.0);
  let baseTag=rec.tag.x&~CONTINUUM_STRUCK;
  vineyardRecords[i].tag.x=baseTag|select(0u,CONTINUUM_STRUCK,felled||wounded);
  vineyardRecords[i].tag.w=bitcast<u32>(select(0.0,dmg.w,felled));

  // Per-instance deciduous leaf phenology clocks (spare.y/z -> continuumLeafSeason + continuumCardVS).
  // Evergreen olives carry dates.z == 0.0 -> spare.y = 0u -> always in full silvery leaf.
  var season=vec2u(0u);
  if(model<${VINEYARD_WIND_MAX_TYPES}u){
    let row=model*${VINEYARD_WIND_SEASON_ROWS}u;
    let dates=vineyardWind.seasons[row];
    if(dates.z>0.0){
      let h=vineyardWindHash(seed^0x6b43a9b5u);
      let fallen=vineyardWind.seasons[row+1u];
      let kept=vineyardWind.seasons[row+2u];
      let q=fract(vineyardWind.tuning.y-dates.x);
      let spring=(q-dates.y-(f32(h&255u)/255.0-0.5)*${(10 / 365).toFixed(5)})/dates.z;
      let autumn=(q-dates.w-(f32((h>>8u)&255u)/255.0-0.5)*${(14 / 365).toFixed(5)})/max(fallen.w,1e-4);
      let colour=mix(fallen.rgb,kept.rgb,f32((h>>16u)&255u)/255.0);
      season=vec2u(
        max(pack2x16float(clamp(vec2f(spring,autumn),vec2f(-60.0),vec2f(60.0))),1u),
        pack4x8unorm(vec4f(sqrt(colour),kept.w))
      );
    }
  }
  vineyardRecords[i].spare.y=season.x;
  vineyardRecords[i].spare.z=season.y;
}
`;
}
