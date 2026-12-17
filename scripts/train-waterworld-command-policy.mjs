#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Two-Stage Real-Environment Trainer for Waterworld's Unified Command-Conditioned Whole-Body
// 206-Bone Neural Motor Policy (40 obs+cmd -> 64 tanh -> 64 tanh -> 42 musculoskeletal DOFs):
//   Stage A: Exact 206-bone WGSL-FK analytical IK & balance-prior supervised backprop pretraining
//            across all 14 named commands + randomized arbitrary 3D workspace goals (~8 s).
//   Stage B: 14-core Real-Environment Waterworld Physics RL (Common-Random-Number Antithetic
//            OpenAI-ES + centered rank shaping + Adam) optimizing live closed-loop balance,
//            2.2 kg axe & 1.6 kg hammer impact recoil, 18 kg hill barrel carry, hornpipe jig,
//            courtly bows, waves/salutes, and zero-shot 3D spatial hand reach!
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import {
  CMD_OBS_DIM,
  CMD_GOAL_DIM,
  CMD_H1,
  CMD_H2,
  CMD_ACT_DIM,
  CMD_OFF_W1,
  CMD_OFF_B1,
  CMD_OFF_W2,
  CMD_OFF_B2,
  CMD_OFF_W3,
  CMD_OFF_B3,
  CMD_WEIGHT_FLOATS,
  CMD_ACT_SCALE,
  HUMAN_COMMAND_CATALOG,
  HUMAN_COMMAND_NAMES,
  compileHumanCommand,
  packCommandObservations,
  evaluateHumanCommandPolicy,
  encodeCommandWeightsBase64,
} from '../js/human-command-policy.js';
import {
  COMMAND_GYM_SCENARIOS,
  buildOsteology206Model,
  createHuman206State,
  evaluateCommandSkeleton206FK,
  evaluateCommandEpisode,
} from '../js/human-skeleton-physics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const clamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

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

function evaluateCandidate(weights, episodeSeeds, durationS = 3.0) {
  let fitSum = 0, upCount = 0, handErrSum = 0, torsoErrSum = 0, comSum = 0;
  const n = COMMAND_GYM_SCENARIOS.length;
  for (let i = 0; i < n; i++) {
    const r = evaluateCommandEpisode(weights, COMMAND_GYM_SCENARIOS[i], episodeSeeds[i], { durationS, dt: 1 / 30 });
    fitSum += r.fitness;
    if (r.upright) upCount++;
    handErrSum += r.meanHandErrM;
    torsoErrSum += r.meanTorsoErrDeg;
    comSum += r.meanComMargin;
  }
  return {
    fitness: fitSum / n,
    uprightRate: upCount / n,
    meanHandErrM: handErrSum / n,
    meanTorsoErrDeg: torsoErrSum / n,
    meanComMargin: comSum / n,
  };
}

// ============================================================================
// Stage A: Exact 206-Bone WGSL-FK Physical IK Teacher & Mini-Batch Adam Backprop
// ============================================================================
function solveExactArmAndBodyTarget(model, phys, goal, toolMassKg) {
  const act = new Float32Array(CMD_ACT_DIM);
  // 1. Balance-compensated trunk pitch/roll (countering rolling gravity tilt, slope, & heavy payload)
  const gPitchComp = clamp(-phys.gLocalZ * 0.72 - phys.slopePitch * 0.55 - (toolMassKg / 85) * 0.35 - phys.trunkPitchVel * 0.08, -0.45, 0.45);
  const gRollComp  = clamp(-phys.gLocalX * 0.78 - phys.slopeRoll * 0.55 - phys.trunkRollVel * 0.08, -0.45, 0.45);
  const wantPitch  = clamp((goal.torsoPitch ?? 0) + gPitchComp, -0.55, 0.80);
  const wantRoll   = clamp(gRollComp, -0.45, 0.45);
  const wantYaw    = clamp(goal.torsoYaw ?? 0, -0.55, 0.55);

  // Pelvis CoM shifts OPPOSITE to bow & gravity lean so 206-bone + payload CoM stays inside boots!
  act[0] = clamp(-phys.gLocalX * 0.14 - phys.comX * 0.45 - phys.comVelX * 0.10, -CMD_ACT_SCALE[0] * 0.9, CMD_ACT_SCALE[0] * 0.9);
  act[1] = clamp(-(goal.pelvisDrop ?? 0) - Math.abs(phys.gLocalX) * 0.06, -CMD_ACT_SCALE[1] * 0.92, 0.03);
  act[2] = clamp(-wantPitch * 0.14 - phys.gLocalZ * 0.14 - (toolMassKg / 120) * 0.09 - phys.comZ * 0.45, -CMD_ACT_SCALE[2] * 0.9, CMD_ACT_SCALE[2] * 0.9);

  // Distribute pitch/roll/yaw across pelvis + 5-segment spine (spine_01..05)
  act[3]  = clamp(wantPitch * 0.20, -CMD_ACT_SCALE[3] * 0.92, CMD_ACT_SCALE[3] * 0.92);
  act[4]  = clamp(wantRoll  * 0.20, -CMD_ACT_SCALE[4] * 0.92, CMD_ACT_SCALE[4] * 0.92);
  act[5]  = clamp(wantYaw   * 0.18, -CMD_ACT_SCALE[5] * 0.92, CMD_ACT_SCALE[5] * 0.92);
  act[6]  = clamp(wantPitch * 0.34, -CMD_ACT_SCALE[6] * 0.92, CMD_ACT_SCALE[6] * 0.92);
  act[7]  = clamp(wantRoll  * 0.34, -CMD_ACT_SCALE[7] * 0.92, CMD_ACT_SCALE[7] * 0.92);
  act[8]  = clamp(wantYaw   * 0.30, -CMD_ACT_SCALE[8] * 0.92, CMD_ACT_SCALE[8] * 0.92);
  act[9]  = clamp(wantPitch * 0.28, -CMD_ACT_SCALE[9] * 0.92, CMD_ACT_SCALE[9] * 0.92);
  act[10] = clamp(wantRoll  * 0.28, -CMD_ACT_SCALE[10] * 0.92, CMD_ACT_SCALE[10] * 0.92);
  act[11] = clamp(wantYaw   * 0.30, -CMD_ACT_SCALE[11] * 0.92, CMD_ACT_SCALE[11] * 0.92);
  act[12] = clamp(wantPitch * 0.20, -CMD_ACT_SCALE[12] * 0.92, CMD_ACT_SCALE[12] * 0.92);
  act[13] = clamp(wantRoll  * 0.20, -CMD_ACT_SCALE[13] * 0.92, CMD_ACT_SCALE[13] * 0.92);
  act[14] = clamp(wantYaw   * 0.22, -CMD_ACT_SCALE[14] * 0.92, CMD_ACT_SCALE[14] * 0.92);

  // Cervical spine & skull gaze target (counter-stabilizing horizon + commanded headPitch/headYaw)
  const wantHeadP = clamp((goal.headPitch ?? 0) - wantPitch * 0.55, -0.50, 0.50);
  const wantHeadY = clamp((goal.headYaw ?? 0) - wantYaw * 0.45, -0.55, 0.55);
  act[15] = clamp(wantHeadP * 0.55, -CMD_ACT_SCALE[15] * 0.9, CMD_ACT_SCALE[15] * 0.9);
  act[16] = clamp(-wantRoll * 0.60, -CMD_ACT_SCALE[16] * 0.9, CMD_ACT_SCALE[16] * 0.9);
  act[17] = clamp(wantHeadP * 0.50, -CMD_ACT_SCALE[17] * 0.9, CMD_ACT_SCALE[17] * 0.9);
  act[18] = clamp(wantHeadY * 0.85, -CMD_ACT_SCALE[18] * 0.9, CMD_ACT_SCALE[18] * 0.9);

  // Clavicle elevation when hands reach high overhead
  const hLy = goal.handL?.[1] ?? 0.9;
  const hRy = goal.handR?.[1] ?? 0.9;
  act[19] = clamp((hLy - 1.35) * 0.42, -0.10, CMD_ACT_SCALE[19] * 0.88);
  act[20] = clamp(((goal.handL?.[2] ?? 0.1) - 0.20) * 0.40, -0.12, CMD_ACT_SCALE[20] * 0.88);
  act[21] = clamp((hRy - 1.35) * 0.42, -0.10, CMD_ACT_SCALE[21] * 0.88);
  act[22] = clamp(((goal.handR?.[2] ?? 0.1) - 0.20) * 0.40, -0.12, CMD_ACT_SCALE[22] * 0.88);

  // Lower-limb stance widening & athletic crouch/dance trim
  const wide = clamp(Math.abs(phys.gLocalX) * 0.35 + (toolMassKg / 80) * 0.18 + (goal.energy ?? 0.5) * 0.08, 0, CMD_ACT_SCALE[31] * 0.85);
  act[31] = wide; act[35] = wide;
  act[32] = clamp((goal.pelvisDrop ?? 0) * 0.6, -0.15, 0.22);
  act[36] = clamp((goal.pelvisDrop ?? 0) * 0.6, -0.15, 0.22);
  act[33] = clamp(-phys.slopePitch * 0.5, -0.22, 0.22);
  act[37] = clamp(-phys.slopePitch * 0.5, -0.22, 0.22);
  act[34] = clamp((goal.pelvisDrop ?? 0) * 0.8, 0, 0.32);
  act[38] = clamp((goal.pelvisDrop ?? 0) * 0.8, 0, 0.32);

  // 30-joint finger grip & chest expansion
  act[39] = clamp(goal.gripL ?? 0.12, -CMD_ACT_SCALE[39] * 0.92, CMD_ACT_SCALE[39] * 0.92);
  act[40] = clamp(goal.gripR ?? 0.12, -CMD_ACT_SCALE[40] * 0.92, CMD_ACT_SCALE[40] * 0.92);
  act[41] = clamp((goal.energy ?? 0.3) * 0.035, 0, CMD_ACT_SCALE[41] * 0.85);

  // Exact coordinate-descent IK directly on `evaluateCommandSkeleton206FK` for BOTH arms!
  const st = createHuman206State(model, {});
  st.comX = act[0]; st.comZ = act[2]; st.comDropY = Math.max(0, -act[1]);
  st.q.set(act);
  // Good initial arm guess from target height & forward offset
  for (let side = 0; side < 2; side++) {
    const base = side === 0 ? 23 : 27;
    const tgt = side === 0 ? goal.handL : goal.handR;
    const sign = side === 0 ? 1 : -1;
    const dy = (tgt[1] ?? 0.9) - 1.38;
    const dz = (tgt[2] ?? 0.1) - 0.04;
    const dx = ((tgt[0] ?? sign * 0.26) - sign * 0.19) * sign;
    st.q[base + 0] = clamp(Math.atan2(dz, -dy) * 0.85 + (dy > 0 ? 0.45 : 0), -0.8, 2.15);
    st.q[base + 1] = clamp(Math.atan2(dx, Math.max(0.15, Math.hypot(dy, dz))) * 0.9, -0.95, 1.35);
    st.q[base + 2] = clamp(0.65, 0.05, 1.85);
    st.q[base + 3] = 0;
  }

  const stepSizes = [0.22, 0.10, 0.04, 0.015];
  for (let side = 0; side < 2; side++) {
    const base = side === 0 ? 23 : 27;
    const tgt = side === 0 ? goal.handL : goal.handR;
    const handKey = side === 0 ? 'handL' : 'handR';
    const lo = [-0.85, -1.05, 0.02, -0.80];
    const hi = [ 2.18,  1.40, 1.88,  0.80];
    let curFk = evaluateCommandSkeleton206FK(model, st, toolMassKg);
    const errOf = (fk) => {
      const h = fk[handKey];
      return (h[0] - tgt[0]) ** 2 + (h[1] - tgt[1]) ** 2 + (h[2] - tgt[2]) ** 2;
    };
    let bestE = errOf(curFk);
    for (let sIdx = 0; sIdx < stepSizes.length; sIdx++) {
      const ds = stepSizes[sIdx];
      for (let pass = 0; pass < 3; pass++) {
        for (let k = 0; k < 4; k++) {
          const j = base + k;
          const orig = st.q[j];
          let improved = false;
          for (const dir of [+1, -1]) {
            const cand = clamp(orig + dir * ds, lo[k], hi[k]);
            st.q[j] = cand;
            const e = errOf(evaluateCommandSkeleton206FK(model, st, toolMassKg));
            if (e < bestE - 1e-7) {
              bestE = e;
              improved = true;
              break;
            }
          }
          if (!improved) st.q[j] = orig;
        }
      }
    }
    for (let k = 0; k < 4; k++) act[base + k] = clamp(st.q[base + k], -CMD_ACT_SCALE[base + k] * 0.96, CMD_ACT_SCALE[base + k] * 0.96);
  }
  return act;
}

function pretrainWithExactKinPrior(weights, { sampleCount = 5600, epochs = 90, batchSize = 128 } = {}) {
  const t0 = Date.now();
  const rand = makeRng(2026999);
  const model = buildOsteology206Model({ sex: 'male' });
  const X = new Float32Array(sampleCount * CMD_OBS_DIM);
  const Y = new Float32Array(sampleCount * CMD_ACT_DIM); // normalized target in [-0.96, 0.96] (pre-scale)
  const gVec = new Float32Array(CMD_GOAL_DIM);
  const obsTmp = new Float32Array(CMD_OBS_DIM);

  for (let s = 0; s < sampleCount; s++) {
    let spec, t;
    if (s < sampleCount * 0.58) {
      const name = HUMAN_COMMAND_NAMES[s % HUMAN_COMMAND_NAMES.length];
      spec = HUMAN_COMMAND_CATALOG[name];
      t = rand() * 4.0;
    } else {
      // Arbitrary zero-shot 3D spatial workspace goals!
      const lX = 0.04 + rand() * 0.44;
      const lY = 0.84 + rand() * 1.02;
      const lZ = 0.04 + rand() * 0.50;
      const rX = -(0.04 + rand() * 0.44);
      const rY = 0.84 + rand() * 1.02;
      const rZ = 0.04 + rand() * 0.50;
      const tPitch = (rand() - 0.35) * 0.72;
      const tYaw = (rand() - 0.5) * 0.60;
      const pDrop = rand() * 0.18;
      spec = {
        id: 'random_3d',
        toolMassKg: rand() < 0.35 ? rand() * 18 : 0,
        tempoHz: 0.5 + rand() * 2.0,
        eval: () => ({
          pelvisDrop: pDrop, torsoPitch: tPitch, torsoYaw: tYaw,
          headPitch: (rand() - 0.5) * 0.35, headYaw: (rand() - 0.5) * 0.45,
          handL: [lX, lY, lZ], handR: [rX, rY, rZ],
          gripL: -0.35 + rand() * 1.3, gripR: -0.35 + rand() * 1.3,
          energy: 0.2 + rand() * 0.8,
        }),
      };
      t = rand() * 3.0;
    }

    const compiled = compileHumanCommand(spec, t, gVec);
    const toolMass = compiled.toolMassKg;
    const gX = (rand() - 0.5) * 0.55;
    const gZ = (rand() - 0.5) * 0.45;
    const slopeP = (rand() - 0.5) * 0.32;
    const slopeR = (rand() - 0.5) * 0.24;
    const phys = {
      gLocalX: gX, gLocalY: 1 + (rand() - 0.5) * 0.25, gLocalZ: gZ,
      rollRateLoc: (rand() - 0.5) * 0.7, pitchRateLoc: (rand() - 0.5) * 0.5, heaveVelLoc: (rand() - 0.5) * 0.8,
      comX: (rand() - 0.5) * 0.10, comZ: (rand() - 0.5) * 0.10,
      comVelX: (rand() - 0.5) * 0.35, comVelZ: (rand() - 0.5) * 0.35,
      comDropY: compiled.goal.pelvisDrop ?? 0,
      trunkPitch: (compiled.goal.torsoPitch ?? 0) + (rand() - 0.5) * 0.12,
      trunkRoll: -gX * 0.5 + (rand() - 0.5) * 0.12,
      trunkPitchVel: (rand() - 0.5) * 0.6, trunkRollVel: (rand() - 0.5) * 0.6,
      footRiseL: -slopeR * 0.18, footRiseR: slopeR * 0.18,
      slopePitch: slopeP, slopeRoll: slopeR,
      extForceX: toolMass * gX * -9.81, extForceY: toolMass * -9.81, extForceZ: toolMass * gZ * -9.81,
      avoidX: 0, avoidZ: 0, avoidUrgency: 0,
    };
    packCommandObservations(phys, compiled.goalVec, obsTmp);
    X.set(obsTmp, s * CMD_OBS_DIM);

    const tgtAct = solveExactArmAndBodyTarget(model, phys, compiled.goal, toolMass);
    const yBase = s * CMD_ACT_DIM;
    for (let k = 0; k < CMD_ACT_DIM; k++) {
      Y[yBase + k] = clamp(tgtAct[k] / CMD_ACT_SCALE[k], -0.96, 0.96);
    }
  }

  // Exact mini-batch Adam backpropagation through 40 -> 64 tanh -> 64 tanh -> 42 tanh
  const m = new Float32Array(CMD_WEIGHT_FLOATS);
  const v = new Float32Array(CMD_WEIGHT_FLOATS);
  const grad = new Float32Array(CMD_WEIGHT_FLOATS);
  const h1 = new Float32Array(CMD_H1);
  const h2 = new Float32Array(CMD_H2);
  const dOut = new Float32Array(CMD_ACT_DIM);
  const dH2 = new Float32Array(CMD_H2);
  const dH1 = new Float32Array(CMD_H1);
  const order = new Uint32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) order[i] = i;

  let step = 0;
  let lastMse = 0;
  for (let ep = 1; ep <= epochs; ep++) {
    // Fisher-Yates shuffle
    for (let i = sampleCount - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    }
    const lr = 0.0045 * (1 - 0.65 * ((ep - 1) / Math.max(1, epochs - 1)));
    let epLoss = 0;

    for (let start = 0; start < sampleCount; start += batchSize) {
      const end = Math.min(sampleCount, start + batchSize);
      const bs = end - start;
      grad.fill(0);
      for (let b = start; b < end; b++) {
        const idx = order[b];
        const xOff = idx * CMD_OBS_DIM;
        const yOff = idx * CMD_ACT_DIM;

        // Forward
        for (let i = 0; i < CMD_H1; i++) {
          let acc = weights[CMD_OFF_B1 + i];
          const row = CMD_OFF_W1 + i * CMD_OBS_DIM;
          for (let j = 0; j < CMD_OBS_DIM; j++) acc += weights[row + j] * X[xOff + j];
          h1[i] = Math.tanh(acc);
        }
        for (let i = 0; i < CMD_H2; i++) {
          let acc = weights[CMD_OFF_B2 + i];
          const row = CMD_OFF_W2 + i * CMD_H1;
          for (let j = 0; j < CMD_H1; j++) acc += weights[row + j] * h1[j];
          h2[i] = Math.tanh(acc);
        }
        for (let i = 0; i < CMD_ACT_DIM; i++) {
          let acc = weights[CMD_OFF_B3 + i];
          const row = CMD_OFF_W3 + i * CMD_H2;
          for (let j = 0; j < CMD_H2; j++) acc += weights[row + j] * h2[j];
          const pred = Math.tanh(acc);
          const diff = pred - Y[yOff + i];
          // Higher weight on arm channels (23..30) & spine/pelvis (0..14) for crisp 3D reach!
          const wCh = (i >= 23 && i <= 30) ? 2.6 : (i <= 14 ? 1.5 : 1.0);
          epLoss += diff * diff * wCh;
          dOut[i] = 2 * wCh * diff * (1 - pred * pred);
          grad[CMD_OFF_B3 + i] += dOut[i];
          for (let j = 0; j < CMD_H2; j++) grad[row + j] += dOut[i] * h2[j];
        }
        // Backprop layer 2
        for (let i = 0; i < CMD_H2; i++) {
          let s = 0;
          for (let k = 0; k < CMD_ACT_DIM; k++) s += weights[CMD_OFF_W3 + k * CMD_H2 + i] * dOut[k];
          dH2[i] = s * (1 - h2[i] * h2[i]);
          grad[CMD_OFF_B2 + i] += dH2[i];
          const row = CMD_OFF_W2 + i * CMD_H1;
          for (let j = 0; j < CMD_H1; j++) grad[row + j] += dH2[i] * h1[j];
        }
        // Backprop layer 1
        for (let i = 0; i < CMD_H1; i++) {
          let s = 0;
          for (let k = 0; k < CMD_H2; k++) s += weights[CMD_OFF_W2 + k * CMD_H1 + i] * dH2[k];
          dH1[i] = s * (1 - h1[i] * h1[i]);
          grad[CMD_OFF_B1 + i] += dH1[i];
          const row = CMD_OFF_W1 + i * CMD_OBS_DIM;
          for (let j = 0; j < CMD_OBS_DIM; j++) grad[row + j] += dH1[i] * X[xOff + j];
        }
      }

      step++;
      const invB = 1 / bs;
      const b1c = 1 - Math.pow(0.9, step);
      const b2c = 1 - Math.pow(0.999, step);
      for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) {
        const g = grad[i] * invB + 1e-5 * weights[i];
        m[i] = 0.9 * m[i] + 0.1 * g;
        v[i] = 0.999 * v[i] + 0.001 * g * g;
        weights[i] -= lr * (m[i] / b1c) / (Math.sqrt(v[i] / b2c) + 1e-8);
      }
    }
    lastMse = epLoss / (sampleCount * CMD_ACT_DIM);
  }
  console.log(`Stage A (Exact 206-Bone IK Kin-Prior Pretrain, ${sampleCount} samples, ${epochs} epochs in ${((Date.now() - t0) / 1000).toFixed(1)}s): MSE=${lastMse.toFixed(5)}`);
}

if (!isMainThread) {
  const noise = new Float32Array(CMD_WEIGHT_FLOATS);
  const cand = new Float32Array(CMD_WEIGHT_FLOATS);
  parentPort.on('message', (msg) => {
    if (msg.type === 'evalBatch') {
      const { baseWeights, sigma, tasks, episodeSeeds, durationS } = msg;
      const results = [];
      for (const t of tasks) {
        makeNoise(t.noiseSeed, noise);
        for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) cand[i] = baseWeights[i] + sigma * noise[i];
        const pos = evaluateCandidate(cand, episodeSeeds, durationS);
        for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) cand[i] = baseWeights[i] - sigma * noise[i];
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
  const generations = Number(args.get('--gens') ?? 160);
  const pairs = Number(args.get('--pairs') ?? 48);
  const numWorkers = Math.max(1, Math.min(Number(args.get('--workers') ?? Math.max(1, os.cpus().length - 2)), pairs));
  const durationS = Number(args.get('--dur') ?? 3.0);

  console.log(`=== Waterworld Command-Conditioned 206-Bone Motor Trainer (Stage A Kin-Prior + Stage B Physics RL) ===`);
  console.log(`Network: ${CMD_OBS_DIM} -> ${CMD_H1} -> ${CMD_H2} -> ${CMD_ACT_DIM} (${CMD_WEIGHT_FLOATS} weights)`);

  const weights = new Float32Array(CMD_WEIGHT_FLOATS);
  const initRng = makeRng(20261217);
  // Xavier initialization
  const xavier = (off, fanIn, fanOut) => {
    const sc = Math.sqrt(2 / (fanIn + fanOut));
    for (let i = 0; i < fanIn * fanOut; i++) weights[off + i] = gaussian(initRng) * sc;
  };
  xavier(CMD_OFF_W1, CMD_OBS_DIM, CMD_H1);
  xavier(CMD_OFF_W2, CMD_H1, CMD_H2);
  xavier(CMD_OFF_W3, CMD_H2, CMD_ACT_DIM);

  const evalSeedBank = [
    [11, 23, 37, 53, 71, 89, 107, 131],
    [211, 223, 239, 257, 271, 293, 311, 337],
    [401, 419, 433, 449, 467, 487, 509, 523],
  ];

  const evalBenchmark = (w) => {
    let fit = 0, up = 0, hErr = 0, tErr = 0, cm = 0;
    const perScenario = {};
    for (const sc of COMMAND_GYM_SCENARIOS) perScenario[sc] = { up: 0, handErrM: 0, torsoErrDeg: 0, comMargin: 0 };
    for (const seeds of evalSeedBank) {
      for (let i = 0; i < COMMAND_GYM_SCENARIOS.length; i++) {
        const sc = COMMAND_GYM_SCENARIOS[i];
        const r = evaluateCommandEpisode(w, sc, seeds[i], { durationS, dt: 1 / 30 });
        fit += r.fitness;
        if (r.upright) { up++; perScenario[sc].up++; }
        hErr += r.meanHandErrM; perScenario[sc].handErrM += r.meanHandErrM;
        tErr += r.meanTorsoErrDeg; perScenario[sc].torsoErrDeg += r.meanTorsoErrDeg;
        cm += r.meanComMargin; perScenario[sc].comMargin += r.meanComMargin;
      }
    }
    const tot = evalSeedBank.length * COMMAND_GYM_SCENARIOS.length;
    for (const sc of COMMAND_GYM_SCENARIOS) {
      perScenario[sc].up /= evalSeedBank.length;
      perScenario[sc].handErrM /= evalSeedBank.length;
      perScenario[sc].torsoErrDeg /= evalSeedBank.length;
      perScenario[sc].comMargin /= evalSeedBank.length;
    }
    return {
      fitness: fit / tot,
      uprightRate: up / tot,
      meanHandErrM: hErr / tot,
      meanTorsoErrDeg: tErr / tot,
      meanComMargin: cm / tot,
      perScenario,
    };
  };

  const zeroBench = evalBenchmark(null);
  console.log(`Zero baseline:  fit=${zeroBench.fitness.toFixed(2)} up=${(zeroBench.uprightRate * 100).toFixed(1)}% handErr=${(zeroBench.meanHandErrM * 100).toFixed(1)}cm torsoErr=${zeroBench.meanTorsoErrDeg.toFixed(1)}deg comM=${zeroBench.meanComMargin.toFixed(3)}`);

  // Stage A: Exact 206-bone Kin-Prior Supervised Backprop Pretraining
  pretrainWithExactKinPrior(weights, { sampleCount: 5600, epochs: 90, batchSize: 128 });
  const pretrainBench = evalBenchmark(weights);
  console.log(`After Stage A:  fit=${pretrainBench.fitness.toFixed(2)} up=${(pretrainBench.uprightRate * 100).toFixed(1)}% handErr=${(pretrainBench.meanHandErrM * 100).toFixed(1)}cm torsoErr=${pretrainBench.meanTorsoErrDeg.toFixed(1)}deg comM=${pretrainBench.meanComMargin.toFixed(3)}`);

  // Stage B: 14-Core Real-Environment Waterworld Physics RL Fine-Tuning
  const workers = Array.from({ length: numWorkers }, () => new Worker(__filename));
  const adamM = new Float32Array(CMD_WEIGHT_FLOATS);
  const adamV = new Float32Array(CMD_WEIGHT_FLOATS);
  const grad = new Float32Array(CMD_WEIGHT_FLOATS);
  const noise = new Float32Array(CMD_WEIGHT_FLOATS);

  let bestWeights = new Float32Array(weights);
  let bestBench = pretrainBench;
  const history = [{ gen: 0, elapsedS: 0, ...pretrainBench }];
  const t0 = Date.now();

  const runWorkerBatch = (worker, payload) => new Promise((resolve, reject) => {
    const onMsg = (m) => { if (m.type === 'batchDone') { worker.off('error', onErr); resolve(m.results); } };
    const onErr = (e) => { worker.off('message', onMsg); reject(e); };
    worker.once('message', onMsg);
    worker.once('error', onErr);
    worker.postMessage(payload);
  });

  for (let gen = 1; gen <= generations; gen++) {
    const progress = (gen - 1) / Math.max(1, generations - 1);
    const sigma = 0.024 * (1 - 0.55 * progress);
    const lr = 0.007 * (1 - 0.65 * progress);
    const episodeSeeds = COMMAND_GYM_SCENARIOS.map((_, i) => gen * 7919 + i * 104729 + 31);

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
      for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) grad[i] += score * noise[i];
    }
    const invNorm = 1 / (pairs * sigma);
    const b1c = 1 - Math.pow(0.9, gen);
    const b2c = 1 - Math.pow(0.999, gen);
    for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) {
      const g = grad[i] * invNorm - 1e-5 * weights[i];
      adamM[i] = 0.9 * adamM[i] + 0.1 * g;
      adamV[i] = 0.999 * adamV[i] + 0.001 * g * g;
      weights[i] += lr * (adamM[i] / b1c) / (Math.sqrt(adamV[i] / b2c) + 1e-8);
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
        `Gen ${String(gen).padStart(3)}/${generations} (${elapsedS}s) | fit=${bench.fitness.toFixed(2)} (best ${bestBench.fitness.toFixed(2)}) | up=${(bench.uprightRate * 100).toFixed(1)}% | handErr=${(bench.meanHandErrM * 100).toFixed(1)}cm | torsoErr=${bench.meanTorsoErrDeg.toFixed(1)}deg | comM=${bench.meanComMargin.toFixed(3)}`
      );
    }
  }

  for (const w of workers) await w.terminate();

  const b64 = encodeCommandWeightsBase64(bestWeights);
  const jsOut = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Trained 206-Bone Real-Environment Command-Conditioned Whole-Body Neural Motor Policy
// (${CMD_OBS_DIM} -> ${CMD_H1} -> ${CMD_H2} -> ${CMD_ACT_DIM}, ${CMD_WEIGHT_FLOATS} Float32 weights).
// Auto-generated by scripts/train-waterworld-command-policy.mjs — do not hand-edit.
import { decodeCommandWeightsBase64 } from '../human-command-policy.js';

export const HUMAN_COMMAND_WEIGHTS_META = Object.freeze({
  version: 1,
  generations: ${generations},
  episodes: ${generations * pairs * 2 * COMMAND_GYM_SCENARIOS.length},
  fitness: ${Number(bestBench.fitness.toFixed(3))},
  uprightRate: ${Number(bestBench.uprightRate.toFixed(4))},
  meanHandErrM: ${Number(bestBench.meanHandErrM.toFixed(4))},
  meanTorsoErrDeg: ${Number(bestBench.meanTorsoErrDeg.toFixed(2))},
  meanComMargin: ${Number(bestBench.meanComMargin.toFixed(4))},
});

const HUMAN_COMMAND_WEIGHTS_B64 = '${b64}';
export const HUMAN_COMMAND_WEIGHTS = decodeCommandWeightsBase64(HUMAN_COMMAND_WEIGHTS_B64);
`;
  fs.writeFileSync(path.join(ROOT, 'js/models/human-command-weights.js'), jsOut);
  fs.writeFileSync(
    path.join(ROOT, 'assets/crew/human-command-weights.bin'),
    Buffer.from(bestWeights.buffer, bestWeights.byteOffset, bestWeights.byteLength),
  );
  const report = {
    trainedAt: new Date().toISOString(),
    durationS: Number(((Date.now() - t0) / 1000).toFixed(2)),
    topology: [CMD_OBS_DIM, CMD_H1, CMD_H2, CMD_ACT_DIM],
    weightFloats: CMD_WEIGHT_FLOATS,
    generations,
    pairs,
    totalEpisodes: generations * pairs * 2 * COMMAND_GYM_SCENARIOS.length,
    scenarios: COMMAND_GYM_SCENARIOS,
    zeroBaseline: zeroBench,
    pretrainStageA: pretrainBench,
    bestTrained: bestBench,
    history,
  };
  fs.writeFileSync(path.join(ROOT, 'assets/crew/human-command-training-report.json'), JSON.stringify(report, null, 2));

  console.log('\n=== Command Policy Training Complete ===');
  for (const [sc, m] of Object.entries(bestBench.perScenario)) {
    console.log(`  ${sc.padEnd(20)} up=${(m.up * 100).toFixed(0)}% | handErr=${(m.handErrM * 100).toFixed(1)}cm | torsoErr=${m.torsoErrDeg.toFixed(1)}deg | comM=${m.comMargin.toFixed(3)}`);
  }
}
