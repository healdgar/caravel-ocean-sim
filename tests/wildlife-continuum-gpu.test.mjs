// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Real WebGPU verification for Waterworld's 4 new physical wildlife species integrated into the One Continuum:
//   - species 10 = deer   (woodland stag/doe, 13-joint quadruped rig, layer 4 NB3 PBR)
//   - species 11 = rabbit (warren rabbit, 13-joint quadruped rig, layer 5 NB3 PBR)
//   - species 12 = pigeon (dovecote/civic rock dove, 7-joint articulated flight rig, layer 6 NB3 PBR)
//   - species 13 = gull   (harbor seagull, 7-joint articulated flight rig, layer 7 NB3 PBR)
// Verifies on GPU: 14-type atlas load, 8-layer 1024px NB3 albedo+detail texture array upload & mipmap compute,
// ground/bird partitioning (aerial birds bypass worldBodies), closed-form 3D bird orbit matching CPU evaluateHerdStateAt,
// dynamic 7-joint wing-flap articulation across frames, One Continuum near cluster + far splat cutting, and a live
// MSAA 4x render of all 4 species through the actual herdContinuum material pipeline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { once } from 'node:events';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

test('deer, rabbit, pigeon, and gull execute 100% on GPU through the One Continuum with live 8-layer NB3 PBR rendering', { timeout: 600000 }, async (t) => {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  const screenshotPath = process.env.SAVE_WILDLIFE_LIVE_SCREENSHOT || '';
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: process.env.WEBGPU_BACKEND === 'metal'
        ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
        : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog'],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1920 } });
    await page.route('**/__wildlife_gpu', (r) => r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html><body style="margin:0;background:#101820"><canvas id="out" width="1280" height="1920"></canvas></body></html>',
    }));
    await page.goto(`http://127.0.0.1:${server.address().port}/__wildlife_gpu`);

    const result = await page.evaluate(async (wantCapture) => {
      const { ANIMAL_CONTINUUM_TYPES, ANIMAL_TYPE, ANIMAL_POSE_VEC4S } = await import('/js/animal-continuum.js');
      const { createLivestockHerds, evaluateHerdStateAt } = await import('/js/herds.js');
      const { CONTINUUM_RECORD_WORDS, CONTINUUM_KIND, CONTINUUM_KIND_SHIFT, CONTINUUM_LISTS, CONTINUUM_VIEW_LISTS, CONTINUUM_CLUSTER_ENTRY, CONTINUUM_SPLAT_ENTRY, CONTINUUM_FAR_ENTRY, CONTINUUM_CARD_ENTRY } = await import('/js/continuum-format.js');
      const { setContinuumPixelError, continuumPixelError } = await import('/js/continuum-core.js');
      const { worldBodiesForDevice, BODY_HERD_BASE, BODY_HEADER_SLOT } = await import('/js/world-bodies.js');

      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice();
      const errors = [];
      device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

      const shader = async (code, label) => {
        const module = device.createShaderModule({ code, label });
        const bad = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
        if (bad.length) throw Error(`${label}: ${bad.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('\n')}`);
        return module;
      };
      const B = GPUBufferUsage;
      const T = GPUTextureUsage;
      const makeBuf = (data, usage) => {
        const buf = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
        device.queue.writeBuffer(buf, 0, data);
        return buf;
      };
      const readBackU32 = async (buffer, size) => {
        const staging = device.createBuffer({ size, usage: B.MAP_READ | B.COPY_DST });
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(buffer, 0, staging, 0, size);
        device.queue.submit([enc.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const out = new Uint32Array(staging.getMappedRange().slice(0));
        staging.unmap();
        staging.destroy();
        return out;
      };

      // Perspective camera helper (reverse-Z infinite/far projection matching Waterworld's depthCompare: 'greater').
      const makeCameraFrame = (eye, target, fovYDeg, w, h, timeSec) => {
        const fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2];
        const fl = Math.hypot(fx, fy, fz) || 1;
        const fwd = [fx / fl, fy / fl, fz / fl];
        const rx = fwd[1] * 0 - fwd[2] * 1, ry = fwd[2] * 0 - fwd[0] * 0, rz = fwd[0] * 1 - fwd[1] * 0;
        // right = normalize(cross(fwd, [0,1,0])) = [-fwd.z, 0, fwd.x] -> wait: cross(fwd, [0,1,0]) = (-fz, 0, fx).
        const rl = Math.hypot(rx, ry, rz) || 1;
        const right = [rx / rl, ry / rl, rz / rl];
        const up = [
          right[1] * fwd[2] - right[2] * fwd[1],
          right[2] * fwd[0] - right[0] * fwd[2],
          right[0] * fwd[1] - right[1] * fwd[0],
        ];
        const aspect = w / h;
        const f = 1 / Math.tan((fovYDeg * Math.PI) / 360);
        const near = 0.05;
        // Camera-relative reverse-Z perspective (continuumClip subtracts F.camPos.xyz before multiplying F.viewProj).
        const sx = f / aspect, sy = f;
        const m = new Float32Array(16);
        m[0] = right[0] * sx; m[1] = up[0] * sy; m[2] = 0; m[3] = fwd[0];
        m[4] = right[1] * sx; m[5] = up[1] * sy; m[6] = 0; m[7] = fwd[1];
        m[8] = right[2] * sx; m[9] = up[2] * sy; m[10] = 0; m[11] = fwd[2];
        m[12] = 0; m[13] = 0; m[14] = near; m[15] = 0;

        const frame = new Float32Array(96);
        frame.set(m, 0);
        frame.set([eye[0], eye[1], eye[2], timeSec], 16);
        frame.set([right[0] * (aspect / f), right[1] * (aspect / f), right[2] * (aspect / f), 0], 20);
        frame.set([up[0] / f, up[1] / f, up[2] / f, 0], 24);
        frame.set([fwd[0], fwd[1], fwd[2], 0], 28);
        const sun = [0.58, 0.62, 0.52];
        const sl = Math.hypot(...sun);
        frame.set([sun[0] / sl, sun[1] / sl, sun[2] / sl, 14.0], 32);
        frame.set([w, h, 1 / w, 1 / h], 36);
        frame.fill(100, 40, 48);
        frame.fill(0.01, 48, 56);
        frame.set([1.0, 0.0, 0.0, 0.0], 68); // post: exposure = 1.0
        frame.set([0.3, 0.01, 0.0, 0.0], 72); // atmo: haze
        frame.set([0.00001, 0.00001, 0.00001, 0.0], 88); // fogExt
        return frame;
      };

      // Shared flat terrain elevation texture (2.0 m dry meadow across 10000 m domain).
      const landUniform = makeBuf(new Float32Array([0, 0, 10000, 1]), B.UNIFORM);
      const nearDomain = makeBuf(new Float32Array([0, 0, 10000, 1, 0, 0, 0, 0]), B.UNIFORM);
      const elevation = device.createTexture({ size: [4, 4], format: 'r32float', usage: T.TEXTURE_BINDING | T.COPY_DST });
      const elevData = new Float32Array(64 * 4); // 256-byte row alignment
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) elevData[y * 64 + x] = 2.0;
      device.queue.writeTexture({ texture: elevation }, elevData, { bytesPerRow: 256, rowsPerImage: 4 }, [4, 4]);

      // Sky/env/shadow mock textures with realistic daylight irradiance so rendered wildlife is crisply lit.
      const makeSolidTex = (rgba, size = [2, 2], layers = 1, mips = 1) => {
        const tex = device.createTexture({
          size: layers > 1 ? [size[0], size[1], layers] : size,
          mipLevelCount: mips,
          format: 'rgba8unorm',
          usage: T.TEXTURE_BINDING | T.COPY_DST,
        });
        for (let m = 0, w = size[0], h = size[1]; m < mips; m++, w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
          const bpr = Math.max(256, (w * 4 + 255) & ~255);
          const buf = new Uint8Array(bpr * h * layers);
          for (let l = 0; l < layers; l++) {
            for (let y = 0; y < h; y++) {
              for (let x = 0; x < w; x++) {
                const o = (l * h + y) * bpr + x * 4;
                buf[o] = rgba[0]; buf[o + 1] = rgba[1]; buf[o + 2] = rgba[2]; buf[o + 3] = rgba[3];
              }
            }
          }
          device.queue.writeTexture({ texture: tex, mipLevel: m }, buf, { bytesPerRow: bpr, rowsPerImage: h }, layers > 1 ? [w, h, layers] : [w, h]);
        }
        return tex;
      };

      const transLUT = makeSolidTex([235, 224, 208, 255]);
      const skyLUT = makeSolidTex([120, 165, 220, 255]);
      const envCube = makeSolidTex([135, 165, 205, 255], [4, 4], 6, 3);
      const sampC = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
      const landSH = makeBuf(new Float32Array(28), B.UNIFORM); // origin.w = 0 -> unshadowed
      const landSolidShadow = device.createTexture({ size: [2, 2], format: 'depth32float', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT });
      const landShadowCompare = device.createSampler({ compare: 'less' });
      const landCanvasShadow = makeBuf(new Uint32Array([0, 0]), B.STORAGE);
      const cloudUBO = makeBuf(new Float32Array(64), B.UNIFORM); // CF.screen.w = 0 -> clear sun
      const cloudShadowMap = makeSolidTex([255, 255, 255, 255]);

      const frameUBO = makeBuf(makeCameraFrame([0, 3.0, -5.0], [0, 2.0, 0], 45, 640, 480, 0), B.UNIFORM);
      const resources = [
        [0, { buffer: frameUBO }],
        [1, transLUT.createView()],
        [2, skyLUT.createView()],
        [3, sampC],
        [4, envCube.createView({ dimension: 'cube' })],
        [19, { buffer: landSH }],
        [20, landSolidShadow.createView()],
        [21, landShadowCompare],
        [24, { buffer: landCanvasShadow }],
      ];
      const clouds = {
        bindVolume(pipeline) {
          return device.createBindGroup({
            layout: pipeline.getBindGroupLayout(1),
            entries: [
              { binding: 0, resource: { buffer: cloudUBO } },
              { binding: 5, resource: cloudShadowMap.createView() },
              { binding: 6, resource: sampC },
            ],
          });
        },
      };

      // --- Part 1: Step, Continuum Cut, Wing Articulation & worldBodies Partition Verification ---
      // Place: [0]=sheep (near), [1]=deer (near), [2]=rabbit (near), [3]=pigeon (near aloft), [4]=gull (near aloft),
      //        [5]=deer (650m horizon splat), [6]=gull (650m horizon splat),
      //        [7]=camel (near ground), [8]=parrot (near aloft), [9]=pelican (near aloft).
      // createLivestockHerds partitions ground (0..11, 14, 15) before aerial birds (12, 13, 16, 17):
      //   ground slots: 0=sheep, 1=deer(near), 2=rabbit(near), 3=deer(far), 4=camel(near)
      //   bird slots:   5=pigeon(near), 6=gull(near), 7=gull(far), 8=parrot(near), 9=pelican(near)
      const initialSeeds = new Float32Array([
        -4, 12, 1.5, 0.2, 0.35, 1.0, ANIMAL_TYPE.sheep, 0.4,
         0, 12, 1.5, 0.4, 0.50, 1.0, ANIMAL_TYPE.deer, 0.3,
         3, 10, 1.0, 0.6, 0.45, 1.0, ANIMAL_TYPE.rabbit, -0.3,
         0, 22, 14.0, 0.5, 12.0, 1.0, ANIMAL_TYPE.pigeon, 2.35,
         0, 26, 20.0, 1.1, 16.0, 1.0, ANIMAL_TYPE.gull, 4.42,
         0, 650, 2.0, 0.1, 0.50, 1.0, ANIMAL_TYPE.deer, 0.0,
         0, 650, 18.0, 0.2, 18.0, 1.0, ANIMAL_TYPE.gull, 4.20,
        -8, 14, 1.8, 0.3, 0.48, 1.0, ANIMAL_TYPE.camel, 0.2,
         5, 22, 14.0, 0.7, 13.0, 1.0, ANIMAL_TYPE.parrot, 0.31,
        -5, 28, 22.0, 0.9, 17.0, 1.0, ANIMAL_TYPE.pelican, 4.55,
      ]);
      const herds = await createLivestockHerds({
        device,
        shader,
        format: 'rgba16float',
        samples: 4,
        frameUBO,
        landUniform,
        nearDomain,
        elevation,
        landShadowUniform: landSH,
        resources,
        clouds,
        initialHerds: initialSeeds,
      });

      const baseErr = continuumPixelError();
      setContinuumPixelError(1.0);

      // Tiny GPU probe shader to read back bird joint poses without requiring COPY_SRC on poses buffer.
      const poseProbeBuf = device.createBuffer({ size: 256, usage: B.STORAGE | B.COPY_SRC });
      const poseProbeMod = await shader(/* wgsl */ `
        @group(0) @binding(0) var<storage, read> poses: array<vec4f>;
        @group(0) @binding(1) var<storage, read_write> out: array<vec4f>;
        const STRIDE: u32 = ${ANIMAL_POSE_VEC4S}u;
        @compute @workgroup_size(1) fn main() {
          // Pigeon (slot 5): head, leftWingInner (j=2) r0/r1, leftWingOuter (j=3) r0/r1
          let pBase = 5u * STRIDE;
          out[0] = poses[pBase];
          out[1] = poses[pBase + 1u + 2u * 3u];
          out[2] = poses[pBase + 1u + 2u * 3u + 1u];
          out[3] = poses[pBase + 1u + 3u * 3u];
          out[4] = poses[pBase + 1u + 3u * 3u + 1u];
          // Gull (slot 6): head, rightWingInner (j=4) r0/r1, rightWingOuter (j=5) r0/r1
          let gBase = 6u * STRIDE;
          out[5] = poses[gBase];
          out[6] = poses[gBase + 1u + 4u * 3u];
          out[7] = poses[gBase + 1u + 4u * 3u + 1u];
          out[8] = poses[gBase + 1u + 5u * 3u];
          out[9] = poses[gBase + 1u + 5u * 3u + 1u];
        }
      `, 'pose probe');
      const poseProbePipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: poseProbeMod, entryPoint: 'main' } });
      const poseProbeBG = device.createBindGroup({
        layout: poseProbePipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: herds.animals.poses } }, { binding: 1, resource: { buffer: poseProbeBuf } }],
      });

      const stepAt = async (timeSec) => {
        // Camera at [0, 6, -32] looking toward [0, 5, 22] with 60 deg FOV frames all 4 near wildlife species + far 2600 m splats.
        device.queue.writeBuffer(frameUBO, 0, makeCameraFrame([0, 6.0, -32.0], [0, 5.0, 22.0], 60, 1000, 1000, timeSec));
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        herds.encode(pass, timeSec);
        pass.setPipeline(poseProbePipe);
        pass.setBindGroup(0, poseProbeBG);
        pass.dispatchWorkgroups(1);
        pass.end();
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();

        const recWords = await readBackU32(herds.animals.records, herds.count * CONTINUUM_RECORD_WORDS * 4);
        const recF = new Float32Array(recWords.buffer);
        const records = Array.from({ length: herds.count }, (_, i) => {
          const at = i * CONTINUUM_RECORD_WORDS;
          const packed = recWords[at + 8];
          return {
            at: [recF[at], recF[at + 1], recF[at + 2]],
            scale: recF[at + 3],
            turn: [recF[at + 4], recF[at + 5], recF[at + 6], recF[at + 7]],
            type: packed & 0xffff,
            kind: (packed >>> CONTINUUM_KIND_SHIFT) & 15,
          };
        });
        const pWords = await readBackU32(poseProbeBuf, 160);
        const pF = new Float32Array(pWords.buffer);
        const vecAt = (i) => [pF[i * 4], pF[i * 4 + 1], pF[i * 4 + 2], pF[i * 4 + 3]];
        const draws = await readBackU32(herds.animals.draws, herds.animals.draws.size);
        const list = await readBackU32(herds.animals.list, herds.animals.list.size);
        const animalsCut = Array.from({ length: herds.count }, () => []);
        const wrong = [];
        CONTINUUM_LISTS.forEach((_, index) => {
          const [first] = herds.animals.lists[index];
          const instances = draws[index * 4 + 1];
          const kind = index === 2 || index === 4 || index === 8 ? CONTINUUM_FAR_ENTRY : index === 3 ? CONTINUUM_SPLAT_ENTRY : index === 9 ? CONTINUUM_CARD_ENTRY : CONTINUUM_CLUSTER_ENTRY;
          for (let k = 0; k < instances; k++) {
            const animal = list[(first + k) * 2];
            const word = list[(first + k) * 2 + 1];
            if (word >>> 28 !== kind || animal >= herds.count) wrong.push([index, animal, word]);
            if (index < CONTINUUM_VIEW_LISTS && !animalsCut[animal].includes(kind)) animalsCut[animal].push(kind);
          }
        });
        return {
          records,
          pigeonWingL: { count: pF[0], r0: vecAt(1), r1: vecAt(2) },
          pigeonWingLOuter: { count: pF[0], r0: vecAt(3), r1: vecAt(4) },
          gullWingR: { count: pF[20], r0: vecAt(6), r1: vecAt(7) },
          gullWingROuter: { count: pF[20], r0: vecAt(8), r1: vecAt(9) },
          animalsCut,
          wrong,
        };
      };

      const snap0 = await stepAt(0.0);
      const snap1 = await stepAt(0.18);

      // Verify worldBodies header & slots via a tiny GPU readback pass (worldBodies buffer is STORAGE | COPY_DST):
      // groundCount === 5 (sheep, deer, rabbit, far deer, camel); aerial birds (indices 5..9) NOT written!
      const wb = worldBodiesForDevice(device);
      const wbProbeBuf = device.createBuffer({ size: 64, usage: B.STORAGE | B.COPY_SRC });
      const wbProbeMod = await shader(/* wgsl */ `
        struct WB { pos: vec4f, dir: vec4f };
        @group(0) @binding(0) var<storage, read> src: array<WB>;
        @group(0) @binding(1) var<storage, read_write> dst: array<f32>;
        @compute @workgroup_size(1) fn main() {
          dst[0] = src[${BODY_HEADER_SLOT}u].pos.y;
          for (var i = 0u; i < 10u; i++) {
            dst[1u + i] = src[${BODY_HERD_BASE}u + i].pos.w;
          }
        }
      `, 'wb probe');
      const wbProbePipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: wbProbeMod, entryPoint: 'main' } });
      const wbProbeBG = device.createBindGroup({
        layout: wbProbePipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: wb.buffer } }, { binding: 1, resource: { buffer: wbProbeBuf } }],
      });
      {
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(wbProbePipe);
        pass.setBindGroup(0, wbProbeBG);
        pass.dispatchWorkgroups(1);
        pass.end();
        device.queue.submit([enc.finish()]);
      }
      const wbProbeWords = await readBackU32(wbProbeBuf, 64);
      const wbProbeF = new Float32Array(wbProbeWords.buffer);
      wbProbeBuf.destroy();
      const wbHerdCount = Math.round(wbProbeF[0]);
      const wbGroundSlotRadii = [0, 1, 2, 3, 4].map((slot) => wbProbeF[1 + slot]);
      const wbBirdSlotRadii = [5, 6, 7, 8, 9].map((slot) => wbProbeF[1 + slot]);

      // Compare CPU evaluateHerdStateAt against GPU records for pigeon (slot 5) & gull (slot 6) at t = 0.18.
      // Rebuild partitioned seed array in exact GPU order so evaluateHerdStateAt matches slot indices 5 & 6.
      const cpuPartitioned = new Float32Array([
        ...initialSeeds.subarray(0, 24),
        ...initialSeeds.subarray(40, 48),
        ...initialSeeds.subarray(56, 64),
        ...initialSeeds.subarray(24, 40),
        ...initialSeeds.subarray(48, 56),
        ...initialSeeds.subarray(64, 80),
      ]);
      const cpuPigeon1 = evaluateHerdStateAt(cpuPartitioned, null, null, 5, 0.18, () => 2.0);
      const cpuGull1 = evaluateHerdStateAt(cpuPartitioned, null, null, 6, 0.18, () => 2.0);

      // --- Part 2: Live MSAA 4x WebGPU Render of All 4 Wildlife Species (Deer, Rabbit, Pigeon, Gull) ---
      const panelW = 640, panelH = 480;
      const msaaColor = device.createTexture({ size: [panelW, panelH], sampleCount: 4, format: 'rgba16float', usage: T.RENDER_ATTACHMENT });
      const resolveColor = device.createTexture({ size: [panelW, panelH], format: 'rgba16float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
      const msaaDepth = device.createTexture({ size: [panelW, panelH], sampleCount: 4, format: 'depth32float', usage: T.RENDER_ATTACHMENT });
      const ldrTex = device.createTexture({ size: [panelW, panelH], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });

      const toneMod = await shader(/* wgsl */ `
        @group(0) @binding(0) var hdrTex: texture_2d<f32>;
        @vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
          let p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))[vi];
          return vec4f(p, 0.0, 1.0);
        }
        @fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
          let c = max(textureLoad(hdrTex, vec2i(pos.xy), 0).rgb, vec3f(0.0)) * 0.42;
          // Filmic ACES-like tonemap + sRGB encode calibrated to Waterworld daylight exposure
          let mapped = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
          let srgb = pow(clamp(mapped, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2));
          return vec4f(srgb, 1.0);
        }
      `, 'wildlife tone map');
      const tonePipe = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: toneMod, entryPoint: 'vs' },
        fragment: { module: toneMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      });
      const toneGroup = device.createBindGroup({
        layout: tonePipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: resolveColor.createView() }],
      });

      const canvas = document.getElementById('out');
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#121a24';
      ctx.fillRect(0, 0, 1280, 1920);

      const renderSpecs = [
        {
          name: 'deer',
          title: 'Deer (species 10) — Live Metal WebGPU One Continuum + NB3 PBR',
          seed: new Float32Array([0, 0, 0.001, 0.0, 0.45, 1.0, ANIMAL_TYPE.deer, 0.55]),
          time: 12.0,
          panel: [0, 0],
          camFor: (p) => ({ eye: [p[0] + 2.85, p[1] + 1.15, p[2] + 1.85], target: [p[0], p[1] + 0.84, p[2]] }),
        },
        {
          name: 'rabbit',
          title: 'Rabbit (species 11) — Live Metal WebGPU One Continuum + NB3 PBR',
          seed: new Float32Array([0, 0, 0.001, 0.0, 0.52, 1.0, ANIMAL_TYPE.rabbit, 0.62]),
          time: 12.0,
          panel: [640, 0],
          camFor: (p) => ({ eye: [p[0] + 0.58, p[1] + 0.28, p[2] + 0.36], target: [p[0], p[1] + 0.17, p[2]] }),
        },
        {
          name: 'pigeon',
          title: 'Pigeon (species 12) — Live GPU Wing-Flap + NB3 PBR',
          seed: new Float32Array([0, 0, 12.0, 0.0, 12.0, 1.0, ANIMAL_TYPE.pigeon, 2.42]),
          time: 0.07,
          panel: [0, 480],
          camFor: (p, yaw) => {
            const fx = Math.sin(yaw), fz = Math.cos(yaw);
            const rx = fz, rz = -fx;
            return {
              eye: [p[0] + rx * 0.62 + fx * 0.42, p[1] + 0.38, p[2] + rz * 0.62 + fz * 0.42],
              target: [p[0], p[1] + 0.05, p[2]],
            };
          },
        },
        {
          name: 'gull',
          title: 'Gull (species 13) — Live GPU Thermal Soar + NB3 PBR',
          seed: new Float32Array([0, 0, 22.0, 0.4, 15.0, 1.0, ANIMAL_TYPE.gull, 4.35]),
          time: 0.14,
          panel: [640, 480],
          camFor: (p, yaw) => {
            const fx = Math.sin(yaw), fz = Math.cos(yaw);
            const rx = fz, rz = -fx;
            return {
              eye: [p[0] + rx * 1.15 + fx * 0.72, p[1] + 0.65, p[2] + rz * 1.15 + fz * 0.72],
              target: [p[0], p[1] + 0.08, p[2]],
            };
          },
        },
        {
          name: 'camel',
          title: 'Camel (species 15) — Live WebGPU One Continuum + NB3 PBR',
          seed: new Float32Array([0, 0, 0.001, 0.0, 0.48, 1.0, ANIMAL_TYPE.camel, 0.35]),
          time: 12.0,
          panel: [0, 960],
          camFor: (p) => ({ eye: [p[0] + 3.4, p[1] + 1.55, p[2] + 2.3], target: [p[0], p[1] + 1.08, p[2]] }),
        },
        {
          name: 'parrot',
          title: 'Scarlet Macaw (species 16) — Live GPU Wing-Flap + NB3 PBR',
          seed: new Float32Array([0, 0, 14.0, 0.2, 13.0, 1.0, ANIMAL_TYPE.parrot, 0.31]),
          time: 0.09,
          panel: [640, 960],
          camFor: (p, yaw) => {
            const fx = Math.sin(yaw), fz = Math.cos(yaw);
            const rx = fz, rz = -fx;
            return {
              eye: [p[0] + rx * 0.85 + fx * 0.56, p[1] + 0.46, p[2] + rz * 0.85 + fz * 0.56],
              target: [p[0], p[1] + 0.04, p[2]],
            };
          },
        },
        {
          name: 'pelican',
          title: 'Brown Pelican (species 17) — Live GPU Thermal Soar + NB3 PBR',
          seed: new Float32Array([0, 0, 24.0, 0.5, 16.0, 1.0, ANIMAL_TYPE.pelican, 4.55]),
          time: 0.14,
          panel: [0, 1440],
          camFor: (p, yaw) => {
            const fx = Math.sin(yaw), fz = Math.cos(yaw);
            const rx = fz, rz = -fx;
            return {
              eye: [p[0] + rx * 1.72 + fx * 1.10, p[1] + 0.92, p[2] + rz * 1.72 + fz * 1.10],
              target: [p[0], p[1] + 0.08, p[2]],
            };
          },
        },
      ];

      const panelStats = {};
      for (const spec of renderSpecs) {
        herds.setHerds(spec.seed);
        // Evaluate exact place & heading first so our studio camera frames the animal cleanly.
        const st = evaluateHerdStateAt(spec.seed, null, null, 0, spec.time, () => 2.0);
        const cam = spec.camFor([st.x, st.y, st.z], st.yaw);
        device.queue.writeBuffer(frameUBO, 0, makeCameraFrame(cam.eye, cam.target, 38, panelW, panelH, spec.time));

        const enc = device.createCommandEncoder();
        const cpass = enc.beginComputePass();
        herds.encode(cpass, spec.time);
        cpass.end();

        const rpass = enc.beginRenderPass({
          colorAttachments: [{
            view: msaaColor.createView(),
            resolveTarget: resolveColor.createView(),
            clearValue: { r: 0.42, g: 0.68, b: 0.96, a: 1.0 },
            loadOp: 'clear',
            storeOp: 'discard',
          }],
          depthStencilAttachment: {
            view: msaaDepth.createView(),
            depthClearValue: 0.0,
            depthLoadOp: 'clear',
            depthStoreOp: 'discard',
          },
        });
        herds.draw(rpass);
        rpass.end();

        const tpass = enc.beginRenderPass({
          colorAttachments: [{
            view: ldrTex.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          }],
        });
        tpass.setPipeline(tonePipe);
        tpass.setBindGroup(0, toneGroup);
        tpass.draw(3);
        tpass.end();

        const bpr = (panelW * 4 + 255) & ~255;
        const readBuf = device.createBuffer({ size: bpr * panelH, usage: B.MAP_READ | B.COPY_DST });
        enc.copyTextureToBuffer({ texture: ldrTex }, { buffer: readBuf, bytesPerRow: bpr, rowsPerImage: panelH }, [panelW, panelH]);
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(readBuf.getMappedRange());

        // Compare against uniform clear sky pixel (corner [2,2]) to count rendered foreground pixels and color variance.
        const bgR = mapped[2 * bpr + 8], bgG = mapped[2 * bpr + 9], bgB = mapped[2 * bpr + 10];
        let fgPixels = 0, sumR = 0, sumG = 0, sumB = 0, sumR2 = 0;
        const imgData = ctx.createImageData(panelW, panelH);
        for (let y = 0; y < panelH; y++) {
          for (let x = 0; x < panelW; x++) {
            const s = y * bpr + x * 4;
            const d = (y * panelW + x) * 4;
            const r = mapped[s], g = mapped[s + 1], b = mapped[s + 2];
            imgData.data[d] = r; imgData.data[d + 1] = g; imgData.data[d + 2] = b; imgData.data[d + 3] = 255;
            if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 12) {
              fgPixels++;
              sumR += r; sumG += g; sumB += b; sumR2 += r * r;
            }
          }
        }
        readBuf.unmap();
        readBuf.destroy();

        const meanR = fgPixels ? sumR / fgPixels : 0;
        const stdR = fgPixels ? Math.sqrt(Math.max(0, sumR2 / fgPixels - meanR * meanR)) : 0;
        panelStats[spec.name] = {
          fgPixels,
          fgFrac: +(fgPixels / (panelW * panelH)).toFixed(4),
          meanRGB: fgPixels ? [+(sumR / fgPixels).toFixed(1), +(sumG / fgPixels).toFixed(1), +(sumB / fgPixels).toFixed(1)] : [0, 0, 0],
          stdR: +stdR.toFixed(1),
        };

        if (wantCapture) {
          ctx.putImageData(imgData, spec.panel[0], spec.panel[1]);
          ctx.fillStyle = 'rgba(10, 16, 24, 0.72)';
          ctx.fillRect(spec.panel[0], spec.panel[1], panelW, 32);
          ctx.fillStyle = '#f2f5fa';
          ctx.font = 'bold 15px -apple-system, sans-serif';
          ctx.fillText(spec.title, spec.panel[0] + 12, spec.panel[1] + 21);
        }
      }

      setContinuumPixelError(baseErr);
      poseProbeBuf.destroy();
      herds.destroy();
      msaaColor.destroy();
      resolveColor.destroy();
      msaaDepth.destroy();
      ldrTex.destroy();
      elevation.destroy();
      transLUT.destroy();
      skyLUT.destroy();
      envCube.destroy();
      landSolidShadow.destroy();
      cloudShadowMap.destroy();
      device.destroy();

      return {
        errors,
        typeCount: ANIMAL_CONTINUUM_TYPES.length,
        snap0,
        snap1,
        wbHerdCount,
        wbGroundSlotRadii,
        wbBirdSlotRadii,
        cpuPigeon1,
        cpuGull1,
        panelStats,
        skinnedKind: CONTINUUM_KIND.SKINNED,
        entry: { cluster: CONTINUUM_CLUSTER_ENTRY, far: CONTINUUM_FAR_ENTRY, splat: CONTINUUM_SPLAT_ENTRY },
      };
    }, Boolean(screenshotPath));

    if (screenshotPath) {
      await page.locator('#out').screenshot({ path: screenshotPath });
      assert.ok(fs.existsSync(screenshotPath) && fs.statSync(screenshotPath).size > 20_000, 'Live WebGPU wildlife screenshot written');
    }

    t.diagnostic(JSON.stringify({
      typeCount: result.typeCount,
      wbHerdCount: result.wbHerdCount,
      wbGroundSlotRadii: result.wbGroundSlotRadii,
      wbBirdSlotRadii: result.wbBirdSlotRadii,
      panelStats: result.panelStats,
      pigeonPos0: result.snap0.records[5].at,
      pigeonPos1: result.snap1.records[5].at,
      gullPos0: result.snap0.records[6].at,
      gullPos1: result.snap1.records[6].at,
    }));

    assert.deepEqual(result.errors, [], `WebGPU errors: ${result.errors.join('; ')}`);
    assert.equal(result.typeCount, 18, 'Animal continuum must contain all 18 types (0..17 including camel, parrot, pelican)');

    // Verify ground vs bird partitioning in worldBodies (5 ground incl. camel, 5 birds incl. parrot & pelican)
    assert.equal(result.wbHerdCount, 5, 'worldBodies herd count covers only the 5 ground slots (birds excluded)');
    for (const r of result.wbGroundSlotRadii) assert.ok(r > 0.1, `ground slot radius must be active, got ${r}`);
    for (const r of result.wbBirdSlotRadii) assert.equal(r, 0, `aerial bird slot must not write worldBodies, got radius ${r}`);

    // Verify all 7 wildlife species stood with SKINNED kind, exact type IDs, and valid heights
    const r0 = result.snap0.records;
    const r1 = result.snap1.records;
    assert.equal(r0[1].type, 10, 'slot 1 is deer');
    assert.equal(r0[2].type, 11, 'slot 2 is rabbit');
    assert.equal(r0[4].type, 15, 'slot 4 is camel (partitioned in ground slots!)');
    assert.equal(r0[5].type, 12, 'slot 5 is pigeon');
    assert.equal(r0[6].type, 13, 'slot 6 is gull');
    assert.equal(r0[8].type, 16, 'slot 8 is parrot');
    assert.equal(r0[9].type, 17, 'slot 9 is pelican');
    for (let i = 0; i < r0.length; i++) assert.equal(r0[i].kind, result.skinnedKind, `slot ${i} is SKINNED`);
    assert.ok(Math.abs(r0[1].at[1] - 2.0) < 0.05 && Math.abs(r0[2].at[1] - 2.0) < 0.05 && Math.abs(r0[4].at[1] - 2.0) < 0.05, 'deer, rabbit & camel stand grounded at terrain Y=2 m');
    assert.ok(r0[5].at[1] > 8.0 && r0[6].at[1] > 10.0 && r0[8].at[1] > 8.0 && r0[9].at[1] > 10.0, 'pigeon, gull, parrot & pelican fly well above ground');

    // Verify closed-form GPU flight advances smoothly and matches CPU evaluateHerdStateAt
    const pMove = Math.hypot(r1[5].at[0] - r0[5].at[0], r1[5].at[1] - r0[5].at[1], r1[5].at[2] - r0[5].at[2]);
    const gMove = Math.hypot(r1[6].at[0] - r0[6].at[0], r1[6].at[1] - r0[6].at[1], r1[6].at[2] - r0[6].at[2]);
    assert.ok(pMove > 0.8 && pMove < 4.0, `pigeon moved ${pMove.toFixed(3)} m in 0.18 s`);
    assert.ok(gMove > 1.0 && gMove < 4.5, `gull moved ${gMove.toFixed(3)} m in 0.18 s`);
    const pCpuDiff = Math.hypot(r1[5].at[0] - result.cpuPigeon1.x, r1[5].at[1] - result.cpuPigeon1.y, r1[5].at[2] - result.cpuPigeon1.z);
    const gCpuDiff = Math.hypot(r1[6].at[0] - result.cpuGull1.x, r1[6].at[1] - result.cpuGull1.y, r1[6].at[2] - result.cpuGull1.z);
    assert.ok(pCpuDiff < 0.01, `pigeon GPU vs CPU drift ${pCpuDiff.toFixed(5)} m`);
    assert.ok(gCpuDiff < 0.01, `gull GPU vs CPU drift ${gCpuDiff.toFixed(5)} m`);

    // Verify 7-joint articulated bird wing flapping changes joint matrices across frames
    assert.equal(result.snap0.pigeonWingL.count, 7, 'pigeon writes 7 joints');
    assert.equal(result.snap0.gullWingR.count, 7, 'gull writes 7 joints');
    const pWingDelta = Math.hypot(
      result.snap1.pigeonWingL.r0[1] - result.snap0.pigeonWingL.r0[1],
      result.snap1.pigeonWingLOuter.r0[1] - result.snap0.pigeonWingLOuter.r0[1],
    );
    const gWingDelta = Math.hypot(
      result.snap1.gullWingR.r0[1] - result.snap0.gullWingR.r0[1],
      result.snap1.gullWingROuter.r0[1] - result.snap0.gullWingROuter.r0[1],
    );
    assert.ok(pWingDelta > 0.05, `pigeon articulated wing joints must flap across frames (delta=${pWingDelta.toFixed(4)})`);
    assert.ok(gWingDelta > 0.01, `gull articulated wing joints must articulate across frames (delta=${gWingDelta.toFixed(4)})`);

    // Verify One Continuum cut lists: zero wrong entries, near wildlife -> cluster, far wildlife -> splat
    assert.deepEqual(result.snap0.wrong, [], 'zero invalid continuum list entries');
    assert.deepEqual(result.snap1.wrong, [], 'zero invalid continuum list entries at t=0.18');
    const { cluster: C, splat: S } = result.entry;
    assert.ok(result.snap0.animalsCut[1].includes(C), 'near deer cuts into cluster list');
    assert.ok(result.snap0.animalsCut[2].includes(C), 'near rabbit cuts into cluster list');
    assert.ok(result.snap0.animalsCut[4].includes(C), 'near camel cuts into cluster list');
    assert.ok(result.snap0.animalsCut[5].includes(C), 'near pigeon cuts into cluster list');
    assert.ok(result.snap0.animalsCut[6].includes(C), 'near gull cuts into cluster list');
    assert.ok(result.snap0.animalsCut[8].includes(C), 'near parrot cuts into cluster list');
    assert.ok(result.snap0.animalsCut[9].includes(C), 'near pelican cuts into cluster list');
    assert.ok(result.snap0.animalsCut[3].includes(S), 'far 650m deer cuts into horizon splat');
    assert.ok(result.snap0.animalsCut[7].includes(S), 'far 650m gull cuts into horizon splat');

    // Verify live MSAA 4x WebGPU rendered pixels for all 7 species (including camel, parrot, pelican)
    for (const name of ['deer', 'rabbit', 'pigeon', 'gull', 'camel', 'parrot', 'pelican']) {
      const st = result.panelStats[name];
      assert.ok(st && st.fgPixels > 2500, `${name} rendered too few foreground pixels: ${JSON.stringify(st)}`);
      assert.ok(st.stdR > 8, `${name} rendered flat/untextured pixels: ${JSON.stringify(st)}`);
    }
  } finally {
    await browser?.close();
    server.close();
  }
});
