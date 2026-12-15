// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU 206-Bone Human Biomechanical Solver & Cortical-Bone PBR Material (AGENTS.md rules 1-3).
// Drives ALL 202 articulated macroscopic bones (+ 6 temporal middle-ear ossicles = 206 classical bones):
//   - 24 individual articulated vertebrae (L5..L1, T12..T1, C7..C1) with segmental stiffness & walk counter-twist
//   - 24 individual ribs (Costae I-XII L/R) + 3-part sternum with live costovertebral pump-handle & bucket-handle breathing
//   - Scapulohumeral rhythm (clavicle elevation + scapula 2:1 upward rotation & posterior ribcage gliding)
//   - True ulna hinge + pronating radius, 16 carpals (proximal/distal rows), 10 metacarpals & 28 tenodesis finger phalanges
//   - Patellar trochlear groove tracking, 14 tarsals (subtalar arch), 10 metatarsals & 28 push-off toe phalanges
//   - TMJ-hinged mandible synced to live speech visemes & floating hyoid
// Zero-cost occlusion gating: emits 0 draw clusters (and early-exits compute on lane 0) whenever an intact living person
// is outside near-peer inspection range (< 1.45 m) and skeleton visualization mode is off.
import { ENV_MIPS, FRAME_WGSL } from './common.js';
import { crewRenderWGSL } from './crew.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { SKINNED_POSE_WGSL, skinnedPoseVec4s } from './skinned-pose.js';
import { CREW_JOINT_COUNT, CREW_REST_MALE_PLACES, CREW_SLOT } from '../crew-skeleton.js';
import { BONE_MOTION_CLASS, HUMAN_BONE_COUNT } from '../human-skeleton-206.js';
import { SKELETON_RIG_VEC4S_PER_BONE } from '../skeleton-continuum.js';
import { HUMAN_PHENOTYPE_VEC4S } from './human-genome.js';
import { HUMAN_MORPH_WGSL } from './human-morph.js';

// Skeleton visualization modes carried in crewStandFace.global.w:
//   0 = Internal (zero GPU draw cost beyond 1.45 m; auto-reveals when peering inside a person or on battle wounds)
//   1 = Anatomy / X-Ray (suppresses living outer skin/hair/garments; renders full medical 206-bone ivory skeleton)
//   2 = Día de los Muertos (every person across ship & town walks as an animated 206-bone festive calavera skeleton)
export const HUMAN_SKELETON_MODE = Object.freeze({
  INTERNAL: 0,
  ANATOMY: 1,
  DIA_DE_LOS_MUERTOS: 2,
});

// Pose buffer stride (vec4f) for one 202-macroscopic-bone skeleton + 17-vec4f diploid genomic phenotype tail.
export const HUMAN_SKELETON_POSE_VEC4S = skinnedPoseVec4s(HUMAN_BONE_COUNT) + HUMAN_PHENOTYPE_VEC4S + 1;

// Shared biomechanical helper embedded into BOTH crewContinuumStand (living skin/joints!) and humanSkeleton206Stand
// so living outer bodies and their internal 206-bone skeletons breathe, lift shoulders, curl fingers, and flex toes in lockstep!
export const HUMAN_BIOMECHANICS_WGSL = /* wgsl */`
fn humanBiomechHash(v:u32)->f32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return f32((h^(h>>13u))&0xffffffu)*(1.0/16777216.0);
}
// Returns (breath [-1..+1], breathAmp [1..2.4], gaitPhase [0..2pi], exertion [0..1])
fn humanBiomechBreath(identity:u32,timeSec:f32,gaitSpeed:f32)->vec4f {
  let h0=humanBiomechHash(identity*37u+11u);
  let h1=humanBiomechHash(identity*83u+29u);
  let exert=clamp(gaitSpeed*1.35,0.0,1.0);
  // Resting adult respiratory rate: ~14-18 breaths/min (0.24-0.30 Hz), rising smoothly during walking/hauling.
  let rate=mix(0.24+0.06*h0,0.46+0.08*h0,exert);
  let phase=timeSec*rate*6.2831853+h1*6.2831853;
  // Asymmetric physiological breath wave: slightly brisker inhale, relaxed longer exhale pause.
  let s=sin(phase);
  let breath=s+0.18*sin(phase*2.0-0.4);
  let amp=1.0+exert*1.25;
  return vec4f(clamp(breath,-1.15,1.15),amp,fract(timeSec*(0.85+0.4*exert)+h1)*6.2831853,exert);
}
`;

function wgslRestArray(name, places) {
  const elems = places.map(([x, y, z]) => `vec3f(${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)})`).join(',');
  return `const ${name}:array<vec3f,${places.length}>=array<vec3f,${places.length}>(${elems});\n`;
}

// --------------------------------------------------------------------------------------------- 206-bone GPU stand pass
// One workgroup (64 lanes) per person in a crew/townsfolk batch. Reads the person's living ContinuumRecord + 93-driver
// bodyPoses + 202-bone BodyParts3D rig metadata, runs a fast zero-cost early-out when hidden, and when visible solves
// all 202 rigid bone transforms + posed bounds + genomic phenotype tail in parallel across 64 lanes.
export function humanSkeleton206StandWGSL() {
  const N93 = CREW_JOINT_COUNT;
  const B202 = HUMAN_BONE_COUNT;
  const STRIDE_B = SKELETON_RIG_VEC4S_PER_BONE;
  const S = CREW_SLOT;
  const MC = BONE_MOTION_CLASS;
  return FRAME_WGSL + CONTINUUM_RECORD_WGSL + SKINNED_POSE_WGSL + HUMAN_MORPH_WGSL + HUMAN_BIOMECHANICS_WGSL + /* wgsl */`
struct CrewFaceUniformSkel {
  cam:vec4f,
  global:vec4f,    // w = skeletonMode (0=internal auto-reveal, 1=anatomy ivory, 2=Dia de los Muertos)
  speaker0:vec4u,
  viseme0:vec4f,
  expr0:vec4f,
  speaker1:vec4u,
  viseme1:vec4f,
  expr1:vec4f,
  focus:vec4f,
  extras:vec4f,
  gazeOff:vec4f,
};
struct SkeletonRun { count:u32, flags:u32, pad0:u32, pad1:u32 };
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var<storage,read> bodyRecords:array<ContinuumRecord>;
@group(0) @binding(2) var<storage,read> bodyPoses:array<vec4f>;
@group(0) @binding(3) var<storage,read> skelRig:array<vec4f>;
@group(0) @binding(4) var<uniform> skelRun:SkeletonRun;
@group(0) @binding(5) var<uniform> skelFace:CrewFaceUniformSkel;
@group(0) @binding(6) var<storage,read_write> skelRecords:array<ContinuumRecord>;
@group(0) @binding(7) var<storage,read_write> skinnedPoses:array<vec4f>;
@group(0) @binding(8) var<uniform> bodyRest:array<vec4f,${N93}>;

${wgslRestArray('SKEL_MALE_REST', CREW_REST_MALE_PLACES)}

var<workgroup> wgShow:u32;
var<workgroup> wgMode:u32;
var<workgroup> wgBody:ContinuumRecord;
var<workgroup> wgBreath:vec4f;      // breath, amp, gaitPhase, exert
var<workgroup> wgScapL:vec4f;       // upRot, protract, elev, posteriorTilt
var<workgroup> wgScapR:vec4f;       // upRot, protract, elev, posteriorTilt
var<workgroup> wgLegs:vec4f;        // kneeFlexL, kneeFlexR, toeFlexL, toeFlexR
var<workgroup> wgSpine:vec4f;       // strideTwist, breathExt, elderKyph, femaleFlag

fn skelReadDriver(poseAt:u32,j:u32)->SkinnedJoint {
  let row=poseAt+1u+min(j,${N93 - 1}u)*3u;
  return SkinnedJoint(bodyPoses[row],bodyPoses[row+1u],bodyPoses[row+2u]);
}
fn skelDriverHidden(bodyFlags:u32,poseAt:u32,j:u32)->bool {
  if((bodyFlags&CONTINUUM_DAMAGED)==0u){return false;}
  let m=skelReadDriver(poseAt,j);
  return dot(m.r0.xyz,m.r0.xyz)<1e-6;
}
fn skelLerpJointAt(a:SkinnedJoint,b:SkinnedJoint,t:f32,piv:vec3f)->SkinnedJoint {
  let u=clamp(t,0.0,1.0);
  // Exact pivot-preserving rigid blend: guarantees piv maps strictly to mix(a*piv, b*piv, u) with zero shear or drift!
  let p=mix(skinnedApply(a,piv),skinnedApply(b,piv),u);
  let r0=mix(a.r0.xyz,b.r0.xyz,u);
  let r1=mix(a.r1.xyz,b.r1.xyz,u);
  let s0=mix(length(a.r0.xyz),length(b.r0.xyz),u);
  let s1=mix(length(a.r1.xyz),length(b.r1.xyz),u);
  let s2=mix(length(a.r2.xyz),length(b.r2.xyz),u);
  let x=normalize(r0+vec3f(1e-6,0.0,0.0));
  let z=normalize(cross(x,normalize(r1+vec3f(0.0,1e-6,0.0)))+vec3f(0.0,0.0,1e-6));
  let y=normalize(cross(z,x));
  let rx=x*s0;let ry=y*s1;let rz=z*s2;
  return SkinnedJoint(vec4f(rx,p.x-dot(rx,piv)),vec4f(ry,p.y-dot(ry,piv)),vec4f(rz,p.z-dot(rz,piv)));
}
fn skelRodrigues(u0:vec3f,v0:vec3f)->mat3x3f {
  let u=normalize(u0);let v=normalize(v0);
  let c=clamp(dot(u,v),-1.0,1.0);
  if(c>0.9998){return mat3x3f(vec3f(1.0,0.0,0.0),vec3f(0.0,1.0,0.0),vec3f(0.0,0.0,1.0));}
  let axis=cross(u,v);
  let s=length(axis);
  if(s<1e-5){return mat3x3f(vec3f(1.0,0.0,0.0),vec3f(0.0,1.0,0.0),vec3f(0.0,0.0,1.0));}
  let k=axis/s;
  let t=1.0-c;
  return mat3x3f(
    vec3f(t*k.x*k.x+c,t*k.x*k.y+s*k.z,t*k.x*k.z-s*k.y),
    vec3f(t*k.x*k.y-s*k.z,t*k.y*k.y+c,t*k.y*k.z+s*k.x),
    vec3f(t*k.x*k.z+s*k.y,t*k.y*k.z-s*k.x,t*k.z*k.z+c)
  );
}
// Upright non-tilting axial fit (pelvis, 24 vertebrae, 24 ribs, sternum, skull, mandible): scales cleanly along Y from
// pelvis -> neck_01 (which is anatomically consistent across all 12 bodies!) with zero spurious Rodrigues pitch/tilt!
fn skelFitAxial(anchorD:u32,female:bool)->SkinnedJoint {
  let sP=SKEL_MALE_REST[${S.pelvis}u];
  let sN=SKEL_MALE_REST[${S.neck_01}u];
  let bP=bodyRest[${S.pelvis}u].xyz;
  let bN=bodyRest[${S.neck_01}u].xyz;
  let yScale=clamp((bN.y-bP.y)/max(sN.y-sP.y,0.20),0.82,1.14);
  let sShL=SKEL_MALE_REST[${S.upperarm_l}u].x-SKEL_MALE_REST[${S.upperarm_r}u].x;
  let bShL=bodyRest[${S.upperarm_l}u].x-bodyRest[${S.upperarm_r}u].x;
  let xScale=clamp((bShL/max(sShL,0.18))*0.95,0.82,1.10);
  let zScale=select(0.95,0.91,female);
  let sA=SKEL_MALE_REST[min(anchorD,${N93 - 1}u)];
  let bA=bodyRest[min(anchorD,${N93 - 1}u)].xyz;
  return skinnedThen(skinnedTranslate(bA),skinnedThen(skinnedScale(vec3f(xScale,yScale,zScale)),skinnedTranslate(-sA)));
}
fn skelFitHead(female:bool)->SkinnedJoint {
  let sH=SKEL_MALE_REST[${S.head}u];
  let bH=bodyRest[${S.head}u].xyz;
  let sc=select(0.96,0.92,female);
  return skinnedThen(skinnedTranslate(bH),skinnedThen(skinnedScale(vec3f(sc)),skinnedTranslate(-sH)));
}
fn skelFitSegment(dA:u32,dB:u32,female:bool,lenMul:f32)->SkinnedJoint {
  let sA=SKEL_MALE_REST[min(dA,${N93 - 1}u)];
  let sB=SKEL_MALE_REST[min(dB,${N93 - 1}u)];
  let bA=bodyRest[min(dA,${N93 - 1}u)].xyz;
  let bB=bodyRest[min(dB,${N93 - 1}u)].xyz;
  let sv=sB-sA;let bv=bB-bA;
  let sLen=length(sv);let bLen=length(bv);
  let girth=select(0.95,0.91,female)*min(lenMul,1.0);
  if(sLen<0.025||bLen<0.025){
    return skinnedThen(skinnedTranslate(bA),skinnedThen(skinnedScale(vec3f(girth)),skinnedTranslate(-sA)));
  }
  let R=skelRodrigues(sv,bv);
  let lenRatio=clamp((bLen/sLen)*lenMul,0.72,1.22);
  let dirD=bv/bLen;
  let diffS=lenRatio-girth;
  let c0=R[0]*girth+dirD*(dot(dirD,R[0])*diffS);
  let c1=R[1]*girth+dirD*(dot(dirD,R[1])*diffS);
  let c2=R[2]*girth+dirD*(dot(dirD,R[2])*diffS);
  let Mlin=SkinnedJoint(vec4f(c0.x,c1.x,c2.x,0.0),vec4f(c0.y,c1.y,c2.y,0.0),vec4f(c0.z,c1.z,c2.z,0.0));
  return skinnedThen(skinnedTranslate(bA),skinnedThen(Mlin,skinnedTranslate(-sA)));
}
fn skelRemapDriver(m:SkinnedJoint,d:u32,dChild:u32,female:bool,lenMul:f32)->SkinnedJoint {
  return skinnedThen(m,skelFitSegment(d,dChild,female,lenMul));
}
fn skelSpineAt(poseAt:u32,frac:f32,zone:u32,female:bool,piv:vec3f)->SkinnedJoint {
  // Smooth continuous interpolation along the 24-vertebra column using ONE upright torsoFit (pelvis->neck_01) and
  // exact pivot-preserving skelLerpJointAt so L5..L1..T12..T1..C7..C1 form an unbroken anatomical spine!
  let torsoFit=skelFitAxial(${S.pelvis}u,female);
  if(zone==${MC.VERTEBRA_LUMBAR}u){
    if(frac<0.5){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.pelvis}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.spine_01}u),torsoFit),frac*2.0,piv);
    }
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_01}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.spine_02}u),torsoFit),(frac-0.5)*2.0,piv);
  }
  if(zone==${MC.VERTEBRA_THORACIC}u){
    let s=clamp(frac,0.0,1.0)*3.0;
    if(s<1.0){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_02}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.spine_03}u),torsoFit),s,piv);
    }
    if(s<2.0){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_03}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.spine_04}u),torsoFit),s-1.0,piv);
    }
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_04}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.spine_05}u),torsoFit),s-2.0,piv);
  }
  // Cervical C7..C1: smoothly bridges torsoFit (spine_05) -> neckFit (neck_01 -> neck_02 -> head)!
  let neckFit=skelFitAxial(${S.neck_01}u,female);
  let headFit=skelFitHead(female);
  let c=clamp(frac,0.0,1.0)*3.0;
  if(c<1.0){
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_05}u),torsoFit),skinnedThen(skelReadDriver(poseAt,${S.neck_01}u),neckFit),c,piv);
  }
  if(c<2.0){
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.neck_01}u),neckFit),skinnedThen(skelReadDriver(poseAt,${S.neck_02}u),neckFit),c-1.0,piv);
  }
  return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.neck_02}u),neckFit),skinnedThen(skelReadDriver(poseAt,${S.head}u),headFit),c-2.0,piv);
}

@compute @workgroup_size(64) fn humanSkeleton206Stand(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32) {
  let person=group.x;
  if(person>=skelRun.count||person>=arrayLength(&bodyRecords)||person>=arrayLength(&skelRecords)){return;}
  let mine=person*${HUMAN_SKELETON_POSE_VEC4S}u;
  if(lane==0u){
    let body=bodyRecords[person];
    wgBody=body;
    let bodyGone=(body.tag.x&CONTINUUM_GONE)!=0u;
    let mode=u32(clamp(floor(skelFace.global.w+0.5),0.0,2.0));
    wgMode=mode;
    // In Anatomy (1) or Dia de los Muertos (2) mode, crewContinuumStand marks the living outer skin GONE while
    // setting spare.y bit 30 (0x40000000u) to signal that the person is ALIVE and waiting for their 206-bone skeleton!
    let skinHiddenForSkel=(body.spare.y&0x40000000u)!=0u;
    let personAlive=(!bodyGone)||skinHiddenForSkel;
    let centerW=body.place.xyz+vec3f(0.0,0.92*max(body.place.w,0.4),0.0);
    let distCam=distance(F.camPos.xyz,centerW);
    let severed=(body.tag.x&CONTINUUM_DAMAGED)!=0u;
    let nearPeer=distCam<0.78;
    let show=personAlive&&(mode>0u||nearPeer||severed);
    wgShow=select(0u,1u,show);
    if(show){
      let bPose=body.tag.y;
      let id=body.tag.z;
      let female=(body.spare.z&2u)!=0u;
      let elder=f32((body.spare.w>>8u)&255u)*(1.0/255.0);
      // Measure live foot stride & knee flexion FIRST so gait speed drives respiratory rate even when hair is hidden!
      let mTh=skelReadDriver(bPose,${S.spine_05}u);
      let thUp=normalize(vec3f(mTh.r0.y,mTh.r1.y,mTh.r2.y)+vec3f(0.0,1e-5,0.0));
      let thFwd=normalize(vec3f(mTh.r0.z,mTh.r1.z,mTh.r2.z)+vec3f(0.0,0.0,1e-5));
      let fL=skinnedApply(skelReadDriver(bPose,${S.foot_l}u),bodyRest[${S.foot_l}u].xyz);
      let fR=skinnedApply(skelReadDriver(bPose,${S.foot_r}u),bodyRest[${S.foot_r}u].xyz);
      let gaitLen=clamp(length(fL.xz-fR.xz)-0.22,0.0,0.75);
      let breath=humanBiomechBreath(id,F.camPos.w,gaitLen);
      wgBreath=breath;
      // Measure live humerus elevation & protraction relative to upper thorax (spine_05) -> true 2:1 scapulohumeral rhythm!
      let mUL=skelReadDriver(bPose,${S.upperarm_l}u);
      let mUR=skelReadDriver(bPose,${S.upperarm_r}u);
      let shL=skinnedApply(mUL,bodyRest[${S.upperarm_l}u].xyz);
      let elL=skinnedApply(mUL,bodyRest[${S.lowerarm_l}u].xyz);
      let armL=normalize(elL-shL+vec3f(1e-5,0.0,0.0));
      let shR=skinnedApply(mUR,bodyRest[${S.upperarm_r}u].xyz);
      let elR=skinnedApply(mUR,bodyRest[${S.lowerarm_r}u].xyz);
      let armR=normalize(elR-shR+vec3f(-1e-5,0.0,0.0));
      // Elevation in [0..1] as arm rises from hanging down (-thUp) through horizontal (0) to overhead (+thUp)
      let elevL=clamp((dot(armL,thUp)+0.55)*0.65,0.0,1.0);
      let elevR=clamp((dot(armR,thUp)+0.55)*0.65,0.0,1.0);
      let protL=clamp(dot(armL,thFwd),-0.6,0.8);
      let protR=clamp(dot(armR,thFwd),-0.6,0.8);
      // True 2:1 scapulohumeral rhythm past 30 deg abduction: upward rotation up to 0.42 rad, glide & posterior tilt
      wgScapL=vec4f(max(0.0,elevL-0.18)*0.48,protL*0.022,elevL*0.24+breath.x*breath.y*0.028,elevL*0.14);
      wgScapR=vec4f(max(0.0,elevR-0.18)*0.48,protR*0.022,elevR*0.24+breath.x*breath.y*0.028,elevR*0.14);
      // Measure live knee flexion (thigh vs calf dot) & foot stride for patellar tracking + toe-off phalanges!
      let mTL=skelReadDriver(bPose,${S.thigh_l}u);let mCL=skelReadDriver(bPose,${S.calf_l}u);
      let mTR=skelReadDriver(bPose,${S.thigh_r}u);let mCR=skelReadDriver(bPose,${S.calf_r}u);
      let tDirL=normalize(skinnedApply(mTL,bodyRest[${S.calf_l}u].xyz)-skinnedApply(mTL,bodyRest[${S.thigh_l}u].xyz)+vec3f(0.0,-1e-5,0.0));
      let cDirL=normalize(skinnedApply(mCL,bodyRest[${S.foot_l}u].xyz)-skinnedApply(mCL,bodyRest[${S.calf_l}u].xyz)+vec3f(0.0,-1e-5,0.0));
      let tDirR=normalize(skinnedApply(mTR,bodyRest[${S.calf_r}u].xyz)-skinnedApply(mTR,bodyRest[${S.thigh_r}u].xyz)+vec3f(0.0,-1e-5,0.0));
      let cDirR=normalize(skinnedApply(mCR,bodyRest[${S.foot_r}u].xyz)-skinnedApply(mCR,bodyRest[${S.calf_r}u].xyz)+vec3f(0.0,-1e-5,0.0));
      let kFlexL=acos(clamp(dot(tDirL,cDirL),-1.0,1.0));
      let kFlexR=acos(clamp(dot(tDirR,cDirR),-1.0,1.0));
      let strideLR=dot(fL-fR,thFwd);
      let toeL=clamp(-strideLR*1.6,0.0,0.42);
      let toeR=clamp(strideLR*1.6,0.0,0.42);
      wgLegs=vec4f(kFlexL,kFlexR,toeL,toeR);
      let sTwist=clamp(strideLR*0.26,-0.16,0.16);
      wgSpine=vec4f(sTwist,breath.x*breath.y*0.022,elder*0.12,select(0.0,1.0,female));
    }
  }
  workgroupBarrier();

  // Zero-cost fast exit when occluded & inactive: emits CONTINUUM_GONE -> 0 clusters, 0 triangles, 0 fragments!
  if(wgShow==0u){
    if(lane==0u){
      let b0=wgBody;
      skelRecords[person]=ContinuumRecord(b0.place,b0.turn,vec4u((b0.tag.x&0xff000000u)|CONTINUUM_GONE,mine,b0.tag.z,0u),vec4u(b0.spare.x,0u,b0.spare.z,b0.spare.w));
      skinnedPoses[mine]=vec4f(0.0);
    }
    return;
  }

  let body=wgBody;
  let bPose=body.tag.y;
  let female=wgSpine.w>0.5;
  let breath=wgBreath.x;
  let bAmp=wgBreath.y;
  let exert=wgBreath.w;
  let slack=skelRig[0].y+0.06;

  // Copy exact 17-vec4f diploid HumanBiometricsGPU phenotype tail from living body so all 202 bones match age & genome!
  if(lane<${HUMAN_PHENOTYPE_VEC4S + 1}u){
    skinnedPoses[mine+1u+${B202}u*4u+lane]=bodyPoses[bPose+1u+${N93}u*4u+lane];
  }

  // Solve ALL 202 individual articulated macroscopic bones in parallel across 64 lanes!
  for(var b=lane;b<${B202}u;b+=64u){
    let rOff=1u+b*${STRIDE_B}u;
    let pivRad=skelRig[rOff];
    let ctrPar=skelRig[rOff+1u];
    let metaF=skelRig[rOff+2u];
    let pivot=pivRad.xyz;
    let sphere=vec4f(ctrPar.xyz,pivRad.w);
    let param=ctrPar.w;
    let driver=bitcast<u32>(metaF.y);
    let mc=bitcast<u32>(metaF.z);
    let sidePiece=bitcast<u32>(metaF.w);
    let sideEnc=sidePiece&255u;
    let side=select(select(0.0,-1.0,sideEnc==2u),1.0,sideEnc==1u);
    var hidden=skelDriverHidden(body.tag.x,bPose,driver);
    if(!hidden&&(mc==${MC.TOOTH_UPPER}u||mc==${MC.TOOTH_LOWER}u)){
      let dAge=humanDentalAge(body.spare.w);
      hidden=humanToothMissing(body.spare.z>>2u,dAge,mc==${MC.TOOTH_UPPER}u,side>0.0,u32(param+0.5));
    }

    // Choose exact anatomical segment fit: upright non-tilting fit for pelvis/spine/ribs/skull/pectoral girdle,
    // and exact 3D bone-axis segment retargeting for long limbs, hands, and feet!
    var segA=driver;
    var segB=driver;
    var segMul=1.0;
    var M:SkinnedJoint;
    if(mc==${MC.PELVIS}u){
      M=skinnedThen(skelReadDriver(bPose,driver),skelFitAxial(${S.pelvis}u,female));
    }else if(mc==${MC.CRANIUM}u||mc==${MC.MANDIBLE}u||mc==${MC.HYOID}u||mc==${MC.TOOTH_UPPER}u||mc==${MC.TOOTH_LOWER}u){
      M=skinnedThen(skelReadDriver(bPose,driver),skelFitHead(female));
    }else if(mc==${MC.CLAVICLE}u||mc==${MC.SCAPULA}u){
      let shD=select(${S.upperarm_r}u,${S.upperarm_l}u,side>0.0);
      M=skinnedThen(skelReadDriver(bPose,driver),skelFitAxial(shD,female));
    }else{
      if(mc==${MC.HUMERUS}u){segA=select(${S.upperarm_r}u,${S.upperarm_l}u,side>0.0);segB=select(${S.lowerarm_r}u,${S.lowerarm_l}u,side>0.0);}
      else if(mc==${MC.ULNA}u||mc==${MC.RADIUS}u){segA=select(${S.lowerarm_r}u,${S.lowerarm_l}u,side>0.0);segB=select(${S.hand_r}u,${S.hand_l}u,side>0.0);}
      else if(mc>=${MC.CARPAL_PROX}u&&mc<=${MC.FINGER_PHALANX}u){segA=select(${S.hand_r}u,${S.hand_l}u,side>0.0);segB=select(${S.middle_03_r}u,${S.middle_03_l}u,side>0.0);segMul=0.88;}
      else if(mc==${MC.FEMUR}u||mc==${MC.PATELLA}u){segA=select(${S.thigh_r}u,${S.thigh_l}u,side>0.0);segB=select(${S.calf_r}u,${S.calf_l}u,side>0.0);}
      else if(mc==${MC.TIBIA}u||mc==${MC.FIBULA}u){segA=select(${S.calf_r}u,${S.calf_l}u,side>0.0);segB=select(${S.foot_r}u,${S.foot_l}u,side>0.0);}
      else if(mc>=${MC.TARSAL_ANKLE}u&&mc<=${MC.TOE_PHALANX}u){segA=select(${S.foot_r}u,${S.foot_l}u,side>0.0);segB=select(${S.ball_r}u,${S.ball_l}u,side>0.0);}
      M=skelRemapDriver(skelReadDriver(bPose,driver),segA,segB,female,segMul);
    }
    var bio=skinnedIdentity();

    if(mc==${MC.VERTEBRA_LUMBAR}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_LUMBAR}u,female,pivot);
      bio=skinnedAbout(pivot,skinnedThen(skinnedRotY(wgSpine.x*(0.22*param)),skinnedRotX(-wgSpine.y*(0.35*param))));
    }else if(mc==${MC.VERTEBRA_THORACIC}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_THORACIC}u,female,pivot);
      // Smooth segmental thoracic axial walk counter-twist, breathing extension, and elder kyphosis curve
      let arch=sin(param*3.14159265);
      bio=skinnedAbout(pivot,skinnedThen(skinnedRotY(wgSpine.x*(0.32+0.68*param)),skinnedRotX(wgSpine.z*arch*0.18-wgSpine.y*(0.65*arch))));
    }else if(mc==${MC.VERTEBRA_CERVICAL}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_CERVICAL}u,female,pivot);
      bio=skinnedAbout(pivot,skinnedRotX(wgSpine.y*(0.25*(1.0-param))));
    }else if(mc==${MC.RIB}u){
      // Each of the 24 individual ribs hinges from its exact thoracic vertebra (T1..T12) at its costovertebral pivot!
      let ribN=clamp(param,1.0,12.0);
      let tFrac=(12.0-ribN)/11.0;
      M=skelSpineAt(bPose,tFrac,${MC.VERTEBRA_THORACIC}u,female,pivot);
      // True costovertebral mechanics: ribs 1-6 pump-handle (sagittal elevation), ribs 6-10 bucket-handle (lateral flare), 11-12 caliper!
      let pumpW=clamp(1.15-abs(ribN-3.5)*0.16,0.22,1.0);
      let bucketW=clamp(1.12-abs(ribN-7.5)*0.18,0.18,1.0);
      let caliperW=smoothstep(9.5,11.5,ribN);
      let rx=-breath*bAmp*0.048*pumpW;
      let rz=side*breath*bAmp*0.056*bucketW;
      let ry=-side*breath*bAmp*0.036*caliperW;
      bio=skinnedAbout(pivot,skinnedThen(skinnedRotY(ry),skinnedThen(skinnedRotZ(rz),skinnedRotX(rx))));
    }else if(mc==${MC.STERNUM}u){
      // Manubrium, sternal body, and xiphoid rise superiorly & anteriorly in lockstep with ribs I-VII pump-handle motion!
      let sFrac=1.0-param*0.55;
      M=skelSpineAt(bPose,0.82-param*0.30,${MC.VERTEBRA_THORACIC}u,female,pivot);
      let liftY=breath*bAmp*0.0055*sFrac;
      let pushZ=breath*bAmp*0.0085*(0.75+0.35*param);
      bio=skinnedThen(skinnedTranslate(vec3f(0.0,liftY,pushZ)),skinnedAbout(pivot,skinnedRotX(-breath*bAmp*0.022*param)));
    }else if(mc==${MC.CLAVICLE}u){
      let sc=select(wgScapR,wgScapL,side>0.0);
      bio=skinnedAbout(pivot,skinnedThen(skinnedRotY(-side*sc.y*3.2),skinnedRotZ(side*sc.z)));
    }else if(mc==${MC.SCAPULA}u){
      // True 2:1 scapulohumeral rhythm: scapula upwardly rotates, glides over posterior ribs, and posteriorly tilts!
      let sc=select(wgScapR,wgScapL,side>0.0);
      let glide=vec3f(side*abs(sc.y)*0.45,sc.z*0.045,sc.y*0.65);
      bio=skinnedThen(skinnedTranslate(glide),skinnedAbout(pivot,skinnedThen(skinnedRotZ(side*sc.x),skinnedRotX(-sc.w))));
    }else if(mc==${MC.RADIUS}u){
      // Radius blends between elbow hinge and forearm twist so radius physically pronates around the rigid ulna!
      let elbowD=select(${S.lowerarm_r}u,${S.lowerarm_l}u,side>0.0);
      M=skelLerpJointAt(skelRemapDriver(skelReadDriver(bPose,elbowD),segA,segB,female,segMul),M,0.78,pivot);
    }else if(mc==${MC.CARPAL_PROX}u){
      // Proximal carpal row (scaphoid, lunate, triquetrum, pisiform) shares 50% of radiocarpal wrist flexion!
      let foreD=select(${S.lowerarm_twist_02_r}u,${S.lowerarm_twist_02_l}u,side>0.0);
      M=skelLerpJointAt(skelRemapDriver(skelReadDriver(bPose,foreD),segA,segB,female,segMul),M,0.52,pivot);
    }else if(mc==${MC.METACARPAL}u){
      // Subtle 4th & 5th CMC palmar arch cupping
      let cup=max(0.0,param-3.0)*0.045*(0.6+0.4*exert);
      bio=skinnedAbout(pivot,skinnedRotZ(-side*cup));
    }else if(mc==${MC.FINGER_PHALANX}u){
      // Physiological tenodesis finger curl cascade (index -> little progressive gentle curve, subtle living finger poise!)
      let digit=floor(param*0.1);
      let rank=param-digit*10.0;
      let relax=0.055+0.022*digit+0.018*sin(wgBreath.z+digit*0.55+side);
      let curl=relax*(0.75+0.25*rank);
      let isThumb=digit<1.5;
      var rFinger:SkinnedJoint;
      if(isThumb){rFinger=skinnedRotY(side*curl*0.75);}
      else{rFinger=skinnedRotZ(-side*curl);}
      bio=skinnedAbout(pivot,rFinger);
    }else if(mc==${MC.PATELLA}u){
      // Sesamoid patella glides inferiorly & tilts smoothly into femoral trochlear groove at 48% of knee flexion!
      let thD=select(${S.thigh_r}u,${S.thigh_l}u,side>0.0);
      let kFlex=select(wgLegs.y,wgLegs.x,side>0.0);
      M=skelLerpJointAt(skelRemapDriver(skelReadDriver(bPose,thD),segA,segB,female,segMul),M,0.48,pivot);
      bio=skinnedThen(skinnedTranslate(vec3f(0.0,-0.014*clamp(kFlex,0.0,1.6),-0.008*clamp(kFlex,0.0,1.6))),skinnedAbout(pivot,skinnedRotX(kFlex*0.14)));
    }else if(mc==${MC.TARSAL_SUBTALAR}u){
      // Calcaneus, navicular, cuboid & cuneiforms: subtle subtalar pronation & medial arch spring during gait!
      let tFlex=select(wgLegs.w,wgLegs.z,side>0.0);
      bio=skinnedAbout(pivot,skinnedRotZ(side*tFlex*0.12));
    }else if(mc==${MC.METATARSAL}u){
      let ballD=select(${S.ball_r}u,${S.ball_l}u,side>0.0);
      M=skelLerpJointAt(M,skelRemapDriver(skelReadDriver(bPose,ballD),segA,segB,female,segMul),0.28,pivot);
    }else if(mc==${MC.TOE_PHALANX}u){
      // All 14 individual toe phalanges per foot flex dynamically across heel-strike -> toe-off!
      let tFlex=select(wgLegs.w,wgLegs.z,side>0.0);
      let digit=floor(param*0.1);
      let rank=param-digit*10.0;
      let flexAng=-tFlex*(0.45+0.12*rank)*(1.05-0.08*digit);
      bio=skinnedAbout(pivot,skinnedRotX(flexAng));
    }

    let Mfinal=skinnedThen(M,bio);
    skinnedWriteJoint(mine,${B202}u,b,Mfinal,sphere,slack,hidden);
  }

  if(lane==0u){
    let keepFlags=(body.tag.x&(~(CONTINUUM_GONE|0xff000000u)))|(select(0u,CONTINUUM_IMPORTANT_FLAG,wgMode>0u));
    // Pack skelMode (0=internal, 1=anatomy ivory, 2=Dia de los Muertos calavera) into spare.y low bits; clear clothInset bit 17!
    let skelSpareW=body.spare.w&(~(1u<<17u));
    skelRecords[person]=ContinuumRecord(body.place,body.turn,vec4u(keepFlags,mine,body.tag.z,0u),vec4u(body.spare.x,wgMode,body.spare.z,skelSpareW));
    skinnedWriteHead(mine,${B202}u,slack);
  }
}
`;
}

// --------------------------------------------------------------------------------------------- Cortical-Bone PBR Material
// Physically calibrated dry/satin cortical bone (Nano Banana 3 albedo + tangent normal + roughness + cavity AO)
// with subtle festive marigold/calavera patina in Dia de los Muertos mode (mode == 2).
// Strictly <= 8 storage buffers, <= 16 fragment textures, ZERO discard, uniform control flow!
function skeletonContinuumMaterialWGSL() {
  return /* wgsl */`
fn skelContinuumTouch()->f32 {
  if(F.screen.x>=-1.0){return 0.0;}
  return textureSampleLevel(transLUT,sampC,vec2f(0.0),0.0).x+textureSampleLevel(skyLUT,sampC,vec2f(0.0),0.0).x
    +textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),0.0).x+textureSampleLevel(captainTex,captainSampler,vec2f(0.0),0.0).x
    +sunVis[0]+joints[0][0].x+hull.origin.x+moisture[0].x+actors[0].hair.x;
}
fn skeletonContinuumVarying(s:ContinuumSurface,v:ptr<function,ContinuumVarying>) {
  (*v).uv=select(vec2f(s.local.x+s.local.z,s.local.y)*6.25,continuumUV(s.vertex),s.what!=CONTINUUM_SPLAT_ENTRY);
  let ao=f32(s.word&255u)*(1.0/255.0);
  let boneId=f32((s.word>>8u)&255u);
  let mc=f32((s.word>>24u)&255u);
  let mode=f32(s.record.spare.y&3u);
  let dentalAge=humanDentalAge(s.record.spare.w);
  let dentalWear=humanDentalWear(s.record.spare.z>>2u,dentalAge);
  (*v).boneInfo=vec4f(ao,boneId,mc,mode+dentalWear*0.25);
  (*v).localP=select(s.local,continuumPointAt(s.model,s.vertex).position,s.vertex!=CONTINUUM_NO_VERTEX);
}
fn skeletonContinuumShade(v:ContinuumVarying,front:bool)->vec4f {
  // Always sample cortical bone PBR textures in uniform control flow!
  let boneTex=textureSample(boneAlbedo,boneSampler,v.uv).rgb;
  let boneDet=textureSample(boneDetail,boneSampler,v.uv);
  var n=normalize(select(-v.normal,v.normal,front));

  // Cotangent-frame tangent-space normal perturbation from Nano Banana 3 cortical bone Haversian grain
  let dp1=dpdx(v.world);
  let dp2=dpdy(v.world);
  let duv1=dpdx(v.uv);
  let duv2=dpdy(v.uv);
  let det=duv1.x*duv2.y-duv1.y*duv2.x;
  let tn=vec3f(boneDet.r*2.0-1.0,boneDet.g*2.0-1.0,max(boneDet.b*2.0-1.0,0.35));
  let isTooth=v.boneInfo.z>25.5;
  let normStrength=select(0.62,0.14,isTooth);
  if(abs(det)>1e-8){
    let invD=1.0/det;
    let T=normalize((dp1*duv2.y-dp2*duv1.y)*invD);
    let B=normalize((dp2*duv1.x-dp1*duv2.x)*invD);
    let nPert=normalize(T*(tn.x*normStrength)+B*(tn.y*normStrength)+n*tn.z);
    if(dot(nPert,n)>0.2){n=nPert;}
  }

  let aoRaw=v.boneInfo.x;
  let ao=clamp(aoRaw,0.30,1.0);
  let boneId=v.boneInfo.y;
  let mc=v.boneInfo.z;
  let mode=floor(v.boneInfo.w);
  let dentalWear=clamp((v.boneInfo.w-mode)*4.0,0.0,1.0);
  let idHash=fract(sin(f32(v.coverage.z)*12.9898+boneId*78.233)*43758.5453);

  // Subtle biological bone-to-bone mineral variation (epiphyses slightly warmer/more porous, diaphyses cleaner ivory)
  var albedo=boneTex*mix(0.88,1.04,idHash)*mix(0.76,1.04,ao);
  var rough=clamp(boneDet.a,0.46,0.82);
  var f0=vec3f(0.038); // Calcified hydroxyapatite cortical bone IOR ~1.48 -> F0 ~0.038

  // Physical carbonated-hydroxyapatite dental enamel PBR (IOR ~1.63 -> F0 ~0.058, smooth glossy crown -> matte cementum root!)
  if(isTooth){
    let crownT=smoothstep(0.46,0.72,aoRaw);
    let incisalT=smoothstep(0.78,0.98,aoRaw);
    let rootCol=vec3f(0.56,0.47,0.34);
    let youngEnamel=vec3f(0.84,0.81,0.74);
    let agedEnamel=vec3f(0.69,0.61,0.47);
    let crownBase=mix(youngEnamel,agedEnamel,dentalWear)*mix(0.95,1.04,idHash);
    let crownTip=mix(crownBase,crownBase*vec3f(1.06,1.07,1.09),incisalT*0.45);
    albedo=mix(rootCol,crownTip,crownT);
    rough=mix(0.58,mix(0.18,0.32,dentalWear),crownT);
    f0=mix(vec3f(0.038),vec3f(0.058),crownT);
  }
  // Subtle costal-cartilage / intervertebral nuance vs crisp calcified enamel-ivory cranial plates
  if(mc>3.5&&mc<5.5){albedo*=vec3f(1.04,1.03,1.00);} // Cranium & mandible slightly cleaner ivory
  // Dia de los Muertos mode (mode >= 1.5): authentic hand-painted calavera cempasuchil marigold, turquoise & crimson motifs!
  if(mode>1.5){
    let warmFest=vec3f(1.06,0.99,0.90);
    albedo*=warmFest;
    let marigold=vec3f(0.92,0.38,0.02);
    let crimson=vec3f(0.58,0.03,0.08);
    let turquoise=vec3f(0.03,0.38,0.44);
    let cobalt=vec3f(0.08,0.14,0.48);
    let ink=vec3f(0.06,0.04,0.05);
    let palSel=fract(f32(v.coverage.z)*0.37);
    let accent=select(select(marigold,turquoise,palSel>0.38),crimson,palSel>0.72);
    let accent2=select(cobalt,marigold,palSel>0.38);
    let pH=v.localP;
    if(mc>3.5&&mc<4.5){
      // Forehead 8-petal cempasuchil marigold rosette in canonical unrotated BodyParts3D skull coords (front = +Z)
      let dBrow=length(vec2f(pH.x,pH.y-1.662));
      let angB=atan2(pH.y-1.662,pH.x);
      let petalB=0.5+0.5*cos(angB*8.0);
      let frontMask=smoothstep(0.035,0.068,pH.z);
      let flower=smoothstep(0.030,0.021,dBrow-petalB*0.007)*frontMask;
      let centerDot=smoothstep(0.010,0.005,dBrow)*frontMask;
      // Scalloped floral orbital rings around both eye sockets (|x| ~ 0.032, y ~ 1.616)
      let dOrb=length(vec2f(abs(pH.x)-0.032,pH.y-1.616));
      let angO=atan2(pH.y-1.616,abs(pH.x)-0.032);
      let petalO=0.5+0.5*cos(angO*10.0);
      let orbRing=smoothstep(0.009,0.003,abs(dOrb-(0.023+petalO*0.004)))*frontMask;
      // Crown & temporal filigree scrollwork visible from front, 3/4, side, and back!
      let crownBand=smoothstep(0.018,0.004,abs(pH.y-1.674-sin(atan2(pH.x,pH.z)*6.0)*0.012))*smoothstep(1.63,1.65,pH.y);
      let crownDots=smoothstep(0.58,0.85,cos(atan2(pH.x,pH.z)*12.0))*smoothstep(0.012,0.004,abs(pH.y-1.696));
      albedo=mix(albedo,accent,flower*0.88);
      albedo=mix(albedo,accent2,orbRing*0.85);
      albedo=mix(albedo,crimson,centerDot*0.92);
      albedo=mix(albedo,accent2,crownBand*0.62);
      albedo=mix(albedo,marigold,crownDots*0.82);
    }else if(mc>4.5&&mc<5.5){
      // Mandible chin cempasuchil motif & delicate ink scrollwork
      let dChin=length(vec2f(pH.x,pH.y-1.526));
      let chinDot=smoothstep(0.018,0.010,dChin)*smoothstep(0.04,0.068,pH.z);
      let jawLine=smoothstep(0.007,0.002,abs(pH.y-1.540-sin(pH.x*48.0)*0.005));
      albedo=mix(albedo,accent,chinDot*0.86);
      albedo=mix(albedo,ink,jawLine*0.38);
    }else if(mc>6.5&&mc<7.5){
      // Sternum / manubrium marigold emblem
      let dSt=length(vec2f(pH.x*1.5,pH.y-1.355));
      let stMotif=smoothstep(0.032,0.015,dSt);
      albedo=mix(albedo,marigold,stMotif*0.76);
    }
  }

  let sun=F.sunDir.xyz;
  let shadowSample=vesselShadow(v.world,n);
  let direct=sunIlluminance()*sunVis[0]*step(0.0,sun.y)*solarShadowVisibility(shadowSample);
  let sky=textureSampleLevel(envCube,sampC,vec3f(0.0,1.0,0.0),${ENV_MIPS - 1}.0).rgb;
  let sea=textureSampleLevel(envCube,sampC,normalize(vec3f(n.x,-0.65,n.z)),${ENV_MIPS - 1}.0).rgb;
  let view=normalize(F.camPos.xyz-v.world);
  let ndl=max(dot(n,sun),0.0);
  // Subtle warm subsurface translucency in thin bones (scapula blade, ribs, cranial sutures)
  let wrapDiff=max(0.0,(dot(n,sun)+0.18)/1.18)/3.14159265;
  let ambient=vesselAmbient(n,sky,sea)*mix(0.42,1.0,ao);
  let spec=direct*vesselSpecular(n,view,sun,rough,f0)*ndl;
  let envF=vesselEnvironment(n,view,rough,f0)*mix(0.35,1.0,ao);
  let envRefl=textureSampleLevel(envCube,sampC,reflect(-view,n),rough*f32(${ENV_MIPS - 1})).rgb*envF*F.windP[1].w*0.55;
  // When peering inside a living person (mode == 0), add subtle warm internal cavity fill so bones read crisply inside the torso!
  let cavityFill=select(vec3f(0.0),albedo*vec3f(0.26,0.20,0.16)*mix(0.55,1.0,ao),mode<0.5);
  var col=albedo*(direct*wrapDiff+ambient)+spec+envRefl+cavityFill
    +lunarSurface(n,view,albedo,rough,f0,sunVis[1]*lunarShadowVisibility(shadowSample))
    +lightningSurface(n,view,albedo,rough)+gunFlashSurface(v.world,n,view,albedo,rough)
    +worldFireSurface(v.world,n,view,albedo,rough);
  return vec4f(continuumAir(col,v.world)+vec3f(skelContinuumTouch()),1.0);
}
`;
}

export const SKELETON_CONTINUUM_MATERIAL = Object.freeze({
  name: 'skeletonContinuum',
  prelude: () => crewRenderWGSL() + /* wgsl */`
@group(0) @binding(15) var boneAlbedo:texture_2d<f32>;
@group(0) @binding(16) var boneSampler:sampler;
@group(0) @binding(17) var boneDetail:texture_2d<f32>;
`,
  core: false,
  data: Object.freeze({ group: 2, binding: 0 }),
  varyings: Object.freeze([['uv', 'vec2f'], ['boneInfo', 'vec4f'], ['localP', 'vec3f']].map(Object.freeze)),
  wgsl: skeletonContinuumMaterialWGSL,
  salt: 21,
  cullMode: 'back',
  air: true,
  capture: true,
});
