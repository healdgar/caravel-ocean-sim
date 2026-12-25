// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The motor-learning gym for the musculoskeletal human body, on the GPU. `count` bodies of js/human-body-gpu.js act
// under the motor policy (js/human-policy.js): it chooses target poses, the physics pass's pose teacher fires the
// muscles. A whole rollout (policy, physics, scoring, episode restarts, next observation) and the PPO learner run as
// compute passes; JavaScript reads back only per-update summaries. Same structure as js/biped-gym-gpu.js.
import { createHumanBodyGpu } from './human-body-gpu.js';
import { humanGymWgsl } from './wgsl/human-gym.js';
import { humanBodyMorphWgsl } from './wgsl/human-body-morph.js';

export function createHumanGymGpu(device, model, spec, { count, horizon, minibatch, statBodies = 1024, solverPasses = 4, poses = null, kinRefs = null, kinRefWeight = 0, metabScale = 1.0, garmentOutfits = null }) {
  const W = humanGymWgsl(model, spec, { kinRefs, kinRefWeight, metabScale, garmentOutfits });
  const N = count, T = horizon, B = minibatch, G = W.G, L = W.L, E = W.E;
  const OBSSTAT_STRIDE = G.OBS_STATE * 2;
  const statN = Math.min(N, statBodies);
  // The gym solves contacts in fewer active-set passes than the game's 12: task outcomes are unchanged down to 3
  // (scripts/render-biped-develop.mjs --max-iter), and physics time falls by 40%.
  const phys = createHumanBodyGpu(device, model, N, { maxIter: solverPasses });
  const SU = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC, MR = GPUBufferUsage.MAP_READ;
  const mk = (floats, usage) => device.createBuffer({ size: floats * 4, usage });
  const SUM = N * 2 + N * E.STAT_STRIDE + statN * OBSSTAT_STRIDE;
  const buf = {
    gp: device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | CD }),
    tp: device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | CD }),
    mp: device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | CD }),
    P: mk(G.P_TOTAL, SU | CD | CS),
    obsRaw: mk(N * G.RAW, SU | CD | CS),
    obs: mk(T * N * G.OBS, SU | CS),
    acts: mk(T * N * G.ACT, SU | CS),
    logpVal: mk((T + 1) * N * 2, SU | CS),
    fa: mk(N * 2 * G.ACT, SU | CS | CD),   // per body: filtered action, then the tick before's
    // Human pose library for the pose task (stride W.POSE_STRIDE: joint angles, pelvis quaternion, poses left in its clip).
    poses: mk(poses ? poses.length : W.POSE_STRIDE, SU | CD),
    ep: mk(N * E.STRIDE, SU | CS | CD),
    rew: mk(T * N * E.REW_STRIDE, SU | CS),
    stats: mk(N * E.STAT_STRIDE, SU | CS | CD),
    obsStat: mk(statN * OBSSTAT_STRIDE, SU | CS),
    advRet: mk(T * N * 2, SU | CD | CS),
    advSum: mk(N * 2, SU | CS),
    perm: mk(T * N, SU | CD),
    scr: mk(G.ROWS * B, SU | CS),
    adam: mk(G.TRAIN * 3, SU | CS | CD),
    readSum: device.createBuffer({ size: SUM * 4, usage: MR | CD }),
    readP: device.createBuffer({ size: G.P_TOTAL * 4, usage: MR | CD }),
    readStat: device.createBuffer({ size: 2 * B * 4, usage: MR | CD }),
  };
  const pipe = (code, entryPoint) => device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint } });
  const bindOf = (pl, list) => device.createBindGroup({ layout: pl.getBindGroupLayout(0), entries: list.map((b, i) => ({ binding: i, resource: { buffer: b } })) });
  const pPolicy = pipe(W.policy, 'act'), pBack = pipe(W.backward, 'backward'), pApply = pipe(W.apply, 'apply');
  const taskModule = device.createShaderModule({ code: W.task });
  const pScore = device.createComputePipeline({ layout: 'auto', compute: { module: taskModule, entryPoint: 'score' } });
  const pRestart = device.createComputePipeline({ layout: 'auto', compute: { module: taskModule, entryPoint: 'restart' } });
  const pObserve = pipe(W.observe, 'observe'), pGae = pipe(W.gae, 'gae');
  const pMorph = pipe(humanBodyMorphWgsl(model, { epStride: E.STRIDE, epBioOff: E.BIO, epMbHeadOff: E.MBHEAD, epMbObsOff: E.MBOBS }), 'musculoMorphBody');
  const pRefresh = device.createComputePipeline({ layout: 'auto', compute: { module: phys.module, entryPoint: 'refresh' } });
  const C = phys.buffers.control, S = phys.buffers.state, O = phys.buffers.out;
  const bPolicy = bindOf(pPolicy, [buf.gp, buf.P, buf.obsRaw, buf.obs, buf.acts, buf.logpVal, buf.fa, C]);
  const bBack = bindOf(pBack, [buf.gp, buf.P, buf.obs, buf.acts, buf.logpVal, buf.advRet, buf.perm, buf.scr]);
  const bApply = bindOf(pApply, [buf.gp, buf.P, buf.adam, buf.scr]);
  const taskList = [buf.tp, buf.P, O, buf.fa, buf.poses, buf.ep, S, buf.rew, buf.stats];
  const bScore = bindOf(pScore, taskList);
  // The restart entry point uses fewer bindings than score; bind only what its layout asks for.
  const bRestart = device.createBindGroup({
    layout: pRestart.getBindGroupLayout(0),
    entries: [[0, buf.tp], [3, buf.fa], [4, buf.poses], [5, buf.ep], [6, S]].map(([binding, b]) => ({ binding, resource: { buffer: b } })),
  });
  const bObserve = bindOf(pObserve, [buf.tp, O, buf.ep, buf.obsRaw, C, buf.obsStat]);
  const bGae = bindOf(pGae, [buf.tp, buf.rew, buf.logpVal, buf.advRet, buf.advSum]);
  const bMorph = bindOf(pMorph, [buf.mp, phys.buffers.model, buf.ep, S, phys.buffers.mb]);
  device.queue.writeBuffer(buf.mp, 0, new Uint32Array([N, 0, 0, 0]));
  const bRefresh = device.createBindGroup({
    layout: pRefresh.getBindGroupLayout(0),
    // The refresh entry point never touches the articulated-inertia scratch (binding 5).
    entries: [[0, phys.buffers.params], [1, phys.buffers.model], [2, S], [3, C], [4, O], [6, phys.buffers.xb], [7, phys.buffers.mb]].map(([binding, b]) => ({ binding, resource: { buffer: b } })),
  });

  const nPoses = poses ? Math.floor(poses.length / W.POSE_STRIDE) : 0;
  if (poses) device.queue.writeBuffer(buf.poses, 0, poses);
  const gpData = new ArrayBuffer(80), gpU = new Uint32Array(gpData), gpF = new Float32Array(gpData);
  const tpData = new ArrayBuffer(112), tpU = new Uint32Array(tpData), tpF = new Float32Array(tpData);
  const hyper = { lrA: 3e-4, lrC: 1e-3, clipEps: 0.2, entCoef: 0.0005, minLs: Math.log(0.05), maxLs: Math.log(0.6), gamma: 0.99, lambda: 0.95, rewardScale: 0.1 };
  // poseLimit: how many of the lowest start poses the pose task draws from (0 = all).
  const task = { cdf: new Float32Array(8).fill(1), levels: new Float32Array(8), poseLimit: 0, taskMode: 0, morphFrac: 0 };
  let seed = 0x1234567, adamStep = 0, advMean = 0, advInv = 1;
  const setGp = (o) => {
    gpU[0] = N; gpU[1] = o.tick ?? 0; gpU[2] = seed; gpU[3] = o.mode ?? 0;
    gpU[4] = o.mbStart ?? 0; gpU[5] = B; gpU[6] = T; gpU[7] = o.adamOn ?? 1;
    gpF[8] = hyper.lrA; gpF[9] = hyper.lrC; gpF[10] = 1 - 0.9 ** Math.max(1, adamStep); gpF[11] = 1 - 0.999 ** Math.max(1, adamStep);
    gpF[12] = hyper.clipEps; gpF[13] = hyper.entCoef; gpF[14] = hyper.minLs; gpF[15] = hyper.maxLs;
    gpF[16] = advMean; gpF[17] = advInv;
    device.queue.writeBuffer(buf.gp, 0, gpData);
  };
  const setTp = (tick) => {
    tpU[0] = N; tpU[1] = tick; tpU[2] = seed; tpU[3] = T;
    tpF[4] = hyper.rewardScale; tpF[5] = statN; tpF[6] = hyper.gamma; tpF[7] = hyper.lambda;
    tpU[8] = nPoses; tpU[9] = Math.min(nPoses, task.poseLimit || nPoses); tpU[10] = task.taskMode ?? 0; tpF[11] = task.morphFrac ?? 0;
    tpF.set(task.cdf, 12); tpF.set(task.levels, 20);
    device.queue.writeBuffer(buf.tp, 0, tpData);
  };
  const run = (enc, pl, bg, n) => { const p = enc.beginComputePass(); p.setPipeline(pl); p.setBindGroup(0, bg); p.dispatchWorkgroups(Math.ceil(n / 64)); p.end(); };
  const runMorph = (enc) => { const p = enc.beginComputePass(); p.setPipeline(pMorph); p.setBindGroup(0, bMorph); p.dispatchWorkgroups(N); p.end(); };
  const readInto = async (src, dst, floats, into, srcOff = 0) => {
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(src, srcOff * 4, dst, 0, floats * 4);
    device.queue.submit([enc.finish()]);
    await dst.mapAsync(GPUMapMode.READ, 0, floats * 4);
    into.set(new Float32Array(dst.getMappedRange(0, floats * 4)));
    dst.unmap();
    return into;
  };
  const params = new Float32Array(G.P_TOTAL), stat = new Float32Array(2 * B), sums = new Float32Array(SUM);
  const zeroStats = new Float32Array(N * E.STAT_STRIDE);

  return {
    N, T, B, statN, phys, buffers: buf, hyper, task, params, layout: G, physLayout: L, episode: E, obsStatStride: OBSSTAT_STRIDE,
    setSeed(s) { seed = s >>> 0; },
    writeParams(p) { params.set(p); device.queue.writeBuffer(buf.P, 0, params); },
    writeParamRange(offset, data) { params.set(data, offset); device.queue.writeBuffer(buf.P, offset * 4, data); },
    async readParams() { return readInto(buf.P, buf.readP, G.P_TOTAL, params); },
    resetAdam() { device.queue.writeBuffer(buf.adam, 0, new Float32Array(G.TRAIN * 3)); adamStep = 0; },
    /** Start every body on a new episode and publish its first observation. */
    restartAll() {
      device.queue.writeBuffer(buf.ep, 0, new Float32Array(N * E.STRIDE));
      device.queue.writeBuffer(buf.stats, 0, zeroStats);
      const c0 = new Float32Array(N * L.CT);
      for (let i = 0; i < N; i++) { c0[i * L.CT + L.C_GRAV + 1] = -9.80665; c0[i * L.CT + L.C_MU] = 0.85; c0[i * L.CT + L.C_MODE] = 1; c0[i * L.CT + L.C_STIFF] = 1; for (let j = 0; j < L.NJ; j++) c0[i * L.CT + L.C_EXC + j] = model.anatomicalPose[j]; }
      phys.writeControl(c0);
      setTp(1);
      const enc = device.createCommandEncoder();
      run(enc, pRestart, bRestart, N); runMorph(enc); run(enc, pRefresh, bRefresh, N); run(enc, pObserve, bObserve, N);
      device.queue.submit([enc.finish()]);
    },
    /**
     * One whole rollout of T control ticks for every body, queued without waiting, then values, advantages and
     * the per-update summaries. mode 0 samples actions, mode 2 uses the mean action.
     * Returns { advMean, advStd, stats (N x tasks x 6), obsStat (statN x 2*OBS_GOAL) } as views into one read-back.
     */
    async rollout(mode = 0) {
      for (let t = 0; t < T; t++) {
        setGp({ tick: t, mode }); setTp(t);
        const enc = device.createCommandEncoder();
        run(enc, pPolicy, bPolicy, N);
        phys.encodeStep(enc);
        run(enc, pScore, bScore, N);
        runMorph(enc);
        run(enc, pRefresh, bRefresh, N);
        run(enc, pObserve, bObserve, N);
        device.queue.submit([enc.finish()]);
      }
      setGp({ tick: T, mode: 1 }); setTp(T);
      const enc = device.createCommandEncoder();
      run(enc, pPolicy, bPolicy, N);
      run(enc, pGae, bGae, N);
      enc.copyBufferToBuffer(buf.advSum, 0, buf.readSum, 0, N * 2 * 4);
      enc.copyBufferToBuffer(buf.stats, 0, buf.readSum, N * 2 * 4, N * E.STAT_STRIDE * 4);
      enc.copyBufferToBuffer(buf.obsStat, 0, buf.readSum, (N * 2 + N * E.STAT_STRIDE) * 4, statN * OBSSTAT_STRIDE * 4);
      device.queue.submit([enc.finish()]);
      device.queue.writeBuffer(buf.stats, 0, zeroStats);
      await buf.readSum.mapAsync(GPUMapMode.READ);
      sums.set(new Float32Array(buf.readSum.getMappedRange()));
      buf.readSum.unmap();
      let a = 0, q = 0;
      for (let i = 0; i < N; i++) { a += sums[i * 2]; q += sums[i * 2 + 1]; }
      advMean = a / (T * N);
      const sd = Math.sqrt(Math.max(1e-8, q / (T * N) - advMean * advMean));
      advInv = 1 / (sd + 1e-8);
      return { advMean, advStd: sd, stats: sums.subarray(N * 2, N * 2 + N * E.STAT_STRIDE), obsStat: sums.subarray(N * 2 + N * E.STAT_STRIDE) };
    },
    /** One PPO minibatch step over samples perm[mbStart .. mbStart + B). Returns { kl, clipFrac } when asked. */
    async learn(mbStart, wantStats = false, adamOn = true) {
      if (adamOn) adamStep++;
      setGp({ mbStart, adamOn: adamOn ? 1 : 0 });
      const enc = device.createCommandEncoder();
      run(enc, pBack, bBack, B);
      run(enc, pApply, bApply, G.TRAIN);
      device.queue.submit([enc.finish()]);
      if (!wantStats) return null;
      await readInto(buf.scr, buf.readStat, 2 * B, stat, G.R_KL * B);
      let kl = 0, clip = 0;
      for (let i = 0; i < B; i++) { kl += stat[i]; clip += stat[B + i]; }
      return { kl: kl / B, clipFrac: clip / B };
    },
    /** Milliseconds per dispatch of each pass, each timed alone over `reps` dispatches (diagnostics). */
    async profile(reps = 16) {
      const time = async (fn) => {
        await device.queue.onSubmittedWorkDone();
        const t = performance.now();
        for (let r = 0; r < reps; r++) { setGp({ tick: r % T }); setTp(r % T); const enc = device.createCommandEncoder(); fn(enc); device.queue.submit([enc.finish()]); }
        await device.queue.onSubmittedWorkDone();
        return (performance.now() - t) / reps;
      };
      return {
        policy: await time((e) => run(e, pPolicy, bPolicy, N)),
        physics: await time((e) => phys.encodeStep(e)),
        score: await time((e) => run(e, pScore, bScore, N)),
        refresh: await time((e) => run(e, pRefresh, bRefresh, N)),
        observe: await time((e) => run(e, pObserve, bObserve, N)),
        backward: await time((e) => run(e, pBack, bBack, B)),
        apply: await time((e) => { gpU[7] = 0; device.queue.writeBuffer(buf.gp, 0, gpData); run(e, pApply, bApply, G.TRAIN); }),
      };
    },
    setAdvNorm(mean, inv) { advMean = mean; advInv = inv; },
    writeAdvRet(data) { device.queue.writeBuffer(buf.advRet, 0, data); },
    writePerm(data) { device.queue.writeBuffer(buf.perm, 0, data); },
    async readGrad() { return this.readBuffer('adam', G.TRAIN, 2 * G.TRAIN); },
    /** Read a storage buffer back (checks and diagnostics only). */
    async readBuffer(name, floats, offset = 0) {
      const src = buf[name] ?? phys.buffers[name];
      const dst = device.createBuffer({ size: floats * 4, usage: MR | CD });
      const r = await readInto(src, dst, floats, new Float32Array(floats), offset);
      dst.destroy();
      return r;
    },
    async sync() { await device.queue.onSubmittedWorkDone(); },
  };
}
