// Browser-side training loop of the developmental motor curriculum for the musculoskeletal body, run in a headless
// page by scripts/train-human.mjs. Everything per body and per tick is a GPU pass (js/human-gym-gpu.js):
// physics, policy, scoring, episode restarts and the learner. This loop only steers: task mix, difficulty
// levels, learning rate, the observation normaliser and checkpoints, from one summary read-back an update.
import { requestBipedPhysicsDevice } from '../js/biped-physics-gpu.js';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { createMuscleTeacher } from '../js/human-muscle-teacher.js';
import { humanPolicySpec, expandHumanPolicyObs, HUMAN_NUM_TASKS as DEV_NUM_TASKS, HUMAN_TASK_NAMES as DEV_TASK_NAMES } from '../js/human-policy.js';
import { humanGymLayout, HUMAN_GYM_MODES } from '../js/wgsl/human-gym.js';
import { createHumanGymGpu } from '../js/human-gym-gpu.js';
import { packHumanPoseLibrary, packHumanGetupLibrary } from '../js/human-pose-library.js';

function makeRng(seed) {
  let a = seed >>> 0;
  const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let spare = null;
  const randn = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u < 1e-12) u = rand();
    const v = rand(), m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(6.283185307 * v);
    return m * Math.cos(6.283185307 * v);
  };
  return { rand, randn };
}
const b64 = (f32) => { const u = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };

export async function runHumanGym(cfg) {
  const N = cfg.bodies, T = cfg.horizon, B = cfg.minibatch, EPOCHS = cfg.epochs;
  const TARGET_KL = cfg.targetKl ?? (cfg.directMuscle ? 0.045 : 0.016);
  const device = await requestBipedPhysicsDevice();
  const gpuErrors = [];
  device.addEventListener('uncapturederror', (e) => { if (gpuErrors.length < 5) gpuErrors.push(String(e.error.message).slice(0, 800)); });
  const model = calibrateHumanBody(buildHumanBody(await (await fetch('/assets/crew/human-body/body-male.json')).json()));
  createMuscleTeacher(model); // installs the pose teacher's joint gains (used for TEACH_CAP normalization; skipped in physics when directMuscle=true)
  const spec = humanPolicySpec(model, { directMuscle: !!cfg.directMuscle });
  // Human pose library (scripts/build-human-pose-library.mjs), with how many later poses each clip still holds.
  let poses = null, poseLib = null;
  const isStandupMocap = (cfg.taskMode ?? 0) === HUMAN_GYM_MODES.standup_mocap;
  if (cfg.taskWeights[DEV_TASK_NAMES.indexOf('pose')] > 0 || isStandupMocap) {
    const meta = await (await fetch('/assets/mocap/human-pose-library.json')).json();
    const raw = new Float32Array(await (await fetch('/assets/mocap/human-pose-library.bin')).arrayBuffer());
    poseLib = isStandupMocap
      ? packHumanGetupLibrary(meta, raw, model, { coreOnly: !!cfg.getupCore, floorOnly: !!cfg.getupFloor, hkOnly: !!cfg.getupHk, riseOnly: !!cfg.getupRise, tripodOnly: !!cfg.getupTripod, tripodFloorOnly: !!cfg.getupTripodFloor, trials: cfg.getupTrials ?? null })
      : packHumanPoseLibrary(meta, raw, spec.NJ, { subjects: cfg.poseSubjects });
    poses = poseLib.data;
  }
  let kinRefs = null;
  if (cfg.kinRefWeight > 0) {
    kinRefs = await (await fetch('/assets/crew/human-body/kinematic-refs.json')).json();
  }
  let garmentOutfits = null;
  try {
    const padsRes = await fetch('/assets/crew/human-body/garment-pads.json');
    if (padsRes.ok) garmentOutfits = (await padsRes.json())?.outfits ?? null;
  } catch { /* fallback to bare */ }
  const gym = createHumanGymGpu(device, model, spec, { count: N, horizon: T, minibatch: B, solverPasses: cfg.solverPasses, poses, kinRefs, kinRefWeight: cfg.kinRefWeight ?? 0, metabScale: cfg.metabScale ?? 1.0, garmentOutfits });
  const G = gym.layout, E = { STAT_FIELDS: gym.episode.STAT_FIELDS, STAT_STRIDE: gym.episode.STAT_STRIDE, OBSSTAT_STRIDE: gym.obsStatStride };
  const OBS = spec.OBS, H1 = spec.H1, H2 = spec.H2, ACT = spec.ACT, DEV_OBS_GOAL = spec.OBS_STATE;
  const DEV_OFF_MEAN = spec.P_MEAN, DEV_OFF_INVSTD = spec.P_INVSTD, DEV_OFF_W1 = spec.P_W1, DEV_OFF_W2 = spec.P_W2, DEV_OFF_W3 = spec.P_W3;
  const DEV_OBS_MIRROR_IDX = spec.obsMirror, DEV_OBS_MIRROR_SIGN = spec.obsSign;
  gym.hyper.lrA = cfg.lr; gym.hyper.lrC = Math.max(3 * cfg.lr, 5e-4);
  gym.hyper.entCoef = cfg.entCoef; gym.hyper.maxLs = Math.log(cfg.maxStd);
  if (cfg.gamma > 0 && cfg.gamma < 1) gym.hyper.gamma = cfg.gamma;
  const rng = makeRng(cfg.seed);

  const P = new Float32Array(G.P_TOTAL);
  const obsMean = new Float64Array(OBS), obsVar = new Float64Array(OBS).fill(1);
  let obsCount = 1, updBase = 0, badCritic = 0;
  const levels = new Float64Array(DEV_NUM_TASKS);
  if (cfg.resume) {
    const rawP = unb64(cfg.resume.params);
    if (rawP.length === G.P_TOTAL) {
      P.set(rawP);
      obsMean.set(cfg.resume.obsMean); obsVar.set(cfg.resume.obsVar);
    } else {
      const candidates = [
        humanPolicySpec(model, { directMuscle: !!cfg.directMuscle, withSensors: true, withMorph: false }),
        humanPolicySpec(model, { directMuscle: !!cfg.directMuscle, withSensors: false, withMorph: false }),
      ];
      let matched = null;
      for (const oldSpec of candidates) {
        const oldG = humanGymLayout(model, oldSpec);
        if (rawP.length === oldG.P_TOTAL) { matched = { oldSpec, oldG }; break; }
      }
      if (!matched) throw new Error(`checkpoint params length ${rawP.length} != ${G.P_TOTAL} (or pre-morph/pre-sensor layouts)`);
      const { oldSpec, oldG } = matched;
      console.log(`expanding checkpoint OBS ${oldSpec.OBS} -> ${OBS} (lossless zero-padding for Sensory/Morphology Bus)`);
      P.set(expandHumanPolicyObs(rawP.subarray(0, oldSpec.WEIGHTS), oldSpec, spec), 0);
      P.set(rawP.subarray(oldG.P_LOGSTD, oldG.P_LOGSTD + ACT), G.P_LOGSTD);
      for (let j = 0; j < H1; j++) {
        P.set(rawP.subarray(oldG.P_VW1 + j * oldSpec.OBS, oldG.P_VW1 + (j + 1) * oldSpec.OBS), G.P_VW1 + j * OBS);
      }
      P.set(rawP.subarray(oldG.P_VB1), G.P_VB1);
      obsMean.set(cfg.resume.obsMean.slice(0, Math.min(OBS, cfg.resume.obsMean.length)));
      obsVar.set(cfg.resume.obsVar.slice(0, Math.min(OBS, cfg.resume.obsVar.length)));
    }
    obsCount = cfg.resume.obsCount;
    levels.set(cfg.resume.levels); updBase = cfg.resume.updates;
    // Carry on at the step size the run had settled to (a restart at the default was three times larger and shook
    // loose what had been learned: standing fell from 55% to 0% across one restart), halved while the optimiser's
    // running averages rebuild.
    if (cfg.resume.lr > 0) { gym.hyper.lrA = 0.5 * cfg.resume.lr; gym.hyper.lrC = Math.max(3 * gym.hyper.lrA, 5e-4); }
    else { gym.hyper.lrA = Math.min(cfg.lr, 5e-5); }
    if (cfg.resetStd > 0) for (let k = 0; k < ACT; k++) P[G.P_LOGSTD + k] = Math.log(cfg.resetStd);
    // A checkpoint whose value network has gone non-finite (one bad return once poisoned it) gets a fresh value
    // network; the policy itself must be finite.
    let badActor = 0;
    for (let i = 0; i < G.P_VW1; i++) if (!Number.isFinite(P[i])) badActor++;
    for (let i = G.P_VW1; i < G.P_TOTAL; i++) if (!Number.isFinite(P[i])) badCritic++;
    if (badActor) throw new Error(`checkpoint policy has ${badActor} non-finite weights`);
    if (badCritic) {
      console.error(`checkpoint value network had ${badCritic} non-finite weights: re-initialised`);
      const fill = (off, rows, cols, scale) => { const s = scale / Math.sqrt(cols); for (let i = 0; i < rows * cols; i++) P[off + i] = rng.randn() * s; };
      for (let i = G.P_VW1; i < G.P_TOTAL; i++) P[i] = 0;
      fill(G.P_VW1, H1, OBS, 1.0); fill(G.P_VW2, H2, H1, 1.0); fill(G.P_VW3, 1, H2, 0.2);
    }
  } else {
    const fill = (off, rows, cols, scale) => { const s = scale / Math.sqrt(cols); for (let i = 0; i < rows * cols; i++) P[off + i] = rng.randn() * s; };
    for (let i = 0; i < OBS; i++) { P[DEV_OFF_MEAN + i] = 0; P[DEV_OFF_INVSTD + i] = 1; }
    fill(DEV_OFF_W1, H1, OBS, 1.0); fill(DEV_OFF_W2, H2, H1, 1.0); fill(DEV_OFF_W3, ACT, H2, 0.02);
    if (cfg.directMuscle) for (let k = 0; k < ACT; k++) P[spec.P_B3 + k] = -0.7;
    for (let k = 0; k < ACT; k++) P[G.P_LOGSTD + k] = Math.log(cfg.initStd);
    fill(G.P_VW1, H1, OBS, 1.0); fill(G.P_VW2, H2, H1, 1.0); fill(G.P_VW3, 1, H2, 0.2);
  }
  if (cfg.levels) for (let k = 0; k < DEV_NUM_TASKS; k++) if (cfg.levels[k] != null) levels[k] = cfg.levels[k];
  gym.writeParams(P);
  gym.resetAdam();
  { let s = 0; for (let k = 0; k < DEV_NUM_TASKS; k++) s += cfg.taskWeights[k]; let c = 0; for (let k = 0; k < DEV_NUM_TASKS; k++) { c += cfg.taskWeights[k] / s; gym.task.cdf[k] = c; } gym.task.cdf[DEV_NUM_TASKS] = 2; }
  // Pose task: the first half of its level raises the pelvis-height ceiling of the start poses from the floor
  // (0.30 m) to everything; the second half lengthens the gap to the goal (the shader's part).
  const poseCeiling = (level) => (level >= 0.5 ? Infinity : 0.30 + 1.6 * level);
  const pushLevels = () => {
    for (let k = 0; k < DEV_NUM_TASKS; k++) gym.task.levels[k] = levels[k];
    if (poseLib) {
      if (isStandupMocap) {
        gym.task.poseLimit = poseLib.nStarts;
      } else {
        const c = poseCeiling(levels[DEV_TASK_NAMES.indexOf('pose')]), h = poseLib.heights;
        let lo = 0, hi = h.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (h[m] <= c) lo = m + 1; else hi = m; }
        gym.task.poseLimit = Math.max(Math.min(64, h.length), lo);
      }
    }
  };
  gym.task.taskMode = cfg.taskMode ?? 0;
  gym.task.morphFrac = cfg.morphDr ? (cfg.morphRamp <= 0 ? 1 : Math.max(0, Math.min(1, cfg.morphStart ?? 0))) : 0;
  pushLevels();
  gym.setSeed((cfg.seed * 2654435761) >>> 0);
  gym.restartAll();

  if (cfg.profile) {
    for (let k = 0; k < 6; k++) await gym.rollout(cfg.evalOnly ? 2 : 0);
    return { profile: await gym.profile(), steps: 0, seconds: 0 };
  }
  const perm = new Uint32Array(T * N);
  for (let i = 0; i < T * N; i++) perm[i] = i;
  const acc = new Float64Array(DEV_NUM_TASKS * E.STAT_FIELDS);
  const succEma = new Float64Array(DEV_NUM_TASKS).fill(-1);
  const lastLevelUpd = new Int32Array(DEV_NUM_TASKS).fill(-999);
  const bSum = new Float64Array(DEV_OBS_GOAL), bSq = new Float64Array(DEV_OBS_GOAL);
  const norm = new Float32Array(OBS * 2);
  const t0 = performance.now();
  let lastKl = 0, steps = 0, rollMs = 0, learnMs = 0, advStd = 0;
  for (let upd = 1; upd <= cfg.updates; upd++) {
    if (cfg.morphDr) {
      const mStart = Math.max(0, Math.min(1, cfg.morphStart ?? 0));
      const ramp = cfg.morphRamp ?? 150;
      gym.task.morphFrac = ramp <= 0 ? 1 : Math.min(1, mStart + (1 - mStart) * ((upd - 1) / ramp));
    }
    const tr = performance.now();
    gym.setSeed((cfg.seed * 2654435761 + (updBase + upd) * 40503) >>> 0);
    const sum = await gym.rollout(cfg.evalOnly ? 2 : 0);
    steps += T * N; advStd = sum.advStd;
    for (let i = 0; i < N; i++) { const o = i * E.STAT_STRIDE; for (let k = 0; k < DEV_NUM_TASKS * E.STAT_FIELDS; k++) acc[k] += sum.stats[o + k]; }
    // Running observation normaliser (body state only; goal, speed and task inputs stay raw), kept left/right symmetric.
    // Freeze during --eval and once 5M samples (or a BC-distilled normalizer) are locked so a hard curriculum step
    // or brief dip can never poison input scaling into a death spiral.
    let normDirty = false;
    const normFrozen = cfg.evalOnly || obsCount >= 5e6 || (cfg.resume && obsCount >= 1e6);
    if (!normFrozen) {
      bSum.fill(0); bSq.fill(0);
      for (let i = 0; i < gym.statN; i++) { const o = i * E.OBSSTAT_STRIDE; for (let k = 0; k < DEV_OBS_GOAL; k++) { bSum[k] += sum.obsStat[o + k]; bSq[k] += sum.obsStat[o + DEV_OBS_GOAL + k]; } }
      const nB = gym.statN * T, tot = obsCount + nB, oc = obsCount;
      for (let k = 0; k < DEV_OBS_GOAL; k++) {
        const bm = bSum[k] / nB, bv = Math.max(0, bSq[k] / nB - bm * bm), d = bm - obsMean[k];
        obsVar[k] = (obsVar[k] * oc + bv * nB + d * d * (oc * nB / tot)) / tot;
        obsMean[k] += d * (nB / tot);
      }
      obsCount = tot;
      for (let k = 0; k < DEV_OBS_GOAL; k++) {
        const mi = DEV_OBS_MIRROR_IDX[k], ms = DEV_OBS_MIRROR_SIGN[k];
        if (mi === k && ms < 0) obsMean[k] = 0;
        else if (mi > k) { const am = 0.5 * (obsMean[k] + ms * obsMean[mi]), av = 0.5 * (obsVar[k] + obsVar[mi]); obsMean[k] = am; obsMean[mi] = ms * am; obsVar[k] = av; obsVar[mi] = av; }
      }
      for (let k = 0; k < OBS; k++) { norm[k] = k < DEV_OBS_GOAL ? obsMean[k] : 0; norm[OBS + k] = k < DEV_OBS_GOAL ? 1 / Math.sqrt(obsVar[k] + 1e-4) : 1; }
      normDirty = true;
    }
    const tl = performance.now();
    rollMs += tl - tr;
    // --std-to: the ceiling on exploration noise comes down steadily to that value over --std-over updates, so that
    // by the end the policy's own actions do the work (stand-up passed 90% with noise 0.31 and 0% without it).
    if (cfg.stdTo > 0) gym.hyper.maxLs = Math.log(cfg.maxStd + (cfg.stdTo - cfg.maxStd) * Math.min(1, upd / cfg.stdOver));
    let stop = false;
    // After a fresh value network (repaired checkpoint or BC-distilled muscle init) the policy holds still while the critic learns V(s).
    const heldLr = gym.hyper.lrA, hold = (badCritic > 0 && upd <= 10) || (cfg.criticWarmup > 0 && upd <= cfg.criticWarmup);
    if (hold) gym.hyper.lrA = 0;
    for (let e = 0; e < EPOCHS && !stop && !cfg.evalOnly; e++) {   // --eval: mean actions, nothing learned
      for (let i = T * N - 1; i > 0; i--) { const j = Math.floor(rng.rand() * (i + 1)); const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp; }
      gym.writePerm(perm);
      const nMb = Math.floor(T * N / B);
      for (let mb = 0; mb < nMb; mb++) {
        const st = await gym.learn(mb * B, mb === nMb - 1);
        if (st && !hold) {
          lastKl = st.kl;
          if (lastKl > TARGET_KL * 2.0) { gym.hyper.lrA = Math.max(5e-6, gym.hyper.lrA * 0.7); stop = true; }
          else if (lastKl < TARGET_KL * 0.5) gym.hyper.lrA = Math.min(cfg.lrMax, gym.hyper.lrA * 1.08);
          gym.hyper.lrC = Math.max(3 * gym.hyper.lrA, 5e-4);
        }
      }
    }
    // The normaliser moves only after the learner has used this rollout's stored observations.
    if (hold) gym.hyper.lrA = heldLr;
    if (normDirty) gym.writeParamRange(0, norm);
    learnMs += performance.now() - tl;

    const report = upd % cfg.reportEvery === 0 || upd === cfg.updates;
    const save = !cfg.evalOnly && (upd % cfg.saveEvery === 0 || upd === cfg.updates);
    const tasks = {};
    if (report) {
      for (let k = 0; k < DEV_NUM_TASKS; k++) {
        const o = k * E.STAT_FIELDS, n = acc[o];
        if (n < 1) continue;
        const s = acc[o + 1] / n;
        const meanLen = acc[o + 4] / n;
        const cool = Math.max(cfg.reportEvery, Math.ceil(meanLen / Math.max(1, T)) + cfg.reportEvery);
        // After a level change, wait one full episode flush before seeding fresh EMA so stale old-level episodes never double-advance the curriculum.
        if (upd - lastLevelUpd[k] >= Math.ceil(meanLen / Math.max(1, T))) {
          succEma[k] = succEma[k] < 0 ? s : 0.5 * succEma[k] + 0.5 * s;
        }
        const warmupUpd = cfg.resume ? 12 : 30;
        if (upd < warmupUpd || upd - lastLevelUpd[k] < cool || succEma[k] < 0) { /* wait for fresh episodes at current level */ }
        else if (s > 0.72 && succEma[k] > 0.72) {
          levels[k] = Math.min(1, levels[k] + (s > 0.88 && succEma[k] > 0.85 ? 0.05 : 0.04));
          succEma[k] = -1; lastLevelUpd[k] = upd;
        } else if (s < 0.36 && succEma[k] < 0.38) {
          levels[k] = Math.max(DEV_TASK_NAMES[k] === 'pose' ? (cfg.levelMin ?? 0) : 0, levels[k] - 0.02);
          succEma[k] = -1; lastLevelUpd[k] = upd;
        }
        tasks[DEV_TASK_NAMES[k]] = { n, success: s, metric: acc[o + 2] / n, ret: acc[o + 3] / n, len: acc[o + 4] / n, fell: acc[o + 5] / n, level: levels[k] };
      }
      acc.fill(0);
      gym.task.taskMode = cfg.taskMode ?? 0;
  pushLevels();
    }
    if (report || save) { await gym.readParams(); P.set(gym.params); }
    if (report) {
      let ls = 0; for (let k = 0; k < ACT; k++) ls += P[G.P_LOGSTD + k];
      const el = (performance.now() - t0) / 1000;
      await window.devReport({ upd: updBase + upd, of: updBase + cfg.updates, sec: el, stepsPerSec: steps / el, kl: lastKl, lr: gym.hyper.lrA, std: Math.exp(ls / ACT), advStd, rollMs: rollMs / upd, learnMs: learnMs / upd, morphFrac: gym.task.morphFrac, tasks, gpuErrors: gpuErrors.splice(0) });
    }
    if (save) await window.devCheckpoint({ params: b64(P), obsMean: Array.from(obsMean), obsVar: Array.from(obsVar), obsCount, levels: Array.from(levels), updates: updBase + upd, lr: gym.hyper.lrA });
  }
  return { steps, seconds: (performance.now() - t0) / 1000 };
}
