// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// People walking between a town's buildings. Where each one is follows from the time alone, so a compute pass finds
// them, keeps those in sight or whose shadow may fall into it, and writes each one kept as a placed person
// (CrewPlaced, js/wgsl/crew-continuum.js), compacted by body: the people continuum poses, cuts and draws them from
// there. Shot falling among them is all the pass keeps of its own: a small record per person, written only when
// something befalls them. js/town-shots.js says what it is given.
import { FRAME_WGSL, SIM_CLOCK_LOOP_S } from './common.js';
import { RAIN_WEATHER_STUB, TIDE_STATE_STUB } from './celestial.js';
import {
  HELD_PROP_CATALOG, ROUTE_STEP_M, WALKER_PROP_ATTACH, WALKER_PROP_ATTACH_SHIFT, WALKER_PROP_SLOT_SHIFT,
  WALKER_VENDOR_FLAG, WALKER_WORK_CLIP, WALKER_WORK_CLIP_SHIFT, WALKER_WORK_WALKING_BIT, packWalkerWorkFlags,
} from '../town-streets.js';
export {
  HELD_PROP_CATALOG, WALKER_PROP_ATTACH, WALKER_PROP_ATTACH_SHIFT, WALKER_PROP_SLOT_SHIFT,
  WALKER_WORK_CLIP, WALKER_WORK_CLIP_SHIFT, WALKER_WORK_WALKING_BIT, packWalkerWorkFlags,
};
import { CREW_WALK_CYCLE_METRES } from '../crew-motion.js';
import { CREW_CONTINUUM_ORDER_IMPORTANT, CREW_CONTINUUM_ORDER_MOUNTED, CREW_CONTINUUM_PLACED_WGSL } from './crew-continuum.js';
import { HUMAN_MORPH_WGSL } from './human-morph.js';
import { continuumGroundWGSL } from '../continuum-ground.js';
import { worldBodiesWGSL } from '../world-bodies.js';

// The two bodies of a town: walker flags bit 0 says which a person wears, a man's or a woman's.
export const TOWNSFOLK_MODELS = 2;
export const TOWNSFOLK_LOOKS = 48;
// Active visible-and-shadow pool cap per body: decouples total simulated population (100,000+ compact walkers) from
// posed skeleton / actor VRAM (~39 MB total at 100k residents vs >620 MB unbounded).
export const TOWNSFOLK_MAX_ACTIVE_PER_BODY = 2048;
export const TOWNSFOLK_MAX_ACTIVE_MOBILE_PER_BODY = 256;
// What the pass counts, for each body: an indirect dispatch (kept, 1, 1, unused) that sizes the pose and the cut.
export const TOWNSFOLK_DISPATCH_WORDS = 4;
export const TOWNSFOLK_COUNT_WORDS = TOWNSFOLK_MODELS * TOWNSFOLK_DISPATCH_WORDS;
// O(1) GPU spatial hash grid stored inside the existing `counts` buffer (keeping storage buffer bindings strictly <= 8).
export const TOWN_GRID_BUCKETS = 4096;
export const TOWN_GRID_CELL_M = 4.5;
export const TOWN_GRID_MAX_VISITS = 24;
export const TOWN_GRID_HEADS_OFFSET = TOWNSFOLK_COUNT_WORDS;
export const TOWNSFOLK_COUNTS_BUFFER_WORDS = TOWN_GRID_HEADS_OFFSET + TOWN_GRID_BUCKETS;
export const TOWN_INTENT_WORDS = 12;
// The moisture slots their drawing reads (four each): dry but for the rain, and in the sea.
export const TOWNSFOLK_MOISTURE_SLOTS = 8;
export const TOWNSFOLK_SEA_MOISTURE = 4;
export const TOWN_FATE_WORDS = 12;
export const TOWN_SHOT_LIMIT = 64;
export const TOWN_SHOT_WORDS = 12;
export const [TOWN_ABOUT, TOWN_AFRAID, TOWN_FALLING, TOWN_DOWN] = [0, 1, 2, 3];
// How long the fallen lie, by the game's calendar. The pass is told the date in hours and keeps each one's own.
export const TOWN_CASUALTY_STAY_S = 86400;
export const TOWN_COWER_FRAMES = 10;
export const TOWN_FALL_FRAMES = 21;
export const TOWN_FALL_RATE = 15;
export const TOWN_RUN_CYCLE_METRES = 2.4;
export const TOWN_RIDE_CYCLE_METRES = 2.2;
export const TOWN_RUN_SPEEDS = Object.freeze([3.4, 5.2]);
// Who reacts to what. Fear is 1 at the shot and 0 at the edge of its reach, and fear times this is the chance of it.
export const TOWN_REACT_GAIN = 2.5;
// Below this fear they only stop and look. Above it a share get down where they are and the rest run.
export const TOWN_ONLY_LOOKS = 0.22;
export const TOWN_COWER_SHARE = 0.25;
// Seconds to get over it: at the least, more for those it came nearest, and a spread between people.
export const TOWN_SETTLE_S = Object.freeze([6, 12, 8]);
const TOWN_STARTLE_S = 0.25;
const TOWN_LEAST_RUN_S = 1.5;
const TOWN_BLAST_CHANCE = 0.85;
// How many samples of their way each looks along, to see which direction leads from the shot.
const TOWN_LOOK_AHEAD = 10;
const TOWN_CORNERED_M = 2;
const CLIP_FRAMES_PER_SECOND = 30;
const BODY_HEIGHT_M = 1.73;
const BODY_BOUND_M = 1.3;
const LYING_BOUND_M = 2.4;
// Out of sight, someone this near the eye and this near the edge of the view may still cast a shadow into it.
const SHADOW_NEAR_M = 110;
const SHADOW_MARGIN_M = 18;

export const TOWNSFOLK_WALK = FRAME_WGSL + RAIN_WEATHER_STUB + TIDE_STATE_STUB + CREW_CONTINUUM_PLACED_WGSL + HUMAN_MORPH_WGSL + /* wgsl */ `
struct Walker {first:u32,count:u32,phase:f32,speed:f32,side:f32,pauseAt:f32,pauseFor:f32,indoors:f32,length:f32,abroad:f32,look:u32,flags:u32};
// second: the first slot of the second body's people; ride: each body's frames of the ride clip, 16 bits each;
// caps: (activeCapBody0, activeCapBody1, totalPeople, 0). hours stays at word 26 of the block.
// worldOffset: (ox, oz, 0, 0) floating-origin shift from unshifted port coordinates into camera-world coordinates.
// engage: (walkerIdx+1, targetWorldX, targetWorldZ, active) so an engaged citizen halts, freezes schedule clock, and turns to face the captain.
// workClips: per body (3 vec4u each = 6 total): [0]=(carryFirst,carryFrames,workFirst,workFrames), [1]=(swingFirst,swingFrames,plowFirst,plowFrames), [2]=(staffFirst,staffFrames,0,0).
struct TownCrowd {clips:array<vec4u,6>,second:u32,looks:u32,hours:f32,ride:u32,caps:vec4u,worldOffset:vec4f,engage:vec4f,workClips:array<vec4u,6>};
struct TownShot {start:vec3f,strike:f32,end:vec3f,blast:f32,reach:f32,seed:f32,padding:vec2f};
struct TownShots {count:u32,list:array<TownShot,${TOWN_SHOT_LIMIT}>};
// lane: how far aside of their way's centreline they are, in metres toward its right hand going out along it. It is
// metres in every mode (about, afraid, falling, down), so where they are does not jump as their mode changes.
struct TownFate {mode:u32,since:f32,until:f32,runFor:f32,along:f32,going:f32,lane:f32,heading:f32,clock:f32,speed:f32,look:f32,how:u32};
// grid.x = next walker index in the spatial hash bucket linked list (0xffffffffu = end); grid.y = bucket; grid.zw = cell.
struct TownIntent {pos:vec4f,state:vec4f,grid:vec4u};
struct TownSpot {position:vec3f,forward:vec2f,centerXZ:vec2f,halfWidth:f32,onDeck:f32};
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var<storage,read> walkers:array<Walker>;
@group(0) @binding(2) var<storage,read> route:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> placed:array<CrewPlaced>;
@group(0) @binding(4) var<storage,read_write> counts:array<atomic<u32>>;
@group(0) @binding(5) var<uniform> crowd:TownCrowd;
@group(0) @binding(6) var<uniform> shots:TownShots;
@group(0) @binding(7) var<storage,read_write> fates:array<TownFate>;
@group(0) @binding(8) var<storage,read_write> moisture:array<vec2f>;
` + continuumGroundWGSL(0, 9) + /* wgsl */ `
@group(0) @binding(10) var<storage,read_write> intents:array<TownIntent>;
` + worldBodiesWGSL(0, 11, 'read_write') + /* wgsl */ `
const ABOUT=${TOWN_ABOUT}u;const AFRAID=${TOWN_AFRAID}u;const FALLING=${TOWN_FALLING}u;const DOWN=${TOWN_DOWN}u;
const WALKER_VENDOR_BIT=${WALKER_VENDOR_FLAG}u;
const TOWN_GRID_BUCKETS=${TOWN_GRID_BUCKETS}u;
const TOWN_GRID_MASK=${TOWN_GRID_BUCKETS - 1}u;
const TOWN_GRID_HEADS_OFFSET=${TOWN_GRID_HEADS_OFFSET}u;
const TOWN_GRID_EMPTY=0xffffffffu;
const TOWN_GRID_CELL_M=${TOWN_GRID_CELL_M.toFixed(2)};
const TOWN_GRID_MAX_VISITS=${TOWN_GRID_MAX_VISITS}u;
fn townGridCell(posXZ:vec2f)->vec2i {return vec2i(floor(posXZ/TOWN_GRID_CELL_M));}
fn townGridBucket(cell:vec2i)->u32 {return ((bitcast<u32>(cell.x)*73856093u)^(bitcast<u32>(cell.y)*19349663u))&TOWN_GRID_MASK;}
fn inFrustum(relative:vec3f,radius:f32)->bool {
  let clip=F.viewProj*vec4f(relative,1);
  let rowW=vec3f(F.viewProj[0].w,F.viewProj[1].w,F.viewProj[2].w);
  for(var a=0u;a<2u;a++){
    let row=vec3f(F.viewProj[0][a],F.viewProj[1][a],F.viewProj[2][a]);
    if(clip.w+clip[a]<-radius*length(rowW+row)||clip.w-clip[a]<-radius*length(rowW-row)){return false;}
  }
  return clip.w>=-radius*length(rowW);
}
fn townRoll(who:u32,salt:f32)->f32 {
  var h=(who*2654435761u)^(u32(salt*4093.0)*40503u);
  h=(h^(h>>15u))*2246822519u;h=(h^(h>>13u))*3266489917u;h=h^(h>>16u);
  return f32(h>>8u)/16777216.0;
}
// The frame clock runs round, so a time past may read as later than now.
fn secondsSince(since:f32,time:f32)->f32 {let age=time-since;return select(age,age+${SIM_CLOCK_LOOP_S.toFixed(1)},age<0.0);}
fn turnTo(heading:f32,goal:f32)->f32 {return atan2(sin(goal-heading),cos(goal-heading));}
// Decode packed (halfWidth, crossSlope, onDeck) from route[k].w (backwards-compatible with raw halfWidth < 16.0).
fn decodeRouteW(raw:f32)->vec3f {
  if(raw<16.0){return vec3f(raw,0.0,0.0);}
  let v=u32(raw-16.0+0.5);
  return vec3f(f32(v&511u)*0.01,f32((v>>9u)&2047u)*0.001-0.5,select(0.0,1.0,(v>>20u)!=0u));
}
// Their way's heading between its samples i and i+1: the chord from two samples behind to three ahead, eased from the
// one sample's to the next's, so that whoever walks aside of the way moves on smoothly through its turns.
fn wayHeading(w:Walker,i:u32,frac:f32)->vec2f {
  let last=w.count-1u;
  let chord0=route[w.first+min(i+3u,last)].xz-route[w.first+u32(max(i32(i)-2,0))].xz;
  let chord1=route[w.first+min(i+4u,last)].xz-route[w.first+u32(max(i32(i)-1,0))].xz;
  return normalize(mix(chord0,chord1,frac)+vec2f(1e-4,0.0));
}
// Somewhere on their way, at explicit lateral offset latOff metres from the route centerline.
fn wayAtOffset(w:Walker,metres:f32,latOff:f32)->TownSpot {
  let along=metres/${ROUTE_STEP_M.toFixed(4)};
  let i=min(u32(max(along,0.0)),w.count-2u);
  let frac=clamp(along-f32(i),0.0,1.0);
  let r0=route[w.first+i];
  let r1=route[w.first+i+1u];
  let hereXYZ=mix(r0.xyz,r1.xyz,frac);
  let d0=decodeRouteW(r0.w);
  let d1=decodeRouteW(r1.w);
  let ws=mix(d0,d1,frac);
  let halfW=ws.x;
  let crossSlope=ws.y;
  let onDeck=max(d0.z,d1.z);
  let forward=wayHeading(w,i,frac);
  let aside=vec2f(forward.y,-forward.x)*latOff;
  return TownSpot(vec3f(hereXYZ.x+aside.x,hereXYZ.y+clamp(latOff,-halfW,halfW)*crossSlope,hereXYZ.z+aside.y),forward,hereXYZ.xz,halfW,onDeck);
}
// Somewhere on their way, at normalized lateral fraction latFrac in [-1, 1] of the full walkable half-width.
fn wayAtLat(w:Walker,metres:f32,latFrac:f32)->TownSpot {
  let along=metres/${ROUTE_STEP_M.toFixed(4)};
  let i=min(u32(max(along,0.0)),w.count-2u);
  let frac=clamp(along-f32(i),0.0,1.0);
  let r0=route[w.first+i];
  let r1=route[w.first+i+1u];
  let hereXYZ=mix(r0.xyz,r1.xyz,frac);
  let d0=decodeRouteW(r0.w);
  let d1=decodeRouteW(r1.w);
  let ws=mix(d0,d1,frac);
  let halfW=ws.x;
  let crossSlope=ws.y;
  let onDeck=max(d0.z,d1.z);
  let forward=wayHeading(w,i,frac);
  let latOff=clamp(latFrac,-1.0,1.0)*halfW;
  let aside=vec2f(forward.y,-forward.x)*latOff;
  return TownSpot(vec3f(hereXYZ.x+aside.x,hereXYZ.y+latOff*crossSlope,hereXYZ.z+aside.y),forward,hereXYZ.xz,halfW,onDeck);
}
// Somewhere on their way, on the side of it they are keeping to: +1 is the right hand going out along it.
fn wayAt(w:Walker,metres:f32,lane:f32)->TownSpot {
  return wayAtLat(w,metres,lane*w.side);
}
// Age-scaled & weather-responsive walking pace: elders stroll calmly (~0.62x at 82+ yrs), while pedestrians caught
// in heavy rain hustle briskly (+26%) toward shelter; mounted riders & caravan poses keep 1.0x.
fn townOutdoorCap()->f32 {
  let dayOpen=0.1+0.9*smoothstep(-0.1,0.14,F.sunDir.y);
  let rainAmt=clamp(max(rainWeather().z,F.reserved.x*select(0.0,1.0,F.reserved.y<0.5||(F.reserved.y>1.5&&F.reserved.y<2.5))),0.0,1.0);
  let rainShelter=1.0-0.55*smoothstep(0.18,0.85,rainAmt);
  let plagueQuiet=1.0-clamp(crowd.worldOffset.z,0.0,0.75);
  return max(0.08,dayOpen*rainShelter*plagueQuiet);
}
fn walkerEffSpeed(w:Walker,id:u32)->f32 {
  if((w.flags&48u)!=0u){return w.speed;}
  let realAge=(w.flags>>8u)&127u;
  let st=humanLifeStageFromAge(realAge,id,true,false);
  let agePace=mix(1.0,0.62,smoothstep(55.0,82.0,st.w));
  let rainAmt=clamp(max(rainWeather().z,F.reserved.x*select(0.0,1.0,F.reserved.y<0.5||(F.reserved.y>1.5&&F.reserved.y<2.5))),0.0,1.0);
  let rainHustle=1.0+0.26*smoothstep(0.20,0.85,rainAmt);
  return max(w.speed*agePace*rainHustle,0.28);
}
// What to add to the clock so that their day, which follows from the time, goes on from this point of it.
fn routineClock(w:Walker,metres:f32,going:f32,time:f32,effSpeed:f32)->f32 {
  let walking=w.length/effSpeed;
  let leg=walking+w.pauseFor+w.indoors;
  let walked=select(metres,w.length-metres,going<0.0)/effSpeed;
  let inLeg=walked+select(0.0,w.pauseFor,w.pauseFor>0.0&&walked>=walking*w.pauseAt);
  return select(0.0,leg,going<0.0)+inLeg-fract(time/(2.0*leg)+w.phase)*2.0*leg;
}
// Pass 1 (intent): publishes each active routine walker's current world position, heading, speed and corridor half-width
// into a dedicated read-only snapshot buffer (intents) so Pass 2 (main) resolves lateral passing, queuing and non-merging
// separation with zero read/write races on fates[]. Mounted riders follow pure closed-form time so they remain 1:1 locked
// to their street mounts in js/wgsl/herds.js while still advertising their presence so pedestrians step aside.
@compute @workgroup_size(64) fn intent(@builtin(global_invocation_id) id:vec3u){
  let totalP=select(arrayLength(&walkers),min(arrayLength(&walkers),crowd.caps.z),crowd.caps.z>0u);
  if(id.x>=totalP){return;}
  let w=walkers[id.x];
  let fate=fates[id.x];
  let isMounted=(w.flags&16u)!=0u;
  let isCaravanPose=(w.flags&32u)!=0u;
  let isVendor=(w.flags&WALKER_VENDOR_BIT)!=0u;
  let isEngaged=crowd.engage.w>0.5&&crowd.engage.x>0.5&&(id.x+1u)==u32(crowd.engage.x+0.5);
  let engageXZ=crowd.engage.yz-crowd.worldOffset.xy;
  if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
  if(fate.mode!=ABOUT){
    intents[id.x]=TownIntent(vec4f(0.0),vec4f(0.0),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
    return;
  }
  if(isVendor){
    let vTime=F.camPos.w;
    if(!isEngaged&&w.abroad>townOutdoorCap()){
      intents[id.x]=TownIntent(vec4f(0.0),vec4f(0.0),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
      return;
    }
    let vSpot=wayAtOffset(w,0.0,0.0);
    let vPos=vSpot.position;
    let vYaw=select(atan2(vSpot.forward.x,vSpot.forward.y),fate.heading,(fate.how&1u)!=0u);
    let vCell=townGridCell(vPos.xz);
    var vNext=TOWN_GRID_EMPTY;
    var vBkt=0u;
    if(arrayLength(&counts)>=TOWN_GRID_HEADS_OFFSET+TOWN_GRID_BUCKETS){
      vBkt=townGridBucket(vCell);
      vNext=atomicExchange(&counts[TOWN_GRID_HEADS_OFFSET+vBkt],id.x);
    }
    intents[id.x]=TownIntent(vec4f(vPos,0.45),vec4f(vYaw,0.0,1.0,f32(2u|8u)),vec4u(vNext,vBkt,bitcast<u32>(vCell.x),bitcast<u32>(vCell.y)));
    if(id.x<WB_WALKER_MAX){
      let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|WB_FLAG_STOPPED;
      worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(vPos.x+crowd.worldOffset.x,vPos.y,vPos.z+crowd.worldOffset.y,0.36),vec4f(vYaw,0.0,0.0,f32(bFlags)));
    }
    return;
  }
  if(isCaravanPose){
    if(id.x<WB_MOUNT_POSE_MAX){
      let mp=worldBodies[WB_MOUNT_POSE_BASE+id.x];
      if(mp.dir.w>0.5){
        let mStopped=mp.dir.z>0.5;
        let mSpd=select(w.speed*max(mp.dir.y,0.0),0.0,mStopped);
        let how=2u|select(0u,4u,isMounted)|select(0u,8u,mStopped);
        intents[id.x]=TownIntent(vec4f(mp.pos.xyz,select(0.45,0.9,isMounted)),vec4f(mp.pos.w,mSpd,1.0,f32(how)),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
        if(!isMounted&&id.x<WB_WALKER_MAX){
          let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|select(0u,WB_FLAG_STOPPED,mStopped);
          worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(mp.pos.xyz,0.36),vec4f(mp.pos.w,0.0,mSpd,f32(bFlags)));
        }
        return;
      }
    }
    intents[id.x]=TownIntent(vec4f(0.0),vec4f(0.0),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
    return;
  }
  let time=F.camPos.w;
  if(!isEngaged&&w.abroad>townOutdoorCap()){
    intents[id.x]=TownIntent(vec4f(0.0),vec4f(0.0),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
    return;
  }
  let effSpeed=walkerEffSpeed(w,id.x);
  let walking=w.length/effSpeed;
  let leg=walking+w.pauseFor+w.indoors;
  let clk=select(fate.clock,0.0,isMounted);
  let turn=fract((time+clk)/(2.0*leg)+w.phase)*2.0*leg;
  let back=turn>=leg;
  let inLeg=turn-select(0.0,leg,back);
  let arrived=inLeg>=walking+w.pauseFor;
  if(arrived&&((w.flags>>select(2u,1u,back))&1u)==0u){
    intents[id.x]=TownIntent(vec4f(0.0),vec4f(0.0),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
    return;
  }
  let stopAt=walking*w.pauseAt;
  let isEngagedI=crowd.engage.w>0.5&&crowd.engage.x>0.5&&(id.x+1u)==u32(crowd.engage.x+0.5);
  let stopped=isEngagedI||arrived||(w.pauseFor>0.0&&inLeg>=stopAt&&inLeg<stopAt+w.pauseFor);
  let walked=min(w.length,(min(inLeg,stopAt)+max(0.0,inLeg-stopAt-w.pauseFor))*effSpeed);
  let metres=select(walked,w.length-walked,back);
  let going=select(1.0,-1.0,back);
  if(isMounted&&id.x<WB_MOUNT_POSE_MAX){
    let mp=worldBodies[WB_MOUNT_POSE_BASE+id.x];
    if(mp.dir.w>0.5){
      let mStopped=mp.dir.z>0.5;
      let how=2u|4u|select(0u,8u,mStopped);
      intents[id.x]=TownIntent(vec4f(mp.pos.xyz,0.9),vec4f(mp.pos.w,select(w.speed*mp.dir.y,0.0,mStopped),going,f32(how)),vec4u(TOWN_GRID_EMPTY,0u,0u,0u));
      return;
    }
  }
  let init=(fate.how&1u)!=0u;
  let base0=wayAtOffset(w,metres,0.0);
  let curLatM=select(going*w.side*base0.halfWidth,fate.lane,init);
  let spot=wayAtOffset(w,metres,select(curLatM,going*w.side*base0.halfWidth,isMounted));
  let facing=spot.forward*going;
  let yaw=select(atan2(facing.x,facing.y),fate.heading,init&&!isMounted);
  let how=2u|select(0u,4u,isMounted)|select(0u,8u,stopped);
  let cell=townGridCell(spot.position.xz);
  var nextIdx=TOWN_GRID_EMPTY;
  var bkt=0u;
  if(!isMounted&&arrayLength(&counts)>=TOWN_GRID_HEADS_OFFSET+TOWN_GRID_BUCKETS){
    bkt=townGridBucket(cell);
    nextIdx=atomicExchange(&counts[TOWN_GRID_HEADS_OFFSET+bkt],id.x);
  }
  intents[id.x]=TownIntent(vec4f(spot.position,spot.halfWidth),vec4f(yaw,select(effSpeed,0.0,stopped),going,f32(how)),vec4u(nextIdx,bkt,bitcast<u32>(cell.x),bitcast<u32>(cell.y)));
  if(!isMounted&&id.x<WB_WALKER_MAX){
    let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|select(0u,WB_FLAG_STOPPED,stopped);
    worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(spot.position.x+crowd.worldOffset.x,spot.position.y,spot.position.z+crowd.worldOffset.y,0.36),vec4f(yaw,0.0,select(effSpeed,0.0,stopped),f32(bFlags)));
  }
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
  // Rain and sleet wet them. Snow and hail do not, and neither does anything else the frame happens to carry. Those in
  // the sea are soaked.
  if(id.x==0u){
    let rain=clamp(F.reserved.x,0.0,1.0)*select(0.0,1.0,F.reserved.y<0.5||(F.reserved.y>1.5&&F.reserved.y<2.5));
    let w=rainWeather();
    // Drive moisture from F.weather.x (persistent rain film) so townsfolk soak and dry smoothly
    // instead of snapping dry the instant rain stops; fall back to rain in isolated non-celestial tests.
    let soak=select(clamp(w.x,0.0,1.0),rain,w.x<=0.0 && w.z<=0.0);
    let dry=vec2f(soak*0.65,soak*0.75);
    for(var i=0u;i<4u;i++){moisture[i]=dry;moisture[${TOWNSFOLK_SEA_MOISTURE}u+i]=max(dry,vec2f(0.92));}
  }
  let totalP=select(arrayLength(&walkers),min(arrayLength(&walkers),crowd.caps.z),crowd.caps.z>0u);
  if(id.x>=totalP){return;}
  let w=walkers[id.x];
  let effSpeed=walkerEffSpeed(w,id.x);
  var fate=fates[id.x];
  let time=F.camPos.w;
  var age=secondsSince(fate.since,time);
  // The fear passes and they take up their day from where they are. They run only along their own way, which was
  // laid clear of walls and water, so they cannot go through a building or into the sea.
  if(fate.mode==AFRAID&&age>=fate.until){
    let ranFor=clamp(age-${TOWN_STARTLE_S.toFixed(2)},0.0,fate.runFor);
    fate.clock=routineClock(w,clamp(fate.along+fate.going*fate.speed*ranFor,0.0,w.length),fate.going,time,effSpeed);
    fate.mode=ABOUT;
    fate.how=0u;
    fates[id.x]=fate;
  }else if(fate.mode==FALLING&&age>=${(TOWN_FALL_FRAMES / TOWN_FALL_RATE).toFixed(3)}){
    fate.mode=DOWN;
    fates[id.x]=fate;
  }else if(fate.mode==DOWN&&abs(crowd.hours-fate.clock)>=${(TOWN_CASUALTY_STAY_S / 3600).toFixed(1)}){
    // A day on by the calendar they are gone from where they lay, and the town has its number again. The frame
    // clock cannot say so: it runs round every ${SIM_CLOCK_LOOP_S} seconds.
    fate=TownFate(ABOUT,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0.0,0u);
    fates[id.x]=fate;
  }
  let isMounted=(w.flags&16u)!=0u;
  let isCaravanPose=(w.flags&32u)!=0u;
  let isVendor=(w.flags&WALKER_VENDOR_BIT)!=0u;
  let isEngaged=crowd.engage.w>0.5&&crowd.engage.x>0.5&&(id.x+1u)==u32(crowd.engage.x+0.5);
  let engageXZ=crowd.engage.yz-crowd.worldOffset.xy;
  // latM: where they are aside of their way, as fate.lane keeps it (metres toward the way's right hand).
  var metres=fate.along;var going=fate.going;var latM=fate.lane;var walked=0.0;var ran=0.0;var stopped=false;var hidden=false;
  var sidestepSpeed=0.0;
  var mountPosApplied=false;var bodyHeading=0.0;var useBodyHeading=false;
  var spot:TownSpot;
  if(fate.mode==ABOUT){
    if(isCaravanPose){
      if(id.x>=WB_MOUNT_POSE_MAX){
        if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
        return;
      }
      let mp=worldBodies[WB_MOUNT_POSE_BASE+id.x];
      if(mp.dir.w<=0.5){
        if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
        return;
      }
      let mFwd=vec2f(sin(mp.pos.w),cos(mp.pos.w));
      spot=TownSpot(vec3f(mp.pos.x-crowd.worldOffset.x,mp.pos.y,mp.pos.z-crowd.worldOffset.y),mFwd,mp.pos.xz-crowd.worldOffset.xy,0.45,1.0);
      walked=mp.dir.x;
      stopped=mp.dir.z>0.5;
      bodyHeading=mp.pos.w;
      useBodyHeading=true;
      mountPosApplied=true;
      metres=clamp(mp.dir.x,0.0,w.length);
      going=1.0;
      latM=0.0;
      if(!isMounted&&id.x<WB_WALKER_MAX){
        let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|select(0u,WB_FLAG_STOPPED,stopped);
        worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(mp.pos.xyz,0.36),vec4f(mp.pos.w,0.0,select(w.speed*max(mp.dir.y,0.0),0.0,stopped),f32(bFlags)));
      }
    }else if(isVendor){
      // Stationary/tending marketplace stall vendor: stands behind their stall counter facing customers, gently
      // shifts weight along the counter, and turns softly toward approaching shoppers or the ashore captain.
      if(!isEngaged&&w.abroad>townOutdoorCap()){
        if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
        return;
      }
      let vSpot=wayAtOffset(w,0.0,0.0);
      let vPos=vSpot.position;
      let baseYaw=atan2(vSpot.forward.x,vSpot.forward.y);
      var targetYaw=baseYaw+sin(time*0.24+w.phase*11.3)*0.045;
      var bestCustD=5.5;
      let cap=worldBodies[WB_CAPTAIN_SLOT];
      if(cap.pos.w>0.01&&(u32(cap.dir.w+0.5)&WB_FLAG_ACTIVE)!=0u){
        let dCap=cap.pos.xz-vPos.xz;
        let dLen=length(dCap);
        if(dLen>0.35&&dLen<bestCustD&&dot(dCap,vSpot.forward)>0.35){
          bestCustD=dLen;
          let capYaw=atan2(dCap.x,dCap.y);
          targetYaw=baseYaw+clamp(turnTo(baseYaw,capYaw),-0.48,0.48);
        }
      }
      let hasGridV=arrayLength(&counts)>=TOWN_GRID_HEADS_OFFSET+TOWN_GRID_BUCKETS;
      if(hasGridV){
        let vCell=townGridCell(vPos.xz);
        for(var gdy=-1;gdy<=1;gdy++){
          for(var gdx=-1;gdx<=1;gdx++){
            let bkt=townGridBucket(vCell+vec2i(gdx,gdy));
            var j=atomicLoad(&counts[TOWN_GRID_HEADS_OFFSET+bkt]);
            var visits=0u;
            while(j!=TOWN_GRID_EMPTY&&visits<12u){
              visits+=1u;
              let oi=intents[j];
              let nextJ=oi.grid.x;
              if(j!=id.x){
                let oHow=u32(oi.state.w+0.5);
                if((oHow&2u)!=0u){
                  let dXZ=oi.pos.xz-vPos.xz;
                  let dLen=length(dXZ);
                  if(dLen>0.65&&dLen<bestCustD&&dot(dXZ,vSpot.forward)>0.55){
                    bestCustD=dLen;
                    let cYaw=atan2(dXZ.x,dXZ.y);
                    targetYaw=baseYaw+clamp(turnTo(baseYaw,cYaw),-0.46,0.46);
                  }
                }
              }
              j=nextJ;
            }
          }
        }
      }
      if(isEngaged){
        let dEng=engageXZ-vPos.xz;
        if(dot(dEng,dEng)>0.01){
          let eYaw=atan2(dEng.x,dEng.y);
          targetYaw=baseYaw+clamp(turnTo(baseYaw,eYaw),-1.35,1.35);
        }
      }
      let rawInitV=(fate.how&1u)!=0u;
      let rawDtV=select(0.0,secondsSince(fate.since,time),rawInitV);
      let initV=rawInitV&&rawDtV>=0.0&&rawDtV<1.5;
      let dtV=select(0.0,min(rawDtV,0.10),initV);
      let prevYawV=select(baseYaw,fate.heading,initV);
      bodyHeading=prevYawV+clamp(turnTo(prevYawV,targetYaw)*(1.0-exp(-dtV*4.5)),-dtV*2.0,dtV*2.0);
      useBodyHeading=true;
      spot=TownSpot(vPos,vSpot.forward,vSpot.centerXZ,vSpot.halfWidth,vSpot.onDeck);
      stopped=true;
      walked=0.0;
      metres=0.0;
      going=1.0;
      latM=0.0;
      fate.since=time;
      fate.lane=0.0;
      fate.going=1.0;
      fate.heading=bodyHeading;
      fate.how=1u;
      fates[id.x]=fate;
      if(id.x<WB_WALKER_MAX){
        let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|WB_FLAG_STOPPED;
        worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(vPos.x+crowd.worldOffset.x,vPos.y,vPos.z+crowd.worldOffset.y,0.36),vec4f(bodyHeading,0.0,0.0,f32(bFlags)));
      }
    }else{
    // After dark, in heavy rain, or during severe plague/quarantine most shelter indoors — never despawn an engaged citizen.
    if(!isEngaged&&w.abroad>townOutdoorCap()){
      if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
      if((fate.how&1u)!=0u){fate.how=0u;fates[id.x]=fate;}
      return;
    }
    // Out along the route, a stop on the way perhaps, then indoors; then the same way back.
    let walking=w.length/effSpeed;
    let leg=walking+w.pauseFor+w.indoors;
    let clk=select(fate.clock,0.0,isMounted);
    let turn=fract((time+clk)/(2.0*leg)+w.phase)*2.0*leg;
    let back=turn>=leg;
    let inLeg=turn-select(0.0,leg,back);
    // At the end of the leg they go indoors, unless where they went is in the open or they are actively engaged with the captain.
    let arrived=inLeg>=walking+w.pauseFor;
    if(!isEngaged&&arrived&&((w.flags>>select(2u,1u,back))&1u)==0u){
      if(id.x<WB_WALKER_MAX){worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(0.0),vec4f(0.0));}
      if((fate.how&1u)!=0u){fate.how=0u;fates[id.x]=fate;}
      return;
    }
    let stopAt=walking*w.pauseAt;
    stopped=arrived||(w.pauseFor>0.0&&inLeg>=stopAt&&inLeg<stopAt+w.pauseFor);
    walked=min(w.length,(min(inLeg,stopAt)+max(0.0,inLeg-stopAt-w.pauseFor))*effSpeed);
    metres=select(walked,w.length-walked,back);
    going=select(1.0,-1.0,back);
    if(isMounted){
      // Street-mounted riders lock 1:1 to their steered horse's resolved saddle pose in worldBodies (js/wgsl/herds.js).
      var usedMountPose=false;
      if(id.x<WB_MOUNT_POSE_MAX){
        let mp=worldBodies[WB_MOUNT_POSE_BASE+id.x];
        if(mp.dir.w>0.5){
          let mFwd=vec2f(sin(mp.pos.w),cos(mp.pos.w));
          spot=TownSpot(vec3f(mp.pos.x-crowd.worldOffset.x,mp.pos.y,mp.pos.z-crowd.worldOffset.y),mFwd,mp.pos.xz-crowd.worldOffset.xy,0.45,1.0);
          walked=mp.dir.x;
          stopped=mp.dir.z>0.5;
          bodyHeading=mp.pos.w;
          useBodyHeading=true;
          mountPosApplied=true;
          usedMountPose=true;
        }
      }
      if(!usedMountPose){spot=wayAt(w,metres,going);}
      // The lane a rider keeps on the way itself; one a steered horse carries is measured from it when they are struck.
      latM=going*w.side*spot.halfWidth;
    }else{
      let rawInit=(fate.how&1u)!=0u;
      let rawDt=select(0.0,secondsSince(fate.since,time),rawInit);
      // Indoors/sheltering explicitly clears bit 0 of fate.how above, so keep continuity across pauses,
      // Photo Mode freezes, or transient hitches (up to 120 s) while still capping integration dt <= 0.10 s
      // — preventing citizens from snapping back to their route centerline when resuming from pause!
      let init=rawInit&&rawDt>=0.0&&rawDt<120.0;
      let dt=select(0.0,min(rawDt,0.10),init);
      let engageHoldDt=select(0.0,min(rawDt,60.0),isEngaged&&rawInit&&rawDt>=0.0&&rawDt<60.0);
      let baseCenter=wayAtOffset(w,metres,0.0);
      let halfW=max(baseCenter.halfWidth,0.0);
      let prefLatM=going*w.side*halfW;
      // Keep lane continuous across open-air turnarounds so walkers steer smoothly to the new right-hand side instead of teleporting!
      let turnedAround=init&&(fate.going*going<0.0);
      var curLatM=select(prefLatM,fate.lane,init);
      let baseSpot=wayAtOffset(w,metres,curLatM);
      let facing0=baseSpot.forward*going;
      let right0=vec2f(facing0.y,-facing0.x);
      let curRightM=curLatM*going;
      let prefRightM=w.side*halfW;
      let tieBias=select(select(-1.0,1.0,(id.x&1u)==0u),select(-1.0,1.0,curRightM>=0.0),abs(curRightM)>0.22);
      let wasBlockedStop=init&&(fate.how&2u)!=0u;
      let rSelf=0.34;
      var steerRightM=0.0;
      var pedSlideRightM=0.0;
      var pushRightM=0.0;
      var pushFwdM=0.0;
      var moveFrac=1.0;
      var sawStatic=false;
      var solidBlocked=false;
      var mountBlocked=false;
      var minCloseGap=9.0;
      var closeLat=0.0;
      // 1. Pedestrian-to-pedestrian smooth passing via O(1) GPU spatial hash grid:
      //    - Deterministic right-hand passing rule for oncoming pairs (and left-hand overtake for slower walkers) so
      //      meeting walkers NEVER choose conflicting sides or oscillate left/right frame-to-frame.
      //    - Contact separation honors the SAME committed passing side and folds into critically damped lateral glide
      //      with ZERO backward bounce (pushFwdM = 0) and ZERO single-frame walk<->idle clip flicker!
      let hasGrid=arrayLength(&counts)>=TOWN_GRID_HEADS_OFFSET+TOWN_GRID_BUCKETS;
      if(hasGrid){
        let myCell=townGridCell(baseSpot.position.xz);
        for(var gdy=-1;gdy<=1;gdy++){
          for(var gdx=-1;gdx<=1;gdx++){
            let bkt=townGridBucket(myCell+vec2i(gdx,gdy));
            var j=atomicLoad(&counts[TOWN_GRID_HEADS_OFFSET+bkt]);
            var visits=0u;
            while(j!=TOWN_GRID_EMPTY&&visits<TOWN_GRID_MAX_VISITS){
              visits+=1u;
              let oi=intents[j];
              let nextJ=oi.grid.x;
              if(j!=id.x){
                let oHow=u32(oi.state.w+0.5);
                if((oHow&2u)!=0u&&(oHow&4u)==0u){
                  let dXZ=vec2f(oi.pos.x-baseSpot.position.x,oi.pos.z-baseSpot.position.z);
                  if(abs(dXZ.x)<=5.2&&abs(dXZ.y)<=5.2&&abs(oi.pos.y-baseSpot.position.y)<=1.6){
                    let dist=length(dXZ);
                    if(dist<=5.2){
                      let fwd=dot(dXZ,facing0);
                      let lat=dot(dXZ,right0);
                      let rOther=0.38;
                      let rSum=rSelf+rOther;
                      let gap=dist-rSum;
                      if(gap<minCloseGap&&fwd>-0.40&&fwd<1.45){minCloseGap=gap;closeLat=lat;}
                      let oDir=vec2f(sin(oi.state.x),cos(oi.state.x));
                      let sameDir=dot(facing0,oDir);
                      let oStopped=(oHow&8u)!=0u||oi.state.y<0.05;
                      let oRightPos=curRightM+lat;
                      let roomRight=halfW-oRightPos;
                      let roomLeft=oRightPos+halfW;
                      // Committed, consistent passing side shared by both steering anticipation AND shoulder-glide separation:
                      var passDir=1.0;
                      if(sameDir<-0.25&&!oStopped){
                        // Oncoming pedestrians ALWAYS pass on their own RIGHT (opposite world sides, zero mirror dance),
                        // stepping left only if already cleanly committed far left of the oncoming person and right is walled off.
                        passDir=select(1.0,-1.0,lat>0.26&&roomRight<0.30&&roomLeft>roomRight+0.30);
                      }else if(oStopped){
                        // Stationary person: hold current side if already committed (|lat| > 0.20), else take wider side stably.
                        let wideSide=select(select(-1.0,1.0,roomRight>=roomLeft),tieBias,abs(roomRight-roomLeft)<0.18);
                        passDir=select(wideSide,select(-1.0,1.0,lat<0.0),abs(lat)>0.20);
                      }else{
                        // Same-direction walker: overtake cleanly on the LEFT if room, else RIGHT if room, else match speed.
                        passDir=select(select(-1.0,1.0,roomRight>=roomLeft),-1.0,roomLeft>=rSum*0.72);
                      }
                      if(fwd>-0.45&&fwd<5.0&&abs(lat)<rSum*1.85&&halfW>0.24){
                        let fwdT=smoothstep(5.0,0.6,max(fwd,0.0))*smoothstep(-0.55,-0.05,fwd);
                        let latOverlap=smoothstep(rSum*1.85,rSum*0.15,abs(lat));
                        let needClear=max(0.0,rSum*1.12-abs(lat));
                        // If same-direction walker ahead is roughly same speed or faster, no need to weave around them.
                        let paceNeed=select(1.0,smoothstep(0.02,0.22,effSpeed-oi.state.y),sameDir>=-0.25&&!oStopped);
                        steerRightM+=passDir*(0.30+needClear*0.92)*fwdT*latOverlap*paceNeed;
                      }
                      if(!stopped&&fwd>0.04&&fwd<rSum+0.85&&abs(lat)<rSum*0.88){
                        let canPassSide=max(roomLeft,roomRight)>=rSum*0.85;
                        if(sameDir>=-0.25){
                          if(!canPassSide&&!oStopped){
                            let qCap=clamp((fwd-rSum*0.88)/0.85,0.26,1.0);
                            let matchAhead=clamp(oi.state.y/max(effSpeed,0.15),0.26,1.0);
                            moveFrac=min(moveFrac,max(qCap,matchAhead));
                          }else if(abs(lat)<rSum*0.62){
                            moveFrac=min(moveFrac,select(0.58,0.46,oStopped));
                          }
                        }else if(abs(lat)<rSum*0.65){
                          // Gentle polite pace ease while gliding past an oncoming pedestrian — NEVER halt/flicker!
                          moveFrac=min(moveFrac,select(0.62,0.44,!canPassSide));
                        }
                      }
                      // Soft critically-damped shoulder glide using the EXACT SAME committed passDir (no backward kick, no 2-cycle bounce).
                      if(dist<rSum){
                        let pen=rSum-dist;
                        pedSlideRightM+=passDir*(pen*0.55+0.04);
                      }
                    }
                  }
                }
              }
              j=nextJ;
            }
          }
        }
      }
      // 2. Cross-family GPU physical bodies: ashore captain, static square monuments/wells/stalls, horses, livestock & wagons.
      let wbHdr=worldBodies[WB_HEADER_SLOT].pos;
      let nStatic=min(u32(wbHdr.x+0.5),WB_STATIC_MAX);
      let nHerds=min(u32(wbHdr.y+0.5),WB_HERD_MAX);
      for(var passKind=0u;passKind<3u;passKind++){
        var bStart=WB_CAPTAIN_SLOT;
        var bEnd=WB_CAPTAIN_SLOT+1u;
        if(passKind==1u){bStart=WB_STATIC_BASE;bEnd=WB_STATIC_BASE+nStatic;}
        else if(passKind==2u){bStart=WB_HERD_BASE;bEnd=WB_HERD_BASE+nHerds;}
        for(var bi=bStart;bi<bEnd;bi++){
          let ob=worldBodies[bi];
          if(ob.pos.w<=0.01){continue;}
          let obXZ=ob.pos.xz-crowd.worldOffset.xy;
          let dXZ=obXZ-baseSpot.position.xz;
          if(abs(dXZ.x)>6.5||abs(dXZ.y)>6.5||abs(ob.pos.y-baseSpot.position.y)>2.5){continue;}
          let oFlags=u32(ob.dir.w+0.5);
          if((oFlags&WB_FLAG_ACTIVE)==0u){continue;}
          let isStat=(oFlags&WB_FLAG_STATIC)!=0u;
          let isCap=(oFlags&WB_FLAG_CAPTAIN)!=0u;
          let isVeh=(oFlags&WB_FLAG_VEHICLE)!=0u;
          let isMount=(oFlags&WB_FLAG_MOUNT)!=0u;
          let oStopped=(oFlags&WB_FLAG_STOPPED)!=0u||ob.dir.z<0.12;
          let obDir=vec2f(sin(ob.dir.x),cos(ob.dir.x));
          let ct=wbCapsuleContact(baseSpot.position.xz,facing0,0.0,rSelf,obXZ,obDir,ob.dir.y,ob.pos.w);
          let sep=ct.xy;
          let gap=ct.z;
          let pen=ct.w;
          let fwd=dot(dXZ,facing0);
          let lat=dot(dXZ,right0);
          if(!isStat&&gap<minCloseGap&&fwd>-0.5&&fwd<1.8){minCloseGap=gap;closeLat=lat;}
          let lookGap=select(select(select(1.35,0.62,isCap),2.0,isMount),2.8,isStat||isVeh);
          let maxFwdLook=select(5.5,1.95,isCap);
          let backDist=select(select(-1.1,-0.25,isCap),-2.4,isStat||isVeh);
          let capOnPath=!isCap||(!stopped&&abs(lat)<(rSelf+ob.pos.w)*1.30);
          if(capOnPath&&fwd>backDist&&fwd<maxFwdLook&&gap<lookGap){
            if(isStat){sawStatic=true;}
            let prox=1.0-clamp(max(gap,0.0)/lookGap,0.0,1.0);
            // Commit stably to one side when passing the captain (right-hand default near centerline,
            // holding current side past 0.14 m so sideSign never flips mid-pass and causes a blink/twitch).
            let capSide=select(1.0,select(-1.0,1.0,lat<0.0),abs(lat)>0.14);
            let sideSign=select(select(select(-1.0,1.0,lat<0.0),tieBias,abs(lat)<0.24),capSide,isCap);
            let clearMargin=select(select(0.42,0.18,isCap),0.95,isStat||isVeh);
            let clearNeed=max(0.0,(rSelf+ob.pos.w+clearMargin)-abs(lat));
            let weight=select(select(0.95,0.68*prox,isCap),1.80,isStat||isVeh||isMount);
            steerRightM+=sideSign*(select(0.42,0.14,isCap)+clearNeed)*prox*weight;
          }
          let stopGap=select(select(0.65,0.24,isCap),1.10,isVeh||isMount);
          if(!stopped&&fwd>0.05&&gap<stopGap&&abs(lat)<(rSelf+ob.pos.w)*select(0.95,0.78,isCap)){
            let qCap=clamp(gap/stopGap,0.0,1.0);
            moveFrac=min(moveFrac,qCap);
            if(isStat||isVeh){solidBlocked=true;}
            else if(isMount){mountBlocked=true;}
          }
          if(pen>0.0){
            if(isStat){sawStatic=true;}
            if(isStat||isVeh){solidBlocked=true;}
            else if(isMount){mountBlocked=true;}
            let latPush=dot(sep,right0);
            let fwdPush=dot(sep,facing0);
            let capPushSide=select(1.0,select(-1.0,1.0,lat<0.0),abs(lat)>0.12);
            let pSign=select(select(sign(latPush),select(select(-1.0,1.0,lat<0.0),tieBias,abs(lat)<0.22),abs(latPush)<0.22),capPushSide,isCap);
            if(isCap){
              // Critically-damped human-paced shoulder yield ONLY on real torso contact (never raw pushRightM snap
              // and never backward-pushing a stationary citizen across a leg/indoors boundary!).
              if(!stopped||pen>0.14){
                pedSlideRightM+=pSign*(pen*0.52+0.02);
              }
              if(!stopped&&fwdPush<-0.20){moveFrac=min(moveFrac,0.22);}
            }else{
              pushRightM+=pSign*(pen+select(0.02,0.06,isStat))*select(0.75,0.95,isStat||isVeh);
              if(fwdPush<-0.18&&(!isMount||!oStopped)){pushFwdM-=pen*0.50;moveFrac=min(moveFrac,0.06);}
              else if(fwdPush<-0.18&&isMount&&oStopped){pushFwdM-=pen*0.18;moveFrac=min(moveFrac,0.18);}
            }
          }
        }
      }
      // Bounded stall-breaker releases mount pinches so narrow streets never deadlock permanently;
      // NEVER ghosts through solid monuments, wells, stalls, or ox-carts/wagons.
      let hardBlocked=solidBlocked;
      var stallS=select(0.0,clamp(fate.look,0.0,6.0),init&&!turnedAround);
      if(!stopped&&moveFrac<0.35&&!solidBlocked&&dt>0.0){stallS=min(stallS+dt*select(1.0,1.35,mountBlocked),6.0);}
      else if(dt>0.0){stallS=max(stallS-dt*1.8,0.0);}
      let escape=select(smoothstep(select(3.0,2.2,mountBlocked),select(4.6,3.6,mountBlocked),stallS),0.0,solidBlocked);
      moveFrac=max(moveFrac,escape*select(1.0,0.72,mountBlocked));
      let effPushFwd=select(pushFwdM*(1.0-escape),pushFwdM,solidBlocked);
      let onRigidDeck=baseCenter.onDeck>0.5;
      let maxLat=select(halfW,max(0.0,halfW-0.06),onRigidDeck);
      // Fold gentle pedestrian shoulder-glide into the critically damped target so ped-vs-ped passing is C1-smooth (zero jump/bounce!).
      let combinedSteer=steerRightM+clamp(pedSlideRightM,-0.85,0.85);
      let wantRightM=clamp(prefRightM+clamp(combinedSteer,-maxLat*1.35,maxLat*1.35),-maxLat,maxLat);
      let maxStep=dt*select(0.95,2.2,sawStatic||hardBlocked||mountBlocked);
      // Smooth critically-damped lateral glide strictly inside physical wall-to-wall halfW; raw pushRightM applies ONLY to rigid solids/vehicles/mounts.
      let smoothRightM=curRightM+clamp((wantRightM-curRightM)*(1.0-exp(-dt*select(3.4,5.4,sawStatic||hardBlocked||mountBlocked))),-maxStep,maxStep);
      let latBound=maxLat;
      let maxPushLat=dt*select(1.05,2.8,sawStatic||hardBlocked||mountBlocked);
      let finalRightM=clamp(smoothRightM+clamp(pushRightM,-maxPushLat,maxPushLat),-latBound,latBound);
      var finalLatM=finalRightM*going;
      // Derive heading & walking stride velocity from actual smoothed lateral motion so walkers turn and step rather than ice-skating sideways.
      let latVel=select(0.0,(finalRightM-curRightM)/max(dt,0.016),dt>1e-4);
      sidestepSpeed=select(0.0,abs(latVel),!isEngaged);
      // Persist any backward contact yield into fate.clock so metres never snaps forward again on the next frame!
      let backStep=select(0.0,clamp(effPushFwd,-dt*1.35,0.0),dt>0.0);
      var nowBlockedStop=false;
      // Safe lower bound on fate.clock shifts so yielding/backStep NEVER wraps inLeg backwards across 0
      // into the previous leg's indoors window (which would instantaneously vanish/teleport the citizen!).
      let maxClockBack=max(0.0,inLeg-0.08);
      if(isEngaged){
        // Halt firmly in place (zero lateral drift and zero hitch-clock leak) so the citizen stays
        // facing the captain until dismissed, angered, or excused, then resumes seamlessly afterward.
        if(engageHoldDt>0.0){fate.clock-=engageHoldDt;}
        if(init){finalLatM=curLatM;}
        stopped=true;
        sidestepSpeed=0.0;
        moveFrac=0.0;
      }else if(!stopped&&dt>0.0){
        var clockShift=0.0;
        if(moveFrac<0.995){clockShift-=dt*(1.0-moveFrac);}
        if(backStep<-1e-4){clockShift+=backStep/max(effSpeed,0.25);}
        let safeShift=max(clockShift,-maxClockBack);
        fate.clock+=safeShift;
        if(backStep<-1e-4){
          let safeBack=max(backStep,-maxClockBack*max(effSpeed,0.25));
          metres=clamp(metres+going*safeBack,0.0,w.length);
        }
        // Hysteretic stop/go threshold (only for real solid/vehicle/mount blocks; ped-vs-ped passes keep >= 0.26 stride!).
        let stopThresh=select(0.11,0.24,wasBlockedStop);
        if(moveFrac<stopThresh){stopped=true;nowBlockedStop=true;}
      }else if(!stopped&&backStep<-0.005){
        let safeShift=max(backStep/max(effSpeed,0.25),-maxClockBack);
        fate.clock+=safeShift;
        metres=clamp(metres+going*safeShift*max(effSpeed,0.25),0.0,w.length);
      }
      spot=wayAtOffset(w,metres,finalLatM);
      // Smooth physical body-turning into actual 2D velocity (including lateral sidesteps so walkers step into their turn instead of sliding sideways).
      let baseYaw=atan2(facing0.x,facing0.y);
      let movingLat=!isEngaged&&abs(latVel)>0.14;
      let effLatVel=clamp(latVel,-0.95,0.95)*smoothstep(0.14,0.52,abs(latVel))*select(0.62,0.90,stopped);
      let travelVec=facing0*max(select(0.45,0.24,stopped),select(effSpeed*moveFrac,0.0,stopped))+right0*effLatVel;
      let steerYaw=select(baseYaw,atan2(travelVec.x,travelVec.y),!stopped||movingLat);
      let squeezeAmt=select(0.0,clamp(1.0-max(minCloseGap,0.0)/0.42,0.0,1.0),!stopped&&minCloseGap<0.42);
      let smoothCloseSide=sign(closeLat)*smoothstep(0.14,0.38,abs(closeLat));
      var targetYaw=steerYaw-smoothCloseSide*0.18*squeezeAmt;
      if(isEngaged){
        let toEng=engageXZ-spot.position.xz;
        if(dot(toEng,toEng)>0.01){targetYaw=atan2(toEng.x,toEng.y);}
      }
      let prevYaw=select(baseYaw,fate.heading,init);
      let maxTurn=dt*select(2.2,4.8,isEngaged);
      bodyHeading=prevYaw+clamp(turnTo(prevYaw,targetYaw)*(1.0-exp(-dt*select(5.0,9.0,isEngaged))),-maxTurn,maxTurn);
      useBodyHeading=true;
      latM=finalLatM;
      fate.since=time;
      fate.lane=finalLatM;
      fate.going=going;
      fate.heading=bodyHeading;
      fate.look=stallS;
      fate.how=1u|select(0u,2u,nowBlockedStop);
      fates[id.x]=fate;
      if(id.x<WB_WALKER_MAX){
        let bFlags=WB_FLAG_ACTIVE|WB_FLAG_HUMAN|select(0u,WB_FLAG_STOPPED,stopped);
        worldBodies[WB_WALKER_BASE+id.x]=WorldBody(vec4f(spot.position.x+crowd.worldOffset.x,spot.position.y,spot.position.z+crowd.worldOffset.y,0.36),vec4f(bodyHeading,0.0,select(effSpeed*moveFrac,0.0,stopped),f32(bFlags)));
      }
    }
    }
  }else if(fate.mode==AFRAID){
    ran=clamp(age-${TOWN_STARTLE_S.toFixed(2)},0.0,fate.runFor);
    metres=clamp(fate.along+fate.going*fate.speed*ran,0.0,w.length);
    // From where they stood when it took them, across to the right hand of the way they now go: turning back on
    // their way takes them over to its other side.
    let middle=wayAtOffset(w,metres,0.0);
    latM=mix(fate.lane,going*w.side*middle.halfWidth,smoothstep(0.0,1.0,age));
    // Run to the end of the way and they are through the door, until it is over.
    hidden=ran>0.0&&(metres<=0.0||metres>=w.length)&&((w.flags>>select(2u,1u,going<0.0))&1u)==0u;
    spot=wayAtOffset(w,metres,latM);
  }else{
    // Falling or down: where they were when they were struck.
    spot=wayAtOffset(w,metres,latM);
  }
  var position=spot.position;
  let facing=spot.forward*going;
  var heading=select(atan2(facing.x,facing.y),bodyHeading,useBodyHeading);
  if(fate.mode>=FALLING){heading=fate.heading;}
  else if(fate.mode==AFRAID){
    if(fate.runFor>0.0){heading=fate.heading+turnTo(fate.heading,heading)*smoothstep(0.0,.3,age);}
    else if((fate.how&1u)==1u){heading=fate.heading;}
    else{heading=fate.heading+turnTo(fate.heading,fate.look)*smoothstep(0.0,.7,age)*(1.0-smoothstep(fate.until-.7,fate.until,age));}
  }
  // What the guns did since the last frame. Nearly always nothing, and then this costs one comparison.
  if(shots.count>0u&&fate.mode<FALLING){
    var fear=0.0;var danger=vec2f(0.0);var fearReach=1.0;var fearSeed=0.0;var fearBlast=0.0;var fearAway=1e6;
    var struck=false;var directHit=false;var hitSeed=1.0;var hitProx=1.0;var fallsTo=vec2f(0.0,1.0);
    let bodyTop=select(${BODY_HEIGHT_M.toFixed(3)},2.38,isMounted);
    for(var k=0u;k<shots.count;k++){
      let shot=shots.list[k];
      let line=shot.end-shot.start;
      let flat=dot(line.xz,line.xz);
      let toStart=shot.start.xz-position.xz;
      let t=select(0.0,clamp(-dot(toStart,line.xz)/flat,0.0,1.0),flat>1e-6);
      let nearest=toStart+line.xz*t;
      let y=shot.start.y+line.y*t;
      let away=length(vec3f(nearest.x,max(max(position.y-y,y-position.y-bodyTop),0.0),nearest.y));
      let effStrike=shot.strike+select(0.0,0.42,isMounted&&shot.strike>0.0);
      if(!hidden){
        if(away<effStrike){
          struck=true;directHit=true;hitSeed=shot.seed;hitProx=1.0;fallsTo=line.xz;
        }else if(away<shot.blast&&townRoll(id.x,shot.seed)<${TOWN_BLAST_CHANCE.toFixed(2)}*(1.0-away/shot.blast)){
          struck=true;hitSeed=shot.seed;hitProx=clamp(1.0-away/max(shot.blast,0.1),0.25,1.0);fallsTo=-nearest;
        }
      }
      let closeness=1.0-away/shot.reach;
      if(closeness>fear){fear=closeness;danger=position.xz+nearest;fearReach=shot.reach;fearSeed=shot.seed;fearBlast=shot.blast;fearAway=away;}
    }
    if(struck){
      // Half go down on their face and half on their back, and the shot or blast flings them along its path.
      let onBack=select(1u,0u,townRoll(id.x,7.0)<.5);
      let throwDir0=normalize(fallsTo+vec2f(1e-4,0.0));
      let perpDir=vec2f(-throwDir0.y,throwDir0.x)*(townRoll(id.x,hitSeed+5.0)-0.5)*select(0.28,0.42,directHit);
      let throwDir=normalize(throwDir0+perpDir);
      let throwSpeed=select((3.4+townRoll(id.x,hitSeed+6.0)*4.2)*hitProx,4.6+townRoll(id.x,hitSeed+6.0)*3.8,directHit);
      let throwVy=select((1.9+townRoll(id.x,hitSeed+8.0)*2.1)*hitProx,2.4+townRoll(id.x,hitSeed+8.0)*1.9,directHit);
      let rInj=townRoll(id.x,hitSeed+9.0);
      var injuryKind=0u;
      if(directHit){
        if(rInj<0.72){injuryKind=1u+(u32(rInj*100.0)%5u);}
        else if(rInj<0.92){injuryKind=6u+(u32(rInj*100.0)&1u);}
      }else{
        if(rInj<0.38){injuryKind=1u+(u32(rInj*100.0)%4u);}
        else if(rInj<0.68){injuryKind=6u+(u32(rInj*100.0)&1u);}
      }
      let wound4=min(15u,u32((11.0+townRoll(id.x,hitSeed+10.0)*4.9)*max(0.75,hitProx)));
      let scorch4=min(15u,u32((7.0+townRoll(id.x,hitSeed+11.0)*8.9)*max(0.60,hitProx)));
      let seed3=u32(townRoll(id.x,hitSeed+12.0)*7.99)&7u;
      let dmgCode=injuryKind|(wound4<<3u)|(scorch4<<7u)|(seed3<<11u);
      let toward=fallsTo*select(-1.0,1.0,onBack==0u)+vec2f(1e-4,0.0);
      if(mountPosApplied){
        // A rider goes down from where the horse carried them: as far along the way as it has walked, which its own
        // delays put behind the clock's place (and on the leg it is still on, whichever lies nearer it), and as far
        // aside of the way as its steering took it.
        let outAt=wayAtOffset(w,walked,0.0);
        let backAt=wayAtOffset(w,w.length-walked,0.0);
        var under=backAt;
        metres=w.length-walked;
        if(distance(position.xz,outAt.centerXZ)<=distance(position.xz,backAt.centerXZ)){under=outAt;metres=walked;}
        latM=dot(position.xz-under.centerXZ,vec2f(under.forward.y,-under.forward.x));
      }
      fate.how=onBack|(dmgCode<<1u);
      fate.until=throwDir.x*throwSpeed;
      fate.runFor=throwDir.y*throwSpeed;
      fate.speed=throwVy;
      fate.look=f32(dmgCode);
      fate.mode=FALLING;fate.since=time;fate.along=metres;fate.going=going;fate.lane=latM;fate.heading=atan2(toward.x,toward.y);
      // Their day runs by its own clock only while they are about, so the hour they fell is kept in its place.
      fate.clock=crowd.hours;
      heading=fate.heading;age=0.0;
      fates[id.x]=fate;
    }else if(!isMounted&&!isCaravanPose&&fear>0.0&&townRoll(id.x,fearSeed+1.0)<min(1.0,fear*${TOWN_REACT_GAIN.toFixed(2)})){
      let settle=${TOWN_SETTLE_S[0].toFixed(1)}+fear*${TOWN_SETTLE_S[1].toFixed(1)}+townRoll(id.x,fearSeed+2.0)*${TOWN_SETTLE_S[2].toFixed(1)};
      if(fate.mode==AFRAID&&(age<1.0||hidden||(fate.how&1u)==1u)){
        // Already going, or already down in a doorway: it only takes them longer to get over it.
        fate.until=max(fate.until,age+settle);
      }else{
        let sample=min(u32(max(metres/${ROUTE_STEP_M.toFixed(4)},0.0)),w.count-1u);
        let onward=distance(route[w.first+min(sample+${TOWN_LOOK_AHEAD}u,w.count-1u)].xz,danger);
        let backward=distance(route[w.first+u32(max(i32(sample)-${TOWN_LOOK_AHEAD},0))].xz,danger);
        // Nowhere along their way leads from it, or they just freeze: they get down where they are.
        let cornered=max(onward,backward)+${TOWN_CORNERED_M.toFixed(1)}<distance(position.xz,danger);
        let onlyLooks=fear<${TOWN_ONLY_LOOKS.toFixed(2)};
        let cowers=!onlyLooks&&(cornered||townRoll(id.x,fearSeed+3.0)<${TOWN_COWER_SHARE.toFixed(2)});
        let toDanger=danger-position.xz+vec2f(1e-4,0.0);
        var survDmg=0u;
        if(fearBlast>0.0&&fearAway<fearBlast*1.45&&!onlyLooks){
          let wProx=clamp(1.0-fearAway/(fearBlast*1.45),0.20,1.0);
          let sInj=select(0u,6u+(id.x&1u),wProx>0.55&&townRoll(id.x,fearSeed+9.0)<0.35);
          let sWound=min(12u,max(4u,u32((6.0+townRoll(id.x,fearSeed+10.0)*6.5)*wProx)));
          let sScorch=min(13u,max(3u,u32((5.0+townRoll(id.x,fearSeed+11.0)*8.0)*wProx)));
          let sSeed=u32(townRoll(id.x,fearSeed+12.0)*7.99)&7u;
          survDmg=sInj|(sWound<<3u)|(sScorch<<7u)|(sSeed<<11u);
        }
        fate.how=select(0u,1u,cowers);
        fate.mode=AFRAID;fate.since=time;fate.along=metres;fate.lane=latM;fate.heading=heading;
        fate.look=select(atan2(toDanger.x,toDanger.y),f32(survDmg),!onlyLooks);
        fate.speed=${TOWN_RUN_SPEEDS[0].toFixed(2)}+townRoll(id.x,fearSeed+4.0)*${(TOWN_RUN_SPEEDS[1] - TOWN_RUN_SPEEDS[0]).toFixed(2)};
        if(cowers||onlyLooks){
          fate.going=going;fate.runFor=0.0;fate.until=select(settle,settle*.3,onlyLooks);
        }else{
          // Far enough to be out of its reach, which is further for those nearest it.
          fate.going=select(-1.0,1.0,onward>=backward);
          fate.runFor=max(${TOWN_LEAST_RUN_S.toFixed(1)},fearReach*fear*1.2/fate.speed);
          fate.until=fate.runFor+settle;
        }
      }
      fates[id.x]=fate;
    }
  }
  if(fate.mode>=FALLING){
    let fallSpan=${(TOWN_FALL_FRAMES / TOWN_FALL_RATE).toFixed(3)};
    let throwAge=select(min(age,fallSpan),fallSpan,fate.mode==DOWN);
    let vHoriz=vec2f(fate.until,fate.runFor);
    let vy0=max(0.0,fate.speed);
    let g=9.81;
    let tAirFlat=clamp(2.0*vy0/g,0.28,0.96);
    let rightVec=vec2f(spot.forward.y,-spot.forward.x);
    let endXZ=spot.position.xz+vHoriz*(tAirFlat+0.16);
    let endLat=abs(dot(endXZ-spot.centerXZ,rightVec));
    let onPierWay=(w.flags&8u)!=0u && spot.position.y>1.75 && spot.position.y<6.8 && spot.halfWidth<1.35;
    let overPier=onPierWay && endLat>(spot.halfWidth+2.6);
    if(overPier){
      let seaY=seaLevel();
      let tSplash=clamp((vy0+sqrt(max(0.0,vy0*vy0+2.0*g*max(0.0,spot.position.y-(seaY-0.10)))))/g,0.32,1.20);
      let flyT=min(throwAge,tSplash);
      let waterT=max(0.0,throwAge-tSplash);
      let waterMax=max(1e-4,1.0-exp(-(fallSpan-tSplash)*4.5));
      let driftT=select(0.0,clamp((1.0-exp(-waterT*4.5))/waterMax,0.0,1.0)*0.10,waterT>0.0);
      let arcY=spot.position.y+vy0*flyT-0.5*g*flyT*flyT;
      let bobY=seaY-0.10+0.04*sin(time*2.2+f32(id.x)*0.73);
      position=vec3f(spot.position.x+vHoriz.x*(flyT+driftT),select(arcY,bobY,throwAge>=tSplash),spot.position.z+vHoriz.y*(flyT+driftT));
    }else{
      let flyT=min(throwAge,tAirFlat);
      let groundT=max(0.0,throwAge-tAirFlat);
      let slideMax=max(1e-4,1.0-exp(-(fallSpan-tAirFlat)*5.0));
      let slideT=select(0.0,clamp((1.0-exp(-groundT*5.0))/slideMax,0.0,1.0)*0.16,groundT>0.0);
      let dispXZ=vHoriz*(flyT+slideT);
      let alongDelta=dot(dispXZ,spot.forward);
      let landSpot=wayAtOffset(w,clamp(metres+alongDelta,0.0,w.length),latM);
      let latSlopeLift=select(0.0,min(0.45,abs(dot(dispXZ,rightVec))*0.09)+0.06,spot.position.y>0.05);
      let groundY=select(spot.position.y,max(spot.position.y,landSpot.position.y)+latSlopeLift,spot.position.y>0.05);
      let baseY=mix(spot.position.y,groundY,clamp(throwAge/max(tAirFlat,0.01),0.0,1.0));
      let saddleDrop=select(0.0,0.62*(1.0-clamp(throwAge/max(tAirFlat,0.01),0.0,1.0)),isMounted);
      let arcY=max(0.0,saddleDrop+vy0*flyT-0.5*g*flyT*flyT);
      let bounceY=select(0.0,sin(groundT/0.24*3.14159)*min(0.18,vy0*0.045),groundT>0.0 && groundT<0.24);
      position=vec3f(spot.position.x+dispXZ.x,baseY+select(arcY,bounceY,throwAge>=tAirFlat),spot.position.z+dispXZ.y);
    }
  }
  if(hidden){return;}
  // Shift from unshifted port coordinates into live camera-world space (matches terrain worldOffset during warp).
  let worldPos=vec3f(position.x+crowd.worldOffset.x,position.y,position.z+crowd.worldOffset.y);
  // Drawn on the ground the land draws there (js/continuum-ground.js) where they walk natural terrain; never on rigid
  // architectural decks (stone quays, timber piers, or masonry bridges) nor in the sea.
  let dry=worldPos.y>seaLevel()-0.02;
  let onArchDeck=mountPosApplied||spot.onDeck>0.5||((w.flags&8u)!=0u&&worldPos.y>1.75&&worldPos.y<6.8&&spot.halfWidth<1.40);
  var placedPos=worldPos;
  if(dry&&!onArchDeck){placedPos.y+=max(continuumGroundLift(worldPos.xz),-0.55);}
  let centerY=select(${(BODY_HEIGHT_M * 0.5).toFixed(3)},1.40,isMounted&&fate.mode==ABOUT);
  let relative=placedPos+vec3f(0.0,centerY,0.0)-F.camPos.xyz;
  // Those out of sight are kept only for the shadow they may cast into it, and are never drawn themselves.
  let boundR=select(select(${BODY_BOUND_M.toFixed(2)},1.95,isMounted),${LYING_BOUND_M.toFixed(2)},fate.mode>=FALLING);
  let seen=inFrustum(relative,boundR);
  if(!seen&&(length(relative)>=${SHADOW_NEAR_M.toFixed(1)}||!inFrustum(relative,${SHADOW_MARGIN_M.toFixed(1)}))){return;}
  let realAge=(w.flags>>8u)&127u;
  let lifeStage=humanLifeStageFromAge(realAge,id.x,true,isMounted);
  let bodyScale=lifeStage.x;
  // The age their record carries: the board's own, or the one this life stage was drawn at, so the stand that draws
  // them (js/wgsl/crew-continuum.js) gives a child's height a child's proportions and guesses no stage of its own.
  let shownAge=select(realAge,u32(clamp(round(lifeStage.w),1.0,127.0)),realAge==0u);
  let model=w.flags&1u;
  let plain=crowd.clips[model*3u];let fright=crowd.clips[model*3u+1u];let fall=crowd.clips[model*3u+2u];
  let wcA=crowd.workClips[model*3u];let wcB=crowd.workClips[model*3u+1u];let wcC=crowd.workClips[model*3u+2u];
  let workClipId=(w.flags>>16u)&15u;
  let heldPropSlot=(w.flags>>20u)&63u;
  let propAttach=(w.flags>>26u)&3u;
  let workWhileWalk=(w.flags&${WALKER_WORK_WALKING_BIT >>> 0}u)!=0u;
  var first=plain.z;var frames=plain.w;var frame=0.0;var looped=true;var activeWork=false;
  let breathing=(time+w.phase*97.0)*20.0;
  if(fate.mode==ABOUT){
    if(isMounted){
      let packedRide=(crowd.ride>>(model*16u))&65535u;
      first=fall.z+fall.w;
      frames=select(packedRide,plain.w,packedRide==0u);
      var cycle=walked/${TOWN_RIDE_CYCLE_METRES.toFixed(3)}+w.phase*7.0;
      if(stopped){cycle=breathing/(f32(frames)*2.5);}
      frame=fract(cycle)*f32(frames);
    }else if(!isEngaged&&workClipId==1u&&propAttach==1u&&wcA.y>0u&&(workWhileWalk||!stopped)){
      // Two-hand waist/belly cradle (crate / grain sack / cloth bale / keg barrel / large basket); one-handed
      // side-hung buckets (propAttach==0) fall through to natural Walk/Idle so the carrying arm hangs at the side!
      first=wcA.x;frames=wcA.y;activeWork=true;
      var cycle=walked/(${CREW_WALK_CYCLE_METRES.toFixed(3)}*bodyScale)+w.phase*7.0;
      if(stopped){cycle=0.05*sin(breathing*0.08)+0.25;}
      frame=fract(cycle)*f32(frames);
    }else if(!isEngaged&&workClipId==4u&&wcB.w>0u){
      // Plowman walking behind twin wooden plow handles.
      first=wcB.z;frames=wcB.w;activeWork=true;
      var cycle=walked/(${CREW_WALK_CYCLE_METRES.toFixed(3)}*bodyScale)+w.phase*7.0;
      if(stopped){cycle=0.04*sin(breathing*0.08);}
      frame=fract(cycle)*f32(frames);
    }else if(!isEngaged&&workClipId==5u&&wcC.y>0u&&!stopped){
      // Walking with upright shepherd's crook / bread peel / long pole.
      first=wcC.x;frames=wcC.y;activeWork=true;
      var cycle=walked/(${CREW_WALK_CYCLE_METRES.toFixed(3)}*bodyScale)+w.phase*7.0;
      frame=fract(cycle)*f32(frames);
    }else if(!isEngaged&&stopped&&workClipId==3u&&wcB.y>0u){
      // Active rhythmic tool swing (hammering, chopping, hoeing, reaping at site/shop/field).
      first=wcB.x;frames=wcB.y;activeWork=true;
      frame=fract((time*0.78+w.phase*13.0))*f32(frames);
    }else if(!isEngaged&&stopped&&(workClipId==2u||(isVendor&&workClipId==0u))&&wcA.w>0u){
      // Active standing bench/shop/market-stall work cycle.
      first=wcA.z;frames=wcA.w;activeWork=true;
      frame=fract((time*0.52+w.phase*11.0))*f32(frames);
    }else{
      // A stride's frame follows the ground covered, scaled by leg length (bodyScale) so children's feet never slide!
      // While sidestepping around the captain or another person, keep walking steps active instead of sliding in Idle.
      let effWalked=walked+select(0.0,time*min(sidestepSpeed,0.95),stopped&&sidestepSpeed>0.14);
      var cycle=effWalked/(${CREW_WALK_CYCLE_METRES.toFixed(3)}*bodyScale)+w.phase*7.0;
      if(stopped&&sidestepSpeed<=0.14){first=plain.x;frames=plain.y;cycle=breathing/f32(frames);}
      frame=fract(cycle)*f32(frames);
    }
  }else if(fate.mode==AFRAID){
    if(ran>0.0&&ran<fate.runFor&&metres>0.0&&metres<w.length){
      first=fright.x;frames=fright.y;
      frame=fract(ran*fate.speed/(${TOWN_RUN_CYCLE_METRES.toFixed(3)}*bodyScale)+w.phase*7.0)*f32(frames);
    }else if((fate.how&1u)==1u){
      // Down as it begins and up again as it ends.
      first=fright.z;frames=fright.w;looped=false;
      frame=min(age,fate.until-age)*${CLIP_FRAMES_PER_SECOND.toFixed(1)};
    }else{
      first=plain.x;frames=plain.y;
      frame=fract(breathing/f32(frames))*f32(frames);
    }
  }else{
    let onBack=(fate.how&1u)==1u;
    first=select(fall.x,fall.z,onBack);frames=select(fall.y,fall.w,onBack);looped=false;
    frame=select(age*${TOWN_FALL_RATE.toFixed(1)},f32(frames),fate.mode==DOWN);
  }
  frame=clamp(frame,0.0,f32(frames)-select(1.0,.001,looped));
  let whole=min(u32(frame),frames-1u);
  let after=select(min(whole+1u,frames-1u),(whole+1u)%frames,looped);
  let dmgCode=select(select(0u,u32(max(0.0,fate.look)),fate.mode==AFRAID&&(fate.runFor>0.0||fate.how==1u)),fate.how>>1u,fate.mode>=FALLING);
  let blend=select(fract(frame),0.0,fate.mode==DOWN);
  // Kept, in the run of their body's people: everyone kept is posed, and the cut decides who is drawn and how.
  // When total simulated residents exceed the active posed pool (e.g. 100,000-resident Lisbon), prioritize near,
  // mounted, and fallen people with deterministic distance thinning beyond 95 m and a race-free atomic CAS cap.
  let bodyCap=select(crowd.caps.x,crowd.caps.y,model==1u);
  let totalCap=crowd.caps.x+crowd.caps.y;
  let isDense=bodyCap>0u&&crowd.caps.z>totalCap;
  let distCam=length(relative);
  let isPriority=distCam<95.0||isMounted||isCaravanPose||isVendor||isEngaged||fate.mode>=FALLING||dmgCode>0u;
  if(isDense&&!isPriority){
    let capRatio=f32(totalCap)/max(f32(crowd.caps.z),1.0);
    let farFade=1.0-smoothstep(95.0,220.0,distCam);
    let distScale=220.0/max(distCam,220.0);
    let farProb=clamp(capRatio*distScale*distScale*1.6,0.012,0.40);
    let keepProb=mix(farProb,1.0,farFade);
    if(townRoll(id.x,31.0)>keepProb){return;}
  }
  let slotLimit=select(0xffffffffu,select(max(1u,(bodyCap*3u)/4u),bodyCap,isPriority||!isDense),bodyCap>0u);
  var kept=0u;
  loop{
    let cur=atomicLoad(&counts[model*${TOWNSFOLK_DISPATCH_WORDS}u]);
    if(cur>=slotLimit){return;}
    let res=atomicCompareExchangeWeak(&counts[model*${TOWNSFOLK_DISPATCH_WORDS}u],cur,cur+1u);
    if(res.exchanged){kept=cur;break;}
  }
  let c=cos(heading)*bodyScale;let s=sin(heading)*bodyScale;
  // Turned by their heading about the vertical and scaled by their base height (children 0.64..0.82, adults 0.92..1.09).
  let transform=mat4x4f(vec4f(c,0.0,-s,0.0),vec4f(0.0,bodyScale,0.0,0.0),vec4f(s,0.0,c,0.0),vec4f(placedPos,1.0));
  // The fallen and the hurt are cut finer, mounted riders carry bit 0, bits 8..14 carry their age,
  // bits 17..31 carry actor-local hill slope (pitch + roll) for GPU uphill/downhill posture balance, and sea walkers are wet.
  var slopeBits=0u;
  if(fate.mode==ABOUT&&!isMounted&&dry&&!onArchDeck&&w.count>=2u){
    let sAlong=metres/${ROUTE_STEP_M.toFixed(4)};
    let si=min(u32(max(sAlong,0.0)),w.count-2u);
    let sFrac=clamp(sAlong-f32(si),0.0,1.0);
    let sr0=route[w.first+si];
    let sr1=route[w.first+si+1u];
    let segLen=max(length(sr1.xz-sr0.xz),0.25);
    let rPitch=clamp((sr1.y-sr0.y)/segLen,-0.55,0.55);
    let rCross=clamp(mix(decodeRouteW(sr0.w).y,decodeRouteW(sr1.w).y,sFrac),-0.55,0.55);
    let rFwd=spot.forward;
    let rRight=vec2f(rFwd.y,-rFwd.x);
    let gradXZ=rFwd*rPitch+rRight*rCross;
    let aFwd=vec2f(sin(heading),cos(heading));
    let aLeft=vec2f(cos(heading),-sin(heading));
    let sp=clamp(atan(dot(gradXZ,aFwd)),-0.52,0.52);
    let sr=clamp(atan(dot(gradXZ,aLeft)),-0.45,0.45);
    if(abs(sp)>0.02||abs(sr)>0.02){
      let qp=u32(clamp(round((sp/0.55)*63.0+63.0),0.0,126.0));
      let qr=u32(clamp(round((sr/0.55)*63.0+63.0),0.0,126.0));
      slopeBits=0x20000u|(qp<<18u)|(qr<<25u);
    }
  }
  let important=select(0u,${CREW_CONTINUUM_ORDER_IMPORTANT}u,distCam<16.0||fate.mode>=FALLING||dmgCode>0u||isEngaged)|select(0u,${CREW_CONTINUUM_ORDER_MOUNTED}u,isMounted)|(shownAge<<8u)|slopeBits;
  let wet=select(0u,${TOWNSFOLK_SEA_MOISTURE}u,!dry);
  let showHeld=fate.mode==ABOUT&&!isMounted&&!isEngaged&&(heldPropSlot>0u)&&(activeWork||workWhileWalk||workClipId==2u||workClipId==3u||workClipId==5u);
  let heldPacked=select(0u,heldPropSlot|(propAttach<<6u)|(select(0u,1u,activeWork)<<8u),showHeld);
  placed[select(0u,crowd.second,model==1u)+kept]=CrewPlaced(transform,vec4u(first+whole,first+after,first+whole,model*crowd.looks+w.look%crowd.looks),vec4f(blend,0.0,f32(heldPacked),f32(workClipId)),vec4u(id.x,dmgCode,important,wet));
}
`;
export const TOWNSFOLK_RESET = /* wgsl */ `
@group(0) @binding(0) var<storage,read_write> counts:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
  if(id.x<${TOWNSFOLK_MODELS}u){counts[id.x*${TOWNSFOLK_DISPATCH_WORDS}u]=0u;}
  let total=arrayLength(&counts);
  for(var i=${TOWN_GRID_HEADS_OFFSET}u+id.x;i<total;i+=64u){
    counts[i]=0xffffffffu;
  }
}
`;
