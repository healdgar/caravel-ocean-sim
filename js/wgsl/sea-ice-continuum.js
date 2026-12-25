// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU compute wave-coupling stand & physical glacial-ice / snow-cap / Beer-Lambert SSS material for the One Continuum
// sea-ice pipeline (AGENTS.md Rules 1, 2 & 3). Strictly TBDR compliant: zero discard, visibility prepass + equal shade,
// underwater waterOptics refraction capture for submerged turquoise keels, and <= 8 storage buffers / <= 16 textures.
import { FRAME_WGSL, ATMO_CORE_WGSL, CASCADES, ENV_MIPS } from './common.js';
import { TIDE_STATE_STUB } from './celestial.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { VESSEL_LIGHTING } from './vessel.js';
import { SHADOW_SAMPLE } from './shadows.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_KIND, CONTINUUM_STRETCHED, CONTINUUM_SEA } from '../continuum-format.js';

// 12 floats (3 vec4f) per sea-ice floe/iceberg seed:
//   p0 = (x, freeboardLift, z, yaw)
//   p1 = (rx, ry, rz, waveCoupling)
//   p2 = (archetype, seed, boundR, massKg)
export const SEA_ICE_SEED_FLOATS = 12;

export const SEA_ICE_STAND_WGSL = FRAME_WGSL + TIDE_STATE_STUB + CONTINUUM_RECORD_WGSL + /* wgsl */`
struct SeaIceSeed { p0:vec4f, p1:vec4f, p2:vec4f };
struct SeaIceParams { hull:vec4f, cfg:vec4f }; // hull=(x,y,z,rad), cfg=(bitcast<f32>(count), shiftX, shiftZ, enabled)

@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var<storage,read> iceSeeds:array<SeaIceSeed>;
@group(0) @binding(2) var<storage,read_write> iceRecords:array<ContinuumRecord>;
@group(0) @binding(3) var<storage,read_write> icePoses:array<vec4f>;
@group(0) @binding(4) var<uniform> iceParams:SeaIceParams;
@group(0) @binding(5) var iceDispTex:texture_2d_array<f32>;
@group(0) @binding(6) var iceSeaSamp:sampler;

fn seaIceDispAt(q:vec2f,skipFine:bool)->vec3f {
  var d=vec3f(0.0);
  let maxC=select(${CASCADES}u,max(1u,${CASCADES}u-1u),skipFine);
  for(var c=0u;c<maxC;c++){
    d+=textureSampleLevel(iceDispTex,iceSeaSamp,q*F.cascInvL[c>>2u][c&3u],i32(c),0.0).xyz;
  }
  return d;
}
fn seaIceWaveY(p:vec2f,skipFine:bool)->f32 {
  var q=p;
  q=p-seaIceDispAt(q,skipFine).xz;
  return seaLevel()+seaIceDispAt(q,skipFine).y;
}
fn seaIceBasisQuat(x:vec3f,y:vec3f,z:vec3f)->vec4f {
  let tr=x.x+y.y+z.z;
  var q:vec4f;
  if(tr>0.0){
    let s=sqrt(tr+1.0)*2.0;
    q=vec4f((y.z-z.y)/s,(z.x-x.z)/s,(x.y-y.x)/s,0.25*s);
  }else if(x.x>y.y&&x.x>z.z){
    let s=sqrt(max(1.0+x.x-y.y-z.z,1e-6))*2.0;
    q=vec4f(0.25*s,(y.x+x.y)/s,(z.x+x.z)/s,(y.z-z.y)/s);
  }else if(y.y>z.z){
    let s=sqrt(max(1.0+y.y-x.x-z.z,1e-6))*2.0;
    q=vec4f((y.x+x.y)/s,0.25*s,(z.y+y.z)/s,(z.x-x.z)/s);
  }else{
    let s=sqrt(max(1.0+z.z-x.x-y.y,1e-6))*2.0;
    q=vec4f((z.x+x.z)/s,(z.y+y.z)/s,0.25*s,(x.y-y.x)/s);
  }
  return normalize(q);
}

@compute @workgroup_size(64) fn seaIceStandCS(@builtin(global_invocation_id) gid:vec3u) {
  let i=gid.x;
  let count=bitcast<u32>(iceParams.cfg.x);
  if(i>=count||i>=arrayLength(&iceRecords)){return;}
  let s=iceSeeds[i];
  let arch=u32(round(s.p2.x));
  let isBerg=arch>=4u;
  let coupling=clamp(s.p1.w,0.05,1.0);
  // Subtle physical ocean-current & katabatic drift + smooth bow deflection for pack-ice floes near the hull.
  let t=F.camPos.w;
  let driftRate=select(0.06,0.012,isBerg)*(0.6+0.8*s.p2.y);
  let windDir=normalize(F.windP[0].xy+vec2f(1e-4,0.0));
  var px=s.p0.x+windDir.x*sin(t*0.025+s.p2.y*6.283)*driftRate*8.0;
  var pz=s.p0.z+windDir.y*cos(t*0.021+s.p2.y*6.283)*driftRate*8.0;
  var yaw=s.p0.w+sin(t*0.06+s.p2.y*12.56)*0.035*coupling;
  if(!isBerg){
    let dx=px-iceParams.hull.x;
    let dz=pz-iceParams.hull.z;
    let d=length(vec2f(dx,dz));
    let floeR=0.5*(s.p1.x+s.p1.z);
    let clearance=iceParams.hull.w+floeR*0.92;
    if(d<clearance&&d>0.05){
      let push=(clearance-d)*0.85;
      px+=(dx/d)*push;
      pz+=(dz/d)*push;
      yaw+=sin(s.p2.y*17.0)*(clearance-d)*0.06;
    }
  }
  // Sample live GPU ocean wave elevation at 3 footprint points for real physical heave, pitch, and roll.
  let worldXZ=vec2f(px+iceParams.cfg.y,pz+iceParams.cfg.z);
  let probeSpan=clamp(0.65*min(s.p1.x,s.p1.z),2.2,22.0);
  let h0=seaIceWaveY(worldXZ,isBerg);
  let hX=seaIceWaveY(worldXZ+vec2f(probeSpan,0.0),isBerg);
  let hZ=seaIceWaveY(worldXZ+vec2f(0.0,probeSpan),isBerg);
  let heave=mix(seaLevel(),(h0+hX+hZ)*0.333333,coupling)+s.p0.y;
  let tiltGain=coupling*select(0.72,0.22,isBerg);
  let sx=clamp((hX-h0)/probeSpan,-0.32,0.32)*tiltGain;
  let sz=clamp((hZ-h0)/probeSpan,-0.32,0.32)*tiltGain;
  let up=normalize(vec3f(-sx,1.0,-sz));
  let fwd0=vec3f(cos(yaw),0.0,sin(yaw));
  let axisZ=normalize(cross(fwd0,up));
  let axisX=normalize(cross(up,axisZ));
  let q=seaIceBasisQuat(axisX,up,axisZ);
  let flags=(arch&65535u)|(${CONTINUUM_KIND.RIGID}u<<CONTINUUM_KIND_SHIFT)|${(CONTINUUM_STRETCHED | CONTINUUM_SEA) >>> 0}u;
  let hashSeed=((i+1u)*0x9e3779b9u)^0x51a7c3d1u;
  icePoses[i]=vec4f(s.p1.x,s.p1.y,s.p1.z,0.0);
  iceRecords[i]=ContinuumRecord(
    vec4f(px,heave,pz,1.0),
    q,
    vec4u(flags,i,hashSeed,0u),
    vec4u(bitcast<u32>(s.p2.y),arch,0u,0u)
  );
}
`;

const seaIceMaterialPreludeWGSL = () => FRAME_WGSL + ATMO_CORE_WGSL + VESSEL_LIGHTING + SHADOW_SAMPLE + /* wgsl */`
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
@group(0) @binding(4) var envCube:texture_cube<f32>;
@group(0) @binding(5) var<storage,read> sunVis:array<f32,4>;
` + SKY_RENDER_FUNCS;

const SEA_ICE_MATERIAL_WGSL = /* wgsl */`
fn seaIceHash3(p:vec3f)->f32 {
  let w=p-256.0*floor(p*(1.0/256.0));
  var q=fract(w*vec3f(0.1031,0.1030,0.0973));
  q+=vec3f(dot(q,q.yxz+vec3f(33.33)));
  return fract((q.x+q.y)*q.z);
}
fn seaIceNoise3(p:vec3f)->f32 {
  let i=floor(p);let f=fract(p);let u=f*f*(3.0-2.0*f);
  let a=mix(seaIceHash3(i),seaIceHash3(i+vec3f(1,0,0)),u.x);
  let b=mix(seaIceHash3(i+vec3f(0,1,0)),seaIceHash3(i+vec3f(1,1,0)),u.x);
  let c=mix(seaIceHash3(i+vec3f(0,0,1)),seaIceHash3(i+vec3f(1,0,1)),u.x);
  let d=mix(seaIceHash3(i+vec3f(0,1,1)),seaIceHash3(i+vec3f(1,1,1)),u.x);
  return mix(mix(a,b,u.y),mix(c,d,u.y),u.z);
}
fn seaIceContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let shade=select(bitcast<f32>(s.word),0.72,s.what==CONTINUUM_SPLAT_ENTRY);
  (*v).iceMeta=vec4f(shade,bitcast<f32>(s.record.spare.x),f32(s.record.spare.y),s.local.y);
  (*v).localPos=s.local;
}
fn seaIceContinuumShade(v:ContinuumVarying,front:bool)->vec4f {
  let dx=dpdx(v.world);let dy=dpdy(v.world);
  let eye=continuumEye();
  let toEye=eye-v.world;
  let camDist=length(toEye);
  let view=toEye/max(camDist,1e-4);
  let plane=cross(dy,dx);
  let faceted=select(normalize(v.normal),normalize(plane)*select(-1.0,1.0,dot(plane,toEye)>=0.0),dot(plane,plane)>1e-16);
  var n=normalize(mix(normalize(v.normal),faceted,0.45));
  let foot=max(length(dx),length(dy));
  let detailFade=1.0-smoothstep(0.10,1.15,foot);

  // Multi-scale glacial cleavage, firn strata, and wind-scoured sastrugi in world coordinates (zero artificial iso-contour loops).
  let seed=v.iceMeta.y;
  let arch=v.iceMeta.z;
  let isBerg=arch>=3.5;
  let pScaled=v.world*select(0.32,0.095,isBerg)+vec3f(seed*17.3,0.0,seed*29.1);
  let nCoarse=seaIceNoise3(pScaled);
  let nMid=seaIceNoise3(pScaled*2.6+vec3f(7.1,13.4,4.8));
  let nFine=seaIceNoise3(pScaled*8.4+vec3f(3.7,19.2,11.5))*detailFade;
  let fbm=nCoarse*0.56+nMid*0.30+nFine*0.14;
  // Horizontal firn/calving ice strata + vertical columnar calving flutes on sheer Antarctic iceberg walls.
  let strata=0.5+0.5*sin(v.world.y*select(2.4,0.92,isBerg)+nCoarse*2.6+nMid*0.9);
  let flute=seaIceNoise3(vec3f(pScaled.x*2.1,pScaled.y*0.32,pScaled.z*2.1)+vec3f(4.2,1.1,9.7));
  let fissure=pow(max(0.0,1.0-abs(flute*2.0-1.0)),5.0)*smoothstep(0.45,0.05,abs(n.y))*0.42;
  // Subtle geometric micro-facet normal perturbation for crisp crystalline ice & sastrugi snow glints.
  let eps=0.09;
  let gX=seaIceNoise3(pScaled*2.8+vec3f(eps,0.0,0.0))-nMid;
  let gY=seaIceNoise3(pScaled*2.8+vec3f(0.0,eps,0.0))-nMid;
  let gZ=seaIceNoise3(pScaled*2.8+vec3f(0.0,0.0,eps))-nMid;
  n=normalize(n+vec3f(gX,gY,gZ)*(select(0.18,0.26,isBerg)*detailFade));

  let aboveWater=v.world.y-seaLevel();
  let skyFace=smoothstep(0.54,0.86,n.y);
  let snowMask=clamp(skyFace*smoothstep(0.03,0.34,aboveWater)*clamp(v.iceMeta.x*1.18+(fbm-0.45)*0.24,0.0,1.0),0.0,1.0);
  let wetCollar=(1.0-smoothstep(-0.12,select(0.42,1.45,isBerg)+nMid*0.22,aboveWater))*smoothstep(-2.4,-0.04,aboveWater);
  let submergedMask=1.0-smoothstep(-0.35,0.08,aboveWater);

  // Physical optical albedos:
  // - Wind-packed Antarctic snow cap (crisp high-albedo crystalline firn with subtle sastrugi relief)
  // - Exposed compressed bubble-free glacial ice (luminous pale blue-white firn grading into deep Weddell cerulean)
  // - Submerged underwater ice keel (rich glowing emerald-turquoise refracted through waterOptics)
  let snowCol=mix(vec3f(0.76,0.82,0.88),vec3f(0.92,0.95,0.98),0.45+0.40*fbm+0.15*nFine);
  let glacialWall=mix(vec3f(0.32,0.58,0.74),vec3f(0.70,0.81,0.89),strata*0.52+flute*0.30+nCoarse*0.18);
  let deepGlacier=vec3f(0.08,0.32,0.50);
  let cliffShadowBand=smoothstep(select(0.35,2.5,isBerg),0.0,aboveWater)*0.42;
  var iceAlb=mix(glacialWall,deepGlacier,clamp(fissure+wetCollar*0.44+cliffShadowBand*(1.0-snowMask),0.0,0.85));
  iceAlb=mix(iceAlb,snowCol,snowMask);
  let keelCol=mix(vec3f(0.04,0.26,0.40),vec3f(0.12,0.46,0.58),0.4+0.6*nCoarse);
  iceAlb=mix(iceAlb,keelCol,submergedMask*0.80);

  let sun=F.sunDir.xyz;
  let nDotL=dot(n,sun);
  let shadowSample=vesselShadow(v.world,faceted);
  let reach=continuumOpticLight(n,sun,v.optics);
  let direct=sunIlluminance()*sunVis[0]*step(0.0,sun.y)*solarShadowVisibility(shadowSample)*clamp(reach.x+reach.y,0.0,1.0);
  let sky=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),${ENV_MIPS - 1}.0).rgb*reach.z;
  let sea=textureSampleLevel(envCube,sampC,normalize(vec3f(n.x,-0.65,n.z)),${ENV_MIPS - 1}.0).rgb*reach.z;

  // Beer-Lambert crystalline glacial subsurface scattering (glowing turquoise-cyan through backlit ice walls & ridges!)
  let backDot=pow(max(dot(-view,sun),0.0),2.4);
  let rimGrazing=pow(1.0-max(dot(n,view),0.0),2.2);
  let iceTrans=(1.0-snowMask*0.78)*(0.42+0.58*backDot+0.38*rimGrazing);
  let sssTint=vec3f(0.14,0.60,0.80)*iceTrans*(0.28+0.42*max(0.0,-nDotL)+0.36*backDot);
  let wrapDiff=max((nDotL+0.26)/1.26,0.0);

  let baseRough=mix(mix(0.32,0.54,nMid),0.78,snowMask);
  let rough=clamp(mix(baseRough,0.09,wetCollar*0.85),0.07,0.88);
  let f0=mix(vec3f(0.018),vec3f(0.026),wetCollar); // ice n=1.309 -> F0=0.018
  let spec=vesselSpecular(n,view,sun,rough,f0)*max(nDotL,0.0);
  let refl=textureSampleLevel(envCube,sampC,reflect(-view,n),rough*${ENV_MIPS - 1}.0).rgb*vesselEnvironment(n,view,rough,f0)*F.windP[1].w;

  let col=iceAlb*(direct*wrapDiff/PI+vesselAmbient(n,sky,sea))+direct*sssTint/PI+direct*spec+refl
    +lunarSurface(n,view,iceAlb,rough,f0,vec3f(sunVis[1])*lunarShadowVisibility(shadowSample))
    +lightningSurface(n,view,iceAlb,rough);
  return vec4f(continuumAir(col,v.world),1.0);
}
`;

export const SEA_ICE_CONTINUUM_MATERIAL_SPEC = Object.freeze({
  name: 'seaIceContinuum',
  prelude: seaIceMaterialPreludeWGSL,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: Object.freeze([['iceMeta', 'vec4f'], ['localPos', 'vec3f']]),
  wgsl: () => SEA_ICE_MATERIAL_WGSL,
  salt: 41,
  cullMode: 'back',
  air: true,
  capture: true,
  visibility: true,
});
