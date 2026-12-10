// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

test('marine flora One-Continuum pipeline, Nano Banana 3 PBR atlases, biome placement, and depth clamping execute cleanly on WebGPU', { timeout: 180000 }, async () => {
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
    await page.route('**/__marine_flora_test', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(origin + '/__marine_flora_test');

    const result = await page.evaluate(async () => {
      const { createMarineFlora, loadMarineFlora, MARINE_FLORA_TYPES } = await import('/js/marine-flora.js');
      const { createWaterOptics } = await import('/js/water-optics.js');
      const { CONTINUUM_RECORD_WORDS } = await import('/js/continuum-format.js');
      const { MARINE_FLORA_POSE } = await import('/js/wgsl/marine-flora.js');
      const { CONTINUUM_WIND_FORM } = await import('/js/wgsl/continuum-wind.js');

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

      const loaded = await loadMarineFlora();
      const manifestTypes = loaded.manifest.types;

      // Minimal valid frame, land, shadow, env, and cloud resources matching terrain.js bindings
      const B = GPUBufferUsage, T = GPUTextureUsage;
      const frameData = new Float32Array(256);
      // Identity viewProj with eye at (0, -2.5, 0) looking along +Z
      frameData.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
      frameData.set([0, -2.5, 0, 4.2], 16);        // camPos = (0, -2.5, 0), time = 4.2
      frameData.set([1, 0, 0, 0], 20);             // camRight
      frameData.set([0, 1, 0, 0], 24);             // camUp
      frameData.set([0, 0, 1, 0], 28);             // camFwd
      frameData.set([0.3, 0.85, 0.42, 0], 32);     // sunDir
      frameData.set([1280, 720, 1 / 1280, 1 / 720], 40);
      frameData.set([0.8, 0.6, 8.0, 0.6], 56);     // windP[0]
      frameData.set([20, 0.3, 1.2, 85.0], 72);     // cascL[1]
      const frameUBO = device.createBuffer({ size: frameData.byteLength, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(frameUBO, 0, frameData);

      // Sloping seabed: elevation = -0.35 - z * 0.14 (z=0 -> -0.35m, z=20 -> -3.15m, z=40 -> -5.95m)
      // plus gentle rocky ridges across x so BOTH rocky reef shelves and sandy flats occur!
      const elevSide = 64;
      const elevArr = new Float32Array(elevSide * elevSide);
      const span = 128;
      for (let row = 0; row < elevSide; row++) {
        for (let col = 0; col < elevSide; col++) {
          const wx = (col / (elevSide - 1) - 0.5) * span;
          const wz = (row / (elevSide - 1) - 0.5) * span;
          // Left half (wx <= 0): gentle sandy beach/lagoon (slope 0.09); Right half (wx > 0): rocky granite ledges & reef ridges spanning +1.3 m down to -6 m across wz > 0 in front of camera!
          const ridge = wx > 0 ? Math.sin(wx * 0.48) * 0.32 + Math.cos(wz * 0.42) * 0.28 : 0.0;
          const rockyRamp = wx > 0 ? (1.30 - Math.max(0, wz - 4) * 0.18) : (-0.20 - Math.max(0, wz + 16) * 0.09);
          elevArr[row * elevSide + col] = Math.min(2.2, rockyRamp + ridge);
        }
      }
      const elevTex = device.createTexture({ size: [elevSide, elevSide], format: 'r32float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      device.queue.writeTexture({ texture: elevTex }, elevArr, { bytesPerRow: elevSide * 4 }, [elevSide, elevSide]);

      const landUBO = device.createBuffer({ size: 64, usage: B.UNIFORM | B.COPY_DST });
      // LAND.domain = (cx=0, cz=0, span=128, 1/span)
      device.queue.writeBuffer(landUBO, 0, new Float32Array([0, 0, span, 1 / span, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const nearDomain = device.createBuffer({ size: 32, usage: B.UNIFORM | B.COPY_DST });
      device.queue.writeBuffer(nearDomain, 0, new Float32Array([0, 0, 1, 0, 0, 0, 0, 0])); // grid.x = 0 -> use elevation texture
      const nearElevation = device.createBuffer({ size: 16, usage: B.STORAGE | B.COPY_DST });

      const dummy2d = device.createTexture({ size: [4, 4], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const dummyCube = device.createTexture({ size: [4, 4, 6], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const dummyDepth = device.createTexture({ size: [4, 4], format: 'depth32float', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT });
      const shadowUBO = device.createBuffer({ size: 128, usage: B.UNIFORM | B.COPY_DST });
      const clothBuf = device.createBuffer({ size: 32, usage: B.STORAGE | B.COPY_DST });
      const samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const cmpSamp = device.createSampler({ compare: 'less' });

      const resources = [
        [0, { buffer: frameUBO }],
        [1, dummy2d.createView()],
        [2, dummy2d.createView()],
        [3, samp],
        [4, dummyCube.createView({ dimension: 'cube' })],
        [19, { buffer: shadowUBO }],
        [20, dummyDepth.createView()],
        [21, cmpSamp],
        [24, { buffer: clothBuf }],
      ];

      // Minimal cloud shadow binder matching js/clouds.js bindVolume(pipeline, 'shadow') (bindings 0, 5, 6)
      const cloudShadowTex = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: T.TEXTURE_BINDING });
      const cloudUBO = device.createBuffer({ size: 128, usage: B.UNIFORM | B.COPY_DST });
      const clouds = {
        bindVolume(pipeline) {
          return device.createBindGroup({
            layout: pipeline.getBindGroupLayout(1),
            entries: [
              { binding: 0, resource: { buffer: cloudUBO } },
              { binding: 5, resource: cloudShadowTex.createView() },
              { binding: 6, resource: samp },
            ],
          });
        },
      };

      const waterOptics = await createWaterOptics({ device, shader, frameUBO, width: 128, height: 128 });
      const shelterTex = device.createTexture({ size: [4, 4], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const coastalField = {
        shelterView: shelterTex.createView(),
        sampler: samp,
        window: new Float32Array([0, 0, 6144, 0.90]), // tropical clear coral reef
      };

      // Simulate a live -0.45 m ocean wave trough in seaDispTex so buoyant kelp & bladderwrack MUST fold flat below -0.45 m!
      const waveTroughY = -0.45;
      const seaDispTex = device.createTexture({ size: [2, 2, 4], format: 'rgba16float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const f32ToF16 = (v) => {
        const b = new ArrayBuffer(4); new Float32Array(b)[0] = v;
        const x = new Uint32Array(b)[0], s = (x >> 16) & 0x8000, e = ((x >> 23) & 0xff) - 112, m = x & 0x7fffff;
        if (e <= 0) return s;
        return s | (e << 10) | (m >> 13);
      };
      // Cascade 0 carries full trough waveTroughY (rest 0)
      const c0 = new Uint16Array(2 * 2 * 4);
      for (let i = 0; i < 4; i++) { c0[i * 4] = f32ToF16(0.25); c0[i * 4 + 1] = f32ToF16(waveTroughY); c0[i * 4 + 2] = f32ToF16(0.10); c0[i * 4 + 3] = 0; }
      device.queue.writeTexture({ texture: seaDispTex, origin: [0, 0, 0] }, c0, { bytesPerRow: 16, rowsPerImage: 2 }, [2, 2, 1]);
      // Populate Frame.cascInvL[0].x so cascade 0 is sampled
      frameData.set([0.01, 0, 0, 0], 68);
      device.queue.writeBuffer(frameUBO, 0, frameData);

      const oceanBridge = { dispView: seaDispTex.createView({ dimension: '2d-array' }), simSampler: samp };

      const flora = await createMarineFlora({
        device,
        shader,
        landUBO,
        elevationView: elevTex.createView(),
        nearDomain,
        nearElevation,
        coastalField,
        oceanBridge,
        resources,
        clouds,
        waterOptics,
        format: 'rgba16float',
        samples: 4,
      });

      // Test-only GPU probe pass reading records, stretch, & buoyant surface-lay-flat ceiling/form
      const probeMod = await shader(/* wgsl */ `
        struct Rec { place: vec4f, turn: vec4f, tag: vec4u, spare: vec4u };
        @group(0) @binding(0) var<storage, read> recs: array<Rec>;
        @group(0) @binding(1) var<storage, read> poses: array<vec4f>;
        @group(0) @binding(2) var<storage, read_write> out: array<vec4f>;
        @group(0) @binding(3) var<storage, read_write> outCeil: array<vec4f>;
        @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
          let i = id.x;
          if (i >= arrayLength(&out)) { return; }
          let r = recs[i];
          let poseAt = r.tag.y;
          let ok = r.place.w == 1.0 && poseAt + 4u < arrayLength(&poses);
          let stretch = select(vec4f(0.0), poses[poseAt], ok);
          let ceilInfo = select(vec4f(0.0), poses[poseAt + 1u], ok);
          let pushInfo = select(vec4f(0.0), poses[poseAt + 3u], ok);
          let stream = select(vec4f(0.0), poses[poseAt + 4u], ok);
          out[i] = vec4f(r.place.y, r.place.w, f32(r.tag.x & 0xffffu), stretch.y);
          outCeil[i] = vec4f(ceilInfo.x, ceilInfo.w, pushInfo.w, stream.w);
        }
      `, 'marine flora test probe');
      const probePipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: probeMod, entryPoint: 'main' } });
      const probeBuf = device.createBuffer({ size: flora.stats.capacity * 16, usage: B.STORAGE | B.COPY_SRC });
      const probeCeilBuf = device.createBuffer({ size: flora.stats.capacity * 16, usage: B.STORAGE | B.COPY_SRC });
      const probeGroup = device.createBindGroup({
        layout: probePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: flora.scene.records } },
          { binding: 1, resource: { buffer: flora.scene.poses } },
          { binding: 2, resource: { buffer: probeBuf } },
          { binding: 3, resource: { buffer: probeCeilBuf } },
        ],
      });

      const runRegime = async (clarity) => {
        coastalField.window[3] = clarity;
        const enc = device.createCommandEncoder();
        enc.clearBuffer(flora.scene.records);
        const cp = enc.beginComputePass();
        flora.encode(cp);
        cp.setPipeline(probePipe);
        cp.setBindGroup(0, probeGroup);
        cp.dispatchWorkgroups(Math.ceil(flora.stats.capacity / 64));
        cp.end();

        const msaaCol = device.createTexture({ size: [64, 64], sampleCount: 4, format: 'rgba16float', usage: T.RENDER_ATTACHMENT });
        const msaaDep = device.createTexture({ size: [64, 64], sampleCount: 4, format: 'depth32float', usage: T.RENDER_ATTACHMENT });
        const rp = enc.beginRenderPass({
          colorAttachments: [{ view: msaaCol.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          depthStencilAttachment: { view: msaaDep.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
        });
        flora.draw(rp);
        rp.end();

        const capCol = device.createTexture({ size: [64, 64], format: 'rgba16float', usage: T.RENDER_ATTACHMENT });
        const capDep = device.createTexture({ size: [64, 64], format: 'depth32float', usage: T.RENDER_ATTACHMENT });
        const sp = enc.beginRenderPass({
          colorAttachments: [{ view: capCol.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
          depthStencilAttachment: { view: capDep.createView(), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0 },
        });
        flora.drawSubmerged(sp, false);
        sp.end();

        const probeRead = device.createBuffer({ size: probeBuf.size, usage: B.COPY_DST | B.MAP_READ });
        const ceilRead = device.createBuffer({ size: probeCeilBuf.size, usage: B.COPY_DST | B.MAP_READ });
        enc.copyBufferToBuffer(probeBuf, 0, probeRead, 0, probeBuf.size);
        enc.copyBufferToBuffer(probeCeilBuf, 0, ceilRead, 0, probeCeilBuf.size);
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();

        await Promise.all([probeRead.mapAsync(GPUMapMode.READ), ceilRead.mapAsync(GPUMapMode.READ)]);
        const outF = new Float32Array(probeRead.getMappedRange().slice(0));
        const ceilF = new Float32Array(ceilRead.getMappedRange().slice(0));
        probeRead.unmap(); ceilRead.unmap();
        probeRead.destroy(); ceilRead.destroy();
        msaaCol.destroy(); msaaDep.destroy(); capCol.destroy(); capDep.destroy();

        const byType = new Array(18).fill(0);
        let count = 0, maxPlaceY = -999, maxSubtidalPlaceY = -999, maxRigidTopY = -999, maxBuoyantTipY = -999, laidFlatCount = 0, intertidalDrapeCount = 0;
        const cap = flora.stats.capacity;
        for (let s = 0; s < cap; s++) {
          const placeW = outF[s * 4 + 1];
          if (placeW !== 1.0) break;
          const placeY = outF[s * 4];
          const typeId = Math.round(outF[s * 4 + 2]);
          const scaleY = outF[s * 4 + 3];
          const baseH = manifestTypes[typeId]?.height ?? 0.5;
          const ceilLocal = ceilF[s * 4];
          const form = Math.round(ceilF[s * 4 + 1]);
          const pushW = ceilF[s * 4 + 2];
          byType[typeId]++;
          count++;
          if (placeY > maxPlaceY) maxPlaceY = placeY;
          if (pushW < 0) {
            intertidalDrapeCount++;
            if (form !== CONTINUUM_WIND_FORM.BUOYANT) throw Error(`Expected BUOYANT form=4 for intertidal rockweed type ${typeId}, got ${form}`);
          } else {
            if (placeY > maxSubtidalPlaceY) maxSubtidalPlaceY = placeY;
            if (typeId < 6) {
              const topY = placeY + baseH * scaleY;
              if (topY > maxRigidTopY) maxRigidTopY = topY;
            } else {
              const softZone = 0.26 / Math.max(scaleY, 0.22);
              const rawOver = baseH - (ceilLocal - softZone);
              let localTipY = baseH;
              if (rawOver > 0) {
                localTipY = ceilLocal - softZone + (rawOver * softZone) / (rawOver + softZone);
                laidFlatCount++;
              }
              const worldTipY = placeY + localTipY * scaleY;
              if (worldTipY > maxBuoyantTipY) maxBuoyantTipY = worldTipY;
              if (form !== CONTINUUM_WIND_FORM.BUOYANT) throw Error(`Expected BUOYANT form=4 for flexible type ${typeId}, got ${form}`);
            }
          }
        }
        return { count, maxPlaceY, maxSubtidalPlaceY, maxRigidTopY, maxBuoyantTipY, laidFlatCount, intertidalDrapeCount, byType };
      };

      const tropical = await runRegime(0.90);
      const temperate = await runRegime(0.12);

      flora.destroy();
      seaDispTex.destroy();
      waterOptics.destroy?.();
      return {
        errors,
        typeCount: MARINE_FLORA_TYPES.length,
        manifestCount: manifestTypes.length,
        tropical,
        temperate,
      };
    });

    assert.deepEqual(result.errors, [], `WebGPU validation errors: ${result.errors.join('; ')}`);
    assert.equal(result.typeCount, 18);
    assert.equal(result.manifestCount, 18);

    // Tropical solid coral reef + seagrass lagoon checks (ZERO intertidal rockweed!)
    assert.ok(result.tropical.count > 120, `Expected dense interlocking tropical reef + seagrass count, got ${result.tropical.count}`);
    assert.ok(result.tropical.maxPlaceY <= -0.40, `Tropical flora must be strictly submerged, got maxPlaceY=${result.tropical.maxPlaceY}`);
    assert.equal(result.tropical.intertidalDrapeCount, 0, 'Tropical reef must not spawn cold intertidal rockweed');
    assert.ok(result.tropical.maxRigidTopY <= -0.35, `Rigid coral tips must stay strictly below wave troughs, got maxRigidTopY=${result.tropical.maxRigidTopY}`);
    assert.ok(result.tropical.maxBuoyantTipY <= -0.04, `Buoyant seagrass/sea-fan tips must fold below wave surface, got maxBuoyantTipY=${result.tropical.maxBuoyantTipY}`);
    const tropCorals = result.tropical.byType.slice(0, 8).reduce((a, b) => a + b, 0);
    const tropKelp = result.tropical.byType.slice(8, 14).reduce((a, b) => a + b, 0) + result.tropical.byType.slice(16, 18).reduce((a, b) => a + b, 0);
    const tropGrass = result.tropical.byType.slice(14, 16).reduce((a, b) => a + b, 0);
    assert.ok(tropCorals > 60, `Expected dense interlocking tropical coral reef construction, got ${tropCorals}`);
    assert.equal(tropKelp, 0, `Tropical reef must not spawn temperate kelp/rockweed, got ${tropKelp}`);
    assert.ok(tropGrass > 15, `Expected tropical sandy lagoon seagrass meadow, got ${tropGrass}`);

    // Temperate / Downeast Maine & Bay of Fundy intertidal rockweed + subtidal kelp forest checks
    assert.ok(result.temperate.count > 120, `Expected lush temperate kelp/rockweed count, got ${result.temperate.count}`);
    assert.ok(result.temperate.maxSubtidalPlaceY <= -0.40, `Subtidal kelp holdfasts must be submerged, got maxSubtidalPlaceY=${result.temperate.maxSubtidalPlaceY}`);
    assert.ok(result.temperate.maxBuoyantTipY <= -0.04, `Subtidal floating kelp must lay flat below moving wave trough, got maxBuoyantTipY=${result.temperate.maxBuoyantTipY}`);
    assert.ok(result.temperate.laidFlatCount > 15, `Expected shallow kelp to fold flat onto the wave surface, got laidFlatCount=${result.temperate.laidFlatCount}`);
    assert.ok(result.temperate.intertidalDrapeCount > 30, `Expected Downeast Maine/Fundy intertidal rockweed clinging to waterline rocks, got ${result.temperate.intertidalDrapeCount}`);
    const knottedCount = result.temperate.byType[16] + result.temperate.byType[17];
    assert.ok(knottedCount > 20, `Expected knotted wrack (Ascophyllum nodosum) on rocky waterline, got ${knottedCount}`);
    const tempCorals = result.temperate.byType.slice(0, 8).reduce((a, b) => a + b, 0);
    assert.equal(tempCorals, 0, `Temperate coast must not spawn tropical reef corals, got ${tempCorals}`);
  } finally {
    await browser?.close();
    server.close();
  }
});
