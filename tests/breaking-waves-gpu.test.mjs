// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

test('coastal 3D curling breakers, rocky cliff clapotis, backwash sediment, and ship bow curling waves execute cleanly on WebGPU', { timeout: 180000 }, async () => {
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
    await page.route('**/__breaking_waves_test', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(origin + '/__breaking_waves_test');

    const result = await page.evaluate(async () => {
      const { COASTAL_FIELD_BAKE, COASTAL_WATER, coastalWaterComputeWGSL, TERRAIN_LAND, COASTAL_FIELD_SPAN_M } = await import('/js/wgsl/terrain.js');
      const { createOpticalOcean, withFleetHullCount, createSceneHeightProbe } = await import('/js/wgsl/ocean.js');
      const { withCachedOceanLighting } = await import('/js/wgsl/ocean-lighting.js');
      const { INLAND_WATER_WGSL } = await import('/js/wgsl/inland-water.js');
      const { SHALLOW_WATER_ENV_WGSL, SHALLOW_WATER_STEP_WGSL } = await import('/js/wgsl/shallow-water.js');
      const { SURF_CURL_UPDATE_WGSL, SURF_CURL_RENDER_WGSL, SURF_SPRAY_UPDATE_WGSL, SURF_SPRAY_RENDER_WGSL } = await import('/js/wgsl/surf-spray.js');
      const { SHEET_COUNT, SPRAY_COUNT, WATER_CONTACTS, WAKE_UPDATE, SHEET_UPDATE, SPRAY_UPDATE, WATER_EFFECTS } = await import('/js/wgsl/interaction.js');
      const { createWaterInteraction } = await import('/js/interaction.js');
      const { FRAME_WGSL, ATMO_CORE_WGSL, NOISE_WGSL } = await import('/js/wgsl/common.js');
      const { SKY_RENDER_FUNCS } = await import('/js/wgsl/sky.js');

      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw Error('No WebGPU adapter');
      const device = await adapter.requestDevice();
      const errors = [];
      device.onuncapturederror = (e) => errors.push(e.error.message);

      const compile = async (code, label) => {
        const mod = device.createShaderModule({ code, label });
        const bad = (await mod.getCompilationInfo()).messages.filter((m) => m.type === 'error');
        if (bad.length) throw Error(`${label}: ${bad.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n')}`);
        return mod;
      };
      const computePipe = async (code, label) => {
        const mod = await compile(code, label);
        return device.createComputePipelineAsync({ label, layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
      };

      // 1. Validate WGSL compilation across all modified shaders
      const oceanCode = withCachedOceanLighting(withFleetHullCount(createOpticalOcean(COASTAL_WATER, true, true, true, true), 2));
      await Promise.all([
        compile(COASTAL_FIELD_BAKE, 'COASTAL_FIELD_BAKE'),
        compile(TERRAIN_LAND, 'TERRAIN_LAND'),
        compile(oceanCode, 'OCEAN_COASTAL_OPTICAL'),
        compile(createSceneHeightProbe(coastalWaterComputeWGSL(2)), 'SCENE_HEIGHT_PROBE'),
        compile(INLAND_WATER_WGSL, 'INLAND_WATER_WGSL'),
        compile(SHALLOW_WATER_ENV_WGSL, 'SHALLOW_WATER_ENV_WGSL'),
        compile(SHALLOW_WATER_STEP_WGSL, 'SHALLOW_WATER_STEP_WGSL'),
        compile(SURF_CURL_UPDATE_WGSL, 'SURF_CURL_UPDATE_WGSL'),
        compile(SURF_CURL_RENDER_WGSL, 'SURF_CURL_RENDER_WGSL'),
        compile(SURF_SPRAY_UPDATE_WGSL, 'SURF_SPRAY_UPDATE_WGSL'),
        compile(SURF_SPRAY_RENDER_WGSL, 'SURF_SPRAY_RENDER_WGSL'),
        compile(WATER_CONTACTS, 'WATER_CONTACTS'),
        compile(WAKE_UPDATE, 'WAKE_UPDATE'),
        compile(SHEET_UPDATE, 'SHEET_UPDATE'),
        compile(SPRAY_UPDATE, 'SPRAY_UPDATE'),
        compile(WATER_EFFECTS, 'WATER_EFFECTS'),
      ]);

      // 2. Evaluate coastalWaveState across 3 regimes (exposed sandy beach, steep rocky cliff, calm sheltered harbor)
      //    over a full wave phase sweep (32 timestamps).
      const probeWGSL = FRAME_WGSL + ATMO_CORE_WGSL + /* wgsl */ `
        @group(0) @binding(0) var<uniform> F: Frame;
        @group(0) @binding(1) var transLUT: texture_2d<f32>;
        @group(0) @binding(2) var skyLUT: texture_2d<f32>;
        @group(0) @binding(3) var sampC: sampler;
        @group(0) @binding(4) var<storage, read_write> outData: array<vec4f>;
      ` + SKY_RENDER_FUNCS + COASTAL_WATER + /* wgsl */ `
        @compute @workgroup_size(32)
        fn main(@builtin(global_invocation_id) id: vec3u) {
          let i = id.x;
          if (i >= 32u) { return; }
          let p = vec2f(f32(i) * 1.4, 0.0);
          let c = coastalWaveState(p);
          outData[i * 2u] = vec4f(c.curlPhase, c.swashFlow, c.rockImpact, c.sediment);
          outData[i * 2u + 1u] = vec4f(c.breakFoam, c.dispOffset.x, c.dispOffset.y, c.rockFactor);
        }
      `;
      const probePipe = await computePipe(probeWGSL, 'coastal regime probe');
      const B = GPUBufferUsage, T = GPUTextureUsage;
      const frameUBO = device.createBuffer({ size: 384, usage: B.UNIFORM | B.COPY_DST });
      const winUBO = device.createBuffer({ size: 16, usage: B.UNIFORM | B.COPY_DST });
      const outBuf = device.createBuffer({ size: 64 * 16, usage: B.STORAGE | B.COPY_SRC });
      const readBuf = device.createBuffer({ size: 64 * 16, usage: B.MAP_READ | B.COPY_DST });
      const lut = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: T.TEXTURE_BINDING });
      const shelterTex = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const slopeTex = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const samp = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

      const f16Buf = new ArrayBuffer(4), f16F = new Float32Array(f16Buf), f16U = new Uint32Array(f16Buf);
      const toHalf = (v) => {
        if (v === 0) return 0;
        f16F[0] = v;
        const bits = f16U[0], sign = (bits >>> 16) & 0x8000;
        const exp = ((bits >>> 23) & 255) - 127 + 15;
        if (exp <= 0) return sign;
        if (exp >= 31) return sign | 0x7c00;
        return sign | (exp << 10) | ((bits & 0x7fffff) >>> 13);
      };

      const g0 = device.createBindGroup({
        layout: probePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameUBO } },
          { binding: 4, resource: { buffer: outBuf } },
        ],
      });
      const g2 = device.createBindGroup({
        layout: probePipe.getBindGroupLayout(2),
        entries: [
          { binding: 0, resource: shelterTex.createView() },
          { binding: 1, resource: slopeTex.createView() },
          { binding: 2, resource: samp },
          { binding: 3, resource: { buffer: winUBO } },
        ],
      });

      const frameF = new Float32Array(96);
      frameF[19] = 1.5; // camPos.w = time
      frameF[46] = 2.0; // swellHs
      frameF[47] = 95.0; // swellLen
      frameF[56] = 1.0; frameF[57] = 0.0; frameF[58] = 9.0; frameF[59] = 6.283185; // swellDir = +X
      device.queue.writeBuffer(frameUBO, 0, frameF);
      device.queue.writeBuffer(winUBO, 0, new Float32Array([0, 0, COASTAL_FIELD_SPAN_M / 2, 0.75]));

      async function evalRegime({ transmit, bed, bedNear, bedSmooth, gx, gFine }) {
        device.queue.writeTexture({ texture: shelterTex }, new Uint16Array([toHalf(transmit), toHalf(1.0), toHalf(bed), toHalf(bedNear)]), { bytesPerRow: 8 }, [1, 1]);
        device.queue.writeTexture({ texture: slopeTex }, new Uint16Array([toHalf(bedSmooth), toHalf(gx), 0, toHalf(gFine)]), { bytesPerRow: 8 }, [1, 1]);
        const enc = device.createCommandEncoder();
        const cp = enc.beginComputePass();
        cp.setPipeline(probePipe); cp.setBindGroup(0, g0); cp.setBindGroup(2, g2); cp.dispatchWorkgroups(1); cp.end();
        enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 64 * 16);
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const raw = new Float32Array(readBuf.getMappedRange().slice(0));
        readBuf.unmap();
        let maxCurl = 0, maxSwash = -9, minSwash = 9, maxRock = 0, maxSed = 0, maxFoam = 0, maxHeave = 0, maxSurgeX = 0;
        for (let i = 0; i < 32; i++) {
          const a = i * 8;
          maxCurl = Math.max(maxCurl, raw[a]);
          maxSwash = Math.max(maxSwash, raw[a + 1]);
          minSwash = Math.min(minSwash, raw[a + 1]);
          maxRock = Math.max(maxRock, raw[a + 2]);
          maxSed = Math.max(maxSed, raw[a + 3]);
          maxFoam = Math.max(maxFoam, raw[a + 4]);
          maxSurgeX = Math.max(maxSurgeX, Math.abs(raw[a + 5]));
          maxHeave = Math.max(maxHeave, Math.abs(raw[a + 6]));
        }
        return { maxCurl, maxSwash, minSwash, maxRock, maxSed, maxFoam, maxSurgeX, maxHeave };
      }

      const beach = await evalRegime({ transmit: 1.0, bed: -1.6, bedNear: -1.4, bedSmooth: -2.2, gx: 0.06, gFine: 0.06 });
      const rocks = await evalRegime({ transmit: 1.0, bed: -1.2, bedNear: -1.0, bedSmooth: -2.0, gx: 0.45, gFine: 0.65 });
      const harbor = await evalRegime({ transmit: 0.03, bed: -1.6, bedNear: -1.4, bedSmooth: -2.2, gx: 0.06, gFine: 0.06 });

      // 3. Test Ship Bow Continuous Curling Mustache + Wave-Encounter Crashing Sheets (preserving flat-water serenity!)
      const hullUBO = device.createBuffer({ size: 96, usage: B.UNIFORM | B.COPY_DST });
      const sunVisBuf = device.createBuffer({ size: 16, usage: B.STORAGE | B.COPY_DST });
      device.queue.writeBuffer(sunVisBuf, 0, new Float32Array([1, 1, 1, 1]));
      const seaTex = device.createTexture({ size: [1, 1, 6], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const envCube = device.createTexture({ size: [1, 1, 6], format: 'rgba16float', usage: T.TEXTURE_BINDING });
      const fx = await createWaterInteraction({
        device, frameUBO, hullUBO,
        seaView: seaTex.createView({ dimension: '2d-array' }), seaSampler: samp,
        envView: envCube.createView({ dimension: 'cube' }), transView: lut.createView(), skyView: lut.createView(),
        sunVis: sunVisBuf, shader: compile, computePipe,
      });

      const hArr = new Float32Array(24);
      hArr[0] = 1; hArr[3] = 1; hArr[5] = 1; hArr[10] = -1; hArr[12] = 6.2; hArr[13] = 20.0; hArr[22] = 1;
      device.queue.writeBuffer(hullUBO, 0, hArr);
      const boat = { x: 0, z: 0, heading: 0, length: 20, beam: 6.2, showProw: true, effects: true, revision: 1, speed: 0, surgeVelocity: 0 };
      let simT = 0, simFrame = 0;

      const readSheets = async () => {
        const stg = device.createBuffer({ size: SHEET_COUNT * 64, usage: B.MAP_READ | B.COPY_DST });
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(fx.sheets, 0, stg, 0, SHEET_COUNT * 64);
        device.queue.submit([enc.finish()]);
        await stg.mapAsync(GPUMapMode.READ);
        const arr = new Float32Array(stg.getMappedRange().slice(0));
        stg.unmap(); stg.destroy();
        let curlCount = 0, crashCount = 0;
        for (let i = 0; i < SHEET_COUNT; i++) {
          const vw = arr[i * 16 + 7];
          if (vw < -0.01) curlCount++;
          else if (vw > 0.01) crashCount++;
        }
        return { curlCount, crashCount };
      };
      const stepBoat = (steps, dt = 1 / 30) => {
        for (let k = 0; k < steps; k++) {
          simT += dt; simFrame++;
          fx.update(boat, dt, simT, simFrame, 9, 0, false, 0);
          const enc = device.createCommandEncoder();
          const cp = enc.beginComputePass();
          fx.encode(cp);
          cp.end();
          device.queue.submit([enc.finish()]);
        }
      };

      // At rest: zero curls, zero crash sheets
      stepBoat(4);
      const bowRest = await readSheets();

      // Moving 5.5 m/s on mirror-flat water: continuous 3D curling mustache active, detached crash sheets = 0!
      boat.surgeVelocity = 5.5;
      stepBoat(15);
      const bowFlatMoving = await readSheets();

      // Rising oncoming wave crest at 5.5 m/s: BOTH curling mustache AND detached crashing bow sheets active!
      for (let w = 0; w < 12; w++) {
        const wy = 0.08 * (w + 1);
        device.queue.writeTexture({ texture: seaTex }, new Uint16Array([0, toHalf(wy), 0, 0]), { bytesPerRow: 8 }, [1, 1, 1]);
        stepBoat(1, 1 / 30);
      }
      const bowWaveCrash = await readSheets();

      device.destroy();
      return { errors, beach, rocks, harbor, bowRest, bowFlatMoving, bowWaveCrash };
    });

    assert.deepEqual(result.errors, [], 'zero WebGPU validation errors');
    // Sandy exposed beach checks
    assert.ok(result.beach.maxCurl > 0.25, `expected beach 3D curling lip > 0.25, got ${result.beach.maxCurl}`);
    assert.ok(result.beach.maxSwash > 0.15 && result.beach.minSwash < -0.15, `expected bidirectional swash run-up and seaward backwash drainage, got [${result.beach.minSwash}, ${result.beach.maxSwash}]`);
    assert.ok(result.beach.maxSed > 0.20, `expected dragged sand/mud sediment load on exposed beach > 0.20, got ${result.beach.maxSed}`);
    assert.ok(result.beach.maxFoam > 0.30, `expected breaking beach foam > 0.30, got ${result.beach.maxFoam}`);
    // Steep rocky cliff checks
    assert.ok(result.rocks.maxRock > 0.30, `expected steep rocky cliff clapotis impact > 0.30, got ${result.rocks.maxRock}`);
    assert.ok(result.rocks.maxHeave > 0.20, `expected vertical wave heave on rocky cliff > 0.20 m, got ${result.rocks.maxHeave}`);
    assert.ok(result.rocks.maxFoam > 0.35, `expected crashing whitewater boil on rocky cliff > 0.35, got ${result.rocks.maxFoam}`);
    assert.ok(result.rocks.maxSed < 0.05, `expected clean rocky cliff boil without mud sediment (< 0.05), got ${result.rocks.maxSed}`);
    // Calm sheltered harbor check
    assert.ok(result.harbor.maxCurl < 0.02 && result.harbor.maxRock < 0.02 && result.harbor.maxSed < 0.02, `expected calm sheltered harbor, got ${JSON.stringify(result.harbor)}`);
    // Ship bow curling & crashing checks
    assert.equal(result.bowRest.curlCount, 0, 'moored ship has zero curling bow mustache');
    assert.equal(result.bowRest.crashCount, 0, 'moored ship has zero crashing bow sheets');
    assert.ok(result.bowFlatMoving.curlCount >= 20, `expected >= 20 continuous curling bow mustache segments underway, got ${result.bowFlatMoving.curlCount}`);
    assert.equal(result.bowFlatMoving.crashCount, 0, 'mirror-flat headway must not launch detached impact crash sheets');
    assert.ok(result.bowWaveCrash.curlCount >= 20 && result.bowWaveCrash.crashCount > 0, `expected curling + crashing bow sheets in oncoming waves, got ${JSON.stringify(result.bowWaveCrash)}`);
  } finally {
    await browser?.close();
    server.close();
  }
});
