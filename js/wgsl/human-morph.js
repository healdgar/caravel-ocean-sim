// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shared GPU anatomical biometrics, osteological proportioning, child allometry, and real-time FACS facial
// musculature deformation field (AGENTS.md rules 1-3).
// Evaluated identically on every person's body skin, 3D strand hair/beards, and 3D over-garments using the
// 16-vec4f evaluated phenotype block written into continuumPoses by crewContinuumStand (zero extra storage buffers!).
// Falls back cleanly to identity-hashed biometrics when HUMAN_GENOME_PHENO_BIT (spare.w bit 18) is unset.

// Bit layout of ContinuumRecord.spare.zw for humans (animals/horses leave spare.z == 0u and skip in 1 branch):
//   spare.z: ((identity & 0x3fffffffu) << 2u) | (select(0u, 2u, female)) | 1u
//   spare.w: childByte | (elderByte << 8u) | (isRider << 16u) | (bodyInset << 17u) | (hasGenomePheno << 18u)
export const HUMAN_MORPH_WGSL = /* wgsl */`
fn humanMorphHash(v:u32)->u32 {
  var h=v*0x9e3779b1u+0x85ebca6bu;
  h=(h^(h>>15u))*0x2c1b3c6du;
  return h^(h>>13u);
}

// Uniform in [0, 1) from (seed, channel).
fn humanMorphU01(seed:u32,ch:u32)->f32 {
  return f32(humanMorphHash(seed*97u+ch*0x27d4eb2du+17u)&0xffffffu)*(1.0/16777216.0);
}

// Zero-mean Irwin-Hall bell-curve sample in [-1, 1] (clustered smoothly near 0, rare tails).
fn humanMorphBell(seed:u32,ch:u32)->f32 {
  let a=humanMorphU01(seed,ch*3u);
  let b=humanMorphU01(seed,ch*3u+1u);
  let c=humanMorphU01(seed,ch*3u+2u);
  return (a+b+c)*0.6666667-1.0;
}

// C2 quintic smoothstep for seam-free anatomical transitions.
fn humanMorphS5(a:f32,b:f32,x:f32)->f32 {
  let t=clamp((x-a)/max(b-a,1e-5),0.0,1.0);
  return t*t*t*(t*(t*6.0-15.0)+10.0);
}

// Continuous adult aging progression [0..1] stored in elderByte (bits 8..15 of spare.w):
//   age <= 34      -> 0.00 (young adult: preserves childness==0 && elderness==0 guard)
//   34 < age <= 53 -> (0.00..0.24] (middle-age ramp: strictly < 0.25 so elder threshold > 0.25 stays exact!)
//   53 < age <= 84 -> (0.24..1.00] (elder morphogenesis through age 84+)
fn humanAgeToElderness(age:f32)->f32 {
  if(age<=34.0){return 0.0;}
  if(age<=53.0){return clamp((age-34.0)*(0.24/19.0),0.0,0.24);}
  return 0.24+clamp((age-53.0)*(0.76/31.0),0.0,0.76);
}
fn humanAgeFromElderness(el:f32)->f32 {
  if(el<=0.002){return 24.0;}
  if(el<=0.24){return mix(34.0,53.0,el*(1.0/0.24));}
  return mix(53.0,84.0,clamp((el-0.24)*(1.0/0.76),0.0,1.0));
}

// Reconstruct approximate physiological dental age (years) from spare.w (childByte | elderByte<<8).
fn humanDentalAge(spareW:u32)->f32 {
  let ch=f32(spareW&255u)*(1.0/255.0);
  let el=f32((spareW>>8u)&255u)*(1.0/255.0);
  if(ch>0.01){return mix(16.0,6.0,ch);}
  return humanAgeFromElderness(el);
}

// Shared deterministic 1550s dentition health & eruption rule evaluated identically on BOTH living mouths and 206-bone skulls:
//   rank: 1=central incisor, 2=lateral incisor, 3=canine, 4=1st premolar, 5=2nd premolar, 6=1st molar, 7=2nd molar.
//   Returns true when that individual tooth is missing (unerupted 2nd molar in children, shed baby incisor at ages 6-8,
//   or realistic 1550s age/scurvy dental attrition on older sailors & elders) — TBDR-safe vertex/joint hide!
fn humanToothMissing(identity:u32,ageYears:f32,isUpper:bool,isLeft:bool,rank:u32)->bool {
  let qSlot=(select(0u,14u,!isUpper))+(select(0u,7u,isLeft))+clamp(rank,1u,7u);
  let u=humanMorphU01(identity,700u+qSlot);
  // Children (< 12 yrs): 2nd permanent molars haven't erupted yet; ~35% of ages 6-8.5 have 1 shed front baby incisor!
  if(ageYears<11.8&&rank==7u){return true;}
  if(ageYears>=6.0&&ageYears<=8.8&&isUpper&&rank<=2u){
    let shedSeed=humanMorphU01(identity,741u);
    let pickSlot=1u+(humanMorphHash(identity*13u+7u)&3u);
    let myFront=(select(0u,2u,isLeft))+rank;
    if(shedSeed<0.36&&myFront==pickSlot){return true;}
  }
  // Young adults (12..32): healthy complete permanent dentition (very rare ~1.5% lost molar)
  let wearAge=clamp((ageYears-30.0)/44.0,0.0,1.0);
  if(wearAge<=0.001){return false;}
  // 1550s sailors & elders: posterior molars/premolars wear & fall first; occasional lateral/premolar gap in older salts!
  let scurvyBias=0.65+0.70*humanMorphU01(identity,742u);
  let archRisk=select(select(0.08,0.16,rank==2u||rank==3u),select(0.24,0.34,rank>=6u),rank>=4u);
  let prob=wearAge*wearAge*archRisk*scurvyBias;
  return u<prob;
}

// Age & 1550s lifestyle enamel attrition factor in [0..1] (0 = bright youthful enamel, 1 = weathered amber 1550s elder).
fn humanDentalWear(identity:u32,ageYears:f32)->f32 {
  let base=clamp((ageYears-16.0)/56.0,0.0,1.0);
  let jitter=(humanMorphU01(identity,743u)-0.5)*0.22;
  return clamp(base*0.85+jitter+0.08,0.0,1.0);
}

// Deterministic life stage from stable person identity:
//   x = base uniform scale, y = childness [0..1], z = elderness [0..1], w = ageYears
fn humanLifeStage(identity:u32,allowChildren:bool,isRider:bool)->vec4f {
  let rStage=humanMorphU01(identity,101u);
  let rSub=humanMorphU01(identity,102u);
  let rHeight=humanMorphBell(identity,103u);
  if(allowChildren&&!isRider){
    if(rStage<0.18){
      let age=6.0+rSub*6.5;
      let t=(age-6.0)/6.5;
      let scale=clamp(mix(0.64,0.82,t)+rHeight*0.025,0.61,0.85);
      let childness=clamp((15.5-age)/9.5,0.0,1.0);
      return vec4f(scale,childness,0.0,age);
    }
    if(rStage<0.30){
      let age=12.5+rSub*4.5;
      let t=(age-12.5)/4.5;
      let scale=clamp(mix(0.85,0.95,t)+rHeight*0.025,0.83,0.97);
      let childness=clamp((16.5-age)/10.0,0.0,0.32);
      return vec4f(scale,childness,0.0,age);
    }
    if(rStage>0.85){
      let age=54.0+rSub*21.0;
      let elderness=humanAgeToElderness(age);
      let el53=humanMorphS5(53.0,84.0,age);
      let scale=clamp(0.99-0.028*el53+rHeight*0.055,0.90,1.05);
      return vec4f(scale,0.0,elderness,age);
    }
    let age=18.0+rSub*35.0;
    let elderness=humanAgeToElderness(age);
    let scale=clamp(1.00+rHeight*0.068,0.92,1.09);
    return vec4f(scale,0.0,elderness,age);
  }
  if(rStage<0.10&&!isRider){
    let age=15.0+rSub*3.0;
    let scale=clamp(0.90+rSub*0.04+rHeight*0.02,0.88,0.96);
    return vec4f(scale,clamp((17.0-age)/12.0,0.0,0.16),0.0,age);
  }
  if(rStage>0.86){
    let age=53.0+rSub*15.0;
    let elderness=humanAgeToElderness(age);
    let el53=humanMorphS5(53.0,84.0,age);
    let scale=clamp(0.99-0.020*el53+rHeight*0.055,0.92,1.06);
    return vec4f(scale,0.0,elderness,age);
  }
  let age=19.0+rSub*33.0;
  let elderness=humanAgeToElderness(age);
  let scale=clamp(1.00+rHeight*0.065,0.93,1.08);
  return vec4f(scale,0.0,elderness,age);
}

fn humanLifeStageFromAge(ageYears:u32,identity:u32,allowChildren:bool,isRider:bool)->vec4f {
  if(ageYears==0u){return humanLifeStage(identity,allowChildren,isRider);}
  let rHeight=humanMorphBell(identity,103u);
  let age=f32(ageYears);
  if(age<12.5&&!isRider){
    let t=clamp((age-4.0)/8.5,0.0,1.0);
    let scale=clamp(mix(0.56,0.83,t)+rHeight*0.022,0.54,0.85);
    let childness=clamp((15.0-age)/9.0,0.0,1.0);
    return vec4f(scale,childness,0.0,age);
  }
  if(age<17.5&&!isRider){
    let t=clamp((age-12.5)/5.0,0.0,1.0);
    let scale=clamp(mix(0.84,0.96,t)+rHeight*0.025,0.82,0.98);
    let childness=clamp((16.5-age)/10.0,0.0,0.28);
    return vec4f(scale,childness,0.0,age);
  }
  let elderness=humanAgeToElderness(age);
  let el53=humanMorphS5(53.0,84.0,age);
  let scale=clamp(1.00-0.032*el53+rHeight*0.052,0.90,1.07);
  return vec4f(scale,0.0,elderness,age);
}

fn humanMorphPackZ(identity:u32,female:bool)->u32 {
  return ((identity&0x3fffffffu)<<2u)|select(0u,2u,female)|1u;
}
fn humanMorphPackW(childness:f32,elderness:f32,isRider:bool)->u32 {
  let cb=u32(clamp(round(childness*255.0),0.0,255.0));
  let eb=u32(clamp(round(elderness*255.0),0.0,255.0));
  return cb|(eb<<8u)|select(0u,1u<<16u,isRider);
}
const HUMAN_MORPH_BODY_INSET_BIT:u32=1u<<17u;
const HUMAN_MORPH_PHENO_TAIL_BIT:u32=1u<<18u;
const HUMAN_MORPH_HAIR_STRAND_BIT:u32=1u<<19u;
const HUMAN_MORPH_SKELETON_BIT:u32=1u<<20u;

// Smooth watertight inward clearance inset strictly under upper/lower garment coverage on clothed body meshes.
fn humanBodyUnderClothInset(p:vec3f,n:vec3f,spareZ:u32,spareW:u32)->vec3f {
  if((spareW&HUMAN_MORPH_BODY_INSET_BIT)==0u){return p;}
  let female=(spareZ&2u)!=0u;
  let shY=select(1.419,1.385,female);
  let backBias=1.0-humanMorphS5(0.05,0.35,n.z);
  let topCut=shY+mix(-0.04,0.035,backBias);
  let trunkY=humanMorphS5(0.44,0.56,p.y)*(1.0-humanMorphS5(topCut-0.04,topCut+0.03,p.y));
  let armX=1.0-humanMorphS5(0.24,0.34,abs(p.x));
  let trunkInset=select(0.024,0.028,female)*trunkY*armX;
  let calfMask=humanMorphS5(0.085,0.13,p.y)*(1.0-humanMorphS5(0.50,0.62,p.y))*(1.0-humanMorphS5(0.26,0.34,abs(p.x)));
  let calfInset=select(0.015,0.024,female)*calfMask;
  let armMaskY=humanMorphS5(1.12,1.24,p.y)*(1.0-humanMorphS5(shY+0.06,shY+0.13,p.y));
  let armMaskX=humanMorphS5(0.16,0.23,abs(p.x))*(1.0-humanMorphS5(0.45,0.52,abs(p.x)));
  let armInset=0.015*armMaskX*armMaskY;
  let insetAmt=max(trunkInset,max(calfInset,armInset));
  if(insetAmt<0.0002){return p;}
  return p-n*insetAmt;
}

// Compact evaluated genomic biometrics + live FACS facial musculature activations + per-body measured rest-space
// eye center anchor (faceRef = vec4f(faceX, eyeY, eyeZ, ipdHalf)) read from continuumPoses tail.
struct HumanBiometricsGPU {
  p0:vec4f,      // statureScale, limbRatio, brachialIdx, cruralIdx
  p1:vec4f,      // claviculaW, thoracicD, pelvisW, robusticity
  p2:vec4f,      // cervicalLen, acralScale, muscleMass, adiposity
  p3:vec4f,      // gynoidAndroid, buccalFat, cephalicIdx, faceHeight
  p4:vec4f,      // frontalBoss, browRidge, eyeSpacing, palpebralH
  p5:vec4f,      // canthalEpicanth, noseBridgeH, noseDorsum, noseTipProj
  p6:vec4f,      // noseAlaeW, zygomaProm, maxillaProg, mandibleW
  p7:vec4f,      // chinProj, lipFullness, earScale, muscleTone
  auA:vec4f,     // frontalis, corrugator, orbicularisOculi, levatorLabii
  auB:vec4f,     // zygomaticusMajor, orbicularisOrisPuck, depressorAnguli, masseterMentalis
  faceRef:vec4f, // measured body rest-space (faceX, eyeY, eyeZ, ipdHalf); w<=0 falls back to sailor/villager ref
  m0:vec4f,      // live MRI muscle activation L upper: deltoid, biceps/brachialis, triceps, brachioradialis/forearm
  m1:vec4f,      // live MRI muscle activation R upper: deltoid, biceps/brachialis, triceps, brachioradialis/forearm
  m2:vec4f,      // live MRI muscle activation trunk/neck: pectoralis, rectus/obliques, traps/lats, signed SCM yaw
  m3:vec4f,      // live MRI muscle activation lower: quadL, quadR, calf/tibialisL, calf/tibialisR
};

// Fallback identity-derived biometrics when a legacy batch did not populate continuumPoses' phenotype tail.
fn humanBiometricsFallback(spareZ:u32,spareW:u32)->HumanBiometricsGPU {
  let seed=spareZ>>2u;
  let female=(spareZ&2u)!=0u;
  let childness=f32(spareW&255u)*(1.0/255.0);
  let cf=1.0-0.65*childness;
  var bio:HumanBiometricsGPU;
  bio.p0=vec4f(1.0,tanh(0.8*humanMorphBell(seed,21u))*cf,tanh(0.8*humanMorphBell(seed,22u))*cf,tanh(0.8*humanMorphBell(seed,23u))*cf);
  bio.p1=vec4f(tanh(1.0*humanMorphBell(seed,2u))*cf,tanh(0.9*humanMorphBell(seed,24u))*cf,tanh(1.0*humanMorphBell(seed,3u))*cf,tanh(0.9*humanMorphBell(seed,1u))*cf);
  bio.p2=vec4f(tanh(0.8*humanMorphBell(seed,25u))*cf,tanh(0.7*humanMorphBell(seed,26u))*cf,tanh(1.0*humanMorphBell(seed,1u))*cf,tanh(1.0*humanMorphBell(seed,4u))*cf);
  bio.p3=vec4f(tanh(0.9*humanMorphBell(seed,5u))*cf,tanh(0.8*humanMorphBell(seed,27u))*cf,tanh(1.0*humanMorphBell(seed,11u))*cf,tanh(1.0*humanMorphBell(seed,12u))*cf);
  bio.p4=vec4f(tanh(0.9*humanMorphBell(seed,17u))*cf,tanh(0.9*humanMorphBell(seed,17u))*cf,tanh(0.7*humanMorphBell(seed,28u))*cf,tanh(0.7*humanMorphBell(seed,29u))*cf);
  bio.p5=vec4f(0.0,tanh(0.9*humanMorphBell(seed,16u))*cf,tanh(0.8*humanMorphBell(seed,30u))*cf,tanh(0.9*humanMorphBell(seed,16u))*cf);
  bio.p6=vec4f(tanh(0.9*humanMorphBell(seed,17u))*cf,tanh(1.0*humanMorphBell(seed,13u))*cf,tanh(0.8*humanMorphBell(seed,31u))*cf,tanh(1.0*humanMorphBell(seed,14u))*cf);
  bio.p7=vec4f(tanh(1.0*humanMorphBell(seed,15u))*cf,tanh(0.8*humanMorphBell(seed,32u))*cf,tanh(0.7*humanMorphBell(seed,33u))*cf,0.85);
  bio.auA=vec4f(0.0);
  bio.auB=vec4f(0.0);
  bio.faceRef=select(vec4f(-0.0074,1.6477,0.1204,0.0379),vec4f(-0.0037,1.5867,0.0528,0.0330),female);
  bio.m0=vec4f(0.0);
  bio.m1=vec4f(0.0);
  bio.m2=vec4f(0.0);
  bio.m3=vec4f(0.0);
  return bio;
}

// Layer 1 — Pure Rigid Osteology (Skeleton-First Bone Architecture, AGENTS.md rules 1-3):
// Runs identically on BOTH the 206-bone cortical skeleton (HUMAN_MORPH_SKELETON_BIT set) AND every living body's
// outer skin, hair, eyelashes, eyebrows, and garments — AND directly computes every joint's true morphed rotation
// pivot in crewContinuumStand & humanSkeleton206Stand (one single source of truth, zero soft-tissue bleed onto bones!).
fn humanOsteologyMorphPoint(p:vec3f,spareZ:u32,spareW:u32,bio:HumanBiometricsGPU)->vec3f {
  if((spareZ&1u)==0u){return p;}
  let isSkel=(spareW&HUMAN_MORPH_SKELETON_BIT)!=0u;
  // Skeleton vertices sit in canonical BodyParts3D male MRI rest space before skelCanonFit applies female 0.955 dimorphism.
  let female=((spareZ&2u)!=0u)&&(!isSkel);
  let childness=f32(spareW&255u)*(1.0/255.0);
  let elderness=f32((spareW>>8u)&255u)*(1.0/255.0);
  let cCurve=select(0.0,pow(childness,0.84),childness>0.001);
  let approxAge=select(humanAgeFromElderness(elderness),mix(16.0,6.0,childness),childness>0.01);
  let elderCurve=humanMorphS5(50.0,82.0,approxAge)*(1.0-cCurve);

  // Per-body measured rest-space orbital eye center (canonical MRI ref for 206-bone skeleton; measured body ref for skin).
  let defRef=select(vec4f(0.0,1.6480,0.0720,0.0379),vec4f(0.0,1.5738,0.0688,0.0330),female);
  let fRef=select(select(defRef,bio.faceRef,bio.faceRef.w>0.01),vec4f(0.0,1.6480,0.0720,0.0379),isSkel);
  let ec=fRef.xyz;
  let ipdHalf=clamp(fRef.w,0.026,0.044);

  let pelvisY=select(0.960,0.962,female);
  let shY=select(1.419,1.375,female);
  let neckY=ec.y-0.170;
  let spineZ=ec.z-0.145;
  let headCenter=ec+vec3f(0.0,-0.005,-0.085);

  let limbRatio=bio.p0.y;
  let brachialIdx=bio.p0.z;
  let cruralIdx=bio.p0.w;
  let clavW=bio.p1.x;
  let thorD=bio.p1.y;
  let pelvW=bio.p1.z;
  let robust=bio.p1.w;
  let cervLen=bio.p2.x;
  let acral=bio.p2.y;

  let cF=1.0-0.68*cCurve;
  let cFace=1.0-0.80*cCurve;
  var q=p;

  // --- Stage 1A: Postcranial Skeletal Girdles, Cortical Robusticity & Limb Proportions ---
  let footLock=humanMorphS5(0.06,0.18,p.y);
  let armMask=1.0-humanMorphS5(0.18,0.34,abs(p.x));
  let belowNeck=1.0-humanMorphS5(neckY-0.04,neckY+0.05,p.y);
  let torsoMask=humanMorphS5(0.68,0.88,p.y)*belowNeck*armMask;
  let shU=(p.y-shY)/0.13;
  let chestU=(p.y-(shY-0.12))/0.15;
  let hipU=(p.y-(pelvisY-0.06))/0.16;
  let shBand=exp(-(shU*shU))*belowNeck*armMask;
  let chestBand=exp(-(chestU*chestU))*belowNeck*armMask;
  let hipBand=exp(-(hipU*hipU))*armMask;
  let legBand=humanMorphS5(0.14,0.35,p.y)*(1.0-humanMorphS5(0.76,0.92,p.y));
  let relZ=p.z-spineZ;

  // Pure osteological breadth & depth: clavicula, costae, os coxae, cortical shaft robusticity, prepubertal narrowing
  let boneXZ=((robust*0.024)*cF-0.115*cCurve-0.016*elderCurve)*torsoMask
    +((robust*0.022)*cF-0.075*cCurve-0.020*elderCurve)*legBand;
  let shX=(clavW*0.095*cF-0.195*cCurve-0.032*elderCurve)*shBand;
  let hipXZ=(pelvW*0.086*cF-0.115*cCurve-0.010*elderCurve)*hipBand;
  let chestZ=(thorD*0.082*cF-0.115*cCurve-0.016*elderCurve)*chestBand;

  q.x+=p.x*(boneXZ+shX+hipXZ)*footLock;
  q.z+=relZ*(boneXZ+chestZ+hipXZ*0.72)*footLock;
  // Elder clavicle/acromion droop
  if(elderCurve>0.005){
    q.y-=0.007*elderCurve*shBand*humanMorphS5(0.09,0.22,abs(p.x))*footLock;
  }

  // Slenderize cervical column on children
  if(cCurve>0.005){
    let neckBand=humanMorphS5(shY-0.01,shY+0.045,p.y)*(1.0-humanMorphS5(neckY+0.04,neckY+0.11,p.y))*(1.0-humanMorphS5(0.068,0.120,abs(p.x-ec.x)));
    let neckMidZ=ec.z-0.115;
    q.x-=(p.x-ec.x)*(0.20*cCurve)*neckBand;
    q.z-=(p.z-neckMidZ)*(0.16*cCurve)*neckBand;
  }

  // Osteological vertical allometry: leg-to-trunk Cormic index, crural knee height, & cervical vertebral length
  let legUp=humanMorphS5(0.14,0.88,p.y);
  let cruralPeak=exp(-((p.y-0.50)/0.22)*((p.y-0.50)/0.22));
  q.y+=(limbRatio*0.018*legUp+cruralIdx*0.015*cruralPeak)*cF*footLock;
  let neckUp=humanMorphS5(shY+0.01,neckY+0.06,p.y);
  q.y+=cervLen*0.014*cF*neckUp;

  // Bilateral clavicular socket translation + humerus/forearm brachial length + hand acral bone scale
  let armSide=humanMorphS5(0.16,0.26,abs(p.x))*humanMorphS5(1.16,1.28,p.y);
  if(armSide>0.001){
    let sgn=sign(p.x);
    let foreT=humanMorphS5(0.38,0.62,abs(p.x));
    let handT=humanMorphS5(0.60,0.72,abs(p.x));
    q.x+=sgn*(clavW*0.030*cF-0.020*cCurve+(limbRatio*0.015+brachialIdx*0.024)*foreT*cF)*armSide;
    let armY=select(1.405,1.368,female);
    let armZ=select(-0.045,-0.056,female);
    let boneGirth=((robust*0.028)*cF-0.125*cCurve-0.025*elderCurve)*(1.0-handT)+(acral*0.050*cF-0.06*cCurve)*handT;
    q.y+=(p.y-armY)*boneGirth*armSide-0.005*elderCurve*(1.0-foreT)*armSide;
    q.z+=(p.z-armZ)*boneGirth*armSide;
    q.x+=sgn*(abs(p.x)-0.64)*(acral*0.058*cF-0.05*cCurve)*handT;
  }

  // Acral foot bone scale strictly forward/lateral around ankle (keeps sole y=0 flat!)
  let footZone=1.0-humanMorphS5(0.08,0.16,p.y);
  if(footZone>0.001){
    q.z+=(p.z+0.03)*(acral*0.058*cF)*footZone;
  }

  // Elder thoracic kyphosis vertebral arc & intervertebral disc compression (~2.2 cm by age 82, rigid above C1)
  if(elderCurve>0.005){
    let stoopMask=humanMorphS5(pelvisY+0.04,shY+0.06,p.y);
    let spineArc=exp(-((p.y-(shY-0.06))/0.22)*((p.y-(shY-0.06))/0.22))*armMask;
    let backArch=1.0-humanMorphS5(-0.06,0.04,relZ);
    q.z+=(0.018*stoopMask-0.009*spineArc*backArch)*elderCurve*footLock;
    q.y-=0.022*elderCurve*humanMorphS5(0.20,shY+0.06,p.y)*footLock;
  }

  // --- Stage 1B: Eye-Anchored Craniofacial Osteology (Skull, Orbits, Brow, Nose Bone, Zygoma, Maxilla, Mandible) ---
  let headBlend=humanMorphS5(neckY-0.035,neckY+0.055,p.y);
  if(headBlend>0.0005){
    let dp=p-ec;
    let adx=abs(dp.x);
    let sgnX=select(-1.0,1.0,dp.x>=0.0);

    let cephIdx=bio.p3.z;
    let faceH=bio.p3.w;
    let frontBoss=bio.p4.x;
    let browRidge=bio.p4.y;
    let eyeSpace=bio.p4.z;
    let palpH=bio.p4.w;
    let canthal=bio.p5.x;
    let noseBridge=bio.p5.y;
    let noseDors=bio.p5.z;
    let zygProm=bio.p6.y;
    let maxProg=bio.p6.z;
    let mandW=bio.p6.w;
    let chinProj=bio.p7.x;

    // Fixed-organ 24 mm oculus guard in exact orbital space: rigid lateral translation ONLY inside eye globes!
    let eyeL=vec3f(ipdHalf,0.0,0.0);
    let eyeR=vec3f(-ipdHalf,0.0,0.0);
    let dEye=min(length(dp-eyeL),length(dp-eyeR));
    let eyeSafe=humanMorphS5(0.017,0.031,dEye);
    let inOrbit=1.0-humanMorphS5(0.015,0.029,dEye);
    let fMask=headBlend*eyeSafe;
    let hRel=p-headCenter;

    // 1. Rigid orbital socket lateral spacing (~11 mm population IPD variation across skulls, eyeballs & lashes!)
    q.x+=sgnX*(eyeSpace*0.0054*cF)*inOrbit*headBlend;

    // 2. Cranial vault cephalic index (width vs AP depth) & skeletal facial height
    //    Inside the 24 mm oculus (inOrbit), freeze hRel at the orbital center so the eyeball translates rigidly
    //    into its morphed bony orbit without ever stretching into an ellipsoid!
    let nearEye=ec+vec3f(sgnX*ipdHalf,0.0,0.0);
    let hRelRigid=mix(p,nearEye,inOrbit)-headCenter;
    q.x+=hRelRigid.x*(cephIdx*0.064*cFace)*headBlend;
    q.z+=hRelRigid.z*(-cephIdx*0.052*cFace)*headBlend;
    q.y+=hRelRigid.y*(faceH*0.064*cFace)*headBlend;

    // 3. Pediatric neurocranium vault dome + frontal bone bossing + supraorbital brow ridge torus (os frontale)
    if(cCurve>0.005){
      let vaultT=humanMorphS5(0.014,0.072,dp.y)*headBlend;
      q.x+=hRel.x*(0.048*cCurve)*vaultT;
      q.y+=max(0.0,dp.y-0.014)*(0.095*cCurve)*vaultT;
      q.z+=hRel.z*(0.045*cCurve)*vaultT;
    }
    let dFore=length(vec3f(dp.x*0.78,dp.y-0.054,dp.z-0.019));
    let wFore=exp(-dFore*dFore/(2.0*0.038*0.038))*fMask;
    q.z+=(frontBoss*0.0064*cFace+0.0105*cCurve)*wFore;
    q.y+=(frontBoss*0.0048*cFace+0.0095*cCurve)*wFore;

    let dBrow=length(vec3f(max(0.0,adx-0.018),dp.y-0.023,dp.z-0.029));
    let wBrow=exp(-dBrow*dBrow/(2.0*0.022*0.022))*fMask;
    q.z+=(browRidge*0.0066*cFace-0.0090*cCurve)*wBrow;
    q.y+=(0.0042*cCurve)*wBrow;

    // 4. Lateral orbital rim tilt & depth (os zygomaticum / frontozygomatic process, strictly outside sclera!)
    let dLatOrb=length(vec3f(adx-0.044,dp.y-0.006,dp.z+0.004));
    let wLatOrb=exp(-dLatOrb*dLatOrb/(2.0*0.016*0.016))*fMask;
    q.y+=(canthal*0.0028*cFace)*wLatOrb;
    q.z+=(-palpH*0.0024*cFace)*wLatOrb;

    // 5. Pediatric skeletal midface & lower-face vertical compression (Farkas Kindchenschema)
    if(cCurve>0.005){
      let lowerY=1.0-humanMorphS5(-0.112,-0.014,dp.y);
      let lowerFront=humanMorphS5(-0.095,-0.015,dp.z);
      let lowerMask=lowerY*lowerFront*fMask;
      q.y+=(0.0190*cCurve)*lowerMask;
      q.z-=(0.0068*cCurve)*lowerMask;
    }

    // 6. Nasal bones (os nasale: bridge height & bony dorsum convexity/concavity)
    let dBridge=length(vec3f(dp.x,dp.y+0.006,dp.z-0.030));
    let wBridge=exp(-dBridge*dBridge/(2.0*0.018*0.018))*fMask;
    q.z+=(noseBridge*0.0068*cFace-0.0095*cCurve)*wBridge;
    q.x-=dp.x*(0.15*cCurve)*wBridge;

    let dDors=length(vec3f(dp.x,dp.y+0.022,dp.z-0.041));
    let wDors=exp(-dDors*dDors/(2.0*0.017*0.017))*fMask;
    q.z+=(noseDors*0.0064*cFace-0.0095*cCurve)*wDors;
    q.x-=dp.x*(0.16*cCurve)*wDors;

    // 7. Zygomatic cheekbone arches (os zygomaticum)
    let dCheek=length(vec3f(adx-0.046,dp.y+0.036,dp.z-0.006));
    let wCheek=exp(-dCheek*dCheek/(2.0*0.026*0.026))*fMask;
    q.x+=sgnX*(zygProm*0.0086*cFace)*wCheek;
    q.z+=(zygProm*0.0066*cFace)*wCheek;

    // 8. Maxillary midface bone prognathism (maxilla)
    let dMax=length(vec3f(dp.x,dp.y+0.056,dp.z-0.020));
    let wMax=exp(-dMax*dMax/(2.0*0.026*0.026))*fMask;
    q.z+=(maxProg*0.0058*cFace)*wMax;

    // 9. Mandibular gonial jaw angles & mental chin protuberance (mandibula: square vs tapered jaw!)
    let dJaw=length(vec3f(adx-0.057,dp.y+0.078,dp.z+0.033));
    let wJaw=exp(-dJaw*dJaw/(2.0*0.034*0.034))*fMask;
    q.x+=sgnX*(mandW*0.0095*cFace-0.0130*cCurve)*wJaw;
    q.z-=(0.0052*cCurve)*wJaw;

    let dChin=length(vec3f(dp.x,dp.y+0.103,dp.z-0.022));
    let wChin=exp(-dChin*dChin/(2.0*0.028*0.028))*fMask;
    q.z+=(chinProj*0.0082*cFace-0.0115*cCurve)*wChin;
    q.y+=(-chinProj*0.0052*cFace+0.0065*cCurve)*wChin;
    q.x-=dp.x*(0.24*cCurve)*wChin;

    // 10. Pediatric head-to-body cranial skeletal allometry (+15% relative head scale around neck base)
    if(cCurve>0.005){
      let pivot=vec3f(ec.x,neckY+0.015,headCenter.z);
      q+=(q-pivot)*(0.15*cCurve*headBlend);
    }
  }
  return q;
}

// Layer 2 — Soft Tissue, Cartilage, Fat Pads, Muscle Hypertrophy, Aging Folds & Live FACS Musculature:
// Runs ONLY on living skin, hair, eyelashes/eyebrows, and garments (100% SKIPPED on 206-bone cortical skeletons!).
fn humanSoftTissueMorphPoint(qBone:vec3f,p:vec3f,spareZ:u32,spareW:u32,bio:HumanBiometricsGPU)->vec3f {
  let female=(spareZ&2u)!=0u;
  let childness=f32(spareW&255u)*(1.0/255.0);
  let elderness=f32((spareW>>8u)&255u)*(1.0/255.0);
  let cCurve=select(0.0,pow(childness,0.84),childness>0.001);
  let approxAge=select(humanAgeFromElderness(elderness),mix(16.0,6.0,childness),childness>0.01);
  let midCurve=humanMorphS5(34.0,58.0,approxAge)*(1.0-cCurve);
  let elderCurve=humanMorphS5(50.0,82.0,approxAge)*(1.0-cCurve);

  let defRef=select(vec4f(0.0,1.6480,0.0720,0.0379),vec4f(0.0,1.5738,0.0688,0.0330),female);
  let fRef=select(defRef,bio.faceRef,bio.faceRef.w>0.01);
  let ec=fRef.xyz;
  let ipdHalf=clamp(fRef.w,0.026,0.044);

  let pelvisY=select(0.960,0.962,female);
  let shY=select(1.419,1.375,female);
  let neckY=ec.y-0.170;
  let spineZ=ec.z-0.145;
  let headCenter=ec+vec3f(0.0,-0.005,-0.085);

  let muscle=bio.p2.z;
  let adip=bio.p2.w;
  let gynAnd=bio.p3.x;
  let buccal=bio.p3.y;
  let cF=1.0-0.68*cCurve;
  let cFace=1.0-0.80*cCurve;

  var q=qBone;

  // --- Stage 2A: Postcranial Muscle Hypertrophy, Adiposity & Gynoid/Android Soft-Tissue Envelope ---
  let footLock=humanMorphS5(0.06,0.18,p.y);
  let armMask=1.0-humanMorphS5(0.18,0.34,abs(p.x));
  let belowNeck=1.0-humanMorphS5(neckY-0.04,neckY+0.05,p.y);
  let torsoMask=humanMorphS5(0.68,0.88,p.y)*belowNeck*armMask;
  let shU=(p.y-shY)/0.13;
  let chestU=(p.y-(shY-0.12))/0.15;
  let hipU=(p.y-(pelvisY-0.06))/0.16;
  let waistU=(p.y-(pelvisY+0.07))/0.15;
  let shBand=exp(-(shU*shU))*belowNeck*armMask;
  let chestBand=exp(-(chestU*chestU))*belowNeck*armMask;
  let hipBand=exp(-(hipU*hipU))*armMask;
  let waistBand=exp(-(waistU*waistU))*armMask;
  let legBand=humanMorphS5(0.14,0.35,p.y)*(1.0-humanMorphS5(0.76,0.92,p.y));
  let relZ=p.z-spineZ;

  let midLean=midCurve*(1.0-0.55*elderCurve);
  let softXZ=((adip*0.044+muscle*0.028)*cF-0.020*cCurve+0.014*midLean-0.014*elderCurve)*torsoMask
    +((adip*0.032+muscle*0.030-gynAnd*0.016)*cF-0.013*cCurve+0.008*midLean-0.028*elderCurve)*legBand;
  let shSoft=(muscle*0.022*cF-0.010*elderCurve)*shBand;
  let hipSoft=(-gynAnd*0.024*cF+0.012*midLean-0.004*elderCurve)*hipBand;
  let waistSoft=((adip*0.028+gynAnd*0.028-muscle*0.018)*cF+0.028*midLean-0.008*elderCurve)*waistBand;
  let chestSoft=(muscle*0.022*cF+0.012*midLean-0.006*elderCurve)*chestBand;

  q.x+=p.x*(softXZ+shSoft+hipSoft+waistSoft)*footLock;
  q.z+=relZ*(softXZ+chestSoft+hipSoft*0.72+waistSoft)*footLock;

  // Abdominal android fullness & soft rounded young-child tummy
  let frontW=humanMorphS5(-0.02,0.08,relZ);
  let youngBelly=0.0075*humanMorphS5(0.42,0.92,childness);
  let bellyAmt=max(-0.012,(adip*0.016+max(0.0,gynAnd)*0.010+0.017*midLean+0.006*elderCurve)*(1.0-0.90*cCurve)+youngBelly);
  q.z+=bellyAmt*waistBand*frontW*footLock;

  // Arm muscle/adipose girth & elder biceps/triceps sarcopenia (outside carpal/phalangeal hand bones)
  let armSide=humanMorphS5(0.16,0.26,abs(p.x))*humanMorphS5(1.16,1.28,p.y);
  if(armSide>0.001){
    let handT=humanMorphS5(0.60,0.72,abs(p.x));
    let foreT=humanMorphS5(0.38,0.62,abs(p.x));
    let armY=select(1.405,1.368,female);
    let armZ=select(-0.045,-0.056,female);
    let softArm=((muscle*0.052+adip*0.028)*cF-0.020*cCurve+0.012*midLean-0.043*elderCurve)*(1.0-handT);
    q.y+=(p.y-armY)*softArm*armSide-0.002*elderCurve*(1.0-foreT)*armSide;
    q.z+=(p.z-armZ)*softArm*armSide;
  }

  // --- Stage 2C: Live MRI-Calibrated Sculpted Anatomical Muscle-to-Skin Geometry Deformation ---
  // Coordinates & belly extents measured directly from our 308 BodyParts3D MRI skeletal muscle meshes in Waterworld
  // rest space. Contracting muscles bulge radially outward while intermuscular fascia grooves stay pinned, and
  // humanBiometricsMorphPosNrm's exact Jacobian cofactor automatically updates surface normals for crisp sunlight relief!
  let mEnergy=dot(abs(bio.m0),vec4f(1.0))+dot(abs(bio.m1),vec4f(1.0))+dot(abs(bio.m2),vec4f(1.0))+dot(abs(bio.m3),vec4f(1.0));
  if(mEnergy>0.004){
    let defScale=clamp((0.64+0.42*muscle)*(1.0-0.55*max(0.0,adip))*clamp(bio.p7.w,0.55,1.18)*(1.0-0.78*cCurve)*(1.0-0.34*elderCurve),0.14,1.45);
    let ax=abs(p.x);
    let sgnX=select(-1.0,1.0,p.x>=0.0);
    let isLeft=p.x>=0.0;
    let mArm=select(bio.m1,bio.m0,isLeft);
    let shX=select(0.192,0.158,female);
    let armY=select(1.412,1.372,female);
    let armZ=select(-0.085,-0.072,female);

    // 1. Upper-limb sculpted muscles: Deltoid tri-head cap, Biceps peak + bicipital groove, Triceps horseshoe, Forearm brachioradialis
    let armZone=humanMorphS5(shX-0.055,shX-0.005,ax)*humanMorphS5(armY-0.14,armY-0.06,p.y)*(1.0-humanMorphS5(0.60,0.68,ax));
    if(armZone>0.001){
      let ay=p.y-armY;
      let az=p.z-armZ;
      // Deltoid cap (MRI c=[0.167, 1.425, -0.084], wraps lateral/anterior/posterior acromion + deltopectoral groove)
      let dDelt=vec3f((ax-(shX+0.018))/0.062,(ay-0.012)/0.046,az/0.052);
      let wDelt=exp(-dot(dDelt,dDelt))*armZone;
      let dpGroove=exp(-pow((ax-(shX-0.012))/0.016,2.0)-pow((az-0.048)/0.030,2.0)-pow((ay+0.025)/0.055,2.0))*armZone;
      let dOut=normalize(vec3f(sgnX*0.28,ay+0.018,az)+vec3f(0.0,1e-4,0.0));
      q+=dOut*(mArm.x*0.0062*defScale*wDelt-mArm.x*0.0018*defScale*dpGroove);

      // Biceps brachii + brachialis peak (MRI c=[0.327, 1.417, -0.083], anterior-superior +Z/+Y, shifts slightly proximal as it shortens)
      let bicPeakX=shX+mix(0.135,0.118,clamp(mArm.y,0.0,1.0));
      let dBic=vec3f((ax-bicPeakX)/0.078,(ay-0.016)/0.032,(az-0.024)/0.028);
      let wBic=exp(-dot(dBic,dBic))*armZone;
      // Lateral/medial bicipital sulcus pinning between biceps and triceps
      let bicSulcus=exp(-pow((ax-(shX+0.132))/0.085,2.0)-pow((az+0.003)/0.012,2.0)-pow(ay/0.034,2.0))*armZone;
      q+=vec3f(0.0,0.52,0.85)*(mArm.y*0.0068*defScale*wBic);
      q.z-=mArm.y*0.0014*defScale*bicSulcus;

      // Triceps brachii horseshoe (MRI c=[0.328, 1.415, -0.117], twin superior/inferior posterior lobes framing distal tendon flat)
      let dTriUp=vec3f((ax-(shX+0.118))/0.068,(ay-0.022)/0.026,(az+0.034)/0.028);
      let dTriLo=vec3f((ax-(shX+0.112))/0.068,(ay+0.024)/0.026,(az+0.034)/0.028);
      let wTri=(exp(-dot(dTriUp,dTriUp))+exp(-dot(dTriLo,dTriLo)))*0.72*armZone;
      q+=vec3f(0.0,-0.32,-0.95)*(mArm.z*0.0056*defScale*wTri);

      // Forearm brachioradialis & flexor/extensor belly (MRI c=[0.521, 1.409, -0.076], proximal-mid ridge tapering cleanly before wrist)
      let dFore=vec3f((ax-(shX+0.295))/0.082,ay/0.034,(az-0.012)/0.034);
      let wFore=exp(-dot(dFore,dFore))*armZone;
      let fDir=normalize(vec3f(0.0,ay,az)+vec3f(0.0,0.0,1e-4));
      q+=fDir*(mArm.w*0.0046*defScale*wFore);
    }

    // 2. Trunk & Neck sculpted muscles: Pectoralis major, Rectus abdominis 6-pack + obliques, Trapezius + Latissimus, SCM neck cords
    let trunkZone=humanMorphS5(pelvisY-0.14,pelvisY-0.02,p.y)*(1.0-humanMorphS5(neckY+0.09,neckY+0.15,p.y))*(1.0-humanMorphS5(shX+0.02,shX+0.09,ax));
    if(trunkZone>0.001){
      // Pectoralis major fan (MRI c=[0.100, 1.346, +0.032]) with sternal midline cleft pinning!
      let pecY=shY-0.085;
      let sternalCleft=humanMorphS5(0.008,0.026,ax);
      let dPec=vec3f((ax-0.092)/0.068,(p.y-pecY)/0.064,(relZ-0.115)/0.065);
      let wPec=exp(-dot(dPec,dPec))*humanMorphS5(0.02,0.09,relZ)*trunkZone;
      q.z+=bio.m2.x*0.0060*defScale*wPec*sternalCleft;
      q.z-=bio.m2.x*0.0018*defScale*wPec*(1.0-sternalCleft);

      // Rectus abdominis (paired paramedian columns + linea alba cleft + 3 tendinous intersections) & External obliques
      let abBand=humanMorphS5(pelvisY-0.02,pelvisY+0.04,p.y)*(1.0-humanMorphS5(shY-0.18,shY-0.11,p.y))*humanMorphS5(0.03,0.10,relZ)*trunkZone;
      if(abBand>0.001){
        let lineaAlba=humanMorphS5(0.006,0.022,ax);
        let rectCol=exp(-pow((ax-0.038)/0.026,2.0));
        // 3 anatomical horizontal tendinous intersections across the rectus belly (~0.068 m spacing)
        let abPhase=(p.y-(pelvisY+0.03))*(3.14159265/0.068);
        let segWave=0.45+0.55*pow(abs(sin(abPhase)),0.75);
        let oblCol=exp(-pow((ax-0.118)/0.036,2.0))*exp(-pow((p.y-(pelvisY+0.12))/0.095,2.0));
        q.z+=bio.m2.y*0.0044*defScale*abBand*(rectCol*lineaAlba*segWave-0.32*(1.0-lineaAlba)*exp(-pow(ax/0.016,2.0)));
        q.x+=sgnX*(bio.m2.y*0.0038*defScale*abBand*oblCol);
        q.z+=bio.m2.y*0.0024*defScale*abBand*oblCol;
      }

      // Upper Trapezius diamond + Latissimus dorsi posterolateral V-taper (pinned at vertebral spinous furrow!)
      let spineFurrow=humanMorphS5(0.010,0.030,ax);
      let backMask=1.0-humanMorphS5(-0.04,0.04,relZ);
      let dTrap=vec3f((ax-0.068)/0.055,(p.y-(shY+0.025))/0.068,(relZ+0.055)/0.075);
      let wTrap=exp(-dot(dTrap,dTrap))*trunkZone;
      q.y+=bio.m2.z*0.0048*defScale*wTrap*spineFurrow;
      q.z-=bio.m2.z*0.0038*defScale*wTrap*backMask*spineFurrow;
      let dLat=vec3f((ax-0.128)/0.052,(p.y-(shY-0.16))/0.105,(relZ+0.070)/0.070);
      let wLat=exp(-dot(dLat,dLat))*backMask*trunkZone;
      q.x+=sgnX*(bio.m2.z*0.0062*defScale*wLat);
      q.z-=bio.m2.z*0.0042*defScale*wLat*spineFurrow;
      // Subtle spinous midline tuck on back contraction
      let wSpineGroove=exp(-pow(ax/0.016,2.0))*backMask*humanMorphS5(pelvisY+0.06,shY-0.06,p.y)*trunkZone;
      q.z+=bio.m2.z*0.0018*defScale*wSpineGroove;

      // Bilateral Sternocleidomastoid (SCM) diagonal V-cords (head turn right -> left SCM pops, turn left -> right SCM pops!)
      let neckT=clamp((p.y-(shY-0.015))/max((neckY+0.095)-(shY-0.015),0.08),0.0,1.0);
      let neckZone=humanMorphS5(shY-0.03,shY+0.005,p.y)*(1.0-humanMorphS5(neckY+0.075,neckY+0.115,p.y));
      if(neckZone>0.001){
        let scmX=mix(0.015,0.056,neckT);
        let scmZ=mix(spineZ+0.105,spineZ+0.018,neckT);
        let dScm=length(vec2f((ax-scmX)/0.014,(p.z-scmZ)/0.016));
        let wScm=exp(-dScm*dScm)*neckZone*sin(neckT*3.14159265);
        // Contralateral activation: positive m2.w (turning right) pops left SCM (isLeft); negative pops right SCM!
        let scmAct=clamp(select(max(0.0,-bio.m2.w),max(0.0,bio.m2.w),isLeft)+0.22*bio.m2.y,0.0,1.0);
        q.x+=sgnX*(scmAct*0.0026*defScale*wScm);
        q.z+=scmAct*0.0032*defScale*wScm;
      }
    }

    // 3. Lower-limb sculpted muscles: Gluteus maximus, 3-headed Quadriceps (RF/VL/VMO), Hamstrings, Twin-head Gastrocnemius, Tibialis anterior
    let legZone=humanMorphS5(0.07,0.14,p.y)*(1.0-humanMorphS5(pelvisY+0.02,pelvisY+0.10,p.y))*footLock;
    if(legZone>0.001){
      let mQuad=select(bio.m3.y,bio.m3.x,isLeft);
      let mCalf=select(bio.m3.w,bio.m3.z,isLeft);
      let thighX=select(0.135,0.122,female);
      let calfX=select(0.150,0.134,female);

      // Gluteus maximus dome (MRI c=[0.100, 0.910, -0.038]) pinned along intergluteal cleft!
      let glCleft=humanMorphS5(0.008,0.028,ax);
      let dGlut=vec3f((ax-0.095)/0.068,(p.y-(pelvisY-0.055))/0.076,(relZ+0.075)/0.065);
      let wGlut=exp(-dot(dGlut,dGlut))*(1.0-humanMorphS5(-0.02,0.05,relZ))*legZone;
      let glAct=0.55*mQuad+0.45*mCalf;
      q.z-=glAct*0.0062*defScale*wGlut*glCleft;
      q.x+=sgnX*(glAct*0.0028*defScale*wGlut*glCleft);

      // 3-headed Quadriceps (MRI: rectus femoris [0.145, 0.728, +0.039], vastus lateralis [0.169, 0.666, +0.022], vastus medialis [0.127, 0.651, +0.037])
      let dRf=vec3f((ax-thighX)/0.036,(p.y-0.715)/0.135,(p.z-0.055)/0.048);
      let dVl=vec3f((ax-(thighX+0.046))/0.034,(p.y-0.675)/0.125,(p.z-0.012)/0.046);
      let dVm=vec3f((ax-(thighX-0.036))/0.028,(p.y-0.605)/0.072,(p.z-0.042)/0.040);
      let wRf=exp(-dot(dRf,dRf))*legZone;
      let wVl=exp(-dot(dVl,dVl))*legZone;
      let wVm=exp(-dot(dVm,dVm))*legZone;
      // Iliotibial band lateral groove separating vastus lateralis from biceps femoris
      let itGroove=exp(-pow((ax-(thighX+0.056))/0.018,2.0)-pow((p.y-0.68)/0.14,2.0)-pow((p.z+0.018)/0.018,2.0))*legZone;
      q.z+=mQuad*0.0062*defScale*(wRf+0.78*wVm+0.35*wVl);
      q.x+=sgnX*(mQuad*0.0056*defScale*wVl-mQuad*0.0024*defScale*wVm-mQuad*0.0018*defScale*itGroove);

      // Hamstrings (biceps femoris / semitendinosus, MRI c=[0.132, 0.640, -0.021])
      let dHam=vec3f((ax-thighX)/0.046,(p.y-0.660)/0.130,(p.z+0.058)/0.046);
      let wHam=exp(-dot(dHam,dHam))*legZone;
      q.z-=(0.50*mQuad+0.50*mCalf)*0.0052*defScale*wHam;

      // Twin-headed Gastrocnemius diamond (MRI: medial head lower [0.131, 0.415, -0.047], lateral head higher [0.166, 0.438, -0.055]) + central cleft!
      let dGm=vec3f((ax-(calfX-0.024))/0.024,(p.y-0.375)/0.068,(p.z+0.068)/0.042);
      let dGl=vec3f((ax-(calfX+0.024))/0.024,(p.y-0.402)/0.068,(p.z+0.072)/0.042);
      let wGm=exp(-dot(dGm,dGm))*legZone;
      let wGl=exp(-dot(dGl,dGl))*legZone;
      let gCleft=exp(-pow((ax-calfX)/0.012,2.0)-pow((p.y-0.370)/0.062,2.0)-pow((p.z+0.074)/0.032,2.0))*legZone;
      q.z-=mCalf*0.0062*defScale*(wGm+wGl)-mCalf*0.0018*defScale*gCleft;
      q.x+=sgnX*(mCalf*0.0032*defScale*(wGl-wGm));

      // Tibialis anterior shin ridge (MRI c=[0.187, 0.203, -0.028], lateral to tibial crest)
      let dTib=vec3f((ax-(calfX+0.024))/0.022,(p.y-0.310)/0.105,(p.z-0.016)/0.032);
      let wTib=exp(-dot(dTib,dTib))*legZone;
      q.z+=mCalf*0.0036*defScale*wTib;
      q.x+=sgnX*(mCalf*0.0024*defScale*wTib);
    }
  }

  // --- Stage 2B: Craniofacial Soft Tissue, Cartilage (Nose Tip/Alae, Ear Pinna), Lips, Aging & Live FACS ---
  let headBlend=humanMorphS5(neckY-0.035,neckY+0.055,p.y);
  if(headBlend>0.0005){
    let dp=p-ec;
    let adx=abs(dp.x);
    let sgnX=select(-1.0,1.0,dp.x>=0.0);
    let hRel=p-headCenter;

    let noseTip=bio.p5.w;
    let noseAlae=bio.p6.x;
    let lipFull=bio.p7.y;
    let earScale=bio.p7.z;

    let eyeL=vec3f(ipdHalf,0.0,0.0);
    let eyeR=vec3f(-ipdHalf,0.0,0.0);
    let dEye=min(length(dp-eyeL),length(dp-eyeR));
    let eyeSafe=humanMorphS5(0.017,0.031,dEye);
    let fMask=headBlend*eyeSafe;
    // Scale cranial soft-tissue delta by pediatric head factor so soft-tissue & bone scale identically as one unit!
    let cHeadScale=1.0+0.15*cCurve*headBlend;
    var ds=vec3f(0.0);

    // Facial subcutaneous adiposity breadth (eyeSafe-guarded so eyeballs never stretch horizontally!)
    ds.x+=hRel.x*(adip*0.015*cF)*fMask;

    // Soft nasal tip cartilage & alar breadth (cartilago nasi)
    let dTip=length(vec3f(dp.x,dp.y+0.039,dp.z-0.050));
    let wTip=exp(-dTip*dTip/(2.0*0.021*0.021))*fMask;
    ds.z+=(noseTip*0.0058*cFace-0.0135*cCurve)*wTip;
    ds.y+=(-noseTip*0.0030*cFace+0.0078*cCurve)*wTip;
    ds.x+=dp.x*(noseAlae*0.21*cFace-0.27*cCurve)*wTip;

    // Cheek & buccal fat pads ("baby cheeks" on children, soft fullness on high-adiposity/buccal genomes)
    let dCheek=length(vec3f(adx-0.046,dp.y+0.036,dp.z-0.006));
    let wCheek=exp(-dCheek*dCheek/(2.0*0.026*0.026))*fMask;
    ds.x+=sgnX*(buccal*0.0030*cF+adip*0.0018*cF+0.0035*cCurve)*wCheek;
    ds.z+=(buccal*0.0028*cF+0.0048*cCurve)*wCheek;

    if(cCurve>0.005){
      let dBucc=length(vec3f(adx-0.042,dp.y+0.055,dp.z-0.010));
      let wBucc=exp(-dBucc*dBucc/(2.0*0.031*0.031))*fMask;
      ds.x+=sgnX*(0.0128*cCurve)*wBucc;
      ds.z+=(0.0112*cCurve)*wBucc;
      ds.y-=(0.0022*cCurve)*wBucc;
    }

    // Jawline subcutaneous adiposity cushion
    let dJaw=length(vec3f(adx-0.057,dp.y+0.078,dp.z+0.033));
    let wJaw=exp(-dJaw*dJaw/(2.0*0.034*0.034))*fMask;
    ds.x+=sgnX*(adip*0.0024*cF)*wJaw;

    // Vermilion lip fullness & compact pediatric mouth breadth (slit-guarded away from inner oral slit!)
    let mouthRelY=-0.073;
    let slitDist=abs(dp.y-mouthRelY);
    let slitGuard=humanMorphS5(0.0032,0.0085,slitDist);
    let dLip=length(vec3f(dp.x*0.75,dp.y-mouthRelY,dp.z-0.021));
    let wLip=exp(-dLip*dLip/(2.0*0.018*0.018))*fMask*slitGuard;
    ds.z+=(lipFull*0.0036*cF+0.0016*cCurve)*wLip;
    ds.y+=sign(dp.y-mouthRelY)*(lipFull*0.0024*cF+0.0008*cCurve)*wLip;
    if(cCurve>0.005){
      let wMouthW=exp(-dLip*dLip/(2.0*0.026*0.026))*fMask;
      ds.x-=dp.x*(0.13*cCurve)*wMouthW;
    }

    // Auricula cartilage scale (organa.auricula)
    let earRel=vec3f(0.092,-0.009,-0.105);
    let dEar=length(vec3f(adx,dp.y,dp.z)-earRel);
    let wEar=exp(-dEar*dEar/(2.0*0.029*0.029))*fMask;
    ds.x+=sgnX*(earScale*0.0036*cFace-0.0060*cCurve)*wEar;
    ds.y+=(dp.y-earRel.y)*(earScale*0.10*cFace-0.28*cCurve)*wEar;
    ds.z+=(dp.z-earRel.z)*(earScale*0.08*cFace-0.25*cCurve)*wEar;

    // Continuous Middle-Age (34-58) & Elder (50-82) Craniofacial Soft-Tissue Morphogenesis
    if(midCurve>0.005||elderCurve>0.005){
      let dTemp=length(vec3f(adx-0.056,dp.y-0.028,dp.z+0.026));
      let wTemp=exp(-dTemp*dTemp/(2.0*0.021*0.021))*fMask;
      ds.x-=sgnX*(0.0014*midCurve+0.0038*elderCurve)*wTemp;
      ds.z-=(0.0008*midCurve+0.0020*elderCurve)*wTemp;

      let dSubMal=length(vec3f(adx-0.048,dp.y+0.050,dp.z-0.006));
      let wSubMal=exp(-dSubMal*dSubMal/(2.0*0.022*0.022))*fMask;
      ds.x-=sgnX*(0.0012*midCurve+0.0038*elderCurve)*wSubMal;
      ds.z-=(0.0010*midCurve+0.0032*elderCurve)*wSubMal;

      let dTear=length(vec3f(adx-0.028,dp.y+0.022,dp.z-0.016));
      let wTear=exp(-dTear*dTear/(2.0*0.013*0.013))*fMask;
      ds.z-=(0.0009*midCurve+0.0024*elderCurve)*wTear;
      ds.y-=(0.0005*midCurve+0.0014*elderCurve)*wTear;

      let dHood=length(vec3f(adx-0.036,dp.y-0.016,dp.z-0.020));
      let wHood=exp(-dHood*dHood/(2.0*0.014*0.014))*fMask;
      ds.y-=(0.0008*midCurve+0.0026*elderCurve)*wHood;
      ds.z+=(0.0006*midCurve+0.0018*elderCurve)*wHood;

      let nlU=clamp((-dp.y-0.038)/0.044,0.0,1.0);
      let nlAxisX=mix(0.020,0.037,nlU);
      let nlSpan=humanMorphS5(-0.088,-0.074,dp.y)*(1.0-humanMorphS5(-0.044,-0.030,dp.y))*humanMorphS5(-0.015,0.018,dp.z);
      let nlDx=adx-nlAxisX;
      let nlGroove=exp(-(nlDx*nlDx)/(2.0*0.0055*0.0055))*nlSpan*fMask*slitGuard;
      let nlRoll=exp(-((nlDx-0.009)*(nlDx-0.009))/(2.0*0.0085*0.0085))*nlSpan*fMask*slitGuard;
      ds.z-=(0.0009*midCurve+0.0026*elderCurve)*nlGroove;
      ds.z+=(0.0008*midCurve+0.0020*elderCurve)*nlRoll;
      ds.y-=(0.0006*midCurve+0.0016*elderCurve)*nlRoll;

      let dMar=length(vec3f(adx-0.031,dp.y+0.092,dp.z-0.016));
      let wMar=exp(-dMar*dMar/(2.0*0.012*0.012))*fMask*slitGuard;
      ds.z-=(0.0006*midCurve+0.0020*elderCurve)*wMar;
      ds.y-=(0.0005*midCurve+0.0015*elderCurve)*wMar;

      let dJowl=length(vec3f(adx-0.046,dp.y+0.092,dp.z+0.008));
      let wJowl=exp(-dJowl*dJowl/(2.0*0.022*0.022))*fMask;
      ds.y-=(0.0014*midCurve+0.0044*elderCurve)*wJowl;
      ds.x+=sgnX*(0.0010*midCurve+0.0032*elderCurve)*wJowl;
      ds.z+=(0.0008*midCurve+0.0022*elderCurve)*wJowl;

      ds.z-=(0.0005*midCurve+0.0018*elderCurve)*wLip;
      ds.y-=sign(dp.y-mouthRelY)*(0.0004*midCurve+0.0013*elderCurve)*wLip;

      ds.y-=(0.0007*midCurve+0.0026*elderCurve)*wTip;
      ds.z+=(0.0005*midCurve+0.0015*elderCurve)*wTip;

      let dLobe=length(vec3f(adx,dp.y,dp.z)-vec3f(0.091,-0.028,-0.103));
      let wLobe=exp(-dLobe*dLobe/(2.0*0.017*0.017))*fMask;
      ds.y-=(0.0008*midCurve+0.0034*elderCurve)*wLobe;
      ds.x+=sgnX*(0.0004*midCurve+0.0014*elderCurve)*wLobe;

      let dSubMent=length(vec3f(dp.x*0.82,dp.y+0.132,dp.z+0.018));
      let wSubMent=exp(-dSubMent*dSubMent/(2.0*0.026*0.026))*fMask;
      ds.z+=(0.0010*midCurve+0.0038*elderCurve)*wSubMent;
      ds.y-=(0.0007*midCurve+0.0024*elderCurve)*wSubMent;
    }

    // Stage 3: Live GPU Anatomical Facial Musculature Deformation (FACS AU1-AU45)
    let auEnergy=dot(bio.auA,vec4f(1.0))+dot(bio.auB,vec4f(1.0));
    if(auEnergy>0.002){
      if(bio.auA.x>0.002){
        let dFr=length(vec3f(adx-0.028,dp.y-0.024,dp.z-0.026));
        let wFr=exp(-dFr*dFr/(2.0*0.022*0.022))*fMask;
        ds.y+=bio.auA.x*0.0042*wFr;
      }
      if(bio.auA.y>0.002){
        let dCor=length(vec3f(adx-0.016,dp.y-0.019,dp.z-0.028));
        let wCor=exp(-dCor*dCor/(2.0*0.017*0.017))*fMask;
        ds.x-=sgnX*bio.auA.y*0.0026*wCor;
        ds.y-=bio.auA.y*0.0028*wCor;
        ds.z+=bio.auA.y*0.0014*wCor;
      }
      if(bio.auA.z>0.002){
        let dOrb=length(vec3f(adx-0.044,dp.y+0.014,dp.z-0.012));
        let wOrb=exp(-dOrb*dOrb/(2.0*0.020*0.020))*fMask;
        ds.y+=bio.auA.z*0.0028*wOrb;
        ds.z+=bio.auA.z*0.0020*wOrb;
      }
      if(bio.auA.w>0.002){
        let dLev=length(vec3f(adx-0.020,dp.y+0.042,dp.z-0.036));
        let wLev=exp(-dLev*dLev/(2.0*0.015*0.015))*fMask;
        ds.x+=sgnX*bio.auA.w*0.0018*wLev;
        ds.y+=bio.auA.w*0.0024*wLev;
        ds.z+=bio.auA.w*0.0012*wLev;
      }
      if(bio.auB.x>0.002){
        let dZyg=length(vec3f(adx-0.044,dp.y+0.044,dp.z-0.010));
        let wZyg=exp(-dZyg*dZyg/(2.0*0.025*0.025))*fMask;
        ds.x+=sgnX*bio.auB.x*0.0024*wZyg;
        ds.y+=bio.auB.x*0.0048*wZyg;
        ds.z+=bio.auB.x*0.0036*wZyg;
      }
      if(bio.auB.y>0.002){
        let wPuck=exp(-dLip*dLip/(2.0*0.020*0.020))*fMask*slitGuard;
        ds.z+=bio.auB.y*0.0026*wPuck;
        ds.x-=dp.x*(bio.auB.y*0.045)*wPuck;
      }
      if(bio.auB.z>0.002){
        let dDep=length(vec3f(adx-0.030,dp.y+0.090,dp.z-0.014));
        let wDep=exp(-dDep*dDep/(2.0*0.017*0.017))*fMask*slitGuard;
        ds.y-=bio.auB.z*0.0028*wDep;
      }
      if(bio.auB.w>0.002){
        let dMas=length(vec3f(adx-0.048,dp.y+0.074,dp.z+0.020));
        let wMas=exp(-dMas*dMas/(2.0*0.022*0.022))*fMask;
        let dChinS=length(vec3f(dp.x,dp.y+0.103,dp.z-0.022));
        let wChinS=exp(-dChinS*dChinS/(2.0*0.028*0.028))*fMask;
        ds.x+=sgnX*bio.auB.w*0.0026*wMas;
        ds.y+=bio.auB.w*0.0022*wChinS;
        ds.z+=bio.auB.w*0.0014*wChinS;
      }
    }
    q+=ds*cHeadScale;
  }
  return q;
}

// Unified Skeleton-First Biometrics Entrypoint:
//   - 206-bone skeleton (HUMAN_MORPH_SKELETON_BIT set): evaluates ONLY Layer 1 Rigid Osteology (zero fat/muscle/FACS bleed!).
//   - Living bodies, hair, eyelashes/eyebrows & garments: evaluates Layer 1 Osteology -> Layer 2 Soft Tissue + FACS!
fn humanBiometricsMorphPoint(p:vec3f,spareZ:u32,spareW:u32,bio:HumanBiometricsGPU)->vec3f {
  if((spareZ&1u)==0u){return p;}
  let qBone=humanOsteologyMorphPoint(p,spareZ,spareW,bio);
  if((spareW&HUMAN_MORPH_SKELETON_BIT)!=0u){return qBone;}
  return humanSoftTissueMorphPoint(qBone,p,spareZ,spareW,bio);
}

// Backward-compatible legacy entrypoint when no phenotype block is passed.
fn humanMorphPoint(p:vec3f,spareZ:u32,spareW:u32)->vec3f {
  if((spareZ&1u)==0u){return p;}
  return humanBiometricsMorphPoint(p,spareZ,spareW,humanBiometricsFallback(spareZ,spareW));
}

// Morph both rest position and rest normal using exact finite-difference Jacobian cofactor so specular
// lighting across varied cheekbones, noses, jaws, builds, and FACS facial muscle creases stays crisp!
struct HumanMorphed { pos:vec3f, nrm:vec3f };
fn humanBiometricsMorphPosNrm(p:vec3f,n:vec3f,spareZ:u32,spareW:u32,bio:HumanBiometricsGPU)->HumanMorphed {
  if((spareZ&1u)==0u){return HumanMorphed(p,n);}
  let p0=humanBiometricsMorphPoint(p,spareZ,spareW,bio);
  let eps=0.004;
  let j0=(humanBiometricsMorphPoint(p+vec3f(eps,0.0,0.0),spareZ,spareW,bio)-p0)*(1.0/eps);
  let j1=(humanBiometricsMorphPoint(p+vec3f(0.0,eps,0.0),spareZ,spareW,bio)-p0)*(1.0/eps);
  let j2=(humanBiometricsMorphPoint(p+vec3f(0.0,0.0,eps),spareZ,spareW,bio)-p0)*(1.0/eps);
  let c0=cross(j1,j2);
  let c1=cross(j2,j0);
  let c2=cross(j0,j1);
  let mn=c0*n.x+c1*n.y+c2*n.z;
  let ml=length(mn);
  return HumanMorphed(p0,select(n,mn/ml,ml>1e-5));
}
fn humanMorphPosNrm(p:vec3f,n:vec3f,spareZ:u32,spareW:u32)->HumanMorphed {
  if((spareZ&1u)==0u){return HumanMorphed(p,n);}
  return humanBiometricsMorphPosNrm(p,n,spareZ,spareW,humanBiometricsFallback(spareZ,spareW));
}
`;
