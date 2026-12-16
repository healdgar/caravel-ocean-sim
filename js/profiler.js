// Timestamp queries are optional, and on Apple GPUs they stall the frame they sample. They run
// only while the performance panel is open and add compute pass boundaries there.
export const GPU_PASS_NAMES = [
  'Waves + effects', 'Sky + clouds',
  'Continuum land', 'Continuum scenery',
  'Cut: boulders', 'Cut: vineyard', 'Cut: city', 'Cut: forest', 'Cut: herds', 'Cut: meadow', 'Cut: marine flora', 'Cut: marine fauna', 'Cut: trade vessels',
  'Continuum people + props', 'Cut: people', 'Cut: props',
  'Reflections',
  'Solid shadows', 'Canvas shadows', 'Companion Solid shadows', 'Companion Canvas shadows',
  ...Array.from({length:8},(_,i)=>['escort-'+(i+1)+' Solid shadows','escort-'+(i+1)+' Canvas shadows']).flat(),
  'Land near shadows', 'Land near canvas shadows', 'Land near canvas shadow pack', 'Land shadows', 'Land canvas shadows', 'Land canvas shadow pack',
  'Submerged geometry', 'Above-water capture', 'Water reflection filter',
  'Scene', 'Hi-Z pyramid', 'GTAO + contact shadows', 'GTAO apply', 'Local lights cull', 'Local lights apply', 'Cannon smoke', 'Sun shafts', 'TAA resolve', 'TAA sharpen', 'Optical DoF', 'Underwater medium', 'Neural light pass',
  ...Array.from({length:8},(_,i)=>`Bloom down ${i}`),
  ...Array.from({length:7},(_,i)=>`Bloom up ${i+1}`), 'Composite',
];

export const PRIMARY_GPU_PASS_NAMES = Object.freeze([
  'Waves + effects',
  'Sky + clouds',
  'Continuum land',
  'Continuum scenery',
  'Continuum people + props',
  'Reflections',
  'Solid shadows',
  'Canvas shadows',
  'Land near shadows',
  'Land near canvas shadows',
  'Land shadows',
  'Land canvas shadows',
  'Submerged geometry',
  'Above-water capture',
  'Water reflection filter',
  'Scene',
  'Hi-Z pyramid',
  'GTAO + contact shadows',
  'GTAO apply',
  'Local lights cull',
  'Local lights apply',
  'Cannon smoke',
  'Sun shafts',
  'TAA resolve',
  'TAA sharpen',
  'Optical DoF',
  'Underwater medium',
  'Neural light pass',
  'Bloom down 0',
  'Bloom up 1',
  'Composite',
]);
const CONTINUUM_COMPUTE_PASSES = Object.freeze([
  'Continuum land', 'Continuum scenery',
  'Cut: boulders', 'Cut: vineyard', 'Cut: city', 'Cut: forest', 'Cut: herds', 'Cut: meadow', 'Cut: marine flora', 'Cut: marine fauna', 'Cut: trade vessels',
  'Continuum people + props', 'Cut: people', 'Cut: props',
]);
const PRIMARY_GPU_PASSES = new Set(PRIMARY_GPU_PASS_NAMES);
const GPU_PASS_ALIASES = Object.freeze({
  Compute: 'Waves + effects',
  'Ship shadows': 'Solid shadows',
  'Land shadow': 'Land shadows',
  'Bloom first': 'Bloom down 0',
  'Bloom last': 'Bloom up 1',
});

const CONTINUUM_COMPUTE_SET = new Set(CONTINUUM_COMPUTE_PASSES);

// Passes may begin before the first encoded compute pass starts. Preserve the
// endpoint interval separately; only min(start)..max(end) encloses all samples.
export function decodeGPUTimestamps(values,names,used,minStart=0n) {
  let first=null,last=null,bloomFirst=null,bloomLast=null,contFirst=null,contLast=null;
  const passes={};
  for(let i=0;i<names.length;i++){
    const name=names[i];passes[name]=0;
    if(!used[i])continue; // Unwritten slots may contain a previous frame's data.
    const start=values[i*2],end=values[i*2+1];
    if(end<start)return null;
    // Dawn/Metal elides a compute pass that encoded zero dispatches, leaving start=0 or stale timestamps from an earlier frame.
    if(start===0n||(minStart>0n&&start<=minStart))continue;
    passes[name]=Number(end-start)/1e6;
    if(first===null||start<first)first=start;
    if(last===null||end>last)last=end;
    if(name.startsWith('Bloom ')){
      if(bloomFirst===null||start<bloomFirst)bloomFirst=start;
      if(bloomLast===null||end>bloomLast)bloomLast=end;
    }
    if(CONTINUUM_COMPUTE_SET.has(name)){
      if(contFirst===null||start<contFirst)contFirst=start;
      if(contLast===null||end>contLast)contLast=end;
    }
  }
  if(first===null)return null;
  passes.Bloom=bloomFirst===null?0:Number(bloomLast-bloomFirst)/1e6;
  if(contFirst!==null)passes['Continuum window']=Number(contLast-contFirst)/1e6;
  return {windowMs:Number(last-first)/1e6,passes,lastTs:last};
}

// Where the main thread's frame goes. A clock read per stage is cheap enough to leave running.
const FRAME_STAGE_SMOOTHING = 0.9;
export function createFrameStages() {
  const current=new Map(),smoothed=new Map();let last=0;
  return {
    begin(){last=performance.now();current.clear();},
    // Time since the previous mark belongs to this stage. A stage may recur within a frame.
    mark(name){const now=performance.now();current.set(name,(current.get(name)??0)+now-last);last=now;},
    end(){
      for(const [name,prev] of smoothed){const ms=current.get(name)??0;smoothed.set(name,prev*FRAME_STAGE_SMOOTHING+ms*(1-FRAME_STAGE_SMOOTHING));}
      for(const [name,ms] of current){if(!smoothed.has(name))smoothed.set(name,ms);}
    },
    snapshot(){return Object.fromEntries(smoothed);},
    text(){return [...smoothed].filter(([,ms])=>ms>=.05).sort((a,b)=>b[1]-a[1]).map(([name,ms])=>name+' '+ms.toFixed(1)).join(' · ');},
  };
}

export function createGPUProfiler(device, requested=false, options=null) {
  const supported=device.features.has('timestamp-query'), modes=new Map();
  let deepTrace=Boolean(options?.deepTrace ?? (typeof location!=='undefined'&&new URLSearchParams(location.search).get('gpuTrace')==='deep'));
  let detailed=!!requested&&supported,epoch=0,active=null,pendingCapture=null;
  // Allocate timing resources only when opened. Closing stops sampling altogether.
  function timingMode(){
    if(modes.has('detail'))return modes.get('detail');
    const names=GPU_PASS_NAMES,count=names.length*2,bytes=count*8;
    const query=device.createQuerySet({type:'timestamp',count});
    const resolve=device.createBuffer({label:'timing resolve',size:bytes,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
    const staging=device.createBuffer({label:'timing read',size:bytes,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const descriptors=names.map((_,i)=>({querySet:query,beginningOfPassWriteIndex:i*2,endOfPassWriteIndex:i*2+1}));
    const mode={names,count,bytes,query,resolve,staging,descriptors,used:new Uint8Array(names.length)};
    modes.set('detail',mode);return mode;
  }
  const latest={},smoothed={},samples=[];
  let collecting=false,pending=false,frame=0,pendingFrame=0,totalMs=0,sampleCount=0,droppedSamples=0,lastSampleTs=0n,reading=Promise.resolve(),error='';
  function sceneMs() {
    return smoothed.Scene ?? null;
  }
  function summary() {
    return { smoothed, count: samples.length, totalMs };
  }
  function snapshot() {
    const sorted=samples.map(s=>s.totalMs).sort((a,b)=>a-b);
    return {version:2,metric:'sampled GPU window',supported,detailed,deepTrace,error,totalMs,sampleCount,droppedSamples,latest:{...latest},smoothed:{...smoothed},
      medianMs:sorted.length?sorted[Math.floor(sorted.length/2)]:null,
      p95Ms:sorted.length?sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*.95)-1)]:null,
      samples:samples.map(s=>({...s,passes:{...s.passes}}))};
  }
  return {
    supported,
    get detailed(){return detailed;},
    get deepTrace(){return deepTrace;},
    set deepTrace(v){deepTrace=!!v;},
    setDeepTrace(v){deepTrace=!!v;return deepTrace;},
    get totalMs(){return totalMs;},
    sceneMs,
    summary,
    snapshot,
    setDetailed(value){
      const next=!!value&&supported;if(next===detailed)return detailed;
      detailed=next;epoch++;collecting=false;active=null;totalMs=0;sampleCount=0;droppedSamples=0;samples.length=0;
      for(const key of Object.keys(latest))delete latest[key];for(const key of Object.keys(smoothed))delete smoothed[key];
      return detailed;
    },
    beginFrame(index){frame=index;collecting=detailed&&!pending&&!error&&(index&7)===0;active=collecting?timingMode():null;active?.used.fill(0);},
    writes(name){
      if(!collecting)return undefined;
      const canonical=GPU_PASS_ALIASES[name]??name;
      const i=active.names.indexOf(canonical);
      if(i<0)throw new Error(`Unknown GPU timing pass: ${name}`);
      if(!deepTrace&&!PRIMARY_GPU_PASSES.has(canonical))return undefined;
      active.used[i]=1;return active.descriptors[i];
    },
    resolve(encoder){
      if(!collecting)return false;
      encoder.resolveQuerySet(active.query,0,active.count,active.resolve,0);
      encoder.copyBufferToBuffer(active.resolve,0,active.staging,0,active.bytes);
      pendingCapture={mode:active,used:active.used.slice(),epoch};pendingFrame=frame;pending=true;collecting=false;return true;
    },
    read(){
      if(!pending)return reading;
      const capture=pendingCapture,mode=capture.mode;
      reading=mode.staging.mapAsync(GPUMapMode.READ).then(()=>{
        const values=new BigUint64Array(mode.staging.getMappedRange());
        const decoded=decodeGPUTimestamps(values,mode.names,capture.used,lastSampleTs);
        mode.staging.unmap();
        if(capture.epoch!==epoch)return; // A hidden/reopened panel must not mix timing modes.
        if(!decoded){droppedSamples++;return;}
        if(decoded.lastTs>lastSampleTs)lastSampleTs=decoded.lastTs;
        for(const [name,ms] of Object.entries(decoded.passes)){
          latest[name]=ms;smoothed[name]=sampleCount?smoothed[name]*.8+ms*.2:ms;
        }
        const elapsed=decoded.windowMs;
        totalMs=sampleCount?totalMs*.8+elapsed*.2:elapsed;sampleCount++;
        if(pendingFrame>=120){
          samples.push({frame:pendingFrame,totalMs:elapsed,passes:{...latest}});
          if(samples.length>512)samples.shift();
        }
      }).catch(e=>{error=String(e.message||e);}).finally(()=>{pending=false;});
      return reading;
    },
    settled(){return reading;},
    text(){
      if(!supported)return 'GPU pass timing unavailable: timestamp-query unsupported.';
      if(error)return `GPU pass timing unavailable: ${error}`;
      if(!detailed)return 'GPU pass timing runs while this panel is open.';
      const lines=[`GPU sampled window  ${totalMs.toFixed(2)} ms`, 'Smoothed pass spans (overlap; not additive):'];
      for(const name of GPU_PASS_NAMES.filter(n=>!n.startsWith('Bloom '))){
        if(!deepTrace&&!PRIMARY_GPU_PASSES.has(name)&&!(name in latest&&latest[name]>0))continue;
        if((name.startsWith('escort-')||name.startsWith('Companion ')||name.startsWith('Cut: '))&&!(name in latest&&latest[name]>0)&&!(smoothed[name]>0.004))continue;
        if(name==='Reflections'&&smoothed['Continuum window']>0){
          lines.push(`Continuum window        ${smoothed['Continuum window'].toFixed(2)} ms`);
        }
        if(name==='Composite'){
          lines.push(`Bloom window (waits)    ${(smoothed.Bloom||0).toFixed(2)} ms`);
        }
        lines.push(`${name.padEnd(23)} ${(smoothed[name]||0).toFixed(2)} ms`);
      }
      lines.push('GPU windows include waits; they are not FPS.', 'Bloom window is not the cost of bloom alone.', 'Sampled every 8 frames; rounded GPU timestamps.', 'Profiling adds pass boundaries; compare like-for-like.');
      if(droppedSamples)lines.push(`Discarded invalid timestamp samples: ${droppedSamples}`);
      return lines.join('\n');
    },
    destroy(){for(const mode of modes.values()){mode.query.destroy();mode.resolve.destroy();mode.staging.destroy();}},
  };
}

// Assemble a compact, shareable plain-text performance + GPU + scene diagnostic report for the
// "Copy stats" button in the performance profiler panel.
export function formatProfilerCopyReport({
  build = '',
  url = '',
  adapter = null,
  userAgent = '',
  scene = null,
  summary = '',
  gpuText = '',
  gpuSnapshot = null,
  stageText = '',
  bloomText = '',
  neuralText = '',
} = {}) {
  const lines = ['=== Waterworld Performance & GPU Stats ==='];
  if (build) lines.push(`Build: ${build}`);
  if (url) lines.push(`URL: ${url}`);
  const gpuParts = [adapter?.vendor, adapter?.architecture, adapter?.device, adapter?.description].filter(Boolean);
  if (gpuParts.length) lines.push(`GPU: ${gpuParts.join(' · ')}`);
  if (userAgent) lines.push(`Browser: ${userAgent}`);
  if (scene) {
    const bits = [];
    if (scene.region) bits.push(`region=${scene.region}`);
    if (scene.mode) bits.push(`mode=${scene.mode}`);
    if (scene.ship) bits.push(`ship=${scene.ship}`);
    if (Array.isArray(scene.camPos)) bits.push(`cam=(${scene.camPos.map((v) => Number(v).toFixed(1)).join(', ')})`);
    if (scene.weather) bits.push(`weather=${scene.weather}`);
    if (Number.isFinite(scene.msaa)) bits.push(`msaa=${scene.msaa}x`);
    if (bits.length) lines.push(`Scene: ${bits.join(' · ')}`);
  }
  if (summary) {
    lines.push('', '--- Frame & Continuum Summary ---', summary.trim());
  }
  if (gpuText) {
    const extra = [];
    if (Number.isFinite(gpuSnapshot?.medianMs)) extra.push(`median ${gpuSnapshot.medianMs.toFixed(2)} ms`);
    if (Number.isFinite(gpuSnapshot?.p95Ms)) extra.push(`p95 ${gpuSnapshot.p95Ms.toFixed(2)} ms`);
    if (Number.isFinite(gpuSnapshot?.sampleCount) && gpuSnapshot.sampleCount > 0) extra.push(`samples ${gpuSnapshot.sampleCount}`);
    lines.push('', `--- GPU Pass Timing${extra.length ? ` (${extra.join(' · ')})` : ''} ---`, gpuText.trim());
  }
  if (stageText && !/Drains GPU between stages|needs browser GPU timestamp/i.test(stageText)) {
    lines.push('', '--- Isolated GPU Stage Breakdown ---', stageText.trim());
  }
  if (bloomText && /^Bloom alone:/i.test(bloomText)) {
    lines.push('', bloomText.trim());
  }
  if (neuralText && /^Neural pass alone/i.test(neuralText)) {
    lines.push('', neuralText.trim());
  }
  return lines.join('\n');
}
