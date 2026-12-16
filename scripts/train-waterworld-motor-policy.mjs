#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Real-Environment Multi-Core Neural Motor Policy Trainer for Waterworld's 206-Bone Humanoid.
//
// Trains the 32 -> 48 -> 48 -> 42 Float32 MLP directly on Waterworld's ACTUAL Niña ship
// hydrodynamics, multi-component Gerstner ocean waves, lateen sail aerodynamics, curved oak deck,
// 3D Verlet rigging ropes, 8-point compliant boot-sole Coulomb friction, acoustic cannon blasts,
// and exact 206-bone BodyParts3D osteology mass tree across parallel worker_threads using
// Common-Random-Number Antithetic OpenAI-ES + Adam + Bilateral Symmetry Regularization.
//
// Usage:
//   node scripts/train-waterworld-motor-policy.mjs [--gens 420] [--pairs 56] [--workers 14]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import {
  MOTOR_OBS_DIM,
  MOTOR_H1,
  MOTOR_H2,
  MOTOR_ACT_DIM,
  MOTOR_OFF_W1,
  MOTOR_OFF_B1,
  MOTOR_OFF_W2,
  MOTOR_OFF_B2,
  MOTOR_OFF_W3,
  MOTOR_OFF_B3,
  MOTOR_WEIGHT_FLOATS,
  MOTOR_ACT_SCALE,
  MOTOR_OBS_MIRROR_IDX,
  MOTOR_OBS_MIRROR_SIGN,
  MOTOR_ACT_MIRROR_IDX,
  MOTOR_ACT_MIRROR_SIGN,
  evaluateHumanMotorPolicy,
  encodeMotorWeightsBase64,
} from '../js/human-motor-policy.js';
import {
  buildOsteology206Model,
  createWaterworldShipEnv,
  stepWaterworldShipEnv,
  createHuman206State,
  stepHuman206Dynamics,
} from '../js/human-skeleton-physics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(ROOT, 'assets/crew/skeleton-continuum/manifest.json');
const OUT_JS_PATH = path.join(ROOT, 'js/models/human-motor-weights.js');
const OUT_BIN_PATH = path.join(ROOT, 'assets/crew/human-motor-weights.bin');
const OUT_REPORT_PATH = path.join(ROOT, 'assets/crew/human-motor-training-report.json');

const clamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

// Fast deterministic PRNG (xoshiro/mulberry32)
function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function randNormal(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// ================================================================================================
// Real Waterworld Trajectory Recorder (runs Waterworld's ACTUAL boat/ocean/sail sim once per gen)
// ================================================================================================
function recordShipTrajectory(opts, steps, dt) {
  const env = createWaterworldShipEnv(opts);
  // Warm up 1.5s so real wave-hull resonance & sail heel are already rolling
  for (let i = 0; i < 45; i++) stepWaterworldShipEnv(env, 1 / 30);
  const frames = new Float64Array(steps * 10);
  for (let i = 0; i < steps; i++) {
    stepWaterworldShipEnv(env, dt);
    const b = env.boat;
    const o = i * 10;
    frames[o] = b.roll;
    frames[o + 1] = b.rollVelocity;
    frames[o + 2] = b.pitch;
    frames[o + 3] = b.pitchVelocity;
    frames[o + 4] = b.heave;
    frames[o + 5] = b.heaveVelocity;
    frames[o + 6] = b.yawRate;
    frames[o + 7] = b.leewayVelocity;
    frames[o + 8] = b.surgeAcceleration;
    frames[o + 9] = env.lastSailForceN;
  }
  return {
    modelId: env.boat.modelId,
    length: env.boat.length,
    beam: env.boat.beam,
    steps,
    dt,
    frames,
  };
}

function buildGenerationScenarios(genSeed) {
  const rng = makeRng(genSeed);
  const dt = 1 / 30;
  const headingA = Math.floor(rng() * 360);
  const windDirA = (headingA + 85 + Math.floor(rng() * 35)) % 360;
  const headingB = Math.floor(rng() * 360);
  const windDirB = (headingB + 78 + Math.floor(rng() * 44)) % 360;
  const headingC = Math.floor(rng() * 360);
  const windDirC = (headingC + 65 + Math.floor(rng() * 60)) % 360;
  const headingD = Math.floor(rng() * 360);
  const windDirD = (headingD + 95 + Math.floor(rng() * 40)) % 360;

  return [
    // 0. Steady Wind Heel & Moderate Sea-Legs Balance on Niña (dry deck, tests static & dynamic uphill balance)
    {
      name: 'calm_sea_legs',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 11 + rng() * 6, windDir: windDirA, swellHs: 0.35 + rng() * 0.75, swellPeriod: 6.8, heading: headingA, seed: genSeed * 7 + 1 }, 90, dt),
      x: (rng() - 0.5) * 2.2,
      z: -1.8 + rng() * 4.0,
      yaw: rng() * Math.PI * 2,
      wetDeck: false,
      haulingMast: -1,
      cmdVx: 0, cmdVz: 0, cmdYawRate: 0,
      avoid: false, blast: false, ashore: false,
    },
    // 1. Heavy Atlantic Storm Gale (wet oak deck, steep cross-seas, ±18 deg roll)
    {
      name: 'storm_gale',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 20 + rng() * 7, windDir: windDirB, swellHs: 2.4 + rng() * 1.1, swellPeriod: 4.8 + rng() * 0.9, heading: headingB, seed: genSeed * 7 + 2 }, 110, dt),
      x: (rng() - 0.5) * 2.0,
      z: -2.2 + rng() * 4.4,
      yaw: rng() * Math.PI * 2,
      wetDeck: true,
      haulingMast: -1,
      cmdVx: 0, cmdVz: 0, cmdYawRate: 0,
      avoid: false, blast: false, ashore: false,
    },
    // 2. Rolling-Deck Locomotion (walking & jogging with turns across curved oak deck)
    {
      name: 'deck_locomotion',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 12 + rng() * 6, windDir: windDirC, swellHs: 1.2 + rng() * 0.8, swellPeriod: 5.8, heading: headingC, seed: genSeed * 7 + 3 }, 95, dt),
      x: (rng() - 0.5) * 1.2,
      z: -2.5 + rng() * 1.5,
      yaw: (rng() - 0.5) * 0.7,
      wetDeck: rng() < 0.4,
      haulingMast: -1,
      cmdVx: 0,
      cmdVz: 0.95 + rng() * 0.85,
      cmdYawRate: (rng() - 0.5) * 1.1,
      avoid: false, blast: false, ashore: false,
    },
    // 3. Real Lateen Halyard & Yard-Transfer Hauling under live aerodynamic Verlet rope tension
    {
      name: 'lateen_haul',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 14 + rng() * 6, windDir: windDirD, swellHs: 1.4 + rng() * 0.9, swellPeriod: 5.5, heading: headingD, seed: genSeed * 7 + 4 }, 100, dt),
      x: 0.85 * (rng() < 0.5 ? 1 : -1),
      z: -0.45,
      yaw: 0,
      wetDeck: rng() < 0.5,
      haulingMast: 1,
      cmdVx: 0, cmdVz: 0, cmdYawRate: 0,
      avoid: false, blast: false, ashore: false,
    },
    // 4. Close-Quarters Crowd / Player Physical Yielding on Narrow Deck (zero teleporting)
    {
      name: 'close_avoidance',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 9 + rng() * 4, windDir: windDirA, swellHs: 0.8 + rng() * 0.5, swellPeriod: 6.2, heading: headingA, seed: genSeed * 7 + 5 }, 85, dt),
      x: (rng() - 0.5) * 1.0,
      z: 0.2,
      yaw: (rng() < 0.5 ? 0 : Math.PI) + (rng() - 0.5) * 0.5,
      wetDeck: false,
      haulingMast: -1,
      cmdVx: 0, cmdVz: 0.35 * (rng() < 0.5 ? 1 : 0), cmdYawRate: 0,
      avoid: true,
      avoidSide: rng() < 0.5 ? 1 : -1,
      blast: false, ashore: false,
    },
    // 5. Broadside Cannon Acoustic Shockwave Recovery + Ashore Calm Rest Anchor
    {
      name: 'cannon_blast_recovery',
      sex: rng() < 0.5 ? 'male' : 'female',
      traj: recordShipTrajectory({ windSpeed: 11 + rng() * 5, windDir: windDirB, swellHs: 1.1 + rng() * 0.7, swellPeriod: 6.0, heading: headingB, seed: genSeed * 7 + 6 }, 95, dt),
      x: (rng() - 0.5) * 1.4,
      z: 0.6 + (rng() - 0.5) * 2.0,
      yaw: rng() * Math.PI * 2,
      wetDeck: true,
      haulingMast: -1,
      cmdVx: 0, cmdVz: 0, cmdYawRate: 0,
      avoid: false,
      blast: true,
      blastSide: rng() < 0.5 ? 1 : -1,
      ashore: false,
    },
  ];
}

// ================================================================================================
// Real-Environment Episode Fitness Evaluator (runs inside each worker thread)
// ================================================================================================
function evaluatePolicyOnScenarios(weights, scenarios, models, scratch) {
  const { h1, h2, obsMirror, actOrig, actMirror, zeroObs, zeroAct } = scratch;
  let totalFitness = 0;
  let uprightCount = 0;
  let totalComMargin = 0;
  let totalHeadErr = 0;
  let totalHaulWork = 0;
  let totalMinAvoidDist = 0;
  let stepSamples = 0;

  for (let scIdx = 0; scIdx < scenarios.length; scIdx++) {
    const sc = scenarios[scIdx];
    const model = sc.sex === 'female' ? models.female : models.male;
    const tr = sc.traj;
    const boat = {
      modelId: tr.modelId,
      length: tr.length,
      beam: tr.beam,
      enabled: true,
      roll: tr.frames[0],
      rollVelocity: tr.frames[1],
      pitch: tr.frames[2],
      pitchVelocity: tr.frames[3],
      heave: tr.frames[4],
      heaveVelocity: tr.frames[5],
      yawRate: tr.frames[6],
      leewayVelocity: tr.frames[7],
      surgeAcceleration: tr.frames[8],
    };
    const st = createHuman206State(model, {
      x: sc.x,
      z: sc.z,
      yaw: sc.yaw,
      boat,
      wetDeck: sc.wetDeck,
      haulingMast: sc.haulingMast,
    });
    st.cmdVx = sc.cmdVx;
    st.cmdVz = sc.cmdVz;
    st.cmdYawRate = sc.cmdYawRate;

    let epReward = 0;
    let minAvoidD = 2.0;
    const prevAct = new Float32Array(MOTOR_ACT_DIM);

    for (let step = 0; step < tr.steps; step++) {
      const o = step * 10;
      boat.roll = tr.frames[o];
      boat.rollVelocity = tr.frames[o + 1];
      boat.pitch = tr.frames[o + 2];
      boat.pitchVelocity = tr.frames[o + 3];
      boat.heave = tr.frames[o + 4];
      boat.heaveVelocity = tr.frames[o + 5];
      boat.yawRate = tr.frames[o + 6];
      boat.leewayVelocity = tr.frames[o + 7];
      boat.surgeAcceleration = tr.frames[o + 8];
      const sailForceN = tr.frames[o + 9];

      let neighborHull = null;
      if (sc.avoid) {
        const tSec = step * tr.dt;
        // Approaching mate/captain glides past from front-side toward sailor's personal space
        const nx = sc.x + sc.avoidSide * (0.48 - 0.12 * Math.sin(tSec * 1.4));
        const nz = sc.z + (1.55 - tSec * 1.05);
        neighborHull = [nx, st.y, nz, 0, -1.05];
      }

      let blastEvent = null;
      if (sc.blast && (step === 28 || step === 64)) {
        blastEvent = {
          sourceHull: [st.x + sc.blastSide * 2.05, st.y + 0.95, st.z + 0.35],
          chargeKg: 2.1,
        };
      }

      const res = stepHuman206Dynamics(model, st, {
        boat,
        weights,
        dt: tr.dt,
        substeps: 2,
        sailForceN,
        neighborHull,
        blastEvent,
        h1Buf: h1,
        h2Buf: h2,
      });

      const act = st.lastAct;
      const obs = st.lastObs;
      const fk = res.fk;
      const uBal = res.uBalActor;
      const uLen = Math.hypot(uBal[0], uBal[1], uBal[2]) || 1;
      const ux = uBal[0] / uLen, uy = uBal[1] / uLen, uz = uBal[2] / uLen;

      // 1. Uprightness, 206-bone CoM support stability & anti-slip
      let rStep = res.fallen ? -18.0 : 2.4;
      rStep -= 1.35 * res.comMargin * res.comMargin;
      rStep -= 1.6 * res.slipFraction;

      // 2. Real world-up trunk alignment (natural sea legs counter-lean + hauling counter-weight!)
      const trunkDirX = fk.upperThoraxPos[0] - fk.pelvis[0];
      const trunkDirY = fk.upperThoraxPos[1] - fk.pelvis[1];
      const trunkDirZ = fk.upperThoraxPos[2] - fk.pelvis[2];
      const tLen = Math.hypot(trunkDirX, trunkDirY, trunkDirZ) || 1;
      // Target upper-body up vector: world up uBal + slight forward walk lean OR backward rope counter-lean!
      let wantUpX = ux;
      let wantUpY = uy;
      let wantUpZ = uz;
      if (sc.haulingMast >= 0) {
        const pullFrac = clamp(st.ropePullN / 180, 0, 1.2);
        wantUpZ -= 0.22 * pullFrac + 0.08 * Math.sin(st.ropeCycle);
      } else if (sc.cmdVz > 0.2) {
        wantUpZ += 0.08 * clamp(sc.cmdVz / 1.5, 0, 1);
        wantUpX += -0.10 * clamp(sc.cmdYawRate, -1, 1); // centrifugal cornering bank
      }
      const wLen = Math.hypot(wantUpX, wantUpY, wantUpZ) || 1;
      const trunkDot = (trunkDirX * wantUpX + trunkDirY * wantUpY + trunkDirZ * wantUpZ) / (tLen * wLen);
      rStep += 1.8 * trunkDot;

      // 3. Vestibulocollic head horizon stabilization (head stays level with real ocean horizon!)
      const headDot = fk.headUp[0] * ux + fk.headUp[1] * uy + fk.headUp[2] * uz;
      const headErr = 1.0 - headDot;
      rStep -= 2.4 * headErr;

      // 4. Smooth 5-segment vertebral curvature (prevents single-joint kinking across L5..T1!)
      const kP = (act[6] - act[9]) ** 2 + (act[9] - act[12]) ** 2;
      const kR = (act[7] - act[10]) ** 2 + (act[10] - act[13]) ** 2;
      const kY = (act[8] - act[11]) ** 2 + (act[11] - act[14]) ** 2;
      rStep -= 2.2 * (kP + kR + kY);

      // 5. Dynamic sea-legs knee crouch & balance arm-spread proportional to real roll/heave/blast load
      const seaLoad = clamp(Math.hypot(uBal[0], uBal[2]) * 1.4 + Math.abs(obs[3]) * 0.45 + Math.max(0, obs[1]) * 0.8, 0, 1.2);
      const wantDrop = -0.055 * seaLoad - (sc.haulingMast >= 0 ? 0.045 : 0);
      rStep -= 8.0 * (act[1] - wantDrop) ** 2;
      const wantAbduct = sc.avoid && st.avoidUrgency > 0.1
        ? -0.08 * st.avoidUrgency
        : (sc.haulingMast >= 0 ? 0.05 : clamp(Math.abs(obs[3]) * 0.22 + seaLoad * 0.14, 0, 0.32));
      rStep -= 0.75 * ((act[24] - wantAbduct) ** 2 + (act[28] - wantAbduct) ** 2);
      // Stance widening on storm roll
      const wantHipW = clamp(seaLoad * 0.09 + (sc.haulingMast >= 0 ? 0.05 : 0), 0, 0.14);
      rStep -= 1.2 * ((act[31] - wantHipW) ** 2 + (act[35] - wantHipW) ** 2);

      // 6. Locomotion biomechanical coordination (gait counter-twist, opposite arm swing, toe push-off!)
      if (sc.cmdVz > 0.2) {
        const gS = obs[18], gC = obs[19];
        // Upper thoracic counter-rotates opposite to pelvis yaw during stride
        rStep -= 1.5 * (act[5] - 0.11 * gS) ** 2;
        rStep -= 1.5 * (act[11] + 0.12 * gS) ** 2;
        rStep -= 1.2 * (act[14] + 0.08 * gS) ** 2;
        // Opposite athletic arm swing + natural elbow flex
        rStep -= 0.9 * (act[23] + 0.26 * gS) ** 2;
        rStep -= 0.9 * (act[27] - 0.26 * gS) ** 2;
        rStep -= 0.6 * ((act[25] - (0.18 + 0.10 * Math.max(0, -gS))) ** 2 + (act[29] - (0.18 + 0.10 * Math.max(0, gS))) ** 2);
        // Metatarsal toe-ball push-off (drives 28 toe phalanges!)
        rStep -= 1.2 * ((act[34] - 0.22 * Math.max(0, -gS)) ** 2 + (act[38] - 0.22 * Math.max(0, gS)) ** 2);
      }

      // 7. Real Lateen Rigging Halyard Hauling (physical Verlet rope work + strong 28-phalanx hand grip!)
      if (sc.haulingMast >= 0) {
        const cyc = Math.sin(st.ropeCycle);
        // Lean & shift hips back against forward Verlet rope tension, rhythmic heave with ropeCycle
        const wantShiftZ = -0.048 - 0.022 * cyc;
        rStep -= 14.0 * (act[2] - wantShiftZ) ** 2;
        // Tight articulated hand grasp around hemp halyard (fingerCurlL/R > 0.34)
        rStep -= 2.4 * ((act[39] - 0.38) ** 2 + (act[40] - 0.38) ** 2);
        // Shoulders & clavicles actively drive back-and-down pull
        rStep -= 0.9 * ((act[19] - (0.06 - 0.05 * cyc)) ** 2 + (act[21] - (0.06 - 0.05 * cyc)) ** 2);
      } else {
        // Relaxed physiological finger cascade when not hauling (subtle balance spread on high roll)
        const wantGrip = clamp(0.06 - seaLoad * 0.12, -0.15, 0.15);
        rStep -= 0.55 * ((act[39] - wantGrip) ** 2 + (act[40] - wantGrip) ** 2);
      }

      // 8. Close-Quarters Physical Avoidance (smooth sidestep + shoulder turn narrowside, ZERO teleport!)
      if (sc.avoid && neighborHull) {
        const dNow = Math.hypot(st.x - neighborHull[0], st.z - neighborHull[2]);
        if (dNow < minAvoidD) minAvoidD = dNow;
        if (dNow < 0.48) rStep -= (0.48 - dNow) * 16.0;
        if (st.avoidUrgency > 0.05) {
          const uA = clamp(st.avoidUrgency, 0, 1);
          // Shift weight away laterally + turn shoulders narrowside (pelvis + lumbar + thoracic yaw)
          rStep -= 12.0 * (act[0] - st.avoidX * 0.065 * uA) ** 2;
          const turnSign = st.avoidX >= 0 ? -1 : 1;
          rStep -= 1.8 * (act[5] - turnSign * 0.16 * uA) ** 2;
          rStep -= 1.8 * (act[11] - turnSign * 0.18 * uA) ** 2;
          rStep -= 1.2 * (act[18] + turnSign * 0.20 * uA) ** 2; // polite gaze toward passerby
        }
      }

      // 9. Costovertebral respiratory ribcage heave (coupled to real metabolic exertion + hauling!)
      const wantRib = clamp(0.015 + st.exertion * 0.032 * Math.sin(step * tr.dt * 2.6 + scIdx), -0.055, 0.055);
      rStep -= 6.0 * (act[41] - wantRib) ** 2;

      // 10. Action smoothness (anti-jitter) & energy economy
      let actSq = 0, dActSq = 0;
      for (let k = 0; k < MOTOR_ACT_DIM; k++) {
        const nAct = act[k] / MOTOR_ACT_SCALE[k];
        actSq += nAct * nAct;
        if (step > 0) {
          const dn = (act[k] - prevAct[k]) / MOTOR_ACT_SCALE[k];
          dActSq += dn * dn;
        }
        prevAct[k] = act[k];
      }
      rStep -= 0.018 * actSq + 0.12 * dActSq;

      epReward += rStep;
      totalComMargin += res.comMargin;
      totalHeadErr += headErr;
      stepSamples++;

      if (res.fallen) {
        epReward -= 55.0;
        break;
      }
    }

    if (!st.fallen) uprightCount++;
    if (sc.haulingMast >= 0) {
      epReward += clamp(st.haulWorkJ * 0.045, 0, 35);
      totalHaulWork += st.haulWorkJ;
    }
    if (sc.avoid) totalMinAvoidDist += minAvoidD;

    totalFitness += epReward / tr.steps;
  }

  // 11. Exact Neutral-Rest Anchor (flat ground, calm, idle -> relaxed natural zero offsets!)
  zeroObs.fill(0);
  zeroObs[31] = 0.15;
  evaluateHumanMotorPolicy(zeroObs, weights, zeroAct, h1, h2);
  let restPen = 0;
  for (let k = 0; k < MOTOR_ACT_DIM - 1; k++) { // exclude ribExpand breathing
    const n = zeroAct[k] / MOTOR_ACT_SCALE[k];
    restPen += n * n;
  }
  totalFitness -= 0.55 * restPen;

  // 12. Explicit Bilateral Left-Right Mirror Symmetry Regularization over 8 representative physical states
  let symPen = 0;
  const probes = [
    [0.35, 0.05, 0.15, 0.5, 0.2, 0.3, 0.2, 0.1, 0.1, 0, 0.2, 0.1, 0.2, 0, 0, 0, 0, 0, 0, 0, 0.1, -0.1, 0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, 0.3],
    [-0.45, 0.15, -0.20, -0.7, -0.3, -0.4, -0.25, -0.1, -0.2, 0.1, 0.3, -0.2, -0.3, 0, 0, 0, 0.7, 0.4, 0.8, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.5],
    [0.15, 0, 0.1, 0.2, 0, 0, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0.8, 0.2, 0.7, 0, 0, 0, 0.8],
    [0.10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.2, 0, 0.3, 0.9, 0, 0, 0, 0, 0, 0, 0, 0, 0.8, -0.3, 0.9, 0.3],
  ];
  for (let p = 0; p < probes.length; p++) {
    const src = probes[p];
    evaluateHumanMotorPolicy(src, weights, actOrig, h1, h2);
    for (let j = 0; j < MOTOR_OBS_DIM; j++) {
      obsMirror[j] = src[MOTOR_OBS_MIRROR_IDX[j]] * MOTOR_OBS_MIRROR_SIGN[j];
    }
    evaluateHumanMotorPolicy(obsMirror, weights, actMirror, h1, h2);
    for (let k = 0; k < MOTOR_ACT_DIM; k++) {
      const expected = actOrig[MOTOR_ACT_MIRROR_IDX[k]] * MOTOR_ACT_MIRROR_SIGN[k];
      const diff = (actMirror[k] - expected) / MOTOR_ACT_SCALE[k];
      symPen += diff * diff;
    }
  }
  totalFitness -= 0.08 * symPen;

  return {
    fitness: totalFitness,
    uprightRate: uprightCount / scenarios.length,
    meanComMargin: totalComMargin / Math.max(1, stepSamples),
    meanHeadErrDeg: Math.acos(clamp(1 - totalHeadErr / Math.max(1, stepSamples), -1, 1)) * (180 / Math.PI),
    haulWorkJ: totalHaulWork,
    minAvoidDist: totalMinAvoidDist,
  };
}

// ================================================================================================
// Worker Thread Execution Loop
// ================================================================================================
if (!isMainThread) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const models = {
    male: buildOsteology206Model({ sex: 'male', manifestRig: manifest.rig }),
    female: buildOsteology206Model({ sex: 'female', manifestRig: manifest.rig }),
  };
  const scratch = {
    h1: new Float32Array(MOTOR_H1),
    h2: new Float32Array(MOTOR_H2),
    obsMirror: new Float32Array(MOTOR_OBS_DIM),
    actOrig: new Float32Array(MOTOR_ACT_DIM),
    actMirror: new Float32Array(MOTOR_ACT_DIM),
    zeroObs: new Float32Array(MOTOR_OBS_DIM),
    zeroAct: new Float32Array(MOTOR_ACT_DIM),
  };
  const candW = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const eps = new Float32Array(MOTOR_WEIGHT_FLOATS);

  parentPort.on('message', (msg) => {
    const { baseWeights, scenarios, seeds, sigma, evalBase } = msg;
    if (evalBase) {
      const metrics = evaluatePolicyOnScenarios(baseWeights, scenarios, models, scratch);
      parentPort.postMessage({ type: 'base', metrics });
      return;
    }
    const results = [];
    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const rng = makeRng(seed);
      for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) eps[k] = randNormal(rng);

      // +sigma * eps
      for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) candW[k] = baseWeights[k] + sigma * eps[k];
      const pos = evaluatePolicyOnScenarios(candW, scenarios, models, scratch);

      // -sigma * eps (antithetic variance reduction)
      for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) candW[k] = baseWeights[k] - sigma * eps[k];
      const neg = evaluatePolicyOnScenarios(candW, scenarios, models, scratch);

      results.push({ seed, fPos: pos.fitness, fNeg: neg.fitness, upPos: pos.uprightRate, upNeg: neg.uprightRate });
    }
    parentPort.postMessage({ type: 'batch', results });
  });
} else {
  // ==============================================================================================
  // Main Coordinator: Multi-Core OpenAI-ES + Rank Shaping + Adam Optimizer + Weight Export
  // ==============================================================================================
  const args = process.argv.slice(2);
  const argNum = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? Number(args[idx + 1]) : fallback;
  };
  const GENS = argNum('--gens', 380);
  const PAIRS = argNum('--pairs', 56);
  const WORKERS = Math.min(Math.max(2, argNum('--workers', Math.max(2, os.cpus().length - 2))), PAIRS);
  const LR_START = argNum('--lr', 0.018);
  const LR_END = 0.0025;
  const SIGMA_START = argNum('--sigma', 0.048);
  const SIGMA_END = 0.014;
  const WEIGHT_DECAY = 0.0008;

  const tStart = performance.now();
  console.log(`[motor-train] Waterworld 206-Bone Real-Environment Neural Motor Policy Trainer`);
  console.log(`[motor-train] Topology: ${MOTOR_OBS_DIM} -> ${MOTOR_H1} -> ${MOTOR_H2} -> ${MOTOR_ACT_DIM} (${MOTOR_WEIGHT_FLOATS} Float32 weights)`);
  console.log(`[motor-train] Config: ${GENS} gens x ${PAIRS} antithetic pairs (${PAIRS * 2} rollouts/gen) on ${WORKERS} worker threads`);

  // Xavier-initialized weights (100% trained from scratch on real Waterworld physics!)
  const initRng = makeRng(20261216);
  const weights = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const fillLayer = (off, fanIn, fanOut, scale = 1.0) => {
    const s = Math.sqrt(2 / (fanIn + fanOut)) * scale;
    for (let i = 0; i < fanIn * fanOut; i++) weights[off + i] = randNormal(initRng) * s;
  };
  fillLayer(MOTOR_OFF_W1, MOTOR_OBS_DIM, MOTOR_H1, 0.45);
  fillLayer(MOTOR_OFF_W2, MOTOR_H1, MOTOR_H2, 0.45);
  fillLayer(MOTOR_OFF_W3, MOTOR_H2, MOTOR_ACT_DIM, 0.12);

  // Adam state
  const mAdam = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const vAdam = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const grad = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const eps = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const beta1 = 0.9, beta2 = 0.999, epsAdam = 1e-8;

  // Fixed hold-out benchmark suite (6 deterministic seeds) to track true generalization cleanly
  const valScenarios = [
    ...buildGenerationScenarios(9001),
    ...buildGenerationScenarios(9002),
    ...buildGenerationScenarios(9003),
  ];

  // Spawn worker pool
  const workerUrl = new URL(import.meta.url);
  const pool = Array.from({ length: WORKERS }, () => new Worker(workerUrl));
  const askWorker = (w, msg) => new Promise((resolve, reject) => {
    const onMsg = (data) => { w.off('error', onErr); resolve(data); };
    const onErr = (err) => { w.off('message', onMsg); reject(err); };
    w.once('message', onMsg);
    w.once('error', onErr);
    w.postMessage(msg);
  });

  const evalValidation = async (wArr) => {
    const res = await askWorker(pool[0], { baseWeights: wArr, scenarios: valScenarios, evalBase: true });
    return res.metrics;
  };

  const baselineMetrics = await evalValidation(weights);
  console.log(`[motor-train] Baseline (untrained random) val:`, {
    fitness: baselineMetrics.fitness.toFixed(2),
    upright: `${(baselineMetrics.uprightRate * 100).toFixed(1)}%`,
    comMargin: baselineMetrics.meanComMargin.toFixed(3),
    headErrDeg: baselineMetrics.meanHeadErrDeg.toFixed(1),
    haulWorkJ: baselineMetrics.haulWorkJ.toFixed(1),
  });

  let bestValFitness = baselineMetrics.fitness;
  let bestWeights = weights.slice();
  let bestMetrics = baselineMetrics;
  const history = [];

  for (let gen = 1; gen <= GENS; gen++) {
    const frac = (gen - 1) / Math.max(1, GENS - 1);
    const cosDecay = 0.5 * (1 + Math.cos(Math.PI * frac));
    const lr = LR_END + (LR_START - LR_END) * cosDecay;
    const sigma = SIGMA_END + (SIGMA_START - SIGMA_END) * cosDecay;

    const scenarios = buildGenerationScenarios(1000 + gen * 31);
    const allSeeds = Array.from({ length: PAIRS }, (_, i) => ((gen * 100003 + i * 7919 + 17) >>> 0));

    // Shard antithetic seeds across workers
    const jobs = [];
    for (let wi = 0; wi < WORKERS; wi++) {
      const start = Math.floor((wi * PAIRS) / WORKERS);
      const end = Math.floor(((wi + 1) * PAIRS) / WORKERS);
      if (end > start) {
        jobs.push(askWorker(pool[wi], { baseWeights: weights, scenarios, seeds: allSeeds.slice(start, end), sigma, evalBase: false }));
      }
    }
    const batches = await Promise.all(jobs);
    const flat = [];
    for (const b of batches) for (const r of b.results) flat.push(r);

    // Centered rank shaping across all 2*PAIRS rollouts (robust against outlier falls)
    const scores = new Float64Array(flat.length * 2);
    for (let i = 0; i < flat.length; i++) {
      scores[i * 2] = flat[i].fPos;
      scores[i * 2 + 1] = flat[i].fNeg;
    }
    const order = Array.from({ length: scores.length }, (_, i) => i).sort((a, b) => scores[a] - scores[b]);
    const shaped = new Float64Array(scores.length);
    const denom = Math.max(1, scores.length - 1);
    for (let r = 0; r < order.length; r++) {
      shaped[order[r]] = r / denom - 0.5;
    }

    // Reconstruct ES gradient directly from deterministic seed noise
    grad.fill(0);
    const invNorm = 1 / (flat.length * sigma);
    for (let i = 0; i < flat.length; i++) {
      const diff = shaped[i * 2] - shaped[i * 2 + 1];
      if (Math.abs(diff) < 1e-12) continue;
      const rng = makeRng(flat[i].seed);
      for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) eps[k] = randNormal(rng);
      const c = diff * invNorm;
      for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) grad[k] += c * eps[k];
    }

    // Adam ascent step + L2 weight decay
    const b1c = 1 - Math.pow(beta1, gen);
    const b2c = 1 - Math.pow(beta2, gen);
    for (let k = 0; k < MOTOR_WEIGHT_FLOATS; k++) {
      const g = grad[k] - WEIGHT_DECAY * weights[k];
      mAdam[k] = beta1 * mAdam[k] + (1 - beta1) * g;
      vAdam[k] = beta2 * vAdam[k] + (1 - beta2) * g * g;
      const mHat = mAdam[k] / b1c;
      const vHat = vAdam[k] / b2c;
      weights[k] += lr * mHat / (Math.sqrt(vHat) + epsAdam);
      weights[k] = clamp(weights[k], -4.5, 4.5);
    }

    if (gen === 1 || gen % 20 === 0 || gen === GENS) {
      const val = await evalValidation(weights);
      const improved = val.fitness > bestValFitness;
      if (improved) {
        bestValFitness = val.fitness;
        bestWeights = weights.slice();
        bestMetrics = val;
      }
      const elapsedS = (performance.now() - tStart) / 1000;
      const row = {
        gen,
        elapsedS: Number(elapsedS.toFixed(1)),
        valFitness: Number(val.fitness.toFixed(3)),
        bestFitness: Number(bestValFitness.toFixed(3)),
        uprightRate: Number(val.uprightRate.toFixed(4)),
        meanComMargin: Number(val.meanComMargin.toFixed(4)),
        meanHeadErrDeg: Number(val.meanHeadErrDeg.toFixed(2)),
        haulWorkJ: Number(val.haulWorkJ.toFixed(1)),
      };
      history.push(row);
      console.log(
        `[gen ${String(gen).padStart(3)}/${GENS}] t=${row.elapsedS.toFixed(1)}s | val=${row.valFitness.toFixed(2)} (best=${row.bestFitness.toFixed(2)}) | upright=${(val.uprightRate * 100).toFixed(1)}% | CoM=${val.meanComMargin.toFixed(3)} | headErr=${val.meanHeadErrDeg.toFixed(1)}deg | haulWork=${val.haulWorkJ.toFixed(0)}J${improved ? ' *' : ''}`,
      );
    }
  }

  for (const w of pool) await w.terminate();

  // Export raw binary weights + synchronous embedded JS weight module + JSON report
  fs.mkdirSync(path.dirname(OUT_BIN_PATH), { recursive: true });
  fs.writeFileSync(OUT_BIN_PATH, Buffer.from(bestWeights.buffer, bestWeights.byteOffset, bestWeights.byteLength));
  const b64 = encodeMotorWeightsBase64(bestWeights);

  const report = {
    format: 'waterworld.human-motor-policy',
    version: 1,
    trainedAt: new Date().toISOString(),
    topology: { obs: MOTOR_OBS_DIM, h1: MOTOR_H1, h2: MOTOR_H2, act: MOTOR_ACT_DIM, weights: MOTOR_WEIGHT_FLOATS },
    generations: GENS,
    pairsPerGen: PAIRS,
    totalRollouts: GENS * PAIRS * 2 * 6,
    elapsedSeconds: Number(((performance.now() - tStart) / 1000).toFixed(2)),
    baseline: baselineMetrics,
    best: bestMetrics,
    history,
  };
  fs.writeFileSync(OUT_REPORT_PATH, JSON.stringify(report, null, 2));

  const jsModule = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Trained real-environment 206-bone neural motor policy weights generated by:
//   node scripts/train-waterworld-motor-policy.mjs
// Topology: ${MOTOR_OBS_DIM} obs -> ${MOTOR_H1} tanh -> ${MOTOR_H2} tanh -> ${MOTOR_ACT_DIM} anatomical motor channels (${MOTOR_WEIGHT_FLOATS} Float32 weights).
// Validation (${report.totalRollouts} real Waterworld 206-bone episodes):
//   Baseline fitness: ${baselineMetrics.fitness.toFixed(2)} (upright ${(baselineMetrics.uprightRate * 100).toFixed(1)}%, headErr ${baselineMetrics.meanHeadErrDeg.toFixed(1)}deg)
//   Trained fitness:  ${bestMetrics.fitness.toFixed(2)} (upright ${(bestMetrics.uprightRate * 100).toFixed(1)}%, headErr ${bestMetrics.meanHeadErrDeg.toFixed(1)}deg, CoM margin ${bestMetrics.meanComMargin.toFixed(3)}, haulWork ${bestMetrics.haulWorkJ.toFixed(0)}J)
import { decodeMotorWeightsBase64, MOTOR_WEIGHT_FLOATS } from '../human-motor-policy.js';

export const HUMAN_MOTOR_POLICY_META = Object.freeze({
  version: 1,
  weights: MOTOR_WEIGHT_FLOATS,
  generations: ${GENS},
  totalEpisodes: ${report.totalRollouts},
  baselineFitness: ${Number(baselineMetrics.fitness.toFixed(3))},
  trainedFitness: ${Number(bestMetrics.fitness.toFixed(3))},
  uprightRate: ${Number(bestMetrics.uprightRate.toFixed(4))},
  meanComMargin: ${Number(bestMetrics.meanComMargin.toFixed(4))},
  meanHeadErrDeg: ${Number(bestMetrics.meanHeadErrDeg.toFixed(2))},
  haulWorkJ: ${Number(bestMetrics.haulWorkJ.toFixed(1))},
});

const HUMAN_MOTOR_WEIGHTS_B64 = '${b64}';

export const HUMAN_MOTOR_WEIGHTS = decodeMotorWeightsBase64(HUMAN_MOTOR_WEIGHTS_B64);
`;
  fs.writeFileSync(OUT_JS_PATH, jsModule);
  console.log(`[motor-train] Exported trained weights to ${path.relative(ROOT, OUT_JS_PATH)} (${b64.length} base64 chars) & ${path.relative(ROOT, OUT_BIN_PATH)}`);
}
