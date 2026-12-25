import { CLOUD_MODEL } from './cloud-model.js';

// Joshbrew cached-volume adaptation. Source/license: THIRD_PARTY_NOTICES.md.
const CLOUD_BAKE_UNIFORM = /* wgsl */ `
struct CloudBake { shape:vec4f, sun:vec4f };
@group(0) @binding(0) var<uniform> BAKE:CloudBake;
`;

export const CLOUD_DENSITY = CLOUD_BAKE_UNIFORM + CLOUD_MODEL + /* wgsl */ `
@group(0) @binding(1) var dst:texture_storage_3d<rgba16float,write>;
@compute @workgroup_size(4,4,4)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(dst); if(any(id>=size)){return;}
  if(BAKE.shape.x<=0.001){textureStore(dst,vec3i(id),vec4f(0,0,0,-0.30));return;}
  let uv=(vec3f(id)+0.5)/vec3f(size);
  // Altitude-ramped wind shear bends upper cumulus crowns gracefully while keeping periodic wrap exact.
  let topShear=smoothstep(0.45,0.96,uv.y)*0.34;
  let p=vec3f((uv.x-0.5)*16.0+topShear,uv.y*BAKE.shape.y,(uv.z-0.5)*16.0+topShear*0.55);
  let billowCoarse=cloudWorley3D(p*1.25,20.0);
  let billowFine=cloudWorley3D(p*2.5,40.0);
  let rawDetail=vec3f(cloudNoise(p*4.0,64.0),cloudNoise(p*8.0,128.0),cloudNoise(p*16.0,256.0));
  let detail=vec3f(mix(rawDetail.x,billowCoarse,0.56),mix(rawDetail.y,billowFine,0.50),rawDetail.z);
  let warp=(detail-0.5)*vec3f(0.32,0.24,0.32);
  let q=p+warp;
  let shape=vec4f(mix(cloudNoise(q*0.5,8.0),billowCoarse,0.22),cloudNoise(q,16.0),cloudNoise(q*2.0,32.0),cloudNoise(q*4.0,64.0));
  let distortion=(shape.gba-0.5)*vec3f(0.64,0.36,0.64)+warp;
  let body=roundedCloudBody(p+distortion,shape,detail);
  let fade=smoothstep(0.02,0.13,uv.y)*(1.0-smoothstep(0.97,1.0,uv.y));
  let density=body.xy*1.6*fade;
  textureStore(dst,vec3i(id),vec4f(density,max(density.x,0.0),max(body.z,-0.30)));
}
`;

export const CLOUD_SHADOW_SIZE = 256;

// Periodic 2D sun-space cloud shadow transmittance map (baked only on lightDirty -> 0 ms steady state).
// Writes both the 2D texture (for terrain, city, forest, meadow, herds, inland water & shafts)
// and a 256x256 f32 storage grid (for oceanPipe, staying strictly <= 16 sampled textures).
export const CLOUD_SHADOW = CLOUD_BAKE_UNIFORM + /* wgsl */ `
@group(0) @binding(1) var field:texture_3d<f32>;
@group(0) @binding(2) var fieldSampler:sampler;
@group(0) @binding(3) var dst:texture_storage_2d<rgba16float,write>;
@group(0) @binding(4) var<storage,read_write> dstGrid:array<f32>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(dst);if(any(id.xy>=size)){return;}
  let flat=id.y*size.x+id.x;
  if(BAKE.shape.x<=0.001){textureStore(dst,vec2i(id.xy),vec4f(1.0,0.0,0.0,1.0));dstGrid[flat]=1.0;return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);
  let sun=normalize(BAKE.sun.xyz);
  let elev=max(sun.y,0.08);
  let h=BAKE.shape.y;
  let path=min(h/elev,12.0);
  let step=path/24.0;
  let baseP=vec3f((uv.x-0.5)*16.0,0.0,(uv.y-0.5)*16.0);
  var tau=0.0;
  for(var i=0u;i<24u;i++){
    let p=baseP+sun*((f32(i)+0.5)*step);
    let sy=p.y/h;
    if(sy>1.0){break;}
    let suv=vec3f(p.x/16.0+0.5,sy,p.z/16.0+0.5);
    tau+=textureSampleLevel(field,fieldSampler,suv,0.0).r*step*BAKE.shape.w*4.0;
    if(tau>14.0){break;}
  }
  let tr=exp(-tau);
  textureStore(dst,vec2i(id.xy),vec4f(tr,min(tau,14.0),0.0,1.0));
  dstGrid[flat]=tr;
}
`;

export const CLOUD_LIGHT = CLOUD_BAKE_UNIFORM + /* wgsl */ `
@group(0) @binding(1) var field:texture_3d<f32>;
@group(0) @binding(2) var fieldSampler:sampler;
@group(0) @binding(3) var dst:texture_storage_3d<rgba16float,write>;
fn fieldSample(p:vec3f)->vec4f {
  let uv=vec3f(p.x/16.0+0.5,p.y/BAKE.shape.y,p.z/16.0+0.5);
  if(uv.y<0.0 || uv.y>1.0){return vec4f(0,0,0,-0.30);}
  return textureSampleLevel(field,fieldSampler,uv,0.0);
}
fn safeNormal(v:vec3f)->vec3f {return v*inverseSqrt(max(dot(v,v),1e-12));}
@compute @workgroup_size(4,4,4)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(dst);if(any(id>=size)){return;}
  let uv=(vec3f(id)+0.5)/vec3f(size);
  let p=vec3f((uv.x-0.5)*16.0,uv.y*BAKE.shape.y,(uv.z-0.5)*16.0);
  let spacing=vec3f(16,BAKE.shape.y,16)/vec3f(size);
  let current=fieldSample(p).g;
  let offsets=array<vec3f,6>(vec3f(1,0,0),vec3f(-1,0,0),vec3f(0,1,0),vec3f(0,-1,0),vec3f(0,0,1),vec3f(0,0,-1));
  var neighbors:array<f32,6>;var nearby=current;
  let normalSpacing=spacing*1.5;
  for(var i=0u;i<6u;i++){
    let n=fieldSample(p+offsets[i]*normalSpacing);neighbors[i]=n.a;nearby=max(nearby,n.g);
  }
  let sun=normalize(BAKE.sun.xyz);
  if(nearby<0.0001){textureStore(dst,vec3i(id),vec4f(max(sun.y,0.0),1,1,1));return;}
  let gradient=vec3f(neighbors[0]-neighbors[1],neighbors[2]-neighbors[3],neighbors[4]-neighbors[5])/normalSpacing;
  var normal=safeNormal(-gradient);if(dot(normal,normal)<0.1){normal=vec3f(0,1,0);}
  let reach=min(4.6,max(1.9,BAKE.shape.y*0.85));
  let step=reach/24.0;var opticalDepth=0.0;
  for(var i=0u;i<24u;i++){opticalDepth+=fieldSample(p+sun*((f32(i)+0.5)*step)).g*step*2.4*BAKE.shape.w;}
  let radius=min(BAKE.shape.y*0.12,0.5);var surrounding=0.0;
  for(var i=0u;i<6u;i++){
    let weight=0.15+0.85*max(dot(offsets[i],normal),0.0);
    let near=fieldSample(p+offsets[i]*radius).g;
    let far=fieldSample(p+offsets[i]*radius*2.4).g;
    surrounding+=(max(near-current*0.20,0.0)*0.6+max(far-current*0.10,0.0)*0.4)*weight;
  }
  let ao=clamp(exp(-surrounding*radius*1.5),0.18,1.0);
  textureStore(dst,vec3i(id),vec4f(max(dot(normal,sun),0.0),saturate(normal.y*0.5+0.5),exp(-opticalDepth),ao));
}
`;

export const CLOUD_FIELD_MIPS = /* wgsl */ `
@group(0) @binding(0) var density:texture_3d<f32>;
@group(0) @binding(1) var light:texture_3d<f32>;
@group(0) @binding(2) var densityOut:texture_storage_3d<rgba16float,write>;
@group(0) @binding(3) var lightOut:texture_storage_3d<rgba16float,write>;
@compute @workgroup_size(4,4,4)
fn main(@builtin(global_invocation_id) id:vec3u){
  if(any(id>=textureDimensions(densityOut))){return;}
  var d=vec4f(0);var l=vec4f(0);var bound=0.0;
  for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let p=vec3i(id)*2+vec3i(x,y,z);let v=textureLoad(density,p,0);
    d+=v;l+=textureLoad(light,p,0);bound=max(bound,v.b);
  }}}
  d*=0.125;d.b=bound;
  textureStore(densityOut,vec3i(id),d);textureStore(lightOut,vec3i(id),l*0.125);
}
`;

const CLOUD_FRAME_STRUCT = /* wgsl */ `
struct CloudFrame {
  previousView:mat4x4f,
  previousCamera:vec4f,
  advection:vec4f, // current x/z and previous x/z, kilometres
  shape:vec4f, // base, thickness, density, valid history
  screen:vec4f, // ray target width/height, frame number, active
};
`;

export const CLOUD_BINDINGS = CLOUD_FRAME_STRUCT + /* wgsl */ `
@group(1) @binding(0) var<uniform> CF:CloudFrame;
@group(1) @binding(1) var cloudDensity:texture_3d<f32>;
@group(1) @binding(2) var cloudLight:texture_3d<f32>;
@group(1) @binding(3) var cloudSampler:sampler;
`;

// Single-tap 2D periodic cloud-shadow lookup for terrain, city, forest, meadow, boulders, vineyards, herds, inland water & shafts.
// Uses only 1 sampled 2D texture (saving a texture slot vs the old 2x 3D lookup) with exact wind advection.
export const cloudShadowBindingsAt = (group, cfBinding, mapBinding, samplerBinding) => CLOUD_FRAME_STRUCT + /* wgsl */ `
@group(${group}) @binding(${cfBinding}) var<uniform> CF:CloudFrame;
@group(${group}) @binding(${mapBinding}) var cloudShadowMap:texture_2d<f32>;
@group(${group}) @binding(${samplerBinding}) var cloudShadowSampler:sampler;
fn cloudShadowRawAt(worldKm:vec3f,lightDir:vec3f)->vec2f {
  if(CF.screen.w<0.5||lightDir.y<=0.0){return vec2f(1.0,0.0);}
  let elev=max(lightDir.y,0.08);
  let dz=max(CF.shape.x-worldKm.y,0.0);
  let hitXZ=worldKm.xz+lightDir.xz*(dz/elev);
  let suv=(hitXZ+CF.advection.xy)/16.0+0.5;
  return textureSampleLevel(cloudShadowMap,cloudShadowSampler,suv,0.0).rg;
}
fn cloudShadowAt(worldKm:vec3f,lightDir:vec3f)->f32 {
  return cloudShadowRawAt(worldKm,lightDir).r;
}
`;
export const CLOUD_SHADOW_BINDINGS = cloudShadowBindingsAt(1, 0, 5, 6);

// Storage-buffer bilinear 2D cloud-shadow lookup for oceanPipe (0 extra sampled textures, keeps <= 16 limit).
export const cloudShadowGridWGSL = (group, cfBinding, gridBinding) => /* wgsl */ `
struct OceanCloudFrame {
  previousView:mat4x4f,
  previousCamera:vec4f,
  advection:vec4f,
  shape:vec4f,
  screen:vec4f,
};
@group(${group}) @binding(${cfBinding}) var<uniform> oceanCF:OceanCloudFrame;
@group(${group}) @binding(${gridBinding}) var<storage,read> oceanCloudShadowGrid:array<f32>;
fn oceanCloudShadowAt(worldMeters:vec3f)->f32 {
  if(oceanCF.screen.w<0.5||F.sunDir.y<=0.0){return 1.0;}
  let elev=max(F.sunDir.y,0.08);
  let dz=max(oceanCF.shape.x-worldMeters.y*0.001,0.0);
  let hitXZ=worldMeters.xz*0.001+F.sunDir.xz*(dz/elev);
  let suv=fract((hitXZ+oceanCF.advection.xy)/16.0+0.5);
  let g=suv*${CLOUD_SHADOW_SIZE}.0-0.5;
  let i0=vec2i(floor(g));
  let f=fract(g);
  let m=${CLOUD_SHADOW_SIZE - 1};
  let x0=u32(i0.x&m);let x1=u32((i0.x+1)&m);
  let y0=u32(i0.y&m);let y1=u32((i0.y+1)&m);
  let s00=oceanCloudShadowGrid[y0*${CLOUD_SHADOW_SIZE}u+x0];
  let s10=oceanCloudShadowGrid[y0*${CLOUD_SHADOW_SIZE}u+x1];
  let s01=oceanCloudShadowGrid[y1*${CLOUD_SHADOW_SIZE}u+x0];
  let s11=oceanCloudShadowGrid[y1*${CLOUD_SHADOW_SIZE}u+x1];
  return mix(mix(s00,s10,f.x),mix(s01,s11,f.x),f.y);
}
`;

// Shared by camera rays, reflection rays and sunlight occlusion. No screen-space
// texture is reused for reflections: all three sample the same advected volume.
// CF stays strictly 128 bytes so all shadow/SUN_VIS/woodland bindings stay untouched;
// CM (binding 7, 160 bytes) is statically referenced only by marchCloudsTo (CLOUD_CAMERA_RAYS & ENV_CUBE).
export const CLOUD_SAMPLE = CLOUD_BINDINGS + /* wgsl */ `
struct CloudMacro {
  highLayer: vec4f,   // x = cirrusCover, y = altoCover, z = haloStrength, w = cirrusAltKm
  highWind: vec4f,    // xy = cirrus jet advection km, zw = altocumulus advection km
  front: vec4f,       // xy = unit front normal (into front/storm), z = signed front dist km, w = frontKind (0..3)
  frontShape: vec4f,  // x = frontStrength, y = frontWidthKm, z = altoAltKm, w = macroScale (0=off, 1=natural)
  storm0: vec4f,      // xyz = primary cumulonimbus world center km (x, baseKm, z), w = radiusKm (>0 active)
  storm0Spec: vec4f,  // x = topKm, y = anvilShearX, z = anvilShearZ, w = rainRate
  storm1: vec4f,      // xyz = secondary squall cell world center km, w = radiusKm (>0 active)
  storm1Spec: vec4f,  // x = topKm, y = anvilShearX, z = anvilShearZ, w = rainRate
  optics: vec4f,      // x = internalFlash0, y = internalFlash1, z = rainbowGain, w = sunsetGlowGain
  orog: vec4f,        // xy = island peak world XZ km, z = islandRadiusKm, w = orogStrength
};
@group(1) @binding(7) var<uniform> CM: CloudMacro;

fn cloudRayJitter(pix:vec2u)->f32 {
  var h=(pix.x*0x9e3779b9u)^(pix.y*0x85ebca6bu)^0x68bc21ebu;
  h=(h^(h>>16u))*0x7feb352du;h=(h^(h>>15u))*0x846ca68bu;h=h^(h>>16u);
  return f32(h>>8u)/16777216.0;
}
fn cloudInterval(ro:vec3f,rd:vec3f)->vec2f {
  let origin=ro+vec3f(0,6360,0);
  let top=raySphere(origin,rd,6360.0+CF.shape.x+CF.shape.y);
  var begin=max(top.x,0.0);var end=min(top.y,65.0);
  let bottom=raySphere(origin,rd,6360.0+CF.shape.x);
  if(length(origin)<6360.0+CF.shape.x){begin=max(begin,bottom.y);}
  else if(bottom.x>0.0){end=min(end,bottom.x);}
  let ground=raySphere(origin,rd,6360.0);
  if(ground.x>0.0){end=min(end,ground.x);}
  return vec2f(begin,end);
}
fn cloudUV(p:vec3f)->vec3f {
  // Stable radial altitude avoids subtracting two almost equal large radii.
  let altitude=p.y+dot(p.xz,p.xz)/(sqrt(dot(p.xz,p.xz)+(6360.0+p.y)*(6360.0+p.y))+6360.0+p.y);
  return vec3f((p.x+CF.advection.x)/16.0+0.5,(altitude-CF.shape.x)/CF.shape.y,(p.z+CF.advection.y)/16.0+0.5);
}
fn cloudDensityAt(p:vec3f,lod:f32)->vec4f {
  let uv=cloudUV(p);if(uv.y<0.0 || uv.y>1.0){return vec4f(0);}
  return textureSampleLevel(cloudDensity,cloudSampler,uv,lod);
}
fn volumeSunVisibility(ro:vec3f,rd:vec3f)->f32 {
  if(CF.screen.w<0.5){return 1.0;}
  let hit=cloudInterval(ro,rd);if(hit.y<=hit.x){return 1.0;}
  let step=(hit.y-hit.x)/64.0;var optical=0.0;
  for(var i=0u;i<64u;i++){
    optical+=cloudDensityAt(ro+rd*(hit.x+(f32(i)+0.5)*step),0.0).r*step*CF.shape.z;
    // The solar disc is ~200,000 times brighter than the sky. The camera
    // march's 0.8% residual is invisible in clouds but becomes a false sun.
    // Preserve HDR extinction for both the disc and surface illumination.
    if(optical>20.0){return 0.0;}
  }
  return exp(-optical);
}
// For lighting a surface, which never sees the sun's disc directly: far coarser than the above.
fn volumeSurfaceSunVisibility(ro:vec3f,rd:vec3f)->f32 {
  if(CF.screen.w<0.5){return 1.0;}
  let hit=cloudInterval(ro,rd);if(hit.y<=hit.x){return 1.0;}
  let step=(hit.y-hit.x)/6.0;var optical=0.0;
  for(var i=0u;i<6u;i++){optical+=cloudDensityAt(ro+rd*(hit.x+(f32(i)+0.5)*step),0.0).r*step*CF.shape.z;}
  return exp(-optical);
}
struct CloudRay { color:vec4f, distance:f32 };
fn cloudHG(cosTheta:f32,g:f32)->f32 {
  let g2=g*g;
  return (1.0-g2)/(4.0*3.14159265*pow(max(1.0+g2-2.0*g*cosTheta,1e-4),1.5));
}
fn cloudDualHG(cosTheta:f32,gFwd:f32,gBack:f32,blend:f32)->f32 {
  return mix(cloudHG(cosTheta,gBack),cloudHG(cosTheta,gFwd),blend);
}

// Per-altitude curved-Earth direct sunlight: upper clouds (4.5-13 km) stay bathed in
// Rayleigh+ozone crimson/coral/gold afterglow even when sea level is already past sunset.
fn cloudSunLightAt(pKm:vec3f)->vec3f {
  let gp=pKm+vec3f(0.0,RG,0.0);
  let r=length(gp);
  let localMu=dot(gp,F.sunDir.xyz)/max(r,RG);
  let vis=planetDiskVisibility(r,localMu,SUN_ANG_R);
  if(vis<=1e-4){return vec3f(0.0);}
  return sampleTrans(r,localMu)*F.sunDir.w*vis;
}

fn cloudFbm2(p:vec2f)->f32 {
  var v=0.0;var a=0.5333333;var q=p;
  let m=mat2x2f(0.80,-0.60,0.60,0.80);
  for(var i=0;i<4;i++){
    v+=a*saturate(gnoise(q)*0.95+0.5);
    q=m*q*2.03+vec2f(17.3,31.7);
    a*=0.5;
  }
  return saturate(v);
}

fn cloudStormNoise3(p:vec3f)->f32 {
  let n0=gnoise(p.xz+vec2f(p.y*0.67,-p.y*0.41))*0.5+0.5;
  let n1=gnoise(p.xy*1.15+vec2f(p.z*0.73,13.7))*0.5+0.5;
  let n2=gnoise(p.yz*1.25+vec2f(-p.x*0.61,29.3))*0.5+0.5;
  return (n0+n1+n2)*0.3333333;
}

// Aperiodic mesoscale coverage modulation + signed synoptic front progression + island orography.
// Returns vec4f(lowDensityScale, altoBoost, cirrusBoost, frontalRainRate).
fn cloudMacroMod(pXZ:vec2f,camXZ:vec2f)->vec4f {
  var lowScale=1.0;
  var altoBoost=0.0;
  var cirrusBoost=0.0;
  var frontRain=0.0;
  if(CM.frontShape.w>0.001){
    let advP=pXZ+CF.advection.xy*0.68;
    let mesoA=gnoise(advP*0.029+vec2f(3.7,-5.1))*0.5+0.5;
    let mesoB=gnoise(advP*0.064+vec2f(-11.3,8.4))*0.5+0.5;
    let meso=clamp(0.32+1.14*(mesoA*0.64+mesoB*0.36),0.14,1.45);
    lowScale=mix(1.0,meso,CM.frontShape.w);
  }
  if(CM.orog.z>0.1 && CM.orog.w>0.01){
    let od=length(pXZ-CM.orog.xy)/CM.orog.z;
    lowScale+=exp(-od*od*1.35)*CM.orog.w*0.90;
  }
  let fKind=CM.front.w;
  let fStr=CM.frontShape.x;
  if(fKind>0.5 && fStr>0.005){
    let wKm=max(CM.frontShape.y,6.0);
    // Signed distance along front normal: < 0 = ahead/sunward side, > 0 = inside/stormward side.
    let warp=gnoise((pXZ+CF.advection.xy*0.5)*0.055)*wKm*0.26;
    let s=dot(pXZ-camXZ,CM.front.xy)-CM.front.z+warp;
    if(fKind<1.5){
      // Warm front: wispy mare's-tail cirrus far ahead -> cirrostratus + mackerel altocumulus -> low nimbostratus wall.
      cirrusBoost=smoothstep(-wKm*1.8,-wKm*0.35,s)*fStr*0.85;
      altoBoost=smoothstep(-wKm*1.15,-wKm*0.05,s)*(1.0-0.35*smoothstep(wKm*0.45,wKm*1.25,s))*fStr*0.80;
      let warmLow=mix(0.18,1.55,smoothstep(-wKm*0.20,wKm*0.55,s));
      lowScale=mix(lowScale,warmLow,fStr*0.88);
      frontRain=smoothstep(wKm*0.25,wKm*0.80,s)*fStr*0.55;
    }else if(fKind<2.5){
      // Cold front / squall line: broken cumulus ahead -> abrupt dark squall wall & rain curtain -> clearing behind.
      let squallBand=smoothstep(-wKm*0.22,wKm*0.18,s)*(1.0-0.55*smoothstep(wKm*0.85,wKm*1.55,s));
      let coldLow=mix(0.24,1.65,squallBand);
      lowScale=mix(lowScale,coldLow,fStr*0.92);
      cirrusBoost=smoothstep(-wKm*0.95,wKm*0.25,s)*fStr*0.55;
      altoBoost=smoothstep(-wKm*0.65,wKm*0.10,s)*(1.0-smoothstep(wKm*0.40,wKm*1.1,s))*fStr*0.48;
      frontRain=smoothstep(-wKm*0.05,wKm*0.22,s)*(1.0-smoothstep(wKm*0.72,wKm*1.30,s))*fStr*0.85;
    }else{
      // Post-frontal clearing / sunset rainbow geometry: clear sunward sky -> dramatic receding storm & rain curtain.
      let clearSide=1.0-smoothstep(-wKm*0.35,wKm*0.28,s);
      let stormSide=smoothstep(-wKm*0.15,wKm*0.45,s);
      let postLow=mix(0.10,1.52,stormSide);
      lowScale=mix(lowScale,postLow,fStr*0.92);
      cirrusBoost=(0.35*clearSide+0.60*stormSide)*fStr*0.55;
      altoBoost=(0.40*clearSide+0.55*stormSide)*fStr*0.50;
      frontRain=smoothstep(wKm*0.05,wKm*0.42,s)*(1.0-smoothstep(wKm*1.25,wKm*2.15,s))*fStr*0.92;
    }
  }
  return vec4f(max(lowScale,0.0),saturate(altoBoost),saturate(cirrusBoost),saturate(frontRain));
}

// Single-intersection curved-Earth shell distance (km) from ro along rd to altitude altKm.
fn cloudShellHit(ro:vec3f,rd:vec3f,altKm:f32,maxDist:f32)->f32 {
  if(rd.y<0.002){return -1.0;}
  let origin=ro+vec3f(0.0,RG,0.0);
  let r0=length(origin);
  let rs=RG+altKm;
  let hit=raySphere(origin,rd,rs);
  let t=select(hit.x,hit.y,r0<rs);
  if(t<=0.05 || t>maxDist){return -1.0;}
  return t;
}

// Mid-level altocumulus undulatus ("mackerel sky", ~4.6 km) with gravity-wave ripples and sunset underlighting.
fn evalAltocumulus(ro:vec3f,rd:vec3f,maxDist:f32,cosSun:f32,skyAmb:vec3f,skyDist:vec3f)->CloudRay {
  var out:CloudRay;out.color=vec4f(0.0);out.distance=0.0;
  let baseCov=CM.highLayer.y;
  if(baseCov<=0.003){return out;}
  let altKm=max(CM.frontShape.z,3.2);
  let t=cloudShellHit(ro,rd,altKm,min(maxDist,115.0));
  if(t<0.0){return out;}
  let p=ro+rd*t;
  let mod4=cloudMacroMod(p.xz,ro.xz);
  let fOn=select(0.0,CM.frontShape.x,CM.front.w>0.5);
  let cov=saturate(baseCov*mix(0.65+0.55*mod4.x,0.18+1.55*mod4.y,fOn));
  if(cov<=0.01){return out;}
  let q=p.xz+CM.highWind.zw;
  let wLen=max(length(CM.highWind.zw),1e-4);
  let wDir=select(vec2f(0.8,0.6),CM.highWind.zw/wLen,wLen>1e-3);
  let wPerp=vec2f(-wDir.y,wDir.x);
  // Gravity-wave ripples across wind + small cellular mackerel puffs + mesoscale patches.
  let warp=vec2f(gnoise(q*0.14),gnoise(q*0.14+vec2f(13.1,27.4)))*1.4;
  let qw=q+warp;
  let ripple=0.5+0.5*sin(dot(qw,wPerp)*2.05+cloudFbm2(qw*0.24)*3.6);
  let cells=cloudFbm2(vec2f(dot(qw,wDir)*0.42,dot(qw,wPerp)*0.68));
  let patchMask=smoothstep(0.24,0.74,cloudFbm2(q*0.055+vec2f(5.2,-9.3)));
  let raw=mix(cells,cells*(0.45+0.65*ripple),0.68)*patchMask;
  let thresh=mix(0.68,0.18,cov);
  let d=smoothstep(thresh,thresh+0.30,raw);
  if(d<=0.002){return out;}
  let sunC=cloudSunLightAt(p);
  let hg=min(cloudDualHG(cosSun,0.74,-0.22,0.74)*2.5,2.2);
  let lowSun=smoothstep(0.26,-0.02,F.sunDir.y)*CM.optics.w;
  // Low sun underlights altocumulus bellies intensely in crimson/orange/magenta!
  let edgeTrans=exp(-d*1.35);
  let underlit=(0.45+1.35*lowSun)*(0.40+0.60*edgeTrans);
  let direct=sunC*(0.16*hg+0.24*underlit);
  let moonL=lunarCloudLight()*(0.20+0.25*edgeTrans);
  let lit=direct+moonL+skyAmb*(0.48+0.35*edgeTrans);
  let horizonFade=smoothstep(0.006,0.065,rd.y)*(1.0-smoothstep(68.0,112.0,t));
  let alpha=saturate(d*0.72*horizonFade);
  let air=exp(-t*(0.0052+F.atmo.x*0.0018))*horizonFade;
  let rad=mix(skyDist,lit,saturate(air));
  out.color=vec4f(rad*alpha,alpha);
  out.distance=t;
  return out;
}

// High-altitude ice layer (~9.6 km): jet-sheared cirrus uncinus ("mare's tails"),
// warm-front cirrostratus veil, curved-Earth twilight afterglow, and physical 22-degree ice halo / sun dogs.
fn evalHighCirrus(ro:vec3f,rd:vec3f,maxDist:f32,cosSun:f32,skyAmb:vec3f,skyDist:vec3f)->CloudRay {
  var out:CloudRay;out.color=vec4f(0.0);out.distance=0.0;
  let baseCov=CM.highLayer.x;
  if(baseCov<=0.003){return out;}
  let altKm=max(CM.highLayer.w,7.2);
  let t=cloudShellHit(ro,rd,altKm,min(maxDist,165.0));
  if(t<0.0){return out;}
  let p=ro+rd*t;
  let mod4=cloudMacroMod(p.xz,ro.xz);
  let fOn=select(0.0,CM.frontShape.x,CM.front.w>0.5);
  let cov=saturate(baseCov*mix(0.72+0.42*mod4.x,0.16+1.48*mod4.z,fOn));
  if(cov<=0.008){return out;}
  let q=p.xz+CM.highWind.xy;
  let jLen=max(length(CM.highWind.xy),1e-4);
  let jDir=select(vec2f(0.65,-0.76),CM.highWind.xy/jLen,jLen>1e-3);
  let jPerp=vec2f(-jDir.y,jDir.x);
  // Sweeping curl domain warp creates curved mare's-tail hooks & feathery ice filaments.
  let curl=vec2f(gnoise(q*0.042+vec2f(2.1,9.4)),gnoise(q*0.042+vec2f(-14.7,4.8)))*5.2;
  let qw=q+curl;
  let st=vec2f(dot(qw,jDir)*0.068,dot(qw,jPerp)*0.39);
  let fibA=cloudFbm2(st);
  let fibB=cloudFbm2(st*vec2f(1.85,2.45)+vec2f(7.3,-4.1));
  let streaks=pow(saturate(fibA*1.12-0.30),1.35)*(0.45+0.55*fibB);
  // Warm-front cirrostratus adds a broad thin translucent ice veil that produces 22-deg solar halos.
  let warmVeil=select(0.0,smoothstep(0.24,0.78,cloudFbm2(q*0.028))*0.55,CM.front.w>0.5 && CM.front.w<1.5);
  let patchEnv=smoothstep(0.18,0.72,cloudFbm2(q*0.030+vec2f(-6.4,11.2)));
  let raw=max(streaks*patchEnv,warmVeil*CM.frontShape.x);
  let thresh=mix(0.54,0.08,cov);
  let d=smoothstep(thresh,thresh+0.34,raw);
  if(d<=0.0015){return out;}
  let sunC=cloudSunLightAt(p);
  // Ice crystals have narrow diffraction aureole + clean optical translucency.
  let hg=min(cloudDualHG(cosSun,0.72,-0.15,0.78)*1.9,1.8);
  let twilightBoost=1.0+1.15*smoothstep(0.18,-0.04,F.sunDir.y)*CM.optics.w;
  var lit=sunC*(0.13*hg+0.26*twilightBoost)+lunarCloudLight()*0.18+skyAmb*0.58;
  // Physical 22-degree hexagonal ice-crystal solar halo (minimum-deviation shadow inside 21.7 deg,
  // crisp warm-red inner caustic at 21.75 deg -> pale blue-white outer skirt, plus low-sun parhelia).
  let haloGain=CM.highLayer.z;
  if(haloGain>0.01 && cosSun>0.865 && F.sunDir.y>-0.01){
    let angDeg=acos(clamp(cosSun,-1.0,1.0))*57.2957795;
    // Minimum-deviation shadow inside the 22-deg ring (hexagonal prisms cannot refract into 8..21.5 deg).
    let innerShadow=smoothstep(6.0,12.5,angDeg)*(1.0-smoothstep(20.6,21.8,angDeg));
    lit*=1.0-0.24*haloGain*innerShadow;
    if(angDeg>20.5 && angDeg<29.0){
      let hR=smoothstep(21.15,21.78,angDeg)*exp(-max(angDeg-21.78,0.0)*0.88);
      let hG=smoothstep(21.55,22.14,angDeg)*exp(-max(angDeg-22.14,0.0)*0.84);
      let hB=smoothstep(21.95,22.56,angDeg)*exp(-max(angDeg-22.56,0.0)*0.80);
      var haloCol=vec3f(hR,hG*0.95,hB*0.90)*0.36;
      // Subtle sun dogs (parhelia) flanking low sun at same elevation.
      let lowDog=smoothstep(0.48,0.04,F.sunDir.y)*exp(-abs(rd.y-F.sunDir.y)*22.0);
      haloCol*=1.0+lowDog*1.10;
      lit+=sunC*haloCol*haloGain;
    }
  }
  let horizonFade=smoothstep(0.005,0.055,rd.y)*(1.0-smoothstep(105.0,162.0,t));
  let alpha=saturate(d*0.58*horizonFade);
  let air=exp(-t*(0.0032+F.atmo.x*0.0012))*horizonFade;
  let rad=mix(skyDist,lit,saturate(air));
  out.color=vec4f(rad*alpha,alpha);
  out.distance=t;
  return out;
}

struct StormRay {
  color: vec4f,
  distance: f32,
  rainOD: f32,
  rainDist: f32,
  rainPos: vec3f,
};

// Signed 3D density of a sculpted cumulonimbus supercell (shelf base + boiling updraft tower +
// wind-sheared glaciated anvil + overshooting convective dome). Strictly 0 outside the cloud body!
fn stormCellDensity(p:vec3f,centerXZ:vec2f,baseKm:f32,topKm:f32,radKm:f32,shearXZ:vec2f,detail:bool)->f32 {
  let alt=p.y+dot(p.xz,p.xz)/(sqrt(dot(p.xz,p.xz)+(RG+p.y)*(RG+p.y))+RG+p.y);
  let colH=max(topKm-baseKm,1.0);
  let h=(alt-baseKm)/colH;
  if(h<-0.06 || h>1.12){return 0.0;}
  let lean=shearXZ*pow(saturate(h),1.55);
  let relCol=p.xz-(centerXZ+lean);
  let rCol=length(relCol)/radKm;
  // True signed intersections (min of radial & vertical SDFs) so form is strictly negative in clear air!
  let shelfW=mix(1.18,0.82,smoothstep(-0.04,0.22,h));
  let shelfV=min((h+0.04)*6.5,(0.22-h)*4.5);
  let shelf=min(1.0-rCol/shelfW,shelfV);

  let towerR=mix(0.84,0.52,smoothstep(0.08,0.72,h));
  let towerV=min((h+0.02)*5.5,(0.96-h)*4.0);
  let tower=min(1.0-rCol/towerR,towerV);

  let anvilShift=shearXZ*smoothstep(0.56,0.95,h);
  let relAnvil=p.xz-(centerXZ+anvilShift);
  let anvilRad=radKm*mix(0.95,1.88,smoothstep(0.64,0.92,h));
  let rAnvil=length(relAnvil)/anvilRad;
  let anvilV=min((h-0.66)*5.5,(1.02-h)*6.5);
  let anvil=min(1.0-rAnvil,anvilV);

  let dome=1.0-length(vec3f(relCol/(radKm*0.48),(h-0.96)/0.13));
  let form=max(max(shelf,tower),max(anvil,dome));
  if(form<-0.34){return 0.0;}
  let nCoarse=cloudStormNoise3(p*0.46+vec3f(CF.advection.x*0.35,0.0,CF.advection.y*0.35));
  let billow=1.0-abs(nCoarse*2.0-1.0);
  var sdf=form+(billow-0.46)*0.40;
  if(detail){
    let nFine=cloudStormNoise3(p*1.20+vec3f(3.7,-1.9,6.2));
    let nMicro=cloudStormNoise3(p*2.55+vec3f(-8.4,5.1,2.3));
    let crisp=1.0-abs(nFine*2.0-1.0);
    sdf+=(crisp-0.46)*0.24+(nMicro-0.5)*0.14;
  }
  return smoothstep(0.08,0.44,sdf)*1.95;
}

// Localized 3D volumetric cumulonimbus supercell (0.7 - 13.5 km):
// dark arcus/shelf base -> cauliflower convective updraft tower -> sheared glaciated anvil ->
// 4-step volumetric sun self-shadowing + internal sheet-lightning glow -> hanging translucent rain curtain.
fn marchStormCell(
  ro:vec3f,rd:vec3f,maxDist:f32,stormPos:vec4f,stormSpec:vec4f,flashAmt:f32,
  jitter:f32,cosSun:f32,skyAmb:vec3f,skyDist:vec3f
)->StormRay {
  var out:StormRay;
  out.color=vec4f(0.0);out.distance=0.0;out.rainOD=0.0;out.rainDist=0.0;out.rainPos=vec3f(0.0);
  let radKm=stormPos.w;
  if(radKm<=0.1){return out;}
  let centerXZ=stormPos.xz;
  let baseKm=max(stormPos.y,0.45);
  let topKm=max(stormSpec.x,baseKm+4.0);
  let shearXZ=stormSpec.yz;
  let rainRate=saturate(stormSpec.w);
  // Fast 2D ray-cylinder bounding reject including downwind anvil reach.
  let boundCenter=centerXZ+shearXZ*0.45;
  let boundR=radKm*2.05+length(shearXZ)*0.65;
  let oc=ro.xz-boundCenter;
  let a2=dot(rd.xz,rd.xz);
  var tEnter=0.1;
  var tExit=min(maxDist,82.0);
  if(a2>1e-6){
    let b2=dot(oc,rd.xz);
    let c2=dot(oc,oc)-boundR*boundR;
    let disc=b2*b2-a2*c2;
    if(disc<=0.0){return out;}
    let sq=sqrt(disc);
    tEnter=max(tEnter,(-b2-sq)/a2);
    tExit=min(tExit,(-b2+sq)/a2);
  }else if(dot(oc,oc)>boundR*boundR){
    return out;
  }
  if(tExit<=tEnter){return out;}
  // Refine vertical slab [0.0, topKm + 1.4] on curved Earth.
  let orig=ro+vec3f(0.0,RG,0.0);
  let skyCap=raySphere(orig,rd,RG+topKm+1.4);
  tExit=min(tExit,max(skyCap.y,0.0));
  let groundHit=raySphere(orig,rd,RG);
  if(groundHit.x>0.0){tExit=min(tExit,groundHit.x);}
  if(tExit<=tEnter){return out;}

  // Evaluate per-altitude curved-Earth sun twice (storm base & anvil top) and interpolate vertically!
  let sunBase=cloudSunLightAt(vec3f(centerXZ.x,baseKm,centerXZ.y));
  let sunTop=cloudSunLightAt(vec3f(centerXZ.x+shearXZ.x,topKm,centerXZ.y+shearXZ.y));
  let hg0=min(cloudDualHG(cosSun,0.76,-0.25,0.72)*2.3,2.0);
  let hg1=min(cloudDualHG(cosSun,0.38,-0.14,0.72)*2.0,1.4);
  let steps=28u;
  let dt=(tExit-tEnter)/f32(steps);
  var tr=1.0;
  var col=vec3f(0.0);
  var depthAcc=0.0;var weightAcc=0.0;
  var rainOD=0.0;var rainDistAcc=0.0;var rainPosAcc=vec3f(0.0);
  let colH=max(topKm-baseKm,1.0);
  let sunDir=F.sunDir.xyz;

  for(var i=0u;i<steps;i++){
    let t=tEnter+(f32(i)+jitter)*dt;
    let p=ro+rd*t;
    let alt=p.y+dot(p.xz,p.xz)/(sqrt(dot(p.xz,p.xz)+(RG+p.y)*(RG+p.y))+RG+p.y);
    if(alt<-0.05 || alt>topKm+1.2){continue;}
    let h=(alt-baseKm)/colH;
    // 1) Towering Cumulonimbus body with 4-step volumetric sun self-shadowing!
    if(h>-0.06 && h<1.12){
      let rho=stormCellDensity(p,centerXZ,baseKm,topKm,radKm,shearXZ,true);
      if(rho>0.002){
        let alpha=1.0-exp(-rho*dt*0.92);
        // 4-step optical depth march toward sun for true 3D cauliflower shadows & bright sunlit rims.
        var sunOD=0.0;
        let sStep=radKm*0.34;
        for(var k=0u;k<4u;k++){
          let sd=(f32(k)+0.6)*sStep;
          sunOD+=stormCellDensity(p+sunDir*sd,centerXZ,baseKm,topKm,radKm,shearXZ,false)*sStep*0.68;
        }
        let vis=exp(-sunOD);
        let root=sqrt(vis);
        let root4=sqrt(root);
        let sunC=mix(sunBase,sunTop,saturate(h));
        let multiSun=vis*hg0+root*0.52*hg1+root4*0.22;
        let heightAmb=mix(0.14,0.76,smoothstep(-0.02,0.86,h));
        let underGlow=smoothstep(0.18,-0.02,F.sunDir.y)*CM.optics.w*(1.0-smoothstep(0.0,0.42,h))*root*0.42;
        var lit=sunC*((0.16*vis+0.34*multiSun+underGlow)*0.30)
          +lunarCloudLight()*(0.06+0.24*root)
          +skyAmb*(heightAmb*1.55+0.12);
        // Internal blue-white sheet-lightning flash illuminating the thunderhead core from inside!
        if(flashAmt>0.004){
          let lean=shearXZ*pow(saturate(h),1.55);
          let rCol=length(p.xz-(centerXZ+lean))/radKm;
          let coreD2=rCol*rCol+((h-0.36)*2.2)*((h-0.36)*2.2);
          lit+=vec3f(0.58,0.78,1.0)*flashAmt*6.5*exp(-coreD2*1.45);
        }
        let air=exp(-t*(0.0072+F.atmo.x*0.0022))*(1.0-smoothstep(58.0,80.0,t));
        let rad=mix(skyDist,lit,saturate(air));
        let c=tr*alpha;
        col+=c*rad;depthAcc+=c*t;weightAcc+=c;
        tr*=1.0-alpha;
        if(tr<0.012){break;}
      }
    }
    // 2) Dark hanging rain curtain / virga beneath the storm base down to sea level!
    if(rainRate>0.02 && alt>=0.0 && alt<baseKm+0.28){
      let fallFrac=saturate((baseKm-alt)/max(baseKm,0.4));
      let rainCenter=centerXZ-shearXZ*0.14*fallFrac;
      let rRain=length(p.xz-rainCenter)/(radKm*0.64);
      if(rRain<1.05){
        let radial=(1.0-smoothstep(0.28,1.02,rRain));
        let streak=0.52+0.48*(gnoise(vec2f(dot(p.xz-rainCenter,vec2f(1.8,1.1))*2.2,alt*1.6-F.camPos.w*0.18))*0.5+0.5);
        let vert=1.0-smoothstep(baseKm-0.06,baseKm+0.26,alt);
        let sigmaR=radial*streak*vert*rainRate*0.16;
        let aR=1.0-exp(-sigmaR*dt);
        if(aR>0.0005){
          let rainSun=sunBase*(0.06+0.10*hg0)*saturate(1.0-rainRate*0.45);
          let rainLit=skyAmb*0.24+rainSun+vec3f(0.55,0.72,1.0)*flashAmt*1.2*radial;
          let air=exp(-t*(0.0078+F.atmo.x*0.0024))*(1.0-smoothstep(52.0,76.0,t));
          let rad=mix(skyDist,rainLit,saturate(air));
          let c=tr*aR;
          col+=c*rad;depthAcc+=c*t;weightAcc+=c;
          rainOD+=sigmaR*dt*tr;
          rainDistAcc+=sigmaR*dt*tr*t;
          rainPosAcc+=p*(sigmaR*dt*tr);
          tr*=1.0-aR;
        }
      }
    }
  }
  let op=select(clamp(1.0-tr,0.0,1.0),1.0,tr<0.015);
  out.color=vec4f(col,op);
  out.distance=depthAcc/max(weightAcc,1e-5);
  out.rainOD=rainOD;
  if(rainOD>1e-5){
    out.rainDist=rainDistAcc/rainOD;
    out.rainPos=rainPosAcc/rainOD;
  }
  return out;
}

// Asymmetric Descartes/Airy caustic curve for physical rainbow wavelengths:
// sharp outer cutoff, bright caustic peak, softer inner tail.
fn rainbowBand(angDeg:f32,peakDeg:f32,widthDeg:f32,outerHigh:bool)->f32 {
  let d=select(peakDeg-angDeg,angDeg-peakDeg,outerHigh);
  let outer=smoothstep(-widthDeg*0.72,0.0,d);
  let inner=exp(-max(d,0.0)*max(d,0.0)/(widthDeg*widthDeg*1.45));
  return outer*inner;
}

// Physical primary rainbow (40.6-42.3 deg), supernumerary fringe, secondary rainbow (50.5-53.2 deg, reversed),
// and Alexander's dark band (42.8-49.8 deg). Automatically shifts to a fiery crimson-gold "red sunset rainbow"
// at low solar elevation because incoming sunlight is filtered through curved-Earth sampleTrans(RG+h, localMu)!
fn evalPhysicalRainbow(rd:vec3f,rainPos:vec3f,rainOptical:f32,sunOpen:f32)->vec4f {
  if(CM.optics.z<=0.01 || rainOptical<=0.003 || sunOpen<=0.01 || F.sunDir.y<-0.018){return vec4f(0.0);}
  let cosAnti=dot(rd,-F.sunDir.xyz);
  if(cosAnti<0.55 || cosAnti>0.82){return vec4f(0.0);}
  let angDeg=acos(clamp(cosAnti,-1.0,1.0))*57.2957795;
  let horizonFade=smoothstep(-0.004,0.022,rd.y);
  if(horizonFade<=0.001){return vec4f(0.0);}
  // Solar-disc-convolved (0.53 deg) spectral primary rainbow with smooth CIE ROYGBIV overlap
  // (crimson 42.3 -> orange 41.9 -> gold 41.6 -> green 41.3 -> cyan 40.9 -> indigo 40.5 -> violet 40.1)
  // plus subtle supernumerary wave fringe and brightened interior disc!
  let wR=rainbowBand(angDeg,42.32,0.62,false);
  let wO=rainbowBand(angDeg,41.88,0.60,false);
  let wY=rainbowBand(angDeg,41.55,0.58,false);
  let wG=rainbowBand(angDeg,41.22,0.58,false);
  let wC=rainbowBand(angDeg,40.86,0.58,false);
  let wB=rainbowBand(angDeg,40.52,0.60,false);
  let wV=rainbowBand(angDeg,40.12,0.56,false);
  var bow1=wR*vec3f(1.00,0.14,0.02)+wO*vec3f(0.95,0.46,0.04)+wY*vec3f(0.88,0.82,0.10)
    +wG*vec3f(0.16,0.82,0.22)+wC*vec3f(0.06,0.66,0.84)+wB*vec3f(0.10,0.26,0.92)+wV*vec3f(0.46,0.12,0.72);
  bow1*=0.44;
  let sup1=exp(-pow((angDeg-39.55)/0.38,2.0))*vec3f(0.05,0.09,0.07);
  let insideGlow=smoothstep(42.3,39.5,angDeg)*vec3f(0.036,0.038,0.040);
  bow1+=sup1+insideGlow;
  // Secondary bow (2 internal reflections, reversed ROYGBIV order, wider & softer):
  let sR=rainbowBand(angDeg,50.35,0.92,true);
  let sY=rainbowBand(angDeg,51.20,0.92,true);
  let sG=rainbowBand(angDeg,51.90,0.92,true);
  let sB=rainbowBand(angDeg,52.85,0.94,true);
  let sV=rainbowBand(angDeg,53.45,0.90,true);
  let bow2=(sR*vec3f(1.00,0.22,0.04)+sY*vec3f(0.88,0.76,0.12)+sG*vec3f(0.18,0.78,0.28)
    +sB*vec3f(0.12,0.34,0.88)+sV*vec3f(0.42,0.14,0.68))*0.135;
  // Alexander's dark band (42.8-49.8 deg): zero 1- or 2-bounce rays exit here.
  let alexDark=smoothstep(42.3,44.2,angDeg)*(1.0-smoothstep(48.4,50.4,angDeg));
  let sunAtRain=cloudSunLightAt(rainPos)*sunOpen;
  let rainFactor=saturate(1.0-exp(-rainOptical*2.8));
  let rgb=sunAtRain*(bow1+bow2)*(0.155*rainFactor*horizonFade*CM.optics.z);
  return vec4f(rgb,alexDark*rainFactor*horizonFade);
}

fn marchCloudsTo(ro:vec3f,rd:vec3f,budget:u32,jitter:f32,sunColor:vec3f,skyColor:vec3f,maxDistance:f32)->CloudRay {
  var out:CloudRay;out.color=vec4f(0);out.distance=0.0;
  if(CF.screen.w<0.5){return out;}
  let cosSun=dot(rd,F.sunDir.xyz);
  let phase=saturate(cosSun*0.5+0.5);
  let silverPhase=pow(phase,24.0);
  // Precompute dual-lobe Henyey-Greenstein phase across 3 multiple-scattering octaves (Wrenninge / Schneider).
  let hg0=min(cloudDualHG(cosSun,0.78,-0.28,0.72)*2.6,2.2);
  let hg1=min(cloudDualHG(cosSun,0.42,-0.16,0.72)*2.4,1.6);
  let hg2=min(cloudDualHG(cosSun,0.20,-0.08,0.72)*2.2,1.2);
  let powderBack=saturate(1.0-cosSun);
  let moonDir=lunarDirection();
  let moonPhase=saturate(dot(rd,moonDir)*0.5+0.5);
  let moonScatter=0.10+0.30*pow(moonPhase,4.0);
  let moonSilverBase=pow(moonPhase,24.0)*0.25;
  let skyDistance=skyAtmo(skyHorizonDir(rd));
  let twilightWeight=smoothstep(0.30,-0.04,F.sunDir.y)*CM.optics.w;
  let sunHorizonSky=skyAtmo(normalize(vec3f(F.sunDir.x,0.22,F.sunDir.z)));
  let skyAmb=mix(skyColor,sunHorizonSky,0.38*twilightWeight);

  // Evaluate localized towering cumulonimbus supercells (early-outs in ~6 ALU ops for rays outside the storm cylinder).
  let st0=marchStormCell(ro,rd,maxDistance,CM.storm0,CM.storm0Spec,CM.optics.x,jitter,cosSun,skyAmb,skyDistance);
  let st1=marchStormCell(ro,rd,maxDistance,CM.storm1,CM.storm1Spec,CM.optics.y,jitter,cosSun,skyAmb,skyDistance);
  // Combine up to two storm cells front-to-back by distance.
  var stormCol=vec3f(0.0);var stormAlpha=0.0;var stormDist=1e5;
  var rainOD=st0.rainOD+st1.rainOD;
  var rainPos=select(st1.rainPos,st0.rainPos,st0.rainOD>=st1.rainOD);
  var rainDist=select(st1.rainDist,st0.rainDist,st0.rainOD>=st1.rainOD);
  if(st0.color.a>1e-4 && st1.color.a>1e-4){
    if(st0.distance<=st1.distance){
      stormCol=st0.color.rgb+st1.color.rgb*(1.0-st0.color.a);
      stormAlpha=st0.color.a+st1.color.a*(1.0-st0.color.a);
      stormDist=(st0.distance*st0.color.a+st1.distance*st1.color.a*(1.0-st0.color.a))/max(stormAlpha,1e-4);
    }else{
      stormCol=st1.color.rgb+st0.color.rgb*(1.0-st1.color.a);
      stormAlpha=st1.color.a+st0.color.a*(1.0-st1.color.a);
      stormDist=(st1.distance*st1.color.a+st0.distance*st0.color.a*(1.0-st1.color.a))/max(stormAlpha,1e-4);
    }
  }else if(st0.color.a>1e-4){
    stormCol=st0.color.rgb;stormAlpha=st0.color.a;stormDist=st0.distance;
  }else if(st1.color.a>1e-4){
    stormCol=st1.color.rgb;stormAlpha=st1.color.a;stormDist=st1.distance;
  }

  // March low/mid tiled volumetric cumulus/stratus layer split cleanly around stormDist for exact front-to-back occlusion.
  var hit=cloudInterval(ro,rd);hit.y=min(hit.y,maxDistance);
  var nearTr=1.0;var nearCol=vec3f(0.0);var nearDepth=0.0;var nearWeight=0.0;
  var farTr=1.0;var farCol=vec3f(0.0);var farDepth=0.0;var farWeight=0.0;
  var frontRainOD=0.0;var frontRainDist=0.0;var frontRainPos=vec3f(0.0);
  if(hit.y>hit.x){
    let extent=hit.y-hit.x;
    let midLowP=ro+rd*(hit.x+extent*0.35);
    let lowSunAlt=cloudSunLightAt(midLowP);
    let lowSunCol=mix(sunColor,lowSunAlt,saturate(CM.optics.w));
    let lowUnderBoost=smoothstep(0.20,-0.02,F.sunDir.y)*CM.optics.w;
    for(var i=0u;i<budget;i++){
      // More intervals at entry, expanding towards the horizon. Jitter changes
      // only sample position; it never leaves the first/last interval uncovered.
      let a=f32(i)/f32(budget);let b=f32(i+1u)/f32(budget);
      let start=hit.x+extent*(a*0.3+a*a*0.7);
      let step=extent*((b*0.3+b*b*0.7)-(a*0.3+a*a*0.7));
      let t=start+step*jitter;let p=ro+rd*t;
      let lod=clamp(log2(max(step*0.35/0.125,1.0)),0.0,3.0);
      // Conservative mip-3 max-bound empty-space skip avoids full light fetches in clear sky gaps.
      if(cloudDensityAt(p,3.0).b<0.0004){continue;}
      let mod4=cloudMacroMod(p.xz,ro.xz);
      if(mod4.x<=0.01){continue;}
      let density=cloudDensityAt(p,lod);
      let rho=max(density.r,0.0)*mod4.x;
      let alpha=1.0-exp(-rho*step*CF.shape.z);
      if(alpha>0.00001){
        let light=textureSampleLevel(cloudLight,cloudSampler,cloudUV(p),lod);
        let visibility=saturate(light.b);let diffuse=saturate(light.r);let upper=saturate(light.g);let ao=clamp(light.a,0.18,1.0);
        let root=sqrt(visibility);let root4=sqrt(root);
        // 3-octave multiple-scattering energy + Nubis crease/powder sugar darkening + crisp silver-lining rim & sunset underside glow.
        let powder=mix(1.0,1.0-0.52*exp(-rho*5.8),powderBack);
        let crease=mix(0.64,1.0,ao);
        let multiSun=(visibility*hg0+root*0.54*hg1+root4*0.26*hg2)*powder*crease;
        let direct=visibility*(0.20+0.80*diffuse);
        let underlit=lowUnderBoost*(1.0-upper)*(0.35+0.65*root)*ao*0.62;
        let bounce=(0.035+0.18*root4)*(0.25+0.75*upper)*ao;
        let ambient=(0.095+0.195*upper)*ao;
        let silver=silverPhase*root*pow(max(1.0-diffuse,0.0),0.85)*(1.0-smoothstep(0.02,0.22,density.a))*0.42;
        let moonSilver=moonSilverBase*root*pow(max(1.0-diffuse,0.0),0.90)*(1.0-smoothstep(0.02,0.20,density.a));
        let lit=lowSunCol*((direct*0.62+multiSun*0.42+bounce+underlit)*0.20+silver)+lunarCloudLight()*((direct+moonScatter*visibility+bounce)*0.20+moonSilver)+skyAmb*(ambient*2.4+0.15);
        let air=exp(-t*(0.009+F.atmo.x*0.003))*(1.0-smoothstep(42.0,64.0,t));
        let radiance=mix(skyDistance,lit,air);
        if(t<stormDist){
          let contribution=nearTr*alpha;nearCol+=contribution*radiance;nearDepth+=contribution*t;nearWeight+=contribution;
          nearTr*=1.0-alpha;
          if(nearTr<0.008){break;}
        }else{
          let contribution=farTr*alpha;farCol+=contribution*radiance;farDepth+=contribution*t;farWeight+=contribution;
          farTr*=1.0-alpha;
          if(nearTr*(1.0-stormAlpha)*farTr<0.008){break;}
        }
      }
    }
  }

  // Frontal rain curtain beneath cloudBase (for warm/cold/post-frontal receding rain sheets even outside storm0/1).
  // Allows elevations up to ~58 deg (rd.y < 0.85) so full 42-deg primary + 52-deg secondary sunset rainbows arch cleanly!
  var frontRainCol=vec3f(0.0);var frontRainAlpha=0.0;
  if(CM.front.w>0.5 && CM.frontShape.x>0.05 && rd.y>-0.01 && rd.y<0.85){
    let rainRoofKm=max(CF.shape.x+0.45,select(1.4,2.4,CM.front.w>2.5));
    let rMax=select(min(maxDistance,40.0),min(maxDistance,min(40.0,(rainRoofKm-ro.y)/max(rd.y,0.005))),rd.y>0.005 && ro.y<rainRoofKm);
    let rMin=max(0.35,min(CM.front.z*0.30,6.0));
    if(rMax>rMin+0.25){
      let rMid=mix(rMin,rMax,0.45);
      let pR=ro+rd*rMid;
      let mR=cloudMacroMod(pR.xz,ro.xz);
      // For post-frontal clearing (frontKind == 3), include trailing drizzle/virga near the front edge.
      let edgeShower=select(0.0,smoothstep(-4.0,3.0,dot(pR.xz-ro.xz,CM.front.xy)-CM.front.z)*CM.frontShape.x*0.65,CM.front.w>2.5);
      let rRate=max(mR.w,edgeShower);
      if(rRate>0.03){
        let pathKm=min(rMax-rMin,14.0);
        let streak=0.65+0.35*(gnoise(vec2f(atan2(rd.z,rd.x)*14.0,rd.y*10.0-F.camPos.w*0.12))*0.5+0.5);
        frontRainOD=rRate*pathKm*0.095*streak;
        frontRainDist=rMid;
        frontRainPos=pR;
        // Soft visible silver-violet receding rain veil beneath the cloud deck (stronger at low elevation).
        let veilFade=(1.0-smoothstep(0.18,0.68,rd.y))*smoothstep(-0.008,0.015,rd.y);
        frontRainAlpha=saturate(1.0-exp(-frontRainOD*0.34))*veilFade*0.42;
        let veilSun=cloudSunLightAt(pR)*(0.06+0.10*hg0);
        let veilLit=skyAmb*0.28+veilSun;
        let air=exp(-rMid*(0.008+F.atmo.x*0.0025));
        frontRainCol=mix(skyDistance,veilLit,saturate(air))*frontRainAlpha;
      }
    }
  }

  // Composite front-to-back: nearLow OVER stormCells/frontRain/rainbow OVER farLow OVER midAltocumulus OVER highCirrus.
  var color=nearCol;
  var tr=nearTr;
  var depth=nearDepth;
  var weight=nearWeight;

  // Include local liquid-rain shower (F.reserved.y < 0.5 => rain, never snow!) when sunlight breaks through.
  let isLiquidRain=select(0.0,1.0,F.reserved.y<0.5);
  let localShowerOD=clamp(F.reserved.x,0.0,1.0)*isLiquidRain*0.42*(1.0-smoothstep(0.70,0.88,rd.y));
  let totalRainOD=(rainOD+frontRainOD)*isLiquidRain+localShowerOD;
  var effRainPos=select(frontRainPos,rainPos,rainOD>=frontRainOD);
  var effRainDist=select(frontRainDist,rainDist,rainOD>=frontRainOD);
  if(localShowerOD>rainOD+frontRainOD){
    effRainDist=1.2;
    effRainPos=ro+rd*1.2;
  }
  if(totalRainOD>0.003 && CM.optics.z>0.01){
    // Estimate unobstructed sunlight reaching the rain curtain from the opposite (sunward) side of the front!
    let sunProbeXZ=effRainPos.xz+F.sunDir.xz*12.0;
    let sunSideMacro=cloudMacroMod(sunProbeXZ,ro.xz);
    let sunOpen=clamp(1.22-sunSideMacro.x*0.64,0.14,1.0);
    let bow=evalPhysicalRainbow(rd,effRainPos,totalRainOD,sunOpen);
    // Alexander's dark band slightly dims the receding storm & distant cloud backdrop right between primary & secondary bows.
    stormCol*=1.0-bow.a*0.16;
    frontRainCol*=1.0-bow.a*0.16;
    farCol*=1.0-bow.a*0.16;
    if(stormAlpha>1e-4 && stormDist<=effRainDist){
      let sc=tr;color+=sc*stormCol;depth+=sc*stormAlpha*stormDist;weight+=sc*stormAlpha;tr*=1.0-stormAlpha;
      if(frontRainAlpha>1e-4){color+=tr*frontRainCol;depth+=tr*frontRainAlpha*frontRainDist;weight+=tr*frontRainAlpha;tr*=1.0-frontRainAlpha;frontRainAlpha=0.0;}
      color+=tr*bow.rgb;
      stormAlpha=0.0;
    }else{
      if(frontRainAlpha>1e-4){color+=tr*frontRainCol;depth+=tr*frontRainAlpha*frontRainDist;weight+=tr*frontRainAlpha;tr*=1.0-frontRainAlpha;frontRainAlpha=0.0;}
      color+=tr*bow.rgb;
    }
  }
  if(frontRainAlpha>1e-4){
    color+=tr*frontRainCol;
    depth+=tr*frontRainAlpha*frontRainDist;
    weight+=tr*frontRainAlpha;
    tr*=1.0-frontRainAlpha;
  }
  if(stormAlpha>1e-4){
    let sc=tr;
    color+=sc*stormCol;
    depth+=sc*stormAlpha*stormDist;
    weight+=sc*stormAlpha;
    tr*=1.0-stormAlpha;
  }
  if(farWeight>1e-5){
    let fc=tr;
    color+=fc*farCol;
    depth+=fc*farDepth;
    weight+=fc*farWeight;
    tr*=farTr;
  }

  // Mid-level altocumulus (4.6 km) behind low clouds & storms, in front of high cirrus.
  if(tr>0.015){
    let alto=evalAltocumulus(ro,rd,maxDistance,cosSun,skyAmb,skyDistance);
    if(alto.color.a>1e-4){
      color+=tr*alto.color.rgb;
      depth+=tr*alto.color.a*alto.distance;
      weight+=tr*alto.color.a;
      tr*=1.0-alto.color.a;
    }
  }
  // High-altitude cirrus, cirrostratus & 22-degree ice halo (9.6 km).
  if(tr>0.015){
    let cirrus=evalHighCirrus(ro,rd,maxDistance,cosSun,skyAmb,skyDistance);
    if(cirrus.color.a>1e-4){
      color+=tr*cirrus.color.rgb;
      depth+=tr*cirrus.color.a*cirrus.distance;
      weight+=tr*cirrus.color.a;
      tr*=1.0-cirrus.color.a;
    }
  }

  let opacity=select(clamp(1.0-tr,0.0,1.0),1.0,tr<0.01);
  if(tr<0.01&&weight>1e-5){color/=max(1.0-tr,1e-4);}
  out.color=vec4f(color,opacity);out.distance=depth/max(weight,0.00001);
  return out;
}
fn marchClouds(ro:vec3f,rd:vec3f,budget:u32,jitter:f32,sunColor:vec3f,skyColor:vec3f)->CloudRay {
  return marchCloudsTo(ro,rd,budget,jitter,sunColor,skyColor,65.0);
}
`;

export const CLOUD_CAMERA_RAYS = /* wgsl */ `
@group(0) @binding(4) var colorOut:texture_storage_2d<rgba16float,write>;
@group(0) @binding(5) var depthOut:texture_storage_2d<r32float,write>;
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(colorOut);if(any(id.xy>=size)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);let ndc=uv*vec2f(2,-2)+vec2f(-1,1);
  let rd=normalize(F.camFwd.xyz+ndc.x*F.camRight.xyz+ndc.y*F.camUp.xyz);
  let jitter=fract(cloudRayJitter(id.xy)+f32(u32(CF.screen.z)%64u)*0.61803398875);
  let ro=F.camPos.xyz*0.001;
  let sunCol=sunIlluminance();
  let ray=marchClouds(ro,rd,64u,jitter,sunCol,skyAtmo(vec3f(0,1,0)));
  textureStore(colorOut,vec2i(id.xy),ray.color);textureStore(depthOut,vec2i(id.xy),vec4f(ray.distance));
}
`;

// Half-res foreground depth-occluded volumetric sun shafts marching against both the 2D cloud shadow map
// and the scene's terrain/city/forest solid shadow map, outputting (shaftRGB, linearDistKm) for bilateral upsampling.
export function cloudShaftsWGSL(samples = 4) {
  const depthType = samples === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const depthReadFn = samples === 1
    ? `fn shaftSceneDepth(p:vec2i)->f32 { return textureLoad(sceneDepth,p,0); }`
    : `fn shaftSceneDepth(p:vec2i)->f32 { var d=0.0; for(var s=0;s<${samples};s++){ d=max(d,textureLoad(sceneDepth,p,s)); } return d; }`;
  return /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
@group(0) @binding(4) var sceneDepth:${depthType};
@group(0) @binding(5) var shaftOut:texture_storage_2d<rgba16float,write>;
@group(0) @binding(6) var<uniform> landSH:ShadowFrame;
@group(0) @binding(7) var landSolidShadow:texture_depth_2d;
@group(0) @binding(8) var landShadowCompare:sampler_comparison;
${depthReadFn}
fn shaftHash(pix:vec2u)->f32 {
  var h=(pix.x*0x9e3779b9u)^(pix.y*0x85ebca6bu)^0x68bc21ebu;
  h=(h^(h>>16u))*0x7feb352du;h=(h^(h>>15u))*0x846ca68bu;h=h^(h>>16u);
  return f32(h>>8u)/16777216.0;
}
fn shaftLinearDistKm(depth:f32,rd:vec3f)->f32 {
  if(depth<=0.0){return 18.0;}
  let a=F.viewProj*vec4f(rd,0.0);let b=F.viewProj*vec4f(0.0,0.0,0.0,1.0);
  return clamp(max(0.0,(b.z-depth*b.w)/(depth*a.w-a.z))*0.001,0.0,18.0);
}
fn shaftLandShadow(worldM:vec3f)->f32 {
  if(landSH.origin.w<0.5){return 1.0;}
  let p=landSH.lightView*vec4f(worldM-landSH.origin.xyz,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let fade=smoothstep(0.0,0.06,edge)*step(0.0,p.z)*step(p.z,1.0);
  if(fade<=0.0){return 1.0;}
  let refZ=min(p.z-0.15/max(landSH.sun.w,1.0),0.99999);
  let s=textureSampleCompareLevel(landSolidShadow,landShadowCompare,clamp(uv,vec2f(0.0),vec2f(1.0)),refZ);
  return mix(1.0,s,fade);
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let size=textureDimensions(shaftOut);if(any(id.xy>=size)){return;}
  let fullSize=textureDimensions(sceneDepth);
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);let ndc=uv*vec2f(2.0,-2.0)+vec2f(-1.0,1.0);
  let rd=normalize(F.camFwd.xyz+ndc.x*F.camRight.xyz+ndc.y*F.camUp.xyz);
  let fullPix=min(vec2u(uv*vec2f(fullSize)),fullSize-vec2u(1u));
  let distKm=shaftLinearDistKm(shaftSceneDepth(vec2i(fullPix)),rd);
  let cosSun=dot(rd,F.sunDir.xyz);
  let sunCone=smoothstep(0.0,0.35,cosSun);
  if(CF.screen.w<0.5||F.sunDir.y<0.025||sunCone<=0.0){
    textureStore(shaftOut,vec2i(id.xy),vec4f(0.0,0.0,0.0,distKm));
    return;
  }
  let ro=F.camPos.xyz*0.001;
  var limit=min(distKm,14.0);
  if(rd.y>0.01&&ro.y<CF.shape.x){limit=min(limit,(CF.shape.x-ro.y)/rd.y);}
  if(rd.y< -0.001){limit=min(limit,max(ro.y+0.02,0.02)/(-rd.y));}
  if(limit<=0.03){
    textureStore(shaftOut,vec2i(id.xy),vec4f(0.0,0.0,0.0,distKm));
    return;
  }
  let jitter=fract(52.9829189*fract(dot(vec2f(id.xy),vec2f(0.06711056,0.00583715))));
  let phase=sunCone*(0.14+1.65*pow(saturate(cosSun),5.0));
  let lowSun=smoothstep(0.025,0.14,F.sunDir.y)*(1.0-0.55*smoothstep(0.32,0.82,F.sunDir.y));
  let hazeGain=(0.0024+F.atmo.x*0.0014)*lowSun*phase;
  var shaft=0.0;var weightSum=0.0;var minVis=1.0;var maxVis=0.0;
  let steps=16u;
  for(var i=0u;i<steps;i++){
    let a=f32(i)/f32(steps);let b=f32(i+1u)/f32(steps);
    let s0=0.02+(limit-0.02)*(a*a);let s1=0.02+(limit-0.02)*(b*b);
    let ds=s1-s0;let t=s0+ds*jitter;
    let p=ro+rd*t;
    var sunVis=cloudShadowAt(p,F.sunDir.xyz);
    if(t<0.32){sunVis*=solarShadowVisibility(vec3f(shaftLandShadow(p*1000.0))).x;}
    let groundFade=smoothstep(-0.02,0.04,p.y);
    let altW=exp(-max(p.y,0.0)*0.65)*exp(-t*0.11)*groundFade*ds;
    shaft+=sunVis*altW;
    weightSum+=altW;
    minVis=min(minVis,sunVis);
    maxVis=max(maxVis,sunVis);
  }
  let avgVis=shaft/max(weightSum,1e-4);
  let variation=clamp(maxVis-minVis,0.0,1.0);
  let contrast=smoothstep(0.03,0.24,avgVis)*clamp(1.0-0.84*smoothstep(0.84,0.99,avgVis)+variation*0.55,0.0,1.0);
  let rgb=sunIlluminance()*(shaft*hazeGain*contrast);
  textureStore(shaftOut,vec2i(id.xy),vec4f(clamp(rgb,vec3f(0.0),vec3f(4.0)),distKm));
}
`;
}

// 4-tap log-depth bilateral upsample pass that additively composites half-res sun shafts onto hdrView
// without bleeding across sharp foreground silhouettes (cliffs, roofs, masts, trees).
export function cloudShaftsCompositeWGSL(samples = 4) {
  const depthType = samples === 1 ? 'texture_depth_2d' : 'texture_depth_multisampled_2d';
  const depthReadFn = samples === 1
    ? `fn compSceneDepth(p:vec2i)->f32 { return textureLoad(sceneDepth,p,0); }`
    : `fn compSceneDepth(p:vec2i)->f32 { var d=0.0; for(var s=0;s<${samples};s++){ d=max(d,textureLoad(sceneDepth,p,s)); } return d; }`;
  return /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var shaftTex:texture_2d<f32>;
@group(0) @binding(2) var sceneDepth:${depthType};
${depthReadFn}
struct ShaftVO { @builtin(position) pos:vec4f, @location(0) ndc:vec2f };
@vertex fn vs(@builtin(vertex_index) i:u32)->ShaftVO {
  let p=vec2f(f32((i<<1u)&2u),f32(i&2u))*2.0-1.0;
  return ShaftVO(vec4f(p,0.0,1.0),p);
}
fn compLinearDistKm(depth:f32,rd:vec3f)->f32 {
  if(depth<=0.0){return 18.0;}
  let a=F.viewProj*vec4f(rd,0.0);let b=F.viewProj*vec4f(0.0,0.0,0.0,1.0);
  return clamp(max(0.0,(b.z-depth*b.w)/(depth*a.w-a.z))*0.001,0.0,18.0);
}
@fragment fn fs(in:ShaftVO)->@location(0) vec4f {
  let fullPix=vec2i(in.pos.xy);
  let rd=normalize(F.camFwd.xyz+in.ndc.x*F.camRight.xyz+in.ndc.y*F.camUp.xyz);
  let distKm=compLinearDistKm(compSceneDepth(fullPix),rd);
  let logD=log(max(distKm,0.005));
  let dim=vec2i(textureDimensions(shaftTex));
  let uv=in.pos.xy*F.screen.zw;
  let pos=uv*vec2f(dim)-0.5;
  let i0=vec2i(floor(pos));
  let f=fract(pos);
  let maxC=dim-vec2i(1);
  let t00=textureLoad(shaftTex,clamp(i0,vec2i(0),maxC),0);
  let t10=textureLoad(shaftTex,clamp(i0+vec2i(1,0),vec2i(0),maxC),0);
  let t01=textureLoad(shaftTex,clamp(i0+vec2i(0,1),vec2i(0),maxC),0);
  let t11=textureLoad(shaftTex,clamp(i0+vec2i(1,1),vec2i(0),maxC),0);
  let w00=(1.0-f.x)*(1.0-f.y)*exp(-abs(logD-log(max(t00.a,0.005)))*8.0);
  let w10=f.x*(1.0-f.y)*exp(-abs(logD-log(max(t10.a,0.005)))*8.0);
  let w01=(1.0-f.x)*f.y*exp(-abs(logD-log(max(t01.a,0.005)))*8.0);
  let w11=f.x*f.y*exp(-abs(logD-log(max(t11.a,0.005)))*8.0);
  let wSum=w00+w10+w01+w11;
  var col=vec3f(0.0);
  if(wSum>1e-4){
    col=(t00.rgb*w00+t10.rgb*w10+t01.rgb*w01+t11.rgb*w11)/wSum;
  }
  return vec4f(col,0.0);
}
`;
}

export const CLOUD_RESOLVE = /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var rawColor:texture_2d<f32>;
@group(0) @binding(2) var currentDepth:texture_2d<f32>;
@group(0) @binding(3) var history:texture_2d<f32>;
@group(0) @binding(4) var historyDepth:texture_2d<f32>;
@group(0) @binding(5) var linearSampler:sampler;
@group(0) @binding(6) var resolved:texture_storage_2d<rgba16float,write>;
fn cloudClean4(v:vec4f)->vec4f {
  let bad=(v!=v)|((bitcast<vec4u>(v)&vec4u(0x7fffffffu))>=vec4u(0x7f800000u));
  let safe=select(v,vec4f(0.0),bad);
  return vec4f(clamp(safe.rgb,vec3f(0.0),vec3f(6.0e4)),clamp(safe.a,0.0,1.0));
}
fn cloudScalarFinite(x:f32)->bool {
  return (x==x)&&!(x!=x)&&((bitcast<u32>(x)&0x7fffffffu)<0x7f800000u);
}
// 5-tap Jimenez Catmull-Rom bicubic filter preserves crisp billowing cloud edges during temporal reprojection.
fn cloudSampleCatmullRom(tex:texture_2d<f32>,samp:sampler,uv:vec2f,texSize:vec2f)->vec4f {
  let pos=uv*texSize;
  let tc1=floor(pos-0.5)+0.5;
  let f=pos-tc1;
  let f2=f*f;let f3=f2*f;
  let w0=f2-0.5*(f3+f);
  let w1=1.5*f3-2.5*f2+1.0;
  let w3=0.5*(f3-f2);
  let w2=1.0-w0-w1-w3;
  let w12=w1+w2;
  let inv=1.0/texSize;
  let tc0=(tc1-1.0)*inv;
  let tc3=(tc1+2.0)*inv;
  let tc12=(tc1+w2/max(w12,vec2f(1e-5)))*inv;
  let c0=textureSampleLevel(tex,samp,vec2f(tc12.x,tc0.y),0.0)*(w12.x*w0.y);
  let c1=textureSampleLevel(tex,samp,vec2f(tc0.x,tc12.y),0.0)*(w0.x*w12.y);
  let c2=textureSampleLevel(tex,samp,vec2f(tc12.x,tc12.y),0.0)*(w12.x*w12.y);
  let c3=textureSampleLevel(tex,samp,vec2f(tc3.x,tc12.y),0.0)*(w3.x*w12.y);
  let c4=textureSampleLevel(tex,samp,vec2f(tc12.x,tc3.y),0.0)*(w12.x*w3.y);
  let wSum=w12.x*w0.y+w0.x*w12.y+w12.x*w12.y+w3.x*w12.y+w12.x*w3.y;
  return (c0+c1+c2+c3+c4)/max(wSum,1e-5);
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id:vec3u){
  let size=vec2i(textureDimensions(resolved));let p=vec2i(id.xy);if(any(p>=size)){return;}
  let current=cloudClean4(textureLoad(rawColor,p,0));
  let rawDist=textureLoad(currentDepth,p,0).r;
  let distance=select(0.0,rawDist,cloudScalarFinite(rawDist));
  var result=current;
  if(CF.shape.w>0.5 && current.a>0.0001 && distance>0.0){
    let uv=(vec2f(p)+0.5)/vec2f(size);let ndc=uv*vec2f(2,-2)+vec2f(-1,1);
    let dir=normalize(F.camFwd.xyz+ndc.x*F.camRight.xyz+ndc.y*F.camUp.xyz);
    let shift=(CF.advection.xy-CF.advection.zw)*1000.0;
    let world=F.camPos.xyz+dir*distance*1000.0+vec3f(shift.x,0,shift.y);
    let previous=CF.previousView*vec4f(world-CF.previousCamera.xyz,1.0);
    let at=previous.xy/max(previous.w,0.0001)*vec2f(0.5,-0.5)+0.5;
    if(previous.w>0.0 && all(at>vec2f(0)) && all(at<vec2f(1))){
      let previousDepth=textureLoad(historyDepth,clamp(vec2i(at*vec2f(size)),vec2i(0),size-1),0).r;
      let rawOld=cloudSampleCatmullRom(history,linearSampler,at,vec2f(size));
      let historyFinite=!(any(rawOld!=rawOld)||!(previousDepth==previousDepth))&&cloudScalarFinite(previousDepth)&&all((bitcast<vec4u>(rawOld)&vec4u(0x7fffffffu))<vec4u(0x7f800000u));
      let expected=length(world-CF.previousCamera.xyz)*0.001;
      if(historyFinite && abs(previousDepth-expected)<max(0.35,distance*0.15)){
        var lo=current;var hi=current;
        for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
          let c=cloudClean4(textureLoad(rawColor,clamp(p+vec2i(x,y),vec2i(0),size-1),0));lo=min(lo,c);hi=max(hi,c);
        }}
        let old=clamp(rawOld,lo,hi);
        let confidence=0.86*(1.0-saturate(abs(old.a-current.a)*2.0));
        result=mix(current,old,confidence);
      }
    }
  }
  result=cloudClean4(result);
  if(any(result!=result)){result=vec4f(0.0);}
  textureStore(resolved,p,result);
}
`;
