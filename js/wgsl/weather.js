import { FRAME_WGSL, ATMO_CORE_WGSL } from './common.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { HULL_PROFILE } from './hull.js';
import { INTERACTION_TYPES } from './interaction.js';
import { QUARTERDECK_START, QUARTERDECK_HEIGHT } from '../hull.js';

export const WEATHER_RENDER=FRAME_WGSL+ATMO_CORE_WGSL+HULL_PROFILE+INTERACTION_TYPES+/* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
struct Weather {drift:vec4f,strike:vec4f,phase:vec4f};
struct RainShelter {originSpan:vec4f,range:vec4f};
@group(0) @binding(4) var<uniform> W:Weather;
@group(0) @binding(5) var<uniform> H:InteractionHull;
@group(0) @binding(6) var shelterDepth:texture_depth_2d;
@group(0) @binding(7) var<uniform> S:RainShelter;
`+SKY_RENDER_FUNCS+/* wgsl */ `
fn weatherHash(i:u32)->f32 {
  var h=i*747796405u+2891336453u;h=((h>>((h>>28u)+4u))^h)*277803737u;
  return f32((h>>22u)^h)/4294967296.0;
}
fn weatherCorner(i:u32)->vec2f {
  return array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1))[i];
}
struct WeatherVertex {@builtin(position) position:vec4f,@location(0) uv:vec2f,@location(1) color:vec4f};
@vertex fn rainVS(@builtin(vertex_index) vertex:u32,@builtin(instance_index) id:u32)->WeatherVertex {
  let seed=vec3f(weatherHash(id*3u),weatherHash(id*3u+1u),weatherHash(id*3u+2u));
  let snow=F.reserved.y>.5 && F.reserved.y<1.5;
  let sleet=F.reserved.y>=1.5 && F.reserved.y<=2.5;
  let hail=F.reserved.y>2.5;
  let pellet=snow||sleet||hail;
  let fallSpeed=select(select(select(11.0,8.5,sleet),15.0,hail),1.3,snow);
  let velocity=vec3f(W.drift.z*.7,-fallSpeed,W.drift.w*.7);
  let time=select(F.reserved.w,W.phase.w,W.phase.z>.5);
  let driftXZ=select(W.drift.xy*.7,W.drift.xy,W.phase.z>.5);
  let fallY=select(velocity.y*F.reserved.w,W.phase.y,W.phase.z>.5);
  let fall=vec3f(driftXZ.x,fallY,driftXZ.y);
  // Two concentric GPU-wrapped volumes within the same particle budget:
  // dense near streaks (16 m cube) + mid-field rain curtain (64x32x64 m).
  let nearLayer=(id&1u)==0u;
  let span=select(vec3f(64.0,32.0,64.0),vec3f(16.0,16.0,16.0),nearLayer);
  var p=F.camPos.xyz+(fract((seed*span+fall-F.camPos.xyz)/span+.5)-.5)*span;
  if(snow){p.x+=sin(time*1.8+seed.z*90.0)*.35;p.z+=cos(time*1.3+seed.x*90.0)*.35;}
  let delta=p-F.camPos.xyz;let distance=length(delta);
  let corner=weatherCorner(vertex);
  let right=normalize(F.camRight.xyz);let up=normalize(F.camUp.xyz);
  let axis=normalize(velocity);
  let viewDir=normalize(-delta/max(distance,1e-4));
  let crossAxis=cross(axis,viewDir);
  let sinAng=length(crossAxis);
  let side=select(right,crossAxis/max(sinAng,1e-4),sinAng>.01);
  // Full pixel size at distance uses 2.0 * tan(fov/2) / height (matching rain-surface & spindrift).
  let pixel=2.0*distance*length(F.camUp.xyz)*F.screen.w;
  let physW=select(select(select(.0022,.008,sleet),.014,hail),.024,snow);
  let width=max(physW,pixel*.72);
  // Energy-conserving coverage attenuation when distant streaks are clamped to minimum pixel width.
  let cov=sqrt(clamp(physW/max(width,1e-5),0.24,1.0));
  let rawHalfLen=select(select(select(.22+seed.y*.20,width*1.25,sleet),max(.016,pixel*.80),hail),max(.024,pixel*.85),snow);
  let streakLen=mix(width*1.25,rawHalfLen,smoothstep(.02,.28,sinAng));
  var halfLength=select(streakLen,rawHalfLen,pellet);
  let across=select(side,right,pellet);let along=select(axis,up,pellet);
  let distFade=select(
    smoothstep(4.5,8.5,distance)*(1.0-smoothstep(18.0,31.0,distance)),
    smoothstep(.70,1.55,distance)*(1.0-smoothstep(5.5,8.0,distance)),
    nearLayer);
  var alpha=(.20+seed.z*.22)*distFade*cov;
  // Clip drops below sea level (y < 0).
  alpha*=smoothstep(0.0,0.30,p.y);
  // Clip precipitation beneath building roofs, eaves, porticos, well roofs, bridges, and market stall canopies
  // via the GPU orthographic top-down roof-shelter depth map (AGENTS.md rules 1-2: zero CPU loops, zero discard).
  if(S.originSpan.w>.5 && alpha>.001){
    let sDim=vec2i(textureDimensions(shelterDepth));
    let invSpan=S.originSpan.z;
    let uv0=(p.xz-S.originSpan.xy)*invSpan+0.5;
    if(all(uv0>=vec2f(0.0)) && all(uv0<vec2f(1.0))){
      let c0=clamp(vec2i(uv0*vec2f(sDim)),vec2i(0),sDim-vec2i(1));
      var dMin=textureLoad(shelterDepth,c0,0);
      // Also test upwind along the falling drop trajectory so wind-driven rain never cuts through thin canopies or tall eaves.
      let uvUp1=(p.xz-velocity.xz*0.14-S.originSpan.xy)*invSpan+0.5;
      if(all(uvUp1>=vec2f(0.0)) && all(uvUp1<vec2f(1.0))){
        let cUp1=clamp(vec2i(uvUp1*vec2f(sDim)),vec2i(0),sDim-vec2i(1));
        dMin=min(dMin,textureLoad(shelterDepth,cUp1,0));
      }
      let uvUp2=(p.xz-velocity.xz*0.34-S.originSpan.xy)*invSpan+0.5;
      if(all(uvUp2>=vec2f(0.0)) && all(uvUp2<vec2f(1.0))){
        let cUp2=clamp(vec2i(uvUp2*vec2f(sDim)),vec2i(0),sDim-vec2i(1));
        dMin=min(dMin,textureLoad(shelterDepth,cUp2,0));
      }
      if(dMin<0.9995){
        let roofY=S.range.x-dMin*S.range.y;
        if(p.y<roofY+0.08){
          alpha=0.0;
        }else if(!pellet && p.y-halfLength<roofY){
          halfLength=max(0.02,p.y-roofY);
        }
      }
    }
  }
  // Do not spawn precipitation inside the cabin, hull, or below a solid deck.
  let q=p-H.origin.xyz;
  let local=vec3f(dot(q,H.right.xyz)/(H.size.x/3.6),dot(q,H.up.xyz)/shipY(H.right.w),-dot(q,H.forward.xyz)/(H.size.y/12.0));
  let floor=modelVesselDeck(local.z,H.rig.w);
  if(H.rig.z>.5 && local.z> -6.3 && local.z<5.6 && abs(local.x)<modelHullWidth(local.z,modelHullDeck(local.z,H.rig.w),H.rig.w) && local.y<floor+0.06){alpha=0.0;}
  var out:WeatherVertex;
  if(alpha<=.001){
    out.position=vec4f(2.0,2.0,2.0,1.0);out.uv=vec2f(0.0);out.color=vec4f(0.0);return out;
  }
  out.position=F.viewProj*vec4f(delta+across*corner.x*width+along*corner.y*halfLength,1);
  out.uv=corner;
  let rainAmt=clamp(F.reserved.x,0.0,1.0);
  let sunScatter=sunIlluminance()*step(0.0,F.sunDir.y)*(.03+.12*pow(max(dot(-viewDir,F.sunDir.xyz),0.0),4.0))*mix(1.0,.25,rainAmt);
  let ambient=overcastZenith(rainAmt)*.85+sunScatter+select(vec3f(.04,.05,.06),vec3f(0),celestialEnabled())+lunarIlluminance()*.05+lightningLight()*.55;
  out.color=vec4f(ambient,alpha);return out;
}
@fragment fn rainFS(v:WeatherVertex)->@location(0) vec4f {
  let round=F.reserved.y>.5;
  let streak=exp(-v.uv.x*v.uv.x*3.6)*(1.0-smoothstep(.55,1.0,abs(v.uv.y)));
  let disc=1.0-smoothstep(.15,1.0,dot(v.uv,v.uv));
  let edge=select(streak,disc,round);
  let a=v.color.a*edge;return vec4f(v.color.rgb*a,a);
}

fn boltPoint(t:f32,branch:u32)->vec3f {
  let seed=W.strike.w;
  let base=vec3f(W.strike.x,0,W.strike.y);
  let bend=vec2f(sin(t*31.0+seed)*.6+sin(t*83.0+seed)*.23,cos(t*27.0+seed)*.5+cos(t*73.0+seed)*.2);
  var p=base+vec3f(bend.x*W.strike.z*.085,t*W.strike.z,bend.y*W.strike.z*.085);
  if(branch>0u){p+=vec3f(sin(seed+f32(branch)*37.0),-.5,cos(seed+f32(branch)*37.0))*max(0.0,.65-t)*W.strike.z*.65;}
  return p;
}
@vertex fn boltVS(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->WeatherVertex {
  let segment=instance%48u;let branch=instance/48u;let corner=weatherCorner(vertex);
  let t0=f32(segment)/48.0;let t1=f32(segment+1u)/48.0;
  let a=boltPoint(t0,branch);let b=boltPoint(t1,branch);let mid=(a+b)*.5;
  let side=normalize(cross(b-a,F.camPos.xyz-mid)+vec3f(.00001));
  let width=max(.8,length(mid-F.camPos.xyz)*.0012)*select(1.0,.5,branch>0u);
  let p=mix(a,b,corner.y*.5+.5)+side*corner.x*width;
  var out:WeatherVertex;out.position=F.viewProj*vec4f(p-F.camPos.xyz,1);out.uv=corner;
  let branchFade=select(1.0,smoothstep(.15,.35,t0)*(1.0-smoothstep(.55,.7,t0)),branch>0u);
  out.color=vec4f(vec3f(.7,.82,1.0)*6.5*min(1.0,1.35/max(F.post.x,1e-3)),F.reserved.z*branchFade);return out;
}
@fragment fn boltFS(v:WeatherVertex)->@location(0) vec4f {
  let core=exp(-abs(v.uv.x)*8.0);let glow=exp(-abs(v.uv.x)*2.0)*.12;
  return vec4f(v.color.rgb*(core+glow)*v.color.a,0);
}
`;
