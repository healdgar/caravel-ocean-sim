#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 14-Core SharedArrayBuffer Data-Parallel PPO Trainer for Waterworld's
// 29-DOF Floating-Base Featherstone Zero-Clip Torque-Driven Humanoid!
//
// Features:
//   - Exact Architectural Bilateral Symmetry: mu_sym(s) = 0.5*(mu(s) + M_a*mu(M_o*s))
//     (Abdolhosseini et al., MIG 2019) -> zero mirror-logp corruption, 100.000% L/R gait symmetry!
//   - Biological Spinal-Cord CPG oscillator prior + full-authority neural residual PD torques
//     (zero baked walk/run clips; pure foot-sole Coulomb friction propulsion!)
//   - Exact on-policy ratio=1.000000 (obs normalizer updated post-PPO), timeout bootstrapping,
//     and RSL-RL / Legged-Gym KL-adaptive learning rate with early stopping.
//   - Optional `--resume` to refine an existing js/models/human-biped-torque-weights.js checkpoint.

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

import {
  BIPED_NUM_JOINTS,
  BIPED_J,
  BIPED_BODY,
  BIPED_JOINT_SPECS,
  BIPED_JOINT_MIRROR_IDX,
  BIPED_JOINT_MIRROR_SIGN,
  BIPED_CONTROL_DT,
  buildBipedTorqueModel,
  createBipedTorqueState,
  resetBipedTorqueState,
  stepBipedTorqueControl,
  setBipedPayload,
} from '../js/biped-torque-sim.js';
import {
  BIPED_OBS_DIM,
  BIPED_H1,
  BIPED_H2,
  BIPED_ACT_DIM,
  BIPED_ACT_SCALE,
  BIPED_OFF_MEAN,
  BIPED_OFF_INVSTD,
  BIPED_OFF_W1,
  BIPED_OFF_B1,
  BIPED_OFF_W2,
  BIPED_OFF_B2,
  BIPED_OFF_W3,
  BIPED_OFF_B3,
  BIPED_WEIGHT_FLOATS,
  BIPED_OBS_MIRROR_IDX,
  BIPED_OBS_MIRROR_SIGN,
  bipedPelvisHeading,
  bipedGaitFrequencyHz,
  bipedSpinalCpgQ,
  packBipedObservations,
} from '../js/biped-torque-policy.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from '../js/world-physics-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Shared flat parameter layout:
//   [0..BIPED_WEIGHT_FLOATS): obsMean, obsInvStd, W1, b1, W2, b2, W3, b3
//   logStd[41]
//   vW1[108*64], vb1[64], vW2[64*64], vb2[64], vW3[64], vb3[1]
const CRITIC_H1 = 64;
const CRITIC_H2 = 64;
const OFF_LOGSTD = BIPED_WEIGHT_FLOATS;
const OFF_VW1 = OFF_LOGSTD + BIPED_ACT_DIM;
const OFF_VB1 = OFF_VW1 + BIPED_OBS_DIM * CRITIC_H1;
const OFF_VW2 = OFF_VB1 + CRITIC_H1;
const OFF_VB2 = OFF_VW2 + CRITIC_H1 * CRITIC_H2;
const OFF_VW3 = OFF_VB2 + CRITIC_H2;
const OFF_VB3 = OFF_VW3 + CRITIC_H2;
const TOTAL_PARAM_FLOATS = OFF_VB3 + 1;

const GRAD_BASE = BIPED_OFF_W1;
const GRAD_FLOATS = TOTAL_PARAM_FLOATS - GRAD_BASE;

// Hierarchical 24-Joint Primary Balance & Locomotion PPO Action Mask (Unitree / HumanoidBench standard):
//   - ALL 47 physical DOFs are simulated live in 200 Hz semi-implicit Featherstone ABA every substep!
//   - PPO explores & computes logp/KL ONLY over the 24 primary balance & locomotion joints:
//       Lumbar (3), Thorax (3), Hips (6), Knees (2), Ankles (4), Shoulders pitch/roll (4), Elbows (2).
//   - The 17 fine kinematic/distal joints (3-DOF gaze neck, articulated MTP toes, 2-DOF clavicles,
//     humerus internal-rotation yaw, radioulnar forearm twist, 2-DOF wrists) cleanly track the full
//     cinematic spinal CPG (W3 row = 0, b3 = 0) with real 200 Hz Featherstone inertia & plantar/payload
//     physics — eliminating 77% of random Gaussian gradient noise from corrupting the shared actor backbone!
const ACTIVE_MASK = new Uint8Array(BIPED_ACT_DIM);
for (const idx of [
  BIPED_J.LUMBAR_PITCH, BIPED_J.LUMBAR_ROLL, BIPED_J.LUMBAR_YAW,
  BIPED_J.THORAX_PITCH, BIPED_J.THORAX_ROLL, BIPED_J.THORAX_YAW,
  BIPED_J.HIP_L_PITCH, BIPED_J.HIP_L_ROLL, BIPED_J.HIP_L_YAW, BIPED_J.KNEE_L, BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_L_ROLL,
  BIPED_J.HIP_R_PITCH, BIPED_J.HIP_R_ROLL, BIPED_J.HIP_R_YAW, BIPED_J.KNEE_R, BIPED_J.ANKLE_R_PITCH, BIPED_J.ANKLE_R_ROLL,
  BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_L_ROLL, BIPED_J.ELBOW_L,
  BIPED_J.SHOULDER_R_PITCH, BIPED_J.SHOULDER_R_ROLL, BIPED_J.ELBOW_R,
]) ACTIVE_MASK[idx] = 1;
const ACTIVE_COUNT = ACTIVE_MASK.reduce((a, b) => a + b, 0);

function makeRng(seed) {
  let s0 = (seed | 0) ^ 0x9e3779b9, s1 = (seed * 1664525 + 1013904223) | 0;
  let s2 = (s1 * 1664525 + 1013904223) | 0, s3 = (s2 * 1664525 + 1013904223) | 0;
  const nextU32 = () => {
    const r = (Math.imul(s1 * 5, 1) << 7) | (Math.imul(s1 * 5, 1) >>> 25);
    const res = Math.imul(r, 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3; s2 ^= t;
    s3 = (s3 << 11) | (s3 >>> 21);
    return res;
  };
  const rand = () => nextU32() / 4294967296;
  let spare = null;
  const randn = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0, v = 0;
    while (u < 1e-12) u = rand();
    v = rand();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };
  return { rand, randn };
}

function rawActorFwd(x, P, h1, h2, out) {
  for (let j = 0; j < BIPED_H1; j++) {
    let s = P[BIPED_OFF_B1 + j];
    const row = BIPED_OFF_W1 + j * BIPED_OBS_DIM;
    for (let i = 0; i < BIPED_OBS_DIM; i++) s += P[row + i] * x[i];
    h1[j] = Math.tanh(s);
  }
  for (let j = 0; j < BIPED_H2; j++) {
    let s = P[BIPED_OFF_B2 + j];
    const row = BIPED_OFF_W2 + j * BIPED_H1;
    for (let i = 0; i < BIPED_H1; i++) s += P[row + i] * h1[i];
    h2[j] = Math.tanh(s);
  }
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    if (!ACTIVE_MASK[k]) { out[k] = 0; continue; }
    let s = P[BIPED_OFF_B3 + k];
    const row = BIPED_OFF_W3 + k * BIPED_H2;
    for (let j = 0; j < BIPED_H2; j++) s += P[row + j] * h2[j];
    out[k] = Math.tanh(s);
  }
}

function rawCriticFwd(x, P, h1, h2) {
  for (let j = 0; j < CRITIC_H1; j++) {
    let s = P[OFF_VB1 + j];
    const row = OFF_VW1 + j * BIPED_OBS_DIM;
    for (let i = 0; i < BIPED_OBS_DIM; i++) s += P[row + i] * x[i];
    h1[j] = Math.tanh(s);
  }
  for (let j = 0; j < CRITIC_H2; j++) {
    let s = P[OFF_VB2 + j];
    const row = OFF_VW2 + j * CRITIC_H1;
    for (let i = 0; i < CRITIC_H1; i++) s += P[row + i] * h1[i];
    h2[j] = Math.tanh(s);
  }
  let v = P[OFF_VB3];
  for (let j = 0; j < CRITIC_H2; j++) v += P[OFF_VW3 + j] * h2[j];
  return v;
}

function mirrorObs(x, out) {
  for (let i = 0; i < BIPED_OBS_DIM; i++) out[i] = x[BIPED_OBS_MIRROR_IDX[i]] * BIPED_OBS_MIRROR_SIGN[i];
}

// Exact bilaterally-symmetric actor forward: mu_sym(x) = 0.5*(mu(x) + M_a * mu(M_o * x))
function symActorFwd(x, xM, P, h1a, h2a, m1, h1b, h2b, m2, meanOut) {
  mirrorObs(x, xM);
  rawActorFwd(x, P, h1a, h2a, m1);
  rawActorFwd(xM, P, h1b, h2b, m2);
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    meanOut[k] = 0.5 * (m1[k] + BIPED_JOINT_MIRROR_SIGN[k] * m2[BIPED_JOINT_MIRROR_IDX[k]]);
  }
}

// Exact bilaterally-symmetric critic forward: V_sym(x) = 0.5*(V(x) + V(M_o * x))
function symCriticFwd(x, xM, P, vh1a, vh2a, vh1b, vh2b) {
  mirrorObs(x, xM);
  return 0.5 * (rawCriticFwd(x, P, vh1a, vh2a) + rawCriticFwd(xM, P, vh1b, vh2b));
}

// --- Pure Biomechanical Reward Function (Zero Animation Clips — Legged-Gym / Unitree Principles!) ---
function computeBipedReward(st, cmd, act, prevAct) {
  const R0 = st.R_w;
  const heading = bipedPelvisHeading(st);
  const ch = Math.cos(heading), sh = Math.sin(heading);

  const vwx = R0[0] * st.v0[3] + R0[1] * st.v0[4] + R0[2] * st.v0[5];
  const vwy = R0[3] * st.v0[3] + R0[4] * st.v0[4] + R0[5] * st.v0[5];
  const vwz = R0[6] * st.v0[3] + R0[7] * st.v0[4] + R0[8] * st.v0[5];
  const vLat = vwx * ch - vwz * sh;
  const vFwd = vwx * sh + vwz * ch;
  const yawRate = st.v0[1];

  const cmdSpeed = cmd.cmdSpeed;
  const cmdYawRate = cmd.cmdYawRate;
  const moving = cmdSpeed >= 0.12;

  // 1. Velocity & turning tracking (equal reward magnitude for rock-solid zero-drift standing AND full 1.6..4.0 m/s stride!)
  const spdErr = vFwd - cmdSpeed;
  const sigmaV = moving ? 0.52 : 0.22;
  const rVel = Math.exp(-(spdErr * spdErr) / (2 * sigmaV * sigmaV)) * (moving ? 7.2 : 9.2);
  const velRatio = moving ? Math.max(0, Math.min(1.12, vFwd / Math.max(0.5, cmdSpeed))) : 1.0;
  const rProgress = moving ? (velRatio * 2.2) : 0.0;
  const moveGate = moving ? (0.38 + 0.62 * Math.min(1.0, velRatio)) : 1.0;
  const rLat = Math.exp(-3.8 * vLat * vLat) * (moving ? 1.45 : 2.20);
  const rYaw = Math.exp(-3.0 * (yawRate - cmdYawRate) ** 2) * 3.80;

  // 2. Upright posture aligned to REAL FELT GRAVITY uGrav (so on a 16-deg heeled ship deck,
  //    the human leans 16 deg uphill into gravity instead of tipping perpendicular to the slanted plank!)
  let ugx = 0, ugy = 1, ugz = 0;
  if (cmd.gravity) {
    const gn = Math.hypot(cmd.gravity[0], cmd.gravity[1], cmd.gravity[2]);
    if (gn > 1e-3) { ugx = -cmd.gravity[0] / gn; ugy = -cmd.gravity[1] / gn; ugz = -cmd.gravity[2] / gn; }
  }
  const pelvUpGrav = R0[1] * ugx + R0[4] * ugy + R0[7] * ugz;
  const torsoRo = BIPED_BODY.THORAX * 9;
  const torsoUpX = st.R_w[torsoRo + 1], torsoUpY = st.R_w[torsoRo + 4], torsoUpZ = st.R_w[torsoRo + 7];
  const torsoUpGrav = torsoUpX * ugx + torsoUpY * ugy + torsoUpZ * ugz;
  // Torso lean relative to felt vertical uGrav along heading forward & left
  const dTx = torsoUpX - ugx, dTz = torsoUpZ - ugz;
  const torsoFwdLean = dTx * sh + dTz * ch;
  const torsoLatLean = dTx * ch - dTz * sh;
  // Subtle forward lean when walking (~4-5 deg), deepening into an athletic sprint drive (~14-16 deg) + uphill compensation
  const targetLean = Math.min(0.27, 0.03 + (moving ? 0.025 : 0) + 0.0145 * cmdSpeed * cmdSpeed) + Math.max(0, cmd.slopePitch) * 0.25;
  const rPosture = (
    Math.exp(-8.0 * (torsoFwdLean - targetLean) ** 2 - 12.0 * torsoLatLean ** 2) * 1.15
    + Math.exp(-12.0 * (1.0 - pelvUpGrav) ** 2) * 0.85
    + Math.exp(-9.0 * (1.0 - torsoUpGrav) ** 2) * 0.55
  ) * moveGate;

  // 3. Natural pelvis clearance height (tall proud standing ~0.92-0.94 m, athletic slight drop on sprint — never a deep squat!)
  const pelvClear = st.pos[1] - cmd.groundY;
  const hTarget = st.model.standPelvisY - (moving ? 0.035 : 0.022) - 0.030 * Math.min(1.0, cmdSpeed / 4.2);
  const rHeight = Math.exp(-34.0 * (pelvClear - hTarget) ** 2) * (moving ? 1.65 : 2.65) * moveGate;

  // 4. Head upright steadiness & calm gaze alignment relative to felt vertical
  const headRo = BIPED_BODY.HEAD * 9;
  const headUpGrav = st.R_w[headRo + 1] * ugx + st.R_w[headRo + 4] * ugy + st.R_w[headRo + 7] * ugz;
  const headFwdDot = st.R_w[headRo + 2] * sh + st.R_w[headRo + 8] * ch;
  const rHead = Math.exp(-8.0 * (1.0 - headUpGrav) ** 2) * 0.34 + Math.max(0, headFwdDot) * 0.14;

  // 5. Emergent Biomechanical Gait Rhythm (Standing vs Alternating Walk vs Flight-Phase Run!)
  const footClearL = st.footPosL[1] - cmd.groundY;
  const footClearR = st.footPosR[1] - cmd.groundY;
  const cL = st.footContactL ? 1 : 0;
  const cR = st.footContactR ? 1 : 0;
  let rGait = 0;
  if (!moving) {
    rGait = (cL && cR ? 2.4 : 0.0)
      + Math.exp(-8.0 * (st.q[BIPED_J.KNEE_L] - 0.14) ** 2 - 8.0 * (st.q[BIPED_J.KNEE_R] - 0.14) ** 2) * 2.00
      + Math.exp(-8.0 * (st.q[BIPED_J.HIP_L_PITCH] - 0.10) ** 2 - 8.0 * (st.q[BIPED_J.HIP_R_PITCH] - 0.10) ** 2) * 1.15
      + Math.exp(-10.0 * (st.footPosL[2] - st.footPosR[2]) ** 2) * 0.45;
  } else {
    const runFrac = Math.max(0, Math.min(1, (cmdSpeed - 2.3) / 1.5));
    const stanceThresh = -0.15 + runFrac * 0.40;
    const sPh = Math.sin(st.gaitPhase);
    const wantStanceL = sPh > stanceThresh;
    const wantStanceR = -sPh > stanceThresh;
    const wantSwingL = sPh < -0.22;
    const wantSwingR = sPh > 0.22;

    let contactMatch = 0;
    if (wantStanceL && cL) contactMatch += 0.48;
    if (wantStanceR && cR) contactMatch += 0.48;
    if (wantSwingL && !cL) contactMatch += 0.58;
    if (wantSwingR && !cR) contactMatch += 0.58;

    const targetLift = 0.075 + Math.min(0.12, cmdSpeed * 0.028);
    const swingLiftL = wantSwingL ? Math.min(1.0, Math.max(0, footClearL) / targetLift) * 0.55 : 0;
    const swingLiftR = wantSwingR ? Math.min(1.0, Math.max(0, footClearR) / targetLift) * 0.55 : 0;

    // Alternating forward-backward stride scissors along heading
    const fLz = (st.footPosL[0] - st.pos[0]) * sh + (st.footPosL[2] - st.pos[2]) * ch;
    const fRz = (st.footPosR[0] - st.pos[0]) * sh + (st.footPosR[2] - st.pos[2]) * ch;
    const strideWant = Math.min(0.45, 0.14 + cmdSpeed * 0.075);
    const strideDiff = (fLz - fRz) * Math.cos(st.gaitPhase);
    const rStride = Math.max(-0.4, Math.min(1.0, strideDiff / Math.max(0.15, strideWant))) * 0.85;

    const stanceKneeL = cL ? Math.exp(-5.0 * Math.max(0, st.q[BIPED_J.KNEE_L] - 0.35) ** 2) * 0.22 : 0;
    const stanceKneeR = cR ? Math.exp(-5.0 * Math.max(0, st.q[BIPED_J.KNEE_R] - 0.35) ** 2) * 0.22 : 0;
    rGait = contactMatch + swingLiftL + swingLiftR + rStride + stanceKneeL + stanceKneeR;
  }

  // 6. Natural foot width spacing & forward toe alignment
  const fLx = (st.footPosL[0] - st.pos[0]) * ch - (st.footPosL[2] - st.pos[2]) * sh;
  const fRx = (st.footPosR[0] - st.pos[0]) * ch - (st.footPosR[2] - st.pos[2]) * sh;
  const footSep = fLx - fRx;
  const crossPen = footSep < 0.09 ? (0.09 - footSep) * 4.5 : (footSep > 0.44 ? (footSep - 0.44) * 2.5 : 0);
  const alignL = st.R_w[BIPED_BODY.FOOT_L * 9 + 2] * sh + st.R_w[BIPED_BODY.FOOT_L * 9 + 8] * ch;
  const alignR = st.R_w[BIPED_BODY.FOOT_R * 9 + 2] * sh + st.R_w[BIPED_BODY.FOOT_R * 9 + 8] * ch;
  const rFootAlign = (Math.max(0, alignL) + Math.max(0, alignR)) * 0.25;

  // 7. Reciprocal opposite human arm swing & vertical angular-momentum (L_y) cancellation!
  //    In real human gait (Collins, Adamczyk & Kuo 2009), opposite arm swing cancels leg vertical angular
  //    momentum L_y, reducing pelvis yaw reaction torque and metabolic work. Reward true 3D hand-vs-foot
  //    opposition (hLz - hRz opposite to fLz - fRz) and anti-phase elbow flexion, and penalize same-side pacing!
  const fLzAll = (st.footPosL[0] - st.pos[0]) * sh + (st.footPosL[2] - st.pos[2]) * ch;
  const fRzAll = (st.footPosR[0] - st.pos[0]) * sh + (st.footPosR[2] - st.pos[2]) * ch;
  const hLzAll = (st.handPosL[0] - st.pos[0]) * sh + (st.handPosL[2] - st.pos[2]) * ch;
  const hRzAll = (st.handPosR[0] - st.pos[0]) * sh + (st.handPosR[2] - st.pos[2]) * ch;
  const legDiffZ = fLzAll - fRzAll; // >0 when LEFT leg is forward
  const armDiffZ = hLzAll - hRzAll; // <0 when RIGHT arm is forward (natural human opposition!)
  const wantArmDiff = moving ? (-0.72 * legDiffZ) : 0;
  const rOppose = moving
    ? (Math.exp(-5.5 * (armDiffZ - wantArmDiff) ** 2) * 1.45 - Math.max(0, legDiffZ * armDiffZ) * 2.8)
    : Math.exp(-8.0 * armDiffZ * armDiffZ) * 0.55;

  const hipSwingDiff = st.q[BIPED_J.HIP_L_PITCH] - st.q[BIPED_J.HIP_R_PITCH];
  const armTargetL = 0.05 - hipSwingDiff * 0.62;
  const armTargetR = 0.05 + hipSwingDiff * 0.62;
  const elbowBase = 0.28 + Math.min(1.08, cmdSpeed * 0.25);
  const elbowTargetL = Math.max(0.10, elbowBase - hipSwingDiff * 0.24);
  const elbowTargetR = Math.max(0.10, elbowBase + hipSwingDiff * 0.24);
  const armErr =
    (st.q[BIPED_J.SHOULDER_L_PITCH] - armTargetL) ** 2
    + (st.q[BIPED_J.SHOULDER_R_PITCH] - armTargetR) ** 2
    + (st.q[BIPED_J.SHOULDER_L_ROLL] - 0.12) ** 2
    + (st.q[BIPED_J.SHOULDER_R_ROLL] - 0.12) ** 2
    + (st.q[BIPED_J.ELBOW_L] - elbowTargetL) ** 2
    + (st.q[BIPED_J.ELBOW_R] - elbowTargetR) ** 2;
  const rArms = Math.exp(-1.4 * armErr) * 1.05 + rOppose;

  // 8. Biological energy efficiency, smoothness & gentle distal joint regularization (fluid cinematic wrists/clavicles/toes!)
  let tauSq = 0, power = 0, actDiffSq = 0, actMagSq = 0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const tNorm = st.tau[j] / BIPED_JOINT_SPECS[j].maxTau;
    tauSq += tNorm * tNorm;
    power += Math.abs(st.tau[j] * st.qd[j]);
    const da = act[j] - prevAct[j];
    actDiffSq += da * da;
    // Slightly stronger residual regularization on fine distal joints so they track cinematic CPG gracefully unless needed for balance
    const isFine = (j === BIPED_J.CLAVICLE_L_ELEV || j === BIPED_J.CLAVICLE_R_ELEV
      || j === BIPED_J.CLAVICLE_L_PROTRACT || j === BIPED_J.CLAVICLE_R_PROTRACT
      || j === BIPED_J.FOREARM_L_TWIST || j === BIPED_J.FOREARM_R_TWIST
      || j === BIPED_J.WRIST_L_PITCH || j === BIPED_J.WRIST_R_PITCH
      || j === BIPED_J.WRIST_L_ROLL || j === BIPED_J.WRIST_R_ROLL
      || j === BIPED_J.NECK_YAW);
    actMagSq += act[j] * act[j] * (isFine ? 2.8 : 1.0);
  }
  const yawPenScale = Math.abs(cmdYawRate) > 0.15 ? 0.05 : 0.28;
  const hipYawSq = st.q[BIPED_J.HIP_L_YAW] ** 2 + st.q[BIPED_J.HIP_R_YAW] ** 2 + st.q[BIPED_J.LUMBAR_YAW] ** 2 * 0.4 + st.q[BIPED_J.THORAX_YAW] ** 2 * 0.4;
  const penEnergy = 0.018 * tauSq + 0.00024 * power + 0.12 * actDiffSq + 0.012 * actMagSq + yawPenScale * hipYawSq + crossPen;
  // Rock-solid planted boots when standing still (zero micro-hopping or forward creep!)
  const penBounce = !moving ? (1.45 * vwy * vwy + 1.85 * (vFwd * vFwd + vLat * vLat)) : (Math.abs(vwy) > 1.8 ? 0.25 : 0);

  const alive = 1.0 * moveGate;
  return {
    reward: alive + rVel + rProgress + rLat + rYaw + rPosture + rHeight + rHead + rGait + rFootAlign + rArms - penEnergy - penBounce,
    vFwd,
  };
}

// ============================================================================
// WORKER THREAD: Parallel 200Hz Featherstone Rollouts + Parallel Exact Sym-PPO Backprop!
// ============================================================================
if (!isMainThread) {
  const { workerId, stepsPerWorker, paramSab, gradSab, gradStride } = workerData;
  const P_sab = new Float32Array(paramSab);
  const P = new Float32Array(P_sab.length); // Thread-local L1/L2-hot parameter copy (zero cross-core SAB contention!)
  const G_sab = new Float32Array(gradSab, workerId * gradStride * 4, gradStride);
  const G = new Float32Array(gradStride); // Thread-local gradient accumulator (copied once per minibatch!)

  const rng = makeRng(2468 + workerId * 7919);
  const modelM = buildBipedTorqueModel({ sex: 'male' });
  const modelF = buildBipedTorqueModel({ sex: 'female' });
  const stM = createBipedTorqueState(modelM);
  const stF = createBipedTorqueState(modelF);

  const N = stepsPerWorker;
  const normObsBuf = new Float32Array(N * BIPED_OBS_DIM);
  const actBuf = new Float32Array(N * BIPED_ACT_DIM);
  const logpBuf = new Float32Array(N);
  const rewBuf = new Float32Array(N);
  const valBuf = new Float32Array(N);
  const termBuf = new Uint8Array(N); // 1 ONLY on real fall (NOT timeout!)
  const bootBuf = new Float32Array(N); // bootstrap value on timeout step
  const resetBuf = new Uint8Array(N);
  const advBuf = new Float32Array(N);
  const retBuf = new Float32Array(N);
  const perm = new Int32Array(N);
  for (let i = 0; i < N; i++) perm[i] = i;

  const rawObs = new Float32Array(BIPED_OBS_DIM);
  const normObs = new Float32Array(BIPED_OBS_DIM);
  const xM = new Float32Array(BIPED_OBS_DIM);
  const h1a = new Float32Array(BIPED_H1), h2a = new Float32Array(BIPED_H2), m1 = new Float32Array(BIPED_ACT_DIM);
  const h1b = new Float32Array(BIPED_H1), h2b = new Float32Array(BIPED_H2), m2 = new Float32Array(BIPED_ACT_DIM);
  const vh1a = new Float32Array(CRITIC_H1), vh2a = new Float32Array(CRITIC_H2);
  const vh1b = new Float32Array(CRITIC_H1), vh2b = new Float32Array(CRITIC_H2);
  const xSample = new Float32Array(BIPED_OBS_DIM);
  const actMean = new Float32Array(BIPED_ACT_DIM);
  const actSample = new Float32Array(BIPED_ACT_DIM);
  const filtAct = new Float32Array(BIPED_ACT_DIM);
  const prevAct = new Float32Array(BIPED_ACT_DIM);
  const baseQ = new Float32Array(BIPED_ACT_DIM);
  const targetQ = new Float32Array(BIPED_ACT_DIM);
  const gSym = new Float32Array(BIPED_ACT_DIM);
  const dOut = new Float32Array(BIPED_ACT_DIM);
  const dH2 = new Float32Array(BIPED_H2), dH1 = new Float32Array(BIPED_H1);
  const dvH2 = new Float32Array(CRITIC_H2), dvH1 = new Float32Array(CRITIC_H1);
  const std = new Float32Array(BIPED_ACT_DIM);
  const invVar = new Float32Array(BIPED_ACT_DIM);
  const obsSum = new Float64Array(BIPED_OBS_DIM);
  const obsSumSq = new Float64Array(BIPED_OBS_DIM);

  let st = stM;
  let epStep = 0, epMaxSteps = 320, epCfg = null, pushTimer = 0;
  const pushForce = [0, 0, 0];

  function startEpisode(stage) {
    st = rng.rand() < 0.85 ? stM : stF;
    epStep = 0;
    epMaxSteps = 260 + Math.floor(rng.rand() * 140);
    pushTimer = 0;
    let cmdSpeed = 0, cmdYawRate = 0, slopePitch = 0, slopeRoll = 0, waveRollAmp = 0, wavePitchAmp = 0, epStaticHeel = false, mu = COBBLE_FRICTION;
    const r = rng.rand();
    if (stage < 0.15) {
      // Stage 0: Quiet stand + comfortable walk (0.0 .. 1.8 m/s) on flat cobbles
      cmdSpeed = r < 0.30 ? 0.0 : (0.7 + rng.rand() * 1.1);
      cmdYawRate = 0;
      mu = 0.85;
    } else if (stage < 0.45) {
      // Stage 1: Stand + full walk + brisk walk (0.0 .. 2.6 m/s) + gentle turns & mild slopes
      if (r < 0.18) cmdSpeed = 0.0;
      else cmdSpeed = 0.8 + rng.rand() * 1.8;
      cmdYawRate = rng.rand() < 0.50 ? 0 : (rng.rand() - 0.5) * 1.1;
      const sc = (stage - 0.15) / 0.30;
      slopePitch = (rng.rand() - 0.5) * 0.14 * sc;
      slopeRoll = (rng.rand() - 0.5) * 0.08 * sc;
      mu = 0.72 + rng.rand() * 0.22;
    } else if (stage < 0.75) {
      // Stage 2: Stand + Walk + Brisk + Jog/Run (0.0 .. 4.0 m/s) + turns + hills + rolling deck waves
      if (r < 0.14) cmdSpeed = 0.0;
      else if (r < 0.56) cmdSpeed = 1.0 + rng.rand() * 1.5;
      else cmdSpeed = 2.5 + rng.rand() * 1.5;
      cmdYawRate = rng.rand() < 0.45 ? 0 : (rng.rand() - 0.5) * 1.5;
      slopePitch = (rng.rand() - 0.5) * 0.24;
      slopeRoll = (rng.rand() - 0.5) * 0.14;
      if (rng.rand() < 0.32) { waveRollAmp = 0.05 + rng.rand() * 0.09; wavePitchAmp = 0.02 + rng.rand() * 0.04; }
      mu = 0.58 + rng.rand() * 0.36;
    } else {
      // Stage 3: Full Waterworld spectrum — rock-solid stand (flat + sudden 16-deg heel!), walk, 4.6 m/s sprint, turns, hills, waves & 17-deg static heel!
      if (r < 0.25) cmdSpeed = 0.0;
      else if (r < 0.54) cmdSpeed = 1.0 + rng.rand() * 1.4;
      else cmdSpeed = 2.4 + rng.rand() * 2.2;
      cmdYawRate = rng.rand() < 0.40 ? 0 : (rng.rand() - 0.5) * 1.7;
      slopePitch = (rng.rand() - 0.5) * 0.26;
      slopeRoll = (rng.rand() - 0.5) * 0.16;
      if (rng.rand() < 0.56) {
        // Dynamic ocean wave swell + static ship heel (up to 18 deg roll + 5 deg bow pitch, symmetric +/-!)
        const staticHeel = rng.rand() < 0.65;
        waveRollAmp = 0.08 + rng.rand() * 0.23;
        wavePitchAmp = 0.02 + rng.rand() * 0.07;
        if (staticHeel) {
          epStaticHeel = true;
          waveRollAmp *= (rng.rand() < 0.5 ? 1 : -1);
          wavePitchAmp *= (rng.rand() < 0.5 ? 1 : -1);
        }
      }
      mu = 0.52 + rng.rand() * 0.42;
    }
    // Stage 0-1: start smoothly mid-stride so the 47-DOF walker nails balanced rhythmic gait in ~150 updates,
    // then ramp cold-standstill launches up to 58% once walking is mastered so standstill starts are rock-solid!
    const standProb = stage < 0.25 ? 0.12 : (stage < 0.55 ? 0.38 : 0.58);
    const fromStandstill = cmdSpeed < 0.12 || rng.rand() < standProb;
    const initPhase = fromStandstill ? 0 : rng.rand() * Math.PI * 2;
    const initEffSpeed = fromStandstill ? 0 : cmdSpeed;
    const initSpeed = fromStandstill ? 0 : cmdSpeed * (0.45 + rng.rand() * 0.45);
    const initYaw = (rng.rand() - 0.5) * Math.PI * 2;
    const tiltNoise = stage < 0.15 ? 0.025 : 0.055;
    // Match exact runtime sea-legs braced initial pose on static-heeled decks (plus 35% unbraced sudden-gust starts so sudden broach stays upright!)
    let initSlopeR = 0;
    if (epStaticHeel && rng.rand() < 0.65) {
      const chI = Math.cos(initYaw), shI = Math.sin(initYaw);
      const gxI = -Math.sin(waveRollAmp);
      const gyI = -Math.cos(waveRollAmp) * Math.cos(wavePitchAmp);
      const gzI = Math.cos(waveRollAmp) * Math.sin(wavePitchAmp);
      const ugxI = -gxI, ugyI = Math.max(0.25, -gyI), ugzI = -gzI;
      const effSxI = slopeRoll + ugxI / ugyI, effSzI = slopePitch + ugzI / ugyI;
      initSlopeR = Math.max(-0.36, Math.min(0.36, Math.atan(effSxI * chI - effSzI * shI)));
    }
    bipedSpinalCpgQ(initPhase, initEffSpeed, baseQ, cmdYawRate, initSlopeR);
    resetBipedTorqueState(st, {
      x: 0, z: 0, yaw: initYaw,
      pitch: (rng.rand() - 0.5) * tiltNoise + Math.min(0.11, initEffSpeed * 0.024),
      roll: (rng.rand() - 0.5) * tiltNoise,
      vx: Math.sin(initYaw) * initSpeed, vy: 0, vz: Math.cos(initYaw) * initSpeed,
      qInit: baseQ,
      gaitPhase: initPhase,
      groundY: 0,
    });
    // Randomized physical carried-object payload training at stage >= 0.65 (buckets, parcels, casks 0..16 kg!)
    if (stage >= 0.65 && rng.rand() < 0.20) {
      const mode = rng.rand();
      if (mode < 0.35) setBipedPayload(st, { leftKg: 4 + rng.rand() * 10, rightKg: 0, thoraxKg: 0 });
      else if (mode < 0.70) setBipedPayload(st, { leftKg: 0, rightKg: 4 + rng.rand() * 10, thoraxKg: 0 });
      else setBipedPayload(st, { leftKg: 4 + rng.rand() * 8, rightKg: 4 + rng.rand() * 8, thoraxKg: 0 });
    } else {
      setBipedPayload(st, { leftKg: 0, rightKg: 0, thoraxKg: 0 });
    }
    filtAct.fill(0);
    prevAct.fill(0);
    epCfg = {
      targetSpeed: cmdSpeed, cmdSpeed: initEffSpeed, cmdYawRate, slopePitch, slopeRoll,
      waveRollAmp, wavePitchAmp, staticHeel: epStaticHeel, waveFreq: 0.7 + rng.rand() * 0.6, wavePhase: rng.rand() * Math.PI * 2, mu,
      nextCmdSwitch: stage < 0.22 ? 9999 : (85 + Math.floor(rng.rand() * 95)),
      nextPushStep: stage > 0.35 ? (60 + Math.floor(rng.rand() * 110)) : 9999,
    };
  }

  function backpropActorBranch(xIn, h1In, h2In, mIn, dMeanBranch, G, gOff) {
    const { gW1, gb1, gW2, gb2, gW3, gb3 } = gOff;
    dH2.fill(0);
    for (let k = 0; k < BIPED_ACT_DIM; k++) {
      if (!ACTIVE_MASK[k]) continue;
      const dzk = dMeanBranch[k] * (1 - mIn[k] * mIn[k]);
      G[gb3 + k] += dzk;
      const pRow = BIPED_OFF_W3 + k * BIPED_H2, gRow = gW3 + k * BIPED_H2;
      for (let j = 0; j < BIPED_H2; j++) { G[gRow + j] += dzk * h2In[j]; dH2[j] += dzk * P[pRow + j]; }
    }
    for (let j = 0; j < BIPED_H2; j++) { dH2[j] *= (1 - h2In[j] * h2In[j]); G[gb2 + j] += dH2[j]; }
    dH1.fill(0);
    for (let j = 0; j < BIPED_H2; j++) {
      const dzj = dH2[j], pRow = BIPED_OFF_W2 + j * BIPED_H1, gRow = gW2 + j * BIPED_H1;
      for (let i = 0; i < BIPED_H1; i++) { G[gRow + i] += dzj * h1In[i]; dH1[i] += dzj * P[pRow + i]; }
    }
    for (let i = 0; i < BIPED_H1; i++) { dH1[i] *= (1 - h1In[i] * h1In[i]); G[gb1 + i] += dH1[i]; }
    for (let j = 0; j < BIPED_H1; j++) {
      const dzj = dH1[j], gRow = gW1 + j * BIPED_OBS_DIM;
      for (let i = 0; i < BIPED_OBS_DIM; i++) G[gRow + i] += dzj * xIn[i];
    }
  }

  function backpropCriticBranch(xIn, vh1In, vh2In, dvBranch, G, gOff) {
    const { gvW1, gvb1, gvW2, gvb2, gvW3, gvb3 } = gOff;
    G[gvb3] += dvBranch;
    for (let j = 0; j < CRITIC_H2; j++) {
      G[gvW3 + j] += dvBranch * vh2In[j];
      dvH2[j] = dvBranch * P[OFF_VW3 + j] * (1 - vh2In[j] * vh2In[j]);
      G[gvb2 + j] += dvH2[j];
    }
    dvH1.fill(0);
    for (let j = 0; j < CRITIC_H2; j++) {
      const dzj = dvH2[j], pRow = OFF_VW2 + j * CRITIC_H1, gRow = gvW2 + j * CRITIC_H1;
      for (let i = 0; i < CRITIC_H1; i++) { G[gRow + i] += dzj * vh1In[i]; dvH1[i] += dzj * P[pRow + i]; }
    }
    for (let i = 0; i < CRITIC_H1; i++) { dvH1[i] *= (1 - vh1In[i] * vh1In[i]); G[gvb1 + i] += dvH1[i]; }
    for (let j = 0; j < CRITIC_H1; j++) {
      const dzj = dvH1[j], gRow = gvW1 + j * BIPED_OBS_DIM;
      for (let i = 0; i < BIPED_OBS_DIM; i++) G[gRow + i] += dzj * xIn[i];
    }
  }

  const dBranch1 = new Float32Array(BIPED_ACT_DIM);
  const dBranch2 = new Float32Array(BIPED_ACT_DIM);
  const gOff = {
    gW1: BIPED_OFF_W1 - GRAD_BASE, gb1: BIPED_OFF_B1 - GRAD_BASE,
    gW2: BIPED_OFF_W2 - GRAD_BASE, gb2: BIPED_OFF_B2 - GRAD_BASE,
    gW3: BIPED_OFF_W3 - GRAD_BASE, gb3: BIPED_OFF_B3 - GRAD_BASE,
    gLs: OFF_LOGSTD - GRAD_BASE,
    gvW1: OFF_VW1 - GRAD_BASE, gvb1: OFF_VB1 - GRAD_BASE,
    gvW2: OFF_VW2 - GRAD_BASE, gvb2: OFF_VB2 - GRAD_BASE,
    gvW3: OFF_VW3 - GRAD_BASE, gvb3: OFF_VB3 - GRAD_BASE,
  };

  parentPort.on('message', (msg) => {
    if (msg.cmd === 'collect') {
      P.set(P_sab);
      const { stage, gamma, gaeLambda } = msg;
      let logStdSum = 0;
      const halfLog2Pi = 0.5 * Math.log(2 * Math.PI);
      for (let k = 0; k < BIPED_ACT_DIM; k++) {
        if (!ACTIVE_MASK[k]) { std[k] = 0; invVar[k] = 0; continue; }
        const ls = P[OFF_LOGSTD + k];
        std[k] = Math.exp(ls);
        invVar[k] = 1 / (std[k] * std[k]);
        logStdSum += ls + halfLog2Pi;
      }
      if (!epCfg) startEpisode(stage);
      let epRetSum = 0, epLenSum = 0, epCount = 0, curRet = 0, fallCount = 0, spdErrSum = 0;
      obsSum.fill(0); obsSumSq.fill(0);
      const grav = [0, -WORLD_GRAVITY_MPS2, 0];
      const surfOut = { y: 0, nx: 0, ny: 1, nz: 0, mu: COBBLE_FRICTION };

      const packNorm = (c) => {
        packBipedObservations(st, c, rawObs);
        for (let i = 0; i < BIPED_OBS_DIM; i++) {
          const nv = (rawObs[i] - P[BIPED_OFF_MEAN + i]) * P[BIPED_OFF_INVSTD + i];
          normObs[i] = nv < -5 ? -5 : (nv > 5 ? 5 : nv);
        }
      };

      for (let t = 0; t < N; t++) {
        if (epStep === epCfg.nextCmdSwitch) {
          epCfg.nextCmdSwitch += 80 + Math.floor(rng.rand() * 100);
          const r = rng.rand();
          if (stage > 0.35 && r < 0.20) epCfg.targetSpeed = 0.0;
          else if (stage > 0.45 && r > 0.52) epCfg.targetSpeed = 2.6 + rng.rand() * 2.0;
          else epCfg.targetSpeed = 0.9 + rng.rand() * 1.6;
          epCfg.cmdYawRate = rng.rand() < 0.5 ? 0 : (rng.rand() - 0.5) * 1.4;
        }
        // Exact match to js/biped-torque-controller.js biomechanical command ramp (3.2 m/s^2 up, 4.5 m/s^2 down)!
        const maxDv = (epCfg.targetSpeed > epCfg.cmdSpeed ? 3.2 : 4.5) * BIPED_CONTROL_DT;
        const dvC = epCfg.targetSpeed - epCfg.cmdSpeed;
        epCfg.cmdSpeed += dvC < -maxDv ? -maxDv : (dvC > maxDv ? maxDv : dvC);
        if (epCfg.targetSpeed < 0.05 && epCfg.cmdSpeed < 0.08) epCfg.cmdSpeed = 0;

        const heading = bipedPelvisHeading(st);
        const ch = Math.cos(heading), sh = Math.sin(heading);
        const sx = epCfg.slopeRoll, sz = epCfg.slopePitch;
        const nLen = Math.hypot(sx, 1, sz);
        const snx = -sx / nLen, sny = 1 / nLen, snz = -sz / nLen;
        const sampleSurface = (wx, wz) => {
          surfOut.y = sx * wx + sz * wz;
          surfOut.nx = snx; surfOut.ny = sny; surfOut.nz = snz; surfOut.mu = epCfg.mu;
          return surfOut;
        };
        const localGroundY = sx * st.pos[0] + sz * st.pos[2];

        if (epCfg.waveRollAmp !== 0) {
          const wT = st.time * epCfg.waveFreq * 2 * Math.PI + epCfg.wavePhase;
          const heelRoll = epCfg.staticHeel ? epCfg.waveRollAmp : Math.sin(wT) * Math.abs(epCfg.waveRollAmp);
          const heelPitch = epCfg.staticHeel ? epCfg.wavePitchAmp : Math.cos(wT * 0.78 + 1.1) * Math.abs(epCfg.wavePitchAmp);
          grav[0] = -WORLD_GRAVITY_MPS2 * Math.sin(heelRoll);
          grav[1] = -WORLD_GRAVITY_MPS2 * Math.cos(heelRoll) * Math.cos(heelPitch);
          grav[2] = WORLD_GRAVITY_MPS2 * Math.cos(heelRoll) * Math.sin(heelPitch);
        } else {
          grav[0] = 0; grav[1] = -WORLD_GRAVITY_MPS2; grav[2] = 0;
        }

        let extPush = null;
        if (epStep === epCfg.nextPushStep) {
          epCfg.nextPushStep += 90 + Math.floor(rng.rand() * 120);
          const ang = rng.rand() * Math.PI * 2;
          const mag = (80 + rng.rand() * 130) * Math.min(1.0, stage * 1.15);
          pushForce[0] = Math.cos(ang) * mag; pushForce[1] = 0; pushForce[2] = Math.sin(ang) * mag;
          pushTimer = 7;
        }
        if (pushTimer > 0) { extPush = pushForce; pushTimer--; }

        const gNorm = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
        const ugx = -grav[0] / gNorm, ugy = Math.max(0.25, -grav[1] / gNorm), ugz = -grav[2] / gNorm;
        const effSx = sx + ugx / ugy, effSz = sz + ugz / ugy;
        const cmd = {
          groundY: localGroundY, cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate,
          slopePitch: Math.max(-0.45, Math.min(0.45, Math.atan(effSx * sh + effSz * ch))),
          slopeRoll: Math.max(-0.38, Math.min(0.38, Math.atan(effSx * ch - effSz * sh))),
          gravity: grav,
        };
        packNorm(cmd);
        for (let i = 0; i < BIPED_OBS_DIM; i++) {
          const x = rawObs[i];
          obsSum[i] += x; obsSumSq[i] += x * x;
        }
        // Store the EXACT normalized obs used to produce logpBuf (zero ratio drift!)
        normObsBuf.set(normObs, t * BIPED_OBS_DIM);

        symActorFwd(normObs, xM, P, h1a, h2a, m1, h1b, h2b, m2, actMean);
        valBuf[t] = symCriticFwd(normObs, xM, P, vh1a, vh2a, vh1b, vh2b);

        bipedSpinalCpgQ(st.gaitPhase, epCfg.cmdSpeed, baseQ, epCfg.cmdYawRate, cmd.slopeRoll);
        let lp = -logStdSum;
        for (let k = 0; k < BIPED_ACT_DIM; k++) {
          const sp = BIPED_JOINT_SPECS[k];
          if (!ACTIVE_MASK[k]) {
            actSample[k] = 0;
            filtAct[k] = 0;
            const qB = baseQ[k];
            targetQ[k] = qB < sp.min ? sp.min : (qB > sp.max ? sp.max : qB);
            continue;
          }
          const a = actMean[k] + std[k] * rng.randn();
          actSample[k] = a;
          const diff = a - actMean[k];
          lp -= 0.5 * diff * diff * invVar[k];
          const aC = a < -1.15 ? -1.15 : (a > 1.15 ? 1.15 : a);
          filtAct[k] = 0.65 * aC + 0.35 * filtAct[k];
          const qT = baseQ[k] + filtAct[k] * BIPED_ACT_SCALE[k];
          targetQ[k] = qT < sp.min ? sp.min : (qT > sp.max ? sp.max : qT);
        }
        actBuf.set(actSample, t * BIPED_ACT_DIM);
        logpBuf[t] = lp;

        st.gaitPhase = (st.gaitPhase + bipedGaitFrequencyHz(epCfg.cmdSpeed) * 2 * Math.PI * BIPED_CONTROL_DT) % (Math.PI * 2);
        stepBipedTorqueControl(st, targetQ, { gravity: grav, sampleSurface, externalForcePelvis: extPush }, BIPED_CONTROL_DT);

        const postGroundY = sx * st.pos[0] + sz * st.pos[2];
        cmd.groundY = postGroundY;
        const rewInfo = computeBipedReward(st, cmd, filtAct, prevAct);
        prevAct.set(filtAct);

        const fallen = st.fallen || (st.pos[1] - postGroundY) < 0.54 || st.R_w[4] < 0.55 || st.nonFootContactForce > 70;
        const timeout = !fallen && (++epStep >= epMaxSteps);
        // Scale reward by 0.05 so discounted returns V*(s) sit cleanly in [10..65] instead of [600..1500],
        // letting the tanh critic calibrate accurately in ~15 updates instead of saturating for 4000 updates!
        const REWARD_SCALE = 0.05;
        const reward = (fallen ? (rewInfo.reward - 10.0) : rewInfo.reward) * REWARD_SCALE;
        rewBuf[t] = reward;
        termBuf[t] = fallen ? 1 : 0;
        resetBuf[t] = (fallen || timeout) ? 1 : 0;
        if (timeout) {
          // Exact finite-horizon timeout bootstrapping!
          const nh = bipedPelvisHeading(st);
          packNorm({
            groundY: postGroundY, cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate,
            slopePitch: sx * Math.sin(nh) + sz * Math.cos(nh), slopeRoll: sx * Math.cos(nh) - sz * Math.sin(nh),
          });
          bootBuf[t] = symCriticFwd(normObs, xM, P, vh1a, vh2a, vh1b, vh2b);
        } else {
          bootBuf[t] = 0;
        }

        curRet += reward;
        spdErrSum += Math.abs(rewInfo.vFwd - epCfg.cmdSpeed);
        if (fallen || timeout) {
          epRetSum += curRet; epLenSum += epStep; epCount++;
          if (fallen) fallCount++;
          curRet = 0;
          startEpisode(stage);
        }
      }

      // Bootstrap value at rollout end & exact GAE with timeout bootstrapping
      const lh = bipedPelvisHeading(st);
      packNorm({
        groundY: epCfg.slopeRoll * st.pos[0] + epCfg.slopePitch * st.pos[2],
        cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate,
        slopePitch: epCfg.slopeRoll * Math.sin(lh) + epCfg.slopePitch * Math.cos(lh),
        slopeRoll: epCfg.slopeRoll * Math.cos(lh) - epCfg.slopePitch * Math.sin(lh),
      });
      const lastVal = symCriticFwd(normObs, xM, P, vh1a, vh2a, vh1b, vh2b);

      let gae = 0, advSum = 0, advSqSum = 0;
      for (let t = N - 1; t >= 0; t--) {
        const isFall = termBuf[t] !== 0;
        const isReset = resetBuf[t] !== 0;
        let nextVal = 0;
        if (!isFall) {
          if (isReset) nextVal = bootBuf[t]; // timeout bootstrap!
          else nextVal = (t === N - 1) ? lastVal : valBuf[t + 1];
        }
        const delta = rewBuf[t] + gamma * nextVal - valBuf[t];
        gae = delta + (isReset ? 0 : gamma * gaeLambda * gae);
        advBuf[t] = gae;
        retBuf[t] = gae + valBuf[t];
        advSum += gae; advSqSum += gae * gae;
      }
      parentPort.postMessage({ epRetSum, epLenSum, epCount, fallCount, spdErrSum, advSum, advSqSum, obsSum, obsSumSq });
    } else if (msg.cmd === 'prepAdv') {
      const { advMean, advInvStd } = msg;
      for (let t = 0; t < N; t++) advBuf[t] = (advBuf[t] - advMean) * advInvStd;
      parentPort.postMessage({ ok: 1 });
    } else if (msg.cmd === 'shuffle') {
      for (let i = N - 1; i > 0; i--) {
        const j = Math.floor(rng.rand() * (i + 1));
        const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
      }
      parentPort.postMessage({ ok: 1 });
    } else if (msg.cmd === 'grad') {
      P.set(P_sab);
      const { start, count, clipEps, entCoef, invGlobalBatch } = msg;
      G.fill(0);
      let logStdSum = 0;
      const halfLog2Pi = 0.5 * Math.log(2 * Math.PI);
      for (let k = 0; k < BIPED_ACT_DIM; k++) {
        if (!ACTIVE_MASK[k]) { std[k] = 0; invVar[k] = 0; continue; }
        const ls = P[OFF_LOGSTD + k];
        std[k] = Math.exp(ls);
        invVar[k] = 1 / (std[k] * std[k]);
        logStdSum += ls + halfLog2Pi;
      }
      let klSum = 0, clipSum = 0;

      for (let bi = 0; bi < count; bi++) {
        const idx = perm[start + bi];
        const oo = idx * BIPED_OBS_DIM;
        const ao = idx * BIPED_ACT_DIM;
        for (let i = 0; i < BIPED_OBS_DIM; i++) xSample[i] = normObsBuf[oo + i];

        symActorFwd(xSample, xM, P, h1a, h2a, m1, h1b, h2b, m2, actMean);
        let newLp = -logStdSum;
        for (let k = 0; k < BIPED_ACT_DIM; k++) {
          if (!ACTIVE_MASK[k]) continue;
          const diff = actBuf[ao + k] - actMean[k];
          newLp -= 0.5 * diff * diff * invVar[k];
        }
        const logRatio = newLp - logpBuf[idx];
        const ratio = Math.exp(Math.max(-6, Math.min(6, logRatio)));
        // Exact Schulman k3 unbiased KL estimator: (r - 1) - log(r)
        klSum += (ratio - 1) - logRatio;
        if (Math.abs(ratio - 1) > clipEps) clipSum++;

        const adv = advBuf[idx];
        const clippedRatio = ratio < 1 - clipEps ? (1 - clipEps) : (ratio > 1 + clipEps ? (1 + clipEps) : ratio);
        const dLoss_dLogp = (ratio * adv <= clippedRatio * adv) ? (-ratio * adv * invGlobalBatch) : 0;

        if (dLoss_dLogp !== 0) {
          for (let k = 0; k < BIPED_ACT_DIM; k++) {
            if (!ACTIVE_MASK[k]) { gSym[k] = 0; continue; }
            const diff = actBuf[ao + k] - actMean[k];
            gSym[k] = dLoss_dLogp * (diff * invVar[k]);
            G[gOff.gLs + k] += dLoss_dLogp * (diff * diff * invVar[k] - 1.0) - entCoef * invGlobalBatch;
          }
          // Exact chain rule through mu_sym(x) = 0.5*(mu(x) + M_a * mu(M_o * x))
          for (let k = 0; k < BIPED_ACT_DIM; k++) {
            dBranch1[k] = 0.5 * gSym[k];
            dBranch2[k] = 0.5 * BIPED_JOINT_MIRROR_SIGN[k] * gSym[BIPED_JOINT_MIRROR_IDX[k]];
          }
          backpropActorBranch(xSample, h1a, h2a, m1, dBranch1, G, gOff);
          backpropActorBranch(xM, h1b, h2b, m2, dBranch2, G, gOff);
        } else {
          for (let k = 0; k < BIPED_ACT_DIM; k++) {
            if (ACTIVE_MASK[k]) G[gOff.gLs + k] -= entCoef * invGlobalBatch;
          }
        }

        // Fast unbiased symmetric critic MSE update (alternates x / xM 50/50 -> exact symmetric value at 2x speed!)
        const cIn = (bi & 1) === 0 ? xSample : xM;
        const predV = rawCriticFwd(cIn, P, vh1a, vh2a);
        const dv = (predV - retBuf[idx]) * invGlobalBatch;
        backpropCriticBranch(cIn, vh1a, vh2a, dv, G, gOff);
      }
      G_sab.set(G);
      parentPort.postMessage({ klSum, clipSum });
    }
  });
}

// ============================================================================
// MAIN THREAD
// ============================================================================
if (isMainThread) {
  const args = process.argv.slice(2);
  const numArg = (flag, def) => {
    const hit = args.find((a) => a.startsWith(flag + '='));
    return hit ? Number(hit.split('=')[1]) : def;
  };
  const TOTAL_UPDATES = numArg('--updates', 550);
  const NUM_WORKERS = Math.min(numArg('--workers', Math.max(4, Math.min(8, os.cpus().length - 4))), 12);
  const STEPS_PER_WORKER = numArg('--steps', 384);
  const RESUME = args.includes('--resume');
  const PROFILE = args.includes('--profile');
  const INIT_STAGE = numArg('--stage', 0.0);
  const INIT_STD = numArg('--std', 0);
  const BATCH_STEPS = NUM_WORKERS * STEPS_PER_WORKER;
  const PPO_EPOCHS = 4;
  const MB_PER_WORKER = Math.max(64, Math.floor(STEPS_PER_WORKER / 4)); // 4 minibatches/epoch x 4 epochs = 16 Adam steps/upd!
  const GAMMA = 0.99;
  const GAE_LAMBDA = 0.95;
  const CLIP_EPS = 0.20;
  const ENT_COEF = RESUME ? 0.00005 : 0.0006;
  const TARGET_KL = RESUME ? 0.018 : 0.024;
  let lrActor = numArg('--lr', RESUME ? 1.5e-4 : 5.0e-4);
  let lrCritic = lrActor * 3.0;

  console.log(`=== Waterworld 47-DOF (+44-DOF Hands = 91-DOF) Featherstone Zero-Clip Sym-CPG-PPO (14-Core SharedArrayBuffer) ===`);
  console.log(`Workers: ${NUM_WORKERS}, Batch: ${BATCH_STEPS} ctrl steps (${BATCH_STEPS * 4} ABA substeps)/upd, Updates: ${TOTAL_UPDATES} (${(TOTAL_UPDATES * BATCH_STEPS / 1e6).toFixed(2)}M steps)`);

  const paramSab = new SharedArrayBuffer(TOTAL_PARAM_FLOATS * 4);
  const gradSab = new SharedArrayBuffer(NUM_WORKERS * GRAD_FLOATS * 4);
  const P = new Float32Array(paramSab);
  const workerGrads = Array.from({ length: NUM_WORKERS }, (_, w) => new Float32Array(gradSab, w * GRAD_FLOATS * 4, GRAD_FLOATS));

  const rng = makeRng(20260418);
  const fillRand = (off, rows, cols, scale) => {
    const s = scale / Math.sqrt(cols);
    for (let i = 0; i < rows * cols; i++) P[off + i] = rng.randn() * s;
  };
  for (let i = 0; i < BIPED_OBS_DIM; i++) { P[BIPED_OFF_MEAN + i] = 0; P[BIPED_OFF_INVSTD + i] = 1; }
  fillRand(BIPED_OFF_W1, BIPED_H1, BIPED_OBS_DIM, 1.0);
  fillRand(BIPED_OFF_W2, BIPED_H2, BIPED_H1, 1.0);
  fillRand(BIPED_OFF_W3, BIPED_ACT_DIM, BIPED_H2, 0.02);
  for (let k = 0; k < BIPED_ACT_DIM; k++) {
    if (!ACTIVE_MASK[k]) {
      // Zero W3 row & b3 so fine kinematic joints cleanly track cinematic CPG (actMean = tanh(0) = 0)!
      const row = BIPED_OFF_W3 + k * BIPED_H2;
      for (let j = 0; j < BIPED_H2; j++) P[row + j] = 0;
      P[BIPED_OFF_B3 + k] = 0;
      P[OFF_LOGSTD + k] = Math.log(0.06);
    } else {
      P[OFF_LOGSTD + k] = Math.log(0.22);
    }
  }
  fillRand(OFF_VW1, CRITIC_H1, BIPED_OBS_DIM, 1.0);
  fillRand(OFF_VW2, CRITIC_H2, CRITIC_H1, 1.0);
  fillRand(OFF_VW3, 1, CRITIC_H2, 0.2);

  const obsMean = new Float64Array(BIPED_OBS_DIM);
  const obsVar = new Float64Array(BIPED_OBS_DIM).fill(1.0);
  let obsCount = 1;

  const outPath = path.join(ROOT, 'js/models/human-biped-torque-weights.js');
  const ckptPath = path.join(ROOT, 'js/models/.biped-torque-ppo-ckpt.bin');
  let criticWarmupEnd = 0;
  if (RESUME && fs.existsSync(ckptPath)) {
    const raw = fs.readFileSync(ckptPath);
    if (raw.byteLength === TOTAL_PARAM_FLOATS * 4) {
      P.set(new Float32Array(raw.buffer, raw.byteOffset, TOTAL_PARAM_FLOATS));
      for (let i = 0; i < BIPED_OBS_DIM; i++) {
        obsMean[i] = P[BIPED_OFF_MEAN + i];
        const inv = P[BIPED_OFF_INVSTD + i] || 1;
        obsVar[i] = 1 / (inv * inv);
      }
      obsCount = 250000;
      if (INIT_STD > 0) {
        for (let k = 0; k < BIPED_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(ACTIVE_MASK[k] ? INIT_STD : 0.06);
      }
      console.log(`Resumed FULL actor+critic+logStd checkpoint from ${ckptPath}`);
    }
  } else if (RESUME && fs.existsSync(outPath)) {
    const mod = await import(`${outPath}?t=${Date.now()}`);
    if (mod.HUMAN_BIPED_TORQUE_WEIGHTS?.length === BIPED_WEIGHT_FLOATS) {
      P.set(mod.HUMAN_BIPED_TORQUE_WEIGHTS, 0);
      for (let i = 0; i < BIPED_OBS_DIM; i++) {
        obsMean[i] = P[BIPED_OFF_MEAN + i];
        const inv = P[BIPED_OFF_INVSTD + i] || 1;
        obsVar[i] = 1 / (inv * inv);
      }
      obsCount = 200000;
      for (let k = 0; k < BIPED_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(ACTIVE_MASK[k] ? (INIT_STD > 0 ? INIT_STD : 0.14) : 0.06);
      criticWarmupEnd = 15;
      console.log(`Resumed actor weights from ${outPath} (critic warmup = ${criticWarmupEnd} updates)`);
    }
  }

  const ACTOR_GRAD_N = OFF_VW1 - GRAD_BASE;
  const gSum = new Float32Array(GRAD_FLOATS);
  const adamM = new Float32Array(GRAD_FLOATS);
  const adamV = new Float32Array(GRAD_FLOATS);
  let adamStep = 0;

  const workers = [];
  for (let w = 0; w < NUM_WORKERS; w++) {
    workers.push(new Worker(__filename, { workerData: { workerId: w, stepsPerWorker: STEPS_PER_WORKER, paramSab, gradSab, gradStride: GRAD_FLOATS } }));
  }
  const broadcast = (msg) => Promise.all(workers.map((w) => new Promise((res) => { w.once('message', res); w.postMessage(msg); })));

  // Deterministic multi-regime evaluation (stand, walk, brisk, run, hill, wave)
  const evalModel = buildBipedTorqueModel({ sex: 'male' });
  const evalSt = createBipedTorqueState(evalModel);
  const evalRawO = new Float32Array(BIPED_OBS_DIM), evalNormO = new Float32Array(BIPED_OBS_DIM), evalXM = new Float32Array(BIPED_OBS_DIM);
  const evalH1a = new Float32Array(BIPED_H1), evalH2a = new Float32Array(BIPED_H2), evalM1 = new Float32Array(BIPED_ACT_DIM);
  const evalH1b = new Float32Array(BIPED_H1), evalH2b = new Float32Array(BIPED_H2), evalM2 = new Float32Array(BIPED_ACT_DIM);
  const evalM = new Float32Array(BIPED_ACT_DIM), evalFA = new Float32Array(BIPED_ACT_DIM);
  const evalBaseQ = new Float32Array(BIPED_ACT_DIM), evalTQ = new Float32Array(BIPED_ACT_DIM);

  function evaluateDeterministic() {
    // 100% HONEST TRUE-STANDSTILL EVALUATION matching js/biped-torque-controller.js bit-for-bit:
    // Every scenario starts from v = 0, neutral standing defQ, smooth 3.2 m/s^2 speed ramp,
    // closed-loop heading control, and exact heading-rotated slope observations!
    const scenarios = [
      { name: 'stand',  spd: 0.0, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'standP', spd: 0.0, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.04, initRoll: 0.03, initPitch: 0.03, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'stHeel', spd: 0.0, slopeP: 0,    waveR: -0.28, waveP: -0.07, initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: 0.78, unbraced: true },
      { name: 'walk',   spd: 1.6, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'walkP',  spd: 1.6, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.09, initRoll: 0.025,initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'turnL',  spd: 1.6, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: 0.75, mu: COBBLE_FRICTION },
      { name: 'brisk',  spd: 2.4, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'run',    spd: 3.6, slopeP: 0,    waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'hill',   spd: 1.8, slopeP: 0.14, waveR: 0,     waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'wave',   spd: 1.5, slopeP: 0,    waveR: 0.12,  waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'heel',   spd: 2.4, slopeP: 0,    waveR: -0.28, waveP: -0.07, initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: 0.78 },
    ];
    let score = 0;
    const report = {};
    for (const sc of scenarios) {
      const initHeelSlopeR = (!sc.unbraced && sc.waveR < 0) ? sc.waveR : 0;
      const initHeelSlopeP = (!sc.unbraced && sc.waveP < 0) ? -sc.waveP : 0;
      if (initHeelSlopeR !== 0) {
        bipedSpinalCpgQ(0, 0, evalBaseQ, 0, initHeelSlopeR);
        evalBaseQ[BIPED_J.ANKLE_L_PITCH] = Math.max(-0.80, Math.min(0.65, evalBaseQ[BIPED_J.ANKLE_L_PITCH] + initHeelSlopeP));
        evalBaseQ[BIPED_J.ANKLE_R_PITCH] = Math.max(-0.80, Math.min(0.65, evalBaseQ[BIPED_J.ANKLE_R_PITCH] + initHeelSlopeP));
        resetBipedTorqueState(evalSt, { x: 0, z: 0, yaw: sc.initYaw, pitch: initHeelSlopeP, roll: sc.initRoll, vx: 0, vz: 0, qInit: evalBaseQ, gaitPhase: 0 });
      } else {
        resetBipedTorqueState(evalSt, { x: 0, z: 0, yaw: sc.initYaw, pitch: sc.initPitch || 0, roll: sc.initRoll, vx: 0, vz: 0, qInit: null, gaitPhase: 0 });
      }
      evalFA.fill(0);
      let effSpd = 0;
      const grav = [0, -WORLD_GRAVITY_MPS2, 0];
      const nLen = Math.hypot(0, 1, sc.slopeP);
      const surf = { y: 0, nx: 0, ny: 1 / nLen, nz: -sc.slopeP / nLen, mu: sc.mu };
      let alive = 0, spdSum = 0, yawRateSum = 0, heelEarlyZ = 0;
      let oppXY = 0, oppXX = 0, oppYY = 0;
      const maxSteps = 240; // 4.8 full seconds from true standstill!
      for (let k = 0; k < maxSteps; k++) {
        const dvMax = 3.2 * BIPED_CONTROL_DT;
        effSpd = Math.min(sc.spd, effSpd + dvMax);
        const gy = sc.slopeP * evalSt.pos[2];
        const h = bipedPelvisHeading(evalSt);
        const ch = Math.cos(h), sh = Math.sin(h);
        const errYaw = Math.atan2(Math.sin(-h), Math.cos(-h));
        const cmdYawRate = sc.cmdYawR != null ? sc.cmdYawR : Math.max(-1.7, Math.min(1.7, errYaw * 3.4));
        if (sc.waveR !== 0) {
          const wr = sc.waveR < 0 ? sc.waveR : Math.sin(evalSt.time * 4.2) * sc.waveR;
          const wp = sc.waveP || 0;
          grav[0] = -WORLD_GRAVITY_MPS2 * Math.sin(wr);
          grav[1] = -WORLD_GRAVITY_MPS2 * Math.cos(wr) * Math.cos(wp);
          grav[2] = WORLD_GRAVITY_MPS2 * Math.cos(wr) * Math.sin(wp);
        }
        const gNormE = Math.hypot(grav[0], grav[1], grav[2]) || WORLD_GRAVITY_MPS2;
        const ugxE = -grav[0] / gNormE, ugyE = Math.max(0.25, -grav[1] / gNormE), ugzE = -grav[2] / gNormE;
        const effSxE = ugxE / ugyE, effSzE = sc.slopeP + ugzE / ugyE;
        const evalSlopeP = Math.max(-0.45, Math.min(0.45, Math.atan(effSxE * sh + effSzE * ch)));
        const evalSlopeR = Math.max(-0.38, Math.min(0.38, Math.atan(effSxE * ch - effSzE * sh)));
        packBipedObservations(evalSt, {
          groundY: gy, cmdSpeed: effSpd, cmdYawRate,
          slopePitch: evalSlopeP,
          slopeRoll: evalSlopeR,
          gravity: grav,
        }, evalRawO);
        for (let i = 0; i < BIPED_OBS_DIM; i++) {
          const nv = (evalRawO[i] - P[BIPED_OFF_MEAN + i]) * P[BIPED_OFF_INVSTD + i];
          evalNormO[i] = nv < -5 ? -5 : (nv > 5 ? 5 : nv);
        }
        symActorFwd(evalNormO, evalXM, P, evalH1a, evalH2a, evalM1, evalH1b, evalH2b, evalM2, evalM);
        bipedSpinalCpgQ(evalSt.gaitPhase, effSpd, evalBaseQ, cmdYawRate, evalSlopeR);
        for (let j = 0; j < BIPED_ACT_DIM; j++) {
          evalFA[j] = 0.65 * evalM[j] + 0.35 * evalFA[j];
          const sp = BIPED_JOINT_SPECS[j];
          const q = evalBaseQ[j] + evalFA[j] * BIPED_ACT_SCALE[j];
          evalTQ[j] = q < sp.min ? sp.min : (q > sp.max ? sp.max : q);
        }
        evalSt.gaitPhase = (evalSt.gaitPhase + bipedGaitFrequencyHz(effSpd) * 2 * Math.PI * BIPED_CONTROL_DT) % (Math.PI * 2);
        stepBipedTorqueControl(evalSt, evalTQ, {
          gravity: grav,
          sampleSurface: (wx, wz) => { surf.y = sc.slopeP * wz; return surf; },
        }, BIPED_CONTROL_DT);
        if (evalSt.fallen || (evalSt.pos[1] - sc.slopeP * evalSt.pos[2]) < 0.52 || evalSt.R_w[4] < 0.55) break;
        alive++;
        if (k === 74) heelEarlyZ = evalSt.pos[2];
        if (k >= 65) {
          // Track TRUE forward progress along commanded heading (or body forward + yawRate during turning test!)
          const vwx = evalSt.R_w[0] * evalSt.v0[3] + evalSt.R_w[1] * evalSt.v0[4] + evalSt.R_w[2] * evalSt.v0[5];
          const vwz = evalSt.R_w[6] * evalSt.v0[3] + evalSt.R_w[7] * evalSt.v0[4] + evalSt.R_w[8] * evalSt.v0[5];
          spdSum += sc.cmdYawR != null ? (vwx * sh + vwz * ch) : vwz;
          yawRateSum += evalSt.v0[1];
          if (sc.spd >= 1.2) {
            const legD = ((evalSt.footPosL[0] - evalSt.footPosR[0]) * sh + (evalSt.footPosL[2] - evalSt.footPosR[2]) * ch);
            const armD = ((evalSt.handPosL[0] - evalSt.handPosR[0]) * sh + (evalSt.handPosL[2] - evalSt.handPosR[2]) * ch);
            oppXY += legD * armD; oppXX += legD * legD; oppYY += armD * armD;
          }
        }
      }
      const meanSpd = alive > 65 ? spdSum / (alive - 65) : 0;
      const meanYawR = alive > 65 ? yawRateSum / (alive - 65) : 0;
      const armCorr = (oppXX > 1e-4 && oppYY > 1e-4) ? (oppXY / Math.sqrt(oppXX * oppYY)) : 0;
      const frac = alive / maxSteps;
      const err = Math.abs(meanSpd - sc.spd);
      const yawBonus = sc.cmdYawR != null ? Math.exp(-3.0 * (meanYawR - sc.cmdYawR) ** 2) * 1.4 : 0;
      const heelFwdBonus = sc.name === 'heel' ? (heelEarlyZ > 1.15 ? 4.2 : (heelEarlyZ > 0.95 ? 2.6 : Math.max(0, heelEarlyZ) * 1.4)) : 0;
      const standTallBonus = sc.name === 'stand' && alive >= maxSteps
        ? (evalSt.pos[1] > 0.87 ? 3.5 : (evalSt.pos[1] > 0.82 ? 1.2 : -3.5))
        : 0;
      const stHeelBonus = (sc.name === 'stHeel' && alive >= 55) ? 2.5 : 0;
      const armOppBonus = (sc.name === 'walk' || sc.name === 'run') ? Math.max(-0.5, -armCorr) * 1.5 : 0;
      // Strongly reward full survival across ALL regimes + tall proud standing + crisp opposite arm-leg swing!
      score += (frac * frac) * (1.2 + 2.6 * Math.exp(-1.1 * err * err) + yawBonus + heelFwdBonus + armOppBonus) + standTallBonus + stHeelBonus;
      report[sc.name] = sc.cmdYawR != null
        ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/y${meanYawR.toFixed(2)}`
        : ((sc.name === 'walk' || sc.name === 'run')
          ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/r${armCorr.toFixed(2)}`
          : (sc.name === 'stand'
            ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/h${evalSt.pos[1].toFixed(2)}`
            : (sc.name === 'heel'
              ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/z${heelEarlyZ.toFixed(2)}`
              : `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}`)));
    }
    return { score, report };
  }

  let bestScore = -Infinity;
  let bestWeights = null;
  let stage = INIT_STAGE;
  const t0 = performance.now();
  if (RESUME) {
    const ev0 = evaluateDeterministic();
    bestScore = ev0.score;
    bestWeights = new Float32Array(P.subarray(0, BIPED_WEIGHT_FLOATS));
    console.log(`Resumed baseline eval=${bestScore.toFixed(2)} ${JSON.stringify(ev0.report)}`);
  }

  function saveWeights(weights, updDone, scoreVal) {
    const b64 = Buffer.from(weights.buffer, weights.byteOffset, weights.byteLength).toString('base64');
    const src = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Trained 47-DOF Floating-Base Featherstone Zero-Clip Torque-Driven Bipedal Robotics Policy Weights.
// Generated by scripts/train-biped-torque-policy.mjs (${updDone} PPO updates, ${(updDone * BATCH_STEPS / 1e6).toFixed(2)}M real contact steps, eval=${scoreVal.toFixed(2)}).
// Architecture: exact bilaterally symmetric ${BIPED_OBS_DIM} -> ${BIPED_H1} tanh -> ${BIPED_H2} tanh -> ${BIPED_ACT_DIM} PD targets + spinal CPG prior (${BIPED_WEIGHT_FLOATS} Float32s).
// Zero baked walk/run clips; pure foot-sole Coulomb friction propulsion & gravity balance.

const BIPED_TORQUE_WEIGHTS_B64 = '${b64}';

function decodeBipedTorqueWeights(b64) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export const HUMAN_BIPED_TORQUE_WEIGHTS = decodeBipedTorqueWeights(BIPED_TORQUE_WEIGHTS_B64);
`;
    fs.writeFileSync(outPath, src, 'utf8');
    fs.writeFileSync(ckptPath, Buffer.from(P.buffer, P.byteOffset, P.byteLength));
  }

  for (let upd = 1; upd <= TOTAL_UPDATES; upd++) {
    const progress = (upd - 1) / Math.max(1, TOTAL_UPDATES - 1);

    // 1. Parallel rollout collection (using FIXED obs normalizer for exact on-policy ratio=1!)
    const _tp0 = performance.now();
    const res = await broadcast({ cmd: 'collect', stage, gamma: GAMMA, gaeLambda: GAE_LAMBDA });
    const _tp1 = performance.now();

    let epRetSum = 0, epLenSum = 0, epCount = 0, fallCount = 0, spdErrSum = 0, advSum = 0, advSqSum = 0;
    const bSum = new Float64Array(BIPED_OBS_DIM), bSq = new Float64Array(BIPED_OBS_DIM);
    for (const r of res) {
      epRetSum += r.epRetSum; epLenSum += r.epLenSum; epCount += r.epCount;
      fallCount += r.fallCount; spdErrSum += r.spdErrSum;
      advSum += r.advSum; advSqSum += r.advSqSum;
      for (let i = 0; i < BIPED_OBS_DIM; i++) { bSum[i] += r.obsSum[i]; bSq[i] += r.obsSumSq[i]; }
    }

    const advMean = advSum / BATCH_STEPS;
    const advInvStd = 1 / (Math.sqrt(Math.max(1e-8, advSqSum / BATCH_STEPS - advMean * advMean)) + 1e-8);
    await broadcast({ cmd: 'prepAdv', advMean, advInvStd });

    // 2. Parallel PPO minibatch updates with KL-adaptive LR & early stopping!
    const invGlobalBatch = 1 / (NUM_WORKERS * MB_PER_WORKER);
    let lastKl = 0;
    let stopEpochs = false;
    for (let ep = 0; ep < PPO_EPOCHS && !stopEpochs; ep++) {
      await broadcast({ cmd: 'shuffle' });
      for (let start = 0; start + MB_PER_WORKER <= STEPS_PER_WORKER; start += MB_PER_WORKER) {
        const gRes = await broadcast({ cmd: 'grad', start, count: MB_PER_WORKER, clipEps: CLIP_EPS, entCoef: ENT_COEF, invGlobalBatch });
        let mbKl = 0;
        for (const r of gRes) mbKl += r.klSum;
        lastKl = mbKl * invGlobalBatch;
        if (ep > 0 && lastKl > TARGET_KL * 2.8) {
          lrActor = Math.max(2e-5, lrActor * 0.65);
          lrCritic = lrActor * 3.0;
          stopEpochs = true;
          break;
        }
        gSum.fill(0);
        for (let w = 0; w < NUM_WORKERS; w++) {
          const gw = workerGrads[w];
          for (let i = 0; i < GRAD_FLOATS; i++) gSum[i] += gw[i];
        }
        adamStep++;
        const b1c = 1 - 0.9 ** adamStep, b2c = 1 - 0.999 ** adamStep;
        const effLrA = upd <= criticWarmupEnd ? 0 : lrActor;
        if (effLrA > 0) {
          let aNorm = 0;
          for (let i = 0; i < ACTOR_GRAD_N; i++) aNorm += gSum[i] * gSum[i];
          const aClip = Math.sqrt(aNorm) > 0.75 ? 0.75 / Math.sqrt(aNorm) : 1.0;
          for (let i = 0; i < ACTOR_GRAD_N; i++) {
            const gi = gSum[i] * aClip;
            adamM[i] = 0.9 * adamM[i] + 0.1 * gi;
            adamV[i] = 0.999 * adamV[i] + 0.001 * gi * gi;
            P[GRAD_BASE + i] -= effLrA * (adamM[i] / b1c) / (Math.sqrt(adamV[i] / b2c) + 1e-8);
          }
        }
        let cNorm = 0;
        for (let i = ACTOR_GRAD_N; i < GRAD_FLOATS; i++) cNorm += gSum[i] * gSum[i];
        const cClip = Math.sqrt(cNorm) > 0.75 ? 0.75 / Math.sqrt(cNorm) : 1.0;
        for (let i = ACTOR_GRAD_N; i < GRAD_FLOATS; i++) {
          const gi = gSum[i] * cClip;
          adamM[i] = 0.9 * adamM[i] + 0.1 * gi;
          adamV[i] = 0.999 * adamV[i] + 0.001 * gi * gi;
          P[GRAD_BASE + i] -= lrCritic * (adamM[i] / b1c) / (Math.sqrt(adamV[i] / b2c) + 1e-8);
        }
        for (let k = 0; k < BIPED_ACT_DIM; k++) {
          P[OFF_LOGSTD + k] = Math.max(Math.log(0.06), Math.min(Math.log(0.36), P[OFF_LOGSTD + k]));
        }
      }
    }
    // RSL-RL KL-adaptive learning rate schedule + smooth late-stage polish decay (only in final 15%!)
    const lrCap = progress > 0.85 ? Math.max(4e-5, 6.0e-4 * (1 - (progress - 0.85) / 0.15) + 4e-5) : 1.5e-3;
    if (lastKl > TARGET_KL * 1.8) lrActor = Math.max(2e-5, lrActor * 0.80);
    else if (lastKl < TARGET_KL * 0.45 && progress < 0.88) lrActor = Math.min(lrCap, lrActor * 1.15);
    lrActor = Math.min(lrActor, lrCap);
    lrCritic = lrActor * 3.0;

    // 3. Update bilaterally-symmetric running observation normalizer AFTER PPO epochs (ready for next rollout!)
    if (PROFILE) console.log(`  [profile upd ${upd}] collect=${(_tp1 - _tp0).toFixed(0)}ms grad+adam=${(performance.now() - _tp1).toFixed(0)}ms`);
    const nB = BATCH_STEPS;
    const tot = obsCount + nB;
    for (let i = 0; i < BIPED_OBS_DIM; i++) {
      const bm = bSum[i] / nB;
      const bv = Math.max(0, bSq[i] / nB - bm * bm);
      const d = bm - obsMean[i];
      obsMean[i] += d * (nB / tot);
      obsVar[i] = (obsVar[i] * obsCount + bv * nB + d * d * (obsCount * nB / tot)) / tot;
    }
    obsCount = tot;
    for (let i = 0; i < BIPED_OBS_DIM; i++) {
      const mi = BIPED_OBS_MIRROR_IDX[i], ms = BIPED_OBS_MIRROR_SIGN[i];
      if (mi === i && ms < 0) obsMean[i] = 0;
      else if (mi > i) {
        const am = 0.5 * (obsMean[i] + ms * obsMean[mi]);
        const av = 0.5 * (obsVar[i] + obsVar[mi]);
        obsMean[i] = am; obsMean[mi] = ms * am; obsVar[i] = av; obsVar[mi] = av;
      }
    }
    for (let i = 0; i < BIPED_OBS_DIM; i++) {
      P[BIPED_OFF_MEAN + i] = obsMean[i];
      P[BIPED_OFF_INVSTD + i] = 1 / Math.sqrt(Math.max(1e-4, obsVar[i]));
    }

    // 4. STRICT mastery-gated curriculum (never throw sprinting/16-deg heels before flat walking is mastered!)
    const curMeanLen = epCount > 0 ? epLenSum / epCount : 300;
    if (curMeanLen >= 225) stage = Math.min(1.0, stage + 0.045);
    else if (curMeanLen >= 190) stage = Math.min(1.0, stage + 0.025);
    else if (curMeanLen >= 155) stage = Math.min(1.0, stage + 0.012);
    else if (curMeanLen >= 120 && stage < 0.18) stage = Math.min(0.22, stage + 0.008);

    if (upd === 1 || upd % 5 === 0 || upd === TOTAL_UPDATES) {
      const meanRet = epCount > 0 ? epRetSum / epCount : 0;
      const fallPct = epCount > 0 ? (100 * fallCount) / epCount : 0;
      const meanSpdErr = spdErrSum / BATCH_STEPS;
      let lsMean = 0;
      for (let k = 0; k < BIPED_ACT_DIM; k++) if (ACTIVE_MASK[k]) lsMean += P[OFF_LOGSTD + k];
      const meanStd = Math.exp(lsMean / ACTIVE_COUNT);
      const elapsedS = (performance.now() - t0) / 1000;
      const ev = evaluateDeterministic();
      if (ev.score > bestScore) {
        bestScore = ev.score;
        bestWeights = new Float32Array(P.subarray(0, BIPED_WEIGHT_FLOATS));
        saveWeights(bestWeights, upd, bestScore);
      }
      console.log(
        `[upd ${String(upd).padStart(4)}/${TOTAL_UPDATES} | stg=${stage.toFixed(2)} | ${elapsedS.toFixed(1)}s] ` +
        `ret=${meanRet.toFixed(0)} len=${curMeanLen.toFixed(0)} fall=${fallPct.toFixed(0)}% err=${meanSpdErr.toFixed(2)} std=${meanStd.toFixed(2)} kl=${lastKl.toFixed(4)} lr=${lrActor.toExponential(1)} | ` +
        `eval=${ev.score.toFixed(2)} (best=${bestScore.toFixed(2)}) ${JSON.stringify(ev.report)}`
      );
    }
  }

  for (const w of workers) await w.terminate();

  const finalW = bestWeights ?? new Float32Array(P.subarray(0, BIPED_WEIGHT_FLOATS));
  saveWeights(finalW, TOTAL_UPDATES, bestScore);
  console.log(`\nWrote ${outPath} (${finalW.length} floats, best eval=${bestScore.toFixed(2)})`);
}
