// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// One stressful scene, Lisbon with HMS Victory, showing where a frame's time goes on the CPU and on
// the GPU side by side. Compare rows within one run: other work on the machine moves every number.
//   npm run perf                                     the scene as it stands
//   npm run perf -- '[["no crew",{"crew":"0"}]]'     rows of [label, URL parameters]
//   rows may add source edits to try: [label, parameters, [["wgsl/forest-continuum.js","find","replace"]]]
//   npm run perf -- '[["battle",{"battle":"1"}]]'    fires a broadside into her first, then measures
//   rows with {"fort":...} look at Lisbon's bastion: "look" as it stands, "ruin" once shot down and settled,
//   "siege" while shots keep landing all through the sample
//   rows with {"city":...} look down a street of the town from over its roofs: "look" as it stands, "ruin" once
//   some sixty balls have been put into its houses and the pieces have settled, "cold" the same with its fires out
//   rows with {"guns":"port"} fire her own broadside and measure while the guns run and the smoke hangs;
//   add "gunsWait":9000 to start measuring that many milliseconds after the order instead
//   rows with {"ablaze":"1"} set two fires on her deck and measure while they burn
//   rows with {"js":"folder"} load the game's scripts from that folder: an older copy of js/, to compare with
//   rows with {"assets":"folder"} take any asset the folder holds from it (an older bake of some bodies, laid out as
//   assets/ is) and the rest as they stand, so a rebake is compared in one run with what it replaced
//   npm run perf -- --tris                           also count triangles per pipeline
//   npm run perf -- --uploads                        what the CPU sends the GPU each frame, by buffer
//   npm run perf -- --profile                        JavaScript time per function
//   npm run perf -- --textures                       live GPU texture memory by format, forest download
// PANEL=1 adds the game's own GPU pass spans. HEADED=1 shows the window. PERF_REGION=san-juan changes the coast; saba opens the landfall coast.
// PERF_SHOTS=folder keeps a picture of each row. CHROMIUM_PATH=browser runs in that browser, as the tests do.
import {once} from 'node:events';
import {execSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join,normalize} from 'node:path';
import {chromium} from 'playwright';
import {createDevServer} from '../server.mjs';
import {coastalRegionStageURL,landfallStageURL} from '../js/landfall.js';
import {fireBroadside} from './damage-battle.mjs';
import {aimAtBuilding,fireOnBuilding} from './fort-battle.mjs';

const args=process.argv.slice(2),wantTriangles=args.includes('--tris'),wantUploads=args.includes('--uploads'),wantProfile=args.includes('--profile'),wantTextures=args.includes('--textures');
const rows=JSON.parse(args.find(a=>a.startsWith('['))??'[["base",{}]]');
const SAMPLE_SECONDS=6,SETTLE_MS=5000,CPU_LIMITED_MS=14,GPU_BUSY_PERCENT=85;
const server=createDevServer();server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}/`,tag=`perf${process.pid}`;
const browser=await chromium.launch({headless:!process.env.HEADED,executablePath:process.env.CHROMIUM_PATH||undefined,args:['--enable-unsafe-webgpu','--use-angle=metal','--disable-gpu-watchdog',`--perf-tag=${tag}`]});
const mean=values=>values.reduce((sum,v)=>sum+v,0)/Math.max(1,values.length);
// Over the roofs a little north of Lisbon's quay, looking down into the town.
const CITY_EYE=[-70,34,-6250],CITY_PITCH=-24;
// In the page: a fan of balls from the eye into the town, each applied where the game's own sweep says it struck.
async function bombardCity({eye,pitch,shots,cold}){
  const {applyBuildingImpactDamage,sweepBuildingSegment}=await import('/js/gunnery-control.js'),terrain=oceanFleet.terrain,struck=new Set();
  let hits=0,tried=0;
  // Some lines end on the paving of a square: keep on until the shots asked for have all struck something.
  for(let n=0;hits<shots&&n<shots*6;n++){
    tried++;
    const yaw=((n*7)%41-20)*1.6*Math.PI/180,down=(pitch*.5+((n*5)%13-6)*1.7)*Math.PI/180;
    const d=[Math.sin(yaw)*Math.cos(down),Math.sin(down),-Math.cos(yaw)*Math.cos(down)],to=eye.map((v,a)=>v+d[a]*500);
    const hit=terrain.sweepCity?.(eye,to,.08,null,sweepBuildingSegment);
    if(!hit)continue;
    applyBuildingImpactDamage(hit.building,{...hit,mass:10.9,ammo:'round',velocity:d.map(v=>v*420),energy:961000});hits++;struck.add(hit.building);
    for(let i=0;i<6;i++)await new Promise(requestAnimationFrame);
  }
  // The ruins alone, without the fires that houses twice breached have caught.
  if(cold)for(const port of terrain.ports)for(const b of port.instances??[])if(b.damageState?.fires?.length){b.damageState.fires.length=0;b.damageState.worldFires.length=0;b.damageState.fireIntensity=0;}
  const pieces=[...struck].map(b=>b.damageState?.fracture);
  return {tried,hits,buildings:struck.size,ruined:[...struck].filter(b=>b.damageState?.state==='ruined').length,broken:pieces.reduce((sum,f)=>sum+(f?.brokenCount??0),0),shards:pieces.reduce((sum,f)=>sum+(f?.fracture.shards.length??0),0)};
}

// The GPU's own counters, for the whole machine: device busy, fragment (renderer), vertex (tiler).
function gpuCounters(){
  try{
    const text=execSync('ioreg -r -d 1 -w 0 -c AGXAccelerator',{encoding:'utf8',maxBuffer:1<<24});
    const read=name=>Number(new RegExp(`"${name}"=(\\d+)`).exec(text)?.[1]??NaN);
    return {device:read('Device Utilization %'),renderer:read('Renderer Utilization %'),tiler:read('Tiler Utilization %'),splits:read('SplitSceneCount'),tiled:read('TiledSceneBytes')};
  }catch{return {device:NaN,renderer:NaN,tiler:NaN,splits:NaN,tiled:NaN};}
}
// CPU seconds so far for this browser's busiest renderer and its GPU process.
function cpuSeconds(){
  const table=execSync('ps -axo pid=,ppid=,time=,command=',{encoding:'utf8',maxBuffer:1<<26}).split('\n').map(line=>{
    const m=/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);if(!m)return null;
    const t=m[3].split(':').map(Number);return {pid:+m[1],ppid:+m[2],seconds:t.length===3?t[0]*3600+t[1]*60+t[2]:t[0]*60+t[1],command:m[4]};
  }).filter(Boolean);
  const root=table.find(p=>p.command.includes(`--perf-tag=${tag}`)&&!p.command.includes('--type='));
  const family=new Set([root?.pid]);for(let depth=0;depth<3;depth++)for(const p of table)if(family.has(p.ppid))family.add(p.pid);
  const of=type=>Math.max(0,...table.filter(p=>family.has(p.pid)&&p.command.includes(`--type=${type}`)).map(p=>p.seconds));
  return {renderer:of('renderer'),gpu:of('gpu-process')};
}
function instrument(){
  const raf=window.requestAnimationFrame.bind(window),work=(window.perfWork=[]);
  window.perfFrameId=0;
  window.requestAnimationFrame=callback=>raf(t=>{window.perfFrameId++;const start=performance.now();try{callback(t);}finally{work.push(performance.now()-start);if(work.length>2000)work.shift();}});
  const pass=GPURenderPassEncoder.prototype,pipelines=new WeakMap(),passEncoder=new WeakMap(),encoderDraws=new WeakMap();
  const capturedBatches=(window.perfCapturedBatches=[]);window.perfCapture=false;
  const destroyedBuffers=new WeakSet();
  const destroyBuffer=GPUBuffer.prototype.destroy;GPUBuffer.prototype.destroy=function(){destroyedBuffers.add(this);return destroyBuffer.call(this);};
  const beginRP=GPUCommandEncoder.prototype.beginRenderPass;
  GPUCommandEncoder.prototype.beginRenderPass=function(desc){const rp=beginRP.call(this,desc);passEncoder.set(rp,this);return rp;};
  const recordDraw=(rp,entry)=>{
    if(!window.perfCapture)return;
    const enc=passEncoder.get(rp);if(!enc)return;
    let list=encoderDraws.get(enc);if(!list){list=[];encoderDraws.set(enc,list);}
    list.push({...entry,frameId:window.perfFrameId});
  };
  const setPipeline=pass.setPipeline;pass.setPipeline=function(p){pipelines.set(this,p.label||'unlabelled');return setPipeline.call(this,p);};
  const draw=pass.draw;pass.draw=function(n,i=1,...r){recordDraw(this,{label:pipelines.get(this)||'unlabelled',count:n*i});return draw.call(this,n,i,...r);};
  const indexed=pass.drawIndexed;pass.drawIndexed=function(n,i=1,...r){recordDraw(this,{label:pipelines.get(this)||'unlabelled',count:n*i});return indexed.call(this,n,i,...r);};
  const indirect=pass.drawIndexedIndirect;pass.drawIndexedIndirect=function(b,o=0){recordDraw(this,{label:pipelines.get(this)||'unlabelled',buffer:b,offset:o});return indirect.call(this,b,o);};
  const plainIndirect=pass.drawIndirect;pass.drawIndirect=function(b,o=0){recordDraw(this,{label:pipelines.get(this)||'unlabelled',buffer:b,offset:o});return plainIndirect.call(this,b,o);};
  // Copy indirect argument pairs on the SAME command encoder right before submission, so buffers
  // destroyed during streaming can never cause WebGPU validation errors and counts match their exact frame.
  const finishEnc=GPUCommandEncoder.prototype.finish;
  GPUCommandEncoder.prototype.finish=function(desc){
    const list=encoderDraws.get(this);
    if(list&&list.length){
      encoderDraws.delete(this);
      const indirectEntries=list.filter(d=>d.buffer&&!destroyedBuffers.has(d.buffer)&&(d.buffer.usage&GPUBufferUsage.COPY_SRC)&&d.offset+8<=d.buffer.size);
      let read=null;
      if(indirectEntries.length&&window.perfDevice){
        read=window.perfDevice.createBuffer({label:'perf indirect count readback',size:indirectEntries.length*8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        for(let i=0;i<indirectEntries.length;i++){
          const e=indirectEntries[i];e.slot=i;
          this.copyBufferToBuffer(e.buffer,e.offset,read,i*8,8);
        }
      }
      const hasScene=list.some(d=>/ocean|sky|continuum visibility|landContinuum|cityContinuum|vesselContinuum/.test(d.label));
      capturedBatches.push({frameId:list[0].frameId,gameFrameId:window.perfGameFrameId??null,hasScene,draws:list.map(d=>({label:d.label,count:d.count,slot:d.slot})),read});
    }
    return desc===undefined?finishEnc.call(this):finishEnc.call(this,desc);
  };
  const createBuffer=GPUDevice.prototype.createBuffer;
  GPUDevice.prototype.createBuffer=function(desc){
    const mappable=(desc.usage&(GPUBufferUsage.MAP_READ|GPUBufferUsage.MAP_WRITE))!==0;
    const needsCopy=!mappable&&((desc.usage&GPUBufferUsage.INDIRECT)!==0||/indirect| draws/i.test(desc.label||''));
    return createBuffer.call(this,needsCopy?{...desc,usage:desc.usage|GPUBufferUsage.COPY_SRC}:desc);
  };
  const request=GPUAdapter.prototype.requestDevice;GPUAdapter.prototype.requestDevice=async function(...a){return window.perfDevice=await request.apply(this,a);};
  performance.setResourceTimingBufferSize(4096);
  const textures=(window.perfTextures=new Map());
  const createTexture=GPUDevice.prototype.createTexture;GPUDevice.prototype.createTexture=function(desc){const texture=createTexture.call(this,desc);textures.set(texture,desc);return texture;};
  const destroyTexture=GPUTexture.prototype.destroy;GPUTexture.prototype.destroy=function(){textures.delete(this);return destroyTexture.call(this);};
  const uploads=(window.perfUploads=new Map());
  const writeBuffer=GPUQueue.prototype.writeBuffer;GPUQueue.prototype.writeBuffer=function(buffer,offset,data,dataOffset=0,size){
    const row=uploads.get(buffer.label||'unlabelled')??{bytes:0,calls:0};uploads.set(buffer.label||'unlabelled',row);
    const unit=ArrayBuffer.isView(data)?data.BYTES_PER_ELEMENT:1;row.bytes+=(size??((data.length??data.byteLength)-dataOffset))*unit;row.calls++;
    return size===undefined?writeBuffer.call(this,buffer,offset,data,dataOffset):writeBuffer.call(this,buffer,offset,data,dataOffset,size);
  };
}
// Everything drawn over two frames, using same-encoder pre-submission staging copies tagged by frame ID.
const countTriangles=page=>page.evaluate(async()=>{
  for(const b of perfCapturedBatches)b.read?.destroy();
  perfCapturedBatches.length=0;perfCapture=true;
  for(let i=0;i<5;i++)await new Promise(requestAnimationFrame);
  perfCapture=false;
  const device=perfDevice;
  if(device)await device.queue.onSubmittedWorkDone();
  // Let the async continuumCensus mapAsync for the captured frames resolve into __WATERWORLD_CENSUS_HISTORY__.
  for(let i=0;i<4;i++)await new Promise(requestAnimationFrame);
  const byFrame=new Map(),asyncWork={};
  for(const batch of perfCapturedBatches){
    let words=null;
    if(batch.read){
      await batch.read.mapAsync(GPUMapMode.READ);
      words=new Uint32Array(batch.read.getMappedRange().slice(0));
      batch.read.unmap();batch.read.destroy();
    }
    if(!batch.hasScene){
      for(const d of batch.draws){
        const triangles=d.slot!==undefined&&words?(words[d.slot*2]*words[d.slot*2+1])/3:(d.count??0)/3;
        const row=asyncWork[d.label]??={triangles:0,draws:0};
        row.triangles+=triangles;row.draws+=1;
      }
      continue;
    }
    const key=batch.gameFrameId??batch.frameId;
    let frameTotals=byFrame.get(key);
    if(!frameTotals){frameTotals={};byFrame.set(key,frameTotals);}
    for(const d of batch.draws){
      const triangles=d.slot!==undefined&&words?(words[d.slot*2]*words[d.slot*2+1])/3:(d.count??0)/3;
      const row=frameTotals[d.label]??={triangles:0,draws:0};
      row.triangles+=triangles;row.draws+=1;
    }
  }
  perfCapturedBatches.length=0;
  // Match an exact common frameId between the independent encoder probe and the GPU continuum census.
  const frameIds=[...byFrame.keys()].sort((a,b)=>a-b);
  const full=frameIds.length>2?frameIds.slice(1,-1):frameIds;
  const hist=window.__WATERWORLD_CENSUS_HISTORY__??(window.__WATERWORLD_CENSUS__?[window.__WATERWORLD_CENSUS__]:[]);
  let matchedCensus=null,matchedFrame=null;
  for(const fid of [...full].reverse()){
    const hit=hist.find(c=>c&&c.frameId===fid);
    if(hit){matchedCensus=hit;matchedFrame=fid;break;}
  }
  if(!matchedCensus){
    for(const fid of [...frameIds].reverse()){
      const hit=hist.find(c=>c&&c.frameId===fid);
      if(hit){matchedCensus=hit;matchedFrame=fid;break;}
    }
  }
  const totals={},n=Math.max(1,full.length);
  const selectedIds=matchedFrame!==null?[matchedFrame]:full;
  const denom=Math.max(1,selectedIds.length);
  for(const fid of selectedIds){
    for(const [label,row] of Object.entries(byFrame.get(fid))){
      const out=totals[label]??={triangles:0,draws:0};
      out.triangles+=row.triangles/denom;out.draws+=row.draws/denom;
    }
  }
  return {frames:selectedIds,totals,asyncWork,census:matchedCensus??window.__WATERWORLD_CENSUS__??null};
});

// Bytes the textures still alive would occupy, by format, and what the forest's surfaces cost to fetch.
const textureMemory=page=>page.evaluate(()=>{
  const texel={r8unorm:1,r16float:2,r32float:4,rg8unorm:2,rg16float:4,rg32float:8,rgba8unorm:4,'rgba8unorm-srgb':4,bgra8unorm:4,'bgra8unorm-srgb':4,rgba16float:8,rgba32float:16,rgb10a2unorm:4,rg11b10ufloat:4,depth32float:4,depth24plus:4,'depth24plus-stencil8':4,'depth32float-stencil8':5};
  const bytes=d=>{
    const [w,h,depth]=Array.isArray(d.size)?[d.size[0],d.size[1]??1,d.size[2]??1]:[d.size.width,d.size.height??1,d.size.depthOrArrayLayers??1],compressed=/^(bc7|astc-4x4)/.test(d.format);
    let total=0;for(let level=0;level<(d.mipLevelCount??1);level++){
      const across=Math.max(1,w>>level),down=Math.max(1,h>>level),layers=d.dimension==='3d'?Math.max(1,depth>>level):depth;
      total+=(compressed?Math.ceil(across/4)*Math.ceil(down/4)*16:across*down*(texel[d.format]??NaN))*layers*(d.sampleCount??1);
    }
    return total;
  };
  const byFormat={},forest={};let total=0,unknown=[];
  for(const d of perfTextures.values()){
    const b=bytes(d);if(!Number.isFinite(b)){unknown.push(d.format);continue;}
    total+=b;byFormat[d.format]=(byFormat[d.format]??0)+b;
    if(/forest (immutable )?native/.test(d.label||''))forest[d.format]=(forest[d.format]??0)+b;
  }
  const fetched=performance.getEntriesByType('resource').filter(e=>/forest-scenery\//.test(e.name)),sum=test=>fetched.filter(e=>test.test(e.name)).reduce((s,e)=>s+e.encodedBodySize,0);
  return{total,byFormat,forest,unknown:[...new Set(unknown)],sources:[...perfTextures.values()].filter(d=>/forest native source/.test(d.label||'')).length,
    maps:sum(/\.png/),blocks:sum(/surfaces\/.*\.gz/),allForest:fetched.reduce((s,e)=>s+e.encodedBodySize,0)};
});

const idle=[];for(let i=0;i<4;i++){idle.push(gpuCounters().device);await new Promise(resolve=>setTimeout(resolve,250));}
console.log(`GPU busy before loading: ${mean(idle).toFixed(0)}% (other work on this machine)`);
console.log('scene'.padEnd(20),'frame p50/p95   fps  | JS ms mean/p95 | CPU cores main+gpu | GPU busy frag vert | limit');
for(const [label,extra,edits] of rows){
  const region=process.env.PERF_REGION||'lisbon',url=region==='saba'?landfallStageURL(base,'coast','clear'):coastalRegionStageURL(base,region,'dock','clear',1650);
  const {battle,fort,city,guns,gunsWait,ablaze,js,assets,...parameters}=extra;
  for(const [key,value] of Object.entries({ship:'victory',w:1728,h:1117,polygons:'fixed',...(city?{view:'free',cam:`${CITY_EYE.join(',')},0,${CITY_PITCH}`}:{}),...parameters}))url.searchParams.set(key,String(value));
  const page=await browser.newPage({viewport:{width:1728,height:1117}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!/404|favicon/.test(m.text()))errors.push(m.text());});
  if(js)await page.route('**/js/**',async route=>{
    const file=normalize(decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/js\//,''));
    if(file.startsWith('..'))return route.abort();
    try{route.fulfill({contentType:'text/javascript',body:await readFile(join(js,file))});}catch{route.fulfill({status:404,body:'not found'});}
  });
  if(assets)await page.route('**/assets/**',async route=>{
    const file=normalize(decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/assets\//,''));
    if(file.startsWith('..'))return route.abort();
    try{route.fulfill({contentType:'application/octet-stream',body:await readFile(join(assets,file))});}catch{route.fallback();}
  });
  const byFile=new Map();for(const [file,find,replace] of edits??[])byFile.set(file,[...(byFile.get(file)??[]),[find,replace]]);
  for(const [file,changes] of byFile)await page.route('**/js/'+file,async route=>{const response=await route.fetch();let text=await response.text();for(const [find,replace] of changes){if(!text.includes(find))console.log('EDIT NOT FOUND',find);text=text.split(find).join(replace);}route.fulfill({response,body:text});});
  await page.addInitScript(instrument);
  await page.goto(url.toString());
  const settleMs=Number(process.env.SETTLE_MS??SETTLE_MS);
  const tLoadStart=Date.now();
  await page.waitForFunction(()=>window.oceanStartup?.state==='ready'||window.oceanStartup?.state==='failed',null,{timeout:180000,polling:200});
  const readyMs=Date.now()-tLoadStart;
  if(process.env.PANEL)await page.evaluate(()=>document.getElementById('performance-toggle')?.click());
  await page.waitForTimeout(settleMs);
  const streamingState=await page.evaluate(()=>({
    startup:window.oceanStartup?.state??'unknown',
    forestUpgrading:Boolean(window.oceanFleet?.terrain?.forestUpgrading),
  }));
  if(battle){
    console.log(' '.repeat(20),'battle:',JSON.stringify(await page.evaluate(fireBroadside,{volleys:[{shots:70,mass:14.5,speed:430,minY:15,maxY:34},{shots:45,mass:14.5,speed:430,minY:3.5,maxY:11}]})));
    await page.waitForTimeout(Number(process.env.BATTLE_SETTLE_MS??8000));
  }
  if(fort){
    const prefab='city_battery',shot={mass:14.5,speed:330,face:1};
    await page.evaluate(aimAtBuilding,{prefab,face:1,height:6,yaw:-14,elevation:6,distance:58});
    await page.waitForTimeout(1500);
    if(fort==='ruin'){
      console.log(' '.repeat(20),'fort:',JSON.stringify(await page.evaluate(fireOnBuilding,{prefab,volleys:[{...shot,shots:24,minY:1,maxY:8,centre:0,span:18}]})));
      await page.waitForTimeout(Number(process.env.BATTLE_SETTLE_MS??8000));
    }
    if(fort==='siege')await page.evaluate(async({prefab,shot,fireText})=>{
      const fire=(0,eval)('('+fireText+')');let round=0;
      window.perfSiege=setInterval(()=>fire({prefab,everyFrames:9,volleys:[{...shot,shots:2,minY:1,maxY:8,centre:(round++%18)-9,span:3}]}),500);
    },{prefab,shot,fireText:fireOnBuilding.toString()});
  }
  if(city==='ruin'||city==='cold'){
    console.log(' '.repeat(20),'city:',JSON.stringify(await page.evaluate(bombardCity,{eye:CITY_EYE,pitch:CITY_PITCH,shots:60,cold:city==='cold'})));
    await page.waitForTimeout(Number(process.env.BATTLE_SETTLE_MS??8000));
  }
  if(ablaze){
    // Two fires amidships, with her powder struck below so the sample is of burning and not of a blast.
    await page.evaluate(()=>{
      const boat=oceanFleet.vessels[0].boat,d=boat.damage,magazine=boat.magazine??d.magazine;if(magazine)magazine.powderKg=0;
      d.fires.push({localPosition:[-2.2,8.6,6],hitZone:'hull',mastGroup:'main',intensity:.7,age:0,seed:.37},{localPosition:[1.8,8.9,-9],hitZone:'hull',mastGroup:'fore',intensity:.66,age:0,seed:.61});
    });
    await page.waitForTimeout(3000);
  }
  if(guns){
    // Her whole battery on one side, already loaded, through the game's own firing queue.
    console.log(' '.repeat(20),'guns:',JSON.stringify(await page.evaluate(async side=>{
      const {fireGunnery}=await import('/js/gunnery-state.js'),gunnery=oceanFleet.vessels[0].gunnery;
      gunnery.setShowTrajectory?.(false);gunnery.readyAtQuarters(side);
      return {side,queued:fireGunnery(gunnery.state,side,{interval:.14})};
    },guns==='starboard'?'starboard':'port')));
    await page.waitForTimeout(Number(gunsWait??0));
  }
  const session=wantProfile?await page.context().newCDPSession(page):null;
  if(session){await session.send('Profiler.enable');await session.send('Profiler.setSamplingInterval',{interval:500});await session.send('Profiler.start');}
  await page.evaluate(()=>perfUploads.clear());
  const cpuBefore=cpuSeconds(),samples=[],sampling=setInterval(()=>samples.push(gpuCounters()),400);
  const result=await page.evaluate(seconds=>new Promise(resolve=>{
    perfWork.length=0;const frames=[];let last=performance.now();const start=last;
    const tick=t=>{frames.push(t-last);last=t;if(t-start<seconds*1000){requestAnimationFrame(tick);return;}
      frames.shift();frames.sort((a,b)=>a-b);const work=[...perfWork].sort((a,b)=>a-b);
      resolve({fps:frames.length/seconds,p50:frames[frames.length>>1],p95:frames[Math.floor(frames.length*.95)],jsMean:work.reduce((s,v)=>s+v,0)/Math.max(1,work.length),jsP95:work[Math.floor(work.length*.95)],stages:window.oceanFrameStages?.()??{}});};
    requestAnimationFrame(tick);}),SAMPLE_SECONDS);
  clearInterval(sampling);
  const cpuAfter=cpuSeconds(),main=(cpuAfter.renderer-cpuBefore.renderer)/SAMPLE_SECONDS,gpuProcess=(cpuAfter.gpu-cpuBefore.gpu)/SAMPLE_SECONDS;
  const g={device:mean(samples.map(s=>s.device)),renderer:mean(samples.map(s=>s.renderer)),tiler:mean(samples.map(s=>s.tiler)),splits:(samples.at(-1).splits-samples[0].splits)/SAMPLE_SECONDS,tiledMB:Math.max(...samples.map(s=>s.tiled))/1048576};
  const stagesTotal=Object.values(result.stages).reduce((sum,v)=>sum+v,0);
  const limit=stagesTotal>CPU_LIMITED_MS?'CPU':g.device>GPU_BUSY_PERCENT?(g.tiler>g.renderer?'GPU vertex':'GPU fragment'):result.p50>17.5?'pacing':'none';
  console.log(label.padEnd(20),`${result.p50.toFixed(0).padStart(5)}/${result.p95.toFixed(0).padEnd(4)} ${result.fps.toFixed(1).padStart(6)}  | ${result.jsMean.toFixed(1).padStart(5)}/${result.jsP95.toFixed(1).padEnd(6)}   | ${main.toFixed(2).padStart(6)} + ${gpuProcess.toFixed(2).padEnd(6)}    | ${g.device.toFixed(0).padStart(4)}% ${g.renderer.toFixed(0).padStart(3)}% ${g.tiler.toFixed(0).padStart(3)}% | ${limit} · tiled ${g.tiledMB.toFixed(0)} MB · splits/s ${g.splits.toFixed(0)} · load ${(readyMs/1000).toFixed(1)}s${streamingState.forestUpgrading?' (streaming)':' (settled)'}`,errors.length?`ERROR ${errors[0].slice(0,120)}`:'');
  console.log(' '.repeat(20),`main thread ${stagesTotal.toFixed(1)} ms:`,Object.entries(result.stages).filter(([,ms])=>ms>=.05).sort((a,b)=>b[1]-a[1]).map(([name,ms])=>`${name} ${ms.toFixed(1)}`).join(' · '));
  if(process.env.PANEL){
    const text=await page.evaluate(()=>document.getElementById('gpu-profile')?.textContent??document.querySelector('[id*=profile]')?.textContent??'');
    console.log(' '.repeat(20),text.split('\n').filter(line=>/ ms$/.test(line)&&!/ 0\.00 ms/.test(line)).map(line=>line.replace(/\s+/g,' ').replace('GPU pass timing','')).join(' | '));
  }
  if(wantUploads){
    const frames=result.fps*SAMPLE_SECONDS,uploads=await page.evaluate(()=>[...perfUploads].map(([label,row])=>[label,row.bytes,row.calls]));
    const total=uploads.reduce((sum,[,bytes])=>sum+bytes,0)/frames/1024;
    console.log(' '.repeat(20),`${total.toFixed(0)} KB uploaded per frame:`);
    // The sixteen largest, and whatever the cannon effects sent however little: a fire or a smoke bank is meant to cost nothing here.
    const cannon=/smoke|fire|roundshot|cannon/i;
    uploads.sort((a,b)=>b[1]-a[1]).forEach(([name,bytes,calls],rank)=>{
      if(rank<16)console.log(' '.repeat(20),`${(bytes/frames/1024).toFixed(1).padStart(8)} KB ${(calls/frames).toFixed(1).padStart(6)} writes  ${name}`);
      else if(cannon.test(name))console.log(' '.repeat(20),`${(bytes/frames).toFixed(1).padStart(8)} B  ${(calls/frames).toFixed(3).padStart(6)} writes  ${name}`);
    });
    if(!uploads.some(([name])=>cannon.test(name)))console.log(' '.repeat(20),'       nothing sent for cannon smoke, fire or shot');
  }
  if(session){
    const {profile}=await session.send('Profiler.stop'),nodes=new Map(profile.nodes.map(n=>[n.id,n])),self=new Map();
    profile.samples.forEach((id,i)=>{const f=nodes.get(id).callFrame;if(/^\((idle|root)\)$/.test(f.functionName))return;const key=`${f.functionName||'(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber+1}`;self.set(key,(self.get(key)??0)+(profile.timeDeltas[i]??0));});
    const frames=result.fps*SAMPLE_SECONDS;
    console.log(' '.repeat(20),'JavaScript per frame, by function:');
    for(const [name,micros] of [...self].sort((a,b)=>b[1]-a[1]).slice(0,18))console.log(' '.repeat(20),`${(micros/1000/frames).toFixed(2).padStart(6)} ms  ${name}`);
  }
  if(process.env.PERF_SHOTS)await page.screenshot({path:`${process.env.PERF_SHOTS}/${label.replace(/\W+/g,'-')}.png`});
  if(wantTextures){
    const t=await textureMemory(page),mib=v=>(v/1048576).toFixed(1).padStart(7);
    console.log(' '.repeat(20),`${mib(t.total)} MiB in live textures · forest surfaces ${mib(Object.values(t.forest).reduce((s,v)=>s+v,0))} MiB (${Object.entries(t.forest).map(([f,v])=>f+' '+mib(v)).join(', ')}) · source copies alive ${t.sources}`);
    console.log(' '.repeat(20),'by format:',Object.entries(t.byFormat).sort((a,b)=>b[1]-a[1]).map(([f,v])=>`${f} ${(v/1048576).toFixed(1)}`).join(' · '),t.unknown.length?`· unsized: ${t.unknown}`:'');
    console.log(' '.repeat(20),`forest fetched: maps ${mib(t.maps)} MiB · blocks ${mib(t.blocks)} MiB · everything under forest-scenery ${mib(t.allForest)} MiB`);
  }
  if(wantTriangles){
    const {frames:cFrames,totals:rawTotals,census}=await countTriangles(page);
    const totals=Object.entries(rawTotals).sort((a,b)=>b[1].triangles-a[1].triangles);
    const indTotal=totals.reduce((sum,[,r])=>sum+r.triangles,0);
    console.log(' '.repeat(20),`${(indTotal/1e6).toFixed(2)} M triangles per frame (frame ${cFrames.join(',')}):`);
    for(const [name,row] of totals)if(row.triangles>=5000)console.log(' '.repeat(20),`${(row.triangles/1e6).toFixed(2).padStart(6)} M ${String(Math.round(row.draws)).padStart(4)} draws  ${name}`);
    if(census){
      const p=census.passes??{visibility:0,color:0,shadow:0,capture:0};
      const delta=census.submittedTotal-indTotal;
      const pct=indTotal>0?(delta/indTotal)*100:0;
      console.log(' '.repeat(20),`GPU census [frame ${census.frameId}]: submitted ${(census.submittedTotal/1e6).toFixed(2)}M (vis ${(p.visibility/1e6).toFixed(2)}M · col ${(p.color/1e6).toFixed(2)}M · shdw ${(p.shadow/1e6).toFixed(2)}M · cap ${(p.capture/1e6).toFixed(2)}M · fixed ${(census.fixedTotal/1e6).toFixed(2)}M) vs independent ${(indTotal/1e6).toFixed(2)}M (Δ ${(delta>=0?'+':'')+(delta/1e3).toFixed(1)}k / ${(pct>=0?'+':'')+pct.toFixed(2)}%)`);
      console.log(' '.repeat(20),`GPU demand [frame ${census.frameId}]: view ${(census.demandTotal/1e6).toFixed(2)}M + shdw ${(census.shadowDemandTotal/1e6).toFixed(2)}M = ${(census.budgeted/1e6).toFixed(2)}M / ${(census.budget/1e6).toFixed(1)}M budget · pxErr ${census.pixels?.toFixed?.(2)??'?'} · gpuMs ${census.gpuMs?.toFixed?.(2)??'n/a'}`);
    }
  }
  await page.close();
}
await browser.close();server.closeAllConnections?.();server.close();process.exit(0);
