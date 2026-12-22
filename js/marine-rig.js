// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import {gltfQuatMultiply,gltfMatMultiply} from './gltf.js';
import {MARINE_RIG_MAX_NODES,MARINE_RIG_MAX_JOINTS} from './wgsl/dolphins.js';

export const MARINE_SWIM_PERIOD=5.2;

// Root depth is relative to the local sea. Blend propulsion into a restrained
// airborne stroke instead of changing 80% of the pose on a single frame. The
// emergence range is authored; it is not a measured cetacean gait model.
export function marineStrokeAmplitude(depth){
  if(!Number.isFinite(depth))throw Error('Invalid marine rig depth');
  const t=Math.max(0,Math.min(1,(depth+.5)/2));
  return 1-.8*t*t*(3-2*t);
}

function marineRigSpec(model){
  const animator=model?.skin?.animator,normalization=model?.normalization;
  if(!animator||!normalization)throw Error('Marine rig needs a skinned, normalized model');
  const {scale,headSign,sourceCentre}=normalization;
  if(!Number.isFinite(scale)||scale<=0||![1,-1].includes(headSign)||sourceCentre?.length!==3||!sourceCentre.every(Number.isFinite))throw Error('Invalid marine rig normalization');
  animator.sample(null,0);
  const direction=headSign===1?-1:1,axes=[direction,1,direction],C=new Float32Array(16),inverseC=new Float32Array(16);
  for(let i=0;i<3;i++){
    C[i*5]=scale*axes[i];C[12+i]=-sourceCentre[i]*scale*axes[i];
    inverseC[i*5]=axes[i]/scale;inverseC[12+i]=sourceCentre[i];
  }
  C[15]=inverseC[15]=1;
  const channels=[];
  const channel=(name,axis,amplitude,phase,bias=0)=>{
    const node=animator.names.indexOf(name);if(node<0)throw Error('Missing whale rig joint: '+name);
    const restWorld=animator.world[node],localAxis=[0,1,2].map(i=>restWorld[i*4+axis]*axes[axis]);
    const length=Math.hypot(...localAxis);for(let i=0;i<3;i++)localAxis[i]/=length;
    channels.push({node,axis:localAxis,amplitude,phase,bias});
  };
  // Convert the model-space transverse X axis into each native bone's rest
  // frame. These arbitrary Meshy bone axes are not interchangeable with X.
  for(const [index,name]of ['008','007','006','005','004'].entries())
    channel('Bone_'+name,0,[.035,.060,.090,.110,.090][index],-index*.28);
  // Both flippers move gently as foils; their distal joints flex less than
  // their roots. Opposite longitudinal rotations produce a paired stroke.
  channel('Bone_011',2,.055,1.3);channel('Bone_014',2,-.055,1.3);
  channel('Bone_010',2,.025,.95);channel('Bone_013',2,-.025,.95);
  return {animator,C,inverseC,channels};
}

// Packs the whale's static rest skeleton, topological hierarchy, inverse bind matrices,
// change-of-basis C/inverseC, and swimming channel axes into a single static std430 buffer
// uploaded ONCE to WebGPU (`seaStandCS` evaluates the full 18-bone rig on the GPU every frame).
export function packMarineRigGpu(model){
  const {animator,C,inverseC,channels}=marineRigSpec(model);
  const nodeCount=animator.names.length,jointCount=animator.joints.length;
  if(nodeCount>MARINE_RIG_MAX_NODES||jointCount>MARINE_RIG_MAX_JOINTS)throw Error('Marine rig exceeds GPU static buffer limits');
  // Topological parent-before-child ordering so seaStandCS computes world matrices in one forward loop.
  const topo=[],nodeToTopo=new Int32Array(nodeCount).fill(-1),visited=new Uint8Array(nodeCount);
  const visit=(n)=>{
    if(visited[n])return;
    visited[n]=1;
    const p=animator.parent[n];
    if(p>=0)visit(p);
    nodeToTopo[n]=topo.length;
    topo.push(n);
  };
  for(let i=0;i<nodeCount;i++)visit(i);
  const chanByNode=new Map(channels.map(ch=>[ch.node,ch]));
  const totalFloats=16+16+4+MARINE_RIG_MAX_JOINTS+MARINE_RIG_MAX_NODES*20+MARINE_RIG_MAX_JOINTS*16;
  const buf=new ArrayBuffer(totalFloats*4),f=new Float32Array(buf),u=new Uint32Array(buf);
  f.set(C,0);
  f.set(inverseC,16);
  u.set([nodeCount,jointCount,0,0],32);
  for(let j=0;j<jointCount;j++)u[36+j]=nodeToTopo[animator.joints[j]];
  const nodesOff=36+MARINE_RIG_MAX_JOINTS;
  for(let ti=0;ti<nodeCount;ti++){
    const n=topo[ti],at=nodesOff+ti*20,rest=animator.rest[n],ch=chanByNode.get(n);
    const p=animator.parent[n],pTopo=p>=0?nodeToTopo[p]:-1;
    f.set(rest.r,at);
    f.set(rest.t,at+4);
    f.set(rest.s,at+8);
    if(ch){
      f.set([ch.axis[0],ch.axis[1],ch.axis[2],ch.amplitude],at+12);
      f.set([ch.phase,ch.bias,pTopo,0],at+16);
    }else{
      f.set([0,0,0,0],at+12);
      f.set([0,0,pTopo,0],at+16);
    }
  }
  const invOff=nodesOff+MARINE_RIG_MAX_NODES*20;
  f.set(animator.inverseBinds.subarray(0,jointCount*16),invOff);
  return f;
}

// The straight sperm whale has an 18-bone SmartRig and no authored clips.
// Preserve its neutral bind shape; the existing posterior chain carries a
// travelling dorsoventral stroke with a growing amplitude toward the flukes.
export function createMarineRig(model){
  const {animator,C,inverseC,channels}=marineRigSpec(model);
  const palette=new Float32Array(animator.joints.length*16),views=animator.joints.map((_,i)=>palette.subarray(i*16,i*16+16));
  const rawViews=animator.joints.map((_,i)=>animator.palette.subarray(i*16,i*16+16)),matrix=new Float32Array(16),delta=new Float32Array(4);
  function update(time,amplitude=1){
    if(!Number.isFinite(time)||!Number.isFinite(amplitude))throw Error('Invalid marine rig time or amplitude');
    const strength=Math.max(0,Math.min(1,amplitude)),phase=((time%MARINE_SWIM_PERIOD)+MARINE_SWIM_PERIOD)%MARINE_SWIM_PERIOD/MARINE_SWIM_PERIOD*Math.PI*2;
    for(let i=0;i<animator.pose.length;i++){
      animator.pose[i].t.set(animator.rest[i].t);animator.pose[i].r.set(animator.rest[i].r);animator.pose[i].s.set(animator.rest[i].s);
    }
    for(const motion of channels){
      const half=(motion.bias+Math.sin(phase+motion.phase)*motion.amplitude)*strength*.5,s=Math.sin(half);
      delta[0]=motion.axis[0]*s;delta[1]=motion.axis[1]*s;delta[2]=motion.axis[2]*s;delta[3]=Math.cos(half);
      gltfQuatMultiply(animator.pose[motion.node].r,animator.rest[motion.node].r,delta);
    }
    animator.update();
    // Vertices are already metre-scaled and reoriented by the loader. A raw
    // source-space skin matrix must undergo the same change of basis.
    for(let i=0;i<views.length;i++){gltfMatMultiply(matrix,C,rawViews[i]);gltfMatMultiply(views[i],matrix,inverseC);}
    return palette;
  }
  update(0,0);
  return {palette,update};
}
