// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// How the one cut poses an instance's points (AGENTS.md rule 3): its pose kind (js/continuum-format.js CONTINUUM_KIND),
// in the packed word of its record. The cut (js/wgsl/continuum-cut.js) is written once for every kind: it asks the
// kind where a point of the type's own mesh now lies, and where a cluster's sphere does, then places the result as
// every instance is placed (stretched, scaled, turned, stood). A family whose bodies move otherwise defines its kind
// here, in its own file, by defineContinuumKind; it never edits the select, the lists or the budget.
//
// A kind is two WGSL functions, named by the kind:
//   fn continuum<Name>Pose(record:ContinuumRecord, data:u32, part:u32, vertex:u32, p:ContinuumPosed)->ContinuumPosed
//     a point p (its position and normal in the type's own metres; hidden false, wear 0) of cluster part `part`, atlas
//     vertex `vertex` (whose side streams it may read: continuumStreamWord), posed. Set hidden to leave it out; set
//     wear (0 to CONTINUUM_SURFACE_RANGE) for how worn it is (a shard's scorch). A far-body corner comes with part 0.
//   fn continuum<Name>Sphere(record:ContinuumRecord, data:u32, part:u32, sphere:vec4f)->vec4f
//     where a sphere of part `part` (a cluster's LOD, parent or culling sphere, in the type's own metres) now lies and
//     how large, every point of the part posed within it; w below 0 when the whole part is out of sight. With part
//     CONTINUUM_WHOLE it bounds the whole instance (its record's reach is added after).
// `data` is where the kind's pose data begins in the scene's pose buffer (continuumPoses, vec4f), past the stretch a
// STRETCHED instance's begins with. Both functions may read the frame (F), the atlas and the pose buffer.
//
// Implemented:
//   RIGID    nothing moves: the type as baked. No pose data.
//   SHARDED  a broken body: each part a shard on its own flight (js/ship-fracture.js's records). Pose data, vec4f:
//            [the frame time at which the flight clock read zero, shard count n, 0, 0], then four a shard (pivot and
//            release time; velocity and settle time; spin and the age it is hidden at; hinge, gravity, sink and what
//            holds it: -2 standing, -1 in flight, else the age it stopped at), then ceil(n / 4) of wear, a float a shard.
//   SKINNED  skinned bodies (people, animals). Pose data: [joint count j, pose slack in metres, 0, 0], then j joints
//            of three vec4f (the rows of the 3x4 matrix taking the bind pose to the posed one, in the type's frame), then
//            j posed spheres (a vec4f each: where joint k's bound lies and its radius, slack included; a radius below 0
//            hides the joint, and every point it carries most). A point reads the skin stream (four joints, four unorm
//            weights; all zero: joint 0 alone). A cluster's part is its dominant joint: its spheres are carried by that
//            joint's matrix and grown by the slack; WHOLE bounds the posed joint spheres. A count of 0 is the type as
//            baked. js/wgsl/skinned-pose.js writes this data.
// Hook points, declared for the families that bring them (a kind without its functions is never drawn):
//   RIDER    things that ride another body's posed surface: a ship on her own posed assembly, her lines and let-go
//            iron with her. A point reads the rider stream (the source vertex it rides) and is placed where that vertex
//            is posed. Brought by the ships: js/wgsl/ship-kinds.js has its pose data.
//   WIND     bodies the wind moves (js/wgsl/continuum-wind.js defines it and its pose data). A tree bends by the bones
//            of its skeleton, stepped as damped springs by its family's pass; a point reads the wind stream (its two
//            bones and the first's share, its leaf's flutter phase) and goes where its bones take it, near and far
//            alike. A sward drapes over the ground and bends by its blades: the stream is its sway weight | its plant's
//            phase << 16. Either may stand felled or wounded.
//   DRAPED   a whole vessel posed per vertex from her record alone: canvas brailed to its yards by her furl, oars swept
//            through their stroke, helm swung. Brought by the ships: js/wgsl/ship-kinds.js has its pose data.
//   HEIGHTFIELD  the land. Shares only the core test, the scene scalar, the census and the pipeline family: its pieces
//            are cut by their own select over a height grid (js/land-continuum.js), never through this dispatch.
import { FRACTURE_GRAVITY } from '../ship-fracture.js';
import { SIM_CLOCK_LOOP_S } from './common.js';
import { CONTINUUM_KIND, CONTINUUM_HEADER, CONTINUUM_STREAMS } from '../continuum-format.js';
import { CITY_TYPE } from '../old-world-buildings.js';
import { HUMAN_MORPH_WGSL } from './human-morph.js';

const continuumKindsDefined = new Map();
// A kind's two functions, named continuum<Name>Pose and continuum<Name>Sphere in `wgsl` (a function, written when a
// module is, so it may read constants loaded later in the bundle), plus optional `errorScale: true` for
// continuum<Name>ErrorScale(record, data, toEye)->f32 when a pose kind's surface orientation foreshortens relief error.
export function defineContinuumKind(kind, { name, wgsl, errorScale = false }) {
  if (!Object.values(CONTINUUM_KIND).includes(kind)) throw Error(`No such continuum pose kind: ${kind}`);
  if (continuumKindsDefined.has(kind)) throw Error(`The continuum's ${name} kind is defined twice`);
  continuumKindsDefined.set(kind, { kind, name, wgsl, errorScale });
}
export const continuumKinds = () => [...continuumKindsDefined.values()].sort((a, b) => a.kind - b.kind);

// The dispatch every pass calls: by the record's kind, to the kinds defined.
export function continuumKindsWGSL(kinds = continuumKinds()) {
  const cases = (call) => kinds.map(({ kind, name }) => `case ${kind}u:{out=continuum${name}${call};}`).join('');
  const scaleCases = kinds.filter((k) => k.errorScale).map(({ kind, name }) => `case ${kind}u:{out=continuum${name}ErrorScale(record,data,toEye);}`).join('');
  return kinds.map(({ wgsl }) => wgsl()).join('\n') + /* wgsl */`
// The eye, in the scene's frame, and the focal length in pixels: what a cut is judged by, and a pose may read (a bare
// crown's leaves stand for the twigs its cut has dropped, js/wgsl/continuum-wind.js).
fn continuumEye()->vec3f { return F.camPos.xyz-continuumShift(); }
fn continuumFocal()->f32 { return F.screen.y/max(2.0*length(F.camUp.xyz),1e-4); }
fn continuumPose(record:ContinuumRecord,part:u32,vertex:u32,p:ContinuumPosed)->ContinuumPosed {
  var out=p;let data=continuumKindData(record);
  switch(continuumKindOf(record)){${cases('Pose(record,data,part,vertex,p)')}default:{out.hidden=true;}}
  return out;
}
fn continuumSphere(record:ContinuumRecord,part:u32,sphere:vec4f)->vec4f {
  var out=vec4f(sphere.xyz,-1.0);let data=continuumKindData(record);
  switch(continuumKindOf(record)){${cases('Sphere(record,data,part,sphere)')}default:{}}
  return out;
}
fn continuumErrorScale(record:ContinuumRecord,toEye:vec3f)->f32 {
  var out=1.0;${scaleCases ? `let data=continuumKindData(record);switch(continuumKindOf(record)){${scaleCases}default:{}}` : ''}
  return out;
}
`;
}

defineContinuumKind(CONTINUUM_KIND.RIGID, {
  name: 'Rigid',
  wgsl: () => /* wgsl */`
fn continuumRigidPose(record:ContinuumRecord,data:u32,part:u32,vertex:u32,p:ContinuumPosed)->ContinuumPosed {
  // 100% GPU animated rotating windmill sails (live wind speed F.windP[0].z) and watermill paddle wheels,
  // running inside continuumRigidPose so color, depth prepass, shadow map, and water captures match bit-for-bit!
  if(continuumAtlas[${CONTINUUM_HEADER.typeCount}u]>${Math.max(CITY_TYPE.WINDMILL, CITY_TYPE.WATERMILL)}u&&!continuumFlagged(record,CONTINUUM_BROKEN)){
    let model=continuumTypeOf(record);
    if(model==${CITY_TYPE.WINDMILL}u&&p.position.z< -2.76&&p.position.y>2.25){
      let windSpd=F.windP[0].z;
      let omega=clamp((windSpd-0.4)*0.14,0.0,1.55);
      let ang=F.camPos.w*omega+f32(record.tag.z&255u)*0.09;
      let cA=cos(ang);let sA=sin(ang);
      let dx=p.position.x;let dy=p.position.y-6.12;
      var out=p;
      out.position=vec3f(dx*cA-dy*sA,6.12+dx*sA+dy*cA,p.position.z);
      out.normal=vec3f(p.normal.x*cA-p.normal.y*sA,p.normal.x*sA+p.normal.y*cA,p.normal.z);
      return out;
    }
    if(model==${CITY_TYPE.WATERMILL}u&&p.position.x>4.65&&p.position.y<3.78&&p.position.z<3.20){
      let ang=F.camPos.w*0.85+f32(record.tag.z&255u)*0.11;
      let cA=cos(ang);let sA=sin(ang);
      let dy=p.position.y-1.30;let dz=p.position.z-0.50;
      var out=p;
      out.position=vec3f(p.position.x,1.30+dy*cA-dz*sA,0.50+dy*sA+dz*cA);
      out.normal=vec3f(p.normal.x,p.normal.y*cA-p.normal.z*sA,p.normal.y*sA+p.normal.z*cA);
      return out;
    }
  }
  return p;
}
fn continuumRigidSphere(record:ContinuumRecord,data:u32,part:u32,sphere:vec4f)->vec4f { return sphere; }
`,
});

defineContinuumKind(CONTINUUM_KIND.SHARDED, {
  name: 'Sharded',
  wgsl: () => /* wgsl */`
fn continuumShardedRotate(v:vec3f,axis:vec3f,c:f32,s:f32)->vec3f { return v*c+cross(axis,v)*s+axis*dot(axis,v)*(1.0-c); }
// Where a point of shard 'shard' is now, in the type's own frame.
fn continuumShardedFlight(data:u32,shard:u32,p:ContinuumPosed)->ContinuumPosed {
  var pose=p;
  let count=u32(continuumPoses[data].y);
  if(shard<count){let wear=continuumPoses[data+1u+count*4u+shard/4u];pose.wear=abs(wear[shard%4u]);}
  let at=data+1u+shard*4u;
  let motion=continuumPoses[at+3u];
  if(shard>=count||motion.w< -1.5){return pose;}
  let origin=continuumPoses[at];let flight=continuumPoses[at+1u];let spinHide=continuumPoses[at+2u];
  // The frame clock starts again every ${SIM_CLOCK_LOOP_S} s; no flight lasts that long.
  var clock=F.camPos.w-continuumPoses[data].x;
  if(clock<0.0){clock+=${SIM_CLOCK_LOOP_S.toFixed(1)};}
  let age=select(max(0.0,clock-origin.w),motion.w,motion.w>=0.0);
  if(spinHide.w>=0.0&&age>=spinHide.w){pose.hidden=true;return pose;}
  let settle=flight.w;let hinge=motion.x;let rate=length(spinHide.xyz);
  let free=max(0.0,min(age,settle)-hinge);let held=min(age,hinge);
  var angle=rate*free;
  if(hinge>0.0){angle+=0.5*rate*held*held/hinge;}
  let drop=0.5*${FRACTURE_GRAVITY}*motion.y*free*free+motion.z*max(0.0,age-settle);
  var relative=p.position-origin.xyz;
  if(rate>1e-5){
    let axis=spinHide.xyz/rate;let ca=cos(angle);let sa=sin(angle);
    relative=continuumShardedRotate(relative,axis,ca,sa);
    pose.normal=continuumShardedRotate(p.normal,axis,ca,sa);
  }
  pose.position=origin.xyz+relative+flight.xyz*free-vec3f(0.0,drop,0.0);
  return pose;
}
fn continuumShardedPose(record:ContinuumRecord,data:u32,part:u32,vertex:u32,p:ContinuumPosed)->ContinuumPosed {
  var pose=continuumShardedFlight(data,part,p);
  let count=u32(continuumPoses[data].y);
  // Hide internal raw-cut faces of standing blocks until an adjacent piece actually breaks away (positive wear).
  if(part>0u&&part<count&&continuumPoses[data+1u+part*4u+3u].w< -1.5){
    let rawWear=continuumPoses[data+1u+count*4u+part/4u][part%4u];
    if(rawWear<=0.0&&continuumSurfaceWear(vertex)>0.0){pose.hidden=true;}
  }
  return pose;
}
// A shard's sphere is carried with its centre; a shard turns about its pivot, which keeps the radius. The whole
// instance is the type's sphere, its record's reach taking in its pieces in the air and on the ground.
fn continuumShardedSphere(record:ContinuumRecord,data:u32,part:u32,sphere:vec4f)->vec4f {
  if(part==CONTINUUM_WHOLE){return sphere;}
  var at:ContinuumPosed;at.position=sphere.xyz;at.normal=vec3f(0.0,1.0,0.0);at.hidden=false;at.wear=0.0;at.thinned=0.0;
  let posed=continuumShardedFlight(data,part,at);
  return vec4f(posed.position,select(sphere.w,-1.0,posed.hidden));
}
`,
});

defineContinuumKind(CONTINUUM_KIND.SKINNED, {
  name: 'Skinned',
  wgsl: () => {
    const skin = CONTINUUM_STREAMS.find((s) => s.name === 'skin');
    const wind = CONTINUUM_STREAMS.find((s) => s.name === 'wind');
    return HUMAN_MORPH_WGSL + /* wgsl */`
// Joint j's matrix, its three rows as the columns of a mat3x4f, so that vec4f(p, 1) * m is the posed point.
fn continuumSkinnedJoint(data:u32,count:u32,j:u32)->mat3x4f {
  let at=data+1u+min(j,count-1u)*3u;
  return mat3x4f(continuumPoses[at],continuumPoses[at+1u],continuumPoses[at+2u]);
}
fn humanHairFitPoint(p:vec3f,spareY:u32,spareZ:u32)->vec3f {
  if((spareZ&1u)==0u||(spareY&0x80000000u)==0u){return p;}
  let female=(spareZ&2u)!=0u;
  let isBeard=(spareY&0x40000000u)!=0u;
  let p0=f32(i32(spareY&255u)-128);
  let p1=f32(i32((spareY>>8u)&255u)-128);
  let p2=f32(i32((spareY>>16u)&255u)-128);
  var q=p;
  if(isBeard){
    // Anchor on sailor-male's exact reference philtrum/upper lip (1.582 m) so the moustache seats flush while lower
    // jaw, cheeks, and chin adapt smoothly to wider/square or forward-jutting jaws without floating lips or clipping.
    let lipY=1.582;
    let chinT=smoothstep(lipY-0.004,lipY-0.042,p.y);
    let cheekT=smoothstep(lipY+0.012,lipY-0.020,p.y)*smoothstep(0.024,0.048,abs(p.x));
    let jawW=max(chinT,cheekT);
    q.x+=p.x*(p0*(1.0/250.0))*jawW;
    q.z+=(p1*0.0005)*chinT;
    q.y+=(p.y-lipY)*(p2*(1.0/250.0))*chinT;
  }else{
    let crownY=select(1.7714,1.7018,female);
    let midZ=select(0.0328,-0.0250,female);
    q.x+=p.x*(p0*(1.0/250.0));
    q.z+=(p.z-midZ)*(p1*(1.0/250.0));
    let foreMask=smoothstep(midZ+0.008,midZ+0.068,p.z)*smoothstep(crownY-0.13,crownY-0.05,p.y);
    q.z+=(p2*0.0005)*foreMask;
  }
  return q;
}
fn continuumSkinnedPose(record:ContinuumRecord,data:u32,part:u32,vertex:u32,p:ContinuumPosed)->ContinuumPosed {
  let count=u32(continuumPoses[data].x);
  if(count==0u){return p;}
  let joints=continuumStreamWord(${CONTINUUM_HEADER.skin}u,${skin.bit}u,${skin.words}u,vertex,0u);
  let packed=continuumStreamWord(${CONTINUUM_HEADER.skin}u,${skin.bit}u,${skin.words}u,vertex,1u);
  let weights=select(unpack4x8unorm(packed),vec4f(1.0,0.0,0.0,0.0),packed==0u);
  var m=mat3x4f(vec4f(0.0),vec4f(0.0),vec4f(0.0));
  var lead=0u;
  for(var k=0u;k<4u;k++){
    if(weights[k]>0.0){m+=continuumSkinnedJoint(data,count,(joints>>(8u*k))&255u)*weights[k];}
    if(weights[k]>weights[lead]){lead=k;}
  }
  m=m*(1.0/max(weights.x+weights.y+weights.z+weights.w,1e-6));
  var out=p;
  let isLashBrow=(record.spare.y&0x20000000u)!=0u;
  let hasPheno=(record.spare.w&HUMAN_MORPH_PHENO_TAIL_BIT)!=0u;
  let phenoBase=data+1u+count*4u;
  var fittedPos=select(humanHairFitPoint(p.position,record.spare.y,record.spare.z),p.position,isLashBrow);
  // Rigidly anchor physical 3D eyelashes & layered 3D eyebrows onto every body's measured rest eyeball centers
  // (rawRef = faceX, eyeY, eyeZ, ipdHalf) without distorting the 13.2/13.4 mm palpebral aperture width!
  if(isLashBrow&&hasPheno){
    let meshFemale=(record.spare.y&0x10000000u)!=0u;
    let refEye=select(vec4f(0.0006,1.6502,0.0655,0.0390),vec4f(-0.0002,1.5695,0.0646,0.0340),meshFemale);
    let rawRefLB=continuumPoses[phenoBase+16u];
    if(rawRefLB.w>0.01){
      let sideSgn=select(-1.0,1.0,fittedPos.x>=0.0);
      fittedPos=vec3f(
        fittedPos.x+(rawRefLB.x-refEye.x)+sideSgn*(rawRefLB.w-refEye.w),
        fittedPos.y+(rawRefLB.y-refEye.y),
        fittedPos.z+(rawRefLB.z-refEye.z)
      );
    }
  }
  var morphed:HumanMorphed;
  if(hasPheno){
    let isHairV=(record.spare.w&HUMAN_MORPH_HAIR_STRAND_BIT)!=0u;
    let femaleV=(record.spare.z&2u)!=0u;
    let hairRef=select(vec4f(-0.0074,1.6477,0.1204,0.0379),vec4f(-0.0037,1.5867,0.0528,0.0330),femaleV);
    let rawRef=continuumPoses[phenoBase+16u];
    let faceRef=select(select(hairRef,rawRef,rawRef.w>0.01),hairRef,isHairV&&!isLashBrow);
    let hasMusc=(record.spare.w&HUMAN_MORPH_SKELETON_BIT)==0u&&!isHairV;
    var m0=vec4f(0.0);var m1=vec4f(0.0);var m2=vec4f(0.0);var m3=vec4f(0.0);
    if(hasMusc){
      m0=continuumPoses[phenoBase+17u];
      m1=continuumPoses[phenoBase+18u];
      m2=continuumPoses[phenoBase+19u];
      m3=continuumPoses[phenoBase+20u];
    }
    let bio=HumanBiometricsGPU(
      continuumPoses[phenoBase],continuumPoses[phenoBase+1u],continuumPoses[phenoBase+2u],continuumPoses[phenoBase+3u],
      continuumPoses[phenoBase+4u],continuumPoses[phenoBase+5u],continuumPoses[phenoBase+6u],continuumPoses[phenoBase+7u],
      continuumPoses[phenoBase+14u],continuumPoses[phenoBase+15u],faceRef,m0,m1,m2,m3
    );
    morphed=humanBiometricsMorphPosNrm(fittedPos,p.normal,record.spare.z,record.spare.w,bio);
  }else{
    morphed=humanMorphPosNrm(fittedPos,p.normal,record.spare.z,record.spare.w);
  }
  var bodyPos=humanBodyUnderClothInset(morphed.pos,morphed.nrm,record.spare.z,record.spare.w);
  var bodyNrm=morphed.nrm;
  let windWord=continuumStreamWord(${CONTINUUM_HEADER.wind}u,${wind.bit}u,${wind.words}u,vertex,0u);
  // Root-anchored 3D genomic hair curl / kink helix (1A straight -> 2B waves -> 3B ringlets -> 4C coils); skipped on lashes/brows.
  if(!isLashBrow&&hasPheno&&(record.spare.w&HUMAN_MORPH_HAIR_STRAND_BIT)!=0u&&windWord!=0u){
    let hairCurl=continuumPoses[phenoBase+12u].x;
    let flexC=f32(windWord&65535u)*(1.0/65535.0);
    if(hairCurl>0.22&&flexC>0.01){
      let curlW=smoothstep(0.22,0.95,hairCurl);
      let phaseC=f32(windWord>>16u)*(6.2831853/65535.0)+f32(record.tag.z&1023u)*0.371;
      let rootW=smoothstep(0.02,0.34,flexC);
      let freq=mix(14.0,46.0,curlW);
      let amp=mix(0.0018,0.0078,curlW)*rootW;
      let ang=fittedPos.y*freq+phaseC*3.0;
      let coil=vec3f(cos(ang),0.22*sin(ang*1.5),sin(ang))*amp;
      let shrinkW=smoothstep(0.55,0.95,hairCurl)*rootW;
      let femaleC=(record.spare.z&2u)!=0u;
      let headMid=vec3f(0.0,select(1.66,1.59,femaleC),select(0.01,-0.02,femaleC));
      let outDir=normalize(bodyPos-headMid+vec3f(0.0,0.001,0.0));
      let isBeardV=(record.spare.y&0x40000000u)!=0u;
      // Coiled 4A-4C scalp strands lift slightly with natural spring shrinkage & crown volume (zero skull clipping!).
      let loft=select(outDir*(shrinkW*0.011)+vec3f(0.0,shrinkW*0.012,0.0),outDir*(shrinkW*0.004),isBeardV);
      var dCoil=coil+loft;
      let inC=dot(dCoil,outDir);
      if(inC<0.0){dCoil-=outDir*inC*0.92;}
      bodyPos+=dCoil;
      bodyNrm=normalize(bodyNrm+coil*22.0);
    }
  }
  out.position=vec4f(bodyPos,1.0)*m;
  out.normal=normalize(vec4f(bodyNrm,0.0)*m);
  out.hidden=continuumPoses[data+1u+count*3u+min((joints>>(8u*lead))&255u,count-1u)].w<0.0;
  // Individual 3D teeth in living human mouths: deterministic age/1550s missing-tooth collapse in vertex shader (TBDR-safe vertex hide).
  // Matches humanSkeleton206Stand tooth-for-tooth via shared humanToothMissing(identity, age, isUpper, isLeft, rank).
  if(!out.hidden&&count==93u&&(record.spare.z&1u)!=0u&&(record.spare.w&HUMAN_MORPH_HAIR_STRAND_BIT)==0u&&p.position.y>1.25&&vertex!=CONTINUUM_NO_VERTEX){
    let tUV=continuumUV(vertex);
    if(tUV.x>=0.465&&tUV.x<0.633&&tUV.y>=0.810&&tUV.y<=0.986){
      let tSlot=min(u32(floor((tUV.x-0.465)*(14.0/0.168))),13u);
      let tLeft=tSlot>=7u;
      let tRank=select(7u-tSlot,tSlot-6u,tLeft);
      let tUpper=tUV.y>=0.898;
      if(humanToothMissing(record.spare.z>>2u,humanDentalAge(record.spare.w),tUpper,tLeft,tRank)){
        out.hidden=true;
      }
    }
  }
  if(!out.hidden){
    let wLen=length(F.windP[0].xy);
    let wDir=select(vec2f(0.8,0.6),F.windP[0].xy/max(wLen,1e-4),wLen>1e-4);
    let speed=clamp(F.windP[0].z,0.0,22.0);
    let t=F.camPos.w;
    let motion=continuumPoses[data].zw;
    if(windWord!=0u){
      let flex=f32(windWord&65535u)/65535.0;
      if(flex>0.0){
        let isHairStrandW=(record.spare.w&HUMAN_MORPH_HAIR_STRAND_BIT)!=0u;
        let isGarment=!isHairStrandW&&p.position.y<1.47;
        let phase=f32(windWord>>16u)/65535.0*6.2831853+f32(record.tag.z&1023u)*0.173;
        let gust=0.68+0.32*sin(dot(record.place.xz,wDir)*0.16-t*(1.5+speed*0.20)+phase);
        let pushCap=select(0.055,0.026,isGarment);
        let push=min(pushCap,(0.004+speed*select(0.0034,0.0019,isGarment))*gust);
        let wave=sin(p.position.y*14.0-t*(4.2+speed*0.42)+phase*2.1)*0.0024*select(1.0,1.35,isGarment);
        let flutter=vec3f(
          sin(t*(4.1+speed*0.40)+phase*3.1)*0.0038+wDir.x*wave,
          cos(t*(3.4+speed*0.32)+phase*2.3)*(0.0020+push*0.12),
          cos(t*(3.8+speed*0.38)+phase*2.7)*0.0038+wDir.y*wave
        );
        var delta=(vec3f(wDir.x*push+motion.x,flutter.y-push*0.15,wDir.y*push+motion.y)+vec3f(flutter.x,0.0,flutter.z))*flex;
        if(isGarment){
          // Never allow wind/stride sway to push garment cloth INWARD through legs, hips, or torso skin!
          let inwardCloth=dot(delta,out.normal);
          if(inwardCloth<0.0){delta-=out.normal*inwardCloth*0.95;}
        }else{
          // Deflect only inward wind/motion delta tangentially around the posed head core so rest-pose strands never puff
          // outward into a halo, while strong wind slides around the face instead of clipping into it.
          let headSph=continuumPoses[data+1u+count*3u+min(9u,count-1u)];
          if(headSph.w>0.0){
            let restRel=out.position-headSph.xyz;
            let restR=length(restRel);
            if(restR>1e-4){
              let radDir=restRel/restR;
              let inward=dot(delta,radDir);
              if(inward<0.0&&restR<0.125){delta-=radDir*inward;}
            }
            let movedRel=restRel+delta;
            let movedR=length(movedRel);
            let minR=min(restR,0.086);
            if(movedR<minR&&movedR>1e-4){delta+=(minR-movedR)*(movedRel/movedR);}
          }
        }
        out.position+=delta;
        out.normal=normalize(out.normal+vec3f(delta.x,delta.y*0.4,delta.z)*1.8);
      }
    }else if(p.position.y>0.24&&p.position.y<1.26&&abs(p.position.x)<0.28){
      // Subtle GPU wind & stride secondary ripple on flared skirts, aprons, and coat tails of dressed bodies.
      // Strictly flared fabric (radXZ > 0.145) and clamped outward/tangential so legs, hands, and torso never clip.
      let radXZ=length(p.position.xz);
      let skirtMask=smoothstep(0.145,0.235,radXZ)*smoothstep(0.24,0.34,p.position.y)*(1.0-smoothstep(0.92,1.24,p.position.y));
      let strideAmp=min(length(motion)*18.0,1.0);
      let breezeAmp=clamp(0.0025+speed*0.00095+strideAmp*0.0045,0.0,0.014)*skirtMask;
      if(breezeAmp>1e-4){
        let phase=f32(record.tag.z&1023u)*0.317+(p.position.x*9.0+p.position.z*7.0);
        let ripple=sin(p.position.y*15.5-t*(3.6+speed*0.34)+phase);
        let ripple2=cos(p.position.y*23.0-t*(5.1+speed*0.44)-phase*1.3)*0.45;
        var delta=vec3f(wDir.x,0.0,wDir.y)*(breezeAmp*(0.45+0.55*ripple))+vec3f(motion.x,0.0,motion.y)*(skirtMask*0.28)+out.normal*(breezeAmp*0.35*(ripple+ripple2));
        let inward=dot(delta,out.normal);
        if(inward<0.0){delta-=out.normal*inward*0.96;}
        out.position+=delta;
        out.normal=normalize(out.normal+vec3f(delta.x,delta.y*0.25,delta.z)*2.4);
      }
    }
  }
  return out;
}
// A part's sphere rides its joint, as far as the joint's matrix stretches it, grown by the pose slack; the whole is the
// sphere about the posed joints' spheres.
fn continuumSkinnedSphere(record:ContinuumRecord,data:u32,part:u32,sphere:vec4f)->vec4f {
  let count=u32(continuumPoses[data].x);
  if(count==0u){return sphere;}
  let spheres=data+1u+count*3u;
  if(part==CONTINUUM_WHOLE){
    var lo=vec3f(1e30);var hi=vec3f(-1e30);
    for(var k=0u;k<count;k++){let s=continuumPoses[spheres+k];if(s.w>=0.0){lo=min(lo,s.xyz-vec3f(s.w));hi=max(hi,s.xyz+vec3f(s.w));}}
    if(lo.x>hi.x){return vec4f(sphere.xyz,-1.0);}
    let centre=(lo+hi)*0.5;
    return vec4f(centre,length(hi-centre));
  }
  let j=min(part,count-1u);
  if(continuumPoses[spheres+j].w<0.0){return vec4f(sphere.xyz,-1.0);}
  let m=continuumSkinnedJoint(data,count,j);
  let stretch=max(max(length(vec3f(m[0].x,m[1].x,m[2].x)),length(vec3f(m[0].y,m[1].y,m[2].y))),length(vec3f(m[0].z,m[1].z,m[2].z)));
  let mGrow=select(1.0,1.24,(record.spare.z&1u)!=0u);
  return vec4f(vec4f(sphere.xyz,1.0)*m,sphere.w*stretch*mGrow+continuumPoses[data].y);
}
`;
  },
});
