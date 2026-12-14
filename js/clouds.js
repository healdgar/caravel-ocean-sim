import { FRAME_WGSL, ATMO_CORE_WGSL } from './wgsl/common.js';
import { SHADOW_FRAME } from './wgsl/shadows.js';
import { SKY_RENDER_FUNCS } from './wgsl/sky.js';
import {
  CLOUD_DENSITY, CLOUD_SHADOW, CLOUD_SHADOW_SIZE, CLOUD_LIGHT, CLOUD_FIELD_MIPS,
  CLOUD_SAMPLE, CLOUD_BINDINGS, CLOUD_SHADOW_BINDINGS, CLOUD_CAMERA_RAYS, CLOUD_RESOLVE,
  cloudShaftsWGSL, cloudShaftsCompositeWGSL,
} from './wgsl/clouds.js';

const CLOUD_FRAME_BINDINGS = /* wgsl */ `
@group(0) @binding(0) var<uniform> F:Frame;
@group(0) @binding(1) var transLUT:texture_2d<f32>;
@group(0) @binding(2) var skyLUT:texture_2d<f32>;
@group(0) @binding(3) var sampC:sampler;
`;

export const CLOUD_MACRO_BYTES = 160;

export function createCloudMacroState() {
  return { jetX: 0, jetZ: 0, altoX: 0, altoZ: 0, activeStormCell: null };
}

const cloudClamp01 = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

// Packs multi-layer cirrus/altocumulus wind shear, synoptic front coordinates,
// localized cumulonimbus supercells (0.7-13 km), internal sheet-lightning glow,
// rainbow optics, and island orography into the 160-byte CloudMacro uniform.
export function packCloudMacro(out, frame, settings, dt, state) {
  const coverage = cloudClamp01(settings.clouds);
  const rain = cloudClamp01(settings.rain);
  const thunder = cloudClamp01(settings.thunder);
  const anvil = cloudClamp01(settings.cloudAnvil ?? 0.15);
  const baseKm = Math.max(0.35, Math.min(5, settings.cloudBase ?? 1.5));
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 30) : 0;

  // Surface wind vector (frame[56..58]: unit dirX, dirZ, speed m/s).
  let wx = Number.isFinite(frame[56]) ? frame[56] : 1;
  let wz = Number.isFinite(frame[57]) ? frame[57] : 0;
  const wLen = Math.hypot(wx, wz);
  if (wLen > 1e-4) { wx /= wLen; wz /= wLen; } else { wx = 1; wz = 0; }
  const spd = Number.isFinite(frame[58]) && frame[58] > 0.2 ? frame[58] : 6.0;

  // Real Ekman/thermal-wind vertical shear: mid-level +18 deg (1.45x), upper jet +40 deg (2.25x).
  const cMid = Math.cos(0.314), sMid = Math.sin(0.314);
  const mDirX = wx * cMid - wz * sMid, mDirZ = wx * sMid + wz * cMid;
  const cJet = Math.cos(0.698), sJet = Math.sin(0.698);
  const jDirX = wx * cJet - wz * sJet, jDirZ = wx * sJet + wz * cJet;
  state.altoX -= mDirX * spd * 1.45 * safeDt * 0.001;
  state.altoZ -= mDirZ * spd * 1.45 * safeDt * 0.001;
  state.jetX -= jDirX * spd * 2.25 * safeDt * 0.001;
  state.jetZ -= jDirZ * spd * 2.25 * safeDt * 0.001;

  const frontKind = Number.isFinite(settings.frontKind) ? Math.max(0, Math.min(3, Math.round(settings.frontKind))) : 0;
  const frontStrength = Number.isFinite(settings.frontStrength)
    ? cloudClamp01(settings.frontStrength)
    : (frontKind > 0 ? 0.85 : 0);

  // Explicit cirrus/altocumulus take precedence; otherwise auto-derive natural maritime upper layers
  // whenever the sky isn't explicitly cleared to 0 clouds (preserving exact empty-sky test parity).
  const hasExplicitCirrus = Number.isFinite(settings.cirrus);
  const hasExplicitAlto = Number.isFinite(settings.altocumulus);
  const cirrus = hasExplicitCirrus
    ? cloudClamp01(settings.cirrus)
    : (coverage > 0.001 || frontKind > 0 ? cloudClamp01(0.24 * Math.min(1, coverage / 0.35) * (1 - 0.42 * rain) + (frontKind === 1 ? 0.45 * frontStrength : 0)) : 0);
  const alto = hasExplicitAlto
    ? cloudClamp01(settings.altocumulus)
    : (coverage > 0.001 || frontKind > 0 ? cloudClamp01(0.14 * Math.min(1, coverage / 0.45) * (1 - 0.38 * rain) + (frontKind === 1 ? 0.38 * frontStrength : 0)) : 0);
  const haloStrength = Number.isFinite(settings.haloStrength)
    ? cloudClamp01(settings.haloStrength)
    : (frontKind === 1 ? Math.max(0.75 * frontStrength, cirrus * 0.85) : cirrus * 0.42);
  const cirrusAltKm = Number.isFinite(settings.cirrusAltKm) ? Math.max(7.2, Math.min(13.0, settings.cirrusAltKm)) : 9.6;
  const altoAltKm = Number.isFinite(settings.altoAltKm) ? Math.max(3.2, Math.min(6.8, settings.altoAltKm)) : 4.6;

  // Front direction points FROM clear air INTO the front/storm wall.
  let fDirX = wx, fDirZ = wz;
  if (Number.isFinite(settings.frontAzim)) {
    const rad = (settings.frontAzim * Math.PI) / 180;
    fDirX = Math.sin(rad); fDirZ = -Math.cos(rad);
  } else if (frontKind === 3) {
    // Post-frontal clearing / rainbow sunset: place receding storm wall directly opposite the sun!
    const sx = Number.isFinite(frame[32]) ? frame[32] : 0;
    const sz = Number.isFinite(frame[34]) ? frame[34] : -1;
    const sl = Math.hypot(sx, sz);
    if (sl > 1e-4) { fDirX = -sx / sl; fDirZ = -sz / sl; }
  }
  const frontDistKm = Number.isFinite(settings.frontDist)
    ? settings.frontDist
    : (frontKind === 1 ? 18 : frontKind === 2 ? 11 : frontKind === 3 ? 2.5 : 24);
  const frontWidthKm = Number.isFinite(settings.frontWidthKm)
    ? Math.max(6, settings.frontWidthKm)
    : (frontKind === 1 ? 30 : frontKind === 2 ? 15 : 14);
  // Subtle natural mesoscale breakup on non-overcast skies (zeroed when coverage == 0).
  const macroScale = coverage > 0.001
    ? (Number.isFinite(settings.macroScale) ? cloudClamp01(settings.macroScale) : (1 - Math.max(0, (coverage - 0.78) / 0.22) * 0.65))
    : 0;

  // Localized towering cumulonimbus supercells (0.7 - 13.0 km) positioned in world km.
  const camXKm = (Number.isFinite(frame[16]) ? frame[16] : 0) * 0.001;
  const camZKm = (Number.isFinite(frame[18]) ? frame[18] : 0) * 0.001;
  const wantStormDist = Number.isFinite(settings.stormDist) ? settings.stormDist : 0;
  const autoStorm = frontKind === 2 || (frontKind === 3 && anvil > 0.35) || (anvil > 0.58 && thunder > 0.05 && coverage > 0.25);
  const stormActive = wantStormDist > 0.5 || autoStorm;
  let s0x = 0, s0y = 0, s0z = 0, s0r = 0, s0Top = 0, s0ShX = 0, s0ShZ = 0, s0Rain = 0;
  let s1x = 0, s1y = 0, s1z = 0, s1r = 0, s1Top = 0, s1ShX = 0, s1ShZ = 0, s1Rain = 0;
  state.activeStormCell = null;

  if (stormActive) {
    let stDirX = fDirX, stDirZ = fDirZ;
    if (Number.isFinite(settings.stormAzim)) {
      const sRad = (settings.stormAzim * Math.PI) / 180;
      stDirX = Math.sin(sRad); stDirZ = -Math.cos(sRad);
    }
    const distKm = wantStormDist > 0.5 ? wantStormDist : (frontKind === 3 ? 22.0 : frontKind === 2 ? Math.max(15.0, frontDistKm + 6.0) : 18.0);
    const stormBaseKm = Math.max(0.65, Math.min(1.25, baseKm * 0.88));
    s0x = camXKm + stDirX * distKm;
    s0y = stormBaseKm;
    s0z = camZKm + stDirZ * distKm;
    s0r = 2.4 + anvil * 1.4 + frontStrength * 0.5;
    s0Top = 10.4 + anvil * 2.4;
    s0ShX = jDirX * (2.6 + anvil * 3.0);
    s0ShZ = jDirZ * (2.6 + anvil * 3.0);
    s0Rain = Math.max(0.45, rain, thunder * 0.85, frontKind >= 2 ? 0.88 : 0);

    // Secondary flanking squall cell along the front line for genuine multi-cell storm walls!
    if (frontKind === 2 || (frontKind === 3 && frontStrength > 0.5) || anvil > 0.72) {
      const perpX = -stDirZ, perpZ = stDirX;
      const sideSign = frontKind === 3 ? -1 : 1;
      const latOffset = (s0r * 2.8 + 4.5) * sideSign;
      const d2 = distKm + 7.5;
      s1x = camXKm + stDirX * d2 + perpX * latOffset;
      s1y = stormBaseKm + 0.1;
      s1z = camZKm + stDirZ * d2 + perpZ * latOffset;
      s1r = s0r * 0.78;
      s1Top = s0Top - 1.2;
      s1ShX = s0ShX * 0.85;
      s1ShZ = s0ShZ * 0.85;
      s1Rain = s0Rain * 0.85;
    }
    state.activeStormCell = {
      x: s0x * 1000,
      z: s0z * 1000,
      radiusM: s0r * 1000,
      baseM: stormBaseKm * 1000,
      slot: 0,
    };
  }

  const flashAmt = Number.isFinite(settings.lightningFlash) ? cloudClamp01(settings.lightningFlash) : 0;
  const flashSlot = settings.lightningSlot === 1 && s1r > 0.1 ? 1 : 0;
  const rainbowGain = Number.isFinite(settings.rainbowGain)
    ? Math.max(0, Math.min(2.0, settings.rainbowGain))
    : 1.0;
  const sunsetGlowGain = Number.isFinite(settings.sunsetGlowGain)
    ? Math.max(0, Math.min(2.0, settings.sunsetGlowGain))
    : 1.0;

  // Optional coastal island orographic cap cloud (high-relief islands like Madeira / Saba / Scotland).
  const orog = settings.orogPeakKm;
  const orogX = Number.isFinite(orog?.x) ? orog.x : 0;
  const orogZ = Number.isFinite(orog?.z) ? orog.z : 0;
  const orogR = Number.isFinite(orog?.radiusKm) ? Math.max(0, orog.radiusKm) : 0;
  const orogStr = Number.isFinite(orog?.strength) ? cloudClamp01(orog.strength) : 0;

  out[0] = cirrus; out[1] = alto; out[2] = haloStrength; out[3] = cirrusAltKm;
  out[4] = state.jetX; out[5] = state.jetZ; out[6] = state.altoX; out[7] = state.altoZ;
  out[8] = fDirX; out[9] = fDirZ; out[10] = frontDistKm; out[11] = frontKind;
  out[12] = frontStrength; out[13] = frontWidthKm; out[14] = altoAltKm; out[15] = macroScale;
  out[16] = s0x; out[17] = s0y; out[18] = s0z; out[19] = s0r;
  out[20] = s0Top; out[21] = s0ShX; out[22] = s0ShZ; out[23] = s0Rain;
  out[24] = s1x; out[25] = s1y; out[26] = s1z; out[27] = s1r;
  out[28] = s1Top; out[29] = s1ShX; out[30] = s1ShZ; out[31] = s1Rain;
  out[32] = flashSlot === 0 ? flashAmt : flashAmt * 0.25;
  out[33] = flashSlot === 1 ? flashAmt : flashAmt * 0.18;
  out[34] = rainbowGain;
  out[35] = sunsetGlowGain;
  out[36] = orogX; out[37] = orogZ; out[38] = orogR; out[39] = orogStr;

  const anyActive = coverage > 0.001 || cirrus > 0.001 || alto > 0.001 || s0r > 0.1 || s1r > 0.1 || (frontKind > 0 && frontStrength > 0.01) || rain > 0.01;
  return { anyActive, cirrus, alto, frontKind, frontStrength, frontDistKm, s0r };
}

export async function createVolumetricClouds({ device, frameUBO, transView, skyView, sampler, computePipe, fieldSize = [128, 64, 128] }) {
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
  const shadowSize = CLOUD_SHADOW_SIZE;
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
  const densityOnlyEntries = [[0,{buffer:uniform}],[1,density.createView()],[3,fieldSampler]];
  const shadowEntries = [[0,{buffer:uniform}],[5,shadowMap.createView()],[6,shadowSampler]];
  const bgDensity = group(densityPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)]]);
  const bgLight = group(lightPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)],[2,fieldSampler],[3,view(lighting,0)]]);
  const bgShadow = group(shadowPipe,0,[[0,{buffer:bakeUniform}],[1,view(density,0)],[2,fieldSampler],[3,shadowMap.createView()],[4,{buffer:shadowGrid}]]);
  const bgMips = [];
  for(let m=1;m<levels;m++) bgMips.push(group(mipPipe,0,[[0,view(density,m-1)],[1,view(lighting,m-1)],[2,view(density,m)],[3,view(lighting,m)]]));
  const bgRayVolume = group(rayPipe,1,volumeEntries);
  const bgResolveFrame = group(resolvePipe,1,[[0,{buffer:uniform}]]);
  let width=0,height=0,current=0,valid=false,densityDirty=true,lightDirty=true;
  let raw,colors=[],depths=[],rayGroups=[],resolveGroups=[],skyGroups=[];
  let windX=0,windZ=0,previousWindX=0,previousWindZ=0;
  let lastCoverage=NaN,lastThickness=NaN,lastStorm=NaN,lastBase=NaN,lastDensity=NaN,lastHaze=NaN;
  let lastCirrus=NaN,lastAlto=NaN,lastFrontKind=NaN,lastFrontStr=NaN,lastFrontDist=NaN,lastStormR=NaN;
  let sunX=NaN,sunY=NaN,sunZ=NaN,skyPipeline;
  const pendingRetire=new Set();
  const retireTextures=(list)=>{
    const live=list.filter(Boolean);
    if(!live.length)return;
    let done=false;
    const run=()=>{
      if(done)return;
      done=true;
      pendingRetire.delete(run);
      for(const t of live)t.destroy();
    };
    if(typeof device.queue?.onSubmittedWorkDone==='function'){
      pendingRetire.add(run);
      const p=device.queue.onSubmittedWorkDone();
      if(p&&typeof p.then==='function')p.then(run,run);
      else run();
    }else run();
  };

  function resize(w,h,quality) {
    const scale=Math.min(Math.max(0.25,Math.min(1,quality)),1280/w,720/h);
    const nw=Math.max(1,Math.ceil(w*scale)),nh=Math.max(1,Math.ceil(h*scale));
    if(nw===width && nh===height)return;
    width=nw;height=nh;valid=false;
    retireTextures([raw,...colors,...depths]);
    const target=(label,format)=>device.createTexture({label,size:[width,height],format,
      usage:U.TEXTURE_BINDING|U.STORAGE_BINDING|U.COPY_SRC});
    raw=target('cloud raw','rgba16float');
    colors=[target('cloud history A','rgba16float'),target('cloud history B','rgba16float')];
    depths=[target('cloud depth A','r32float'),target('cloud depth B','r32float')];
    // Ray depth is already the unfiltered temporal depth. Write its history
    // slot directly; resolve only reads it and the preceding frame's slot.
    rayGroups=[0,1].map(i=>group(rayPipe,0,[[0,{buffer:frameUBO}],[1,transView],[2,skyView],[3,sampler],[4,raw.createView()],[5,depths[i].createView()]]));
    resolveGroups=[0,1].map(i=>group(resolvePipe,0,[[0,{buffer:frameUBO}],[1,raw.createView()],[2,depths[i].createView()],
      [3,colors[1-i].createView()],[4,depths[1-i].createView()],[5,sampler],[6,colors[i].createView()]]));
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
    const sunChanged= !Number.isFinite(sunX) || Math.hypot(frame[lightOffset]-sunX, frame[lightOffset+1]-sunY, frame[lightOffset+2]-sunZ) > 0.008;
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
    if(lightDirty){device.queue.writeBuffer(bakeUniform,0,bake);sunX=frame[lightOffset];sunY=frame[lightOffset+1];sunZ=frame[lightOffset+2];}
    previous.set(frame.subarray(0,16));previous[16]=frame[16];previous[17]=frame[17];previous[18]=frame[18];
    previousWindX=windX;previousWindZ=windZ;
    lastCoverage=coverage;lastThickness=thickness;lastStorm=storm;lastBase=base;lastDensity=optical;lastHaze=settings.haze;
    lastCirrus=mInfo.cirrus;lastAlto=mInfo.alto;lastFrontKind=mInfo.frontKind;lastFrontStr=mInfo.frontStrength;lastFrontDist=mInfo.frontDistKm;lastStormR=mInfo.s0r;
    current=1-current;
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
    pass.setPipeline(rayPipe);pass.setBindGroup(0,rayGroups[current]);pass.setBindGroup(1,bgRayVolume);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));
    pass.setPipeline(resolvePipe);pass.setBindGroup(0,resolveGroups[current]);pass.setBindGroup(1,bgResolveFrame);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));
    valid=true;densityDirty=false;lightDirty=false;
  }
  return {
    update,encode,
    bindVolume(pipe,mode=false){
      if(mode==='shadow')return group(pipe,1,shadowEntries);
      return group(pipe,1,mode?densityOnlyEntries:volumeEntries);
    },
    setSkyPipeline(pipe){skyPipeline=pipe;if(colors.length)skyGroups=colors.map(t=>group(pipe,1,[[4,t.createView()]]));},
    drawSky(pass){pass.setBindGroup(1,skyGroups[current]);},
    get output(){return colors[current];},
    get density(){return density;},
    get uniform(){return uniform;},
    get macroUniform(){return macroUniform;},
    get activeStormCell(){return macroState.activeStormCell;},
    get shadowGrid(){return shadowGrid;},
    get shadowMap(){return shadowMap;},
    get shadowSampler(){return shadowSampler;},
    get historyValid(){return data[27]===1;},
    destroy(){for(const run of [...pendingRetire])run();for(const t of [density,lighting,shadowMap,raw,...colors,...depths])t?.destroy();uniform.destroy();bakeUniform.destroy();macroUniform.destroy();shadowGrid.destroy();},
  };
}

// Foreground depth-occluded crepuscular sun shafts (half-res compute + 4-tap log-depth bilateral upsample
// additive render pass onto hdrView). Skips completely (0 ms) when underwater, overcast-free, or sun low.
export async function createVolumetricShafts({ device, frameUBO, transView, skyView, sampler, clouds, landShadows, shader, computePipe, format, samples = 4 }) {
  const U = GPUTextureUsage;
  const [marchPipe, compMod] = await Promise.all([
    computePipe(FRAME_WGSL + ATMO_CORE_WGSL + SHADOW_FRAME + CLOUD_SHADOW_BINDINGS + SKY_RENDER_FUNCS + cloudShaftsWGSL(samples), 'volumetric sun shafts'),
    shader(FRAME_WGSL + cloudShaftsCompositeWGSL(samples), 'volumetric sun shafts composite'),
  ]);
  const compPipe = await device.createRenderPipelineAsync({
    label: 'volumetric sun shafts composite',
    layout: 'auto',
    vertex: { module: compMod, entryPoint: 'vs' },
    fragment: {
      module: compMod, entryPoint: 'fs',
      targets: [{
        format,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });
  const bgCloud = clouds.bindVolume(marchPipe, 'shadow');
  let sw = 0, sh = 0, shaftTex = null, bgMarch = null, bgComp = null, lastDepthView = null;
  const pendingRetire = new Set();
  const retireTexture = (tex) => {
    if (!tex) return;
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      pendingRetire.delete(run);
      tex.destroy();
    };
    if (typeof device.queue?.onSubmittedWorkDone === 'function') {
      pendingRetire.add(run);
      const p = device.queue.onSubmittedWorkDone();
      if (p && typeof p.then === 'function') p.then(run, run);
      else run();
    } else run();
  };
  function resize(w, h, depthView) {
    const nw = Math.max(1, Math.ceil(w * 0.5)), nh = Math.max(1, Math.ceil(h * 0.5));
    if (nw === sw && nh === sh && depthView === lastDepthView && shaftTex) return;
    lastDepthView = depthView;
    if (nw !== sw || nh !== sh || !shaftTex) {
      retireTexture(shaftTex);
      sw = nw; sh = nh;
      shaftTex = device.createTexture({
        label: 'volumetric shafts half', size: [sw, sh], format: 'rgba16float',
        usage: U.TEXTURE_BINDING | U.STORAGE_BINDING,
      });
    }
    const shaftView = shaftTex.createView();
    bgMarch = device.createBindGroup({
      label: 'volumetric shafts march',
      layout: marchPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: transView },
        { binding: 3, resource: sampler },
        { binding: 4, resource: depthView },
        { binding: 5, resource: shaftView },
        { binding: 6, resource: { buffer: landShadows.uniform } },
        { binding: 7, resource: landShadows.solidView },
        { binding: 8, resource: landShadows.compare },
      ],
    });
    bgComp = device.createBindGroup({
      label: 'volumetric shafts comp',
      layout: compPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: shaftView },
        { binding: 2, resource: depthView },
      ],
    });
  }
  function encode(enc, { active, width, height, depthView, hdrView, timestampWrites }) {
    if (!active || !depthView || !hdrView) return;
    resize(width, height, depthView);
    const cp = enc.beginComputePass(timestampWrites ? { timestampWrites } : undefined);
    cp.setPipeline(marchPipe);
    cp.setBindGroup(0, bgMarch);
    cp.setBindGroup(1, bgCloud);
    cp.dispatchWorkgroups(Math.ceil(sw / 8), Math.ceil(sh / 8));
    cp.end();
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
    });
    rp.setPipeline(compPipe);
    rp.setBindGroup(0, bgComp);
    rp.draw(3);
    rp.end();
  }
  return {
    resize, encode,
    destroy() { for (const run of [...pendingRetire]) run(); shaftTex?.destroy(); shaftTex = null; },
  };
}
