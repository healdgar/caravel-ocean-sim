// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Frozen fa314e7 cloud-resource orchestration and CLOUD_RESOLVE. Only imports
// and the factory name change. The common field/ray shaders stay shared so this
// oracle isolates the depth-target aliasing optimization, not cloud physics.
import { FRAME_WGSL, ATMO_CORE_WGSL } from '../../js/wgsl/common.js';
import { SKY_RENDER_FUNCS } from '../../js/wgsl/sky.js';
import { CLOUD_DENSITY, CLOUD_SHADOW, CLOUD_LIGHT, CLOUD_FIELD_MIPS, CLOUD_SAMPLE, CLOUD_BINDINGS, CLOUD_CAMERA_RAYS } from '../../js/wgsl/clouds.js';
import { CLOUD_MACRO_BYTES, createCloudMacroState, packCloudMacro } from '../../js/clouds.js';

const CLOUD_FRAME_BINDINGS = /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
`;

export async function createReferenceVolumetricClouds({ device, frameUBO, transView, skyView, sampler, computePipe, fieldSize = [128, 64, 128] }) {
  const U = GPUTextureUsage, B = GPUBufferUsage;
  const [densityPipe, lightPipe, shadowPipe, mipPipe, rayPipe, resolvePipe] = await Promise.all([
    computePipe(CLOUD_DENSITY, 'cloud density'),
    computePipe(CLOUD_LIGHT, 'cloud lighting'),
    computePipe(CLOUD_SHADOW, 'cloud shadow'),
    computePipe(CLOUD_FIELD_MIPS, 'cloud field mips'),
    computePipe(FRAME_WGSL + ATMO_CORE_WGSL + CLOUD_FRAME_BINDINGS + SKY_RENDER_FUNCS + CLOUD_SAMPLE + CLOUD_CAMERA_RAYS, 'cloud rays'),
    computePipe(FRAME_WGSL + CLOUD_BINDINGS + CLOUD_RESOLVE, 'cloud resolve'),
  ]);
  const uniform = device.createBuffer({ label:'cloud frame', size:128, usage:B.UNIFORM | B.COPY_DST });
  const bakeUniform = device.createBuffer({ label:'cloud bake', size:32, usage:B.UNIFORM | B.COPY_DST });
  const macroUniform = device.createBuffer({ label:'cloud macro', size:CLOUD_MACRO_BYTES, usage:B.UNIFORM | B.COPY_DST });
  const data = new Float32Array(32), bake = new Float32Array(8), macro = new Float32Array(CLOUD_MACRO_BYTES / 4), previous = new Float32Array(19);
  const macroState = createCloudMacroState();
  const levels = 4;
  const shadowSize = 256;
  const volume = label => device.createTexture({ label, dimension:'3d', size:fieldSize,
    mipLevelCount:levels, format:'rgba16float', usage:U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC });
  const density = volume('cloud density field'), lighting = volume('cloud light field');
  const shadowMap = device.createTexture({ label:'cloud shadow map', size:[shadowSize,shadowSize], format:'rgba16float',
    usage:U.TEXTURE_BINDING | U.STORAGE_BINDING | U.COPY_SRC });
  const shadowGrid = device.createBuffer({ label:'cloud shadow grid', size:shadowSize*shadowSize*4, usage:B.STORAGE });
  const fieldSampler = device.createSampler({ magFilter:'linear', minFilter:'linear', mipmapFilter:'linear',
    addressModeU:'repeat', addressModeV:'clamp-to-edge', addressModeW:'repeat' });
  const shadowSampler = device.createSampler({ magFilter:'linear', minFilter:'linear',
    addressModeU:'repeat', addressModeV:'repeat' });
  const view = (texture, mip) => texture.createView({ baseMipLevel:mip, mipLevelCount:1 });
  const group = (pipe, index, entries) => device.createBindGroup({ layout:pipe.getBindGroupLayout(index),
    entries:entries.map(([binding, resource]) => ({binding,resource})) });
  const volumeEntries = [[0,{buffer:uniform}],[1,density.createView()],[2,lighting.createView()],[3,fieldSampler],[7,{buffer:macroUniform}]];
  const bgDensity = group(densityPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)]]);
  const bgLight = group(lightPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)],[2,fieldSampler],[3,view(lighting,0)]]);
  const bgShadow = group(shadowPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)],[2,fieldSampler],[3,shadowMap.createView()],[4,{buffer:shadowGrid}]]);
  const bgMips = [];
  for(let m=1;m<levels;m++) bgMips.push(group(mipPipe,0,[[0,view(density,m-1)],[1,view(lighting,m-1)],[2,view(density,m)],[3,view(lighting,m)]]));
  const bgRayVolume = group(rayPipe,1,volumeEntries);
  const bgResolveFrame = group(resolvePipe,1,[[0,{buffer:uniform}]]);
  let width=0,height=0,current=0,valid=false,densityDirty=true,lightDirty=true;
  let raw,rawDepth,colors=[],depths=[],rayGroup,resolveGroups=[],skyGroups=[];
  let windX=0,windZ=0,previousWindX=0,previousWindZ=0;
  let lastCoverage=NaN,lastThickness=NaN,lastStorm=NaN,lastBase=NaN,lastDensity=NaN,lastHaze=NaN;
  let lastCirrus=NaN,lastAlto=NaN,lastFrontKind=NaN,lastFrontStr=NaN,lastFrontDist=NaN,lastStormR=NaN;
  let sunX=NaN,sunY=NaN,sunZ=NaN,skyPipeline;

  function resize(w,h,quality) {
    const scale=Math.min(Math.max(0.25,Math.min(1,quality)),1280/w,720/h);
    const nw=Math.max(1,Math.ceil(w*scale)),nh=Math.max(1,Math.ceil(h*scale));
    if(nw===width && nh===height)return;
    width=nw;height=nh;valid=false;
    for(const t of [raw,rawDepth,...colors,...depths])t?.destroy();
    const target=(label,format)=>device.createTexture({label,size:[width,height],format,
      usage:U.TEXTURE_BINDING|U.STORAGE_BINDING|U.COPY_SRC});
    raw=target('cloud raw','rgba16float');rawDepth=target('cloud depth','r32float');
    colors=[target('cloud history A','rgba16float'),target('cloud history B','rgba16float')];
    depths=[target('cloud depth A','r32float'),target('cloud depth B','r32float')];
    rayGroup=group(rayPipe,0,[[0,{buffer:frameUBO}],[1,transView],[2,skyView],[3,sampler],[4,raw.createView()],[5,rawDepth.createView()]]);
    resolveGroups=[0,1].map(i=>group(resolvePipe,0,[[0,{buffer:frameUBO}],[1,raw.createView()],[2,rawDepth.createView()],
      [3,colors[1-i].createView()],[4,depths[1-i].createView()],[5,sampler],[6,colors[i].createView()],[7,depths[i].createView()]]));
    if(skyPipeline)skyGroups=colors.map(t=>group(skyPipeline,1,[[4,t.createView()]]));
  }

  function update(frame,settings,dt) {
    resize(frame[36],frame[37],settings.cloudQuality ?? 0.5);
    const coverage=Math.max(0,Math.min(1,settings.clouds));
    const thickness=Math.max(0.5,Math.min(5,settings.cloudDepth ?? 2.2));
    const storm=Math.max(0,Math.min(1,settings.cloudAnvil ?? 0.15));
    const base=Math.max(0.3,Math.min(5,settings.cloudBase ?? 1.5));
    const optical=Math.max(0.1,Math.min(3,settings.cloudDensity ?? 1));
    densityDirty=coverage!==lastCoverage || thickness!==lastThickness || storm!==lastStorm;
    const lightOffset=frame.length>=132&&frame[115]>.5?96:32;
    const sunChanged=frame[lightOffset]!==sunX || frame[lightOffset+1]!==sunY || frame[lightOffset+2]!==sunZ;
    lightDirty=densityDirty || sunChanged || optical!==lastDensity;
    const mInfo=packCloudMacro(macro,frame,settings,dt,macroState);
    const macroChanged=mInfo.cirrus!==lastCirrus || mInfo.alto!==lastAlto || mInfo.frontKind!==lastFrontKind
      || mInfo.frontStrength!==lastFrontStr || mInfo.frontDistKm!==lastFrontDist || mInfo.s0r!==lastStormR;
    const changed=lightDirty || macroChanged || base!==lastBase || optical!==lastDensity || settings.haze!==lastHaze;
    // Large camera jumps invalidate history; ordinary pitch/roll is reprojected.
    const jump=Math.hypot(frame[16]-previous[16],frame[17]-previous[17],frame[18]-previous[18])>250;
    data.set(previous.subarray(0,16));data[16]=previous[16];data[17]=previous[17];data[18]=previous[18];
    windX-=frame[56]*frame[58]*dt*0.001;windZ-=frame[57]*frame[58]*dt*0.001;
    data[20]=windX;data[21]=windZ;data[22]=previousWindX;data[23]=previousWindZ;
    data[24]=base;data[25]=thickness;data[26]=optical*4.0;data[27]=valid && !changed && !jump ? 1:0;
    data[28]=width;data[29]=height;data[30]=frame[70];data[31]=mInfo.anyActive?1:0;
    device.queue.writeBuffer(uniform,0,data);
    device.queue.writeBuffer(macroUniform,0,macro);
    bake[0]=coverage;bake[1]=thickness;bake[2]=storm;bake[3]=optical;bake[4]=frame[lightOffset];bake[5]=frame[lightOffset+1];bake[6]=frame[lightOffset+2];
    if(lightDirty)device.queue.writeBuffer(bakeUniform,0,bake);
    previous.set(frame.subarray(0,16));previous[16]=frame[16];previous[17]=frame[17];previous[18]=frame[18];
    previousWindX=windX;previousWindZ=windZ;
    lastCoverage=coverage;lastThickness=thickness;lastStorm=storm;lastBase=base;lastDensity=optical;lastHaze=settings.haze;
    lastCirrus=mInfo.cirrus;lastAlto=mInfo.alto;lastFrontKind=mInfo.frontKind;lastFrontStr=mInfo.frontStrength;lastFrontDist=mInfo.frontDistKm;lastStormR=mInfo.s0r;
    sunX=frame[lightOffset];sunY=frame[lightOffset+1];sunZ=frame[lightOffset+2];current=1-current;
    return changed;
  }

  function encode(pass) {
    if(densityDirty){pass.setPipeline(densityPipe);pass.setBindGroup(0,bgDensity);pass.dispatchWorkgroups(...fieldSize.map(n=>Math.ceil(n/4)));}
    if(lightDirty){
      pass.setPipeline(lightPipe);pass.setBindGroup(0,bgLight);pass.dispatchWorkgroups(...fieldSize.map(n=>Math.ceil(n/4)));
      pass.setPipeline(shadowPipe);pass.setBindGroup(0,bgShadow);pass.dispatchWorkgroups(Math.ceil(shadowSize/8),Math.ceil(shadowSize/8));
      pass.setPipeline(mipPipe);
      for(let m=1;m<levels;m++){pass.setBindGroup(0,bgMips[m-1]);pass.dispatchWorkgroups(...fieldSize.map(n=>Math.ceil(Math.max(1,n>>m)/4)));}
    }
    pass.setPipeline(rayPipe);pass.setBindGroup(0,rayGroup);pass.setBindGroup(1,bgRayVolume);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));
    pass.setPipeline(resolvePipe);pass.setBindGroup(0,resolveGroups[current]);pass.setBindGroup(1,bgResolveFrame);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));
    valid=true;densityDirty=false;lightDirty=false;
  }
  return {
    update,encode,
    bindVolume(pipe,sunOnly=false){return group(pipe,1,sunOnly?volumeEntries.filter(([b])=>b!==2&&b!==7):volumeEntries);},
    setSkyPipeline(pipe){skyPipeline=pipe;if(colors.length)skyGroups=colors.map(t=>group(pipe,1,[[4,t.createView()]]));},
    drawSky(pass){pass.setBindGroup(1,skyGroups[current]);},
    get output(){return colors[current];},
    get density(){return density;},
    get historyValid(){return data[27]===1;},
    destroy(){for(const t of [density,lighting,shadowMap,raw,rawDepth,...colors,...depths])t?.destroy();uniform.destroy();bakeUniform.destroy();macroUniform.destroy();shadowGrid.destroy();},
  };
}
export const CLOUD_RESOLVE = /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var rawColor:texture_2d<f32>;
@group(0) @binding(2) var rawDepth:texture_2d<f32>;
@group(0) @binding(3) var history:texture_2d<f32>;
@group(0) @binding(4) var historyDepth:texture_2d<f32>;
@group(0) @binding(5) var linearSampler:sampler;
@group(0) @binding(6) var resolved:texture_storage_2d<rgba16float,write>;
@group(0) @binding(7) var depthOut:texture_storage_2d<r32float,write>;
fn cloudClean4(v:vec4f)->vec4f {
  let bad=(v!=v)|((bitcast<vec4u>(v)&vec4u(0x7fffffffu))>=vec4u(0x7f800000u));
  let safe=select(v,vec4f(0.0),bad);
  return vec4f(clamp(safe.rgb,vec3f(0.0),vec3f(6.0e4)),clamp(safe.a,0.0,1.0));
}
fn cloudScalarFinite(x:f32)->bool {
  return (x==x)&&!(x!=x)&&((bitcast<u32>(x)&0x7fffffffu)<0x7f800000u);
}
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
  let rawDist=textureLoad(rawDepth,p,0).r;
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
  textureStore(resolved,p,result);textureStore(depthOut,p,vec4f(distance));
}
`;
