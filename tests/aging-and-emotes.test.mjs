// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Verifies Loop 4 GPU Aging (middle-age & elder anatomical morphs, normal-perturbed dermal PBR creases,
// true salt-and-pepper -> luminous silver hair, elder kyphosis posture + calmer townsfolk pace) AND
// 206-Bone Multiplayer-Ready GPU Emotes (IDs 1..10, 4-slot 384-byte CrewFaceUniform, captain-female body selection).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { before, after, test } from 'node:test';
import { createDevServer } from '../server.mjs';
import { HUMAN_MORPH_WGSL } from '../js/wgsl/human-morph.js';
import {
  CREW_FACE_UNIFORM_FLOATS,
  CREW_CONTINUUM_MATERIAL,
  HAIR_CONTINUUM_MATERIAL,
  crewContinuumStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { humanSkeleton206StandWGSL } from '../js/wgsl/human-skeleton-206.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import { CREW_CONTINUUM_BODIES } from '../js/crew-continuum.js';
import { crewContinuumBodyFor, setCrewFaceState } from '../js/crew-continuum-draw.js';

function makeMockGpuDevice() {
  const writes = [];
  const buffers = [];
  return {
    writes,
    buffers,
    createBuffer(desc) {
      const b = { ...desc, bytes: new Uint8Array(desc.size) };
      buffers.push(b);
      return b;
    },
    queue: {
      writeBuffer(buf, offset, data) {
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        buf.bytes.set(src, offset);
        writes.push({ buf, offset, byteLength: src.byteLength, snapshot: new Uint8Array(buf.bytes) });
      },
    },
  };
}

test('CrewFaceUniform packs 96 floats (384 bytes) with 4 multiplayer emote slots while keeping speaker0/speaker1 intact', () => {
  assert.equal(CREW_FACE_UNIFORM_FLOATS, 96);
  const prevUsage = globalThis.GPUBufferUsage;
  if (!globalThis.GPUBufferUsage) globalThis.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
  const dev = makeMockGpuDevice();
  try {
  setCrewFaceState(dev, {
    cam: [10, 2, -5],
    time: 42.5,
    moodBias: 0.25,
    windSquint: 0.15,
    battleGrit: 0.05,
    speaker0: {
      identity: 101,
      active: 1,
      viseme: { jawOpen: 0.6, lipRound: 0.3, lipSpread: 0.2, lipPress: 0.1 },
      expr: { smile: 0.7, frown: 0.0, browRaise: 0.4, browFurrow: 0.1 },
      nod: 0.12,
      gazeWeight: 0.9,
      squint: 0.25,
      tilt: -0.08,
    },
    speaker1: {
      identity: 202,
      active: 2,
      expr: { smile: 0.35 },
      nod: -0.05,
    },
    emotes: [
      { identity: 777, emoteId: 2, intensity: 0.95, phase: 0.4, elapsed: 3.25, flags: 3 },
      { identity: 888, emoteId: 3, intensity: 0.8, phase: 0.5, elapsed: 1.1, flags: 1 },
      { identity: 999, emoteId: 0, intensity: 1.0, phase: 0.2, elapsed: 0.5, flags: 0 }, // inactive (emoteId=0)
      { identity: 1111, emoteId: 10, intensity: 0.6, phase: 0.75, elapsed: 2.0, flags: 0 },
      { identity: 2222, emoteId: 4, intensity: 1.0, phase: 0.1, elapsed: 0.2, flags: 0 }, // beyond 4 slots (ignored)
    ],
  });

  assert.equal(dev.buffers.length, 1);
  assert.equal(dev.buffers[0].size, 96 * 4);
  const last = dev.writes.at(-1).snapshot;
  const f32 = new Float32Array(last.buffer, last.byteOffset, 96);
  const u32 = new Uint32Array(last.buffer, last.byteOffset, 96);

  // Speaker 0 & Speaker 1 preserved at legacy offsets
  assert.equal(u32[8], 101);
  assert.equal(u32[9], 1);
  assert.ok(Math.abs(f32[12] - 0.6) < 1e-6);
  assert.ok(Math.abs(f32[16] - 0.7) < 1e-6);
  assert.equal(u32[20], 202);
  assert.equal(u32[21], 2);

  // Emote slot 0: local captain dancing hornpipe/folia (id=2, flags=3, active=1)
  assert.equal(u32[64], 777);
  assert.equal(u32[65], 2);
  assert.equal(u32[66], 3);
  assert.equal(u32[67], 1);
  assert.ok(Math.abs(f32[80] - 0.95) < 1e-6);
  assert.ok(Math.abs(f32[81] - 0.4) < 1e-6);
  assert.ok(Math.abs(f32[82] - 3.25) < 1e-6);

  // Emote slot 1: curtsy (id=3, flags=1)
  assert.equal(u32[68], 888);
  assert.equal(u32[69], 3);
  assert.equal(u32[70], 1);
  assert.equal(u32[71], 1);
  assert.ok(Math.abs(f32[84] - 0.8) < 1e-6);

  // Emote slot 2: emoteId=0 skipped cleanly
  assert.equal(u32[75], 0);
  assert.equal(f32[88], 0);

  // Emote slot 3: facepalm (id=10)
  assert.equal(u32[76], 1111);
  assert.equal(u32[77], 10);
  assert.equal(u32[79], 1);
  assert.ok(Math.abs(f32[92] - 0.6) < 1e-6);
  } finally {
    if (prevUsage === undefined) delete globalThis.GPUBufferUsage;
  }
});

test('crewContinuumBodyFor dynamically picks captain-female when registered and falls back cleanly otherwise', () => {
  const hasCaptainFemale = CREW_CONTINUUM_BODIES.some((b) => b.id === 'captain-female');
  assert.equal(crewContinuumBodyFor({ sex: 'male', role: 'captain' }), 'captain');
  assert.equal(
    crewContinuumBodyFor({ sex: 'female', role: 'captain' }),
    hasCaptainFemale ? 'captain-female' : 'villager-female',
  );
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'hand', afloat: true }), 'sailor-male');
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'hand', afloat: false }), 'villager-female');
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'captain', culture: 'caribbean' }), 'caribbean-female');
});

test('WGSL structural & TBDR audits for GPU aging, silver hair, elder posture, 10 emotes, and townsfolk pace', () => {
  const ashore = crewContinuumStandWGSL(true);
  const afloat = crewContinuumStandWGSL(false);
  const skel = humanSkeleton206StandWGSL();
  const bodyMat = CREW_CONTINUUM_MATERIAL.wgsl();
  const hairMat = HAIR_CONTINUUM_MATERIAL.wgsl();

  for (const [name, wgsl] of [
    ['crewStand(ashore)', ashore],
    ['crewStand(afloat)', afloat],
    ['skeleton206Stand', skel],
  ]) {
    const storageCount = (wgsl.match(/var<storage,/g) || []).length;
    assert.ok(storageCount <= 8, `${name} storage buffers (${storageCount}) <= 8`);
    assert.ok(!/\bdiscard\b/.test(wgsl.replace(/\/\/[^\n]*/g, '')), `${name} has zero discard`);
    assert.match(wgsl, /emotes:array<vec4u,4>/, `${name} declares 4-slot emotes array`);
    assert.match(wgsl, /emoteParams:array<vec4f,4>/, `${name} declares 4-slot emoteParams array`);
  }
  assert.ok(!/@binding\(0\)\s+var<uniform>\s+F:Frame;/.test(afloat), 'afloat stand stays Frame-binding-free');

  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    assert.match(ashore, new RegExp(`eId==${id}u`), `crewEmoteBodyEval/Arm handles emote ${id}`);
  }
  assert.match(ashore, /0\.105\*elderPosture/, 'dignified elder thoracic kyphosis active in crewContinuumStand');
  assert.match(ashore, /0\.088\*elderPosture0/, 'compensating cervical pitch-up active in crewContinuumStand');
  assert.match(ashore, /0\.0007\*elderPosture0/, 'subtle non-squatting elder knee flexion (~0.04 rad) active in crewContinuumStand');

  // Dermal aging PBR + luminous silver hair + zero discard
  assert.ok(!/\bdiscard\b/.test(bodyMat.replace(/\/\/[^\n]*/g, '')), 'body material has zero discard');
  assert.ok(!/\bdiscard\b/.test(hairMat.replace(/\/\/[^\n]*/g, '')), 'hair material has zero discard');
  assert.match(bodyMat, /skinBpDx=dpdx\(v\.bodyPos\)/, 'body-space derivatives computed in uniform control flow');
  assert.match(bodyMat, /pFore=/, 'forehead furrows present');
  assert.match(bodyMat, /dGlab=/, 'glabella frown lines present');
  assert.match(bodyMat, /pCrow=/, 'lateral canthal crow feet present');
  assert.match(bodyMat, /nlD=/, 'nasolabial fold crease present');
  assert.match(bodyMat, /dMar=/, 'marionette/perioral creases present');
  assert.match(bodyMat, /vec3f\(0\.76,0\.75,0\.72\)/, 'body scalp/brows silver to luminous silver-white');
  assert.match(hairMat, /vec3f\(0\.76,0\.75,0\.72\)/, '3D hair & beards silver to luminous silver-white');
  assert.match(hairMat, /pepperMask=/, 'salt-and-pepper per-strand breakup present');
  assert.match(hairMat, /templeW=/, 'earlier temple silvering present');
  assert.match(hairMat, /beardW=/, 'earlier beard silvering present');

  // Human morph continuous adult -> middle-age -> elder curves
  assert.match(HUMAN_MORPH_WGSL, /fn\s+humanAgeToElderness/);
  assert.match(HUMAN_MORPH_WGSL, /midCurve=humanMorphS5\(34\.0,58\.0/);
  assert.match(HUMAN_MORPH_WGSL, /elderCurve=humanMorphS5\(50\.0,82\.0/);
  assert.match(HUMAN_MORPH_WGSL, /dTemp=length/);
  assert.match(HUMAN_MORPH_WGSL, /dSubMal=length/);
  assert.match(HUMAN_MORPH_WGSL, /dJowl=length/);

  // Townsfolk age-scaled walking pace in BOTH intent() and main()
  assert.match(TOWNSFOLK_WALK, /fn\s+walkerEffSpeed/);
  assert.match(TOWNSFOLK_WALK, /mix\(1\.0,0\.62,smoothstep\(55\.0,82\.0,st\.w\)\)/);
  assert.equal((TOWNSFOLK_WALK.match(/walkerEffSpeed\(w,id\.x\)/g) || []).length, 2, 'walkerEffSpeed called in both intent() and main()');
});

let server, browser, origin, chromiumMod = null;
before(async () => {
  try { ({ chromium: chromiumMod } = await import('playwright')); } catch { chromiumMod = null; }
  if (!chromiumMod) return;
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  const args = process.env.WEBGPU_BACKEND === 'metal'
    ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
    : ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'];
  try {
    browser = await chromiumMod.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args });
  } catch {
    browser = await chromiumMod.launch({ channel: 'chrome', args });
  }
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  if (server) await new Promise((r) => server.close(r));
});

test('WebGPU compiles ALL modified WGSL passes with 0 errors and verifies numerical aging & 10-emote kinematics', { timeout: 60000 }, async (t) => {
  if (!browser) { t.skip('playwright not installed in this worktree'); return; }
  const page = await browser.newPage();
  await page.route('**/__aging-emotes', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${origin}/__aging-emotes`);
  try {
    const res = await page.evaluate(async () => {
      const { HUMAN_MORPH_WGSL } = await import('/js/wgsl/human-morph.js');
      const { crewContinuumStandWGSL, CREW_CONTINUUM_MATERIAL, HAIR_CONTINUUM_MATERIAL } = await import('/js/wgsl/crew-continuum.js');
      const { humanSkeleton206StandWGSL } = await import('/js/wgsl/human-skeleton-206.js');
      const { TOWNSFOLK_WALK } = await import('/js/wgsl/townsfolk.js');
      const { continuumModuleWGSL } = await import('/js/wgsl/continuum-cut.js');
      const { requestCrewContinuumPipelines } = await import('/js/crew-continuum-draw.js');
      const { createGPUProgramCache } = await import('/js/gpu-program-cache.js');
      const { pruneWGSLFunctions } = await import('/js/wgsl-prune.js');
      const { withCelestialFrame } = await import('/js/wgsl/celestial.js');
      const { withSceneShadowCount } = await import('/js/wgsl/shadows.js');

      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
          maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
        },
      });
      const prep = (code) => pruneWGSLFunctions(withCelestialFrame(withSceneShadowCount(code, 1)));

      const compileCheck = async (label, code) => {
        const mod = device.createShaderModule({ label, code: prep(code) });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error').map((m) => `L${m.lineNum}:${m.linePos} ${m.message}`);
        return { label, errs };
      };

      const checks = [];
      checks.push(await compileCheck('crewStand(ashore)', crewContinuumStandWGSL(true)));
      checks.push(await compileCheck('crewStand(afloat)', crewContinuumStandWGSL(false)));
      checks.push(await compileCheck('humanSkeleton206Stand', humanSkeleton206StandWGSL()));
      checks.push(await compileCheck('townsfolk', TOWNSFOLK_WALK));
      checks.push(await compileCheck('crewContinuumMaterial', continuumModuleWGSL({ pass: 'view', material: CREW_CONTINUUM_MATERIAL })));
      checks.push(await compileCheck('hairContinuumMaterial', continuumModuleWGSL({ pass: 'view', material: HAIR_CONTINUUM_MATERIAL })));

      // Full Metal WebGPU compute+render pipeline creation for ashore/afloat stands, hair, garments, and 206-bone skeleton!
      const pipeErrs = [];
      const { shader } = createGPUProgramCache({
        device,
        prepare: prep,
        report: (messages, _code, label) => {
          for (const m of messages) if (m.type === 'error') pipeErrs.push(`${label}:${m.lineNum} ${m.message}`);
        },
      });
      try {
        await requestCrewContinuumPipelines({ device, shader, fetchAsset: null });
      } catch (e) {
        pipeErrs.push(String(e?.message || e));
      }
      checks.push({ label: 'requestCrewContinuumPipelines', errs: pipeErrs });

      // Numerical aging verification across ages 20, 46, 65, 82
      const ageTestCode = HUMAN_MORPH_WGSL + /* wgsl */`
struct AgeSample {
  temple: vec4f,
  submal: vec4f,
  jowl: vec4f,
  eye: vec4f,
  foot: vec4f,
  crown: vec4f,
  waist: vec4f,
  info: vec4f, // (elderness, dentalAge, 0, 0)
};
@group(0) @binding(0) var<storage, read_write> out: array<AgeSample>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let ages = array<u32, 4>(20u, 46u, 65u, 82u);
  let i = gid.x;
  if (i >= 4u) { return; }
  let id = 42u;
  let st = humanLifeStageFromAge(ages[i], id, false, false);
  let sz = humanMorphPackZ(id, false);
  let sw = humanMorphPackW(st.y, st.z, false);
  let bio = humanBiometricsFallback(sz, sw);
  let ec = bio.faceRef.xyz;
  let pTemple = ec + vec3f(0.056, 0.028, -0.026);
  let pSubmal = ec + vec3f(0.048, -0.050, 0.006);
  let pJowl   = ec + vec3f(0.046, -0.092, -0.008);
  let pEyeL   = ec + vec3f(bio.faceRef.w - 0.012, 0.0, 0.0);
  let pEyeR   = ec + vec3f(bio.faceRef.w + 0.012, 0.0, 0.0);
  let pFoot   = vec3f(0.06, 0.02, 0.04);
  let pCrown  = vec3f(0.0, 1.74, -0.02);
  let pWaist  = vec3f(0.0, 1.03, 0.12);
  let mEyeL = humanBiometricsMorphPoint(pEyeL, sz, sw, bio);
  let mEyeR = humanBiometricsMorphPoint(pEyeR, sz, sw, bio);
  out[i] = AgeSample(
    vec4f(humanBiometricsMorphPoint(pTemple, sz, sw, bio) - pTemple, 0.0),
    vec4f(humanBiometricsMorphPoint(pSubmal, sz, sw, bio) - pSubmal, 0.0),
    vec4f(humanBiometricsMorphPoint(pJowl, sz, sw, bio) - pJowl, 0.0),
    vec4f(mEyeR - mEyeL, length(mEyeR - mEyeL)),
    vec4f(humanBiometricsMorphPoint(pFoot, sz, sw, bio) - pFoot, 0.0),
    vec4f(humanBiometricsMorphPoint(pCrown, sz, sw, bio) - pCrown, 0.0),
    vec4f(humanBiometricsMorphPoint(pWaist, sz, sw, bio) - pWaist, 0.0),
    vec4f(st.z, humanDentalAge(sw), 0.0, 0.0)
  );
}
`;
      const ageMod = device.createShaderModule({ label: 'ageTest', code: ageTestCode });
      const ageInfo = await ageMod.getCompilationInfo();
      checks.push({ label: 'ageTest', errs: ageInfo.messages.filter((m) => m.type === 'error').map((m) => m.message) });

      let agesOut = [];
      if (checks.every((c) => c.errs.length === 0)) {
        const stride = 32;
        const bytes = 4 * stride * 4;
        const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: ageMod, entryPoint: 'main' } });
        const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: buf } }] });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.dispatchWorkgroups(1); pass.end();
        enc.copyBufferToBuffer(buf, 0, read, 0, bytes);
        device.queue.submit([enc.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const f = new Float32Array(read.getMappedRange().slice(0));
        read.unmap();
        for (let i = 0; i < 4; i++) {
          const o = i * stride;
          agesOut.push({
            templeX: f[o],
            submalX: f[o + 4],
            jowlY: f[o + 9],
            eyeDiam: f[o + 15],
            footY: f[o + 17],
            footZ: f[o + 18],
            crownY: f[o + 21],
            crownZ: f[o + 22],
            waistZ: f[o + 26],
            elderness: f[o + 28],
            dentalAge: f[o + 29],
          });
        }
      }

      // Live GPU kinematics verification across all 10 emotes (IDs 1..10) x male/female flair
      const emoteOut = [];
      if (checks.every((c) => c.errs.length === 0)) {
        const standSrc = crewContinuumStandWGSL(false);
        const cutIdx = standSrc.indexOf('@compute @workgroup_size(64) fn crewContinuumStand');
        const emoteHarness = standSrc.slice(0, cutIdx) + /* wgsl */`
struct EmoteEvalOut {
  pelvis: vec4f,
  torso: vec4f,
  legsL: vec4f,
  armShR: vec4f,
  armElR: vec4f,
  info: vec4f, // (handPoseR, handPoseL, clavR, 0)
};
@group(1) @binding(0) var<storage, read_write> emOut: array<EmoteEvalOut>;
@compute @workgroup_size(32) fn testEmotes(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= 20u) { return; }
  let eId = (idx % 10u) + 1u;
  let flair = select(0.0, 1.0, idx >= 10u);
  let eb = crewEmoteBodyEval(eId, 0.5, 1.15, flair, 1.0);
  let eaR = crewEmoteArmAngles(eId, 0.5, 1.15, flair, -1.0);
  let hpR = crewEmoteHandPose(eId, -1.0, flair);
  let hpL = crewEmoteHandPose(eId, 1.0, flair);
  emOut[idx] = EmoteEvalOut(eb.pelvis, eb.torso, eb.legsL, eaR.sh, eaR.arm, vec4f(f32(hpR), f32(hpL), eaR.clav, 0.0));
}
`;
        const emMod = device.createShaderModule({ label: 'emoteHarness', code: emoteHarness });
        const emInfo = await emMod.getCompilationInfo();
        checks.push({ label: 'emoteHarness', errs: emInfo.messages.filter((m) => m.type === 'error').map((m) => m.message) });
        if (emInfo.messages.every((m) => m.type !== 'error')) {
          const emStride = 24;
          const emBytes = 20 * emStride * 4;
          const emBuf = device.createBuffer({ size: emBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
          const emRead = device.createBuffer({ size: emBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          const emPipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: emMod, entryPoint: 'testEmotes' } });
          const emBg = device.createBindGroup({ layout: emPipe.getBindGroupLayout(1), entries: [{ binding: 0, resource: { buffer: emBuf } }] });
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(emPipe); pass.setBindGroup(1, emBg); pass.dispatchWorkgroups(1); pass.end();
          enc.copyBufferToBuffer(emBuf, 0, emRead, 0, emBytes);
          device.queue.submit([enc.finish()]);
          await emRead.mapAsync(GPUMapMode.READ);
          const ef = new Float32Array(emRead.getMappedRange().slice(0));
          emRead.unmap();
          for (let i = 0; i < 20; i++) {
            const o = i * emStride;
            const energy = Array.from(ef.slice(o, o + 20)).reduce((a, b) => a + Math.abs(b), 0);
            emoteOut.push({
              eId: (i % 10) + 1,
              female: i >= 10,
              energy,
              pelvisY: ef[o],
              torsoLean: ef[o + 4],
              kneeFlexL: ef[o + 9],
              shFwdR: ef[o + 12],
              shAbdR: ef[o + 13],
              elFlexR: ef[o + 16],
              handPoseR: ef[o + 20],
              handPoseL: ef[o + 21],
              clavR: ef[o + 22],
            });
          }
        }
      }
      return { checks, agesOut, emoteOut };
    });

    for (const c of res.checks) {
      assert.deepEqual(c.errs, [], `WGSL compile errors in ${c.label}: ${c.errs.join('; ')}`);
    }

    const [a20, a46, a65, a82] = res.agesOut;
    // Monotonic physiological age encoding
    assert.equal(a20.elderness, 0, '20-yr adult has elderness == 0');
    assert.ok(a46.elderness > 0.10 && a46.elderness < 0.25, `46-yr middle-aged adult has smooth mid elderness (${a46.elderness.toFixed(3)})`);
    assert.ok(a65.elderness > 0.45 && a82.elderness > 0.90, `elders progress smoothly (${a65.elderness.toFixed(3)} -> ${a82.elderness.toFixed(3)})`);
    assert.ok(Math.abs(a46.dentalAge - 46) < 1.5, `dentalAge round-trips age 46 (got ${a46.dentalAge.toFixed(1)})`);
    assert.ok(Math.abs(a82.dentalAge - 82) < 1.5, `dentalAge round-trips age 82 (got ${a82.dentalAge.toFixed(1)})`);

    // Middle-age (46) visibly distinct from youth (20), elder (82) visibly distinct from middle-age (46)
    assert.ok(a46.templeX < a20.templeX - 0.0005, 'temples begin hollowing by age 46');
    assert.ok(a82.templeX < a46.templeX - 0.0020, 'temples hollow deeper by age 82');
    assert.ok(a82.submalX < a46.submalX - 0.0020, 'sub-malar cheeks hollow in elder years');
    assert.ok(a82.jowlY < a46.jowlY - 0.0025 && a46.jowlY < a20.jowlY - 0.0004, 'mandibular jowls soften progressively');
    assert.ok(a46.waistZ > a20.waistZ + 0.004, 'middle-age develops realistic mature torso weight');
    assert.ok(a82.crownY < a20.crownY - 0.015, 'elder exhibits realistic ~2 cm vertebral height compression');
    assert.ok(a82.crownZ > a20.crownZ + 0.012, 'elder exhibits dignified thoracic forward arc');

    // Eye sockets (exact 24 mm oculus diameter!) & soles stay strictly protected at every age!
    for (const [label, s] of [['20', a20], ['46', a46], ['65', a65], ['82', a82]]) {
      assert.equal(s.footY, 0, `age ${label} sole stays 100% flat on ground`);
      assert.ok(Math.abs(s.footZ - a20.footZ) < 1e-6, `age ${label} adds zero drift to foot`);
      assert.ok(Math.abs(s.eyeDiam - a20.eyeDiam) < 0.0002, `age ${label} preserves exact 24 mm eyeball diameter (${(s.eyeDiam * 1000).toFixed(3)} mm vs ${(a20.eyeDiam * 1000).toFixed(3)} mm)`);
    }

    // All 10 GPU emotes produce non-zero, distinct full-body articulation!
    assert.equal(res.emoteOut.length, 20);
    for (const em of res.emoteOut) {
      assert.ok(em.energy > 0.8, `emote ${em.eId} (${em.female ? 'F' : 'M'}) produces strong articulation (energy=${em.energy.toFixed(2)})`);
    }
    const bowM = res.emoteOut.find((e) => e.eId === 3 && !e.female);
    const bowF = res.emoteOut.find((e) => e.eId === 3 && e.female);
    assert.ok(bowM.torsoLean > 0.50, `male courtly bow bends deeply at waist (${bowM.torsoLean.toFixed(2)} rad)`);
    assert.ok(bowF.pelvisY < -0.10 && bowF.kneeFlexL > 0.70, `female curtsy dips knees gracefully (pelvisY=${bowF.pelvisY.toFixed(2)}, kneeL=${bowF.kneeFlexL.toFixed(2)})`);
    const cheerM = res.emoteOut.find((e) => e.eId === 4 && !e.female);
    assert.ok(cheerM.shAbdR > 2.0, `cheer raises arm skyward (${cheerM.shAbdR.toFixed(2)} rad)`);
    const pointM = res.emoteOut.find((e) => e.eId === 8 && !e.female);
    assert.ok(pointM.shFwdR > 1.3 && pointM.elFlexR < 0.15 && pointM.handPoseR === 2, 'point extends arm straight ahead with POINT_INDEX pose');
    const saluteM = res.emoteOut.find((e) => e.eId === 6 && !e.female);
    assert.ok(saluteM.elFlexR > 2.0 && saluteM.handPoseR === 6, 'salute snaps flat hand to brow');
    const facepalmM = res.emoteOut.find((e) => e.eId === 10 && !e.female);
    assert.ok(facepalmM.elFlexR > 2.0 && facepalmM.torsoLean > 0.12, 'facepalm lifts palm to forehead');
  } finally {
    await page.close();
  }
});
