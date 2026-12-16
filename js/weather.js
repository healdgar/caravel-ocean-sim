import { requestOnce } from './gpu-program-cache.js';
import { WEATHER_RENDER } from './wgsl/weather.js';
import { CELESTIAL_FRAME_BYTES } from './wgsl/celestial.js';

export const RAIN_SHELTER_RES = 512;
export const RAIN_SHELTER_HALF_SPAN_M = 72;

// Build a straight-down (-Y) orthographic ShadowFrame (28 floats = 112 bytes) matching
// continuumShadowVS (`out.position = SH.lightView * vec4f(s.world - SH.origin.xyz, 1.0)`)
// plus the 8-float RainShelter lookup uniform for rainVS (`roofY = range.x - depth * range.y`).
export function fitRainShelterFrame(
  shadowOut,
  paramsOut,
  {
    centerX = 0,
    centerZ = 0,
    worldOffsetX = 0,
    worldOffsetZ = 0,
    topY = 120,
    bottomY = -20,
    halfSpan = RAIN_SHELTER_HALF_SPAN_M,
    resolution = RAIN_SHELTER_RES,
    enabled = true,
  } = {},
) {
  const diameter = Math.max(1, halfSpan * 2);
  const texel = diameter / Math.max(1, resolution);
  const snapX = Math.round(centerX / texel) * texel;
  const snapZ = Math.round(centerZ / texel) * texel;
  const originY = Math.round(((topY + bottomY) * 0.5) / 16) * 16;
  const depth = Math.max(1, topY - bottomY);

  shadowOut.fill(0);
  // Column-major 4x4 orthographic matrix looking straight down -Y:
  //   ndc.x =  (x - snapX) / halfSpan  -> uv.x =  0.5 * ndc.x + 0.5 = (x - snapX) / diameter + 0.5
  //   ndc.y = -(z - snapZ) / halfSpan  -> uv.y = -0.5 * ndc.y + 0.5 = (z - snapZ) / diameter + 0.5
  //   ndc.z =  (topY - y) / depth      -> 0 at topY, 1 at bottomY
  shadowOut[0] = 1 / halfSpan;
  shadowOut[9] = -1 / halfSpan;
  shadowOut[6] = -1 / depth;
  shadowOut[14] = (topY - originY) / depth;
  shadowOut[15] = 1;
  shadowOut[16] = snapX;
  shadowOut[17] = originY;
  shadowOut[18] = snapZ;
  shadowOut[19] = enabled ? 1 : 0;
  // Straight-up sun vector [0, 1, 0], depth span, texel size, land flag = 1.
  shadowOut[20] = 0; shadowOut[21] = 1; shadowOut[22] = 0; shadowOut[23] = depth;
  shadowOut[24] = texel; shadowOut[25] = texel; shadowOut[26] = 1; shadowOut[27] = 0;

  paramsOut[0] = snapX + worldOffsetX;
  paramsOut[1] = snapZ + worldOffsetZ;
  paramsOut[2] = 1 / diameter;
  paramsOut[3] = enabled ? 1 : 0;
  paramsOut[4] = topY;
  paramsOut[5] = depth;
  paramsOut[6] = snapX;
  paramsOut[7] = snapZ;
  return { snapX, snapZ, topY, bottomY, depth, texel };
}

// The rain and the lightning, asked for once a device.
export function requestWeatherPipelines({device,shader,format,samples}){
  return requestOnce(device,`weather ${format} ${samples}`,()=>shader(WEATHER_RENDER,'precipitation and lightning').then(module=>Promise.all(['rain','bolt'].map(kind=>device.createRenderPipelineAsync({label:kind==='rain'?'precipitation':'lightning',layout:'auto',
    vertex:{module,entryPoint:kind+'VS'},fragment:{module,entryPoint:kind+'FS',targets:[{format,blend:{
      color:{srcFactor:'one',dstFactor:'one-minus-src-alpha'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}}}]},
    primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth32float',depthWriteEnabled:false,depthCompare:'greater'},multisample:{count:samples}})))));
}
export async function createWeatherRenderer({device,frameUBO,hullUBO,transView,skyView,sampler,shader,format,samples}){
  const B = GPUBufferUsage, T = GPUTextureUsage;
  const uniform=device.createBuffer({label:'weather motion',size:48,usage:B.UNIFORM|B.COPY_DST});
  const shelterDepth=device.createTexture({label:'rain roof shelter depth',size:[RAIN_SHELTER_RES,RAIN_SHELTER_RES],format:'depth32float',usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING});
  const shelterDepthView=shelterDepth.createView();
  const shelterShadowUBO=device.createBuffer({label:'rain shelter shadow frame',size:112,usage:B.UNIFORM|B.COPY_SRC|B.COPY_DST});
  const shelterParamsUBO=device.createBuffer({label:'rain shelter params',size:32,usage:B.UNIFORM|B.COPY_DST});
  const shelterShadowData=new Float32Array(28);
  const shelterParamsData=new Float32Array(8);
  device.queue.writeBuffer(shelterParamsUBO,0,shelterParamsData);
  const shelterPassDesc={
    label:'rain roof shelter depth',
    colorAttachments:[],
    depthStencilAttachment:{view:shelterDepthView,depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'store'},
  };
  let shelterBakedX=NaN,shelterBakedZ=NaN,shelterBakedKey='',shelterActive=false,shelterLastWoX=NaN,shelterLastWoZ=NaN;
  const values=new Float32Array(12);let count=0,flash=0;
  const pipes=await requestWeatherPipelines({device,shader,format,samples});
  const resources=[{buffer:frameUBO},transView,skyView,sampler,{buffer:uniform},{buffer:hullUBO},shelterDepthView,{buffer:shelterParamsUBO}];
  // Lunar precipitation samples atmospheric transmittance. The isolated legacy
  // Frame keeps a zero-Moon stub, so binding1 is absent from its auto layout.
  const rainBindings=frameUBO.size>=CELESTIAL_FRAME_BYTES?[0,1,2,3,4,5,6,7]:[0,2,3,4,5,6,7];
  const groups=pipes.map((pipe,i)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:resources.map((resource,binding)=>({binding,resource})).filter(e=>i===0?rainBindings.includes(e.binding):[0,4].includes(e.binding))}));
  return {
    update(weather,settings,dt){
      const angle=settings.windDir*Math.PI/180;
      const windX=Math.cos(angle)*settings.windSpeed,windZ=Math.sin(angle)*settings.windSpeed;
      values[2]=windX;values[3]=windZ;
      // Wrap horizontal drift modulo 64 m (exact multiple of both 16 m near & 64 m far spans)
      // and vertical fall modulo 32 m (exact multiple of 16 m near & 32 m far height) so
      // long sessions keep full float32 precision and weather type switches never jump.
      const fallSpeed=weather.type===1?1.3:weather.type===3?15.0:weather.type===2?8.5:11.0;
      values[0]=(((values[0]+windX*0.7*dt)%64)+64)%64;
      values[1]=(((values[1]+windZ*0.7*dt)%64)+64)%64;
      values[9]=(((values[9]-fallSpeed*dt)%32)+32)%32;
      values[10]=1.0;
      values[11]=(values[11]+dt)%6283.1853;
      if(weather.strike){const s=weather.strike;values.set([s.x,s.z,s.height,s.seed],4);values[8]=weather.time-s.at;}
      // Fixed particle budget, no per-particle CPU simulation or readback.
      count=Math.round((weather.type===1?6000:24000)*weather.intensity);flash=weather.flash;
      device.queue.writeBuffer(uniform,0,values);
    },
    // Re-rasterize the straight-down orthographic building/stall roof heightmap only while precipitation is active
    // and the camera has moved > 14 m or city structures changed (< 0.08 ms depth-only pass, zero CPU loops).
    encodeShelter(encoder,{terrainCamera,groundY=0,worldOffset=null,landShadows=null,terrain=null,active=false}){
      const want=Boolean(active && terrain && landShadows && terrainCamera);
      if(!want){
        if(shelterActive){
          shelterActive=false;
          shelterParamsData[3]=0;
          device.queue.writeBuffer(shelterParamsUBO,0,shelterParamsData);
        }
        return false;
      }
      const woX=Number.isFinite(worldOffset?.x)?worldOffset.x:0;
      const woZ=Number.isFinite(worldOffset?.z)?worldOffset.z:0;
      // continuumShadowVS evaluates s.world in unshifted port coordinates (without continuumShift),
      // so fit the straight-down orthographic box around the camera's unshifted position (cam - worldOffset),
      // then add worldOffset back into shelterParamsData for rainVS (which operates in live camera-world space).
      const cx=(Number.isFinite(terrainCamera.x)?terrainCamera.x:0)-woX;
      const cz=(Number.isFinite(terrainCamera.z)?terrainCamera.z:0)-woZ;
      const key=terrain.rainShelterKey?.()??'';
      const moved=!Number.isFinite(shelterBakedX)||Math.hypot(cx-shelterBakedX,cz-shelterBakedZ)>8;
      const dirty=!shelterActive||moved||key!==shelterBakedKey;
      if(dirty){
        const baseY=Number.isFinite(groundY)?groundY:0;
        const topY=Math.ceil((Math.max(baseY,terrainCamera.y??baseY)+72)/16)*16;
        const bottomY=Math.floor((Math.min(0,baseY)-24)/16)*16;
        const fitted=fitRainShelterFrame(shelterShadowData,shelterParamsData,{
          centerX:cx,centerZ:cz,worldOffsetX:woX,worldOffsetZ:woZ,topY,bottomY,enabled:true,
        });
        device.queue.writeBuffer(shelterShadowUBO,0,shelterShadowData);
        device.queue.writeBuffer(shelterParamsUBO,0,shelterParamsData);
        encoder.copyBufferToBuffer(shelterShadowUBO,0,landShadows.uniform,0,112);
        const pass=encoder.beginRenderPass(shelterPassDesc);
        terrain.drawRainShelter?.(pass,terrainCamera);
        pass.end();
        encoder.copyBufferToBuffer(landShadows.farUniform,0,landShadows.uniform,0,112);
        shelterBakedX=fitted.snapX;
        shelterBakedZ=fitted.snapZ;
        shelterBakedKey=key;
        shelterLastWoX=woX;
        shelterLastWoZ=woZ;
        shelterActive=true;
        return true;
      }
      if(woX!==shelterLastWoX||woZ!==shelterLastWoZ){
        shelterParamsData[0]=shelterBakedX+woX;
        shelterParamsData[1]=shelterBakedZ+woZ;
        shelterLastWoX=woX;
        shelterLastWoZ=woZ;
        device.queue.writeBuffer(shelterParamsUBO,0,shelterParamsData);
      }
      return false;
    },
    draw(pass){
      if(flash>.005){pass.setPipeline(pipes[1]);pass.setBindGroup(0,groups[1]);pass.draw(6,48*3);}
      if(count){pass.setPipeline(pipes[0]);pass.setBindGroup(0,groups[0]);pass.draw(6,count);}
    },
    destroy(){uniform.destroy();shelterDepth.destroy();shelterShadowUBO.destroy();shelterParamsUBO.destroy();},
  };
}
