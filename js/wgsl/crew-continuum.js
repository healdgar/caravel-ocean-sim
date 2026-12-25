// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The people continuum's GPU side (js/crew-continuum.js, js/crew-continuum-draw.js). A person is a record of the one
// cut's SKINNED kind (js/wgsl/continuum-kinds.js): the cut, its lists, its handoffs, its shadow and its capture under
// water are the one continuum's (js/wgsl/continuum-cut.js). This supplies the pass that poses people placed on the GPU
// into the crew's joints and actors, the stand that turns those joints and actors into each person's record and pose
// data, the stands that dress each person in their hair and in a garment over their body, and the crew's material.
import { ENV_MIPS, FRAME_WGSL } from './common.js';
import { CREW_JOINT_BLEND_WGSL, crewRenderWGSL } from './crew.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { SKINNED_POSE_WGSL, skinnedPoseVec4s } from './skinned-pose.js';
import { continuumGroundWGSL } from '../continuum-ground.js';
import { CONTINUUM_HEADER, CONTINUUM_KIND, CONTINUUM_STREAMS } from '../continuum-format.js';
import { CREW_JOINT_COUNT, CREW_JOINT_PARENTS, CREW_SLOT } from '../crew-skeleton.js';
import { CREW_CONTINUUM_RIG_VEC4S, CREW_CONTINUUM_WEAR_VEC4S, CREW_RIG_REST_OFFSET } from '../crew-continuum.js';
import { HUMAN_MORPH_WGSL } from './human-morph.js';
import { HUMAN_GENOME_PHENO_BIT, HUMAN_GENOME_WGSL, HUMAN_PHENOTYPE_VEC4S } from './human-genome.js';
import { HUMAN_BIOMECHANICS_WGSL } from './human-skeleton-206.js';

// What the GPU is told of a person, beside their joints and actor record (the batch's orders): bit 0 marks a mounted
// horseback rider, bit 1 as CREW_CONTINUUM_ORDER_IMPORTANT says; above the low two bits, when not 0, who they are plus
// one. Where people are compacted afresh each frame their slot changes, and the hash that thins them and splits their
// samples follows who they are, so no one flickers as others come and go.
export const CREW_CONTINUUM_ORDER_MOUNTED = 1;    // riding astride a horse: stays adult/youth & wears riding breeches
export const CREW_CONTINUUM_ORDER_IMPORTANT = 2;  // wounded, spoken to or aimed at: cut at the core's CONTINUUM_IMPORTANT
export const CREW_CONTINUUM_AGE_SHIFT = 2;        // bits 2..8: exact board age in years (0 = fallback deterministic life stage)
export const CREW_CONTINUUM_IDENTITY_SHIFT = 9;   // bits 9..31: stable person identity + 1 (8.3M unique IDs)
export const CREW_STAND_FLAG_CLOTHED = 4;         // run.flags bit 2: garments drawn over the body (gates its under-cloth inset); no batch sets it now
// Reserved 23-bit speaker identity for the captain's First Mate (shared ashore & aboard so one speaker target works seamlessly).
export const CREW_FACE_SPEAKER_MATE_ID = 0x3F0001;
// Shared per-device GPU facial expression, asymmetry, gaze, blink, lip-sync, co-speech gestures & 4-slot multiplayer emotes (24 vec4 = 384 bytes).
export const CREW_FACE_UNIFORM_FLOATS = 96;
// A person's pose data in its scene's pose buffer: the SKINNED kind's head, every joint's rows and posed sphere,
// the 16-vec4f evaluated diploid genomic phenotype & live FACS musculature tail, plus 1 vec4f per-body measured
// rest-space facial eye anchor (faceX, eyeY, eyeZ, ipdHalf) — zero extra render storage buffers.
// Each person's pose data is the 93 skinning joints (373 vec4f), followed by the 16-vec4f evaluated diploid genomic
// phenotype & live FACS musculature tail, 1 vec4f per-body measured rest-space eye anchor, and 4 vec4f live MRI-calibrated
// postcranial anatomical muscle activations (16 channels driving dynamic skin bulging & Jacobian normal relief).
export const CREW_MUSCLE_VEC4S = 4;
export const CREW_CONTINUUM_POSE_VEC4S = skinnedPoseVec4s(CREW_JOINT_COUNT) + HUMAN_PHENOTYPE_VEC4S + 1 + CREW_MUSCLE_VEC4S;
// How far a severed person's points may stray from their joints' bounds: a forearm, shin or head drawn in to its stump
// is carried by the stump's joint and the one it hung from at once.
const CREW_CONTINUUM_SEVERED_SLACK = 0.6;

// --------------------------------------------------------------------------------------------- posing people placed on the GPU
// People whose place and pose a compute pass works out (the townsfolk, a vessel's deck hands) are written as one record
// each, compacted by who is kept, and this pass turns each record into the joints and actor the stand reads, as the
// crew's own passes write them for the ship's company. One workgroup a person, dispatched from the count the placing
// pass kept, so nothing on the CPU knows how many there are.
//   transform  where the person stands, metres and radians in the world (or the hull's frame, if the batch has one)
//   frames     (clip frame A, frame B, brace frame, look)
//   blend      (A toward B, toward the brace frame, unused, unused)
//   who        (identity, damage, orders, moisture slot): damage is injury | wound << 3 | scorch << 7 | seed << 11,
//              orders bit 1 cuts them finer, and the moisture slot is the first of four the drawing reads.
export const CREW_CONTINUUM_PLACED_WORDS = 28;
// A look: shirt, trousers, skin (w the body: 0 a man's, 1 a woman's), hair (w the dress / DRESS_MASK_SCALE) and face.
export const CREW_CONTINUUM_LOOK_WORDS = 20;
export const CREW_CONTINUUM_PLACED_WGSL = /* wgsl */`
struct CrewPlaced { transform:mat4x4f, frames:vec4u, blend:vec4f, who:vec4u };
`;
// What a wound takes off, in slots of the skeleton: the joint it parts at and every joint that hangs from it. Each joint
// is followed in the skin order by all its descendants, so they are one run, ended by the first joint whose parent comes
// before the one parted. Injury 1 takes off the left forearm, 2 the right, 3 and 4 the left and right shins, 5 the
// head; 6 and 7 break the left and right arm at the elbow.
const CREW_CONTINUUM_SEVERED = Object.freeze(['lowerarm_l', 'lowerarm_r', 'calf_l', 'calf_r', 'neck_01'].map((name) => {
  const first = CREW_SLOT[name];
  let last = first;
  while (last + 1 < CREW_JOINT_COUNT && CREW_JOINT_PARENTS[last + 1] >= first) last++;
  return Object.freeze([first, last]);
}));
export function crewContinuumPoseWGSL() {
  const N = CREW_JOINT_COUNT, run = ([first, last]) => `vec2u(${first}u,${last}u)`;
  return CREW_JOINT_BLEND_WGSL + CREW_CONTINUUM_PLACED_WGSL + /* wgsl */`
struct CrewActor { transform:mat4x4f, shirt:vec4f, trousers:vec4f, skin:vec4f, hair:vec4f, face:vec4f };
struct CrewLook { shirt:vec4f, trousers:vec4f, skin:vec4f, hair:vec4f, face:vec4f };
struct CrewPoseRun { first:u32, unused0:u32, unused1:u32, unused2:u32 };
@group(0) @binding(0) var<storage,read> placed:array<CrewPlaced>;
@group(0) @binding(1) var<storage,read> palettes:array<mat4x4f>;
@group(0) @binding(2) var<storage,read> looks:array<CrewLook>;
@group(0) @binding(3) var<storage,read> rest:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> joints:array<mat4x4f>;
@group(0) @binding(5) var<storage,read_write> actors:array<CrewActor>;
@group(0) @binding(6) var<storage,read_write> orders:array<u32>;
@group(0) @binding(7) var<uniform> poseRun:CrewPoseRun;
var<workgroup> crewPosed:array<mat4x4f,${N}>;
fn crewPoseSevered(injury:u32)->vec2u {
  switch injury {
    case 1u: { return ${run(CREW_CONTINUUM_SEVERED[0])}; }
    case 2u: { return ${run(CREW_CONTINUUM_SEVERED[1])}; }
    case 3u: { return ${run(CREW_CONTINUUM_SEVERED[2])}; }
    case 4u: { return ${run(CREW_CONTINUUM_SEVERED[3])}; }
    case 5u: { return ${run(CREW_CONTINUUM_SEVERED[4])}; }
    default: { return vec2u(1u,0u); }
  }
}
fn crewPoseBroken(injury:u32)->vec2u {
  if(injury==6u){return ${run(CREW_CONTINUUM_SEVERED[0])};}
  if(injury==7u){return ${run(CREW_CONTINUUM_SEVERED[1])};}
  return vec2u(1u,0u);
}
fn crewPivotRotXZ(pivot:vec3f,rx:f32,rz:f32,dropY:f32)->mat4x4f {
  let cx=cos(rx);let sx=sin(rx);
  let cz=cos(rz);let sz=sin(rz);
  let c0=vec3f(cz,sz,0.0);
  let c1=vec3f(-sz*cx,cz*cx,sx);
  let c2=vec3f(sz*sx,-cz*sx,cx);
  let t=pivot+vec3f(0.0,dropY,0.0)-(c0*pivot.x+c1*pivot.y+c2*pivot.z);
  return mat4x4f(vec4f(c0,0.0),vec4f(c1,0.0),vec4f(c2,0.0),vec4f(t,1.0));
}
@compute @workgroup_size(64) fn crewContinuumPose(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32){
  let person=group.x;
  let slot=poseRun.first+person;
  if(slot>=arrayLength(&placed)){return;}
  let at=placed[slot];
  // The clip's two frames, blended about each joint's own place at rest, and then toward the brace.
  for(var j=lane;j<${N}u;j+=64u){
    let pivot=rest[j].xyz;
    var m=palettes[at.frames.x*${N}u+j];
    if(at.blend.x>0.0&&at.frames.y!=at.frames.x){m=crewBlendJoint(m,palettes[at.frames.y*${N}u+j],at.blend.x,pivot);}
    if(at.blend.y>0.0){m=crewBlendJoint(m,palettes[at.frames.z*${N}u+j],at.blend.y,pivot);}
    crewPosed[j]=m;
  }
  workgroupBarrier();
  // Gravity-plumb GPU sea-legs (trade/harbor vessel crews via live hull matrix tilt) & hill slope balance
  // (townsfolk via packed terrain slope in who.z bits 17..31). Zero extra storage buffers; feet stay planted.
  let c0Len=max(length(at.transform[0].xyz),1e-4);
  let c2Len=max(length(at.transform[2].xyz),1e-4);
  let shipRoll=asin(clamp(at.transform[0].y/c0Len,-0.65,0.65));
  let shipPitch=asin(clamp(at.transform[2].y/c2Len,-0.65,0.65));
  let shipTilt=length(vec2f(shipRoll,shipPitch));
  let isSeatedShip=(at.who.z&0x10000u)!=0u;
  let hasSlope=(at.who.z&0x20000u)!=0u;
  let slopePitch=select(0.0,((f32((at.who.z>>18u)&127u)-63.0)/63.0)*0.55,hasSlope);
  let slopeRoll=select(0.0,((f32((at.who.z>>25u)&127u)-63.0)/63.0)*0.55,hasSlope);
  var lowRx=0.0;var lowRz=0.0;var upRx=0.0;var upRz=0.0;var hdRx=0.0;var hdRz=0.0;var dropY=0.0;
  var balArmL=0.0;var balArmR=0.0;
  if(shipTilt>0.015){
    let seaGain=select(1.0,0.42,isSeatedShip);
    // Distribute gravity-plumb counter-lean cleanly across pelvis/lumbar -> thoracic -> neck/head horizon stabilization.
    lowRx=clamp(shipPitch*0.38*seaGain,-0.28,0.28);
    lowRz=clamp(-shipRoll*0.42*seaGain,-0.32,0.32);
    upRx=clamp(shipPitch*0.36*seaGain,-0.26,0.26);
    upRz=clamp(-shipRoll*0.38*seaGain,-0.30,0.30);
    hdRx=clamp(shipPitch*0.14*seaGain,-0.14,0.14);
    hdRz=clamp(-shipRoll*0.14*seaGain,-0.16,0.16);
    if(!isSeatedShip){
      dropY=-min(0.068,shipTilt*shipTilt*0.32);
      let armSpread=clamp((abs(shipRoll)-0.08)*0.52,0.0,0.26);
      balArmL=armSpread*select(0.45,1.0,shipRoll>0.0);
      balArmR=armSpread*select(0.45,1.0,shipRoll<0.0);
    }
  }else if(hasSlope&&(abs(slopePitch)>0.02||abs(slopeRoll)>0.02)){
    // Uphill forward torso drive / downhill braking counter-lean + cross-slope plumb balance + level eye gaze.
    let pGain=select(0.36,0.48,slopePitch>0.0);
    lowRx=clamp(slopePitch*pGain*0.46,-0.16,0.18);
    upRx=clamp(slopePitch*pGain*0.54,-0.16,0.20);
    hdRx=clamp(-slopePitch*pGain*0.62,-0.18,0.16);
    lowRz=clamp(-slopeRoll*0.16,-0.14,0.14);
    upRz=clamp(-slopeRoll*0.20,-0.16,0.16);
    hdRz=clamp(slopeRoll*0.24,-0.16,0.16);
  }
  let balanceActive=abs(lowRx)+abs(lowRz)+abs(upRx)+abs(upRz)+abs(dropY)>1e-4;
  let pPelv=(crewPosed[${CREW_SLOT.pelvis}u]*vec4f(rest[${CREW_SLOT.pelvis}u].xyz,1.0)).xyz;
  let pSp3=(crewPosed[${CREW_SLOT.spine_03}u]*vec4f(rest[${CREW_SLOT.spine_03}u].xyz,1.0)).xyz;
  let pNeck=(crewPosed[${CREW_SLOT.neck_01}u]*vec4f(rest[${CREW_SLOT.neck_01}u].xyz,1.0)).xyz;
  let tLow=crewPivotRotXZ(pPelv,lowRx,lowRz,dropY);
  let tUp=crewPivotRotXZ((tLow*vec4f(pSp3,1.0)).xyz,upRx,upRz,0.0)*tLow;
  let tHead=crewPivotRotXZ((tUp*vec4f(pNeck,1.0)).xyz,hdRx,hdRz,0.0)*tUp;
  // What a wound took off is drawn in to the stump, where it parted; a broken arm hangs bent at the elbow.
  // One-handed side-carried buckets/baskets (workClip==1, heldAttach==0) gently abduct the right arm ~10 deg outward
  // around the posed right shoulder so the bucket hangs naturally beside the hip/skirt with zero leg clipping!
  let injury=at.who.y&7u;
  let severed=crewPoseSevered(injury);let broken=crewPoseBroken(injury);
  let stump=crewPosed[min(severed.x,${N - 1}u)];let stumpRest=rest[min(severed.x,${N - 1}u)].xyz;
  let elbow=rest[min(broken.x,${N - 1}u)].xyz;
  let turn=select(-0.68,0.68,injury==6u);let c=cos(turn);let s=sin(turn);
  let bend=mat4x4f(vec4f(c,s,0.0,0.0),vec4f(-s,c,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(elbow-vec3f(elbow.x*c-elbow.y*s,elbow.x*s+elbow.y*c,elbow.z),1.0));
  let heldPackedP=u32(max(0.0,round(at.blend.z)));
  let sideCarryR=(heldPackedP&63u)>0u&&((heldPackedP>>6u)&3u)==0u&&u32(max(0.0,round(at.blend.w)))==1u&&injury==0u;
  let shBaseL=(crewPosed[${CREW_SLOT.upperarm_l}u]*vec4f(rest[${CREW_SLOT.upperarm_l}u].xyz,1.0)).xyz;
  let shBaseR=(crewPosed[${CREW_SLOT.upperarm_r}u]*vec4f(rest[${CREW_SLOT.upperarm_r}u].xyz,1.0)).xyz;
  let shPosedL=select(shBaseL,(tUp*vec4f(shBaseL,1.0)).xyz,balanceActive);
  let shPosedR=select(shBaseR,(tUp*vec4f(shBaseR,1.0)).xyz,balanceActive);
  let angR=select(-balArmR,-0.18,sideCarryR);
  let caR=cos(angR);let saR=sin(angR);
  let abdR=mat4x4f(vec4f(caR,saR,0.0,0.0),vec4f(-saR,caR,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(shPosedR-vec3f(shPosedR.x*caR-shPosedR.y*saR,shPosedR.x*saR+shPosedR.y*caR,shPosedR.z),1.0));
  let caL=cos(balArmL);let saL=sin(balArmL);
  let abdL=mat4x4f(vec4f(caL,saL,0.0,0.0),vec4f(-saL,caL,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(shPosedL-vec3f(shPosedL.x*caL-shPosedL.y*saL,shPosedL.x*saL+shPosedL.y*caL,shPosedL.z),1.0));
  let pelvRestY=max(rest[${CREW_SLOT.pelvis}u].y,0.5);
  for(var j=lane;j<${N}u;j+=64u){
    var m=crewPosed[j];
    if(j>=severed.x&&j<=severed.y){
      let a=mat3x3f(stump[0].xyz,stump[1].xyz,stump[2].xyz)*0.001;
      m=mat4x4f(vec4f(a[0],0.0),vec4f(a[1],0.0),vec4f(a[2],0.0),vec4f((stump*vec4f(stumpRest,1.0)).xyz-a*stumpRest,1.0));
    }else if(j>=broken.x&&j<=broken.y){m=m*bend;}
    if(balanceActive){
      if(j>=${CREW_SLOT.neck_01}u&&j<=${CREW_SLOT.FACIAL_R_Brow}u){
        m=tHead*m;
      }else if(j>=${CREW_SLOT.spine_03}u&&j<=${CREW_SLOT.thumb_03_r}u){
        m=tUp*m;
      }else if(j>=${CREW_SLOT.pelvis}u&&j<=${CREW_SLOT.spine_02}u){
        m=tLow*m;
      }else if(dropY<-1e-4&&j>=${CREW_SLOT.thigh_l}u&&j<=${CREW_SLOT.ball_r}u){
        let isFoot=(j==${CREW_SLOT.foot_l}u||j==${CREW_SLOT.ball_l}u||j==${CREW_SLOT.foot_r}u||j==${CREW_SLOT.ball_r}u);
        if(!isFoot){m[3].y+=dropY*clamp((rest[j].y-0.12)/pelvRestY,0.0,1.0);}
      }
    }
    if(injury==0u){
      if((sideCarryR||balArmR>1e-3)&&j>=${CREW_SLOT.upperarm_r}u&&j<=${CREW_SLOT.thumb_03_r}u){m=abdR*m;}
      else if(balArmL>1e-3&&j>=${CREW_SLOT.upperarm_l}u&&j<=${CREW_SLOT.thumb_03_l}u){m=abdL*m;}
    }
    joints[slot*${N}u+j]=m;
  }
  if(lane==0u){
    let look=looks[at.frames.w];
    let damage=at.who.y;
    let wound=f32((damage>>3u)&15u)/15.0;
    let scorch=f32((damage>>7u)&15u)/15.0;
    let bandage=select(0.0,0.06+f32((damage>>11u)&7u)/7.0*0.32,damage>0u);
    let shirt=mix(look.shirt.rgb,look.shirt.rgb*vec3f(0.55,0.32,0.32)+vec3f(0.2,0.0,0.0),smoothstep(0.15,0.85,wound));
    let heldPacked=u32(max(0.0,round(at.blend.z)));
    let hasHeld=(heldPacked&63u)>0u;
    let heldAttach=(heldPacked>>6u)&3u;
    let workClip=u32(max(0.0,round(at.blend.w)));
    // Bits 0..2 of integer trousers.w encode live GPU finger grasp (0..3) or military drill (4..7);
    // bits 3..5 encode regional woven textile trim (0=plain European, 1=Ottoman/Maghreb sash+kaftan, 2=Swahili/African kanga,
    // 3=Indian/Malay batik+zari, 4=East Asian silk obi+lapel, 5=Venetian brocade); fract(trousers.w)/0.42 is scorch!
    let graspCode=select(select(0.0,2.0,workClip==4u),select(select(1.0,2.0,heldAttach==1u),3.0,heldAttach==2u),hasHeld);
    let weaveCode=floor(clamp(look.trousers.w,0.0,7.0))*8.0;
    actors[slot]=CrewActor(at.transform,vec4f(shirt,wound*0.45),vec4f(look.trousers.rgb,weaveCode+graspCode+scorch*0.42),vec4f(look.skin.rgb,floor(look.skin.w)+bandage),
      vec4f(look.hair.rgb,f32(at.who.w)+fract(look.hair.w)),look.face);
    let ageWord=((at.who.z>>8u)&127u)<<${CREW_CONTINUUM_AGE_SHIFT}u;
    orders[person]=(at.who.z&3u)|ageWord|((at.who.x+1u)<<${CREW_CONTINUUM_IDENTITY_SHIFT}u);
  }
}
`;
}

// --------------------------------------------------------------------------------------------- GPU held tools & parcels stand
// Attaches sculpted PBR 1550s tools and cargo parcels (hammers, axes, scythes, hoes, bread peels, shepherd crooks,
// crates, grain sacks, cloth bales, oak barrels, wicker baskets, wooden buckets) directly to posed townsfolk hands
// (CREW_SLOT.hand_r / hand_l / middle_01_r / lowerarm_r) on the GPU, writing ContinuumRecords straight into the shared
// prop-continuum scene (zero CPU loops, zero extra draw pipelines, full One Continuum LOD + shadows).
export function crewContinuumPropStandWGSL({ propIds }) {
  const N = CREW_JOINT_COUNT;
  const ids = propIds.map((id) => `${(id >>> 0)}u`).join(',');
  return CONTINUUM_RECORD_WGSL + CREW_CONTINUUM_PLACED_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage,read> placed:array<CrewPlaced>;
@group(0) @binding(1) var<storage,read> joints:array<mat4x4f>;
@group(0) @binding(2) var<storage,read> rest:array<vec4f>;
@group(0) @binding(3) var<storage,read> counts:array<u32>;
@group(0) @binding(4) var<storage,read_write> records:array<ContinuumRecord>;
@group(0) @binding(5) var<uniform> propRun:vec4u; // (firstSlot, batchCap, countWordIdx, 0)
const HELD_PROP_TYPES=array<u32,${propIds.length}>(${ids});
fn propJointWorld(T:mat4x4f,slot:u32,j:u32)->vec3f {
  let pAnim=(joints[slot*${N}u+j]*vec4f(rest[j].xyz,1.0)).xyz;
  return (T*vec4f(pAnim,1.0)).xyz;
}
fn propSafeNorm(v:vec3f,fallback:vec3f)->vec3f {
  let l2=dot(v,v);
  return select(fallback,v*inverseSqrt(l2),l2>1e-8);
}
fn propBasisQuat(cx:vec3f,cy:vec3f,cz:vec3f)->vec4f {
  let m00=cx.x;let m10=cx.y;let m20=cx.z;
  let m01=cy.x;let m11=cy.y;let m21=cy.z;
  let m02=cz.x;let m12=cz.y;let m22=cz.z;
  let tr=m00+m11+m22;
  if(tr>0.0){
    let s=sqrt(tr+1.0)*2.0;
    return normalize(vec4f((m21-m12)/s,(m02-m20)/s,(m10-m01)/s,0.25*s));
  }else if(m00>m11&&m00>m22){
    let s=sqrt(max(1.0+m00-m11-m22,1e-6))*2.0;
    return normalize(vec4f(0.25*s,(m01+m10)/s,(m02+m20)/s,(m21-m12)/s));
  }else if(m11>m22){
    let s=sqrt(max(1.0+m11-m00-m22,1e-6))*2.0;
    return normalize(vec4f((m01+m10)/s,0.25*s,(m12+m21)/s,(m02-m20)/s));
  }
  let s=sqrt(max(1.0+m22-m00-m11,1e-6))*2.0;
  return normalize(vec4f((m02+m20)/s,(m12+m21)/s,0.25*s,(m10-m01)/s));
}
@compute @workgroup_size(64) fn crewContinuumPropStand(@builtin(global_invocation_id) gid:vec3u){
  let person=gid.x;
  if(person>=propRun.y){return;}
  let slot=propRun.x+person;
  if(slot>=arrayLength(&records)||slot>=arrayLength(&placed)){return;}
  let activeCount=counts[propRun.z];
  var rec:ContinuumRecord;
  rec.place=vec4f(0.0,-9999.0,0.0,0.1);
  rec.turn=vec4f(0.0,0.0,0.0,1.0);
  rec.tag=vec4u((${CONTINUUM_KIND.RIGID}u<<CONTINUUM_KIND_SHIFT)|CONTINUUM_GONE,0u,slot,0u);
  rec.spare=vec4u(0u);
  if(person>=activeCount){records[slot]=rec;return;}
  let at=placed[slot];
  let heldPacked=u32(max(0.0,round(at.blend.z)));
  let heldSlot=heldPacked&63u;
  if(heldSlot==0u||heldSlot>=${propIds.length}u){records[slot]=rec;return;}
  let propType=HELD_PROP_TYPES[heldSlot];
  if(propType==0u){records[slot]=rec;return;}
  let propAttach=(heldPacked>>6u)&3u;
  let T=at.transform;
  let bodyScale=max(0.45,length(T[1].xyz));
  let bodyUp=propSafeNorm(T[1].xyz,vec3f(0.0,1.0,0.0));
  let bodyFwd=propSafeNorm(T[2].xyz,vec3f(0.0,0.0,1.0));
  let bodyLeft=propSafeNorm(T[0].xyz,vec3f(1.0,0.0,0.0));
  let pElbR=propJointWorld(T,slot,${CREW_SLOT.lowerarm_r}u);
  let pHandR=propJointWorld(T,slot,${CREW_SLOT.hand_r}u);
  let pMidR=propJointWorld(T,slot,${CREW_SLOT.middle_01_r}u);
  let pHandL=propJointWorld(T,slot,${CREW_SLOT.hand_l}u);
  let pMidL=propJointWorld(T,slot,${CREW_SLOT.middle_01_l}u);
  let pPalmR=mix(pHandR,pMidR,0.55);
  let pPalmL=mix(pHandL,pMidL,0.55);
  let forearmR=propSafeNorm(pHandR-pElbR,bodyFwd);
  var colY=bodyUp;
  var refZ=bodyFwd;
  var pos=pPalmR;
  var scale=bodyScale;
  if(heldSlot==1u||heldSlot==4u){
    // Hammer (1, H=0.42m) or Axe (4, H=0.82m): head at +Y, blade/face along +Z, swung cleanly from right fist!
    let upOrtho=bodyUp-forearmR*dot(bodyUp,forearmR);
    let swingUp=propSafeNorm(upOrtho,bodyFwd);
    colY=propSafeNorm(swingUp*0.86+forearmR*0.51,bodyUp);
    refZ=forearmR;
    let gripM=select(0.20,0.11,heldSlot==1u)*bodyScale;
    pos=pPalmR-colY*gripM;
  }else if(heldSlot==2u){
    // Scythe (2, H=1.55m): curved steel blade at bottom (y=0), snath gripped by both hands sweeping across front!
    let handSpan=pPalmR-pPalmL;
    colY=propSafeNorm(bodyUp*0.88-bodyFwd*0.24-handSpan*0.35,bodyUp);
    refZ=propSafeNorm(bodyFwd+bodyLeft*0.35,bodyFwd);
    pos=pPalmR-colY*(0.92*bodyScale);
  }else if(heldSlot==3u){
    // Hoe (3, H=1.25m): iron hoe head at +Y, tilted forward and downward toward tilled soil!
    colY=propSafeNorm(forearmR*0.70-bodyUp*0.71,bodyFwd);
    refZ=bodyUp;
    pos=pPalmR-colY*(0.48*bodyScale);
  }else if(heldSlot==5u){
    // Baker's wooden bread peel (5, H=1.45m): wide flat paddle at +Y, carried forward from waist/chest!
    colY=propSafeNorm(forearmR*0.86+bodyUp*0.50,bodyFwd);
    refZ=bodyUp;
    pos=pPalmR-colY*(0.52*bodyScale);
  }else if(heldSlot==6u){
    // Shepherd's crook (6, H=1.75m): curved wooden crook at +Y, tall upright staff beside right hand!
    colY=propSafeNorm(bodyUp*0.93+forearmR*0.18,bodyUp);
    refZ=bodyFwd;
    pos=pPalmR-colY*(1.08*bodyScale);
  }else if(heldSlot==12u){
    // Wooden bucket (12, H=0.42m): hangs straight down by its bail at the carrier's right side (never hoisted in front of face!).
    colY=bodyUp;
    refZ=bodyFwd;
    scale=0.82*bodyScale;
    pos=pPalmR-bodyLeft*(0.045*bodyScale)-bodyUp*(0.33*bodyScale);
  }else if(heldSlot==11u&&propAttach!=1u){
    // Wicker basket (11, H=0.46m) carried one-handed by its bail/handle at the right side.
    colY=bodyUp;
    refZ=bodyFwd;
    scale=0.78*bodyScale;
    pos=pPalmR-bodyLeft*(0.045*bodyScale)-bodyUp*(0.30*bodyScale);
  }else{
    // Two-hand waist/belly cradled cargo parcel (7=crate, 8=grain-sacks, 9=cloth-bale, 10=oak-barrel keg, 11=wicker-basket):
    // Seated firmly between the waist-level palms so tops sit 25-40 cm below the carrier's chin & eyes (clear sightline!).
    colY=bodyUp;
    refZ=bodyFwd;
    var pScale=0.54;
    var dropM=0.16;
    var fwdM=0.13;
    if(heldSlot==8u){pScale=0.54;dropM=0.17;fwdM=0.13;}
    else if(heldSlot==9u){pScale=0.56;dropM=0.14;fwdM=0.13;}
    else if(heldSlot==10u){pScale=0.48;dropM=0.17;fwdM=0.14;}
    else if(heldSlot==11u){pScale=0.72;dropM=0.14;fwdM=0.12;}
    scale=pScale*bodyScale;
    pos=0.5*(pPalmL+pPalmR)+bodyFwd*(fwdM*bodyScale)-bodyUp*(dropM*bodyScale);
  }
  let colX=propSafeNorm(cross(colY,refZ),bodyLeft);
  let colZ=propSafeNorm(cross(colX,colY),bodyFwd);
  rec.place=vec4f(pos,scale);
  rec.turn=propBasisQuat(colX,colY,colZ);
  rec.tag=vec4u((propType&0xffffu)|(${CONTINUUM_KIND.RIGID}u<<CONTINUUM_KIND_SHIFT),0u,(at.who.x*2654435761u)^(slot+16384u),0u);
  rec.spare=vec4u(at.who.x,heldSlot,propAttach,0u);
  records[slot]=rec;
}
`;
}

// --------------------------------------------------------------------------------------------- the stand
// Each person's record and pose data, from the joints and actor the crew's passes (or the pose pass above) have just
// written: a workgroup a person. The record stands where the actor's transform puts the body, in the world (through
// the hull's frame, the world's own ashore), at the actor's scale, unturned: each joint's rows carry the body's turn
// and pose, in the type's own metres, so a joint's matrix is the hull's turn of actor and joint together, less the
// body's place, over its scale. A person who is not drawn (hidden, or past the batch's count) is GONE, however near
// the eye stands; one with a limb parted (a joint drawn in to nothing) is DAMAGED, cut whole as clusters at the finest their error
// allows. `ground`: they stand on the land, drawn on the ground the land draws (js/continuum-ground.js).
//   run  first slot of the batch, how many it holds, the word of the counted dispatch that says how many when the GPU
//        counts them, flags: 1 counted on the GPU, 2 afloat
export function crewContinuumStandWGSL(ground) {
  const N = CREW_JOINT_COUNT;
  const parentsWgsl = CREW_JOINT_PARENTS.map((p) => `${Math.max(0, p)}u`).join(',');
  return FRAME_WGSL + CONTINUUM_RECORD_WGSL + SKINNED_POSE_WGSL + HUMAN_MORPH_WGSL + HUMAN_GENOME_WGSL + HUMAN_BIOMECHANICS_WGSL + (ground ? continuumGroundWGSL(0, 10) : '') + /* wgsl */`
struct CrewStandHull { right:vec4f, up:vec4f, forward:vec4f, size:vec4f, origin:vec4f };
struct CrewStandActor { transform:mat4x4f, shirt:vec4f, trousers:vec4f, skin:vec4f, hair:vec4f, face:vec4f };
struct CrewStandRun { first:u32, count:u32, counted:u32, flags:u32 };
struct CrewFaceUniform {
  cam:vec4f,       // xyz camera world pos, w time seconds
  global:vec4f,    // x moodBias, y windSquint, z battleGrit, w unused
  speaker0:vec4u,  // x identity, y active (1=speaking, 2=expr-only), z/w unused
  viseme0:vec4f,   // x jawOpen, y lipRound, z lipSpread, w lipPress
  expr0:vec4f,     // x smile, y frown, z browRaise, w browFurrow
  speaker1:vec4u,
  viseme1:vec4f,
  expr1:vec4f,
  focus:vec4f,     // x nod0 rad, y nod1 rad, z gazeWeight0, w gazeWeight1
  extras:vec4f,    // x squint0, y squint1, z tilt0 rad, w tilt1 rad
  gazeOff:vec4f,   // xy gaze offset 0 (yaw,pitch rad), zw gaze offset 1
  faceAsym:vec4f,  // x browAsym0 (-1..1), y smirkAsym0 (-1..1), z noseFlare0 (0..1), w lidWiden0 (0..1)
  gest0:vec4f,     // x gestureId (0..11), y intensity (0..1), z phase (0..1), w handedness (+1 R, -1 L, 0 both)
  gest1:vec4f,     // x handPoseL (0..9), y handPoseR (0..9), z torsoLean rad, w shrugAmt (0..1)
  gestAim:vec4f,   // xyz world aim direction for pointing, w aimWeight (0..1)
  gestListen:vec4f,// x browAsym1, y listenLean1, z listenShrug1, w breathPrep0 (0..1)
  emotes:array<vec4u,4>,      // [k]: (identity, emoteId 1..10, flags [bit0=femaleFlair, bit1=loop], activeFlag)
  emoteParams:array<vec4f,4>, // [k]: (intensity 0..1, phase 0..1, elapsed sec, unused)
};
${ground ? '@group(0) @binding(0) var<uniform> F:Frame;' : ''}
@group(0) @binding(1) var<uniform> crewStandHull:CrewStandHull;
@group(0) @binding(2) var<storage,read> crewStandJoints:array<mat4x4f>;
@group(0) @binding(3) var<storage,read> crewStandActors:array<CrewStandActor>;
@group(0) @binding(4) var<storage,read> crewStandOrders:array<u32>;
@group(0) @binding(5) var<uniform> crewStandRun:CrewStandRun;
@group(0) @binding(6) var<storage,read_write> crewStandRecords:array<ContinuumRecord>;
@group(0) @binding(7) var<storage,read_write> skinnedPoses:array<vec4f>;
@group(0) @binding(8) var<uniform> crewStandRig:array<vec4f,${CREW_CONTINUUM_RIG_VEC4S}>;
@group(0) @binding(9) var<storage,read> crewStandCounted:array<u32>;
@group(0) @binding(11) var<uniform> crewStandFace:CrewFaceUniform;
@group(0) @binding(12) var<storage,read> crewStandGenomes:array<HumanGenomePacked>;
var<workgroup> crewStandSevered:atomic<u32>;
var<workgroup> crewStandAxes:array<vec4f,4>;
// Facial rig workgroup scratch: [0]=viseme(jaw,round,spread,press), [1]=expr(smile,frown,browUp,browFurrow),
// [2]=eye/lid(blink,squint,eyeYaw,eyePitch), [3]=head(nod,tilt,faceWeight,isSpeaker).
var<workgroup> crewStandFaceW:array<vec4f,4>;
// Whole-face asymmetry (browAsym, smirkAsym, noseFlare, lidWiden) + co-speech gesture state & live posed arm pivots!
var<workgroup> crewStandFaceAsym:vec4f;
var<workgroup> crewStandGest:array<vec4f,4>; // [0]=gest0, [1]=gest1, [2]=aimLocal+w, [3]=(activeFlag, breathPrep, timeNow, 0)
var<workgroup> crewStandArmPiv:array<vec4f,9>; // 0:spine2, 1:clavL, 2:shL, 3:elL, 4:wrL, 5:clavR, 6:shR, 7:elR, 8:wrR
var<workgroup> crewStandHeadM:mat4x4f;
// Evaluated 48-locus diploid phenotype & live FACS musculature (16 vec4f) + developmental stage (age, child, elder, scale).
var<workgroup> crewStandPheno:array<vec4f,16>;
var<workgroup> crewStandStage:vec4f;
// Single-source-of-truth Skeleton-First osteology: packed (morphZ, osteoW), morphed rest pivots, and exact topological pCorr!
const CREW_STAND_PARENTS:array<u32,${N}>=array<u32,${N}>(${parentsWgsl});
var<workgroup> crewStandMorphU:vec2u;
var<workgroup> crewStandRestM:array<vec4f,${N}>;
var<workgroup> crewStandPcorr:array<vec4f,${N}>;
// Live 206-bone shared biomechanics: [0]=(breath, amp, gaitPhase, exert), [1]=(clavElevL, clavElevR, toeL, toeR).
var<workgroup> crewStandBio:array<vec4f,2>;
// Live MRI-calibrated 16-channel superficial anatomical muscle contractions: [0]=L arm, [1]=R arm, [2]=trunk/neck, [3]=legs.
var<workgroup> crewStandMusc:array<vec4f,4>;
// Active multiplayer GPU emote slot & geriatric posture state + pelvis/leg pivots (available both afloat & ashore).
var<workgroup> crewStandEmoteU:vec4u;     // (emoteId 0..10, flags, activeFlag, 0)
var<workgroup> crewStandEmoteF:vec4f;     // (intensity, phase, elapsed, femaleFlair)
var<workgroup> crewStandPosture:vec4f;    // (elderPosture, elderKneeLift, elderDrop, emLegBlend)
var<workgroup> crewStandPelvisPiv:vec4f;  // posed pelvis pivot in actor space
var<workgroup> crewStandLegPivots:array<vec4f,6>;
fn crewStandMat3Mul(m:mat4x4f,v:vec3f)->vec3f { return m[0].xyz*v.x+m[1].xyz*v.y+m[2].xyz*v.z; }
fn crewStandRotAxis(axis:vec3f,ang:f32)->mat3x3f {
  let c=cos(ang);let s=sin(ang);let t=1.0-c;
  return mat3x3f(
    vec3f(t*axis.x*axis.x+c,t*axis.x*axis.y+s*axis.z,t*axis.x*axis.z-s*axis.y),
    vec3f(t*axis.x*axis.y-s*axis.z,t*axis.y*axis.y+c,t*axis.y*axis.z+s*axis.x),
    vec3f(t*axis.x*axis.z+s*axis.y,t*axis.y*axis.z-s*axis.x,t*axis.z*axis.z+c)
  );
}
struct CrewGestArm { sh:vec4f, arm:vec4f, clav:f32 };
// Co-speech upper-body arm pose solver:
//   sh  = (shFwd, shAbd, shInward, shExtRot)
//   arm = (elFlex, faSupinate, wrFlex, wrWave)
//   clav = clavicle shrug elevation rad
fn crewGestArmAngles(gId:u32,phase:f32,timeNow:f32,side:f32,isDom:bool,isBilat:bool,aimLoc:vec3f,aimW:f32)->CrewGestArm {
  var sh=vec4f(0.0);var arm=vec4f(0.0);var clav=0.0;
  let isAct=isDom||isBilat;
  if(!isAct&&gId!=4u){
    // Natural supportive counter-poise on non-dominant arm during emphatic speech
    if(gId==2u||gId==1u||gId==9u){
      sh=vec4f(0.26+0.08*phase,0.14,0.04,0.20);
      arm=vec4f(0.86+0.10*phase,0.52,0.02,0.0);
      clav=0.02;
    }
    return CrewGestArm(sh,arm,clav);
  }
  let stroke=sin(phase*3.14159265);
  if(gId==1u){ // BEAT: crisp rhythmic forearm/hand beats cleanly visible in mid-chest gesture box!
    sh=vec4f(0.38+0.14*stroke,0.18+0.06*phase,0.06,0.22);
    arm=vec4f(1.06+0.20*stroke,0.82,0.06*stroke-0.04,0.06*stroke);
    clav=0.05*stroke;
  }else if(gId==2u){ // OPEN_PALM: welcoming / explaining upturned open palms at mid-chest
    sh=vec4f(0.28+0.10*stroke,0.22+0.06*stroke,-0.04,0.34+0.06*stroke);
    arm=vec4f(0.98+0.12*stroke,1.24,-0.10,0.06*stroke);
    clav=0.05;
  }else if(gId==3u){ // POINT: extended deictic arm aiming cleanly outward/forward along aimLoc (zero chest clipping!)
    var pFwd=1.32+0.05*stroke;
    var pAbd=0.22;
    var pIn=-0.04;
    if(aimW>0.01){
      let tYaw=clamp(atan2(aimLoc.x,max(aimLoc.z,0.18)),-0.95,0.95);
      let tEl=clamp(asin(clamp(aimLoc.y,-0.50,0.65)),-0.30,0.65);
      pFwd=mix(pFwd,clamp(1.36+tEl*0.80,0.78,1.95),aimW);
      // Clamp inward cross-body sweep to <= 0.20 rad while allowing up to 0.85 rad natural outward pointing!
      pIn=mix(pIn,clamp(-side*tYaw*0.92,-0.85,0.20),aimW);
      pAbd=mix(pAbd,clamp(0.18+max(0.0,side*tYaw*0.26),0.14,0.44),aimW);
    }
    sh=vec4f(pFwd,pAbd,pIn,0.08);
    arm=vec4f(0.08+0.04*(1.0-stroke),-0.45,-0.04,0.0);
    clav=0.07;
  }else if(gId==4u){ // SHRUG: bilateral clavicle lift + natural waist/chest-height elbows + upturned open palms!
    sh=vec4f(0.14+0.06*stroke,0.26+0.05*stroke,-0.04,0.38+0.06*stroke);
    arm=vec4f(0.92+0.08*stroke,1.34,-0.12,0.06);
    clav=0.19;
  }else if(gId==5u){ // WAVE: warm raised hand oscillating side-to-side with anatomical external rotation!
    let wOsc=sin(timeNow*8.2);
    sh=vec4f(0.24,1.26+0.08*wOsc,0.0,1.24);
    arm=vec4f(1.56+0.14*wOsc,0.06,-0.08,0.28*wOsc);
    clav=0.12;
  }else if(gId==6u){ // THUMBS_UP: horizontal forward forearm -> curled fist inward & proud thumb straight UP!
    sh=vec4f(0.44+0.06*stroke,0.18,0.04,0.02);
    arm=vec4f(0.84+0.08*stroke,0.06,-0.04,0.0);
    clav=0.05;
  }else if(gId==7u){ // PALM_STOP: raised forearm pronated down + wrist extended back so palm faces straight ahead!
    sh=vec4f(1.06+0.08*stroke,0.16,0.04,0.0);
    arm=vec4f(0.46+0.08*(1.0-stroke),-1.32,-1.12,0.0);
    clav=0.07;
  }else if(gId==8u){ // FIST_EMPH: emphatic forward fist pump!
    sh=vec4f(0.56+0.16*stroke,0.18,0.08,0.06);
    arm=vec4f(1.28-0.22*stroke,0.22,0.04,0.0);
    clav=0.08*stroke;
  }else if(gId==9u){ // COUNT: rhythmic enumeration beats at upper chest!
    sh=vec4f(0.46+0.08*stroke,0.16,0.06,0.16);
    arm=vec4f(1.36+0.12*stroke,0.58,-0.10,0.0);
    clav=0.04;
  }else if(gId==10u){ // THINK_CHIN: pensive hand lifted near chin/upper chest!
    sh=vec4f(0.56,0.16,0.10,-0.42);
    arm=vec4f(1.78,0.68,-0.14,0.0);
    clav=0.04;
  }else if(gId==11u){ // HEART_HAND: sincere open palm resting over sternum/heart!
    sh=vec4f(0.32,0.18,0.04,-0.78);
    arm=vec4f(1.66,0.08,-0.12,0.0);
    clav=0.05;
  }
  return CrewGestArm(sh,arm,clav);
}
// Full-body 206-bone multiplayer GPU emote solver (IDs 1..10: wave, dance_jig, bow/curtsy, cheer, clap, salute, laugh, point, shrug, facepalm).
struct CrewEmoteBody {
  pelvis:vec4f, // (bounceY, swayX, rollZ, yawY)
  torso:vec4f,  // (leanFwd, twistYaw, sideRoll, 0)
  legsL:vec4f,  // (hipFwd, kneeFlex, hipAbd, footPitch)
  legsR:vec4f,  // (hipFwd, kneeFlex, hipAbd, footPitch)
  head:vec4f,   // (nodPitch, tiltRoll, yawTurn, 0)
};
fn crewEmoteBodyEval(eId:u32,phase:f32,elapsed:f32,femaleFlair:f32,intensity:f32)->CrewEmoteBody {
  var pelv=vec4f(0.0);var tor=vec4f(0.0);var legL=vec4f(0.0);var legR=vec4f(0.0);var hd=vec4f(0.0);
  if(eId==1u){ // 1: WAVE / HAIL
    let wOsc=sin(elapsed*8.6);
    tor=vec4f(-0.04,-0.08,0.06+0.03*wOsc,0.0);
    pelv=vec4f(0.0,0.015*femaleFlair,0.03*femaleFlair,0.0);
    hd=vec4f(0.05,-0.07-0.02*wOsc,0.0,0.0);
  }else if(eId==2u){ // 2: DANCE_JIG (1550s Hornpipe / Iberian Folia Jig, looping!)
    let beat=elapsed*7.8;
    let sB=sin(beat);
    let hop=abs(sB);
    let dB=sin(beat*2.0);
    let liftL=max(0.0,sB);
    let liftR=max(0.0,-sB);
    let bounceY=0.056*pow(hop,1.35)-0.024;
    let swayX=(0.046+0.018*femaleFlair)*sB;
    pelv=vec4f(bounceY,swayX,(0.08+0.05*femaleFlair)*sB,(0.14+0.06*femaleFlair)*sB);
    tor=vec4f(0.05+0.035*dB,-(0.18+0.05*femaleFlair)*sB,-(0.07+0.04*femaleFlair)*sB,0.0);
    legL=vec4f(0.56*liftL+0.12,0.92*liftL+0.18,0.14*liftL+0.05,-0.24*liftL);
    legR=vec4f(0.56*liftR+0.12,0.92*liftR+0.18,0.14*liftR+0.05,-0.24*liftR);
    hd=vec4f(0.04+0.04*dB,0.07*sB,0.06*sB,0.0);
  }else if(eId==3u){ // 3: BOW (Courtly Bow / Female Curtsy)
    let rawArc=sin(clamp(phase,0.0,1.0)*3.14159265);
    let arc=select(pow(max(rawArc,0.0),0.72),0.92,phase<0.001);
    if(femaleFlair>=0.5){
      // Graceful 1550s courtly curtsy: low knee dip, trailing right foot, upright noble poise
      pelv=vec4f(-0.14*arc,0.012*arc,0.03*arc,-0.08*arc);
      tor=vec4f(0.22*arc,0.05*arc,-0.03*arc,0.0);
      legL=vec4f(0.54*arc,0.88*arc,0.10*arc,0.0);
      legR=vec4f(-0.28*arc,0.96*arc,0.08*arc,-0.22*arc);
      hd=vec4f(-0.16*arc,-0.06*arc,0.0,0.0);
    }else{
      // Gallant 1550s maritime courtly waist bow
      pelv=vec4f(-0.042*arc,0.0,0.0,0.06*arc);
      tor=vec4f(0.62*arc,-0.06*arc,0.0,0.0);
      legL=vec4f(0.20*arc,0.30*arc,0.06*arc,0.0);
      legR=vec4f(-0.14*arc,0.14*arc,0.08*arc,0.0);
      hd=vec4f(-0.18*arc,0.0,0.0,0.0);
    }
  }else if(eId==4u){ // 4: CHEER / HURRAH!
    let pump=0.5+0.5*sin(elapsed*9.5);
    let hop=max(0.0,sin(elapsed*4.75));
    let kSpring=0.26*(1.0-hop);
    pelv=vec4f(0.072*hop*hop-0.020,0.0,0.02*sin(elapsed*4.75),0.0);
    tor=vec4f(-0.12-0.05*pump,0.0,0.03*sin(elapsed*4.75),0.0);
    legL=vec4f(0.18*kSpring+0.08*hop,0.42*kSpring+0.22*hop,0.08,0.0);
    legR=vec4f(0.18*kSpring+0.08*hop,0.42*kSpring+0.22*hop,0.08,0.0);
    hd=vec4f(0.16+0.04*pump,0.04*sin(elapsed*4.75),0.0,0.0);
  }else if(eId==5u){ // 5: CLAP / APPLAUD
    let nodWave=sin(elapsed*5.75);
    tor=vec4f(0.06,0.0,0.02*nodWave,0.0);
    hd=vec4f(-0.08*nodWave,0.04*nodWave,0.0,0.0);
  }else if(eId==6u){ // 6: MARITIME SALUTE
    let hold=select(smoothstep(0.0,0.18,phase)*(1.0-smoothstep(0.84,1.0,phase)),1.0,phase<0.001);
    tor=vec4f(-0.05*hold,0.0,0.0,0.0);
    hd=vec4f(0.05*hold,0.0,0.0,0.0);
  }else if(eId==7u){ // 7: BELLY LAUGH
    let chuck=sin(elapsed*14.0);
    let heave=0.5+0.5*sin(elapsed*7.0);
    pelv=vec4f(-0.034*heave,0.015*sin(elapsed*3.5),0.03*sin(elapsed*3.5),0.0);
    tor=vec4f(-0.10+0.16*heave+0.04*chuck,0.04*sin(elapsed*3.5),0.04*sin(elapsed*3.5),0.0);
    legL=vec4f(0.16*heave,0.24*heave,0.06,0.0);
    legR=vec4f(0.16*heave,0.24*heave,0.06,0.0);
    hd=vec4f(0.18-0.11*chuck,0.08*sin(elapsed*3.5),0.0,0.0);
  }else if(eId==8u){ // 8: POINT / SPY AHEAD
    tor=vec4f(0.14,0.14,0.0,0.0);
    pelv=vec4f(-0.02,0.0,0.0,-0.08);
    legL=vec4f(0.18,0.18,0.06,0.0);
    legR=vec4f(-0.12,0.14,0.06,0.0);
    hd=vec4f(0.04,0.0,-0.08,0.0);
  }else if(eId==9u){ // 9: SHRUG / PONDER
    tor=vec4f(-0.05,0.0,0.05,0.0);
    hd=vec4f(0.04,0.24,-0.08,0.0);
  }else if(eId==10u){ // 10: FACEPALM / GROAN
    let shake=sin(elapsed*5.2)*0.12;
    tor=vec4f(0.18,0.0,0.04,0.0);
    hd=vec4f(-0.26,0.06,shake,0.0);
  }
  return CrewEmoteBody(pelv*intensity,tor*intensity,legL*intensity,legR*intensity,hd*intensity);
}
fn crewEmoteArmAngles(eId:u32,phase:f32,elapsed:f32,femaleFlair:f32,side:f32)->CrewGestArm {
  var sh=vec4f(0.0);var arm=vec4f(0.0);var clav=0.0;
  let isRight=side<0.0;
  if(eId==1u){ // WAVE
    let wOsc=sin(elapsed*8.6);
    if(isRight){
      sh=vec4f(0.34,1.38+0.14*wOsc,0.06,1.18);
      arm=vec4f(1.52+0.16*wOsc,0.08,-0.10,0.34*wOsc);
      clav=0.14;
    }else{
      sh=vec4f(0.10+0.08*femaleFlair,0.22+0.12*femaleFlair,0.02,0.18*femaleFlair);
      arm=vec4f(0.45+0.42*femaleFlair,0.32,0.0,0.0);
      clav=0.03;
    }
  }else if(eId==2u){ // DANCE_JIG (Hornpipe / Iberian Folia)
    let beat=elapsed*7.8;
    let sB=sin(beat);
    let cB=cos(beat);
    if(femaleFlair>=0.5){
      // Iberian Folia graceful arched arms & rhythmic castanet wrist flourishes
      sh=vec4f(0.42+0.14*sin(beat+side*1.5),1.18+0.20*sin(beat+side*1.5),0.12,0.88);
      arm=vec4f(1.36+0.18*cB,0.48,-0.16,0.36*sin(beat*2.0+side));
      clav=0.14;
    }else{
      // 1550s Nautical Hornpipe: alternates classic folded-chest pump & lively jaunty elbow swing!
      let alt=smoothstep(-0.25,0.25,sin(beat*0.25));
      let shFold=vec4f(0.42+0.10*sB,0.34,0.34,-0.72);
      let armFold=vec4f(1.62+0.12*cB,0.22,-0.08,0.0);
      let shSwing=vec4f(0.20+0.28*sin(beat+side*1.57),0.72+0.14*sB,-0.06,0.45);
      let armSwing=vec4f(1.32+0.18*cos(beat+side*1.57),0.38,-0.10,0.20*cB);
      sh=mix(shFold,shSwing,alt);
      arm=mix(armFold,armSwing,alt);
      clav=0.08+0.05*abs(sB);
    }
  }else if(eId==3u){ // BOW / CURTSY
    let rawArc=sin(clamp(phase,0.0,1.0)*3.14159265);
    let arc=select(pow(max(rawArc,0.0),0.72),0.92,phase<0.001);
    if(femaleFlair>=0.5){
      sh=vec4f(0.22*arc,0.52*arc,-0.18*arc,0.32*arc);
      arm=vec4f(0.52*arc,0.72*arc,-0.22*arc,0.0);
      clav=0.05*arc;
    }else if(isRight){
      // Sweeping gallant arm across torso
      sh=vec4f(0.54*arc,0.52*arc,0.28*arc,-0.52*arc);
      arm=vec4f(1.18*arc,0.65*arc,-0.18*arc,0.0);
      clav=0.06*arc;
    }else{
      // Graceful counter-sweep behind back/side
      sh=vec4f(-0.26*arc,0.38*arc,-0.22*arc,0.20*arc);
      arm=vec4f(0.36*arc,0.40*arc,0.0,0.0);
      clav=0.03*arc;
    }
  }else if(eId==4u){ // CHEER / HURRAH!
    let pump=0.5+0.5*sin(elapsed*9.5+select(0.0,0.45,isRight));
    sh=vec4f(0.32,2.30+0.18*pump,-0.08,0.45);
    arm=vec4f(0.22+0.34*(1.0-pump),0.25,0.0,0.12*sin(elapsed*9.5));
    clav=0.22;
  }else if(eId==5u){ // CLAP / APPLAUD
    let cl=0.5+0.5*sin(elapsed*11.5);
    let impact=pow(cl,2.2);
    sh=vec4f(0.58,0.24-0.14*impact,0.30+0.26*impact,-0.45-0.12*impact);
    arm=vec4f(1.42+0.16*impact,0.45,-0.14,0.0);
    clav=0.05+0.03*impact;
  }else if(eId==6u){ // SALUTE
    let hold=select(smoothstep(0.0,0.18,phase)*(1.0-smoothstep(0.84,1.0,phase)),1.0,phase<0.001);
    if(isRight){
      sh=vec4f(0.36*hold,1.24*hold,0.16*hold,0.92*hold);
      arm=vec4f(2.18*hold,-0.35*hold,-0.12*hold,0.0);
      clav=0.10*hold;
    }else{
      sh=vec4f(0.04*hold,0.04*hold,0.0,0.0);
      arm=vec4f(0.14*hold,0.0,0.0,0.0);
    }
  }else if(eId==7u){ // LAUGH (cradling belly / sides)
    let chuck=sin(elapsed*14.0);
    let heave=0.5+0.5*sin(elapsed*7.0);
    sh=vec4f(0.34,0.28+0.05*chuck,0.18,-0.62);
    arm=vec4f(1.58+0.10*heave,0.25,-0.10,0.0);
    clav=0.10+0.08*heave;
  }else if(eId==8u){ // POINT / SPY AHEAD
    if(isRight){
      sh=vec4f(1.50,0.16,-0.04,0.08);
      arm=vec4f(0.06,-0.45,-0.02,0.0);
      clav=0.09;
    }else{
      // Left hand shades brow peering toward the horizon!
      sh=vec4f(0.48,0.72,0.14,0.78);
      arm=vec4f(1.96,-0.45,-0.25,0.0);
      clav=0.08;
    }
  }else if(eId==9u){ // SHRUG / PONDER
    sh=vec4f(0.24,0.42,-0.10,0.58);
    arm=vec4f(1.16,1.48,-0.20,0.08);
    clav=0.26;
  }else if(eId==10u){ // FACEPALM / GROAN
    if(isRight){
      sh=vec4f(0.98,0.26,0.28,-0.35);
      arm=vec4f(2.18,0.82,-0.24,0.0);
      clav=0.12;
    }else{
      sh=vec4f(0.14,0.22,-0.04,0.10);
      arm=vec4f(0.58,0.15,0.0,0.0);
      clav=0.02;
    }
  }
  return CrewGestArm(sh,arm,clav);
}
fn crewEmoteHandPose(eId:u32,side:f32,femaleFlair:f32)->u32 {
  let isRight=side<0.0;
  if(eId==1u){return select(1u,7u,isRight);}
  if(eId==2u){return select(1u,7u,femaleFlair>=0.5);}
  if(eId==3u){return 1u;}
  if(eId==4u){return select(4u,7u,femaleFlair>=0.5);}
  if(eId==5u){return 6u;}
  if(eId==6u){return select(0u,6u,isRight);}
  if(eId==7u){return 1u;}
  if(eId==8u){return select(6u,2u,isRight);}
  if(eId==9u){return 1u;}
  if(eId==10u){return select(0u,1u,isRight);}
  return 0u;
}
// 1550s military drill & march upper-body postures encoded in integer trousers.w (4..7):
//   4 = Crisp Military March & Attention (phase-locked contralateral march arm swing while striding; ramrod-straight at halt)
//   5 = Tercio Breastplate Salute (left arm straight at side; right flat open palm smartly across heart/sternum)
//   6 = Drill Commander Cadence Beat (commanding right arm marking 1-2 tempo; left hand braced at waist/sword-pommel)
//   7 = Military Brow Salute (crisp flat right hand at brow; left arm ramrod-straight at side)
fn crewDrillArmAngles(dCode:u32,timeNow:f32,side:f32,legSwing:f32)->CrewGestArm {
  var sh=vec4f(0.0);var arm=vec4f(0.0);var clav=0.0;
  let isRight=side<0.0;
  if(dCode==4u){ // CRISP MILITARY MARCH & ATTENTION (subtle crisp cadence layered cleanly atop the Walk clip)
    let moveMag=smoothstep(0.08,0.45,abs(legSwing));
    let contra=-side*clamp(legSwing,-1.0,1.0);
    let swingFwd=0.02+contra*0.14*moveMag;
    let elBend=mix(0.04,0.06+max(0.0,contra)*0.12,moveMag);
    sh=vec4f(swingFwd,0.03,0.0,0.0);
    arm=vec4f(elBend,0.0,0.0,0.0);
    clav=0.015*moveMag*max(0.0,contra);
  }else if(dCode==5u){ // TERCIO BREASTPLATE SALUTE (PARADE ATTENTION)
    if(isRight){
      sh=vec4f(0.28,0.10,0.34,-0.38);
      arm=vec4f(1.66,0.46,-0.06,0.0);
      clav=0.04;
    }else{
      sh=vec4f(0.03,0.04,0.0,0.0);
      arm=vec4f(0.14,0.0,0.0,0.0);
    }
  }else if(dCode==6u){ // DRILL COMMANDER CADENCE BEAT
    let beat=sin(timeNow*4.4);
    if(isRight){
      sh=vec4f(0.72+0.22*beat,0.24,-0.06,0.18);
      arm=vec4f(0.58-0.24*beat,0.36,0.12*beat,0.0);
      clav=0.06+0.04*max(0.0,beat);
    }else{
      sh=vec4f(-0.08,0.32,0.06,-0.26);
      arm=vec4f(1.18,-0.22,0.08,0.0);
      clav=0.03;
    }
  }else if(dCode==7u){ // MILITARY BROW SALUTE
    if(isRight){
      sh=vec4f(0.42,1.18,0.14,0.88);
      arm=vec4f(2.14,-0.34,-0.08,0.0);
      clav=0.09;
    }else{
      sh=vec4f(0.03,0.04,0.0,0.0);
      arm=vec4f(0.14,0.0,0.0,0.0);
    }
  }
  return CrewGestArm(sh,arm,clav);
}
fn crewDrillHandPose(dCode:u32,side:f32)->u32 {
  let isRight=side<0.0;
  if(dCode==4u){return 0u;}
  if(dCode==5u){return select(0u,6u,isRight);}
  if(dCode==6u){return select(4u,2u,isRight);}
  if(dCode==7u){return select(0u,6u,isRight);}
  return 0u;
}
fn crewStandFaceHash(v:u32)->f32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return f32((h^(h>>13u))&65535u)*(1.0/65536.0);
}
fn crewStandBlinkPulse(t:f32)->f32 {
  if(t<0.0||t>0.160){return 0.0;}
  if(t<0.055){let x=t/0.055;return x*x*(3.0-2.0*x);}
  if(t<0.080){return 1.0;}
  let x=1.0-(t-0.080)/0.080;
  return x*x*(3.0-2.0*x);
}
fn crewStandBlink(time:f32,seed:u32)->f32 {
  let tSafe=max(time,0.0);
  let period=3.2+2.6*crewStandFaceHash(seed*73u+11u);
  let phase=tSafe+period*crewStandFaceHash(seed*157u+29u);
  let cycle=u32(floor(phase/period));
  let localT=phase-f32(cycle)*period;
  let t1=localT-(0.15+0.45*crewStandFaceHash(seed*211u+cycle*37u+5u));
  var b=crewStandBlinkPulse(t1);
  if(crewStandFaceHash(seed*313u+cycle*59u+19u)<0.18){b=max(b,crewStandBlinkPulse(t1-0.230));}
  return b;
}
fn crewStandMatTrans(d:vec3f)->mat4x4f {
  return mat4x4f(vec4f(1.0,0.0,0.0,0.0),vec4f(0.0,1.0,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(d,1.0));
}
fn crewStandMatPivot(R:mat3x3f,p:vec3f)->mat4x4f {
  return mat4x4f(vec4f(R[0],0.0),vec4f(R[1],0.0),vec4f(R[2],0.0),vec4f(p-R*p,1.0));
}${ground ? `
var<workgroup> crewStandGround:vec4f;
var<workgroup> crewStandGNorm:vec4f;
fn crewStandTiltUp(nTarget:vec3f)->mat3x3f {
  let axis=vec3f(nTarget.z,0.0,-nTarget.x);
  let sLen=length(axis);
  if(sLen<1e-5){return mat3x3f(vec3f(1.0,0.0,0.0),vec3f(0.0,1.0,0.0),vec3f(0.0,0.0,1.0));}
  return crewStandRotAxis(axis/sLen,atan2(sLen,clamp(nTarget.y,-1.0,1.0)));
}` : ''}
fn crewStandTurn(p:vec3f)->vec3f { return crewStandHull.right.xyz*p.x+crewStandHull.up.xyz*p.y-crewStandHull.forward.xyz*p.z; }
@compute @workgroup_size(64) fn crewContinuumStand(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32){
  let person=group.x;
  let slot=crewStandRun.first+person;
  let held=select(crewStandRun.count,crewStandCounted[crewStandRun.counted],(crewStandRun.flags&1u)!=0u);
  let actor=crewStandActors[min(slot,arrayLength(&crewStandActors)-1u)];
  let T=actor.transform;
  let scale=max(length(T[0].xyz),1e-3);
  let place=crewStandTurn(T[3].xyz)+crewStandHull.origin.xyz;
  let gone=person>=held||slot>=arrayLength(&crewStandActors)||actor.shirt.w>0.5;
  // A joint drawn in to nothing: a parted limb, which its stump carries.
  if(!gone){
    for(var j=lane;j<${N}u;j+=64u){
      let m=crewStandJoints[slot*${N}u+j];
      if(max(max(length(m[0].xyz),length(m[1].xyz)),length(m[2].xyz))<0.01){atomicOr(&crewStandSevered,1u);}
    }
  }
  workgroupBarrier();
  let severed=atomicLoad(&crewStandSevered)!=0u;
  if(lane==0u){${ground ? `
    crewStandGround=vec4f(0.0);
    crewStandGNorm=vec4f(0.0,1.0,0.0,0.0);` : ''}
    crewStandAxes[0]=vec4f(1.0,0.0,0.0,0.0);
    crewStandAxes[1]=vec4f(0.0,0.0,1.0,0.0);
    crewStandAxes[2]=vec4f(0.0,1.45,0.0,0.0);
    crewStandAxes[3]=vec4f(0.0);
    crewStandFaceW[0]=vec4f(0.0);
    crewStandFaceW[1]=vec4f(0.0);
    crewStandFaceW[2]=vec4f(0.0);
    crewStandFaceW[3]=vec4f(0.0);
    crewStandFaceAsym=vec4f(0.0);
    crewStandGest[0]=vec4f(0.0);
    crewStandGest[1]=vec4f(0.0);
    crewStandGest[2]=vec4f(0.0);
    crewStandGest[3]=vec4f(0.0);
    for(var ap=0u;ap<9u;ap++){crewStandArmPiv[ap]=vec4f(0.0);}
    for(var lp=0u;lp<6u;lp++){crewStandLegPivots[lp]=vec4f(0.0);}
    crewStandEmoteU=vec4u(0u);
    crewStandEmoteF=vec4f(0.0);
    crewStandPosture=vec4f(0.0);
    crewStandPelvisPiv=vec4f(0.0,0.95,0.0,0.0);
    crewStandHeadM=mat4x4f(vec4f(1.0,0.0,0.0,0.0),vec4f(0.0,1.0,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(0.0,0.0,0.0,1.0));
    crewStandStage=vec4f(28.0,0.0,0.0,1.0);
    crewStandMorphU=vec2u(0u,0u);
    for(var pk=0u;pk<16u;pk++){crewStandPheno[pk]=vec4f(0.0);}
    for(var mk=0u;mk<4u;mk++){crewStandMusc[mk]=vec4f(0.0);}
    if(!gone){
      let liftC=${ground ? 'continuumGroundLift(place.xz)' : '0.0'};
      let orders0=crewStandOrders[min(person,arrayLength(&crewStandOrders)-1u)];
      let isMounted0=(orders0&${CREW_CONTINUUM_ORDER_MOUNTED}u)!=0u;
      let isImportant0=(orders0&${CREW_CONTINUUM_ORDER_IMPORTANT}u)!=0u;
      let idRaw0=orders0>>${CREW_CONTINUUM_IDENTITY_SHIFT}u;
      let identity0=select(slot,idRaw0-1u,idRaw0!=0u);
      let female0=actor.skin.w>0.5&&actor.skin.w<1.5;
      let realAge0=(orders0>>${CREW_CONTINUUM_AGE_SHIFT}u)&127u;
      let stage0=humanLifeStageFromAge(realAge0,identity0,false,isMounted0);
      let elderPosture0=humanMorphS5(54.0,84.0,stage0.w)*select(1.0,0.0,isMounted0||severed);
      // Scan 4-slot multiplayer GPU emote table (requires explicit encoded identity idRaw0 != 0u so untagged hands never mirror!).
      var emId0=0u;var emFlags0=0u;var emInt0=0.0;var emPhase0=0.0;var emElapsed0=0.0;
      if(idRaw0!=0u&&!severed&&!isMounted0){
        for(var ek=0u;ek<4u;ek++){
          let eu=crewStandFace.emotes[ek];
          let ep=crewStandFace.emoteParams[ek];
          if(eu.y>0u&&eu.y<=10u&&eu.w>0u&&eu.x==identity0&&ep.x>0.001){
            emId0=eu.y;emFlags0=eu.z;emInt0=clamp(ep.x,0.0,1.0);emPhase0=clamp(ep.y,0.0,1.0);emElapsed0=max(ep.z,0.0);
            break;
          }
        }
      }
      let emAct0=emId0>0u&&emInt0>0.001;
      let rawDrill0=u32(floor(max(0.0,actor.trousers.w)))&7u;
      let drillCode0=select(0u,rawDrill0,rawDrill0>=4u&&rawDrill0<=7u&&!severed&&!isMounted0);
      let emFlair0=select(0.0,1.0,(emFlags0&1u)!=0u||female0);
      let emUsesLegs0=emAct0&&(emId0==2u||emId0==3u||emId0==4u||emId0==7u||emId0==8u);
      let emLegBlend0=select(0.0,emInt0,emUsesLegs0);
      let elderKneeLift0=0.0007*elderPosture0*(1.0-emLegBlend0);
      let elderDrop0=-0.0006*elderPosture0*(1.0-emLegBlend0);
      crewStandEmoteU=vec4u(emId0,emFlags0,select(0u,1u,emAct0),drillCode0);
      crewStandEmoteF=vec4f(emInt0,emPhase0,emElapsed0,emFlair0);
      crewStandPosture=vec4f(elderPosture0,elderKneeLift0,elderDrop0,emLegBlend0);
      let over0=1.0/scale;
      let rawFwd=crewStandTurn(T[2].xyz);
      let fwdXZ=vec3f(rawFwd.x,0.0,rawFwd.z);
      let fwdW=select(vec3f(0.0,0.0,1.0),normalize(fwdXZ),dot(fwdXZ,fwdXZ)>1e-6);
      let leftW=normalize(cross(vec3f(0.0,1.0,0.0),fwdW));
      crewStandAxes[0]=vec4f(leftW,0.0);
      crewStandAxes[1]=vec4f(fwdW,0.0);
      let rNeck=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.neck_01}u].xyz;
      let rHead=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.head}u].xyz;
      let rPelv=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.pelvis}u].xyz;
      crewStandHeadM=crewStandJoints[slot*${N}u+${CREW_SLOT.head}u];
      let pNeck=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.neck_01}u]*vec4f(rNeck,1.0))).xyz-T[3].xyz)*over0;
      let pHead=crewStandTurn((T*(crewStandHeadM*vec4f(rHead,1.0))).xyz-T[3].xyz)*over0;
      let pPelvL=(crewStandJoints[slot*${N}u+${CREW_SLOT.pelvis}u]*vec4f(rPelv,1.0)).xyz;
      let pHeadL=(crewStandHeadM*vec4f(rHead,1.0)).xyz;
      // Live GPU-measured dynamic pose slack (musculoskeletal falls, crawls, crouches, lunges, overhead reaches — AGENTS.md Rule 3).
      let dynPoseSlack=clamp(length(pPelvL-rPelv)+max(0.0,length(pHeadL-rHead)-0.32),0.0,1.35);
      crewStandAxes[2]=vec4f(pNeck,dynPoseSlack);
      let camW=${ground ? 'F.camPos.xyz' : 'crewStandFace.cam.xyz'};
      let timeNow=${ground ? 'F.camPos.w' : 'crewStandFace.cam.w'};
      crewStandGest[3].z=timeNow;
      let distCam=length(camW-(place+vec3f(0.0,liftC+1.45*scale,0.0)));
      var pelvisDrop=elderDrop0;var plantL=0.0;var plantR=0.0;
      if(${ground ? 'true' : '(emAct0||elderPosture0>0.005)'}){
        let rHipL=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.thigh_l}u].xyz;
        let rKneeL=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.calf_l}u].xyz;
        let rAnkL=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.foot_l}u].xyz;
        let rHipR=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.thigh_r}u].xyz;
        let rKneeR=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.calf_r}u].xyz;
        let rAnkR=crewStandRig[${CREW_RIG_REST_OFFSET + CREW_SLOT.foot_r}u].xyz;
        let pHipL=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.thigh_l}u]*vec4f(rHipL,1.0))).xyz-T[3].xyz)*over0;
        let pKneeL=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.calf_l}u]*vec4f(rKneeL,1.0))).xyz-T[3].xyz)*over0;
        let pAnkL=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.foot_l}u]*vec4f(rAnkL,1.0))).xyz-T[3].xyz)*over0;
        let pHipR=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.thigh_r}u]*vec4f(rHipR,1.0))).xyz-T[3].xyz)*over0;
        let pKneeR=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.calf_r}u]*vec4f(rKneeR,1.0))).xyz-T[3].xyz)*over0;
        let pAnkR=crewStandTurn((T*(crewStandJoints[slot*${N}u+${CREW_SLOT.foot_r}u]*vec4f(rAnkR,1.0))).xyz-T[3].xyz)*over0;
        crewStandLegPivots[0]=vec4f(pHipL,0.0);crewStandLegPivots[1]=vec4f(pKneeL,0.0);crewStandLegPivots[2]=vec4f(pAnkL,0.0);
        crewStandLegPivots[3]=vec4f(pHipR,0.0);crewStandLegPivots[4]=vec4f(pKneeR,0.0);crewStandLegPivots[5]=vec4f(pAnkR,0.0);${ground ? `
        var footLiftL=0.0;var footLiftR=0.0;var ikW=0.0;var gNorm=vec3f(0.0,1.0,0.0);
        if(!isMounted0&&!severed&&distCam<48.0){
          let liftL=continuumGroundLift(place.xz+pAnkL.xz*scale);
          let liftR=continuumGroundLift(place.xz+pAnkR.xz*scale);
          let maxStep=max(abs(liftL-liftC),abs(liftR-liftC));
          ikW=(1.0-smoothstep(0.24,0.42,maxStep))*(1.0-smoothstep(35.0,48.0,distCam))*(1.0-emLegBlend0);
          let dL=clamp(liftL-liftC,-0.22,0.22)*over0;
          let dR=clamp(liftR-liftC,-0.22,0.22)*over0;
          let lowD=min(min(dL,dR),0.0);
          pelvisDrop=clamp(lowD*ikW,-0.18,0.0)+elderDrop0;
          plantL=(1.0-smoothstep(0.14,0.24,pAnkL.y))*ikW;
          plantR=(1.0-smoothstep(0.14,0.24,pAnkR.y))*ikW;
          footLiftL=clamp((dL-lowD)*ikW,0.0,0.16)*plantL;
          footLiftR=clamp((dR-lowD)*ikW,0.0,0.16)*plantR;
          let hx=continuumGroundLift(place.xz+vec2f(0.24,0.0))-continuumGroundLift(place.xz-vec2f(0.24,0.0));
          let hz=continuumGroundLift(place.xz+vec2f(0.0,0.24))-continuumGroundLift(place.xz-vec2f(0.0,0.24));
          gNorm=normalize(vec3f(clamp(-hx/0.48,-0.42,0.42),1.0,clamp(-hz/0.48,-0.42,0.42)));
        }
        crewStandGround=vec4f(liftC,pelvisDrop,footLiftL,footLiftR);
        crewStandGNorm=vec4f(gNorm,ikW);` : ''}
      }
      // Unified GPU facial expression, eye-contact, brow/cheek squint & lip-sync state for EVERY human!
      // Require an explicit encoded identity (idRaw0 != 0) so untagged deckhands never mirror a townsperson's speech.
      let isSpk0=idRaw0!=0u&&crewStandFace.speaker0.y>0u&&identity0==crewStandFace.speaker0.x;
      let isSpk1=idRaw0!=0u&&crewStandFace.speaker1.y>0u&&identity0==crewStandFace.speaker1.x;
      let isSpeaker=isSpk0||isSpk1;
      var lookYaw=0.0;var lookPitch=0.0;
      var eyeYaw=0.0;var eyePitch=0.0;
      var frontCam=0.0;
      let lookReach=select(6.4,12.0,isSpeaker);
      if(!severed&&distCam<lookReach&&distCam>0.35){
        let pHeadW=place+vec3f(0.0,liftC+pelvisDrop*scale,0.0)+pHead*scale;
        let toCam=camW-pHeadW;
        let toLen=length(toCam);
        if(toLen>0.25){
          let toDir=toCam/toLen;
          let frontDot=dot(toDir,fwdW);
          frontCam=smoothstep(0.20,0.65,frontDot);
          let lookFade=(1.0-smoothstep(select(3.8,8.0,isSpeaker),lookReach,distCam))*smoothstep(0.25,0.58,frontDot);
          let spkGaze=select(1.0,select(crewStandFace.focus.w,crewStandFace.focus.z,isSpk0),isSpeaker);
          let idlePulse=select(0.55+0.45*sin(timeNow*0.42+f32(identity0&255u)*1.73),1.0,isImportant0||isSpeaker);
          let rawYaw=atan2(dot(toDir,leftW),max(frontDot,0.05));
          let rawPitch=asin(clamp(toDir.y,-0.45,0.45));
          lookYaw=clamp(rawYaw,-0.46,0.46)*lookFade*idlePulse*spkGaze;
          lookPitch=clamp(rawPitch,-0.24,0.22)*lookFade*idlePulse*spkGaze;
          // Physical eyeball tracking finishes the residual angle toward the player camera (+ subtle conversational glance)
          let resYaw=clamp(rawYaw-lookYaw,-0.24,0.24)*lookFade*spkGaze;
          let resPitch=clamp(rawPitch-lookPitch,-0.14,0.14)*lookFade*spkGaze;
          eyeYaw=resYaw;eyePitch=resPitch;
        }
      }
      let faceWeight=(1.0-smoothstep(14.0,22.0,distCam))*select(1.0,0.0,severed);
      if(faceWeight>0.001){
        let seedH=crewStandFaceHash(identity0*97u+13u);
        let woundAmt=select(clamp(actor.shirt.w/0.45,0.0,1.0),0.0,actor.shirt.w>0.5);
        // Baseline human living micro-expressions: subtle breath, wind/sun squint, battle grit, friendly close-up warmth
        var viseme=vec4f(0.0);
        var expr=vec4f(0.0);
        var squint=clamp(crewStandFace.global.y*0.52+crewStandFace.global.z*0.24,0.0,0.75);
        var nod=0.0;var tilt=0.0;
        if(woundAmt>0.05){
          // Wounded sailors/soldiers grimace naturally in pain
          expr.y=max(expr.y,woundAmt*0.72);
          expr.w=max(expr.w,woundAmt*0.80);
          viseme.x=max(viseme.x,woundAmt*0.18);
          squint=max(squint,woundAmt*0.55);
        }else if(!isSpeaker){
          // Subtle warm ambient life when close & facing the player (no frozen wax faces!)
          let mood=crewStandFace.global.x;
          let wave=0.5+0.5*sin(timeNow*0.55+seedH*6.28318);
          let warmClose=(1.0-smoothstep(2.2,5.0,distCam))*frontCam;
          expr.x=clamp(max(0.0,mood)*0.32+warmClose*(0.16+0.12*seedH)*wave,0.0,0.45);
          expr.y=clamp(max(0.0,-mood)*0.45+crewStandFace.global.z*0.30,0.0,0.65);
          expr.z=clamp(warmClose*0.12*wave,0.0,0.25);
          expr.w=clamp(max(0.0,-mood)*0.40+crewStandFace.global.z*0.42+crewStandFace.global.y*0.25,0.0,0.70);
        }
        // Subtle idle micro-saccades for physical 3D eyeballs
        let sacCyc=u32(floor((timeNow+seedH*3.5)/3.1));
        let sacX=(crewStandFaceHash(identity0*241u+sacCyc*43u+3u)-0.5)*0.11;
        let sacY=(crewStandFaceHash(identity0*277u+sacCyc*61u+9u)-0.5)*0.05;
        eyeYaw=clamp(eyeYaw+sacX*(1.0-frontCam*0.65),-0.24,0.24);
        eyePitch=clamp(eyePitch+sacY*(1.0-frontCam*0.65),-0.14,0.14);
        if(isSpk0){
          viseme=crewStandFace.viseme0;
          expr=crewStandFace.expr0;
          nod=crewStandFace.focus.x;
          squint=max(squint,crewStandFace.extras.x);
          tilt=crewStandFace.extras.z;
          eyeYaw=clamp(eyeYaw+crewStandFace.gazeOff.x,-0.26,0.26);
          eyePitch=clamp(eyePitch+crewStandFace.gazeOff.y,-0.15,0.15);
          crewStandFaceAsym=crewStandFace.faceAsym*faceWeight;
          let g0=vec4f(crewStandFace.gest0.x,clamp(crewStandFace.gest0.y,0.0,1.0)*faceWeight,crewStandFace.gest0.z,crewStandFace.gest0.w);
          let g1=vec4f(crewStandFace.gest1.x,crewStandFace.gest1.y,crewStandFace.gest1.z*faceWeight,clamp(crewStandFace.gest1.w,0.0,1.0)*faceWeight);
          let aimWld=crewStandFace.gestAim.xyz;
          let aimLoc=vec3f(dot(aimWld,leftW),aimWld.y,dot(aimWld,fwdW));
          let aimW=clamp(crewStandFace.gestAim.w,0.0,1.0)*faceWeight;
          // Auto same-side arm selection when pointing to left vs right so arms NEVER clip across the torso!
          var g0Adj=g0;
          var g1Adj=g1;
          if(u32(clamp(floor(g0.x+0.5),0.0,11.0))==3u&&aimW>0.15&&abs(aimLoc.x)>0.22){
            let wantL=aimLoc.x>0.0;
            g0Adj.w=select(1.0,-1.0,wantL);
            let ptPose=max(g1.x,g1.y);
            if(wantL){g1Adj.x=select(2.0,ptPose,ptPose>0.5);g1Adj.y=0.0;}
            else{g1Adj.x=0.0;g1Adj.y=select(2.0,ptPose,ptPose>0.5);}
          }
          crewStandGest[0]=g0Adj;
          crewStandGest[1]=g1Adj;
          crewStandGest[2]=vec4f(aimLoc,aimW);
          let gAct=(g0.x>0.5&&g0.y>0.002)||abs(g1.z)>0.002||g1.w>0.002;
          crewStandGest[3]=vec4f(select(0.0,1.0,gAct),clamp(crewStandFace.gestListen.w,0.0,1.0)*faceWeight,timeNow,0.0);
        }else if(isSpk1){
          viseme=crewStandFace.viseme1;
          expr=crewStandFace.expr1;
          nod=crewStandFace.focus.y;
          squint=max(squint,crewStandFace.extras.y);
          tilt=crewStandFace.extras.w;
          eyeYaw=clamp(eyeYaw+crewStandFace.gazeOff.z,-0.26,0.26);
          eyePitch=clamp(eyePitch+crewStandFace.gazeOff.w,-0.15,0.15);
          crewStandFaceAsym=vec4f(crewStandFace.gestListen.x*faceWeight,0.0,0.0,0.0);
          let lLean=crewStandFace.gestListen.y*faceWeight;
          let lShrug=clamp(crewStandFace.gestListen.z,0.0,1.0)*faceWeight;
          crewStandGest[1]=vec4f(0.0,0.0,lLean,lShrug);
          let gAct=abs(lLean)>0.002||lShrug>0.002;
          crewStandGest[3]=vec4f(select(0.0,1.0,gAct),0.0,timeNow,0.0);
        }
        // Synchronized FACS facial expressions for active multiplayer emotes (runs independently of speaker0/speaker1!)
        if(emAct0){
          let ebFace=crewEmoteBodyEval(emId0,emPhase0,emElapsed0,emFlair0,emInt0);
          nod+=ebFace.head.x;
          tilt+=ebFace.head.y;
          lookYaw=clamp(lookYaw+ebFace.head.z,-0.55,0.55);
          if(emId0==1u){ // wave
            expr.x=max(expr.x,0.72*emInt0);
            expr.z=max(expr.z,0.35*emInt0);
          }else if(emId0==2u){ // dance_jig
            expr.x=max(expr.x,0.85*emInt0);
            expr.z=max(expr.z,0.38*emInt0);
            viseme.x=max(viseme.x,0.24*emInt0);
          }else if(emId0==3u){ // bow / curtsy
            expr.x=max(expr.x,0.46*emInt0);
          }else if(emId0==4u){ // cheer
            expr.x=max(expr.x,0.88*emInt0);
            expr.z=max(expr.z,0.62*emInt0);
            viseme.x=max(viseme.x,0.68*emInt0);
          }else if(emId0==5u){ // clap
            expr.x=max(expr.x,0.66*emInt0);
            expr.z=max(expr.z,0.22*emInt0);
          }else if(emId0==6u){ // salute
            expr.w=max(expr.w,0.16*emInt0);
          }else if(emId0==7u){ // laugh
            let chuckF=max(0.0,sin(emElapsed0*14.0));
            expr.x=max(expr.x,0.95*emInt0);
            expr.z=max(expr.z,0.30*emInt0);
            viseme.x=max(viseme.x,(0.40+0.34*chuckF)*emInt0);
            squint=max(squint,0.78*emInt0);
          }else if(emId0==8u){ // point / spy ahead
            squint=max(squint,0.55*emInt0);
            expr.w=max(expr.w,0.24*emInt0);
          }else if(emId0==9u){ // shrug
            expr.z=max(expr.z,0.72*emInt0);
            expr.y=max(expr.y,0.34*emInt0);
            viseme.w=max(viseme.w,0.40*emInt0);
          }else if(emId0==10u){ // facepalm
            expr.w=max(expr.w,0.85*emInt0);
            expr.y=max(expr.y,0.62*emInt0);
            squint=max(squint,0.90*emInt0);
          }
        }
        // Real human Duchenne smile / laugh cheek-tension eye-squint coupling!
        squint=clamp(squint+expr.x*0.48+expr.w*0.28,0.0,1.0);
        let blinkT=crewStandBlink(timeNow,identity0);
        crewStandFaceW[0]=viseme*faceWeight;
        crewStandFaceW[1]=expr*faceWeight;
        crewStandFaceW[2]=vec4f(blinkT*faceWeight,squint*faceWeight,eyeYaw*faceWeight,eyePitch*faceWeight);
        crewStandFaceW[3]=vec4f(nod*faceWeight,tilt*faceWeight,faceWeight,select(0.0,1.0,isSpeaker));
      }else if(emAct0){
        let ebFar=crewEmoteBodyEval(emId0,emPhase0,emElapsed0,emFlair0,emInt0);
        lookYaw=clamp(lookYaw+ebFar.head.z,-0.55,0.55);
        crewStandFaceW[3]=vec4f(ebFar.head.x,ebFar.head.y,0.0,0.0);
      }
      // Compensating cervical pitch-up (+0.088 * elderPosture) counters elder thoracic kyphosis so elders keep warm level eye contact!
      crewStandAxes[3]=vec4f(lookYaw,lookPitch+0.088*elderPosture0,plantL,plantR);
      // Evaluate 48-locus diploid human genome + live FACS musculature once per visible human in workgroup lane 0.
      let gCount=arrayLength(&crewStandGenomes);
      var gRec:HumanGenomePacked;
      var hasExplicitG=false;
      if(identity0<gCount){
        let cand=crewStandGenomes[identity0];
        if((cand.hdr.x&0xfeu)!=0u){gRec=cand;hasExplicitG=true;}
      }
      if(!hasExplicitG&&slot<gCount){
        let cand=crewStandGenomes[slot];
        if((cand.hdr.x&0xfeu)!=0u){gRec=cand;hasExplicitG=true;}
      }
      if(!hasExplicitG){
        gRec=humanGenomeSynthesize(identity0,female0,actor.skin.rgb,actor.hair.rgb,actor.face.w>1.5);
      }
      let evPheno=humanEvalPhenotype(gRec,stage0.w,1.0,0.5,crewStandFaceW[0],crewStandFaceW[1],crewStandFaceW[2],crewStandFace.global.z);
      for(var pk=0u;pk<16u;pk++){crewStandPheno[pk]=evPheno[pk];}
      // Feed live whole-face nostril flare (AU38) directly into Stage-3 sculpted FACS musculature!
      crewStandPheno[14].w=clamp(crewStandPheno[14].w+crewStandFaceAsym.z*0.85,0.0,1.0);
      let childN=hgClamp((15.5-stage0.w)/10.5,0.0,1.0);
      let elderN=humanAgeToElderness(stage0.w);
      crewStandStage=vec4f(stage0.w,childN,elderN,clamp(evPheno[0].x,0.52,1.22));
      crewStandMorphU=vec2u(humanMorphPackZ(identity0,female0),humanMorphPackW(childN,elderN,isMounted0));
      // Shared live 206-bone biomechanics (respiratory ribcage expansion, scapulohumeral clavicle lift, toe push-off)
      // synced identically with humanSkeleton206Stand so living skin & internal bones breathe and articulate in lockstep!
      let mSp5=crewStandJoints[slot*${N}u+${CREW_SLOT.spine_05}u];
      let mUL=crewStandJoints[slot*${N}u+${CREW_SLOT.upperarm_l}u];
      let mUR=crewStandJoints[slot*${N}u+${CREW_SLOT.upperarm_r}u];
      let mFL=crewStandJoints[slot*${N}u+${CREW_SLOT.foot_l}u];
      let mFR=crewStandJoints[slot*${N}u+${CREW_SLOT.foot_r}u];
      let thUp0=normalize(mSp5[1].xyz+vec3f(0.0,1e-5,0.0));
      let thFwd0=normalize(mSp5[2].xyz+vec3f(0.0,0.0,1e-5));
      let fPosL=(mFL*vec4f(crewStandRig[1u+${CREW_SLOT.foot_l}u].xyz,1.0)).xyz;
      let fPosR=(mFR*vec4f(crewStandRig[1u+${CREW_SLOT.foot_r}u].xyz,1.0)).xyz;
      let strideLen0=clamp(length(fPosL.xz-fPosR.xz)-0.22,0.0,0.75);
      let bioB=humanBiomechBreath(identity0,timeNow,strideLen0);
      let armDirL=normalize(mUL[0].xyz+vec3f(1e-5,0.0,0.0));
      let armDirR=normalize(-mUR[0].xyz+vec3f(-1e-5,0.0,0.0));
      let elevL0=clamp((dot(armDirL,thUp0)+0.45)*0.60,0.0,1.0);
      let elevR0=clamp((dot(armDirR,thUp0)+0.45)*0.60,0.0,1.0);
      let strideLR0=dot(fPosL-fPosR,thFwd0);
      crewStandBio[0]=vec4f(clamp(bioB.x+crewStandGest[3].y*0.65,-1.15,1.45),bioB.y,bioB.z,bioB.w);
      crewStandBio[1]=vec4f(elevL0*0.16+bioB.x*bioB.y*0.022,elevR0*0.16+bioB.x*bioB.y*0.022,clamp(-strideLR0*1.4,0.0,0.34),clamp(strideLR0*1.4,0.0,0.34));
      // Compute live MRI-calibrated 16-channel anatomical muscle activations directly from posed joint angles & stride load!
      let mLL=crewStandJoints[slot*${N}u+${CREW_SLOT.lowerarm_l}u];
      let mLR=crewStandJoints[slot*${N}u+${CREW_SLOT.lowerarm_r}u];
      let mTL=crewStandJoints[slot*${N}u+${CREW_SLOT.thigh_l}u];
      let mTR=crewStandJoints[slot*${N}u+${CREW_SLOT.thigh_r}u];
      let mCL=crewStandJoints[slot*${N}u+${CREW_SLOT.calf_l}u];
      let mCR=crewStandJoints[slot*${N}u+${CREW_SLOT.calf_r}u];
      let foreDirL=normalize(mLL[0].xyz+vec3f(1e-5,0.0,0.0));
      let foreDirR=normalize(-mLR[0].xyz+vec3f(-1e-5,0.0,0.0));
      let elbFlexL=clamp((1.0-dot(armDirL,foreDirL))*0.85,0.0,1.0);
      let elbFlexR=clamp((1.0-dot(armDirR,foreDirR))*0.85,0.0,1.0);
      let armFwdL=clamp(dot(armDirL,thFwd0),0.0,1.0);
      let armFwdR=clamp(dot(armDirR,thFwd0),0.0,1.0);
      let thDirL=normalize(-mTL[1].xyz+vec3f(0.0,-1e-5,0.0));
      let thDirR=normalize(-mTR[1].xyz+vec3f(0.0,-1e-5,0.0));
      let cfDirL=normalize(-mCL[1].xyz+vec3f(0.0,-1e-5,0.0));
      let cfDirR=normalize(-mCR[1].xyz+vec3f(0.0,-1e-5,0.0));
      let kneeFlexL=clamp((1.0-dot(thDirL,cfDirL))*1.25,0.0,1.0);
      let kneeFlexR=clamp((1.0-dot(thDirR,cfDirR))*1.25,0.0,1.0);
      let exert0=clamp(bioB.w+strideLen0*0.65+crewStandGest[3].y*0.35,0.0,1.0);
      let toeL0=clamp(-strideLR0*2.6,0.0,1.0);
      let toeR0=clamp(strideLR0*2.6,0.0,1.0);
      crewStandMusc[0]=vec4f(
        clamp(0.22+0.72*elevL0+0.25*armFwdL+0.18*exert0,0.0,1.0),
        clamp(0.20+0.78*elbFlexL+0.16*exert0,0.0,1.0),
        clamp(0.20+0.55*(1.0-elbFlexL)*(0.40+0.60*elevL0)+0.28*exert0,0.0,1.0),
        clamp(0.22+0.58*elbFlexL+0.28*exert0,0.0,1.0)
      );
      crewStandMusc[1]=vec4f(
        clamp(0.22+0.72*elevR0+0.25*armFwdR+0.18*exert0,0.0,1.0),
        clamp(0.20+0.78*elbFlexR+0.16*exert0,0.0,1.0),
        clamp(0.20+0.55*(1.0-elbFlexR)*(0.40+0.60*elevR0)+0.28*exert0,0.0,1.0),
        clamp(0.22+0.58*elbFlexR+0.28*exert0,0.0,1.0)
      );
      crewStandMusc[2]=vec4f(
        clamp(0.22+0.48*max(armFwdL,armFwdR)+0.28*exert0+max(0.0,bioB.x)*0.12,0.0,1.0),
        clamp(0.24+0.42*exert0+0.28*strideLen0+abs(bioB.x)*0.12,0.0,1.0),
        clamp(0.22+0.48*max(elevL0,elevR0)+0.28*exert0,0.0,1.0),
        clamp(-lookYaw*1.45,-1.0,1.0)
      );
      crewStandMusc[3]=vec4f(
        clamp(0.24+0.58*kneeFlexL*(0.45+0.55*plantL)+0.35*strideLen0+0.22*plantL,0.0,1.0),
        clamp(0.24+0.58*kneeFlexR*(0.45+0.55*plantR)+0.35*strideLen0+0.22*plantR,0.0,1.0),
        clamp(0.24+0.56*toeL0+0.30*plantL+0.28*strideLen0,0.0,1.0),
        clamp(0.24+0.56*toeR0+0.30*plantR+0.28*strideLen0,0.0,1.0)
      );
    }
  }
  workgroupBarrier();
  let eL0=crewStandRig[1u+${N}u+5u].xyz;
  let eR0=crewStandRig[1u+${N}u+6u].xyz;
  let faceRef0=vec4f(0.5*(eL0.x+eR0.x),0.5*(eL0.y+eR0.y),0.5*(eL0.z+eR0.z),max(abs(eL0.x-eR0.x)*0.5,0.026));
  // Single-Source-of-Truth Skeleton-First Joint Pivots: evaluate Layer-1 humanOsteologyMorphPoint across all 93 joints
  // in parallel so every bone socket, facial pivot, knuckle, and actor-space emote/IK pivot matches the exact skull & skeleton!
  if(!gone){
    let bioStand=HumanBiometricsGPU(
      crewStandPheno[0],crewStandPheno[1],crewStandPheno[2],crewStandPheno[3],
      crewStandPheno[4],crewStandPheno[5],crewStandPheno[6],crewStandPheno[7],
      vec4f(0.0),vec4f(0.0),faceRef0,
      vec4f(0.0),vec4f(0.0),vec4f(0.0),vec4f(0.0)
    );
    for(var j=lane;j<${N}u;j+=64u){
      let rRaw=select(
        crewStandRig[${CREW_RIG_REST_OFFSET}u+j].xyz,
        crewStandRig[1u+${N}u+(j-10u)].xyz,
        j>=10u&&j<=22u
      );
      crewStandRestM[j]=vec4f(humanOsteologyMorphPoint(rRaw,crewStandMorphU.x,crewStandMorphU.y,bioStand),0.0);
    }
  }
  workgroupBarrier();
  if(!gone&&lane==0u){
    // Exact topological osteological pivot conjugation: pCorr[j] = pCorr[par] + (Q_par - Q_j) * d_j
    // Zero double-shift in rest pose; 0.000 mm seam across spine, neck, head, face, arms, hands, and legs at every pose!
    crewStandPcorr[0]=vec4f(0.0);
    for(var j=1u;j<${N}u;j++){
      if(j>=10u&&j<=22u){
        crewStandPcorr[j]=crewStandPcorr[${CREW_SLOT.head}u];
        continue;
      }
      if((j>=${CREW_SLOT.index_metacarpal_l}u&&j<=${CREW_SLOT.thumb_03_l}u)||(j>=${CREW_SLOT.index_metacarpal_r}u&&j<=${CREW_SLOT.thumb_03_r}u)){
        let hS=select(${CREW_SLOT.hand_r}u,${CREW_SLOT.hand_l}u,j<=${CREW_SLOT.thumb_03_l}u);
        crewStandPcorr[j]=crewStandPcorr[hS];
        continue;
      }
      let par=CREW_STAND_PARENTS[j];
      let Jj=crewStandJoints[slot*${N}u+j];
      let Jp=crewStandJoints[slot*${N}u+par];
      let jLive=max(max(length(Jj[0].xyz),length(Jj[1].xyz)),length(Jj[2].xyz))>0.01;
      let pLive=max(max(length(Jp[0].xyz),length(Jp[1].xyz)),length(Jp[2].xyz))>0.01;
      if(jLive&&pLive){
        let dj=crewStandRestM[j].xyz-crewStandRig[${CREW_RIG_REST_OFFSET}u+j].xyz;
        crewStandPcorr[j]=vec4f(crewStandPcorr[par].xyz+crewStandMat3Mul(Jp,dj)-crewStandMat3Mul(Jj,dj),0.0);
      }else{
        crewStandPcorr[j]=crewStandPcorr[par];
      }
    }
    let over0=1.0/scale;
    // Exact morphed & conjugated actor-space pivots for head-look, pelvis bounce, gestures, emotes, drill & slope IK!
    let mNeck=(crewStandJoints[slot*${N}u+${CREW_SLOT.neck_01}u]*vec4f(crewStandRestM[${CREW_SLOT.neck_01}u].xyz,1.0)).xyz+crewStandPcorr[${CREW_SLOT.neck_01}u].xyz;
    crewStandAxes[2]=vec4f(crewStandTurn((T*vec4f(mNeck,1.0)).xyz-T[3].xyz)*over0,0.0);
    let mPelv=(crewStandJoints[slot*${N}u+${CREW_SLOT.pelvis}u]*vec4f(crewStandRestM[${CREW_SLOT.pelvis}u].xyz,1.0)).xyz+crewStandPcorr[${CREW_SLOT.pelvis}u].xyz;
    crewStandPelvisPiv=vec4f(crewStandTurn((T*vec4f(mPelv,1.0)).xyz-T[3].xyz)*over0,0.0);
    if((crewStandGest[3].x>0.5||crewStandEmoteU.z>0u||crewStandEmoteU.w>=4u||crewStandPosture.x>0.005)&&!severed){
      let bioS0A=crewStandBio[1];
      let relShLA=crewStandRestM[${CREW_SLOT.upperarm_l}u].xyz-crewStandRestM[${CREW_SLOT.clavicle_l}u].xyz;
      let relShRA=crewStandRestM[${CREW_SLOT.upperarm_r}u].xyz-crewStandRestM[${CREW_SLOT.clavicle_r}u].xyz;
      let liftLA=crewStandMat3Mul(crewStandJoints[slot*${N}u+${CREW_SLOT.clavicle_l}u],crewStandRotAxis(vec3f(0.0,0.0,1.0),bioS0A.x)*relShLA-relShLA);
      let liftRA=crewStandMat3Mul(crewStandJoints[slot*${N}u+${CREW_SLOT.clavicle_r}u],crewStandRotAxis(vec3f(0.0,0.0,1.0),-bioS0A.y)*relShRA-relShRA);
      let aSlots=array<u32,9>(
        ${CREW_SLOT.spine_02}u,
        ${CREW_SLOT.clavicle_l}u,${CREW_SLOT.upperarm_l}u,${CREW_SLOT.lowerarm_l}u,${CREW_SLOT.hand_l}u,
        ${CREW_SLOT.clavicle_r}u,${CREW_SLOT.upperarm_r}u,${CREW_SLOT.lowerarm_r}u,${CREW_SLOT.hand_r}u
      );
      for(var ai=0u;ai<9u;ai++){
        let k=aSlots[ai];
        let cLift=select(select(vec3f(0.0),liftRA,ai>=6u),liftLA,ai>=2u&&ai<=4u);
        let mP=(crewStandJoints[slot*${N}u+k]*vec4f(crewStandRestM[k].xyz,1.0)).xyz+crewStandPcorr[k].xyz+cLift;
        crewStandArmPiv[ai]=vec4f(crewStandTurn((T*vec4f(mP,1.0)).xyz-T[3].xyz)*over0,0.0);
      }
    }
    if(${ground ? 'true' : '(crewStandEmoteU.z>0u||crewStandPosture.x>0.005)'}){
      let lSlots=array<u32,6>(
        ${CREW_SLOT.thigh_l}u,${CREW_SLOT.calf_l}u,${CREW_SLOT.foot_l}u,
        ${CREW_SLOT.thigh_r}u,${CREW_SLOT.calf_r}u,${CREW_SLOT.foot_r}u
      );
      for(var li=0u;li<6u;li++){
        let k=lSlots[li];
        let mP=(crewStandJoints[slot*${N}u+k]*vec4f(crewStandRestM[k].xyz,1.0)).xyz+crewStandPcorr[k].xyz;
        crewStandLegPivots[li]=vec4f(crewStandTurn((T*vec4f(mP,1.0)).xyz-T[3].xyz)*over0,0.0);
      }
    }
  }
  workgroupBarrier();
  let at=person*${CREW_CONTINUUM_POSE_VEC4S}u;
  let slack=crewStandRig[0].y+${ground ? '0.06' : '0.02'}+crewStandAxes[2].w+select(0.0,${CREW_CONTINUUM_SEVERED_SLACK.toFixed(2)},severed)+select(0.0,0.38,crewStandGest[3].x>0.5)+select(0.0,0.48,crewStandEmoteU.z>0u)+select(0.0,0.34,crewStandEmoteU.w>=4u);
  if(!gone){
    if(lane<HUMAN_PHENOTYPE_VEC4S){
      skinnedPoses[at+1u+${N}u*4u+lane]=crewStandPheno[lane];
    }else if(lane==HUMAN_PHENOTYPE_VEC4S){
      skinnedPoses[at+1u+${N}u*4u+HUMAN_PHENOTYPE_VEC4S]=faceRef0;
    }else if(lane<HUMAN_PHENOTYPE_VEC4S+1u+${CREW_MUSCLE_VEC4S}u){
      skinnedPoses[at+1u+${N}u*4u+lane]=crewStandMusc[lane-(HUMAN_PHENOTYPE_VEC4S+1u)];
    }
    let over=1.0/scale;
    let leftW=crewStandAxes[0].xyz;let fwdW=crewStandAxes[1].xyz;let pNeck=crewStandAxes[2].xyz;
    let lookYaw=crewStandAxes[3].x;let lookPitch=crewStandAxes[3].y+crewStandFaceW[3].x;let headTilt=crewStandFaceW[3].y;
    let faceActive=crewStandFaceW[3].z>0.001;
    let vis=crewStandFaceW[0];let expF=crewStandFaceW[1];let eyeF=crewStandFaceW[2];
    let muscleTone=clamp(crewStandPheno[7].w,0.55,1.15);
    let childN=crewStandStage.y;
    let cCurve=select(0.0,pow(childN,0.84),childN>0.001);
    let emId=crewStandEmoteU.x;
    let emOn=crewStandEmoteU.z>0u&&!severed;
    let drillCode=crewStandEmoteU.w;
    let drillOn=drillCode>=4u&&!emOn&&!severed;
    let emInt=select(0.0,crewStandEmoteF.x,emOn);
    let emPhase=crewStandEmoteF.y;
    let emElapsed=crewStandEmoteF.z;
    let emFlair=crewStandEmoteF.w;
    let elderPosture=crewStandPosture.x;
    let elderKneeLift=crewStandPosture.y;
    let emLegBlend=crewStandPosture.w;
    let emBody=crewEmoteBodyEval(select(0u,emId,emOn),emPhase,emElapsed,emFlair,emInt);
    let pPelv=crewStandPelvisPiv.xyz;${ground ? `
    let plantL=crewStandAxes[3].z;let plantR=crewStandAxes[3].w;
    let footLiftL=crewStandGround.z;let footLiftR=crewStandGround.w;let gNorm=crewStandGNorm.xyz;` : `
    let plantL=0.0;let plantR=0.0;let footLiftL=0.0;let footLiftR=0.0;let gNorm=vec3f(0.0,1.0,0.0);`}
    for(var j=lane;j<${N}u;j+=64u){
      var J=crewStandJoints[slot*${N}u+j];
      let jointLive=max(max(length(J[0].xyz),length(J[1].xyz)),length(J[2].xyz))>0.01;
      // Universal hierarchical GPU facial rig across ALL 13 FACIAL_* joints (slots 10..22):
      // jaw pitch (+ beard/teeth/tongue), lip visemes, smile/frown corners, physical eyeball gaze,
      // Duchenne cheek-tension eyelid squint, synchronized blinking, pediatric eye/brow openness, and speech-driven brows!
      if((faceActive||cCurve>0.005)&&jointLive&&j>=10u&&j<=22u){
        // Exact osteologically morphed TMJ condyle & lower lip pivots (directly from Layer-1 humanOsteologyMorphPoint!)
        let pJaw=crewStandRestM[10u].xyz;
        let pLipL=crewStandRestM[11u].xyz;
        // Per-model millimeter-calibrated mandible opening (~11.4 mm max across all 88-106 mm TMJ lever arms)
        let jawLever=clamp(pLipL.z-pJaw.z,0.055,0.130);
        let effJaw=clamp(vis.x,0.0,1.0)*(1.0-0.60*clamp(vis.w,0.0,1.0));
        let jawAng=effJaw*(0.0114/jawLever);
        let Mjaw=crewStandMatPivot(crewStandRotAxis(vec3f(1.0,0.0,0.0),jawAng),pJaw);
        // Commissures (modiolus) ride 52% of mandible opening arc so open vowels stay broad ovals (zero lower-lip V-pinch!)
        let MjawCor=crewStandMatPivot(crewStandRotAxis(vec3f(1.0,0.0,0.0),jawAng*0.52),pJaw);
        var D=mat4x4f(vec4f(1.0,0.0,0.0,0.0),vec4f(0.0,1.0,0.0,0.0),vec4f(0.0,0.0,1.0,0.0),vec4f(0.0,0.0,0.0,1.0));
        if(j==10u){
          D=Mjaw;
        }else if(j==11u){
          // Lower lip carries broad flat U-arch opening + forward Z-roll countering Mjaw's backward swing
          let llY=-effJaw*0.0048-expF.x*0.0004*muscleTone+expF.y*0.0006*muscleTone+vis.w*0.0020;
          let llZ=effJaw*0.0024+vis.y*0.0026-vis.w*0.0010;
          D=Mjaw*crewStandMatTrans(vec3f(0.0,llY,llZ));
        }else if(j==12u){
          // Upper lip lifts warmly on smile and gently on open vowels (damped on frown so center never tents upward)
          let luY=expF.x*0.0032*muscleTone+effJaw*0.0014*(1.0-0.60*expF.y)-expF.y*0.0018*muscleTone-vis.w*0.0018;
          let luZ=vis.y*0.0026+expF.x*0.0005*muscleTone-vis.w*0.0008;
          D=crewStandMatTrans(vec3f(0.0,luY,luZ));
        }else if(j==13u||j==14u){
          // Lip corners follow MjawCor; asymmetric smirk lifts one corner cleanly while relaxing the other
          let sgn=select(-1.0,1.0,j==13u);
          let sA=crewStandFaceAsym.y;
          let smSide=clamp(expF.x+select(max(0.0,-sA),max(0.0,sA),j==13u)*0.72-select(max(0.0,sA),max(0.0,-sA),j==13u)*0.22,0.0,1.15);
          let smileDamp=1.0-0.45*effJaw;
          let frownDamp=1.0-0.35*effJaw;
          let roundIn=vis.y*(1.0-0.40*effJaw);
          let dx=sgn*(smSide*0.0052*muscleTone+vis.z*0.0026-expF.y*0.0015*muscleTone-roundIn*0.0016);
          let dy=(smSide*0.0074*smileDamp-expF.y*0.0052*frownDamp)*muscleTone;
          let dz=-smSide*0.0044*muscleTone-vis.z*0.0015+vis.y*0.0022;
          D=MjawCor*crewStandMatTrans(vec3f(dx,dy,dz));
        }else if(j==15u||j==16u){
          // Pivot physical 24 mm oculus globe around its exact osteologically morphed bony orbital socket!
          let pEye=crewStandRestM[j].xyz;
          let Re=crewStandRotAxis(vec3f(0.0,1.0,0.0),eyeF.z)*crewStandRotAxis(vec3f(1.0,0.0,0.0),-eyeF.w);
          D=crewStandMatPivot(Re,pEye);
        }else if(j==17u||j==19u){
          // Upper eyelid: live blink + warm Duchenne smile squint + expressive lidWiden + bright open pediatric lift
          let openChild=0.0014*cCurve*(1.0-eyeF.x);
          let lidW=crewStandFaceAsym.w*0.0022*(1.0-eyeF.x)*(1.0-0.55*expF.x);
          let browLid=expF.z*0.0012*(1.0-0.65*expF.x)*muscleTone;
          let dyU=-eyeF.x*0.0024-eyeF.y*0.0018-expF.w*0.0013*muscleTone+browLid+lidW+openChild;
          let dzU=eyeF.x*0.0008+eyeF.y*0.0006;
          D=crewStandMatTrans(vec3f(0.0,dyU,dzU));
        }else if(j==18u||j==20u){
          // Lower eyelid: Duchenne smile/laugh cheek-tension lift + gentle pediatric palpebral openness
          let openChildL=-0.0005*cCurve*(1.0-eyeF.x);
          let dyL=(expF.x*0.0012+eyeF.y*0.0010)*muscleTone+eyeF.x*0.0005+openChildL;
          let dzL=(expF.x+eyeF.y+eyeF.x)*0.00045;
          D=crewStandMatTrans(vec3f(0.0,dyL,dzL));
        }else if(j==21u||j==22u){
          // Brows: expressive speech-stress raise, independent asymmetric skeptical single-brow arch, worry/anger furrow knit!
          let sgn=select(-1.0,1.0,j==21u);
          let bA=crewStandFaceAsym.x;
          let bRaiseSide=clamp(expF.z+select(max(0.0,-bA),max(0.0,bA),j==21u)*0.95-select(max(0.0,bA),max(0.0,-bA),j==21u)*0.28,-0.25,1.35);
          let bDip=select(max(0.0,bA),max(0.0,-bA),j==21u)*0.22;
          let dxB=-sgn*(expF.w+bDip*0.5)*0.0034*muscleTone;
          let dyB=(bRaiseSide*0.0056-(expF.w+bDip)*0.0044)*muscleTone-eyeF.y*0.0014+0.0022*cCurve;
          let dzB=(expF.w+bDip)*0.0014*muscleTone-0.0008*cCurve;
          D=crewStandMatTrans(vec3f(dxB,dyB,dzB));
        }
        J=crewStandHeadM*D;
      }
      // Exact parent-anchored biometric pivot conjugation: (R_anchor - R_j) * delta ensures zero double-shift in T-pose
      // while rotating widened shoulders, elongated forearms/shins, wider pelvis, and longer necks around their true sockets!
      if(jointLive){
        // Re-parent all 19 hand/finger joints per hand cleanly onto the straight bind-space wrist (hand_l/r) BEFORE
        // biometric pivot conjugation and finger articulation — eliminates the 224-deg overfolded Idle fist baked into
        // base clips AND ensures zero wrist-to-finger drift across all 12 bodies!
        if((j>=${CREW_SLOT.index_metacarpal_l}u&&j<=${CREW_SLOT.thumb_03_l}u)||(j>=${CREW_SLOT.index_metacarpal_r}u&&j<=${CREW_SLOT.thumb_03_r}u)){
          let hSlot0=select(${CREW_SLOT.hand_r}u,${CREW_SLOT.hand_l}u,j<=${CREW_SLOT.thumb_03_l}u);
          let Jhand0=crewStandJoints[slot*${N}u+hSlot0];
          if(max(max(length(Jhand0[0].xyz),length(Jhand0[1].xyz)),length(Jhand0[2].xyz))>0.01){J=Jhand0;}
        }
        // Apply exact topological osteological pivot conjugation across all 93 joints (single-source-of-truth from crewStandRestM!)
        J[3]+=vec4f(crewStandPcorr[j].xyz,0.0);
        // Live 206-bone biomechanical motion enrichment on living skin/clothing joints (locked to internal skeleton):
        //   - Thoracic breathing ribcage lift & lateral bucket-handle expansion (spine_03..05)
        //   - Scapulohumeral clavicle elevation & protraction (clavicle_l/r)
        //   - Physiological tenodesis finger curl cascade (all 19 finger/thumb joints per hand -> zero flat mannequin paddles!)
        //   - Gait-synchronized forefoot toe-off articulation (ball_l/r)
        let bioB0=crewStandBio[0];
        let bioS0=crewStandBio[1];
        let brVal=bioB0.x*bioB0.y;
        let jPiv=crewStandRestM[j].xyz;
        if(j>=${CREW_SLOT.spine_03}u&&j<=${CREW_SLOT.spine_05}u){
          let ribW=select(1.0,0.65,j==${CREW_SLOT.spine_05}u);
          let Sbr=mat3x3f(
            vec3f(1.0+brVal*0.014*ribW,0.0,0.0),
            vec3f(0.0,1.0+brVal*0.005*ribW,0.0),
            vec3f(0.0,0.0,1.0+brVal*0.022*ribW)
          );
          let Rbr=crewStandRotAxis(vec3f(1.0,0.0,0.0),-brVal*0.015*ribW);
          J=J*crewStandMatPivot(Rbr*Sbr,jPiv);
        }else if((j>=${CREW_SLOT.clavicle_l}u&&j<=${CREW_SLOT.thumb_03_l}u)||(j>=${CREW_SLOT.clavicle_r}u&&j<=${CREW_SLOT.thumb_03_r}u)){
          // Scapulohumeral clavicle elevation + exact acromioclavicular socket coupling to entire arm (0.000 mm shoulder seam!)
          let isLArmC=j<=${CREW_SLOT.thumb_03_l}u;
          let clavSlotC=select(${CREW_SLOT.clavicle_r}u,${CREW_SLOT.clavicle_l}u,isLArmC);
          let shSlotC=select(${CREW_SLOT.upperarm_r}u,${CREW_SLOT.upperarm_l}u,isLArmC);
          let sgnC=select(-1.0,1.0,isLArmC);
          let cElev=select(bioS0.y,bioS0.x,isLArmC);
          let RclavC=crewStandRotAxis(vec3f(0.0,0.0,1.0),sgnC*cElev);
          if(j==clavSlotC){
            J=J*crewStandMatPivot(RclavC,crewStandRestM[clavSlotC].xyz);
          }else{
            let relShC=crewStandRestM[shSlotC].xyz-crewStandRestM[clavSlotC].xyz;
            let dShLift=RclavC*relShC-relShC;
            J[3]+=vec4f(crewStandMat3Mul(crewStandJoints[slot*${N}u+clavSlotC],dShLift),0.0);
          }
        }
        if((j>=${CREW_SLOT.hand_l}u&&j<=${CREW_SLOT.thumb_03_l}u)||(j>=${CREW_SLOT.hand_r}u&&j<=${CREW_SLOT.thumb_03_r}u)){
          let isLHand=j<=${CREW_SLOT.thumb_03_l}u;
          let sgnH=select(-1.0,1.0,isLHand);
          let handSlot=select(${CREW_SLOT.hand_r}u,${CREW_SLOT.hand_l}u,isLHand);
          let pHandRest=crewStandRestM[handSlot].xyz;
          let gOn=crewStandGest[3].x>0.5&&!severed;
          let gIdH=u32(clamp(floor(crewStandGest[0].x+0.5),0.0,11.0));
          let gIntH=select(0.0,crewStandGest[0].y,gOn);
          // Rest-space radiocarpal wrist flexion/extension & side-to-side wave (applies cleanly to hand + all 19 hand bones!)
          var wrF=0.0;var wrW=0.0;
          if(gOn&&gIdH>0u&&gIntH>0.002){
            let hDom=crewStandGest[0].w;
            let isBilatH=abs(hDom)<0.5;
            let isDomH=(isLHand&&hDom<0.0)||(!isLHand&&hDom>=0.0);
            let aH=crewGestArmAngles(gIdH,crewStandGest[0].z,crewStandGest[3].z,sgnH,isDomH,isBilatH,crewStandGest[2].xyz,crewStandGest[2].w);
            wrF=aH.arm.z*gIntH;
            wrW=aH.arm.w*gIntH;
          }
          if(emOn&&emInt>0.002){
            let aE=crewEmoteArmAngles(emId,emPhase,emElapsed,emFlair,sgnH);
            wrF=mix(wrF,aE.arm.z*emInt,emInt);
            wrW=mix(wrW,aE.arm.w*emInt,emInt);
          }else if(drillOn&&!gOn){
            let legSwingH=clamp((bioS0.w-bioS0.z)*2.94,-1.0,1.0);
            let aD=crewDrillArmAngles(drillCode,crewStandGest[3].z,sgnH,legSwingH);
            wrF=aD.arm.z;
            wrW=aD.arm.w;
          }
          if(abs(wrF)>1e-4||abs(wrW)>1e-4){
            let Rwr=crewStandRotAxis(vec3f(0.0,0.0,1.0),-sgnH*wrF)*crewStandRotAxis(vec3f(0.0,1.0,0.0),sgnH*wrW);
            J=J*crewStandMatPivot(Rwr,pHandRest);
          }
          // Exact 3-joint parent-chained finger pose solver across all 30 hand/finger joints (shared with 206-bone skeleton!):
          // NOTE: CREW_SLOT order is index(0..3), middle(4..7), PINKY(8..11), RING(12..15), thumb(16..18)!
          if(j!=handSlot){
            let relH=select(j-${CREW_SLOT.index_metacarpal_r}u,j-${CREW_SLOT.index_metacarpal_l}u,isLHand);
            let isThumbH=relH>=16u;
            let grpH=relH/4u;
            let digitH=select(select(select(grpH+2u,5u,grpH==2u),4u,grpH==3u),1u,isThumbH);
            let rankH=select(relH%4u,relH-16u+1u,isThumbH);
            if(rankH>0u){
              let relaxBase=0.14+0.055*f32(max(digitH,2u)-2u)+0.015*sin(bioB0.z+f32(digitH)*0.55+sgnH);
              let holdGrasp=u32(floor(max(0.0,crewStandActors[slot].trousers.w)))&7u;
              let handHolds=(holdGrasp==2u)||(holdGrasp==1u&&!isLHand)||(holdGrasp==3u&&isLHand);
              let gestPoseId=u32(clamp(floor(select(crewStandGest[1].y,crewStandGest[1].x,isLHand)+0.5),0.0,9.0));
              let emPoseId=crewEmoteHandPose(emId,sgnH,emFlair);
              let useEmHand=emOn&&emInt>0.12;
              let drillPoseId=crewDrillHandPose(drillCode,sgnH);
              let useDrillHand=drillOn&&!useEmHand&&gIntH<0.5&&drillPoseId>0u;
              let basePoseId=select(select(gestPoseId,drillPoseId,useDrillHand),emPoseId,useEmHand);
              let baseInt=select(select(gIntH,0.92,useDrillHand),max(gIntH,emInt),useEmHand);
              let poseId=select(basePoseId,4u,handHolds&&baseInt<0.5);
              let effInt=select(baseInt,max(baseInt,0.88),handHolds);
              let hp=humanHandPoseAngles(poseId,digitH,relaxBase);
              let curlTarget=mix(select(relaxBase,0.16,isThumbH),hp.x,effInt);
              let spreadTarget=mix(select(0.0,0.08,isThumbH),hp.y,effInt);
              let slot1=j-(rankH-1u);
              let p1=crewStandRestM[slot1].xyz;
              let p2=crewStandRestM[slot1+1u].xyz;
              let p3=crewStandRestM[slot1+2u].xyz;
              if(isThumbH){
                let tAxis=normalize(p3-p1+vec3f(sgnH*0.01,0.0,0.01));
                let tAb=normalize(cross(vec3f(0.0,1.0,0.0),tAxis)+vec3f(0.0,0.0,1e-4));
                let R1=crewStandRotAxis(vec3f(0.0,1.0,0.0),sgnH*curlTarget*0.48)*crewStandRotAxis(tAb,-spreadTarget*0.75);
                J=J*crewStandMatPivot(R1,p1);
                if(rankH>=2u){
                  let R2=crewStandRotAxis(vec3f(0.0,1.0,0.0),sgnH*curlTarget*0.55)*crewStandRotAxis(tAb,-spreadTarget*0.25);
                  J=J*crewStandMatPivot(R2,p2);
                }
                if(rankH>=3u){
                  let R3=crewStandRotAxis(vec3f(0.0,1.0,0.0),sgnH*curlTarget*0.50);
                  J=J*crewStandMatPivot(R3,p3);
                }
              }else{
                // Exact per-finger anatomical flexion hinge axis perpendicular to THIS finger's rest bone direction!
                let fAxis=normalize(p3-p1+vec3f(sgnH*0.01,0.0,0.0));
                let curlAx=normalize(cross(fAxis,vec3f(0.0,-1.0,0.0))+vec3f(0.0,0.0,-sgnH*1e-4));
                let c1=curlTarget*0.85;let c2=curlTarget*1.00;let c3=curlTarget*0.58;
                let R1=crewStandRotAxis(curlAx,c1)*crewStandRotAxis(vec3f(0.0,1.0,0.0),sgnH*spreadTarget);
                J=J*crewStandMatPivot(R1,p1);
                if(rankH>=2u){
                  let R2=crewStandRotAxis(curlAx,c2);
                  J=J*crewStandMatPivot(R2,p2);
                }
                if(rankH>=3u){
                  let R3=crewStandRotAxis(curlAx,c3);
                  J=J*crewStandMatPivot(R3,p3);
                }
              }
            }
          }
        }else if(j==${CREW_SLOT.ball_l}u||j==${CREW_SLOT.ball_r}u){
          let tAng=select(bioS0.w,bioS0.z,j==${CREW_SLOT.ball_l}u);
          if(tAng>0.01){J=J*crewStandMatPivot(crewStandRotAxis(vec3f(1.0,0.0,0.0),-tAng*0.55),jPiv);}
        }
      }
      let A=T*J;
      var x=crewStandTurn(A[0].xyz)*over;var y=crewStandTurn(A[1].xyz)*over;var z=crewStandTurn(A[2].xyz)*over;
      var t=crewStandTurn(A[3].xyz-T[3].xyz)*over;
      // Hierarchical actor-space pelvis bounce/sway/roll/yaw + elder thoracic kyphosis + co-speech & full-body emote kinematics!
      // Runs identically on living bodies & propagates through skinnedPoses into garments, hair, and the 206-bone skeleton!
      let gestOn=crewStandGest[3].x>0.5&&!severed&&jointLive;
      let drillAct=drillOn&&!gestOn&&jointLive;
      let upperActive=(gestOn||emOn||drillAct||elderPosture>0.005)&&!severed&&jointLive;
      var pNeckUse=pNeck;
      var Qpelv=mat3x3f(vec3f(1.0,0.0,0.0),vec3f(0.0,1.0,0.0),vec3f(0.0,0.0,1.0));
      var dPelv=vec3f(0.0);
      let hasPelvEm=emOn&&jointLive&&(abs(emBody.pelvis.x)+abs(emBody.pelvis.y)+abs(emBody.pelvis.z)+abs(emBody.pelvis.w)>1e-4);
      if(hasPelvEm&&j>=1u){
        Qpelv=crewStandRotAxis(vec3f(0.0,1.0,0.0),emBody.pelvis.w)*crewStandRotAxis(fwdW,emBody.pelvis.z);
        dPelv=vec3f(0.0,emBody.pelvis.x,0.0)+leftW*emBody.pelvis.y;
        x=Qpelv*x;y=Qpelv*y;z=Qpelv*z;
        t=Qpelv*(t-pPelv)+pPelv+dPelv;
        pNeckUse=Qpelv*(pNeck-pPelv)+pPelv+dPelv;
      }
      if(upperActive&&j>=${CREW_SLOT.spine_02}u&&j<=${CREW_SLOT.thumb_03_r}u){
        let pSp2Raw=crewStandArmPiv[0].xyz;
        let pSp2=select(pSp2Raw,Qpelv*(pSp2Raw-pPelv)+pPelv+dPelv,hasPelvEm);
        let gIdA=u32(clamp(floor(crewStandGest[0].x+0.5),0.0,11.0));
        let gIntA=select(0.0,crewStandGest[0].y,gestOn);
        let gHand=crewStandGest[0].w;
        var gLean=select(0.0,crewStandGest[1].z,gestOn);
        var gTwist=0.0;
        if(gestOn){
          if(gIdA==3u&&crewStandGest[2].w>0.01){
            gTwist=clamp(atan2(crewStandGest[2].x,max(crewStandGest[2].z,0.2))*0.24,-0.24,0.24)*crewStandGest[2].w*gIntA;
          }else if(gIdA==1u||gIdA==8u){
            gTwist=-gHand*0.05*gIntA*sin(crewStandGest[0].z*3.14159265);
          }
        }
        // Compose natural geriatric thoracic kyphosis (+0.105 rad forward arc on 84+ yr olds) with co-speech, emote & drill brace
        let drillBrace=select(0.0,select(-0.025,-0.048,drillCode==5u||drillCode==7u),drillAct);
        let tLean=0.105*elderPosture+drillBrace+mix(gLean,emBody.torso.x,emInt);
        let tTwist=mix(gTwist,emBody.torso.y,emInt);
        let tRoll=emBody.torso.z;
        var spW=1.0;
        if(j==${CREW_SLOT.spine_02}u){spW=0.22;}
        else if(j==${CREW_SLOT.spine_03}u){spW=0.50;}
        else if(j==${CREW_SLOT.spine_04}u){spW=0.78;}
        let pLeftW=normalize(Qpelv*leftW);
        let pFwdW=normalize(Qpelv*fwdW);
        let QtFull=crewStandRotAxis(vec3f(0.0,1.0,0.0),tTwist)*crewStandRotAxis(pLeftW,tLean)*crewStandRotAxis(pFwdW,tRoll);
        if(abs(tLean)>1e-4||abs(tTwist)>1e-4||abs(tRoll)>1e-4){
          let Qt=crewStandRotAxis(vec3f(0.0,1.0,0.0),tTwist*spW)*crewStandRotAxis(pLeftW,tLean*spW)*crewStandRotAxis(pFwdW,tRoll*spW);
          x=Qt*x;y=Qt*y;z=Qt*z;t=Qt*(t-pSp2)+pSp2;
          pNeckUse=QtFull*(pNeckUse-pSp2)+pSp2;
        }
        if((gestOn||emOn||drillAct)&&j>=${CREW_SLOT.clavicle_l}u&&j<=${CREW_SLOT.thumb_03_r}u){
          let isL=j<=${CREW_SLOT.thumb_03_l}u;
          let sideA=select(-1.0,1.0,isL);
          let pBase=select(5u,1u,isL);
          var shV=vec4f(0.0);var armV=vec4f(0.0);var clavElev=0.0;
          if(drillAct){
            let legSwingA=clamp((crewStandBio[1].w-crewStandBio[1].z)*2.94,-1.0,1.0);
            let armD=crewDrillArmAngles(drillCode,crewStandGest[3].z,sideA,legSwingA);
            shV=armD.sh;
            armV=armD.arm;
            clavElev=armD.clav;
          }
          if(gestOn){
            let isBilatA=abs(gHand)<0.5;
            let isDomA=(isL&&gHand<0.0)||(!isL&&gHand>=0.0);
            let armP=crewGestArmAngles(gIdA,crewStandGest[0].z,crewStandGest[3].z,sideA,isDomA,isBilatA,crewStandGest[2].xyz,crewStandGest[2].w);
            shV=armP.sh*gIntA;
            armV=armP.arm*gIntA;
            clavElev=max(armP.clav*gIntA,crewStandGest[1].w*0.20);
          }
          if(emOn){
            let emArm=crewEmoteArmAngles(emId,emPhase,emElapsed,emFlair,sideA);
            shV=mix(shV,emArm.sh*emInt,emInt);
            armV=mix(armV,emArm.arm*emInt,emInt);
            clavElev=mix(clavElev,emArm.clav*emInt,emInt);
          }
          let shFwd=shV.x;let shAbd=shV.y;let shInw=shV.z;let shExt=shV.w;
          let elFlex=armV.x;let faSup=armV.y;
          let rawClav=select(crewStandArmPiv[pBase].xyz,Qpelv*(crewStandArmPiv[pBase].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          let rawSh=select(crewStandArmPiv[pBase+1u].xyz,Qpelv*(crewStandArmPiv[pBase+1u].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          let rawEl=select(crewStandArmPiv[pBase+2u].xyz,Qpelv*(crewStandArmPiv[pBase+2u].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          let rawWr=select(crewStandArmPiv[pBase+3u].xyz,Qpelv*(crewStandArmPiv[pBase+3u].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          var pClav=QtFull*(rawClav-pSp2)+pSp2;
          var pSh=QtFull*(rawSh-pSp2)+pSp2;
          var pEl=QtFull*(rawEl-pSp2)+pSp2;
          var pWr=QtFull*(rawWr-pSp2)+pSp2;
          var armF=QtFull*Qpelv;
          if(abs(clavElev)>1e-4){
            let Qcl=crewStandRotAxis(normalize(armF*fwdW),sideA*clavElev);
            x=Qcl*x;y=Qcl*y;z=Qcl*z;t=Qcl*(t-pClav)+pClav;
            pSh=Qcl*(pSh-pClav)+pClav;
            pEl=Qcl*(pEl-pClav)+pClav;
            pWr=Qcl*(pWr-pClav)+pClav;
            armF=Qcl*armF;
          }
          let isPastClav=select(j>=${CREW_SLOT.upperarm_r}u,j>=${CREW_SLOT.upperarm_l}u,isL);
          if(isPastClav&&(abs(shFwd)+abs(shAbd)+abs(shInw)+abs(shExt)>1e-4)){
            let fUp=normalize(armF*vec3f(0.0,1.0,0.0));
            let fLeft=normalize(armF*leftW);
            let fFwd=normalize(armF*fwdW);
            let Qsh=crewStandRotAxis(fUp,-sideA*shInw)*crewStandRotAxis(fLeft,-shFwd)*crewStandRotAxis(fFwd,sideA*shAbd)*crewStandRotAxis(fUp,sideA*shExt);
            x=Qsh*x;y=Qsh*y;z=Qsh*z;t=Qsh*(t-pSh)+pSh;
            pEl=Qsh*(pEl-pSh)+pSh;
            pWr=Qsh*(pWr-pSh)+pSh;
            armF=Qsh*armF;
          }
          let isForearm=select(j>=${CREW_SLOT.lowerarm_r}u,j>=${CREW_SLOT.lowerarm_l}u,isL);
          if(isForearm&&abs(elFlex)>1e-4){
            let elAxis=normalize(armF*leftW);
            let Qel=crewStandRotAxis(elAxis,-elFlex);
            x=Qel*x;y=Qel*y;z=Qel*z;t=Qel*(t-pEl)+pEl;
            pWr=Qel*(pWr-pEl)+pEl;
            armF=Qel*armF;
          }
          if(isForearm&&abs(faSup)>1e-4){
            let faDir=pWr-pEl;
            let faLen=length(faDir);
            if(faLen>0.05){
              var rollW=1.0;
              if(j==${CREW_SLOT.lowerarm_l}u||j==${CREW_SLOT.lowerarm_r}u){rollW=0.12;}
              else if(j==${CREW_SLOT.lowerarm_twist_02_l}u||j==${CREW_SLOT.lowerarm_twist_02_r}u){rollW=0.50;}
              else if(j==${CREW_SLOT.lowerarm_twist_01_l}u||j==${CREW_SLOT.lowerarm_twist_01_r}u){rollW=0.80;}
              let Qroll=crewStandRotAxis(faDir/faLen,-sideA*faSup*rollW);
              x=Qroll*x;y=Qroll*y;z=Qroll*z;t=Qroll*(t-pEl)+pEl;
            }
          }
        }
      }
      if(j>=${CREW_SLOT.neck_01}u&&j<=22u&&(abs(lookYaw)>1e-4||abs(lookPitch)>1e-4||abs(headTilt)>1e-4)){
        let w=select(1.0,select(0.35,0.68,j==${CREW_SLOT.neck_02}u),j<${CREW_SLOT.head}u);
        let Q=crewStandRotAxis(vec3f(0.0,1.0,0.0),lookYaw*w)*crewStandRotAxis(leftW,-lookPitch*w)*crewStandRotAxis(fwdW,headTilt*w);
        x=Q*x;y=Q*y;z=Q*z;t=Q*(t-pNeckUse)+pNeckUse;
      }else if(j>=${CREW_SLOT.thigh_l}u&&j<=${CREW_SLOT.ball_r}u&&jointLive){
        let isLegL=j<=${CREW_SLOT.ball_l}u;
        let sideLeg=select(-1.0,1.0,isLegL);
        let lBase=select(3u,0u,isLegL);
        let emLeg=select(emBody.legsR,emBody.legsL,isLegL);
        let hasEmLeg=emOn&&(abs(emLeg.x)+abs(emLeg.y)+abs(emLeg.z)+abs(emLeg.w)>1e-4);
        if(hasEmLeg){
          var pHip=select(crewStandLegPivots[lBase].xyz,Qpelv*(crewStandLegPivots[lBase].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          var pKnee=select(crewStandLegPivots[lBase+1u].xyz,Qpelv*(crewStandLegPivots[lBase+1u].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          var pAnk=select(crewStandLegPivots[lBase+2u].xyz,Qpelv*(crewStandLegPivots[lBase+2u].xyz-pPelv)+pPelv+dPelv,hasPelvEm);
          var legF=Qpelv;
          if(abs(emLeg.x)>1e-4||abs(emLeg.z)>1e-4){
            let Qhip=crewStandRotAxis(normalize(legF*leftW),-emLeg.x)*crewStandRotAxis(normalize(legF*fwdW),sideLeg*emLeg.z);
            x=Qhip*x;y=Qhip*y;z=Qhip*z;t=Qhip*(t-pHip)+pHip;
            pKnee=Qhip*(pKnee-pHip)+pHip;
            pAnk=Qhip*(pAnk-pHip)+pHip;
            legF=Qhip*legF;
          }
          let isCalf=select(j>=${CREW_SLOT.calf_r}u,j>=${CREW_SLOT.calf_l}u,isLegL);
          if(isCalf&&abs(emLeg.y)>1e-4){
            let Qkn=crewStandRotAxis(normalize(legF*leftW),emLeg.y);
            x=Qkn*x;y=Qkn*y;z=Qkn*z;t=Qkn*(t-pKnee)+pKnee;
            pAnk=Qkn*(pAnk-pKnee)+pKnee;
            legF=Qkn*legF;
          }
          let isFoot=select(j>=${CREW_SLOT.foot_r}u,j>=${CREW_SLOT.foot_l}u,isLegL);
          if(isFoot&&abs(emLeg.w)>1e-4){
            let Qft=crewStandRotAxis(normalize(legF*leftW),emLeg.w);
            x=Qft*x;y=Qft*y;z=Qft*z;t=Qft*(t-pAnk)+pAnk;
          }
        }else{
          let fLift=select(footLiftR,footLiftL,isLegL)+elderKneeLift;
          let fPlant=select(plantR,plantL,isLegL);
          if(fLift>1e-4||fPlant>1e-4){
            let pHip=crewStandLegPivots[lBase].xyz;let pKnee=crewStandLegPivots[lBase+1u].xyz;let pAnk=crewStandLegPivots[lBase+2u].xyz;
            let L1=max(length(pKnee-pHip),0.25);let L2=max(length(pAnk-pKnee),0.25);
            let ang=acos(clamp(1.0-fLift/max(L1+L2,0.5),0.72,1.0));
            let dKnee=fwdW*(L1*sin(ang))+vec3f(0.0,L1*(1.0-cos(ang)),0.0);
            let calfStart=select(${CREW_SLOT.calf_r}u,${CREW_SLOT.calf_l}u,isLegL);
            let footStart=select(${CREW_SLOT.foot_r}u,${CREW_SLOT.foot_l}u,isLegL);
            if(j<calfStart){
              if(ang>1e-4){let Q=crewStandRotAxis(leftW,-ang);x=Q*x;y=Q*y;z=Q*z;t=Q*(t-pHip)+pHip;}
            }else if(j<footStart){
              if(ang>1e-4){let Q=crewStandRotAxis(leftW,ang);x=Q*x;y=Q*y;z=Q*z;t=Q*(t-pKnee)+pKnee+dKnee;}
            }else{
              let dAnk=dKnee+fwdW*(-L2*sin(ang))+vec3f(0.0,L2*(1.0-cos(ang)),0.0);${ground ? `
              let Q=crewStandTiltUp(normalize(mix(vec3f(0.0,1.0,0.0),gNorm,fPlant*0.85)));
              x=Q*x;y=Q*y;z=Q*z;t=Q*(t-pAnk)+pAnk+dAnk;` : `
              t=t+dAnk;`}
            }
          }
        }
      }
      let sphRaw=crewStandRig[1u+j];
      let rOrig=select(crewStandRig[${CREW_RIG_REST_OFFSET}u+j].xyz,crewStandRig[1u+${N}u+(j-10u)].xyz,j>=10u&&j<=22u);
      let sphM=select(sphRaw,vec4f(sphRaw.xyz+(crewStandRestM[j].xyz-rOrig),sphRaw.w+0.02),sphRaw.w>=0.0);
      skinnedWriteJoint(at,${N}u,j,SkinnedJoint(vec4f(x.x,y.x,z.x,t.x),vec4f(x.y,y.y,z.y,t.y),vec4f(x.z,y.z,z.z,t.z)),sphM,slack,false);
    }
  }
  if(lane==0u){
    var lift=0.0;${ground ? `
    if(!gone){lift=crewStandGround.x+crewStandGround.y*scale;}` : `
    if(!gone){lift=crewStandPosture.z*scale;}`}
    let orders=crewStandOrders[min(person,arrayLength(&crewStandOrders)-1u)];
    let identity=select(slot,(orders>>${CREW_CONTINUUM_IDENTITY_SHIFT}u)-1u,(orders>>${CREW_CONTINUUM_IDENTITY_SHIFT}u)!=0u);
    let isMounted=(orders&${CREW_CONTINUUM_ORDER_MOUNTED}u)!=0u;
    let female=actor.skin.w>0.5&&actor.skin.w<1.5;
    // Apply inherited genomic stature scale directly (keeping mounted riders fitted cleanly to their saddle!).
    let genScale=crewStandStage.w;
    let finalScale=select(
      select(genScale,scale*genScale,abs(scale-1.0)<0.01),
      select(scale,clamp(genScale,0.94,1.06),abs(scale-1.0)<0.01),
      isMounted
    );
    let morphZ=humanMorphPackZ(identity,female);
    // Gate HUMAN_MORPH_BODY_INSET_BIT strictly on CREW_STAND_FLAG_CLOTHED (4u) so dressed bodies and any body whose
    // modular clothing failed to load are NEVER shrunk/pinched inward.
    let bodyInset=select(0u,HUMAN_MORPH_BODY_INSET_BIT,(crewStandRun.flags&${CREW_STAND_FLAG_CLOTHED}u)!=0u);
    let morphW=humanMorphPackW(crewStandStage.y,crewStandStage.z,isMounted)|bodyInset|HUMAN_GENOME_PHENO_BIT;
    var flags=${CONTINUUM_KIND.SKINNED}u<<CONTINUUM_KIND_SHIFT;
    let skelMode0=u32(clamp(floor(crewStandFace.global.w+0.5),0.0,2.0));
    let hideSkinForSkel=(!gone)&&(skelMode0>0u);
    if(gone||hideSkinForSkel){flags|=CONTINUUM_GONE;}
    if((crewStandRun.flags&2u)!=0u){flags|=CONTINUUM_SEA;}
    if((orders&${CREW_CONTINUUM_ORDER_IMPORTANT}u)!=0u||crewStandFaceW[3].w>0.5||crewStandEmoteU.z>0u){flags|=CONTINUUM_IMPORTANT_FLAG;}
    if(severed){flags|=CONTINUUM_DAMAGED;}
    let skelAliveBit=select(0u,0x40000000u,hideSkinForSkel);
    crewStandRecords[person]=ContinuumRecord(vec4f(place+vec3f(0.0,lift,0.0),finalScale),vec4f(0.0,0.0,0.0,1.0),vec4u(flags,at,identity,0u),vec4u(slot,skelAliveBit,morphZ,morphW));
    skinnedWriteHead(at,${N}u,slack);
  }
}
`;
}

// --------------------------------------------------------------------------------------------- the material
// The crew's material (js/wgsl/continuum-cut.js): each person in their own colours, lit as the crew are (crewShadeLit,
// js/wgsl/crew.js). The full body wears its picture, cloth taking the person's shirt and trousers at the shade the
// picture holds against its region's median; the far body wears each triangle's colour so worn; the splat each region's
// mean, by its share of the outline. Its group 0 is the crew's own (bindings 0 to 14), with the body's picture (15),
// its sampler (16) and its wear (17); the record's first spare word is the person's slot in the crew's actors.
// Tames oversaturated neon carrot-orange pheomelanin into natural 16th-century auburn/copper-chestnut while leaving
// jet-black, dark-brown, chestnut, golden-blonde, and silver pigments untouched (preserves genome CPU/GPU bit parity).
const CREW_NATURAL_HAIR_PIGMENT_WGSL = /* wgsl */`
fn crewNaturalHairPigment(rawIn:vec3f)->vec3f {
  let raw=max(rawIn,vec3f(0.008,0.006,0.005));
  let rg=raw.r/max(raw.g,0.008);
  let bg=raw.b/max(raw.g,0.008);
  let redMask=smoothstep(0.08,0.22,raw.r)*smoothstep(1.95,3.40,rg)*(1.0-smoothstep(0.40,0.75,bg));
  if(redMask<=0.001){return raw;}
  let luma=max(dot(raw,vec3f(0.299,0.587,0.114)),0.012);
  let deepened=raw*mix(1.0,0.68,redMask);
  let auburnAnchor=vec3f(luma*1.12,luma*0.58,luma*0.28);
  return max(mix(deepened,auburnAnchor,redMask*0.34),vec3f(0.008,0.006,0.005));
}
`;

function crewContinuumMaterialWGSL() {
  return CREW_NATURAL_HAIR_PIGMENT_WGSL + /* wgsl */`
// What this person wears where the body is of a region. Skin, hair and paint are worn as the picture has them; cloth
// takes the person's own shirt and trousers, at the shade the picture holds against that region's median, so folds
// and stitching survive any colour. Where cloth is the colour of this body's skin on a neck or wrist border, it is
// worn as skin; where white blouse texels bled onto the anatomical neck cylinder, they wear the body's skin.
// Mirrors crewContinuumHairStand's deterministic groom roll so the scalp under-coat matches each person's exact 3D groom:
// 0 = shaved dome (no scalp under-coat), 1 = full hair-bearing scalp under-coat, 2 = tonsure fringe (crown dome left bare).
fn crewScalpMode(actor:CrewActor,identity:u32,slot:u32,spareW:u32)->f32 {
  let female=actor.skin.w>0.5&&actor.skin.w<1.5;
  let indigenous=actor.face.w>1.5;
  if(female||indigenous){return 1.0;}
  let hasComp=actor.face.w<0.0;
  let compMask=select(0u,u32((-actor.face.w)*0.5),hasComp);
  let hairCode=compMask&7u;
  if(hairCode==5u){return 0.0;}
  if(hairCode>=1u&&hairCode<=4u){return 1.0;}
  let isElder58=((spareW>>8u)&255u)>=92u;
  if(!isElder58){return 1.0;}
  var h=(identity*131u+1u)*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  h=h^(h>>13u);
  let roll=h&63u;
  if(roll==0u){return 0.0;}
  if(roll==1u){return 2.0;}
  return 1.0;
}
// What a region of a dressed body wears by its label alone, wherever on the body it lies: paint and skin as the picture
// has them, cloth the person's own shirt or trousers at the shade the picture holds against that region's median, and
// hair the person's own colour at the picture's shade. w: how much of it is skin. The body adds to this what depends
// on the place (crewContinuumWorn); the far splat, which has no place on the body, wears each region's mean by this.
fn crewContinuumRegionWorn(region:u32,picture:vec3f,actor:CrewActor,childSh:f32)->vec4f {
  let median=crewWear[min(region,4u)];
  if(median.w>=0.5){
    if(region==1u||region==2u){
      let worn=select(actor.trousers.rgb,actor.shirt.rgb,region==1u);
      // Bounded, so a stain or a pale fleck in dark cloth stays a fleck and does not blaze in a pale shirt.
      let shade=clamp(picture/max(median.xyz,vec3f(1e-3)),vec3f(0.35),vec3f(1.45));
      return vec4f(worn*mix(vec3f(dot(shade,vec3f(0.299,0.587,0.114))),shade,0.2),0.0);
    }
    if(region==3u){
      // Smooth C-infinity highlight-delighted luminance & asymptotic chromaticity transfer onto the person's Beer-Lambert
      // genomic complexion: compresses bright Tripo-baked studio specular hotspots (eliminating sharp orange clamp rings
      // around lower eyelids, nose bridges, cheeks, and necks!) while preserving natural subtle anatomical crevice AO.
      let skinLuma=max(dot(median.xyz,vec3f(0.299,0.587,0.114)),0.04);
      let picLuma=max(dot(picture,vec3f(0.299,0.587,0.114)),1e-4);
      let rawRatio=clamp(picLuma/skinLuma,0.18,2.40);
      let softRatio=mix(rawRatio,mix(0.98,rawRatio,0.34),childSh);
      let hiBoost=max(softRatio-1.0,0.0);
      let lumaHi=1.0+(hiBoost/(1.0+hiBoost*2.2))*mix(0.24,0.10,childSh);
      let lumaLo=pow(min(softRatio,1.0),mix(0.46,0.20,childSh));
      let lumaMod=select(lumaLo,lumaHi,softRatio>1.0);
      let rawChrom=(picture/picLuma)-(median.xyz/skinLuma);
      let deltaChrom=rawChrom/(vec3f(1.0)+abs(rawChrom)*3.5);
      let skinDst=max(actor.skin.rgb,vec3f(0.010,0.006,0.004));
      let skinDstLuma=max(dot(skinDst,vec3f(0.299,0.587,0.114)),0.012);
      let skinTone=max(skinDst*lumaMod+deltaChrom*(skinDstLuma*lumaMod*mix(0.08,0.03,childSh)),vec3f(0.004));
      return vec4f(skinTone,1.0);
    }
    if(region==4u){
      let hairCol=max(actor.hair.rgb,vec3f(0.012,0.010,0.008));
      let hairMedLuma=max(dot(median.xyz,vec3f(0.299,0.587,0.114)),0.03);
      let hairShade=clamp(dot(picture,vec3f(0.299,0.587,0.114))/hairMedLuma,0.42,1.28);
      return vec4f(hairCol*hairShade*0.72,0.0);
    }
  }
  return vec4f(picture,select(0.0,1.0,region==3u));
}
// Subtle regional 1550s woven textile bands, waist sashes, crossed lapels & brocade hems encoded in bits 3..5 of trousers.w.
fn crewRegionalTextileWeave(rgb:vec3f,region:u32,actor:CrewActor,bodyPos:vec3f)->vec3f {
  let weave=(u32(floor(max(0.0,actor.trousers.w)))>>3u)&7u;
  if(weave==0u||(region!=1u&&region!=2u)){return rgb;}
  let ax=abs(bodyPos.x);
  let y=bodyPos.y;
  let z=bodyPos.z;
  let goldTrim=vec3f(0.56,0.40,0.11);
  let crimsonSash=vec3f(0.46,0.06,0.07);
  let indigoTrim=vec3f(0.08,0.16,0.34);
  let ivoryTrim=vec3f(0.66,0.62,0.52);
  var outCol=rgb;
  if(weave==1u){
    // Ottoman / Maghrebi / Hormuzi: woven striped cummerbund waist sash + gold-braided front kaftan plastron.
    let sashEnv=smoothstep(0.92,0.95,y)*(1.0-smoothstep(1.04,1.07,y));
    let sashStripe=0.5+0.5*sin(y*190.0+bodyPos.x*22.0);
    let sashCol=mix(crimsonSash,goldTrim,smoothstep(0.55,0.85,sashStripe));
    outCol=mix(outCol,sashCol,sashEnv*0.86);
    if(region==1u&&z>0.04){
      let plastron=(1.0-smoothstep(0.018,0.036,ax))*smoothstep(1.04,1.08,y)*(1.0-smoothstep(1.42,1.46,y));
      let braidEdge=smoothstep(0.012,0.022,ax)*(1.0-smoothstep(0.024,0.034,ax))*plastron;
      outCol=mix(outCol,goldTrim,braidEdge*0.72);
    }
  }else if(weave==2u){
    // Swahili & West African: geometric kanga / strip-cloth woven border bands across tunic & skirt hems.
    let hemBand=smoothstep(0.62,0.65,y)*(1.0-smoothstep(0.78,0.81,y))+smoothstep(0.95,0.97,y)*(1.0-smoothstep(1.01,1.03,y));
    let geom=step(0.0,sin(bodyPos.x*120.0+bodyPos.z*120.0)*sin(y*140.0));
    let bandCol=mix(indigoTrim,mix(ivoryTrim,goldTrim,geom),0.55);
    outCol=mix(outCol,bandCol,clamp(hemBand,0.0,1.0)*0.72);
    let warpStripe=smoothstep(0.65,0.95,0.5+0.5*cos(bodyPos.x*165.0+bodyPos.z*95.0));
    outCol*=mix(1.0,0.86,warpStripe*0.35);
  }else if(weave==3u){
    // Indian & Malay: diagonal ikat/batik weave modulation + metallic zari saffron-gold hem & shoulder border.
    let ikat=0.5+0.5*sin((bodyPos.x+bodyPos.z)*135.0+y*135.0)*cos((bodyPos.x-bodyPos.z)*135.0-y*135.0);
    outCol*=mix(0.88,1.08,ikat*0.55);
    let zariBand=smoothstep(0.93,0.95,y)*(1.0-smoothstep(0.99,1.01,y))+smoothstep(0.64,0.66,y)*(1.0-smoothstep(0.70,0.72,y));
    outCol=mix(outCol,goldTrim,clamp(zariBand,0.0,1.0)*0.78);
  }else if(weave==4u){
    // Ming China & Sengoku/Nanban Japan: wide contrasting silk obi sash + crossed diagonal Y-collar lapel (erishime/jiaoling).
    let obiEnv=smoothstep(0.90,0.93,y)*(1.0-smoothstep(1.08,1.11,y));
    let obiCol=mix(crimsonSash,goldTrim,smoothstep(0.45,0.75,0.5+0.5*sin(y*110.0)*cos(bodyPos.x*90.0)));
    outCol=mix(outCol,obiCol,obiEnv*0.88);
    if(region==1u&&z>0.03&&y>1.14&&y<1.47){
      let dCross=abs((bodyPos.x+0.015)-(1.44-y)*0.38);
      let dCross2=abs((bodyPos.x-0.015)+(1.44-y)*0.38);
      let lapel=1.0-smoothstep(0.014,0.028,min(dCross,dCross2));
      outCol=mix(outCol,ivoryTrim,lapel*0.76);
    }
  }else if(weave==5u){
    // Venetian Renaissance: subtle diamond velvet damask sheen + gold piping along collar & waist.
    let damask=0.5+0.5*cos(bodyPos.x*150.0)*cos(y*150.0);
    outCol*=mix(0.92,1.12,smoothstep(0.35,0.85,damask));
    let trimEnv=smoothstep(0.97,0.99,y)*(1.0-smoothstep(1.01,1.03,y));
    outCol=mix(outCol,goldTrim,trimEnv*0.60);
  }
  return outCol;
}
fn crewContinuumWorn(region:u32,picture:vec3f,actor:CrewActor,bodyPos:vec3f,scalpMode:f32,childSh:f32,recess:f32)->vec4f {
  let female=actor.skin.w>0.5&&actor.skin.w<1.5;
  let indigenous=actor.face.w>1.5;
  let hasBakedCloth=crewWear[1u].w>=0.5||crewWear[2u].w>=0.5;
  let skin=crewWear[3u];
  let skinLuma=max(dot(skin.xyz,vec3f(0.299,0.587,0.114)),0.05);
  let picLuma=dot(picture,vec3f(0.299,0.587,0.114));

  if(hasBakedCloth){
    // A dressed body (.tripo/1550-hd/fit-regions) wears each region by its label alone (crewContinuumRegionWorn): the
    // labels are drawn whole from the picture by scripts/crew_regions.py, so no place on the body overrules them.
    var baseOut=crewContinuumRegionWorn(region,picture,actor,childSh);
    if(region==1u||region==2u){
      baseOut=vec4f(crewRegionalTextileWeave(baseOut.rgb,region,actor,bodyPos),baseOut.w);
    }
    // Subtle healthy rosy-peach malar warmth on plump pediatric buccal cheeks (luminance-proportional across all skin tones).
    let headMetrics=crewWear[10u];
    let has3DEyesW=headMetrics.w< -0.5;
    let crownY=select(select(select(1.768,1.769,indigenous),1.705,female),headMetrics.x,headMetrics.x>1.0);
    let midZ=select(select(select(0.021,-0.025,indigenous),-0.027,female),headMetrics.y,headMetrics.x>1.0);
    let eyeYC=select(select(1.648,1.587,female),headMetrics.z,headMetrics.z>1.0);
    if(childSh>0.02&&region==3u&&bodyPos.y>eyeYC-0.11&&bodyPos.y<eyeYC+0.02){
      let ckD=length(vec2f((abs(bodyPos.x)-0.042)/0.028,(bodyPos.y-(eyeYC-0.044))/0.022));
      let ckFlush=exp(-ckD*ckD)*smoothstep(midZ+0.025,midZ+0.075,bodyPos.z)*childSh;
      baseOut=vec4f(baseOut.rgb*mix(vec3f(1.0),vec3f(1.11,0.94,0.91),ckFlush*0.34),baseOut.w);
    }
    // Fibrous hair-root scalp under-coat inside the hair-bearing cranium so bare scalp never flashes through locks.
    // Female dressed bodies tuck the anterior line cleanly inside the 3D hair cap so no jagged zigzag pokes onto the forehead.
    if(crewWear[3u].w>=0.5&&bodyPos.y>crownY-0.185&&(region==3u||(region==0u&&!has3DEyesW))){
      let ax=abs(bodyPos.x);
      let rz=bodyPos.z-midZ;
      let wispRaw=sin(bodyPos.x*220.0+bodyPos.z*140.0)*0.0028+sin(bodyPos.x*470.0-bodyPos.y*280.0)*0.0014;
      let wispNoise=wispRaw*select(0.85,0.40,female);
      let widowDip=select(0.0045,0.0016,female)*exp(-((bodyPos.x/0.020)*(bodyPos.x/0.020)));
      let templeRec=(select(0.011,0.008,female)+0.022*recess)*exp(-(((ax-0.044)/0.020)*((ax-0.044)/0.020)));
      let foreBase=select(crownY-0.044,crownY-0.036,female);
      let foreLine=(foreBase+0.014*recess)-widowDip+templeRec+wispNoise;
      let frontMask=select(1.0,smoothstep(foreLine-0.003,foreLine+select(0.016,0.020,female),bodyPos.y),rz>0.008);
      let earDy=(bodyPos.y-(crownY-0.128))/0.038;
      let earDz=(rz+0.018)/0.030;
      let earKeep=smoothstep(0.90,1.25,earDy*earDy+earDz*earDz+select(2.0,0.0,ax>0.050));
      let napeLine=(crownY-0.165)+0.024*max(0.0,(rz+0.075)*4.0)+wispNoise;
      let napeMask=smoothstep(napeLine-0.004,napeLine+0.018,bodyPos.y);
      let tonsureR=length(vec2f(bodyPos.x/0.058,(rz+0.004)/0.070));
      let tonsureKeep=select(1.0,max(smoothstep(0.86,1.10,tonsureR),1.0-smoothstep(crownY-0.072,crownY-0.056,bodyPos.y)),scalpMode>1.5);
      let cranialMask=frontMask*earKeep*napeMask;
      let scalpCov=select(0.0,cranialMask*tonsureKeep,scalpMode>0.5);
      if(scalpCov>0.002){
        let hairCol=max(actor.hair.rgb,vec3f(0.010,0.008,0.007));
        let fiberA=sin(bodyPos.x*520.0+sin(bodyPos.z*190.0)*1.6);
        let fiberB=sin((bodyPos.x*0.7+bodyPos.z*0.7)*860.0+bodyPos.y*240.0);
        let rootGrain=0.46+0.14*(0.5+0.5*fiberA)+0.08*(0.5+0.5*fiberB);
        let scalpTint=hairCol*rootGrain;
        baseOut=vec4f(mix(baseOut.rgb,scalpTint,scalpCov*0.96),mix(baseOut.w,0.0,scalpCov*0.96));
      }
    }
    return baseOut;
  }

  // Clean 50k anatomical base bodies with real 3D spherical eyeballs:
  //   region 0 = real 3D spherical eyeballs (crisp painted iris/pupil/sclera kept verbatim, glossy wet cornea in shade!)
  //   region 3 = clean continuous pelt skin (luminance-preserving transfer onto actor.skin.rgb, zero discoloration!)
  //   region 4 = legacy brow tag -> treated cleanly as skin
  if(region==0u){
    return vec4f(picture,0.0);
  }

  // Smooth C-infinity highlight-delighted chromaticity transfer: zero highlight clamp rings & smooth youthful child skin!
  let picLumaSafe=max(picLuma,1e-4);
  let rawRatioU=clamp(picLumaSafe/skinLuma,0.18,2.40);
  let softRatioU=mix(rawRatioU,mix(0.98,rawRatioU,0.34),childSh);
  let hiBoostU=max(softRatioU-1.0,0.0);
  let lumaHiU=1.0+(hiBoostU/(1.0+hiBoostU*2.2))*mix(0.24,0.10,childSh);
  let lumaLoU=pow(min(softRatioU,1.0),mix(0.46,0.20,childSh));
  let lumaMod=select(lumaLoU,lumaHiU,softRatioU>1.0);
  let actorLuma=max(dot(actor.skin.rgb,vec3f(0.299,0.587,0.114)),0.012);
  let rawChromU=(picture/picLumaSafe)-(skin.xyz/skinLuma);
  let deltaChrom=rawChromU/(vec3f(1.0)+abs(rawChromU)*3.5);
  var skinTone=max(actor.skin.rgb*lumaMod+deltaChrom*(actorLuma*lumaMod*mix(0.08,0.03,childSh)),vec3f(0.004));

  // Gentle lip warmth reinforcement across all skin tones.
  let lipY=select(1.584,1.506,female);
  let lipZ=select(0.082,0.095,female);
  let lipD=length(vec2f(bodyPos.x/0.024,(bodyPos.y-lipY)/0.0085));
  let lipMask=step(lipZ,bodyPos.z)*(1.0-smoothstep(0.65,1.15,lipD));
  skinTone=mix(skinTone,skinTone*vec3f(1.06,0.88,0.86),lipMask*0.14);

  var baseOut=vec4f(skinTone,1.0);
  // Softly harmonize the painted 4K/8K eyebrows toward each person's actor.hair.rgb without stamping opaque stripes over skin.
  let axFace=abs(bodyPos.x);
  let browMinZ=select(0.066,0.078,female);
  if(baseOut.w>0.5&&bodyPos.z>browMinZ&&axFace>0.011&&axFace<0.054){
    let browArch=select(
      1.6730+0.0058*smoothstep(0.015,0.039,axFace)-0.0026*smoothstep(0.041,0.052,axFace),
      1.6005+0.0055*smoothstep(0.015,0.037,axFace)-0.0022*smoothstep(0.039,0.047,axFace),
      female
    );
    let browEndX=select(0.051,0.046,female);
    let browXMask=smoothstep(0.013,0.018,axFace)*(1.0-smoothstep(browEndX-0.007,browEndX,axFace));
    let browHalfH=select(0.0042,0.0034,female)*(0.65+0.35*browXMask);
    let browYMask=1.0-smoothstep(browHalfH*0.40,browHalfH*1.20,abs(bodyPos.y-browArch));
    let browDark=1.0-smoothstep(skinLuma*0.58,skinLuma*0.95,picLuma);
    let browCov=browXMask*browYMask*browDark;
    if(browCov>0.002){
      let hairCol=max(actor.hair.rgb,vec3f(0.012,0.010,0.008));
      let browTint=hairCol*(0.75+0.35*clamp(picLuma/max(skinLuma*0.75,1e-3),0.2,1.2));
      baseOut=vec4f(mix(baseOut.rgb,browTint,browCov*0.72),mix(baseOut.w,0.0,browCov*0.72));
    }
  }
  // Fibrous hair-root scalp under-coat: softly tints & texturizes the hair-bearing cranium inside the 3D strand hairline
  // with the person's darkened root hair pigment so bare scalp never flashes between locks from any angle or distance.
  let crownY=select(1.770,1.692,female);
  if(bodyPos.y>crownY-0.180&&baseOut.w>0.5&&scalpMode>0.5){
    let midZ=select(-0.010,-0.003,female);
    let ax=abs(bodyPos.x);
    let rz=bodyPos.z-midZ;
    let wispNoise=sin(bodyPos.x*220.0+bodyPos.z*140.0)*0.0028+sin(bodyPos.x*470.0-bodyPos.y*280.0)*0.0014;
    let widowDip=0.005*exp(-((bodyPos.x/0.020)*(bodyPos.x/0.020)));
    let templeRec=(0.005+0.022*recess)*exp(-(((ax-0.044)/0.020)*((ax-0.044)/0.020)));
    let foreLine=(crownY-0.050+0.014*recess)-widowDip+templeRec+wispNoise;
    let sideburnMask=smoothstep(0.048,0.058,ax)*(1.0-smoothstep(0.032,0.048,rz))*smoothstep(crownY-0.138,crownY-0.118,bodyPos.y);
    let frontMask=max(select(1.0,smoothstep(foreLine-0.005,foreLine+0.014,bodyPos.y),rz>0.008),sideburnMask);
    let earDy=(bodyPos.y-(crownY-0.128))/0.034;
    let earDz=(rz+0.018)/0.026;
    let earKeep=smoothstep(0.90,1.25,earDy*earDy+earDz*earDz+select(2.0,0.0,ax>0.052));
    let napeLine=(crownY-0.165)+0.024*max(0.0,(rz+0.075)*4.0)+wispNoise;
    let napeMask=smoothstep(napeLine-0.004,napeLine+0.018,bodyPos.y);
    let tonsureR=length(vec2f(bodyPos.x/0.058,(rz+0.004)/0.070));
    let tonsureKeep=select(1.0,max(smoothstep(0.86,1.10,tonsureR),1.0-smoothstep(crownY-0.072,crownY-0.056,bodyPos.y)),scalpMode>1.5);
    let cranialMask=frontMask*earKeep*napeMask;
    let scalpCov=cranialMask*tonsureKeep;
    if(scalpCov>0.002){
      let hairCol=max(actor.hair.rgb,vec3f(0.010,0.008,0.007));
      let fiberA=sin(bodyPos.x*520.0+sin(bodyPos.z*190.0)*1.6);
      let fiberB=sin((bodyPos.x*0.7+bodyPos.z*0.7)*860.0+bodyPos.y*240.0);
      let rootGrain=0.46+0.14*(0.5+0.5*fiberA)+0.08*(0.5+0.5*fiberB);
      let scalpTint=hairCol*rootGrain;
      baseOut=vec4f(mix(baseOut.rgb,scalpTint,scalpCov*0.96),mix(baseOut.w,0.0,scalpCov*0.96));
    }
  }
  return baseOut;
}
// A word's colour: three bytes, each the square root of its linear channel.
fn crewContinuumWordColour(word:u32)->vec3f { let c=vec3f(f32(word&255u),f32((word>>8u)&255u),f32((word>>16u)&255u))/255.0;return c*c; }
// The crew's group 0, named whole on a path never taken in the fragment stage so auto layout holds every binding
// without consuming vertex-stage storage buffer slots (AGENTS.md rule 2).
fn crewContinuumTouch()->f32 {
  if(F.screen.x>=-1.0){return 0.0;}
  return textureSampleLevel(transLUT,sampC,vec2f(0.0),0.0).x+textureSampleLevel(skyLUT,sampC,vec2f(0.0),0.0).x+textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),0.0).x
    +textureSampleLevel(captainTex,captainSampler,vec2f(0.0),0.0).x+textureSampleLevel(crewAlbedo,crewAlbedoSampler,vec2f(0.0),0.0).x
    +textureSampleLevel(skinDetailTex,skinDetailSampler,vec2f(0.0),0.0).x
    +joints[0][0].x+hull.origin.x+moisture[0].x+crewWear[0].x;
}
fn crewContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let slot=s.record.spare.x;
  var actor=actors[slot];
  var region=s.word>>24u;
  var rest=s.local;
  var tone=vec4f(crewContinuumWordColour(s.word),0.0);
  (*v).uv=vec2f(0.5);
  // Read evaluated 48-locus diploid skin, iris, hair, graying & dermal age from continuumPoses tail (zero extra storage buffers).
  let hasPheno=(s.record.spare.w&${HUMAN_GENOME_PHENO_BIT >>> 0}u)!=0u;
  var bioSkin=vec4f(actor.skin.rgb,0.0);
  var bioIrisA=vec4f(0.0);
  var bioIrisB=vec4f(0.0);
  var facsW=vec4f(0.0);
  var bioHairRgb=crewNaturalHairPigment(actor.hair.rgb);
  actor.hair=vec4f(bioHairRgb,actor.hair.w);
  var bioRecess=0.0;
  if(hasPheno){
    let data=continuumKindData(s.record);
    let jCount=u32(continuumPoses[data].x);
    if(jCount>0u){
      let pBase=data+1u+jCount*4u;
      let p8=continuumPoses[pBase+8u];
      let p9=continuumPoses[pBase+9u];
      let p10=continuumPoses[pBase+10u];
      let p11=continuumPoses[pBase+11u];
      let p12=continuumPoses[pBase+12u];
      let p13=continuumPoses[pBase+13u];
      let p14=continuumPoses[pBase+14u];
      let p15=continuumPoses[pBase+15u];
      bioSkin=p8;
      bioIrisA=p9;
      bioIrisB=vec4f(p10.rgb,p13.w);
      facsW=vec4f(clamp(p14.x,0.0,1.0),clamp(p14.y,0.0,1.0),clamp(p14.z,0.0,1.0),clamp(p15.x,0.0,1.0));
      let silverBodyCol=vec3f(0.76,0.75,0.72);
      let natHairCol=crewNaturalHairPigment(p11.rgb);
      bioHairRgb=mix(natHairCol,silverBodyCol,smoothstep(0.0,1.0,clamp(p11.w,0.0,1.0))*0.94);
      bioRecess=p12.w;
      actor.skin=vec4f(p8.rgb,actor.skin.w);
      actor.hair=vec4f(bioHairRgb,actor.hair.w);
    }
  }
  let childV=f32(s.record.spare.w&255u)*(1.0/255.0);
  if(childV>0.01){bioIrisB.w=-childV;}
  (*v).bioSkin=bioSkin;
  (*v).bioIrisA=bioIrisA;
  (*v).bioIrisB=bioIrisB;
  (*v).facsW=facsW;
  var scalpMode=crewScalpMode(actor,s.record.tag.z,slot,s.record.spare.w);
  let femaleV=actor.skin.w>0.5&&actor.skin.w<1.5;
  let isChildV=(s.record.spare.w&255u)>45u;
  let isElder58V=((s.record.spare.w>>8u)&255u)>=92u;
  let hasCompV=actor.face.w<0.0;
  let hairCodeV=select(0u,u32((-actor.face.w)*0.5)&7u,hasCompV);
  if(hasPheno&&!femaleV&&!isChildV&&isElder58V&&hairCodeV==0u&&actor.face.w<=1.5&&bioRecess>0.74){
    var hr=(s.record.tag.z*131u+1u)*0x9e3779b1u+0x85ebca6bu;
    hr=(hr^(hr>>15u))*0x2c1b3c6du;hr=hr^(hr>>13u);
    scalpMode=select(2.0,0.0,bioRecess>0.88&&(hr&3u)==0u);
  }
  if(s.what==CONTINUUM_SPLAT_ENTRY){
    // Each region's mean, worn, by its share of the outline. A splat has no place on the body, so a dressed body's
    // regions are worn by their labels alone: judged at one stand-in point, as the body's are by theirs, every share of
    // hair and of paint (boots, belts, iron) was taken for a stray patch on the legs and dyed as trousers.
    let dressed=crewWear[1u].w>=0.5||crewWear[2u].w>=0.5;
    var colour=vec3f(0.0);var skin=0.0;
    for(var r=0u;r<5u;r++){
      let share=crewWear[5u+r];
      if(share.w<=0.0){continue;}
      var worn:vec4f;
      if(dressed){worn=crewContinuumRegionWorn(r,share.xyz,actor,childV);}
      else{worn=crewContinuumWorn(r,share.xyz,actor,vec3f(0.0,1.0,0.0),0.0,childV,bioRecess);}
      colour+=worn.rgb*share.w;skin+=worn.w*share.w;
    }
    tone=vec4f(colour,skin);region=0u;
  }else{
    rest=continuumPointAt(s.model,s.vertex).position;
    if(s.what==CONTINUUM_CLUSTER_ENTRY){
      (*v).uv=continuumUV(s.vertex);
      // Near clusters overwrite v.tone in fragment shade, so carry luminous silvered hair RGB & hairline recession here!
      tone=vec4f(bioHairRgb,bioRecess);
    }else{tone=crewContinuumWorn(region,tone.rgb,actor,rest,scalpMode,childV,bioRecess);}
  }
  (*v).tone=tone;
  (*v).bodyPos=rest;
  (*v).look=vec4u(s.what,region,slot,crewDressOf(actor.hair.w)>>16u);
  let wound=select(clamp(actor.shirt.w/0.45,0.0,1.0),0.0,actor.shirt.w>0.5);
  (*v).hurt=vec4f(wound,clamp(fract(actor.trousers.w)/0.42,0.0,1.0),fract(actor.skin.w),scalpMode);
  let base=crewMoistureBase(actor.hair.w);let y=rest.y;
  let lower=mix(moisture[base],moisture[base+1u],smoothstep(.08,.48,y));
  let upper=mix(moisture[base+2u],moisture[base+3u],smoothstep(1.02,1.48,y));
  (*v).wet=mix(lower,upper,smoothstep(.48,1.02,y));
}
fn crewFaceHash(v:u32)->f32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return f32((h^(h>>13u))&65535u)*(1.0/65536.0);
}
fn crewBlinkPulse(t:f32)->f32 {
  // Asymmetric ~160 ms human blink: 55 ms fast close, 25 ms closed hold, 80 ms smooth open.
  if(t<0.0||t>0.160){return 0.0;}
  if(t<0.055){let x=t/0.055;return x*x*(3.0-2.0*x);}
  if(t<0.080){return 1.0;}
  let x=1.0-(t-0.080)/0.080;
  return x*x*(3.0-2.0*x);
}
fn crewEyeBlink(time:f32,seed:u32)->f32 {
  let tSafe=max(time,0.0);
  let h0=crewFaceHash(seed*73u+11u);
  let h1=crewFaceHash(seed*157u+29u);
  let period=3.2+2.6*h0;
  let phase=tSafe+h1*period;
  let cycle=u32(floor(phase/period));
  let localT=phase-f32(cycle)*period;
  let cHash=crewFaceHash(seed*211u+cycle*37u+5u);
  let t1=localT-(0.15+0.45*cHash);
  var b=crewBlinkPulse(t1);
  // Occasional natural double-blink (~18% of cycles, 230 ms after first blink).
  if(crewFaceHash(seed*313u+cycle*59u+19u)<0.18){
    b=max(b,crewBlinkPulse(t1-0.230));
  }
  return b;
}
fn crewEyeGaze(time:f32,seed:u32)->vec2f {
  let tSafe=max(time,0.0);
  let period=2.6+2.2*crewFaceHash(seed*101u+7u);
  let phase=tSafe+period*crewFaceHash(seed*179u+23u);
  let cyc=u32(floor(phase/period));
  let s=smoothstep(0.0,0.035,fract(phase/period));
  let g0x=(crewFaceHash(seed*241u+cyc*43u+3u)-0.5)*2.0;
  let g1x=(crewFaceHash(seed*241u+(cyc+1u)*43u+3u)-0.5)*2.0;
  let g0y=(crewFaceHash(seed*277u+cyc*61u+9u)-0.5)*2.0;
  let g1y=(crewFaceHash(seed*277u+(cyc+1u)*61u+9u)-0.5)*2.0;
  // Composed conjugate micro-saccades weighted toward center gaze (clamped strictly inside eyeball UV patch).
  let gx=mix(g0x*abs(g0x),g1x*abs(g1x),s)*0.0055;
  let gy=mix(g0y*abs(g0y),g1y*abs(g1y),s)*0.0020;
  return vec2f(gx,gy);
}
fn skinSpotHash2(c:vec2f,seed:f32)->vec3f {
  let p=vec3f(dot(c,vec2f(127.1,311.7))+seed*19.3,dot(c,vec2f(269.5,183.3))+seed*47.1,dot(c,vec2f(419.2,371.9))+seed*83.7);
  return fract(sin(p)*43758.5453);
}
// Organic circular/irregular 2D Voronoi radial spot generator (replaces square voxel freckles & age spots!).
// Returns vec2f(radialFalloff 0..1, cellHash 0..1).
fn skinOrganicSpot(p:vec2f,scale:f32,seed:f32,radiusBase:f32)->vec2f {
  let g=p*scale;
  let cell=floor(g);
  let f=fract(g);
  var bestD=9.0;
  var bestH=0.0;
  for(var dy=-1;dy<=1;dy++){
    for(var dx=-1;dx<=1;dx++){
      let nc=cell+vec2f(f32(dx),f32(dy));
      let h=skinSpotHash2(nc,seed);
      let off=vec2f(f32(dx),f32(dy))+vec2f(0.18,0.18)+h.xy*0.64-f;
      // Subtle organic oval eccentricity so freckles & sun-spots look biological rather than stamped circles
      let ecc=vec2f(0.85+0.30*h.z,1.15-0.30*h.z);
      let d=length(off*ecc);
      if(d<bestD){bestD=d;bestH=h.z;}
    }
  }
  let r=radiusBase*(0.62+0.76*fract(bestH*13.7));
  let fall=1.0-smoothstep(r*0.25,r,bestD);
  return vec2f(fall*fall,bestH);
}
fn crewContinuumShade(v:ContinuumVarying,front:bool)->vec4f {
  let hasBakedCloth=crewWear[1u].w>=0.5||crewWear[2u].w>=0.5;
  let isGarment=hasBakedCloth&&crewWear[3u].w<0.5;
  let isRobe=isGarment&&crewWear[1u].w>=0.5;
  // Unified physical 3D spherical eyeball path: runs for ALL human bodies carrying real 3D UV-sphere eyeballs
  // (undressed clean-pelt bodies OR dressed bodies with scripts/add-crew-eyeballs.py, signalled by crewWear[10].w < -0.5).
  let has3DEyes=!hasBakedCloth||crewWear[10u].w< -0.5;
  let inEyeUV=v.uv.x>=0.130&&v.uv.x<=0.370&&v.uv.y>=0.775&&v.uv.y<=1.000&&v.bodyPos.y>1.30;
  let isEye=has3DEyes&&!isGarment&&v.look.x==CONTINUUM_CLUSTER_ENTRY&&v.look.y==0u&&(!hasBakedCloth||inEyeUV);
  // Physical 3D oral cavity, 28 individual teeth, gingival gum collars & tongue live in the reserved bottom-right strip
  // u in [0.455, 0.965], v in [0.785, 0.995] (scripts/add-crew-mouths.py): shaded with recessed oral AO & enamel PBR!
  let inMouthUV=v.uv.x>=0.455&&v.uv.x<=0.965&&v.uv.y>=0.785&&v.uv.y<=0.995&&v.bodyPos.y>1.25;
  let isMouth=!isGarment&&v.look.x==CONTINUUM_CLUSTER_ENTRY&&v.look.y==0u&&inMouthUV;
  let isTeeth=isMouth&&v.uv.x>=0.464&&v.uv.x<0.635&&v.uv.y>=0.808;
  let isGums=isMouth&&v.uv.x>=0.635&&v.uv.x<=0.654;
  // Subtle micro-gaze UV tremor (primary conjugate eye tracking now rotates the real 3D FACIAL_L/R_Eye spheres in crewContinuumStand!)
  let gazeUV=crewEyeGaze(F.camPos.w,v.coverage.z)*0.35;
  let eyeSampleUV=clamp(v.uv-gazeUV,vec2f(0.135,0.778),vec2f(0.365,0.998));
  let sampleUV=select(v.uv,eyeSampleUV,isEye);
  // Read albedo + true metric dual-scale mipmapped dermal micro-pore (~0.40 mm) & meso Langer-line (~1.35 mm) detail
  // in uniform control flow (zero aliasing or plastic smoothing at any distance!).
  let picture=textureSample(crewAlbedo,crewAlbedoSampler,sampleUV).rgb;
  let skinDetailSample=textureSample(skinDetailTex,skinDetailSampler,v.uv*220.0);
  let skinMesoSample=textureSample(skinDetailTex,skinDetailSampler,v.uv*68.0);
  // Uniform-control-flow screen-space derivatives for fabrics, dermal pores, wrinkles, curvature SSS, and eye refraction!
  let garLuma=dot(picture,vec3f(0.299,0.587,0.114));
  let garDLdx=dpdx(garLuma);
  let garDLdy=dpdy(garLuma);
  let garDWdx=dpdx(v.world);
  let garDWdy=dpdy(v.world);
  let skinUVdx=dpdx(v.uv);
  let skinUVdy=dpdy(v.uv);
  let garUVFoot=max(length(skinUVdx),length(skinUVdy));
  let skinBpDx=dpdx(v.bodyPos);
  let skinBpDy=dpdy(v.bodyPos);
  let skinBpFoot=max(length(skinBpDx),length(skinBpDy));
  let skinCurvRaw=length(fwidth(v.normal))/max(length(fwidth(v.world)),1e-4);
  let skinCurv=clamp(skinCurvRaw*0.015,0.0,1.0);
  // Hoist eye UV coordinates & fwidth before conditional if(isEye) branch so all derivatives remain in uniform control flow!
  let eyeDuRaw=(v.uv.x-0.25)/0.095;
  let eyeDvRaw=(0.89-v.uv.y)/0.095;
  let gazeD=gazeUV/0.095;
  let eyeDuG=eyeDuRaw-gazeD.x;
  let eyeDvG=eyeDvRaw+gazeD.y;
  let eyeR0=length(vec2f(eyeDuG,eyeDvG));
  let eyeFw=clamp(fwidth(eyeR0),0.004,0.048);
  var actor=actors[v.look.z];
  let hasBio=v.bioIrisA.w>0.1;
  if(hasBio){
    actor.skin=vec4f(v.bioSkin.rgb,actor.skin.w);
  }
  if(v.look.x==CONTINUUM_CLUSTER_ENTRY){actor.hair=vec4f(v.tone.rgb,actor.hair.w);}
  let childSh=clamp(-v.bioIrisB.w,0.0,1.0);
  var surface=v.tone;
  if(v.look.x==CONTINUUM_CLUSTER_ENTRY){surface=crewContinuumWorn(v.look.y,picture,actor,v.bodyPos,v.hurt.w,childSh,v.tone.w);}
  var shadeNormal=v.normal;
  var skinPoreCav=1.0;
  var skinPoreRough=0.5;
  var lipMoistMask=0.0;
  var skinTZoneBoost=0.0;
  // Close-up dermal realism across ALL 13 human bodies:
  //   1. True metric dual-scale Voronoi skin pores (~0.40 mm) & Langer dermatoglyphic micro-grain (~1.35 mm) with Toksvig mips
  //   2. Organic circular/oval Voronoi freckles, beauty marks/nevi, regional hemoglobin flush, subtle periorbital warmth,
  //      melanin-matched male beard-follicle shadow, elder solar lentigines, and subtle healed maritime micro-scars
  //   3. Dynamic FACS expression wrinkles (forehead, glabella "11", crow's feet, nasolabial) + age creases
  //   4. Organic vermilion lip micro-pleats, hemoglobin warmth & dry-to-wet inner lip hydration gradient
  if(!isGarment&&!isEye&&!isMouth&&surface.w>0.5&&v.look.x==CONTINUUM_CLUSTER_ENTRY){
    let femaleS=actor.skin.w>0.5&&actor.skin.w<1.5;
    let indigS=actor.face.w>1.5;
    let hmS=crewWear[10u];
    let midZS=select(select(select(0.021,-0.025,indigS),-0.027,femaleS),hmS.y,hmS.x>1.0);
    let eyeYS=select(select(1.648,1.574,femaleS),hmS.z,hmS.z>1.0);
    let fx=v.bodyPos.x;let ax=abs(fx);let sgnF=select(-1.0,1.0,fx>=0.0);
    let fy=v.bodyPos.y-eyeYS;let fz=v.bodyPos.z-midZS;
    let inFaceZone=v.bodyPos.y>1.36&&fy>-0.16&&fy<0.14&&fz>0.012;
    let idSeed=crewFaceHash(v.coverage.z*197u+31u);
    let idSeed2=crewFaceHash(v.coverage.z*353u+89u);
    let wAge=select(0.18,clamp(v.bioIrisB.w,0.0,1.0),hasBio);

    // Facial anatomical masks
    let noseZone=(1.0-smoothstep(0.008,0.024,ax))*smoothstep(-0.048,-0.020,fy)*(1.0-smoothstep(0.004,0.026,fy))*smoothstep(0.045,0.075,fz);
    let innerCheek=smoothstep(0.012,0.028,ax)*(1.0-smoothstep(0.042,0.068,ax))*smoothstep(-0.056,-0.022,fy)*(1.0-smoothstep(-0.006,0.014,fy))*smoothstep(0.032,0.068,fz);
    let foreZone=smoothstep(0.018,0.036,fy)*(1.0-smoothstep(0.078,0.105,fy))*(1.0-smoothstep(0.048,0.070,ax))*smoothstep(0.028,0.065,fz);
    let chinZone=(1.0-smoothstep(0.012,0.034,ax))*smoothstep(-0.125,-0.100,fy)*(1.0-smoothstep(-0.082,-0.066,fy))*smoothstep(0.032,0.068,fz);
    let eyelidZone=smoothstep(0.014,0.022,ax)*(1.0-smoothstep(0.046,0.058,ax))*smoothstep(-0.012,-0.004,fy)*(1.0-smoothstep(0.007,0.016,fy))*smoothstep(0.040,0.068,fz);
    // Vermilion lip contour (anatomical cupid's bow + lower pillow + wet inner seam gradient!)
    let lipY0=select(-0.076,-0.070,femaleS);
    let lipArch=0.0022*cos(clamp(ax/0.024,0.0,1.0)*3.14159);
    let lipEnvX=1.0-smoothstep(0.014,0.029,ax);
    let lipDistY=abs(fy-(lipY0+lipArch));
    let lipEnvY=1.0-smoothstep(0.0045,0.0125,lipDistY);
    let lipMask=lipEnvX*lipEnvY*smoothstep(0.044,0.074,fz)*select(0.0,1.0,inFaceZone);
    // Dry outer vermilion -> hydrated wet inner lip line (peak moisture right along lip parting!)
    let lipInnerWet=(1.0-smoothstep(0.0012,0.0058,lipDistY))*lipMask;
    lipMoistMask=clamp(lipMask*0.35+lipInnerWet*0.65,0.0,1.0);
    skinTZoneBoost=clamp(noseZone*0.88+innerCheek*0.42+foreZone*0.40+chinZone*0.35,0.0,1.0);

    // 1. True metric dual-scale Voronoi dermal pores (~0.40 mm) & meso Langer skin-grain (~1.35 mm)
    let adultPore=mix(1.0,0.22,childSh);
    let zonePore=select(0.58,clamp(0.72+noseZone*0.58+innerCheek*0.42+foreZone*0.26+chinZone*0.24-eyelidZone*0.50-lipMask*0.64,0.16,1.35),inFaceZone)*adultPore;
    let poreAA=(1.0-smoothstep(0.00055,0.0032,garUVFoot))*step(1e-7,garUVFoot);
    let mesoAA=(1.0-smoothstep(0.0018,0.0085,garUVFoot))*step(1e-7,garUVFoot);
    let combCav=mix(1.0,skinDetailSample.b,0.34*zonePore*poreAA)*mix(1.0,skinMesoSample.b,0.18*zonePore*mesoAA);
    skinPoreCav=combCav;
    skinPoreRough=mix(skinMesoSample.a,skinDetailSample.a,0.65);
    let poreNxy=(skinDetailSample.rg*2.0-1.0)*(0.26*zonePore*poreAA)+(skinMesoSample.rg*2.0-1.0)*(0.14*zonePore*mesoAA);

    // Compute world-space tangent basis from UV derivatives in uniform-safe form for dermal pores
    let nBaseS=normalize(select(-v.normal,v.normal,front));
    var nPertS=nBaseS;
    let detUV=skinUVdx.x*skinUVdy.y-skinUVdx.y*skinUVdy.x;
    let uvScaleS=length(skinUVdx)*length(skinUVdy);
    if(uvScaleS>1e-16&&abs(detUV)>1e-4*uvScaleS&&(poreAA+mesoAA)>0.01){
      let invDet=1.0/detUV;
      let tRaw=(garDWdx*skinUVdy.y-garDWdy*skinUVdx.y)*invDet;
      let bRaw=(garDWdy*skinUVdx.x-garDWdx*skinUVdy.x)*invDet;
      let tProj=tRaw-nBaseS*dot(tRaw,nBaseS);
      let bProj=bRaw-nBaseS*dot(bRaw,nBaseS);
      let tLen=length(tProj);let bLen=length(bProj);
      if(tLen>1e-6&&bLen>1e-6){
        let tDir=tProj/tLen;
        let bDir=bProj/bLen;
        nPertS=normalize(nBaseS+tDir*poreNxy.x+bDir*poreNxy.y);
      }
    }

    // Apply subtle pore micro-cavity occlusion to skin base reflectance
    var skinRgb=surface.rgb*mix(1.0,skinPoreCav,0.62);

    if(inFaceZone){
      let skinAA=1.0-smoothstep(0.0005,0.0038,skinBpFoot);
      // 2. Regional living chromophore variation (hemoglobin warmth in cheeks/nose/ears, soft natural under-eye shading)
      let malarBlush=innerCheek*mix(0.45,0.82,select(0.45,0.78,femaleS));
      let noseWarm=noseZone*0.60;
      let earFlush=smoothstep(0.062,0.082,ax)*smoothstep(-0.032,0.018,fy)*(1.0-smoothstep(0.018,0.036,fy))*0.52;
      let weatherCap=clamp(wAge*0.62+idSeed*0.34,0.0,1.0)*select(0.52,0.20,femaleS);
      let hemoMask=clamp((malarBlush*0.52+noseWarm*0.46+earFlush*0.42)*(0.55+0.62*weatherCap),0.0,0.82);
      skinRgb=skinRgb*mix(vec3f(1.0),vec3f(1.070,0.958,0.938),hemoMask*0.54);
      // Soft anatomical under-eye tear-trough subtlety (65% softer than legacy dark crescents — zero bruised look!)
      let underEye=smoothstep(0.015,0.025,ax)*(1.0-smoothstep(0.043,0.055,ax))*smoothstep(-0.022,-0.013,fy)*(1.0-smoothstep(-0.009,-0.003,fy))*smoothstep(0.038,0.066,fz);
      let darkCircle=underEye*(0.04+0.11*wAge+0.04*idSeed2)*(1.0-childSh*0.90);
      skinRgb=skinRgb*mix(vec3f(1.0),vec3f(0.92,0.88,0.89),darkCircle);
      // Warm melanin-matched adult male beard-follicle under-coat along jaw, chin & philtrum (bridges smoothly into 3D beard strands, zero blue tint!)
      if(!femaleS&&!indigS&&childSh<0.05){
        let jawBand=smoothstep(-0.128,-0.092,fy)*(1.0-smoothstep(-0.046,-0.022,fy))*(1.0-smoothstep(0.046,0.072,ax))*smoothstep(0.022,0.058,fz)*(1.0-lipMask);
        let follSpot=skinOrganicSpot(vec2f(fx,fy),640.0,idSeed*7.0+1.1,0.40);
        let hairFollCol=clamp(max(actor.hair.rgb,vec3f(0.035,0.026,0.020))*1.45,vec3f(0.04,0.03,0.025),skinRgb*0.76);
        let stubbleAmt=jawBand*(0.08+0.11*idSeed)*(0.68+0.32*follSpot.x*skinAA)*(1.0-wAge*0.40);
        skinRgb=mix(skinRgb,hairFollCol,stubbleAmt);
      }
      // 3. Organic multi-scale Voronoi-radial freckles (ZERO square blocks!)
      if(hasBio&&v.bioSkin.w>0.05&&fz>0.032){
        let freckZone=smoothstep(-0.068,-0.012,fy)*(1.0-smoothstep(0.014,0.058,fy))*(1.0-smoothstep(0.044,0.076,ax))*(1.0-eyelidZone)*(1.0-lipMask);
        let sp1=skinOrganicSpot(vec2f(fx,fy),210.0,idSeed*13.0+2.3,0.34);
        let sp2=skinOrganicSpot(vec2f(fx,fy),360.0,idSeed*29.0+5.7,0.30);
        let fDot=clamp((sp1.x*step(0.56,sp1.y)+sp2.x*step(0.62,sp2.y)*0.75)*freckZone*v.bioSkin.w,0.0,1.0);
        skinRgb=skinRgb*mix(vec3f(1.0),vec3f(0.76,0.58,0.46),fDot*0.42);
      }
      // 4. Deterministic tiny facial beauty marks / pigmented nevi (1-3 per face, strictly outside eyes & lips)
      let moleZone=smoothstep(-0.095,-0.020,fy)*(1.0-smoothstep(0.048,0.085,fy))*(1.0-smoothstep(0.052,0.078,ax))*smoothstep(0.026,0.058,fz)*(1.0-eyelidZone)*(1.0-lipMask);
      if(moleZone>0.05&&childSh<0.35){
        let mSpot=skinOrganicSpot(vec2f(fx,fy),54.0,idSeed*31.0+9.1,0.11);
        let moleMask=mSpot.x*step(0.84,mSpot.y)*moleZone;
        skinRgb=skinRgb*mix(vec3f(1.0),vec3f(0.42,0.30,0.24),moleMask*0.62);
      }
      // 5. Soft radial elder solar lentigines (sun spots on seasoned elders, zero square voxels!)
      let wSun=wAge*wAge;
      if(wSun>0.08){
        let sZone=smoothstep(-0.065,0.065,fy)*(1.0-smoothstep(0.085,0.120,fy))*(1.0-smoothstep(0.055,0.085,ax))*smoothstep(0.022,0.060,fz)*(1.0-eyelidZone)*(1.0-lipMask);
        let sSp=skinOrganicSpot(vec2f(fx,fy),115.0,idSeed2*17.0+4.2,0.32);
        let sSpot=sSp.x*step(0.68,sSp.y)*sZone*wSun;
        skinRgb=skinRgb*mix(vec3f(1.0),vec3f(0.82,0.70,0.58),sSpot*0.34);
      }
      // 6. Vermilion lip hemoglobin warmth + soft dry-to-wet inner gradient
      if(lipMask>0.02){
        let lipTint=select(vec3f(1.15,0.82,0.80),vec3f(1.22,0.78,0.78),femaleS);
        let wetDeep=mix(vec3f(1.0),vec3f(0.92,0.84,0.84),lipInnerWet*0.42);
        skinRgb=skinRgb*mix(vec3f(1.0),lipTint*wetDeep,lipMask*0.58);
      }
      // 7. Softly harmonize any remaining painted brow tint underneath the physical 3D brow hairs toward genome hair color
      if(hasBakedCloth){
        let browBand=smoothstep(0.010,0.018,ax)*(1.0-smoothstep(0.048,0.060,ax))*smoothstep(0.011,0.016,fy)*(1.0-smoothstep(0.022,0.028,fy))*smoothstep(0.042,0.072,fz);
        let darkPix=smoothstep(0.16,0.04,garLuma);
        if(browBand*darkPix>0.02){
          let tgtBrow=max(actor.hair.rgb*0.72,vec3f(0.015));
          skinRgb=mix(skinRgb,mix(skinRgb,tgtBrow,0.55),browBand*darkPix*0.65);
        }
      }
      // 8. Combined Age + Live FACS Expression Wrinkles + irregular organic anatomical lip micro-pleats!
      let wFore=clamp(wAge+v.facsW.x*0.65*(1.0-childSh),0.0,1.2);
      let wGlab=clamp(wAge+v.facsW.y*0.72*(1.0-childSh),0.0,1.2);
      let wCrow=clamp(wAge+v.facsW.z*0.62*(1.0-childSh),0.0,1.2);
      let wNL=clamp(wAge+0.12*(1.0-childSh)+v.facsW.w*0.60*(1.0-childSh),0.0,1.2);
      let wAny=max(max(wFore,wGlab),max(wCrow,wNL));
      var crevice=0.0;
      var gBody=vec3f(0.0);
      // Organic irregular radiating vermilion lip micro-pleats (replaces regular 6.4 mm comb stripes!)
      if(lipMask>0.04&&skinAA>0.01){
        let lpWarp=sin(fx*420.0+idSeed*9.0)*0.0008+cos(fy*680.0-fx*310.0)*0.0005;
        let lpU=(fx+lpWarp)*(1.0-0.18*clamp(ax/0.024,0.0,1.0));
        let lpP1=lpU*2150.0+sin(fy*520.0+idSeed*5.0)*1.6;
        let lpP2=lpU*3450.0-cos(fy*780.0+idSeed2*7.0)*1.2;
        let lpGroove=pow(0.5+0.5*cos(lpP1),3.0)*0.65+pow(0.5+0.5*cos(lpP2),3.0)*0.35;
        let dryLipW=lipMask*(1.0-lipInnerWet*0.55);
        crevice+=dryLipW*lpGroove*0.095;
        gBody.x+=dryLipW*(-sin(lpP1)*2150.0*0.65-sin(lpP2)*3450.0*0.35)*0.000018;
      }
      // Subtle healed maritime micro-scar (~14% of older male sailors/soldiers)
      if(!femaleS&&childSh<0.05&&wAge>0.06&&idSeed>0.86){
        let scX=fx-select(-0.028,0.030,idSeed2>0.5);
        let scY=fy+0.028;
        let scAlong=scX*0.78+scY*0.62;
        let scPerp=-scX*0.62+scY*0.78;
        let scEnv=(1.0-smoothstep(0.004,0.011,abs(scAlong)))*exp(-((scPerp/0.0014)*(scPerp/0.0014)))*smoothstep(0.035,0.065,fz);
        skinRgb=mix(skinRgb,skinRgb*vec3f(1.12,1.02,0.99)+vec3f(0.025,0.018,0.016),scEnv*0.38);
        gBody.x+=scEnv*(-2.0*scPerp/(0.0014*0.0014))*(-0.62)*0.00006;
        gBody.y+=scEnv*(-2.0*scPerp/(0.0014*0.0014))*(0.78)*0.00006;
      }
      if(wAny>0.04&&fy>-0.14&&fy<0.13&&fz>0.012){
        // 1. Horizontal forehead furrows curving gently over each brow arch
        let yWarp=fy-0.005*exp(-((ax-0.026)/0.022)*((ax-0.026)/0.022));
        let pFore=yWarp*560.0+sin(fx*55.0)*0.45;
        let cForeBase=0.5+0.5*cos(pFore);
        let cFore=cForeBase*cForeBase*cForeBase;
        let dcForeY=-1.5*cForeBase*cForeBase*sin(pFore)*560.0;
        let mFore=smoothstep(0.022,0.036,fy)*(1.0-smoothstep(0.082,0.105,fy))*(1.0-smoothstep(0.044,0.064,ax))*smoothstep(0.028,0.065,fz)*wFore;
        crevice+=mFore*cFore*0.24;
        gBody.y+=mFore*dcForeY*0.00018;
        // 2. Glabella vertical frown lines ("11" creases between medial brows)
        let dGlab=(ax-0.0085)/0.0038;
        let cGlab=exp(-dGlab*dGlab);
        let mGlab=smoothstep(0.004,0.012,fy)*(1.0-smoothstep(0.030,0.042,fy))*smoothstep(0.038,0.072,fz)*wGlab;
        crevice+=mGlab*cGlab*0.22;
        gBody.x+=mGlab*(-2.0*dGlab*cGlab*sgnF/0.0038)*0.00024;
        // 3. Lateral canthal crow's feet (radial fan outside eye corner, strictly outside orbital globe!)
        let cx=ax-0.043;let cy=fy+0.001;let cr2=cx*cx+cy*cy+1e-5;let cr=sqrt(cr2);
        let cAng=atan2(cy,max(cx,0.003));
        let pCrow=cAng*11.5;
        let cCrowBase=0.5+0.5*cos(pCrow);
        let cCrow=cCrowBase*cCrowBase*cCrowBase;
        let dcCrow=-1.5*cCrowBase*cCrowBase*sin(pCrow)*11.5;
        let mCrow=smoothstep(0.004,0.010,cx)*(1.0-smoothstep(0.022,0.034,cr))*(1.0-smoothstep(0.65,1.05,abs(cAng)))*smoothstep(0.018,0.052,fz)*wCrow;
        crevice+=mCrow*cCrow*0.22;
        gBody.x+=mCrow*dcCrow*(-cy/cr2)*sgnF*0.00018;
        gBody.y+=mCrow*dcCrow*(cx/cr2)*0.00018;
        // 4. Nasolabial fold crease (nasal alae -> oral commissure)
        let nlU=clamp((-fy-0.036)/0.048,0.0,1.0);
        let nlD=(ax-mix(0.020,0.037,nlU))/0.0042;
        let cNL=exp(-nlD*nlD);
        let mNL=smoothstep(-0.090,-0.078,fy)*(1.0-smoothstep(-0.042,-0.030,fy))*smoothstep(0.030,0.068,fz)*wNL;
        let dNL=-2.0*nlD*cNL/0.0042;
        crevice+=mNL*cNL*0.24;
        gBody.x+=mNL*dNL*sgnF*0.94*0.00026;
        gBody.y+=mNL*dNL*0.34*0.00026;
        // 5. Marionette & perioral radial lip-margin lines (age-driven)
        if(wAge>0.04){
          let dMar=(ax-0.029)/0.0045;
          let cMar=exp(-dMar*dMar)*smoothstep(-0.108,-0.096,fy)*(1.0-smoothstep(-0.080,-0.068,fy))*smoothstep(0.028,0.065,fz)*wAge;
          let pPer=fx*520.0;
          let cPerBase=0.5+0.5*cos(pPer);
          let cPer=cPerBase*cPerBase*cPerBase*smoothstep(-0.090,-0.082,fy)*(1.0-smoothstep(-0.062,-0.054,fy))*(1.0-smoothstep(0.022,0.034,ax))*smoothstep(0.005,0.011,abs(fy-lipY0))*smoothstep(0.042,0.075,fz)*wAge;
          crevice+=cMar*0.20+cPer*0.14;
          gBody.x+=cMar*(-2.0*dMar/0.0045)*sgnF*0.00022+cPer*(-sin(pPer)*520.0)*0.00009;
        }
      }
      let crevShade=clamp(crevice*skinAA,0.0,0.30);
      skinRgb=skinRgb*(1.0-crevShade);
      if(skinAA>0.01&&(abs(gBody.x)+abs(gBody.y)>1e-5)){
        let r1S=cross(garDWdy,nPertS);
        let r2S=cross(nPertS,garDWdx);
        let detS=dot(garDWdx,r1S);
        let detScaleS=length(garDWdx)*length(garDWdy);
        // Dimensionless conditioning test so close-up portrait gradients (< 3.16 mm/px) NEVER get silently disabled!
        let detOkS=detScaleS>1e-16&&abs(detS)>1e-4*detScaleS;
        let safeDetS=select(1.0,detS,detOkS);
        let dhDx=dot(gBody,skinBpDx);
        let dhDy=dot(gBody,skinBpDy);
        let rawSkinBump=select(vec3f(0.0),(r1S*dhDx+r2S*dhDy)*(skinAA/safeDetS),detOkS);
        let sbLen=length(rawSkinBump);
        let clampedSB=select(rawSkinBump,rawSkinBump*(0.32/sbLen),sbLen>0.32);
        nPertS=normalize(nPertS-clampedSB);
      }
    }
    surface=vec4f(skinRgb,surface.w);
    shadeNormal=select(-nPertS,nPertS,front);
  }
  let isGarmentFur=isRobe&&v.look.y==0u&&(v.uv.y>=0.44||v.uv.y<0.055||v.uv.x>0.965);
  let isCloakCollar=!isRobe&&isGarment&&v.look.y==0u&&v.uv.y<0.04;
  if(isGarment&&v.look.x==CONTINUUM_CLUSTER_ENTRY){
    let nG=normalize(select(-v.normal,v.normal,front));
    let r1G=cross(garDWdy,nG);
    let r2G=cross(nG,garDWdx);
    let detG=dot(garDWdx,r1G);
    let detScaleG=length(garDWdx)*length(garDWdy);
    let detOkG=detScaleG>1e-16&&abs(detG)>1e-4*detScaleG;
    let safeDetG=select(1.0,detG,detOkG);
    let garFade=(1.0-smoothstep(0.0012,0.0055,garUVFoot))*step(1e-6,garUVFoot);
    let bumpDepth=select(select(0.0042,0.0030,isRobe),0.0068,isGarmentFur||isCloakCollar);
    let rawBump=select(vec3f(0.0),(r1G*garDLdx+r2G*garDLdy)*(bumpDepth/safeDetG),detOkG)*garFade;
    let bLen=length(rawBump);
    let maxTilt=select(0.24,0.34,isGarmentFur||isCloakCollar);
    let clampedBump=select(rawBump,rawBump*(maxTilt/bLen),bLen>maxTilt);
    let nPerturbed=normalize(nG-clampedBump);
    shadeNormal=select(-nPerturbed,nPerturbed,front);
  }
  let eyeN=normalize(select(-v.normal,v.normal,front));
  let eyeView=normalize(F.camPos.xyz-v.world);
  let eyeSun=F.sunDir.xyz;
  let eyeShadow=vesselShadow(v.world,eyeN);
  let eyeDirect=sunIlluminance()*sunVis[0]*step(0.0,eyeSun.y)*solarShadowVisibility(eyeShadow);
  var outCol=vec3f(0.0);
  if(isEye){
    // Real 3D spherical eyeballs (region == 0): gated inside if(isEye) (all derivatives hoisted above, only
    // textureSampleLevel inside!) so clothing & skin pay zero eye-optics cost!
    let rIris=mix(0.375,0.408,childSh);
    var eyeTanU=normalize(cross(vec3f(0.0,1.0,0.0),eyeN)+vec3f(1e-4,0.0,0.0));
    var eyeTanV=normalize(cross(eyeN,eyeTanU));
    let detEyeUV=skinUVdx.x*skinUVdy.y-skinUVdx.y*skinUVdy.x;
    let eyeUVScale=length(skinUVdx)*length(skinUVdy);
    if(eyeUVScale>1e-16&&abs(detEyeUV)>1e-4*eyeUVScale){
      let invDE=1.0/detEyeUV;
      let euR=(garDWdx*skinUVdy.y-garDWdy*skinUVdx.y)*invDE;
      let evR=(garDWdy*skinUVdx.x-garDWdx*skinUVdy.x)*invDE;
      let euP=euR-eyeN*dot(euR,eyeN);
      let evP=evR-eyeN*dot(evR,eyeN);
      if(length(euP)>1e-6&&length(evP)>1e-6){
        eyeTanU=normalize(euP);
        eyeTanV=-normalize(evP);
      }
    }
    // Protruding anterior corneal dome normal (~7.8 mm radius cornea over 11.8 mm scleral globe)
    let corneaDomeW=1.0-smoothstep(rIris*0.86,rIris*1.12,eyeR0);
    let corneaN=normalize(eyeN+(eyeTanU*eyeDuG+eyeTanV*eyeDvG)*(0.54*corneaDomeW));
    // Physical Snell refraction through aqueous humor (IOR 1.376) onto the recessed iris plane -> true parallax!
    let refrEye=refract(-eyeView,corneaN,1.0/1.376);
    let refrDen=max(dot(refrEye,-eyeN),0.25);
    let irisPlaneDepth=0.148*(1.0-0.28*clamp((eyeR0/max(rIris,0.1))*(eyeR0/max(rIris,0.1)),0.0,1.0))*corneaDomeW;
    let refrShift=vec2f(dot(refrEye,eyeTanU),dot(refrEye,eyeTanV))*(irisPlaneDepth/refrDen);
    let irisDu=eyeDuG+refrShift.x;
    let irisDv=eyeDvG+refrShift.y;
    let irisR=length(vec2f(irisDu,irisDv));
    let eyeAng=atan2(irisDv,irisDu);

    // Living translucent sclera + subtle medial caruncle vascular warmth + fine branching micro-capillaries
    let sclEdge=smoothstep(0.38,0.84,eyeR0);
    var procEye=mix(vec3f(0.50,0.45,0.40),vec3f(0.20,0.11,0.09),sclEdge);
    let cornerPink=smoothstep(0.38,0.74,abs(eyeDuG))*(1.0-smoothstep(0.0,0.38,abs(eyeDvG)));
    procEye=mix(procEye,vec3f(0.32,0.10,0.08),cornerPink*0.42);
    let capAA=1.0-smoothstep(0.012,0.036,eyeFw);
    let capZone=smoothstep(rIris+0.05,0.68,eyeR0)*(1.0-smoothstep(0.0,0.44,abs(eyeDvG)))*capAA;
    let capSeed=crewFaceHash(v.coverage.z*293u+19u);
    let capWarp=sin(eyeR0*24.0+capSeed*6.283)*0.12+cos(eyeAng*6.0-eyeR0*15.0)*0.08;
    let capWave1=1.0-smoothstep(0.0,0.10,abs(sin((eyeAng+capWarp)*9.0+capSeed*12.0)));
    let capWave2=1.0-smoothstep(0.0,0.08,abs(sin((eyeAng-capWarp*1.4)*17.0-eyeR0*6.0+capSeed*23.0)));
    let sclCap=(capWave1*0.65+capWave2*0.45)*capZone*smoothstep(0.40,0.75,abs(eyeDuG));
    procEye=mix(procEye,vec3f(0.36,0.105,0.088),sclCap*0.24);

    // Diploid Mendelian iris pigmentation (HERC2/OCA2 + stromal Rayleigh blue + TYRP1 lipochrome ring)
    let irisSeed=crewFaceHash(v.coverage.z*131u+47u);
    let irisSeed2=crewFaceHash(v.coverage.z*389u+71u);
    let fbIrisIn=select(select(vec3f(0.088,0.038,0.015),vec3f(0.056,0.025,0.011),irisSeed<0.42),vec3f(0.068,0.058,0.030),irisSeed>0.82);
    let fbIrisMid=select(select(vec3f(0.036,0.016,0.006),vec3f(0.022,0.010,0.005),irisSeed<0.42),vec3f(0.028,0.042,0.046),irisSeed>0.82);
    let irisInner=max(select(fbIrisIn,v.bioIrisA.rgb,hasBio),vec3f(0.052,0.024,0.010));
    let irisMid=max(select(fbIrisMid,v.bioIrisB.rgb,hasBio),vec3f(0.028,0.013,0.006));
    let limbalStr=select(0.84,clamp(0.52+0.34*v.bioIrisA.w,0.44,0.88),hasBio);
    // Light-reactive pupil dilation driven by scene direct solar illuminance (consistent across the entire iris!)
    let sunBright=clamp(dot(sunIlluminance()*sunVis[0]*step(0.0,eyeSun.y),vec3f(0.3,0.6,0.1))*0.32,0.0,1.0);
    let rPupil=mix(0.140,0.162,childSh)*mix(1.06,0.84,sunBright);
    let irisFrac=clamp((irisR-rPupil)/max(rIris-rPupil,1e-4),0.0,1.0);

    // Scalloped Collarette ring + multi-layered twisted stromal collagen fibers (mean-preserving filtering: converges to 1.0!)
    let collShape=0.41+0.055*sin(eyeAng*5.0+irisSeed*6.283)+0.032*cos(eyeAng*11.0-irisSeed2*9.4)+0.018*sin(eyeAng*19.0+irisSeed*14.0);
    let collDist=abs(irisFrac-collShape);
    let collRidge=exp(-((collDist/0.075)*(collDist/0.075)));
    let angTwist=eyeAng+0.045*sin(irisFrac*9.0+eyeAng*4.0+irisSeed*6.283)+0.022*cos(irisFrac*18.0-eyeAng*9.0);
    let fib1=0.5+0.5*sin(angTwist*36.0+sin(eyeAng*7.0+irisSeed*5.0)*1.8+irisFrac*4.0);
    let fib2=0.5+0.5*sin(angTwist*74.0-irisFrac*9.0+cos(eyeAng*13.0)*1.2);
    let fib3=0.5+0.5*sin(angTwist*128.0+irisFrac*15.0+irisSeed2*11.0);
    let irisAA=1.0-smoothstep(0.008,0.036,eyeFw);
    let fiberHeight=fib1*0.52+fib2*0.32+fib3*0.16;
    // Mean-preserving iris filtering: retains full iris color & brightness at every mip/distance instead of darkening to 0.68!
    let irisFib=1.0+(fiberHeight-0.5)*0.76*irisAA;
    // Recessed Fuchs crypts, contraction furrows, pigment freckles & peripupillary velvet ruff
    let cryptCell=floor(vec2f(eyeAng*2.387+irisSeed*7.0,irisFrac*6.5));
    let cryptH=skinSpotHash2(cryptCell,irisSeed*5.0+1.7);
    let cryptF=fract(vec2f(eyeAng*2.387+irisSeed*7.0,irisFrac*6.5))-vec2f(0.5);
    let cryptD=length(cryptF*vec2f(1.3,1.8));
    let cryptMask=(1.0-smoothstep(0.10,0.42,cryptD))*step(0.52,cryptH.z)*smoothstep(0.14,0.34,irisFrac)*(1.0-smoothstep(0.56,0.82,irisFrac))*irisAA;
    let furrow=pow(0.5+0.5*sin(irisFrac*26.0+sin(eyeAng*4.0)*0.9),6.0)*smoothstep(0.52,0.78,irisFrac)*(1.0-smoothstep(0.84,0.96,irisFrac))*irisAA;
    let nevusAng=sin(eyeAng*3.0+irisSeed2*12.0)*cos(irisFrac*5.0-irisSeed*9.0);
    let irisFreckle=smoothstep(0.92,0.99,nevusAng)*step(0.45,irisSeed2)*smoothstep(0.25,0.75,irisFrac);
    let pupilRuff=exp(-((irisFrac/0.085)*(irisFrac/0.085)))*(0.65+0.35*fib2);

    let zoneBlend=smoothstep(collShape-0.14,collShape+0.18,irisFrac);
    var irisCol=mix(irisInner*1.20,irisMid*1.16,zoneBlend)*irisFib;
    irisCol=mix(irisCol,max(irisInner,irisMid)*1.55+vec3f(0.018,0.014,0.010),collRidge*(0.24+0.26*fib1)*irisAA);
    irisCol*=1.0-cryptMask*0.54-furrow*0.26-pupilRuff*0.32;
    irisCol=mix(irisCol,vec3f(0.055,0.028,0.010),irisFreckle*0.50);
    let limbus=smoothstep(0.70,0.98,irisFrac);
    let elderEye=select(0.0,clamp((v.bioIrisB.w-0.62)/0.38,0.0,1.0),hasBio&&v.bioIrisB.w>0.62);
    let arcus=smoothstep(0.76,0.92,irisFrac)*(1.0-smoothstep(0.93,1.0,irisFrac))*elderEye*0.38;
    irisCol=mix(irisCol,vec3f(0.006,0.005,0.004),limbus*limbus*limbalStr);
    irisCol=mix(irisCol,vec3f(0.22,0.23,0.24),arcus);

    // Concave Iris Dish Normal + Refracted Corneal Caustic Pooling (solar + open sky hemisphere!)
    let irisRadDir=normalize(eyeTanU*irisDu+eyeTanV*irisDv+vec3f(1e-5,0.0,0.0));
    let irisTangDir=cross(eyeN,irisRadDir);
    let irisDishN=normalize(eyeN-irisRadDir*(0.52*smoothstep(0.05,0.85,irisFrac))+irisTangDir*((fib1-0.5)*0.24*irisAA));
    let sunOnDish=max(dot(irisDishN,eyeSun),0.0);
    let sunRadDot=dot(irisRadDir,eyeSun);
    let causticSide=smoothstep(-0.25,0.95,-sunRadDot)*smoothstep(0.08,0.66,irisFrac)*(1.0-smoothstep(0.78,0.98,irisFrac));
    let skyCaustic=smoothstep(-0.15,0.85,-irisDv/max(irisR,0.08))*smoothstep(0.08,0.68,irisFrac)*(1.0-smoothstep(0.80,0.98,irisFrac));
    let irisCaustic=mix(0.92,1.95,max(causticSide,skyCaustic*0.76))*(0.82+0.45*sunOnDish);
    irisCol=irisCol*irisCaustic+max(irisInner,irisMid)*vec3f(0.45,0.32,0.18)*skyCaustic*0.52;

    let irisMask=1.0-smoothstep(rIris-eyeFw*1.35,rIris+eyeFw*1.35,irisR);
    procEye=mix(procEye,irisCol,irisMask);
    let pupilMask=1.0-smoothstep(rPupil-eyeFw,rPupil+eyeFw,irisR);
    procEye=mix(procEye,vec3f(0.0012,0.0011,0.0014),pupilMask);

    let eyeDu=eyeDuRaw;
    let eyeDv=eyeDvRaw;
    let blinkT=crewEyeBlink(F.camPos.w,v.coverage.z);
    let lidArch=-0.08*eyeDu*eyeDu;
    let lidEdge=mix(0.46,-0.36,blinkT)+lidArch;
    let lidCov=smoothstep(lidEdge-0.032,lidEdge+0.028,eyeDv);
    // Clean upper-lid cast shadow & subtle indirect orbital occlusion (keeps eyes readable & alive in brow shade!)
    let staticUpperAO=smoothstep(0.10,0.40,eyeDv-lidArch*0.5);
    let lowerCornerAO=smoothstep(0.24,0.52,-eyeDv)*0.12;
    let dLash=(eyeDv-(lidEdge-0.042))/0.052;
    let blinkLashSh=exp(-(dLash*dLash))*smoothstep(0.02,0.25,blinkT);
    let staticLashSh=exp(-(((eyeDv-(0.35+lidArch))/0.068)*((eyeDv-(0.35+lidArch))/0.068)))*0.14;
    let eyeLidAO=1.0-clamp(staticUpperAO*0.30+staticLashSh+lowerCornerAO+blinkLashSh*0.44,0.0,0.58);
    let dCrease=(eyeDv-(lidEdge+0.015))/0.035;
    let lidCrease=exp(-(dCrease*dCrease));
    let lidSkinBase=select(select(actor.skin.rgb,crewWear[3u].rgb,hasBakedCloth),v.bioSkin.rgb,hasBio);
    let lidSkin=max(lidSkinBase*(0.78-0.20*lidCrease),vec3f(0.008));
    let eyeAlbedo=mix(procEye*eyeLidAO,lidSkin,lidCov);
    let eyeOpen=1.0-lidCov;
    let eyeSky=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),${ENV_MIPS - 1}.0).rgb;
    let eyeSea=textureSampleLevel(envCube,sampC,normalize(vec3f(eyeN.x,-0.65,eyeN.z)),${ENV_MIPS - 1}.0).rgb;
    let eyeAmb=vesselAmbient(eyeN,eyeSky,eyeSea)*mix(1.0,mix(0.76,0.92,childSh)*eyeLidAO+0.18,eyeOpen);
    // Crisp HDR wet corneal dome reflections (NO pupilDamp or 0.28/0.38 crushing! Bright catchlights shine right across the pupil even in shade!)
    let wetCorneaN=normalize(mix(eyeN,corneaN,eyeOpen));
    let eyeRough=mix(mix(0.065,0.015,corneaDomeW),0.82,lidCov);
    let eyeF0=mix(vec3f(0.028),vec3f(0.020),lidCov);
    let corneaNdl=max(dot(wetCorneaN,eyeSun),0.0);
    let corneaHVec=eyeSun+eyeView;
    let corneaH=select(wetCorneaN,normalize(corneaHVec),dot(corneaHVec,corneaHVec)>1e-6);
    let corneaNdh=max(dot(wetCorneaN,corneaH),0.0);
    // Primary sharp corneal glint + secondary softer tear-film lobe
    let eyeSpec=eyeDirect*(vesselSpecular(wetCorneaN,eyeView,eyeSun,eyeRough,eyeF0)*0.72+vesselSpecular(wetCorneaN,eyeView,eyeSun,0.11,vec3f(0.024))*0.18)*corneaNdl*mix(1.0,eyeLidAO,eyeOpen);
    let catchlight=eyeDirect*pow(max(corneaNdh,1e-4),920.0)*1.35*corneaNdl*eyeOpen*eyeLidAO;
    let eyeFres=vesselEnvironment(wetCorneaN,eyeView,eyeRough,vec3f(0.032));
    let eyeReflDir=reflect(-eyeView,wetCorneaN);
    let skyCatchMask=smoothstep(0.14,0.58,eyeReflDir.y)*corneaDomeW*eyeOpen;
    let skyCatch=eyeSky*pow(max(eyeReflDir.y,0.0),4.5)*0.85*skyCatchMask;
    let eyeRefl=(textureSampleLevel(envCube,sampC,eyeReflDir,0.0).rgb*eyeFres*0.88+skyCatch)*eyeOpen*mix(0.45,1.0,eyeLidAO)*F.windP[1].w;
    // Glistening wet lower-lid tear-duct meniscus line
    let dMen=(eyeDv+0.255)/0.045;
    let meniscus=exp(-(dMen*dMen))*(1.0-smoothstep(0.45,0.72,abs(eyeDu)))*eyeOpen;
    let tearSpec=(eyeDirect*pow(max(corneaNdh,1e-4),180.0)*0.22*corneaNdl+eyeSky*0.11)*meniscus;
    // Soft translucent sclera scatter wrap + concave iris dish lighting
    let eyeNdlRaw=dot(eyeN,eyeSun);
    let sclWrap=max(vec3f(0.0),(vec3f(eyeNdlRaw)+vec3f(0.22,0.14,0.10))/vec3f(1.22,1.14,1.10));
    let irisDiff=vec3f(max(dot(irisDishN,eyeSun),0.0));
    let eyeDiffRGB=mix(sclWrap,irisDiff,irisMask*eyeOpen);
    outCol=eyeAlbedo*(eyeDirect*(eyeDiffRGB/3.14159265)*mix(1.0,0.88,eyeOpen)+eyeAmb)+eyeSpec+catchlight+eyeRefl+tearSpec
      +lunarSurface(wetCorneaN,eyeView,eyeAlbedo,eyeRough,eyeF0,sunVis[1]*lunarShadowVisibility(eyeShadow))
      +lightningSurface(wetCorneaN,eyeView,eyeAlbedo,eyeRough)+gunFlashSurface(v.world,wetCorneaN,eyeView,eyeAlbedo,eyeRough)
      +worldFireSurface(v.world,wetCorneaN,eyeView,eyeAlbedo,eyeRough);
  }else{
    var c:CrewVertex;
    c.position=v.position;c.world=v.world;c.normal=shadeNormal;c.color=surface.rgb;c.wet=v.wet;c.skin=clamp(surface.w,0.0,1.0);
    c.bodyPos=v.bodyPos;c.damage=v.hurt.xyz;c.paint=v.look.w;c.actor=v.look.z;
    let skinBase=crewShadeLitDeriv(c,front,surface.rgb,garDWdx,garDWdy,skinBpDx,skinBpDy);
    // Calibrated Penner/FaceWorks Pre-Integrated Curvature SSS + pore-modulated moist lip sheen (no duplicate 3rd forehead oil lobe!)
    let skinWeight=smoothstep(0.5,0.95,c.skin);
    let nSkinSh=normalize(select(-shadeNormal,shadeNormal,front));
    let ndlSkin=dot(eyeN,eyeSun);
    let curvScale=clamp(0.45+1.15*skinCurv,0.35,1.65);
    // Spectral pre-integrated curvature terminator diffusion (soft red dermal bleed across N·L in [-0.28, +0.35], green narrower, blue crisp!)
    let sssR=exp(-pow((ndlSkin+0.04)/(0.34*curvScale),2.0))*smoothstep(-0.38,0.14,ndlSkin);
    let sssG=exp(-pow((ndlSkin-0.06)/(0.24*curvScale),2.0))*smoothstep(-0.22,0.18,ndlSkin);
    let sssB=exp(-pow((ndlSkin-0.11)/(0.18*curvScale),2.0))*smoothstep(-0.14,0.22,ndlSkin);
    let sssProfile=vec3f(sssR*0.14,sssG*0.055,sssB*0.028)*mix(1.0,1.55,childSh);
    let headMask=smoothstep(1.42,1.54,v.bodyPos.y);
    let earNoseThin=headMask*(smoothstep(0.055,0.082,abs(v.bodyPos.x))+smoothstep(0.082,0.105,v.bodyPos.z)+lipMoistMask*0.75);
    let backDot=clamp(dot(-eyeSun,eyeView),0.0,1.0);
    let rimV=max(1.0-clamp(dot(eyeN,eyeView),0.0,1.0),0.0);
    let backRim=(backDot*backDot*backDot)*(rimV*rimV)*(0.24+0.76*clamp(earNoseThin,0.0,1.0))*vec3f(0.66,0.25,0.15)*0.125;
    let sssBase=max(surface.rgb,vec3f(0.014));
    // Hydrated vermilion lip satin sheen (attenuated by pore/pleat micro-cavity!)
    let lipRough=clamp(mix(0.36,0.16,lipMoistMask)+(skinPoreRough-0.5)*0.10,0.14,0.48);
    let lipSpec=vesselSpecular(nSkinSh,eyeView,eyeSun,lipRough,vec3f(0.032))*max(dot(nSkinSh,eyeSun),0.0)*skinPoreCav*lipMoistMask*0.44*skinWeight;
    var skinLit=skinBase+(eyeDirect/3.14159265)*(sssBase*(sssProfile+backRim)*skinWeight+vec3f(lipSpec));
    // Soft grazing nap & backlit guard-hair rim scattering on cold-weather fur trims, broadcloth wool & buckskin robes.
    if(isGarment){
      let furWeight=select(select(0.0,0.45,isCloakCollar),1.0,isGarmentFur);
      let clothVelvet=select(0.18,0.0,isGarmentFur);
      let furRim=pow(rimV,2.8)*(1.0-v.wet.x*0.65);
      let furBack=pow(backDot,2.4)*rimV*(1.0-v.wet.x*0.50);
      let napTint=mix(surface.rgb,max(surface.rgb,vec3f(0.045,0.036,0.028))*vec3f(1.32,1.20,1.06),0.50);
      let napFactor=(furRim*(0.16*furWeight+0.05*clothVelvet)*(0.35+0.65*max(ndlSkin+0.25,0.0))+furBack*(0.24*furWeight+0.06*clothVelvet));
      skinLit+=(eyeDirect/3.14159265)*napTint*napFactor;
    }
    let eyeNdl=max(dot(eyeN,eyeSun),0.0);
    let eyeHVec=eyeSun+eyeView;
    let eyeH=select(eyeN,normalize(eyeHVec),dot(eyeHVec,eyeHVec)>1e-6);
    let eyeNdh=max(dot(eyeN,eyeH),0.0);
    if(isMouth){
      // Shared living/anatomy hydroxyapatite enamel + warm cervical dentin teeth, moist rose gums & recessed oral cavity AO!
      let isDeepCav=v.uv.x>=0.812;
      let lowerFloorShade=1.0-0.34*smoothstep(0.25,0.85,eyeN.y);
      let oralAO=select(select(select(0.46,0.24,isDeepCav),0.54,isGums),0.74*lowerFloorShade,isTeeth);
      let dAgeM=select(28.0,mix(24.0,74.0,clamp(v.bioIrisB.w,0.0,1.0)),hasBio&&v.bioIrisB.w>=0.0);
      let dAgeFinal=select(dAgeM,mix(16.0,6.0,childSh),childSh>0.01);
      let dWearM=humanDentalWear(v.coverage.z,dAgeFinal);
      let toothTone=mix(vec3f(1.04,1.00,0.92),vec3f(0.88,0.78,0.60),dWearM);
      let enamelExp=mix(148.0,60.0,dWearM);
      let mouthSpec=select(select(0.0,min(pow(max(eyeNdh,1e-4),36.0)*0.07*eyeNdl,0.09),isGums),min(pow(max(eyeNdh,1e-4),enamelExp)*0.36*eyeNdl,0.44),isTeeth);
      skinLit=skinLit*select(vec3f(1.0),toothTone,isTeeth)*oralAO+eyeDirect*vec3f(mouthSpec)*0.68;
    }
    // Legacy painted-eye bodies without 3D eyeballs: subtle wet-cornea catchlight strictly inside the eye opening.
    if(hasBakedCloth&&!isGarment&&!has3DEyes&&v.look.x==CONTINUUM_CLUSTER_ENTRY&&(v.look.y==0u||v.look.y==3u)){
      let femaleE=actor.skin.w>0.5&&actor.skin.w<1.5;
      let headMetricsE=crewWear[10u];
      let eCenterY=select(select(1.646,1.578,femaleE),headMetricsE.z,headMetricsE.z>1.0);
      let eMinZ=select(select(0.046,0.032,femaleE),headMetricsE.w,headMetricsE.z>1.0);
      let eDx=abs(v.bodyPos.x)-select(0.027,0.030,femaleE);
      let eDy=(v.bodyPos.y-eCenterY)*1.15;
      let eDist=length(vec2f(eDx,eDy));
      let rgWarm=(picture.r-picture.g)/max(picture.r,1e-4);
      let camFade=1.0-smoothstep(4.5,9.5,length(F.camPos.xyz-v.world));
      let dressedEye=step(eMinZ,v.bodyPos.z)*(1.0-smoothstep(0.011,0.017,eDist))*(1.0-smoothstep(0.26,0.40,rgWarm))*camFade;
      if(dressedEye>0.01){
        let cSpec=vesselSpecular(eyeN,eyeView,eyeSun,0.045,vec3f(0.036))*eyeNdl;
        let cCatch=pow(max(eyeNdh,1e-4),220.0)*0.55*eyeNdl;
        let cSky=textureSampleLevel(envCube,sampC,reflect(-eyeView,eyeN),0.35).rgb*vesselEnvironment(eyeN,eyeView,0.045,vec3f(0.036))*0.58*F.windP[1].w;
        skinLit+=(eyeDirect*(cSpec+vec3f(cCatch))+cSky)*dressedEye;
      }
    }
    outCol=skinLit;
  }
  return vec4f(continuumAir(outCol,v.world)+vec3f(crewContinuumTouch()),1.0);
}
`;
}
export const CREW_CONTINUUM_MATERIAL = Object.freeze({
  name: 'crewContinuum',
  prelude: () => crewRenderWGSL() + /* wgsl */`
@group(0) @binding(15) var crewAlbedo:texture_2d<f32>;
@group(0) @binding(16) var crewAlbedoSampler:sampler;
@group(0) @binding(17) var<uniform> crewWear:array<vec4f,${CREW_CONTINUUM_WEAR_VEC4S}>;
@group(0) @binding(18) var skinDetailTex:texture_2d<f32>;
@group(0) @binding(19) var skinDetailSampler:sampler;
`,
  core: false, data: Object.freeze({ group: 2, binding: 0 }),
  varyings: Object.freeze([['uv', 'vec2f'], ['tone', 'vec4f'], ['bodyPos', 'vec3f'], ['wet', 'vec2f'], ['look', 'vec4u', true], ['hurt', 'vec4f', true], ['bioSkin', 'vec4f', true], ['bioIrisA', 'vec4f', true], ['bioIrisB', 'vec4f', true], ['facsW', 'vec4f', true]].map(Object.freeze)),
  wgsl: crewContinuumMaterialWGSL, salt: 20,
  // Sleeves, collars and hems are open shells, lit from whichever side is seen.
  cullMode: 'none', air: true, capture: true, visibility: true,
});

// --------------------------------------------------------------------------------------------- strand hair & beards
// Pairs each stood person with up to two records in the hair continuum (2 * person = scalp groom 0..8, 2 * person + 1 =
// facial groom 9..11), sharing the person's posed joint palette in skinnedPoses and writing walking/stride sway into
// skinnedPoses[at].zw so CONTINUUM_KIND.SKINNED bends free strand tips with both wind and movement.
// How a walking person's loose things swing (the SKINNED kind's motion, the head of their pose data's zw): from how far
// apart their feet are and which way they face, read from the posed joints of the pose data at `at` in `poses`.
const crewStrideSwayWGSL = (poses) => /* wgsl */`
fn crewStrideSway(at:u32)->vec2f {
  let N=${CREW_JOINT_COUNT}u;
  let m0=${poses}[at+1u+${CREW_SLOT.head}u*3u];
  let m2=${poses}[at+1u+${CREW_SLOT.head}u*3u+2u];
  let footL=vec2f(${poses}[at+1u+${CREW_SLOT.foot_l}u*3u].w,${poses}[at+1u+${CREW_SLOT.foot_l}u*3u+2u].w);
  let footR=vec2f(${poses}[at+1u+${CREW_SLOT.foot_r}u*3u].w,${poses}[at+1u+${CREW_SLOT.foot_r}u*3u+2u].w);
  let stride=footL-footR;
  let gait=clamp(length(stride)-0.22,0.0,0.65);
  let fwdXZ=vec2f(m0.z,m2.z);
  return clamp(-fwdXZ*gait*0.048+stride*0.022,vec2f(-0.042),vec2f(0.042));
}
`;

export function crewContinuumHairStandWGSL() {
  const N = CREW_JOINT_COUNT;
  return CONTINUUM_RECORD_WGSL + crewStrideSwayWGSL('skinnedPoses') + /* wgsl */`
struct CrewStandActor { transform:mat4x4f, shirt:vec4f, trousers:vec4f, skin:vec4f, hair:vec4f, face:vec4f };
struct CrewHairInfo { scalpShift:vec4f, beardShift:vec4f, counts:vec4u };
@group(0) @binding(0) var<storage,read> crewStandRecords:array<ContinuumRecord>;
@group(0) @binding(1) var<storage,read_write> skinnedPoses:array<vec4f>;
@group(0) @binding(2) var<storage,read> crewStandActors:array<CrewStandActor>;
@group(0) @binding(3) var<uniform> crewHairInfo:CrewHairInfo;
@group(0) @binding(4) var<storage,read_write> hairRecords:array<ContinuumRecord>;

fn crewHairHash(v:u32)->u32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return h^(h>>13u);
}

@compute @workgroup_size(64) fn crewContinuumHairStand(@builtin(global_invocation_id) gid:vec3u){
  let person=gid.x;
  let cap=crewHairInfo.counts.x;
  if(person>=cap){return;}
  let rec=crewStandRecords[person];
  let at=rec.tag.y;
  let headSph=skinnedPoses[at+1u+${N}u*3u+9u];
  let personGone=(rec.tag.x&CONTINUUM_GONE)!=0u||headSph.w<0.0;
  let baseFlags=rec.tag.x&(~65535u)&(~CONTINUUM_GONE);
  if(personGone){
    let dead=ContinuumRecord(rec.place,rec.turn,vec4u(baseFlags|CONTINUUM_GONE,at,rec.tag.z*3u,0u),vec4u(rec.spare.x,0u,0u,0u));
    hairRecords[person*3u]=dead;
    hairRecords[person*3u+1u]=dead;
    hairRecords[person*3u+2u]=dead;
    return;
  }

  let slot=min(rec.spare.x,arrayLength(&crewStandActors)-1u);
  let actor=crewStandActors[slot];
  let identity=rec.tag.z;
  let h=crewHairHash(identity*131u+1u);

  // Instantaneous gait sway from posed left/right foot separation + head forward trailing drag.
  let m0=skinnedPoses[at+1u+9u*3u];
  let m1=skinnedPoses[at+1u+9u*3u+1u];
  let m2=skinnedPoses[at+1u+9u*3u+2u];
  skinnedPoses[at]=vec4f(skinnedPoses[at].xy,crewStrideSway(at));

  let batchFemale=crewHairInfo.scalpShift.w>0.5;
  let bodyFemale=select(batchFemale,crewHairInfo.beardShift.w>0.5,abs(crewHairInfo.beardShift.w)>0.5);
  let actorFemale=actor.skin.w>0.5&&actor.skin.w<1.5;
  let female=batchFemale||actorFemale;
  let indigenous=actor.face.w>1.5;
  let hasComp=actor.face.w<0.0;
  let compMask=select(0u,u32((-actor.face.w)*0.5),hasComp);
  let hairCode=compMask&7u;
  let beardCode=(compMask>>6u)&3u;
  let explicitBeard=(compMask&256u)!=0u;
  let isElder58=((rec.spare.w>>8u)&255u)>=92u;

  let hasPheno=(rec.spare.w&${HUMAN_GENOME_PHENO_BIT >>> 0}u)!=0u;
  let pheno12=select(vec4f(0.35,0.5,0.5,0.0),skinnedPoses[at+1u+${N}u*4u+12u],hasPheno);
  let pheno13=select(vec4f(0.0),skinnedPoses[at+1u+${N}u*4u+13u],hasPheno);

  var scalpType=0u;
  var scalpGone=false;
  if(indigenous){
    if(female){scalpType=select(8u,7u,(h&7u)==0u);}
    else{scalpType=select(3u,0u,(h&7u)==0u);}
  }else if(female){
    // Female customizer contract (#359): 1=Mariner Bun(6), 2=Wavy Loose(5), 3=Crown Braids(7), 4=Long Flowing(8), 5=Short Cropped(0)
    if(hairCode==1u){scalpType=6u;}
    else if(hairCode==2u){scalpType=5u;}
    else if(hairCode==3u){scalpType=7u;}
    else if(hairCode==4u){scalpType=8u;}
    else if(hairCode==5u){scalpType=0u;}
    else if(hasPheno&&pheno12.x>0.65){scalpType=select(5u,7u,(h&3u)==0u);}
    else{scalpType=5u+(h&3u);}
  }else{
    // Male customizer contract (#359): 1=Wavy Shoulder(1), 2=Cropped Sailor(0), 3=Mariner Queue(2), 4=Long Locks(3), 5=Close Shorn/Bald(gone)
    if(hairCode==1u){scalpType=1u;}
    else if(hairCode==2u){scalpType=0u;}
    else if(hairCode==3u){scalpType=2u;}
    else if(hairCode==4u){scalpType=3u;}
    else if(hairCode==5u){scalpGone=true;}
    else{
      let roll=h&63u;
      if(hasPheno&&isElder58&&pheno12.w>0.74){
        if(pheno12.w>0.88&&(roll&3u)==0u){scalpGone=true;}
        else{scalpType=4u;}
      }else if(hasPheno&&pheno12.x>0.62){
        scalpType=0u;
      }else if(isElder58&&roll==0u){scalpGone=true;}
      else if(isElder58&&roll==1u){scalpType=4u;}
      else if(roll<=22u){scalpType=0u;}
      else if(roll<=44u){scalpType=1u;}
      else{scalpType=2u;}
    }
  }

  var beardType=9u;
  var beardGone=true;
  if(!female&&!indigenous){
    // Male beard contract (#359): 1=Mustache(9), 2=Vandyke(10), 3=Full Mariner(11); bit 8 (256) with 0 = explicit Clean-Shaven!
    if(beardCode==1u){beardType=9u;beardGone=false;}
    else if(beardCode==2u){beardType=10u;beardGone=false;}
    else if(beardCode==3u){beardType=11u;beardGone=false;}
    else if(explicitBeard){beardGone=true;}
    else if(hasPheno){
      // Inherited X-linked AR + Y-linked virilization facial hair zones modulated by period grooming choice.
      let shaveRoll=f32((h>>8u)&255u)*(1.0/255.0);
      if(pheno13.z>0.42&&shaveRoll<0.74){beardType=11u;beardGone=false;}
      else if(pheno13.y>0.32&&shaveRoll<0.70){beardType=10u;beardGone=false;}
      else if(pheno13.x>0.26&&shaveRoll<0.62){beardType=9u;beardGone=false;}
    }else{
      let bRoll=(h>>4u)&7u;
      if(bRoll==2u||bRoll==3u){beardType=9u;beardGone=false;}
      else if(bRoll==4u||bRoll==5u){beardType=10u;beardGone=false;}
      else if(bRoll>=6u){beardType=11u;beardGone=false;}
    }
  }

  let isChild=(rec.spare.w&255u)>45u;
  if(isChild){
    beardGone=true;
    if(scalpGone||scalpType==4u){scalpGone=false;scalpType=select(0u,5u,female);}
  }

  let scale=rec.place.w;
  // Cross-sex reference skull delta (sailor-male crown 1.7721 m vs villager-female crown 1.6898 m -> 8.23 cm):
  //   - Female body wearing a male scalp mesh (e.g. captain-female Short Cropped type 0) lowers -8.23 cm flush onto crown.
  //   - Male body hosting a female deckhand wearing female hair (types 5..8 on sailor-male) lifts +8.23 cm onto crown.
  let hairMeshIsFemale=scalpType>=5u&&scalpType<=8u;
  let crossSexDelta=select(
    select(vec3f(0.0),vec3f(0.0,0.0823,-0.0044),!bodyFemale&&hairMeshIsFemale),
    vec3f(0.0,-0.0823,0.0015),
    bodyFemale&&!hairMeshIsFemale
  );
  let ds=crewHairInfo.scalpShift.xyz+crossSexDelta;
  let db=crewHairInfo.beardShift.xyz;
  let scalpDelta=vec3f(dot(m0.xyz,ds),dot(m1.xyz,ds),dot(m2.xyz,ds))*scale;
  let beardDelta=vec3f(dot(m0.xyz,db),dot(m1.xyz,db),dot(m2.xyz,db))*scale;
  let reachWord=bitcast<u32>(0.14f);

  let sFlags=select(baseFlags|scalpType,baseFlags|CONTINUUM_GONE,scalpGone);
  let bFlags=select(baseFlags|beardType,baseFlags|CONTINUUM_GONE,beardGone);
  // Physical 3D curved eyelashes + layered directional 3D eyebrows (type 12 male, type 13 female), worn by every person!
  let lbType=select(12u,13u,bodyFemale);
  let lbFlags=baseFlags|lbType;
  let lbFit=0x20000000u|select(0u,0x10000000u,bodyFemale);
  // Clear bodyInset (bit 17), preserve HUMAN_GENOME_PHENO_BIT (bit 18), and set HUMAN_MORPH_HAIR_STRAND_BIT (bit 19).
  let cleanW=(rec.spare.w&(~(1u<<17u)))|(1u<<19u);
  let scalpFit=select(crewHairInfo.counts.y,0u,bodyFemale&&!hairMeshIsFemale);
  let beardFit=crewHairInfo.counts.z;
  let lbReachWord=bitcast<u32>(0.06f);
  hairRecords[person*3u]=ContinuumRecord(vec4f(rec.place.xyz+scalpDelta,scale),rec.turn,vec4u(sFlags,at,identity*3u,reachWord),vec4u(slot,select(scalpType,scalpFit,scalpFit!=0u),rec.spare.z,cleanW));
  hairRecords[person*3u+1u]=ContinuumRecord(vec4f(rec.place.xyz+beardDelta,scale),rec.turn,vec4u(bFlags,at,identity*3u+1u,reachWord),vec4u(slot,select(beardType,beardFit,beardFit!=0u),rec.spare.z,cleanW));
  hairRecords[person*3u+2u]=ContinuumRecord(vec4f(rec.place.xyz,scale),rec.turn,vec4u(lbFlags,at,identity*3u+2u,lbReachWord),vec4u(slot,lbFit,rec.spare.z,cleanW));
}
`;
}

// --------------------------------------------------------------------------------------------- the garment over the body
// A garment (js/crew-continuum.js CREW_CONTINUUM_GARMENTS) is a scene of its own beside its wearers' bodies: one record
// a person, worn or not. Each person's garment is posed by their own joints, copied from the body's pose data into the
// garment's with the garment's own bounds about them (its rig) and its own slack, and swings as they walk. Whether they
// wear it is theirs: a hash of who they are against the share of people the cold has dressed (the batch's run), so a
// person keeps to their choice while the weather holds and the first to feel the cold are always the same.
export function crewContinuumGarmentStandWGSL() {
  const N = CREW_JOINT_COUNT;
  return CONTINUUM_RECORD_WGSL + SKINNED_POSE_WGSL + crewStrideSwayWGSL('crewBodyPoses') + /* wgsl */`
struct CrewGarmentRun { count:u32, share:f32, seed:u32, unused:u32 };
@group(0) @binding(0) var<storage,read> crewStandRecords:array<ContinuumRecord>;
@group(0) @binding(1) var<storage,read> crewBodyPoses:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> skinnedPoses:array<vec4f>;
@group(0) @binding(3) var<uniform> crewGarmentRig:array<vec4f,${CREW_CONTINUUM_RIG_VEC4S}>;
@group(0) @binding(4) var<uniform> crewGarmentRun:CrewGarmentRun;
@group(0) @binding(5) var<storage,read_write> crewGarmentRecords:array<ContinuumRecord>;
@group(0) @binding(6) var<uniform> crewBodyRig:array<vec4f,${CREW_CONTINUUM_RIG_VEC4S}>;
fn crewGarmentHash(v:u32)->f32 {
  var h=v*0x9e3779b1u+0x7f4a7c15u;
  h=(h^(h>>16u))*0x85ebca6bu;h=(h^(h>>13u))*0xc2b2ae35u;
  return f32((h^(h>>16u))>>8u)/16777216.0;
}
@compute @workgroup_size(64) fn crewContinuumGarmentStand(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32){
  let person=group.x;
  if(person>=crewGarmentRun.count){return;}
  let body=crewStandRecords[person];
  let at=body.tag.y;
  let mine=person*${CREW_CONTINUUM_POSE_VEC4S}u;
  let identity=body.tag.z;
  let worn=crewGarmentHash(identity^crewGarmentRun.seed)<crewGarmentRun.share;
  let gone=(body.tag.x&CONTINUUM_GONE)!=0u||!worn;
  // Bound garment LOD slack to actual torso/drape clearance instead of extreme-pose hem-stretch outliers
  // (1.14-1.30 m), which previously inflated every cluster sphere by +1.38 m and pinned cloaks at 3-5x more
  // triangles than the sculpted human body underneath.
  let baseSlack=min(crewGarmentRig[0].y,min(crewBodyRig[0].y,0.22));
  let slack=baseSlack+0.04+select(0.0,${CREW_CONTINUUM_SEVERED_SLACK.toFixed(2)},(body.tag.x&CONTINUUM_DAMAGED)!=0u);
  if(!gone){
    if(lane<${HUMAN_PHENOTYPE_VEC4S + 1 + CREW_MUSCLE_VEC4S}u){
      skinnedPoses[mine+1u+${N}u*4u+lane]=crewBodyPoses[at+1u+${N}u*4u+lane];
    }
    for(var j=lane;j<${N}u;j+=64u){
      let row=at+1u+j*3u;
      // A joint the body hides (a parted limb: one that carries some of the body, posed with no bound) hides what it
      // carries of the garment too.
      let hidden=crewBodyPoses[at+1u+${N}u*3u+j].w<0.0&&crewBodyRig[1u+j].w>=0.0;
      skinnedWriteJoint(mine,${N}u,j,SkinnedJoint(crewBodyPoses[row],crewBodyPoses[row+1u],crewBodyPoses[row+2u]),crewGarmentRig[1u+j],slack,hidden);
    }
  }
  if(lane==0u){
    // Keep the wearer's face/hands at CONTINUUM_IMPORTANT sharpness while outer cloaks/robes cut at the shared scene
    // pixel error (avoiding 4x triangle amplification on cloth draped over an already-rendered opaque body).
    var flags=body.tag.x&(~CONTINUUM_IMPORTANT_FLAG);
    if(gone){flags|=CONTINUUM_GONE;}
    crewGarmentRecords[person]=ContinuumRecord(body.place,body.turn,vec4u(flags,mine,identity,0u),vec4u(body.spare.x,0u,body.spare.z,body.spare.w));
    skinnedPoses[mine]=vec4f(f32(${N}u),slack,select(crewStrideSway(at),vec2f(0.0),gone));
  }
}
`;
}

function hairContinuumMaterialWGSL() {
  const skinStream = CONTINUUM_STREAMS.find((s) => s.name === 'skin');
  return CREW_NATURAL_HAIR_PIGMENT_WGSL + /* wgsl */`
fn hairContinuumDecodeOct(u:f32,v:f32)->vec3f {
  let fx=u*2.0-1.0;let fy=v*2.0-1.0;
  var n=vec3f(fx,fy,1.0-abs(fx)-abs(fy));
  let t=max(-n.z,0.0);
  n.x+=select(t,-t,n.x>=0.0);
  n.y+=select(t,-t,n.y>=0.0);
  return normalize(n);
}
fn hairContinuumTouch()->f32 {
  if(F.screen.x>=-1.0){return 0.0;}
  return textureSampleLevel(transLUT,sampC,vec2f(0.0),0.0).x+textureSampleLevel(skyLUT,sampC,vec2f(0.0),0.0).x+textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),0.0).x
    +textureSampleLevel(captainTex,captainSampler,vec2f(0.0),0.0).x+sunVis[0]+joints[0][0].x+hull.origin.x+moisture[0].x+actors[0].hair.x;
}
fn hairContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  let slot=s.record.spare.x;
  let actor=actors[slot];
  let baseHair=crewNaturalHairPigment(actor.hair.rgb);
  let data=continuumKindData(s.record);
  let count=u32(continuumPoses[data].x);
  var tLocal=vec3f(0.0,-1.0,0.0);
  var along=0.5;
  var crossV=0.0;
  var lockTone=0.5;
  var seedPhase=0.5;
  if(s.what!=CONTINUUM_SPLAT_ENTRY){
    let tu=f32(s.word&255u)/255.0;
    let tv=f32((s.word>>8u)&255u)/255.0;
    tLocal=hairContinuumDecodeOct(tu,tv);
    lockTone=f32((s.word>>16u)&255u)/255.0;
    seedPhase=f32((s.word>>24u)&255u)/255.0;
    if(s.what==CONTINUUM_CLUSTER_ENTRY){
      let hv=continuumPointAt(s.model,s.vertex).high;
      along=f32(hv&255u)/255.0;
      crossV=f32((hv>>8u)&255u)/255.0*2.0-1.0;
    }else{
      along=clamp(f32((s.word>>24u)&255u)/255.0,0.12,0.96);
      seedPhase=fract(sin(dot(s.local,vec3f(127.1,311.7,74.7)))*43758.5453);
      crossV=sin(s.local.x*95.0+s.local.z*73.0+s.local.y*31.0)*0.60;
    }
  }
  // Transform strand tangent using the vertex's ACTUAL skinning matrix (so jaw-skinned beards, lid-skinned lashes,
  // brow-skinned eyebrows & neck/shoulder-draped hair keep physically accurate Marschner specular tangents!).
  var tWorld=tLocal;
  if(count>9u){
    var mT=continuumSkinnedJoint(data,count,9u);
    if(s.what!=CONTINUUM_SPLAT_ENTRY&&s.vertex!=CONTINUUM_NO_VERTEX){
      let tJ=continuumStreamWord(${CONTINUUM_HEADER.skin}u,${skinStream.bit}u,${skinStream.words}u,s.vertex,0u);
      let tP=continuumStreamWord(${CONTINUUM_HEADER.skin}u,${skinStream.bit}u,${skinStream.words}u,s.vertex,1u);
      let tW=select(unpack4x8unorm(tP),vec4f(1.0,0.0,0.0,0.0),tP==0u);
      var mSum=mat3x4f(vec4f(0.0),vec4f(0.0),vec4f(0.0));
      for(var k=0u;k<4u;k++){
        if(tW[k]>0.0){mSum+=continuumSkinnedJoint(data,count,(tJ>>(8u*k))&255u)*tW[k];}
      }
      let wTot=tW.x+tW.y+tW.z+tW.w;
      if(wTot>1e-5){mT=mSum*(1.0/wTot);}
    }
    let tr=vec4f(tLocal,0.0)*mT;
    if(length(tr)>1e-4){tWorld=normalize(tr);}
  }
  let tOrtho=tWorld-s.normal*dot(tWorld,s.normal);
  if(dot(tOrtho,tOrtho)>1e-5){tWorld=normalize(tOrtho);}
  (*v).fiberT=tWorld;
  (*v).strand=vec4f(along,crossV,lockTone,seedPhase);
  let isLashBrow=(s.record.spare.y&0x20000000u)!=0u;
  let hasPheno=(s.record.spare.w&${HUMAN_GENOME_PHENO_BIT >>> 0}u)!=0u;
  let templeW=smoothstep(0.042,0.068,abs(s.local.x))*smoothstep(-0.045,0.025,s.local.z)*(1.0-smoothstep(1.68,1.74,s.local.y));
  let beardW=smoothstep(0.018,0.045,s.local.z)*(1.0-smoothstep(1.56,1.62,s.local.y));
  let earlyZone=select(max(templeW*0.85,beardW),0.25,isLashBrow);
  if(hasPheno&&count>0u){
    let pBase=data+1u+count*4u;
    let p11=continuumPoses[pBase+11u];
    let p12=continuumPoses[pBase+12u];
    let grayRaw=clamp(p11.w,0.0,1.0);
    let grayZone=clamp(grayRaw*(1.0+0.42*earlyZone)+0.14*earlyZone*smoothstep(0.04,0.30,grayRaw),0.0,1.0);
    (*v).tone=crewNaturalHairPigment(p11.rgb);
    let browPacked=1.0+clamp(p12.z,0.0,1.0);
    (*v).bioHair=vec4f(p12.x,p12.y,grayZone,select(browPacked,-browPacked,isLashBrow));
  }else{
    let elderness=f32((s.record.spare.w>>8u)&255u)*(1.0/255.0);
    let grayRaw=smoothstep(0.12,0.95,elderness);
    let grayZone=clamp(grayRaw*(1.0+0.42*earlyZone)+0.14*earlyZone*smoothstep(0.04,0.30,grayRaw),0.0,1.0);
    (*v).tone=baseHair;
    (*v).bioHair=vec4f(0.35,0.5,grayZone,select(1.5,-1.5,isLashBrow));
  }
  let mBase=crewMoistureBase(actor.hair.w);
  (*v).wet=moisture[mBase+3u];
}
fn hairStrandHash(idx:f32,seed:f32)->f32 {
  return fract(sin(idx*127.1+seed*311.7)*43758.5453);
}
// Unified micro-fiber coordinate field shared IDENTICALLY by hairContinuumCoverage and hairContinuumShade so
// Marschner specular highlights & melanin variation always match the exact visible physical fiber silhouettes!
struct HairFiberSample {
  uCard:f32, sCoord:f32, sId:f32, sFrac:f32, sHash:f32, sHash2:f32, numStrands:f32, fiberCore:f32, fiberTipMask:f32,
};
fn hairFiberField(along:f32,crossV:f32,seedPhase:f32,curlK:f32,caliber:f32,isWisp:bool,isLashBrow:bool)->HairFiberSample {
  let numStrands=select(mix(11.0,7.5,caliber),3.0,isLashBrow);
  let wobble=select(sin(along*mix(9.0,22.0,curlK)+seedPhase*6.2831853)*mix(0.075,0.19,curlK)+cos(along*18.5-seedPhase*9.424778)*0.032,0.0,isLashBrow);
  let uCard=(crossV+wobble)*(1.0+0.13*along*along);
  let sCoord=(uCard*0.5+0.5)*numStrands+seedPhase*4.31;
  let sId=floor(sCoord);
  let sFrac=fract(sCoord)*2.0-1.0; // -1..+1 across each individual fiber
  let sHash=hairStrandHash(sId,seedPhase);
  let sHash2=hairStrandHash(sId+19.3,seedPhase+0.37);
  let fiberTip=select(0.64+0.36*sHash,0.48+0.52*sHash,isWisp);
  let fiberTipMask=1.0-smoothstep(fiberTip-0.16,fiberTip+0.03,along);
  let halfW=select(mix(0.66,0.88,caliber),mix(0.46,0.68,caliber),isWisp)*mix(0.78,1.16,sHash2)*(1.0-0.26*along);
  let fiberCore=1.0-smoothstep(halfW*0.42,halfW+0.20,abs(sFrac));
  return HairFiberSample(uCard,sCoord,sId,sFrac,sHash,sHash2,numStrands,fiberCore,fiberTipMask);
}
fn hairContinuumCoverage(v:ContinuumVarying,front:bool)->u32 {
  // Uniform control flow: measure cross-ribbon screen-space width before any early return!
  let crossFw=max(fwidth(v.strand.y),1e-4);
  if(v.coverage.x==CONTINUUM_SPLAT_ENTRY){return 0u;}
  let isLashBrow=v.bioHair.w<0.0;
  if(isLashBrow&&v.coverage.x!=CONTINUUM_CLUSTER_ENTRY){return 0u;}
  if(v.coverage.x!=CONTINUUM_CLUSTER_ENTRY){return 0xffffffffu;}
  let along=clamp(v.strand.x,0.0,1.0);
  let crossV=clamp(v.strand.y,-1.0,1.0);
  let absCross=abs(crossV);
  let lockTone=v.strand.z;
  let seedPhase=v.strand.w;
  // ONLY keep the sculpted scalp under-cap (lockTone < 0.21, along < 0.08) 100% solid — individual hairline & beard
  // strands taper organically out of skin instead of forming blunt rectangular roots!
  if(!isLashBrow&&lockTone<0.21&&along<0.08){return 0xffffffffu;}
  if(isLashBrow){
    let isEyelash=lockTone<0.35;
    let browFull=clamp(abs(v.bioHair.w)-1.0,0.0,1.0);
    if(isEyelash){
      let lashEdge=1.0-smoothstep(0.42,0.96,absCross);
      let lashTip=1.0-smoothstep(0.76,1.02,along);
      let subPxBoost=smoothstep(0.35,0.95,crossFw);
      let lashA=clamp(mix(lashEdge*lashTip,max(lashEdge*lashTip,0.86*lashTip),subPxBoost),0.0,1.0);
      if(lashA>=0.995){return 0xffffffffu;}
      let lSeed=v.coverage.z*0x9e3779b9u+u32(seedPhase*255.0)*2654435761u+17u;
      return continuumSamples(lashA,v.position.xy,v.coverage.w,lSeed);
    }
    let browKeep=smoothstep(clamp(0.44-browFull*0.44,0.0,0.45),clamp(0.62-browFull*0.44,0.08,0.65),seedPhase);
    let browRoot=smoothstep(0.0,0.14,along);
    let browTip=1.0-smoothstep(0.68+0.24*browFull,1.02,along);
    let browEdge=1.0-smoothstep(0.32+0.32*browFull,0.98,absCross);
    let browA=clamp(browKeep*browEdge*browTip*(0.45+0.55*browRoot),0.0,1.0);
    if(browA>=0.995){return 0xffffffffu;}
    let bSeed=v.coverage.z*0x9e3779b9u+u32(seedPhase*255.0)*2654435761u+53u;
    return continuumSamples(browA,v.position.xy,v.coverage.w,bSeed);
  }
  let isWisp=lockTone>0.86;
  let curlK=clamp(v.bioHair.x,0.0,1.0);
  let caliber=clamp(v.bioHair.y,0.0,1.0);
  let f=hairFiberField(along,crossV,seedPhase,curlK,caliber,isWisp,false);
  let cardEnv=1.0-smoothstep(0.76,1.01,absCross);
  // Subtle proximal emergence feather (4.5%) so hairline & beard roots blend cleanly without balding gaps!
  let rootFade=smoothstep(0.0,0.045,along);
  // Full 4/4 MSAA solid core across lock body (absCross < 0.72, along < 0.78) so hair reads as thick, lush,
  // silky volume instead of stippled/see-through strips, while feathering into fine resolved fibers at edges & tips!
  let innerDensity=select((1.0-smoothstep(0.56,0.84,absCross))*(1.0-smoothstep(0.72,0.94,along))*(0.45+0.55*rootFade),0.0,isWisp);
  // Optical-extinction coverage A = 1 - exp(-tau): conserves full lock density across distance without stipple holes!
  let resolvedTau=max(innerDensity*5.6,f.fiberCore*f.fiberTipMask*select(4.6,2.4,isWisp))*cardEnv*(0.52+0.48*rootFade);
  let meanTau=(1.0-smoothstep(0.80,1.01,along))*cardEnv*select(mix(3.4,4.8,caliber),1.25,isWisp)*(0.60+0.40*rootFade);
  let filterMix=smoothstep(0.32,0.90,crossFw);
  let tau=mix(resolvedTau,meanTau,filterMix);
  let alpha=clamp(1.0-exp(-tau),0.0,1.0);
  if(alpha>=0.985){return 0xffffffffu;}
  // Stable per-follicle seed (zero pixel-noise double-dithering -> temporally stable MSAA coverage across motion!).
  let stableFiberSeed=v.coverage.z*0x9e3779b9u+u32(clamp(seedPhase,0.0,1.0)*255.0)*2654435761u+u32(max(f.sId+32.0,0.0))*2246822519u+97u;
  return continuumSamples(alpha,v.position.xy,v.coverage.w,stableFiberSeed);
}
fn hairContinuumShade(v:ContinuumVarying,front:bool)->vec4f {
  var nGeom=normalize(select(-v.normal,v.normal,front));
  var T=v.fiberT;
  let tl=length(T);
  T=select(vec3f(0.0,-1.0,0.0),T/max(tl,1e-4),tl>1e-4);
  let along=clamp(v.strand.x,0.0,1.0);
  let crossV=clamp(v.strand.y,-1.0,1.0);
  let lockTone=v.strand.z;
  let seedPhase=v.strand.w;
  let isLashBrow=v.bioHair.w<0.0;
  let isEyelash=isLashBrow&&lockTone<0.35;
  let isEyebrow=isLashBrow&&!isEyelash;
  let isWisp=!isLashBrow&&lockTone>0.86;

  // Evaluate the EXACT SAME hairFiberField() as coverage so specular glints & fiber grooves align 1:1 with silhouettes!
  let B=normalize(cross(nGeom,T)+vec3f(1e-5,0.0,0.0));
  let curlK=clamp(v.bioHair.x,0.0,1.0);
  let caliber=clamp(v.bioHair.y,0.0,1.0);
  let f=hairFiberField(along,crossV,seedPhase,curlK,caliber,isWisp,isLashBrow);
  let du=max(fwidth(f.uCard),1e-4);
  let bandStrand=1.0-smoothstep(0.04,0.22,du*f.numStrands*0.25);
  let bandFine=1.0-smoothstep(0.02,0.10,du*f.numStrands*0.25);
  let fineGroove=sin(f.sCoord*18.8495+along*5.0+f.sHash*6.283)*bandFine;
  let edgeFluff=smoothstep(0.55,1.0,abs(crossV));
  let strandBump=(f.sFrac*0.34*bandStrand+fineGroove*0.09)*select(1.0,0.35,isLashBrow);
  let n=normalize(nGeom+B*strandBump);

  // Root-to-tip self-shadowing + per-strand melanin variation (mean-preserving across mip/distance)
  let rootAO=select(mix(0.36,1.0,smoothstep(0.0,0.30,along))*mix(0.74,1.0,smoothstep(-0.68,0.20,nGeom.y)),mix(0.68,1.0,along),isLashBrow);
  let strandValVar=mix(0.84,1.18,f.sHash)*(1.0+(0.5-f.sFrac*f.sFrac)*0.16*bandStrand);
  let lockVar=select(mix(0.78,1.24,lockTone)*strandValVar*(1.0-edgeFluff*0.05),mix(0.88,1.12,f.sHash),isLashBrow);
  let silverCol=vec3f(0.76,0.75,0.72);
  let grayAmt=clamp(v.bioHair.z,0.0,1.0);
  let strandRoll=fract(lockTone*0.42+f.sHash*0.44+seedPhase*0.14);
  let pepperMask=smoothstep(clamp(1.0-grayAmt*1.25-0.06,0.0,1.0),clamp(1.0-grayAmt*0.72+0.10,0.0,1.0),strandRoll);
  let silverMix=select(clamp(mix(grayAmt*0.58,1.0,pepperMask)*smoothstep(0.01,0.14,grayAmt)*0.95+smoothstep(0.72,1.0,grayAmt)*0.18,0.0,0.96),0.0,isEyelash);
  var hairBaseRgb=mix(v.tone,silverCol,silverMix);
  if(isEyelash){
    hairBaseRgb=mix(vec3f(0.016,0.013,0.011),min(v.tone*0.35,vec3f(0.045,0.032,0.022)),0.35);
  }else if(isEyebrow){
    // Natural eyebrow pigment harmony: slightly darker & calmer saturation than scalp hair (prevents neon orange auburn brows).
    let browLum=dot(hairBaseRgb,vec3f(0.299,0.587,0.114));
    hairBaseRgb=mix(hairBaseRgb,vec3f(browLum*1.04,browLum*0.92,browLum*0.82),0.42)*0.68;
  }
  let tipRedDamp=1.0-smoothstep(1.80,3.10,hairBaseRgb.r/max(hairBaseRgb.g,0.008))*0.68;
  let tipTarget=mix(vec3f(1.06,1.04,0.98),vec3f(1.18,1.09,0.94),tipRedDamp);
  let tipWarm=select(mix(mix(vec3f(1.0),tipTarget,along*along*0.44),vec3f(1.0),silverMix*0.78),vec3f(1.0),isLashBrow);
  let wet=clamp(v.wet,vec2f(0.0),vec2f(1.0));
  let albedo=clamp(hairBaseRgb*lockVar*tipWarm*mix(1.0,0.58,wet.x),vec3f(0.008),vec3f(0.94));

  let sun=F.sunDir.xyz;
  let shadowSample=vesselShadow(v.world,nGeom);
  let direct=sunIlluminance()*sunVis[0]*step(0.0,sun.y)*solarShadowVisibility(shadowSample);
  let sky=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),${ENV_MIPS - 1}.0).rgb;
  let sea=textureSampleLevel(envCube,sampC,normalize(vec3f(nGeom.x,-0.65,nGeom.z)),${ENV_MIPS - 1}.0).rgb;
  // Warm skin-mediated indirect bounce softens dark hair & beards so cool sky light never turns them purple-black!
  let warmSkinBounce=vec3f(1.08,0.97,0.88);
  let ambient=vesselAmbient(n,sky,sea)*mix(warmSkinBounce,vec3f(1.0),0.55)*rootAO;
  let view=normalize(F.camPos.xyz-v.world);
  let ndl=dot(n,sun);
  let ndv=max(dot(n,view),0.0);
  let fresBase=max(1.0-ndv,0.0);
  let fres2=fresBase*fresBase;

  // Energy-accounted Marschner / PBRT Physical Fiber Optics (R + TT + TRT with melanin absorption T = exp(-sigma_a * ell)):
  let sinTi=clamp(dot(T,sun),-0.995,0.995);
  let sinTo=clamp(dot(T,view),-0.995,0.995);
  let thetaI=asin(sinTi);
  let thetaO=asin(sinTo);
  let thetaH=0.5*(thetaI+thetaO);
  let thetaD=0.5*(thetaO-thetaI);
  let cosTd=max(cos(thetaD),0.12);
  let sPerp=sun-T*sinTi;
  let vPerp=view-T*sinTo;
  let spL=length(sPerp);
  let vpL=length(vPerp);
  let cosPhi=select(1.0,clamp(dot(sPerp,vPerp)/max(spL*vpL,1e-5),-1.0,1.0),spL>1e-4&&vpL>1e-4);
  let personGloss=fract(f32(v.coverage.z)*0.38196601);
  let sheenBoost=mix(0.80,1.34,personGloss)*mix(1.16,0.70,curlK)*mix(0.88,1.14,1.0-caliber);
  // Consistent cuticle-scale tilt convention: alpha ~ 2.6 deg (0.045 rad) -> R = -2*alpha, TT = +alpha, TRT = +4*alpha!
  let shiftJitter=(f.sHash2-0.5)*0.055*bandStrand+(seedPhase-0.5)*0.032;
  let alphaC=0.045;
  let alphaR=-2.0*alphaC+shiftJitter;
  let alphaTT=alphaC+shiftJitter*0.5;
  let alphaTRT=4.0*alphaC+shiftJitter*0.75;
  // Add unresolved tangent variance to lobe width so distant highlights stay silky instead of sparkling pixel dust!
  let varBroad=clamp(du*0.18,0.0,0.14);
  let betaR=mix(mix(0.13,0.25,curlK),mix(0.075,0.155,curlK),wet.y)*mix(0.90,1.12,f.sHash)+varBroad;
  let betaTT=betaR*1.05;
  let betaTRT=betaR*1.85;
  let dR=(thetaH-alphaR)/max(betaR,0.05);
  let dTT=(thetaH-alphaTT)/max(betaTT,0.06);
  let dTRT=(thetaH-alphaTRT)/max(betaTRT,0.08);
  let mR=exp(-0.5*dR*dR)/(max(betaR,0.05)*2.5066);
  let mTT=exp(-0.5*dTT*dTT)/(max(betaTT,0.06)*2.5066);
  let mTRT=exp(-0.5*dTRT*dTRT)/(max(betaTRT,0.08)*2.5066);
  // Physical Beer-Lambert melanin absorption along internal fiber path (PBRT hair scattering model)
  let cosHalfPhi=sqrt(max(0.0,0.5*(1.0+cosPhi)));
  let fresD=0.046+0.954*pow(clamp(1.0-cosTd*cosHalfPhi,0.0,1.0),5.0);
  let sigmaA=-log(clamp(albedo,vec3f(0.018),vec3f(0.96)))*1.15;
  let pathL=1.0/max(cosTd,0.28);
  let transF=exp(-sigmaA*pathL);
  let oneMinusF=1.0-fresD;
  let aR=fresD;
  let aTT=oneMinusF*oneMinusF*transF;
  let aTRT=oneMinusF*oneMinusF*fresD*transF*transF;
  let nR=0.25*cosHalfPhi;
  let nTRT=0.28+0.72*pow(cosHalfPhi,2.2);
  let nTT=pow(max(0.0,0.5*(1.0-cosPhi)),3.0);
  let atten=smoothstep(-0.24,0.36,ndl)*rootAO;
  let rootSpecMask=select(smoothstep(0.06,0.22,along),0.65,isLashBrow);
  let strandGlint=0.72+0.38*smoothstep(0.25,0.88,f.sHash2)*bandStrand;
  // R lobe: crisp predominantly neutral cuticle highlight ("angel-ring" band across waves & crown)
  let rGain=mix(0.46,0.86,wet.y)*sheenBoost*select(1.0,0.48,isLashBrow);
  let specR=vec3f(1.0,0.985,0.96)*(mR*nR*aR*rGain*strandGlint*rootSpecMask*atten);
  // TRT lobe: internally reflected, melanin-absorbed secondary highlight giving deep natural hair richness!
  let trtGain=mix(1.35,0.85,wet.x)*mix(0.85,1.25,personGloss)*select(1.0,0.28,isLashBrow);
  let specTRT=aTRT*(mTRT*nTRT*trtGain*rootSpecMask*atten);
  // TT lobe: backlit forward-scattered transmission through wispy edges & tips
  let transTT=aTT*(mTT*nTT*rootAO*(0.18+0.50*along)*(0.45+0.55*edgeFluff)*0.36*select(1.0,0.20,isLashBrow));

  // Dual Scattering local/global multi-bounce diffuse + warm-neutral anisotropic environment sheen
  let wrapDiff=max(0.0,(ndl+0.42)/1.42)/3.14159265*rootAO;
  let multiBounce=pow(max(albedo,vec3f(0.020)),vec3f(0.76))*0.20*rootAO*warmSkinBounce;
  let nAniso=normalize(mix(n,select(n,normalize(vPerp),vpL>1e-4),0.50));
  let envMip=mix(mix(2.6,3.8,curlK),1.2,wet.y);
  let envFres=(mix(0.024,0.068,wet.y)*sheenBoost+0.026*(fres2*fres2))*select(1.0,0.35,isLashBrow);
  let envSheen=textureSampleLevel(envCube,sampC,reflect(-view,nAniso),envMip).rgb*envFres*rootAO*rootSpecMask*mix(vec3f(1.0,0.98,0.95),transF*1.25,0.32);
  let rough=mix(mix(0.54,0.72,curlK),0.32,wet.y);
  let f0=vec3f(0.036);
  let col=lunarSurface(n,view,albedo,rough,f0,sunVis[1]*lunarShadowVisibility(shadowSample))
    +lightningSurface(n,view,albedo,rough)+gunFlashSurface(v.world,n,view,albedo,rough)+worldFireSurface(v.world,n,view,albedo,rough)
    +(albedo+multiBounce)*(direct*wrapDiff+ambient)+(direct/3.14159265)*(specR+specTRT+transTT)+envSheen*F.windP[1].w;
  return vec4f(continuumAir(col,v.world)+vec3f(hairContinuumTouch()),1.0);
}
`;
}

export const HAIR_CONTINUUM_MATERIAL = Object.freeze({
  name: 'hairContinuum',
  prelude: () => crewRenderWGSL(),
  core: false, data: Object.freeze({ group: 2, binding: 0 }),
  varyings: Object.freeze([['fiberT', 'vec3f'], ['strand', 'vec4f'], ['tone', 'vec3f'], ['wet', 'vec2f'], ['bioHair', 'vec4f', true]].map(Object.freeze)),
  wgsl: hairContinuumMaterialWGSL, salt: 19,
  cullMode: 'none', air: true, capture: true, coverage: true,
});
