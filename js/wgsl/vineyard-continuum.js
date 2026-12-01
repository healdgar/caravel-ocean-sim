// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The vineyards' material in the One Continuum pipeline family (js/wgsl/continuum-cut.js): furrowed gnarled vine bark,
// weathered sun-bleached chestnut trellis stakes, lignified canes, sunlit palmately-lobed grape leaves with warm
// backlit translucency & seasonal Mediterranean phenology, dusty purple wine-grape clusters, 4-tap land shadows,
// subtle wind micro-shimmer on leaf normals, and relightable octahedral G-buffer card baking.
import { FRAME_WGSL, ATMO_CORE_WGSL } from './common.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { VINEYARD_MAT } from '../vineyard-continuum.js';

const vineyardContinuumPreludeWGSL = () => FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + RAIN_SURFACE_WGSL + /* wgsl */`
struct VineyardLand { domain:vec4f };
struct VineyardSeason { state:vec4f }; // x: leafiness [0..1], y: autumnTurn [0..1], z: grapeRipeness [0..1], w: dayOfYear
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

// Shared botanical colour & micro-vein shading used by both live 3D clusters and octahedral G-buffer card baking
// so near 3D vine hedgerows match their distant 1-triangle cards seamlessly.
const VINEYARD_BOTANY_WGSL = /* wgsl */`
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
struct VineyardBotany { albedo:vec3f, roughness:f32, translucency:f32, matFlag:f32 };
fn vineBotanicalMaterial(matId:u32,ao:f32,tone:f32,p:vec3f,leafiness:f32,autumnTurn:f32,grapeRipe:f32,seed:f32)->VineyardBotany {
  var out:VineyardBotany;
  out.roughness=0.82;out.translucency=0.0;out.matFlag=0.0;
  let grain=vineNoise3(p*vec3f(14.0,3.8,14.0));
  let fine=vineNoise3(p*36.0+vec3f(seed*17.3,4.1,9.7));
  if(matId==${VINEYARD_MAT.BARK}u){
    // Deep gnarled reddish-brown Mediterranean grapevine trunk & cordon bark with vertical shreds.
    let shred=0.72+0.52*grain;
    let base=mix(vec3f(0.030,0.020,0.014),vec3f(0.058,0.040,0.026),tone)*shred;
    out.albedo=base*(0.42+0.58*ao);
    out.roughness=0.92;
  }else if(matId==${VINEYARD_MAT.STAKE}u){
    // Weathered split chestnut/oak trellis stake & slender dark rails.
    let fibre=0.78+0.38*grain;
    let base=mix(vec3f(0.068,0.052,0.036),vec3f(0.118,0.094,0.066),tone)*fibre;
    out.albedo=base*(0.48+0.52*ao);
    out.roughness=0.88;
  }else if(matId==${VINEYARD_MAT.CANE}u){
    // Warm olive-tan lignified canes transitioning to deep green shoots in growing season.
    let winterCane=mix(vec3f(0.072,0.048,0.026),vec3f(0.112,0.078,0.040),tone);
    let greenShoot=mix(vec3f(0.032,0.076,0.014),vec3f(0.065,0.132,0.022),tone);
    out.albedo=mix(winterCane,greenShoot,leafiness*0.75)*(0.42+0.58*ao);
    out.roughness=0.76;
  }else if(matId==${VINEYARD_MAT.GRAPE}u){
    // Hanging wine-grape clusters: pale green veraison transitioning to deep dusty purple-indigo with waxy bloom.
    let unripe=vec3f(0.068,0.105,0.024);
    let ripe=mix(vec3f(0.016,0.008,0.030),vec3f(0.034,0.016,0.052),fine);
    out.albedo=mix(unripe,ripe,grapeRipe)*(0.40+0.60*ao);
    out.roughness=mix(0.46,0.32,grapeRipe);
  }else{
    // Rich Mediterranean Vitis vinifera grape leaves: deep saturated emerald core with strong interior shadow
    // contrast, vibrant lush mid-green body, warm yellow-green shoot tips, and autumn gold/russet turn.
    let deepLeaf=vec3f(0.011,0.038,0.005);
    let lushLeaf=vec3f(0.028,0.092,0.011);
    let freshTip=vec3f(0.074,0.165,0.020);
    let summerCol=mix(mix(deepLeaf,lushLeaf,clamp(tone*1.32,0.0,1.0)),freshTip,smoothstep(0.64,1.0,tone));
    let autGold=vec3f(0.26,0.155,0.022);
    let autRusset=vec3f(0.19,0.042,0.016);
    let autumnCol=mix(autGold,autRusset,smoothstep(0.35,0.85,fract(tone*2.7+seed*5.1)));
    let col=mix(summerCol,autumnCol,autumnTurn);
    let vein=0.84+0.30*fine;
    let aoCurve=0.14+0.86*ao*ao;
    out.albedo=col*vein*aoCurve;
    out.roughness=0.52;
    out.translucency=0.32*(1.0-0.35*autumnTurn);
    out.matFlag=1.0;
  }
  return out;
}
`;

const VINEYARD_CONTINUUM_MATERIAL_WGSL = VINEYARD_BOTANY_WGSL + /* wgsl */`
fn vineyardContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  let ao=select(s.optics.x,packed.y,s.what==CONTINUUM_CLUSTER_ENTRY||s.what==CONTINUUM_FAR_ENTRY);
  let tone=packed.z;
  let flex=packed.w;
  (*v).local=s.local;
  (*v).botany=vec4f(f32(matId),ao,tone,flex);
  (*v).seed=bitcast<f32>(s.record.spare.x);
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
  let flex=clamp(v.botany.w,0.0,1.0);
  let leafiness=clamp(vineSeason.state.x,0.0,1.0);
  let autumnTurn=clamp(vineSeason.state.y,0.0,1.0);
  let grapeRipe=clamp(vineSeason.state.z,0.0,1.0);
  let isSplat=v.coverage.x==CONTINUUM_SPLAT_ENTRY;

  var n=normalize(v.normal+vec3f(0.0,1e-6,0.0))*select(select(-1.0,1.0,front),1.0,isSplat);
  // Subtle organic wind-flutter normal shimmer on sun-lit leaves.
  if(matId==${VINEYARD_MAT.LEAF}u&&flex>0.1){
    let wSpd=clamp(F.windP[0].z,0.5,14.0);
    let flutter=sin(F.camPos.w*(2.2+wSpd*0.35)+world.x*2.7+world.z*3.1+v.seed*19.0)*0.07*flex*smoothstep(0.5,6.0,wSpd);
    n=normalize(n+vec3f(flutter,0.0,flutter*0.7));
  }

  let bot=vineBotanicalMaterial(select(matId,${VINEYARD_MAT.LEAF}u,isSplat),ao,tone,v.local,leafiness,autumnTurn,grapeRipe,v.seed);
  var albedo=bot.albedo;
  var rough=bot.roughness;
  // Slightly lighter underside on back-facing grape leaves (pubescent abaxial leaf surface).
  if(matId==${VINEYARD_MAT.LEAF}u&&!front&&!isSplat){
    albedo=mix(albedo,albedo*vec3f(1.16,1.18,1.05)+vec3f(0.014,0.022,0.008),0.42);
  }
  let rained=rainWetSurface(albedo,rough,n,world,worldFoot,select(0.65,0.18,matId==${VINEYARD_MAT.LEAF}u),ao,0.0,0.0);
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
  // Warm sunlit leaf translucency when sunlight shines through the opposite face of a grape leaf.
  let backLit=max(-nl,0.0)*bot.translucency;
  let transCol=albedo*vec3f(1.42,1.68,0.68);
  let direct=(albedo/PI)*sunE*nDotL+transCol*(sunE/PI)*backLit;

  let valleyAO=clamp(1.0+sunlight.b*0.40,0.72,1.12);
  let skyDir=normalize(vec3f(n.x*0.65,max(n.y,0.14),n.z*0.65));
  let skyIrr=textureSampleLevel(envCube,sampC,skyDir,6.0).rgb;
  let groundBounce=soil*(0.38+0.62*max(sunDir.y,0.0))*0.24;
  let hemi=mix(groundBounce,skyIrr,clamp(0.5+0.5*n.y,0.0,1.0));
  let ambient=albedo*hemi*(0.42+0.58*ao)*valleyAO;

  // Crisp waxy leaf specular highlight catching the Mediterranean sun.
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

// Relightable depth-aware octahedral G-buffer card baker hook for vineyards (js/continuum-cards.js).
const VINEYARD_CONTINUUM_CARD_BAKE = Object.freeze({
  prelude: () => VINEYARD_BOTANY_WGSL,
  varyings: [['botany', 'vec4f']],
  wgsl: () => /* wgsl */`
fn vineyardContinuumCardBakeVarying(s:ContinuumSurface,v:ptr<function,ContinuumCardBakeVarying>) {
  let packed=unpack4x8unorm(s.word);
  let matId=u32(round(packed.x*255.0));
  (*v).botany=vec4f(f32(matId),packed.y,packed.z,packed.w);
}
fn vineyardContinuumCardBake(v:ContinuumCardBakeVarying,front:bool)->ContinuumCardSample {
  let matId=u32(round(v.botany.x));
  let ao=clamp(v.botany.y,0.0,1.0);
  let tone=clamp(v.botany.z,0.0,1.0);
  let bot=vineBotanicalMaterial(matId,ao,tone,v.local,1.0,0.0,0.45,0.37);
  var col=bot.albedo;
  if(matId==${VINEYARD_MAT.LEAF}u&&!front){
    col=mix(col,col*vec3f(1.16,1.18,1.05)+vec3f(0.014,0.022,0.008),0.42);
  }
  let n=normalize(v.normal+vec3f(0.0,1e-6,0.0))*select(-1.0,1.0,front);
  return ContinuumCardSample(col,1.0,n,bot.matFlag);
}
`,
});

export const VINEYARD_CONTINUUM_MATERIAL_SPEC = Object.freeze({
  name: 'vineyardContinuum',
  prelude: vineyardContinuumPreludeWGSL,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [['local', 'vec3f'], ['botany', 'vec4f'], ['seed', 'f32', true]],
  wgsl: () => VINEYARD_CONTINUUM_MATERIAL_WGSL,
  salt: 11,
  // 3D grape leaves are visible from both top and underside.
  cullMode: 'none',
  air: true,
  capture: false,
  visibility: true,
  cardBake: VINEYARD_CONTINUUM_CARD_BAKE,
});
