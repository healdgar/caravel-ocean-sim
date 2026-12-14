// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { createInlandWaterSampler } from '../js/inland-water.js';
import { boardFolkStreets, isMountedSoul } from '../js/board-folk.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { HERDS_STEP_WGSL } from '../js/wgsl/herds.js';
import { marineFaunaWaterTempNorm } from '../js/marine-fauna.js';

test('asymmetric river bankTuck sampler, coarse-DEM bypass removal, narrow-alley mount guard, and GPU deadlock breakers', () => {
  // 1. Asymmetric river reach (p[9]=hwL=14.0, p[10]=hwR=9.0, p[11]=crestHwL=17.0, p[12]=crestHwR=11.0)
  // Running along +Z from (0, 0) to (0, 100): seg tangent (0, 1) -> nx = -1, nz = 0 -> signedLat = -x.
  // So x > 0 is signedLat < 0 (LEFT, hwL=14.0 + 0.35*(17-14)=15.05) and x < 0 is signedLat > 0 (RIGHT, hwR=9.0 + 0.35*(11-9)=9.7).
  const country = {
    riverReaches: [{
      id: 0,
      isCanal: false,
      points: [
        [0, 0, 10, 8.3, 2.5, 0, 1, 0, 0, 14.0, 9.0, 17.0, 11.0],
        [0, 100, 10, 8.3, 2.5, 0, 1, 0, 0, 14.0, 9.0, 17.0, 11.0],
      ],
    }],
  };
  const sampler = createInlandWaterSampler(country);
  assert.ok(sampler(14.4, 50), 'outer asymmetric bank + bankTuck (x=14.4 vs hwL=14.0, crest=17.0) must be blocked as inland water');
  assert.equal(sampler(-12.5, 50), null, 'dry ground outside narrower right bank (x=-12.5 vs hwR=9.0, crest=11.0) stays dry');

  // 2. Coarse-DEM smearing +3.5 m ABOVE river surface (gy=11.8 vs iw.wy=8.3) must STILL be blocked!
  const coarseHighHeight = (x) => (Math.abs(x) < 16 ? 11.8 : 13.0);
  const res = boardFolkStreets({
    plan: {
      si: 'all', day: 1, date: 'Spring 1, AD 1550', sunday: false,
      people: [{
        id: 101, name: 'Mor', surname: 'Manuel', sex: 'f', age: 28, role: 'baker',
        goal: 'work', there: 'at work', via: 'the lane', open: true, run: false, pace: 1.2,
        home: [-30, 50], route: [-30, 50, 35, 50],
      }],
      others: [],
    },
    origin: { x: 0, z: 0 },
    heightAt: coarseHighHeight,
    inlandWaterAt: sampler,
  });
  assert.equal(res.people, 1);
  for (let k = 0; k < res.samples.length; k += 4) {
    const sx = res.samples[k], sz = res.samples[k + 2];
    assert.equal(sampler(sx, sz), null, `walker sample (${sx}, ${sz}) must never enter carved river even when coarse DEM smears +3.5 m above wy`);
  }

  // 3. Narrow-alley mount guard keeps riders off tight alleys / zero-width building pinches
  const courier = { id: 7, age: 30, role: 'courier', goal: 'work' };
  const merchant = { id: 9, age: 35, role: 'merchant', goal: 'work', mounted: true };
  assert.equal(isMountedSoul(courier, { crowdCount: 80, routeMetres: 120, minHalfW: 0.16, avgHalfW: 1.8 }), false, 'courier cannot ride through 0.16 m pinch');
  assert.equal(isMountedSoul(merchant, { crowdCount: 80, routeMetres: 120, minHalfW: 0.0, avgHalfW: 1.9 }), false, 'explicit mount cannot ride through 0 m building pinch');
  assert.equal(isMountedSoul(courier, { crowdCount: 80, routeMetres: 120, minHalfW: 0.95, avgHalfW: 1.8 }), true, 'courier rides freely on wide streets');

  // 4. Both GPU shaders carry the bounded horse-vs-pedestrian deadlock breaker
  assert.match(TOWNSFOLK_WALK, /mountBlocked/, 'TOWNSFOLK_WALK distinguishes moving mounts from immovable static solids');
  assert.match(HERDS_STEP_WGSL, /mountStallS/, 'HERDS_STEP_WGSL gives street mounts a bounded stall-breaker');
  assert.match(HERDS_STEP_WGSL, /mountEscape/, 'HERDS_STEP_WGSL releases narrow-lane street-mount deadlocks');

  // 5. Biome temperature normalization across Tropical, Temperate (Lisbon), and Cold (Downeast Maine)
  assert.ok(marineFaunaWaterTempNorm({ meanAnnualTempC: 26.8 }) > 0.85, 'Caribbean tropical waterTempNorm > 0.85');
  const lisbonT = marineFaunaWaterTempNorm({ meanAnnualTempC: 16.5 });
  assert.ok(lisbonT > 0.35 && lisbonT < 0.65, `Lisbon temperate waterTempNorm=${lisbonT} in (0.35, 0.65)`);
  assert.ok(marineFaunaWaterTempNorm({ meanAnnualTempC: 8.2 }) < 0.22, 'Downeast Maine cold waterTempNorm < 0.22');
});

test('marine fauna One-Continuum pipeline, Nano Banana 3 PBR atlases, biome guilds, and GPU SWIM animation execute cleanly on WebGPU', { timeout: 180000 }, async () => {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'],
    });
    const page = await browser.newPage();
    await page.route('**/__marine_fauna_test', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(origin + '/__marine_fauna_test');

    const result = await page.evaluate(async () => {
      const { createMarineFauna, loadMarineFauna, MARINE_FAUNA_TYPES } = await import('/js/marine-fauna.js');
      const { createWaterOptics } = await import('/js/water-optics.js');
      const { CONTINUUM_RECORD_WORDS } = await import('/js/continuum-format.js');
      const { MARINE_FAUNA_POSE } = await import('/js/wgsl/marine-fauna.js');

      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw Error('No WebGPU adapter');
      const device = await adapter.requestDevice();
      const errors = [];
      device.onuncapturederror = (e) => errors.push(e.error.message);

      const shader = async (code, label) => {
        const mod = device.createShaderModule({ code, label });
        const bad = (await mod.getCompilationInfo()).messages.filter((m) => m.type === 'error');
        if (bad.length) throw Error(`${label}: ${bad.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n')}`);
        return mod;
      };

      const loaded = await loadMarineFauna();
      const manifestTypes = loaded.manifest.types;

      const B = GPUBufferUsage, T = GPUTextureUsage;
      const frameData = new Float32Array(256);
      frameData.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
      frameData.set([0, -2.2, 0, 5.4], 16);        // camPos underwater
      frameData.set([1, 0, 0, 0], 20);
      frameData.set([0, 1, 0, 0], 24);
      frameData.set([0, 0, 1, 0], 28);
      frameData.set([0.3, 0.85, 0.42, 0], 32);
      frameData.set([1280, 720, 1 / 1280, 1 / 720], 40);
      frameData.set([0.8, 0.6, 8.0, 0.6], 56);
      frameData.set([20, 0.3, 1.2, 85.0], 72);
      const frameUBO = device.createBuffer({ size: frameData.byteLength, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(frameUBO, 0, frameData);

      // Sloped coastal seabed from +1.2 m (intertidal rocky granite) down to -12.0 m (subtidal reef/kelp shelf)
      const N = 64;
      const elevArr = new Float32Array(N * N);
      const rockyArr = new Uint8Array(N * N);
      for (let z = 0; z < N; z++) {
        for (let x = 0; x < N; x++) {
          const wz = (z / (N - 1) - 0.5) * 200;
          const wx = (x / (N - 1) - 0.5) * 200;
          elevArr[z * N + x] = -4.2 - 0.08 * wz + 1.8 * Math.sin(wx * 0.07) * Math.cos(wz * 0.06);
          rockyArr[z * N + x] = wx > -20 ? 220 : 20;
        }
      }
      const elevTex = device.createTexture({ size: [N, N], format: 'r32float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      device.queue.writeTexture({ texture: elevTex }, elevArr, { bytesPerRow: N * 4 }, [N, N]);

      const landData = new Float32Array(32);
      landData.set([0, 0, 200, N], 0);
      const landUBO = device.createBuffer({ size: 256, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(landUBO, 0, landData);

      const nearDomain = device.createBuffer({ size: 64, usage: B.UNIFORM | B.COPY_DST });
      const nearElev = device.createBuffer({ size: 64, usage: B.STORAGE | B.COPY_DST });

      const dummy2d = (fmt, bytes = 4) => {
        const tex = device.createTexture({ size: [1, 1], format: fmt, usage: T.TEXTURE_BINDING | T.COPY_DST });
        device.queue.writeTexture({ texture: tex }, new Uint8Array(bytes), { bytesPerRow: bytes }, [1, 1]);
        return tex;
      };
      const transTex = dummy2d('rgba8unorm', 4);
      const skyTex = dummy2d('rgba8unorm', 4);
      const envTex = device.createTexture({ size: [1, 1, 6], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const shadowTex = device.createTexture({ size: [4, 4], format: 'depth32float', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT });
      const clothBuf = device.createBuffer({ size: 64, usage: B.STORAGE | B.COPY_DST });
      const shadowUBO = device.createBuffer({ size: 256, usage: B.UNIFORM | B.COPY_DST });
      const sampClamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const sampCmp = device.createSampler({ compare: 'less' });

      const cloudUbo = device.createBuffer({ size: 128, usage: B.UNIFORM | B.COPY_DST });
      const cloudTex = dummy2d('rgba8unorm', 4);
      const cloudSmp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const clouds = {
        bindVolume(pipe) {
          return device.createBindGroup({
            layout: pipe.getBindGroupLayout(1),
            entries: [
              { binding: 0, resource: { buffer: cloudUbo } },
              { binding: 5, resource: cloudTex.createView() },
              { binding: 6, resource: cloudSmp },
            ],
          });
        },
      };

      const resources = [
        [0, { buffer: frameUBO }],
        [1, transTex.createView()],
        [2, skyTex.createView()],
        [3, sampClamp],
        [4, envTex.createView({ dimension: 'cube' })],
        [19, { buffer: shadowUBO }],
        [20, shadowTex.createView()],
        [21, sampCmp],
        [24, { buffer: clothBuf }],
      ];

      const shelterTex = dummy2d('rgba16float', 8);
      const waterOptics = await createWaterOptics({ device, shader, frameUBO, format: 'rgba16float', samples: 1, width: 64, height: 64 });

      async function probeBiome(label, clarity, meanAnnualTempC, camPos) {
        frameData.set(camPos, 16);
        device.queue.writeBuffer(frameUBO, 0, frameData);
        const coastalField = {
          shelterView: shelterTex.createView(),
          sampler: sampClamp,
          window: [0, 0, 100, clarity],
        };
        const fauna = await createMarineFauna({
          device, shader, landUBO, elevationView: elevTex.createView(), nearDomain, nearElevation: nearElev,
          coastalField, rockyShoreMask: rockyArr, rockyShoreSize: N,
          climateProfile: { meanAnnualTempC, latitude: meanAnnualTempC > 22 ? 17.6 : meanAnnualTempC > 13 ? 38.7 : 43.8 },
          resources, clouds, waterOptics, format: 'rgba16float', samples: 4, isMobile: false,
        });

        const colorTex = device.createTexture({ size: [128, 128], format: 'rgba16float', sampleCount: 4, usage: T.RENDER_ATTACHMENT });
        const depthTex = device.createTexture({ size: [128, 128], format: 'depth32float', sampleCount: 4, usage: T.RENDER_ATTACHMENT });
        const subColor = device.createTexture({ size: [64, 64], format: 'rgba16float', usage: T.RENDER_ATTACHMENT });
        const subDepth = device.createTexture({ size: [64, 64], format: 'depth32float', usage: T.RENDER_ATTACHMENT });

        const enc = device.createCommandEncoder({ label });
        const cp = enc.beginComputePass();
        fauna.encode(cp);
        cp.end();

        const sp = enc.beginRenderPass({
          colorAttachments: [{ view: subColor.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          depthStencilAttachment: { view: subDepth.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
        });
        fauna.drawSubmerged(sp, false);
        sp.end();

        const rp = enc.beginRenderPass({
          colorAttachments: [{ view: colorTex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          depthStencilAttachment: { view: depthTex.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
        });
        fauna.draw(rp);
        rp.end();

        const readCount = device.createBuffer({ size: 16, usage: B.COPY_DST | B.MAP_READ });
        const readRecs = device.createBuffer({ size: fauna.scene.records.size, usage: B.COPY_DST | B.MAP_READ });
        enc.copyBufferToBuffer(fauna.stoodBuf, 0, readCount, 0, 16);
        enc.copyBufferToBuffer(fauna.scene.records, 0, readRecs, 0, fauna.scene.records.size);
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();

        await readCount.mapAsync(GPUMapMode.READ);
        const stood = new Uint32Array(readCount.getMappedRange())[3];
        readCount.unmap();

        await readRecs.mapAsync(GPUMapMode.READ);
        const recU32 = new Uint32Array(readRecs.getMappedRange());
        const recF32 = new Float32Array(recU32.buffer, recU32.byteOffset, recU32.length);
        const byType = new Array(MARINE_FAUNA_TYPES.length).fill(0);
        let maxFishY = -Infinity;
        let minFishClearance = Infinity;
        const limit = Math.min(stood, fauna.stats.capacity);
        for (let i = 0; i < limit; i++) {
          const base = i * CONTINUUM_RECORD_WORDS;
          const tId = recU32[base + 8] & 0xffff;
          if (tId < byType.length) byType[tId]++;
          if (tId <= 4) {
            const fy = recF32[base + 1];
            if (fy > maxFishY) maxFishY = fy;
            if (-fy < minFishClearance) minFishClearance = -fy;
          }
        }
        readRecs.unmap();
        readCount.destroy();
        readRecs.destroy();
        colorTex.destroy();
        depthTex.destroy();
        subColor.destroy();
        subDepth.destroy();
        const draws = fauna.continuumDraws().length;
        fauna.destroy();
        return { stood, draws, byType, maxFishY, minFishClearance };
      }

      const tropical = await probeBiome('tropical', 0.90, 26.8, [0, -2.5, 0, 5.4]);
      const temperate = await probeBiome('temperate', 0.22, 16.5, [0, -2.2, -32, 5.4]);
      const cold = await probeBiome('cold', 0.16, 8.0, [10, -1.8, -38, 5.4]);

      return {
        errors,
        manifestCount: manifestTypes.length,
        poseVec4s: MARINE_FAUNA_POSE,
        tropical,
        temperate,
        cold,
      };
    });

    assert.deepEqual(result.errors, [], `WebGPU errors: ${result.errors.join('; ')}`);
    assert.equal(result.manifestCount, 12, 'All 12 marine fauna prototypes present');
    assert.equal(result.poseVec4s, 3, 'Lean 3 vec4f pose stride per fauna instance');

    // Tropical biome: reef fish, spiny lobster, blue crab, queen conch, giant clam; ZERO cold species
    assert.ok(result.tropical.stood >= 120, `tropical spawned ${result.tropical.stood} fauna`);
    assert.ok(result.tropical.draws > 0, 'tropical registered in continuumDraws');
    assert.ok(result.tropical.byType[0] + result.tropical.byType[1] + result.tropical.byType[2] > 0, 'tropical spawns reef fish (tang/parrotfish/sergeant major)');
    assert.ok(result.tropical.byType[5] + result.tropical.byType[8] > 0, 'tropical spawns crustaceans (spiny lobster/blue crab)');
    assert.ok(result.tropical.byType[9] + result.tropical.byType[10] > 0, 'tropical spawns mollusks (queen conch/giant clam)');
    assert.equal(result.tropical.byType[4], 0, 'tropical spawns zero cold Atlantic pollock');
    assert.equal(result.tropical.byType[6], 0, 'tropical spawns zero cold Atlantic lobster');
    assert.equal(result.tropical.byType[11], 0, 'tropical spawns zero cold blue mussel beds');
    assert.ok(result.tropical.maxFishY <= -0.30, `all tropical fish stay submerged below surface (maxFishY=${result.tropical.maxFishY})`);

    // Temperate biome (Lisbon): sea bream, shore crab, blue crab, blue mussel; ZERO tropical reef species
    assert.ok(result.temperate.stood >= 60, `temperate spawned ${result.temperate.stood} fauna`);
    assert.ok(result.temperate.byType[3] > 0, 'temperate spawns White Sea Bream');
    assert.ok(result.temperate.byType[7] + result.temperate.byType[8] > 0, 'temperate spawns shore/blue crabs');
    assert.ok(result.temperate.byType[11] > 0, 'temperate spawns rocky intertidal blue mussel beds');
    assert.equal(result.temperate.byType[0] + result.temperate.byType[1] + result.temperate.byType[9] + result.temperate.byType[10], 0, 'temperate spawns zero tropical reef fauna');

    // Cold Downeast Maine / Scotland biome: Atlantic pollock, Atlantic clawed lobster, shore crab, blue mussel beds
    assert.ok(result.cold.stood >= 60, `cold spawned ${result.cold.stood} fauna`);
    assert.ok(result.cold.byType[4] > 0, 'cold spawns Atlantic Pollock');
    assert.ok(result.cold.byType[6] > 0, 'cold spawns Atlantic Clawed Lobster');
    assert.ok(result.cold.byType[7] > 0, 'cold spawns Rock Shore Crab');
    assert.ok(result.cold.byType[11] > 0, 'cold spawns intertidal Blue Mussel beds');
    assert.equal(result.cold.byType[0] + result.cold.byType[1] + result.cold.byType[5] + result.cold.byType[9] + result.cold.byType[10], 0, 'cold spawns zero tropical fauna');
    assert.ok(result.cold.maxFishY <= -0.30, `all cold-water fish stay strictly submerged (maxFishY=${result.cold.maxFishY})`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
});
