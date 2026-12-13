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
  let detail=vec3f(mix(rawDetail.x,billowCoarse,0.48),mix(rawDetail.y,billowFine,0.42),rawDetail.z);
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
export const CLOUD_SAMPLE = CLOUD_BINDINGS + /* wgsl */ `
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
fn marchCloudsTo(ro:vec3f,rd:vec3f,budget:u32,jitter:f32,sunColor:vec3f,skyColor:vec3f,maxDistance:f32)->CloudRay {
  var out:CloudRay;out.color=vec4f(0);out.distance=0.0;
  if(CF.screen.w<0.5){return out;}
  var hit=cloudInterval(ro,rd);hit.y=min(hit.y,maxDistance);if(hit.y<=hit.x){return out;}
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
  let extent=hit.y-hit.x;var tr=1.0;var color=vec3f(0);var depth=0.0;var weight=0.0;
  let skyDistance=skyAtmo(skyHorizonDir(rd));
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
    let density=cloudDensityAt(p,lod);
    let rho=max(density.r,0.0);
    let alpha=1.0-exp(-rho*step*CF.shape.z);
    if(alpha>0.00001){
      let light=textureSampleLevel(cloudLight,cloudSampler,cloudUV(p),lod);
      let visibility=saturate(light.b);let diffuse=saturate(light.r);let upper=saturate(light.g);let ao=clamp(light.a,0.18,1.0);
      let root=sqrt(visibility);let root4=sqrt(root);
      // 3-octave multiple-scattering energy + Nubis crease/powder sugar darkening.
      let powder=mix(1.0,1.0-0.42*exp(-rho*5.5),powderBack);
      let crease=mix(0.72,1.0,ao);
      let multiSun=(visibility*hg0+root*0.52*hg1+root4*0.26*hg2)*powder*crease;
      let direct=visibility*(0.20+0.80*diffuse);
      let bounce=(0.035+0.18*root4)*(0.25+0.75*upper)*ao;
      let ambient=(0.10+0.19*upper)*ao;
      let silver=silverPhase*root*pow(max(1.0-diffuse,0.0),0.90)*(1.0-smoothstep(0.02,0.20,density.a))*0.28;
      let moonSilver=moonSilverBase*root*pow(max(1.0-diffuse,0.0),0.90)*(1.0-smoothstep(0.02,0.20,density.a));
      let lit=sunColor*((direct*0.62+multiSun*0.42+bounce)*0.20+silver)+lunarCloudLight()*((direct+moonScatter*visibility+bounce)*0.20+moonSilver)+skyColor*(ambient*2.4+0.15);
      let air=exp(-t*(0.009+F.atmo.x*0.003))*(1.0-smoothstep(42.0,64.0,t));
      let radiance=mix(skyDistance,lit,air);
      let contribution=tr*alpha;color+=contribution*radiance;depth+=contribution*t;weight+=contribution;
      tr*=1.0-alpha;
      if(tr<0.008){break;}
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
