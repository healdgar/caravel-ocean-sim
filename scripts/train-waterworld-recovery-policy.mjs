#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Multi-core Real-Environment Trainer for Waterworld's 206-Bone Articulated Contact,
// Fall-Arrest & Newtonian Stand-Up Recovery Neural Policy.
//
// Trains directly inside Waterworld's actual rolling ship/ocean/obstacle & land-slope physics
// (js/world-physics-core.js + js/human-skeleton-physics.js) with strict Newton's 3rd Law contact
// actuators (zero phantom air-lift!) across 5 real knockdown/tumble scenarios using Common-Random-Number
// Antithetic OpenAI-ES + centered rank shaping + Adam.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  RECOVERY_OBS_DIM,
  RECOVERY_H1,
  RECOVERY_H2,
  RECOVERY_ACT_DIM,
  RECOVERY_WEIGHT_FLOATS,
  encodeRecoveryWeightsBase64,
} from '../js/human-motor-policy.js';
import {
  ARTICULATED_RECOVERY_SCENARIOS,
  evaluateRecoveryEpisode,
} from '../js/human-skeleton-physics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function gaussian(rand) {
  const u1 = Math.max(1e-12, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function makeNoise(seed, out) {
  const r = makeRng(seed);
  for (let i = 0; i < out.length; i++) out[i] = gaussian(r);
  return out;
}

function evaluateCandidate(weights, episodeSeeds, durationS = 4.6) {
  let fitSum = 0;
  let recCount = 0;
  let headImpSum = 0;
  let standTimeSum = 0;
  let pelvHSum = 0;
  let upDotSum = 0;
  let palmSum = 0;
  const nSc = ARTICULATED_RECOVERY_SCENARIOS.length;
  for (let i = 0; i < nSc; i++) {
    const res = evaluateRecoveryEpisode(weights, ARTICULATED_RECOVERY_SCENARIOS[i], episodeSeeds[i], { durationS, dt: 1 / 30 });
    fitSum += res.fitness;
    if (res.recovered) recCount++;
    headImpSum += res.peakHeadImpactNs;
    standTimeSum += res.timeToStandS;
    pelvHSum += res.finalPelvisH;
    upDotSum += res.finalUpDot;
    palmSum += res.palmContactSteps;
  }
  return {
    fitness: fitSum / nSc,
    recoveryRate: recCount / nSc,
    meanHeadImpNs: headImpSum / nSc,
    meanStandS: standTimeSum / nSc,
    meanPelvisH: pelvHSum / nSc,
    meanUpDot: upDotSum / nSc,
    meanPalmSteps: palmSum / nSc,
  };
}

if (!isMainThread) {
  const noise = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  const cand = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  parentPort.on('message', (msg) => {
    if (msg.type === 'evalBatch') {
      const { baseWeights, sigma, tasks, episodeSeeds, durationS } = msg;
      const results = [];
      for (const t of tasks) {
        makeNoise(t.noiseSeed, noise);
        for (let i = 0; i < RECOVERY_WEIGHT_FLOATS; i++) cand[i] = baseWeights[i] + sigma * noise[i];
        const pos = evaluateCandidate(cand, episodeSeeds, durationS);
        for (let i = 0; i < RECOVERY_WEIGHT_FLOATS; i++) cand[i] = baseWeights[i] - sigma * noise[i];
        const neg = evaluateCandidate(cand, episodeSeeds, durationS);
        results.push({ pairIdx: t.pairIdx, noiseSeed: t.noiseSeed, fitPos: pos.fitness, fitNeg: neg.fitness });
      }
      parentPort.postMessage({ type: 'batchDone', results });
    }
  });
} else {
  const args = new Map(process.argv.slice(2).map((a) => {
    const eq = a.indexOf('=');
    return eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, '1'];
  }));
  const generations = Number(args.get('--gens') ?? 240);
  const pairs = Number(args.get('--pairs') ?? 48);
  const numWorkers = Math.max(1, Math.min(Number(args.get('--workers') ?? Math.max(1, os.cpus().length - 2)), pairs));
  const durationS = Number(args.get('--dur') ?? 4.6);

  console.log(`=== Waterworld 206-Bone Articulated Contact & Recovery Trainer ===`);
  console.log(`Network: ${RECOVERY_OBS_DIM} -> ${RECOVERY_H1} -> ${RECOVERY_H2} -> ${RECOVERY_ACT_DIM} (${RECOVERY_WEIGHT_FLOATS} weights)`);
  console.log(`Scenarios (${ARTICULATED_RECOVERY_SCENARIOS.length}): ${ARTICULATED_RECOVERY_SCENARIOS.join(', ')}`);
  console.log(`Config: ${generations} gens x ${pairs} antithetic pairs (${pairs * 2 * ARTICULATED_RECOVERY_SCENARIOS.length} real episodes/gen) on ${numWorkers} workers`);

  const weights = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  const initRng = makeRng(20261216);
  for (let i = 0; i < RECOVERY_WEIGHT_FLOATS; i++) weights[i] = gaussian(initRng) * 0.10;

  const evalSeedBank = [
    [101, 202, 303, 404, 505],
    [607, 709, 811, 913, 1015],
    [1117, 1219, 1321, 1423, 1525],
    [1627, 1729, 1831, 1933, 2035],
  ];

  const evalBenchmark = (w) => {
    let fit = 0, rec = 0, head = 0, st = 0, ph = 0, ud = 0, palms = 0;
    const perScenario = {};
    for (const sc of ARTICULATED_RECOVERY_SCENARIOS) perScenario[sc] = { rec: 0, head: 0, st: 0, ph: 0 };
    for (const seeds of evalSeedBank) {
      for (let i = 0; i < ARTICULATED_RECOVERY_SCENARIOS.length; i++) {
        const sc = ARTICULATED_RECOVERY_SCENARIOS[i];
        const r = evaluateRecoveryEpisode(w, sc, seeds[i], { durationS, dt: 1 / 30 });
        fit += r.fitness;
        if (r.recovered) { rec++; perScenario[sc].rec++; }
        head += r.peakHeadImpactNs; perScenario[sc].head += r.peakHeadImpactNs;
        st += r.timeToStandS; perScenario[sc].st += r.timeToStandS;
        ph += r.finalPelvisH; perScenario[sc].ph += r.finalPelvisH;
        ud += r.finalUpDot;
        palms += r.palmContactSteps;
      }
    }
    const tot = evalSeedBank.length * ARTICULATED_RECOVERY_SCENARIOS.length;
    for (const sc of ARTICULATED_RECOVERY_SCENARIOS) {
      perScenario[sc].rec /= evalSeedBank.length;
      perScenario[sc].head /= evalSeedBank.length;
      perScenario[sc].st /= evalSeedBank.length;
      perScenario[sc].ph /= evalSeedBank.length;
    }
    return {
      fitness: fit / tot,
      recoveryRate: rec / tot,
      meanHeadImpNs: head / tot,
      meanStandS: st / tot,
      meanPelvisH: ph / tot,
      meanUpDot: ud / tot,
      meanPalmSteps: palms / tot,
      perScenario,
    };
  };

  const limpBench = evalBenchmark(null);
  const initBench = evalBenchmark(weights);
  console.log(`Limp baseline:  fit=${limpBench.fitness.toFixed(2)} rec=${(limpBench.recoveryRate * 100).toFixed(1)}% headImp=${limpBench.meanHeadImpNs.toFixed(2)}Ns pelvH=${limpBench.meanPelvisH.toFixed(2)}m`);
  console.log(`Rand init:      fit=${initBench.fitness.toFixed(2)} rec=${(initBench.recoveryRate * 100).toFixed(1)}% headImp=${initBench.meanHeadImpNs.toFixed(2)}Ns pelvH=${initBench.meanPelvisH.toFixed(2)}m`);

  const workers = Array.from({ length: numWorkers }, () => new Worker(__filename));
  const adamM = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  const adamV = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  const grad = new Float32Array(RECOVERY_WEIGHT_FLOATS);
  const noise = new Float32Array(RECOVERY_WEIGHT_FLOATS);

  let bestWeights = new Float32Array(weights);
  let bestBench = initBench;
  const history = [];
  const t0 = Date.now();

  const runWorkerBatch = (worker, payload) => new Promise((resolve, reject) => {
    const onMsg = (m) => {
      if (m.type === 'batchDone') { worker.off('error', onErr); resolve(m.results); }
    };
    const onErr = (e) => { worker.off('message', onMsg); reject(e); };
    worker.once('message', onMsg);
    worker.once('error', onErr);
    worker.postMessage(payload);
  });

  for (let gen = 1; gen <= generations; gen++) {
    const progress = (gen - 1) / Math.max(1, generations - 1);
    const sigma = 0.085 * (1 - 0.55 * progress);
    const lr = 0.030 * (1 - 0.65 * progress);
    const episodeSeeds = ARTICULATED_RECOVERY_SCENARIOS.map((_, i) => gen * 7919 + i * 104729 + 17);

    const allTasks = Array.from({ length: pairs }, (_, pairIdx) => ({
      pairIdx,
      noiseSeed: (gen * 1315423911 + pairIdx * 2654435761) >>> 0,
    }));
    const chunkSize = Math.ceil(pairs / numWorkers);
    const promises = [];
    for (let w = 0; w < numWorkers; w++) {
      const slice = allTasks.slice(w * chunkSize, (w + 1) * chunkSize);
      if (slice.length === 0) continue;
      promises.push(runWorkerBatch(workers[w], {
        type: 'evalBatch',
        baseWeights: weights,
        sigma,
        tasks: slice,
        episodeSeeds,
        durationS,
      }));
    }
    const batches = await Promise.all(promises);
    const pairRes = batches.flat();

    // Centered rank shaping across all 2*pairs candidates (robust to outlier blast tumbles)
    const flat = [];
    for (const r of pairRes) {
      flat.push({ pairIdx: r.pairIdx, sign: +1, fit: r.fitPos });
      flat.push({ pairIdx: r.pairIdx, sign: -1, fit: r.fitNeg });
    }
    flat.sort((a, b) => a.fit - b.fit);
    const rankScore = new Float64Array(pairs);
    const nFlat = flat.length;
    for (let k = 0; k < nFlat; k++) {
      const centered = (k / (nFlat - 1)) - 0.5;
      rankScore[flat[k].pairIdx] += flat[k].sign * centered;
    }

    grad.fill(0);
    for (const r of pairRes) {
      const score = rankScore[r.pairIdx];
      makeNoise(r.noiseSeed, noise);
      for (let i = 0; i < RECOVERY_WEIGHT_FLOATS; i++) grad[i] += score * noise[i];
    }
    const invNorm = 1 / (pairs * sigma);
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const b1c = 1 - Math.pow(b1, gen);
    const b2c = 1 - Math.pow(b2, gen);
    const l2Decay = 1e-4;
    for (let i = 0; i < RECOVERY_WEIGHT_FLOATS; i++) {
      const g = grad[i] * invNorm - l2Decay * weights[i];
      adamM[i] = b1 * adamM[i] + (1 - b1) * g;
      adamV[i] = b2 * adamV[i] + (1 - b2) * g * g;
      const mHat = adamM[i] / b1c;
      const vHat = adamV[i] / b2c;
      weights[i] += lr * mHat / (Math.sqrt(vHat) + eps);
    }

    if (gen === 1 || gen % 20 === 0 || gen === generations) {
      const bench = evalBenchmark(weights);
      const elapsedS = ((Date.now() - t0) / 1000).toFixed(1);
      history.push({ gen, elapsedS: Number(elapsedS), ...bench });
      if (bench.fitness > bestBench.fitness) {
        bestBench = bench;
        bestWeights = new Float32Array(weights);
      }
      console.log(
        `Gen ${String(gen).padStart(3)}/${generations} (${elapsedS}s) | fit=${bench.fitness.toFixed(2)} (best ${bestBench.fitness.toFixed(2)}) | rec=${(bench.recoveryRate * 100).toFixed(1)}% | headImp=${bench.meanHeadImpNs.toFixed(2)}Ns | tStand=${bench.meanStandS.toFixed(2)}s | pelvH=${bench.meanPelvisH.toFixed(2)}m | up=${bench.meanUpDot.toFixed(2)} | palms=${bench.meanPalmSteps.toFixed(0)}`
      );
    }
  }

  for (const w of workers) await w.terminate();

  // Save compact JS module, raw Float32 binary, and training report
  const b64 = encodeRecoveryWeightsBase64(bestWeights);
  const jsOut = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Trained 206-Bone Real-Environment Articulated Contact, Fall-Arrest & Newtonian Stand-Up Recovery
// Neural Policy (${RECOVERY_OBS_DIM} -> ${RECOVERY_H1} -> ${RECOVERY_H2} -> ${RECOVERY_ACT_DIM}, ${RECOVERY_WEIGHT_FLOATS} Float32 weights).
// Auto-generated by scripts/train-waterworld-recovery-policy.mjs — do not hand-edit.
import { decodeRecoveryWeightsBase64 } from '../human-motor-policy.js';

export const HUMAN_RECOVERY_WEIGHTS_META = Object.freeze({
  version: 1,
  generations: ${generations},
  episodes: ${generations * pairs * 2 * ARTICULATED_RECOVERY_SCENARIOS.length},
  fitness: ${Number(bestBench.fitness.toFixed(3))},
  recoveryRate: ${Number(bestBench.recoveryRate.toFixed(4))},
  meanHeadImpNs: ${Number(bestBench.meanHeadImpNs.toFixed(3))},
  meanStandS: ${Number(bestBench.meanStandS.toFixed(3))},
});

const HUMAN_RECOVERY_WEIGHTS_B64 = '${b64}';
export const HUMAN_RECOVERY_WEIGHTS = decodeRecoveryWeightsBase64(HUMAN_RECOVERY_WEIGHTS_B64);
`;
  fs.writeFileSync(path.join(ROOT, 'js/models/human-recovery-weights.js'), jsOut);
  fs.writeFileSync(
    path.join(ROOT, 'assets/crew/human-recovery-weights.bin'),
    Buffer.from(bestWeights.buffer, bestWeights.byteOffset, bestWeights.byteLength),
  );
  const report = {
    trainedAt: new Date().toISOString(),
    durationS: Number(((Date.now() - t0) / 1000).toFixed(2)),
    topology: [RECOVERY_OBS_DIM, RECOVERY_H1, RECOVERY_H2, RECOVERY_ACT_DIM],
    weightFloats: RECOVERY_WEIGHT_FLOATS,
    generations,
    pairs,
    totalEpisodes: generations * pairs * 2 * ARTICULATED_RECOVERY_SCENARIOS.length,
    scenarios: ARTICULATED_RECOVERY_SCENARIOS,
    limpBaseline: limpBench,
    randomBaseline: initBench,
    bestTrained: bestBench,
    history,
  };
  fs.writeFileSync(path.join(ROOT, 'assets/crew/human-recovery-training-report.json'), JSON.stringify(report, null, 2));

  console.log('\n=== Training Complete ===');
  console.log('Per-scenario best results:');
  for (const [sc, m] of Object.entries(bestBench.perScenario)) {
    console.log(`  ${sc.padEnd(26)} rec=${(m.rec * 100).toFixed(0)}% | tStand=${m.st.toFixed(2)}s | headImp=${m.head.toFixed(2)}Ns | pelvH=${m.ph.toFixed(2)}m`);
  }
}
