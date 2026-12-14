// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Immutable programs are device-local. Buffers and bind groups stay with their
// original owners. Keys include the final WGSL, after fleet/frame rewriting.
// One request to a device under a name: whoever asks first starts it, and everyone after is handed the same
// answer. A subsystem's pipelines are asked for this way, so that startup can ask for all of them at once,
// before anything waits on anything, and each subsystem later finds its own already compiling or compiled.
const deviceRequests=new WeakMap();
export function requestOnce(device,key,start){
  let kept=deviceRequests.get(device);
  if(!kept)deviceRequests.set(device,kept=new Map());
  if(!kept.has(key)){
    const pending=Promise.resolve().then(start);
    pending.catch(()=>{if(kept.get(key)===pending)kept.delete(key);});
    kept.set(key,pending);
  }
  return kept.get(key);
}
// Ref-counted device-local resource cache (e.g. streamed GPU atlases): multiple concurrent owners share one GPU
// upload, and when the last owner releases its handle the entry is removed and its GPU buffers are retired once
// already-submitted work finishes (preventing monotonic VRAM growth across region transitions).
const deviceManaged=new WeakMap();
function retireManagedValue(device,value,dispose){
  const drop=()=>{try{dispose?.(value);}catch{}};
  if(typeof device?.queue?.onSubmittedWorkDone==='function')device.queue.onSubmittedWorkDone().then(drop,drop);
  else drop();
}
export function acquireManagedResource(device,key,create,dispose){
  let kept=deviceManaged.get(device);
  if(!kept)deviceManaged.set(device,kept=new Map());
  let entry=kept.get(key);
  if(!entry){
    entry={refs:0,value:null,settled:false,disposed:false,promise:null};
    entry.promise=Promise.resolve().then(create).then(value=>{
      entry.value=value;
      entry.settled=true;
      if(entry.refs<=0&&!entry.disposed){
        entry.disposed=true;
        if(kept.get(key)===entry)kept.delete(key);
        retireManagedValue(device,value,dispose);
      }
      return value;
    },error=>{
      entry.settled=true;
      if(kept.get(key)===entry)kept.delete(key);
      throw error;
    });
    kept.set(key,entry);
  }
  entry.refs++;
  let released=false;
  const release=()=>{
    if(released)return;
    released=true;
    entry.refs=Math.max(0,entry.refs-1);
    if(entry.refs===0&&entry.settled&&!entry.disposed){
      entry.disposed=true;
      if(kept.get(key)===entry)kept.delete(key);
      retireManagedValue(device,entry.value,dispose);
    }
  };
  return entry.promise.then(value=>({value,release}),error=>{release();throw error;});
}
export function managedResourceKeys(device){
  const kept=deviceManaged.get(device);
  return kept?Array.from(kept.keys()):[];
}
export function createGPUProgramCache({device,prepare=code=>code,report=()=>{}}){
  const modules=new Map(),computes=new Map();
  function remember(cache,key,create){
    if(cache.has(key))return cache.get(key);
    const pending=Promise.resolve().then(create);cache.set(key,pending);
    pending.catch(()=>{if(cache.get(key)===pending)cache.delete(key);});
    return pending;
  }
  function moduleFor(code,label){
    return remember(modules,code,async()=>{
      const module=device.createShaderModule({code,label}),info=await module.getCompilationInfo();
      report(info.messages,code,label);
      if(info.messages.some(message=>message.type==='error'))throw Error('Shader compile error in '+label);
      return module;
    });
  }
  return {
    shader(code,label){return moduleFor(prepare(code),label);},
    computePipe(code,label){
      const finalCode=prepare(code);
      // This factory has one compute descriptor: automatic layout and main.
      return remember(computes,finalCode,async()=>device.createComputePipelineAsync({label,layout:'auto',compute:{module:await moduleFor(finalCode,label),entryPoint:'main'}}));
    },
  };
}
