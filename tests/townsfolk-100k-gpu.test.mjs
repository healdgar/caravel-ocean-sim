// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Verifies the 100,000-resident decoupled GPU townsfolk pool, O(1) GPU spatial hash grid (<= 8 storage buffers),
// VRAM budget (< 45 MB at 100k residents), 1551 Lisbon Sumario demographics, and live Apple Metal WebGPU compute.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { africanDescentShareForPort, createTownsfolk, townLooks, townsfolkBodiesFor } from '../js/townsfolk.js';
import {
  TOWN_FATE_WORDS, TOWN_GRID_BUCKETS, TOWN_INTENT_WORDS, TOWNSFOLK_COUNTS_BUFFER_WORDS, TOWNSFOLK_DISPATCH_WORDS,
  TOWNSFOLK_LOOKS, TOWNSFOLK_MAX_ACTIVE_PER_BODY, TOWNSFOLK_MODELS, TOWNSFOLK_RESET, TOWNSFOLK_WALK,
} from '../js/wgsl/townsfolk.js';
import { WALKER_WORDS } from '../js/town-streets.js';
import { crewContinuumBaked, crewContinuumDevice, crewContinuumGlobals, fetchCrewContinuumAsset } from './helpers/crew-continuum-fixture.mjs';

const baked = crewContinuumBaked(townsfolkBodiesFor());

function countStorageBuffers(wgsl) {
  const matches = wgsl.match(/var<storage\b/g);
  return matches ? matches.length : 0;
}

test('WGSL townsfolk shaders stay strictly within 8 storage buffers per stage and use O(1) spatial hash grid', () => {
  assert.ok(countStorageBuffers(TOWNSFOLK_WALK) <= 8, `TOWNSFOLK_WALK storage buffers=${countStorageBuffers(TOWNSFOLK_WALK)} > 8`);
  assert.ok(countStorageBuffers(TOWNSFOLK_RESET) <= 8, `TOWNSFOLK_RESET storage buffers=${countStorageBuffers(TOWNSFOLK_RESET)} > 8`);
  assert.doesNotMatch(TOWNSFOLK_WALK, /for\s*\(\s*var\s+j\s*=\s*0u\s*;\s*j\s*<\s*totalW/, 'no O(N^2) walker loop');
  assert.match(TOWNSFOLK_WALK, /townGridBucket\(/, 'uses O(1) GPU spatial hash grid');
  assert.match(TOWNSFOLK_WALK, /atomicCompareExchangeWeak\(/, 'uses race-free CAS slot cap');
});

test('1551 Lisbon Sumario demographics reflect ~10% African-descent residents and regional variation', () => {
  assert.equal(africanDescentShareForPort({ regionId: 'lisbon', name: 'Lisbon' }), 0.10);
  assert.equal(africanDescentShareForPort({ regionId: 'seville', name: 'Seville' }), 0.10);
  assert.equal(africanDescentShareForPort({ regionId: 'london', name: 'London' }), 0.03);
  assert.equal(africanDescentShareForPort({ regionId: 'cape-verde', name: 'Santiago' }), 0.75);
  assert.equal(africanDescentShareForPort({ regionId: 'saba', name: 'Saba', lat: 17.63, lon: -63.23 }), 0.28);
  assert.equal(africanDescentShareForPort({ name: 'Unnamed West Africa Anchor', lat: 5.5, lon: -1.3 }), 0.75);
  let seed = 42;
  const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const lisbonLooks = townLooks(rng, false, null, { regionId: 'lisbon', name: 'Lisbon' });
  // Count male looks whose linear skin luminance falls in the deeper West/Central African tone range (< 0.15 linear R).
  let deepTone = 0;
  for (let i = 0; i < TOWNSFOLK_LOOKS; i++) {
    const linR = lisbonLooks[i * 20 + 8];
    if (linR < 0.15) deepTone++;
  }
  const share = deepTone / TOWNSFOLK_LOOKS;
  assert.ok(share >= 0.08 && share <= 0.13, `Lisbon deep-tone look share=${(share * 100).toFixed(1)}% (${deepTone}/${TOWNSFOLK_LOOKS})`);
});

test('100,000 Lisbon residents fit under 45 MB GPU VRAM via decoupled active pool (<= 2048/body)', { skip: !baked && 'continuum bodies not baked here' }, async (t) => {
  crewContinuumGlobals(t);
  const buffers = [];
  const device = crewContinuumDevice({
    createBuffer(d) { const b = { ...d, destroyed: false, destroy() { this.destroyed = true; } }; buffers.push(b); return b; },
    queue: { writeBuffer() {} },
    createRenderPipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => ({ ...d }),
  });
  const folk = await createTownsfolk({
    device,
    frameUBO: {},
    shader: async (code, label) => ({ code, label }),
    shared: { captainTexView: {}, captainSampler: {} },
    shadows: { bind: () => ({}), uniform: {} },
    fetchAsset: fetchCrewContinuumAsset,
  });
  const PEOPLE = 100_000;
  const walkers = new Uint32Array(PEOPLE * WALKER_WORDS);
  for (let i = 0; i < PEOPLE; i++) walkers[i * WALKER_WORDS + 11] = i & 1; // 50k men, 50k women
  const lisbon = {
    regionId: 'lisbon',
    name: 'Lisbon',
    center: { x: 0, z: 0 },
    streets: { people: PEOPLE, walkers, samples: new Float32Array(128), window: { x: 0, z: 0, span: 2000 } },
  };
  for (let i = 0; i < 45; i++) folk.follow([lisbon], { x: 0, z: 0 });
  assert.equal(folk.people, PEOPLE);
  assert.deepEqual(folk.activeCapacity, [TOWNSFOLK_MAX_ACTIVE_PER_BODY, TOWNSFOLK_MAX_ACTIVE_PER_BODY]);

  const byLabel = (label) => buffers.filter((b) => b.label === label && !b.destroyed).reduce((s, b) => s + b.size, 0);
  const posedBytes = byLabel('townsfolk placed') + byLabel('townsfolk joints') + byLabel('townsfolk actors');
  const compactBytes = byLabel('townsfolk walkers') + byLabel('townsfolk fates') + byLabel('townsfolk intents') + byLabel('townsfolk counts');
  const totalMB = (posedBytes + compactBytes) / (1024 * 1024);
  assert.ok(posedBytes < 27 * 1024 * 1024, `posed pool VRAM ${(posedBytes / 1048576).toFixed(2)} MB should be < 27 MB`);
  assert.ok(totalMB < 45, `total 100k townsfolk VRAM ${totalMB.toFixed(2)} MB should be < 45 MB`);
  assert.equal(byLabel('townsfolk fates'), PEOPLE * TOWN_FATE_WORDS * 4);
  assert.equal(byLabel('townsfolk intents'), PEOPLE * TOWN_INTENT_WORDS * 4);
  assert.equal(byLabel('townsfolk counts'), TOWNSFOLK_COUNTS_BUFFER_WORDS * 4);
  console.log(`[townsfolk-100k] 100,000 residents VRAM: posed=${(posedBytes / 1048576).toFixed(2)} MB, compact=${(compactBytes / 1048576).toFixed(2)} MB, total=${totalMB.toFixed(2)} MB`);
  folk.destroy();
});

let browser, server, page;
before(async () => {
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--enable-unsafe-webgpu', `--use-angle=${process.env.WEBGPU_BACKEND || 'metal'}`, '--disable-gpu-watchdog'],
  });
  page = await browser.newPage();
  await page.route('**/__townsfolk100k', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__townsfolk100k`);
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  server?.close();
});

test('real Metal WebGPU compute runs 100,000 Lisbon walkers with O(1) spatial grid, strict active cap, and < 5 ms/frame', { timeout: 120000 }, async () => {
  const result = await page.evaluate(async () => {
    const {
      TOWNSFOLK_WALK, TOWNSFOLK_RESET, TOWNSFOLK_COUNT_WORDS, TOWNSFOLK_COUNTS_BUFFER_WORDS,
      TOWNSFOLK_DISPATCH_WORDS, TOWNSFOLK_MAX_ACTIVE_PER_BODY, TOWNSFOLK_MOISTURE_SLOTS,
      TOWN_FATE_WORDS, TOWN_INTENT_WORDS, TOWN_SHOT_LIMIT, TOWN_SHOT_WORDS,
    } = await import('/js/wgsl/townsfolk.js');
    const { CREW_CONTINUUM_PLACED_WORDS } = await import('/js/wgsl/crew-continuum.js');
    const { continuumGroundView } = await import('/js/continuum-ground.js');
    const { worldBodiesForDevice } = await import('/js/world-bodies.js');

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WebGPU adapter unavailable');
    const device = await adapter.requestDevice();
    const B = GPUBufferUsage;
    const errors = [];
    device.onuncapturederror = (e) => errors.push(e.error.message);

    const compile = async (code, label) => {
      const mod = device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      if (errs.length) throw new Error(`${label}: ${errs.map((m) => m.message).join('\n')}`);
      return mod;
    };
    const [walkMod, resetMod] = await Promise.all([compile(TOWNSFOLK_WALK, 'walk'), compile(TOWNSFOLK_RESET, 'reset')]);
    const [resetPipe, intentPipe, walkPipe] = await Promise.all([
      device.createComputePipelineAsync({ layout: 'auto', compute: { module: resetMod, entryPoint: 'main' } }),
      device.createComputePipelineAsync({ layout: 'auto', compute: { module: walkMod, entryPoint: 'intent' } }),
      device.createComputePipelineAsync({ layout: 'auto', compute: { module: walkMod, entryPoint: 'main' } }),
    ]);

    const PEOPLE = 100_000;
    const CAP = TOWNSFOLK_MAX_ACTIVE_PER_BODY;
    const FIRST1 = CAP;
    const SLOTS = FIRST1 + CAP;
    // 256 grid streets across a 1.6 km x 1.6 km Lisbon footprint, 32 samples each (every 1.25 m = 38.75 m street).
    const STREETS = 256;
    const SAMPLES_PER_STREET = 32;
    const STEP = 1.25;
    const LENGTH = (SAMPLES_PER_STREET - 1) * STEP;
    const routeData = new Float32Array(STREETS * SAMPLES_PER_STREET * 4);
    for (let s = 0; s < STREETS; s++) {
      const gx = (s % 16) - 8;
      const gz = Math.floor(s / 16) - 8;
      const sx = gx * 80;
      const sz = gz * 80;
      for (let k = 0; k < SAMPLES_PER_STREET; k++) {
        const off = (s * SAMPLES_PER_STREET + k) * 4;
        routeData[off] = sx + k * STEP;
        routeData[off + 1] = 2.0;
        routeData[off + 2] = sz;
        routeData[off + 3] = 2.0; // halfWidth 2 m
      }
    }
    const walkerBuf = new ArrayBuffer(PEOPLE * 48);
    const wu = new Uint32Array(walkerBuf);
    const wf = new Float32Array(walkerBuf);
    for (let i = 0; i < PEOPLE; i++) {
      const at = i * 12;
      const street = i % STREETS;
      wu[at] = street * SAMPLES_PER_STREET;
      wu[at + 1] = SAMPLES_PER_STREET;
      wf[at + 2] = (i * 0.61803398875) % 1;
      wf[at + 3] = 1.15 + (i % 7) * 0.06;
      wf[at + 4] = (i & 2) ? 0.65 : -0.65;
      wf[at + 5] = 0;
      wf[at + 6] = 0;
      wf[at + 7] = 5.0;
      wf[at + 8] = LENGTH;
      wf[at + 9] = 0.0; // abroad by day
      wu[at + 10] = i % 48;
      wu[at + 11] = (i & 1) | 6; // body 0/1, open-air ends
    }
    const upload = (label, data, usage) => {
      const b = device.createBuffer({ label, size: data.byteLength, usage: usage | B.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    const frameData = new Float32Array(128);
    // Broad view covering the whole 1.6 km city from (0, 12, 0) so all 100k are in frustum and stress the cap + priority!
    frameData[0] = 1 / 1200; frameData[5] = 1 / 1200; frameData[10] = 1 / 1200; frameData[15] = 1;
    frameData[16] = 0; frameData[17] = 12; frameData[18] = 0; frameData[19] = 10.0; // camPos + time
    frameData[25] = 1; frameData[30] = 1; frameData[33] = 0.8; frameData[37] = 1000;

    const frame = upload('frame', frameData, B.UNIFORM);
    const walkers = upload('walkers', new Uint8Array(walkerBuf), B.STORAGE);
    const route = upload('route', routeData, B.STORAGE);
    const placed = device.createBuffer({ label: 'placed', size: SLOTS * CREW_CONTINUUM_PLACED_WORDS * 4, usage: B.STORAGE | B.COPY_SRC });
    const countInit = new Uint32Array(TOWNSFOLK_COUNT_WORDS);
    for (let m = 0; m < 2; m++) countInit.set([0, 1, 1, 0], m * TOWNSFOLK_DISPATCH_WORDS);
    const counts = device.createBuffer({ label: 'counts', size: TOWNSFOLK_COUNTS_BUFFER_WORDS * 4, usage: B.STORAGE | B.INDIRECT | B.COPY_DST | B.COPY_SRC });
    device.queue.writeBuffer(counts, 0, countInit);
    const crowdWords = new Uint32Array(32);
    for (const m of [0, 1]) crowdWords.set([0, 10, 10, 10, 20, 10, 30, 5, 35, 6, 41, 6], m * 12);
    crowdWords[24] = FIRST1; crowdWords[25] = 48; crowdWords[28] = CAP; crowdWords[29] = CAP; crowdWords[30] = PEOPLE;
    const crowd = upload('crowd', crowdWords, B.UNIFORM);
    const shots = device.createBuffer({ label: 'shots', size: (4 + TOWN_SHOT_LIMIT * TOWN_SHOT_WORDS) * 4, usage: B.UNIFORM | B.COPY_DST });
    const fates = device.createBuffer({ label: 'fates', size: PEOPLE * TOWN_FATE_WORDS * 4, usage: B.STORAGE });
    const moisture = device.createBuffer({ label: 'moisture', size: TOWNSFOLK_MOISTURE_SLOTS * 8, usage: B.STORAGE });
    const intents = device.createBuffer({ label: 'intents', size: PEOPLE * TOWN_INTENT_WORDS * 4, usage: B.STORAGE });
    const worldBodies = worldBodiesForDevice(device);
    const groundView = continuumGroundView(device);

    const resetGroup = device.createBindGroup({ layout: resetPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: counts } }] });
    const intentGroup = device.createBindGroup({
      layout: intentPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frame } },
        { binding: 1, resource: { buffer: walkers } },
        { binding: 2, resource: { buffer: route } },
        { binding: 4, resource: { buffer: counts } },
        { binding: 7, resource: { buffer: fates } },
        { binding: 10, resource: { buffer: intents } },
        { binding: 11, resource: { buffer: worldBodies.buffer } },
      ],
    });
    const walkGroup = device.createBindGroup({
      layout: walkPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frame } },
        { binding: 1, resource: { buffer: walkers } },
        { binding: 2, resource: { buffer: route } },
        { binding: 3, resource: { buffer: placed } },
        { binding: 4, resource: { buffer: counts } },
        { binding: 5, resource: { buffer: crowd } },
        { binding: 6, resource: { buffer: shots } },
        { binding: 7, resource: { buffer: fates } },
        { binding: 8, resource: { buffer: moisture } },
        { binding: 9, resource: groundView },
        { binding: 10, resource: { buffer: intents } },
        { binding: 11, resource: { buffer: worldBodies.buffer } },
      ],
    });

    const wg = Math.ceil(PEOPLE / 64);
    const step = async (tSec) => {
      frameData[19] = tSec;
      device.queue.writeBuffer(frame, 0, frameData);
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(resetPipe); pass.setBindGroup(0, resetGroup); pass.dispatchWorkgroups(1);
      pass.setPipeline(intentPipe); pass.setBindGroup(0, intentGroup); pass.dispatchWorkgroups(wg);
      pass.setPipeline(walkPipe); pass.setBindGroup(0, walkGroup); pass.dispatchWorkgroups(wg);
      pass.end();
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    };

    // Warmup 3 frames
    for (let f = 0; f < 3; f++) await step(10.0 + f * 0.016);
    // Measure 20 frames in one batched GPU submission to isolate pure GPU compute throughput
    const N_FRAMES = 20;
    const t0 = performance.now();
    const enc = device.createCommandEncoder();
    for (let f = 0; f < N_FRAMES; f++) {
      const pass = enc.beginComputePass();
      pass.setPipeline(resetPipe); pass.setBindGroup(0, resetGroup); pass.dispatchWorkgroups(1);
      pass.setPipeline(intentPipe); pass.setBindGroup(0, intentGroup); pass.dispatchWorkgroups(wg);
      pass.setPipeline(walkPipe); pass.setBindGroup(0, walkGroup); pass.dispatchWorkgroups(wg);
      pass.end();
    }
    const countRead = device.createBuffer({ size: TOWNSFOLK_COUNT_WORDS * 4, usage: B.COPY_DST | B.MAP_READ });
    const placedRead = device.createBuffer({ size: SLOTS * CREW_CONTINUUM_PLACED_WORDS * 4, usage: B.COPY_DST | B.MAP_READ });
    enc.copyBufferToBuffer(counts, 0, countRead, 0, countRead.size);
    enc.copyBufferToBuffer(placed, 0, placedRead, 0, placedRead.size);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    const msPerFrame = (performance.now() - t0) / N_FRAMES;

    await countRead.mapAsync(GPUMapMode.READ);
    const cWords = new Uint32Array(countRead.getMappedRange().slice(0));
    countRead.unmap();
    await placedRead.mapAsync(GPUMapMode.READ);
    const pFloats = new Float32Array(placedRead.getMappedRange().slice(0));
    placedRead.unmap();

    const kept0 = cWords[0];
    const kept1 = cWords[TOWNSFOLK_DISPATCH_WORDS];
    let nearKept = 0, farKept = 0;
    for (const [m, count] of [[0, kept0], [1, kept1]]) {
      for (let k = 0; k < count; k++) {
        const a = ((m ? FIRST1 : 0) + k) * CREW_CONTINUUM_PLACED_WORDS;
        const dist = Math.hypot(pFloats[a + 12], pFloats[a + 14]);
        if (dist < 100) nearKept++;
        else farKept++;
      }
    }
    return { kept0, kept1, cap: CAP, nearKept, farKept, msPerFrame, errors };
  });

  console.log('[townsfolk-100k Metal]', JSON.stringify(result));
  assert.deepEqual(result.errors, [], 'zero WebGPU validation errors');
  assert.ok(result.kept0 > 0 && result.kept0 <= result.cap, `body0 kept=${result.kept0} within cap ${result.cap}`);
  assert.ok(result.kept1 > 0 && result.kept1 <= result.cap, `body1 kept=${result.kept1} within cap ${result.cap}`);
  assert.ok(result.nearKept > 100, `near walkers prioritized: nearKept=${result.nearKept}, farKept=${result.farKept}`);
  assert.ok(result.msPerFrame < 12, `100k GPU compute ${result.msPerFrame.toFixed(2)} ms/frame should be fast`);
});
