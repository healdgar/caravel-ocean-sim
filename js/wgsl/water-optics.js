// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import { WATER_BIO_OPTICS_STUB } from './celestial.js';

// Shared air/water interface. Pure water + neutral particulates absorb red before green and blue;
// Case-2 coastal CDOM (humic tannins) + phytoplankton add steep blue-peaked absorption so cold
// northern coasts (Maine, Bay of Fundy) and estuaries turn authentic bottle-green / dark slate.
export const WATER_OPTICS=WATER_BIO_OPTICS_STUB+'\n'+/* wgsl */ `
const WATER_REFRACTIVE_INDEX:f32=1.333;
fn waterFresnel(c:f32)->f32 {
  let cosine=clamp(c,0.0,1.0);
  let transmitted=sqrt(max(0.0,1.0-(1.0-cosine*cosine)/(WATER_REFRACTIVE_INDEX*WATER_REFRACTIVE_INDEX)));
  let perpendicular=(cosine-WATER_REFRACTIVE_INDEX*transmitted)/(cosine+WATER_REFRACTIVE_INDEX*transmitted);
  let parallel=(WATER_REFRACTIVE_INDEX*cosine-transmitted)/(WATER_REFRACTIVE_INDEX*cosine+transmitted);
  return clamp(.5*(perpendicular*perpendicular+parallel*parallel),0.0,1.0);
}
fn waterInteriorFresnel(c:f32)->f32 {
  let cosine=clamp(c,0.0,1.0);
  let sineSquared=WATER_REFRACTIVE_INDEX*WATER_REFRACTIVE_INDEX*(1.0-cosine*cosine);
  if(sineSquared>=1.0){return 1.0;}
  let transmitted=sqrt(max(0.0,1.0-sineSquared));
  let perpendicular=(WATER_REFRACTIVE_INDEX*cosine-transmitted)/max(WATER_REFRACTIVE_INDEX*cosine+transmitted,.000001);
  let parallel=(cosine-WATER_REFRACTIVE_INDEX*transmitted)/max(cosine+WATER_REFRACTIVE_INDEX*transmitted,.000001);
  return clamp(.5*(perpendicular*perpendicular+parallel*parallel),0.0,1.0);
}
fn waterExtinctionBio(turbidity:f32,cdom:f32)->vec3f {
  let t=max(turbidity,0.0);
  let c=max(cdom,0.0);
  return vec3f(.20,.065,.035)+t*vec3f(.11,.095,.085)+c*vec3f(.44,.34,1.02);
}
fn waterTransmittanceBio(path:f32,turbidity:f32,cdom:f32)->vec3f {
  return exp(-waterExtinctionBio(turbidity,cdom)*max(path,0.0));
}
fn waterTransmittance(path:f32,turbidity:f32)->vec3f {
  return waterTransmittanceBio(path,turbidity,0.0);
}
fn waterRefract(view:vec3f,normal:vec3f)->vec3f {
  let v=normalize(view);var n=normalize(normal);
  if(dot(n,v)<0.0){n=-n;}
  return normalize(refract(-v,n,1.0/WATER_REFRACTIVE_INDEX));
}
fn waterOpticsCleanTexel(c:vec4f)->vec4f {
  let ok=(c==c)&((bitcast<vec4u>(c)&vec4u(0x7fffffffu))<vec4u(0x7f800000u));
  let safe=select(vec4f(0.0),c,ok);
  return vec4f(clamp(safe.rgb,vec3f(0.0),vec3f(6.0e4)),clamp(safe.a,0.0,6.0e4));
}
`;

export const WATER_SCENE_MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var sceneMipSrc: texture_2d<f32>;
@group(0) @binding(1) var sceneMipDst: texture_storage_2d<rgba16float, write>;
fn waterSceneMipFetch(p: vec2i) -> vec4f {
  let c = textureLoad(sceneMipSrc, p, 0);
  let ok = (c == c) & ((bitcast<vec4u>(c) & vec4u(0x7fffffffu)) < vec4u(0x7f800000u));
  let safe = select(vec4f(0.0), c, ok);
  return clamp(safe, vec4f(0.0), vec4f(6.0e4));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(sceneMipDst);
  if (any(id.xy >= size)) { return; }
  let ext = vec2i(textureDimensions(sceneMipSrc)) - vec2i(1);
  let base = vec2i(id.xy) * 2;
  let v = 0.25 * (
    waterSceneMipFetch(min(base, ext)) +
    waterSceneMipFetch(min(base + vec2i(1, 0), ext)) +
    waterSceneMipFetch(min(base + vec2i(0, 1), ext)) +
    waterSceneMipFetch(min(base + vec2i(1, 1), ext))
  );
  textureStore(sceneMipDst, vec2i(id.xy), v);
}
`;

// Opaque scene radiance and forward camera depth are captured before water.
// Each water fragment traces a refracted ray to that screen-space depth layer.
// This is a bounded screen-space approximation: unavailable/off-screen surfaces
// fade to the ordinary water body, rather than exposing unclipped scene colour.
export const WATER_TRANSMISSION=WATER_OPTICS+/* wgsl */ `
@group(3)@binding(0)var underwaterSource:texture_2d<f32>;
@group(3)@binding(1)var opticsSampler:sampler;
@group(3)@binding(2)var<uniform>optics:vec4f;
fn waterSourceSample(uv:vec2f)->vec4f {
  // Eye depth is metadata: blending it against clear alpha zero invents a
  // shallow object at a deep silhouette's edge. Keep exact nearest depth and
  // filter radiance only where neighboring samples describe the same surface.
  let dimensions=vec2i(textureDimensions(underwaterSource));
  let pixel=clamp(vec2i(floor(uv*vec2f(dimensions))),vec2i(0),dimensions-1);
  let nearest=waterOpticsCleanTexel(textureLoad(underwaterSource,pixel,0));
  if(nearest.a<=0.0){return vec4f(0);}
  let filtered=waterOpticsCleanTexel(textureSampleLevel(underwaterSource,opticsSampler,uv,0.0));
  let continuous=abs(filtered.a-nearest.a)<max(.02,nearest.a*.005);
  return vec4f(select(nearest.rgb,filtered.rgb,continuous),select(nearest.a,filtered.a,continuous));
}
fn waterProject(world:vec3f)->vec2f {
  let clip=F.viewProj*vec4f(world-F.camPos.xyz,1);
  return clip.xy/max(clip.w,.0001)*vec2f(.5,-.5)+.5;
}
fn waterSourcePosition(uv:vec2f,depth:f32)->vec3f {
  let ray=F.camFwd.xyz+(uv.x*2.0-1.0)*F.camRight.xyz+(1.0-uv.y*2.0)*F.camUp.xyz;
  return F.camPos.xyz+ray*(depth/max(dot(ray,normalize(F.camFwd.xyz)),.001));
}
fn waterSourceValid(uv:vec2f,source:vec4f,surface:vec3f,surfaceDepth:f32)->bool {
  // Reverse-Z foreground surfaces must not be pulled into water. Forward-depth
  // alpha is used here so the check stays independent of projection near plane.
  let f16Tol=select(0.0,source.a*0.002,source.a>12.0);
  if(any(uv<=vec2f(0))||any(uv>=vec2f(1))||source.a<=0.001){return false;}
  let pos=waterSourcePosition(uv,source.a);
  if(F.camPos.y>surface.y+.05){
    return pos.y<surface.y+.085+f16Tol*0.4;
  }
  if(source.a<=surfaceDepth+.025-f16Tol){return false;}
  return pos.y<surface.y+.085+f16Tol*0.4;
}
fn waterRayPath(world:vec3f,ray:vec3f,alongForward:f32,surfaceDepth:f32,uv:vec2f,source:vec4f)->f32 {
  if(F.camPos.y>world.y+.05&&ray.y<-0.15){
    let pos=waterSourcePosition(uv,source.a);
    return clamp(max(0.0,world.y-pos.y)/(-ray.y),0.0,500.0);
  }
  return clamp((source.a-surfaceDepth)/alongForward,0.0,500.0);
}
struct WaterSourceHit {source:vec4f,uv:vec2f,path:f32,valid:f32};
fn waterTraceSource(world:vec3f,ray:vec3f,alongForward:f32,surfaceDepth:f32,start:vec2f)->WaterSourceHit {
  var hit:WaterSourceHit;hit.valid=0.0;hit.path=0.0;hit.uv=start;
  hit.source=waterSourceSample(hit.uv);
  if(!waterSourceValid(hit.uv,hit.source,world,surfaceDepth)){return hit;}
  var best=hit;
  best.path=waterRayPath(world,ray,alongForward,surfaceDepth,best.uv,best.source);
  best.valid=1.0;
  for(var refine=0u;refine<2u;refine++){
    hit.path=waterRayPath(world,ray,alongForward,surfaceDepth,hit.uv,hit.source);
    hit.uv=waterProject(world+ray*hit.path);
    hit.source=waterSourceSample(hit.uv);
    if(!waterSourceValid(hit.uv,hit.source,world,surfaceDepth)){
      // Preserve the last valid hit when refining a narrow floating silhouette over deep empty water.
      return best;
    }
    best=hit;
    best.path=waterRayPath(world,ray,alongForward,surfaceDepth,best.uv,best.source);
    best.valid=1.0;
  }
  return best;
}
fn waterTransmission(world:vec3f,normal:vec3f,body:vec3f)->vec3f {
  // This path observes the interface from air. Underwater scene variants use
  // the interior dielectric branch; a crest can still rise above an air eye.
  if(optics.y<.5){return body;}
  let forward=normalize(F.camFwd.xyz);
  let surfaceDepth=dot(world-F.camPos.xyz,forward);
  if(surfaceDepth<=0.0){return body;}
  let view=normalize(F.camPos.xyz-world);
  let ray=waterRefract(view,normal);
  let alongForward=dot(ray,forward);
  if(alongForward<=.001){return body;}
  var hit=waterTraceSource(world,ray,alongForward,surfaceDepth,waterProject(world));
  // An isolated floating body or animal in deep water has no depth outside its silhouette.
  // Probe near-surface distances first so shallow floating bodies refract cleanly over deep water.
  if(hit.valid<.5){
    let distances=array<f32,6>(0.35,0.9,2.0,5.0,14.0,36.0);
    for(var sample=0u;sample<6u;sample++){
      hit=waterTraceSource(world,ray,alongForward,surfaceDepth,waterProject(world+ray*distances[sample]));
      if(hit.valid>.5){break;}
    }
  }
  if(hit.valid<.5){return body;}
  let edge=min(min(hit.uv.x,1.0-hit.uv.x),min(hit.uv.y,1.0-hit.uv.y));
  let available=smoothstep(0.0,.025,edge);
  let transmission=waterTransmittanceBio(hit.path,optics.x,waterBioCdom())*available;
  return mix(body,hit.source.rgb,transmission);
}
`;

// Above-water opaque scene radiance and forward camera depth captured for
// underwater Snell's window transmission (water -> air refraction).
export const WATER_AIR_TRANSMISSION=/* wgsl */ `
@group(3)@binding(4)var aboveWaterSource:texture_2d<f32>;
fn waterAboveSourceSample(uv:vec2f)->vec4f {
  let dimensions=vec2i(textureDimensions(aboveWaterSource));
  let pixel=clamp(vec2i(floor(uv*vec2f(dimensions))),vec2i(0),dimensions-1);
  let nearest=waterOpticsCleanTexel(textureLoad(aboveWaterSource,pixel,0));
  if(nearest.a<=0.0){return vec4f(0);}
  let filtered=waterOpticsCleanTexel(textureSampleLevel(aboveWaterSource,opticsSampler,uv,0.0));
  let continuous=abs(filtered.a-nearest.a)<max(.02,nearest.a*.005);
  return vec4f(select(nearest.rgb,filtered.rgb,continuous),nearest.a);
}
fn waterAboveSourceValid(uv:vec2f,source:vec4f,surface:vec3f,surfaceDepth:f32)->bool {
  if(any(uv<=vec2f(0))||any(uv>=vec2f(1))||source.a<=surfaceDepth-.05){return false;}
  return waterSourcePosition(uv,source.a).y>=surface.y-.035;
}
fn waterTraceAboveSource(world:vec3f,ray:vec3f,alongForward:f32,surfaceDepth:f32,start:vec2f)->WaterSourceHit {
  var hit:WaterSourceHit;hit.valid=0.0;hit.path=0.0;hit.uv=start;
  hit.source=waterAboveSourceSample(hit.uv);
  if(!waterAboveSourceValid(hit.uv,hit.source,world,surfaceDepth)){return hit;}
  for(var refine=0u;refine<2u;refine++){
    hit.path=clamp((hit.source.a-surfaceDepth)/alongForward,0.0,1500.0);
    hit.uv=waterProject(world+ray*hit.path);
    hit.source=waterAboveSourceSample(hit.uv);
    if(!waterAboveSourceValid(hit.uv,hit.source,world,surfaceDepth)){return hit;}
  }
  hit.path=clamp((hit.source.a-surfaceDepth)/alongForward,0.0,1500.0);hit.valid=1.0;return hit;
}
fn waterAirTransmission(world:vec3f,airRay:vec3f,sky:vec3f)->vec3f {
  if(optics.y<.5){return sky;}
  let forward=normalize(F.camFwd.xyz);
  let surfaceDepth=dot(world-F.camPos.xyz,forward);
  if(surfaceDepth<=0.0){return sky;}
  let ray=normalize(airRay);
  let alongForward=dot(ray,forward);
  if(alongForward<=.001){return sky;}
  var hit=waterTraceAboveSource(world,ray,alongForward,surfaceDepth,waterProject(world));
  if(hit.valid<.5){
    let distances=array<f32,4>(2.0,8.0,24.0,72.0);
    for(var sample=0u;sample<4u;sample++){
      hit=waterTraceAboveSource(world,ray,alongForward,surfaceDepth,waterProject(world+ray*distances[sample]));
      if(hit.valid>.5){break;}
    }
  }
  if(hit.valid<.5){return sky;}
  let edge=min(min(hit.uv.x,1.0-hit.uv.x),min(hit.uv.y,1.0-hit.uv.y));
  let available=smoothstep(0.0,.025,edge);
  return mix(sky,hit.source.rgb,available);
}
`;
