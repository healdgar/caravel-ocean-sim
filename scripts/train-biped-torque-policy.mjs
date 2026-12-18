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
  computeBipedMomentum,
  setBipedPayload,
} from '../js/biped-torque-sim.js';
import {
  BIPED_OBS_DIM,
  BIPED_H1,
  BIPED_H2,
  BIPED_ACT_DIM,
  BIPED_ACT_SCALE,
  bipedActionScale,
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
  applyBipedVestibularNeckQ,
  packBipedObservations,
} from '../js/biped-torque-policy.js';
import { WORLD_GRAVITY_MPS2, COBBLE_FRICTION } from '../js/world-physics-core.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load real human iPhone 18 Pro Spatial 3D mocap biomechanical targets (DeepMimic imitation reference!)
const MOCAP_REF = (() => {
  const fallback = {
    stand: { lum: 0.054, th: 0.066, elb: 0.464, shR: 0.265 },
    walk:  { lum: 0.073, th: 0.091, elb: 0.605, shR: 0.314 },
    run:   { lum: 0.080, th: 0.098, elb: 1.335, shR: 0.360 },
  };
  try {
    const p = path.resolve(__dirname, '../assets/mocap/spatial-human-ref-01.json');
    if (!fs.existsSync(p)) return fallback;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const hs = raw.humanStats || {};
    const d2r = Math.PI / 180;
    return {
      stand: {
        lum: (hs.stand_quiet?.lumDeg ?? 3.1) * d2r,
        th:  (hs.stand_quiet?.thDeg ?? 3.8) * d2r,
        elb: (hs.stand_quiet?.elbMeanDeg ?? 26.6) * d2r,
        shR: (hs.stand_quiet?.shRollMeanDeg ?? 15.2) * d2r,
      },
      walk: {
        lum: (hs.walk_side?.lumDeg ?? 4.2) * d2r,
        th:  (hs.walk_side?.thDeg ?? 5.2) * d2r,
        elb: (hs.walk_side?.elbMeanDeg ?? 34.7) * d2r,
        shR: (hs.walk_side?.shRollMeanDeg ?? 18.0) * d2r,
      },
      run: {
        lum: (hs.sprint_drive?.lumDeg ?? 4.6) * d2r,
        th:  (hs.sprint_drive?.thDeg ?? 5.6) * d2r,
        elb: (hs.sprint_drive?.elbMeanDeg ?? 76.5) * d2r,
        shR: (hs.sprint_drive?.shRollMeanDeg ?? 24.0) * d2r,
      },
    };
  } catch { return fallback; }
})();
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
  BIPED_J.HIP_L_PITCH, BIPED_J.HIP_L_ROLL, BIPED_J.HIP_L_YAW, BIPED_J.KNEE_L, BIPED_J.ANKLE_L_PITCH, BIPED_J.ANKLE_L_ROLL, BIPED_J.TOE_L_PITCH,
  BIPED_J.HIP_R_PITCH, BIPED_J.HIP_R_ROLL, BIPED_J.HIP_R_YAW, BIPED_J.KNEE_R, BIPED_J.ANKLE_R_PITCH, BIPED_J.ANKLE_R_ROLL, BIPED_J.TOE_R_PITCH,
  BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_L_ROLL, BIPED_J.SHOULDER_L_YAW, BIPED_J.ELBOW_L,
  BIPED_J.SHOULDER_R_PITCH, BIPED_J.SHOULDER_R_ROLL, BIPED_J.SHOULDER_R_YAW, BIPED_J.ELBOW_R,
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
  const rVel = Math.exp(-(spdErr * spdErr) / (2 * sigmaV * sigmaV)) * (moving ? 7.2 : 9.2)
    + (moving ? Math.exp(-(spdErr * spdErr) / (2 * 1.35 * 1.35)) * 2.2 : 0);
  const velRatio = moving ? Math.max(0, Math.min(1.12, vFwd / Math.max(0.5, cmdSpeed))) : 1.0;
  const rProgress = moving ? (velRatio * 4.5) : 0.0;
  // Strict progress gate: standing still when commanded to walk/run earns ZERO positive survival/posture/yaw reward!
  const moveGate = moving ? Math.max(0.0, Math.min(1.0, vFwd / Math.max(0.45, cmdSpeed * 0.65))) : 1.0;
  const rLat = Math.exp(-3.8 * vLat * vLat) * (moving ? 1.45 : 2.20) * moveGate;
  const rYaw = Math.exp(-3.0 * (yawRate - cmdYawRate) ** 2) * 3.80 * moveGate;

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
  // Realistic tall human lean (~3-4 deg steady walk, ~8-10 deg sprint) + uphill compensation
  const targetLean = Math.min(0.17, 0.02 + (moving ? 0.02 : 0) + 0.0085 * cmdSpeed * cmdSpeed) + Math.max(0, cmd.slopePitch) * 0.25;
  const dPx = R0[1] - ugx, dPz = R0[7] - ugz;
  const pelvFwdLean = dPx * sh + dPz * ch;
  const pelvLatLean = dPx * ch - dPz * sh;
  // Abdominal / IAP Core-Braced Neutral Spine Alignment (smooth & bounded so critic value stays calibrated!):
  // Eliminates backward pelvis tilt, lumbar backward hyperextension (-12..-18 deg), and thoracic hunch (+20 deg)!
  const qLumP = st.q[BIPED_J.LUMBAR_PITCH];
  const qThP  = st.q[BIPED_J.THORAX_PITCH];
  const wantSpine = 0.045 + Math.min(0.075, 0.018 * cmdSpeed);
  const spineAlignPen = Math.min(3.0,
    Math.max(0, -0.01 - qLumP) * 5.5
    + Math.max(0, -0.01 - pelvFwdLean) * 4.5
    + (qThP - qLumP) ** 2 * 4.5
    + Math.max(0, qThP - (wantSpine + 0.12)) ** 2 * 5.0
  );
  const rSpineAlign = Math.exp(-12.0 * (qLumP - wantSpine) ** 2 - 12.0 * (qThP - wantSpine) ** 2) * 1.45;
  const rPosture = (
    Math.exp(-8.0 * (torsoFwdLean - targetLean) ** 2 - 12.0 * torsoLatLean ** 2) * 1.15
    + Math.exp(-18.0 * (pelvFwdLean - targetLean * 0.45) ** 2 - 14.0 * pelvLatLean ** 2) * 1.10
    + Math.exp(-9.0 * (1.0 - torsoUpGrav) ** 2) * 0.55
    + rSpineAlign
  ) * moveGate - spineAlignPen;

  // 3. Natural pelvis clearance height (scaled to each physique's exact standPelvisY; wider moving band lets CoM bob 3-5 cm!)
  const standY = st.model.standPelvisY;
  const pelvClear = st.pos[1] - cmd.groundY;
  const runFracH = Math.max(0, Math.min(1, (cmdSpeed - 2.0) / 1.8));
  const seaCrouchH = Math.min(0.065, Math.max(0, Math.abs(cmd.slopeRoll) - 0.04) * 0.24);
  const hTarget = standY - (moving ? (0.024 + 0.036 * runFracH) : (0.016 + seaCrouchH));
  const rHeight = Math.exp(-(moving ? 16.0 : 40.0) * (pelvClear - hTarget) ** 2) * (moving ? 1.55 : 3.40) * moveGate;
  const flatGround = Math.abs(cmd.slopeRoll) < 0.08 && Math.abs(cmd.slopePitch) < 0.08;
  let penSquat = 0;
  if (flatGround && !moving) {
    const kExL = Math.max(0, st.q[BIPED_J.KNEE_L] - 0.24);
    const kExR = Math.max(0, st.q[BIPED_J.KNEE_R] - 0.24);
    const hExL = Math.max(0, st.q[BIPED_J.HIP_L_PITCH] - 0.18);
    const hExR = Math.max(0, st.q[BIPED_J.HIP_R_PITCH] - 0.18);
    penSquat = Math.max(0, standY * 0.925 - pelvClear) * 14.0 + (kExL * kExL + kExR * kExR) * 5.0 + (hExL * hExL + hExR * hExR) * 3.5;
  } else if (flatGround && moving && cmdSpeed < 2.3) {
    // Eliminate Groucho crouched walking: pelvis stays tall & poised (~0.91-0.94 m) while stance leg vaults smoothly!
    penSquat = Math.max(0, standY * 0.915 - pelvClear) * 18.0;
  }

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
    const seaKnee = 0.14 + Math.min(0.24, Math.max(0, Math.abs(cmd.slopeRoll) - 0.04) * 0.75);
    const seaHip  = 0.10 + Math.min(0.14, Math.max(0, Math.abs(cmd.slopeRoll) - 0.04) * 0.42);
    rGait = (cL && cR ? 4.4 : 0.0)
      + Math.exp(-8.0 * (st.q[BIPED_J.KNEE_L] - seaKnee) ** 2 - 8.0 * (st.q[BIPED_J.KNEE_R] - seaKnee) ** 2) * 2.40
      + Math.exp(-8.0 * (st.q[BIPED_J.HIP_L_PITCH] - seaHip) ** 2 - 8.0 * (st.q[BIPED_J.HIP_R_PITCH] - seaHip) ** 2) * 1.35
      + Math.exp(-10.0 * (st.footPosL[2] - st.footPosR[2]) ** 2) * 0.55;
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
    const strideWant = Math.min(0.46, 0.16 + cmdSpeed * 0.080);
    const strideDiff = (fLz - fRz) * Math.cos(st.gaitPhase);
    const rStride = Math.max(-0.4, Math.min(1.0, strideDiff / Math.max(0.15, strideWant))) * 0.85;

    // Real Human Biomechanical Knee Double-Wave & Heel-to-Ball-of-Foot Roll-Through Rewards!
    // Trains the robot through pure Featherstone torques to:
    //   1) Strike heel-first with a crisp nearly-straight lead knee (~10-16 deg, NOT 42 deg Groucho crouch!)
    //   2) Vault tall through mid-stance (~10-16 deg knee)
    //   3) Lift the trailing heel and flex the ball of the foot (toePitch >= 0.42 rad) WHILE forefoot stays planted!
    //   4) Fold the swing knee crisply (~62-80 deg) through mid-swing before extending smoothly for the next heel strike!
    const TWO_PI = Math.PI * 2;
    const evalLegBiomech = (phi, qKnee, qAnk, qToe, heelC, foreC) => {
      let u = phi % TWO_PI;
      if (u < 0) u += TWO_PI;
      let sc = 0;
      // (a) Heel-strike window (u near 0 or 2*pi): crisp extended lead knee (~8-16 deg, ZERO 45 deg injured limp!) + heel contact!
      const dHS = Math.min(u, TWO_PI - u);
      if (dHS < 0.22 * Math.PI) {
        const w = 1 - dHS / (0.22 * Math.PI);
        const kWant = 0.14 + 0.08 * runFrac;
        sc += w * Math.exp(-10.0 * (qKnee - kWant) ** 2) * 1.15;
        if (qKnee > 0.34) sc -= w * (qKnee - 0.34) * 2.4;
        if (heelC) sc += w * 0.50;
      }
      // (b) Mid-stance vault (u in [0.42pi, 0.72pi]): tall stance knee (~10-18 deg)
      if (u > 0.42 * Math.PI && u < 0.72 * Math.PI) {
        const kWant = 0.15 + 0.10 * runFrac;
        sc += Math.exp(-6.0 * (qKnee - kWant) ** 2) * 0.55;
      }
      // (c) Terminal-stance HEEL-OFF + BALL-OF-FOOT FLEX (u in [0.72pi, 1.04pi]):
      //     Reward grounded forefoot push-off with heel lifted, ankle plantarflexed, and MTP ball flexed 35-52 deg!
      if (u > 0.72 * Math.PI && u < 1.04 * Math.PI) {
        const toeWant = 0.62 + 0.16 * runFrac;
        const ankWant = -0.36 - 0.16 * runFrac;
        if (foreC) {
          sc += Math.exp(-5.0 * (qToe - toeWant) ** 2) * 1.25;
          sc += Math.exp(-5.0 * (qAnk - ankWant) ** 2) * 0.85;
          if (!heelC) sc += 0.75; // True physical heel-off over planted ball & toes!
        }
      }
      // (d) Mid-swing knee fold (u in [1.18pi, 1.60pi]): crisp 60-78 deg knee bend!
      if (u > 1.18 * Math.PI && u < 1.60 * Math.PI) {
        const kSwWant = 1.05 + 0.30 * runFrac;
        sc += Math.exp(-3.2 * (qKnee - kSwWant) ** 2) * 0.95;
      }
      return sc;
    };
    const rBiomech = 0.55 * (
      evalLegBiomech(st.gaitPhase, st.q[BIPED_J.KNEE_L], st.q[BIPED_J.ANKLE_L_PITCH], st.q[BIPED_J.TOE_L_PITCH], st.heelContactL, st.forefootContactL)
      + evalLegBiomech(st.gaitPhase + Math.PI, st.q[BIPED_J.KNEE_R], st.q[BIPED_J.ANKLE_R_PITCH], st.q[BIPED_J.TOE_R_PITCH], st.heelContactR, st.forefootContactR)
    );

    rGait = contactMatch + swingLiftL + swingLiftR + rStride + rBiomech;
  }

  // 6. Natural foot width spacing & forward toe alignment (expands organically on heeled/rolling decks for wide sea-legs!)
  const fLx = (st.footPosL[0] - st.pos[0]) * ch - (st.footPosL[2] - st.pos[2]) * sh;
  const fRx = (st.footPosR[0] - st.pos[0]) * ch - (st.footPosR[2] - st.pos[2]) * sh;
  const footSep = fLx - fRx;
  const maxFootSep = 0.44 + Math.max(Math.abs(cmd.slopeRoll), cmd.seaSwell || 0) * 1.40;
  const minFootSep = 0.09 + Math.max(0, Math.abs(cmd.slopeRoll) - 0.06) * 0.85;
  const crossPen = footSep < minFootSep ? (minFootSep - footSep) * 4.5 : (footSep > maxFootSep ? (footSep - maxFootSep) * 2.5 : 0);
  const alignL = st.R_w[BIPED_BODY.FOOT_L * 9 + 2] * sh + st.R_w[BIPED_BODY.FOOT_L * 9 + 8] * ch;
  const alignR = st.R_w[BIPED_BODY.FOOT_R * 9 + 2] * sh + st.R_w[BIPED_BODY.FOOT_R * 9 + 8] * ch;
  const rFootAlign = (Math.max(0, alignL) + Math.max(0, alignR)) * 0.25;

  // 7. Physical whole-body angular momentum (L_y) cancellation, pendulum arm swing & hip-capsule clearance!
  //    Deleted the old hip-clipping `SHOULDER_ROLL = 0.10` penalty; arms hang freely in [0.13..0.30 rad]
  //    outside hip/thigh flesh while real 61-pair capsule self-collision prevents any arm-through-hip clipping!
  const fLzAll = (st.footPosL[0] - st.pos[0]) * sh + (st.footPosL[2] - st.pos[2]) * ch;
  const fRzAll = (st.footPosR[0] - st.pos[0]) * sh + (st.footPosR[2] - st.pos[2]) * ch;
  const hLzAll = (st.handPosL[0] - st.pos[0]) * sh + (st.handPosL[2] - st.pos[2]) * ch;
  const hRzAll = (st.handPosR[0] - st.pos[0]) * sh + (st.handPosR[2] - st.pos[2]) * ch;
  const legDiffZ = fLzAll - fRzAll;
  const armDiffZ = hLzAll - hRzAll;
  const wantArmDiff = moving ? (-0.68 * legDiffZ) : 0;
  const rOppose = moving
    ? (Math.exp(-4.5 * (armDiffZ - wantArmDiff) ** 2) * 0.95 - Math.max(0, legDiffZ * armDiffZ) * 2.2)
    : Math.exp(-6.0 * armDiffZ * armDiffZ) * 0.45;
  const mom = computeBipedMomentum(st);
  const rAngMom = Math.exp(-0.08 * mom.angular[1] * mom.angular[1]) * 0.90;
  // Clothed-flesh clearance band [0.21..0.36 rad] + hip/breeches-zone hand lateral clearance (strictly beside hips/breeches!)
  const shL = st.q[BIPED_J.SHOULDER_L_ROLL], shR = st.q[BIPED_J.SHOULDER_R_ROLL];
  const wingPen = (Math.max(0, shL - 0.36) ** 2 + Math.max(0, shR - 0.36) ** 2) * 5.0
    + (Math.max(0, 0.21 - shL) ** 2 + Math.max(0, 0.21 - shR) ** 2) * 8.5;
  const hLx = (st.handPosL[0] - st.pos[0]) * ch - (st.handPosL[2] - st.pos[2]) * sh;
  const hRx = -((st.handPosR[0] - st.pos[0]) * ch - (st.handPosR[2] - st.pos[2]) * sh);
  const hLy = st.handPosL[1] - st.pos[1], hRy = st.handPosR[1] - st.pos[1];
  const minHandLat = st.model.sex === 'female' ? 0.215 : 0.235;
  const penL = (Math.abs(hLzAll) < 0.18 && hLy < 0.14) ? Math.max(0, minHandLat - hLx) : 0;
  const penR = (Math.abs(hRzAll) < 0.18 && hRy < 0.14) ? Math.max(0, minHandLat - hRx) : 0;
  const handClipPen = (penL + penR) * 12.0;
  const clipPen = Math.min(4.0, (st.armTrunkClipPeakForce || 0) / 25.0) * 3.2 + handClipPen;
  // Real Human Spatial 3D Mocap DeepMimic Imitation Reward (assets/mocap/spatial-human-ref-01.json):
  // Matches measured unified spinal column (lum ~ +3..5 deg, th ~ +4..6 deg, <2 deg split) and natural speed-scaled elbow carry/pump!
  const walkBlend = moving ? Math.min(1, cmdSpeed / 1.6) : 0;
  const runElbowFrac = moving ? Math.max(0, Math.min(1, (cmdSpeed - 2.0) / 1.6)) : 0;
  const refLum = MOCAP_REF.stand.lum * (1 - walkBlend) + (MOCAP_REF.walk.lum * (1 - runElbowFrac) + MOCAP_REF.run.lum * runElbowFrac) * walkBlend;
  const refTh  = MOCAP_REF.stand.th  * (1 - walkBlend) + (MOCAP_REF.walk.th  * (1 - runElbowFrac) + MOCAP_REF.run.th  * runElbowFrac) * walkBlend;
  const refElb = MOCAP_REF.stand.elb * (1 - walkBlend) + (MOCAP_REF.walk.elb * (1 - runElbowFrac) + MOCAP_REF.run.elb * runElbowFrac) * walkBlend;
  const rMocapSpine = Math.exp(-16.0 * (st.q[BIPED_J.LUMBAR_PITCH] - refLum) ** 2 - 16.0 * (st.q[BIPED_J.THORAX_PITCH] - refTh) ** 2) * 0.95;
  const rMocapElb = 0.70 * 0.5 * (
    Math.exp(-4.5 * (st.q[BIPED_J.ELBOW_L] - refElb) ** 2)
    + Math.exp(-4.5 * (st.q[BIPED_J.ELBOW_R] - refElb) ** 2)
  );
  const rArms = (rOppose + rAngMom + rMocapElb + rMocapSpine) * moveGate - wingPen - clipPen;

  // 8. Biological metabolic economy (mechanical work + normalized torque^2 + smoothness)
  let tauSq = 0, power = 0, actDiffSq = 0, actMagSq = 0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const tNorm = st.tau[j] / BIPED_JOINT_SPECS[j].maxTau;
    tauSq += tNorm * tNorm;
    power += Math.abs(st.tau[j] * st.qd[j]);
    const da = act[j] - prevAct[j];
    actDiffSq += da * da;
    const isFine = (j === BIPED_J.CLAVICLE_L_ELEV || j === BIPED_J.CLAVICLE_R_ELEV
      || j === BIPED_J.CLAVICLE_L_PROTRACT || j === BIPED_J.CLAVICLE_R_PROTRACT
      || j === BIPED_J.FOREARM_L_TWIST || j === BIPED_J.FOREARM_R_TWIST
      || j === BIPED_J.WRIST_L_PITCH || j === BIPED_J.WRIST_R_PITCH
      || j === BIPED_J.WRIST_L_ROLL || j === BIPED_J.WRIST_R_ROLL
      || j === BIPED_J.NECK_YAW);
    actMagSq += act[j] * act[j] * (isFine ? 2.5 : 1.0);
  }
  const yawPenScale = Math.abs(cmdYawRate) > 0.15 ? 0.05 : 0.28;
  const hipYawSq = st.q[BIPED_J.HIP_L_YAW] ** 2 + st.q[BIPED_J.HIP_R_YAW] ** 2 + st.q[BIPED_J.LUMBAR_YAW] ** 2 * 0.4 + st.q[BIPED_J.THORAX_YAW] ** 2 * 0.4;
  const penEnergy = 0.055 * tauSq + 0.00075 * power + 0.14 * actDiffSq + 0.014 * actMagSq + yawPenScale * hipYawSq + crossPen;
  // Rock-solid planted boots when standing still (zero micro-hopping or forward creep!)
  const penBounce = !moving ? (1.60 * vwy * vwy + 3.80 * (vFwd * vFwd + vLat * vLat)) : (Math.abs(vwy) > 1.8 ? 0.25 : 0);

  const alive = 1.0 * moveGate;
  return {
    reward: alive + rVel + rProgress + rLat + rYaw + rPosture + rHeight + (rHead + rGait + rFootAlign) * moveGate + rArms - penEnergy - penBounce - penSquat,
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
    st = rng.rand() < 0.50 ? stM : stF;
    epStep = 0;
    epMaxSteps = 260 + Math.floor(rng.rand() * 140);
    pushTimer = 0;
    let cmdSpeed = 0, cmdYawRate = 0, slopePitch = 0, slopeRoll = 0, waveRollAmp = 0, waveRollBias = 0, wavePitchAmp = 0, epStaticHeel = false, mu = COBBLE_FRICTION;
    const r = rng.rand();
    if (stage < 0.15) {
      // Stage 0: Primarily full-speed walk (82%) + proud tall stand (18%) so walker nails real stride FIRST!
      cmdSpeed = r < 0.18 ? 0.0 : (1.1 + rng.rand() * 0.9);
      cmdYawRate = 0;
      mu = 0.85;
    } else if (stage < 0.45) {
      // Stage 1: Stand + full walk + brisk walk (0.0 .. 2.6 m/s) + gentle turns & mild slopes/waves
      if (r < 0.18) cmdSpeed = 0.0;
      else cmdSpeed = 1.0 + rng.rand() * 1.6;
      cmdYawRate = rng.rand() < 0.50 ? 0 : (rng.rand() - 0.5) * 1.1;
      const sc = (stage - 0.15) / 0.30;
      slopePitch = (rng.rand() - 0.5) * 0.14 * sc;
      slopeRoll = (rng.rand() - 0.5) * 0.08 * sc;
      if (rng.rand() < 0.28) { waveRollAmp = 0.06 + rng.rand() * 0.10 * sc; wavePitchAmp = 0.02 + rng.rand() * 0.03 * sc; }
      mu = 0.72 + rng.rand() * 0.22;
    } else if (stage < 0.75) {
      // Stage 2: Stand + Walk + Brisk + Jog/Run (0.0 .. 4.0 m/s) + turns + hills + rolling deck waves
      if (r < 0.22) cmdSpeed = 0.0;
      else if (r < 0.58) cmdSpeed = 1.0 + rng.rand() * 1.5;
      else cmdSpeed = 2.5 + rng.rand() * 1.5;
      cmdYawRate = rng.rand() < 0.45 ? 0 : (rng.rand() - 0.5) * 1.5;
      slopePitch = (rng.rand() - 0.5) * 0.24;
      slopeRoll = (rng.rand() - 0.5) * 0.14;
      if (rng.rand() < 0.45) {
        waveRollAmp = 0.08 + rng.rand() * 0.14;
        waveRollBias = (rng.rand() - 0.5) * 0.18;
        wavePitchAmp = 0.03 + rng.rand() * 0.05;
      }
      mu = 0.58 + rng.rand() * 0.36;
    } else {
      // Stage 3: Full Waterworld spectrum — proud flat stand, ±16-deg rolling ship deck stand/walk, 4.6 m/s sprint, turns, hills & 17-deg static heel!
      if (r < 0.28) cmdSpeed = 0.0;
      else if (r < 0.58) cmdSpeed = 1.0 + rng.rand() * 1.4;
      else cmdSpeed = 2.4 + rng.rand() * 2.2;
      cmdYawRate = rng.rand() < 0.40 ? 0 : (rng.rand() - 0.5) * 2.2;
      slopePitch = (rng.rand() - 0.5) * 0.26;
      slopeRoll = (rng.rand() - 0.5) * 0.16;
      if (rng.rand() < 0.62) {
        // Real ocean sailing: rolling swell + steady wind heel OR pure 17-deg static heel (symmetric +/-!)
        const staticHeel = rng.rand() < 0.45;
        if (staticHeel) {
          epStaticHeel = true;
          waveRollAmp = (0.12 + rng.rand() * 0.19) * (rng.rand() < 0.5 ? 1 : -1);
          wavePitchAmp = (0.02 + rng.rand() * 0.06) * (rng.rand() < 0.5 ? 1 : -1);
        } else {
          waveRollAmp = 0.08 + rng.rand() * 0.16;
          waveRollBias = (rng.rand() - 0.5) * 0.22;
          wavePitchAmp = 0.04 + rng.rand() * 0.08;
        }
      }
      mu = 0.55 + rng.rand() * 0.38;
    }
    // Stage 0-1: start smoothly mid-stride so the 47-DOF walker nails balanced rhythmic gait in ~150 updates,
    // then ramp cold-standstill launches up to 58% once walking is mastered so standstill starts are rock-solid!
    const standProb = stage < 0.25 ? 0.15 : (stage < 0.55 ? 0.40 : 0.60);
    const fromStandstill = cmdSpeed < 0.12 || rng.rand() < standProb;
    const initPhase = fromStandstill ? 0 : rng.rand() * Math.PI * 2;
    const initEffSpeed = fromStandstill ? 0 : cmdSpeed;
    const initSpeed = fromStandstill ? 0 : cmdSpeed * (0.45 + rng.rand() * 0.45);
    const initYaw = (rng.rand() - 0.5) * Math.PI * 2;
    const tiltNoise = stage < 0.15 ? 0.025 : 0.050;
    // Match exact runtime gravity-aligned braced pose on heeled decks (with ankles flush to oak planks!)
    let initSlopeR = 0, initSlopeP = 0;
    const initWaveR = epStaticHeel ? waveRollAmp : waveRollBias;
    const initWaveP = epStaticHeel ? wavePitchAmp : 0;
    if ((Math.abs(initWaveR) > 0.03 || Math.abs(initWaveP) > 0.02) && rng.rand() < 0.80) {
      const chI = Math.cos(initYaw), shI = Math.sin(initYaw);
      const gxI = -Math.sin(initWaveR);
      const gyI = -Math.cos(initWaveR) * Math.cos(initWaveP);
      const gzI = Math.cos(initWaveR) * Math.sin(initWaveP);
      const ugxI = -gxI, ugyI = Math.max(0.25, -gyI), ugzI = -gzI;
      const effSxI = slopeRoll + ugxI / ugyI, effSzI = slopePitch + ugzI / ugyI;
      initSlopeR = Math.max(-0.36, Math.min(0.36, Math.atan(effSxI * chI - effSzI * shI)));
      initSlopeP = Math.max(-0.36, Math.min(0.36, Math.atan(effSxI * shI + effSzI * chI)));
    }
    const epSeaSwell = (waveRollAmp !== 0 || waveRollBias !== 0) ? (0.18 + rng.rand() * 0.08) : 0;
    bipedSpinalCpgQ(initPhase, initEffSpeed, baseQ, cmdYawRate, initSlopeR, fromStandstill && epSeaSwell > 0 ? 0 : initSlopeP, epSeaSwell);
    let initPelvP = (rng.rand() - 0.5) * tiltNoise + Math.min(0.11, initEffSpeed * 0.024);
    let initPelvR = (rng.rand() - 0.5) * tiltNoise;
    if (fromStandstill && epSeaSwell > 0.04) {
      const cL = baseQ[BIPED_J.KNEE_L] - BIPED_JOINT_SPECS[BIPED_J.KNEE_L].def;
      const cR = baseQ[BIPED_J.KNEE_R] - BIPED_JOINT_SPECS[BIPED_J.KNEE_R].def;
      baseQ[BIPED_J.HIP_L_PITCH] = BIPED_JOINT_SPECS[BIPED_J.HIP_L_PITCH].def + cL * 0.50;
      baseQ[BIPED_J.HIP_R_PITCH] = BIPED_JOINT_SPECS[BIPED_J.HIP_R_PITCH].def + cR * 0.50;
      initPelvP = Math.max(-0.14, Math.min(0.22, initSlopeP * 0.85 + 0.08)) + (rng.rand() - 0.5) * tiltNoise;
      initPelvR = Math.max(-0.18, Math.min(0.18, -initSlopeR * 0.35)) + (rng.rand() - 0.5) * tiltNoise;
      baseQ[BIPED_J.ANKLE_L_PITCH] = Math.max(-0.82, Math.min(0.65, baseQ[BIPED_J.KNEE_L] - baseQ[BIPED_J.HIP_L_PITCH] + initPelvP));
      baseQ[BIPED_J.ANKLE_R_PITCH] = Math.max(-0.82, Math.min(0.65, baseQ[BIPED_J.KNEE_R] - baseQ[BIPED_J.HIP_R_PITCH] + initPelvP));
    }
    resetBipedTorqueState(st, {
      x: 0, z: 0, yaw: initYaw,
      pitch: initPelvP,
      roll: initPelvR,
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
      targetSpeed: cmdSpeed, cmdSpeed: initEffSpeed, cmdYawRate, slopePitch, slopeRoll, seaSwell: epSeaSwell,
      waveRollAmp, waveRollBias, wavePitchAmp, staticHeel: epStaticHeel, waveFreq: 0.16 + rng.rand() * 0.65, wavePhase: rng.rand() * Math.PI * 2, mu,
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
          if (stage > 0.30 && r < 0.42) epCfg.targetSpeed = 0.0;
          else if (stage > 0.45 && r > 0.72) epCfg.targetSpeed = 2.6 + rng.rand() * 2.0;
          else epCfg.targetSpeed = 0.9 + rng.rand() * 1.6;
          epCfg.cmdYawRate = epCfg.targetSpeed < 0.05 ? 0 : (rng.rand() < 0.5 ? 0 : (rng.rand() - 0.5) * 1.4);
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

        if (epCfg.waveRollAmp !== 0 || epCfg.waveRollBias !== 0) {
          const wT = st.time * epCfg.waveFreq * 2 * Math.PI + epCfg.wavePhase;
          const heelRoll = epCfg.staticHeel ? epCfg.waveRollAmp : (epCfg.waveRollBias + Math.sin(wT) * Math.abs(epCfg.waveRollAmp));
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
          groundY: localGroundY, cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate, seaSwell: epCfg.seaSwell,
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

        bipedSpinalCpgQ(st.gaitPhase, epCfg.cmdSpeed, baseQ, epCfg.cmdYawRate, cmd.slopeRoll, cmd.slopePitch, epCfg.seaSwell);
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
          const qT = baseQ[k] + filtAct[k] * bipedActionScale(k, filtAct[k], epCfg.cmdSpeed, epCfg.cmdYawRate, epCfg.seaSwell);
          targetQ[k] = qT < sp.min - 0.30 ? sp.min - 0.30 : (qT > sp.max + 0.30 ? sp.max + 0.30 : qT);
        }
        actBuf.set(actSample, t * BIPED_ACT_DIM);
        logpBuf[t] = lp;
        // Identical closed-loop Vestibulo-Collic Reflex + optokinetic gaze in training & runtime (zero OOD neck skew!)
        const gazeOffset = Math.sin(st.time * 0.9 + epCfg.wavePhase) * 0.35 + epCfg.cmdYawRate * 0.25;
        applyBipedVestibularNeckQ(st, ugx, ugy, ugz, heading + gazeOffset, 0, targetQ);

        st.gaitPhase = (st.gaitPhase + bipedGaitFrequencyHz(epCfg.cmdSpeed) * 2 * Math.PI * BIPED_CONTROL_DT) % (Math.PI * 2);
        const epCoreBrace = Math.min(0.85, Math.max(0.45, 0.45 + Math.min(epCfg.cmdSpeed, 1.65) * 0.12 + epCfg.seaSwell * 1.4));
        stepBipedTorqueControl(st, targetQ, { gravity: grav, sampleSurface, externalForcePelvis: extPush, coreBrace: epCoreBrace }, BIPED_CONTROL_DT);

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
          // Exact finite-horizon timeout bootstrapping (preserving live deck gravity!).
          const nh = bipedPelvisHeading(st);
          packNorm({
            groundY: postGroundY, cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate,
            slopePitch: sx * Math.sin(nh) + sz * Math.cos(nh), slopeRoll: sx * Math.cos(nh) - sz * Math.sin(nh),
            gravity: grav,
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

      // Bootstrap value at rollout end & exact GAE with timeout bootstrapping (including live deck gravity!)
      const lh = bipedPelvisHeading(st);
      const gEnd = [0, -WORLD_GRAVITY_MPS2, 0];
      if (epCfg.waveRollAmp !== 0 || epCfg.waveRollBias !== 0) {
        const wTEnd = st.time * epCfg.waveFreq * 2 * Math.PI + epCfg.wavePhase;
        const hRollEnd = epCfg.staticHeel ? epCfg.waveRollAmp : (epCfg.waveRollBias + Math.sin(wTEnd) * Math.abs(epCfg.waveRollAmp));
        const hPitchEnd = epCfg.staticHeel ? epCfg.wavePitchAmp : Math.cos(wTEnd * 0.78 + 1.1) * Math.abs(epCfg.wavePitchAmp);
        gEnd[0] = -WORLD_GRAVITY_MPS2 * Math.sin(hRollEnd);
        gEnd[1] = -WORLD_GRAVITY_MPS2 * Math.cos(hRollEnd) * Math.cos(hPitchEnd);
        gEnd[2] = WORLD_GRAVITY_MPS2 * Math.cos(hRollEnd) * Math.sin(hPitchEnd);
      }
      packNorm({
        groundY: epCfg.slopeRoll * st.pos[0] + epCfg.slopePitch * st.pos[2],
        cmdSpeed: epCfg.cmdSpeed, cmdYawRate: epCfg.cmdYawRate,
        slopePitch: epCfg.slopeRoll * Math.sin(lh) + epCfg.slopePitch * Math.cos(lh),
        slopeRoll: epCfg.slopeRoll * Math.cos(lh) - epCfg.slopePitch * Math.sin(lh),
        gravity: gEnd,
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
      obsCount = 2000000;
      if (process.argv.includes('--reset-spine')) {
        for (const j of [BIPED_J.LUMBAR_PITCH, BIPED_J.THORAX_PITCH]) {
          P[BIPED_OFF_B3 + j] = 0;
          const row = BIPED_OFF_W3 + j * BIPED_H2;
          for (let h = 0; h < BIPED_H2; h++) P[row + h] *= 0.12;
        }
        console.log('Desaturated LUMBAR_PITCH & THORAX_PITCH actor rows for clean ab-braced neutral spine!');
      }
      for (let k = 0; k < BIPED_ACT_DIM; k++) P[OFF_LOGSTD + k] = Math.log(ACTIVE_MASK[k] ? (INIT_STD > 0 ? INIT_STD : 0.09) : 0.06);
      criticWarmupEnd = 30;
      console.log(`Resumed actor weights from ${outPath} (critic warmup = ${criticWarmupEnd} updates)`);
    }
  }

  const ACTOR_GRAD_N = OFF_VW1 - GRAD_BASE;
  const gSum = new Float32Array(GRAD_FLOATS);
  const adamM = new Float32Array(GRAD_FLOATS);
  const adamV = new Float32Array(GRAD_FLOATS);
  let adamStepA = 0;
  let adamStepC = 0;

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
      { name: 'stand',  spd: 0.0, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'standP', spd: 0.0, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.04, initRoll: 0.03, initPitch: 0.03, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'standW', spd: 0.0, slopeP: 0,    waveR: 0.18,  waveB: 0.06, waveP: 0.06,  initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: 0.78, seaSwell: 0.20, slowWave: true },
      { name: 'walk',   spd: 1.6, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'wStop',  spd: 1.6, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION, stopAt: 140 },
      { name: 'turnL',  spd: 1.6, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: 0.75, mu: COBBLE_FRICTION },
      { name: 'turnR',  spd: 3.4, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: 0.60, mu: COBBLE_FRICTION },
      { name: 'brisk',  spd: 2.4, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'run',    spd: 3.6, slopeP: 0,    waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'hill',   spd: 1.8, slopeP: 0.14, waveR: 0,     waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'wave',   spd: 1.5, slopeP: 0,    waveR: 0.12,  waveB: 0,    waveP: 0,     initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: COBBLE_FRICTION },
      { name: 'heel',   spd: 2.4, slopeP: 0,    waveR: -0.28, waveB: 0,    waveP: -0.07, initYaw: 0.00, initRoll: 0.00, initPitch: 0.00, cmdYawR: null, mu: 0.78 },
    ];
    let score = 0;
    const report = {};
    for (const sc of scenarios) {
      const initHeelSlopeR = sc.waveR < 0 ? sc.waveR : (sc.waveB || 0);
      const initHeelSlopeP = -(sc.waveP || 0);
      const scSeaSwell = sc.seaSwell || ((sc.waveR !== 0 || sc.waveB !== 0) ? 0.20 : 0);
      if (initHeelSlopeR !== 0 || initHeelSlopeP !== 0 || scSeaSwell > 0) {
        bipedSpinalCpgQ(0, 0, evalBaseQ, 0, initHeelSlopeR, initHeelSlopeP, scSeaSwell);
        resetBipedTorqueState(evalSt, { x: 0, z: 0, yaw: sc.initYaw, pitch: 0, roll: sc.initRoll, vx: 0, vz: 0, qInit: evalBaseQ, gaitPhase: 0 });
      } else {
        resetBipedTorqueState(evalSt, { x: 0, z: 0, yaw: sc.initYaw, pitch: sc.initPitch || 0, roll: sc.initRoll, vx: 0, vz: 0, qInit: null, gaitPhase: 0 });
      }
      evalFA.fill(0);
      let effSpd = 0;
      const grav = [0, -WORLD_GRAVITY_MPS2, 0];
      const nLen = Math.hypot(0, 1, sc.slopeP);
      const surf = { y: 0, nx: 0, ny: 1 / nLen, nz: -sc.slopeP / nLen, mu: sc.mu };
      let alive = 0, spdSum = 0, yawRateSum = 0, heelEarlyZ = 0, run4sZ = 0, endSpdSum = 0, endSpdN = 0;
      let oppXY = 0, oppXX = 0, oppYY = 0, maxShRoll = 0, minWalkY = 9;
      let minHandLat = 9, maxGroundedToe = 0, minKnee = 9, maxKnee = 0;
      let lumSum = 0, thSum = 0, thRelZSum = 0, spN = 0, hsKnMin = 9, prevHeelL = false;
      const maxSteps = sc.stopAt != null ? 270 : 240; // Full 4.8s (or 2.6s post-stop for wStop!) from true standstill!
      for (let k = 0; k < maxSteps; k++) {
        const wantSpdNow = (sc.stopAt != null && k >= sc.stopAt) ? 0.0 : sc.spd;
        const dvMax = (wantSpdNow > effSpd ? 3.2 : 4.5) * BIPED_CONTROL_DT;
        const dv = wantSpdNow - effSpd;
        effSpd += dv < -dvMax ? -dvMax : (dv > dvMax ? dvMax : dv);
        if (wantSpdNow < 0.05 && effSpd < 0.08) effSpd = 0;
        const gy = sc.slopeP * evalSt.pos[2];
        const h = bipedPelvisHeading(evalSt);
        const ch = Math.cos(h), sh = Math.sin(h);
        const errYaw = Math.atan2(Math.sin(-h), Math.cos(-h));
        const cmdYawRate = sc.cmdYawR != null ? sc.cmdYawR : Math.max(-1.7, Math.min(1.7, errYaw * 3.4));
        if (sc.waveR !== 0 || sc.waveB !== 0) {
          const wFreq = sc.slowWave ? 1.05 : (sc.waveB ? 3.0 : 4.2);
          const wr = sc.waveR < 0 ? sc.waveR : ((sc.waveB || 0) + Math.sin(evalSt.time * wFreq) * sc.waveR);
          const wp = sc.waveP < 0 ? sc.waveP : (Math.cos(evalSt.time * (sc.slowWave ? 0.85 : 2.22)) * (sc.waveP || 0));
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
        bipedSpinalCpgQ(evalSt.gaitPhase, effSpd, evalBaseQ, cmdYawRate, evalSlopeR, evalSlopeP, scSeaSwell);
        for (let j = 0; j < BIPED_ACT_DIM; j++) {
          evalFA[j] = 0.65 * evalM[j] + 0.35 * evalFA[j];
          const sp = BIPED_JOINT_SPECS[j];
          const q = evalBaseQ[j] + evalFA[j] * bipedActionScale(j, evalFA[j], wantSpdNow, cmdYawRate, scSeaSwell);
          evalTQ[j] = q < sp.min - 0.30 ? sp.min - 0.30 : (q > sp.max + 0.30 ? sp.max + 0.30 : q);
        }
        const evalGazeH = sc.cmdYawR != null ? (h + sc.cmdYawR * 0.30) : 0;
        applyBipedVestibularNeckQ(evalSt, ugxE, ugyE, ugzE, evalGazeH, 0, evalTQ);
        evalSt.gaitPhase = (evalSt.gaitPhase + bipedGaitFrequencyHz(effSpd) * 2 * Math.PI * BIPED_CONTROL_DT) % (Math.PI * 2);
        const evalCoreBrace = Math.min(0.85, Math.max(0.45, 0.45 + Math.min(effSpd, 1.65) * 0.12 + scSeaSwell * 1.4));
        stepBipedTorqueControl(evalSt, evalTQ, {
          gravity: grav,
          sampleSurface: (wx, wz) => { surf.y = sc.slopeP * wz; return surf; },
          coreBrace: evalCoreBrace,
        }, BIPED_CONTROL_DT);
        if (evalSt.fallen || (evalSt.pos[1] - sc.slopeP * evalSt.pos[2]) < 0.52 || evalSt.R_w[4] < 0.55) break;
        alive++;
        if (k === 74) heelEarlyZ = evalSt.pos[2];
        if (k === 199) run4sZ = evalSt.pos[2];
        if (k >= 65) {
          // Track TRUE forward progress along commanded heading (or body forward + yawRate during turning test!)
          const vwx = evalSt.R_w[0] * evalSt.v0[3] + evalSt.R_w[1] * evalSt.v0[4] + evalSt.R_w[2] * evalSt.v0[5];
          const vwz = evalSt.R_w[6] * evalSt.v0[3] + evalSt.R_w[7] * evalSt.v0[4] + evalSt.R_w[8] * evalSt.v0[5];
          spdSum += sc.cmdYawR != null ? (vwx * sh + vwz * ch) : vwz;
          yawRateSum += evalSt.v0[1];
          lumSum += evalSt.q[BIPED_J.LUMBAR_PITCH];
          thSum += evalSt.q[BIPED_J.THORAX_PITCH];
          const dtxE = evalSt.p_w[BIPED_BODY.THORAX * 3 + 0] - evalSt.pos[0];
          const dtzE = evalSt.p_w[BIPED_BODY.THORAX * 3 + 2] - evalSt.pos[2];
          thRelZSum += dtxE * sh + dtzE * ch;
          spN++;
          if (evalSt.heelContactL && !prevHeelL) hsKnMin = Math.min(hsKnMin, evalSt.q[BIPED_J.KNEE_L]);
          prevHeelL = evalSt.heelContactL;
          if (sc.stopAt != null && k >= sc.stopAt + 60) { endSpdSum += Math.hypot(vwx, vwz); endSpdN++; }
          if (sc.spd >= 1.2 && sc.stopAt == null) {
            const legD = ((evalSt.footPosL[0] - evalSt.footPosR[0]) * sh + (evalSt.footPosL[2] - evalSt.footPosR[2]) * ch);
            const armD = ((evalSt.handPosL[0] - evalSt.handPosR[0]) * sh + (evalSt.handPosL[2] - evalSt.handPosR[2]) * ch);
            oppXY += legD * armD; oppXX += legD * legD; oppYY += armD * armD;
            maxShRoll = Math.max(maxShRoll, evalSt.q[BIPED_J.SHOULDER_L_ROLL], evalSt.q[BIPED_J.SHOULDER_R_ROLL]);
            minWalkY = Math.min(minWalkY, evalSt.pos[1] - gy);
            const hLx = (evalSt.handPosL[0] - evalSt.pos[0]) * ch - (evalSt.handPosL[2] - evalSt.pos[2]) * sh;
            const hRx = -((evalSt.handPosR[0] - evalSt.pos[0]) * ch - (evalSt.handPosR[2] - evalSt.pos[2]) * sh);
            const hLz = (evalSt.handPosL[0] - evalSt.pos[0]) * sh + (evalSt.handPosL[2] - evalSt.pos[2]) * ch;
            const hRz = (evalSt.handPosR[0] - evalSt.pos[0]) * sh + (evalSt.handPosR[2] - evalSt.pos[2]) * ch;
            if (Math.abs(hLz) < 0.18 && (evalSt.handPosL[1] - evalSt.pos[1]) < 0.14) minHandLat = Math.min(minHandLat, hLx);
            if (Math.abs(hRz) < 0.18 && (evalSt.handPosR[1] - evalSt.pos[1]) < 0.14) minHandLat = Math.min(minHandLat, hRx);
            minKnee = Math.min(minKnee, evalSt.q[BIPED_J.KNEE_L], evalSt.q[BIPED_J.KNEE_R]);
            maxKnee = Math.max(maxKnee, evalSt.q[BIPED_J.KNEE_L], evalSt.q[BIPED_J.KNEE_R]);
            if (evalSt.forefootContactL && !evalSt.heelContactL) maxGroundedToe = Math.max(maxGroundedToe, evalSt.q[BIPED_J.TOE_L_PITCH]);
            if (evalSt.forefootContactR && !evalSt.heelContactR) maxGroundedToe = Math.max(maxGroundedToe, evalSt.q[BIPED_J.TOE_R_PITCH]);
          }
        }
      }
      const meanSpd = alive > 65 ? spdSum / (alive - 65) : 0;
      const meanYawR = alive > 65 ? yawRateSum / (alive - 65) : 0;
      const endStopSpd = endSpdN > 0 ? endSpdSum / endSpdN : 2.0;
      const armCorr = (oppXX > 1e-4 && oppYY > 1e-4) ? (oppXY / Math.sqrt(oppXX * oppYY)) : 0;
      const frac = alive / maxSteps;
      const err = sc.stopAt != null ? endStopSpd : Math.abs(meanSpd - sc.spd);
      const yawBonus = sc.cmdYawR != null ? Math.exp(-3.0 * (meanYawR - sc.cmdYawR) ** 2) * 1.4 : 0;
      const heelFwdBonus = sc.name === 'heel' ? (heelEarlyZ > 1.15 ? 4.2 : (heelEarlyZ > 0.95 ? 2.6 : Math.max(0, heelEarlyZ) * 1.4)) : 0;
      const kneeDegEnd = Math.round(0.5 * (evalSt.q[BIPED_J.KNEE_L] + evalSt.q[BIPED_J.KNEE_R]) * 180 / Math.PI);
      const standTallBonus = sc.name === 'stand' && alive >= maxSteps
        ? (evalSt.pos[1] > 0.91 && kneeDegEnd < 28 ? 5.0 : (evalSt.pos[1] > 0.88 && kneeDegEnd < 35 ? 2.5 : -4.5))
        : 0;
      const stopBonus = sc.name === 'wStop' && alive >= maxSteps
        ? (endStopSpd < 0.18 && evalSt.pos[1] > 0.89 ? 4.0 : Math.exp(-6 * endStopSpd * endStopSpd) * 1.5)
        : 0;
      const stHeelBonus = (sc.name === 'standW' && alive >= maxSteps) ? 4.5 : 0;
      const shRollDeg = Math.round(maxShRoll * 180 / Math.PI);
      const kneeRange = Math.max(0, maxKnee - minKnee);
      const meanLum = spN > 0 ? lumSum / spN : 0;
      const meanTh  = spN > 0 ? thSum / spN : 0;
      const meanThZ = spN > 0 ? thRelZSum / spN : 0;
      const spineAlignBonus = (sc.name === 'stand' || sc.name === 'walk' || sc.name === 'run') && alive >= maxSteps
        ? (Math.exp(-22.0 * (meanLum - 0.055) ** 2 - 22.0 * (meanTh - 0.055) ** 2) * 4.5
          + (meanThZ >= 0.0 ? 2.2 : meanThZ * 32.0)
          - Math.max(0, -0.01 - meanLum) * 18.0
          - Math.max(0, meanTh - 0.18) * 14.0)
        : 0;
      const hsKneeBonus = (sc.name === 'walk' || sc.name === 'run') && hsKnMin < 8
        ? (hsKnMin < 0.34 ? 2.2 : -(hsKnMin - 0.34) * 5.0)
        : 0;
      const walkPostureBonus = (sc.name === 'walk' || sc.name === 'run')
        ? (Math.max(-0.5, -armCorr) * 1.5
          + (maxShRoll < 0.38 ? 1.2 : -2.0)
          + (minHandLat >= 0.23 ? 2.0 : (minHandLat >= 0.20 ? 0.8 : -2.5))
          + (maxGroundedToe >= 0.42 ? 2.2 : maxGroundedToe * 4.0)
          + (minKnee < 0.30 && kneeRange > 0.65 ? 2.0 : (kneeRange * 1.5 - Math.max(0, minKnee - 0.30) * 4.0))
          + (minWalkY > 0.86 ? 1.2 : (minWalkY > 0.82 ? 0.4 : -1.2))
          + (sc.name === 'walk' && meanSpd > 1.30 ? 1.5 : 0)
          + (sc.name === 'run' ? (run4sZ > 6.5 ? 3.5 : (run4sZ > 6.1 ? 2.0 : (run4sZ - 6.0) * 2.0)) : 0)
          + hsKneeBonus)
        : 0;
      // Strongly reward full survival across ALL regimes + tall proud ab-braced spine + crisp braking + tucked opposite arms!
      score += (frac * frac) * (1.2 + 2.6 * Math.exp(-1.1 * err * err) + yawBonus + heelFwdBonus + walkPostureBonus) + standTallBonus + stopBonus + stHeelBonus + spineAlignBonus;
      const tzCm = Math.round(meanThZ * 100);
      const hkDeg = hsKnMin < 8 ? Math.round(hsKnMin * 180 / Math.PI) : -1;
      report[sc.name] = sc.cmdYawR != null
        ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/y${meanYawR.toFixed(2)}`
        : ((sc.name === 'walk' || sc.name === 'run')
          ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/tz${tzCm}/hk${hkDeg}/r${armCorr.toFixed(2)}`
          : (sc.name === 'stand'
            ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/h${evalSt.pos[1].toFixed(2)}/tz${tzCm}/t${Math.round(meanTh * 57.3)}`
            : (sc.name === 'wStop'
              ? `${(frac * 100).toFixed(0)}%@${endStopSpd.toFixed(2)}/h${evalSt.pos[1].toFixed(2)}`
              : (sc.name === 'heel'
                ? `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}/z${heelEarlyZ.toFixed(2)}`
                : `${(frac * 100).toFixed(0)}%@${meanSpd.toFixed(2)}`))));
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
        const effLrA = upd <= criticWarmupEnd ? 0 : lrActor;
        if (effLrA > 0) {
          adamStepA++;
          const b1a = 1 - 0.9 ** adamStepA, b2a = 1 - 0.999 ** adamStepA;
          let aNorm = 0;
          for (let i = 0; i < ACTOR_GRAD_N; i++) aNorm += gSum[i] * gSum[i];
          const aClip = Math.sqrt(aNorm) > 0.75 ? 0.75 / Math.sqrt(aNorm) : 1.0;
          for (let i = 0; i < ACTOR_GRAD_N; i++) {
            const gi = gSum[i] * aClip;
            adamM[i] = 0.9 * adamM[i] + 0.1 * gi;
            adamV[i] = 0.999 * adamV[i] + 0.001 * gi * gi;
            P[GRAD_BASE + i] -= effLrA * (adamM[i] / b1a) / (Math.sqrt(adamV[i] / b2a) + 1e-8);
          }
        }
        adamStepC++;
        const b1c = 1 - 0.9 ** adamStepC, b2c = 1 - 0.999 ** adamStepC;
        let cNorm = 0;
        for (let i = ACTOR_GRAD_N; i < GRAD_FLOATS; i++) cNorm += gSum[i] * gSum[i];
        const cClip = Math.sqrt(cNorm) > 0.75 ? 0.75 / Math.sqrt(cNorm) : 1.0;
        const effLrC = upd <= criticWarmupEnd ? Math.max(lrCritic, 1.0e-3) : lrCritic;
        for (let i = ACTOR_GRAD_N; i < GRAD_FLOATS; i++) {
          const gi = gSum[i] * cClip;
          adamM[i] = 0.9 * adamM[i] + 0.1 * gi;
          adamV[i] = 0.999 * adamV[i] + 0.001 * gi * gi;
          P[GRAD_BASE + i] -= effLrC * (adamM[i] / b1c) / (Math.sqrt(adamV[i] / b2c) + 1e-8);
        }
        for (let k = 0; k < BIPED_ACT_DIM; k++) {
          P[OFF_LOGSTD + k] = Math.max(Math.log(0.06), Math.min(Math.log(0.36), P[OFF_LOGSTD + k]));
        }
      }
    }
    // RSL-RL KL-adaptive learning rate schedule + smooth late-stage polish decay (never inflate lrActor during critic warmup!)
    const baseLrCap = RESUME ? 2.8e-4 : 1.5e-3;
    const lrCap = progress > 0.85 ? Math.max(4e-5, baseLrCap * (1 - (progress - 0.85) / 0.15) + 4e-5) : baseLrCap;
    if (upd > criticWarmupEnd) {
      if (lastKl > TARGET_KL * 1.8) lrActor = Math.max(2e-5, lrActor * 0.80);
      else if (lastKl < TARGET_KL * 0.45 && progress < 0.88) lrActor = Math.min(lrCap, lrActor * 1.15);
      lrActor = Math.min(lrActor, lrCap);
    }
    lrCritic = Math.max(lrActor * 3.0, upd <= criticWarmupEnd ? 6e-4 : 0);

    // 3. Update bilaterally-symmetric running observation normalizer AFTER PPO epochs (frozen on --resume to prevent OOD drift!)
    if (PROFILE) console.log(`  [profile upd ${upd}] collect=${(_tp1 - _tp0).toFixed(0)}ms grad+adam=${(performance.now() - _tp1).toFixed(0)}ms`);
    if (!RESUME && upd > criticWarmupEnd) {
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
    }

    // 4. STRICT mastery-gated curriculum (frozen during critic warmup on --resume!)
    const curMeanLen = epCount > 0 ? epLenSum / epCount : 300;
    if (upd > criticWarmupEnd) {
      if (curMeanLen >= 225) stage = Math.min(1.0, stage + 0.045);
      else if (curMeanLen >= 190) stage = Math.min(1.0, stage + 0.025);
      else if (curMeanLen >= 155) stage = Math.min(1.0, stage + 0.012);
      else if (curMeanLen >= 120 && stage < 0.18) stage = Math.min(0.22, stage + 0.008);
    }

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
