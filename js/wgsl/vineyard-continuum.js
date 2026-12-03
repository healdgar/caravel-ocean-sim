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
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_WIND_FORM, CONTINUUM_WIND_BONES, CONTINUUM_WIND_SKELETON, CONTINUUM_CROWN_BARE } from './continuum-wind.js';
import { CONTINUUM_CARD_BARE } from './continuum-cards.js';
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
` + LAND_CLOTH_SHADOW + SKY_RENDER_FUNCS;

// Shared botanical PBR material function used by both live 3D clusters and octahedral G-buffer card baking
// so near 3D canopies and distant 1-triangle cards match seamlessly across all four cultivated species.
function vineyardBotanyWGSL() {
  const M = VINEYARD_MAT;
  const S = VINEYARD_SPECIES;
  return /* wgsl */`
fn vineHash3(p:vec3f)->f32 {
  let w=p-256.0*floor(p*(1.0/256.0));
  var q=fract(w*vec3f(0.1031,0.1030,0.0973));
  q+=vec3f(dot(q,q.yxz+vec3f(33.33)));
  return fract((q.x+q.y)*q.z);
}
fn vineNoise3(p:vec3f)->f32 {
  let i=floor(p);let f=fract(p);let u=f*f*(3.0-2.0*f);
  let n000=vineHash3(i+vec3f(0.0,0.0,0.0));let n100=vineHash3(i+vec3f(1.0,0.0,0.0));
  let n010=vineHash3(i+vec3f(0.0,1.0,0.0));let n110=vineHash3(i+vec3f(1.0,1.0,0.0));
  let n001=vineHash3(i+vec3f(0.0,0.0,1.0));let n101=vineHash3(i+vec3f(1.0,0.0,1.0));
  let n011=vineHash3(i+vec3f(0.0,1.0,1.0));let n111=vineHash3(i+vec3f(1.0,1.0,1.0));
  return mix(mix(mix(n000,n100,u.x),mix(n010,n110,u.x),u.y),mix(mix(n001,n101,u.x),mix(n011,n111,u.x),u.y),u.z);
}
fn vineIsLeafMat(matId:u32)->bool {
  return matId==${M.LEAF_VINE}u||matId==${M.LEAF_APPLE}u||matId==${M.LEAF_OLIVE}u||matId==${M.LEAF_FIG}u;
}
fn vineIsFruitMat(matId:u32)->bool {
  return matId==${M.GRAPE}u||matId==${M.APPLE}u||matId==${M.OLIVE}u||matId==${M.FIG}u;
}
fn vineSpeciesSeason(species:u32,season:VineyardSeason)->vec4f {
  if(species==${S.APPLE}u){return season.apple;}
  if(species==${S.OLIVE}u){return season.olive;}
  if(species==${S.FIG}u){return season.fig;}
  return season.grape;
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
struct VineyardBotany { albedo:vec3f, roughness:f32, translucency:f32, matFlag:f32 };
fn vineBotanicalMaterial(matId:u32,ao:f32,tone:f32,exposure:f32,p:vec3f,season:VineyardSeason,seed:f32,front:bool)->VineyardBotany {
  var out:VineyardBotany;
  out.roughness=0.82;out.translucency=0.0;out.matFlag=0.0;
  let grain=vineNoise3(p*vec3f(14.0,3.8,14.0));
  let fine=vineNoise3(p*36.0+vec3f(seed*17.3,4.1,9.7));
  if(matId==${M.BARK}u){
    // Deep gnarled reddish-brown Mediterranean grapevine trunk & cordon bark with vertical shreds.
    let shred=0.72+0.52*grain;
    let base=mix(vec3f(0.030,0.020,0.014),vec3f(0.060,0.041,0.026),tone)*shred;
    out.albedo=base*(0.42+0.58*ao);
    out.roughness=0.92;
  }else if(matId==${M.STAKE}u){
    // Weathered split chestnut/oak trellis stake & slender rails.
    let fibre=0.78+0.38*grain;
    let base=mix(vec3f(0.064,0.049,0.035),vec3f(0.114,0.090,0.064),tone)*fibre;
    out.albedo=base*(0.48+0.52*ao);
    out.roughness=0.88;
  }else if(matId==${M.CANE}u){
    // Warm olive-tan lignified vine canes greening subtly along living shoots in growing season.
    let winterCane=mix(vec3f(0.072,0.048,0.026),vec3f(0.112,0.078,0.040),tone);
    let greenShoot=mix(vec3f(0.032,0.076,0.014),vec3f(0.065,0.132,0.022),tone);
    out.albedo=mix(winterCane,greenShoot,clamp(season.grape.z,0.0,1.0)*0.68)*(0.42+0.58*ao);
    out.roughness=0.76;
  }else if(matId==${M.BARK_APPLE}u){
    // Heritage orchard apple: warm scaly grey-brown furrowed bark with subtle pale lichen flecks.
    let furrow=0.76+0.44*grain;
    let base=mix(vec3f(0.042,0.035,0.028),vec3f(0.078,0.065,0.050),tone)*furrow;
    let lichen=smoothstep(0.72,0.92,fine)*0.18;
    out.albedo=mix(base,vec3f(0.088,0.096,0.072),lichen)*(0.42+0.58*ao);
    out.roughness=0.90;
  }else if(matId==${M.BARK_OLIVE}u){
    // Ancient Mediterranean olive: pale twisted silvery-ash furrowed trunk.
    let twist=0.74+0.48*vineNoise3(p*vec3f(11.0,4.5,11.0)+vec3f(p.y*1.6,0.0,-p.y*1.4));
    let base=mix(vec3f(0.062,0.058,0.051),vec3f(0.114,0.106,0.094),tone)*twist;
    out.albedo=base*(0.38+0.62*ao);
    out.roughness=0.93;
  }else if(matId==${M.BARK_FIG}u){
    // Portuguese courtyard fig (figueira): smooth pale silver-grey bark with fine horizontal lenticels.
    let smoothGrain=0.86+0.26*vineNoise3(p*vec3f(6.0,18.0,6.0));
    let base=mix(vec3f(0.082,0.079,0.073),vec3f(0.138,0.132,0.120),tone)*smoothGrain;
    out.albedo=base*(0.46+0.54*ao);
    out.roughness=0.82;
  }else if(matId==${M.GRAPE}u){
    // Hanging 3D wine-grape clusters: pale green veraison -> dusty purple-indigo with waxy pruinose bloom.
    let ripe=clamp(season.grape.y,0.0,1.0);
    let unripe=vec3f(0.070,0.116,0.022);
    let ripeCol=mix(vec3f(0.016,0.008,0.032),vec3f(0.042,0.020,0.068),0.45*fine+0.55*exposure);
    out.albedo=mix(unripe,ripeCol,ripe)*(0.40+0.60*ao);
    out.roughness=mix(0.46,0.30,ripe);
  }else if(matId==${M.APPLE}u){
    // Hanging 3D Reineta orchard pomes: crisp unripe green -> golden-yellow base with vivid crimson sunward cheek.
    let ripe=clamp(season.apple.y,0.0,1.0);
    let unripe=vec3f(0.068,0.145,0.020);
    let cheek=smoothstep(0.22,0.82,exposure*0.72+tone*0.36+0.12*fine);
    let ripeCol=mix(vec3f(0.28,0.19,0.032),vec3f(0.42,0.028,0.018),cheek);
    out.albedo=mix(unripe,ripeCol,ripe)*(0.50+0.50*ao);
    out.roughness=mix(0.40,0.22,ripe);
  }else if(matId==${M.OLIVE}u){
    // Hanging 3D olive drupes: bright olive-green -> turning plum-violet -> glossy deep violet-black.
    let ripe=clamp(season.olive.y,0.0,1.0);
    let unripe=vec3f(0.082,0.122,0.024);
    let turning=vec3f(0.048,0.022,0.036);
    let blackCol=vec3f(0.012,0.010,0.018);
    let ripeCol=select(mix(unripe,turning,ripe*2.0),mix(turning,blackCol,(ripe-0.5)*2.0),ripe>0.5);
    out.albedo=ripeCol*(0.44+0.56*ao);
    out.roughness=mix(0.40,0.20,ripe);
  }else if(matId==${M.FIG}u){
    // Hanging 3D courtyard figs: green -> luminous bronze-plum with warm tawny-amber shoulder so figs read cleanly under broad leaves.
    let ripe=clamp(season.fig.y,0.0,1.0);
    let unripe=vec3f(0.068,0.132,0.022);
    let ripeCol=mix(vec3f(0.125,0.042,0.088),vec3f(0.245,0.108,0.056),smoothstep(0.20,0.82,exposure*0.65+tone*0.35));
    out.albedo=mix(unripe,ripeCol,ripe)*(0.52+0.48*ao);
    out.roughness=mix(0.48,0.34,ripe);
  }else if(matId==${M.LEAF_OLIVE}u){
    // Evergreen Olea europaea lanceolate leaves: muted silvery olive-green upper face, bright silver-sage underside!
    let deepOl=vec3f(0.022,0.044,0.015);
    let midOl=vec3f(0.044,0.074,0.027);
    let sunOl=vec3f(0.068,0.098,0.040);
    var col=mix(mix(deepOl,midOl,clamp(tone*1.3,0.0,1.0)),sunOl,smoothstep(0.62,1.0,tone));
    if(!front){
      // Iconic bright pubescent silvery-white abaxial underside that flashes silver when wind turns the branches.
      col=mix(vec3f(0.095,0.114,0.080),vec3f(0.155,0.172,0.132),0.45+0.55*exposure);
    }
    let vein=0.88+0.24*fine;
    out.albedo=col*vein*(0.24+0.76*ao);
    out.roughness=select(0.62,0.46,front);
    out.translucency=0.16;
    out.matFlag=1.0;
  }else if(matId==${M.LEAF_APPLE}u){
    // Orchard Malus domestica serrate ovate leaves: rich deep orchard green, matte pale sage underside.
    let deepAp=vec3f(0.013,0.042,0.006);
    let midAp=vec3f(0.032,0.092,0.013);
    let sunAp=vec3f(0.066,0.140,0.022);
    var col=mix(mix(deepAp,midAp,clamp(tone*1.32,0.0,1.0)),sunAp,smoothstep(0.64,1.0,tone));
    if(!front){col=mix(col,col*vec3f(1.22,1.24,1.12)+vec3f(0.018,0.026,0.012),0.46);}
    let vein=0.86+0.28*fine;
    out.albedo=col*vein*(0.18+0.82*ao*ao);
    out.roughness=select(0.62,0.44,front);
    out.translucency=0.28;
    out.matFlag=1.0;
  }else if(matId==${M.LEAF_FIG}u){
    // Courtyard Ficus carica broad 5-lobed leaves: deep Mediterranean emerald, warm velvety underside.
    let deepFg=vec3f(0.010,0.036,0.006);
    let midFg=vec3f(0.026,0.082,0.012);
    let sunFg=vec3f(0.056,0.128,0.019);
    var col=mix(mix(deepFg,midFg,clamp(tone*1.32,0.0,1.0)),sunFg,smoothstep(0.66,1.0,tone));
    if(!front){col=mix(col,col*vec3f(1.18,1.22,1.06)+vec3f(0.018,0.028,0.010),0.45);}
    let vein=0.84+0.30*fine;
    out.albedo=col*vein*(0.16+0.84*ao*ao);
    out.roughness=select(0.66,0.54,front);
    out.translucency=0.26;
    out.matFlag=1.0;
  }else{
    // Mediterranean Vitis vinifera palmate grape leaves: deep emerald core, lush green body, warm tips, pubescent underside.
    let deepLeaf=vec3f(0.011,0.039,0.005);
    let lushLeaf=vec3f(0.029,0.095,0.012);
    let freshTip=vec3f(0.074,0.165,0.020);
    var col=mix(mix(deepLeaf,lushLeaf,clamp(tone*1.32,0.0,1.0)),freshTip,smoothstep(0.64,1.0,tone));
    if(!front){col=mix(col,col*vec3f(1.16,1.18,1.05)+vec3f(0.014,0.022,0.008),0.42);}
    let vein=0.84+0.30*fine;
    out.albedo=col*vein*(0.16+0.84*ao*ao);
    out.roughness=select(0.62,0.50,front);
    out.translucency=0.34;
    out.matFlag=1.0;
  }
  return out;
}
`;
}

function vineyardContinuumMaterialWGSL() {
  const M = VINEYARD_MAT;
  return vineyardBotanyWGSL() + /* wgsl */`
fn vineyardSampleMask(alpha:f32,seed:u32,pixel:vec2f,samples:u32)->u32 {
  let n=clamp(samples,1u,8u);let p=vec2u(pixel);
  let r=continuumHash(seed^continuumHash(p.x)^continuumHash(p.y*0x9e3779b9u));
  let cov=clamp(alpha,0.0,1.0)*f32(n);let whole=u32(floor(cov));
  let count=min(n,whole+select(0u,1u,fract(cov)>f32(r&65535u)/65536.0));
  let bits=(1u<<count)-1u;let rot=(r>>16u)%n;
  return ((bits<<rot)|(bits>>(n-rot)))&((1u<<n)-1u);
}

fn vineyardContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let splatWord=continuumType(s.model,${VINEYARD_CONTINUUM_MATERIAL.splat}u);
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

fn vineyardContinuumCoverage(v:ContinuumVarying,front:bool)->u32 {
  if(v.season.w< -1e-4){
    return vineyardSampleMask(-v.season.w,v.seed,v.position.xy,v.coverage.w);
  }
  return 0xffffffffu;
}

fn vineyardLandShadow(world:vec3f,normal:vec3f)->vec3f {
  if(landSH.origin.w<0.5){return vec3f(1.0);}
  let facing=select(-1.0,1.0,dot(normal,landSH.sun.xyz)>=0.0);
  let offset=normal*facing*0.04+landSH.sun.xyz*0.03;
  let p=landSH.lightView*vec4f(world-landSH.origin.xyz+offset,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let fade=smoothstep(0.0,0.06,edge)*step(0.0,p.z)*step(p.z,1.0);
  if(fade<=0.0){return vec3f(1.0);}
  let refZ=min(p.z-0.08/max(landSH.sun.w,1.0),0.99999);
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
  let eye=continuumEye();
  let world=v.world;
  let across=dpdx(world);
  let down=dpdy(world);
  let worldFoot=max(length(across),length(down));
  let matId=u32(round(v.botany.x));
  let ao=clamp(v.botany.y,0.0,1.0);
  let tone=clamp(v.botany.z,0.0,1.0);
  let exposure=clamp(v.botany.w,0.0,1.0);
  let isSplat=v.coverage.x==CONTINUUM_SPLAT_ENTRY;
  let isLeaf=vineIsLeafMat(matId);
  let isTwigSub=v.season.w< -1e-4;
  let seedF=f32(v.seed&65535u)/65535.0;

  let n=normalize(v.normal+vec3f(0.0,1e-6,0.0))*select(select(-1.0,1.0,front),1.0,isSplat);
  let woodTint=vec3f(dot(v.tint,vec3f(0.2126,0.7152,0.0722)));
  var albedo=vec3f(0.08);
  var rough=0.84;
  var translucency=0.0;

  if(isTwigSub){
    // Bare winter twig-substitute leaf (continuumCrownTwigs): warm woody twig tone, matte bark finish.
    albedo=v.season.rgb*woodTint*(0.52+0.48*ao);
    rough=0.88;
  }else{
    let bot=vineBotanicalMaterial(matId,ao,tone,exposure,v.local,vineSeason,seedF,front||isSplat);
    albedo=bot.albedo*select(woodTint,v.tint,isLeaf||isSplat);
    if((isLeaf||isSplat)&&v.season.w>0.0){
      albedo=continuumLeafInSeason(albedo,v.season);
    }
    rough=bot.roughness;
    translucency=bot.translucency*(1.0-0.35*clamp(v.season.w,0.0,1.0));
  }

  let rained=rainWetSurface(albedo,rough,n,world,worldFoot,select(0.65,0.18,isLeaf&&!isTwigSub),ao,0.0,0.0);
  albedo=rained.albedo;
  rough=rained.roughness;

  let uv=clamp((world.xz-LAND.domain.xy)/LAND.domain.z+0.5,vec2f(0.0),vec2f(1.0));
  let soil=pow(max(textureSampleLevel(landAlbedo,landSampler,uv,1.0).rgb,vec3f(0.005)),vec3f(2.2));
  let sunlight=textureSampleLevel(landLight,sampC,uv,0.0);

  let sunDir=normalize(select(vec3f(0.0,1.0,0.0),F.sunDir.xyz,length(F.sunDir.xyz)>0.001));
  let viewDir=normalize(eye-world);
  let shd=vineyardLandShadow(world,n);
  let sunVis=solarShadowVisibility(shd)*sunlight.r;
  let sunE=sunIlluminance()*sunVis;
  let nl=dot(n,sunDir);
  let nDotL=max(nl,0.0);
  // Warm backlit translucency when sunlight shines through the opposite face of a living leaf.
  let backLit=max(-nl,0.0)*translucency;
  let transCol=albedo*vec3f(1.38,1.62,0.68);
  let direct=(albedo/PI)*sunE*nDotL+transCol*(sunE/PI)*backLit;

  let valleyAO=clamp(1.0+sunlight.b*0.40,0.72,1.12);
  let skyDir=normalize(vec3f(n.x*0.65,max(n.y,0.14),n.z*0.65));
  let skyIrr=textureSampleLevel(envCube,sampC,skyDir,6.0).rgb;
  let groundBounce=soil*(0.38+0.62*max(sunDir.y,0.0))*0.24;
  let hemi=mix(groundBounce,skyIrr,clamp(0.5+0.5*n.y,0.0,1.0));
  let ambient=albedo*hemi*(0.42+0.58*ao)*valleyAO;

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
  let moonLit=lunarSurface(n,viewDir,albedo,rough,vec3f(0.04),vec3f(sunlight.g)*lunarShadowVisibility(shd));
  let shifted=world+continuumShift();
  let extra=lightningSurface(n,viewDir,albedo,rough)+worldFireSurface(shifted,n,viewDir,albedo,rough);
  return vec4f(continuumAir(ambient+direct+spec+moonLit+extra,shifted),1.0);
}
`;
}

// Shadow program hook: hides out-of-season 3D fruits in continuumShadowVS (zero ghost fruit shadows in winter) and
// sample-masks bare winter twig-substitute leaves & shedding far crowns with zero discard.
const VINEYARD_CONTINUUM_SHADOW = Object.freeze({
  prelude: () => VINEYARD_SEASON_STRUCT_WGSL + /* wgsl */`
@group(2) @binding(0) var<uniform> vineSeason:VineyardSeason;
`,
  own: true,
  coverage: true,
  varyings: [['kept', 'f32'], ['seed', 'u32', true]],
  wgsl: () => {
    const M = VINEYARD_MAT;
    return /* wgsl */`
fn vineyardShadowFruitSize(matId:u32)->f32 {
  if(matId==${M.APPLE}u){return vineSeason.apple.x;}
  if(matId==${M.OLIVE}u){return vineSeason.olive.x;}
  if(matId==${M.FIG}u){return vineSeason.fig.x;}
  if(matId==${M.GRAPE}u){return vineSeason.grape.x;}
  return 1.0;
}
fn vineyardShadowSampleMask(alpha:f32,seed:u32,pixel:vec2f)->u32 {
  let p=vec2u(pixel);
  let r=continuumHash(seed^continuumHash(p.x)^continuumHash(p.y*0x9e3779b9u));
  return select(0u,1u,clamp(alpha,0.0,1.0)>f32(r&65535u)/65536.0);
}
fn vineyardContinuumShadowVarying(s:ContinuumSurface,v:ptr<function,ContinuumShadowVarying>) {
  (*v).seed=continuumHash(s.vertex^(s.record.tag.z*0x9e3779b9u));
  (*v).kept=select(1.0,s.thinned,s.thinned>0.0);
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  if(s.what==CONTINUUM_CLUSTER_ENTRY){
    let isFruit=((s.high>>5u)&1u)!=0u||matId==${M.GRAPE}u||matId==${M.APPLE}u||matId==${M.OLIVE}u||matId==${M.FIG}u;
    if(isFruit&&vineyardShadowFruitSize(matId)<=0.04){
      (*v).position=CONTINUUM_HIDDEN;
    }
    return;
  }
  // Far crown shedding in winter casts thinned twig shadow.
  let on=continuumCrownOn(s.record);
  if(on<0.999){(*v).kept=mix(${CONTINUUM_CROWN_BARE},1.0,on);}
}
fn vineyardContinuumShadowCoverage(v:ContinuumShadowVarying)->u32 {
  if(v.kept>=0.999){return 0xffffffffu;}
  return vineyardShadowSampleMask(v.kept,v.seed,continuumShadowPixel(v.shadowCell));
}
`;
  },
});

// Relightable depth-aware octahedral G-buffer card baker hook (js/continuum-cards.js).
// Supports both leafy summer tiles (spare.w == 0) and bare winter tiles (spare.w == CONTINUUM_CARD_BARE) so deciduous
// vines, apples, and figs shed seamlessly on distant 1-triangle cards while evergreen olives stay in silvery leaf!
const VINEYARD_CONTINUUM_CARD_BAKE = Object.freeze({
  prelude: () => VINEYARD_SEASON_STRUCT_WGSL + vineyardBotanyWGSL(),
  varyings: [['botany', 'vec4f'], ['cardFlags', 'vec2f', true]], // cardFlags: x=species, y=bareAlpha (<0 hide, >0 keep)
  wgsl: () => /* wgsl */`
fn vineyardContinuumCardBakeVarying(s:ContinuumSurface,v:ptr<function,ContinuumCardBakeVarying>) {
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  let species=s.high&15u;
  let isLeaf=((s.high>>4u)&1u)!=0u||vineIsLeafMat(matId);
  let isFruit=((s.high>>5u)&1u)!=0u||vineIsFruitMat(matId);
  let exposure=f32((s.high>>6u)&255u)/255.0;
  let bare=s.record.spare.w==${CONTINUUM_CARD_BARE}u;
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
  let matId=u32(round(v.botany.x));
  let ao=clamp(v.botany.y,0.0,1.0);
  let tone=clamp(v.botany.z,0.0,1.0);
  let exposure=clamp(v.botany.w,0.0,1.0);
  let species=u32(round(v.cardFlags.x));
  let n=normalize(v.normal+vec3f(0.0,1e-6,0.0))*select(-1.0,1.0,front);
  if(v.cardFlags.y< -1e-4){
    // Bare orchard tree twig haze baked into bare card tile.
    return ContinuumCardSample(vineTwigAlbedo(species)*(0.52+0.48*ao),-v.cardFlags.y,n,0.0);
  }
  let alpha=clamp(v.cardFlags.y,0.0,1.0);
  if(alpha<=0.01){
    return ContinuumCardSample(vec3f(0.0),0.0,n,0.0);
  }
  // Bake summer-peak leafy cards with ripe-veraison fruit accents; runtime CONTINUUM_CARD_SEASONAL tints autumn & bare!
  let peakSeason=VineyardSeason(
    vec4f(1.0,0.72,1.0,0.0),
    vec4f(1.0,0.75,1.0,0.0),
    vec4f(1.0,0.60,1.0,0.0),
    vec4f(1.0,0.78,1.0,0.0)
  );
  let bot=vineBotanicalMaterial(matId,ao,tone,exposure,v.local,peakSeason,0.37,front);
  return ContinuumCardSample(bot.albedo,alpha,n,bot.matFlag);
}
`,
});

export const VINEYARD_CONTINUUM_MATERIAL_SPEC = Object.freeze({
  name: 'vineyardContinuum',
  prelude: vineyardContinuumPreludeWGSL,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [
    ['local', 'vec3f'],
    ['botany', 'vec4f'],
    ['season', 'vec4f'],
    ['tint', 'vec3f', true],
    ['seed', 'u32', true],
  ],
  wgsl: () => vineyardContinuumMaterialWGSL(),
  salt: 11,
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
  vineyardPoses[poseAt]=vec4f(skelOffset,-1.0,0.0,${F.STANDING}.0);
  vineyardPoses[poseAt+1u]=vec4f(0.0);
  vineyardPoses[poseAt+2u]=vec4f(0.0);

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
