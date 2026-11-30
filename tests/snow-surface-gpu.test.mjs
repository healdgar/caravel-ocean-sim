// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// The snow core (js/wgsl/snow-surface.js), run on the GPU as every family runs it through the rain core: where snow
// lies and where it does not, what is buried, what holds a little, and that the meadow's cut and the ground agree.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {chromium} from 'playwright';
import {createDevServer} from '../server.mjs';

test('snow lies on level open ground by height, buries what is lower than it, cures the sward above it, and spares walls, eaves, the shore and the seabed',{timeout:180000},async()=>{
  const server=createDevServer();server.listen(0,'127.0.0.1');await once(server,'listening');let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,args:process.env.WEBGPU_BACKEND==='metal'
      ?['--enable-unsafe-webgpu','--use-angle=metal','--disable-gpu-watchdog']
      :['--enable-unsafe-webgpu','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-watchdog']});
    const page=await browser.newPage();await page.route('**/__snow-surface',r=>r.fulfill({contentType:'text/html',body:'<!doctype html>'}));
    await page.goto('http://127.0.0.1:'+server.address().port+'/__snow-surface');
    const result=await page.evaluate(async()=>{
      const {FRAME_WGSL}=await import('/js/wgsl/common.js');
      const {withCelestialFrame,CELESTIAL_FRAME_FLOATS,FRAME_SNOW}=await import('/js/wgsl/celestial.js');
      const {RAIN_SURFACE_WGSL}=await import('/js/wgsl/rain-surface.js');
      const adapter=await navigator.gpu.requestAdapter();if(!adapter)throw Error('No WebGPU adapter');
      const device=await adapter.requestDevice(),errors=[];device.onuncapturederror=e=>errors.push(e.error.message);
      const B=GPUBufferUsage;
      const code=withCelestialFrame(FRAME_WGSL+RAIN_SURFACE_WGSL+/* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct SnowCase { n: vec4f, world: vec4f, args: vec4f };
@group(0) @binding(1) var<storage, read> cases: array<SnowCase>;
@group(0) @binding(2) var<storage, read_write> outs: array<vec4f>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = cases[id.x];
  let n = normalize(c.n.xyz);
  let s = snowOn(n, c.world.xyz, c.world.w, c.args.x, c.args.y, c.args.z, c.args.w);
  let r = rainWetStanding(vec3f(0.1), 0.8, n, c.world.xyz, c.world.w, 0.5, c.args.x, 1.0 + 0.5 * c.args.y, c.n.w, c.args.z, c.args.w);
  outs[id.x * 4u] = vec4f(s.cover, s.depth, s.roughness, s.wet);
  outs[id.x * 4u + 1u] = vec4f(s.albedo, snowGroundDepth(c.world.xyz));
  outs[id.x * 4u + 2u] = vec4f(r.albedo, r.snow);
  outs[id.x * 4u + 3u] = vec4f(snowCured(c.world.xyz), 0.0, 0.0, 0.0);
}`);
      const module=device.createShaderModule({code,label:'snow surface'});
      const info=await module.getCompilationInfo();errors.push(...info.messages.filter(m=>m.type==='error').map(m=>m.lineNum+': '+m.message));
      const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
      // n.xyz, already; world.xyz, foot; sky, trodden, stand, catches.
      const C=(n,world,args,already=0,foot=0.02)=>[...n,already,...world,foot,...args];
      const level=[0,1,0],up=[0,1,0];
      const cases={
        // Land two metres above the sea; the seabed a metre under it.
        level:C(level,[3.7,2,-11.2],[1,0,-1,1]),
        wall:C([1,0,0],[3.7,3,-11.2],[1,0,-1,1]),
        eaves:C(level,[3.7,2,-11.2],[0,0,-1,1]),
        high:C(level,[3.7,2000,-11.2],[1,0,-1,1]),
        street:C(level,[3.7,2,-11.2],[1,1,-1,1]),
        shore:C(level,[3.7,2,-11.2],[1,0,-1,1],1),
        seabed:C(level,[3.7,-1,-11.2],[1,0,-1,1]),
        buried:C(up,[3.7,2.05,-11.2],[1,0,0.05,0.3]),
        stalk:C(up,[3.7,4,-11.2],[1,0,2,0.3]),
        bare:C(up,[3.7,4,-11.2],[1,0,2,0]),
        lee:C([0.3,0.95,0],[20,2,5],[1,0,-1,1]),
        windward:C([-0.3,0.95,0],[20,2,5],[1,0,-1,1]),
        far:C(level,[8.1,2,40.3],[1,0,-1,1],0,4),
      };
      for(let k=0;k<12;k++)cases['agree'+k]=C(level,[k*7.31-40,2,k*-5.17+12],[1,0,-1,1]);
      const names=Object.keys(cases);
      const caseBuf=device.createBuffer({size:names.length*48,usage:B.STORAGE|B.COPY_DST});
      device.queue.writeBuffer(caseBuf,0,new Float32Array(names.flatMap(k=>cases[k])));
      const outBuf=device.createBuffer({size:names.length*64,usage:B.STORAGE|B.COPY_SRC});
      const read=device.createBuffer({size:names.length*64,usage:B.COPY_DST|B.MAP_READ});
      const frameUBO=device.createBuffer({size:CELESTIAL_FRAME_FLOATS*4,usage:B.UNIFORM|B.COPY_DST});
      const group=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:frameUBO}},{binding:1,resource:{buffer:caseBuf}},{binding:2,resource:{buffer:outBuf}}]});
      async function run({depth,fresh=1,wet=0,airC=-5,wind=[1,0,0]}){
        const frame=new Float32Array(CELESTIAL_FRAME_FLOATS);
        frame.set([0,10,0,0],16);frame.set([0,0.5,0,0],24);frame.set([1000,800,1/1000,1/800],36);frame.set([wind[0],wind[1],wind[2],0],56);
        frame.set(depth,FRAME_SNOW);frame.set([fresh,wet,airC,0],FRAME_SNOW+4);
        device.queue.writeBuffer(frameUBO,0,frame);
        const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
        pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.dispatchWorkgroups(names.length);pass.end();
        enc.copyBufferToBuffer(outBuf,0,read,0,names.length*64);device.queue.submit([enc.finish()]);
        await read.mapAsync(GPUMapMode.READ);const v=new Float32Array(read.getMappedRange().slice(0));read.unmap();
        return Object.fromEntries(names.map((k,i)=>[k,{cover:v[i*16],depth:v[i*16+1],rough:v[i*16+2],wet:v[i*16+3],albedo:[...v.slice(i*16+4,i*16+7)],ground:v[i*16+7],rained:[...v.slice(i*16+8,i*16+11)],rainSnow:v[i*16+11],cured:v[i*16+12]}]));
      }
      const pack=[0.3,0.5,0.8,1.2];
      return {errors,swapped:code.includes('return F.snowDepth'),
        frost:await run({depth:pack}),thaw:await run({depth:pack,fresh:0,wet:0.2,airC:3}),
        windy:await run({depth:pack,wind:[1,0,12]}),none:await run({depth:[0,0,0,0]})};
    });
    assert.deepEqual(result.errors,[]);
    assert.ok(result.swapped,'the production frame hands the shader its snow');
    const {frost,thaw,windy,none}=result;
    // Level open ground: the pack's depth there, uneven by the drift, wholly covered.
    assert.ok(frost.level.depth>0.3*0.5&&frost.level.depth<0.3*1.5,`level depth ${frost.level.depth}`);
    assert.ok(frost.level.cover>0.99,`level cover ${frost.level.cover}`);
    assert.ok(frost.high.depth>1.2*0.5&&frost.high.depth<1.2*1.5,`2000 m depth ${frost.high.depth}`);
    // Walls, eaves and the wet shore take none.
    for(const k of ['wall','eaves'])assert.equal(frost[k].cover,0,k);
    assert.equal(frost.shore.rainSnow,0,'no snow where the sea wets the shore');
    assert.ok(frost.seabed.cover===0&&frost.seabed.ground===0&&frost.seabed.cured===0,'none on the seabed under the sea');
    // A street packs it thinner and greyer than open ground beside it.
    assert.ok(frost.street.depth<frost.level.depth*0.3,'a street packs its snow');
    assert.ok(frost.street.albedo[0]<frost.level.albedo[0]-0.1,'a street greys its snow');
    // A blade lower than the snow is under it; a tall stalk holds the share it catches of what is fresh; none, nothing.
    assert.ok(frost.buried.cover>0.99,`buried ${frost.buried.cover}`);
    assert.ok(Math.abs(frost.stalk.cover-0.3)<0.02,`stalk ${frost.stalk.cover}`);
    assert.equal(frost.bare.cover,0);
    // The meadow's cut reads the same depth as the ground it stands on (no wind, level, open).
    for(let k=0;k<12;k++){const c=frost['agree'+k];assert.ok(Math.abs(c.depth-c.ground)<1e-5,`agree${k}: ${c.depth} vs ${c.ground}`);}
    // Where snow lies the sward is cured to straw; with none lying it keeps its own colour.
    assert.ok(frost.level.cured>0.99,`cured ${frost.level.cured}`);
    for(const k of Object.keys(none))assert.equal(none[k].cured,0,k);
    // A far pixel takes the share covered, never more than full.
    assert.ok(frost.far.cover>0&&frost.far.cover<=1);
    // Wind drifts it into the lee and scours what faces it.
    assert.ok(windy.lee.depth>windy.windward.depth*1.5,`lee ${windy.lee.depth} windward ${windy.windward.depth}`);
    // In a thaw old snow is grey and wet, and glossier.
    assert.ok(thaw.level.wet>0.5&&thaw.level.rough<frost.level.rough,'a thaw wets the snow');
    assert.ok(thaw.level.albedo[0]<frost.level.albedo[0],'old wet snow is greyer than new');
    // Through the rain core: the surface takes the snow's albedo by its cover.
    assert.ok(frost.level.rainSnow>0.99&&frost.level.rained[0]>0.8,'the rain core lays the snow');
    // No snow lying, no snow anywhere.
    for(const k of Object.keys(none))assert.equal(none[k].cover,0,k);
  }finally{await browser?.close();server.closeAllConnections?.();server.close();}
});
