// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Multi-genome CPU <-> Gym GPU <-> Live 64-lane GPU parity & Gym Morph-DR smoke verifier.
// Tests neutral adult male + 4 diverse sampled genomes (6yo child, petite female in pleated skirt,
// heavy-set elder in doublet, tall muscular broad-skulled soldier in jerkin) with zero heavy GPU load (~3 s).
//   node scripts/check-human-morph-parity.mjs
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import { sampleFounderHumanGenome, expressHumanPhenotype } from '../js/human-genome.js';
import {
  HUMAN_BIO_STRIDE,
  HUMAN_MORPH_OBS_DIM,
  MB_H,
  humanMorphedBodyLayout,
  neutralHumanBioInput,
  packHumanBioInput,
  bakeHumanMorphedBody,
} from '../js/human-body-morph.js';
import { humanBodyGpuLayout } from '../js/wgsl/human-body-physics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bodyJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'));
const padsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/garment-pads.json'), 'utf8'));

const model = sim.calibrateHumanBody(buildHumanBody(bodyJson));
const teacher = createMuscleTeacher(model);
const B = humanMorphedBodyLayout(model);
const L = humanBodyGpuLayout(model);

// Build 5 canonical + diverse population profiles covering child-to-elder, both sexes, outliers, and dressed rigs.
const mkPheno = (seed, sexXY, ageYears, nutrition, activity, patch = null) => {
  const g = sampleFounderHumanGenome('iberian_atlantic', seed, { sexXY });
  const p = expressHumanPhenotype(g, { ageYears, nutrition, activity });
  return patch ? { ...p, ...patch } : p;
};
const PROFILES = [
  { name: 'neutral-male', pheno: null, outfit: 'bare' },
  { name: 'child-6yo', pheno: mkPheno(101, true, 6.0, 0.95, 0.65), outfit: 'bare' },
  { name: 'petite-female-skirt', pheno: mkPheno(202, false, 24.0, 0.92, 0.55, { statureScale: 0.91 }), outfit: 'villager-female' },
  { name: 'heavy-elder-doublet', pheno: mkPheno(303, true, 68.0, 1.12, 0.25, { adiposity: 0.92, cephalicIndex: 0.55, mandibleBreadth: 0.65 }), outfit: 'captain' },
  { name: 'tall-soldier-jerkin', pheno: mkPheno(404, true, 32.0, 1.08, 0.95, { statureScale: 1.13, muscleMass: 0.95, claviculaWidth: 0.80, cephalicIndex: 0.72, faceHeight: 0.55 }), outfit: 'soldier' },
];

const ticksArg = process.argv.find((a) => a.startsWith('--ticks='));
const TICKS = ticksArg ? Number(ticksArg.split('=')[1]) : 15;
const cpuResults = PROFILES.map((pr) => {
  const pads = padsJson.outfits[pr.outfit] ?? padsJson.outfits.bare;
  const bio = pr.pheno ? packHumanBioInput(pr.pheno, pads) : neutralHumanBioInput();
  const mb = bakeHumanMorphedBody(model, bio);
  const st = sim.createHumanState(model, bio);
  const q0 = Float64Array.from(model.anatomicalPose);
  q0[model.jointIndex('upperarm_l.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
  q0[model.jointIndex('upperarm_r.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
  sim.resetHumanState(st, { q: q0 });
  st.pos[1] += 0.0005; // match GPU refresh()'s +0.5 mm ground clearance
  sim.kinematics(st);
  // Test direct 299-muscle mode (C_MODE=0, exact production runtime mode!) with uniform 0.15 baseline posture tone:
  const exc = new Float64Array(model.layout.NG).fill(0.15);
  for (let t = 0; t < TICKS; t++) {
    sim.stepHumanControl(st, exc, { maxIter: 4 });
  }
  return {
    name: pr.name,
    bio: Array.from(bio),
    mb: Array.from(mb),
    q0: Array.from(q0),
    pos: Array.from(st.pos),
    q: Array.from(st.q),
    footF: st.footForceL + st.footForceR,
    selfArm: st.selfArmForce,
    weight: mb[B.MB_HEAD + MB_H.WEIGHT],
    standY: mb[B.MB_HEAD + MB_H.STAND_Y],
    stature: mb[B.MB_HEAD + MB_H.STATURE],
    armAbd: mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA],
  };
});

const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'],
});

let gpu;
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 500)); });
  page.on('pageerror', (e) => console.error('[pageerror]', String(e).slice(0, 500)));
  await page.route('**/__morph-parity', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__morph-parity`);

  gpu = await page.evaluate(async ({ bios, q0s, TICKS, phenos, outfits }) => {
    const { requestBipedPhysicsDevice } = await import('/js/biped-physics-gpu.js');
    const { buildHumanBody } = await import('/js/human-body.js');
    const { calibrateHumanBody } = await import('/js/human-body-sim.js');
    const { createMuscleTeacher } = await import('/js/human-muscle-teacher.js');
    const { createHumanBodyGpu } = await import('/js/human-body-gpu.js');
    const { humanBodyPhysicsLiveWgsl, humanBodyLiveModelData } = await import('/js/wgsl/human-body-physics-live.js');
    const { humanMorphedBodyLayout, HUMAN_BIO_STRIDE } = await import('/js/human-body-morph.js');
    const { humanPolicySpec } = await import('/js/human-policy.js');
    const { createHumanGymGpu } = await import('/js/human-gym-gpu.js');
    const { getHumanMusculoRuntime } = await import('/js/human-musculo-gpu.js');
    const { MUSC_POSE_STRIDE } = await import('/js/wgsl/human-musculo-runtime.js');

    const device = await requestBipedPhysicsDevice();
    const errs = [];
    device.addEventListener('uncapturederror', (e) => errs.push(String(e.error?.message ?? e.error).slice(0, 600)));

    const bodyJson = await (await fetch('/assets/crew/human-body/body-male.json')).json();
    const padsJson = await (await fetch('/assets/crew/human-body/garment-pads.json')).json();
    const model = calibrateHumanBody(buildHumanBody(bodyJson));
    createMuscleTeacher(model);
    const B = humanMorphedBodyLayout(model);
    const N = bios.length;

    // 1. Gym GPU solver (human-body-gpu.js + musculoMorphBody)
    const phys = createHumanBodyGpu(device, model, N, { maxIter: 4 });
    const L = phys.layout;
    const bioFlat = new Float32Array(N * HUMAN_BIO_STRIDE);
    for (let i = 0; i < N; i++) bioFlat.set(bios[i], i * HUMAN_BIO_STRIDE);
    phys.writeBio(bioFlat);

    const s0 = new Float32Array(N * L.ST);
    const c0 = new Float32Array(N * L.CT);
    for (let i = 0; i < N; i++) {
      const sb = i * L.ST, cb = i * L.CT;
      s0[sb + L.S_POS + 1] = 1.0;
      s0[sb + L.S_QUAT + 3] = 1.0;
      s0[sb + L.S_FRESH] = 1.0;
      for (let j = 0; j < L.NJ; j++) s0[sb + L.S_Q + j] = q0s[i][j];
      for (let g = 0; g < L.NG; g++) { s0[sb + L.S_ACT + g] = 0.01; s0[sb + L.S_TEXC + g] = 0.01; }
      c0[cb + L.C_GRAV + 1] = -9.80665;
      c0[cb + L.C_MU] = 0.85;
      c0[cb + L.C_MODE] = 0.0;
      c0[cb + L.C_STIFF] = 1.0;
      for (let g = 0; g < L.NG; g++) c0[cb + L.C_EXC + g] = 0.15;
    }
    phys.writeState(s0);
    phys.writeControl(c0);
    {
      const enc = device.createCommandEncoder();
      phys.encodeMorph(enc, true);
      phys.encodeRefresh(enc);
      for (let t = 0; t < TICKS; t++) phys.encodeStep(enc);
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }

    const readBuf = async (src, floats) => {
      const dst = device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(src, 0, dst, 0, floats * 4);
      device.queue.submit([enc.finish()]);
      await dst.mapAsync(GPUMapMode.READ);
      const out = new Float32Array(dst.getMappedRange()).slice();
      dst.unmap();
      dst.destroy();
      return out;
    };
    const gpuMb = await readBuf(phys.buffers.mb, N * B.MBS);
    const gpuState = await readBuf(phys.buffers.state, N * L.ST);
    const gpuOut = await readBuf(phys.buffers.out, N * L.OU);

    // 2. Live 64-lane GPU solver (human-body-physics-live.js) with identical MB & initial state
    const liveModel = humanBodyLiveModelData(model);
    const liveMod = device.createShaderModule({ code: humanBodyPhysicsLiveWgsl(model) });
    const pLiveStep = device.createComputePipeline({ layout: 'auto', compute: { module: liveMod, entryPoint: 'step' } });
    const pLiveRef = device.createComputePipeline({ layout: 'auto', compute: { module: liveMod, entryPoint: 'refresh' } });
    const SU = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    const liveM = device.createBuffer({ size: liveModel.data.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const liveS = device.createBuffer({ size: N * L.ST * 4, usage: SU });
    const liveO = device.createBuffer({ size: N * L.OU * 4, usage: SU });
    const liveXa = device.createBuffer({ size: N * L.XAS * 4, usage: GPUBufferUsage.STORAGE });
    const liveXb = device.createBuffer({ size: N * L.XBS * 4, usage: GPUBufferUsage.STORAGE });
    device.queue.writeBuffer(liveM, 0, liveModel.data);
    device.queue.writeBuffer(liveS, 0, s0);
    const bgLiveStep = device.createBindGroup({
      layout: pLiveStep.getBindGroupLayout(0),
      entries: [
        [0, phys.buffers.params], [1, liveM], [2, liveS], [3, phys.buffers.control],
        [4, liveO], [5, liveXa], [6, liveXb], [7, phys.buffers.mb],
      ].map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    const bgLiveRef = device.createBindGroup({
      layout: pLiveRef.getBindGroupLayout(0),
      entries: [
        [0, phys.buffers.params], [1, liveM], [2, liveS], [3, phys.buffers.control],
        [4, liveO], [6, liveXb], [7, phys.buffers.mb],
      ].map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    {
      const enc = device.createCommandEncoder();
      const pr = enc.beginComputePass(); pr.setPipeline(pLiveRef); pr.setBindGroup(0, bgLiveRef); pr.dispatchWorkgroups(N); pr.end();
      for (let t = 0; t < TICKS; t++) {
        const ps = enc.beginComputePass(); ps.setPipeline(pLiveStep); ps.setBindGroup(0, bgLiveStep); ps.dispatchWorkgroups(N); ps.end();
      }
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    const liveState = await readBuf(liveS, N * L.ST);
    const liveOut = await readBuf(liveO, N * L.OU);

    // 3. GPU Gym Morph-DR Smoke Test (N=128, morphFrac=1.0, 2 ticks, all 9 pipelines compiled & executed)
    const spec = humanPolicySpec(model, { directMuscle: true });
    const gym = createHumanGymGpu(device, model, spec, {
      count: 128, horizon: 2, minibatch: 128, solverPasses: 4, garmentOutfits: padsJson.outfits,
    });
    const P = new Float32Array(gym.layout.P_TOTAL);
    for (let i = 0; i < spec.OBS; i++) P[spec.P_INVSTD + i] = 1;
    gym.writeParams(P);
    gym.task.cdf.fill(1);
    for (let k = 0; k < 5; k++) gym.task.cdf[k] = 0;
    gym.task.cdf[5] = 0.5; gym.task.cdf[6] = 1.0; gym.task.cdf[7] = 1.0;
    gym.task.morphFrac = 1.0;
    gym.restartAll();
    const roll = await gym.rollout(2);
    await gym.sync();
    const ep = await gym.readBuffer('ep', 128 * gym.episode.STRIDE);
    const obsRaw = await gym.readBuffer('obsRaw', 128 * gym.layout.RAW);

    let minMass = 1e9, maxMass = 0, minStat = 1e9, maxStat = 0, females = 0, dressed = 0, badObs = 0;
    for (let i = 0; i < 128; i++) {
      const eb = i * gym.episode.STRIDE;
      const m = ep[eb + gym.episode.MBHEAD + 0];
      const st = ep[eb + gym.episode.MBHEAD + 4];
      if (m < minMass) minMass = m;
      if (m > maxMass) maxMass = m;
      if (st < minStat) minStat = st;
      if (st > maxStat) maxStat = st;
      if (ep[eb + gym.episode.BIO + 32] < 0.5) females++;
      let padSum = 0;
      for (let c = 0; c < 18; c++) padSum += ep[eb + gym.episode.BIO + 36 + c];
      if (padSum > 0.01) dressed++;
      for (let k = 0; k < spec.OBS; k++) {
        if (!Number.isFinite(obsRaw[i * gym.layout.RAW + k])) badObs++;
      }
    }

    // 4. Full Live Runtime (getHumanMusculoRuntime) Boot + 5 Diverse Actors + POSES[pBase].w == actorStandY!
    const rt = getHumanMusculoRuntime(device, null);
    while (!rt.ready && !rt.failed) await new Promise((r) => setTimeout(r, 15));
    if (rt.failed) throw new Error(`musculo runtime boot failed: ${rt.error}`);
    const liveSlots = [];
    for (let i = 0; i < N; i++) {
      const sl = rt.allocActor();
      rt.setActorBio(sl, phenos[i], outfits[i]);
      rt.resetActor(sl, { x: i * 2.0, groundY: 0, z: 0, yaw: 0 });
      liveSlots.push(sl);
    }
    const standSlot = rt.skillSlot('stand');
    for (let f = 0; f < 10; f++) {
      for (let i = 0; i < N; i++) {
        rt.setActorCommand(liveSlots[i], { ticks: 1, task: 5, policySlot: standSlot, speed: 0, floorD: 0, mu: 0.85 });
      }
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      rt.encode(pass);
      pass.end();
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    const livePoses = await readBuf(rt.posesBuffer, N * MUSC_POSE_STRIDE * 4);
    const liveRt = [];
    for (let i = 0; i < N; i++) {
      const pBase = liveSlots[i] * MUSC_POSE_STRIDE * 4;
      liveRt.push({
        pelvisY: livePoses[pBase + 1],
        hdrStandY: livePoses[pBase + 3],
      });
    }

    const actors = [];
    for (let i = 0; i < N; i++) {
      actors.push({
        mb: Array.from(gpuMb.subarray(i * B.MBS, (i + 1) * B.MBS)),
        gymPos: Array.from(gpuState.subarray(i * L.ST + L.S_POS, i * L.ST + L.S_POS + 3)),
        gymQ: Array.from(gpuState.subarray(i * L.ST + L.S_Q, i * L.ST + L.S_Q + L.NJ)),
        gymFootF: gpuOut[i * L.OU + L.O_F] + gpuOut[i * L.OU + L.O_F + 1],
        gymSelfArm: gpuOut[i * L.OU + L.O_SELF_ARM],
        livePos: Array.from(liveState.subarray(i * L.ST + L.S_POS, i * L.ST + L.S_POS + 3)),
        liveQ: Array.from(liveState.subarray(i * L.ST + L.S_Q, i * L.ST + L.S_Q + L.NJ)),
        liveFootF: liveOut[i * L.OU + L.O_F] + liveOut[i * L.OU + L.O_F + 1],
        liveSelfArm: liveOut[i * L.OU + L.O_SELF_ARM],
        liveRt: liveRt[i],
      });
    }
    return {
      errs,
      actors,
      gymDr: {
        obsDim: spec.OBS, minMass, maxMass, minStat, maxStat, females, dressed, badObs,
        advFinite: Number.isFinite(roll.advMean) && Number.isFinite(roll.advStd),
      },
    };
  }, { bios: cpuResults.map((r) => r.bio), q0s: cpuResults.map((r) => r.q0), TICKS, phenos: PROFILES.map((p) => p.pheno), outfits: PROFILES.map((p) => p.outfit) });
} finally {
  await browser.close();
  server.close();
}

let ok = true;
if (gpu.errs.length) {
  ok = false;
  console.error('GPU ERRORS:', gpu.errs);
}
console.log('=== 1. CPU vs GPU musculoMorphBody & 3-Way Physics Parity (15 ticks = 60 substeps) ===');
for (let i = 0; i < PROFILES.length; i++) {
  const c = cpuResults[i], g = gpu.actors[i];
  let maxMbDiff = 0, maxMbIdx = -1;
  for (let k = 0; k < B.MBS; k++) {
    const denom = Math.max(1.0, Math.abs(c.mb[k]));
    const d = Math.abs(c.mb[k] - g.mb[k]) / denom;
    if (d > maxMbDiff) { maxMbDiff = d; maxMbIdx = k; }
  }
  const dPosCG = Math.hypot(c.pos[0] - g.gymPos[0], c.pos[1] - g.gymPos[1], c.pos[2] - g.gymPos[2]);
  const dPosGL = Math.hypot(g.gymPos[0] - g.livePos[0], g.gymPos[1] - g.livePos[1], g.gymPos[2] - g.livePos[2]);
  let maxQCG = 0, maxQGL = 0, jCG = 0, jGL = 0;
  for (let j = 0; j < L.NJ; j++) {
    const dCG = Math.abs(c.q[j] - g.gymQ[j]);
    const dGL = Math.abs(g.gymQ[j] - g.liveQ[j]);
    if (dCG > maxQCG) { maxQCG = dCG; jCG = j; }
    if (dGL > maxQGL) { maxQGL = dGL; jGL = j; }
  }
  const fwC = c.footF / c.weight, fwG = g.gymFootF / c.weight, fwL = g.liveFootF / c.weight;
  const rtStandErr = Math.abs(g.liveRt.hdrStandY - c.standY);
  const pass = maxMbDiff < 1e-4 && dPosCG < 1e-3 && dPosGL < 1e-4 && maxQCG < 1e-2 && maxQGL < 1e-4
    && Math.abs(fwC - fwG) < 0.01 && Math.abs(fwG - fwL) < 1e-3 && fwC > 0.85 && fwC < 1.10
    && rtStandErr < 1e-4 && g.liveRt.pelvisY > 0.75 * c.standY;
  if (!pass) ok = false;
  console.log(
    `${pass ? 'PASS' : 'FAIL'} ${c.name.padEnd(20)} | mass=${(c.weight / 9.80665).toFixed(1).padStart(5)}kg stat=${c.stature.toFixed(3)} armAbd=${(c.armAbd * 180 / Math.PI).toFixed(1).padStart(4)}° | `
    + `MB=${maxMbDiff.toExponential(1)} | pos(C-G)=${(dPosCG * 1000).toFixed(2)}mm pos(G-L)=${(dPosGL * 1000).toFixed(3)}mm | `
    + `q(C-G)=${maxQCG.toFixed(4)} q(G-L)=${maxQGL.toFixed(5)} | F/W=${fwC.toFixed(2)}/${fwG.toFixed(2)}/${fwL.toFixed(2)} | `
    + `liveRT standY=${g.liveRt.hdrStandY.toFixed(4)} (err=${rtStandErr.toExponential(1)}) pelvY=${g.liveRt.pelvisY.toFixed(3)}`,
  );
}

const dr = gpu.gymDr;
const drPass = dr.obsDim === 406 && dr.badObs === 0 && dr.advFinite && dr.females > 30 && dr.females < 98 && dr.dressed > 70 && dr.minMass < 45 && dr.maxMass > 80 && dr.minStat < 0.80 && dr.maxStat > 1.03;
if (!drPass) ok = false;
console.log('=== 2. GPU Gym Morph-DR Smoke Test (128 bodies, morphFrac=1.0, OBS=406) ===');
console.log(`${drPass ? 'PASS' : 'FAIL'} obs=${dr.obsDim} mass=[${dr.minMass.toFixed(1)}..${dr.maxMass.toFixed(1)}]kg stat=[${dr.minStat.toFixed(3)}..${dr.maxStat.toFixed(3)}] female=${dr.females}/128 dressed=${dr.dressed}/128 badObs=${dr.badObs} advOk=${dr.advFinite}`);

if (!ok) process.exit(1);
console.log('ALL MULTI-GENOME PARITY & MORPH-DR CHECKS PASSED!');
