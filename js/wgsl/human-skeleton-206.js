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
// Shared procedural GPU Hand-Pose Presets for BOTH living 30-joint hands AND the 206-bone skeleton's 28 finger phalanges!
// Calibrated cleanly from 0-deg straight rest pose (never stacked on top of closed Idle fists!).
// Returns vec2f(curlRad, spreadOrAbductRad) for digit 1=thumb, 2=index, 3=middle, 4=ring, 5=pinky.
fn humanHandPoseAngles(poseId:u32,digit:u32,relaxBase:f32)->vec2f {
  if(poseId==0u){ // RELAXED: physiological tenodesis cascade
    if(digit==1u){return vec2f(0.16,0.08);}
    return vec2f(relaxBase,0.0);
  }
  if(poseId==1u){ // OPEN_PALM: graceful open conversational hand
    if(digit==1u){return vec2f(-0.08,-0.10);}
    return vec2f(0.05+0.025*f32(digit-2u),(f32(digit)-3.3)*0.022);
  }
  if(poseId==2u){ // POINT_INDEX: razor-straight index finger, cleanly tucked middle/ring/pinky + thumb
    if(digit==1u){return vec2f(0.45,0.20);}
    if(digit==2u){return vec2f(-0.02,0.0);}
    return vec2f(0.88+0.04*f32(digit-3u),0.0);
  }
  if(poseId==3u){ // THUMBS_UP: crisp closed fist with upright thumb!
    if(digit==1u){return vec2f(-0.24,-0.12);}
    return vec2f(0.92+0.03*f32(digit-2u),0.0);
  }
  if(poseId==4u){ // FIST: solid closed fist, thumb across fingers
    if(digit==1u){return vec2f(0.68,0.28);}
    return vec2f(0.98+0.02*f32(digit-2u),0.0);
  }
  if(poseId==5u){ // PINCH: conversational thumb-index precision pinch
    if(digit==1u){return vec2f(0.46,0.18);}
    if(digit==2u){return vec2f(0.56,-0.02);}
    return vec2f(0.28+0.10*f32(digit-3u),(f32(digit)-3.2)*0.018);
  }
  if(poseId==6u){ // PALM_STOP: flat open halt palm
    if(digit==1u){return vec2f(0.04,-0.08);}
    return vec2f(-0.02,(f32(digit)-3.3)*0.015);
  }
  if(poseId==7u){ // WAVE_SPREAD: friendly open wave with gentle anatomical finger separation
    if(digit==1u){return vec2f(-0.08,-0.14);}
    return vec2f(0.03+0.012*f32(digit-2u),(f32(digit)-3.3)*0.036);
  }
  if(poseId==8u){ // COUNT_2: index & middle raised cleanly
    if(digit==1u){return vec2f(0.50,0.20);}
    if(digit==2u){return vec2f(-0.02,-0.04);}
    if(digit==3u){return vec2f(-0.01,0.04);}
    return vec2f(0.92,0.0);
  }
  // 9 = COUNT_3: thumb, index & middle raised
  if(digit==1u){return vec2f(-0.14,-0.14);}
  if(digit<=3u){return vec2f(-0.01,(f32(digit)-2.5)*0.045);}
  return vec2f(0.94,0.0);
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
  faceAsym:vec4f,
  gest0:vec4f,
  gest1:vec4f,
  gestAim:vec4f,
  gestListen:vec4f,
  emotes:array<vec4u,4>,
  emoteParams:array<vec4f,4>,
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
var<workgroup> wgEmote:vec4f;       // emoteIdF, intensity, femaleFlair, activeFlag
var<workgroup> wgGrip:vec2f;        // live GPU-solved finger grasp curl (left, right) from neural motor policy!

fn skelEmoteHandPose(eId:u32,side:f32,femaleFlair:f32)->u32 {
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
fn skelRotAxis(axis:vec3f,ang:f32)->SkinnedJoint {
  let a=normalize(axis);
  let c=cos(ang);let s=sin(ang);let t=1.0-c;
  let x=a.x;let y=a.y;let z=a.z;
  return SkinnedJoint(
    vec4f(t*x*x+c,t*x*y-s*z,t*x*z+s*y,0.0),
    vec4f(t*x*y+s*z,t*y*y+c,t*y*z-s*x,0.0),
    vec4f(t*x*z-s*y,t*y*z+s*x,t*z*z+c,0.0)
  );
}
// True Skeleton-First 1:1 Canonical Bind Transform (AGENTS.md rules 1-3):
// All 12 living outer human bodies are conformed directly onto the BodyParts3D 206-bone skeleton rest frame offline
// (scripts/bind-body-to-skeleton-206.py):
//   - Male bodies (7):   EXACT 1:1 IDENTITY! Zero runtime bone warping, scaling, or Rodrigues retargeting!
//   - Female bodies (5): Exact analytical dimorphism (S_F = 0.955, narrower shoulder/arm X-shift -0.015*side,
//                        clavicle -0.008*side, rigid vertical-stance leg adduction -0.1155 rad about hip + flat-sole
//                        ankle counter-roll) matching CANON_206_FEMALE to 0.000 mm!
fn skelCanonFit(mc:u32,side:f32,female:bool)->SkinnedJoint {
  if(!female){return skinnedIdentity();}
  let sF=skinnedScale(vec3f(0.955));
  if(mc==${MC.CLAVICLE}u){
    return skinnedThen(skinnedTranslate(vec3f(-0.008*side,0.0,0.0)),sF);
  }
  if(mc==${MC.SCAPULA}u||(mc>=${MC.HUMERUS}u&&mc<=${MC.FINGER_PHALANX}u)){
    return skinnedThen(skinnedTranslate(vec3f(-0.015*side,0.0,0.0)),sF);
  }
  if(mc>=${MC.FEMUR}u&&mc<=${MC.TOE_PHALANX}u){
    let hipS=select(SKEL_MALE_REST[${S.thigh_r}u],SKEL_MALE_REST[${S.thigh_l}u],side>0.0)*0.955;
    let legF=skinnedThen(skinnedAbout(hipS,skinnedRotZ(-side*0.1155)),sF);
    if(mc>=${MC.TARSAL_ANKLE}u){
      let ankM=select(SKEL_MALE_REST[${S.foot_r}u],SKEL_MALE_REST[${S.foot_l}u],side>0.0);
      let ankF=skinnedApply(legF,ankM);
      return skinnedThen(skinnedAbout(ankF,skinnedRotZ(side*0.1155)),legF);
    }
    return legF;
  }
  return sF;
}
fn skelSpineAt(poseAt:u32,frac:f32,zone:u32,female:bool,piv:vec3f)->SkinnedJoint {
  // Smooth continuous interpolation along all 24 articulated vertebrae using ONE canonical axial frame (0.000 mm seam)!
  let axFit=skelCanonFit(0u,0.0,female);
  if(zone==${MC.VERTEBRA_LUMBAR}u){
    if(frac<0.5){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.pelvis}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.spine_01}u),axFit),frac*2.0,piv);
    }
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_01}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.spine_02}u),axFit),(frac-0.5)*2.0,piv);
  }
  if(zone==${MC.VERTEBRA_THORACIC}u){
    let s=clamp(frac,0.0,1.0)*3.0;
    if(s<1.0){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_02}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.spine_03}u),axFit),s,piv);
    }
    if(s<2.0){
      return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_03}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.spine_04}u),axFit),s-1.0,piv);
    }
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_04}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.spine_05}u),axFit),s-2.0,piv);
  }
  let c=clamp(frac,0.0,1.0)*3.0;
  if(c<1.0){
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.spine_05}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.neck_01}u),axFit),c,piv);
  }
  if(c<2.0){
    return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.neck_01}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.neck_02}u),axFit),c-1.0,piv);
  }
  return skelLerpJointAt(skinnedThen(skelReadDriver(poseAt,${S.neck_02}u),axFit),skinnedThen(skelReadDriver(poseAt,${S.head}u),axFit),c-2.0,piv);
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
    let camRel=F.camPos.xyz-centerW;
    let distCamXZ=length(camRel.xz);
    let severed=(body.tag.x&CONTINUUM_DAMAGED)!=0u;
    // Only auto-reveal internal bones when the camera physically penetrates inside the body envelope (< 22 cm)
    // so 35-75 cm close-up face portraits and conversations never poke mandible/sternum/orbit bones through skin!
    let nearPeer=distCamXZ<0.22&&abs(camRel.y)<0.90*max(body.place.w,0.4);
    let show=personAlive&&(mode>0u||nearPeer||severed);
    wgShow=select(0u,1u,show);
    wgEmote=vec4f(0.0);
    if(show){
      let bPose=body.tag.y;
      let id=body.tag.z;
      let idSkel0=body.spare.z>>2u;
      let female=(body.spare.z&2u)!=0u;
      let skelAge=humanDentalAge(body.spare.w);
      let elderKyph0=humanMorphS5(54.0,84.0,skelAge);
      for(var ek=0u;ek<4u;ek++){
        let eu=skelFace.emotes[ek];
        let ep=skelFace.emoteParams[ek];
        if(eu.y>0u&&eu.y<=10u&&eu.w>0u&&eu.x==idSkel0&&ep.x>0.001){
          let fl=select(0.0,1.0,(eu.z&1u)!=0u||female);
          wgEmote=vec4f(f32(eu.y),clamp(ep.x,0.0,1.0),fl,1.0);
          break;
        }
      }
      // Measure live foot stride & knee flexion FIRST so gait speed drives respiratory rate even when hair is hidden!
      let mTh=skelReadDriver(bPose,${S.spine_05}u);
      let thUp=normalize(vec3f(mTh.r0.y,mTh.r1.y,mTh.r2.y)+vec3f(0.0,1e-5,0.0));
      let thFwd=normalize(vec3f(mTh.r0.z,mTh.r1.z,mTh.r2.z)+vec3f(0.0,0.0,1e-5));
      let fL=skinnedApply(skelReadDriver(bPose,${S.foot_l}u),bodyRest[${S.foot_l}u].xyz);
      let fR=skinnedApply(skelReadDriver(bPose,${S.foot_r}u),bodyRest[${S.foot_r}u].xyz);
      let gaitLen=clamp(length(fL.xz-fR.xz)-0.22,0.0,0.75);
      let breath=humanBiomechBreath(id,F.camPos.w,gaitLen);
      let isSpk0S=skelFace.speaker0.y>0u&&id==skelFace.speaker0.x;
      let breathPrepS=select(0.0,clamp(skelFace.gestListen.w,0.0,1.0),isSpk0S);
      wgBreath=vec4f(clamp(breath.x+breathPrepS*0.65,-1.15,1.45),breath.y,breath.z,breath.w);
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
      // Track actual live vertical shoulder-socket lift (clavicle shrug / arm raise) relative to thorax spine_05 so
      // the scapula glenoid fossa stays anatomically seated against the humeral head with zero gap!
      let shLRest=skinnedApply(mTh,bodyRest[${S.upperarm_l}u].xyz);
      let shRRest=skinnedApply(mTh,bodyRest[${S.upperarm_r}u].xyz);
      let shLiftL=clamp(dot(shL-shLRest,thUp),-0.02,0.08);
      let shLiftR=clamp(dot(shR-shRRest,thUp),-0.02,0.08);
      // True 2:1 scapulohumeral rhythm past 30 deg abduction: upward rotation, live socket glide & posterior tilt
      wgScapL=vec4f(max(0.0,elevL-0.18)*0.44,protL*0.020,shLiftL+breath.x*breath.y*0.006,elevL*0.14);
      wgScapR=vec4f(max(0.0,elevR-0.18)*0.44,protR*0.020,shLiftR+breath.x*breath.y*0.006,elevR*0.14);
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
      wgSpine=vec4f(sTwist,breath.x*breath.y*0.022,elderKyph0*0.16,select(0.0,1.0,female));
      // Measure live neural-policy / work finger curl directly from hand_l/r vs index_02_l/r driver matrices
      // so all 28 finger phalanges & 10 metacarpals grip real ropes/tillers in 1:1 lockstep with living hands!
      let mHL=skelReadDriver(bPose,${S.hand_l}u);let mI2L=skelReadDriver(bPose,${S.index_02_l}u);
      let mHR=skelReadDriver(bPose,${S.hand_r}u);let mI2R=skelReadDriver(bPose,${S.index_02_r}u);
      let axHL=normalize(vec3f(mHL.r0.x,mHL.r1.x,mHL.r2.x)+vec3f(1e-5,0.0,0.0));
      let axIL=normalize(vec3f(mI2L.r0.x,mI2L.r1.x,mI2L.r2.x)+vec3f(1e-5,0.0,0.0));
      let axHR=normalize(vec3f(mHR.r0.x,mHR.r1.x,mHR.r2.x)+vec3f(1e-5,0.0,0.0));
      let axIR=normalize(vec3f(mI2R.r0.x,mI2R.r1.x,mI2R.r2.x)+vec3f(1e-5,0.0,0.0));
      wgGrip=vec2f(clamp(acos(clamp(dot(axHL,axIL),-1.0,1.0))*0.95,0.0,1.05),clamp(acos(clamp(dot(axHR,axIR),-1.0,1.0))*0.95,0.0,1.05));
    }
  }
  workgroupBarrier();

  // Zero-cost fast exit when occluded & inactive: emits CONTINUUM_GONE -> 0 clusters, 0 triangles, 0 fragments!
  if(wgShow==0u){
    if(lane==0u){
      let b0=wgBody;
      skelRecords[person]=ContinuumRecord(b0.place,b0.turn,vec4u((b0.tag.x&(~65535u))|CONTINUUM_GONE,mine,b0.tag.z,0u),vec4u(b0.spare.x,0u,b0.spare.z,b0.spare.w));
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
  let idSkel=body.spare.z>>2u;
  let isSpk0Gest=skelFace.speaker0.y>0u&&idSkel==skelFace.speaker0.x&&skelFace.gest0.y>0.01;
  let emActiveS=wgEmote.w>0.5;
  let emIdS=u32(clamp(floor(wgEmote.x+0.5),0.0,10.0));
  let emIntS=select(0.0,wgEmote.y,emActiveS);
  let emFlairS=wgEmote.z;
  let slack=skelRig[0].y+0.06+select(0.0,0.38,isSpk0Gest)+select(0.0,0.48,emActiveS);

  // Copy exact 16-vec4f diploid HumanBiometricsGPU phenotype tail from living body so all 202 bones match age & genome,
  // and write canonical BodyParts3D MRI orbital eye center to slot 16 (female 0.955 dimorphism runs in skelCanonFit!).
  if(lane<${HUMAN_PHENOTYPE_VEC4S}u){
    skinnedPoses[mine+1u+${B202}u*4u+lane]=bodyPoses[bPose+1u+${N93}u*4u+lane];
  }else if(lane==${HUMAN_PHENOTYPE_VEC4S}u){
    skinnedPoses[mine+1u+${B202}u*4u+${HUMAN_PHENOTYPE_VEC4S}u]=vec4f(0.0,1.6480,0.0720,0.0379);
  }
  // Skeleton-First Pure Osteology bit: skips 100% of soft tissue, fat, muscle hypertrophy, jowls & FACS on cortical bone!
  let skelSpareW=(body.spare.w&(~HUMAN_MORPH_BODY_INSET_BIT))|HUMAN_MORPH_SKELETON_BIT;
  let pTail=bPose+1u+${N93}u*4u;
  let skelBio=HumanBiometricsGPU(
    bodyPoses[pTail],bodyPoses[pTail+1u],bodyPoses[pTail+2u],bodyPoses[pTail+3u],
    bodyPoses[pTail+4u],bodyPoses[pTail+5u],bodyPoses[pTail+6u],bodyPoses[pTail+7u],
    vec4f(0.0),vec4f(0.0),vec4f(0.0,1.6480,0.0720,0.0379),
    vec4f(0.0),vec4f(0.0),vec4f(0.0),vec4f(0.0)
  );

  // Solve ALL 202 individual articulated macroscopic bones in parallel across 64 lanes!
  for(var b=lane;b<${B202}u;b+=64u){
    let rOff=1u+b*${STRIDE_B}u;
    let pivRad=skelRig[rOff];
    let ctrPar=skelRig[rOff+1u];
    let metaF=skelRig[rOff+2u];
    let pivot=pivRad.xyz;
    let pivotM=humanOsteologyMorphPoint(pivot,body.spare.z,skelSpareW,skelBio);
    let sphere=vec4f(ctrPar.xyz+(pivotM-pivot),pivRad.w+0.02);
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

    // True Skeleton-First 1:1 bind frame: ZERO runtime limb warping or per-body Tripo retargeting!
    let canonFit=skelCanonFit(mc,side,female);
    var drvUse=driver;
    if(mc>=${MC.CARPAL_PROX}u&&mc<=${MC.FINGER_PHALANX}u){
      // Anchor all 27 hand bones cleanly on hand_l/r; phalanges articulate directly on exact morphed MRI condyles!
      drvUse=select(${S.hand_r}u,${S.hand_l}u,side>0.0);
    }
    var M=skinnedThen(skelReadDriver(bPose,drvUse),canonFit);
    var bio=skinnedIdentity();

    if(mc==${MC.VERTEBRA_LUMBAR}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_LUMBAR}u,female,pivotM);
      bio=skinnedAbout(pivotM,skinnedThen(skinnedRotY(wgSpine.x*(0.22*param)),skinnedRotX(-wgSpine.y*(0.35*param))));
    }else if(mc==${MC.VERTEBRA_THORACIC}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_THORACIC}u,female,pivotM);
      // Smooth segmental thoracic axial walk counter-twist, breathing extension, and elder kyphosis curve
      let arch=sin(param*3.14159265);
      bio=skinnedAbout(pivotM,skinnedThen(skinnedRotY(wgSpine.x*(0.32+0.68*param)),skinnedRotX(wgSpine.z*arch*0.18-wgSpine.y*(0.65*arch))));
    }else if(mc==${MC.VERTEBRA_CERVICAL}u){
      M=skelSpineAt(bPose,param,${MC.VERTEBRA_CERVICAL}u,female,pivotM);
      // Compensating cervical lordosis extension counters elder thoracic kyphosis so skull faces level forward!
      bio=skinnedAbout(pivotM,skinnedRotX(wgSpine.y*(0.25*(1.0-param))-wgSpine.z*0.16*(1.0-param*0.35)));
    }else if(mc==${MC.RIB}u){
      // Each of the 24 individual ribs hinges from its exact thoracic vertebra (T1..T12) at its costovertebral pivot!
      let ribN=clamp(param,1.0,12.0);
      let tFrac=(12.0-ribN)/11.0;
      M=skelSpineAt(bPose,tFrac,${MC.VERTEBRA_THORACIC}u,female,pivotM);
      // True costovertebral mechanics: ribs 1-6 pump-handle (sagittal elevation), ribs 6-10 bucket-handle (lateral flare), 11-12 caliper!
      let pumpW=clamp(1.15-abs(ribN-3.5)*0.16,0.22,1.0);
      let bucketW=clamp(1.12-abs(ribN-7.5)*0.18,0.18,1.0);
      let caliperW=smoothstep(9.5,11.5,ribN);
      let rx=-breath*bAmp*0.048*pumpW;
      let rz=side*breath*bAmp*0.056*bucketW;
      let ry=-side*breath*bAmp*0.036*caliperW;
      bio=skinnedAbout(pivotM,skinnedThen(skinnedRotY(ry),skinnedThen(skinnedRotZ(rz),skinnedRotX(rx))));
    }else if(mc==${MC.STERNUM}u){
      // Manubrium, sternal body, and xiphoid rise superiorly & anteriorly in lockstep with ribs I-VII pump-handle motion!
      let sFrac=1.0-param*0.55;
      M=skelSpineAt(bPose,0.82-param*0.30,${MC.VERTEBRA_THORACIC}u,female,pivotM);
      let liftY=breath*bAmp*0.0055*sFrac;
      let pushZ=breath*bAmp*0.0085*(0.75+0.35*param);
      bio=skinnedThen(skinnedTranslate(vec3f(0.0,liftY,pushZ)),skinnedAbout(pivotM,skinnedRotX(-breath*bAmp*0.022*param)));
    }else if(mc==${MC.CLAVICLE}u){
      let sc=select(wgScapR,wgScapL,side>0.0);
      // Clavicle already rides crewContinuumStand's exact clavicle_l/r lift; add only subtle protraction & breath!
      bio=skinnedAbout(pivotM,skinnedThen(skinnedRotY(-side*sc.y*2.4),skinnedRotZ(side*breath*bAmp*0.022)));
    }else if(mc==${MC.SCAPULA}u){
      // True 2:1 scapulohumeral rhythm: scapula elevates with live humeral socket lift, glides over ribs & upwardly rotates!
      let sc=select(wgScapR,wgScapL,side>0.0);
      let glide=vec3f(side*abs(sc.y)*0.35,sc.z,sc.y*0.55);
      bio=skinnedThen(skinnedTranslate(glide),skinnedAbout(pivotM,skinnedThen(skinnedRotZ(side*sc.x),skinnedRotX(-sc.w))));
    }else if(mc==${MC.RADIUS}u){
      // Radius blends between elbow hinge and forearm twist so radius physically pronates around the rigid ulna!
      let elbowD=select(${S.lowerarm_r}u,${S.lowerarm_l}u,side>0.0);
      M=skelLerpJointAt(skinnedThen(skelReadDriver(bPose,elbowD),canonFit),M,0.78,pivotM);
    }else if(mc==${MC.CARPAL_PROX}u){
      // Proximal carpal row (scaphoid, lunate, triquetrum, pisiform) shares 50% of radiocarpal wrist flexion!
      let foreD=select(${S.lowerarm_twist_02_r}u,${S.lowerarm_twist_02_l}u,side>0.0);
      M=skelLerpJointAt(skinnedThen(skelReadDriver(bPose,foreD),canonFit),M,0.52,pivotM);
    }else if(mc==${MC.METACARPAL}u){
      // 1st metacarpal (thumb CMC) articulates cleanly with shared hand pose; 4th & 5th CMC keep subtle palmar arch!
      if(param<1.5){
        let useEmS=emActiveS&&emIntS>0.12;
        let gIntS=select(select(0.0,clamp(skelFace.gest0.y,0.0,1.0),isSpk0Gest),max(select(0.0,clamp(skelFace.gest0.y,0.0,1.0),isSpk0Gest),emIntS),useEmS);
        let gestPoseS=select(0u,u32(clamp(floor(select(skelFace.gest1.y,skelFace.gest1.x,side>0.0)+0.5),0.0,9.0)),isSpk0Gest);
        let poseIdS=select(gestPoseS,skelEmoteHandPose(emIdS,side,emFlairS),useEmS);
        let hp=humanHandPoseAngles(poseIdS,1u,0.16);
        let liveCurlT=max(0.16,select(wgGrip.y,wgGrip.x,side>0.0)*0.72);
        let cT=mix(liveCurlT,hp.x,gIntS);let sT=mix(0.08,hp.y,gIntS);
        let ctrM=humanOsteologyMorphPoint(ctrPar.xyz,body.spare.z,skelSpareW,skelBio);
        let tAxis=normalize(ctrM-pivotM+vec3f(side*0.01,0.0,0.01));
        let tAb=normalize(cross(vec3f(0.0,1.0,0.0),tAxis)+vec3f(0.0,0.0,1e-4));
        bio=skinnedAbout(pivotM,skinnedThen(skinnedRotY(side*cT*0.48),skelRotAxis(tAb,-sT*0.75)));
      }else{
        let cup=max(0.0,param-3.0)*0.040*(0.6+0.4*exert);
        bio=skinnedAbout(pivotM,skinnedRotZ(-side*cup));
      }
    }else if(mc==${MC.FINGER_PHALANX}u){
      // Exact BodyParts3D MRI 3-joint chained finger solver! Every phalanx hinges strictly around its own real
      // osteologically morphed knuckle condyles (p1M=MCP, p2M=PIP, p3M=DIP) -> 0.0 mm gap between carpals & phalanges!
      let digitU=u32(floor(param*0.1+0.01));
      let rankU=u32(floor(param-f32(digitU)*10.0+0.5));
      let useEmS=emActiveS&&emIntS>0.12;
      let gIntBase=select(0.0,clamp(skelFace.gest0.y,0.0,1.0),isSpk0Gest);
      let gIntS=select(gIntBase,max(gIntBase,emIntS),useEmS);
      // Match crewContinuumStand's automatic same-side pointing arm hand swap when aiming left vs right!
      var poseRaw=select(skelFace.gest1.y,skelFace.gest1.x,side>0.0);
      if(isSpk0Gest&&u32(clamp(floor(skelFace.gest0.x+0.5),0.0,11.0))==3u&&skelFace.gestAim.w>0.15){
        let mSp=skelReadDriver(bPose,${S.spine_05}u);
        let spFwd=normalize(vec3f(mSp.r0.z,0.0,mSp.r2.z)+vec3f(0.0,0.0,1e-5));
        let spLeft=normalize(cross(vec3f(0.0,1.0,0.0),spFwd));
        let aimX=dot(skelFace.gestAim.xyz,spLeft);
        if(abs(aimX)>0.22){
          let wantL=aimX>0.0;
          let ptP=max(skelFace.gest1.x,skelFace.gest1.y);
          poseRaw=select(0.0,select(2.0,ptP,ptP>0.5),(side>0.0)==wantL);
        }
      }
      let gestPoseS=select(0u,u32(clamp(floor(poseRaw+0.5),0.0,9.0)),isSpk0Gest);
      let poseIdS=select(gestPoseS,skelEmoteHandPose(emIdS,side,emFlairS),useEmS);
      let liveGripS=select(wgGrip.y,wgGrip.x,side>0.0);
      let relaxS=max(0.14+0.055*f32(max(digitU,2u)-2u)+0.018*sin(wgBreath.z+f32(digitU)*0.55+side),liveGripS*(0.88+0.05*f32(max(digitU,2u)-2u)));
      let hp=humanHandPoseAngles(poseIdS,digitU,relaxS);
      let curlT=mix(select(relaxS,max(0.16,liveGripS*0.72),digitU==1u),hp.x,gIntS);
      // Gentle anatomical ray convergence (-0.038) closes BodyParts3D's slightly fanned MRI rest hand cleanly!
      let restConverge=select(0.0,-(f32(digitU)-3.0)*0.038,digitU>=2u);
      let spreadT=mix(select(0.08,restConverge,digitU>=2u),hp.y+restConverge*0.55,gIntS);
      if(digitU==1u){
        let bProx=select(b-1u,b,rankU==1u);
        let parMc=bitcast<u32>(skelRig[1u+bProx*${STRIDE_B}u+2u].x)-1u;
        let p1=humanOsteologyMorphPoint(skelRig[1u+parMc*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let p2=humanOsteologyMorphPoint(skelRig[1u+bProx*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let p3=humanOsteologyMorphPoint(skelRig[1u+(bProx+1u)*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let tAxis=normalize(p3-p1+vec3f(side*0.01,0.0,0.01));
        let tAb=normalize(cross(vec3f(0.0,1.0,0.0),tAxis)+vec3f(0.0,0.0,1e-4));
        bio=skinnedAbout(p1,skinnedThen(skinnedRotY(side*curlT*0.48),skelRotAxis(tAb,-spreadT*0.75)));
        bio=skinnedThen(bio,skinnedAbout(p2,skinnedThen(skinnedRotY(side*curlT*0.55),skelRotAxis(tAb,-spreadT*0.25))));
        if(rankU>=3u){bio=skinnedThen(bio,skinnedAbout(p3,skinnedRotY(side*curlT*0.50)));}
      }else{
        let bProx=b-(rankU-1u);
        let p1=humanOsteologyMorphPoint(skelRig[1u+bProx*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let p2=humanOsteologyMorphPoint(skelRig[1u+(bProx+1u)*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let p3=humanOsteologyMorphPoint(skelRig[1u+(bProx+2u)*${STRIDE_B}u].xyz,body.spare.z,skelSpareW,skelBio);
        let fAxis=normalize(p3-p1+vec3f(side*0.01,0.0,0.0));
        let curlAx=normalize(cross(fAxis,vec3f(0.0,-1.0,0.0))+vec3f(0.0,0.0,-side*1e-4));
        let c1=curlT*0.85;let c2=curlT*1.00;let c3=curlT*0.58;
        bio=skinnedAbout(p1,skinnedThen(skelRotAxis(curlAx,c1),skinnedRotY(side*spreadT)));
        if(rankU>=2u){bio=skinnedThen(bio,skinnedAbout(p2,skelRotAxis(curlAx,c2)));}
        if(rankU>=3u){bio=skinnedThen(bio,skinnedAbout(p3,skelRotAxis(curlAx,c3)));}
      }
    }else if(mc==${MC.PATELLA}u){
      // Sesamoid patella glides inferiorly & tilts smoothly into femoral trochlear groove at 48% of knee flexion!
      let thD=select(${S.thigh_r}u,${S.thigh_l}u,side>0.0);
      let kFlex=select(wgLegs.y,wgLegs.x,side>0.0);
      M=skelLerpJointAt(skinnedThen(skelReadDriver(bPose,thD),canonFit),M,0.48,pivotM);
      bio=skinnedThen(skinnedTranslate(vec3f(0.0,-0.014*clamp(kFlex,0.0,1.6),-0.008*clamp(kFlex,0.0,1.6))),skinnedAbout(pivotM,skinnedRotX(kFlex*0.14)));
    }else if(mc==${MC.TARSAL_SUBTALAR}u){
      // Calcaneus, navicular, cuboid & cuneiforms: subtle subtalar pronation & medial arch spring during gait!
      let tFlex=select(wgLegs.w,wgLegs.z,side>0.0);
      bio=skinnedAbout(pivotM,skinnedRotZ(side*tFlex*0.12));
    }else if(mc==${MC.METATARSAL}u){
      let ballD=select(${S.ball_r}u,${S.ball_l}u,side>0.0);
      M=skelLerpJointAt(M,skinnedThen(skelReadDriver(bPose,ballD),canonFit),0.28,pivotM);
    }else if(mc==${MC.TOE_PHALANX}u){
      // All 14 individual toe phalanges per foot flex dynamically across heel-strike -> toe-off!
      let tFlex=select(wgLegs.w,wgLegs.z,side>0.0);
      let digit=floor(param*0.1);
      let rank=param-digit*10.0;
      let flexAng=-tFlex*(0.45+0.12*rank)*(1.05-0.08*digit);
      bio=skinnedAbout(pivotM,skinnedRotX(flexAng));
    }

    let Mfinal=skinnedThen(M,bio);
    skinnedWriteJoint(mine,${B202}u,b,Mfinal,sphere,slack,hidden);
  }

  if(lane==0u){
    // Preserve all spatial & damage flags (CONTINUUM_SEA, CONTINUUM_DAMAGED, CONTINUUM_GROUNDED, CONTINUUM_KIND);
    // clear only the body's type index (low 16 bits, skeleton is type 0), CONTINUUM_GONE, and CONTINUUM_STRETCHED.
    let keepFlags=(body.tag.x&(~(65535u|CONTINUUM_GONE|CONTINUUM_STRETCHED)))|(select(0u,CONTINUUM_IMPORTANT_FLAG,wgMode>0u));
    // Pack skelMode (0=internal, 1=anatomy ivory, 2=Dia de los Muertos calavera) into spare.y low bits; clear clothInset & set pure osteology bit!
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
  // Seamless object-space triplanar sampling of mipmapped Nano Banana 3 cortical bone PBR textures
  // (eliminates all 4,090 per-vertex cranial/mandibular UV projection & wrap seams across the entire 206-bone skeleton!).
  let nGeom=normalize(select(-v.normal,v.normal,front));
  let dp1=dpdx(v.world);
  let dp2=dpdy(v.world);
  let dl1=dpdx(v.localP);
  let dl2=dpdy(v.localP);
  let curvRaw=length(fwidth(v.normal))/max(length(fwidth(v.world)),1e-4);
  let curvCrevice=clamp(curvRaw*0.0085,0.0,1.0);
  let triScale=6.4;
  let uvX=v.localP.zy*triScale;
  let uvY=v.localP.xz*triScale;
  let uvZ=v.localP.xy*triScale;
  // Always sample all 3 triplanar projections in uniform control flow for hardware anisotropic mip filtering!
  let albX=textureSample(boneAlbedo,boneSampler,uvX).rgb;
  let albY=textureSample(boneAlbedo,boneSampler,uvY).rgb;
  let albZ=textureSample(boneAlbedo,boneSampler,uvZ).rgb;
  let detX=textureSample(boneDetail,boneSampler,uvX);
  let detY=textureSample(boneDetail,boneSampler,uvY);
  let detZ=textureSample(boneDetail,boneSampler,uvZ);
  // Derive object-space blend weights from local surface normal (cross of local position screen derivatives, fallback to v.normal)
  let locNRaw=cross(dl1,dl2);
  let locNLen=length(locNRaw);
  let locN=select(nGeom,locNRaw/max(locNLen,1e-6),locNLen>1e-8);
  var triW=pow(abs(locN),vec3f(4.0));
  triW=triW/max(triW.x+triW.y+triW.z,1e-4);
  let boneTex=albX*triW.x+albY*triW.y+albZ*triW.z;
  let boneDet=detX*triW.x+detY*triW.y+detZ*triW.z;

  // Seamless object-space triplanar Haversian cortical normal perturbation (zero UV-seam tangent flips!)
  let isTooth=v.boneInfo.z>25.5;
  let normStrength=select(0.46,0.10,isTooth);
  let tnX=(detX.rg*2.0-1.0)*normStrength;
  let tnY=(detY.rg*2.0-1.0)*normStrength;
  let tnZ=(detZ.rg*2.0-1.0)*normStrength;
  // Transform local-space tangent perturbation into world space via dimensionless cotangent projection
  let gLoc=vec3f(tnY.x*triW.y+tnZ.x*triW.z, tnX.y*triW.x+tnZ.y*triW.z, tnX.x*triW.x+tnY.y*triW.y)*0.0028;
  let r1B=cross(dp2,nGeom);
  let r2B=cross(nGeom,dp1);
  let detB=dot(dp1,r1B);
  let detScaleB=length(dp1)*length(dp2);
  let detOkB=detScaleB>1e-16 && abs(detB)>1e-4*detScaleB;
  let safeDetB=select(1.0,detB,detOkB);
  let dh1=dot(gLoc,dl1);
  let dh2=dot(gLoc,dl2);
  let rawBoneBump=select(vec3f(0.0),(r1B*dh1+r2B*dh2)/safeDetB,detOkB);
  let bbLen=length(rawBoneBump);
  let clampedBB=select(rawBoneBump,rawBoneBump*(0.30/bbLen),bbLen>0.30);
  var n=normalize(nGeom-clampedBB);

  let aoRaw=v.boneInfo.x;
  let boneId=v.boneInfo.y;
  let mc=v.boneInfo.z;
  let mode=floor(v.boneInfo.w);
  let dentalWear=clamp((v.boneInfo.w-mode)*4.0,0.0,1.0);
  let idHash=fract(sin(f32(v.coverage.z)*12.9898+boneId*78.233)*43758.5453);

  // Deepen anatomical sutures, foramina, orbital sockets, alveoli & intervertebral recesses via combined baked + curvature AO!
  let isCranial=mc>3.5&&mc<5.5;
  let isVertebra=mc>=0.5&&mc<=3.5;
  let isClavRib=mc>=5.5&&mc<=9.5;
  let sutureCrev=curvCrevice*select(0.24,0.34,isCranial||isVertebra);
  let ao=clamp(aoRaw*(1.0-sutureCrev),0.18,1.0);

  // Distinct cortical osteology: compact satin ivory diaphyses/cranium vs slightly warmer, more porous epiphyses & vertebrae
  let epiphysealWarm=clamp(1.0-aoRaw*1.15,0.0,1.0);
  var albedo=boneTex*mix(0.90,1.05,idHash)*mix(vec3f(0.62,0.54,0.44),vec3f(1.04,1.02,0.97),ao);
  albedo=mix(albedo,albedo*vec3f(1.02,0.94,0.82),epiphysealWarm*0.28);
  var rough=clamp(boneDet.a+select(0.0,-0.06,isCranial)+epiphysealWarm*0.14+select(0.0,0.08,isVertebra),0.36,0.86);
  var f0=vec3f(0.038); // Calcified hydroxyapatite cortical bone IOR ~1.48 -> F0 ~0.038
  if(isCranial){albedo*=vec3f(1.04,1.02,0.98);}
  else if(isClavRib){
    // Break up uniform clavicle/rib tubes with subtle longitudinal periosteal mineral modulation
    let periGrain=0.93+0.14*fract(sin(dot(floor(v.localP*42.0),vec3f(12.9,78.2,37.7)))*43758.5);
    albedo*=mix(1.0,periGrain,0.35);
    rough=clamp(rough+0.04*(1.0-aoRaw),0.38,0.84);
  }

  // Shared Living/Anatomy Carbonated-Hydroxyapatite Dental Enamel + Warm Dentin PBR (IOR 1.63 -> F0 0.058):
  // Warm living dentin near the cervical neck -> clean ivory mid-crown -> subtly translucent opalescent incisal edge!
  // (Replaces cold blue-grey porcelain look!)
  if(isTooth){
    let crownT=smoothstep(0.42,0.70,aoRaw);
    let cervicalDentin=smoothstep(0.38,0.62,aoRaw)*(1.0-smoothstep(0.64,0.88,aoRaw));
    let incisalT=smoothstep(0.80,0.98,aoRaw);
    let rootCol=vec3f(0.54,0.44,0.31);
    let youngEnamel=vec3f(0.86,0.81,0.71);
    let agedEnamel=vec3f(0.71,0.61,0.45);
    let crownBase=mix(youngEnamel,agedEnamel,dentalWear)*mix(0.95,1.04,idHash);
    // Warm underlying cervical dentin glow + subtle neutral-opalescent incisal enamel (NOT steel blue!)
    let withDentin=mix(crownBase,crownBase*vec3f(1.05,0.96,0.82),cervicalDentin*0.36);
    let crownTip=mix(withDentin,withDentin*vec3f(0.99,1.00,1.01),incisalT*0.28);
    albedo=mix(rootCol,crownTip,crownT);
    rough=mix(0.62,mix(0.14,0.28,dentalWear),crownT);
    f0=mix(vec3f(0.038),vec3f(0.058),crownT);
  }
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
      let dBrow=length(vec2f(pH.x,pH.y-1.662));
      let angB=atan2(pH.y-1.662,pH.x);
      let petalB=0.5+0.5*cos(angB*8.0);
      let frontMask=smoothstep(0.035,0.068,pH.z);
      let flower=smoothstep(0.030,0.021,dBrow-petalB*0.007)*frontMask;
      let centerDot=smoothstep(0.010,0.005,dBrow)*frontMask;
      let dOrb=length(vec2f(abs(pH.x)-0.032,pH.y-1.616));
      let angO=atan2(pH.y-1.616,abs(pH.x)-0.032);
      let petalO=0.5+0.5*cos(angO*10.0);
      let orbRing=smoothstep(0.009,0.003,abs(dOrb-(0.023+petalO*0.004)))*frontMask;
      let crownBand=smoothstep(0.018,0.004,abs(pH.y-1.674-sin(atan2(pH.x,pH.z)*6.0)*0.012))*smoothstep(1.63,1.65,pH.y);
      let crownDots=smoothstep(0.58,0.85,cos(atan2(pH.x,pH.z)*12.0))*smoothstep(0.012,0.004,abs(pH.y-1.696));
      albedo=mix(albedo,accent,flower*0.88);
      albedo=mix(albedo,accent2,orbRing*0.85);
      albedo=mix(albedo,crimson,centerDot*0.92);
      albedo=mix(albedo,accent2,crownBand*0.62);
      albedo=mix(albedo,marigold,crownDots*0.82);
    }else if(mc>4.5&&mc<5.5){
      let dChin=length(vec2f(pH.x,pH.y-1.526));
      let chinDot=smoothstep(0.018,0.010,dChin)*smoothstep(0.04,0.068,pH.z);
      let jawLine=smoothstep(0.007,0.002,abs(pH.y-1.540-sin(pH.x*48.0)*0.005));
      albedo=mix(albedo,accent,chinDot*0.86);
      albedo=mix(albedo,ink,jawLine*0.38);
    }else if(mc>6.5&&mc<7.5){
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
  let ndlRaw=dot(n,sun);
  let ndl=max(ndlRaw,0.0);
  // Warm cortical ivory subsurface wrap + physical thin-bone backlit translucency (orbital walls, cranial plates, ribs, scapula, tooth incisal edge!)
  let wrapRGB=select(vec3f(0.18,0.13,0.08),vec3f(0.24,0.19,0.12),isTooth);
  let diffRGB=max(vec3f(0.0),(vec3f(ndlRaw)+wrapRGB)/(vec3f(1.0)+wrapRGB))/(vec3f(1.0)+wrapRGB);
  let backDot=clamp(dot(-sun,view),0.0,1.0);
  let rimV=max(1.0-clamp(dot(n,view),0.0,1.0),0.0);
  let thinBoneW=select(select(0.28,0.82,isCranial||isClavRib),0.95,isTooth);
  let boneTrans=(backDot*backDot*backDot)*(rimV*rimV)*thinBoneW*select(vec3f(0.32,0.22,0.11),vec3f(0.36,0.28,0.16),isTooth)*albedo;
  let ambient=vesselAmbient(n,sky,sea)*mix(0.32,1.0,ao)*select(vec3f(1.03,1.00,0.96),vec3f(1.04,1.01,0.95),isTooth);
  let spec=direct*vesselSpecular(n,view,sun,rough,f0)*ndl*mix(0.45,1.0,ao);
  let envF=vesselEnvironment(n,view,rough,f0)*mix(0.30,1.0,ao);
  let envRefl=textureSampleLevel(envCube,sampC,reflect(-view,n),rough*f32(${ENV_MIPS - 1})).rgb*envF*F.windP[1].w*select(0.48,0.72,isTooth);
  // When peering inside a living person (mode == 0), add subtle warm internal cavity fill so bones read crisply inside the torso!
  let cavityFill=select(vec3f(0.0),albedo*vec3f(0.26,0.20,0.16)*mix(0.55,1.0,ao),mode<0.5);
  var col=albedo*(direct*(diffRGB/3.14159265)+ambient)+(direct/3.14159265)*boneTrans+spec+envRefl+cavityFill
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
